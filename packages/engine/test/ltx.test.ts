import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { getDefaultEnvironment, StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { SCHEMA_VERSION, STAGE_IDS, type ProjectFile } from "@beatsheet/schema";
import sharp from "sharp";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const root = mkdtempSync(join(tmpdir(), "beatsheet-ltx-"));
const studioFetch = globalThis.fetch;
const dir = join(root, "projects", "demo");
process.env.BEATSHEET_PROJECTS = join(root, "projects");
process.env.BEATSHEET_HOME = root;
const queue = "https://mock.invalid";
process.env.BEATSHEET_FAL_REST = process.env.BEATSHEET_FAL_QUEUE = queue;
const account = vi.hoisted(() => ({ getSecret: vi.fn(async () => "test"), limit: undefined as number | undefined }));
vi.mock("../src/settings.ts", async (real) => ({
  ...await real<typeof import("../src/settings.ts")>(),
  getSecret: account.getSecret,
  readSettings: () => ({ services: {}, make: { limit: account.limit && { since: "2025-01-01", usd: account.limit } } }),
}));

const edit = {
  mode: "shot-edit" as const, prompt: "Turn the raincoat red.", from: 1, to: 2,
  keyframes: [{ asset: "coat", time: 1.5 }, { asset: "coat", time: 1.01 }],
};
const reframe = { mode: "reframe" as const, aspect: "9:16" as const, anchor: "top" as const, from: 0, to: 1 };
const requests: { url: string; input: Record<string, unknown> }[] = [];
const uploads: Buffer[] = [];
let error: string | undefined;
let failDownload = false;
let ltx: typeof import("../src/ltx.ts");
let make: typeof import("../src/make.ts");

beforeAll(async () => {
  mkdirSync(dir, { recursive: true });
  const source = join(dir, "source.mp4");
  const ffmpeg = (args: string[]) => execFileSync("ffmpeg", ["-v", "error", "-f", "lavfi", ...args]);
  ffmpeg(["-i", "testsrc2=s=320x180:r=24:d=3", "-f", "lavfi", "-i", "sine=frequency=440:duration=3", "-c:v", "libx264", "-c:a", "aac", source]);
  for (const [mode, size] of [["shot-edit", "320x180"], ["reframe", "720x1280"]])
    ffmpeg(["-i", `color=c=red:s=${size}:r=24:d=1`, "-c:v", "libx264", join(root, `${mode}.mp4`)]);
  await sharp({ create: { width: 640, height: 360, channels: 3, background: "red" } }).png().toFile(join(dir, "coat.png"));
  const doc: ProjectFile = {
    schema: SCHEMA_VERSION, id: "demo", title: "LTX", brief: { goal: "Edit" }, sources: [],
    turn: { who: "agent", since: "2025-01-01T00:00:00Z" },
    assets: [
      { id: "source", kind: "video", path: source, duration: 3, width: 320, height: 180, fps: 24 },
      { id: "large", kind: "video", path: "large.mp4", duration: 80, width: 3840, height: 2160, fps: 60 },
      { id: "coat", kind: "image", path: "coat.png", width: 640, height: 360 },
      { id: "square", kind: "image", path: "square.png", width: 512, height: 512 },
    ],
    cuts: [{
      id: "main", name: "Main", recipe: "montage", spec: {}, spine: "shots",
      stages: Object.fromEntries(STAGE_IDS.map((id) => [id, { status: "todo" }])) as ProjectFile["cuts"][number]["stages"],
      formats: [{ id: "wide", label: "16:9", width: 1920, height: 1080, fps: 24 }],
      tracks: [{ id: "main", kind: "picture", label: "Picture", locked: true }],
      shots: [{ id: "s1", track: "main", start: { kind: "time", t: 0 }, end: { kind: "time", t: 1 }, fidelity: "final", content: { kind: "clip", asset: "source" } }],
      notes: [],
    }],
  };
  writeFileSync(join(dir, "project.json"), JSON.stringify(doc));
  // Run the real fal adapter against an in-process stand-in. No network or keys.
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    if (!url.startsWith(queue)) throw new Error("Unexpected service");
    if (url.includes("/storage/upload/")) return Response.json({ upload_url: queue + "/upload", file_url: queue + "/media/" + uploads.length });
    if (url.endsWith("/upload")) {
      uploads.push(init!.body as Buffer);
      return new Response();
    }
    if (init?.method === "POST") {
      requests.push({ url, input: JSON.parse(String(init.body)) });
      return Response.json({ request_id: String(requests.length) });
    }
    if (url.endsWith("/status")) return Response.json({ status: "COMPLETED", error });
    if (url.includes("/requests/")) return Response.json({ video: { url: queue + "/result" } });
    if (url.endsWith("/result")) {
      if (failDownload) return new Response(null, { status: 503 });
      const mode = requests.at(-1)!.url.split("/").at(-1);
      return new Response(readFileSync(join(root, `${mode}.mp4`)));
    }
    throw new Error("Unexpected URL " + url);
  });
  ltx = await import("../src/ltx.ts");
  make = await import("../src/make.ts");
});

afterAll(() => {
  vi.unstubAllGlobals();
  rmSync(root, { recursive: true, force: true });
});

describe("LTX 2.5 clip edits", () => {
  it("keeps Studio requests in preview unless an explicit start matches the quoted edit", async () => {
    const { beatsheetHandler } = await import("../src/http.ts");
    const server = createServer(beatsheetHandler());
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as { port: number };
    const post = (fields = {}) => studioFetch(`http://127.0.0.1:${port}/api/projects/demo/ltx`, {
      method: "POST", headers: { "x-beatsheet": "1", "content-type": "application/json" },
      body: JSON.stringify({ asset: "source", ...reframe, ...fields }),
    });
    const submitted = requests.length;
    try {
      const preview = await (await post()).json();
      expect(preview).toMatchObject({ connected: false, usd: 0.1, quote: expect.any(String) });
      expect((await post({ preview: "false" })).status).toBe(400);
      expect((await post({ spendable: 500 })).status).toBe(400);
      expect((await post({ preview: false })).status).toBe(409);
      expect((await post({ preview: false, quote: preview.quote, anchor: "left" })).status).toBe(409);
      expect((await post({ preview: false, quote: preview.quote })).status).toBe(400);
      expect(requests).toHaveLength(submitted);
    } finally {
      server.close();
    }
  });

  it("exposes a no-write MCP preview by default, with source times resolved against the trimmed upload", async () => {
    const client = new Client({ name: "ltx-test", version: "1" });
    const before = readdirSync(dir);
    try {
      await client.connect(new StdioClientTransport({
        command: process.execPath, args: [join(import.meta.dirname, "../src/mcp.ts")],
        env: { ...getDefaultEnvironment(), BEATSHEET_HOME: root, BEATSHEET_WORKSPACE: root, HOME: root, USERPROFILE: root },
      }));
      const result = await client.callTool({ name: "ltx_clip", arguments: { project: "demo", asset: "source", ...edit } });
      const [{ text }] = result.content as [{ text: string }];
      expect(result.isError, text).toBeFalsy();
      expect(JSON.parse(text)).toMatchObject({
        usd: 0.12, frames: 24, fps: 24, limits: { maxFrames: 241 },
        keyframes: [{ time: 1.01, frame: 0, uploadTime: 0 }, { time: 1.5, frame: 12, uploadTime: 0.5 }],
      });
      expect(readdirSync(dir)).toEqual(before);
    } finally { await client.close(); }
  });

  it("uses input size to quote Shot Edit and target format to quote Reframe", () => {
    const plan = (opts: Parameters<typeof ltx.ltxPlan>[2]) => ltx.ltxPlan("demo", "large", opts);
    expect(plan({ ...edit, to: 6 })).toMatchObject({ usd: 0.60, input: { width: 1280, height: 720 }, frames: 150, fps: 30 });
    expect(plan({ ...edit, to: 6, resolution: "1080p" })).toMatchObject({ usd: 0.85, input: { width: 1920, height: 1080 } });
    expect(plan({ ...reframe, to: 5 })).toMatchObject({ usd: 0.50, output: { width: 720, height: 1280 } });
    expect(plan({ ...reframe, to: 5, aspect: "5:4", resolution: "1080p" })).toMatchObject({ usd: 1, output: { width: 1350, height: 1080 } });
    expect(plan({ ...edit, to: undefined }).frames).toEqual(241);
    expect(() => plan({ ...edit, to: 10 })).toThrow("241");
    expect(() => plan({ ...reframe, to: 61 })).toThrow("60 seconds");
    expect(() => plan({ ...edit, keyframes: [{ asset: "square", time: 1 }] })).toThrow("aspect");
    expect(() => plan({ ...edit, keyframes: [...edit.keyframes, { asset: "coat", time: 1 }] })).toThrow("distinct");
    expect(() => plan({ ...edit, keyframes: [{ asset: "coat", time: 2 }] })).toThrow("outside");
    expect(() => plan({ ...edit, keyframes: Array(11).fill(edit.keyframes[0]) })).toThrow();
    expect(() => plan({ ...edit, strength: 2 })).toThrow();
    expect(() => plan({ ...reframe, prompt: "ignored" })).toThrow("Reframe");
  });

  it("checks both spending limits before reading a credential or uploading", async () => {
    account.getSecret.mockClear();
    const start = uploads.length;
    await expect(ltx.ltxClip("demo", "source", { ...edit, spendable: 0.1 })).rejects.toThrow("this turn");
    account.limit = 0.05;
    await expect(ltx.ltxClip("demo", "source", edit)).rejects.toThrow("spending limit");
    account.limit = undefined;
    expect(account.getSecret).not.toHaveBeenCalled();
    expect(uploads).toHaveLength(start);
  });

  it("checks the budget again if it changes while preparing the clip", async () => {
    const submitted = requests.length;
    const spent = make.spentThisTurn("demo");
    try {
      await expect(ltx.ltxClip("demo", "source", {
        ...reframe, onProgress: () => { account.limit = 0.05; },
      })).rejects.toThrow("spending limit");
      expect(requests).toHaveLength(submitted);
      expect(make.spentThisTurn("demo")).toBe(spent);
    } finally {
      account.limit = undefined;
    }
  });

  it("sends only the selected silent frames and edited stills, and saves a version with source audio", async () => {
    const start = uploads.length;
    const spent = make.spentThisTurn("demo");
    const { asset } = await ltx.ltxClip("demo", "source", edit);
    expect(requests.at(-1)).toEqual({
      url: queue + "/lightricks/ltx-2.5/shot-edit",
      input: { video_url: queue + "/media/" + start, prompt: edit.prompt, effect_strength: 1,
        keyframes: [{ time: 0, image_url: queue + "/media/" + (start + 1) }, { time: 0.5, image_url: queue + "/media/" + (start + 2) }] },
    });
    expect(await sharp(uploads[start + 1]).metadata()).toMatchObject({ format: "png", width: 320, height: 180 });
    const uploaded = join(root, "upload.mp4");
    writeFileSync(uploaded, uploads[start]!);
    const { probe } = await import("../src/probe.ts");
    expect(await probe(uploaded)).toMatchObject({ duration: 1, hasAudio: false });
    expect(await probe(asset.path)).toMatchObject({ duration: 1, hasAudio: true });
    expect(asset).toMatchObject({ version: { of: "source", from: 1 }, provenance: { provider: "fal", op: "shot-edit", costUsd: 0.12, refs: ["source", "coat", "coat"] } });
    expect(make.spentThisTurn("demo") - spent).toBeCloseTo(0.12);
    const { loadProject } = await import("../src/store.ts");
    expect(loadProject("demo").project.shots[0]!.content).toEqual({ kind: "clip", asset: "source" });
  });

  it("resumes a failed download without resubmitting, uploading or charging twice", async () => {
    const start = uploads.length;
    const submitted = requests.length;
    const spent = make.spentThisTurn("demo");
    failDownload = true;
    await expect(ltx.ltxClip("demo", "source", reframe)).rejects.toThrow("download");
    failDownload = false;
    const { asset } = await ltx.ltxClip("demo", "source", { ...reframe, spendable: 0 });
    expect(requests).toHaveLength(submitted + 1);
    expect(requests.at(-1)).toEqual({
      url: queue + "/lightricks/ltx-2.5/reframe",
      input: { video_url: queue + "/media/" + start, aspect_ratio: "9:16", resolution: "720p", placement: { anchor: "top" } },
    });
    expect(uploads).toHaveLength(start + 1);
    expect(asset).toMatchObject({ width: 720, height: 1280, version: { of: "source", from: 0 } });
    expect(make.spentThisTurn("demo") - spent).toBeCloseTo(0.1);
  });

  it("releases the budget when the provider rejects the job", async () => {
    const spent = make.spentThisTurn("demo");
    error = "invalid input";
    await expect(ltx.ltxClip("demo", "source", reframe)).rejects.toThrow("invalid input");
    error = undefined;
    expect(make.spentThisTurn("demo")).toBe(spent);
  });
});
