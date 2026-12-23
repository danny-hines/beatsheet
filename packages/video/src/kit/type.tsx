/**
 * Type that arrives the way it would in a well-made product film: soft and quick, then still enough to read. The way
 * it moves (`motion`) is separate from the face, which always comes from the project's look.
 */
import { cleanWord } from "@beatsheet/schema";
import type { CSSProperties } from "react";
import { AbsoluteFill, Easing } from "remotion";
import { Background, isLight } from "./parts.tsx";
import { clamp01, useAt, useLook, useScene, type At } from "./scene.tsx";
import { stageIsLight } from "./stage.tsx";

export type TypeMotion = "focus" | "mask";
export type TypeProps = {
  /** The words; "\n" starts a new line. */
  text: string;
  /** focus: each word comes into focus as it rises. mask: each line slides up from behind its own baseline. */
  motion?: TypeMotion;
  /** Words in the accent colour. */
  accent?: string[] | string;
  kicker?: string;
  sub?: string;
  at?: At;
  /** Seconds between words (focus) or lines (mask). */
  stagger?: number;
  size?: number;
  align?: "left" | "center" | "right";
  position?: "top" | "center" | "bottom";
  /** Which part of the frame the block sits in, to leave room beside it for a device. */
  side?: "left" | "right";
  color?: string;
  bg?: string;
  /** Leaves the same way in the shot's last third of a second. */
  leave?: boolean;
  /** Completely still once it's in: for an end card. */
  still?: boolean;
};

const settle = Easing.bezier(0.16, 1, 0.3, 1);
const lift = Easing.bezier(0.7, 0, 0.84, 0);

export function Type({ text, motion = "focus", accent, kicker, sub, at, stagger, size = 132, align, position = "center", side, color, bg = "none", leave, still }: TypeProps) {
  const l = useLook();
  const s = useScene();
  const { u } = s;
  const from = useAt(at, 0.05);
  const lines = (text ?? "").split(/\n|\\n/).map((x) => x.trim().split(/\s+/).filter(Boolean)).filter((x) => x.length);
  const half = side && !s.vertical;
  const room = half ? s.width * 0.42 : s.width - 200 * u;
  // Set lines keep to themselves when they can: the longest one says how big the type may be, down to 60% of what was asked.
  const em = l.caps ? 0.7 : 0.53;
  const longest = Math.max(1, ...lines.map((w) => w.join(" ").length));
  const widest = Math.max(1, ...lines.flat().map((w) => w.length));
  const fontSize = Math.min(Math.max(Math.min(size * u, room / (longest * em)), size * u * 0.6), room / (widest * em));
  const dark = bg === "ink" || bg === "blueprint" || (bg.startsWith("stage") ? !stageIsLight(bg, l) : bg !== "none" && bg !== "paper" && bg !== "paper-grid" && !isLight(l.color(bg, l.paper)));
  const ink = l.color(color, dark ? (isLight(l.paper) ? l.paper : "#fff") : l.ink);
  // On the accent itself the marked words keep full strength and the rest step back.
  const onAccent = bg === "stage-accent" || bg === "accent";
  const hi = new Set((Array.isArray(accent) ? accent : accent ? accent.split(/\s+/) : []).map(cleanWord));
  const a = align ?? (half ? "left" : "center");
  const step = stagger ?? (motion === "focus" ? 0.055 : 0.1);
  const out = leave ? clamp01((s.t - (s.duration - 0.34)) / 0.34) : 0;
  // A slow push that never turns back keeps a held line alive.
  const push = still ? 1 : 1 + 0.018 * clamp01((s.t - from) / Math.max(1, s.duration - from));

  // Each word lands as it's spoken when the narration says it here, else one after another.
  let after = from - 0.01, n = 0;
  const when = lines.map((words, i) =>
    words.map((w) => {
      const spoken = motion === "focus" ? s.words.find((x) => x.s > after && x.s < s.duration && cleanWord(x.w) === cleanWord(w)) : undefined;
      const t = spoken ? spoken.s - 0.06 : from + (motion === "focus" ? n : i) * step;
      if (spoken) after = spoken.s;
      n++;
      return t;
    }),
  );

  const word = (w: string, i: number, j: number) => {
    const p = clamp01((s.t - when[i]![j]!) / 0.75), e = settle(p), o = lift(clamp01(out * 1.25 - 0.02 * j));
    const blur = (1 - e) * 16 * u + o * 14 * u;
    const style: CSSProperties =
      motion === "focus" ? { opacity: clamp01(p * 3.2) * (1 - o), transform: `translateY(${(1 - e) * 0.34 - o * 0.2}em)`, filter: blur > 0.15 ? `blur(${blur}px)` : undefined } : {};
    return (
      <span key={j} style={{ display: "inline-block", whiteSpace: "pre", color: hi.size && onAccent ? (hi.has(cleanWord(w)) ? undefined : `color-mix(in srgb, ${ink} 58%, transparent)`) : hi.has(cleanWord(w)) ? l.accent : undefined, ...style }}>
        {w}
      </span>
    );
  };
  const line = (words: string[], i: number) => words.flatMap((w, j) => (j ? [" ", word(w, i, j)] : [word(w, i, j)]));
  const small = (delay: number): CSSProperties => {
    const e = settle(clamp01((s.t - delay) / 0.8)), o = lift(out);
    return { opacity: e * (1 - o), transform: `translateY(${(1 - e) * 18 * u}px)` };
  };

  return (
    <AbsoluteFill>
      <Background bg={bg} />
      <AbsoluteFill
        style={{
          justifyContent: position === "top" ? "flex-start" : position === "bottom" ? "flex-end" : "center",
          alignItems: half ? (side === "left" ? "flex-start" : "flex-end") : "center",
          padding: `${(s.vertical ? 250 : 110) * u}px ${100 * u}px`,
        }}
      >
        <div style={{ width: room, textAlign: a, transform: `scale(${push})`, transformOrigin: a === "center" ? "50% 50%" : a === "left" ? "0% 50%" : "100% 50%", color: ink }}>
          {kicker && <div style={{ fontFamily: l.body, fontWeight: 600, fontSize: 30 * u, letterSpacing: "-0.005em", color: onAccent ? undefined : l.accent, marginBottom: 26 * u, ...small(from) }}>{kicker}</div>}
          <div style={{ fontFamily: l.display, fontWeight: l.displayWeight, fontSize, lineHeight: 1.04, letterSpacing: l.caps ? "-0.01em" : "-0.038em", textTransform: l.caps ? "uppercase" : "none", textWrap: "balance" }}>
            {lines.map((words, i) => {
              if (motion === "focus") return <div key={i}>{line(words, i)}</div>;
              const e = settle(clamp01((s.t - when[i]![0]!) / 0.95)), o = lift(clamp01(out * 1.15 - 0.06 * i));
              return (
                // The window is a little taller than the line so descenders and accents aren't cut off.
                <div key={i} style={{ overflow: "hidden", padding: "0.12em 0.06em 0.2em", margin: "-0.12em -0.06em -0.2em" }}>
                  <div style={{ transform: `translateY(${(1 - e) * 125 - o * 125}%) rotate(${(1 - e) * 3}deg)`, transformOrigin: a === "right" ? "100% 100%" : "0% 100%" }}>{line(words, i)}</div>
                </div>
              );
            })}
          </div>
          {sub && (
            <div style={{ fontFamily: l.body, fontWeight: 400, fontSize: 40 * u, lineHeight: 1.4, letterSpacing: "-0.01em", marginTop: 34 * u, textWrap: "balance", ...small(from + 0.25 + Math.min(0.5, lines.flat().length * step)) }}>
              <span style={{ opacity: 0.66 }}>{sub}</span>
            </div>
          )}
        </div>
      </AbsoluteFill>
    </AbsoluteFill>
  );
}
