/** Only a file the user chose in a native picker can become a review. The Studio gets an opaque id, never a path to post back. */
import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { statSync } from "node:fs";
import { basename, extname, isAbsolute } from "node:path";
import { promisify } from "node:util";
import { movieStamp, type ReviewMovie } from "./publishing.ts";
import { loadFile } from "./store.ts";

export type PickedReviewFile = { id: string; file: string; bytes: number; title: string; duration: number; width: number; height: number };

const selections = new Map<string, {
  project: string; created: bigint; expires: number;
  movie: Pick<ReviewMovie, "path" | "stamp" | "cut" | "title" | "duration">;
}>();
const run = promisify(execFile);
const invalid = "Choose a playable H.264 MP4 export. Other formats need to be rendered as H.264 first.";

function inspect(path: string) {
  let info;
  try {
    info = statSync(path, { bigint: true });
  } catch {
    throw new Error("Beatsheet can’t read this MP4. Check its location and permissions, then choose it again.");
  }
  if (!info.isFile() || !info.size) throw new Error("Choose an existing, nonempty MP4 file.");
  return { stamp: movieStamp(info), bytes: Number(info.size) };
}

async function videoInfo(path: string) {
  // Limit the probe to local MP4-family media. V:0 skips attached cover art.
  const { stdout } = await run("ffprobe", [
    "-v", "error", "-protocol_whitelist", "file", "-format_whitelist", "mov", "-select_streams", "V:0",
    "-show_entries", "stream=codec_name,width,height,sample_aspect_ratio:stream_side_data=rotation:format=duration:format_tags=major_brand",
    "-of", "json", path,
  ], { timeout: 30_000 }).catch((err: NodeJS.ErrnoException) => {
    if (err.code === "ENOENT") throw new Error("Beatsheet couldn’t find ffprobe to check this export.");
    throw new Error(invalid);
  });
  const data = JSON.parse(stdout) as {
    format?: { duration?: string; tags?: { major_brand?: string } };
    streams?: { codec_name?: string; width?: number; height?: number; sample_aspect_ratio?: string; side_data_list?: { rotation?: number }[] }[];
  };
  const video = data.streams?.[0];
  const duration = Number(data.format?.duration);
  const brand = data.format?.tags?.major_brand?.trim();
  if (!brand || /^(qt|3g[p2]|mjp2|mj2s)/i.test(brand) || video?.codec_name !== "h264" || !video.width || !video.height ||
      !Number.isFinite(duration) || duration <= 0) throw new Error(invalid);
  const [x, y] = (video.sample_aspect_ratio ?? "").split(":").map(Number);
  const width = x && y ? Math.round(video.width * x / y) : video.width;
  const height = video.height;
  const rotation = video.side_data_list?.find((entry) => entry.rotation !== undefined)?.rotation ?? 0;
  return Math.abs(rotation) % 180 === 90 ? { duration, width: height, height: width } : { duration, width, height };
}

export async function pickReviewFile(project: string, cut: string, choose: () => Promise<string | null>): Promise<PickedReviewFile | null> {
  const { doc, dir } = loadFile(project);
  const selected = doc.cuts.find((c) => c.id === cut);
  if (!selected) throw new Error("Choose an existing cut for this review.");
  const created = statSync(dir, { bigint: true }).birthtimeNs;
  const path = await choose();
  if (path === null) return null;
  if (!isAbsolute(path) || extname(path).toLowerCase() !== ".mp4") throw new Error(invalid);
  const { stamp, bytes } = inspect(path);
  const info = await videoInfo(path);
  if (inspect(path).stamp !== stamp) throw new Error("The file changed while Beatsheet checked it. Choose it again.");

  const title = (cut === "main" ? doc.title : `${doc.title} · ${selected.name}`).trim().slice(0, 300) || "Untitled review";
  const id = randomBytes(16).toString("hex");
  const now = Date.now();
  for (const [key, entry] of selections) if (entry.expires <= now) selections.delete(key);
  if (selections.size >= 64) selections.delete(selections.keys().next().value!);
  selections.set(id, { project, created, expires: now + 60 * 60_000, movie: { path, stamp, cut, title, duration: info.duration } });
  return { id, file: basename(path), bytes, title, ...info };
}

export function reviewFromSelection(project: string, id: string, format: string, offset: number): ReviewMovie {
  const entry = selections.get(id);
  const expired = "Choose the existing MP4 again for this project.";
  if (!entry || entry.project !== project || entry.expires <= Date.now()) throw new Error(expired);
  const { doc, dir } = loadFile(project);
  if (statSync(dir, { bigint: true }).birthtimeNs !== entry.created) throw new Error(expired);
  const cut = doc.cuts.find((c) => c.id === entry.movie.cut);
  if (!cut?.formats.some((f) => f.id === format)) throw new Error("Choose an existing cut and format for this review.");
  if (!Number.isFinite(offset) || offset < 0) throw new Error("Enter a start time of zero seconds or later.");
  return { ...entry.movie, format, offset, source: "selected" };
}
