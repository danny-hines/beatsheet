/** Run from the Beatsheet checkout with Vitest. Use the real migration and SQLite transactions,
 * with a small in-memory multipart bucket. No network, Wrangler login or Cloudflare resources. */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import worker from "./worker.ts";
import { createEnv } from "./test/fixture.ts";

const key = "b".repeat(64);
const id = "1".repeat(32);
const revision = "a".repeat(32);
const next = "b".repeat(32);
const owner = "/v1/" + id;
const publicUrl = "/r/" + id;
const initial = { revision, number: 1, title: "Rough cut", days: 14, comments: true, size: 6 };
const replacement = { ...initial, revision: next, number: 2, previous: revision };
const feedback = { revision, by: "Lee", t: 1.25, text: "Cut here" };

let env: ReturnType<typeof createEnv>;
beforeEach(() => { env = createEnv(key); });
afterEach(() => {
  env.sqlite.close();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

function call(path: string, body?: unknown, method = body ? "POST" : "GET", extra: Record<string, string> = {}) {
  const binary = typeof body === "string";
  return worker.fetch(new Request("https://review.example" + path, {
    method, body: binary ? body : JSON.stringify(body),
    headers: {
      ...(path.startsWith("/v1") && { Authorization: "Bearer " + key }),
      ...(binary ? { "Content-Length": String(body.length) } : { "Content-Type": "application/json" }),
      ...extra,
    },
  }), env);
}

async function stage(opts = initial) {
  const res = await call(owner + "/start", opts);
  expect(res.status).toBe(200);
  const { uploadId } = await res.json() as { uploadId: string };
  const query = new URLSearchParams({ uploadId, revision: opts.revision, part: "1" });
  const part = await call(owner + "/part?" + query, "abcdef", "PUT");
  expect(part.status).toBe(200);
  return { revision: opts.revision, uploadId, parts: [await part.json()] };
}
async function publish(opts = initial) {
  const commit = await stage(opts);
  expect((await call(owner + "/finish", commit)).status).toBe(200);
  return commit;
}
const schedule = () => worker.scheduled({} as ScheduledController, env);

it("requires the publishing key on every owner route and refuses an unset secret", async () => {
  for (const path of ["/v1", owner, owner + "/start", owner + "/part", owner + "/finish", owner + "/abort"]) {
    const res = await call(path, undefined, "GET", { Authorization: "Bearer " + "d".repeat(64) });
    expect(res.status).toBe(401);
    expect(await res.text()).not.toContain(key);
  }
  expect(await (await call("/v1")).json()).toEqual({ protocol: 1, provider: "cloudflare" });
  env.PUBLISH_KEY = "";
  expect((await call("/v1")).status).toBe(401);
  expect((await call(publicUrl)).status).toBe(404);
});

it("serves private MP4 ranges and never embeds the owner key in a page", async () => {
  await publish();
  const page = await call(publicUrl);
  expect(page.headers.get("cache-control")).toContain("no-store");
  expect(page.headers.get("referrer-policy")).toBe("no-referrer");
  expect(await page.text()).not.toContain(key);
  const url = publicUrl + "/video/" + revision;
  expect(await (await call(url)).text()).toBe("abcdef");
  for (const [range, expected] of [["1-3", "bcd"], ["3-", "def"], ["-2", "ef"], ["4-99", "ef"]]) {
    const r = await call(url, undefined, "GET", { Range: "bytes=" + range });
    expect(r.status).toBe(206);
    expect(r.headers.get("content-range")).toMatch(/^bytes \d-\d\/6$/);
    expect(await r.text()).toBe(expected);
  }
  for (const range of ["6-", "4-3", "-0", "0-1,3-4", "-"]) {
    expect((await call(url, undefined, "GET", { Range: "bytes=" + range })).status).toBe(416);
  }
});

it("keeps the last revision live during upload, scopes feedback and rejects competing commits", async () => {
  await publish();
  expect((await call(publicUrl + "/notes", feedback)).status).toBe(200);
  const a = await stage(replacement);
  const b = await stage({ ...replacement, revision: "c".repeat(32) });
  expect(await (await call(publicUrl + "/info")).json()).toMatchObject({ revision, notes: [feedback] });
  for (let attempt = 0; attempt < 2; attempt++) expect((await call(owner + "/finish", a)).status).toBe(200);
  expect((await call(owner + "/finish", b)).status).toBe(409);
  expect((await call(owner + "/abort", a)).status).toBe(200);
  expect(env.storage.objects.size).toBe(1);
  expect((await call(publicUrl + "/video/" + revision)).status).toBe(404);
  expect((await call(publicUrl + "/notes", feedback)).status).toBe(409);
  expect(await (await call(publicUrl + "/info")).json()).toMatchObject({ revision: next, notes: [] });
  await call(publicUrl + "/notes", { ...feedback, revision: next, approved: true });
  expect(await (await call(owner)).json()).toMatchObject({ number: 2, notes: [feedback, { approved: true, text: "Approved", revision: next }] });
});

it("polls the owner's inbox without re-sending feedback until a new comment, revision or expiry", async () => {
  vi.useFakeTimers();
  await publish();
  const inbox = async (cursor = "") => (await call(owner + "?cursor=" + cursor)).json() as Promise<{ cursor: string }>;
  const first = await inbox();
  expect(await inbox(first.cursor)).toEqual({ unchanged: true });
  await call(publicUrl + "/notes", feedback);
  const commented = await inbox(first.cursor);
  expect(commented).toMatchObject({ notes: [feedback] });
  expect(await inbox(commented.cursor)).toEqual({ unchanged: true });
  await publish(replacement);
  const changed = await inbox(commented.cursor);
  expect(changed).toMatchObject({ number: 2, notes: [feedback], closed: false });
  expect(await inbox(changed.cursor)).toEqual({ unchanged: true });
  vi.setSystemTime(Date.now() + 15 * 86_400_000);
  expect(await inbox(changed.cursor)).toMatchObject({ closed: true, notes: [feedback] });
});

it("checks upload sizes, input limits, and disabled feedback", async () => {
  for (const size of [-1, 0, 0.1, 10_000 * 8_388_608 + 1]) {
    expect((await call(owner + "/start", { ...initial, size })).status).toBe(400);
  }
  const attempt = await stage();
  expect((await call(owner + "/finish", { ...attempt, parts: [] })).status).toBe(400);
  await call(owner + "/abort", attempt);
  expect(env.storage.pending.size).toBe(0);
  await publish();
  expect((await call(publicUrl + "/notes", { ...feedback, text: "x".repeat(2001) })).status).toBe(400);
  expect((await call(publicUrl + "/notes", { ...feedback, t: -1 })).status).toBe(400);
  expect((await call(publicUrl + "/notes", { ...feedback, text: "x".repeat(17000) })).status).toBe(413);
  await publish({ ...replacement, comments: false });
  for (const approved of [true, false]) {
    expect((await call(publicUrl + "/notes", { ...feedback, revision: next, approved })).status).toBe(403);
  }
});

it("retries parts without appending twice and validates the last part length", async () => {
  const partSize = 8 * 1024 * 1024;
  const opts = { ...initial, size: partSize + 3 };
  const { uploadId } = await (await call(owner + "/start", opts)).json() as { uploadId: string };
  expect(await (await call(owner + "/start", opts)).json()).toEqual({ uploadId });
  const part = (n: number, data: string) => call(owner + "/part?" + new URLSearchParams({
    uploadId, revision, part: String(n),
  }), data, "PUT");
  expect((await part(1, "abc")).status).toBe(400);
  const first = await (await part(1, "x".repeat(partSize))).json();
  expect((await part(2, "abcd")).status).toBe(400);
  await part(2, "abc");
  const last = await (await part(2, "def")).json();
  expect((await call(owner + "/finish", { uploadId, revision, parts: [first, last] })).status).toBe(200);
  const video = await call(publicUrl + "/video/" + revision, undefined, "GET", { Range: "bytes=-5" });
  expect(await video.text()).toBe("xxdef");
});

it("revokes immediately, cascades notes, and retries failed storage cleanup without restoring access", async () => {
  await publish();
  await call(publicUrl + "/notes", feedback);
  const late = await stage(replacement);
  env.storage.delete.mockRejectedValueOnce(new Error("network"));
  expect((await call(owner, undefined, "DELETE")).status).toBe(503);
  expect((await call(publicUrl)).status).toBe(404);
  expect((await call(owner + "/finish", late)).status).toBe(404);
  expect(env.sqlite.prepare("SELECT * FROM feedback").all()).toEqual([]);
  await schedule();
  expect(env.storage.objects.size + env.storage.pending.size).toBe(0);
  expect((await call(owner, undefined, "DELETE")).status).toBe(200);
});

it("expires links even before cron, removes media, and permits owner sync for 30 more days", async () => {
  vi.useFakeTimers();
  await publish();
  await call(publicUrl + "/notes", feedback);
  await stage(replacement);
  vi.setSystemTime(Date.now() + 14 * 86_400_000);
  expect((await call(publicUrl + "/info")).status).toBe(404);
  expect((await call(publicUrl + "/video/" + revision)).status).toBe(404);
  expect((await call(owner + "/start", replacement)).status).toBe(410);
  await schedule();
  expect(env.storage.objects.size + env.storage.pending.size).toBe(0);
  expect(await (await call(owner)).json()).toMatchObject({ notes: [feedback] });
  vi.setSystemTime(Date.now() + 30 * 86_400_000);
  expect((await call(owner)).status).toBe(404);
  await schedule();
  expect(env.sqlite.prepare("SELECT * FROM feedback").all()).toEqual([]);
});
