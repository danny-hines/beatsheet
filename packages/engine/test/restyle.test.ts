import { execFileSync } from "node:child_process";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sharp from "sharp";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { restylePromptFor, SCHEMA_VERSION, STAGE_IDS } from "@beatsheet/schema";
import { cameraLine } from "../src/fal.ts";

vi.mock("../src/settings.ts", async (importOriginal) => {
  const real = await importOriginal<typeof import("../src/settings.ts")>();
  return {
    ...real,
    getSecret: async (id: string) => (id === "tein" ? "test-tein-key" : undefined),
    readSettings: () => ({ services: { tein: { addedAt: "2026-10-28", detail: "test" } }, checks: {} }),
  };
});

const root = mkdtempSync(join(tmpdir(), "beatsheet-restyle-"));
const fakeClip = join(root, "source.mp4");
const fakeResult = join(root, "restyled.mp4");
let teinCalls: { path: string; body?: Record<string, unknown> }[] = [];

const teinServer = createServer((req: IncomingMessage, res: ServerResponse) => {
  const chunks: Buffer[] = [];
  req.on("data", (c) => chunks.push(c));
  req.on("end", () => {
    const url = req.url ?? "";
    const port = (teinServer.address() as { port: number }).port;
    if (url === "/v1/uploads" && req.method === "POST") {
      teinCalls.push({ path: url });
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ url: `http://127.0.0.1:${port}/files/${teinCalls.length}` }));
      return;
    }
    if (url === "/v1/generate" && req.method === "POST") {
      const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>;
      teinCalls.push({ path: url, body });
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ id: `job-restyle-${teinCalls.length}` }));
      return;
    }
    if (url.startsWith("/v1/jobs/job-restyle-")) {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          status: "succeeded",
          data: [{ url: `http://127.0.0.1:${port}/download/restyled.mp4` }],
          usage: { cost: 0.35 },
        }),
      );
      return;
    }
    if (url === "/download/restyled.mp4") {
      res.writeHead(200, { "content-type": "video/mp4" });
      res.end(readFileSync(fakeResult));
      return;
    }
    res.writeHead(404).end();
  });
});

let restylePlan: typeof import("../src/restyle.ts").restylePlan;
let restyleClip: typeof import("../src/restyle.ts").restyleClip;
let driveJobs: typeof import("../src/make.ts").driveJobs;
let listJobs: typeof import("../src/make.ts").listJobs;
let loadProject: typeof import("../src/store.ts").loadProject;
let assetPath: typeof import("../src/paths.ts").assetPath;

beforeAll(async () => {
  await new Promise<void>((resolve) => teinServer.listen(0, "127.0.0.1", resolve));
  const port = (teinServer.address() as { port: number }).port;
  process.env.BEATSHEET_PROJECTS = join(root, "projects");
  process.env.BEATSHEET_HOME = join(root, "home");
  process.env.BEATSHEET_TEIN = `http://127.0.0.1:${port}/v1`;
  process.env.BEATSHEET_MAKE_POLL_MS = "25";

  execFileSync("ffmpeg", [
    "-v", "error", "-y",
    "-f", "lavfi", "-i", "color=c=#334455:s=720x576:r=24:d=4",
    "-f", "lavfi", "-i", "sine=frequency=440:duration=4",
    "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", fakeClip,
  ]);
  execFileSync("ffmpeg", [
    "-v", "error", "-y",
    "-f", "lavfi", "-i", "color=c=#aa6633:s=720x576:r=24:d=4",
    "-c:v", "libx264", "-pix_fmt", "yuv420p", "-an", fakeResult,
  ]);

  ({ restylePlan, restyleClip } = await import("../src/restyle.ts"));
  ({ driveJobs, listJobs } = await import("../src/make.ts"));
  ({ loadProject } = await import("../src/store.ts"));
  ({ assetPath } = await import("../src/paths.ts"));

  const projDir = join(root, "projects", "restyle-demo");
  mkdirSync(join(projDir, "footage"), { recursive: true });
  writeFileSync(join(projDir, "footage", "raw-clip.mp4"), readFileSync(fakeClip));
  await sharp({ create: { width: 128, height: 128, channels: 3, background: { r: 24, g: 38, b: 54 } } })
    .png()
    .toFile(join(projDir, "footage", "loft-plate.png"));
  await sharp({ create: { width: 128, height: 128, channels: 3, background: { r: 210, g: 180, b: 140 } } })
    .png()
    .toFile(join(projDir, "footage", "steel-cup.png"));

  const doc = {
    schema: SCHEMA_VERSION,
    id: "restyle-demo",
    title: "Restyle Demo",
    sources: [{ id: "footage", path: "footage" }],
    brief: { goal: "restyle raw phone clip" },
    look: {
      cinematography: {
        camera: "ARRI Alexa Mini LF",
        lens: "35mm Cooke anamorphic",
        lighting: "moody twilight window key",
      },
    },
    assets: [
      { id: "clip1", kind: "video", path: "raw-clip.mp4", source: "footage", duration: 4, width: 720, height: 576, fps: 24 },
      { id: "plate1", kind: "image", path: "loft-plate.png", source: "footage", width: 128, height: 128 },
      { id: "prop1", kind: "image", path: "steel-cup.png", source: "footage", width: 128, height: 128 },
    ],
    cuts: [
      {
        id: "main",
        name: "Main",
        recipe: "film",
        spec: {},
        formats: [{ id: "wide", label: "16:9", width: 1920, height: 1080, fps: 24 }],
        stages: Object.fromEntries(STAGE_IDS.map((s) => [s, { status: "todo" }])),
        spine: "shots",
        tracks: [{ id: "pic", kind: "picture", label: "Picture" }],
        shots: [
          { id: "s1", track: "pic", fidelity: "rough", start: { kind: "time", t: 0 }, duration: 4, content: { kind: "clip", asset: "clip1" } },
        ],
        notes: [],
      },
    ],
  };
  writeFileSync(join(projDir, "project.json"), JSON.stringify(doc, null, 2));
});

afterAll(() => {
  teinServer.close();
  rmSync(root, { recursive: true, force: true });
});

describe("live-footage restyling (restyle_clip)", () => {
  it("builds a deterministic restyle prompt and cameraLine conditioning instruction", () => {
    const prompt = restylePromptFor({
      location: "rain-streaked concrete loft",
      wardrobe: "dark wool overcoat",
      props: "replace the paper cup with a brushed steel espresso tumbler",
    });
    expect(prompt).toContain("Preserve the exact performer's face");
    expect(prompt).toContain("Location & background: rain-streaked concrete loft.");
    expect(prompt).toContain("Wardrobe & clothing: dark wool overcoat.");
    expect(prompt).toContain("Held props & objects: replace the paper cup with a brushed steel espresso tumbler.");
    expect(cameraLine({ url: "http://example/v.mp4", blockout: false, kind: "restyle" }, "@Video1")).toContain(
      "source live-action clip to restyle",
    );
  });

  it("validates restyle options and rejects empty restyles or non-image references", () => {
    expect(() => restylePlan("restyle-demo", "clip1", {})).toThrow(/Specify at least one restyle change/);
    expect(() => restylePlan("restyle-demo", "clip1", { locationRef: "clip1" })).toThrow(/pass an image asset/);
    const plan = restylePlan("restyle-demo", "clip1", {
      location: "concrete loft at dusk",
      locationRef: "plate1",
      propRefs: ["prop1"],
      count: 2,
    });
    expect(plan.refs).toEqual(["plate1", "prop1"]);
    expect(plan.ask.cameraKind).toBe("restyle");
    expect(plan.prompt).toContain("ARRI Alexa Mini LF");
    expect(plan.count).toBe(2);
    expect(plan.choices.auto).toBeTruthy();
  });

  it("restyles a clip via Seedance 2.5, muxes original audio back, and saves a tagged clip version", async () => {
    teinCalls = [];
    const started = restyleClip("restyle-demo", "clip1", {
      from: 0,
      to: 4,
      location: "warm concrete loft",
      props: "brushed steel tumbler",
      locationRef: "plate1",
      propRefs: ["prop1"],
      use: true,
    });
    expect(started.jobs).toHaveLength(1);
    const jobId = started.jobs[0]!.id;

    // Poll until job completes.
    for (let i = 0; i < 60; i++) {
      await driveJobs("restyle-demo");
      const j = listJobs("restyle-demo").find((x) => x.id === jobId);
      if (j?.status === "done" || j?.status === "failed") break;
      await new Promise((r) => setTimeout(r, 35));
    }

    const done = listJobs("restyle-demo").find((x) => x.id === jobId);
    expect(done?.status).toBe("done");
    expect(done?.asset).toBeTruthy();

    const genReq = teinCalls.find((c) => c.path === "/v1/generate");
    expect(String(genReq?.body?.prompt ?? "")).toContain("source live-action clip to restyle");

    const { project, dir } = loadProject("restyle-demo");
    const ver = project.assets.find((a) => a.id === done?.asset);
    expect(ver?.version).toMatchObject({ of: "clip1", from: 0 });
    expect(ver?.tags).toContain("restyle");

    // Verify shot s1 adopted the restyled version when use: true.
    const s1 = project.shots.find((s) => s.id === "s1");
    expect(s1?.content.kind === "clip" && s1.content.version).toBe(ver?.id);

    // Verify audio stream from original clip was re-muxed into the silent model output.
    const outFile = assetPath(project, dir, ver!);
    expect(existsSync(outFile)).toBe(true);
    const probe = execFileSync("ffprobe", [
      "-v", "error", "-select_streams", "a", "-show_entries", "stream=codec_type", "-of", "csv=p=0", outFile,
    ], { encoding: "utf8" }).trim();
    expect(probe).toBe("audio");
  });
});
