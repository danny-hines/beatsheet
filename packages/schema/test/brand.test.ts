import { describe, expect, it } from "vitest";
import {
  brandFromLook,
  brandGraphics,
  brandLook,
  checkReferences,
  cutView,
  footageAssets,
  graphicFromShot,
  insertBrandGraphic,
  isAssetReferenced,
  ProjectFile,
  remapBrandAssets,
  resolveTimeline,
  sceneProps,
  SCHEMA_VERSION,
  STAGE_IDS,
  withCut,
  type Shot,
} from "../src/index.ts";

function file() {
  const cut = {
    recipe: "film",
    spine: "shots",
    tracks: [{ id: "pic", kind: "picture", label: "Film" }],
    notes: [],
    formats: [
      { id: "wide", label: "Wide", width: 1920, height: 1080, fps: 30 },
      { id: "tall", label: "Tall", width: 1080, height: 1920, fps: 30 },
    ],
    stages: Object.fromEntries(STAGE_IDS.map((s) => [s, { status: "todo" }])),
    shots: [{ id: "film", track: "pic", duration: 12, fidelity: "final", content: { kind: "clip", asset: "lake" } }],
  };
  return ProjectFile.parse({
    schema: SCHEMA_VERSION,
    id: "trail",
    title: "Field Notes",
    brief: { goal: "A mountain film" },
    look: { grade: { warmth: 0.3 }, colors: { ink: "#111111", accent: "#bb4400" }, logo: "logo", grain: 0.08, cinematography: { lens: "35 mm" } },
    assets: [
      { id: "logo", kind: "image", path: "mark.png" },
      { id: "lake", kind: "video", duration: 12, path: "lake.mov" },
      { id: "ding", kind: "sfx", path: "sound.wav" },
    ],
    cuts: [
      { ...cut, id: "main", name: "Main" },
      { ...cut, id: "short", name: "Short" },
    ],
  });
}

describe("brand identity", () => {
  it("keeps one removable kit across cuts and never stores a footage grade in it", () => {
    const doc = file();
    const p = cutView(doc);
    p.brand = brandFromLook(p);
    p.brand.colors!.accent = "#00dd22";
    const saved = withCut(doc, p);
    expect(saved.cuts).toEqual(doc.cuts);
    expect(saved.brand).not.toHaveProperty("grade");
    expect(saved.look?.colors?.accent).toBe("#bb4400");
    const other = cutView(saved, "short");
    expect(brandLook(other)).toMatchObject({ colors: { accent: "#00dd22" }, grade: { warmth: 0.3 }, grain: 0.08, cinematography: { lens: "35 mm" } });
    delete other.brand;
    expect(withCut(saved, other)).toEqual(doc);
  });
  it("protects dependent art and validates graphics once for the project", () => {
    const doc = file();
    doc.brand = {
      ...brandFromLook(doc),
      sound: "ding",
      logos: { mark: "missing" },
      graphics: [{ id: "opener", name: "Oops", component: "kit:Title", fields: ["bad"] }],
    };
    expect(isAssetReferenced(doc, "ding")).toBe(true);
    const errors = checkReferences(doc);
    expect(errors.filter((e) => e.path === "brand.graphics.0.id")).toHaveLength(1);
    expect(errors.map((e) => e.path)).toContain("brand.graphics.0.fields");
    expect(errors.map((e) => e.path)).toContain("brand.logos.mark");
    doc.brand = { ...brandFromLook(doc), sound: "ding" };
    doc.assets.push({ id: "brand-removed", kind: "image", tags: ["brand"], path: "old.png" });
    expect(footageAssets(doc).map((a) => a.id)).toEqual(["lake"]);
  });
  it("copies editable defaults, nested asset dependencies and knob values without timing", () => {
    const p = cutView(file());
    const source: Shot = {
      id: "end",
      track: "pic",
      fidelity: "final",
      start: { kind: "beat", n: 2 },
      only: ["wide"],
      content: { kind: "coded", component: "Show.tsx#Outro", props: { title: "Next", images: [{ asset: "logo" }], size: 50 } },
      knobs: { size: { value: 5 }, other: { value: "logo" } },
    };
    const g = graphicFromShot(p, source, "Opener", 2);
    expect(g).toMatchObject({ id: "opener-2", assets: ["logo"], fields: ["title", "size"], duration: 2 });
    expect(g).not.toHaveProperty("start");
    const copy = remapBrandAssets({ ...brandFromLook(p), graphics: [g] }, { logo: "new-logo", Next: "unrelated" });
    const saved = copy.graphics![0]!;
    expect(sceneProps(saved.props, saved.knobs)).toEqual({ title: "Next", size: 50, images: [{ asset: "new-logo" }], other: "new-logo" });
    expect(g.assets).toEqual(["logo"]);
  });
});

describe("graphic insertion", () => {
  const [opener, lower] = brandGraphics();
  it("builds a standalone first graphic and attaches signature sound to the shot", () => {
    const p = cutView(file());
    p.shots = [];
    p.brand = { ...brandFromLook(p), sound: "ding" };
    const first = insertBrandGraphic(p, opener!, { kind: "time", t: 0 });
    expect(resolveTimeline(p).duration).toBe(4);
    expect(p.sfx?.[0]?.at).toEqual({ kind: "shot", shot: first.id });
    expect(first.content).toMatchObject({ brandFields: ["title", "subtitle", "kicker"] });
    p.stages.sound.locked = true;
    insertBrandGraphic(p, opener!, { kind: "shot", shot: first.id });
    expect(p.sfx).toHaveLength(1);
  });
  it("inserts out of order, respecting locked lanes and leaving overlapping footage intact", () => {
    const p = cutView(file());
    const late = insertBrandGraphic(p, lower!, { kind: "end", offset: -4 });
    const early = insertBrandGraphic(p, lower!, { kind: "shot", shot: "film" });
    expect(p.shots.map((s) => s.id)).toEqual(["film", early.id, late.id]);
    expect(early.track).toBe(late.track);
    const overlap = insertBrandGraphic(p, lower!, { kind: "shot", shot: early.id, offset: 1 });
    expect(overlap.track).not.toBe(early.track);
    p.tracks.filter((t) => t.kind === "overlay").forEach((t) => (t.locked = true));
    const next = insertBrandGraphic(p, lower!, { kind: "shot", shot: "film", offset: 4 });
    expect([early.track, overlap.track]).not.toContain(next.track);
    expect(resolveTimeline(p).duration).toBe(12);
    expect(resolveTimeline(p).diagnostics).toEqual([]);
  });
  it("rejects a partial or invalid insertion without mutating the cut", () => {
    const p = cutView(file());
    const before = structuredClone(p);
    expect(() => insertBrandGraphic(p, opener!, { kind: "end", offset: -0.2 })).toThrow(/shorten/i);
    expect(() => insertBrandGraphic(p, opener!, { kind: "shot", shot: "missing" })).toThrow();
    expect(p).toEqual(before);
  });
});
