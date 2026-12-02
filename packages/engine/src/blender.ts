/**
 * Local Blender CGI backend (`render_blender`): detects local Blender (like ComfyUI / Whisper) and drives headless
 * renders in three disciplined passes:
 *   1. `animatic` — fast low-res EEVEE or Workbench matte-clay pass encoded to MP4, optionally attached directly to a
 *      shot as a Realism Route camera blockout (`shot.content.camera`) with frame 1 extracted for board/still restyling.
 *   2. `proof` — renders 1 frame at target Cycles/EEVEE settings and measures exact render time + estimated sequence
 *      ETA (`frameRenderSec * totalFrames`), flagging when a render farm (`pack: true`) beats local rendering.
 *   3. `final` — renders full-resolution Cycles (GPU Metal/CUDA/OptiX with CPU fallback) or EEVEE sequence to H.264
 *      MP4 imported via `addAsset`, or packs all textures/HDRIs into a self-contained `.blend` for a render farm.
 */
import { execFile } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, isAbsolute, join, resolve } from "node:path";
import { promisify } from "node:util";
import { addAsset } from "./ingest.ts";
import { expandHome, sourceRoot, WORKSPACE } from "./paths.ts";
import { IS_WINDOWS, replaceFile } from "./platform.ts";
import { readSettings, updateSettings } from "./settings.ts";
import { loadProject, updateProject } from "./store.ts";

const exec = promisify(execFile);
const safeSlug = (s: string) => s.replace(/[^a-z0-9_-]+/gi, "-") || "blender";

export type BlenderStatus = {
  ok: boolean;
  path?: string;
  version?: string;
  detail: string;
  suggested: string;
  savedPath?: string;
};

export type BlenderRenderMode = "animatic" | "proof" | "final";
export type BlenderEngine = "EEVEE" | "CYCLES" | "WORKBENCH";

export type BlenderRenderOpts = {
  cut?: string;
  format?: string;
  /** Path to a `.blend` file (project-relative or inside workspace/sources). Optional if `script` builds the scene. */
  blend?: string;
  /** Optional Python script (`.py`, project-relative or inside workspace/sources) executed before rendering. */
  script?: string;
  /** Render pass mode: "animatic" (fast low-res MP4), "proof" (1-frame measured ETA check), or "final" (full-res MP4). */
  mode?: BlenderRenderMode;
  /** Engine override (default EEVEE for animatic, WORKBENCH when clay=true, CYCLES for proof/final). */
  engine?: BlenderEngine;
  /** Apply neutral 18% matte-grey clay shading for Realism Route camera blockouts. */
  clay?: boolean;
  /** Samples per pixel (default 16 for animatic, 64 for Cycles proof/final, 32 for EEVEE). */
  samples?: number;
  /** First frame to render (default 1). */
  frameStart?: number;
  /** Last frame to render (default frameStart + Math.round(duration * fps) - 1, or 72 if unknown). */
  frameEnd?: number;
  /** Single frame to render in `proof` mode (default midpoint of frameStart..frameEnd). */
  frame?: number;
  /** Resolution multiplier (default 0.5 for animatic, 1.0 for proof/final). */
  scale?: number;
  width?: number;
  height?: number;
  fps?: number;
  /** Cycles compute preference ("GPU" auto-enables Metal/CUDA/OptiX with CPU fallback; "CPU" forces CPU). */
  device?: "GPU" | "CPU";
  /** Pack all external textures/HDRIs into a self-contained `.blend` under `made/blender/` for a render farm. */
  pack?: boolean;
  /** Shot id to attach the rendered clip/still onto. */
  shot?: string;
  /** How to attach to `shot`: "blockout" wires `content.camera = { asset, from: 0, to }` (Realism Route), "take" sets `content.take` or clip asset. */
  attachAs?: "blockout" | "take";
  /** Extract frame 1 as a standalone PNG asset ready to feed image/video restyling (`refs: [keyframe]`). */
  extractFirstFrame?: boolean;
  label?: string;
  blenderPath?: string;
};

export type BlenderRenderResult = {
  mode: BlenderRenderMode;
  engine: BlenderEngine;
  blenderVersion?: string;
  width: number;
  height: number;
  fps: number;
  frameStart: number;
  frameEnd: number;
  totalFrames: number;
  /** Actual measured wall-clock seconds spent rendering in Blender. */
  renderSeconds: number;
  /** Estimated seconds for the full sequence (most useful in `proof` mode). */
  estimatedTotalSeconds: number;
  /** True when the measured ETA exceeds 10 minutes — recommend `pack: true` for a render farm or lower samples. */
  recommendFarm: boolean;
  /** Registered asset id for the rendered proof still or animatic/final MP4 (undefined when pack-only). */
  assetId?: string;
  file?: string;
  /** Proof still JPEG/PNG buffer (populated in `proof` mode for direct visual inspection). */
  proofImage?: Buffer;
  /** Optional frame-1 PNG asset id extracted for Realism Route still→video restyling. */
  firstFrameAssetId?: string;
  /** Self-contained packed `.blend` path when `pack: true`. */
  packedBlendFile?: string;
  /** How the result was attached to `shot`, if requested. */
  attached?: { shot: string; as: "blockout" | "take" };
};

export const BLENDER_SUGGESTED = IS_WINDOWS
  ? "C:\\Program Files\\Blender Foundation\\Blender 4.3\\blender.exe"
  : "/Applications/Blender.app/Contents/MacOS/Blender";

function standardBlenderCandidates(): string[] {
  if (IS_WINDOWS) {
    const roots = [process.env.ProgramFiles ?? "C:\\Program Files", "C:\\Program Files (x86)"];
    const out: string[] = [];
    for (const r of roots) {
      const base = join(r, "Blender Foundation");
      if (!existsSync(base)) continue;
      try {
        const dirs = readdirSync(base)
          .filter((d) => /^blender/i.test(d))
          .sort()
          .reverse();
        for (const d of dirs) out.push(join(base, d, "blender.exe"));
      } catch {
        // ignore unreadable dir
      }
    }
    return out;
  }
  return [
    "/Applications/Blender.app/Contents/MacOS/Blender",
    join(homedir(), "Applications", "Blender.app", "Contents", "MacOS", "Blender"),
    "/opt/homebrew/bin/blender",
    "/usr/local/bin/blender",
    "/usr/bin/blender",
  ];
}

/** Resolves the Blender executable path from explicit override, env, saved Settings, standard install paths, or PATH. */
export async function findBlender(customPath?: string): Promise<string | undefined> {
  const configured = customPath?.trim() || process.env.BEATSHEET_BLENDER?.trim() || readSettings().blender?.path?.trim();
  if (configured) {
    const expanded = expandHome(configured);
    if (existsSync(expanded)) return expanded;
    // Allow macOS `.app` bundle path directly.
    if (expanded.endsWith(".app")) {
      const inner = join(expanded, "Contents", "MacOS", "Blender");
      if (existsSync(inner)) return inner;
    }
    if (customPath?.trim()) return undefined;
  }
  for (const cand of standardBlenderCandidates()) {
    if (existsSync(cand)) return cand;
  }
  try {
    const cmd = IS_WINDOWS ? "where" : "which";
    const { stdout } = await exec(cmd, ["blender"], { timeout: 3000 });
    const first = stdout.trim().split(/\r?\n/)[0]?.trim();
    if (first && existsSync(first)) return first;
  } catch {
    // not on PATH
  }
  return undefined;
}

/** Probes local Blender and returns its status and version string. */
export async function checkBlender(customPath?: string): Promise<BlenderStatus> {
  const savedPath = readSettings().blender?.path;
  const bin = await findBlender(customPath);
  if (!bin) {
    return {
      ok: false,
      savedPath,
      suggested: BLENDER_SUGGESTED,
      detail: "Blender wasn't found. Install Blender from blender.org or point beatsheet to the Blender executable in Settings → Making.",
    };
  }
  try {
    const { stdout } = await exec(bin, ["--version"], { timeout: 8000 });
    const firstLine = stdout.trim().split(/\r?\n/)[0]?.trim() ?? "";
    const match = /Blender\s+([\d.]+[a-z0-9.-]*)/i.exec(firstLine);
    const version = match?.[1] ?? (firstLine || "installed");
    return {
      ok: true,
      path: bin,
      version,
      savedPath,
      suggested: BLENDER_SUGGESTED,
      detail: `Blender ${version} ready (${bin})`,
    };
  } catch (err) {
    return {
      ok: false,
      path: bin,
      savedPath,
      suggested: BLENDER_SUGGESTED,
      detail: `Found "${bin}" but running --version failed: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
}

/** Saves (or clears) a custom Blender path in Settings and checks it immediately. */
export async function configureBlender(path: string | null | undefined): Promise<BlenderStatus> {
  const clean = path?.trim() || undefined;
  const status = await checkBlender(clean);
  updateSettings((s) => {
    if (!clean && !status.ok) {
      delete s.blender;
    } else {
      s.blender = {
        ...(clean ? { path: clean } : {}),
        ...(status.version ? { version: status.version } : {}),
        ok: status.ok,
        detail: status.detail,
        checkedAt: new Date().toISOString(),
      };
    }
  });
  return { ...status, savedPath: clean };
}

export type BlenderDriverConfig = {
  mode: BlenderRenderMode;
  engine: BlenderEngine;
  clay: boolean;
  width: number;
  height: number;
  fps: number;
  samples: number;
  frameStart: number;
  frameEnd: number;
  proofFrame: number;
  device: "GPU" | "CPU";
  outputPrefix: string;
  packedBlendPath?: string;
};

/**
 * Generates the self-contained Python driver passed via `--python` to Blender headless.
 * Handles Blender 3.x (`BLENDER_EEVEE`) and 4.2+/5.x (`BLENDER_EEVEE_NEXT`) engine enums cleanly,
 * auto-enables Metal/CUDA/OptiX GPU compute for Cycles with safe CPU fallback, optional neutral 18% clay
 * override, optional `pack_all()`, and single-frame proof vs full animation rendering.
 */
export function buildBlenderDriverScript(cfg: BlenderDriverConfig): string {
  const esc = (s: string) => JSON.stringify(s);
  return [
    "import bpy, os, sys",
    "scene = bpy.context.scene",
    `scene.render.resolution_x = ${Math.max(64, Math.round(cfg.width))}`,
    `scene.render.resolution_y = ${Math.max(64, Math.round(cfg.height))}`,
    "scene.render.resolution_percentage = 100",
    `scene.render.fps = ${Math.max(1, Math.round(cfg.fps))}`,
    "scene.render.image_settings.file_format = 'PNG'",
    "scene.render.image_settings.color_mode = 'RGBA'",
    `scene.frame_start = ${cfg.frameStart}`,
    `scene.frame_end = ${cfg.frameEnd}`,
    // Engine setup with Blender 3.x / 4.2+ / 5.x compatibility.
    `want_engine = ${esc(cfg.engine)}`,
    "def set_engine(eng):",
    "  if eng == 'EEVEE':",
    "    for name in ('BLENDER_EEVEE_NEXT', 'BLENDER_EEVEE'):",
    "      try:",
    "        scene.render.engine = name",
    "        return name",
    "      except Exception:",
    "        pass",
    "  elif eng == 'WORKBENCH':",
    "    scene.render.engine = 'BLENDER_WORKBENCH'",
    "    return 'BLENDER_WORKBENCH'",
    "  else:",
    "    scene.render.engine = 'CYCLES'",
    "    return 'CYCLES'",
    "active_engine = set_engine(want_engine)",
    // Samples & GPU configuration.
    `if active_engine == 'CYCLES':`,
    `  scene.cycles.samples = ${Math.max(1, Math.round(cfg.samples))}`,
    "  scene.cycles.use_denoising = True",
    cfg.device === "GPU"
      ? [
          "  try:",
          "    prefs = bpy.context.preferences.addons['cycles'].preferences",
          "    for backend in ('METAL', 'OPTIX', 'CUDA', 'HIP', 'ONEAPI'):",
          "      try:",
          "        prefs.compute_device_type = backend",
          "        prefs.get_devices()",
          "        gpus = [d for d in prefs.devices if d.type != 'CPU']",
          "        if gpus:",
          "          for d in prefs.devices: d.use = (d.type != 'CPU')",
          "          scene.cycles.device = 'GPU'",
          "          break",
          "      except Exception:",
          "        pass",
          "  except Exception:",
          "    scene.cycles.device = 'CPU'",
        ].join("\n")
      : "  scene.cycles.device = 'CPU'",
    `elif active_engine in ('BLENDER_EEVEE_NEXT', 'BLENDER_EEVEE'):`,
    `  if hasattr(scene, 'eevee') and hasattr(scene.eevee, 'taa_render_samples'):`,
    `    scene.eevee.taa_render_samples = ${Math.max(1, Math.round(cfg.samples))}`,
    // Optional matte 18% clay override for Realism Route blockouts.
    ...(cfg.clay
      ? [
          "if active_engine == 'BLENDER_WORKBENCH':",
          "  scene.display.shading.light = 'STUDIO'",
          "  scene.display.shading.color_type = 'SINGLE'",
          "  scene.display.shading.single_color = (0.45, 0.45, 0.45)",
          "else:",
          "  clay = bpy.data.materials.new('BeatsheetClay')",
          "  clay.use_nodes = True",
          "  bsdf = clay.node_tree.nodes.get('Principled BSDF')",
          "  if bsdf:",
          "    bsdf.inputs['Base Color'].default_value = (0.18, 0.18, 0.18, 1.0)",
          "    bsdf.inputs['Roughness'].default_value = 0.78",
          "  for vl in scene.view_layers:",
          "    vl.material_override = clay",
        ]
      : []),
    // Ensure a camera exists when a script forgot to mark scene.camera.
    "if scene.camera is None:",
    "  cams = [o for o in scene.objects if o.type == 'CAMERA']",
    "  if cams: scene.camera = cams[0]",
    // Optional self-contained render-farm pack.
    ...(cfg.packedBlendPath
      ? [
          "try: bpy.ops.file.pack_all()",
          "except Exception: pass",
          `bpy.ops.wm.save_as_mainfile(filepath=${esc(cfg.packedBlendPath)}, copy=True)`,
        ]
      : []),
    // Execute render (single proof frame vs full animation sequence).
    ...(cfg.mode === "proof"
      ? [
          `scene.frame_set(${cfg.proofFrame})`,
          `scene.render.filepath = ${esc(cfg.outputPrefix)}`,
          "bpy.ops.render.render(write_still=True)",
        ]
      : [
          `scene.render.filepath = ${esc(cfg.outputPrefix)}`,
          "bpy.ops.render.render(animation=True)",
        ]),
  ].join("\n");
}

function resolveAllowedPath(project: ReturnType<typeof loadProject>["project"], projDir: string, input: string, kind: string): string {
  const expanded = expandHome(input);
  const full = isAbsolute(expanded) ? resolve(expanded) : resolve(projDir, expanded);
  const allowedRoots = [projDir, WORKSPACE, ...project.sources.map((s) => sourceRoot(project, projDir, s.id))].map((r) => resolve(r));
  const inside = allowedRoots.some((r) => full === r || full.startsWith(`${r}/`) || full.startsWith(`${r}\\`));
  if (!inside) throw new Error(`${kind} path "${input}" is outside the project, sources, and workspace`);
  if (!existsSync(full)) throw new Error(`${kind} file not found: "${input}"`);
  return full;
}

/**
 * Renders a local `.blend` scene or Blender `.py` script in `animatic`, `proof` (1-frame measured ETA), or `final`
 * mode, optionally packing a self-contained `.blend` for a render farm and wiring clay/animatic passes onto a shot
 * for beatsheet's Realism Route.
 */
export async function renderBlender(projectId: string, opts: BlenderRenderOpts): Promise<BlenderRenderResult> {
  if (!opts.blend && !opts.script) throw new Error("Provide a `.blend` file (`blend`) and/or a Blender Python scene script (`script`)");
  const status = await checkBlender(opts.blenderPath);
  if (!status.ok || !status.path) throw new Error(status.detail);

  const { project, dir: projDir } = loadProject(projectId, opts.cut);
  const fmt = project.formats.find((f) => f.id === opts.format) ?? project.formats[0]!;
  const mode: BlenderRenderMode = opts.mode ?? "animatic";
  const clay = Boolean(opts.clay);
  const engine: BlenderEngine = opts.engine ?? (mode === "animatic" ? (clay ? "WORKBENCH" : "EEVEE") : "CYCLES");
  const scale = opts.scale ?? (mode === "animatic" ? 0.5 : 1);
  const width = Math.max(64, Math.round((opts.width ?? fmt.width) * scale / 2) * 2);
  const height = Math.max(64, Math.round((opts.height ?? fmt.height) * scale / 2) * 2);
  const fps = Math.max(1, Math.round(opts.fps ?? fmt.fps));
  const samples = opts.samples ?? (mode === "animatic" ? 16 : engine === "CYCLES" ? 64 : 32);
  const device = opts.device ?? "GPU";

  const targetShot = opts.shot ? project.shots.find((s) => s.id === opts.shot) : undefined;
  if (opts.shot && !targetShot) throw new Error(`Shot "${opts.shot}" not found`);

  const frameStart = Math.max(0, Math.round(opts.frameStart ?? 1));
  const defaultFrames = Math.max(1, Math.round((targetShot?.duration ?? 3) * fps));
  const frameEnd = Math.max(frameStart, Math.round(opts.frameEnd ?? frameStart + defaultFrames - 1));
  const totalFrames = frameEnd - frameStart + 1;
  const proofFrame = Math.min(frameEnd, Math.max(frameStart, Math.round(opts.frame ?? Math.round((frameStart + frameEnd) / 2))));

  const blendFile = opts.blend ? resolveAllowedPath(project, projDir, opts.blend, "Blend") : undefined;
  const scriptFile = opts.script ? resolveAllowedPath(project, projDir, opts.script, "Script") : undefined;

  const baseName = safeSlug(opts.label ?? opts.shot ?? (blendFile ? basename(blendFile, ".blend") : basename(scriptFile!, ".py")));
  const outDir = join(projDir, "made", "blender");
  mkdirSync(outDir, { recursive: true });
  const packedBlendPath = opts.pack ? join(outDir, `${baseName}-packed.blend`) : undefined;

  const work = join(tmpdir(), `beatsheet-blender-${process.pid}-${Date.now().toString(36)}`);
  const framesDir = join(work, "frames");
  mkdirSync(framesDir, { recursive: true });

  try {
    const outputPrefix = mode === "proof" ? join(framesDir, "proof.png") : join(framesDir, "frame_####");
    const driverFile = join(work, "driver.py");
    writeFileSync(
      driverFile,
      buildBlenderDriverScript({
        mode,
        engine,
        clay,
        width,
        height,
        fps,
        samples,
        frameStart,
        frameEnd,
        proofFrame,
        device,
        outputPrefix,
        packedBlendPath,
      }),
    );

    const args: string[] = ["--background"];
    if (blendFile) args.push(blendFile);
    else args.push("--factory-startup");
    if (scriptFile) args.push("--python", scriptFile);
    args.push("--python", driverFile);

    const startedAt = Date.now();
    await exec(status.path, args, { maxBuffer: 1 << 25, timeout: mode === "final" ? 60 * 60 * 1000 : 10 * 60 * 1000 });
    const renderSeconds = Math.max(0.01, Math.round(((Date.now() - startedAt) / 1000) * 100) / 100);
    const estimatedTotalSeconds = mode === "proof" ? Math.round(renderSeconds * totalFrames * 10) / 10 : renderSeconds;
    const recommendFarm = estimatedTotalSeconds > 600;

    let assetId: string | undefined;
    let savedFile: string | undefined;
    let proofImage: Buffer | undefined;
    let firstFrameAssetId: string | undefined;

    if (mode === "proof") {
      // Blender writes `proof.png` (or `proof.png.png` on older versions); locate the first PNG in framesDir.
      const found = existsSync(outputPrefix)
        ? outputPrefix
        : readdirSync(framesDir)
            .filter((f) => /\.png$/i.test(f))
            .map((f) => join(framesDir, f))[0];
      if (!found) throw new Error("Blender completed without writing a proof PNG frame");
      savedFile = join(outDir, `${baseName}-proof-f${proofFrame}.png`);
      const tmpDest = `${savedFile}.${process.pid}.tmp`;
      copyFileSync(found, tmpDest);
      replaceFile(tmpDest, savedFile);
      proofImage = readFileSync(savedFile);
      const added = await addAsset(projectId, savedFile, {
        label: opts.label ?? `${baseName} · Blender proof (f${proofFrame})`,
        tags: ["blender", "proof", engine.toLowerCase(), ...(clay ? ["clay"] : [])],
        provenance: {
          source: "generated",
          provider: "blender",
          model: engine.toLowerCase(),
          op: "blender-proof",
          params: { frame: proofFrame, samples, renderSeconds, estimatedTotalSeconds },
          createdAt: new Date().toISOString(),
        },
      });
      assetId = added.id;
    } else {
      const pngs = readdirSync(framesDir)
        .filter((f) => /\.png$/i.test(f))
        .sort();
      if (!pngs.length) throw new Error("Blender completed without writing any PNG frames");

      // Assemble rendered PNG frames into a clean H.264 MP4 via ffmpeg.
      const listFile = join(work, "frames.txt");
      const frameDur = (1 / fps).toFixed(6);
      writeFileSync(
        listFile,
        pngs.map((f) => `file '${join(framesDir, f).replace(/'/g, "'\\''")}'\nduration ${frameDur}`).join("\n")
          + `\nfile '${join(framesDir, pngs[pngs.length - 1]!).replace(/'/g, "'\\''")}'\n`,
      );
      const mp4Tmp = join(work, `${baseName}.mp4`);
      await exec(
        "ffmpeg",
        [
          "-v", "error", "-y",
          "-f", "concat", "-safe", "0", "-i", listFile,
          "-c:v", "libx264", "-pix_fmt", "yuv420p", "-crf", mode === "final" ? "16" : "22",
          "-r", String(fps), "-movflags", "+faststart",
          mp4Tmp,
        ],
        { maxBuffer: 1 << 24 },
      );
      savedFile = join(outDir, `${baseName}-${mode}${clay ? "-clay" : ""}.mp4`);
      const tmpDest = `${savedFile}.${process.pid}.tmp`;
      copyFileSync(mp4Tmp, tmpDest);
      replaceFile(tmpDest, savedFile);

      const added = await addAsset(projectId, savedFile, {
        label: opts.label ?? `${baseName} · Blender ${mode}${clay ? " clay" : ""}`,
        tags: ["blender", mode, engine.toLowerCase(), ...(clay ? ["clay", "blockout"] : [])],
        provenance: {
          source: "generated",
          provider: "blender",
          model: engine.toLowerCase(),
          op: `blender-${mode}`,
          params: { frameStart, frameEnd, samples, clay, renderSeconds },
          createdAt: new Date().toISOString(),
        },
      });
      assetId = added.id;

      // Optional frame-1 still for the Realism Route (Blender clay -> image restyle -> AI video).
      if (opts.extractFirstFrame) {
        const firstPng = join(framesDir, pngs[0]!);
        const firstDest = join(outDir, `${baseName}-frame1.png`);
        const tmpFirst = `${firstDest}.${process.pid}.tmp`;
        copyFileSync(firstPng, tmpFirst);
        replaceFile(tmpFirst, firstDest);
        const firstAdded = await addAsset(projectId, firstDest, {
          label: `${baseName} · Blender frame 1`,
          tags: ["blender", "keyframe", ...(clay ? ["clay"] : [])],
          provenance: { source: "generated", provider: "blender", op: "blender-frame1", createdAt: new Date().toISOString() },
        });
        firstFrameAssetId = firstAdded.id;
      }
    }

    // Optional timeline attachment.
    let attached: { shot: string; as: "blockout" | "take" } | undefined;
    if (targetShot && assetId && mode !== "proof") {
      const as = opts.attachAs ?? (clay ? "blockout" : "take");
      const clipDuration = Math.round((totalFrames / fps) * 1000) / 1000;
      updateProject(
        projectId,
        (draft) => {
          const s = draft.shots.find((x) => x.id === targetShot.id);
          if (!s) return;
          if (as === "blockout") {
            if (s.content.kind === "placeholder") {
              s.content = {
                kind: "generated",
                prompt: s.content.description,
                camera: { asset: assetId, from: 0, to: clipDuration },
                ...(firstFrameAssetId ? { start: firstFrameAssetId } : {}),
              };
            } else if (s.content.kind === "generated") {
              s.content.camera = { asset: assetId, from: 0, to: clipDuration };
              if (firstFrameAssetId && !s.content.start) s.content.start = firstFrameAssetId;
            }
          } else {
            if (s.content.kind === "placeholder") {
              s.content = { kind: "generated", prompt: s.content.description, take: assetId, takes: [assetId] };
              s.fidelity = mode === "final" ? "final" : "rough";
            } else if (s.content.kind === "generated") {
              s.content.take = assetId;
              s.content.takes = [...new Set([...(s.content.takes ?? []), assetId])];
              s.fidelity = mode === "final" ? "final" : "rough";
            } else if (s.content.kind === "clip") {
              s.content.asset = assetId;
              delete s.content.version;
            }
          }
        },
        opts.cut,
      );
      attached = { shot: targetShot.id, as };
    }

    return {
      mode,
      engine,
      blenderVersion: status.version,
      width,
      height,
      fps,
      frameStart,
      frameEnd,
      totalFrames,
      renderSeconds,
      estimatedTotalSeconds,
      recommendFarm,
      assetId,
      file: savedFile,
      proofImage,
      firstFrameAssetId,
      packedBlendFile: packedBlendPath && existsSync(packedBlendPath) ? packedBlendPath : undefined,
      attached,
    };
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}
