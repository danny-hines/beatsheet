import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sharp from "sharp";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { SCHEMA_VERSION, STAGE_IDS } from "@beatsheet/schema";

const root = mkdtempSync(join(tmpdir(), "beatsheet-blender-"));
const fakeScript = join(root, "fake-blender.mjs");
const fakeBlender = process.platform === "win32" ? join(root, "fake-blender.exe") : fakeScript;
const samplePng = join(root, "sample-frame.png");

let buildBlenderDriverScript: typeof import("../src/blender.ts").buildBlenderDriverScript;
let checkBlender: typeof import("../src/blender.ts").checkBlender;
let renderBlender: typeof import("../src/blender.ts").renderBlender;
let loadProject: typeof import("../src/store.ts").loadProject;
let cachePaths: typeof import("../src/paths.ts").cachePaths;

beforeAll(async () => {
  process.env.BEATSHEET_PROJECTS = join(root, "projects");
  process.env.BEATSHEET_HOME = join(root, "home");

  await sharp({ create: { width: 320, height: 180, channels: 4, background: { r: 72, g: 76, b: 82, alpha: 0.5 } } })
    .png()
    .toFile(samplePng);

  // Tiny executable stand-in for Blender: responds to `--version` and reads the generated driver.py
  // to write real PNG frame(s) and optional packed `.blend` without needing a 1GB Blender install.
  const script = `#!/usr/bin/env node
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

const args = process.argv.slice(2);
if (args.includes("--version")) {
  console.log("Blender 4.3.2");
  process.exit(0);
}
const pyIdx = args.lastIndexOf("--python");
const driver = pyIdx >= 0 ? readFileSync(args[pyIdx + 1], "utf8") : "";
const packMatch = /save_as_mainfile\\(filepath=(".*?")/.exec(driver);
if (packMatch) {
  const dest = JSON.parse(packMatch[1]);
  mkdirSync(dirname(dest), { recursive: true });
  writeFileSync(dest, "BLENDER-PACKED-MOCK");
}
const fpMatch = /scene\\.render\\.filepath = (".*?")/.exec(driver);
const startMatch = /scene\\.frame_start = (\\d+)/.exec(driver);
const endMatch = /scene\\.frame_end = (\\d+)/.exec(driver);
const metadata = /metadata_path = (".*?")/.exec(driver);
const s = Number(startMatch[1]), e = Number(endMatch[1]);
const proof = driver.includes("write_still=True");
if (metadata) {
  const settings = JSON.parse(JSON.parse(/overrides = json.loads\\((.*)\\)/.exec(driver)[1]));
  const data = { markers: [{name: "Start", frame: s}, {name: "Snap", frame: s}, {name: "Outside", frame: e + 1}] };
  if (settings.screen) {
    const fps = Number(/scene.render.fps = (\\d+)/.exec(driver)[1]);
    const first = proof ? Number(/scene.frame_set\\((\\d+)\\)/.exec(driver)[1]) : s;
    data.trackCorners = Array.from({ length: proof ? 1 : e - s + 1 }, (_, i) => ({
      t: (first + i - s) / fps, corners: [[0,0],[1,0],[1,1],[0,1]]
    }));
  }
  writeFileSync(JSON.parse(metadata[1]), JSON.stringify(data));
}
if (fpMatch) {
  const prefix = JSON.parse(fpMatch[1]);
  mkdirSync(dirname(prefix), { recursive: true });
  if (proof) {
    copyFileSync(${JSON.stringify(samplePng)}, prefix);
  } else {
    for (let f = s; f <= e; f++) {
      if (driver.includes("Incomplete") && f === s + 1) continue;
      const out = prefix.replace("####", String(f).padStart(4, "0")) + ".png";
      copyFileSync(${JSON.stringify(samplePng)}, out);
    }
  }
}
`;
  writeFileSync(fakeScript, script, "utf8");
  if (process.platform === "win32") {
    // Windows only starts a real program, so a few lines of C# stand in front of the script and pass everything on to Node.
    const source = join(root, "fake-blender.cs");
    const verbatim = (s: string) => `@"${s.replaceAll('"', '""')}"`;
    writeFileSync(
      source,
      `using System; using System.Diagnostics; using System.Linq;
public static class FakeBlender {
  public static int Main(string[] args) {
    var quoted = new[] { ${verbatim(fakeScript)} }.Concat(args).Select(a => "\\"" + a.Replace("\\"", "\\\\\\"") + "\\"");
    var info = new ProcessStartInfo(${verbatim(process.execPath)}, string.Join(" ", quoted)) { UseShellExecute = false };
    using (var p = Process.Start(info)) { p.WaitForExit(); return p.ExitCode; }
  }
}
`,
    );
    const ps = (s: string) => `'${s.replaceAll("'", "''")}'`;
    execFileSync(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-Command", `Add-Type -TypeDefinition ([IO.File]::ReadAllText(${ps(source)})) -Language CSharp -OutputAssembly ${ps(fakeBlender)} -OutputType ConsoleApplication -IgnoreWarnings`],
      { stdio: "pipe", timeout: 120_000 },
    );
  } else {
    chmodSync(fakeScript, 0o755);
  }

  const projDir = join(root, "projects", "blender-demo");
  mkdirSync(join(projDir, "scenes"), { recursive: true });
  writeFileSync(join(projDir, "scenes", "robot.blend"), "BLENDER-MOCK-SOURCE");
  writeFileSync(join(projDir, "scenes", "setup.py"), "# mock scene script\n");

  const doc = {
    schema: SCHEMA_VERSION,
    id: "blender-demo",
    title: "Blender Demo",
    sources: [],
    brief: { goal: "3D CGI robot sequence" },
    assets: [],
    cuts: [
      {
        id: "main",
        name: "Main",
        recipe: "film",
        spec: {},
        formats: [{ id: "wide", label: "16:9", width: 1280, height: 720, fps: 24 }],
        stages: Object.fromEntries(STAGE_IDS.map((s) => [s, { status: "todo" }])),
        spine: "shots",
        tracks: [{ id: "pic", kind: "picture", label: "Picture" }],
        shots: [
          { id: "s1", track: "pic", fidelity: "idea", start: { kind: "time", t: 0 }, duration: 2, content: { kind: "placeholder", description: "robot steps into frame" } },
          { id: "s2", track: "pic", fidelity: "idea", start: { kind: "time", t: 2 }, duration: 2, content: { kind: "placeholder", description: "product turntable reveal" } },
        ],
        notes: [],
      },
    ],
  };
  writeFileSync(join(projDir, "project.json"), JSON.stringify(doc, null, 2));

  ({ buildBlenderDriverScript, checkBlender, renderBlender } = await import("../src/blender.ts"));
  ({ loadProject } = await import("../src/store.ts"));
  ({ cachePaths } = await import("../src/paths.ts"));
});

afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

function videoInfo(path: string) {
  const json = execFileSync("ffprobe", [
    "-v", "error", "-count_frames", "-show_entries", "stream=codec_name,profile,r_frame_rate,nb_read_frames:stream_tags=alpha_mode", "-of", "json", path,
  ]);
  return JSON.parse(json.toString()).streams[0];
}

const plate = {
  label: "Phone",
  blend: "scenes/robot.blend",
  blenderPath: fakeBlender,
  camera: 'Orbit "A"',
  materials: { Trim: "#ff1772" },
  screen: { object: "Glass", width: 2, height: 4, z: 0.05 },
  frameStart: 31,
  frameEnd: 36,
  fps: 30,
  transparent: true,
  pack: true,
  events: [{ name: "Snap", frame: 34 }],
};

describe("local Blender CGI backend (render_blender)", () => {
  it("generates driver scripts for EEVEE clay, Cycles GPU proof, and render-farm pack_all", () => {
    const clayPy = buildBlenderDriverScript({
      mode: "animatic",
      engine: "EEVEE",
      clay: true,
      width: 640,
      height: 360,
      fps: 24,
      samples: 16,
      frameStart: 1,
      frameEnd: 48,
      proofFrame: 24,
      device: "GPU",
      outputPrefix: "/tmp/frame_####",
    });
    expect(clayPy).toContain("BLENDER_EEVEE_NEXT");
    expect(clayPy).toContain("BeatsheetClay");
    expect(clayPy).toContain("render(animation=True)");

    const proofPy = buildBlenderDriverScript({
      mode: "proof",
      engine: "CYCLES",
      clay: false,
      width: 1920,
      height: 1080,
      fps: 24,
      samples: 64,
      frameStart: 1,
      frameEnd: 120,
      proofFrame: 60,
      device: "GPU",
      outputPrefix: "/tmp/proof.png",
      packedBlendPath: "/tmp/packed.blend",
      metadataPath: "/tmp/metadata.json",
      camera: plate.camera,
      materials: plate.materials,
      screen: plate.screen,
      transparent: true,
    });
    expect(proofPy).toContain("scene.cycles.samples = 64");
    expect(proofPy).toContain("bpy.ops.file.pack_all()");
    expect(proofPy).toContain("scene.frame_set(60)");
    expect(proofPy).toContain("render(write_still=True)");
    expect(proofPy).toContain("scene.render.film_transparent = True");
    expect(proofPy).toContain("scene.camera.evaluated_get(deps)");
    expect(proofPy).toContain("obj.evaluated_get(deps).matrix_world");
    expect(proofPy).toContain("world_to_camera_view(scene, camera, matrix @ p)");
    expect(proofPy).toContain("scene.camera = cam");
    expect(proofPy).toContain("BSDF_PRINCIPLED");
    expect(proofPy).toContain("range(60, 61)");
  });

  it("detects local Blender executable and parses its version", async () => {
    const st = await checkBlender(fakeBlender);
    expect(st.ok).toBe(true);
    expect(st.version).toBe("4.3.2");

    const missing = await checkBlender(join(root, "does-not-exist-blender"));
    expect(missing.ok).toBe(false);
  });

  it("renders a 1-frame Cycles proof with measured ETA and packs a render-farm .blend", async () => {
    const r = await renderBlender("blender-demo", {
      blend: "scenes/robot.blend",
      mode: "proof",
      engine: "CYCLES",
      frameStart: 1,
      frameEnd: 48,
      frame: 24,
      pack: true,
      blenderPath: fakeBlender,
    });
    expect(r.mode).toBe("proof");
    expect(r.totalFrames).toBe(48);
    expect(r.renderSeconds).toBeGreaterThan(0);
    expect(r.estimatedTotalSeconds).toBeGreaterThan(0);
    expect(r.proofImage?.byteLength).toBeGreaterThan(100);
    expect(r.assetId).toBeTruthy();
    expect(r.packedBlendFile && existsSync(r.packedBlendFile)).toBe(true);
    expect(readFileSync(r.packedBlendFile!, "utf8")).toBe("BLENDER-PACKED-MOCK");
  });

  it("renders an animatic clay MP4, extracts frame 1, and attaches it to a shot as a Realism Route blockout", async () => {
    const r = await renderBlender("blender-demo", {
      blend: "scenes/robot.blend",
      script: "scenes/setup.py",
      mode: "animatic",
      clay: true,
      frameStart: 1,
      frameEnd: 6,
      shot: "s1",
      attachAs: "blockout",
      extractFirstFrame: true,
      blenderPath: fakeBlender,
    });
    expect(r.assetId).toBeTruthy();
    expect(r.firstFrameAssetId).toBeTruthy();
    expect(r.file && existsSync(r.file)).toBe(true);
    expect(r.attached).toEqual({ shot: "s1", as: "blockout" });

    const { project, dir } = loadProject("blender-demo");
    for (const path of [r.file!, cachePaths(dir, r.assetId!).proxy]) {
      expect(videoInfo(path)).toMatchObject({ codec_name: "h264", r_frame_rate: "24/1", nb_read_frames: "6" });
    }
    const s1 = project.shots.find((s) => s.id === "s1");
    expect(s1?.content.kind).toBe("generated");
    if (s1?.content.kind === "generated") {
      expect(s1.content.camera).toMatchObject({ asset: r.assetId, from: 0 });
      expect(s1.content.start).toBe(r.firstFrameAssetId);
    }
  });

  it("renders a final MP4 and attaches directly onto a shot as a final take", async () => {
    const r = await renderBlender("blender-demo", {
      blend: "scenes/robot.blend",
      mode: "final",
      frameStart: 1,
      frameEnd: 6,
      shot: "s2",
      attachAs: "take",
      blenderPath: fakeBlender,
    });
    expect(r.assetId).toBeTruthy();
    expect(r.attached).toEqual({ shot: "s2", as: "take" });
    const { project } = loadProject("blender-demo");
    const s2 = project.shots.find((s) => s.id === "s2");
    expect(s2?.fidelity).toBe("final");
    expect(s2?.content.kind === "generated" && s2.content.take).toBe(r.assetId);
  });

  it("keeps every projected frame and marker in sync with ProRes 4444, its WebM proxy and extracted still", async () => {
    const r = await renderBlender("blender-demo", { ...plate, mode: "final", extractFirstFrame: true });
    expect(videoInfo(r.file!)).toMatchObject({ codec_name: "prores", profile: "4444", r_frame_rate: "30/1", nb_read_frames: "6" });
    expect(r.trackCorners?.map((k) => k.t)).toEqual([0, 1, 2, 3, 4, 5].map((f) => f / 30));
    expect(r.events).toEqual([{ name: "Start", t: 0 }, { name: "Snap", t: 0.1 }]);
    const { project, dir } = loadProject("blender-demo");
    const asset = project.assets.find((a) => a.id === r.assetId)!;
    expect(asset.blender).toMatchObject({
      transparent: true, frames: 6, frameStart: 31, fps: 30, surface: plate.screen,
      camera: plate.camera, materials: plate.materials, events: r.events, trackCorners: r.trackCorners,
    });
    expect(join(dir, asset.blender!.blend!)).toBe(r.packedBlendFile);
    const proxy = cachePaths(dir, asset.id, true).proxy;
    expect(videoInfo(proxy)).toMatchObject({ codec_name: "vp9", tags: { alpha_mode: "1" }, r_frame_rate: "30/1", nb_read_frames: "6" });
    const pixels = execFileSync("ffmpeg", ["-v", "error", "-c:v", "libvpx-vp9", "-i", proxy, "-frames:v", "1", "-vf", "alphaextract", "-f", "rawvideo", "-"]);
    expect(Math.abs(pixels[0]! - 128)).toBeLessThan(5);
    const still = project.assets.find((a) => a.id === r.firstFrameAssetId)!;
    expect(still.blender).toMatchObject({ frames: 1, frameStart: 31, trackCorners: [r.trackCorners![0]], events: [{ name: "Start", t: 0 }] });
  });

  it("rebases proof metadata to the still, and preserves earlier renders and packs under a reused label", async () => {
    const options = { ...plate, mode: "proof" as const, frame: 34 };
    const first = await renderBlender("blender-demo", options);
    const r = await renderBlender("blender-demo", options);
    expect(first.file).not.toBe(r.file);
    expect(first.packedBlendFile).not.toBe(r.packedBlendFile);
    expect(existsSync(first.file!)).toBe(true);
    expect(existsSync(first.packedBlendFile!)).toBe(true);
    expect(r.trackCorners?.map((k) => k.t)).toEqual([0.1]);
    const { project, dir } = loadProject("blender-demo");
    const asset = project.assets.find((a) => a.id === r.assetId)!;
    expect(asset.blender).toMatchObject({ frames: 1, frameStart: 34, events: [{ name: "Snap", t: 0 }], trackCorners: [{ t: 0 }] });
    expect((await sharp(cachePaths(dir, asset.id, true).image).metadata()).hasAlpha).toBe(true);
  });

  it("keeps frame zero as a one-frame video with a poster and strip", async () => {
    const r = await renderBlender("blender-demo", { ...plate, mode: "final", frameStart: 0, frameEnd: 0, events: [] });
    const { project, dir } = loadProject("blender-demo");
    const asset = project.assets.find((a) => a.id === r.assetId)!;
    expect(asset).toMatchObject({ kind: "video", duration: 1 / 30, blender: { frames: 1, frameStart: 0 } });
    const cache = cachePaths(dir, asset.id, true);
    expect(videoInfo(cache.proxy).nb_read_frames).toBe("1");
    expect(existsSync(cache.poster)).toBe(true);
    expect(existsSync(cache.strip)).toBe(true);
  });

  it("rejects bad overrides, incomplete sequences and locked attachments before registering any asset", async () => {
    const { project } = loadProject("blender-demo");
    await expect(renderBlender("blender-demo", { ...plate, materials: { Trim: "red" } })).rejects.toThrow("#RRGGBB");
    await expect(renderBlender("blender-demo", { ...plate, events: [{ name: "Late", frame: 100 }] })).rejects.toThrow("outside the render range");
    await expect(renderBlender("blender-demo", { ...plate, camera: "Incomplete" })).rejects.toThrow("missing frame 32");
    const { updateProject } = await import("../src/store.ts");
    updateProject("blender-demo", (draft) => { draft.tracks[0]!.locked = true; });
    try {
      await expect(renderBlender("blender-demo", { ...plate, shot: "s1" })).rejects.toThrow("locked");
    } finally {
      updateProject("blender-demo", (draft) => { delete draft.tracks[0]!.locked; });
    }
    expect(loadProject("blender-demo").project.assets).toEqual(project.assets);
  });
});
