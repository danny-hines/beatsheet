import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { brandFromLook, Project, resolveTimeline, STAGE_IDS } from "@beatsheet/schema";
import sharp from "sharp";
import { afterAll, describe, expect, it, vi } from "vitest";
import { previewBrands } from "../src/brand-preview.ts";

const dir = mkdtempSync(join(tmpdir(), "beatsheet-identity-test-"));
const project = Project.parse({
  title: "Empty",
  id: "p",
  recipe: "film",
  brief: { goal: "" },
  spine: "shots",
  formats: [{ id: "wide", width: 1920, height: 1080, fps: 30, label: "16:9" }],
  stages: Object.fromEntries(STAGE_IDS.map((s) => [s, { status: "todo" }])),
  notes: [],
  tracks: [],
  shots: [],
  assets: [],
});
const brand = brandFromLook(project);
const rendered: { dir: string; format: string; project: Project }[] = [];
vi.mock("../src/store.ts", () => ({ loadProject: () => ({ project, dir }) }));
vi.mock("../src/render.ts", () => ({
  renderStills: async (_id: string, opts: { dir: string; format: string; project: Project }) => {
    rendered.push(opts);
    const frame = opts.format === "vertical" ? { width: 36, height: 64 } : { width: 64, height: 36 };
    return Promise.all(
      ["#0b2437", "#fed"].map(async (background, i) => {
        const file = join(opts.dir, `${i}.jpg`);
        await sharp({ create: { ...frame, channels: 3, background } })
          .jpeg()
          .toFile(file);
        return file;
      }),
    );
  },
}));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe("previewBrands", () => {
  it("previews an unconfigured orientation on an empty cut without applying the kit", async () => {
    const { files, sheet } = await previewBrands("p", { brands: [brand], format: "vertical", title: "The high route" });
    expect(files).toHaveLength(1);
    expect(dirname(files[0]!)).toBe(join(dir, "made", "brands"));
    expect(readFileSync(files[0]!)).toEqual(sheet);
    expect(await sharp(sheet).metadata()).toMatchObject({ format: "jpeg", width: 78, height: 96 });
    const draft = rendered.at(-1)!;
    expect(existsSync(draft.dir)).toBe(false);
    expect(draft.project.formats[0]?.id).toBe("vertical");
    expect(draft.project.shots[0]?.content).toMatchObject({ component: "kit:Brand", props: { title: "The high route" } });
    expect(resolveTimeline(draft.project).shots.map((s) => [s.start, s.end])).toEqual([
      [0, 3],
      [3, 6],
    ]);
    expect(project).toMatchObject({ formats: [{ id: "wide" }], shots: [] });
    expect(project.brand).toBeUndefined();
  });

  it("keeps separate files for candidates sharing an id and a left-to-right summary", async () => {
    const { files, sheet } = await previewBrands("p", { brands: [brand, brand, brand] });
    expect(new Set(files).size).toBe(3);
    expect(await sharp(sheet).metadata()).toMatchObject({ format: "jpeg", width: 228, height: 110 });
  });

  it("rejects invalid candidates before rendering any of them", async () => {
    const count = rendered.length;
    await expect(previewBrands("p", { brands: [] })).rejects.toThrow(/one and three/);
    await expect(previewBrands("p", { brands: [brand], format: "unknown" })).rejects.toThrow(/format/);
    await expect(previewBrands("p", { brands: [brand, { ...brand, logos: { primary: "missing" } }] })).rejects.toThrow(/missing/);
    await expect(previewBrands("p", { brands: [{ ...brand, fontFiles: [{ family: "Missing", path: "escape.ttf" }] }] })).rejects.toThrow(/font/);
    expect(rendered.length).toBe(count);
  });
});
