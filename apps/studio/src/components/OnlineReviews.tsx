import type { HostingInfo, Job, PickedReviewFile, ReviewLink } from "@beatsheet/engine";
import { formatTime } from "@beatsheet/schema";
import { useCallback, useEffect, useRef, useState } from "react";
import { runJob } from "../lib";
import { problem, reviewRequest, reviewsPath, syncReviews } from "../reviewSync";
import { useProject, useStore } from "../store";
import { Icon } from "./Icon";
import { PublishingSection, useHosting } from "./Publishing";

export type ReviewDraft = { format: string; file: string; movie?: Job["movie"] } &
  ({ job: string; selection?: never } | { job?: never; selection: PickedReviewFile });
const uploadSize = (bytes: number) => bytes >= 1e9 ? `${(bytes / 1e9).toFixed(2)} GB` : bytes >= 1e6 ? `${(bytes / 1e6).toFixed(1)} MB` : `${Math.ceil(bytes / 1e3)} KB`;
const when = (iso: string) => new Date(iso).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
const expired = (link: ReviewLink) => Date.parse(link.expiresAt) <= Date.now();

export function OnlineReviews({ draft, select, close }: { draft?: ReviewDraft; select: (draft: ReviewDraft) => void; close: () => void }) {
  const project = useStore((s) => s.projectId)!;
  const saved = useStore((s) => s.save === "saved");
  const cuts = useStore((s) => s.doc?.cuts);
  const p = useProject();
  const activeFormat = useStore((s) => s.format);
  const hosting = useHosting();
  const [links, setLinks] = useState<ReviewLink[]>([]);
  const [setup, setSetup] = useState(false);
  const [busy, setBusy] = useState("");
  const [confirm, setConfirm] = useState("");
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [published, setPublished] = useState("");
  const card = useRef<HTMLElement>(null);
  const currentDraft = useRef(draft);
  const label = (format: string) => p.formats.find((f) => f.id === format)?.label ?? format;
  const refresh = useCallback(async () => {
    const all = await reviewRequest<ReviewLink[]>(reviewsPath(project));
    // Links remain revocable even if their cut was deleted.
    const mine = all.filter((l) => l.cut === p.cut.id || !cuts?.some((c) => c.id === l.cut)).sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
    setLinks(mine);
    return mine;
  }, [project, p.cut.id, cuts]);
  useEffect(() => { void refresh().catch((e) => setError(problem(e))); }, [refresh]);
  useEffect(() => {
    currentDraft.current = draft;
    setError("");
    if (!draft) return;
    setPublished("");
    setMessage("");
    setConfirm("");
    card.current?.scrollIntoView({ block: "start" });
  }, [draft]);

  const run = async (id: string, fn: () => Promise<void>) => {
    setBusy(id);
    setError("");
    setMessage("");
    try {
      await fn();
    } catch (e) {
      setError(problem(e));
    } finally {
      setBusy("");
    }
  };
  const sync = (link: ReviewLink) => run(link.id, async () => {
    const { imported, errors } = await syncReviews(project, link.id);
    await refresh();
    if (errors.length) setError(errors.join(" "));
    if (imported) setMessage(`Synced ${imported} new ${imported === 1 ? "note" : "notes"}.`);
    else if (!errors.length) setMessage("Feedback is up to date.");
  });
  const pick = () => run("pick", async () => {
    const selection = await reviewRequest<PickedReviewFile | null>(`${reviewsPath(project)}/pick`, "POST", { cut: p.cut.id });
    if (!selection) return;
    const matches = p.formats.filter((f) => Math.abs(f.width / f.height / (selection.width / selection.height) - 1) < 0.01);
    const format = matches.find((f) => f.id === activeFormat)?.id ?? matches[0]?.id ?? activeFormat;
    select({ selection, format, file: selection.file, movie: { title: selection.title, bytes: selection.bytes } });
  });
  const revoke = (link: ReviewLink) => run(link.id, async () => {
    await reviewRequest(`${reviewsPath(project)}/${encodeURIComponent(link.id)}`, "DELETE");
    setConfirm("");
    setPublished("");
    setMessage("Review removed. Your local notes are still here.");
    await refresh();
  });
  const copy = async (url: string) => {
    try {
      await navigator.clipboard.writeText(url);
      setMessage("Link copied.");
    } catch {
      setMessage("Select the link below and copy it by hand.");
    }
  };

  const needsHost = draft && !hosting.connected.length;
  return (
    <section className="card online-reviews" ref={card} aria-label="Online review">
      <div className="review-row">
        <h3>Online review</h3>
        <span className="spacer" />
        <button disabled={!!busy} onClick={() => void pick()}>
          <Icon name="folder" size={12} /> {busy === "pick" ? "Choosing MP4…" : "Choose existing MP4"}
        </button>
        {!needsHost && <button disabled={!!busy} className="link small" onClick={() => setSetup(!setup)}>
          {setup ? "Hide setup" : hosting.connected.length ? "Manage hosts" : "Connect a host"}
        </button>}
      </div>
      {!draft && !hosting.connected.length && <p className="dim small">Connect a host to publish this cut in one step or share an existing H.264 MP4.</p>}
      {needsHost && <p>Connect a host to publish {draft.file}. <button className="link" onClick={close}>Cancel</button></p>}
      {(setup || needsHost || hosting.error) && (
        <PublishingSection hosting={hosting} onChange={() => {
          setSetup(false);
          void refresh().catch((e) => setError(problem(e)));
        }} />
      )}
      {!!hosting.connected.length && (
        <PublishForm key={`${draft?.job ?? draft?.selection?.id ?? p.cut.id}:${hosting.connected.map((h) => h.connected?.url).join(",")}`}
          draft={draft} hosts={hosting.connected} links={links.filter((l) => l.cut === p.cut.id)} close={close} busy={!!busy}
          submit={(options, progress) => run("publish", async () => {
            try {
              const id = await runJob(reviewsPath(project), options, progress);
              const review = (await refresh()).find((l) => l.id === id);
              if (!review || review.pending) throw new Error("Check the review link below before sharing.");
              setPublished(review.id);
              // A later render may have replaced this form while the upload was running.
              if (currentDraft.current !== draft) return setMessage("Review published. Use Copy link below to share it.");
              close();
              if (card.current && document.hasFocus()) await copy(review.url);
              else setMessage("Review published. Use Copy link below to share it.");
            } catch (e) {
              await refresh().catch(() => {});
              if (currentDraft.current === draft) throw e;
            }
          })}
        />
      )}
      {message && <p className="good" role="status">{message}</p>}
      {error && <p className="warn" role="alert">{error}</p>}
      {links.map((link) => {
        const ended = expired(link);
        const removing = confirm === link.id;
        const host = hosting.hosts?.find((h) => h.id === link.provider);
        return (
          <div key={link.id} className="published-review">
            <div className="review-row">
              <strong>{link.cut === p.cut.id ? label(link.format) : "Deleted cut"} · v{link.number}</strong>
              {published === link.id && <span className="good small"><Icon name="check" size={12} /> Published</span>}
              <span className="dim small">{host?.label ?? link.provider}</span>
              <span className="spacer" />
              <span className={ended ? "small warn" : "small dim"}>{ended ? "Expired" : "Expires"} {when(link.expiresAt)}</span>
            </div>
            {!ended && !link.pending && (
              <div className="review-row">
                <input aria-label={`Review link for ${label(link.format)} v${link.number}`} value={link.url} className="mono" readOnly onFocus={(e) => e.currentTarget.select()} />
                <button onClick={() => void copy(link.url)}>Copy link</button>
              </div>
            )}
            {link.pending && <p className="warn small">Publication unconfirmed. Sync after the upload finishes to check this link.</p>}
            {!link.connected && <p className="warn small">Reconnect {link.host} to sync or remove this review.</p>}
            {link.approvals.length > 0 && <span className="good small">v{link.number} approved by {link.approvals.join(", ")}</span>}
            {removing ? (
              <div className="review-row">
                <p>Revoke this link and delete its hosted videos and feedback? Sync first to keep a local copy of any new notes.</p>
                <button className="danger" disabled={!!busy} onClick={() => void revoke(link)}>Revoke and delete</button>
                <button disabled={!!busy} onClick={() => setConfirm("")}>Cancel</button>
              </div>
            ) : (
              <div className="review-row small">
                <span className="dim">{link.comments ? "Notes and approvals" : "View only"}</span>
                <span className="spacer" />
                <button disabled={!saved || !link.connected || !!busy} onClick={() => void sync(link)}>
                  <Icon name="sync" size={12} />{busy === link.id ? "Updating…" : "Sync feedback"}
                </button>
                <button className="link danger" disabled={!link.connected || !!busy} onClick={() => setConfirm(link.id)}>Revoke</button>
              </div>
            )}
          </div>
        );
      })}
      {!!links.length && <p className="dim small">Feedback syncs while the project is open and idle. You can still sync notes for 30 days after a link expires.</p>}
    </section>
  );
}

type Destination = { provider: string; host: string; replace?: string; days: number; comments: boolean };
type ReviewSource =
  | { job: string }
  | { selection: { id: string; format: string; offset: number } }
  | { render: { cut: string; format: string; version: string; range?: { from: number; to: number } } };

function PublishForm({ draft, hosts, links, close, busy, submit }: {
  draft?: ReviewDraft; hosts: HostingInfo[]; links: ReviewLink[]; close: () => void; busy: boolean;
  submit: (options: Destination & ReviewSource, progress: (fraction: number, phase?: Job["phase"]) => void) => Promise<void>;
}) {
  const p = useProject();
  const active = useStore((s) => s.format);
  const version = useStore((s) => s.save === "saved" ? s.version : undefined);
  const marks = useStore((s) => s.marks);
  const [format, setFormat] = useState(draft?.format ?? active);
  const [onlyMarked, setOnlyMarked] = useState(false);
  const [start, setStart] = useState("0");
  const [choice, setChoice] = useState(hosts[0]!.id);
  const [replace, setReplace] = useState("");
  const [days, setDays] = useState(14);
  const [comments, setComments] = useState(true);
  const [progress, setProgress] = useState<{ phase: Job["phase"]; percent: number }>();
  const host = hosts.find((h) => h.id === choice);
  const eligible = links.filter((l) => l.provider === host?.id && l.host === host?.connected?.url && l.format === format && l.connected && !l.pending && !expired(l));
  const updating = eligible.find((l) => l.id === replace);
  const range = marks.in !== undefined && marks.out !== undefined && marks.out > marks.in ? { from: marks.in, to: marks.out } : undefined;
  const offset = Number(start);
  const validStart = !draft?.selection || (start !== "" && Number.isFinite(offset) && offset >= 0);
  const fmt = p.formats.find((f) => f.id === format);
  const ready = !busy && fmt && host?.connected && (!replace || updating) && validStart && (draft || version);
  const publish = async () => {
    if (!ready || !host?.connected) return;
    let source: ReviewSource;
    if (draft?.selection) source = { selection: { id: draft.selection.id, format, offset } };
    else if (draft) source = { job: draft.job };
    else if (version) source = { render: { cut: p.cut.id, format, version, range: onlyMarked ? range : undefined } };
    else return;
    setProgress({ phase: draft ? "uploading" : "rendering", percent: 0 });
    await submit({ provider: host.id, host: host.connected.url, replace: updating?.id, days, comments, ...source },
      (fraction, phase) => setProgress({ phase, percent: Math.round(fraction * 100) }));
    setProgress(undefined);
  };
  return (
    <div className="publish-review">
      <div className="review-row">
        <strong>{draft?.movie?.title ?? (p.cut.id === "main" ? p.title : `${p.title} · ${p.cut.name}`)}</strong>
        <span className="dim small">{draft ? draft.selection ? "Existing MP4" : "Completed export" : "Current cut"}</span>
        <span className="spacer" />
        {draft && <button className="link small" disabled={busy} onClick={close}>Use current cut</button>}
      </div>
      {draft ? (
        <p className="dim small">
          {draft.job && `${fmt?.label} · `}{draft.file}{draft.movie && ` · ${uploadSize(draft.movie.bytes)}`}
          {draft.selection && ` · ${draft.selection.width}×${draft.selection.height} · ${formatTime(draft.selection.duration)}`}
        </p>
      ) : <p>Beatsheet will render a full-quality H.264 MP4 and upload it automatically. No local export is saved.</p>}
      <div className="review-row">
        <label>Host
          <select disabled={busy} title={host?.connected?.url} value={choice} onChange={(e) => { setChoice(e.target.value); setReplace(""); }}>
            {hosts.map((h) => <option key={h.id} value={h.id}>{h.label} · {h.connected?.url}</option>)}
          </select>
        </label>
        {!draft?.job && <label>Format
          <select disabled={busy} value={format} onChange={(e) => { setFormat(e.target.value); setReplace(""); }}>
            {p.formats.map((f) => <option key={f.id} value={f.id}>{f.label}</option>)}
          </select>
        </label>}
        <label>Review
          <select disabled={busy} value={replace} onChange={(e) => {
            setReplace(e.target.value);
            setComments(eligible.find((l) => l.id === e.target.value)?.comments ?? true);
          }}>
            <option value="">New link</option>
            {eligible.map((l) => <option key={l.id} value={l.id}>Update v{l.number} · {when(l.at)} · …{l.url.slice(-6)}</option>)}
          </select>
        </label>
        <label>Expires in
          <select disabled={busy} value={days} onChange={(e) => setDays(Number(e.target.value))}>
            {[1, 3, 7, 14, 30, 60, 90].map((n) => <option key={n} value={n}>{n} {n === 1 ? "day" : "days"}</option>)}
          </select>
        </label>
      </div>
      {!draft && range && <label className="check">
        <input type="checkbox" checked={onlyMarked} disabled={busy} onChange={(e) => setOnlyMarked(e.target.checked)} />
        Only marked stretch · {formatTime(range.from)}–{formatTime(range.to)}
      </label>}
      {draft?.selection && (
        <div className="review-row">
          <label>Start in cut (seconds)
            <input type="number" min="0" step="any" value={start} disabled={busy} aria-invalid={!validStart} onChange={(e) => setStart(e.target.value)} />
          </label>
          <div className="review-offset small dim">
            Feedback goes to {p.cut.name} · {fmt?.label}. Leave 0 for the full cut. For a shorter export, enter where it starts in the cut.
          </div>
        </div>
      )}
      <label className="check"><input type="checkbox" disabled={busy} checked={comments} onChange={(e) => setComments(e.target.checked)} /> Allow comments and approvals</label>
      <p className="dim small">Anyone with the link can see the title and watch this export. Your hosting account pays for storage and usage.</p>
      {updating && <p>Everyone with the existing link will see v{updating.number + 1}. Earlier feedback keeps its version.</p>}
      {progress && <div className="progress" role="progressbar" aria-label="Publishing" aria-valuenow={progress.percent}>
        <div style={{ width: `${progress.percent}%` }} /><span>{progress.phase === "rendering" ? "Rendering" : "Uploading"} · {progress.percent}%</span>
      </div>}
      <div className="review-row">
        <button disabled={!ready} className="primary" onClick={() => void publish()}>
          <Icon name="export" size={12} /> {updating ? `Publish v${updating.number + 1} & copy link` : "Publish & copy link"}
        </button>
      </div>
    </div>
  );
}
