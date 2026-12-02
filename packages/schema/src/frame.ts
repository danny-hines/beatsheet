/**
 * Where things in a source picture end up in the frame: subject tracks over time, and the "cover" crop every clip is
 * drawn with (scaled to fill the format, positioned by its reframe, then zoomed). Shared by the composition, which
 * draws effects that follow subjects, and the studio, which shows them.
 */
import type { Rect, SubjectTrack } from "./types.ts";

/** A subject's box at `t` seconds into its file, interpolated; undefined when it isn't on screen then. */
export function subjectAt(track: Pick<SubjectTrack, "samples">, t: number, slack = 0.3): Rect | undefined {
  const s = track.samples;
  if (!s.length) return undefined;
  const first = s[0]!, last = s[s.length - 1]!;
  if (s.length === 1) return { x: first[1]!, y: first[2]!, w: first[3]!, h: first[4]! };
  if (t < first[0]! - slack || t > last[0]! + slack) return undefined;
  if (t <= first[0]!) return { x: first[1]!, y: first[2]!, w: first[3]!, h: first[4]! };
  if (t >= last[0]!) return { x: last[1]!, y: last[2]!, w: last[3]!, h: last[4]! };
  // Binary search for the pair around t.
  let lo = 0, hi = s.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (s[mid]![0]! <= t) lo = mid;
    else hi = mid;
  }
  const a = s[lo]!, b = s[hi]!;
  // A long gap between samples means it was lost in between, not that it glided across.
  if (b[0]! - a[0]! > 1.5 && t - a[0]! > slack && b[0]! - t > slack) return undefined;
  const k = b[0]! > a[0]! ? (t - a[0]!) / (b[0]! - a[0]!) : 0;
  const mix = (i: number) => a[i]! + (b[i]! - a[i]!) * k;
  return { x: mix(1), y: mix(2), w: mix(3), h: mix(4) };
}

/** The subject's centre around `t`, averaged over a second so a reframe that follows it glides instead of jittering. */
export function subjectFocus(track: Pick<SubjectTrack, "samples">, t: number): { x: number; y: number } | undefined {
  let x = 0, y = 0, n = 0;
  for (const dt of [-0.5, -0.25, 0, 0.25, 0.5]) {
    const r = subjectAt(track, t + dt);
    if (!r) continue;
    x += r.x + r.w / 2;
    y += r.y + r.h / 2;
    n++;
  }
  return n ? { x: x / n, y: y / n } : undefined;
}

export type Cover = {
  /** CSS object-position, 0..1 on each axis. */
  pos: { x: number; y: number };
  zoom: number;
  /** A point in the source (0..1) to pixels in the frame. */
  point(u: number, v: number): { x: number; y: number };
  /** A source rect to a rect of frame pixels. */
  rect(r: Rect): { x: number; y: number; w: number; h: number };
};

/**
 * The crop a clip is drawn with: scaled to cover a w×h frame, placed by object-position `pos`, then zoomed about that
 * same point (how the composition draws every clip).
 */
export function cover(src: { width: number; height: number }, out: { width: number; height: number }, pos: { x: number; y: number }, zoom = 1): Cover {
  const s = Math.max(out.width / src.width, out.height / src.height);
  const dw = src.width * s, dh = src.height * s;
  const ox = (out.width - dw) * pos.x, oy = (out.height - dh) * pos.y;
  const cx = out.width * pos.x, cy = out.height * pos.y;
  const point = (u: number, v: number) => ({ x: cx + (ox + u * dw - cx) * zoom, y: cy + (oy + v * dh - cy) * zoom });
  return {
    pos,
    zoom,
    point,
    rect(r) {
      const a = point(r.x, r.y), b = point(r.x + r.w, r.y + r.h);
      return { x: a.x, y: a.y, w: b.x - a.x, h: b.y - a.y };
    },
  };
}

/** The object-position that puts a source point (0..1) as near the middle of the frame as the crop allows. */
export function centreOn(src: { width: number; height: number }, out: { width: number; height: number }, at: { x: number; y: number }) {
  const s = Math.max(out.width / src.width, out.height / src.height);
  const dw = src.width * s, dh = src.height * s;
  const axis = (frame: number, drawn: number, u: number) => (Math.abs(frame - drawn) < 0.5 ? 0.5 : Math.min(1, Math.max(0, (frame / 2 - u * drawn) / (frame - drawn))));
  return { x: axis(out.width, dw, at.x), y: axis(out.height, dh, at.y) };
}

/**
 * A clip's filmstrip on the timeline: a frame every `step` seconds from its start (at most 60 frames), `count` in all,
 * side by side in one picture. The engine makes it and the studio picks frames out of it by time.
 */
export function filmFrames(duration: number): { step: number; count: number } {
  const step = Math.max(1, Math.ceil(duration / 60));
  return { step, count: Math.max(1, Math.ceil(duration / step)) };
}

/** How many loudness values a waveform has per second. */
export const PEAK_RATE = 50;

/** Four 2D screen corners in normalized 0..1 frame coordinates: `[topLeft, topRight, bottomRight, bottomLeft]`. */
export type QuadCorners = [[number, number], [number, number], [number, number], [number, number]];

export type TrackedQuadKey = { t: number; corners: QuadCorners };

/** Solves an 8×8 linear system Ax = b with partial pivoting; returns null if singular/degenerate. */
function solve8x8(A: number[][], b: number[]): number[] | null {
  const n = 8;
  const M = A.map((row, i) => [...row, b[i]!]);
  for (let col = 0; col < n; col++) {
    let pivot = col;
    let best = Math.abs(M[col]![col]!);
    for (let r = col + 1; r < n; r++) {
      const v = Math.abs(M[r]![col]!);
      if (v > best) {
        best = v;
        pivot = r;
      }
    }
    if (best < 1e-10) return null;
    if (pivot !== col) {
      const tmp = M[col]!;
      M[col] = M[pivot]!;
      M[pivot] = tmp;
    }
    const diag = M[col]![col]!;
    for (let j = col; j <= n; j++) M[col]![j] = M[col]![j]! / diag;
    for (let r = 0; r < n; r++) {
      if (r === col) continue;
      const factor = M[r]![col]!;
      if (factor === 0) continue;
      for (let j = col; j <= n; j++) M[r]![j] = M[r]![j]! - factor * M[col]![j]!;
    }
  }
  return M.map((row) => row[n]!);
}

/**
 * Solves the exact 8-DOF planar projective homography mapping a `(width x height)` rectangle onto 4 target
 * pixel-space corners `[TL, TR, BR, BL]`, returning the 8 coefficients `[h0..h7]` (`h8 = 1`), or `null` if degenerate.
 */
export function solveHomography(width: number, height: number, dst: QuadCorners): number[] | null {
  if (!(width > 0) || !(height > 0)) return null;
  const src: [number, number][] = [
    [0, 0],
    [width, 0],
    [width, height],
    [0, height],
  ];
  const A: number[][] = [];
  const b: number[] = [];
  for (let i = 0; i < 4; i++) {
    const [x, y] = src[i]!;
    const [u, v] = dst[i]!;
    A.push([x, y, 1, 0, 0, 0, -u * x, -u * y]);
    b.push(u);
    A.push([0, 0, 0, x, y, 1, -v * x, -v * y]);
    b.push(v);
  }
  return solve8x8(A, b);
}

/** Formats a CSS `matrix3d(...)` transform (with `transformOrigin: "0 0"`) pinning a `(width x height)` element onto 4 target pixel corners. */
export function quadMatrix3d(width: number, height: number, dst: QuadCorners): string | undefined {
  const h = solveHomography(width, height, dst);
  if (!h) return undefined;
  const fmt = (v: number) => (Math.abs(v) < 1e-12 ? "0" : Number(v.toFixed(10)).toString());
  // Column-major 4×4 matrix mapping (x, y, 0, 1) -> (h0*x + h1*y + h2, h3*x + h4*y + h5, 0, h6*x + h7*y + 1)
  const m = [h[0]!, h[3]!, 0, h[6]!, h[1]!, h[4]!, 0, h[7]!, 0, 0, 1, 0, h[2]!, h[5]!, 0, 1];
  return `matrix3d(${m.map(fmt).join(",")})`;
}

/** Linearly interpolates keyframed 4-corner screen tracking points at time `t` (clamped at ends). */
export function interpolateQuad(keys: TrackedQuadKey[], t: number): QuadCorners | undefined {
  if (!keys.length) return undefined;
  const sorted = keys.slice().sort((a, b) => a.t - b.t);
  if (t <= sorted[0]!.t) return sorted[0]!.corners;
  const last = sorted[sorted.length - 1]!;
  if (t >= last.t) return last.corners;
  for (let i = 0; i < sorted.length - 1; i++) {
    const a = sorted[i]!;
    const b = sorted[i + 1]!;
    if (t >= a.t && t <= b.t) {
      const f = b.t > a.t ? (t - a.t) / (b.t - a.t) : 0;
      const lerpPt = (p: [number, number], q: [number, number]): [number, number] => [
        p[0] + (q[0] - p[0]) * f,
        p[1] + (q[1] - p[1]) * f,
      ];
      return [
        lerpPt(a.corners[0], b.corners[0]),
        lerpPt(a.corners[1], b.corners[1]),
        lerpPt(a.corners[2], b.corners[2]),
        lerpPt(a.corners[3], b.corners[3]),
      ];
    }
  }
  return last.corners;
}

/** Bounding box and edge lengths of a normalized 0..1 screen quad, plus mobile phone-screen legibility check. */
export function quadBounds(corners: QuadCorners): { x: number; y: number; w: number; h: number; minHeightFraction: number } {
  const xs = corners.map((c) => c[0]);
  const ys = corners.map((c) => c[1]);
  const minX = Math.min(...xs);
  const maxX = Math.max(...xs);
  const minY = Math.min(...ys);
  const maxY = Math.max(...ys);
  const leftH = Math.hypot(corners[3][0] - corners[0][0], corners[3][1] - corners[0][1]);
  const rightH = Math.hypot(corners[2][0] - corners[1][0], corners[2][1] - corners[1][1]);
  return { x: minX, y: minY, w: maxX - minX, h: maxY - minY, minHeightFraction: Math.min(leftH, rightH) };
}

/**
 * Checks whether diegetic UI text inside a perspective-pinned screen will remain legible on a phone screen
 * (Reels / Shorts / TikTok). Returns an effective rendered pixel height (at 1080p equivalent) and a readable flag
 * (true when effective text height >= 26px on a 1080p canvas, i.e. >= 2.4% of frame height).
 */
export function checkScreenLegibility(
  corners: QuadCorners,
  textFractionOfScreenHeight: number,
  frameHeight = 1080,
): { readable: boolean; effectivePx: number; minRecommendedPx: number } {
  const { minHeightFraction } = quadBounds(corners);
  const effectivePx = Math.round(minHeightFraction * textFractionOfScreenHeight * frameHeight * 10) / 10;
  const minRecommendedPx = Math.round(frameHeight * 0.024);
  return { readable: effectivePx >= minRecommendedPx, effectivePx, minRecommendedPx };
}
