import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { chooseFixer, SCHEMA_VERSION, STAGE_IDS, type ProjectFile } from "@beatsheet/schema";

const root = mkdtempSync(join(tmpdir(), "beatsheet-audio-"));
process.env.BEATSHEET_PROJECTS = join(root, "projects");
process.env.BEATSHEET_HOME = join(root, "home");

let audio: typeof import("../src/audio.ts");
let demucs: typeof import("../src/demucs.ts");
let clean: typeof import("../src/clean.ts");
let store: typeof import("../src/store.ts");

function probeDuration(file: string): number {
  const out = execFileSync("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", file], { encoding: "utf8" });
  return Number(out.trim());
}

/** Synthesizes a short test clip (video + 440 Hz tone audio). */
function makeClip(file: string, freq = 440, seconds = 2) {
  execFileSync("ffmpeg", [
    "-y",
    "-v",
    "error",
    "-f",
    "lavfi",
    "-i",
    `color=c=#334455:s=160x90:r=15:d=${seconds}`,
    "-f",
    "lavfi",
    "-i",
    `sine=frequency=${freq}:sample_rate=48000:duration=${seconds}`,
    "-c:v",
    "libx264",
    "-pix_fmt",
    "yuv420p",
    "-c:a",
    "aac",
    file,
  ]);
}

beforeAll(async () => {
  audio = await import("../src/audio.ts");
  demucs = await import("../src/demucs.ts");
  clean = await import("../src/clean.ts");
  store = await import("../src/store.ts");

  const dir = join(process.env.BEATSHEET_PROJECTS!, "sound-demo");
  mkdirSync(join(dir, "footage"), { recursive: true });
  makeClip(join(dir, "footage", "clip.mp4"), 440, 2);

  const file: ProjectFile = {
    schema: SCHEMA_VERSION,
    id: "sound-demo",
    title: "Sound demo",
    sources: [{ id: "src", path: "footage" }],
    brief: { goal: "Test stems and pitch shifting" },
    assets: [{ id: "a1", kind: "video", source: "src", path: "clip.mp4", label: "Interview clip", duration: 2, width: 160, height: 90, fps: 15 }],
    cuts: [
      {
        id: "main",
        name: "Main",
        recipe: "story",
        spec: {},
        formats: [{ id: "wide", label: "16:9", width: 1280, height: 720, fps: 30 }],
        stages: Object.fromEntries(STAGE_IDS.map((s) => [s, { status: "todo" }])) as ProjectFile["cuts"][number]["stages"],
        spine: "shots",
        tracks: [{ id: "pic", kind: "picture", label: "Picture" }],
        shots: [],
        notes: [],
      },
    ],
  };
  writeFileSync(join(dir, "project.json"), JSON.stringify(file, null, 2));
});

afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

describe("Rubber Band pitch shifting & pitch-preserving time stretch", () => {
  it("builds valid chained ffmpeg atempo filters for extreme speeds", () => {
    expect(audio.atempoChain(4)).toBe("atempo=2,atempo=2");
    expect(audio.atempoChain(0.25)).toBe("atempo=0.5,atempo=0.5");
    expect(audio.atempoChain(1.5)).toBe("atempo=1.5");
  });

  it("has a pinned build for Settings to install on Windows, and says how to get it elsewhere", () => {
    const build = audio.rubberbandBuild("win32", "x64");
    expect(build?.url).toMatch(/^https:\/\/breakfastquay\.com\/files\/releases\/rubberband-[\d.]+-gpl-executable-windows\.zip$/);
    expect(build?.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(build?.bytes).toBeGreaterThan(1e6);
    expect(audio.rubberbandBuild("win32", "arm64")).toBe(build);
    expect(audio.rubberbandBuild("darwin", "arm64")).toBeUndefined();
    expect(audio.rubberbandBuild("linux", "x64")).toBeUndefined();
    expect(audio.rubberbandHint("win32", "x64")).toMatch(/install Rubber Band here/);
    expect(audio.rubberbandHint("darwin", "arm64")).toMatch(/brew install rubberband/);
    expect(audio.rubberbandHint("linux", "x64")).toMatch(/rubberband-cli/);
  });

  it("pitch-shifts and time-stretches WAVs with Rubber Band (or ffmpeg fallback) keeping exact target duration", async () => {
    const work = join(root, "wav-test");
    mkdirSync(work, { recursive: true });
    const src = join(work, "tone.wav");
    execFileSync("ffmpeg", ["-y", "-v", "error", "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000:duration=2", "-ac", "2", "-c:a", "pcm_s16le", src]);

    // Pitch shift +4 semitones should preserve the 2.0s duration.
    const pitched = join(work, "pitched.wav");
    const r1 = await audio.processAudio(src, pitched, { semitones: 4, formantPreserve: true });
    expect(["rubberband", "ffmpeg"]).toContain(r1.engine);
    expect(probeDuration(pitched)).toBeCloseTo(2.0, 1);

    // Speed 1.5x should produce ~1.33s duration.
    const fast = join(work, "fast.wav");
    await audio.processAudio(src, fast, { speed: 1.5 });
    expect(probeDuration(fast)).toBeCloseTo(2.0 / 1.5, 1);

    // Explicit ffmpeg fallback path should also preserve duration accurately.
    const ffPitched = join(work, "ff-pitched.wav");
    const r2 = await audio.processAudio(src, ffPitched, { semitones: -3, forceFfmpeg: true });
    expect(r2.engine).toBe("ffmpeg");
    expect(probeDuration(ffPitched)).toBeCloseTo(2.0, 1);
  });
});

describe("Demucs stem separation & vocal-only pitch shifting", () => {
  const mockDemucs: import("../src/demucs.ts").DemucsRunner = async (inWav, outDir, mode) => {
    mkdirSync(outDir, { recursive: true });
    const tracks = demucs.STEMS_FOR[mode];
    const out: Record<string, string> = {};
    for (const name of tracks) {
      const f = join(outDir, `${name}.wav`);
      copyFileSync(inWav, f);
      out[name] = f;
    }
    return out;
  };

  it("runs on an NVIDIA card where there's one, on Apple silicon, and otherwise on the processor", () => {
    const pc = { platform: "win32" as const, arch: "x64", nvidia: "NVIDIA GeForce RTX 4090" };
    expect(demucs.demucsDevice(pc)).toBe("cuda");
    expect(demucs.demucsDevice({ platform: "win32", arch: "x64" })).toBe("cpu");
    expect(demucs.demucsDevice({ platform: "linux", arch: "x64", nvidia: "NVIDIA RTX A4000" })).toBe("cuda");
    expect(demucs.demucsDevice({ platform: "darwin", arch: "arm64" })).toBe("mps");
    expect(demucs.demucsDevice({ platform: "darwin", arch: "x64" })).toBe("cpu");
  });

  it("gives Windows the PyTorch built for the card, pinned before torchaudio needed TorchCodec to write a file", () => {
    const torch = demucs.cudaTorch({ platform: "win32", arch: "x64", nvidia: "NVIDIA GeForce RTX 4090" });
    expect(torch?.index).toMatch(/download\.pytorch\.org\/whl\/cu\d+$/);
    expect(torch?.packages).toEqual(["torch==2.8.0", "torchaudio==2.8.0"]);
    // Without a card there's nothing to build for; Linux's own PyTorch already has CUDA; the Mac has none.
    expect(demucs.cudaTorch({ platform: "win32", arch: "x64" })).toBeUndefined();
    expect(demucs.cudaTorch({ platform: "linux", arch: "x64", nvidia: "NVIDIA RTX A4000" })).toBeUndefined();
    expect(demucs.cudaTorch({ platform: "darwin", arch: "arm64" })).toBeUndefined();
    expect(demucs.demucsBytes({ platform: "win32", arch: "x64", nvidia: "NVIDIA GeForce RTX 4090" })).toBeGreaterThan(demucs.demucsBytes({ platform: "win32", arch: "x64" }));
  });

  it("keeps an install on what its check ran on, and one from before that was recorded on what it said", () => {
    expect(demucs.readyDevice({ device: "cuda", where: "NVIDIA GeForce RTX 4090" })).toBe("cuda");
    expect(demucs.readyDevice({ where: "Apple silicon" })).toBe("mps");
    expect(demucs.readyDevice({ where: "CPU" })).toBe("cpu");
  });

  it("includes Demucs in the fixer catalog under stems", () => {
    const pick = chooseFixer("stems", { demucs: { state: "ready", speed: 0.2, where: "on Apple silicon" } }, { seconds: 60 });
    expect(pick.auto?.id).toBe("demucs");
    expect(pick.auto?.seconds).toBe(12);
  });

  it("separates stems, caches them, optionally registers audio assets, and supports vocal-only pitch shift + reset", async () => {
    const sep = await demucs.separateStems("sound-demo", "a1", { mode: "two-stem", addAssets: true, runner: mockDemucs });
    expect(sep.reused).toBe(false);
    expect(sep.asset.stems?.tracks).toEqual(["vocals", "no_vocals"]);
    expect(sep.added).toHaveLength(2);
    expect(existsSync(sep.stems.vocals!)).toBe(true);
    expect(existsSync(sep.stems.no_vocals!)).toBe(true);

    // Second call reuses cached stems without calling runner.
    const again = await demucs.separateStems("sound-demo", "a1", { mode: "two-stem" });
    expect(again.reused).toBe(true);

    // Shift vocals only (-3 semitones) while keeping music untouched.
    const shifted = await audio.shiftAudio("sound-demo", "a1", { semitones: -3, keepMusic: true });
    expect(shifted.keepMusic).toBe(true);
    expect(existsSync(shifted.file)).toBe(true);
    const loaded = store.loadProject("sound-demo");
    const a1 = loaded.project.assets.find((x) => x.id === "a1")!;
    expect(a1.pitch?.semitones).toBe(-3);
    expect(a1.pitch?.keepMusic).toBe(true);
    // soundFile now points directly at the pitch-shifted audio!
    expect(clean.soundFile(loaded.project, loaded.dir, a1)).toBe(shifted.file);

    // Resetting pitch restores original soundFile.
    audio.unpitchAudio("sound-demo", "a1");
    const reset = store.loadProject("sound-demo");
    const a1Reset = reset.project.assets.find((x) => x.id === "a1")!;
    expect(a1Reset.pitch).toBeUndefined();
    expect(clean.soundFile(reset.project, reset.dir, a1Reset)).toContain("clip.mp4");
  });
});

describe("a sound cue's pitch", () => {
  it("plays the file faster like tape, so it's higher and shorter, and leaves a rate of 1 alone", async () => {
    const file = join(root, "tone.wav");
    execFileSync("ffmpeg", ["-y", "-v", "error", "-f", "lavfi", "-i", "sine=frequency=400:sample_rate=48000:duration=1", file]);
    expect(await audio.resampled(file, 1)).toBe(file);
    const up = await audio.resampled(file, 1.5);
    expect(probeDuration(up)).toBeCloseTo(1 / 1.5, 1);
    const pcm = execFileSync("ffmpeg", ["-v", "error", "-i", up, "-ac", "1", "-f", "s16le", "-"]);
    const x = new Int16Array(pcm.buffer.slice(pcm.byteOffset, pcm.byteOffset + (pcm.length & ~1)));
    let crossings = 0;
    for (let i = 1; i < x.length; i++) if (x[i - 1]! < 0 && x[i]! >= 0) crossings++;
    expect(Math.abs(crossings / (x.length / 48_000) - 600)).toBeLessThan(6);
    expect(await audio.resampled(file, 1.5)).toBe(up);
  });
});
