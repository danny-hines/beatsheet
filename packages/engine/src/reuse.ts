/**
 * NVIDIA NemotronLabs RE-USE, run offline by audio.cpp. This is the OpenMDW-1.1 NemotronLabs checkpoint,
 * with the original F32 tensors and config in one GGUF. The similarly named original RE-USE is a different model.
 */
import { execFile } from "node:child_process";
import { rmSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { promisify } from "node:util";
import { stream, type Download } from "./pyenv.ts";

const exec = promisify(execFile);
export const REUSE_MODEL = {
  name: "reuse-nemotronlabs-f32.gguf",
  url: "https://huggingface.co/audio-cpp/RE-USE-GGUF/resolve/2619b5cc7dcbc0235915104a293d7b94b3b8a1fc/reuse-nemotronlabs-f32.gguf",
  bytes: 38_675_712,
  sha256: "81f47a42fe9e67e123b9a2c16803193d4d28438432ef4a0a063692615f0913f3",
} satisfies Download & { name: string };
export const REUSE_LICENSE = {
  name: "LICENSE-NVIDIA",
  url: "https://huggingface.co/nvidia/NVIDIA-NemotronLabs-RE-USE/resolve/31f82f2efad1095034492f236e8dac9239ba713b/LICENSE",
  bytes: 3211,
  sha256: "a3d882953f026d3e2fdd57842d9c522c8320d4c0388af2278bcf4d438d255a2c",
} satisfies Download & { name: string };

export type ReuseBackend = "metal" | "vulkan" | "cpu";

/** The first device to try. Only a backend that passed the speech check is saved. */
export function reuseBackend(platform: string = process.platform, arch: string = process.arch): ReuseBackend {
  if (platform === "win32") return "vulkan";
  if (platform === "darwin" && arch === "arm64") return "metal";
  return "cpu";
}

export function hasReuseModel(binary: string): boolean {
  return statSync(join(dirname(binary), REUSE_MODEL.name), { throwIfNoEntry: false })?.size === REUSE_MODEL.bytes;
}

// The graph's workspace grows with the window (over 2.7 GB for five seconds at 48 kHz).
// audio.cpp overlaps and blends adjacent windows internally, preserving the exact sample count.
const WINDOW = 3;
const OVERLAP = 0.5;
const RATE = 48_000;

async function frames(wav: string, signal: AbortSignal): Promise<number> {
  const { stdout } = await exec("ffprobe", ["-v", "error", "-select_streams", "a:0", "-show_entries", "stream=codec_name,channels,sample_rate,duration_ts", "-of", "json", wav], { signal, windowsHide: true });
  const s = JSON.parse(stdout).streams?.[0];
  if (s?.codec_name !== "pcm_s16le" || s.channels !== 1 || Number(s.sample_rate) !== RATE || !Number.isSafeInteger(s.duration_ts) || s.duration_ts <= 0) {
    throw new Error("NVIDIA RE-USE needs a nonempty 48 kHz mono PCM WAV");
  }
  return s.duration_ts;
}

/** The installer also checks the result against a known voice and records the speed of the working backend. */
type Check = { signal: AbortSignal; log: (line: string) => void; verify: () => Promise<void> };

/** Restore into a fresh staging file. Only verified, complete output may enter the project's voice cache. */
export async function runReuse(
  ready: { binary: string; backend?: ReuseBackend },
  wav: string,
  out: string,
  onProgress?: (fraction: number) => void,
  check?: Check,
): Promise<{ backend: ReuseBackend; speed: number }> {
  const signal = check?.signal ?? new AbortController().signal;
  const samples = await frames(wav, signal);
  if (samples <= RATE * 0.02) throw new Error("NVIDIA RE-USE needs more than 20 ms of sound");
  const stride = WINDOW - OVERLAP;
  const chunks = 1 + Math.max(0, Math.ceil((samples / RATE - WINDOW) / stride));
  let reported = 0;
  const run = async (backend: ReuseBackend) => {
    signal.throwIfAborted();
    check?.log(`Checking speech on ${backend}`);
    let finished = 0, elapsed = 0;
    const start = Date.now();
    await stream(ready.binary, [
      "--task", "s2s", "--family", "reuse", "--model", REUSE_MODEL.name,
      "--backend", backend, "--audio", resolve(wav), "--out", resolve(out),
      "--request-option", `audio_chunk_duration_sec=${WINDOW}`,
      "--request-option", `audio_chunk_overlap_sec=${OVERLAP}`, "--log",
    ], {
      cwd: dirname(ready.binary), signal, env: process.env,
      onLine(line) {
        if (line.includes("reuse.synthesis.ms") && ++finished > reported) {
          reported = finished;
          onProgress?.(Math.min(0.99, finished / chunks));
        }
        // Exclude the one-off cost of loading the executable and setting up Metal or Vulkan.
        const time = /session\.wall_ms ([\d.]+)/.exec(line);
        if (time) elapsed = Number(time[1]);
      },
    });
    if (await frames(out, signal) !== samples) throw new Error("NVIDIA RE-USE changed the length of the recording");
    await check?.verify();
    onProgress?.(1);
    return { backend, speed: (elapsed || Date.now() - start) / (1000 * chunks * stride) };
  };

  // A device that passed installation can still run short of graphics memory on a busy machine.
  const preferred = ready.backend ?? reuseBackend();
  if (preferred === "cpu") return run("cpu");
  try {
    return await run(preferred);
  } catch (err) {
    signal.throwIfAborted();
    check?.log(`${preferred} failed. Trying the processor. ${err instanceof Error ? err.message : String(err)}`);
    rmSync(out, { force: true });
    return run("cpu");
  }
}
