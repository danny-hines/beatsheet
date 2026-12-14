import { describe, expect, it } from "vitest";
import { falInput, SHEET_LINE, takesSeed, type FalAsk } from "../src/fal.ts";

const guided: FalAsk = {
  prompt: "A slow push in. Reference pictures, in order: Image 1 is the coat.",
  seconds: 5.3,
  aspect: "9:16",
  quality: "final",
  seed: 0,
  refs: ["coat.jpg"],
  camera: { url: "move.mp4", blockout: true },
  videoRefs: [{ url: "room.mp4", role: "set-tour", label: "Studio" }],
  audioRefs: [{ url: "score.wav", role: "music" }],
  muteAudio: true,
};

describe.each(["happywan", "magi-2", "flux-3.1", "flux-3.1-fast"])("fal %s references", (shape) => {
  it("numbers each medium independently and places the camera before extra video guides", () => {
    const body = falInput(shape, guided);
    expect(body.prompt).toContain("Image 1 is the coat.");
    expect(body.prompt).not.toContain("for who and what");
    expect(body.prompt).toContain("Video 1 is a blockout");
    expect(body.prompt).toContain("Video 2 (Studio) is an empty-set walkthrough");
    expect(body.prompt).toContain("Audio 1 is the music track");
    const media = {
      reference_image_urls: ["coat.jpg"],
      reference_video_urls: ["move.mp4", "room.mp4"],
      reference_audio_urls: ["score.wav"],
    };
    const base = { prompt: expect.any(String), aspect_ratio: "9:16", duration: 6 };
    if (shape === "happywan") {
      expect(body).toEqual({ ...base, ...media, resolution: "1080p", audio: false });
    } else if (shape === "magi-2") {
      expect(body).toEqual({ ...base, ...media, seed: 0, generate_audio: false });
    } else {
      expect(body).toEqual({
        ...base,
        duration: "6",
        resolution: "1080p",
        image_urls: ["coat.jpg"],
        video_urls: ["move.mp4", "room.mp4"],
        audio_urls: ["score.wav"],
      });
    }
    expect(takesSeed(shape)).toBe(shape === "magi-2");
  });

  it("keeps a camera sheet in the first picture slot without treating it as a subject or a video", () => {
    const prompt = `Reference pictures, in order: Image 2 is Mia's portrait.${SHEET_LINE}`;
    const refs = ["camera-sheet.jpg", "portrait.jpg"];
    const body = falInput(shape, { prompt, refs, videoRefs: [{ url: "prop.mp4", role: "prop-scale" }] });
    expect(body.prompt).toContain(`${prompt} Video 1 is a prop scale reference`);
    expect(body.image_urls ?? body.reference_image_urls).toEqual(refs);
    expect(body.video_urls ?? body.reference_video_urls).toEqual(["prop.mp4"]);
  });
});

describe("HappyWan on fal", () => {
  it("uses the frame fields for first, last, or both, and adaptive framing for pictures", () => {
    const base = { prompt: "Pan left.", resolution: "480p", duration: 5, audio: true };
    const ask = { prompt: base.prompt, aspect: "16:9" };
    expect(falInput("happywan", ask)).toEqual({ ...base, aspect_ratio: "16:9" });
    expect(falInput("happywan", { ...ask, start: "first" })).toEqual({ ...base, start_image_url: "first" });
    expect(falInput("happywan", { ...ask, end: "last" })).toEqual({ ...base, end_image_url: "last" });
    expect(falInput("happywan", { ...ask, start: "first", end: "last" })).toEqual({ ...base, start_image_url: "first", end_image_url: "last" });
  });

  it("edits the source once, inheriting its length and shape", () => {
    const body = falInput("happywan", { ...guided, camera: { kind: "restyle", url: "take.mp4", blockout: false } });
    expect(body).toEqual({
      prompt: expect.stringMatching(/Video 1 is the source live-action clip.*Video 2 \(Studio\)/),
      video_url: "take.mp4",
      reference_image_urls: ["coat.jpg"],
      reference_video_urls: ["room.mp4"],
      reference_audio_urls: ["score.wav"],
      resolution: "1080p",
      audio: false,
    });
  });

  it("extends with only additional video guides, specifying new seconds and no aspect", () => {
    const ask: FalAsk = { prompt: "Follow her.", seconds: 7, aspect: "4:3", camera: { kind: "extend", blockout: false, url: "tail.mp4" }, videoRefs: guided.videoRefs };
    expect(falInput("happywan", ask)).toEqual({
      prompt: expect.stringMatching(/Video 1 is the immediately preceding clip.*Video 2 \(Studio\)/),
      video_url: "tail.mp4",
      reference_video_urls: ["room.mp4"],
      resolution: "480p",
      duration: 7,
      audio: true,
    });
    expect(() => falInput("happywan", { ...ask, refs: guided.refs })).toThrow("only video references");
    expect(() => falInput("happywan", { ...ask, audioRefs: guided.audioRefs })).toThrow("only video references");
  });
});

it.each(["flux-3.1", "flux-3.1-fast"])("uses the %s fal text and first-frame fields without unsupported audio or seed controls", (shape) => {
  const ask = { prompt: "Wind in the trees.", seconds: 8, aspect: "2:1", seed: 4, muteAudio: true };
  const base = { prompt: ask.prompt, duration: "8", resolution: "720p" };
  expect(falInput(shape, ask)).toEqual({ ...base, aspect_ratio: "2:1" });
  expect(falInput(shape, { ...ask, start: "first" })).toEqual({ ...base, image_url: "first" });
});

it("preserves MAGI-2 seed zero and snaps a vertical board to the nearest supported ratio on fal", () => {
  expect(falInput("magi-2", { prompt: "Pan.", seconds: 4, aspect: "4:5", start: "first", end: "last", seed: 0 })).toEqual({
    prompt: "Pan.",
    duration: 4,
    aspect_ratio: "3:4",
    image_url: "first",
    end_image_url: "last",
    seed: 0,
  });
});
