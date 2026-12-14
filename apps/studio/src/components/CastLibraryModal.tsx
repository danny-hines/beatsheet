/**
 * Workspace Shared Library & cross-project cast importer.
 *
 * Works both from Home (browse & manage reusable characters, wardrobes, sets, props and styles across all projects)
 * and from inside any project (add from the shared library, pull updates, or import directly from another project).
 */
import type { CastLibrarySyncStatus, ImportCastResult, LibrarySummary, ProjectCastSummary, SaveToLibraryResult } from "@beatsheet/engine";
import type { CastMember } from "@beatsheet/schema";
import { useCallback, useEffect, useMemo, useState } from "react";
import { hideBroken, libraryPosterUrl, posterUrl } from "../lib";
import { actions, useStore } from "../store";
import { brandMediaUrl, loadBrands, openBrandEditor, type BrandList } from "../brands";
import { Icon } from "./Icon";

type Kind = CastMember["kind"];

const KIND_FILTERS: { id: "all" | Kind; label: string }[] = [
  { id: "all", label: "All" },
  { id: "character", label: "Characters" },
  { id: "wardrobe", label: "Wardrobes" },
  { id: "place", label: "Sets" },
  { id: "prop", label: "Props" },
  { id: "style", label: "Styles" },
];

const KIND_WORD: Record<Kind, string> = { character: "character", wardrobe: "wardrobe", place: "set", prop: "prop", style: "style" };

function kindBadge(m: { kind: Kind; masked?: boolean; nonHuman?: boolean }): string {
  if (m.kind === "character" && m.masked) return "masked";
  if (m.kind === "character" && m.nonHuman) return "creature";
  return KIND_WORD[m.kind];
}

function sheetBadges(m: {
  hasPortrait: boolean;
  hasFaceSheet: boolean;
  hasOutfitSheet: boolean;
  hasVoiceSheet: boolean;
  hasScaleVideo: boolean;
  hasSheet: boolean;
  outfit?: string;
}): string[] {
  const out: string[] = [];
  if (m.hasFaceSheet) out.push("360° face");
  else if (m.hasPortrait) out.push("Portrait");
  if (m.hasOutfitSheet) out.push("Outfit");
  else if (m.outfit) out.push(`@${m.outfit}`);
  if (m.hasVoiceSheet) out.push("Voice");
  if (m.hasScaleVideo) out.push("Scale");
  if (!out.length && m.hasSheet) out.push("Sheet");
  return out;
}

/** Saves (or pushes updates for) a project's cast member into the workspace shared library. */
export async function saveCastToLibrary(
  projectId: string,
  castId: string,
  opts?: { libraryId?: string; tags?: string[]; includeDeps?: boolean },
): Promise<SaveToLibraryResult> {
  await actions.flushSave();
  return actions.quietly(async () => {
    const res = await fetch(`/api/projects/${projectId}/cast/${encodeURIComponent(castId)}/library`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(opts ?? {}),
    });
    const body = (await res.json()) as SaveToLibraryResult & { error?: string };
    if (!res.ok) throw new Error(body.error ?? "Couldn't save to shared library");
    await actions.reload();
    actions.setLibraryVersion(body.version);
    return body;
  });
}

/** Pulls the latest version of a linked cast member from the workspace shared library into the project in place. */
export async function pullCastFromLibrary(projectId: string, castId: string, libraryId?: string): Promise<ImportCastResult> {
  await actions.flushSave();
  return actions.quietly(async () => {
    const res = await fetch(`/api/projects/${projectId}/cast/${encodeURIComponent(castId)}/pull`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(libraryId ? { libraryId } : {}),
    });
    const body = (await res.json()) as ImportCastResult & { error?: string };
    if (!res.ok) throw new Error(body.error ?? "Couldn't pull update from shared library");
    await actions.reload();
    return body;
  });
}

/** Imports an entry from the workspace shared library into the open project (copy-on-add). */
export async function importLibraryEntry(
  projectId: string,
  libraryId: string,
  opts?: { asId?: string; mode?: "add" | "update"; targetId?: string },
): Promise<ImportCastResult> {
  await actions.flushSave();
  return actions.quietly(async () => {
    const res = await fetch(`/api/projects/${projectId}/cast/import`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ libraryId, ...opts }),
    });
    const body = (await res.json()) as ImportCastResult & { error?: string };
    if (!res.ok) throw new Error(body.error ?? "Couldn't import from shared library");
    await actions.reload();
    return body;
  });
}

/** Imports a cast member directly from another project (optionally saving it to the shared library too). */
export async function importProjectCast(
  projectId: string,
  fromProject: string,
  castId: string,
  opts?: { asId?: string; saveToLibrary?: boolean; tags?: string[] },
): Promise<ImportCastResult & { libraryId?: string }> {
  await actions.flushSave();
  return actions.quietly(async () => {
    const res = await fetch(`/api/projects/${projectId}/cast/import`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ fromProject, castId, ...opts }),
    });
    const body = (await res.json()) as ImportCastResult & { libraryId?: string; error?: string };
    if (!res.ok) throw new Error(body.error ?? "Couldn't import from that project");
    await actions.reload();
    if (opts?.saveToLibrary) void actions.loadLibraryCount();
    return body;
  });
}

/** Live sync status for every cast member in the open project that is linked to the shared library. */
export function useProjectLibraryStatus(projectId: string | undefined) {
  const version = useStore((s) => s.version);
  const save = useStore((s) => s.save);
  const libraryVersion = useStore((s) => s.libraryVersion);
  const hasLinked = useStore((s) => !!s.project?.cast?.some((m) => !!m.library));
  const [status, setStatus] = useState<Record<string, CastLibrarySyncStatus>>({});

  const refresh = useCallback(async () => {
    if (!projectId || !hasLinked) {
      setStatus({});
      return;
    }
    const res = await fetch(`/api/projects/${projectId}/cast/library-status`).catch(() => undefined);
    if (!res?.ok) return;
    const j = (await res.json()) as { status?: Record<string, CastLibrarySyncStatus> };
    setStatus(j.status ?? {});
  }, [projectId, hasLinked]);

  useEffect(() => {
    // Re-check after local edits finish saving or whenever library.json updates.
    if (save === "saved") void refresh();
  }, [refresh, version, libraryVersion, save]);

  return { status, refresh };
}

export function CastLibraryModal() {
  const projectId = useStore((s) => s.projectId);
  const project = useStore((s) => s.project);
  const initialTab = useStore((s) => s.libraryTab);
  const libraryVersion = useStore((s) => s.libraryVersion);

  const [tab, setTab] = useState<"shared" | "projects">(projectId ? (initialTab ?? "shared") : "shared");
  const [kind, setKind] = useState<"all" | Kind>("all");
  const [query, setQuery] = useState("");
  const [entries, setEntries] = useState<LibrarySummary[]>([]);
  const [brands, setBrands] = useState<BrandList["entries"]>([]);
  const [showBrands, setShowBrands] = useState(false);
  const [otherCast, setOtherCast] = useState<ProjectCastSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [alsoSave, setAlsoSave] = useState(true);
  const [busyKey, setBusyKey] = useState<string>();
  const [addedIds, setAddedIds] = useState<Record<string, string>>({});
  const [error, setError] = useState("");
  const [confirmForce, setConfirmForce] = useState<{ id: string; message: string }>();
  const { status: syncStatus, refresh: refreshSync } = useProjectLibraryStatus(projectId);

  const close = () => actions.setLibraryOpen(false);

  useEffect(() => {
    if (!projectId) void loadBrands().then(b => setBrands(b.entries)).catch(e => setError(e.message));
  }, [projectId]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && close();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const [libRes, projRes] = await Promise.all([
        fetch("/api/library"),
        fetch(`/api/library/projects${projectId ? `?exclude=${encodeURIComponent(projectId)}` : ""}`),
      ]);
      if (libRes.ok) {
        const j = (await libRes.json()) as { entries?: LibrarySummary[] };
        setEntries(j.entries ?? []);
      }
      if (projRes.ok) {
        const j = (await projRes.json()) as { items?: ProjectCastSummary[] };
        setOtherCast(j.items ?? []);
      }
    } catch {
      setError("Couldn't reach the engine");
    } finally {
      setLoading(false);
    }
  }, [projectId]);

  useEffect(() => {
    void load();
  }, [load, libraryVersion]);

  const tokens = useMemo(() => query.trim().toLowerCase().split(/\s+/).filter(Boolean), [query]);

  const shownShared = useMemo(
    () =>
      entries.filter((e) => {
        if (kind !== "all" && e.kind !== kind) return false;
        if (!tokens.length) return true;
        const hay = [e.id, e.name, e.kind, e.about, e.wears, ...(e.tags ?? []), e.fromProject?.title].filter(Boolean).join(" ").toLowerCase();
        return tokens.every((t) => hay.includes(t));
      }),
    [entries, kind, tokens],
  );

  const shownOther = useMemo(
    () =>
      otherCast.filter((m) => {
        if (kind !== "all" && m.kind !== kind) return false;
        if (!tokens.length) return true;
        const hay = [m.id, m.name, m.kind, m.about, m.wears, m.projectTitle, m.projectId].filter(Boolean).join(" ").toLowerCase();
        return tokens.every((t) => hay.includes(t));
      }),
    [otherCast, kind, tokens],
  );

  // Map libraryId -> local cast member in the open project (when already linked).
  const linkedByLibId = useMemo(() => {
    const map = new Map<string, CastMember>();
    for (const m of project?.cast ?? []) {
      if (m.library?.id) map.set(m.library.id, m);
    }
    return map;
  }, [project?.cast]);

  const handleImportShared = async (entry: LibrarySummary, mode: "add" | "update" = "add", targetId?: string) => {
    if (!projectId) return;
    const key = `lib:${entry.id}:${mode}`;
    setBusyKey(key);
    setError("");
    try {
      const r = await importLibraryEntry(projectId, entry.id, { mode, targetId });
      setAddedIds((prev) => ({ ...prev, [`lib:${entry.id}`]: r.member.id }));
      void refreshSync();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyKey(undefined);
    }
  };

  const handleImportOther = async (item: ProjectCastSummary) => {
    if (!projectId) return;
    const key = `proj:${item.projectId}:${item.id}`;
    setBusyKey(key);
    setError("");
    try {
      const r = await importProjectCast(projectId, item.projectId, item.id, { saveToLibrary: alsoSave });
      setAddedIds((prev) => ({ ...prev, [key]: r.member.id }));
      if (alsoSave) void load();
      void refreshSync();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyKey(undefined);
    }
  };

  const handleSaveOtherToLibrary = async (item: ProjectCastSummary) => {
    const key = `save:${item.projectId}:${item.id}`;
    setBusyKey(key);
    setError("");
    try {
      const res = await fetch(`/api/projects/${item.projectId}/cast/${encodeURIComponent(item.id)}/library`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{}",
      });
      const body = (await res.json()) as SaveToLibraryResult & { error?: string };
      if (!res.ok) throw new Error(body.error ?? "Couldn't save to shared library");
      actions.setLibraryVersion(body.version);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyKey(undefined);
    }
  };

  const handleDelete = async (id: string, force = false) => {
    setBusyKey(`del:${id}`);
    setError("");
    setConfirmForce(undefined);
    try {
      const res = await fetch(`/api/library/${encodeURIComponent(id)}${force ? "?force=1" : ""}`, { method: "DELETE" });
      const body = (await res.json()) as { error?: string };
      if (!res.ok) {
        if (!force && body.error?.includes("Still used in the shared library")) {
          setConfirmForce({ id, message: body.error });
          return;
        }
        throw new Error(body.error ?? "Couldn't remove from library");
      }
      await load();
      void actions.loadLibraryCount();
      void refreshSync();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyKey(undefined);
    }
  };

  const openMember = (localId: string) => {
    close();
    actions.openCast(localId);
  };

  return (
    <div className="modal-back" onClick={(e) => e.target === e.currentTarget && close()}>
      <div className="modal wide cast-lib-modal" role="dialog" aria-label="Shared cast and sets library">
        <div className="modal-head">
          <Icon name="library" size={16} />
          <h3>{projectId ? "Shared library & other projects" : "Shared library"}</h3>
          <span className="spacer" />
          {projectId ? <button onClick={() => openBrandEditor()} disabled={!!busyKey}>Brand kits</button> :
            <button aria-pressed={showBrands} onClick={() => setShowBrands(!showBrands)}>
              {showBrands ? "Cast & sets" : "Brand kits" + (brands.length ? " ("+brands.length+")" : "")}
            </button>}
          {!showBrands &&
          <div className="segmented small" role="tablist" aria-label="Library source">
            <button role="tab" aria-selected={tab === "shared"} className={tab === "shared" ? "on" : ""} onClick={() => setTab("shared")}>
              Shared library {entries.length > 0 && <span className="dim">({entries.length})</span>}
            </button>
            <button role="tab" aria-selected={tab === "projects"} className={tab === "projects" ? "on" : ""} onClick={() => setTab("projects")}>
              {projectId ? "Other projects" : "Across projects"} {otherCast.length > 0 && <span className="dim">({otherCast.length})</span>}
            </button>
          </div>}
          <button className="icon" onClick={close} aria-label="Close">
            <Icon name="close" size={14} />
          </button>
        </div>

        {showBrands ? <div className="cast-lib-scroll">
          {error && <p role="alert" className="warn">{error}</p>}
          {!brands.length && !error && <p className="dim">Open a project and choose Brand to create a kit. Choose Save to library to use it in future projects.</p>}
          <div className="cast-grid cast-lib-grid" style={{gridAutoRows:"auto"}}>
            {brands.map(({ id, name, brand, fromProject }) => {
              const art = brand.logos?.primary ?? brand.logos?.dark ?? brand.logos?.mark ?? brand.logos?.light;
              return <div key={id} className="cast-card cast-lib-card">
                <div className="cast-card-pic" style={{background:brand.colors?.paper,color:brand.colors?.ink}}>
                  {art ? <img alt="" src={brandMediaUrl(id,art)} style={{objectFit:"contain",padding:20,objectPosition:"center"}} /> : <strong>{name}</strong>}
                </div>
                <div className="cast-card-body">
                  <span className="cast-card-name">{name}</span>
                  <span className="dim small cast-lib-origin">@{id} · {fromProject.title}</span>
                  <button className="small" onClick={() => { close(); actions.setNewProjectOpen(true, {brandId:id}); }}>New project with kit</button>
                </div>
              </div>;
            })}
          </div>
        </div> : <>
        <p className="dim small cast-lib-sub">
          {tab === "shared"
            ? projectId
              ? "Adding copies media into this project so it stays self-contained, and links it so you can push or pull updates later."
              : "Characters, wardrobes, sets, props and styles saved for reuse across projects. Removing one here never affects existing project copies."
            : projectId
              ? "Pull any character, wardrobe, set, prop or style straight from another project (linked wardrobes and styles come along automatically)."
              : "Save any existing character, wardrobe, set, prop or style from your projects into the shared library."}
        </p>

        <div className="cast-lib-controls">
          <div className="cast-lib-kinds" role="group" aria-label="Filter by kind">
            {KIND_FILTERS.map((f) => (
              <button key={f.id} className={`chip ${kind === f.id ? "on" : ""}`} onClick={() => setKind(f.id)}>
                {f.label}
              </button>
            ))}
          </div>
          <input
            className="cast-lib-search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search by name, @id, description…"
            aria-label="Search shared library"
          />
        </div>

        {tab === "projects" && projectId && (
          <label className="cast-lib-toggle small">
            <input type="checkbox" checked={alsoSave} onChange={(e) => setAlsoSave(e.target.checked)} />
            <span>Also save to shared library so both projects stay linked for push/pull updates</span>
          </label>
        )}

        {error && <p className="warn small cast-lib-err">{error}</p>}
        {confirmForce && (
          <div className="cast-lib-warn small">
            <span>{confirmForce.message}</span>
            <span className="spacer" />
            <button className="small danger" onClick={() => void handleDelete(confirmForce.id, true)}>
              Remove anyway
            </button>
            <button className="small" onClick={() => setConfirmForce(undefined)}>
              Cancel
            </button>
          </div>
        )}

        <div className="cast-lib-scroll">
          {loading ? (
            <p className="dim small cast-lib-empty">Loading…</p>
          ) : tab === "shared" ? (
            shownShared.length ? (
              <div className="cast-grid cast-lib-grid">
                {shownShared.map((e) => {
                  const linked = linkedByLibId.get(e.id);
                  const st = linked ? syncStatus[linked.id]?.state : undefined;
                  const addedLocal = addedIds[`lib:${e.id}`];
                  const badges = sheetBadges(e);
                  const busy = busyKey?.startsWith(`lib:${e.id}:`) || busyKey === `del:${e.id}`;
                  return (
                    <div key={e.id} className="cast-card cast-lib-card">
                      <span className="cast-card-pic">
                        {e.posterAsset ? (
                          <img src={libraryPosterUrl(e.posterAsset)} loading="lazy" alt="" onError={hideBroken} />
                        ) : (
                          <span className="cast-card-letter">{(e.name || e.id)[0]!.toUpperCase()}</span>
                        )}
                        <button
                          className="cast-lib-del"
                          disabled={busy}
                          onClick={() => void handleDelete(e.id)}
                          title="Remove from shared library (existing project copies stay intact)"
                          aria-label={`Remove ${e.name || e.id} from shared library`}
                        >
                          <Icon name="close" size={11} />
                        </button>
                      </span>
                      <div className="cast-card-body">
                        <span className="cast-card-name">{e.name || e.id}</span>
                        <span className="cast-lib-meta small">
                          <span className="mono dim">@{e.id}</span>
                          <span className="tag">{kindBadge(e)}</span>
                        </span>
                        {e.about && <span className="dim small cast-lib-about">{e.about}</span>}
                        <span className="cast-lib-pills small">
                          {e.variants.length > 0 && <span className="dim">{e.variants.length + 1} looks</span>}
                          {badges.map((b) => (
                            <span key={b} className="cast-lib-pill">
                              {b}
                            </span>
                          ))}
                        </span>
                        {e.fromProject && <span className="dim small cast-lib-origin">from {e.fromProject.title ?? e.fromProject.id}</span>}
                        {projectId && (
                          <div className="cast-lib-actions">
                            {addedLocal ? (
                              <button className="small primary" onClick={() => openMember(addedLocal)}>
                                Open @{addedLocal}
                              </button>
                            ) : linked && (st === "behind" || st === "diverged") ? (
                              <button className="small primary" disabled={busy} onClick={() => void handleImportShared(e, "update", linked.id)}>
                                {busy ? "Updating…" : `Pull into @${linked.id}`}
                              </button>
                            ) : linked ? (
                              <>
                                <button className="small" onClick={() => openMember(linked.id)}>
                                  In project (@{linked.id})
                                </button>
                                <button className="link small" disabled={busy} onClick={() => void handleImportShared(e, "add")} title="Import another independent copy">
                                  + Copy
                                </button>
                              </>
                            ) : (
                              <button className="small primary" disabled={busy} onClick={() => void handleImportShared(e, "add")}>
                                {busy ? "Adding…" : "Add to project"}
                              </button>
                            )}
                          </div>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            ) : (
              <div className="cast-lib-empty">
                <p className="dim">
                  {entries.length
                    ? "Nothing in the shared library matches that filter."
                    : "Your shared library is empty."}
                </p>
                {!entries.length && (
                  <p className="dim small">
                    Open any character, wardrobe, set, prop or style and click <strong>Save to library</strong>
                    {otherCast.length > 0 ? (
                      <>
                        {" "}
                        — or switch to{" "}
                        <button className="link small" onClick={() => setTab("projects")}>
                          {projectId ? "Other projects" : "Across projects"} ({otherCast.length})
                        </button>
                        .
                      </>
                    ) : (
                      "."
                    )}
                  </p>
                )}
              </div>
            )
          ) : shownOther.length ? (
            <div className="cast-grid cast-lib-grid">
              {shownOther.map((item) => {
                const key = `proj:${item.projectId}:${item.id}`;
                const saveKey = `save:${item.projectId}:${item.id}`;
                const addedLocal = addedIds[key];
                const busy = busyKey === key || busyKey === saveKey;
                const badges = sheetBadges(item);
                const inLibrary = item.library && entries.some((e) => e.id === item.library!.id);
                return (
                  <div key={key} className="cast-card cast-lib-card">
                    <span className="cast-card-pic">
                      {item.posterAsset ? (
                        <img src={posterUrl(item.projectId, item.posterAsset)} loading="lazy" alt="" onError={hideBroken} />
                      ) : (
                        <span className="cast-card-letter">{(item.name || item.id)[0]!.toUpperCase()}</span>
                      )}
                    </span>
                    <div className="cast-card-body">
                      <span className="cast-card-name">{item.name || item.id}</span>
                      <span className="cast-lib-meta small">
                        <span className="mono dim">@{item.id}</span>
                        <span className="tag">{kindBadge(item)}</span>
                      </span>
                      {item.about && <span className="dim small cast-lib-about">{item.about}</span>}
                      <span className="cast-lib-pills small">
                        {item.variants.length > 0 && <span className="dim">{item.variants.length + 1} looks</span>}
                        {badges.map((b) => (
                          <span key={b} className="cast-lib-pill">
                            {b}
                          </span>
                        ))}
                      </span>
                      <span className="dim small cast-lib-origin">
                        in {item.projectTitle}
                        {inLibrary && " · shared"}
                      </span>
                      <div className="cast-lib-actions">
                        {projectId ? (
                          addedLocal ? (
                            <button className="small primary" onClick={() => openMember(addedLocal)}>
                              Open @{addedLocal}
                            </button>
                          ) : (
                            <button className="small primary" disabled={busy} onClick={() => void handleImportOther(item)}>
                              {busy ? "Importing…" : alsoSave ? "Import & share" : "Import"}
                            </button>
                          )
                        ) : inLibrary ? (
                          <span className="dim small">In shared library</span>
                        ) : (
                          <button className="small primary" disabled={busy} onClick={() => void handleSaveOtherToLibrary(item)}>
                            {busy ? "Saving…" : "Save to library"}
                          </button>
                        )}
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          ) : (
            <p className="dim small cast-lib-empty">
              {otherCast.length ? "Nothing matches that filter." : "No cast or sets found in other projects yet."}
            </p>
          )}
        </div>
        </>}
      </div>
    </div>
  );
}
