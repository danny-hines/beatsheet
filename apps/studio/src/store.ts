/**
 * App state: the open project plus everything about the view of it. Every change to the project goes through
 * `edit`, which records undo history and schedules a save, so nothing the user does is lost or unrecoverable.
 */
import type { AgentChange, AgentInfo, AgentView, Capability, Presence, ProjectSummary, SamStatus, ServiceInfo, Settings } from "@beatsheet/engine";
import {
  branchCut,
  cutOf,
  cutView,
  freshCut,
  parseFile,
  resolveTimeline,
  useTemplate as applyTemplate,
  withCut,
  type CutSpec,
  type Format,
  type Note,
  type NoteTarget,
  type Project,
  type ProjectFile,
  type SaidWord,
  type Timeline,
} from "@beatsheet/schema";
import { useSyncExternalStore } from "react";

export type Selection =
  | { kind: "shot"; id: string }
  | { kind: "asset"; id: string }
  | { kind: "line"; id: string }
  | { kind: "cue"; id: string }
  | { kind: "note"; id: string }
  | { kind: "cast"; id: string };

export type { ProjectSummary };

/** The live player, when one is on screen. While it exists it is the clock: play, pause and seeks go through it. */
export type PlayerHandle = { play(): void; pause(): void; toggle(): void; seekTo(frame: number): void; fps: number };
let player: PlayerHandle | undefined;
export function registerPlayer(p: PlayerHandle | undefined) {
  player = p;
}
export const hasPlayer = () => !!player;

export type State = {
  list: ProjectSummary[];
  /** The project list has loaded at least once (an empty list then means there are no projects). */
  listed: boolean;
  listError?: string;
  opening?: string;
  projectId?: string;
  /** The whole project file: every cut plus the shared footage and brief. */
  doc?: ProjectFile;
  /** The cut on screen. */
  cutId?: string;
  /** Editing the cut, or making stills and clips for it (the hash carries it: #project/cut/make). */
  mode: "edit" | "make";
  /**
   * Which of Make's pages the middle shows: the cut's shots to make, the cast and sets, or everything made. A shot,
   * cast member or take that's selected in Make opens large over it, and closing it comes back here.
   */
  makePage: "shots" | "cast" | "made";
  /** Make's panel on the right (the agent and notes) folded away, to give what's being made the room. */
  makeWide: boolean;
  /**
   * Where the person was before a link took them to another cut (a blockout's "Open it", a hand-off's "Watch it", the
   * agent's cut): the top bar offers the way back. Picking a cut from the cut menu forgets it.
   */
  back?: { cutId: string; mode: "edit" | "make"; makePage: "shots" | "cast" | "made"; selection?: Selection; playhead: number };
  /** The cut on screen together with the shared material; what views and edits work on. Always `cutView(doc, cutId)`. */
  project?: Project;
  /** Version of the file the open project came from; saves are refused if the file moved on. */
  version?: string;
  /** A short message about something that happened behind the user's back, like an agent's edit. */
  notice?: string;
  /** A word about an edit that just happened (or couldn't), shown for a moment in the timeline's toolbar. */
  hint?: string;
  loadError?: string[];
  /** Earlier and later versions of the whole file, for undo and redo. */
  past: ProjectFile[];
  future: ProjectFile[];
  save: "saved" | "dirty" | "saving" | "error";
  saveError?: string;
  saveConflict?: boolean;
  format: string;
  selection?: Selection;
  /** More shots selected with the one in `selection` (⇧-click for a run on a track, ⌘-click for one more). */
  also: string[];
  playhead: number;
  playing: boolean;
  /** How fast the player plays: 1, faster with L, backwards with J. */
  rate: number;
  /** The one part of the sound playing in the studio (a track, or voice, music or sfx); never saved. */
  solo?: string;
  /** The words said in the cut's clips (their transcripts), by asset, as of when each was transcribed or corrected. */
  said: Record<string, { at: string; words: SaidWord[] }>;
  /** In and out points marked on the cut (I and O): a stretch to take out, note or export. */
  marks: { in?: number; out?: number };
  /** In and out points marked on a clip in the Library (I and O while it's open), for putting that stretch in the cut. */
  source?: { asset: string; in?: number; out?: number };
  /** Timeline zoom in pixels per second; 0 means fit to width on next layout. */
  zoom: number;
  side: "inspect" | "notes" | "agent" | "script";
  /** Agent sessions that have beatsheet's tools loaded right now, hosted here or running in a terminal. */
  agents: Presence[];
  /** Hosted agent sessions, keyed by project id (or "" when projectless): each project has its own transcript, approvals and queue. */
  agentSessions: Record<string, AgentView>;
  /** The agent CLIs: which are installed and the models each offers. Loaded when first needed. */
  agentList?: AgentInfo[];
  agentListError?: string;
  newProjectOpen: boolean;
  /** How the new project starts, when that's already chosen: a dropped folder and/or a picked recipe template. */
  newProjectStart?: { folder?: string; recipe?: string; brandId?: string };
  /** The person's setup: default agent, services with keys, and what those let the agent do. */
  setup?: { settings: Settings; services: ServiceInfo[]; capabilities: Capability[]; vision?: { ok: boolean; detail: string }; sam?: SamStatus };
  settingsError?: string;
  /** The Settings dialog. First launch has a screen of its own instead. */
  settingsOpen: boolean;
  /** Which pane Settings opens on, when something asked for one (e.g. "voices"). */
  settingsPane?: string;
  /** The workspace Shared Library & cross-project import modal. */
  libraryOpen: boolean;
  brandsOpen?: boolean;
  initialGraphicId?: string;
  /** The Sound effects browser & audition modal. */
  soundsOpen: boolean;
  /** Initial tab for the Shared Library modal ("shared" or "projects"). */
  libraryTab?: "shared" | "projects";
  /** Version hash of workspace library.json, bumped on SSE "library" events and local library writes. */
  libraryVersion: string;
  /** Number of entries in the workspace shared library (for Home badge). */
  libraryCount: number;
  /** Bumped when the open project's scene code changes, so the player reloads its scenes. */
  codeVersion?: string;
  /** The note being written (or edited), and where on screen its editor sits. */
  noteDraft?: NoteDraft;
  /** Unsent text in the Agent composer, keyed by `${projectId}/${cutId}`, so switching modes or tabs never loses it. */
  agentDrafts: Record<string, string>;
};

/** A note in the making: what it's about, and for a new one when and where in the frame. */
export type NoteDraft = { id?: string; target: NoteTarget; at?: number; region?: Note["region"]; text: string; x: number; y: number };

export const EMPTY_AGENT: AgentView = { status: "off", items: [], approvals: [], queued: [] };

/** The hosted session for `projectId` (defaulting to the open project), always returning a stable reference when none is open. */
export const agentFor = (s: State, projectId = s.projectId): AgentView => s.agentSessions[projectId ?? ""] ?? EMPTY_AGENT;

let state: State = {
  list: [],
  listed: false,
  past: [],
  future: [],
  save: "saved",
  format: "",
  mode: "edit",
  makePage: "shots",
  makeWide: false,
  also: [],
  playhead: 0,
  playing: false,
  rate: 1,
  marks: {},
  said: {},
  zoom: 0,
  side: "agent",
  agents: [],
  agentSessions: {},
  newProjectOpen: false,
  settingsOpen: false,
  libraryOpen: false,
  soundsOpen: false,
  libraryVersion: "init",
  libraryCount: 0,
  agentDrafts: {},
};
const listeners = new Set<() => void>();

export const getState = () => state;
export function setState(patch: Partial<State> | ((s: State) => Partial<State>)) {
  state = { ...state, ...(typeof patch === "function" ? patch(state) : patch) };
  for (const l of listeners) l();
}
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};

/** Subscribe to one slice. The selector must return something stable (a field, not a new object). */
export function useStore<T>(select: (s: State) => T): T {
  return useSyncExternalStore(subscribe, () => select(state));
}

// ---- Timeline, resolved once per project version and format.
let tlCache: { project?: Project; format?: string; tl?: Timeline } = {};
export function timelineFor(project: Project, format: string): Timeline {
  if (tlCache.project !== project || tlCache.format !== format || !tlCache.tl) {
    tlCache = { project, format, tl: resolveTimeline(project, format) };
  }
  return tlCache.tl!;
}
export function useProject(): Project {
  const p = useStore((s) => s.project);
  if (!p) throw new Error("no project open");
  return p;
}
export function useTimeline(): Timeline {
  const project = useProject();
  const format = useStore((s) => s.format);
  return timelineFor(project, format);
}

// ---- Saving.
let saveTimer: ReturnType<typeof setTimeout> | undefined;
let saveInFlight: Promise<void> | undefined;
function scheduleSave() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => void saveNow(), 600);
}
async function saveNow() {
  if (saveInFlight || state.save !== "dirty") return;
  const { doc, projectId } = state;
  if (!doc || !projectId) return;
  setState({ save: "saving", saveError: undefined, saveConflict: false });
  const run = (async () => {
    try {
      const res = await fetch(`/api/projects/${projectId}`, {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ project: doc, version: state.version }),
      });
      if (res.status === 409) {
        // Don't silently replace the person's unsaved edit with an agent's newer version.
        setState({ save: "error", saveConflict: true, saveError: "The project changed on disk. Your edits are still open here." });
        return;
      }
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        const msg = body.issues?.map((i: { path: string; message: string }) => `${i.path}: ${i.message}`).join("\n");
        throw new Error(msg || body.error || `save failed (${res.status})`);
      }
      const { version } = (await res.json()) as { version: string };
      if (state.doc === doc) {
        setState({ save: "saved", saveError: undefined, version });
      } else {
        setState({ save: "dirty", saveError: undefined, version });
        scheduleSave();
      }
    } catch (err) {
      const msg = String(err instanceof Error ? err.message : err);
      setState({ save: "error", saveError: msg });
    }
  })();
  saveInFlight = run;
  try {
    await run;
  } finally {
    if (saveInFlight === run) saveInFlight = undefined;
  }
}

// Only the latest navigation may replace the editor. Flush at the point of leaving so even edits
// made while the next project was loading have reached disk.
let navigation = 0;
let listRequest = 0;
let settingsRequest = 0;
let agentListRequest = 0;
async function canLeave(request: number) {
  await actions.flushSave();
  if (request !== navigation) return false;
  if (state.save === "error" && !window.confirm(`Your last changes couldn't be saved${state.saveError ? ` (${state.saveError})` : ""}. Leave and discard those changes?`)) {
    if (state.projectId && state.cutId) showCut(state.projectId, state.cutId);
    setState({ opening: undefined });
    return false;
  }
  player?.pause();
  return true;
}

/** Folds one streamed change into the agent view. A view change carries every field but the transcript. */
function applyAgentChange(v: AgentView, c: AgentChange): AgentView {
  if (c.type === "view") {
    return {
      ...c.view,
      items: c.view.items ?? v.items,
      approvals: c.view.approvals ?? v.approvals,
      queued: c.view.queued ?? v.queued,
    };
  }
  if (c.type === "item") {
    const i = v.items.findIndex((x) => x.id === c.item.id);
    return { ...v, items: i < 0 ? [...v.items, c.item] : v.items.map((x, j) => (j === i ? c.item : x)) };
  }
  return {
    ...v,
    items: v.items.map((x) => {
      if (x.id !== c.itemId) return x;
      if (c.field === "text") return { ...x, text: (x.text ?? "") + c.delta };
      if (!c.field.startsWith("summary.")) return x;
      const n = Number(c.field.slice(8));
      const summary = [...(x.summary ?? [])];
      summary[n] = (summary[n] ?? "") + c.delta;
      return { ...x, summary };
    }),
  };
}

/** The cut to show for a project: the one asked for, else the one last looked at there, else the first. */
const rememberedCut = (id: string) => {
  try {
    return localStorage.getItem(`beatsheet.cut.${id}`) ?? undefined;
  } catch {
    return undefined;
  }
};
/**
 * Each cut has its own conversation: on opening a project/cut, its last conversation comes back (after a restart, say),
 * unless this project's agent is busy on another cut or it's already open. Other projects' running sessions are unaffected.
 */
function pickUpCut(project: string, cut: string) {
  const a = agentFor(state, project);
  const busy = a.status === "running" || a.status === "starting";
  if (busy || (a.project === project && a.cut === cut && a.status !== "off" && a.status !== "error")) return;
  void fetch("/api/agent/pickup", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ project, cut }) }).catch(() => {});
}

let listRefreshTimer: ReturnType<typeof setTimeout> | undefined;
/** Refreshes the project list shortly, so background projects' turns stay live without hammering the server mid-turn. */
function scheduleListRefresh() {
  clearTimeout(listRefreshTimer);
  listRefreshTimer = setTimeout(() => void actions.loadList(), 350);
}

const showCut = (projectId: string, cutId: string) => {
  try {
    localStorage.setItem(`beatsheet.cut.${projectId}`, cutId);
  } catch {
    // private window; it just won't remember
  }
  history.replaceState(null, "", `#${projectId}/${cutId}${state.mode === "make" ? "/make" : ""}`);
};

/** Puts a new version of the file on screen, keeping the cut and format when they still exist. */
function showDoc(doc: ProjectFile, patch: Partial<State> = {}): Partial<State> {
  const cutId = cutOf(doc, patch.cutId ?? state.cutId).id;
  const project = cutView(doc, cutId);
  const format = project.formats.some((f) => f.id === (patch.format ?? state.format)) ? (patch.format ?? state.format) : project.formats[0]!.id;
  return { ...patch, doc, cutId, project, format };
}

/**
 * Feedback can arrive on disk between edits. Carry those notes through undo and redo only if appending
 * review notes explains the entire change. Other external changes still invalidate local history.
 */
function historyAfterReviews(next: ProjectFile) {
  const { doc, past, future } = state;
  if (!doc || (!past.length && !future.length)) return;
  const additions = new Map<string, Note[]>();
  for (const cut of next.cuts) {
    const previous = doc.cuts.find((c) => c.id === cut.id);
    if (!previous) return;
    const added = cut.notes.slice(previous.notes.length);
    if (added.some((n) => n.author !== "reviewer" || !n.review || (n.target.kind !== "time" && n.target.kind !== "project"))) return;
    if (added.length) additions.set(cut.id, added);
  }
  if (!additions.size) return;
  const append = (file: ProjectFile): ProjectFile => ({
    ...file,
    cuts: file.cuts.map((cut) => {
      const added = additions.get(cut.id);
      if (!added) return cut;
      // An older snapshot may still contain a deleted note whose number was reused.
      const ids = new Set(cut.notes.map((n) => n.id));
      let k = ids.size + 1;
      const notes = [...cut.notes];
      for (const n of added) {
        let id = n.id;
        while (ids.has(id)) id = `n${k++}`;
        ids.add(id);
        notes.push(id === n.id ? n : { ...n, id });
      }
      return { ...cut, notes };
    }),
  });
  // Compare both files in schema order. Local edits may have reordered object keys before saving.
  const expected = parseFile(append(doc));
  if (!expected.ok || JSON.stringify(expected.file) !== JSON.stringify(next)) return;
  return { past: past.map(append), future: future.map(append) };
}

/** Open any new cut as a single undoable edit. A selection or in/out range belongs to the previous cut. */
function openCreatedCut(doc: ProjectFile, projectId: string, { file, cut }: ReturnType<typeof branchCut>) {
  player?.pause();
  setState({
    ...showDoc(file, { cutId: cut.id, selection: undefined, also: [], marks: {}, playhead: 0, playing: false, zoom: 0, back: undefined }),
    past: [...state.past.slice(-99), doc], future: [], save: "dirty",
  });
  showCut(projectId, cut.id);
  scheduleSave();
  return cut.id;
}

// ---- Actions.
/** Engine jobs the studio started that change the project; see actions.quietly. */
let quiet = 0;

export const actions = {
  async loadAgents() {
    const res = await fetch("/api/agents");
    if (res.ok) setState({ agents: (await res.json()) as Presence[] });
  },
  setAgents(agents: Presence[]) {
    setState({ agents });
  },
  async loadAgent() {
    const res = await fetch("/api/agent");
    if (res.ok) {
      const raw = (await res.json()) as Record<string, AgentView>;
      const agentSessions: Record<string, AgentView> = {};
      for (const [k, view] of Object.entries(raw)) {
        if (!view || typeof view !== "object") continue;
        agentSessions[k] = { ...view, queued: view.queued ?? [] };
      }
      setState({ agentSessions });
    }
  },
  /**
   * Checks which agent CLIs are installed, then what models they offer. The first answer comes at once; the models
   * follow, since starting each CLI to ask takes a moment.
   */
  async loadAgentList() {
    const request = ++agentListRequest;
    setState({ agentListError: undefined });
    for (const quick of [true, false]) {
      try {
        const res = await fetch(quick ? "/api/agent/list?quick" : "/api/agent/list", { signal: AbortSignal.timeout(quick ? 5_000 : 30_000) });
        const list = res.ok && await res.json();
        if (!Array.isArray(list) || !list.length || !list.every((a) => a?.id && a.label && typeof a.installed === "boolean")) throw new Error();
        if (request !== agentListRequest) return;
        setState({ agentList: list, agentListError: undefined });
      } catch {
        if (request !== agentListRequest) return;
        // The full lookup can recover a failed quick check. Keep any working cards on screen.
        if (!quick) setState({ agentListError: state.agentList ? "Couldn’t refresh agents and models." : "Couldn’t load agents." });
      }
    }
  },
  applyAgent(change: AgentChange) {
    const key = change.project ?? (change.type === "view" ? change.view.project : undefined) ?? "";
    let backgroundSettled = false;
    setState((s) => {
      const prev = s.agentSessions[key] ?? EMPTY_AGENT;
      const next = applyAgentChange(prev, change);
      if (key && key !== s.projectId && prev.status === "running" && next.status !== "running") backgroundSettled = true;
      const sessions = { ...s.agentSessions };
      if (next.status === "off" && !next.items.length && !next.approvals.length && !next.queued.length) delete sessions[key];
      else sessions[key] = next;
      return { agentSessions: sessions };
    });
    if (backgroundSettled) scheduleListRefresh();
  },
  setAgentDraft(key: string, text: string) {
    setState((s) => {
      if ((s.agentDrafts[key] ?? "") === text) return {};
      const next = { ...s.agentDrafts };
      if (text) next[key] = text;
      else delete next[key];
      return { agentDrafts: next };
    });
  },
  /** Asks a project's hosted agent to do something; defaults to the open project when `body.project` is omitted. */
  async agentCommand(command: "start" | "resume" | "send" | "send-now" | "unqueue" | "interrupt" | "approval" | "stop", body: Record<string, unknown> = {}) {
    const payload = state.projectId && body.project === undefined ? { project: state.projectId, ...body } : body;
    const res = await fetch(`/api/agent/${command}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(payload) });
    if (!res.ok) {
      const out = (await res.json().catch(() => ({}))) as { error?: string };
      setState({ notice: `Agent: ${out.error ?? "that didn't go through"}` });
    }
  },
  async loadSettings() {
    const request = ++settingsRequest;
    setState({ settingsError: undefined });
    try {
      const res = await fetch("/api/settings", { signal: AbortSignal.timeout(30_000) });
      const setup = res.ok && await res.json();
      if (!setup?.settings?.checks || !Array.isArray(setup.services) || !Array.isArray(setup.capabilities)) throw new Error();
      if (setup.settings.setupDone !== undefined && typeof setup.settings.setupDone !== "boolean") throw new Error();
      if (request === settingsRequest) setState({ setup, settingsError: undefined });
    } catch {
      if (request === settingsRequest) setState({ settingsError: state.setup ? "Couldn’t refresh settings." : "Couldn’t load settings." });
    }
  },
  setSettingsOpen(open: boolean, pane?: string) {
    setState({ settingsOpen: open, settingsPane: open ? pane : undefined });
    if (open) void actions.loadSettings();
  },
  setNewProjectOpen(open: boolean, start?: State["newProjectStart"]) {
    setState({ newProjectOpen: open, newProjectStart: open ? start : undefined });
  },
  setLibraryOpen(open: boolean, tab?: "shared" | "projects") {
    setState({ libraryOpen: open, libraryTab: open ? tab : undefined });
  },
  setSoundsOpen(open: boolean) {
    setState({ soundsOpen: open });
  },
  async loadLibraryCount() {
    const res = await fetch("/api/library").catch(() => undefined);
    if (!res?.ok) return;
    const j = (await res.json()) as { entries?: unknown[]; version?: string };
    setState({ libraryCount: j.entries?.length ?? 0, ...(j.version ? { libraryVersion: j.version } : {}) });
  },
  setLibraryVersion(version: string) {
    setState({ libraryVersion: version });
    void actions.loadLibraryCount();
  },
  /** Saves now instead of waiting for the debounce, so the server sees every edit before acting on the project. */
  async flushSave() {
    // An edit can arrive during a PUT. Drain the newer document with the version that PUT returned.
    while (saveInFlight || (state.save === "dirty" && state.doc && state.projectId)) {
      clearTimeout(saveTimer);
      await (saveInFlight ?? saveNow());
    }
  },
  async retrySave() {
    if (state.save !== "error" || state.saveConflict) return;
    setState({ save: "dirty" });
    await actions.flushSave();
  },
  async loadList() {
    const request = ++listRequest;
    try {
      const res = await fetch("/api/projects");
      const list = res.ok && await res.json();
      if (!Array.isArray(list)) throw new Error();
      if (request === listRequest) setState({ list, listed: true, listError: undefined });
    } catch {
      if (request === listRequest) setState({ listError: state.listed ? "Couldn’t refresh your projects." : "Couldn’t load your projects." });
    }
  },

  async open(id: string, cut?: string, mode: State["mode"] = "edit") {
    const request = ++navigation;
    if (state.projectId === id && state.doc) {
      setState({ opening: undefined });
      if (cut) actions.setCut(cut);
      actions.setMode(mode);
      return;
    }
    setState({ opening: id });
    let body: { project: unknown; version: string };
    try {
      const res = await fetch(`/api/projects/${id}`);
      if (!res.ok) throw new Error(res.status === 404 ? "The project was moved or deleted." : `The studio returned an error (${res.status}).`);
      body = await res.json();
    } catch (err) {
      if (request !== navigation) return;
      if (state.projectId && state.cutId) showCut(state.projectId, state.cutId);
      else history.replaceState(null, "", location.pathname + location.search);
      setState({ opening: undefined, notice: `Couldn’t open ${state.list.find((p) => p.id === id)?.title ?? id}. ${err instanceof Error ? err.message : ""}` });
      return;
    }
    if (request !== navigation || !(await canLeave(request))) return;
    const parsed = parseFile(body.project);
    if (!parsed.ok) {
      setState({ projectId: id, opening: undefined, doc: undefined, project: undefined, save: "saved", saveError: undefined, loadError: parsed.issues.map((i) => `${i.path}: ${i.message}`) });
      return;
    }
    const doc = parsed.file;
    const cutId = cutOf(doc, cut ?? rememberedCut(id)).id;
    const p = cutView(doc, cutId);
    setState({
      projectId: id,
      opening: undefined,
      brandsOpen: false,
      doc,
      cutId,
      project: p,
      version: body.version,
      notice: undefined,
      loadError: undefined,
      past: [],
      future: [],
      save: "saved",
      saveError: undefined,
      saveConflict: false,
      format: p.formats[0]!.id,
      selection: undefined,
      also: [],
      marks: {},
      said: {},
      source: undefined,
      playhead: 0,
      playing: false,
      rate: 1,
      zoom: 0,
      mode,
      makePage: "shots",
      back: undefined,
    });
    showCut(id, cutId);
    pickUpCut(id, cutId);
  },

  /** Back to the list of projects. A hosted agent keeps working on its project meanwhile. */
  async goHome() {
    if (!(await canLeave(++navigation))) return;
    setState({
      projectId: undefined,
      opening: undefined,
      doc: undefined,
      cutId: undefined,
      project: undefined,
      version: undefined,
      loadError: undefined,
      notice: undefined,
      past: [],
      future: [],
      save: "saved",
      saveError: undefined,
      saveConflict: false,
      selection: undefined,
      playing: false,
      playhead: 0,
      noteDraft: undefined,
      back: undefined,
    });
    history.replaceState(null, "", location.pathname + location.search);
    await actions.loadList();
  },

  /** Moves a project's folder to the Trash (its footage stays where it is). Returns why, if it couldn't. */
  async trashProject(id: string): Promise<string | undefined> {
    const res = await fetch(`/api/projects/${id}`, { method: "DELETE" });
    if (!res.ok) return ((await res.json().catch(() => ({}))) as { error?: string }).error ?? "Couldn't move it to the Trash";
    await actions.loadList();
  },

  /** Edit the cut, or make stills and clips for it. */
  setMode(mode: State["mode"]) {
    if (mode === state.mode || !state.projectId) return;
    if (mode === "make") player?.pause();
    // A shot to make or a cast member that's selected comes along and opens in Make; anything else is left behind, so
    // Make opens on its pages.
    const s = state.selection;
    const shot = s?.kind === "shot" ? state.project?.shots.find((x) => x.id === s.id) : undefined;
    const opens = s?.kind === "cast" || shot?.content.kind === "placeholder" || shot?.content.kind === "generated";
    setState({ mode, playing: false, ...(mode === "make" && !opens ? { selection: undefined, also: [] } : {}) });
    showCut(state.projectId, state.cutId!);
  },
  /** Shows one of Make's pages, closing whatever was open large over it. */
  setMakePage(makePage: State["makePage"]) {
    setState({ makePage, selection: undefined, also: [] });
  },
  /** Opens a cast member in Make → Cast & sets, flipping over from Edit so creation has full room. */
  openCast(id: string) {
    if (state.mode !== "make") player?.pause();
    setState({ mode: "make", makePage: "cast", selection: { kind: "cast", id }, also: [], playing: false });
    if (state.projectId && state.cutId) showCut(state.projectId, state.cutId);
  },
  setMakeWide(makeWide: boolean) {
    setState({ makeWide });
  },
  /** Shows another cut of the open project, chosen from the cut menu: there's no way back to offer. */
  setCut(cutId: string) {
    const { doc, projectId } = state;
    if (!doc || !projectId || cutId === state.cutId) return;
    player?.pause();
    setState(showDoc(doc, { cutId, selection: undefined, also: [], marks: {}, playhead: 0, playing: false, zoom: 0, back: undefined }));
    showCut(projectId, state.cutId!);
    pickUpCut(projectId, state.cutId!);
  },
  /** Follows a link to another cut, remembering where the person was so the top bar can take them back. */
  visitCut(cutId: string) {
    const { cutId: from, mode, makePage, selection, playhead } = state;
    if (!from || cutId === from) return;
    actions.setCut(cutId);
    if (state.cutId === cutId) setState({ back: { cutId: from, mode, makePage, selection, playhead } });
  },
  /** Back to the cut a link came from: the same mode, page, selection and moment. */
  goBack() {
    const b = state.back;
    if (!b || !state.doc?.cuts.some((c) => c.id === b.cutId)) return setState({ back: undefined });
    actions.setCut(b.cutId);
    actions.setMode(b.mode);
    setState({ makePage: b.makePage, selection: b.selection, also: [], playhead: b.playhead });
    // The preview holds the other cut's player until it re-renders (seeking that one past its end puts the playhead
    // back to 0), so the player is moved once this cut's is on screen.
    requestAnimationFrame(() => actions.seek(b.playhead));
  },
  /** Opens the note editor about `target` near (x, y), or on an existing note to change its text. */
  noteOn(target: NoteTarget, pos: { x: number; y: number }, extra: { id?: string; at?: number; region?: Note["region"]; text?: string } = {}) {
    setState({ noteDraft: { target, text: extra.text ?? "", x: pos.x, y: pos.y, id: extra.id, at: extra.at, region: extra.region } });
  },
  closeNote() {
    setState({ noteDraft: undefined });
  },
  /**
   * Keeps the note: attached to the next message (it goes when the person sends), not sent on its own. Notes on the
   * timeline remember the playhead and format they were made at.
   */
  saveNote(text: string) {
    const d = state.noteDraft;
    if (!d) return;
    setState({ noteDraft: undefined });
    if (!text.trim()) return;
    actions.edit((p) => {
      if (d.id) {
        const n = p.notes.find((x) => x.id === d.id);
        if (n) n.text = text.trim();
        return;
      }
      let k = p.notes.length + 1;
      while (p.notes.some((x) => x.id === `n${k}`)) k++;
      const onTimeline = d.target.kind !== "asset" && d.target.kind !== "project";
      p.notes.push({
        id: `n${k}`,
        text: text.trim(),
        status: "queued",
        target: d.target,
        at: d.at ?? (onTimeline ? Math.round(state.playhead * 100) / 100 : undefined),
        region: d.region,
        format: onTimeline ? state.format : undefined,
        author: "you",
        createdAt: new Date().toISOString(),
      });
    });
  },
  removeNote(id: string) {
    actions.edit((p) => void (p.notes = p.notes.filter((n) => n.id !== id)));
  },

  /** A new cut copied from another (the one on screen unless `from` says), which then shows. Returns its id. */
  branchCut(name: string, opts: { from?: string; spec?: CutSpec; note?: string } = {}): string | undefined {
    const { doc, cutId, projectId } = state;
    if (!doc || !cutId || !projectId) return;
    const r = branchCut(doc, opts.from ?? cutId, { name, spec: opts.spec, origin: { by: "you", note: opts.note } });
    return openCreatedCut(doc, projectId, r);
  },
  /**
   * A new cut from scratch beside the one on screen, which then shows: no shots and no music, a blank slate for the
   * agent (or the person) to choose footage and a song for. Returns its id.
   */
  freshCut(name: string, opts: { formats: Format[]; spec: CutSpec; note?: string }): string | undefined {
    const { doc, cutId, projectId } = state;
    if (!doc || !cutId || !projectId) return;
    const r = freshCut(doc, cutId, { name, formats: opts.formats, spec: opts.spec, origin: { by: "you", note: opts.note } });
    return openCreatedCut(doc, projectId, r);
  },
  cutFromTemplate(templateId: string, name: string, replacements: Record<string, string>) {
    const { doc, projectId } = state;
    if (!doc || !projectId) return;
    return openCreatedCut(doc, projectId, applyTemplate(doc, templateId, name, replacements));
  },
  /** Renames any cut, not just the one on screen. */
  renameCut(cutId: string, name: string) {
    const { doc } = state;
    if (!doc || !name.trim()) return;
    const next = { ...doc, cuts: doc.cuts.map((c) => (c.id === cutId ? { ...c, name: name.trim() } : c)) };
    setState({ ...showDoc(next), past: [...state.past.slice(-99), doc], future: [], save: "dirty" });
    scheduleSave();
  },
  /** Removes a cut (never the last one); its notes go with it. Undo brings it back. */
  deleteCut(cutId: string) {
    const { doc, projectId } = state;
    if (!doc || !projectId || doc.cuts.length < 2) return;
    const next = { ...doc, cuts: doc.cuts.filter((c) => c.id !== cutId) };
    setState({ ...showDoc(next, cutId === state.cutId ? { cutId: next.cuts[0]!.id, selection: undefined, playhead: 0 } : {}), past: [...state.past.slice(-99), doc], future: [], save: "dirty" });
    showCut(projectId, state.cutId!);
    scheduleSave();
  },

  /** Re-reads the open project from disk, keeping the view (format, stage, selection, playhead). */
  async reload(notice?: string, discard = false) {
    const { projectId: id, doc } = state;
    if (!id || (state.save !== "saved" && !discard)) return;
    const res = await fetch(`/api/projects/${id}`);
    if (!res.ok) throw new Error(`Couldn't reload the project (${res.status})`);
    const body = (await res.json()) as { project: unknown; version: string };
    if (id !== state.projectId || doc !== state.doc || saveInFlight) return;
    const parsed = parseFile(body.project);
    if (!parsed.ok) {
      setState({ loadError: parsed.issues.map((i) => `${i.path}: ${i.message}`) });
      return;
    }
    const history = !discard && historyAfterReviews(parsed.file);
    setState(showDoc(parsed.file, { version: body.version, past: history ? history.past : [], future: history ? history.future : [], save: "saved", saveError: undefined, saveConflict: false, notice }));
  },
  /**
   * Runs something the studio asked the engine to do to the project (save a recording, voice the narration): the
   * change it makes on disk reloads quietly, without saying the project changed outside the studio.
   */
  async quietly<T>(fn: () => Promise<T>): Promise<T> {
    quiet++;
    try {
      return await fn();
    } finally {
      setTimeout(() => quiet--, 2000);
    }
  },
  /** Called when a project file changes on disk; ignores our own saves. */
  externalChange(id: string, version: string) {
    // On the project list, the cards show turns and footage, so any project changing refreshes them.
    if (!state.projectId) return void actions.loadList();
    if (id !== state.projectId) {
      scheduleListRefresh();
      return;
    }
    if (version === state.version) return;
    if (state.save !== "saved") return; // keep unsaved edits visible, including after a failed save
    // The agent working on this project is expected to change things; say so only if its tab isn't already showing that.
    const working = agentFor(state, id).status === "running";
    if (quiet) return void actions.reload();
    void actions.reload(working ? (state.side === "agent" ? undefined : "The agent changed the project.") : "Updated from disk: the project was changed outside the studio.");
  },
  dismissNotice() {
    setState({ notice: undefined });
  },

  /** The one way to change the project: mutate a copy of the cut on screen, keep the old file for undo, save soon. */
  edit(fn: (draft: Project) => void) {
    const { doc, project } = state;
    if (!doc || !project) return;
    const draft = structuredClone(project);
    fn(draft);
    setState({ ...showDoc(withCut(doc, draft)), past: [...state.past.slice(-99), doc], future: [], save: "dirty" });
    scheduleSave();
  },
  /** Like edit, for a change that reaches every cut (a cast id their prompts use). */
  editFile(fn: (draft: ProjectFile) => void) {
    const { doc } = state;
    if (!doc) return;
    const draft = structuredClone(doc);
    fn(draft);
    setState({ ...showDoc(draft), past: [...state.past.slice(-99), doc], future: [], save: "dirty" });
    scheduleSave();
  },
  undo() {
    const prev = state.past.at(-1);
    if (!prev || !state.doc) return;
    setState({ ...showDoc(prev), past: state.past.slice(0, -1), future: [state.doc, ...state.future], save: "dirty" });
    scheduleSave();
  },
  redo() {
    const next = state.future[0];
    if (!next || !state.doc) return;
    setState({ ...showDoc(next), past: [...state.past, state.doc], future: state.future.slice(1), save: "dirty" });
    scheduleSave();
  },

  /**
   * Selects one thing, or a shot and `also` more with it. Stays on whichever right-hand tab is open (so clicking around
   * the timeline never pulls you away from the Agent); pass `{ inspect: true }` when an action specifically opens the
   * item in Inspect (e.g. picking a clip in Media, double-clicking a shot, or creating a new cast member).
   */
  select(selection: Selection | undefined, also: string[] = [], opts?: { inspect?: boolean }) {
    setState({ selection, also, side: opts?.inspect && selection && selection.kind !== "note" && state.mode === "edit" ? "inspect" : state.side });
  },
  /** Adds a shot to the selection or takes it out (⌘-click), or selects the run from the selected one to it (⇧-click). */
  selectMore(id: string, how: "toggle" | "run") {
    const sel = state.selection;
    if (sel?.kind !== "shot") return actions.select({ kind: "shot", id });
    if (how === "toggle") {
      if (sel.id === id) {
        const [next, ...rest] = state.also;
        return setState(next ? { selection: { kind: "shot", id: next }, also: rest } : { selection: undefined, also: [] });
      }
      return setState({ also: state.also.includes(id) ? state.also.filter((x) => x !== id) : [...state.also, id] });
    }
    const p = state.project;
    const a = p?.shots.find((s) => s.id === sel.id);
    const b = p?.shots.find((s) => s.id === id);
    if (!p || !a || !b || a.track !== b.track) return actions.select({ kind: "shot", id });
    const tl = timelineFor(p, state.format);
    const at = (x: string) => tl.shots.find((r) => r.id === x)?.start ?? NaN;
    const [lo, hi] = [Math.min(at(a.id), at(b.id)), Math.max(at(a.id), at(b.id))];
    setState({ also: tl.shots.filter((r) => r.track === a.track && r.id !== a.id && r.start >= lo - 1e-3 && r.start <= hi + 1e-3).map((r) => r.id) });
  },
  /**
   * Fetches the words of the transcribed clips the cut plays, each once per version of its transcript (a correction
   * changes it), for the Script tab and for captions of what's said on camera.
   */
  async loadSaid() {
    const { project, projectId } = state;
    if (!project || !projectId) return;
    const used = new Set(project.shots.flatMap((s) => (s.content.kind === "clip" ? [s.content.asset] : [])));
    // Other cameras on the same event: a camera without a transcript is heard through theirs.
    const groups = new Set(project.assets.filter((a) => used.has(a.id) && a.angle).map((a) => a.angle!.group));
    for (const a of project.assets) if (a.angle && groups.has(a.angle.group)) used.add(a.id);
    const want = project.assets.filter((a) => used.has(a.id) && a.transcript && state.said[a.id]?.at !== a.transcript.at);
    for (const a of want) {
      const res = await fetch(`/api/projects/${projectId}/transcripts/${a.id}`).catch(() => undefined);
      if (!res?.ok || state.projectId !== projectId) continue;
      const t = (await res.json()) as { words: SaidWord[] };
      setState({ said: { ...state.said, [a.id]: { at: a.transcript!.at, words: t.words } } });
    }
  },
  /** Plays at a speed (negative plays backwards); 0 pauses. */
  shuttle(rate: number) {
    if (!rate) {
      setState({ rate: 1 });
      if (state.playing) actions.togglePlay();
      return;
    }
    setState({ rate });
    if (!state.playing) actions.togglePlay();
  },
  seek(t: number) {
    const p = state.project;
    const max = p ? timelineFor(p, state.format).duration : 0;
    const playhead = Math.max(0, Math.min(Number.isFinite(max) ? max : t, t));
    setState({ playhead });
    player?.seekTo(Math.round(playhead * player.fps));
  },
  togglePlay() {
    const p = state.project;
    if (!p) return;
    if (player) {
      const end = timelineFor(p, state.format).duration;
      if (!state.playing && state.playhead >= end - 0.05) actions.seek(0);
      player.toggle();
      return;
    }
    const end = timelineFor(p, state.format).duration;
    if (!state.playing && state.playhead >= end - 0.01) setState({ playhead: 0 });
    setState({ playing: !state.playing });
  },
  /** Switches format and keeps the playhead on the same moment: same line (or music section) and offset into it. */
  setFormat(format: string) {
    const p = state.project;
    if (!p) return;
    const from = timelineFor(p, state.format);
    const to = timelineFor(p, format);
    const t = state.playhead;
    let next = Math.min(t, to.duration);
    const line = [...from.lines].reverse().find((l) => l.start <= t);
    const sec = [...from.sections].reverse().find((s) => s.start <= t);
    const sameLine = line && to.lines.find((l) => l.id === line.id);
    const sameSec = sec && to.sections.find((s) => s.id === sec.id);
    if (line && sameLine) next = sameLine.start + (t - line.start);
    else if (sec && sameSec) next = sameSec.start + (t - sec.start);
    setState({ format, zoom: 0, playhead: Math.max(0, Math.min(next, to.duration)) });
  },
  setZoom(zoom: number) {
    // The timeline bounds the scale to its viewport. A long cut can fit at less than one pixel per second.
    setState({ zoom });
  },
  setSide(side: State["side"]) {
    setState({ side });
  },
};
