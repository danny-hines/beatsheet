/**
 * How one shot hands over to the next. Most kinds only move the shot coming in, over whatever is behind it. The ones
 * in OVERLAPS need both: the shot before plays on underneath for as long as the move takes, and moves with it.
 */
import type { Shot } from "./types.ts";

/** Kinds that keep the outgoing shot on screen, and how long each takes unless the shot says. */
export const OVERLAPS = { dissolve: 0.5, push: 0.8, through: 0.9, expand: 1 } as const;
export type OverlapKind = keyof typeof OVERLAPS;

/** Every way a shot can come in. */
export const TRANSITION_KINDS = ["pop", "fade", "slide-up", "zoom", "whip", "flash", "wipe", "glitch", "blur", "slam", "dissolve", "push", "through", "expand"] as const;

export const overlapKind = (shot: Pick<Shot, "transition"> | undefined): OverlapKind | undefined => {
  const kind = shot?.transition?.kind;
  return kind !== undefined && Object.hasOwn(OVERLAPS, kind) ? (kind as OverlapKind) : undefined;
};

/** Seconds the shot before carries on under this one as it comes in: none for a cut or a one-sided entrance. */
export function transitionOverlap(shot: Pick<Shot, "transition"> | undefined): number {
  const kind = overlapKind(shot);
  return kind ? Math.max(0.05, shot!.transition!.duration ?? OVERLAPS[kind]) : 0;
}
