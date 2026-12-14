import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { afterAll, beforeAll, expect, it } from "vitest";
import { checkReferences, resolveTimeline, type Brand, type BrandGraphic, type Shot } from "@beatsheet/schema";

const root = mkdtempSync(join(tmpdir(), "beatsheet-brand-tools-"));
process.env.BEATSHEET_PROJECTS = join(root, "projects");
process.env.BEATSHEET_LIBRARY = join(root, "library");
process.env.BEATSHEET_RUNTIME = join(root, "runtime");
process.env.BEATSHEET_HOME = join(root, "settings");
const { registerBrandTools } = await import("../src/brand-tools.ts");
const { importFolder } = await import("../src/ingest.ts");
const { loadFile, loadProject, updateFile } = await import("../src/store.ts");
const client = new Client({ name: "brand-test", version: "1" });
const server = new McpServer({ name: "beatsheet", version: "1" });
beforeAll(async () => {
  registerBrandTools(server);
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

it("publishes the brand tools and their input schemas through the MCP protocol", async () => {
  const { tools } = await client.listTools();
  expect(tools.map((t) => t.name)).toEqual(
    expect.arrayContaining([
      "set_brand",
      "list_brands",
      "inspect_brand_site",
      "preview_brands",
      "save_brand",
      "import_brand",
      "save_brand_graphic",
      "insert_brand_graphic",
    ]),
  );
  const insert = tools.find((t) => t.name === "insert_brand_graphic")!;
  expect(insert.inputSchema.required).toEqual(expect.arrayContaining(["project", "graphic", "start"]));
});

it("captures approved fields in one project, shares the kit and retimes an independent instance in a second project", async () => {
  const project = "traverse";
  await importFolder({ id: project, recipe: "film" });
  const original = loadFile(project);
  writeFileSync(join(original.dir, "chime.wav"), "audio bytes");
  const look = { name: "Traverse", colors: { accent: "#ee6d12" }, grade: { contrast: 1.1 } };
  updateFile(project, (doc) => {
    doc.look = look;
    doc.assets.push({ id: "chime", kind: "sfx", path: "chime.wav" });
    doc.cuts[0]!.shots = [
      {
        id: "intro",
        label: "Opening",
        track: "pic",
        duration: 8,
        fidelity: "final",
        content: { kind: "coded", component: "kit:Brand", props: { variant: "opener", title: "North face", subtitle: "Presented by Traverse" } },
      },
    ];
  });
  const draft = await call<Brand>("set_brand", { project });
  expect(draft).toMatchObject({ id: project, name: "Traverse", colors: look.colors });
  expect(draft).not.toHaveProperty("grade");
  const identity = { id: draft.id, name: draft.name, motion: "rise", sound: "chime" };
  await call("set_brand", { project, brand: identity });
  const graphic = await call<BrandGraphic>("save_brand_graphic", { project, shot: "intro", name: "Film opener", fields: ["title"] });
  expect(graphic).toMatchObject({ id: "film-opener", fields: ["title"], duration: 8, props: { title: "North face" } });
  const ready = await call<Brand>("set_brand", { project, brand: { ...identity, direction: "Airy, quiet typography" } });
  expect(ready).toMatchObject({ colors: look.colors, graphics: [graphic] });
  expect(loadFile(project).doc.look).toEqual(look);
  const saved = await call<{ id: string; version: string }>("save_brand", { project });
  expect(saved.id).toBe(project);
  const sourceVersion = loadFile(project).version;
  const next = "trail-tips";
  await importFolder({ id: next, recipe: "film", formats: ["landscape", "vertical"] });
  updateFile(next, (doc) => {
    const main = doc.cuts[0]!;
    doc.cuts.push({
      ...structuredClone(main),
      id: "social",
      name: "Social",
      shots: [{ id: "ridge", track: "pic", duration: 10, fidelity: "final", content: { kind: "coded", component: "kit:Paper" } }],
    });
  });
  const shared = await call("list_brands", { project: next, libraryId: saved.id, includeProjects: true });
  expect(shared).toMatchObject({
    shared: [{ id: saved.id, version: saved.version, brand: { graphics: [graphic] } }],
    projects: expect.arrayContaining([expect.objectContaining({ projectId: project, name: "Traverse" })]),
  });
  const imported = await call<{ brand: Brand }>("import_brand", { project: next, libraryId: saved.id, libraryVersion: saved.version });
  expect(imported.brand.library).toMatchObject({ id: saved.id, version: saved.version });
  const listed = await call("list_brands", { project: next });
  expect(listed).toMatchObject({
    sync: { state: "synced" },
    graphics: expect.arrayContaining([
      expect.objectContaining({ id: "opener", fields: ["title", "subtitle", "kicker"] }),
      expect.objectContaining({ id: graphic.id, fields: ["title"] }),
    ]),
  });
  const start = { kind: "shot", shot: "ridge", offset: 1.25 };
  const inserted = await call<Shot>("insert_brand_graphic", {
    project: next,
    cut: "social",
    graphic: graphic.id,
    start,
    duration: 3.5,
    props: { title: "Pack light" },
  });
  expect(inserted).toMatchObject({
    start,
    duration: 3.5,
    content: {
      component: "kit:Brand",
      brandFields: ["title"],
      props: { variant: "opener", title: "Pack light", subtitle: "Presented by Traverse" },
    },
  });
  const { doc, project: social } = loadProject(next, "social");
  expect(checkReferences(doc)).toEqual([]);
  expect(doc.cuts[0]!.shots).toEqual([]);
  expect(social.sfx).toMatchObject([{ sound: imported.brand.sound, at: { kind: "shot", shot: inserted.id } }]);
  expect(doc.brand?.graphics).toEqual([graphic]);
  for (const format of social.formats) {
    expect(resolveTimeline(social, format.id).shots.find((s) => s.id === inserted.id)).toMatchObject({ start: 1.25, end: 4.75 });
  }
  expect(loadFile(project).version).toBe(sourceVersion);
});

it("rejects unapproved fields, bad anchors, identity switches and locked edits without changing the project", async () => {
  const project = "guarded";
  await importFolder({ id: project, recipe: "film" });
  await call("set_brand", { project, brand: { id: "show", name: "Show" } });
  const opening = await call<Shot>("insert_brand_graphic", { project, graphic: "opener", start: { kind: "time", t: 0 } });
  const graphic = await call<BrandGraphic>("save_brand_graphic", { project, shot: opening.id, name: "Show title", fields: ["title"] });
  const before = loadFile(project).version;
  const request = { project, graphic: graphic.id, start: { kind: "shot", shot: opening.id } };
  for (const props of [{ title: 123 }, { subtitle: "Unapproved" }, { variant: "stat" }]) {
    await expect(call("insert_brand_graphic", { ...request, props })).rejects.toThrow(/field/i);
  }
  await expect(call("insert_brand_graphic", { ...request, start: { kind: "shot", shot: "missing" } })).rejects.toThrow();
  await expect(call("insert_brand_graphic", { ...request, graphic: "missing" })).rejects.toThrow(/unknown graphic/i);
  await expect(call("insert_brand_graphic", { ...request, cut: "missing" })).rejects.toThrow(/no such cut/i);
  await expect(call("save_brand_graphic", { project, shot: opening.id, cut: "missing" })).rejects.toThrow(/no such cut/i);
  await expect(call("save_brand_graphic", { project, shot: opening.id, fields: ["missing"] })).rejects.toThrow(/field/i);
  await expect(call("set_brand", { project, brand: { id: "other", name: "Other" } })).rejects.toThrow(/replace/i);
  expect(loadFile(project).version).toBe(before);
  const locked = updateFile(project, (doc) => {
    doc.cuts[0]!.stages.craft.locked = true;
  });
  await expect(call("insert_brand_graphic", request)).rejects.toThrow(/unlock/i);
  expect(loadFile(project).version).toBe(locked.version);
});
