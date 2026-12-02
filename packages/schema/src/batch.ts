/**
 * What an agent receives for a batch of notes: each note with the shot, line or region it points at, already
 * resolved, so the agent opens only what it needs instead of re-reading the whole project.
 */
import { describeAnchor, describeTarget, formatTime } from "./describe.ts";
import { blockoutDuration } from "./make.ts";
import { resolveTimeline, type ResolvedShot, type Timeline } from "./resolve.ts";
import { noteShots, type Note, type Project, type Shot } from "./types.ts";

export type BatchShot = { id: string; label?: string; kind: string; fidelity: string; plays?: string; startsOn: string; content: string; intent?: string; blockout?: string };

export type BatchNote = {
  id: string;
  note: string;
  on: string;
  at?: string;
  format: string;
  stage?: string;
  shot?: BatchShot;
  /** For a note left on several shots at once: each of them, in the order they play. */
  shots?: BatchShot[];
  line?: { id: string; text?: string; plays?: string };
  /** For a note on a stretch of the cut: the shots that play in it. */
  range?: { from: string; to: string; shots: string[] };
  region?: { x: number; y: number; w: number; h: number };
};

export type Batch = {
  project: { id: string; title: string; cut: string; file?: string; recipe: string; codeRoot?: string; sources: string[] };
  notes: BatchNote[];
};

export function shotContentSummary(s: Shot, p: Project): string {
  const c = s.content;
  const label = (id: string) => p.assets.find((a) => a.id === id)?.label ?? id;
  switch (c.kind) {
    case "clip":
      return `${label(c.asset)} (${c.asset})`;
    case "generated":
      return c.take ? `${label(c.take)} (${c.take})` : `generated, no take chosen: ${c.prompt}`;
    case "coded":
      return c.component;
    case "text":
      return `text "${c.text}"`;
    case "placeholder":
      return `placeholder: ${c.description}`;
  }
}

export function buildBatch(p: Project, notes: Note[], opts: { file?: string } = {}): Batch {
  const timelines = new Map<string, Timeline>();
  const tlFor = (format: string) => {
    if (!timelines.has(format)) timelines.set(format, resolveTimeline(p, format));
    return timelines.get(format)!;
  };
  return {
    project: { id: p.id, title: p.title, cut: p.cut.id, file: opts.file, recipe: p.recipe, codeRoot: p.codeRoot, sources: p.sources.map((x) => x.path) },
    notes: notes.map((n) => {
      const format = n.format ?? p.formats[0]!.id;
      const tl = tlFor(format);
      const out: BatchNote = { id: n.id, note: n.text, on: describeTarget(n.target, p), format, stage: n.stage };
      if (n.at !== undefined) out.at = formatTime(n.at);
      const t = n.target;
      const shots = noteShots(t)
        .map((id) => ({ s: p.shots.find((x) => x.id === id), r: tl.shots.find((x) => x.id === id) }))
        .filter((x): x is { s: Shot; r: ResolvedShot | undefined } => !!x.s)
        .sort((a, b) => (a.r?.start ?? Infinity) - (b.r?.start ?? Infinity))
        .map(({ s, r }): BatchShot => ({
          id: s.id,
          label: s.label,
          kind: s.content.kind,
          fidelity: s.fidelity,
          plays: r ? `${formatTime(r.start)}–${formatTime(r.end)}` : undefined,
          startsOn: s.start ? describeAnchor(s.start, p) : "end of previous shot",
          content: shotContentSummary(s, p),
          intent: s.intent,
          ...(s.blockout
            ? {
                blockout: `${blockoutDuration(s.blockout)}s · ${s.blockout.mode ?? "video"} · ${s.blockout.beats.map((b) => `${b.label ?? b.id} (${b.component === "kit:Previs" ? String((b.props as { move?: string } | undefined)?.move ?? "push-in") : b.component}, ${b.duration}s)`).join(" → ")}${s.blockout.note ? ` — ${s.blockout.note}` : ""}`,
              }
            : {}),
        }));
      if (shots.length > 1) out.shots = shots;
      else if (shots[0]) out.shot = shots[0];
      if (t.kind === "line" || t.kind === "word") {
        const r = tl.lines.find((l) => l.id === t.line);
        out.line = { id: t.line, text: r?.text, plays: r ? `${formatTime(r.start)}–${formatTime(r.end)}` : undefined };
      }
      if (t.kind === "range") {
        const inside = tl.shots.filter((r) => r.end > t.from + 1e-3 && r.start < t.to - 1e-3).map((r) => r.id);
        out.range = { from: formatTime(t.from), to: formatTime(t.to), shots: inside };
      }
      if (n.region) out.region = n.region;
      return out;
    }),
  };
}

/**
 * Resolves the set of shot IDs targeted by a batch of notes.
 * Returns `scoped: false` when there are no notes or when any note targets the whole cut, an asset, or a cast member.
 */
export function batchShotIds(p: Project, notes: Note[], format?: string): { scoped: boolean; shotIds: Set<string> } {
  const shotIds = new Set<string>();
  if (!notes.length) return { scoped: false, shotIds };
  const tlCache = new Map<string, Timeline>();
  const tlFor = (fmt: string) => {
    let tl = tlCache.get(fmt);
    if (!tl) {
      tl = resolveTimeline(p, fmt);
      tlCache.set(fmt, tl);
    }
    return tl;
  };
  for (const n of notes) {
    const t = n.target;
    if (t.kind === "project" || t.kind === "asset" || t.kind === "section" || t.kind === "cue") {
      return { scoped: false, shotIds };
    }
    for (const sid of noteShots(t)) shotIds.add(sid);
    const fmt = n.format ?? format ?? p.formats[0]?.id;
    if (!fmt) continue;
    if (t.kind === "range") {
      const tl = tlFor(fmt);
      for (const r of tl.shots) {
        if (r.end > t.from + 1e-3 && r.start < t.to - 1e-3) shotIds.add(r.id);
      }
    } else if (t.kind === "time") {
      const tl = tlFor(fmt);
      for (const r of tl.shots) {
        if (r.start <= t.t + 1e-3 && r.end >= t.t - 1e-3) shotIds.add(r.id);
      }
    } else if (t.kind === "line" || t.kind === "word") {
      const tl = tlFor(fmt);
      const line = tl.lines.find((l) => l.id === t.line);
      if (line) {
        for (const r of tl.shots) {
          if (r.end > line.start + 1e-3 && r.start < line.end - 1e-3) shotIds.add(r.id);
        }
      }
    }
  }
  return { scoped: shotIds.size > 0, shotIds };
}

/**
 * Audits shot-level edits between `before` and `after`:
 * - `lockedViolations`: shots locked in `before` (by `shot.locked` or a locked track) that were modified or removed.
 * - `changedShots`: every shot added, removed, or modified.
 * - `outOfScopeShots`: changed shots outside the active `working` note batch when that batch targets specific shots.
 */
export function auditShotEdits(
  before: Project,
  after: Project,
  activeNotes: Note[] = [],
): { lockedViolations: string[]; changedShots: string[]; outOfScopeShots: string[] } {
  const lockedTracks = new Set(before.tracks.filter((t) => t.locked).map((t) => t.id));
  const beforeMap = new Map(before.shots.map((s) => [s.id, s]));
  const afterMap = new Map(after.shots.map((s) => [s.id, s]));
  const lockedViolations: string[] = [];
  const changedShots: string[] = [];

  for (const [id, prev] of beforeMap) {
    const next = afterMap.get(id);
    const changed = !next || JSON.stringify(prev) !== JSON.stringify(next);
    if (!changed) continue;
    changedShots.push(id);
    if (prev.locked || lockedTracks.has(prev.track)) {
      lockedViolations.push(id);
    }
  }
  for (const id of afterMap.keys()) {
    if (!beforeMap.has(id)) changedShots.push(id);
  }

  const { scoped, shotIds } = batchShotIds(before, activeNotes);
  const outOfScopeShots = scoped ? changedShots.filter((id) => !shotIds.has(id)) : [];
  return { lockedViolations, changedShots, outOfScopeShots };
}
