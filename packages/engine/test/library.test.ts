import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sharp from "sharp";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { checkLibrary, checkReferences, parseLibrary, realPeople, SCHEMA_VERSION, STAGE_IDS, type Cut, type ProjectFile } from "@beatsheet/schema";

const root = mkdtempSync(join(tmpdir(), "beatsheet-library-test-"));
process.env.BEATSHEET_PROJECTS = join(root, "projects");
process.env.BEATSHEET_LIBRARY = join(root, "library");

const {
  beatsheetHandler,
  castOf,
  createProject,
  deleteLibraryEntry,
  getLibraryEntry,
  importCastFromProject,
  importFromLibrary,
  libraryDir,
  librarySyncStatus,
  listLibrary,
  listProjectCast,
  loadFile,
  loadLibrary,
  saveToLibrary,
  trashPlan,
  updateFile,
  updateLibraryEntry,
} = await (async () => {
  const engine = await import("../src/index.ts");
  const schema = await import("@beatsheet/schema");
  return { ...engine, castOf: schema.castOf };
})();

async function makeJpg(file: string, r: number, g: number, b: number) {
  mkdirSync(join(file, ".."), { recursive: true });
  await sharp({ create: { width: 120, height: 120, channels: 3, background: { r, g, b } } }).jpeg().toFile(file);
}

function emptyProject(id: string, title: string, extra?: Partial<ProjectFile>): ProjectFile {
  const stages = Object.fromEntries(STAGE_IDS.map((s) => [s, { status: "todo" as const }])) as Cut["stages"];
  return {
    schema: SCHEMA_VERSION,
    id,
    title,
    sources: [],
    brief: { goal: title },
    assets: [],
    cuts: [
      {
        id: "main",
        name: "Main cut",
        recipe: "film",
        spec: {},
        formats: [{ id: "landscape", label: "16:9", width: 1920, height: 1080, fps: 24 }],
        stages,
        spine: "shots",
        tracks: [{ id: "pic", kind: "picture", label: "Picture" }],
        shots: [],
        notes: [],
      },
    ],
    ...extra,
  };
}

let portraitA = "";
let faceSheetA = "";
let faceSheetA2 = "";
let outfitSheetA = "";
let seenPhotoA = "";
let rawVideoA = "";

beforeAll(async () => {
  const srcMedia = join(root, "footage");
  portraitA = join(srcMedia, "portrait.jpg");
  faceSheetA = join(srcMedia, "face-sheet.jpg");
  faceSheetA2 = join(srcMedia, "face-sheet-v2.jpg");
  outfitSheetA = join(srcMedia, "outfit-sheet.jpg");
  seenPhotoA = join(srcMedia, "sam-photo.jpg");
  rawVideoA = join(srcMedia, "raw-clip.mp4");

  await makeJpg(portraitA, 220, 120, 80);
  await makeJpg(faceSheetA, 140, 140, 140);
  await makeJpg(faceSheetA2, 145, 142, 138);
  await makeJpg(outfitSheetA, 40, 60, 90);
  await makeJpg(seenPhotoA, 90, 180, 120);
  writeFileSync(rawVideoA, Buffer.from("fake-video-bytes"));

  createProject(
    "proj-a",
    emptyProject("proj-a", "Episode One", {
      sources: [{ id: "footage", path: srcMedia }],
      assets: [
        { id: "a-portrait", kind: "image", path: portraitA, label: "Sam portrait", provenance: { source: "generated", model: "nano-banana-2" } },
        { id: "a-face", kind: "image", path: faceSheetA, label: "Sam 360 face", provenance: { source: "generated", model: "nano-banana-2" } },
        { id: "a-outfit", kind: "image", path: outfitSheetA, label: "Cloak turnaround", provenance: { source: "generated", model: "nano-banana-2" } },
        {
          id: "a-seen-photo",
          kind: "image",
          source: "footage",
          path: "sam-photo.jpg",
          label: "Sam photo",
          provenance: { source: "import" },
          subjects: [{ id: "face-1", label: "Sam", kind: "face", samples: [[0, 0.2, 0.2, 0.4, 0.4]] }],
        },
        {
          id: "a-raw-clip",
          kind: "video",
          source: "footage",
          path: "raw-clip.mp4",
          label: "Raw footage",
          provenance: { source: "import" },
          transcript: { by: "whisper", at: "2026-11-29T10:00:00.000Z", words: 12 },
          subjects: [{ id: "face-clip", label: "Sam", kind: "face", samples: [[0, 0.2, 0.2, 0.4, 0.4]] }],
        },
      ],
      cast: [
        { id: "cinematic", name: "35mm Film", kind: "style", about: "35mm Kodak Vision3 500T, natural grain" },
        {
          id: "cloak",
          name: "Inquisitor Cloak",
          kind: "wardrobe",
          about: "Heavy black Renaissance hooded robe with silver clasp",
          outfitSheet: "a-outfit",
          variants: [{ id: "tattered", about: "mud-spattered hem and torn sleeve", outfitSheet: "a-outfit" }],
        },
        {
          id: "sam",
          name: "Sam",
          kind: "character",
          about: "Man in his thirties, dark curly hair, narrow jaw",
          portrait: "a-portrait",
          faceSheet: "a-face",
          outfit: "cloak",
          style: "cinematic",
          voice: "elevenlabs:sam-voice",
          voiceProfile: "warm baritone, unhurried pace",
          seen: [
            { asset: "a-seen-photo", subject: "face-1" },
            { asset: "a-raw-clip", subject: "face-clip" },
          ],
          heard: [{ asset: "a-raw-clip", speaker: "speaker_0" }],
          variants: [{ id: "storm", about: "soaked in rain", outfit: "cloak/tattered" }],
        },
      ],
    }),
  );

  createProject(
    "proj-b",
    emptyProject("proj-b", "Episode Two", {
      // Pre-populate a colliding "@sam" to verify collision-free import and ref remapping.
      cast: [{ id: "sam", name: "Existing Sam", kind: "character", about: "someone else" }],
    }),
  );

  createProject("proj-c", emptyProject("proj-c", "Episode Three"));
});

afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

describe("workspace shared cast & sets library", () => {
  it("saves a character with transitive wardrobe & style dependencies, deduplicates media, and reports synced immediately", async () => {
    const saved = await saveToLibrary("proj-a", "sam", { tags: ["series-1"] });
    expect(saved.entry.id).toBe("sam");
    expect(saved.entry.tags).toEqual(["series-1"]);
    expect(saved.deps.map((d) => d.id).sort()).toEqual(["cinematic", "cloak"]);

    // Library validates cleanly and omits raw project video/transcript links while preserving image seen + subjects.
    const { file } = loadLibrary();
    expect(parseLibrary(file).ok).toBe(true);
    expect(checkLibrary(file)).toEqual([]);
    const libSam = file.cast.find((m) => m.id === "sam")!;
    expect(libSam.heard).toBeUndefined();
    expect(libSam.seen).toHaveLength(1);
    const seenAsset = file.assets.find((a) => a.id === libSam.seen![0]!.asset)!;
    expect(seenAsset.kind).toBe("image");
    expect(seenAsset.subjects?.[0]?.id).toBe("face-1");

    // Identical media (cloak's plain + tattered both use a-outfit) is deduplicated in library/media/.
    const mediaFiles = readdirSync(join(libraryDir(), "media"));
    expect(mediaFiles).toHaveLength(4); // portrait, faceSheet, outfitSheet, seenPhoto

    // Source project now carries library links and reports "synced" with zero false positives.
    const statusA = librarySyncStatus("proj-a");
    expect(statusA.sam?.state).toBe("synced");
    expect(statusA.cloak?.state).toBe("synced");
    expect(statusA.cinematic?.state).toBe("synced");

    const listed = listLibrary({ kind: "character", query: "series-1" });
    expect(listed.entries.map((e) => e.id)).toEqual(["sam"]);
    expect(listed.entries[0]?.hasFaceSheet).toBe(true);
    expect(listed.entries[0]?.hasPortrait).toBe(true);
    expect(getLibraryEntry("sam").deps).toHaveLength(2);
  });

  it("imports into another project with collision-safe ids, valid references, preserved realPeople, and safe trashPlan", async () => {
    const imported = await importFromLibrary("proj-b", "sam");
    // "@sam" was taken in proj-b, so the imported copy becomes "@sam-2" while dependencies come along cleanly.
    expect(imported.member.id).toBe("sam-2");
    expect(imported.member.library?.id).toBe("sam");
    expect(imported.member.outfit).toBe("cloak");
    expect(imported.member.style).toBe("cinematic");
    expect(imported.deps.map((d) => d.id).sort()).toEqual(["cinematic", "cloak"]);
    expect(imported.assetsAdded).toBe(4);

    const { doc: docB } = loadFile("proj-b");
    expect(checkReferences(docB)).toEqual([]);

    // Real-person detection still triggers in proj-b because the seen photo & subject track were copied.
    const uses = castOf("@sam-2 walks down the hall", docB.cast);
    expect(realPeople(uses, docB.assets)).toEqual(["Sam"]);

    // Imported copies live under made/library/ so trashPlan is NEVER blocked by imported cast photos.
    expect(trashPlan("proj-b").blocked).toBeUndefined();

    // Immediately synced despite different local @id ("sam-2" vs "sam").
    expect(librarySyncStatus("proj-b")["sam-2"]?.state).toBe("synced");
  });

  it("tracks ahead, behind, diverged states and supports Push and Pull in place", async () => {
    // Give proj-b a shot referencing @sam-2 so we verify pull preserves local id and shot integrity.
    updateFile("proj-b", (d) => {
      d.cuts[0]!.shots.push({
        id: "s1",
        track: "pic",
        fidelity: "idea",
        content: { kind: "generated", prompt: "@sam-2 opens the door" },
      });
    });

    // 1. Edit @sam in proj-a (swap in a newer face sheet + refine about).
    updateFile("proj-a", (d) => {
      d.assets.push({ id: "a-face-v2", kind: "image", path: faceSheetA2, label: "Sam 360 face v2", provenance: { source: "generated", model: "nano-banana-2" } });
      const m = d.cast!.find((x) => x.id === "sam")!;
      m.faceSheet = "a-face-v2";
      m.about = "Man in his thirties, dark curly hair, silver scar on left brow";
    });
    expect(librarySyncStatus("proj-a").sam?.state).toBe("ahead");
    expect(librarySyncStatus("proj-b")["sam-2"]?.state).toBe("synced");

    // 2. Push from proj-a → proj-a becomes synced, proj-b becomes behind.
    const pushed = await saveToLibrary("proj-a", "sam");
    expect(librarySyncStatus("proj-a").sam?.state).toBe("synced");
    expect(librarySyncStatus("proj-b")["sam-2"]?.state).toBe("behind");
    expect(librarySyncStatus("proj-b")["sam-2"]?.libraryVersion).toBe(pushed.entry.version);

    // 3. Edit @sam-2 in proj-b locally too → proj-b becomes diverged.
    updateFile("proj-b", (d) => {
      d.cast!.find((x) => x.id === "sam-2")!.about = "Local diverged edit";
    });
    expect(librarySyncStatus("proj-b")["sam-2"]?.state).toBe("diverged");

    // 4. Pull from shared library into proj-b in place: keeps local id "sam-2", pulls new face sheet + about.
    const pulled = await importFromLibrary("proj-b", "sam", { mode: "update", targetId: "sam-2" });
    expect(pulled.updated).toBe(true);
    expect(pulled.member.id).toBe("sam-2");
    expect(pulled.member.about).toContain("silver scar");
    expect(librarySyncStatus("proj-b")["sam-2"]?.state).toBe("synced");
    expect(checkReferences(loadFile("proj-b").doc)).toEqual([]);
  });

  it("supports direct project-to-project import (with and without promoting to shared library)", async () => {
    // Create a project-only prop in proj-a, then import directly into proj-c with saveToLibrary: true.
    updateFile("proj-a", (d) => {
      d.cast!.push({
        id: "watch",
        name: "Pocket Watch",
        kind: "prop",
        about: "Battered brass pocket watch",
        realSize: "5cm diameter, fits in palm",
        images: ["a-portrait"],
      });
    });
    const others = listProjectCast("proj-c");
    expect(others.some((m) => m.projectId === "proj-a" && m.id === "watch")).toBe(true);

    const direct = await importCastFromProject("proj-c", "proj-a", "watch", { saveToLibrary: true });
    expect(direct.member.id).toBe("watch");
    expect(direct.libraryId).toBe("watch");
    expect(librarySyncStatus("proj-a").watch?.state).toBe("synced");
    expect(librarySyncStatus("proj-c").watch?.state).toBe("synced");
    expect(checkReferences(loadFile("proj-c").doc)).toEqual([]);
  });

  it("exposes working HTTP API and library media endpoints and prunes media cleanly on delete", async () => {
    const server = createServer((req, res) => void beatsheetHandler()(req, res));
    await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
    const addr = server.address();
    const base = `http://127.0.0.1:${typeof addr === "object" && addr ? addr.port : 0}`;
    const headers = { "x-beatsheet": "1", "content-type": "application/json" };

    try {
      const listRes = await fetch(`${base}/api/library`);
      expect(listRes.status).toBe(200);
      const listed = (await listRes.json()) as { entries: { id: string; posterAsset?: string }[] };
      expect(listed.entries.map((e) => e.id)).toEqual(expect.arrayContaining(["sam", "cloak", "cinematic", "watch"]));

      // Library poster endpoint streams the cached thumbnail.
      const samEntry = listed.entries.find((e) => e.id === "sam")!;
      expect(samEntry.posterAsset).toBeTruthy();
      const mediaRes = await fetch(`${base}/media/_library/asset/${samEntry.posterAsset}/poster`);
      expect(mediaRes.status).toBe(200);
      expect(mediaRes.headers.get("content-type")).toBe("image/jpeg");

      // Patch tags via PATCH /api/library/:id.
      const patchRes = await fetch(`${base}/api/library/watch`, {
        method: "PATCH",
        headers,
        body: JSON.stringify({ tags: ["hero-props"] }),
      });
      expect(patchRes.status).toBe(200);
      expect(updateLibraryEntry("watch", { tags: ["hero-props", "brass"] }).tags).toEqual(["hero-props", "brass"]);

      // Deleting a wardrobe still referenced by "sam" is refused unless force=1.
      const blockedDel = await fetch(`${base}/api/library/cloak`, { method: "DELETE", headers });
      expect(blockedDel.status).toBe(400);

      // Deleting "sam" succeeds and marks proj-a's link as "missing" while keeping proj-a intact.
      const delSam = await fetch(`${base}/api/library/sam`, { method: "DELETE", headers });
      expect(delSam.status).toBe(200);
      expect(librarySyncStatus("proj-a").sam?.state).toBe("missing");
      expect(checkReferences(loadFile("proj-a").doc)).toEqual([]);

      // Now "cloak" has no dependents and deletes cleanly, pruning unused media files.
      deleteLibraryEntry("cloak");
      deleteLibraryEntry("cinematic");
      deleteLibraryEntry("watch");
      expect(loadLibrary().file.cast).toEqual([]);
      expect(loadLibrary().file.assets).toEqual([]);
      expect(existsSync(join(libraryDir(), "media")) ? readdirSync(join(libraryDir(), "media")) : []).toEqual([]);
    } finally {
      await new Promise<void>((ok) => server.close(() => ok()));
    }
  });
});
