import { useEffect } from "react";
import { actions, agentFor, getState, setState, useStore, type State } from "./store";

export const reviewsPath = (project: string) => `/api/projects/${encodeURIComponent(project)}/reviews`;

export async function reviewRequest<T>(path: string, method = "GET", body?: object): Promise<T> {
  const response = await fetch(path, { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const data = await response.json() as T & { error?: string };
  if (!response.ok) throw new Error(data.error ?? `Request failed (${response.status}).`);
  return data;
}

export const problem = (e: unknown) => e instanceof Error ? e.message : "Couldn’t reach the review site.";

type Sync = { imported: number; errors: string[] };
export async function syncReviews(project: string, link?: string) {
  const state = getState();
  if (state.projectId !== project || !state.version || state.save !== "saved") throw new Error("Save your changes before syncing reviews.");
  const result = await reviewRequest<Sync>(`${reviewsPath(project)}/sync`, "POST", { version: state.version, link });
  // Disk changes also arrive by SSE. Reload explicitly if this window missed them while reconnecting.
  if (result.imported && getState().projectId === project) {
    if (getState().version === state.version) await actions.reload();
    if (getState().projectId === project && getState().save === "saved") {
      setState({ notice: `${result.imported} new review ${result.imported === 1 ? "note" : "notes"}. Open Notes to see the feedback.` });
    }
  }
  return result;
}

/** Only poll on a saved, idle project. Reload carries incoming reviews through undo and redo. */
export function canAutoSync(s: State) {
  const agent = agentFor(s);
  return !!s.project && !!s.version && s.save === "saved" && !s.playing &&
    !s.opening && !s.loadError && !s.noteDraft && s.doc?.turn?.who !== "agent" && agent.status !== "running" && agent.status !== "starting";
}

export function useReviewSync() {
  const project = useStore((s) => s.projectId);
  const connected = useStore((s) => !!Object.keys(s.setup?.settings.publishing ?? {}).length);
  useEffect(() => {
    if (!project || !connected) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    const check = async () => {
      if (!document.hidden && !document.querySelector(".modal-back") && !document.activeElement?.matches("input, textarea, [contenteditable]") && canAutoSync(getState())) {
        try {
          await syncReviews(project);
        } catch {
          // An offline editor can still work. Manual sync in Export reports individual errors.
        }
      }
      if (!stopped) timer = setTimeout(check, 60_000);
    };
    timer = setTimeout(check, 2_000);
    return () => { stopped = true; clearTimeout(timer); };
  }, [project, connected]);
}
