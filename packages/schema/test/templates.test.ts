import { describe, expect, it } from "vitest";
import {
  checkReferences, cutView, ProjectFile, resolveTimeline, saveTemplate, SCHEMA_VERSION, STAGE_IDS, templateSlots, useTemplate, withCut,
} from "../src/index.ts";

const project = () => ProjectFile.parse({
  schema: SCHEMA_VERSION, id: "p", title: "Daily reel", brief: { goal: "reel" },
  assets: [
    { id: "a", kind: "video", path: "a.mov", duration: 12, moments: [{ id: "jump", label: "Jump", t: 3 }] },
    { id: "b", kind: "video", path: "b.mov", duration: 9 },
    { id: "short", kind: "video", path: "short.mov", duration: 8.99 },
    { id: "unknown", kind: "video", path: "unknown.mov" },
    { id: "one", kind: "image", path: "one.png" },
    { id: "two", kind: "image", path: "two.png" },
    { id: "song", kind: "music", path: "song.mp3", duration: 10, grid: { bpm: 120, downbeat: 0 } },
  ],
  cuts: [{
    id: "main", name: "Main", recipe: "montage", spine: "music",
    formats: [
      { id: "wide", label: "16:9", width: 1920, height: 1080, fps: 30 },
      { id: "tall", label: "9:16", width: 1080, height: 1920, fps: 30 },
    ],
    stages: Object.fromEntries(STAGE_IDS.map((s) => [s, { status: "todo" }])),
    tracks: [{ id: "pic", kind: "picture", label: "Picture" }, { id: "txt", kind: "text", label: "Titles" }],
    shots: [
      { id: "hero", track: "pic", label: "Hero", start: { kind: "beat", n: 2 }, fidelity: "final",
        content: { kind: "clip", asset: "a", in: 2, speed: 2, grade: { warmth: 0.1 }, reframe: { tall: { x: 0.4, y: 0.6 } } } },
      { id: "photo", track: "pic", only: ["wide"], start: { kind: "beat", n: 6 }, content: { kind: "clip", asset: "one" }, fidelity: "final" },
      { id: "outro", track: "pic", start: { kind: "beat", n: 8 }, content: { kind: "coded", component: "kit:Title" },
        transition: { kind: "dissolve" }, fidelity: "final" },
      { id: "title", track: "txt", start: { kind: "shot", shot: "hero" }, duration: 2, content: { kind: "text", text: "Friday", style: "title-bold" }, fidelity: "final" },
    ],
    music: { cues: [{ id: "m", asset: "song" }] },
    sfx: [{ id: "pop", sound: "pop", at: { kind: "shot", shot: "title", edge: "end" } }],
    notes: [{ id: "n", text: "Keep this", status: "open", target: { kind: "shot", shot: "hero" }, author: "you", createdAt: "2026-10-24" }],
  }],
});

describe("project cut templates", () => {
  it("measures source time in all formats, including the dissolve after the longer version", () => {
    // Wide plays from 1–3s. Tall runs through 4s and under the next half-second: 2s trim + 3.5s × 2.
    expect(templateSlots(cutView(project()))).toEqual([
      { id: "hero", label: "Hero", kind: "video", value: "a", minDuration: 9 },
      { id: "photo", label: "photo", kind: "image", value: "one" },
      { id: "title", label: "title", kind: "text", value: "Friday" },
    ]);
  });

  it("persists a separate snapshot across a cut edit and a file round trip", () => {
    const f = project();
    const slots = ["hero", "photo", "title"];
    const saved = saveTemplate(f, "main", "  Daily  ", slots);
    slots.pop();
    expect(f.templates).toBeUndefined();
    const view = cutView(saved);
    expect(view).not.toHaveProperty("templates");
    view.shots[0]!.content = { kind: "text", text: "Edited later" };
    const file = ProjectFile.parse(JSON.parse(JSON.stringify(withCut(saved, view))));
    const t = file.templates![0]!;
    expect(t).toMatchObject({ id: "daily", name: "Daily", slots: ["hero", "photo", "title"], source: { notes: [] } });
    expect(t.source.shots[0]!.content).toMatchObject({ kind: "clip", asset: "a" });
    expect(file.cuts[0]!.notes).toHaveLength(1);

    const { file: next, cut } = useTemplate(file, "daily", " Main ", { hero: "b", photo: "two", title: "Saturday" });
    expect(cut).toMatchObject({ id: "main-2", name: "Main", origin: { by: "you", from: "main" }, notes: [] });
    const expected = project().cuts[0]!;
    Object.assign(expected.shots[0]!.content, { asset: "b" });
    Object.assign(expected.shots[1]!.content, { asset: "two" });
    Object.assign(expected.shots[3]!.content, { text: "Saturday" });
    expect(cut).toEqual({ ...expected, id: cut.id, origin: cut.origin, notes: [] });
    expect(file.cuts).toHaveLength(1);
    expect(next.cuts[0]!.shots[0]!.content).toEqual({ kind: "text", text: "Edited later" });
    expect(checkReferences(next)).toEqual([]);
    for (const fmt of cut.formats) {
      expect(resolveTimeline(cutView(next, cut.id), fmt.id)).toEqual(resolveTimeline(cutView(project()), fmt.id));
    }
    cut.shots[0]!.label = "New label";
    expect(t.source.shots[0]!.label).toBe("Hero");
  });

  it("allows the original values and repeated uses without overwriting an existing cut or template", () => {
    const first = saveTemplate(project(), "main", "Daily", ["hero"]);
    const second = saveTemplate(first, "main", "Daily!", ["title"]);
    expect(second.templates!.map((t) => t.id)).toEqual(["daily", "daily-2"]);
    const next = useTemplate(second, "daily", "Main", { hero: "a" });
    expect(useTemplate(next.file, "daily", "Main", { hero: "a" }).cut.id).toBe("main-3");
    // Removing the source cut still leaves the snapshot usable, even if its id gets reused.
    const afterRemoval = { ...next.file, cuts: [next.cut] };
    expect(useTemplate(afterRemoval, "daily", "Main", { hero: "a" }).cut.origin?.from).toBeUndefined();
  });

  it("excludes locked, subject-dependent, retimed and synced shots, including another cue's moment target", () => {
    const p = cutView(project());
    p.tracks[1]!.locked = true;
    p.shots[1]!.locked = true;
    p.sfx![0]!.at = { kind: "moment", shot: "hero", moment: "jump" };
    expect(templateSlots(p)).toEqual([]);
    p.sfx = [];
    for (const extra of [
      { sync: { moment: "jump", at: { kind: "beat", n: 2 } } }, { reframe: { tall: { follow: "person" } } },
      { effects: [{ kind: "blur", subject: "person" }] }, { version: "v" }, { ramp: { to: 2 } }, { freeze: true }, { trail: 1 },
    ]) {
      p.shots[0]!.content = { kind: "clip", asset: "a" };
      Object.assign(p.shots[0]!.content, extra);
      expect(templateSlots(p)).toEqual([]);
    }
    const unlocked = cutView(project());
    unlocked.stages.assemble.locked = true;
    expect(templateSlots(unlocked)).toEqual([]);
    unlocked.stages.assemble.locked = false;
    unlocked.stages.structure.locked = true;
    unlocked.stages.sound.locked = true;
    expect(templateSlots(unlocked).map((s) => s.id)).toEqual(["photo"]);
  });

  it("rejects unknown slots, bad names, missing inputs and incompatible media without writing a cut", () => {
    const f = project();
    expect(() => saveTemplate(f, "unknown", "Daily", ["title"])).toThrow(/No cut/);
    expect(() => saveTemplate(f, "main", "  ", ["title"])).toThrow(/Name/);
    for (const ids of [[], ["hero", "hero"], ["outro"], ["unknown"]]) expect(() => saveTemplate(f, "main", "Daily", ids)).toThrow();
    const file = saveTemplate(f, "main", "Daily", ["hero", "title"]);
    const use = (values: Record<string, string>) => useTemplate(file, "daily", "New", values);
    expect(() => use({ hero: "b" })).toThrow(/title/);
    expect(() => use({ hero: "b", title: " " })).toThrow(/title/);
    expect(() => use({ hero: "b", title: "Hi", photo: "two" })).toThrow(/photo/);
    for (const hero of ["missing", "two", "song", "unknown", "short"]) expect(() => use({ hero, title: "Hi" })).toThrow(/Hero/);
    expect(file.cuts).toHaveLength(1);
    expect(file.templates![0]!.source.shots[0]!.content).toMatchObject({ asset: "a" });
  });

  it("rechecks slot eligibility and shared references when reusing a saved template", () => {
    const file = saveTemplate(project(), "main", "Daily", ["hero"]);
    const use = () => useTemplate(file, "daily", "New", { hero: "b" });
    const t = file.templates![0]!;
    t.source.markers = [{ id: "jump", label: "Jump", at: { kind: "moment", shot: "hero", moment: "jump" } }];
    expect(use).toThrow(/hero/);
    t.source.markers = [];
    file.assets = file.assets.filter((a) => a.id !== "one");
    expect(use).toThrow(/unknown asset "one"/);
  });
});
