import type { Job } from "@beatsheet/engine";
import { EXPORT_KINDS, formatTime, timelineInserts, timelinePreflight, type Brief, type CutSpec, type ExportKind, type Reference } from "@beatsheet/schema";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { desktop, isTyping, OS, runJob, WINDOWS } from "../lib";
import { filterShortcuts, overlayOpen, shortcutGroups } from "../shortcuts";
import { actions, getState, timelineFor, useProject, useStore } from "../store";
import { Icon } from "./Icon";
import { ModalBackdrop } from "./ModalBackdrop";
import { OnlineReviews, type ReviewDraft } from "./OnlineReviews";
import { keptReferences, ReferencesField } from "./References";
import { Notice, NumberField, TextField } from "./ui";

const list = (v: string) =>
  v
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);

function Dialog({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  return (
    <ModalBackdrop title={title} onClose={onClose}>
      <div className="modal wide">
        <div className="modal-head">
          <h3>{title}</h3>
          <span className="spacer" />
          <button onClick={onClose}>Done</button>
        </div>
        <div className="dialog-body">{children}</div>
      </div>
    </ModalBackdrop>
  );
}

/** The brief: what the whole project is for, and what this cut is. The agent reads both. */
export function BriefDialog({ onClose }: { onClose: () => void }) {
  const p = useProject();
  const b = p.brief;
  const set = (fn: (b: Brief) => void) => actions.edit((d) => fn(d.brief));
  const setSpec = (fn: (s: CutSpec) => void) => actions.edit((d) => fn(d.spec));
  return (
    <Dialog title="Brief" onClose={onClose}>
      <div className="np-grid">
        <div className="form">
          <h4>The project</h4>
          <label>
            Title
            <TextField value={p.title} onCommit={(v) => v.trim() && actions.edit((d) => void (d.title = v.trim()))} />
          </label>
          <label>
            Goal
            <TextField multiline value={b.goal} onCommit={(v) => set((x) => void (x.goal = v))} />
          </label>
          <label>
            Audience
            <TextField value={b.audience ?? ""} onCommit={(v) => set((x) => void (x.audience = v || undefined))} />
          </label>
          <label>
            Tone
            <TextField value={(b.tone ?? []).join(", ")} onCommit={(v) => set((x) => void (x.tone = list(v)))} placeholder="Comma-separated" />
          </label>
          <BriefReferences value={b.references ?? []} onCommit={(refs) => set((x) => void (x.references = refs.length ? refs : undefined))} />
          <label>
            Notes
            <TextField multiline value={b.notes ?? ""} onCommit={(v) => set((x) => void (x.notes = v || undefined))} />
          </label>
        </div>
        <div className="form">
          <h4>This cut · {p.cut.name}</h4>
          <label>
            Name
            <TextField value={p.cut.name} onCommit={(v) => v.trim() && actions.edit((d) => void (d.cut.name = v.trim()))} />
          </label>
          <label>
            What it's for
            <TextField value={p.spec.purpose ?? ""} onCommit={(v) => setSpec((x) => void (x.purpose = v || undefined))} placeholder="e.g. 30s sizzle for Instagram" />
          </label>
          <div className="row">
            <label>
              Target length
              <NumberField value={p.spec.targetLength} step={1} suffix="s" onCommit={(v) => setSpec((x) => void (x.targetLength = v))} />
            </label>
            <label>
              Longest allowed
              <NumberField value={p.spec.maxLength} step={1} suffix="s" onCommit={(v) => setSpec((x) => void (x.maxLength = v))} />
            </label>
          </div>
          <label>
            Audience, if different
            <TextField value={p.spec.audience ?? ""} onCommit={(v) => setSpec((x) => void (x.audience = v || undefined))} />
          </label>
          <label>
            Tone, if different
            <TextField value={(p.spec.tone ?? []).join(", ")} onCommit={(v) => setSpec((x) => void (x.tone = list(v).length ? list(v) : undefined))} />
          </label>
          {p.cut.origin && (
            <p className="dim small">
              {p.cut.origin.by === "agent" ? "The agent" : "You"} made this cut
              {p.cut.origin.from ? ` from ${getState().doc?.cuts.find((c) => c.id === p.cut.origin!.from)?.name ?? p.cut.origin.from}` : ""}
              {p.cut.origin.note ? `: ${p.cut.origin.note}` : "."}
            </p>
          )}
        </div>
      </div>
    </Dialog>
  );
}

/**
 * The brief's references, edited in place: typing changes a draft, and the brief takes it when you leave a field (or
 * add, remove or change the kind of one), so a description doesn't become an undo step per letter.
 */
function BriefReferences({ value, onCommit }: { value: Reference[]; onCommit: (refs: Reference[]) => void }) {
  const [draft, setDraft] = useState(value);
  const latest = useRef(draft);
  latest.current = draft;
  const saved = JSON.stringify(keptReferences(value));
  // Someone else (the agent, an undo) changed them: show theirs.
  useEffect(() => setDraft(value), [saved]); // eslint-disable-line react-hooks/exhaustive-deps
  const commit = (refs = latest.current) => JSON.stringify(keptReferences(refs)) !== saved && onCommit(keptReferences(refs));
  return (
    <div
      onBlur={(e) => !e.currentTarget.contains(e.relatedTarget as Node | null) && commit()}
      onChange={(e) => (e.target as HTMLElement).tagName === "SELECT" && setTimeout(() => commit())}
    >
      <ReferencesField
        value={draft}
        onChange={(refs) => {
          setDraft(refs);
          // Adding an empty row waits for something in it; removing one counts straight away.
          if (refs.length < draft.length) commit(refs);
        }}
      />
    </div>
  );
}

/** Export: each format of the cut on screen, with a quick draft or a full-quality render. */
export function ExportDialog({ onClose }: { onClose: () => void }) {
  const p = useProject();
  const save = useStore((s) => s.save);
  const [review, setReview] = useState<ReviewDraft>();
  // The renderer reads the file on disk. Finish any debounced edits before offering export.
  useEffect(() => { void actions.flushSave(); }, []);
  const open = p.notes.filter((n) => n.status === "open" || n.status === "queued" || n.status === "working").length;
  return (
    <Dialog title={`Export · ${p.cut.name}`} onClose={onClose}>
      {save === "error" ? <Notice /> : save !== "saved" && <p role="status" className="dim">Saving changes before export…</p>}
      {open > 0 && <p className="warn small">{open} {open === 1 ? "note is" : "notes are"} still open or with the agent.</p>}
      <div className="format-cards">
        {p.formats.map((f) => {
          const tl = timelineFor(p, f.id);
          const over = p.spec.maxLength !== undefined && tl.duration > p.spec.maxLength;
          return (
            <div key={f.id} className="card format-card">
              <span className="format-shape big" style={{ aspectRatio: `${f.width} / ${f.height}` }} />
              <div>
                <h3>{f.label}</h3>
                <div className="dim">
                  {f.width}×{f.height} · {f.fps} fps{f.platforms?.length ? ` · ${f.platforms.join(", ")}` : ""}
                </div>
                <div className={over ? "warn" : ""}>
                  {formatTime(tl.duration)} {p.spec.targetLength ? `(target ${formatTime(p.spec.targetLength)})` : ""}
                </div>
                {tl.diagnostics.length > 0 && <div className="warn">{tl.diagnostics.length} timing problems</div>}
                <RenderControls format={f.id} label={f.label} saved={save === "saved"} publish={setReview}
                  onStart={() => setReview((draft) => draft?.job && draft.format === f.id ? undefined : draft)} />
              </div>
            </div>
          );
        })}
      </div>
      <OnlineReviews draft={review} select={setReview} close={() => setReview(undefined)} />
      <MoreExports />
    </Dialog>
  );
}

/**
 * Draft or full-quality export of one format. In the Mac app the person says where it goes and what it's called (the
 * folder is remembered), then can show it in Finder or open it; in a browser it lands in the project's out/ folder.
 */
function RenderControls({ format, label, saved, publish, onStart }: {
  format: string; label: string; saved: boolean; publish: (draft: ReviewDraft) => void; onStart: () => void;
}) {
  const projectId = useStore((s) => s.projectId)!;
  const marks = useStore((s) => s.marks);
  const [job, setJob] = useState<Job | null>(null);
  const [error, setError] = useState("");
  const [kind, setKind] = useState<ExportKind>("mp4");
  const [renderedKind, setRenderedKind] = useState<ExportKind>();
  const [onlyMarked, setOnlyMarked] = useState(false);
  const range = onlyMarked && marks.in !== undefined && marks.out !== undefined ? { from: marks.in, to: marks.out } : undefined;
  const [rendered, setRendered] = useState<{ from: number; to: number } | undefined>();
  const start = async (quality: "proxy" | "original") => {
    setError("");
    let saveAs: string | undefined;
    const ext = EXPORT_KINDS[kind].ext;
    if (desktop?.saveVideo) {
      const { doc, cutId } = getState();
      const cut = doc?.cuts.find((c) => c.id === cutId);
      const name = `${[doc?.title, doc && doc.cuts.length > 1 ? cut?.name : undefined, label, range ? `${formatTime(range.from)}-${formatTime(range.to)}` : undefined].filter(Boolean).join(" - ")}${quality === "proxy" ? " (draft)" : ""}.${ext}`.replace(/[/:\\]/g, "-");
      const chosen = await desktop.saveVideo({ name, dir: lastExportDir(), ext, kind: EXPORT_KINDS[kind].label });
      if (!chosen) return;
      saveAs = chosen;
      rememberExportDir(chosen.slice(0, Math.max(chosen.lastIndexOf("/"), WINDOWS ? chosen.lastIndexOf("\\") : -1)));
    }
    const res = await fetch(`/api/projects/${projectId}/render`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ cut: getState().cutId, format, quality, saveAs, kind, range }) });
    if (!res.ok) return setError(((await res.json().catch(() => ({}))) as { error?: string }).error ?? "The export didn't start");
    let j = (await res.json()) as Job;
    // A new render can overwrite the file an open publishing form refers to.
    onStart();
    setRendered(range);
    setRenderedKind(kind);
    setJob(j);
    while (j.status === "running") {
      await new Promise((r) => setTimeout(r, 700));
      j = (await (await fetch(`/api/jobs/${j.id}`)).json()) as Job;
      setJob(j);
    }
  };
  const output = WINDOWS ? job?.output?.replace(/\\/g, "/") : job?.output;
  const file = output?.split("/").pop();
  // Inside the project's out/ folder the page can play it; anywhere else, Finder and the person's own player can.
  const inProject = !!output?.includes(`/${projectId}/out/`);
  return (
    <div className="render">
      <div className="row">
        <select aria-label={`File type for ${label}`} value={kind} onChange={(e) => setKind(e.target.value as ExportKind)} title={EXPORT_KINDS[kind].why}>
          {(Object.keys(EXPORT_KINDS) as ExportKind[]).map((k) => (
            <option key={k} value={k}>
              {EXPORT_KINDS[k].label}
            </option>
          ))}
        </select>
        {marks.in !== undefined && marks.out !== undefined && (
          <label className="check small" title="Just the stretch marked with I and O on the timeline">
            <input type="checkbox" checked={onlyMarked} onChange={(e) => setOnlyMarked(e.target.checked)} /> {formatTime(marks.in)}–{formatTime(marks.out)} only
          </label>
        )}
      </div>
      <div className="dim small">{EXPORT_KINDS[kind].why}</div>
      <div className="row">
        <button onClick={() => start("proxy")} disabled={!saved || job?.status === "running"} title="Fast, from the preview copies">
          Draft {label}
        </button>
        <button className="primary" onClick={() => start("original")} disabled={!saved || job?.status === "running"} title="Full quality, from the original footage">
          Render {label}
        </button>
      </div>
      {job?.status === "running" && (
        <div className="progress">
          <div style={{ width: `${Math.round(job.progress * 100)}%` }} />
          <span>{Math.round(job.progress * 100)}%</span>
        </div>
      )}
      {(error || job?.status === "error") && <div className="warn small">{error || job?.error}</div>}
      {job?.status === "done" && file && (
        <div className="rendered">
          {inProject && /\.(mp4|webm|mov)$/i.test(file) && <video src={`/media/${projectId}/out/${file}?v=${job.id}`} controls />}
          {inProject && /\.gif$/i.test(file) && <img src={`/media/${projectId}/out/${file}?v=${job.id}`} alt="" />}
          <div className="mono small dim">{job.output}</div>
          <div className="row">
            {desktop?.reveal && <button onClick={() => desktop!.reveal!(job.output!)}>Show in {OS.files}</button>}
            {desktop?.openFile && <button onClick={() => void desktop!.openFile!(job.output!)}>Open</button>}
            {!desktop && inProject && (
              <a className="button" href={`/media/${projectId}/out/${file}`} download={file}>
                Download
              </a>
            )}
            {/\.(mp4|webm|mov)$/i.test(file) && <ShareButton file={job.output!} format={format} offset={rendered?.from} />}
            {renderedKind === "mp4" && (
              <button onClick={() => publish({ job: job.id, format, file, movie: job.movie })} title="Review from anywhere through your hosting account">
                <Icon name="export" size={12} /> Publish online
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

/**
 * Shares an export for review on this network: a link anyone here opens in a browser, where they watch it and leave
 * notes at a moment, which come into the cut's notes with their name.
 */
function ShareButton({ file, format, offset }: { file: string; format: string; offset?: number }) {
  const projectId = useStore((s) => s.projectId)!;
  const [link, setLink] = useState<{ url: string; token: string } | null>(null);
  const [error, setError] = useState("");
  const go = async () => {
    setError("");
    const res = await fetch(`/api/projects/${projectId}/shares`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ cut: getState().cutId, format, file, offset }) });
    const out = (await res.json()) as { url?: string; token?: string; error?: string };
    if (!res.ok || !out.url) return setError(out.error ?? "It couldn't be shared");
    setLink({ url: out.url, token: out.token! });
  };
  if (!link)
    return (
      <>
        <button onClick={() => void go()} title="A link anyone on this network can open to watch it and leave notes">
          Share on network
        </button>
        {error && <span className="warn small">{error}</span>}
      </>
    );
  return (
    <div className="share-link">
      <input readOnly value={link.url} onFocus={(e) => e.currentTarget.select()} />
      <button onClick={() => void navigator.clipboard?.writeText(link.url)}>Copy</button>
      <button
        className="link small"
        onClick={() => void fetch(`/api/projects/${projectId}/shares/${link.token}`, { method: "DELETE" }).then(() => setLink(null))}
        title="The link stops working"
      >
        Stop sharing
      </button>
      <p className="dim small">Anyone on this network with the link can watch it and leave notes; they come into the Notes tab with their name. {OS.computer === "PC" ? "Windows may ask to let beatsheet through its firewall." : ""}</p>
    </div>
  );
}

/** A still of the frame at the playhead, and the cut as a timeline file for another editor. */
export function MoreExports() {
  const projectId = useStore((s) => s.projectId)!;
  const saved = useStore((s) => s.save === "saved");
  const format = useStore((s) => s.format);
  const p = useProject();
  const selected = p.formats.find((f) => f.id === format) ?? p.formats[0]!;
  const tl = timelineFor(p, selected.id);
  const [includeDesign, setIncludeDesign] = useState(false);
  const inserts = timelineInserts(p, tl, "xml").length;
  const bake = includeDesign && inserts > 0;
  const { picture, overlay, render: remaining, missing, invalid, titles, captions, sfx } = timelinePreflight(p, tl, bake);
  const coverage = ({ xml, otio, total }: typeof picture) => xml === otio ? `${xml} of ${total}` : `${otio} of ${total} in OTIO, ${xml} of ${total} in XML`;
  const issues = [
    remaining && `${remaining} ${remaining === 1 ? "shot needs" : "shots need"} rendering`,
    missing && `${missing} ${missing === 1 ? "shot has" : "shots have"} no clip or take`,
    invalid && `${invalid} ${invalid === 1 ? "shot has" : "shots have"} invalid timing`,
  ].filter(Boolean);
  const omissions = [titles && "text tracks", captions && "captions", sfx && "sound effects", "framing", "effects", "transitions"].filter(Boolean);
  const [busy, setBusy] = useState("");
  const [made, setMade] = useState("");
  const [error, setError] = useState("");
  const [progress, setProgress] = useState(0);
  const still = async () => {
    setBusy("still");
    setMade("");
    setError("");
    try {
      const out = await runJob(`/api/projects/${projectId}/poster`, { cut: getState().cutId, format, t: getState().playhead });
      setMade(out ?? "");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn’t export the still.");
    } finally {
      setBusy("");
    }
  };
  const timeline = async (kind: "otio" | "xml") => {
    setBusy(kind);
    setMade("");
    setError("");
    setProgress(0);
    try {
      const url = `/api/projects/${projectId}/timeline-file`;
      const body = { cut: getState().cutId, version: getState().version, format, kind, bake };
      if (bake) return setMade(await runJob(url, body, setProgress) ?? "");
      const res = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
      const out = await res.json() as { path?: string; error?: string };
      if (!res.ok || !out.path) throw new Error(out.error ?? "Couldn’t export the timeline.");
      setMade(out.path);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn’t export the timeline.");
    } finally {
      setBusy("");
    }
  };
  return (
    <div className="card more-exports">
      <h3>Still frame and timeline files · {selected.label}</h3>
      <p>
        Picture clips <strong>{coverage(picture)}</strong>
        {overlay.total > 0 && <> · Overlays <strong>{coverage(overlay)}</strong></>}
      </p>
      {issues.length > 0 && (
        <p className="warn small">
          {picture.total > 0 && !picture.xml && "No picture clips will transfer. "}
          {issues.join(" · ")}.
        </p>
      )}
      {inserts > 0 && (
        <label className="check">
          <input type="checkbox" checked={includeDesign} disabled={!!busy} onChange={(e) => { setIncludeDesign(e.target.checked); setMade(""); setError(""); }} />
          Render designed shots as separate ProRes 4444 clips
        </label>
      )}
      {bake && <p className="small">Saves the timeline and up to {inserts} silent {inserts === 1 ? "clip" : "clips"} with transparency together in a new folder. Allow extra time and disk space.</p>}
      <p className="dim small">
        Both timelines link to original media and omit {omissions.join(", ")} and mix settings on linked footage.
        {remaining + missing > 0 && " OTIO labels gaps for shots without files. XML skips those shots."}
        {(remaining > 0 || titles > 0) && " Render a movie above to preserve the full design."}
      </p>
      <div className="row">
        <button disabled={!saved || !!busy} onClick={() => void still()} title="Full size, from the original footage: a thumbnail or a poster">
          {busy === "still" ? "Making it…" : `Still of ${formatTime(getState().playhead)}`}
        </button>
        <button disabled={!saved || !!busy} onClick={() => void timeline("otio")} title="OpenTimelineIO: opens in DaVinci Resolve, pointing at the original footage">
          Timeline for Resolve (.otio)
        </button>
        <button disabled={!saved || !!busy} onClick={() => void timeline("xml")} title="Final Cut Pro 7 XML: Premiere Pro imports it, pointing at the original footage">
          Timeline for Premiere (.xml)
        </button>
      </div>
      {bake && (busy === "otio" || busy === "xml") && (
        <div className="progress" role="status">
          <div style={{ width: `${Math.round(progress * 100)}%` }} />
          <span>Rendering clips · {Math.round(progress * 100)}%</span>
        </div>
      )}
      {error && <div className="warn" role="alert">{error}</div>}
      {made && (
        <div className="row">
          <span className="mono small dim">{made}</span>
          {desktop?.reveal && <button onClick={() => desktop!.reveal!(made)}>Show in {OS.files}</button>}
        </div>
      )}
    </div>
  );
}

const SHORTCUTS = shortcutGroups(WINDOWS);

/** Keyboard help is available in both workspaces and via ? on the projects screen. */
export function ShortcutsButton() {
  return (
    <button
      className="icon"
      onClick={() => window.dispatchEvent(new Event("beatsheet:shortcuts"))}
      title="Keyboard shortcuts (?)"
      aria-label="Keyboard shortcuts"
      aria-haspopup="dialog"
      aria-keyshortcuts="?"
    >
      <Icon name="keyboard" />
    </button>
  );
}

export function Shortcuts() {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const show = (e: Event) => {
      if (overlayOpen()) return;
      e.preventDefault(); // Don't type the opening "?" into the newly focused search box.
      setOpen(true);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "?" || e.defaultPrevented || e.repeat || e.isComposing || e.metaKey || e.ctrlKey || isTyping(e)) return;
      show(e);
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("beatsheet:shortcuts", show);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("beatsheet:shortcuts", show);
    };
  }, []);
  return open ? <ShortcutList onClose={() => setOpen(false)} /> : null;
}

function ShortcutList({ onClose }: { onClose: () => void }) {
  const [query, setQuery] = useState("");
  const search = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const groups = filterShortcuts(SHORTCUTS, query);
  const count = groups.reduce((sum, group) => sum + group.rows.length, 0);
  const filter = (value: string) => {
    setQuery(value);
    list.current?.scrollTo(0, 0);
  };
  return (
    <ModalBackdrop title="Keyboard shortcuts" onClose={onClose}>
      <div className="modal shortcuts" onKeyDown={(e) => {
        if (e.key === "?" && !e.nativeEvent.isComposing) {
          e.preventDefault();
          if (!e.repeat) onClose();
        }
      }}>
        <div className="modal-head">
          <h3>Keyboard shortcuts</h3>
          <span className="spacer" />
          <button className="icon" onClick={onClose} title="Close (Esc)" aria-label="Close keyboard shortcuts">
            <Icon name="close" size={14} />
          </button>
        </div>
        <div className="shortcut-search">
          <Icon name="search" size={14} />
          <input
            ref={search}
            data-initial-focus
            role="searchbox"
            aria-label="Search keyboard shortcuts"
            placeholder="Search by action or key"
            value={query}
            onChange={(e) => filter(e.target.value)}
            onKeyDown={(e) => {
              const el = list.current;
              if (!el || e.nativeEvent.isComposing) return;
              if (["ArrowDown", "ArrowUp", "PageDown", "PageUp"].includes(e.key)) {
                e.preventDefault();
                el.scrollBy(0, (e.key.endsWith("Up") ? -1 : 1) * (e.key.startsWith("Page") ? el.clientHeight : 40));
              }
            }}
          />
          <span className="mono" role="status">{query.trim() ? `${count} ${count === 1 ? "match" : "matches"}` : ""}</span>
          {query && (
            <button className="icon" aria-label="Clear search" title="Clear search" onClick={() => {
              filter("");
              search.current?.focus();
            }}>
              <Icon name="close" size={12} />
            </button>
          )}
        </div>
        <div className="shortcut-list" ref={list} tabIndex={0} role="region" aria-label="Shortcut list">
          {groups.map(({ title, rows }) => (
            <section key={title}>
              <h4>{title}</h4>
              <dl>
                {rows.map(([bindings, action]) => (
                  <div key={action}>
                    <dt>{action}</dt>
                    <dd>{bindings.map((key) => <kbd key={key}>{key}</kbd>)}</dd>
                  </div>
                ))}
              </dl>
            </section>
          ))}
          {!count && <p className="empty">No shortcuts found. Try “split” or “space”.</p>}
        </div>
      </div>
    </ModalBackdrop>
  );
}

/** The folder the last export went to, so the next save dialog opens there. */
function lastExportDir(): string | undefined {
  try {
    return localStorage.getItem("beatsheet.exportDir") ?? undefined;
  } catch {
    return undefined;
  }
}
function rememberExportDir(dir: string) {
  try {
    localStorage.setItem("beatsheet.exportDir", dir);
  } catch {
    // private window; it just won't remember
  }
}
