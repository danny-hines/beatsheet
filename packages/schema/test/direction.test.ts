import { describe, expect, it } from "vitest";
import { CATALOG } from "../src/catalog.ts";
import { modelDirection } from "../src/direction.ts";
import { fitModel, type MakeRequest } from "../src/make.ts";

const model = (id: string) => CATALOG.find((m) => m.id === id)!;
const video = (id: string, via: string, req: Partial<MakeRequest> = {}) =>
  modelDirection(model(id), undefined, { op: "video", prompt: "", via, ...req }).join("\n");

describe("model direction", () => {
  it("gives a stable standalone instruction without a project or request, including on new models", () => {
    for (const m of CATALOG) {
      for (const route of m.routes) {
        const lines = modelDirection(m, route);
        expect(lines).toEqual(modelDirection(m, route));
        expect(lines[0]!.length).toBeGreaterThan(30);
        expect(lines.join(" ")).not.toMatch(/undefined|NaN|\b0\/\d+/);
      }
    }
    const unknown = { ...model("kling-3"), id: "new-model" };
    expect(modelDirection(unknown).join(" ")).toMatch(/camera move.*Silent/s);
  });

  it("lets Kling 4 lock frames alongside packed cast. Both frames and each composite consume a slot", () => {
    const req: Partial<MakeRequest> = {
      start: "first",
      end: "last",
      refs: ["face", "coat"],
      packedRefs: [{ kind: "composite", face: "face", outfit: "coat", mode: "portrait-outfit", role: "composite" }],
    };
    const kling = video("kling-4", "fal", req);
    expect(kling).toMatch(/locked frame.*clockwise orbit/s);
    expect(kling).toContain("includeCastRefs: true");
    expect(kling).toContain("1/8 picture references, numbered from @Image1");
    expect(video("kling-4", "runway", req)).toContain("1/8 picture references, numbered from Image 1");
    const seedance = video("seedance-2.5", "fal", { start: "first" });
    expect(seedance).toContain("locked start excludes");
    expect(seedance).not.toMatch(/@Image1|@Audio1|@Video1/);
  });

  it("distinguishes the blockout sheet from a video and scopes raw labels to the right adapter", () => {
    const req: MakeRequest = {
      op: "video", prompt: "", rawPrompt: true, refs: ["hero"],
      camera: { blockout: true, cut: "main", shot: "intro", mode: "sheet", from: 0, to: 6 },
      videoRefs: [{ kind: "cast-video", cast: "jo", asset: "voice-sheet" }],
    };
    const fal = video("seedance-2.5", "fal", req);
    expect(fal).toContain("@Image1 is the blockout sheet");
    expect(fal).toContain("2/30 picture references");
    expect(fal).toContain("1/3 video slots from @Video1");
    expect(fal).toContain("numbered handles suppress automatic picture labels");
    expect(fal).toContain("@Audio1");
    expect(fal).toContain("14 days");
    const router = video("seedance-2.5", "openrouter", req);
    expect(router).not.toMatch(/@(Image|Audio|Video)1|fromDraft/);
    expect(router).toContain("public HTTPS");
    expect(router).toContain("finals separately");
  });

  it("counts each Tein voice fallback against the shared camera and video budget", () => {
    const notes = video("seedance-2.5", "tein", {
      camera: { asset: "guide", from: 0, to: 5 },
      audioRefs: [{ kind: "voice", cast: "jo", asset: "voice", from: 0, to: 3 }],
      videoRefs: [{ kind: "prop-scale", cast: "case", asset: "scale" }],
    });
    expect(notes).toContain("3/3 video slots");
    expect(notes).toContain("black-screen video");
    expect(notes).not.toMatch(/beat sync|@Audio1/);
    expect(notes).toContain("7 days");
  });

  it("uses fitted duration and route, separates generated speech from cut audio and respects route overrides", () => {
    const m = model("seedance-2.5");
    const req: MakeRequest = { op: "video", prompt: "", seconds: 12, multiShot: true };
    const fit = fitModel(m, req, { runway: { state: "ready", label: "Runway" } });
    if (!fit.ok) throw new Error(fit.why.reason);
    const multi = modelDirection(m, undefined, req, fit).join("\n");
    expect(multi).toContain(`HARD CUT boundaries. Make the ranges add up to ${fit.seconds}s`);
    expect(multi).not.toContain("one continuous shot");
    expect(multi).toContain("2.5–3 words/s");
    expect(multi).toContain("3 clips, 2–15s each and 15s total");
    const music = video(m.id, "fal", { audioRefs: [{ kind: "music", from: 4, to: 12 }] });
    expect(music).toContain("mutes generated audio");
    expect(music).not.toContain("words/s");
    expect(video("wan-3", "openrouter")).not.toContain("audioRefs");
  });

  it("avoids fresh-generation instructions and provider identifiers on a draft completion", () => {
    const notes = video("seedance-2.5", "fal", { draft: { asset: "rough", id: "provider-task", model: "seedance-2.5", route: "fal" } });
    expect(notes).toContain("Finalize the selected draft");
    expect(notes).not.toMatch(/provider-task|one continuous shot|slots/);
  });

  it("separates an attached dialogue clip from generated lines and warns before staging speech", () => {
    const speech = { asset: "take", from: 5, to: 9 };
    const lines = video("seedance-2.5", "fal", { audioRefs: [{ kind: "asset", role: "dialogue", ...speech }] });
    expect(lines).toContain("match lip timing");
    expect(lines).not.toMatch(/words\/s|mutes generated audio/);
    expect(video("heygen-avatar-6", "openrouter", { speech, start: "portrait" })).toContain("public HTTPS");
    expect(video("infinitetalk", "comfy", { speech, start: "portrait" })).not.toContain("public HTTPS");
  });

  it("distinguishes structured shots, local workflows, movement copy and speech-only jobs", () => {
    for (const via of ["higgsfield", "fal"]) {
      const magi = video("magi-2", via, { multiShot: true, camera: { asset: "move", from: 1, to: 8 } });
      expect(magi).toMatch(/SYNOPSIS.*whole seconds.*15000/s);
      expect(magi).toMatch(/1\/5 video slots.*30s total.*5 clips.*30s total/s);
    }
    expect(video("minimax-h3", "comfy")).toMatch(/<Picture 1>.*integrated_multimodal_description/s);
    expect(video("minimax-h3", "fal")).not.toContain("integrated_multimodal_description");
    expect(video("kling-motion", "fal")).toContain("first frame of drive");
    expect(video("kling-lipsync", "fal")).toContain("ignores prompt text");
    expect(video("kling-avatar-2-pro", "fal")).toContain("gestures");
  });

  it("uses the selected HappyWan mode for locked frames, references, edits and continuations", () => {
    const camera = { asset: "tail", from: 0, to: 4 };
    const end = video("happywan", "fal", { end: "landing" });
    expect(end).toContain("last frame fixed");
    expect(end).not.toMatch(/both endpoint|video slots|audioRefs|includeCastRefs/);
    const multi = video("happywan", "fal", { multiShot: true, camera });
    expect(multi).toMatch(/tenths of a second.*25000.*45s total.*10 clips.*45s total/s);
    const edit = video("happywan", "fal", { camera, cameraKind: "restyle" });
    expect(edit).toMatch(/time range.*Video 1 is the source.*Video 2.*audioRefs/s);
    const extend = video("happywan", "fal", { camera, extend: camera });
    expect(extend).toMatch(/last frame.*video inputs only.*new segment.*Video 2/s);
    expect(extend).not.toMatch(/picture references|audioRefs|includeCastRefs/);
  });

  it("shows the shared reference budget on both FLUX variants, counting a sheet as one picture", () => {
    for (const id of ["flux-3.1-fast", "flux-3.1"]) {
      const text = video(id, "fal", {
        refs: ["actor"],
        camera: { blockout: true, cut: "main", shot: "push", from: 0, to: 7, mode: "sheet" },
        videoRefs: [{ kind: "clip", asset: "voice", from: 0, to: 5 }],
        audioRefs: [{ kind: "music", from: 0, to: 7 }],
      });
      expect(text).toMatch(/one to three.*2\/6 picture references.*separate performances.*4\/8 shared.*20s or less.*mutes generated audio/s);
      expect(text).not.toMatch(/160s total|@Image1/);
      const start = video(id, "fal", { start: "first" });
      expect(start).toContain("locked opening");
      expect(start).not.toMatch(/Image 1|shared reference slots/);
    }
  });

  it("applies the selected still route’s reference cap and the model’s editing style", () => {
    const image = (id: string, via: string) => modelDirection(model(id), undefined, { op: "image", prompt: "", via, refs: ["base"] }).join("\n");
    expect(image("nano-banana-3", "antigravity")).toContain("1/3 picture references");
    expect(image("nano-banana-3", "fal")).toMatch(/composition.*1\/14 picture references/s);
    expect(image("nano-banana-2.1", "fal")).toContain("1/14 picture references");
    expect(image("flux3-klein", "comfy")).toMatch(/complete caption.*single portrait/s);
    expect(image("seedream-5-5", "openrouter")).toContain("HEX colors");
    expect(image("gpt-image", "openai")).toContain("exact lettering");
    expect(modelDirection(model("soul-2")).join(" ")).toContain("Text only");
  });
});
