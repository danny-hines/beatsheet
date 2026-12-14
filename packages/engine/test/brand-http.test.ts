import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { afterAll, beforeAll, expect, it } from "vitest";
import type { ProjectFile } from "@beatsheet/schema";
import type { BrandList, BrandSummary } from "../src/brands.ts";
import type { Job } from "../src/http.ts";

const root = mkdtempSync(join(tmpdir(), "beatsheet-brand-http-"));
process.env.BEATSHEET_PROJECTS = join(root, "projects");
process.env.BEATSHEET_LIBRARY = join(root, "library");
process.env.BEATSHEET_RUNTIME = join(root, "runtime");
process.env.BEATSHEET_HOME = join(root, "home");
const { beatsheetHandler } = await import("../src/http.ts");
const { trashPlan } = await import("../src/store.ts");
const server = createServer(beatsheetHandler());
let base: string;
beforeAll(async () => {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("No server address");
  base = "http://127.0.0.1:" + address.port;
});
afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  rmSync(root, { recursive: true, force: true });
});

async function request<T>(path: string, body?: unknown, status = 200, method = body === undefined ? "GET" : "POST") {
  const response = await fetch(base + "/api/" + path, {
    method,
    headers: { "x-beatsheet": "1", "content-type": Buffer.isBuffer(body) ? "application/octet-stream" : "application/json" },
    body: Buffer.isBuffer(body) ? body : JSON.stringify(body),
  });
  const result = await response.json();
  expect(response.status, JSON.stringify(result)).toBe(status);
  return result as T;
}

async function create(id: string, brand?: { libraryId: string; libraryVersion: string }) {
  let job = await request<Job>("projects", { id, title: id, recipe: "film", brand }, 202);
  while (job.status === "running") {
    await delay(10);
    job = await request<Job>("jobs/" + job.id);
  }
  expect(job.status, job.error).toBe("done");
  return request<{ project: ProjectFile; version: string }>("projects/" + id);
}

const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="82" height="21"><path fill="#0b7" d="M0 0h40v20H0Z"/></svg>');
const font = readFileSync(new URL(import.meta.resolve("@fontsource/archivo-narrow/files/archivo-narrow-latin-700-normal.woff2")));

async function checkMedia(path: string, type: string, bytes: Buffer) {
  const response = await fetch(base + "/media/" + path);
  expect(response.status).toBe(200);
  expect(response.headers.get("content-type")).toBe(type);
  if (type === "image/svg+xml") expect(response.headers.get("content-security-policy")).toContain("sandbox");
  expect(Buffer.from(await response.arrayBuffer()).equals(bytes)).toBe(true);
}

it("keeps original SVG and font bytes through upload, library preview, new project, reload and deletion", async () => {
  const before = await create("source");
  const api = "projects/source/brand/";
  const [logo, duplicate] = await Promise.all(["Mark.svg", "Mark%20copy.SVG"].map((file) => request<{ asset: string }>(api + "file/" + file, svg)));
  expect(duplicate!.asset).toBe(logo!.asset);
  const { path } = await request<{ path: string }>(api + "file/Archivo.woff2", font);
  const edited = await request<typeof before>("projects/source");
  expect(edited.project.assets).toHaveLength(1);
  expect(edited.project.assets[0]).toMatchObject({ id: logo!.asset, kind: "image", width: 82, height: 21 });
  expect(trashPlan("source").blocked).toBeUndefined();
  edited.project.brand = {
    id: "trail",
    name: "Trail",
    logos: { primary: logo!.asset },
    colors: { paper: "#fff", ink: "#111" },
    fonts: { display: "Archivo Narrow", displayWeight: 700 },
    fontFiles: [{ path, family: "Archivo Narrow", weight: "700" }],
  };
  const { version } = await request<{ version: string }>("projects/source", edited, 200, "PUT");
  await request(api + "save", { baseVersion: before.version }, 409);
  const { entry } = await request<{ entry: BrandSummary }>(api + "save", { baseVersion: version });
  expect((await request<BrandList>("brands")).entries).toEqual([entry]);
  const media = "_brands/" + entry.id;
  await checkMedia(media + "/asset/" + entry.brand.logos!.primary, "image/svg+xml", svg);
  await checkMedia(media + "/project-file/" + entry.brand.fontFiles![0]!.path, "font/woff2", font);
  expect((await fetch(base + "/media/" + media + "/project-file/brands.json")).status).toBe(404);

  const brand = { libraryId: entry.id, libraryVersion: entry.version };
  await request("projects", { title: "next", brand: { ...brand, libraryVersion: "stale" } }, 409);
  const next = await create("next", brand);
  expect(next.project.brand?.library).toMatchObject({ id: entry.id, version: entry.version });
  expect((await request<BrandList>("brands/next")).sync?.state).toBe("synced");
  await request("projects/next/brand/import", { ...brand, baseVersion: next.version });
  const reloaded = await request<typeof next>("projects/next");
  expect(reloaded.project.assets).toHaveLength(1);
  await request("projects/next/brand/detach", { baseVersion: reloaded.version });
  expect((await request<typeof next>("projects/next")).project.brand?.library).toBeUndefined();
  await request(api + "delete", { libraryId: brand.libraryId }, 400);
  await request(api + "delete", brand);
  expect((await request<BrandList>("brands")).entries).toEqual([]);
  await checkMedia("next/asset/" + next.project.brand!.logos!.primary + "/original", "image/svg+xml", svg);
  await checkMedia("next/project-file/" + next.project.brand!.fontFiles![0]!.path, "font/woff2", font);
});

it("refuses untrusted mutations, invalid files and unknown operations", async () => {
  const { project } = await create("guards");
  const api = "projects/guards/brand/";
  expect((await fetch(base + "/api/" + api + "file/logo.svg", { method: "POST", body: svg })).status).toBe(403);
  await request(api + "file/not-a-font.woff2", svg, 400);
  await request(api + "file/empty.svg", Buffer.alloc(0), 400);
  await request(api + "file/misnamed.js", svg, 400);
  await request(api + "unknown", {}, 400);
  expect((await request<{ project: ProjectFile }>("projects/guards")).project).toEqual(project);
});
