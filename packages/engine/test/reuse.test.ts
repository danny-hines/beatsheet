import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdtempSync, rmSync, truncateSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";

const home = mkdtempSync(join(tmpdir(), "beatsheet RE-USE – "));
vi.stubEnv("BEATSHEET_HOME", home);
const pyenv = await import("../src/pyenv.ts");
const { buildFor, installTool, removeTool, toolStatus } = await import("../src/fixtools.ts");
const { REUSE_MODEL, REUSE_LICENSE, reuseBackend, runReuse } = await import("../src/reuse.ts");
const binary = join(home, "audiocpp_cli"), wav = join(home, "test speech.wav"), out = join(home, "restored.wav");
const sample = (file: string, seconds: number) =>
  execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", `sine=d=${seconds}:sample_rate=48000`, "-c:a", "pcm_s16le", file]);
sample(wav, 5.5);
afterEach(() => {
  vi.restoreAllMocks();
  rmSync(out, { force: true });
});
afterAll(() => {
  vi.unstubAllEnvs();
  rmSync(home, { recursive: true, force: true, maxRetries: 5 });
});

describe("the local NVIDIA RE-USE runtime", () => {
  it.each([
    ["darwin", "arm64", "macos-arm64-metal.tar.gz", "metal"],
    ["darwin", "x64", "macos-x64-cpu.tar.gz", "cpu"],
    ["win32", "x64", "windows-x64-vulkan-portable.zip", "vulkan"],
    ["win32", "arm64", "windows-x64-vulkan-portable.zip", "vulkan"],
  ])("selects pinned native files for %s %s", (platform, arch, suffix, device) => {
    const build = buildFor("reuse", platform, arch)!;
    expect(build.url.endsWith(suffix)).toBe(true);
    expect(reuseBackend(platform, arch)).toBe(device);
    expect(REUSE_MODEL.name).toBe("reuse-nemotronlabs-f32.gguf");
    for (const f of [build, REUSE_MODEL, REUSE_LICENSE]) {
      expect(f.sha256).toMatch(/^[a-f0-9]{64}$/);
      expect(f.bytes).toBeGreaterThan(0);
    }
  });

  it("runs overlapping windows, counts completed windows and excludes first launch from the speed estimate", async () => {
    const progress: number[] = [];
    vi.spyOn(pyenv, "stream").mockImplementation(async (cmd, args, { cwd, onLine }) => {
      expect(cmd).toBe(binary);
      expect(cwd).toBe(home);
      expect(args).toEqual(expect.arrayContaining(["reuse", REUSE_MODEL.name, "metal", wav, out, "audio_chunk_duration_sec=3", "audio_chunk_overlap_sec=0.5"]));
      onLine("[TIMING] reuse.synthesis.ms 3.121");
      onLine("[TIMING] reuse.synthesis.ms 2.516");
      onLine("[TIMING] session.wall_ms 1750");
      copyFileSync(wav, out);
    });
    const result = await runReuse({ binary, backend: "metal" }, wav, out, (f) => progress.push(f));
    expect(result).toEqual({ backend: "metal", speed: 0.35 });
    expect(progress).toEqual([0.5, 0.99, 1]);
  });

  it("retries a failed GPU pass on the CPU without reusing a partial file", async () => {
    const run = vi.spyOn(pyenv, "stream").mockImplementationOnce(async () => {
      writeFileSync(out, "unfinished");
      throw new Error("No Vulkan device");
    }).mockImplementationOnce(async () => {
      expect(existsSync(out)).toBe(false);
      copyFileSync(wav, out);
    });
    expect((await runReuse({ binary, backend: "vulkan" }, wav, out)).backend).toBe("cpu");
    expect(run.mock.calls.map(([, args]) => args[args.indexOf("--backend") + 1])).toEqual(["vulkan", "cpu"]);
  });

  it("does not retry a cancelled device check or accept a short output", async () => {
    const controller = new AbortController();
    const run = vi.spyOn(pyenv, "stream").mockImplementationOnce(async () => {
      controller.abort();
      throw new Error("Stopped");
    });
    await expect(runReuse({ binary, backend: "vulkan" }, wav, out, undefined, {
      signal: controller.signal, log: vi.fn(), verify: vi.fn(),
    })).rejects.toMatchObject({ name: "AbortError" });
    expect(run).toHaveBeenCalledTimes(1);
    run.mockImplementationOnce(async () => { sample(out, 1); });
    await expect(runReuse({ binary, backend: "cpu" }, wav, out)).rejects.toThrow("changed the length");
  });

  // Opt in on a real Mac or Windows host. The download and installation live only in this test's temp folder.
  it.runIf(process.env.BEATSHEET_TEST_REUSE === "1")("installs, verifies real speech, and removes the model", async () => {
    expect(toolStatus("reuse").state).toBe("missing");
    let status = installTool("reuse");
    while (status.state === "installing") {
      await sleep(250);
      status = toolStatus("reuse");
    }
    expect(status.state, status.detail).toBe("ready");
    expect(status.ready!.speed).toBeGreaterThan(0);
    await runReuse(status.ready!, wav, out);
    expect(existsSync(out)).toBe(true);
    truncateSync(join(home, "fix", "reuse", "bin", REUSE_MODEL.name), 12);
    expect(toolStatus("reuse").state).toBe("missing");
    removeTool("reuse");
    expect(existsSync(status.ready!.binary)).toBe(false);
  }, 600_000);
});
