import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { afterAll, beforeAll, expect, it } from "vitest";
import { checkReferences, resolveTimeline, type Shot } from "@beatsheet/schema";

const root = mkdtempSync(join(tmpdir(), "beatsheet-show-kit-tools-"));
process.env.BEATSHEET_PROJECTS = join(root, "projects");
process.env.BEATSHEET_LIBRARY = join(root, "library");
process.env.BEATSHEET_RUNTIME = join(root, "runtime");
process.env.BEATSHEET_HOME = join(root, "settings");
const { registerShowKitTools } = await import("../src/show-kit-tools.ts");
const { importFolder } = await import("../src/ingest.ts");
const { loadFile, loadProject, updateFile } = await import("../src/store.ts");
const client = new Client({ name: "show-kits-test", version: "1" });
const server = new McpServer({ name: "beatsheet", version: "1" });
beforeAll(async () => {
  registerShowKitTools(server);
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(a);
  await client.connect(b);
});
afterAll(async () => {
  await client.close();
  await server.close();
  rmSync(root, { recursive: true, force: true });
});

async function call<T>(name: string, args: Record<string, unknown>): Promise<T> {
  const result = await client.callTool({ name, arguments: args });
  const [item] = result.content as [{ type: string; text: string }];
  expect(item.type).toBe("text");
  if (result.isError) throw new Error(item.text);
  return JSON.parse(item.text) as T;
}

type Saved = { id: string; version: string; scenes: { id: string }[] };
type Placement = { baseVersion: string; shots: Pick<Shot, "id" | "start" | "duration" | "track">[] };
const start = { kind: "shot", shot: "base", offset: 1 };

async function episode(project: string, render = false) {
  await importFolder({ id: project, recipe: "film", formats: ["landscape", "vertical"] });
  const dir = loadFile(project).dir;
  if (render) writeFileSync(join(dir, "device.png"), "source image");
  return updateFile(project, (doc) => {
    doc.assets.push({ id: "art", path: "private.png", kind: "image" }, { id: "demo", path: "demo.mp4", kind: "video", duration: 3 });
    if (render) doc.assets.push({
      id: "device", path: "device.png", kind: "image", width: 1920, height: 1080,
      blender: {
        frames: 1, fps: 24, transparent: true, events: [{ name: "lock", t: .25 }],
        trackCorners: [{ t: 0, corners: [[.2, .2], [.8, .2], [.8, .8], [.2, .8]] }],
      },
    });
    doc.cuts.push({
      ...structuredClone(doc.cuts[0]!), id: "preview", name: "Preview",
      shots: [{ id: "base", track: "pic", duration: 10, fidelity: "final", content: { kind: "coded", component: "kit:Paper" } }],
    });
  });
}

it("publishes schemas and concise summaries without tracking arrays or packed source data", async () => {
  const { tools } = await client.listTools();
  expect(tools.map((t) => t.name)).toEqual(expect.arrayContaining([
    "list_show_kits", "insert_show_scene", "apply_show_kit", "save_show_scene", "swap_blender_screen",
  ]));
  expect(tools.find((t) => t.name === "insert_show_scene")?.inputSchema.required).toEqual(expect.arrayContaining(["project", "start"]));
  const project = "survey";
  const { version } = await episode(project, true);
  const listed = await call("list_show_kits", { project, kit: "side-a" });
  expect(listed).toMatchObject({
    baseVersion: version,
    kits: [{ id: "side-a", builtin: true, scenes: expect.arrayContaining([expect.objectContaining({ screenSlot: true, hasSample: true })]) }],
    renders: [{ asset: "device", screenSlot: true, transparent: true, events: [{ name: "lock", t: .25 }] }],
  });
  expect(JSON.stringify(listed)).not.toMatch(/trackCorners|private.png|\.blend"/);
});

it("inserts local renders, shares a scene and binds different media across cuts and formats", async () => {
  const project = "origin", cut = "preview";
  const { version: baseVersion } = await episode(project, true);
  const local = await call<Placement>("insert_show_scene", {
    project, cut, baseVersion, start, assets: ["device"], name: "Demo phone", duration: 2, screen: "art",
    screenWidth: 540, screenHeight: 1140, glare: 0, radius: 64,
  });
  expect(local.shots).toMatchObject([{ duration: 2, start, screen: "art" }]);
  const request = { project, cut, baseVersion: local.baseVersion, shot: local.shots[0]!.id, role: "demo", sceneName: "Player" };
  const saved = await call<Saved>("save_show_scene", { ...request, name: "Sessions" });
  expect(saved).toMatchObject({ scenes: [{ id: "player", screenSlot: true, hasSample: false }] });
  expect(JSON.stringify(saved)).not.toMatch(/trackCorners|private.png/);
  const published = await call<Saved>("save_show_scene", { ...request, kit: saved.id, version: saved.version, sceneName: "Close-up" });
  expect(published.version).not.toBe(saved.version);
  expect(loadFile(project).version).toBe(local.baseVersion);
  const target = "episode";
  const before = await episode(target);
  const source = { project: target, cut, baseVersion: before.version, kit: saved.id, scene: "player", start, screen: "art" };
  await expect(call("insert_show_scene", { ...source, version: saved.version })).rejects.toThrow(/kit changed/i);
  const inserted = await call<Placement>("insert_show_scene", { ...source, version: published.version });
  const shot = inserted.shots[0]!.id;
  const swap = { project: target, cut, shot, screen: "demo", from: 1 };
  await expect(call("swap_blender_screen", { ...swap, baseVersion: before.version })).rejects.toThrow(/project changed/i);
  await call("swap_blender_screen", { ...swap, baseVersion: inserted.baseVersion });
  const { project: view, doc } = loadProject(target, cut);
  expect(checkReferences(doc)).toEqual([]);
  expect(doc.cuts[0]!.shots).toEqual([]);
  expect(view.shots.find((s) => s.id === shot)?.content).toMatchObject({
    component: "kit:BlenderScene",
    props: { screen: "demo", from: 1, screenWidth: 540, screenHeight: 1140, radius: 64, glare: 0, kit: { id: saved.id, version: published.version } },
  });
  for (const f of view.formats) {
    expect(resolveTimeline(view, f.id).shots.find((s) => s.id === shot)).toMatchObject({ start: 1, end: 3 });
  }
  const locked = updateFile(target, (d) => { d.cuts[1]!.shots.find((s) => s.id === shot)!.locked = true; });
  await expect(call("swap_blender_screen", { ...swap, screen: "art" })).rejects.toThrow(/unlock/i);
  expect(loadFile(target).version).toBe(locked.version);
});

it("applies several anchors as one change and rejects invalid placements without modifying the cut", async () => {
  const project = "batch";
  const before = await episode(project);
  const { kits: [kit] } = await call<{ kits: Saved[] }>("list_show_kits", { kit: "side-a" });
  const request = { project, cut: "preview", kit: kit!.id, version: kit!.version, baseVersion: before.version };
  const first = { start, screen: "art", scene: "still" };
  const second = { start: { ...start, offset: 6 }, scene: "still", screen: "demo", duration: 2, from: 1 };
  await expect(call("apply_show_kit", { ...request, placements: [first, { ...second, from: 2 }] })).rejects.toThrow(/recording/i);
  await expect(call("insert_show_scene", { ...request, ...first, assets: ["device"] })).rejects.toThrow(/local assets/i);
  await expect(call("insert_show_scene", { ...request, ...first, cut: "unknown" })).rejects.toThrow(/cut/i);
  expect(loadFile(project).version).toBe(before.version);
  expect(existsSync(join(loadFile(project).dir, "made", "show-kits"))).toBe(false);
  const applied = await call<Placement>("apply_show_kit", { ...request, placements: [first, second] });
  expect(applied.shots).toMatchObject([{ start, duration: 4 }, { start: second.start, from: 1, duration: 2 }]);
  expect(applied.shots[0]!.track).toBe(applied.shots[1]!.track);
  expect(loadFile(project).doc.assets.filter((a) => a.tags?.includes("show-kit"))).toHaveLength(2);
  const locked = updateFile(project, (d) => { d.cuts[1]!.stages.craft.locked = true; });
  await expect(call("apply_show_kit", { ...request, baseVersion: locked.version, placements: [first] })).rejects.toThrow(/unlock/i);
  expect(loadFile(project).version).toBe(locked.version);
});
