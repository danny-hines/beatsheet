/**
 * Reading movement from frames: which stretch of a cut to look at, which frames to draw, and what their differences
 * say. The engine draws them (packages/engine/src/motion.ts); everything here is arithmetic, so it can be tested.
 */
import type { Timeline } from "./resolve.ts";
import { transitionOverlap } from "./transitions.ts";
import type { Project } from "./types.ts";

export type MotionProfile = {
  /** How fast the picture changes between neighbouring frames: share of full scale per second. */
  speed: number[];
  peak: number;
  /** The same as a line of blocks, to read at a glance. */
  spark: string;
  notes: string[];
};

/** The stretch to look at: a range, a whole shot, or the way `into` a shot from the one before it. */
export function motionWindow(p: Project, tl: Timeline, opts: { shot?: string; into?: string; from?: number; to?: number }): { from: number; to: number } {
  const end = Number.isFinite(tl.duration) && tl.duration > 0 ? tl.duration : 1;
  const within = (from: number, to: number) => {
    const a = Math.min(Math.max(0, from), end);
    const b = Math.min(Math.max(0, to), end);
    if (!(b > a)) throw new Error("That stretch of the cut is empty.");
    return { from: a, to: b };
  };
  const id = opts.into ?? opts.shot;
  if (id === undefined) return within(opts.from ?? 0, opts.to ?? (opts.from ?? 0) + 2);
  const r = tl.shots.find((s) => s.id === id);
  if (!r || !Number.isFinite(r.start) || !(r.end > r.start)) throw new Error(`No shot ${id} in this format.`);
  if (opts.into === undefined) return within(r.start + (opts.from ?? 0), opts.to === undefined ? r.end : Math.min(r.end, r.start + opts.to));
  const shot = p.shots.find((s) => s.id === id);
  const takes = transitionOverlap(shot) || (shot?.transition ? shot.transition.duration ?? 0.35 : 0.2);
  // Without a transition a designed shot makes its own entrance, which takes about as long as a camera move.
  if (!shot?.transition && shot?.content.kind === "coded") return within(r.start - 0.4, Math.min(r.end, r.start + 1.4));
  return within(r.start - 0.2, Math.min(r.end, r.start + takes + 0.3));
}

/** Whole frames, evenly spread over the stretch, never the same one twice. */
export function sampleFrames(from: number, to: number, fps: number, total: number, count: number): number[] {
  const first = Math.min(total - 1, Math.max(0, Math.round(from * fps)));
  const last = Math.min(total - 1, Math.max(first, Math.round(to * fps)));
  const n = Math.max(2, Math.min(36, Math.round(count)));
  const out = new Set<number>();
  for (let i = 0; i < n; i++) out.add(Math.round(first + ((last - first) * i) / (n - 1)));
  return [...out];
}

const BLOCKS = "▁▂▃▄▅▆▇█";

/** `changes[i]` is how much differs between the frames at `times[i]` and `times[i + 1]`, 0..1. */
export function motionProfile(times: number[], changes: number[]): MotionProfile {
  const speed = changes.map((c, i) => c / Math.max(1e-6, times[i + 1]! - times[i]!));
  const peak = Math.max(0, ...speed);
  const spark = speed.map((v) => (peak > 0 ? BLOCKS[Math.min(7, Math.floor((v / peak) * 7.999))] : BLOCKS[0])).join("");
  const notes: string[] = [];
  if (peak < 0.02) return { speed, peak, spark, notes: ["Nothing moves here."] };
  // One step far above both neighbours is a cut or something popping on, not a move.
  speed.forEach((v, i) => {
    const near = Math.max(speed[i - 1] ?? 0, speed[i + 1] ?? 0);
    if (changes[i]! > 0.06 && v > 4 * Math.max(near, 0.02)) notes.push(`A jump at ${times[i + 1]!.toFixed(2)}s: the picture changes at once, with no movement leading in or out.`);
  });
  // A move that's still near its fastest when it ends reads as hitting a wall.
  for (let i = 1; i < speed.length - 1; i++)
    if (speed[i]! > 0.6 * peak && speed[i - 1]! > 0.35 * peak && speed[i + 1]! < 0.04 * peak) notes.push(`It stops dead at ${times[i + 1]!.toFixed(2)}s: ease out for longer.`);
  let since = 0;
  for (let i = 0; i <= speed.length; i++) {
    if (i < speed.length && speed[i]! < 0.004) continue;
    const held = times[i]! - times[since]!;
    if (i > since && held >= 0.8) notes.push(`Still from ${times[since]!.toFixed(2)}s to ${times[i]!.toFixed(2)}s.`);
    since = i + 1;
  }
  return { speed, peak, spark, notes };
}
