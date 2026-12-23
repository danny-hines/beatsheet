import { describe, expect, it } from "vitest";
import {
  BlenderSceneProps, ProjectFile, SCHEMA_VERSION, STAGE_IDS, blenderSceneFromAssets, checkReferences, cutView,
  footageAssets, graphicFromShot, insertShowScene, isAssetReferenced, resolveTimeline, selectBlenderPlate, swapBlenderScreen,
  withCut, type Asset,
} from "../src/index.ts";

function setup() {
  const wide: Asset = {
    id: "wide", kind: "video", path: "wide.mp4", duration: 2, width: 1280, height: 720, tags: ["show-kit"],
    blender: {
      frames: 50, fps: 25, events: [{ name: "settle", t: 1.56 }],
      trackCorners: [{ t: 0, corners: [[0, 0], [1, .1], [.9, .8], [.1, 1]] }],
    },
  };
  const tall = { ...wide, id: "tall", path: "tall.mp4", width: 720, height: 1280 };
  const doc = ProjectFile.parse({
    schema: SCHEMA_VERSION, id: "arc", title: "Arc", brief: { goal: "Screen replacement" },
    assets: [wide, tall, { id: "still", kind: "image", path: "still.png" }, { id: "demo", kind: "video", path: "demo.mp4", duration: 3 }],
    cuts: [{
      id: "main", name: "Main", recipe: "film", spine: "shots", tracks: [{ id: "pic", kind: "picture", label: "Film" }], notes: [],
      formats: [{ id: "wide", label: "Wide", width: 1920, height: 1080, fps: 30 }, { id: "tall", label: "Tall", width: 1080, height: 1920, fps: 30 }],
      stages: Object.fromEntries(STAGE_IDS.map((s) => [s, { status: "todo" }])),
      shots: [{ id: "intro", track: "pic", duration: 8, fidelity: "final", content: { kind: "coded", component: "kit:Paper" } }],
    }],
  });
  const p = cutView(doc);
  const scene = blenderSceneFromAssets([wide, tall], "Arc");
  const at = { kind: "shot" as const, shot: "intro", offset: 1 };
  return { scene, doc, p, at, wide, tall };
}

describe("Blender show scenes", () => {
  it("resolves events in the shot clock in every format, including quantization and explicit overrides", () => {
    const { scene, p, at } = setup();
    const placed = insertShowScene(p, scene, at, "still");
    p.markers = [{ id: "sync", label: "Sync", at: { kind: "scene-event", shot: placed.id, event: "settle", quant: 10 } }];
    expect(resolveTimeline(p, "wide").markers[0]!.t).toBeCloseTo(2.6);
    placed.start = { ...at, offset: 2 };
    expect(resolveTimeline(p, "tall").markers[0]!.t).toBeCloseTo(3.6);
    const events = { [placed.id]: [{ name: "settle", t: .3 }] };
    expect(resolveTimeline(p, "wide", { sceneEvents: events }).markers[0]!.t).toBeCloseTo(2.3);
    if (placed.content.kind !== "coded") throw new Error();
    placed.content.props!.events = [{ name: "settle", t: "bad" }];
    const broken = resolveTimeline(p, "wide");
    expect(broken.markers[0]!.t).toBeNaN();
    expect(broken.diagnostics[0]?.message).toMatch(/no scene event/);
  });

  it("places a chosen event on an anchor and retains its offset when the anchor moves", () => {
    const { scene, p, at } = setup();
    const target = { ...at, offset: 3 };
    expect(() => insertShowScene(p, scene, target, "still", 0, "missing")).toThrow(/no event/);
    const shot = insertShowScene(p, scene, target, "still", 0, "settle");
    expect(shot.start).toMatchObject({ kind: "shot", shot: "intro", offset: 1.44 });
    p.shots[0]!.start = { kind: "time", t: 1 };
    p.markers = [{ id: "cue", label: "Cue", at: { kind: "scene-event", shot: shot.id, event: "settle" } }];
    expect(resolveTimeline(p, "wide").markers[0]!.t).toBeCloseTo(4);
  });

  it("keeps timing and tracking independent of screen swaps, and protects project media", () => {
    const { p, doc, scene, at } = setup();
    const shot = insertShowScene(p, scene, at, "still");
    swapBlenderScreen(p, shot.id, "demo", 1);
    expect(shot.start).toEqual(at);
    expect(shot.content).toMatchObject({ props: { plates: scene.props.plates, screen: "demo", from: 1 } });
    expect(scene.props.screen).toBeUndefined();
    expect(() => graphicFromShot(p, shot, "Oops")).toThrow(/show kit/);
    expect(footageAssets(p).map((a) => a.id)).toEqual(["still", "demo"]);
    const file = withCut(doc, p);
    expect(checkReferences(file)).toEqual([]);
    for (const id of ["wide", "tall", "demo"]) expect(isAssetReferenced(file, id)).toBe(true);
    file.assets = file.assets.filter((a) => a.id !== "tall");
    expect(checkReferences(file)[0]?.message).toMatch(/Missing Blender/);
  });

  it("can build a sequence by appending at the picture end without moving a fixed end or writing a circular anchor", () => {
    const { p, scene } = setup();
    const tail = insertShowScene(p, scene, { kind: "end" }, "still");
    expect(tail.start).toEqual({ kind: "shot", shot: "intro", edge: "end" });
    expect(tail.track).toBe("pic");
    expect(resolveTimeline(p, "tall").duration).toBe(10);
    p.end = { kind: "shot", shot: tail.id, edge: "end" };
    expect(() => insertShowScene(p, scene, { kind: "end" }, "still")).toThrow(/inside the cut/);
  });

  it("checks every plate, screen coverage, locks and incompatible cameras before mutation", () => {
    const { p, scene, at, wide, tall } = setup();
    expect(() => insertShowScene(p, scene, at)).toThrow(/recording/);
    expect(() => insertShowScene(p, { ...scene, duration: 3 }, at, "still")).toThrow(/outlasts/);
    expect(p.shots).toHaveLength(1);
    const shot = insertShowScene(p, scene, at, "still");
    expect(() => swapBlenderScreen(p, shot.id, "demo", 1.1)).toThrow(/recording/);
    p.tracks.find((t) => t.id === shot.track)!.locked = true;
    expect(() => swapBlenderScreen(p, shot.id, "demo")).toThrow(/Unlock/);
    expect(shot.content).toMatchObject({ props: { screen: "still" } });
    expect(() => blenderSceneFromAssets([wide, { ...tall, blender: { ...tall.blender!, events: [] } }], "Two")).toThrow(/matching/);
    expect(blenderSceneFromAssets([wide], "Trim", 1).props.events).toEqual([]);
    expect(selectBlenderPlate(scene.props.plates, 2160, 3840).asset).toBe("tall");
    expect(selectBlenderPlate(scene.props.plates, 1920, 1080).asset).toBe("wide");
    expect(BlenderSceneProps.safeParse({ plates: [{ ...scene.props.plates[0], trackCorners: [{ t: 0, corners: [[0,0],[1,1],[0,1],[1,0]] }] }] }).success).toBe(false);
  });
});
