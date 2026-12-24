/**
 * Exports and stills, through Remotion. The composition bundle is built once per process and reused. Scenes can use
 * WebGL (three.js), so Chrome renders with a GPU-backed context; finished exports are mastered for social loudness.
 */
import { execFile } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { promisify } from "node:util";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { renderMedia, renderStill, selectComposition } from "@remotion/renderer";
import { EXPORT_KINDS, type ExportKind, type LayoutBox, type Project, type TimelineInsert } from "@beatsheet/schema";
import type { MediaQuality, VideoProps } from "@beatsheet/video";
import { renderBrowser } from "./chrome.ts";
import { startServer } from "./http.ts";
import { BUILT, RESOURCES } from "./paths.ts";
import { sceneEventsForProject } from "./scenes.ts";
import { loadProject } from "./store.ts";
import { wordsInCut } from "./transcribe.ts";

const run = promisify(execFile);
/** WebGL for three.js scenes, in headless Chrome. */
const chromiumOptions = { gl: "angle" as const };

let serveUrl: Promise<string> | undefined;
/**
 * The composition as Remotion serves it: the bundle the desktop app built ahead when there is one, else bundled now from
 * the source (the bundler is loaded only then, so an installed app doesn't need it).
 */
const getBundle = () =>
  (serveUrl ??= BUILT.video ? Promise.resolve(BUILT.video) : import("@remotion/bundler").then(({ bundle }) => bundle({ entryPoint: join(RESOURCES, "packages", "video", "src", "root.tsx") })));

/**
 * Whether Remotion can encode while it draws at this scale. That path refuses a size that isn't whole, and scaling can
 * leave one: 1080×1350 at 0.3 is 404.4 high once Remotion has made it even. Drawing first and encoding after rounds it.
 */
export const encodesWhileDrawing = (width: number, height: number, scale = 1): boolean =>
  [width, height].every((side) => {
    let even = side;
    while (Math.round(even * scale) % 2 !== 0) even--;
    return Number.isInteger(even * scale);
  });

/** The composition for a cut, or for `override`: a stand-in cut made from the project's material (a look's preview, say). */
export async function prepare(
  id: string, cut: string | undefined, format: string | undefined, quality: MediaQuality,
  override?: Project, transparent?: boolean, auditLayout?: boolean, insert?: Pick<VideoProps, "insertShot" | "sceneEvents">,
) {
  const loaded = loadProject(id, cut);
  const project = override ?? loaded.project;
  const dir = loaded.dir;
  const fmt = project.formats.find((f) => f.id === format) ?? project.formats[0]!;
  const [url, origin, browserExecutable, sceneEvents] = await Promise.all([getBundle(), startServer(), renderBrowser(), insert?.sceneEvents ?? sceneEventsForProject(id, project, fmt.id)]);
  // How every Remotion call here opens Chrome: with WebGL, and in an installed app the one copy beatsheet keeps.
  const chrome = { chromiumOptions, browserExecutable };
  const inputProps: VideoProps = {
    project,
    format: fmt.id,
    mediaBase: `${origin}/media/${id}`,
    quality,
    words: wordsInCut(id, project),
    ...(Object.keys(sceneEvents).length ? { sceneEvents } : {}),
    ...(insert?.insertShot !== undefined ? { insertShot: insert.insertShot } : {}),
    ...(transparent ? { transparent } : {}),
    ...(auditLayout ? { auditLayout } : {}),
  };
  const composition = await selectComposition({ serveUrl: url, id: "beatsheet", inputProps, ...chrome });
  return { project, dir, fmt, url, inputProps, composition, chrome };
}

export async function renderProject(
  id: string,
  opts: {
    cut?: string;
    format?: string;
    quality?: MediaQuality;
    onProgress?: (p: number) => void;
    out?: string;
    scale?: number;
    master?: boolean;
    saveAs?: string;
    /** What kind of file (see EXPORT_KINDS); default an H.264 MP4. */
    kind?: ExportKind;
    /** Only this stretch of the cut, in seconds. */
    range?: { from: number; to: number };
    /** Actual cut, format and frame-rounded range for a review of this MP4. */
    onMovie?: (movie: { cut: string; format: string; title: string; offset: number; duration: number }) => void;
    /** Optional stand-in project override (e.g. a synthetic 1-shot kit:ClayHead mask render). */
    project?: Project;
    /** Draw only this shot, silently, using the same resolved scene events for the entire timeline export. */
    insertShot?: string;
    sceneEvents?: VideoProps["sceneEvents"];
  } = {},
): Promise<string> {
  const quality = opts.quality ?? "original";
  const kind = opts.kind ?? "mp4";
  const { project, dir, fmt, url, inputProps, composition, chrome } = await prepare(id, opts.cut, opts.format, quality, opts.project, kind === "alpha", false, opts);
  const mastering = opts.master !== false && opts.insertShot === undefined;
  mkdirSync(join(dir, "out"), { recursive: true });
  // Each cut renders to its own file; the first cut keeps the plain name.
  const cutPart = project.cut.id === "main" ? "" : `-${project.cut.id}`;
  const rangePart = opts.range ? `-${Math.round(opts.range.from)}s-${Math.round(opts.range.to)}s` : "";
  const out = opts.out ?? join(dir, "out", `${project.id}${cutPart}-${fmt.id}${rangePart}${quality === "proxy" ? "-draft" : ""}${kind === "alpha" ? "-alpha" : kind === "hevc" ? "-hevc" : ""}.${EXPORT_KINDS[kind].ext}`);
  const frameRange = opts.range ? ([Math.max(0, Math.round(opts.range.from * fmt.fps)), Math.max(0, Math.min(composition.durationInFrames, Math.round(opts.range.to * fmt.fps)) - 1)] as [number, number]) : undefined;
  const codec = { mp4: "h264", hevc: "h265", prores: "prores", alpha: "prores", webm: "vp9", gif: "gif", wav: "wav", mp3: "mp3" } as const;
  await renderMedia({
    composition,
    serveUrl: url,
    codec: codec[kind],
    ...(kind === "mp4" || kind === "hevc" ? { crf: quality === "original" ? (kind === "hevc" ? 20 : 16) : undefined } : {}),
    ...(kind === "prores" ? { proResProfile: "hq" as const } : {}),
    ...(kind === "alpha" ? { proResProfile: "4444" as const, imageFormat: "png" as const, pixelFormat: "yuva444p10le" as const } : {}),
    // A GIF at most 480 wide and every other frame: small enough to send.
    ...(kind === "gif" ? { everyNthFrame: 2, scale: Math.min(1, 480 / fmt.width) } : { scale: opts.scale }),
    disallowParallelEncoding: !encodesWhileDrawing(fmt.width, fmt.height, opts.scale),
    frameRange,
    outputLocation: out,
    inputProps,
    ...(opts.insertShot !== undefined ? { muted: true } : {}),
    ...chrome,
    onProgress: ({ progress }) => opts.onProgress?.(progress * (mastering ? 0.95 : 1)),
  });
  if (mastering && EXPORT_KINDS[kind].audio) await master(out, kind);
  // Rendered and mastered in the project first, so the place the person chose only ever gets the finished file.
  if (opts.saveAs) {
    try {
      renameSync(out, opts.saveAs);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "EXDEV") throw err;
      copyFileSync(out, opts.saveAs);
      rmSync(out, { force: true });
    }
  }
  if (kind === "mp4") opts.onMovie?.({
    cut: project.cut.id, format: fmt.id,
    title: project.cut.id === "main" ? project.title : `${project.title} · ${project.cut.name}`,
    offset: (frameRange?.[0] ?? 0) / fmt.fps,
    duration: (frameRange ? frameRange[1] - frameRange[0] + 1 : composition.durationInFrames) / fmt.fps,
  });
  return opts.saveAs ?? out;
}

/** How far mastering may push peaks into the limiter. Past this a sparse, quiet mix stays under the target instead of being squashed. */
const MAX_LIMITING_DB = 8;
const CEILING_DB = -1.5;

/** One gain for the whole file and a limiter for what pokes over, so the mix keeps the balance it was given. */
const masterFilter = (gain: number) =>
  `aresample=192000,volume=${gain.toFixed(2)}dB,alimiter=limit=${(10 ** (CEILING_DB / 20)).toFixed(4)}:attack=5:release=120:level=false,aresample=48000`;

async function loudness(file: string, filter?: string): Promise<{ lufs: number; peak: number }> {
  const { stderr } = await run("ffmpeg", ["-hide_banner", "-nostats", "-i", file, "-vn", "-af", `${filter ? `${filter},` : ""}ebur128=peak=true`, "-f", "null", "-"], { maxBuffer: 1 << 24 }).catch(
    (err: { stderr?: string }) => ({ stderr: err.stderr ?? "" }),
  );
  const summary = stderr.slice(stderr.lastIndexOf("Summary"));
  return { lufs: Number(/I:\s*(-?[\d.]+)/.exec(summary)?.[1]), peak: Number(/Peak:\s*(-?[\d.]+)/.exec(summary)?.[1]) };
}

/**
 * Loudness for social: -14 LUFS with peaks held under -1 dBTP, the picture copied untouched. A video without sound is
 * left as it is. It's one steady gain: ffmpeg's loudnorm rides the level whenever peaks are in the way, which flattens a
 * track that builds.
 */
export async function master(file: string, kind: ExportKind = "mp4"): Promise<{ lufs: number; peak: number } | undefined> {
  const before = await loudness(file);
  if (!Number.isFinite(before.lufs) || before.lufs < -69) return undefined; // silent
  const most = Number.isFinite(before.peak) ? CEILING_DB - before.peak + MAX_LIMITING_DB : Infinity;
  let gain = Math.min(-14 - before.lufs, most);
  // The limiter takes a little loudness back; make it up once.
  const trial = await loudness(file, masterFilter(gain));
  if (Number.isFinite(trial.lufs)) gain = Math.min(gain + Math.max(0, -14 - trial.lufs), most);
  const tmp = file.replace(/(\.\w+)$/, ".mastering$1");
  // The picture as it was; the sound in what suits the container.
  const audio = { mp4: ["-c:a", "aac", "-b:a", "256k", "-movflags", "+faststart"], hevc: ["-c:a", "aac", "-b:a", "256k", "-movflags", "+faststart"], prores: ["-c:a", "pcm_s24le"], alpha: ["-c:a", "pcm_s24le"], webm: ["-c:a", "libopus", "-b:a", "192k"], gif: [], wav: ["-c:a", "pcm_s24le"], mp3: ["-c:a", "libmp3lame", "-b:a", "320k"] }[kind];
  await run("ffmpeg", ["-y", "-v", "error", "-i", file, ...(EXPORT_KINDS[kind].video ? ["-c:v", "copy"] : ["-vn"]), "-af", masterFilter(gain), ...audio, tmp], { maxBuffer: 1 << 24 });
  renameSync(tmp, file);
  return loudness(file);
}

/** Several stills of a cut (or of `project`, a stand-in cut) in one go, as JPEG files in `dir`, in order. */
export async function renderStills(
  id: string,
  opts: { cut?: string; format?: string; times: number[]; scale?: number; dir: string; project?: Project; onLayout?: (index: number, boxes: LayoutBox[]) => void },
): Promise<string[]> {
  const { url, inputProps, composition, chrome } = await prepare(id, opts.cut, opts.format, "proxy", opts.project, false, !!opts.onLayout);
  const files: string[] = [];
  for (const [i, t] of opts.times.entries()) {
    const frame = Math.min(composition.durationInFrames - 1, Math.max(0, Math.round(t * composition.fps)));
    const file = join(opts.dir, `still-${String(i).padStart(3, "0")}.jpg`);
    let latestBoxes: LayoutBox[] | undefined;
    await renderStill({
      composition,
      serveUrl: url,
      frame,
      output: file,
      inputProps,
      imageFormat: "jpeg",
      jpegQuality: 80,
      scale: opts.scale ?? 0.35,
      ...chrome,
      ...(opts.onLayout
        ? {
            onBrowserLog: (log) => {
              if (!log.text.startsWith("BS_LAYOUT:")) return;
              try {
                const parsed = JSON.parse(log.text.slice("BS_LAYOUT:".length)) as { boxes?: LayoutBox[] };
                if (Array.isArray(parsed.boxes)) latestBoxes = parsed.boxes;
              } catch {
                // Ignore malformed console lines.
              }
            },
          }
        : {}),
    });
    if (opts.onLayout && latestBoxes) opts.onLayout(i, latestBoxes);
    files.push(file);
  }
  return files;
}

/** A JPEG of the cut (or stand-in `project`, e.g. a shot's blockout) at time t, for the agent to look at its own work. */
export async function renderFrame(id: string, opts: { cut?: string; format?: string; t: number; scale?: number; project?: Project }): Promise<Buffer> {
  const { url, inputProps, composition, chrome } = await prepare(id, opts.cut, opts.format, "proxy", opts.project);
  const frame = Math.min(composition.durationInFrames - 1, Math.max(0, Math.round(opts.t * composition.fps)));
  const dir = join(tmpdir(), "beatsheet-stills");
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `${id}-${frame}-${Date.now()}.jpg`);
  await renderStill({ composition, serveUrl: url, frame, output: file, inputProps, imageFormat: "jpeg", jpegQuality: 80, scale: opts.scale ?? 0.4, ...chrome });
  const buf = readFileSync(file);
  rmSync(file, { force: true });
  return buf;
}

/** A full-size picture of the cut at time t (a thumbnail, a poster), from the original footage, as a PNG in out/. */
export async function renderPoster(id: string, opts: { cut?: string; format?: string; t: number; saveAs?: string }): Promise<string> {
  const { project, dir, fmt, url, inputProps, composition, chrome } = await prepare(id, opts.cut, opts.format, "original");
  const frame = Math.min(composition.durationInFrames - 1, Math.max(0, Math.round(opts.t * composition.fps)));
  mkdirSync(join(dir, "out"), { recursive: true });
  const cutPart = project.cut.id === "main" ? "" : `-${project.cut.id}`;
  const out = opts.saveAs ?? join(dir, "out", `${project.id}${cutPart}-${fmt.id}-${(frame / composition.fps).toFixed(2).replace(".", "s")}.png`);
  await renderStill({ composition, serveUrl: url, frame, output: out, inputProps, imageFormat: "png", ...chrome });
  return out;
}

/**
 * The cut as a timeline file another editor opens, pointing at the original footage: OpenTimelineIO (.otio, for
 * DaVinci Resolve) or Final Cut Pro 7 XML (.xml, for Premiere Pro). Written to out/; returns its path.
 */
export async function timelineFile(
  id: string,
  opts: { cut?: string; format?: string; kind: "otio" | "xml"; bake?: boolean; onProgress?: (fraction: number) => void },
): Promise<string> {
  const { project, dir } = loadProject(id, opts.cut);
  const { exportLanes, resolveTimeline, timelineInserts, timelinePreflight, toOtio, toXmeml } = await import("@beatsheet/schema");
  const { originalPath, mediaPath } = await import("./paths.ts");
  const fmt = project.formats.find((f) => f.id === opts.format) ?? project.formats[0]!;
  const sceneEvents = opts.bake ? await sceneEventsForProject(id, project, fmt.id) : undefined;
  const tl = resolveTimeline(project, fmt.id, { sceneEvents });
  const assets = new Map(project.assets.map((a) => [a.id, a]));
  const fileOf = (assetId: string) => {
    const a = assets.get(assetId);
    if (!a || (a.kind !== "video" && a.kind !== "image" && a.kind !== "music" && a.kind !== "audio" && a.kind !== "voice")) return undefined;
    return { path: originalPath(project, dir, a), duration: a.duration, fps: a.fps, width: a.width, height: a.height, audio: a.kind !== "image" };
  };
  const lineFile = (path: string) => ({ path: mediaPath(project, dir, path), audio: true });
  const name = project.cut.id === "main" ? project.title : `${project.title} - ${project.cut.name}`;
  const write = (out: string, inserts?: ReadonlyMap<string, TimelineInsert>) => {
    const lanes = exportLanes(project, tl, fileOf, lineFile, inserts);
    const duration = inserts?.size ? Math.ceil(tl.duration * fmt.fps) / fmt.fps : tl.duration;
    const text = opts.kind === "otio" ? toOtio(name, lanes, duration, fmt.fps) : toXmeml(name, lanes, duration, fmt);
    writeFileSync(out, text);
    opts.onProgress?.(1);
    return out;
  };
  const root = join(dir, "out");
  if (!opts.bake) {
    mkdirSync(root, { recursive: true });
    const cutPart = project.cut.id === "main" ? "" : `-${project.cut.id}`;
    return write(join(root, `${project.id}${cutPart}-${fmt.id}.${opts.kind}`));
  }
  const problem = tl.diagnostics[0];
  if (problem) throw new Error(`Fix timing in ${fmt.label} before rendering inserts. ${problem.where} — ${problem.message}`);
  if (!Number.isFinite(tl.duration) || tl.duration <= 0 || timelinePreflight(project, tl).invalid) {
    throw new Error(`Check the cut length and shot durations in ${fmt.label} before rendering inserts.`);
  }
  const plan = timelineInserts(project, tl, opts.kind);
  const total = plan.reduce((sum, s) => sum + (s.end - s.start), 0);
  const inserts = new Map<string, TimelineInsert>();
  // Never include a project, cut or shot id in a path we own and may have to clean up.
  mkdirSync(root, { recursive: true });
  const folder = mkdtempSync(join(root, "timeline-"));
  try {
    let done = 0;
    opts.onProgress?.(0);
    for (const [i, { id: insertShot, start, end }] of plan.entries()) {
      const duration = end - start;
      const path = await renderProject(id, {
        project, format: fmt.id, cut: project.cut.id, insertShot, sceneEvents,
        kind: "alpha", master: false, out: join(folder, `${String(i + 1).padStart(4, "0")}.mov`),
        range: { from: start, to: end },
        onProgress: (p) => opts.onProgress?.(0.99 * (done + p * duration) / total),
      });
      inserts.set(insertShot, { path, start, end, duration, fps: fmt.fps, width: fmt.width, height: fmt.height, audio: false });
      done += duration;
    }
    return write(join(folder, opts.kind === "xml" ? "timeline.xml" : "timeline.otio"), inserts);
  } catch (err) {
    rmSync(folder, { recursive: true, force: true });
    throw err;
  }
}
