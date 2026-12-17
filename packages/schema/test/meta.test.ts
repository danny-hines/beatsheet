import { describe, expect, it } from "vitest";
import { CATALOG } from "../src/catalog.ts";
import { modelDirection } from "../src/direction.ts";
import { chooseModels, fitModel, type MakeRequest, type ServiceState } from "../src/make.ts";

const model = CATALOG.find((m) => m.id === "muse-video-2")!;
const meta = { meta: { label: "Meta", state: "ready" } } as const;
const request: MakeRequest = { op: "video", prompt: "The tide rises.", seconds: 5, aspect: "21:9" };
const fit = (opts: Partial<MakeRequest>) => fitModel(model, { ...request, ...opts }, meta);
const previous = { asset: "tail", from: 8, to: 12 };
const clip = { kind: "clip", asset: "clip", from: 2, to: 6 } as const;
const audio = { kind: "asset", asset: "waves", role: "ambience", from: 0, to: 8 } as const;

describe("Muse Video 2.0", () => {
  it("works on a Meta key, with whole-second lengths and no hard frame locks", () => {
    expect(chooseModels(CATALOG, request, meta).auto).toMatchObject({
      model: model.id, route: "meta", endpoint: "muse-video-2.0", aspect: "21:9", seconds: 6, usd: 0.48,
    });
    expect(fit({ seconds: 1 })).toMatchObject({ seconds: 4, usd: 0.32 });
    expect(fit({ seconds: 29.8, quality: "final", count: 2 })).toMatchObject({ seconds: 30, usd: 4.8 });
    expect(fit({ seconds: 30.1 })).toMatchObject({ ok: false, why: { fix: "split" } });
    expect(fit({ prompt: "p".repeat(32_001) })).toMatchObject({ ok: false });
    expect(fit({ start: "intro" })).toMatchObject({ ok: false });
    expect(fit({ end: "outro" })).toMatchObject({ ok: false });
    expect(fit({ refs: ["intro", "outro"], realPeople: ["Jo"] })).toMatchObject({ ok: true, usd: 0.48 });
    expect(fit({ via: "muse-code" })).toMatchObject({ ok: false });
  });

  it("prices input video along with output and keeps the continuation source separate", () => {
    const refs = Array.from({ length: 20 }, (_, i) => `still${i}`);
    const videoRefs = Array(5).fill(clip);
    const audioRefs = Array(5).fill(audio);
    const ext = { camera: previous, extend: previous, refs, videoRefs, audioRefs };
    expect(fit(ext)).toMatchObject({ seconds: 5, aspect: "21:9", usd: 2.32 });
    expect(fit({ ...ext, extend: undefined })).toMatchObject({ ok: false, why: { reason: expect.stringContaining("5 reference video") } });
    expect(fit({ ...ext, refs: [...refs, "extra"] })).toMatchObject({ ok: false });
    expect(fit({ ...ext, audioRefs: [...audioRefs, audio] })).toMatchObject({ ok: false });
    expect(fit({ ...ext, videoRefs: [...videoRefs, clip] })).toMatchObject({ ok: false });
    expect(fit({ ...ext, videoRefs: [{ ...clip, to: 28 }] })).toMatchObject({ ok: true, usd: 2.8 });
    expect(fit({ ...ext, videoRefs: [{ ...clip, to: 28.1 }] })).toMatchObject({ ok: false, why: { fix: "split" } });
    expect(fit({ videoRefs: [{ ...clip, to: 5.99 }] })).toMatchObject({ ok: false });
    expect(fit({ camera: { ...previous, from: 9 } })).toMatchObject({ ok: false });
    // 5.3 seconds of input fits 127 frames at 24 fps.
    expect(fit({ camera: { ...previous, from: 6.7 }, seconds: 5.3, cameraKind: "restyle" })).toMatchObject({ ok: true, seconds: 6, usd: 0.903 });
  });

  it("explains keyframes, numbered references, and the previous video", () => {
    const guide = (opts: Partial<MakeRequest>) => modelDirection(model, undefined, { ...request, ...opts }).join(" ");
    expect(guide({ refs: ["a", "b"] })).toMatch(/@Image1.*@Image2.*frame locks.*2\/20/);
    expect(guide({ camera: previous, extend: previous, videoRefs: [clip], audioRefs: [audio] }))
      .toMatch(/previous video.*1\/5 video slots from @Video1.*@Audio1.*128 MiB/);
    expect(modelDirection(CATALOG.find((m) => m.id === "muse-image-2")!).join(" ")).toContain("numbered from @Image1");
  });
});

describe("Muse Code subscription", () => {
  const image = CATALOG.find((m) => m.id === "muse-image-2")!;
  const still: MakeRequest = { op: "image", prompt: "A fishing boat", refs: ["boat"], count: 2 };
  const plan = { label: "Muse Code plan", state: "ready" } as const;
  const subscription = { "muse-code": plan };
  const both = { ...subscription, ...meta };

  it("picks the plan for stills and video and honors provider preferences and explicit choices", () => {
    for (const [m, req, cost, endpoint] of [
      [image, still, 0.02, "muse-image-2.0"],
      [model, request, 0.48, "muse-video-2.0"],
    ] as const) {
      const included = { model: m.id, route: "muse-code", endpoint, usd: 0 };
      const paid = { model: m.id, route: "meta", endpoint, usd: cost };
      expect(chooseModels(CATALOG, req, subscription).auto).toMatchObject(included);
      expect(chooseModels(CATALOG, req, both).auto).toMatchObject({ ...included, also: [{ route: "meta", usd: cost }] });
      expect(chooseModels(CATALOG, req, both, [], "meta").auto).toMatchObject({ ...paid, also: [{ route: "muse-code", usd: 0 }] });
      expect(fitModel(m, { ...req, via: "meta" }, both, "muse-code")).toMatchObject(paid);
      expect(fitModel(m, { ...req, via: "muse-code" }, both, "meta")).toMatchObject(included);
    }
  });

  it("checks the installed tools separately and retains the legacy plan route on older versions", () => {
    const unavailable = { kind: "install", reason: "Update Muse Code" } as const;
    const old = { "muse-code": { ...plan, endpoints: { "muse-image-2.0": unavailable, "muse-video-2.0": unavailable } } };
    expect(chooseModels(CATALOG, still, old).auto).toMatchObject({ model: "muse-image", route: "muse-code", usd: 0 });
    expect(chooseModels(CATALOG, request, old).auto).toBeUndefined();
    const gated: Record<string, ServiceState> = {
      ...meta,
      "muse-code": { ...plan, endpoints: { "muse-video-2.0": unavailable } },
    };
    expect(chooseModels(CATALOG, still, gated).auto).toMatchObject({ model: image.id, route: "muse-code", usd: 0 });
    expect(modelDirection(image, undefined, { ...still, via: "muse-code" }).join(" ")).toMatch(/1\/10 picture references.*aspect in words/);
    expect(fitModel(model, request, gated)).toMatchObject({ ok: true, route: "meta", usd: 0.48 });
    expect(fitModel(model, { ...request, via: "muse-code" }, gated)).toMatchObject({
      ok: false, why: { ...unavailable, service: "muse-code" },
    });
  });

  it("uses the plan allowance for edits and continuations and applies the same reference limits", () => {
    const edited = { ...request, camera: previous, refs: ["boat"], videoRefs: [clip], audioRefs: [audio], count: 2 };
    const continued = { ...edited, extend: previous };
    for (const req of [edited, continued]) {
      const fit = fitModel(model, req, both);
      expect(fit).toMatchObject({ ok: true, route: "muse-code", seconds: 5, usd: 0, also: [{ route: "meta", usd: 2.08 }] });
      if (!fit.ok) throw new Error(fit.why.reason);
      expect(modelDirection(model, undefined, req, fit).join(" ")).toMatch(/@Video1.*@Audio1.*50 MiB.*WAV.*plan allowance/);
    }
    expect(fitModel(model, { ...continued, videoRefs: Array(6).fill(clip) }, subscription)).toMatchObject({ ok: false });
    expect(fitModel(model, { ...continued, start: "first" }, subscription)).toMatchObject({ ok: false });
  });
});

describe("Muse 2 through fal and OpenRouter", () => {
  const image = CATALOG.find((m) => m.id === "muse-image-2")!;
  const hosts = {
    fal: { label: "fal", state: "ready" },
    openrouter: { label: "OpenRouter", state: "ready" },
  } as const;
  const sheet = { blockout: true, cut: "main", shot: "intro", mode: "sheet", from: 0, to: 6 } as const;

  it.each(["fal", "openrouter"] as const)("offers both models with just a %s key", (via) => {
    const only = { [via]: hosts[via] };
    const still = { op: "image", prompt: "Oil on canvas", count: 2 } as const;
    const refs = Array(10).fill("ferry");
    expect(fitModel(image, still, only)).toMatchObject({ route: via, usd: 0.02, endpoint: "meta/muse-image-2" });
    expect(fitModel(image, { ...still, refs }, only)).toMatchObject({
      route: via, usd: 0.02, endpoint: via === "fal" ? "meta/muse-image-2/edit" : "meta/muse-image-2",
    });
    expect(fitModel(image, { ...still, refs: [...refs, "extra"] }, only)).toMatchObject({ ok: false });
    expect(fitModel(model, request, only)).toMatchObject({ route: via, usd: 0.48, aspect: "21:9", seconds: 6 });
    expect(fitModel(model, { ...request, refs: Array(20).fill("ferry") }, only)).toMatchObject({ route: via, usd: 0.48 });
    expect(fitModel(model, { ...request, camera: sheet }, only)).toMatchObject({
      route: via, usd: 0.4, endpoint: via === "fal" ? "meta/muse-video-2/reference-to-video" : "meta/muse-video-2",
    });
  });

  it("routes the five fal modes separately and only offers the start frame on fal", () => {
    const available = { ...meta, ...hosts, "muse-code": { label: "Muse Code", state: "ready" } } as const;
    const mode = (opts: Partial<MakeRequest>) => fitModel(model, { ...request, via: "fal", ...opts }, available);
    expect(mode({})).toMatchObject({ endpoint: "meta/muse-video-2/text-to-video" });
    expect(mode({ start: "board", via: undefined })).toMatchObject({ route: "fal", endpoint: "meta/muse-video-2/image-to-video" });
    expect(mode({ refs: ["board"] })).toMatchObject({ endpoint: "meta/muse-video-2/reference-to-video" });
    expect(mode({ audioRefs: [audio] })).toMatchObject({ endpoint: "meta/muse-video-2/reference-to-video" });
    expect(mode({ audioRefs: [{ ...audio, to: 30.01 }] })).toMatchObject({ ok: false, why: { fix: "split" } });
    expect(mode({ videoRefs: [clip] })).toMatchObject({ endpoint: "meta/muse-video-2/video-to-video", usd: 0.8 });
    expect(mode({ camera: previous, extend: previous })).toMatchObject({ endpoint: "meta/muse-video-2/continue-video", usd: 0.72 });
    for (const via of ["meta", "muse-code", "openrouter"]) {
      expect(mode({ start: "board", via })).toMatchObject({ ok: false, why: { reason: expect.stringContaining("@Image1") } });
    }
    for (const extra of [{ refs: ["cast"] }, { end: "last" }, { audioRefs: [audio] }, { videoRefs: [clip] }]) {
      expect(mode({ start: "board", ...extra })).toMatchObject({ ok: false });
    }
    expect(modelDirection(model, undefined, { ...request, start: "board", via: "fal" }).join(" ")).toMatch(/opening frame.*locked start excludes/);
  });

  it.each(["fal", "openrouter"] as const)("bills inputs at 24 fps on %s and won't drop extra video references", (via) => {
    const camera = { ...previous, from: 6.7 }; // 127 frames, not a rounded-up 5.3 seconds
    const base = { ...request, via, camera, refs: ["boat"], audioRefs: [audio], seconds: 5.3 };
    const continuation = { ...base, extend: camera };
    expect(fitModel(model, { ...base, videoRefs: [clip], count: 2 }, hosts)).toMatchObject({ route: via, seconds: 6, usd: 2.447 });
    expect(fitModel(model, continuation, hosts)).toMatchObject({ route: via, seconds: 6, usd: 0.903 });
    expect(fitModel(model, { ...continuation, videoRefs: [clip] }, hosts)).toMatchObject({ ok: false, why: { fix: "drop-refs" } });
    expect(fitModel(model, { ...continuation, via: undefined, videoRefs: [clip] }, { ...meta, ...hosts }, via)).toMatchObject({ route: "meta" });
    const notes = modelDirection(model, undefined, continuation).join(" ");
    expect(notes).toContain("only clip");
    expect(notes).not.toContain("video slots from @Video1");
  });

  it("requires HTTPS staging for local OpenRouter audio and video and preserves the plan choice", () => {
    const via = "openrouter";
    for (const source of [{ videoRefs: [clip] }, { camera: previous, extend: previous }, { audioRefs: [audio] }]) {
      const req = { ...request, via, ...source };
      expect(fitModel(model, req, { openrouter: hosts.openrouter })).toMatchObject({ ok: false, why: { kind: "connect", services: expect.arrayContaining(["fal"]) } });
      expect(fitModel(model, req, hosts)).toMatchObject({ route: via, endpoint: "meta/muse-video-2" });
      expect(modelDirection(model, undefined, req).join(" ")).toContain("public HTTPS");
    }
    const all = { ...meta, ...hosts, "muse-code": { label: "Muse Code", state: "ready" } } as const;
    expect(fitModel(model, request, all)).toMatchObject({
      route: "muse-code", usd: 0, also: [{ route: "meta", usd: 0.48 }, { route: "fal", usd: 0.48 }, { route: "openrouter", usd: 0.48 }],
    });
    expect(fitModel(model, request, all, via)).toMatchObject({ route: via, usd: 0.48 });
  });
});
