import * as React from "react";
import type { ReactNode } from "react";
import { AbsoluteFill, useVideoConfig } from "remotion";

/** An insert for another editor must fail cleanly instead of embedding an error card in the movie. */
export const RenderingInsert = React.createContext(false);

/**
 * Shows what's wrong with a scene in its place (a compile error, a missing export, a crash) as a red banner over
 * `fallback`: on the picture track, the shot's placeholder card, so a scene written for another project's composition
 * still reads as what it's meant to be; on an overlay track, nothing (and the banner sits top right), so the picture
 * underneath and its own banner still show.
 */
export function SceneProblem({ title, message, fallback }: { title: string; message: string; fallback?: ReactNode }) {
  const { width, height } = useVideoConfig();
  if (React.useContext(RenderingInsert)) throw new Error(`${title}. ${message}`);
  const u = Math.min(width, height) / 1080;
  return (
    <AbsoluteFill>
      {fallback}
      <AbsoluteFill data-beatsheet-error="scene" style={{ justifyContent: "flex-start", alignItems: fallback ? "flex-start" : "flex-end", padding: 24 * u, pointerEvents: "none" }}>
        <div style={{ background: "rgba(42,15,18,0.94)", color: "#ffd7d2", borderRadius: 10 * u, padding: `${12 * u}px ${18 * u}px`, fontFamily: "SF Mono, Menlo, monospace", fontSize: 20 * u, lineHeight: 1.4, maxWidth: "80%" }}>
          <div style={{ color: "#ff8a80", fontWeight: 700 }}>{title}</div>
          <div style={{ whiteSpace: "pre-wrap" }}>{message.split("\n").slice(0, 4).join("\n")}</div>
        </div>
      </AbsoluteFill>
    </AbsoluteFill>
  );
}
