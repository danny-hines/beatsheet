/**
 * Short directing notes for an agent writing a prompt. Keep the recipes in step with
 * .agents/skills/make and the reference names in the provider adapters. fitModel
 * decides eligibility and price. These notes explain how to use the selected inputs.
 */
import {
  castPackFor,
  hasTimelineAudioRef,
  isCameraBlockout,
  isCameraSheet,
  isVoiceAudioRef,
  shapeOf,
  type CatalogModel,
  type FitOk,
  type MakeRequest,
  type ModelRoute,
} from "./make.ts";

function still(id: string): string {
  switch (id) {
    case "nano-banana":
    case "nano-banana-2.1":
    case "nano-banana-3":
      return "Lead with composition, camera position and light in full sentences. For edits, name the target, one change and what stays fixed. Return to the original before stacking edits.";
    case "gpt-image":
    case "gpt-image-sunburst":
      return "Give the intended use and crop, then place, subject, details and constraints. Quote exact lettering with its location. Repeat what an edit must preserve.";
    case "seedream-5-5":
      return "Keep the brief compact. Pair HEX colors with materials, quote lettering with language and placement, and scope each reference narrowly, e.g. “Image 2 supplies only the palette.”";
    case "flux-3-image":
    case "flux3-klein":
      return "Write a complete caption of the finished frame, including the change, light and layout. Bind details by position, e.g. “the woman from the first picture in the coat from the second.”";
    case "minimax-h3-image":
      return "Specify lens, light and composition. Assign one job to each picture in order, such as subject, setting or materials.";
    case "mai-image-2.7":
      return "Identify the target region, state the change precisely and list protected details such as face, framing, type and colors.";
    case "muse-image":
      return "For a scene, request a single uninterrupted frame. Describe the subject in their setting and keep reference grids out of the composition.";
    case "muse-image-2":
      return "Give each input a role, e.g. “the product from @Image1 on the desk from @Image2.” Quote lettering exactly. For edits, specify what should stay unchanged.";
    default:
      return "Describe the finished frame in order of importance, with subject placement, camera, light, palette and any exact lettering.";
  }
}

function moving(model: CatalogModel, route?: ModelRoute, req?: MakeRequest): string {
  const id = model.id;
  if (id.startsWith("kling-")) {
    const action = req?.start ? "From the locked frame, describe only changes" : "Stage the opening, action and landing pose";
    return `Use 2–5 short sentences. ${action}. Name the camera move, direction and pace, e.g. “Slow clockwise orbit. As the door opens, Jo turns and holds.”`;
  }
  if (id.startsWith("seedance-")) {
    const opening = req?.multiShot ? "Open each shot" : "For one shot, say “one continuous shot, no cuts”. Open";
    return `${opening} on action. Set screen positions, contact and reaction, e.g. “Screen left, Jo catches the case. Her shoulders dip under its weight.”`;
  }
  if (id === "magi-2") {
    return "Open with a 3–5 sentence SYNOPSIS. Give each shot one physical action, lens, height and camera side. End with exact action counts. Omit grain, halation, bloom and flare cues.";
  }
  if (id === "muse-video-2") {
    if (req && shapeOf(req, model) === "extend") return 'Describe what happens next in “the previous video”. Only the new segment comes back. Use audio for guidance and omit exact soundtrack copying.';
    if (req?.start) return "The start picture supplies the opening frame. Describe how the action, camera and light change from there.";
    if (req?.cameraKind === "restyle") return "Describe the change to @Video1 and the action, framing and timing to preserve. Use the original audio track in the edit when it must match exactly.";
    const frame = route?.endpoints.start ? "For a fixed opening on fal, use a single start picture without other references." : "Exact frame locks are unavailable in References mode.";
    return `Describe one action, camera movement and sound. Quote dialogue by speaker. Guide keyframes through refs, e.g. “Open on @Image1, pan right and end on @Image2.” ${frame}`;
  }
  if (id === "happywan") {
    const task = req && shapeOf(req, model);
    if (task === "extend") return "Continue from the last frame of Video 1. Preserve the action, light and camera momentum. Describe only the new segment.";
    if (task === "edit") return "Identify the time range and change in Video 1. Specify which motion, faces and framing must stay fixed. Review the end of the edit for timing drift.";
    if (req?.multiShot) return "Give each shot a contiguous time range. Use tenths of a second for key cuts and check where the action actually lands. Carry gaze and prop positions across cuts.";
    return "Describe the opening pose, camera move and landing pose. Ask for one continuous shot when you need an uninterrupted take.";
  }
  if (id === "flux-3.1" || id === "flux-3.1-fast") {
    return req?.start
      ? "Start with the motion that follows the locked opening. Direct one camera move and describe the sound it reveals."
      : "Use one to three references with distinct roles, such as Image 1 for the performer, Image 2 for the location and Video 1 for the camera move.";
  }
  if (id === "wan-3") {
    return `Pair shot size and angle with a move, e.g. “low medium close-up, slow push in”. ${req?.multiShot ? "Mark each change of framing." : "Say “one continuous shot” to discourage cuts."} Give each speaker a tone and pace.`;
  }
  if (id.startsWith("wan-2.2")) return "Give one shot size and angle, subject, action, then background. Describe foreground motion against the distance for parallax.";
  if (id === "minimax-h3" && route?.via === "comfy") {
    return "Anchor <Picture 1> at 0.00s. Write integrated_multimodal_description starting with [Shot 1], then overall_soundscape and non_diegetic_music (N/A for none).";
  }
  if (id.startsWith("minimax-h3") || id === "heygen-video-1") {
    return "Briefly establish style, subject and setting even with a board. Weave camera motion into the action in order, e.g. “she turns as the camera eases in.” Describe each voice on first use.";
  }
  if (id.startsWith("gemini-omni-")) return "Put the camera first, then subject, action, setting and light. Place beats in [0–3s] ranges. Plan a wide or tall composition.";
  if (id.startsWith("grok-imagine-video-")) return "Use plain sentences for subject motion, camera move and the sound each action makes.";
  if (id === "happyhorse-1.1") return "Name one clear camera move. Tie each visible action to its sound, e.g. “the latch clicks as the bolt slides home.”";
  return "Name the opening pose, subject motion, one camera move and the final pose needed at the cut.";
}

function references(model: CatalogModel, route: ModelRoute | undefined, req: MakeRequest | undefined, video: boolean): string[] {
  const lines: string[] = [];
  const cap = route?.takes?.refs ?? model.takes.refs ?? 0;
  const sheet = isCameraSheet(req?.camera);
  const pictures = (req?.packedRefs?.length ?? req?.refs?.length ?? 0) + Number(sheet);
  if (video) {
    if (req && shapeOf(req, model) === "extend" && !model.takes.previousVideo) return ["Native extension accepts video inputs only. The result contains just the new segment."];
    if (req?.end && !req.start && model.takes.endOnly) return ["Keep the last frame fixed. Describe how the action reaches it. A locked last frame excludes separate references."];
    if (req?.end) lines.push("Keep both endpoint frames fixed. Describe the motion that connects them.");
    if (req?.start && !model.takes.startWithRefs) {
      if (cap) lines.push('A locked start excludes separate references. For cast sheets, move the board to refs: ["board"] with includeCastRefs: true and unlock both endpoints.');
      return lines;
    }
    if (route?.endpoints.start && !route.endpoints.text && !cap) lines.push('Supply start: "board" and compose all identities in that first frame.');
    else if (!cap && model.takes.start) lines.push('For likeness, build it into start: "board". This route takes no separate picture references.');
  }
  if (!cap) return video ? lines : ["Text only here. Describe every feature in words or choose a model with picture references for cast continuity."];

  const handles = (route?.via === "fal" && (route.shape === "seedance-2.5" || route.shape === "kling-4")) ||
    model.id === "muse-image-2" || model.id === "muse-video-2";
  const label = handles ? "@Image1" : "Image 1";
  if (video && !req?.start) {
    if (req?.extend) lines.push("Continue the tail’s pose, light and camera momentum directly into the next action. Skip the recap.");
    else if (isCameraBlockout(req?.camera)) {
      const guide = sheet ? `${label} is the blockout sheet` : "The first video is the blockout";
      lines.push(`${guide}. Match framing and timing, map stand-ins to named characters and rebuild the real scene.`);
    } else if (req?.cameraKind === "restyle" && model.takes.previousVideo) lines.push("@Video1 is the source. Additional videos start at @Video2.");
    else if (req?.camera && shapeOf(req, model) === "edit") lines.push("Video 1 is the source. Additional videos start at Video 2.");
    else if (req?.camera) lines.push("The first video supplies the camera path. Specify which subjects and scenery to replace.");
    else if (!pictures && !req?.rawPrompt) lines.push('For a board showing mid-action, use refs: ["board"] with includeCastRefs: true and describe how the action begins.');
  }
  const frames = video && model.takes.startWithRefs ? Number(!!req?.start) + Number(!!req?.end) : 0;
  if (video && model.takes.startWithRefs) {
    lines.push(`A locked start can keep cast pictures with includeCastRefs: true. Start and end each use one of ${cap} image slots.`);
  }
  if (!req || pictures || req.rawPrompt || !video) {
    const other = Number(!!req?.camera && !sheet) + (req?.videoRefs?.length ?? 0) + (req?.audioRefs?.length ?? 0);
    const available = Math.max(0, Math.min(cap - frames, (model.takes.maxTotalRefs ?? Infinity) - other));
    const usage = req ? `${pictures}/${available}` : `Up to ${cap}`;
    const count = route || handles ? `${usage} picture references, numbered from ${label}. ` : "";
    const pack = castPackFor(model, route) === "split-single" ? " Prefer a single portrait for identity." : "";
    const roles = req?.rawPrompt
      ? "With rawPrompt, numbered handles suppress automatic picture labels. Bind each slot in packed order."
      : "Name cast with @id. Describe manual references in order before the automatically labeled cast pictures.";
    lines.push(`${count}${roles}${pack}`);
  }
  return lines;
}

const staged = "This route stages clips through another connected provider at temporary public HTTPS URLs. Trim to just the material needed.";

function media(model: CatalogModel, route?: ModelRoute, req?: MakeRequest): string[] {
  if (req?.start || req?.end) return [];
  const lines: string[] = [];
  const handles = (route?.via === "fal" && route.shape === "seedance-2.5") || model.id === "muse-video-2";
  const hasCameraClip = !!req?.camera && !isCameraSheet(req.camera);
  if (model.takes.maxTotalRefs) {
    const total = Number(!!req?.camera) + (req?.packedRefs?.length ?? req?.refs?.length ?? 0) + (req?.videoRefs?.length ?? 0) + (req?.audioRefs?.length ?? 0);
    const count = req ? `${total}/${model.takes.maxTotalRefs}` : `Up to ${model.takes.maxTotalRefs}`;
    const max = model.takes.camera?.max;
    const trim = max && max === model.takes.audio?.maxSeconds ? ` Trim each video and audio clip to ${max}s or less.` : "";
    return [`${count} shared reference slots across pictures, video and audio. Number each type separately from 1.${trim}`];
  }
  if (model.takes.camera) {
    const max = model.takes.maxVideos ?? 1;
    const voices = route?.voiceVideoFallback ? req?.audioRefs?.filter(isVoiceAudioRef).length ?? 0 : 0;
    const native = req && shapeOf(req, model) === "extend";
    const previous = native && model.takes.previousVideo;
    const used = Number(hasCameraClip && !previous) + (req?.videoRefs?.length ?? 0) + voices;
    const extra = route?.voiceVideoFallback ? " Only voice audioRefs work here. Each becomes a black-screen video and uses one slot." : "";
    const count = req ? `${used}/${max}` : `Up to ${max}`;
    const limit = model.takes.maxVideoSeconds ? ` Each clip must be ${model.takes.camera.min}–${model.takes.camera.max}s, with ${model.takes.maxVideoSeconds}s total including the first clip.` : "";
    const uses = native ? " Video 1 is the source. Additional videos start at Video 2." : " Use cast-video for face and voice, prop-scale for size, set-tour for geography.";
    if (previous && route?.takes?.extendWithVideoRefs === false) lines.push("The previous video is the only clip for this continuation. Picture and audio references are optional.");
    else if (previous) lines.push(`${count} video slots from @Video1. The previous video has a separate slot and counts toward total input time.${limit}`);
    else lines.push(`${count} video slots${handles ? " from @Video1" : ""}, camera clip first, then videoRefs.${limit}${uses}${extra}`);
    if (native && !previous) return lines;
  }
  const audio = route?.takes?.audio ?? model.takes.audio;
  if (audio && (route || handles)) {
    const limit = audio.maxTotalMiB !== undefined ? `${audio.maxTotalMiB} MiB total` : `${audio.minSeconds}–${audio.maxSeconds}s each and ${audio.maxTotalSeconds}s total`;
    lines.push(`In audioRefs${handles ? " (@Audio1)" : ""}, use voice for timbre, speech for exact lines and music for beat sync. Up to ${audio.max} clips, ${limit}.`);
  }
  if (route?.via === "muse-code") {
    lines.push("Muse Code accepts MP4 or MOV files under 50 MiB per video and WAV files for audio. Each generation uses the shared plan allowance.");
  }
  if ((route?.stageMedia?.video && (hasCameraClip || req?.videoRefs?.length)) || (route?.stageMedia?.audio && req?.audioRefs?.length)) {
    lines.push(staged);
  }
  return lines;
}

/** The first line also stands alone in a model list. No project, network or provider credentials needed. */
export function modelDirection(model: CatalogModel, route?: ModelRoute, req?: MakeRequest, fit?: FitOk): string[] {
  if (req?.draft) return ["Finalize the selected draft on its original service. Only the saved draft ID is reused. Changing the prompt or references requires a fresh take."];
  const via = fit?.route ?? req?.via;
  route ??= via ? model.routes.find((r) => r.via === via) : model.routes.length === 1 ? model.routes[0] : undefined;
  const video = (req?.op ?? model.ops[0]) === "video";
  if (!video) {
    const lines = [still(model.id), ...references(model, route, req, false)];
    if (route?.via === "muse-code" && model.id === "muse-image-2") {
      lines.push("Describe the desired framing. Muse Code requests the aspect in words and uses the shared plan allowance.");
    }
    return lines;
  }
  if (model.takes.speech) {
    const source = req?.clip || !model.takes.start ? "clip" : model.takes.clip && !req ? "board or clip" : "board";
    const noPrompt = ["sync", "kling-lipsync", "latentsync", "veed-fabric", "h3-max-lipsync"].includes(route?.shape ?? "");
    const prompt = noPrompt ? "This route ignores prompt text." : "Direct manner, gestures and camera only. Leave the words to the audio.";
    const lines = [`Supply the exact audio via speech. Choose a ${source} with one speaker facing camera, eyes open and mouth clear. ${prompt}`];
    if (route?.stageMedia?.audio && req?.speech) lines.push(staged);
    return lines;
  }
  if (model.takes.drive) {
    const source = "Match the board’s framing, people and positions to the first frame of drive. The board gives identity and the clip gives motion.";
    if (model.id === "kling-motion") return [source, "Keep the scene description short. The driver’s sound is omitted."];
    const who = model.id === "wan-2.2-animate" ? "Focus on a single performer" : "Identify each performer by placement and clothing";
    return [source, `${who}, then describe the setting, light and camera.`];
  }

  const lines = [moving(model, route, req), ...references(model, route, req, true)];
  if (model.id === "flux-3.1" || model.id === "flux-3.1-fast")
    lines.push("Fast and Quality generate separate performances. Review the chosen take before switching.");
  if (req?.multiShot) {
    const length = fit?.seconds ? `${fit.seconds}s` : "the generated duration";
    lines.push(`Mark HARD CUT boundaries${model.id === "magi-2" ? " at whole seconds" : ""}. Make the ranges add up to ${length}.`);
  }
  if (model.maxPromptChars) lines.push(`Keep the complete prompt including reference labels within ${model.maxPromptChars} characters.`);
  lines.push(...media(model, route, req));
  if (hasTimelineAudioRef(req?.audioRefs)) lines.push("Sync from frame one. The cut keeps its own soundtrack and mutes generated audio.");
  else if (!model.sound) lines.push("Silent here. Leave dialogue and sound cues out of the prompt.");
  else if (req?.audioRefs?.some((a) => a.kind === "asset" && a.role === "dialogue")) lines.push("Keep the speaker’s mouth visible and match lip timing to the dialogue clip.");
  else if (model.id.startsWith("seedance-")) {
    lines.push("For generated speech, quote one speaker at a time at 2.5–3 words/s. Request no subtitles and direct expression without mouth mechanics. Name room sounds and exclude score if the cut supplies music.");
  } else if (route?.via !== "comfy") lines.push("Name the sounds in the scene. Request no score when the cut supplies music.");
  if (route?.draft && req?.quality !== "final") {
    lines.push(`Review a rough with count: 1. Reuse its asset ID with fromDraft within ${route.draft.expiresDays} days to finish that exact take on this service.`);
  } else if (model.takes.draft && route && !route.draft) lines.push("This route generates roughs and finals separately. A final can change the performance.");
  return lines;
}
