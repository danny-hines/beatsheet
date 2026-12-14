/** Exercise the Studio routes, provider and actual Worker together. Only the renderer, network and storage are local doubles. */
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readFileSync, renameSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { afterAll, afterEach, beforeEach, expect, it, vi } from "vitest";
import { SCHEMA_VERSION, STAGE_IDS, type Cut } from "@beatsheet/schema";
import worker from "../../../hosting/cloudflare/worker.ts";
import { createEnv } from "../../../hosting/cloudflare/test/fixture.ts";

const root = mkdtempSync(join(tmpdir(), "beatsheet-publishing-"));
vi.stubEnv("BEATSHEET_HOME", join(root, "home"));
vi.stubEnv("BEATSHEET_PROJECTS", join(root, "projects"));
vi.mock("../src/render.ts", () => ({
  async renderProject(_project: string, options: { cut: string; kind: string; out?: string; range?: { from: number }; onMovie: (metadata: unknown) => void }) {
    if (options.out) {
      directRenders.push(options.out);
      writeFileSync(options.out, "private render");
      if (interrupt === "render") throw new Error("Test render failed");
    }
    if (options.kind === "mp4") options.onMovie({ cut: options.cut, format: "wide", title: "Example", offset: options.range?.from ?? 0, duration: 3 });
    return options.out ?? exportPath;
  },
}));
const { createProject, loadFile, startServer, updateFile } = await import("../src/index.ts");
const { cloudflare } = await import("../src/cloudflare.ts");
const { pickReviewFile } = await import("../src/review-file.ts");
const { HOSTING_PROVIDERS } = await import("../src/hosting.ts");
const base = (await startServer()) + "/api";
const host = "https://review.editor.workers.dev";
const key = "a".repeat(64);
const exportPath = join(root, "example.mp4");
const originalFetch = globalThis.fetch;
const options = { host, provider: "cloudflare", days: 14, comments: true };
let project = 0;
let path: string;
let id: string;
let env: ReturnType<typeof createEnv>;
let interrupt: "finish" | "part" | "delete" | "render" | undefined;
const directRenders: string[] = [];
let afterPart: (() => void) | undefined;

beforeEach(async () => {
  id = "demo-" + ++project;
  path = "/projects/" + id;
  env = createEnv(key);
  interrupt = undefined;
  directRenders.length = 0;
  afterPart = undefined;
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    if (!url.startsWith(host + "/")) throw new Error("Unexpected network request.");
    expect(init.redirect).toBe("error");
    const req = new Request(url, init);
    if (init.body instanceof Uint8Array) req.headers.set("content-length", String(init.body.byteLength));
    if ((interrupt === "part" && req.method === "PUT") || (interrupt === "delete" && req.method === "DELETE"))
      return new Response(key, { status: 400 });
    const result = await worker.fetch(req, env);
    if (req.method === "PUT") afterPart?.();
    if (interrupt === "finish" && url.endsWith("/finish")) throw new Error("Connection closed after commit");
    return result;
  });
  createProject(id, {
    id, schema: SCHEMA_VERSION, title: "Test", sources: [], brief: { goal: "Keep private" }, assets: [],
    cuts: ["main", "other"].map((cut): Cut => ({
      id: cut, name: cut, recipe: "film", spec: {}, spine: "shots",
      formats: [{ id: "wide", label: "Wide", width: 1920, height: 1080, fps: 24 }],
      stages: Object.fromEntries(STAGE_IDS.map((s) => [s, { status: "todo" }])) as Cut["stages"],
      tracks: [{ id: "pic", kind: "picture", label: "Picture" }], shots: [], notes: [],
    })),
  });
  writeFileSync(exportPath, "a movie");
  expect(await request("/publishing/cloudflare", { url: host + "/", key })).toEqual({ ok: true });
});
afterEach(() => { env.sqlite.close(); vi.unstubAllGlobals(); });
afterAll(() => { vi.unstubAllEnvs(); rmSync(root, { recursive: true, force: true }); });

async function request(route: string, body?: unknown, status = 200, method = body ? "POST" : "GET") {
  const res = await originalFetch(base + route, { method, headers: { "x-beatsheet": "1", "content-type": "application/json" }, body: JSON.stringify(body) });
  const value = await res.json();
  expect(res.status, JSON.stringify(value)).toBe(status);
  return value;
}
async function job(action: string, body: unknown, status = "done") {
  let j = await request(path + "/" + action, body, 202);
  while (j.status === "running") { await wait(5); j = await request("/jobs/" + j.id); }
  expect(j.status, j.error).toBe(status);
  return j;
}
const render = (from = 0, cut = "other", kind = "mp4") => job("render", { cut, kind, range: { from, to: from + 3 } });
const links = () => request(path + "/reviews");
const sync = (version = loadFile(id).version, status = 200) => request(path + "/reviews/sync", { version }, status);
const revoke = (token: string, status = 200) => request(path + "/reviews/" + token, undefined, status, "DELETE");
async function comment(url: string, approved = false) {
  const { revision } = await (await worker.fetch(new Request(url + "/info"), env)).json();
  const res = await worker.fetch(new Request(url + "/notes", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ revision, by: "Si", text: "Trim here", t: 0.85, approved }),
  }), env);
  expect(res.status).toBe(200);
}

it("accepts the bare Production hostname from Cloudflare and saves only the HTTPS origin", async () => {
  await request("/publishing/cloudflare", { url: "  review.editor.workers.dev  ", key });
  expect(await request("/publishing")).toMatchObject([{ id: "cloudflare", connected: { url: host } }]);
  expect(cloudflare.endpoint("Review.Editor.workers.dev/")).toBe(host);
  for (const url of ["*.editor.workers.dev", "*-review.editor.workers.dev", "editor.workers.dev", "review.editor.workers.dev/r/token",
    "review.editor.workers.dev.example", "https://dash.cloudflare.com/", "me@review.editor.workers.dev", "review.editor.workers.dev:8080"])
    expect(() => cloudflare.endpoint(url)).toThrow(/Production/);
});

it("points an unavailable review service to Production without treating a missing review as a setup problem", async () => {
  vi.stubGlobal("fetch", async () => new Response("", { status: 404 }));
  const client = cloudflare.client(host, key);
  await expect(client.check()).rejects.toThrow(/Domains.*Production/);
  expect(await client.read("a".repeat(32))).toBeUndefined();
});

it("connects only the intended Worker, verifies credentials before saving and never exposes the key", async () => {
  for (const url of ["http://review.editor.workers.dev", host + "/r/token", host + ".example", host + "?key=x", "https://me@review.editor.workers.dev", "http://localhost"])
    expect(() => cloudflare.endpoint(url)).toThrow();
  await request("/publishing/cloudflare", { url: host, key: "b".repeat(64) }, 500);
  expect(await request("/publishing/cloudflare/check", {})).toEqual({ ok: true });
  const info = await request("/publishing");
  expect(info).toMatchObject([{ id: "cloudflare", connected: { url: host } }]);
  expect(JSON.stringify(info)).not.toContain(key);
  expect(readFileSync(join(root, "home/settings.json"), "utf8")).not.toContain(key);
});

it("routes by provider even with two connected hosts and cannot move an existing link between accounts", async () => {
  const address = "https://editor.example";
  const removed = vi.fn(async () => {});
  const provider = "second";
  const secret = "c".repeat(32);
  HOSTING_PROVIDERS.push({
    id: provider, label: "Second site", description: "Test provider", keyName: "SITE_KEY", keyBytes: 16,
    deployUrl: address, endpointHint: address, setupUrl: address,
    endpoint: (input) => new URL(input).origin,
    reviewUrl: (site, id) => site + "/watch/" + id,
    client(site, key) {
      expect([site, key]).toEqual([address, secret]);
      return {
        check: async () => {}, remove: removed, read: async () => "unchanged",
        async publish(upload) {
          await upload.beforeCommit();
          return { revision: upload.revision, number: upload.number, expiresAt: new Date(Date.now() + 60_000).toISOString() };
        },
      };
    },
  });
  try {
    await request("/publishing/second", { url: address, key: secret });
    const providers = await request("/publishing");
    expect(providers.map((p: { connected: { url: string } }) => p.connected.url)).toEqual([host, address]);
    const params = { ...options, job: (await render()).id };
    const result = await job("reviews", { ...params, provider, host: address });
    expect((await links())[0].url).toBe(address + "/watch/" + result.output);
    await job("reviews", { ...params, replace: result.output }, "error");
    await revoke(result.output);
    expect(removed).toHaveBeenCalledWith(result.output);
    expect(env.storage.objects.size).toBe(0);
  } finally {
    HOSTING_PROVIDERS.pop();
  }
});

it("streams multipart exports and keeps late feedback on the reviewed cut, format, offset and revision", async () => {
  const bytes = Buffer.alloc(8 * 1024 * 1024 + 45, 12);
  writeFileSync(exportPath, bytes);
  const rendered = await render(11);
  expect(rendered.movie).toEqual({ title: "Example", bytes: bytes.length });
  const j = await job("reviews", { ...options, job: rendered.id });
  expect([...env.storage.objects.values()][0]?.equals(bytes)).toBe(true);
  const [first] = await links();
  expect((await request(path + "/trash")).onlineReviews).toBe(1);
  expect(first).toMatchObject({ id: j.output, number: 1, cut: "other", format: "wide", connected: true });
  await comment(first.url);
  await comment(first.url, true);
  await job("reviews", { ...options, job: (await render(2)).id, replace: first.id });
  const [second] = await links();
  expect(second).toMatchObject({ url: first.url, number: 2, approvals: [] });
  await comment(second.url);
  const old = loadFile(id).version;
  updateFile(id, (doc) => { doc.title = "Edited meanwhile"; });
  await sync(old, 409);
  expect(loadFile(id).doc.cuts[1]!.notes).toEqual([]);
  expect(await sync()).toEqual({ imported: 3, errors: [] });
  expect(await sync()).toEqual({ imported: 0, errors: [] });
  const { doc, version } = loadFile(id);
  expect(doc.title).toBe("Edited meanwhile");
  expect(doc.cuts[0]!.notes).toEqual([]);
  expect(doc.cuts[1]!.notes).toMatchObject([
    { by: "Si", author: "reviewer", status: "open", at: 11.85, target: { kind: "time", t: 11.85 }, format: "wide", review: { number: 1 } },
    { status: "done", review: { number: 1, approved: true } },
    { status: "open", at: 2.85, review: { number: 2 } },
  ]);
  expect(JSON.stringify(doc)).not.toContain(first.id);
  expect((await links())[0].approvals).toEqual([]);
  expect((await sync()).imported).toBe(0);
  expect(loadFile(id).version).toBe(version);
  updateFile(id, (doc) => { doc.cuts[1]!.notes.shift(); });
  expect((await sync()).imported).toBe(0);
  await comment(second.url, true);
  expect((await sync()).imported).toBe(1);
  expect((await links())[0].approvals).toEqual(["Si"]);
  await revoke(first.id);
  expect((await request(path + "/trash")).onlineReviews).toBe(0);
  expect(await links()).toEqual([]);
  expect(loadFile(id).doc.cuts[1]!.notes).toHaveLength(3);
  expect((await worker.fetch(new Request(first.url), env)).status).toBe(404);
});

it("publishes a marked cut in one job, preserves existing exports and cleans up temporary renders", async () => {
  const render = { cut: "other", format: "wide", version: loadFile(id).version, range: { from: 4, to: 7 } };
  const result = await job("reviews", { ...options, render });
  expect(result).toMatchObject({ kind: "publish", phase: "uploading", progress: 1 });
  expect(directRenders).toHaveLength(1);
  expect(existsSync(dirname(directRenders[0]!))).toBe(false);
  expect(readFileSync(exportPath, "utf8")).toBe("a movie");
  expect([...env.storage.objects.values()][0]?.toString()).toBe("private render");
  const [link] = await links();
  await comment(link.url);
  await sync();
  expect(loadFile(id).doc.cuts[1]?.notes[0]?.target).toEqual({ kind: "time", t: 4.85 });
  const update = { ...options, replace: link.id, render: { ...render, range: undefined, version: loadFile(id).version } };
  await job("reviews", update);
  expect(await links()).toMatchObject([{ id: link.id, number: 2 }]);
  expect(directRenders[1]).not.toBe(directRenders[0]);
});

it("rejects stale or ambiguous direct publishes and cleans up after render and upload failures", async () => {
  const render = { cut: "main", format: "wide", version: loadFile(id).version };
  const body = { ...options, render };
  await request(path + "/reviews", { ...body, job: "other" }, 400);
  await request(path + "/reviews", { ...body, render: { ...render, out: exportPath } }, 400);
  await request(path + "/reviews", { ...body, render: { ...render, range: { from: 4, to: 1 } } }, 400);
  await job("reviews", { ...body, replace: "0".repeat(32) }, "error");
  await job("reviews", { ...body, host: "https://other.editor.workers.dev" }, "error");
  for (const change of [{ version: "old" }, { cut: "missing" }, { format: "wrong" }])
    await job("reviews", { ...body, render: { ...render, ...change } }, "error");
  expect(directRenders).toHaveLength(0);
  for (interrupt of ["render", "part"] as const) {
    await job("reviews", body, "error");
    expect(existsSync(dirname(directRenders.at(-1)!))).toBe(false);
  }
  expect(env.storage.pending.size).toBe(0);
  expect(await links()).toEqual([]);
});

it("publishes the selected MP4 as-is and maps notes to the chosen cut and start", async () => {
  execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", "color=s=160x90:r=24:d=1", "-c:v", "libx264", exportPath]);
  const picked = (await pickReviewFile(id, "other", async () => exportPath))!;
  const selection = { id: picked.id, format: "wide", offset: 2.5 };
  await request(path + "/reviews", { ...options, selection: { ...selection, file: exportPath } }, 400);
  await job("reviews", { ...options, selection });
  expect(directRenders).toHaveLength(0);
  expect([...env.storage.objects.values()][0]?.equals(readFileSync(exportPath))).toBe(true);
  const [link] = await links();
  await comment(link.url);
  await sync();
  expect(loadFile(id).doc.cuts[1]?.notes[0]?.target).toEqual({ kind: "time", t: 3.35 });
  writeFileSync(exportPath, "replacement");
  expect((await job("reviews", { ...options, selection }, "error")).error).toMatch(/changed/);
  expect(await links()).toHaveLength(1);
});

it("allows metadata-only changes after rendering and during upload", async () => {
  const rendered = await render();
  const mode = statSync(exportPath).mode & 0o777;
  // Permission changes, like Finder tags, advance ctime without touching the movie.
  await wait(5);
  chmodSync(exportPath, mode ^ 0o100);
  afterPart = () => chmodSync(exportPath, mode);
  await job("reviews", { ...options, job: rendered.id });
  expect([...env.storage.objects.values()][0]?.toString()).toBe("a movie");
});

it("rejects same-size edits before upload and replacement at the same path during upload", async () => {
  const params = { ...options, job: (await render()).id };
  writeFileSync(exportPath, "changed");
  utimesSync(exportPath, 1, 1);
  expect((await job("reviews", params, "error")).error).toMatch(/changed/);
  expect(env.storage.objects.size).toBe(0);

  const next = await render();
  afterPart = () => {
    const replacement = join(root, "replacement.mp4");
    writeFileSync(replacement, "a movie");
    utimesSync(replacement, 1, 1);
    renameSync(replacement, exportPath);
  };
  expect((await job("reviews", { ...options, job: next.id }, "error")).error).toMatch(/changed/);
  expect(env.storage.pending.size).toBe(0);
  expect(env.storage.objects.size).toBe(0);
  expect(await links()).toEqual([]);
});

it("refuses arbitrary paths, other projects, changed movies, non-H.264 renders and mismatched targets", async () => {
  const r = await render();
  const params = { ...options, job: r.id };
  await request(path + "/reviews", { ...params, file: exportPath }, 400);
  await request(path + "/reviews", { ...params, days: 91 }, 400);
  await request("/projects/elsewhere/reviews", params, 400);
  await request(path + "/reviews", { ...options, job: (await render(0, "other", "hevc")).id }, 400);
  await job("reviews", { ...params, host: "https://other.editor.workers.dev" }, "error");
  const first = await job("reviews", params);
  await job("reviews", { ...params, job: (await render(0, "main")).id, replace: first.output }, "error");
  writeFileSync(exportPath, "another movie");
  expect((await job("reviews", params, "error")).error).toMatch(/changed/);
  expect(env.storage.objects.size).toBe(1);
});

it("aborts failed uploads, recovers a lost commit response and keeps the link on failed revocation or disconnect", async () => {
  const params = { ...options, job: (await render()).id };
  interrupt = "part";
  expect((await job("reviews", params, "error")).error).not.toContain(key);
  expect(env.storage.pending.size).toBe(0);
  expect(await links()).toEqual([]);
  interrupt = "finish";
  await job("reviews", params, "error");
  const [link] = await links();
  expect(link.pending).toBe(true);
  expect((await sync()).errors).toEqual([]);
  expect((await links())[0].pending).toBe(false);
  interrupt = "delete";
  await revoke(link.id, 500);
  await request("/publishing/cloudflare", undefined, 200, "DELETE");
  expect((await links())[0].connected).toBe(false);
  expect((await worker.fetch(new Request(link.url), env)).status).toBe(200);
  interrupt = undefined;
  await request("/publishing/cloudflare", { url: host, key });
  await revoke(link.id);
  expect(await links()).toEqual([]);
});
