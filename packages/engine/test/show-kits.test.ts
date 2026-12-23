import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, expect, it } from "vitest";
import { insertShowScene } from "@beatsheet/schema";

const root = mkdtempSync(join(tmpdir(), "beatsheet-show-kits-"));
process.env.BEATSHEET_PROJECTS = join(root, "projects");
process.env.BEATSHEET_LIBRARY = join(root, "library");
process.env.BEATSHEET_HOME = join(root, "settings");
process.env.BEATSHEET_RUNTIME = join(root, "runtime");
const { importFolder } = await import("../src/ingest.ts");
const { importShowScene, listShowKits, saveShowScene } = await import("../src/show-kits.ts");
const { startServer } = await import("../src/http.ts");
const { designChecks } = await import("../src/review.ts");
const { loadProject, saveProject } = await import("../src/store.ts");
afterAll(() => rmSync(root, { recursive: true, force: true }));

it("ships whole plates, copies a scene into the project and saves it to a personal kit without its screen", async () => {
  await importFolder({ id: "trial", recipe: "film", formats: ["vertical", "landscape"] });
  const { project: p, version, dir } = loadProject("trial");
  const origin = await startServer();
  const kit = listShowKits().find((k) => k.id === "side-a")!;
  for (const s of kit.scenes) {
    expect(s.props.plates).toHaveLength(2);
    for (const plate of s.props.plates) {
      if (s.props.screen) expect(plate.trackCorners).toHaveLength(plate.frames);
      expect(kit.assets.some((a) => a.id === plate.asset)).toBe(true);
    }
  }
  const move = kit.scenes.find((s) => s.id === "turntable")!;
  for (const plate of move.props.plates) {
    expect(plate.fps).toBe(30);
    expect(plate.frames).toBe(move.duration * plate.fps);
    plate.trackCorners!.forEach(({ t }, i) => expect(t).toBeCloseTo(i / plate.fps, 6));
  }
  const args = { kit: kit.id, scene: "turntable", version: kit.version };
  expect(() => importShowScene(p, { ...args, version: "old" })).toThrow(/changed/);
  const { assets, scene } = importShowScene(p, args);
  expect(loadProject("trial").version).toBe(version);
  expect(assets).toHaveLength(3);
  p.assets.push(...assets);
  const shot = insertShowScene(p, scene, { kind: "time", t: 0 });
  expect(designChecks(p)).toEqual([]);
  const saved = saveProject("trial", p, version);
  // Warming a preview must not change which bytes a decoder sees on its next range request.
  const plate = scene.props.plates[0]!;
  const url = origin + "/media/trial/asset/" + plate.asset + "/proxy";
  const first = await fetch(url, { headers: { range: "bytes=0-31" } });
  mkdirSync(join(dir, ".cache/proxy"), { recursive: true });
  writeFileSync(join(dir, ".cache/proxy", plate.asset + ".mp4"), "alternate proxy");
  const next = await fetch(url, { headers: { range: "bytes=32-63" } });
  expect(Buffer.concat([Buffer.from(await first.arrayBuffer()), Buffer.from(await next.arrayBuffer())]))
    .toEqual(readFileSync(assets.find((a) => a.id === plate.asset)!.path).subarray(0, 64));
  expect(importShowScene(p, args).assets).toEqual([]);
  const source = scene.props.plates[0]!.blend!;
  expect(existsSync(join(dir, source))).toBe(true);
  expect(scene.props.plates[1]!.blend).toBe(source);
  const opt = { shot: shot.id, name: "Tour", role: "demo", sceneName: "Phone" };
  const personal = saveShowScene(p, opt);
  expect(personal.assets).toHaveLength(2);
  expect(JSON.stringify(personal)).not.toContain(scene.props.screen);
  expect(JSON.stringify(personal)).not.toContain(dir);
  const edit = { ...opt, kit: personal.id, version: personal.version };
  saveShowScene(p, edit);
  expect(() => saveShowScene(p, edit)).toThrow(/changed/);
  const newest = listShowKits().find((k) => k.id === personal.id)!;
  expect(newest.scenes.map((s) => s.id)).toEqual(["phone", "phone-2"]);
  expect(newest.assets).toHaveLength(2);
  expect(loadProject("trial").version).toBe(saved.version);
});

it("rejects changed library bytes while previously imported copies remain playable", async () => {
  const p = await importFolder({ id: "new", recipe: "film" });
  const { id: builtin, version } = listShowKits().find((k) => k.id === "side-a")!;
  const batch = importShowScene(p, { kit: builtin, version, scene: "wipe" });
  p.assets.push(...batch.assets);
  const shot = insertShowScene(p, batch.scene, { kind: "time", t: 0 });
  const fields = { shot: shot.id, sceneName: "Record", role: "transition" };
  expect(() => saveShowScene(p, { ...fields, kit: builtin, version })).toThrow(/personal kit/);
  const kit = saveShowScene(p, { ...fields, name: "Radio" });
  const original = readFileSync(batch.assets[0]!.path);
  writeFileSync(join(root, "library", "show-kits", kit.assets[0]!.path), "corrupt");
  expect(() => importShowScene(p, { kit: kit.id, version: kit.version, scene: "record" })).toThrow(/changed/);
  expect(readFileSync(batch.assets[0]!.path).equals(original)).toBe(true);
});
