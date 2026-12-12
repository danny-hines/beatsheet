/** Source selection for a montage, using only the editor's logs and the music grid. */
import { subjectAt } from "./frame.ts";
import type { Anchor, Asset, Moment, Project, Reframe } from "./types.ts";

export type BeatPoint = { t: number; at: Anchor };
export type Slot = { start: number; end: number; beats: BeatPoint[]; drop: boolean; high: boolean };
type Placement = {
  asset: Asset;
  from: number;
  speed?: number;
  moment?: Moment;
  at?: Anchor;
  /** Bring the picture in one beat before the drop so the viewer sees the action begin. */
  pickup?: BeatPoint;
};
type Range = { start: number; end: number };

const words = (s: string) => new Set(s.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) ?? []);

/** A narrow crop can hide the action entirely. Only follow a track named in the log and present at that moment. */
export function momentFocus(asset: Asset, moment?: Moment): Reframe {
  const center = { x: 0.5, y: 0.5, zoom: 1 };
  if (!moment || !asset.subjects?.length) return center;
  const phrase = (s: string) => s.normalize("NFKD").toLowerCase().replace(/\p{M}/gu, "").match(/[\p{L}\p{N}]+/gu)?.join(" ");
  const action = ` ${phrase(moment.label)} `;
  const matches = asset.subjects.flatMap((track) => {
    const name = phrase(track.label);
    if (!name || !action.includes(` ${name} `) || track.samples.length < 2) return [];
    const box = subjectAt(track, moment.t);
    if (!box) return [];
    const clamp = (v: number) => Math.min(1, Math.max(0, v));
    return [{ follow: track.id, x: clamp(box.x + box.w / 2), y: clamp(box.y + box.h / 2), zoom: 1 }];
  });
  return matches.length === 1 ? matches[0]! : center;
}

/** Cache descriptive features once per asset. Importer-generated tags like "landscape" don't identify a scene. */
function describe(asset: Asset, brief: Set<string>, index: number) {
  const tags = new Set((asset.tags ?? []).filter((t) => !["portrait", "landscape", "square", "long", "interlaced", "high frame rate"].includes(t)));
  const description = [asset.label, ...tags, ...(asset.subjects ?? []).map((s) => s.label)].join(" ");
  const matches = (label: string) => [...words(label)].filter((w) => brief.has(w)).length;
  const moments = (asset.moments ?? [])
    .filter((m) => m.t >= 0 && m.t < (asset.duration ?? 0))
    .map((m) => ({ m, strength: (m.score ?? 0.5) + Math.min(0.2, matches(m.label) * 0.1) }))
    .sort((a, b) => b.strength - a.strength);
  const wide = /\b(wide|establishing|aerial|drone|skyline|panorama|sunrise)\b/i.test(description);
  const people = /\b(family|group|friends|hug|smiling|reunion|portrait|goodbye)\b/i.test(description);
  return { asset, tags, index, moments, wide, people, quality: (asset.rating || 2.5) + Math.min(1.5, matches(description) * 0.75) };
}

type Candidate = ReturnType<typeof describe>;

/** When a clip has alternate generated takes, avoid repeating the same requested shot. */
function sameTakeGroup(a: Asset, b: Asset) {
  return a.provenance?.source === "generated" && !!a.provenance.prompt && a.provenance.prompt === b.provenance?.prompt;
}

/**
 * Fit a source window around an actual beat. Never clamp a sync point to a different frame and still call it synced.
 * The first beat after the cut usually gives a useful lead-in. On a drop the first beat itself is the target.
 */
function place(c: Candidate, slot: Slot, used: Range[], pickup?: BeatPoint): Placement {
  const { asset } = c;
  const duration = asset.duration;
  if (asset.kind !== "video" || !duration) return { asset, from: 0 };
  const length = slot.end - slot.start;
  if (duration < length - 1e-6) return { asset, from: 0, speed: duration / length };
  const free = (start: number, end: number) => !used.some((r) => r.start < end - 1e-6 && r.end > start + 1e-6);
  const beats = slot.drop ? slot.beats.slice(0, 1) : [...slot.beats.slice(1), ...slot.beats.slice(0, 1)];
  for (const { m } of c.moments) {
    for (const beat of beats) {
      const end = m.t + (slot.end - beat.t);
      if (end > duration + 1e-6) continue;
      const lead = pickup && m.t >= beat.t - pickup.t ? pickup : undefined;
      const from = m.t - (beat.t - (lead?.t ?? slot.start));
      if (from >= 0 && free(from, end)) return { asset, from, moment: m, at: beat.at, pickup: lead };
    }
  }

  // Near a source edge there may be no beat that fits. Keep the action in view without claiming beat sync.
  for (const { m } of c.moments) {
    const from = Math.max(0, Math.min(duration - length, m.t - length / 2));
    if (free(from, from + length)) return { asset, from, moment: m };
  }

  // Use the middle of the largest untapped stretch before replaying the same material.
  let start = 0;
  let best = 0;
  let size = 0;
  for (const r of [...used, { start: duration, end: duration }]) {
    if (r.start - start > size) {
      best = start;
      size = r.start - start;
    }
    start = Math.max(start, r.end);
  }
  return { asset, from: Math.max(0, Math.min(duration - length, best + (size - length) / 2)) };
}

/** Reserve the musical payoff and bookends, then distribute key moments throughout the cut. */
export function selectFootage(project: Project, pool: Asset[], slots: Slot[], ordered?: Asset[]): Placement[] {
  const brief = words([project.brief.goal, project.spec.purpose, ...(project.spec.tone ?? project.brief.tone ?? [])].join(" "));
  const candidates = pool.map((a, i) => describe(a, brief, i));
  const byId = new Map(candidates.map((c) => [c.asset.id, c]));
  const picks: Placement[] = [];
  const used = new Map<string, Range[]>();
  const drop = slots.findIndex((s) => s.drop);
  const order = new Set<number>();
  if (drop >= 0) order.add(drop);
  if (!ordered) {
    order.add(0);
    order.add(slots.length - 1);
    // Give high points a slot near when they happened before the opening consumes all the best footage.
    for (const c of candidates) {
      if (c.moments.length) order.add(Math.round((c.index / Math.max(1, pool.length - 1)) * (slots.length - 1)));
    }
  }
  slots.forEach((_, i) => order.add(i));

  for (const i of order) {
    const slot = slots[i]!;
    const previous = slots[i - 1];
    const pickup = slot.drop && previous && previous.beats.length >= 2 ? previous.beats.at(-1) : undefined;
    const neighbors = [picks[i - 1], picks[i + 1]].flatMap((p) => (p ? [byId.get(p.asset.id)!] : []));
    const position = i / Math.max(1, slots.length - 1);
    let top = -Infinity;
    let choice: Placement | undefined;
    for (const c of ordered ? [byId.get(ordered[i]!.id)!] : candidates) {
      const ranges = used.get(c.asset.id) ?? [];
      const pick = place(c, slot, ranges, pickup);
      // One point is about a star. Preserve the shoot's progression where there's no stronger signal.
      let score = c.quality;
      if (!slot.drop) score -= Math.abs(c.index / Math.max(1, pool.length - 1) - position) * 6;
      if (pick.at && slot.drop) score += 10 + 10 * (pick.moment?.score ?? 0.5);
      else if (pick.moment) score += (slot.high ? 4 : 2) * (pick.moment.score ?? 0.5);
      if (i === 0 && c.wide) score += 4;
      if (i === slots.length - 1 && c.people) score += 3;
      if (pick.speed) score -= 50;
      score -= 10 * ranges.length;
      for (const neighbor of neighbors) {
        if (neighbor.asset.id === c.asset.id || sameTakeGroup(neighbor.asset, c.asset)) score -= 15;
        else if ([...neighbor.tags].some((tag) => c.tags.has(tag))) score -= 1;
      }
      if (score > top) {
        top = score;
        choice = pick;
      }
    }
    const pick = choice!;
    if (pick.pickup && previous) {
      previous.end = slot.start = pick.pickup.t;
      previous.beats.pop();
      slot.beats.unshift(pick.pickup);
    }
    const ranges = used.get(pick.asset.id) ?? [];
    ranges.push({ start: pick.from, end: pick.from + (slot.end - slot.start) * (pick.speed ?? 1) });
    used.set(pick.asset.id, ranges.sort((a, b) => a.start - b.start));
    picks[i] = pick;
  }
  return picks;
}
