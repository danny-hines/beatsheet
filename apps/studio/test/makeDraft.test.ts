import type { MakeJob } from "@beatsheet/engine";
import type { AudioRef, VideoRef } from "@beatsheet/schema";
import { describe, expect, it, vi } from "vitest";
import { draftFromAssetOrJob } from "../src/components/MakeShots";

vi.mock("../src/store", () => ({}));
vi.mock("../src/lib", () => ({ WINDOWS: false }));

describe("Muse Video Vary and Re-create", () => {
  const videoRefs: VideoRef[] = [
    { kind: "clip", asset: "surf", from: 1, to: 5, keepAudio: false },
    { kind: "clip", asset: "surf", from: 7, to: 13, keepAudio: true },
  ];
  const prompt = "Follow @Video1 then @Video2";

  it("restores both trims and sound from a standalone asset without adding clips or audio as pictures", () => {
    const audioRefs: AudioRef[] = [{ kind: "asset", asset: "voice", from: 0, to: 5, role: "voice" }];
    const { draft } = draftFromAssetOrJob({
      id: "take", kind: "video", path: "take.mp4", duration: 7,
      provenance: {
        source: "generated", provider: "meta", refs: ["poster", "voice", "surf"],
        params: { model: "muse-video-2", prompt, aspect: "3:4", shotSeconds: 6, seconds: 7, audioRefs, videoRefs },
      },
    });
    expect(draft).toMatchObject({
      op: "video", model: "muse-video-2", via: "meta", prompt, aspect: "3:4", seconds: 6,
      inputMode: "refs", refs: ["poster"], audioRefs, videoRefs,
    });
  });

  it("reopens a clip-only job in References with no default board", () => {
    const job: MakeJob = {
      id: "job", batch: "batch", status: "failed", createdAt: "", updatedAt: "",
      op: "video", model: "muse-video-2", route: "meta", shape: "meta-video", endpoint: "muse-video-2.0",
      request: { prompt, videoRefs },
    };
    expect(draftFromAssetOrJob(undefined, job).draft).toMatchObject({ inputMode: "refs", refs: [], videoRefs });
  });
});
