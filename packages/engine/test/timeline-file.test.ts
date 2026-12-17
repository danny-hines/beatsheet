import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { Project, STAGE_IDS } from "@beatsheet/schema";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { timelineFile } from "../src/render.ts";

type Render = {
  outputLocation: string;
  inputProps: { project: Project; insertShot: string };
  onProgress: (update: { progress: number }) => void;
};

const render = vi.hoisted(() => vi.fn<(args: Render) => Promise<void>>());
const events = vi.hoisted(() => vi.fn(async () => ({ "../hero": [{ name: "open", t: 0.216 }] })));
vi.mock("@remotion/renderer", () => ({
  selectComposition: async () => ({ durationInFrames: 91 }),
  renderMedia: render,
}));
vi.mock("../src/http.ts", () => ({ startServer: async () => "http://localhost" }));
vi.mock("../src/chrome.ts", () => ({ renderBrowser: async () => undefined }));
vi.mock("../src/scenes.ts", () => ({ sceneEventsForProject: events }));
vi.mock("../src/transcribe.ts", () => ({ wordsInCut: () => [] }));
vi.mock("../src/paths.ts", () => ({
  BUILT: { video: "bundle" }, RESOURCES: "",
  originalPath: () => "/media/source.mp4", mediaPath: () => "",
}));
vi.mock("../src/store.ts", () => ({ loadProject: () => ({ project, dir }) }));

let dir: string;
let project: Project;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "beatsheet-inserts-"));
  project = Project.parse({
    id: "demo", title: "Demo", recipe: "story", brief: { goal: "test" }, spine: "shots",
    formats: [{ id: "land", label: "16:9", width: 1920, height: 1080, fps: 30 }],
    stages: Object.fromEntries(STAGE_IDS.map((s) => [s, { status: "todo" }])),
    assets: [{ id: "a", kind: "video", path: "source.mp4", duration: 10 }],
    tracks: [{ id: "pic", kind: "picture", label: "Picture" }, { id: "fx", kind: "overlay", label: "Overlay" }],
    shots: [
      { id: "clip", track: "pic", duration: 1.018, content: { kind: "clip", asset: "a", in: 3 }, fidelity: "rough" },
      { id: "../hero", track: "pic", duration: 0.997, content: { kind: "coded", component: "scene.tsx#Title" }, fidelity: "final" },
      { id: "tail", track: "pic", duration: 1, content: { kind: "placeholder", description: "End" }, fidelity: "idea" },
      { id: "text", track: "fx", start: { kind: "scene-event", shot: "../hero", event: "open" }, duration: 0.251,
        content: { kind: "text", text: "Open" }, fidelity: "final" },
    ],
    notes: [],
  });
  events.mockClear();
  render.mockReset().mockImplementation(async ({ outputLocation, onProgress }) => {
    writeFileSync(outputLocation, "insert");
    onProgress({ progress: 0.5 });
    onProgress({ progress: 1 });
  });
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("timeline files with local rendered inserts", () => {
  it.each(["otio", "xml"] as const)("renders only the missing layers with frame-accurate alpha for %s", async (kind) => {
    const before = structuredClone(project);
    const progress: number[] = [];
    const path = await timelineFile("demo", { kind, bake: true, onProgress: (p) => progress.push(p) });
    const folder = dirname(path);
    expect(dirname(folder)).toBe(join(dir, "out"));
    expect(basename(path)).toBe(`timeline.${kind}`);
    expect(readdirSync(folder).sort()).toEqual(["0001.mov", "0002.mov", basename(path)]);
    expect(project).toEqual(before);
    expect(events).toHaveBeenCalledTimes(1);
    expect(render).toHaveBeenCalledTimes(2);
    expect(render.mock.calls[0]![0]).toMatchObject({
      outputLocation: join(folder, "0001.mov"), codec: "prores", proResProfile: "4444", imageFormat: "png",
      pixelFormat: "yuva444p10le", muted: true, frameRange: [31, 59],
      inputProps: { project, insertShot: "../hero", transparent: true, quality: "original", format: "land" },
    });
    expect(render.mock.calls[1]![0]).toMatchObject({
      outputLocation: join(folder, "0002.mov"), muted: true, frameRange: [37, 44],
      inputProps: { insertShot: "text", sceneEvents: { "../hero": [{ name: "open", t: 0.216 }] } },
    });
    expect(progress[0]).toBe(0);
    expect(progress.at(-1)).toBe(1);
    expect(progress).toEqual([...progress].sort((a, b) => a - b));
    const text = readFileSync(path, "utf8");
    expect(text).toContain("source.mp4");
    expect(text).toContain("0001.mov");
    expect(text).toContain("0002.mov");
    if (kind === "otio") {
      const [picture, overlay, audio] = JSON.parse(text).tracks.children;
      expect(picture.children[1].source_range.duration.value).toBe(29);
      expect(picture.children[2].OTIO_SCHEMA).toBe("Gap.1");
      expect(overlay.children[0].source_range.duration.value).toBe(37);
      expect(overlay.children[1].source_range.duration.value).toBe(8);
      expect(audio.children.filter((c: { OTIO_SCHEMA: string }) => c.OTIO_SCHEMA === "Clip.2")).toHaveLength(1);
    } else {
      expect(text).toContain("<start>31</start><end>60</end><in>0</in><out>29</out>");
      expect(text).toContain("<start>37</start><end>45</end><in>0</in><out>8</out>");
      expect(text.split("</video><audio><track>")[1]).not.toContain(".mov");
    }
  });

  it("keeps normal timelines at the original path without rendering or loading scenes", async () => {
    const path = await timelineFile("demo", { kind: "otio", bake: false });
    expect(path).toBe(join(dir, "out", "demo-land.otio"));
    expect(readFileSync(path, "utf8")).toContain("Designed: scene.tsx#Title");
    expect(render).not.toHaveBeenCalled();
    expect(events).not.toHaveBeenCalled();
  });

  it("rejects unresolved scene timing before creating output", async () => {
    project.shots[3]!.start = { kind: "scene-event", shot: "../hero", event: "unknown" };
    await expect(timelineFile("demo", { kind: "xml", bake: true })).rejects.toThrow(/unknown/);
    expect(readdirSync(dir)).toEqual([]);
    expect(render).not.toHaveBeenCalled();
  });

  it("cleans only the new folder if a later insert fails", async () => {
    const normal = await timelineFile("demo", { kind: "otio" });
    const prior = await timelineFile("demo", { kind: "otio", bake: true });
    const files = readdirSync(join(dir, "out")).sort();
    render.mockImplementation(async ({ outputLocation, inputProps }) => {
      writeFileSync(outputLocation, "partial");
      if (inputProps.insertShot === "text") throw new Error("render failed");
    });
    await expect(timelineFile("demo", { kind: "otio", bake: true })).rejects.toThrow(/render failed/);
    expect(readdirSync(join(dir, "out")).sort()).toEqual(files);
    expect(readFileSync(normal, "utf8")).toContain("Designed: scene.tsx#Title");
    expect(readFileSync(join(dirname(prior), "0001.mov"), "utf8")).toBe("insert");
  });
});
