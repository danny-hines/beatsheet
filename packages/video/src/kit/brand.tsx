import type { Brand as Identity } from "@beatsheet/schema";
import type { CSSProperties } from "react";
import { AbsoluteFill, Img } from "remotion";
import { GridLines, isLight } from "./parts.tsx";
import { ease, prog, useAt, useLook, useScene, type At } from "./scene.tsx";

/** Reusable graphics keep their copy in the shot and read their identity from the active kit. */
export type BrandProps = {
  variant?: "opener" | "lower-third" | "end-card" | "callout" | "stat";
  title?: string;
  subtitle?: string;
  kicker?: string;
  bg?: string;
  logo?: Identity["logoMode"] | "light" | "dark";
  motion?: Identity["motion"];
  motif?: Identity["motif"];
  at?: At;
};

/** An explicit artwork choice wins. In automatic mode use the approved contrasting artwork. */
function artwork(brand: Identity | undefined, logo: BrandProps["logo"], lightSurface: boolean, fallback?: string) {
  const mode = logo ?? brand?.logoMode;
  if (mode === "none") return;
  const logos = brand?.logos;
  const onSurface = lightSurface ? logos?.dark : logos?.light;
  const selected = logo !== undefined || mode === "mark" ? mode : undefined;
  return (selected && logos?.[selected]) ?? onSurface ?? logos?.primary ?? fallback ?? logos?.mark;
}

/** Reserve space for wide glyphs and long unbroken names, even before web fonts have loaded.
 * Keep intentional line breaks. CSS balances the rest inside the available width. */
function typeSize(copy: string, maxWidth: number, maxSize: number, lines: number) {
  const rows = copy.split("\n");
  const longest = copy.split(/\s+/).reduce((size, word) => Math.max(size, word.length), 0);
  const columns = Math.max(1, longest, (copy.length * 1.15) / lines);
  return Math.min(maxSize, maxWidth / (columns * 0.77)) * Math.min(1, lines / rows.length);
}

/** One clock for the logo, label, headline and supporting line. Compress entrances for short slots. */
function entrance(motion: BrandProps["motion"], t: number, duration: number, delay: number, u: number): CSSProperties {
  if (motion === "cut") return { opacity: t >= 0 ? 1 : 0 };
  const span = Math.min(1, Math.max(0.001, duration * 0.65));
  const p = prog(t / span, delay, 0.56, motion === "wipe" ? ease.inOut : ease.out);
  if (p === 0 || p === 1) return { opacity: p };
  if (motion === "rise") return { opacity: p, transform: `translateY(${(1 - p) * 58 * u}px)` };
  if (motion === "wipe") {
    const edge = p * 118;
    return { clipPath: `polygon(0% 0%, ${edge}% 0%, ${edge - 18}% 100%, 0% 100%)` };
  }
  return { opacity: p };
}

/** A family of contour lines, cropped at the edge opposite the copy. */
function Contours({ color, vertical, centered }: { color: string; vertical: boolean; centered: boolean }) {
  return (
    <svg viewBox="0 0 1000 1000" preserveAspectRatio="none" aria-hidden style={{ position: "absolute", inset: 0, width: "100%", height: "100%" }}>
      <g fill="none" stroke={color} strokeWidth={vertical ? 1.6 : 1.25} transform={vertical ? "translate(1000 0) rotate(90)" : undefined}>
        {Array.from({ length: 32 }, (_, i) => (
          <path key={i} opacity={0.025 + i * 0.012} transform={`translate(${i * 13 + (centered ? 135 : 0)} 0)`}
            d="M 1020 -40 C 930 285 575 130 663 540 S 556 888 524 1090" />
        ))}
      </g>
    </svg>
  );
}

export function Brand({ variant = "opener", title, subtitle, kicker, bg, logo, motion, motif, at }: BrandProps) {
  const s = useScene();
  const l = useLook();
  const { u, width, height, vertical, brand } = s;
  const start = useAt(at);
  const decoration = motif ?? brand?.motif;
  const enter = (delay: number) => entrance(motion ?? brand?.motion ?? "wipe", s.t - start, s.duration - start, delay, u);
  const lower = variant === "lower-third";
  const callout = variant === "callout";
  const overlay = lower || callout;
  const end = variant === "end-card";
  const stat = variant === "stat";
  const transparent = bg === "none";
  const surface = transparent ? l.ink : l.color(bg, end || callout ? l.paper : l.ink);
  const foreground = surface === l.ink ? l.paper : surface === l.paper ? l.ink : isLight(surface) ? l.ink : l.paper;
  const accent = surface === l.accent ? foreground : l.accent;
  const badgeText = isLight(accent) === isLight(l.paper) ? l.ink : l.paper;
  const id = artwork(brand, logo, isLight(surface), s.look.logo);
  const src = id && s.asset(id);
  const name = (logo ?? brand?.logoMode) === "none" ? "" : brand?.name;
  const heading = String(title ?? "").trim();
  const headline = l.caps ? heading.toUpperCase() : heading;
  const label = String(kicker ?? "").trim();
  const sub = String(subtitle ?? "").trim();
  const margin = width * (vertical ? 0.075 : 0.066);
  const boxWidth = overlay ? Math.min(width - 2 * margin, (callout ? 774 : 1120) * u) : width - 2 * margin;
  const pad = overlay ? 38 * u : 0;
  const textWidth = boxWidth - pad * 2;
  const titleSize = overlay ? (callout ? 67 : 78) : end ? 104 : stat ? 395 : vertical ? 206 : 183;
  const lines = stat ? 1 : vertical && !overlay ? 3 : 2;
  const logoWidth = Math.min(textWidth, (end ? 720 : overlay ? 300 : 430) * u);
  const logoHeight = (end ? 195 : overlay ? 60 : 92) * u;
  const logoBlock = src ? (
    <Img src={src} alt={name ?? "Logo"} pauseWhenLoading style={{ display: "block", width: logoWidth, height: logoHeight, objectFit: "contain", objectPosition: end ? "center" : "left center" }} />
  ) : name && name !== heading ? (
    <div style={{ fontFamily: l.display, fontWeight: l.displayWeight, letterSpacing: "-0.035em", fontSize: typeSize(name, textWidth, (end ? 150 : overlay ? 38 : 61) * u, 1) }}>{name}</div>
  ) : null;
  const alignment = end ? "center" : "flex-start";
  const gap = (overlay ? 16 : 32) * u;
  const copy = (
    <div style={{ display: "flex", flexDirection: "column", alignItems: alignment, textAlign: end ? "center" : "left", gap, width: "100%", overflowWrap: "anywhere", whiteSpace: "pre-line" }}>
      {label && (
        <div style={{ ...enter(0.08), maxWidth: "100%", padding: "0.28em 0.5em", backgroundColor: accent, color: badgeText, fontFamily: l.mono, fontWeight: 700, fontSize: typeSize(label, textWidth * 0.9, (overlay ? 30 : 43) * u, 1), letterSpacing: "0.06em", lineHeight: 1.1 }}>{label}</div>
      )}
      {headline && (
        <div style={{ ...enter(0.15), maxWidth: "100%", fontFamily: l.display, fontWeight: l.displayWeight, lineHeight: 1.01, letterSpacing: "-0.045em", fontSize: typeSize(headline, textWidth, titleSize * u, lines), textWrap: "balance", color: stat ? accent : foreground }}>{headline}</div>
      )}
      {sub && (
        <div style={{ ...enter(0.26), maxWidth: "100%", fontFamily: l.body, lineHeight: 1.2, fontSize: typeSize(sub, textWidth, (overlay ? 40 : 58) * u, 2), textWrap: "pretty" }}>{sub}</div>
      )}
    </div>
  );
  if (overlay) {
    return (
      <AbsoluteFill style={{ color: foreground, justifyContent: callout ? "center" : "flex-end", alignItems: callout ? "flex-end" : "flex-start", padding: `0 ${margin}px ${height * (vertical ? 0.27 : 0.18)}px` }}>
        <div style={{ position: "relative", width: boxWidth, ...enter(0) }}>
          <div style={{ backgroundColor: transparent ? undefined : surface, boxShadow: transparent ? undefined : `0 ${8 * u}px ${36 * u}px #0002`, padding: pad, borderTop: `${9 * u}px solid ${accent}` }}>
            {logoBlock && <div style={{ ...enter(0.04), marginBottom: gap }}>{logoBlock}</div>}
            {copy}
          </div>
          {callout && (
            <svg viewBox="0 0 210 150" aria-hidden style={{ position: "absolute", top: "100%", left: 0, width: 210 * u, height: 150 * u }}>
              <path d="M 160 0 L 48 112" fill="none" stroke={accent} strokeWidth={6} />
              <circle cx={48} cy={112} r={22} fill={accent} stroke={surface} strokeWidth={6} />
            </svg>
          )}
        </div>
      </AbsoluteFill>
    );
  }
  return (
    <AbsoluteFill style={{ overflow: "hidden", backgroundColor: transparent ? undefined : surface, color: foreground }}>
      {!transparent && decoration === "contours" && <Contours color={accent} vertical={vertical} centered={end} />}
      {!transparent && decoration === "grid" && (
        <AbsoluteFill style={{ opacity: 0.15 }}>
          <GridLines color={accent} step={72 * u} thickness={3 * u} />
        </AbsoluteFill>
      )}
      <AbsoluteFill style={{ padding: `${height * 0.09}px ${margin}px ${height * (vertical && !end ? 0.27 : 0.09)}px`, alignItems: alignment, justifyContent: end ? "center" : "space-between", gap }}>
        <div style={enter(0)}>{logoBlock}</div>
        {copy}
      </AbsoluteFill>
    </AbsoluteFill>
  );
}
