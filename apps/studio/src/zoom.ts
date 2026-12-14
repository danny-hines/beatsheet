/**
 * Keeping the timeline steady while zooming: anchor on the playhead at its relative spot in the viewport when it's
 * visible, otherwise on whatever time sits at the middle of the view. Pure (no DOM), so it's tested on its own.
 */

export type ZoomAnchor = {
  /** Time on the timeline (seconds) to keep pinned in place. */
  t: number;
  /** Position across the visible viewport as a fraction of its width (0 = left edge, 0.5 = middle, 1 = right edge). */
  at: number;
};

/** Leave room for the last tick and the end of the playhead. Zero zoom means track the available width. */
export function timelineScale(viewWidth: number, duration: number, zoom: number) {
  const pad = 48;
  const fit = Math.max(1, viewWidth - pad) / duration;
  const max = Math.max(600, fit);
  const z = Math.max(fit, Math.min(max, zoom));
  const out = z / 1.5;
  return {
    z,
    width: z * duration + pad,
    atFit: z === fit,
    zoomOut: out <= fit + 1e-6 ? 0 : out,
    zoomIn: Math.min(max, z * 1.5),
    canZoomIn: z < max,
  };
}

/** Keep playback moving in pages. A paused seek only needs to reveal a playhead outside the visible lanes. */
export function revealPlayhead(scrollLeft: number, viewWidth: number, px: number, playing: boolean): number {
  if (viewWidth <= 0) return scrollLeft;
  const margin = playing ? Math.min(80, viewWidth / 3) : 0;
  if (px >= scrollLeft && px < scrollLeft + viewWidth - margin) return scrollLeft;
  return Math.max(0, px - (playing ? margin : viewWidth / 2));
}

/** Thin the ruler for long cuts so adjacent timecodes never run into each other in Fit. */
export function tickStep(z: number): number {
  const seconds = 64 / z;
  return [0.25, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1800].find((s) => s >= seconds) ?? Math.ceil(seconds / 3600) * 3600;
}

/**
 * Picks the time and relative viewport position to hold steady across a zoom change.
 * When the playhead is visible in the viewport (allowing 1px for the 2px playhead line and subpixel scroll rounding),
 * it keeps the playhead at its current relative position; otherwise it keeps the centre of the viewport fixed.
 */
export function zoomAnchor(scrollLeft: number, viewWidth: number, z: number, playhead: number): ZoomAnchor | null {
  if (viewWidth <= 0 || z <= 0) return null;
  const px = playhead * z;
  if (px >= scrollLeft - 1 && px <= scrollLeft + viewWidth + 1) {
    const offset = Math.max(0, Math.min(viewWidth, px - scrollLeft));
    return { t: playhead, at: offset / viewWidth };
  }
  return { t: (scrollLeft + viewWidth / 2) / z, at: 0.5 };
}

/** The scrollLeft that puts `anchor.t` back at `anchor.at` of the viewport at scale `z`. */
export function zoomScrollLeft(anchor: ZoomAnchor, z: number, viewWidth: number): number {
  return Math.max(0, anchor.t * z - anchor.at * viewWidth);
}
