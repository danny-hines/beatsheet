// The site runs this at build time with Node alone. Keep runtime imports dependency-free.
import { compareTiming } from "../../../../packages/schema/src/timing.ts";
import type { Project } from "../../../../packages/schema/src/types.ts";

const clips = [
  { id: "coast", label: "Coast", file: "trip-recap", duration: 2 },
  { id: "diner", label: "Diner", file: "scene-remake", duration: 1.75, only: ["wide"] },
  { id: "cake", label: "Cake", file: "birthday-tribute", duration: 2 },
  { id: "photos", label: "Photos", file: "photo-reel", duration: 1.75 },
];

// A silent storyboard. Only the duration of a script line changes. Its shot and all subsequent
// shots follow their anchors, including when a line is left out of one format.
export function sampleCut(hold?: string): Project {
  return {
    id: "surprise", title: "The surprise", cut: { id: "main", name: "Main cut" },
    brief: { goal: "A birthday surprise in two formats" }, sources: [], recipe: "story", spec: {}, notes: [],
    formats: [
      { id: "wide", label: "16:9", width: 960, height: 540, fps: 24 },
      { id: "tall", label: "9:16", width: 540, height: 960, fps: 24 },
    ],
    assets: clips.map(({ id, file }) => ({ id, kind: "video", path: file + ".mp4", duration: 3.5 })),
    spine: "voice",
    voice: {
      leadIn: 0, defaultGap: 0, tail: 0,
      lines: clips.map(({ id, label, only, duration }) => ({ id, only, text: label, words: [], duration: duration + (hold === id ? 1.25 : 0) })),
    },
    tracks: [{ id: "pic", kind: "picture", label: "Picture" }],
    shots: clips.map(({ id, label, only }) => ({
      id, label, only, track: "pic", start: { kind: "line", line: id }, fidelity: "rough", content: { kind: "clip", asset: id },
    })),
    stages: {
      brief: { status: "done" }, material: { status: "done" }, structure: { status: "done" }, board: { status: "done" },
      assemble: { status: "active" }, craft: { status: "todo" }, sound: { status: "todo" }, finish: { status: "todo" },
    },
  };
}

export function sampleTimelines() {
  const original = sampleCut();
  return [
    { label: "Original", hold: undefined },
    { label: "Hold the diner", hold: "diner" },
    { label: "Hold the coast", hold: "coast" },
  ].map(({ label, hold }) => {
    const formats = compareTiming(original, sampleCut(hold)).map((f) => {
      if (f.errors.length || !f.afterDuration) throw new Error("The sample cut no longer resolves.");
      return {
        label: f.label, duration: f.afterDuration,
        shots: f.shots.map(({ id, label, after, kind }) => {
          if (after?.start == null || after.end == null) throw new Error("Missing sample shot " + id);
          return { id, label, start: after.start, end: after.end, kind };
        }),
      };
    });
    return { label, formats };
  });
}
export type Sample = ReturnType<typeof sampleTimelines>;

export function sampleMedia(url: (recipe: string) => string) {
  return Object.fromEntries(clips.map(({ id, file }) => [id, url(file)]));
}
