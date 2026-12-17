import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, truncateSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeEach, expect, it, vi } from "vitest";

const base = "https://meta.invalid/v1";
vi.stubEnv("BEATSHEET_META", base);
const { downloadMeta, metaVideoFilter, pollMeta, submitMeta } = await import("../src/meta.ts");
const dir = mkdtempSync(join(tmpdir(), "beatsheet-meta-"));
const file = (name: string, value: string) => {
  const path = join(dir, name);
  writeFileSync(path, value);
  return path;
};
const key = "test-only-key";
const model = "muse-video-2.0";
const ask = { prompt: "Slow push in.", seconds: 6 };
const fetch = vi.fn<typeof globalThis.fetch>();
beforeEach(() => {
  vi.stubGlobal("fetch", fetch.mockReset());
});
afterEach(() => vi.unstubAllGlobals());
afterAll(() => {
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});

it("submits only the text-to-video parameters and follows the saved id through to authenticated MP4 bytes", async () => {
  const id = "video_abc";
  const bytes = Buffer.from([0, 1, 128, 255]);
  for (const status of ["queued", "queued", "in_progress", "completed"]) fetch.mockResolvedValueOnce(Response.json({ id, status }));
  fetch.mockResolvedValueOnce(new Response(bytes, { headers: { "content-type": "video/mp4" } }));
  expect(await submitMeta(key, model, ask)).toBe(id);
  expect(await pollMeta(key, id)).toBe("queued");
  expect(await pollMeta(key, id)).toBe("running");
  expect(await pollMeta(key, id)).toBe("completed");
  expect(await downloadMeta(key, id)).toEqual(bytes);
  const video = `${base}/videos/${id}`;
  expect(fetch.mock.calls.map(([url, init]) => [url, init?.method])).toEqual([
    [`${base}/videos`, "POST"], [video, "GET"], [video, "GET"], [video, "GET"], [`${video}/content`, "GET"],
  ]);
  for (const [, init] of fetch.mock.calls) expect(new Headers(init?.headers).get("authorization")).toBe(`Bearer ${key}`);
  const init = fetch.mock.calls[0]![1]!;
  expect(new Headers(init.headers).get("content-type")).toBe("application/json");
  expect(JSON.parse(String(init.body))).toEqual({ model, prompt: ask.prompt, duration: 6, ratio: "16:9", resolution: "720p" });
});

it("bounds a four-second reference cut between source frames to exactly 96 frames", () => {
  const src = join(dir, "source.mp4");
  execFileSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "color=black:s=128x72:d=6:r=24000/1001", "-c:v", "libx264", src]);
  const progress = execFileSync("ffmpeg", [
    "-v", "error", "-ss", "0.567", "-t", "4", "-i", src, "-vf", metaVideoFilter(128, 72, 4),
    "-progress", "pipe:1", "-f", "null", "-",
  ], { encoding: "utf8" });
  expect(progress.match(/^frame=\d+/gm)?.at(-1)).toBe("frame=96");
});

it("keeps reference order and the previous clip separate, sending all media as data URLs", async () => {
  fetch.mockResolvedValueOnce(Response.json({ id: "video_123" }));
  const prompt = "Continue the previous video with @Image1, @Image2, the movement from @Video1 and the voice from @Audio1.";
  await submitMeta(key, model, {
    prompt, seconds: 12, aspect: "9:16",
    refs: [file("a.JPG", "a"), file("b.png", "b")],
    videos: [file("c.mp4", "c")], previous: file("d.mov", "d"), audio: [file("e.wav", "e")],
  });
  expect(JSON.parse(String(fetch.mock.calls[0]![1]!.body))).toEqual({
    model, prompt, duration: 12, ratio: "9:16", resolution: "720p",
    reference_images: [{ image_url: "data:image/jpeg;base64,YQ==" }, { image_url: "data:image/png;base64,Yg==" }],
    reference_videos: [{ video_url: "data:video/mp4;base64,Yw==" }],
    previous_video: { video_url: "data:video/quicktime;base64,ZA==" },
    reference_audios: [{ audio_url: "data:audio/wav;base64,ZQ==" }],
  });
});

it("checks image, video and combined audio limits before encoding or sending", async () => {
  const image = file("large.jpg", "");
  const video = file("large.mp4", "");
  const audio = file("large.wav", "");
  truncateSync(image, 50_000_001);
  truncateSync(video, 50 * 1024 ** 2 + 1);
  truncateSync(audio, 64 * 1024 ** 2 + 1);
  await expect(submitMeta(key, model, { ...ask, refs: [image] })).rejects.toThrow("50 MB");
  await expect(submitMeta(key, model, { ...ask, videos: [video] })).rejects.toThrow("50 MiB");
  await expect(submitMeta(key, model, { ...ask, previous: video })).rejects.toThrow("50 MiB");
  await expect(submitMeta(key, model, { ...ask, audio: [audio, audio] })).rejects.toThrow("128 MiB");
  await expect(submitMeta(key, model, { ...ask, refs: [file("unsupported.heic", "a")] })).rejects.toThrow("unsupported.heic");
  await expect(submitMeta(key, model, { ...ask, refs: [join(dir, "missing.png")] })).rejects.toThrow("missing or empty");
  truncateSync(image, 50_000_000);
  await expect(submitMeta(key, model, { ...ask, refs: Array(12).fill(image) })).rejects.toThrow("too large to send inline");
  expect(fetch).not.toHaveBeenCalled();
});

it("keeps ambiguous submissions final while allowing a rate-limited request and interrupted GETs to retry", async () => {
  fetch.mockRejectedValueOnce(new Error("lost connection"))
    .mockResolvedValueOnce(Response.json({}, { status: 504 }))
    .mockResolvedValueOnce(Response.json({ status: "queued" }))
    .mockResolvedValueOnce(Response.json({}, { status: 429 }))
    .mockResolvedValueOnce(Response.json({ error: { code: "service_overloaded" } }, { status: 503 }))
    .mockResolvedValueOnce(Response.json({}, { status: 503 }))
    .mockRejectedValueOnce(new Error("lost connection"))
    .mockResolvedValueOnce(new Response(null));
  for (let i = 0; i < 3; i++) {
    await expect(submitMeta(key, model, ask)).rejects.toMatchObject({ final: true, message: expect.stringContaining("may have started") });
  }
  await expect(submitMeta(key, model, ask)).rejects.toMatchObject({ final: false });
  await expect(submitMeta(key, model, ask)).rejects.toMatchObject({ final: false });
  await expect(pollMeta(key, "id")).rejects.toMatchObject({ final: false });
  await expect(downloadMeta(key, "id")).rejects.toMatchObject({ final: false });
  await expect(downloadMeta(key, "id")).rejects.toMatchObject({ final: false });
  expect(fetch).toHaveBeenCalledTimes(8);
});

it("reports account issues and permanent job failures without persisting echoed key or media", async () => {
  const error = { code: "content_policy_violation", message: `Refused ${key} data:image/png;base64,${"A".repeat(10_000)}`, block_reasons: [{ content_type: "known_character" }] };
  fetch.mockResolvedValueOnce(Response.json({ error }, { status: 401 }))
    .mockResolvedValueOnce(Response.json({}, { status: 402 }))
    .mockResolvedValueOnce(Response.json({ error }, { status: 400 }))
    .mockResolvedValueOnce(Response.json({ status: "failed", error }))
    .mockResolvedValueOnce(Response.json({ status: "failed", error: { message: "Try again", retryable: true } }));
  await expect(submitMeta(key, model, ask)).rejects.toMatchObject({ final: true, message: expect.stringContaining("Settings") });
  await expect(submitMeta(key, model, ask)).rejects.toMatchObject({ final: true, funds: true });
  const refusal = { final: true, message: "content_policy_violation — Refused [redacted] [media] — known_character" };
  await expect(submitMeta(key, model, ask)).rejects.toMatchObject(refusal);
  await expect(pollMeta(key, "id")).rejects.toMatchObject(refusal);
  await expect(pollMeta(key, "id")).rejects.toMatchObject({ final: true, message: "Try again" });
});
