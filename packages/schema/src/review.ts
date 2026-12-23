/**
 * Programmatic cut review checks: structured PASS / WARN / FAIL verdicts across layout geometry (clipped text,
 * caption safe-zone clashes, overlapping text, scene runtime errors, broken media), video/motion health (blank
 * frames, frozen holds, strobe spikes), audio levels, timing diagnostics and design polish.
 * Pure TypeScript — shared between engine, MCP tools, studio and tests.
 */

import { castOf } from "./make.ts";
import type { TonalProfile } from "./color.ts";
import type { Project, ShotKind } from "./types.ts";
import type { Timeline } from "./resolve.ts";

export type ReviewStatus = "PASS" | "WARN" | "FAIL";

export type ReviewCategory = "layout" | "motion" | "audio" | "timing" | "design" | "media" | "continuity";

export type ReviewCheck = {
  id: string;
  category: ReviewCategory;
  status: ReviewStatus;
  shot?: string;
  at?: number;
  summary: string;
  detail?: string;
};

/** One rendered DOM box sampled from a composed frame in composition pixels (origin top-left). */
export type LayoutBox = {
  kind: "text" | "media" | "error" | "caption";
  text?: string;
  x: number;
  y: number;
  w: number;
  h: number;
  /** True when an image/video failed to load (e.g. naturalWidth === 0). */
  broken?: boolean;
  /** True when the container clipped overflowing content (scrollWidth/Height > clientWidth/Height). */
  clipped?: boolean;
};

export type LayoutFrameSpec = {
  width: number;
  height: number;
  shot?: string;
  at?: number;
  /** Whether captions are active on this shot (enables caption safe-zone checks). */
  captions?: boolean;
  /** Caption position; default "bottom". */
  captionPosition?: "bottom" | "middle" | "top";
  /** Minimum margin from frame edges for text boxes, in px; default 3% of the short edge. */
  safeMargin?: number;
};

const clipText = (s?: string, max = 42) => {
  const clean = (s ?? "").replace(/\s+/g, " ").trim();
  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean;
};

const ERROR_TEXT = /crashed|three\.js:|couldn't load the scene|couldn't play|referenceerror|typeerror|syntaxerror/i;

/** Intersection area between two axis-aligned boxes. */
function overlapArea(a: LayoutBox, b: LayoutBox): number {
  const ix = Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x));
  const iy = Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));
  return ix * iy;
}

/**
 * Audits rendered DOM boxes from one frame of a shot for hard layout defects:
 * - `scene-error`: runtime/compile error banner or crashed WebGL scene
 * - `missing-media`: broken image or unloaded media element
 * - `edge-clip`: text extending past the frame boundary or clipped inside its container, or crowding the safe margin
 * - `caption-safe-zone`: designed text colliding with the active caption band
 * - `text-overlap`: two distinct text elements overlapping more than 18% of the smaller box
 */
export function auditLayoutBoxes(boxes: LayoutBox[], frame: LayoutFrameSpec): ReviewCheck[] {
  const checks: ReviewCheck[] = [];
  const { width, height, shot, at } = frame;
  const margin = frame.safeMargin ?? Math.round(Math.min(width, height) * 0.03);
  const vertical = height > width;
  const where = shot ? `Shot ${shot}` : "Frame";
  const timeNote = at !== undefined ? ` at ${at.toFixed(1)}s` : "";

  // 1. Runtime or compile errors in coded scenes.
  const errors = boxes.filter((b) => b.kind === "error" || (b.kind === "text" && b.text && ERROR_TEXT.test(b.text)));
  if (errors.length) {
    checks.push({
      id: "scene-error",
      category: "layout",
      status: "FAIL",
      shot,
      at,
      summary: `${where}${timeNote} shows a scene error overlay`,
      detail: errors.map((e) => clipText(e.text, 80)).filter(Boolean).join(" · ") || "SceneProblem overlay visible",
    });
  }

  // 2. Broken media elements.
  const broken = boxes.filter((b) => b.kind === "media" && b.broken);
  if (broken.length) {
    checks.push({
      id: "missing-media",
      category: "media",
      status: "FAIL",
      shot,
      at,
      summary: `${where}${timeNote} has ${broken.length} unloaded or broken media element${broken.length === 1 ? "" : "s"}`,
      detail: broken.map((b) => clipText(b.text, 60)).filter(Boolean).join(", ") || undefined,
    });
  }

  const textBoxes = boxes.filter((b) => b.kind === "text" && b.w > 4 && b.h > 4);

  // 3. Edge clipping and safe-margin crowding.
  const clippedOut: string[] = [];
  const nearEdge: string[] = [];
  for (const b of textBoxes) {
    const label = clipText(b.text) || `${Math.round(b.w)}×${Math.round(b.h)}`;
    const out = b.clipped || b.x < -2 || b.y < -2 || b.x + b.w > width + 2 || b.y + b.h > height + 2;
    if (out) {
      clippedOut.push(`"${label}" (${Math.round(b.x)},${Math.round(b.y)} ${Math.round(b.w)}×${Math.round(b.h)})`);
    } else if (b.x < margin || b.y < margin || b.x + b.w > width - margin || b.y + b.h > height - margin) {
      nearEdge.push(`"${label}"`);
    }
  }
  if (clippedOut.length) {
    checks.push({
      id: "edge-clip",
      category: "layout",
      status: "FAIL",
      shot,
      at,
      summary: `${where}${timeNote} clips text past the ${width}×${height} frame`,
      detail: clippedOut.slice(0, 3).join(", "),
    });
  } else if (nearEdge.length) {
    checks.push({
      id: "safe-margin",
      category: "layout",
      status: "WARN",
      shot,
      at,
      summary: `${where}${timeNote} crowds the ${margin}px safe margin`,
      detail: nearEdge.slice(0, 3).join(", "),
    });
  }

  // 4. Caption safe-zone collision (when captions are enabled on this shot).
  if (frame.captions) {
    const pos = frame.captionPosition ?? "bottom";
    const bandTop = pos === "bottom" ? height * (vertical ? 0.76 : 0.84) : pos === "top" ? 0 : height * 0.42;
    const bandBottom = pos === "bottom" ? height : pos === "top" ? height * 0.2 : height * 0.58;
    const clashing = textBoxes.filter((b) => b.y + b.h > bandTop && b.y < bandBottom);
    if (clashing.length) {
      checks.push({
        id: "caption-safe-zone",
        category: "layout",
        status: "FAIL",
        shot,
        at,
        summary: `${where}${timeNote} puts text inside the ${pos} caption safe zone`,
        detail: clashing.slice(0, 3).map((b) => `"${clipText(b.text)}" (y=${Math.round(b.y)}–${Math.round(b.y + b.h)})`).join(", "),
      });
    }
  }

  // 5. Text-on-text overlap.
  const overlaps: string[] = [];
  for (let i = 0; i < textBoxes.length; i++) {
    const a = textBoxes[i]!;
    const areaA = a.w * a.h;
    for (let j = i + 1; j < textBoxes.length; j++) {
      const b = textBoxes[j]!;
      const areaB = b.w * b.h;
      const small = Math.min(areaA, areaB);
      if (small <= 0) continue;
      const ratio = overlapArea(a, b) / small;
      // Ignore near-identical duplicate shadow/stroke layers at the same coordinates.
      const samePos = Math.abs(a.x - b.x) < 4 && Math.abs(a.y - b.y) < 4 && (a.text ?? "").trim() === (b.text ?? "").trim();
      if (ratio > 0.18 && !samePos) {
        overlaps.push(`"${clipText(a.text, 24)}" × "${clipText(b.text, 24)}" (${Math.round(ratio * 100)}%)`);
      }
    }
  }
  if (overlaps.length) {
    checks.push({
      id: "text-overlap",
      category: "layout",
      status: "FAIL",
      shot,
      at,
      summary: `${where}${timeNote} has overlapping text elements`,
      detail: overlaps.slice(0, 3).join("; "),
    });
  }

  return checks;
}

export type ReviewSummary = {
  passed: boolean;
  failCount: number;
  warnCount: number;
  passCount: number;
  headline: string;
};

/** Rolls up structured review checks into a single PASS / FAIL verdict. */
export function summarizeReviewChecks(checks: ReviewCheck[]): ReviewSummary {
  const failCount = checks.filter((c) => c.status === "FAIL").length;
  const warnCount = checks.filter((c) => c.status === "WARN").length;
  const passCount = checks.filter((c) => c.status === "PASS").length;
  const passed = failCount === 0;
  const headline = passed
    ? warnCount
      ? `PASS (${warnCount} warning${warnCount === 1 ? "" : "s"}, ${passCount} passed)`
      : `PASS (${passCount} check${passCount === 1 ? "" : "s"} passed)`
    : `FAIL (${failCount} failure${failCount === 1 ? "" : "s"}${warnCount ? `, ${warnCount} warning${warnCount === 1 ? "" : "s"}` : ""})`;
  return { passed, failCount, warnCount, passCount, headline };
}

/** Formats checks as a compact, agent-friendly PASS/FAIL checklist table. */
export function formatReviewReport(checks: ReviewCheck[]): string {
  const s = summarizeReviewChecks(checks);
  const lines = [`Verification: ${s.headline}`];
  const ordered = [
    ...checks.filter((c) => c.status === "FAIL"),
    ...checks.filter((c) => c.status === "WARN"),
    ...checks.filter((c) => c.status === "PASS"),
  ];
  for (const c of ordered) {
    lines.push(`- [${c.status}] (${c.id}) ${c.summary}${c.detail ? ` — ${c.detail}` : ""}`);
  }
  return lines.join("\n");
}

/** One adjacent cut boundary audited for visual/color continuity on a picture track. */
export type ContinuityPair = {
  /** Outgoing shot id. */
  from: string;
  /** Incoming shot id. */
  to: string;
  /** Timeline second where the cut occurs. */
  cutAt: number;
  /** Sample timestamp just before the cut inside `from`. */
  outAt: number;
  /** Sample timestamp just after the cut inside `to`. */
  inAt: number;
  /** Shared `@place` cast ids present in both shots (indicates same physical location). */
  sharedPlaces: string[];
  /** Shared character/prop/wardrobe cast ids present in both shots. */
  sharedCast: string[];
  /** True when the cut crosses media kinds (e.g. clip ↔ generated, clip ↔ coded, generated ↔ coded). */
  hybrid?: boolean;
  /** Shot kinds on each side of the cut (`[from, to]`), populated by `adjacentContinuityPairs`. */
  kinds?: [ShotKind, ShotKind];
};

/** Average brightness, RGB channel means, and optional percentile tone stats (0..255) of a rendered frame. */
export type FrameTone = {
  luma: number;
  r: number;
  g: number;
  b: number;
  /** Darkest 5% luma percentile (p05) — catches milky/lifted CG or AI black floors. */
  blackFloor?: number;
  /** Lower-shadow luma percentile (p10). */
  shadows?: number;
  /** Median midtone luma (p50). */
  midtones?: number;
  /** Upper-highlight luma percentile (p95). */
  highlights?: number;
  /** Full per-channel tonal distribution when computed via `tonalProfileOf`. */
  profile?: TonalProfile;
};

const r3 = (x: number) => Math.round(x * 1000) / 1000;

const GRAPHIC_CARD_KIT_COMPONENTS = new Set([
  "kit:Title",
  "kit:Words",
  "kit:Stat",
  "kit:Cards",
  "kit:Quote",
  "kit:Code",
  "kit:Callouts",
  "kit:Viewfinder",
  "kit:Flash",
  "kit:Stamp",
  "kit:ScanLine",
  "kit:Paper",
  "kit:Ink",
  "kit:Blueprint",
  "kit:Type",
  "kit:Device",
  "kit:Stage",
]);

function isVisualShot(shot: Project["shots"][number] | undefined): boolean {
  if (!shot) return false;
  if (shot.content.kind === "clip") return Boolean(shot.content.asset);
  if (shot.content.kind === "generated") return Boolean(shot.content.take);
  if (shot.content.kind === "coded") {
    if (shot.content.grade) return true;
    return !GRAPHIC_CARD_KIT_COMPONENTS.has(shot.content.component);
  }
  return false;
}

function collectContinuityPairs(
  project: Pick<Project, "tracks" | "shots" | "cast">,
  tl: Timeline,
  range: { from: number; to: number } | undefined,
  includeHybrid: boolean,
): ContinuityPair[] {
  const pictureTracks = new Set(project.tracks.filter((t) => t.kind === "picture").map((t) => t.id));
  const shotsById = new Map(project.shots.map((s) => [s.id, s]));
  const byTrack = new Map<string, Timeline["shots"]>();
  for (const r of tl.shots) {
    if (!pictureTracks.has(r.track) || !Number.isFinite(r.start) || !Number.isFinite(r.end) || r.end <= r.start) continue;
    if (range && (r.end <= range.from + 1e-6 || r.start >= range.to - 1e-6)) continue;
    const list = byTrack.get(r.track) ?? [];
    list.push(r);
    byTrack.set(r.track, list);
  }

  const castIdsOf = (shotId: string) => {
    const s = shotsById.get(shotId);
    const places = new Set<string>();
    const other = new Set<string>();
    if (!s) return { places, other };
    if (s.content.kind === "generated") {
      const text = [s.content.prompt, s.content.clipPrompt].filter(Boolean).join(" ");
      const uses = castOf(text, project.cast, s.content.cast ?? []);
      for (const u of uses) {
        if (u.member.kind === "place") places.add(u.member.id);
        else if (u.member.kind !== "style") other.add(u.member.id);
      }
    } else if (s.content.kind === "coded") {
      const place = typeof s.content.props?.place === "string" ? s.content.props.place : undefined;
      if (place && project.cast?.some((c) => c.id === place && c.kind === "place")) places.add(place);
    }
    return { places, other };
  };

  const pairs: ContinuityPair[] = [];
  for (const list of byTrack.values()) {
    list.sort((a, b) => a.start - b.start);
    for (let i = 0; i < list.length - 1; i++) {
      const a = list[i]!;
      const b = list[i + 1]!;
      if (b.start - a.end > 0.5) continue;
      const sa = shotsById.get(a.id);
      const sb = shotsById.get(b.id);
      if (!sa || !sb) continue;
      const bothGenerated = sa.content.kind === "generated" && sb.content.kind === "generated" && Boolean(sa.content.take && sb.content.take);
      const isHybrid = sa.content.kind !== sb.content.kind && isVisualShot(sa) && isVisualShot(sb);
      if (!bothGenerated && !(includeHybrid && isHybrid)) continue;

      const durA = a.end - a.start;
      const durB = b.end - b.start;
      const insetA = Math.min(0.15, durA * 0.2);
      const insetB = Math.min(0.15, durB * 0.2);
      const outAt = r3(Math.max(a.start, a.end - Math.max(0.02, insetA)));
      const inAt = r3(Math.min(b.end, b.start + Math.max(0.02, insetB)));
      // When reviewing a sub-range, only include cuts whose boundary sits inside the rendered range.
      if (range && (outAt < range.from - 1e-6 || inAt > range.to + 1e-6)) continue;
      const ca = castIdsOf(a.id);
      const cb = castIdsOf(b.id);
      const sharedPlaces = [...ca.places].filter((id) => cb.places.has(id));
      const sharedCast = [...ca.other].filter((id) => cb.other.has(id));
      const pair: ContinuityPair = { from: a.id, to: b.id, cutAt: r3(b.start), outAt, inAt, sharedPlaces, sharedCast };
      if (includeHybrid) {
        pair.hybrid = isHybrid;
        pair.kinds = [sa.content.kind, sb.content.kind];
      }
      pairs.push(pair);
    }
  }
  return pairs.sort((x, y) => x.cutAt - y.cutAt);
}

/**
 * Finds adjacent AI-generated shot pairs on picture tracks (skipping footage-only cuts, empty placeholders with no
 * take yet, and gaps > 0.5s) along with their shared `@place` and `@cast` entries.
 */
export function adjacentGeneratedPairs(
  project: Pick<Project, "tracks" | "shots" | "cast">,
  tl: Timeline,
  range?: { from: number; to: number },
): ContinuityPair[] {
  return collectContinuityPairs(project, tl, range, false);
}

/**
 * Finds adjacent visual continuity boundaries on picture tracks: both `generated <-> generated` cuts and hybrid cuts
 * crossing media kinds (`clip <-> generated`, `clip <-> coded`, `generated <-> coded`, skipping flat graphic kit cards
 * unless explicitly graded), so `review_cut` can render a side-by-side `OUT -> IN` contact sheet and audit black-floor,
 * exposure, and color-cast continuity across mixed footage, AI video, and 3D/coded scenes.
 */
export function adjacentContinuityPairs(
  project: Pick<Project, "tracks" | "shots" | "cast">,
  tl: Timeline,
  range?: { from: number; to: number },
): ContinuityPair[] {
  return collectContinuityPairs(project, tl, range, true);
}

/**
 * Flags sharp black-floor, highlight, brightness, or color-temperature/tint jumps across a cut between two shots
 * that share the same `@place` location or cross media kinds (`pair.hybrid`: e.g. `clip <-> generated`,
 * `clip <-> coded`, `generated <-> coded`). Leaves intentional location changes between same-kind generated shots
 * alone so scene transitions don't produce false positives.
 */
export function checkContinuityToneJump(pair: ContinuityPair, outTone: FrameTone, inTone: FrameTone): ReviewCheck | undefined {
  const isSamePlace = pair.sharedPlaces.length > 0;
  const isHybrid = Boolean(pair.hybrid);
  if (!isSamePlace && !isHybrid) return undefined;

  // Light-mode graphic cards (darkest 5% of pixels still bright, >= 140) aren't meant to match dark footage floors.
  if (
    isHybrid
    && !isSamePlace
    && ((outTone.blackFloor !== undefined && outTone.blackFloor >= 140)
      || (inTone.blackFloor !== undefined && inTone.blackFloor >= 140))
  ) {
    return undefined;
  }

  const reasons: string[] = [];

  // Black-floor (p05) continuity: catches milky/lifted CG or AI blacks next to real footage even when mean luma matches.
  if (outTone.blackFloor !== undefined && inTone.blackFloor !== undefined) {
    const blackDiff = Math.abs(inTone.blackFloor - outTone.blackFloor);
    if (blackDiff >= 18 && Math.min(outTone.blackFloor, inTone.blackFloor) < 95) {
      const dir = inTone.blackFloor > outTone.blackFloor ? "lifted" : "crushed";
      reasons.push(`black floor ${dir} (${Math.round(outTone.blackFloor)} → ${Math.round(inTone.blackFloor)} p05)`);
    }
  }

  // Highlight ceiling (p95) continuity.
  if (outTone.highlights !== undefined && inTone.highlights !== undefined) {
    const hiDiff = Math.abs(inTone.highlights - outTone.highlights);
    if (hiDiff >= (isSamePlace ? 55 : 70)) {
      const dir = inTone.highlights > outTone.highlights ? "brighter" : "dimmer";
      reasons.push(`highlights ${dir} (${Math.round(outTone.highlights)} → ${Math.round(inTone.highlights)} p95)`);
    }
  }

  const lumaDiff = Math.abs(outTone.luma - inTone.luma);
  if (lumaDiff >= (isSamePlace ? 48 : 55)) {
    const dir = inTone.luma > outTone.luma ? "brighter" : "darker";
    reasons.push(`exposure jumps ${Math.round(lumaDiff)} luma (${dir})`);
  }

  const sumOut = outTone.r + outTone.g + outTone.b;
  const sumIn = inTone.r + inTone.g + inTone.b;
  // Skip chromaticity comparison on very dark frames where channel ratios are noisy.
  if (sumOut >= 45 && sumIn >= 45) {
    const warmOut = (outTone.r - outTone.b) / sumOut;
    const warmIn = (inTone.r - inTone.b) / sumIn;
    const warmDiff = warmIn - warmOut;
    if (Math.abs(warmDiff) >= 0.14) {
      reasons.push(`color temperature shifts ${warmDiff > 0 ? "warmer" : "cooler"}`);
    }
    const tintOut = (outTone.g - (outTone.r + outTone.b) / 2) / sumOut;
    const tintIn = (inTone.g - (inTone.r + inTone.b) / 2) / sumIn;
    const tintDiff = tintIn - tintOut;
    if (Math.abs(tintDiff) >= 0.12) {
      reasons.push(`color tint shifts toward ${tintDiff > 0 ? "green" : "magenta"}`);
    }
  }
  if (!reasons.length) return undefined;
  const context = isSamePlace
    ? `both in ${pair.sharedPlaces.map((id) => `@${id}`).join(", ")}`
    : pair.kinds
      ? `${pair.kinds[0]} → ${pair.kinds[1]} hybrid cut`
      : "hybrid cut";
  return {
    id: "continuity-lighting",
    category: "continuity",
    status: "WARN",
    shot: pair.to,
    at: pair.cutAt,
    summary: `Lighting/color jump across ${pair.from} → ${pair.to} (${context})`,
    detail: `${reasons.join("; ")} — run match_grade to align black floor & tonal curve, or relight_clip`,
  };
}
