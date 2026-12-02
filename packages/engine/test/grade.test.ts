import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sharp from "sharp";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { SCHEMA_VERSION, STAGE_IDS } from "@beatsheet/schema";

const root = mkdtempSync(join(tmpdir(), "beatsheet-grade-"));
let matchGrade: typeof import("../src/grade.ts").matchGrade;
let measureImageTone: typeof import("../src/grade.ts").measureImageTone;
let buildContinuitySheet: typeof import("../src/review.ts").buildContinuitySheet;
let loadProject: typeof import("../src/store.ts").loadProject;

/** Builds a synthetic multi-band RGB image (5 horizontal tonal bands matching realistic exposure spread). */
async function writeBandedPng(file: string, bands: [number, [number, number, number]][], width = 160, height = 100): Promise<void> {
  const buf = Buffer.alloc(width * height * 3);
  let row = 0;
  for (let b = 0; b < bands.length; b++) {
    const [share, [r, g, bl]] = bands[b]!;
    const endRow = b === bands.length - 1 ? height : Math.min(height, row + Math.round(share * height));
    for (let y = row; y < endRow; y++) {
      for (let x = 0; x < width; x++) {
        const i = (y * width + x) * 3;
        buf[i] = r;
        buf[i + 1] = g;
        buf[i + 2] = bl;
      }
    }
    row = endRow;
  }
  await sharp(buf, { raw: { width, height, channels: 3 } }).png().toFile(file);
}

beforeAll(async () => {
  process.env.BEATSHEET_PROJECTS = join(root, "projects");
  const projDir = join(root, "projects", "grade-demo");
  mkdirSync(join(projDir, "footage"), { recursive: true });
  mkdirSync(join(projDir, "made"), { recursive: true });

  // Reference real footage still: deep warm shadows (p05 ~ 18), warm midtones, crisp highlights.
  await writeBandedPng(join(projDir, "footage", "ref-camera.png"), [
    [0.10, [18, 16, 14]],
    [0.15, [48, 42, 34]],
    [0.40, [126, 114, 96]],
    [0.25, [186, 174, 152]],
    [0.10, [226, 218, 204]],
  ]);

  // Target AI/CG take: milky lifted cool shadows (p05 ~ 50), cool midtones, flat highlights.
  await writeBandedPng(join(projDir, "made", "cg-take.png"), [
    [0.10, [44, 50, 62]],
    [0.15, [70, 78, 92]],
    [0.40, [118, 128, 146]],
    [0.25, [158, 168, 184]],
    [0.10, [188, 196, 208]],
  ]);

  const doc = {
    schema: SCHEMA_VERSION,
    id: "grade-demo",
    title: "Grade Demo",
    sources: [
      { id: "footage", path: "footage" },
      { id: "made", path: "made" },
    ],
    brief: { goal: "hybrid continuity test" },
    assets: [
      { id: "cam1", kind: "image", path: "ref-camera.png", source: "footage", width: 160, height: 100 },
      { id: "gen1", kind: "image", path: "cg-take.png", source: "made", width: 160, height: 100 },
    ],
    cuts: [
      {
        id: "main",
        name: "Main",
        recipe: "story",
        spec: {},
        formats: [{ id: "wide", label: "16:9", width: 1920, height: 1080, fps: 30 }],
        stages: Object.fromEntries(STAGE_IDS.map((s) => [s, { status: "todo" }])),
        spine: "shots",
        tracks: [{ id: "pic", kind: "picture", label: "Picture" }],
        shots: [
          {
            id: "s1",
            track: "pic",
            fidelity: "rough",
            label: "Camera A",
            start: { kind: "time", t: 0 },
            duration: 3,
            content: { kind: "clip", asset: "cam1" },
          },
          {
            id: "s2",
            track: "pic",
            fidelity: "rough",
            label: "CG shot",
            start: { kind: "time", t: 3 },
            duration: 3,
            content: { kind: "generated", prompt: "3D product reveal", take: "gen1" },
          },
        ],
        notes: [],
      },
    ],
  };
  writeFileSync(join(projDir, "project.json"), JSON.stringify(doc, null, 2));

  ({ matchGrade, measureImageTone } = await import("../src/grade.ts"));
  ({ buildContinuitySheet } = await import("../src/review.ts"));
  ({ loadProject } = await import("../src/store.ts"));
});

afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

describe("engine quantitative grade matching", () => {
  it("measures tonal percentiles accurately from image files", async () => {
    const camTone = await measureImageTone(join(root, "projects", "grade-demo", "footage", "ref-camera.png"));
    const cgTone = await measureImageTone(join(root, "projects", "grade-demo", "made", "cg-take.png"));
    expect(camTone.luma.p05).toBeLessThan(22);
    expect(cgTone.luma.p05).toBeGreaterThan(45);
    expect(camTone.warmth).toBeGreaterThan(0);
    expect(cgTone.warmth).toBeLessThan(0);
  });

  it("matches a milky CG shot to camera footage, saves grade & 3-panel sheet, and is idempotent on re-run", async () => {
    const preview = await matchGrade("grade-demo", {
      targetShot: "s2",
      referenceShot: "s1",
      strength: 1,
      apply: false,
    });
    expect(preview.applied).toBe(false);
    expect(loadProject("grade-demo").project.shots.find((s) => s.id === "s2")?.content).not.toHaveProperty("grade");

    const first = await matchGrade("grade-demo", {
      targetShot: "s2",
      referenceShot: "s1",
      strength: 1,
      apply: true,
    });
    expect(first.applied).toBe(true);
    expect(first.after.luma.p05).toBeLessThan(30);
    expect(first.after.warmth).toBeGreaterThan(first.before.warmth + 0.03);
    expect(first.table).toContain("Black floor (p05)");
    expect(existsSync(first.sheetFile)).toBe(true);
    expect(first.sheetUrl).toBe("/media/grade-demo/grade/s2-to-s1.jpg");

    const meta = await sharp(first.sheet).metadata();
    // 3 panels wide (420*3 + 10*4 = 1300) x (38 + 236 + 20 = 294)
    expect(meta.width).toBe(1300);
    expect(meta.height).toBe(294);

    // Persisted in project.json
    const savedShot = loadProject("grade-demo").project.shots.find((s) => s.id === "s2");
    expect(savedShot?.content.kind === "generated" && savedShot.content.grade).toEqual(first.grade);

    // Re-running match_grade strips targetShot.content.grade before measuring -> exact idempotency!
    const second = await matchGrade("grade-demo", {
      targetShot: "s2",
      referenceShot: "s1",
      strength: 1,
      apply: true,
    });
    expect(second.before.luma.p05).toBeCloseTo(first.before.luma.p05, 1);
    expect(second.grade).toEqual(first.grade);
  });

  it("flags lifted CG black floors across a hybrid clip -> generated cut in buildContinuitySheet", async () => {
    // Build a tiny 2-second MP4: 0..1s deep camera frame, 1..2s milky CG frame.
    const work = join(root, "cont-work");
    mkdirSync(work, { recursive: true });
    const refPng = join(root, "projects", "grade-demo", "footage", "ref-camera.png");
    const cgPng = join(root, "projects", "grade-demo", "made", "cg-take.png");
    const vid = join(work, "hybrid.mp4");
    execFileSync("ffmpeg", [
      "-v", "error", "-y",
      "-loop", "1", "-t", "1", "-i", refPng,
      "-loop", "1", "-t", "1", "-i", cgPng,
      "-filter_complex", "[0:v][1:v]concat=n=2:v=1:a=0,format=yuv420p[v]",
      "-map", "[v]", "-r", "24", vid,
    ]);

    const res = await buildContinuitySheet(
      vid,
      [
        {
          from: "s1",
          to: "s2",
          cutAt: 1,
          outAt: 0.85,
          inAt: 1.15,
          sharedPlaces: [],
          sharedCast: [],
          hybrid: true,
          kinds: ["clip", "generated"],
        },
      ],
      { from: 0, vertical: false, dir: work },
    );

    expect(res.checks.some((c) => c.id === "continuity-lighting" && c.status === "WARN")).toBe(true);
    expect(res.checks[0]?.detail).toContain("black floor lifted");
    expect(res.rows[0]).toContain("hybrid: clip → generated");
    expect(res.rows[0]).toContain("p05");
  });
});
