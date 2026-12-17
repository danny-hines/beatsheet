import { describe, expect, it } from "vitest";
import { exportLanes, Project, resolveTimeline, SCHEMA_VERSION, STAGE_IDS, timelineInserts, timelinePreflight, toOtio, toXmeml, type ProjectInput } from "../src/index.ts";

const make = (over: Partial<ProjectInput> = {}): Project =>
  Project.parse({
    schema: SCHEMA_VERSION,
    id: "t",
    title: "Bread",
    recipe: "story",
    brief: { goal: "test" },
    formats: [{ id: "land", label: "16:9", width: 1920, height: 1080, fps: 30 }],
    stages: Object.fromEntries(STAGE_IDS.map((s) => [s, { status: "todo" }])),
    spine: "shots",
    assets: [
      { id: "a", kind: "video", path: "a.mp4", duration: 20, fps: 30, width: 1920, height: 1080 },
      { id: "song", kind: "music", path: "song.mp3", duration: 60 },
    ],
    tracks: [
      { id: "pic", kind: "picture", label: "Picture" },
      { id: "txt", kind: "text", label: "Text" },
    ],
    shots: [
      { id: "s1", track: "pic", duration: 2, content: { kind: "clip", asset: "a", in: 5 }, fidelity: "rough" },
      { id: "s2", track: "pic", duration: 1, content: { kind: "coded", component: "kit:Title" }, fidelity: "final" },
      { id: "s3", track: "pic", duration: 2, content: { kind: "clip", asset: "a", in: 10, speed: 2 }, fidelity: "rough" },
      { id: "t1", track: "txt", start: { kind: "time", t: 0 }, duration: 1, content: { kind: "text", text: "Hi" }, fidelity: "final" },
    ],
    music: { cues: [{ id: "m1", asset: "song", from: 30 }] },
    notes: [],
    ...over,
  });
const files = (p: Project) => (id: string) => {
  const a = p.assets.find((x) => x.id === id);
  return a ? { path: `C:\\Footage\\${a.path}`, duration: a.duration, fps: a.fps, width: a.width, height: a.height, audio: true } : undefined;
};

describe("the cut as a timeline for another editor", () => {
  it("plans only visible insert frames in the selected format and clips overlaps for OTIO", () => {
    const p = make({
      formats: [...make().formats, { id: "port", label: "9:16", width: 1080, height: 1920, fps: 30 }],
      tracks: [...make().tracks, { id: "hidden", kind: "overlay", label: "Hidden", hidden: true }],
      shots: [
        make().shots[0]!,
        { id: "covered", track: "pic", start: { kind: "shot", shot: "s1" }, duration: 1, content: { kind: "text", text: "A" }, fidelity: "final" },
        { id: "partial", track: "pic", start: { kind: "shot", shot: "s1", offset: 1 }, duration: 4, content: { kind: "coded", component: "test" }, fidelity: "final" },
        { id: "hidden", track: "hidden", duration: 1, content: { kind: "text", text: "B" }, fidelity: "final" },
        { id: "other", track: "pic", duration: 1, content: { kind: "text", text: "C" }, fidelity: "final", only: ["port"] },
        make().shots[3]!,
      ],
      end: { kind: "shot", shot: "s1", edge: "end", offset: 1 },
    });
    const tl = resolveTimeline(p, "land");
    expect(timelineInserts(p, tl, "xml")).toEqual([{ id: "covered", start: 0, end: 1 }, { id: "partial", start: 1, end: 3 }]);
    expect(timelineInserts(p, tl, "otio")).toEqual([{ id: "partial", start: 2, end: 3 }]);
    const inserts = new Map([
      ["partial", { path: "insert.mov", start: 2, end: 3 }],
      ["s1", { path: "wrong.mov", start: 0, end: 2 }],
    ]);
    const lanes = exportLanes(p, tl, files(p), () => undefined, inserts);
    expect(lanes[0]!.items[0]!.file!.path).toMatch(/a\.mp4$/);
    expect(lanes[0]!.items[2]).toMatchObject({ file: { path: "insert.mov" }, from: 0, start: 2, end: 3 });
    expect(lanes.find((l) => l.name === "Clip sound")?.items).toHaveLength(1);
  });

  it("distinguishes designed shots, text tracks and missing media for the selected format", () => {
    const p = make({
      formats: [...make().formats, { id: "port", label: "9:16", width: 1080, height: 1920, fps: 30 }],
      tracks: [...make().tracks, { id: "fx", kind: "overlay", label: "Effects" }],
      shots: [
        ...make().shots,
        { id: "g", track: "pic", duration: 2, content: { kind: "generated", prompt: "", take: "a" }, fidelity: "rough" },
        { id: "idea", track: "pic", duration: 1, content: { kind: "placeholder", description: "" }, fidelity: "idea", only: ["port"] },
        { id: "pending", track: "fx", duration: 1, content: { kind: "generated", prompt: "" }, fidelity: "board", only: ["port"] },
        { id: "missing", track: "fx", duration: 1, content: { kind: "clip", asset: "unknown" }, fidelity: "rough", only: ["port"] },
        { id: "title", track: "fx", duration: 1, content: { kind: "text", text: "End" }, fidelity: "final" },
      ],
      captions: {},
      sfx: [{ id: "pop", at: { kind: "shot", shot: "g" }, sound: "pop", only: ["port"] }],
    });
    expect(timelinePreflight(p, resolveTimeline(p, "land"))).toEqual({
      picture: { total: 4, otio: 3, xml: 3 }, overlay: { total: 1, otio: 0, xml: 0 },
      render: 2, missing: 0, invalid: 0, titles: 1, captions: true, sfx: 0,
    });
    expect(timelinePreflight(p, resolveTimeline(p, "port"))).toEqual({
      picture: { total: 5, otio: 3, xml: 3 }, overlay: { total: 3, otio: 0, xml: 0 },
      render: 2, missing: 3, invalid: 0, titles: 1, captions: true, sfx: 1,
    });
  });

  it("warns when all picture shots need rendering, even with a file-backed overlay", () => {
    const p = make({
      tracks: [...make().tracks, { id: "fx", kind: "overlay", label: "Effects" }],
      shots: [
        { id: "scene", track: "pic", duration: 3, content: { kind: "coded", component: "kit:Title" }, fidelity: "final" },
        { id: "logo", track: "fx", duration: 3, content: { kind: "clip", asset: "a" }, fidelity: "final" },
      ],
    });
    expect(timelinePreflight(p, resolveTimeline(p))).toMatchObject({
      picture: { total: 1, otio: 0, xml: 0 }, overlay: { total: 1, otio: 1, xml: 1 },
      render: 1, missing: 0, invalid: 0,
    });
    expect(timelinePreflight(p, resolveTimeline(p), true)).toMatchObject({
      picture: { total: 1, otio: 1, xml: 1 }, overlay: { total: 1, otio: 1, xml: 1 },
      render: 0, missing: 0, invalid: 0,
    });
  });

  it("matches the two writers when clips overlap and timing fails", () => {
    const p = make({
      shots: [
        { id: "first", track: "pic", duration: 4, content: { kind: "clip", asset: "a" }, fidelity: "rough" },
        { id: "covered", track: "pic", start: { kind: "shot", shot: "first" }, duration: 2, content: { kind: "clip", asset: "a" }, fidelity: "rough" },
        { id: "bad", track: "pic", start: { kind: "shot", shot: "unknown" }, duration: 1, content: { kind: "clip", asset: "a" }, fidelity: "rough" },
      ],
    });
    const tl = resolveTimeline(p);
    const { picture, invalid } = timelinePreflight(p, tl);
    expect(picture).toEqual({ total: 3, otio: 1, xml: 2 });
    expect(invalid).toBe(1);
    const lanes = exportLanes(p, tl, files(p), () => undefined).filter((lane) => lane.kind === "video");
    expect(toOtio(p.title, lanes, tl.duration, 30).match(/"Clip\.2"/g)).toHaveLength(picture.otio);
    expect(toXmeml(p.title, lanes, tl.duration, p.formats[0]!).match(/<clipitem /g)).toHaveLength(picture.xml);
  });

  it("lays footage out as clips of their files, anything else as named gaps, then the sound", () => {
    const p = make();
    const lanes = exportLanes(p, resolveTimeline(p), files(p), () => undefined);
    expect(lanes.map((l) => `${l.kind}:${l.name}:${l.items.length}`)).toEqual(["video:Picture:3", "audio:Clip sound:2", "audio:Music:1"]);
    expect(lanes[0]!.items[1]).toMatchObject({ name: "s2", start: 2, end: 3, note: "Designed: kit:Title" });
    expect(lanes[0]!.items[2]).toMatchObject({ from: 10, speed: 2 });
  });

  it("writes OpenTimelineIO, with gaps where there's nothing and a speed change as a time warp", () => {
    const p = make();
    const tl = resolveTimeline(p);
    const otio = JSON.parse(toOtio("Bread", exportLanes(p, tl, files(p), () => undefined), tl.duration, 30));
    const video = otio.tracks.children[0];
    expect(video.kind).toBe("Video");
    expect(video.children.map((c: { OTIO_SCHEMA: string }) => c.OTIO_SCHEMA)).toEqual(["Clip.2", "Gap.1", "Clip.2", "Gap.1"]);
    const first = video.children[0];
    expect(first.source_range.start_time).toEqual({ OTIO_SCHEMA: "RationalTime.1", rate: 30, value: 150 });
    expect(first.media_references.DEFAULT_MEDIA.target_url).toBe("file:///C:/Footage/a.mp4");
    expect(video.children[2].effects[0]).toMatchObject({ OTIO_SCHEMA: "LinearTimeWarp.1", time_scalar: 2 });
    // The music track starts 30 s into the song.
    expect(otio.tracks.children[2].children[0].source_range.start_time.value).toBe(900);
  });

  it("writes Final Cut Pro 7 XML that Premiere reads, each file described once", () => {
    const p = make();
    const tl = resolveTimeline(p);
    const xml = toXmeml("Bread", exportLanes(p, tl, files(p), () => undefined), tl.duration, { fps: 30, width: 1920, height: 1080 });
    expect(xml.startsWith('<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE xmeml>')).toBe(true);
    expect(xml).toContain("<clipitem id=\"clip-1\"><name>s1</name><rate><timebase>30</timebase><ntsc>FALSE</ntsc></rate><start>0</start><end>60</end><in>150</in><out>210</out>");
    expect(xml.match(/<file id="file-1">/g)).toHaveLength(1);
    expect(xml).toContain('<file id="file-1"/>');
    expect(xml).toContain("<pathurl>file:///C:/Footage/a.mp4</pathurl>");
    expect(xml).toContain("<value>200</value>");
  });
});
