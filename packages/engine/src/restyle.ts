/**
 * Live-Footage Restyling (`restyle_clip`): keep exact live acting, camera framing/motion, timing, and audio
 * (`versionOf` + `keepAudio: true`), while upgrading location/background, lighting/look, wardrobe (`@wardrobe`),
 * and/or held props from reference images. Fills the gap between `relight_clip` (lighting only), `reangle_clip`
 * (new camera angles), and `swap_character` (replacing the person).
 *
 * Outputs land as clip versions tagged `"restyle"`, so Studio users can audition 2–3 restyles with Wipe /
 * Side-by-Side comparison against the raw footage before committing the cut.
 */
import {
  aspectOf,
  restylePromptFor,
  type RestyleSpec,
} from "@beatsheet/schema";
import { makeChoices, startMake, type MakeAsk, type MakeJob } from "./make.ts";
import { loadProject } from "./store.ts";

export type RestyleOpts = RestyleSpec & {
  cut?: string;
  /** Start time (seconds) inside the source clip. Default 0. */
  from?: number;
  /** End time (seconds) inside the source clip. Default min(duration, from + 10). */
  to?: number;
  /** Reference image asset ID for the target location / background plate. */
  locationRef?: string;
  /** Reference image asset ID for the target color grade / lighting / look. */
  lookRef?: string;
  /** Reference image asset IDs for replacement held props or products. */
  propRefs?: string[];
  /** Extra reference image asset IDs. */
  refs?: string[];
  /** Cast IDs (e.g. `@wardrobe`, `@place`, `@prop`, `@style`) whose reference sheets travel with the restyle. */
  cast?: string[];
  /** Include `/look/cinematography` prefix in the prompt when present (default true). */
  useLook?: boolean;
  quality?: "rough" | "final";
  model?: string;
  via?: string;
  /** Number of restyle variations to generate (1..3, default 1). */
  count?: number;
  /** Immediately point matching clip shots in the cut to the finished restyle version (default false when count > 1). */
  use?: boolean;
  /** Custom label for the resulting clip version(s). */
  label?: string;
  spendable?: number;
};

const r3 = (x: number) => Math.round(x * 1000) / 1000;

/** Plans a live-footage restyle request and lists ready/unfit models without starting any job. */
export function restylePlan(projectId: string, assetId: string, opts: RestyleOpts = {}) {
  const { project } = loadProject(projectId, opts.cut);
  const clip = project.assets.find((a) => a.id === assetId);
  if (!clip) throw new Error(`No asset "${assetId}"`);
  if (clip.kind !== "video" || !clip.duration) throw new Error(`"${assetId}" isn't a video clip with a known length`);

  const from = Math.max(0, opts.from ?? 0);
  const to = Math.min(clip.duration, opts.to ?? Math.min(clip.duration, from + 10));
  if (!(to - from >= 0.5)) throw new Error(`Nothing to restyle in "${assetId}" between ${from}s and ${to}s`);

  const refIds: string[] = [];
  const pushRef = (id: string | undefined, role: string) => {
    if (!id) return;
    const a = project.assets.find((x) => x.id === id);
    if (!a) throw new Error(`${role} reference "${id}" not found in this project`);
    if (a.kind !== "image") throw new Error(`${role} reference "${id}" is a ${a.kind}; pass an image asset`);
    if (!refIds.includes(id)) refIds.push(id);
  };
  pushRef(opts.locationRef, "Location");
  pushRef(opts.lookRef, "Look");
  for (const id of opts.propRefs ?? []) pushRef(id, "Prop");
  for (const id of opts.refs ?? []) pushRef(id, "Extra");

  const castIds = [...new Set((opts.cast ?? []).map((s) => s.replace(/^@/, "")).filter(Boolean))];
  const hasChange = Boolean(
    opts.prompt?.trim()
      || opts.location?.trim()
      || opts.wardrobe?.trim()
      || opts.props?.trim()
      || opts.lighting?.trim()
      || refIds.length
      || castIds.length,
  );
  if (!hasChange) {
    throw new Error("Specify at least one restyle change: location, lighting, wardrobe, props, prompt, reference image(s), or cast");
  }

  const cinematography = opts.useLook === false ? undefined : project.look?.cinematography;
  const prompt = restylePromptFor(
    {
      prompt: opts.prompt,
      location: opts.location,
      wardrobe: opts.wardrobe,
      props: opts.props,
      lighting: opts.lighting,
      preserveIdentity: opts.preserveIdentity,
    },
    cinematography,
  );
  const aspect = clip.width && clip.height ? aspectOf(clip.width, clip.height) : undefined;
  const count = Math.min(3, Math.max(1, Math.round(opts.count ?? 1)));

  const ask: MakeAsk = {
    op: "video",
    cut: opts.cut,
    prompt,
    quality: opts.quality ?? "rough",
    camera: { asset: assetId, from: r3(from), to: r3(to) },
    cameraKind: "restyle",
    ...(refIds.length ? { refs: refIds } : {}),
    ...(castIds.length ? { cast: castIds, includeCastRefs: true } : {}),
    ...(aspect ? { aspect } : {}),
    ...(opts.model ? { model: opts.model } : {}),
    ...(opts.via ? { via: opts.via } : {}),
    count,
  };
  const { choices } = makeChoices(projectId, ask);
  return {
    clip,
    from: r3(from),
    to: r3(to),
    seconds: r3(to - from),
    refs: refIds,
    cast: castIds,
    prompt,
    aspect,
    count,
    ask,
    choices,
  };
}

/**
 * Restyles a stretch of a live-action clip while preserving exact acting, timing, camera framing/motion, and audio.
 * Saves result(s) as clip `version` asset(s) tagged `"restyle"` for Studio Wipe / Side-by-Side auditioning.
 */
export function restyleClip(
  projectId: string,
  assetId: string,
  opts: RestyleOpts = {},
): { jobs: MakeJob[]; fit: ReturnType<typeof startMake>["fit"]; prompt: string; from: number; to: number; refs: string[]; cast: string[] } {
  const plan = restylePlan(projectId, assetId, opts);
  const summaryParts = [
    opts.location?.trim() && "location",
    opts.lighting?.trim() && "lighting",
    opts.wardrobe?.trim() && "wardrobe",
    (opts.props?.trim() || opts.propRefs?.length) && "props",
  ].filter(Boolean);
  const label =
    opts.label?.trim()
    || `${plan.clip.label ?? plan.clip.id} · restyle${summaryParts.length ? ` (${summaryParts.join("+")})` : ""}`;
  const { fit, jobs } = startMake(
    projectId,
    {
      ...plan.ask,
      versionOf: {
        asset: assetId,
        from: plan.from,
        to: plan.to,
        use: opts.use ?? plan.count === 1,
        keepAudio: true,
        tag: "restyle",
        label,
        op: "restyle",
        params: {
          from: plan.from,
          to: plan.to,
          ...(opts.location ? { location: opts.location } : {}),
          ...(opts.lighting ? { lighting: opts.lighting } : {}),
          ...(opts.wardrobe ? { wardrobe: opts.wardrobe } : {}),
          ...(opts.props ? { props: opts.props } : {}),
          ...(plan.refs.length ? { refs: plan.refs } : {}),
          ...(plan.cast.length ? { cast: plan.cast } : {}),
        },
      },
    },
    { spendable: opts.spendable },
  );
  return { jobs, fit, prompt: plan.prompt, from: plan.from, to: plan.to, refs: plan.refs, cast: plan.cast };
}
