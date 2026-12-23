/**
 * The one composition behind every beatsheet project: the studio plays it live and the renderer exports it. It draws
 * straight from project.json, so a drag in the timeline and an agent's edit show up the same way.
 */
import {
  brandLook,
  captionPhrases,
  centreOn,
  cover,
  cutWords,
  keyed,
  keyValue,
  rampSteps,
  type CutWord,
  type Layout,
  type SaidWord,
  pictureOf,
  resolveTimeline,
  sceneProps,
  isBuiltinSfx,
  SFX_SECONDS,
  subjectAt,
  subjectFocus,
  transitionOverlap,
  versionAt,
  type Asset,
  type Captions as CaptionSettings,
  type ClipEffect,
  type Cover,
  type Grade,
  type LayoutBox,
  type Look,
  type Motion,
  type Project,
  type ResolvedSfx,
  type ResolvedShot,
  type SceneEvent,
  type Shot,
  type SubjectTrack,
  type Timeline,
  type Track,
} from "@beatsheet/schema";
import { useEffect, useId, useMemo, useState, type CSSProperties, type ReactNode } from "react";
import { AbsoluteFill, Audio, continueRender, delayRender, Freeze, getRemotionEnvironment, Img, interpolate, OffthreadVideo, Sequence, useCurrentFrame, useVideoConfig } from "remotion";
import { Grain, SceneContext, type SceneInfo } from "./kit/index.tsx";
import { GradeDefs, gradeFilter, Vignette } from "./grade.tsx";
import { Handover } from "./handover.tsx";
import { devicePose, screenBox, type ScreenBox } from "./kit/device-pose.ts";
import { timedMoves, type DeviceProps } from "./kit/device.tsx";
import { wordTime } from "./kit/scene.tsx";
import { RenderingInsert, SceneComponent } from "./runtime.tsx";

export type MediaQuality = "proxy" | "original";
export type VideoProps = {
  project: Project;
  format: string;
  /** Where media is served, e.g. /media/july-4 in the studio or http://localhost:4321/media/july-4 when rendering. */
  mediaBase: string;
  quality: MediaQuality;
  /** Changes when the project's scene code changes, so scenes reload. */
  codeVersion?: string;
  /** Only this part of the sound plays (a track's id, or voice, music or sfx): the studio's solo, never saved. */
  solo?: string;
  /** The words said in the cut's clips, by asset (their transcripts), for captions of what's said on camera. */
  words?: Record<string, SaidWord[]>;
  /** Nothing behind the picture where nothing's drawn (an export that keeps transparency), rather than black. */
  transparent?: boolean;
  /** One designed layer for an editable timeline export, isolated on transparency. */
  insertShot?: string;
  /** When set during review_cut still renders, measures rendered text/media/error boxes and logs BS_LAYOUT JSON. */
  auditLayout?: boolean;
  /** Emitted timestamps from coded scenes' `events(props, duration, ctx)` exports, keyed by shot id. */
  sceneEvents?: Record<string, SceneEvent[]>;
};

/** How loud a part of the mix plays: its level in the cut, off when it's muted or another part is soloed. */
export type Loudness = { gain: number; muted: boolean };
export function loudnessOf(project: Project, part: string, solo?: string): Loudness {
  const track = project.tracks.find((t) => t.id === part);
  const own = track ? { gain: track.gain, muted: track.muted } : project.mix?.[part as "voice" | "music" | "sfx"];
  return { gain: own?.gain ?? 1, muted: !!own?.muted || (!!solo && solo !== part) };
}

export function assetUrl(base: string, a: Asset, quality: MediaQuality): string {
  if (quality === "proxy" && a.kind === "video") return `${base}/asset/${a.id}/proxy`;
  if (quality === "proxy" && a.kind === "image") return `${base}/asset/${a.id}/image`;
  return `${base}/asset/${a.id}/original`;
}
export const fileUrl = (base: string, path: string) => `${base}/file/${encodeURIComponent(path)}`;
/** Where a clip's sound plays from: its pitch-shifted or cleaned sound once processed, else its own file. */
export const soundUrl = (base: string, a: Asset, quality: MediaQuality) => (a.pitch || a.cleaned ? `${base}/asset/${a.id}/sound` : assetUrl(base, a, quality));

/** Size, frame rate and length of the composition for a project in one format. */
export function metadataFor(props: VideoProps) {
  const fmt = props.project.formats.find((f) => f.id === props.format) ?? props.project.formats[0]!;
  const tl = resolveTimeline(props.project, fmt.id, { sceneEvents: props.sceneEvents });
  const seconds = Number.isFinite(tl.duration) && tl.duration > 0 ? tl.duration : 1;
  return { width: fmt.width, height: fmt.height, fps: fmt.fps, durationInFrames: Math.max(1, Math.ceil(seconds * fmt.fps)) };
}

/** Evaluates fade-in, fade-out, and piecewise dB envelope automation for a shaped SFX or bed cue at frame `fr`. */
function sfxGainAt(x: ResolvedSfx, fr: number, durFrames: number, fps: number, baseGain: number): number {
  const tRel = fr / fps;
  const durSec = durFrames / fps;
  const fadeIn = x.fadeIn && x.fadeIn > 0 ? Math.min(1, Math.max(0, tRel / x.fadeIn)) : 1;
  const fadeOut = x.fadeOut && x.fadeOut > 0 ? Math.min(1, Math.max(0, (durSec - tRel) / x.fadeOut)) : 1;
  let envGain = 1;
  if (x.env?.length) {
    const tAbs = Math.max(0, x.t) + tRel;
    const pts = x.env;
    let db = pts[0]!.db;
    if (tAbs <= pts[0]!.t) {
      db = pts[0]!.db;
    } else if (tAbs >= pts[pts.length - 1]!.t) {
      db = pts[pts.length - 1]!.db;
    } else {
      for (let i = 0; i < pts.length - 1; i++) {
        const a = pts[i]!;
        const b = pts[i + 1]!;
        if (tAbs >= a.t && tAbs <= b.t) {
          const span = b.t - a.t;
          const u = span > 1e-6 ? (tAbs - a.t) / span : 0;
          db = a.db + (b.db - a.db) * u;
          break;
        }
      }
    }
    envGain = Math.pow(10, db / 20);
  }
  return Math.max(0, baseGain * fadeIn * fadeOut * envGain);
}

export const BeatsheetVideo: React.FC<VideoProps> = ({ project, format, mediaBase, quality, codeVersion, solo, words, transparent, insertShot, auditLayout, sceneEvents }) => {
  const { fps } = useVideoConfig();
  const tl = useMemo(() => resolveTimeline(project, format, { sceneEvents }), [project, format, sceneEvents]);
  const assets = useMemo(() => new Map(project.assets.map((a) => [a.id, a])), [project]);
  const shots = useMemo(() => new Map(project.shots.map((s) => [s.id, s])), [project]);
  const f = (t: number) => Math.round(t * fps);
  const hasMusic = tl.cues.length > 0;
  const underlay = useMemo(() => underlayFinder(project, tl), [project, tl]);
  const look = useMemo(() => brandLook(project), [project]);
  const duck = useMemo(() => ducker(tl, project.music?.duck), [tl, project.music?.duck]);
  const scene = { project, look, tl, assets, base: mediaBase, quality, format, codeVersion };
  const music = loudnessOf(project, "music", solo), voice = loudnessOf(project, "voice", solo), sfx = loudnessOf(project, "sfx", solo);

  // Resolve the full cut so the scene still sees its own local clock, words and beats. Only draw
  // the requested layer. The receiving editor owns transitions, the audio mix and adjacent layers.
  if (insertShot !== undefined) {
    const r = tl.shots.find((s) => s.id === insertShot);
    const shot = shots.get(insertShot);
    const track = project.tracks.find((t) => t.id === r?.track);
    if (!r || !shot || !track || track.hidden || !(r.end > r.start) || (shot.content.kind !== "coded" && shot.content.kind !== "text")) {
      throw new Error(`Cannot render shot “${insertShot}” as a timeline clip.`);
    }
    return (
      <RenderingInsert.Provider value={true}>
        <LookFonts look={look} base={mediaBase} />
        <Sequence from={f(r.start)} durationInFrames={Math.max(1, f(r.end) - f(r.start))}>
          <Placed shot={shot}>
            <ShotView shot={shot} r={r} track={track} assets={assets} base={mediaBase} quality={quality} muteClips format={format} underlay={underlay} scene={scene} loud={{ muted: true, gain: 0 }} />
          </Placed>
        </Sequence>
      </RenderingInsert.Provider>
    );
  }

  return (
    <AbsoluteFill data-beatsheet-root="true" style={{ backgroundColor: transparent ? undefined : "#000" }}>
      <LookFonts look={look} base={mediaBase} />
      {auditLayout && <LayoutAuditProbe />}
      {project.tracks.map((track) => {
        if (track.hidden) return null;
        const list = tl.shots.filter((r) => r.track === track.id && Number.isFinite(r.start) && Number.isFinite(r.end) && r.end > r.start);
        return list.map((r, k) => {
          const shot = shots.get(r.id)!;
          // The next shot coming in with a move they share: this one carries on under it for as long as that takes.
          const meets = (a: ResolvedShot | undefined, b: ResolvedShot | undefined) => !!a && !!b && Math.abs(b.start - a.end) < 0.01;
          const next = meets(r, list[k + 1]) ? shots.get(list[k + 1]!.id) : undefined;
          const tail = transitionOverlap(next);
          const before = meets(list[k - 1], r) ? list[k - 1] : undefined;
          const fmt = project.formats.find((x) => x.id === format) ?? project.formats[0]!;
          const screenOf = (into: Shot | undefined, from: ResolvedShot | undefined) => (into?.transition?.kind === "expand" && typeof into.transition.from !== "object" && from ? deviceScreen(shots.get(from.id), from, tl, fmt.width, fmt.height) : undefined);
          return (
            // Premounting loads and seeks each shot's media a second early, so cuts don't stall playback.
            <Sequence key={r.id} from={f(r.start)} durationInFrames={Math.max(1, f(r.end + tail) - f(r.start))} premountFor={fps} name={`${r.id} ${shot.label ?? ""}`}>
              <Handover shot={shot} into={!!before} next={next} leavesAt={f(r.end) - f(r.start)} screen={screenOf(shot, before)} nextScreen={screenOf(next, r)}>
                <Placed shot={shot}>
                  <Entrance shot={shot} r={r} assets={assets} format={format} underlay={underlay}>
                    <ShotView shot={shot} r={r} track={track} assets={assets} base={mediaBase} quality={quality} muteClips={hasMusic} format={format} underlay={underlay} scene={scene} loud={loudnessOf(project, track.id, solo)} tail={tail} />
                  </Entrance>
                </Placed>
              </Handover>
            </Sequence>
          );
        });
      })}
      {/* J- and L-cuts: a clip's sound before or after its picture, played on its own. */}
      {project.tracks.map((track) =>
        tl.shots
          .filter((r) => r.track === track.id && Number.isFinite(r.start) && Number.isFinite(r.end))
          .map((r) => <ApartSound key={`sound-${r.id}`} shot={shots.get(r.id)!} r={r} assets={assets} base={mediaBase} quality={quality} muteClips={hasMusic} loud={loudnessOf(project, track.id, solo)} />),
      )}
      {look.grain ? <Grain amount={look.grain} /> : null}
      {project.captions && <CaptionsLayer tl={tl} project={project} settings={project.captions} look={look} words={words} />}
      {tl.cues.map((c) => {
        const a = assets.get(c.asset);
        if (!a || !Number.isFinite(c.start) || !Number.isFinite(c.end) || music.muted) return null;
        const dur = Math.max(1, f(c.end) - f(c.start));
        return (
          <Sequence key={c.id} from={f(c.start)} durationInFrames={dur} premountFor={fps} name={`music ${c.id}`}>
            <Audio
              src={assetUrl(mediaBase, a, "original")}
              onError={mediaError(a.label ?? a.id)}
              trimBefore={f(c.trackFrom)}
              // Fades in and out, and dips under the narration.
              volume={(fr) => music.gain * c.gain * Math.min(1, c.fadeIn ? fr / (c.fadeIn * fps) : 1, c.fadeOut ? (dur - fr) / (c.fadeOut * fps) : 1) * duck(c.start + fr / fps)}
            />
          </Sequence>
        );
      })}
      {tl.lines.map((l) => {
        const file = project.voice?.lines.find((x) => x.id === l.id)?.file;
        if (!file || voice.muted) return null;
        return (
          <Sequence key={l.id} from={f(l.start)} durationInFrames={f(l.end) - f(l.start) + 8} name={`voice ${l.id}`}>
            <Audio src={fileUrl(mediaBase, file)} volume={voice.gain} onError={mediaError(`line ${l.id}`)} />
          </Sequence>
        );
      })}
      {tl.sfx.map((x) => {
        if (!Number.isFinite(x.t) || sfx.muted) return null;
        const a = assets.get(x.sound);
        const file = a ? assetUrl(mediaBase, a, "original") : isBuiltinSfx(x.sound) ? `${mediaBase}/sfx/${x.sound}` : undefined;
        if (!file) return null;
        const pitch = x.pitch && x.pitch > 0 ? x.pitch : 1;
        // The engine resamples it: `playbackRate` would stretch the sound in time and leave its pitch where it was.
        const src = pitch === 1 ? file : `${file}?rate=${pitch}`;
        const natural = (a?.duration ?? SFX_SECONDS[x.sound as keyof typeof SFX_SECONDS] ?? 2) / pitch;
        const startSec = Math.max(0, x.t);
        const durSec =
          x.type === "bed"
            ? Math.max(0.1, (x.end !== undefined && Number.isFinite(x.end) ? x.end : tl.duration) - startSec)
            : x.dur !== undefined && x.dur > 0
              ? x.dur
              : Math.max(0.1, natural - (x.trimStart ?? 0) + 0.1);
        const durFrames = Math.max(1, f(durSec));
        const hasDynamicGain = !!(x.fadeIn || x.fadeOut || x.env?.length);
        const baseGain = x.gain * sfx.gain;
        return (
          <Sequence key={x.id} from={f(startSec)} durationInFrames={durFrames} name={`sound ${x.id}`}>
            <Audio
              src={src}
              trimBefore={x.trimStart ? f(x.trimStart) : undefined}
              loop={x.type === "bed" ? true : undefined}
              // Its fades and dips run over the whole bed, not again each time the sound loops.
              loopVolumeCurveBehavior="extend"
              volume={hasDynamicGain ? (fr) => sfxGainAt(x, fr, durFrames, fps, baseGain) : baseGain}
              onError={mediaError(`sound ${x.sound}`)}
            />
          </Sequence>
        );
      })}
    </AbsoluteFill>
  );
};

/** Where a kit:Device shot's display is as the shot ends, for the next one to grow out of. */
function deviceScreen(shot: Shot | undefined, r: ResolvedShot, tl: Timeline, width: number, height: number): ScreenBox | undefined {
  const c = shot?.content;
  if (c?.kind !== "coded" || c.component !== "kit:Device") return undefined;
  const props = sceneProps(c.props, shot!.knobs) as DeviceProps;
  const words = tl.lines.flatMap((l) => l.words.map((w) => ({ w: w.w, s: w.s - r.start, e: w.e - r.start, line: l.id })));
  const kind = props.kind ?? "laptop";
  const moves = timedMoves(props.moves, (w, nth) => wordTime(words, w, nth, r.end - r.start));
  return screenBox(kind, devicePose({ kind, view: props.view, moves, drift: props.drift, aspect: width / height }, r.end - r.start), width, height);
}

/**
 * How loud the music plays at time t: full, or `level` (0.35 unless the cut says) while the narration speaks, easing
 * down just before each line and back up just after.
 */
function ducker(tl: Timeline, level?: number) {
  const dip = level ?? 0.35;
  if (!tl.lines.length || dip >= 1) return () => 1;
  const spans = tl.lines.filter((l) => Number.isFinite(l.start)).map((l) => [l.start - 0.12, l.end + 0.2] as const);
  const ramp = 0.25;
  return (t: number) => {
    let w = 0;
    for (const [a, b] of spans) w = Math.max(w, Math.min(1, Math.max(0, Math.min((t - (a - ramp)) / ramp, (b + ramp - t) / ramp))));
    return 1 - w * (1 - dip);
  };
}

/** The look's own font files, loaded before anything draws with them. */
function LookFonts({ look, base }: { look: Look; base: string }) {
  const files = look.fontFiles ?? [];
  const key = JSON.stringify(files);
  const [handle] = useState(() => (files.length && getRemotionEnvironment().isRendering ? delayRender("Loading the look's fonts") : null));
  useEffect(() => {
    if (!files.length || typeof FontFace === "undefined") return void (handle !== null && continueRender(handle));
    let mounted = true;
    const live: FontFace[] = [];
    Promise.allSettled(
      files.map(async (f) => {
        const face = new FontFace(f.family, `url(${base}/project-file/${f.path.split("/").map(encodeURIComponent).join("/")})`, { weight: f.weight ?? "normal", style: f.style ?? "normal" });
        await face.load();
        if (mounted) {
          document.fonts.add(face);
          live.push(face);
        }
      }),
    )
      .then((results) => {
        for (const r of results) if (r.status === "rejected") console.error("beatsheet: a look font didn't load", r.reason);
      })
      .finally(() => handle !== null && continueRender(handle));
    return () => {
      mounted = false;
      for (const face of live) document.fonts.delete(face);
    };
  }, [base, key]); // eslint-disable-line react-hooks/exhaustive-deps
  return null;
}

/**
 * The narration on screen, a short phrase at a time, the word being spoken in the accent colour. Off while a shot that
 * already shows the same words (`captions: false`) plays.
 */
function CaptionsLayer({ tl, project, settings, look, words }: { tl: Timeline; project: Project; settings: CaptionSettings; look: Look; words: VideoProps["words"] }) {
  const frame = useCurrentFrame();
  const { fps, width, height } = useVideoConfig();
  const t = frame / fps;
  const phrases = useMemo(() => {
    const footage = captionWords(project, tl, words);
    const source = settings.source ?? (tl.lines.length ? "narration" : "footage");
    return phrasesOf(source === "footage" ? { ...tl, lines: [] } : tl, footage);
  }, [tl, project, words, settings.source]);
  const quiet = useMemo(() => {
    const off = new Set(project.shots.filter((s) => s.captions === false).map((s) => s.id));
    return tl.shots.filter((r) => off.has(r.id));
  }, [tl, project.shots]);
  if (quiet.some((r) => t >= r.start && t < r.end)) return null;
  const i = phrases.findIndex((p, k) => t >= p.from && t < (phrases[k + 1]?.from ?? p.until) && t < p.until);
  const phrase = phrases[i];
  if (!phrase) return null;
  const u = Math.min(width, height) / 1080;
  const size = 78 * u * (settings.size ?? 1);
  // The brand's highlight, else the usual caption yellow.
  const accent = look.colors?.accent ?? "#ffd60a";
  const upper = settings.uppercase ?? look.fonts?.caps ?? true;
  const pos = settings.position ?? "bottom";
  const highlight = (settings.style ?? "words") === "words";
  return (
    <AbsoluteFill
      data-beatsheet-role="caption"
      style={{
        justifyContent: pos === "top" ? "flex-start" : pos === "middle" ? "center" : "flex-end",
        alignItems: "center",
        padding: pos === "bottom" ? `0 ${70 * u}px ${height > width ? height * 0.2 : height * 0.1}px` : pos === "top" ? `${height * 0.12}px ${70 * u}px 0` : `0 ${70 * u}px`,
        pointerEvents: "none",
      }}
    >
      <div style={{ textAlign: "center", lineHeight: 1.05, fontFamily: look.fonts?.display ?? "Helvetica Neue, Arial, sans-serif", fontWeight: look.fonts?.displayWeight ?? 800, fontSize: size, textTransform: upper ? "uppercase" : "none" }}>
        {phrase.words.map((w, k) => {
          const on = highlight && t >= w.s && t < (phrase.words[k + 1]?.s ?? phrase.until);
          const pop = on ? 1 + 0.08 * Math.max(0, 1 - (t - w.s) / 0.12) : 1;
          return (
            <span
              key={k}
              style={{
                display: "inline-block",
                marginRight: "0.25em",
                color: on ? accent : "#fff",
                transform: `scale(${pop})`,
                WebkitTextStroke: `${Math.max(2, 7 * u)}px #111`,
                paintOrder: "stroke fill",
                textShadow: `0 ${6 * u}px ${18 * u}px rgba(0,0,0,0.45)`,
              }}
            >
              {w.w}
            </span>
          );
        })}
      </div>
    </AbsoluteFill>
  );
}

/** What's said, cut into phrases of a few words (the schema's captionPhrases), each shown from its first word to the next. */
export const phrasesOf = (tl: Timeline, footage?: CutWord[]) => captionPhrases(tl, footage);

/** The words captions show: the narration's, the footage's own (from its transcripts), or both, as the cut says. */
export function captionWords(project: Project, tl: Timeline, words: VideoProps["words"]): CutWord[] {
  const source = project.captions?.source ?? (tl.lines.length ? "narration" : "footage");
  if (source === "narration" || !words) return [];
  return cutWords(project, tl, (id) => words[id]);
}

type Underlay = { r: ResolvedShot; shot: Shot; asset: Asset };
export type FindUnderlay = (assetId: string, t: number) => Underlay | undefined;

/** Clip shots on picture tracks by asset, so a cut-out can line up over its source while both are on screen. */
export function underlayFinder(project: Project, tl: Timeline): FindUnderlay {
  const shots = new Map(project.shots.map((s) => [s.id, s]));
  const assets = new Map(project.assets.map((a) => [a.id, a]));
  const picture = new Set(project.tracks.filter((t) => t.kind === "picture").map((t) => t.id));
  const list = tl.shots
    .filter((r) => picture.has(r.track) && Number.isFinite(r.start) && Number.isFinite(r.end))
    .map((r) => ({ r, shot: shots.get(r.id)! }))
    .filter((x) => x.shot?.content.kind === "clip");
  return (assetId, t) => {
    const hit = list.find((x) => x.shot.content.kind === "clip" && x.shot.content.asset === assetId && t >= x.r.start - 1e-3 && t < x.r.end);
    return hit && { ...hit, asset: assets.get(assetId)! };
  };
}

type SceneEnv = { project: Project; look: Look; tl: Pick<Timeline, "lines" | "beats">; assets: Map<string, Asset>; base: string; quality: MediaQuality; format: string; codeVersion?: string; preview?: boolean };

function ShotView(props: {
  shot: Shot;
  r: ResolvedShot;
  track: Track;
  assets: Map<string, Asset>;
  base: string;
  quality: MediaQuality;
  muteClips: boolean;
  format: string;
  underlay: FindUnderlay;
  scene: SceneEnv;
  loud: Loudness;
  /** Seconds it carries on past its end, under a shot dissolving in. */
  tail?: number;
}) {
  const { shot, r, track, assets } = props;
  const c = shot.content;
  if (c.kind === "text") return <TextOverlay text={c.text} style={c.style} duration={r.end - r.start} look={props.scene.look} />;
  if (c.kind === "coded") return <CodedShot component={c.component} props={c.props} knobs={shot.knobs} grade={c.grade} r={r} env={props.scene} fallback={track.kind === "picture" ? <Card shot={shot} /> : undefined} />;
  const assetId = c.kind === "clip" ? c.asset : c.kind === "generated" ? c.take : undefined;
  const a = assetId ? assets.get(assetId) : undefined;
  if (!a || (a.kind !== "video" && a.kind !== "image")) return track.kind === "picture" ? <Card shot={shot} /> : <Chip shot={shot} />;
  const version = c.kind === "clip" && c.version ? assets.get(c.version) : undefined;
  return <Picture {...props} a={a} version={version} grade={props.scene.project.look?.grade} />;
}

/** A designed scene: what it knows about its shot (time, words, beats, look, assets), then the scene itself. */
function CodedShot({ component, props, knobs, grade, r, env, fallback }: {
  component: string;
  props?: Record<string, unknown>;
  knobs?: Shot["knobs"];
  grade?: Grade;
  r: Pick<ResolvedShot, "start" | "end">;
  env: SceneEnv;
  fallback?: ReactNode;
}) {
  const info = useMemo<SceneInfo>(() => {
    const words = env.tl.lines.flatMap((l) => l.words.map((w) => ({ w: w.w, s: w.s - r.start, e: w.e - r.start, line: l.id })));
    const beats = env.tl.beats.map((b) => ({ t: b.t - r.start, bar: b.bar }));
    return {
      start: r.start,
      duration: r.end - r.start,
      format: env.format,
      preview: env.preview,
      look: env.look,
      brand: env.project.brand,
      words,
      beats,
      assets: env.assets,
      assetUrl: (id: string, quality?: "original") => {
        const a = env.assets.get(id);
        // Even in the studio use the exact artwork. Photo proxies can flatten transparency.
        const logo = id === env.look.logo || Object.values(env.project.brand?.logos ?? {}).includes(id);
        return a ? assetUrl(env.base, a, logo || quality === "original" ? "original" : env.quality) : "";
      },
      fileUrl: (path: string) => `${env.base}/scene-file/${path.split("/").map(encodeURIComponent).join("/")}`,
      props: sceneProps(props, knobs),
      knobs,
    };
  }, [r.start, r.end, env, props, knobs]);
  const filter = gradeFilter(grade);
  const sceneEl = <SceneComponent component={component} codeBase={`${env.base}/code`} codeVersion={env.codeVersion} props={info.props} fallback={fallback} />;
  return (
    <SceneContext.Provider value={info}>
      {grade ? (
        <>
          <GradeDefs grade={grade} />
          <AbsoluteFill style={filter ? { filter } : undefined}>{sceneEl}</AbsoluteFill>
          <Vignette amount={grade.vignette} />
        </>
      ) : (
        sceneEl
      )}
    </SceneContext.Provider>
  );
}

/** Preview font files live in the same document as the project. Keep each kit's faces distinct
 * even when two versions supply different files with the same family name. */
function previewFonts(look: Look, scope: string): Look {
  if (!look.fontFiles?.length) return look;
  const aliases = new Map<string, string>();
  const fontFiles = look.fontFiles.map((f) => {
    const key = f.family.toLowerCase();
    const family = aliases.get(key) ?? `bs-preview-${scope}-${aliases.size}`;
    aliases.set(key, family);
    return { ...f, family };
  });
  const fonts = { ...look.fonts };
  for (const role of ["display", "body", "mono"] as const) {
    const families = fonts[role];
    if (families) fonts[role] = families.split(",").map((f) => aliases.get(f.trim().replace(/^["']|["']$/g, "").toLowerCase()) ?? f).join(",");
  }
  return { ...look, fonts, fontFiles };
}

export type BrandPreviewProps = {
  project: Project;
  mediaBase: string;
  /** Exact length in seconds, before the preview player rounds up to whole frames. */
  duration?: number;
  component: string;
  props?: Record<string, unknown>;
  knobs?: Shot["knobs"];
  codeVersion?: string;
};

/** A single graphic in a Player, using the same scene, fonts and clock as the timeline.
 * The preview never plays the project's soundtrack or requires a shot to be inserted. */
export function BrandPreview({ project, mediaBase, component, props, knobs, codeVersion, duration }: BrandPreviewProps) {
  const { width, height, fps, durationInFrames } = useVideoConfig();
  const scope = useId().replace(/\W/g, "");
  const look = useMemo(() => previewFonts(brandLook(project), scope), [project, scope]);
  const assets = useMemo(() => new Map(project.assets.map((a) => [a.id, a])), [project.assets]);
  const format = project.formats.find((f) => f.width === width && f.height === height)?.id ?? (height > width ? "vertical" : "horizontal");
  const env: SceneEnv = { project, assets, look, format, base: mediaBase, codeVersion, quality: "proxy", preview: true, tl: { lines: [], beats: [] } };
  return (
    <>
      <LookFonts look={look} base={mediaBase} />
      <CodedShot key={component} component={component} props={props} knobs={knobs} r={{ start: 0, end: duration ?? durationInFrames / fps }} env={env} />
    </>
  );
}

/**
 * How a picture sits in the frame `local` seconds into its shot: its crop (following a subject when the reframe says
 * so) and, for a cut-out on screen with its source, the source shot's crop and moment, so the two line up exactly.
 */
export function placement(shot: Shot, r: ResolvedShot, a: Asset, format: string, underlay: FindUnderlay, local: number, out: { width: number; height: number }) {
  const c = shot.content;
  const under = a.cutout ? underlay(a.cutout.of, r.start + local) : undefined;
  const placed = under ?? { r, shot, asset: a };
  const pc = placed.shot.content.kind === "clip" ? placed.shot.content : undefined;
  const speed = pc?.speed ?? (c.kind === "clip" ? c.speed ?? 1 : 1);
  // Seconds into the placed asset's file now (what its subjects are timed by).
  const sourceT = (placed.r.sourceIn ?? 0) + (r.start + local - placed.r.start) * speed;
  // A clip and a generated shot are framed the same way.
  const reframe = pc?.reframe?.[format] ?? pictureOf(c)?.reframe?.[format];
  const src = { width: placed.asset.width ?? a.width ?? out.width, height: placed.asset.height ?? a.height ?? out.height };
  const follow = reframe?.follow ? placed.asset.subjects?.find((x) => x.id === reframe.follow) : undefined;
  const focus = follow ? subjectFocus(follow, sourceT) : undefined;
  const pos = focus ? centreOn(src, out, focus) : reframe ? { x: reframe.x, y: reframe.y } : { x: 0.5, y: 0.5 };
  // Photos get a slow push in; a cut-out photo pushes in with its source, or holds still on its own.
  const pushes = a.kind === "image" && (!a.cutout || !!under) && !pictureOf(c)?.motion;
  const pushFrom = under ? under.r.start : r.start, pushLen = under ? under.r.end - under.r.start : r.end - r.start;
  const push = pushes ? interpolate(r.start + local - pushFrom, [0, Math.max(0.01, pushLen)], [1, 1.07], { extrapolateLeft: "clamp", extrapolateRight: "clamp" }) : 1;
  const zoom = (reframe?.zoom ?? 1) * push;
  // A cut-out clip plays the stretch of its own file that matches its source's moment.
  const trimSeconds = under && a.cutout ? Math.max(0, sourceT - local * speed - (a.cutout.from ?? 0)) : r.sourceIn ?? 0;
  return { pos, zoom, sourceT, speed, trimSeconds, cover: cover(src, out, pos, zoom) };
}

function Picture(props: { shot: Shot; r: ResolvedShot; a: Asset; version?: Asset; base: string; quality: MediaQuality; muteClips: boolean; format: string; underlay: FindUnderlay; grade?: Grade; loud: Loudness; tail?: number }) {
  const { shot, r, a, version, base, quality, muteClips, format, underlay, grade, loud, tail = 0 } = props;
  const frame = useCurrentFrame();
  const { fps, width, height } = useVideoConfig();
  const c = shot.content;
  const p = placement(shot, r, a, format, underlay, frame / fps, { width, height });
  const origin = `${p.pos.x * 100}% ${p.pos.y * 100}%`;
  const style: CSSProperties = {
    width: "100%",
    height: "100%",
    objectFit: "cover",
    objectPosition: origin,
    transformOrigin: origin,
    transform: p.zoom !== 1 ? `scale(${p.zoom})` : undefined,
  };
  const effects = !a.cutout ? pictureOf(c)?.effects : undefined;
  const ownVolume = c.kind === "clip" ? c.volume : undefined;
  // Its sound plays apart from the picture when it leads or trails it (a J- or L-cut): see ApartSound.
  const split = c.kind === "clip" && (!!c.lead || !!c.trail);
  const muted = a.cutout || loud.muted || split ? true : ownVolume === undefined ? muteClips : ownVolume === 0;
  const volume = clipVolume(shot, r, loud, fps, tail);
  // A version of the clip (restored, made again) shows in its place where it covers what the shot plays.
  const vAt = version && !a.cutout ? versionAt(version, a.id, r.sourceIn ?? 0, (r.sourceIn ?? 0) + (r.end - r.start) * p.speed) : undefined;
  const shown = vAt !== undefined ? version! : a;
  // The sound stays the clip's own, cleaned when it has been: then it plays beside the picture, which is muted.
  const apart = !a.cutout && (vAt !== undefined || !!a.cleaned);
  // The project's grade, then the shot's own grade, then its look (mono behind a cut-out, say).
  const own = c.kind === "clip" || c.kind === "generated" ? c.grade : undefined;
  style.filter = [gradeFilter(grade), gradeFilter(own), c.kind === "clip" && c.look ? LOOKS[c.look] : undefined].filter(Boolean).join(" ") || undefined;
  const motion = pictureOf(c)?.motion;
  const move = motion ? poseAt(motion, frame / fps / Math.max(0.01, r.end - r.start), width, height) : undefined;
  // In the player a file that won't load (still being made, gone missing) shows as a card; a render still fails on it.
  const [broken, setBroken] = useState("");
  const onError = getRemotionEnvironment().isPlayer ? (err?: unknown) => setBroken(err instanceof Error ? err.message : "it didn't load") : undefined;
  if (broken) return <MissingMedia asset={shown} why={broken} />;
  return (
    <AbsoluteFill style={{ overflow: "hidden", transform: move }}>
      <GradeDefs grade={grade} />
      {c.kind !== "text" && c.kind !== "coded" && c.kind !== "placeholder" && <GradeDefs grade={c.grade} />}
      {a.kind === "image" ? (
        <Img src={assetUrl(base, a, quality)} style={style} pauseWhenLoading onError={onError && (() => onError())} />
      ) : (
        <Footage
          clip={c.kind === "clip" ? c : undefined}
          r={r}
          src={assetUrl(base, shown, quality)}
          onError={onError}
          trimSeconds={vAt ?? p.trimSeconds}
          speed={p.speed}
          muted={apart || muted}
          volume={apart ? undefined : volume}
          style={style}
          transparent={!!a.cutout}
        />
      )}
      {a.kind === "video" && apart && !muted && (
        <Audio src={soundUrl(base, a, quality)} trimBefore={Math.max(0, Math.round(p.trimSeconds * fps))} playbackRate={p.speed} volume={volume} pauseWhenBuffering onError={mediaError(`the sound of ${a.label ?? a.id}`)} />
      )}
      {/* A cut-out's source underneath already has the vignette. */}
      {!a.cutout && <Vignette amount={grade?.vignette} />}
      {effects?.map((e, i) => <SubjectEffect key={i} effect={e} track={a.subjects?.find((x) => x.id === e.subject)} t={p.sourceT} cover={p.cover} />)}
    </AbsoluteFill>
  );
}

/** In the player, a sound that won't load is skipped (with a warning) instead of stopping the whole preview. */
const mediaError = (what: string) => (getRemotionEnvironment().isPlayer ? (err: Error) => console.warn(`beatsheet: couldn't play ${what}: ${err.message}`) : undefined);

/** A player-only slate. Keep the filename legible even in a narrow portrait preview. */
function MissingMedia({ asset, why }: { asset: Asset; why: string }) {
  const { width, height } = useVideoConfig();
  const u = Math.min(width, height) / 1080;
  const file = asset.path.split(/[\\/]/).at(-1);
  return (
    <AbsoluteFill title={why} style={{ background: "#191816", color: "#ede8dd", alignItems: "center", justifyContent: "center", textAlign: "center", padding: 72 * u, fontFamily: "Archivo, Helvetica Neue, Arial, sans-serif" }}>
      <div style={{ width: 96 * u, height: 8 * u, background: asset.color ?? "#958e80", marginBottom: 40 * u }} />
      <div style={{ font: `600 ${46 * u}px "Archivo Narrow", sans-serif`, letterSpacing: "0.09em", color: "#c0b9ad", textTransform: "uppercase" }}>Couldn't play {asset.kind === "image" ? "image" : "clip"}</div>
      <div style={{ fontSize: 76 * u, fontWeight: 600, marginTop: 16 * u, maxWidth: "100%", overflowWrap: "anywhere", display: "-webkit-box", WebkitLineClamp: 3, WebkitBoxOrient: "vertical", overflow: "hidden" }}>{asset.label ?? asset.id}</div>
      <div style={{ font: `${44 * u}px "IBM Plex Mono", monospace`, color: "#c0b9ad", marginTop: 20 * u, maxWidth: "100%", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{file}</div>
    </AbsoluteFill>
  );
}

const EASES: Record<string, (x: number) => number> = {
  linear: (x) => x,
  in: (x) => x * x * x,
  out: (x) => 1 - Math.pow(1 - x, 3),
  "in-out": (x) => (x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2),
};

/** Where a moving picture is `p` (0..1) of the way through its shot: a CSS transform between its two poses. */
export function poseAt(m: Motion, p: number, width: number, height: number): string {
  const k = (EASES[m.ease ?? "in-out"] ?? EASES["in-out"]!)(Math.min(1, Math.max(0, p)));
  const a = m.from ?? {}, b = m.to ?? {};
  const mix = (x: number | undefined, y: number | undefined, d: number) => (x ?? d) + ((y ?? d) - (x ?? d)) * k;
  return `translate(${mix(a.x, b.x, 0) * width}px, ${mix(a.y, b.y, 0) * height}px) rotate(${mix(a.rotate, b.rotate, 0)}deg) scale(${mix(a.scale, b.scale, 1)})`;
}

/** Looks a clip can be drawn with; mono or dim behind full-colour cut-outs of the same picture makes them pop. */
export const LOOKS: Record<string, string> = {
  mono: "grayscale(1) contrast(1.05)",
  dim: "brightness(0.55)",
  blur: "blur(18px) brightness(0.8)",
  "mono-dim": "grayscale(1) brightness(0.6)",
  warm: "sepia(0.25) saturate(1.25) hue-rotate(-8deg)",
  cool: "saturate(0.9) hue-rotate(12deg) brightness(1.02)",
  faded: "contrast(0.85) saturate(0.75) brightness(1.08)",
};

/** A blur, name tag or spotlight that follows a subject; nothing while the subject isn't on screen. */
function SubjectEffect({ effect, track, t, cover: cv }: { effect: ClipEffect; track?: SubjectTrack; t: number; cover: Cover }) {
  const { width, height } = useVideoConfig();
  if (!track) return null;
  const box = subjectAt(track, t);
  if (!box) return null;
  const px = cv.rect(box);
  const u = width / 1080;
  if (effect.kind === "blur") {
    // A little larger than the box, so hair and chin are covered too.
    const pad = 0.18;
    const w = px.w * (1 + pad * 2), h = px.h * (1 + pad * 2);
    const blur = `blur(${Math.round(Math.max(6, (effect.amount ?? 0.6) * 0.12 * Math.max(w, h)))}px)`;
    return (
      <div
        style={{
          position: "absolute",
          left: px.x - px.w * pad,
          top: px.y - px.h * pad,
          width: w,
          height: h,
          borderRadius: effect.shape === "box" ? 12 * u : "50%",
          backdropFilter: blur,
          WebkitBackdropFilter: blur,
          background: "rgba(128,128,128,0.08)",
        }}
      />
    );
  }
  if (effect.kind === "spotlight") {
    const cx = px.x + px.w / 2, cy = px.y + px.h / 2;
    const rx = Math.max(px.w, px.h) * 0.9;
    return <AbsoluteFill style={{ background: `radial-gradient(ellipse ${rx}px ${rx * 1.15}px at ${cx}px ${cy}px, transparent 55%, rgba(0,0,0,${effect.amount ?? 0.55}) 100%)` }} />;
  }
  const below = effect.place === "below";
  const cx = Math.min(width - 40 * u, Math.max(40 * u, px.x + px.w / 2));
  const y = below ? Math.min(height - 120 * u, px.y + px.h + 18 * u) : Math.max(20 * u, px.y - 18 * u);
  return (
    <div
      style={{
        position: "absolute",
        left: cx,
        top: y,
        transform: `translate(-50%, ${below ? "0" : "-100%"})`,
        background: "rgba(255,255,255,0.94)",
        color: "#111",
        fontFamily: "Helvetica Neue, Arial, sans-serif",
        fontWeight: 800,
        fontSize: 40 * u,
        padding: `${10 * u}px ${22 * u}px`,
        borderRadius: 999,
        whiteSpace: "nowrap",
        boxShadow: `0 ${6 * u}px ${24 * u}px rgba(0,0,0,0.35)`,
      }}
    >
      {effect.text}
    </div>
  );
}

const ENTRANCES = ["pop", "fade", "slide-up", "zoom", "whip", "flash", "wipe", "glitch", "blur", "slam", "dissolve"];

/**
 * How a shot comes in (its `transition`): pop, fade, slide-up or zoom. A cut-out grows from its own middle, so the
 * pieces of a picture can pop in one by one right where they belong.
 */
function Entrance(props: { shot: Shot; r: ResolvedShot; assets: Map<string, Asset>; format: string; underlay: FindUnderlay; children: React.ReactNode }) {
  const kind = props.shot.transition?.kind;
  if (!kind || !ENTRANCES.includes(kind)) return <>{props.children}</>;
  return <EntranceMotion {...props} kind={kind} />;
}

function EntranceMotion({ shot, r, assets, format, underlay, kind, children }: { shot: Shot; r: ResolvedShot; assets: Map<string, Asset>; format: string; underlay: FindUnderlay; kind: string; children: React.ReactNode }) {
  const frame = useCurrentFrame();
  const { fps, width, height } = useVideoConfig();
  const dur = (kind === "dissolve" ? dissolveSeconds(shot) : Math.max(0.05, shot.transition?.duration ?? (kind === "whip" ? 0.22 : kind === "glitch" ? 0.2 : kind === "slam" ? 0.5 : 0.35))) * fps;
  const p = Math.min(1, frame / dur);
  if (p >= 1) return <AbsoluteFill>{children}</AbsoluteFill>;
  if (kind === "flash") return (
    <AbsoluteFill>
      {children}
      <AbsoluteFill style={{ background: "#fff", opacity: 1 - p }} />
    </AbsoluteFill>
  );
  const c = shot.content;
  const a = c.kind === "clip" ? assets.get(c.asset) : undefined;
  let origin = "50% 50%";
  if (a?.cutout?.box) {
    const px = placement(shot, r, a, format, underlay, frame / fps, { width, height }).cover.rect(a.cutout.box);
    origin = `${px.x + px.w / 2}px ${px.y + px.h / 2}px`;
  }
  const easeOut = 1 - Math.pow(1 - p, 3);
  let style: CSSProperties;
  if (kind === "fade" || kind === "dissolve") style = { opacity: p };
  else if (kind === "slide-up") style = { opacity: Math.min(1, p * 2), transform: `translateY(${(1 - easeOut) * 12}%)` };
  else if (kind === "zoom") style = { opacity: Math.min(1, p * 2), transform: `scale(${1.15 - 0.15 * easeOut})`, transformOrigin: origin };
  else if (kind === "whip") style = { transform: `translateX(${(1 - easeOut) * 100}%)`, filter: `blur(${(1 - p) * 24}px)` };
  else if (kind === "wipe") style = { clipPath: `inset(0 ${(1 - easeOut) * 100}% 0 0)` };
  else if (kind === "blur") style = { opacity: Math.min(1, p * 1.5), filter: `blur(${(1 - easeOut) * 30}px)` };
  else if (kind === "glitch") {
    const j = (n: number) => Math.sin(frame * 91.7 + n) * 0.5;
    style = { transform: `translate(${j(1) * 6}%, ${j(2) * 1.5}%)`, filter: `hue-rotate(${j(3) * 160}deg) saturate(2)`, opacity: frame % 2 ? 0.85 : 1 };
  } else if (kind === "slam") {
    // Lands big and fast in the first third, then the frame shakes as it settles.
    const land = Math.min(1, p * 3);
    const after = Math.max(0, p * 3 - 1) / 2;
    const shake = after < 1 ? (1 - after) * 2.5 : 0;
    style = { transform: `scale(${1.6 - 0.6 * (1 - Math.pow(1 - land, 3))}) translate(${Math.sin(frame * 83) * shake}%, ${Math.cos(frame * 71) * shake}%)`, opacity: Math.min(1, land * 3), transformOrigin: origin };
  }
  else {
    // pop: grows from nothing, overshoots a touch, settles.
    const back = 1 + 2.7 * Math.pow(p - 1, 3) + 1.7 * Math.pow(p - 1, 2);
    style = { opacity: Math.min(1, p * 4), transform: `scale(${Math.max(0, back)})`, transformOrigin: origin };
  }
  return <AbsoluteFill style={style}>{children}</AbsoluteFill>;
}

function TextOverlay({ text, style, duration, look }: { text: string; style?: string; duration: number; look?: Look }) {
  const frame = useCurrentFrame();
  const { fps, width } = useVideoConfig();
  const fade = Math.min(1, frame / 6, (duration * fps - frame) / 6);
  const u = width / 1080;
  const display = look?.fonts?.display ?? "Helvetica Neue, Arial, sans-serif";
  const heavy = look?.fonts?.displayWeight ?? 900;
  const caps = look?.fonts?.caps ?? true;
  const base: CSSProperties = { color: "#fff", textAlign: "center", textShadow: `0 ${4 * u}px ${18 * u}px rgba(0,0,0,0.6)`, padding: `0 ${60 * u}px` };
  const type: CSSProperties =
    style === "title-huge"
      ? { fontFamily: display, fontWeight: heavy, fontSize: 200 * u, letterSpacing: "-0.01em", textTransform: caps ? "uppercase" : "none", lineHeight: 0.92 }
      : style === "title-bold"
      ? { fontFamily: display, fontWeight: heavy, fontSize: 104 * u, letterSpacing: caps ? "0.04em" : 0, textTransform: caps ? "uppercase" : "none", lineHeight: 1.05 }
      : style === "handwritten"
        ? // The Mac's script faces, then Windows' own.
          { fontFamily: "Snell Roundhand, Brush Script MT, Segoe Script, Ink Free, cursive", fontSize: 120 * u }
        : { fontFamily: look?.fonts?.body ?? "Helvetica Neue, Arial, sans-serif", fontWeight: 700, fontSize: 64 * u };
  return (
    <AbsoluteFill style={{ justifyContent: style === "handwritten" ? "flex-end" : "flex-start", paddingTop: (style === "title-huge" ? 380 : 300) * u, paddingBottom: 360 * u, opacity: fade }}>
      <div style={{ ...base, ...type }}>{text}</div>
    </AbsoluteFill>
  );
}

/** Stand-in for a shot with no picture yet (an idea card, or code the composition can't run). */
function Card({ shot }: { shot: Shot }) {
  const { width } = useVideoConfig();
  const u = width / 1080;
  return (
    <AbsoluteFill
      style={{
        background: shot.content.kind === "placeholder" ? "repeating-linear-gradient(135deg, #22252b 0 40px, #1c1e23 40px 80px)" : "radial-gradient(circle at 30% 20%, #3b3f68, #15161d)",
        color: "#e6e8ec",
        alignItems: "center",
        justifyContent: "center",
        textAlign: "center",
        padding: 90 * u,
        fontFamily: "Helvetica Neue, Arial, sans-serif",
      }}
    >
      <div style={{ fontSize: 28 * u, letterSpacing: "0.2em", textTransform: "uppercase", opacity: 0.6 }}>{shot.content.kind}</div>
      <div style={{ fontSize: 64 * u, fontWeight: 800, margin: `${16 * u}px 0` }}>{shot.label ?? shot.id}</div>
      {shot.intent && <div style={{ fontSize: 32 * u, lineHeight: 1.35, opacity: 0.8, maxWidth: 900 * u }}>{shot.intent}</div>}
    </AbsoluteFill>
  );
}

function Chip({ shot }: { shot: Shot }) {
  const { width } = useVideoConfig();
  const u = width / 1080;
  return (
    <AbsoluteFill style={{ alignItems: "flex-end", justifyContent: "flex-start", padding: 24 * u }}>
      <div style={{ background: "rgba(0,0,0,0.55)", color: "#cfd3da", fontFamily: "Helvetica Neue, Arial, sans-serif", fontSize: 22 * u, padding: `${6 * u}px ${12 * u}px`, borderRadius: 8 * u }}>
        {shot.label ?? shot.id}
      </div>
    </AbsoluteFill>
  );
}

/** How long a dissolve into `shot` takes: its transition's duration, half a second unless it says. */
export const dissolveSeconds = (shot: Shot) => Math.max(0.05, shot.transition?.duration ?? 0.5);

/**
 * A clip's sound level, frame by frame from its shot's start: its own volume and its track's, its volume keys, its
 * fades, and shared transitions (fading up as it comes in, and away over `tail` as the next one takes over).
 */
export function clipVolume(shot: Shot, r: ResolvedShot, loud: Loudness, fps: number, tail = 0): number | ((fr: number) => number) | undefined {
  const c = shot.content;
  const level = (c.kind === "clip" ? c.volume ?? 1 : 1) * loud.gain;
  const fadeIn = c.kind === "clip" ? c.fadeIn : undefined;
  const fadeOut = c.kind === "clip" ? c.fadeOut : undefined;
  const keys = keyed(shot.keys, "volume");
  const dissolve = transitionOverlap(shot);
  const len = r.end - r.start;
  if (!fadeIn && !fadeOut && !keys && !dissolve && !tail) return level === 1 ? undefined : level;
  return (fr: number) => {
    const t = fr / fps;
    let v = level * (keys ? keyValue(shot.keys, "volume", t, 1) : 1);
    if (fadeIn) v *= Math.min(1, t / fadeIn);
    if (fadeOut) v *= Math.min(1, Math.max(0, (len - t) / fadeOut));
    if (dissolve) v *= Math.min(1, t / dissolve);
    if (tail && t > len) v *= Math.max(0, 1 - (t - len) / tail);
    return Math.max(0, v);
  };
}

/** A volume (or a volume over frames) as seen from `offset` frames later. */
const later = (v: number | ((fr: number) => number) | undefined, offset: number) => (typeof v === "function" ? (fr: number) => v(fr + offset) : v);

/** A clip's footage: as it plays, held on one frame (freeze), or with its speed ramping (a few steady stretches). */
function Footage(props: {
  clip?: Extract<Shot["content"], { kind: "clip" }>;
  r: ResolvedShot;
  src: string;
  onError?: (err?: unknown) => void;
  trimSeconds: number;
  speed: number;
  muted: boolean;
  volume: number | ((fr: number) => number) | undefined;
  style: CSSProperties;
  transparent: boolean;
}) {
  const { clip, r, src, onError, trimSeconds, speed, muted, volume, style, transparent } = props;
  const { fps } = useVideoConfig();
  if (clip?.freeze)
    return (
      <Freeze frame={0}>
        <OffthreadVideo src={src} onError={onError} trimBefore={Math.max(0, Math.round(trimSeconds * fps))} muted style={style} transparent={transparent} pauseWhenBuffering />
      </Freeze>
    );
  if (clip?.ramp) {
    const steps = rampSteps(speed, clip.ramp.to, r.end - r.start, clip.ramp.ease);
    return (
      <>
        {steps.map((st, i) => {
          const from = Math.round(st.t * fps);
          return (
            <Sequence key={i} from={from} durationInFrames={Math.max(1, Math.round((st.t + st.seconds) * fps) - from)} name={`ramp ${st.speed.toFixed(2)}×`}>
              <OffthreadVideo
                src={src}
                onError={onError}
                trimBefore={Math.max(0, Math.round((trimSeconds + st.source) * fps))}
                playbackRate={Math.max(0.0625, st.speed)}
                muted={muted}
                volume={muted ? undefined : later(volume, from)}
                style={style}
                transparent={transparent}
                pauseWhenBuffering
              />
            </Sequence>
          );
        })}
      </>
    );
  }
  return <OffthreadVideo src={src} onError={onError} trimBefore={Math.max(0, Math.round(trimSeconds * fps))} playbackRate={speed} muted={muted} volume={volume} style={style} transparent={transparent} pauseWhenBuffering />;
}

/**
 * A clip's sound when it starts before its picture (a J-cut, `lead`) or goes on after it (an L-cut, `trail`): played
 * on its own from `lead` seconds before the shot to `trail` after, easing in and out at the far ends.
 */
function ApartSound({ shot, r, assets, base, quality, muteClips, loud }: { shot: Shot; r: ResolvedShot; assets: Map<string, Asset>; base: string; quality: MediaQuality; muteClips: boolean; loud: Loudness }) {
  const { fps } = useVideoConfig();
  const c = shot.content;
  if (c.kind !== "clip" || (!c.lead && !c.trail) || loud.muted || c.freeze) return null;
  const a = assets.get(c.asset);
  if (!a || a.kind !== "video" || a.cutout || (c.volume === undefined ? muteClips : c.volume === 0)) return null;
  const speed = c.speed ?? 1;
  // It can't start before the file does, or before the cut.
  const lead = Math.min(c.lead ?? 0, (r.sourceIn ?? 0) / speed, r.start);
  const trail = c.trail ?? 0;
  const from = Math.round((r.start - lead) * fps);
  const frames = Math.max(1, Math.round((r.end + trail) * fps) - from);
  const level = (c.volume ?? 1) * loud.gain;
  const edge = 0.12 * fps;
  const volume = (fr: number) => level * Math.min(1, lead ? fr / edge : 1, trail ? (frames - fr) / edge : 1);
  return (
    <Sequence from={from} durationInFrames={frames} name={`sound of ${shot.id}`}>
      <Audio src={soundUrl(base, a, quality)} trimBefore={Math.max(0, Math.round(((r.sourceIn ?? 0) - lead * speed) * fps))} playbackRate={speed} volume={volume} pauseWhenBuffering onError={mediaError(`the sound of ${a.label ?? a.id}`)} />
    </Sequence>
  );
}

const BLEND_CSS: Record<string, CSSProperties["mixBlendMode"]> = { screen: "screen", multiply: "multiply", overlay: "overlay", lighten: "lighten", darken: "darken", add: "plus-lighter", difference: "difference" };

/** A mask's CSS: a soft-edged ellipse or rectangle, or (inverted) what's outside it. */
function maskStyle(mask: Layout["mask"]): CSSProperties {
  if (!mask) return {};
  const { box, feather = 0, invert } = mask;
  const pc = (x: number) => `${Math.round(x * 10000) / 100}%`;
  const [inside, outside] = invert ? ["transparent", "#000"] : ["#000", "transparent"];
  if (mask.shape === "ellipse") {
    const image = `radial-gradient(ellipse ${pc(box.w / 2)} ${pc(box.h / 2)} at ${pc(box.x + box.w / 2)} ${pc(box.y + box.h / 2)}, ${inside} ${pc(Math.max(0, 1 - feather * 2))}, ${outside} 100%)`;
    return { maskImage: image, WebkitMaskImage: image };
  }
  if (invert) {
    // What's outside a rectangle: the frame with a hole in it.
    const [l, t, r, b] = [box.x, box.y, box.x + box.w, box.y + box.h].map(pc);
    return { clipPath: `polygon(evenodd, 0 0, 100% 0, 100% 100%, 0 100%, 0 0, ${l} ${t}, ${r} ${t}, ${r} ${b}, ${l} ${b}, ${l} ${t})` };
  }
  const fx = Math.min(box.w / 2, feather), fy = Math.min(box.h / 2, feather);
  const across = `linear-gradient(to right, transparent ${pc(box.x)}, #000 ${pc(box.x + fx)}, #000 ${pc(box.x + box.w - fx)}, transparent ${pc(box.x + box.w)})`;
  const down = `linear-gradient(to bottom, transparent ${pc(box.y)}, #000 ${pc(box.y + fy)}, #000 ${pc(box.y + box.h - fy)}, transparent ${pc(box.y + box.h)})`;
  return { maskImage: `${across}, ${down}`, WebkitMaskImage: `${across}, ${down}`, maskComposite: "intersect", WebkitMaskComposite: "source-in" };
}

/**
 * A green or blue screen keyed out, as a colour matrix: how much more of the screen's colour than of the other two a
 * pixel has decides how see-through it is, and some of that colour is taken off what's left.
 */
export function keyMatrix(key: NonNullable<Layout["key"]>): number[] {
  const s = key.strength ?? 0.5, sp = key.spill ?? 0.5;
  const k = 4 + 8 * s, t0 = 0.25 - 0.2 * s;
  const g = key.color === "green";
  // Rows R, G, B, A of a 4×5 matrix, against R, G, B, A and 1.
  const spillRow = g ? [sp / 2, 1 - sp, sp / 2, 0, 0] : [sp / 2, sp / 2, 1 - sp, 0, 0];
  const alpha = g ? [k / 2, -k, k / 2, 0, 1 + k * t0] : [k / 2, k / 2, -k, 0, 1 + k * t0];
  const red = [1, 0, 0, 0, 0];
  const rows = g ? [red, spillRow, [0, 0, 1, 0, 0], alpha] : [red, [0, 1, 0, 0, 0], spillRow, alpha];
  return rows.flat().map((x) => Math.round(x * 1000) / 1000);
}

/**
 * Where a shot is in the frame and how it mixes in: its box (picture in picture), its keys (scale, position,
 * rotation, opacity over time), rounded corners, a mask, a blend, and a colour keyed out.
 */
function Placed({ shot, children }: { shot: Shot; children: ReactNode }) {
  const frame = useCurrentFrame();
  const { fps, width, height } = useVideoConfig();
  const L = shot.layout, keys = shot.keys;
  if (!L && !keys?.length) return <>{children}</>;
  const t = frame / fps;
  const box = L?.box ?? { x: 0, y: 0, w: 1, h: 1 };
  const k = (prop: "scale" | "x" | "y" | "rotate" | "opacity", d: number) => keyValue(keys, prop, t, d);
  const id = L?.key ? `bs-key-${shot.id.replace(/[^\w-]/g, "_")}` : undefined;
  const style: CSSProperties = {
    position: "absolute",
    left: box.x * width,
    top: box.y * height,
    width: box.w * width,
    height: box.h * height,
    overflow: "hidden",
    opacity: k("opacity", 1) * (L?.opacity ?? 1),
    mixBlendMode: L?.blend ? BLEND_CSS[L.blend] : undefined,
    borderRadius: L?.radius ? L.radius * Math.min(box.w * width, box.h * height) : undefined,
    transform: `translate(${k("x", 0) * width}px, ${k("y", 0) * height}px) rotate(${k("rotate", 0)}deg) scale(${k("scale", 1)})`,
    filter: id ? `url(#${id})` : undefined,
    ...maskStyle(L?.mask),
  };
  return (
    <div style={style}>
      {id && L?.key && (
        <svg width="0" height="0" style={{ position: "absolute" }} aria-hidden>
          <filter id={id} colorInterpolationFilters="sRGB">
            <feColorMatrix type="matrix" values={keyMatrix(L.key).join(" ")} />
          </filter>
        </svg>
      )}
      {children}
    </div>
  );
}

/**
 * Measures rendered text, media and scene-error bounding boxes in composition pixels and logs a single
 * `BS_LAYOUT:` JSON record so `review_cut` can programmatically verify edge clipping, safe zones, overlaps,
 * broken media and runtime scene errors on the exact frame rendered by Remotion.
 */
function LayoutAuditProbe() {
  const frame = useCurrentFrame();
  const { width, height } = useVideoConfig();
  useEffect(() => {
    if (typeof document === "undefined") return;
    const root = document.querySelector("[data-beatsheet-root]") as HTMLElement | null;
    if (!root) return;
    const rr = root.getBoundingClientRect();
    if (rr.width <= 0 || rr.height <= 0) return;
    const sx = width / rr.width;
    const sy = height / rr.height;
    const boxes: LayoutBox[] = [];
    const toBox = (r: DOMRect) => ({
      x: Math.round((r.left - rr.left) * sx * 10) / 10,
      y: Math.round((r.top - rr.top) * sy * 10) / 10,
      w: Math.round(r.width * sx * 10) / 10,
      h: Math.round(r.height * sy * 10) / 10,
    });
    const visible = (el: Element): boolean => {
      let cur: Element | null = el;
      while (cur && cur !== root) {
        const cs = getComputedStyle(cur);
        if (cs.display === "none" || cs.visibility === "hidden" || Number(cs.opacity) < 0.05) return false;
        cur = cur.parentElement;
      }
      return true;
    };

    for (const err of root.querySelectorAll("[data-beatsheet-error]")) {
      if (!visible(err)) continue;
      boxes.push({ kind: "error", text: err.textContent?.trim().slice(0, 120), ...toBox(err.getBoundingClientRect()) });
    }
    for (const img of root.querySelectorAll("img")) {
      if (!visible(img)) continue;
      const b = toBox(img.getBoundingClientRect());
      boxes.push({ kind: "media", text: img.alt || img.getAttribute("src") || "", broken: img.complete && img.naturalWidth === 0, ...b });
    }

    // Group visible leaf text nodes by their direct non-inline text block container so word spans don't self-overlap.
    const seen = new Set<Element>();
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    let node: Node | null;
    while ((node = walker.nextNode())) {
      const txt = node.textContent?.trim();
      if (!txt) continue;
      const parent = node.parentElement;
      if (!parent || parent.closest("[data-beatsheet-role='caption']") || parent.closest("[data-beatsheet-error]")) continue;
      if (!visible(parent)) continue;
      let block: Element = parent;
      while (block.parentElement && block.parentElement !== root && getComputedStyle(block).display === "inline") {
        block = block.parentElement;
      }
      if (seen.has(block)) continue;
      seen.add(block);
      const rect = block.getBoundingClientRect();
      if (rect.width <= 2 || rect.height <= 2) continue;
      const cs = getComputedStyle(block);
      const clips = ["hidden", "clip"].includes(cs.overflowX) || ["hidden", "clip"].includes(cs.overflowY);
      const clipped = clips && (block.scrollWidth > block.clientWidth + 4 || block.scrollHeight > block.clientHeight + 4);
      boxes.push({ kind: "text", text: block.textContent?.trim().slice(0, 80), clipped, ...toBox(rect) });
    }

    console.info(`BS_LAYOUT:${JSON.stringify({ frame, boxes })}`);
  }, [frame, width, height]);
  return null;
}
