import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sharp from "sharp";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createSetStagePreset, STAGE_IDS, type ProjectFile } from "@beatsheet/schema";

const home = mkdtempSync(join(tmpdir(), "beatsheet-set-engine-"));
const projectsDir = join(home, "projects");
const libraryDir = join(home, "library");
const PROJECT = "office-demo";
const PROJECT_B = "office-import";

let store: typeof import("../src/store.ts");
let make: typeof import("../src/make.ts");
let castfrom: typeof import("../src/castfrom.ts");
let castpack: typeof import("../src/castpack.ts");
let library: typeof import("../src/library.ts");
let ingest: typeof import("../src/ingest.ts");

async function tinyJpg(r: number, g: number, b: number): Promise<Buffer> {
  return sharp({ create: { width: 128, height: 72, channels: 3, background: { r, g, b } } }).jpeg({ quality: 85 }).toBuffer();
}

beforeAll(async () => {
  process.env.BEATSHEET_PROJECTS = projectsDir;
  process.env.BEATSHEET_HOME = home;
  process.env.BEATSHEET_LIBRARY = libraryDir;
  store = await import("../src/store.ts");
  make = await import("../src/make.ts");
  castfrom = await import("../src/castfrom.ts");
  castpack = await import("../src/castpack.ts");
  library = await import("../src/library.ts");
  ingest = await import("../src/ingest.ts");

  const preset = createSetStagePreset("home-office");
  const stages = Object.fromEntries(STAGE_IDS.map((k) => [k, { status: "todo" as const }])) as ProjectFile["cuts"][0]["stages"];
  const doc: ProjectFile = {
    schema: "beatsheet/0.2",
    id: PROJECT,
    title: "Home Office Demo",
    sources: [{ id: "src", path: join(projectsDir, PROJECT) }],
    brief: { goal: "Consistent multi-angle home office clips" },
    look: {
      cinematography: {
        camera: "ARRI Alexa 35",
        lens: "35mm Cooke S4",
        stock: "fine organic 35mm grain",
      },
    },
    assets: [],
    cast: [
      {
        id: "home-office",
        name: "Home Office",
        kind: "place",
        about: preset.about,
        spatial: preset.spatial,
        stage: preset.stage,
        views: preset.views,
        variants: [
          {
            id: "night",
            about: "Late night: dark outside window, warm glowing brass banker's lamp on desk",
          },
        ],
      },
    ],
    cuts: [
      {
        id: "main",
        name: "Main",
        recipe: "film",
        spine: "shots",
        spec: {},
        stages,
        formats: [{ id: "wide", label: "16:9", width: 1280, height: 720, fps: 24 }],
        tracks: [{ id: "pic", kind: "picture", label: "Picture" }],
        shots: [
          { id: "s1", track: "pic", duration: 4, fidelity: "idea", content: { kind: "placeholder", description: "Speaking at desk in @home-office:desk-reverse" } },
          { id: "s2", track: "pic", duration: 4, fidelity: "idea", content: { kind: "placeholder", description: "Wide move across @home-office" } },
        ],
        notes: [],
      },
    ],
  };
  store.createProject(PROJECT, doc);
  store.createProject(PROJECT_B, {
    ...doc,
    id: PROJECT_B,
    title: "Second Film",
    sources: [{ id: "src", path: join(projectsDir, PROJECT_B) }],
    cast: [],
    cuts: [{ ...doc.cuts[0]!, shots: [] }],
  });
});

afterAll(() => {
  rmSync(home, { recursive: true, force: true });
});

describe("Multi-angle Set engine pipeline", () => {
  it("saves 3D clay guides, builds star-topology light-inverted angle prompts, relights variants 1:1, composites room sheets, and syncs through shared library", async () => {
    // 1. Save a 3D clay guide for the master view and desk-reverse view.
    const clayMaster = `data:image/jpeg;base64,${(await tinyJpg(140, 142, 148)).toString("base64")}`;
    const clayRev = `data:image/jpeg;base64,${(await tinyJpg(130, 134, 140)).toString("base64")}`;
    const savedMasterGuide = await castfrom.saveSetGuide(PROJECT, "home-office", { data: clayMaster, view: "master" });
    const savedRevGuide = await castfrom.saveSetGuide(PROJECT, "home-office", { data: clayRev, view: "desk-reverse" });
    expect(savedMasterGuide.asset.provenance?.source).toBe("synth");

    // 2. set-hero request uses the master clay guide + global cinematography lock.
    const heroReq = make.requestFor(PROJECT, { op: "image", sheet: "home-office", sheetKind: "set-hero" });
    expect(heroReq.refs).toEqual([savedMasterGuide.asset.id]);
    expect(heroReq.aspect).toBe("16:9");
    expect(heroReq.sent).toContain("ARRI Alexa 35");
    expect(heroReq.sent).toContain("3D greybox camera layout guide");

    // Seed settled master + cutaway + reverse + ots assets on the set to verify downstream stages.
    const pDir = join(projectsDir, PROJECT);
    const mkImg = async (name: string, rgb: [number, number, number]) => {
      const f = join(pDir, `${name}.jpg`);
      writeFileSync(f, await tinyJpg(...rgb));
      return (await ingest.addAsset(PROJECT, f, { id: name, provenance: { source: "generated", op: "image", editDepth: name === "cutaway-1" ? 1 : 0 } })).id;
    };
    const masterId = await mkImg("master-plate", [190, 170, 140]);
    const cutawayId = await mkImg("cutaway-1", [180, 175, 165]);
    const revId = await mkImg("reverse-plate", [170, 155, 130]);
    const otsId = await mkImg("ots-plate", [200, 190, 175]);
    const nightMasterId = await mkImg("master-night", [40, 45, 65]);

    store.updateFile(PROJECT, (d) => {
      const off = d.cast!.find((m) => m.id === "home-office")!;
      off.cutaway = cutawayId;
      off.views!.find((v) => v.id === "master")!.asset = masterId;
      off.views!.find((v) => v.id === "desk-reverse")!.asset = revId;
      off.views!.find((v) => v.id === "ots-desk")!.asset = otsId;
      off.variants![0]!.views = [{ id: "master", label: "Master corner", anchor: true, asset: nightMasterId }];
    });

    // 3. set-cutaway request anchors on the settled master view (without forcing scene cinematography).
    const cutReq = make.requestFor(PROJECT, { op: "image", sheet: "home-office", sheetKind: "set-cutaway" });
    expect(cutReq.refs).toEqual([masterId]);
    expect(cutReq.sent).toContain("isometric open-top architectural cutaway");
    expect(cutReq.sent).not.toContain("ARRI Alexa 35");

    // 4. set-view request (via shorthand "@home-office:desk-reverse") uses star topology [master, clayGuide, cutaway],
    //    flips light direction (north window is BEHIND camera), excludes north wall from visible walls, and avoids false editDepth >= 2!
    const revReq = make.requestFor(PROJECT, { op: "image", sheet: "home-office:desk-reverse" });
    expect(revReq.refs).toEqual([masterId, savedRevGuide.asset.id, cutawayId]);
    expect(revReq.sent).toContain("BEHIND the camera");
    expect(revReq.sent).toContain("Behind the camera (NOT visible in this frame");
    expect(revReq.sent).toContain("north wall");
    expect(revReq.editDepth).toBe(1);

    // 5. State variant 1:1 relight (`home-office/night`, view `desk-reverse`) anchors directly on base daylight plate + night master mood!
    const nightRevReq = make.requestFor(PROJECT, { op: "image", sheet: "home-office/night", sheetKind: "set-view", view: "desk-reverse" });
    expect(nightRevReq.refs).toEqual([revId, nightMasterId]);
    expect(nightRevReq.sent).toContain("pixel-for-pixel");
    expect(nightRevReq.sent).toContain("warm glowing brass banker's lamp");
    expect(nightRevReq.editDepth).toBe(1);

    // 5b. Redress / era-transformation variant (`home-office/modern`, `setMode: "redress"`):
    //     - master transforms from [baseMaster, masterClayGuide] locking ONLY the room shell & camera framing
    //     - secondary angle WITH clay guide uses [modernMaster, revClayGuide] (zero 90s clutter!) + physical light flip + editDepth 1
    //     - secondary angle WITHOUT clay guide falls back to [modernMaster, baseOtsPlate] keeping ONLY walls/framing
    const modernMasterId = await mkImg("master-modern", [235, 235, 230]);
    store.updateFile(PROJECT, (d) => {
      const off = d.cast!.find((m) => m.id === "home-office")!;
      off.about = "Depressing 1990s home office with beige CRT monitor and dim blinds";
      off.variants!.push({
        id: "modern",
        setMode: "redress",
        about: "Bright modern minimalist home office with oak sit-stand desk, ultrawide flatscreen monitor, ergonomic chair, bright natural daylight",
      });
    });

    const modernHeroReq = make.requestFor(PROJECT, { op: "image", sheet: "home-office/modern", sheetKind: "set-hero" });
    expect(modernHeroReq.refs).toEqual([masterId, savedMasterGuide.asset.id]);
    expect(modernHeroReq.sent).toContain("Keep ONLY the architectural room shell and camera geometry");
    expect(modernHeroReq.sent).toContain("Completely REPLACE all dated furniture");
    expect(modernHeroReq.sent).toContain("oak sit-stand desk");
    expect(modernHeroReq.sent).not.toContain("Depressing 1990s");
    expect(modernHeroReq.editDepth).toBe(1);

    // Lock modern master (simulating editDepth: 1 from base master) and verify secondary angles avoid false edit-washing warnings.
    store.updateFile(PROJECT, (d) => {
      const modAsset = d.assets.find((a) => a.id === modernMasterId)!;
      modAsset.provenance = { source: "generated", op: "image", editDepth: 1, rootAsset: masterId };
      const mod = d.cast!.find((m) => m.id === "home-office")!.variants!.find((v) => v.id === "modern")!;
      mod.views = [{ id: "master", label: "Master corner", anchor: true, asset: modernMasterId }];
    });

    const modernRevReq = make.requestFor(PROJECT, { op: "image", sheet: "home-office/modern", sheetKind: "set-view", view: "desk-reverse" });
    expect(modernRevReq.refs).toEqual([modernMasterId, savedRevGuide.asset.id]); // clay guide instead of 90s reverse plate!
    expect(modernRevReq.sent).toContain("BEHIND the camera");
    expect(modernRevReq.sent).toContain("oak sit-stand desk");
    expect(modernRevReq.sent).not.toContain("Depressing 1990s");
    expect(modernRevReq.editDepth).toBe(1);

    const modernOtsReq = make.requestFor(PROJECT, { op: "image", sheet: "home-office/modern", sheetKind: "set-view", view: "ots-desk" });
    expect(modernOtsReq.refs).toEqual([modernMasterId, otsId]); // no clay guide on ots-desk -> falls back to base shell plate
    expect(modernOtsReq.sent).toContain("match ONLY its camera position, framing, walls");
    expect(modernOtsReq.sent).not.toContain("Depressing 1990s");
    expect(modernOtsReq.editDepth).toBe(1);

    // 6. Shot using bare @home-office packs a procedural multi-angle set-sheet composite cached via sharp!
    const shotBareReq = make.requestFor(PROJECT, { op: "image", shot: "s2" }, { pictures: 4, strategy: "split-360" });
    expect(shotBareReq.packedRefs).toHaveLength(1);
    expect(shotBareReq.packedRefs![0]!.kind).toBe("set-sheet");
    const { project } = store.loadProject(PROJECT);
    const compPath = await castpack.resolvePackedRef(project, pDir, shotBareReq.packedRefs![0]!);
    expect(existsSync(compPath)).toBe(true);
    const meta = await sharp(compPath).metadata();
    expect(meta.width).toBe(1536);
    expect(meta.height).toBe(864);

    // 7. Shot using targeted @home-office:desk-reverse sends ONLY that single view plate (1 slot, zero opposite walls).
    const shotRevReq = make.requestFor(PROJECT, { op: "image", shot: "s1" }, { pictures: 4, strategy: "split-360" });
    expect(shotRevReq.packedRefs).toHaveLength(1);
    expect(shotRevReq.packedRefs![0]!.kind).toBe("asset");
    expect(shotRevReq.refs).toEqual([revId]);

    // 8. Save the set to the workspace shared library and import it into a second project with all stage/view/guide assets intact.
    const saved = await library.saveToLibrary(PROJECT, "home-office");
    expect(saved.entry.stage?.preset).toBe("home-office");
    expect(saved.entry.views?.length).toBeGreaterThanOrEqual(3);
    const imported = await library.importFromLibrary(PROJECT_B, saved.entry.id);
    expect(imported.member.stage?.width).toBe(4.2);
    expect(imported.member.cutaway).toBeTruthy();
    expect(imported.member.views?.find((v) => v.id === "desk-reverse")?.guide).toBeTruthy();
  });
});
