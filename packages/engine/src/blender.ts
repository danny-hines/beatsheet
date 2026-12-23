/**
 * Local Blender CGI backend (`render_blender`): detects local Blender (like ComfyUI / Whisper) and drives headless
 * renders in three disciplined passes:
 *   1. `animatic` — fast low-res EEVEE or Workbench matte-clay pass encoded to MP4, optionally attached directly to a
 *      shot as a Realism Route camera blockout (`shot.content.camera`) with frame 1 extracted for board/still restyling.
 *   2. `proof` — renders 1 frame at target Cycles/EEVEE settings and measures exact render time + estimated sequence
 *      ETA (`frameRenderSec * totalFrames`), flagging when a render farm (`pack: true`) beats local rendering.
 *   3. `final` — renders a Cycles or EEVEE sequence to MP4 or transparent ProRes. Reusable scenes can also carry
 *      a packed `.blend`, frame-accurate surface projections and named events, without baking in episode footage.
 */
import { execFile } from "node:child_process";
import { constants, copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, isAbsolute, join, resolve, sep } from "node:path";
import { isDeepStrictEqual, promisify } from "node:util";
import { BlenderRenderData, frozen, resolveTimeline, ScreenKey, type Asset, type Project, type SceneEvent, type TrackedQuadKey } from "@beatsheet/schema";
import { z } from "zod";
import { addAsset } from "./ingest.ts";
import { expandHome, sourceRoot, WORKSPACE } from "./paths.ts";
import { IS_WINDOWS } from "./platform.ts";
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

export const BlenderScreen = BlenderRenderData.shape.surface.unwrap();
export const BlenderMaterials = BlenderRenderData.shape.materials.unwrap();
export const BlenderMarker = z.object({ name: z.string().trim().min(1), frame: z.number().int() });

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
  /** Flat display in the object's local XY plane, centered on (0, 0, z), facing local +Z. */
  screen?: z.infer<typeof BlenderScreen>;
  /** Override the active camera, including camera switches on timeline markers. */
  camera?: string;
  /** Named Principled BSDF materials to recolor from sRGB hex values. */
  materials?: Record<string, string>;
  /** Render transparent film to RGBA PNG or ProRes 4444. */
  transparent?: boolean;
  /** Named absolute Blender frames. Explicit names override the corresponding timeline markers. */
  events?: { name: string; frame: number }[];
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
  /** Normalized screen coordinates (TL, TR, BR, BL) and marker times in seconds from frameStart. */
  trackCorners?: TrackedQuadKey[];
  events?: SceneEvent[];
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
    // Allow macOS `.app` bundle path directly.
    if (expanded.endsWith(".app")) {
      const inner = join(expanded, "Contents", "MacOS", "Blender");
      if (existsSync(inner)) return inner;
    }
    if (existsSync(expanded)) return expanded;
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
  metadataPath?: string;
} & Pick<BlenderRenderOpts, "screen" | "camera" | "materials" | "transparent">;

/** Input values are data even when a Blender object or material name contains Python punctuation. */
function sceneOverrides(cfg: BlenderDriverConfig): string {
  const overrides = {
    camera: BlenderRenderData.shape.camera.parse(cfg.camera),
    materials: cfg.materials && BlenderMaterials.parse(cfg.materials),
    screen: cfg.screen && BlenderScreen.parse(cfg.screen),
  };
  return `import json
overrides = json.loads(${JSON.stringify(JSON.stringify(overrides))})
if "camera" in overrides:
  cam = scene.objects.get(overrides["camera"])
  if not cam or cam.type != "CAMERA":
    raise ValueError("Missing Blender camera: " + overrides["camera"])
  for marker in scene.timeline_markers:
    if marker.camera: marker.camera = None
  scene.camera = cam
if not scene.camera:
  raise ValueError("This Blender scene has no camera")

def linear(channel):
  x = int(channel, 16) / 255
  return x / 12.92 if x <= 0.04045 else ((x + 0.055) / 1.055) ** 2.4
for name, color in overrides.get("materials", {}).items():
  material = bpy.data.materials.get(name)
  if not material:
    raise ValueError("Missing Blender material: " + name)
  if not material.node_tree: material.use_nodes = True
  inputs = [n.inputs["Base Color"] for n in material.node_tree.nodes if n.type == "BSDF_PRINCIPLED" and not n.inputs["Base Color"].is_linked]
  if not inputs:
    raise ValueError("Expected an unlinked Principled Base Color on " + name)
  rgb = [linear(color[i:i+2]) for i in (1,3,5)]
  for socket in inputs:
    socket.default_value = rgb + [socket.default_value[3]]
  material.diffuse_color = rgb + [material.diffuse_color[3]]`;
}

/** Project evaluated transforms (including parent motion, camera constraints and animated lenses).
 * Changing the order, clipping the points to the frame or sampling a proxy at 30 fps would break a corner pin.
 */
function projectScreen(cfg: BlenderDriverConfig): string {
  if (!cfg.metadataPath) return "";
  const first = cfg.mode === "proof" ? cfg.proofFrame : cfg.frameStart;
  const last = cfg.mode === "proof" ? cfg.proofFrame : cfg.frameEnd;
  return `metadata_path = ${JSON.stringify(cfg.metadataPath)}
metadata = {"markers": [{"name": m.name, "frame": m.frame} for m in scene.timeline_markers if m.name.strip()]}
surface = overrides.get("screen")
if surface:
  from bpy_extras.object_utils import world_to_camera_view
  from mathutils import Vector
  obj = scene.objects.get(surface["object"])
  if not obj:
    raise ValueError("Missing Blender screen object: " + surface["object"])
  w, h, z = surface["width"] / 2, surface["height"] / 2, surface.get("z", 0)
  points = [Vector((x, y, z)) for x, y in [(-w,h),(w,h),(w,-h),(-w,-h)]]
  keys = []
  for frame in range(${first}, ${last + 1}):
    scene.frame_set(frame)
    deps = bpy.context.evaluated_depsgraph_get()
    camera = scene.camera.evaluated_get(deps)
    if camera.data.type not in ("PERSP", "ORTHO"):
      raise ValueError("Screen tracking requires a perspective or orthographic camera")
    matrix = obj.evaluated_get(deps).matrix_world
    quad = [world_to_camera_view(scene, camera, matrix @ p) for p in points]
    if any(p.z <= 0 for p in quad):
      raise ValueError("Screen behind camera at frame " + str(frame))
    if any((q-p).to_2d().cross((r-q).to_2d()) >= 0 for p,q,r in zip(quad,quad[1:]+quad[:1],quad[2:]+quad[:2])):
      raise ValueError("Screen is edge-on or facing away at frame " + str(frame))
    keys.append({"t": (frame - scene.frame_start) / ${cfg.fps}, "corners": [[p.x, 1-p.y] for p in quad]})
  metadata["trackCorners"] = keys
  scene.frame_set(${first})
with open(metadata_path, 'w', encoding='utf-8') as file:
  json.dump(metadata, file, allow_nan=False)`;
}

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
    `scene.render.fps = ${Math.ceil(cfg.fps)}`,
    `scene.render.fps_base = ${Math.ceil(cfg.fps) / cfg.fps}`,
    "scene.render.pixel_aspect_x = scene.render.pixel_aspect_y = 1.0",
    "scene.render.use_border = False",
    "scene.render.use_file_extension = True",
    `scene.render.film_transparent = ${cfg.transparent ? "True" : "False"}`,
    "scene.render.image_settings.file_format = 'PNG'",
    "scene.render.image_settings.color_mode = 'RGBA'",
    "scene.frame_step = 1",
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
    sceneOverrides(cfg),
    projectScreen(cfg),
    // Optional self-contained render-farm pack.
    ...(cfg.packedBlendPath
      ? [
          "bpy.ops.file.pack_all()",
          // Blender includes its own brush preferences in blend_paths, even if the scene contains no brushes.
          "brushes = os.path.join(bpy.utils.system_resource('DATAFILES'), 'assets', 'brushes') + os.sep",
          "unpacked = [p for p in bpy.utils.blend_paths(absolute=True, packed=False) if p and not os.path.normpath(p).startswith(brushes)]",
          "if unpacked: raise ValueError('Blender could not pack all external references: ' + ', '.join(unpacked[:5]))",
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
  if (!existsSync(full)) throw new Error(`${kind} file not found: "${input}"`);
  const real = realpathSync(full);
  const allowedRoots = [projDir, WORKSPACE, ...project.sources.map((s) => sourceRoot(project, projDir, s.id))];
  if (!allowedRoots.some((r) => existsSync(r) && real.startsWith(realpathSync(r) + sep))) {
    throw new Error(`${kind} path "${input}" is outside the project, sources, and workspace`);
  }
  return real;
}

function attachmentTarget(project: Project, id: string, as: "blockout" | "take") {
  const shot = project.shots.find((s) => s.id === id);
  if (!shot) throw new Error(`Shot "${id}" not found`);
  if (frozen(project, shot) || project.stages.assemble.locked || project.stages.craft.locked || (as === "blockout" && project.stages.board.locked)) {
    throw new Error(`Can't attach to "${id}" because its shot, track or stage is locked`);
  }
  if (shot.content.kind !== "placeholder" && shot.content.kind !== "generated" && !(as === "take" && shot.content.kind === "clip")) {
    throw new Error(`Can't attach a Blender ${as} to a ${shot.content.kind} shot`);
  }
  return shot;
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
  if (opts.cut && opts.cut !== project.cut.id) throw new Error(`Cut "${opts.cut}" not found`);
  const fmt = project.formats.find((f) => f.id === opts.format) ?? project.formats[0]!;
  if (opts.format && opts.format !== fmt.id) throw new Error(`Format "${opts.format}" not found`);
  const mode: BlenderRenderMode = opts.mode ?? "animatic";
  const clay = Boolean(opts.clay);
  const engine: BlenderEngine = opts.engine ?? (mode === "animatic" ? (clay ? "WORKBENCH" : "EEVEE") : "CYCLES");
  const scale = opts.scale ?? (mode === "animatic" ? 0.5 : 1);
  const width = Math.max(64, Math.round((opts.width ?? fmt.width) * scale / 2) * 2);
  const height = Math.max(64, Math.round((opts.height ?? fmt.height) * scale / 2) * 2);
  const fps = z.number().positive().parse(opts.fps ?? fmt.fps);
  const samples = opts.samples ?? (mode === "animatic" ? 16 : engine === "CYCLES" ? 64 : 32);
  const device = opts.device ?? "GPU";

  const as = opts.attachAs ?? (clay ? "blockout" : "take");
  const targetShot = opts.shot && mode !== "proof"
    ? attachmentTarget(project, opts.shot, as)
    : project.shots.find((s) => s.id === opts.shot);
  if (opts.shot && !targetShot) throw new Error(`Shot "${opts.shot}" not found`);

  const frameStart = Math.max(0, Math.round(opts.frameStart ?? 1));
  const timed = targetShot && resolveTimeline(project, fmt.id).shots.find((s) => s.id === targetShot.id);
  const duration = timed && Number.isFinite(timed.end - timed.start) && timed.end > timed.start ? timed.end - timed.start : targetShot?.duration;
  const defaultFrames = Math.max(1, Math.round((duration ?? 3) * fps));
  const frameEnd = Math.max(frameStart, Math.round(opts.frameEnd ?? frameStart + defaultFrames - 1));
  const totalFrames = frameEnd - frameStart + 1;
  const proofFrame = Math.min(frameEnd, Math.max(frameStart, Math.round(opts.frame ?? Math.round((frameStart + frameEnd) / 2))));
  const markers = z.array(BlenderMarker).parse(opts.events ?? []);
  if (new Set(markers.map((m) => m.name)).size !== markers.length) throw new Error("Give each Blender event a unique name");
  for (const marker of markers) {
    if (marker.frame < frameStart || marker.frame > frameEnd) throw new Error(`Event "${marker.name}" lies outside the render range`);
  }

  const blendFile = opts.blend ? resolveAllowedPath(project, projDir, opts.blend, "Blend") : undefined;
  const scriptFile = opts.script ? resolveAllowedPath(project, projDir, opts.script, "Script") : undefined;

  const baseName = safeSlug(opts.label ?? opts.shot ?? (blendFile ? basename(blendFile, ".blend") : basename(scriptFile!, ".py")));
  const outDir = join(projDir, "made", "blender");
  mkdirSync(outDir, { recursive: true });
  if (!realpathSync(outDir).startsWith(realpathSync(projDir) + sep)) throw new Error("Blender output directory must be inside the project");

  const work = mkdtempSync(join(tmpdir(), "beatsheet-blender-"));
  // A rerender with the same label must leave the original media, packed scene and undo history intact.
  const stem = `${baseName}-${basename(work).slice(-6)}`;
  const packedBlendPath = opts.pack ? join(outDir, `${stem}-packed.blend`) : undefined;
  const metadataPath = join(work, "metadata.json");
  const framesDir = join(work, "frames");

  try {
    mkdirSync(framesDir);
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
        packedBlendPath: opts.pack ? join(work, "packed.blend") : undefined,
        metadataPath,
        camera: opts.camera,
        materials: opts.materials,
        screen: opts.screen,
        transparent: opts.transparent,
      }),
    );

    const args: string[] = ["--background", "--disable-autoexec", "--python-exit-code", "1"];
    if (blendFile) args.push(blendFile);
    else args.push("--factory-startup");
    if (scriptFile) args.push("--python", scriptFile);
    args.push("--python", driverFile);

    const startedAt = Date.now();
    try {
      await exec(status.path, args, { maxBuffer: 1 << 25, timeout: mode === "final" ? 60 * 60 * 1000 : 10 * 60 * 1000 });
    } catch (error) {
      const { stdout, stderr } = error as { stdout?: string; stderr?: string };
      const detail = [stderr, stdout].join("\n").match(/^\w+Error: .+/m)?.[0];
      if (detail) throw new Error(`Blender: ${detail}`, { cause: error });
      throw error;
    }
    const renderSeconds = Math.max(0.01, Math.round(((Date.now() - startedAt) / 1000) * 100) / 100);
    const estimatedTotalSeconds = mode === "proof" ? Math.round(renderSeconds * totalFrames * 10) / 10 : renderSeconds;
    const recommendFarm = estimatedTotalSeconds > 600;

    let assetId: string | undefined;
    let savedFile: string | undefined;
    let proofImage: Buffer | undefined;
    let firstFrameAssetId: string | undefined;

    const metadata = z.object({ markers: z.array(BlenderMarker), trackCorners: z.array(ScreenKey).optional() })
      .parse(JSON.parse(readFileSync(metadataPath, "utf8")));
    const trackCorners = metadata.trackCorners;
    const seconds = (f: number) => (f - frameStart) / fps;
    const proof = mode === "proof";
    if (opts.screen && (
      trackCorners?.length !== (proof ? 1 : totalFrames) ||
      trackCorners.some((k, i) => Math.abs(k.t - seconds(proof ? proofFrame : frameStart + i)) > 1e-6)
    )) throw new Error("Blender did not export one screen key for each rendered frame");
    const byName = new Map<string, number>();
    for (const { name, frame } of [...metadata.markers, ...markers]) {
      if (frame >= frameStart && frame <= frameEnd) byName.set(name, frame);
    }
    const events = byName.size ? Array.from(byName, ([name, frame]) => ({ name, t: seconds(frame) })).sort((a, b) => a.t - b.t) : undefined;
    function saveRender(source: string, suffix: string) {
      const file = join(outDir, `${stem}-${suffix}`);
      copyFileSync(source, file, constants.COPYFILE_EXCL);
      if (packedBlendPath) copyFileSync(join(work, "packed.blend"), packedBlendPath, constants.COPYFILE_EXCL);
      return file;
    }
    // A proof or extracted still is its own one-frame asset, with a zero-based clock.
    function renderData(frame?: number): Asset["blender"] {
      const t = frame === undefined ? undefined : seconds(frame);
      const keys = t === undefined ? trackCorners : trackCorners?.filter((k) => Math.abs(k.t - t) < 1e-6).map((k) => ({ ...k, t: 0 }));
      const cues = t === undefined ? events : events?.filter((e) => e.t === t).map((e) => ({ ...e, t: 0 }));
      return BlenderRenderData.parse({
        fps,
        frames: frame === undefined ? totalFrames : 1,
        frameStart: frame ?? frameStart,
        camera: opts.camera,
        surface: opts.screen,
        materials: opts.materials,
        transparent: opts.transparent,
        trackCorners: keys,
        events: cues?.length ? cues : undefined,
        blend: packedBlendPath ? `made/blender/${basename(packedBlendPath)}` : undefined,
      });
    }
    const tags = ["blender", engine.toLowerCase(), ...(clay ? ["clay"] : []), ...(opts.transparent ? ["alpha"] : [])];
    if (proof) {
      const found = existsSync(outputPrefix) ? outputPrefix : outputPrefix + ".png";
      if (!existsSync(found)) throw new Error("Blender completed without writing a proof PNG frame");
      savedFile = saveRender(found, `proof-f${proofFrame}.png`);
      proofImage = readFileSync(savedFile);
      const added = await addAsset(projectId, savedFile, {
        id: `p-${stem}`,
        label: opts.label ?? `${baseName} · Blender proof (f${proofFrame})`,
        tags: [...tags, "proof"],
        blender: renderData(proofFrame),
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
      const png = (frame: number) => join(framesDir, `frame_${String(frame).padStart(4, "0")}.png`);
      for (let f = frameStart; f <= frameEnd; f++) {
        if (!existsSync(png(f))) throw new Error(`Incomplete Blender render: missing frame ${f}`);
      }
      // A numbered sequence owns its frame clock. The concat demuxer rounds PNG durations to 1/25s.
      const ext = opts.transparent ? "mov" : "mp4";
      const movie = join(work, `movie.${ext}`);
      const codec = opts.transparent
        ? ["-c:v", "prores_ks", "-profile:v", "4", "-pix_fmt", "yuva444p10le"]
        : ["-c:v", "libx264", "-pix_fmt", "yuv420p", "-crf", mode === "final" ? "16" : "22"];
      await exec(
        "ffmpeg",
        [
          "-v", "error", "-xerror", "-framerate", String(fps), "-start_number", String(frameStart),
          "-i", join(framesDir, "frame_%04d.png"), "-frames:v", String(totalFrames), ...codec, "-movflags", "+faststart", movie,
        ],
        { maxBuffer: 1 << 24 },
      );
      savedFile = saveRender(movie, `${mode}${clay ? "-clay" : ""}.${ext}`);

      const added = await addAsset(projectId, savedFile, {
        id: `v-${stem}`,
        label: opts.label ?? `${baseName} · Blender ${mode}${clay ? " clay" : ""}`,
        tags: [...tags, mode, ...(clay ? ["blockout"] : [])],
        blender: renderData(),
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
        const firstDest = join(outDir, `${stem}-frame1.png`);
        copyFileSync(png(frameStart), firstDest, constants.COPYFILE_EXCL);
        const firstAdded = await addAsset(projectId, firstDest, {
          id: `p-${stem}`,
          label: `${baseName} · Blender frame 1`,
          tags: [...tags, "keyframe"],
          blender: renderData(frameStart),
          provenance: { source: "generated", provider: "blender", op: "blender-frame1", createdAt: new Date().toISOString() },
        });
        firstFrameAssetId = firstAdded.id;
      }
    }

    // Optional timeline attachment.
    let attached: { shot: string; as: "blockout" | "take" } | undefined;
    if (targetShot && assetId && mode !== "proof") {
      const clipDuration = totalFrames / fps;
      updateProject(
        projectId,
        (draft) => {
          const s = attachmentTarget(draft, targetShot.id, as);
          if (draft.cut.id !== project.cut.id || !isDeepStrictEqual(s, targetShot)) {
            throw new Error(`Shot "${s.id}" changed during rendering. The render is available as asset "${assetId}".`);
          }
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
        project.cut.id,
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
      packedBlendFile: packedBlendPath,
      trackCorners,
      events,
      attached,
    };
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}
