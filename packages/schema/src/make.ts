/**
 * Making new footage: what a request asks for, the models that could make it, and for each one whether it can and,
 * if not, why. Pure, so the studio's picker, the engine and the agent's tools all give the same answer. The models
 * themselves are in catalog.ts; the engine knows which services are connected and runs the jobs.
 */
import { slugify } from "./formats.ts";
import { brandAssetIds } from "./brand.ts";
import { resolveTimeline } from "./resolve.ts";
import { resolveSetViews, setAnchorAsset, setSpatialSummary, type ResolvedSetView } from "./set.ts";
import type {
  Asset,
  AudioRef,
  Blockout,
  CastMember,
  CastProposal,
  Cinematography,
  ExtendMode,
  Format,
  HeadwearMode,
  Look,
  Project,
  ProjectFile,
  PromptLint,
  Shot,
  ShotContent,
  VideoRef,
} from "./types.ts";

/**
 * What can be asked for. Lip sync is video with speech (MakeRequest.speech). More join as they're wired up: extend,
 * edit-video, swap, restore, isolate.
 */
export const MAKE_OPS = ["image", "video"] as const;
export type MakeOp = (typeof MAKE_OPS)[number];

/**
 * The shape of a request a service has its own endpoint for: a clip that copies movement from another is "drive"; a
 * picture made to say something (lip-synced to its sound) is "talk", and a clip whose mouths are changed to say it "dub".
 * One that keeps the camera of another (a blockout's move, framing and cuts) is "camera". One that renders a completed
 * 480p draft at 1080p by its saved provider draft id is "finalize". A model with dedicated "edit" or "extend"
 * endpoints uses those instead of general camera conditioning for a restyle or continuation.
 */
export type RequestShape = "text" | "start" | "refs" | "drive" | "talk" | "dub" | "camera" | "edit" | "extend" | "finalize";

/** Limits on reference audio clips a video model (or one of its routes) accepts on reference-to-video. */
export type AudioTake = { max: number; minSeconds: number } & (
  | { maxSeconds: number; maxTotalSeconds: number; maxTotalMiB?: never }
  // A byte budget is checked on the actual encoded files in the engine.
  | { maxTotalMiB: number; maxSeconds?: never; maxTotalSeconds?: never }
);

/** What it takes here, when that's less than the model takes elsewhere: no end frame, fewer references, tighter or no audio references. */
export type RouteTakes = {
  start?: boolean;
  end?: boolean;
  refs?: number;
  audio?: AudioTake | false;
  /** Whether a continuation accepts other video references alongside its source clip. */
  extendWithVideoRefs?: boolean;
};

/** How a model prefers character face + outfit ingredients to be packaged at dispatch time. */
export type CastPackStrategy = "split-360" | "split-single" | "combined";

/** What a reference picture contributes in a multi-reference prompt. */
export type CastRefRole = "face-sheet" | "portrait" | "outfit" | "sheet" | "composite" | "picture" | "prop" | "place" | "set-view" | "set-sheet" | "style";

/**
 * One packed reference slot prepared for a model: a direct project asset, a procedural face+outfit composite, or a
 * procedural multi-angle room location sheet materialized on disk via sharp before upload.
 */
export type PackedRef =
  | { kind: "asset"; asset: string; role?: CastRefRole; label?: string }
  | { kind: "composite"; face: string; outfit: string; mode: "portrait-outfit" | "face360-outfit"; role: "composite"; label?: string }
  | { kind: "set-sheet"; views: { asset: string; label: string }[]; role: "set-sheet"; label?: string };

/** Services whose ephemeral upload endpoint returns a public HTTPS URL usable by providers without file uploads (OpenRouter). */
export const HTTPS_VIDEO_HOSTS = ["fal", "higgsfield", "tein"] as const;
export const HTTPS_AUDIO_HOSTS = ["fal", "higgsfield"] as const;

/** One place a model runs, and what it costs there. */
export type ModelRoute = {
  /** The service, by its id in the engine's services list: "fal". */
  via: string;
  /** Available by explicit model selection in the picker and to agents, excluded from Auto. */
  manualOnly?: boolean;
  /** Which of the engine's adapters turns a request into this service's inputs ("kling", "wan", "nano-banana"). */
  shape: string;
  /** The service's own id for each shape of request it takes. */
  endpoints: Partial<Record<RequestShape, string>>;
  /**
   * In US dollars, from the service's own page. Estimates, not quotes. `finalPerSecond`: for a model that makes both,
   * a final's price, when finals are made larger than roughs (Wan 3.0's roughs at 480p, its finals at 1080p).
   * `minimum`: the least one take costs, for a service that bills a short take as a longer one.
   * `camera`: for a take with a reference video, where the service has its own rate for that and bills the
   * clip's seconds as well as the take's; `least` is the fewest seconds it bills, as a share of the take's on top of
   * them, rounded up to a whole second (Tein: two thirds, so a 10-second take bills 17 at least). `takeOnly`: the
   * service has its own rate for such a take but bills only the take's seconds at it, not the clip's (Higgsfield).
   */
  price: {
    perImage?: number;
    perSecond?: number;
    finalPerSecond?: number;
    minimum?: number;
    /** Reference generation including image-only and audio-only requests. Video input billing uses camera when supplied. */
    refs?: { perSecond: number; finalPerSecond?: number };
    camera?: { perSecond: number; finalPerSecond?: number; least?: number; takeOnly?: boolean };
  };
  /** Whether what it makes here may be used commercially, when that isn't simply yes (see Commercial). */
  commercial?: Commercial;
  /** For video: the lengths it makes here, when that's less than the model makes elsewhere (a workflow on your own card). */
  lengths?: number[] | { min: number; max: number };
  /** What it takes here, when that's less than the model takes elsewhere: no end frame, fewer references, tighter or no audio references. */
  takes?: RouteTakes;
  /**
   * Services that can temporarily stage local video/audio to a public HTTPS URL when this route doesn't accept inline
   * uploads or data URLs for them (OpenRouter). Checked in `fitModel` whenever the request carries a reference video
   * (`camera` clip/video blockout) or audio (`audioRefs` / `speech`).
   */
  stageMedia?: { video?: readonly string[]; audio?: readonly string[] };
  /** Optional per-route override for how decoupled character face + outfit ingredients are packaged. */
  castPack?: CastPackStrategy;
  /** Roughly how long one take takes here, when that isn't the model's usual. */
  wait?: number;
  /** It draws real people here, though the model won't elsewhere (Seedance 2.5 through Tein, which keeps the faces it's given). */
  realPeople?: boolean;
  /**
   * When this route lacks native `audio_urls` (`takes.audio === false`) but supports `reference_video`, `{ kind: "voice" }`
   * audio refs can be muxed onto a black-screen MP4 and passed as a reference video (Tein Seedance 2.5).
   */
  voiceVideoFallback?: boolean;
  /**
   * When rough takes on this route run in draft mode (`draft: true`) and can later be finalized at 1080p by their
   * saved draft id without re-rolling. `expiresDays` is how long the provider keeps the draft; `discount` (optional)
   * is the fraction off standard per-second rates when finalizing a draft (e.g. Tein's 0.03).
   */
  draft?: { expiresDays: number; discount?: number };
  /**
   * What to know about this model on this service, in a sentence for the person and the agent: what it does here that
   * it doesn't elsewhere, and what the service asks of them ("Keeps real faces from your own photos; Tein's terms want
   * each person's consent").
   */
  note?: string;
};

/**
 * What a model's license lets the person do with what it makes on a route, when that isn't simply yes (a service that
 * sells it for commercial use, or an open license like Apache 2.0 or MIT): "no", not for commercial use (the model's
 * license, or a part it runs on, like a face detector); "limited", only within limits (revenue, where you are); or
 * "unclear", when what the service says and what the model's makers say disagree. `why` says which and how.
 */
export type Commercial = { use: "no" | "limited" | "unclear"; why: string };

/** A route's commercial use for people, in a few words: "not for commercial use". */
export const commercialWords = (c: Commercial) => (c.use === "no" ? "not for commercial use" : c.use === "limited" ? "commercial use limited" : "commercial use unclear");

export type CatalogModel = {
  id: string;
  label: string;
  /** Who made it. */
  by: string;
  /** One line on what it's good for. */
  note: string;
  ops: MakeOp[];
  /** For video: whether it's for roughs (fast and cheap, to judge the cut) or finals (the best there is). */
  tier?: Quality;
  /**
   * What it can be given besides a prompt: a picture to start from, one to end on, and how many references. `drive`:
   * it copies the movement of the people in a clip onto the people in the start picture, and needs both. `speech`: it
   * lip-syncs to a voice, making the start picture talk or, with `clip`, changing the mouths in a clip. `camera`: it
   * keeps the camera of a clip it's given (the move, the framing, where the cuts fall), and how long a clip it takes.
   * `audio`: it takes reference audio clips alongside reference pictures (and camera blockouts) on reference-to-video.
   * `draft`: rough takes run in draft mode and can later be finalized at 1080p by their saved draft id without re-rolling.
   */
  takes: {
    start?: boolean;
    end?: boolean;
    /** Can land on a locked last frame even without a first frame. */
    endOnly?: boolean;
    refs?: number;
    startWithRefs?: boolean;
    drive?: boolean;
    speech?: boolean;
    clip?: boolean;
    camera?: { min: number; max: number };
    maxVideos?: number;
    /** Total across all reference videos, including a camera clip or a native edit/extension source. */
    maxVideoSeconds?: number;
    /** Extension uses a separate previous clip alongside normal references and an explicit output aspect. */
    previousVideo?: boolean;
    /** Shared budget across pictures, videos and audio clips. */
    maxTotalRefs?: number;
    audio?: AudioTake;
    draft?: boolean;
  };
  /** Maximum prompt length in characters when the upstream model enforces a hard cap (e.g. 15,000 on MAGI-2). */
  maxPromptChars?: number;
  /** For video: the lengths it makes, as a list or a range, in seconds. */
  lengths?: number[] | { min: number; max: number };
  /** The aspects it makes ("16:9"), or "any". When it starts from a picture, the picture's shape decides instead. */
  aspects: string[];
  /** Makes its own sound. */
  sound?: boolean;
  /**
   * The service won't draw real people's faces (Seedance, Gemini Omni Flash), so a shot with one goes elsewhere: to
   * another model, or to a route of this one that does (its `realPeople`).
   */
  refusesRealPeople?: boolean;
  /** How this model prefers decoupled character face + outfit sheets to be supplied (default "split-360"). */
  castPack?: CastPackStrategy;
  /** Roughly how long one take takes, in seconds, for estimates. */
  wait?: number;
  routes: ModelRoute[];
};

/** A video take is a rough (to judge the cut cheaply) or a final (made again with the best model, once the cut holds). */
export type Quality = "rough" | "final";

/** Finalize a completed 480p draft take at 1080p on the same model and provider without re-rolling. */
export type DraftAsk = {
  /** Asset id of the draft rough take in this project. */
  asset: string;
  /** Provider's draft/task identifier (fal draft_id, Tein job id, Runway task id, Higgsfield request_id). */
  id: string;
  /** Catalog model id that made the draft (e.g. "seedance-2.5"). */
  model: string;
  /** Provider route id that made the draft (e.g. "fal", "tein", "runway", "higgsfield"). */
  route: string;
  /** Reference video duration from the original draft, when it used a video input (affects 1080p completion pricing). */
  cameraSeconds?: number;
  /** ISO 8601 expiry timestamp after which the provider rejects finalization. */
  expiresAt?: string;
};

/** Something to make: the operation, its inputs (asset ids), and what the shot it's for needs. */
export type MakeRequest = {
  op: MakeOp;
  prompt: string;
  /** For video: Auto prefers models of this tier. */
  quality?: Quality;
  /** For video: finalize a completed 480p draft at 1080p on the same model and provider without re-rolling. */
  draft?: DraftAsk;
  start?: string;
  end?: string;
  refs?: string[];
  /** Model-packed reference slots (direct assets or procedural face+outfit composites); overrides `refs` count for fitting and upload. */
  packedRefs?: PackedRef[];
  /** For video that copies movement: the stretch of a clip to follow. */
  drive?: Drive;
  /** For video that lip-syncs: what it says. The start picture is made to say it, or the mouths in `clip` are. */
  speech?: Speech;
  /** For video that changes the mouths in a clip to say `speech`: the stretch of the clip. */
  clip?: Stretch;
  /** For video that keeps another clip's camera: the stretch of a clip, or of a cut drawn as a blockout, to follow. */
  camera?: Camera;
  /** How the model should use a source video, when more specific than camera guidance. */
  cameraKind?: "clip" | "blockout" | "relight" | "restyle" | "swap" | "perform" | "reangle" | "extend";
  /** For video that follows reference audio (music beat, voiced lines, character voice timbre, or an audio clip). */
  audioRefs?: AudioRef[];
  /** Additional multimodal reference videos (speaking character voiceSheets, prop scale clips, voice MP4s, extension tails). */
  videoRefs?: VideoRef[];
  /** When set, seamlessly extends a prior video asset from its final frame and trailing momentum. */
  extend?: { asset: string; from?: number; to?: number; mode?: ExtendMode };
  /** True when intentionally generating a multi-shot 12–30s sequence (skips single-continuous-shot guards). */
  multiShot?: boolean;
  /** True when the caller supplied a complete structured prompt (Shotcaller/Magicut) and wants raw handle formatting without inline @cast prose expansion. */
  rawPrompt?: boolean;
  /** The real people in it, by name: characters made from the person's own photos or clips (realPeople). */
  realPeople?: string[];
  /** How long it has to play, in seconds (the shot's length, or the stretch it follows). */
  seconds?: number;
  /** The shape it has to fill: "9:16". */
  aspect?: string;
  /** How many takes. */
  count?: number;
  /** Where to make it, when the model runs in more than one place ("chatgpt" rather than "openai"); default the cheapest that's ready. */
  via?: string;
};

/**
 * Whether a service can be used now. `label` is its name for people ("fal"). `endpoints` says why some of its endpoints
 * can't be used even so: what one is missing (to install), or what the machine it runs on can't do. A service that
 * isn't connected can say the second too, about this computer (ComfyUI on a laptop with no graphics card it could use).
 */
export type ServiceState = { label: string; endpoints?: Record<string, Unusable> } & (
  | { state: "ready"; balanceUsd?: number }
  | { state: "missing" }
  | { state: "failing"; detail: string }
);

/** Why one endpoint of a service can't be used: something to install first, or a machine that can't run it. */
export type Unusable = { kind: "install" | "machine"; reason: string };

/** Why a model can't make this request, said so the studio and the agent can show it as it is. */
export type Why =
  | { kind: "fit"; reason: string; fix?: "split" | "drop-refs" | "drop-end" | "via-start-frame" }
  | { kind: "connect"; reason: string; services: string[] }
  | { kind: "install"; reason: string; service: string }
  | { kind: "machine"; reason: string; service: string }
  | { kind: "funds"; reason: string; balanceUsd: number; needUsd: number }
  | { kind: "failing"; reason: string; service: string };

export type FitOk = {
  ok: true;
  model: string;
  label: string;
  route: string;
  manualOnly?: boolean;
  /** Where it runs, for people: "fal", "ChatGPT plan". */
  where: string;
  /** The other connected places it could run now, in preference and cost order. */
  also?: { route: string; where: string; usd?: number; commercial?: Commercial; note?: string; manualOnly?: boolean }[];
  /** The service's endpoint for this shape of request. */
  endpoint: string;
  /** The length to ask for: the shot's plus a little either side when the model allows it. */
  seconds?: number;
  /** The aspect to ask for, when the model takes one. */
  aspect?: string;
  /** Estimated cost of all the takes, in US dollars. */
  usd?: number;
  /** Roughly how long, in seconds. */
  wait?: number;
  /** When what it makes there isn't simply free to use commercially: why. */
  commercial?: Commercial;
  /** What to know about the model on this service (the route's `note`). */
  note?: string;
};
export type Fit = FitOk | { ok: false; model: string; label: string; why: Why };

/**
 * Takes are made this much longer at each end, when the model allows, so the shot can be retimed without another. A
 * locked frame leaves room for a handle only at the opposite end. Two locked frames leave no room at either end.
 */
export const HANDLE = 0.5;

/** A character sample or an explicit voice track can supply timbre through a voice-only video adapter. */
export const isVoiceAudioRef = (a: AudioRef): a is Extract<AudioRef, { kind: "voice" }> | (Extract<AudioRef, { kind: "asset" }> & { role: "voice" }) =>
  a.kind === "voice" || (a.kind === "asset" && a.role === "voice");

/** Whether an audio reference is locked to the cut's own timeline (music or voiced lines). */
export const isTimelineAudioRef = (a: AudioRef): boolean => a.kind === "music" || a.kind === "speech";
/** Whether any audio reference locks the take's timing to the cut's own timeline (no lead handle; output audio muted to avoid double-play). */
export const hasTimelineAudioRef = (refs: AudioRef[] | undefined): boolean => !!refs?.some(isTimelineAudioRef);

/**
 * How much longer than the shot to make a take, in all. One that follows a clip or says a line has its spare either
 * side. One that keeps a clip's camera or follows a timeline-synced audio reference has none: it runs cut for cut.
 */
const spareOf = (req: Pick<MakeRequest, "start" | "end" | "drive" | "speech" | "camera" | "audioRefs">) =>
  req.camera || hasTimelineAudioRef(req.audioRefs) ? 0 : req.drive || req.speech ? 2 * HANDLE : (Number(!req.start) + Number(!req.end)) * HANDLE;

/** A stretch of a file, in seconds of the file. */
export type Stretch = { asset: string; from: number; to: number };
/** A stretch of a clip whose movement a take copies. */
export type Drive = Stretch;
/**
 * A stretch of a legacy blockout cut, in seconds of the cut in one of its formats.
 */
export type CutStretch = { cut: string; format: string; from: number; to: number; shots?: string[]; mode?: "video" | "sheet"; snapshot?: string; snapshotKind?: "video" | "image" };
/**
 * A shot-owned 3D camera blockout (`shot.blockout`), rendered directly without creating a separate cut.
 * `snapshot` records the immutable content-addressed rendered MP4 or 4×4 sheet JPEG once generated.
 */
export type ShotBlockoutStretch = {
  blockout: true;
  shot: string;
  cut: string;
  from: number;
  to: number;
  mode?: "video" | "sheet";
  snapshot?: string;
  snapshotKind?: "video" | "image";
};
/** What a take keeps the camera of: a stretch of a clip, a shot's own blockout, or a legacy blockout cut stretch. */
export type Camera = Stretch | CutStretch | ShotBlockoutStretch;
/** Whether a camera reference is a 3D blockout (shot-owned or legacy cut). */
export const isCameraBlockout = (c: Camera | undefined): c is CutStretch | ShotBlockoutStretch => !!c && ("blockout" in c || "cut" in c);
/** Whether a camera blockout is sent as a 4×4 16-frame contact sheet image instead of a reference video. */
export const isCameraSheet = (c: Camera | undefined): c is CutStretch | ShotBlockoutStretch => isCameraBlockout(c) && c.mode === "sheet";

/** Total duration of a shot-owned blockout, in seconds. */
export function blockoutDuration(b: Blockout): number {
  return Math.round(b.beats.reduce((sum, beat) => sum + beat.duration, 0) * 1000) / 1000;
}

/**
 * Synthesizes a stand-in 1-track `Project` from a shot's `blockout` in the format closest to `aspect`, so both Studio's
 * live Remotion `<Player>` and the engine's Remotion renderer play and render shot-owned blockouts directly.
 */
export function blockoutProject(
  project: Pick<Project, "id" | "title" | "sources" | "codeRoot" | "look" | "brief" | "assets" | "cast" | "formats">,
  shotId: string,
  blockout: Blockout,
  aspect?: string,
): { project: Project; format: Format; duration: number } {
  const want = aspect ?? aspectOf(project.formats[0]!.width, project.formats[0]!.height);
  const [w, h] = want.split(":").map(Number);
  const targetRatio = (w || 16) / (h || 9);
  const off = (f: { width: number; height: number }) => Math.abs(Math.log(f.width / f.height / targetRatio));
  const best = project.formats.reduce((a, b) => (off(b) < off(a) ? b : a));
  let format: Format = best;
  // If no existing format matches the requested aspect closely, synthesize an even-dimensioned 30fps format of that shape.
  if (off(best) > 0.08) {
    const long = 1280;
    const even = (n: number) => Math.max(2, Math.round(n / 2) * 2);
    const width = targetRatio >= 1 ? long : even(long * targetRatio);
    const height = targetRatio >= 1 ? even(long / targetRatio) : long;
    format = { id: `blockout-${want.replace(":", "x")}`, label: want, width, height, fps: best.fps || 30 };
  }
  const duration = blockoutDuration(blockout);
  const shots: Shot[] = blockout.beats.map((b, i) => {
    let beatProps = b.props;
    // Automatically inject a set's parametric 3D room stage into `kit:Previs` when the beat references `place: "<setId>"`.
    if (b.component === "kit:Previs" && beatProps && typeof beatProps.place === "string" && !beatProps.stage) {
      const placeId = beatProps.place.split(/[/:]/)[0];
      const place = project.cast?.find((m) => m.id === placeId && m.kind === "place");
      if (place?.stage) {
        beatProps = { ...beatProps, stage: place.stage };
      }
    }
    return {
      id: b.id,
      track: "video",
      ...(b.label ? { label: b.label } : {}),
      ...(i === 0 ? { start: { kind: "time" as const, t: 0 } } : {}),
      duration: b.duration,
      content: { kind: "coded" as const, component: b.component, ...(beatProps ? { props: beatProps } : {}) },
      fidelity: "rough" as const,
    };
  });
  const virtual: Project = {
    id: project.id,
    title: project.title,
    sources: project.sources,
    ...(project.codeRoot ? { codeRoot: project.codeRoot } : {}),
    ...(project.look ? { look: project.look } : {}),
    brief: project.brief,
    assets: project.assets,
    ...(project.cast ? { cast: project.cast } : {}),
    cut: { id: `blockout-${shotId}`, name: `Blockout · ${shotId}` },
    recipe: "motion",
    spec: {},
    formats: [format],
    stages: {
      brief: { status: "done" },
      material: { status: "done" },
      structure: { status: "done" },
      board: { status: "done" },
      assemble: { status: "done" },
      craft: { status: "done" },
      sound: { status: "skipped" },
      finish: { status: "done" },
    },
    spine: "shots",
    tracks: [{ id: "video", kind: "picture", label: "Blockout" }],
    shots,
    notes: [],
  };
  return { project: virtual, format, duration };
}

/**
 * The stretch of a blockout a take follows: all of the cut, or from the first of `shots` to the last, in whichever of
 * the cut's formats is closest in shape to what's being made (`aspect`, like "9:16"), so a vertical take follows the
 * blockout drawn vertical. `missing` are shots asked for that the cut doesn't have in that format, and `has` the ones
 * it does. The studio shows this stretch before a take is made, and the engine renders the same one.
 */
export function blockoutStretch(blockout: Project, shots: string[] | undefined, aspect: string): { format: Format; from: number; to: number; missing: string[]; has: string[] } {
  const [w, h] = aspect.split(":").map(Number);
  const off = (f: { width: number; height: number }) => Math.abs(Math.log(f.width / f.height / ((w || 16) / (h || 9))));
  const format = blockout.formats.reduce((best, f) => (off(f) < off(best) ? f : best));
  const tl = resolveTimeline(blockout, format.id);
  const has = tl.shots.map((s) => s.id);
  if (!shots?.length) return { format, from: 0, to: tl.duration, missing: [], has };
  const spans = shots.flatMap((id) => tl.shots.find((s) => s.id === id) ?? []);
  const missing = shots.filter((id) => !has.includes(id));
  return { format, from: spans.length ? Math.min(...spans.map((s) => s.start)) : 0, to: spans.length ? Math.max(...spans.map((s) => s.end)) : 0, missing, has };
}

/**
 * What a take says, as sound: the cut's voice lines as they're heard between two seconds of the cut (in its first
 * format; anything else heard then is left out), or a stretch of a file's own sound.
 */
export type Speech = { lines: string[]; from: number; to: number } | Stretch;

/**
 * The stretch a take follows (the clip whose movement it copies, the sound it says): the one asked for, widened to the
 * take's length where there's room (evenly either side, else on the side that has it), and how far into it the
 * asked-for stretch starts (where the shot starts in the take).
 */
export function driveWindow(drive: Pick<Stretch, "from" | "to">, seconds: number, duration = Infinity): { from: number; to: number; lead: number } {
  const want = drive.to - drive.from;
  const extra = Math.max(0, seconds - want);
  const before = Math.min(drive.from, Math.max(extra / 2, extra - Math.max(0, duration - drive.to)));
  const r = (x: number) => Math.round(x * 1000) / 1000;
  const from = drive.from - before;
  return { from: r(from), to: r(Math.min(duration, from + Math.max(seconds, want))), lead: r(before) };
}

/**
 * The sound a take that lip-syncs says, widened to the take's length as driveWindow does, and for one that changes the
 * mouths in a clip, the clip's stretch too: the clip has the say (`duration` is its length, else the sound file's), and
 * the sound moves with it. The cut's voice is silent past either end, so the sound can always be widened.
 */
export function speechWindow(speech: Speech, clip: Stretch | undefined, seconds: number, duration = Infinity): { from: number; to: number; lead: number; clip?: { from: number; to: number } } {
  if (!clip) return driveWindow(speech, seconds, duration);
  const w = driveWindow(clip, seconds, duration);
  const r = (x: number) => Math.round(x * 1000) / 1000;
  const from = r(speech.from - w.lead);
  return { from, to: r(from + w.to - w.from), lead: w.lead, clip: { from: w.from, to: w.to } };
}

/** How a take was asked for, as far as where a shot starts in it goes. */
type Asked = Pick<MakeRequest, "start" | "end" | "drive" | "speech" | "clip" | "camera" | "audioRefs" | "seconds"> & { shotSeconds?: number };

/**
 * Where a shot starts in a take made for it: one that follows a clip, or says what's heard, where the stretch asked for
 * does. Any other clip opens on its start frame, so the approved board is what's seen first, unless it has an end
 * frame, which the shot ends on. One from words alone has its spare evenly either side.
 */
export function takeLead(r: Asked, duration: number | undefined, durationOf: (asset: string | undefined) => number | undefined): number {
  if (r.speech) return speechWindow(r.speech, r.clip, r.seconds ?? (r.clip ?? r.speech).to - (r.clip ?? r.speech).from, durationOf(r.clip?.asset ?? ("asset" in r.speech ? r.speech.asset : undefined))).lead;
  if (r.drive) return driveWindow(r.drive, r.seconds ?? r.drive.to - r.drive.from, durationOf(r.drive.asset)).lead;
  // One that keeps a clip's camera or syncs to the cut's music/voice starts where the stretch does; anything it runs over is at its end.
  if (r.camera || hasTimelineAudioRef(r.audioRefs)) return 0;
  if (!duration || !r.shotSeconds) return 0;
  const spare = Math.max(0, duration - r.shotSeconds);
  return r.end ? spare : r.start ? 0 : Math.min(HANDLE, spare / 2);
}

/** The aspects models are asked for, widest first. */
export const ASPECTS = ["21:9", "16:9", "3:2", "4:3", "5:4", "1:1", "4:5", "3:4", "2:3", "9:16"] as const;

const ratio = (aspect: string) => {
  const [w, h] = aspect.split(":").map(Number);
  return w && h ? w / h : NaN;
};

/** The standard aspect closest to a width and height: 1080×1920 is 9:16, 1366×768 is 16:9. */
export function aspectOf(width: number, height: number, options: readonly string[] = ASPECTS): string {
  const r = width / height;
  return options.reduce((best, a) => (Math.abs(Math.log(ratio(a) / r)) < Math.abs(Math.log(ratio(best) / r)) ? a : best), options[0] ?? ASPECTS[0]);
}

/** How much of a picture of aspect `made` is left after cropping it to `wanted` (1 when they match). */
const kept = (made: string, wanted: string) => {
  const a = ratio(made), b = ratio(wanted);
  return Math.min(a, b) / Math.max(a, b);
};

/** A crop that keeps less than this of the picture is no longer the shot that was made. */
const MIN_KEPT = 0.6;

const seconds1 = (s: number) => `${Math.round(s * 10) / 10}s`;
const money = (usd: number) => `$${usd < 1 ? usd.toFixed(2) : usd.toFixed(2).replace(/\.00$/, "")}`;
const list = (xs: string[]) => (xs.length < 2 ? (xs[0] ?? "") : `${xs.slice(0, -1).join(", ")} or ${xs.at(-1)}`);

/** Models without native editing and continuation endpoints still use camera conditioning for those jobs. */
export function shapeOf(
  req: Pick<MakeRequest, "draft" | "start" | "end" | "refs" | "packedRefs" | "drive" | "speech" | "clip" | "camera" | "cameraKind" | "extend" | "videoRefs" | "audioRefs">,
  model?: CatalogModel,
): RequestShape {
  if (req.draft) return "finalize";
  if (req.speech) return req.clip ? "dub" : "talk";
  if (req.drive) return "drive";
  if ((req.extend || req.cameraKind === "extend") && model?.routes.some((r) => r.endpoints.extend)) return "extend";
  if (req.cameraKind === "restyle" && model?.routes.some((r) => r.endpoints.edit)) return "edit";
  if ((req.camera && !isCameraSheet(req.camera)) || req.videoRefs?.length) return "camera";
  if (req.packedRefs?.length || req.refs?.length || req.audioRefs?.length || isCameraSheet(req.camera)) return "refs";
  return req.start || req.end ? "start" : "text";
}

/** The length to ask for, or why it can't be made. */
function lengthFor(model: CatalogModel, wanted: number | undefined, spare: number): { seconds: number } | { why: Why } {
  const l = model.lengths;
  if (!l) return { why: { kind: "fit", reason: `${model.label} doesn't say what lengths it makes` } };
  const options = Array.isArray(l) ? [...l].sort((a, b) => a - b) : undefined;
  const max = options ? options.at(-1)! : (l as { max: number }).max;
  const min = options ? options[0]! : (l as { min: number }).min;
  if (wanted === undefined || !Number.isFinite(wanted)) return { seconds: options ? options[0]! : Math.min(max, Math.max(min, 5)) };
  if (wanted > max + 1e-6) return { why: { kind: "fit", reason: `Makes up to ${seconds1(max)}; this shot is ${seconds1(wanted)}`, fix: "split" } };
  const padded = wanted + spare;
  if (options) {
    const bare = options.find((o) => o >= wanted - 1e-6) ?? max;
    const roomy = options.find((o) => o >= padded - 1e-6);
    // The spare is worth a little more length (5 seconds rather than 4), not a take twice as long at twice the price.
    return { seconds: roomy !== undefined && roomy <= bare * 1.5 ? roomy : bare };
  }
  return { seconds: Math.round(Math.min(max, Math.max(min, padded)) * 100) / 100 };
}

/** The aspect to ask for, or why it can't be made. */
function aspectFor(model: CatalogModel, wanted: string | undefined): { aspect?: string } | { why: Why } {
  if (model.aspects.includes("any")) return { aspect: wanted };
  if (!wanted) return { aspect: model.aspects[0] };
  if (model.aspects.includes(wanted)) return { aspect: wanted };
  const best = model.aspects.reduce((a, b) => (kept(b, wanted) > kept(a, wanted) ? b : a));
  if (kept(best, wanted) >= MIN_KEPT) return { aspect: best };
  return { why: { kind: "fit", reason: `Makes ${list(model.aspects)}, not ${wanted}` } };
}

/** Muse accepts whole 24 fps frames. Stay within the selected range even at the 30-second input limit. */
export const museVideoFrames = (seconds: number) => Math.floor((seconds + 1e-6) * 24);

// All Muse routes use the same 24 fps preparation and bill for the frames actually sent.
const isMuseVideo = (route: Partial<Pick<ModelRoute, "via" | "shape">>) =>
  route.via === "meta" || route.via === "muse-code" || route.shape === "muse-video-2" || route.shape === "openrouter-muse-video-2";

/**
 * Total duration of the reference videos the adapter sends. Each route's existing video rate and minimum
 * apply to the combined estimate. The engine resolves full-asset references to source ranges before fitting.
 */
export function referenceVideoSeconds(route: Partial<Pick<ModelRoute, "via" | "shape" | "voiceVideoFallback">>, req: Pick<MakeRequest, "camera" | "videoRefs" | "audioRefs" | "draft">): number | undefined {
  if (req.draft) return req.draft.cameraSeconds;
  const sent = (seconds: number) => isMuseVideo(route) ? museVideoFrames(seconds) / 24 : seconds;
  const cam = req.camera;
  let duration = cam && !isCameraSheet(cam) && cam.to > cam.from ? sent(cam.to - cam.from) : 0;
  if (Array.isArray(req.videoRefs)) {
    for (const ref of req.videoRefs) {
      if (ref?.to !== undefined && ref.to > (ref.from ?? 0)) duration += sent(ref.to - (ref.from ?? 0));
    }
  }
  // Tein receives each voice as a separate whole-second reference clip (wrapAudioAsBlackVideo).
  if (route.voiceVideoFallback && Array.isArray(req.audioRefs)) {
    for (const a of req.audioRefs) {
      if (a && isVoiceAudioRef(a) && a.to > a.from) duration += Math.min(15, Math.max(2, Math.ceil(a.to - a.from - 1e-3)));
    }
  }
  return duration > 0 ? Math.round(duration * 1000) / 1000 : undefined;
}

/**
 * What a request would cost on a route: per image, or per second of video (a final's own rate when it has one), at
 * least the route's least a take costs, times the takes. A reference price applies even for stills alone.
 */
function costOn(route: ModelRoute, op: MakeOp, shape: RequestShape, seconds: number | undefined, count: number, quality?: Quality, cameraSeconds?: number): number | undefined {
  const referenceRate = (shape === "refs" || shape === "camera") && route.price.refs;
  const rate = cameraSeconds !== undefined && route.price.camera ? route.price.camera : referenceRate || route.price;
  const basePerSecond = (quality === "final" ? rate.finalPerSecond : undefined) ?? rate.perSecond;
  const perSecond = basePerSecond !== undefined && shape === "finalize" && route.draft?.discount ? basePerSecond * (1 - route.draft.discount) : basePerSecond;
  const withClip = cameraSeconds !== undefined && route.price.camera && !route.price.camera.takeOnly;
  let billed = seconds;
  if (seconds !== undefined && withClip) {
    billed = isMuseVideo(route) ? seconds + cameraSeconds : billedWithClip(seconds, cameraSeconds, route.price.camera!.least);
  }
  const each = op === "image" ? route.price.perImage : perSecond !== undefined && billed !== undefined ? Math.max(route.price.minimum ?? 0, perSecond * billed) : undefined;
  return each === undefined ? undefined : Math.round(each * count * 1000) / 1000;
}

/**
 * The seconds a service bills for a take that follows a clip, when it bills the clip too: the clip's (rounded up to a
 * tenth) plus the take's, and never fewer than the take's plus `least` of them, rounded up to a whole second.
 */
export function billedWithClip(seconds: number, clipSeconds: number, least = 0): number {
  const both = Math.ceil(clipSeconds * 10 - 1e-6) / 10 + seconds;
  // Only the input rounds up to a tenth. Keep the fractional duration of a source-length edit.
  return Math.round(Math.max(both, seconds + Math.ceil(seconds * least - 1e-6)) * 1000) / 1000;
}

/** Validates a list of audio references against a model or route's audio limits. */
function checkAudioRefs(refs: AudioRef[], takes: AudioTake, tolerance = 0.05): Extract<Why, { kind: "fit" }> | undefined {
  if (refs.length > takes.max) {
    return { kind: "fit", reason: `Takes up to ${takes.max} audio reference${takes.max === 1 ? "" : "s"}; this has ${refs.length}` };
  }
  let total = 0;
  for (const a of refs) {
    const dur = Math.max(0, a.to - a.from);
    if (!Number.isFinite(dur) || dur <= 0) return { kind: "fit", reason: "Reference audio stretch has zero length" };
    if (takes.maxSeconds !== undefined && dur > takes.maxSeconds + tolerance) {
      return { kind: "fit", reason: `Each audio reference can be up to ${seconds1(takes.maxSeconds)}; this has ${seconds1(dur)}`, fix: "split" };
    }
    // Clips shorter than minSeconds are padded with silence by the engine, so count their padded duration against the total.
    total += Math.max(takes.minSeconds, dur);
  }
  if (takes.maxTotalSeconds !== undefined && total > takes.maxTotalSeconds + tolerance) {
    return { kind: "fit", reason: `Audio references total up to ${seconds1(takes.maxTotalSeconds)}; these total ${seconds1(total)}`, fix: "split" };
  }
  return undefined;
}

/**
 * Whether `model` can make `req` with the services there are, and if so where, at what length and shape, and for
 * about how much. What the model can't do is checked before what isn't connected: connecting a service won't help a
 * model that can't make the shot. When a model runs in more than one ready place, the person's own hardware comes
 * first, then `preferred` (when set), then the cheapest or free route; the rest are listed in `also`.
 */
export function fitModel(model: CatalogModel, req: MakeRequest, services: Record<string, ServiceState>, preferred?: string): Fit {
  const no = (why: Why): Fit => ({ ok: false, model: model.id, label: model.label, why });
  const count = Math.max(1, req.count ?? 1);
  if (!model.ops.includes(req.op)) return no({ kind: "fit", reason: `${model.label} doesn't make ${req.op === "image" ? "images" : "video"}` });
  if (model.maxPromptChars && req.prompt.length > model.maxPromptChars) {
    return no({
      kind: "fit",
      reason: `Prompt is ${req.prompt.length.toLocaleString("en-US")} characters; ${model.label} takes up to ${model.maxPromptChars.toLocaleString("en-US")}`,
    });
  }
  if (req.draft) {
    if (model.id !== req.draft.model) return no({ kind: "fit", reason: `Only ${req.draft.model} can finalize this draft` });
    if (req.draft.expiresAt) {
      const exp = Date.parse(req.draft.expiresAt);
      if (Number.isFinite(exp) && Date.now() >= exp) return no({ kind: "fit", reason: "This draft has expired; generate a new clip instead" });
    }
    const route = model.routes.find((r) => r.via === req.draft!.route && !!r.endpoints.finalize);
    if (!route) return no({ kind: "fit", reason: `${model.label} doesn't support finalizing drafts on ${services[req.draft.route]?.label ?? req.draft.route}` });
    if (req.via && req.via !== route.via) {
      return no({ kind: "fit", reason: `A draft can only be finalized on ${services[route.via]?.label ?? route.via}, where it was made` });
    }
    const st: ServiceState = services[route.via] ?? { label: route.via, state: "missing" };
    const endpoint = route.endpoints.finalize!;
    const seconds = req.seconds;
    const usd = costOn(route, "video", "finalize", seconds, count, "final", req.draft.cameraSeconds);
    if (st.state === "missing") return no({ kind: "connect", reason: `Finalizing this draft runs on ${st.label}`, services: [route.via] });
    if (st.state === "failing") return no({ kind: "failing", reason: `${st.label}: ${st.detail}`, service: route.via });
    const bad = st.endpoints?.[endpoint];
    if (bad) return no({ kind: bad.kind, reason: bad.reason, service: route.via });
    if (st.balanceUsd !== undefined && usd !== undefined && usd > st.balanceUsd) {
      return no({ kind: "funds", reason: `${st.label} has ${money(st.balanceUsd)}; this is about ${money(usd)}`, balanceUsd: st.balanceUsd, needUsd: usd });
    }
    return {
      ok: true,
      model: model.id,
      label: model.label,
      route: route.via,
      where: st.label,
      endpoint,
      seconds,
      aspect: req.aspect,
      usd,
      wait: route.wait ?? model.wait,
      ...(route.commercial ? { commercial: route.commercial } : {}),
      ...(route.note ? { note: route.note } : {}),
    };
  }
  // A model that won't draw real people may still draw them on one of its routes, and then a shot with them runs only there.
  const real = req.realPeople?.length ? req.realPeople : undefined;
  const refuses = (r: ModelRoute) => !!real && !!model.refusesRealPeople && !r.realPeople;
  const theirs = real && `${real.length < 2 ? real[0] : `${real.slice(0, -1).join(", ")} and ${real.at(-1)}`} ${real.length === 1 ? "is" : "are"} from your own photos`;
  if (real && model.routes.every(refuses)) return no({ kind: "fit", reason: `Won't draw real people, and ${theirs}` });
  if (req.drive && !model.takes.drive) return no({ kind: "fit", reason: "Doesn't copy movement from a clip" });
  if (model.takes.drive && !req.drive) return no({ kind: "fit", reason: "Copies the movement in a clip: say which stretch of which clip to follow" });
  if (req.drive && !req.start) return no({ kind: "fit", reason: "Needs a picture of who moves: start from the shot's board" });
  if (req.speech && !model.takes.speech) return no({ kind: "fit", reason: "Doesn't lip-sync to a voice" });
  if (model.takes.speech && !req.speech) return no({ kind: "fit", reason: "Lip-syncs: say what it says (the shot's lines, or a stretch of sound)" });
  if (req.clip && !req.speech) return no({ kind: "fit", reason: "A clip to change the mouths in needs something for them to say" });
  if (req.clip && !model.takes.clip) return no({ kind: "fit", reason: "Makes a picture talk; it doesn't change the mouths in a clip" });
  if (req.speech && !req.clip && !model.takes.start) return no({ kind: "fit", reason: "Changes the mouths in a clip: say which clip (the take the shot shows)" });
  if (req.speech && !req.clip && !req.start) return no({ kind: "fit", reason: "Needs a picture of who speaks: start from the shot's board" });
  if (req.clip && req.start) return no({ kind: "fit", reason: "Changes the mouths in a clip, so it doesn't start from a picture as well" });
  if (model.id === "muse-video-2" && (req.end || (req.start && model.routes.find((r) => r.via === req.via)?.takes?.start === false))) {
    return no({ kind: "fit", reason: "Only fal takes a single start picture for Muse Video. To guide opening and closing frames, put pictures in refs and name them in the prompt, starting with @Image1." });
  }
  const strictLimits = model.takes.maxVideoSeconds !== undefined || model.takes.maxTotalRefs !== undefined;
  const tolerance = strictLimits ? 1e-6 : 0.05;
  const audioRefs = req.audioRefs?.length ? req.audioRefs : undefined;
  if (audioRefs) {
    if (req.drive || req.speech) return no({ kind: "fit", reason: "Audio references can't be combined with movement copy or lip-sync" });
    if (req.start) return no({ kind: "fit", reason: "Audio references go with reference pictures, not a start frame: give the picture as a reference" });
    if (!model.takes.audio) return no({ kind: "fit", reason: "Doesn't take reference audio" });
    const issue = checkAudioRefs(audioRefs, model.takes.audio, tolerance);
    if (issue) return no(issue);
  }
  const sheet = isCameraSheet(req.camera);
  const followed = req.camera && !sheet ? req.camera.to - req.camera.from : undefined;
  const videoCount = (req.camera && !sheet ? 1 : 0) + (req.videoRefs?.length ?? 0);
  const refs = (req.packedRefs?.length ?? req.refs?.length ?? 0) + (sheet ? 1 : 0);
  const shape = shapeOf(req, model);
  const sourceBased = shape === "extend" || shape === "edit";
  if (sourceBased && followed === undefined) return no({ kind: "fit", reason: "A native edit or extension needs a source video" });
  const previous = shape === "extend" && model.takes.previousVideo;
  if (shape === "extend" && !previous && (refs || audioRefs)) {
    return no({ kind: "fit", reason: "Native extension takes videos only. Remove picture and audio references or use reference generation.", fix: "drop-refs" });
  }
  const allRefs = refs + videoCount + (audioRefs?.length ?? 0);
  if (model.takes.maxTotalRefs !== undefined && allRefs > model.takes.maxTotalRefs) {
    return no({ kind: "fit", reason: `Takes up to ${model.takes.maxTotalRefs} references across pictures, video and audio; this has ${allRefs}`, fix: "drop-refs" });
  }
  if (videoCount > 0) {
    if (req.drive || req.speech) return no({ kind: "fit", reason: "Reference videos can't be combined with movement copy or lip-sync" });
    if (req.start) return no({ kind: "fit", reason: "Reference videos go with reference pictures, not from a start frame: give the picture as a reference" });
    const takes = model.takes.camera;
    if (!takes) return no({ kind: "fit", reason: req.camera ? "Doesn't keep the camera of a clip it's given" : "Doesn't take reference videos" });
    const maxVids = model.takes.maxVideos ?? 1;
    const referenceCount = videoCount - (previous ? 1 : 0);
    if (referenceCount > maxVids) {
      return no({ kind: "fit", reason: `Takes up to ${maxVids} reference video${maxVids === 1 ? "" : "s"}; this has ${referenceCount}` });
    }
    // The engine resolves full-asset references into stretches before fitting. Enforce both per-clip and shared
    // limits for models that have them, counting a camera video once and a storyboard sheet as a picture.
    const maxSeconds = model.takes.maxVideoSeconds;
    if (followed !== undefined) {
      if (!Number.isFinite(followed) || followed <= 0) return no({ kind: "fit", reason: "A camera clip needs a positive duration" });
      if (followed < takes.min - tolerance) return no({ kind: "fit", reason: `Follows ${seconds1(takes.min)} of clip at least; this is ${seconds1(followed)}` });
      if (followed > takes.max + tolerance) return no({ kind: "fit", reason: `Follows up to ${seconds1(takes.max)} of clip; this is ${seconds1(followed)}`, fix: "split" });
    }
    if (strictLimits) {
      for (const ref of req.videoRefs ?? []) {
        const duration = (ref.to ?? NaN) - (ref.from ?? 0);
        if (!Number.isFinite(duration) || duration <= 0) return no({ kind: "fit", reason: `Specify the duration of reference video "${ref.asset}"` });
        if (duration < takes.min - tolerance) return no({ kind: "fit", reason: `Each reference video must be at least ${seconds1(takes.min)}; this has ${seconds1(duration)}` });
        if (duration > takes.max + tolerance) return no({ kind: "fit", reason: `Each reference video can be up to ${seconds1(takes.max)}; this has ${seconds1(duration)}`, fix: "split" });
      }
    }
    if (maxSeconds !== undefined) {
      const total = referenceVideoSeconds({}, req) ?? 0;
      if (total > maxSeconds) {
        const hint = isCameraBlockout(req.camera) && !sheet ? ". Use a storyboard sheet to free the blockout's video time" : "";
        return no({ kind: "fit", reason: `Reference videos can total up to ${seconds1(maxSeconds)}; these total ${seconds1(total)}${hint}`, fix: "split" });
      }
    }
  } else if (req.camera && sheet) {
    if (req.drive || req.speech) return no({ kind: "fit", reason: "Keeps a clip's camera, so it doesn't copy movement or lip-sync as well" });
    if (req.start) return no({ kind: "fit", reason: "Keeps a clip's camera from reference pictures, not from a start frame: give the picture as a reference" });
  }
  if (req.start && !model.takes.start) return no({ kind: "fit", reason: "Doesn't start from a picture" });
  if (req.end && !req.start && !model.takes.endOnly) return no({ kind: "fit", reason: "An end frame needs a start frame too", fix: "drop-end" });
  if (req.end && !model.takes.end) return no({ kind: "fit", reason: "Doesn't take an end frame", fix: "drop-end" });
  if (req.end && !req.start && allRefs) return no({ kind: "fit", reason: "A locked last frame cannot be combined with references", fix: "drop-refs" });
  const maxRefs = model.takes.refs ?? 0;
  if (req.op === "video" && req.start && refs > 0 && !model.takes.startWithRefs) {
    return no({
      kind: "fit",
      reason: "Can't combine a locked start frame with reference pictures — use References mode (board as Image 1) or pick Kling 4.0",
      fix: "drop-refs",
    });
  }
  const frameImages = req.op === "video" && req.start && refs > 0 && model.takes.startWithRefs ? 1 + (req.end ? 1 : 0) : 0;
  const totalImages = refs + frameImages;
  if (totalImages > maxRefs) {
    if (maxRefs === 0 && model.takes.start && !req.start) return no({ kind: "fit", reason: "Doesn't take references; a start frame made from them would do", fix: "via-start-frame" });
    return no({
      kind: "fit",
      reason: maxRefs
        ? frameImages
          ? `Takes up to ${maxRefs} images total (including start${req.end ? "/end" : ""} frame); this has ${totalImages}`
          : `Takes up to ${maxRefs} reference${maxRefs === 1 ? "" : "s"}; this has ${refs}`
        : "Doesn't take references",
      fix: "drop-refs",
    });
  }
  let seconds: number | undefined;
  if (shape === "edit") {
    // Native edits follow the source duration, including fractional seconds. There is no output length parameter.
    seconds = Math.round(followed! * 1000) / 1000;
  } else if (req.op === "video") {
    const l = lengthFor(model, req.seconds, spareOf(req));
    if ("why" in l) return no(l.why);
    seconds = l.seconds;
  }
  let aspect: string | undefined;
  // Locked frames and source edits determine their own aspect.
  if (!req.start && !req.end && (!sourceBased || previous)) {
    const a = aspectFor(model, req.aspect);
    if ("why" in a) return no(a.why);
    aspect = a.aspect;
  }

  const state = (r: ModelRoute): ServiceState => services[r.via] ?? { label: r.via, state: "missing" };
  const asked = model.routes.filter((r) => r.endpoints[shape] && (!req.via || r.via === req.via));
  if (!asked.length && req.via) return no({ kind: "fit", reason: `${model.label} doesn't run on ${services[req.via]?.label ?? req.via}` });
  const there = asked.filter((r) => !refuses(r));
  if (asked.length && !there.length) {
    const does = [...new Set(model.routes.filter((r) => r.endpoints[shape] && !refuses(r)).map((r) => state(r).label))];
    return no({ kind: "fit", reason: `Won't draw real people on ${list([...new Set(asked.map((r) => state(r).label))])}, and ${theirs}${does.length ? `; it does on ${list(does)}` : ""}` });
  }
  const given: Record<RequestShape, string> = {
    text: "only a prompt",
    start: "a start frame",
    refs: "references",
    drive: "a clip to follow",
    talk: "a picture to make talk",
    dub: "a clip to change the mouths in",
    camera: "a clip whose camera to keep",
    edit: "a clip to edit",
    extend: "a clip to extend",
    finalize: "a draft to finalize",
  };
  if (!there.length) return no({ kind: "fit", reason: `Nowhere runs ${model.label} with ${given[shape]}` });
  // A route can take less than the model does elsewhere (no end frame on your own card, tighter or no audio references).
  const audioOn = (r: ModelRoute): AudioTake | false | undefined => (r.takes?.audio !== undefined ? r.takes.audio : model.takes.audio);
  const voiceOnlyAudio = !!audioRefs?.length && audioRefs.every(isVoiceAudioRef);
  const maxVids = model.takes.maxVideos ?? (model.takes.camera ? 1 : 0);
  const takesAudioHere = (r: ModelRoute) => {
    if (!audioRefs) return true;
    const t = audioOn(r);
    if (t && !checkAudioRefs(audioRefs, t, tolerance)) return true;
    // Routes without audio_urls (Tein Seedance 2.5) can still carry voice-timbre refs muxed into a black-screen MP4 reference_video.
    if (t === false && r.voiceVideoFallback && voiceOnlyAudio && !!r.endpoints.camera && videoCount + audioRefs.length <= maxVids) {
      return true;
    }
    return false;
  };
  const extraVideos = shape === "extend" && !!req.videoRefs?.length;
  const takesHere = (r: ModelRoute) => (!req.end || r.takes?.end !== false) && totalImages <= (r.takes?.refs ?? maxRefs) &&
    (!extraVideos || r.takes?.extendWithVideoRefs !== false) && takesAudioHere(r);
  const offered = there.filter(takesHere);
  if (!offered.length) {
    const elsewhere = [...new Set(model.routes.filter((r) => r.endpoints[shape] && !refuses(r) && takesHere(r)).map((r) => state(r).label))];
    const places = list([...new Set(there.map((r) => state(r).label))]);
    const alt = elsewhere.length ? `; it does on ${list(elsewhere)}` : "";
    if (extraVideos && there.every((r) => r.takes?.extendWithVideoRefs === false)) {
      return no({ kind: "fit", reason: `Continuation on ${places} takes one source clip. Remove additional video references.`, fix: "drop-refs" });
    }
    if (audioRefs && there.every((r) => !takesAudioHere(r))) {
      if (there.every((r) => audioOn(r) === false)) return no({ kind: "fit", reason: `Doesn't take reference audio on ${places}${alt}` });
      const firstLimit = there.map(audioOn).find((t): t is AudioTake => !!t);
      const why = firstLimit ? checkAudioRefs(audioRefs, firstLimit, tolerance) : undefined;
      return no({ kind: "fit", reason: `${why?.reason ?? "Audio references exceed the limit"} on ${places}${alt}`, ...(why?.fix ? { fix: why.fix } : {}) });
    }
    const what = req.end && there.every((r) => r.takes?.end === false) ? "an end frame" : "this many references";
    return no({ kind: "fit", reason: `Doesn't take ${what} on ${places}${alt}`, fix: what === "an end frame" ? "drop-end" : "drop-refs" });
  }
  // A route can make less than the model does elsewhere (a workflow on your own card): its own length there, or why not.
  const timed = offered.map((r): { r: ModelRoute; seconds?: number } | { r: ModelRoute; why: Why } => {
    if (req.op !== "video" || !r.lengths) return { r, seconds };
    const l = lengthFor({ ...model, lengths: r.lengths }, req.seconds, spareOf(req));
    return "why" in l ? { r, why: l.why } : { r, seconds: l.seconds };
  });
  const routes = timed.filter((x): x is { r: ModelRoute; seconds?: number } => !("why" in x));
  if (!routes.length) return no((timed[0] as { why: Why }).why);

  const needsVideo = shape === "camera" || sourceBased;
  const needsAudio = !!audioRefs?.length || !!req.speech;
  const hostLabel = (id: string) => services[id]?.label ?? ({ fal: "fal", higgsfield: "Higgsfield", tein: "Tein", runway: "Runway" }[id] ?? id);
  const stagingBlock = (r: ModelRoute): { hosts: string[]; kind: "video" | "audio" | "both" } | undefined => {
    const vHosts = needsVideo && r.stageMedia?.video?.length ? r.stageMedia.video : undefined;
    const aHosts = needsAudio && r.stageMedia?.audio?.length ? r.stageMedia.audio : undefined;
    const needV = !!vHosts && !vHosts.some((h) => services[h]?.state === "ready");
    const needA = !!aHosts && !aHosts.some((h) => services[h]?.state === "ready");
    if (!needV && !needA) return undefined;
    if (needV && needA) {
      const both = vHosts!.filter((h) => aHosts!.includes(h));
      return { hosts: both.length ? both : [...new Set([...vHosts!, ...aHosts!])], kind: "both" };
    }
    return needV ? { hosts: [...vHosts!], kind: "video" } : { hosts: [...aHosts!], kind: "audio" };
  };

  const unusable = (r: ModelRoute) => state(r).endpoints?.[r.endpoints[shape]!];
  const rank = (via: string) => (OWN_HARDWARE.includes(via) ? 0 : preferred && via === preferred ? 1 : 2);
  const ready = routes
    .filter(({ r }) => state(r).state === "ready" && !unusable(r) && !stagingBlock(r))
    .map(({ r, seconds }) => ({ r, seconds, usd: costOn(r, req.op, shape, seconds, count, req.quality, referenceVideoSeconds(r, req)), balance: (state(r) as { balanceUsd?: number }).balanceUsd }))
    .sort((a, b) => rank(a.r.via) - rank(b.r.via) || (a.usd ?? Infinity) - (b.usd ?? Infinity));
  const affordable = ready.filter((x) => x.balance === undefined || x.usd === undefined || x.usd <= x.balance);
  if (affordable.length) {
    const [best, ...rest] = affordable.map((x) => ({ ...x, where: state(x.r).label }));
    const also = rest.map((x) => ({
      route: x.r.via, where: x.where, usd: x.usd,
      ...(x.r.manualOnly ? { manualOnly: true } : {}),
      ...(x.r.commercial ? { commercial: x.r.commercial } : {}),
      ...(x.r.note ? { note: x.r.note } : {}),
    }));
    return {
      ok: true,
      model: model.id,
      label: model.label,
      route: best!.r.via,
      ...(best!.r.manualOnly ? { manualOnly: true } : {}),
      where: best!.where,
      ...(also.length ? { also } : {}),
      endpoint: best!.r.endpoints[shape]!,
      seconds: best!.seconds,
      aspect,
      usd: best!.usd,
      wait: best!.r.wait ?? model.wait,
      ...(best!.r.commercial ? { commercial: best!.r.commercial } : {}),
      ...(best!.r.note ? { note: best!.r.note } : {}),
    };
  }
  if (ready.length) {
    const x = ready[0]!;
    return no({ kind: "funds", reason: `${state(x.r).label} has ${money(x.balance!)}; this is about ${money(x.usd!)}`, balanceUsd: x.balance!, needUsd: x.usd! });
  }
  const failing = routes.find(({ r }) => state(r).state === "failing");
  if (failing) {
    const s = state(failing.r) as { label: string; detail: string };
    return no({ kind: "failing", reason: `${s.label}: ${s.detail}`, service: failing.r.via });
  }
  // Connected, but this endpoint can't be used there: something to install first, or a machine that can't run it.
  const blocked = routes.filter(({ r }) => state(r).state === "ready" && unusable(r));
  const install = blocked.find(({ r }) => unusable(r)!.kind === "install");
  if (install) return no({ kind: "install", reason: unusable(install.r)!.reason, service: install.r.via });
  // Connected, but this route needs another connected provider's CDN to host a public HTTPS URL for video or audio.
  const missing = routes.filter(({ r }) => state(r).state === "missing");
  const stageBlocked = routes
    .filter(({ r }) => state(r).state === "ready" && !unusable(r))
    .map(({ r }) => ({ r, block: stagingBlock(r) }))
    .filter((x): x is { r: ModelRoute; block: { hosts: string[]; kind: "video" | "audio" | "both" } } => !!x.block);
  if (stageBlocked.length) {
    const first = stageBlocked[0]!;
    const b = first.block;
    const where = state(first.r).label;
    const direct = [...new Set(missing.map(({ r }) => r.via).filter((id) => !b.hosts.includes(id)))];
    if (!direct.length && b.hosts.every((h) => services[h]?.state === "failing")) {
      const s = services[b.hosts[0]!] as { label: string; detail: string };
      const what = b.kind === "video" ? "reference video" : b.kind === "audio" ? "audio" : "reference video and audio";
      return no({ kind: "failing", reason: `${where} stages ${what} via ${s.label}, which is failing: ${s.detail}`, service: b.hosts[0]! });
    }
    const need = b.kind === "video" ? "an HTTPS URL for reference video" : b.kind === "audio" ? "an HTTPS URL for audio" : "HTTPS URLs for reference video and audio";
    const it = b.kind === "both" ? "them" : "it";
    const alts = [
      ...(direct.length ? [`${list(direct.map(hostLabel))} to run directly`] : []),
      ...(b.kind === "video" && isCameraBlockout(req.camera) ? ["switch to 16-frame sheet mode"] : []),
    ];
    const tail = alts.length ? (direct.length ? `, or ${alts.join(", or ")}` : ` (or ${alts[0]})`) : "";
    return no({
      kind: "connect",
      reason: `${where} needs ${need}: connect ${list(b.hosts.map(hostLabel))} to stage ${it}${tail}`,
      services: [...b.hosts, ...direct],
    });
  }
  // Said with why, when the routes that refuse real people were ruled out.
  const runs = asked.length > there.length ? "With real people in it, runs only on" : "Runs on";
  if (missing.length) {
    // One that isn't connected may say why this computer couldn't run it either, so the person connects another.
    const hints = [...new Set(missing.flatMap(({ r }) => unusable(r)?.reason ?? []))];
    const labels = [...new Set(missing.map(({ r }) => state(r).label))];
    return no({ kind: "connect", reason: [`${runs} ${list(labels)}`, ...hints].join(". "), services: [...new Set(missing.map(({ r }) => r.via))] });
  }
  return no({ kind: "machine", reason: unusable(blocked[0]!.r)!.reason, service: blocked[0]!.r.via });
}

/** Routes that run on the person's own machines rather than a service: they run alongside every connected service. */
export const OWN_HARDWARE = ["comfy"];

/**
 * The services stills or video can come from: every one some model in the catalog runs on for that kind of thing,
 * apart from the person's own hardware, with the models it offers.
 */
export function providersOf(catalog: CatalogModel[], op: MakeOp): { id: string; models: string[] }[] {
  const out = new Map<string, string[]>();
  for (const m of catalog) {
    if (!m.ops.includes(op)) continue;
    for (const r of m.routes) {
      if (OWN_HARDWARE.includes(r.via)) continue;
      const models = out.get(r.via) ?? out.set(r.via, []).get(r.via)!;
      if (!models.includes(m.label)) models.push(m.label);
    }
  }
  return [...out].map(([id, models]) => ({ id, models }));
}

/**
 * The preferred service for stills or for video: `chosen` when it's a connected provider for `op`, else undefined
 * (every connected service is available either way; a preference only guides Auto and shared models).
 */
export function preferredOf(catalog: CatalogModel[], op: MakeOp, services: Record<string, ServiceState>, chosen: string | undefined): string | undefined {
  if (!chosen) return undefined;
  const ids = providersOf(catalog, op).map((p) => p.id);
  return ids.includes(chosen) && services[chosen] !== undefined && services[chosen]!.state !== "missing" ? chosen : undefined;
}

/**
 * The models that make `req.op`, sorted for a picker: ready to use, needing something the person can set up (a key, a
 * connection, an install), and the ones that can't make this request, or can't run on the machine there is.
 */
export type Choices = { auto?: FitOk; ready: FitOk[]; setup: Fit[]; unfit: Fit[] };

/**
 * Every model that makes this kind of thing, checked against the request. Auto is the first ready one of the tier
 * asked for (a rough or a final), preferring `preferred` (and the person's own hardware) when set, then in `ranking`
 * (model ids, best first), then in catalog order. Explicit-only routes remain selectable without changing Auto.
 * requestForModel can tailor the reference pack to each model's limits.
 */
export function chooseModels(
  catalog: CatalogModel[],
  req: MakeRequest,
  services: Record<string, ServiceState>,
  ranking: string[] = [],
  preferred?: string,
  requestForModel?: (model: CatalogModel) => MakeRequest,
): Choices {
  const order = (f: Fit) => {
    const m = catalog.find((x) => x.id === f.model);
    const offTier = req.quality && m?.tier && m.tier !== req.quality ? 10000 : 0;
    const offPreferred = preferred && f.ok && f.route !== preferred && !OWN_HARDWARE.includes(f.route) ? 1000 : 0;
    const i = ranking.indexOf(f.model);
    const manual = f.ok && f.manualOnly ? 100000 : 0;
    return manual + offTier + offPreferred + (i === -1 ? ranking.length + catalog.indexOf(m!) : i);
  };
  const automatic: FitOk[] = [];
  const fits = catalog
    .filter((m) => m.ops.includes(req.op))
    .map((m) => {
      const request = requestForModel?.(m) ?? req;
      const fit = fitModel(m, request, services, preferred);
      if (fit.ok && fit.manualOnly) {
        // A preferred provider can put a trial route ahead of an established one on the same model.
        // Refit just that model for Auto so the established route keeps its original price and rank.
        const routes = m.routes.filter((r) => !r.manualOnly);
        if (routes.length) {
          const fallback = fitModel({ ...m, routes }, request, services, preferred);
          if (fallback.ok) automatic.push(fallback);
        }
      } else if (fit.ok) automatic.push(fit);
      return fit;
    })
    .sort((a, b) => order(a) - order(b));
  const ready = fits.filter((f): f is FitOk => f.ok);
  return {
    auto: automatic.sort((a, b) => order(a) - order(b))[0],
    ready,
    setup: fits.filter((f) => !f.ok && f.why.kind !== "fit" && f.why.kind !== "machine"),
    unfit: fits.filter((f) => !f.ok && (f.why.kind === "fit" || f.why.kind === "machine")),
  };
}

// ---- Cast and sets in prompts.

/** A cast member a prompt names, its variant (@cat/heist), targeted set angle (@office:reverse or @office/night:reverse), and its own style when it has one. */
export type CastUse = {
  id: string;
  member: CastMember;
  variant?: NonNullable<CastMember["variants"]>[number];
  view?: ResolvedSetView;
  style?: CastMember;
};

const MENTION = /@([a-z0-9][a-z0-9-]*)(?:\/([a-z0-9][a-z0-9-]*))?(?::([a-z0-9][a-z0-9-]*))?/g;

/** Splits a cast key like "office/night:desk-reverse" into its member id, optional variant id, and optional set view id. */
export function parseCastKey(raw: string): { id: string; variant?: string; view?: string } {
  const [base, view] = raw.split(":") as [string, string?];
  const [id, variant] = base.split("/") as [string, string?];
  return { id, ...(variant ? { variant } : {}), ...(view ? { view } : {}) };
}

/** The cast and sets a prompt names (@cat, @cat/heist, @office:reverse, @office/night:reverse), then any others listed, each once. */
export function castOf(prompt: string, cast: CastMember[] | undefined, also: string[] = []): CastUse[] {
  const out: CastUse[] = [];
  const add = (id: string, v?: string, viewId?: string) => {
    const member = cast?.find((m) => m.id === id);
    if (!member) return;
    const variant = v ? member.variants?.find((x) => x.id === v) : undefined;
    const view = viewId && member.kind === "place" ? resolveSetViews(member, variant).find((x) => x.id === viewId) : undefined;
    const style = member.style && member.kind !== "style" ? cast?.find((m) => m.id === member.style && m.kind === "style") : undefined;
    const baseKey = variant ? `${id}/${variant.id}` : id;
    const key = view ? `${baseKey}:${view.id}` : baseKey;
    if (!out.some((u) => u.id === key)) out.push({ id: key, member, ...(variant ? { variant } : {}), ...(view ? { view } : {}), ...(style ? { style } : {}) });
  };
  for (const m of prompt.matchAll(MENTION)) add(m[1]!, m[2], m[3]);
  for (const x of also) {
    const { id, variant, view } = parseCastKey(x);
    add(id, variant, view);
  }
  return out;
}

/**
 * The real people among the cast in a request, by name: characters made from the person's own photos or clips, taken
 * to be people unless what they were made from says otherwise: picked out as a thing, or a whole picture looked
 * through for faces and people with none found (a pet). Made-up characters aren't.
 */
export function realPeople(uses: CastUse[], assets: Project["assets"]): string[] {
  const person = (kind: string | undefined) => kind === "face" || kind === "person";
  const looksLikeOne = (seen: NonNullable<CastMember["seen"]>[number]) => {
    const found = assets.find((a) => a.id === seen.asset)?.subjects;
    if (seen.subject) return person(found?.find((x) => x.id === seen.subject)?.kind) || !found?.some((x) => x.id === seen.subject);
    return !found || found.some((x) => person(x.kind));
  };
  const real = (m: CastMember) => m.kind === "character" && !m.nonHuman && !m.masked && !!m.seen?.some(looksLikeOne);
  return [...new Set(uses.filter((u) => real(u.member)).map((u) => u.member.name))];
}

/** A character's name in the story, in lowercase words: "Hamlet (Sam)" is Hamlet, played by Sam. */
const calledBy = (m: CastMember) => m.name.replace(/\s*\(.*\)\s*$/, "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();

/** The characters a text calls by name, longest names first, so "Young Hamlet" isn't Hamlet as well. */
function calledIn(text: string, characters: CastMember[]): CastMember[] {
  let words = ` ${text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ")} `;
  return [...characters]
    .sort((a, b) => calledBy(b).length - calledBy(a).length)
    .filter((m) => {
      const name = calledBy(m);
      if (!name || !words.includes(` ${name} `)) return false;
      words = words.split(` ${name} `).join(" ");
      return true;
    });
}

/**
 * The characters a clip is about that its pictures aren't known to show, by name. Clips get no cast pictures, only their
 * frames, so a model invents anyone who isn't in one: a stranger, often a small one. Who it's about: the cast it's asked
 * for (`uses`), and characters called by name in `texts` (its prompt, what the shot is for), which someone of the same
 * name in a picture answers ("Young Hamlet" for "Hamlet"). Who a picture shows: the cast it was made with and the cast
 * pictures it was given, not what was in a picture it was edited from, as an edit can take them out. A picture with no
 * such record (a photo, a still from a clip) could show anyone, so then nothing's said.
 */
export function missingFromFrames(project: Pick<Project, "assets" | "cast">, frames: string[], uses: CastUse[], texts: string[]): string[] {
  const characters = (project.cast ?? []).filter((m) => m.kind === "character");
  const whose = (id: string) => characters.find((m) => [m, ...(m.variants ?? [])].some((l) => lookAssets(l).includes(id)) || m.seen?.some((s) => s.asset === id));
  const shows = (id: string) => {
    const own = whose(id);
    if (own) return [own];
    const a = project.assets.find((x) => x.id === id);
    const made = a?.provenance;
    if (a?.kind !== "image" || made?.source !== "generated") return undefined;
    return [...castOf("", project.cast, made.cast).map((u) => u.member), ...(made.refs ?? []).flatMap((r) => whose(r) ?? [])];
  };
  const shown = frames.map(shows);
  if (shown.some((s) => !s)) return [];
  const there = shown.flatMap((s) => s ?? []);
  const asked = uses.map((u) => u.member).filter((m) => m.kind === "character" && !there.includes(m));
  const called = texts.flatMap((t) => calledIn(t, characters)).filter((m) => !there.some((x) => ` ${calledBy(x)} `.includes(` ${calledBy(m)} `)));
  return [...new Set([...asked, ...called])].map((m) => m.name);
}

/** How a model + route prefers decoupled character ingredients to be supplied (default "split-360"). */
export const castPackFor = (model: Pick<CatalogModel, "castPack"> | undefined, route?: Pick<ModelRoute, "castPack">): CastPackStrategy =>
  route?.castPack ?? model?.castPack ?? "split-360";

/** Resolves a shared wardrobe pointer ("doublet", or "doublet/bloodied") in `cast`. */
export function resolveWardrobe(
  ref: string | undefined,
  cast: CastMember[] | undefined,
): { member: CastMember; variant?: NonNullable<CastMember["variants"]>[number]; sheet?: string; about?: string; headwear?: HeadwearMode } | undefined {
  if (!ref || !cast?.length) return undefined;
  const [wid, vid] = ref.split("/") as [string, string?];
  const member = cast.find((m) => m.id === wid && m.kind === "wardrobe");
  if (!member) return undefined;
  const variant = vid ? member.variants?.find((v) => v.id === vid) : undefined;
  const sheet =
    variant?.outfitSheet ?? variant?.sheet ?? variant?.images?.[0] ?? member.outfitSheet ?? member.sheet ?? member.images?.[0];
  const about = [member.about, member.wears, variant?.about].filter(Boolean).join("; ") || undefined;
  const headwear = variant?.headwear ?? member.headwear;
  return { member, ...(variant ? { variant } : {}), ...(sheet ? { sheet } : {}), ...(about ? { about } : {}), ...(headwear ? { headwear } : {}) };
}

/** Canonical resolved visual ingredients for one character (or look), merging shared wardrobe links and variant overrides. */
export type CharacterIngredients = {
  portrait?: string;
  faceSheet?: string;
  outfitSheet?: string;
  legacySheet?: string;
  legacyImages?: string[];
  headwear?: HeadwearMode;
  wardrobeUse?: CastUse;
  outfitAbout?: string;
  variantFace: boolean;
  variantOutfit: boolean;
};

/** True for characters that use a single full-body turnaround sheet (pets/creatures or permanently masked figures) instead of a human face/wardrobe split. */
export const isFullBodyCharacter = (m: Pick<CastMember, "kind" | "nonHuman" | "masked">): boolean => m.kind === "character" && (!!m.nonHuman || !!m.masked);

/**
 * Resolves a character's (or look's) face and outfit ingredients without mixing a variant's overridden face with the
 * plain look's bare face. A variant that only changes clothes inherits the character's settled face; one that links
 * to a shared `wardrobe` entry inherits that wardrobe's outfit turnaround and description.
 */
export function characterIngredients(use: Pick<CastUse, "member" | "variant">, cast?: CastMember[]): CharacterIngredients {
  const m = use.member;
  const v = use.variant;
  if (m.nonHuman || m.masked) {
    const variantOwn = !!(v?.sheet || v?.portrait || v?.images?.length);
    const legacySheet = v ? (v.sheet ?? (!variantOwn ? m.sheet : undefined)) : m.sheet;
    const portrait = v ? (v.portrait ?? (!variantOwn ? m.portrait : undefined)) : m.portrait;
    const legacyImages = v?.images?.length ? v.images : (!variantOwn ? m.images : undefined);
    return {
      ...(portrait ? { portrait } : {}),
      ...(legacySheet ? { legacySheet } : {}),
      ...(legacyImages?.length ? { legacyImages } : {}),
      variantFace: !!v?.portrait,
      variantOutfit: !!v?.sheet,
    };
  }
  const variantFace = !!(v?.faceSheet || v?.portrait);
  const portrait = variantFace ? v?.portrait : m.portrait;
  const faceSheet = variantFace ? v?.faceSheet : m.faceSheet;

  let outfitSheet: string | undefined;
  let outfitAbout: string | undefined;
  let wardrobeUse: CastUse | undefined;
  let wardrobeHeadwear: HeadwearMode | undefined;
  const applyShared = (ref: string | undefined) => {
    const w = resolveWardrobe(ref, cast);
    if (!w) return false;
    outfitSheet = w.sheet;
    outfitAbout = w.about;
    wardrobeHeadwear = w.headwear;
    wardrobeUse = { id: w.variant ? `${w.member.id}/${w.variant.id}` : w.member.id, member: w.member, ...(w.variant ? { variant: w.variant } : {}) };
    return true;
  };
  if (v?.outfit) {
    applyShared(v.outfit);
    if (!outfitSheet && v.outfitSheet) outfitSheet = v.outfitSheet;
  } else if (v?.outfitSheet) {
    outfitSheet = v.outfitSheet;
  } else if (m.outfit) {
    applyShared(m.outfit);
    if (!outfitSheet && m.outfitSheet) outfitSheet = m.outfitSheet;
  } else if (m.outfitSheet) {
    outfitSheet = m.outfitSheet;
  }
  const variantOutfit = !!(v?.outfit || v?.outfitSheet);
  const headwear = v?.headwear ?? m.headwear ?? wardrobeHeadwear;

  const variantHasLegacy = !!(v?.sheet || v?.images?.length);
  const variantHasOwn = variantFace || variantOutfit || variantHasLegacy;
  const legacySheet = v ? (v.sheet ?? (!variantHasOwn ? m.sheet : undefined)) : m.sheet;
  const legacyImages = v?.images?.length ? v.images : (!variantHasOwn ? m.images : undefined);

  return {
    ...(portrait ? { portrait } : {}),
    ...(faceSheet ? { faceSheet } : {}),
    ...(outfitSheet ? { outfitSheet } : {}),
    ...(legacySheet ? { legacySheet } : {}),
    ...(legacyImages?.length ? { legacyImages } : {}),
    ...(headwear ? { headwear } : {}),
    ...(wardrobeUse ? { wardrobeUse } : {}),
    ...(outfitAbout ? { outfitAbout } : {}),
    variantFace,
    variantOutfit,
  };
}

/** One reference picture prepared for a model: a single project asset, a face+outfit composite, or a multi-angle set sheet. */
export type PackedCastRef = {
  use: CastUse;
  asset: string;
  role: CastRefRole;
  composite?: { face: string; outfit: string; mode: "portrait-outfit" | "face360-outfit" };
  setSheet?: { views: { asset: string; label: string }[] };
  viewLabel?: string;
  wardrobeUse?: CastUse;
  headwear?: HeadwearMode;
};

/** A cast member as the model reads it: its name, then what it looks like (including any linked wardrobe or set spatial details), and its own style unless the prompt names that style anyway. */
const described = (u: CastUse, uses: CastUse[], allCast?: CastMember[]) => {
  const own = u.style && !uses.some((x) => x.id === u.style!.id) ? `in the style of ${u.style.name}${u.style.about ? `: ${u.style.about}` : ""}` : "";
  const linked = u.member.kind === "character" ? resolveWardrobe(u.variant?.outfit ?? u.member.outfit, allCast)?.about : undefined;
  // A redressed set variant (e.g. 90s -> modern) replaces the base era's dressing, props, and lighting so base prose never contradicts the new look.
  if (u.member.kind === "place" && u.variant?.setMode === "redress") {
    const viewAngle = u.view?.label ? `angle: ${u.view.label}` : undefined;
    const about = [u.variant.about, viewAngle, own].filter(Boolean).join("; ");
    return about ? `${u.member.name} (${about})` : u.member.name;
  }
  const setDetail = u.member.kind === "place" ? setSpatialSummary(u.member, u.view) : undefined;
  const about = [u.member.about, u.member.wears, linked, u.variant?.faceAbout, u.variant?.about, setDetail, own].filter(Boolean).join("; ");
  return about ? `${u.member.name} (${about})` : u.member.name;
};

const isPackedCastRef = (x: CastUse | PackedCastRef): x is PackedCastRef => "asset" in x && "role" in x && "use" in x;

/** Formats a project's structured `look.cinematography` header prefixed onto photographic prompts. */
export function cinematographyPrefix(c?: Cinematography): string {
  if (!c) return "";
  const parts = [
    c.camera?.trim(),
    c.lens?.trim(),
    c.stock?.trim(),
    c.lighting?.trim(),
    c.grade?.trim(),
    c.colorBands?.trim(),
    c.note?.trim(),
  ].filter(Boolean);
  return parts.length ? `Global look: ${parts.join("; ")}.` : "";
}

/**
 * The prompt as a model reads it: each @mention becomes the name, described the first time, and cast listed but not
 * named in the prompt are added at the end (a style as "In the style of…"). With reference pictures, it says which
 * picture is whom — and when decoupled face/outfit or composite sheets are used, assigns each image an explicit role.
 *
 * When `opts.cinematography` is supplied (on non-sheet photographic shots), it is prefixed at the top where video models
 * like Seedance 2.5 weight tokens most heavily. When `opts.video` is true and decoupled/sheet references are sent, an
 * explicit anti-sheet-leak / whole-person-with-head guard is appended so neutral-gray backdrops, grid lines, and headless
 * mannequin necks never bleed into video takes.
 */
export function castPrompt(
  prompt: string,
  uses: CastUse[],
  pictured: (CastUse | PackedCastRef)[] = [],
  allCast?: CastMember[],
  opts?: {
    refPrefix?: (n: number) => string;
    refOffset?: number;
    leadingRefs?: { role: "board" | "reference"; label?: string }[];
    cinematography?: Cinematography;
    video?: boolean;
    rawPrompt?: boolean;
  },
): string {
  const seen = new Set<string>();
  const sentence = (t: string) => (/[.!?]\s*$/.test(t) ? t.trimEnd() : `${t.trimEnd()}.`);
  let text = opts?.rawPrompt
    ? prompt.trim()
    : prompt.replace(MENTION, (whole, id: string, v?: string, viewId?: string) => {
        const baseKey = v ? `${id}/${v}` : id;
        const viewKey = viewId ? `${baseKey}:${viewId}` : undefined;
        const uView = viewKey ? uses.find((x) => x.id === viewKey) : undefined;
        const u = uView ?? uses.find((x) => x.id === baseKey) ?? uses.find((x) => x.id === id);
        if (!u) return whole;
        const tail = viewId && !uView ? `:${viewId}` : "";
        const first = !seen.has(u.id);
        seen.add(u.id);
        return `${first ? described(u, uses, allCast) : u.member.name}${tail}`;
      });
  if (!opts?.rawPrompt) {
    const rest = uses.filter((u) => !seen.has(u.id));
    const others = rest.filter((u) => u.member.kind !== "style");
    const styles = rest.filter((u) => u.member.kind === "style");
    if (others.length) text = `${sentence(text)} With ${others.map((u) => described(u, uses, allCast)).join(", ")}.`;
    if (styles.length) text = `${sentence(text)} In the style of ${styles.map((u) => described(u, uses, allCast)).join(" and ")}.`;
  }
  const cine = cinematographyPrefix(opts?.cinematography);
  if (cine && !opts?.rawPrompt && !text.startsWith(cine)) {
    text = `${cine} ${text}`;
  }
  const leading = opts?.leadingRefs ?? [];
  const hasInlineRefs = opts?.rawPrompt && /(@image\d+|@Image\d+|\bImage \d+\b)/i.test(text);
  if ((pictured.length || leading.length) && !hasInlineRefs) {
    const packed = pictured.every(isPackedCastRef) ? pictured : undefined;
    const decoupled =
      !!packed &&
      (leading.length > 0 ||
        packed.some(
          (p) =>
            p.role === "face-sheet" ||
            p.role === "outfit" ||
            p.role === "composite" ||
            p.role === "set-view" ||
            p.role === "set-sheet" ||
            p.use.member.masked ||
            (p.role === "portrait" && packed.some((q) => q.use.id === p.use.id && q.role === "outfit")),
        ));
    const hasCharSheetRef =
      !!packed && packed.some((p) => p.role === "face-sheet" || p.role === "outfit" || p.role === "composite" || p.role === "sheet");
    const hasSetSheetRef = !!packed && packed.some((p) => p.role === "set-sheet");
    const sheetGuard =
      opts?.video && hasCharSheetRef
        ? " Only the characters' faces and garments carry over: never reproduce panel layouts, grid dividers, neutral gray studio backdrops, or headless mannequin necks — every person appears whole with their head inside the scene."
        : opts?.video && hasSetSheetRef
          ? " Never reproduce grid dividers, split screens, or multi-panel layouts from the location reference sheet — render one continuous single-camera shot inside the space."
          : "";
    if (decoupled && packed) {
      const refName = opts?.refPrefix ?? ((n: number) => `Image ${n}`);
      const offset = opts?.refOffset ?? 0;
      const leadParts = leading.map((lr, i) => {
        const tag = refName(i + 1 + offset);
        if (lr.role === "board") return `${tag} is the scene and visual reference for the shot (match its setting, lighting, composition and atmosphere, not as a locked first frame)`;
        return `${tag} is a scene reference${lr.label ? ` (${lr.label})` : ""}`;
      });
      const castParts = packed.map((p, i) => {
        const tag = refName(i + 1 + offset + leading.length);
        const name = p.use.member.name || p.use.id;
        if (p.role === "face-sheet") return `${tag} is ${name}'s 360-degree face sheet (keep exact face, hair and facial geometry from every angle)`;
        if (p.role === "portrait") {
          if (p.use.member.masked) {
            return `${tag} is ${name}'s full-figure masked hero study (match this exact mask, hood, costume, colors and silhouette for any ${name} appearing in the scene — no unmasked face)`;
          }
          if (p.use.member.nonHuman) {
            return `${tag} is ${name}'s full-figure hero study (keep exact proportions, markings, colors and details)`;
          }
          return `${tag} is ${name}'s portrait (keep exact face, hair and features)`;
        }
        if (p.role === "outfit") {
          const ghost = p.headwear === "ghost" ? ", including its headwear" : "";
          return p.use.member.kind === "wardrobe"
            ? `${tag} is the ${name} outfit turnaround (exact garments, colors and fit${ghost}, no face)`
            : `${tag} is ${name}'s outfit turnaround (dress them in these exact garments, colors and fit${ghost}, taking no face from it)`;
        }
        if (p.role === "composite") return `${tag} is ${name}'s character sheet (left: face; right: front and back outfit)`;
        if (p.role === "sheet") {
          if (p.use.member.masked) {
            return `${tag} is ${name}'s full-body masked design sheet (match this exact mask, hood, costume, colors and silhouette for any ${name} appearing in the scene — no unmasked face)`;
          }
          return `${tag} is ${name}'s character sheet`;
        }
        if (p.role === "style") return `${tag} is the visual style (${name}) to draw it in, not who or what is in it`;
        if (p.role === "set-view") {
          const angle = p.viewLabel ?? p.use.view?.label;
          return `${tag} is the setting (${name}${angle ? ` — ${angle}` : ""}; match its exact architecture, walls, furniture, lighting direction and perspective)`;
        }
        if (p.role === "set-sheet") {
          const views = p.setSheet?.views ?? [];
          const slots = views.length <= 2 ? ["left", "right"] : ["top-left", "top-right", "bottom-left", "bottom-right"];
          const panelDesc = views.map((v, idx) => `${slots[idx] ?? `panel ${idx + 1}`}: ${v.label}`).join(", ");
          return `${tag} is a multi-angle location sheet of ${name} (${panelDesc}) — keep its exact architecture, surfaces, furniture and lighting; render one single camera view, never a grid or panels`;
        }
        if (p.role === "place") return `${tag} is the setting (${name})`;
        return `${tag} shows ${name}`;
      });
      const parts = [...leadParts, ...castParts];
      text = `${sentence(text)} Reference pictures, in order: ${parts.join("; ")}. Keep each character's face and outfit faithful to their assigned reference pictures; draw them in the style asked for.${sheetGuard}`;
    } else if (pictured.length) {
      // Several pictures of one are named once: "2 pictures of the cat, noir".
      const runs: { u: CastUse; n: number }[] = [];
      for (const item of pictured) {
        const u = isPackedCastRef(item) ? item.use : item;
        const last = runs.at(-1);
        if (last?.u.id === u.id) last.n++;
        else runs.push({ u, n: 1 });
      }
      const whose = runs.map(({ u, n }) => (n === 1 ? u.member.name : `${n} pictures of ${u.member.name}`)).join(", ");
      text = `${sentence(text)} Reference pictures, in order: ${whose}. Keep each one's features, markings and colors as they are there; draw them in the style asked for.${sheetGuard}`;
    }
  }
  return text;
}

/** Who gets a picture first when there are more than a model takes: characters, then shared wardrobes, props, places and style. */
const PICTURE_ORDER: CastMember["kind"][] = ["character", "wardrobe", "prop", "place", "style"];

/** The most of one cast member's pictures a model is given: its main one, and the next two when there's room. */
export const PICTURES_EACH = 3;

/** One look of a cast member, as stored: the plain one is the member itself, the others its variants. */
export type CastLook = Pick<
  CastMember,
  | "images"
  | "kept"
  | "faces"
  | "wardrobe"
  | "portrait"
  | "portraits"
  | "faceSheet"
  | "faceSheets"
  | "outfit"
  | "outfitSheet"
  | "outfitSheets"
  | "headwear"
  | "headlessCut"
  | "voiceSheet"
  | "voiceSheets"
  | "cutaway"
  | "cutaways"
  | "views"
  | "tour"
  | "tours"
  | "sheet"
  | "sheets"
>;

/** Every asset a look holds, whatever it's for. */
export const lookAssets = (l: CastLook): string[] => [
  ...(l.images ?? []),
  ...(l.kept ?? []),
  ...(l.faces ?? []),
  ...(l.wardrobe ?? []),
  ...(l.portrait ? [l.portrait] : []),
  ...(l.portraits ?? []),
  ...(l.faceSheet ? [l.faceSheet] : []),
  ...(l.faceSheets ?? []),
  ...(l.outfitSheet ? [l.outfitSheet] : []),
  ...(l.outfitSheets ?? []),
  ...(l.voiceSheet ? [l.voiceSheet] : []),
  ...(l.voiceSheets ?? []),
  ...(l.cutaway ? [l.cutaway] : []),
  ...(l.cutaways ?? []),
  ...(l.views ?? []).flatMap((v) => [...(v.asset ? [v.asset] : []), ...(v.takes ?? []), ...(v.guide ? [v.guide] : [])]),
  ...(l.tour ? [l.tour] : []),
  ...(l.tours ?? []),
  ...(l.sheet ? [l.sheet] : []),
  ...(l.sheets ?? []),
];

/**
 * Every unique asset id referenced by a cast member across its plain look, variants, voice sample, prop scale videos,
 * and (optionally) where it was seen. When `includeSeen` is `"images"` and `assets` are provided, only image `seen`
 * entries are included so raw multi-gigabyte footage videos aren't dragged into a shared library copy.
 */
export function castMemberAssets(
  m: CastMember,
  opts?: { includeSeen?: "all" | "images" | "none"; assets?: Pick<Asset, "id" | "kind">[] },
): string[] {
  const includeSeen = opts?.includeSeen ?? "images";
  const byId = opts?.assets ? new Map(opts.assets.map((a) => [a.id, a])) : undefined;
  const seen =
    includeSeen === "none"
      ? []
      : (m.seen ?? [])
          .map((s) => s.asset)
          .filter((id) => includeSeen === "all" || !byId || byId.get(id)?.kind === "image");
  return [
    ...new Set([
      ...lookAssets(m),
      ...(m.variants ?? []).flatMap(lookAssets),
      ...seen,
      ...(m.voiceSample ? [m.voiceSample] : []),
      ...(m.scaleVideo ? [m.scaleVideo] : []),
      ...(m.scaleVideos ?? []),
    ]),
  ];
}

/**
 * Transitive cast dependencies of `id` in topological order (dependencies first, then `id` itself): linked shared
 * wardrobes (`outfit` on the plain look or any variant) and styles (`style`). Cycle-safe.
 */
export function castDependencies<T extends CastMember>(id: string, cast: T[] | undefined): T[] {
  if (!cast?.length) return [];
  const byId = new Map(cast.map((m) => [m.id, m]));
  const visiting = new Set<string>();
  const visited = new Set<string>();
  const out: T[] = [];
  const visit = (cid: string) => {
    if (visited.has(cid) || visiting.has(cid)) return;
    const m = byId.get(cid);
    if (!m) return;
    visiting.add(cid);
    const deps: string[] = [];
    if (m.style && m.style !== m.id) deps.push(m.style);
    if (m.outfit) deps.push(m.outfit.split("/")[0]!);
    for (const v of m.variants ?? []) {
      if (v.outfit) deps.push(v.outfit.split("/")[0]!);
    }
    for (const d of deps) visit(d);
    visiting.delete(cid);
    visited.add(cid);
    out.push(m);
  };
  visit(id);
  return out;
}

const SINGLE_LOOK_ASSET_KEYS = ["portrait", "faceSheet", "outfitSheet", "voiceSheet", "cutaway", "tour", "sheet"] as const;
const ARRAY_LOOK_ASSET_KEYS = ["images", "kept", "faces", "wardrobe", "portraits", "faceSheets", "outfitSheets", "voiceSheets", "cutaways", "tours", "sheets"] as const;

/** Remaps every asset id on a cast member (plain look, variants, seen, voiceSample, scaleVideo/s). */
export function remapCastAssets<T extends CastMember>(
  member: T,
  map: ReadonlyMap<string, string>,
  opts?: { dropUnmapped?: boolean; dropHeard?: boolean },
): T {
  const copy = structuredClone(member);
  const drop = !!opts?.dropUnmapped;
  const one = (id: string | undefined): string | undefined => {
    if (!id) return undefined;
    if (map.has(id)) return map.get(id);
    return drop ? undefined : id;
  };
  const many = (ids: string[] | undefined): string[] | undefined => {
    if (!ids) return undefined;
    const next = [...new Set(ids.map((id) => (map.has(id) ? map.get(id)! : drop ? undefined : id)).filter((x): x is string => !!x))];
    return next.length ? next : undefined;
  };
  const remapLook = (l: CastLook) => {
    for (const k of SINGLE_LOOK_ASSET_KEYS) {
      const v = one(l[k]);
      if (v) l[k] = v;
      else delete l[k];
    }
    for (const k of ARRAY_LOOK_ASSET_KEYS) {
      const v = many(l[k]);
      if (v) l[k] = v;
      else delete l[k];
    }
    if (l.views?.length) {
      l.views = l.views.map((view) => {
        const next = { ...view };
        const a = one(view.asset);
        if (a) next.asset = a;
        else delete next.asset;
        const g = one(view.guide);
        if (g) next.guide = g;
        else delete next.guide;
        const ts = many(view.takes);
        if (ts) next.takes = ts;
        else delete next.takes;
        return next;
      });
    }
  };
  remapLook(copy);
  for (const v of copy.variants ?? []) remapLook(v);
  const vs = one(copy.voiceSample);
  if (vs) copy.voiceSample = vs;
  else delete copy.voiceSample;
  const sv = one(copy.scaleVideo);
  if (sv) copy.scaleVideo = sv;
  else delete copy.scaleVideo;
  const svs = many(copy.scaleVideos);
  if (svs) copy.scaleVideos = svs;
  else delete copy.scaleVideos;
  if (copy.seen) {
    const nextSeen = copy.seen
      .map((s) => {
        const asset = one(s.asset);
        return asset ? { ...s, asset } : undefined;
      })
      .filter((x): x is NonNullable<typeof x> => !!x);
    if (nextSeen.length) copy.seen = nextSeen;
    else delete copy.seen;
  }
  if (opts?.dropHeard) delete copy.heard;
  else if (copy.heard) {
    const nextHeard = copy.heard
      .map((h) => {
        const asset = one(h.asset);
        return asset ? { ...h, asset } : undefined;
      })
      .filter((x): x is NonNullable<typeof x> => !!x);
    if (nextHeard.length) copy.heard = nextHeard;
    else delete copy.heard;
  }
  return copy;
}

/** Remaps cross-cast references (`style`, `outfit`, and `variants[].outfit`) using a cast id mapping. */
export function remapCastRefs<T extends CastMember>(member: T, castIdMap: ReadonlyMap<string, string>): T {
  const copy = structuredClone(member);
  const remapRef = (ref: string | undefined): string | undefined => {
    if (!ref) return undefined;
    const [base, variant] = ref.split("/") as [string, string?];
    const mapped = castIdMap.get(base);
    if (!mapped) return ref;
    return variant ? `${mapped}/${variant}` : mapped;
  };
  if (copy.style && castIdMap.has(copy.style)) copy.style = castIdMap.get(copy.style);
  if (copy.outfit) copy.outfit = remapRef(copy.outfit);
  for (const v of copy.variants ?? []) {
    if (v.outfit) v.outfit = remapRef(v.outfit);
  }
  return copy;
}

/** Representative image asset id for a cast member (portrait → faceSheet → outfitSheet → set anchor view → sheet → images → seen photo). */
export const castPictureAsset = (m: CastMember, assets?: Pick<Asset, "id" | "kind">[]): string | undefined =>
  m.portrait ??
  m.variants?.find((v) => v.portrait)?.portrait ??
  m.faceSheet ??
  m.outfitSheet ??
  m.variants?.find((v) => v.outfitSheet)?.outfitSheet ??
  (m.kind === "place" ? setAnchorAsset(m) ?? m.cutaway ?? m.variants?.find((v) => setAnchorAsset(m, v))?.views?.find((x) => x.asset)?.asset : undefined) ??
  m.sheet ??
  m.images?.[0] ??
  m.variants?.find((v) => v.images?.length)?.images?.[0] ??
  m.wardrobe?.[0] ??
  m.seen?.find((s) => !assets || assets.find((a) => a.id === s.asset)?.kind === "image")?.asset;

/**
 * What a look gives models: its decoupled face + outfit sheets when set, else its named set views when set, else its
 * chosen combined sheet, else its chosen portrait, else the pictures it had before there were steps.
 */
export const lookGiven = (l: CastLook): string[] => {
  if (l.faceSheet || l.outfitSheet) {
    const face = l.faceSheet ?? l.portrait;
    return [...(face ? [face] : []), ...(l.outfitSheet ? [l.outfitSheet] : [])];
  }
  const viewAssets = (l.views ?? [])
    .slice()
    .sort((a, b) => Number(!!b.anchor) - Number(!!a.anchor))
    .map((v) => v.asset)
    .filter((a): a is string => !!a);
  if (viewAssets.length) return viewAssets;
  return l.sheet ? [l.sheet] : l.portrait ? [l.portrait] : (l.images ?? []);
};

/**
 * The pictures of a cast member a model may be given, in order, up to PICTURES_EACH: a variant's own, or the plain
 * one's when it has none yet. Never mixes a variant's overridden face with the plain one's; a variant that only swaps
 * clothes inherits the character's settled face. For a set mentioning a specific view (`@office:reverse`), returns only
 * that angle's chosen plate.
 */
export function picturesGiven(use: Pick<CastUse, "member" | "variant" | "view">, cast?: CastMember[]): string[] {
  if (use.member.kind === "character") {
    const ing = characterIngredients(use, cast);
    if (ing.faceSheet || ing.outfitSheet) {
      const face = ing.faceSheet ?? ing.portrait;
      return [...(face ? [face] : []), ...(ing.outfitSheet ? [ing.outfitSheet] : [])].slice(0, PICTURES_EACH);
    }
    if (ing.legacySheet) return [ing.legacySheet];
    if (ing.portrait) return [ing.portrait];
    return (ing.legacyImages ?? []).slice(0, PICTURES_EACH);
  }
  if (use.member.kind === "wardrobe") {
    const v = use.variant;
    const own = v ? (v.outfitSheet ? [v.outfitSheet] : v.sheet ? [v.sheet] : (v.images ?? [])) : [];
    const base = use.member.outfitSheet ? [use.member.outfitSheet] : use.member.sheet ? [use.member.sheet] : (use.member.images ?? []);
    return (own.length ? own : base).slice(0, PICTURES_EACH);
  }
  if (use.member.kind === "place") {
    if (use.view) return use.view.asset ? [use.view.asset] : [];
    const resolved = resolveSetViews(use.member, use.variant)
      .slice()
      .sort((a, b) => Number(!!b.anchor) - Number(!!a.anchor))
      .map((v) => v.asset)
      .filter((a): a is string => !!a);
    if (resolved.length) return resolved.slice(0, PICTURES_EACH);
  }
  const own = use.variant ? lookGiven(use.variant) : [];
  return (own.length ? own : lookGiven(use.member)).slice(0, PICTURES_EACH);
}

/**
 * Procedurally packages cast references for a target model and reference budget:
 * - `"split-360"`: sends `[faceSheet (360°), outfitSheet]` per character when slots allow.
 * - `"split-single"`: sends `[portrait (single headshot), outfitSheet]` to avoid grid echo on sensitive models (Muse, FLUX Klein).
 * - `"combined"` (or automatically whenever decoupled characters exceed `max`): packs each decoupled character into one
 *   procedural composite (`sharp` stitches face + outfit onto neutral gray) so every character keeps both face and clothes.
 */
export function packCastPictures(
  uses: CastUse[],
  opts: { max?: number; strategy?: CastPackStrategy; cast?: CastMember[]; faceOnly?: boolean } = {},
): PackedCastRef[] {
  const max = opts.max ?? Infinity;
  if (max <= 0) return [];
  const strategy: CastPackStrategy = opts.strategy ?? "split-360";
  const allCast = opts.cast ?? uses.map((u) => u.member);
  const sorted = [...uses].sort((a, b) => PICTURE_ORDER.indexOf(a.member.kind) - PICTURE_ORDER.indexOf(b.member.kind));

  // Track outfit assets already emitted via a character's linked wardrobe so mentioning both @char and @wardrobe doesn't duplicate it.
  const usedOutfitAssets = new Set<string>();
  type Entry = { use: CastUse; items: PackedCastRef[]; splitCapable?: boolean; compositeItem?: PackedCastRef };
  const entries: Entry[] = [];

  for (const use of sorted) {
    if (use.member.kind === "character") {
      const ing = characterIngredients(use, allCast);
      const faceAsset = strategy === "split-single" ? (ing.portrait ?? ing.faceSheet) : (ing.faceSheet ?? ing.portrait);
      const faceRole: CastRefRole = faceAsset === ing.faceSheet ? "face-sheet" : "portrait";
      if (faceAsset && ing.outfitSheet && !opts.faceOnly) {
        usedOutfitAssets.add(ing.outfitSheet);
        const compFace = ing.portrait ?? ing.faceSheet!;
        const compMode: "portrait-outfit" | "face360-outfit" = compFace === ing.faceSheet ? "face360-outfit" : "portrait-outfit";
        const compositeItem: PackedCastRef = {
          use,
          asset: compFace,
          role: "composite",
          composite: { face: compFace, outfit: ing.outfitSheet, mode: compMode },
          ...(ing.wardrobeUse ? { wardrobeUse: ing.wardrobeUse } : {}),
          ...(ing.headwear ? { headwear: ing.headwear } : {}),
        };
        if (strategy === "combined") {
          entries.push({ use, items: [compositeItem] });
        } else {
          entries.push({
            use,
            splitCapable: true,
            compositeItem,
            items: [
              { use, asset: faceAsset, role: faceRole, ...(ing.headwear ? { headwear: ing.headwear } : {}) },
              {
                use,
                asset: ing.outfitSheet,
                role: "outfit",
                ...(ing.wardrobeUse ? { wardrobeUse: ing.wardrobeUse } : {}),
                ...(ing.headwear ? { headwear: ing.headwear } : {}),
              },
            ],
          });
        }
      } else if (faceAsset && (ing.faceSheet || opts.faceOnly)) {
        entries.push({ use, items: [{ use, asset: faceAsset, role: faceRole, ...(ing.headwear ? { headwear: ing.headwear } : {}) }] });
      } else if (ing.outfitSheet && !opts.faceOnly) {
        usedOutfitAssets.add(ing.outfitSheet);
        entries.push({
          use,
          items: [
            {
              use,
              asset: ing.outfitSheet,
              role: "outfit",
              ...(ing.wardrobeUse ? { wardrobeUse: ing.wardrobeUse } : {}),
              ...(ing.headwear ? { headwear: ing.headwear } : {}),
            },
          ],
        });
      } else if ((use.member.nonHuman || use.member.masked) && strategy === "split-single" && ing.portrait) {
        entries.push({ use, items: [{ use, asset: ing.portrait, role: "portrait" }] });
      } else if (ing.legacySheet) {
        entries.push({ use, items: [{ use, asset: ing.legacySheet, role: "sheet" }] });
      } else if (ing.portrait) {
        entries.push({ use, items: [{ use, asset: ing.portrait, role: "portrait" }] });
      } else if (ing.legacyImages?.length) {
        entries.push({ use, items: ing.legacyImages.slice(0, PICTURES_EACH).map((asset) => ({ use, asset, role: "picture" as const })) });
      }
      continue;
    }
    if (use.member.kind === "wardrobe") {
      const assets = picturesGiven(use, allCast).filter((a) => !usedOutfitAssets.has(a));
      const hw = use.variant?.headwear ?? use.member.headwear;
      if (assets.length) entries.push({ use, items: assets.map((asset) => ({ use, asset, role: "outfit" as const, ...(hw ? { headwear: hw } : {}) })) });
      continue;
    }
    if (use.member.kind === "place") {
      if (use.view) {
        if (use.view.asset) {
          entries.push({ use, items: [{ use, asset: use.view.asset, role: "set-view", viewLabel: use.view.label }] });
        }
        continue;
      }
      const views = resolveSetViews(use.member, use.variant)
        .filter((v): v is ResolvedSetView & { asset: string } => !!v.asset)
        .sort((a, b) => Number(!!b.anchor) - Number(!!a.anchor));
      if (views.length >= 2 && strategy !== "split-single") {
        const picked = views.slice(0, 4).map((v) => ({ asset: v.asset, label: v.label }));
        entries.push({
          use,
          items: [{ use, asset: picked[0]!.asset, role: "set-sheet", setSheet: { views: picked } }],
        });
        continue;
      }
      if (views.length >= 1) {
        entries.push({ use, items: [{ use, asset: views[0]!.asset, role: "place", viewLabel: views[0]!.label }] });
        continue;
      }
    }
    const assets = picturesGiven(use, allCast);
    const role: CastRefRole = use.member.kind === "style" ? "style" : use.member.kind === "place" ? "place" : "prop";
    if (assets.length) entries.push({ use, items: assets.map((asset) => ({ use, asset, role })) });
  }

  // Dynamic budget compression: if split characters alone exceed `max`, collapse them to 1 procedural composite each
  // so every character keeps both face and outfit rather than dropping outfits or characters.
  const charEntries = entries.filter((e) => e.use.member.kind === "character");
  const wantCharSlots = charEntries.reduce((sum, e) => sum + (e.splitCapable ? 2 : Math.min(1, e.items.length)), 0);
  if (wantCharSlots > max) {
    for (const e of charEntries) {
      if (e.splitCapable && e.compositeItem) {
        e.items = [e.compositeItem];
        e.splitCapable = false;
      }
    }
  }

  // Allocate slots in kind priority order: for split characters, allocate their pair atomically while room remains;
  // for multi-picture entries (legacy images, places, props), round-robin one per round up to PICTURES_EACH.
  const given = entries.map(() => 0);
  let left = max;
  for (const kind of PICTURE_ORDER) {
    if (kind === "character") {
      // First pass: give each character its core representation (2 for split face+outfit if it fits, else 1).
      entries.forEach((x, i) => {
        if (x.use.member.kind !== "character" || left <= 0 || !x.items.length) return;
        const take = x.splitCapable ? (left >= 2 ? 2 : 1) : 1;
        given[i] = Math.min(take, x.items.length);
        left -= given[i]!;
      });
      // Subsequent rounds for legacy multi-photo characters (round 1..PICTURES_EACH-1).
      for (let round = 1; round < PICTURES_EACH; round++) {
        entries.forEach((x, i) => {
          if (left > 0 && x.use.member.kind === "character" && !x.splitCapable && x.items.length > given[i]!) {
            given[i]!++;
            left--;
          }
        });
      }
      continue;
    }
    for (let round = 0; round < PICTURES_EACH; round++) {
      entries.forEach((x, i) => {
        if (left > 0 && x.use.member.kind === kind && x.items.length > round) {
          given[i]!++;
          left--;
        }
      });
    }
  }
  return entries.flatMap((x, i) => x.items.slice(0, given[i]));
}

/**
 * The pictures to give a model, as many as `max`, kept together by whom they show. The characters come first, then
 * wardrobes, props, places and the style. Returns `PackedCastRef[]` (a superset of `{ use, asset }[]`).
 */
export function castPictures(
  uses: CastUse[],
  maxOrOpts: number | { max?: number; strategy?: CastPackStrategy; cast?: CastMember[]; faceOnly?: boolean } = Infinity,
  opts?: { strategy?: CastPackStrategy; cast?: CastMember[]; faceOnly?: boolean },
): PackedCastRef[] {
  if (typeof maxOrOpts === "number") return packCastPictures(uses, { max: maxOrOpts, ...opts });
  return packCastPictures(uses, { ...maxOrOpts, ...opts });
}

/** An id prompts can name after an @. */
export const CAST_ID = /^[a-z0-9][a-z0-9-]*$/;

/**
 * Gives a cast member, or one of its variants ("cat/heist"), a new id everywhere it's used: the prompts and cast lists
 * of made shots in every cut, the lines it speaks, what takes were made with and their labels, and the styles that name it. Changes `file`
 * in place; false (and nothing changed) when there's nothing by that id, or the new one is taken or can't follow an @.
 */
export function renameCast(file: ProjectFile, from: string, to: string): boolean {
  const [id, variant] = from.split("/") as [string, string?];
  const member = file.cast?.find((m) => m.id === id);
  if (!member || !CAST_ID.test(to)) return false;
  if (variant) {
    const v = member.variants?.find((x) => x.id === variant);
    if (!v || (to !== variant && member.variants!.some((x) => x.id === to))) return false;
    v.id = to;
  } else {
    if (to !== id && file.cast!.some((m) => m.id === to)) return false;
    member.id = to;
    for (const m of file.cast!) if (m.style === id) m.style = to;
    if (file.look?.style === id) file.look.style = to;
  }
  const { key: map, text: inPrompt } = castRenaming(from, to);
  for (const m of file.cast!) {
    if (m.outfit) m.outfit = map(m.outfit);
    for (const v of m.variants ?? []) if (v.outfit) v.outfit = map(v.outfit);
  }
  for (const cut of file.cuts) {
    for (const shot of cut.shots) {
      const c = shot.content;
      if (c?.kind !== "generated") continue;
      c.prompt = inPrompt(c.prompt);
      if (c.clipPrompt) c.clipPrompt = inPrompt(c.clipPrompt);
      if (c.cast) c.cast = c.cast.map(map);
      if (!variant && c.audioRefs) c.audioRefs = c.audioRefs.map((ar) => (ar.kind === "voice" && ar.cast === id ? { ...ar, cast: to } : ar));
    }
    if (!variant) for (const l of cut.voice?.lines ?? []) if (l.speaker === id) l.speaker = to;
  }
  for (const a of file.assets) {
    if (a.label) a.label = inPrompt(a.label);
    const p = a.provenance;
    if (p?.cast) p.cast = p.cast.map(map);
    if (p?.prompt) p.prompt = inPrompt(p.prompt);
    if (typeof p?.params?.prompt === "string") p.params.prompt = inPrompt(p.params.prompt);
    if (!variant && Array.isArray(p?.params?.audioRefs)) {
      p.params.audioRefs = (p.params.audioRefs as AudioRef[]).map((ar) => (ar && ar.kind === "voice" && ar.cast === id ? { ...ar, cast: to } : ar));
    }
  }
  return true;
}

/**
 * Puts the proposals the person kept into the cast: each as a new member seen in its pictures, or, when its id is
 * already in the cast, its pictures added to that one. Pictures that aren't in the project are left out, and a new
 * member's id is made usable after an @ and unique. Changes `file` in place; says which ids were added and joined.
 */
export function keepCast(file: ProjectFile, proposals: CastProposal[], keep: string[]): { added: string[]; joined: string[] } {
  const out = { added: [] as string[], joined: [] as string[] };
  const have = new Set(file.assets.map((a) => a.id));
  for (const p of proposals.filter((x) => keep.includes(x.id))) {
    const seen = [...new Set(p.assets)].filter((a) => have.has(a)).map((asset) => ({ asset }));
    const cast = (file.cast ??= []);
    const same = cast.find((m) => m.id === p.id && m.kind !== "style");
    if (same) {
      same.seen = [...(same.seen ?? []), ...seen.filter((s) => !same.seen?.some((x) => x.asset === s.asset && !x.subject))];
      if (!same.about && p.about) same.about = p.about;
      if (!same.name.trim()) same.name = p.name;
      out.joined.push(same.id);
      continue;
    }
    const base = CAST_ID.test(p.id) ? p.id : slugify(p.name);
    let id = base;
    for (let n = 2; cast.some((m) => m.id === id); n++) id = `${base}-${n}`;
    cast.push({ id, kind: p.kind, name: p.name, ...(p.about ? { about: p.about } : {}), ...(seen.length ? { seen } : {}) });
    out.added.push(id);
  }
  return out;
}

/**
 * How the keys ("cat", "cat/heist", "office:reverse", "office/night:reverse") and @mentions that name a cast member or
 * a variant change when `from` becomes `to`: for the project (renameCast) and for whatever else holds them, like the
 * jobs still being made.
 */
export function castRenaming(from: string, to: string): { key: (key: string) => string; text: (text: string) => string } {
  const [id, variant] = from.split("/") as [string, string?];
  const key = variant
    ? (k: string) => {
        const [base, view] = k.split(":") as [string, string?];
        return base === from ? `${id}/${to}${view ? `:${view}` : ""}` : k;
      }
    : (k: string) => {
        const [base, view] = k.split(":") as [string, string?];
        const [a, b] = base.split("/");
        if (a !== id) return k;
        const nextBase = b ? `${to}/${b}` : to;
        return view ? `${nextBase}:${view}` : nextBase;
      };
  const text = (t: string) =>
    t.replace(MENTION, (whole, a: string, b?: string, view?: string) => {
      const k = `${b ? `${a}/${b}` : a}${view ? `:${view}` : ""}`;
      const next = key(k);
      return next === k ? whole : `@${next}`;
    });
  return { key, text };
}

/** How the keys and @mentions that name a look ("cat/heist", "office/night:reverse") change when it's merged into the plain one. */
export function lookMerging(look: string): { key: (key: string) => string; text: (text: string) => string } {
  const [id] = look.split("/") as [string, string?];
  const key = (k: string) => {
    const [base, view] = k.split(":") as [string, string?];
    return base === look ? `${id}${view ? `:${view}` : ""}` : k;
  };
  const text = (t: string) =>
    t.replace(MENTION, (whole, a: string, b?: string, view?: string) =>
      b && `${a}/${b}` === look ? `@${id}${view ? `:${view}` : ""}` : whole,
    );
  return { key, text };
}

/**
 * Makes a look ("galileo/old") the cast member's plain one, for a character who's only ever seen that way: the shots,
 * placeholders, takes and labels that name @galileo/old name @galileo, the description becomes what models read for
 * the look (the plain one's, then what's different, to edit), and the look's pictures become the plain one's, with the
 * plain one's own kept beside them. Changes `file` in place; false (and nothing changed) when there's no such look.
 */
export function mergeLook(file: ProjectFile, look: string): boolean {
  const [id, vid] = look.split("/") as [string, string?];
  const member = file.cast?.find((m) => m.id === id);
  const v = vid ? member?.variants?.find((x) => x.id === vid) : undefined;
  if (!member || !v) return false;
  // What's different joins what a character wears, or what anything else is.
  const text0 = (a?: string) => [a, v.about].filter(Boolean).join("; ");
  if (member.kind === "character" && (member.wears || !member.about)) member.wears = text0(member.wears);
  else if (text0(member.about)) member.about = text0(member.about);
  // The look's steps take over where it has them; the plain one's chosen portrait and sheets join the others.
  for (const [one, many] of [
    ["portrait", "portraits"],
    ["faceSheet", "faceSheets"],
    ["outfitSheet", "outfitSheets"],
    ["voiceSheet", "voiceSheets"],
    ["cutaway", "cutaways"],
    ["tour", "tours"],
    ["sheet", "sheets"],
  ] as const) {
    const chosen = v[one] ?? member[one];
    const rest = [...new Set([...(v[many] ?? []), ...(member[one] ? [member[one]!] : []), ...(member[many] ?? [])])].filter((a) => a !== chosen);
    if (chosen) member[one] = chosen;
    if (rest.length) member[many] = rest;
    else delete member[many];
  }
  if (v.views?.length) {
    const merged = (member.views ?? []).map((mv) => ({ ...mv }));
    for (const vv of v.views) {
      const hit = merged.find((mv) => mv.id === vv.id);
      if (hit) {
        const chosen = vv.asset ?? hit.asset;
        const rest = [...new Set([...(vv.takes ?? []), ...(hit.asset ? [hit.asset] : []), ...(hit.takes ?? [])])].filter((a) => a !== chosen);
        if (chosen) hit.asset = chosen;
        if (rest.length) hit.takes = rest;
        else delete hit.takes;
        if (vv.guide) hit.guide = vv.guide;
      } else {
        merged.push({ ...vv });
      }
    }
    member.views = merged;
  }
  if (v.faces) member.faces = v.faces;
  if (v.wardrobe?.length) member.wardrobe = v.wardrobe;
  if (v.outfit) member.outfit = v.outfit;
  if (v.headwear) member.headwear = v.headwear;
  // What models were given for the look: its own pictures, or the plain one's when it had none.
  const given = v.images?.length ? v.images : (member.images ?? []);
  const kept = [...new Set([...(v.kept ?? []), ...(v.images?.length ? (member.images ?? []) : []), ...(member.kept ?? [])])].filter((a) => !given.includes(a));
  if (given.length) member.images = given;
  else delete member.images;
  if (kept.length) member.kept = kept;
  else delete member.kept;
  member.variants = member.variants!.filter((x) => x !== v);
  if (!member.variants.length) delete member.variants;
  const { key, text } = lookMerging(look);
  for (const m of file.cast ?? []) {
    if (m.outfit) m.outfit = key(m.outfit);
    for (const vr of m.variants ?? []) if (vr.outfit) vr.outfit = key(vr.outfit);
  }
  const keys = (ks: string[]) => [...new Set(ks.map(key))];
  for (const cut of file.cuts)
    for (const shot of cut.shots) {
      const c = shot.content;
      if (c?.kind === "placeholder") c.description = text(c.description);
      if (c?.kind !== "generated") continue;
      c.prompt = text(c.prompt);
      if (c.clipPrompt) c.clipPrompt = text(c.clipPrompt);
      if (c.cast) c.cast = keys(c.cast);
    }
  for (const a of file.assets) {
    if (a.label) a.label = text(a.label);
    const p = a.provenance;
    if (p?.cast) p.cast = keys(p.cast);
    if (p?.prompt) p.prompt = text(p.prompt);
    if (typeof p?.params?.prompt === "string") p.params.prompt = text(p.params.prompt);
  }
  return true;
}

/** The most reference pictures any model in a catalog takes for stills. */
export const maxStillRefs = (catalog: CatalogModel[]) => Math.max(0, ...catalog.filter((m) => m.ops.includes("image")).map((m) => m.takes.refs ?? 0));

/**
 * The reference pictures every model for stills takes, which a request is built with before a model is picked (so each
 * one can be offered); the one picked is then given as many as it takes.
 */
export const fewestStillRefs = (catalog: CatalogModel[]) =>
  Math.min(...catalog.filter((m) => m.ops.includes("image") && (m.takes.refs ?? 0) > 0).map((m) => m.takes.refs!), Infinity) || 0;

/** What a shot asks of a take: how long it plays (in the cut's first format), that format's shape, and a first prompt. */
export function shotNeeds(project: Project, shotId: string, op?: MakeOp): { seconds?: number; aspect: string; prompt?: string } {
  const format = project.formats[0]!;
  const aspect = aspectOf(format.width, format.height);
  const shot = project.shots.find((s) => s.id === shotId);
  if (!shot) return { aspect };
  const r = resolveTimeline(project, format.id).shots.find((s) => s.id === shotId);
  const length = r ? r.end - r.start : NaN;
  const c = shot.content;
  const prompt = c.kind === "placeholder" ? c.description : c.kind === "generated" ? ((op === "video" ? c.clipPrompt : undefined) ?? c.prompt) : shot.intent;
  return { seconds: Number.isFinite(length) && length > 0 ? Math.round(length * 1000) / 1000 : undefined, aspect, prompt };
}

type Generated = Extract<ShotContent, { kind: "generated" }>;

/** What a take kept the camera of, as a shot keeps it: this shot's blockout, a legacy blockout cut, or a stretch of a clip. */
export const cameraOnShot = (c: Camera): NonNullable<Generated["camera"]> =>
  "blockout" in c
    ? { blockout: true, ...(c.mode ? { mode: c.mode } : {}), ...(c.snapshot ? { snapshot: c.snapshot } : {}), ...(c.snapshotKind ? { snapshotKind: c.snapshotKind } : {}) }
    : "cut" in c
      ? { cut: c.cut, ...(c.shots?.length ? { shots: c.shots } : {}), ...(c.mode ? { mode: c.mode } : {}), ...(c.snapshot ? { snapshot: c.snapshot } : {}), ...(c.snapshotKind ? { snapshotKind: c.snapshotKind } : {}) }
      : { asset: c.asset, from: c.from, to: c.to };

/** What a take kept the camera of, from how it was asked for, as a shot keeps it; nothing for a take that kept none. */
export const cameraOfTake = (take: Asset | undefined): NonNullable<Generated["camera"]> | undefined => {
  const kept = (take?.provenance?.params as { camera?: Camera } | undefined)?.camera;
  return kept ? cameraOnShot(kept) : undefined;
};

/**
 * Role of a generated asset across the project, so the Media Library can hide intermediate first-frames, rejected
 * retries and cast sheets by default, and Make → Made can group generations cleanly by shot or cast member.
 */
export type GeneratedRole = "chosen-clip" | "chosen-board" | "shot-alt-clip" | "shot-intermediate" | "cast" | "standalone";
export type GeneratedClassification = {
  role: GeneratedRole;
  /** True when the asset is an intermediate/rejected take or cast picture that shouldn't clutter the Media Library by default. */
  intermediate: boolean;
  /** The shot or cast member this asset belongs to, when known. */
  owner?: { kind: "shot"; cut: string; shot: string } | { kind: "cast"; member: string };
};

/**
 * Classifies every generated asset in a project file into its role and owner (checking the active cut first so
 * cross-cut shots resolve cleanly). Pure, fast, and safe on large projects with 1,000+ generated takes.
 */
export function classifyGeneratedAssets(doc: Pick<ProjectFile, "assets" | "cast" | "cuts">, activeCutId?: string): Map<string, GeneratedClassification> {
  const out = new Map<string, GeneratedClassification>();
  const castByAsset = new Map<string, string>();
  for (const m of doc.cast ?? []) {
    for (const l of [m, ...(m.variants ?? [])]) {
      for (const id of lookAssets(l)) if (!castByAsset.has(id)) castByAsset.set(id, m.id);
    }
  }
  // Order cuts with activeCutId first so ownership prefers the cut on screen.
  const cuts = activeCutId ? [...doc.cuts.filter((c) => c.id === activeCutId), ...doc.cuts.filter((c) => c.id !== activeCutId)] : doc.cuts;
  const chosenClipOwner = new Map<string, { cut: string; shot: string }>();
  const chosenBoardOwner = new Map<string, { cut: string; shot: string }>();
  const shotOwner = new Map<string, { cut: string; shot: string }>();
  const assetKind = new Map(doc.assets.map((a) => [a.id, a.kind]));
  for (const c of cuts) {
    for (const s of c.shots) {
      const ref = { cut: c.id, shot: s.id };
      if (s.content.kind === "clip") {
        if (assetKind.get(s.content.asset) === "video") {
          if (!chosenClipOwner.has(s.content.asset)) chosenClipOwner.set(s.content.asset, ref);
        } else if (!chosenBoardOwner.has(s.content.asset)) {
          chosenBoardOwner.set(s.content.asset, ref);
        }
        if (!shotOwner.has(s.content.asset)) shotOwner.set(s.content.asset, ref);
      } else if (s.content.kind === "generated") {
        const active = s.content.take;
        if (active) {
          if (assetKind.get(active) === "video") {
            if (!chosenClipOwner.has(active)) chosenClipOwner.set(active, ref);
          } else if (!chosenBoardOwner.has(active)) {
            chosenBoardOwner.set(active, ref);
          }
          if (!shotOwner.has(active)) shotOwner.set(active, ref);
        }
        for (const id of [...(s.content.takes ?? []), s.content.start, s.content.end].filter((x): x is string => !!x)) {
          if (!shotOwner.has(id)) shotOwner.set(id, ref);
        }
      }
    }
  }
  // Any still used as start/end of a video take belonging to a shot also belongs to that shot.
  for (const a of doc.assets) {
    if (a.kind !== "video" || a.provenance?.source !== "generated") continue;
    const owner = shotOwner.get(a.id);
    if (!owner) continue;
    const params = (a.provenance.params ?? {}) as { start?: string; end?: string };
    for (const id of [params.start, params.end]) if (id && !shotOwner.has(id) && !castByAsset.has(id)) shotOwner.set(id, owner);
  }
  const castIds = (doc.cast ?? []).map((m) => m.id).sort((a, b) => b.length - a.length);
  for (const a of doc.assets) {
    if (a.provenance?.source !== "generated") continue;
    const castMember = castByAsset.get(a.id);
    if (castMember) {
      out.set(a.id, { role: "cast", intermediate: true, owner: { kind: "cast", member: castMember } });
      continue;
    }
    if (a.tags?.includes("portrait") || a.tags?.includes("sheet") || a.tags?.includes("face-sheet") || a.tags?.includes("outfit-sheet")) {
      const inferred = castIds.find((id) => a.id === id || a.id.startsWith(`${id}-`));
      out.set(a.id, { role: "cast", intermediate: true, ...(inferred ? { owner: { kind: "cast", member: inferred } } : {}) });
      continue;
    }
    const cc = chosenClipOwner.get(a.id);
    if (cc) {
      out.set(a.id, { role: "chosen-clip", intermediate: false, owner: { kind: "shot", ...cc } });
      continue;
    }
    const cb = chosenBoardOwner.get(a.id);
    if (cb) {
      out.set(a.id, { role: "chosen-board", intermediate: false, owner: { kind: "shot", ...cb } });
      continue;
    }
    const so = shotOwner.get(a.id);
    if (so) {
      out.set(a.id, {
        role: a.kind === "video" ? "shot-alt-clip" : "shot-intermediate",
        intermediate: true,
        owner: { kind: "shot", ...so },
      });
      continue;
    }
    // Check if an orphaned take's id matches "<shotId>-take..." in any cut (e.g. a superseded first frame).
    const matchShot = cuts.flatMap((c) => c.shots.map((s) => ({ cut: c.id, shot: s.id }))).find((x) => a.id.startsWith(`${x.shot}-take`));
    if (matchShot) {
      out.set(a.id, {
        role: a.kind === "video" ? "shot-alt-clip" : "shot-intermediate",
        intermediate: true,
        owner: { kind: "shot", ...matchShot },
      });
      continue;
    }
    out.set(a.id, { role: "standalone", intermediate: false });
  }
  return out;
}

/** What a take says, as a shot keeps it: lines to find again where the shot plays, or a stretch of a file's sound. */
export const speechOnShot = (s: Speech): NonNullable<Generated["speech"]> => ("lines" in s ? { lines: s.lines } : { asset: s.asset, from: s.from, to: s.to });

/**
 * A made shot set to show one of its takes. What it says about its take follows, so the next one is asked for the same
 * way: who made it, what it was told, what it started and ended on, what it followed or said, and where the shot starts
 * in it (`seconds` is how long the shot plays). A take with its mouths changed keeps the board and the movement of the
 * clip it was made from. One from before takes recorded how they were asked for can only say who made it.
 */
export function showTake(c: Generated, take: Asset, assets: Asset[], seconds?: number): Generated {
  const made = take.provenance;
  const asked = (made?.params ?? {}) as Asked & { model?: string; prompt?: string };
  const next: Generated = { ...c, take: take.id, ...(made?.provider ? { provider: made.provider } : {}), ...(asked.model ? { model: asked.model } : {}) };
  if (take.kind !== "video") delete next.in;
  if (asked.prompt === undefined) return next;
  if (take.kind !== "video") return { ...next, prompt: asked.prompt };
  const { start, end, drive, camera, speech: _said, audioRefs: _audio, in: _in, ...rest } = next;
  const lead = takeLead({ ...asked, shotSeconds: seconds ?? asked.shotSeconds }, take.duration, (id) => assets.find((a) => a.id === id)?.duration);
  const from = asked.clip ? { start, end, drive } : asked;
  // What a take with its mouths changed was made from kept a camera (and audio refs), if the clip it changed did.
  const kept = asked.clip ? camera : asked.camera && cameraOnShot(asked.camera);
  const keptAudio = asked.clip ? _audio : asked.audioRefs;
  return {
    ...rest,
    clipPrompt: asked.prompt,
    ...(from.start ? { start: from.start } : {}),
    ...(from.end ? { end: from.end } : {}),
    ...(from.drive ? { drive: from.drive } : {}),
    ...(kept ? { camera: kept } : {}),
    ...(asked.speech ? { speech: speechOnShot(asked.speech) } : {}),
    ...(keptAudio?.length ? { audioRefs: keptAudio } : {}),
    ...(lead > 0 ? { in: Math.round(lead * 1000) / 1000 } : {}),
  };
}

/** After an edit: a shot set by hand to show another take follows it (showTake), keeping an `in` the edit set as well. */
export function followTakes(before: Pick<Project, "shots">, after: Project) {
  for (const s of after.shots) {
    const was = before.shots.find((x) => x.id === s.id)?.content;
    const c = s.content;
    if (c.kind !== "generated" || was?.kind !== "generated" || !c.take || c.take === was.take) continue;
    const take = after.assets.find((a) => a.id === c.take);
    if (!take) continue;
    const shown = showTake(c, take, after.assets, shotNeeds(after, s.id).seconds);
    s.content = c.in === was.in ? shown : { ...shown, in: c.in };
  }
}

/** Whether a generated rough clip has a saved provider draft id that can be finalized at 1080p without re-rolling. */
export type DraftState =
  | {
      ok: true;
      draftId: string;
      model: string;
      label: string;
      route: string;
      expiresAt?: string;
      daysLeft?: number;
      seconds?: number;
      cameraSeconds?: number;
    }
  | { ok: false; reason: string; expired?: boolean; model?: string; route?: string; expiresAt?: string };

/**
 * Checks whether `asset` is a draft rough clip that can be finalized at 1080p by its provider draft id.
 * Returns `undefined` when the asset wasn't generated in draft mode; `{ ok: false, expired: true, ... }` when its
 * provider retention window has passed; or `{ ok: true, ... }` with the draft id, model, route, duration and expiry.
 */
export function draftOf(asset: Asset | undefined, catalog: readonly CatalogModel[], now = Date.now()): DraftState | undefined {
  const prov = asset?.provenance;
  const draftRef = prov?.draft;
  if (!asset || asset.kind !== "video" || !prov || !draftRef?.id) return undefined;
  const params = (prov.params ?? {}) as { model?: string; seconds?: number; camera?: Camera; quality?: Quality; videoRefs?: VideoRef[]; audioRefs?: AudioRef[] };
  const routeId = prov.provider;
  const model =
    (typeof params.model === "string" ? catalog.find((m) => m.id === params.model) : undefined) ??
    catalog.find((m) => m.routes.some((r) => (!routeId || r.via === routeId) && Object.values(r.endpoints).includes(prov.model ?? "")));
  const route = model?.routes.find((r) => r.via === routeId && !!r.endpoints.finalize);
  if (!model || !route) {
    return { ok: false, reason: "This take's provider doesn't support finalizing drafts", model: params.model, route: routeId };
  }
  const expiresAt =
    draftRef.expiresAt ??
    (prov.createdAt && route.draft?.expiresDays && Number.isFinite(Date.parse(prov.createdAt))
      ? new Date(Date.parse(prov.createdAt) + route.draft.expiresDays * 86_400_000).toISOString()
      : undefined);
  let daysLeft: number | undefined;
  if (expiresAt) {
    const expMs = Date.parse(expiresAt);
    if (Number.isFinite(expMs)) {
      const remaining = expMs - now;
      if (remaining <= 0) {
        return {
          ok: false,
          expired: true,
          reason: `This draft expired on ${expiresAt.slice(0, 10)}; generate a new clip instead`,
          model: model.id,
          route: route.via,
          expiresAt,
        };
      }
      daysLeft = Math.max(1, Math.ceil(remaining / 86_400_000));
    }
  }
  const seconds = typeof params.seconds === "number" && params.seconds > 0 ? params.seconds : asset.duration !== undefined ? Math.max(1, Math.round(asset.duration)) : undefined;
  const cameraSeconds = referenceVideoSeconds(route, { camera: params.camera, videoRefs: params.videoRefs, audioRefs: params.audioRefs });
  return {
    ok: true,
    draftId: draftRef.id,
    model: model.id,
    label: model.label,
    route: route.via,
    ...(expiresAt ? { expiresAt } : {}),
    ...(daysLeft !== undefined ? { daysLeft } : {}),
    ...(seconds !== undefined ? { seconds } : {}),
    ...(cameraSeconds !== undefined ? { cameraSeconds } : {}),
  };
}

/**
 * The shot's currently shown rough take if it is a valid, unexpired draft that can be finalized at 1080p.
 * Returns `undefined` when the shot has no clip showing, already shows a final, or its rough wasn't made in draft mode.
 */
export function finalizableDraft(
  project: Pick<Project, "assets">,
  shot: Shot | undefined,
  catalog: readonly CatalogModel[],
  now = Date.now(),
): { asset: Asset; draft: Extract<DraftState, { ok: true }> } | undefined {
  if (!shot || shot.content.kind !== "generated" || !shot.content.take) return undefined;
  const takeId = shot.content.take;
  const asset = project.assets.find((a) => a.id === takeId);
  if (!asset || asset.kind !== "video" || asset.provenance?.params?.quality === "final") return undefined;
  const draft = draftOf(asset, catalog, now);
  return draft?.ok ? { asset, draft } : undefined;
}

/**
 * Whether anything in the project file still refers to `assetId` — any cut's shots, music, sfx or notes, any cast
 * member or variant, the look or brief, or another asset's cutout, version or provenance. Used before pruning an
 * unwanted generated take so removal never breaks another cut, cast member, or a surviving clip's "Made from" link.
 */
export function isAssetReferenced(file: Pick<ProjectFile, "assets" | "brief" | "cast" | "cuts" | "look" | "brand">, assetId: string): boolean {
  if (file.brand && brandAssetIds(file.brand).includes(assetId)) return true;
  if (file.look?.logo === assetId || file.look?.lightSphere === assetId) return true;
  if (file.brief.references?.some((r) => typeof r !== "string" && r.kind === "asset" && r.value === assetId)) return true;
  for (const m of file.cast ?? []) {
    if (m.voiceSample === assetId || m.scaleVideo === assetId || m.scaleVideos?.includes(assetId)) return true;
    if (m.seen?.some((s) => s.asset === assetId)) return true;
    if (m.heard?.some((h) => h.asset === assetId)) return true;
    for (const l of [m, ...(m.variants ?? [])]) {
      if (lookAssets(l).includes(assetId)) return true;
    }
  }
  for (const a of file.assets) {
    if (a.id === assetId) continue;
    if (a.cutout?.of === assetId || a.version?.of === assetId) return true;
    if (a.provenance?.refs?.includes(assetId)) return true;
    const params = a.provenance?.params as
      | {
          start?: string;
          end?: string;
          fromDraft?: string;
          drive?: { asset?: string };
          clip?: { asset?: string };
          camera?: { asset?: string };
          speech?: { asset?: string };
          audioRefs?: AudioRef[];
        }
      | undefined;
    if (
      params &&
      (params.start === assetId ||
        params.end === assetId ||
        params.fromDraft === assetId ||
        params.drive?.asset === assetId ||
        params.clip?.asset === assetId ||
        params.camera?.asset === assetId ||
        params.speech?.asset === assetId ||
        params.audioRefs?.some((ar) => "asset" in ar && ar.asset === assetId))
    ) {
      return true;
    }
  }
  for (const cut of file.cuts) {
    if (cut.music?.cues.some((c) => c.asset === assetId)) return true;
    if (cut.sfx?.some((c) => c.sound === assetId)) return true;
    if (cut.notes.some((n) => n.target.kind === "asset" && n.target.asset === assetId)) return true;
    for (const s of cut.shots) {
      const c = s.content;
      if (c.kind === "clip") {
        if (c.asset === assetId || c.version === assetId) return true;
      } else if (c.kind === "coded" && c.component === "kit:BlenderScene") {
        if (c.props?.screen === assetId || (Array.isArray(c.props?.plates) && c.props.plates.some((plate) => plate?.asset === assetId))) return true;
      } else if (c.kind === "generated") {
        if (
          c.take === assetId ||
          c.takes?.includes(assetId) ||
          c.refs?.includes(assetId) ||
          c.start === assetId ||
          c.end === assetId ||
          c.drive?.asset === assetId ||
          (c.camera && "asset" in c.camera && c.camera.asset === assetId) ||
          c.speech?.asset === assetId ||
          c.audioRefs?.some((ar) => "asset" in ar && ar.asset === assetId)
        ) {
          return true;
        }
      }
    }
  }
  return false;
}

/**
 * Removes a take from a generated shot in `cutId`, falling back to a remaining take if the removed one was currently
 * shown, lowering fidelity only if what supported it is gone, and pruning the asset from `file.assets` if it was
 * generated and nothing else in the project references it. Mutates `file` in place so callers can wrap it in undo.
 */
export function removeShotTake(file: ProjectFile, cutId: string, shotId: string, takeId: string, seconds?: number): boolean {
  const cut = file.cuts.find((c) => c.id === cutId);
  const shot = cut?.shots.find((s) => s.id === shotId);
  if (!shot || shot.content.kind !== "generated") return false;
  const c = shot.content;
  const before = c.takes ?? (c.take ? [c.take] : []);
  if (!before.includes(takeId) && c.take !== takeId) return false;

  const idx = before.indexOf(takeId);
  const remaining = before.filter((id) => id !== takeId);
  const removedAsset = file.assets.find((a) => a.id === takeId);
  const remAssets = remaining.map((id) => file.assets.find((a) => a.id === id)).filter((a): a is Asset => !!a);

  const stripTakePointers = (g: Generated) => {
    if (g.start === takeId) delete g.start;
    if (g.end === takeId) delete g.end;
    if (g.refs?.includes(takeId)) {
      const refs = g.refs.filter((id) => id !== takeId);
      if (refs.length) g.refs = refs;
      else delete g.refs;
    }
  };

  stripTakePointers(c);
  if (remaining.length) c.takes = remaining;
  else delete c.takes;

  if (c.take === takeId) {
    if (remAssets.length) {
      const sameKind = removedAsset ? remAssets.filter((a) => a.kind === removedAsset.kind) : [];
      let fallback: Asset;
      if (sameKind.length) {
        const prevKindBefore = before.slice(0, Math.max(0, idx)).filter((id) => file.assets.find((a) => a.id === id)?.kind === removedAsset!.kind).length;
        fallback = sameKind[Math.min(prevKindBefore, sameKind.length - 1)]!;
      } else {
        fallback = (c.start ? remAssets.find((a) => a.id === c.start) : undefined) ?? remAssets.at(-1)!;
      }
      const next = showTake(c, fallback, file.assets, seconds);
      stripTakePointers(next);
      const subjects = new Set(fallback.subjects?.map((x) => x.id) ?? []);
      if (next.effects) {
        const kept = next.effects.filter((e) => subjects.has(e.subject));
        if (kept.length) next.effects = kept;
        else delete next.effects;
      }
      if (next.reframe) {
        for (const r of Object.values(next.reframe)) {
          if (r.follow && !subjects.has(r.follow)) delete r.follow;
        }
      }
      shot.content = next;
    } else {
      delete c.take;
      delete c.in;
      delete c.effects;
      if (c.reframe) {
        for (const r of Object.values(c.reframe)) delete r.follow;
      }
    }
  }

  const hasVideo = remAssets.some((a) => a.kind === "video");
  const hasFinal = remAssets.some((a) => a.kind === "video" && a.provenance?.params?.quality === "final");
  if (!remAssets.length) shot.fidelity = "idea";
  else if (!hasVideo && (shot.fidelity === "rough" || shot.fidelity === "final")) shot.fidelity = "board";
  else if (!hasFinal && shot.fidelity === "final") shot.fidelity = "rough";

  if (removedAsset?.provenance?.source === "generated" && !isAssetReferenced(file, takeId)) {
    file.assets = file.assets.filter((a) => a.id !== takeId);
  }
  return true;
}

/**
 * Removes an unreferenced generated asset from the project file (e.g. a standalone still the person doesn't want).
 * Refuses if the asset isn't generated or is still referenced anywhere in the project.
 */
export function removeGeneratedAsset(file: ProjectFile, assetId: string): boolean {
  const asset = file.assets.find((a) => a.id === assetId);
  if (!asset || asset.provenance?.source !== "generated") return false;
  if (isAssetReferenced(file, assetId)) return false;
  file.assets = file.assets.filter((a) => a.id !== assetId);
  return true;
}

/**
 * Pure model-aware prompt preflight linter surfaced before paying for a take:
 * - MAGI-2: enforces 15,000-character limit, warns on fractional shot timecodes (`3.5s`) and banned optical-flaw tokens
 *   (`grain`, `halation`, `bloom`, `lens flare`, `chromatic aberration`).
 * - Seedance 2.5 (and Flash / 2.0 Mini): warns when quoted dialogue exceeds ~3 words/sec, when dialogue lacks a
 *   `NO ON-SCREEN TEXT` shield, or when mouth-mechanics tokens appear in generated dialogue without attached audio.
 * - Stills: warns when editing an image at `editDepth >= 2` ("edit washing") so the caller considers regenerating clean.
 */
export function lintPrompt(opts: {
  model: string;
  op: MakeOp;
  prompt: string;
  seconds?: number;
  hasAttachedAudio?: boolean;
  editDepth?: number;
  maxPromptChars?: number;
}): PromptLint[] {
  const out: PromptLint[] = [];
  const p = opts.prompt ?? "";
  const isMagi = opts.model === "magi-2";
  const isSeedance = opts.model.startsWith("seedance");

  const cap = opts.maxPromptChars ?? (isMagi ? 15000 : undefined);
  if (cap && p.length > cap) {
    out.push({
      id: "max-prompt-chars",
      severity: "error",
      message: `Prompt is ${p.length.toLocaleString("en-US")} chars (limit ${cap.toLocaleString("en-US")} on ${opts.model})`,
      detail: "Compress ASSETS to drifting markers only and merge lens+camera into shot lines without dropping locks.",
    });
  }

  if (isMagi && opts.op === "video") {
    const frac = [...p.matchAll(/\b\d+\.\d+\s*s\b/gi)].map((m) => m[0]);
    if (frac.length) {
      out.push({
        id: "magi-fractional-time",
        severity: "warn",
        message: `MAGI-2 prefers whole-second shot boundaries (found ${frac.slice(0, 3).join(", ")})`,
        detail: "Round shot ranges to whole seconds (e.g. 0–4s, 4–8s) for cleaner cuts.",
      });
    }
    const flaws = [...new Set([...p.matchAll(/\b(film\s+grain|heavy\s+grain|fine\s+grain|grain|halation|lens\s+flare|flares?|chromatic\s+aberration|bloom)\b/gi)].map((m) => m[0].toLowerCase()))];
    // Allow explicit negations like "no grain" / "no halation"
    const unnegated = flaws.filter((tok) => {
      const rx = new RegExp(`(?<!\\bno\\s)(?<!\\bzero\\s)(?<!\\bwithout\\s)\\b${tok.replace(/\s+/g, "\\s+")}\\b`, "i");
      return rx.test(p);
    });
    if (unnegated.length) {
      out.push({
        id: "magi-optical-flaws",
        severity: "warn",
        message: `MAGI-2 degrades on optical-flaw tokens (${unnegated.slice(0, 4).join(", ")})`,
        detail: "Remove grain, halation, bloom, chromatic aberration, and lens flare terms for MAGI-2.",
      });
    }
  }

  if (isSeedance && opts.op === "video") {
    const quoted = [...p.matchAll(/[""\u201c]([^""\u201d]{2,})[""\u201d]/g)].map((m) => m[1]!.trim());
    const spokenWords = quoted.reduce((sum, q) => sum + q.split(/\s+/).filter(Boolean).length, 0);
    if (spokenWords > 0) {
      if (opts.seconds && opts.seconds > 0 && spokenWords > opts.seconds * 3.1) {
        out.push({
          id: "seedance-dialogue-budget",
          severity: "warn",
          message: `Dialogue has ~${spokenWords} quoted words for a ${opts.seconds}s clip (>${Math.round(opts.seconds * 3)} word budget)`,
          detail: "Seedance accelerates or garbles speech past ~2.5–3 words/sec; trim lines or split into another chunk.",
        });
      }
      if (!/no\s+on[- ]?screen\s+text|no\s+subtitles|no\s+captions/i.test(p)) {
        out.push({
          id: "seedance-no-text-shield",
          severity: "warn",
          message: "Dialogue prompt has no explicit 'NO ON-SCREEN TEXT / no subtitles' shield",
          detail: "Spoken dialogue often triggers burned-in social captions unless suppressed near the top of the prompt.",
        });
      }
      if (!opts.hasAttachedAudio && /\b(lip\s+seals?|tongue\s+tip|jaw\s+drop|bilabial|upper\s+teeth\s+on\s+lower\s+lip)\b/i.test(p)) {
        out.push({
          id: "seedance-mouth-mechanics-generated",
          severity: "warn",
          message: "Mouth mechanics tokens found in generated dialogue (no attached audio)",
          detail: "Only specify visemes/lip-seals for attached-track lipsync; for generated speech they cause robotic over-articulation.",
        });
      }
    }
  }

  if (opts.op === "image" && (opts.editDepth ?? 0) >= 2) {
    out.push({
      id: "still-edit-washing",
      severity: "warn",
      message: `This still is already ${opts.editDepth} sequential edits deep (risk of edit washing / softness)`,
      detail: "Prefer folding your changes into the prompt and regenerating clean from the original cast sheets.",
    });
  }

  return out;
}

const EXTEND_GUIDE: Record<ExtendMode, string> = {
  "carry-on": "Carry the existing action, physical momentum, camera travel and lighting forward without any pause or reset.",
  "break-hold": "Break any held pose or stillness within the first quarter second into the next physical beat — never freeze on frame 1.",
  "new-beat": "Transition organically from the final frame's physical state into the new story beat described, keeping identical lighting, weather and environment.",
  "camera-move": "Keep the subjects and space continuous while smoothly evolving the camera path through physical lens/dolly travel (never jumping cuts).",
  "dialogue-carry": "Continue the conversation seamlessly in the same room acoustics, framing, and eyelines without cutting inside a word.",
  ending: "Let the physical action settle naturally into a lingering visual resolution with authentic environmental motion.",
};

/**
 * Builds Shotcaller's Continuity Paragraph for extending an existing video asset cleanly from its final frame and
 * trailing momentum, guarding against frozen opening holds and invented bystanders.
 */
export function extendPromptFor(mode: ExtendMode = "carry-on", detail?: string, source: "clip" | "video" = "clip"): string {
  const parts = [
    `Seamless continuation picking up unbroken from the exact final frame and trailing motion of the previous ${source}. No reset, no re-establish, no jump cut, no new scene.`,
    EXTEND_GUIDE[mode],
    detail?.trim(),
    "Keep identical lighting, weather/wind movement, wardrobe, props and room layout; nobody else enters the frame unless explicitly described.",
  ].filter(Boolean);
  return parts.join(" ");
}

/** One timecoded camera angle instruction for Infinite Camera Angles (`reangle_clip`). */
export type ReangleBeat = {
  /** Start time in seconds into the source clip. */
  at: number;
  /** Optional end time in seconds. */
  to?: number;
  /** Desired new camera angle, shot size, lens and move (e.g. "tight side-profile close-up 85mm, slow push-in"). */
  shot: string;
};

/**
 * Builds a timecoded Infinite Camera Angles prompt so Seedance 2.5 breaks cleanly away from the driving clip's
 * original camera position while locking the exact human performance, dialogue, timing and spatial layout.
 */
export function reanglePromptFor(angles: ReangleBeat[], extra?: string, cinematography?: Cinematography): string {
  const cine = cinematographyPrefix(cinematography);
  const lines = angles
    .slice()
    .sort((a, b) => a.at - b.at)
    .map((b, i) => {
      const next = angles[i + 1];
      const end = b.to ?? next?.at;
      const span = end !== undefined ? `${b.at.toFixed(1)}s–${end.toFixed(1)}s` : `from ${b.at.toFixed(1)}s`;
      return `Shot ${i + 1} (${span}): HARD CUT to ${b.shot.trim()}. Completely abandon the original video's camera position and shoot from this new physical camera placement.`;
    });
  return [
    cine,
    "Multi-angle camera coverage of the exact performance, dialogue, expressions, body motion, timing and setting in the reference video, filmed from brand-new camera angles at the specified timestamps.",
    "NO ON-SCREEN TEXT: no captions, no subtitles, no watermarks, no timecode, no UI overlays.",
    ...lines,
    extra?.trim(),
    "Keep the performers' exact timing, words, eyelines, lighting continuity and physical geography consistent across every angle change; never drift back to the reference video's original camera framing unless explicitly requested.",
  ]
    .filter(Boolean)
    .join(" ");
}

export type RestyleSpec = {
  /** Freeform restyle instructions (overall mood, film stock, surfaces, weather, grade). */
  prompt?: string;
  /** New setting / background / location description (may include @place). */
  location?: string;
  /** New wardrobe / outfit description (may include @wardrobe). */
  wardrobe?: string;
  /** Held prop or object replacements (may include @prop). */
  props?: string;
  /** New lighting / color atmosphere description. */
  lighting?: string;
  /** Preserve the actor's exact identity and facial features (default true). */
  preserveIdentity?: boolean;
};

/**
 * Builds a deterministic live-footage restyle prompt that locks exact acting, timing, lip motion, and camera
 * framing/movement from the source clip while upgrading only the requested location, lighting, wardrobe, and/or
 * held props.
 */
export function restylePromptFor(spec: RestyleSpec, cinematography?: Cinematography): string {
  const cine = cinematographyPrefix(cinematography);
  const preserveWho =
    spec.preserveIdentity === false
      ? "Preserve the exact body pose, timing, gestures, head motion, lip synchronization, and camera framing/movement from the reference video."
      : "Preserve the exact performer's face, identity, expressions, body posture, gestures, lip synchronization, timing, and camera framing/movement from the reference video identically.";
  const changes = [
    spec.location?.trim() && `Location & background: ${spec.location.trim()}.`,
    spec.lighting?.trim() && `Lighting & color atmosphere: ${spec.lighting.trim()}.`,
    spec.wardrobe?.trim() && `Wardrobe & clothing: ${spec.wardrobe.trim()}.`,
    spec.props?.trim() && `Held props & objects: ${spec.props.trim()}.`,
    spec.prompt?.trim(),
  ].filter(Boolean);
  return [
    cine,
    "Restyle the live-action footage from the reference video into the upgraded scene and look described below.",
    preserveWho,
    ...changes,
    "Integrate every replaced environment, garment, and prop with physically consistent shadows, reflections, contact lighting, and matching lens depth of field. NO ON-SCREEN TEXT, no split panels, no reference backdrops, and no drift in camera motion or acting timing.",
  ]
    .filter(Boolean)
    .join(" ");
}
