/**
 * The agent's look at its own cut before handing it over: a quick low-resolution render, a contact sheet of it (one
 * frame every second or two, read row by row), programmatic PASS/WARN/FAIL verification across layout geometry,
 * video/motion health, audio loudness, timing and design, and the problems a person would notice first.
 *
 * Then the design pass, for the shots that are designed rather than footage: each one larger, as it enters, midway and
 * settled, with DOM bounding-box verification (clipped text, safe margins, caption safe-zone clashes, overlapping text,
 * broken media, runtime scene errors) and blank-frame checks.
 */
import { execFile } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { promisify } from "node:util";
import sharp, { type OverlayOptions } from "sharp";
import {
  adjacentContinuityPairs,
  brandLook,
  auditLayoutBoxes,
  checkContinuityToneJump,
  checkScreenLegibility,
  formatReviewReport,
  formatTime,
  resolveTimeline,
  summarizeReviewChecks,
  type ContinuityPair,
  type FrameTone,
  type LayoutBox,
  type Project,
  type QuadCorners,
  type ReviewCheck,
  type Shot,
  type Timeline,
} from "@beatsheet/schema";
import { measureImageTone, type SampleAt } from "./grade.ts";
import { assetPath, cachePaths, WORKSPACE } from "./paths.ts";
import { replaceFile } from "./platform.ts";
import { sceneEventsForProject } from "./scenes.ts";
import { loadProject } from "./store.ts";

const run = promisify(execFile);
const ffmpegLog = (args: string[]) => run("ffmpeg", ["-hide_banner", "-nostats", ...args], { maxBuffer: 1 << 25 }).then((r) => r.stderr, (err: { stderr?: string }) => err.stderr ?? "");
const safeSlug = (s: string) => s.replace(/[^a-z0-9_-]+/gi, "-") || "cut";
const stamp = (s: number) => `${Math.round(s * 10) / 10}s`.replace(".", "_");

/** Resolves an optional time range or shot list against a timeline, clamped to the cut. */
export function reviewRange(tl: Timeline, opts: { from?: number; to?: number; shots?: string[] } = {}): { from: number; to: number; ranged: boolean } {
  const dur = Number.isFinite(tl.duration) && tl.duration > 0 ? tl.duration : 0;
  let from = opts.from;
  let to = opts.to;
  if (opts.shots?.length) {
    const picked = opts.shots.map((id) => {
      const r = tl.shots.find((s) => s.id === id);
      if (!r || !Number.isFinite(r.start) || !Number.isFinite(r.end)) throw new Error(`Shot "${id}" isn't in this format or has unresolved timing`);
      return r;
    });
    from ??= Math.min(...picked.map((r) => r.start));
    to ??= Math.max(...picked.map((r) => r.end));
  }
  if (from === undefined && to === undefined) return { from: 0, to: dur, ranged: false };
  const start = Math.max(0, from ?? 0);
  const end = Math.min(dur, to ?? dur);
  if (end <= start) throw new Error(`Nothing to review between ${formatTime(start)} and ${formatTime(end)} (cut runs ${formatTime(dur)})`);
  return { from: start, to: end, ranged: start > 0.05 || end < dur - 0.05 };
}

/** Where review_cut keeps its latest low-res preview video and contact sheets inside the project's .cache/. */
export function reviewPaths(projectDir: string, cutId: string, formatId: string, range?: { from: number; to: number }) {
  const base = join(projectDir, ".cache", "review");
  const span = range ? `-${stamp(range.from)}-${stamp(range.to)}` : "";
  const stem = `${safeSlug(cutId)}-${safeSlug(formatId)}${span}`;
  return {
    video: join(base, `${stem}.mp4`),
    sheet: join(base, `${stem}-sheet.jpg`),
    designs: join(base, `${stem}-designs.jpg`),
    continuity: join(base, `${stem}-continuity.jpg`),
    storyboard: join(base, `${stem}-storyboard.jpg`),
  };
}

/** Copies a rendered file into the project cache atomically, working across volumes (tmpdir → workspace). */
function keepFile(src: string, dest: string) {
  mkdirSync(dirname(dest), { recursive: true });
  const tmp = `${dest}.${process.pid}.tmp`;
  try {
    copyFileSync(src, tmp);
    replaceFile(tmp, dest);
  } finally {
    rmSync(tmp, { force: true });
  }
}

export type Review = {
  sheet: Buffer;
  every: number;
  columns: number;
  notes: string[];
  duration: number;
  /** The stretch reviewed, in seconds into the cut (0..duration for a full review). */
  from: number;
  to: number;
  ranged: boolean;
  /** The low-res preview MP4 (with sound) kept in the project's .cache/review/, for agents that can watch video. */
  videoFile: string;
  /** The contact sheet saved beside the preview MP4. */
  sheetFile: string;
  /** The designed shots, a row each (as `designRows` lists them): entering, midway and settled. */
  designs?: Buffer;
  designsFile?: string;
  designRows?: string[];
  /** What the project says about its design, for the design pass. */
  designNotes: string[];
  /** Side-by-side OUT → IN cut-boundary contact sheet for adjacent AI-generated and hybrid shots. */
  continuity?: Buffer;
  continuityFile?: string;
  continuityRows?: string[];
  continuityNotes: string[];
  /** Optional 1-tile-per-shot numbered storyboard contact sheet (for Turn 4 story-readability "friend test"). */
  storyboard?: Buffer;
  storyboardFile?: string;
  storyboardRows?: string[];
  /** True when zero checks failed (warnings are allowed). */
  passed: boolean;
  /** Structured PASS / WARN / FAIL checks across layout, motion, audio, timing and design. */
  checks: ReviewCheck[];
  /** Formatted PASS/FAIL summary table. */
  report: string;
};

/**
 * Runs ffmpeg signal analysis on a rendered preview MP4: frozen holds, unintentional black/blank frames,
 * rapid flash/strobe spikes, silence spans, and EBU R128 loudness + true peak clipping.
 */
export async function analyzeReviewVideo(
  video: string,
  opts: { from: number; span: number; tl: Timeline; project: Project },
): Promise<{ notes: string[]; checks: ReviewCheck[] }> {
  const { from, span, tl, project } = opts;
  const notes: string[] = [];
  const checks: ReviewCheck[] = [];

  // 1. Frozen holds (picture static for >= 2s).
  const freeze = await ffmpegLog(["-i", video, "-vf", "freezedetect=n=0.004:d=2", "-an", "-f", "null", "-"]);
  const starts = [...freeze.matchAll(/freeze_start: ([\d.]+)/g)].map((m) => Number(m[1]));
  const lengths = [...freeze.matchAll(/freeze_duration: ([\d.]+)/g)].map((m) => Number(m[1]));
  // An end card that comes to rest is how a designed cut should finish, so a short hold on its last designed shot is fine.
  const last = tl.shots.filter((r) => project.tracks.find((t) => t.id === r.track)?.kind === "picture" && Number.isFinite(r.end)).sort((a, b) => a.end - b.end).at(-1);
  const endCard = project.shots.find((x) => x.id === last?.id)?.content.kind === "coded";
  const holds = starts.map((s, i) => ({ s, len: lengths[i] ?? span - s })).filter(({ s, len }) => !(endCard && len <= 3.5 && from + s >= last!.start && from + s + len >= tl.duration - 0.1));
  if (holds.length) {
    for (const { s, len } of holds) {
      const cutAt = from + s;
      const shots = tl.shots.filter((r) => r.start < cutAt + len && r.end > cutAt && project.tracks.find((t) => t.id === r.track)?.kind === "picture").map((r) => r.id);
      const msg = `Nothing moves for ${len.toFixed(1)}s at ${formatTime(cutAt)}${shots.length ? ` (${shots.join(", ")})` : ""}: cut sooner, add motion (content.motion), or put something on top.`;
      notes.push(msg);
      checks.push({ id: "freeze-hold", category: "motion", status: "WARN", shot: shots[0], at: cutAt, summary: `Static frame for ${len.toFixed(1)}s at ${formatTime(cutAt)}`, detail: shots.join(", ") || undefined });
    }
  } else {
    checks.push({ id: "freeze-hold", category: "motion", status: "PASS", summary: starts.length ? "No static freezes ≥ 2s, apart from the end card coming to rest" : "No static freezes ≥ 2s" });
  }

  // 2. Unintentional blank/black gaps (>= 0.4s inside the cut; ignores brief <0.5s fade at start/end).
  const black = await ffmpegLog(["-i", video, "-vf", "blackdetect=d=0.4:pix_th=0.08", "-an", "-f", "null", "-"]);
  const blacks = [...black.matchAll(/black_start:([\d.]+)\s+black_end:([\d.]+)\s+black_duration:([\d.]+)/g)]
    .map((m) => ({ start: Number(m[1]), end: Number(m[2]), dur: Number(m[3]) }))
    .filter((b) => !(b.start < 0.05 && b.dur < 0.6) && !(b.end > span - 0.05 && b.dur < 0.6));
  if (blacks.length) {
    for (const b of blacks) {
      const cutAt = from + b.start;
      const shot = tl.shots.find((r) => r.start <= cutAt + b.dur / 2 && r.end >= cutAt + b.dur / 2 && project.tracks.find((t) => t.id === r.track)?.kind === "picture")?.id;
      notes.push(`Blank black gap for ${b.dur.toFixed(1)}s at ${formatTime(cutAt)}${shot ? ` (${shot})` : ""}: check missing media, gaps between shots, or crashed scenes.`);
      checks.push({ id: "blank-frames", category: "motion", status: "FAIL", shot, at: cutAt, summary: `Black/blank stretch of ${b.dur.toFixed(1)}s at ${formatTime(cutAt)}` });
    }
  } else {
    checks.push({ id: "blank-frames", category: "motion", status: "PASS", summary: "No unintentional blank/black gaps" });
  }

  // 3. Strobe / excessive rapid flash spikes (> 4 hard scene jumps in any 1s window).
  const sc = await ffmpegLog(["-i", video, "-vf", "select='gt(scene,0.55)',showinfo", "-an", "-f", "null", "-"]);
  const jumps = [...sc.matchAll(/pts_time:([\d.]+)/g)].map((m) => Number(m[1])).filter(Number.isFinite);
  let strobeAt: number | undefined;
  let strobeCount = 0;
  for (let i = 0; i < jumps.length; i++) {
    let j = i;
    while (j < jumps.length && jumps[j]! - jumps[i]! <= 1.0) j++;
    if (j - i > strobeCount) {
      strobeCount = j - i;
      if (strobeCount >= 5) strobeAt = from + jumps[i]!;
    }
  }
  if (strobeAt !== undefined) {
    notes.push(`Rapid flashing/strobe detected (${strobeCount} hard visual jumps within 1s at ${formatTime(strobeAt)}).`);
    checks.push({ id: "motion-strobe", category: "motion", status: "WARN", at: strobeAt, summary: `${strobeCount} hard visual jumps in 1s at ${formatTime(strobeAt)}` });
  } else {
    checks.push({ id: "motion-strobe", category: "motion", status: "PASS", summary: "No rapid strobe spikes detected" });
  }

  // 4. Audio silence & loudness / peak clipping.
  const quiet = await ffmpegLog(["-i", video, "-af", "silencedetect=noise=-45dB:d=1.2", "-vn", "-f", "null", "-"]);
  const silences = [...quiet.matchAll(/silence_start: ([\d.]+)[\s\S]*?silence_duration: ([\d.]+)/g)];
  if (silences.length) {
    for (const m of silences) {
      const cutAt = from + Number(m[1]);
      const dur = Number(m[2]);
      notes.push(`Silent for ${dur.toFixed(1)}s at ${formatTime(cutAt)}.`);
      checks.push({ id: "audio-silence", category: "audio", status: "WARN", at: cutAt, summary: `Silent for ${dur.toFixed(1)}s at ${formatTime(cutAt)}` });
    }
  } else {
    checks.push({ id: "audio-silence", category: "audio", status: "PASS", summary: "No dead silence gaps ≥ 1.2s" });
  }

  const loud = await ffmpegLog(["-i", video, "-af", "ebur128=peak=true", "-f", "null", "-"]);
  const summary = loud.slice(loud.lastIndexOf("Summary"));
  const lufs = Number(/I:\s*(-?[\d.]+) LUFS/.exec(summary)?.[1]);
  const peak = Number(/Peak:\s*(-?[\d.]+) dBFS/.exec(summary)?.[1]);
  if (Number.isFinite(lufs)) {
    notes.push(`Mix loudness ${lufs.toFixed(1)} LUFS before mastering (exports are mastered to -14).`);
    if (Number.isFinite(peak) && peak > -0.1) {
      checks.push({ id: "audio-loudness", category: "audio", status: "WARN", summary: `Mix peaks at ${peak.toFixed(1)} dBFS (${lufs.toFixed(1)} LUFS)`, detail: "Check track gains before mastering" });
    } else if (lufs < -38 && (tl.lines.length || tl.cues.length)) {
      checks.push({ id: "audio-loudness", category: "audio", status: "WARN", summary: `Very quiet mix (${lufs.toFixed(1)} LUFS)`, detail: "Narration or music may be muted or too low" });
    } else {
      checks.push({ id: "audio-loudness", category: "audio", status: "PASS", summary: `Mix loudness ${lufs.toFixed(1)} LUFS${Number.isFinite(peak) ? `, peak ${peak.toFixed(1)} dBFS` : ""}` });
    }
  }

  return { notes, checks };
}


/** Checks a rendered still JPEG for an empty solid-black frame (e.g. a scene that rendered nothing). */
export async function isStillBlank(file: string): Promise<boolean> {
  try {
    const stats = await sharp(file).stats();
    const ch = stats.channels.slice(0, 3);
    return ch.every((c) => c.mean < 6 && c.stdev < 1.5);
  } catch {
    return false;
  }
}

const MAX_CONTINUITY_PAIRS = 16;
const escapeXml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

async function frameTone(file: string): Promise<FrameTone> {
  const p = await measureImageTone(file);
  return {
    r: p.r.mean,
    g: p.g.mean,
    b: p.b.mean,
    luma: p.luma.mean,
    blackFloor: p.luma.p05,
    shadows: p.luma.p10,
    midtones: p.luma.p50,
    highlights: p.luma.p95,
    profile: p,
  };
}

/**
 * Extracts outgoing (`OUT`) and incoming (`IN`) boundary frames for adjacent generated and hybrid shot pairs
 * (`generated <-> generated`, `clip <-> generated`, `clip <-> coded`, `generated <-> coded`) from an already-rendered
 * review MP4, composites them side-by-side with clear cut labels into a continuity contact sheet, and flags sharp
 * black-floor, exposure, highlight, or color-cast jumps across same-place and hybrid cuts.
 */
export async function buildContinuitySheet(
  video: string,
  pairs: ContinuityPair[],
  opts: { from: number; vertical: boolean; dir: string },
): Promise<{ sheet: Buffer; file: string; rows: string[]; notes: string[]; checks: ReviewCheck[] }> {
  const shown = pairs.slice(0, MAX_CONTINUITY_PAIRS);
  const pairCols = shown.length > 6 ? 2 : 1;
  const pairRows = Math.ceil(shown.length / pairCols);
  const tileW = opts.vertical ? (pairCols === 2 ? 162 : 216) : pairCols === 2 ? 304 : 384;
  const tileH = opts.vertical ? (pairCols === 2 ? 288 : 384) : pairCols === 2 ? 171 : 216;
  const innerGap = 4;
  const pairGap = 14;
  const headerH = 26;
  const cellW = tileW * 2 + innerGap;
  const cellH = headerH + tileH;
  const canvasW = pairGap + pairCols * (cellW + pairGap);
  const canvasH = pairGap + pairRows * (cellH + pairGap);
  const scalePad = `scale=${tileW}:${tileH}:force_original_aspect_ratio=decrease,pad=${tileW}:${tileH}:(ow-iw)/2:(oh-ih)/2:color=#111111`;

  const framesDir = join(opts.dir, "continuity");
  mkdirSync(framesDir, { recursive: true });
  const composites: OverlayOptions[] = [];
  const rows: string[] = [];
  const notes: string[] = [];
  const checks: ReviewCheck[] = [];
  let auditedCuts = 0;
  let lightingWarns = 0;

  for (const [idx, pair] of shown.entries()) {
    const outFile = join(framesDir, `p${idx}-out.jpg`);
    const inFile = join(framesDir, `p${idx}-in.jpg`);
    // Measure tonal distributions on unpadded frames so letterbox padding never corrupts black floor (p05).
    const outRaw = join(framesDir, `p${idx}-out-raw.jpg`);
    const inRaw = join(framesDir, `p${idx}-in-raw.jpg`);
    const outSeek = Math.max(0, pair.outAt - opts.from).toFixed(3);
    const inSeek = Math.max(0, pair.inAt - opts.from).toFixed(3);
    await Promise.all([
      run("ffmpeg", ["-v", "error", "-y", "-ss", outSeek, "-i", video, "-frames:v", "1", "-q:v", "3", outRaw]),
      run("ffmpeg", ["-v", "error", "-y", "-ss", inSeek, "-i", video, "-frames:v", "1", "-q:v", "3", inRaw]),
    ]);
    await Promise.all([
      run("ffmpeg", ["-v", "error", "-y", "-i", outRaw, "-vf", scalePad, "-q:v", "3", outFile]),
      run("ffmpeg", ["-v", "error", "-y", "-i", inRaw, "-vf", scalePad, "-q:v", "3", inFile]),
    ]);
    const [outTone, inTone] = await Promise.all([frameTone(outRaw), frameTone(inRaw)]);
    if (pair.sharedPlaces.length || pair.hybrid) auditedCuts++;
    const jump = checkContinuityToneJump(pair, outTone, inTone);
    if (jump) {
      lightingWarns++;
      checks.push(jump);
      notes.push(`${jump.summary}${jump.detail ? `: ${jump.detail}` : ""}`);
    }

    const col = idx % pairCols;
    const row = Math.floor(idx / pairCols);
    const left = pairGap + col * (cellW + pairGap);
    const top = pairGap + row * (cellH + pairGap);
    const shortKind = (k: string) => (k === "generated" ? "gen" : k);
    const kindTag = pair.hybrid && pair.kinds ? `  [${shortKind(pair.kinds[0])}→${shortKind(pair.kinds[1])}]` : "";
    const p05Tag =
      outTone.blackFloor !== undefined && inTone.blackFloor !== undefined
        ? `  p05 ${Math.round(outTone.blackFloor)}→${Math.round(inTone.blackFloor)}`
        : "";
    const rawTitle = `#${idx + 1}  ${pair.from} OUT → ${pair.to} IN  ·  ${formatTime(pair.cutAt)}${kindTag}${p05Tag}`;
    const maxChars = Math.max(22, Math.floor((cellW - 20) / 7));
    const label = rawTitle.length > maxChars ? `${rawTitle.slice(0, maxChars - 1)}…` : rawTitle;
    const accent = jump ? "#f59e0b" : pair.hybrid ? "#38bdf8" : "#3f3f46";
    const headerSvg = Buffer.from(
      `<svg width="${cellW}" height="${headerH}" xmlns="http://www.w3.org/2000/svg">` +
        `<rect width="${cellW}" height="${headerH}" fill="#27272a"/>` +
        `<rect width="4" height="${headerH}" fill="${accent}"/>` +
        `<text x="10" y="17" fill="#f4f4f5" font-family="sans-serif" font-size="12" font-weight="600">${escapeXml(label)}</text>` +
        `</svg>`,
    );
    composites.push(
      { input: headerSvg, left, top },
      { input: outFile, left, top: top + headerH },
      { input: inFile, left: left + tileW + innerGap, top: top + headerH },
    );

    const ctxParts: string[] = [];
    if (pair.hybrid && pair.kinds) ctxParts.push(`hybrid: ${pair.kinds[0]} → ${pair.kinds[1]}`);
    if (pair.sharedPlaces.length) ctxParts.push(`same place: ${pair.sharedPlaces.map((id) => `@${id}`).join(", ")}`);
    if (pair.sharedCast.length) ctxParts.push(`shared: ${pair.sharedCast.map((id) => `@${id}`).join(", ")}`);
    if (outTone.blackFloor !== undefined && inTone.blackFloor !== undefined) {
      ctxParts.push(`p05 ${Math.round(outTone.blackFloor)}→${Math.round(inTone.blackFloor)}`);
    }
    rows.push(`${pair.from} → ${pair.to} at ${formatTime(pair.cutAt)}${ctxParts.length ? ` (${ctxParts.join("; ")})` : ""}${jump ? " [lighting/color WARN]" : ""}`);
  }

  if (auditedCuts > 0 && lightingWarns === 0) {
    checks.push({
      id: "continuity-lighting",
      category: "continuity",
      status: "PASS",
      summary: `No sharp lighting, black-floor, or color jumps across ${auditedCuts} audited cut${auditedCuts === 1 ? "" : "s"}`,
    });
  }
  if (pairs.length > MAX_CONTINUITY_PAIRS) {
    notes.push(`Showing the first ${MAX_CONTINUITY_PAIRS} of ${pairs.length} cut pairs — pass shots or from/to to audit the rest scene by scene.`);
  }

  const outPath = join(opts.dir, "continuity.jpg");
  const sheet = await sharp({
    create: { width: canvasW, height: canvasH, channels: 3, background: { r: 24, g: 24, b: 27 } },
  })
    .composite(composites)
    .jpeg({ quality: 88 })
    .toFile(outPath)
    .then(() => readFileSync(outPath));
  return { sheet, file: outPath, rows, notes, checks };
}

/** One frame every so often, in rows. A tile's height follows the video's shape, so a square or 4:5 cut isn't squashed. */
export async function contactSheet(video: string, out: string, opts: { every: number; columns: number; rows: number; tileWidth: number }): Promise<void> {
  const { every, columns, rows, tileWidth } = opts;
  await run("ffmpeg", ["-v", "error", "-y", "-i", video, "-vf", `fps=1/${every},scale=${tileWidth}:-2,tile=${columns}x${rows}:padding=4:color=gray`, "-frames:v", "1", "-q:v", "4", out], { maxBuffer: 1 << 24 });
}

export async function reviewCut(projectId: string, opts: { cut?: string; format?: string; from?: number; to?: number; shots?: string[]; storyboard?: boolean } = {}): Promise<Review> {
  const { project, dir: projDir } = loadProject(projectId, opts.cut);
  const fmt = project.formats.find((f) => f.id === opts.format) ?? project.formats[0]!;
  const tl = resolveTimeline(project, fmt.id, { sceneEvents: await sceneEventsForProject(projectId, project, fmt.id) });
  const { from, to, ranged } = reviewRange(tl, opts);
  const kept = reviewPaths(projDir, project.cut.id, fmt.id, ranged ? { from, to } : undefined);
  const dir = join(tmpdir(), `beatsheet-review-${process.pid}-${Date.now().toString(36)}`);
  mkdirSync(dir, { recursive: true });
  try {
    const { renderProject } = await import("./render.ts");
    const video = await renderProject(projectId, {
      cut: project.cut.id,
      format: fmt.id,
      quality: "proxy",
      scale: 0.3,
      out: join(dir, "review.mp4"),
      master: false,
      ...(ranged ? { range: { from, to } } : {}),
    });
    const duration = tl.duration;
    const span = Math.max(0.5, to - from);
    const every = span > 90 ? 2 : ranged && span <= 15 ? 0.5 : 1;
    const vertical = fmt.height > fmt.width;
    const columns = vertical ? 10 : 6;
    const frames = Math.max(1, Math.ceil(span / every));
    const rows = Math.max(1, Math.ceil(frames / columns));
    const sheetFile = join(dir, "sheet.jpg");
    await contactSheet(video, sheetFile, { every, columns, rows, tileWidth: vertical ? 216 : 320 });

    const videoAudit = await analyzeReviewVideo(video, { from, span, tl, project });
    const structural = projectChecks(project, tl, fmt.id, fmt.width, fmt.height, ranged ? { from, to } : undefined);
    const notes = [...videoAudit.notes, ...structural.notes];
    const allChecks: ReviewCheck[] = [...videoAudit.checks, ...structural.checks];

    // The designed shots, bigger: the picture track's first, then overlays, longest first, up to ten.
    const tracks = new Map(project.tracks.map((t) => [t.id, t]));
    const shots = new Map(project.shots.map((s) => [s.id, s]));
    const designed = tl.shots
      .filter((r) => shots.get(r.id)?.content.kind === "coded" && Number.isFinite(r.start) && r.end > r.start && (!ranged || (r.end > from && r.start < to)))
      .sort((a, b) => Number(tracks.get(b.track)?.kind === "picture") - Number(tracks.get(a.track)?.kind === "picture") || b.end - b.start - (a.end - a.start))
      .slice(0, 10)
      .sort((a, b) => a.start - b.start);
    let designs: Buffer | undefined;
    let designsFile: string | undefined;
    const designRows: string[] = [];
    if (designed.length) {
      const { renderStills } = await import("./render.ts");
      const sampleMeta = designed.flatMap((r) => [0.2, 0.55, 0.92].map((f) => ({ shot: r.id, at: r.start + (r.end - r.start) * f, frac: f })));
      const times = sampleMeta.map((m) => m.at);
      const stills = join(dir, "designs");
      mkdirSync(stills, { recursive: true });
      const layoutSamples = new Map<number, LayoutBox[]>();
      const stillFiles = await renderStills(projectId, {
        cut: project.cut.id,
        format: fmt.id,
        times,
        scale: vertical ? 0.3 : 0.25,
        dir: stills,
        onLayout: (idx, boxes) => {
          layoutSamples.set(idx, boxes);
        },
      });
      // Programmatic DOM layout & blank-still checks on each designed shot.
      const layoutIssues: ReviewCheck[] = [];
      let auditedFrames = 0;
      for (const [idx, meta] of sampleMeta.entries()) {
        const s = shots.get(meta.shot)!;
        const boxes = layoutSamples.get(idx);
        if (boxes) {
          auditedFrames++;
          const found = auditLayoutBoxes(boxes, {
            width: fmt.width,
            height: fmt.height,
            shot: meta.shot,
            at: meta.at,
            captions: !!project.captions && s.captions !== false,
            captionPosition: project.captions?.position,
          });
          // Deduplicate per (shot, check id) keeping the first sample that hit it.
          for (const c of found) {
            if (!layoutIssues.some((x) => x.shot === c.shot && x.id === c.id)) layoutIssues.push(c);
          }
        }
        // Check midway frame for a completely blank black render.
        if (meta.frac === 0.55 && stillFiles[idx] && (await isStillBlank(stillFiles[idx]!))) {
          layoutIssues.push({
            id: "blank-scene",
            category: "layout",
            status: "FAIL",
            shot: meta.shot,
            at: meta.at,
            summary: `Designed shot ${meta.shot} rendered completely blank at midway (${formatTime(meta.at)})`,
          });
        }
      }
      if (layoutIssues.length) {
        allChecks.push(...layoutIssues);
      } else if (auditedFrames > 0) {
        allChecks.push({
          id: "layout-verified",
          category: "layout",
          status: "PASS",
          summary: `Verified ${auditedFrames} designed frame${auditedFrames === 1 ? "" : "s"} across ${designed.length} shot${designed.length === 1 ? "" : "s"} (no clipping, overlap, safe-zone clash or errors)`,
        });
      }

      const designFile = join(dir, "designs.jpg");
      await run("ffmpeg", ["-v", "error", "-y", "-i", join(stills, "still-%03d.jpg"), "-vf", `tile=3x${designed.length}:padding=6:color=gray`, "-frames:v", "1", "-q:v", "3", designFile], { maxBuffer: 1 << 24 });
      designs = readFileSync(designFile);
      keepFile(designFile, kept.designs);
      designsFile = kept.designs;
      for (const r of designed) {
        const s = shots.get(r.id)!;
        const c = s.content.kind === "coded" ? s.content.component : "";
        designRows.push(`${r.id} (${c}${s.label ? `, "${s.label}"` : ""}) ${formatTime(r.start)}–${formatTime(r.end)}`);
      }
    } else {
      rmSync(kept.designs, { force: true });
    }
    const designNotes = designChecks(project);
    for (const dn of designNotes) allChecks.push({ id: "design-polish", category: "design", status: "WARN", summary: dn.split(":")[0] ?? dn, detail: dn });

    // Continuity pass for cuts with adjacent AI-generated or hybrid shots (clip <-> generated, clip <-> coded, generated <-> coded):
    // side-by-side OUT → IN cut-pairs sheet + black-floor/exposure/color jump audit.
    const genPairs = adjacentContinuityPairs(project, tl, ranged ? { from, to } : undefined);
    let continuity: Buffer | undefined;
    let continuityFile: string | undefined;
    let continuityRows: string[] | undefined;
    const continuityNotes: string[] = [];
    if (genPairs.length) {
      const built = await buildContinuitySheet(video, genPairs, { from, vertical, dir });
      continuity = built.sheet;
      keepFile(built.file, kept.continuity);
      continuityFile = kept.continuity;
      continuityRows = built.rows;
      continuityNotes.push(...built.notes);
      allChecks.push(...built.checks);
    } else {
      rmSync(kept.continuity, { force: true });
    }

    let storyboard: Buffer | undefined;
    let storyboardFile: string | undefined;
    let storyboardRows: string[] | undefined;
    if (opts.storyboard) {
      const sb = await storyboardSheet(projectId, {
        cut: opts.cut,
        format: fmt.id,
        from: ranged ? from : undefined,
        to: ranged ? to : undefined,
        shots: opts.shots,
      });
      storyboard = sb.sheet;
      storyboardFile = sb.file;
      storyboardRows = sb.rows;
    }

    const { passed } = summarizeReviewChecks(allChecks);
    const report = formatReviewReport(allChecks);
    keepFile(video, kept.video);
    keepFile(sheetFile, kept.sheet);
    return {
      sheet: readFileSync(sheetFile),
      every,
      columns,
      notes,
      duration,
      from,
      to,
      ranged,
      videoFile: kept.video,
      sheetFile: kept.sheet,
      designs,
      designsFile,
      designRows,
      designNotes,
      continuity,
      continuityFile,
      continuityRows,
      continuityNotes,
      storyboard,
      storyboardFile,
      storyboardRows,
      passed,
      checks: allChecks,
      report,
    };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** What the project itself says about the design of its designed shots. */
export function designChecks(p: Project): string[] {
  const out: string[] = [];
  // Blender plates carry their own rendered art direction and can recur by design across episodes.
  const coded = p.shots.filter((s) => s.content.kind === "coded" && s.content.component !== "kit:BlenderScene");
  const titled = coded.length || p.shots.some((s) => s.content.kind === "text") || !!p.captions;
  if (titled && !Object.keys(brandLook(p).colors ?? {}).length)
    out.push(
      "There's no /look: titles and designed shots draw in beatsheet's plain neutrals. Give the project a look of its own: the brand's colours and fonts when there is one (its site's CSS, its logo), else one from the footage and the occasion (palette for its colours, a font that suits the mood, a grade), offered as a choice with preview_looks if the person hasn't said what they're after.",
    );
  if (!coded.length) return out;
  const component = (s: (typeof coded)[number]) => (s.content.kind === "coded" ? s.content.component : "");
  // A vibe's pieces hold the project's own words and screens and are meant to recur; the rest of the kit is stock.
  const pieces = new Set(["kit:Type", "kit:Device"]);
  const own = coded.filter((s) => !component(s).startsWith("kit:") || pieces.has(component(s)));
  if (coded.length >= 3 && !own.length)
    out.push(`All ${coded.length} designed shots are stock kit scenes. The moments that carry the video (the hook, the reveal, the end card) should be scenes written for this project with write_scene, in its own design system; keep the kit for quick utility shots.`);
  const uses = new Map<string, string[]>();
  for (const s of coded) if (component(s).startsWith("kit:") && !pieces.has(component(s))) uses.set(component(s), [...(uses.get(component(s)) ?? []), s.id]);
  for (const [name, ids] of uses)
    if (ids.length >= 3) out.push(`${name} is used ${ids.length} times (${ids.join(", ")}): vary them, or make it a deliberate recurring device in the project's own style.`);
  const loud = p.shots.filter((s) => ["slam", "glitch", "flash", "whip"].includes(s.transition?.kind ?? "")).map((s) => s.id);
  if (loud.length >= 3 && loud.length > p.shots.length / 5)
    out.push(`${loud.length} shots come in with a slam, glitch, flash or whip (${loud.join(", ")}): keep hard hits for the one or two moments that earn them; most cuts read better clean.`);
  return out;
}

/** What's worth fixing, from the project itself, returned as both readable notes and structured PASS/WARN/FAIL checks. */
export function projectChecks(
  p: Project,
  tl: ReturnType<typeof resolveTimeline>,
  format: string,
  width: number,
  height: number,
  range?: { from: number; to: number },
): { notes: string[]; checks: ReviewCheck[] } {
  const notes: string[] = [];
  const checks: ReviewCheck[] = [];
  const shots = new Map(p.shots.map((s) => [s.id, s]));
  const assets = new Map(p.assets.map((a) => [a.id, a]));
  if (!range) {
    if (p.spec.targetLength && Math.abs(tl.duration - p.spec.targetLength) > Math.max(3, p.spec.targetLength * 0.15)) {
      const msg = `It runs ${formatTime(tl.duration)}; the target is ${p.spec.targetLength}s.`;
      notes.push(msg);
      checks.push({ id: "target-length", category: "timing", status: "WARN", summary: msg });
    }
    if (p.spec.maxLength) {
      if (tl.duration > p.spec.maxLength) {
        const msg = `It's over the ${p.spec.maxLength}s limit.`;
        notes.push(msg);
        checks.push({ id: "max-length", category: "timing", status: "FAIL", summary: `Cut (${formatTime(tl.duration)}) exceeds ${p.spec.maxLength}s maxLength` });
      } else {
        checks.push({ id: "max-length", category: "timing", status: "PASS", summary: `Within ${p.spec.maxLength}s limit (${formatTime(tl.duration)})` });
      }
    }
    if (tl.lines.length && !p.captions) {
      notes.push("There's narration but no captions: most people watch with the sound off. Turn them on with /captions.");
      checks.push({ id: "captions", category: "design", status: "WARN", summary: "Narration present with captions disabled" });
    }
    if (!tl.sfx.length && tl.shots.length > 6) {
      notes.push("No sound effects: a whoosh or pop on the big cuts, a shutter or tick where something happens, makes it feel made.");
      checks.push({ id: "sfx", category: "audio", status: "WARN", summary: "No sound effects cues in cut" });
    }
  }
  const frameAspect = width / height;
  let aspectBad = 0;
  for (const r of tl.shots) {
    if (range && (r.end <= range.from || r.start >= range.to)) continue;
    const s = shots.get(r.id);
    if (!s || s.content.kind !== "clip") continue;
    const a = assets.get(s.content.asset);
    if (!a?.width || !a?.height || a.cutout) continue;
    const aspect = a.width / a.height;
    const mismatch = aspect / frameAspect;
    if ((mismatch > 1.4 || mismatch < 0.7) && !s.content.reframe?.[format] && !s.content.motion) {
      aspectBad++;
      notes.push(`${r.id} is ${aspect > 1 ? "landscape" : "portrait"} footage in a ${width}×${height} frame with no reframe: set content.reframe.${format} (or follow a subject) so the crop keeps what matters.`);
      checks.push({ id: "aspect-reframe", category: "media", status: "WARN", shot: r.id, at: r.start, summary: `${r.id} has uncropped aspect mismatch in ${width}×${height}` });
    }
    if (a.kind === "image" && r.end - r.start > 3.5 && !s.content.motion) {
      notes.push(`${r.id} holds a photo for ${(r.end - r.start).toFixed(1)}s: give it motion or cut sooner.`);
      checks.push({ id: "static-photo", category: "motion", status: "WARN", shot: r.id, at: r.start, summary: `${r.id} holds a still photo for ${(r.end - r.start).toFixed(1)}s without motion` });
    }
  }
  if (!aspectBad) checks.push({ id: "aspect-reframe", category: "media", status: "PASS", summary: "All clip orientations match or reframe cleanly" });

  // Diegetic screen mobile legibility check for kit:ScreenInsert shots with built-in UI text.
  for (const r of tl.shots) {
    if (range && (r.end <= range.from || r.start >= range.to)) continue;
    const s = shots.get(r.id);
    if (!s || s.content.kind !== "coded" || s.content.component !== "kit:ScreenInsert") continue;
    const props = s.content.props ?? {};
    const mode = typeof props.mode === "string" ? props.mode : props.asset ? "asset" : "progress";
    if (mode === "asset") continue;
    const corners = Array.isArray(props.corners) && props.corners.length === 4 ? (props.corners as QuadCorners) : undefined;
    const tracked = Array.isArray(props.trackCorners) && props.trackCorners.length
      ? ((props.trackCorners[0] as { corners?: QuadCorners })?.corners)
      : undefined;
    const quad = corners ?? tracked;
    if (!quad) continue;
    const leg = checkScreenLegibility(quad, 0.055, height);
    if (!leg.readable) {
      const msg = `${r.id} (kit:ScreenInsert) may be hard to read on phones (~${leg.effectivePx}px effective text height; aim for >= ${leg.minRecommendedPx}px — punch in closer or enlarge the screen quad).`;
      notes.push(msg);
      checks.push({ id: "screen-legibility", category: "design", status: "WARN", shot: r.id, at: r.start, summary: `${r.id} diegetic screen text may be too small on phones`, detail: msg });
    }
  }

  const designed = p.shots.filter((s) => s.content.kind === "coded").length;
  if (!range && tl.duration > 20 && designed === 0) notes.push("Every shot is footage: a designed scene or two (a title, a stat, a before/after, labelled parts) would lift it.");
  if (tl.diagnostics.length) {
    const detail = tl.diagnostics.map((d) => `${d.where}: ${d.message}`).join("; ");
    notes.push(`Timing problems: ${detail}`);
    checks.push({ id: "timeline-diagnostics", category: "timing", status: "FAIL", summary: `${tl.diagnostics.length} unresolved timeline diagnostic${tl.diagnostics.length === 1 ? "" : "s"}`, detail });
  } else {
    checks.push({ id: "timeline-diagnostics", category: "timing", status: "PASS", summary: "Timeline resolves cleanly with zero timing diagnostics" });
  }
  return { notes, checks };
}

// ---------------------------------------------------------------------------------------------------------------
// 1-tile-per-shot numbered storyboard contact sheet & Before/After comparison sheet.

const FIDELITY_COLOR: Record<string, string> = {
  idea: "#71717a",
  board: "#38bdf8",
  rough: "#f59e0b",
  final: "#22c55e",
};

const MAX_STORYBOARD_TILES = 24;

function wrapLines(text: string, maxChars: number, maxLines: number): string[] {
  const words = text.trim().split(/\s+/).filter(Boolean);
  const out: string[] = [];
  let cur = "";
  for (const w of words) {
    if (!cur) {
      cur = w;
    } else if (cur.length + 1 + w.length <= maxChars) {
      cur += ` ${w}`;
    } else {
      out.push(cur);
      if (out.length >= maxLines - 1) {
        const rest = [w, ...words.slice(words.indexOf(w) + 1)].join(" ");
        out.push(rest.length > maxChars ? `${rest.slice(0, maxChars - 1)}…` : rest);
        return out;
      }
      cur = w;
    }
  }
  if (cur) out.push(cur.length > maxChars ? `${cur.slice(0, maxChars - 1)}…` : cur);
  return out.slice(0, maxLines);
}

function placeholderTileSvg(width: number, height: number, title: string, body: string): Buffer {
  const lines = wrapLines(body || "(no visual yet)", Math.max(18, Math.floor((width - 28) / 7)), 5);
  return Buffer.from(
    `<svg width="${width}" height="${height}" xmlns="http://www.w3.org/2000/svg">` +
      `<rect width="${width}" height="${height}" fill="#18181b"/>` +
      `<rect x="1" y="1" width="${width - 2}" height="${height - 2}" fill="none" stroke="#3f3f46" stroke-dasharray="4 4"/>` +
      `<text x="14" y="28" fill="#a1a1aa" font-family="sans-serif" font-size="11" font-weight="700">${escapeXml(title)}</text>` +
      lines
        .map(
          (line, i) =>
            `<text x="14" y="${52 + i * 18}" fill="#e4e4e7" font-family="sans-serif" font-size="12">${escapeXml(line)}</text>`,
        )
        .join("") +
      `</svg>`,
  );
}

async function fitTileBuffer(file: string, width: number, height: number): Promise<Buffer> {
  return sharp(file)
    .rotate()
    .resize(width, height, { fit: "contain", background: { r: 17, g: 17, b: 17 } })
    .jpeg({ quality: 88 })
    .toBuffer();
}

async function extractVideoStill(videoFile: string, seconds: number, outFile: string): Promise<boolean> {
  const attempt = async (t: number) => {
    await run("ffmpeg", ["-v", "error", "-y", "-ss", Math.max(0, t).toFixed(3), "-i", videoFile, "-frames:v", "1", "-q:v", "3", outFile], { maxBuffer: 1 << 24 });
    return existsSync(outFile);
  };
  if (await attempt(seconds)) return true;
  if (seconds > 0.3 && (await attempt(seconds - 0.3))) return true;
  return attempt(0);
}

export type StoryboardSheetResult = {
  sheet: Buffer;
  file: string;
  rows: string[];
  count: number;
  totalShots: number;
};

/**
 * Builds a fast 1-tile-per-shot numbered storyboard sheet (`#1  s01 · Opening · 2.5s [board]`) for Turn 4's
 * story-readability "friend test". Uses existing boards, takes, clip posters, or single-frame extractions without
 * rendering a full preview video; batches any coded shots through one `renderStills` call.
 */
export async function storyboardSheet(
  projectId: string,
  opts: { cut?: string; format?: string; shots?: string[]; from?: number; to?: number; columns?: number } = {},
): Promise<StoryboardSheetResult> {
  const { project, dir: projDir } = loadProject(projectId, opts.cut);
  const fmt = project.formats.find((f) => f.id === opts.format) ?? project.formats[0]!;
  const tl = resolveTimeline(project, fmt.id, { sceneEvents: await sceneEventsForProject(projectId, project, fmt.id) });
  const pictureTracks = new Set(project.tracks.filter((t) => t.kind === "picture").map((t) => t.id));
  const shotsById = new Map(project.shots.map((s) => [s.id, s]));
  const assetsById = new Map(project.assets.map((a) => [a.id, a]));
  const shotFilter = opts.shots?.length ? new Set(opts.shots) : undefined;

  const ordered = tl.shots
    .filter((r) => pictureTracks.has(r.track) && Number.isFinite(r.start) && Number.isFinite(r.end) && r.end > r.start)
    .filter((r) => (!shotFilter || shotFilter.has(r.id)))
    .filter((r) => (opts.from === undefined || r.end > opts.from + 1e-3) && (opts.to === undefined || r.start < opts.to - 1e-3))
    .sort((a, b) => a.start - b.start);

  if (!ordered.length) throw new Error("No resolved picture shots found to build a storyboard sheet");
  const shown = ordered.slice(0, MAX_STORYBOARD_TILES);
  const vertical = fmt.height > fmt.width;
  const cols = Math.min(shown.length, Math.max(1, opts.columns ?? (vertical ? 4 : 3)));
  const rowsCount = Math.ceil(shown.length / cols);
  const tileW = vertical ? 216 : 360;
  const tileH = vertical ? 384 : 202;
  const headerH = 26;
  const footerH = 22;
  const gap = 12;
  const cellW = tileW;
  const cellH = headerH + tileH + footerH;
  const canvasW = gap + cols * (cellW + gap);
  const canvasH = gap + rowsCount * (cellH + gap);

  const work = join(tmpdir(), `beatsheet-storyboard-${process.pid}-${Date.now().toString(36)}`);
  mkdirSync(work, { recursive: true });
  try {
    // Batch-render any coded shots in a single Chromium session.
    const codedEntries = shown
      .map((r, idx) => ({ r, idx, s: shotsById.get(r.id)! }))
      .filter((x) => x.s?.content.kind === "coded");
    const codedFiles = new Map<number, string>();
    if (codedEntries.length) {
      const { renderStills } = await import("./render.ts");
      const stillsDir = join(work, "coded");
      mkdirSync(stillsDir, { recursive: true });
      const files = await renderStills(projectId, {
        cut: opts.cut,
        format: fmt.id,
        times: codedEntries.map((x) => x.r.start + (x.r.end - x.r.start) * 0.5),
        scale: vertical ? 0.3 : 0.35,
        dir: stillsDir,
      });
      codedEntries.forEach((x, i) => {
        if (files[i]) codedFiles.set(x.idx, files[i]!);
      });
    }

    const composites: OverlayOptions[] = [];
    const rows: string[] = [];

    for (const [idx, r] of shown.entries()) {
      const s = shotsById.get(r.id)!;
      const dur = Math.max(0, r.end - r.start);
      let tileBuf: Buffer | undefined;

      if (s.content.kind === "coded") {
        const f = codedFiles.get(idx);
        if (f && existsSync(f)) tileBuf = await fitTileBuffer(f, tileW, tileH);
      } else if (s.content.kind === "clip" || s.content.kind === "generated") {
        const aid =
          s.content.kind === "clip"
            ? s.content.version ?? s.content.asset
            : s.content.take ?? s.content.start ?? s.content.takes?.[0];
        const a = aid ? assetsById.get(aid) : undefined;
        if (a) {
          const src = assetPath(project, projDir, a);
          const poster = cachePaths(projDir, a.id).poster;
          if (a.kind === "image" && existsSync(src)) {
            tileBuf = await fitTileBuffer(src, tileW, tileH);
          } else if (a.kind === "video") {
            if (existsSync(src)) {
              const out = join(work, `s-${idx}.jpg`);
              const mid = (r.sourceIn ?? (s.content.kind === "clip" ? s.content.in ?? 0 : s.content.in ?? 0)) + dur * 0.5;
              const ok = await extractVideoStill(src, mid, out).catch(() => false);
              if (ok) tileBuf = await fitTileBuffer(out, tileW, tileH);
            }
            if (!tileBuf && existsSync(poster)) tileBuf = await fitTileBuffer(poster, tileW, tileH);
          }
        }
      }

      if (!tileBuf) {
        const body =
          s.content.kind === "placeholder"
            ? s.content.description
            : s.content.kind === "generated"
              ? s.content.prompt
              : s.content.kind === "text"
                ? s.content.text
                : s.content.kind === "coded"
                  ? s.content.component
                  : s.label ?? s.id;
        tileBuf = placeholderTileSvg(tileW, tileH, `${s.content.kind.toUpperCase()} · ${s.fidelity}`, body);
      }

      const col = idx % cols;
      const row = Math.floor(idx / cols);
      const left = gap + col * (cellW + gap);
      const top = gap + row * (cellH + gap);

      const accent = FIDELITY_COLOR[s.fidelity] ?? "#71717a";
      const rightMeta = `${dur.toFixed(1)}s · ${s.fidelity}${s.locked ? " · locked" : ""}`;
      const leftTitleRaw = `#${idx + 1}  ${s.id}${s.label ? ` · ${s.label}` : ""}`;
      const maxLeft = Math.max(12, Math.floor((cellW - rightMeta.length * 6.5 - 24) / 7));
      const leftTitle = leftTitleRaw.length > maxLeft ? `${leftTitleRaw.slice(0, maxLeft - 1)}…` : leftTitleRaw;

      const headerSvg = Buffer.from(
        `<svg width="${cellW}" height="${headerH}" xmlns="http://www.w3.org/2000/svg">` +
          `<rect width="${cellW}" height="${headerH}" fill="#27272a"/>` +
          `<rect width="4" height="${headerH}" fill="${accent}"/>` +
          `<text x="10" y="17" fill="#f4f4f5" font-family="sans-serif" font-size="11" font-weight="700">${escapeXml(leftTitle)}</text>` +
          `<text x="${cellW - 8}" y="17" text-anchor="end" fill="#a1a1aa" font-family="monospace" font-size="10">${escapeXml(rightMeta)}</text>` +
          `</svg>`,
      );

      // Show shot intent, spoken line during the shot, or prompt excerpt in the compact footer.
      const spoken = tl.lines.find((l) => l.end > r.start + 0.1 && l.start < r.end - 0.1)?.text;
      const rawNote =
        s.intent
        ?? (spoken ? `"${spoken}"` : undefined)
        ?? (s.content.kind === "generated" ? s.content.prompt : s.content.kind === "placeholder" ? s.content.description : s.content.kind === "coded" ? s.content.component : "");
      const maxFooter = Math.max(18, Math.floor((cellW - 16) / 6.2));
      const footText = rawNote.length > maxFooter ? `${rawNote.slice(0, maxFooter - 1)}…` : rawNote;
      const footerSvg = Buffer.from(
        `<svg width="${cellW}" height="${footerH}" xmlns="http://www.w3.org/2000/svg">` +
          `<rect width="${cellW}" height="${footerH}" fill="#18181b"/>` +
          `<text x="8" y="15" fill="#d4d4d8" font-family="sans-serif" font-size="10">${escapeXml(footText || `${formatTime(r.start)}–${formatTime(r.end)}`)}</text>` +
          `</svg>`,
      );

      composites.push(
        { input: headerSvg, left, top },
        { input: tileBuf, left, top: top + headerH },
        { input: footerSvg, left, top: top + headerH + tileH },
      );

      rows.push(
        `#${idx + 1} ${s.id}${s.label ? ` (${s.label})` : ""} [${s.content.kind}/${s.fidelity}${s.locked ? "/locked" : ""}] ${formatTime(r.start)}–${formatTime(r.end)} (${dur.toFixed(1)}s)${rawNote ? ` — ${rawNote.slice(0, 90)}` : ""}`,
      );
    }

    const outTmp = join(work, "storyboard.jpg");
    await sharp({
      create: { width: canvasW, height: canvasH, channels: 3, background: { r: 15, g: 15, b: 18 } },
    })
      .composite(composites)
      .jpeg({ quality: 88 })
      .toFile(outTmp);

    const dest = reviewPaths(
      projDir,
      project.cut.id,
      fmt.id,
      opts.from !== undefined || opts.to !== undefined ? { from: opts.from ?? 0, to: opts.to ?? tl.duration } : undefined,
    ).storyboard;
    keepFile(outTmp, dest);
    return { sheet: readFileSync(dest), file: dest, rows, count: shown.length, totalShots: ordered.length };
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

export type ComparePairSpec = {
  label?: string;
  beforeAsset?: string;
  afterAsset?: string;
  beforeShot?: string;
  afterShot?: string;
  beforeFile?: string;
  afterFile?: string;
  /** Shared sample position ("start" | "mid" | "end" | seconds). */
  at?: SampleAt;
  beforeAt?: SampleAt;
  afterAt?: SampleAt;
};

export type CompareFramesRequest = {
  cut?: string;
  format?: string;
  /** Shorthand: compare an original video asset against one of its versions (relight/restyle/swap/restore) across timestamps. */
  asset?: string;
  version?: string;
  /** Timestamps in seconds into the version (default 20%, 50%, 80%). */
  times?: number[];
  /** Explicit list of 1–6 BEFORE / AFTER pairs. */
  pairs?: ComparePairSpec[];
  beforeLabel?: string;
  afterLabel?: string;
  /** Save into `made/compare/` and register as a project image asset for `hand_off`. */
  saveAsset?: boolean;
  title?: string;
};

export type CompareFramesResult = {
  sheet: Buffer;
  file: string;
  assetId?: string;
  rows: string[];
};

function offsetFor(duration: number, at: SampleAt): number {
  const dur = Math.max(0, Number.isFinite(duration) ? duration : 0);
  if (typeof at === "number") return Math.max(0, Math.min(Math.max(0, dur - 0.04), at));
  const inset = Math.min(0.15, dur * 0.2);
  if (at === "start") return Math.max(0, Math.min(dur, inset));
  if (at === "end") return Math.max(0, dur - Math.max(0.02, inset));
  return dur * 0.5;
}

async function resolveCompareFrame(
  projectId: string,
  project: Project,
  projDir: string,
  tl: Timeline,
  fmtId: string,
  cut: string | undefined,
  spec: { asset?: string; shot?: string; file?: string; at: SampleAt },
  work: string,
  tag: string,
): Promise<{ file: string; label: string }> {
  if (spec.file) {
    const resolved = isAbsolute(spec.file) ? resolve(spec.file) : resolve(projDir, spec.file);
    const inProj = resolved === projDir || resolved.startsWith(`${projDir}/`) || resolved.startsWith(`${projDir}\\`);
    const inWork = resolved === WORKSPACE || resolved.startsWith(`${WORKSPACE}/`) || resolved.startsWith(`${WORKSPACE}\\`);
    if (!inProj && !inWork) throw new Error(`File "${spec.file}" is outside the project and workspace`);
    if (!existsSync(resolved)) throw new Error(`File "${spec.file}" not found`);
    return { file: resolved, label: spec.file.split(/[/\\]/).pop() ?? spec.file };
  }

  if (spec.shot) {
    const s = project.shots.find((x) => x.id === spec.shot);
    if (!s) throw new Error(`Shot "${spec.shot}" not found`);
    const r = tl.shots.find((x) => x.id === s.id);
    if (!r || !Number.isFinite(r.start) || !Number.isFinite(r.end)) throw new Error(`Shot "${spec.shot}" has unresolved timing`);
    const dur = Math.max(0, r.end - r.start);
    const off = offsetFor(dur, spec.at);
    if (s.content.kind === "coded") {
      const { renderStills } = await import("./render.ts");
      const outDir = join(work, `coded-${tag}`);
      mkdirSync(outDir, { recursive: true });
      const files = await renderStills(projectId, { cut, format: fmtId, times: [r.start + off], scale: 0.5, dir: outDir });
      if (!files[0]) throw new Error(`Could not render shot "${spec.shot}"`);
      return { file: files[0], label: s.label ? `${s.id} · ${s.label}` : s.id };
    }
    const aid =
      s.content.kind === "clip"
        ? s.content.version ?? s.content.asset
        : s.content.kind === "generated"
          ? s.content.take ?? s.content.start ?? s.content.takes?.[0]
          : undefined;
    if (!aid) throw new Error(`Shot "${spec.shot}" has no visual media yet`);
    const a = project.assets.find((x) => x.id === aid);
    if (!a) throw new Error(`Asset "${aid}" not found`);
    const src = assetPath(project, projDir, a);
    if (!existsSync(src)) throw new Error(`Media file missing for "${aid}"`);
    if (a.kind === "image") return { file: src, label: s.label ? `${s.id} · ${s.label}` : s.id };
    const out = join(work, `${tag}.jpg`);
    const baseIn = r.sourceIn ?? (s.content.kind === "clip" ? s.content.in ?? 0 : s.content.kind === "generated" ? s.content.in ?? 0 : 0);
    const ok = await extractVideoStill(src, baseIn + off, out);
    if (!ok) throw new Error(`Could not extract frame for shot "${spec.shot}"`);
    return { file: out, label: s.label ? `${s.id} · ${s.label}` : s.id };
  }

  if (spec.asset) {
    const a = project.assets.find((x) => x.id === spec.asset);
    if (!a) throw new Error(`Asset "${spec.asset}" not found`);
    const src = assetPath(project, projDir, a);
    if (!existsSync(src)) throw new Error(`Media file missing for "${spec.asset}"`);
    if (a.kind === "image") return { file: src, label: a.label ?? a.id };
    const out = join(work, `${tag}.jpg`);
    const t = offsetFor(a.duration ?? 2, spec.at);
    const ok = await extractVideoStill(src, t, out);
    if (!ok) throw new Error(`Could not extract frame from "${spec.asset}" at ${t.toFixed(2)}s`);
    return { file: out, label: a.label ?? a.id };
  }

  throw new Error("Specify asset, shot, or file for each before/after side");
}

/**
 * Renders a stacked side-by-side `BEFORE | AFTER` comparison contact sheet (1–6 pairs) with per-tile black-floor (p05)
 * and midtone (p50) readouts, for Max Pass realism/craft verification, restyle/relight/restore auditing, or `hand_off`.
 */
export async function compareFrames(projectId: string, opts: CompareFramesRequest): Promise<CompareFramesResult> {
  const { project, dir: projDir } = loadProject(projectId, opts.cut);
  const fmt = project.formats.find((f) => f.id === opts.format) ?? project.formats[0]!;
  const tl = resolveTimeline(project, fmt.id, { sceneEvents: await sceneEventsForProject(projectId, project, fmt.id) });

  let pairs: ComparePairSpec[] = opts.pairs ? [...opts.pairs] : [];
  if (!pairs.length && opts.asset && opts.version) {
    const ver = project.assets.find((a) => a.id === opts.version);
    if (!ver) throw new Error(`Version asset "${opts.version}" not found`);
    const span = ver.duration ?? project.assets.find((a) => a.id === opts.asset)?.duration ?? 3;
    const baseFrom = ver.version?.from ?? 0;
    const sampleTimes = opts.times?.length ? opts.times : [span * 0.2, span * 0.5, span * 0.8];
    pairs = sampleTimes.slice(0, 6).map((t) => ({
      label: `t = ${formatTime(baseFrom + t)}`,
      beforeAsset: opts.asset,
      afterAsset: opts.version,
      beforeAt: baseFrom + t,
      afterAt: t,
    }));
  }
  if (!pairs.length) throw new Error("Provide `pairs` (1–6 before/after specs) or `asset` + `version`");
  const shown = pairs.slice(0, 6);

  const vertical = fmt.height > fmt.width;
  const tileW = vertical ? 240 : 440;
  const tileH = vertical ? 426 : 248;
  const headerH = 28;
  const innerGap = 6;
  const rowGap = 14;
  const cellW = tileW * 2 + innerGap;
  const cellH = headerH + tileH;
  const canvasW = rowGap * 2 + cellW;
  const canvasH = rowGap + shown.length * (cellH + rowGap);

  const beforeTag = opts.beforeLabel ?? "BEFORE";
  const afterTag = opts.afterLabel ?? "AFTER";

  const work = join(tmpdir(), `beatsheet-compare-${process.pid}-${Date.now().toString(36)}`);
  mkdirSync(work, { recursive: true });
  try {
    const composites: OverlayOptions[] = [];
    const rows: string[] = [];

    for (const [idx, pair] of shown.entries()) {
      const [b, a] = await Promise.all([
        resolveCompareFrame(
          projectId,
          project,
          projDir,
          tl,
          fmt.id,
          opts.cut,
          { asset: pair.beforeAsset, shot: pair.beforeShot, file: pair.beforeFile, at: pair.beforeAt ?? pair.at ?? "mid" },
          work,
          `p${idx}-before`,
        ),
        resolveCompareFrame(
          projectId,
          project,
          projDir,
          tl,
          fmt.id,
          opts.cut,
          { asset: pair.afterAsset, shot: pair.afterShot, file: pair.afterFile, at: pair.afterAt ?? pair.at ?? "mid" },
          work,
          `p${idx}-after`,
        ),
      ]);

      const [bTone, aTone, bBuf, aBuf] = await Promise.all([
        measureImageTone(b.file),
        measureImageTone(a.file),
        fitTileBuffer(b.file, tileW, tileH),
        fitTileBuffer(a.file, tileW, tileH),
      ]);

      const top = rowGap + idx * (cellH + rowGap);
      const bTitle = `${beforeTag}${pair.label ? ` · ${pair.label}` : ` · ${b.label}`}`;
      const aTitle = `${afterTag}${pair.label ? ` · ${pair.label}` : ` · ${a.label}`}`;
      const bStats = `p05 ${Math.round(bTone.luma.p05)}  p50 ${Math.round(bTone.luma.p50)}  p95 ${Math.round(bTone.luma.p95)}`;
      const aStats = `p05 ${Math.round(aTone.luma.p05)}  p50 ${Math.round(aTone.luma.p50)}  p95 ${Math.round(aTone.luma.p95)}`;

      const headerFor = (title: string, stats: string, accent: string) => {
        const maxTitle = Math.max(14, Math.floor((tileW - stats.length * 6 - 24) / 7));
        const clipped = title.length > maxTitle ? `${title.slice(0, maxTitle - 1)}…` : title;
        return Buffer.from(
          `<svg width="${tileW}" height="${headerH}" xmlns="http://www.w3.org/2000/svg">` +
            `<rect width="${tileW}" height="${headerH}" fill="#27272a"/>` +
            `<rect width="4" height="${headerH}" fill="${accent}"/>` +
            `<text x="10" y="18" fill="#f4f4f5" font-family="sans-serif" font-size="11" font-weight="700">${escapeXml(clipped)}</text>` +
            `<text x="${tileW - 8}" y="18" text-anchor="end" fill="#a1a1aa" font-family="monospace" font-size="10">${escapeXml(stats)}</text>` +
            `</svg>`,
        );
      };

      composites.push(
        { input: headerFor(bTitle, bStats, "#71717a"), left: rowGap, top },
        { input: bBuf, left: rowGap, top: top + headerH },
        { input: headerFor(aTitle, aStats, "#22c55e"), left: rowGap + tileW + innerGap, top },
        { input: aBuf, left: rowGap + tileW + innerGap, top: top + headerH },
      );

      rows.push(
        `${idx + 1}. ${pair.label ?? `${b.label} → ${a.label}`} · ${beforeTag} (p05 ${Math.round(bTone.luma.p05)}, p50 ${Math.round(bTone.luma.p50)}) → ${afterTag} (p05 ${Math.round(aTone.luma.p05)}, p50 ${Math.round(aTone.luma.p50)})`,
      );
    }

    const outTmp = join(work, "compare.jpg");
    await sharp({
      create: { width: canvasW, height: canvasH, channels: 3, background: { r: 15, g: 15, b: 18 } },
    })
      .composite(composites)
      .jpeg({ quality: 88 })
      .toFile(outTmp);

    const slug = safeSlug(opts.title ?? (opts.asset && opts.version ? `${opts.asset}-vs-${opts.version}` : `compare-${Date.now().toString(36)}`));
    const dest = opts.saveAsset
      ? join(projDir, "made", "compare", `${slug}.jpg`)
      : join(projDir, ".cache", "review", `compare-${slug}.jpg`);
    keepFile(outTmp, dest);

    let assetId: string | undefined;
    if (opts.saveAsset) {
      const { addAsset } = await import("./ingest.ts");
      const added = await addAsset(projectId, dest, {
        label: opts.title ?? `Before / After (${slug})`,
        tags: ["compare", "before-after"],
        provenance: { source: "synth", op: "compare-frames", createdAt: new Date().toISOString() },
      });
      assetId = added.id;
    }

    return { sheet: readFileSync(dest), file: dest, assetId, rows };
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}
