/**
 * Infinite Camera Angles (`reangle_clip`) & Multi-Pass Evolution: feed an existing clip (or a rendered multi-angle cut
 * stretch) into Seedance 2.5 / MAGI-2 reference-to-video with timecoded camera angle beats while preserving the exact
 * action, performance, and audio — automatically registering the output in the same multicam angle group so the editor
 * can cut freely between angles (and optionally re-angle the edited sequence for Pass 2 "Evolution").
 */
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import {
  aspectOf,
  reanglePromptFor,
  type ReangleBeat,
} from "@beatsheet/schema";
import { makeChoices, startMake, type MakeAsk, type MakeJob } from "./make.ts";
import { projectDir } from "./paths.ts";
import { loadProject } from "./store.ts";

export type ReangleOpts = {
  cut?: string;
  /** Start time (seconds) inside the source clip. Default 0. */
  from?: number;
  /** End time (seconds) inside the source clip. Default clip end (capped at 15s unless longer). */
  to?: number;
  /**
   * Pass-2 "Evolution" mode: instead of re-angling a single clip asset, render this cut stretch `[from, to]`
   * (e.g. your edited multi-angle timeline) and feed that rendered sequence in as the reference video.
   */
  fromCut?: { cut?: string; from: number; to: number };
  /** Timecoded camera angle beats (`[{ at: 0, to: 4, shot: "low-angle 24mm..." }, ...]`). */
  angles: ReangleBeat[];
  /** Extra directorial notes (lighting feel, lens texture, exclusions). */
  prompt?: string;
  /** Cast IDs to keep consistent (auto-attaches their face/outfit sheets alongside the reference video). */
  cast?: string[];
  /** Extra reference image asset IDs (e.g. location plates, lighting sphere). */
  refs?: string[];
  quality?: "rough" | "final";
  model?: string;
  via?: string;
  count?: number;
  /**
   * Extra tail padding in seconds added to the requested generation length (Rourke's +1s rule prevents Seedance 2.5
   * from prematurely truncating the final angle beat). Defaults to 1s.
   */
  paddingSeconds?: number;
  /** Register the generated angle in the same multicam `angle.group` as the source clip (default true for clip mode). */
  registerAsAngle?: boolean;
  /** Custom multicam group name (defaults to source clip's existing group or `angles-<assetId>`). */
  angleGroup?: string;
  label?: string;
  spendable?: number;
};

const r3 = (x: number) => Math.round(x * 1000) / 1000;

/** Computes the padded duration in seconds, keeping clips <= 15s within Seedance 2.5's 4–15s window. */
function paddedSeconds(span: number, pad: number): number {
  const raw = Math.ceil(span + Math.max(0, pad));
  if (span <= 15) return Math.min(15, Math.max(4, raw));
  return Math.min(30, Math.max(4, raw));
}

/** Plans a re-angle request and lists ready/unfit models without starting any job or rendering. */
export function reanglePlan(projectId: string, assetId: string | undefined, opts: ReangleOpts) {
  if (!opts.angles?.length) throw new Error("Provide at least one camera angle beat in `angles`");
  const { project } = loadProject(projectId, opts.fromCut?.cut ?? opts.cut);
  const pad = opts.paddingSeconds ?? 1;
  let from: number;
  let to: number;
  let aspect: string | undefined;
  let camera: MakeAsk["camera"];
  let sourceLabel: string;
  let clip = assetId ? project.assets.find((a) => a.id === assetId) : undefined;

  if (opts.fromCut) {
    from = Math.max(0, opts.fromCut.from);
    to = opts.fromCut.to;
    if (!(to - from >= 0.5)) throw new Error(`Cut stretch ${from}s–${to}s is too short to re-angle (need at least 0.5s)`);
    const fmt = project.formats[0]!;
    aspect = aspectOf(fmt.width, fmt.height);
    camera = { cut: opts.fromCut.cut ?? project.cut.id };
    sourceLabel = `cut ${opts.fromCut.cut ?? project.cut.id} (${r3(from)}–${r3(to)}s)`;
  } else {
    if (!assetId || !clip) throw new Error(`No clip "${assetId ?? ""}" to re-angle`);
    if (clip.kind !== "video" || !clip.duration) throw new Error(`"${assetId}" isn't a video clip with a known duration`);
    from = Math.max(0, opts.from ?? 0);
    to = Math.min(clip.duration, opts.to ?? Math.min(clip.duration, from + 14));
    if (!(to - from >= 0.5)) throw new Error(`Nothing to re-angle in "${assetId}" between ${from}s and ${to}s`);
    aspect = clip.width && clip.height ? aspectOf(clip.width, clip.height) : undefined;
    camera = { asset: assetId, from: r3(from), to: r3(to) };
    sourceLabel = clip.label ?? clip.id;
  }

  const prompt = reanglePromptFor(opts.angles, opts.prompt);
  const seconds = paddedSeconds(to - from, pad);
  const ask: MakeAsk = {
    op: "video",
    cut: opts.cut,
    prompt,
    quality: opts.quality ?? "rough",
    camera,
    cameraKind: "reangle",
    seconds,
    multiShot: opts.angles.length > 1,
    ...(opts.cast?.length ? { cast: opts.cast, includeCastRefs: true } : {}),
    ...(opts.refs?.length ? { refs: opts.refs } : {}),
    ...(aspect ? { aspect } : {}),
    ...(opts.model ? { model: opts.model } : {}),
    ...(opts.via ? { via: opts.via } : {}),
    count: opts.count ?? 1,
  };
  const { choices } = makeChoices(projectId, ask);
  return { clip, from: r3(from), to: r3(to), seconds, prompt, aspect, sourceLabel, ask, choices };
}

/**
 * Generates new camera coverage of an existing clip (or rendered multi-angle cut stretch) while locking action, timing,
 * and audio. When operating on a clip with `registerAsAngle !== false`, both the source clip and generated angle are
 * placed in the same multicam `angle.group` automatically.
 */
export async function reangleClip(
  projectId: string,
  assetId: string | undefined,
  opts: ReangleOpts,
): Promise<{
  jobs: MakeJob[];
  fit: ReturnType<typeof startMake>["fit"];
  lint: ReturnType<typeof startMake>["lint"];
  prompt: string;
  from: number;
  to: number;
  seconds: number;
  angleGroup?: string;
}> {
  const plan = reanglePlan(projectId, assetId, opts);
  let cameraFile: string | undefined;
  let camera: MakeAsk["camera"] = plan.ask.camera;

  if (opts.fromCut) {
    const cutId = opts.fromCut.cut ?? loadProject(projectId, opts.cut).project.cut.id;
    const { project } = loadProject(projectId, cutId);
    const fmt = project.formats[0]!;
    const outDir = join(projectDir(projectId), ".cache", "reangle");
    mkdirSync(outDir, { recursive: true });
    cameraFile = join(outDir, `evo-${Date.now().toString(36)}.mp4`);
    const { renderProject } = await import("./render.ts");
    await renderProject(projectId, {
      cut: cutId,
      format: fmt.id,
      range: { from: plan.from, to: plan.to },
      out: cameraFile,
      quality: "original",
      master: false,
    });
    camera = { cut: cutId };
  }

  const registerAngle = !opts.fromCut && opts.registerAsAngle !== false && !!plan.clip;
  const angleGroup = registerAngle ? (opts.angleGroup ?? plan.clip!.angle?.group ?? `angles-${plan.clip!.id}`) : undefined;
  const angleSummary = opts.angles.map((b) => b.shot.split(",")[0]!.trim()).slice(0, 2).join(" / ");
  const label = opts.label ?? `${plan.sourceLabel} · angle (${angleSummary.slice(0, 40)})`;

  const { fit, jobs, lint } = startMake(
    projectId,
    {
      ...plan.ask,
      camera,
      ...(cameraFile ? { cameraFile } : {}),
      ...(plan.clip
        ? {
            versionOf: {
              asset: plan.clip.id,
              from: plan.from,
              to: plan.to,
              keepAudio: true,
              tag: "reangle",
              label,
              op: "reangle",
              skipVersion: registerAngle,
              ...(angleGroup ? { registerAngle: { group: angleGroup, offset: plan.from } } : {}),
              params: {
                angles: opts.angles,
                from: plan.from,
                to: plan.to,
                ...(angleGroup ? { angleGroup } : {}),
              },
            },
          }
        : {}),
    },
    { spendable: opts.spendable },
  );

  return {
    jobs,
    fit,
    lint,
    prompt: plan.prompt,
    from: plan.from,
    to: plan.to,
    seconds: plan.seconds,
    ...(angleGroup ? { angleGroup } : {}),
  };
}
