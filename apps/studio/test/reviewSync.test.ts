import { afterEach, expect, it, vi } from "vitest";
import { cutView, type ProjectFile } from "@beatsheet/schema";
import example from "../../../examples/lisbon-montage/project.json" with { type: "json" };
import { canAutoSync, syncReviews } from "../src/reviewSync.ts";
import { actions, EMPTY_AGENT, getState, setState } from "../src/store.ts";

const doc = example as ProjectFile;
const initial = getState();
const active = { ...initial, doc, project: cutView(doc), projectId: doc.id, version: "v1" };
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
  setState({ ...initial, doc: undefined, projectId: undefined, project: undefined, version: undefined });
});

it("only auto-syncs saved, idle projects without an active agent", () => {
  expect(canAutoSync(initial)).toBe(false);
  expect(canAutoSync(active)).toBe(true);
  expect(canAutoSync({ ...active, past: [doc], future: [doc] })).toBe(true);
  expect(canAutoSync({ ...active, save: "dirty" })).toBe(false);
  expect(canAutoSync({ ...active, playing: true })).toBe(false);
  expect(canAutoSync({ ...active, agentSessions: { [doc.id]: { ...EMPTY_AGENT, status: "running" } } })).toBe(false);
});

it("binds a manual sync to the saved project version and chosen link", async () => {
  setState(active);
  const fetch = vi.fn(async () => Response.json({ imported: 0, errors: [] }));
  vi.stubGlobal("fetch", fetch);
  await syncReviews(doc.id, "one");
  expect(fetch).toHaveBeenCalledWith(`/api/projects/${doc.id}/reviews/sync`, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ version: "v1", link: "one" }),
  });
  await expect(syncReviews("another")).rejects.toThrow("Save");
  setState({ save: "saving" });
  await expect(syncReviews(doc.id)).rejects.toThrow("Save");
  expect(fetch).toHaveBeenCalledOnce();
});

it("does not reload an unrelated project after a slow review sync", async () => {
  setState(active);
  const fetch = vi.fn(async () => {
    setState({ projectId: "another" });
    return Response.json({ imported: 1, errors: [] });
  });
  vi.stubGlobal("fetch", fetch);
  await syncReviews(doc.id);
  expect(fetch).toHaveBeenCalledOnce();
  expect(getState().notice).toBeUndefined();
});

const feedback = { id: "n91", author: "reviewer", text: "Hold a little longer", by: "Jo", status: "open", target: { kind: "time", t: 2.6 }, at: 2.6, createdAt: "2026-12-13T18:36:00Z", review: { source: "remote1", number: 2 } } as const;
function appendFeedback(file: ProjectFile) {
  const next = structuredClone(file);
  next.cuts[0]!.notes.push(feedback);
  return next;
}

it("preserves pure incoming feedback through undo and redo even when a deleted local note had the same id", async () => {
  vi.useFakeTimers();
  const earlier = structuredClone(doc);
  earlier.title = "Earlier";
  earlier.cuts[0]!.notes.push({ ...feedback, author: "you", text: "Old local note", review: undefined });
  setState({ ...active, past: [earlier], future: [{ ...doc, title: "Later" }] });
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ project: appendFeedback(doc), version: "v2" })));
  await actions.reload();
  expect(getState().version).toBe("v2");
  expect(getState().project?.notes.at(-1)).toMatchObject(feedback);
  actions.undo();
  const notes = getState().project!.notes;
  expect(getState().project?.title).toBe("Earlier");
  expect(notes.at(-2)?.text).toBe("Old local note");
  expect(notes.at(-1)?.review).toEqual(feedback.review);
  expect(new Set(notes.map((n) => n.id)).size).toBe(notes.length);
  actions.redo();
  actions.redo();
  expect(getState().project?.title).toBe("Later");
  expect(getState().project?.notes.at(-1)).toMatchObject(feedback);
});

it("still drops stale history if a remote note arrived together with an unrelated external edit", async () => {
  setState({ ...active, past: [doc], future: [doc] });
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ project: appendFeedback({ ...doc, title: "External" }), version: "v3" })));
  await actions.reload();
  expect(getState()).toMatchObject({ version: "v3", past: [], future: [], project: { title: "External" } });
});

it("keeps undo history and avoids a second reload if the disk event wins the race with the sync response", async () => {
  setState({ ...active, past: [doc] });
  const fetch = vi.fn(async (path: string) => {
    if (path.endsWith("/sync")) {
      await actions.reload();
      return Response.json({ imported: 1, errors: [] });
    }
    return Response.json({ project: appendFeedback(doc), version: "v2" });
  });
  vi.stubGlobal("fetch", fetch);
  await syncReviews(doc.id);
  expect(fetch).toHaveBeenCalledTimes(2);
  expect(getState().past[0]?.cuts[0]?.notes.at(-1)?.review).toEqual(feedback.review);
});
