import type { LtxOpts, LtxPlan } from "@beatsheet/engine";
import type { Asset } from "@beatsheet/schema";
import { useEffect, useRef, useState } from "react";
import { runJob } from "../lib";
import { actions, useProject, useStore } from "../store";

type Quote = LtxPlan & { quote: string; connected: boolean };
const message = (err: unknown) => err instanceof Error ? err.message : String(err);

/** A local price preview. Only the price-labelled button can send footage to fal. */
export function LtxClip({ a, t }: { a: Asset; t: number }) {
  const id = useStore((s) => s.projectId)!;
  const project = useProject();
  const source = useStore((s) => s.source?.asset === a.id ? s.source : undefined);
  const [open, setOpen] = useState(false);
  const [mode, setMode] = useState<LtxOpts["mode"]>("reframe");
  const [resolution, setResolution] = useState("720p");
  const [aspect, setAspect] = useState("9:16");
  const [anchor, setAnchor] = useState("center");
  const [image, setImage] = useState("");
  const [time, setTime] = useState("0");
  const [prompt, setPrompt] = useState("");
  const [preview, setPreview] = useState<{ request: string; plan?: Quote; error?: string }>();
  const [progress, setProgress] = useState<number | null>(null);
  const running = useRef(false);
  const [error, setError] = useState("");
  const [made, setMade] = useState("");
  const url = `/api/projects/${id}/ltx`;
  const from = source?.in ?? 0;
  const to = source?.out ?? Math.min(a.duration ?? 0, from + 5);
  const edit = mode === "shot-edit";
  const ready = open && (!edit || !!(image && prompt.trim() && time));
  const request = JSON.stringify({
    asset: a.id, mode, resolution, from, to,
    ...(edit ? { prompt: prompt.trim(), keyframes: [{ asset: image, time: Number(time) }] } : { aspect, anchor }),
  });
  const current = ready && preview?.request === request ? preview : undefined;
  const plan = current?.plan;
  const price = plan && "$" + plan.usd.toFixed(3).replace(/(\.\d\d)0$/, "$1");

  useEffect(() => {
    if (!ready) return;
    const controller = new AbortController();
    const timer = setTimeout(async () => {
      try {
        const res = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: request, signal: controller.signal });
        const body = await res.json();
        if (!res.ok) throw new Error(body.error ?? "Could not preview this edit.");
        if (!controller.signal.aborted) setPreview({ request, plan: body });
      } catch (err) {
        if (!controller.signal.aborted) setPreview({ request, error: message(err) });
      }
    }, 200);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [url, ready, request]);

  const go = async () => {
    if (!plan?.connected || running.current) return;
    running.current = true;
    setProgress(0);
    setError("");
    setMade("");
    try {
      await actions.flushSave();
      const result = await runJob(url, { ...JSON.parse(request), quote: plan.quote, preview: false }, setProgress);
      await actions.reload();
      setMade(result ?? "");
      setOpen(false);
    } catch (err) {
      setError(message(err));
    } finally {
      running.current = false;
      setProgress(null);
    }
  };

  return (
    <div className="change-clip">
      <h4>LTX 2.5 <span className="dim small">fal · new clip version</span></h4>
      {!open ? (
        <button className="link small" onClick={() => { setTime(String(from)); setOpen(true); setPreview(undefined); setError(""); }}>Reframe or edit from a still…</button>
      ) : progress !== null ? (
        <>
          <span className="small" role="status">Making a new version…</span>
          <div className="progress thin"><div style={{ width: `${progress * 100}%` }} /></div>
        </>
      ) : (
        <div className="restore-form">
          <div className="make-row">
            <div className="segmented" role="group" aria-label="LTX edit">
              <button className={!edit ? "on" : ""} onClick={() => setMode("reframe")}>Reframe</button>
              <button className={edit ? "on" : ""} onClick={() => setMode("shot-edit")}>Shot Edit</button>
            </div>
            <select aria-label="Resolution" value={resolution} onChange={(e) => setResolution(e.target.value)}>
              <option>720p</option><option>1080p</option>
            </select>
          </div>
          <p className="small dim">{from.toFixed(2)}s – {to.toFixed(2)}s · Set In and Out on the clip above to change this range.</p>
          {edit ? (
            <>
              <select aria-label="Edited still" value={image} onChange={(e) => setImage(e.target.value)}>
                <option value="">Choose an edited still…</option>
                {project.assets.filter((x) => x.kind === "image" && !x.cutout).map((x) => <option key={x.id} value={x.id}>{x.label ?? x.id}</option>)}
              </select>
              <div className="make-row small">
                Still at
                <input aria-label="Still time in source seconds" className="seconds" type="number" min={from} max={to} step="any" value={time} onChange={(e) => setTime(e.target.value)} /> s
                <button className="link small" onClick={() => setTime(t.toFixed(4))}>Use playhead</button>
              </div>
              <textarea aria-label="Describe the edit" rows={2} value={prompt} placeholder="What changed in this still?" onChange={(e) => setPrompt(e.target.value)} />
            </>
          ) : (
            <div className="make-row">
              <select aria-label="Output aspect ratio" value={aspect} onChange={(e) => setAspect(e.target.value)}>
                {["9:16", "4:5", "1:1", "5:4", "16:9"].map((x) => <option key={x}>{x}</option>)}
              </select>
              <select aria-label="Source position" value={anchor} onChange={(e) => setAnchor(e.target.value)}>
                {["center", "top", "bottom", "left", "right", "top_left", "top_right", "bottom_left", "bottom_right"].map((x) =>
                  <option key={x} value={x}>{x.replace("_", " ")}</option>)}
              </select>
            </div>
          )}
          {plan && <p className="small dim">{plan.output.width}×{plan.output.height} · {plan.frames} frames at {plan.fps} fps · about {price}. Saves a separate version with the clip’s sound.</p>}
          {plan && !plan.connected && <p className="warn small">Connect fal in Settings → Media services.</p>}
          {current?.error && <p className="warn small">{current.error}</p>}
          <div className="make-row">
            <button className="primary" disabled={!plan?.connected} onClick={() => void go()}>{plan ? `Make version · ${price}` : ready && !current ? "Checking price…" : "Make version"}</button>
            <button className="link small" onClick={() => { setOpen(false); setError(""); }}>Cancel</button>
          </div>
        </div>
      )}
      {made && <button className="link small" onClick={() => actions.select({ kind: "asset", id: made })}>View new version</button>}
      {error && <p className="warn small">{error}</p>}
    </div>
  );
}
