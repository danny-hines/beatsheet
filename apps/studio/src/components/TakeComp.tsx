/**
 * DAW-style Take Comping & Mining drawer: stack a shot's video takes, run visual cut detection on multi-shot chunks,
 * pick sub-ranges `[from, to]` from any take, and comp them seamlessly onto the timeline with full Undo support.
 */
import { compTakes, formatTime, type Asset, type Shot, type TakeSlice } from "@beatsheet/schema";
import { useState } from "react";
import { proxyUrl } from "../lib";
import { actions, useStore, useTimeline } from "../store";

export function TakeComp({ shot, clips, onClose }: { shot: Shot; clips: Asset[]; onClose: () => void }) {
  const projectId = useStore((s) => s.projectId)!;
  const tl = useTimeline();
  const [slices, setSlices] = useState<TakeSlice[]>(() =>
    clips.length
      ? [{ take: clips[0]!.id, from: 0, to: Math.max(0.5, Math.round((clips[0]!.duration ?? 4) * 10) / 10), label: "" }]
      : [],
  );
  const [splitting, setSplitting] = useState<string>("");
  const [error, setError] = useState("");
  const [said, setSaid] = useState("");

  const totalDur = slices.reduce((sum, s) => sum + Math.max(0, s.to - s.from), 0);

  const update = (i: number, patch: Partial<TakeSlice>) =>
    setSlices((prev) => prev.map((s, idx) => (idx === i ? { ...s, ...patch } : s)));

  const move = (i: number, delta: -1 | 1) =>
    setSlices((prev) => {
      const j = i + delta;
      if (j < 0 || j >= prev.length) return prev;
      const next = [...prev];
      const [item] = next.splice(i, 1);
      next.splice(j, 0, item!);
      return next;
    });

  const addSlice = (takeId?: string, from = 0, to?: number, label?: string) => {
    const pick = clips.find((c) => c.id === takeId) ?? clips[0];
    if (!pick) return;
    const end = to ?? Math.max(0.5, Math.round((pick.duration ?? 4) * 10) / 10);
    setSlices((prev) => [...prev, { take: pick.id, from, to: end, ...(label ? { label } : {}) }]);
  };

  const splitCuts = async (clip: Asset) => {
    setError("");
    setSaid("");
    setSplitting(clip.id);
    try {
      const res = await fetch(`/api/projects/${projectId}/split-cuts`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ asset: clip.id }),
      });
      const j = (await res.json()) as { moments?: { id: string; t: number; end?: number; label?: string }[]; error?: string };
      if (!res.ok) throw new Error(j.error ?? `${res.status}`);
      await actions.reload();
      const shots = (j.moments ?? []).filter((m) => m.end !== undefined && m.end > m.t + 0.1);
      if (shots.length > 1) {
        setSlices(shots.map((m) => ({ take: clip.id, from: m.t, to: m.end!, label: m.label })));
        setSaid(`Found ${shots.length} visual cuts in ${clip.label ?? clip.id} — loaded as comp slices below.`);
      } else {
        setSaid(`No internal cuts detected in ${clip.label ?? clip.id}; adjust In/Out manually.`);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSplitting("");
    }
  };

  const applyComp = () => {
    setError("");
    const valid = slices.filter((s) => s.to > s.from + 0.05);
    if (!valid.length) return setError("Add at least one slice where Out > In.");
    let created: string[] | undefined;
    actions.edit((d) => {
      created = compTakes(d, tl, shot.id, valid);
    });
    if (!created?.length) {
      setError("Couldn't comp this shot — check that it's a generated shot and not locked.");
      return;
    }
    onClose();
  };

  return (
    <section className="change-clip" style={{ marginTop: 10 }}>
      <div className="make-row">
        <h4>
          Comp / mine takes <span className="dim small">DAW-style slice assembly · {slices.length} slices ({formatTime(totalDur)})</span>
        </h4>
        <span className="spacer" />
        <button type="button" className="link small" onClick={onClose}>
          Close
        </button>
      </div>
      <div className="make-row small" style={{ flexWrap: "wrap", gap: 8, margin: "6px 0" }}>
        {clips.map((c, idx) => (
          <div key={c.id} style={{ flex: "1 1 180px", maxWidth: 260 }}>
            <video controls src={proxyUrl(projectId, c.id)} style={{ width: "100%", maxHeight: 110, borderRadius: 6, background: "#000" }} />
            <div className="make-row small" style={{ marginTop: 3 }}>
              <span className="dim" style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                Take {idx + 1} · {c.duration ? `${c.duration.toFixed(1)}s` : c.id}
              </span>
              <span className="spacer" />
              {(c.duration ?? 0) >= 6 && (
                <button type="button" className="link small" disabled={splitting === c.id} onClick={() => void splitCuts(c)}>
                  {splitting === c.id ? "Splitting…" : "Split cuts"}
                </button>
              )}
              <button type="button" className="link small" onClick={() => addSlice(c.id)}>
                + Slice
              </button>
            </div>
          </div>
        ))}
      </div>

      <div className="restore-form">
        {slices.map((sl, i) => (
          <div key={i} className="make-row small">
            <span className="dim mono">{i + 1}.</span>
            <select value={sl.take} onChange={(e) => update(i, { take: e.target.value })} aria-label={`Slice ${i + 1} take`}>
              {clips.map((c, idx) => (
                <option key={c.id} value={c.id}>
                  Take {idx + 1} ({c.duration ? `${c.duration.toFixed(1)}s` : c.id})
                </option>
              ))}
            </select>
            <input
              type="number"
              step="0.1"
              min="0"
              style={{ width: 58 }}
              value={sl.from}
              onChange={(e) => update(i, { from: Number(e.target.value) })}
              aria-label={`Slice ${i + 1} in`}
            />
            <span>–</span>
            <input
              type="number"
              step="0.1"
              min="0.1"
              style={{ width: 58 }}
              value={sl.to}
              onChange={(e) => update(i, { to: Number(e.target.value) })}
              aria-label={`Slice ${i + 1} out`}
            />
            <input
              type="text"
              style={{ flex: 1 }}
              value={sl.label ?? ""}
              placeholder="Optional slice label"
              onChange={(e) => update(i, { label: e.target.value || undefined })}
            />
            <button type="button" className="link small" disabled={i === 0} onClick={() => move(i, -1)} title="Move up">
              ↑
            </button>
            <button type="button" className="link small" disabled={i === slices.length - 1} onClick={() => move(i, 1)} title="Move down">
              ↓
            </button>
            {slices.length > 1 && (
              <button type="button" className="link danger small" onClick={() => setSlices((prev) => prev.filter((_, idx) => idx !== i))} title="Remove slice">
                ×
              </button>
            )}
          </div>
        ))}
        <div className="make-row small">
          <button type="button" className="link small" onClick={() => addSlice()}>
            + Add slice
          </button>
          <span className="spacer" />
          <button type="button" className="primary" onClick={applyComp}>
            Split &amp; comp onto timeline ({formatTime(totalDur)})
          </button>
        </div>
        {said && <p className="small good">{said}</p>}
        {error && <p className="warn small">{error}</p>}
      </div>
    </section>
  );
}
