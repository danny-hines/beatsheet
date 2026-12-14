import type { Job } from "@beatsheet/engine";
import { FORMAT_PRESETS, type Reference } from "@beatsheet/schema";
import { useEffect, useRef, useState } from "react";
import { desktop, pickPath, pathParts } from "../lib";
import { LENGTH_PRESETS, MOOD_PRESETS, RECIPE_CATEGORIES, RECIPES, recipeById, VISUAL_STYLES } from "../recipes";
import { actions, getState, useStore } from "../store";
import { keptReferences, ReferencesField } from "./References";
import { Icon } from "./Icon";
import { ModalBackdrop } from "./ModalBackdrop";
import { loadBrands, type BrandList } from "../brands";

type Scan = { ok: boolean; videos: number; photos: number };

const titleFromFolder = (path: string) =>
  (pathParts(path).filter(Boolean).pop() ?? "")
    .replace(/^\d{4}[_-]/, "")
    .replace(/[_-]+/g, " ")
    .replace(/\b\w/g, (c) => c.toUpperCase());

const FORMAT_SHAPES: Record<string, { w: number; h: number }> = {
  landscape: { w: 22, h: 13 },
  vertical: { w: 12, h: 21 },
  square: { w: 16, h: 16 },
  portrait: { w: 14, h: 18 },
};

const FORMAT_ORDER = ["landscape", "vertical", "square", "portrait"];
const ORDERED_FORMATS = [...FORMAT_PRESETS].sort((a, b) => FORMAT_ORDER.indexOf(a.id) - FORMAT_ORDER.indexOf(b.id));

/**
 * Unified New Project dialog: optionally started from a Home recipe card or a dropped footage folder.
 * Keeps title, multi-line brief, aspect ratio, optional style/mood/length, and optional footage directly visible.
 */
export function NewProjectDialog() {
  const start = useStore((s) => s.newProjectStart);
  const preferred = useStore((s) => s.setup?.settings.agent);
  const initialRecipe = recipeById(start?.recipe);
  const dropped = start?.folder;

  const [recipeId, setRecipeId] = useState(initialRecipe?.id ?? "");
  const [footage, setFootage] = useState<{ folder: string; scan?: Scan }>({ folder: dropped ?? "" });
  const { folder, scan } = footage;
  const [title, setTitle] = useState(dropped ? titleFromFolder(dropped) : "");
  const [titleEdited, setTitleEdited] = useState(false);
  const [brands, setBrands] = useState<BrandList["entries"]>([]);
  const [brandId, setBrandId] = useState(start?.brandId ?? "");
  useEffect(() => {
    void loadBrands().then(list => setBrands(list.entries)).catch(() => {});
  }, []);
  const [goal, setGoal] = useState("");
  const [formats, setFormats] = useState<string[]>(initialRecipe ? [...initialRecipe.defaultFormats] : ["landscape"]);
  const [style, setStyle] = useState(initialRecipe?.defaultStyle ?? "");
  const [customStyle, setCustomStyle] = useState("");
  const [moods, setMoods] = useState<string[]>(initialRecipe?.defaultMoods ? [...initialRecipe.defaultMoods] : []);
  const [customMood, setCustomMood] = useState("");
  // 15 is a preset, but also the first two digits of a custom 150-second target.
  const [target, setTarget] = useState({ seconds: "", custom: false });
  const [more, setMore] = useState(!!initialRecipe?.expandMore);
  const [audience, setAudience] = useState("");
  const [references, setReferences] = useState<Reference[]>([]);
  const [song, setSong] = useState("");
  const [autoStart, setAutoStart] = useState(!!dropped || !!initialRecipe);
  const [autoStartTouched, setAutoStartTouched] = useState(false);
  const [attempted, setAttempted] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [job, setJob] = useState<Job | null>(null);
  const titleRef = useRef<HTMLInputElement>(null);
  const lengthRef = useRef<HTMLInputElement>(null);
  const folderRef = useRef<HTMLButtonElement>(null);
  const goalRef = useRef<HTMLTextAreaElement>(null);

  const selectedRecipe = recipeById(recipeId);
  const close = () => !busy && actions.setNewProjectOpen(false);

  // Auto-size the brief textarea cleanly for multi-paragraph ideas or pasted scripts.
  useEffect(() => {
    const el = goalRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(240, Math.max(88, el.scrollHeight))}px`;
  }, [goal, job]);

  // Keep default auto-start in sync until the user explicitly toggles it.
  useEffect(() => {
    if (autoStartTouched) return;
    setAutoStart(!!folder || !!goal.trim() || !!recipeId);
  }, [folder, goal, recipeId, autoStartTouched]);

  // Replacing a folder clears its counts immediately, even when rechecking the same path.
  useEffect(() => {
    if (!folder || scan) return;
    const controller = new AbortController();
    void fetch(`/api/scan?path=${encodeURIComponent(folder)}`, { signal: controller.signal })
      .then((r) => (r.ok ? r.json() : undefined))
      .catch(() => undefined)
      .then((result?: Scan) => {
        if (!controller.signal.aborted) {
          const scan = result ?? { ok: false, videos: 0, photos: 0 };
          setFootage((current) => current === footage ? { folder, scan } : current);
        }
      });
    return () => controller.abort();
  }, [footage]);

  const switchRecipe = (nextId: string) => {
    setRecipeId(nextId);
    const next = recipeById(nextId);
    setFormats(next ? [...next.defaultFormats] : ["landscape"]);
    setStyle(next?.defaultStyle ?? "");
    setCustomStyle("");
    setMoods(next?.defaultMoods ? [...next.defaultMoods] : []);
    setMore(!!next?.expandMore);
  };

  const selectFolder = (path: string | null) => {
    if (!path) return;
    setFootage({ folder: path });
    if (!titleEdited) setTitle(titleFromFolder(path));
  };

  const choose = async (kind: "folder" | "audio") => {
    setError("");
    try {
      const path = await pickPath(kind);
      if (kind === "folder") selectFolder(path);
      else if (path) setSong(path);
    } catch {
      setError("Couldn’t open the picker. Try again.");
    }
  };

  const toggleFormat = (id: string) => {
    setFormats((cur) => (cur.includes(id) ? (cur.length > 1 ? cur.filter((x) => x !== id) : cur) : [...cur, id]));
  };

  const addCustomMood = () => {
    const v = customMood.trim();
    if (!v) return;
    if (!moods.includes(v)) setMoods([...moods, v]);
    setCustomMood("");
  };

  const scanning = !!folder && !scan;
  const folderIssue = !scan ? "" : !scan.ok ? "Couldn’t read this folder." : !scan.videos && !scan.photos ? "No photos or videos in this folder." : "";
  const seconds = target.seconds ? Number(target.seconds) : undefined;
  const invalidLength = target.custom && (seconds === undefined || seconds <= 0 || !Number.isFinite(seconds));
  const issue = !title.trim() ? "Enter a project title." : invalidLength ? "Enter a positive length in seconds or choose Flexible." : folderIssue;

  const startProject = async () => {
    const selected = brands.find(e => e.id === brandId);
    if (brandId && !selected) {
      setError("The selected brand kit isn't available. Choose another kit or reopen New project.");
      return;
    }
    const activeStyle = (customStyle.trim() || style).trim() || undefined;
    const res = await fetch("/api/projects", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        title: title.trim(),
        folder: folder || undefined,
        song: song || undefined,
        recipe: selectedRecipe?.recipe,
        spine: selectedRecipe?.spine,
        style: activeStyle,
        brand: selected && { libraryId: selected.id, libraryVersion: selected.version },
        formats,
        brief: {
          goal: goal.trim() || undefined,
          audience: audience.trim() || undefined,
          tone: moods.length ? moods : undefined,
          references: keptReferences(references),
        },
        spec: {
          purpose: selectedRecipe?.title,
          targetLength: seconds,
          maxLength: seconds ? Math.max(seconds * 2, 60) : undefined,
        },
      }),
    });
    const body = (await res.json()) as Job;
    if (!res.ok) {
      setError(body.error ?? "Couldn’t create the project.");
      return;
    }
    return body;
  };

  const create = async () => {
    if (busy || scanning) return;
    setAttempted(true);
    setError("");
    if (issue) {
      const field = !title.trim() ? titleRef : invalidLength ? lengthRef : folderRef;
      field.current?.focus();
      return;
    }
    setBusy(true);
    // A lost progress response must never cause a second project to be created on retry.
    let current = job;
    try {
      if (!current) {
        const started = await startProject();
        if (!started) return;
        current = started;
        setJob(current);
      }
      while (current.status === "running") {
        await new Promise((r) => setTimeout(r, 500));
        const res = await fetch(`/api/jobs/${current.id}`);
        if (!res.ok) return setError("Couldn’t check the import. It may still be running. Check again or look in All projects.");
        current = (await res.json()) as Job;
        setJob(current);
      }
      if (current.status === "error") return;
      await actions.loadList();
      await actions.open(current.project);
      const state = getState();
      if (state.projectId !== current.project || !state.project) return setError("Project created. Open it here or from All projects.");
      actions.setNewProjectOpen(false);
      const pref = state.setup?.settings.agent;
      if (autoStart && pref) {
        actions.setSide("agent");
        void actions.agentCommand("start", { agent: pref.id, model: pref.model, thinking: pref.thinking, project: current.project });
      }
    } catch {
      if (!current) setError("Couldn’t confirm creation. Check All projects before trying again.");
      else if (current.status === "done") setError("Project created. Couldn’t open it.");
      else setError("Lost contact with the import. It may still be running.");
    } finally {
      setBusy(false);
    }
  };

  if (job) {
    const progress = Math.round(job.progress * 100);
    const heading = job.status === "error" ? "Import stopped" : job.status === "done" ? "Project created" : `Importing ${title}`;
    return (
      <ModalBackdrop key="import" title={heading} onClose={close}>
        <div className="modal new-project">
          <div className="np-head">
            <h3>{heading}</h3>
          </div>
          <div className="np-body">
            <div className="progress" role="progressbar" aria-label="Project import" aria-valuenow={progress}>
              <div style={{ width: `${progress}%` }} />
              <span>{progress}%</span>
            </div>
            <pre className="job-log">{job.log.slice(-8).join("\n") || "Starting…"}</pre>
            {error || job.status === "error" ? (
              <p className="warn" role="alert">{error || job.error}</p>
            ) : folder && <p className="dim small">Your footage stays where it is. The studio makes small preview copies.</p>}
          </div>
          {!busy && (
            <div className="np-foot">
              <span className="spacer" />
              <button onClick={close}>Close</button>
              {job.status === "error" ? (
                <button className="primary" onClick={() => setJob(null)}>Back to project details</button>
              ) : (
                <button className="primary" onClick={() => void create()}>{job.status === "done" ? "Open project" : "Check again"}</button>
              )}
            </div>
          )}
        </div>
      </ModalBackdrop>
    );
  }

  // In the desktop app a folder can be dropped right onto the dialog.
  const onDrop = (e: React.DragEvent) => {
    const file = e.dataTransfer.files[0];
    if (!file || !desktop) return;
    e.preventDefault();
    if (!busy) selectFolder(desktop.pathFor(file));
  };

  const activeStyleLabel = customStyle.trim() || style;
  const message = (attempted && issue) || error;
  const extraMoods = moods.filter((m) => !(MOOD_PRESETS as readonly string[]).includes(m));
  const wordCount = goal.trim() ? goal.trim().split(/\s+/).length : 0;

  return (
    <ModalBackdrop title="New project" onClose={close}>
      <div className="modal new-project" onDragOver={(e) => e.preventDefault()} onDrop={onDrop} onChange={() => setError("")}>
        <div className="np-head" inert={busy}>
          <h3>New project</h3>
          <span className={`np-recipe-pill ${selectedRecipe ? "" : "blank"}`}>
            <select aria-label="Recipe" value={recipeId} onChange={(e) => switchRecipe(e.target.value)}>
              <option value="">Blank project</option>
              {RECIPE_CATEGORIES.filter((c) => c.id !== "featured").map((c) => (
                <optgroup key={c.id} label={c.label}>
                  {RECIPES.filter((r) => r.category === c.id).map((r) => (
                    <option key={r.id} value={r.id}>
                      {r.title}
                    </option>
                  ))}
                </optgroup>
              ))}
            </select>
          </span>
          <span className="spacer" />
          <button className="icon np-close" onClick={close} aria-label="Close">
            <Icon name="close" size={14} />
          </button>
        </div>

        <div className="np-body" inert={busy}>
          <div className="field">
            <label className="np-label" htmlFor="np-title">
              Title
            </label>
            <input
              id="np-title"
              ref={titleRef}
              required
              aria-invalid={attempted && !title.trim()}
              aria-describedby={attempted && !title.trim() ? "np-error" : undefined}
              data-initial-focus={!dropped}
              value={title}
              placeholder={selectedRecipe?.titlePlaceholder ?? "Untitled video"}
              onChange={(e) => {
                setTitle(e.target.value);
                setTitleEdited(true);
              }}
            />
          </div>

          <div className="field">
            <div className="np-field-head">
              <label className="np-label" htmlFor="np-goal">
                What are you making? <span className="np-opt">(optional · short line or full script)</span>
              </label>
              {wordCount > 0 && (
                <span className="mono dim small">
                  {wordCount} word{wordCount === 1 ? "" : "s"}
                </span>
              )}
            </div>
            <textarea
              id="np-goal"
              ref={goalRef}
              className="np-goal"
              rows={3}
              data-initial-focus={!!dropped}
              value={goal}
              placeholder={selectedRecipe?.goalPlaceholder ?? "Describe the video, paste a rough script or outline, or leave blank and figure it out with the agent…"}
              onChange={(e) => setGoal(e.target.value)}
            />
          </div>

          {!!brands.length && (
            <div className="field">
              <label className="np-label" htmlFor="np-brand">Brand kit <span className="np-opt">(optional)</span></label>
              <select id="np-brand" value={brandId} onChange={e => setBrandId(e.target.value)}>
                <option value="">No brand kit</option>
                {brands.map(entry => <option key={entry.id} value={entry.id}>{entry.name} · @{entry.id}</option>)}
              </select>
            </div>
          )}
          <div className="field">
            <div className="np-field-head">
              <span className="np-label">Aspect ratio</span>
              <span className="dim small">Pick one or more</span>
            </div>
            <div className="np-formats">
              {ORDERED_FORMATS.map((f) => {
                const shape = FORMAT_SHAPES[f.id] ?? { w: 18, h: 14 };
                const on = formats.includes(f.id);
                return (
                  <button key={f.id} type="button" aria-pressed={on} className={`np-format ${on ? "on" : ""}`} onClick={() => toggleFormat(f.id)}>
                    <span className="np-format-shape" style={{ width: shape.w, height: shape.h }} />
                    <span className="np-format-meta">
                      <strong>{f.label}</strong>
                      <span className="dim" title={f.hint}>{f.id === "square" ? "Instagram, Facebook" : f.hint}</span>
                    </span>
                  </button>
                );
              })}
            </div>
          </div>

          <div className="field">
            <div className="np-field-head">
              <span className="np-label">
                Visual style <span className="np-opt">(optional)</span>
              </span>
              <span className="dim small" title={activeStyleLabel}>{activeStyleLabel || "Auto — agent decides"}</span>
            </div>
            <div className="np-chips">
              {VISUAL_STYLES.map((s) => (
                <button
                  key={s}
                  type="button"
                  aria-pressed={style === s && !customStyle.trim()}
                  className={`np-chip ${style === s && !customStyle.trim() ? "on" : ""}`}
                  onClick={() => {
                    setCustomStyle("");
                    setStyle(style === s ? "" : s);
                  }}
                >
                  {s}
                </button>
              ))}
              <input
                className="np-chip-input"
                aria-label="Custom style"
                value={customStyle}
                placeholder="Custom style…"
                onChange={(e) => {
                  setCustomStyle(e.target.value);
                  if (e.target.value.trim()) setStyle("");
                }}
              />
            </div>
          </div>

          <div className="field">
            <div className="np-field-head">
              <span className="np-label">
                Mood &amp; tone <span className="np-opt">(optional · also guides pacing)</span>
              </span>
            </div>
            <div className="np-chips">
              {[...MOOD_PRESETS, ...extraMoods].map((m) => (
                <button
                  key={m}
                  type="button"
                  aria-pressed={moods.includes(m)}
                  className={`np-chip mood ${moods.includes(m) ? "on" : ""}`}
                  onClick={() => setMoods(moods.includes(m) ? moods.filter((x) => x !== m) : [...moods, m])}
                >
                  {m}
                </button>
              ))}
              <input
                className="np-chip-input"
                aria-label="Custom mood"
                value={customMood}
                placeholder="+ Custom mood…"
                onChange={(e) => setCustomMood(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                    e.preventDefault();
                    addCustomMood();
                  }
                }}
                onBlur={addCustomMood}
              />
            </div>
          </div>

          <div className="field">
            <span className="np-label">
              Target length <span className="np-opt">(optional)</span>
            </span>
            <div className="np-chips">
              {LENGTH_PRESETS.map((l) => {
                const on = !target.custom && target.seconds === l.id;
                return (
                  <button key={l.label} type="button" aria-pressed={on} className={`np-chip ${on ? "on" : ""}`} onClick={() => setTarget({ seconds: l.id, custom: false })}>
                    {l.label}
                  </button>
                );
              })}
              <label className={`np-len-custom ${target.custom ? "on" : ""}`}>
                <input
                  ref={lengthRef}
                  aria-label="Custom length in seconds"
                  aria-invalid={attempted && invalidLength}
                  aria-describedby={attempted && title.trim() && invalidLength ? "np-error" : undefined}
                  type="number"
                  min={0}
                  step="any"
                  placeholder="Custom"
                  value={target.custom ? target.seconds : ""}
                  onChange={(e) => setTarget({ seconds: e.target.value, custom: !!e.target.value || e.target.validity.badInput })}
                />
                <span>sec</span>
              </label>
            </div>
          </div>

          <div className="field">
            <span className="np-label">
              Footage <span className="np-opt">(optional)</span>
            </span>
            <div className={`np-footage ${folderIssue ? "bad" : scan ? "has" : ""}`}>
              <Icon name="folder" size={16} />
              <div className="np-footage-info">
                {folder ? (
                  <>
                    <code title={folder}>{folder}</code>
                    <span role="status" className={`small ${folderIssue ? "warn" : "dim"}`}>
                      {folderIssue || (scan ? `${scan.videos} video${scan.videos === 1 ? "" : "s"} · ${scan.photos} photo${scan.photos === 1 ? "" : "s"}` : "Checking folder…")}
                    </span>
                  </>
                ) : (
                  <span className="dim small">
                    {desktop ? "Drop a folder here, or skip and add clips anytime inside the studio." : "Optional — skip and add clips anytime inside the studio."}
                  </span>
                )}
              </div>
              {folderIssue && <button type="button" className="link small" onClick={() => setFootage({ folder })}>Check again</button>}
              <button ref={folderRef} type="button" onClick={() => void choose("folder")}>
                {folder ? "Change…" : "Choose folder…"}
              </button>
              {folder && (
                <button type="button" className="link small" onClick={() => setFootage({ folder: "" })}>
                  Remove
                </button>
              )}
            </div>
          </div>

          <button type="button" className="link np-more" aria-expanded={more} onClick={() => setMore(!more)}>
            <Icon name={more ? "down" : "right"} size={10} /> {more ? "Hide extra options" : "More options: audience, song, references"}
          </button>

          {more && (
            <div className="np-more-box">
              <div className="field">
                <label className="np-label" htmlFor="np-audience">
                  Audience <span className="np-opt">(optional)</span>
                </label>
                <input id="np-audience" value={audience} placeholder="e.g. Family & friends, developers on X, prospective customers" onChange={(e) => setAudience(e.target.value)} />
              </div>
              <div className="field">
                <span className="np-label">
                  Song <span className="np-opt">(optional)</span>
                </span>
                <div className="path-row">
                  {song ? <code>{song}</code> : <span className="dim small">None yet; the agent will ask or generate one when needed.</span>}
                  <button type="button" onClick={() => void choose("audio")}>
                    Choose…
                  </button>
                  {song && (
                    <button type="button" className="link small" onClick={() => setSong("")}>
                      Clear
                    </button>
                  )}
                </div>
              </div>
              <ReferencesField value={references} onChange={setReferences} />
            </div>
          )}
        </div>

        {message && <p id="np-error" className="warn np-error" role="alert">{message}</p>}
        <div className="np-foot">
          {preferred ? (
            <label className="np-autostart">
              <input
                type="checkbox"
                disabled={busy}
                checked={autoStart}
                onChange={(e) => {
                  setAutoStartTouched(true);
                  setAutoStart(e.target.checked);
                }}
              />
              <span>
                <strong>Start agent</strong> when the project opens
              </span>
            </label>
          ) : (
            <span />
          )}
          <span className="spacer" />
          <button type="button" onClick={close} disabled={busy}>
            Cancel
          </button>
          <button type="button" className="primary" onClick={() => void create()} disabled={busy || scanning || !formats.length}>
            {busy ? "Creating…" : scanning ? "Checking folder…" : autoStart && preferred ? "Create & start" : "Create project"}
          </button>
        </div>
      </div>
    </ModalBackdrop>
  );
}
