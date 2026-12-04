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

beforeAll(async () => {
  process.env.BEATSHEET_PROJECTS = join(root, "projects");
  process.env.BEATSHEET_HOME = join(root, "home");

  await sharp({ create: { width: 320, height: 180, channels: 3, background: { r: 72, g: 76, b: 82 } } })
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
if (fpMatch) {
  const prefix = JSON.parse(fpMatch[1]);
  mkdirSync(dirname(prefix), { recursive: true });
  if (driver.includes("write_still=True")) {
    copyFileSync(${JSON.stringify(samplePng)}, prefix);
  } else {
    const s = Number(startMatch?.[1] ?? 1);
    const e = Number(endMatch?.[1] ?? 4);
    for (let f = s; f <= e; f++) {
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
});

afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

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
    });
    expect(proofPy).toContain("scene.cycles.samples = 64");
    expect(proofPy).toContain("bpy.ops.file.pack_all()");
    expect(proofPy).toContain("scene.frame_set(60)");
    expect(proofPy).toContain("render(write_still=True)");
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

    const { project } = loadProject("blender-demo");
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
});
