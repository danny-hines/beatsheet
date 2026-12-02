/**
 * `kit:ScreenInsert`: perspective-pinned diegetic in-world screen overlay.
 *
 * Maps a clean 2D screen design (`asset` — image, `capture_page` screenshot, or clip) OR a crisp deterministic
 * animated UI state (`mode: "terminal" | "progress" | "message" | "alert"`) onto any 4 corners `[TL, TR, BR, BL]`
 * in normalized `0..1` frame coordinates using an exact CSS `matrix3d` planar homography, complete with subtle glass
 * reflection, edge bezel vignette, optional screen glow/scanlines, and optional keyframed `trackCorners` for moving
 * cameras.
 */
import type { CSSProperties } from "react";
import { AbsoluteFill, Img, OffthreadVideo } from "remotion";
import { interpolateQuad, quadMatrix3d, type QuadCorners, type TrackedQuadKey } from "@beatsheet/schema";
import { Background } from "./parts.tsx";
import { clamp01, ease, useLook, useScene } from "./scene.tsx";

export type ScreenInsertMode = "asset" | "terminal" | "progress" | "message" | "alert";

export type ScreenInsertProps = {
  /** Image or video asset ID to display inside the screen (takes priority when mode is omitted or "asset"). */
  asset?: string;
  /** Seconds into a video asset to start from (default 0). */
  from?: number;
  /** Built-in deterministic UI mode when not displaying a pre-rendered image/video asset. */
  mode?: ScreenInsertMode;
  /** Headline / app bar title for built-in UI modes. */
  title?: string;
  /** Secondary line / sender / subtext for built-in UI modes. */
  subtitle?: string;
  /** Lines revealed progressively across the shot (e.g. terminal output, checklist, chat lines). */
  lines?: string[];
  /** Progress value `0..1`, or `"auto"` to animate smoothly from 0% to 100% over the shot. */
  progress?: number | "auto";
  /** Status tone for built-in UI modes. */
  status?: "ok" | "warn" | "error" | "info";
  /** Override accent color for the screen UI. */
  accent?: string;
  /** Light or dark UI chrome for built-in modes (default "dark"). */
  theme?: "dark" | "light";
  /** Normalized `0..1` frame coordinates `[TL, TR, BR, BL]` of the physical device display. */
  corners?: QuadCorners;
  /** Keyframed 4-corner coordinates `{ t, corners }[]` for handheld or moving camera shots. */
  trackCorners?: TrackedQuadKey[];
  /** Logical screen pixel dimensions before perspective warp (default 960×600). */
  screenWidth?: number;
  screenHeight?: number;
  /** Diagonal glass reflection strength `0..1` (default 0.18). */
  glare?: number;
  /** Soft bezel spill / screen glow `0..1` (default 0.15). */
  glow?: number;
  /** Subtle LCD scanline texture `0..1` (default 0). */
  scanlines?: number;
  /** Inner bezel edge darkening `0..1` (default 0.14). */
  feather?: number;
  /** Screen corner radius in logical px (default 14). */
  radius?: number;
  /** Overall overlay opacity (default 1). */
  opacity?: number;
  /** CSS blend mode (`"normal"`, `"screen"`, `"lighten"`). */
  blend?: CSSProperties["mixBlendMode"];
  /** Background behind the overlay (default `"none"` so it composites over footage below). */
  bg?: string;
};

const DEFAULT_CORNERS: QuadCorners = [
  [0.22, 0.22],
  [0.78, 0.22],
  [0.78, 0.72],
  [0.22, 0.72],
];

const STATUS_HEX = {
  ok: "#22c55e",
  warn: "#f59e0b",
  error: "#ef4444",
  info: "#38bdf8",
};

function BuiltinScreenUi({
  mode,
  title,
  subtitle,
  lines = [],
  progress = "auto",
  status = "info",
  accent,
  theme = "dark",
  t,
  duration,
}: {
  mode: Exclude<ScreenInsertMode, "asset">;
  title?: string;
  subtitle?: string;
  lines?: string[];
  progress?: number | "auto";
  status?: "ok" | "warn" | "error" | "info";
  accent: string;
  theme: "dark" | "light";
  t: number;
  duration: number;
}) {
  const dark = theme === "dark";
  const bg = dark ? "#0c0f14" : "#f8fafc";
  const surface = dark ? "#161b24" : "#ffffff";
  const fg = dark ? "#f4f4f5" : "#0f172a";
  const muted = dark ? "#94a3b8" : "#475569";
  const border = dark ? "rgba(255,255,255,0.1)" : "rgba(15,23,42,0.12)";
  const pct = progress === "auto" ? ease.inOut(clamp01(t / Math.max(0.25, duration * 0.85))) : clamp01(progress);
  const shownLines = lines.length
    ? lines.slice(0, Math.max(1, Math.ceil(clamp01((t + 0.12) / Math.max(0.3, duration * 0.85)) * lines.length)))
    : [];

  if (mode === "terminal") {
    return (
      <div
        style={{
          width: "100%",
          height: "100%",
          background: "#090d12",
          color: "#e2e8f0",
          fontFamily: "'IBM Plex Mono', ui-monospace, SFMono-Regular, Menlo, monospace",
          display: "flex",
          flexDirection: "column",
          padding: 36,
          boxSizing: "border-box",
          gap: 18,
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: 12, borderBottom: "1px solid rgba(255,255,255,0.1)", paddingBottom: 14 }}>
          <span style={{ width: 14, height: 14, borderRadius: 99, background: "#ef4444" }} />
          <span style={{ width: 14, height: 14, borderRadius: 99, background: "#f59e0b" }} />
          <span style={{ width: 14, height: 14, borderRadius: 99, background: "#22c55e" }} />
          <span style={{ marginLeft: 10, fontSize: 26, fontWeight: 700, color: "#94a3b8" }}>{title ?? "terminal — zsh"}</span>
        </div>
        <div style={{ display: "flex", flexDirection: "column", gap: 16, fontSize: 32, lineHeight: 1.35 }}>
          {(shownLines.length ? shownLines : ["$ running sequence...", "status: READY"]).map((line, i) => (
            <div key={i} style={{ color: i === shownLines.length - 1 ? accent : "#e2e8f0", fontWeight: i === shownLines.length - 1 ? 700 : 500 }}>
              {line}
            </div>
          ))}
        </div>
      </div>
    );
  }

  if (mode === "progress") {
    return (
      <div
        style={{
          width: "100%",
          height: "100%",
          background: bg,
          color: fg,
          fontFamily: "system-ui, -apple-system, sans-serif",
          display: "flex",
          flexDirection: "column",
          justifyContent: "center",
          padding: 56,
          boxSizing: "border-box",
          gap: 24,
        }}
      >
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", gap: 16 }}>
          <div style={{ fontSize: 44, fontWeight: 800, letterSpacing: "-0.02em" }}>{title ?? "Processing…"}</div>
          <div style={{ fontSize: 44, fontWeight: 800, color: accent, fontVariantNumeric: "tabular-nums" }}>{Math.round(pct * 100)}%</div>
        </div>
        <div style={{ width: "100%", height: 28, borderRadius: 99, background: border, overflow: "hidden" }}>
          <div style={{ width: `${pct * 100}%`, height: "100%", borderRadius: 99, background: accent }} />
        </div>
        {subtitle && <div style={{ fontSize: 30, color: muted, fontWeight: 500 }}>{subtitle}</div>}
        {shownLines.length > 0 && (
          <div style={{ fontSize: 26, color: muted, fontFamily: "ui-monospace, monospace" }}>{shownLines[shownLines.length - 1]}</div>
        )}
      </div>
    );
  }

  if (mode === "alert") {
    const tone = STATUS_HEX[status];
    return (
      <div
        style={{
          width: "100%",
          height: "100%",
          background: bg,
          color: fg,
          fontFamily: "system-ui, -apple-system, sans-serif",
          display: "flex",
          flexDirection: "column",
          justifyContent: "center",
          alignItems: "center",
          padding: 52,
          boxSizing: "border-box",
          textAlign: "center",
          gap: 22,
          border: `6px solid ${tone}`,
        }}
      >
        <div
          style={{
            padding: "8px 22px",
            borderRadius: 99,
            background: tone,
            color: "#ffffff",
            fontSize: 26,
            fontWeight: 800,
            letterSpacing: "0.08em",
            textTransform: "uppercase",
          }}
        >
          {status === "error" ? "SYSTEM ALERT" : status === "warn" ? "WARNING" : status === "ok" ? "COMPLETE" : "NOTICE"}
        </div>
        <div style={{ fontSize: 54, fontWeight: 800, lineHeight: 1.08, letterSpacing: "-0.02em" }}>{title ?? "Attention Required"}</div>
        {subtitle && <div style={{ fontSize: 32, color: muted, maxWidth: "90%", lineHeight: 1.3 }}>{subtitle}</div>}
      </div>
    );
  }

  // "message": clean notification / chat card readable on phone screens.
  return (
    <div
      style={{
        width: "100%",
        height: "100%",
        background: bg,
        color: fg,
        fontFamily: "system-ui, -apple-system, sans-serif",
        display: "flex",
        flexDirection: "column",
        padding: 40,
        boxSizing: "border-box",
        gap: 20,
      }}
    >
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", borderBottom: `2px solid ${border}`, paddingBottom: 16 }}>
        <div style={{ fontSize: 36, fontWeight: 800 }}>{title ?? "Messages"}</div>
        {subtitle && <div style={{ fontSize: 24, color: accent, fontWeight: 700 }}>{subtitle}</div>}
      </div>
      <div style={{ display: "flex", flexDirection: "column", gap: 16, flex: 1, justifyContent: "center" }}>
        {(shownLines.length ? shownLines : ["New message received."]).map((msg, i) => (
          <div
            key={i}
            style={{
              background: i % 2 === 1 ? accent : surface,
              color: i % 2 === 1 ? "#ffffff" : fg,
              border: i % 2 === 1 ? "none" : `1px solid ${border}`,
              alignSelf: i % 2 === 1 ? "flex-end" : "flex-start",
              padding: "18px 26px",
              borderRadius: 24,
              fontSize: 34,
              fontWeight: 600,
              lineHeight: 1.25,
              maxWidth: "88%",
            }}
          >
            {msg}
          </div>
        ))}
      </div>
    </div>
  );
}

export function ScreenInsert({
  asset,
  from = 0,
  mode,
  title,
  subtitle,
  lines,
  progress = "auto",
  status = "info",
  accent,
  theme = "dark",
  corners = DEFAULT_CORNERS,
  trackCorners,
  screenWidth = 960,
  screenHeight = 600,
  glare = 0.18,
  glow = 0.15,
  scanlines = 0,
  feather = 0.14,
  radius = 14,
  opacity = 1,
  blend = "normal",
  bg = "none",
}: ScreenInsertProps) {
  const s = useScene();
  const l = useLook();
  const quad = (trackCorners?.length ? interpolateQuad(trackCorners, s.t) : undefined) ?? corners;
  const pixelQuad: QuadCorners = [
    [quad[0][0] * s.width, quad[0][1] * s.height],
    [quad[1][0] * s.width, quad[1][1] * s.height],
    [quad[2][0] * s.width, quad[2][1] * s.height],
    [quad[3][0] * s.width, quad[3][1] * s.height],
  ];
  const matrix = quadMatrix3d(screenWidth, screenHeight, pixelQuad);
  const resolvedMode: ScreenInsertMode = mode ?? (asset ? "asset" : "progress");
  const a = asset ? s.assets.get(asset) : undefined;
  const uiAccent = accent ?? STATUS_HEX[status] ?? l.accent;

  return (
    <AbsoluteFill>
      {bg !== "none" && <Background bg={bg} />}
      {matrix && (
        <div
          style={{
            position: "absolute",
            left: 0,
            top: 0,
            width: screenWidth,
            height: screenHeight,
            transform: matrix,
            transformOrigin: "0 0",
            borderRadius: radius,
            overflow: "hidden",
            opacity,
            mixBlendMode: blend,
            boxShadow: glow > 0 ? `0 0 ${Math.round(36 * glow)}px rgba(200,225,255,${(0.32 * glow).toFixed(3)})` : undefined,
          }}
        >
          {resolvedMode === "asset" ? (
            a ? (
              a.kind === "video" ? (
                <OffthreadVideo
                  src={s.asset(a.id)}
                  muted
                  trimBefore={Math.round(from * s.fps)}
                  style={{ width: "100%", height: "100%", objectFit: "cover", display: "block" }}
                  pauseWhenBuffering
                />
              ) : (
                <Img
                  src={s.asset(a.id)}
                  style={{ width: "100%", height: "100%", objectFit: "cover", display: "block" }}
                  pauseWhenLoading
                />
              )
            ) : (
              <div
                style={{
                  width: "100%",
                  height: "100%",
                  background: "#18181b",
                  color: "#e4e4e7",
                  display: "grid",
                  placeItems: "center",
                  fontFamily: "sans-serif",
                  fontSize: 28,
                }}
              >
                {asset ? `Missing screen asset: ${asset}` : "Pass asset or mode"}
              </div>
            )
          ) : (
            <BuiltinScreenUi
              mode={resolvedMode}
              title={title}
              subtitle={subtitle}
              lines={lines}
              progress={progress}
              status={status}
              accent={uiAccent}
              theme={theme}
              t={s.t}
              duration={s.duration}
            />
          )}

          {/* Subtle LCD scanlines when enabled */}
          {scanlines > 0 && (
            <div
              style={{
                position: "absolute",
                inset: 0,
                pointerEvents: "none",
                opacity: clamp01(scanlines) * 0.35,
                backgroundImage: "repeating-linear-gradient(to bottom, rgba(0,0,0,0.45) 0px, rgba(0,0,0,0.45) 1px, transparent 1px, transparent 3px)",
              }}
            />
          )}

          {/* Diagonal specular glass reflection */}
          {glare > 0 && (
            <div
              style={{
                position: "absolute",
                inset: 0,
                pointerEvents: "none",
                background: `linear-gradient(122deg, rgba(255,255,255,${(0.28 * glare).toFixed(3)}) 0%, rgba(255,255,255,${(0.08 * glare).toFixed(3)}) 34%, transparent 36%, transparent 100%)`,
              }}
            />
          )}

          {/* Subtle bezel edge feather/vignette so the screen sits inside the physical frame */}
          {feather > 0 && (
            <div
              style={{
                position: "absolute",
                inset: 0,
                pointerEvents: "none",
                boxShadow: `inset 0 0 ${Math.round(28 * feather + 8)}px rgba(0,0,0,${(0.65 * feather).toFixed(3)})`,
                borderRadius: radius,
              }}
            />
          )}
        </div>
      )}
    </AbsoluteFill>
  );
}
