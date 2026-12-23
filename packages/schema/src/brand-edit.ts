import { graphicFields } from "./brand.ts";
import { freeShotId } from "./edit.ts";
import { resolveTimeline } from "./resolve.ts";
import type { Anchor, BrandGraphic, Project, Shot, Track } from "./types.ts";

/** Place an independent copy without overwriting footage or changing a chain on another track. */
export function insertBrandGraphic(p: Project, graphic: BrandGraphic, start: Anchor, options?: { lane: string; appendAtEnd?: boolean }): Shot {
  const laneLabel = options?.lane ?? "Brand graphics";
  if (p.stages.assemble.locked || p.stages.craft.locked) throw new Error("Unlock assembly and craft before adding graphics.");
  const duration = graphic.duration ?? 4;
  if (!(duration > 0 && Number.isFinite(duration))) throw new Error("Set a positive graphic duration.");
  const id = freeShotId(p, "graphic");
  const first = p.tracks.find((t) => t.kind === "picture");
  const empty = !p.shots.length && !p.end && !p.music?.cues.length && !p.voice?.lines.length;
  if (empty && (first?.locked || first?.hidden)) throw new Error("The main picture track is locked or hidden.");
  const makeTrack = (kind: "picture" | "overlay"): Track => {
    let key = "graphics";
    for (let i = 2; p.tracks.some((t) => t.id === key); i++) key = "graphics-" + i;
    return { id: key, kind, label: laneLabel };
  };
  let track = empty ? (first ?? makeTrack("picture")) : makeTrack("overlay");
  const shot: Shot = {
    id,
    track: track.id,
    label: graphic.name,
    start,
    duration,
    content: {
      kind: "coded",
      component: graphic.component,
      props: structuredClone(graphic.props),
      brandFields: [...(graphic.fields ?? graphicFields(graphic))],
    },
    knobs: structuredClone(graphic.knobs),
    fidelity: "final",
    captions: graphic.captions,
  };
  const trial = { ...p, tracks: p.tracks.includes(track) ? p.tracks : [...p.tracks, track], shots: [...p.shots, shot] };
  let timelines = p.formats.map((f) => resolveTimeline(trial, f.id));
  // With no music, voice or explicit end defining length, an insertion exactly at the end
  // can extend a picture sequence. Bind to the previous shot, avoiding an end → end cycle.
  const last = first && p.shots.filter((s) => s.track === first.id).at(-1);
  const append = options?.appendAtEnd && first && last && !last.only && !p.end && !p.voice?.lines.length && !p.music?.cues.length
    && timelines.every((tl) => Math.abs((tl.shots.find((s) => s.id === id)?.start ?? NaN) - tl.duration) < 1e-6);
  if (append && first && last) {
    if (first.locked || first.hidden) throw new Error("The main picture track is locked or hidden.");
    track = first;
    shot.track = first.id;
    shot.start = { kind: "shot", shot: last.id, edge: "end" };
    timelines = p.formats.map((f) => resolveTimeline({ ...trial, tracks: p.tracks }, f.id));
  }
  for (const tl of timelines) {
    const r = tl.shots.find((x) => x.id === id);
    if (!r || !Number.isFinite(r.start) || r.start < 0 || !(r.start < tl.duration)) {
      throw new Error("Choose a start inside the cut in every format. Check " + tl.format + ".");
    }
    if (r.end > tl.duration + 0.001) {
      throw new Error("Only " + (tl.duration - r.start).toFixed(2) + "s remain in " + tl.format + ". Shorten the graphic or choose an earlier start.");
    }
  }
  // Reuse a lane only when it holds independent graphics in the same order in all formats.
  let before: string | undefined;
  if (!empty && !append) {
    for (const lane of p.tracks) {
      if (lane.kind !== "overlay" || lane.hidden || lane.locked || lane.label !== laneLabel) continue;
      const others = p.shots.filter((s) => s.track === lane.id);
      if (others.some((s) => s.locked || !s.start || !s.duration || s.only)) continue;
      const positions = timelines.map((tl) => {
        const r = tl.shots.find((x) => x.id === id)!;
        const onLane = tl.shots.filter((x) => x.track === lane.id);
        if (onLane.some((x) => !(x.end <= r.start || x.start >= r.end))) return null;
        return onLane.find((x) => x.start >= r.end)?.id;
      });
      if (positions.some((x) => x === null || x !== positions[0])) continue;
      before = positions[0] ?? undefined;
      track = lane;
      shot.track = track.id;
      break;
    }
  }
  if (!p.tracks.includes(track)) p.tracks.push(track);
  p.shots.splice(before ? p.shots.findIndex((s) => s.id === before) : p.shots.length, 0, shot);
  if (p.brand?.sound && !p.stages.sound.locked && graphic.component === "kit:Brand" && ["opener", "end-card"].includes(String(graphic.props?.variant))) {
    const cues = (p.sfx ??= []);
    let key = id + "-sound";
    for (let i = 2; cues.some((q) => q.id === key); i++) key = id + "-sound-" + i;
    cues.push({ id: key, at: { kind: "shot", shot: id }, sound: p.brand.sound, align: "start", dur: shot.duration });
  }
  return shot;
}
