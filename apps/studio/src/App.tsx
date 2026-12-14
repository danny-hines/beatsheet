import type { AgentChange, Presence } from "@beatsheet/engine";
import { useEffect } from "react";
import { TopBar } from "./components/Chrome";
import { CastLibraryModal } from "./components/CastLibraryModal";
import { Brands } from "./components/Brands";
import { insertGraphic } from "./brands";
import { SoundBrowser } from "./components/SoundBrowser";
import { Home } from "./components/Home";
import { Library } from "./components/Library";
import { MakeView } from "./components/Make";
import { Shortcuts } from "./components/Dialogs";
import { NotePopover } from "./components/NoteEditor";
import { NewProjectDialog } from "./components/NewProject";
import { SettingsDialog, SetupScreen } from "./components/Setup";
import { SidePanel } from "./components/Side";
import { Timeline } from "./components/Timeline";
import { Preview, Transport } from "./components/Preview";
import { useTurn } from "./components/Turn";
import { clearMarks, copySelected, deleteSelected, duplicate, mark, nudge, paste, selectTrack, shuttleKey, slip, sourceClock, splitHere } from "./editing";
import { desktop, isTyping, noteHere, pictureTrack, WINDOWS } from "./lib";
import { angleKey } from "./multicam";
import { overlayOpen } from "./shortcuts";
import { useReviewSync } from "./reviewSync";
import { actions, getState, hasPlayer, setState, timelineFor, useStore } from "./store";
import { Icon } from "./components/Icon";
import { Notice } from "./components/ui";

export function App() {
  const project = useStore((s) => s.project);
  const loadError = useStore((s) => s.loadError);
  const newProjectOpen = useStore((s) => s.newProjectOpen);
  const settingsOpen = useStore((s) => s.settingsOpen);
  const libraryOpen = useStore((s) => s.libraryOpen);
  const brandsOpen = useStore((s) => s.brandsOpen);
  const initialGraphicId = useStore((s) => s.initialGraphicId);
  const soundsOpen = useStore((s) => s.soundsOpen);
  const setup = useStore((s) => s.setup);
  const settingsLoaded = useStore((s) => s.settingsLoaded);
  const mode = useStore((s) => s.mode);
  const makeWide = useStore((s) => s.makeWide);

  useEffect(() => {
    // The app opens on the list of projects; a link to one (#project, #project/cut or #project/cut/make, as after a
    // reload) opens it.
    void actions.loadList();
    void actions.loadLibraryCount();
    const modeOf = (m?: string) => (m === "make" ? "make" : "edit");
    const [hashId, hashCut, hashMode] = location.hash.slice(1).split("/");
    if (hashId) void actions.open(hashId, hashCut, modeOf(hashMode));
    const onHash = () => {
      const [id, cut, mode] = location.hash.slice(1).split("/");
      if (!id) return void (getState().projectId && actions.goHome());
      if (id !== getState().projectId) return void actions.open(id, cut, modeOf(mode));
      if (cut && cut !== getState().cutId) actions.setCut(cut);
      actions.setMode(modeOf(mode));
    };
    window.addEventListener("hashchange", onHash);
    // Live updates from the engine: project files changed on disk, agent sessions, the hosted agent's progress.
    const events = new EventSource("/api/events");
    const on = <T,>(name: string, fn: (data: T) => void) => events.addEventListener(name, (e) => fn(JSON.parse((e as MessageEvent).data) as T));
    on<{ id: string; version: string }>("changed", (d) => actions.externalChange(d.id, d.version));
    // A scene's code changed (the agent wrote it): the player reloads that project's scenes.
    on<{ id: string; version: string }>("code", (d) => d.id === getState().projectId && setState({ codeVersion: d.version }));
    on<{ version: string }>("library", (d) => actions.setLibraryVersion(d.version));
    on<Presence[]>("agents", (agents) => actions.setAgents(agents));
    on<AgentChange>("agent", (change) => actions.applyAgent(change));
    // The stream reconnects by itself; anything missed while it was down is fetched again.
    events.addEventListener("open", () => {
      void actions.loadAgent();
      const { projectId, version } = getState();
      if (projectId) void fetch(`/api/projects/${projectId}`).then(async (r) => r.ok && actions.externalChange(projectId, ((await r.json()) as { version: string }).version ?? version!));
    });
    // New projects can appear from the CLI or an agent; pick them up when the window comes back.
    const onFocus = () => {
      void actions.loadList();
      void actions.loadLibraryCount();
    };
    window.addEventListener("focus", onFocus);
    void actions.loadSettings();
    // The Mac app's menu.
    const offMenu = desktop?.onMenu((command) => {
      if (overlayOpen()) return;
      if (command === "new-project") actions.setNewProjectOpen(true);
      else if (command === "home") void actions.goHome();
      else if (command === "settings") actions.setSettingsOpen(true);
      else if (command === "add-footage") window.dispatchEvent(new CustomEvent("beatsheet:add-footage"));
      else if (command === "add-footage-folder") window.dispatchEvent(new CustomEvent("beatsheet:add-footage-folder"));
      else if (command === "export") window.dispatchEvent(new CustomEvent("beatsheet:export"));
      else if (command === "new-cut") window.dispatchEvent(new CustomEvent("beatsheet:new-cut"));
      else if (command.startsWith("record-")) window.dispatchEvent(new CustomEvent("beatsheet:record", { detail: command.slice("record-".length) }));
    });
    if (desktop) document.documentElement.classList.add("desktop");
    if (desktop && WINDOWS) document.documentElement.classList.add("win");
    // html.fullscreen: the Mac's window buttons are hidden, so the top bar needn't leave them room.
    const offFullScreen = desktop?.onFullScreen?.((on) => document.documentElement.classList.toggle("fullscreen", on));
    void actions.loadAgent().then(() => {
      if (Object.values(getState().agentSessions).some((v) => v.agent)) void actions.loadAgentList();
    });
    return () => {
      window.removeEventListener("hashchange", onHash);
      window.removeEventListener("focus", onFocus);
      events.close();
      offMenu?.();
      offFullScreen?.();
    };
  }, []);
  usePlayback();
  useKeys();
  useReviewSync();

  // Nothing until the settings answer, so first launch doesn't flash the editor before its own screen.
  if (!settingsLoaded) return null;
  if (setup && !setup.settings.setupDone) return <SetupScreen setup={setup} />;
  if (loadError) {
    return (
      <div className="fatal">
        <h2>This project file doesn't validate</h2>
        <pre>{loadError.join("\n")}</pre>
        <button onClick={() => void actions.goHome()}><Icon name="back" size={12} /> All projects</button>
      </div>
    );
  }
  const overlays = (
    <>
      {newProjectOpen && <NewProjectDialog />}
      {settingsOpen && <SettingsDialog />}
      {libraryOpen && <CastLibraryModal />}
      {project && brandsOpen && <Brands key={project.id} initialGraphicId={initialGraphicId} onClose={() => setState({brandsOpen:false})} onInsert={insertGraphic} />}
      {soundsOpen && <SoundBrowser />}
      <NotePopover />
      <Shortcuts />
    </>
  );
  if (!project) {
    return (
      <>
        <Home />
        {overlays}
      </>
    );
  }
  // Media on the left, the cut in the middle, the agent and notes on the right. Making stills and clips takes the
  // middle over: the shots to make, the cast, what's been made, and whichever of them is open (with the right-hand
  // panel folded away when that needs the room). Keep Library, SidePanel and overlays at stable child positions so
  // switching between Edit and Make never unmounts the agent conversation or composer.
  return (
    <div className={mode === "make" ? `app make ${makeWide ? "wide" : ""}` : "app"}>
      <TopBar />
      <Library />
      {mode === "make" ? (
        <MakeView />
      ) : (
        <>
          <main className="main">
            <Notice />
            <div className="player">
              <PlayerOrWaiting />
            </div>
          </main>
          <Timeline />
        </>
      )}
      <aside className="side">
        <SidePanel />
      </aside>
      {overlays}
    </div>
  );
}

/** The cut, or while it has no shots yet, what's happening instead of a black frame. */
function PlayerOrWaiting() {
  const empty = useStore((s) => !s.project?.shots.length);
  const hasMedia = useStore((s) => s.project?.assets.some((a) => a.kind === "video" || a.kind === "image"));
  const t = useTurn();
  // A turn on another cut says nothing about this one.
  const mine = !t.elsewhere;
  if (!empty) {
    return (
      <>
        <Preview />
        <Transport />
      </>
    );
  }
  return (
    <div className="player-waiting">
      {mine && t.who === "agent" && t.interrupted ? (
        <>
          <p>
            <strong>{t.name}</strong> stopped partway through its turn.
          </p>
          <p className="dim small">Carry on, or take the turn back, in the panel on the right.</p>
        </>
      ) : mine && t.who === "agent" ? (
        <>
          <span className="dots" />
          <p>
            <strong>{t.name}</strong> is {t.line}.
          </p>
          <p className="dim small">Your cut shows up here as soon as there is one. Nothing is needed from you yet.</p>
        </>
      ) : (mine && t.ask) || (t.who === "agent" && t.elsewhere && !t.interrupted) ? (
        <>
          <p>{mine ? `${t.name} needs your input.` : `${t.name} is working on “${t.elsewhere?.name}”.`}</p>
          <button onClick={() => { if (t.elsewhere) actions.visitCut(t.elsewhere.id); actions.setSide("agent"); }}>Open Agent</button>
        </>
      ) : (
        <>
          <Icon name="screen" size={28} className="dim" />
          <h2>Start your cut</h2>
          <p className="dim">
            {hasMedia ? "Drag a clip from Media to the timeline, or describe the cut you want." : "Add clips and photos, or tell the agent what to make."}
          </p>
          <div className="waiting-actions">
            <button className="primary" onClick={() => {
              actions.setSide("agent");
              requestAnimationFrame(() => document.querySelector<HTMLTextAreaElement>(".agent-compose textarea")?.focus());
            }}>
              <Icon name="talk" size={14} /> Describe your video
            </button>
            <button onClick={() => window.dispatchEvent(new CustomEvent("beatsheet:add-footage"))}>
              <Icon name="folder" size={14} /> Add footage
            </button>
          </div>
        </>
      )}
    </div>
  );
}

/** Advances the playhead in real time while playing, when no live player is on screen. */
function usePlayback() {
  const playing = useStore((s) => s.playing);
  useEffect(() => {
    if (!playing) return;
    let last = performance.now();
    let raf = 0;
    const tick = (now: number) => {
      const s = getState();
      if (!s.project || hasPlayer()) return; // the live player keeps time while it's on screen
      const end = timelineFor(s.project, s.format).duration;
      const t = s.playhead + (now - last) / 1000;
      last = now;
      if (t >= end) {
        setState({ playhead: end, playing: false });
        return;
      }
      setState({ playhead: t });
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [playing]);
}

function useKeys() {
  useEffect(() => {
    // Tab followed by Space activates a button. Clicking a tool with the mouse
    // should leave Space available for playback, especially after Delete.
    let keyboardControl: Element | undefined;
    const onFocus = (e: FocusEvent) => {
      keyboardControl = e.target instanceof Element && e.target.matches("button:focus-visible, summary:focus-visible") ? e.target : undefined;
    };
    const onKey = (e: KeyboardEvent) => {
      const s = getState();
      // A popup or a focused control owns its keys, even if a shot is still selected.
      if (!s.project || (s.setup && !s.setup.settings.setupDone) || e.defaultPrevented || e.isComposing || isTyping(e) || overlayOpen()) return;
      if (e.target instanceof Element && e.target.closest('[role="slider"], video[controls], audio[controls]')) return;
      if (e.key === " " && e.target === keyboardControl) return;
      const mod = e.metaKey || e.ctrlKey;
      if (mod && e.key.toLowerCase() === "z") {
        e.preventDefault();
        if (e.shiftKey) actions.redo();
        else actions.undo();
        return;
      }
      // Windows' own redo.
      if (WINDOWS && e.ctrlKey && !e.shiftKey && e.key.toLowerCase() === "y") {
        e.preventDefault();
        actions.redo();
        return;
      }
      const editing = s.mode === "edit";
      const key = e.key.toLowerCase();
      if (mod) {
        // ⌘B splits, ⌘D duplicates, ⌘A selects the track; copy, cut and paste come as the page's own events.
        if (!editing || e.altKey) return;
        if (key === "b") splitHere();
        else if (key === "d") duplicate();
        else if (key === "a") selectTrack();
        else return;
        e.preventDefault();
        return;
      }
      if (editing) {
        const frames = e.shiftKey ? 10 : 1;
        const handled = (() => {
          if (key === "s" && !e.altKey) return splitHere(), true;
          if (e.key === "Backspace" || e.key === "Delete") return deleteSelected(e.shiftKey), true;
          if (key === "j" || key === "k" || key === "l") return shuttleKey(key), true;
          if (e.code === "KeyI" && !e.altKey) return mark("in", sourceClock.t), true;
          if (e.code === "KeyO" && !e.altKey) return mark("out", sourceClock.t), true;
          if (e.code === "KeyX" && e.altKey) return clearMarks(), true;
          if (/^Digit[1-9]$/.test(e.code) && !e.altKey && !e.shiftKey) return angleKey(Number(e.code.slice(5)));
          if (e.code === "Comma") return (e.altKey ? slip(-frames) : nudge(-frames)), true;
          if (e.code === "Period") return (e.altKey ? slip(frames) : nudge(frames)), true;
          return false;
        })();
        if (handled) {
          e.preventDefault();
          return;
        }
      }
      const fps = s.project.formats.find((f) => f.id === s.format)?.fps ?? 30;
      if (e.key === " ") {
        e.preventDefault();
        actions.togglePlay();
      } else if (e.key === "ArrowLeft") {
        e.preventDefault();
        actions.seek(s.playhead - (e.shiftKey ? 1 : 1 / fps));
      } else if (e.key === "ArrowRight") {
        e.preventDefault();
        actions.seek(s.playhead + (e.shiftKey ? 1 : 1 / fps));
      } else if (e.key === "ArrowUp" || e.key === "ArrowDown") {
        e.preventDefault();
        const tl = timelineFor(s.project, s.format);
        const pic = pictureTrack(s.project);
        const cuts = tl.shots.filter((x) => x.track === pic && Number.isFinite(x.start)).map((x) => x.start);
        const to = e.key === "ArrowUp" ? [...cuts].reverse().find((c) => c < s.playhead - 0.01) : cuts.find((c) => c > s.playhead + 0.01);
        if (to !== undefined) actions.seek(to);
      } else if (e.key === "Home") {
        e.preventDefault();
        actions.seek(0);
      } else if (e.key === "End") {
        e.preventDefault();
        actions.seek(timelineFor(s.project, s.format).duration);
      } else if (e.key.toLowerCase() === "n") {
        e.preventDefault();
        noteHere();
      } else if (e.key === "Escape") {
        actions.select(undefined);
      }
    };
    window.addEventListener("focusin", onFocus);
    window.addEventListener("keydown", onKey);
    // Copy, cut and paste of shots: the page's own events, so they work from the keyboard and from the app's Edit menu
    // alike. Text being edited or selected keeps them.
    const forShots = (e: ClipboardEvent) => {
      const s = getState();
      const el = document.activeElement as HTMLElement | null;
      const typing = el?.matches("input, textarea, select") || el?.isContentEditable;
      return !!s.project && s.mode === "edit" && !e.defaultPrevented && !typing && !overlayOpen() && !document.getSelection()?.toString();
    };
    const onCopy = (e: ClipboardEvent) => forShots(e) && copySelected() && e.preventDefault();
    const onCut = (e: ClipboardEvent) => {
      if (!forShots(e) || !copySelected()) return;
      e.preventDefault();
      deleteSelected(false);
    };
    const onPaste = (e: ClipboardEvent) => {
      if (!forShots(e)) return;
      e.preventDefault();
      paste();
    };
    document.addEventListener("copy", onCopy);
    document.addEventListener("cut", onCut);
    document.addEventListener("paste", onPaste);
    return () => {
      window.removeEventListener("focusin", onFocus);
      window.removeEventListener("keydown", onKey);
      document.removeEventListener("copy", onCopy);
      document.removeEventListener("cut", onCut);
      document.removeEventListener("paste", onPaste);
    };
  }, []);
}
