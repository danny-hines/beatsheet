import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import type { MakeAsk } from "../src/make.ts";

// Exercise Studio's actual quote route, but capture the submission before it creates a job.
vi.mock("../src/make.ts", async (load) => ({
  ...await load<typeof import("../src/make.ts")>(),
  startMake: (_id: string, ask: MakeAsk) => ask,
}));
vi.mock("../src/plans.ts", async (load) => ({
  ...await load<typeof import("../src/plans.ts")>(),
  canEnableMuseVideo: () => true,
  planStates: () => ({
    "muse-code": {
      label: "Muse Code plan",
      state: "ready",
      endpoints: { "muse-video-2.0": { kind: "install", reason: "Off" } },
    },
  }),
}));

const root = mkdtempSync(join(tmpdir(), "beatsheet-video-refs-"));
vi.stubEnv("BEATSHEET_HOME", root);
vi.stubEnv("BEATSHEET_PROJECTS", root);
const { beatsheetHandler } = await import("../src/http.ts");
const server = createServer(beatsheetHandler());
let base: string;

beforeAll(async () => {
  mkdirSync(join(root, "lisbon-montage"));
  copyFileSync(join(import.meta.dirname, "../../../examples/lisbon-montage/project.json"), join(root, "lisbon-montage/project.json"));
  writeFileSync(join(root, "settings.json"), JSON.stringify({
    services: { meta: { addedAt: "2026-12-16" } },
    make: { provider: { image: "meta" }, turnBudgetUsd: 3 },
  }));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address();
  if (!addr || typeof addr === "string") throw new Error("No server address");
  base = `http://127.0.0.1:${addr.port}/api/projects/lisbon-montage/make`;
});
afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true });
});

it("prices the same ordered clip ranges the Studio request submits and clears them explicitly", async () => {
  const refs = [
    { kind: "clip", asset: "surf", from: 5.5, to: 10.5, keepAudio: false },
    { kind: "clip", asset: "tram28", from: 1, to: 5, keepAudio: true },
  ];
  const q = new URLSearchParams({ op: "video", seconds: "30", prompt: "Use @Video1 and @Video2.", count: "1", videoRefs: JSON.stringify(refs) });
  const quote = await fetch(`${base}?${q}`);
  const posted = await fetch(base, {
    method: "POST", headers: { "content-type": "application/json", "x-beatsheet": "1" },
    body: JSON.stringify({ op: "video", model: "muse-video-2", seconds: 30, videoRefs: refs }),
  });
  expect(await posted.json()).toMatchObject({ videoRefs: refs });
  expect(await quote.json()).toMatchObject({
    req: { videoRefs: refs },
    choices: { ready: expect.arrayContaining([expect.objectContaining({ model: "muse-video-2", usd: 3.12 })]) },
  });
  q.set("videoRefs", "none");
  expect(await (await fetch(`${base}?${q}`)).json()).toMatchObject({
    choices: { ready: expect.arrayContaining([expect.objectContaining({ model: "muse-video-2", usd: 2.4 })]) },
  });
});

it("rejects malformed reference data instead of quoting a text-only generation", async () => {
  for (const value of ["{", "{}", '[{"kind":"clip","from":-1}]']) {
    expect((await fetch(`${base}?op=video&videoRefs=${encodeURIComponent(value)}`)).status).toBe(400);
  }
});

it("switches experimental Muse Code video independently of the preferred provider and budget", async () => {
  const url = new URL("/api/settings/make", base);
  const set = (museCodeVideo: unknown) => fetch(url, {
    method: "POST", headers: { "content-type": "application/json", "x-beatsheet": "1" },
    body: JSON.stringify({ museCodeVideo }),
  });
  const saved = { provider: { image: "meta" }, turnBudgetUsd: 3 };
  expect(await (await fetch(url)).json()).toMatchObject({ ...saved, museCodeVideo: false });
  expect(await (await set(true)).json()).toMatchObject({ ...saved, museCodeVideo: true });
  expect((await set("false")).status).toBe(400);
  expect(await (await fetch(url)).json()).toMatchObject({ ...saved, museCodeVideo: true });
  expect(await (await set(false)).json()).toMatchObject({ ...saved, museCodeVideo: false });
});
