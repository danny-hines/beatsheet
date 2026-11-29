/**
 * Speaking Video Character References (`make_voicesheet`, Joey's Voicesheet v1) & Silent Prop Scale References
 * (`make_prop_scale`).
 *
 * A Voice Sheet is a 5–15s speaking reference clip generated from a character's visual sheets + a black-screen 720p
 * H.264/AAC MP4 carrying their real or ElevenLabs v4 designed voice reading a phonetic pangram. Passing that finished
 * video clip via `videoRefs: [{ kind: "cast-video", cast }]` locks BOTH face-in-motion AND voice timbre on Seedance 2.5
 * and MAGI-2 — including on Tein where real people are allowed and dedicated audio inputs aren't!
 */
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { lookAssets, type CastMember } from "@beatsheet/schema";
import { wrapAudioAsBlackVideo } from "./audio.ts";
import { addAsset } from "./ingest.ts";
import { startMake, type MakeJob } from "./make.ts";
import { assetPath, projectDir } from "./paths.ts";
import { loadProject, updateFile } from "./store.ts";
import { speak } from "./voices.ts";

/** Classic Speech Accent Archive English pangram + Korean pangram covering full phoneme & mouth-shape range in ~8–10s. */
export const PHONETIC_PANGRAMS = {
  en: "Please call Stella. Ask her to bring these things with her from the store: six spoons of fresh snow peas, five thick slabs of blue cheese, and maybe a snack for her brother Bob.",
  ko: "다람쥐 헌 쳇바퀴에 타고파. 키스의 고유조건은 입술끼리 만나야 하고 특별한 기술은 필요치 않다.",
} as const;

export type VoiceSheetLang = keyof typeof PHONETIC_PANGRAMS;
export type VoicePersonality = "neutral" | "cool" | "warm" | "bratty" | "timid" | "aggressive";

export const PERSONALITY_CUES: Record<VoicePersonality, { tag: string; acting: string }> = {
  neutral: {
    tag: "",
    acting: "composed, natural conversational cadence, relaxed shoulders, subtle brow micro-expressions",
  },
  cool: {
    tag: "[calm, dry] ",
    acting: "low-energy composure, minimal brow movement, unhurried dry cadence, half-lidded steady gaze",
  },
  warm: {
    tag: "[warm, smiling] ",
    acting: "gentle eyes, natural soft smiles between clauses, open conversational posture, warm melodic rhythm",
  },
  bratty: {
    tag: "[smug, playful] ",
    acting: "sharp chin tilts, quick asymmetric smirks, lively eye rolls, brisk emphatic syllable stress",
  },
  timid: {
    tag: "[hesitant, soft] ",
    acting: "careful breathy onset, brief sideways glances, cautious mouth articulation, slight shoulder draw",
  },
  aggressive: {
    tag: "[intense, sharp] ",
    acting: "tight jaw set, forward chin projection, crisp hard consonant bite, locked intense gaze",
  },
};

/** Wraps a phonetic pangram (or custom script) with ElevenLabs v4 stage tags for a chosen personality. */
export function buildTaggedPangram(lang: VoiceSheetLang = "en", personality: VoicePersonality = "neutral", customText?: string): string {
  const base = (customText?.trim() || PHONETIC_PANGRAMS[lang]).trim();
  const cue = PERSONALITY_CUES[personality] ?? PERSONALITY_CUES.neutral;
  if (!cue.tag || base.startsWith("[")) return base;
  return `${cue.tag}${base}`;
}

/**
 * Builds Joey's Voicesheet v1 two-panel speaking character reference prompt:
 * - Left panel: dead-on medium-close frontal speaking study (12°–18° vertical FOV / ~50–65mm feel).
 * - Right panel: 3/4 speaking angle synchronized to the left panel showing cheek, jaw, and lip mechanics.
 * - Flat 18% neutral mid-gray field, ±15–20° natural head turns, deliberate lip-seal pauses, sole dry audio source.
 */
export function voiceSheetPrompt(opts: {
  member: CastMember;
  durationSeconds: number;
  personality?: VoicePersonality;
  text?: string;
}): string {
  const who = opts.member.name || opts.member.id;
  const personality = opts.personality ?? "neutral";
  const acting = opts.member.actingProfile?.trim() || PERSONALITY_CUES[personality].acting;
  const beats = Math.min(7, Math.max(2, Math.floor(opts.durationSeconds / 2)));
  const spokenLine = opts.text?.trim();
  return [
    `Two-panel split-screen speaking character reference sheet of ${who} against a solid, uniformly flat 18% neutral mid-gray color field (zero gradient, zero floor, zero shadows, flat shadowless 5500K daylight).`,
    `Left panel: dead-on medium-close frontal shot (vertical FOV 18 degrees, eye-level 0-degree elevation, full headroom above the hair).`,
    `Right panel: synchronized three-quarter angle (30 degrees off-axis, vertical FOV 18 degrees, identical scale and lighting) showing jaw, cheek, and lip mechanics in tandem.`,
    `Performance: ${who} speaks directly in exact lip-sync with the attached reference audio track across ${beats} clean conversational beats, with natural +/-15 to 20 degree head turns, clear lip-seal closures on bilabial consonants and natural pauses, and ${acting}.`,
    spokenLine ? `Spoken dialogue matching the reference audio track verbatim: "${spokenLine}".` : "",
    `Preserve ${who}'s exact face, hair, skin texture, and proportions from the reference pictures across every frame.`,
    `Sole audio source: clean dry studio voice matching the reference audio track verbatim. No music, no background score, no soundtrack, no ambient room noise, no sound effects.`,
  ]
    .filter(Boolean)
    .join(" ");
}

export type MakeVoiceSheetOpts = {
  cut?: string;
  /** Existing audio/video asset ID to use as the voice sample (defaults to `cast.voiceSample`). */
  voiceSample?: string;
  /** ElevenLabs/local voice ID to synthesize the pangram if no `voiceSample` exists (defaults to `cast.voice`). */
  voice?: string;
  language?: VoiceSheetLang;
  personality?: VoicePersonality;
  /** Optional custom script instead of the default phonetic pangram (keep 5–14s spoken length). */
  text?: string;
  quality?: "rough" | "final";
  model?: string;
  via?: string;
  spendable?: number;
};

/**
 * Creates a Speaking Video Character Reference (`cast.voiceSheet`) by preparing a 5–15s whole-second black-screen MP4
 * voice track (from `voiceSample` or ElevenLabs v4 synthesis), pairing it with the character's best visual sheets, and
 * launching a video generation job whose output automatically lands on `cast.voiceSheet`.
 */
export async function makeVoiceSheet(
  projectId: string,
  castKey: string,
  opts: MakeVoiceSheetOpts = {},
): Promise<{
  jobs: MakeJob[];
  fit: ReturnType<typeof startMake>["fit"];
  lint: ReturnType<typeof startMake>["lint"];
  voiceSample: string;
  voiceTrack: string;
  duration: number;
  prompt: string;
}> {
  const [castId, variantId] = castKey.split("/");
  const { project, dir } = loadProject(projectId, opts.cut);
  const member = project.cast?.find((m) => m.id === castId);
  if (!member) throw new Error(`No cast member "${castKey}"`);
  if (member.kind !== "character") throw new Error(`@${castId} is a ${member.kind}; a voice sheet is for a character`);
  const variant = variantId ? member.variants?.find((v) => v.id === variantId) : undefined;
  if (variantId && !variant) throw new Error(`No variant "${variantId}" on @${castId}`);

  const lang = opts.language ?? "en";
  const personality = opts.personality ?? "neutral";
  const taggedScript = buildTaggedPangram(lang, personality, opts.text);
  let sampleId = opts.voiceSample ?? member.voiceSample;

  if (!sampleId) {
    const voiceId = opts.voice ?? member.voice;
    if (!voiceId) {
      throw new Error(
        `@${member.id} has no voiceSample or voice set yet. Record an 8s sample, run design_voice to create an ElevenLabs voice, or set voice/voiceSample on @${member.id} first.`,
      );
    }
    const voiceDir = join(projectDir(projectId), "made", "voices");
    mkdirSync(voiceDir, { recursive: true });
    const rawDest = join(voiceDir, `${member.id}-pangram-${Date.now().toString(36)}.mp3`);
    const spoken = await speak(taggedScript, voiceId, rawDest);
    const addedSample = await addAsset(projectId, spoken.file, {
      id: `${member.id}-voice-sample`,
      label: `${member.name} · voice sample`,
      tags: ["voice-sample", member.id],
      provenance: {
        source: "generated",
        provider: voiceId.startsWith("elevenlabs:") ? "elevenlabs" : "tts",
        prompt: taggedScript,
        createdAt: new Date().toISOString(),
        op: "voice-sample",
      },
    });
    sampleId = addedSample.id;
    updateFile(projectId, (d) => {
      const m = d.cast?.find((x) => x.id === member.id);
      if (m && !m.voiceSample) m.voiceSample = sampleId;
    });
  }

  const fresh = loadProject(projectId, opts.cut).project;
  const sampleAsset = fresh.assets.find((a) => a.id === sampleId);
  if (!sampleAsset) throw new Error(`Voice sample asset "${sampleId}" not found`);
  const sampleFile = assetPath(fresh, dir, sampleAsset);

  // Wrap voice sample into a whole-second 720p black H.264/AAC MP4 (5–15s) so Seedance/MAGI-2 lock the exact timbre.
  const voiceDir = join(projectDir(projectId), "made", "voices");
  mkdirSync(voiceDir, { recursive: true });
  const trackFile = join(voiceDir, `${member.id}-voice-track-${Date.now().toString(36)}.mp4`);
  const wrapped = await wrapAudioAsBlackVideo(sampleFile, trackFile, { minSeconds: 5, maxSeconds: 15 });
  const trackAsset = await addAsset(projectId, wrapped.file, {
    id: `${member.id}-voice-track`,
    label: `${member.name} · voice track (${wrapped.seconds}s)`,
    tags: ["voice-track", member.id],
    provenance: {
      source: "synth",
      op: "voice-track",
      refs: [sampleId],
      createdAt: new Date().toISOString(),
    },
  });

  // Gather the character's cleanest visual reference(s) for the video generator.
  const look = variant ?? member;
  const visualRefs = [...new Set([look.faceSheet, look.portrait, look.sheet, member.faceSheet, member.portrait, member.sheet, ...(look.images ?? []), ...(member.images ?? [])])]
    .filter((id): id is string => !!id && fresh.assets.some((a) => a.id === id && a.kind === "image"))
    .slice(0, 2);
  if (!visualRefs.length) {
    throw new Error(`@${castKey} has no portrait or face sheet yet: generate a portrait or 360° face sheet before making a speaking reference`);
  }

  const cleanText = opts.text?.trim() || PHONETIC_PANGRAMS[lang];
  const prompt = voiceSheetPrompt({ member, durationSeconds: wrapped.seconds, personality, text: cleanText });

  const { fit, jobs, lint } = startMake(
    projectId,
    {
      op: "video",
      cut: opts.cut,
      sheet: castKey,
      sheetKind: "voice-sheet",
      prompt,
      rawPrompt: true,
      refs: visualRefs,
      videoRefs: [{ kind: "clip", asset: trackAsset.id, from: 0, to: wrapped.seconds, keepAudio: true, label: `${member.name}'s voice track` }],
      seconds: wrapped.seconds,
      aspect: "16:9",
      quality: opts.quality ?? "rough",
      ...(opts.model ? { model: opts.model } : {}),
      ...(opts.via ? { via: opts.via } : {}),
      count: 1,
    },
    { spendable: opts.spendable },
  );

  return {
    jobs,
    fit,
    lint,
    voiceSample: sampleId,
    voiceTrack: trackAsset.id,
    duration: wrapped.seconds,
    prompt,
  };
}

export type MakePropScaleOpts = {
  cut?: string;
  /** Human character ID to hold/carry the prop so its body-part scale ratio is locked in motion. */
  carrier?: string;
  /** Physical real-world dimensions & body-part ratio (e.g. "60cm long, fits from wrist to elbow, 1.2kg"). */
  realSize?: string;
  seconds?: number;
  quality?: "rough" | "final";
  model?: string;
  via?: string;
  spendable?: number;
};

/**
 * Generates a silent two-panel prop scale reference video (`cast.scaleVideo`) showing a cast character holding and
 * rotating the prop against a flat 18% neutral mid-gray field so video models lock its real-world size and grip.
 */
export function makePropScaleVideo(
  projectId: string,
  propId: string,
  opts: MakePropScaleOpts = {},
): {
  jobs: MakeJob[];
  fit: ReturnType<typeof startMake>["fit"];
  lint: ReturnType<typeof startMake>["lint"];
  carrier?: string;
  prompt: string;
} {
  const { project } = loadProject(projectId, opts.cut);
  const prop = project.cast?.find((m) => m.id === propId);
  if (!prop) throw new Error(`No prop "${propId}" in cast`);
  if (prop.kind !== "prop") throw new Error(`@${propId} is a ${prop.kind}; make_prop_scale is for props`);

  const realSize = opts.realSize?.trim() || prop.realSize?.trim();
  if (opts.realSize?.trim() && opts.realSize.trim() !== prop.realSize) {
    updateFile(projectId, (d) => {
      const m = d.cast?.find((x) => x.id === propId);
      if (m) m.realSize = opts.realSize!.trim();
    });
  }

  const carrier = opts.carrier
    ? project.cast?.find((m) => m.id === opts.carrier)
    : project.cast?.find((m) => m.kind === "character" && !m.nonHuman);
  if (opts.carrier && !carrier) throw new Error(`No carrier character "${opts.carrier}" in cast`);

  const propRefs = lookAssets(prop).filter((id) => project.assets.some((a) => a.id === id && a.kind === "image")).slice(0, 2);
  if (!propRefs.length) throw new Error(`@${propId} has no reference picture yet: make or import a prop sheet first`);
  const carrierRef = carrier
    ? [carrier.portrait, carrier.faceSheet, carrier.sheet, ...(carrier.images ?? [])].find((id) => !!id && project.assets.some((a) => a.id === id && a.kind === "image"))
    : undefined;
  const refs = [...propRefs, ...(carrierRef ? [carrierRef] : [])];

  const who = carrier ? carrier.name : "a neutral human figure";
  const scaleClause = realSize ? `Exact real-world scale: ${realSize}.` : "Hold true, consistent real-world human-hand scale.";
  const prompt = [
    `Two-panel split-screen silent prop scale reference video of ${prop.name} (${prop.about}) held by ${who} against a solid, uniformly flat 18% neutral mid-gray color field (zero gradient, zero floor shadows, flat shadowless 5500K daylight).`,
    `Left panel: full-torso neutral standing view showing ${who} holding ${prop.name} calmly at chest height to establish exact body-part proportion. ${scaleClause}`,
    `Right panel: medium close-up of ${who}'s hands slowly rotating ${prop.name} 180 degrees to show thickness, edges, grip weight, and surface material from front, side, and back.`,
    `Keep ${prop.name}'s exact shape, proportions, markings, and material identical across every frame. Completely silent — zero music, zero dialogue, zero sound effects.`,
  ].join(" ");

  const { fit, jobs, lint } = startMake(
    projectId,
    {
      op: "video",
      cut: opts.cut,
      sheet: propId,
      sheetKind: "prop-scale",
      prompt,
      rawPrompt: true,
      refs,
      seconds: Math.min(10, Math.max(4, Math.round(opts.seconds ?? 5))),
      aspect: "16:9",
      quality: opts.quality ?? "rough",
      ...(opts.model ? { model: opts.model } : {}),
      ...(opts.via ? { via: opts.via } : {}),
      count: 1,
    },
    { spendable: opts.spendable },
  );

  return { jobs, fit, lint, ...(carrier ? { carrier: carrier.id } : {}), prompt };
}
