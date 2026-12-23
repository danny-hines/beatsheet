import { afterEach, describe, expect, it, vi } from "vitest";
import type { ShowKit, ShowScene } from "@beatsheet/schema";
import lisbon from "../../../examples/lisbon-montage/project.json" with { type: "json" };
import sparkade from "../../../examples/sparkade-social/project.json" with { type: "json" };

function pendingResponse() {
  let resolve!: (response: Response) => void;
  const promise = new Promise<Response>((done) => { resolve = done; });
  return { promise, resolve };
}

const projectResponse = (project: { id: string }, version = project.id) => Response.json({ project, version });

/** The store owns its debounce timer, pending requests and state at module scope. Start fresh for each test. */
async function studio() {
  vi.resetModules();
  vi.useFakeTimers();
  const confirm = vi.fn(() => false);
  const replaceState = vi.fn();
  const load = vi.fn(async (id: string) => projectResponse(id === lisbon.id ? lisbon : sparkade));
  const save = vi.fn<(id: string, body: { project: { id: string; title: string }; version: string }) => Promise<Response>>();
  const list = vi.fn(async () => Response.json([]));
  vi.stubGlobal("window", { confirm });
  vi.stubGlobal("history", { replaceState });
  vi.stubGlobal("location", { pathname: "/", search: "" });
  vi.stubGlobal("localStorage", { getItem: () => null, setItem: vi.fn() });
  vi.stubGlobal("fetch", async (path: string, init?: RequestInit) => {
    if (path === "/api/agent/pickup") return Response.json({});
    if (path === "/api/projects") return list();
    const id = path.split("/").at(-1)!;
    return init?.method === "PUT" ? save(id, JSON.parse(String(init.body))) : load(id);
  });
  const { actions, getState } = await import("../src/store.ts");
  return { actions, getState, confirm, replaceState, load, save, list };
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("show kits", () => {
  const scene: ShowScene = {
    id: "turn", name: "Turn", role: "demo", duration: 2,
    props: { plates: [{ asset: "device", width: 400, height: 800, frames: 1, fps: 24,
      trackCorners: [{ t: 0, corners: [[0, 0], [1, 0], [1, 1], [0, 1]] }] }] },
  };
  const kit: ShowKit = { id: "phone", version: "v1", name: "Phone", scenes: [scene], assets: [{ id: "device", path: "device.png", kind: "image" }] };

  it("adds the imported media and trimmed scene in one undoable placement", async () => {
    const { actions, getState } = await studio();
    const { placeShowScene } = await import("../src/showKits");
    await actions.open(lisbon.id);
    const original = getState().doc;
    vi.stubGlobal("requestAnimationFrame", vi.fn());
    const post = vi.fn(async (_url: string, _init: RequestInit) => Response.json({ scene, assets: kit.assets }));
    vi.stubGlobal("fetch", post);
    await placeShowScene(kit, scene, "rooftop-sunrise", 1.5);
    expect(JSON.parse(String(post.mock.calls[0]![1].body))).toMatchObject({
      baseVersion: lisbon.id, kit: kit.id, version: kit.version, scene: scene.id, screen: "rooftop-sunrise",
    });
    const { project, selection, side } = getState();
    expect(side).toBe("inspect");
    expect(project?.assets.at(-1)).toEqual(kit.assets[0]);
    expect(project?.shots.find((s) => s.id === selection?.id)?.content).toMatchObject({
      component: "kit:BlenderScene", props: { screen: "rooftop-sunrise", from: 1.5 },
    });
    actions.undo();
    expect(getState().doc).toEqual(original);
  });

  it("does not attach media from a late import after the cut changes", async () => {
    const { actions, getState } = await studio();
    const { placeShowScene } = await import("../src/showKits");
    await actions.open(lisbon.id);
    vi.stubGlobal("fetch", async () => {
      actions.edit((p) => { p.title = "Changed"; });
      return Response.json({ scene, assets: kit.assets });
    });
    await expect(placeShowScene(kit, scene, "rooftop-sunrise")).rejects.toThrow("project changed");
    expect(getState().project?.title).toBe("Changed");
    expect(getState().project?.assets.some((a) => a.id === "device")).toBe(false);
  });
});

describe("saving before navigation", () => {
  it("waits for an in-flight save, then saves subsequent edits with the returned version before switching", async () => {
    const { actions, getState, save } = await studio();
    const first = pendingResponse();
    const second = pendingResponse();
    save.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    await actions.open(lisbon.id);
    actions.edit((p) => { p.title = "First"; });
    await vi.advanceTimersByTimeAsync(600);
    expect(getState().save).toBe("saving");
    actions.edit((p) => { p.title = "Latest"; });
    const switching = actions.open(sparkade.id);
    await vi.advanceTimersByTimeAsync(0);
    expect(save).toHaveBeenCalledTimes(1);
    expect(getState().projectId).toBe(lisbon.id);

    first.resolve(Response.json({ version: "v2" }));
    await vi.advanceTimersByTimeAsync(0);
    expect(save.mock.calls).toMatchObject([
      [lisbon.id, { project: { id: lisbon.id, title: "First" }, version: lisbon.id }],
      [lisbon.id, { project: { id: lisbon.id, title: "Latest" }, version: "v2" }],
    ]);
    expect(getState().projectId).toBe(lisbon.id);
    second.resolve(Response.json({ version: "v3" }));
    await switching;
    await vi.runAllTimersAsync();
    expect(getState()).toMatchObject({ projectId: sparkade.id, version: sparkade.id, save: "saved", past: [] });
    expect(save).toHaveBeenCalledTimes(2);
  });

  it.each(["home", "another project"])("can cancel leaving for %s after a failed save and retry without losing edits", async (destination) => {
    const { actions, getState, save, confirm, replaceState } = await studio();
    await actions.open(lisbon.id);
    const leave = () => destination === "home" ? actions.goHome() : actions.open(sparkade.id);
    save.mockResolvedValueOnce(Response.json({ error: "Disk full" }, { status: 500 }));
    actions.edit((p) => { p.title = "Local edit"; });
    await leave();
    expect(confirm).toHaveBeenCalledOnce();
    expect(getState()).toMatchObject({ projectId: lisbon.id, project: { title: "Local edit" }, save: "error", saveError: "Disk full" });
    expect(getState().opening).toBeUndefined();
    expect(replaceState).toHaveBeenLastCalledWith(null, "", `#${lisbon.id}/${getState().cutId}`);

    save.mockResolvedValueOnce(Response.json({ version: "retry" }));
    await actions.retrySave();
    expect(save.mock.calls[1]).toEqual(save.mock.calls[0]);
    expect(getState()).toMatchObject({ save: "saved", version: "retry" });
    expect(getState().saveError).toBeUndefined();
    await leave();
    expect(confirm).toHaveBeenCalledOnce();
    expect(getState().projectId).toBe(destination === "home" ? undefined : sparkade.id);
  });

  it("keeps local edits after a conflict until the user explicitly reloads from disk", async () => {
    const { actions, getState, load, save } = await studio();
    await actions.open(lisbon.id);
    save.mockResolvedValueOnce(Response.json({}, { status: 409 }));
    actions.edit((p) => { p.title = "Local edit"; });
    await actions.flushSave();
    actions.externalChange(lisbon.id, "external");
    await actions.reload();
    await actions.retrySave();
    expect(getState()).toMatchObject({ save: "error", saveConflict: true, project: { title: "Local edit" } });
    expect(getState().past).toHaveLength(1);
    expect(save).toHaveBeenCalledOnce();
    expect(load).toHaveBeenCalledOnce();

    load.mockResolvedValueOnce(projectResponse(lisbon, "external"));
    await actions.reload(undefined, true);
    expect(getState()).toMatchObject({ save: "saved", saveConflict: false, version: "external", past: [], project: { title: lisbon.title } });
    expect(getState().saveError).toBeUndefined();
  });
});

describe("opening projects", () => {
  it("keeps the most recent project when an earlier response arrives last", async () => {
    const { actions, getState, load, replaceState } = await studio();
    const slow = pendingResponse();
    load.mockReturnValueOnce(slow.promise);
    const earlier = actions.open(lisbon.id);
    expect(getState().opening).toBe(lisbon.id);
    await actions.open(sparkade.id);
    slow.resolve(projectResponse(lisbon));
    await earlier;
    expect(getState()).toMatchObject({ projectId: sparkade.id, version: sparkade.id });
    expect(getState().opening).toBeUndefined();
    expect(replaceState).toHaveBeenCalledOnce();
  });

  it("ignores a late reload if the user made a new edit while waiting", async () => {
    const { actions, getState, load } = await studio();
    await actions.open(lisbon.id);
    const slow = pendingResponse();
    load.mockReturnValueOnce(slow.promise);
    const reloading = actions.reload();
    actions.edit((p) => { p.title = "Newer edit"; });
    slow.resolve(projectResponse(lisbon, "external"));
    await reloading;
    expect(getState()).toMatchObject({ version: lisbon.id, save: "dirty", project: { title: "Newer edit" } });
  });

  it("keeps the current project and reports a missing destination", async () => {
    const { actions, getState, load } = await studio();
    await actions.open(lisbon.id);
    load.mockResolvedValueOnce(new Response(null, { status: 404 }));
    await actions.open(sparkade.id);
    expect(getState().projectId).toBe(lisbon.id);
    expect(getState().notice).toContain(sparkade.id);
    expect(getState().opening).toBeUndefined();
  });
});

describe("project list", () => {
  it("distinguishes a failed initial load from an empty list and preserves results on a failed refresh", async () => {
    const { actions, getState, list } = await studio();
    const projects = [{ id: lisbon.id, title: lisbon.title }];
    list.mockRejectedValueOnce(new Error("Offline")).mockResolvedValueOnce(Response.json(projects)).mockResolvedValueOnce(Response.json({}));
    await actions.loadList();
    expect(getState().listed).toBe(false);
    expect(getState().listError).toBeTruthy();
    await actions.loadList();
    expect(getState()).toMatchObject({ list: projects, listed: true });
    expect(getState().listError).toBeUndefined();
    await actions.loadList();
    expect(getState().list).toEqual(projects);
    expect(getState().listError).toBeTruthy();
  });

  it("ignores stale list successes and errors after a newer refresh", async () => {
    const { actions, getState, list } = await studio();
    const stale = pendingResponse();
    const failed = pendingResponse();
    list.mockReturnValueOnce(stale.promise).mockReturnValueOnce(failed.promise);
    const earlier = [actions.loadList(), actions.loadList()];
    await actions.loadList();
    stale.resolve(Response.json([{ id: sparkade.id }]));
    failed.resolve(new Response(null, { status: 500 }));
    await Promise.all(earlier);
    expect(getState()).toMatchObject({ listed: true, list: [] });
    expect(getState().listError).toBeUndefined();
  });
});
