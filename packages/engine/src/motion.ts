/**
 * Motion strips: a stretch of a cut as a grid of closely spaced frames, with how much the picture changes between
 * them. Three stills of a shot say whether it's laid out well; only frames this close together show how it moves: a
 * jump at a cut, a move that stops dead, an ease that isn't there, a transition with nothing behind it.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openBrowser, renderStill } from "@remotion/renderer";
import { formatTime, motionProfile, motionWindow, resolveTimeline, sampleFrames, type MotionProfile } from "@beatsheet/schema";
import sharp from "sharp";
import { prepare } from "./render.ts";

export type MotionStrip = { image: Buffer; file: string; from: number; to: number; times: number[]; profile: MotionProfile; cut: string; format: string };

/** Pages drawing at once. Each is a tab with its own media and WebGL, so more is slower on most machines. */
const PAGES = 4;

export async function motionStrip(
  id: string,
  opts: { cut?: string; format?: string; shot?: string; into?: string; from?: number; to?: number; frames?: number } = {},
): Promise<MotionStrip> {
  const { project, dir, fmt, url, inputProps, composition, chrome } = await prepare(id, opts.cut, opts.format, "proxy");
  const tl = resolveTimeline(project, fmt.id, { sceneEvents: inputProps.sceneEvents });
  const window = motionWindow(project, tl, opts);
  const frames = sampleFrames(window.from, window.to, composition.fps, composition.durationInFrames, opts.frames ?? 18);
  const vertical = fmt.height > fmt.width;
  const tile = vertical ? 200 : 320;
  const work = mkdtempSync(join(tmpdir(), "beatsheet-motion-"));
  const browser = await openBrowser("chrome", { chromiumOptions: chrome.chromiumOptions, browserExecutable: chrome.browserExecutable });
  try {
    const files = frames.map((_, i) => join(work, `${String(i).padStart(3, "0")}.jpg`));
    let next = 0;
    await Promise.all(
      Array.from({ length: Math.min(PAGES, frames.length) }, async () => {
        for (let i = next++; i < frames.length; i = next++)
          await renderStill({ composition, serveUrl: url, frame: frames[i]!, output: files[i]!, inputProps, imageFormat: "jpeg", jpegQuality: 85, scale: Math.min(1, tile / fmt.width), ...chrome, puppeteerInstance: browser });
      }),
    );
    // Small and grey is enough to see how much moved, and ignores grain.
    const small = await Promise.all(files.map((f) => sharp(f).greyscale().resize(96, 96, { fit: "fill" }).blur(0.8).raw().toBuffer()));
    const changes = small.slice(1).map((b, i) => b.reduce((sum, v, k) => sum + Math.abs(v - small[i]![k]!), 0) / b.length / 255);
    const times = frames.map((f) => f / composition.fps);
    const profile = motionProfile(times, changes);
    const meta = await sharp(files[0]!).metadata();
    const w = meta.width!, h = meta.height!, label = 22, gap = 6;
    const columns = Math.min(frames.length, vertical ? 9 : 6);
    const rows = Math.ceil(frames.length / columns);
    const W = columns * (w + gap) + gap, H = rows * (h + label + gap) + gap;
    const cuts = tl.shots.filter((s) => Number.isFinite(s.start)).map((s) => s.start);
    const composites = files.flatMap((input, i) => {
      const left = gap + (i % columns) * (w + gap), top = gap + Math.floor(i / columns) * (h + label + gap);
      // The first frame of a new shot is marked, so a transition can be read from where it starts.
      const starts = cuts.some((c) => c > (times[i - 1] ?? -1) + 1e-6 && c <= times[i]! + 1e-6);
      const bar = i ? Math.round((profile.speed[i - 1]! / (profile.peak || 1)) * (w - 96)) : 0;
      const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${label}"><rect width="100%" height="100%" fill="${starts ? "#3b5bff" : "#26282e"}"/><text x="6" y="15" font-family="Menlo, Consolas, monospace" font-size="12" fill="#fff">${i + 1} · ${times[i]!.toFixed(2)}s</text><rect x="90" y="8" width="${bar}" height="6" rx="3" fill="#ffd60a"/></svg>`;
      return [{ input, left, top: top + label }, { input: Buffer.from(svg), left, top }];
    });
    const image = await sharp({ create: { width: W, height: H, channels: 3, background: "#111217" } }).composite(composites).jpeg({ quality: 82 }).toBuffer();
    const out = join(dir, ".cache", "review");
    mkdirSync(out, { recursive: true });
    const file = join(out, `motion-${project.cut.id}-${fmt.id}-${window.from.toFixed(2)}-${window.to.toFixed(2)}.jpg`);
    writeFileSync(file, image);
    return { image, file, ...window, times, profile, cut: project.cut.name, format: fmt.id };
  } finally {
    await browser.close({ silent: true });
    rmSync(work, { recursive: true, force: true });
  }
}

/** What the strip shows, in words: the shape of the movement and the places worth a second look. */
export function describeMotion(m: MotionStrip): string {
  return [
    `Motion ${formatTime(m.from)} to ${formatTime(m.to)} (${m.cut}, ${m.format}): ${m.times.length} frames, ${((m.to - m.from) / Math.max(1, m.times.length - 1)).toFixed(3)}s apart.`,
    `How fast the picture changes: ${m.profile.spark}`,
    ...m.profile.notes.map((n) => `- ${n}`),
    "Blue labels mark the first frame of a shot; the yellow bar is how much changed since the frame before. Read it for: one clear acceleration and a long settle, both shots visible through a transition, nothing popping on or vanishing, and no empty frames.",
    `Saved to ${m.file}`,
  ].join("\n");
}
