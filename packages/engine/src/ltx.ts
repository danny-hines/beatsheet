/**
 * LTX 2.5 on fal edits a stretch of existing picture. Shot Edit transfers changes from edited
 * frames. Reframe paints around the picture to fit a delivery format. Neither changes the cut.
 * See https://fal.ai/ltx-vfx and https://fal.ai/models/lightricks/ltx-2.5/shot-edit/api
 */
import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { promisify } from "node:util";
import sharp from "sharp";
import { z } from "zod";
import { soundFile } from "./clean.ts";
import { falOutput, falResult, falStatus, falSubmit, falUpload, type FalRequest } from "./fal.ts";
import { addAsset } from "./ingest.ts";
import { assertSpendable, spentThisTurn, turnBudget } from "./make.ts";
import { assetPath } from "./paths.ts";
import { probe } from "./probe.ts";
import { getSecret } from "./settings.ts";
import { recordSpend } from "./spend.ts";
import { loadProject } from "./store.ts";

const exec = promisify(execFile);
const frameTime = (n: number, fps: number) => Math.round((n / fps) * 1e6) / 1e6;

export const LtxOptions = z.object({
  mode: z.enum(["shot-edit", "reframe"]),
  from: z.number().nonnegative().optional().describe("Start in original clip seconds, default 0"),
  to: z.number().positive().optional().describe("Exclusive end in original clip seconds. Defaults to up to 10 seconds or 241 frames for Shot Edit."),
  resolution: z.enum(["720p", "1080p"]).optional().describe("Default 720p. Shot Edit caps the source short side, Reframe sets the output tier."),
  prompt: z.string().trim().min(1).optional().describe("Shot Edit requires a description of the change shown by the edited stills"),
  keyframes: z.array(z.object({
    asset: z.string().min(1).describe("Image asset id of an edited still from the clip, matching its aspect ratio"),
    time: z.number().nonnegative().describe("Seconds in the original clip, before trimming"),
  }).strict()).min(1).max(10).optional().describe("Shot Edit requires 1–10 stills on distinct frames"),
  strength: z.number().min(0.5).max(1.5).optional().describe("Shot Edit effect strength, default 1"),
  aspect: z.enum(["1:1", "4:5", "5:4", "9:16", "16:9"]).optional().describe("Required output shape for Reframe"),
  anchor: z.enum(["center", "top", "bottom", "left", "right", "top_left", "top_right", "bottom_left", "bottom_right"]).optional()
    .describe("Reframe fits the whole source at this position. Defaults to center."),
});

export type LtxOpts = z.infer<typeof LtxOptions>;
export type LtxPlan = ReturnType<typeof ltxPlan>;

/** Derive both the upload and the price from the same frame grid, without files, keys or service calls. */
export function ltxPlan(projectId: string, assetId: string, opts: LtxOpts) {
  const o = LtxOptions.parse(opts);
  const { project } = loadProject(projectId);
  const clip = project.assets.find((a) => a.id === assetId);
  if (clip?.kind !== "video" || !clip.duration || !clip.width || !clip.height || !clip.fps)
    throw new Error(`"${assetId}" needs to be a video with known size, length and frame rate`);
  const edit = o.mode === "shot-edit";
  if (edit && (!o.keyframes || !o.prompt || o.aspect || o.anchor))
    throw new Error("For Shot Edit give a prompt and 1–10 edited keyframes. Aspect and placement belong to Reframe.");
  if (!edit && (!o.aspect || o.prompt || o.keyframes || o.strength !== undefined))
    throw new Error("For Reframe give an aspect and optional anchor. Prompt, keyframes and strength belong to Shot Edit.");

  // Halve high frame rates where possible so real frames land on the new grid (e.g. 50 → 25).
  const fps = edit ? Math.max(20, clip.fps / Math.ceil(clip.fps / 30)) : clip.fps;
  const maxFrames = edit ? 241 : Math.floor(60 * fps);
  const start = o.from ?? 0;
  const end = o.to ?? Math.min(clip.duration, start + Math.min(10, maxFrames / fps));
  const first = Math.round(start * fps);
  const frames = Math.round(end * fps) - first;
  if (start >= end || end > clip.duration || frames < 1)
    throw new Error(`Select at least one frame within the ${clip.duration}s clip`);
  if (frames > maxFrames || (!edit && end - start > 60))
    throw new Error(edit ? `Shot Edit accepts up to 241 frames at ${fps} fps. Shorten the selection.` : "Reframe accepts up to 60 seconds.");
  const from = frameTime(first, fps), to = frameTime(first + frames, fps), seconds = frameTime(frames, fps);
  const resolution = o.resolution ?? "720p";
  const short = resolution === "720p" ? 720 : 1080;
  const scale = Math.min(1, 1920 / Math.max(clip.width, clip.height), (edit ? short : 1080) / Math.min(clip.width, clip.height));
  const even = (n: number) => Math.max(2, Math.round(n * scale / 2) * 2);
  const input = { width: even(clip.width), height: even(clip.height) };
  const [w, h] = (o.aspect ?? "1:1").split(":").map(Number) as [number, number];
  const output = edit ? input : { width: (short * w) / Math.min(w, h), height: (short * h) / Math.min(w, h) };
  const seen = new Set<number>();
  const keyframes = (o.keyframes ?? []).map(({ asset, time }) => {
    const image = project.assets.find((a) => a.id === asset);
    if (image?.kind !== "image" || !image.width || !image.height)
      throw new Error(`"${asset}" needs to be a still image with known dimensions`);
    if (Math.abs((image.width / image.height) / (input.width / input.height) - 1) > 0.01)
      throw new Error(`"${asset}" must match the source aspect ratio within 1%`);
    const frame = Math.round(time * fps) - first;
    if (time < start || time >= end || frame < 0 || frame >= frames)
      throw new Error(`Keyframe "${asset}" at ${time}s falls outside the selected frames`);
    if (seen.has(frame)) throw new Error(`Two keyframes map to frame ${frame}. Choose distinct source frames.`);
    seen.add(frame);
    return { asset, time, frame, uploadTime: frameTime(frame, fps) };
  }).sort((a, b) => a.frame - b.frame);

  // fal prices Shot Edit by uploaded short side and Reframe by requested output resolution.
  const rate = edit ? (Math.min(input.width, input.height) <= 720 ? 0.12 : 0.17) : (short === 720 ? 0.10 : 0.20);
  return {
    mode: o.mode, endpoint: `lightricks/ltx-2.5/${o.mode}`, asset: assetId, from, to, seconds, frames, fps,
    input, output, resolution, keyframes, rate, usd: Math.round(seconds * rate * 1000) / 1000,
    prompt: o.prompt, strength: edit ? o.strength ?? 1 : undefined, aspect: o.aspect,
    anchor: edit ? undefined : o.anchor ?? "center",
    limits: edit ? { maxFrames, fps: [20, 30], videoMB: 200, maxKeyframes: 10, pngMB: 15, aspectTolerance: 0.01 } : { maxSeconds: 60 },
  };
}

async function prepare(work: string, p: LtxPlan, source: string, images: string[], signal?: AbortSignal) {
  const video = join(work, "source.mp4");
  const { width, height } = p.input;
  await exec("ffmpeg", [
    "-v", "error", "-y", "-ss", String(Math.max(0, p.from - 0.0005)), "-i", source, "-map", "0:v:0", "-an",
    "-vf", `fps=${p.fps}:start_time=0,scale=${width}:${height}:flags=lanczos,setsar=1`,
    "-frames:v", String(p.frames), "-c:v", "libx264", "-crf", "16", "-pix_fmt", "yuv420p", "-map_metadata", "-1", video,
  ], { signal });
  const { stdout } = await exec("ffprobe", [
    "-v", "error", "-select_streams", "v:0", "-show_entries", "stream=nb_frames", "-of", "csv=p=0", video,
  ], { signal });
  if (Number(stdout.trim()) !== p.frames) throw new Error("The clip ended before the selected frames. Select a shorter stretch.");
  if (p.mode === "shot-edit" && statSync(video).size > 200_000_000) throw new Error("Shot Edit accepts up to 200 MB. Shorten the selection or use 720p.");
  const stills: string[] = [];
  for (const image of images) {
    signal?.throwIfAborted();
    const file = join(work, `edit-${stills.length}.png`);
    const info = await sharp(image).rotate().resize(width, height, { fit: "fill" }).png().toFile(file);
    if (info.size > 15_000_000) throw new Error("An edited frame exceeds 15 MB as PNG. Use 720p.");
    stills.push(file);
  }
  return { video, stills };
}

async function upload(key: string, p: LtxPlan, files: Awaited<ReturnType<typeof prepare>>) {
  const video_url = await falUpload(key, files.video);
  if (p.mode === "reframe") return { video_url, aspect_ratio: p.aspect, resolution: p.resolution, placement: { anchor: p.anchor } };
  const keyframes = [];
  for (const [i, f] of p.keyframes.entries()) keyframes.push({ image_url: await falUpload(key, files.stills[i]!), time: f.uploadTime });
  return { video_url, prompt: p.prompt, effect_strength: p.strength, keyframes };
}

type Run = LtxOpts & {
  spendable?: number;
  signal?: AbortSignal;
  onProgress?: (fraction: number, stage?: string) => void;
};

/** Like restoring a clip, keep a submitted request on disk for retries after a timeout or restart. */
export async function ltxClip(projectId: string, assetId: string, opts: Run) {
  const p = ltxPlan(projectId, assetId, opts);
  const { project, dir } = loadProject(projectId);
  const asset = (id: string) => project.assets.find((a) => a.id === id)!;
  const clip = asset(assetId);
  const source = assetPath(project, dir, clip);
  const images = p.keyframes.map((f) => assetPath(project, dir, asset(f.asset)));
  const stamp = [source, ...images].map((file) => {
    const { mtimeMs, size } = statSync(file);
    return [file, mtimeMs, size];
  });
  const hash = createHash("sha256").update(JSON.stringify([p, stamp])).digest("hex").slice(0, 24);
  const work = join(dir, ".cache", "ltx", hash);
  const state = join(work, "request.json");
  const { signal, onProgress } = opts;
  signal?.throwIfAborted();
  if (!existsSync(state)) assertSpendable(p.usd, opts);
  const key = await getSecret("fal");
  if (!key) throw new Error("Connect fal in Settings → Media services to run LTX 2.5");
  mkdirSync(work, { recursive: true });
  const lock = join(work, "running");
  if (existsSync(lock)) {
    const pid = Number(readFileSync(lock, "utf8"));
    if (pid) {
      try { process.kill(pid, 0); } catch (err) {
        if ((err as NodeJS.ErrnoException).code === "ESRCH") rmSync(lock, { force: true });
      }
    }
    if (existsSync(lock)) throw new Error("This LTX edit is already running.");
  }
  writeFileSync(lock, String(process.pid), { flag: "wx" });
  const picture = join(work, "picture.mp4");
  try {
    // Count a queued request against the turn immediately, including during polling and retries.
    let req: FalRequest;
    const cost = { what: `LTX 2.5 ${p.mode} of ${assetId}`, by: `fal:${p.endpoint}`, usd: p.usd };
    const refund = () => recordSpend(projectId, { ...cost, what: `Failed ${cost.what}`, usd: -cost.usd });
    if (existsSync(state)) {
      req = JSON.parse(readFileSync(state, "utf8")) as FalRequest;
      const origin = new URL(process.env.BEATSHEET_FAL_QUEUE ?? "https://queue.fal.run").origin;
      if ([req.status, req.response].some((url) => new URL(url).origin !== origin)) throw new Error("Unexpected fal queue address in the saved request.");
    } else {
      onProgress?.(0.05, "Preparing the selected frames");
      const files = await prepare(work, p, source, images, signal);
      onProgress?.(0.2, "Uploading to fal");
      const body = await upload(key, p, files);
      signal?.throwIfAborted();
      // Another edit may have started during the encode. Reserve before yielding to the queue.
      const spendable = opts.spendable === undefined ? undefined : Math.min(opts.spendable, turnBudget() - spentThisTurn(projectId));
      assertSpendable(p.usd, { spendable });
      recordSpend(projectId, cost);
      try {
        req = await falSubmit(key, p.endpoint, body);
      } catch (error) {
        refund();
        throw error;
      }
      writeFileSync(state, JSON.stringify(req));
    }
    onProgress?.(0.4, "Waiting for LTX 2.5");
    for (;;) {
      signal?.throwIfAborted();
      const s = await falStatus(key, req);
      if (s.state === "done") {
        if (s.error) {
          refund();
          rmSync(state, { force: true });
          throw new Error(`LTX 2.5 failed: ${s.error}`);
        }
        break;
      }
      await wait(3000, undefined, { signal });
    }
    onProgress?.(0.85, "Downloading the edited picture");
    const result = falOutput(await falResult(key, req));
    if (!result) throw new Error("fal finished without returning an edited video");
    const timeout = AbortSignal.timeout(10 * 60_000);
    const response = await fetch(result.url, { signal: signal ? AbortSignal.any([signal, timeout]) : timeout });
    if (!response.ok) throw new Error(`Could not download the LTX video (${response.status}). Run the same edit to resume.`);
    writeFileSync(picture, Buffer.from(await response.arrayBuffer()));
    const info = await probe(picture);
    if (info.kind !== "video" || !info.duration || Math.abs(info.duration - p.seconds) > 1 / p.fps)
      throw new Error("The result does not match the duration of the selected frames. No version was applied.");
    if (p.mode === "reframe" && (info.width !== p.output.width || info.height !== p.output.height))
      throw new Error(`Reframe returned ${info.width}×${info.height}, expected ${p.output.width}×${p.output.height}.`);
    onProgress?.(0.95, "Restoring the original sound");
    const folder = join(dir, "made", "ltx");
    mkdirSync(folder, { recursive: true });
    const out = join(folder, `${p.mode}-${randomUUID()}.mp4`);
    await exec("ffmpeg", [
      "-v", "error", "-i", picture, "-ss", String(p.from), "-i", soundFile(project, dir, clip),
      "-map", "0:v:0", "-map", "1:a:0?", "-t", String(p.seconds), "-c:v", "copy", "-c:a", "aac", "-b:a", "192k", "-movflags", "+faststart", out,
    ], { signal });
    const made = await addAsset(projectId, out, {
      id: `${assetId}-${p.mode}`, label: `${clip.label ?? assetId} · ${p.mode === "reframe" ? `Reframe ${p.aspect}` : "Shot Edit"}`,
      tags: ["ltx", p.mode], capturedAt: clip.capturedAt,
      version: { of: clip.version?.of ?? assetId, from: (clip.version?.from ?? 0) + p.from },
      provenance: {
        source: "generated", provider: "fal", model: p.endpoint, op: p.mode, prompt: p.prompt,
        refs: [assetId, ...p.keyframes.map((f) => f.asset)], job: req.id, params: p,
        costUsd: p.usd, createdAt: new Date().toISOString(),
      },
    });
    rmSync(state, { force: true });
    onProgress?.(1);
    return { asset: made, plan: p, costUsd: p.usd };
  } finally {
    rmSync(picture, { force: true });
    rmSync(join(work, "source.mp4"), { force: true });
    for (const i of images.keys()) rmSync(join(work, `edit-${i}.png`), { force: true });
    rmSync(lock, { force: true });
  }
}
