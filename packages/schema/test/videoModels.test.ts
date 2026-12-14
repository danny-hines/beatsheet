import { describe, expect, it } from "vitest";
import { aspectOf, CATALOG, chooseModels, fitModel, shapeOf, takeLead, type MakeRequest, type ServiceState } from "../src/index.ts";

const fal = { fal: { label: "fal", state: "ready" } } satisfies Record<string, ServiceState>;
const both = { ...fal, higgsfield: { label: "Higgsfield", state: "ready" } } satisfies Record<string, ServiceState>;
const model = (id: string) => CATALOG.find((m) => m.id === id)!;
const camera = { blockout: true, cut: "main", shot: "push", from: 0, to: 10 } as const;
const sheet = { ...camera, mode: "sheet" } as const;
const base: MakeRequest = { op: "video", prompt: "A slow push in", quality: "final", seconds: 10 };
const fit = (id: string, patch: Partial<MakeRequest>) => fitModel(model(id), { ...base, ...patch }, fal);
const video = (to: number) => ({ kind: "clip" as const, asset: "actor", from: 0, to });
const music = (to: number) => ({ kind: "music" as const, from: 0, to });
const images = (n: number) => Array.from({ length: n }, (_, i) => `img-${i}`);

describe("explicit fal video routes", () => {
  it("shows trial choices even when Auto has no fit, and keeps fal-only Auto on Seedance", () => {
    const req = { ...base, camera };
    const choices = chooseModels(CATALOG, req, fal, ["happywan", "magi-2"], "fal");
    expect(choices.auto).toMatchObject({ model: "seedance-2.5", route: "fal" });
    expect(choices.ready.filter((r) => r.manualOnly).map((r) => r.model)).toEqual(["happywan", "magi-2", "flux-3.1-fast", "flux-3.1"]);
    const long = chooseModels(CATALOG, { ...base, seconds: 45 }, fal);
    expect(long.auto).toBeUndefined();
    expect(long.ready).toMatchObject([{ model: "happywan", manualOnly: true, seconds: 45, usd: 9 }]);
  });

  it("refits MAGI-2 without the trial route when fal is preferred and Higgsfield is ready", () => {
    const magi = model("magi-2");
    const req = { ...base, camera };
    const selected = chooseModels([magi], req, both, [], "fal");
    expect(selected.ready[0]).toMatchObject({ route: "fal", manualOnly: true, usd: 1, also: [{ route: "higgsfield", usd: 0.8 }] });
    expect(selected.auto).toMatchObject({ route: "higgsfield", usd: 0.8, endpoint: "sand/magi-2/reference-to-video" });
    expect(chooseModels(CATALOG, req, both, [], "fal").auto).toMatchObject({ model: "seedance-2.5", route: "fal" });
    expect(chooseModels(CATALOG, req, both).auto).toMatchObject({ model: "magi-2", route: "higgsfield" });
    expect(chooseModels([magi], { ...req, via: "fal" }, both).auto).toBeUndefined();
    expect(fitModel(magi, req, both)).toMatchObject({ route: "higgsfield", also: [{ route: "fal", manualOnly: true }] });
  });

  it("keeps camera and reference audio budgets independent on MAGI-2", () => {
    expect(fit("magi-2", { camera, videoRefs: [video(20)], audioRefs: [music(30)] })).toMatchObject({ ok: true, endpoint: "sand-ai/magi-2/reference-to-video", usd: 1 });
    expect(fit("magi-2", { camera, videoRefs: [video(21)] })).toMatchObject({ ok: false, why: { reason: expect.stringContaining("31s") } });
    expect(fit("magi-2", { videoRefs: [video(1)] })).toMatchObject({ ok: false });
    expect(fit("magi-2", { seconds: 2, start: "first", end: "last" })).toMatchObject({ endpoint: "sand-ai/magi-2/image-to-video", seconds: 4, usd: 0.4 });
    expect(fit("magi-2", {})).toMatchObject({ endpoint: "sand-ai/magi-2/text-to-video" });
    expect(aspectOf(720, 480, model("magi-2").aspects)).toBe("4:3");
  });
});

describe("HappyWan Standard", () => {
  it("counts all video seconds and charges for neither stills nor audio", () => {
    const refs = images(50);
    expect(fit("happywan", { refs, camera, audioRefs: [music(10)] })).toMatchObject({ endpoint: "alibaba/happy-wan/reference-to-video", seconds: 10, usd: 4 });
    expect(fit("happywan", { refs: images(49), camera: sheet })).toMatchObject({ usd: 2 });
    expect(fit("happywan", { refs, camera: sheet })).toMatchObject({ ok: false });
    expect(fit("happywan", { seconds: 45, quality: "rough", camera: { ...sheet, to: 45 } })).toMatchObject({ usd: 2.25 });
    expect(fit("happywan", { seconds: 45.1 })).toMatchObject({ ok: false, why: { fix: "split" } });
    expect(fit("happywan", { seconds: 2, start: "first", end: "last" })).toMatchObject({ seconds: 2, usd: 0.4 });
    expect(fit("happywan", { prompt: "x".repeat(25001) })).toMatchObject({ ok: false });
  });

  it("checks individual and combined input lengths before charging, including the video blockout", () => {
    const videoRefs = [video(8), video(8)];
    expect(fit("happywan", { camera: { ...camera, to: 30 }, videoRefs })).toMatchObject({ ok: false, why: { reason: expect.stringMatching(/46s.*sheet/) } });
    expect(fit("happywan", { camera: { ...sheet, to: 30 }, videoRefs })).toMatchObject({ ok: true, usd: 5.2 });
    expect(fit("happywan", { camera: { ...camera, to: 29 }, videoRefs, audioRefs: [music(45)], count: 2 })).toMatchObject({ ok: true, usd: 22 });
    expect(fit("happywan", { audioRefs: [music(44), music(1)] })).toMatchObject({ ok: false }); // second ref pads to 2s
    expect(fit("happywan", { camera, videoRefs: Array(10).fill(video(2)) })).toMatchObject({ ok: false });
    expect(fit("happywan", { videoRefs: [video(1.99)] })).toMatchObject({ ok: false });
    expect(fit("happywan", { videoRefs: [{ kind: "clip", asset: "unresolved" }] })).toMatchObject({ ok: false });
    expect(fitModel(model("happywan"), { ...base, camera }, { fal: { ...fal.fal, balanceUsd: 3.99 } })).toMatchObject({ ok: false, why: { kind: "funds", needUsd: 4 } });
  });

  it("lands on a single last frame and keeps all references separate from locked frames", () => {
    const end = { end: "landing", seconds: 4.25 };
    expect(fit("happywan", end)).toMatchObject({ ok: true, endpoint: "alibaba/happy-wan/image-to-video", seconds: 5, aspect: undefined });
    expect(takeLead({ ...end, shotSeconds: end.seconds }, 5, () => undefined)).toBe(0.75);
    for (const extra of [{ refs: ["photo"] }, { camera }, { camera: sheet }, { audioRefs: [music(2)] }]) {
      expect(fit("happywan", { ...end, ...extra })).toMatchObject({ ok: false });
    }
    expect(fit("wan-3", end)).toMatchObject({ ok: false, why: { fix: "drop-end" } });
  });

  it("routes edits and extensions to native endpoints while preserving camera fallback elsewhere", () => {
    const source = { asset: "take", from: 1, to: 4.25 };
    const edit = { camera: source, cameraKind: "restyle" as const, refs: ["photo"], videoRefs: [video(2)] };
    const extend = { camera: source, extend: source };
    expect(fit("happywan", edit)).toMatchObject({ endpoint: "alibaba/happy-wan/edit-video", seconds: 3.25, usd: 1.71 });
    expect(fit("happywan", extend)).toMatchObject({ endpoint: "alibaba/happy-wan/extend-video", seconds: 10, usd: 2.66 });
    expect(fit("happywan", { ...extend, videoRefs: [video(2)] })).toMatchObject({ ok: true, usd: 3.06 });
    for (const extra of [{ refs: ["photo"] }, { audioRefs: [music(2)] }, { camera: sheet }]) {
      expect(fit("happywan", { ...extend, ...extra })).toMatchObject({ ok: false });
    }
    expect(shapeOf(extend, model("magi-2"))).toBe("camera");
    expect(shapeOf(edit, model("seedance-2.5"))).toBe("camera");
    expect(shapeOf({ camera: source, cameraKind: "reangle" }, model("happywan"))).toBe("camera");
  });
});

describe.each([
  { id: "flux-3.1-fast", path: "blackforestlabs/flux-3.1/fast", rough: 1, final: 2 },
  { id: "flux-3.1", path: "blackforestlabs/flux-3.1", rough: 1.2, final: 2.2 },
])("$id", ({ id, path, rough, final }) => {
  it("prices the selected endpoint and delivery tier, including picture-only references", () => {
    for (const quality of ["rough", "final"] as const) {
      const usd = quality === "rough" ? rough : final;
      const ask = { quality, seconds: 9 };
      expect(fit(id, ask)).toMatchObject({ endpoint: path + "/text-to-video", seconds: 10, usd });
      expect(fit(id, { ...ask, start: "first" })).toMatchObject({ endpoint: path + "/image-to-video", seconds: 10, usd });
      for (const patch of [{ refs: ["photo"], seconds: 9 }, { camera }, { camera: sheet }, { audioRefs: [music(10)] }]) {
        expect(fit(id, { quality, ...patch })).toMatchObject({ endpoint: path + "/reference-to-video", seconds: 10, usd: +(usd + 0.1).toFixed(2) });
      }
    }
    expect(fit(id, { start: "first", end: "last" })).toMatchObject({ ok: false });
    expect(fit(id, { seconds: 1.94 })).toMatchObject({ seconds: 5 });
    expect(fit(id, { seconds: 20 })).toMatchObject({ seconds: 20 });
    expect(fit(id, { seconds: 20.01 })).toMatchObject({ ok: false });
  });

  it("counts packed pictures, camera sheets, video and audio in one eight-slot budget", () => {
    const mixed = { refs: images(7), camera, audioRefs: [music(10)] };
    expect(fit(id, mixed)).toMatchObject({ ok: false, why: { reason: expect.stringMatching(/8 references.*9/) } });
    expect(fit(id, { ...mixed, camera: sheet })).toMatchObject({ ok: false });
    const packedRefs = images(6).map((asset) => ({ kind: "asset" as const, asset }));
    expect(fit(id, { ...mixed, packedRefs })).toMatchObject({ ok: true });
    expect(fit(id, { ...mixed, packedRefs, videoRefs: [video(3)] })).toMatchObject({ ok: false });
    expect(fit(id, { videoRefs: [video(20.01)] })).toMatchObject({ ok: false });
    expect(fit(id, { audioRefs: [music(20.01)] })).toMatchObject({ ok: false });
    const request = { ...base, ...mixed };
    const choices = chooseModels([model(id)], request, fal, [], undefined, () => ({ ...request, packedRefs }));
    expect(choices.ready).toMatchObject([{ model: id, manualOnly: true }]);
    expect(choices.auto).toBeUndefined();
  });
});
