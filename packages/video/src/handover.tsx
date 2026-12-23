/**
 * Transitions that move both shots. The shot before plays on under the one coming in, and the two share one camera
 * move, so there's always a picture behind the seam. Everything is worked out from the progress `p` alone.
 */
import { overlapKind, transitionOverlap, type Shot } from "@beatsheet/schema";
import { useId, type CSSProperties, type ReactNode } from "react";
import { AbsoluteFill, Easing, useCurrentFrame, useVideoConfig } from "remotion";
import type { ScreenBox } from "./kit/device-pose.ts";

/** Leaves softly, crosses fast, then settles for most of the time: how a well-weighted camera moves. */
export const glide = Easing.bezier(0.62, 0, 0.1, 1);
const clamp = (x: number) => Math.min(1, Math.max(0, x));
const ramp = (x: number, a: number, b: number) => clamp((x - a) / (b - a));
const mix = (a: number, b: number, k: number) => a + (b - a) * k;

type Transition = NonNullable<Shot["transition"]>;
/** How a side of the handover is drawn. `blur` is directional, in pixels across and down. */
export type Side = { style: CSSProperties; inner?: CSSProperties; blur?: [number, number] };

const WAYS = { left: [-1, 0], right: [1, 0], up: [0, -1], down: [0, 1] } as const;

/** The box an `expand` grows from when nothing says: a card in the middle of the frame. */
export const DEFAULT_BOX: ScreenBox = { x: 0.29, y: 0.29, w: 0.42, h: 0.42, radius: 0.03 };

/** The box as it grows, keeping an even zoom: it doubles at a steady rate rather than adding the same width each frame. */
export function growing(box: ScreenBox, e: number): ScreenBox {
  // The zoom takes its pace from the smaller side, and the position follows it, so nothing slides sideways.
  const w = box.w * Math.pow(1 / box.w, e), h = box.h * Math.pow(1 / box.h, e);
  const k = box.w < 0.999 ? (w - box.w) / (1 - box.w) : e;
  const j = box.h < 0.999 ? (h - box.h) / (1 - box.h) : e;
  return { x: mix(box.x, 0, k), y: mix(box.y, 0, j), w, h, radius: (box.radius ?? 0) * (1 - ramp(e, 0.35, 1)) };
}

/** One side of a handover at progress `p` (0 as the new shot starts, 1 when it has the frame to itself). */
export function handoverSide(t: Transition, side: "out" | "in", p: number, width: number, height: number, fps: number, seconds: number, screen?: ScreenBox): Side {
  const still = p >= 1;
  if (t.kind === "push") {
    const [dx, dy] = WAYS[t.direction ?? "left"];
    const e = glide(p);
    // How far it travels while the shutter's open (half a frame), as the blur's width.
    const speed = Math.abs(glide(clamp(p + 0.5 / (seconds * fps))) - glide(clamp(p - 0.5 / (seconds * fps))));
    const smear = speed * (dx ? width : height) * 0.22;
    const blur: Side["blur"] = still || smear < 1 ? undefined : dx ? [smear, 0] : [0, smear];
    // The shot leaving is further away, so it travels less and stays under the soft edge of the one arriving: no gap
    // between them, and two shots on the same stage read as one room.
    // Slightly enlarged while it's smeared, so the smear's own soft rim stays outside the frame.
    if (side === "out")
      return { style: { transform: `translate(${dx * e * width * 0.4}px, ${dy * e * height * 0.4}px) scale(${1 + (smear * 4) / (dx ? width : height)})`, visibility: still ? "hidden" : undefined }, blur };
    const soft = Math.min(20, e * 45) * (1 - ramp(e, 0.7, 1));
    const toward = t.direction === "right" ? "to left" : t.direction === "up" ? "to bottom" : t.direction === "down" ? "to top" : "to right";
    const mask = still || soft < 0.05 ? undefined : `linear-gradient(${toward}, transparent, rgba(0,0,0,0.5) ${soft / 2}%, #000 ${soft}%)`;
    return { style: { transform: `translate(${dx * (e - 1) * width}px, ${dy * (e - 1) * height}px)`, maskImage: mask, WebkitMaskImage: mask }, blur };
  }
  if (t.kind === "through") {
    const e = glide(p);
    const origin = `${(t.focus?.x ?? 0.5) * 100}% ${(t.focus?.y ?? 0.5) * 100}%`;
    if (side === "out")
      return { style: { transform: `scale(${Math.pow(3, e)})`, transformOrigin: origin, filter: e > 0.02 && !still ? `blur(${ramp(e, 0.05, 0.7) * width * 0.012}px)` : undefined, visibility: still ? "hidden" : undefined } };
    // It opens out from the point flown into, its edge kept soft until it's past the frame's.
    const open = ramp(e, 0.22, 0.7);
    const mask = open < 1 ? `radial-gradient(circle at ${origin}, #000 ${mix(0, 100, open)}%, transparent ${mix(18, 175, open)}%)` : undefined;
    // Smaller than the frame until it lands, so its own edges are soft too, over the shot still passing behind it.
    const size = mix(0.86, 1, ramp(e, 0.2, 0.92)), soft = Math.min(14, (1 - size) * 160);
    const edge = (to: string) => `linear-gradient(${to}, transparent, #000 ${soft}%, #000 ${100 - soft}%, transparent)`;
    const edges = still || soft < 0.05 ? {} : { maskImage: `${edge("to right")}, ${edge("to bottom")}`, WebkitMaskImage: `${edge("to right")}, ${edge("to bottom")}`, maskComposite: "intersect", WebkitMaskComposite: "source-in" };
    return { style: { opacity: ramp(e, 0.2, 0.5), maskImage: mask, WebkitMaskImage: mask }, inner: { transform: `scale(${size})`, transformOrigin: origin, ...edges } };
  }
  if (t.kind === "expand") {
    const e = glide(p);
    const box = typeof t.from === "object" ? { ...t.from, radius: t.from.radius ?? 0.02 } : screen ?? DEFAULT_BOX;
    const now = growing(box, e);
    // The camera pushes in on the box: the shot around it scales with it and slides out past the frame.
    if (side === "out") {
      const sx = now.w / box.w, sy = now.h / box.h, s = Math.max(sx, sy);
      const x = (now.x + now.w / 2 - (box.x + box.w / 2) * s) * width, y = (now.y + now.h / 2 - (box.y + box.h / 2) * s) * height;
      return { style: { transform: `translate(${x}px, ${y}px) scale(${s})`, transformOrigin: "0 0", visibility: still ? "hidden" : undefined } };
    }
    if (still) return { style: {}, inner: {} };
    const s = Math.max(now.w, now.h), cx = (now.x + now.w / 2) * width, cy = (now.y + now.h / 2) * height;
    return {
      style: {
        opacity: ramp(p, 0, 0.16),
        clipPath: `inset(${now.y * height}px ${(1 - now.x - now.w) * width}px ${(1 - now.y - now.h) * height}px ${now.x * width}px round ${(now.radius ?? 0) * Math.min(width, height)}px)`,
      },
      inner: { transform: `translate(${cx - (width * s) / 2}px, ${cy - (height * s) / 2}px) scale(${s})`, transformOrigin: "0 0" },
    };
  }
  return { style: {} };
}

/**
 * A shot in its handovers: into it (its own transition, when something is there to hand over from) and out of it (the
 * next shot's). The same elements stay mounted throughout, so its video never reloads as a move starts or ends.
 */
export function Handover({ shot, into, next, leavesAt, screen, nextScreen, children }: { shot: Shot; into: boolean; next?: Shot; leavesAt: number; screen?: ScreenBox; nextScreen?: ScreenBox; children: ReactNode }) {
  const frame = useCurrentFrame();
  const { fps, width, height } = useVideoConfig();
  const id = `bs-smear-${useId().replace(/[^\w-]/g, "")}`;
  const moves = (s: Shot | undefined) => overlapKind(s) !== undefined && s!.transition!.kind !== "dissolve";
  const comes = into && moves(shot), goes = moves(next);
  if (!comes && !goes) return <>{children}</>;
  const side = (s: Shot, which: "out" | "in", since: number, box?: ScreenBox) => {
    const seconds = transitionOverlap(s);
    return handoverSide(s.transition!, which, clamp(since / (seconds * fps)), width, height, fps, seconds, box);
  };
  const out = goes && frame >= leavesAt ? side(next!, "out", frame - leavesAt, nextScreen) : undefined;
  const now = out ?? (comes ? side(shot, "in", frame, screen) : { style: {} });
  const smear = now.blur;
  return (
    <AbsoluteFill style={{ ...now.style, ...(smear ? { filter: `url(#${id})` } : {}) }}>
      {smear && (
        <svg width="0" height="0" style={{ position: "absolute" }}>
          <filter id={id} x="-10%" y="-10%" width="120%" height="120%" colorInterpolationFilters="sRGB">
            <feGaussianBlur stdDeviation={`${smear[0]} ${smear[1]}`} edgeMode="duplicate" />
          </filter>
        </svg>
      )}
      <AbsoluteFill style={now.inner}>{children}</AbsoluteFill>
    </AbsoluteFill>
  );
}
