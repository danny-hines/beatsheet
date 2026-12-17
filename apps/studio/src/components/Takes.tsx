/**
 * A placeholder or generated shot's takes, and making more: stills first (a board for the shot, cents each), then a
 * rough clip from the chosen board, then a final once the cut holds. The models come from the catalog, checked
 * against this shot and the services set up, and the ones that can't make it say why rather than being hidden. The
 * button says what a batch will cost.
 */
import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import type { MakeAsk, MakeJob } from "@beatsheet/engine";
import { aspectOf, blockoutDuration, cameraOfTake, CATALOG, castOf, commercialWords, draftOf, lintPrompt, removeShotTake, resolveTimeline, showTake, type Asset, type Choices, type Fit, type FitOk, type MakeOp, type Quality, type Shot } from "@beatsheet/schema";
import { useDismissedJobs } from "../dismissedJobs";
import { hideBroken, posterUrl, proxyUrl, round2 } from "../lib";
import { unknownCastMentions } from "../mentions";
import { actions, useProject, useStore } from "../store";
import { blockoutCuts, BlockoutPlayer, useBlockout, type BlockoutPick } from "./Blockout";
import { MentionTextField } from "./MentionField";
import { EnlargeIcon, Viewer } from "./Viewer";
import { Icon } from "./Icon";

const isOpen = (j: MakeJob) => j.status === "queued" || j.status === "running";
export const money = (usd?: number) => (usd === undefined ? "" : `~$${usd.toFixed(2)}`);
/** A catalog model by name, from its id or (as older takes recorded it) one of its endpoints. */
export const modelLabel = (id: string) => (CATALOG.find((c) => c.id === id) ?? CATALOG.find((c) => c.routes.some((r) => Object.values(r.endpoints).includes(id))))?.label ?? id;
/** The model a picture was made with, by name, when it was made. Prefers the catalog model id recorded in params. */
export const madeWith = (a: Asset | undefined) => {
  if (a?.provenance?.source !== "generated") return undefined;
  const id = (typeof a.provenance.params?.model === "string" ? a.provenance.params.model : undefined) ?? a.provenance.model;
  return id ? modelLabel(id) : undefined;
};
/** What it costs where it runs: a plan's allowance, or the person's own graphics card, rather than money. */
export const cost = (f: { usd?: number; route?: string }) => (f.route === "comfy" ? "on your graphics card" : f.usd === 0 ? "on your plan" : money(f.usd));
const wait = (s?: number) => (s === undefined ? "" : s < 90 ? `~${Math.max(10, Math.round(s / 10) * 10)}s` : `~${Math.round(s / 60)} min`);
/**
 * A model, where it runs when it runs in more than one place, what it costs and how long it takes, and when what it
 * makes there isn't free to use commercially, that; or why it can't.
 */
export const fitLabel = (f: Fit, where = false) => {
  if (!f.ok) return `${f.label}: ${f.why.reason}`;
  const place = (where || !!f.also?.length) && f.where;
  // "ChatGPT plan" already says it's on the plan.
  return [f.label, place, !(place && f.usd === 0) && cost(f), wait(f.wait), f.commercial && commercialWords(f.commercial)].filter(Boolean).join(" · ");
};

/** Include the quoted Muse Code route on submission, even for Auto. Losing access must not turn it into a paid API job. */
export const pickOf = (value: string, quote?: FitOk): { model?: string; via?: string } => {
  const [model, via] = value.split("@");
  if (!via && quote?.route === "muse-code" && (!model || model === quote.model)) return { model: quote.model, via: quote.route };
  if (!model) return {};
  return { model, ...(via ? { via } : {}) };
};
/** An explicit subscription pick stays selected across subsequent fit checks. */
const modelPick = (fit: FitOk) => fit.route === "muse-code" ? `${fit.model}@${fit.route}` : fit.model;
/** A ready model in each connected place it can run. */
const placesOf = (f: FitOk): FitOk[] => [f, ...(f.also ?? []).map((o) => ({ ...f, route: o.route, where: o.where, usd: o.usd, commercial: o.commercial, note: o.note, manualOnly: o.manualOnly, also: undefined }))];
/** The fit for a pick (Auto when there's none), or nothing when that model can't make this now. */
export function fitOf(choices: Choices | undefined, value: string): FitOk | undefined {
  if (!choices || !value) return choices?.auto;
  const { model, via } = pickOf(value);
  const f = choices.ready.find((x) => x.model === model);
  return f && (via ? placesOf(f).find((x) => x.route === via) : f);
}
/** The pick for the model that made a take, in the place it made it, when it can make this now; else Auto. */
const pickOfTake = (choices: Choices | undefined, a: Asset | undefined): string => {
  const f = choices?.ready.find((x) => x.model === a?.provenance?.params?.model);
  if (!f) return "";
  return f.also?.length ? `${f.model}@${(placesOf(f).find((x) => x.route === a?.provenance?.provider) ?? f).route}` : f.model;
};

/**
 * The project's jobs that `match` (a shot's, a sheet's), asked for again every couple of seconds while any is going;
 * finished takes arrive with the project. `make` starts more (several requests at once start all or none), and says
 * why when it can't.
 */
export function useMake(match: (j: MakeJob) => boolean, key: string) {
  const projectId = useStore((s) => s.projectId)!;
  const [jobs, setJobs] = useState<MakeJob[]>([]);
  const [error, setError] = useState("");
  const [sending, setSending] = useState(false);
  // `key` names what `match` matches; the function itself is new each render.
  const refresh = useCallback(async () => {
    const r = await fetch(`/api/projects/${projectId}/jobs`).catch(() => undefined);
    if (r?.ok) setJobs(((await r.json()) as MakeJob[]).filter(match));
  }, [projectId, key]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => void refresh(), [refresh]);
  const going = jobs.filter(isOpen);
  useEffect(() => {
    if (!going.length) return;
    const t = setInterval(() => void refresh(), 2000);
    return () => clearInterval(t);
  }, [going.length, refresh]);
  const make = async (ask: MakeAsk | MakeAsk[]) => {
    setError("");
    setSending(true);
    try {
      await actions.flushSave();
      const body = Array.isArray(ask) ? { asks: ask } : ask;
      const res = await fetch(`/api/projects/${projectId}/make`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
      const j = (await res.json()) as { jobs?: MakeJob[]; error?: string };
      if (!res.ok || !j.jobs) throw new Error(j.error ?? `${res.status}`);
      setJobs((prev) => [...prev, ...j.jobs!]);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setSending(false);
    }
  };
  const { isDismissed, dismiss } = useDismissedJobs(projectId);
  const hourAgo = new Date(Date.now() - 3600_000).toISOString();
  const failed = jobs.filter((j) => j.status === "failed" && j.updatedAt >= hourAgo && !isDismissed(j)).at(-1);
  // A failed take the service had made is fetched again for nothing; one it never made is asked for again.
  const retry = async (job: MakeJob) => {
    await fetch(`/api/projects/${projectId}/jobs/retry`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ids: [job.id] }) });
    await refresh();
  };
  return { going, make, sending, error, failed, retry, dismiss };
}

/** A failed take or sheet: why, trying it again (free when the service had made it), and dismissing it. */
export function Failed({ job, what, retry, dismiss }: { job: MakeJob; what: string; retry: (j: MakeJob) => void; dismiss?: (j: MakeJob) => void }) {
  return (
    <p className="warn small">
      {what} didn't come: {job.error}{" "}
      <button className="link small" onClick={() => retry(job)} title={job.charged ? "Fetch the existing result again" : job.route === "muse-code" ? "Use the Muse Code allowance for another attempt" : "Ask for it again"}>
        Try again{job.charged ? "" : ` · ${cost(job)}`}
      </button>
      {dismiss && (
        <>
          {" · "}
          <button className="link small" onClick={() => dismiss(job)} title="Dismiss this error">
            Dismiss
          </button>
        </>
      )}
    </p>
  );
}

/**
 * Which models could make something, from the engine, asked again when what's asked changes and when the project is
 * saved (the engine reads the saved file: a cast member just made, a prompt just edited). Says why when it can't.
 */
export function useChoices(query: Record<string, string | number | undefined>) {
  const projectId = useStore((s) => s.projectId)!;
  const version = useStore((s) => s.version);
  const [choices, setChoices] = useState<Choices>();
  const [absent, setAbsent] = useState<string[]>([]);
  const [problem, setProblem] = useState("");
  const q = new URLSearchParams(Object.entries(query).flatMap(([k, v]) => (v === undefined || v === "" ? [] : [[k, String(v)]]))).toString();
  useEffect(() => {
    let live = true;
    fetch(`/api/projects/${projectId}/make?${q}`)
      .then((r) => r.json() as Promise<{ choices?: Choices; req?: { absent?: string[] }; error?: string }>)
      .then((j) => {
        if (!live) return;
        setProblem(j.choices ? "" : (j.error ?? "Couldn't list the models"));
        if (j.choices) setChoices(j.choices);
        setAbsent(j.req?.absent ?? []);
      })
      .catch((e: unknown) => live && setProblem(e instanceof Error ? e.message : String(e)));
    return () => void (live = false);
  }, [projectId, q, version]);
  return { choices, problem, absent };
}

/** Makes a take the one a shot shows (trimmed to the shot's length, when that's known). */
export const pickTake = (shotId: string, id: string, length?: number) =>
  actions.edit((d) => {
    const s = d.shots.find((x) => x.id === shotId)!;
    const take = d.assets.find((a) => a.id === id);
    if (s.content.kind === "generated" && take) s.content = showTake(s.content, take, d.assets, length);
  });

/** Removes a take from a shot (and prunes its generated asset when nothing else references it). Undo brings it back. */
export const removeTake = (cutId: string | undefined, shotId: string, id: string, length?: number) => {
  if (!cutId) return;
  actions.editFile((d) => void removeShotTake(d, cutId, shotId, id, length));
};

/**
 * A shot's takes and the making of more. In Make the shot's own page shows the takes large, so there it's only the
 * making (`strip` false): the prompt, what kind of take, the model and the button. The page also plays the blockout
 * a take would keep the camera of, large beside the take, so it's told which one is picked (`onCamera`).
 */
export function Takes({ shot, seconds, strip = true, onCamera }: { shot: Shot; seconds?: number; strip?: boolean; onCamera?: (pick: BlockoutPick | undefined) => void }) {
  const projectId = useStore((s) => s.projectId)!;
  const cutId = useStore((s) => s.cutId);
  const p = useProject();
  const c = shot.content as Extract<Shot["content"], { kind: "placeholder" | "generated" }>;
  const takes = c.kind === "generated" ? (c.takes ?? []) : [];
  const shown = takes.map((id) => p.assets.find((x) => x.id === id)).filter((a): a is Asset => !!a);
  const [large, setLarge] = useState<number>();
  const showing = c.kind === "generated" && c.take ? p.assets.find((a) => a.id === c.take) : undefined;
  // The still a clip starts from: the one showing, or the one the clip showing was made from.
  const board = showing?.kind === "image" ? showing.id : c.kind === "generated" ? c.start : undefined;
  const format = p.formats[0]!;

  // The camera its takes kept: what the shot says, its shot-owned blockout, or what the take it shows was asked to keep.
  const hasShotBlockout = !!shot.blockout?.beats.length;
  const lastCamera =
    c.kind === "generated"
      ? (c.camera ?? cameraOfTake(showing) ?? (hasShotBlockout ? { blockout: true as const, ...(shot.blockout?.mode ? { mode: shot.blockout.mode } : {}) } : undefined))
      : hasShotBlockout
        ? { blockout: true as const, ...(shot.blockout?.mode ? { mode: shot.blockout.mode } : {}) }
        : undefined;
  const [op, setOp] = useState<MakeOp>(board || lastCamera ? "video" : "image");
  // A still is told what's in the frame and a clip what moves. A clip has the still's words until it has its own.
  const prompt = c.kind === "placeholder" ? c.description : ((op === "video" ? c.clipPrompt : undefined) ?? c.prompt);
  const stillsWords = op === "video" && showing?.kind === "image" && c.kind === "generated" && !c.clipPrompt;
  const [quality, setQuality] = useState<Quality>("rough");
  const [finalizeDraft, setFinalizeDraft] = useState(true);
  const [fromBoard, setFromBoard] = useState(true);
  const [toEnd, setToEnd] = useState(true);
  const [picked, setModel] = useState<string>();
  const [count, setCount] = useState(2);
  // A clip can copy the movement in a stretch of another (SCAIL-2): the one the shot's takes followed, until changed.
  const clips = p.assets.filter((a) => a.kind === "video" && !a.cutout && !a.version && a.provenance?.source !== "generated");
  const [follow, setFollow] = useState<{ asset: string; from: number; to?: number } | undefined>(c.kind === "generated" ? c.drive : undefined);
  // Who the prompt names: the cast it'll be given, and any @name that isn't in the cast.
  const named = castOf(prompt, p.cast, c.kind === "generated" ? c.cast : undefined).filter((u) => u.member.kind !== "style");
  // A clip can say the lines heard while the shot plays (lip-sync): the ones its characters say, else all of them. The
  // chosen still is made to talk, or the mouths in the clip showing are changed.
  const heard = useMemo(() => {
    const voiced = p.voice?.lines ?? [];
    if (!voiced.length) return [];
    const tl = resolveTimeline(p, p.formats[0]!.id);
    const r = tl.shots.find((s) => s.id === shot.id);
    const all = r ? tl.lines.filter((l) => l.end > r.start + 1e-6 && l.start < r.end - 1e-6) : [];
    const theirs = all.filter((l) => named.some((u) => u.member.kind === "character" && u.member.id === voiced.find((v) => v.id === l.id)?.speaker));
    return (theirs.length ? theirs : all).map((l) => ({ ...l, voiced: !!voiced.find((v) => v.id === l.id)?.file }));
  }, [p, shot.id, named.map((u) => u.id).join()]); // eslint-disable-line react-hooks/exhaustive-deps
  const [say, setSay] = useState(c.kind === "generated" && !!c.speech);
  // A clip can keep the camera of a blockout (another cut that draws the move): the one its takes kept, until changed.
  const doc = useStore((s) => s.doc);
  const blockouts = useMemo(() => blockoutCuts(doc, cutId), [doc, cutId]);
  const [cam, setCam] = useState(lastCamera);
  const [dub, setDub] = useState(showing?.kind === "video");
  const speaking = op === "video" && say && heard.length > 0;
  const changing = speaking && dub && showing?.kind === "video";
  const keeping = op === "video" && !speaking && !follow ? cam : undefined;
  // A board alongside a camera, video or audio guide is a reference in both the quote
  // and the submission. Muse Video on fal reserves its start frame for a single picture.
  const guided = !speaking && !follow && (keeping || (c.kind === "generated" && (c.videoRefs?.length || c.audioRefs?.length)));
  const picture = op === "video" && fromBoard && !changing ? board : undefined;
  const start = guided ? undefined : picture;
  const guide = guided ? picture : undefined;
  const shotBlockout = keeping && "blockout" in keeping && hasShotBlockout ? keeping : undefined;
  const blockout = keeping && "cut" in keeping ? keeping : undefined;
  const blockoutPick: BlockoutPick | undefined = shotBlockout
    ? { blockout: true, shot: shot.id, cut: cutId, mode: shotBlockout.mode }
    : blockout;
  const shape = aspectOf(format.width, format.height);
  const stretch = useBlockout(blockoutPick, shape);
  useEffect(
    () => onCamera?.(blockoutPick),
    [shotBlockout?.mode, blockout?.cut, blockout?.shots?.join(), shot.id, hasShotBlockout], // eslint-disable-line react-hooks/exhaustive-deps
  );
  const endFrame = start && !speaking && !follow && !keeping && c.kind === "generated" ? c.end : undefined;
  const end = endFrame && toEnd ? endFrame : undefined;
  const length = seconds && Number.isFinite(seconds) ? round2(seconds) : undefined;
  const drive = op === "video" ? (follow && !speaking ? { drive: follow.asset, from: follow.from, to: follow.to } : { drive: "none" }) : {};
  const lipsync = op === "video" ? (speaking ? { speech: "lines", ...(changing ? { clip: "take" } : {}) } : { speech: "none" }) : {};
  // Shot-owned blockout ("blockout"), legacy cut blockout, or clip camera stretch.
  const camera =
    op === "video"
      ? keeping
        ? "blockout" in keeping
          ? { camera: "blockout", ...(keeping.mode ? { cameraMode: keeping.mode } : {}) }
          : "cut" in keeping
            ? { camera: keeping.cut, cameraShots: keeping.shots?.join(","), ...(keeping.mode ? { cameraMode: keeping.mode } : {}) }
            : {}
        : { camera: "none" }
      : {};
  const showingDraft = showing && showing.provenance?.params?.quality !== "final" ? draftOf(showing, CATALOG) : undefined;
  const finalizing = op === "video" && quality === "final" && !!showingDraft?.ok && finalizeDraft;
  const { going, make, sending, error, failed, retry, dismiss } = useMake((j) => j.shot === shot.id && (!j.cut || j.cut === cutId), `${shot.id}:${cutId}`);
  const { choices, problem, absent } = useChoices(
    finalizing
      ? { op: "video", shot: shot.id, cut: cutId, count: 1, quality: "final", fromDraft: showing!.id }
      : { op, shot: shot.id, cut: cutId, count, seconds: length, start, refs: guide, end: op === "video" ? (end ?? "none") : undefined, quality: op === "video" ? quality : undefined, ...drive, ...lipsync, ...camera },
  );
  // Another take comes from the model that made the one showing (or the last of its kind), until another is picked.
  const model = finalizing ? "" : (picked ?? pickOfTake(choices, [showing, ...[...shown].reverse()].find((a) => a?.kind === op)));
  const chosen = fitOf(choices, model);
  // A model picked for stills can't make video, and the other way round.
  useEffect(() => {
    if (!picked || !choices || fitOf(choices, picked)) return;
    const { model, via } = pickOf(picked);
    if (via === "muse-code" && CATALOG.find((m) => m.id === model)?.ops.includes(op)) return;
    setModel(undefined);
  }, [choices, picked, op]);
  const style = p.look?.style ? p.cast?.find((m) => m.id === p.look!.style && m.kind === "style") : undefined;
  const unknown = unknownCastMentions(prompt, p.cast);
  const chosenModel = chosen ? CATALOG.find((m) => m.id === chosen.model) : undefined;
  const promptLint = useMemo(
    () =>
      lintPrompt({
        model: chosen?.model ?? "",
        op,
        prompt,
        seconds: length,
        editDepth: op === "image" && showing?.kind === "image" ? (showing.provenance?.editDepth ?? 0) : undefined,
        maxPromptChars: chosenModel?.maxPromptChars,
      }),
    [chosen?.model, chosenModel?.maxPromptChars, op, prompt, length, showing],
  );

  const pick = (id: string) => pickTake(shot.id, id, length);
  const editPrompt = (v: string) =>
    actions.edit((d) => {
      const s = d.shots.find((x) => x.id === shot.id)!;
      if (s.content.kind === "placeholder") s.content.description = v;
      else if (s.content.kind === "generated" && op === "image") s.content.prompt = v;
      else if (s.content.kind === "generated" && v.trim()) s.content.clipPrompt = v;
      else if (s.content.kind === "generated") delete s.content.clipPrompt;
    });
  const what = op === "image" ? (count === 1 ? "still" : "stills") : `${quality} ${count === 1 ? "clip" : "clips"}`;
  const aspect = `${format.width} / ${format.height}`;

  return (
    <div className="takes">
      <h4>
        {strip ? "Takes" : takes.length ? "Make more" : "Make a take"}
        {strip && (
          <button className="link small" onClick={() => actions.setMode("make")} title="This shot in Make: its takes large, side by side">
            Open in Make
          </button>
        )}
      </h4>
      {!strip ? null : takes.length + going.length > 0 ? (
        <div className="take-strip">
          {shown.map((a, i) => (
            <Take
              key={a.id}
              projectId={projectId}
              id={a.id}
              video={a.kind === "video"}
              duration={a.duration}
              final={a.provenance?.params?.quality === "final"}
              on={c.kind === "generated" && c.take === a.id}
              aspect={aspect}
              onPick={() => pick(a.id)}
              onEnlarge={() => setLarge(i)}
              onRemove={() => removeTake(cutId, shot.id, a.id, length)}
            />
          ))}
          {going.map((j) => (
            <div key={j.id} className="take pending" style={{ aspectRatio: aspect }} title={j.op === "image" ? "A still on its way" : "A clip on its way"}>
              {j.position !== undefined ? `${j.position + 1} in line` : "Making…"}
            </div>
          ))}
        </div>
      ) : (
        <p className="dim small">No takes yet. Make a few stills to settle the shot, then a clip from the one you like.</p>
      )}
      {strip && large !== undefined && (
        <Viewer
          projectId={projectId}
          items={shown.map((a) => ({ id: a.id, video: a.kind === "video", caption: [a.id, madeWith(a) && `made with ${madeWith(a)}`].filter(Boolean).join(" · ") }))}
          at={large}
          onClose={() => setLarge(undefined)}
          actions={(item) => (
            <>
              {c.kind === "generated" && c.take === item.id ? (
                <span className="dim small">The one the shot shows</span>
              ) : (
                <button onClick={() => pick(item.id)}>Show this one</button>
              )}
              <button className="danger" onClick={() => removeTake(cutId, shot.id, item.id, length)} title="Remove this take from the shot (Undo brings it back)">
                Remove
              </button>
            </>
          )}
        />
      )}
      <label>
        Prompt
        {chosenModel?.maxPromptChars && (
          <span className={`dim small mono ${prompt.length > chosenModel.maxPromptChars ? "warn" : ""}`} style={{ marginLeft: 8 }}>
            {prompt.length.toLocaleString()} / {chosenModel.maxPromptChars.toLocaleString()} chars
          </span>
        )}
        <MentionTextField multiline value={prompt} placeholder={op === "video" ? "What moves, and how the camera does." : "What's in the shot, and how the camera sees it. Type @ to pick cast and looks"} onCommit={editPrompt} />
      </label>
      {promptLint.length > 0 && (
        <ul className="plain small" style={{ margin: "4px 0" }}>
          {promptLint.map((l) => (
            <li key={l.id} className={l.severity === "error" ? "warn" : "dim"}>
              <strong>{l.severity === "error" ? "Fix:" : "Tip:"}</strong> {l.message}
              {l.detail ? ` ${l.detail}` : ""}
            </li>
          ))}
        </ul>
      )}
      {stillsWords && <p className="dim small">These are the still's words. Say what moves and how the camera does: a clip that repeats its picture barely moves.</p>}
      {(named.length > 0 || unknown.length > 0 || style) && (
        <p className="dim small cast-line">
          {named.length > 0 && (
            <>With {named.map((u) => u.member.name + (u.variant ? ` (${u.variant.id})` : "") + (u.style ? `, ${u.style.name.toLowerCase()}` : "")).join(", ")}. </>
          )}
          {style && <>In the style of {style.name}. </>}
          {unknown.length > 0 && <span className="warn">{unknown.map((id) => `@${id}`).join(", ")} isn't in the cast.</span>}
        </p>
      )}
      <div className="make-row">
        <div className="segmented">
          <button className={op === "image" ? "on" : ""} onClick={() => setOp("image")} title="A board: a still for the shot, cents each">
            Stills
          </button>
          <button className={op === "video" ? "on" : ""} onClick={() => setOp("video")} title="A clip, from the chosen still if there is one">
            Video
          </button>
        </div>
        {op === "video" && (
          <select value={quality} onChange={(e) => setQuality(e.target.value as Quality)} title="A rough to judge the cut, or a final once it holds" aria-label="Quality">
            <option value="rough">Rough</option>
            <option value="final">Final</option>
          </select>
        )}
        {!finalizing && (
          <select value={count} onChange={(e) => setCount(Number(e.target.value))} title="How many takes" aria-label="How many takes">
            {[1, 2, 3, 4].map((n) => (
              <option key={n} value={n}>
                {n}
              </option>
            ))}
          </select>
        )}
        {!finalizing && <ModelPicker choices={choices} model={model} setModel={setModel} />}
      </div>
      {chosen?.model === "muse-video-2" && chosen.route === "openrouter" && chosen.note && <p className="dim small">{chosen.note}</p>}
      {op === "video" && quality === "final" && showingDraft?.ok && (
        <label className="check-row small" title="Re-renders the exact 480p draft at 1080p using its saved provider draft ID — keeps its motion, framing, references and seed">
          <input type="checkbox" checked={finalizeDraft} onChange={(e) => setFinalizeDraft(e.target.checked)} />
          Finalize showing 480p draft at 1080p ({chosen ? `${chosen.label} on ${chosen.where}` : showingDraft.label}
          {showingDraft.daysLeft ? ` · ${showingDraft.daysLeft}d left` : ""})
        </label>
      )}
      {op === "video" && quality === "final" && showingDraft && !showingDraft.ok && <p className="dim small">{showingDraft.reason}</p>}
      {op === "video" && !finalizing && board && !changing && (
        <label className="check-row small">
          <input type="checkbox" checked={fromBoard} onChange={(e) => setFromBoard(e.target.checked)} />
          {guided ? "Give it the chosen still, as a reference" : "Start from the chosen still"}
        </label>
      )}
      {!finalizing && endFrame && (
        <label className="check-row small" title="The clip ends on the frame the shot's clips were made to end on">
          <input type="checkbox" checked={toEnd} onChange={(e) => setToEnd(e.target.checked)} />
          End on the shot's end frame
        </label>
      )}
      {op === "video" && !finalizing && heard.length > 0 && (
        <>
          <label className="check-row small" title="Lip-sync: whoever's in it says the lines heard while the shot plays, in step with the cut's voice">
            <input
              type="checkbox"
              checked={say}
              onChange={(e) => {
                setSay(e.target.checked);
                if (e.target.checked) setFollow(undefined);
                if (e.target.checked) setCam(undefined);
              }}
            />
            Say the lines heard here
          </label>
          {say && (
            <>
              <p className="dim small">
                {heard.map((l) => `“${l.text}”`).join(" ")}
                {heard.some((l) => !l.voiced) && <span className="warn"> Not voiced yet: narrate {heard.filter((l) => !l.voiced).length === 1 ? "it" : "them"} first.</span>}
              </p>
              {showing?.kind === "video" && (
                <select value={dub ? "clip" : "still"} onChange={(e) => setDub(e.target.value === "clip")} aria-label="What says them" title="Change the mouths in the clip the shot shows, keeping how it moves; or make a new clip of the chosen still talking">
                  <option value="clip">Change the mouths in the clip showing</option>
                  <option value="still">Make the chosen still talk</option>
                </select>
              )}
            </>
          )}
        </>
      )}
      {op === "video" && clips.length > 0 && !speaking && (
        <>
          <label className="check-row small" title="The people in the still move as the people in a stretch of a clip do: someone acting the shot out, or the original footage">
            <input
              type="checkbox"
              checked={!!follow}
              onChange={(e) => {
                setFollow(e.target.checked ? { asset: clips[0]!.id, from: 0 } : undefined);
                if (e.target.checked) setSay(false);
                if (e.target.checked) setCam(undefined);
              }}
            />
            Copy the movement in a clip
          </label>
          {follow && (
            <div className="make-row small">
              <select value={follow.asset} onChange={(e) => setFollow({ asset: e.target.value, from: 0 })} aria-label="The clip to follow">
                {clips.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.label ?? a.id}
                  </option>
                ))}
              </select>
              <span>from</span>
              <Seconds value={follow.from} onCommit={(from) => setFollow({ ...follow, from: from ?? 0 })} label="Second of the clip to start at" />
              <span>to</span>
              <Seconds value={follow.to} placeholder={length ? String(round2(follow.from + length)) : "end"} onCommit={(to) => setFollow({ ...follow, to })} label="Second of the clip to stop at" />
            </div>
          )}
        </>
      )}
      {op === "video" && (hasShotBlockout || blockouts.length > 0 || !!cam) && !speaking && !follow && (
        <>
          <label className="check-row small" title="The take keeps the camera of this shot's 3D blockout (or a legacy blockout cut): its move, framing, timing and cuts">
            <input
              type="checkbox"
              checked={!!cam}
              onChange={(e) =>
                setCam(
                  e.target.checked
                    ? hasShotBlockout
                      ? { blockout: true, ...(shot.blockout?.mode ? { mode: shot.blockout.mode } : {}) }
                      : { cut: blockouts[0]!.id }
                    : undefined,
                )
              }
            />
            Keep {hasShotBlockout ? "this shot's blockout camera" : "a blockout's camera"}
          </label>
          {cam && "asset" in cam && (
            <p className="dim small">
              The camera of {p.assets.find((a) => a.id === cam.asset)?.label ?? cam.asset}, from {cam.from}s{cam.to !== undefined ? ` to ${cam.to}s` : ""}.
            </p>
          )}
          {shotBlockout && blockoutPick && (
            <div className="camera-pick">
              <div className="make-row small">
                <div className="segmented" role="group" aria-label="How the blockout is sent">
                  <button
                    className={(shotBlockout.mode ?? "video") === "video" ? "on" : ""}
                    onClick={() => setCam({ blockout: true })}
                    title="Send the rendered blockout clip as reference video (Seedance 2.5 exact timing; bills blockout seconds too)"
                  >
                    Reference clip
                  </button>
                  <button
                    className={shotBlockout.mode === "sheet" ? "on" : ""}
                    onClick={() => setCam({ blockout: true, mode: "sheet" })}
                    title="Render a 4×4 16-frame contact sheet sent as a reference image (no video surcharge)"
                  >
                    16-frame sheet
                  </button>
                </div>
              </div>
              {strip && (
                <div className="camera-preview" style={{ aspectRatio: stretch ? `${stretch.format.width} / ${stretch.format.height}` : "16 / 9" }}>
                  <BlockoutPlayer pick={blockoutPick} aspect={shape} />
                </div>
              )}
              <p className="dim small">
                Shot {shot.id}'s blockout ({blockoutDuration(shot.blockout!)}s) · saved as an immutable snapshot with this take.
              </p>
            </div>
          )}
          {blockout && (
            <div className="camera-pick">
              <div className="make-row small">
                <select value={blockout.cut} onChange={(e) => setCam({ cut: e.target.value })} aria-label="The blockout">
                  {!blockouts.some((x) => x.id === blockout.cut) && <option value={blockout.cut}>{blockout.cut} (gone)</option>}
                  {blockouts.map((x) => (
                    <option key={x.id} value={x.id}>
                      {x.name}
                    </option>
                  ))}
                </select>
                <button
                  className="link small"
                  onClick={() => {
                    actions.visitCut(blockout.cut);
                    actions.setMode("edit");
                  }}
                  title="Open the blockout as a cut, to scrub it frame by frame and leave notes on it"
                >
                  Open it
                </button>
              </div>
              {stretch && stretch.shots.length > 1 && (
                <div className="chips camera-shots" role="group" aria-label="Which of its shots">
                  <button className={`chip ${blockout.shots?.length ? "" : "on"}`} onClick={() => setCam({ cut: blockout.cut, ...(blockout.mode ? { mode: blockout.mode } : {}) })}>
                    All of it
                  </button>
                  {stretch.shots.map((s) => {
                    const on = !!blockout.shots?.includes(s.id);
                    // Kept in the cut's order, whichever was ticked first.
                    const next = stretch.shots.map((x) => x.id).filter((id) => (id === s.id ? !on : blockout.shots?.includes(id)));
                    return (
                      <button
                        key={s.id}
                        className={`chip ${on ? "on" : ""}`}
                        onClick={() => setCam({ cut: blockout.cut, ...(next.length ? { shots: next } : {}), ...(blockout.mode ? { mode: blockout.mode } : {}) })}
                        title="From the first shot ticked to the last"
                      >
                        {s.label ?? s.id}
                      </button>
                    );
                  })}
                </div>
              )}
              <div className="make-row small">
                <div className="segmented" role="group" aria-label="How the blockout is sent">
                  <button
                    className={(blockout.mode ?? "video") === "video" ? "on" : ""}
                    onClick={() => setCam({ ...blockout, mode: undefined })}
                    title="Send the rendered blockout clip as reference video (Seedance 2.5, exact frame timing; bills the blockout's seconds too)"
                  >
                    Reference clip
                  </button>
                  <button
                    className={blockout.mode === "sheet" ? "on" : ""}
                    onClick={() => setCam({ ...blockout, mode: "sheet" })}
                    title="Render a 4×4 16-frame contact sheet and send it as a reference image (no video surcharge, works with Wan 3.0, MiniMax H3, HappyHorse and Seedance)"
                  >
                    16-frame sheet
                  </button>
                </div>
              </div>
              {strip && (
                <div className="camera-preview" style={{ aspectRatio: stretch ? `${stretch.format.width} / ${stretch.format.height}` : "16 / 9" }}>
                  <BlockoutPlayer pick={blockout} aspect={shape} />
                </div>
              )}
              {stretch && (
                <p className="dim small">
                  {blockout.mode === "sheet"
                    ? `${round2(stretch.to - stretch.from)}s sampled into a 4×4 16-frame sheet (${stretch.format.label}), sent as a reference image with no video-input surcharge.`
                    : `${round2(stretch.to - stretch.from)}s of it, drawn ${stretch.format.label}: the take is exactly that long${length && Math.abs(stretch.to - stretch.from - length) > 0.05 ? ` (the shot plays ${length}s)` : ""}, and the blockout's seconds are billed too. The model copies everything it's shown, so the prompt says what each stand-in really is, by its colour, and describes the real place.`}
                </p>
              )}
            </div>
          )}
        </>
      )}
      {!strip && op === "video" && !hasShotBlockout && !blockouts.length && !cam && (
        <p className="dim small">To direct the camera (an orbit, a push in, a cut on a beat), attach a blockout preset in Make or ask the agent to block out this shot.</p>
      )}
      <WhyNot
        choices={choices}
        only={
          speaking
            ? (id) => !!CATALOG.find((m) => m.id === id)?.takes.speech
            : follow
              ? (id) => !!CATALOG.find((m) => m.id === id)?.takes.drive
              : keeping
                ? ("blockout" in keeping || "cut" in keeping) && keeping.mode === "sheet"
                  ? (id) => (CATALOG.find((m) => m.id === id)?.takes.refs ?? 0) > 0
                  : (id) => !!CATALOG.find((m) => m.id === id)?.takes.camera
                : undefined
        }
      />
      {op === "video" && absent.length > 0 && (
        <p className="warn small">
          {absent.join(", ")} {absent.length === 1 ? "isn't" : "aren't"} in this clip's frames, going by what they were made with. Clips get no cast pictures, so the model would make them up. Give it a frame with them in it.
        </p>
      )}
      <div className="make-row">
        <button
          className="primary"
          disabled={!chosen || (!finalizing && !prompt.trim()) || sending}
          onClick={() =>
            void make(
              finalizing
                ? { op: "video", cut: cutId, shot: shot.id, quality: "final", count: 1, fromDraft: showing!.id }
                : {
                    op,
                    cut: cutId,
                    shot: shot.id,
                    prompt,
                    count,
                    ...(op === "video"
                      ? {
                          quality,
                          end: end ?? null,
                          drive: speaking ? null : (follow ?? null),
                          camera: keeping
                            ? "blockout" in keeping
                              ? { blockout: true as const, ...(keeping.mode ? { mode: keeping.mode } : {}) }
                              : "cut" in keeping
                                ? { cut: keeping.cut, ...(keeping.shots?.length ? { shots: keeping.shots } : {}), ...(keeping.mode ? { mode: keeping.mode } : {}) }
                                : keeping
                            : null,
                          speech: speaking ? {} : null,
                          ...(changing ? { clip: "take" as const } : {}),
                        }
                      : {}),
                    ...pickOf(model, chosen),
                    ...(start ? { start } : {}),
                    ...(guide ? { refs: [guide] } : {}),
                    ...(length ? { seconds: length } : {}),
                  },
            )
          }
        >
          {finalizing ? "Finalize draft at 1080p" : `Make ${count} ${what}`}
          {chosen?.usd !== undefined ? ` · ${cost(chosen)}` : ""}
        </button>
        {strip && going.length > 0 && <span className="dim small">{going.length} on the way</span>}
      </div>
      {(error || problem) && <p className="warn small">{error || problem}</p>}
      {failed && !error && <Failed job={failed} what="A take" retry={(j) => void retry(j)} dismiss={dismiss} />}
    </div>
  );
}

/** How long a take is likely to be, said beside its cost. */
const about = (f: { usd?: number; route?: string; wait?: number }) => [cost(f), wait(f.wait)].filter(Boolean).join(" · ");

/**
 * Which model makes it: a button that says the one chosen and what it costs, and a list that opens from it. Auto and
 * the ready models come first, each with where it runs, its cost and how long it takes (and route chips when a model
 * runs on more than one connected service); then the ones that can't be used now, each with why.
 */
export function ModelPicker({ choices, model, setModel }: { choices?: Choices; model: string; setModel: (m: string) => void }) {
  const button = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const [at, setAt] = useState<{ left: number; top?: number; bottom?: number; width: number }>();
  const close = useCallback(() => setAt(undefined), []);
  useEffect(() => {
    if (!at) return;
    const outside = (e: Event) => !panel.current?.contains(e.target as Node) && !button.current?.contains(e.target as Node) && close();
    const key = (e: KeyboardEvent) => e.key === "Escape" && close();
    window.addEventListener("pointerdown", outside, true);
    window.addEventListener("keydown", key);
    window.addEventListener("resize", close);
    return () => {
      window.removeEventListener("pointerdown", outside, true);
      window.removeEventListener("keydown", key);
      window.removeEventListener("resize", close);
    };
  }, [at, close]);
  // Opens toward whichever side of the button has the room: up from the composer at the foot of the window.
  const open = () => {
    const r = button.current!.getBoundingClientRect();
    const width = Math.min(400, window.innerWidth - 16);
    const left = Math.max(8, Math.min(r.left, window.innerWidth - width - 8));
    setAt(r.top > window.innerHeight / 2 ? { left, bottom: window.innerHeight - r.top + 4, width } : { left, top: r.bottom + 4, width });
  };
  const chosen = fitOf(choices, model);
  const sel = pickOf(model);
  const pick = (value: string) => {
    setModel(value);
    close();
  };
  const settings = (pane: string, text: string) => (
    <button
      className="link small"
      onClick={() => {
        close();
        actions.setSettingsOpen(true, pane);
      }}
    >
      {text}
    </button>
  );
  // Show where each model runs whenever more than one service is ready for this request.
  const multiWhere = new Set(choices?.ready.flatMap((f) => [f.route, ...(f.also ?? []).map((x) => x.route)]) ?? []).size > 1;
  const readyItem = (f: FitOk) => {
    const selected = sel.model === f.model && !!chosen;
    const places = placesOf(f);
    const active = selected && sel.via ? (places.find((x) => x.route === sel.via) ?? f) : f;
    const where = multiWhere || places.length > 1;
    const main = (
      <button role="menuitemradio" aria-checked={selected} className={`model-row ${selected ? "on" : ""}`} onClick={() => pick(selected && sel.via ? model : modelPick(f))}>
        <span className="model-row-name">
          {active.label}
          {where && <span className="dim"> · {active.where}</span>}
        </span>
        <span className="model-row-cost">{about(active)}</span>
        {(active.manualOnly || active.note || active.commercial) && <span className="model-row-note">{[active.manualOnly && "Trial · choose manually", active.commercial && commercialWords(active.commercial), active.note].filter(Boolean).join(". ")}</span>}
      </button>
    );
    if (places.length < 2) return <div key={f.model} className="model-item">{main}</div>;
    return (
      <div key={f.model} className="model-item">
        {main}
        <div className="model-routes" role="group" aria-label={`Where to run ${f.label}`}>
          {places.map((x) => {
            const on = selected && active.route === x.route;
            const tip = [x.manualOnly && "Trial · choose manually", x.commercial && commercialWords(x.commercial), x.note].filter(Boolean).join(". ") || undefined;
            return (
              <button key={x.route} type="button" className={`chip model-route ${on ? "on" : ""}`} onClick={() => pick(`${x.model}@${x.route}`)} title={tip}>
                {x.where}
                {x.usd !== undefined ? ` · ${cost(x)}` : ""}
              </button>
            );
          })}
        </div>
      </div>
    );
  };
  const off = (f: Fit) =>
    f.ok ? null : (
      <div key={f.model} className="model-row off">
        <span className="model-row-name">{f.label}</span>
        <span className="model-row-note">{f.why.reason}</span>
      </div>
    );
  const onComfy = (f: Fit) => !f.ok && ((f.why.kind === "connect" && f.why.services.includes("comfy")) || (f.why.kind === "install" && f.why.service === "comfy"));
  const setup = choices?.setup ?? [];
  return (
    <>
      <button ref={button} className={`model-pick ${at ? "open" : ""}`} onClick={() => (at ? close() : open())} aria-haspopup="menu" aria-expanded={!!at} title="Which model makes it">
        <span className="model-pick-name">{model ? (chosen?.label ?? modelLabel(sel.model ?? model)) : chosen ? `Auto · ${chosen.label}` : "Auto"}</span>
        {chosen && <span className="model-pick-cost">{[(multiWhere || !!sel.via || !!chosen.also?.length) && chosen.where, about(chosen)].filter(Boolean).join(" · ")}</span>}
        {!chosen && choices && sel.via === "muse-code" && <span className="warn small">Muse Code unavailable</span>}
        <Icon name="down" size={10} />
      </button>
      {at && (
        <div ref={panel} className="model-menu" role="menu" style={at}>
          <button role="menuitemradio" aria-checked={!model} className={`model-row ${model ? "" : "on"}`} onClick={() => pick("")}>
            <span className="model-row-name">Auto</span>
            <span className="model-row-cost">{choices?.auto ? about(choices.auto) : ""}</span>
            <span className="model-row-note">{choices?.auto ? `Best ready for this: ${choices.auto.label} on ${choices.auto.where}` : choices?.ready.length ? "Choose a trial model below" : "Nothing can make this now"}</span>
          </button>
          {!!choices?.ready.length && <h5>Ready</h5>}
          {choices?.ready.map(readyItem)}
          {setup.length > 0 && (
            <>
              <h5>
                Needs a key, a connection or an install <span className="spacer" />
                {setup.some((f) => !onComfy(f)) && settings("services", "Media services")}
                {setup.some(onComfy) && settings("make", "ComfyUI")}
              </h5>
              {setup.map(off)}
            </>
          )}
          {!!choices?.unfit.length && (
            <>
              <h5>Can't make this</h5>
              {choices.unfit.map(off)}
            </>
          )}
        </div>
      )}
    </>
  );
}

/** Combined price summary across one or more ready model fits (used by multi-model comparison bars). */
export const comparePrice = (fits: FitOk[]): string =>
  fits.length > 1 && fits.some((f) => f.usd) ? money(fits.reduce((sum, f) => sum + (f.usd ?? 0), 0)) : fits[0] ? cost(fits[0]) : "";

/**
 * Multi-model & route picker for generating stills side by side: click any model to use it alone, pick a route pill
 * when a model runs on multiple providers, or tick checkboxes on 2+ models to generate and compare in parallel.
 */
export function MultiModelPicker({
  choices,
  picks,
  onChange,
  price,
  className = "",
}: {
  choices: Choices | undefined;
  picks: string[] | undefined;
  onChange: (next: string[] | undefined) => void;
  price: string;
  className?: string;
}) {
  const [at, setAt] = useState<CSSProperties>();
  const button = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const close = () => setAt(undefined);

  useEffect(() => {
    if (!at) return;
    const out = (e: Event) => !panel.current?.contains(e.target as Node) && !button.current?.contains(e.target as Node) && close();
    const key = (e: KeyboardEvent) => e.key === "Escape" && close();
    window.addEventListener("pointerdown", out, true);
    window.addEventListener("keydown", key);
    window.addEventListener("resize", close);
    return () => {
      window.removeEventListener("pointerdown", out, true);
      window.removeEventListener("keydown", key);
      window.removeEventListener("resize", close);
    };
  }, [at]);

  const open = () => {
    const r = button.current!.getBoundingClientRect();
    const width = Math.min(440, window.innerWidth - 16);
    const left = Math.max(8, Math.min(r.left, window.innerWidth - width - 8));
    setAt(r.bottom + 360 > window.innerHeight && r.top > window.innerHeight - r.bottom ? { left, bottom: window.innerHeight - r.top + 4, width } : { left, top: r.bottom + 4, width });
  };

  const ready = choices?.ready ?? [];
  const activePicks = (picks ?? (choices?.auto ? [choices.auto.model] : [])).filter((x) => !!fitOf(choices, x));
  const multiWhere = new Set(ready.flatMap((x) => [x.route, ...(x.also ?? []).map((o) => o.route)])).size > 1;
  const pickForModel = (modelId: string) => activePicks.find((x) => pickOf(x).model === modelId);
  const isPicked = (modelId: string) => !!pickForModel(modelId);

  const selectOnly = (value: string) => {
    onChange(value ? [value] : undefined);
    close();
  };

  const toggleModel = (fit: FitOk, on: boolean) => {
    const cur = picks ?? (choices?.auto ? [modelPick(choices.auto)] : []);
    const next = cur.filter((x) => pickOf(x).model !== fit.model);
    if (on) next.push(modelPick(fit));
    if (!next.length) return;
    onChange(next);
  };

  const setRoute = (modelId: string, route: string) => {
    const val = `${modelId}@${route}`;
    const cur = picks ?? (choices?.auto ? [choices.auto.model] : []);
    if (cur.some((x) => pickOf(x).model === modelId)) {
      onChange(cur.map((x) => (pickOf(x).model === modelId ? val : x)));
    } else {
      onChange([val]);
      close();
    }
  };

  const singleFit = activePicks.length === 1 ? fitOf(choices, activePicks[0]!) : undefined;
  const singleSel = activePicks.length === 1 ? pickOf(activePicks[0]!) : undefined;
  const buttonLabel = !picks?.length
    ? choices?.auto
      ? `Auto · ${choices.auto.label}`
      : "Auto"
    : choices && !activePicks.length && picks.some((p) => pickOf(p).via === "muse-code")
      ? "Muse Code unavailable"
      : activePicks.length === 1
        ? (singleFit?.label ?? modelLabel(singleSel?.model ?? activePicks[0]!))
        : `Compare ${activePicks.length} models`;
  const buttonCost =
    activePicks.length > 1
      ? price
      : singleFit
        ? [(multiWhere || !!singleSel?.via || !!singleFit.also?.length) && singleFit.where, cost(singleFit)].filter(Boolean).join(" · ")
        : "";

  const settings = (pane: string, text: string) => (
    <button className="link small" onClick={() => (close(), actions.setSettingsOpen(true, pane))}>
      {text}
    </button>
  );
  const onComfy = (f: Fit) => !f.ok && ((f.why.kind === "connect" && f.why.services.includes("comfy")) || (f.why.kind === "install" && f.why.service === "comfy"));
  const setup = choices?.setup ?? [];
  const off = (f: Fit) =>
    f.ok ? null : (
      <div key={f.model} className="model-row off">
        <span className="model-row-name">{f.label}</span>
        <span className="model-row-note">{f.why.reason}</span>
      </div>
    );

  return (
    <>
      <button
        ref={button}
        className={`model-pick ${className} ${at ? "open" : ""}`.trim()}
        onClick={() => (at ? close() : open())}
        aria-haspopup="menu"
        aria-expanded={!!at}
        title="Choose one image model or tick multiple to compare side by side"
      >
        <span className="model-pick-name">{buttonLabel}</span>
        {buttonCost && <span className="model-pick-cost">{buttonCost}</span>}
        <Icon name="down" size={10} />
      </button>
      {at && (
        <div ref={panel} className="model-menu cast-model-menu" role="menu" style={at}>
          <button role="menuitemradio" aria-checked={!picks?.length} className={`model-row ${!picks?.length ? "on" : ""}`} onClick={() => selectOnly("")}>
            <span className="model-row-name">Auto</span>
            <span className="model-row-cost">{choices?.auto ? cost(choices.auto) : ""}</span>
            <span className="model-row-note">{choices?.auto ? `Best ready for this: ${choices.auto.label} on ${choices.auto.where}` : choices?.ready.length ? "Choose a trial model below" : "Nothing can make this now"}</span>
          </button>
          {ready.length > 0 && (
            <h5>
              Ready <span className="spacer" />
              {ready.length >= 2 && activePicks.length < 2 ? (
                <button
                  type="button"
                  className="link small"
                  onClick={() => onChange(ready.slice(0, 3).map(modelPick))}
                  title="Tick the top ready models to compare side by side"
                >
                  Compare top {Math.min(3, ready.length)}
                </button>
              ) : (
                <span className="dim small" style={{ textTransform: "none", letterSpacing: 0, fontWeight: 400 }}>
                  Tick multiple to compare
                </span>
              )}
            </h5>
          )}
          {ready.map((f) => {
            const raw = pickForModel(f.model);
            const selected = !!raw && !!picks?.length;
            const places = placesOf(f);
            const chosenVia = raw ? pickOf(raw).via : undefined;
            const active = (chosenVia ? places.find((x) => x.route === chosenVia) : undefined) ?? f;
            const showWhere = multiWhere || places.length > 1;
            return (
              <div key={f.model} className="model-item">
                <div className={`cast-model-row ${selected ? "on" : ""}`}>
                  <input
                    type="checkbox"
                    checked={isPicked(f.model)}
                    onChange={(e) => toggleModel(f, e.target.checked)}
                    aria-label={`Include ${f.label} in comparison`}
                    title="Tick to compare alongside other models"
                  />
                  <button className="model-row" onClick={() => selectOnly(raw && chosenVia ? raw : modelPick(f))} title={`Use only ${f.label}`}>
                    <span className="model-row-name">
                      {active.label}
                      {showWhere && <span className="dim"> · {active.where}</span>}
                    </span>
                    <span className="model-row-cost">{cost(active)}</span>
                    {(active.manualOnly || active.note || active.commercial) && <span className="model-row-note">{[active.manualOnly && "Trial · choose manually", active.commercial && commercialWords(active.commercial), active.note].filter(Boolean).join(". ")}</span>}
                  </button>
                </div>
                {places.length > 1 && (
                  <div className="model-routes cast-model-routes" role="group" aria-label={`Where to run ${f.label}`}>
                    {places.map((x) => {
                      const on = isPicked(f.model) && active.route === x.route;
                      const tip = [x.manualOnly && "Trial · choose manually", x.commercial && commercialWords(x.commercial), x.note].filter(Boolean).join(". ") || undefined;
                      return (
                        <button key={x.route} type="button" className={`chip model-route ${on ? "on" : ""}`} onClick={() => setRoute(f.model, x.route)} title={tip}>
                          {x.where}
                          {x.usd !== undefined ? ` · ${cost(x)}` : ""}
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            );
          })}
          {setup.length > 0 && (
            <>
              <h5>
                Needs a key, a connection or an install <span className="spacer" />
                {setup.some((f) => !onComfy(f)) && settings("services", "Media services")}
                {setup.some(onComfy) && settings("make", "ComfyUI")}
              </h5>
              {setup.map(off)}
            </>
          )}
          {!!choices?.unfit.length && (
            <>
              <h5>Can&apos;t make this</h5>
              {choices.unfit.map(off)}
            </>
          )}
        </div>
      )}
    </>
  );
}

/**
 * When nothing can make it: why not, for each model (or only the ones that do this kind of thing, `only`: the ones that
 * lip-sync, for a take that says its line), and where to add a key (or connect ComfyUI).
 */
export function WhyNot({ choices: all, only }: { choices?: Choices; only?: (model: string) => boolean }) {
  if (!all || all.ready.length) return null;
  const choices = only ? { ...all, setup: all.setup.filter((f) => only(f.model)), unfit: all.unfit.filter((f) => only(f.model)) } : all;
  // ComfyUI to connect, or model files to fetch into it, are in Settings → Making; keys are in Media services.
  const onComfy = (f: Fit) => !f.ok && ((f.why.kind === "connect" && f.why.services.includes("comfy")) || (f.why.kind === "install" && f.why.service === "comfy"));
  const comfy = choices.setup.some(onComfy);
  const keys = choices.setup.some((f) => !onComfy(f));
  return (
    <p className="dim small">
      {[...choices.unfit, ...choices.setup].map((f) => (!f.ok ? `${f.label}: ${f.why.reason}` : "")).join(". ")}.{" "}
      {keys && (
        <button className="link small" onClick={() => actions.setSettingsOpen(true, "services")}>
          Media services
        </button>
      )}{" "}
      {comfy && (
        <button className="link small" onClick={() => actions.setSettingsOpen(true, "make")}>
          ComfyUI settings
        </button>
      )}
    </p>
  );
}

/** A number of seconds, saved when it's left; empty for none. */
function Seconds({ value, placeholder, label, onCommit }: { value?: number; placeholder?: string; label: string; onCommit: (s: number | undefined) => void }) {
  const [text, setText] = useState(value === undefined ? "" : String(value));
  useEffect(() => setText(value === undefined ? "" : String(value)), [value]);
  const commit = () => {
    const s = text.trim() === "" ? undefined : Number(text);
    if (s === undefined || (Number.isFinite(s) && s >= 0)) onCommit(s === undefined ? undefined : round2(s));
    else setText(value === undefined ? "" : String(value));
  };
  return <input className="seconds" type="number" min={0} step={0.1} value={text} placeholder={placeholder} onChange={(e) => setText(e.target.value)} onBlur={commit} onKeyDown={(e) => e.key === "Enter" && commit()} aria-label={label} />;
}

/** One take: its poster, playing on hover when it's a clip, and a button to see it large. */
function Take({
  projectId,
  id,
  video,
  duration,
  final,
  on,
  aspect,
  onPick,
  onEnlarge,
  onRemove,
}: {
  projectId: string;
  id: string;
  video: boolean;
  duration?: number;
  final: boolean;
  on: boolean;
  aspect: string;
  onPick: () => void;
  onEnlarge: () => void;
  onRemove?: () => void;
}) {
  const [hover, setHover] = useState(false);
  return (
    <span className="take-wrap" onMouseEnter={() => setHover(true)} onMouseLeave={() => setHover(false)}>
      <button className={`take ${on ? "on" : ""}`} style={{ aspectRatio: aspect }} onClick={onPick} title={on ? `${id}: the one the shot shows` : `${id}: show this one`}>
        {video && hover ? <video src={proxyUrl(projectId, id)} autoPlay muted loop playsInline /> : <img src={posterUrl(projectId, id)} alt="" onError={hideBroken} />}
        {video && <span className="badge">{final ? "Final" : <Icon name="play" size={10} />} {duration ? `${duration.toFixed(1)}s` : ""}</span>}
      </button>
      <button className="enlarge" onClick={onEnlarge} title="See it large, to zoom in" aria-label="See it large">
        <EnlargeIcon />
      </button>
      {onRemove && (
        <button
          type="button"
          className="take-remove"
          onClick={(e) => {
            e.stopPropagation();
            onRemove();
          }}
          title="Remove this take (Undo brings it back)"
          aria-label="Remove this take"
        >
          <Icon name="close" size={12} />
        </button>
      )}
    </span>
  );
}
