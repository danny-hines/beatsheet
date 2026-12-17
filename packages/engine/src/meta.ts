/**
 * Muse Video on Meta's Model API. Only the job id needs to survive a restart. References travel inline in the
 * creation request and the MP4 comes back over an authenticated GET. https://dev.meta.ai/docs/muse-video
 */
import { constants } from "node:buffer";
import { readFileSync, statSync } from "node:fs";
import { basename, extname } from "node:path";
import { aspectOf, museVideoFrames } from "@beatsheet/schema";
import { FalError, type FalRequest, type MetaAsk } from "./fal.ts";
export { metaVideoInput } from "./fal.ts";

const VIDEOS = `${(process.env.BEATSHEET_META ?? "https://api.meta.ai/v1").replace(/\/$/, "")}/videos`;
const TYPES: Record<string, string> = {
  ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".png": "image/png", ".webp": "image/webp", ".gif": "image/gif", ".ico": "image/x-icon",
  ".mp4": "video/mp4", ".mov": "video/quicktime",
  ".mp3": "audio/mpeg", ".wav": "audio/wav", ".m4a": "audio/mp4", ".ogg": "audio/ogg", ".flac": "audio/flac",
};

const apiSizes: Record<string, [number, number]> = {
  "16:9": [1280, 720], "9:16": [720, 1280], "4:3": [960, 720], "3:4": [720, 960], "1:1": [720, 720], "21:9": [1680, 720],
};
// Muse Code 1.5.0's video_generation tool specifies its own local clip dimensions.
const planSizes: Record<string, [number, number]> = {
  ...apiSizes, "4:3": [1088, 816], "3:4": [816, 1088], "1:1": [960, 960], "21:9": [1344, 576],
};

/** Use the closest supported display shape for references. A previous video must match the output exactly.
 * Preserve the composition of a mismatched reference by padding instead of stretching it. */
export function metaVideoFilter(width: number, height: number, seconds: number, outputAspect?: string, plan = false): string {
  const sizes = plan ? planSizes : apiSizes;
  const aspect = outputAspect ?? aspectOf(width, height, Object.keys(sizes));
  const [w, h] = sizes[aspect]!;
  const near = Math.abs(width / height / (w / h) - 1) < 0.05;
  const scale = near ? Math.max(w / width, h / height) : Math.min(w / width, h / height);
  const even = (n: number) => Math.max(2, Math.round(n * scale / 2) * 2);
  const fit = near ? `crop=${w}:${h}` : `pad=${w}:${h}:(ow-iw)/2:(oh-ih)/2`;
  // A seek between frames can round the input up or down by one frame. Set the
  // first timestamp to zero and cut at the frame count used for the estimate.
  const timing = `fps=24:start_time=0,tpad=stop_mode=clone:stop=1,trim=end_frame=${museVideoFrames(seconds)}`;
  return `${timing},scale=${even(width)}:${even(height)}:flags=lanczos,setsar=1,${fit}`;
}

export function metaRemote(id: string): FalRequest {
  const status = `${VIDEOS}/${encodeURIComponent(id)}`;
  return { id, status, response: `${status}/content`, cancel: "" };
}

/** The inline limits are per image and video, but shared across all audio. Check before encoding the files. */
function request(model: string, { prompt, aspect, seconds, refs = [], videos = [], previous, audio = [] }: MetaAsk) {
  let encoded = 0;
  const size = (file: string) => {
    const info = statSync(file, { throwIfNoEntry: false });
    if (!info?.isFile() || !info.size) throw new FalError(`The reference file "${basename(file)}" is missing or empty.`, true);
    encoded += 4 * Math.ceil(info.size / 3);
    return info.size;
  };
  for (const file of refs) {
    if (size(file) > 50_000_000) throw new FalError(`"${basename(file)}" exceeds Meta's 50 MB limit per image.`, true);
  }
  for (const file of previous ? [...videos, previous] : videos) {
    if (size(file) > 50 * 1024 ** 2) throw new FalError(`"${basename(file)}" exceeds Meta's 50 MiB limit per inline video.`, true);
  }
  if (audio.reduce((total, file) => total + size(file), 0) > 128 * 1024 ** 2) throw new FalError("Meta takes at most 128 MiB of reference audio in total.", true);
  // A valid set of individual references can exceed the engine's maximum JSON string size.
  if (encoded > constants.MAX_STRING_LENGTH - 1_000_000) throw new FalError("This request is too large to send inline. Use fewer or smaller references.", true);
  const inline = (file: string, kind: string) => {
    const type = TYPES[extname(file).toLowerCase()];
    if (!type?.startsWith(`${kind}/`)) throw new FalError(`Meta can't use "${basename(file)}" as a reference ${kind}.`, true);
    return `data:${type};base64,${readFileSync(file, "base64")}`;
  };
  const video = (file: string) => ({ video_url: inline(file, "video") });
  return JSON.stringify({
    model, prompt, duration: seconds, ratio: aspect ?? "16:9", resolution: "720p",
    ...(refs.length ? { reference_images: refs.map((file) => ({ image_url: inline(file, "image") })) } : {}),
    ...(videos.length ? { reference_videos: videos.map(video) } : {}),
    ...(previous ? { previous_video: video(previous) } : {}),
    ...(audio.length ? { reference_audios: audio.map((file) => ({ audio_url: inline(file, "audio") })) } : {}),
  });
}

type Job = { id?: string; status?: string; error?: { code?: string; message?: string; block_reasons?: { content_type?: string }[] } };
const jobOf = async (res: Response): Promise<Job> => (await res.json().catch(() => null)) ?? {};

/** A validation error can echo part of the request. Keep credentials and inline files out of saved job errors. */
function reason(key: string, error: Job["error"], fallback: string): string {
  const blocks = Array.isArray(error?.block_reasons) ? error.block_reasons.map((x) => x?.content_type) : [];
  const detail = [error?.code, error?.message, ...blocks].filter((s) => typeof s === "string").join(" — ");
  return detail.replace(/data:[^\s"']+/gi, "[media]").replaceAll(key, "[redacted]").slice(0, 1000) || fallback;
}

// Repeating a POST can start and bill a second video. A lost response is different from a definite refusal.
export class MetaSubmissionUnknown extends FalError {
  constructor() {
    super("Meta may have started and charged for this video. Check the Model API dashboard before trying again.", true);
  }
}

/** Only a terminal generation failure makes it safe to discard a submitted job id. */
export class MetaGenerationFailed extends FalError {}

async function call(key: string, path: string, body?: string): Promise<Response> {
  let res: Response;
  try {
    res = await fetch(VIDEOS + path, {
      method: body ? "POST" : "GET",
      redirect: body ? "error" : "follow",
      headers: { Authorization: `Bearer ${key}`, ...(body ? { "content-type": "application/json" } : {}) },
      body,
      signal: AbortSignal.timeout(5 * 60_000),
    });
  } catch {
    throw body ? new MetaSubmissionUnknown() : new FalError("Couldn't reach Meta to retrieve the video.", false);
  }
  if (res.ok) return res;
  const { error } = await jobOf(res);
  const detail = reason(key, error, `Meta answered ${res.status}`);
  if (res.status === 401) throw new FalError("Meta refused the key. Check it in Settings → Media services.", true);
  if (res.status === 402) throw new FalError(`Check billing in the Meta Model API dashboard. ${detail}`, true, true);
  // Meta explicitly documents these 503 refusals as safe to replay.
  if (res.status === 429 || (res.status === 503 && ["server_shutting_down", "service_overloaded", "backend_unavailable"].includes(error?.code ?? ""))) throw new FalError(detail, false);
  if (res.status === 408 || res.status >= 500) {
    if (body) throw new MetaSubmissionUnknown();
    throw new FalError(detail, false);
  }
  throw new FalError(detail, true);
}

async function getJob(key: string, path: string, body?: string): Promise<Job> {
  const job = await jobOf(await call(key, path, body));
  // Even if Meta calls the failure retryable, it takes a new, separately billed generation.
  if (job.status === "failed") throw new MetaGenerationFailed(reason(key, job.error, "Meta couldn't make this video."), true);
  return job;
}

export async function submitMeta(key: string, model: string, args: MetaAsk): Promise<string> {
  const job = await getJob(key, "", request(model, args));
  if (typeof job.id !== "string" || !job.id.trim()) throw new MetaSubmissionUnknown();
  return job.id;
}

export async function pollMeta(key: string, id: string): Promise<"queued" | "running" | "completed"> {
  const job = await getJob(key, `/${encodeURIComponent(id)}`);
  if (job.status === "queued" || job.status === "completed") return job.status;
  if (job.status === "in_progress") return "running";
  throw new FalError("Meta didn't report a video status.", false);
}

export async function downloadMeta(key: string, id: string): Promise<Buffer> {
  const res = await call(key, `/${encodeURIComponent(id)}/content`);
  const type = res.headers.get("content-type");
  const bytes = await res.arrayBuffer().catch(() => undefined);
  if (!bytes?.byteLength || (type && !/^(video\/|application\/octet-stream\b)/i.test(type))) throw new FalError("Meta didn't send the finished video.", false);
  return Buffer.from(bytes);
}
