import {
  BlenderSceneProps, blenderSceneFromAssets, formatTime, frozen, selectBlenderPlate, swapBlenderScreen,
  type Asset, type Format, type Project, type Shot, type ShowKit, type ShowScene,
} from "@beatsheet/schema";
import { BrandPreview } from "@beatsheet/video";
import { Player } from "@remotion/player";
import { useEffect, useMemo, useState } from "react";
import { actions, getState, setState, useProject, useStore, useTimeline } from "../store";
import { draftBlenderScene, loadShowKits, placeShowScene, saveShowScene } from "../showKits";
import { Icon } from "./Icon";
import { ModalBackdrop } from "./ModalBackdrop";
import { NumberField } from "./ui";
import "./show-kits.css";

const message = (error: unknown) => error instanceof Error ? error.message : String(error);
const assetName = (asset: Asset) => asset.label?.trim() || asset.path.split(/[\\/]/).pop() || asset.id;

function useShowKits() {
  const [kits, setKits] = useState<ShowKit[]>();
  const [error, setError] = useState("");
  useEffect(() => {
    let live = true;
    void loadShowKits().then((data) => { if (live) setKits(data.kits); })
      .catch((e) => { if (live) setError(message(e)); });
    return () => { live = false; };
  }, []);
  return { kits, error };
}

/** Choosing a different movie starts it at zero. The trim belongs to this placement. */
function ScreenPicker({ assets, scene, duration, screen, from, onChange, disabled, sample }: {
  assets: Asset[]; scene: BlenderSceneProps; duration: number; screen?: string; from?: number;
  onChange: (id: string, from: number) => void; disabled: boolean; sample?: boolean;
}) {
  if (!scene.plates[0]?.trackCorners) return null;
  const options = assets.filter((a) => (a.kind === "image" || a.kind === "video")
    && !(a.blender && a.tags?.includes("show-kit") && a.id !== screen) && !scene.plates.some((p) => p.asset === a.id));
  const video = options.find((a) => a.id === screen && a.kind === "video");
  const max = Math.max(0, (video?.duration ?? 0) - duration);
  return <div className="sk-picker">
    <label>Screen
      <select value={screen ?? ""} disabled={disabled} onChange={(e) => onChange(e.target.value, 0)}>
        {(!screen || sample) && <option value="" disabled={!sample}>{sample ? "Sample screen" : "Choose an image or video…"}</option>}
        {options.map((a) => {
          const short = a.kind === "video" && (a.duration ?? 0) + 0.001 < duration;
          return <option key={a.id} value={a.id} disabled={short}>
            {assetName(a)}{a.kind === "video" ? " · " + formatTime(a.duration ?? 0) : ""}{short ? " (too short)" : ""}
          </option>;
        })}
      </select>
    </label>
    {video && max > 0 && <label>Start at
      <NumberField key={video.id} value={from ?? 0} disabled={disabled} min={0} max={max} step={0.1} suffix="s"
        onCommit={(v) => onChange(video.id, Math.min(max, Math.max(0, v)))} />
    </label>}
  </div>;
}

function Preview({ project, kit, scene, format, screen, from }: {
  project: Project; kit?: ShowKit; scene: ShowScene; format: Format; screen?: string; from?: number;
}) {
  const input = useMemo(() => ({
    project: kit ? { ...project, assets: [...project.assets, ...kit.assets] } : project,
    mediaBase: kit ? "/media/_shows/" + encodeURIComponent(kit.id) + "/project/" + encodeURIComponent(project.id) : "/media/" + project.id,
    component: "kit:BlenderScene",
    props: screen ? { ...scene.props, screen, from } : scene.props,
    duration: scene.duration,
  }), [project, kit, scene, screen, from]);
  const duration = Math.max(1, Math.round(scene.duration * format.fps));
  return <div className="sk-frame">
    <Player key={format.id + "/" + screen} component={BrandPreview} inputProps={input}
      compositionWidth={format.width} compositionHeight={format.height} durationInFrames={duration} fps={format.fps}
      initialFrame={Math.floor(duration / 2)} style={{ width: "100%", height: "100%" }}
      controls initiallyMuted acknowledgeRemotionLicense numberOfSharedAudioTags={0}
      errorFallback={({ error }) => <div className="small warn">{error.message}</div>} />
  </div>;
}

function SceneDetail({ kit, scene, format, setFormatId, busy, setBusy, onClose }: {
  format: Format; setFormatId: (id: string) => void;
  kit?: ShowKit; scene: ShowScene; busy: boolean; setBusy: (value: boolean) => void; onClose: () => void;
}) {
  const p = useProject();
  const playhead = useStore((s) => s.playhead);
  const [media, setMedia] = useState<{ screen?: string; from?: number }>({});
  const [error, setError] = useState("");
  const plate = selectBlenderPlate(scene.props.plates, format.width, format.height);
  const events = scene.props.events ?? [];
  const [align, setAlign] = useState(() => scene.role === "transition" && events.some((e) => e.name === "cover" && e.t <= playhead) ? "cover" : "");
  const beforeStart = (events.find((e) => e.name === align)?.t ?? 0) > playhead;
  const missing = plate.trackCorners && !scene.props.screen && !media.screen;
  const locked = p.stages.craft.locked || p.stages.assemble.locked;
  async function insert() {
    setBusy(true);
    setError("");
    try {
      await placeShowScene(kit, scene, media.screen, media.from, align || undefined);
      onClose();
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy(false);
    }
  }
  return <section className="sk-detail">
    <div className="row">
      <strong>{scene.name}</strong>
      <span className="spacer" />
      {p.formats.length > 1 && <select aria-label="Preview format" value={format.id} onChange={(e) => setFormatId(e.target.value)}>
        {p.formats.map((f) => <option key={f.id} value={f.id}>{f.label}</option>)}
      </select>}
    </div>
    <Preview project={p} kit={kit} scene={scene} format={format} {...media} />
    <div className="mono dim small">{plate.width} × {plate.height} · {plate.fps} fps{plate.transparent && " · Alpha"}{plate.trackCorners && " · Tracked screen"}</div>
    <ScreenPicker assets={p.assets} scene={scene.props} duration={scene.duration} {...media} disabled={busy} sample={!!scene.props.screen}
      onChange={(screen, from) => { setMedia(screen ? { screen, from } : {}); setError(""); }} />
    {missing && <p className="dim small">Choose a project image or a video at least {scene.duration.toFixed(2)} seconds long.</p>}
    {beforeStart && <p className="warn small">Choose a later playhead position or align the scene start.</p>}
    {locked && <p className="warn small">Unlock assembly and craft to add a scene.</p>}
    {error && <p className="warn small" role="alert">{error}</p>}
    <div className="row sk-insert">
      <span className="dim">Playhead <span className="mono">{formatTime(playhead)}</span></span>
      <span className="spacer" />
      {events.length > 0 && <select aria-label="Align to playhead" title="Align to playhead" value={align} disabled={busy} onChange={(e) => setAlign(e.target.value)}>
        <option value="">Scene start</option>
        {events.map((e) => <option key={e.name} value={e.name}>{e.name} · {formatTime(e.t)}</option>)}
      </select>}
      <button className="primary" disabled={busy || !!missing || locked || beforeStart} onClick={() => void insert()}>
        {busy ? "Inserting…" : "Insert at playhead"}
      </button>
    </div>
  </section>;
}

export function ShowKits({ onClose }: { onClose: () => void }) {
  const project = useProject();
  const { kits, error } = useShowKits();
  const [busy, setBusy] = useState(false);
  const [kitId, setKitId] = useState<string>();
  const [sceneId, setSceneId] = useState<string>();
  const [formatId, setFormatId] = useState(getState().format);
  const format = project.formats.find((f) => f.id === formatId) ?? project.formats[0]!;
  const local = useMemo(() => project.assets
    .filter((a) => a.blender && a.width && a.height && (a.kind === "video" || a.kind === "image") && !a.tags?.includes("show-kit"))
    .map((a) => ({ ...blenderSceneFromAssets([a], assetName(a)), id: a.id })), [project.assets]);
  const kit = kitId === "" ? undefined : kits?.find((k) => k.id === kitId) ?? kits?.[0];
  const scenes = kit?.scenes ?? local;
  const scene = scenes.find((s) => s.id === sceneId) ?? scenes[0];
  const close = () => { if (!busy) onClose(); };
  return <ModalBackdrop title="Show kits" onClose={close}>
    <div className="modal show-kits">
      <div className="modal-head">
        <Icon name="object" /><h3>Show kits</h3>
        <span className="spacer" />
        <button disabled={busy} onClick={() => { draftBlenderScene(kit); close(); }} title="Open an editable request in the Agent tab">
          <Icon name="talk" size={14} /> Draft a Blender scene
        </button>
        <button className="icon" aria-label="Close show kits" disabled={busy} onClick={close}><Icon name="close" /></button>
      </div>
      {error && <p className="warn" role="alert">{error}</p>}
      {!kits && !error ? <p className="dim">Loading show kits…</p> : <div className="dialog-body sk-library">
        <section className="sk-list">
          <label>Show kit
            <select data-initial-focus="true" disabled={busy} value={kit?.id ?? ""} onChange={(e) => { setKitId(e.target.value); setSceneId(undefined); }}>
              {kits?.map((k) => <option key={k.id} value={k.id}>{k.name}{k.builtin ? " · Built-in" : ""}</option>)}
              <option value="">Project renders</option>
            </select>
          </label>
          {kit?.direction && <p className="small dim">{kit.direction}</p>}
          {!kit && <p className="small dim">Insert a local Blender render, then save the scene to a show kit in Inspect.</p>}
          <h4>Scenes</h4>
          {scenes.map((s) => <button key={s.id} className={s === scene ? "on" : ""} aria-pressed={s === scene} disabled={busy} onClick={() => setSceneId(s.id)}>
            <strong>{s.name}</strong>
            <span className="small">{s.role} <span className="mono">{formatTime(s.duration)}</span></span>
          </button>)}
        </section>
        {scene ? <SceneDetail key={(kit?.id ?? "") + "/" + scene.id} {...{ kit, scene, format, setFormatId, busy, setBusy, onClose }} />
          : <p className="dim">No Blender renders in this project yet. Draft a scene to get started.</p>}
      </div>}
    </div>
  </ModalBackdrop>;
}

function SaveScene({ shot, scene, onClose }: { shot: Shot; scene: BlenderSceneProps; onClose: () => void }) {
  const { kits, error } = useShowKits();
  const [kitId, setKitId] = useState("");
  const [kitName, setKitName] = useState("");
  const [direction, setDirection] = useState("");
  const [sceneName, setSceneName] = useState(shot.label || shot.id);
  const [role, setRole] = useState(scene.plates[0]?.trackCorners ? "demo" : "background");
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState("");
  const kit = kits?.find((k) => k.id === kitId);
  const close = () => { if (!busy) onClose(); };
  async function save() {
    setBusy(true);
    setFailure("");
    try {
      const result = await saveShowScene(shot.id, sceneName.trim(), role.trim(), kit, kitName.trim(), direction.trim());
      setState({ notice: "Saved “" + sceneName.trim() + "” to " + result.kit.name + ". Open Show kits to use it in any project." });
      onClose();
    } catch (e) {
      setFailure(message(e));
    } finally {
      setBusy(false);
    }
  }
  return <ModalBackdrop title="Save to show kit" onClose={close}>
    <form className="modal form new-cut sk-save" onSubmit={(e) => { e.preventDefault(); void save(); }}>
      <div className="modal-head">
        <Icon name="object" /><h3>Save to show kit</h3>
        <span className="spacer" />
        <button type="button" className="icon" aria-label="Cancel" disabled={busy} onClick={close}><Icon name="close" /></button>
      </div>
      <label>Show kit
        <select value={kitId} disabled={busy || !kits} onChange={(e) => setKitId(e.target.value)}>
          <option value="">New show kit…</option>
          {kits?.filter((k) => !k.builtin).map((k) => <option key={k.id} value={k.id}>{k.name}</option>)}
        </select>
      </label>
      {!kit && <>
        <label>Kit name
          <input data-initial-focus="true" required disabled={busy} value={kitName} onChange={(e) => setKitName(e.target.value)} />
        </label>
        <label>Art direction (optional)
          <textarea rows={2} disabled={busy} placeholder="Materials, lighting, camera movement…" value={direction} onChange={(e) => setDirection(e.target.value)} />
        </label>
      </>}
      <div className="row">
        <label className="grow">Scene name
          <input required disabled={busy} value={sceneName} onChange={(e) => setSceneName(e.target.value)} />
        </label>
        <label>Role
          <input required list="sk-roles" disabled={busy} value={role} onChange={(e) => setRole(e.target.value)} />
          <datalist id="sk-roles">
            {["demo", "opener", "transition", "lower-third", "closer", "background"].map((r) => <option key={r} value={r} />)}
          </datalist>
        </label>
      </div>
      <p className="dim">Shares the render{scene.plates.some((p) => p.blend) && " and packed .blend file"} across projects.
        {scene.screen && " Screen media stays in this project. Choose a new image or recording each time."}
      </p>
      {(failure || error) && <p role="alert" className="warn">{failure || error}</p>}
      <div className="modal-actions">
        <span className="spacer" />
        <button className="primary" disabled={busy || !kits || (!kit && !kitName.trim()) || !sceneName.trim() || !role.trim()}>
          {busy ? "Saving…" : "Save scene"}
        </button>
      </div>
    </form>
  </ModalBackdrop>;
}

export function BlenderControls({ shot }: { shot: Shot }) {
  const p = useProject();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const resolved = useTimeline().shots.find((s) => s.id === shot.id);
  const parsed = useMemo(() => BlenderSceneProps.safeParse(shot.content.kind === "coded" ? shot.content.props : undefined), [shot.content]);
  if (!parsed.success) return <p className="small warn">Check the Blender scene. {parsed.error.issues[0]?.message}</p>;
  const scene = parsed.data;
  const locked = frozen(p, shot) || !!p.stages.craft.locked || !!p.stages.assemble.locked;
  function swap(screen: string, from: number) {
    setError("");
    try {
      actions.edit((draft) => swapBlenderScreen(draft, shot.id, screen, from));
    } catch (e) {
      setError(message(e));
    }
  }
  return <>
    <ScreenPicker assets={p.assets} scene={scene} duration={resolved ? resolved.end - resolved.start : shot.duration ?? 0}
      screen={scene.screen} from={scene.from} disabled={locked} onChange={swap} />
    {error && <p className="warn small" role="alert">{error}</p>}
    <button onClick={() => { if (getState().playing) actions.togglePlay(); setSaving(true); }}>Save to show kit</button>
    {saving && <SaveScene shot={shot} scene={scene} onClose={() => setSaving(false)} />}
  </>;
}
