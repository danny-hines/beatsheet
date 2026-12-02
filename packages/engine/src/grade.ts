/**
 * Quantitative color-grade matching across clips, AI-generated takes, and coded/3D scenes.
 *
 * Extracts target and reference frames (respecting `look.grade` and any existing grade on the reference shot,
 * while stripping the target shot's own `content.grade` so repeated runs are idempotent), measures full 256-bin
 * tonal distributions (black floor p05, shadows p10, midtones p50, highlights p95, warmth, tint, chroma), solves
 * for a beatsheet `Grade` (lift/gamma/gain + exposure/contrast/saturation), renders a 3-panel
 * `BEFORE | MATCHED | REFERENCE` comparison sheet under `.cache/grade/`, and optionally writes the grade onto
 * the target shot.
 */
import { execFile } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import sharp from "sharp";
import {
  applyGradeToPixels,
  formatTonalTable,
  matchGradeFromTones,
  resolveTimeline,
  tonalProfileOf,
  type Asset,
  type Grade,
  type Project,
  type ResolvedShot,
  type Shot,
  type TonalProfile,
} from "@beatsheet/schema";
import { assetPath } from "./paths.ts";
import { replaceFile } from "./platform.ts";
import { renderStills } from "./render.ts";
import { loadProject, updateProject } from "./store.ts";

const run = promisify(execFile);
const safeSlug = (s: string) => s.replace(/[^a-z0-9_-]+/gi, "-") || "grade";
const escapeXml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

export type SampleAt = "start" | "mid" | "end" | number;

export type MatchGradeRequest = {
  cut?: string;
  format?: string;
  /** Target shot id to compute (and optionally apply) a grade for. Supports clip, generated, and coded shots. */
  targetShot?: string;
  /** Direct target asset id (used instead of targetShot when matching a standalone asset). */
  targetAsset?: string;
  /** Reference shot id whose on-screen tonal curve we want to match. */
  referenceShot?: string;
  /** Direct reference asset id whose tonal curve we want to match. */
  referenceAsset?: string;
  /** Sample position inside target ("start" | "mid" | "end" | seconds). Auto-defaults to boundary when adjacent to referenceShot, else "mid". */
  targetAt?: SampleAt;
  /** Sample position inside reference ("start" | "mid" | "end" | seconds). Auto-defaults to boundary when adjacent to targetShot, else "mid". */
  referenceAt?: SampleAt;
  /** Blend strength 0..1 (default 0.85 so matches integrate naturally without over-processing). */
  strength?: number;
  /** Match RGB color cast across shadows/midtones/highlights (default true). */
  matchColor?: boolean;
  /** Match chroma/saturation level (default true). */
  matchSaturation?: boolean;
  /** Write the computed grade onto targetShot.content.grade (default true when targetShot is given). */
  apply?: boolean;
};

export type MatchGradeResult = {
  grade: Grade;
  applied: boolean;
  target: string;
  reference: string;
  before: TonalProfile;
  after: TonalProfile;
  referenceTone: TonalProfile;
  /** Human-readable numeric tonal comparison table (`BEFORE -> MATCHED vs REFERENCE`). */
  table: string;
  /** 3-panel `BEFORE | MATCHED | REFERENCE` JPEG buffer. */
  sheet: Buffer;
  /** Saved path under `projects/<id>/.cache/grade/`. */
  sheetFile: string;
  /** Studio media URL `/media/<id>/grade/<filename>`. */
  sheetUrl: string;
};

/** Measures full 256-bin tonal percentiles (p05 black floor, p10 shadows, p50 midtones, p95 highlights, warmth, chroma) of an image file. */
export async function measureImageTone(file: string): Promise<TonalProfile> {
  const buf = await sharp(file)
    .rotate()
    .resize(256, 256, { fit: "inside", withoutEnlargement: true })
    .removeAlpha()
    .raw()
    .toBuffer();
  return tonalProfileOf(buf);
}

function resolveOffset(duration: number, at: SampleAt): number {
  const dur = Math.max(0, Number.isFinite(duration) ? duration : 0);
  if (typeof at === "number") return Math.max(0, Math.min(Math.max(0, dur - 0.04), at));
  const inset = Math.min(0.15, dur * 0.2);
  if (at === "start") return Math.max(0, Math.min(dur, inset));
  if (at === "end") return Math.max(0, dur - Math.max(0.02, inset));
  return dur * 0.5;
}

async function extractVideoFrame(videoFile: string, atSeconds: number, outFile: string): Promise<void> {
  const tryAt = async (t: number) => {
    const seek = Math.max(0, t).toFixed(3);
    await run("ffmpeg", ["-v", "error", "-y", "-ss", seek, "-i", videoFile, "-frames:v", "1", "-q:v", "2", outFile], {
      maxBuffer: 1 << 24,
    });
    return existsSync(outFile);
  };
  if (await tryAt(atSeconds)) return;
  if (atSeconds > 0.3 && (await tryAt(atSeconds - 0.3))) return;
  if (await tryAt(0)) return;
  throw new Error(`Could not extract a frame from "${videoFile}" at ${atSeconds.toFixed(2)}s`);
}

function resolveShotAssetAndTime(
  project: Project,
  shot: Shot,
  resolved: ResolvedShot | undefined,
  at: SampleAt,
): { asset: Asset; sourceTime: number } {
  const dur = resolved && Number.isFinite(resolved.end - resolved.start) ? Math.max(0, resolved.end - resolved.start) : shot.duration ?? 3;
  const offset = resolveOffset(dur, at);

  const c = shot.content;
  if (c.kind === "clip") {
    const baseAsset = project.assets.find((a) => a.id === c.asset);
    if (!baseAsset) throw new Error(`Clip shot "${shot.id}" references missing asset "${c.asset}"`);
    const baseIn = resolved?.sourceIn ?? c.in ?? 0;
    const speed = c.speed ?? 1;
    const srcTime = c.freeze ? baseIn : baseIn + offset * speed;
    if (c.version) {
      const ver = project.assets.find((a) => a.id === c.version);
      if (ver) {
        const verStart = ver.version?.from ?? 0;
        return { asset: ver, sourceTime: Math.max(0, srcTime - verStart) };
      }
    }
    return { asset: baseAsset, sourceTime: Math.max(0, srcTime) };
  }

  if (c.kind === "generated") {
    const aid = c.take ?? c.start ?? c.takes?.[0];
    if (!aid) throw new Error(`Generated shot "${shot.id}" has no take or board yet`);
    const asset = project.assets.find((a) => a.id === aid);
    if (!asset) throw new Error(`Generated shot "${shot.id}" references missing asset "${aid}"`);
    const baseIn = resolved?.sourceIn ?? c.in ?? 0;
    return { asset, sourceTime: Math.max(0, baseIn + offset) };
  }

  throw new Error(`Shot "${shot.id}" (${shot.content.kind}) does not use an asset`);
}

async function extractSourceFrame(
  projectId: string,
  project: Project,
  dir: string,
  opts: {
    cut?: string;
    format?: string;
    shot?: Shot;
    resolved?: ResolvedShot;
    assetId?: string;
    at: SampleAt;
    isTarget: boolean;
    workDir: string;
    tag: string;
  },
): Promise<{
  file: string;
  /** Grades to apply on top of the extracted raw image to match on-screen appearance (before targetShot.content.grade when isTarget=true). */
  preGrades: Grade[];
  label: string;
}> {
  const outFile = join(opts.workDir, `${opts.tag}.jpg`);

  if (opts.shot) {
    const shot = opts.shot;
    if (shot.content.kind === "coded") {
      if (!opts.resolved || !Number.isFinite(opts.resolved.start) || !Number.isFinite(opts.resolved.end)) {
        throw new Error(`Coded shot "${shot.id}" isn't resolved in this format`);
      }
      const dur = Math.max(0, opts.resolved.end - opts.resolved.start);
      const t = opts.resolved.start + resolveOffset(dur, opts.at);
      // For the target coded shot, strip its own content.grade before rendering so re-running match_grade is idempotent.
      let override: Project | undefined;
      if (opts.isTarget && shot.content.grade) {
        override = structuredClone(project);
        const s = override.shots.find((x) => x.id === shot.id);
        if (s && s.content.kind === "coded") delete s.content.grade;
      }
      const stillDir = join(opts.workDir, `still-${opts.tag}`);
      mkdirSync(stillDir, { recursive: true });
      const files = await renderStills(projectId, {
        cut: opts.cut,
        format: opts.format,
        times: [t],
        scale: 0.5,
        dir: stillDir,
        project: override,
      });
      const rendered = files[0];
      if (!rendered) throw new Error(`Failed to render frame for coded shot "${shot.id}"`);
      return {
        file: rendered,
        // Coded shots render their own grade in Remotion (kept for reference, stripped for target) and never inherit look.grade.
        preGrades: [],
        label: shot.label ? `${shot.id} (${shot.label})` : shot.id,
      };
    }

    if (shot.content.kind !== "clip" && shot.content.kind !== "generated") {
      throw new Error(`Cannot grade-match shot "${shot.id}" of kind "${shot.content.kind}" (only clip, generated, and coded shots are supported)`);
    }

    const { asset, sourceTime } = resolveShotAssetAndTime(project, shot, opts.resolved, opts.at);
    const file = assetPath(project, dir, asset);
    if (!existsSync(file)) throw new Error(`Media file for asset "${asset.id}" not found at "${file}"`);

    let frameFile = file;
    if (asset.kind === "video") {
      await extractVideoFrame(file, sourceTime, outFile);
      frameFile = outFile;
    } else if (asset.kind !== "image") {
      throw new Error(`Asset "${asset.id}" (${asset.kind}) is not visual media`);
    }

    const preGrades: Grade[] = [];
    if (project.look?.grade) preGrades.push(project.look.grade);
    if (!opts.isTarget && shot.content.grade) preGrades.push(shot.content.grade);
    return {
      file: frameFile,
      preGrades,
      label: shot.label ? `${shot.id} (${shot.label})` : shot.id,
    };
  }

  if (opts.assetId) {
    const asset = project.assets.find((a) => a.id === opts.assetId);
    if (!asset) throw new Error(`Asset "${opts.assetId}" not found`);
    const file = assetPath(project, dir, asset);
    if (!existsSync(file)) throw new Error(`Media file for asset "${asset.id}" not found at "${file}"`);
    let frameFile = file;
    if (asset.kind === "video") {
      const t = resolveOffset(asset.duration ?? 2, opts.at);
      await extractVideoFrame(file, t, outFile);
      frameFile = outFile;
    } else if (asset.kind !== "image") {
      throw new Error(`Asset "${asset.id}" (${asset.kind}) is not visual media`);
    }
    return { file: frameFile, preGrades: [], label: asset.id };
  }

  throw new Error(opts.isTarget ? "Specify targetShot or targetAsset" : "Specify referenceShot or referenceAsset");
}

async function loadGradedRgb(
  file: string,
  grades: Grade[],
  fit: { width: number; height: number; contain?: boolean },
): Promise<{ data: Uint8Array; width: number; height: number }> {
  let pipe = sharp(file).rotate();
  if (fit.contain) {
    pipe = pipe.resize(fit.width, fit.height, { fit: "contain", background: { r: 17, g: 17, b: 17 } });
  } else {
    pipe = pipe.resize(fit.width, fit.height, { fit: "inside", withoutEnlargement: true });
  }
  const { data, info } = await pipe.removeAlpha().raw().toBuffer({ resolveWithObject: true });
  let rgb: Uint8Array = new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  for (const g of grades) {
    rgb = applyGradeToPixels(rgb, g);
  }
  return { data: rgb, width: info.width, height: info.height };
}

function panelHeaderSvg(width: number, height: number, title: string, stats: string, accent: string): Buffer {
  const maxTitle = Math.max(18, Math.floor((width - 20) / 7.5));
  const safeTitle = title.length > maxTitle ? `${title.slice(0, maxTitle - 1)}…` : title;
  return Buffer.from(
    `<svg width="${width}" height="${height}" xmlns="http://www.w3.org/2000/svg">` +
      `<rect width="${width}" height="${height}" fill="#18181b"/>` +
      `<rect width="4" height="${height}" fill="${accent}"/>` +
      `<text x="12" y="16" fill="#f4f4f5" font-family="sans-serif" font-size="12" font-weight="700">${escapeXml(safeTitle)}</text>` +
      `<text x="12" y="31" fill="#a1a1aa" font-family="monospace" font-size="10">${escapeXml(stats)}</text>` +
      `</svg>`,
  );
}

const briefStats = (p: TonalProfile) =>
  `p05 ${Math.round(p.luma.p05)}  p10 ${Math.round(p.luma.p10)}  p50 ${Math.round(p.luma.p50)}  p95 ${Math.round(p.luma.p95)}  chr ${Math.round(p.chroma)}`;

/**
 * Quantitatively matches a target shot (clip, generated, or coded) or asset to a reference shot or asset,
 * returning the computed `Grade`, before/after/reference tonal profiles, numeric comparison table, and a
 * 3-panel `BEFORE | MATCHED | REFERENCE` comparison JPEG saved under `projects/<id>/.cache/grade/`.
 */
export async function matchGrade(projectId: string, opts: MatchGradeRequest): Promise<MatchGradeResult> {
  const { project, dir: projDir } = loadProject(projectId, opts.cut);
  const fmt = project.formats.find((f) => f.id === opts.format) ?? project.formats[0]!;
  const tl = resolveTimeline(project, fmt.id);

  const targetShot = opts.targetShot ? project.shots.find((s) => s.id === opts.targetShot) : undefined;
  if (opts.targetShot && !targetShot) throw new Error(`Target shot "${opts.targetShot}" not found`);
  const refShot = opts.referenceShot ? project.shots.find((s) => s.id === opts.referenceShot) : undefined;
  if (opts.referenceShot && !refShot) throw new Error(`Reference shot "${opts.referenceShot}" not found`);
  if (!targetShot && !opts.targetAsset) throw new Error("Provide targetShot or targetAsset");
  if (!refShot && !opts.referenceAsset) throw new Error("Provide referenceShot or referenceAsset");

  const resolvedTarget = targetShot ? tl.shots.find((r) => r.id === targetShot.id) : undefined;
  const resolvedRef = refShot ? tl.shots.find((r) => r.id === refShot.id) : undefined;

  // When two shots sit right next to each other on the timeline, sample the exact cut boundary by default.
  let defaultTargetAt: SampleAt = "mid";
  let defaultRefAt: SampleAt = "mid";
  if (resolvedTarget && resolvedRef && Number.isFinite(resolvedTarget.start) && Number.isFinite(resolvedRef.start)) {
    if (Math.abs(resolvedTarget.start - resolvedRef.end) <= 0.5) {
      defaultRefAt = "end";
      defaultTargetAt = "start";
    } else if (Math.abs(resolvedRef.start - resolvedTarget.end) <= 0.5) {
      defaultTargetAt = "end";
      defaultRefAt = "start";
    }
  }
  const targetAt = opts.targetAt ?? defaultTargetAt;
  const refAt = opts.referenceAt ?? defaultRefAt;

  const workDir = join(tmpdir(), `beatsheet-grade-${process.pid}-${Date.now().toString(36)}`);
  mkdirSync(workDir, { recursive: true });
  try {
    const [targetSrc, refSrc] = await Promise.all([
      extractSourceFrame(projectId, project, projDir, {
        cut: opts.cut,
        format: fmt.id,
        shot: targetShot,
        resolved: resolvedTarget,
        assetId: opts.targetAsset,
        at: targetAt,
        isTarget: true,
        workDir,
        tag: "target",
      }),
      extractSourceFrame(projectId, project, projDir, {
        cut: opts.cut,
        format: fmt.id,
        shot: refShot,
        resolved: resolvedRef,
        assetId: opts.referenceAsset,
        at: refAt,
        isTarget: false,
        workDir,
        tag: "ref",
      }),
    ]);

    // Measure full 256-bin tonal distributions at analysis resolution (256px max side).
    const [beforeSample, refSample] = await Promise.all([
      loadGradedRgb(targetSrc.file, targetSrc.preGrades, { width: 256, height: 256 }),
      loadGradedRgb(refSrc.file, refSrc.preGrades, { width: 256, height: 256 }),
    ]);
    const before = tonalProfileOf(beforeSample.data);
    const referenceTone = tonalProfileOf(refSample.data);

    const grade = matchGradeFromTones(before, referenceTone, {
      strength: opts.strength ?? 0.85,
      matchColor: opts.matchColor ?? true,
      matchSaturation: opts.matchSaturation ?? true,
    });

    const afterSample = applyGradeToPixels(beforeSample.data, grade);
    const after = tonalProfileOf(afterSample);
    const table = formatTonalTable(before, after, referenceTone);

    // Render 3-panel BEFORE | MATCHED | REFERENCE comparison sheet.
    const vertical = fmt.height > fmt.width;
    const panelW = vertical ? 240 : 420;
    const panelH = vertical ? 426 : 236;
    const headerH = 38;
    const gap = 10;
    const canvasW = gap * 4 + panelW * 3;
    const canvasH = gap * 2 + headerH + panelH;

    const [beforePanel, refPanel] = await Promise.all([
      loadGradedRgb(targetSrc.file, targetSrc.preGrades, { width: panelW, height: panelH, contain: true }),
      loadGradedRgb(refSrc.file, refSrc.preGrades, { width: panelW, height: panelH, contain: true }),
    ]);
    const afterPanelRgb = applyGradeToPixels(beforePanel.data, grade);

    const [beforePng, afterPng, refPng] = await Promise.all([
      sharp(Buffer.from(beforePanel.data), { raw: { width: beforePanel.width, height: beforePanel.height, channels: 3 } }).png().toBuffer(),
      sharp(Buffer.from(afterPanelRgb), { raw: { width: beforePanel.width, height: beforePanel.height, channels: 3 } }).png().toBuffer(),
      sharp(Buffer.from(refPanel.data), { raw: { width: refPanel.width, height: refPanel.height, channels: 3 } }).png().toBuffer(),
    ]);

    const cacheGradeDir = join(projDir, ".cache", "grade");
    mkdirSync(cacheGradeDir, { recursive: true });
    const fileName = `${safeSlug(opts.targetShot ?? opts.targetAsset ?? "target")}-to-${safeSlug(opts.referenceShot ?? opts.referenceAsset ?? "ref")}.jpg`;
    const sheetFile = join(cacheGradeDir, fileName);
    const tmpSheet = join(workDir, "sheet.jpg");

    await sharp({
      create: { width: canvasW, height: canvasH, channels: 3, background: { r: 15, g: 15, b: 18 } },
    })
      .composite([
        { input: panelHeaderSvg(panelW, headerH, `BEFORE · ${targetSrc.label}`, briefStats(before), "#71717a"), left: gap, top: gap },
        { input: beforePng, left: gap, top: gap + headerH },
        { input: panelHeaderSvg(panelW, headerH, `MATCHED · ${targetSrc.label}`, briefStats(after), "#22c55e"), left: gap * 2 + panelW, top: gap },
        { input: afterPng, left: gap * 2 + panelW, top: gap + headerH },
        { input: panelHeaderSvg(panelW, headerH, `REFERENCE · ${refSrc.label}`, briefStats(referenceTone), "#38bdf8"), left: gap * 3 + panelW * 2, top: gap },
        { input: refPng, left: gap * 3 + panelW * 2, top: gap + headerH },
      ])
      .jpeg({ quality: 88 })
      .toFile(tmpSheet);
    replaceFile(tmpSheet, sheetFile);
    const sheet = readFileSync(sheetFile);

    let applied = false;
    if (targetShot && opts.apply !== false) {
      updateProject(
        projectId,
        (draft) => {
          const s = draft.shots.find((x) => x.id === targetShot.id);
          if (!s) return;
          if (s.content.kind === "clip" || s.content.kind === "generated" || s.content.kind === "coded") {
            s.content.grade = grade;
          }
        },
        opts.cut,
      );
      applied = true;
    }

    return {
      grade,
      applied,
      target: targetSrc.label,
      reference: refSrc.label,
      before,
      after,
      referenceTone,
      table,
      sheet,
      sheetFile,
      sheetUrl: `/media/${projectId}/grade/${fileName}`,
    };
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
}
