import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { checkCut, compareTiming, cutView, describeTiming, ProjectFile, repairSection, resolveTimeline, sectionRepairs } from "../src/index.ts";

function example(id: string) {
  const file = new URL(`../../../examples/${id}/project.json`, import.meta.url);
  return cutView(ProjectFile.parse(JSON.parse(readFileSync(file, "utf8"))));
}

function renamedLisbon() {
  const p = example("lisbon-montage");
  p.assets.find((a) => a.kind === "music")!.sections!.find((s) => s.id === "drop")!.id = "chorus";
  return p;
}

function dinerCut() {
  const p = example("lisbon-montage");
  p.assets = [
    { id: "coast", kind: "video", path: "coast.mp4", duration: 5 },
    { id: "diner", kind: "video", path: "diner.mp4", duration: 5 },
    { id: "song", kind: "music", path: "song.mp3", duration: 5, sections: [
      { id: "intro", label: "Intro", start: 0 },
      { id: "early", label: "Early", start: 0.01 },
      { id: "verse", label: "Verse", start: 2 },
    ] },
  ];
  p.formats[0]!.fps = 30;
  p.music = { cues: [{ id: "cue", asset: "song", end: { kind: "time", t: 4 } }] };
  p.end = { kind: "time", t: 4 };
  p.shots = [
    { id: "coast", track: "pic", content: { kind: "clip", asset: "coast" }, fidelity: "rough" },
    { id: "diner", track: "pic", start: { kind: "time", t: 2 }, content: { kind: "clip", asset: "diner" }, fidelity: "rough" },
  ];
  p.notes = [];
  return p;
}

describe("resolved timing across formats", () => {
  it("reports source slips with unchanged timeline bounds for both clips and music", () => {
    const p = dinerCut();
    p.shots[1]!.content = { kind: "clip", asset: "diner", sync: { moment: 1, at: { kind: "shot", shot: "diner" } } };
    const after = structuredClone(p);
    after.shots[1]!.content = { kind: "clip", asset: "diner", sync: { moment: 1, at: { kind: "shot", shot: "diner", offset: 0.75 } } };
    const diff = compareTiming(p, after)[0]!;
    expect(diff.changed).toBe(true);
    expect(diff.shots[1]).toMatchObject({
      kind: "slipped", before: { start: 2, end: 4, source: 1 }, after: { start: 2, end: 4, source: 0.25 },
    });
    expect(describeTiming(diff)).toBe("1 shot slipped");
    after.music!.cues[0]!.from = 0.5;
    const both = compareTiming(p, after)[0]!;
    expect(both.cues[0]).toMatchObject({
      kind: "slipped", before: { start: 0, end: 4, source: 0 }, after: { start: 0, end: 4, source: 0.5 },
    });
    expect(describeTiming(both)).toBe("1 shot slipped, 1 music cue slipped");
  });

  it("compares a generated take from its implicit first frame and leaves text without source seconds", () => {
    const p = example("lisbon-montage");
    const after = structuredClone(p);
    const c = after.shots.find((s) => s.id === "s06")!.content;
    if (c.kind === "generated") c.in = 0.5;
    const diff = compareTiming(p, after)[0]!;
    expect(diff.shots.find((s) => s.id === "s06")).toMatchObject({ kind: "slipped", before: { source: 0 }, after: { source: 0.5 } });
    expect(diff.shots.find((s) => s.id === "t2")?.after).not.toHaveProperty("source");
  });

  it("flags missing scene events on either side even for pre-existing failures", () => {
    const p = dinerCut();
    const broken = structuredClone(p);
    broken.shots[1]!.content = { kind: "clip", asset: "diner", sync: { moment: 1, at: { kind: "scene-event", shot: "coast", event: "hit" } } };
    const diff = compareTiming(p, broken)[0]!;
    expect(diff.needsSceneEvents).toBe(true);
    expect(diff.shots[1]).toMatchObject({ kind: "unresolved", after: { source: null } });
    expect(compareTiming(broken, p)[0]?.needsSceneEvents).toBe(true);
    expect(compareTiming(broken, broken)[0]).toMatchObject({ changed: false, errors: [], needsSceneEvents: true });
    expect(describeTiming(compareTiming(broken, broken)[0]!)).toContain("preview");
    expect(compareTiming(p, p)[0]?.needsSceneEvents).toBeFalsy();
  });

  it("follows a longer line through Sparkade's wide cut while the vertical cut stays put", () => {
    const before = example("sparkade-social");
    before.shots.find((s) => s.id === "build")!.locked = true;
    const after = structuredClone(before);
    after.voice!.lines.find((l) => l.id === "question")!.duration += 1.25;
    const [wide, vertical] = compareTiming(before, after);
    expect(after.shots).toEqual(before.shots);
    expect(wide).toMatchObject({ id: "land", label: "16:9", changed: true, errors: [] });
    expect(wide!.beforeDuration).toBeCloseTo(98.786);
    expect(wide!.afterDuration).toBeCloseTo(100.036);
    const build = wide!.shots.find((s) => s.id === "build")!;
    expect(build).toMatchObject({ picture: true, locked: true, kind: "moved" });
    expect(build.before?.start).toBeCloseTo(22.679);
    expect(build.after?.start).toBeCloseTo(23.929);
    expect(wide!.shots.find((s) => s.id === "question")).toMatchObject({
      kind: "resized", before: { end: build.before?.start }, after: { end: build.after?.start },
    });
    expect(wide!.cues[1]).toMatchObject({ id: "a2", kind: "moved", before: { start: 93.02 }, after: { start: 94.27 } });
    expect(describeTiming(wide!)).toBe("13 shots moved, 1 music cue moved");
    expect(vertical).toMatchObject({ id: "port", changed: false, errors: [] });
    expect(vertical!.shots.every((s) => s.kind === "same" && s.id !== "build")).toBe(true);
    expect(describeTiming(vertical!)).toBe("Timing unchanged");
  });

  it("groups new broken anchors in Lisbon and keeps unresolved boundaries safe for JSON", () => {
    const before = example("lisbon-montage");
    const after = renamedLisbon();
    const diff = compareTiming(before, after)[0]!;
    expect(diff.errors).toHaveLength(1);
    expect(diff.errors[0]!.message).toContain('no music section "drop"');
    expect(diff.errors[0]!.where).toEqual(expect.arrayContaining(["cut end", "shot s06 end", "shot s07 start"]));
    expect(diff.afterDuration).toBeNull();
    expect(diff.shots.find((s) => s.id === "s07")).toMatchObject({ kind: "unresolved", after: { start: null, end: null } });
    expect(JSON.parse(JSON.stringify(diff))).toEqual(diff);
    expect(describeTiming(diff)).toBe("1 timing issue");
    expect(compareTiming(after, after)[0]).toMatchObject({ changed: false, errors: [] });
    expect(compareTiming(after, before)[0]!.shots.find((s) => s.id === "s07")!.kind).toBe("fixed");
  });

  it("matches IDs across additions, removals and format changes, including track locks", () => {
    const before = example("sparkade-social");
    before.tracks.find((t) => t.id === "pic")!.locked = true;
    const after = structuredClone(before);
    after.formats[1] = { ...after.formats[1]!, id: "new", label: "New format" };
    after.shots.find((s) => s.id === "build")!.id = "replacement";
    const diffs = compareTiming(before, after);
    expect(diffs.map((d) => [d.id, d.formatChange])).toEqual([["land", undefined], ["new", "added"], ["port", "removed"]]);
    expect(diffs[0]!.shots.find((s) => s.id === "build")).toMatchObject({ locked: true, kind: "removed", after: undefined });
    expect(diffs[0]!.shots.find((s) => s.id === "replacement")).toMatchObject({ locked: true, kind: "added", before: undefined });
    expect(diffs[1]!.beforeDuration).toBeNull();
    expect(diffs[2]!.afterDuration).toBeNull();
  });

  it("compares sound effects and bed tails on the formats where they play", () => {
    const before = example("sparkade-social");
    before.sfx = [
      { id: "hit", sound: "pop", at: { kind: "shot", shot: "build" }, only: ["land"] },
      { id: "bed", sound: "riser", type: "bed", at: { kind: "shot", shot: "hook" } },
    ];
    const after = structuredClone(before);
    after.voice!.lines.find((l) => l.id === "question")!.duration += 1.25;
    const [wide, vertical] = compareTiming(before, after);
    expect(wide!.sfx[0]).toMatchObject({ kind: "moved", before: { start: 22.679 }, after: { start: 23.929 } });
    expect(wide!.sfx[1]).toMatchObject({ kind: "resized", after: { end: wide!.afterDuration } });
    expect(vertical!.sfx).toMatchObject([{ id: "bed", kind: "same" }]);
  });
});

describe("music section repair", () => {
  it("rejects a zero-length shot and one whose ends round to the same frame in any format", () => {
    const p = dinerCut();
    p.shots[1]!.start = { kind: "section", section: "missing" };
    const options = () => sectionRepairs(p, "vertical")[0]?.options.map((o) => o.id);
    expect(options()).toEqual(["verse"]);
    expect(repairSection(p, "vertical", "missing", "intro")).toBe(p);
    p.formats[0]!.fps = 60;
    expect(options()).toEqual(["early", "verse"]);
    p.formats.push({ ...p.formats[0]!, id: "slow", fps: 24 });
    expect(options()).toEqual(["verse"]);
  });

  it("requires frames for music, sound beds and the cut but permits point effects", () => {
    const p = dinerCut();
    const options = () => sectionRepairs(p, "vertical")[0]?.options.map((o) => o.id);
    p.sfx = [{ id: "hit", sound: "pop", at: { kind: "section", section: "missing" } }];
    expect(options()).toEqual(["intro", "early", "verse"]);
    p.sfx = [{ id: "bed", sound: "riser", type: "bed", at: { kind: "time", t: 0.01 }, end: { kind: "section", section: "missing" } }];
    expect(options()).toEqual(["verse"]);
    delete p.sfx;
    p.music!.cues[0]!.end = { kind: "section", section: "missing", offset: 0.001 };
    expect(options()).toEqual(["verse"]);
    p.music!.cues[0]!.end = { kind: "time", t: 4 };
    p.end = { kind: "section", section: "missing", offset: 0.01 };
    p.shots = [];
    expect(options()).toEqual(["early", "verse"]);
  });

  it("offers only playing sections that restore the cut without reversing shots or exhausting their footage", () => {
    const original = example("lisbon-montage");
    const p = renamedLisbon();
    const snapshot = structuredClone(p);
    expect(sectionRepairs(original, "vertical")).toEqual([]);
    // Intro is before this cue. Build reverses a shot, and the later sections overrun the aerial take.
    expect(sectionRepairs(p, "vertical")).toEqual([{ missing: "drop", options: [{ id: "chorus", label: "Drop", count: 16 }] }]);
    const fixed = repairSection(p, "vertical", "drop", "chorus");
    expect(p).toEqual(snapshot);
    expect(fixed.assets).toBe(p.assets);
    expect(checkCut(fixed)).toEqual([]);
    expect(resolveTimeline(fixed, "vertical").diagnostics).toEqual([]);
    expect(compareTiming(original, fixed)[0]?.changed).toBe(false);
    expect(fixed.shots.find((s) => s.id === "s07")).toMatchObject({
      start: { kind: "section", section: "chorus", offset: -0.97 },
      content: { sync: { at: { kind: "section", section: "chorus" } } },
    });
    expect(fixed.shots.find((s) => s.id === "s08")?.content).toMatchObject({ sync: { at: { kind: "beat", from: "chorus", n: 2.5 } } });
    expect(fixed.music!.cues[0]?.end).toMatchObject({ kind: "beat", from: "chorus", unit: "bar", n: 8 });
    expect(repairSection(fixed, "vertical", "drop", "chorus")).toBe(fixed);
    expect(repairSection(p, "unknown", "drop", "chorus")).toBe(p);
    for (const invalid of ["intro", "build", "final", "bogus"]) expect(repairSection(p, "vertical", "drop", invalid)).toBe(p);
  });

  it("retargets cut and shot ends, markers, sound and envelope points while leaving review notes alone", () => {
    const p = renamedLisbon();
    p.end = { kind: "beat", from: "drop", unit: "bar", n: 8 };
    p.shots.find((s) => s.id === "s17")!.end = { ...p.end };
    p.markers = [{ id: "hit", label: "Jump", at: { kind: "section", section: "drop" } }];
    p.notes[0]!.target = { kind: "section", section: "drop" };
    p.sfx = [{
      id: "wind", type: "bed", sound: "riser",
      at: { kind: "section", section: "drop", offset: -1 },
      end: { kind: "beat", from: "drop", n: 3 },
      env: [{ at: { kind: "beat", from: "drop", n: 1 }, db: -3 }],
    }];
    const fixed = repairSection(p, "vertical", "drop", "chorus");
    expect(fixed.notes).toBe(p.notes);
    expect(fixed.notes[0]?.target).toEqual({ kind: "section", section: "drop" });
    expect(fixed.end).toEqual({ kind: "beat", from: "chorus", unit: "bar", n: 8 });
    expect(fixed.shots.find((s) => s.id === "s17")!.end).toEqual(fixed.end);
    expect(fixed.markers![0]?.at).toEqual({ kind: "section", section: "chorus" });
    expect(fixed.sfx![0]).toMatchObject({
      at: { section: "chorus", offset: -1 }, end: { from: "chorus", n: 3 }, env: [{ at: { from: "chorus", n: 1 }, db: -3 }],
    });
    expect(resolveTimeline(fixed, "vertical").diagnostics).toEqual([]);
  });

  it("rejects the whole edit if a lock protects either an anchor or a chained boundary", () => {
    const p = renamedLisbon();
    for (const item of [p.stages.structure, p.stages.assemble, p.stages.sound, p.tracks[0]!, ...p.shots.filter((s) => ["s06", "s07"].includes(s.id))]) {
      item.locked = true;
      expect(sectionRepairs(p, "vertical")).toEqual([]);
      expect(repairSection(p, "vertical", "drop", "chorus")).toBe(p);
      delete item.locked;
    }
    p.shots[0]!.locked = true; // unaffected
    expect(sectionRepairs(p, "vertical")).toHaveLength(1);
  });

  it("leaves a shared anchor alone if it works in another format or the target doesn't play there", () => {
    const p = renamedLisbon();
    p.formats.push({ ...p.formats[0]!, id: "other" });
    const cue = p.music!.cues[0]!;
    cue.only = ["vertical"];
    const otherMusic = structuredClone(p.assets.find((a) => a.kind === "music")!);
    otherMusic.id = "alternate";
    p.assets.push(otherMusic);
    p.music!.cues.push({ ...cue, asset: otherMusic.id, id: "other-cue", only: ["other"] });
    const section = otherMusic.sections!.find((s) => s.id === "chorus")!;
    for (const id of ["drop", "bridge"]) {
      section.id = id;
      expect(sectionRepairs(p, "vertical")).toEqual([]);
      expect(repairSection(p, "vertical", "drop", "chorus")).toBe(p);
    }
    section.id = "chorus";
    const fixed = repairSection(p, "vertical", "drop", "chorus");
    expect(resolveTimeline(fixed, "other").diagnostics).toEqual([]);
    expect(resolveTimeline(fixed, "vertical").diagnostics).toEqual([]);
  });
});
