import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { SCHEMA_VERSION, STAGE_IDS, type ProjectFile } from "@beatsheet/schema";

// Where projects live is read when the engine loads, so it's imported after this is set.
const root = mkdtempSync(join(tmpdir(), "beatsheet-song-"));
process.env.BEATSHEET_PROJECTS = join(root, "projects");
process.env.BEATSHEET_HOME = join(root, "home");

// Finding beats needs Python and a real song; what's tested here is the record kept about the song.
vi.mock("../src/music.ts", () => ({
  analyzeMusic: async () => ({ duration: 30, grid: { bpm: 128, downbeat: 0, beatsPerBar: 4 }, sections: [{ id: "drop", label: "Drop", start: 8, end: 30, level: "high" }] }),
}));

const { addSong } = await import("../src/ingest.ts");
const { loadProject } = await import("../src/store.ts");

const dir = join(process.env.BEATSHEET_PROJECTS!, "film");
const elsewhere = join(root, "downloads");
const made = { source: "generated" as const, provider: "elevenlabs", model: "music_v1", prompt: "Chill techno", createdAt: "2026-10-25T01:35:00Z" };
const songs = () => loadProject("film").project.assets.filter((a) => a.kind === "music");

beforeEach(() => {
  rmSync(join(dir, "music"), { recursive: true, force: true });
  mkdirSync(join(dir, "music"), { recursive: true });
  mkdirSync(elsewhere, { recursive: true });
  writeFileSync(join(dir, "music", "theme.mp3"), "the first song");
  const file: ProjectFile = {
    schema: SCHEMA_VERSION,
    id: "film",
    title: "Film",
    sources: [],
    brief: { goal: "test" },
    assets: [],
    cuts: [
      {
        id: "main",
        name: "Main cut",
        recipe: "montage",
        spec: { purpose: "test" },
        formats: [{ id: "wide", label: "16:9", width: 1920, height: 1080, fps: 30 }],
        stages: Object.fromEntries(STAGE_IDS.map((s) => [s, { status: "todo" }])) as ProjectFile["cuts"][number]["stages"],
        tracks: [{ id: "pic", kind: "picture", label: "Picture" }],
        shots: [],
        notes: [],
        spine: "music",
      },
    ],
  };
  writeFileSync(join(dir, "project.json"), JSON.stringify(file));
});

describe("setting a song the project already has", () => {
  it("keeps its name and where it came from", async () => {
    const first = await addSong("film", join(dir, "music", "theme.mp3"), undefined, undefined, { label: "Theme (generated)", provenance: made });
    const again = await addSong("film", join(dir, "music", "theme.mp3"));
    expect(again).toMatchObject({ id: first.id, label: "Theme (generated)", provenance: made });
    expect(songs()).toHaveLength(1);
  });

  it("knows it from a copy kept somewhere else", async () => {
    await addSong("film", join(dir, "music", "theme.mp3"), undefined, undefined, { provenance: made });
    writeFileSync(join(elsewhere, "theme.mp3"), "the first song");
    await addSong("film", join(elsewhere, "theme.mp3"));
    expect(songs().map((s) => s.provenance)).toEqual([made]);
  });
});

describe("setting a new song", () => {
  it("records it as imported", async () => {
    expect((await addSong("film", join(dir, "music", "theme.mp3"))).provenance).toEqual({ source: "import" });
  });

  it("uses the new file when another song has the same file name", async () => {
    const first = await addSong("film", join(dir, "music", "theme.mp3"), undefined, undefined, { provenance: made });
    writeFileSync(join(elsewhere, "theme.mp3"), "a different song");
    const second = await addSong("film", join(elsewhere, "theme.mp3"));
    expect(second.id).not.toBe(first.id);
    expect(readFileSync(second.path, "utf8")).toBe("a different song");
    expect(second.provenance).toEqual({ source: "import" });
    expect(songs().find((s) => s.id === first.id)?.provenance).toEqual(made);
    expect(loadProject("film").project.music?.cues[0]?.asset).toBe(second.id);
  });
});
