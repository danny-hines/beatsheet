/**
 * Where a kit:Device is and where its display falls on the frame, as plain arithmetic: the 3D body is posed from these
 * numbers, the display is pinned to them, and an `expand` transition grows from the box they give.
 */
import type { QuadCorners } from "@beatsheet/schema";
import { Easing } from "remotion";

export type DeviceKind = "phone" | "laptop" | "window";
export type ScreenBox = { x: number; y: number; w: number; h: number; radius?: number };
/** Degrees of turn, the size of the device against the frame, and where its middle sits (0 is the frame's). */
export type Pose = { yaw: number; pitch: number; roll: number; size: number; x: number; y: number };
export type DeviceView = "hero" | "hero-left" | "hero-right" | "front" | "close" | "top";
/** A part of the display to fill the frame with, 0..1 from its top left. */
export type FocusBox = { x: number; y: number; w: number; h: number };
export type DeviceMove = { at?: number; to: DeviceView | FocusBox | Partial<Pose>; dur?: number };

/**
 * Bodies in units where the display's height is 1. `screen` is the display (centred on the origin, facing +Z), `bezel`
 * the glass around it, `lean` how far the display tilts back from upright when the device stands on a desk.
 */
export const BODIES = {
  phone: { screen: { w: 0.4615, h: 1 }, bezel: 0.0165, radius: 0.066, depth: 0.052, lean: 0, px: { w: 1179 / 3, h: 2556 / 3 } },
  laptop: { screen: { w: 1.6, h: 1 }, bezel: 0.032, radius: 0.016, depth: 0.018, lean: 14, px: { w: 1600, h: 1000 } },
  window: { screen: { w: 1.6, h: 1 }, bezel: 0, radius: 0.018, depth: 0.012, lean: 0, px: { w: 1600, h: 1000 } },
} as const;

/** The camera: a long lens, so a turned device keeps its proportions and never looks stretched. */
export const LENS = { fov: 22, distance: 10 };
/** Half the frame's height at the origin, in scene units. */
export const HALF = LENS.distance * Math.tan((LENS.fov * Math.PI) / 360);

/** How much of the frame a device takes at size 1: the largest that leaves a margin, in either direction. */
export function fitScale(kind: DeviceKind, aspect: number): number {
  const b = BODIES[kind];
  const h = kind === "laptop" ? 1.36 : b.screen.h + b.bezel * 2, w = (b.screen.w + b.bezel * 2) * (kind === "laptop" ? 1.1 : 1);
  return Math.min((HALF * 2 * 0.8) / h, (HALF * 2 * aspect * 0.8) / w);
}

const VIEWS: Record<DeviceView, Pose> = {
  hero: { yaw: -24, pitch: 9, roll: 2.5, size: 1, x: 0, y: 0 },
  "hero-left": { yaw: 24, pitch: 8, roll: -2, size: 0.94, x: -0.22, y: 0 },
  "hero-right": { yaw: -24, pitch: 8, roll: 2, size: 0.94, x: 0.22, y: 0 },
  front: { yaw: 0, pitch: 0, roll: 0, size: 1.04, x: 0, y: 0 },
  close: { yaw: -13, pitch: 6, roll: 1.5, size: 1.7, x: 0, y: 0.08 },
  top: { yaw: -18, pitch: 34, roll: 8, size: 1.05, x: 0, y: 0 },
};

/** A view, a box on the display or a hand-made pose, as a pose. In a tall frame, side views centre. */
export function poseOf(to: DeviceMove["to"], kind: DeviceKind, aspect: number): Pose {
  if (typeof to === "string") {
    const v = VIEWS[to] ?? VIEWS.hero;
    // A laptop's middle is its display's, so it sits a little high to leave room for the keyboard.
    return { ...v, x: aspect < 1 ? 0 : v.x * (kind === "laptop" ? 0.8 : 1), y: v.y - (kind === "laptop" && to !== "close" ? 0.055 : 0) };
  }
  if ("w" in to) {
    const b = BODIES[kind], s = fitScale(kind, aspect);
    // As large as lets the box fill 84% of the frame, whichever way it's tighter.
    const size = Math.min((HALF * 2 * 0.84) / (to.h * b.screen.h * s), (HALF * 2 * aspect * 0.84) / (to.w * b.screen.w * s));
    const cx = (to.x + to.w / 2 - 0.5) * b.screen.w * s * size, cy = (0.5 - to.y - to.h / 2) * b.screen.h * s * size;
    return { yaw: 0, pitch: 0, roll: 0, size, x: -cx / (HALF * 2 * aspect), y: cy / (HALF * 2) };
  }
  return { ...VIEWS.front, ...to };
}

const travel = Easing.bezier(0.6, 0, 0.12, 1);
const lerp = (a: number, b: number, k: number) => a + (b - a) * k;
const between = (a: Pose, b: Pose, k: number): Pose => ({
  yaw: lerp(a.yaw, b.yaw, k), pitch: lerp(a.pitch, b.pitch, k), roll: lerp(a.roll, b.roll, k),
  // An even zoom: the size multiplies rather than adds. The slide keeps pace with it, so a point stays on course.
  size: a.size * Math.pow(b.size / a.size, k),
  x: slide(a.x, b.x, a.size, b.size, k), y: slide(a.y, b.y, a.size, b.size, k),
});
function slide(a: number, b: number, sa: number, sb: number, k: number) {
  if (Math.abs(sb - sa) < 1e-3 * sa) return lerp(a, b, k);
  return lerp(a, b, (sa * Math.pow(sb / sa, k) - sa) / (sb - sa));
}

/** The device's pose at `t`: its opening view, each move in turn, and a slow drift that never turns back. */
export function devicePose(opts: { kind: DeviceKind; view?: DeviceMove["to"]; moves?: DeviceMove[]; drift?: number; aspect: number }, t: number): Pose {
  let pose = poseOf(opts.view ?? "hero", opts.kind, opts.aspect);
  let flat = 0;
  for (const m of [...(opts.moves ?? [])].sort((a, b) => (a.at ?? 0) - (b.at ?? 0))) {
    const at = m.at ?? 0;
    if (t <= at) break;
    const to = poseOf(m.to, opts.kind, opts.aspect);
    const k = travel(Math.min(1, (t - at) / Math.max(0.05, m.dur ?? 1.2)));
    pose = between(pose, to, k);
    flat = lerp(flat, Math.abs(to.yaw) + Math.abs(to.pitch) < 0.5 ? 1 : 0, k);
  }
  // It drifts while it's turned and holds still when it faces the camera, so a display stays square to the frame.
  const drift = (opts.drift ?? 1) * (1 - flat) * (Math.abs(pose.yaw) + Math.abs(pose.pitch) < 0.5 ? 0 : 1);
  return { ...pose, yaw: pose.yaw + drift * 1.1 * t * (pose.yaw > 0 ? -1 : 1), size: pose.size * (1 + drift * 0.006 * t) };
}

/** A point on the device (display units, from the display's middle) on the frame, 0..1 from its top left. */
export function project(kind: DeviceKind, pose: Pose, aspect: number, [px, py, pz]: [number, number, number]): [number, number] {
  const s = fitScale(kind, aspect) * pose.size, rad = Math.PI / 180;
  const [cr, sr, cy, sy, cp, sp] = [Math.cos(pose.roll * rad), Math.sin(pose.roll * rad), Math.cos(pose.yaw * rad), Math.sin(pose.yaw * rad), Math.cos(pose.pitch * rad), Math.sin(pose.pitch * rad)];
  let [x, y, z] = [px * s, py * s, pz * s];
  [x, y] = [x * cr - y * sr, x * sr + y * cr];
  [x, z] = [x * cy + z * sy, -x * sy + z * cy];
  [y, z] = [y * cp - z * sp, y * sp + z * cp];
  x += pose.x * HALF * 2 * aspect;
  y -= pose.y * HALF * 2;
  const k = LENS.distance / (LENS.distance - z);
  return [0.5 + (x * k) / (HALF * 2 * aspect), 0.5 - (y * k) / (HALF * 2)];
}

/** The display's corners on the frame: top left, top right, bottom right, bottom left. */
export function screenCorners(kind: DeviceKind, pose: Pose, aspect: number): QuadCorners {
  const { w, h } = BODIES[kind].screen;
  return [[-w / 2, h / 2], [w / 2, h / 2], [w / 2, -h / 2], [-w / 2, -h / 2]].map(([x, y]) => project(kind, pose, aspect, [x!, y!, 0])) as QuadCorners;
}

/** The upright box round the display, for a shot that grows out of it. Exact when the device faces the camera. */
export function screenBox(kind: DeviceKind, pose: Pose, width: number, height: number): ScreenBox {
  const c = screenCorners(kind, pose, width / height);
  const xs = c.map((p) => p[0]), ys = c.map((p) => p[1]);
  const x = Math.min(...xs), y = Math.min(...ys), w = Math.max(...xs) - x, h = Math.max(...ys) - y;
  return { x, y, w, h, radius: (BODIES[kind].radius * h * height) / Math.min(width, height) };
}
