/**
 * Colour from footage: the palette a set of pictures is made of, and a look's colours drawn from it. Colours are
 * compared in OKLab, where distances match what people see, so a palette groups the sand, the sea and the towels rather
 * than a hundred near-identical blues.
 */

import type { Grade } from "./types.ts";

export type Swatch = {
  hex: string;
  /** How much of the picture is this colour, 0..1. */
  share: number;
  /** OKLCH: lightness 0..1, chroma (0 grey, about 0.3 at most), hue in degrees. */
  l: number;
  c: number;
  h: number;
};

export type FootageMood = {
  /** Mean lightness, 0..1. */
  light: number;
  /** Mean warmth: OKLab b, below 0 blue, above 0 yellow; 0.02 already reads warm. */
  warmth: number;
  /** Mean chroma: under 0.04 muted, over 0.08 colourful. */
  colour: number;
};

export type LookColors = { paper: string; ink: string; accent: string; accent2: string; accent3: string };

type Lab = [number, number, number];

const toLinear = (v: number) => {
  const x = v / 255;
  return x <= 0.04045 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4);
};
const fromLinear = (x: number) => 255 * (x <= 0.0031308 ? 12.92 * x : 1.055 * Math.pow(x, 1 / 2.4) - 0.055);

export function oklab(r: number, g: number, b: number): Lab {
  const R = toLinear(r), G = toLinear(g), B = toLinear(b);
  const l = Math.cbrt(0.4122214708 * R + 0.5363325363 * G + 0.0514459929 * B);
  const m = Math.cbrt(0.2119034982 * R + 0.6806995451 * G + 0.1073969566 * B);
  const s = Math.cbrt(0.0883024619 * R + 0.2817188376 * G + 0.6299787005 * B);
  return [0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s, 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s, 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s];
}

/** Linear sRGB for an OKLab colour; may fall outside 0..1. */
function linearOf([L, a, b]: Lab): [number, number, number] {
  const l = Math.pow(L + 0.3963377774 * a + 0.2158037573 * b, 3);
  const m = Math.pow(L - 0.1055613458 * a - 0.0638541728 * b, 3);
  const s = Math.pow(L - 0.0894841775 * a - 1.291485548 * b, 3);
  return [4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s, -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s, -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s];
}

const inGamut = (rgb: number[]) => rgb.every((v) => v >= -1e-4 && v <= 1 + 1e-4);

/** An OKLCH colour as hex, its chroma reduced until it fits in sRGB. */
export function oklchHex(l: number, c: number, h: number): string {
  const rad = (h * Math.PI) / 180;
  let lo = 0, hi = c;
  let rgb = linearOf([l, c * Math.cos(rad), c * Math.sin(rad)]);
  if (!inGamut(rgb)) {
    for (let i = 0; i < 20; i++) {
      const mid = (lo + hi) / 2;
      if (inGamut(linearOf([l, mid * Math.cos(rad), mid * Math.sin(rad)]))) lo = mid;
      else hi = mid;
    }
    rgb = linearOf([l, lo * Math.cos(rad), lo * Math.sin(rad)]);
  }
  return `#${rgb.map((v) => Math.round(Math.min(255, Math.max(0, fromLinear(Math.min(1, Math.max(0, v)))))).toString(16).padStart(2, "0")).join("")}`;
}

const lch = ([L, a, b]: Lab) => ({ l: L, c: Math.hypot(a, b), h: ((Math.atan2(b, a) * 180) / Math.PI + 360) % 360 });
const dist2 = (p: Lab, q: Lab) => (p[0] - q[0]) ** 2 + (p[1] - q[1]) ** 2 + (p[2] - q[2]) ** 2;
const hueGap = (a: number, b: number) => Math.min(Math.abs(a - b), 360 - Math.abs(a - b));

/** A small deterministic generator, so the same pictures always give the same palette. */
function seeded(seed: number) {
  let s = seed >>> 0;
  return () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 2 ** 32);
}

/** k-means in OKLab (k-means++ seeding, a dozen rounds), with clusters too close to tell apart merged; largest first. */
function clusters(pts: Lab[], k: number): { c: Lab; n: number }[] {
  if (!pts.length) return [];
  const rand = seeded(pts.length * 7919 + k);
  const centres: Lab[] = [pts[Math.floor(rand() * pts.length)]!];
  const near = new Float64Array(pts.length).fill(Infinity);
  while (centres.length < Math.min(k, pts.length)) {
    let total = 0;
    for (const [i, p] of pts.entries()) total += near[i] = Math.min(near[i]!, dist2(p, centres.at(-1)!));
    let r = rand() * total;
    let pick = 0;
    for (; pick < pts.length - 1 && (r -= near[pick]!) > 0; pick++);
    centres.push(pts[pick]!);
  }
  const owner = new Int32Array(pts.length);
  for (let round = 0; round < 12; round++) {
    for (const [i, p] of pts.entries()) {
      let best = 0;
      for (let j = 1; j < centres.length; j++) if (dist2(p, centres[j]!) < dist2(p, centres[best]!)) best = j;
      owner[i] = best;
    }
    const sum = centres.map(() => [0, 0, 0, 0]);
    for (const [i, p] of pts.entries()) {
      const s = sum[owner[i]!]!;
      s[0]! += p[0];
      s[1]! += p[1];
      s[2]! += p[2];
      s[3]! += 1;
    }
    for (const [j, s] of sum.entries()) if (s[3]) centres[j] = [s[0]! / s[3], s[1]! / s[3], s[2]! / s[3]];
  }
  const out = centres.map((c, j) => ({ c, n: owner.reduce((m, o) => m + (o === j ? 1 : 0), 0) })).filter((x) => x.n > 0);
  for (let merged = true; merged; ) {
    merged = false;
    outer: for (let i = 0; i < out.length; i++)
      for (let j = i + 1; j < out.length; j++) {
        const a = out[i]!, b = out[j]!;
        if (dist2(a.c, b.c) < 0.045 ** 2) {
          const n2 = a.n + b.n;
          out[i] = { c: [(a.c[0] * a.n + b.c[0] * b.n) / n2, (a.c[1] * a.n + b.c[1] * b.n) / n2, (a.c[2] * a.n + b.c[2] * b.n) / n2], n: n2 };
          out.splice(j, 1);
          merged = true;
          break outer;
        }
      }
  }
  return out.sort((a, b) => b.n - a.n);
}

export type Palette = {
  /** The colours the pictures are made of, most of them first. */
  swatches: Swatch[];
  /** The vivid colours among them, however little of the picture they cover (a red bucket on a grey beach). */
  vivid: Swatch[];
  mood: FootageMood;
};

/** The colours `pixels` (RGB triples) are made of. Pixels are sampled down to about 24k, so any number of pictures is quick. */
export function paletteOf(pixels: Uint8Array): Palette {
  const n = Math.floor(pixels.length / 3);
  const step = Math.max(1, Math.floor(n / 24000));
  const pts: Lab[] = [];
  for (let i = 0; i < n; i += step) pts.push(oklab(pixels[i * 3]!, pixels[i * 3 + 1]!, pixels[i * 3 + 2]!));
  if (!pts.length) return { swatches: [], vivid: [], mood: { light: 0, warmth: 0, colour: 0 } };
  const mood = {
    light: pts.reduce((s, p) => s + p[0], 0) / pts.length,
    warmth: pts.reduce((s, p) => s + p[2], 0) / pts.length,
    colour: pts.reduce((s, p) => s + Math.hypot(p[1], p[2]), 0) / pts.length,
  };
  const swatch = ({ c, n }: { c: Lab; n: number }) => {
    const { l, c: chroma, h } = lch(c);
    return { hex: oklchHex(l, chroma, h), share: n / pts.length, l, c: chroma, h };
  };
  return {
    swatches: clusters(pts, 8).map(swatch),
    vivid: clusters(pts.filter((p) => Math.hypot(p[1], p[2]) >= 0.05), 6).map(swatch),
    mood,
  };
}

/**
 * A look's colours from footage: paper a soft tint of its light tones, ink a deep shade of its dark ones, and accents
 * from its vivid colours (the most prominent first), lifted so they read as highlights. Footage with too few vivid
 * colours gets accents around its own hue: its complement, then a third between.
 */
export function lookColorsFrom({ swatches, vivid }: Pick<Palette, "swatches" | "vivid">): LookColors {
  const main = swatches.filter((s) => s.share >= 0.015);
  const pool = main.length ? main : swatches;
  const first = pool[0] ?? { l: 0.6, c: 0, h: 220, share: 1, hex: "#999999" };
  // The light tone with the most area and the least colour.
  const soft = (s: Swatch) => s.share * (1 - Math.min(1, s.c * 5));
  const light = pool.filter((s) => s.l >= 0.7).sort((a, b) => soft(b) - soft(a))[0] ?? first;
  const dark = [...pool].sort((a, b) => a.l - b.l)[0] ?? first;
  const picks: Swatch[] = [];
  for (const s of vivid.filter((v) => v.share >= 0.002).sort((a, b) => b.share * b.c - a.share * a.c)) if (picks.length < 3 && picks.every((p) => hueGap(p.h, s.h) >= 40)) picks.push(s);
  const hues = picks.map((p) => p.h);
  if (!hues.length) hues.push([...pool].sort((a, b) => b.c - a.c)[0]?.h ?? 220);
  for (const turn of [180, 120, 240, 60, 300]) if (hues.length < 3 && hues.every((h) => hueGap(h, (hues[0]! + turn) % 360) >= 45)) hues.push((hues[0]! + turn) % 360);
  const accent = (h: number, l: number) => {
    const s = picks.find((x) => x.h === h);
    return oklchHex(Math.min(0.76, Math.max(0.56, s?.l ?? l)), Math.max(0.12, s?.c ?? 0.13), h);
  };
  return {
    paper: oklchHex(Math.max(0.94, light.l), Math.min(light.c, 0.025), light.h),
    ink: oklchHex(0.21, Math.min(dark.c, 0.03), dark.h),
    accent: accent(hues[0]!, 0.68),
    accent2: accent(hues[1]!, 0.62),
    accent3: accent(hues[2]!, 0.7),
  };
}


// ---------------------------------------------------------------------------------------------------------------
// Quantitative tonal measurement & 3-wheel grade matching
// ---------------------------------------------------------------------------------------------------------------

/** 0..255 sRGB summary statistics for one channel (or Rec.709 luma). */
export type ChannelStats = {
  mean: number;
  /** 5th percentile — black floor. */
  p05: number;
  /** 10th percentile — deep shadows. */
  p10: number;
  /** 50th percentile — midtones (median). */
  p50: number;
  /** 90th percentile — brights. */
  p90: number;
  /** 95th percentile — highlight ceiling. */
  p95: number;
};

/** Full tonal & color-balance fingerprint of a frame (0..255 sRGB scale). */
export type TonalProfile = {
  luma: ChannelStats;
  r: ChannelStats;
  g: ChannelStats;
  b: ChannelStats;
  /** Color temperature balance `(R - B) / (R + G + B)`: positive = warm, negative = cool. */
  warmth: number;
  /** Green–magenta tint `(G - (R + B)/2) / (R + G + B)`: positive = green, negative = magenta. */
  tint: number;
  /** Mean chroma `(max(r,g,b) - min(r,g,b)) / 255` in 0..1. */
  chroma: number;
};

const clamp01 = (x: number) => (x < 0 ? 0 : x > 1 ? 1 : x);
const clamp = (lo: number, hi: number, x: number) => (x < lo ? lo : x > hi ? hi : x);
const r1 = (x: number) => Math.round(x * 10) / 10;
const r3 = (x: number) => Math.round(x * 1000) / 1000;

function statsFromHist(hist: Uint32Array, total: number, sum: number): ChannelStats {
  if (total <= 0) return { mean: 0, p05: 0, p10: 0, p50: 0, p90: 0, p95: 0 };
  const pct = (q: number) => {
    const target = q * total;
    let acc = 0;
    for (let v = 0; v < 256; v++) {
      acc += hist[v]!;
      if (acc >= target) return v;
    }
    return 255;
  };
  return {
    mean: r1(sum / total),
    p05: pct(0.05),
    p10: pct(0.1),
    p50: pct(0.5),
    p90: pct(0.9),
    p95: pct(0.95),
  };
}

/**
 * Measures a frame's 0..255 tonal distribution (black floor `p05`, shadows `p10`, midtones `p50`, brights `p90`,
 * highlights `p95`, RGB means, warmth, tint, and chroma) from tightly packed 3-byte RGB pixels.
 */
export function tonalProfileOf(pixels: Uint8Array): TonalProfile {
  const n = Math.floor(pixels.length / 3);
  const hR = new Uint32Array(256);
  const hG = new Uint32Array(256);
  const hB = new Uint32Array(256);
  const hY = new Uint32Array(256);
  let sumR = 0, sumG = 0, sumB = 0, sumY = 0, sumChroma = 0;
  for (let i = 0; i < n; i++) {
    const r = pixels[i * 3]!;
    const g = pixels[i * 3 + 1]!;
    const b = pixels[i * 3 + 2]!;
    const y = Math.min(255, Math.max(0, Math.round(0.2126 * r + 0.7152 * g + 0.0722 * b)));
    hR[r]!++;
    hG[g]!++;
    hB[b]!++;
    hY[y]!++;
    sumR += r;
    sumG += g;
    sumB += b;
    sumY += y;
    const mx = r > g ? (r > b ? r : b) : g > b ? g : b;
    const mn = r < g ? (r < b ? r : b) : g < b ? g : b;
    sumChroma += (mx - mn) / 255;
  }
  const rStats = statsFromHist(hR, n, sumR);
  const gStats = statsFromHist(hG, n, sumG);
  const bStats = statsFromHist(hB, n, sumB);
  const lumaStats = statsFromHist(hY, n, sumY);
  const denom = rStats.mean + gStats.mean + bStats.mean;
  const warmth = denom >= 15 ? r3((rStats.mean - bStats.mean) / denom) : 0;
  const tint = denom >= 15 ? r3((gStats.mean - (rStats.mean + bStats.mean) / 2) / denom) : 0;
  const chroma = n > 0 ? r3(sumChroma / n) : 0;
  return { luma: lumaStats, r: rStats, g: gStats, b: bStats, warmth, tint, chroma };
}

/** Evaluates beatsheet's 3-wheel curve (`packages/video/src/grade.tsx`) on one channel value `x` in `0..1`. */
export function evalWheelChannel(x: number, lift = 0, gamma = 1, gain = 1): number {
  const lifted = x + lift * (1 - x);
  const gained = clamp01(lifted * gain);
  return Math.pow(gained, 1 / Math.max(0.1, gamma));
}

/**
 * Applies a `Grade` (in the exact order `packages/video/src/grade.tsx` renders it: color matrix → 3-wheel curves →
 * brightness → contrast → saturation) to tightly packed 3-byte RGB pixels, returning a new `Uint8Array`.
 */
export function applyGradeToPixels(pixels: Uint8Array, grade: Grade | undefined): Uint8Array {
  if (!grade) return new Uint8Array(pixels);
  const w = grade.warmth ?? 0;
  const t = grade.tint ?? 0;
  const f = grade.fade ?? 0;
  const hasMat = !!(w || t || f);
  const fadeLift = 0.2 * f;
  const matScale = [
    (1 + 0.1 * w + 0.03 * t) * (1 - fadeLift),
    (1 + 0.02 * w - 0.07 * t) * (1 - fadeLift),
    (1 - 0.16 * w + 0.03 * t) * (1 - fadeLift),
  ] as const;
  const matOff = [0.025 * w + fadeLift, fadeLift, -0.03 * w + fadeLift] as const;

  const lift = grade.wheels?.lift ?? [0, 0, 0];
  const gamma = grade.wheels?.gamma ?? [1, 1, 1];
  const gain = grade.wheels?.gain ?? [1, 1, 1];
  const hasWheels = !!(
    grade.wheels &&
    (lift.some((v) => Math.abs(v) > 1e-6) || gamma.some((v) => Math.abs(v - 1) > 1e-6) || gain.some((v) => Math.abs(v - 1) > 1e-6))
  );
  const bright = grade.brightness ?? 1;
  const contrast = grade.contrast ?? 1;
  const sat = grade.saturation ?? 1;

  // Precompute 256-entry per-channel LUT for matrix + wheels + brightness + contrast.
  const lut = [new Float32Array(256), new Float32Array(256), new Float32Array(256)] as const;
  for (let c = 0; c < 3; c++) {
    for (let i = 0; i < 256; i++) {
      let x = i / 255;
      if (hasMat) x = clamp01(matScale[c]! * x + matOff[c]!);
      if (hasWheels) x = evalWheelChannel(x, lift[c], gamma[c], gain[c]);
      if (bright !== 1) x = clamp01(x * bright);
      if (contrast !== 1) x = clamp01((x - 0.5) * contrast + 0.5);
      lut[c]![i] = x;
    }
  }

  const out = new Uint8Array(pixels.length);
  const n = Math.floor(pixels.length / 3);
  const doSat = Math.abs(sat - 1) > 1e-6;
  for (let i = 0; i < n; i++) {
    let r = lut[0]![pixels[i * 3]!]!;
    let g = lut[1]![pixels[i * 3 + 1]!]!;
    let b = lut[2]![pixels[i * 3 + 2]!]!;
    if (doSat) {
      const y = 0.2126 * r + 0.7152 * g + 0.0722 * b;
      r = clamp01(y + (r - y) * sat);
      g = clamp01(y + (g - y) * sat);
      b = clamp01(y + (b - y) * sat);
    }
    out[i * 3] = Math.round(r * 255);
    out[i * 3 + 1] = Math.round(g * 255);
    out[i * 3 + 2] = Math.round(b * 255);
  }
  return out;
}

function solveChannelWheels(
  s05: number,
  s50: number,
  s95: number,
  d05: number,
  d50: number,
  d95: number,
): { lift: number; gamma: number; gain: number } {
  const x0 = clamp01(s05 / 255);
  const x1 = clamp01(s50 / 255);
  const x2 = clamp01(s95 / 255);
  const y0 = clamp(0.004, 0.96, d05 / 255);
  const y1 = clamp(0.02, 0.98, d50 / 255);
  const y2 = clamp(0.08, 0.996, d95 / 255);

  // Degenerate near-flat source frame: simple lift/gain adjustment.
  if (x2 - x0 < 0.05) {
    const lift = clamp(-0.2, 0.2, y1 - x1);
    return { lift: r3(lift), gamma: 1, gain: 1 };
  }

  let best = { lift: 0, gamma: 1, gain: 1, err: Infinity };
  const evaluate = (gamma: number) => {
    const u0 = Math.pow(y0, gamma);
    const u2 = Math.pow(y2, gamma);
    const a = (u2 - u0) / Math.max(0.06, x2 - x0);
    const b = u0 - a * x0;
    const gain = clamp(0.55, 1.85, a + b);
    const lift = clamp(-0.2, 0.2, b / Math.max(0.1, gain));
    const e0 = evalWheelChannel(x0, lift, gamma, gain) - y0;
    const e1 = evalWheelChannel(x1, lift, gamma, gain) - y1;
    const e2 = evalWheelChannel(x2, lift, gamma, gain) - y2;
    // Shadows/black floor and midtones dominate perceived match at a cut boundary.
    const err = 2.2 * e0 * e0 + 1.8 * e1 * e1 + 1.0 * e2 * e2;
    if (err < best.err) best = { lift, gamma, gain, err };
  };

  // Coarse sweep then fine search around best gamma.
  for (let i = 0; i <= 32; i++) evaluate(0.55 + (i / 32) * 1.3);
  const center = best.gamma;
  for (let i = -10; i <= 10; i++) evaluate(clamp(0.55, 1.85, center + i * 0.006));

  return { lift: r3(best.lift), gamma: r3(best.gamma), gain: r3(best.gain) };
}

export type MatchGradeOpts = {
  /** Blend factor toward reference (0..1; default 0.85 so shadows/highlights keep natural headroom). */
  strength?: number;
  /** Match per-channel color cast in addition to tonal curve (default true; false matches luminance only). */
  matchColor?: boolean;
  /** Match saturation/chroma when chroma diverges (default true). */
  matchSaturation?: boolean;
};

/**
 * Computes a 3-wheel `Grade` (`wheels.lift`, `wheels.gamma`, `wheels.gain`, plus optional `saturation`) that brings
 * `source`'s black floor, shadows, midtones, highlights and color balance onto `reference`.
 */
export function matchGradeFromTones(source: TonalProfile, reference: TonalProfile, opts: MatchGradeOpts = {}): Grade {
  const k = clamp(0, 1, opts.strength ?? 0.85);
  const matchColor = opts.matchColor !== false;
  const matchSat = opts.matchSaturation !== false;
  const blend = (a: number, b: number) => a + k * (b - a);

  const lumaW = solveChannelWheels(
    source.luma.p05,
    source.luma.p50,
    source.luma.p95,
    blend(source.luma.p05, reference.luma.p05),
    blend(source.luma.p50, reference.luma.p50),
    blend(source.luma.p95, reference.luma.p95),
  );

  let lift: [number, number, number] = [lumaW.lift, lumaW.lift, lumaW.lift];
  let gamma: [number, number, number] = [lumaW.gamma, lumaW.gamma, lumaW.gamma];
  let gain: [number, number, number] = [lumaW.gain, lumaW.gain, lumaW.gain];

  if (matchColor) {
    const chSrc = [source.r, source.g, source.b] as const;
    const chRef = [reference.r, reference.g, reference.b] as const;
    const solved = chSrc.map((s, idx) => {
      const ref = chRef[idx]!;
      return solveChannelWheels(s.p05, s.p50, s.p95, blend(s.p05, ref.p05), blend(s.p50, ref.p50), blend(s.p95, ref.p95));
    });
    // Clamp per-channel deviation around neutral luma curve so a brightly colored prop in one shot doesn't skew tint wildly.
    const cap = (vals: [number, number, number], center: number, maxDev: number, lo: number, hi: number): [number, number, number] =>
      vals.map((v) => r3(clamp(lo, hi, center + clamp(-maxDev, maxDev, v - center)))) as [number, number, number];
    lift = cap([solved[0]!.lift, solved[1]!.lift, solved[2]!.lift], lumaW.lift, 0.06, -0.2, 0.2);
    gamma = cap([solved[0]!.gamma, solved[1]!.gamma, solved[2]!.gamma], lumaW.gamma, 0.22, 0.55, 1.85);
    gain = cap([solved[0]!.gain, solved[1]!.gain, solved[2]!.gain], lumaW.gain, 0.22, 0.55, 1.85);
  }

  const wheels: NonNullable<Grade["wheels"]> = {};
  if (lift.some((v) => Math.abs(v) >= 0.005)) wheels.lift = lift;
  if (gamma.some((v) => Math.abs(v - 1) >= 0.01)) wheels.gamma = gamma;
  if (gain.some((v) => Math.abs(v - 1) >= 0.01)) wheels.gain = gain;

  const out: Grade = {};
  if (Object.keys(wheels).length) out.wheels = wheels;

  if (matchSat && source.chroma >= 0.035 && reference.chroma >= 0.02) {
    const ratio = reference.chroma / source.chroma;
    if (Math.abs(ratio - 1) >= 0.14) {
      const sat = r3(clamp(0.7, 1.35, 1 + (ratio - 1) * k * 0.7));
      if (Math.abs(sat - 1) >= 0.03) out.saturation = sat;
    }
  }
  return out;
}

/** Formats a readable numeric comparison table of black floor, shadows, midtones, highlights and color balance. */
export function formatTonalTable(before: TonalProfile, after: TonalProfile, reference: TonalProfile): string {
  const pad = (s: string, w: number, right = false) => (right ? s.padStart(w) : s.padEnd(w));
  const row = (label: string, b: number, a: number, r: number, decimals = 0, signed = false) => {
    const fmt = (n: number) => `${signed && n > 0 ? "+" : ""}${n.toFixed(decimals)}`;
    const delta = a - r;
    const dStr = `${delta >= 0 ? "+" : ""}${delta.toFixed(decimals)}`;
    return `${pad(label, 18)} ${pad(fmt(b), 10, true)} ${pad(fmt(a), 10, true)} ${pad(fmt(r), 10, true)} ${pad(dStr, 8, true)}`;
  };
  return [
    `${pad("Metric", 18)} ${pad("Before", 10, true)} ${pad("Matched", 10, true)} ${pad("Reference", 10, true)} ${pad("Delta", 8, true)}`,
    `${"-".repeat(18)} ${"-".repeat(10)} ${"-".repeat(10)} ${"-".repeat(10)} ${"-".repeat(8)}`,
    row("Black floor (p05)", before.luma.p05, after.luma.p05, reference.luma.p05),
    row("Shadows (p10)", before.luma.p10, after.luma.p10, reference.luma.p10),
    row("Midtones (p50)", before.luma.p50, after.luma.p50, reference.luma.p50),
    row("Brights (p90)", before.luma.p90, after.luma.p90, reference.luma.p90),
    row("Highlights (p95)", before.luma.p95, after.luma.p95, reference.luma.p95),
    row("Mean luma", before.luma.mean, after.luma.mean, reference.luma.mean, 1),
    row("Warmth (R-B)", before.warmth, after.warmth, reference.warmth, 3, true),
    row("Tint (G-M)", before.tint, after.tint, reference.tint, 3, true),
    row("Chroma", before.chroma, after.chroma, reference.chroma, 3),
  ].join("\n");
}
