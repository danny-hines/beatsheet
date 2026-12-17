import { auditShotEdits, describeTiming, repairSection, sectionRepairs, type FormatTimingDiff, type Project, type TimingChange, type TimingSpan } from "@beatsheet/schema";
import { Fragment, useEffect, useMemo, useState } from "react";
import { actions, getState, useProject, useStore } from "../store";
import { Icon } from "./Icon";
import { ModalBackdrop } from "./ModalBackdrop";
import { TimingFrames } from "./TimingFrames";
import "./timing-review.css";

export function TimingReview() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button className="link small" onClick={() => { actions.shuttle(0); setOpen(true); }}>Review timing</button>
      {open && <TimingDialog close={() => setOpen(false)} />}
    </>
  );
}

type Comparison = { before: Project; formats: FormatTimingDiff[] };

function TimingDialog({ close }: { close: () => void }) {
  const id = useStore((s) => s.projectId);
  const cut = useStore((s) => s.cutId);
  const version = useStore((s) => s.version);
  const save = useStore((s) => s.save);
  const [result, setResult] = useState<{ url: string; comparison?: Comparison; error?: string }>();
  const url = id && cut && version && save === "saved"
    ? `/api/projects/${encodeURIComponent(id)}/turn-timing?${new URLSearchParams({ cut, version })}` : undefined;
  useEffect(() => {
    if (!url) return;
    const controller = new AbortController();
    const { signal } = controller;
    void (async () => {
      try {
        const res = await fetch(url, { signal });
        const body = await res.json();
        if (!signal.aborted) setResult(res.ok ? { url, comparison: body } : { url, error: body.error ?? "Couldn’t load the last turn." });
      } catch {
        if (!signal.aborted) setResult({ url, error: "Couldn’t reach the studio. Close this window and try again." });
      }
    })();
    return () => controller.abort();
  }, [url]);

  const current = result?.url === url ? result : undefined;
  const error = save === "error" ? "Resolve the save error to compare this cut." : current?.error;
  return (
    <ModalBackdrop title="Review timing" onClose={close}>
      <div className="modal wide">
        <div className="modal-head">
          <h3>Review timing</h3>
          <span className="spacer" />
          <button onClick={close}>Done</button>
        </div>
        <div className="dialog-body timing-review">
          <div className="dim">Compare the start of the last turn with this cut, including your edits since then. Select an item to jump to it.</div>
          {error ? <div className="warn" role="alert">{error}</div>
            : current?.comparison ? <TimingDetails key={url} {...current.comparison} close={close} />
            : <div role="status">{url ? "Comparing formats…" : "Waiting for edits to save…"}</div>}
        </div>
      </div>
    </ModalBackdrop>
  );
}

const seconds = (n: number | null) => n === null ? "?" : n.toFixed(3) + "s";
const range = (span?: TimingSpan) => !span ? "—" : span.start === span.end ? seconds(span.start) : seconds(span.start) + " – " + seconds(span.end);
const sourceTime = (span?: TimingSpan, other?: TimingSpan) => span?.source != null && other && span.source !== other.source
  ? <div>Source {seconds(span.source)}</div> : null;
const names = { same: "Unchanged", moved: "Moved", resized: "End changed", slipped: "Source shifted", added: "Added", removed: "Removed", unresolved: "Check timing", fixed: "Fixed" };

function TimingDetails({ before, formats, close }: Comparison & { close: () => void }) {
  const project = useProject();
  const [active, setActive] = useState(() => formats.find((f) => f.errors.length) ?? formats.find((f) => f.changed) ?? formats[0]!);
  const [preview, setPreview] = useState<TimingChange>();
  const { lockedViolations } = useMemo(() => auditShotEdits(before, project), [before, project]);
  const repairs = useMemo(() => active.errors.length ? sectionRepairs(project, active.id) : [], [active, project]);
  const rows = [
    ...active.shots.map((item) => ({ item, type: item.picture ? "Shot" : "Layer" })),
    ...active.cues.map((item) => ({ item, type: "Music" })),
    ...active.sfx.map((item) => ({ item, type: "SFX" })),
  ];
  const changed = rows.filter(({ item }) => item.kind !== "same");
  const same = rows.filter(({ item }) => item.kind === "same");
  const violations = active.shots.filter((s) => lockedViolations.includes(s.id));
  const locked = active.shots.filter((s) => s.locked && s.kind !== "same" && !lockedViolations.includes(s.id)).length;

  const jump = (item: TimingChange, type: string) => {
    const { format } = getState();
    const output = project.formats.find((f) => f.id === active.id);
    const start = item.after?.start;
    if (start == null || !output) return;
    const t = item.kind === "resized" && item.after?.end != null ? Math.max(start, item.after.end - 1 / output.fps) : start;
    close();
    actions.setMode("edit");
    if (format !== output.id) actions.setFormat(output.id);
    actions.select(type === "SFX" ? undefined : { kind: type === "Music" ? "cue" : "shot", id: item.id }, [], { inspect: false });
    requestAnimationFrame(() => {
      if (getState().project === project && getState().format === output.id) actions.seek(t);
    });
  };

  function table(items: typeof rows) {
    return (
      <table>
        <thead><tr><th>Item</th><th>Change</th><th>Before</th><th>Now</th><th>Frames</th></tr></thead>
        <tbody>{items.map(({ item, type }) => (
          <Fragment key={type + "/" + item.id}>
            <tr>
              <td>
                <span className="dim small">{type} </span>
                {item.locked && <span title="Shot or track locked before or after this turn"><Icon name="lock" size={11} /> </span>}
                {item.after?.start != null
                  ? <button className="link" title={`Go to ${item.id} in ${active.label}`} onClick={() => jump(item, type)}>{item.label}</button>
                  : item.label}
              </td>
              <td className={item.kind === "unresolved" ? "warn" : ""}>{names[item.kind]}</td>
              <td className="mono dim">{range(item.before)}{sourceTime(item.before, item.after)}</td>
              <td className="mono">{range(item.after)}{sourceTime(item.after, item.before)}</td>
              <td>
                {!active.needsSceneEvents && (item.before?.start != null || item.after?.start != null) &&
                  <button className="small" aria-expanded={preview === item} aria-label={`Compare frames for ${item.label}`} onClick={() => setPreview(preview === item ? undefined : item)}>
                    {preview === item ? "Hide" : "Compare"}
                  </button>}
              </td>
            </tr>
            {preview === item && <tr><td colSpan={5}><TimingFrames before={before} format={active} row={item} /></td></tr>}
          </Fragment>
        ))}</tbody>
      </table>
    );
  }
  return (
    <>
      <div className="timing-formats">
        {formats.map((f) => (
          <button key={f.id} aria-pressed={f === active} onClick={() => { setActive(f); setPreview(undefined); }}>
            <strong>{f.label}</strong>
            <span className="mono">
              {f.formatChange !== "added" && f.beforeDuration !== f.afterDuration && <>{seconds(f.beforeDuration)} → </>}
              {f.formatChange === "removed" ? "—" : seconds(f.afterDuration)}
            </span>
            <span className={f.errors.length || f.needsSceneEvents ? "warn" : !f.changed ? "good" : ""}>{describeTiming(f)}</span>
          </button>
        ))}
      </div>
      {active.needsSceneEvents && <div className="warn">Open the main preview to check this format. Its timing depends on scene events that only run in the player.</div>}
      {active.errors.map((e) => (
        <details className="warn" key={e.message}><summary>{e.message} ({e.where.length})</summary>{e.where.join(" · ")}</details>
      ))}
      {repairs.map((repair) => <SectionRepair key={active.id + repair.missing} format={active.id} {...repair} />)}
      {violations.length > 0 && <div className="warn">Edited or removed while locked · {violations.map((s) => s.label).join(", ")}</div>}
      {locked > 0 && <div className="timing-lock"><Icon name="lock" size={12} /> Timing changed on {locked} locked {locked === 1 ? "shot" : "shots"}. A lock still lets a shot follow its anchor.</div>}
      {changed.length > 0 && table(changed)}
      {same.length > 0 && (
        <details key={active.id}>
          <summary>{same.length} {same.length === 1 ? "item" : "items"} with unchanged timing</summary>
          {table(same)}
        </details>
      )}
    </>
  );
}

function SectionRepair({ missing, options, format }: ReturnType<typeof sectionRepairs>[number] & { format: string }) {
  const [id, setId] = useState("");
  const choice = options.find((o) => o.id === id);
  const apply = () => {
    const project = getState().project;
    if (!project || !choice) return;
    const fixed = repairSection(project, format, missing, choice.id);
    if (fixed !== project) actions.edit((draft) => Object.assign(draft, fixed));
  };
  return (
    <div className="timing-repair">
      <label>Replace “{missing}” across this cut{" "}
        <select value={id} onChange={(e) => setId(e.target.value)}>
          <option value="">Choose a music section…</option>
          {options.map((o) => <option key={o.id} value={o.id}>{o.label} · {o.id}</option>)}
        </select>
      </label>
      <button disabled={!choice} onClick={apply}>{choice ? `Update ${choice.count} anchor${choice.count === 1 ? "" : "s"}` : "Update anchors"}</button>
    </div>
  );
}
