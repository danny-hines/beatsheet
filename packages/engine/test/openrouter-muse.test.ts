import { afterAll, afterEach, describe, expect, it, vi } from "vitest";

const api = "https://router.invalid/api/v1";
vi.stubEnv("BEATSHEET_OPENROUTER", api);
const { openrouterImage, openrouterImageInput, openrouterStatus, openrouterSubmit, openrouterVideoInput } = await import("../src/openrouter.ts");
afterAll(() => vi.unstubAllEnvs());

const image = "meta/muse-image-2";
const video = "meta/muse-video-2";
const shape = "openrouter-muse-video-2";
const board = "data:image/jpeg;base64,YQ==";
const input = { type: "image_url", image_url: { url: board } };
const clip = "https://media.example/clip.mp4";
const voice = "https://media.example/voice.mp3";
const source = { type: "video_url", video_url: { url: clip } };
const sound = { type: "audio_url", audio_url: { url: voice } };
afterEach(() => vi.restoreAllMocks());

describe("OpenRouter Muse Image 2", () => {
  it("uses the images endpoint for a single text-only still and records the reported price", async () => {
    const fetch = vi.spyOn(globalThis, "fetch").mockResolvedValue(Response.json({ data: [{ b64_json: "YQ==" }], usage: { cost: 0.01 } }));
    const out = await openrouterImage("openrouter-image-jpeg", image, "test-key", { prompt: "A pier", aspect: "9:21", seed: 1 });
    const [url, request] = fetch.mock.calls[0]!;
    expect(url).toBe(`${api}/images`);
    expect(JSON.parse(String(request?.body))).toEqual({
      model: image, prompt: "A pier", aspect_ratio: "9:21", response_format: "b64_json", output_format: "jpeg",
    });
    expect(out).toEqual({ bytes: Buffer.from("a"), contentType: "image/jpeg", usd: 0.01 });
  });

  it("numbers edit roles without changing lettering, input order or the older Muse prompt", () => {
    const prompt = 'Print "Image 1". Reference pictures, in order: Image 1 shows the room; Image 2 is the desk.';
    const ask = { prompt, refs: [board, "desk"] };
    const body = openrouterImageInput("openrouter-image-jpeg", image, ask);
    expect(body.prompt).toBe('Print "Image 1". Reference pictures, in order: @Image1 shows the room; @Image2 is the desk.');
    expect(body.input_references).toEqual([input, { type: "image_url", image_url: { url: "desk" } }]);
    expect(openrouterImageInput("openrouter-image-jpeg", "meta/muse-image", ask).prompt).toBe(prompt);
  });
});

describe("OpenRouter Muse Video 2", () => {
  it("submits 720p at either quality and polls the returned job for the exact cost", async () => {
    const fetch = vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(Response.json({ id: "muse-job" }, { status: 202 }))
      .mockResolvedValueOnce(Response.json({ status: "in_progress" }))
      .mockResolvedValueOnce(Response.json({ status: "completed", urls: [clip], usage: { cost: 0.32 } }));
    const ask = { prompt: "Rolling waves", aspect: "4:3", seconds: 4, seed: 123 };
    const body = openrouterVideoInput(shape, video, { ...ask, quality: "rough" });
    expect(body).toEqual(openrouterVideoInput(shape, video, { ...ask, quality: "final" }));
    const job = await openrouterSubmit("test-key", body);
    expect(await openrouterStatus("test-key", job)).toEqual({ state: "running" });
    expect(await openrouterStatus("test-key", job)).toEqual({ state: "done", url: clip, usd: 0.32 });
    expect(fetch.mock.calls.map(([url]) => url)).toEqual([`${api}/videos`, `${api}/videos/muse-job`, `${api}/videos/muse-job`]);
    expect(fetch.mock.calls.slice(1).every(([, init]) => init?.cache === "no-store")).toBe(true);
    expect(JSON.parse(String(fetch.mock.calls[0]![1]?.body))).toEqual({
      model: video, prompt: "Rolling waves", aspect_ratio: "4:3", duration: 4, resolution: "720p",
    });
  });

  it("passes two storyboard frames inline as ordered image references", () => {
    const end = "data:image/png;base64,Yg==";
    const prompt = "Open on @Image1 and finish on @Image2.";
    expect(openrouterVideoInput(shape, video, { prompt, aspect: "21:9", seconds: 8, refs: [board, end] })).toEqual({
      model: video, prompt, duration: 8, resolution: "720p", aspect_ratio: "21:9",
      input_references: [input, { type: "image_url", image_url: { url: end } }],
    });
  });

  it("preserves camera and numbered references with audio instructions at the end of the prompt", () => {
    const body = openrouterVideoInput(shape, video, {
      prompt: "Open on @Image1. Keep @Video1's original audio unchanged.", seconds: 8,
      refs: [board], camera: { url: clip, blockout: true },
      videoRefs: [{ url: "https://media.example/cast.mp4", role: "cast-video" }],
      audioRefs: [{ url: voice, role: "voice" }],
    });
    expect(body.input_references).toEqual([input, source, { type: "video_url", video_url: { url: "https://media.example/cast.mp4" } }, sound]);
    expect(body.prompt).toMatch(/@Video1 is a blockout.*@Video2 is a speaking.*@Audio1 is the voice.*\nOpen on @Image1\. Keep @Video1's original audio unchanged\.$/);
    expect(body).not.toHaveProperty("frame_images");
  });

  it("distinguishes a video reference from a previous clip and keeps the requested continuation duration", () => {
    const ask = { prompt: "A new wave breaks.", seconds: 6, refs: [board], audioRefs: [{ url: voice }] };
    const edit = openrouterVideoInput(shape, video, { ...ask, videoRefs: [{ url: clip, role: "reference" }] });
    expect(edit).toMatchObject({ input_references: [input, source, sound], duration: 6, prompt: expect.stringContaining("@Video1") });
    expect(edit).not.toHaveProperty("task");
    const extend = { ...ask, camera: { url: clip, blockout: false, kind: "extend" as const } };
    const body = openrouterVideoInput(shape, video, extend);
    expect(body).toMatchObject({ task: "extend", input_references: [input, source, sound], duration: 6 });
    expect(body.prompt).not.toContain("@Video1");
    expect(() => openrouterVideoInput(shape, video, { ...extend, videoRefs: [{ url: clip, role: "reference" }] })).toThrow(/one clip/);
    expect(() => openrouterVideoInput(shape, video, { ...ask, start: board })).toThrow(/References mode/);
  });
});
