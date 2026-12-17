/**
 * Full-width, model-driven Creation Screen: ingredient slots dynamically reshape to match the selected model & directing
 * mode (stills + cast refs, start/end board video, 3D blockout camera + refs, motion-copy drive clip, or lip-sync),
 * paired with a live Flight Check showing everything that will be sent and what it costs.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import type { AudioRefAsk, MakeAsk, MakeDraft, MakeInputMode, MakeJob, MakePlan } from "@beatsheet/engine";
import {
  aspectOf,
  blockoutDuration,
  CATALOG,
  castOf,
  castPackFor,
  castPictures,
  draftOf,
  finalizableDraft,
  lookAssets,
  pictureBudget,
  PREVIS_BY_ID,
  PREVIS_MOVES,
  resolveTimeline,
  sharedCastPictures,
  type Asset,
  type AudioRefRole,
  type CastMember,
  type CatalogModel,
  type MakeOp,
  type ModelRoute,
  type Quality,
  type Shot,
  type VideoRef,
} from "@beatsheet/schema";
import { ASSET_DRAG, hideBroken, posterUrl, round2 } from "../lib";
import { insertMentionAt, unknownCastMentions } from "../mentions";
import { actions, useProject, useStore, useTimeline } from "../store";
import { blockoutCuts, BlockoutPlayer } from "./Blockout";
import { Icon } from "./Icon";
import { shotPrompt, shotsToMake } from "./MakeShots";
import { MentionField } from "./MentionField";
import { AskBlockoutDialog, formatBlockoutAgentPrompt, PrevisPresetPicker } from "./PrevisPicker";
import { comparePrice, cost, fitOf, ModelPicker, MultiModelPicker, pickOf, useChoices, WhyNot } from "./Takes";
import { answer } from "./Turn";

export type CreateLaunch = {
  draft?: Partial<MakeDraft>;
  plan?: MakePlan;
  backLabel?: string;
  legacyCut?: string;
};

const INPUT_MODES: { id: MakeInputMode; label: string; hint: string }[] = [
  { id: "board", label: "From board", hint: "Start from a still frame (+ optional end frame)" },
  { id: "blockout", label: "Blockout camera", hint: "Follow a 3D camera blockout (MP4 or 16-frame sheet) + reference pictures" },
  { id: "refs", label: "References", hint: "Guide the scene with pictures, video or audio without a locked first frame" },
  { id: "drive", label: "Copy movement", hint: "Transfer body motion from a clip onto your board" },
  { id: "speech", label: "Lip sync", hint: "Make a board talk or re-sync mouths to voiced lines" },
  { id: "text", label: "Prompt only", hint: "Generate video directly from words" },
];

/** Keep a board as a guide until a route supporting a first frame is selected. */
function takesStart(m: CatalogModel, route?: ModelRoute) {
  return m.takes.start && (route ? route.takes?.start !== false : m.routes.every((r) => r.takes?.start !== false));
}

/** Capabilities summary pills for a catalog model on its selected service. */
function modelBadges(m: CatalogModel | undefined, route?: ModelRoute): string[] {
  if (!m) return [];
  const out: string[] = [];
  const refs = route?.takes?.refs ?? m.takes.refs;
  if (m.ops.includes("image")) {
    if (refs) out.push(`Up to ${refs} refs`);
    else out.push("Prompt only");
    return out;
  }
  if (takesStart(m, route)) out.push(m.takes.endOnly ? "Start, end or both" : m.takes.end ? "Start + End" : "Start frame");
  if (m.takes.startWithRefs) out.push("Start + Refs");
  if (m.id === "muse-video-2") out.push("Guided keyframes", `${m.takes.refs} pictures · ${m.takes.maxVideos} clips`);
  else if (m.takes.maxTotalRefs) out.push(`${m.takes.maxTotalRefs} refs across images, video and audio`);
  else if (m.takes.refs) out.push(`Up to ${m.takes.refs} refs`);
  if (m.takes.camera) out.push("Blockout video");
  else if (m.takes.refs) out.push("16-frame sheet");
  if (m.takes.drive) out.push("Motion copy");
  if (m.takes.speech) out.push(m.takes.clip ? "Lip sync + Dub" : "Lip sync");
  if (m.takes.audio) out.push("Audio refs");
  if (m.takes.draft) out.push("Draft → 1080p");
  if (m.sound) out.push("Sound");
  return out;
}

/** Which video input modes a given model supports. */
function supportedModes(m: CatalogModel | undefined, route?: ModelRoute): MakeInputMode[] {
  if (!m) return ["board", "blockout", "refs", "drive", "speech", "text"];
  const modes: MakeInputMode[] = [];
  if (takesStart(m, route) && !m.takes.drive && !m.takes.speech) modes.push("board");
  if (m.takes.camera || (m.takes.refs ?? 0) > 0) modes.push("blockout");
  if ((m.takes.refs ?? 0) > 0) modes.push("refs");
  if (m.takes.drive) modes.push("drive");
  if (m.takes.speech) modes.push("speech");
  if (m.routes.some((r) => r.endpoints.text)) modes.push("text");
  return modes.length ? modes : ["text"];
}

/** A model like Muse Video can use the board for composition without locking frame one. */
function boardAsReference(m: CatalogModel | undefined, { start: board, refs = [], end, via, audioRefs, videoRefs }: Partial<MakeDraft>) {
  if (!m?.takes.refs) return undefined;
  // A fal start frame stands alone. A draft with other guides needs References to keep them all.
  const muse = m.id === "muse-video-2";
  const mixed = muse && (end || refs.some((id) => id !== board) || audioRefs?.length || videoRefs?.length);
  if (takesStart(m, m.routes.find((r) => r.via === via)) && !mixed) return undefined;
  const guides = [board, muse ? end : undefined].filter((id): id is string => !!id);
  const pictures = [...new Set([...guides, ...refs])];
  return muse || pictures.length <= m.takes.refs ? pictures : refs;
}

/** Best board still on a shot (never mistaking a cast face/outfit sheet in refs for the shot's board). */
function boardOfShot(assets: Asset[], cast: CastMember[] | undefined, shot: Shot | undefined): string | undefined {
  if (!shot || shot.content.kind !== "generated") return undefined;
  const c = shot.content;
  const isImg = (id: string | undefined) => !!id && assets.find((a) => a.id === id)?.kind === "image";
  if (isImg(c.take)) return c.take;
  if (isImg(c.start)) return c.start;
  const castPics = new Set((cast ?? []).flatMap((m) => [...lookAssets(m), ...(m.variants ?? []).flatMap(lookAssets)]));
  return (
    c.refs?.find((id) => isImg(id) && c.takes?.includes(id)) ??
    [...(c.takes ?? [])].reverse().find(isImg) ??
    c.refs?.find((id) => isImg(id) && !castPics.has(id))
  );
}

export function CreatePage({
  launch,
  onStarted,
  onClose,
}: {
  launch: CreateLaunch;
  onStarted: (jobs: MakeJob[], shotId?: string) => void;
  onClose: () => void;
}) {
  const projectId = useStore((s) => s.projectId)!;
  const cutId = useStore((s) => s.cutId);
  const doc = useStore((s) => s.doc);
  const p = useProject();
  const tl = useTimeline();
  const format = p.formats[0]!;
  const defaultAspect = aspectOf(format.width, format.height);

  const initial = launch.draft ?? launch.plan?.draft ?? {};
  const initShot = initial.shot ? p.shots.find((s) => s.id === initial.shot) : undefined;
  const initBoard = initial.start ?? boardOfShot(p.assets, p.cast, initShot);
  const initEnd = initial.end ?? (initShot?.content.kind === "generated" ? initShot.content.end : undefined);
  const initVideos = initial.videoRefs ?? (initShot?.content.kind === "generated" ? initShot.content.videoRefs ?? [] : []);
  const initOp: MakeOp = initial.op ?? (initShot && (initBoard || initShot.blockout || initVideos.length) ? "video" : "image");
  const initMode = initial.inputMode ?? (initOp === "image" ? "refs" : initShot?.blockout || initial.useBlockout ? "blockout" : initVideos.length ? "refs" : "board");
  const mixedStart = initial.model === "muse-video-2" && initial.start && initMode === "refs";
  const initBoardRefs = initOp === "video" && (initMode === "board" || mixedStart) && initial.model
    ? boardAsReference(CATALOG.find((m) => m.id === initial.model), { ...initial, start: initBoard, end: initEnd })
    : undefined;

  const [shotId, setShotId] = useState(initial.shot ?? "");
  const [op, setOp] = useState<MakeOp>(initOp);
  const [quality, setQuality] = useState<Quality>(initial.fromDraft ? "final" : (initial.quality ?? "rough"));
  const [fromDraftId, setFromDraftId] = useState<string | undefined>(initial.fromDraft);
  const [optOutDraft, setOptOutDraft] = useState(false);
  const initPick = initial.model ? (initial.via ? `${initial.model}@${initial.via}` : initial.model) : "";
  const [modelPick, setModelPick] = useState(initOp === "video" ? initPick : "");
  const [stillPicks, setStillPicks] = useState<string[] | undefined>(initOp === "image" && initPick ? [initPick] : undefined);
  const [inputMode, setInputMode] = useState<MakeInputMode>(initBoardRefs ? "refs" : initMode);
  const [prompt, setPrompt] = useState(initial.prompt ?? (initShot ? shotPrompt(initShot, initOp) : ""));
  const [start, setStart] = useState<string | undefined>(initBoard);
  const [end, setEnd] = useState<string | undefined>(initEnd);
  const [refs, setRefs] = useState<string[]>(
    initBoardRefs ?? initial.refs ?? (initOp === "video" && initBoard && (initial.inputMode === "blockout" || initial.inputMode === "refs" || initShot?.blockout) ? [initBoard] : []),
  );
  const [includeCastRefs, setIncludeCastRefs] = useState<boolean>(true);
  const [boardCastRefs, setBoardCastRefs] = useState<boolean>(false);
  const [blockoutMode, setBlockoutMode] = useState<"video" | "sheet">(initial.blockoutMode ?? initShot?.blockout?.mode ?? "video");
  const [legacyCut, setLegacyCut] = useState<string>(launch.legacyCut ?? "");
  const [suggestedPreset, setSuggestedPreset] = useState<string | undefined>(initial.blockoutPreset);
  const [askBlockoutOpen, setAskBlockoutOpen] = useState(false);
  const [tweakText, setTweakText] = useState("");
  const [drive, setDrive] = useState<{ asset: string; from: number; to?: number } | undefined>(
    initial.drive ?? (initShot?.content.kind === "generated" ? initShot.content.drive : undefined),
  );
  const [speechDub, setSpeechDub] = useState(!!initial.speechDub);
  const [audioRefs, setAudioRefs] = useState<AudioRefAsk[]>(
    initial.audioRefs ?? (initShot?.content.kind === "generated" && initShot.content.audioRefs?.length ? initShot.content.audioRefs : []),
  );
  const [audioRole, setAudioRole] = useState<AudioRefRole>("voice");
  const [videoRefs, setVideoRefs] = useState<VideoRef[]>(initVideos);
  const [seconds, setSeconds] = useState<number>(initial.seconds ?? 5);
  const [aspect, setAspect] = useState<string>(initial.aspect ?? defaultAspect);
  const [count, setCount] = useState<number>(initial.count ?? (initOp === "image" ? 2 : 1));
  const [activeStep, setActiveStep] = useState<number>(0);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");
  const [pickingSlot, setPickingSlot] = useState<"start" | "end" | "ref" | "audio" | "video" | undefined>();
  const [overSlot, setOverSlot] = useState<string>();
  const promptRef = useRef<HTMLTextAreaElement | HTMLInputElement | null>(null);

  const shot = shotId ? p.shots.find((s) => s.id === shotId) : undefined;
  const resolved = shot ? tl.shots.find((r) => r.id === shot.id) : undefined;
  const shotSeconds = resolved && Number.isFinite(resolved.end - resolved.start) ? round2(resolved.end - resolved.start) : undefined;
  const legacyBlockouts = useMemo(() => blockoutCuts(doc, cutId), [doc, cutId]);
  const clips = useMemo(() => p.assets.filter((a) => a.kind === "video" && !a.cutout && !a.version && a.provenance?.source !== "generated"), [p.assets]);
  const images = useMemo(() => p.assets.filter((a) => a.kind === "image" && !a.cutout), [p.assets]);
  const videoAssets = useMemo(() => p.assets.filter((a) => a.kind === "video" && !a.cutout), [p.assets]);
  const audioAssets = useMemo(() => p.assets.filter((a) => ["audio", "music", "voice", "sfx", "video"].includes(a.kind) && !a.cutout), [p.assets]);
  const voiceCast = useMemo(() => (p.cast ?? []).filter((m) => m.kind === "character" && (m.voiceSample || m.heard?.length)), [p.cast]);
  const hasShotMusic = !!p.music?.cues.length && (!shot || (!!resolved && tl.cues.some((c) => c.end > resolved.start + 1e-6 && c.start < resolved.end - 1e-6)));

  // Apply a recipe step from Smart Prep.
  const applyStep = (idx: number, d: MakeDraft) => {
    setActiveStep(idx);
    setOp(d.op);
    setQuality(d.quality);
    const stepPick = d.model ? (d.via ? `${d.model}@${d.via}` : d.model) : "";
    if (d.op === "image") setStillPicks(stepPick ? [stepPick] : undefined);
    else setModelPick(stepPick);
    const boardRefs = d.op === "video" && d.inputMode === "board" ? boardAsReference(CATALOG.find((m) => m.id === d.model), { ...d, start: d.start ?? start }) : undefined;
    setInputMode(boardRefs ? "refs" : d.inputMode);
    setPrompt(d.prompt);
    if (d.start) setStart(d.start);
    if (d.inputMode === "board") setEnd(d.end);
    if (boardRefs) setRefs(boardRefs);
    else if (d.refs) setRefs(d.refs);
    if (d.audioRefs) setAudioRefs(d.audioRefs);
    if (d.videoRefs) setVideoRefs(d.videoRefs);
    if (d.blockoutMode) setBlockoutMode(d.blockoutMode);
    if (d.blockoutPreset) setSuggestedPreset(d.blockoutPreset);
    if (d.seconds) setSeconds(d.seconds);
    setCount(d.count);
    setError("");
  };

  // Switch target shot cleanly, pre-populating its prompt, board and blockout if available.
  const changeShot = (nextId: string) => {
    setShotId(nextId);
    setFromDraftId(undefined);
    setOptOutDraft(false);
    const s = nextId ? p.shots.find((x) => x.id === nextId) : undefined;
    setVideoRefs(s?.content.kind === "generated" ? s.content.videoRefs ?? [] : []);
    if (!s) return;
    const b = boardOfShot(p.assets, p.cast, s);
    if (b) {
      setStart(b);
      if ((inputMode === "blockout" || inputMode === "refs") && !refs.includes(b)) setRefs([b, ...refs]);
    }
    if (s.blockout) setBlockoutMode(s.blockout.mode ?? "video");
    if (s.content.kind === "generated" && s.content.audioRefs?.length) setAudioRefs(s.content.audioRefs);
    else setAudioRefs([]);
    if (!prompt.trim()) setPrompt(shotPrompt(s, op));
  };

  // Debounce prompt for model-fit queries.
  const [settledPrompt, setSettledPrompt] = useState(prompt);
  useEffect(() => {
    const t = setTimeout(() => setSettledPrompt(prompt), 350);
    return () => clearTimeout(t);
  }, [prompt]);

  // Voice lines heard while this shot plays (for lip-sync mode).
  const namedCast = useMemo(() => castOf(prompt, p.cast, shot?.content.kind === "generated" ? shot.content.cast : undefined).filter((u) => u.member.kind !== "style"), [prompt, p.cast, shot]);
  const heardLines = useMemo(() => {
    if (!shot) return [];
    const voiced = p.voice?.lines ?? [];
    if (!voiced.length) return [];
    const full = resolveTimeline(p, p.formats[0]!.id);
    const r = full.shots.find((s) => s.id === shot.id);
    const all = r ? full.lines.filter((l) => l.end > r.start + 1e-6 && l.start < r.end - 1e-6) : [];
    const theirs = all.filter((l) => namedCast.some((u) => u.member.kind === "character" && u.member.id === voiced.find((v) => v.id === l.id)?.speaker));
    return (theirs.length ? theirs : all).map((l) => ({ ...l, voiced: !!voiced.find((v) => v.id === l.id)?.file }));
  }, [p, shot, namedCast]);

  const showingTakeId = shot?.content.kind === "generated" ? shot.content.take : undefined;
  const showingAsset = showingTakeId ? p.assets.find((a) => a.id === showingTakeId) : undefined;
  const showingVideo = showingAsset?.kind === "video";
  const shotDraftInfo = shot ? finalizableDraft(p, shot, CATALOG) : undefined;
  const shotShowingDraftState = showingAsset && showingAsset.provenance?.params?.quality !== "final" ? draftOf(showingAsset, CATALOG) : undefined;
  const explicitDraftAsset = fromDraftId ? p.assets.find((a) => a.id === fromDraftId) : undefined;
  const explicitDraftState = explicitDraftAsset ? draftOf(explicitDraftAsset, CATALOG) : undefined;
  const activeDraft =
    op === "video" && quality === "final"
      ? explicitDraftAsset && explicitDraftState?.ok
        ? { asset: explicitDraftAsset, draft: explicitDraftState }
        : !optOutDraft && shotDraftInfo
          ? shotDraftInfo
          : undefined
      : undefined;
  const finalizing = !!activeDraft;
  const hasShotBlockout = !!shot?.blockout?.beats.length;
  const activeCameraQuery =
    op !== "video"
      ? {}
      : inputMode === "blockout"
        ? hasShotBlockout
          ? { camera: "blockout", cameraMode: blockoutMode }
          : legacyCut
            ? { camera: legacyCut, cameraMode: blockoutMode }
            : { camera: "none" }
        : { camera: "none" };

  const pickedModelId = pickOf(modelPick).model;
  const pickedCatalogModel = pickedModelId ? CATALOG.find((m) => m.id === pickedModelId) : undefined;
  const activeStart = op === "video" && (inputMode === "board" || inputMode === "drive" || (inputMode === "speech" && !(speechDub && showingVideo))) ? start : undefined;
  const activeEnd = op === "video" && inputMode === "board" && (activeStart || pickedCatalogModel?.takes.endOnly) ? end : undefined;
  const boardRefs = useMemo(() => refs.filter((id) => id !== activeStart && id !== activeEnd), [refs, activeStart, activeEnd]);
  const boardHasStartWithRefs = op === "video" && inputMode === "board" && (boardCastRefs || (!!pickedCatalogModel?.takes.startWithRefs && boardRefs.length > 0));
  const activeRefs =
    op === "image" || (op === "video" && (inputMode === "refs" || inputMode === "blockout"))
      ? refs
      : boardHasStartWithRefs
        ? boardRefs
        : [];
  const activeIncludeCast =
    op === "image" || (op === "video" && (inputMode === "refs" || inputMode === "blockout"))
      ? includeCastRefs
      : op === "video" && inputMode === "board" && boardCastRefs;
  const activeAudioRefs = op === "video" && (inputMode === "refs" || inputMode === "blockout") ? audioRefs : [];
  // Explicit null clears inherited clips. Keep the price check and the submitted input in sync.
  const activeVideoRefs = op === "video" && inputMode === "refs" ? videoRefs : [];
  const videoInput = activeVideoRefs.length ? activeVideoRefs : null;
  const activeDrive = op === "video" && inputMode === "drive" && drive ? { drive: drive.asset, from: drive.from, to: drive.to } : { drive: "none" };
  const activeSpeech = op === "video" && inputMode === "speech" ? { speech: "lines", ...(speechDub && showingVideo ? { clip: "take" } : {}) } : { speech: "none" };
  const effectiveSeconds = op === "video" ? (shotSeconds ?? seconds) : undefined;

  const { choices, problem, absent } = useChoices(
    finalizing
      ? { op: "video", cut: cutId, shot: shot?.id, quality: "final", count: 1, fromDraft: activeDraft!.asset.id }
      : {
          op,
          cut: cutId,
          shot: shot?.id,
          prompt: settledPrompt,
          count,
          seconds: effectiveSeconds,
          aspect: shot ? undefined : aspect,
          quality: op === "video" ? quality : undefined,
          start: activeStart,
          end: op === "video" ? (activeEnd ?? "none") : undefined,
          refs: activeRefs.length ? activeRefs.join(",") : undefined,
          includeCastRefs: activeIncludeCast ? "1" : undefined,
          audioRefs: op === "video" ? (activeAudioRefs.length ? JSON.stringify(activeAudioRefs) : "none") : undefined,
          videoRefs: op === "video" ? (videoInput ? JSON.stringify(videoInput) : "none") : undefined,
          ...(op === "video" ? activeDrive : {}),
          ...(op === "video" ? activeSpeech : {}),
          ...activeCameraQuery,
        },
  );

  // When a specific model is selected, automatically adapt inputMode if the chosen model only works in another paradigm.
  const activeStillPicks = useMemo(
    () => (op === "image" ? (stillPicks ?? (choices?.auto ? [choices.auto.model] : [])).filter((x) => !!fitOf(choices, x)) : []),
    [op, stillPicks, choices],
  );
  const stillFits = useMemo(() => activeStillPicks.map((x) => fitOf(choices, x)!), [activeStillPicks, choices]);
  const comparingStills = op === "image" && stillFits.length > 1;
  const stillPrice = comparePrice(stillFits);
  const chosenFit = op === "image" ? stillFits[0] : finalizing ? choices?.auto : fitOf(choices, modelPick);
  const primaryPick = op === "image" ? (activeStillPicks[0] ?? "") : modelPick;
  const catalogModel = CATALOG.find((m) => m.id === (pickOf(primaryPick).model ?? chosenFit?.model));
  const activeRoute = catalogModel?.routes.find((r) => r.via === (pickOf(primaryPick).via ?? chosenFit?.route));
  const videoRoute = op === "video" ? activeRoute : pickedCatalogModel?.routes.find((r) => r.via === pickOf(modelPick).via);
  const allowedModes = supportedModes(pickedCatalogModel, videoRoute);
  const supportsStartWithRefs = op === "video" && inputMode === "board" && !!catalogModel?.takes.startWithRefs;
  const showRefSlot = op === "image" || (op === "video" && (inputMode === "refs" || inputMode === "blockout" || supportsStartWithRefs || boardCastRefs));

  const selectModel = (next: string) => {
    setModelPick(next);
    const { model: mid, via: pickedVia } = pickOf(next);
    if (op === "video" && mid) {
      const cm = CATALOG.find((m) => m.id === mid);
      const via = pickedVia ?? fitOf(choices, next)?.route;
      const sup = supportedModes(cm, cm?.routes.find((r) => r.via === via));
      const pictures = inputMode === "board" || !sup.includes(inputMode) ? boardAsReference(cm, { start, refs, end: activeEnd, via }) : undefined;
      if (pictures) {
        setInputMode("refs");
        setRefs(pictures);
      } else if (!sup.includes(inputMode)) setInputMode(sup[0]!);
      if (cm && !cm.takes.startWithRefs && inputMode === "board" && boardCastRefs) setBoardCastRefs(false);
      if (cm && !cm.takes.camera && (cm.takes.refs ?? 0) > 0 && inputMode === "blockout") setBlockoutMode("sheet");
    }
  };

  // Max references allowed by the currently selected model + route (or the highest cap among compared still models).
  const maxRefs = comparingStills
    ? Math.max(
        ...stillFits.map((f, i) => {
          const raw = activeStillPicks[i]!;
          const cm = CATALOG.find((m) => m.id === f.model);
          const r = cm?.routes.find((x) => x.via === (pickOf(raw).via ?? f.route));
          return r?.takes?.refs ?? cm?.takes.refs ?? 10;
        }),
      )
    : (activeRoute?.takes?.refs ?? catalogModel?.takes.refs ?? 10);
  const frameCount = op === "video" && inputMode === "board" && activeStart && (supportsStartWithRefs || boardCastRefs) ? 1 + (activeEnd ? 1 : 0) : 0;
  const refCap = pictureBudget(maxRefs - frameCount, catalogModel?.takes.maxTotalRefs,
    op === "video" && inputMode === "blockout" ? blockoutMode : undefined, activeVideoRefs.length, activeAudioRefs.length);
  const clipLimits = catalogModel?.id === "muse-video-2" ? catalogModel.takes : undefined;
  const musePictures = !!clipLimits || (catalogModel?.id === "muse-image-2" && !comparingStills);
  const firstPicture = activeCameraQuery.cameraMode === "sheet" ? 2 : 1;
  const minClip = clipLimits?.camera?.min ?? 0;
  const clipRows = activeVideoRefs.map((ref, i) => {
    const asset = videoAssets.find((a) => a.id === ref.asset);
    const from = ref.from ?? 0;
    const to = ref.to ?? asset?.duration ?? 0;
    return { ref, asset, from, to, label: clipLimits ? `@Video${i + 1}` : `Video ${i + 1}` };
  });
  const clipTotal = Math.round(clipRows.reduce((sum, x) => sum + Math.max(0, x.to - x.from), 0) * 1000) / 1000;
  const secondsLeft = Math.round(((clipLimits?.maxVideoSeconds ?? 0) - clipTotal) * 1000) / 1000;
  // Saved reference endpoints are rounded to milliseconds, including at the end of a clip.
  const invalidClip = clipRows.some(({ asset, from, to }) => !asset || from < 0 || to <= from || to > (asset.duration ?? Infinity) + 0.0005 || to - from < minClip - 1e-6);
  const overLimit = !!clipLimits && (secondsLeft < 0 || clipRows.length > (clipLimits.maxVideos ?? 0));
  const routeAudio = activeRoute?.takes?.audio;
  const audioLimits = routeAudio === false ? undefined : routeAudio ?? catalogModel?.takes.audio;
  const maxAudioRefs = audioLimits?.max ?? 5;
  const takesEnd = op === "video" && inputMode === "board" && (catalogModel ? !!catalogModel.takes.end && activeRoute?.takes?.end !== false : true);

  const addAudioRef = (next: AudioRefAsk) => {
    if (inputMode === "board") {
      setInputMode("refs");
      if (start && !refs.includes(start)) setRefs([start, ...refs]);
    }
    setAudioRefs((prev) => [...prev, next]);
  };

  const describeAudioRef = (a: AudioRefAsk): { role: string; text: string } => {
    if (a === "music") return { role: "Music", text: "Shot's music slice" };
    if (a === "speech") return { role: "Lines", text: "Shot's voiced lines" };
    if (a.kind === "music") return { role: "Music", text: a.label ?? (a.from !== undefined && a.to !== undefined ? `${a.from}–${a.to}s` : "Music slice") };
    if (a.kind === "speech") return { role: "Lines", text: a.label ?? (a.lines?.length ? a.lines.join(", ") : "Voiced lines") };
    if (a.kind === "voice") return { role: "Voice", text: `@${a.cast} voice` };
    const name = p.assets.find((x) => x.id === a.asset)?.label ?? a.asset;
    return { role: a.role ? a.role[0]!.toUpperCase() + a.role.slice(1) : "Audio", text: name };
  };

  // Named @cast members in the prompt that have reference pictures (used for the From board helper).
  const namedCastPics = useMemo(() => castPictures(castOf(prompt, p.cast), { max: 4, strategy: "split-360", cast: p.cast }), [prompt, p.cast]);

  // Auto-resolved cast pictures packaged for this model + route, merged right after any manual references (e.g. opening board still).
  const autoCastPics = useMemo(() => {
    if (!activeIncludeCast || refCap <= 0) return [];
    const room = Math.max(0, refCap - activeRefs.length);
    const already = new Set([...activeRefs, ...(activeStart ? [activeStart] : []), ...(activeEnd ? [activeEnd] : [])]);
    if (catalogModel?.takes.maxTotalRefs) return sharedCastPictures(castOf(prompt, p.cast), p.cast, castPackFor(catalogModel, activeRoute), room, already);
    if (!room) return [];
    return castPictures(castOf(prompt, p.cast), { max: room, strategy: castPackFor(catalogModel, activeRoute), cast: p.cast }).filter(
      (x) => x.composite || !already.has(x.asset),
    );
  }, [activeIncludeCast, refCap, activeRefs, activeStart, activeEnd, op, inputMode, blockoutMode, prompt, p.cast, catalogModel, activeRoute]);
  const unknownCast = useMemo(() => unknownCastMentions(prompt, p.cast), [prompt, p.cast]);
  const styleMember = p.look?.style ? p.cast?.find((m) => m.id === p.look!.style && m.kind === "style") : undefined;

  const insertChip = (id: string) => {
    const el = promptRef.current;
    const pos = el && document.activeElement === el ? (el.selectionStart ?? prompt.length) : prompt.length;
    const res = insertMentionAt(prompt, pos, id);
    setPrompt(res.text);
    requestAnimationFrame(() => {
      const target = promptRef.current;
      if (!target) return;
      target.focus();
      target.setSelectionRange(res.caret, res.caret);
    });
  };

  // Quickly attach a kit:Previs preset blockout directly onto the target shot (never creating a separate cut).
  const attachPresetBlockout = (presetId: string) => {
    if (!shot) return;
    const preset = PREVIS_BY_ID.get(presetId) ?? PREVIS_MOVES[0]!;
    const dur = Math.max(2, Math.min(15, Math.round(shotSeconds ?? seconds ?? 5)));
    actions.edit((d) => {
      const s = d.shots.find((x) => x.id === shot.id);
      if (!s) return;
      s.blockout = {
        beats: [{ id: preset.id, label: preset.label, duration: dur, component: "kit:Previs", props: { move: preset.id } }],
        mode: blockoutMode,
        note: preset.summary,
      };
    });
  };

  const askAgentBlockoutTweak = () => {
    const extra = tweakText.trim();
    if (!extra) return;
    const target = shot ? `shot ${shot.id}` : "this idea";
    setTweakText("");
    void answer({
      text: `On ${target}'s 3D camera blockout: ${extra}. Update it with set_blockout (never create a separate cut) and hand off a blockout review.`,
    });
  };

  const sendBlockoutBrief = (brief: string, presetId?: string) => {
    const target = shot ? `shot ${shot.id}` : "this shot";
    void answer({
      text: formatBlockoutAgentPrompt({
        target,
        brief,
        presetId,
        hasExisting: hasShotBlockout,
        durationSeconds: shotSeconds ?? seconds,
      }),
    });
  };

  const currentPrevisMove =
    shot?.blockout?.beats.length === 1 && shot.blockout.beats[0]?.component === "kit:Previs"
      ? (shot.blockout.beats[0]?.props?.move as string | undefined)
      : undefined;
  const suggestedMove = suggestedPreset ? PREVIS_BY_ID.get(suggestedPreset) : undefined;
  const defaultBlockoutBrief = prompt.trim() || (shot ? shotPrompt(shot, "video") : "") || shot?.intent || shot?.label || "";

  const make = async () => {
    setError("");
    setSending(true);
    const baseAsk: MakeAsk = finalizing
      ? {
          op: "video",
          cut: cutId,
          ...(shot ? { shot: shot.id } : {}),
          quality: "final",
          count: 1,
          fromDraft: activeDraft!.asset.id,
        }
      : {
          op,
          cut: cutId,
          prompt: prompt.trim(),
          count,
          ...(shot ? { shot: shot.id } : { aspect }),
          ...(activeRefs.length ? { refs: activeRefs } : {}),
          ...(activeIncludeCast ? { includeCastRefs: true } : {}),
          ...(op === "video"
            ? {
                ...pickOf(modelPick, chosenFit),
                quality,
                ...(activeStart ? { start: activeStart } : {}),
                end: activeEnd ?? null,
                drive: inputMode === "drive" && drive ? drive : null,
                speech: inputMode === "speech" ? {} : null,
                ...(inputMode === "speech" && speechDub && showingVideo ? { clip: "take" as const } : {}),
                camera:
                  inputMode === "blockout"
                    ? hasShotBlockout
                      ? { blockout: true, mode: blockoutMode }
                      : legacyCut
                        ? { cut: legacyCut, mode: blockoutMode }
                        : null
                    : null,
                audioRefs: activeAudioRefs.length ? activeAudioRefs : null,
                videoRefs: videoInput,
                ...(effectiveSeconds ? { seconds: effectiveSeconds } : {}),
              }
            : {}),
        };
    const payload =
      op === "image"
        ? comparingStills
          ? { asks: activeStillPicks.map((raw, i) => ({ ...baseAsk, ...pickOf(raw, stillFits[i]) })) }
          : { ...baseAsk, ...pickOf(stillPicks?.length ? primaryPick : "", chosenFit) }
        : baseAsk;
    try {
      await actions.flushSave();
      const res = await fetch(`/api/projects/${projectId}/make`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(payload) });
      const j = (await res.json()) as { jobs?: MakeJob[]; error?: string };
      if (!res.ok || !j.jobs) throw new Error(j.error ?? `${res.status}`);
      onStarted(j.jobs, shot?.id);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setSending(false);
    }
  };

  const aspectModel = op === "video" ? pickedCatalogModel : musePictures ? catalogModel : undefined;
  const modelAspects = aspectModel?.aspects.filter((a) => a !== "any") ?? [];
  const aspects = [...new Set([...p.formats.map((f) => aspectOf(f.width, f.height)), "16:9", "9:16", "1:1", "4:5", ...modelAspects, aspect])];
  const what = op === "image" ? (count === 1 ? "still" : "stills") : `${quality} ${count === 1 ? "clip" : "clips"}`;
  const missingBlockout = op === "video" && inputMode === "blockout" && !hasShotBlockout && !legacyCut;
  const missingStart = op === "video" && (inputMode === "board" || inputMode === "drive") && !activeStart && !activeEnd;
  const missingDrive = op === "video" && inputMode === "drive" && !drive;
  const totalCount = comparingStills ? count * stillFits.length : finalizing ? 1 : count;
  const totalCostLabel = comparingStills ? stillPrice : chosenFit?.usd !== undefined ? cost(chosenFit) : "";
  const canSubmit = finalizing
    ? !!chosenFit && !sending
    : (op === "image" ? stillFits.length > 0 : !!chosenFit) && !!prompt.trim() && !sending && !missingBlockout && !missingDrive && !invalidClip && !overLimit;

  const roleTag = (role?: string) => (role === "face-sheet" ? "360° face" : role === "portrait" ? "face" : role === "outfit" ? "outfit" : role === "composite" ? "face+outfit" : "");
  const flightPics: { id: string; part: string; label: string }[] = [
    ...(activeStart ? [{ id: activeStart, part: "Starts from", label: p.assets.find((a) => a.id === activeStart)?.label ?? activeStart }] : []),
    ...(activeEnd ? [{ id: activeEnd, part: "Ends on", label: p.assets.find((a) => a.id === activeEnd)?.label ?? activeEnd }] : []),
    ...activeRefs.map((id, idx) => ({
      id,
      part: op === "video" && inputMode === "refs" && idx === 0 ? "Scene ref" : "Reference",
      label: p.assets.find((a) => a.id === id)?.label ?? id,
    })),
    ...clipRows.map(({ ref, asset, from, to, label }) => ({ id: ref.asset, part: label, label: `${asset?.label ?? ref.asset} · ${from}–${to}s` })),
    ...autoCastPics.map((x) => {
      const r = roleTag(x.role);
      return { id: x.asset, part: r ? `@${x.use.id} · ${r}` : `@${x.use.id}`, label: x.composite ? `${x.use.member.name} (composited face + outfit)` : x.use.member.name };
    }),
  ];

  const dropAsset = (slot: "start" | "end" | "ref") => ({
    onDragOver: (e: React.DragEvent) => {
      if (!e.dataTransfer.types.includes(ASSET_DRAG)) return;
      e.preventDefault();
      setOverSlot(slot);
    },
    onDragLeave: () => setOverSlot(undefined),
    onDrop: (e: React.DragEvent) => {
      setOverSlot(undefined);
      const a = p.assets.find((x) => x.id === e.dataTransfer.getData(ASSET_DRAG));
      if (!a || a.kind !== "image") return;
      e.preventDefault();
      if (slot === "start") setStart(a.id);
      else if (slot === "end") setEnd(a.id);
      else if (!refs.includes(a.id) && activeRefs.length < Math.max(1, refCap)) {
        if (op === "video" && inputMode === "board" && !pickedCatalogModel?.takes.startWithRefs && catalogModel?.takes.startWithRefs) setModelPick(catalogModel.id);
        setRefs([...refs, a.id]);
      }
    },
  });

  return (
    <div className="make-page create-page">
      <header className="page-head">
        <button className="back" onClick={onClose}>
          <Icon name="back" size={12} /> {launch.backLabel ?? "Back"}
        </button>
        <h2>Create {op === "image" ? "stills" : "video"}</h2>
        <select className="create-target" value={shotId} onChange={(e) => changeShot(e.target.value)} aria-label="Target">
          <option value="">Standalone (Library)</option>
          {shotsToMake(p).map((s) => (
            <option key={s.id} value={s.id}>
              Shot {s.id}: {(s.label ?? shotPrompt(s)).slice(0, 42)}
            </option>
          ))}
        </select>
        <div className="segmented">
          <button
            className={op === "image" ? "on" : ""}
            onClick={() => {
              setOp("image");
              setCount(2);
            }}
          >
            Stills
          </button>
          <button
            className={op === "video" ? "on" : ""}
            onClick={() => {
              setOp("video");
              setCount(1);
              if (inputMode === "text" && start && allowedModes.includes("board")) setInputMode("board");
            }}
          >
            Video
          </button>
        </div>
        {op === "video" && (
          <select
            value={quality}
            onChange={(e) => {
              const next = e.target.value as Quality;
              setQuality(next);
              if (next !== "final") setFromDraftId(undefined);
              else setOptOutDraft(false);
            }}
            aria-label="Quality"
          >
            <option value="rough">Rough</option>
            <option value="final">Final</option>
          </select>
        )}
        <span className="spacer" />
      </header>

      {launch.plan && (
        <section className="create-plan-banner">
          <div className="create-plan-head">
            <strong className="small">Suggested workflow</strong>
            {launch.plan.by && <span className="dim small">· planned by {launch.plan.by.model ?? launch.plan.by.agent}</span>}
          </div>
          <p className="small">{launch.plan.rationale}</p>
          {launch.plan.steps && launch.plan.steps.length > 1 && (
            <div className="create-plan-steps">
              {launch.plan.steps.map((st, i) => (
                <button key={i} className={`create-step ${activeStep === i ? "on" : ""}`} onClick={() => applyStep(i, st.draft)}>
                  <strong>{st.label}</strong>
                  {st.costHint && <span className="dim small"> · {st.costHint}</span>}
                  {st.detail && <span className="dim small create-step-detail">{st.detail}</span>}
                </button>
              ))}
            </div>
          )}
        </section>
      )}

      <div className="create-cols">
        <section className="create-main">
          {finalizing && activeDraft ? (
            <div className="create-section">
              <div className="create-section-head">
                <h4>Finalize 480p draft at 1080p</h4>
                <div className="create-badges">
                  <span className="pill small">No re-roll</span>
                  {activeDraft.draft.daysLeft !== undefined && <span className="pill small">Expires in {activeDraft.draft.daysLeft}d</span>}
                </div>
              </div>
              <div className="slot-card slot-wide">
                <div className="slot-picked">
                  <img src={posterUrl(projectId, activeDraft.asset.id)} alt="" onError={hideBroken} />
                  <div className="slot-picked-meta">
                    <strong className="small">{activeDraft.asset.label ?? activeDraft.asset.id}</strong>
                    <span className="dim small">
                      {chosenFit ? `${chosenFit.label} on ${chosenFit.where}` : `${activeDraft.draft.label} (${activeDraft.draft.route})`}
                      {activeDraft.draft.seconds ? ` · ${activeDraft.draft.seconds}s` : ""}
                      {activeDraft.draft.cameraSeconds ? " · guided by reference video" : ""}
                    </span>
                    <p className="dim small">
                      Re-renders this exact 480p draft natively at 1080p using its saved provider draft ID — keeping its motion, framing, references and seed without re-uploading.
                    </p>
                    <div className="make-row">
                      <button
                        type="button"
                        className="small"
                        onClick={() => {
                          setFromDraftId(undefined);
                          setOptOutDraft(true);
                        }}
                      >
                        Generate a fresh 1080p clip instead
                      </button>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          ) : (
            <>
              {op === "video" && quality === "final" && shotDraftInfo && (
                <div className="make-row small">
                  <span className="dim">
                    This shot has a 480p {shotDraftInfo.draft.label} draft ({shotDraftInfo.asset.id}) that can be finalized at 1080p without re-rolling.
                  </span>
                  <button
                    type="button"
                    className="link small"
                    onClick={() => {
                      setOptOutDraft(false);
                      setFromDraftId(shotDraftInfo.asset.id);
                    }}
                  >
                    Finalize draft instead
                  </button>
                </div>
              )}
              {op === "video" && quality === "final" && !shotDraftInfo && shotShowingDraftState && !shotShowingDraftState.ok && (
                <p className="dim small">{shotShowingDraftState.reason}</p>
              )}
              {/* 1. Model & Route */}
          <div className="create-section">
            <div className="create-section-head">
              <h4>{comparingStills ? "Models" : "Model"}</h4>
              <div className="create-badges">
                {comparingStills ? (
                  <>
                    <span className="pill small">Comparing {stillFits.length} models</span>
                    {maxRefs > 0 && <span className="pill small">Up to {maxRefs} refs</span>}
                  </>
                ) : (
                  modelBadges(catalogModel, activeRoute).map((b) => (
                    <span key={b} className="pill small">
                      {b}
                    </span>
                  ))
                )}
              </div>
            </div>
            <div className="make-row">
              {op === "image" ? (
                <MultiModelPicker choices={choices} picks={stillPicks} onChange={setStillPicks} price={stillPrice} />
              ) : (
                <ModelPicker choices={choices} model={modelPick} setModel={selectModel} />
              )}
              {op === "video" && !shot && (
                <label className="small seconds" title="Clip length in seconds">
                  <input type="number" min={2} max={45} step={1} value={seconds} onChange={(e) => setSeconds(Math.max(2, Math.min(45, Number(e.target.value) || 5)))} />s
                </label>
              )}
              {!shot && !(op === "video" && activeStart) && (
                <select value={aspect} onChange={(e) => setAspect(e.target.value)} aria-label="Aspect ratio">
                  {aspects.map((a) => (
                    <option key={a} value={a}>
                      {a}
                    </option>
                  ))}
                </select>
              )}
            </div>
            {comparingStills && (
              <div className="cast-compare-chips small">
                {stillFits.map((f, i) => {
                  const raw = activeStillPicks[i]!;
                  return (
                    <span key={raw} className="chip" title={`${f.label} on ${f.where} · ${cost(f)}`}>
                      {f.label}
                      {pickOf(raw).via && <span className="dim"> ({f.where})</span>}
                      <button
                        className="link"
                        aria-label={`Remove ${f.label}`}
                        onClick={() => {
                          const next = activeStillPicks.filter((x) => x !== raw);
                          setStillPicks(next.length ? next : undefined);
                        }}
                      >
                        <Icon name="close" size={10} />
                      </button>
                    </span>
                  );
                })}
                <button className="link small" onClick={() => setStillPicks(undefined)}>
                  Reset to Auto
                </button>
              </div>
            )}
            {comparingStills ? (
              <p className="dim small">Each model runs in parallel and receives @cast references tailored to its format and ref limit automatically.</p>
            ) : (
              catalogModel?.note && <p className="dim small">{catalogModel.note} {(musePictures || activeRoute?.via === "muse-code") && activeRoute?.note}</p>
            )}
          </div>

          {/* 2. Video Directing Mode (adapts to model capabilities) */}
          {op === "video" && (
            <div className="create-section">
              <h4>How to direct this clip</h4>
              <div className="chips create-modes" role="radiogroup" aria-label="Directing method">
                {INPUT_MODES.map((m) => {
                  const supported = allowedModes.includes(m.id);
                  const museBoard = m.id === "board" && pickedModelId === "muse-video-2";
                  if (museBoard && !supported) return null;
                  return (
                    <button
                      key={m.id}
                      role="radio"
                      aria-checked={inputMode === m.id}
                      className={`chip ${inputMode === m.id ? "on" : ""} ${supported ? "" : "dim"}`}
                      onClick={() => {
                        setInputMode(m.id);
                        if (museBoard) setEnd(undefined);
                        if (pickedModelId && !supported) setModelPick("");
                        if ((m.id === "blockout" || m.id === "refs") && start && !refs.includes(start)) setRefs([start, ...refs]);
                        if (m.id === "drive" && !drive && clips.length) setDrive({ asset: clips[0]!.id, from: 0 });
                      }}
                      title={museBoard ? "Start from a single frame on fal" : m.hint}
                    >
                      {m.label}
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {/* 3. Dynamic Ingredient Slots */}
          <div className="create-section">
            <h4>Ingredients for {comparingStills ? `${stillFits.length} still models` : (catalogModel?.label ?? (op === "image" ? "stills" : "this clip"))}</h4>
            <div className="create-slots">
              {/* Start Frame slot (board / drive / talking-still speech) */}
              {op === "video" && (inputMode === "board" || inputMode === "drive" || (inputMode === "speech" && !(speechDub && showingVideo))) && (
                <div className={`slot-card ${overSlot === "start" ? "over" : ""}`} {...dropAsset("start")}>
                  <div className="slot-head">
                    <strong>{inputMode === "drive" ? "Character board (start frame)" : "Start frame (board)"}</strong>
                    {start && (
                      <button className="link small" onClick={() => setStart(undefined)}>
                        Clear
                      </button>
                    )}
                  </div>
                  {start ? (
                    <div className="slot-picked">
                      <img src={posterUrl(projectId, start)} alt="" onError={hideBroken} />
                      <div className="slot-picked-meta">
                        <span className="small">{p.assets.find((a) => a.id === start)?.label ?? start}</span>
                        <button className="link small" onClick={() => setPickingSlot("start")}>
                          Change…
                        </button>
                      </div>
                    </div>
                  ) : (
                    <div className="slot-empty">
                      <p className="dim small">{takesEnd && catalogModel?.takes.endOnly ? "Leave this empty to direct the shot toward the end frame alone." : "Settle a cheap board still first so framing, cast and lighting are locked before spending video tokens."}</p>
                      <div className="make-row">
                        <button
                          className="primary small"
                          onClick={() => {
                            setOp("image");
                            setModelPick("");
                            setCount(2);
                          }}
                        >
                          Make board stills first
                        </button>
                        {images.length > 0 && (
                          <button className="small" onClick={() => setPickingSlot("start")}>
                            Pick picture…
                          </button>
                        )}
                      </div>
                    </div>
                  )}
                </div>
              )}

              {/* End Frame slot (only when model & route support it) */}
              {takesEnd && (activeStart || catalogModel?.takes.endOnly) && (
                <div className={`slot-card ${overSlot === "end" ? "over" : ""}`} {...dropAsset("end")}>
                  <div className="slot-head">
                    <strong>End frame</strong> <span className="dim small">(optional)</span>
                    {end && (
                      <button className="link small" onClick={() => setEnd(undefined)}>
                        Clear
                      </button>
                    )}
                  </div>
                  {end ? (
                    <div className="slot-picked">
                      <img src={posterUrl(projectId, end)} alt="" onError={hideBroken} />
                      <div className="slot-picked-meta">
                        <span className="small">{p.assets.find((a) => a.id === end)?.label ?? end}</span>
                        <button className="link small" onClick={() => setPickingSlot("end")}>
                          Change…
                        </button>
                      </div>
                    </div>
                  ) : (
                    <button className="small" onClick={() => setPickingSlot("end")} disabled={!images.length}>
                      + Pick end frame…
                    </button>
                  )}
                </div>
              )}

              {/* 3D Camera Blockout slot */}
              {op === "video" && inputMode === "blockout" && (
                <div className="slot-card slot-wide">
                  <div className="slot-head">
                    <strong>3D Camera Blockout</strong>
                    <span className="spacer" />
                    <div className="segmented" role="group" aria-label="Blockout delivery mode">
                      <button
                        className={blockoutMode === "video" ? "on" : ""}
                        onClick={() => setBlockoutMode("video")}
                        title="Reference MP4 (Seedance 2.5 exact frame timing; bills blockout seconds too)"
                      >
                        Reference clip
                      </button>
                      <button
                        className={blockoutMode === "sheet" ? "on" : ""}
                        onClick={() => setBlockoutMode("sheet")}
                        title="4×4 16-frame storyboard sheet sent as a reference image (no video surcharge; works on Wan 3.0, MiniMax H3, HappyHorse & Seedance)"
                      >
                        16-frame sheet
                      </button>
                    </div>
                  </div>

                  {shot && hasShotBlockout ? (
                    <>
                      <div className="camera-preview" style={{ aspectRatio: `${format.width} / ${format.height}` }}>
                        <BlockoutPlayer pick={{ blockout: true, shot: shot.id, cut: cutId, mode: blockoutMode }} aspect={aspect} />
                      </div>
                      <p className="dim small">
                        Shot {shot.id}'s blockout ({blockoutDuration(shot.blockout!)}s) · an immutable snapshot will be saved with this take so you can always compare side by side.
                      </p>
                      <div className="make-row">
                        <PrevisPresetPicker
                          value={currentPrevisMove}
                          suggested={suggestedPreset}
                          placeholder="Custom blockout · Swap preset…"
                          onSelect={attachPresetBlockout}
                          onAskCustom={() => setAskBlockoutOpen(true)}
                          compact
                          ariaLabel="Swap camera preset"
                        />
                        <button type="button" className="small" onClick={() => setAskBlockoutOpen(true)}>
                          Edit brief…
                        </button>
                      </div>
                      <div className="make-row">
                        <MentionField
                          className="slot-tweak-input"
                          value={tweakText}
                          onChange={setTweakText}
                          placeholder='Quick tweak (e.g. "slower camera move", type @ for cast)…'
                          onKeyDown={(e) => e.key === "Enter" && tweakText.trim() && askAgentBlockoutTweak()}
                        />
                        <button className="small" disabled={!tweakText.trim()} onClick={askAgentBlockoutTweak}>
                          Ask agent
                        </button>
                      </div>
                    </>
                  ) : (
                    <div className="slot-empty">
                      {shot ? (
                        <>
                          <p className="dim small">Pick a 3D camera preset for shot {shot.id}, or write a custom brief for the agent to block it out.</p>
                          <div className="make-row previs-action-row">
                            <PrevisPresetPicker
                              suggested={suggestedPreset}
                              placeholder="Choose camera preset…"
                              onSelect={attachPresetBlockout}
                              onAskCustom={() => setAskBlockoutOpen(true)}
                              ariaLabel="Camera preset"
                            />
                            {suggestedMove && (
                              <button type="button" className="primary small" onClick={() => attachPresetBlockout(suggestedMove.id)}>
                                Use suggested: {suggestedMove.label}
                              </button>
                            )}
                            <button type="button" className="small" onClick={() => setAskBlockoutOpen(true)}>
                              Ask agent to block it out…
                            </button>
                          </div>
                        </>
                      ) : (
                        <p className="dim small">Pick a target shot above to attach a 1:1 camera blockout (or choose an existing legacy blockout cut below).</p>
                      )}
                      {legacyBlockouts.length > 0 && (
                        <div className="make-row small">
                          <span className="dim">Or legacy blockout cut:</span>
                          <select value={legacyCut} onChange={(e) => setLegacyCut(e.target.value)}>
                            <option value="">None</option>
                            {legacyBlockouts.map((c) => (
                              <option key={c.id} value={c.id}>
                                {c.name}
                              </option>
                            ))}
                          </select>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              )}

              {/* Driving Motion Clip slot */}
              {op === "video" && inputMode === "drive" && (
                <div className="slot-card slot-wide">
                  <div className="slot-head">
                    <strong>Driving movement clip</strong>
                  </div>
                  {clips.length ? (
                    <div className="make-row small">
                      <select
                        value={drive?.asset ?? clips[0]!.id}
                        onChange={(e) => setDrive({ asset: e.target.value, from: 0 })}
                        aria-label="Driving clip"
                      >
                        {clips.map((c) => (
                          <option key={c.id} value={c.id}>
                            {c.label ?? c.id}
                          </option>
                        ))}
                      </select>
                      <span>from</span>
                      <input
                        className="seconds"
                        type="number"
                        min={0}
                        step={0.1}
                        value={drive?.from ?? 0}
                        onChange={(e) => setDrive({ asset: drive?.asset ?? clips[0]!.id, from: Math.max(0, Number(e.target.value) || 0), to: drive?.to })}
                      />
                      <span>to</span>
                      <input
                        className="seconds"
                        type="number"
                        min={0}
                        step={0.1}
                        value={drive?.to ?? ""}
                        placeholder={String(round2((drive?.from ?? 0) + (effectiveSeconds ?? 5)))}
                        onChange={(e) => setDrive({ asset: drive?.asset ?? clips[0]!.id, from: drive?.from ?? 0, to: e.target.value ? Number(e.target.value) : undefined })}
                      />
                    </div>
                  ) : (
                    <p className="dim small">Record or import a reference clip of someone acting the movement out first.</p>
                  )}
                </div>
              )}

              {/* Speech / Lip-Sync slot */}
              {op === "video" && inputMode === "speech" && (
                <div className="slot-card slot-wide">
                  <div className="slot-head">
                    <strong>Voiced lines to lip-sync</strong>
                  </div>
                  {heardLines.length > 0 ? (
                    <>
                      <p className="small">
                        {heardLines.map((l) => `“${l.text}”`).join(" ")}
                        {heardLines.some((l) => !l.voiced) && <span className="warn"> Not voiced yet — narrate them first.</span>}
                      </p>
                      {showingVideo && (
                        <div className="segmented">
                          <button className={speechDub ? "on" : ""} onClick={() => setSpeechDub(true)}>
                            Redraw mouths in current clip
                          </button>
                          <button className={!speechDub ? "on" : ""} onClick={() => setSpeechDub(false)}>
                            Make board still talk
                          </button>
                        </div>
                      )}
                    </>
                  ) : (
                    <p className="dim small">Pick a shot that has voiced narration/dialogue lines playing over it.</p>
                  )}
                </div>
              )}

              {/* Helper in From board mode when prompt mentions @cast with sheets on a model that can't mix start frame + refs */}
              {op === "video" && inputMode === "board" && !!activeStart && !supportsStartWithRefs && !boardCastRefs && namedCastPics.length > 0 && (
                <div className="slot-card slot-wide slot-board-hint">
                  <div className="slot-head">
                    <strong>Want @cast reference sheets alongside this board?</strong>
                  </div>
                  <p className="dim small">
                    {catalogModel?.label ?? "Most video models"} locks the start frame without extra reference pictures. Switch to{" "}
                    <strong>References</strong> mode to send this board as a scene reference + your @cast sheets together (without locking frame 1), or lock the start frame + @cast sheets on{" "}
                    <strong>Kling 4.0</strong>.
                  </p>
                  <div className="make-row small">
                    <button
                      className="small"
                      onClick={() => {
                        setInputMode("refs");
                        if (start && !refs.includes(start)) setRefs([start, ...refs]);
                        setIncludeCastRefs(true);
                        if (pickedCatalogModel && !(pickedCatalogModel.takes.refs ?? 0)) setModelPick("");
                      }}
                    >
                      Use References mode (board + @cast)
                    </button>
                    <button
                      className="small"
                      onClick={() => {
                        setModelPick("kling-4");
                        setBoardCastRefs(true);
                        setRefs((prev) => prev.filter((id) => id !== start && id !== end));
                      }}
                    >
                      Lock start + @cast on Kling 4.0
                    </button>
                  </div>
                </div>
              )}

              {/* Reference Pictures slot (Stills, Video Refs, Blockout Camera, and Start + Refs on Kling 4.0) */}
              {showRefSlot && (
                <div className={`slot-card slot-wide ${overSlot === "ref" ? "over" : ""}`} {...dropAsset("ref")}>
                  <div className="slot-head">
                    <strong>
                      {op === "video" && inputMode === "board" ? "Reference pictures (with start frame)" : "Reference pictures"}{" "}
                      {refCap > 0 ? `(${activeRefs.length + autoCastPics.length} / ${refCap})` : "(not supported by this model)"}
                    </strong>
                    <span className="spacer" />
                    {refCap > 0 && (
                      <label className="slot-cast-toggle small" title="Automatically attach face and outfit sheets for @mentioned cast members alongside manual references">
                        <input
                          type="checkbox"
                          checked={activeIncludeCast}
                          onChange={(e) => {
                            if (op === "video" && inputMode === "board") setBoardCastRefs(e.target.checked);
                            else setIncludeCastRefs(e.target.checked);
                          }}
                        />
                        <span>Include @cast sheets</span>
                      </label>
                    )}
                    {activeRefs.length > 0 && (
                      <button
                        className="link small"
                        onClick={() => setRefs(op === "video" && inputMode === "board" ? refs.filter((x) => x === activeStart || x === activeEnd) : [])}
                      >
                        Clear manual
                      </button>
                    )}
                  </div>
                  {refCap === 0 ? (
                    <p className="dim small">{catalogModel?.label} generates from text only — switch models to pass reference pictures.</p>
                  ) : (
                    <>
                      <div className="slot-ref-strip">
                        {activeRefs.map((id, idx) => (
                          <span key={id} className="slot-ref-item" title={p.assets.find((a) => a.id === id)?.label ?? id}>
                            <img src={posterUrl(projectId, id)} alt="" onError={hideBroken} />
                            {musePictures ? <span className="slot-ref-tag">@Image{firstPicture + idx}</span>
                              : op === "video" && inputMode === "refs" && idx === 0 && <span className="slot-ref-tag">Scene ref</span>}
                            <button className="slot-ref-x" onClick={() => setRefs(refs.filter((x) => x !== id))} aria-label="Remove reference">
                              <Icon name="close" size={10} />
                            </button>
                          </span>
                        ))}
                        {autoCastPics.map((x, i) => {
                          const r = roleTag(x.role);
                          return (
                            <span
                              key={`${x.asset}-${x.role ?? i}-${i}`}
                              className="slot-ref-item auto"
                              title={x.composite ? `Auto-composited face + outfit for @${x.use.id} to fit ${refCap}-ref limit` : `Auto-attached from @${x.use.id}${r ? ` (${r})` : ""}`}
                            >
                              <img src={posterUrl(projectId, x.asset)} alt="" onError={hideBroken} />
                              <span className="slot-ref-tag">{r ? `@${x.use.id} ${r}` : `@${x.use.id}`}</span>
                            </span>
                          );
                        })}
                        {activeRefs.length < refCap && images.length > 0 && (
                          <button className="slot-ref-add" onClick={() => setPickingSlot("ref")} title="Add a reference picture (or drag from Media)">
                            <Icon name="add" size={14} />
                          </button>
                        )}
                      </div>
                      {op === "image" && !activeRefs.length && !autoCastPics.length && (
                        <p className="dim small">Mention @cast members in the prompt below to attach their sheets automatically, or drop/pick pictures here.</p>
                      )}
                      {clipLimits && inputMode === "refs" && (
                        <p className="dim small">Pictures guide the framing without locking it. For two keyframes, try “Open on @Image1 and end on @Image2.”</p>
                      )}
                      {op === "video" && !clipLimits && inputMode === "refs" && !activeRefs.length && !autoCastPics.length && (
                        <p className="dim small">Add a board or scene still here and mention @cast members below — both are sent as visual references with explicit roles (without locking frame 1).</p>
                      )}
                      {op === "video" && inputMode === "board" && !activeRefs.length && !autoCastPics.length && (
                        <p className="dim small">
                          {catalogModel?.label ?? "Kling 4.0"} lets you lock your start frame and still pass @cast sheets or scene refs (up to {refCap} more image{refCap === 1 ? "" : "s"}).
                        </p>
                      )}
                      {op === "video" && inputMode === "blockout" && !activeRefs.length && (
                        <p className="dim small">Add your shot's board or character sheets here so the model knows who and what replaces the grey stand-ins.</p>
                      )}
                    </>
                  )}
                </div>
              )}

              {op === "video" && inputMode === "refs" && (clipLimits || clipRows.length > 0) && (
                <div className="slot-card slot-wide">
                  <div className="slot-head">
                    <strong>Reference clips</strong>
                    {clipLimits && <span className="dim small">{clipRows.length} / {clipLimits.maxVideos} clips · {clipTotal} / {clipLimits.maxVideoSeconds}s</span>}
                    <span className="spacer" />
                    {clipRows.length > 0 && <button className="link small" onClick={() => setVideoRefs([])}>Clear</button>}
                  </div>
                  {clipLimits && (
                    <p className="dim small">Describe the change to @Video1 in your prompt. Each clip needs at least {minClip}s.</p>
                  )}
                  {clipRows.map(({ ref, asset, from, to, label }, i) => (
                    <div key={`${ref.asset}-${i}`} className="slot-picked">
                      <img src={posterUrl(projectId, ref.asset)} alt="" onError={hideBroken} />
                      <div className="slot-picked-meta">
                        <span className="small"><strong>{label}</strong> · {ref.label ?? asset?.label ?? ref.asset}{asset?.duration ? ` (${round2(asset.duration)}s)` : ""}</span>
                        <div className="make-row small">
                          {(["from", "to"] as const).map((edge) => (
                            <label key={edge}>{edge} <input
                              className="seconds" type="number" min={0} max={asset?.duration} step={0.1}
                              aria-label={`${label} ${edge} seconds`} value={edge === "from" ? from : to}
                              onChange={(e) => setVideoRefs(videoRefs.map((v, j) => i === j ? { ...v, [edge]: Number(e.target.value) } : v))}
                            /></label>
                          ))}
                          <span className="dim">s</span>
                        </div>
                        {ref.kind === "clip" && (
                          <label className="slot-cast-toggle small">
                            <input type="checkbox" checked={ref.keepAudio !== false}
                              onChange={(e) => setVideoRefs(videoRefs.map((v, j) => i === j ? { ...ref, keepAudio: e.target.checked } : v))}
                            />
                            Include clip audio
                          </label>
                        )}
                      </div>
                      <span className="spacer" />
                      <button className="icon" aria-label={`Remove ${label}`} onClick={() => setVideoRefs(videoRefs.filter((_, j) => j !== i))}>
                        <Icon name="close" size={10} />
                      </button>
                    </div>
                  ))}
                  {invalidClip && <span className="warn small">Check the trim points and minimum length for each clip.</span>}
                  {overLimit && <span className="warn small">Trim or remove a clip to fit the reference limits.</span>}
                  {clipLimits && (
                    <div className="make-row small">
                      {videoAssets.length ? (
                        <button className="small" onClick={() => setPickingSlot("video")} disabled={secondsLeft < minClip || clipRows.length >= (clipLimits.maxVideos ?? 0)}>
                          + Clip from Library…
                        </button>
                      ) : <span className="dim">Import a video to use it as a reference.</span>}
                    </div>
                  )}
                </div>
              )}
              {op === "video" && inputMode !== "refs" && videoRefs.length > 0 && (
                <p className="dim small">Reference clips are set aside. Switch to References to include them.</p>
              )}

              {/* Audio References slot (Video refs, blockout, or board with audio-capable model) */}
              {op === "video" && (inputMode === "refs" || inputMode === "blockout" || (inputMode === "board" && (!pickedModelId || !!audioLimits))) && (
                <div className="slot-card slot-wide">
                  <div className="slot-head">
                    <strong>
                      Audio references {audioLimits ? `(${audioRefs.length} / ${maxAudioRefs}, optional)` : "(Muse Video 2, MAGI-2, Seedance 2.5, Wan 3.0)"}
                    </strong>
                    {audioRefs.length > 0 && (
                      <button className="link small" onClick={() => setAudioRefs([])}>
                        Clear
                      </button>
                    )}
                  </div>
                  {audioRefs.length > 0 && (
                    <div className="slot-audio-list">
                      {audioRefs.map((ar, idx) => {
                        const info = describeAudioRef(ar);
                        return (
                          <span key={idx} className="slot-audio-chip">
                            <span className="pill small">{clipLimits && `@Audio${idx + 1} · `}{info.role}</span>
                            <span className="small">{info.text}</span>
                            <button
                              className="link small"
                              onClick={() => setAudioRefs(audioRefs.filter((_, j) => j !== idx))}
                              aria-label="Remove audio reference"
                            >
                              <Icon name="close" size={10} />
                            </button>
                          </span>
                        );
                      })}
                    </div>
                  )}
                  <div className="make-row small">
                    {hasShotMusic && (
                      <button
                        className="small"
                        disabled={audioRefs.length >= maxAudioRefs || audioRefs.some((a) => a === "music" || (typeof a === "object" && a.kind === "music"))}
                        onClick={() => addAudioRef("music")}
                        title="Sync motion to the cut's music over this shot (output audio muted so it never echoes)"
                      >
                        + Shot's music
                      </button>
                    )}
                    {heardLines.length > 0 && heardLines.every((l) => l.voiced) && (
                      <button
                        className="small"
                        disabled={audioRefs.length >= maxAudioRefs || audioRefs.some((a) => a === "speech" || (typeof a === "object" && a.kind === "speech"))}
                        onClick={() => addAudioRef("speech")}
                        title="Match lip movement and acting to the cut's voiced lines over this shot (output audio muted)"
                      >
                        + Shot's voiced lines
                      </button>
                    )}
                    {voiceCast.map((m) => (
                      <button
                        key={m.id}
                        className="small"
                        disabled={audioRefs.length >= maxAudioRefs || audioRefs.some((a) => typeof a === "object" && a.kind === "voice" && a.cast === m.id)}
                        onClick={() => addAudioRef({ kind: "voice", cast: m.id })}
                        title={`Match ${m.name}'s voice timbre for spoken dialogue`}
                      >
                        + @{m.id} voice
                      </button>
                    ))}
                    {audioAssets.length > 0 && (
                      <button className="small" disabled={audioRefs.length >= maxAudioRefs} onClick={() => setPickingSlot("audio")}>
                        + Audio from Library…
                      </button>
                    )}
                  </div>
                  {inputMode === "board" && !audioRefs.length && (
                    <p className="dim small">Adding reference audio switches to References mode and moves your board into Reference pictures automatically.</p>
                  )}
                </div>
              )}
            </div>
          </div>

          {/* 4. Prompt */}
          <div className="create-section">
            <h4>Prompt</h4>
            <MentionField
              multiline
              inputRef={promptRef}
              className="make-prompt create-prompt"
              rows={4}
              value={prompt}
              onChange={setPrompt}
              placeholder={
                op === "image"
                  ? "Describe one frame as a camera sees it. Type @ to pick cast and looks: @cat on the rainy fire escape, low angle, dawn light"
                  : inputMode === "blockout"
                    ? "Name each striped stand-in by color and describe the real set: The red capsule is @cat in a yellow raincoat on a wet stone alley…"
                    : "Describe what moves and how the camera moves. The board already sets who and where."
              }
              onKeyDown={(e) => (e.metaKey || e.ctrlKey) && e.key === "Enter" && canSubmit && void make()}
            />
            {(!!p.cast?.some((m) => m.kind !== "style") || unknownCast.length > 0 || styleMember) && (
              <div className="cast-chips">
                {p.cast
                  ?.filter((m) => m.kind !== "style")
                  .flatMap((m) => [
                    { id: m.id, title: m.about ?? m.name, variant: false },
                    ...(m.variants ?? []).map((v) => ({ id: `${m.id}/${v.id}`, title: v.about || `${m.name || m.id} (${v.id})`, variant: true })),
                  ])
                  .map((chip) => (
                    <button
                      key={chip.id}
                      type="button"
                      className={`chip ${chip.variant ? "variant" : ""} ${namedCast.some((u) => u.id === chip.id) ? "on" : ""}`}
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => insertChip(chip.id)}
                      title={chip.title}
                    >
                      @{chip.id}
                    </button>
                  ))}
                {styleMember && <span className="dim small">Style: {styleMember.name}</span>}
                {unknownCast.length > 0 && <span className="warn small">{unknownCast.map((id) => `@${id}`).join(", ")} isn't in the cast.</span>}
              </div>
            )}
          </div>
            </>
          )}
        </section>

        {/* Right Column: Flight Check */}
        <aside className="create-flight">
          <h4>Flight check</h4>
          {comparingStills ? (
            <div className="flight-models small">
              {stillFits.map((f, i) => (
                <div key={`${f.model}-${f.route}-${i}`} className="flight-model-row">
                  <span>
                    <strong>{f.label}</strong> <span className="dim">on {f.where}</span>
                  </span>
                  <span className="dim">{cost(f)}</span>
                </div>
              ))}
              {chosenFit?.aspect && <span className="dim">Aspect: {chosenFit.aspect}</span>}
            </div>
          ) : (
            <p className="dim small">
              {chosenFit ? (
                <>
                  <strong>{chosenFit.label}</strong> on {chosenFit.where}
                  {chosenFit.seconds ? ` · ${chosenFit.seconds}s` : ""}
                  {chosenFit.aspect ? ` · ${chosenFit.aspect}` : ""}
                </>
              ) : (
                "Pick a ready model and ingredients to estimate."
              )}
            </p>
          )}

          {finalizing && activeDraft ? (
            <div className="flight-sends">
              <span className="dim small">Finalizing draft (no re-upload)</span>
              <div className="flight-pics">
                <div className="flight-pic" title={activeDraft.asset.label ?? activeDraft.asset.id}>
                  <img src={posterUrl(projectId, activeDraft.asset.id)} alt="" onError={hideBroken} />
                  <span>480p draft</span>
                </div>
              </div>
            </div>
          ) : (
            (flightPics.length > 0 || (op === "video" && inputMode === "blockout" && (hasShotBlockout || legacyCut)) || activeAudioRefs.length > 0) && (
              <div className="flight-sends">
                <span className="dim small">Will upload</span>
                <div className="flight-pics">
                  {flightPics.map((fp, i) => (
                    <div key={`${fp.id}-${i}`} className="flight-pic" title={fp.label}>
                      <img src={posterUrl(projectId, fp.id)} alt="" onError={hideBroken} />
                      <span>{fp.part}</span>
                    </div>
                  ))}
                  {op === "video" && inputMode === "blockout" && (hasShotBlockout || legacyCut) && (
                    <div className="flight-pic blockout">
                      <span>{blockoutMode === "sheet" ? "16-frame sheet" : "Blockout MP4"}</span>
                    </div>
                  )}
                  {activeAudioRefs.map((ar, i) => {
                    const info = describeAudioRef(ar);
                    return (
                      <div key={`audio-${i}`} className="flight-pic audio" title={`${info.role}: ${info.text}`}>
                        <span>
                          {info.role}: {info.text}
                        </span>
                      </div>
                    );
                  })}
                </div>
              </div>
            )
          )}

          {!finalizing && op === "video" && absent.length > 0 && (
            <p className="warn small">
              {absent.join(", ")} {absent.length === 1 ? "isn't" : "aren't"} in this clip's pictures, so the model would invent them.
            </p>
          )}
          {!finalizing && missingStart && <p className="dim small">No board still attached yet — starting from a settled still usually gives much better results.</p>}
          {!finalizing && missingBlockout && <p className="warn small">Attach a camera blockout preset (or ask the agent for one) before generating.</p>}
          {(error || problem) && <p className="warn small">{error || problem}</p>}
          {!finalizing && <WhyNot choices={choices} />}

          <div className="flight-foot">
            <div className="make-row">
              {finalizing ? (
                <span className="dim small">1080p final</span>
              ) : (
                <>
                  <span className="dim small">{comparingStills ? "Takes each" : "Takes"}</span>
                  <span className="stepper">
                    <button disabled={count <= 1} onClick={() => setCount(count - 1)} aria-label="One fewer">
                      <Icon name="minus" size={10} />
                    </button>
                    <span>{count}</span>
                    <button disabled={count >= 4} onClick={() => setCount(count + 1)} aria-label="One more">
                      <Icon name="add" size={10} />
                    </button>
                  </span>
                </>
              )}
              <span className="spacer" />
              {totalCostLabel && <strong className="small">{totalCostLabel}</strong>}
            </div>
            <button className="primary create-go" disabled={!canSubmit} onClick={() => void make()} title="Start generating (⌘ Enter)">
              {sending
                ? "Starting…"
                : finalizing
                  ? "Finalize draft at 1080p"
                  : comparingStills
                    ? `Make ${totalCount} stills (${count} × ${stillFits.length} models)`
                    : `Make ${count} ${what}`}
              {totalCostLabel && !sending ? ` · ${totalCostLabel}` : ""}
            </button>
          </div>
        </aside>
      </div>

      {/* Inline reference picker */}
      {pickingSlot && (
        <div className="modal-back" onClick={() => setPickingSlot(undefined)}>
          <div className="modal asset-pick-modal" onClick={(e) => e.stopPropagation()}>
            <div className="make-row">
              <h3>
                {pickingSlot === "audio"
                  ? "Pick reference audio"
                  : pickingSlot === "video" ? "Pick a reference clip"
                  : `Pick a picture for ${pickingSlot === "start" ? "start frame" : pickingSlot === "end" ? "end frame" : "reference"}`}
              </h3>
              <span className="spacer" />
              {pickingSlot === "audio" && (
                <select value={audioRole} onChange={(e) => setAudioRole(e.target.value as AudioRefRole)} aria-label="Audio role">
                  <option value="voice">Voice timbre</option>
                  <option value="music">Music / beat</option>
                  <option value="dialogue">Spoken dialogue</option>
                  <option value="ambience">Ambience</option>
                </select>
              )}
              <button className="icon" onClick={() => setPickingSlot(undefined)} aria-label="Close">
                <Icon name="close" size={12} />
              </button>
            </div>
            <div className="asset-pick-grid">
              {pickingSlot === "audio"
                ? audioAssets.map((aud) => (
                    <button
                      key={aud.id}
                      className="asset-pick-card"
                      onClick={() => {
                        addAudioRef({ kind: "asset", asset: aud.id, role: audioRole });
                        setPickingSlot(undefined);
                      }}
                      title={aud.label ?? aud.id}
                    >
                      <span className="pill small">{aud.kind}</span>
                      <span className="small">{aud.label ?? aud.id}</span>
                      {aud.duration !== undefined && <span className="dim small">{round2(aud.duration)}s</span>}
                    </button>
                  ))
                : pickingSlot === "video" ? videoAssets.map((clip) => (
                    <button
                      key={clip.id}
                      className="asset-pick-card"
                      disabled={(clip.duration ?? Infinity) < minClip}
                      onClick={() => {
                        const to = Math.min(clip.duration ?? Infinity, secondsLeft, Math.max(minClip, effectiveSeconds ?? minClip));
                        setVideoRefs([...videoRefs, { kind: "clip", asset: clip.id, from: 0, to }]);
                        setPickingSlot(undefined);
                      }}
                      title={clip.label ?? clip.id}
                    >
                      <img src={posterUrl(projectId, clip.id)} loading="lazy" alt="" onError={hideBroken} />
                      <span className="small">{clip.label ?? clip.id}</span>
                      {clip.duration !== undefined && <span className="dim small">{round2(clip.duration)}s{clip.duration < minClip ? " · too short" : ""}</span>}
                    </button>
                  )) : images.map((img) => (
                    <button
                      key={img.id}
                      className="asset-pick-card"
                      onClick={() => {
                        if (pickingSlot === "start") setStart(img.id);
                        else if (pickingSlot === "end") setEnd(img.id);
                        else if (!refs.includes(img.id)) {
                          if (op === "video" && inputMode === "board" && !pickedCatalogModel?.takes.startWithRefs && catalogModel?.takes.startWithRefs) setModelPick(catalogModel.id);
                          setRefs([...refs, img.id]);
                        }
                        setPickingSlot(undefined);
                      }}
                      title={img.label ?? img.id}
                    >
                      <img src={posterUrl(projectId, img.id)} loading="lazy" alt="" onError={hideBroken} />
                      <span className="small">{img.label ?? img.id}</span>
                    </button>
                  ))}
            </div>
          </div>
        </div>
      )}
      <AskBlockoutDialog
        open={askBlockoutOpen}
        title={shot ? (hasShotBlockout ? `Update blockout for shot ${shot.id}` : `Block out shot ${shot.id}`) : "Ask agent for a blockout"}
        durationSeconds={shotSeconds ?? seconds}
        initialBrief={hasShotBlockout ? (shot?.blockout?.note || defaultBlockoutBrief) : defaultBlockoutBrief}
        initialPreset={currentPrevisMove ?? suggestedPreset}
        hasExistingBlockout={hasShotBlockout}
        onClose={() => setAskBlockoutOpen(false)}
        onSend={sendBlockoutBrief}
      />
    </div>
  );
}
