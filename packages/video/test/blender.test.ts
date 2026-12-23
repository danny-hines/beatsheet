import { createElement, type CSSProperties, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { Project, STAGE_IDS, type BlenderPlate, type QuadCorners } from "@beatsheet/schema";
import { BeatsheetVideo, BrandPreview, KIT_PROPS } from "../src/index.ts";

const clock = vi.hoisted(() => ({ frame: 0, width: 1000, height: 500, player: false }));
vi.mock("@remotion/media", () => ({
  Video: ({ src, muted, trimBefore, objectFit }: { src: string; muted: boolean; trimBefore?: number; objectFit: string }) =>
    createElement("canvas", { "data-source": src, "data-muted": muted, "data-trim": trimBefore, "data-fit": objectFit }),
}));
vi.mock("remotion", async (importOriginal) => ({
  ...(await importOriginal<typeof import("remotion")>()),
  getRemotionEnvironment: () => ({ isPlayer: clock.player, isRendering: !clock.player }),
  useCurrentFrame: () => clock.frame,
  useVideoConfig: () => ({ width: clock.width, height: clock.height, fps: 30, durationInFrames: 90 }),
  AbsoluteFill: "div",
  Freeze: ({ frame, active, children }: { frame: number; active?: boolean; children: ReactNode }) => createElement("section", { "data-held": active ? frame : undefined }, children),
  Sequence: ({ children }: { children: ReactNode }) => children,
  Img: ({ src, style }: { src: string; style: CSSProperties }) => createElement("div", { "data-image": src, style }),
  OffthreadVideo: ({ src, muted, transparent, trimBefore, style }: { src: string; muted: boolean; transparent?: boolean; trimBefore?: number; style: CSSProperties }) =>
    createElement("div", { "data-video": src, "data-muted": muted, "data-alpha": transparent, "data-trim": trimBefore, style }),
}));

const quad = (x: number): QuadCorners => [[x, .25], [x + .5, .25], [x + .5, .75], [x, .75]];
const still: BlenderPlate = { asset: "still", width: 1000, height: 500, fps: 24, frames: 1, transparent: true };
const tall: BlenderPlate = { ...still, asset: "tall", width: 500, height: 1000 };
const video: BlenderPlate = { ...still, asset: "video", frames: 72, trackCorners: [{ t: 0, corners: quad(.25) }, { t: 1, corners: quad(.49) }] };
const base = Project.parse({
  title: "Demo", id: "demo", recipe: "story", brief: { goal: "Test" }, spine: "voice",
  formats: [{ id: "wide", width: 1000, height: 500, fps: 30, label: "2:1" }],
  stages: Object.fromEntries(STAGE_IDS.map((s) => [s, { status: "todo" }])),
  notes: [], tracks: [{ id: "pic", kind: "picture", label: "Picture" }],
  look: { grade: { warmth: .4 } },
  assets: [
    { id: "still", path: "still.png", kind: "image" },
    { id: "tall", path: "tall.png", kind: "image", blender: tall },
    { id: "video", path: "video.mov", kind: "video", duration: 3, blender: video },
    { id: "art", path: "art.png", kind: "image", width: 500, height: 250 },
    { id: "recording", path: "recording.mp4", kind: "video", duration: 3.5, width: 500, height: 250 },
  ],
  voice: { leadIn: 0, lines: [{ id: "a", text: "Demo", duration: 3, words: [{ w: "Demo", s: 0, e: 3 }] }] },
  shots: [{ id: "demo", track: "pic", duration: 3, fidelity: "final", content: { kind: "coded", component: "kit:BlenderScene" } }],
});

function preview(props: Record<string, unknown>, duration?: number) {
  return renderToStaticMarkup(createElement(BrandPreview, { project: base, component: "kit:BlenderScene", mediaBase: "/test", props, duration }));
}
function timeline(props: Record<string, unknown>, insertShot?: string) {
  const project = structuredClone(base);
  const c = project.shots[0]!.content;
  if (c.kind === "coded") c.props = props;
  return renderToStaticMarkup(createElement(BeatsheetVideo, { project, mediaBase: "/test", format: "wide", quality: "original", insertShot }));
}
function matrix(html: string) {
  return html.match(/matrix3d\(([^)]*)\)/)?.[1]?.split(",").map(Number);
}

describe("kit:BlenderScene", () => {
  beforeEach(() => { Object.assign(clock, { frame: 0, width: 1000, height: 500, player: false }); });

  it("uses the composition clock for both playing layers and the existing extractor for export", () => {
    const props = { plates: [video], screen: "recording", from: .5 };
    clock.player = true;
    for (const html of [preview(props), timeline(props)]) {
      expect(html.match(/<canvas/g)).toHaveLength(2);
      expect(html).toContain('data-fit="fill"');
      expect(html).toContain('data-trim="15" data-fit="cover"');
      expect(html).not.toContain("data-video=");
    }
    clock.player = false;
    expect(timeline(props).match(/data-video=/g)).toHaveLength(2);
  });

  it("selects the plate for the output's aspect and preserves transparent edges at rest", () => {
    expect(KIT_PROPS.BlenderScene).toContain("trackCorners");
    const props = { plates: [tall, still] };
    const start = preview(props);
    expect(start).toContain("/asset/still/original");
    expect(start).not.toMatch(/tall|filter:|background:|scale\(|matrix3d|data-beatsheet-error/);
    clock.frame = 88;
    expect(preview(props)).toBe(start);
    Object.assign(clock, { width: 500, height: 1000 });
    expect(preview(props)).toContain("/asset/tall/image");
    expect(timeline(props)).toContain("/asset/tall/original");
  });

  it("contains and clips both layers together, even in an unmatched square canvas", () => {
    Object.assign(clock, { width: 900, height: 900 });
    const props = { plates: [{ ...still, trackCorners: [{ t: 0, corners: quad(.25) }] }], screen: "art", radius: 36, glare: 0 };
    const html = preview(props);
    expect(html).toContain("left:0;top:225px;width:900px;height:450px;overflow:hidden");
    expect(preview({ plates: [still], fit: "cover" })).toContain("left:-450px;top:0;width:1800px;height:900px;overflow:hidden");
    expect(html).toContain("border-radius:36px");
    expect(html).not.toMatch(/gradient|box-shadow|NaN|Infinity/);
    // 500 x 250 artwork covers the central 450 x 225 pixels in the contained plate.
    expect(matrix(html)).toEqual([.9, 0, 0, 0, 0, .9, 0, 0, 0, 0, 1, 0, 225, 112.5, 0, 1]);
    Object.assign(clock, { width: 1600, height: 500 });
    expect(preview(props)).toContain("left:300px;top:0;width:1000px;height:500px");
    expect(matrix(preview({ ...props, screenWidth: 250, screenHeight: 125 }))?.[0]).toBe(2);
  });

  it("tracks actual 24 fps plate frames in a 30 fps cut and trims only the muted replacement", () => {
    const props = { plates: [video], screen: "recording", from: .5 };
    const html = preview(props);
    expect(html).toContain('/asset/video/proxy" data-muted="true" data-alpha="true"');
    expect(html).toContain('/asset/recording/proxy" data-muted="true" data-trim="15"');
    expect(html.match(/data-trim/g)).toHaveLength(1);
    expect(matrix(html)?.[12]).toBe(250);
    clock.frame = 1;
    expect(matrix(preview(props))).toEqual(matrix(html));
    clock.frame = 2;
    expect(matrix(preview(props))?.[12]).toBe(260);
    clock.frame = 89;
    const output = timeline(props);
    expect(output).toContain('/asset/video/original" data-muted="true" data-alpha="true"');
    expect(output).toContain("/asset/recording/original");
    expect(matrix(output)?.[12]).toBe(490);
  });

  it("keeps a replacement's proportions when its aspect differs from the glass", () => {
    const plate = { ...still, surface: { object: "Display", width: 1, height: 2 }, trackCorners: [{ t: 0, corners: quad(.25) }] };
    const html = preview({ plates: [plate], screen: "art" });
    expect(html).toContain("width:125px;height:250px");
    expect(html).toContain("object-fit:cover");
    expect(preview({ plates: [plate], screen: "art", screenHeight: 800 })).toContain("width:400px;height:800px");
  });

  it("allows a bare preview before binding a slot, but flags incomplete or invalid shots", () => {
    expect(preview({ plates: [video] })).toContain("/asset/video/proxy");
    expect(timeline({ plates: [video] })).toContain('data-beatsheet-error="scene"');
    expect(() => timeline({ plates: [video] }, "demo")).toThrow(/screen/);
    expect(preview({ plates: [] })).toContain('data-beatsheet-error="scene"');
    expect(preview({ plates: [{ ...still, asset: "lost" }] })).toContain("Missing Blender render");
    expect(preview({ plates: [still], screen: "art" })).toContain("no screen");
    expect(preview({ plates: [video], screen: "missing" })).toContain("recording");
    expect(preview({ plates: [video], screen: "recording", from: .6 })).toContain("3.60");
  });

  it("validates exact scene length without stretching a recording into an extra frame, and holds its last one through an outgoing transition", () => {
    const props = { plates: [{ ...video, frames: 49 }], screen: "art" };
    expect(preview(props, 49 / 24)).toContain("/asset/video/proxy");
    expect(preview(props, 62 / 30)).toContain("outlasts");
    clock.frame = 90;
    const held = timeline({ plates: [video], screen: "art" });
    expect(held).toContain("/asset/video/original");
    expect(held).toMatch(/data-held="\d+"/);
    expect(held).not.toContain("ends before");
  });
});
