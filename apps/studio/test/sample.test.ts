import { existsSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { Project, resolveTimeline } from "@beatsheet/schema";
import { sampleCut, sampleMedia, sampleTimelines } from "../src/demo/sample.ts";
import { SAMPLE_START } from "../src/demo/player.ts";

describe("the sample before setup", () => {
  it("uses real bundled clips and cuts that fit inside them in both formats", () => {
    const media = sampleMedia((id) => id + ".mp4");
    for (const edit of [undefined, "diner", "coast"]) {
      const project = Project.parse(sampleCut(edit));
      for (const asset of project.assets) {
        expect(media[asset.id]).toEqual(asset.path);
        expect(existsSync(new URL("../src/assets/recipes/" + asset.path, import.meta.url))).toBe(true);
      }
      for (const format of project.formats) {
        const timeline = resolveTimeline(project, format.id);
        expect(timeline.diagnostics).toEqual([]);
        for (const shot of timeline.shots) {
          expect(shot.end - shot.start).toBeGreaterThan(0);
          expect(shot.end - shot.start).toBeLessThanOrEqual(project.assets.find((a) => a.id === shot.id)!.duration!);
        }
      }
    }
  });

  it("makes each change visible on the opening frame, even before playback", () => {
    const frames = sampleTimelines().map((edit) => edit.formats.map((format) => {
      const shot = format.shots.find((s) => s.start <= SAMPLE_START && SAMPLE_START < s.end)!;
      return { id: shot.id, at: SAMPLE_START - shot.start };
    }));
    expect(frames.map((pair) => pair.map((s) => s.id))).toEqual([
      ["cake", "photos"], ["diner", "photos"], ["diner", "cake"],
    ]);
    expect(frames[1]![1]).toEqual(frames[0]![1]);
  });

  it("moves only the cuts anchored to the changed line", () => {
    const edits = sampleTimelines();
    expect(edits.map((e) => e.formats.map((f) => f.duration))).toEqual([[7.5, 5.75], [8.75, 5.75], [8.75, 7]]);
    expect(edits[1]!.formats[1]).toEqual(edits[0]!.formats[1]);
    expect(edits.map((e) => e.formats.map((f) => f.shots.filter((s) => s.kind === "moved").length))).toEqual([[0, 0], [2, 0], [3, 2]]);
  });
});
