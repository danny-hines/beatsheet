import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { SFX_ALIASES, SFX_CATALOG, STAGE_IDS, type ProjectFile } from "@beatsheet/schema";

const home = join(tmpdir(), `beatsheet-sounds-test-${process.pid}-${Date.now().toString(36)}`);
const projectsDir = join(home, "projects");
const libraryRoot = join(home, "library");
const localSfxDir = join(home, "my-sfx-pack");
const PROJECT = "sfx-proj";

let sounds: typeof import("../src/sounds.ts");
let store: typeof import("../src/store.ts");

beforeAll(async () => {
  process.env.BEATSHEET_HOME = home;
  process.env.BEATSHEET_PROJECTS = projectsDir;
  process.env.BEATSHEET_LIBRARY = libraryRoot;
  mkdirSync(projectsDir, { recursive: true });
  mkdirSync(join(localSfxDir, "Foley", "Footsteps"), { recursive: true });
  mkdirSync(join(localSfxDir, "Doors"), { recursive: true });
  mkdirSync(join(libraryRoot, "sfx", "Custom"), { recursive: true });

  sounds = await import("../src/sounds.ts");
  store = await import("../src/store.ts");

  // Populate fake local SFX library with real audio files from the built-in pack.
  const srcA = sounds.builtinSfxFile("props-book-close")!;
  const srcB = sounds.builtinSfxFile("mechanical-latch-heavy")!;
  const srcC = sounds.builtinSfxFile("whoosh-fast-hard")!;
  copyFileSync(srcA, join(localSfxDir, "Foley", "Footsteps", "Gravel_Step_Soft_01.flac"));
  copyFileSync(srcB, join(localSfxDir, "Doors", "Heavy_Wooden_Door_Latch.flac"));
  copyFileSync(srcC, join(libraryRoot, "sfx", "Custom", "Jet_Pass_By.flac"));

  const stages = Object.fromEntries(STAGE_IDS.map((s) => [s, { status: "done" }])) as ProjectFile["cuts"][number]["stages"];
  const doc: ProjectFile = {
    schema: "beatsheet/0.2",
    id: PROJECT,
    title: "SFX Library Test",
    sources: [],
    brief: { goal: "Test local SFX search and import" },
    assets: [],
    cuts: [
      {
        id: "main",
        name: "Main",
        recipe: "film",
        spec: {},
        formats: [{ id: "16x9", label: "Wide", width: 1920, height: 1080, fps: 30 }],
        stages,
        spine: "shots",
        tracks: [{ id: "pic", kind: "picture", label: "Picture" }],
        shots: [{ id: "s1", track: "pic", duration: 4, fidelity: "rough", content: { kind: "text", text: "Hi" } }],
        notes: [],
      },
    ],
  };
  store.createProject(PROJECT, doc);
});

afterAll(() => {
  rmSync(home, { recursive: true, force: true });
});

describe("built-in FLAC SFX pack and local SFX library", () => {
  it("ships an on-disk FLAC file for every one of the 327 catalog entries and resolves all 23 legacy aliases", () => {
    for (const entry of SFX_CATALOG) {
      const f = sounds.builtinSfxFile(entry.id);
      expect(f, `missing file for ${entry.id}`).toBeTruthy();
      expect(existsSync(f!)).toBe(true);
    }
    for (const alias of Object.keys(SFX_ALIASES)) {
      const f = sounds.builtinSfxFile(alias);
      expect(f, `missing file for alias ${alias}`).toBeTruthy();
      expect(existsSync(f!)).toBe(true);
    }
  });

  it("keeps every catalog duration true to its 48 kHz 16-bit FLAC", () => {
    for (const entry of SFX_CATALOG) {
      // STREAMINFO is always first: 20 bits of sample rate, 3 of channels, 5 of bit depth, 36 of total samples.
      const head = readFileSync(sounds.builtinSfxFile(entry.id)!).subarray(18, 26);
      const bits = head.readBigUInt64BE(0);
      expect(Number(bits >> 44n), entry.id).toBe(48_000);
      expect(Number((bits >> 36n) & 31n) + 1, entry.id).toBe(16);
      expect(Math.abs(Number(bits & 0xfffffffffn) / 48_000 - entry.duration), entry.id).toBeLessThan(0.002);
    }
  });

  it("lists the source of every recorded one-shot, with markers measured from its file", async () => {
    const { computeAudioMarkers } = await import("../src/audio.ts");
    const license = readFileSync(join(sounds.SFX_DIR, "LICENSE.md"), "utf8");
    const recorded = license.split("### Recorded one-shots")[1]!.split("\n### ")[0]!;
    const ids = [...recorded.matchAll(/`([a-z0-9-]+)\.flac`/g)].map((m) => m[1]!);
    expect(ids.length).toBe(33);
    expect(license).toContain(`### Synthesised one-shots (${320 - ids.length} sounds)`);
    for (const id of ids) {
      const entry = SFX_CATALOG.find((e) => e.id === id)!;
      const measured = (await computeAudioMarkers(sounds.builtinSfxFile(id)!))!;
      for (const k of ["onset", "peak", "tailEnd"] as const) expect(Math.abs(measured[k] - entry.markers[k]), `${id} ${k}`).toBeLessThan(0.005);
      expect(entry.syncAt, id).toBe(entry.syncMeets === "action-start" ? entry.markers.onset : entry.markers.peak);
    }
  });

  it("indexes configured local SFX folders + workspace library/sfx, searches across all sources, and imports with markers + dedupe", async () => {
    // Workspace library/sfx/ shows up automatically.
    const initialFolders = sounds.listSoundFolders(true);
    expect(initialFolders.some((f) => f.workspace && f.count === 1)).toBe(true);

    // Add a user folder in Settings -> Sounds.
    const added = sounds.addSoundFolder(localSfxDir, "My Foley Pack");
    expect(added.count).toBe(2);
    expect(added.exists).toBe(true);

    // Search finds local files by folder hierarchy + filename tokens AND lazily probes duration.
    const stepSearch = await sounds.searchSfx({ query: "gravel footsteps", source: "local" });
    expect(stepSearch.hits.length).toBe(1);
    const hit = stepSearch.hits[0]!;
    expect(hit.source).toBe("local");
    expect(hit.name).toBe("Gravel Step Soft 01");
    expect(hit.folderLabel).toBe("My Foley Pack");
    expect(hit.duration).toBeGreaterThan(0.05);
    expect(hit.localId).toBeTruthy();

    // Workspace SFX search works too.
    const wsSearch = await sounds.searchSfx({ query: "jet pass", source: "local" });
    expect(wsSearch.hits.some((h) => h.name === "Jet Pass By")).toBe(true);

    // Built-in search works for both studio sounds and ambient beds.
    const beds = await sounds.searchSfx({ query: "rain", loopable: true });
    expect(beds.hits.some((h) => h.id === "bed-rain-soft")).toBe(true);

    // Safe localId resolution rejects unknown/traversal ids.
    expect(sounds.resolveLocalSfxFile("local:fake:../../etc/passwd")).toBeUndefined();
    expect(sounds.resolveLocalSfxFile(hit.localId!)?.file).toContain("Gravel_Step_Soft_01.flac");

    // Import into project copies into projects/<id>/sfx/, computes audioMarkers, and deduplicates repeat imports.
    const first = await sounds.importSfx(PROJECT, { localId: hit.localId! });
    expect(first.reused).toBe(false);
    expect(first.asset.kind).toBe("sfx");
    expect(first.asset.audioMarkers).toBeDefined();
    expect(existsSync(first.asset.path)).toBe(true);

    const second = await sounds.importSfx(PROJECT, { localId: hit.localId! });
    expect(second.reused).toBe(true);
    expect(second.asset.id).toBe(first.asset.id);

    // Project SFX search now includes the imported sound.
    const projSearch = await sounds.searchSfx({ query: "gravel", source: "project", project: PROJECT });
    expect(projSearch.hits.some((h) => h.id === first.asset.id)).toBe(true);

    // Removing folder clears it from Settings.
    const afterRemove = sounds.removeSoundFolder(added.id);
    expect(afterRemove.some((f) => f.id === added.id)).toBe(false);
  });
});
