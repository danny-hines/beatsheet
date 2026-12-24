import { execFile } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import sharp from "sharp";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { resolveTimeline, SFX_MARKERS, SFX_SOUNDS, STAGE_IDS, type ProjectFile } from "@beatsheet/schema";

const run = promisify(execFile);

const home = mkdtempSync(join(tmpdir(), "beatsheet-wave12-"));
const projectsDir = join(home, "projects");
const PROJECT = "wave12-demo";

let store: typeof import("../src/store.ts");
let audio: typeof import("../src/audio.ts");
let voices: typeof import("../src/voices.ts");
let scenes: typeof import("../src/scenes.ts");
let lookMod: typeof import("../src/look.ts");
let make: typeof import("../src/make.ts");
let reangle: typeof import("../src/reangle.ts");
let voicesheet: typeof import("../src/voicesheet.ts");
let generate: typeof import("../src/generate.ts");
let probeMod: typeof import("../src/probe.ts");
let soundsMod: typeof import("../src/sounds.ts");

beforeAll(async () => {
  process.env.BEATSHEET_PROJECTS = projectsDir;
  process.env.BEATSHEET_HOME = home;
  store = await import("../src/store.ts");
  audio = await import("../src/audio.ts");
  voices = await import("../src/voices.ts");
  scenes = await import("../src/scenes.ts");
  lookMod = await import("../src/look.ts");
  make = await import("../src/make.ts");
  reangle = await import("../src/reangle.ts");
  voicesheet = await import("../src/voicesheet.ts");
  generate = await import("../src/generate.ts");
  probeMod = await import("../src/probe.ts");
  soundsMod = await import("../src/sounds.ts");

  const doc: ProjectFile = {
    schema: "beatsheet/0.2",
    id: PROJECT,
    title: "Wave 1 & 2 Test",
    createdAt: "2026-11-29T00:00:00Z",
    brief: { goal: "Wave 1 & 2 test project" },
    sources: [{ id: "src", path: join(projectsDir, PROJECT) }],
    assets: [],
    cast: [
      { id: "maya", kind: "character", name: "Maya", about: "young architect, dark bob", wears: "cream linen sundress", headlessCut: "neck-cut" },
      { id: "key", kind: "prop", name: "Brass Key", about: "ornate antique brass key", realSize: "8cm long, fits inside closed palm" },
    ],
    cuts: [
      {
        id: "main",
        name: "Main",
        recipe: "film",
        spine: "shots",
        spec: { purpose: "test" },
        stages: Object.fromEntries(STAGE_IDS.map((k) => [k, { status: "todo" as const }])) as ProjectFile["cuts"][0]["stages"],
        formats: [{ id: "landscape", label: "16:9", width: 1280, height: 720, fps: 30 }],
        tracks: [{ id: "pic", kind: "picture", label: "Picture" }],
        shots: [
          { id: "s1", track: "pic", fidelity: "idea", intent: "Wide arrival at rain-slick courtyard", start: { kind: "time", t: 0 }, duration: 4, content: { kind: "placeholder", description: "@maya crosses the courtyard" } },
          { id: "s2", track: "pic", fidelity: "idea", intent: "Close-up picking up the key", duration: 3, content: { kind: "placeholder", description: "@maya lifts @key" } },
        ],
        notes: [],
      },
    ],
  };
  store.createProject(PROJECT, doc);
});

afterAll(() => {
  rmSync(home, { recursive: true, force: true });
});

describe("Wave 1 & 2 engine features", () => {
  it("strips ElevenLabs v4 audio tags cleanly for captions and alignment", () => {
    expect(voices.stripAudioTags("[whispering] Hold still... [sigh] did you hear that?")).toBe("Hold still... did you hear that?");
    expect(voices.stripAudioTags("[warm, smiling] Please call Stella.")).toBe("Please call Stella.");
    expect(voices.stripAudioTags("Plain line without tags")).toBe("Plain line without tags");
  });

  it("measures accurate envelope markers on the 48kHz stereo SFX kit and wraps audio as a whole-second black MP4", async () => {
    const whoosh = soundsMod.builtinSfxFile("whoosh")!;
    expect(whoosh).toBeTruthy();
    const info = await probeMod.probe(whoosh);
    expect(info.kind).toBe("audio");

    const markers = await audio.computeAudioMarkers(whoosh);
    expect(markers).toBeDefined();
    expect(markers!.peak).toBeGreaterThan(0.15);
    expect(markers!.peak).toBeLessThan(0.6);
    expect(Math.abs(markers!.peak - SFX_MARKERS.whoosh.peak)).toBeLessThan(0.05);
    expect(SFX_SOUNDS).toContain("sub-hit");
    expect(SFX_SOUNDS).toContain("suction");
    expect(SFX_SOUNDS).toContain("pad-warm");

    const outMp4 = join(home, "voice-black.mp4");
    const wrapped = await audio.wrapAudioAsBlackVideo(whoosh, outMp4, { minSeconds: 5, maxSeconds: 15 });
    expect(wrapped.seconds).toBe(5);
    const vInfo = await probeMod.probe(wrapped.file);
    expect(vInfo.kind).toBe("video");
    expect(vInfo.width).toBe(1280);
    expect(vInfo.height).toBe(720);
    expect(vInfo.duration).toBeGreaterThanOrEqual(4.8);
  });

  it("generates Castkit 18% flat neutral gray sheets with neckline-aware headlessCut and prop scale notes", () => {
    const outfitReq = make.requestFor(PROJECT, { op: "image", sheet: "maya", sheetKind: "outfit-sheet" });
    expect(outfitReq.sent).toContain("18% neutral mid-gray color field");
    expect(outfitReq.sent).toContain("Relit completely from scratch");
    expect(outfitReq.sent).toContain("cleanly cropped horizontally across the bare neck below the jawline");
    expect(outfitReq.sent).toContain("hair belongs on the face sheet");

    const faceReq = make.requestFor(PROJECT, { op: "image", sheet: "maya", sheetKind: "face-sheet" });
    expect(faceReq.sent).toContain("3x2 grid");
    expect(faceReq.sent).toContain("0-degree elevation");
    expect(faceReq.sent).toContain("generous headroom above the hair");

    const propReq = make.requestFor(PROJECT, { op: "image", sheet: "key" });
    expect(propReq.sent).toContain("8cm long, fits inside closed palm");
  });

  it("extracts cinematography & palette from a reference still, saves to /look, and prefixes scene prompts (not sheets)", async () => {
    const dir = join(projectsDir, PROJECT);
    const stillPath = join(dir, "ref-film.png");
    await sharp({ create: { width: 128, height: 72, channels: 3, background: { r: 30, g: 55, b: 85 } } }).png().toFile(stillPath);
    const { addAsset } = await import("../src/ingest.ts");
    const asset = await addAsset(PROJECT, stillPath, { id: "ref-film", label: "Mood frame" });

    const res = await lookMod.extractLook(PROJECT, { asset: asset.id, saveToLook: true });
    expect(res.saved).toBe(true);
    expect(res.cinematography.colorBands).toContain("70% dominant");
    expect(res.colors.paper).toMatch(/^#[0-9a-f]{6}$/i);

    const shotReq = make.requestFor(PROJECT, { op: "image", shot: "s1" });
    expect(shotReq.sent).toContain("Global look:");
    expect(shotReq.sent).toContain("70% dominant");
    const sheetReq = make.requestFor(PROJECT, { op: "image", sheet: "maya", sheetKind: "face-sheet" });
    expect(sheetReq.sent).not.toContain("Global look:");
  });

  it("evaluates coded scene events() exports and resolves scene-event timeline anchors cleanly", async () => {
    const code = `
export function events(props: { hitAt?: number }, duration: number) {
  return [
    { name: "card-enter", t: 0.4 },
    { name: "badge-lock", t: props.hitAt ?? duration * 0.5 },
  ];
}
export function DemoScene() { return null; }
`;
    const written = await scenes.writeScene(PROJECT, "DemoScene.tsx", code);
    expect("error" in written.result).toBe(false);

    store.updateProject(PROJECT, (p) => {
      p.shots.push({
        id: "coded-1",
        track: "pic",
        fidelity: "final",
        duration: 4,
        content: { kind: "coded", component: `${written.path}#DemoScene`, props: { hitAt: 1.5 } },
      });
      p.sfx = [
        { id: "hit-1", sound: "pop", at: { kind: "scene-event", shot: "coded-1", event: "badge-lock" }, align: "peak" },
      ];
    });

    const { project } = store.loadProject(PROJECT);
    const evs = await scenes.sceneEventsForProject(PROJECT, project, "landscape");
    expect(evs["coded-1"]).toEqual([
      { name: "card-enter", t: 0.4 },
      { name: "badge-lock", t: 1.5 },
    ]);

    const tl = resolveTimeline(project, "landscape", { sceneEvents: evs });
    const shotStart = tl.shots.find((s) => s.id === "coded-1")!.start;
    expect(tl.sfx[0]!.at).toBeCloseTo(shotStart + 1.5, 3);
  });

  it("tells a scene's events() when words are spoken, from the start of its own shot", async () => {
    const code = `
export function SpokenEvents(props: unknown, duration: number, ctx: any) {
  return [
    { name: "said", t: ctx.word("Clockwise") ?? -1 },
    { name: "first-word", t: ctx.words[0].s },
    { name: "start", t: ctx.start },
    { name: "size", t: ctx.width / 1000 },
  ];
}
export function Spoken() { return null; }
`;
    const written = await scenes.writeScene(PROJECT, "Spoken.tsx", code);
    expect("error" in written.result).toBe(false);
    const { project } = store.loadProject(PROJECT);
    const words = [{ w: "It", s: 0, e: 0.2 }, { w: "turns", s: 0.3, e: 0.6 }, { w: "clockwise,", s: 2.1, e: 2.7 }, { w: "again.", s: 2.8, e: 3.2 }];
    const spoken: typeof project = {
      ...project,
      voice: { leadIn: 0.4, defaultGap: 0.3, tail: 1, lines: [{ id: "l1", text: "It turns clockwise, again.", file: "l1.wav", duration: 3.4, words }] } as typeof project.voice,
      shots: [
        { id: "before", track: "pic", fidelity: "final", duration: 1.5, content: { kind: "color", color: "#000" } },
        { id: "spoken", track: "pic", fidelity: "final", duration: 4, content: { kind: "coded", component: `${written.path}#Spoken`, props: {} } },
      ] as typeof project.shots,
      sfx: [{ id: "tick", sound: "pop", at: { kind: "scene-event", shot: "spoken", event: "said" } }],
    };
    const lineStart = resolveTimeline(spoken, "landscape").lines[0]!.start;
    const evs = await scenes.sceneEventsForProject(PROJECT, spoken, "landscape");
    const at = Object.fromEntries((evs.spoken ?? []).map((e) => [e.name, e.t]));
    expect(at.start).toBeCloseTo(1.5, 3);
    expect(at.said).toBeCloseTo(lineStart + 2.1 - 1.5, 3);
    expect(at.said! + at.start!).toBeCloseTo(lineStart + 2.1, 3);
    expect(resolveTimeline(spoken, "landscape", { sceneEvents: evs }).sfx[0]!.t).toBeCloseTo(lineStart + 2.1, 2);
  });

  it("runs events() of a scene that builds with three at the top of its file, and says why when one fails", async () => {
    const code = `
import * as THREE from "three";
import { Vector2 } from "three";
import * as M from "@beatsheet/motion";
import { useScene } from "@beatsheet/motion";
const HUB = new THREE.Vector3(0, 1, 2), RIM = new Vector2(3, 4);
const material = new THREE.MeshStandardMaterial({ color: "#fff" }), far = HUB.x * 2 + RIM.y;
class Coil extends THREE.Curve<THREE.Vector3> { getPoint(u: number) { return new THREE.Vector3(u, 0, 0); } }
const coil = new Coil(), flat = material instanceof THREE.MeshStandardMaterial;
export function DeepEvents(props: { broken?: boolean }, duration: number) {
  if (props.broken) throw new Error("no such wheel");
  return [{ name: "turn", t: M.clamp(duration * 0.25, 0, 9) }];
}
export function Deep() { useScene(); return null; }
`;
    const written = await scenes.writeScene(PROJECT, "Deep.tsx", code);
    expect("error" in written.result).toBe(false);
    const { project } = store.loadProject(PROJECT);
    const shot = (id: string, props: Record<string, unknown>) => ({ id, track: "pic", fidelity: "final" as const, duration: 4, content: { kind: "coded" as const, component: `${written.path}#Deep`, props } });
    const ran = await scenes.runSceneEvents(PROJECT, { ...project, shots: [shot("ok", {}), shot("bad", { broken: true })] as typeof project.shots, sfx: [] }, "landscape");
    expect(ran.problems.ok).toBeUndefined();
    expect(ran.events.ok).toEqual([{ name: "turn", t: 1 }]);
    expect(ran.events.bad).toBeUndefined();
    expect(ran.problems.bad).toBe(`DeepEvents in ${written.path} stopped: no such wheel`);
  });

  it("tracks sequential still editDepth, builds reangle & extend requests with proper padding/durations, and generates voicesheet + music briefs", async () => {
    const dir = join(projectsDir, PROJECT);
    const clipPath = join(dir, "sample-clip.mp4");
    await run("ffmpeg", [
      "-v", "error", "-y",
      "-f", "lavfi", "-i", "color=c=navy:s=640x360:d=6:r=24",
      "-f", "lavfi", "-i", "sine=frequency=440:duration=6",
      "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest", clipPath,
    ]);
    const { addAsset } = await import("../src/ingest.ts");
    const clip = await addAsset(PROJECT, clipPath, { id: "clip-1", label: "Master take" });

    // Reangle plan adds +1s tail padding and cameraKind: "reangle" without clamping to raw 5s span.
    const rp = reangle.reanglePlan(PROJECT, clip.id, {
      from: 0,
      to: 5,
      angles: [
        { at: 0, to: 2.5, shot: "Low-angle 24mm tracking left" },
        { at: 2.5, to: 5, shot: "Tight 85mm over-shoulder close-up" },
      ],
    });
    expect(rp.seconds).toBe(6);
    expect(rp.prompt).toContain("Shot 1 (0.0s–2.5s): HARD CUT to Low-angle 24mm tracking left");
    expect(rp.ask.cameraKind).toBe("reangle");

    // Extend request uses trailing 3s context while keeping the new continuation length (8s).
    const extReq = make.requestFor(PROJECT, {
      op: "video",
      prompt: "Maya turns toward the doorway and steps outside",
      extend: { asset: clip.id, mode: "new-beat" },
      seconds: 8,
    });
    expect(extReq.cameraKind).toBe("extend");
    expect(extReq.seconds).toBe(8);
    expect(extReq.extend).toMatchObject({ asset: clip.id, from: 3, to: 6, mode: "new-beat" });
    expect(extReq.sent).toContain("picking up unbroken from the exact final frame");

    // Sequential still editDepth increments past 2 to trigger edit-washing warnings.
    const img1 = join(dir, "gen1.png");
    const img2 = join(dir, "gen2.png");
    await sharp({ create: { width: 64, height: 64, channels: 3, background: { r: 100, g: 100, b: 100 } } }).png().toFile(img1);
    await sharp({ create: { width: 64, height: 64, channels: 3, background: { r: 120, g: 120, b: 120 } } }).png().toFile(img2);
    await addAsset(PROJECT, img1, { id: "gen-board-1", provenance: { source: "generated", op: "image" } });
    await addAsset(PROJECT, img2, { id: "gen-board-2", provenance: { source: "generated", op: "image", editDepth: 1, rootAsset: "gen-board-1" } });
    const editReq = make.requestFor(PROJECT, { op: "image", prompt: "tweak light", refs: ["gen-board-2"] });
    expect(editReq.editDepth).toBe(2);
    expect(editReq.rootAsset).toBe("gen-board-1");

    // Voicesheet prompt & timeline-aware music brief.
    const vsPrompt = voicesheet.voiceSheetPrompt({
      member: store.loadProject(PROJECT).project.cast![0]!,
      durationSeconds: 8,
      personality: "cool",
      text: voicesheet.PHONETIC_PANGRAMS.en,
    });
    expect(vsPrompt).toContain("Two-panel split-screen speaking character reference sheet");
    expect(vsPrompt).toContain("Sole audio source");
    expect(voicesheet.buildTaggedPangram("en", "bratty")).toMatch(/^\[smug, playful\] Please call Stella/);

    const musicBrief = generate.timelineMusicBrief(PROJECT);
    expect(musicBrief.brief).toContain("Wide arrival at rain-slick courtyard");
    expect(musicBrief.seconds).toBeGreaterThanOrEqual(7);
  });
});
