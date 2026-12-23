/**
 * The beatsheet project file: one JSON document that the studio UI and the agent read and write. A project holds
 * what every version of the video shares (the footage, its logs, the brief) and any number of cuts: a 30s sizzle,
 * a narrated long version, a softer take the agent tried. Each cut has its own formats, music, shots and notes.
 *
 * The rule the whole format follows: nothing is placed at a fixed time unless it has to be. Shots, music and
 * overlays hang off anchors (a word, a beat, a section, a moment in a clip, another shot), so re-recording a
 * line or swapping the song re-times everything that depends on it.
 */
import { z } from "zod";

export const SCHEMA_VERSION = "beatsheet/0.2";
/** The first format: one cut, one media folder. Still read, and upgraded when written. */
export const SCHEMA_V1 = "beatsheet/0.1";
/** Shared workspace cast/sets/wardrobe library stored alongside projects. */
export const LIBRARY_SCHEMA_VERSION = "beatsheet-library/0.1";

// ---------------------------------------------------------------------------------------------------------------
// Anchors
// ---------------------------------------------------------------------------------------------------------------

const offset = z.number().optional().describe("Seconds added after the anchor resolves (negative = earlier)");
const edge = z.enum(["start", "end"]).optional().describe("Which edge of the referenced span; default start");

/** A point in the cut, described by what it's attached to rather than by a timecode. */
export const Anchor = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("time"), t: z.number().describe("Seconds from the start of the cut"), offset }),
  z.object({ kind: z.literal("line"), line: z.string(), edge, offset }),
  z.object({
    kind: z.literal("word"),
    line: z.string(),
    word: z.string().describe("Matched loosely: case and punctuation are ignored"),
    nth: z.number().int().min(0).optional().describe("Which occurrence of the word in the line; default 0"),
    edge,
    offset,
  }),
  z.object({
    kind: z.literal("beat"),
    n: z.number().describe("Count of units from the base; fractions interpolate between beats"),
    unit: z.enum(["beat", "bar"]).optional().describe("Default beat"),
    from: z.string().optional().describe("Music section id to count from; default the first downbeat in the cut"),
    offset,
  }),
  z.object({ kind: z.literal("section"), section: z.string(), edge, offset }),
  z.object({
    kind: z.literal("moment"),
    shot: z.string().describe("A clip shot whose source asset has the moment"),
    moment: z.string().describe("Moment id on that asset"),
    offset,
  }),
  z.object({ kind: z.literal("shot"), shot: z.string(), edge, offset }),
  z.object({
    kind: z.literal("scene-event"),
    shot: z.string().describe("A coded shot whose component exports `events(props, duration, ctx)`"),
    event: z.string().describe("Named motion beat emitted by the scene, e.g. 'card.open'"),
    quant: z.number().positive().optional().describe("Optional posterisation grid (poses/sec) to snap the event up to, e.g. 12"),
    offset,
  }),
  z.object({ kind: z.literal("marker"), marker: z.string(), offset }),
  z.object({ kind: z.literal("end"), offset }),
]);
export type Anchor = z.infer<typeof Anchor>;
export type AnchorKind = Anchor["kind"];

// ---------------------------------------------------------------------------------------------------------------
// Project-level pieces
// ---------------------------------------------------------------------------------------------------------------

export const Format = z.object({
  id: z.string(),
  label: z.string(),
  width: z.number().int().positive(),
  height: z.number().int().positive(),
  fps: z.number().positive(),
  platforms: z.array(z.string()).optional(),
});
export type Format = z.infer<typeof Format>;

/** Something the person points at for inspiration or context. */
export const Reference = z.object({
  kind: z.enum(["folder", "file", "url", "note", "asset"]),
  value: z.string().describe("The path, URL, note text, or asset id"),
  label: z.string().optional(),
  note: z.string().optional().describe("What it is, or what the person wants done with it, e.g. match this pacing"),
});
export type Reference = z.infer<typeof Reference>;

/** Plain-text references from older files: a link, a path, or a note. */
export const referenceFrom = (s: string): Reference =>
  /^https?:\/\//i.test(s) ? { kind: "url", value: s } : /^[~/]/.test(s) ? { kind: /\.[a-z0-9]{2,5}$/i.test(s) ? "file" : "folder", value: s } : { kind: "note", value: s };

/** What the project is for, shared by every cut. */
export const Brief = z.object({
  goal: z.string(),
  audience: z.string().optional(),
  tone: z.array(z.string()).optional(),
  references: z.array(z.union([Reference, z.string().transform(referenceFrom)])).optional(),
  notes: z.string().optional(),
});
export type Brief = z.infer<typeof Brief>;

/** What one cut is: its purpose and length, and anything it does differently from the brief. */
export const CutSpec = z.object({
  purpose: z.string().optional().describe("The cut in a line, e.g. 30s sizzle for Instagram"),
  audience: z.string().optional().describe("Overrides the brief's audience for this cut"),
  tone: z.array(z.string()).optional().describe("Overrides the brief's tone for this cut"),
  platforms: z.array(z.string()).optional(),
  targetLength: z.number().positive().optional().describe("Seconds"),
  maxLength: z.number().positive().optional().describe("Seconds"),
});
export type CutSpec = z.infer<typeof CutSpec>;

/** Where a cut came from: made from scratch, or branched from another by the person or the agent. */
export const Origin = z.object({
  by: z.enum(["you", "agent"]),
  from: z.string().optional().describe("The cut it was branched from"),
  note: z.string().optional().describe("Why, e.g. a bouncier take"),
  at: z.string().optional(),
});
export type Origin = z.infer<typeof Origin>;

/**
 * How the footage is coloured across the whole video, the way a colourist grades a film: warm and bright for a beach
 * day, cool and faded for a winter morning. Applies to every clip and photo (not to designed scenes' own drawing).
 */
export const Grade = z.object({
  warmth: z.number().min(-1).max(1).optional().describe("-1 cool and blue … 1 warm and golden; 0.3 is a sunny afternoon"),
  tint: z.number().min(-1).max(1).optional().describe("-1 green … 1 magenta; small amounts"),
  saturation: z.number().min(0).max(2).optional().describe("1 as shot; 1.15 lively, 0.8 muted, 0 black and white"),
  contrast: z.number().min(0).max(2).optional().describe("1 as shot; 1.1 punchy, 0.9 soft"),
  brightness: z.number().min(0).max(2).optional().describe("1 as shot"),
  fade: z.number().min(0).max(1).optional().describe("Lifted blacks, like film or a faded print; 0.3 is gentle"),
  vignette: z.number().min(0).max(1).optional().describe("Darker corners; 0.3 is gentle"),
  wheels: z
    .object({
      lift: z.tuple([z.number(), z.number(), z.number()]).optional().describe("Red, green, blue added to the shadows, -0.2..0.2; 0 leaves them"),
      gamma: z.tuple([z.number(), z.number(), z.number()]).optional().describe("Red, green, blue midtones, 0.5..2; 1 leaves them, above 1 brighter"),
      gain: z.tuple([z.number(), z.number(), z.number()]).optional().describe("Red, green, blue highlights, 0.5..2; 1 leaves them"),
    })
    .optional()
    .describe("A colourist's three wheels: shadows, midtones and highlights, each channel on its own"),
});
export type Grade = z.infer<typeof Grade>;

/**
 * Structured global cinematography lock (camera package, lens, film stock, lighting and color bands) prefixed at the
 * start of photographic board & video prompts so every shot reads like one continuous camera shoot.
 */
export const Cinematography = z.object({
  camera: z.string().optional().describe("Camera body/sensor feel, e.g. 'ARRI Alexa 35, large-format spherical'"),
  lens: z.string().optional().describe("Lens family and default aperture/DOF, e.g. 'ARRI Signature Prime 35mm, T1.8 shallow DOF'"),
  stock: z.string().optional().describe("Film stock / capture finish, e.g. '35mm Kodak Vision3 500T, fine organic grain'"),
  lighting: z.string().optional().describe("Project-wide lighting character, e.g. 'soft overcast daylight with warm practical rims'"),
  grade: z.string().optional().describe("Color rendition, e.g. 'low macro contrast, lifted shadows, muted teal shadows, warm skin'"),
  colorBands: z.string().optional().describe("70/20/10 sourced color bands, e.g. '~70% slate concrete; ~20% warm tungsten skin; ~10% amber neon'"),
  note: z.string().optional().describe("Extra look rules (e.g. lived-in imperfection note; avoid hyper-symmetrical AI gloss)"),
});
export type Cinematography = z.infer<typeof Cinematography>;

/**
 * The project's visual identity: colours, type, texture and grade that titles, captions, scenes and footage draw with.
 * From the brand when there is one (a site's CSS, a logo); for personal footage, from the footage itself and the
 * occasion (the sand and sea of a beach trip, the candlelight of a wedding), in the mood the person is after.
 */
export const Look = z.object({
  name: z.string().optional().describe("A few words, e.g. Sun-bleached postcard"),
  note: z.string().optional().describe("Where it comes from and how it should feel, e.g. the sand, sea and towels of the footage; soft and sunny, nothing harsh"),
  colors: z
    .record(z.string(), z.string())
    .optional()
    .describe("Named colours, e.g. {paper:'#f4f0e8', ink:'#151515', accent:'#d7ff42', violet:'#6657de'}. paper and ink are the default background and text; accent highlights (the spoken word in captions, key words)"),
  fonts: z
    .object({
      display: z.string().optional().describe("Big type: titles, kinetic words, captions, e.g. Arial Black"),
      displayWeight: z.number().int().min(100).max(1000).optional().describe("The display font's weight, e.g. 800 for Inter's heavy headings; default bold"),
      caps: z.boolean().optional().describe("Big type in capitals (default true); false for a script, handwritten or rounded face that reads better as written"),
      body: z.string().optional(),
      mono: z.string().optional(),
    })
    .optional()
    .describe("Font families: installed on this Mac, or loaded from fontFiles"),
  fontFiles: z
    .array(z.object({ family: z.string(), path: z.string().describe("A .woff2, .ttf or .otf, relative to the project folder"), weight: z.string().optional(), style: z.string().optional() }))
    .optional(),
  grain: z.number().min(0).max(1).optional().describe("Film grain over the whole picture; 0.06 is subtle"),
  grade: Grade.optional(),
  logo: z.string().optional().describe("Asset id of the logo"),
  style: z
    .string()
    .optional()
    .describe("The style made shots are drawn in: the id of a style in the cast (@hand-drawn). Sheets and boards follow it unless a cast member has its own; without one, they're photographs"),
  cinematography: Cinematography.optional().describe("Global camera/lens/stock/grade lock prefixed onto photographic still and video prompts"),
  lightPreset: z.string().optional().describe("Default relighting preset id (from RELIGHT_PRESETS) for footage and lighting continuity"),
  lightSphere: z.string().optional().describe("Asset id of a lit calibration sphere (from a preset or extracted from a reference still) that unifies relighting across shots"),
});
export type Look = z.infer<typeof Look>;

/** A folder of footage. Asset paths are relative to their source. */
export const Source = z.object({
  id: z.string(),
  path: z.string().describe("The folder; ~ allowed; relative paths are from the project folder"),
  label: z.string().optional(),
});
export type Source = z.infer<typeof Source>;

export const STAGE_IDS = ["brief", "material", "structure", "board", "assemble", "craft", "sound", "finish"] as const;
export const StageId = z.enum(STAGE_IDS);
export type StageId = z.infer<typeof StageId>;

export const StageState = z.object({
  status: z.enum(["todo", "active", "done", "skipped"]),
  locked: z.boolean().optional().describe("Locked stages are off limits to edits, including the agent's"),
  summary: z.string().optional(),
});
export type StageState = z.infer<typeof StageState>;

export const Spine = z.enum(["voice", "music", "shots", "transcript"]).describe("What the cut's timing hangs off");
export type Spine = z.infer<typeof Spine>;

// ---------------------------------------------------------------------------------------------------------------
// Assets
// ---------------------------------------------------------------------------------------------------------------

export const Moment = z.object({
  id: z.string(),
  t: z.number().describe("Seconds into the source file"),
  end: z.number().optional(),
  label: z.string(),
  score: z.number().min(0).max(1).optional().describe("How strong the moment is, from logging"),
});
export type Moment = z.infer<typeof Moment>;

export const BeatGrid = z.object({
  bpm: z.number().positive(),
  downbeat: z.number().describe("Seconds into the track of a bar's first beat"),
  beatsPerBar: z.number().int().positive().default(4),
});
export type BeatGrid = z.infer<typeof BeatGrid>;

export const MusicSection = z.object({
  id: z.string(),
  label: z.string(),
  start: z.number().describe("Seconds into the track"),
  end: z.number().optional(),
  level: z.enum(["low", "mid", "high"]).optional().describe("Energy, from analysis; sets how fast a montage cuts"),
});
export type MusicSection = z.infer<typeof MusicSection>;

export const DraftRef = z.object({
  id: z.string().describe("Provider's draft or task id used to finalize this 480p rough take at 1080p without re-rolling"),
  expiresAt: z.string().optional().describe("ISO 8601 timestamp after which the provider expires this draft"),
});
export type DraftRef = z.infer<typeof DraftRef>;

export const Provenance = z.object({
  source: z.enum(["import", "capture", "generated", "recorded", "synth", "restored"]),
  provider: z.string().optional(),
  model: z.string().optional(),
  prompt: z.string().optional(),
  seed: z.union([z.number(), z.string()]).optional(),
  refs: z.array(z.string()).optional().describe("Asset ids used as references"),
  costUsd: z.number().optional(),
  createdAt: z.string().optional(),
  op: z.string().optional().describe("What was asked for: image, video"),
  params: z.record(z.string(), z.unknown()).optional().describe("Enough to ask again: the catalog model, length, aspect"),
  job: z.string().optional().describe("The job that made it"),
  cast: z.array(z.string()).optional().describe("The cast and sets it was made with"),
  draft: DraftRef.optional().describe("When a rough clip was generated in draft mode, the provider id needed to finalize it at 1080p"),
  editDepth: z.number().int().min(0).optional().describe("How many sequential AI still edits deep this asset is (0 = fresh generation; >=2 risks edit washing)"),
  rootAsset: z.string().optional().describe("Original base asset id when this asset was created by editing another generated still"),
});
export type Provenance = z.infer<typeof Provenance>;

/** An area of the picture in 0..1 of its width and height as displayed (after rotation), origin top-left. */
export const Rect = z.object({ x: z.number(), y: z.number(), w: z.number(), h: z.number() });
export type Rect = z.infer<typeof Rect>;

export const SUBJECT_KINDS = ["face", "person", "object"] as const;
export const SubjectTrack = z.object({
  id: z.string(),
  label: z.string().describe("Who or what it is: \"Face 1\" until someone names it, e.g. \"Theo\""),
  kind: z.enum(SUBJECT_KINDS),
  by: z.string().optional().describe("What found it: apple-vision, sam-3.1"),
  samples: z
    .array(z.array(z.number()).length(5))
    .describe("[t, x, y, w, h]: seconds into the file, and its box in 0..1 of the picture as displayed, origin top-left"),
});
export type SubjectTrack = z.infer<typeof SubjectTrack>;

/** The fraction of restored dialogue for RE-USE, or a named preset for any cleaner. */
export const CleanStrength = z.union([z.enum(["light", "full"]), z.number().min(0).max(1)]);
export type CleanStrength = z.infer<typeof CleanStrength>;

const point = z.tuple([z.number(), z.number()]);
/** Top left first, then clockwise. A moving camera can put a corner outside the picture. */
export const ScreenKey = z.object({
  t: z.number().nonnegative(),
  corners: z.tuple([point, point, point, point]).refine((q) => q.every(([x, y], i) => {
    const [a, b] = q[(i + 1) % 4]!, [c, d] = q[(i + 2) % 4]!;
    return (a - x) * (d - y) - (b - y) * (c - x) > 1e-10;
  }), "Screen corners must form a visible clockwise rectangle in perspective"),
});
export const BlenderEvents = z.array(z.object({ name: z.string().trim().min(1), t: z.number().nonnegative() }))
  .refine((events) => new Set(events.map((e) => e.name)).size === events.length, "Give each Blender event a unique name");
export const BlenderRenderData = z.object({
  frames: z.number().int().positive(),
  fps: z.number().positive(),
  frameStart: z.number().int().nonnegative().optional(),
  camera: z.string().min(1).optional(),
  surface: z.object({
    object: z.string().min(1),
    width: z.number().positive(),
    height: z.number().positive(),
    z: z.number().optional(),
  }).optional().describe("Display plane in the Blender object's local XY coordinates, facing +Z"),
  materials: z.record(z.string().min(1), z.string().regex(/^#[0-9a-f]{6}$/i, "Use #RRGGBB")).optional(),
  transparent: z.boolean().optional(),
  trackCorners: z.array(ScreenKey).min(1).refine((keys) => keys.every((k, i) => !i || k.t > keys[i - 1]!.t), "Screen keys must be in time order").optional(),
  events: BlenderEvents.optional(),
  blend: z.string().min(1).optional().describe("Project-relative path of the packed Blender scene"),
});

export const Asset = z.object({
  id: z.string(),
  kind: z.enum(["video", "image", "audio", "music", "voice", "sfx", "other"]),
  source: z.string().optional().describe("Source folder id; default the first source"),
  path: z.string().describe("Relative to its source folder, or absolute"),
  label: z.string().optional(),
  duration: z.number().optional(),
  width: z.number().int().optional().describe("As displayed, after rotation"),
  height: z.number().int().optional(),
  fps: z.number().optional(),
  capturedAt: z.string().optional().describe("When it was shot, ISO 8601"),
  tags: z.array(z.string()).optional(),
  rating: z.number().int().min(-1).max(5).optional().describe("-1 rejected, 0 unrated, 1-5 stars"),
  moments: z.array(Moment).optional(),
  grid: BeatGrid.optional(),
  sections: z.array(MusicSection).optional(),
  audioMarkers: z
    .object({
      onset: z.number().min(0).describe("Seconds where amplitude first crosses 8% of peak"),
      peak: z.number().min(0).describe("Seconds of peak 10ms envelope energy (for align: 'peak')"),
      tailEnd: z.number().min(0).describe("Seconds where envelope drops below 5% of peak (for align: 'end')"),
    })
    .optional()
    .describe("Precomputed 10ms amplitude envelope markers for millisecond-accurate SFX cue alignment"),
  provenance: Provenance.optional(),
  blender: BlenderRenderData.optional(),
  color: z.string().optional().describe("Stand-in swatch when no thumbnail exists yet"),
  subjects: z.array(SubjectTrack).optional().describe("Faces, people and things found or followed in it, for effects that follow them"),
  angle: z
    .object({
      group: z.string().describe("The recordings of one event from several cameras share a group"),
      offset: z.number().describe("Seconds into the group's time this file starts: group time = file time + offset"),
    })
    .optional()
    .describe("One camera's recording of an event others filmed too, lined up with them by sound (multicam)"),
  transcript: z
    .object({
      by: z.string().describe("The transcriber: whisper, scribe, openai-whisper"),
      language: z.string().optional(),
      at: z.string(),
      words: z.number().int().describe("How many words were said"),
      speakers: z.number().int().optional().describe("How many people it heard, when the transcriber tells them apart"),
    })
    .optional()
    .describe("What was said in it, word by word, kept beside the project in transcripts/<id>.json"),
  playable: z
    .object({
      deinterlace: z.boolean().optional().describe("Interlaced (tape, DV, a DVD): each field becomes a frame, so it plays at twice its frame rate"),
      sar: z.number().optional().describe("Its pixels aren't square (DV, DVD): this wide, made square"),
    })
    .optional()
    .describe("Old video beatsheet plays from a copy of (media/<id>.mp4 in the project): deinterlaced, square pixels, H.264. The original stays where it is"),
  cleaned: z
    .object({
      by: z.string().describe("The cleaner used (deepfilter, reuse or isolator)"),
      strength: CleanStrength.describe("Light mixes in 25% original sound. Full uses the processed voice alone. RE-USE also accepts any processed fraction from 0 to 1."),
      only: z.literal("speech").optional().describe("Cleaned only where people talk (by its transcript), so music and sounds between the lines stay as they were"),
      keepMusic: z.boolean().optional().describe("Separated voices from music with Demucs first, cleaned only the voices, and remixed the original music & ambience back in"),
      at: z.string(),
      costUsd: z.number().optional(),
    })
    .refine((c) => typeof c.strength !== "number" || c.by === "reuse", { path: ["strength"], message: "Only NVIDIA RE-USE supports numeric strength" })
    .optional()
    .describe("Cleaned or restored dialogue kept beside the project (media/<id>.clean-*.m4a). Clips play that sound and the original stays as it was."),
  stems: z
    .object({
      by: z.string().describe("What separated it: demucs"),
      mode: z.enum(["two-stem", "four-stem"]),
      tracks: z.array(z.enum(["vocals", "no_vocals", "drums", "bass", "other"])),
      at: z.string(),
    })
    .optional()
    .describe("Separated audio stems kept beside the project (media/<id>.stem-<name>.wav) for voice cleaning, vocal-only pitch shifting, or remixing"),
  pitch: z
    .object({
      semitones: z.number().min(-12).max(12).describe("Pitch shift in semitones (-12..12)"),
      speed: z.number().positive().optional().describe("Optional pitch-preserving speed ratio"),
      keepMusic: z.boolean().optional().describe("Shifted only the vocal stem via Demucs, keeping music & ambience untouched"),
      engine: z.enum(["rubberband", "ffmpeg"]),
      at: z.string(),
    })
    .optional()
    .describe("Pitch-shifted or formant-adjusted sound kept beside the project (media/<id>.pitch-*.m4a): clips play this sound instead of the original"),
  version: z
    .object({
      of: z.string().describe("The clip it's a version of"),
      from: z.number().describe("The second of that clip it starts at"),
    })
    .optional()
    .describe("A version of a stretch of another clip (restored, or made again), in step with it: a clip shot of that clip can show it instead (content.version), and the clip's subjects, words and moments still line up"),
  cutout: z
    .object({
      of: z.string().describe("The asset it was lifted from"),
      box: Rect.optional().describe("Where the subject sits in the frame"),
      from: z.number().optional().describe("For a clip: the second of the source it starts at"),
    })
    .optional()
    .describe("A transparent cut-out of a subject from another asset; it lines up over its source when both are on screen"),
});
export type Asset = z.infer<typeof Asset>;

// ---------------------------------------------------------------------------------------------------------------
// Voice and music
// ---------------------------------------------------------------------------------------------------------------

export const Word = z.object({ w: z.string(), s: z.number(), e: z.number() });
export type Word = z.infer<typeof Word>;

export const Line = z.object({
  id: z.string(),
  text: z.string().describe("What appears in captions"),
  tts: z.string().optional().describe("Spoken form, when it differs from text"),
  file: z.string().optional(),
  duration: z.number().nonnegative(),
  words: z.array(Word).describe("Times relative to the line's start"),
  gapAfter: z.number().optional().describe("Pause after this line; default voice.defaultGap (voice.tail if last)"),
  gaps: z.record(z.string(), z.number()).optional().describe("Per-format pause overrides, by format id"),
  holdBefore: z.number().optional().describe("Extra time before the line (title cards, breathers)"),
  only: z.array(z.string()).optional().describe("Format ids this line appears in; default all"),
  speaker: z.string().optional().describe("Who says it: a character in the cast, read in its voice when it has one; default the narrator, in the cut's voice"),
});
export type Line = z.infer<typeof Line>;

export const Voice = z.object({
  voice: z.string().optional().describe("Who reads the lines: elevenlabs:<voice id>, kokoro:<voice> or mac:<identifier>"),
  leadIn: z.number().default(0.3),
  defaultGap: z.number().default(0.5),
  tail: z.number().default(1).describe("Seconds after the last line before the cut ends, unless that line sets its own gap"),
  lines: z.array(Line),
});
export type Voice = z.infer<typeof Voice>;

export const MusicCue = z.object({
  id: z.string(),
  asset: z.string(),
  from: z.number().optional().describe("Seconds into the track where this cue begins; default 0"),
  sync: z
    .object({ track: z.number().describe("Seconds into the track"), at: Anchor })
    .optional()
    .describe("Lands a point in the track on an anchor, e.g. the drop on the title line"),
  start: Anchor.optional().describe("Used only without sync; default the start of the cut"),
  to: z.number().optional().describe("Seconds into the track where this cue stops; default the end of the file"),
  end: Anchor.optional().describe("Default: where `to` is reached or the next cue starts, whichever is first"),
  fadeIn: z.number().optional(),
  fadeOut: z.number().optional(),
  gain: z.number().optional(),
  only: z.array(z.string()).optional(),
});
export type MusicCue = z.infer<typeof MusicCue>;

export const Music = z.object({
  cues: z.array(MusicCue),
  duck: z.number().min(0).max(1).optional().describe("How loud the music plays under narration, as a fraction of its level; default 0.35 when there's narration, 1 turns ducking off"),
});
export type Music = z.infer<typeof Music>;

export { SFX_MARKERS, SFX_SECONDS, SFX_SOUNDS, type SfxSoundName } from "./sfx.ts";

export const SFX_ALIGN = ["start", "peak", "end", "sync"] as const;
export type SfxAlign = (typeof SFX_ALIGN)[number];

/** One breakpoint in a bed cue's volume automation envelope (in dB relative to the cue's gain). */
export const SfxEnvPoint = z.object({
  at: Anchor,
  db: z.number().min(-60).max(12).describe("Level adjustment in dB at this anchor (0 = unity, -12 = quarter loudness)"),
});
export type SfxEnvPoint = z.infer<typeof SfxEnvPoint>;

/**
 * A sound effect or ambient bed on a moment of the cut: a whoosh peaking dead-on a cut (`align: "peak"`), a riser
 * ending right on a reveal (`align: "end"`), a pitch-ratcheted marimba click (`pitch: 1.15`), or a looping ambient
 * bed (`type: "bed"`) automated to cut anchors (`env`).
 */
export const SfxCue = z.object({
  id: z.string(),
  sound: z.string().describe("A built-in sound id from search_sfx (327 studio CC0 sounds & ambient beds, plus legacy aliases like whoosh, impact, boom, pop, click, riser) or an asset id"),
  at: Anchor,
  gain: z.number().optional().describe("Default 0.5"),
  align: z.enum(SFX_ALIGN).optional().describe('Which point lands on `at`: "start" (onset), "peak" (argmax energy), "end" (tail end, ideal for risers), or "sync" (curated sync point for built-in sounds — the hit, move peak, or first event)'),
  pitch: z.number().min(0.25).max(4).optional().describe("Playback pitch/rate multiplier (e.g. 0.90 -> 1.30 for rising card-flip clicks)"),
  pan: z.number().min(-1).max(1).optional().describe("Stereo pan (-1 left .. 0 center .. +1 right)"),
  lp: z.number().positive().optional().describe("Optional low-pass filter cutoff in Hz (e.g. 1800 to soften harsh highs)"),
  hp: z.number().positive().optional().describe("Optional high-pass filter cutoff in Hz (e.g. 140 to clear rumble)"),
  dur: z.number().positive().optional().describe("Optional trim duration in seconds (with smooth fadeOut)"),
  fadeIn: z.number().min(0).optional().describe("Fade-in duration in seconds"),
  fadeOut: z.number().min(0).optional().describe("Fade-out duration in seconds"),
  type: z.enum(["one-shot", "bed"]).optional().describe('"bed" loops the sound from `at` until `end` (or cut end) with optional `env` automation'),
  end: Anchor.optional().describe("For beds: where the looping bed ends (default: cut end)"),
  env: z.array(SfxEnvPoint).optional().describe("For beds (or shaped hits): piecewise dB level envelope anchored to cut moments"),
  only: z.array(z.string()).optional(),
});
export type SfxCue = z.infer<typeof SfxCue>;

/** Narration shown as words on screen, phrase by phrase, the spoken word highlighted. */
export const Captions = z.object({
  style: z.enum(["words", "phrases"]).optional().describe("words: the spoken word highlighted in its phrase (default); phrases: no highlight"),
  position: z.enum(["bottom", "middle", "top"]).optional().describe("Default bottom, clear of the platforms' buttons"),
  size: z.number().positive().optional().describe("Scale, default 1"),
  uppercase: z.boolean().optional().describe("Default: as the look sets its big type (fonts.caps), capitals unless it says otherwise"),
  source: z
    .enum(["narration", "footage", "both"])
    .optional()
    .describe("Whose words: the narration's, what's said on camera in the footage (from its transcripts), or both; default the narration when there is any, else the footage"),
});
export type Captions = z.infer<typeof Captions>;

// ---------------------------------------------------------------------------------------------------------------
// Tracks and shots
// ---------------------------------------------------------------------------------------------------------------

export const Track = z.object({
  id: z.string(),
  kind: z.enum(["picture", "overlay", "text", "audio", "sfx"]),
  label: z.string(),
  muted: z.boolean().optional().describe("The sound of its clips is off"),
  hidden: z.boolean().optional().describe("Its shots aren't drawn (their sound still plays unless muted)"),
  locked: z.boolean().optional().describe("Its shots can't be edited by hand, as if each were locked"),
  gain: z.number().min(0).max(4).optional().describe("How loud its clips play, times their own volume; default 1"),
});
export type Track = z.infer<typeof Track>;

/** How loud a part of the mix plays, or whether it's off. */
export const Level = z.object({
  gain: z.number().min(0).max(4).optional().describe("1 as it is; 0.5 is about 6 dB quieter"),
  muted: z.boolean().optional(),
});
export type Level = z.infer<typeof Level>;
export const Mix = z.object({ voice: Level.optional(), music: Level.optional(), sfx: Level.optional() });
export type Mix = z.infer<typeof Mix>;

export const Reframe = z.object({
  x: z.number().min(0).max(1).describe("Focus point, 0..1 across the source"),
  y: z.number().min(0).max(1),
  zoom: z.number().positive().default(1),
  follow: z.string().optional().describe("Subject id on the asset: the focus point follows it (x, y are where it is when it isn't found)"),
});
export type Reframe = z.infer<typeof Reframe>;

export const AudioRefRole = z.enum(["voice", "music", "dialogue", "ambience"]);
export type AudioRefRole = z.infer<typeof AudioRefRole>;

export const EXTEND_MODES = ["carry-on", "break-hold", "new-beat", "camera-move", "dialogue-carry", "ending"] as const;
export type ExtendMode = (typeof EXTEND_MODES)[number];

/**
 * Additional multimodal reference videos sent alongside reference pictures and an optional camera blockout
 * (Seedance 2.5, MAGI-2): a character's speaking two-panel Voicesheet (locks face + outfit + voice + acting),
 * a prop scale reference clip, or a raw clip stretch (such as a black-screen voice MP4 or extension tail).
 */
export const VideoRef = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("cast-video"),
    cast: z.string().describe("Cast id (or id/variant) whose speaking video character reference (`voiceSheet`) is attached"),
    asset: z.string().describe("Asset id of the speaking video reference clip"),
    from: z.number().min(0).optional(),
    to: z.number().min(0).optional(),
    label: z.string().optional(),
  }),
  z.object({
    kind: z.literal("prop-scale"),
    cast: z.string().describe("Prop cast id whose scale reference video (`scaleVideo`) is attached"),
    asset: z.string().describe("Asset id of the prop scale reference clip"),
    from: z.number().min(0).optional(),
    to: z.number().min(0).optional(),
    label: z.string().optional(),
  }),
  z.object({
    kind: z.literal("set-tour"),
    cast: z.string().describe("Set cast id (or id/variant) whose walkthrough video reference (`tour`) is attached"),
    asset: z.string().describe("Asset id of the empty-set walkthrough video clip"),
    from: z.number().min(0).optional(),
    to: z.number().min(0).optional(),
    label: z.string().optional(),
  }),
  z.object({
    kind: z.literal("clip"),
    asset: z.string().describe("Asset id of a reference video clip"),
    from: z.number().min(0).optional(),
    to: z.number().min(0).optional(),
    keepAudio: z.boolean().optional().describe("Preserve the reference clip's audio track (default true for voice/reangle/extend refs)"),
    role: z.enum(["reference", "extend", "voice-video", "reangle"]).optional(),
    label: z.string().optional(),
  }),
]);
export type VideoRef = z.infer<typeof VideoRef>;

/** Structured model-aware preflight warning or error surfaced before generating a take. */
export const PromptLint = z.object({
  id: z.string(),
  severity: z.enum(["error", "warn"]),
  message: z.string(),
  detail: z.string().optional(),
});
export type PromptLint = z.infer<typeof PromptLint>;

/**
 * Reference audio sent to a multimodal video model (MAGI-2, Seedance 2.5, Wan 3.0, MiniMax H3 on Runway):
 * - `music`: the cut's music track over `[from, to]` (seconds in the cut) for beat-synced motion;
 * - `speech`: the cut's voiced lines over `[from, to]` (seconds in the cut) for scene acting/lip-sync with refs or blockouts;
 * - `voice`: a cast member's voice timbre sample (`asset` slice `[from, to]` in seconds of that asset);
 * - `asset`: any audio or video asset slice `[from, to]` in seconds of that asset, with an optional `role`.
 */
export const AudioRef = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("music"),
    from: z.number().min(0),
    to: z.number().min(0),
    label: z.string().optional(),
  }),
  z.object({
    kind: z.literal("speech"),
    lines: z.array(z.string()),
    from: z.number().min(0),
    to: z.number().min(0),
    label: z.string().optional(),
  }),
  z.object({
    kind: z.literal("voice"),
    cast: z.string(),
    asset: z.string(),
    from: z.number().min(0),
    to: z.number().min(0),
    label: z.string().optional(),
  }),
  z.object({
    kind: z.literal("asset"),
    asset: z.string(),
    from: z.number().min(0),
    to: z.number().min(0),
    role: AudioRefRole.optional(),
    label: z.string().optional(),
  }),
]);
export type AudioRef = z.infer<typeof AudioRef>;

export const EASES = ["linear", "in", "out", "in-out", "hold"] as const;

/**
 * A shot's values at one moment of it (`t` seconds into the shot): how big, where, turned, how opaque, how loud.
 * Between keys each value eases from one to the next (`ease` on the earlier key; hold keeps it until the next key).
 * A value only some keys give moves between those keys. One key is a value that stays put.
 */
export const Key = z.object({
  t: z.number().min(0).describe("Seconds into the shot"),
  ease: z.enum(EASES).optional().describe("How it gets from this key to the next; default in-out"),
  scale: z.number().positive().optional().describe("1 as placed"),
  x: z.number().optional().describe("Shift across, as a fraction of the frame's width"),
  y: z.number().optional().describe("Shift down, as a fraction of the frame's height"),
  rotate: z.number().optional().describe("Degrees"),
  opacity: z.number().min(0).max(1).optional(),
  volume: z.number().min(0).max(4).optional().describe("Times the clip's own volume"),
});
export type Key = z.infer<typeof Key>;
export const KEYED = ["scale", "x", "y", "rotate", "opacity", "volume"] as const;
export type Keyed = (typeof KEYED)[number];

export const BLENDS = ["normal", "screen", "multiply", "overlay", "lighten", "darken", "add", "difference"] as const;

/**
 * Where a shot sits in the frame and how it mixes with what's under it: a box (picture in picture), its opacity and
 * blend, rounded corners, a mask, and a colour keyed out (a green screen).
 */
export const Layout = z.object({
  box: Rect.optional().describe("Its place in the frame, 0..1 from the top left; default all of it"),
  opacity: z.number().min(0).max(1).optional(),
  blend: z.enum(BLENDS).optional().describe("How it mixes with what's under it; add is screen's brighter cousin"),
  radius: z.number().min(0).max(0.5).optional().describe("Rounded corners, as a fraction of the box's shorter side"),
  mask: z
    .object({
      shape: z.enum(["rect", "ellipse"]),
      box: Rect.describe("Within the shot's box, 0..1"),
      feather: z.number().min(0).max(0.5).optional().describe("How soft its edge is, as a fraction of the box"),
      invert: z.boolean().optional().describe("Shows what's outside it instead"),
    })
    .optional(),
  key: z
    .object({
      color: z.enum(["green", "blue"]).describe("The screen's colour"),
      strength: z.number().min(0).max(1).optional().describe("How much of the screen goes; default 0.5"),
      spill: z.number().min(0).max(1).optional().describe("How much of its colour is taken off what's left (green fringes); default 0.5"),
    })
    .optional()
    .describe("A green or blue screen keyed out"),
});
export type Layout = z.infer<typeof Layout>;

/** Where the picture is at one end of a shot: zoomed, nudged across the frame, turned. */
const Pose = z.object({
  scale: z.number().positive().optional().describe("1 fills the frame"),
  x: z.number().optional().describe("Shift across, as a fraction of the frame's width (0.1 = a tenth to the right)"),
  y: z.number().optional().describe("Shift down, as a fraction of the frame's height"),
  rotate: z.number().optional().describe("Degrees"),
});
export const Motion = z.object({
  from: Pose.optional(),
  to: Pose.optional(),
  ease: z.enum(["linear", "in", "out", "in-out"]).optional().describe("Default in-out"),
});
export type Motion = z.infer<typeof Motion>;

export const ClipEffect = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("blur"),
    subject: z.string().describe("Subject id on the clip's asset"),
    amount: z.number().min(0).max(1).optional().describe("0..1, default 0.6"),
    shape: z.enum(["ellipse", "box"]).optional(),
  }),
  z.object({
    kind: z.literal("label"),
    subject: z.string(),
    text: z.string().describe("A name tag that follows the subject"),
    place: z.enum(["above", "below"]).optional(),
  }),
  z.object({
    kind: z.literal("spotlight"),
    subject: z.string(),
    amount: z.number().min(0).max(1).optional().describe("How dark the rest gets, default 0.55"),
  }),
]);
export type ClipEffect = z.infer<typeof ClipEffect>;

export const ShotContent = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("placeholder"), description: z.string() }),
  z.object({
    kind: z.literal("clip"),
    asset: z.string(),
    in: z.number().optional().describe("Seconds into the source; ignored when sync is set"),
    sync: z
      .object({ moment: z.union([z.string(), z.number()]).describe("Moment id or source seconds"), at: Anchor })
      .optional()
      .describe("Slides the clip so this moment plays at the anchor, e.g. the jump on the drop"),
    speed: z.number().positive().optional(),
    preservePitch: z.boolean().optional().describe("Keep original voice pitch when changing speed"),
    pitch: z.number().min(-12).max(12).optional().describe("Pitch shift in semitones (-12..12)"),
    reframe: z.record(z.string(), Reframe).optional().describe("Per format id"),
    look: z.string().optional().describe("mono, dim, blur, mono-dim, warm, cool or faded"),
    volume: z.number().optional(),
    fadeIn: z.number().min(0).optional().describe("Seconds its sound fades up over at the start of the shot"),
    fadeOut: z.number().min(0).optional().describe("Seconds its sound fades away over at the end of the shot"),
    grade: Grade.optional().describe("Its own grade, on top of the look's: to match it to the shots around it"),
    ramp: z
      .object({ to: z.number().positive().describe("The speed it ends at"), ease: z.enum(["linear", "in", "out", "in-out"]).optional() })
      .optional()
      .describe("Speed changing through the shot, from `speed` (default 1) to `to`: slowing into a moment, or speeding out of one"),
    freeze: z.boolean().optional().describe("Holds the frame at `in` for the whole shot"),
    lead: z.number().min(0).optional().describe("Seconds its sound starts before its picture (a J-cut)"),
    trail: z.number().min(0).optional().describe("Seconds its sound goes on after its picture (an L-cut)"),
    version: z
      .string()
      .optional()
      .describe("A version of the clip to show instead: an asset whose version.of is this clip (restored, or made again). It shows over the stretch it covers; the sound stays the clip's own"),
    effects: z.array(ClipEffect).optional().describe("Drawn on the clip and following a subject: blur a face, a name tag, a spotlight"),
    motion: Motion.optional().describe("Moves the picture through the shot: a push in, a pull out, a pan, a tilt. Photos without it get a slow push in"),
  }),
  z.object({
    kind: z.literal("generated"),
    prompt: z.string(),
    clipPrompt: z.string().optional().describe("What its clips are told: what moves, and how the camera does. `prompt` says what's in the frame, and stands in until there's one of these"),
    take: z.string().optional().describe("Asset id of the chosen take"),
    takes: z.array(z.string()).optional(),
    provider: z.string().optional(),
    model: z.string().optional(),
    refs: z.array(z.string()).optional(),
    cast: z.array(z.string()).optional().describe("Cast and sets in it beyond the ones its prompt names (@cat): cat, or cat/heist for a variant"),
    start: z.string().optional().describe("Asset id of the picture a video take starts from (usually the shot's board)"),
    end: z.string().optional().describe("Asset id of the picture a video take ends on"),
    drive: z
      .object({
        asset: z.string().describe("The clip to follow: someone acting the shot out, or the original footage"),
        from: z.number().min(0).describe("The second of the clip it starts at"),
        to: z.number().optional().describe("The second it ends at; default the shot's length after `from`"),
      })
      .optional()
      .describe("For video takes that copy movement: the people in the start picture move as the people in this stretch of a clip do (SCAIL-2)"),
    camera: z
      .union([
        z.object({
          blockout: z.literal(true).describe("Follows this shot's own 3D camera blockout (shot.blockout)"),
          mode: z.enum(["video", "sheet"]).optional().describe("video: reference video clip (Seedance 2.5); sheet: 4×4 16-frame storyboard contact sheet sent as a reference image"),
          snapshot: z.string().optional().describe("Content-addressed rendered snapshot file relative to the project folder (made/blockouts/<hash>.mp4 or .jpg)"),
          snapshotKind: z.enum(["video", "image"]).optional(),
        }),
        z.object({
          cut: z.string().describe("Legacy: the cut the blockout is in: coded shots that draw a grey set, a stand-in for each person and the camera's move"),
          shots: z.array(z.string()).optional().describe("From the first of these shots of that cut to the last; default the whole cut"),
          mode: z.enum(["video", "sheet"]).optional().describe("video: reference video clip (Seedance 2.5); sheet: 4×4 16-frame storyboard contact sheet sent as a reference image"),
          snapshot: z.string().optional().describe("Content-addressed rendered snapshot file relative to the project folder"),
          snapshotKind: z.enum(["video", "image"]).optional(),
        }),
        z.object({
          asset: z.string().describe("A clip whose camera to keep"),
          from: z.number().min(0).describe("The second of the clip it starts at"),
          to: z.number().optional().describe("The second it ends at; default the shot's length after `from`"),
        }),
      ])
      .optional()
      .describe("For video takes that keep another clip's camera (its move, its framing, where its cuts fall): this shot's blockout, a legacy blockout cut, or a stretch of a clip. The next take keeps it again"),
    speech: z
      .object({
        lines: z.array(z.string()).optional().describe("Voice lines of the cut it says, as they're heard while the shot plays; default every line heard then"),
        asset: z.string().optional().describe("Or a file whose sound it says: a recording, or the original footage"),
        from: z.number().min(0).optional().describe("With asset: the second of the file it starts at"),
        to: z.number().optional().describe("With asset: the second it ends at; default the shot's length after `from`"),
      })
      .optional()
      .describe("For video takes that lip-sync: the start picture is made to say this, or the mouths in the clip the shot showed are changed to. The take comes in silent; the line plays from the cut's voice"),
    audioRefs: z
      .array(AudioRef)
      .optional()
      .describe("Reference audio sent to multimodal video models (MAGI-2, Seedance 2.5, Wan 3.0, MiniMax H3 on Runway): music beat, voiced lines, character voice timbre, or an audio clip"),
    videoRefs: z
      .array(VideoRef)
      .optional()
      .describe("Additional multimodal reference videos (speaking character voiceSheets, prop scale references, or voice/extension clips)"),
    extend: z
      .object({
        asset: z.string().describe("Prior video asset being seamlessly extended"),
        from: z.number().min(0).optional(),
        to: z.number().min(0).optional(),
        mode: z.enum(EXTEND_MODES).optional().describe("Extension archetype: carry-on, break-hold, new-beat, camera-move, dialogue-carry, or ending"),
      })
      .optional()
      .describe("When set, this generated shot continues seamlessly from the final frame and trailing momentum of another clip"),
    multiShot: z.boolean().optional().describe("True when intentionally generating a multi-shot 12–30s sequence (skips 'one continuous shot' guards so cuts can be mined with split_at_cuts)"),
    in: z.number().optional().describe("Seconds into the take: takes are made a little longer than the shot, so it can be retimed"),
    reframe: z.record(z.string(), Reframe).optional().describe("Per format id, as for a clip: where the take sits in a format of another shape"),
    effects: z.array(ClipEffect).optional().describe("As for a clip, following a subject found on the take"),
    motion: Motion.optional().describe("As for a clip: a push in, a pull out, a pan, a tilt"),
    grade: Grade.optional().describe("As for a clip: its own grade on top of the look's"),
  }),
  z.object({
    kind: z.literal("coded"),
    brandFields: z.array(z.string()).optional().describe("Editable props captured on insertion from a brand kit. The shot keeps its own values."),
    component: z
      .string()
      .describe("A scene written for this project, file#export relative to the project's code folder (scenes/Hook.tsx#Hook), or a ready-made one: kit:Slam, kit:Split, kit:Callouts…"),
    props: z.record(z.string(), z.unknown()).optional(),
    grade: Grade.optional().describe("Optional per-shot grade for 3D/CG coded scenes to match adjacent footage (never auto-inherits look.grade unless set)"),
  }),
  z.object({ kind: z.literal("text"), text: z.string(), style: z.string().optional().describe("title-bold, title-huge (big enough to tuck behind a cut-out) or handwritten") }),
]);
export type ShotContent = z.infer<typeof ShotContent>;
export type ShotKind = ShotContent["kind"];

/**
 * A shot's picture, when it has one: the asset it shows (a clip's footage, a generated shot's chosen take) and how it
 * sits in the frame. Clips and generated shots are framed, followed and moved the same way.
 */
export function pictureOf(c: ShotContent): { asset?: string; reframe?: Record<string, Reframe>; effects?: ClipEffect[]; motion?: Motion } | undefined {
  if (c.kind === "clip") return { asset: c.asset, reframe: c.reframe, effects: c.effects, motion: c.motion };
  if (c.kind === "generated") return { asset: c.take, reframe: c.reframe, effects: c.effects, motion: c.motion };
  return undefined;
}

export const FIDELITY = ["idea", "board", "rough", "final"] as const;
export const Fidelity = z.enum(FIDELITY).describe("How far along this one shot is, independent of the rest");
export type Fidelity = z.infer<typeof Fidelity>;

export const Knob = z.object({
  value: z.union([z.number(), z.string(), z.boolean()]),
  min: z.number().optional(),
  max: z.number().optional(),
  step: z.number().optional(),
  label: z.string().optional(),
});
export type Knob = z.infer<typeof Knob>;

export const BlockoutBeat = z.object({
  id: z.string(),
  label: z.string().optional(),
  duration: z.number().positive(),
  component: z.string().describe('A ready-made 3D camera blockout ("kit:Previs") or a custom coded scene (scenes/Orbit.tsx#Orbit)'),
  props: z.record(z.string(), z.unknown()).optional(),
});
export type BlockoutBeat = z.infer<typeof BlockoutBeat>;

/**
 * A 3D camera blockout attached directly to a shot (1:1): one or more coded beats that draw a coarse grey set,
 * striped stand-ins and exact camera moves/cuts. Rendered and snapshotted when a video take is generated from it.
 */
export const Blockout = z.object({
  beats: z.array(BlockoutBeat).min(1),
  mode: z.enum(["video", "sheet"]).optional().describe("video: reference video clip (Seedance 2.5); sheet: 4×4 16-frame contact sheet sent as a reference image"),
  note: z.string().optional().describe("Short summary of what the camera move and staging do"),
});
export type Blockout = z.infer<typeof Blockout>;

export const Shot = z.object({
  id: z.string(),
  track: z.string(),
  label: z.string().optional(),
  intent: z.string().optional().describe("What the shot is for; the brief for anyone building it"),
  start: Anchor.optional().describe("Default: the previous shot's end on this track, else 0"),
  end: Anchor.optional().describe("Default: start + duration, else the next shot's start, else the end of the cut"),
  duration: z.number().positive().optional(),
  content: ShotContent,
  blockout: Blockout.optional().describe("3D camera blockout owned by this shot, used to direct camera moves and cuts without creating a separate cut"),
  fidelity: Fidelity,
  transition: z
    .object({
      kind: z.string().describe("How it comes in: pop, fade, slide-up, zoom, whip, flash, wipe, glitch, blur, slam (with a shake), or one that moves both shots: dissolve (the shot before carries on under it as it fades in, and their sounds cross), push (the two travel together), through (the camera flies through the shot before into this one), expand (this one grows out of a box in the shot before, such as a device's screen)"),
      duration: z.number().optional().describe("Seconds, default 0.35 (dissolve 0.5, push 0.8, through 0.9, expand 1)"),
      direction: z.enum(["left", "right", "up", "down"]).optional().describe("push: the way both shots travel; default left"),
      focus: z.object({ x: z.number(), y: z.number() }).optional().describe("through: the point flown into, 0..1 of the frame; default its middle"),
      from: z
        .union([z.literal("screen"), z.object({ x: z.number(), y: z.number(), w: z.number().positive(), h: z.number().positive(), radius: z.number().nonnegative().optional().describe("Corner radius, 0..1 of the frame's short side") })])
        .optional()
        .describe('expand: the box in the shot before that this one grows from, 0..1 of the frame, or "screen" for the display of the kit:Device it follows (the default after one; elsewhere a card mid-frame)'),
    })
    .optional(),
  captions: z.boolean().optional().describe("false hides the narration captions while this shot plays (when it already shows the same words)"),
  keys: z.array(Key).optional().describe("Its values over time: scale, position, rotation, opacity, volume"),
  layout: Layout.optional(),
  knobs: z.record(z.string(), Knob).optional().describe("Named values the UI exposes as controls"),
  only: z.array(z.string()).optional(),
  locked: z.boolean().optional(),
});
export type Shot = z.infer<typeof Shot>;

export const Marker = z.object({ id: z.string(), label: z.string(), at: Anchor });
export type Marker = z.infer<typeof Marker>;

// ---------------------------------------------------------------------------------------------------------------
// Notes
// ---------------------------------------------------------------------------------------------------------------

export const NoteTarget = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("project") }),
  z.object({
    kind: z.literal("shot"),
    shot: z.string(),
    also: z.array(z.string()).optional().describe("More shots the note is on, when it was left on several at once; all of them in the order they play"),
  }),
  z.object({ kind: z.literal("line"), line: z.string() }),
  z.object({ kind: z.literal("word"), line: z.string(), word: z.string(), nth: z.number().int().optional() }),
  z.object({ kind: z.literal("asset"), asset: z.string() }),
  z.object({ kind: z.literal("cue"), cue: z.string() }),
  z.object({ kind: z.literal("section"), section: z.string() }),
  z.object({ kind: z.literal("time"), t: z.number() }),
  z.object({ kind: z.literal("range"), from: z.number(), to: z.number() }).describe("A stretch of the cut, in seconds"),
]);
export type NoteTarget = z.infer<typeof NoteTarget>;
/** The shots a note is on: its shot and, for a note on several, the others. */
export const noteShots = (t: NoteTarget): string[] => (t.kind === "shot" ? [t.shot, ...(t.also ?? [])] : []);
/** A note on these shots, in the order given; none for no shots. */
export const onShots = ([shot, ...also]: string[]): NoteTarget | undefined =>
  shot === undefined ? undefined : also.length ? { kind: "shot", shot, also } : { kind: "shot", shot };

export const NOTE_STATUSES = ["open", "queued", "working", "done", "dismissed"] as const;
export const Note = z.object({
  id: z.string(),
  text: z.string(),
  status: z.enum(NOTE_STATUSES).describe("open: still drafting; queued: in the next batch; working: agent has it"),
  target: NoteTarget,
  at: z.number().optional().describe("Playhead (s) when the note was made"),
  region: Rect.optional().describe("Normalised area of the frame the note points at"),
  format: z.string().optional(),
  stage: StageId.optional(),
  author: z.enum(["you", "agent", "reviewer"]),
  by: z.string().optional().describe("Who wrote it, when a reviewer did (their name as they gave it)"),
  /** The reviewed revision and a deduplication fingerprint. The private review URL stays off the project file. */
  review: z.object({ number: z.number().int().positive(), source: z.string(), approved: z.boolean().optional() }).optional(),
  createdAt: z.string(),
  reply: z.string().optional(),
  batch: z.string().optional(),
});
export type Note = z.infer<typeof Note>;
export type NoteStatus = Note["status"];

// ---------------------------------------------------------------------------------------------------------------
// Cuts and the project
// ---------------------------------------------------------------------------------------------------------------

/** Everything that differs between versions of the video. */
const cutBody = {
  recipe: z.string().describe("Which recipe skill drives this cut, e.g. montage, narrated, cinematic"),
  spec: CutSpec.default({}),
  formats: z.array(Format).min(1),
  stages: z.record(StageId, StageState),
  spine: Spine,
  voice: Voice.optional(),
  music: Music.optional(),
  captions: Captions.optional().describe("Narration as words on screen; present means on"),
  sfx: z.array(SfxCue).optional(),
  mix: Mix.optional().describe("Levels for the narration, the music and the sound effects, beside each track's own"),
  tracks: z.array(Track),
  shots: z.array(Shot),
  markers: z.array(Marker).optional(),
  notes: z.array(Note),
  end: Anchor.optional().describe("Default: voice tail after the last line, else the last music cue, else the last shot"),
};

export const Cut = z.object({ id: z.string(), name: z.string(), origin: Origin.optional(), ...cutBody });
export type Cut = z.infer<typeof Cut>;

/** A cut snapshot without review notes. Slots are the shot ids whose media or text can be replaced. */
export const CutTemplate = z.object({ id: z.string(), name: z.string(), source: Cut, slots: z.array(z.string()).min(1) });
export type CutTemplate = z.infer<typeof CutTemplate>;

const Stretch = z.object({ asset: z.string(), from: z.number(), to: z.number() });

/**
 * Pictures or a clip an option would make, checked when the agent handed off: the request as it asked for it (`ask`,
 * generate's arguments) and everything that would go to the model, so the person can look at each picture, the
 * blockout and the words before anything is paid for. Picking the option starts that very request; `started` is the
 * jobs it started, so it isn't started twice.
 */
export const PlannedTake = z.object({
  ask: z.record(z.string(), z.unknown()).describe("The request as the agent asked for it: generate's arguments"),
  op: z.enum(["image", "video"]),
  cut: z.string(),
  shot: z.string().optional(),
  sheet: z.string().optional(),
  model: z.string(),
  label: z.string().describe("The model, for people: Seedance 2.5"),
  where: z.string().describe("Where it runs, for people: Tein, fal, ChatGPT plan"),
  usd: z.number().optional().describe("What all its takes cost, about; none when it's free there"),
  count: z.number().int().positive(),
  seconds: z.number().optional(),
  aspect: z.string().optional(),
  pictures: z
    .array(
      z.object({
        asset: z.string(),
        as: z.enum(["start", "end", "ref"]),
        role: z.string().optional().describe("What this reference contributes (face-sheet, portrait, outfit, composite, sheet…)"),
        composite: z
          .object({
            face: z.string(),
            outfit: z.string(),
            mode: z.enum(["portrait-outfit", "face360-outfit"]),
          })
          .optional()
          .describe("When set, the engine procedurally composites face + outfit onto one neutral-gray sheet before sending"),
      }),
    )
    .describe("Every picture that goes with it, in the order the model gets them: what it starts from, ends on, and its references"),
  camera: z
    .union([
      z.object({
        blockout: z.literal(true),
        shot: z.string(),
        cut: z.string(),
        from: z.number(),
        to: z.number(),
        mode: z.enum(["video", "sheet"]).optional(),
        snapshot: z.string().optional(),
        snapshotKind: z.enum(["video", "image"]).optional(),
      }),
      z.object({
        cut: z.string(),
        format: z.string(),
        from: z.number(),
        to: z.number(),
        shots: z.array(z.string()).optional(),
        mode: z.enum(["video", "sheet"]).optional(),
        snapshot: z.string().optional(),
        snapshotKind: z.enum(["video", "image"]).optional(),
      }),
      Stretch,
    ])
    .optional()
    .describe("The blockout (a shot's blockout or legacy cut stretch, rendered when it's made) or clip whose camera it keeps"),
  drive: Stretch.optional().describe("The stretch of a clip whose movement it copies"),
  clip: Stretch.optional().describe("The stretch of a clip whose mouths it changes"),
  speech: z.union([z.object({ lines: z.array(z.string()), from: z.number(), to: z.number() }), Stretch]).optional(),
  audioRefs: z.array(AudioRef).optional().describe("Reference audio sent with the take (music slice, voiced lines, character voice timbre, or an audio clip)"),
  videoRefs: z.array(VideoRef).optional().describe("Additional reference videos sent with the take (speaking character voiceSheets, prop scale clips, voice MP4s)"),
  extend: z
    .object({ asset: z.string(), from: z.number().optional(), to: z.number().optional(), mode: z.enum(EXTEND_MODES).optional() })
    .optional(),
  fromDraft: z.string().optional().describe("Asset id of the 480p draft take finalized at 1080p without re-rolling"),
  lint: z.array(PromptLint).optional().describe("Model-aware preflight warnings/errors checked before spending"),
  told: z.string().describe("The words as the service gets them, with what the engine adds about the pictures, the blockout and the reference audio"),
  started: z.array(z.string()).optional().describe("The jobs picking it started"),
});
export type PlannedTake = z.infer<typeof PlannedTake>;

/**
 * What the agent needs from the person when it hands the turn over: a pick between a few directions, a look at a cut,
 * or something only they can provide (a song, more footage).
 */
const ChooseOption = z.object({
  id: z.string(),
  label: z.string().describe("A few words, e.g. Sweet family recap · 45s"),
  detail: z.string().optional().describe("One or two sentences on what it would be"),
  asset: z.string().optional().describe("An asset that shows the idea"),
  assets: z.array(z.string()).max(6).optional().describe("Key frames that sketch it, in order, like a storyboard"),
  image: z.string().optional().describe("A picture made for the option (a look's preview from preview_looks), relative to the project folder"),
  cut: z.string().optional().describe("A cut that already shows the idea"),
  make: PlannedTake.optional().describe("Pictures or a clip that picking this starts, with everything that would be sent"),
});
export type ChooseOption = z.infer<typeof ChooseOption>;

/** A cast member the agent found in the Library, for the person to keep or not. */
const CastProposal = z.object({
  id: z.string().describe("The id it'd have in the cast (@cat); one that's already there gets these pictures added"),
  kind: z.enum(["character", "wardrobe", "place", "prop"]),
  name: z.string(),
  about: z.string().optional().describe("What it looks like, from the pictures"),
  assets: z.array(z.string()).min(1).describe("The photos and clips it's in, the clearest first"),
});
export type CastProposal = z.infer<typeof CastProposal>;

export const HandOff = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("choose"),
    message: z.string().describe("The question, in a sentence"),
    options: z.array(ChooseOption).min(2).max(6),
    multiple: z.boolean().optional().describe("The person may pick more than one (each becomes its own cut)"),
    questions: z
      .array(
        z.object({
          id: z.string(),
          message: z.string(),
          options: z.array(ChooseOption).min(2).max(6),
          multiple: z.boolean().optional(),
        }),
      )
      .max(2)
      .optional()
      .describe("More questions on the same card, answered together: the look to go with the directions, say"),
  }),
  z.object({
    kind: z.literal("review"),
    message: z.string(),
    cut: z.string().optional().describe("The cut to watch; default the one on screen"),
    shot: z.string().optional().describe("Optional shot to focus on (e.g. reviewing a shot's 3D blockout)"),
    blockout: z.boolean().optional().describe("True when reviewing a shot's blockout in place without switching cuts"),
  }),
  z.object({
    kind: z.literal("cast"),
    message: z.string(),
    proposals: z.array(CastProposal).min(1).max(12).describe("Who and what recurs in the Library, each with the pictures it's in; the ones the person keeps join the cast"),
  }),
  z.object({
    kind: z.literal("provide"),
    message: z.string(),
    need: z
      .enum(["song", "footage", "text", "chrome", "cast", "voice"])
      .describe("chrome: the person's own signed-in Chrome, which they let the agent use with one click; cast: pictures of someone or somewhere only they have; voice: an 8s phonetic pangram voice sample for a character"),
  }),
]);
export type HandOff = z.infer<typeof HandOff>;

/** Whose move it is. The agent's turn runs until it hands off; then it's the person's until they answer. */
export const Turn = z.object({
  who: z.enum(["agent", "you"]),
  since: z.string(),
  ask: HandOff.optional().describe("What the agent asked for, when it's the person's turn"),
  cut: z.string().optional().describe("The cut the turn is about"),
  before: z.string().optional().describe("Snapshot of the project from when the agent's turn began, for undoing it"),
  changes: z.array(z.string()).optional().describe("What the agent's last turn changed, in a few short lines"),
  session: z
    .object({ agent: z.string(), id: z.string() })
    .optional()
    .describe("The hosted agent session that took the turn, so the studio can reopen that conversation (after a restart, say)"),
});
export type Turn = z.infer<typeof Turn>;

/** How headwear or face-mounted costume pieces are carried between a character's face sheet and outfit sheet. */
export const HEADWEAR_MODES = ["none", "ghost", "face"] as const;
export const HeadwearMode = z.enum(HEADWEAR_MODES);
export type HeadwearMode = z.infer<typeof HeadwearMode>;

/** How a headless outfit sheet terminates at the neckline: hollow-collar (crew/jacket/hood) vs clean horizontal neck-cut (strapless/camisole/plunge). */
export const HEADLESS_CUT_MODES = ["hollow-collar", "neck-cut"] as const;
export const HeadlessCutMode = z.enum(HEADLESS_CUT_MODES);
export type HeadlessCutMode = z.infer<typeof HeadlessCutMode>;

/** Compass direction a set camera view faces (in 3D stage space: north = -Z, east = +X, south = +Z, west = -X). */
export const SET_FACINGS = [
  "north",
  "north-east",
  "east",
  "south-east",
  "south",
  "south-west",
  "west",
  "north-west",
  "overhead",
  "custom",
] as const;
export const SetFacing = z.enum(SET_FACINGS);
export type SetFacing = z.infer<typeof SetFacing>;

/** Where the dominant key light sits relative to the camera for a given set view. */
export const SET_LIGHT_SIDES = ["left", "right", "front", "back", "overhead", "even"] as const;
export const SetLightSide = z.enum(SET_LIGHT_SIDES);
export type SetLightSide = z.infer<typeof SetLightSide>;

/** Perimeter walls of a parametric 3D room stage. */
export const SET_WALL_SIDES = ["north", "east", "south", "west"] as const;
export const SetWallSide = z.enum(SET_WALL_SIDES);
export type SetWallSide = z.infer<typeof SetWallSide>;

/** How a set variant (`@office/night` vs `@office/modern`) derives from the base set: pixel-locked relighting vs full architectural-shell era/decor redress. */
export const SET_VARIANT_MODES = ["relight", "redress"] as const;
export const SetVariantMode = z.enum(SET_VARIANT_MODES);
export type SetVariantMode = z.infer<typeof SetVariantMode>;

/** Invariant architectural materials, per-wall landmarks, and primary light motivation for a set (`kind: "place"`). */
export const SetSpatial = z.object({
  surfaces: z.string().optional().describe("Architectural materials & palette shared across every angle (floor, walls, ceiling, trim)"),
  zones: z
    .object({
      north: z.string().optional(),
      east: z.string().optional(),
      south: z.string().optional(),
      west: z.string().optional(),
      center: z.string().optional(),
    })
    .optional()
    .describe("What sits on each wall or area so opposite and adjacent angles never contradict each other"),
  light: z.string().optional().describe("Primary light sources and direction, e.g. 'afternoon sun from north window; warm brass desk lamp'"),
});
export type SetSpatial = z.infer<typeof SetSpatial>;

/** An opening (window, door, archway) cut cleanly into one of the four perimeter walls of a 3D set stage. */
export const SetStageOpening = z.object({
  id: z.string(),
  kind: z.enum(["window", "door", "arch"]),
  wall: SetWallSide,
  at: z.number().describe("Position along the wall from room center in metres (+X on north/south walls, +Z on east/west walls)"),
  width: z.number().positive(),
  height: z.number().positive(),
  sill: z.number().min(0).optional().describe("Height from floor to bottom of opening in metres (0 for doors, ~0.85 for windows)"),
  label: z.string().optional(),
});
export type SetStageOpening = z.infer<typeof SetStageOpening>;

export const SET_STAGE_ITEM_KINDS = ["desk", "table", "chair", "sofa", "shelf", "bed", "cabinet", "screen", "lamp", "plant", "rug", "wall", "prop"] as const;
export const SetStageItemKind = z.enum(SET_STAGE_ITEM_KINDS);
export type SetStageItemKind = z.infer<typeof SetStageItemKind>;

/** A coarse 3D furniture or architectural block inside a set stage (desk, chair, bookshelf, monitor, lamp, rug…). */
export const SetStageItem = z.object({
  id: z.string(),
  label: z.string(),
  kind: SetStageItemKind.optional(),
  x: z.number().describe("Center X position on floor in metres (+X = east)"),
  z: z.number().describe("Center Z position on floor in metres (-Z = north, +Z = south)"),
  y: z.number().min(0).optional().describe("Bottom elevation off floor in metres (default 0; e.g. 0.75 for a monitor on a desk)"),
  w: z.number().positive().describe("Width along local X in metres"),
  h: z.number().positive().describe("Height along Y in metres"),
  d: z.number().positive().describe("Depth along local Z in metres"),
  rot: z.number().optional().describe("Yaw rotation around vertical Y axis in degrees"),
});
export type SetStageItem = z.infer<typeof SetStageItem>;

/** Primary light marker inside a 3D set stage used to light clay renders and auto-compute camera-relative lightSide. */
export const SetStageLight = z.object({
  id: z.string(),
  label: z.string().optional(),
  kind: z.enum(["window", "lamp", "overhead", "practical"]),
  pos: z.tuple([z.number(), z.number(), z.number()]).describe("Light position [x, y, z] in metres"),
  intensity: z.number().positive().optional().describe("Relative weight (default 1); strongest light sets camera-relative lightSide"),
});
export type SetStageLight = z.infer<typeof SetStageLight>;

/** Lightweight parametric 3D room geometry used for clay-guide rendering and automatic kit:Previs shot blockouts. */
export const SetStage = z.object({
  preset: z.string().optional().describe("Template id this stage started from, e.g. home-office, living-room, kitchen"),
  width: z.number().positive().describe("Interior width west-to-east (X) in metres"),
  depth: z.number().positive().describe("Interior depth north-to-south (Z) in metres"),
  height: z.number().positive().describe("Ceiling height (Y) in metres"),
  openTop: z.boolean().optional().describe("Omit ceiling slab for overhead/cutaway camera views (default true)"),
  openings: z.array(SetStageOpening).default([]),
  items: z.array(SetStageItem).default([]),
  lights: z.array(SetStageLight).optional(),
});
export type SetStage = z.infer<typeof SetStage>;

/** A 3D camera pin inside a set's parametric stage. */
export const SetCamera = z.object({
  pos: z.tuple([z.number(), z.number(), z.number()]).describe("Camera position [x, y, z] in metres (room center floor = [0,0,0], -Z north, +X east)"),
  target: z.tuple([z.number(), z.number(), z.number()]).describe("Camera look-at point [x, y, z] in metres"),
  lens: z.number().min(12).max(200).optional().describe("35mm-equivalent focal length in mm (default 35)"),
});
export type SetCamera = z.infer<typeof SetCamera>;

/** One named camera angle of a set (`@office:desk-reverse`), with its chosen plate, takes, facing, lightSide and optional 3D clay guide. */
export const SetView = z.object({
  id: z.string().describe("Short lowercase angle id used after a colon: @office:desk-reverse"),
  label: z.string().describe("Human-readable angle name, e.g. 'Reverse from desk toward door'"),
  anchor: z.boolean().optional().describe("True for the hero/master establishing angle that other views anchor onto"),
  about: z.string().optional().describe("Framing, foreground/background landmarks and composition notes for this angle"),
  facing: SetFacing.optional().describe("Compass direction this camera faces"),
  lightSide: SetLightSide.optional().describe("Where the primary key light sits relative to this camera (auto-computed when omitted)"),
  camera: SetCamera.optional().describe("Optional 3D camera pin inside this set's stage"),
  guide: z.string().optional().describe("Optional asset id of a rendered 3D clay/layout guide for this angle"),
  asset: z.string().optional().describe("Chosen image asset id for this angle"),
  takes: z.array(z.string()).optional().describe("Other generated or imported takes for this angle to choose between"),
});
export type SetView = z.infer<typeof SetView>;

/**
 * How a character's (or shared wardrobe's, or multi-angle set's) look is settled, step by step: raw face photos, a chosen portrait, an
 * optional 360° 6-panel bare face turnaround, wardrobe references + a headless (or ghost-mannequin) outfit turnaround
 * (or a link to a reusable `wardrobe` cast entry), an optional speaking two-panel video character reference (`voiceSheet`),
 * multi-angle set views (`views`, `cutaway`, `tour`), plus legacy combined sheets for backwards compatibility.
 * beatsheet packages these canonical ingredients procedurally to match each target model.
 */
const LookSteps = {
  faces: z
    .array(z.string())
    .optional()
    .describe("Photos the face is taken from, for its portraits and 360° face sheets. Default: the person's own photos, or for a variant the plain look's chosen portrait"),
  wardrobe: z
    .array(z.string())
    .optional()
    .describe("Reference pictures of what it wears in this look: a costume photo, or the clothes cropped from a photo of them (below the face); a variant without its own uses the plain one's"),
  portrait: z.string().optional().describe("The chosen portrait: head and shoulders facing the camera, to lock likeness before making sheets"),
  portraits: z.array(z.string()).optional().describe("The other portraits made for this look, to choose between"),
  faceSheet: z
    .string()
    .optional()
    .describe("The chosen 360° 6-panel face turnaround (3×2 grid: left profile, front, right profile / left 3/4, back, right 3/4) on neutral mid-gray"),
  faceSheets: z.array(z.string()).optional().describe("Other 360° face turnarounds made for this look"),
  outfit: z
    .string()
    .optional()
    .describe('Optional shared wardrobe cast id ("inquisitor-cloak", or "doublet/bloodied" for a variant) worn in this look instead of an inline outfit'),
  outfitSheet: z
    .string()
    .optional()
    .describe("The chosen headless (or ghost-mannequin) front + back outfit turnaround sheet on neutral mid-gray"),
  outfitSheets: z.array(z.string()).optional().describe("Other outfit turnarounds made for this look"),
  headwear: HeadwearMode
    .optional()
    .describe('How headwear or face-mounted costume pieces are handled: "none" (clean headless collar), "ghost" (hat/hood/helmet on outfit sheet over an empty gray void), or "face" (strapped beard/wimple/facial blood baked into this look\'s portrait and face sheet)'),
  headlessCut: HeadlessCutMode
    .optional()
    .describe('Neckline termination for outfit sheets: "hollow-collar" (default for crew/collared/hooded tops) or "neck-cut" (flat horizontal mannequin cut at base of throat for strapless, camisole, halter or deep plunge necklines)'),
  voiceSheet: z
    .string()
    .optional()
    .describe("Chosen two-panel Seedance 2.5 speaking video character reference locking face in motion, outfit, voice timbre and emotional acting range"),
  voiceSheets: z.array(z.string()).optional().describe("Other speaking video character references made for this look"),
  cutaway: z
    .string()
    .optional()
    .describe("For a set: chosen isometric open-top dollhouse cutaway / floorplan layout reference anchoring spatial continuity"),
  cutaways: z.array(z.string()).optional().describe("For a set: other dollhouse cutaway / floorplan takes"),
  views: z
    .array(SetView)
    .optional()
    .describe("For a set: named camera angles (@set:angle), each with its chosen plate, takes, facing, lightSide and optional 3D camera pin / clay guide"),
  tour: z
    .string()
    .optional()
    .describe("For a set: chosen empty-set walkthrough video reference clip for continuous 3D spatial grounding"),
  tours: z.array(z.string()).optional().describe("For a set: other empty-set walkthrough video takes"),
  sheet: z.string().optional().describe("Legacy or manual combined character sheet (face + front/back body in one image); used when separate face and outfit sheets aren't set"),
  sheets: z.array(z.string()).optional().describe("The other combined sheets made for this look"),
};

/** Link connecting a project's local copy of a cast member to its shared entry in the workspace library. */
export const CastLibraryLink = z.object({
  id: z.string().describe("Id of the shared entry in the workspace library"),
  version: z.string().describe("Content fingerprint of the library entry when this copy was last imported or synced"),
  syncedAt: z.string().optional().describe("ISO 8601 timestamp when this copy was last imported or synced with the library"),
});
export type CastLibraryLink = z.infer<typeof CastLibraryLink>;

/** A reusable scene definition. Timing, track and copy are assigned afresh on insertion. */
export const BrandGraphic = z.object({
  id: z.string().min(1),
  name: z.string().trim().min(1),
  component: z.string().min(1),
  props: z.record(z.string(), z.unknown()).optional(),
  knobs: z.record(z.string(), Knob).optional(),
  fields: z.array(z.string()).optional().describe("Which primitive props to expose in the inspector"),
  assets: z.array(z.string()).optional().describe("Asset ids used in props or required by this graphic"),
  duration: z.number().positive().optional(),
  captions: z.boolean().optional(),
});
export type BrandGraphic = z.infer<typeof BrandGraphic>;

/** A local copy of an optional shared identity. Photography and grading stay in the project's Look. */
export const Brand = Look.pick({ colors: true, fonts: true, fontFiles: true }).extend({
  id: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_-]*$/),
  name: z.string().trim().min(1),
  logos: z.object({
    primary: z.string().optional(),
    light: z.string().optional().describe("Light artwork for dark backgrounds"),
    dark: z.string().optional().describe("Dark artwork for light backgrounds"),
    mark: z.string().optional(),
  }).optional(),
  logoMode: z.enum(["primary", "mark", "none"]).optional(),
  direction: z.string().optional().describe("Art direction, layout, logo rules and things to avoid"),
  refs: z.array(z.string()).optional().describe("Visual reference asset ids"),
  motion: z.enum(["wipe", "rise", "cut", "fade"]).optional(),
  motif: z.enum(["contours", "plain", "grid"]).optional(),
  motionNote: z.string().optional(),
  sound: z.string().optional().describe("Signature audio asset for new openers and end cards"),
  graphics: z.array(BrandGraphic).optional(),
  library: CastLibraryLink.optional(),
});
export type Brand = z.infer<typeof Brand>;

/**
 * A character, shared wardrobe, place, prop or style that made shots keep the same from shot to shot: who or what it
 * is, in words that go into every prompt that names it (@cat), and pictures that models are given to match. Shared by
 * every cut.
 */
export const CastMember = z.object({
  id: z.string().describe("What prompts call it: @cat"),
  name: z.string(),
  kind: z.enum(["character", "wardrobe", "place", "prop", "style"]),
  nonHuman: z
    .boolean()
    .optional()
    .describe("For a character: true for pets, animals, robots, dragons or creatures that use a full-body turnaround sheet without a human face/wardrobe split"),
  masked: z
    .boolean()
    .optional()
    .describe("For a character: true for permanently masked, hooded, helmeted or generic troop figures whose face is never shown — uses a full-body turnaround sheet without a bare face sheet and never triggers real-person filters"),
  about: z
    .string()
    .optional()
    .describe("A short, specific description: orange tabby, white chest and paws, green eyes, a notch in the left ear. For a character, who they are (face, hair, build), the same in every look"),
  wears: z.string().optional().describe("For a character: what it wears in its plain look (a costume, a fake beard, a hat); a variant adds what's different"),
  ...LookSteps,
  seen: z
    .array(z.object({ asset: z.string(), subject: z.string().optional().describe("Which of the asset's subjects it is; default the whole picture") }))
    .optional()
    .describe("Where it is in the project's own media: the photos and clips it was made from"),
  heard: z
    .array(z.object({ asset: z.string(), speaker: z.string().describe("The speaker's label in the asset's transcript: speaker_0") }))
    .optional()
    .describe("Where they're heard: a speaker in a clip's transcript that is them"),
  images: z
    .array(z.string())
    .optional()
    .describe("Asset ids of the pictures models are given, in order, up to three; the first is the main one. A character that has a chosen sheet or portrait is given that instead"),
  kept: z.array(z.string()).optional().describe("Pictures made of it (or picked for it) that models aren't given"),
  variants: z
    .array(
      z.object({
        id: z.string(),
        about: z.string().describe("What's different in this look (outfit/state: wearing a tiny black eye mask, battle-tattered doublet)"),
        faceAbout: z
          .string()
          .optional()
          .describe("For a character variant: what changes on the face or hair in this look (e.g. stage blood on brow and cheek, bruised eye, wet hair) — used for this variant's portrait and 360° face sheet without pulling in wardrobe text"),
        setMode: SetVariantMode
          .optional()
          .describe('For a set variant: "relight" (default — keep walls, furniture & objects pixel-locked, change only lighting/time of day) or "redress" (keep only the room shell & camera geometry while replacing furniture, era, decor & lighting)'),
        images: z.array(z.string()).optional().describe("The pictures models are given for this look, in order; with none, the plain one's"),
        kept: z.array(z.string()).optional(),
        ...LookSteps,
      }),
    )
    .optional()
    .describe("The same one in another look (an outfit, a state, a time of day): @cat/heist"),
  voice: z.string().optional().describe("For a character: the voice that reads its lines"),
  voiceSample: z.string().optional().describe("For a character: an audio or video asset id used as their reference voice timbre"),
  voiceProfile: z.string().optional().describe("Voice identity description (register, texture, pace, accent) for Voice Design and dialogue prompts"),
  actingProfile: z.string().optional().describe("Physicality, stillness and emotional delivery range (2–3 personality adjectives + movement traits)"),
  height: z.string().optional().describe("Real-world height for consistent scale across shots, e.g. '178 cm' or '6\\'1\"'"),
  build: z.string().optional().describe("Physical build and proportion cues, e.g. 'lean athletic, broad shoulders'"),
  realSize: z.string().optional().describe("For a prop: exact size in cm and body-part scale comparison, e.g. '60cm, reaching from hand to elbow'"),
  scaleVideo: z.string().optional().describe("For a prop: chosen two-panel prop scale reference video clip"),
  scaleVideos: z.array(z.string()).optional().describe("For a prop: other prop scale reference videos made for this prop"),
  spatial: SetSpatial.optional().describe("For a set: invariant surfaces, per-wall/zone landmarks and primary light motivation shared across every angle"),
  stage: SetStage.optional().describe("For a set: optional parametric 3D room stage (walls, openings, furniture blocks, light markers) for exact clay-guide rendering and automatic kit:Previs blockouts"),
  style: z.string().optional().describe("For one drawn unlike the rest (a cartoon cat in a photographed street): the id of a style in the cast. Default the look's"),
  library: CastLibraryLink.optional().describe("Shared workspace library entry this copy was imported from or saved to, for optional push/pull sync"),
});
export type CastMember = z.infer<typeof CastMember>;

/** One reusable character, wardrobe, set, prop or style stored in the workspace-level shared library. */
export const LibraryEntry = CastMember.extend({
  version: z.string().describe("Content fingerprint of this library entry (metadata + media bytes), used to detect updates"),
  updatedAt: z.string().describe("ISO 8601 timestamp when this entry was last saved or updated"),
  fromProject: z
    .object({ id: z.string(), title: z.string().optional() })
    .optional()
    .describe("Project this entry was most recently saved from"),
  tags: z.array(z.string()).optional().describe("Optional tags for grouping entries in the shared library (e.g. series or universe name)"),
});
export type LibraryEntry = z.infer<typeof LibraryEntry>;

/** The workspace-level shared library file on disk (<workspace>/library/library.json). */
export const LibraryFile = z.object({
  schema: z.literal(LIBRARY_SCHEMA_VERSION),
  assets: z.array(Asset).default([]),
  cast: z.array(LibraryEntry).default([]),
});
export type LibraryFile = z.infer<typeof LibraryFile>;
export type LibraryFileInput = z.input<typeof LibraryFile>;

/** What every cut shares. */
const shared = {
  id: z.string(),
  title: z.string(),
  sources: z.array(Source).default([]),
  codeRoot: z.string().optional().describe("Folder coded shots' component paths are relative to; ~ allowed. Default the project folder"),
  look: Look.optional(),
  brand: Brand.optional(),
  brief: Brief,
  assets: z.array(Asset),
  cast: z.array(CastMember).optional().describe("Cast and sets: the characters, places, props and styles made shots keep"),
};

/** The file on disk. */
export const ProjectFile = z.object({ schema: z.literal(SCHEMA_VERSION), ...shared, cuts: z.array(Cut).min(1), templates: z.array(CutTemplate).optional(), turn: Turn.optional() });
export type ProjectFile = z.infer<typeof ProjectFile>;
export type ProjectFileInput = z.input<typeof ProjectFile>;

/**
 * One cut together with the project's shared material: what the resolver, the player, the renderer and edits work
 * on. `cut` says which cut it is; everything else reads like a single-cut project.
 */
export const Project = z.object({
  ...shared,
  cut: z.object({ id: z.string(), name: z.string(), origin: Origin.optional() }).default({ id: "main", name: "Main cut" }),
  ...cutBody,
});
export type Project = z.infer<typeof Project>;
export type ProjectInput = z.input<typeof Project>;
