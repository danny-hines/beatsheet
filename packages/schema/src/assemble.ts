/** A deterministic first cut for a montage. The music sets the pace and logged moments guide the picture. */
import { momentFocus, selectFootage, type Slot } from "./highlights.ts";
import { footageAssets } from "./brand.ts";
import { resolveTimeline, type Timeline } from "./resolve.ts";
import { noteShots, onShots, type Anchor, type Asset, type MusicSection, type Note, type Project, type Shot } from "./types.ts";

export type AssembleOptions = {
  /** Seconds; default the brief's target length, else 30. */
  targetLength?: number;
  /** Format to assemble against; default the first. */
  format?: string;
  /** Music asset id; default the cut's own song, else the project's first. */
  music?: string;
  /** Section to start the song in; default up to 8 bars before the first drop. */
  startSection?: string;
  /** Beats per cut by section energy. */
  beatsPerCut?: Partial<Record<"low" | "mid" | "high", number>>;
  /** Auto uses highlights for logged footage and chronological order otherwise. */
  strategy?: "auto" | "chronological" | "highlights";
  /** Explicit story order takes precedence over automatic sequencing. Rejected assets are always skipped. */
  include?: string[];
  /** Title card text, or false for none; default the project title. */
  title?: string | false;
};

export type AssembleResult = { project: Project; summary: string[] };

const PACE = { low: 8, mid: 4, high: 2 };
const isDrop = (s: MusicSection) => s.level === "high" || /^drop\d*$/i.test(s.id) || /\bdrop\b/i.test(s.label);

export function autoAssemble(input: Project, opts: AssembleOptions = {}): AssembleResult {
  const p: Project = structuredClone(input);
  const summary: string[] = [];
  const format = opts.format ?? p.formats[0]!.id;
  const fmt = p.formats.find((f) => f.id === format);
  if (!fmt) throw new Error(`Unknown format "${format}"`);
  const own = p.music?.cues[0]?.asset;
  const music = p.assets.find((a) => a.kind === "music" && a.id === (opts.music ?? own)) ?? (opts.music ? undefined : p.assets.find((a) => a.kind === "music"));
  if (!music?.grid || !music.duration) throw new Error("Assembling needs a music asset with a beat grid and duration");
  const bar = (music.grid.beatsPerBar * 60) / music.grid.bpm;
  const sections = [...(music.sections ?? [])].sort((a, b) => a.start - b.start);

  // ---- Which tracks this replaces. Never silently erase protected work.
  const pic = ensureTrack(p, "picture", "pic", "Picture");
  const txt = ensureTrack(p, "text", "txt", "Text");
  const replaced = new Set([pic, txt]);
  const locked = p.shots.find((s) => replaced.has(s.track) && s.locked) ?? p.tracks.find((t) => replaced.has(t.id) && t.locked);
  const stage = (["structure", "assemble", "sound"] as const).find((s) => p.stages[s].locked);
  if (locked || stage) throw new Error(`Cannot assemble over locked ${locked?.id ?? stage}. Start a fresh cut to try another edit.`);
  p.shots = p.shots.filter((s) => !replaced.has(s.track));

  // ---- Start up to eight bars before the drop, leaving room for the payoff even on a short edit.
  const target = opts.targetLength ?? p.spec.targetLength ?? 30;
  const wanted = Math.max(2, Math.round(target / bar));
  let from = 0;
  const chosen = opts.startSection ? sections.find((s) => s.id === opts.startSection) : undefined;
  if (chosen) from = chosen.start;
  else {
    const drop = sections.findIndex(isDrop);
    if (drop > 0) {
      const prev = sections[drop - 1]!;
      const barsBefore = Math.min(8, Math.round(wanted / 2), Math.round((sections[drop]!.start - prev.start) / bar));
      from = Math.max(0, sections[drop]!.start - barsBefore * bar);
    } else if (drop < 0 && sections[1]) from = sections[1].start;
  }
  const firstSection = [...sections].reverse().find((s) => s.start <= from + 1e-3) ?? sections[0];
  from = round(from);
  const start = Math.max(firstSection?.start ?? from, from);
  const { downbeat } = music.grid;
  const firstBar = downbeat + Math.ceil((start - downbeat - 1e-3) / bar) * bar;
  const available = Math.max(0, Math.floor((music.duration - firstBar + 1e-3) / bar));
  const bars = Math.min(available, wanted);
  // The resolver's beat grid excludes the track's end. Let the file itself supply that end on a whole-bar song.
  const endAnchor: Anchor | undefined = bars > 0 && music.duration - firstBar > bars * bar + 1e-3
    ? { kind: "beat", unit: "bar", n: bars, from: firstSection?.id }
    : undefined;
  p.music = { cues: [{ id: "m1", asset: music.id, from, end: endAnchor, fadeOut: 0.6 }] };

  const tl = resolveTimeline(p, format);
  if (tl.diagnostics.length) throw new Error(`Music doesn't resolve: ${tl.diagnostics[0]!.message}`);
  summary.push(`${music.label ?? music.id}: ${bars} bars from ${firstSection?.label ?? "the start"} (${tl.duration.toFixed(1)}s)`);
  const slots = musicSlots(tl, sections, music.grid.beatsPerBar, opts.beatsPerCut);

  // ---- The person or agent's sequence always wins over an inferred order.
  const pool = (opts.include ? opts.include.map((id) => p.assets.find((a) => a.id === id)).filter((a): a is Asset => !!a) : footageAssets(p))
    .filter((a) => (a.kind === "video" || a.kind === "image") && a.rating !== -1);
  if (!pool.length) throw new Error("No usable footage: every video and photo is rejected or missing");
  const logged = pool.some((a) => a.rating || a.moments?.length);
  const highlights = !opts.include && (opts.strategy === "highlights" || (logged && opts.strategy !== "chronological"));
  // If capture dates are missing, use the logged order for story progression. Keep the path-based fallback
  // for the chronological mode so old unlogged projects still assemble the same way.
  if (!opts.include) {
    const orderOf = (a: Asset) => a.capturedAt ?? (highlights ? "" : a.path);
    pool.sort((a, b) => orderOf(a).localeCompare(orderOf(b)));
  }
  const picks = selectFootage(p, pool, slots, highlights ? undefined : spread(pool, slots.length));
  const portrait = fmt.height > fmt.width;
  slots.forEach((slot, i) => {
    const { asset: a, from, moment, at, speed } = picks[i]!;
    const shot: Shot = {
      id: `s${String(i + 1).padStart(2, "0")}`,
      track: pic,
      label: a.label ?? a.id,
      fidelity: "rough",
      content: { kind: "clip", asset: a.id },
    };
    if (i > 0) shot.start = slot.beats[0]!.at;
    if (shot.content.kind === "clip" && a.kind === "video" && a.duration) {
      if (moment && at) shot.content.sync = { moment: moment.id, at };
      else shot.content.in = from;
      if (speed) shot.content.speed = speed;
      if (moment) shot.intent = slot.drop && at ? `Land “${moment.label}” on the drop` : `Show “${moment.label}”`;
    }
    const sourcePortrait = (a.height ?? 0) > (a.width ?? 0);
    if (shot.content.kind === "clip" && a.width && sourcePortrait !== portrait) {
      shot.content.reframe = { [format]: momentFocus(a, moment) };
    }
    p.shots.push(shot);
  });
  const strategy = opts.include ? "explicit order" : highlights ? "highlights" : "chronological";
  const synced = picks.filter((pick) => pick.at).length;
  summary.push(`${strategy}: ${slots.length} cuts from ${new Set(picks.map((u) => u.asset.id)).size} of ${pool.length} clips and photos, ${synced} moments on beats`);
  const drop = picks[slots.findIndex((s) => s.drop)];
  if (drop) summary.push(`Drop: ${drop.asset.label ?? drop.asset.id}${drop.at && drop.moment ? ` · “${drop.moment.label}” at ${drop.moment.t}s in source` : " · no synced moment"}`);
  const slowed = picks.filter((pick) => pick.speed);
  if (slowed.length) summary.push(`Review short clips slowed to fit: ${[...new Set(slowed.map((pick) => pick.asset.id))].join(", ")}`);

  if (opts.title !== false && firstSection) {
    p.shots.push({
      id: "t1",
      track: txt,
      label: "Title",
      end: bars > 2 ? { kind: "beat", unit: "bar", n: 2, from: firstSection.id } : { kind: "end" },
      fidelity: "rough",
      content: { kind: "text", text: opts.title ?? p.title, style: "title-bold" },
    });
  }

  // The new s01 may show entirely different footage. Keep notes on a unique reuse of the same
  // source, or at the original playhead when the shot was dropped or the match is ambiguous.
  const originals = new Map(input.shots.map((s) => [s.id, s]));
  const byAsset = new Map<string, string | undefined>();
  for (const s of p.shots) {
    if (s.track !== pic || s.content.kind !== "clip") continue;
    const asset = s.content.asset;
    byAsset.set(asset, byAsset.has(asset) ? undefined : s.id);
  }
  p.notes = p.notes.map((n): Note => {
    if (n.target.kind !== "shot") return n;
    const targets = noteShots(n.target).flatMap((id) => {
      const old = originals.get(id);
      if (old && !replaced.has(old.track)) return [id];
      const match = old?.content.kind === "clip" && byAsset.get(old.content.asset);
      return match ? [match] : [];
    });
    return { ...n, target: onShots([...new Set(targets)]) ?? { kind: "time", t: n.at ?? 0 } };
  });
  p.stages.structure = { ...p.stages.structure, status: "done", summary: summary[0] };
  if (p.stages.assemble.status !== "done") p.stages.assemble = { ...p.stages.assemble, status: "active" };
  return { project: p, summary };
}

/** Keep the actual beat positions alongside their anchors so selection and playback use the same grid. */
function musicSlots(tl: Timeline, sections: MusicSection[], meter: number, beatsPerCut?: AssembleOptions["beatsPerCut"]): Slot[] {
  const pace = { ...PACE, ...beatsPerCut };
  if (Object.values(pace).some((n) => !Number.isInteger(n) || n <= 0)) throw new Error("Beats per cut must be positive whole numbers");
  const slots: Slot[] = [];
  let hasDrop = false;
  for (const sec of tl.sections.length ? tl.sections : [{ id: undefined, start: 0, end: tl.duration }]) {
    const base = tl.beats.findIndex((b) => b.t >= sec.start - 1e-3);
    if (base < 0) continue;
    const section = sections.find((s) => s.id === sec.id);
    const every = pace[section?.level ?? "mid"];
    for (let j = 0; ; j++) {
      const beat = tl.beats[base + j];
      if (!beat || beat.t >= sec.end - 1e-3) break;
      const at: Anchor = beat.bar && j % meter === 0
        ? { kind: "beat", unit: "bar", n: j / meter, from: sec.id }
        : { kind: "beat", n: j, from: sec.id };
      const prev = slots.at(-1);
      if (!prev || (j % every === 0 && beat.t < tl.duration - 0.5 && beat.t - prev.start >= 0.25)) {
        const drop: boolean = !hasDrop && !!section && isDrop(section);
        if (prev) prev.end = beat.t;
        slots.push({ start: prev ? beat.t : 0, end: tl.duration, beats: [], drop, high: section?.level === "high" });
        hasDrop ||= drop;
      }
      slots.at(-1)!.beats.push({ t: beat.t, at });
    }
  }
  return slots.length ? slots : [{ start: 0, end: tl.duration, beats: [], drop: false, high: false }];
}

function ensureTrack(p: Project, kind: "picture" | "text", id: string, label: string): string {
  const t = p.tracks.find((x) => x.kind === kind);
  if (t) return t.id;
  p.tracks.push({ id, kind, label });
  return id;
}

/** Spread shots across the whole shoot in order, giving longer clips more slots when footage is scarce. */
function spread(pool: Asset[], count: number): Asset[] {
  const source = pool.length >= count ? pool : pool.flatMap((a) => {
    const parts = a.kind === "video" && a.duration ? Math.max(1, Math.min(4, Math.floor(a.duration / 6))) : 1;
    return Array<Asset>(parts).fill(a);
  });
  return Array.from({ length: count }, (_, i) => source[Math.floor(((i + 0.5) * source.length) / count)]!);
}

const round = (x: number) => Math.round(x * 1000) / 1000;
