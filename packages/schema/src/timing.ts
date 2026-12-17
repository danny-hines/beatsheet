/** Compare the timing a viewer gets, including changes caused upstream by a line, cue or shared asset. */
import { rampAt } from "./keys.ts";
import { resolveTimeline, type Diagnostic, type ResolvedSfx, type ResolvedShot, type Timeline } from "./resolve.ts";
import type { Anchor, Project } from "./types.ts";

/** Seconds. A null boundary failed to resolve. An absent span means the item isn't in that version. */
export type TimingSpan = { start: number | null; end: number | null; source?: number | null };
export type TimingChange = {
  id: string;
  label: string;
  picture: boolean;
  locked: boolean;
  before?: TimingSpan;
  after?: TimingSpan;
  /** Moved counts start changes. Resized counts end-only changes, e.g. the shot before a moved cut. */
  kind: "same" | "moved" | "resized" | "slipped" | "added" | "removed" | "unresolved" | "fixed";
};
export type FormatTimingDiff = {
  id: string;
  label: string;
  formatChange?: "added" | "removed";
  beforeDuration: number | null;
  afterDuration: number | null;
  changed: boolean;
  /** At least one snapshot needs compiled scene events to resolve fully. */
  needsSceneEvents?: boolean;
  shots: TimingChange[];
  cues: TimingChange[];
  sfx: TimingChange[];
  /** Only new failures. A missing section may affect dozens of different anchors. */
  errors: { message: string; where: string[] }[];
};

const finite = (t?: number) => t !== undefined && Number.isFinite(t) ? t : null;
const equal = (a: number | null, b: number | null) => a === b || (a !== null && b !== null && Math.abs(a - b) < 1e-6);

function kind(before?: TimingSpan, after?: TimingSpan): TimingChange["kind"] {
  if (!before) return "added";
  if (!after) return "removed";
  const sameStart = equal(before.start, after.start);
  const sameEnd = equal(before.end, after.end);
  const sameSource = before.source === undefined || after.source === undefined || equal(before.source, after.source);
  if (sameStart && sameEnd && sameSource) return "same";
  if (after.start === null || after.end === null || after.source === null) return "unresolved";
  if (before.start === null || before.end === null || before.source === null) return "fixed";
  if (!sameStart) return "moved";
  return sameEnd ? "slipped" : "resized";
}

type Timed = { id: string; start: number; end: number; sourceIn?: number; trackFrom?: number };
function span(item?: Timed): TimingSpan | undefined {
  if (!item) return undefined;
  const source = item.sourceIn ?? item.trackFrom;
  return { start: finite(item.start), end: finite(item.end), ...(source !== undefined ? { source: finite(source) } : {}) };
}

function compareItems<T extends Timed>(
  before: T[] = [],
  after: T[] = [],
  details: (item: T) => { label: string; picture?: boolean; locked?: boolean },
): TimingChange[] {
  const old = new Map(before.map((r) => [r.id, r]));
  const current = new Map(after.map((r) => [r.id, r]));
  // Keep timeline order, with removed items last. IDs, not positions, pair up after a reorder.
  return [...after, ...before.filter((r) => !current.has(r.id))].map((item) => {
    const a = span(old.get(item.id));
    const b = span(current.get(item.id));
    return { id: item.id, picture: false, locked: false, ...details(item), before: a, after: b, kind: kind(a, b) };
  });
}

const missingSceneEvent = /^shot "(.+)" has no scene event "(.+)"$/;
function newErrors(before: Diagnostic[] = [], after: Diagnostic[] = []): FormatTimingDiff["errors"] {
  const previous = new Set(before.map((d) => JSON.stringify([d.where, d.message])));
  const groups = new Map<string, string[]>();
  for (const d of after) {
    if (previous.has(JSON.stringify([d.where, d.message]))) continue;
    // Snapshots contain project data only. The renderer supplies events from compiled scenes.
    const message = d.message.replace(missingSceneEvent, 'Preview shot "$1" to check scene event "$2"');
    const where = groups.get(message);
    if (where) where.push(d.where);
    else groups.set(message, [d.where]);
  }
  return [...groups].map(([message, where]) => ({ message, where }));
}

// A one-shot has only a start unless the project specifies a trim duration.
const soundSpan = (s: ResolvedSfx) => ({ id: s.id, sound: s.sound, start: s.t, end: s.end ?? s.t + (s.dur ?? 0) });

/** An untrimmed generated take starts at zero, which the resolver leaves implicit. */
function shotSpans(project: Project, timeline?: Timeline) {
  if (!timeline) return;
  const takes = new Set(project.shots.filter((s) => s.content.kind === "generated" && s.content.take).map((s) => s.id));
  return timeline.shots.map((s) => s.sourceIn === undefined && takes.has(s.id) ? { ...s, sourceIn: 0 } : s);
}

function lockedShots(project: Project) {
  const tracks = new Set(project.tracks.filter((t) => t.locked).map((t) => t.id));
  return new Set(project.shots.filter((s) => s.locked || tracks.has(s.track)).map((s) => s.id));
}

/** One result per output format. Added and removed formats never fall back to another timeline. */
export function compareTiming(before: Project, after: Project): FormatTimingDiff[] {
  const assets = new Map([...before.assets, ...after.assets].map((a) => [a.id, a.label ?? a.id]));
  const labels = new Map([...before.shots, ...after.shots].map((s) => [s.id, s.label ?? s.id]));
  const tracks = new Map([...before.tracks, ...after.tracks].map((t) => [t.id, t.kind]));
  const locked = new Set([...lockedShots(before), ...lockedShots(after)]);
  const old = new Set(before.formats.map((f) => f.id));
  const current = new Set(after.formats.map((f) => f.id));
  return [...after.formats, ...before.formats.filter((f) => !current.has(f.id))].map(({ id, label }) => {
    const a = old.has(id) ? resolveTimeline(before, id) : undefined;
    const b = current.has(id) ? resolveTimeline(after, id) : undefined;
    const beforeDuration = finite(a?.duration);
    const afterDuration = finite(b?.duration);
    const shots = compareItems(shotSpans(before, a), shotSpans(after, b), (r) => ({
      label: labels.get(r.id) ?? r.id, picture: tracks.get(r.track) === "picture", locked: locked.has(r.id),
    }));
    const cues = compareItems(a?.cues, b?.cues, (r) => ({ label: assets.get(r.asset) ?? r.asset }));
    const sfx = compareItems(a?.sfx.map(soundSpan), b?.sfx.map(soundSpan), (r) => ({ label: assets.get(r.sound) ?? r.sound }));
    const errors = newErrors(a?.diagnostics, b?.diagnostics);
    const needsSceneEvents = [a, b].some((tl) => tl?.diagnostics.some((d) => missingSceneEvent.test(d.message)));
    const formatChange = !a ? "added" : !b ? "removed" : undefined;
    const itemsChanged = [shots, cues, sfx].some((rows) => rows.some((r) => r.kind !== "same"));
    const changed = !!formatChange || !equal(beforeDuration, afterDuration) || errors.length > 0 || itemsChanged;
    return { id, label, formatChange, beforeDuration, afterDuration, changed, needsSceneEvents, shots, cues, sfx, errors };
  });
}

/** Compact handoff text. Prefer how many cuts moved over also counting the tails that followed. */
export function describeTiming(diff: FormatTimingDiff): string {
  if (!diff.changed) return diff.needsSceneEvents ? "Check scene timing in preview" : "Timing unchanged";
  const bits: string[] = [];
  const count = (n: number, word: string) => n + " " + word + (n === 1 ? "" : "s");
  const summarize = (items: TimingChange[], noun: string) => {
    const moved = items.filter((r) => r.kind === "moved").length;
    const slipped = items.filter((r) => r.kind === "slipped").length;
    if (moved) bits.push(count(moved, noun) + " moved");
    if (slipped) bits.push(count(slipped, noun) + " slipped");
    if (!moved && !slipped) {
      const changes = items.filter((r) => r.kind !== "same" && r.kind !== "unresolved");
      if (!changes.length) return;
      const action = changes.every((r) => r.kind === "resized") ? "changed length"
        : changes.every((r) => r.kind === "added") ? "added"
        : changes.every((r) => r.kind === "removed") ? "removed"
        : "changed";
      bits.push(count(changes.length, noun) + " " + action);
    }
  };
  if (diff.formatChange) bits.push("Format " + diff.formatChange);
  else {
    const pictures = diff.shots.filter((s) => s.picture);
    if (pictures.some((s) => s.kind !== "same")) {
      summarize(pictures, "shot");
      summarize(diff.shots.filter((s) => !s.picture && s.kind === "slipped"), "layer");
    } else summarize(diff.shots, "layer");
    summarize(diff.cues, "music cue");
    summarize(diff.sfx, "sound effect");
  }
  if (diff.errors.length) bits.push(count(diff.errors.length, "timing issue"));
  return bits.join(", ") || (equal(diff.beforeDuration, diff.afterDuration) ? "Timing changed" : "Duration changed");
}

type SectionUse = { anchor: Extract<Anchor, { kind: "section" | "beat" }>; only?: string[]; shot?: string };

/** Visit only the cut's editable anchors. Shot props, notes and asset metadata can also contain arbitrary JSON. */
function sectionUses(p: Project) {
  const uses = new Map<string, SectionUse[]>();
  const add = (anchor?: Anchor, only?: string[], shot?: string) => {
    if (anchor?.kind !== "section" && anchor?.kind !== "beat") return;
    const id = anchor.kind === "section" ? anchor.section : anchor.from;
    if (!id) return;
    if (!uses.has(id)) uses.set(id, []);
    uses.get(id)!.push({ anchor, only, shot });
  };
  add(p.end);
  for (const m of p.markers ?? []) add(m.at);
  for (const s of p.shots) {
    add(s.start, s.only, s.id);
    add(s.end, s.only, s.id);
    if (s.content.kind === "clip") add(s.content.sync?.at, s.only, s.id);
  }
  for (const c of p.music?.cues ?? []) {
    add(c.start, c.only);
    add(c.end, c.only);
    add(c.sync?.at, c.only);
  }
  for (const s of p.sfx ?? []) {
    add(s.at, s.only);
    add(s.end, s.only);
    for (const point of s.env ?? []) add(point.at, s.only);
  }
  return uses;
}

function retarget(p: Project, missing: string, replacement: string): Project {
  const { shots, music, markers, sfx, end } = p;
  const next = { ...p, ...structuredClone({ shots, music, markers, sfx, end }) };
  for (const { anchor } of sectionUses(next).get(missing) ?? []) {
    if (anchor.kind === "section") anchor.section = replacement;
    else anchor.from = replacement;
  }
  return next;
}

const missingIn = (tl: Timeline, id: string) => tl.diagnostics.some((d) => d.message === `no music section "${id}" plays in this cut`);
const usedIn = (uses: SectionUse[], format: string) => uses.some((u) => !u.only || u.only.includes(format));

/** A later section can resolve cleanly but leave a short take playing well past its last frame. */
function fitsSource(p: Project, r: ResolvedShot) {
  const c = p.shots.find((s) => s.id === r.id)!.content;
  if (c.kind !== "clip" && c.kind !== "generated") return true;
  const asset = p.assets.find((a) => a.id === (c.kind === "clip" ? c.asset : c.take));
  if (asset?.kind !== "video" || asset.duration === undefined) return true;
  const seconds = r.end - r.start;
  const start = r.sourceIn ?? 0;
  const speed = c.kind === "clip" ? c.speed ?? 1 : 1;
  const ramp = c.kind === "clip" ? c.ramp : undefined;
  const span = c.kind === "clip" && c.freeze ? 0 : ramp ? rampAt(speed, ramp.to, seconds, seconds, ramp.ease).source : seconds * speed;
  return start >= -1e-6 && start + span <= asset.duration + 1e-6;
}

/** Two different times may still round to the same output frame. Check the part inside the cut. */
function playableRanges(before: Timeline, after: Timeline, fps: number) {
  const frame = (t: number) => Math.round(t * fps);
  const limit = (end: number, duration: number) => Number.isFinite(duration) ? Math.min(end, duration) : end;
  const valid = (a: { start: number; end: number }, b: { start: number; end: number }) => {
    const end = limit(b.end, after.duration);
    if (Object.is(a.start, b.start) && Object.is(limit(a.end, before.duration), end)) return true;
    return b.start >= 0 && Number.isFinite(end) && frame(end) > frame(b.start);
  };
  if (!valid({ start: 0, end: before.duration }, { start: 0, end: after.duration })) return false;
  if (!after.shots.every((s, i) => valid(before.shots[i]!, s))) return false;
  if (!after.cues.every((c, i) => valid(before.cues[i]!, c))) return false;
  return after.sfx.every((s, i) => {
    if (s.end === undefined && s.dur === undefined) return true; // untrimmed one-shots are point events
    return valid(soundSpan(before.sfx[i]!), soundSpan(s));
  });
}

/** A repair can also move the end of a locked shot chained to an unlocked one. Check the result in every format. */
function safeRepair(next: Project, timelines: Timeline[], locked: Set<string>, uses: SectionUse[], replacement: string) {
  return timelines.every((before) => {
    const after = resolveTimeline(next, before.format);
    if (newErrors(before.diagnostics, after.diagnostics).length) return false;
    if (!playableRanges(before, after, next.formats.find((f) => f.id === before.format)!.fps)) return false;
    if (usedIn(uses, before.format) && !after.sections.some((s) => s.id === replacement && s.end > s.start)) return false;
    return before.shots.every((s, i) => {
      const r = after.shots[i]!;
      const same = equal(finite(s.start), finite(r.start)) && equal(finite(s.end), finite(r.end)) && equal(finite(s.sourceIn), finite(r.sourceIn));
      return same || (!locked.has(s.id) && fitsSource(next, r));
    });
  });
}

type SectionRepair = { missing: string; options: { id: string; label: string; count: number }[] };

/** Only offer a cut-wide change when the old ID fails everywhere it is referenced. */
export function sectionRepairs(project: Project, format: string): SectionRepair[] {
  if (!project.formats.some((f) => f.id === format)) return [];
  if (project.stages.structure.locked || project.stages.assemble.locked || project.stages.sound.locked) return [];
  const active = resolveTimeline(project, format);
  if (!active.diagnostics.length) return [];
  const timelines = project.formats.map((f) => f.id === format ? active : resolveTimeline(project, f.id));
  const locked = lockedShots(project);
  const repairs: SectionRepair[] = [];
  for (const [missing, uses] of sectionUses(project)) {
    if (!missingIn(active, missing) || uses.some((u) => u.shot && locked.has(u.shot))) continue;
    if (timelines.some((tl) => usedIn(uses, tl.format) && !missingIn(tl, missing))) continue;
    const options = active.sections
      .filter((s) => safeRepair(retarget(project, missing, s.id), timelines, locked, uses, s.id))
      .map(({ id, label }) => ({ id, label, count: uses.length }));
    if (options.length) repairs.push({ missing, options });
  }
  return repairs;
}

/** Revalidate at edit time so a stale choice or a newly locked shot can't partially change the cut. */
export function repairSection(project: Project, format: string, missing: string, replacement: string): Project {
  const repair = sectionRepairs(project, format).find((r) => r.missing === missing);
  return repair?.options.some((o) => o.id === replacement) ? retarget(project, missing, replacement) : project;
}
