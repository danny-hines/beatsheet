import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { once } from "node:events";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { SCHEMA_VERSION, STAGE_IDS, type Cut } from "@beatsheet/schema";

const root = mkdtempSync(join(tmpdir(), "beatsheet-review-file-"));
vi.stubEnv("BEATSHEET_PROJECTS", join(root, "projects"));
vi.stubEnv("BEATSHEET_HOME", join(root, "home"));
const { createProject, updateFile } = await import("../src/store.ts");
const { movieStamp } = await import("../src/publishing.ts");
const { pickReviewFile, reviewFromSelection } = await import("../src/review-file.ts");

const make = (name: string, codec = "libx264", kind = "mp4") => {
  const path = join(root, name);
  execFileSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "color=s=160x90:r=24:d=1", "-c:v", codec, "-f", kind, path]);
  return path;
};
let file: string;
beforeAll(() => {
  file = make("Earlier cut.MP4");
  for (const id of ["edit", "remove"]) createProject(id, {
    id, schema: SCHEMA_VERSION, title: "London", sources: [], assets: [], brief: { goal: "Show the city" },
    cuts: ["main", "short"].map((cut): Cut => ({
      id: cut, name: cut === "main" ? "Main cut" : "Short", recipe: "film", spec: {}, spine: "shots",
      formats: [{ id: "wide", label: "Wide", width: 1920, height: 1080, fps: 24 }],
      stages: Object.fromEntries(STAGE_IDS.map((s) => [s, { status: "todo" }])) as Cut["stages"],
      tracks: [{ id: "picture", kind: "picture", label: "Picture" }], shots: [], notes: [],
    })),
  });
});
afterAll(() => { vi.unstubAllEnvs(); rmSync(root, { recursive: true, force: true }); });

it("returns safe picker metadata and keeps the path, exact file stamp and cut in the engine", async () => {
  const picked = (await pickReviewFile("edit", "short", async () => file))!;
  expect(picked).toEqual({
    id: expect.stringMatching(/^[a-f0-9]{32}$/), file: "Earlier cut.MP4", bytes: statSync(file).size,
    title: "London · Short", width: 160, height: 90, duration: 1,
  });
  expect(reviewFromSelection("edit", picked.id, "wide", 2.5)).toEqual({
    source: "selected", path: file, stamp: movieStamp(statSync(file, { bigint: true })), cut: "short", title: picked.title,
    duration: 1, format: "wide", offset: 2.5,
  });
  expect(() => reviewFromSelection("remove", picked.id, "wide", 0)).toThrow(/again/);
  expect(() => reviewFromSelection("edit", file, "wide", 0)).toThrow(/again/);
  expect(() => reviewFromSelection("edit", picked.id, "tall", 0)).toThrow(/format/);
  for (const offset of [-1, NaN, Infinity]) expect(() => reviewFromSelection("edit", picked.id, "wide", offset)).toThrow(/start/);
  const now = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 61 * 60_000);
  try {
    expect(() => reviewFromSelection("edit", picked.id, "wide", 0)).toThrow(/again/);
  } finally {
    now.mockRestore();
  }
});

it("allows cancellation and rejects missing cuts without falling back to the first cut", async () => {
  const choose = vi.fn(async () => null);
  await expect(pickReviewFile("edit", "unknown", choose)).rejects.toThrow(/cut/);
  expect(choose).not.toHaveBeenCalled();
  expect(await pickReviewFile("edit", "main", choose)).toBeNull();
  const picked = (await pickReviewFile("remove", "short", async () => file))!;
  updateFile("remove", (doc) => { doc.cuts = doc.cuts.filter((cut) => cut.id !== "short"); });
  expect(() => reviewFromSelection("remove", picked.id, "wide", 0)).toThrow(/cut/);
});

it("rejects empty, malformed, non-H.264 and renamed non-MP4 files", async () => {
  const empty = join(root, "empty.mp4");
  const text = join(root, "notes.mp4");
  writeFileSync(empty, "");
  writeFileSync(text, "No video here");
  for (const path of [empty, text, file + ".txt", make("mpeg4.mp4", "mpeg4"), make("renamed.mp4", "libx264", "mov")])
    await expect(pickReviewFile("edit", "main", async () => path)).rejects.toThrow(/MP4/);
});

it("accepts only the picker’s choice through the Studio route and never exposes the local path", async () => {
  const { beatsheetHandler } = await import("../src/http.ts");
  const choose = vi.fn(async (): Promise<string | null> => file).mockResolvedValueOnce(null);
  const server = createServer(beatsheetHandler(choose));
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  try {
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Missing test port");
    const pick = (body: object) => fetch(`http://127.0.0.1:${address.port}/api/projects/edit/reviews/pick`, {
      method: "POST", headers: { "content-type": "application/json", "x-beatsheet": "1" }, body: JSON.stringify(body),
    });
    expect((await pick({ cut: "main", path: file })).status).toBe(400);
    expect(choose).not.toHaveBeenCalled();
    expect(await (await pick({ cut: "main" })).json()).toBeNull();
    const selection = await (await pick({ cut: "main" })).json();
    expect(selection).toMatchObject({ file: "Earlier cut.MP4", title: "London" });
    expect(JSON.stringify(selection)).not.toContain(root);
    expect(reviewFromSelection("edit", selection.id, "wide", 0).path).toBe(file);
  } finally {
    server.close();
  }
});
