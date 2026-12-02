/**
 * Studio Sound Browser & Audition Modal: search, filter, preview and drop sound effects from beatsheet's 327 built-in
 * CC0 studio sounds & ambient beds, the person's local SFX folders (Settings → Sounds), and the open project's SFX.
 */
import type { UnifiedSfxHit, UnifiedSfxSearchResult } from "@beatsheet/engine";
import { anchorAt, formatTime, slugify, type SfxCue } from "@beatsheet/schema";
import { useCallback, useEffect, useRef, useState } from "react";
import { actions, getState, setState, timelineFor, useStore } from "../store";
import { Icon } from "./Icon";

type SourceFilter = "all" | "builtin" | "local" | "project";

function audioUrlFor(hit: UnifiedSfxHit, projectId?: string): string | undefined {
  if (hit.source === "builtin") return `/api/sounds/builtin/${encodeURIComponent(hit.id)}`;
  if (hit.source === "local" && hit.localId) return `/api/sounds/local/${encodeURIComponent(hit.localId)}`;
  if (hit.source === "project" && projectId) return `/media/${encodeURIComponent(projectId)}/asset/${encodeURIComponent(hit.id)}/original`;
  return undefined;
}

export function SoundBrowser() {
  const projectId = useStore((s) => s.projectId);
  const project = useStore((s) => s.project);
  const playhead = useStore((s) => s.playhead);

  const [query, setQuery] = useState("");
  const [source, setSource] = useState<SourceFilter>("all");
  const [category, setCategory] = useState("");
  const [bedsOnly, setBedsOnly] = useState(false);
  const [data, setData] = useState<UnifiedSfxSearchResult>();
  const [loading, setLoading] = useState(true);
  const [playingKey, setPlayingKey] = useState<string | null>(null);
  const [addingKey, setAddingKey] = useState<string | null>(null);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");

  const audioRef = useRef<HTMLAudioElement | null>(null);
  const searchRef = useRef<HTMLInputElement>(null);

  const stopAudio = useCallback(() => {
    if (audioRef.current) {
      audioRef.current.pause();
      audioRef.current.src = "";
    }
    setPlayingKey(null);
  }, []);

  const close = useCallback(() => {
    stopAudio();
    actions.setSoundsOpen(false);
  }, [stopAudio]);

  useEffect(() => {
    searchRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") close();
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      stopAudio();
    };
  }, [close, stopAudio]);

  useEffect(() => {
    let gone = false;
    const timer = setTimeout(async () => {
      setLoading(true);
      setError("");
      const params = new URLSearchParams();
      if (query.trim()) params.set("q", query.trim());
      if (category) params.set("category", category);
      if (source !== "all") params.set("source", source);
      if (projectId) params.set("project", projectId);
      if (bedsOnly) params.set("loopable", "1");
      params.set("limit", "60");
      try {
        const res = await fetch(`/api/sounds/search?${params.toString()}`);
        if (!res.ok) throw new Error(`Search failed (${res.status})`);
        const body = (await res.json()) as UnifiedSfxSearchResult;
        if (!gone) setData(body);
      } catch (err) {
        if (!gone) setError(err instanceof Error ? err.message : "Couldn't load sounds");
      } finally {
        if (!gone) setLoading(false);
      }
    }, query ? 120 : 0);
    return () => {
      gone = true;
      clearTimeout(timer);
    };
  }, [query, category, source, bedsOnly, projectId]);

  const togglePlay = (hit: UnifiedSfxHit) => {
    const key = `${hit.source}:${hit.id}`;
    if (playingKey === key) {
      stopAudio();
      return;
    }
    const url = audioUrlFor(hit, projectId);
    if (!url) return;
    stopAudio();
    const el = audioRef.current ?? new Audio();
    audioRef.current = el;
    el.src = url;
    el.loop = !!hit.loopable;
    el.onended = () => setPlayingKey((cur) => (cur === key ? null : cur));
    el.onerror = () => {
      setPlayingKey((cur) => (cur === key ? null : cur));
      setError(`Couldn't play ${hit.name}`);
    };
    setPlayingKey(key);
    void el.play().catch(() => setPlayingKey(null));
  };

  const addAtPlayhead = async (hit: UnifiedSfxHit) => {
    if (!projectId || !project) return;
    const key = `${hit.source}:${hit.id}`;
    setAddingKey(key);
    setError("");
    try {
      let soundId = hit.id;
      if (hit.source === "local") {
        await actions.flushSave();
        const res = await fetch(`/api/projects/${encodeURIComponent(projectId)}/sfx/import`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ localId: hit.localId }),
        });
        const body = (await res.json()) as { asset?: { id: string }; error?: string };
        if (!res.ok || !body.asset) throw new Error(body.error ?? "Couldn't import sound");
        soundId = body.asset.id;
        await actions.reload();
      }
      const latest = getState();
      const p = latest.project;
      if (!p) return;
      const tl = timelineFor(p, latest.format);
      const t = latest.playhead;
      const at = anchorAt(tl, t);
      const isBed = !!hit.loopable;
      const base = slugify(soundId).slice(0, 22) || "sfx";
      actions.edit((d) => {
        const list = (d.sfx ??= []);
        const used = new Set(list.map((c) => c.id));
        let cueId = base;
        for (let n = 2; used.has(cueId); n++) cueId = `${base}-${n}`;
        const cue: SfxCue = {
          id: cueId,
          sound: soundId,
          at,
          gain: isBed ? 0.3 : 0.6,
          ...(isBed ? { type: "bed", fadeIn: 0.4, fadeOut: 0.6 } : { align: hit.source === "builtin" ? "sync" : "peak" }),
        };
        list.push(cue);
      });
      const msg = `Added ${hit.name} at ${formatTime(t)}`;
      setNotice(msg);
      setState({ hint: msg });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't add sound");
    } finally {
      setAddingKey(null);
    }
  };

  const openFoldersSettings = () => {
    close();
    actions.setSettingsOpen(true, "sounds");
  };

  const counts = data?.counts ?? { builtin: 327, local: 0, project: 0 };
  const cats = source === "local" ? (data?.localCategories ?? []).map((id) => ({ id, title: id })) : (data?.categories ?? []);

  return (
    <div className="modal-back" onMouseDown={(e) => e.target === e.currentTarget && close()}>
      <div className="modal wide sound-browser" role="dialog" aria-label="Sound effects">
        <div className="modal-head">
          <Icon name="music" size={16} />
          <h3>Sound effects</h3>
          <span className="dim small">
            {counts.builtin} built-in CC0{counts.local ? ` · ${counts.local.toLocaleString()} local` : ""}
            {counts.project ? ` · ${counts.project} in project` : ""}
          </span>
          <span className="spacer" />
          <button onClick={openFoldersSettings} title="Add or manage local SFX folders in Settings → Sounds">
            <Icon name="folder" size={12} /> Local folders…
          </button>
          <button className="icon" onClick={close} title="Close (Esc)" aria-label="Close">
            <Icon name="close" />
          </button>
        </div>

        <div className="sound-browser-controls">
          <div className="library-search sound-search">
            <Icon name="search" size={12} className="library-search-ic" />
            <input
              ref={searchRef}
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search whooshes, foley, keyboard, doors, rain, local packs…"
              aria-label="Search sound effects"
            />
            {query && (
              <button type="button" className="library-search-clear" onClick={() => setQuery("")} aria-label="Clear search">
                <Icon name="close" size={10} />
              </button>
            )}
          </div>

          <div className="segmented">
            <button className={source === "all" ? "on" : ""} onClick={() => { setSource("all"); setCategory(""); }}>
              All
            </button>
            <button className={source === "builtin" ? "on" : ""} onClick={() => { setSource("builtin"); setCategory(""); }}>
              Built-in ({counts.builtin})
            </button>
            <button className={source === "local" ? "on" : ""} onClick={() => { setSource("local"); setCategory(""); }}>
              Local ({counts.local.toLocaleString()})
            </button>
            {projectId && (
              <button className={source === "project" ? "on" : ""} onClick={() => { setSource("project"); setCategory(""); }}>
                Project ({counts.project})
              </button>
            )}
          </div>

          <button
            className={bedsOnly ? "on" : ""}
            onClick={() => setBedsOnly((v) => !v)}
            title="Show seamless looping ambient beds only"
          >
            Beds only
          </button>
        </div>

        {cats.length > 0 && !bedsOnly && source !== "project" && (
          <div className="sound-cats">
            <button className={!category ? "on" : ""} onClick={() => setCategory("")}>
              All categories
            </button>
            {cats.map((c) => (
              <button key={c.id} className={category === c.id ? "on" : ""} onClick={() => setCategory(category === c.id ? "" : c.id)}>
                {c.title}
              </button>
            ))}
          </div>
        )}

        {error && <div className="warn small">{error}</div>}
        {notice && !error && <div className="good small">{notice}</div>}

        <div className="sound-list">
          {loading && !data ? (
            <p className="dim small sound-empty">Loading sounds…</p>
          ) : !data?.hits.length ? (
            <div className="sound-empty">
              <p className="dim small">
                {source === "local" && counts.local === 0
                  ? "No local SFX folders connected yet."
                  : `No sounds match${query.trim() ? ` “${query.trim()}”` : ""}.`}
              </p>
              {source === "local" && counts.local === 0 && (
                <button className="primary" onClick={openFoldersSettings}>
                  <Icon name="folder" size={12} /> Add local SFX folder in Settings
                </button>
              )}
            </div>
          ) : (
            data.hits.map((hit) => {
              const key = `${hit.source}:${hit.id}`;
              const playing = playingKey === key;
              const adding = addingKey === key;
              return (
                <div key={key} className={`sound-row ${playing ? "playing" : ""}`}>
                  <button
                    className={`sound-play ${playing ? "on" : ""}`}
                    onClick={() => togglePlay(hit)}
                    title={playing ? "Stop preview" : `Preview ${hit.name}`}
                    aria-label={playing ? `Stop ${hit.name}` : `Play ${hit.name}`}
                  >
                    <Icon name={playing ? "stop" : "play"} size={11} />
                  </button>
                  <div className="sound-row-main" onClick={() => togglePlay(hit)}>
                    <div className="sound-row-top">
                      <strong className="sound-row-name">{hit.name}</strong>
                      {hit.source === "builtin" && <span className="mono dim small">{hit.id}</span>}
                      <span className="tag">{hit.source === "local" ? hit.folderLabel : hit.category}</span>
                      {hit.loopable && <span className="tag">loop bed</span>}
                      {hit.duration !== undefined && <span className="mono dim small">{hit.duration.toFixed(2)}s</span>}
                      {hit.syncAt !== undefined && hit.syncAt > 0 && (
                        <span className="mono dim small" title="Curated sync point">
                          sync {hit.syncAt.toFixed(2)}s
                        </span>
                      )}
                    </div>
                    <div className="dim small sound-row-desc">
                      {hit.description ?? (hit.relPath ? hit.relPath : hit.tags.slice(0, 6).join(" · "))}
                    </div>
                  </div>
                  {projectId && (
                    <button
                      className="sound-add"
                      disabled={adding}
                      onClick={() => void addAtPlayhead(hit)}
                      title={`Add to cut at playhead (${formatTime(playhead)})`}
                    >
                      <Icon name="add" size={11} /> {adding ? "Adding…" : `At ${formatTime(playhead)}`}
                    </button>
                  )}
                </div>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
}
