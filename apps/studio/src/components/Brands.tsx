import { Brand, brandAssetIds, brandFromLook, brandGraphics, graphicFields, type BrandGraphic, type Project } from "@beatsheet/schema";
import { BrandPreview } from "@beatsheet/video";
import { Player, type PlayerRef } from "@remotion/player";
import { useEffect, useMemo, useRef, useState } from "react";
import { brandAction, inspectBrandSite, loadBrands } from "../brands";
import { fillGraphic, siteDraft } from "../brandDraft";
import { actions, getState, useProject, useStore } from "../store";
import { BrandRequest, BrandSettings } from "./BrandSettings";
import { Icon } from "./Icon";
import { ModalBackdrop } from "./ModalBackdrop";
import "./brands.css";

type Library = Awaited<ReturnType<typeof loadBrands>>;
type Remote = { brand: Brand; source: string; mediaBase: string; id: string; version?: string; assets?: Project["assets"]; updatedAt?: string };
type Page = "project" | "shared" | "projects";
const pages = { project: "This project", shared: "Shared library", projects: "Other projects" };
const states = {
  synced: "Up to date", ahead: "Local changes", behind: "Update available",
  diverged: "Both copies changed", missing: "Missing from library",
};

// Custom code is only loaded from a project after import. Before then, preview saved
// kit scenes that don't need a source project's additional footage or props.
const portablePreview = (g: BrandGraphic) => g.component.startsWith("kit:") && !g.assets?.length;

function browse(library: Library, page: Page): Remote[] {
  if (page === "shared") return library.entries.map(({ id, version, brand, fromProject, assets, updatedAt }) => ({
    id, version, brand, assets, updatedAt, source: fromProject.title, mediaBase: "/media/_brands/" + encodeURIComponent(id),
  }));
  return library.projects.map(({ projectId, projectTitle, brand }) => ({
    id: projectId, brand, source: projectTitle, mediaBase: "/media/" + encodeURIComponent(projectId),
  }));
}

/** A library entry hasn't been imported yet. Only expose its assets to the preview, using their original ids. */
function previewProject(p: Project, brand?: Brand, remote?: Remote): Project {
  if (!remote || !brand) return { ...p, brand };
  return {
    ...p, brand, look: { ...p.look, fontFiles: undefined, logo: undefined },
    assets: remote.assets ?? brandAssetIds(brand).map((id) => ({ id, path: id, kind: id === brand.sound ? "audio" : "image" })),
  };
}

function Stage({ project, brand, remote, graphic }: { project: Project; brand: Brand; remote?: Remote; graphic: BrandGraphic }) {
  const [comparing, setComparing] = useState<Brand>();
  const current = comparing === brand;
  const codeVersion = useStore((s) => s.codeVersion);
  const wide = useRef<PlayerRef>(null);
  const tall = useRef<PlayerRef>(null);
  const compare = !!remote || brand !== project.brand;
  const displayed = current ? (compare ? project.brand : undefined) : brand;
  const source = current ? undefined : remote;
  const input = useMemo(() => ({
    project: previewProject(project, displayed, source),
    mediaBase: source?.mediaBase ?? "/media/" + project.id,
    component: graphic.component, props: graphic.props, knobs: graphic.knobs, codeVersion,
  }), [project, displayed, source, graphic, codeVersion]);
  const duration = Math.max(1, Math.round((graphic.duration || 3) * 30));
  const replay = () => {
    for (const ref of [wide, tall]) {
      ref.current?.seekTo(0);
      ref.current?.play();
    }
  };
  return <>
    <div className="bk-row bk-preview-bar">
      <div className="segmented small" role="group" aria-label="Compare brand graphics">
        <button className={current ? "on" : ""} aria-pressed={current} onClick={() => setComparing(brand)}>{compare ? "Current project" : "Without kit"}</button>
        <button className={!current ? "on" : ""} aria-pressed={!current} onClick={() => setComparing(undefined)}>{compare ? "Preview" : "With kit"}</button>
      </div>
      <span className="spacer" />
      <button className="small" onClick={replay}><Icon name="play" size={12} />Play motion</button>
    </div>
    <div className="bk-frames">
      {[wide, tall].map((ref, i) => <div key={i} className="bk-frame">
        <div className="bk-screen" style={{ aspectRatio: i ? "9/16" : "16/9" }}>
          <Player
            key={input.mediaBase + "/" + graphic.id + "/" + duration} ref={ref} component={BrandPreview} inputProps={input}
            compositionWidth={i ? 1080 : 1920} compositionHeight={i ? 1920 : 1080}
            durationInFrames={duration} fps={30} initialFrame={Math.min(36, Math.floor(duration / 2))}
            style={{ width: "100%", height: "100%" }} clickToPlay={false} spaceKeyToPlayOrPause={false}
            doubleClickToFullscreen={false} moveToBeginningWhenEnded={false} initiallyMuted acknowledgeRemotionLicense
            numberOfSharedAudioTags={0} errorFallback={({ error }) => <div className="warn small">{error.message}</div>}
          />
        </div>
        <span className="mono dim">{i ? "9:16" : "16:9"}</span>
      </div>)}
    </div>
  </>;
}

function SavedGraphic({ graphic, update, remove }: {
  graphic: BrandGraphic; update: (patch: Partial<BrandGraphic>) => void; remove: () => void;
}) {
  const fields = graphicFields(graphic);
  const checked = graphic.fields ?? fields;
  return <div className="bk-stack">
    <div className="bk-row">
      <label className="bk-grow">Graphic name
        <input value={graphic.name} onChange={(e) => update({ name: e.target.value })} />
      </label>
      <label>Default seconds
        <input type="number" min={0.1} step={0.1} value={graphic.duration ?? ""} placeholder="4"
          onChange={(e) => update({ duration: e.target.value ? Number(e.target.value) : undefined })} />
      </label>
    </div>
    {fields.length > 0 && <div>
      <h4>Editable on insertion</h4>
      <div className="bk-row bk-wrap">
        {fields.map((key) => <label key={key} className="bk-row">
          <input type="checkbox" checked={checked.includes(key)} onChange={(e) => update({ fields: e.target.checked ? [...checked, key] : checked.filter((k) => k !== key) })} />
          <span className="mono">{key}</span>
        </label>)}
      </div>
    </div>}
    <div className="bk-row">
      <span className="dim mono bk-clip" title={graphic.component}>{graphic.component}</span>
      <button className="danger link small" onClick={remove}>Remove from kit</button>
    </div>
  </div>;
}

function BrandBrowser({ shared, items, picked, select, loading }: {
  shared: boolean; items: Remote[]; picked?: Remote; select: (id: string) => void; loading: boolean;
}) {
  return <div className="bk-browse">
    {items.length === 0 && <div className="dim">
      {loading ? "Loading…" : shared ? "Save a kit from This project to use it across projects." : "No brand kits in other projects yet."}
    </div>}
    {items.map((item) => {
      const { logos, name, colors } = item.brand;
      const artwork = logos?.primary || logos?.mark || logos?.light || logos?.dark;
      return <button key={item.id} className={picked === item ? "on" : ""} aria-pressed={picked === item} onClick={() => select(item.id)}>
        <span className="bk-art" style={{ backgroundColor: colors?.paper, color: colors?.ink }}>
          {artwork ? <img src={item.mediaBase + "/asset/" + encodeURIComponent(artwork) + "/original"} alt="" /> : name.charAt(0)}
        </span>
        <span className="bk-clip"><strong>{name}</strong><span className="small dim">{item.source}</span>
          <span className="bk-chips">{Object.values(colors ?? {}).slice(0, 6).map((v,i) => <i key={i} style={{ backgroundColor: v }} />)}</span>
        </span>
      </button>;
    })}
  </div>;
}

function BrandSummary({ item }: { item: Remote }) {
  const { brand } = item;
  const media = (id: string) => item.mediaBase + "/asset/" + encodeURIComponent(id) + "/original";
  return <div className="bk-stack">
    <div className="bk-row bk-wrap">
      <strong className="bk-clip">{brand.name}</strong>
      <span className="mono dim">@{brand.id}</span>
      {item.updatedAt && <span className="dim small">Updated {new Date(item.updatedAt).toLocaleDateString()}</span>}
    </div>
    <div className="bk-row bk-wrap">
      {Object.entries(brand.colors ?? {}).map(([role, color]) => <span className="bk-chips" key={role}>
        <i style={{ backgroundColor: color }} /><span className="mono">{role} {color}</span>
      </span>)}
    </div>
    <div>{[brand.fonts?.display, brand.motion && "Motion · " + brand.motion, brand.motif && "Backdrop · " + brand.motif].filter(Boolean).join("   /   ")}</div>
    {!!brand.logos && <div className="bk-row bk-wrap">
      {Object.entries(brand.logos).map(([key, id]) => id && <div key={key} className="small dim">
        <span className={"bk-art " + key}><img src={media(id)} alt={key + " logo"} /></span>{key}
      </div>)}
    </div>}
    {brand.sound && <audio controls preload="none" aria-label="Signature sound" src={media(brand.sound)} />}
    {brand.direction && <p>{brand.direction}</p>}
    {brand.motionNote && <p>{brand.motionNote}</p>}
    {!!brand.refs?.length && <div className="bk-refs">
      {brand.refs.map((id) => <img key={id} loading="lazy" src={media(id)} alt={id} />)}
    </div>}
    {!!brand.graphics?.length && <p className="dim">
      Saved graphics · {brand.graphics.map((g) => g.name).join(", ")}
      {brand.graphics.some((g) => !portablePreview(g)) && " · Preview custom code and media after import."}
    </p>}
  </div>;
}

export function Brands({ onClose, onInsert, initialGraphicId }: {
  onClose: () => void;
  onInsert: (graphic: BrandGraphic) => void;
  initialGraphicId?: string;
}) {
  const project = useProject();
  const save = useStore((s) => s.save);
  const version = useStore((s) => s.version);
  const original = project.brand;
  const [draft, setDraft] = useState<{ base?: string; value: Brand }>();
  const [page, setPage] = useState<Page>("project");
  const [library, setLibrary] = useState<Library>({ entries: [], projects: [] });
  const [refresh, setRefresh] = useState(0);
  const [loading, setLoading] = useState(false);
  const [selection, setSelection] = useState<string>();
  const [graphicId, setGraphicId] = useState(initialGraphicId ?? "opener");
  const [copy, setCopy] = useState<Record<string, string | boolean>>({});
  const [seconds, setSeconds] = useState<string>();
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const local = page === "project";
  const shared = page === "shared";
  const items = useMemo(() => local ? [] : browse(library, page), [library, page, local]);
  const picked = items.find((e) => e.id === selection) ?? items[0];
  const initial = useMemo(() => original ?? brandFromLook(project), [original, project]);
  const brand = picked?.brand ?? draft?.value ?? initial;
  const custom = brand.graphics ?? [];
  const choices = useMemo(() => brandGraphics(), []);
  const saved = custom.find((g) => g.id === graphicId && (local || portablePreview(g)));
  const chosen = saved ?? choices.find((g) => g.id === graphicId) ?? choices[0]!;
  const length = seconds === undefined ? chosen.duration ?? 4 : Number(seconds);
  const validLength = length > 0 && Number.isFinite(length);
  const { fields, props, invalid } = useMemo(() => fillGraphic(chosen, copy), [chosen, copy]);
  const graphic = useMemo(() => ({
    ...chosen, duration: validLength ? length : 4, props,
  }), [chosen, props, length, validLength]);
  const stale = !!draft && draft.base !== JSON.stringify(original);
  const linked = library.entries.find((e) => e.id === original?.library?.id);
  const sync = library.sync?.state;
  const forcePush = sync === "diverged" || sync === "behind";
  const linkedSelection = shared && !!picked && picked.id === original?.library?.id;

  useEffect(() => {
    let live = true;
    setLoading(true);
    void loadBrands(project.id)
      .then((data) => { if (live) setLibrary(data); })
      .catch((e) => { if (live) setError(e.message); })
      .finally(() => { if (live) setLoading(false); });
    return () => { live = false; };
  }, [project.id, version, refresh]);

  function run(work: () => Promise<void>) {
    setBusy(true);
    setError("");
    setNotice("");
    void work().catch((e) => setError(e instanceof Error ? e.message : String(e))).finally(() => setBusy(false));
  }
  function change(patch: Partial<Brand>) {
    setError("");
    setNotice("");
    setDraft({ base: draft ? draft.base : JSON.stringify(original), value: { ...brand, ...patch } });
  }
  function open(next: Page, id?: string) {
    setPage(next);
    setSelection(id);
    setError("");
    setNotice("");
    setGraphicId("opener");
    setSeconds(undefined);
    setCopy({});
  }
  function apply() {
    if (stale) throw new Error("The project kit changed during editing. Discard this draft to see the latest kit.");
    if (!brand.name.trim()) throw new Error("Give this kit a name.");
    if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]*$/.test(brand.id)) throw new Error("Use letters, numbers, underscores and dashes for the brand ID. Start with a letter or number.");
    const invalid = Object.entries(brand.colors ?? {}).find(([, color]) => !CSS.supports("color", color));
    if (invalid) throw new Error("Check the color for “" + invalid[0] + "”.");
    if (brand.fontFiles?.some((f) => !f.family.trim())) throw new Error("Every font file needs a family name.");
    const result = Brand.safeParse(brand);
    if (!result.success) throw new Error("Check " + result.error.issues[0]?.path.join(" › ") + ". " + result.error.issues[0]?.message);
    actions.edit((p) => { p.brand = result.data; });
    setDraft(undefined);
    setNotice("Kit applied to this project.");
  }
  function close() {
    if (!busy && (!draft || window.confirm("Discard your unapplied brand changes?"))) onClose();
  }
  function ask(text: string) {
    const s = getState();
    if (draft && !window.confirm("Discard your unapplied changes and open an agent draft?")) return;
    const key = project.id + "/" + s.cutId;
    actions.setAgentDraft(key, [s.agentDrafts[key], text].filter(Boolean).join("\n\n"));
    actions.setSide("agent");
    actions.setMakeWide(false);
    onClose();
  }
  function inspect(url: string) {
    run(async () => {
      const result = await inspectBrandSite(url);
      change(siteDraft(brand, result.brand, !!original));
      setNotice(result.notes.join(" ") || "Previewing website colors and type. Add original logos and licensed font files separately.");
    });
  }
  function publish() {
    if (forcePush && !window.confirm("Replace the newer shared version of “" + linked?.name + "” with this project's kit? Other projects will keep their own copies.")) return;
    run(async () => {
      await brandAction("save", { libraryVersion: linked?.version, force: forcePush });
      setRefresh((n) => n + 1);
      setNotice("Saved to the shared library.");
    });
  }
  function useCopy(item: Remote) {
    if ((original || draft) && !window.confirm("Replace this project's kit and any local changes with “" + item.brand.name + "”? This affects the graphics across all cuts.")) return;
    run(async () => {
      await brandAction("import", { ...(shared ? { libraryId: item.id, libraryVersion: item.version } : { fromProject: item.id }), force: !!original });
      setDraft(undefined);
      open("project");
      setNotice(shared ? "Linked a local copy. Shared updates are optional." : "Copied this kit into your project.");
    });
  }

  return <ModalBackdrop title="Brand kits" onClose={close}>
    <div className="modal brand-editor">
      <div className="modal-head">
        <Icon name="look" /><h3>Brand kits</h3>
        <span className="spacer" />
        <div className="segmented" role="group" aria-label="Brand source">
          {(Object.keys(pages) as Page[]).map((k) => <button key={k} disabled={busy} className={page === k ? "on" : ""} aria-pressed={page === k}
            onClick={() => open(k)}>{pages[k]}{k === "project" && draft ? " •" : ""}</button>)}
        </div>
        <button className="icon" aria-label="Close brand kits" disabled={busy} onClick={close}><Icon name="close" /></button>
      </div>
      <fieldset className="bk-body" disabled={busy}>
        <div className="bk-side" key={page}>
          {local ? <>
            {!original && <p className="dim small">
              {project.look ? <>Start with the project’s Look or <button className="link small" onClick={() => {
                if (draft && !window.confirm("Replace this draft with a fresh kit?")) return;
                setDraft({ value: brandFromLook({ title: project.title }) });
              }}>start fresh</button>.</> : "Choose your colors, type and artwork or start with a shared kit."}
              {" "}Preview before applying.
            </p>}
            <BrandRequest run={run} onDraft={ask} inspect={inspect} />
            <BrandSettings brand={brand} change={change} project={project} run={run} />
          </> : <>
            <div className="bk-row">
              <h4>{pages[page]}</h4><span className="spacer" />
              <button className="small" disabled={loading} onClick={() => { setError(""); setRefresh((n) => n + 1); }}><Icon name="sync" size={12} />Refresh</button>
            </div>
            <BrandBrowser items={items} picked={picked} shared={shared} loading={loading} select={setSelection} />
          </>}
        </div>
        <div className="bk-stage">
          {local || picked ? <>
            <div className="bk-row bk-wrap">
              <h4>{local ? "Graphics" : "Preview"}</h4>
              <select aria-label="Graphic" className="bk-grow" value={chosen.id} onChange={(e) => { setGraphicId(e.target.value); setCopy({}); setSeconds(undefined); setError(""); }}>
                <optgroup label="Built in">{choices.map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}</optgroup>
                {!!custom.length && <optgroup label="Saved graphics">{custom.map((g) => <option key={g.id} value={g.id} disabled={!local && !portablePreview(g)}>{g.name || g.id}</option>)}</optgroup>}
              </select>
              {local && <label className="bk-row small" title="Duration for this insertion only">
                Seconds
                <input aria-label="Seconds" type="number" min={0.01} step="any" value={seconds ?? length} aria-invalid={!validLength}
                  onChange={(e) => { setSeconds(e.target.value); setError(""); }} />
              </label>}
              {local && <button disabled={!!draft || !original || save === "error"} title={draft || !original ? "Apply the kit first" : "Add this graphic to the current cut"}
                onClick={() => {
                  if (!validLength) return setError("Enter a duration greater than zero seconds.");
                  if (invalid.length) return setError("Enter a number for " + invalid.join(", ") + ".");
                  try { onInsert(graphic); } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
                }}>
                <Icon name="add" size={12} />Insert at playhead
              </button>}
            </div>
            <Stage key={page + "/" + (picked?.id ?? "")} project={project} brand={brand} graphic={graphic} remote={picked} />
            {local ? <>
              {!!fields.length && <div className="bk-copy">
                {fields.map((key) => {
                  const value = props[key];
                  const label = key.charAt(0).toUpperCase() + key.slice(1);
                  const update = (v: string | boolean) => { setCopy({ ...copy, [key]: v }); setError(""); };
                  return typeof value === "boolean" ? (
                    <label key={key} className="bk-row">
                      <input type="checkbox" checked={value} onChange={(e) => update(e.target.checked)} />{label}
                    </label>
                  ) : (
                    <label key={key}>{label}
                      <input type={typeof value === "number" ? "number" : "text"} step={typeof value === "number" ? "any" : undefined}
                        aria-invalid={invalid.includes(key)} value={String(Object.hasOwn(copy, key) ? copy[key] : value ?? "")}
                        onChange={(e) => update(e.target.value)} />
                    </label>
                  );
                })}
              </div>}
              <p className="small dim">These values and duration apply to this insertion.{!saved && " Save a designed shot as a brand graphic to reuse its layout and editable fields."}</p>
              {saved && <SavedGraphic graphic={saved} update={(patch) => change({ graphics: brand.graphics?.map((g) => g.id === saved.id ? { ...g, ...patch } : g) })}
              remove={() => {
                change({ graphics: brand.graphics?.filter((g) => g.id !== saved.id) });
                setGraphicId("opener");
                setSeconds(undefined);
                setCopy({});
              }} />}
            </> : picked && <BrandSummary item={picked} />}
          </> : <div className="bk-empty">
            <Icon name="library" size={24} />
            <p>{loading ? "Loading kits…" : shared ? "No shared kits yet." : "No other project kits yet."}</p>
            <button onClick={() => open("project")}>{original ? "Back to project kit" : "Create a kit"}</button>
          </div>}
        </div>
      </fieldset>
      {(error || notice || stale || busy) && <div className={error || stale ? "warn small" : "small"} role={error || stale ? "alert" : "status"}>
        {error || (stale ? "The project kit changed. Discard this draft to see the latest kit." : busy ? "Working…" : notice)}
      </div>}
      <fieldset className="bk-footer bk-row bk-wrap" disabled={busy}>
        {local ? <>
          {draft ? <button className="link" onClick={() => { setDraft(undefined); setError(""); }}>Discard changes</button>
          : original && <>
            {original.library && <span className="small dim">{save !== "saved" || loading ? "Checking changes…" : sync ? states[sync] : "Linked to library"}</span>}
            {linked && sync !== "synced" && <button className="small" onClick={() => open("shared", linked.id)}>Review shared kit</button>}
            {original.library && <button className="link small" title="Keep a local copy and stop tracking library updates" onClick={() => run(async () => {
              await brandAction("detach"); setNotice("Kept a local copy and unlinked the shared kit.");
            })}>Unlink</button>}
            <button className="link small danger" onClick={() => {
              if (!window.confirm("Remove this kit from every cut and restore the project's Look? Existing shots and shared kits will stay.")) return;
              actions.edit((p) => { delete p.brand; });
              open("project");
            }}>Remove kit</button>
          </>}
          <span className="spacer" />
          {!original || draft ? <>
            <span className="small dim">Applies to all cuts</span>
            <button className="primary" disabled={stale || save === "error"} onClick={() => run(async () => { apply(); })}>Apply to project</button>
          </> : <>
            {sync !== "synced" && <button disabled={loading || save === "error"} onClick={publish}>
              {linked ? "Update library" : "Save to library"}
            </button>}
            <button className="primary" onClick={close}>Done</button>
          </>}
        </> : picked && <>
          {shared && <button className="link danger small" onClick={() => {
            if (!window.confirm("Delete “" + picked.brand.name + "” from the shared library? All project copies stay intact.")) return;
            run(async () => {
              await brandAction("delete", { libraryId: picked.id, libraryVersion: picked.version });
              setRefresh((n) => n + 1);
              setNotice("Removed from the shared library.");
            });
          }}>Delete from library</button>}
          <span className="spacer" />
          <span className="dim small">{shared ? "Keeps a linked copy in this project" : "Copies files into this project"}</span>
          <button className="primary" disabled={loading || save === "error" || (linkedSelection && sync === "synced")} onClick={() => useCopy(picked)}>
            {linkedSelection ? sync === "synced" ? "Already applied" : "Pull shared version" : shared ? "Apply to project" : "Copy to project"}
          </button>
        </>}
      </fieldset>
    </div>
  </ModalBackdrop>;
}
