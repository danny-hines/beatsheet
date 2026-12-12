import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SCHEMA_VERSION, STAGE_IDS, type ProjectFile, type Transcript } from "@beatsheet/schema";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const root = mkdtempSync(join(tmpdir(), "beatsheet-find-moments-"));
const folder = join(root, "family");
const projectFile = join(folder, "project.json");
const transcript = { by: "scribe", words: 7, at: "2026-11-06" };
const interview: Transcript = {
  ...transcript,
  words: [
    { w: "Once", s: 5, e: 5.4, speaker: "speaker_1" },
    { w: "again", s: 5.4, e: 5.8, speaker: "speaker_0" },
    { w: "thanks", s: 470.8, e: 471.1, speaker: "speaker_0" },
    { w: "for", s: 471.2, e: 471.4, speaker: "speaker_0" },
    { w: "the", s: 471.4, e: 471.5, speaker: "speaker_0" },
    { w: "Café", s: 471.5, e: 472.1, speaker: "speaker_0" },
    { w: "tickets!", s: 472.1, e: 472.5, speaker: "speaker_0" },
  ],
  events: [{ label: "(laughter)", s: 599.2, e: 599.8 }],
};

const cut = {
  name: "Family",
  id: "main",
  recipe: "montage",
  spec: {},
  formats: [{ id: "land", label: "16:9", width: 1920, height: 1080, fps: 30 }],
  stages: Object.fromEntries(STAGE_IDS.map((s) => [s, { status: "todo" }])) as ProjectFile["cuts"][number]["stages"],
  spine: "shots",
  tracks: [{ id: "pic", kind: "picture", label: "Picture" }],
  shots: [
    { id: "shot1", track: "pic", duration: 3, content: { kind: "clip", asset: "tape" }, fidelity: "rough" },
    { id: "shot2", track: "pic", duration: 1, content: { kind: "generated", take: "art", prompt: "Palm trees" }, fidelity: "rough" },
  ],
  notes: [],
} satisfies ProjectFile["cuts"][number];

const doc: ProjectFile = {
  schema: SCHEMA_VERSION,
  id: "family",
  title: "Family",
  sources: [],
  brief: { goal: "Find the best moments." },
  assets: [
    {
      id: "tape", kind: "video", path: "tape.mov", duration: 600, rating: 3, tags: ["summer"], transcript,
      moments: [
        { id: "run", label: "Run-up", t: 0.1, score: 0.7 },
        { id: "leap1", label: "Cliff jump", t: 10.1, score: 0.6 },
        { id: "leap2", label: "Cliff jump", t: 10.6, score: 1 },
        { id: "splash", label: "Splash", t: 30, score: 0.8 },
        { id: "bad", label: "Bad log", t: 700, score: 1 },
      ],
      subjects: [{ id: "face-1", label: "Face 1", kind: "face", samples: [[10, 0, 0, 1, 1], [11, 0, 0, 1, 1], [80, 0, 0, 1, 1]] }],
    },
    { id: "ticket", kind: "video", path: "ticket.mp4", duration: 4, label: "Café tickets", rating: 5 },
    { id: "audio", kind: "audio", path: "audio.wav", duration: 10, transcript: { ...transcript, words: 2 } },
    { id: "short", kind: "video", path: "short.mov", rating: 5, duration: 1.2, moments: [{ id: "wave", label: "Wave", t: 1.1 }] },
    { id: "reject", kind: "video", path: "reject.mov", duration: 600, rating: -1, transcript, moments: [{ id: "jump", label: "Jump", t: 1, score: 1 }] },
    { id: "missing", kind: "video", path: "missing.mov", duration: 9, label: "Arrival", transcript },
    { id: "art", kind: "image", path: "art.jpg", label: "Palm trees" },
  ],
  cast: [{
    kind: "character", id: "alex", name: "Alex Díaz",
    seen: [{ asset: "tape", subject: "face-1" }],
    heard: [{ asset: "tape", speaker: "speaker_0" }],
  }],
  cuts: [cut, { ...cut, id: "alt", shots: [] }],
};

let search: typeof import("../src/moments.ts").searchMoments;
beforeAll(async () => {
  vi.stubEnv("BEATSHEET_PROJECTS", root);
  vi.stubEnv("BEATSHEET_HOME", join(root, "home"));
  mkdirSync(join(folder, "transcripts"), { recursive: true });
  writeFileSync(projectFile, JSON.stringify(doc));
  writeFileSync(join(folder, "transcripts", "tape.json"), JSON.stringify(interview));
  writeFileSync(join(folder, "transcripts", "audio.json"), JSON.stringify({ ...interview, words: interview.words.slice(0, 2), events: [] }));
  ({ searchMoments: search } = await import("../src/moments.ts"));
});
afterAll(() => {
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true });
});

describe("searchMoments", () => {
  it("finds the strongest logged action, merges overlapping previews and keeps full handles within the source", () => {
    const r = search("family", { query: "summer JUMP", seconds: 4 });
    expect(r.matches).toHaveLength(1);
    expect(r.matches[0]).toMatchObject({ asset: "tape", via: "moment", moment: "leap2", at: 10.6, from: 8.6, to: 12.6, rating: 3, strength: 1 });
    expect(r.matches[0]?.evidence).toContain("summer");
    expect(search("family", { query: "run up" }).matches[0]).toMatchObject({ from: 0, to: 3, at: 0.1 });
    expect(search("family", { query: "wave" }).matches[0]).toMatchObject({ from: 0, to: 1.2 });
    expect(search("family", { query: "wave", seconds: 2 }).matches).toEqual([]);
    expect(search("family", { query: "bad log" }).matches).toEqual([]);
  });

  it("grounds cast and action in the same frames, even when the track disappears and returns", () => {
    expect(search("family", { query: "@alex jump" }).matches[0]).toMatchObject({ at: 10.6, moment: "leap2", subject: "face-1" });
    expect(search("family", { query: "diaz splash" }).matches).toEqual([]);
    expect(search("family", { query: "face-1" }).matches).toMatchObject([
      { via: "subject", subject: "face-1", at: 11 },
      { via: "subject", subject: "face-1", at: 80 },
    ]);
  });

  it("locates the actual quote in a long tape, ranks it over a label, and reports missing transcript files", () => {
    const result = search("family", { query: "CaFe tickets", seconds: 2 });
    expect(result).toMatchObject({ transcripts: 2, missingTranscripts: 1 });
    expect(result.matches[0]).toMatchObject({ asset: "tape", at: 471.5, from: 471, to: 473, via: "speech", speaker: "speaker_0" });
    expect(result.matches[0]?.evidence).toContain("Café tickets!");
    expect(result.matches[1]).toMatchObject({ asset: "ticket", via: "asset" });
    expect(result.matches[1]?.at).toBeUndefined();
    expect(search("family", { query: "@alex cafe tickets" }).matches[0]?.evidence).toContain("Alex Díaz");
    expect(search("family", { query: "laughter" }).matches[0]).toMatchObject({ via: "event", at: 599.2, from: 597, to: 600 });
    expect(search("family", { query: "arrival" }).matches[0]).toMatchObject({ via: "asset", asset: "missing" });
  });

  it("never stitches words across speakers, pauses or the requested length", () => {
    for (const query of ["once again", "again thanks", "thanks tickets"]) {
      expect(search("family", { query, seconds: 1 }).matches).toEqual([]);
    }
    expect(search("family", { query: "once", kind: "audio" }).matches[0]).toMatchObject({ asset: "audio", at: 5 });
  });

  it("can find the end of a long interview while limiting repeated results", () => {
    const long = join(root, "interview");
    const words = Array.from({ length: 50_000 }, (_, i) => ({ w: "and", s: i / 2, e: i / 2 + 0.25 }));
    words.push({ w: "finally", s: 25_000, e: 25_000.25 });
    const asset = { id: "interview", kind: "video", duration: 25_001, path: "tape.mp4", transcript: { ...transcript, words: words.length } };
    mkdirSync(join(long, "transcripts"), { recursive: true });
    writeFileSync(join(long, "transcripts", "interview.json"), JSON.stringify({ ...interview, words, events: [] }));
    writeFileSync(join(long, "project.json"), JSON.stringify({ ...doc, id: "interview", assets: [asset], cast: [], cuts: [{ ...cut, shots: [] }] }));
    expect(search("interview", { query: "and finally" }).matches).toMatchObject([{ via: "speech", at: 24_999.5, from: 24_998, to: 25_001 }]);
    expect(search("interview", { query: "and", limit: 4 }).matches).toHaveLength(4);
  });

  it("respects asset selection, usage on the chosen cut, rejected footage and stills without fabricated timestamps", () => {
    expect(search("family", { ids: ["reject", "short"], seconds: 3 }).searched).toBe(0);
    expect(search("family", { filter: "unused", ids: ["tape", "art"] }).matches).toEqual([]);
    expect(search("family", { filter: "used", cut: "alt" }).matches).toEqual([]);
    const photo = search("family", { filter: "used", kind: "image", seconds: 12 }).matches[0];
    expect(photo).toMatchObject({ asset: "art", kind: "image", used: true });
    expect(photo?.from).toBeUndefined();
    expect(photo?.to).toBeUndefined();
    expect(() => search("family", { seconds: 61 })).toThrow(/60/);
    expect(() => search("family", { cut: "unknown" })).toThrow(/No cut/);
    expect(() => search("family", { limit: 31 })).toThrow(/30/);
  });

  it("offers deterministic, bounded highlights without requiring media files or changing the project", () => {
    const highlights = search("family", { limit: 2 });
    expect(highlights.matches).toHaveLength(2);
    expect(highlights.matches[0]).toMatchObject({ moment: "leap2" });
    expect(search("family", { limit: 2 })).toEqual(highlights);
    expect(readFileSync(projectFile, "utf8")).toBe(JSON.stringify(doc));
    expect(readdirSync(folder).sort()).toEqual(["project.json", "transcripts"]);
    expect(search("lisbon-montage", { query: "cliff jump" }).matches[0]).toMatchObject({ asset: "cliff-jump", at: 7.6, moment: "jump" });
  });
});
