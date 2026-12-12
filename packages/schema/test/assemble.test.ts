import { describe, expect, it } from "vitest";
import lisbon from "../../../examples/lisbon-montage/project.json" with { type: "json" };
import { autoAssemble, checkCut, cutView, Project, ProjectFile, resolveAnchor, resolveTimeline, SCHEMA_VERSION, STAGE_IDS, type ShotContent } from "../src/index.ts";

const make = () =>
  Project.parse({
    schema: SCHEMA_VERSION,
    id: "trip",
    title: "Beach trip",
    recipe: "montage",
    brief: { goal: "reel" },
    spec: { targetLength: 30 },
    formats: [{ id: "vertical", label: "9:16", width: 1080, height: 1920, fps: 30 }],
    stages: Object.fromEntries(STAGE_IDS.map((s) => [s, { status: "todo" }])),
    spine: "music",
    assets: [
      {
        id: "song", kind: "music", path: "song.mp3", duration: 120,
        grid: { bpm: 120, downbeat: 0, beatsPerBar: 4 },
        sections: [
          { id: "intro", label: "Intro", start: 0, level: "low" },
          { id: "build", label: "Build", start: 16, level: "mid" },
          { id: "drop", label: "Drop", start: 32, level: "high" },
          { id: "outro", label: "Outro", start: 64, level: "low" },
        ],
      },
      ...[0, 1, 2, 3, 4, 5].map((i) => ({ id: `v${i}`, kind: "video" as const, path: `v${i}.mp4`, duration: 14, width: 1920, height: 1080, capturedAt: `2026-07-04T1${i}:00:00` })),
      { id: "p1", kind: "image" as const, path: "p1.jpg", width: 3000, height: 4000, capturedAt: "2026-07-04T10:30:00" },
      { id: "bad", kind: "video" as const, path: "bad.mp4", duration: 10, rating: -1, capturedAt: "2026-07-04T09:00:00" },
    ],
    tracks: [],
    shots: [],
    notes: [{ id: "n1", text: "x", status: "queued", target: { kind: "shot", shot: "old" }, at: 3, author: "you", createdAt: "2026-07-05" }],
  });

describe("autoAssemble", () => {
  const { project, summary } = autoAssemble(make());
  const tl = resolveTimeline(project);

  it("starts 8 bars before the drop and runs the target length on a bar", () => {
    expect(project.music!.cues[0]!.from).toBe(16);
    expect(tl.duration).toBe(30);
    expect(tl.sections.find((s) => s.id === "drop")!.start).toBe(16);
    expect(summary[0]).toContain("15 bars");
  });

  it("cuts every bar in the build and every two beats in the drop", () => {
    const pics = tl.shots.filter((s) => s.track === "pic");
    const starts = pics.map((s) => s.start);
    expect(starts.slice(0, 9)).toEqual([0, 2, 4, 6, 8, 10, 12, 14, 16]);
    expect(starts.slice(8, 12)).toEqual([16, 17, 18, 19]);
    expect(pics.at(-1)!.end).toBe(30);
    expect(tl.diagnostics).toEqual([]);
  });

  it("uses footage in the order it was shot, never rejected clips, reframing landscape for vertical", () => {
    const clips = project.shots.filter((s) => s.content.kind === "clip").map((s) => (s.content.kind === "clip" ? s.content.asset : ""));
    expect(clips).not.toContain("bad");
    expect(clips[0]).toBe("v0");
    expect(clips.indexOf("p1")).toBeGreaterThan(clips.indexOf("v0"));
    const v = project.shots.find((s) => s.content.kind === "clip" && s.content.asset.startsWith("v"))!;
    expect(v.content.kind === "clip" && v.content.reframe?.vertical).toBeTruthy();
  });

  it("adds a title, keeps references valid and re-points notes on removed shots", () => {
    expect(project.shots.find((s) => s.id === "t1")!.content).toMatchObject({ kind: "text", text: "Beach trip" });
    expect(checkCut(project)).toEqual([]);
    expect(project.notes[0]!.target).toEqual({ kind: "time", t: 3 });
  });

  it("cuts to the cut's own song when the project has several", () => {
    const p = make();
    const other = { ...p.assets[0]!, id: "other", label: "Other", duration: 90 };
    p.assets.push(other);
    p.music = { cues: [{ id: "m1", asset: "other" }] };
    expect(autoAssemble(p).project.music!.cues[0]!.asset).toBe("other");
    expect(autoAssemble(p, { music: "song" }).project.music!.cues[0]!.asset).toBe("song");
  });
});

describe("selecting footage for the music", () => {
  it("lands Lisbon's takeoff on the drop, includes the surf, opens wide and ends with friends", () => {
    const input = cutView(ProjectFile.parse(lisbon), "main");
    const { project, summary } = autoAssemble(input);
    const tl = resolveTimeline(project);
    const clips = project.shots.filter((s) => s.content.kind === "clip").map((s) => s.content as Extract<ShotContent, { kind: "clip" }>);
    const drop = tl.sections.find((s) => s.id === "drop")!.start;
    const jump = project.shots.find((s) => s.content.kind === "clip" && s.content.asset === "cliff-jump")!;
    const r = tl.shots.find((s) => s.id === jump.id)!;
    expect(jump.content).toMatchObject({ sync: { moment: "jump", at: { kind: "beat", from: "drop", n: 0 } } });
    expect(r.start).toBeLessThan(drop);
    expect(resolveAnchor(project, { kind: "moment", shot: jump.id, moment: "jump" })).toBeCloseTo(drop, 3);
    expect(clips[0]?.asset).toBe("rooftop-sunrise");
    expect(clips.at(-1)?.asset).toBe("viewpoint-us");
    expect(clips.map((c) => c.sync?.moment).filter(Boolean).sort()).toEqual(["jump", "laugh", "pass", "wipeout"]);
    expect(new Set(clips.map((c) => c.asset)).size).toBe(clips.length);
    expect(summary.join(" ")).toMatch(/highlights.*4 moments on beats.*Leaves the rock/);
    expect(project.notes[0]!.target).toEqual({ kind: "shot", shot: jump.id });
    expect(project.notes[2]!.target).toEqual({ kind: "time", t: 12 });
    expect(tl.diagnostics).toEqual([]);
    expect(checkCut(project)).toEqual([]);
    expect(autoAssemble(input)).toEqual({ project, summary });
  });

  it("finds the only highlight 58s into a minute of footage and avoids replaying it", () => {
    const p = make();
    const camera = p.assets[1]!;
    camera.duration = 60;
    camera.moments = [{ id: "catch", label: "Catch", t: 58, score: 1 }];
    p.assets = [p.assets[0]!, camera];
    const { project } = autoAssemble(p, { targetLength: 8 });
    const tl = resolveTimeline(project);
    const pics = tl.shots.filter((s) => s.track === "pic");
    const drop = tl.sections.find((s) => s.id === "drop")!.start;
    expect(drop).toBe(4);
    const ranges = pics.map((r) => ({ start: r.sourceIn!, end: r.sourceIn! + r.end - r.start })).sort((a, b) => a.start - b.start);
    expect(ranges.filter((r) => r.start <= 58 && r.end > 58)).toHaveLength(1);
    expect(ranges.every((r, i) => r.start >= (ranges[i - 1]?.end ?? 0) && r.end <= 60)).toBe(true);
    const target = pics.find((r) => r.start <= drop && r.end > drop)!;
    expect(resolveAnchor(project, { kind: "moment", shot: target.id, moment: "catch" })).toBe(drop);
    expect(tl.diagnostics).toEqual([]);
  });

  it("follows a named subject on the action when cropping, and leaves an ambiguous group centered", () => {
    const p = make();
    const camera = p.assets[1]!;
    camera.moments = [{ id: "wave", label: "Zoë waves", t: 7, score: 1 }];
    camera.subjects = [
      { id: "zoe", kind: "person", label: "Zoe", samples: [[6.5, 0.7, 0.1, 0.2, 0.8], [7.5, 0.8, 0.1, 0.2, 0.8]] },
      { id: "ana", kind: "person", label: "Ana", samples: [[6.5, 0.1, 0.1, 0.2, 0.8], [7.5, 0.1, 0.1, 0.2, 0.8]] },
    ];
    const crop = () => {
      const { project } = autoAssemble(p, { targetLength: 8 });
      const c = project.shots.find((s) => s.content.kind === "clip" && s.content.sync?.moment === "wave")!.content;
      return c.kind === "clip" && c.reframe?.vertical;
    };
    expect(crop()).toMatchObject({ follow: "zoe", x: 0.85 });
    camera.moments[0]!.label = "Ana and Zoë wave";
    expect(crop()).toEqual({ x: 0.5, y: 0.5, zoom: 1 });
  });

  it("prefers a beat-safe moment over an impossible sync and never leaves the source", () => {
    const p = make();
    const camera = p.assets[1]!;
    camera.duration = 12;
    camera.moments = [
      { id: "wild", label: "Bad log", t: 32, score: 1 },
      { id: "wave", label: "Too close to the end", t: 11.99, score: 1 },
      { id: "dive", label: "Room for the splash", t: 8, score: 0.9 },
    ];
    const { project } = autoAssemble(p, { targetLength: 8 });
    expect(project.shots.find((s) => s.content.kind === "clip" && s.content.asset === camera.id)?.content)
      .toMatchObject({ sync: { moment: "dive" } });
    const tl = resolveTimeline(project);
    for (const r of tl.shots) {
      const shot = project.shots.find((s) => s.id === r.id)!;
      const c = shot.content;
      if (c.kind !== "clip") continue;
      const a = p.assets.find((asset) => asset.id === c.asset)!;
      if (a.kind !== "video") continue;
      expect(r.sourceIn).toBeGreaterThanOrEqual(0);
      expect(r.sourceIn! + (r.end - r.start) * (c.speed ?? 1)).toBeLessThanOrEqual(a.duration! + 1e-6);
    }
  });

  it("uses the brief and ratings to break ties, and always honors an explicit story order", () => {
    const p = make();
    p.brief.goal = "A birthday party in the garden";
    p.assets = p.assets.slice(0, 5);
    p.assets[1]!.rating = 1;
    p.assets[2]!.rating = 5;
    p.assets[3]!.rating = 5;
    p.assets[3]!.tags = ["garden", "birthday"];
    p.assets[4]!.rating = 2;
    const opts = { targetLength: 4, startSection: "build", title: false as const };
    const ids = (project: Project) => project.shots.map((s) => s.content.kind === "clip" && s.content.asset);
    expect(ids(autoAssemble(p, opts).project)).toEqual(["v1", "v2"]);
    expect(ids(autoAssemble(p, { ...opts, include: ["v3", "v0"], strategy: "highlights" }).project)).toEqual(["v3", "v0"]);
    expect(ids(autoAssemble(p, { ...opts, strategy: "chronological" }).project)).toEqual(["v1", "v3"]);
  });

  it("uses the track's own meter and permits a song that ends exactly at the cut", () => {
    const p = make();
    p.assets[0]!.grid!.beatsPerBar = 3;
    p.assets[0]!.duration = 6;
    p.assets[0]!.sections = [];
    const { project } = autoAssemble(p, { beatsPerCut: { mid: 3 } });
    const tl = resolveTimeline(project);
    expect(tl.shots.map((r) => r.start)).toEqual([0, 1.5, 3, 4.5]);
    expect(tl.duration).toBe(6);
    expect(tl.diagnostics).toEqual([]);
    expect(() => autoAssemble(p, { beatsPerCut: { mid: 0 } })).toThrow(/positive/);
  });

  it("refuses to overwrite locked shots, tracks or stages, leaving the original unchanged", () => {
    const p = autoAssemble(make()).project;
    const locked = p.shots[0]!;
    locked.locked = true;
    const original = structuredClone(p);
    expect(() => autoAssemble(p, { include: ["v0"] })).toThrow(/locked s01/);
    expect(p).toEqual(original);
    delete locked.locked;
    p.tracks[1]!.locked = true;
    expect(() => autoAssemble(p)).toThrow(/locked txt/);
    delete p.tracks[1]!.locked;
    p.stages.structure.locked = true;
    expect(() => autoAssemble(p)).toThrow(/locked structure/);
  });
});
