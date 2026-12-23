import { anchorAt, type Anchor, type Project, type Shot } from "@beatsheet/schema";
import { actions, getState, setState, timelineFor } from "./store";

/** Both brand graphics and rendered scenes enter the cut in a single undoable edit. */
export function insertScene(add: (draft: Project, at: Anchor) => Shot) {
  const { project, format, playhead } = getState();
  if (!project) throw new Error("Open a project before inserting a graphic.");
  const at = anchorAt(timelineFor(project, format), playhead);
  let id = "";
  actions.edit((draft) => {
    id = add(draft, at).id;
  });
  actions.setMode("edit");
  actions.select({ kind: "shot", id }, [], { inspect: true });
  setState({ source: undefined });
  // Land on a readable frame, leaving the shot anchored exactly where the user inserted it.
  requestAnimationFrame(() => {
    const next = getState();
    if (next.projectId !== project.id || next.cutId !== project.cut.id || !next.project) return;
    const cut = timelineFor(next.project, next.format);
    const r = cut.shots.find((s) => s.id === id);
    if (r && next.playhead === playhead) actions.seek(r.start + Math.min(1, (Math.min(r.end, cut.duration) - r.start) / 2));
  });
}
