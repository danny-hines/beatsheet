/**
 * Making new footage with the person's services. A request becomes one job per take, each saved in the project's
 * jobs/ folder before anything is sent, so a restart or a closed agent session loses only the waiting, never the take:
 * the service keeps it under the request id the job records. Whichever engine process is running drives the
 * unfinished jobs, and a lock file beside each stops two processes driving the same one. A finished take is added like
 * any other asset and, when the job was for a shot, becomes one of that shot's takes.
 */
import { execFile } from "node:child_process";
import { createHash, randomInt, randomUUID } from "node:crypto";
import { promisify } from "node:util";
import { closeSync, copyFileSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, rmSync, statSync, unlinkSync, utimesSync, writeFileSync } from "node:fs";
import { basename, extname, join } from "node:path";
import {
  aspectOf,
  blockoutDuration,
  blockoutProject,
  blockoutStretch,
  cameraOfTake,
  cameraOnShot,
  CATALOG,
  castOf,
  castPackFor,
  castPictures,
  castRenaming,
  lookAssets,
  lookMerging,
  castPrompt,
  fewestStillRefs,
  chooseModels,
  describeLightSide,
  draftOf,
  driveWindow,
  extendPromptFor,
  FIDELITY,
  fitModel,
  hasTimelineAudioRef,
  HTTPS_AUDIO_HOSTS,
  HTTPS_VIDEO_HOSTS,
  isCameraBlockout,
  isCameraSheet,
  isVoiceAudioRef,
  lintPrompt,
  missingFromFrames,
  OWN_HARDWARE,
  packCastPictures,
  pictureBudget,
  sharedCastPictures,
  parseCastKey,
  preferredOf,
  providersOf,
  realPeople,
  resolveSetViews,
  resolveTimeline,
  resolveWardrobe,
  setAnchorAsset,
  setAnchorView,
  shapeOf,
  shotNeeds,
  speechOnShot,
  speechWindow,
  takeLead,
  visibleZonesForFacing,
  type Asset,
  type AudioRef,
  type AudioRefRole,
  type Camera,
  type CatalogModel,
  type CastMember,
  type CastPackStrategy,
  type Choices,
  type CutStretch,
  type DraftAsk,
  type Drive,
  type ExtendMode,
  type FitOk,
  type HeadlessCutMode,
  type HeadwearMode,
  type MakeOp,
  type MakeRequest,
  type PackedRef,
  type PlannedTake,
  type Project,
  type PromptLint,
  type Quality,
  type ResolvedSetView,
  type ServiceState,
  type Shot,
  type ShotContent,
  type Speech,
  type Stretch,
  type Transcript,
  type VideoRef,
} from "@beatsheet/schema";
import {
  chunksFor,
  chunksIn,
  comfyAhead,
  comfyCancel,
  comfyDownload,
  comfyJob,
  comfyMissing,
  comfySubmit,
  comfyState,
  comfyUpload,
  comfySaved,
  comfyUrl,
  cutClip,
  describeMissing,
  fill,
  fitClip,
  fitPicture,
  fitReference,
  fitSize,
  framesFor,
  laySound,
  loadWorkflow,
  nodesTitled,
  outputMarker,
  OWN_WORKFLOWS,
  profileFor,
  refsIn,
  silence,
  trimTake,
  without,
  workflowPath,
  WORKFLOWS,
  type ComfyPrompt,
} from "./comfy.ts";
import { wrapAudioAsBlackVideo } from "./audio.ts";
import { DIRECT, directImage, metaImagePrompt } from "./direct.ts";
import { downloadMeta, MetaGenerationFailed, metaRemote, MetaSubmissionUnknown, metaVideoFilter, metaVideoInput, pollMeta, submitMeta } from "./meta.ts";
import { PLAN_ROUTES, museCodeImagePrompt, planImage, planStates, planVideo } from "./plans.ts";
import { falCancel, FalError, falInput, falOutput, falResult, falStatus, falSubmit, falUpload, SHEET_LINE, takesSeed, type CameraKind, type FalAudioRef, type FalRequest, type FalVideoRef } from "./fal.ts";
import { teinCancel, teinInput, teinStatus, teinSubmit, teinUpload } from "./tein.ts";
import { runwayCancel, runwayInput, runwayStatus, runwaySubmit, runwayUpload } from "./runway.ts";
import { higgsfieldCancel, higgsfieldEstimate, higgsfieldInput, higgsfieldStatus, higgsfieldSubmit, higgsfieldUpload } from "./higgsfield.ts";
import { openrouterDataUrl, openrouterImage, openrouterImageInput, openrouterStatus, openrouterSubmit, openrouterVideoInput } from "./openrouter.ts";
import { addAsset } from "./ingest.ts";
import { unletterbox } from "./letterbox.ts";
import { assetPath, cachePaths, cleanPath, mediaPath, projectDir } from "./paths.ts";
import { replaceFile } from "./platform.ts";
import { probe } from "./probe.ts";
import { SERVICES } from "./services.ts";
import { ledgerSince } from "./spend.ts";
import { packedRefAssets, resolvePackedRef } from "./castpack.ts";
import { getSecret, readSettings, updateSettings } from "./settings.ts";
import { listProjects, loadFile, loadProject, updateFile, updateProject } from "./store.ts";

/** Which kind of cast reference still or video a sheet job makes. */
export type SheetKind =
  | "portrait"
  | "face-sheet"
  | "outfit-sheet"
  | "sheet"
  | "voice-sheet"
  | "prop-scale"
  | "set-hero"
  | "set-cutaway"
  | "set-view"
  | "set-tour";

export type MakeJob = {
  id: string;
  /** Takes asked for together share this. */
  batch: string;
  cut?: string;
  shot?: string;
  /** The cast member (or variant) it's a sheet for. */
  sheet?: string;
  /** Which kind of cast picture or set view it's making. */
  sheetKind?: SheetKind;
  /** For a set (`kind: "place"`): which named camera angle (`views[].id`) this job generates, e.g. "master" or "desk-reverse". */
  view?: string;
  /** Legacy flag: true when making a portrait rather than a sheet. */
  portrait?: true;
  op: MakeOp;
  quality?: Quality;
  /** The catalog model, and where it runs: the service, its endpoint, and which adapter fills in the inputs. */
  model: string;
  route: string;
  endpoint: string;
  shape: string;
  /**
   * What was asked, as written (`prompt`, with its @cast) and as the model reads it (`sent`, when that's different);
   * pictures by asset id, the length and aspect to make, and the shot's own length.
   */
  request: {
    prompt: string;
    sent?: string;
    cast?: string[];
    start?: string;
    end?: string;
    refs?: string[];
    /** Model-packed reference slots (direct assets or procedural face+outfit composites). */
    packedRefs?: PackedRef[];
    /** The stretch of a clip a take that copies movement follows (the take is made a little wider where the clip has room: driveWindow). */
    drive?: Drive;
    /** What a take that lip-syncs says, and the clip whose mouths it changes, when it changes one (both widened together: speechWindow). */
    speech?: Speech;
    clip?: Stretch;
    /** What a take keeps the camera of: a stretch of a clip, or of a cut (a blockout) that's rendered when the take is made. */
    camera?: Camera;
    /** Conditioning role of the reference video: clip camera, 3D blockout, relight, character swap, or clay facial performance. */
    cameraKind?: CameraKind;
    /** Local pre-processed conditioning video file (e.g. swap mesh/depth composite or clay face mask) sent in place of the raw clip. */
    cameraFile?: string;
    /** Multimodal reference audio clips sent on reference-to-video (music beat, voiced lines, character voice timbre, or an audio clip). */
    audioRefs?: AudioRef[];
    /** Additional multimodal reference videos (speaking character voiceSheets, prop scale clips, black-screen voice MP4s). */
    videoRefs?: VideoRef[];
    /** Seamless extension source metadata when extending a prior clip. */
    extend?: { asset: string; from?: number; to?: number; mode?: ExtendMode };
    multiShot?: boolean;
    rawPrompt?: boolean;
    /** Sequential AI still edit depth (>0 when editing a generated still) and original root asset id. */
    editDepth?: number;
    rootAsset?: string;
    /** Finalize a completed 480p draft at 1080p on the same model and provider without re-rolling. */
    draft?: DraftAsk;
    seconds?: number;
    aspect?: string;
    seed?: number;
    shotSeconds?: number;
  };
  /** When set, the finished video is saved as a version of this clip stretch (or as a synced multicam angle). */
  versionOf?: {
    asset: string;
    from: number;
    to: number;
    use?: boolean;
    keepAudio?: boolean;
    audioFile?: string;
    tag?: string;
    label?: string;
    op?: string;
    params?: Record<string, unknown>;
    /** Register the generated clip in the source clip's `asset.angle` multicam group instead of (or in addition to) `version`. */
    registerAngle?: { group: string; offset: number };
    /** When true with `registerAngle`, saves as a standalone multicam angle asset rather than a clip `version`. */
    skipVersion?: boolean;
  };
  /** Estimated cost of this take, in US dollars. */
  usd?: number;
  status: "queued" | "running" | "done" | "failed" | "canceled";
  /** The service's request, once it's been sent. */
  remote?: FalRequest;
  /** Final words after provider-specific reference labels. Keep request.sent reusable on a retry. */
  providerPrompt?: string;
  /**
   * The idempotency key a request to Tein goes with, saved before it's sent: sent again after a crash or a lost
   * answer, Tein gives the first request's job, not a second one to pay for.
   */
  once?: string;
  /**
   * A job on ComfyUI, saved before it's sent: our own prompt id, the server, the output nodes, a clip's frames to keep
   * and at what rate, the workflow profile, and the filled prompt itself, to send again if ComfyUI restarts and forgets it.
   */
  comfy?: { id: string; url: string; outputs: string[]; frames?: number; fps?: number; profile: string; prompt: ComfyPrompt };
  /** The take, saved the moment it arrived from a service that answers in one request and doesn't keep it (GPT Image). */
  file?: string;
  /** Place in the service's queue, while waiting. */
  position?: number;
  error?: string;
  /** The service finished it, so it's paid for, even if bringing it into the project then went wrong. */
  charged?: boolean;
  /** The take it made. */
  asset?: string;
  createdAt: string;
  updatedAt: string;
};

/** Whether a job's cost counts: everything asked for, except what failed or was stopped before the service made it. */
const counts = (j: MakeJob) => j.charged || (j.status !== "failed" && j.status !== "canceled");

const POLL_MS = Number(process.env.BEATSHEET_MAKE_POLL_MS ?? 3000);
// Meta recommends polling every 10–20 seconds. Other providers can keep moving in between.
const META_POLL_MS = Number(process.env.BEATSHEET_MAKE_POLL_MS ?? 10_000);
/** A lock nobody has touched for this long belongs to a process that stopped. */
const STALE_MS = 60_000;
/** Network trouble is tried again; this many times in a row and the job gives up. */
const MAX_TRIES = 20;

export const isOpen = (j: MakeJob) => j.status === "queued" || j.status === "running";
const jobsDir = (projectId: string) => join(projectDir(projectId), "jobs");
const jobFile = (projectId: string, id: string) => join(jobsDir(projectId), `${id}.json`);
const lockFile = (projectId: string, id: string) => join(jobsDir(projectId), `${id}.lock`);
let lastId = { ms: 0, n: 0 };
/**
 * An id that sorts after the ones made before it here: the time, then three characters that start somewhere random
 * (another process may be making ids in the same millisecond) and count up for as long as the millisecond lasts.
 */
const newId = (prefix: string) => {
  const ms = Date.now();
  lastId = { ms, n: ms === lastId.ms ? lastId.n + 1 : randomInt(36 ** 3 - 1000) };
  return `${prefix}${ms.toString(36)}${lastId.n.toString(36).padStart(3, "0")}`;
};

/** A project's jobs, oldest first. Those asked for together were made at the same moment, and keep the order of their ids. */
export function listJobs(projectId: string): MakeJob[] {
  const dir = jobsDir(projectId);
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((f) => f.endsWith(".json"))
    .flatMap((f) => {
      try {
        return [JSON.parse(readFileSync(join(dir, f), "utf8")) as MakeJob];
      } catch {
        return [];
      }
    })
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

function readJob(projectId: string, id: string): MakeJob | undefined {
  try {
    return JSON.parse(readFileSync(jobFile(projectId, id), "utf8")) as MakeJob;
  } catch {
    return undefined;
  }
}

/**
 * Changes a few things about a job as it is on disk now, not as it was when `job` was read: what it's for may have
 * moved on meanwhile (a cast member renamed, see renameInJobs).
 */
function updateJob(projectId: string, job: MakeJob, patch: Partial<MakeJob>): MakeJob {
  return saveJob(projectId, { ...(readJob(projectId, job.id) ?? job), ...patch });
}

function saveJob(projectId: string, job: MakeJob): MakeJob {
  const next = { ...job, updatedAt: new Date().toISOString() };
  mkdirSync(jobsDir(projectId), { recursive: true });
  const file = jobFile(projectId, job.id);
  writeFileSync(`${file}.tmp`, JSON.stringify(next, null, 2));
  replaceFile(`${file}.tmp`, file);
  return next;
}

// ---- What can make what, with the services there are.

/**
 * Every service's state, whichever is in use: a key in the Keychain counts as ready (checking it costs a request), and
 * so does a plan the person's agent CLI is signed in on.
 */
export function connectedStates(): Record<string, ServiceState> {
  const saved = readSettings().services;
  return {
    ...Object.fromEntries(SERVICES.map((s) => [s.id, saved[s.id] ? { label: s.label, state: "ready" } : { label: s.label, state: "missing" }])),
    ...planStates(),
    // ComfyUI counts as ready once it's connected (in Settings → Making), as a key does, and says which workflows can't run there and why.
    comfy: comfyState(),
  };
}

/**
 * The service the person chose to prefer for stills or for video (Settings → Making), while it's still connected.
 * Undefined when they haven't chosen one (or disconnected it): every connected service is usable either way, and Auto
 * picks the best model and cheapest or free route across all of them.
 */
export function preferredProvider(op: MakeOp, states = connectedStates()): string | undefined {
  return preferredOf(CATALOG, op, states, readSettings().make?.provider?.[op]);
}

/** A service stills or video can be made on, for Settings → Making and first launch. */
export type ProviderRow = {
  id: string;
  label: string;
  /** A plan the person's agent CLI is signed in on, or a service with a key. */
  kind: "plan" | "key";
  state: ServiceState["state"];
  /** What checking it said: the balance on a key, or why a plan can't be used. */
  detail?: string;
  /** The models it offers. */
  models: string[];
  /** Where to get a key. */
  keyUrl?: string;
  /** Whether the person chose this service as their preferred one for Auto and shared models. */
  preferred: boolean;
};

/** Every service stills or video could come from, by name, with what each offers and whether it's preferred. */
export function providerRows(op: MakeOp): ProviderRow[] {
  const states = connectedStates();
  const pref = preferredProvider(op, states);
  const saved = readSettings().services;
  return providersOf(CATALOG, op)
    .map(({ id, models }): ProviderRow => {
      let s: ServiceState = states[id] ?? { label: id, state: "missing" };
      // Some versions of a plan have only one of the media tools. Don't offer a
      // video preference just because the same subscription can make stills.
      const blocked = s.endpoints;
      if (s.state === "ready" && blocked && PLAN_ROUTES.includes(id)) {
        let reason = "";
        const available = CATALOG.filter((m) => m.ops.includes(op) && m.routes.some((r) =>
          r.via === id && Object.values(r.endpoints).some((endpoint) => {
            const why = blocked[endpoint];
            if (why) reason ||= why.reason;
            return !why;
          }),
        ));
        if (available.length) models = available.map((m) => m.label);
        else s = { ...s, state: "failing", detail: reason };
      }
      const detail = s.state === "failing" ? s.detail : saved[id]?.detail;
      return { id, label: s.label, kind: PLAN_ROUTES.includes(id) ? "plan" : "key", state: s.state, ...(detail ? { detail } : {}), models, keyUrl: SERVICES.find((x) => x.id === id)?.keyUrl, preferred: id === pref };
    })
    .sort((a, b) => a.label.localeCompare(b.label));
}

/** Sets or clears the preferred service for stills or for video (null means no preference: any connected service). */
export function chooseProvider(op: MakeOp, id: string | null) {
  if (id !== null && !providersOf(CATALOG, op).some((p) => p.id === id)) throw new Error(`"${id}" doesn't make ${op === "image" ? "stills" : "video"}`);
  updateSettings((s) => {
    const provider = ((s.make ??= {}).provider ??= {});
    if (id === null) delete provider[op];
    else provider[op] = id;
  });
}

/** Local hardware and subscription tools never request a service key. */
const KEYLESS_ROUTES = [...OWN_HARDWARE, ...PLAN_ROUTES];

/** Multimodal reference audio as the tools and studio ask for it (shorthands or explicit stretches). */
export type AudioRefAsk =
  | AudioRef
  | "music"
  | "speech"
  | { kind: "music"; from?: number; to?: number; label?: string }
  | { kind: "speech"; lines?: string[]; from?: number; to?: number; label?: string }
  | { kind: "voice"; cast: string; asset?: string; from?: number; to?: number; label?: string }
  | { kind: "asset"; asset: string; from?: number; to?: number; role?: AudioRefRole; label?: string };

/** Something to make, as the agent's tools and the studio ask for it. */
export type MakeAsk = Partial<Omit<MakeRequest, "op" | "draft" | "start" | "end" | "drive" | "speech" | "clip" | "camera" | "audioRefs" | "videoRefs" | "extend">> & {
  op: MakeOp;
  cut?: string;
  /**
   * For video: finalize a completed 480p draft at 1080p on the same model and provider without re-rolling.
   * Pass `"take"` to finalize the shot's currently showing take, or a draft asset id.
   */
  fromDraft?: string;
  /** A placeholder or generated shot it's for: its length, the cut's shape and its description fill in what's missing, and the takes land on it. */
  shot?: string;
  /** A cast member (or variant: cat/heist) it's a sheet for: the stills join its pictures. */
  sheet?: string;
  /**
   * With `sheet`: which kind of cast sheet or set angle to make ("portrait", "face-sheet", "outfit-sheet", "sheet",
   * "voice-sheet", "prop-scale", or for sets: "set-hero", "set-cutaway", "set-view", "set-tour").
   */
  sheetKind?: SheetKind;
  /** With `sheet` on a set (`kind: "place"`): which named camera view id to generate (e.g. "master", "desk-reverse"). */
  view?: string;
  /**
   * With `sheet`, for a character: a head-and-shoulders portrait instead (shorthand for `sheetKind: "portrait"`).
   */
  portrait?: boolean;
  /**
   * With `sheet` and `sheetKind: "face-sheet"` (or `"sheet"`): whether to anchor on the look's chosen portrait first
   * (default true). Pass false to generate directly from the character's raw face photos instead (helpful when the
   * chosen portrait is costumed, stylized, or drifted from the real reference photos).
   */
  usePortrait?: boolean;
  /** Optional override for how decoupled character face + outfit ingredients are packaged for the model. */
  castPack?: CastPackStrategy;
  /**
   * When true, keep auto-attaching @mentioned cast sheets alongside any manual `refs` (e.g. an opening board still
   * plus character turnarounds in References mode) or alongside a locked `start` frame on models that support both
   * (Kling 4.0).
   */
  includeCastRefs?: boolean;
  /** Cast and sets in it beyond the ones the prompt names. */
  cast?: string[];
  /** Asset id of the picture a clip starts from, or "board": the shot's chosen still. */
  start?: string;
  /** Asset id of the picture a clip ends on. Without it, a generated shot whose clips ended on a frame ends on it again; null for none. */
  end?: string | null;
  /**
   * For a clip that copies movement: the clip to follow, from a second of it (default 0) to another (default the shot's
   * length later). Without it, a generated shot's clips follow what its takes followed before; null for none.
   */
  drive?: { asset: string; from?: number; to?: number } | null;
  /**
   * For a clip that lip-syncs: what it says. The cut's voice lines heard while the shot plays (`lines`, or by default
   * the ones said by the cast in it, else all of them), or a stretch of a file's sound (`asset`, from a second of it,
   * default 0, to another, default the shot's length later). Without it, a generated shot whose takes said something
   * says it again, and a clip to change (`clip`) says the shot's lines; null for none.
   */
  speech?: { lines?: string[]; asset?: string; from?: number; to?: number } | null;
  /**
   * For a clip that lip-syncs by changing the mouths in a clip rather than making the start picture talk: "take", the
   * clip the shot shows (where the shot plays it), or a clip from a second of it to another.
   */
  clip?: "take" | { asset: string; from?: number; to?: number };
  /**
   * For a clip that keeps another's camera (its move, its framing, where its cuts fall): "blockout" (or `{ blockout: true }`)
   * follows this shot's own 3D blockout (`shot.blockout`), a legacy `{ cut }` follows a cut stretch, or `{ asset }` follows
   * a stretch of a clip. The take is as long as the stretch. A picture to start from goes as a reference instead, and there's
   * no end frame. Without it, a generated shot whose takes kept a camera keeps it again unless this take copies movement or
   * lip-syncs instead; null for none.
   */
  camera?: "blockout" | { blockout: true; mode?: "video" | "sheet" } | { cut: string; shots?: string[]; mode?: "video" | "sheet" } | { asset: string; from?: number; to?: number } | null;
  /** Conditioning role of the reference video (defaults to "blockout" for cuts and "clip" for assets). */
  cameraKind?: CameraKind;
  /** Local pre-processed conditioning video file sent in place of the raw asset stretch. */
  cameraFile?: string;
  /**
   * Multimodal reference audio clips sent on reference-to-video (MAGI-2, Seedance 2.5, Wan 3.0, MiniMax H3 on Runway).
   * Combines with reference pictures and 3D camera blockouts; any start frame is promoted to a reference picture.
   * Without it, a generated shot whose takes used audioRefs keeps them unless this take copies movement or lip-syncs; null for none.
   */
  audioRefs?: AudioRefAsk[] | null;
  /** Additional multimodal reference videos (speaking character voiceSheets, prop scale clips, set walkthrough tours, voice MP4s). Pass null to clear inherited videoRefs. */
  videoRefs?: (VideoRef | { kind: "cast-video"; cast: string; asset?: string } | { kind: "prop-scale"; cast: string; asset?: string } | { kind: "set-tour"; cast: string; asset?: string })[] | null;
  /** Seamlessly extend an existing video clip from its final frame and trailing momentum (`"take"` uses the shot's current clip). */
  extend?: { asset: string; from?: number; to?: number; mode?: ExtendMode } | null;
  /** True when intentionally generating a multi-shot 12–30s sequence (skips single-continuous-shot advice). */
  multiShot?: boolean;
  /** True when supplying a complete structured prompt (Shotcaller/Magicut) without inline @cast prose expansion. */
  rawPrompt?: boolean;
  /** Save the finished clip as a version of an existing clip stretch (relight, swap, reangle, etc.). */
  versionOf?: MakeJob["versionOf"];
  model?: string;
};

/** A request in full, with what goes to the model: the prompt with its cast described, and the cast it names. */
export type FullRequest = MakeRequest & {
  sent: string;
  cast: string[];
  /** For a clip: the characters it's about that its pictures aren't known to show, by name (missingFromFrames). */
  absent?: string[];
  /** For a still editing a prior generated still: how many sequential edits deep it is and its original root asset id. */
  editDepth?: number;
  rootAsset?: string;
  /** Resolved conditioning kind for `camera` (e.g. "extend", "reangle", "relight"). */
  cameraKind?: CameraKind;
};

/** Resolves which kind of cast reference still or video a `sheet` request asks for. */
function effectiveSheetKind(member: CastMember, ask: Pick<MakeAsk, "sheetKind" | "portrait" | "view" | "op">): SheetKind {
  if (ask.sheetKind) return ask.sheetKind;
  if (ask.portrait) return "portrait";
  if (member.kind === "wardrobe") return "outfit-sheet";
  if (member.kind === "place") {
    if (ask.op === "video") return "set-tour";
    if (ask.view) return "set-view";
  }
  return "sheet";
}

const isSetSheetKind = (k: SheetKind | undefined): k is "set-hero" | "set-cutaway" | "set-view" | "set-tour" =>
  k === "set-hero" || k === "set-cutaway" || k === "set-view" || k === "set-tour";

/** Builds spatial, light-inverted prompts for multi-angle set generation (`set-hero`, `set-cutaway`, `set-view`, `set-tour`). */
function setSheetPrompt(
  member: CastMember,
  sheetKey: string,
  style: string | undefined,
  kind: "set-hero" | "set-cutaway" | "set-view" | "set-tour",
  variant?: NonNullable<CastMember["variants"]>[number],
  view?: ResolvedSetView,
): string {
  const styleTail = style ? ` In the style of @${style}.` : "";
  const isRedress = !!variant && variant.setMode === "redress";
  const surfaces = isRedress ? undefined : member.spatial?.surfaces?.trim();
  const zones = isRedress ? undefined : member.spatial?.zones;
  const lightNote = isRedress ? undefined : member.spatial?.light?.trim();

  if (kind === "set-tour") {
    const tourParts = [
      `Slow, steady, continuous architectural camera walkthrough smoothly panning and gliding across the empty @${sheetKey} to reveal adjacent walls, openings, furniture and room layout seamlessly.`,
      surfaces ? `Consistent architectural materials throughout: ${surfaces}.` : undefined,
      lightNote ? `Locked exposure and lighting: ${lightNote}.` : undefined,
      variant?.about?.trim() ? `Look, dressing and lighting throughout: ${variant.about.trim()}.` : undefined,
      "Empty of people, smooth cinematic gimbal motion, no sudden cuts, no morphing furniture, no text or labels.",
    ].filter(Boolean);
    return `${tourParts.join(" ")}${styleTail}`.trim();
  }

  if (kind === "set-cutaway") {
    const zoneList = zones
      ? (["north", "east", "south", "west", "center"] as const)
          .filter((z) => zones[z]?.trim())
          .map((z) => `${z}: ${zones[z]!.trim()}`)
          .join("; ")
      : "";
    const parts = [
      `An elevated three-quarter isometric open-top architectural cutaway photograph of @${sheetKey} with the ceiling and two camera-facing walls cleanly removed so the entire room floorplan and all furniture placements are clearly visible at once.`,
      isRedress && variant.about?.trim() ? `Re-dressed room aesthetic, furniture and finishes: ${variant.about.trim()}.` : undefined,
      surfaces ? `Exact materials and palette: ${surfaces}.` : undefined,
      zoneList ? `Complete spatial layout: ${zoneList}.` : undefined,
      "Even architectural daylight so every wall and corner reads clearly, empty of people, clean studio backdrop outside the cutaway walls, strictly NO text, NO labels, NO room numbers, NO measurements and NO arrows.",
    ].filter(Boolean);
    return `${parts.join(" ")}${styleTail}`.trim();
  }

  // Redress / era-transformation variant (e.g. 90s office -> modern office): preserve ONLY the architectural room shell
  // & camera geometry while completely replacing furniture, hardware, decor, finishes, and lighting.
  if (isRedress) {
    const diff = variant.about?.trim() || "the re-imagined room style, furniture, decor and lighting";
    const angleDesc = view?.label ? ` (${view.label})` : "";
    const isMaster = kind === "set-hero" || !!view?.anchor;
    const parts = isMaster
      ? [
          `A complete era and decor transformation of @${sheetKey}${angleDesc}: ${diff}.`,
          "Keep ONLY the architectural room shell and camera geometry (exact wall layout, window opening position, doorway position, floor bounds, camera height, framing and focal length) so it aligns seamlessly for a before-and-after room transformation.",
          "Completely REPLACE all dated furniture, hardware, clutter, wall finishes, decor and dim lighting from the base era with the new furniture, decor, surfaces and lighting described above — do NOT retain outdated items from the base photo.",
          view?.lightSide ? describeLightSide(view.lightSide) : undefined,
          "One single seamless eye-level photograph of the empty room, no people, no text or labels, no split panels, no matte-grey clay blocks or wireframe lines.",
        ]
      : [
          `A single eye-level photograph of @${sheetKey} from a specific camera angle — ${view?.label ?? "alternate angle"}${view?.about?.trim() ? `: ${view.about.trim()}` : ""}.`,
          `Transformed room style, furniture, decor and lighting: ${diff}.`,
          "Match the exact new furniture designs, surfaces, color palette and lighting established in the transformed master view, while keeping the exact room shell, openings and camera perspective for this angle — do NOT copy dated objects or dim lighting from the earlier era.",
          view?.lightSide ? describeLightSide(view.lightSide) : undefined,
          "One single seamless eye-level photograph of the empty room, no people, no text or labels, no split panels, no matte-grey clay blocks or wireframe lines.",
        ];
    return `${parts.filter(Boolean).join(" ")}${styleTail}`.trim();
  }

  const isVariantRelight = !!variant && !!view?.baseAsset;
  if (isVariantRelight) {
    const diff = variant.about?.trim() || "the updated lighting and state";
    const angleDesc = view?.label ? ` (${view.label})` : "";
    const parts = [
      `The exact same camera angle and framing of @${sheetKey}${angleDesc} in a new state/lighting: ${diff}.`,
      "Preserve the exact room geometry, camera position, focal length, walls, openings, furniture placement, and every object on surfaces pixel-for-pixel from the base angle — change ONLY the lighting, atmosphere, time of day, and state described above.",
      "One single seamless eye-level photograph of the empty room, no people, no text or labels, no split panels.",
    ];
    return `${parts.join(" ")}${styleTail}`.trim();
  }

  const facing = view?.facing;
  const vis = visibleZonesForFacing(zones, facing);
  const visibleParts = [
    vis.ahead ? `Ahead in frame: ${vis.ahead}` : undefined,
    vis.left ? `To camera-left: ${vis.left}` : undefined,
    vis.right ? `To camera-right: ${vis.right}` : undefined,
    vis.center ? `Center foreground/midground: ${vis.center}` : undefined,
  ].filter(Boolean);

  const lead =
    kind === "set-hero"
      ? `A wide establishing eye-level photograph of @${sheetKey}${view?.label ? ` (${view.label})` : ""}: ${view?.about?.trim() || "wide three-quarter corner view showing two primary walls, floor, ceiling, key furniture and main light motivation clearly"}.`
      : `A single eye-level photograph of @${sheetKey} from a specific camera angle — ${view?.label ?? "alternate angle"}${view?.about?.trim() ? `: ${view.about.trim()}` : ""}.`;

  const parts = [
    lead,
    surfaces ? `Architectural materials & palette (keep identical across every angle): ${surfaces}.` : undefined,
    visibleParts.length ? `${visibleParts.join(". ")}.` : undefined,
    vis.behind ? `Behind the camera (NOT visible in this frame — do not place these elements on the walls ahead): ${vis.behind}.` : undefined,
    view?.lightSide ? describeLightSide(view.lightSide, lightNote) : lightNote ? `Lighting motivation: ${lightNote}.` : undefined,
    "Empty of people, realistic natural camera perspective, strictly one single seamless frame (no text, no labels, no split panels, no cutaway edges, no matte-grey clay blocks or wireframe lines).",
  ].filter(Boolean);
  return `${parts.join(" ")}${styleTail}`.trim();
}

/**
 * Resolves star-topology reference pictures (and explicit numbered role instructions) for a set generation request:
 * - `set-hero`: uses the view's 3D clay `guide` when present (or base anchor on a state variant, or raw `seen` photos).
 * - `set-cutaway`: anchors on the settled hero/master view (plus optional style).
 * - `set-view` (plain): star topology `[heroAnchor, view.guide, cutaway]` (depth 1 — never chained angle→angle→angle!).
 * - `set-view` (relight variant): 1:1 relight `[baseViewAsset, variantHeroAsset]` keeping every object pixel-locked.
 * - `set-view` (redress variant): master transforms `[baseHero, masterGuide]` locking room shell; secondary angles use
 *   `[variantHero, view.guide]` (zero old-era visual bleed!) or `[variantHero, baseViewAsset]` when no 3D clay guide exists.
 */
function setLookRefs(
  project: Project,
  member: CastMember,
  variant: NonNullable<CastMember["variants"]>[number] | undefined,
  kind: "set-hero" | "set-cutaway" | "set-view" | "set-tour",
  view: ResolvedSetView | undefined,
  pictures: number,
  styled: string | undefined,
): { refs: string[]; start?: string; words: string } {
  const isImg = (id: string | undefined): id is string => !!id && project.assets.some((a) => a.id === id && a.kind === "image");
  const stylePic = styled ? project.cast?.find((m) => m.id === styled)?.images?.[0] : undefined;
  const who = member.name || member.id;
  const isRedress = !!variant && variant.setMode === "redress";
  const baseHero = setAnchorAsset(member);
  const variantHero = variant ? resolveSetViews(member, variant).find((v) => v.anchor && !v.inherited && v.asset)?.asset : undefined;
  const variantCutaway = variant?.cutaway && isImg(variant.cutaway) ? variant.cutaway : undefined;
  const cutaway = variantCutaway ?? (!isRedress && isImg(member.cutaway) ? member.cutaway : undefined);
  const guide = isImg(view?.guide) ? view!.guide : undefined;

  if (kind === "set-tour") {
    const hero = (variant ? variantHero ?? baseHero : baseHero) ?? (member.seen ?? []).map((s) => s.asset).find(isImg);
    return {
      refs: [],
      ...(hero ? { start: hero } : {}),
      words: "",
    };
  }

  const slots: { asset: string; desc: string }[] = [];
  const push = (asset: string | undefined, desc: string) => {
    if (!isImg(asset) || slots.some((s) => s.asset === asset)) return;
    slots.push({ asset, desc });
  };

  if (kind === "set-cutaway") {
    const anchor = variant ? variantHero ?? baseHero : baseHero;
    push(anchor, `is the approved establishing view of ${who}: match its exact flooring, wall paint, trim, window design, furniture styles, colors and materials inside the cutaway`);
    if (!slots.length) {
      for (const p of (member.seen ?? []).map((s) => s.asset).filter(isImg).slice(0, Math.max(1, pictures - (stylePic ? 1 : 0)))) {
        push(p, `is a photo of ${who}: reproduce its layout, furniture and materials faithfully`);
      }
    }
  } else if (isRedress) {
    const isMaster = kind === "set-hero" || !!view?.anchor;
    if (isMaster) {
      // Transform master from the base era's master (locking exact camera & room shell for A->B transition!) + optional 3D clay guide.
      const shellBase = (view?.baseAsset && isImg(view.baseAsset) ? view.baseAsset : undefined) ?? baseHero;
      push(
        shellBase,
        `is the base-era master view of ${who}: keep ONLY its architectural shell (walls, window opening, door, floor bounds, camera position, framing and focal length) so before-and-after shots align seamlessly, while completely replacing its dated furniture, hardware, decor, finishes and lighting`,
      );
      if (guide) {
        push(
          guide,
          `is the neutral 3D greybox layout guide confirming the exact wall openings, camera perspective and furniture zones for ${who} (never draw matte-grey clay or wireframe lines)`,
        );
      }
    } else {
      // Secondary redressed angles: anchor on the settled transformed master + era-neutral 3D clay guide (zero old-era visual clutter!).
      if (variantHero) {
        push(
          variantHero,
          `is the settled transformed master view of ${who}: match its exact new furniture designs, hardware, surfaces, wall finishes, color palette and lighting — NOT its camera angle`,
        );
      }
      if (guide) {
        push(
          guide,
          `is the neutral 3D greybox camera layout guide for this exact camera angle: follow its exact camera position, focal length, perspective, wall openings and furniture placement zones faithfully, dressed entirely in the new look from ${variantHero ? "Image 1" : "the prompt"}`,
        );
      } else if (view?.baseAsset && isImg(view.baseAsset)) {
        push(
          view.baseAsset,
          `shows this exact camera angle and architectural shell from the earlier era: match ONLY its camera position, framing, walls, window and doorway placement, completely replacing every outdated object, finish and dim light with the new look from ${variantHero ? "Image 1" : "the prompt"}`,
        );
      }
      if (variantCutaway) {
        push(variantCutaway, `is the transformed cutaway floorplan of ${who} showing where every wall and furniture piece sits`);
      }
    }
  } else if (variant && view?.baseAsset && isImg(view.baseAsset)) {
    // 1:1 state variant relight: pixel-lock geometry to the base view, and match lighting mood to the variant's hero when settled.
    push(view.baseAsset, `is this exact camera angle of ${who} in its base state: preserve every wall, window, door, furniture piece and object in the exact same position and framing, changing ONLY the lighting and state`);
    if (variantHero && variantHero !== view.baseAsset && !view.anchor) {
      push(variantHero, `shows the settled lighting mood, color temperature and atmosphere for this variant of ${who} from another angle — match its lighting character closely`);
    }
  } else if (kind === "set-hero") {
    if (guide) {
      push(guide, `is a 3D greybox camera layout guide for ${who}: follow its exact room proportions, wall openings (windows/doors), furniture placement and camera perspective faithfully, replacing all matte-grey geometry and wireframe lines with realistic materials, surfaces and natural lighting`);
    } else if (variant && baseHero) {
      push(baseHero, `is the base establishing view of ${who}: keep its exact architecture, camera framing, furniture placement and props, changing only the lighting and state for this look`);
    } else {
      const photos = (member.seen ?? []).map((s) => s.asset).filter(isImg).slice(0, Math.max(1, pictures - (stylePic ? 1 : 0)));
      for (const p of photos) {
        push(p, `is a reference photo of ${who}: match its architecture, layout, colors and details`);
      }
    }
  } else {
    // set-view on plain look: strict Star Topology [heroAnchor, 3D clay guide, dollhouse cutaway].
    const hero = baseHero && baseHero !== view?.asset ? baseHero : baseHero;
    if (hero && !view?.anchor) {
      push(hero, `is the master establishing view of ${who}: match its exact architectural materials, flooring, wall color, trim, furniture designs, palette and photographic look — NOT its camera angle`);
    }
    if (guide) {
      push(guide, `is a 3D greybox camera layout guide for this exact camera angle: follow its exact camera position, focal length, perspective, wall openings and furniture placement faithfully, replacing all matte-grey blocks and wireframe lines with realistic materials and details from ${hero && !view?.anchor ? "Image 1" : "the prompt"}`);
    }
    if (cutaway) {
      push(cutaway, `is the open-top cutaway floorplan of ${who}: follow where every wall, window, doorway and furniture piece sits spatially relative to the rest of the room (never draw a cutaway border or top-down view)`);
    }
    if (!slots.length) {
      for (const p of (member.seen ?? []).map((s) => s.asset).filter(isImg).slice(0, Math.max(1, pictures - (stylePic ? 1 : 0)))) {
        push(p, `is a reference photo of ${who}: match its layout, materials and atmosphere`);
      }
    }
  }

  const maxSlots = Math.max(1, pictures - (stylePic ? 1 : 0));
  const picked = slots.slice(0, maxSlots);
  if (stylePic && isImg(stylePic) && picked.length < pictures && !picked.some((s) => s.asset === stylePic)) {
    picked.push({ asset: stylePic, desc: "shows the visual style to draw it in, not who or what is in it" });
  }
  const refs = picked.map((s) => s.asset);
  const words = picked.length
    ? `Reference pictures, in order: ${picked.map((s, i) => `Image ${i + 1} ${s.desc}`).join("; ")}.`
    : "";
  return { refs, words };
}

/**
 * The prompt a cast sheet is made from when none is given: clean views of one cast member, to give models later, in
 * its style (its own, else the look's). Without a style, a photograph, said in so many words: "reference sheet" alone
 * gets a drawing, and the boards made from a drawn sheet come out drawn too.
 *
 * - `"portrait"`: head-and-shoulders frontal shot to lock likeness first.
 * - `"face-sheet"`: 360° symmetrical 3×2 six-panel face turnaround (profiles, front, 3/4 views, back of head) on
 *   neutral mid-gray — bare neck/shoulders unless `headwear === "face"`.
 * - `"outfit-sheet"`: headless (or ghost-mannequin when `headwear === "ghost"`) full-body front + back turnaround on
 *   neutral mid-gray, with zero real-person face in frame.
 * - `"sheet"`: legacy 3-panel combined character sheet (close-up face, front body cropped at neck, back view).
 */
const FLAT_BG =
  "a solid, uniformly flat 18% neutral mid-gray color field (zero gradient, zero studio cyclorama falloff, zero corner vignette, zero horizon line, zero floor plane, and zero cast shadow of any kind)";
const FLAT_LIGHT =
  "Relit completely from scratch with flat, shadowless, directionless neutral 5500K daylight illumination — zero ambient environment bounce, zero color bleed from any reference photo, zero dramatic key or rim shadows, and true natural colors";
const ORTHO_CAM = "camera dead-on at 0-degree elevation with zero tilt, zero lens perspective distortion, and true orthographic alignment";

function styleSheetGuard(style: string, extra = ""): string {
  const detail = extra ? ` ${extra}` : "";
  return `in the style of @${style} (apply only the rendering medium and surface craft of @${style}; keep ${FLAT_BG}, flat shadowless lighting, zero background scenery, and zero color bleed from @${style}${detail})`;
}

function sheetPrompt(
  member: CastMember,
  id: string,
  style: string | undefined,
  kind: SheetKind,
  variant?: NonNullable<CastMember["variants"]>[number],
  allCast?: CastMember[],
  view?: ResolvedSetView,
): string {
  if (member.kind === "style") return `A single still that shows the look of @${id}.`;
  if (member.kind === "place") {
    if (isSetSheetKind(kind)) return setSheetPrompt(member, id, style, kind, variant, view);
    return style
      ? `A wide establishing view of @${id}, empty of people, nothing else in the picture and no text or labels, in the style of @${style}.`
      : `A wide establishing photograph of @${id} in even daylight, empty of people, nothing else in the picture and no text or labels.`;
  }
  if (member.kind === "prop") {
    const scaleNote = member.realSize ? ` Real-world scale: ${member.realSize}.` : "";
    const views = `front, three-quarter, side, and back orthographic views arranged cleanly side by side on ${FLAT_BG}, ${ORTHO_CAM}, consistent scale and surface wear across every view.${scaleNote}`;
    return style
      ? `A reference sheet of @${id}: ${views} Nothing else in the picture and no text or labels, ${styleSheetGuard(style)}.`
      : `A photographic reference sheet of @${id}: ${views} ${FLAT_LIGHT}, realistic and photographed rather than drawn, nothing else in the picture and no text or labels.`;
  }

  if (member.kind === "character" && (member.nonHuman || member.masked)) {
    if (member.masked) {
      if (kind === "portrait") {
        return style
          ? `A clean full-figure hero study of @${id} from a three-quarter front angle on ${FLAT_BG}, ${ORTHO_CAM}, full headroom and footroom, showing the complete masked and hooded figure, costume, garments, proportions, colors and textures clearly with the face fully concealed behind the mask or headwear (no unmasked human face), nothing else in the picture and no text or labels, ${styleSheetGuard(style)}.`
          : `A photographic full-figure hero study of @${id} from a three-quarter front angle on ${FLAT_BG}, ${ORTHO_CAM}, full headroom and footroom, showing the complete masked and hooded figure, costume, garments, proportions, colors and textures clearly with the face fully concealed behind the mask or headwear (no unmasked human face). ${FLAT_LIGHT}, realistic and photographed rather than drawn, nothing else in the picture and no text or labels.`;
      }
      const views =
        `arranged cleanly side by side on ${FLAT_BG}, ${ORTHO_CAM}, full headroom and footroom: front view, three-quarter view, side profile, and back view at identical scale, keeping identical masked headwear, costume, garments, proportions, silhouette, colors and textures across every view with the face completely concealed (no unmasked human face)`;
      return style
        ? `A multi-angle full-body character turnaround sheet of @${id}, ${views}. Nothing else in the picture and no text or labels, ${styleSheetGuard(style)}.`
        : `A photographic multi-angle full-body character turnaround sheet of @${id}, ${views}. ${FLAT_LIGHT}, realistic and photographed rather than drawn, nothing else in the picture and no text or labels.`;
    }
    if (kind === "portrait") {
      return style
        ? `A clean full-figure hero study of @${id} from a three-quarter front angle on ${FLAT_BG}, ${ORTHO_CAM}, full headroom and footroom, showing full proportions, markings, colors and details clearly, nothing else in the picture and no text or labels, ${styleSheetGuard(style)}.`
        : `A photographic full-figure hero study of @${id} from a three-quarter front angle on ${FLAT_BG}, ${ORTHO_CAM}, full headroom and footroom, showing full proportions, markings, colors and details clearly. ${FLAT_LIGHT}, realistic and photographed rather than drawn, nothing else in the picture and no text or labels.`;
    }
    const views =
      `arranged cleanly side by side on ${FLAT_BG}, ${ORTHO_CAM}, full headroom and footroom: front view, three-quarter view, side profile, and back view at identical scale, keeping identical proportions, silhouette, markings, colors and details across every view`;
    return style
      ? `A multi-angle full-body character turnaround sheet of @${id}, ${views}. Nothing else in the picture and no text or labels, ${styleSheetGuard(style)}.`
      : `A photographic multi-angle full-body character turnaround sheet of @${id}, ${views}. ${FLAT_LIGHT}, realistic and photographed rather than drawn, nothing else in the picture and no text or labels.`;
  }

  const linkedWardrobe = member.kind === "character" ? resolveWardrobe(variant?.outfit ?? member.outfit, allCast) : undefined;
  const headwear: HeadwearMode | undefined = variant?.headwear ?? member.headwear ?? linkedWardrobe?.headwear;
  const headlessCut: HeadlessCutMode =
    variant?.headlessCut ?? member.headlessCut ?? linkedWardrobe?.variant?.headlessCut ?? linkedWardrobe?.member.headlessCut ?? "hollow-collar";

  if (kind === "outfit-sheet" || member.kind === "wardrobe") {
    const linkedAbout = linkedWardrobe?.about;
    const outfitDesc =
      member.kind === "wardrobe"
        ? [member.about, member.wears, variant?.about].filter(Boolean).join("; ")
        : [member.wears, linkedAbout, variant?.about].filter(Boolean).join("; ");
    const subject = outfitDesc ? `the outfit (${outfitDesc})` : `the outfit for ${member.name || member.id}`;
    const headClause =
      headwear === "ghost"
        ? "The costume includes its headwear (hat, hood, veil, helmet or mask) floating in position above the collar over an empty neutral-gray void — completely faceless with no head, no neck, no hair, no mannequin and no skin inside."
        : headlessCut === "neck-cut"
          ? "Completely headless: cleanly cropped horizontally across the bare neck below the jawline against the solid 18% neutral mid-gray background so open necklines, collarbones, and straps drape naturally — zero chin, zero jaw, zero head, zero face, zero hair draping over the collar or shoulders (hair belongs on the face sheet, never the outfit), and zero mannequin head stub."
          : "Completely headless: the collar ends cleanly at an empty hollow neckline with only the solid 18% neutral mid-gray background above it — no head, no neck, no face, no hair draping over the collar or shoulders (hair belongs on the face sheet, never the outfit), no mannequin head stub and no skin.";
    const noBodyParts =
      headlessCut === "neck-cut"
        ? "Garments holding their natural 3D volume with full headroom and footroom — NO visible mannequin, NO dummy, NO gray plastic or clay body form, NO hands, NO wrists, NO fingers, and NO body parts beyond the cropped bare neckline and collarbone area (the sleeves end cleanly at empty hollow open cuffs against the neutral mid-gray background, with no hands or gloves unless gloves are explicitly described)."
        : "Hollow garments holding their natural 3D volume with empty air inside and full headroom and footroom — NO visible mannequin, NO dummy, NO gray plastic or clay body form, NO hands, NO wrists, NO fingers, NO skin, and NO body parts of any kind (the sleeves end cleanly at empty hollow open cuffs against the neutral mid-gray background, with no hands or gloves unless gloves are explicitly described).";
    const layout = `a two-panel turnaround sheet arranged side by side against ${FLAT_BG}, ${ORTHO_CAM}: left panel shows a full-body frontal view in a neutral standing pose; right panel shows a full-body rear view (back profile) at identical scale in the identical neutral standing pose. ${headClause} ${noBodyParts}`;
    return style
      ? `An outfit turnaround sheet of ${subject}: ${layout} Nothing else in the picture and no text or labels, ${styleSheetGuard(style, "and never a person or face from it")}.`
      : `A photographic outfit turnaround sheet of ${subject}: ${layout} ${FLAT_LIGHT}, realistic fabric weight and textures, photographed rather than drawn, nothing else in the picture and no text or labels.`;
  }

  if (kind === "face-sheet") {
    const faceWear =
      headwear === "face"
        ? ", keeping anything worn directly on the head or face consistently across every angle"
        : ", bare neck and shoulders with no clothes or headwear — preserve their exact natural hair (full headroom above the crown with no top-of-head cropping) and any natural facial hair (keep any beard, goatee, mustache or stubble exactly as shown in the reference photos, without shaving or adding facial hair)";
    const grid = `presented as a single, perfectly symmetrical 3x2 grid (three columns, two rows) of six identical-sized head-and-shoulders panels separated by thin clean dark gutter lines against ${FLAT_BG}, ${ORTHO_CAM}, neutral relaxed expression, generous headroom above the hair, exact consistent skin tone across face, neck, and shoulders${faceWear}. Top row left: full left side profile; top row middle: direct frontal view facing the camera; top row right: full right side profile; bottom row left: left three-quarter view; bottom row middle: direct back of head view; bottom row right: right three-quarter view. Identical facial likeness, natural hair, natural facial hair, skin texture, features and proportions across all six panels`;
    return style
      ? `A 360-degree multi-panel character face study of @${id}, ${grid}. Nothing else in the picture and no text or labels, ${styleSheetGuard(style, "and keep bare neck/shoulders with zero clothing from it")}.`
      : `A hyper-realistic multi-panel photographic character face study of @${id}, ${grid}. ${FLAT_LIGHT}, realistic and photographed rather than drawn, nothing else in the picture and no text or labels.`;
  }

  if (kind === "portrait") {
    if (headwear === "none" || headwear === "ghost") {
      return style
        ? `A head-and-shoulders portrait of @${id} facing the camera with a neutral relaxed expression, ${ORTHO_CAM}, full headroom above the hair, exact consistent skin tone across face, neck, and shoulders, bare neck and shoulders, no hat or costume on the head, preserving their exact natural hair and any natural facial hair shown in the reference photos, on ${FLAT_BG}, nothing else in the picture and no text or labels, ${styleSheetGuard(style, "and keep bare shoulders with zero clothing from it")}.`
        : `A photographic head-and-shoulders portrait of @${id} facing the camera with a neutral relaxed expression, ${ORTHO_CAM}, full headroom above the hair, exact consistent skin tone across face, neck, and shoulders, bare neck and shoulders, no hat or costume on the head, preserving their exact natural hair and any natural facial hair shown in the reference photos, on ${FLAT_BG}. ${FLAT_LIGHT}, realistic and photographed rather than drawn, nothing else in the picture and no text or labels.`;
    }
    return style
      ? `A head-and-shoulders portrait of @${id} facing the camera, with anything worn on the head or face, ${ORTHO_CAM}, full headroom above the hair, on ${FLAT_BG}, nothing else in the picture and no text or labels, ${styleSheetGuard(style)}.`
      : `A photographic head-and-shoulders portrait of @${id} facing the camera, with anything worn on the head or face, ${ORTHO_CAM}, full headroom above the hair, on ${FLAT_BG}. ${FLAT_LIGHT}, realistic and photographed rather than drawn, nothing else in the picture and no text or labels.`;
  }

  const panels =
    `in three panels side by side on ${FLAT_BG}, ${ORTHO_CAM}: a close-up of the head and face with full headroom and anything worn on them; a full-length front view cropped at the neck so the face shows only once; and a full-length back view at identical scale`;
  return style
    ? `A reference sheet of @${id} ${panels}. Nothing else in the picture and no text or labels, ${styleSheetGuard(style)}.`
    : `A photographic reference sheet of @${id} ${panels}. ${FLAT_LIGHT}, realistic and photographed rather than drawn, nothing else in the picture and no text or labels.`;
}

/** A character's or prop's own photos (brought in, recorded, or a still from their footage), not anything made of them. */
function ownPhotos(project: Project, member: CastMember): string[] {
  const ids = [...new Set([...(member.images ?? []), ...(member.kept ?? []), ...(member.seen ?? []).map((s) => s.asset)])];
  return ids.filter((id) => {
    const a = project.assets.find((x) => x.id === id);
    return a?.kind === "image" && !a.cutout && ["import", "capture", "recorded", undefined].includes(a.provenance?.source);
  });
}

/**
 * What a character's or wardrobe's portrait, 360° face sheet, outfit turnaround, or combined sheet is made from, in
 * order, and the words that say which picture is which.
 */
function lookRefs(
  project: Project,
  member: CastMember,
  variantId: string | undefined,
  kind: SheetKind,
  pictures: number,
  styled: string | undefined,
  usePortrait = true,
): { refs: string[]; words: string } {
  const variant = variantId ? member.variants?.find((v) => v.id === variantId) : undefined;
  const look = variant ?? member;
  const asset = (id: string | undefined) => (id ? project.assets.find((a) => a.id === id && a.kind === "image") : undefined);
  const stylePic = styled ? project.cast?.find((m) => m.id === styled)?.images?.[0] : undefined;
  const who = member.name || member.id;

  if (member.kind === "character" && (member.nonHuman || member.masked)) {
    const portrait = kind === "portrait";
    const settled = variant ? [member.sheet, member.portrait, ...(member.images ?? [])].find(asset) : undefined;
    const anchor = portrait ? (variant ? settled : undefined) : [look.portrait, settled].find(asset);
    const extras = (look.faces ?? (variant ? [] : ownPhotos(project, member))).filter((id) => asset(id) && id !== anchor);
    const maxRefs = Math.max(1, pictures - (stylePic ? 1 : 0));
    const refs = [...(anchor ? [anchor] : []), ...extras].slice(0, maxRefs);
    const withStyle = !!stylePic && refs.length < pictures;
    const words: string[] = [];
    if (anchor) {
      const role = [look.sheet, member.sheet].includes(anchor) ? "turnaround sheet" : "hero still";
      if (refs.length > 1) {
        words.push(
          `The first reference picture is ${who}'s chosen ${role}, and the next ${refs.length - 1 === 1 ? "picture is another photo" : `${refs.length - 1} pictures are additional photos`} of ${who}: keep ${who}'s exact proportions, silhouette, markings, colors and details across every view.`,
        );
      } else {
        words.push(`The first reference picture is ${who}'s chosen ${role}: keep ${who}'s exact proportions, silhouette, markings, colors and details across every view.`);
      }
    } else if (refs.length) {
      words.push(`The reference photos show ${who}: keep ${who}'s exact proportions, silhouette, markings, colors and details across every view.`);
    }
    if (withStyle) words.push("The last reference picture shows the style to draw it in, not who or what it is.");
    return { refs: [...refs, ...(withStyle ? [stylePic!] : [])], words: words.join(" ") };
  }

  if (kind === "outfit-sheet" || member.kind === "wardrobe") {
    // Outfit turnarounds NEVER pull in face photos: clean garments only (and for variants, edit directly from the base outfitSheet!).
    const baseOutfit = variant ? [member.outfitSheet, member.sheet].find(asset) : undefined;
    const rawWardrobe = (
      variant
        ? (variant.wardrobe?.length ? variant.wardrobe : baseOutfit ? [] : (member.wardrobe ?? []))
        : (member.wardrobe?.length ? member.wardrobe : member.kind === "wardrobe" ? ownPhotos(project, member) : [])
    ).filter(asset);
    const baseList = baseOutfit ? [baseOutfit] : [];
    const room = Math.max(0, pictures - baseList.length - (stylePic ? 1 : 0));
    const w = rawWardrobe.filter((id) => id !== baseOutfit).slice(0, room);
    const withStyle = !!stylePic && baseList.length + w.length < pictures;
    const words: string[] = [];
    if (baseOutfit) {
      words.push("The first reference picture is the base outfit turnaround sheet: keep the exact same garments, seams, silhouette, neutral standing pose and neutral gray background, changing only what is different in this look.");
    }
    if (w.length) {
      words.push(
        `The ${baseOutfit ? "next" : "first"} ${w.length === 1 ? "reference picture shows" : `${w.length} reference pictures show`} the clothes to turn into a clean turnaround: copy the garments, colors, patterns and fit exactly, and take nothing else from ${w.length === 1 ? "it" : "them"}, not a face and not a place.`,
      );
    }
    if (withStyle) words.push("The last reference picture shows the style to draw it in, not who or what it is.");
    return { refs: [...baseList, ...w, ...(withStyle ? [stylePic!] : [])], words: words.join(" ") };
  }

  if (kind === "face-sheet") {
    // 360° face turnaround:
    // - On a variant: edit directly from the plain look's chosen 360° faceSheet (unless the user explicitly selected
    //   different `variant.faces` or anchored on `variant.portrait`). Never silently fall back to raw ownPhotos when
    //   a base faceSheet exists!
    // - On the plain look: anchor on `look.portrait` when `usePortrait !== false`, plus `look.faces ?? ownPhotos`.
    const baseFaceSheet = variant && asset(member.faceSheet) ? member.faceSheet : undefined;
    const settled = variant ? [member.faceSheet, member.portrait, member.sheet, ...(member.images ?? [])].find(asset) : undefined;
    const anchor = variant
      ? usePortrait
        ? [look.portrait, settled].find(asset)
        : look.faces?.length
          ? undefined
          : (baseFaceSheet ?? settled)
      : usePortrait && asset(look.portrait)
        ? look.portrait
        : undefined;
    const extraFaces = (look.faces ?? (variant && anchor ? [] : ownPhotos(project, member))).filter((id) => asset(id) && id !== anchor);
    const maxFaces = Math.max(1, pictures - (stylePic ? 1 : 0));
    const faces = [...(anchor ? [anchor] : []), ...extraFaces].slice(0, maxFaces);
    const withStyle = !!stylePic && faces.length < pictures;
    const words: string[] = [];
    const firstIsBaseFaceSheet = !!variant && !!faces[0] && faces[0] === member.faceSheet;
    if (firstIsBaseFaceSheet) {
      words.push(
        faces.length > 1
          ? `The first reference picture is ${who}'s base 360-degree face sheet, and the next ${faces.length - 1 === 1 ? "picture is another photo" : `${faces.length - 1} pictures are additional photos`} of ${who}: keep the exact same 3x2 grid layout, camera angles, neutral mid-gray studio background, bare neck and shoulders, face, natural hair and natural facial hair across all six panels, changing only what is specified for this look.`
          : `The first reference picture is ${who}'s base 360-degree face sheet: keep the exact same 3x2 grid layout, camera angles, neutral mid-gray studio background, bare neck and shoulders, face, natural hair and natural facial hair across all six panels, changing only what is specified for this look.`,
      );
    } else if (anchor) {
      const role = [look.faceSheet, member.faceSheet].includes(anchor) ? "360-degree face sheet" : [look.portrait, member.portrait].includes(anchor) ? "portrait" : "sheet";
      if (faces.length > 1) {
        words.push(
          `The first reference picture is ${who}'s chosen ${role}, and the next ${faces.length - 1 === 1 ? "picture is another photo" : `${faces.length - 1} pictures are additional photos`} of ${who} from other angles: keep ${who}'s exact face, natural hair, natural facial hair (any beard, goatee, mustache or stubble), skin texture, bone structure and proportions across all six panels.`,
        );
      } else {
        words.push(`The first reference picture is ${who}'s chosen ${role}: keep ${who}'s exact face, natural hair, natural facial hair, skin texture and features across all six panels.`);
      }
    } else if (faces.length) {
      words.push(
        `The reference photos show ${who}: preserve ${who}'s exact face, natural hair, natural facial hair (keep any beard, goatee, mustache or stubble exactly as photographed — do not clean-shave or add facial hair), skin texture, bone structure and proportions across all six panels.`,
      );
    }
    if (withStyle) words.push("The last reference picture shows the style to draw it in, not who or what it is.");
    return { refs: [...faces, ...(withStyle ? [stylePic!] : [])], words: words.join(" ") };
  }

  const portrait = kind === "portrait";
  const headwear: HeadwearMode | undefined = variant?.headwear ?? member.headwear;
  const barePortrait = portrait && (headwear === "none" || headwear === "ghost");
  const settled = variant ? [member.portrait, member.faceSheet, member.sheet, ...(member.images ?? [])].find(asset) : undefined;
  const chosen = portrait || !usePortrait ? undefined : [look.portrait, settled].find(asset);
  const faces = (chosen ? [chosen] : (look.faces ?? (portrait && settled ? [settled] : ownPhotos(project, member)))).filter(asset);
  const wardrobe = barePortrait ? [] : ((variant?.wardrobe?.length ? variant.wardrobe : member.wardrobe) ?? []).filter(asset);
  const w = wardrobe.slice(0, Math.max(0, pictures - 1));
  const f = faces.slice(0, Math.max(1, pictures - w.length - (stylePic ? 1 : 0)));
  const withStyle = !!stylePic && f.length + w.length < pictures;
  const words: string[] = [];
  // Named by its role, not its tags: a photo brought in can be tagged "portrait" for its shape.
  const made = !f[0] ? undefined : [look.portrait, member.portrait].includes(f[0]) ? "portrait" : [look.faceSheet, member.faceSheet].includes(f[0]) ? "360-degree face sheet" : [look.sheet, member.sheet].includes(f[0]) ? "sheet" : undefined;
  if (made) words.push(`The first reference picture is ${who}'s chosen ${made}: keep ${who}'s face, hair and features exactly.`);
  else if (f.length)
    words.push(
      w.length
        ? `The first ${f.length === 1 ? "reference picture shows" : `${f.length} reference pictures show`} ${who}: keep ${who}'s features, markings, colors and shape exactly.`
        : `The reference photos show ${who}: keep ${who}'s features, markings, colors and shape exactly.`,
    );
  if (w.length)
    words.push(
      `The ${f.length ? "next" : "first"} ${w.length === 1 ? "reference picture shows" : `${w.length} show`} the clothes to dress ${who} in: copy the garments, colors, patterns and fit exactly, and take nothing else from ${w.length === 1 ? "it" : "them"}, not a face and not a place.`,
    );
  if (withStyle) words.push("The last reference picture shows the style to draw it in, not who or what it is.");
  return { refs: [...f, ...w, ...(withStyle ? [stylePic!] : [])], words: words.join(" ") };
}

/**
 * The still a shot uses as its board: the take showing when it's a still, else the start frame its clip was made from,
 * else a shot-owned board still in refs/takes, else a non-cast scene still in refs (never a cast face/outfit sheet).
 */
function boardOf(project: Project, shot: Shot | undefined): string | undefined {
  const c = shot?.content;
  if (c?.kind !== "generated") return undefined;
  const isImg = (id: string | undefined) => !!id && project.assets.find((a) => a.id === id)?.kind === "image";
  if (isImg(c.take)) return c.take;
  if (isImg(c.start)) return c.start;
  const castPics = new Set((project.cast ?? []).flatMap((m) => [...lookAssets(m), ...(m.variants ?? []).flatMap(lookAssets)]));
  return (
    c.refs?.find((id) => isImg(id) && c.takes?.includes(id)) ??
    [...(c.takes ?? [])].reverse().find(isImg) ??
    c.refs?.find((id) => isImg(id) && !castPics.has(id))
  );
}

/** Options controlling how `requestFor` packs cast references for a target model. */
export type RequestPackOpts = { pictures?: number; strategy?: CastPackStrategy; videoAutoRefs?: boolean; shared?: number };

/**
 * The request in full. A shot fills in its length (for video), the cut's shape and its description; a sheet, a
 * prompt for clean views of its cast member (portrait, 360° face turnaround, headless outfit turnaround, or combined
 * sheet). Cast named with @ are described in what the model reads, and stills (plus reference-to-video / camera-blockout
 * requests without a start frame) receive their cast pictures packaged for the target model's strategy and ref budget.
 */
export function requestFor(projectId: string, ask: MakeAsk, pack: number | RequestPackOpts = fewestStillRefs(CATALOG)): FullRequest {
  const pictures = typeof pack === "number" ? pack : (pack.pictures ?? fewestStillRefs(CATALOG));
  const strategy: CastPackStrategy = (typeof pack === "number" ? undefined : pack.strategy) ?? ask.castPack ?? "split-360";
  const videoAutoRefs = typeof pack === "number" ? false : !!pack.videoAutoRefs;

  const { project } = loadProject(projectId, ask.cut);
  const shot = ask.shot ? project.shots.find((s) => s.id === ask.shot) : undefined;
  if (ask.shot && !shot) throw new Error(`No shot "${ask.shot}" in this cut`);
  const parsedSheet = ask.sheet ? parseCastKey(ask.sheet) : undefined;
  const castId = parsedSheet?.id ?? "";
  const variantId = parsedSheet?.variant;
  const sheetBase = parsedSheet ? (variantId ? `${castId}/${variantId}` : castId) : undefined;
  const member = ask.sheet ? project.cast?.find((m) => m.id === castId) : undefined;
  if (ask.sheet && (!member || (variantId && !member.variants?.some((v) => v.id === variantId)))) throw new Error(`No cast member "${ask.sheet}"`);
  const askViewId = ask.view ?? parsedSheet?.view;
  const sheetKind = member ? effectiveSheetKind(member, { ...ask, view: askViewId }) : undefined;
  if (member && (sheetKind === "portrait" || sheetKind === "face-sheet" || sheetKind === "voice-sheet") && member.kind !== "character") {
    throw new Error(`A ${sheetKind === "portrait" ? "portrait" : sheetKind === "face-sheet" ? "face sheet" : "voice sheet"} is of a character; @${castId} is a ${member.kind}`);
  }
  if (member && sheetKind === "outfit-sheet" && member.kind !== "character" && member.kind !== "wardrobe") {
    throw new Error(`An outfit sheet is of a character or wardrobe; @${castId} is a ${member.kind}`);
  }
  if (member && sheetKind === "prop-scale" && member.kind !== "prop") {
    throw new Error(`A prop scale video is of a prop; @${castId} is a ${member.kind}`);
  }
  if (member && isSetSheetKind(sheetKind) && member.kind !== "place") {
    throw new Error(`A ${sheetKind} is for a set; @${castId} is a ${member.kind}`);
  }
  if (member && (sheetKind === "voice-sheet" || sheetKind === "prop-scale" || sheetKind === "set-tour") && ask.op !== "video") {
    throw new Error(`A ${sheetKind === "voice-sheet" ? "voice sheet" : sheetKind === "prop-scale" ? "prop scale reference" : "set walkthrough"} is a video clip (use op: "video")`);
  }
  if (member?.kind === "character" && (member.nonHuman || member.masked) && (sheetKind === "face-sheet" || sheetKind === "outfit-sheet")) {
    throw new Error(
      `@${castId} is a ${member.masked ? "masked" : "non-human"} character and uses a full-body turnaround sheet ("sheet") or hero still ("portrait"), not ${sheetKind}`,
    );
  }
  const variant = member && variantId ? member.variants?.find((v) => v.id === variantId) : undefined;
  const resolvedSetViews = member?.kind === "place" ? resolveSetViews(member, variant) : [];
  const targetView: ResolvedSetView | undefined =
    member?.kind === "place" && isSetSheetKind(sheetKind)
      ? askViewId
        ? resolvedSetViews.find((v) => v.id === askViewId) ?? { id: askViewId, label: askViewId === "master" ? "Master corner" : askViewId }
        : sheetKind === "set-hero"
          ? setAnchorView(member, variant) ?? { id: "master", label: "Master corner", anchor: true }
          : undefined
      : undefined;
  const needs = shot ? shotNeeds(project, shot.id, ask.op) : undefined;
  const format = project.formats[0]!;
  if (ask.fromDraft) {
    if (ask.op !== "video") throw new Error("Only video roughs can be finalized as drafts");
    let draftAsset: Asset | undefined;
    if (ask.fromDraft === "take") {
      const c = shot?.content;
      if (!shot || c?.kind !== "generated" || !c.take) {
        throw new Error(shot ? `Shot "${shot.id}" has no clip showing to finalize` : 'Say which shot\'s draft to finalize (fromDraft "take" uses the take a shot shows)');
      }
      draftAsset = project.assets.find((a) => a.id === c.take);
    } else {
      draftAsset = project.assets.find((a) => a.id === ask.fromDraft);
    }
    if (!draftAsset) throw new Error(`No clip "${ask.fromDraft}" to finalize`);
    if (draftAsset.kind !== "video") {
      const a = /^[aeiou]/i.test(draftAsset.kind) ? "an" : "a";
      throw new Error(`"${draftAsset.id}" is ${a} ${draftAsset.kind}; only a video rough can be finalized`);
    }
    const state = draftOf(draftAsset, CATALOG);
    if (!state) {
      throw new Error(`"${draftAsset.id}" wasn't made in draft mode, so it can't be finalized by draft id — generate a new 1080p final instead`);
    }
    if (!state.ok) throw new Error(state.reason);
    const dParams = (draftAsset.provenance?.params ?? {}) as { prompt?: string; aspect?: string };
    const draftPrompt =
      (typeof dParams.prompt === "string" && dParams.prompt.trim()) ||
      draftAsset.provenance?.prompt?.trim() ||
      (ask.prompt ?? needs?.prompt ?? "").trim() ||
      draftAsset.label ||
      draftAsset.id;
    const draftAspect =
      typeof dParams.aspect === "string"
        ? dParams.aspect
        : draftAsset.width && draftAsset.height
          ? aspectOf(draftAsset.width, draftAsset.height)
          : aspectOf(format.width, format.height);
    const draftSeconds = state.seconds ?? (draftAsset.duration !== undefined ? Math.max(1, Math.round(draftAsset.duration)) : needs?.seconds);
    return {
      op: "video",
      prompt: draftPrompt,
      sent: draftPrompt,
      cast: draftAsset.provenance?.cast ?? [],
      quality: "final",
      draft: {
        asset: draftAsset.id,
        id: state.draftId,
        model: state.model,
        route: state.route,
        ...(state.cameraSeconds !== undefined ? { cameraSeconds: state.cameraSeconds } : {}),
        ...(state.expiresAt ? { expiresAt: state.expiresAt } : {}),
      },
      seconds: draftSeconds,
      aspect: draftAspect,
      count: ask.count,
      ...(ask.via ? { via: ask.via } : {}),
    };
  }
  // The style made shots are drawn in; a sheet takes its member's own when it has one, and names it in its prompt.
  const style = (id: string | undefined) => (id && project.cast?.some((m) => m.id === id && m.kind === "style") ? id : undefined);
  const lookStyle = style(project.look?.style);
  const prompt = (ask.prompt ?? needs?.prompt ?? (member ? sheetPrompt(member, sheetBase!, style(member.style) ?? lookStyle, sheetKind!, variant, project.cast, targetView) : "")).trim();
  const shotCast = shot?.content.kind === "generated" ? (shot.content.cast ?? []) : [];
  const uses = castOf(prompt, project.cast, [...(ask.cast ?? []), ...shotCast, ...(!member && lookStyle ? [lookStyle] : [])]);
  let start = ask.start === "board" ? boardOf(project, shot) : ask.start;
  if (ask.start === "board" && !start) throw new Error(`Shot "${ask.shot}" has no board yet: make stills for it first`);
  const lockEndOnly = ask.model === "happywan" && !!ask.end && !start;
  const nativeExtend = !!ask.extend && CATALOG.find((m) => m.id === ask.model)?.routes.some((r) => r.endpoints.extend);
  const inheritMotion = !lockEndOnly && !nativeExtend;
  // A take asked to keep a camera doesn't also copy the movement the shot's takes copied before.
  const drive = ask.op === "video" ? driveFor(project, inheritMotion && ask.drive === undefined && shot?.content.kind === "generated" && !ask.camera ? shot.content.drive : ask.drive, needs?.seconds) : undefined;
  const clip = ask.op === "video" ? clipFor(project, shot, ask.clip, needs?.seconds) : undefined;
  // The camera the shot's takes kept is kept again, unless this one is asked to follow or say something instead.
  // A shot from before shots kept it says nothing, so the take it shows is asked what it kept.
  const shown = shot?.content.kind === "generated" ? shot.content : undefined;
  let extend: { asset: string; from: number; to: number; mode?: ExtendMode } | undefined;
  if (ask.op === "video" && ask.extend) {
    const extId = ask.extend.asset === "take" ? shown?.take : ask.extend.asset;
    if (!extId) throw new Error(shot ? `Shot "${shot.id}" has no clip showing to extend` : 'Say which clip to extend (extend.asset "take" uses the shot\'s current clip)');
    const extAsset = project.assets.find((a) => a.id === extId);
    if (!extAsset) throw new Error(`No clip "${extId}" to extend`);
    if (extAsset.kind !== "video") throw new Error(`"${extId}" is a ${extAsset.kind}; only a video clip can be extended`);
    const endCap = extAsset.duration ?? Infinity;
    const to = Math.min(endCap, ask.extend.to ?? endCap);
    if (!Number.isFinite(to)) throw new Error(`Say where to stop in "${extId}" (its length isn't known)`);
    // Send a short tail by default. Muse requires at least four seconds including for a continuation.
    const tail = Math.max(3, CATALOG.find((m) => m.id === ask.model)?.takes.camera?.min ?? 0);
    const from = Math.max(0, ask.extend.from ?? (to - tail));
    if (!(to - from >= 0.1)) throw new Error(`Nothing to extend in "${extId}" between ${from}s and ${to}s`);
    extend = { asset: extAsset.id, from: r3(from), to: r3(to), ...(ask.extend.mode ? { mode: ask.extend.mode } : {}) };
  }
  const lastCamera = shown && !ask.drive && !ask.speech && !ask.clip && !extend && !lockEndOnly ? (shown.camera ?? cameraOfTake(project.assets.find((a) => a.id === shown.take))) : undefined;
  const keeps = extend ? { asset: extend.asset, from: extend.from, to: extend.to } : ask.camera === undefined ? lastCamera : ask.camera;
  const camera = ask.op === "video" && keeps ? cameraFor(projectId, project, shot, keeps, needs?.seconds, ask.aspect) : undefined;
  const resolvedCameraKind: CameraKind | undefined = extend ? "extend" : ask.cameraKind;
  const said = ask.speech !== undefined ? ask.speech : inheritMotion && shown?.speech ? shown.speech : clip ? {} : undefined;
  const speech =
    ask.op === "video" && said
      ? speechFor(project, shot, said, clip ? clip.to - clip.from : needs?.seconds, uses.filter((u) => u.member.kind === "character").map((u) => u.member.id))
      : undefined;
  const inheritRefs = shown && !ask.drive && !ask.speech && !ask.clip && inheritMotion;
  const keptAudio = ask.audioRefs === undefined ? (inheritRefs ? shown.audioRefs : undefined) : ask.audioRefs ?? undefined;
  const audioRefs =
    ask.op === "video" && keptAudio?.length
      ? audioRefsFor(projectId, project, shot, keptAudio, needs?.seconds, uses.filter((u) => u.member.kind === "character").map((u) => u.member.id))
      : undefined;
  const keptVideos = ask.videoRefs === undefined ? (inheritRefs ? shown.videoRefs : undefined) : ask.videoRefs ?? undefined;
  const videoRefs = ask.op === "video" && keptVideos?.length ? videoRefsFor(project, keptVideos) : undefined;

  const rawRefs = ask.refs?.map((id) => {
    if (id !== "board" || (!ask.shot && project.assets.some((a) => a.id === "board"))) return id;
    const b = boardOf(project, shot);
    if (!b) throw new Error(`Shot "${ask.shot}" has no board yet: make stills for it first`);
    return b;
  });
  let refs = rawRefs?.length ? [...new Set(rawRefs)] : undefined;
  let packedRefs: PackedRef[] | undefined;
  // For Muse, preserve explicit frame requests until the route check. Only fal has a
  // dedicated first-frame input, and combining it with other guides requires References mode.
  const museVideo = ask.model === "muse-video-2";
  if ((camera || audioRefs?.length || videoRefs?.length) && start && !museVideo) refs = [...new Set([start, ...(refs ?? [])])];

  // For a bare 360° face sheet or bare portrait (headwear !== "face"), scrub body clothing AND variant wardrobe notes
  // (`variant.about`, which lives in Step 3 Wardrobe) from the @mention expansion so wardrobe items like fake beards or
  // doublets never leak onto the bare face turnaround — keeping only `variant.faceAbout`.
  const memberHeadwear = member ? (variant?.headwear ?? member.headwear) : undefined;
  const bareFaceSheet =
    !!member && !member.nonHuman && !member.masked && (sheetKind === "face-sheet" || (sheetKind === "portrait" && (memberHeadwear === "none" || memberHeadwear === "ghost"))) && memberHeadwear !== "face";
  const promptUses = bareFaceSheet
    ? uses.map((u) =>
        u.member.id === member!.id
          ? {
              ...u,
              member: { ...u.member, wears: undefined, outfit: undefined },
              ...(u.variant ? { variant: { ...u.variant, about: "", outfit: undefined } } : {}),
            }
          : u,
      )
    : uses;
  const sceneCinematography =
    !member || (member.kind === "place" && sheetKind !== "set-cutaway") ? project.look?.cinematography : undefined;
  let sent = castPrompt(prompt, promptUses, [], project.cast, {
    video: ask.op === "video",
    ...(sceneCinematography ? { cinematography: sceneCinematography } : {}),
    ...(ask.rawPrompt ? { rawPrompt: true } : {}),
  });

  if (!refs && member?.kind === "place" && isSetSheetKind(sheetKind)) {
    const made = setLookRefs(project, member, variant, sheetKind, targetView, pictures, style(member.style) ?? lookStyle);
    if (made.start && !start && ask.op === "video") start = made.start;
    if (made.refs.length) {
      refs = made.refs;
      sent = `${sent.replace(/[.!?]?\s*$/, ".")} ${made.words}`;
    }
  } else if (!refs && ask.op === "image" && member && (member.kind === "character" || member.kind === "wardrobe")) {
    // A character's portrait, 360° face sheet, outfit turnaround, or combined sheet comes from its look's steps.
    const made = lookRefs(project, member, variantId, sheetKind!, pictures, style(member.style) ?? lookStyle, ask.usePortrait !== false);
    if (made.refs.length) {
      refs = made.refs;
      sent = `${sent.replace(/[.!?]?\s*$/, ".")} ${made.words}`;
    }
  } else if (
    (!refs && (ask.op === "image" || (ask.op === "video" && videoAutoRefs && !start && !clip && !drive && !speech))) ||
    (!!ask.includeCastRefs && !member && !clip && !drive && !speech && (ask.op === "image" || videoAutoRefs))
  ) {
    // A non-character sheet with no pictures yet starts from the photos it was made from.
    const photos =
      !refs && ask.op === "image" && member && !member.images?.length
        ? (member.seen ?? []).map((s) => s.asset).filter((id) => project.assets.find((a) => a.id === id)?.kind === "image")
        : [];
    if (photos.length) {
      // A style's picture goes last, when there's room for it after the photos.
      const styled = style(member!.style) ?? lookStyle;
      const stylePic = styled ? project.cast?.find((m) => m.id === styled)?.images?.[0] : undefined;
      const room = stylePic ? pictures - 1 : pictures;
      refs = photos.slice(0, Math.max(1, room));
      // What to keep from the photos, whatever the style: a drawn cat is still this cat.
      const keep = member!.kind === "place" ? "its layout, colors and details" : `${member!.name}'s features, markings, colors and shape`;
      sent = `${sent.replace(/[.!?]?\s*$/, ".")} The reference photos show ${member!.name}: keep ${keep} exactly.`;
      if (stylePic && refs.length < pictures) {
        refs = [...refs, stylePic];
        sent += " The last reference picture shows the style to draw it in, not who or what it is.";
      }
    } else {
      // Package cast references for the model's strategy and ref cap, preserving any manual leading refs (such as an opening board still).
      const lead = refs ? [...new Set(refs)] : [];
      const already = new Set([...lead, ...(start ? [start] : []), ...(ask.end && typeof ask.end === "string" ? [ask.end] : [])]);
      const castRoom = Math.max(0, pictures - lead.length);
      const pictured = typeof pack !== "number" && pack.shared
        ? sharedCastPictures(uses, project.cast, strategy, castRoom, already)
        : packCastPictures(uses, { max: castRoom, strategy, cast: project.cast }).filter((p) => p.composite || p.setSheet || !already.has(p.asset));
      if (pictured.length) {
        const leadPacked: PackedRef[] = lead.map((asset) => ({ kind: "asset", asset, role: "picture", label: project.assets.find((a) => a.id === asset)?.label }));
        const castPacked: PackedRef[] = pictured.map((p): PackedRef =>
          p.composite
            ? { kind: "composite", face: p.composite.face, outfit: p.composite.outfit, mode: p.composite.mode, role: "composite", label: `${p.use.member.name} (face + outfit)` }
            : p.setSheet
              ? { kind: "set-sheet", views: p.setSheet.views, role: "set-sheet", label: `${p.use.member.name} (${p.setSheet.views.length} angles)` }
              : { kind: "asset", asset: p.asset, role: p.role, label: p.viewLabel ? `${p.use.member.name} · ${p.viewLabel}` : p.use.member.name },
        );
        packedRefs = [...leadPacked, ...castPacked];
        refs = packedRefAssets(packedRefs);
        const leadingRefs = lead.map((id, idx) => ({
          role: ask.op === "video" && !start && !camera && idx === 0 ? ("board" as const) : ("reference" as const),
          label: project.assets.find((a) => a.id === id)?.label,
        }));
        sent = castPrompt(prompt, uses, pictured, project.cast, {
          refOffset: isCameraSheet(camera) ? 1 : 0,
          ...(leadingRefs.length ? { leadingRefs } : {}),
          video: ask.op === "video",
          ...(sceneCinematography ? { cinematography: sceneCinematography } : {}),
          ...(ask.rawPrompt ? { rawPrompt: true } : {}),
        });
        // Given a sheet of views, a model can copy its layout and give back a grid of the scene (Muse Image did).
        if (ask.op === "image" && !member) sent += " The picture is one single frame of the scene, not a sheet, a grid or panels.";
      }
    }
  }
  if (extend) sent = extendPromptFor(extend.mode, sent, museVideo ? "video" : "clip");
  // A variant's sheet starts from the base one, which models copy view for view; the difference has to be in all of them.
  // Bare face sheets / bare portraits only carry face changes (`variant.faceAbout`), never wardrobe text (`variant.about`);
  // outfit sheets carry only wardrobe changes (`variant.about`).
  if (variant && !ask.prompt && !isSetSheetKind(sheetKind)) {
    const scope =
      sheetKind === "portrait"
        ? "In this portrait"
        : sheetKind === "face-sheet"
          ? "Across every angle"
          : sheetKind === "outfit-sheet"
            ? "In this outfit variant (both front and back views)"
            : "In every view";
    const diff = bareFaceSheet
      ? variant.faceAbout?.trim()
      : sheetKind === "outfit-sheet"
        ? variant.about?.trim()
        : [variant.faceAbout?.trim(), variant.about?.trim()].filter(Boolean).join("; ");
    if (diff) sent = `${sent.replace(/[.!?]?\s*$/, ".")} ${scope}: ${diff}.`;
  }
  // Track sequential image-edit depth so edit-washing (editing a generated still 2+ times) is surfaced in preflight lint.
  let editDepth: number | undefined;
  let rootAsset: string | undefined;
  if (ask.op === "image" && refs?.length) {
    const castPics = new Set((project.cast ?? []).flatMap((m) => [...lookAssets(m), ...(m.variants ?? []).flatMap(lookAssets)]));
    const setLayoutRefs = new Set([member?.cutaway, variant?.cutaway, ...(member?.cutaways ?? []), ...(variant?.cutaways ?? [])].filter((x): x is string => !!x));
    const autoSetStar = member?.kind === "place" && isSetSheetKind(sheetKind) && !ask.refs?.length;
    for (const refId of refs) {
      if (!member && castPics.has(refId)) continue;
      if (member?.kind === "place" && setLayoutRefs.has(refId)) continue;
      const a = project.assets.find((x) => x.id === refId);
      if (a?.kind === "image" && a.provenance?.source === "generated") {
        // Automatic star-topology set generation (master -> alternate angle, or base angle -> 1st-pass variant) is a
        // single fresh angle/look hop rather than iteratively over-painting the same still twice.
        const nextDepth = autoSetStar ? 1 : (a.provenance.editDepth ?? 0) + 1;
        if (editDepth === undefined || nextDepth > editDepth) {
          editDepth = nextDepth;
          rootAsset = a.provenance.rootAsset ?? a.id;
        }
      }
    }
  }
  const sheetAspect =
    sheetKind === "portrait"
      ? member?.nonHuman || member?.masked
        ? "1:1"
        : "4:5"
      : sheetKind === "face-sheet"
        ? "3:2"
        : sheetKind === "outfit-sheet"
          ? "1:1"
          : sheetKind === "voice-sheet" || sheetKind === "prop-scale" || isSetSheetKind(sheetKind)
            ? "16:9"
            : member && (member.kind === "character" || member.kind === "prop")
              ? "16:9"
              : undefined;
  // A headless outfit turnaround contains no real person's face, so real-person filters don't apply to it.
  const people = sheetKind === "outfit-sheet" ? [] : realPeople(uses, project.assets);
  const timelineAudio = audioRefs?.find((a) => a.kind === "music" || a.kind === "speech");
  const cameraDrivesDuration = resolvedCameraKind !== "extend" && !(resolvedCameraKind === "reangle" && ask.seconds !== undefined);
  const along = clip ?? drive ?? speech ?? (cameraDrivesDuration ? camera : undefined) ?? timelineAudio;
  const usesRefToVideo = !!(camera || audioRefs?.length || videoRefs?.length);
  // A clip that ended on a frame ends on it again; one that copies movement, says a line, keeps a camera or uses audio/video refs doesn't take one.
  const lastEnd = ask.op === "video" && start && !along && !usesRefToVideo && shot?.content.kind === "generated" ? shot.content.end : undefined;
  const end = usesRefToVideo && ask.model !== "happywan" && !museVideo ? undefined : ask.end === undefined ? lastEnd : (ask.end ?? undefined);
  const absent =
    ask.op === "video" && !clip
      ? missingFromFrames(project, [...(start && !usesRefToVideo ? [start] : []), ...(end ? [end] : []), ...(refs ?? [])], uses, [prompt, shot?.intent ?? ""])
      : [];
  const defaultTourSeconds = sheetKind === "set-tour" && ask.seconds === undefined ? 8 : undefined;
  return {
    op: ask.op,
    prompt,
    sent,
    cast: [...new Set([...(sheetBase ? [sheetBase] : []), ...uses.map((u) => u.id)])],
    // Some services won't draw real people, so they're ruled out for a shot with one in it.
    ...(people.length ? { realPeople: people } : {}),
    quality: ask.quality ?? (ask.op === "video" ? "rough" : undefined),
    // A clip whose mouths are changed is the picture; it doesn't start from another. Nor does one made from camera/audio/video references.
    start: clip || (usesRefToVideo && !museVideo) ? undefined : start,
    end,
    refs,
    ...(packedRefs?.length ? { packedRefs } : {}),
    ...(absent.length ? { absent } : {}),
    ...(drive ? { drive } : {}),
    ...(speech ? { speech } : {}),
    ...(clip ? { clip } : {}),
    ...(camera ? { camera } : {}),
    ...(resolvedCameraKind ? { cameraKind: resolvedCameraKind } : {}),
    ...(audioRefs?.length ? { audioRefs } : {}),
    ...(videoRefs?.length ? { videoRefs } : {}),
    ...(extend ? { extend } : {}),
    ...(ask.multiShot ? { multiShot: true } : {}),
    ...(ask.rawPrompt ? { rawPrompt: true } : {}),
    ...(editDepth !== undefined ? { editDepth } : {}),
    ...(rootAsset ? { rootAsset } : {}),
    // A take that follows a clip is as long as the stretch it follows, and one that lip-syncs or syncs to music/speech as its span.
    seconds: along ? Math.round((along.to - along.from) * 1000) / 1000 : (ask.seconds ?? (ask.op === "video" ? (needs?.seconds ?? defaultTourSeconds) : undefined)),
    aspect: ask.aspect ?? sheetAspect ?? aspectOf(format.width, format.height),
    count: ask.count,
    ...(ask.via ? { via: ask.via } : {}),
  };
}

/** Resolves additional multimodal video reference asks (`cast-video`, `prop-scale`, `clip`) into concrete `VideoRef` stretches. */
function videoRefsFor(
  project: Project,
  asks: NonNullable<MakeAsk["videoRefs"]>,
): VideoRef[] {
  const out: VideoRef[] = [];
  for (const item of asks) {
    let assetId: string | undefined;
    let label: string | undefined;
    let keepAudio: boolean | undefined = "keepAudio" in item ? item.keepAudio : undefined;
    let castRef: string | undefined;
    if (item.kind === "cast-video") {
      const [cid, vid] = item.cast.split("/");
      const m = project.cast?.find((x) => x.id === cid);
      if (!m) throw new Error(`No cast member "${item.cast}" for speaking video reference`);
      const v = vid ? m.variants?.find((x) => x.id === vid) : undefined;
      assetId = item.asset ?? v?.voiceSheet ?? m.voiceSheet;
      if (!assetId) throw new Error(`@${item.cast} has no speaking video reference (voiceSheet) yet: make one with make_voicesheet or pass an asset`);
      label = ("label" in item && item.label) || `${m.name}'s speaking reference`;
      keepAudio = keepAudio ?? true;
      castRef = item.cast;
    } else if (item.kind === "prop-scale") {
      const m = project.cast?.find((x) => x.id === item.cast);
      if (!m) throw new Error(`No prop "${item.cast}" for scale reference video`);
      assetId = item.asset ?? m.scaleVideo;
      if (!assetId) throw new Error(`@${item.cast} has no scale reference video yet: make one with make_prop_scale or pass an asset`);
      label = ("label" in item && item.label) || `${m.name} scale reference`;
      keepAudio = keepAudio ?? false;
      castRef = item.cast;
    } else if (item.kind === "set-tour") {
      const [cid, vid] = item.cast.split("/");
      const m = project.cast?.find((x) => x.id === cid);
      if (!m) throw new Error(`No set "${item.cast}" for walkthrough video reference`);
      const v = vid ? m.variants?.find((x) => x.id === vid) : undefined;
      assetId = item.asset ?? v?.tour ?? m.tour;
      if (!assetId) throw new Error(`@${item.cast} has no walkthrough video (tour) yet: generate one with sheetKind: "set-tour" or pass an asset`);
      label = ("label" in item && item.label) || `${m.name} walkthrough`;
      keepAudio = keepAudio ?? false;
      castRef = item.cast;
    } else {
      assetId = item.asset;
      label = item.label;
      keepAudio = keepAudio ?? true;
    }
    const a = project.assets.find((x) => x.id === assetId);
    if (!a) throw new Error(`No video asset "${assetId}" for reference video`);
    if (a.kind !== "video") throw new Error(`"${assetId}" is a ${a.kind}; a video reference must be a video clip`);
    const endCap = a.duration ?? Infinity;
    const from = Math.max(0, ("from" in item && item.from !== undefined ? item.from : 0));
    const to = Math.min(endCap, ("to" in item && item.to !== undefined ? item.to : endCap));
    if (!Number.isFinite(to)) throw new Error(`Say where to stop in "${a.id}" (its length isn't known)`);
    if (!(to - from >= 0.1)) throw new Error(`Reference video "${a.id}" between ${from}s and ${to}s is empty`);
    if (item.kind === "cast-video") {
      out.push({ kind: "cast-video", cast: castRef!, asset: a.id, from: r3(from), to: r3(to), ...(label ? { label } : {}) });
    } else if (item.kind === "prop-scale") {
      out.push({ kind: "prop-scale", cast: castRef!, asset: a.id, from: r3(from), to: r3(to), ...(label ? { label } : {}) });
    } else if (item.kind === "set-tour") {
      out.push({ kind: "set-tour", cast: castRef!, asset: a.id, from: r3(from), to: r3(to), ...(label ? { label } : {}) });
    } else {
      out.push({
        kind: "clip",
        asset: a.id,
        from: r3(from),
        to: r3(to),
        ...(label ? { label } : {}),
        ...(item.role ? { role: item.role } : {}),
        keepAudio,
      });
    }
  }
  return out;
}

/**
 * The stretch of a clip a take follows, in full: from a second of it (default its start) to another (default the
 * shot's length later, else the clip's end), within the clip. Says what's wrong with one that can't be followed.
 */
function driveFor(project: Project, ask: { asset: string; from?: number; to?: number } | null | undefined, shotSeconds: number | undefined): Drive | undefined {
  if (!ask) return undefined;
  const clip = project.assets.find((a) => a.id === ask.asset);
  if (!clip) throw new Error(`No clip "${ask.asset}" to follow`);
  if (clip.kind !== "video") throw new Error(`"${ask.asset}" is a ${clip.kind}; the movement to copy comes from a clip`);
  const end = clip.duration ?? Infinity;
  const from = Math.max(0, ask.from ?? 0);
  const to = Math.min(end, ask.to ?? (shotSeconds !== undefined ? from + shotSeconds : end));
  if (!Number.isFinite(to)) throw new Error(`Say where to stop following "${clip.id}" (its length isn't known)`);
  if (!(to - from >= 0.1)) throw new Error(`Nothing to follow in "${clip.id}" between ${from}s and ${to}s${from >= end ? ` (it's ${end}s long)` : ""}`);
  const r = (x: number) => Math.round(x * 1000) / 1000;
  return { asset: clip.id, from: r(from), to: r(to) };
}

const r3 = (x: number) => Math.round(x * 1000) / 1000;

/**
 * What a take keeps the camera of, in full. "blockout" / `{ blockout: true }` follows this shot's own `shot.blockout`.
 * `{ asset }` follows a stretch of a clip. Legacy `{ cut }` follows a stretch of another cut.
 */
function cameraFor(
  projectId: string,
  project: Project,
  shot: Shot | undefined,
  ask: NonNullable<MakeAsk["camera"]>,
  shotSeconds: number | undefined,
  aspect: string | undefined,
): Camera {
  if (ask === "blockout" || (typeof ask === "object" && "blockout" in ask)) {
    if (!shot) throw new Error('Say which shot\'s blockout to follow (camera "blockout" uses a shot\'s own blockout)');
    if (!shot.blockout?.beats.length) throw new Error(`Shot "${shot.id}" has no blockout yet: set one with set_blockout first`);
    const dur = blockoutDuration(shot.blockout);
    if (!(dur >= 0.1)) throw new Error(`Shot "${shot.id}"'s blockout has no duration`);
    const mode = (typeof ask === "object" ? ask.mode : undefined) ?? shot.blockout.mode;
    return { blockout: true, shot: shot.id, cut: project.cut.id, from: 0, to: r3(dur), ...(mode ? { mode } : {}) };
  }
  if ("asset" in ask) return driveFor(project, ask, shotSeconds)!;
  let blockout: Project;
  try {
    blockout = loadProject(projectId, ask.cut).project;
  } catch {
    throw new Error(`No cut "${ask.cut}" to take the blockout from`);
  }
  if (blockout.cut.id !== ask.cut) throw new Error(`No cut "${ask.cut}" to take the blockout from`);
  const { format, from, to, missing, has } = blockoutStretch(blockout, ask.shots, aspect ?? aspectOf(project.formats[0]!.width, project.formats[0]!.height));
  if (missing.length) throw new Error(`No shot ${missing.map((id) => `"${id}"`).join(", ")} in cut "${ask.cut}" (${format.label}); it has ${has.join(", ")}`);
  if (!(to - from >= 0.1)) throw new Error(`Nothing to follow in cut "${ask.cut}"${ask.shots?.length ? ` across ${ask.shots.join(", ")}` : ""}`);
  return { cut: ask.cut, format: format.id, from: r3(from), to: r3(to), ...(ask.shots?.length ? { shots: ask.shots } : {}), ...(ask.mode ? { mode: ask.mode } : {}) };
}

/**
 * The clip a take that lip-syncs changes the mouths in: the take the shot shows, where the shot plays it (from the
 * second it starts in, for as long as the shot lasts), or a stretch of another clip.
 */
function clipFor(project: Project, shot: Shot | undefined, ask: MakeAsk["clip"], shotSeconds: number | undefined): Stretch | undefined {
  if (!ask) return undefined;
  if (ask === "take") {
    const c = shot?.content;
    if (!shot || c?.kind !== "generated") throw new Error(shot ? `Shot "${shot.id}" has no takes yet to change the mouths in` : 'Say which shot\'s take to change (clip "take" is the take a shot shows)');
    const take = project.assets.find((a) => a.id === c.take);
    if (take?.kind !== "video") throw new Error(`Shot "${shot.id}" shows a still, not a clip: make its still talk instead, or make a clip first`);
    const from = c.in ?? 0;
    const to = Math.min(take.duration ?? Infinity, shotSeconds !== undefined ? from + shotSeconds : (take.duration ?? Infinity));
    if (!Number.isFinite(to) || !(to - from >= 0.1)) throw new Error(`Can't tell how much of "${take.id}" shot "${shot.id}" plays`);
    return { asset: take.id, from: r3(from), to: r3(to) };
  }
  const a = project.assets.find((x) => x.id === ask.asset);
  if (!a) throw new Error(`No clip "${ask.asset}" to change the mouths in`);
  if (a.kind !== "video") throw new Error(`"${ask.asset}" is a ${a.kind}; mouths are changed in a clip (a still is made to talk from its board instead)`);
  const end = a.duration ?? Infinity;
  const from = Math.max(0, ask.from ?? 0);
  const to = Math.min(end, ask.to ?? (shotSeconds !== undefined ? from + shotSeconds : end));
  if (!Number.isFinite(to)) throw new Error(`Say where to stop in "${a.id}" (its length isn't known)`);
  if (!(to - from >= 0.1)) throw new Error(`Nothing to change in "${a.id}" between ${from}s and ${to}s`);
  return { asset: a.id, from: r3(from), to: r3(to) };
}

/**
 * What a take that lip-syncs says, in full. From a file: a stretch of its sound, from a second of it (default its
 * start) for as long as the take (`seconds`: the shot, or the clip whose mouths change). Else the cut's voice lines
 * heard while the shot plays, between its start and end: the ones asked for, or the ones said by the characters in it
 * (`cast`), or when none of them speaks, all of them. Without a shot, from the first line asked for to the end of the
 * last. Says what's wrong with one that can't be said: no line heard then, or one not voiced yet.
 */
function speechFor(project: Project, shot: Shot | undefined, ask: NonNullable<MakeAsk["speech"]>, seconds: number | undefined, cast: string[]): Speech {
  if (ask.asset) {
    const a = project.assets.find((x) => x.id === ask.asset);
    if (!a) throw new Error(`No file "${ask.asset}" to take what's said from`);
    if (!["video", "audio", "voice"].includes(a.kind)) throw new Error(`"${ask.asset}" is a ${a.kind}; what's said comes from a recording or a clip's sound`);
    const end = a.duration ?? Infinity;
    const from = Math.max(0, ask.from ?? 0);
    const to = Math.min(end, ask.to ?? (seconds !== undefined ? from + seconds : end));
    if (!Number.isFinite(to)) throw new Error(`Say where to stop in "${a.id}" (its length isn't known)`);
    if (!(to - from >= 0.1)) throw new Error(`Nothing to say in "${a.id}" between ${from}s and ${to}s`);
    return { asset: a.id, from: r3(from), to: r3(to) };
  }
  const voiced = project.voice?.lines ?? [];
  const unknown = (ask.lines ?? []).filter((id) => !voiced.some((l) => l.id === id));
  if (unknown.length) throw new Error(`No line ${unknown.map((id) => `"${id}"`).join(", ")} in this cut's voice`);
  const tl = resolveTimeline(project, project.formats[0]!.id);
  const span = shot && tl.shots.find((s) => s.id === shot.id);
  const asked = tl.lines.filter((l) => ask.lines?.includes(l.id));
  let from: number, to: number;
  if (span && Number.isFinite(span.start) && Number.isFinite(span.end)) [from, to] = [span.start, span.end];
  else if (!shot && asked.length) [from, to] = [Math.min(...asked.map((l) => l.start)), Math.max(...asked.map((l) => l.end))];
  else throw new Error(shot ? `Can't tell when shot "${shot.id}" plays, so not what's heard then` : "Say which lines it says, or the shot it's for (it says the lines heard while the shot plays)");
  if (!Number.isFinite(from) || !Number.isFinite(to)) throw new Error("Can't tell when those lines are heard");
  const heard = tl.lines.filter((l) => l.end > from + 1e-6 && l.start < to - 1e-6);
  const theirs = heard.filter((l) => cast.includes(voiced.find((v) => v.id === l.id)?.speaker ?? ""));
  const lines = ask.lines?.length ? heard.filter((l) => ask.lines!.includes(l.id)) : theirs.length ? theirs : heard;
  if (!lines.length)
    throw new Error(ask.lines?.length ? `${ask.lines.length === 1 ? "That line isn't" : "Those lines aren't"} heard while shot "${shot!.id}" plays` : `No voice line is heard while shot "${shot!.id}" plays: write its line and voice it first`);
  const silent = lines.filter((l) => !voiced.find((v) => v.id === l.id)?.file);
  if (silent.length) throw new Error(`${silent.map((l) => `"${l.id}"`).join(", ")} ${silent.length === 1 ? "isn't" : "aren't"} voiced yet: narrate it first`);
  return { lines: lines.map((l) => l.id), from: r3(from), to: r3(to) };
}

const AUDIO_ASSET_KINDS = ["audio", "music", "voice", "sfx", "video"];

/** Best contiguous spoken stretch (up to 10s) of a labeled speaker inside a transcribed asset, for voice-timbre references. */
function speakerSpan(projectId: string, assetId: string, speaker: string): { from: number; to: number } | undefined {
  let t: Transcript | undefined;
  try {
    t = JSON.parse(readFileSync(join(projectDir(projectId), "transcripts", `${assetId}.json`), "utf8")) as Transcript;
  } catch {
    return undefined;
  }
  const runs: { from: number; to: number }[] = [];
  let cur: { from: number; to: number } | undefined;
  for (const w of t?.words ?? []) {
    if (w.speaker !== speaker) {
      cur = undefined;
      continue;
    }
    if (cur && w.s - cur.to <= 1.5 && w.e - cur.from <= 10) cur.to = w.e;
    else {
      cur = { from: w.s, to: Math.min(w.e, w.s + 10) };
      runs.push(cur);
    }
  }
  if (!runs.length) return undefined;
  const best = runs.reduce((a, b) => (b.to - b.from > a.to - a.from ? b : a));
  return { from: r3(Math.max(0, best.from - 0.1)), to: r3(best.to + 0.1) };
}

/**
 * Resolves user/agent audio reference asks (shorthands like "music", "speech", { kind: "voice", cast }, or explicit
 * asset stretches) into concrete `AudioRef` entries with exact `[from, to]` seconds so `fitModel` can validate limits.
 */
function audioRefsFor(
  projectId: string,
  project: Project,
  shot: Shot | undefined,
  asks: AudioRefAsk[],
  shotSeconds: number | undefined,
  cast: string[],
): AudioRef[] {
  const tl = resolveTimeline(project, project.formats[0]!.id);
  const span = shot && tl.shots.find((s) => s.id === shot.id);
  const out: AudioRef[] = [];
  for (const raw of asks) {
    const item = raw === "music" ? { kind: "music" as const } : raw === "speech" ? { kind: "speech" as const } : raw;
    if (item.kind === "music") {
      if (!project.music?.cues.length || !tl.cues.length) throw new Error("This cut has no music cues yet: add a song first");
      let from: number, to: number;
      if (item.from !== undefined && item.to !== undefined) [from, to] = [item.from, item.to];
      else if (span && Number.isFinite(span.start) && Number.isFinite(span.end)) [from, to] = [item.from ?? span.start, item.to ?? span.end];
      else {
        const first = tl.cues[0]!;
        from = item.from ?? first.start;
        to = item.to ?? Math.min(first.end, from + (shotSeconds ?? 5));
      }
      if (!Number.isFinite(from) || !Number.isFinite(to) || !(to - from >= 0.1)) throw new Error("Can't tell which stretch of music to follow: pick a shot or pass from/to seconds");
      const hits = tl.cues.filter((c) => c.end > from + 1e-6 && c.start < to - 1e-6);
      if (!hits.length) throw new Error(`No music plays between ${r3(from)}s and ${r3(to)}s`);
      const label = item.label ?? (project.assets.find((a) => a.id === hits[0]!.asset)?.label || "music");
      out.push({ kind: "music", from: r3(from), to: r3(to), ...(label ? { label } : {}) });
    } else if (item.kind === "speech") {
      const voiced = project.voice?.lines ?? [];
      if (item.lines?.length && item.from !== undefined && item.to !== undefined) {
        const unknown = item.lines.filter((id) => !voiced.some((l) => l.id === id));
        if (unknown.length) throw new Error(`No line ${unknown.map((id) => `"${id}"`).join(", ")} in this cut's voice`);
        const silent = item.lines.filter((id) => !voiced.find((l) => l.id === id)?.file);
        if (silent.length) throw new Error(`${silent.map((id) => `"${id}"`).join(", ")} ${silent.length === 1 ? "isn't" : "aren't"} voiced yet: narrate it first`);
        if (!(item.to - item.from >= 0.1)) throw new Error(`Reference speech stretch between ${item.from}s and ${item.to}s is empty`);
        const label = item.label ?? (item.lines.length === 1 ? `line ${item.lines[0]}` : `${item.lines.length} voiced lines`);
        out.push({ kind: "speech", lines: item.lines, from: r3(item.from), to: r3(item.to), label });
      } else {
        const resolved = speechFor(project, shot, { ...(item.lines ? { lines: item.lines } : {}) }, shotSeconds, cast);
        if (!("lines" in resolved)) throw new Error("Expected voice lines for speech audio reference");
        const from = item.from ?? resolved.from;
        const to = item.to ?? resolved.to;
        if (!(to - from >= 0.1)) throw new Error(`Reference speech stretch between ${from}s and ${to}s is empty`);
        const label = item.label ?? (resolved.lines.length === 1 ? `line ${resolved.lines[0]}` : `${resolved.lines.length} voiced lines`);
        out.push({ kind: "speech", lines: resolved.lines, from: r3(from), to: r3(to), label });
      }
    } else if (item.kind === "voice") {
      const m = project.cast?.find((x) => x.id === item.cast);
      if (!m) throw new Error(`No cast member "${item.cast}" for voice reference`);
      let assetId = item.asset ?? m.voiceSample;
      let fallbackSpan: { from: number; to: number } | undefined;
      if (!assetId && m.heard?.length) {
        for (const h of m.heard) {
          const a = project.assets.find((x) => x.id === h.asset && AUDIO_ASSET_KINDS.includes(x.kind));
          if (!a) continue;
          const sp = speakerSpan(projectId, a.id, h.speaker);
          assetId = a.id;
          fallbackSpan = sp;
          if (sp) break;
        }
      }
      if (!assetId) throw new Error(`@${m.id} has no voice sample yet: set voiceSample on the cast member, transcribe a clip where they speak, or pass an asset`);
      const a = project.assets.find((x) => x.id === assetId);
      if (!a) throw new Error(`No file "${assetId}" for @${m.id}'s voice reference`);
      if (!AUDIO_ASSET_KINDS.includes(a.kind)) throw new Error(`"${assetId}" is a ${a.kind}; a voice reference must be audio or video`);
      const end = a.duration ?? Infinity;
      const from = Math.max(0, item.from ?? fallbackSpan?.from ?? 0);
      const to = Math.min(end, item.to ?? fallbackSpan?.to ?? Math.min(end, from + 10));
      if (!Number.isFinite(to)) throw new Error(`Say where to stop in "${a.id}" (its length isn't known)`);
      if (!(to - from >= 0.1)) throw new Error(`Nothing to sample in "${a.id}" between ${from}s and ${to}s`);
      const label = item.label ?? `${m.name}'s voice`;
      out.push({ kind: "voice", cast: m.id, asset: a.id, from: r3(from), to: r3(to), label });
    } else {
      const a = project.assets.find((x) => x.id === item.asset);
      if (!a) throw new Error(`No file "${item.asset}" for audio reference`);
      if (!AUDIO_ASSET_KINDS.includes(a.kind)) throw new Error(`"${item.asset}" is a ${a.kind}; an audio reference must be audio or video`);
      const end = a.duration ?? Infinity;
      const from = Math.max(0, item.from ?? 0);
      const to = Math.min(end, item.to ?? (shotSeconds !== undefined ? from + shotSeconds : Math.min(end, from + 10)));
      if (!Number.isFinite(to)) throw new Error(`Say where to stop in "${a.id}" (its length isn't known)`);
      if (!(to - from >= 0.1)) throw new Error(`Nothing to sample in "${a.id}" between ${from}s and ${to}s`);
      const role = item.role ?? (a.kind === "voice" ? "voice" : a.kind === "music" ? "music" : undefined);
      const label = item.label ?? a.label ?? a.id;
      out.push({ kind: "asset", asset: a.id, from: r3(from), to: r3(to), ...(role ? { role } : {}), ...(label ? { label } : {}) });
    }
  }
  return out;
}

/** Whether a video request should auto-attach @mentioned cast sheets when checking missing characters or model fit. */
const autoVideoCastRefs = (ask: MakeAsk) =>
  ask.op === "video" &&
  !ask.sheet &&
  !ask.fromDraft &&
  !ask.clip &&
  !ask.drive &&
  !ask.speech &&
  !(ask.model === "happywan" && (ask.extend || (ask.end && !ask.start))) &&
  (!!ask.includeCastRefs || (!ask.refs?.length && !ask.start && (!!ask.camera || !!ask.audioRefs?.length || !!ask.videoRefs?.length || !!ask.extend)));

function initialRequest(projectId: string, ask: MakeAsk) {
  return autoVideoCastRefs(ask)
    ? requestFor(projectId, ask, { pictures: ask.start ? (ask.end ? 8 : 9) : Math.max(ask.refs?.length ?? 0, 8), videoAutoRefs: true })
    : requestFor(projectId, ask);
}

// A video picker must fit the same packed inputs as the final request. A clip or audio
// reference on FLUX consumes one of the slots otherwise available to cast pictures.
function videoRequest(projectId: string, ask: MakeAsk, base: FullRequest, model: CatalogModel): FullRequest {
  if (base.op !== "video" || base.draft || ask.sheet || ask.clip || ask.drive || ask.speech) return base;
  if ((ask.extend && model.routes.some((r) => r.endpoints.extend)) || (model.takes.endOnly && ask.end && !ask.start) ||
      (model.takes.previousVideo && (ask.start || ask.end))) {
    return ask.model === model.id ? base : initialRequest(projectId, { ...ask, model: model.id });
  }
  if (!model.takes.maxTotalRefs || !base.cast.length || (!autoVideoCastRefs(ask) && (ask.start || ask.refs?.length))) return base;
  const camera = base.camera ? isCameraSheet(base.camera) ? "sheet" : "video" : undefined;
  const pictures = pictureBudget(model.takes.refs ?? 0, model.takes.maxTotalRefs, camera, base.videoRefs?.length ?? 0, base.audioRefs?.length ?? 0);
  return requestFor(projectId, ask, { pictures, strategy: ask.castPack ?? castPackFor(model), videoAutoRefs: true, shared: model.takes.maxTotalRefs });
}

/** The clips among some requests that would have a model make someone up, and who. One that can't be made says so when it's started. */
export function absentFrom(projectId: string, asks: MakeAsk[]): { shot?: string; who: string[] }[] {
  return asks.flatMap((ask) => {
    try {
      const base = initialRequest(projectId, ask);
      const model = ask.model && CATALOG.find((m) => m.id === ask.model);
      const req = model ? videoRequest(projectId, ask, base, model) : base;
      const who = req.absent;
      return who?.length ? [{ shot: ask.shot, who }] : [];
    } catch {
      return [];
    }
  });
}

/** Tightest positive ref limit across still models and routes (e.g. Antigravity's 3-ref cap), so route-capped plans stay offered when refs are auto-packed. */
function fewestStillRouteRefs(): number {
  const caps = CATALOG.filter((m) => m.ops.includes("image")).flatMap((m) => [
    ...(m.takes.refs && m.takes.refs > 0 ? [m.takes.refs] : []),
    ...m.routes.map((r) => r.takes?.refs).filter((n): n is number => !!n && n > 0),
  ]);
  return caps.length ? Math.min(...caps) : fewestStillRefs(CATALOG);
}

/** The models for a request, sorted for a picker, with Auto first among the ready ones. */
export function makeChoices(projectId: string, ask: MakeAsk): { req: FullRequest; choices: Choices } {
  const req = initialRequest(projectId, ask);
  const probe =
    ask.op === "image" && (!ask.refs?.length || ask.includeCastRefs)
      ? requestFor(projectId, ask, Math.max(ask.refs?.length ?? 0, fewestStillRouteRefs()))
      : req;
  const states = connectedStates();
  const adaptedRequests = new Map<string, FullRequest>();
  const choices = chooseModels(CATALOG, probe, states, [], preferredProvider(req.op, states), (model) => {
    const adapted = videoRequest(projectId, ask, probe, model);
    if (adapted.op === "video" && adapted !== req) adaptedRequests.set(model.id, adapted);
    return adapted;
  });
  // Auto must submit the same stretch it priced, including a model-specific extension tail.
  return { req: adaptedRequests.get(ask.model ?? choices.auto?.model ?? "") ?? req, choices };
}

/** What the agent's jobs (and the services its tools used) have cost so far in its current turn (nothing when it isn't the agent's turn). */
export function spentThisTurn(projectId: string): number {
  const turn = loadFile(projectId).doc.turn;
  if (turn?.who !== "agent") return 0;
  const spent = listJobs(projectId)
    .filter((j) => j.createdAt >= turn.since && counts(j))
    .reduce((sum, j) => sum + (j.usd ?? 0), 0);
  return Math.round((spent + ledgerSince(turn.since, projectId)) * 1000) / 1000;
}

/**
 * What making has cost since a time, in every project: the estimates of the takes asked for, less the ones that failed
 * or were stopped before they were made, and what other services cost (cleaning sound, restoring, transcribing).
 */
export function spentSince(since: string): number {
  const spent = listProjects()
    .flatMap((p) => listJobs(p.id))
    .filter((j) => j.createdAt >= since && counts(j))
    .reduce((sum, j) => sum + (j.usd ?? 0), 0);
  return Math.round((spent + ledgerSince(since)) * 1000) / 1000;
}

/**
 * Refuses something that would cost `usd` when it'd go over the spending limit, or (with `spendable`) over what the
 * agent may still spend this turn without asking.
 */
export function assertSpendable(usd: number, opts: { spendable?: number } = {}) {
  const limit = readSettings().make?.limit;
  if (limit) {
    const spent = spentSince(limit.since);
    if (spent + usd > limit.usd + 1e-9)
      throw new Error(
        `This is about $${usd.toFixed(2)}, and $${spent.toFixed(2)} of the $${limit.usd.toFixed(2)} spending limit (since ${limit.since.slice(0, 16).replace("T", " ")}) is already spent. The person can raise it in Settings.`,
      );
  }
  if (opts.spendable !== undefined && usd > opts.spendable + 1e-9)
    throw new Error(
      `This is about $${usd.toFixed(2)}, and only $${Math.max(0, opts.spendable).toFixed(2)} more can be spent this turn without asking (the person allows $${turnBudget().toFixed(2)} a turn). Ask first: a choose hand-off whose option carries this request as make, so the card shows what it sends and costs.`,
    );
}

/** How much the agent may spend in a turn before asking. */
export const turnBudget = () => readSettings().make?.turnBudgetUsd ?? 5;

/** A request checked and ready to start: what it asks, the model it goes to, and where that runs. */
type Plan = { ask: MakeAsk; req: FullRequest; fit: FitOk; shape: string; lint: PromptLint[] };

/** Checks a request and picks its model (the one asked for, else Auto), without starting anything. */
export function previewTake(projectId: string, ask: MakeAsk): Plan & { take: PlannedTake } {
  const { req, choices } = makeChoices(projectId, ask);
  const where = ask.shot ? `Shot "${ask.shot}": ` : "";
  if (!req.prompt) throw new Error(`${where}say what to make: a prompt, or a shot whose description says it`);
  const { project } = loadProject(projectId, ask.cut);
  for (const id of [req.start, req.end, ...packedRefAssets(req.packedRefs, req.refs)].filter((x): x is string => !!x)) {
    const a = project.assets.find((x) => x.id === id);
    if (!a) throw new Error(`${where}no asset "${id}"`);
    if (a.kind !== "image") throw new Error(`${where}"${id}" is a ${a.kind}; start frames, end frames and references are pictures`);
  }
  if (ask.shot) {
    const c = project.shots.find((s) => s.id === ask.shot)!.content;
    if (c.kind !== "placeholder" && c.kind !== "generated") throw new Error(`Shot "${ask.shot}" is a ${c.kind} shot; takes are for placeholder and generated shots`);
  }
  const states = connectedStates();
  const preferred = preferredProvider(req.op, states);
  let full = req;
  let fit: FitOk | undefined;
  if (ask.model) {
    const model = CATALOG.find((m) => m.id === ask.model);
    if (!model) throw new Error(`No model "${ask.model}"; list_models names them`);
    const probe =
      full.op === "image" && (!ask.refs?.length || ask.includeCastRefs)
        ? requestFor(projectId, ask, Math.max(ask.refs?.length ?? 0, fewestStillRouteRefs()))
        : full;
    let f = fitModel(model, probe, states, preferred);
    // If a route has a tighter ref cap than the initial pack (e.g. Antigravity's 3-ref cap with 2 decoupled characters),
    // re-pack into procedural composites for that model/route before rejecting.
    if (!f.ok && f.why.kind === "fit" && full.op === "image" && (!ask.refs?.length || ask.includeCastRefs) && (full.packedRefs?.length ?? full.refs?.length ?? 0) > 1) {
      const matchRoute = ask.via ? model.routes.find((r) => r.via === ask.via) : model.routes.find((r) => states[r.via]?.state === "ready");
      const cap = matchRoute?.takes?.refs ?? model.takes.refs ?? 0;
      if (cap > 0) {
        const compressed = requestFor(projectId, ask, { pictures: cap, strategy: ask.castPack ?? castPackFor(model, matchRoute) });
        const retry = fitModel(model, compressed, states, preferred);
        if (retry.ok) [full, f] = [compressed, retry];
      }
    }
    if (!f.ok) throw new Error(`${where}${model.label} can't make this: ${f.why.reason}`);
    fit = f;
  } else {
    fit = choices.auto;
    if (!fit && full.op === "image" && (!ask.refs?.length || ask.includeCastRefs) && (full.packedRefs?.length ?? 0) > 1) {
      // Check if a tight-cap ready route (e.g. 3-ref plan) can run once decoupled characters are composited.
      const compressed = requestFor(projectId, ask, { pictures: Math.max(ask.refs?.length ?? 0, 3) });
      const retryChoices = chooseModels(CATALOG, compressed, states, [], preferred);
      if (retryChoices.auto) [full, fit] = [compressed, retryChoices.auto];
    }
    if (!fit) {
      if (choices.ready.length) throw new Error(`${where}choose a model explicitly for this request: ${choices.ready.map((r) => r.model).join(", ")}`);
      const why = [...choices.setup, ...choices.unfit].map((f) => (f.ok ? "" : `${f.label}: ${f.why.reason}`)).filter(Boolean);
      throw new Error(why.length ? `${where}nothing can make this now. ${why.join(". ")}.` : `No model makes ${req.op === "image" ? "images" : "video"}`);
    }
  }
  // Picked: tailor cast reference packaging to this exact model + route's strategy and ref cap (separate face + outfit,
  // single portrait + outfit for grid-sensitive models, or procedural composite when ref slots are tight).
  const model = CATALOG.find((m) => m.id === fit!.model)!;
  const pickedRoute = model.routes.find((r) => r.via === fit!.route && r.endpoints[shapeOf(full, model)] === fit!.endpoint);
  const routeCap = pickedRoute?.takes?.refs ?? model.takes.refs ?? 0;
  const strategy = ask.castPack ?? castPackFor(model, pickedRoute);
  if (full.op === "image" && (!ask.refs?.length || ask.includeCastRefs) && routeCap > 0) {
    const tailored = requestFor(projectId, ask, { pictures: routeCap, strategy });
    const f = fitModel(model, { ...tailored, via: fit!.route }, states, preferred);
    if (f.ok && (tailored.sent !== full.sent || JSON.stringify(tailored.packedRefs ?? tailored.refs) !== JSON.stringify(full.packedRefs ?? full.refs))) {
      [full, fit] = [tailored, f];
    }
  } else if (
    full.op === "video" &&
    !model.takes.maxTotalRefs &&
    !(full.extend && pickedRoute?.endpoints.extend && !model.takes.previousVideo) &&
    !(full.end && !full.start) &&
    !ask.sheet &&
    !full.draft &&
    !full.clip &&
    !full.drive &&
    !full.speech &&
    routeCap > 0 &&
    (!!pickedRoute?.endpoints.refs || !!pickedRoute?.endpoints.camera) &&
    (ask.includeCastRefs || (!ask.refs?.length && !full.start && !full.refs?.length && (!!full.camera || !!full.audioRefs?.length || !!full.videoRefs?.length || !!ask.model)))
  ) {
    // Reference-to-video, camera blockouts, and start+refs (Kling 4.0) receive packed cast refs tailored to routeCap.
    const frameImages = full.start && model.takes.startWithRefs ? 1 + (full.end ? 1 : 0) : 0;
    const room = Math.max(0, routeCap - frameImages - (isCameraSheet(full.camera) ? 1 : 0));
    if (room > 0 && (!full.start || model.takes.startWithRefs)) {
      const withCast = requestFor(projectId, { ...ask, model: model.id }, { pictures: room, strategy, videoAutoRefs: true });
      if (withCast.packedRefs?.length) {
        const f = fitModel(model, { ...withCast, via: fit!.route }, states, preferred);
        if (f.ok) [full, fit] = [withCast, f];
      }
    }
  }
  const route = model.routes.find((r) => r.via === fit!.route && r.endpoints[shapeOf(full, model)] === fit!.endpoint)!;
  // Match the start board to a supported output shape, including portrait boards.
  if (full.start && (model.id === "magi-2" || model.id === "muse-video-2")) {
    const board = project.assets.find((a) => a.id === full.start);
    const format = project.formats[0]!;
    fit = { ...fit, aspect: aspectOf(board?.width ?? format.width, board?.height ?? format.height, model.aspects) };
  }
  if (fit.route === "muse-code" && full.op === "image") full.sent = museCodeImagePrompt(full.sent, fit.aspect);
  else if (model.id === "muse-image-2" && full.refs?.length) full.sent = metaImagePrompt(full.sent);
  const picked = { ask, req: full, fit, shape: route.shape };
  const take = describeTake(project.cut.id, picked);
  const lint = take.lint ?? [];
  const error = lint.find((l) => l.severity === "error");
  if (error) throw new Error(where + error.message);
  return { ...picked, take, lint };
}

type PassEstimate = {
  usd: number;
  made: number;
  /** Bind a quote against a subscription to that plan even if a key becomes the next Auto pick. */
  onPlan?: Record<string, { model: string; via: string }>;
};
type ModelEstimate = PassEstimate & { model: string; label: string; unfit: { shot?: string; reason: string }[] };
export type MakeEstimate = {
  rows: ModelEstimate[];
  auto: PassEstimate;
  problems: { shot?: string; reason: string }[];
};

function includeTake(total: PassEstimate, fit: FitOk, shot?: string) {
  total.usd = Math.round((total.usd + (fit.usd ?? 0)) * 1000) / 1000;
  total.made++;
  if (shot && PLAN_ROUTES.includes(fit.route)) {
    (total.onPlan ??= Object.create(null))[shot] = { model: fit.model, via: fit.route };
  }
}

/** Estimate a whole pass over a cut with each model and with Auto choosing per shot. */
export function estimate(projectId: string, asks: MakeAsk[]): MakeEstimate {
  const out = new Map<string, ModelEstimate>();
  const auto: PassEstimate = { usd: 0, made: 0 };
  // A shot that can't be asked for at all (no board yet to start from) is a problem with that shot, not the pass.
  const problems: { shot?: string; reason: string }[] = [];
  for (const ask of asks) {
    let choices: Choices;
    try {
      choices = makeChoices(projectId, ask).choices;
    } catch (err) {
      problems.push({ shot: ask.shot, reason: err instanceof Error ? err.message : String(err) });
      continue;
    }
    if (choices.auto) includeTake(auto, choices.auto, ask.shot);
    for (const f of [...choices.ready, ...choices.setup, ...choices.unfit]) {
      const row: ModelEstimate = out.get(f.model) ?? { model: f.model, label: f.label, usd: 0, made: 0, unfit: [] };
      if (f.ok) includeTake(row, f, ask.shot);
      else row.unfit.push({ shot: ask.shot, reason: f.why.reason });
      out.set(f.model, row);
    }
  }
  return { rows: [...out.values()], auto, problems };
}

/**
 * Starts the takes requests ask for: checks every one first (so a pass over many shots starts all or nothing), then
 * saves a job for each take and sets them going. Returns at once; the takes land in the project as they finish. With
 * `spendable`, requests estimated to cost more than that in all are refused before anything is sent.
 */
export function startMakeAll(projectId: string, asks: MakeAsk[], opts: { spendable?: number } = {}): { plans: (Plan & { jobs: MakeJob[] })[]; usd: number } {
  // Validate the adapter's expanded prompt for every request before writing even the first job.
  const plans = asks.map((ask) => previewTake(projectId, ask));
  const usd = Math.round(plans.reduce((sum, p) => sum + (p.fit.usd ?? 0), 0) * 1000) / 1000;
  assertSpendable(usd, opts);
  const cut = loadProject(projectId, asks[0]?.cut).project.cut.id;
  const now = new Date().toISOString();
  const started = plans.map((p) => {
    const count = Math.max(1, p.req.count ?? 1);
    const batch = newId("b");
    const parsedSheet = p.ask.sheet ? parseCastKey(p.ask.sheet) : undefined;
    const sheetBase = parsedSheet ? (parsedSheet.variant ? `${parsedSheet.id}/${parsedSheet.variant}` : parsedSheet.id) : undefined;
    const sheetMember = parsedSheet ? loadProject(projectId, p.ask.cut).project.cast?.find((m) => m.id === parsedSheet.id) : undefined;
    const viewId = p.ask.view ?? parsedSheet?.view;
    const sheetKind = sheetMember ? effectiveSheetKind(sheetMember, { ...p.ask, view: viewId }) : undefined;
    const jobs = Array.from({ length: count }, () =>
      saveJob(projectId, {
        id: newId("j"),
        batch,
        cut: p.ask.cut ?? cut,
        shot: p.ask.shot,
        sheet: sheetBase,
        ...(sheetKind ? { sheetKind } : {}),
        ...(viewId ? { view: viewId } : sheetKind === "set-hero" ? { view: setAnchorView(sheetMember!)?.id ?? "master" } : {}),
        ...(sheetKind === "portrait" ? { portrait: true as const } : {}),
        op: p.req.op,
        quality: p.req.op === "video" ? p.req.quality : undefined,
        model: p.fit.model,
        route: p.fit.route,
        endpoint: p.fit.endpoint,
        shape: p.shape,
        request: {
          prompt: p.req.prompt,
          sent: p.req.sent !== p.req.prompt ? p.req.sent : undefined,
          cast: p.req.cast.length ? p.req.cast : undefined,
          start: p.req.start,
          end: p.req.end,
          refs: p.req.refs,
          ...(p.req.packedRefs?.length ? { packedRefs: p.req.packedRefs } : {}),
          ...(p.req.drive ? { drive: p.req.drive } : {}),
          ...(p.req.speech ? { speech: p.req.speech } : {}),
          ...(p.req.clip ? { clip: p.req.clip } : {}),
          ...(p.req.camera ? { camera: p.req.camera } : {}),
          ...((p.req.cameraKind ?? p.ask.cameraKind) ? { cameraKind: p.req.cameraKind ?? p.ask.cameraKind } : {}),
          ...(p.ask.cameraFile ? { cameraFile: p.ask.cameraFile } : {}),
          ...(p.req.audioRefs?.length ? { audioRefs: p.req.audioRefs } : {}),
          ...(p.req.videoRefs?.length ? { videoRefs: p.req.videoRefs } : {}),
          ...(p.req.extend ? { extend: p.req.extend } : {}),
          ...(p.req.multiShot ? { multiShot: true } : {}),
          ...(p.req.rawPrompt ? { rawPrompt: true } : {}),
          ...(p.req.editDepth !== undefined ? { editDepth: p.req.editDepth } : {}),
          ...(p.req.rootAsset ? { rootAsset: p.req.rootAsset } : {}),
          ...(p.req.draft ? { draft: p.req.draft } : {}),
          seconds: p.fit.seconds,
          aspect: p.fit.aspect,
          seed: !p.req.draft && takesSeed(p.shape) ? randomInt(2 ** 31) : undefined,
          shotSeconds: p.req.seconds,
        },
        ...(p.ask.versionOf ? { versionOf: p.ask.versionOf } : {}),
        usd: p.fit.usd === undefined ? undefined : Math.round((p.fit.usd / count) * 1000) / 1000,
        status: "queued",
        createdAt: now,
        updatedAt: now,
      }),
    );
    return { ...p, jobs };
  });
  void driveJobs(projectId);
  return { plans: started, usd };
}

/**
 * What a request would send, without sending anything: checked as generate checks it (so one that can't be made says
 * why), with the model it goes to, where that runs and what it costs, every picture that goes with it named for its
 * part, the blockout or clip it follows, and the words as that service gets them. A hand-off option carries this, so
 * the person can look it over before it's paid for; picking it starts the same request (startPlanned).
 */
export function planTake(projectId: string, ask: MakeAsk): PlannedTake {
  return previewTake(projectId, ask).take;
}

function describeTake(cut: string, { ask, req: r, fit, shape }: Omit<Plan, "lint">): PlannedTake {
  // The request is built for its service as it would be when sent, with each picture standing in for where it'd be
  // uploaded: the pictures found in it are the ones that go (a start frame and references don't go together on some),
  // and its words are the ones the service reads, with what's added about the pictures and the blockout.
  const tag = (id: string) => `beatsheet:${id}`;
  const packedTag = (p: PackedRef) =>
    p.kind === "composite"
      ? `beatsheet:composite:${p.face}:${p.outfit}`
      : p.kind === "set-sheet"
        ? `beatsheet:setsheet:${p.views.map((v) => v.asset).join(",")}`
        : tag(p.asset);
  const refTags = r.packedRefs?.length ? r.packedRefs.map(packedTag) : r.refs?.map(tag);
  const sheet = isCameraSheet(r.camera);
  const camKind = r.cameraKind ?? ask.cameraKind;
  const stand = {
    prompt: `${r.sent ?? r.prompt}${sheet ? SHEET_LINE : ""}`,
    quality: r.quality,
    seconds: fit.seconds,
    aspect: fit.aspect,
    ...(r.draft ? { draftId: r.draft.id } : {}),
    start: r.draft ? undefined : r.start && tag(r.start),
    end: r.draft ? undefined : r.end && tag(r.end),
    refs: r.draft ? undefined : sheet ? ["beatsheet:camera-sheet", ...(refTags ?? [])] : refTags,
    camera: r.draft ? undefined : r.camera && !sheet ? { url: "beatsheet:camera", blockout: isCameraBlockout(r.camera), ...(camKind ? { kind: camKind } : {}) } : undefined,
    video: r.draft ? undefined : r.drive || r.clip ? "beatsheet:clip" : undefined,
    audio: r.draft ? undefined : r.speech ? "beatsheet:sound" : undefined,
    audioRefs: r.draft ? undefined : r.audioRefs?.map((a, i) => ({ url: `beatsheet:audio-${i}`, role: audioRefRole(a), label: a.label })),
    videoRefs: r.draft
      ? undefined
      : r.videoRefs?.map((v, i) => ({
          url: `beatsheet:video-${i}`,
          role: v.kind === "clip" ? (v.role ?? "reference") : v.kind,
          label: v.label,
        })),
    muteAudio: r.draft ? undefined : hasTimelineAudioRef(r.audioRefs) || undefined,
  };
  let built: Record<string, unknown> | undefined;
  if (fit.route === "tein") {
    // Like stepTein, append voice-only audio as video references after any regular ones.
    const voices = stand.audioRefs?.filter((a) => a.role === "voice").map((a) => ({ ...a, role: "voice-video" as const }));
    built = teinInput(shape, fit.endpoint, { ...stand, audioRefs: undefined, videoRefs: [...(stand.videoRefs ?? []), ...(voices ?? [])] });
  } else if (fit.route === "fal") built = falInput(shape, stand);
  else if (nativeMuseVideo(fit)) built = metaVideoInput(stand);
  else if (fit.route === "runway") built = runwayInput(shape, fit.endpoint, { ...stand, refs: r.op === "video" && r.start && shape !== "kling_4" ? undefined : stand.refs }).body;
  else if (fit.route === "higgsfield") built = higgsfieldInput(shape, fit.endpoint, { ...stand, refs: r.start && shape !== "kling-v4.0" ? undefined : stand.refs }).body;
  else if (fit.route === "openrouter")
    built =
      r.op === "image"
        ? openrouterImageInput(shape, fit.endpoint, stand)
        : openrouterVideoInput(shape, fit.endpoint, { ...stand, refs: r.start ? undefined : stand.refs });
  const sent = built && JSON.stringify(built);
  const refParts = r.packedRefs?.length
    ? r.packedRefs.map((p) =>
        p.kind === "composite"
          ? {
              asset: p.face,
              as: "ref" as const,
              role: p.role,
              composite: { face: p.face, outfit: p.outfit, mode: p.mode },
              _tag: packedTag(p),
            }
          : p.kind === "set-sheet"
            ? {
                asset: p.views[0]!.asset,
                as: "ref" as const,
                role: p.role,
                _tag: packedTag(p),
              }
            : { asset: p.asset, as: "ref" as const, ...(p.role ? { role: p.role } : {}), _tag: packedTag(p) },
      )
    : (r.refs ?? []).map((asset) => ({ asset, as: "ref" as const, _tag: tag(asset) }));
  const parts = [
    ...(r.start ? [{ asset: r.start, as: "start" as const, _tag: tag(r.start) }] : []),
    ...(r.end ? [{ asset: r.end, as: "end" as const, _tag: tag(r.end) }] : []),
    ...refParts,
  ];
  const told = built && [built.prompt, built.promptText, built.text].find((x): x is string => typeof x === "string");
  const free = PLAN_ROUTES.includes(fit.route) || fit.route === "comfy";
  // A pure lip-sync endpoint may only take video and audio. Don't show it receiving direction it ignores.
  const finalTold = r.draft ? `Finalize 480p draft ${r.draft.asset} at 1080p: ${r.prompt}` : (told ?? (built && r.speech ? "" : r.sent));
  const fitModelObj = CATALOG.find((m) => m.id === fit.model);
  const finalLint = r.draft ? [] : lintPrompt({
    model: fit.model,
    op: r.op,
    prompt: finalTold,
    seconds: fit.seconds,
    hasAttachedAudio: !!(r.audioRefs?.length || r.speech || r.videoRefs?.some((v) => v.kind === "cast-video" || (v.kind === "clip" && v.keepAudio !== false))),
    editDepth: r.editDepth,
    maxPromptChars: fitModelObj?.maxPromptChars,
  });
  // A complete prompt may name slots by hand. Count the actual packed inputs, not the
  // original assets (one composite is one picture, and a camera sheet goes first).
  if (!r.draft && finalTold) {
    const slots = {
      image: (sheet ? 1 : 0) + refParts.filter((p) => !sent || sent.includes(JSON.stringify(p._tag))).length,
      // Meta recommends "the previous video" for a continuation, but its schema also
      // accepts the next numbered slot after the regular reference videos.
      video: Number(!!stand.camera) + (stand.videoRefs?.length ?? 0) + (fit.route === "tein" ? (r.audioRefs?.filter(isVoiceAudioRef).length ?? 0) : 0),
      audio: fit.route === "tein" ? 0 : stand.audioRefs?.length ?? 0,
    };
    const missing = new Set<string>();
    const museVideo = fit.model === "muse-video-2";
    for (const match of (museVideo ? finalTold : r.prompt).matchAll(/(?:@|\b)(Image|Video|Audio) *(\d+)\b/gi)) {
      if (!match[0].startsWith("@") && !r.rawPrompt) continue;
      const kind = match[1]!.toLowerCase() as keyof typeof slots;
      if (+match[2]! < 1 || +match[2]! > slots[kind]) missing.add(match[0]);
    }
    if (missing.size) finalLint.push({
      id: "missing-reference",
      severity: museVideo && [...missing].some((tag) => /^@(Image|Video|Audio)\d+$/.test(tag)) ? "error" : "warn",
      message: `No reference slot for ${[...missing].slice(0, 8).join(", ")}. Check the packed order before generating.`,
      detail: `Packed ${slots.image} picture, ${slots.video} video and ${slots.audio} audio references. Locked frames are separate.`,
    });
  }
  return {
    ask: ask as Record<string, unknown>,
    op: r.op,
    cut,
    ...(ask.shot ? { shot: ask.shot } : {}),
    ...(ask.sheet ? { sheet: ask.sheet } : {}),
    model: fit.model,
    label: fit.label,
    where: fit.where,
    ...(free ? { usd: 0 } : fit.usd !== undefined ? { usd: fit.usd } : {}),
    count: Math.max(1, r.count ?? 1),
    ...(fit.seconds !== undefined ? { seconds: fit.seconds } : {}),
    ...(fit.aspect ? { aspect: fit.aspect } : {}),
    pictures: r.draft ? [] : (sent ? parts.filter((p) => sent.includes(JSON.stringify(p._tag))) : parts).map(({ _tag: _drop, ...p }) => p),
    ...(r.camera ? { camera: r.camera } : {}),
    ...(r.drive ? { drive: r.drive } : {}),
    ...(r.clip ? { clip: r.clip } : {}),
    ...(r.speech ? { speech: r.speech } : {}),
    ...(r.audioRefs?.length ? { audioRefs: r.audioRefs } : {}),
    ...(r.videoRefs?.length ? { videoRefs: r.videoRefs } : {}),
    ...(r.extend ? { extend: r.extend } : {}),
    ...(r.draft ? { fromDraft: r.draft.asset } : {}),
    ...(finalLint.length ? { lint: finalLint } : {}),
    told: finalTold,
  };
}

/** What two plans of a take would send differs in: a few words for each difference, none when they're the same. */
export function planChanges(was: PlannedTake, now: PlannedTake): string[] {
  const out: string[] = [];
  if (was.model !== now.model || was.where !== now.where) out.push(`it would go to ${now.label} on ${now.where}, not ${was.label} on ${was.where}`);
  if (was.fromDraft !== now.fromDraft) out.push(now.fromDraft ? `it would finalize draft ${now.fromDraft}` : "it would no longer finalize the draft");
  const pics = (p: PlannedTake) =>
    p.pictures
      .map((x) => `${x.as}:${x.composite ? `${x.composite.mode}:${x.composite.face}+${x.composite.outfit}` : x.asset}${x.role ? `(${x.role})` : ""}`)
      .join(",");
  if (pics(was) !== pics(now)) out.push(`its pictures would be ${now.pictures.map((x) => x.asset).join(", ") || "none"}`);
  if (was.told !== now.told) out.push("its words changed");
  const along = (p: PlannedTake) => JSON.stringify([p.camera, p.drive, p.clip, p.speech, p.audioRefs, p.videoRefs, p.extend]);
  if (along(was) !== along(now)) out.push("the stretch it follows changed");
  if (was.seconds !== now.seconds || was.aspect !== now.aspect || was.count !== now.count) out.push(`it would be ${now.count} × ${now.seconds ?? "?"}s at ${now.aspect ?? "its own shape"}`);
  return out;
}

/**
 * Starts the take a hand-off option planned, now that the person picked it: the same request, planned again first so
 * that what starts is what the card showed. One whose plan has changed since (an asset gone, the shot or the cast
 * changed) isn't started, and says what changed. The person's pick is their go-ahead, so the turn's own budget doesn't
 * apply; the spending limit does.
 */
export function startPlanned(projectId: string, planned: PlannedTake): { jobs: MakeJob[]; usd: number } {
  const ask = planned.ask as MakeAsk;
  const changed = planChanges(planned, planTake(projectId, ask));
  if (changed.length) throw new Error(`What it would send changed since the card was made: ${changed.join("; ")}`);
  const { plans, usd } = startMakeAll(projectId, [ask]);
  return { jobs: plans[0]!.jobs, usd };
}

/** What picking an option that planned a take did: started it (or had already), left it to the agent, or couldn't. */
export type PickStarted = { option: string; label: string } & ({ planned: PlannedTake; jobs: string[]; usd: number; before?: true } | { waiting: true } | { error: string });

/**
 * Starts the takes the picked options planned (their `make`), before the agent hears the answer, so what starts is
 * what the card showed. Not when the person said more than the pick (they may want it changed, and the agent starts
 * it), and never twice: the jobs go on the option, and one picked again says it was already started.
 */
export function startPicked(projectId: string, a: { picks?: string[]; also?: Record<string, string[]>; text?: string }): PickStarted[] {
  const ask = loadFile(projectId).doc.turn?.ask;
  if (ask?.kind !== "choose") return [];
  const picked = [
    ...ask.options.filter((o) => a.picks?.includes(o.id)).map((o) => ({ o, q: undefined as string | undefined })),
    ...(ask.questions ?? []).flatMap((q) => q.options.filter((o) => a.also?.[q.id]?.includes(o.id)).map((o) => ({ o, q: q.id }))),
  ].filter(({ o }) => o.make);
  return picked.map(({ o, q }): PickStarted => {
    const make = o.make!;
    const was = { option: o.id, label: o.label };
    if (make.started?.length) return { ...was, planned: make, jobs: make.started, usd: make.usd ?? 0, before: true };
    if (a.text?.trim()) return { ...was, waiting: true };
    try {
      const { jobs, usd } = startPlanned(projectId, make);
      const ids = jobs.map((j) => j.id);
      updateFile(projectId, (d) => {
        const now = d.turn?.ask;
        if (now?.kind !== "choose") return;
        const options = q ? now.questions?.find((x) => x.id === q)?.options : now.options;
        const made = options?.find((x) => x.id === o.id)?.make;
        if (made) made.started = ids;
      });
      return { ...was, planned: make, jobs: ids, usd };
    } catch (err) {
      return { ...was, error: err instanceof Error ? err.message : String(err) };
    }
  });
}

/** Starts the takes one request asks for (see startMakeAll). */
export function startMake(projectId: string, ask: MakeAsk, opts: { spendable?: number } = {}): { fit: FitOk; jobs: MakeJob[]; lint: PromptLint[] } {
  const { plans } = startMakeAll(projectId, [ask], opts);
  return { fit: plans[0]!.fit, jobs: plans[0]!.jobs, lint: plans[0]!.lint };
}

/** Stops jobs that haven't finished. The service is asked to drop them too; one already running may still bill. */
export async function cancelJobs(projectId: string, ids: string[]): Promise<MakeJob[]> {
  const jobs = ids.map((id) => readJob(projectId, id)).filter((j): j is MakeJob => !!j && isOpen(j));
  const keys = new Map<string, string | undefined>();
  for (const route of new Set(jobs.filter((j) => j.remote).map((j) => j.route))) keys.set(route, await getSecret(route));
  const out: MakeJob[] = [];
  for (const job of jobs) {
    const key = keys.get(job.route);
    // OpenRouter and Meta have no remote video cancel endpoint. Stop tracking locally.
    if (job.remote && key && job.route !== "openrouter" && job.route !== "meta")
      await (job.route === "tein" ? teinCancel : job.route === "runway" ? runwayCancel : job.route === "higgsfield" ? higgsfieldCancel : falCancel)(key, job.remote);
    if (job.comfy) await comfyCancel(job.comfy.url, job.comfy.id);
    const current = readJob(projectId, job.id) ?? job;
    if (!isOpen(current)) continue;
    const mayBill = current.route === "meta" && current.op === "video" && current.status === "running";
    out.push(saveJob(projectId, { ...current, status: "canceled", ...(mayBill ? { charged: true } : {}) }));
  }
  return out;
}

/**
 * Moves the jobs still being made along with a cast member (or variant) that was renamed: a sheet comes in as the
 * renamed one's picture, and takes say who's in them by the new id.
 */
export function renameInJobs(projectId: string, from: string, to: string): number {
  return remapJobs(projectId, castRenaming(from, to));
}

/** Jobs still being made for a look ("cat/heist") that's been merged into the plain one come in as the plain one's. */
export function mergeInJobs(projectId: string, look: string): number {
  return remapJobs(projectId, lookMerging(look));
}

function remapJobs(projectId: string, { key, text }: { key: (key: string) => string; text: (text: string) => string }): number {
  let moved = 0;
  for (const job of listJobs(projectId).filter(isOpen)) {
    const sheet = job.sheet && key(job.sheet);
    const cast = job.request.cast?.map(key);
    const prompt = text(job.request.prompt);
    const audioRefs = job.request.audioRefs?.map((a) => (a.kind === "voice" ? { ...a, cast: key(a.cast) } : a));
    const audioChanged = JSON.stringify(audioRefs) !== JSON.stringify(job.request.audioRefs);
    const videoRefs = job.request.videoRefs?.map((v) => (v.kind !== "clip" ? { ...v, cast: key(v.cast) } : v));
    const videoChanged = JSON.stringify(videoRefs) !== JSON.stringify(job.request.videoRefs);
    if (sheet === job.sheet && prompt === job.request.prompt && cast?.join() === job.request.cast?.join() && !audioChanged && !videoChanged) continue;
    // Read again just before writing: the job may have moved on since the list was read.
    const now = readJob(projectId, job.id) ?? job;
    saveJob(projectId, { ...now, ...(sheet ? { sheet } : {}), request: { ...now.request, prompt, ...(cast ? { cast } : {}), ...(audioRefs ? { audioRefs } : {}), ...(videoRefs ? { videoRefs } : {}) } });
    moved++;
  }
  return moved;
}

/**
 * Tries failed jobs again. One the service had finished is fetched again (results are kept for a while), not made
 * again; one it never made is sent again, and costs again.
 */
export function retryJobs(projectId: string, ids: string[]): MakeJob[] {
  const out: MakeJob[] = [];
  for (const id of ids) {
    const job = readJob(projectId, id);
    if (!job || job.status !== "failed") continue;
    // A status lookup can fail while the paid generation is still in progress.
    const kept = (job.route === "meta" && job.remote) || (job.charged && (job.remote || job.comfy || (job.file && existsSync(job.file))));
    const again = kept ? { ...job, status: "running" as const } : { ...job, status: "queued" as const, remote: undefined, once: undefined, comfy: undefined, file: undefined, charged: undefined };
    out.push(saveJob(projectId, { ...again, error: undefined }));
  }
  if (out.length) void driveJobs(projectId);
  return out;
}

// ---- Driving the jobs.

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === "EPERM";
  }
};

/** Takes a job for this process, unless another process that's still running has it. */
function claim(projectId: string, id: string): boolean {
  const lock = lockFile(projectId, id);
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const fd = openSync(lock, "wx");
      writeFileSync(fd, String(process.pid));
      closeSync(fd);
      return true;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err;
      let pid = 0, age = 0;
      try {
        pid = Number(readFileSync(lock, "utf8"));
        age = Date.now() - statSync(lock).mtimeMs;
      } catch {
        continue;
      }
      if (pid === process.pid) return true;
      // An empty lock is one being written right now.
      if (!pid || (alive(pid) && age < STALE_MS)) return false;
      try {
        unlinkSync(lock);
      } catch {
        // Someone else cleared it first.
      }
    }
  }
  return false;
}

function release(projectId: string, id: string) {
  try {
    if (Number(readFileSync(lockFile(projectId, id), "utf8")) === process.pid) unlinkSync(lockFile(projectId, id));
  } catch {
    // Already gone.
  }
}

const driving = new Map<string, Promise<void>>();
const again = new Set<string>();

/**
 * Drives a project's unfinished jobs until they're done: sends what hasn't been sent, follows what has, and brings in
 * what's finished. Safe to call often (the studio does on every open, the tools on every call): one driver per
 * project per process, and jobs another live process has are left to it.
 */
export function driveJobs(projectId: string): Promise<void> {
  const running = driving.get(projectId);
  if (running) {
    again.add(projectId);
    return running;
  }
  const p = drive(projectId)
    .catch((err) => console.error(`beatsheet: making for ${projectId} stopped: ${err instanceof Error ? err.message : String(err)}`))
    .finally(() => {
      driving.delete(projectId);
      if (again.delete(projectId)) void driveJobs(projectId);
    });
  driving.set(projectId, p);
  return p;
}

async function drive(projectId: string) {
  const tries = new Map<string, number>();
  for (;;) {
    const mine = listJobs(projectId).filter((j) => isOpen(j) && claim(projectId, j.id));
    if (!mine.length) return;
    const keys = new Map<string, Promise<string | undefined>>();
    const keyFor = (route: string) => keys.get(route) ?? keys.set(route, getSecret(route)).get(route)!;
    await Promise.all(
      mine.map(async (job) => {
        if (job.route === "meta" && job.remote && !job.charged && Date.now() - Date.parse(job.updatedAt) < META_POLL_MS) return;
        // Preparing up to 20 pictures, five video clips and audio can outlast the claim on any Muse route.
        const beat = job.model === "muse-video-2" ? keepClaim(projectId, job.id) : undefined;
        try {
          await step(projectId, job, KEYLESS_ROUTES.includes(job.route) ? undefined : await keyFor(job.route));
          tries.delete(job.id);
        } catch (err) {
          const n = (tries.get(job.id) ?? 0) + 1;
          tries.set(job.id, n);
          const final = !(err instanceof FalError) || err.final || n >= MAX_TRIES;
          if (final) {
            const current = readJob(projectId, job.id) ?? job;
            if (isOpen(current)) saveJob(projectId, {
              ...current, status: "failed", error: err instanceof Error ? err.message : String(err),
              ...(err instanceof MetaGenerationFailed ? { remote: undefined } : {}),
            });
          }
        } finally {
          if (beat) clearInterval(beat);
        }
        const now = readJob(projectId, job.id);
        if (!now || !isOpen(now)) release(projectId, job.id);
        else utimesSync(lockFile(projectId, job.id), new Date(), new Date());
      }),
    );
    await new Promise((r) => setTimeout(r, POLL_MS));
  }
}

/**
 * Resolves a job's reference pictures (supporting decoupled face/outfit sheets and procedural composites) into ready
 * local files, validates every referenced asset still exists in the project, and transforms each file (upload, data
 * URL, or file path).
 */
async function prepareJobRefs<T>(
  project: Project,
  dir: string,
  r: MakeJob["request"],
  transform: (file: string, ref: PackedRef, index: number) => Promise<T> | T,
): Promise<T[] | undefined> {
  const packed: PackedRef[] = r.packedRefs?.length
    ? r.packedRefs
    : (r.refs ?? []).map((asset) => ({ kind: "asset" as const, asset }));
  if (!packed.length) return undefined;
  for (const id of packedRefAssets(r.packedRefs, r.refs)) {
    if (!project.assets.some((x) => x.id === id)) throw new FalError(`The picture "${id}" isn't in the project any more`, true);
  }
  return Promise.all(
    packed.map(async (p, i) => {
      const file = await resolvePackedRef(project, dir, p, r.cast);
      return transform(file, p, i);
    }),
  );
}

/** One step of a job: send it, or ask where it is, or bring in what it made. */
async function step(projectId: string, job: MakeJob, key: string | undefined) {
  if (job.route === "comfy") return stepComfy(projectId, job);
  const plan = PLAN_ROUTES.includes(job.route);
  if (!key && !job.file && !plan) {
    const name = SERVICES.find((s) => s.id === job.route)?.label ?? job.route;
    throw new FalError(`Making this needs a ${name} key. The person can add one in Settings → Media services.`, true);
  }
  if (nativeMuseVideo(job)) return stepMuseVideo(projectId, job, key);
  if (DIRECT.includes(job.route) || plan) return stepDirect(projectId, job, key);
  if (job.route === "tein" && key) return stepTein(projectId, job, key);
  if (job.route === "runway" && key) return stepRunway(projectId, job, key);
  if (job.route === "higgsfield" && key) return stepHiggsfield(projectId, job, key);
  if (job.route === "openrouter" && key) return stepOpenRouter(projectId, job, key);
  if (job.route !== "fal" || !key) throw new FalError(`beatsheet can't run ${job.route} jobs yet`, true);
  if (!job.remote) {
    const r = job.request;
    let input: Record<string, unknown>;
    if (r.draft) {
      input = falInput(job.shape, { prompt: r.prompt, quality: "final", draftId: r.draft.id });
    } else {
      const { project, dir } = loadProject(projectId, job.cut);
      const flux = job.shape === "flux-3.1" || job.shape === "flux-3.1-fast";
      const happy = job.shape === "happywan";
      const videoLimit = flux ? { most: 50_000_000, said: "FLUX 3.1 accepts" }
        : happy ? { most: 100_000_000, said: "HappyWan accepts" } : undefined;
      const uploadFile = (file: string, mb?: number) => {
        if (mb && statSync(file).size > mb * 1_000_000) throw new FalError(`"${basename(file)}" exceeds this model's ${mb} MB limit. Use a smaller reference.`, true);
        return falUpload(key, file);
      };
      const uploadPicture = (file: string) => uploadFile(file, flux || happy ? 20 : undefined);
      const upload = (id: string) => {
        const a = project.assets.find((x) => x.id === id);
        if (!a) throw new FalError(`The picture "${id}" isn't in the project any more`, true);
        return uploadPicture(assetPath(project, dir, a));
      };
      // A cast member's own photos go cut out, and decoupled face+outfit pairs composite procedurally when packed that way.
      const baseRefs = await prepareJobRefs(project, dir, r, uploadPicture);
      const cam = await cameraArgs(projectId, project, dir, job, r.camera && isCameraSheet(r.camera) ? uploadPicture : uploadFile, baseRefs, videoLimit);
      const aud = await audioRefArgs(project, dir, job, (f) => uploadFile(f, happy ? 15 : flux ? 20 : undefined), ".wav");
      const vids = await videoRefArgs(project, dir, job, uploadFile, videoLimit);
      input = falInput(job.shape, {
        prompt: cam.prompt,
        quality: job.quality,
        seconds: r.seconds,
        aspect: r.aspect,
        seed: r.seed,
        start: r.start && (await upload(r.start)),
        end: r.end && (await upload(r.end)),
        refs: cam.refs,
        video: r.drive ? await falUpload(key, await driveClip(project, dir, job)) : r.clip && (await falUpload(key, await dubClip(project, dir, job))),
        audio: r.speech && (await falUpload(key, await speechSound(project, dir, job, join(dir, ".cache", "speech", `${job.id}.wav`)))),
        audioRefs: aud.audioRefs,
        ...(vids?.length ? { videoRefs: vids } : {}),
        muteAudio: aud.muteAudio,
        camera: cam.camera,
      });
    }
    if (job.model === "muse-video-2" && readJob(projectId, job.id)?.status !== "queued") return;
    const remote = await falSubmit(key, job.endpoint, input);
    updateJob(projectId, job, { status: "running", remote, ...musePrompt(job, input) });
    return;
  }
  const s = await falStatus(key, job.remote);
  if (s.state !== "done") {
    const position = s.state === "queued" ? s.position : undefined;
    if (position !== job.position || job.status !== "running") updateJob(projectId, job, { status: "running", position });
    return;
  }
  if (s.error) throw new FalError(s.error, true);
  if (!job.charged) job = updateJob(projectId, job, { charged: true });
  const out = falOutput(await falResult(key, job.remote!));
  if (!out) throw new FalError("fal finished but didn't send a file", true);
  if (job.shape === "nano-banana-3" && out.usd !== undefined && out.usd !== job.usd) job = updateJob(projectId, job, { usd: out.usd });
  await finish(projectId, job, out);
}

/** Route entry for a job in the catalog, used to check draft-mode retention and finalize support. */
const routeOfJob = (job: Pick<MakeJob, "model" | "route">) =>
  CATALOG.find((m) => m.id === job.model)?.routes.find((r) => r.via === job.route);

/**
 * A job on Tein (tein.ts): its pictures sent up and the request sent under a key saved first, then followed until it's
 * done. Tein says what the take really cost, which replaces the estimate.
 */
async function stepTein(projectId: string, job: MakeJob, key: string) {
  if (!job.remote) {
    const r = job.request;
    let input: Record<string, unknown>;
    if (r.draft) {
      input = teinInput(job.shape, job.endpoint, { prompt: r.prompt, quality: "final", draftId: r.draft.id });
    } else {
      const { project, dir } = loadProject(projectId, job.cut);
      const upload = (id: string) => {
        const a = project.assets.find((x) => x.id === id);
        if (!a) throw new FalError(`The picture "${id}" isn't in the project any more`, true);
        return teinUpload(key, assetPath(project, dir, a));
      };
      // References don't go with a start frame there (teinInput), so they aren't sent up either.
      const baseRefs = r.start ? undefined : await prepareJobRefs(project, dir, r, (file) => teinUpload(key, file));
      const cam = await cameraArgs(projectId, project, dir, job, (f) => teinUpload(key, f), baseRefs);
      const vids = await videoRefArgs(project, dir, job, (f) => teinUpload(key, f));
      const voiceVids = await teinVoiceVideoArgs(project, dir, job, (f) => teinUpload(key, f));
      const allVids = [...(vids ?? []), ...(voiceVids ?? [])];
      input = teinInput(job.shape, job.endpoint, {
        prompt: cam.prompt,
        quality: job.quality,
        seconds: r.seconds,
        aspect: r.aspect,
        start: r.start && (await upload(r.start)),
        end: r.end && (await upload(r.end)),
        refs: cam.refs,
        camera: cam.camera,
        ...(allVids.length ? { videoRefs: allVids } : {}),
      });
    }
    if (!job.once) job = updateJob(projectId, job, { once: randomUUID() });
    const remote = await teinSubmit(key, input, job.once!);
    updateJob(projectId, job, { status: "running", remote });
    return;
  }
  const s = await teinStatus(key, job.remote);
  if (s.state !== "done") {
    if (job.status !== "running" || job.position !== undefined) updateJob(projectId, job, { status: "running", position: undefined });
    return;
  }
  if (s.error) throw new FalError(s.error, true);
  if (!s.url) throw new FalError("Tein finished but didn't send a file", true);
  if (!job.charged || (s.usd !== undefined && s.usd !== job.usd)) job = updateJob(projectId, job, { charged: true, ...(s.usd !== undefined ? { usd: s.usd } : {}) });
  const draftId = !job.request.draft && job.quality !== "final" && routeOfJob(job)?.draft ? job.remote?.id : undefined;
  await finish(projectId, job, { url: s.url, ...(draftId ? { draftId } : {}) });
}

/**
 * A job on Runway (runway.ts): its pictures sent up and the task started, then followed until it's done. Runway says
 * the most a task may cost when it starts and what it did cost when it ends, which replace the estimate. A task its
 * moderation turned down is charged all the same, so it's kept as paid for: trying it again asks after the same task,
 * not for another.
 */
async function stepRunway(projectId: string, job: MakeJob, key: string) {
  if (!job.remote) {
    const r = job.request;
    let input: ReturnType<typeof runwayInput>;
    if (r.draft) {
      input = runwayInput(job.shape, job.endpoint, { prompt: r.prompt, quality: "final", draftId: r.draft.id });
    } else {
      const { project, dir } = loadProject(projectId, job.cut);
      const picture = (id: string) => {
        const a = project.assets.find((x) => x.id === id);
        if (!a) throw new FalError(`The picture "${id}" isn't in the project any more`, true);
        return a;
      };
      const upload = (id: string) => runwayUpload(key, assetPath(project, dir, picture(id)));
      // A clip from a picture comes out the picture's shape. Where Runway wants a size said even so, it's the one
      // nearest the picture's (the cut's, when the picture's isn't known), so little is cropped.
      const first = r.start ? picture(r.start) : undefined;
      const format = project.formats[0]!;
      const shape = first && (first.width && first.height ? aspectOf(first.width, first.height) : aspectOf(format.width, format.height));
      // A clip's references only go with a start frame on models whose Runway route supports both (Kling 4.0).
      const baseRefs = job.op === "video" && r.start && job.shape !== "kling_4" ? undefined : await prepareJobRefs(project, dir, r, (file) => runwayUpload(key, file));
      const cam = await cameraArgs(projectId, project, dir, job, (f) => runwayUpload(key, f), baseRefs);
      const aud = await audioRefArgs(project, dir, job, (f) => runwayUpload(key, f), ".wav");
      const vids = await videoRefArgs(project, dir, job, (f) => runwayUpload(key, f));
      input = runwayInput(job.shape, job.endpoint, {
        prompt: cam.prompt,
        quality: job.quality,
        seconds: r.seconds,
        aspect: r.aspect ?? shape,
        start: r.start && (await upload(r.start)),
        end: r.end && (await upload(r.end)),
        refs: cam.refs,
        audioRefs: aud.audioRefs,
        ...(vids?.length ? { videoRefs: vids } : {}),
        muteAudio: aud.muteAudio,
        camera: cam.camera,
      });
    }
    const { remote, usd } = await runwaySubmit(key, input);
    updateJob(projectId, job, { status: "running", remote, ...(usd !== undefined ? { usd } : {}) });
    return;
  }
  const s = await runwayStatus(key, job.remote);
  if (s.state !== "done") {
    if (job.status !== "running" || job.position !== undefined) updateJob(projectId, job, { status: "running", position: undefined });
    return;
  }
  // What it cost counts whether or not it made anything.
  if (s.usd !== undefined && (s.usd > 0 || !s.error) && (!job.charged || s.usd !== job.usd)) job = updateJob(projectId, job, { charged: true, usd: s.usd });
  if (s.error) throw new FalError(s.error, true);
  if (!s.url) throw new FalError("Runway finished but didn't send a file", true);
  if (!job.charged) job = updateJob(projectId, job, { charged: true });
  const draftId = !job.request.draft && job.quality !== "final" && routeOfJob(job)?.draft ? job.remote?.id : undefined;
  await finish(projectId, job, { url: s.url, ...(draftId ? { draftId } : {}) });
}

/**
 * A job on Higgsfield (higgsfield.ts): its pictures sent up and the job started under the job's own key (so sending it
 * again after a dropped answer starts nothing new), then followed until it's done. A job there doesn't say what it
 * cost, so what Higgsfield says the request will cost this account is asked as it's sent, and replaces the estimate.
 * Nothing is charged for one that fails or that its moderation turns down.
 */
async function stepHiggsfield(projectId: string, job: MakeJob, key: string) {
  if (!job.remote) {
    const r = job.request;
    let input: ReturnType<typeof higgsfieldInput>;
    if (r.draft) {
      input = higgsfieldInput(job.shape, job.endpoint, { prompt: r.prompt, quality: "final", draftId: r.draft.id });
    } else {
      const { project, dir } = loadProject(projectId, job.cut);
      const picture = (id: string) => {
        const a = project.assets.find((x) => x.id === id);
        if (!a) throw new FalError(`The picture "${id}" isn't in the project any more`, true);
        return a;
      };
      const upload = (id: string) => higgsfieldUpload(key, assetPath(project, dir, picture(id)));
      // Give models whose image-to-video defaults to 16:9 (MAGI-2) the board's own shape when aspect was left to the start frame.
      const first = r.start ? picture(r.start) : undefined;
      const format = project.formats[0]!;
      const boardAspect = first && (first.width && first.height ? aspectOf(first.width, first.height) : aspectOf(format.width, format.height));
      // A clip's references only go with a start frame on models whose Higgsfield route supports both (Kling 4.0).
      const baseRefs = r.start && job.shape !== "kling-v4.0" ? undefined : await prepareJobRefs(project, dir, r, (file) => higgsfieldUpload(key, file));
      const cam = await cameraArgs(projectId, project, dir, job, (f) => higgsfieldUpload(key, f), baseRefs);
      const aud = await audioRefArgs(project, dir, job, (f) => higgsfieldUpload(key, f), ".wav");
      const vids = await videoRefArgs(project, dir, job, (f) => higgsfieldUpload(key, f));
      input = higgsfieldInput(job.shape, job.endpoint, {
        prompt: cam.prompt,
        quality: job.quality,
        seconds: r.seconds,
        aspect: r.aspect ?? boardAspect,
        seed: r.seed,
        start: r.start && (await upload(r.start)),
        end: r.end && (await upload(r.end)),
        refs: cam.refs,
        audioRefs: aud.audioRefs,
        ...(vids?.length ? { videoRefs: vids } : {}),
        muteAudio: aud.muteAudio,
        camera: cam.camera,
        // The clip whose movement a take copies (Kling's motion control).
        video: r.drive && (await higgsfieldUpload(key, await driveClip(project, dir, job))),
      });
    }
    if (!job.once) job = updateJob(projectId, job, { once: randomUUID() });
    const usd = await higgsfieldEstimate(key, input);
    const remote = await higgsfieldSubmit(key, input, job.once!);
    updateJob(projectId, job, { status: "running", remote, ...(usd !== undefined ? { usd } : {}) });
    return;
  }
  const s = await higgsfieldStatus(key, job.remote);
  if (s.state !== "done") {
    if (job.status !== "running" || job.position !== undefined) updateJob(projectId, job, { status: "running", position: undefined });
    return;
  }
  if (s.error) throw new FalError(s.error, true);
  if (!s.url) throw new FalError("Higgsfield finished but didn't send a file", true);
  if (!job.charged) job = updateJob(projectId, job, { charged: true });
  const draftId = !job.request.draft && job.quality !== "final" && routeOfJob(job)?.draft ? job.remote?.id : undefined;
  await finish(projectId, job, { url: s.url, ...(draftId ? { draftId } : {}), ...(draftId && s.expiresAt ? { draftExpiresAt: s.expiresAt } : {}) });
}

type OpenRouterStageHost = { host: "fal" | "higgsfield" | "tein"; key: string };

/** Connected providers whose ephemeral upload API returns a public HTTPS URL usable by OpenRouter. */
async function openRouterMediaHosts(kind: "video" | "audio"): Promise<OpenRouterStageHost[]> {
  const saved = readSettings().services;
  const candidates = (kind === "video" ? HTTPS_VIDEO_HOSTS : HTTPS_AUDIO_HOSTS) as readonly ("fal" | "higgsfield" | "tein")[];
  const out: OpenRouterStageHost[] = [];
  for (const host of candidates) {
    if (!saved[host]) continue;
    const key = await getSecret(host);
    if (key) out.push({ host, key });
  }
  return out;
}

function missingOpenRouterHostError(kind: "video" | "audio", blockout?: boolean): FalError {
  if (kind === "video") {
    return new FalError(
      `OpenRouter needs an HTTPS URL for reference video: connect fal, Higgsfield or Tein in Settings → Media services so beatsheet can stage the clip${blockout ? " (or switch the blockout to 16-frame sheet mode)" : ""}.`,
      true,
    );
  }
  return new FalError("OpenRouter needs an HTTPS URL for audio: connect fal or Higgsfield in Settings → Media services so beatsheet can stage it.", true);
}

/**
 * Stages a local video or audio file to a temporary public HTTPS URL via a connected provider's CDN (fal, Higgsfield,
 * or Tein for video), falling through to the next connected host if one upload fails.
 */
async function stageOpenRouterMedia(kind: "video" | "audio", file: string, hosts?: OpenRouterStageHost[], blockout?: boolean): Promise<string> {
  const available = hosts ?? (await openRouterMediaHosts(kind));
  if (!available.length) throw missingOpenRouterHostError(kind, blockout);
  let lastErr: unknown;
  let allFinal = true;
  for (const { host, key } of available) {
    // Skip Tein on fallback if the clip was encoded above Tein's 5.5 MB upload limit.
    if (host === "tein" && lastErr && statSync(file).size > CAMERA_BYTES.tein!.most) continue;
    try {
      const url = host === "fal" ? await falUpload(key, file) : host === "higgsfield" ? await higgsfieldUpload(key, file) : await teinUpload(key, file);
      if (!/^https?:\/\//i.test(url)) throw new FalError(`${host} returned a non-HTTP upload URL`, true);
      return url;
    } catch (err) {
      lastErr = err;
      if (!(err instanceof FalError) || !err.final) allFinal = false;
    }
  }
  const detail = lastErr instanceof Error ? lastErr.message : String(lastErr);
  throw new FalError(`Couldn't stage ${kind === "video" ? "reference video" : "audio"} for OpenRouter (${detail})`, allFinal);
}

/**
 * A job on OpenRouter (openrouter.ts): stills answer synchronously in one request (saved immediately like direct.ts),
 * while video starts an async job followed until completion. Local pictures go inline as base64 data URLs, while
 * reference video (`video_url`) and audio (`audio_url`) require public HTTPS URLs and are staged temporarily via a
 * connected provider's CDN (fal, Higgsfield, or Tein for video). OpenRouter's exact `usage.cost` replaces the estimate.
 */
async function stepOpenRouter(projectId: string, job: MakeJob, key: string) {
  if (job.op === "image") {
    if (job.file) return finish(projectId, job, { file: job.file });
    if (job.status === "running") {
      updateJob(projectId, job, { charged: true });
      throw new FalError("The engine stopped while this was being made, so the picture was lost (and may have been charged). Try again to make it again.", true);
    }
    const { project, dir } = loadProject(projectId, job.cut);
    const r = job.request;
    const refs = await prepareJobRefs(project, dir, r, (file) => openrouterDataUrl(file));
    job = updateJob(projectId, job, { status: "running" });
    const beat = setInterval(() => {
      try {
        utimesSync(lockFile(projectId, job.id), new Date(), new Date());
      } catch {
        // The lock is gone; the job's own save says what happened.
      }
    }, 10_000);
    let out: { bytes: Buffer; contentType: string; usd?: number };
    try {
      out = await openrouterImage(job.shape, job.endpoint, key, { prompt: r.sent ?? r.prompt, aspect: r.aspect, seed: r.seed, refs });
    } catch (err) {
      const now = readJob(projectId, job.id) ?? job;
      if (now.status === "running") saveJob(projectId, { ...now, status: "queued" });
      throw err;
    } finally {
      clearInterval(beat);
    }
    const folder = join(projectDir(projectId), "made", "takes");
    mkdirSync(folder, { recursive: true });
    const file = join(folder, `${job.id}${EXT[out.contentType] ?? ".jpg"}`);
    writeFileSync(file, out.bytes);
    const now = readJob(projectId, job.id) ?? job;
    job = saveJob(projectId, { ...now, file, charged: true, ...(out.usd !== undefined ? { usd: out.usd } : {}) });
    if (now.status === "canceled") return;
    await finish(projectId, job, { file });
    return;
  }
  if (!job.remote) {
    const { project, dir } = loadProject(projectId, job.cut);
    const r = job.request;
    const picture = (id: string) => {
      const a = project.assets.find((x) => x.id === id);
      if (!a) throw new FalError(`The picture "${id}" isn't in the project any more`, true);
      return a;
    };
    const encode = (id: string) => openrouterDataUrl(assetPath(project, dir, picture(id)));
    const needsVideoStage = (!!r.camera && !isCameraSheet(r.camera)) || !!r.videoRefs?.length;
    const needsAudioStage = !!r.audioRefs?.length || !!r.speech;
    // Check that an HTTPS staging host is available before spending time rendering a blockout or mixing audio.
    const videoHosts = needsVideoStage ? await openRouterMediaHosts("video") : undefined;
    if (needsVideoStage && !videoHosts!.length) throw missingOpenRouterHostError("video", isCameraBlockout(r.camera));
    const audioHosts = needsAudioStage ? await openRouterMediaHosts("audio") : undefined;
    if (needsAudioStage && !audioHosts!.length) throw missingOpenRouterHostError("audio");
    const videoLimit =
      needsVideoStage && !videoHosts!.some((h) => h.host === "fal" || h.host === "higgsfield")
        ? { most: CAMERA_BYTES.tein!.most, said: "Tein (staging for OpenRouter) carries" }
        : undefined;
    // Give wide/tall-only models (Gemini Omni) the board's orientation even when aspect was left to the start frame.
    const first = r.start ? picture(r.start) : undefined;
    const format = project.formats[0]!;
    const boardAspect = first && (first.width && first.height ? aspectOf(first.width, first.height) : aspectOf(format.width, format.height));
    // Standard video models drop references when a start frame is present (frame_images takes precedence on OpenRouter).
    const baseRefs = r.start ? undefined : await prepareJobRefs(project, dir, r, (file) => openrouterDataUrl(file));
    const camUpload = needsVideoStage
      ? (f: string) => stageOpenRouterMedia("video", f, videoHosts, isCameraBlockout(r.camera))
      : (f: string) => openrouterDataUrl(f);
    const cam = await cameraArgs(projectId, project, dir, job, camUpload, baseRefs, videoLimit);
    const aud = await audioRefArgs(project, dir, job, (f) => stageOpenRouterMedia("audio", f, audioHosts), ".mp3");
    const vids = await videoRefArgs(project, dir, job, (f) => stageOpenRouterMedia("video", f, videoHosts), videoLimit);
    const body = openrouterVideoInput(job.shape, job.endpoint, {
      prompt: cam.prompt,
      quality: job.quality,
      seconds: r.seconds,
      aspect: r.aspect ?? boardAspect,
      seed: r.seed,
      start: r.start && encode(r.start),
      end: r.end && encode(r.end),
      refs: cam.refs,
      audio: r.speech && (await stageOpenRouterMedia("audio", await speechSound(project, dir, job, join(dir, ".cache", "speech", `${job.id}.mp3`)), audioHosts)),
      audioRefs: aud.audioRefs,
      ...(vids?.length ? { videoRefs: vids } : {}),
      muteAudio: aud.muteAudio,
      camera: cam.camera,
    });
    if (job.model === "muse-video-2" && readJob(projectId, job.id)?.status !== "queued") return;
    const remote = await openrouterSubmit(key, body);
    updateJob(projectId, job, { status: "running", remote, ...musePrompt(job, body) });
    return;
  }
  const s = await openrouterStatus(key, job.remote);
  if (s.state !== "done") {
    if (job.status !== "running" || job.position !== undefined) updateJob(projectId, job, { status: "running", position: undefined });
    return;
  }
  if (s.usd !== undefined && (s.usd > 0 || !s.error) && (!job.charged || s.usd !== job.usd)) job = updateJob(projectId, job, { charged: true, usd: s.usd });
  if (s.error) throw new FalError(s.error, true);
  if (!s.url) throw new FalError("OpenRouter finished but didn't send a file", true);
  if (!job.charged) job = updateJob(projectId, job, { charged: true });
  await finish(projectId, job, { url: s.url, ...(s.auth ? { headers: { Authorization: `Bearer ${key}` } } : {}) });
}

/** Keep the job claimed by this process through slow encodes, uploads and generation requests. */
function keepClaim(projectId: string, id: string) {
  return setInterval(() => {
    try {
      utimesSync(lockFile(projectId, id), new Date(), new Date());
    } catch {
      // The job may have been canceled.
    }
  }, 10_000);
}

/** fal and OpenRouter handle Muse through their own job queues and credentials. */
function nativeMuseVideo({ model, route }: Pick<MakeJob, "model" | "route">) {
  return model === "muse-video-2" && (route === "meta" || route === "muse-code");
}

function musePrompt(job: MakeJob, body: Record<string, unknown>) {
  return job.model === "muse-video-2" && typeof body.prompt === "string" ? { providerPrompt: body.prompt } : {};
}

/** The Meta API can resume by job id. Muse Code returns a local file. */
async function stepMuseVideo(projectId: string, job: MakeJob, key: string | undefined) {
  if (job.file) return finish(projectId, job, { file: job.file });
  const plan = job.route === "muse-code";
  if (!plan && !key) throw new FalError("Muse Video needs a Meta API key.", true);
  if (!job.remote) {
    if (job.status === "running") {
      if (plan) throw new FalError("The Muse Code session ended before the video was saved. Check your plan usage before making another take.", true);
      // A crash between sending the request and saving its id must not buy another take.
      updateJob(projectId, job, { charged: true });
      throw new MetaSubmissionUnknown();
    }
    const { project, dir } = loadProject(projectId, job.cut);
    const r = job.request;
    const local = (file: string) => file;
    const refs = await prepareJobRefs(project, dir, r, local);
    const cam = await cameraArgs(projectId, project, dir, job, local, refs);
    const videoRefs = await videoRefArgs(project, dir, job, local);
    const { audioRefs } = await audioRefArgs(project, dir, job, local);
    const input = metaVideoInput({ ...cam, videoRefs, audioRefs, seconds: r.seconds, aspect: r.aspect });
    if (readJob(projectId, job.id)?.status !== "queued") return;
    job = updateJob(projectId, job, { status: "running" });
    if (plan) {
      const out = await planVideo(job.route, input);
      job = updateJob(projectId, job, { providerPrompt: input.prompt });
      return saveMuseVideo(projectId, job, out.bytes);
    }
    try {
      const id = await submitMeta(key!, job.endpoint, input);
      updateJob(projectId, job, { remote: metaRemote(id), providerPrompt: input.prompt });
    } catch (err) {
      if (err instanceof MetaSubmissionUnknown) updateJob(projectId, job, { charged: true });
      if (err instanceof FalError && !err.final && readJob(projectId, job.id)?.status === "running") updateJob(projectId, job, { status: "queued" });
      throw err;
    }
    return;
  }
  const id = job.remote.id;
  if (!job.charged) {
    const status = await pollMeta(key!, id);
    job = updateJob(projectId, job, status === "completed" ? { charged: true } : {});
    if (status !== "completed" || !isOpen(job)) return;
  }
  return saveMuseVideo(projectId, job, await downloadMeta(key!, id));
}

async function saveMuseVideo(projectId: string, job: MakeJob, bytes: Buffer) {
  const folder = join(projectDir(projectId), "made", "takes");
  mkdirSync(folder, { recursive: true });
  const file = join(folder, `${job.id}.mp4`);
  writeFileSync(file, bytes);
  // The plan allowance has already been used. A failed import can reuse this file on retry.
  job = updateJob(projectId, job, { file, charged: true });
  if (isOpen(job)) await finish(projectId, job, { file });
}

const exec = promisify(execFile);

/**
 * The most a clip to follow may weigh: Tein's API carries about 6 MB in a request, and fal and Runway take a reference
 * video up to 200 MB (Higgsfield doesn't say, and is sent no more than that).
 */
const CAMERA_BYTES: Record<string, { most: number; said: string }> = {
  meta: { most: 50 * 1024 * 1024, said: "Meta takes inline" },
  "muse-code": { most: 50 * 1024 * 1024 - 1, said: "Muse Code accepts" },
  tein: { most: 5.5 * 1024 * 1024, said: "Tein's API carries" },
  fal: { most: 200 * 1024 * 1024, said: "fal takes" },
  runway: { most: 200 * 1024 * 1024, said: "Runway takes" },
  // Higgsfield's pages give no limit for a reference video; this is the most its other video inputs are said to take.
  higgsfield: { most: 200 * 1024 * 1024, said: "beatsheet sends Higgsfield" },
  // OpenRouter takes a public HTTPS URL staged through another provider (BytePlus Seedance caps reference video at 50 MB).
  openrouter: { most: 50 * 1024 * 1024, said: "OpenRouter takes" },
};
/** The fewest pixels Seedance takes in a reference video, and the frame rates it takes. */
const CAMERA_PIXELS = 407_696;
const CAMERA_FPS = { min: 24, max: 60 };

/**
 * The size to send a clip whose camera a take keeps: its own shape, no longer than 1280 on its long side and no
 * smaller than Seedance takes, in even numbers.
 */
export function cameraSize(width: number, height: number): { width: number; height: number } {
  const scale = Math.max(Math.min(1, 1280 / Math.max(width, height)), Math.sqrt(CAMERA_PIXELS / (width * height)) * 1.01);
  const even = (n: number) => Math.max(2, Math.round((n * scale) / 2) * 2);
  return { width: even(width), height: even(height) };
}

function referenceVideoFilter(width: number, height: number, rate: number | undefined, job: MakeJob, seconds: number, previous = false) {
  if (job.model === "muse-video-2") return metaVideoFilter(width, height, seconds, previous ? job.request.aspect : undefined, job.route === "muse-code");
  const size = cameraSize(width, height);
  const fps = Math.min(CAMERA_FPS.max, Math.max(CAMERA_FPS.min, Math.round(rate ?? 30)));
  return `scale=${size.width}:${size.height}:flags=lanczos,fps=${fps}`;
}

/**
 * Persists a rendered blockout MP4 or 4×4 contact-sheet JPEG under `made/blockouts/<sha256>.<ext>` (content-addressed,
 * deduplicated across takes rolled from the same blockout) and records the immutable snapshot path on the job so every
 * generated take remembers the exact blockout that created it even if the shot's working blockout changes later.
 */
function persistBlockoutSnapshot(projectId: string, dir: string, job: MakeJob, srcFile: string, kind: "video" | "image"): string {
  const ext = kind === "video" ? ".mp4" : ".jpg";
  const hash = createHash("sha256").update(readFileSync(srcFile)).digest("hex").slice(0, 16);
  const folder = join(dir, "made", "blockouts");
  mkdirSync(folder, { recursive: true });
  const rel = `made/blockouts/${hash}${ext}`;
  const abs = join(folder, `${hash}${ext}`);
  if (!existsSync(abs)) copyFileSync(srcFile, abs);
  const cam = job.request.camera;
  if (cam && isCameraBlockout(cam)) {
    const nextCam = { ...cam, snapshot: rel, snapshotKind: kind };
    job.request.camera = nextCam;
    updateJob(projectId, job, { request: { ...(readJob(projectId, job.id)?.request ?? job.request), camera: nextCam } });
  }
  return abs;
}

/** Prepares camera/conditioning video or 4×4 16-frame contact sheet for any video provider. */
async function cameraArgs(
  projectId: string,
  project: Project,
  dir: string,
  job: MakeJob,
  upload: (file: string) => Promise<string> | string,
  refs: string[] | undefined,
  limit?: { most: number; said: string },
): Promise<{ prompt: string; refs: string[] | undefined; camera: { url: string; blockout: boolean; kind?: CameraKind } | undefined }> {
  const r = job.request;
  const basePrompt = r.sent ?? r.prompt;
  if (!r.camera) return { prompt: basePrompt, refs, camera: undefined };
  if (isCameraSheet(r.camera)) {
    const sheetUrl = await upload(await blockoutSheet(projectId, dir, job));
    return { prompt: `${basePrompt}${SHEET_LINE}`, refs: [sheetUrl, ...(refs ?? [])], camera: undefined };
  }
  const clipUrl = await upload(await cameraClip(projectId, project, dir, job, limit));
  return { prompt: basePrompt, refs, camera: { url: clipUrl, blockout: isCameraBlockout(r.camera), ...(r.cameraKind ? { kind: r.cameraKind } : {}) } };
}

/**
 * The clip a take keeps the camera of (or a pre-built conditioning video), as a file to upload. A blockout (shot-owned
 * or legacy cut) is rendered first, transcoded to what Seedance takes (H.264 MP4, 24–60 fps, silent, within size
 * limits), and saved as a content-addressed snapshot in `made/blockouts/<hash>.mp4` with temp cache files cleaned up.
 */
async function cameraClip(projectId: string, project: Project, dir: string, job: MakeJob, limit?: { most: number; said: string }): Promise<string> {
  const c = job.request.camera!;
  const work = join(dir, ".cache", "camera");
  mkdirSync(work, { recursive: true });
  let src: string;
  let renderedTemp = false;
  let from = c.from;
  let to = c.to;
  if (job.request.cameraFile) {
    if (!existsSync(job.request.cameraFile)) throw new FalError("The conditioning video prepared for this job isn't on disk any more", true);
    src = job.request.cameraFile;
    const info = await probe(src);
    [from, to] = [0, Math.min(info.duration ?? c.to - c.from, c.to - c.from)];
  } else if ("blockout" in c) {
    const owner = loadProject(projectId, c.cut).project;
    const shot = owner.shots.find((s) => s.id === c.shot);
    if (!shot?.blockout?.beats.length) throw new FalError(`Shot "${c.shot}" no longer has a blockout to render`, true);
    const bp = blockoutProject(owner, shot.id, shot.blockout, job.request.aspect);
    src = join(work, `${job.id}-blockout.mp4`);
    renderedTemp = true;
    try {
      await renderStretch(projectId, { cut: c.cut, format: bp.format.id, range: { from: 0, to: bp.duration }, out: src, project: bp.project });
    } catch (err) {
      throw new FalError(`Shot "${c.shot}"'s blockout couldn't be rendered: ${err instanceof Error ? err.message : String(err)}`, true);
    }
    [from, to] = [0, bp.duration];
  } else if ("cut" in c) {
    src = join(work, `${job.id}-blockout.mp4`);
    renderedTemp = true;
    try {
      await renderStretch(projectId, { cut: c.cut, format: c.format, range: { from: c.from, to: c.to }, out: src });
    } catch (err) {
      throw new FalError(`The blockout (cut "${c.cut}") couldn't be rendered: ${err instanceof Error ? err.message : String(err)}`, true);
    }
    [from, to] = [0, c.to - c.from];
  } else {
    const clip = project.assets.find((a) => a.id === c.asset);
    if (!clip) throw new FalError("The clip this take was asked to follow isn't in the project any more", true);
    src = assetPath(project, dir, clip);
  }
  const info = await probe(src);
  if (info.kind !== "video" || !info.width || !info.height) throw new FalError("What this take was asked to follow isn't a clip that can be read", true);
  const filter = referenceVideoFilter(info.width, info.height, info.fps, job, to - from, job.request.cameraKind === "extend");
  const file = join(work, `${job.id}.mp4`);
  const { most, said } = limit ?? CAMERA_BYTES[job.route] ?? CAMERA_BYTES.tein!;
  // Preserve audio for re-angling and video extension so Seedance/MAGI-2 keep dialogue, timing, and ambience.
  const keepAudio = job.request.cameraKind === "reangle" || job.request.cameraKind === "extend";
  const audioArgs = keepAudio ? ["-map", "0:v:0", "-map", "0:a:0?", "-c:a", "aac", "-b:a", "128k"] : ["-an"];
  try {
    for (const crf of [20, 28, 34]) {
      await exec("ffmpeg", [
        "-v", "error", "-y",
        "-ss", from.toFixed(3), "-t", (to - from).toFixed(3),
        "-i", src,
        ...audioArgs,
        "-vf", filter,
        "-c:v", "libx264", "-crf", String(crf), "-pix_fmt", "yuv420p", "-movflags", "+faststart",
        file,
      ]);
      if (statSync(file).size <= most) {
        if (isCameraBlockout(c) && !job.request.cameraFile) {
          const snap = persistBlockoutSnapshot(projectId, dir, job, file, "video");
          rmSync(file, { force: true });
          return snap;
        }
        return file;
      }
    }
    throw new FalError(`The clip to follow is ${(statSync(file).size / 1024 / 1024).toFixed(1)} MB even made small, more than ${said}. A shorter stretch would do.`, true);
  } finally {
    if (renderedTemp) rmSync(src, { force: true });
  }
}

/**
 * Transcodes and uploads additional multimodal reference videos (`cast-video` voiceSheets, `prop-scale` clips, or
 * general video refs) within the route's byte limit, preserving audio for speaking/dialogue refs and stripping audio
 * for silent prop-scale refs.
 */
async function videoRefArgs(
  project: Project,
  dir: string,
  job: MakeJob,
  upload: (file: string) => Promise<string> | string,
  limit?: { most: number; said: string },
): Promise<FalVideoRef[] | undefined> {
  const list = job.request.videoRefs;
  if (!list?.length) return undefined;
  const work = join(dir, ".cache", "videoref");
  mkdirSync(work, { recursive: true });
  const { most, said } = limit ?? CAMERA_BYTES[job.route] ?? CAMERA_BYTES.tein!;
  const out: FalVideoRef[] = [];
  for (const [i, vr] of list.entries()) {
    const clip = project.assets.find((a) => a.id === vr.asset);
    if (!clip) throw new FalError(`The reference video "${vr.asset}" isn't in the project any more`, true);
    const src = assetPath(project, dir, clip);
    const info = await probe(src);
    if (info.kind !== "video" || !info.width || !info.height) throw new FalError(`Reference video "${vr.asset}" can't be read`, true);
    const file = join(work, `${job.id}-${i}.mp4`);
    const keepAudio = vr.kind === "prop-scale" || vr.kind === "set-tour" ? false : vr.kind === "clip" ? vr.keepAudio !== false : true;
    const audioArgs = keepAudio ? ["-map", "0:v:0", "-map", "0:a:0?", "-c:a", "aac", "-b:a", "128k"] : ["-an"];
    const vrFrom = vr.from ?? 0;
    const vrTo = vr.to ?? info.duration ?? vrFrom + 5;
    const filter = referenceVideoFilter(info.width, info.height, info.fps, job, vrTo - vrFrom);
    let ok = false;
    for (const crf of [20, 28, 34]) {
      await exec("ffmpeg", [
        "-v", "error", "-y",
        "-ss", vrFrom.toFixed(3), "-t", Math.max(0.1, vrTo - vrFrom).toFixed(3),
        "-i", src,
        ...audioArgs,
        "-vf", filter,
        "-c:v", "libx264", "-crf", String(crf), "-pix_fmt", "yuv420p", "-movflags", "+faststart",
        file,
      ]);
      if (statSync(file).size <= most) {
        ok = true;
        break;
      }
    }
    if (!ok) throw new FalError(`Reference video "${vr.asset}" is ${(statSync(file).size / 1024 / 1024).toFixed(1)} MB even made small, more than ${said}.`, true);
    const role: FalVideoRef["role"] = vr.kind === "clip" ? (vr.role ?? "reference") : vr.kind;
    out.push({ url: await upload(file), role, ...(vr.label ? { label: vr.label } : {}) });
  }
  return out;
}

/**
 * Tein Seedance 2.5 voice fallback: wraps voice-only `audioRefs` into whole-second black-screen 720p H.264/AAC MP4s
 * so Tein (which accepts `reference_video` + real people, without a dedicated audio field) can still lock voice timbre.
 */
async function teinVoiceVideoArgs(
  project: Project,
  dir: string,
  job: MakeJob,
  upload: (file: string) => Promise<string> | string,
): Promise<FalVideoRef[] | undefined> {
  const list = job.request.audioRefs;
  if (!list?.length) return undefined;
  const work = join(dir, ".cache", "videoref");
  mkdirSync(work, { recursive: true });
  const out: FalVideoRef[] = [];
  for (const [i, ar] of list.entries()) {
    if (!isVoiceAudioRef(ar)) continue;
    const a = project.assets.find((x) => x.id === ar.asset);
    if (!a) throw new FalError(`The audio reference "${ar.asset}" isn't in the project any more`, true);
    const clean = cleanPath(dir, a);
    const src = clean && existsSync(clean) ? clean : assetPath(project, dir, a);
    const span = Math.max(2, ar.to - ar.from);
    const wav = join(work, `${job.id}-voice-${i}.wav`);
    const mp4 = join(work, `${job.id}-voice-${i}.mp4`);
    await laySound([{ file: src, from: Math.max(0, ar.from), at: 0, duration: Math.max(0.1, ar.to - ar.from) }], span, wav);
    await wrapAudioAsBlackVideo(wav, mp4, { minSeconds: 2, maxSeconds: 15 });
    out.push({ url: await upload(mp4), role: "voice-video", ...(ar.label ? { label: ar.label } : {}) });
  }
  return out.length ? out : undefined;
}

/**
 * Renders 16 evenly spaced frames of a blockout (shot-owned or legacy cut) and tiles them into a 4×4 storyboard
 * contact sheet JPEG, saved as a deduplicated snapshot in `made/blockouts/<hash>.jpg` and sent as the first reference.
 */
async function blockoutSheet(projectId: string, dir: string, job: MakeJob): Promise<string> {
  const c = job.request.camera;
  if (!c || !isCameraBlockout(c)) throw new FalError("A contact sheet needs a blockout", true);
  const work = join(dir, ".cache", "camera", `${job.id}-sheet`);
  mkdirSync(work, { recursive: true });
  const out = join(dir, ".cache", "camera", `${job.id}-sheet.jpg`);
  try {
    if ("blockout" in c) {
      const owner = loadProject(projectId, c.cut).project;
      const shot = owner.shots.find((s) => s.id === c.shot);
      if (!shot?.blockout?.beats.length) throw new FalError(`Shot "${c.shot}" no longer has a blockout to render`, true);
      const bp = blockoutProject(owner, shot.id, shot.blockout, job.request.aspect);
      const span = Math.max(0.05, bp.duration);
      const times = Array.from({ length: 16 }, (_, i) => (span * i) / 15);
      await renderBlockoutStills(projectId, { cut: c.cut, format: bp.format.id, times, scale: 0.35, dir: work, project: bp.project });
    } else {
      const span = Math.max(0.05, c.to - c.from);
      const times = Array.from({ length: 16 }, (_, i) => c.from + (span * i) / 15);
      await renderBlockoutStills(projectId, { cut: c.cut, format: c.format, times, scale: 0.35, dir: work });
    }
    await exec("ffmpeg", ["-v", "error", "-y", "-i", join(work, "still-%03d.jpg"), "-vf", "tile=4x4:padding=4:color=white", "-frames:v", "1", "-q:v", "3", out]);
    return persistBlockoutSnapshot(projectId, dir, job, out, "image");
  } catch (err) {
    if (err instanceof FalError) throw err;
    throw new FalError(`The blockout sheet couldn't be rendered: ${err instanceof Error ? err.message : String(err)}`, true);
  } finally {
    rmSync(work, { recursive: true, force: true });
    rmSync(out, { force: true });
  }
}

/** Renders a stretch of a cut (or stand-in `project`) to a file, without the sound pass (set by tests to stand in for the renderer). */
let renderStretch = async (projectId: string, opts: { cut: string; format: string; range: { from: number; to: number }; out: string; project?: Project }): Promise<void> => {
  const { renderProject } = await import("./render.ts");
  await renderProject(projectId, { ...opts, quality: "original", master: false });
};
export const setRenderStretch = (fn: typeof renderStretch) => void (renderStretch = fn);

/** Renders stills of a blockout (cut or stand-in `project`) for 4×4 contact-sheet mode (set by tests to stand in for the renderer). */
let renderBlockoutStills = async (projectId: string, opts: { cut: string; format: string; times: number[]; scale: number; dir: string; project?: Project }): Promise<string[]> => {
  const { renderStills } = await import("./render.ts");
  return renderStills(projectId, opts);
};
export const setRenderBlockoutStills = (fn: typeof renderBlockoutStills) => void (renderBlockoutStills = fn);

/**
 * The stretch of the clip a take that copies movement follows, cut to a file to upload: the window driveWindow gives,
 * in the clip's own shape at about 720p and 30 frames a second, without its sound.
 */
async function driveClip(project: Project, dir: string, job: MakeJob): Promise<string> {
  const r = job.request;
  const clip = r.drive && project.assets.find((a) => a.id === r.drive!.asset);
  if (!clip) throw new FalError("The clip this take was asked to follow isn't in the project any more", true);
  const win = driveWindow(r.drive!, r.seconds ?? r.drive!.to - r.drive!.from, clip.duration);
  const scale = 720 / Math.min(clip.width ?? 1280, clip.height ?? 720);
  const even = (n: number) => Math.round((n * scale) / 2) * 2;
  const file = join(dir, ".cache", "drive", `${job.id}.mp4`);
  await fitClip(assetPath(project, dir, clip), file, win.from, win.to, even(clip.width ?? 1280), even(clip.height ?? 720), 30, Math.max(1, Math.round((win.to - win.from) * 30)));
  return file;
}

/** A take that lip-syncs: the stretch it says (and of the clip it changes), widened to its length as speechWindow says. */
function speechWindowOf(project: Project, job: MakeJob) {
  const r = job.request;
  const s = r.speech!;
  const clip = r.clip && project.assets.find((a) => a.id === r.clip!.asset);
  if (r.clip && !clip) throw new FalError("The clip this take was asked to change isn't in the project any more", true);
  const sound = "asset" in s ? project.assets.find((a) => a.id === s.asset) : undefined;
  if ("asset" in s && !sound) throw new FalError("The file this take was asked to say isn't in the project any more", true);
  const along = r.clip ?? s;
  return speechWindow(s, r.clip, r.seconds ?? along.to - along.from, clip ? clip.duration : sound?.duration);
}

/**
 * The sound a take that lip-syncs says, as a file to send: its stretch of the cut's voice (each line it says where it's
 * heard, silence around them) or of a file's sound (its cleaned voices, when they've been cleaned), widened to the
 * take's length, and held out with silence to `seconds` when a workflow makes more (whole chunks).
 */
async function speechSound(project: Project, dir: string, job: MakeJob, dest: string, seconds?: number): Promise<string> {
  const s = job.request.speech!;
  const w = speechWindowOf(project, job);
  let pieces: { file: string; from: number; at: number }[];
  if ("asset" in s) {
    const a = project.assets.find((x) => x.id === s.asset)!;
    const clean = cleanPath(dir, a);
    pieces = [{ file: clean && existsSync(clean) ? clean : assetPath(project, dir, a), from: Math.max(0, w.from), at: Math.max(0, -w.from) }];
  } else {
    const at = new Map(resolveTimeline(project, project.formats[0]!.id).lines.map((l) => [l.id, l.start]));
    pieces = s.lines.flatMap((id) => {
      const line = project.voice?.lines.find((l) => l.id === id);
      const start = at.get(id);
      if (!line?.file || start === undefined || !Number.isFinite(start)) throw new FalError(`The line "${id}" isn't voiced in this cut any more`, true);
      const offset = start - w.from;
      return offset < w.to - w.from ? [{ file: mediaPath(project, dir, line.file), from: Math.max(0, -offset), at: Math.max(0, offset) }] : [];
    });
  }
  await laySound(pieces, Math.max(seconds ?? 0, w.to - w.from), dest);
  return dest;
}

/** Semantic prompt role for a resolved `AudioRef`. */
function audioRefRole(a: AudioRef): AudioRefRole | undefined {
  if (a.kind === "music") return "music";
  if (a.kind === "speech") return "dialogue";
  if (a.kind === "voice") return "voice";
  return a.role;
}

/**
 * Prepares and uploads multimodal reference audio files for a video job:
 * - `music`: lays overlapping cut music cues over `[from, to]`;
 * - `speech`: lays the cut's voiced lines over `[from, to]`;
 * - `voice` / `asset`: trims `[from, to]` (using cleaned voices when available for voice/dialogue roles).
 * Each clip is padded with trailing silence up to the route's `minSeconds` (default 2s) so short clips never fail API checks.
 */
async function audioRefArgs(
  project: Project,
  dir: string,
  job: MakeJob,
  upload: (file: string) => Promise<string> | string,
  ext: ".wav" | ".mp3" = ".wav",
): Promise<{ audioRefs?: FalAudioRef[]; muteAudio?: boolean }> {
  const list = job.request.audioRefs;
  if (!list?.length) return {};
  const model = CATALOG.find((m) => m.id === job.model);
  const route = model?.routes.find((r) => r.via === job.route && r.endpoints[shapeOf(job.request, model)] === job.endpoint);
  const routeAudio = route?.takes?.audio;
  const minSeconds = (routeAudio && typeof routeAudio === "object" ? routeAudio.minSeconds : model?.takes.audio?.minSeconds) ?? 2;
  const work = join(dir, ".cache", "audioref");
  mkdirSync(work, { recursive: true });
  const tl = list.some((a) => a.kind === "music" || a.kind === "speech") ? resolveTimeline(project, project.formats[0]!.id) : undefined;
  const out: FalAudioRef[] = [];
  for (const [i, ar] of list.entries()) {
    const dest = join(work, `${job.id}-${i}${ext}`);
    const span = Math.max(0.1, ar.to - ar.from);
    const dur = Math.max(minSeconds, span);
    let pieces: { file: string; from: number; at: number; duration?: number }[];
    if (ar.kind === "music") {
      const hits = (tl?.cues ?? []).filter((c) => c.end > ar.from + 1e-6 && c.start < ar.to - 1e-6);
      if (!hits.length) throw new FalError("The music cue this take was asked to follow isn't in this stretch any more", true);
      pieces = hits.map((m) => {
        const a = project.assets.find((x) => x.id === m.asset);
        if (!a) throw new FalError(`The music track "${m.asset}" isn't in the project any more`, true);
        const s0 = Math.max(ar.from, m.start);
        const s1 = Math.min(ar.to, m.end);
        return { file: assetPath(project, dir, a), from: Math.max(0, m.trackFrom + (s0 - m.start)), at: s0 - ar.from, duration: Math.max(0.05, s1 - s0) };
      });
    } else if (ar.kind === "speech") {
      const at = new Map((tl?.lines ?? []).map((l) => [l.id, l.start]));
      pieces = ar.lines.flatMap((id) => {
        const line = project.voice?.lines.find((l) => l.id === id);
        const start = at.get(id);
        if (!line?.file || start === undefined || !Number.isFinite(start)) throw new FalError(`The line "${id}" isn't voiced in this cut any more`, true);
        const offset = start - ar.from;
        if (offset >= span) return [];
        const pieceFrom = Math.max(0, -offset);
        const pieceAt = Math.max(0, offset);
        const avail = Math.min(Math.max(0.05, line.duration - pieceFrom), Math.max(0.05, span - pieceAt));
        return [{ file: mediaPath(project, dir, line.file), from: pieceFrom, at: pieceAt, duration: avail }];
      });
      if (!pieces.length) throw new FalError("None of the referenced voice lines fall in this stretch any more", true);
    } else {
      const a = project.assets.find((x) => x.id === ar.asset);
      if (!a) throw new FalError(`The audio reference "${ar.asset}" isn't in the project any more`, true);
      const preferClean = ar.kind === "voice" || ar.role === "voice" || ar.role === "dialogue";
      const clean = preferClean ? cleanPath(dir, a) : undefined;
      const file = clean && existsSync(clean) ? clean : assetPath(project, dir, a);
      pieces = [{ file, from: Math.max(0, ar.from), at: 0, duration: span }];
    }
    await laySound(pieces, dur, dest);
    out.push({ url: await upload(dest), role: audioRefRole(ar), ...(ar.label ? { label: ar.label } : {}) });
  }
  return { audioRefs: out, muteAudio: hasTimelineAudioRef(list) || undefined };
}

/** The sides a service takes a clip to dub at, when it's particular: Kling's lip sync, 720 to 1920 pixels. */
const DUB_SIDES: Record<string, { min: number; max: number }> = { "kling-lipsync": { min: 720, max: 1920 } };

/**
 * The stretch of the clip a take that lip-syncs changes the mouths in, widened with what it says, as a file to send:
 * without its sound, and at its own size unless the service takes only some (scaled into them, its shape kept).
 */
async function dubClip(project: Project, dir: string, job: MakeJob): Promise<string> {
  const w = speechWindowOf(project, job);
  const clip = project.assets.find((a) => a.id === job.request.clip!.asset)!;
  const file = join(dir, ".cache", "dub", `${job.id}.mp4`);
  const sides = DUB_SIDES[job.shape];
  let size: { width: number; height: number } | undefined;
  if (sides && clip.width && clip.height) {
    const short = Math.min(clip.width, clip.height), long = Math.max(clip.width, clip.height);
    const k = short < sides.min ? sides.min / short : long > sides.max ? sides.max / long : 1;
    const even = (n: number) => Math.round((n * k) / 2) * 2;
    if (k !== 1) size = { width: even(clip.width), height: even(clip.height) };
  }
  await cutClip(assetPath(project, dir, clip), file, w.clip!.from, w.clip!.to, size);
  return file;
}

/**
 * A job on a service that answers in one request (see direct.ts), or on a plan (plans.ts): sent and answered in this
 * step, and the picture saved before anything else, since the service won't give it again. The lock is kept fresh
 * while it waits, so another process doesn't take the job for one that stopped.
 */
async function stepDirect(projectId: string, job: MakeJob, key: string | undefined) {
  if (job.file) return finish(projectId, job, { file: job.file });
  const plan = PLAN_ROUTES.includes(job.route);
  // Sent by a process that stopped before the answer came: the picture is lost, and may have been paid for (a plan's comes out of its allowance).
  if (job.status === "running") {
    if (!plan) updateJob(projectId, job, { charged: true });
    throw new FalError(`The engine stopped while this was being made, so the picture was lost${plan ? "" : " (and may have been charged)"}. Try again to make it again.`, true);
  }
  const { project, dir } = loadProject(projectId, job.cut);
  const r = job.request;
  const refs = await prepareJobRefs(project, dir, r, (file) => file);
  job = updateJob(projectId, job, { status: "running" });
  const beat = keepClaim(projectId, job.id);
  let out: { bytes: Buffer; contentType: string; usd?: number };
  try {
    const ask = { prompt: r.sent ?? r.prompt, aspect: r.aspect, refs };
    out = plan ? await planImage(job.route, job.route === "muse-code" ? { ...ask, endpoint: job.endpoint } : ask)
      : await directImage(job.route, job.endpoint, key!, ask);
  } catch (err) {
    // Nothing came back, so nothing was made: it can be sent again.
    const now = readJob(projectId, job.id) ?? job;
    if (now.status === "running") saveJob(projectId, { ...now, status: "queued" });
    throw err;
  } finally {
    clearInterval(beat);
  }
  const folder = join(projectDir(projectId), "made", "takes");
  mkdirSync(folder, { recursive: true });
  const file = join(folder, `${job.id}${EXT[out.contentType] ?? ".jpg"}`);
  writeFileSync(file, out.bytes);
  const now = readJob(projectId, job.id) ?? job;
  job = saveJob(projectId, { ...now, file, charged: true, ...(out.usd !== undefined ? { usd: out.usd } : {}) });
  // Stopped while it was being made: it's paid for and kept, but not added.
  if (now.status === "canceled") return;
  await finish(projectId, job, { file });
}

/**
 * A job on ComfyUI (comfy.ts). First the picture (and, for a workflow that follows a clip, the stretch of it; for one
 * that makes it talk, what it says) is fitted to the size the workflow makes for this quality (the picture's shape,
 * smaller for a rough), the clip or the sound padded out to whole chunks, sent up and the workflow filled in; the job
 * is saved with its prompt id before the prompt is sent. A
 * still is made in the shape asked for, from its reference pictures (cut out, as for any model). After that each step
 * asks where it is, and once it's done the take is fetched, a clip trimmed to its length, and brought in. A ComfyUI
 * that restarted (and so forgot its queue) is sent the saved prompt again.
 */
async function stepComfy(projectId: string, job: MakeJob) {
  // Canceled since this round of steps began: nothing more to do (cancelJobs stopped it in ComfyUI).
  const now = readJob(projectId, job.id);
  if (now && !isOpen(now)) return;
  if (job.file) return finish(projectId, job, { file: job.file });
  const url = job.comfy?.url ?? comfyUrl();
  if (!url) throw new FalError("ComfyUI isn't connected. The person can connect it in Settings → Making.", true);
  const still = WORKFLOWS[job.endpoint]?.still;
  if (!job.comfy) {
    const spec = WORKFLOWS[job.endpoint];
    if (!spec) throw new FalError(`beatsheet doesn't know the ComfyUI workflow "${job.endpoint}"`, true);
    const profile = profileFor(job.endpoint, job.quality);
    if (!profile) throw new FalError(`There's no ${spec.label} workflow here: export one from ComfyUI (File → Export (API)) as ${job.endpoint}.full.api.json into ${OWN_WORKFLOWS}`, true);
    const loaded = loadWorkflow(workflowPath(job.endpoint, profile)!);
    const { project, dir } = loadProject(projectId, job.cut);
    const r = job.request;
    const work = join(dir, ".cache", "comfy", job.id);
    // Filled in, checked against what the server has, and saved with our own prompt id before it's sent.
    const send = async (workflow: ComfyPrompt, values: Record<string, unknown>, marker: string, clip?: { frames: number; fps: number }) => {
      values[marker] = `beatsheet/${job.id}`;
      const prompt = fill(workflow, values);
      const missing = describeMissing(await comfyMissing(url, prompt));
      if (missing.length) throw new FalError(`ComfyUI is missing what the ${spec.label} workflow needs: ${missing.join("; ")}. Settings → Making can fetch the model files.`, true);
      job = updateJob(projectId, job, { status: "running", comfy: { id: randomUUID(), url, outputs: nodesTitled(prompt, marker), ...clip, profile, prompt } });
      await comfySubmit(url, prompt, job.comfy!.id, job.comfy!.outputs);
    };
    if (spec.still) {
      const packed: PackedRef[] = r.packedRefs?.length ? r.packedRefs : (r.refs ?? []).map((asset) => ({ kind: "asset" as const, asset }));
      const most = refsIn(loaded);
      if (packed.length > most) throw new FalError(`The ${spec.label} workflow takes ${most} reference picture${most === 1 ? "" : "s"}; this has ${packed.length}`, true);
      // The nodes for pictures it isn't given come out.
      let workflow = loaded;
      for (let k = packed.length + 1; k <= most; k++) workflow = without(workflow, `STUDIO_REF_IMAGE_${k}`);
      const [w, h] = (r.aspect ?? "1:1").split(":").map(Number);
      const size = fitSize(w || 1, h || 1, spec.area[profile], spec.multiple);
      const values: Record<string, unknown> = { STUDIO_SEED: r.seed ?? randomInt(2 ** 31), STUDIO_WIDTH: size.width, STUDIO_HEIGHT: size.height, STUDIO_PROMPT: r.sent ?? r.prompt };
      for (const id of packedRefAssets(r.packedRefs, r.refs)) {
        if (!project.assets.some((a) => a.id === id)) throw new FalError(`The picture "${id}" isn't in the project any more`, true);
      }
      for (const [i, ref] of packed.entries()) {
        const file = join(work, `ref${i + 1}.png`);
        const src = await resolvePackedRef(project, dir, ref, r.cast);
        // A photo the picture library can't read (a phone's HEIC) goes as its upright preview instead.
        await fitReference(src, file).catch((err) => {
          if (ref.kind === "asset") return fitReference(cachePaths(dir, ref.asset).image, file);
          throw err;
        });
        values[`STUDIO_REF_IMAGE_${i + 1}`] = await comfyUpload(url, file, `${job.id}_ref${i + 1}.png`);
      }
      return send(workflow, values, "STUDIO_OUTPUT");
    }
    const picture = project.assets.find((a) => a.id === r.start);
    if (!picture) throw new FalError("The picture this take was asked from isn't in the project any more", true);
    const ends = nodesTitled(loaded, "STUDIO_END_IMAGE").length > 0;
    if (r.end && !ends) throw new FalError(`The ${spec.label} workflow doesn't take an end frame`, true);
    // Without an end frame, the node that would load one comes out.
    const workflow = r.end ? loaded : without(loaded, "STUDIO_END_IMAGE");
    const size = fitSize(picture.width ?? 1280, picture.height ?? 720, spec.area[profile], spec.multiple);
    const fps = spec.fps!;
    const ref = join(work, "ref.png");
    await fitPicture(assetPath(project, dir, picture), ref, size.width, size.height);
    const values: Record<string, unknown> = {
      STUDIO_REF_IMAGE: await comfyUpload(url, ref, `${job.id}_ref.png`),
      STUDIO_SEED: r.seed ?? randomInt(2 ** 31),
      STUDIO_WIDTH: size.width,
      STUDIO_HEIGHT: size.height,
      STUDIO_FPS: fps,
      STUDIO_PROMPT: r.sent ?? r.prompt,
    };
    let frames: number;
    let marker = "STUDIO_OUTPUT";
    if (spec.drive) {
      // The stretch of the clip, at the workflow's rate, held out to whole chunks.
      const clip = r.drive && project.assets.find((a) => a.id === r.drive!.asset);
      if (!clip) throw new FalError("The clip this take was asked to follow isn't in the project any more", true);
      const win = driveWindow(r.drive!, r.seconds ?? r.drive!.to - r.drive!.from, clip.duration);
      frames = Math.max(1, Math.round((win.to - win.from) * fps));
      const { chunks, capacity } = chunksFor(frames, spec.first!, spec.extend!);
      const most = chunksIn(workflow);
      if (chunks > most) throw new FalError(`The ${spec.label} workflow makes up to ${((spec.first! + spec.extend! * (most - 1)) / fps).toFixed(1)}s; this is ${(frames / fps).toFixed(1)}s. Split the shot in two`, true);
      const drive = join(work, "drive.mp4");
      await fitClip(assetPath(project, dir, clip), drive, win.from, win.to, size.width, size.height, fps, capacity);
      values.STUDIO_DRIVING_VIDEO = await comfyUpload(url, drive, `${job.id}_drive.mp4`);
      marker = outputMarker(workflow, chunks);
    } else if (spec.speech) {
      // What it says, held out with silence to whole chunks at the workflow's rate.
      if (!r.speech) throw new FalError(`The ${spec.label} workflow makes a picture say something, and this take wasn't given anything to say`, true);
      const w = speechWindowOf(project, job);
      frames = Math.max(1, Math.round((w.to - w.from) * fps));
      const { chunks, capacity } = chunksFor(frames, spec.first!, spec.extend!);
      const most = chunksIn(workflow);
      if (chunks > most) throw new FalError(`The ${spec.label} workflow makes up to ${((spec.first! + spec.extend! * (most - 1)) / fps).toFixed(1)}s; this is ${(frames / fps).toFixed(1)}s. Split the shot in two`, true);
      const sound = await speechSound(project, dir, job, join(work, "speech.wav"), capacity / fps);
      values.STUDIO_AUDIO = await comfyUpload(url, sound, `${job.id}_speech.wav`);
      marker = outputMarker(workflow, chunks);
    } else {
      frames = framesFor(r.seconds ?? 5, fps, spec.maxFrames!, spec.grid);
      values.STUDIO_FRAMES = frames;
      if (r.end) {
        const end = project.assets.find((a) => a.id === r.end);
        if (!end) throw new FalError("The picture this take was asked to end on isn't in the project any more", true);
        const file = join(work, "end.png");
        await fitPicture(assetPath(project, dir, end), file, size.width, size.height);
        values.STUDIO_END_IMAGE = await comfyUpload(url, file, `${job.id}_end.png`);
      }
    }
    return send(workflow, values, marker, { frames, fps });
  }
  const c = job.comfy;
  const s = await comfyJob(c.url, c.id);
  // ComfyUI restarted (it keeps its queue in memory), or the prompt never got there: it's sent again.
  if (!s) return comfySubmit(c.url, c.prompt, c.id, c.outputs);
  if (s.status === "cancelled") throw new FalError("It was stopped in ComfyUI", true);
  if (s.status === "failed") {
    const e = s.execution_error ?? {};
    const said = [e.node_type && `${e.node_type} (#${e.node_id})`, [e.exception_type, e.exception_message].filter(Boolean).join(": ")].filter(Boolean).join(": ") || "it failed";
    const less = still ? "fewer reference pictures need less" : "a shorter stretch, or a rough rather than a final, needs less";
    throw new FalError(`ComfyUI couldn't make it: ${said.trim()}${/out of memory/i.test(said) ? ` (${less})` : ""}`.slice(0, 1500), true);
  }
  if (s.status !== "completed") {
    const position = s.status === "pending" ? await comfyAhead(c.url, c.id).catch(() => undefined) : undefined;
    if (position !== job.position || job.status !== "running") updateJob(projectId, job, job.status === "running" ? { position } : { status: "running", position });
    return;
  }
  if (!job.charged) job = updateJob(projectId, job, { charged: true });
  const saved = await comfySaved(c.url, c.id, c.outputs, still);
  if (!saved) throw new FalError(`ComfyUI finished but didn't save ${still ? "a picture" : "a video"}`, true);
  const takes = join(projectDir(projectId), "made", "takes");
  let file: string;
  if (still) {
    // A still comes in as it was saved.
    file = join(takes, `${job.id}${extname(saved.filename).toLowerCase()}`);
    await comfyDownload(c.url, saved, file);
  } else {
    const raw = join(projectDir(projectId), ".cache", "comfy", job.id, "raw.mp4");
    await comfyDownload(c.url, saved, raw);
    file = join(takes, `${job.id}.mp4`);
    await trimTake(raw, file, c.fps!, c.frames!, WORKFLOWS[job.endpoint]?.sound);
  }
  job = updateJob(projectId, job, { file, position: undefined });
  await finish(projectId, job, { file });
}

/**
 * Brings a finished take in and puts it where it was asked for. Takes come in one at a time, so two finishing together
 * don't take the same id or write the same preview. What goes wrong here is the project's side (a file in use, a write
 * that clashed): the take is still at the service (or saved), so it's tried again.
 */
function finish(projectId: string, job: MakeJob, out: Taken) {
  return oneAtATime(projectId, async () => {
    try {
      // Who it's for as the job says now: a cast member renamed while it was made has moved it along (renameInJobs).
      const now = readJob(projectId, job.id);
      if (now) job = { ...job, sheet: now.sheet, request: now.request };
      const asset = await bringIn(projectId, job, out);
      await attach(projectId, job, asset);
      updateJob(projectId, job, { status: "done", position: undefined, asset: asset.id });
    } catch (err) {
      throw err instanceof FalError ? err : new FalError(`Couldn't bring the take in: ${err instanceof Error ? err.message : String(err)}`, false);
    }
  });
}

const intake = new Map<string, Promise<unknown>>();
/** Runs `fn` after whatever is already bringing takes into this project. */
function oneAtATime(projectId: string, fn: () => Promise<void>): Promise<void> {
  const next = (intake.get(projectId) ?? Promise.resolve()).catch(() => undefined).then(fn);
  intake.set(projectId, next);
  return next;
}

/** Downloads a take from where the service has it into made/takes/. */
async function download(projectId: string, job: MakeJob, out: { url: string; contentType?: string; headers?: Record<string, string> }): Promise<string> {
  const res = await fetch(out.url, { headers: out.headers, signal: AbortSignal.timeout(10 * 60_000) }).catch((err: unknown) => {
    throw new FalError(`Couldn't download the take (${err instanceof Error ? err.message : String(err)})`, false);
  });
  if (!res.ok) throw new FalError(`Couldn't download the take (${res.status})`, res.status === 404 || res.status === 410);
  const ext = EXT[(out.contentType ?? res.headers.get("content-type") ?? "").split(";")[0]!.trim()] ?? (extname(new URL(out.url).pathname) || (job.op === "image" ? ".jpg" : ".mp4"));
  const dir = join(projectDir(projectId), "made", "takes");
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `${job.id}${ext}`);
  writeFileSync(file, Buffer.from(await res.arrayBuffer()));
  return file;
}

const EXT: Record<string, string> = { "image/jpeg": ".jpg", "image/png": ".png", "image/webp": ".webp", "video/mp4": ".mp4", "video/quicktime": ".mov" };

/** A finished take: where the service has it, or the file it was already saved to. */
type Taken =
  | { url: string; contentType?: string; headers?: Record<string, string>; seed?: number; draftId?: string; draftExpiresAt?: string }
  | { file: string; seed?: undefined; draftId?: undefined; draftExpiresAt?: undefined };

/**
 * Downloads the take into made/takes/ (unless it's there already) and adds it as an asset, once: a job picked up again
 * after a crash finds its own.
 */
async function bringIn(projectId: string, job: MakeJob, out: Taken): Promise<Asset> {
  const existingProject = loadProject(projectId, job.cut).project;
  const have = existingProject.assets.find((a) => a.provenance?.job === job.id);
  if (have) return have;
  const file = "file" in out ? out.file : await download(projectId, job, out);
  // A still that came back letterboxed would make a clip with the bars in it; a file that won't read is left as it is.
  const bars = job.op === "image" ? await unletterbox(file).catch(() => undefined) : undefined;
  const r = job.request;
  const draftSource = r.draft ? existingProject.assets.find((a) => a.id === r.draft!.asset) : undefined;
  const draftParams = (draftSource?.provenance?.params ?? {}) as {
    start?: string;
    end?: string;
    camera?: Camera;
    cameraKind?: CameraKind;
    audioRefs?: AudioRef[];
    shotSeconds?: number;
  };
  // One that lip-syncs or follows timeline-synced music/speech comes back with audio the cut's own mix already plays
  // (ComfyUI's takes are trimmed silent); strip its track to prevent echo. A file that won't read is left as it is.
  if ((r.speech || hasTimelineAudioRef(r.audioRefs ?? draftParams.audioRefs)) && (!("file" in out) || job.model === "muse-video-2")) await silence(file).catch(() => undefined);
  const v = job.versionOf;
  if (v && (v.keepAudio || v.audioFile)) {
    const { project, dir } = loadProject(projectId, job.cut);
    const { soundFile } = await import("./clean.ts");
    const orig = project.assets.find((a) => a.id === v.asset);
    const audioSrc = v.audioFile && existsSync(v.audioFile) ? v.audioFile : orig ? soundFile(project, dir, orig) : undefined;
    if (audioSrc && existsSync(audioSrc)) {
      const muxed = `${file}.muxed.mp4`;
      const args = v.audioFile
        ? ["-v", "error", "-y", "-i", file, "-i", audioSrc, "-map", "0:v:0", "-map", "1:a:0?", "-c:v", "copy", "-c:a", "aac", "-b:a", "192k", "-shortest", "-movflags", "+faststart", muxed]
        : ["-v", "error", "-y", "-i", file, "-ss", v.from.toFixed(4), "-to", v.to.toFixed(4), "-i", audioSrc, "-map", "0:v:0", "-map", "1:a:0?", "-c:v", "copy", "-c:a", "aac", "-b:a", "192k", "-shortest", "-movflags", "+faststart", muxed];
      await exec("ffmpeg", args).then(() => replaceFile(muxed, file)).catch(() => undefined);
    }
  }
  const sk: SheetKind | undefined = job.sheet ? (job.sheetKind ?? (job.portrait ? "portrait" : "sheet")) : undefined;
  const followed = r.camera && "asset" in r.camera ? r.camera.asset : undefined;
  const audioAssets = (r.audioRefs ?? []).flatMap((a) => ("asset" in a ? [a.asset] : []));
  const videoAssets = (r.videoRefs ?? []).map((vr) => vr.asset);
  const from = [r.draft?.asset, r.start, r.end, ...packedRefAssets(r.packedRefs, r.refs), r.drive?.asset, r.clip?.asset, followed, v?.asset, r.speech && "asset" in r.speech ? r.speech.asset : undefined, ...audioAssets, ...videoAssets, r.extend?.asset].filter((x): x is string => !!x);
  const createdAt = new Date().toISOString();
  const draftMeta = !r.draft && job.quality !== "final" && out.draftId ? routeOfJob(job)?.draft : undefined;
  const draftExpiresAt = (() => {
    if (!draftMeta) return undefined;
    const byDays = new Date(Date.parse(createdAt) + draftMeta.expiresDays * 86_400_000).toISOString();
    if (out.draftExpiresAt && Number.isFinite(Date.parse(out.draftExpiresAt))) {
      return Date.parse(out.draftExpiresAt) < Date.parse(byDays) ? out.draftExpiresAt : byDays;
    }
    return byDays;
  })();
  const inheritedStart = r.start ?? draftParams.start;
  const inheritedEnd = r.end ?? draftParams.end;
  const inheritedCamera = r.camera ?? draftParams.camera;
  const inheritedCameraKind = r.cameraKind ?? draftParams.cameraKind;
  const inheritedAudioRefs = r.audioRefs?.length ? r.audioRefs : draftParams.audioRefs;
  const inheritedShotSeconds = r.draft ? (draftParams.shotSeconds ?? r.shotSeconds) : r.shotSeconds;
  const added = await addAsset(projectId, file, {
    id: v
      ? `${v.asset}-${v.tag ?? "version"}`
      : job.sheet
        ? `${job.sheet.replace("/", "-")}${job.view ? `-${job.view}` : ""}-${sk}`
        : `${job.shot ?? job.op}-take`,
    label: v?.label ?? (r.prompt.length > 60 ? `${r.prompt.slice(0, 57).trimEnd()}…` : r.prompt),
    tags: [v?.tag ?? (sk ?? "take")],
    ...(v && !v.skipVersion ? { version: { of: v.asset, from: Math.round(v.from * 10000) / 10000 } } : {}),
    ...(v?.registerAngle ? { angle: v.registerAngle } : {}),
    provenance: {
      source: "generated",
      provider: job.route,
      model: job.endpoint,
      prompt: job.providerPrompt ?? r.sent ?? r.prompt,
      ...(r.cast?.length ? { cast: r.cast } : {}),
      seed: out.seed ?? r.seed,
      ...(from.length ? { refs: [...new Set(from)] } : {}),
      costUsd: job.usd,
      createdAt,
      op: v?.op ?? job.op,
      ...(r.editDepth !== undefined ? { editDepth: r.editDepth } : {}),
      ...(r.rootAsset ? { rootAsset: r.rootAsset } : {}),
      params: {
        model: job.model,
        prompt: r.prompt,
        ...(r.draft ? { fromDraft: r.draft.asset } : {}),
        ...(inheritedStart ? { start: inheritedStart } : {}),
        ...(inheritedEnd ? { end: inheritedEnd } : {}),
        ...(r.seconds !== undefined ? { seconds: r.seconds } : {}),
        ...(inheritedShotSeconds !== undefined ? { shotSeconds: inheritedShotSeconds } : {}),
        ...(r.aspect ? { aspect: r.aspect } : {}),
        ...(job.quality ? { quality: job.quality } : {}),
        ...(r.drive ? { drive: r.drive } : {}),
        ...(r.speech ? { speech: r.speech } : {}),
        ...(r.clip ? { clip: r.clip } : {}),
        ...(inheritedCamera ? { camera: inheritedCamera } : {}),
        ...(inheritedCameraKind ? { cameraKind: inheritedCameraKind } : {}),
        ...(inheritedAudioRefs?.length ? { audioRefs: inheritedAudioRefs } : {}),
        ...(r.videoRefs?.length ? { videoRefs: r.videoRefs } : {}),
        ...(r.extend ? { extend: r.extend } : {}),
        ...(r.multiShot ? { multiShot: true } : {}),
        ...(v?.params ?? {}),
        ...(job.comfy ? { workflow: `${job.endpoint}.${job.comfy.profile}` } : {}),
        ...(bars ? { letterbox: `removed ${bars.top + bars.bottom}px of bars` } : {}),
      },
      job: job.id,
      ...(draftMeta && out.draftId ? { draft: { id: out.draftId, ...(draftExpiresAt ? { expiresAt: draftExpiresAt } : {}) } } : {}),
    },
  });
  // When re-angling registers a new angle clip in a multicam group, also place the source clip at offset 0 in that group if it isn't grouped yet.
  if (v?.registerAngle) {
    updateFile(projectId, (d) => {
      const src = d.assets.find((a) => a.id === v.asset);
      if (src && !src.angle) src.angle = { group: v.registerAngle!.group, offset: 0 };
    });
  }
  return added;
}

type Generated = Extract<ShotContent, { kind: "generated" }>;

/** The quality a take was made at: a final, a rough, or neither (a still, or made before there were tiers). */
const qualityOf = (a: Asset | undefined) => a?.provenance?.params?.quality as Quality | undefined;

/**
 * Puts what a job made where it was asked for. A character's portrait or sheet becomes its look's chosen one when it
 * has none yet, so it works straight away, and after that joins the others made for that step, for the person to
 * choose between. Anything else's sheet becomes its picture when it has none, and is kept beside it after that. A take
 * joins its shot's takes: the first is the one the shot shows, and so is the first clip over a board (a still) and the
 * first final over a rough, starting where takeLead says. The shot's fidelity moves up to match.
 */
async function attach(projectId: string, job: MakeJob, asset: Asset) {
  // Native edits can lose a few frames at the tail. Keep short results for review without switching any shots.
  const shortEdit = job.model === "happywan" && job.versionOf && (asset.duration ?? 0) + 1 / (asset.fps || 24) < job.versionOf.to - job.versionOf.from;
  if (job.versionOf?.use && !shortEdit) {
    const { useVersion } = await import("./restore.ts");
    try {
      useVersion(projectId, asset.id, { cut: job.cut });
    } catch {
      // Shot or clip may have been removed while the job was running.
    }
  }
  if (job.sheet) {
    const [id, variant] = job.sheet.split("/");
    const sk: SheetKind = job.sheetKind ?? (job.portrait ? "portrait" : "sheet");
    updateFile(projectId, (d) => {
      const m = d.cast?.find((x) => x.id === id);
      const target = variant ? m?.variants?.find((v) => v.id === variant) : m;
      if (!m || !target || lookAssets(target).includes(asset.id)) return;
      if (m.kind === "character") {
        const [one, many] =
          sk === "portrait"
            ? (["portrait", "portraits"] as const)
            : sk === "face-sheet"
              ? (["faceSheet", "faceSheets"] as const)
              : sk === "outfit-sheet"
                ? (["outfitSheet", "outfitSheets"] as const)
                : sk === "voice-sheet"
                  ? (["voiceSheet", "voiceSheets"] as const)
                  : (["sheet", "sheets"] as const);
        if (target[one]) target[many] = [...(target[many] ?? []), asset.id];
        else target[one] = asset.id;
      } else if (m.kind === "prop" && sk === "prop-scale") {
        if (m.scaleVideo) m.scaleVideos = [...(m.scaleVideos ?? []), asset.id];
        else m.scaleVideo = asset.id;
      } else if (m.kind === "wardrobe") {
        if (target.outfitSheet) target.outfitSheets = [...(target.outfitSheets ?? []), asset.id];
        else target.outfitSheet = asset.id;
      } else if (m.kind === "place" && sk === "set-cutaway") {
        if (target.cutaway) target.cutaways = [...(target.cutaways ?? []), asset.id];
        else target.cutaway = asset.id;
      } else if (m.kind === "place" && sk === "set-tour") {
        if (target.tour) target.tours = [...(target.tours ?? []), asset.id];
        else target.tour = asset.id;
      } else if (m.kind === "place" && (sk === "set-hero" || sk === "set-view")) {
        const viewId = job.view || (sk === "set-hero" ? (m.views?.find((x) => x.anchor)?.id ?? m.views?.[0]?.id ?? "master") : "master");
        const views = (target.views ??= []);
        let vw = views.find((x) => x.id === viewId);
        if (!vw) {
          const base = variant ? m.views?.find((x) => x.id === viewId) : undefined;
          vw = {
            id: viewId,
            label: base?.label ?? (viewId === "master" ? "Master corner" : viewId),
            ...((sk === "set-hero" || base?.anchor) && !views.some((x) => x.anchor) ? { anchor: true } : {}),
          };
          views.push(vw);
        }
        if (vw.asset) vw.takes = [...(vw.takes ?? []), asset.id];
        else vw.asset = asset.id;
      } else if (target.images?.length) target.kept = [...(target.kept ?? []), asset.id];
      else target.images = [asset.id];
    });
  }
  if (!job.shot) return;
  updateProject(
    projectId,
    (p) => {
      const s = p.shots.find((x) => x.id === job.shot);
      // The shot may have gone, or become footage, while the take was being made.
      if (!s || (s.content.kind !== "placeholder" && s.content.kind !== "generated")) return;
      const g: Generated = s.content.kind === "generated" ? s.content : { kind: "generated", prompt: job.request.prompt };
      if (g.takes?.includes(asset.id)) return;
      g.takes = [...(g.takes ?? []), asset.id];
      const showing = g.take ? p.assets.find((a) => a.id === g.take) : undefined;
      const r = job.request;
      // A take with its mouths changed or a draft finalized at 1080p replaces the take it was made from.
      const dubbed = !!r.clip && r.clip.asset === showing?.id;
      const finalized = !!r.draft;
      const draftSource = finalized ? p.assets.find((a) => a.id === r.draft!.asset) : undefined;
      const draftParams = (draftSource?.provenance?.params ?? {}) as {
        start?: string;
        end?: string;
        camera?: Camera;
        audioRefs?: AudioRef[];
        shotSeconds?: number;
      };
      const better =
        asset.kind === "video" &&
        (showing?.kind === "image" || dubbed || (finalized && showing?.id === r.draft!.asset) || (job.quality === "final" && qualityOf(showing) !== "final"));
      if (!showing || better) {
        const leadAsk = finalized
          ? {
              ...r,
              start: draftParams.start,
              end: draftParams.end,
              camera: draftParams.camera,
              audioRefs: draftParams.audioRefs,
              shotSeconds: draftParams.shotSeconds ?? r.shotSeconds,
            }
          : r;
        const spare = takeLead(leadAsk, asset.kind === "video" ? asset.duration : undefined, (id) => p.assets.find((a) => a.id === id)?.duration);
        // What it was made from: the clip's own board and movement, for one whose mouths were changed or finalized from a draft.
        const made = dubbed
          ? g
          : finalized
            ? {
                start: draftParams.start ?? g.start,
                end: draftParams.end ?? g.end,
                refs: draftSource?.provenance?.refs?.filter((id) => p.assets.find((a) => a.id === id)?.kind === "image") ?? g.refs,
                drive: g.drive,
              }
            : r;
        const { start: _s, end: _e, in: _i, refs: _r, drive: _d, camera: kept, speech: _p, audioRefs: keptAudio, videoRefs: keptVideo, extend: _ex, ...rest } = g;
        Object.assign(rest, {
          take: asset.id,
          ...(asset.kind === "video" ? { clipPrompt: r.prompt } : { prompt: r.prompt }),
          provider: job.route,
          model: job.model,
          ...(made.start ? { start: made.start } : {}),
          ...(made.end ? { end: made.end } : {}),
          ...(made.refs?.length ? { refs: made.refs } : {}),
          ...(made.drive ? { drive: made.drive } : {}),
          // The camera and audio references this take kept; one with its mouths changed or finalized from a draft keeps them.
          ...(dubbed
            ? kept
              ? { camera: kept }
              : {}
            : finalized
              ? draftParams.camera
                ? { camera: cameraOnShot(draftParams.camera) }
                : kept
                  ? { camera: kept }
                  : {}
              : r.camera && !r.extend
                ? { camera: cameraOnShot(r.camera) }
                : {}),
          ...(r.speech ? { speech: speechOnShot(r.speech) } : {}),
          ...(dubbed
            ? keptAudio?.length
              ? { audioRefs: keptAudio }
              : {}
            : finalized
              ? draftParams.audioRefs?.length
                ? { audioRefs: draftParams.audioRefs }
                : keptAudio?.length
                  ? { audioRefs: keptAudio }
                  : {}
              : r.audioRefs?.length
                ? { audioRefs: r.audioRefs }
                : {}),
          ...(dubbed
            ? keptVideo?.length
              ? { videoRefs: keptVideo }
              : {}
            : r.videoRefs?.length
              ? { videoRefs: r.videoRefs }
              : {}),
          ...(r.extend ? { extend: r.extend } : {}),
          ...(r.multiShot ? { multiShot: true } : {}),
          ...(spare > 0 ? { in: Math.round(spare * 1000) / 1000 } : {}),
        });
        s.content = rest;
      } else s.content = g;
      const level = asset.kind === "video" ? (job.quality === "final" ? "final" : "rough") : "board";
      if (FIDELITY.indexOf(s.fidelity) < FIDELITY.indexOf(level)) s.fidelity = level;
    },
    job.cut,
  );
}

// ---- Saying where things are.

/** One line about a job, for the agent's tools. */
export function describeJob(j: MakeJob): string {
  const model = CATALOG.find((m) => m.id === j.model)?.label ?? j.model;
  const d = j.request.drive;
  const s = j.request.speech;
  const c = j.request.clip;
  const ar = j.request.audioRefs;
  const vr = j.request.videoRefs;
  const sheetDesc =
    j.sheetKind === "face-sheet"
      ? "360° face sheet"
      : j.sheetKind === "outfit-sheet"
        ? "outfit sheet"
        : j.sheetKind === "voice-sheet"
          ? "speaking reference"
          : j.sheetKind === "prop-scale"
            ? "prop scale video"
            : j.sheetKind === "set-hero"
              ? "master set view"
              : j.sheetKind === "set-cutaway"
                ? "set dollhouse cutaway"
                : j.sheetKind === "set-view"
                  ? `angle ${j.view ?? "view"}`
                  : j.sheetKind === "set-tour"
                    ? "set walkthrough video"
                    : j.sheetKind === "portrait" || j.portrait
                      ? "portrait"
                      : "sheet";
  const what = [
    j.shot ? `shot ${j.shot}` : j.sheet ? `${sheetDesc} for @${j.sheet}` : j.op,
    model,
    j.quality ?? "",
    j.request.seconds ? `${j.request.seconds}s` : "",
    j.request.aspect ?? "",
    d ? `following ${d.asset} ${d.from}–${d.to}s` : "",
    s ? `saying ${"lines" in s ? `line${s.lines.length === 1 ? "" : "s"} ${s.lines.join(", ")}` : `${s.asset} ${s.from}–${s.to}s`}` : "",
    c ? `with the mouths changed in ${c.asset} ${c.from}–${c.to}s` : "",
    j.request.extend ? `extending ${j.request.extend.asset}` : "",
    j.request.cameraKind === "reangle" ? "re-angling" : "",
    j.request.cameraKind === "restyle" ? "restyling" : "",
    ar?.length ? `with ${ar.length} audio ref${ar.length === 1 ? "" : "s"}` : "",
    vr?.length ? `with ${vr.length} video ref${vr.length === 1 ? "" : "s"}` : "",
    j.request.draft ? `finalizing draft ${j.request.draft.asset}` : "",
  ]
    .filter(Boolean)
    .join(" · ");
  const queue = j.route === "comfy" ? "ComfyUI's" : "fal's";
  const where =
    j.status === "done"
      ? `done: ${j.asset}`
      : j.status === "failed"
        ? `failed: ${j.error}`
        : j.status === "canceled"
          ? "canceled"
          : j.status === "queued"
            ? "about to be sent"
            : j.position !== undefined
              ? `waiting, ${j.position + 1} in ${queue} queue`
              : "being made";
  return `${j.id} (${what}): ${where}`;
}
