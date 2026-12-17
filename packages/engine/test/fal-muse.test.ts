import { describe, expect, it } from "vitest";
import { falInput, falOutput, takesSeed, type FalAsk } from "../src/fal.ts";

describe("Muse Image 2 on fal", () => {
  it("asks for one JPEG on the same pixel canvas as a direct Meta request", () => {
    expect(falInput("muse-image-2", { prompt: "A coastal town.", aspect: "16:9", seed: 42 })).toEqual({
      prompt: "A coastal town.", image_size: { width: 2560, height: 1440 }, num_images: 1, output_format: "jpeg",
    });
    expect(takesSeed("muse-image-2")).toBe(false);
    expect(falOutput({ images: [{ url: "pier.jpg", content_type: "image/jpeg" }] })).toMatchObject({ url: "pier.jpg", contentType: "image/jpeg" });
  });

  it("sends ordered edit inputs, translating automatic role labels and preserving quoted text", () => {
    const refs = ["place.jpg", "suitcase.jpg"];
    const prompt = 'Print "Image 2". Reference pictures, in order: Image 1 shows the pier; Image 2 is the case.';
    expect(falInput("muse-image-2", { prompt, aspect: "9:16", refs })).toEqual({
      prompt: 'Print "Image 2". Reference pictures, in order: @Image1 shows the pier; @Image2 is the case.',
      image_size: { width: 1440, height: 2560 }, num_images: 1, output_format: "jpeg", image_urls: refs,
    });
  });
});

describe("Muse Video 2 on fal", () => {
  const video = (ask: FalAsk) => falInput("muse-video-2", ask);
  const prompt = "Follow the boat.";
  const base = { prompt, resolution: "720p", duration: 5 };
  const audioRefs: FalAsk["audioRefs"] = [{ url: "tide.wav", role: "ambience" }];

  it("uses whole seconds and omits unsupported controls for text and start-frame requests", () => {
    expect(video({ prompt, aspect: "21:9", quality: "rough", seconds: 4.5, seed: 42, muteAudio: true })).toEqual({ ...base, aspect_ratio: "21:9" });
    expect(video({ prompt, start: "pier.jpg", quality: "final" })).toEqual({ ...base, image_url: "pier.jpg" });
    expect(video({ prompt, start: "pier.jpg", aspect: "3:4" })).toEqual({ ...base, image_url: "pier.jpg", aspect_ratio: "3:4" });
    expect(takesSeed("muse-video-2")).toBe(false);
    expect(falOutput({ video: { url: "boat.mp4", content_type: "video/mp4" } })).toMatchObject({ url: "boat.mp4", contentType: "video/mp4" });
  });

  it("keeps a single reference distinct from a first frame and allows an audio-only guide", () => {
    expect(video({ prompt, refs: ["boat.jpg"] })).toEqual({ ...base, reference_image_urls: ["boat.jpg"] });
    expect(video({ prompt, audioRefs })).toEqual({
      ...base, prompt: expect.stringContaining("@Audio1 is the ambience reference"), reference_audio_urls: ["tide.wav"],
    });
  });

  it("puts the camera first in video_urls and preserves a final audio-copy instruction", () => {
    const body = video({
      prompt: "Set it at night. Reference pictures, in order: Image 1 is Mia. The audio directly copies @Audio1.",
      seconds: 7, aspect: "4:3", refs: ["portrait.png"], audioRefs,
      camera: { url: "pier.mp4", blockout: false, kind: "restyle" },
      videoRefs: [{ url: "actor.mp4", role: "cast-video", label: "Mia" }],
    });
    expect(body).toEqual({
      prompt: expect.stringMatching(/@Video1 is the source live-action clip.*@Video2 \(Mia\).*@Audio1 is the ambience reference/),
      duration: 7, resolution: "720p", aspect_ratio: "4:3", video_urls: ["pier.mp4", "actor.mp4"],
      reference_image_urls: ["portrait.png"], reference_audio_urls: ["tide.wav"],
    });
    expect(body.prompt).toMatch(/@Image1 is Mia\. The audio directly copies @Audio1\.$/);
    expect(video({ prompt, videoRefs: [{ url: "guide.mp4", role: "reference" }] })).toMatchObject({
      video_urls: ["guide.mp4"], prompt: expect.stringContaining("@Video1 is a visual/motion reference"),
    });
  });

  it("sends continuation footage once in video_url and keeps optional image and audio guides", () => {
    const camera = { kind: "extend", url: "tail.mp4", blockout: false } as const;
    const ask = { prompt, camera, refs: ["dock.png"], audioRefs };
    expect(video(ask)).toEqual({
      ...base, prompt: expect.not.stringContaining("@Video1"), video_url: "tail.mp4",
      reference_image_urls: ["dock.png"], reference_audio_urls: ["tide.wav"],
    });
    expect(() => video({ ...ask, videoRefs: [{ url: "extra.mp4", role: "reference" }] })).toThrow("additional video references");
  });

  it("rejects unsupported combinations of frames and references", () => {
    expect(() => video({ prompt, start: "pier.jpg", end: "port.jpg" })).toThrow("end image");
    expect(() => video({ prompt, start: "pier.jpg", refs: ["hat.jpg"] })).toThrow("start frame");
  });
});
