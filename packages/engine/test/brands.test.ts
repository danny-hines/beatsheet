import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sharp from "sharp";
import { afterAll, describe, expect, it } from "vitest";
import { checkReferences } from "@beatsheet/schema";

const dir = mkdtempSync(join(tmpdir(), "beatsheet-brands-"));
process.env.BEATSHEET_PROJECTS = join(dir, "projects");
process.env.BEATSHEET_LIBRARY = join(dir, "library");
const { brandMediaFile, deleteBrand, detachBrand, importBrand, listBrands, saveBrand } = await import("../src/brands.ts");
const { importFolder } = await import("../src/ingest.ts");
const { loadFile, updateFile, ConflictError, trashPlan } = await import("../src/store.ts");
const { sceneExports } = await import("../src/scenes.ts");
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const setup = async (id: string) => {
  await importFolder({ id, recipe: "film" });
  const { dir } = loadFile(id);
  mkdirSync(join(dir, "fonts"));
  mkdirSync(join(dir, "scenes"));
  writeFileSync(join(dir, "fonts/Headline.woff2"), "local font bytes");
  writeFileSync(join(dir, "scenes/text.ts"), 'export const copy = "Travel well"');
  writeFileSync(join(dir, "scenes/Opener.tsx"), 'import {copy} from "./text"; export const Opener = ({title}) => <div>{title || copy}</div>');
  await sharp({ create: { width: 30, height: 30, channels: 4, background: "#ac532a66" } })
    .png()
    .toFile(join(dir, "mark.png"));
  writeFileSync(join(dir, "chime.wav"), "chime");
  updateFile(id, (doc) => {
    doc.assets.push({ id: "mark", path: "mark.png", kind: "image" }, { id: "end", path: "chime.wav", kind: "sfx" });
    doc.brand = {
      id,
      name: "Traverse",
      logos: { primary: "mark" },
      sound: "end",
      colors: { accent: "#ffbe45" },
      fonts: { display: "Headline" },
      fontFiles: [{ family: "Headline", path: "fonts/Headline.woff2" }],
      refs: ["mark"],
      graphics: [
        { id: "splash", name: "Splash", component: "scenes/Opener.tsx#Opener", props: { title: "Hello" }, fields: ["title"] },
        { id: "details", name: "Details", component: "kit:Cards", props: { items: [{ image: "mark" }] }, assets: ["mark"] },
      ],
    };
  });
  return dir;
};

describe("shared brand kits", () => {
  it("copies logos, sound, fonts and a bundled graphic, preserving other project settings and remapping collisions", async () => {
    const source = await setup("traverse");
    const { entry } = await saveBrand("traverse");
    expect(listBrands("traverse").sync?.state).toBe("synced");
    expect(entry.brand.library).toBeUndefined();
    const logo = entry.brand.logos!.primary!;
    expect(readFileSync(brandMediaFile(entry.id, logo)!)).toEqual(readFileSync(join(source, "mark.png")));
    expect(brandMediaFile(entry.id, "../brands.json")).toBeUndefined();
    expect(brandMediaFile(entry.id, entry.brand.graphics![0]!.component.split("#")[0]!)).toBeUndefined();
    const font = entry.brand.fontFiles![0]!.path;
    expect(readFileSync(brandMediaFile(entry.id, font)!, "utf8")).toBe("local font bytes");

    await importFolder({ id: "film", recipe: "film", style: "Overcast" });
    updateFile("film", (doc) => {
      doc.sources = [{ id: "clips", path: join(dir, "unrelated") }];
      doc.assets.push({ id: logo, kind: "image", path: "other.png" });
    });
    const { brand, assetsAdded } = await importBrand("film", { libraryId: entry.id });
    const { doc, dir: local } = loadFile("film");
    expect(assetsAdded).toBe(2);
    expect(checkReferences(doc)).toEqual([]);
    expect(doc.look?.name).toBe("Overcast");
    expect(doc.assets[0]?.path).toBe("other.png");
    expect(brand.logos?.primary).not.toBe(logo);
    expect(brand.refs).toEqual([brand.logos?.primary]);
    expect(brand.graphics?.[1]?.props).toEqual({ items: [{ image: brand.logos?.primary }] });
    expect(brand.graphics?.[0]?.fields).toEqual(["title"]);
    expect(trashPlan("film").blocked).toBeUndefined();
    expect(listBrands("film").sync?.state).toBe("synced");
    expect((await importBrand("film", { libraryId: entry.id })).assetsAdded).toBe(0);

    // Keep rendering after both the publisher and shared copy disappear.
    rmSync(source, { recursive: true, force: true });
    deleteBrand(entry.id, entry.version);
    expect(listBrands("film").sync?.state).toBe("missing");
    expect(readFileSync(join(local, font), "utf8")).toBe("local font bytes");
    for (const asset of doc.assets.slice(1)) expect(existsSync(asset.path)).toBe(true);
    const scene = await sceneExports("film", brand.graphics![0]!.component.split("#")[0]!);
    if ("error" in scene) throw new Error(scene.error);
    expect(scene.exports).toContain("Opener");
    expect(scene.code).toContain("Travel well");
    detachBrand("film");
    expect(loadFile("film").doc.brand?.library).toBeUndefined();
    expect((await saveBrand("film")).entry.version).toBe(entry.version);
  });

  it("separates local edits from upstream changes and refuses stale writes", async () => {
    const source = await setup("summer");
    const { entry } = await saveBrand("summer");
    const libraryId = entry.id;
    await importFolder({ id: "local" });
    const initial = await importBrand("local", { libraryId });
    writeFileSync(join(source, "scenes/text.ts"), 'export const copy = "Updated"');
    expect(listBrands("summer").sync?.state).toBe("ahead");
    const next = await saveBrand("summer");
    expect(listBrands("local").sync?.state).toBe("behind");
    expect(loadFile("local").doc.brand?.library?.version).toBe(entry.version);
    updateFile("local", (p) => {
      p.brand!.motion = "cut";
    });
    expect(listBrands("local").sync?.state).toBe("diverged");
    await expect(saveBrand("local")).rejects.toThrow(/other changes/);
    await expect(importBrand("local", { libraryId })).rejects.toThrow(/replace/);
    await expect(importBrand("local", { libraryId, force: true, baseVersion: initial.version })).rejects.toThrow(ConflictError);
    await expect(saveBrand("local", { libraryVersion: entry.version, force: true })).rejects.toThrow(/changed/);
    expect(() => deleteBrand(libraryId, entry.version)).toThrow(/changed/);
    expect(loadFile("local").doc.brand?.motion).toBe("cut");
    await importBrand("local", { libraryId, force: true, libraryVersion: next.entry.version });
    expect(listBrands("local").sync?.state).toBe("synced");
    expect(loadFile("local").doc.brand?.motion).toBeUndefined();
  });

  it("supports an unlinked project copy and avoids clobbering existing library ids", async () => {
    await setup("direct");
    await saveBrand("direct");
    await importFolder({ id: "alternate" });
    expect(listBrands("alternate").projects.some((p) => p.projectId === "direct")).toBe(true);
    const { brand } = await importBrand("alternate", { fromProject: "direct" });
    expect(brand.library).toBeUndefined();
    expect(checkReferences(loadFile("alternate").doc)).toEqual([]);
    const { entry } = await saveBrand("alternate");
    expect(entry.id).toBe("direct-2");
    deleteBrand("direct");
    expect(existsSync(brandMediaFile(entry.id, entry.brand.logos!.primary!)!)).toBe(true);
  });

  it("shares identical files even under different names without losing logo and prop aliases", async () => {
    const src = await setup("aliased");
    writeFileSync(join(src, "wordmark.PNG"), readFileSync(join(src, "mark.png")));
    updateFile("aliased", (p) => {
      p.assets.push({ id: "duplicate", kind: "image", path: "wordmark.PNG" });
      p.brand!.logos!.mark = "duplicate";
      p.brand!.graphics![1]!.assets!.push("duplicate");
      p.brand!.graphics![1]!.props = { items: [{ image: "mark" }, { image: "duplicate" }] };
    });
    const { entry } = await saveBrand("aliased");
    expect(entry.assets).toHaveLength(2);
    expect(listBrands(undefined, false).projects).toEqual([]);
    await importFolder({ id: "alias-copy" });
    const { brand, assetsAdded } = await importBrand("alias-copy", { libraryId: entry.id });
    expect(assetsAdded).toBe(2);
    expect(brand.logos!.mark).toBe(brand.logos!.primary);
    expect(brand.graphics![1]!.props).toEqual({ items: [{ image: brand.logos!.primary }, { image: brand.logos!.mark }] });
    expect(listBrands("alias-copy", false).sync?.state).toBe("synced");
    expect((await saveBrand("alias-copy")).entry.version).toBe(entry.version);
  });

  it("rejects missing dependencies, paths outside the project and nonportable runtime file calls before publishing", async () => {
    const folder = await setup("invalid");
    writeFileSync(join(folder, "scenes/Opener.tsx"), 'export const Opener = () => useScene().file("secret.svg")');
    await expect(saveBrand("invalid")).rejects.toThrow(/asset props/);
    updateFile("invalid", (doc) => {
      doc.brand!.fontFiles![0]!.path = "../elsewhere.woff2";
    });
    await expect(saveBrand("invalid")).rejects.toThrow(/invalid brand font/);
    rmSync(join(folder, "mark.png"));
    await expect(saveBrand("invalid")).rejects.toThrow(/Missing brand file/);
    expect(listBrands().entries.find((e) => e.id === "invalid")).toBeUndefined();
    expect(loadFile("invalid").doc.brand?.library).toBeUndefined();
  });
});
