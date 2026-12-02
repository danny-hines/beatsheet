import { describe, expect, it } from "vitest";
import {
  CATALOG,
  castOf,
  castPrompt,
  cinematographyPrefix,
  compTakes,
  extendPromptFor,
  fitModel,
  lintPrompt,
  packCastPictures,
  reanglePromptFor,
  resolveTimeline,
  SFX_MARKERS,
  type Project,
  type ServiceState,
} from "../src/index.ts";

const baseProject = (): Project => ({
  id: "wave12",
  title: "Wave 1 & 2 Test",
  sources: [],
  brief: { goal: "Test" },
  assets: [
    { id: "take-1", kind: "video", path: "t1.mp4", duration: 10 },
    { id: "take-2", kind: "video", path: "t2.mp4", duration: 10 },
    { id: "custom-riser", kind: "sfx", path: "r.wav", duration: 2, audioMarkers: { onset: 0.2, peak: 1.8, tailEnd: 1.9 } },
  ],
  cut: { id: "main", name: "Main" },
  recipe: "film",
  spec: {},
  formats: [{ id: "16x9", label: "16:9", width: 1920, height: 1080, fps: 24 }],
  stages: {
    brief: { status: "done" },
    material: { status: "done" },
    structure: { status: "done" },
    board: { status: "done" },
    assemble: { status: "active" },
    craft: { status: "todo" },
    sound: { status: "todo" },
    finish: { status: "todo" },
  },
  spine: "shots",
  tracks: [{ id: "pic", kind: "picture", label: "Picture" }],
  shots: [
    { id: "s1", track: "pic", start: { kind: "time", t: 0 }, duration: 4, content: { kind: "coded", component: "scenes/Hero.tsx#Hero" }, fidelity: "rough" },
    {
      id: "s2",
      track: "pic",
      duration: 8,
      label: "Bench dialogue",
      content: { kind: "generated", prompt: "Two friends on bench", take: "take-1", takes: ["take-1", "take-2"] },
      fidelity: "rough",
    },
    { id: "s3", track: "pic", duration: 3, content: { kind: "placeholder", description: "End" }, fidelity: "idea" },
  ],
  notes: [],
});

describe("Wave 1 & 2 schema features", () => {
  it("resolves scene-event anchors with optional posterisation quantization and envelope-aligned SFX", () => {
    const p = baseProject();
    p.sfx = [
      { id: "x1", sound: "whoosh", at: { kind: "shot", shot: "s2" }, align: "peak" },
      { id: "x2", sound: "riser", at: { kind: "time", t: 0.5 }, align: "end" },
      { id: "x3", sound: "marimba-click", at: { kind: "scene-event", shot: "s1", event: "card.open", quant: 12 }, align: "peak", pitch: 1.2 },
      {
        id: "bed1",
        sound: "air-bed",
        at: { kind: "time", t: 0 },
        type: "bed",
        end: { kind: "end" },
        gain: 0.25,
        env: [
          { at: { kind: "time", t: 0 }, db: -6 },
          { at: { kind: "shot", shot: "s2" }, db: 0 },
        ],
      },
    ];
    const tl = resolveTimeline(p, "16x9", { sceneEvents: { s1: [{ name: "card.open", t: 1.02 }] } });
    expect(tl.diagnostics).toEqual([]);

    const whoosh = tl.sfx.find((x) => x.id === "x1")!;
    expect(whoosh.t).toBeCloseTo(4 - SFX_MARKERS.whoosh.peak, 3);
    expect(whoosh.at).toBeCloseTo(4, 3);

    // Riser ending at 0.5s starts before 0 -> clamped to t=0 with trimStart = tailEnd - 0.5
    const riser = tl.sfx.find((x) => x.id === "x2")!;
    expect(riser.t).toBe(0);
    expect(riser.trimStart).toBeCloseTo(SFX_MARKERS.riser.tailEnd - 0.5, 3);

    // 1.02s quantized up to 12fps grid -> ceil(1.02*12)/12 = 13/12 = 1.0833s; shifted by peak/1.2
    const click = tl.sfx.find((x) => x.id === "x3")!;
    expect(click.at).toBeCloseTo(13 / 12, 3);
    expect(click.t).toBeCloseTo(13 / 12 - SFX_MARKERS["marimba-click"].peak / 1.2, 3);
    expect(click.pitch).toBe(1.2);

    const bed = tl.sfx.find((x) => x.id === "bed1")!;
    expect(bed.type).toBe("bed");
    expect(bed.end).toBeCloseTo(15, 3);
    expect(bed.env).toEqual([
      { t: 0, db: -6 },
      { t: 4, db: 0 },
    ]);
  });

  it("never throws when a scene-event is missing and reports a clean diagnostic", () => {
    const p = baseProject();
    p.sfx = [{ id: "bad", sound: "pop", at: { kind: "scene-event", shot: "s1", event: "missing.beat" } }];
    const tl = resolveTimeline(p, "16x9");
    expect(Number.isNaN(tl.sfx[0]!.t)).toBe(true);
    expect(tl.diagnostics[0]!.message).toContain("missing.beat");
  });

  it("comps / mines multiple takes of a generated shot in place while re-anchoring end references", () => {
    const p = baseProject();
    p.markers = [{ id: "after-s2", label: "After bench", at: { kind: "shot", shot: "s2", edge: "end" } }];
    const tl = resolveTimeline(p, "16x9");
    const ids = compTakes(p, tl, "s2", [
      { take: "take-2", from: 1.2, to: 4.0, label: "Opening swagger" },
      { take: "take-1", from: 4.5, to: 8.5, label: "Bench payoff" },
    ]);
    expect(ids).toEqual(["s2", "s2-2"]);
    expect(p.shots.map((s) => s.id)).toEqual(["s1", "s2", "s2-2", "s3"]);
    const first = p.shots[1]!;
    const second = p.shots[2]!;
    expect(first.duration).toBe(2.8);
    expect(first.content.kind === "generated" && first.content.take).toBe("take-2");
    expect(first.content.kind === "generated" && first.content.in).toBe(1.2);
    expect(second.duration).toBe(4);
    expect(second.content.kind === "generated" && second.content.take).toBe("take-1");
    expect(second.content.kind === "generated" && second.content.in).toBe(4.5);
    expect(p.markers[0]!.at).toEqual({ kind: "shot", shot: "s2-2", edge: "end" });
  });

  it("prefixes cinematography, appends anti-sheet-leak guard on video, and supports rawPrompt mode", () => {
    const cast = [
      { id: "mara", name: "Mara", kind: "character" as const, about: "dark hair", wears: "yellow raincoat", faceSheet: "m-face", outfitSheet: "m-out" },
    ];
    const uses = castOf("@mara steps into the alley", cast);
    const packed = packCastPictures(uses, { max: 4, strategy: "split-360", cast });
    const cine = { camera: "ARRI Alexa 35", lens: "35mm Signature Prime", grade: "muted teal shadows, warm skin" };
    expect(cinematographyPrefix(cine)).toContain("ARRI Alexa 35");

    const prompt = castPrompt("@mara steps into the alley", uses, packed, cast, { cinematography: cine, video: true });
    expect(prompt.startsWith("Global look: ARRI Alexa 35")).toBe(true);
    expect(prompt).toContain("headless mannequin necks");
    expect(prompt).toContain("every person appears whole with their head inside the scene");

    const raw = castPrompt("HEADER: 2 shots. @image1 walks forward.", uses, packed, cast, { rawPrompt: true, video: true });
    expect(raw).toBe("HEADER: 2 shots. @image1 walks forward.");
  });

  it("lints MAGI-2 char caps, fractional timecodes, optical flaws, Seedance dialogue budget, and still edit washing", () => {
    const magiLint = lintPrompt({
      model: "magi-2",
      op: "video",
      prompt: "0.0-3.5s heavy film grain and halation " + "a".repeat(15100),
      seconds: 8,
    });
    expect(magiLint.map((x) => x.id)).toEqual(["max-prompt-chars", "magi-fractional-time", "magi-optical-flaws"]);
    expect(magiLint[0]!.severity).toBe("error");

    const seedLint = lintPrompt({
      model: "seedance-2.5",
      op: "video",
      prompt: 'She speaks with clear lip seals and jaw drop: "This sentence has way too many spoken words crammed into just four seconds of video footage today."',
      seconds: 4,
      hasAttachedAudio: false,
    });
    expect(seedLint.map((x) => x.id)).toEqual(["seedance-dialogue-budget", "seedance-no-text-shield", "seedance-mouth-mechanics-generated"]);

    const editLint = lintPrompt({ model: "nano-banana-2.1", op: "image", prompt: "Fix hat", editDepth: 2 });
    expect(editLint.map((x) => x.id)).toEqual(["still-edit-washing"]);
  });

  it("enforces MAGI-2 15,000 char cap, multi-video limits, and Tein voiceVideoFallback for real-person voice refs", () => {
    const magi2 = CATALOG.find((m) => m.id === "magi-2")!;
    const seedance = CATALOG.find((m) => m.id === "seedance-2.5")!;
    const services: Record<string, ServiceState> = {
      higgsfield: { label: "Higgsfield", state: "ready" },
      tein: { label: "Tein", state: "ready" },
      fal: { label: "fal", state: "ready" },
    };

    expect(fitModel(magi2, { op: "video", prompt: "x".repeat(15001), seconds: 6 }, services)).toMatchObject({
      ok: false,
      why: { kind: "fit", reason: expect.stringContaining("15,000") },
    });

    // Multi-video refs fit on MAGI-2 (up to 5) and Seedance 2.5 (up to 3), rejected past cap.
    const twoVids = [
      { kind: "cast-video" as const, cast: "mara", asset: "mara-vs" },
      { kind: "prop-scale" as const, cast: "sword", asset: "sword-scale" },
    ];
    expect(fitModel(seedance, { op: "video", prompt: "action", seconds: 6, videoRefs: twoVids }, services)).toMatchObject({ ok: true });
    expect(
      fitModel(
        seedance,
        { op: "video", prompt: "action", seconds: 6, videoRefs: [...twoVids, ...twoVids] },
        services,
      ),
    ).toMatchObject({ ok: false, why: { kind: "fit", reason: expect.stringContaining("up to 3 reference videos") } });

    // Real person + voice-timbre audioRef succeeds on Tein via voiceVideoFallback (while music audioRef still rejects on Tein)!
    const voiceRef = [{ kind: "voice" as const, cast: "mara", asset: "mara-voice", from: 0, to: 5 }];
    expect(fitModel(seedance, { op: "video", prompt: "dialogue", seconds: 6, realPeople: ["Mara"], audioRefs: voiceRef }, services)).toMatchObject({
      ok: true,
      route: "tein",
    });

    // Prompt builders produce clear instructions.
    expect(extendPromptFor("break-hold", "She turns to the window.")).toContain("quarter second");
    expect(reanglePromptFor([{ at: 0, to: 3, shot: "85mm side profile" }])).toContain("Completely abandon the original video's camera position");
  });
});
