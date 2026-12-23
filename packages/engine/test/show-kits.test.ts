import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, expect, it } from "vitest";
import { insertShowScene, type ShowKit, type ShowScene, type Asset } from "@beatsheet/schema";

const root = mkdtempSync(join(tmpdir(), "beatsheet-show-kits-"));
process.env.BEATSHEET_PROJECTS = join(root, "projects");
process.env.BEATSHEET_LIBRARY = join(root, "library");
process.env.BEATSHEET_HOME = join(root, "settings");
process.env.BEATSHEET_RUNTIME = join(root, "runtime");
const { importFolder } = await import("../src/ingest.ts");
const { importShowScene, listShowKits, saveShowScene, showMediaFile } = await import("../src/show-kits.ts");
const { startServer } = await import("../src/http.ts");
const { designChecks } = await import("../src/review.ts");
const { loadProject, saveProject } = await import("../src/store.ts");
afterAll(() => rmSync(root, { recursive: true, force: true }));

it("previews the actual shipped plates, isolates source files and attaches the selected scene in a single Studio edit", async () => {
  await importFolder({ id: "trial", recipe: "film", formats: ["vertical", "landscape"] });
  const { project: p, version, dir } = loadProject("trial");
  const origin = await startServer();
  const post = (op: string, args: object) => fetch(origin + "/api/projects/trial/show-kit/" + op, {
    method: "POST", headers: { "x-beatsheet": "1", "content-type": "application/json" }, body: JSON.stringify(args),
  });
  const { kits } = await (await fetch(origin + "/api/show-kits")).json() as { kits: ShowKit[] };
  const kit = kits.find((k) => k.id === "side-a")!;
  for (const s of kit.scenes) {
    expect(s.props.plates).toHaveLength(2);
    for (const plate of s.props.plates) {
      if (s.props.screen) expect(plate.trackCorners).toHaveLength(plate.frames);
      expect(showMediaFile(kit.id, plate.asset)?.file).toBeTruthy();
    }
  }
  const move = kit.scenes.find((s) => s.id === "turntable")!;
  for (const plate of move.props.plates) {
    expect(plate.fps).toBe(30);
    expect(plate.frames).toBe(move.duration * plate.fps);
    plate.trackCorners!.forEach(({ t }, i) => expect(t).toBeCloseTo(i / plate.fps, 6));
  }
  const base = origin + "/media/_shows/side-a/project/trial/asset/";
  const video = await fetch(base + kit.scenes[0]!.props.plates[0]!.asset + "/proxy", { headers: { range: "bytes=0-31" } });
  expect(video.status).toBe(206);
  expect((await video.arrayBuffer()).byteLength).toBe(32);
  expect((await fetch(base + "deck.blend/original")).status).toBe(404);
  const args = { kit: kit.id, scene: "turntable", version: kit.version, cut: p.cut.id, baseVersion: version };
  expect((await post("import", { ...args, version: "old" })).status).toBe(409);
  expect((await post("import", { ...args, baseVersion: "old" })).status).toBe(409);
  const data = await post("import", args);
  expect(data.status).toBe(200);
  const { assets, scene } = await data.json() as { assets: Asset[]; scene: ShowScene };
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
  const opt = { shot: shot.id, name: "Tour", role: "demo", sceneName: "Phone", baseVersion: saved.version };
  const result = await post("save", opt);
  expect(result.status).toBe(200);
  const { kit: personal } = await result.json() as { kit: ShowKit };
  expect(personal.assets).toHaveLength(2);
  expect(JSON.stringify(personal)).not.toContain(scene.props.screen);
  expect(JSON.stringify(personal)).not.toContain(dir);
  expect((await fetch(origin + "/media/_shows/" + personal.id + "/project/trial/asset/" + scene.props.screen + "/image")).status).toBe(200);
  const edit = { ...opt, kit: personal.id, version: personal.version };
  expect((await post("save", edit)).status).toBe(200);
  expect((await post("save", edit)).status).toBe(409);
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
  const media = showMediaFile(kit.id, kit.assets[0]!.id)!;
  const original = readFileSync(batch.assets[0]!.path);
  writeFileSync(media.file, "corrupt");
  expect(() => importShowScene(p, { kit: kit.id, version: kit.version, scene: "record" })).toThrow(/changed/);
  expect(readFileSync(batch.assets[0]!.path).equals(original)).toBe(true);
});
