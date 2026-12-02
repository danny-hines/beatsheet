/**
 * Multi-angle Set creation workflow (`SetSteps`) for `kind: "place"` cast entries:
 * - Step 1: Room description, structured spatial notes (surfaces, N/E/S/W/center zones, light motivation) & Master Anchor.
 * - Step 2: Spatial Backbone — either an elevated 3/4 Dollhouse Cutaway (fast, works for any room) or an interactive
 *   Parametric 3D Room Stage (2D floorplan with draggable furniture/lights/camera pins + live Three.js clay viewport
 *   and 1-click 3D clay guide capture; automatically reused by `kit:Previs` shot blockouts).
 * - Step 3: Named Camera Angles (`@set:angle`) generated in strict Star Topology (`[master, clayGuide, cutaway]`) with
 *   automatic physical light-side inversion on reverse angles — and 1:1 pixel-locked relighting on state variants (`@set/night`).
 * - Step 4 (optional): Empty-set walkthrough video (`tour`) for continuous 3D video references in Seedance 2.5 / MAGI-2.
 */
import type { MakeJob, SheetKind } from "@beatsheet/engine";
import {
  createSetStagePreset,
  facingFromCamera,
  lightSideFromCamera,
  resolveSetViews,
  SET_FACINGS,
  SET_LIGHT_SIDES,
  SET_STAGE_ITEM_KINDS,
  SET_STAGE_PRESETS,
  SET_WALL_SIDES,
  setAnchorView,
  slugify,
  type CastMember,
  type ResolvedSetView,
  type SetCamera,
  type SetFacing,
  type SetLightSide,
  type SetSpatial,
  type SetStage,
  type SetStageItem,
  type SetStageItemKind,
  type SetStageOpening,
  type SetVariantMode,
  type SetView,
  type SetWallSide,
} from "@beatsheet/schema";
import { renderSetStageCutaway, renderSetStageView } from "@beatsheet/video";
import { useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import { hideBroken, posterUrl, proxyUrl } from "../lib";
import { actions, useProject } from "../store";
import { AddPhotoTile } from "./CastSteps";
import { Icon } from "./Icon";
import { madeWith } from "./Takes";
import { TextField } from "./ui";
import { Viewer } from "./Viewer";

const LIGHT_LABELS: Record<SetLightSide, string> = {
  left: "Light from left",
  right: "Light from right",
  front: "Front-lit (source behind cam)",
  back: "Back-lit (source ahead)",
  overhead: "Overhead light",
  even: "Even light",
};

const FACING_LABELS: Record<SetFacing, string> = {
  north: "North",
  "north-east": "North-East",
  east: "East",
  "south-east": "South-East",
  south: "South",
  "south-west": "South-West",
  west: "West",
  "north-west": "North-West",
  overhead: "Overhead",
  custom: "Custom",
};

const ITEM_DEFAULTS: Record<SetStageItemKind, { label: string; w: number; h: number; d: number; y?: number }> = {
  desk: { label: "Desk", w: 1.6, h: 0.75, d: 0.78 },
  table: { label: "Table", w: 1.4, h: 0.75, d: 0.9 },
  chair: { label: "Chair", w: 0.62, h: 0.95, d: 0.6 },
  sofa: { label: "Sofa / Armchair", w: 1.6, h: 0.84, d: 0.88 },
  shelf: { label: "Bookshelf", w: 0.4, h: 2.2, d: 1.8 },
  bed: { label: "Bed", w: 2.0, h: 0.62, d: 1.6 },
  cabinet: { label: "Cabinet", w: 1.2, h: 0.85, d: 0.5 },
  screen: { label: "Monitor", w: 0.7, h: 0.44, d: 0.08, y: 0.75 },
  lamp: { label: "Lamp", w: 0.34, h: 1.5, d: 0.34 },
  plant: { label: "Plant", w: 0.5, h: 1.2, d: 0.5 },
  rug: { label: "Rug", w: 2.2, h: 0.02, d: 1.8 },
  wall: { label: "Partition", w: 1.4, h: 2.4, d: 0.14 },
  prop: { label: "Prop", w: 0.5, h: 0.5, d: 0.5 },
};

const CAM_COLORS = ["#f59e0b", "#38bdf8", "#a78bfa", "#34d399", "#fb7185", "#facc15", "#60a5fa"];

const round2 = (n: number) => Math.round(n * 20) / 20;
const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

async function uploadSetGuide(
  projectId: string,
  memberId: string,
  payload: { data: string; view?: string; look?: string; target?: "view-guide" | "cutaway"; label?: string },
): Promise<{ asset?: { id: string }; error?: string }> {
  await actions.flushSave();
  const res = await fetch(`/api/projects/${projectId}/cast/${memberId}/set-guide`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(payload),
  }).catch(() => undefined);
  if (!res) return { error: "Couldn't reach the engine" };
  const j = (await res.json().catch(() => ({}))) as { asset?: { id: string }; error?: string };
  if (!res.ok) return { error: j.error ?? `Guide save failed (${res.status})` };
  await actions.reload();
  return j;
}

type DragTarget =
  | { kind: "cam-pos"; viewId: string }
  | { kind: "cam-target"; viewId: string }
  | { kind: "item"; itemId: string }
  | { kind: "light"; lightId: string };

/** Interactive 2D top-down room floorplan + live Three.js clay viewport for Phase 2 precision interior angles. */
function RoomStageEditor({
  projectId,
  member,
  variant,
  views,
  selectedViewId,
  onSelectView,
  onUpdateStage,
  onUpdateCamera,
  onAddAngle,
  onApplyPreset,
  onClearStage,
}: {
  projectId: string;
  member: CastMember;
  variant?: NonNullable<CastMember["variants"]>[number];
  views: ResolvedSetView[];
  selectedViewId: string;
  onSelectView: (id: string) => void;
  onUpdateStage: (fn: (stage: SetStage) => void) => void;
  onUpdateCamera: (viewId: string, cam: SetCamera) => void;
  onAddAngle: (cam?: SetCamera) => void;
  onApplyPreset: (presetId: string) => void;
  onClearStage: () => void;
}) {
  const stage = member.stage;
  const [selectedItemId, setSelectedItemId] = useState<string>();
  const [clayUrl, setClayUrl] = useState<string>();
  const [snapping, setSnapping] = useState<string>("");
  const [snapError, setSnapError] = useState<string>("");
  const [drag, setDrag] = useState<DragTarget>();
  const svgRef = useRef<SVGSVGElement>(null);

  const selectedView = views.find((v) => v.id === selectedViewId) ?? views[0];
  const activeCamera: SetCamera | undefined = selectedView?.camera;
  const computedFacing = activeCamera ? facingFromCamera(activeCamera) : selectedView?.facing;
  const computedLight = activeCamera && stage ? lightSideFromCamera(activeCamera, stage) : selectedView?.lightSide;

  // Debounced live Three.js clay preview whenever stage geometry or the active camera pin changes.
  const previewKey = useMemo(
    () => (stage && activeCamera ? JSON.stringify([stage, activeCamera]) : ""),
    [stage, activeCamera],
  );
  useEffect(() => {
    if (!stage || !activeCamera) {
      setClayUrl(undefined);
      return;
    }
    let live = true;
    const t = setTimeout(() => {
      void renderSetStageView(stage, activeCamera, { width: 512, height: 288, look: "empty" }).then((url) => {
        if (live && url) setClayUrl(url);
      });
    }, drag ? 55 : 20);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [previewKey]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!stage) {
    return (
      <div className="set-stage-empty">
        <p className="dim small">
          Start from a parametric 3D room layout to position walls, windows, doors, furniture, and camera pins — beatsheet renders exact matte-grey clay guides for every angle and reuses the room inside <span className="mono">kit:Previs</span> blockouts.
        </p>
        <div className="set-presets">
          {SET_STAGE_PRESETS.map((pr) => (
            <button key={pr.id} type="button" className="set-preset-card" onClick={() => onApplyPreset(pr.id)}>
              <strong>{pr.label}</strong>
              <span className="dim small">{pr.summary}</span>
            </button>
          ))}
        </div>
      </div>
    );
  }

  // SVG viewport coordinate mapping (room centered at [0, 0], -Z = North at top, +X = East at right).
  const SVG_W = 340;
  const SVG_H = 300;
  const PAD = 34;
  const scale = Math.min((SVG_W - PAD * 2) / Math.max(1.5, stage.width), (SVG_H - PAD * 2) / Math.max(1.5, stage.depth));
  const cx = SVG_W / 2;
  const cy = SVG_H / 2;
  const toSvgX = (x: number) => cx + x * scale;
  const toSvgY = (z: number) => cy + z * scale;
  const roomW = stage.width * scale;
  const roomH = stage.depth * scale;
  const roomX = cx - roomW / 2;
  const roomY = cy - roomH / 2;

  const clientToRoom = (e: ReactPointerEvent<SVGSVGElement>): [number, number] => {
    const rect = svgRef.current!.getBoundingClientRect();
    const sx = ((e.clientX - rect.left) / rect.width) * SVG_W;
    const sy = ((e.clientY - rect.top) / rect.height) * SVG_H;
    const rx = (sx - cx) / scale;
    const rz = (sy - cy) / scale;
    return [round2(clamp(rx, -stage.width / 2 + 0.15, stage.width / 2 - 0.15)), round2(clamp(rz, -stage.depth / 2 + 0.15, stage.depth / 2 - 0.15))];
  };

  const onPointerMove = (e: ReactPointerEvent<SVGSVGElement>) => {
    if (!drag || !svgRef.current) return;
    const [rx, rz] = clientToRoom(e);
    if (drag.kind === "cam-pos") {
      const vw = views.find((v) => v.id === drag.viewId);
      if (!vw?.camera) return;
      onUpdateCamera(vw.id, { ...vw.camera, pos: [rx, vw.camera.pos[1], rz] });
    } else if (drag.kind === "cam-target") {
      const vw = views.find((v) => v.id === drag.viewId);
      if (!vw?.camera) return;
      onUpdateCamera(vw.id, { ...vw.camera, target: [rx, vw.camera.target[1], rz] });
    } else if (drag.kind === "item") {
      onUpdateStage((st) => {
        const it = st.items.find((x) => x.id === drag.itemId);
        if (it) {
          it.x = rx;
          it.z = rz;
        }
      });
    } else if (drag.kind === "light") {
      onUpdateStage((st) => {
        const lt = st.lights?.find((x) => x.id === drag.lightId);
        if (lt) lt.pos = [rx, lt.pos[1], rz];
      });
    }
  };

  const startDrag = (target: DragTarget) => (e: ReactPointerEvent) => {
    e.stopPropagation();
    svgRef.current?.setPointerCapture(e.pointerId);
    setDrag(target);
    if (target.kind === "cam-pos" || target.kind === "cam-target") onSelectView(target.viewId);
    if (target.kind === "item") setSelectedItemId(target.itemId);
  };

  const snapOneGuide = async (vw: ResolvedSetView) => {
    if (!vw.camera) return;
    setSnapError("");
    setSnapping(`Snapping ${vw.label}…`);
    try {
      const data = await renderSetStageView(stage, vw.camera, { width: 1024, height: 576, look: "empty", format: "image/jpeg", quality: 0.92 });
      if (!data) throw new Error("WebGL clay render unavailable in this browser");
      const r = await uploadSetGuide(projectId, member.id, { data, view: vw.id, look: variant?.id, target: "view-guide" });
      if (r.error) setSnapError(r.error);
    } catch (err) {
      setSnapError(err instanceof Error ? err.message : String(err));
    } finally {
      setSnapping("");
    }
  };

  const snapAllGuides = async () => {
    const pinned = views.filter((v) => !!v.camera);
    if (!pinned.length) return;
    setSnapError("");
    setSnapping(`Snapping ${pinned.length} clay guides…`);
    try {
      for (const vw of pinned) {
        const data = await renderSetStageView(stage, vw.camera!, { width: 1024, height: 576, look: "empty", format: "image/jpeg", quality: 0.92 });
        if (!data) throw new Error("WebGL clay render unavailable");
        const r = await uploadSetGuide(projectId, member.id, { data, view: vw.id, look: variant?.id, target: "view-guide" });
        if (r.error) throw new Error(r.error);
      }
    } catch (err) {
      setSnapError(err instanceof Error ? err.message : String(err));
    } finally {
      setSnapping("");
    }
  };

  const snapClayCutaway = async () => {
    setSnapError("");
    setSnapping("Snapping 3D clay cutaway…");
    try {
      const data = await renderSetStageCutaway(stage, { width: 1024, height: 576, yawDeg: 42, look: "empty", format: "image/jpeg" });
      if (!data) throw new Error("WebGL cutaway render unavailable");
      const r = await uploadSetGuide(projectId, member.id, { data, look: variant?.id, target: "cutaway" });
      if (r.error) setSnapError(r.error);
    } catch (err) {
      setSnapError(err instanceof Error ? err.message : String(err));
    } finally {
      setSnapping("");
    }
  };

  const selectedItem = stage.items.find((x) => x.id === selectedItemId);

  const addItem = (kind: SetStageItemKind) => {
    const def = ITEM_DEFAULTS[kind];
    let newId: string = kind;
    for (let n = 2; stage.items.some((x) => x.id === newId); n++) newId = `${kind}-${n}`;
    onUpdateStage((st) => {
      st.items.push({ id: newId, label: def.label, kind, x: 0, z: 0, ...(def.y ? { y: def.y } : {}), w: def.w, h: def.h, d: def.d });
    });
    setSelectedItemId(newId);
  };

  const addOpening = (kind: SetStageOpening["kind"]) => {
    let newId = `${kind}-1`;
    for (let n = 2; stage.openings.some((x) => x.id === newId); n++) newId = `${kind}-${n}`;
    onUpdateStage((st) => {
      st.openings.push({
        id: newId,
        kind,
        wall: kind === "window" ? "north" : "south",
        at: 0,
        width: kind === "window" ? 1.6 : 0.9,
        height: kind === "window" ? 1.45 : 2.1,
        sill: kind === "window" ? 0.85 : 0,
      });
    });
  };

  const addLight = () => {
    const list = stage.lights ?? [];
    let newId = "light-1";
    for (let n = 2; list.some((x) => x.id === newId); n++) newId = `light-${n}`;
    onUpdateStage((st) => {
      (st.lights ??= []).push({ id: newId, label: "Practical lamp", kind: "lamp", pos: [0, 1.4, 0], intensity: 0.8 });
    });
  };

  return (
    <div className="set-stage-wrap">
      <div className="set-stage-grid">
        <div className="set-floorplan-pane">
          <div className="set-pane-head small">
            <strong>2D Floorplan</strong>
            <span className="dim">
              {stage.width.toFixed(1)}m × {stage.depth.toFixed(1)}m × {stage.height.toFixed(1)}m · drag pins &amp; furniture
            </span>
          </div>
          <svg
            ref={svgRef}
            className={`set-floorplan${drag ? " dragging" : ""}`}
            viewBox={`0 0 ${SVG_W} ${SVG_H}`}
            onPointerMove={onPointerMove}
            onPointerUp={(e) => {
              if (drag) {
                svgRef.current?.releasePointerCapture(e.pointerId);
                setDrag(undefined);
              }
            }}
            onPointerCancel={() => setDrag(undefined)}
          >
            {/* Compass labels */}
            <text x={cx} y={14} textAnchor="middle" className="fp-compass">N</text>
            <text x={cx} y={SVG_H - 6} textAnchor="middle" className="fp-compass">S</text>
            <text x={12} y={cy + 4} textAnchor="middle" className="fp-compass">W</text>
            <text x={SVG_W - 12} y={cy + 4} textAnchor="middle" className="fp-compass">E</text>

            {/* Floor background & 1m grid */}
            <rect x={roomX} y={roomY} width={roomW} height={roomH} className="fp-floor" />
            {Array.from({ length: Math.floor(stage.width) + 1 }, (_, i) => {
              const gx = roomX + ((i - stage.width / 2 + Math.ceil(stage.width / 2)) * scale);
              if (gx <= roomX + 2 || gx >= roomX + roomW - 2) return null;
              return <line key={`gx-${i}`} x1={gx} y1={roomY} x2={gx} y2={roomY + roomH} className="fp-grid" />;
            })}
            {Array.from({ length: Math.floor(stage.depth) + 1 }, (_, i) => {
              const gz = roomY + ((i - stage.depth / 2 + Math.ceil(stage.depth / 2)) * scale);
              if (gz <= roomY + 2 || gz >= roomY + roomH - 2) return null;
              return <line key={`gz-${i}`} x1={roomX} y1={gz} x2={roomX + roomW} y2={gz} className="fp-grid" />;
            })}

            {/* Furniture blocks (rugs first, then taller items) */}
            {[...stage.items]
              .sort((a, b) => (a.kind === "rug" ? -1 : b.kind === "rug" ? 1 : (a.y ?? 0) - (b.y ?? 0)))
              .map((it) => {
                const iw = Math.max(8, it.w * scale);
                const id = Math.max(8, it.d * scale);
                const ix = toSvgX(it.x);
                const iy = toSvgY(it.z);
                const isSel = it.id === selectedItemId;
                return (
                  <g
                    key={it.id}
                    transform={`translate(${ix}, ${iy}) rotate(${-(it.rot ?? 0)})`}
                    className={`fp-item${it.kind === "rug" ? " rug" : ""}${isSel ? " sel" : ""}`}
                    onPointerDown={startDrag({ kind: "item", itemId: it.id })}
                  >
                    <rect x={-iw / 2} y={-id / 2} width={iw} height={id} rx={2} />
                    {iw >= 26 && id >= 14 && (
                      <text x={0} y={3} textAnchor="middle" className="fp-item-lbl">
                        {it.label.slice(0, 12)}
                      </text>
                    )}
                  </g>
                );
              })}

            {/* Room perimeter walls */}
            <rect x={roomX} y={roomY} width={roomW} height={roomH} className="fp-walls" />

            {/* Wall openings (windows in cyan, doors in amber, arches dashed) */}
            {stage.openings.map((o) => {
              const horiz = o.wall === "north" || o.wall === "south";
              const px = o.width * scale;
              const x1 = horiz ? toSvgX(o.at) - px / 2 : o.wall === "east" ? roomX + roomW : roomX;
              const y1 = horiz ? (o.wall === "north" ? roomY : roomY + roomH) : toSvgY(o.at) - px / 2;
              const x2 = horiz ? x1 + px : x1;
              const y2 = horiz ? y1 : y1 + px;
              return <line key={o.id} x1={x1} y1={y1} x2={x2} y2={y2} className={`fp-open ${o.kind}`} />;
            })}

            {/* Light markers */}
            {(stage.lights ?? []).map((lt) => (
              <g
                key={lt.id}
                transform={`translate(${toSvgX(lt.pos[0])}, ${toSvgY(lt.pos[2])})`}
                className="fp-light"
                onPointerDown={startDrag({ kind: "light", lightId: lt.id })}
              >
                <circle r={6} />
                <circle r={2} className="fp-light-core" />
              </g>
            ))}

            {/* Camera pins + FOV cones + draggable aim handles */}
            {views.map((vw, idx) => {
              if (!vw.camera) return null;
              const color = CAM_COLORS[idx % CAM_COLORS.length]!;
              const isSel = vw.id === selectedView?.id;
              const px = toSvgX(vw.camera.pos[0]);
              const py = toSvgY(vw.camera.pos[2]);
              const tx = toSvgX(vw.camera.target[0]);
              const ty = toSvgY(vw.camera.target[2]);
              const ang = Math.atan2(ty - py, tx - px);
              const halfFov = Math.atan(18 / (vw.camera.lens ?? 35)); // horizontal half-angle (36mm sensor width)
              const coneLen = Math.min(82, Math.max(38, Math.hypot(tx - px, ty - py) * 0.72));
              const c1x = px + Math.cos(ang - halfFov) * coneLen;
              const c1y = py + Math.sin(ang - halfFov) * coneLen;
              const c2x = px + Math.cos(ang + halfFov) * coneLen;
              const c2y = py + Math.sin(ang + halfFov) * coneLen;
              return (
                <g key={vw.id} className={`fp-cam${isSel ? " sel" : ""}`}>
                  <polygon points={`${px},${py} ${c1x},${c1y} ${c2x},${c2y}`} fill={color} fillOpacity={isSel ? 0.24 : 0.1} stroke={color} strokeOpacity={isSel ? 0.7 : 0.3} strokeWidth={1} />
                  {isSel && (
                    <>
                      <line x1={px} y1={py} x2={tx} y2={ty} stroke={color} strokeDasharray="3 3" strokeWidth={1.2} />
                      <circle
                        cx={tx}
                        cy={ty}
                        r={5.5}
                        fill="#111318"
                        stroke={color}
                        strokeWidth={2}
                        className="fp-handle"
                        onPointerDown={startDrag({ kind: "cam-target", viewId: vw.id })}
                      />
                    </>
                  )}
                  <g className="fp-handle" onPointerDown={startDrag({ kind: "cam-pos", viewId: vw.id })}>
                    <circle cx={px} cy={py} r={isSel ? 9 : 7} fill={color} stroke="#0f1115" strokeWidth={1.8} />
                    <text x={px} y={py + 3} textAnchor="middle" className="fp-cam-n">
                      {idx + 1}
                    </text>
                  </g>
                </g>
              );
            })}
          </svg>
          <div className="set-cam-pills">
            {views.map((vw, idx) => (
              <button
                key={vw.id}
                type="button"
                className={`set-cam-pill small${vw.id === selectedView?.id ? " on" : ""}`}
                onClick={() => onSelectView(vw.id)}
              >
                <span className="set-cam-dot" style={{ background: CAM_COLORS[idx % CAM_COLORS.length] }} />
                {vw.label}
              </button>
            ))}
            <button
              type="button"
              className="set-cam-pill add small"
              onClick={() => onAddAngle({ pos: [0, 1.4, stage.depth * 0.35], target: [0, 1.1, -stage.depth * 0.35], lens: 35 })}
            >
              + Camera pin
            </button>
          </div>
        </div>

        <div className="set-clay-pane">
          <div className="set-pane-head small">
            <strong>Live 3D Clay · {selectedView?.label ?? "No camera"}</strong>
            {computedFacing && <span className="set-meta-pill">{FACING_LABELS[computedFacing]}</span>}
            {computedLight && <span className="set-meta-pill light">{LIGHT_LABELS[computedLight]}</span>}
          </div>
          <div className="set-clay-box">
            {clayUrl ? (
              <img src={clayUrl} alt={`3D clay preview for ${selectedView?.label ?? "camera"}`} />
            ) : (
              <div className="set-clay-empty dim small">
                {selectedView ? (
                  <>
                    This angle has no 3D camera pin yet.{" "}
                    <button
                      type="button"
                      className="link small"
                      onClick={() => onUpdateCamera(selectedView.id, { pos: [0, 1.42, stage.depth * 0.35], target: [0, 1.05, -stage.depth * 0.35], lens: 35 })}
                    >
                      Drop a camera pin
                    </button>
                  </>
                ) : (
                  "Add a camera pin to preview the 3D clay viewport."
                )}
              </div>
            )}
          </div>
          {selectedView && activeCamera && (
            <div className="set-cam-controls small">
              <label>
                Lens
                <select
                  value={activeCamera.lens ?? 35}
                  onChange={(e) => onUpdateCamera(selectedView.id, { ...activeCamera, lens: Number(e.target.value) })}
                >
                  {[24, 28, 35, 40, 50, 65, 85].map((mm) => (
                    <option key={mm} value={mm}>{mm}mm</option>
                  ))}
                </select>
              </label>
              <label>
                Cam height ({activeCamera.pos[1].toFixed(2)}m)
                <input
                  type="range"
                  min={0.45}
                  max={Math.max(2.2, stage.height - 0.15)}
                  step={0.05}
                  value={activeCamera.pos[1]}
                  onChange={(e) => onUpdateCamera(selectedView.id, { ...activeCamera, pos: [activeCamera.pos[0], Number(e.target.value), activeCamera.pos[2]] })}
                />
              </label>
              <label>
                Aim height ({activeCamera.target[1].toFixed(2)}m)
                <input
                  type="range"
                  min={0.2}
                  max={Math.max(2.2, stage.height - 0.15)}
                  step={0.05}
                  value={activeCamera.target[1]}
                  onChange={(e) => onUpdateCamera(selectedView.id, { ...activeCamera, target: [activeCamera.target[0], Number(e.target.value), activeCamera.target[2]] })}
                />
              </label>
            </div>
          )}
          <div className="make-row small">
            {selectedView && activeCamera && (
              <button type="button" className="primary small" disabled={!!snapping} onClick={() => void snapOneGuide(selectedView)}>
                {snapping ? snapping : selectedView.guide ? "Update clay guide" : "Snap clay guide"}
              </button>
            )}
            <button type="button" className="small" disabled={!!snapping || !views.some((v) => v.camera)} onClick={() => void snapAllGuides()}>
              Snap all guides
            </button>
            <button type="button" className="small" disabled={!!snapping} onClick={() => void snapClayCutaway()} title="Render a 3/4 open-top isometric clay cutaway from this 3D stage">
              Snap 3D cutaway
            </button>
          </div>
          {snapError && <p className="warn small">{snapError}</p>}
        </div>
      </div>

      <details className="set-stage-edit">
        <summary className="small">
          Edit room dimensions, windows/doors &amp; furniture ({stage.openings.length} openings · {stage.items.length} items)
        </summary>
        <div className="set-stage-edit-body small">
          <div className="set-dim-row">
            <label>
              Width (m)
              <input type="number" min={1.5} max={25} step={0.2} value={stage.width} onChange={(e) => onUpdateStage((s) => void (s.width = Math.max(1.5, Number(e.target.value) || 4)))} />
            </label>
            <label>
              Depth (m)
              <input type="number" min={1.5} max={25} step={0.2} value={stage.depth} onChange={(e) => onUpdateStage((s) => void (s.depth = Math.max(1.5, Number(e.target.value) || 4)))} />
            </label>
            <label>
              Ceiling (m)
              <input type="number" min={2} max={10} step={0.1} value={stage.height} onChange={(e) => onUpdateStage((s) => void (s.height = Math.max(2, Number(e.target.value) || 2.8)))} />
            </label>
            <span className="spacer" />
            <select
              value=""
              aria-label="Load room template"
              onChange={(e) => {
                if (e.target.value) onApplyPreset(e.target.value);
              }}
            >
              <option value="">Load template…</option>
              {SET_STAGE_PRESETS.map((pr) => (
                <option key={pr.id} value={pr.id}>{pr.label}</option>
              ))}
            </select>
            <button type="button" className="link danger small" onClick={onClearStage}>Remove 3D stage</button>
          </div>

          <div className="set-sub-row">
            <span className="dim">Add furniture:</span>
            {(["desk", "chair", "shelf", "sofa", "table", "screen", "lamp", "rug", "plant", "cabinet"] as SetStageItemKind[]).map((k) => (
              <button key={k} type="button" className="small" onClick={() => addItem(k)}>+ {ITEM_DEFAULTS[k].label.split(" ")[0]}</button>
            ))}
          </div>

          {selectedItem && (
            <div className="set-item-edit">
              <strong>Selected: {selectedItem.label}</strong>
              <input
                type="text"
                value={selectedItem.label}
                aria-label="Item label"
                onChange={(e) =>
                  onUpdateStage((s) => {
                    const it = s.items.find((x) => x.id === selectedItem.id);
                    if (it) it.label = e.target.value;
                  })
                }
              />
              <select
                value={selectedItem.kind ?? "prop"}
                aria-label="Item kind"
                onChange={(e) =>
                  onUpdateStage((s) => {
                    const it = s.items.find((x) => x.id === selectedItem.id);
                    if (it) it.kind = e.target.value as SetStageItemKind;
                  })
                }
              >
                {SET_STAGE_ITEM_KINDS.map((k) => (
                  <option key={k} value={k}>{k}</option>
                ))}
              </select>
              <label>W<input type="number" step={0.1} min={0.05} value={selectedItem.w} onChange={(e) => onUpdateStage((s) => void (s.items.find((x) => x.id === selectedItem.id)!.w = Math.max(0.05, Number(e.target.value) || 0.5)))} /></label>
              <label>H<input type="number" step={0.1} min={0.02} value={selectedItem.h} onChange={(e) => onUpdateStage((s) => void (s.items.find((x) => x.id === selectedItem.id)!.h = Math.max(0.02, Number(e.target.value) || 0.5)))} /></label>
              <label>D<input type="number" step={0.1} min={0.05} value={selectedItem.d} onChange={(e) => onUpdateStage((s) => void (s.items.find((x) => x.id === selectedItem.id)!.d = Math.max(0.05, Number(e.target.value) || 0.5)))} /></label>
              <label>Y<input type="number" step={0.05} min={0} value={selectedItem.y ?? 0} onChange={(e) => onUpdateStage((s) => void (s.items.find((x) => x.id === selectedItem.id)!.y = Math.max(0, Number(e.target.value) || 0)))} /></label>
              <label>Rot°<input type="number" step={15} value={selectedItem.rot ?? 0} onChange={(e) => onUpdateStage((s) => void (s.items.find((x) => x.id === selectedItem.id)!.rot = Number(e.target.value) || 0))} /></label>
              <button
                type="button"
                className="link danger small"
                onClick={() => {
                  onUpdateStage((s) => void (s.items = s.items.filter((x) => x.id !== selectedItem.id)));
                  setSelectedItemId(undefined);
                }}
              >
                Delete
              </button>
            </div>
          )}

          <div className="set-sub-row">
            <span className="dim">Openings &amp; lights:</span>
            <button type="button" className="small" onClick={() => addOpening("window")}>+ Window</button>
            <button type="button" className="small" onClick={() => addOpening("door")}>+ Door</button>
            <button type="button" className="small" onClick={() => addOpening("arch")}>+ Archway</button>
            <button type="button" className="small" onClick={addLight}>+ Light marker</button>
          </div>
          {stage.openings.length > 0 && (
            <div className="set-openings-list">
              {stage.openings.map((o) => (
                <div key={o.id} className="set-opening-row">
                  <span className={`set-open-badge ${o.kind}`}>{o.kind}</span>
                  <select
                    value={o.wall}
                    aria-label="Opening wall"
                    onChange={(e) => onUpdateStage((s) => void (s.openings.find((x) => x.id === o.id)!.wall = e.target.value as SetWallSide))}
                  >
                    {SET_WALL_SIDES.map((w) => (
                      <option key={w} value={w}>{w} wall</option>
                    ))}
                  </select>
                  <label>Offset<input type="number" step={0.15} value={o.at} onChange={(e) => onUpdateStage((s) => void (s.openings.find((x) => x.id === o.id)!.at = Number(e.target.value) || 0))} /></label>
                  <label>W<input type="number" step={0.1} min={0.3} value={o.width} onChange={(e) => onUpdateStage((s) => void (s.openings.find((x) => x.id === o.id)!.width = Math.max(0.3, Number(e.target.value) || 1)))} /></label>
                  <label>H<input type="number" step={0.1} min={0.4} value={o.height} onChange={(e) => onUpdateStage((s) => void (s.openings.find((x) => x.id === o.id)!.height = Math.max(0.4, Number(e.target.value) || 1.4)))} /></label>
                  <label>Sill<input type="number" step={0.1} min={0} value={o.sill ?? 0} onChange={(e) => onUpdateStage((s) => void (s.openings.find((x) => x.id === o.id)!.sill = Math.max(0, Number(e.target.value) || 0)))} /></label>
                  <button type="button" className="link danger small" onClick={() => onUpdateStage((s) => void (s.openings = s.openings.filter((x) => x.id !== o.id)))}>
                    <Icon name="close" size={11} />
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      </details>
    </div>
  );
}

/** Step-by-step multi-angle Set builder (`kind: "place"`): Master Anchor → Cutaway / 3D Stage → Named Angles → Walkthrough. */
export function SetSteps({
  projectId,
  member: m,
  variant,
  lookName,
  plainLabel,
  going,
  canMake,
  makeSummary,
  onMake,
  onMakeMany,
  onSwitchToPlain,
  edit,
  describe,
}: {
  projectId: string;
  member: CastMember;
  variant?: NonNullable<CastMember["variants"]>[number];
  lookName: string;
  plainLabel: string;
  going: MakeJob[];
  canMake: boolean;
  makeSummary: string;
  onMake: (kind: SheetKind, opts?: { view?: string; op?: "image" | "video" }) => void;
  onMakeMany: (items: { kind: SheetKind; view?: string }[]) => void;
  onSwitchToPlain?: () => void;
  edit: (fn: (m: CastMember) => void) => void;
  describe?: ReactNode;
}) {
  const p = useProject();
  const views = useMemo(() => resolveSetViews(m, variant), [m, variant]);
  const anchorView = useMemo(() => setAnchorView(m, variant), [m, variant]);
  const [backboneTab, setBackboneTab] = useState<"stage" | "cutaway">(() => (m.stage ? "stage" : "cutaway"));
  const [selectedViewId, setSelectedViewId] = useState<string>(() => anchorView?.id ?? views[0]?.id ?? "master");
  const [viewerAsset, setViewerAsset] = useState<string>();
  const [addingAngle, setAddingAngle] = useState(false);
  const [newAngleLabel, setNewAngleLabel] = useState("");
  const [newAngleFacing, setNewAngleFacing] = useState<SetFacing>("south");
  const [autoSnapBusy, setAutoSnapBusy] = useState<string>("");

  const look = variant ?? m;
  const variantMode: SetVariantMode = variant?.setMode ?? "relight";
  const isRedress = !!variant && variantMode === "redress";
  const masterId = anchorView?.id ?? "master";
  const baseMasterAsset = setAnchorView(m)?.asset ?? m.images?.[0];
  const ownMasterAsset = variant ? (!anchorView?.inherited ? anchorView?.asset : undefined) : (anchorView?.asset ?? m.images?.[0]);
  const masterAsset = ownMasterAsset ?? (variant ? baseMasterAsset : undefined);
  const cutaway = look.cutaway ?? (!isRedress && variant ? m.cutaway : undefined);
  const cutawayTakes = look.cutaways ?? [];
  const tour = look.tour ?? (variant ? m.tour : undefined);
  const readyViews = views.filter((v) => !!(variant ? !v.inherited && v.asset : v.asset));
  const baseViewsWithAssets = variant ? views.filter((v) => !!v.baseAsset) : [];
  const needsBaseSetup = !!variant && !baseMasterAsset;
  const baseHasNoGeometry = !m.stage && views.length === 0;

  useEffect(() => {
    if (views.length && !views.some((v) => v.id === selectedViewId)) {
      setSelectedViewId(views[0]!.id);
    }
  }, [views, selectedViewId]);

  const editLook = (fn: (l: CastMember | NonNullable<CastMember["variants"]>[number]) => void) =>
    edit((x) => {
      const target = variant ? x.variants?.find((v) => v.id === variant.id) : x;
      if (target) fn(target);
    });

  const editSpatial = (fn: (sp: SetSpatial) => void) =>
    edit((x) => {
      const sp = (x.spatial ??= {});
      fn(sp);
    });

  const upsertView = (viewId: string, fn: (v: SetView) => void) =>
    editLook((l) => {
      const list = (l.views ??= []);
      let vw = list.find((x) => x.id === viewId);
      if (!vw) {
        const base = variant ? m.views?.find((x) => x.id === viewId) : undefined;
        vw = {
          id: viewId,
          label: base?.label ?? (viewId === "master" ? "Master corner" : viewId),
          ...(base?.anchor || (viewId === "master" && !list.some((x) => x.anchor)) ? { anchor: true } : {}),
        };
        list.push(vw);
      }
      fn(vw);
    });

  const applyPreset = (presetId: string) => {
    const preset = createSetStagePreset(presetId);
    edit((x) => {
      x.stage = preset.stage;
      if (!x.about?.trim()) x.about = preset.about;
      if (!x.spatial?.surfaces && !x.spatial?.light && !x.spatial?.zones) {
        x.spatial = preset.spatial;
      }
      // Preserve any already-generated view assets while populating missing starter camera pins.
      const existing = x.views ?? [];
      if (!existing.length) {
        x.views = preset.views;
      } else {
        for (const pv of preset.views) {
          const hit = existing.find((ev) => ev.id === pv.id);
          if (hit) {
            if (!hit.camera && pv.camera) hit.camera = pv.camera;
            if (!hit.facing && pv.facing) hit.facing = pv.facing;
          } else {
            existing.push(pv);
          }
        }
      }
    });
    setBackboneTab("stage");
    setSelectedViewId(preset.views[0]?.id ?? "master");
  };

  const addAngle = (cam?: SetCamera) => {
    const rawLabel = newAngleLabel.trim() || (cam ? `Angle ${views.length + 1}` : "");
    if (!rawLabel) return;
    const baseSlug = slugify(rawLabel) || `angle-${views.length + 1}`;
    let id = baseSlug;
    for (let n = 2; views.some((v) => v.id === id); n++) id = `${baseSlug}-${n}`;
    const facing = cam ? facingFromCamera(cam) : newAngleFacing;
    edit((x) => {
      const list = (x.views ??= []);
      list.push({
        id,
        label: rawLabel,
        ...(list.length === 0 ? { anchor: true } : {}),
        facing,
        ...(cam ? { camera: cam } : {}),
      });
    });
    setSelectedViewId(id);
    setNewAngleLabel("");
    setAddingAngle(false);
  };

  /** Ensures any view with a 3D stage camera pin has a fresh clay guide snapped before generating (in 1 click). */
  const ensureGuideThenMake = async (kind: SheetKind, targetViewId?: string) => {
    const vw = targetViewId ? views.find((v) => v.id === targetViewId) : anchorView;
    if ((!variant || isRedress) && m.stage && vw?.camera && !vw.guide) {
      setAutoSnapBusy(vw.id);
      try {
        const data = await renderSetStageView(m.stage, vw.camera, { width: 1024, height: 576, look: "empty", format: "image/jpeg", quality: 0.92 });
        if (data) await uploadSetGuide(projectId, m.id, { data, view: vw.id, target: "view-guide" });
      } finally {
        setAutoSnapBusy("");
      }
    }
    await actions.flushSave();
    onMake(kind, targetViewId ? { view: targetViewId } : undefined);
  };

  const makeAllAngles = async () => {
    const targets = isRedress
      ? views.filter((v) => !v.anchor && (!v.asset || v.inherited))
      : variant
        ? views.filter((v) => !!v.baseAsset && (!v.asset || v.inherited))
        : views.filter((v) => !v.asset && !v.anchor);
    if (!targets.length) return;
    if ((!variant || isRedress) && m.stage) {
      for (const vw of targets) {
        if (vw.camera && !vw.guide) {
          setAutoSnapBusy(vw.id);
          try {
            const data = await renderSetStageView(m.stage, vw.camera, { width: 1024, height: 576, look: "empty", format: "image/jpeg", quality: 0.92 });
            if (data) await uploadSetGuide(projectId, m.id, { data, view: vw.id, target: "view-guide" });
          } finally {
            setAutoSnapBusy("");
          }
        }
      }
    }
    await actions.flushSave();
    onMakeMany(targets.map((v) => ({ kind: v.anchor ? "set-hero" : "set-view", view: v.id })));
  };

  const jobFor = (kind: SheetKind, viewId?: string) =>
    going.some((j) => j.sheetKind === kind && (!viewId || j.view === viewId));

  const pickViewTake = (viewId: string, chosenId: string) =>
    upsertView(viewId, (vw) => {
      const pool = [...new Set([...(vw.asset ? [vw.asset] : []), ...(vw.takes ?? [])])];
      vw.asset = chosenId;
      const rest = pool.filter((a) => a !== chosenId);
      if (rest.length) vw.takes = rest;
      else delete vw.takes;
    });

  const pickCutaway = (chosenId: string) =>
    editLook((l) => {
      const pool = [...new Set([...(l.cutaway ? [l.cutaway] : []), ...(l.cutaways ?? [])])];
      l.cutaway = chosenId;
      const rest = pool.filter((a) => a !== chosenId);
      if (rest.length) l.cutaways = rest;
      else delete l.cutaways;
    });

  const removeView = (viewId: string) => {
    editLook((l) => {
      if (!l.views) return;
      l.views = l.views.filter((v) => v.id !== viewId);
      if (!l.views.length) delete l.views;
    });
  };

  const setAnchor = (viewId: string) => {
    edit((x) => {
      for (const v of x.views ?? []) {
        if (v.id === viewId) v.anchor = true;
        else delete v.anchor;
      }
    });
  };

  const unmadeCount = isRedress
    ? views.filter((v) => !v.anchor && (!v.asset || v.inherited)).length
    : variant
      ? views.filter((v) => !!v.baseAsset && (!v.asset || v.inherited)).length
      : views.filter((v) => !v.asset && !v.anchor).length;

  return (
    <div className="cast-steps set-steps">
      {/* Top summary of what shots get */}
      <div className="cast-gets small">
        <span className="dim">
          {readyViews.length > 0 ? (
            <>
              <strong>{readyViews.length}</strong> angle{readyViews.length === 1 ? "" : "s"} ready · address one with{" "}
              <span className="mono">{lookName}:{readyViews[0]!.id}</span> (single locked wall), or{" "}
              <span className="mono">{lookName}</span> ({readyViews.length >= 2 ? "2×2 room sheet" : "master view"})
            </>
          ) : isRedress ? (
            <>Transform the Master View first so every secondary angle inherits the new furniture, finishes &amp; lighting.</>
          ) : variant ? (
            <>Relight the Master View (or any base angle) 1:1 without shifting walls or furniture.</>
          ) : (
            <>Lock the Master View first, then add a Cutaway or 3D Stage to generate consistent multi-angle coverage.</>
          )}
        </span>
      </div>

      {needsBaseSetup && (
        <div className="set-base-banner small">
          <span>
            {baseHasNoGeometry ? (
              <>
                Set up <strong>{plainLabel}</strong> first — pick a 3D Room template and lock its Master View so{" "}
                <span className="mono">{lookName}</span> has an exact room shell and camera angles to{" "}
                {isRedress ? "transform" : "relight"} from.
              </>
            ) : (
              <>
                Lock the Master View on <strong>{plainLabel}</strong> first so{" "}
                <span className="mono">{lookName}</span> can{" "}
                {isRedress ? "transform from its exact walls and camera framing" : "relight every base angle 1:1"}.
              </>
            )}
          </span>
          {onSwitchToPlain && (
            <button type="button" className="primary small" onClick={onSwitchToPlain}>
              Go to {plainLabel}
            </button>
          )}
        </div>
      )}

      {/* Step 1: Room Description, Spatial Invariants & Master Anchor */}
      <section className="cast-step wide">
        <div className="cast-step-head">
          <span className={`cast-step-n${ownMasterAsset ? " done" : ""}`}>{ownMasterAsset ? <Icon name="check" size={11} /> : "1"}</span>
          <span className="cast-step-title">
            {isRedress
              ? `Era / decor transformation (${variant.id})`
              : variant
                ? `Lighting & state (${variant.id})`
                : "Room & Master Establishing View"}
          </span>
          <span className="dim small">
            {isRedress
              ? "Keeps walls, openings & camera geometry while replacing furniture, decor & lighting"
              : variant
                ? "Relights every base angle 1:1 without shifting walls or furniture"
                : "Sets architecture, materials, color palette & light"}
          </span>
          {variant && (
            <>
              <span className="spacer" />
              <div className="segmented small" role="tablist" aria-label="Set look mode">
                <button
                  type="button"
                  role="tab"
                  aria-selected={!isRedress}
                  className={!isRedress ? "on" : ""}
                  title="Keep walls, furniture and objects pixel-locked; change only lighting, time of day, or weather"
                  onClick={() => edit((x) => void delete x.variants?.find((v) => v.id === variant.id)?.setMode)}
                >
                  Relight only
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={isRedress}
                  className={isRedress ? "on" : ""}
                  title="Keep only the room shell, openings and camera angles; replace furniture, era, decor and lighting"
                  onClick={() => edit((x) => void (x.variants!.find((v) => v.id === variant.id)!.setMode = "redress"))}
                >
                  Redress / Transform
                </button>
              </div>
            </>
          )}
        </div>

        <label>
          {isRedress
            ? "How this room transforms (new furniture, era, surfaces, decor & lighting)"
            : variant
              ? "What changes in this look (time of day, lighting, state)"
              : "What this set looks like"}
          {variant ? (
            <TextField
              multiline
              value={variant.about}
              placeholder={
                isRedress
                  ? "Bright modern home office: oak sit-stand desk, ultrawide flatscreen monitor, ergonomic mesh chair, minimalist shelves, warm natural daylight"
                  : "Late night: north window dark with moonlight outside, warm amber banker's lamp glowing on the desk, cozy low-key shadows"
              }
              onCommit={(t) => edit((x) => void (x.variants!.find((v) => v.id === variant.id)!.about = t))}
            />
          ) : (
            <TextField
              multiline
              value={m.about ?? ""}
              placeholder="Warm, lived-in home office with walnut desk near a tall north window, dark sage built-in bookshelves, leather reading chair, afternoon daylight"
              onCommit={(v) => edit((x) => void (v.trim() ? (x.about = v.trim()) : delete x.about))}
            />
          )}
        </label>
        {!variant && describe}

        {!variant && (
          <details className="set-spatial-fold" open={!!(m.spatial?.surfaces || m.spatial?.light || m.spatial?.zones)}>
            <summary className="small">
              Spatial continuity bible <span className="dim">(surfaces, per-wall landmarks &amp; primary light)</span>
            </summary>
            <div className="set-spatial-fields">
              <label className="small">
                Invariant surfaces &amp; palette (floor, walls, ceiling, trim)
                <TextField
                  value={m.spatial?.surfaces ?? ""}
                  placeholder="Warm matte oak planks, off-white plaster walls, painted timber baseboards, 2.8m flat ceiling"
                  onCommit={(v) => editSpatial((sp) => void (v.trim() ? (sp.surfaces = v.trim()) : delete sp.surfaces))}
                />
              </label>
              <label className="small">
                Primary light motivation
                <TextField
                  value={m.spatial?.light ?? ""}
                  placeholder="Warm afternoon daylight from north window; brass banker's lamp on east side of desk"
                  onCommit={(v) => editSpatial((sp) => void (v.trim() ? (sp.light = v.trim()) : delete sp.light))}
                />
              </label>
              <div className="set-zones-grid">
                {(["north", "east", "south", "west", "center"] as const).map((z) => (
                  <label key={z} className="small">
                    {z[0]!.toUpperCase() + z.slice(1)} {z === "center" ? "area" : "wall"}
                    <TextField
                      value={m.spatial?.zones?.[z] ?? ""}
                      placeholder={
                        z === "north"
                          ? "Tall window, walnut desk & monitor"
                          : z === "east"
                            ? "Built-in dark sage bookshelves"
                            : z === "south"
                              ? "Paneled doorway & framed prints"
                              : z === "west"
                                ? "Leather reading chair & floor lamp"
                                : "Woven wool area rug"
                      }
                      onCommit={(v) =>
                        editSpatial((sp) => {
                          const zones = (sp.zones ??= {});
                          if (v.trim()) zones[z] = v.trim();
                          else delete zones[z];
                        })
                      }
                    />
                  </label>
                ))}
              </div>
            </div>
          </details>
        )}

        <div className="set-master-row">
          <div className="set-master-preview">
            {masterAsset ? (
              <button type="button" className="set-thumb-btn" onClick={() => setViewerAsset(masterAsset)} title="Inspect master view">
                <img src={posterUrl(projectId, masterAsset)} alt="" onError={hideBroken} />
                <span className="set-thumb-tag mono">
                  {variant && !ownMasterAsset
                    ? isRedress
                      ? `${plainLabel} · base shell`
                      : `${plainLabel} · base plate`
                    : `${lookName}:${masterId}`}
                </span>
              </button>
            ) : anchorView?.guide ? (
              <button type="button" className="set-thumb-btn guide-only" onClick={() => setViewerAsset(anchorView.guide!)} title="3D clay guide for master view">
                <img src={posterUrl(projectId, anchorView.guide)} alt="" onError={hideBroken} />
                <span className="set-thumb-tag">3D clay guide ready</span>
              </button>
            ) : (
              <div className="set-thumb-empty dim small">No master view yet</div>
            )}
          </div>
          <div className="set-master-actions">
            <div className="make-row">
              <button
                type="button"
                className={!ownMasterAsset ? "primary" : ""}
                disabled={!canMake || jobFor("set-hero") || autoSnapBusy === masterId}
                onClick={() => void ensureGuideThenMake("set-hero", masterId)}
              >
                {jobFor("set-hero")
                  ? isRedress
                    ? "Transforming master…"
                    : variant
                      ? "Relighting master…"
                      : "Making master…"
                  : autoSnapBusy === masterId
                    ? "Snapping 3D guide…"
                    : isRedress
                      ? ownMasterAsset
                        ? "Transform master again"
                        : "Transform master view"
                      : variant
                        ? ownMasterAsset
                          ? "Relight master again"
                          : "Relight master view"
                        : ownMasterAsset
                          ? "Make another master"
                          : "Make master view"}
              </button>
              {makeSummary && <span className="dim small">{makeSummary}</span>}
            </div>
            <div className="set-takes-strip">
              {(anchorView?.takes ?? []).map((aid) => (
                <button
                  key={aid}
                  type="button"
                  className="set-mini-take"
                  onClick={() => pickViewTake(masterId, aid)}
                  title={`Use this take (${madeWith(p.assets.find((x) => x.id === aid)) ?? aid})`}
                >
                  <img src={posterUrl(projectId, aid)} alt="" onError={hideBroken} />
                </button>
              ))}
              <AddPhotoTile
                projectId={projectId}
                memberId={m.id}
                variantId={variant?.id}
                role="view"
                view={masterId}
                existing={[...(masterAsset ? [masterAsset] : []), ...(anchorView?.takes ?? [])]}
                onPickAsset={(aid) => pickViewTake(masterId, aid)}
                label="Upload master"
                compact
              />
            </div>
          </div>
        </div>
      </section>

      {/* Step 2: Spatial Backbone — 3D Room Stage (Phase 2) or Dollhouse Cutaway (Phase 1) */}
      {!variant && (
        <section className="cast-step wide">
          <div className="cast-step-head">
            <span className={`cast-step-n${m.stage || cutaway ? " done" : ""}`}>{m.stage || cutaway ? <Icon name="check" size={11} /> : "2"}</span>
            <span className="cast-step-title">Spatial Backbone</span>
            <div className="segmented small" role="tablist" aria-label="Spatial backbone mode">
              <button type="button" role="tab" aria-selected={backboneTab === "stage"} className={backboneTab === "stage" ? "on" : ""} onClick={() => setBackboneTab("stage")}>
                3D Room Stage {m.stage ? "· Active" : ""}
              </button>
              <button type="button" role="tab" aria-selected={backboneTab === "cutaway"} className={backboneTab === "cutaway" ? "on" : ""} onClick={() => setBackboneTab("cutaway")}>
                Dollhouse Cutaway {cutaway ? "· Ready" : ""}
              </button>
            </div>
          </div>

          {backboneTab === "stage" ? (
            <RoomStageEditor
              projectId={projectId}
              member={m}
              variant={variant}
              views={views}
              selectedViewId={selectedViewId}
              onSelectView={setSelectedViewId}
              onUpdateStage={(fn) =>
                edit((x) => {
                  if (x.stage) fn(x.stage);
                })
              }
              onUpdateCamera={(vid, cam) => {
                edit((x) => {
                  const list = (x.views ??= []);
                  let vw = list.find((v) => v.id === vid);
                  if (!vw) {
                    vw = { id: vid, label: vid === "master" ? "Master corner" : vid };
                    list.push(vw);
                  }
                  vw.camera = cam;
                  vw.facing = facingFromCamera(cam);
                });
              }}
              onAddAngle={(cam) => addAngle(cam)}
              onApplyPreset={applyPreset}
              onClearStage={() => edit((x) => void delete x.stage)}
            />
          ) : (
            <div className="set-cutaway-wrap">
              <p className="dim small">
                An open-top 3/4 isometric cutaway anchored on your Master View locks all four walls and furniture positions visually in one still — ideal for quick room setup without 3D blocking.
              </p>
              <div className="set-master-row">
                <div className="set-master-preview">
                  {cutaway ? (
                    <button type="button" className="set-thumb-btn" onClick={() => setViewerAsset(cutaway)} title="Inspect dollhouse cutaway">
                      <img src={posterUrl(projectId, cutaway)} alt="" onError={hideBroken} />
                      <span className="set-thumb-tag">Dollhouse cutaway</span>
                    </button>
                  ) : (
                    <div className="set-thumb-empty dim small">No cutaway yet</div>
                  )}
                </div>
                <div className="set-master-actions">
                  <div className="make-row">
                    <button
                      type="button"
                      className={!cutaway && masterAsset ? "primary" : ""}
                      disabled={!canMake || jobFor("set-cutaway")}
                      onClick={() => void actions.flushSave().then(() => onMake("set-cutaway"))}
                    >
                      {jobFor("set-cutaway") ? "Making cutaway…" : cutaway ? "Make another cutaway" : "Make dollhouse cutaway"}
                    </button>
                  </div>
                  <div className="set-takes-strip">
                    {cutawayTakes.map((aid) => (
                      <button key={aid} type="button" className="set-mini-take" onClick={() => pickCutaway(aid)} title="Use this cutaway">
                        <img src={posterUrl(projectId, aid)} alt="" onError={hideBroken} />
                      </button>
                    ))}
                    <AddPhotoTile
                      projectId={projectId}
                      memberId={m.id}
                      role="cutaway"
                      existing={[...(cutaway ? [cutaway] : []), ...cutawayTakes]}
                      onPickAsset={(aid) => pickCutaway(aid)}
                      label="Upload floorplan"
                      compact
                    />
                  </div>
                </div>
              </div>
            </div>
          )}
        </section>
      )}

      {/* Step 3: Multi-Angle Coverage */}
      <section className="cast-step wide">
        <div className="cast-step-head">
          <span className={`cast-step-n${readyViews.length >= 2 ? " done" : ""}`}>{readyViews.length >= 2 ? <Icon name="check" size={11} /> : variant ? "2" : "3"}</span>
          <span className="cast-step-title">Camera Angles ({views.length})</span>
          <span className="dim small">
            {isRedress
              ? "Generated from your transformed Master View + shared 3D clay guides (or base shell) so every angle shares the new decor"
              : variant
                ? "Relight each angle 1:1 from its base plate"
                : "Generated in star topology from Master + 3D Clay / Cutaway with automatic light-side flip"}
          </span>
          <span className="spacer" />
          {unmadeCount > 0 && (
            <button
              type="button"
              className="small primary"
              disabled={!canMake || !!autoSnapBusy || (isRedress ? !ownMasterAsset : variant ? !baseViewsWithAssets.length : !masterAsset)}
              title={isRedress && !ownMasterAsset ? "Transform the Master View in Step 1 first so secondary angles match it" : undefined}
              onClick={() => void makeAllAngles()}
            >
              {autoSnapBusy
                ? "Snapping clay…"
                : isRedress
                  ? `Transform remaining (${unmadeCount})`
                  : variant
                    ? `Relight all (${unmadeCount})`
                    : `Make remaining (${unmadeCount})`}
            </button>
          )}
          {!variant && (
            <button type="button" className="small" onClick={() => setAddingAngle((v) => !v)}>
              + Add angle
            </button>
          )}
        </div>

        {addingAngle && !variant && (
          <div className="set-add-angle">
            <input
              type="text"
              value={newAngleLabel}
              onChange={(e) => setNewAngleLabel(e.target.value)}
              placeholder="Angle name, e.g. Desk reverse toward door"
              autoFocus
              onKeyDown={(e) => {
                if (e.key === "Enter") addAngle();
                if (e.key === "Escape") setAddingAngle(false);
              }}
            />
            <select value={newAngleFacing} onChange={(e) => setNewAngleFacing(e.target.value as SetFacing)} aria-label="Camera facing">
              {SET_FACINGS.map((f) => (
                <option key={f} value={f}>Facing {FACING_LABELS[f]}</option>
              ))}
            </select>
            <button type="button" className="primary small" disabled={!newAngleLabel.trim()} onClick={() => addAngle()}>Add</button>
            <button type="button" className="small" onClick={() => setAddingAngle(false)}>Cancel</button>
          </div>
        )}

        {views.length === 0 ? (
          <p className="dim small">
            {variant ? (
              <>
                No camera angles defined yet. Switch to{" "}
                {onSwitchToPlain ? (
                  <button type="button" className="link small" onClick={onSwitchToPlain}>
                    {plainLabel}
                  </button>
                ) : (
                  <strong>{plainLabel}</strong>
                )}{" "}
                to pick a 3D Room template (like <strong>Home Office</strong>) or add camera angles — every angle automatically carries over to{" "}
                <span className="mono">{lookName}</span>.
              </>
            ) : (
              <>
                No named angles yet. Pick a 3D Room template above (like <strong>Home Office</strong>) or click <strong>+ Add angle</strong> to define reverse, over-the-shoulder, and side views.
              </>
            )}
          </p>
        ) : (
          <div className="set-views-grid">
            {views.map((vw, idx) => {
              const busy = jobFor(vw.anchor ? "set-hero" : "set-view", vw.id) || autoSnapBusy === vw.id;
              const isOwn = variant ? !vw.inherited && !!vw.asset : !!vw.asset;
              const shownImg = isOwn ? vw.asset : isRedress ? (vw.guide ?? vw.baseAsset) : variant ? vw.baseAsset : vw.guide;
              const needMasterFirst = isRedress && !vw.anchor && !ownMasterAsset;
              const cantMakeCard = isRedress ? needMasterFirst : !!variant && !vw.baseAsset;
              return (
                <div
                  key={vw.id}
                  className={`set-view-card${vw.id === selectedViewId ? " sel" : ""}${vw.anchor ? " anchor" : ""}`}
                  onClick={() => setSelectedViewId(vw.id)}
                >
                  <div className="set-view-head">
                    <span className="set-cam-dot" style={{ background: CAM_COLORS[idx % CAM_COLORS.length] }} />
                    <span className="mono small set-view-id" title={`Mention in shots as ${lookName}:${vw.id}`}>
                      :{vw.id}
                    </span>
                    <TextField
                      value={vw.label}
                      placeholder="Angle name"
                      onCommit={(val) => upsertView(vw.id, (x) => void (x.label = val.trim() || vw.id))}
                    />
                    {!variant && (
                      <button
                        type="button"
                        className={`link small${vw.anchor ? " good" : " dim"}`}
                        title={vw.anchor ? "Master establishing anchor" : "Make this the master establishing anchor"}
                        onClick={(e) => {
                          e.stopPropagation();
                          setAnchor(vw.id);
                        }}
                      >
                        {vw.anchor ? "Master" : "Set master"}
                      </button>
                    )}
                    {!variant && views.length > 1 && (
                      <button
                        type="button"
                        className="link danger small"
                        title="Remove angle"
                        onClick={(e) => {
                          e.stopPropagation();
                          removeView(vw.id);
                        }}
                      >
                        <Icon name="close" size={11} />
                      </button>
                    )}
                  </div>

                  <div className={`set-view-media${!isOwn ? " unmade" : ""}`}>
                    {shownImg ? (
                      <button
                        type="button"
                        className="set-thumb-btn"
                        onClick={(e) => {
                          e.stopPropagation();
                          setViewerAsset(shownImg);
                        }}
                      >
                        <img src={posterUrl(projectId, shownImg)} alt={vw.label} onError={hideBroken} />
                        {!isOwn && (
                          <span className="set-thumb-tag">
                            {isRedress
                              ? vw.guide
                                ? "3D clay guide · click Make angle"
                                : "Base shell · click Transform"
                              : variant
                                ? "Base plate · click Relight"
                                : "3D clay guide"}
                          </span>
                        )}
                      </button>
                    ) : (
                      <div className="set-thumb-empty dim small">Not generated yet</div>
                    )}
                    {isOwn && vw.guide && (!variant || isRedress) && (
                      <div className="set-view-guide-pip" title="3D clay guide attached">
                        <img
                          src={posterUrl(projectId, vw.guide)}
                          alt="Clay guide"
                          onClick={(e) => {
                            e.stopPropagation();
                            setViewerAsset(vw.guide!);
                          }}
                        />
                        {!variant && (
                          <button
                            type="button"
                            aria-label="Detach clay guide"
                            onClick={(e) => {
                              e.stopPropagation();
                              upsertView(vw.id, (x) => void delete x.guide);
                            }}
                          >
                            ×
                          </button>
                        )}
                      </div>
                    )}
                  </div>

                  <div className="set-view-meta small">
                    <select
                      value={vw.facing ?? "custom"}
                      aria-label="Angle facing"
                      disabled={!!variant}
                      onChange={(e) => upsertView(vw.id, (x) => void (x.facing = e.target.value as SetFacing))}
                    >
                      {SET_FACINGS.map((f) => (
                        <option key={f} value={f}>{FACING_LABELS[f]}</option>
                      ))}
                    </select>
                    <select
                      value={vw.lightSide ?? ""}
                      aria-label="Key light direction"
                      onChange={(e) =>
                        upsertView(vw.id, (x) => {
                          if (e.target.value) x.lightSide = e.target.value as SetLightSide;
                          else delete x.lightSide;
                        })
                      }
                    >
                      <option value="">Light: auto</option>
                      {SET_LIGHT_SIDES.map((ls) => (
                        <option key={ls} value={ls}>{LIGHT_LABELS[ls]}</option>
                      ))}
                    </select>
                  </div>

                  {(!variant || isRedress) && (
                    <TextField
                      value={vw.about ?? ""}
                      placeholder={isRedress ? "Optional notes for this angle in the new look…" : "Framing & landmarks for this angle…"}
                      onCommit={(val) => upsertView(vw.id, (x) => void (val.trim() ? (x.about = val.trim()) : delete x.about))}
                    />
                  )}

                  {(vw.takes?.length ?? 0) > 0 && (
                    <div className="set-takes-strip">
                      {vw.takes!.map((aid) => (
                        <button
                          key={aid}
                          type="button"
                          className="set-mini-take"
                          onClick={(e) => {
                            e.stopPropagation();
                            pickViewTake(vw.id, aid);
                          }}
                          title="Choose this take"
                        >
                          <img src={posterUrl(projectId, aid)} alt="" onError={hideBroken} />
                        </button>
                      ))}
                    </div>
                  )}

                  <div className="set-view-foot">
                    <button
                      type="button"
                      className={`small${!isOwn ? " primary" : ""}`}
                      disabled={!canMake || busy || cantMakeCard}
                      title={needMasterFirst ? "Transform the Master View in Step 1 first so secondary angles match it" : undefined}
                      onClick={(e) => {
                        e.stopPropagation();
                        void ensureGuideThenMake(vw.anchor ? "set-hero" : "set-view", vw.id);
                      }}
                    >
                      {busy
                        ? autoSnapBusy === vw.id
                          ? "Snapping clay…"
                          : "Making…"
                        : isRedress
                          ? isOwn
                            ? "Remake angle"
                            : vw.anchor
                              ? "Transform master"
                              : "Make angle"
                          : variant
                            ? isOwn
                              ? "Relight again"
                              : "Relight angle"
                            : isOwn
                              ? "Remake angle"
                              : "Make angle"}
                    </button>
                    <AddPhotoTile
                      projectId={projectId}
                      memberId={m.id}
                      variantId={variant?.id}
                      role="view"
                      view={vw.id}
                      existing={[...(vw.asset ? [vw.asset] : []), ...(vw.takes ?? [])]}
                      onPickAsset={(aid) => pickViewTake(vw.id, aid)}
                      label="Upload"
                      compact
                    />
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* Step 4 (Optional): Empty-set walkthrough video for organic sets or Seedance/MAGI-2 videoRefs */}
      <details className="cast-fold">
        <summary className="small">
          Walkthrough video reference {tour ? "· Ready" : "· Optional (for Seedance 2.5 / MAGI-2)"}
        </summary>
        <p className="dim small">
          Generate a smooth 8-second empty-room architectural pan from your Master View to pass as a continuous 3D <span className="mono">set-tour</span> video reference in video shots.
        </p>
        {tour && (
          <div style={{ margin: "6px 0" }}>
            <video controls src={proxyUrl(projectId, tour)} style={{ width: "100%", maxHeight: 180, borderRadius: 6, background: "#000" }} />
          </div>
        )}
        <div className="make-row small">
          <button
            type="button"
            disabled={!ownMasterAsset || jobFor("set-tour")}
            title={variant && !ownMasterAsset ? "Generate this look's Master View first" : undefined}
            onClick={() => void actions.flushSave().then(() => onMake("set-tour", { op: "video" }))}
          >
            {jobFor("set-tour") ? "Making walkthrough…" : tour ? "Make another walkthrough" : "Make 8s walkthrough video"}
          </button>
        </div>
      </details>

      {viewerAsset && (() => {
        const gallery: { id: string; caption?: string }[] = [];
        const addItem = (aid: string | undefined, caption: string) => {
          if (aid && !gallery.some((g) => g.id === aid)) gallery.push({ id: aid, caption });
        };
        addItem(masterAsset, `${lookName}:${masterId} · Master`);
        addItem(cutaway, `${lookName} · Dollhouse cutaway`);
        for (const vw of views) {
          addItem(vw.asset, `${lookName}:${vw.id} · ${vw.label}`);
          addItem(vw.baseAsset, `${m.id}:${vw.id} · ${vw.label} (base)`);
          addItem(vw.guide, `${lookName}:${vw.id} · 3D clay guide`);
          for (const tk of vw.takes ?? []) addItem(tk, `${lookName}:${vw.id} · take`);
        }
        addItem(viewerAsset, viewerAsset);
        const at = Math.max(0, gallery.findIndex((g) => g.id === viewerAsset));
        return <Viewer projectId={projectId} items={gallery} at={at} onClose={() => setViewerAsset(undefined)} />;
      })()}
    </div>
  );
}
