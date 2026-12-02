import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sharp from "sharp";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { SCHEMA_VERSION, STAGE_IDS } from "@beatsheet/schema";

const root = mkdtempSync(join(tmpdir(), "beatsheet-sb-"));
let storyboardSheet: typeof import("../src/review.ts").storyboardSheet;
let compareFrames: typeof import("../src/review.ts").compareFrames;
let loadProject: typeof import("../src/store.ts").loadProject;

beforeAll(async () => {
  process.env.BEATSHEET_PROJECTS = join(root, "projects");
  const projDir = join(root, "projects", "sb-demo");
  mkdirSync(join(projDir, "footage"), { recursive: true });
  mkdirSync(join(projDir, "made"), { recursive: true });

  await sharp({ create: { width: 320, height: 180, channels: 3, background: { r: 22, g: 30, b: 42 } } })
    .jpeg()
    .toFile(join(projDir, "made", "b1.jpg"));
  await sharp({ create: { width: 320, height: 180, channels: 3, background: { r: 190, g: 140, b: 85 } } })
    .jpeg()
    .toFile(join(projDir, "made", "b2.jpg"));

  // Make two tiny videos (original + restyled version) to test shorthand compareFrames.
  execFileSync("ffmpeg", [
    "-v", "error", "-y",
    "-f", "lavfi", "-i", "color=c=#334455:s=320x180:r=15:d=3",
    "-c:v", "libx264", "-pix_fmt", "yuv420p", join(projDir, "footage", "raw.mp4"),
  ]);
  execFileSync("ffmpeg", [
    "-v", "error", "-y",
    "-f", "lavfi", "-i", "color=c=#aa7744:s=320x180:r=15:d=3",
    "-c:v", "libx264", "-pix_fmt", "yuv420p", join(projDir, "made", "ver.mp4"),
  ]);

  const doc = {
    schema: SCHEMA_VERSION,
    id: "sb-demo",
    title: "Storyboard Demo",
    sources: [
      { id: "footage", path: "footage" },
      { id: "made", path: "made" },
    ],
    brief: { goal: "storyboard and compare test" },
    assets: [
      { id: "b1", kind: "image", path: "b1.jpg", source: "made", width: 320, height: 180 },
      { id: "b2", kind: "image", path: "b2.jpg", source: "made", width: 320, height: 180 },
      { id: "raw", kind: "video", path: "raw.mp4", source: "footage", duration: 3, width: 320, height: 180, fps: 15 },
      { id: "ver", kind: "video", path: "ver.mp4", source: "made", duration: 3, width: 320, height: 180, fps: 15, version: { of: "raw", from: 0 } },
    ],
    cuts: [
      {
        id: "main",
        name: "Main",
        recipe: "film",
        spec: {},
        formats: [{ id: "wide", label: "16:9", width: 1920, height: 1080, fps: 30 }],
        stages: Object.fromEntries(STAGE_IDS.map((s) => [s, { status: "todo" }])),
        spine: "shots",
        tracks: [{ id: "pic", kind: "picture", label: "Picture" }],
        shots: [
          { id: "s1", track: "pic", fidelity: "board", label: "Hook", intent: "cat steps out", start: { kind: "time", t: 0 }, duration: 2.5, content: { kind: "generated", prompt: "cat on porch", take: "b1" } },
          { id: "s2", track: "pic", fidelity: "board", label: "Alley", start: { kind: "time", t: 2.5 }, duration: 3, content: { kind: "generated", prompt: "cat trots down alley", take: "b2" } },
          { id: "s3", track: "pic", fidelity: "idea", label: "Vault", start: { kind: "time", t: 5.5 }, duration: 2, content: { kind: "placeholder", description: "cat cracks the sardine vault" } },
        ],
        notes: [],
      },
    ],
  };
  writeFileSync(join(projDir, "project.json"), JSON.stringify(doc, null, 2));

  ({ storyboardSheet, compareFrames } = await import("../src/review.ts"));
  ({ loadProject } = await import("../src/store.ts"));
});

afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

describe("storyboard_sheet and compare_frames", () => {
  it("renders a 1-tile-per-shot numbered storyboard sheet across boards and placeholders", async () => {
    const sb = await storyboardSheet("sb-demo");
    expect(sb.count).toBe(3);
    expect(sb.totalShots).toBe(3);
    expect(existsSync(sb.file)).toBe(true);
    expect(sb.rows[0]).toContain("#1 s1 (Hook)");
    expect(sb.rows[2]).toContain("#3 s3 (Vault)");
    const meta = await sharp(sb.sheet).metadata();
    expect(meta.width).toBeGreaterThan(1000);
    expect(meta.height).toBeGreaterThan(240);
  });

  it("renders a stacked BEFORE | AFTER comparison sheet for clip versions and optionally registers an asset", async () => {
    const cmp = await compareFrames("sb-demo", {
      asset: "raw",
      version: "ver",
      times: [0.5, 1.5],
      saveAsset: true,
      title: "restyle-check",
    });
    expect(cmp.rows).toHaveLength(2);
    expect(cmp.rows[0]).toContain("BEFORE");
    expect(cmp.rows[0]).toContain("AFTER");
    expect(existsSync(cmp.file)).toBe(true);
    expect(cmp.assetId).toBeTruthy();
    const { project } = loadProject("sb-demo");
    expect(project.assets.some((a) => a.id === cmp.assetId && a.tags?.includes("before-after"))).toBe(true);
  });

  it("compares explicit image asset pairs with custom labels", async () => {
    const cmp = await compareFrames("sb-demo", {
      pairs: [{ label: "Max Pass", beforeAsset: "b1", afterAsset: "b2" }],
      beforeLabel: "PASS 1",
      afterLabel: "MAX PASS",
    });
    expect(cmp.rows).toHaveLength(1);
    expect(cmp.rows[0]).toContain("PASS 1");
    expect(cmp.rows[0]).toContain("MAX PASS");
  });
});
