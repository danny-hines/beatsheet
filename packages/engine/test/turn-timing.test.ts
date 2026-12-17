import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { SCHEMA_VERSION, STAGE_IDS, type Cut } from "@beatsheet/schema";

const root = mkdtempSync(join(tmpdir(), "beatsheet-turn-timing-"));
vi.stubEnv("BEATSHEET_PROJECTS", join(root, "projects"));
vi.stubEnv("BEATSHEET_HOME", join(root, "home"));
const { agentsTurn, beatsheetHandler, createProject, loadFile, updateProject, yourTurn } = await import("../src/index.ts");

const server = createServer(beatsheetHandler());
let url: string;
let version: string;
let previous: string;

beforeAll(async () => {
  const { version: initial } = createProject("trip", {
    schema: SCHEMA_VERSION,
    id: "trip",
    title: "Trip",
    sources: [],
    brief: { goal: "A title card" },
    assets: [],
    cuts: ["main", "short"].map((id): Cut => ({
      id, name: id, recipe: "film", spec: {}, spine: "shots",
      formats: [{ id: "wide", label: "16:9", width: 1920, height: 1080, fps: 30 }],
      stages: Object.fromEntries(STAGE_IDS.map((s) => [s, { status: "todo" }])) as Cut["stages"],
      tracks: [{ id: "pic", kind: "picture", label: "Picture" }],
      shots: [{ id: "title", track: "pic", duration: 4, fidelity: "rough", content: { kind: "text", text: "Trip" } }],
      notes: [],
    })),
  });
  previous = initial;
  agentsTurn("trip", "main");
  updateProject("trip", (p) => { p.shots[0]!.duration = 2; }, "short");
  yourTurn("trip");
  const current = loadFile("trip");
  version = current.version;
  // A project copied without its .turns folder still names the old snapshot.
  createProject("copy", { ...current.doc, id: "copy" });

  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  const addr = server.address();
  if (!addr || typeof addr === "string") throw new Error("Missing test server address");
  url = `http://127.0.0.1:${addr.port}/api/projects`;
});

afterAll(async () => {
  await new Promise<void>((ok) => server.close(() => ok()));
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true });
});

describe("GET /api/projects/:id/turn-timing", () => {
  it("compares the requested cut with the turn snapshot at the given version", async () => {
    const response = await fetch(`${url}/trip/turn-timing?cut=short&version=${version}`);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      before: { cut: { id: "short" }, shots: [{ id: "title", duration: 4 }] },
      formats: [{
        id: "wide", changed: true, beforeDuration: 4, afterDuration: 2,
        shots: [{ id: "title", kind: "resized", before: { start: 0, end: 4 }, after: { start: 0, end: 2 } }],
      }],
    });
  });

  it("rejects a stale project version", async () => {
    const response = await fetch(`${url}/trip/turn-timing?cut=short&version=${previous}`);
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ error: expect.any(String), version });
  });

  it.each(["trip/turn-timing?cut=missing", "copy/turn-timing?cut=short"])("returns 404 without a matching snapshot for %s", async (path) => {
    const response = await fetch(`${url}/${path}`);
    expect(response.status).toBe(404);
    expect(await response.json()).toMatchObject({ error: expect.any(String) });
  });
});
