/**
 * The space a product is shown in: one soft light from above, a floor that falls away, and a trace of the accent. Every
 * shot on the same stage shares its light, so a transition between two of them reads as one place.
 */
import { AbsoluteFill } from "remotion";
import { Grain, isLight } from "./parts.tsx";
import { useLook, useScene } from "./scene.tsx";

export type StageTone = "light" | "dark" | "accent";
type Look = ReturnType<typeof useLook>;

/** `stage` follows the look's paper; `stage-light`, `stage-dark` and `stage-accent` say. */
export const stageTone = (bg: string, l: Pick<Look, "paper">): StageTone => (bg === "stage-dark" ? "dark" : bg === "stage-light" ? "light" : bg === "stage-accent" ? "accent" : isLight(l.paper) ? "light" : "dark");
export const stageIsLight = (bg: string, l: Pick<Look, "paper" | "accent">) => {
  const tone = stageTone(bg, l);
  return tone === "accent" ? isLight(l.accent) : tone === "light";
};

export function Stage({ tone, glow = 1 }: { tone?: StageTone; glow?: number }) {
  const l = useLook();
  const { start, t } = useScene();
  const kind = tone ?? stageTone("stage", l);
  const base = kind === "accent" ? l.accent : kind === "light" ? (isLight(l.paper) ? l.paper : "#f4f4f2") : !isLight(l.paper) ? l.paper : isLight(l.ink) ? "#0b0c10" : l.ink;
  // The accent's light moves with the cut's clock, not the shot's, so it doesn't jump at a transition.
  const sway = (start + t) * 0.6;
  const x = 72 - 40 * (0.5 - 0.5 * Math.cos(sway * 0.16));
  const mixed = (c: string, pct: number, into = "transparent") => `color-mix(in oklab, ${c} ${pct}%, ${into})`;
  const layers = kind === "dark"
    ? [`radial-gradient(75% 60% at 50% -8%, ${mixed("#ffffff", 15)}, transparent 74%)`, `radial-gradient(58% 62% at ${x}% 108%, ${mixed(l.accent, 15 * glow)}, transparent 74%)`, `linear-gradient(180deg, transparent 58%, ${mixed("#000000", 34)} 100%)`]
    : kind === "light"
      ? [`radial-gradient(80% 70% at 50% -5%, ${mixed("#ffffff", 95)}, transparent 75%)`, `radial-gradient(55% 60% at ${x}% 112%, ${mixed(l.accent, 20 * glow)}, transparent 74%)`, `linear-gradient(180deg, transparent 55%, ${mixed(l.ink, 7)} 100%)`]
      : [`radial-gradient(80% 75% at 50% -10%, ${mixed("#ffffff", 26)}, transparent 72%)`, `linear-gradient(180deg, transparent 45%, ${mixed("#000000", 26)} 100%)`];
  return (
    <AbsoluteFill style={{ background: base }}>
      <AbsoluteFill style={{ background: layers.join(", ") }} />
      {/* A breath of grain keeps wide gradients from banding once they're compressed. */}
      <Grain amount={kind === "light" ? 0.05 : 0.09} />
    </AbsoluteFill>
  );
}
