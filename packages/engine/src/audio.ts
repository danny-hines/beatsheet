/**
 * Pitch-preserving time stretching and formant-preserving pitch shifting via Rubber Band CLI (`rubberband --fine
 * --formant`), with an automatic ffmpeg `asetrate`+`aresample`+`atempo` fallback when the `rubberband` binary isn't
 * installed.
 *
 * Paired with `demucs.ts`, `shiftAudio(..., { keepMusic: true })` shifts ONLY the separated vocal stem and remixes
 * the untouched background music & ambience — ideal for character replacement (`swap`) and playful voice edits.
 */
import { execFile, execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import type { Asset } from "@beatsheet/schema";
import { separateStems, type DemucsRunner } from "./demucs.ts";
import { assetPath, BUILT, cleanPath, pitchPath } from "./paths.ts";
import { loadProject, updateFile } from "./store.ts";

const exec = promisify(execFile);

export type RubberbandStatus = {
  state: "ready" | "fallback";
  binary?: string;
  version?: string;
  detail: string;
};

const CANDIDATES = () =>
  [
    ...(BUILT.bin ? [join(BUILT.bin, process.platform === "win32" ? "rubberband.exe" : "rubberband")] : []),
    "/opt/homebrew/bin/rubberband",
    "/usr/local/bin/rubberband",
    "/usr/bin/rubberband",
    "rubberband",
  ];

/** Finds the `rubberband` CLI binary on this computer, if present. */
export function findRubberband(): { binary: string; version: string } | undefined {
  for (const bin of CANDIDATES()) {
    if (bin.includes("/") && !existsSync(bin)) continue;
    try {
      const out = execFileSync(bin, ["-V"], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 3000 });
      const version = out.trim().split("\n")[0]?.trim() || "installed";
      return { binary: bin, version };
    } catch {
      // Try next candidate.
    }
  }
  return undefined;
}

export function rubberbandStatus(): RubberbandStatus {
  const found = findRubberband();
  if (found) {
    return {
      state: "ready",
      binary: found.binary,
      version: found.version,
      detail: `Rubber Band ${found.version} (high-quality formant-preserving pitch & speed)`,
    };
  }
  return {
    state: "fallback",
    detail: "Using ffmpeg fallback (install rubberband via Homebrew: `brew install rubberband` for R3 formant-preserving quality)",
  };
}

/** Builds a chained ffmpeg `atempo=...` filter for any positive speed factor (each stage stays in [0.5, 2.0]). */
export function atempoChain(factor: number): string {
  const stages: number[] = [];
  let rem = Math.max(0.125, Math.min(8, factor));
  while (rem > 2.0) {
    stages.push(2.0);
    rem /= 2.0;
  }
  while (rem < 0.5) {
    stages.push(0.5);
    rem /= 0.5;
  }
  stages.push(Math.round(rem * 10000) / 10000);
  return stages.map((s) => `atempo=${s}`).join(",");
}

export type ProcessAudioOpts = {
  /** Pitch shift in semitones (-12..+12). Default 0. */
  semitones?: number;
  /** Playback speed multiplier (>1 faster, <1 slower) preserving pitch. Default 1. */
  speed?: number;
  /** Preserve vocal formants (prevents chipmunk/monster artifacts). Default true. */
  formantPreserve?: boolean;
  /** Force ffmpeg fallback (useful for tests). */
  forceFfmpeg?: boolean;
};

/**
 * Processes an input WAV into an output WAV with pitch shift and/or pitch-preserving time stretch.
 * Returns which engine ran (`rubberband` or `ffmpeg`).
 */
export async function processAudio(inWav: string, outWav: string, opts: ProcessAudioOpts = {}): Promise<{ engine: "rubberband" | "ffmpeg" }> {
  const semitones = Math.max(-12, Math.min(12, opts.semitones ?? 0));
  const speed = Math.max(0.25, Math.min(4, opts.speed ?? 1));
  const formant = opts.formantPreserve ?? true;
  if (Math.abs(semitones) < 0.01 && Math.abs(speed - 1) < 0.005) {
    await exec("ffmpeg", ["-y", "-v", "error", "-i", inWav, "-c:a", "pcm_s16le", outWav]);
    return { engine: "ffmpeg" };
  }

  const rb = opts.forceFfmpeg ? undefined : findRubberband();
  if (rb) {
    const args: string[] = ["--fine"];
    if (formant) args.push("--formant");
    if (Math.abs(semitones) >= 0.01) args.push("-p", String(semitones));
    if (Math.abs(speed - 1) >= 0.005) args.push("-t", (1 / speed).toFixed(6));
    args.push(inWav, outWav);
    await exec(rb.binary, args, { maxBuffer: 16 * 1024 * 1024 });
    return { engine: "rubberband" };
  }

  // Fallback: ffmpeg asetrate (shifts pitch + speed together) + aresample back to 48kHz + atempo to restore exact speed.
  const rate = 48_000;
  const pitchFactor = Math.pow(2, semitones / 12);
  const filters: string[] = [];
  if (Math.abs(semitones) >= 0.01) {
    filters.push(`asetrate=${Math.round(rate * pitchFactor)}`, `aresample=${rate}`);
    // Compensate duration change from asetrate while also applying requested speed.
    filters.push(atempoChain(speed / pitchFactor));
  } else {
    filters.push(atempoChain(speed));
  }
  await exec("ffmpeg", ["-y", "-v", "error", "-i", inWav, "-ar", String(rate), "-af", filters.join(","), "-c:a", "pcm_s16le", outWav], { maxBuffer: 16 * 1024 * 1024 });
  return { engine: "ffmpeg" };
}

export type ShiftAudioOpts = {
  semitones?: number;
  speed?: number;
  /** Separate vocals from music via Demucs first, shift ONLY the vocals, and remix untouched music & ambience. */
  keepMusic?: boolean;
  formantPreserve?: boolean;
  /** When set, writes the processed audio to this file (WAV/M4A) without mutating `asset.pitch`. */
  outFile?: string;
  /** Optional clip stretch to extract before shifting (used by swap_character). */
  from?: number;
  to?: number;
  /** Injectable Demucs runner for unit tests. */
  demucsRunner?: DemucsRunner;
  forceFfmpeg?: boolean;
};

/**
 * Pitch-shifts (and/or pitch-preserving time-stretches) an asset's sound. Saves `media/<id>.pitch-*.m4a` and records
 * `asset.pitch` so clips play the shifted sound automatically (unless `outFile` is given, in which case it writes
 * straight to `outFile` for downstream muxing).
 */
export async function shiftAudio(
  projectId: string,
  assetId: string,
  opts: ShiftAudioOpts = {},
): Promise<{ asset: Asset; file: string; engine: "rubberband" | "ffmpeg"; keepMusic: boolean }> {
  const { project, dir } = loadProject(projectId);
  const a = project.assets.find((x) => x.id === assetId);
  if (!a) throw new Error(`No asset "${assetId}"`);
  if (a.kind === "image") throw new Error(`"${assetId}" is a photo; there's no sound to shift`);
  const semitones = Math.max(-12, Math.min(12, opts.semitones ?? 0));
  const speed = opts.speed ?? 1;
  if (Math.abs(semitones) < 0.01 && Math.abs(speed - 1) < 0.005) {
    throw new Error("Give a non-zero pitch shift (semitones) or speed change");
  }

  const work = join(tmpdir(), `beatsheet-pitch-${process.pid}-${Date.now().toString(36)}`);
  mkdirSync(work, { recursive: true });
  try {
    const trimArgs = [
      ...(opts.from !== undefined && opts.from > 0 ? ["-ss", String(opts.from)] : []),
      ...(opts.to !== undefined ? ["-t", String(Math.max(0.1, opts.to - (opts.from ?? 0)))] : []),
    ];
    let finalWav: string;
    let engine: "rubberband" | "ffmpeg";
    const keepMusic = !!opts.keepMusic && Math.abs(speed - 1) < 0.005;

    if (keepMusic) {
      const sep = await separateStems(projectId, assetId, { mode: "two-stem", runner: opts.demucsRunner });
      const vocalsSrc = sep.stems.vocals;
      const bgSrc = sep.stems.no_vocals;
      if (!vocalsSrc || !bgSrc) throw new Error("Demucs didn't return both vocals and no_vocals stems");
      const vIn = join(work, "vocals-in.wav");
      const bgIn = join(work, "bg-in.wav");
      const vOut = join(work, "vocals-shifted.wav");
      await exec("ffmpeg", ["-y", "-v", "error", ...trimArgs, "-i", vocalsSrc, "-ar", "48000", "-ac", "2", "-c:a", "pcm_s16le", vIn]);
      await exec("ffmpeg", ["-y", "-v", "error", ...trimArgs, "-i", bgSrc, "-ar", "48000", "-ac", "2", "-c:a", "pcm_s16le", bgIn]);
      ({ engine } = await processAudio(vIn, vOut, { semitones, speed: 1, formantPreserve: opts.formantPreserve, forceFfmpeg: opts.forceFfmpeg }));
      finalWav = join(work, "remixed.wav");
      await exec("ffmpeg", [
        "-y",
        "-v",
        "error",
        "-i",
        vOut,
        "-i",
        bgIn,
        "-filter_complex",
        "[0:a][1:a]amix=inputs=2:duration=longest:dropout_transition=0:normalize=0,alimiter=limit=0.95",
        "-ar",
        "48000",
        "-ac",
        "2",
        "-c:a",
        "pcm_s16le",
        finalWav,
      ]);
    } else {
      const clean = cleanPath(dir, a);
      const src = clean && existsSync(clean) ? clean : assetPath(project, dir, a);
      if (!existsSync(src)) throw new Error(`Its file isn't there: ${src}`);
      const inWav = join(work, "in.wav");
      finalWav = join(work, "out.wav");
      await exec("ffmpeg", ["-y", "-v", "error", ...trimArgs, "-i", src, "-vn", "-ar", "48000", "-ac", "2", "-c:a", "pcm_s16le", inWav]);
      ({ engine } = await processAudio(inWav, finalWav, { semitones, speed, formantPreserve: opts.formantPreserve, forceFfmpeg: opts.forceFfmpeg }));
    }

    if (opts.outFile) {
      const codec = opts.outFile.endsWith(".wav") ? ["-c:a", "pcm_s16le"] : ["-c:a", "aac", "-b:a", "192k"];
      await exec("ffmpeg", ["-y", "-v", "error", "-i", finalWav, ...codec, opts.outFile]);
      return { asset: a, file: opts.outFile, engine, keepMusic };
    }

    mkdirSync(join(dir, "media"), { recursive: true });
    const pitch: NonNullable<Asset["pitch"]> = {
      semitones,
      ...(Math.abs(speed - 1) >= 0.005 ? { speed } : {}),
      ...(keepMusic ? { keepMusic: true } : {}),
      engine,
      at: new Date().toISOString(),
    };
    const out = pitchPath(dir, { ...a, pitch })!;
    await exec("ffmpeg", ["-y", "-v", "error", "-i", finalWav, "-c:a", "aac", "-b:a", "192k", out]);
    for (const f of readdirSync(join(dir, "media"))) {
      if (f.startsWith(`${a.id}.pitch-`) && join(dir, "media", f) !== out) rmSync(join(dir, "media", f), { force: true });
    }
    updateFile(projectId, (d) => {
      const x = d.assets.find((y) => y.id === a.id);
      if (x) x.pitch = pitch;
    });
    return { asset: { ...a, pitch }, file: out, engine, keepMusic };
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

/** Resets a clip's sound back to its un-shifted audio. */
export function unpitchAudio(projectId: string, assetId: string) {
  const { project, dir } = loadProject(projectId);
  const a = project.assets.find((x) => x.id === assetId);
  if (!a) throw new Error(`No asset "${assetId}"`);
  const file = pitchPath(dir, a);
  if (file) rmSync(file, { force: true });
  updateFile(projectId, (d) => {
    const x = d.assets.find((y) => y.id === assetId);
    if (x) delete x.pitch;
  });
}

/**
 * Computes 10ms moving-average amplitude envelope markers (`onset` first > 8%, `peak` argmax, `tailEnd` last > 5%)
 * directly from any audio/SFX file using ffmpeg PCM decode (~15ms, zero Python deps).
 */
export async function computeAudioMarkers(file: string): Promise<NonNullable<Asset["audioMarkers"]> | undefined> {
  if (!existsSync(file)) return undefined;
  const sr = 16_000;
  try {
    const { stdout } = await exec(
      "ffmpeg",
      ["-v", "error", "-i", file, "-vn", "-ac", "1", "-ar", String(sr), "-f", "s16le", "-"],
      { encoding: "buffer", maxBuffer: 32 * 1024 * 1024, timeout: 15_000 },
    );
    const n = Math.floor(stdout.length / 2);
    if (n < 16) return undefined;
    const win = Math.max(1, Math.round(sr * 0.01)); // 10ms
    const csum = new Float64Array(n + 1);
    for (let i = 0; i < n; i++) {
      csum[i + 1] = csum[i]! + Math.abs(stdout.readInt16LE(i * 2)) / 32768;
    }
    const envLen = Math.max(1, n - win + 1);
    let maxVal = 0;
    let peakIdx = 0;
    const env = new Float64Array(envLen);
    for (let i = 0; i < envLen; i++) {
      const v = (csum[i + win]! - csum[i]!) / win;
      env[i] = v;
      if (v > maxVal) {
        maxVal = v;
        peakIdx = i;
      }
    }
    const dur = Math.round((n / sr) * 10000) / 10000;
    if (maxVal <= 1e-6) return { onset: 0, peak: 0, tailEnd: dur };
    let onset = 0;
    for (let i = 0; i < envLen; i++) {
      if (env[i]! >= maxVal * 0.08) {
        onset = i;
        break;
      }
    }
    let tail = n;
    for (let i = envLen - 1; i >= 0; i--) {
      if (env[i]! >= maxVal * 0.05) {
        tail = Math.min(n, i + win);
        break;
      }
    }
    return {
      onset: Math.round((onset / sr) * 10000) / 10000,
      peak: Math.round(((peakIdx + win * 0.5) / sr) * 10000) / 10000,
      tailEnd: Math.round((tail / sr) * 10000) / 10000,
    };
  } catch {
    return undefined;
  }
}

/**
 * Wraps any audio (or video's audio) clip onto a solid black 720p H.264 MP4 of exact whole-second length (rounded up,
 * clamped to `[minSeconds, maxSeconds]`, trailing silence padded cleanly). Powers:
 * 1. Voicesheet (`voicesheet-v1`) whole-second `@Video1` lip-sync references for Seedance 2.5;
 * 2. Real-person voice-timbre locking on Tein Seedance 2.5 (`reference_video`), where `audio_urls` isn't supported.
 */
export async function wrapAudioAsBlackVideo(
  audioFile: string,
  outMp4: string,
  opts: { from?: number; to?: number; minSeconds?: number; maxSeconds?: number; width?: number; height?: number } = {},
): Promise<{ file: string; seconds: number }> {
  const { probe } = await import("./probe.ts");
  const info = await probe(audioFile);
  const from = Math.max(0, opts.from ?? 0);
  const rawEnd = opts.to !== undefined ? Math.min(info.duration ?? opts.to, opts.to) : (info.duration ?? 5);
  const span = Math.max(0.2, rawEnd - from);
  const minS = opts.minSeconds ?? 2;
  const maxS = opts.maxSeconds ?? 15;
  const seconds = Math.min(maxS, Math.max(minS, Math.ceil(span - 1e-3)));
  const w = opts.width ?? 1280;
  const h = opts.height ?? 720;
  mkdirSync(join(outMp4, ".."), { recursive: true });
  await exec(
    "ffmpeg",
    [
      "-v",
      "error",
      "-y",
      "-f",
      "lavfi",
      "-i",
      `color=c=black:s=${w}x${h}:r=24:d=${seconds}`,
      ...(from > 0 ? ["-ss", from.toFixed(3)] : []),
      "-t",
      span.toFixed(3),
      "-i",
      audioFile,
      "-filter_complex",
      `[1:a]aresample=48000,aformat=channel_layouts=stereo,apad=whole_dur=${seconds}[a]`,
      "-map",
      "0:v:0",
      "-map",
      "[a]",
      "-c:v",
      "libx264",
      "-preset",
      "ultrafast",
      "-crf",
      "28",
      "-pix_fmt",
      "yuv420p",
      "-c:a",
      "aac",
      "-b:a",
      "192k",
      "-t",
      String(seconds),
      "-movflags",
      "+faststart",
      outMp4,
    ],
    { maxBuffer: 16 * 1024 * 1024 },
  );
  return { file: outMp4, seconds };
}
