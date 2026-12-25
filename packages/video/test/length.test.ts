import { describe, expect, it } from "vitest";
import { Project, STAGE_IDS } from "@beatsheet/schema";
import { metadataFor } from "../src/index.ts";

const cut = (fps: number, seconds: number[]) => Project.parse({
  title: "Film", id: "film", recipe: "motion", brief: { goal: "Test" }, spine: "shots",
  formats: [{ id: "wide", width: 1920, height: 1080, fps, label: "16:9" }],
  stages: Object.fromEntries(STAGE_IDS.map((s) => [s, { status: "todo" }])),
  notes: [], tracks: [{ id: "pic", kind: "picture", label: "Picture" }], assets: [],
  shots: seconds.map((duration, i) => ({
    id: `s${i}`, track: "pic", duration, fidelity: "final", content: { kind: "coded", component: "kit:Title", props: {} },
    start: i ? { kind: "shot", shot: `s${i - 1}`, edge: "end" } : { kind: "time", t: 0 },
  })),
  end: { kind: "shot", shot: `s${seconds.length - 1}`, edge: "end" },
});
const frames = (fps: number, seconds: number[]) => metadataFor({ project: cut(fps, seconds), format: "wide" } as never).durationInFrames;

describe("the length of an export", () => {
  it("ends with the last shot, with no black frame after it", () => {
    // Shot lengths written to four decimals add up to just past frame 1055 at 24 fps, which used to give a 1056th.
    expect(frames(24, [4.5, 5.4167, 1.5, 8.5417, 4, 2, 8.4167, 3.5833, 6])).toBe(1055);
    expect(frames(30, [10.01])).toBe(300);
  });
  it("keeps a last frame that is more than half there", () => {
    expect(frames(30, [10.02])).toBe(301);
    expect(frames(30, [0.001])).toBe(1);
  });
});
