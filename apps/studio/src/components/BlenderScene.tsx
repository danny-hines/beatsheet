import { BlenderSceneProps, formatTime, frozen, swapBlenderScreen, type Asset, type Shot } from "@beatsheet/schema";
import { useMemo, useState } from "react";
import { actions, useProject, useTimeline } from "../store";
import { NumberField } from "./ui";
import "./blender-scene.css";

const assetName = (asset: Asset) => asset.label?.trim() || asset.path.split(/[\\/]/).pop() || asset.id;

/** A rendered scene an agent placed: what its display shows can change without a new render. */
export function BlenderControls({ shot }: { shot: Shot }) {
  const p = useProject();
  const [error, setError] = useState("");
  const resolved = useTimeline().shots.find((s) => s.id === shot.id);
  const parsed = useMemo(() => BlenderSceneProps.safeParse(shot.content.kind === "coded" ? shot.content.props : undefined), [shot.content]);
  if (!parsed.success) return <p className="small warn">Check the Blender scene. {parsed.error.issues[0]?.message}</p>;
  const { plates, screen, from } = parsed.data;
  if (!plates[0]?.trackCorners) return null;
  const duration = resolved ? resolved.end - resolved.start : shot.duration ?? 0;
  const locked = frozen(p, shot) || !!p.stages.craft.locked || !!p.stages.assemble.locked;
  const options = p.assets.filter((a) => (a.kind === "image" || a.kind === "video")
    && !(a.blender && a.tags?.includes("show-kit") && a.id !== screen) && !plates.some((plate) => plate.asset === a.id));
  const video = options.find((a) => a.id === screen && a.kind === "video");
  const max = Math.max(0, (video?.duration ?? 0) - duration);
  // Choosing a different movie starts it at zero. The trim belongs to this placement.
  function swap(id: string, at: number) {
    setError("");
    try {
      actions.edit((draft) => swapBlenderScreen(draft, shot.id, id, at));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }
  return <>
    <div className="blender-screen">
      <label>Screen
        <select value={screen ?? ""} disabled={locked} onChange={(e) => swap(e.target.value, 0)}>
          {!screen && <option value="">Choose an image or video…</option>}
          {options.map((a) => {
            const short = a.kind === "video" && (a.duration ?? 0) + 0.001 < duration;
            return <option key={a.id} value={a.id} disabled={short}>
              {assetName(a)}{a.kind === "video" ? " · " + formatTime(a.duration ?? 0) : ""}{short ? " (too short)" : ""}
            </option>;
          })}
        </select>
      </label>
      {video && max > 0 && <label>Start at
        <NumberField key={video.id} value={from ?? 0} disabled={locked} min={0} max={max} step={0.1} suffix="s"
          onCommit={(v) => swap(video.id, Math.min(max, Math.max(0, v)))} />
      </label>}
    </div>
    {error && <p className="warn small" role="alert">{error}</p>}
  </>;
}
