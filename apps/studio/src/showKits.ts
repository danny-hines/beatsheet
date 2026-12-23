import { insertShowScene, type Asset, type ShowKit, type ShowScene } from "@beatsheet/schema";
import { insertScene } from "./insertScene";
import { actions, getState } from "./store";

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, init);
  const data = await res.json();
  if (!res.ok) throw new Error(data.error ?? "Couldn't open the show kit library.");
  return data;
}

export const loadShowKits = () => request<{ kits: ShowKit[] }>("/api/show-kits");

/** Import copies the files, but only Studio commits the placement and asset records. */
async function write<T>(op: "import" | "save", body: object): Promise<T> {
  const { projectId, cutId } = getState();
  await actions.flushSave();
  const state = getState();
  if (!projectId || state.projectId !== projectId || state.cutId !== cutId || !state.version || state.save !== "saved") {
    throw new Error("Save the open cut before using a show kit.");
  }
  const result = await request<T>("/api/projects/" + encodeURIComponent(projectId) + "/show-kit/" + op, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ...body, baseVersion: state.version, cut: cutId }),
  });
  if (op === "import" && state.project !== getState().project) throw new Error("The project changed. Reopen Show kits to insert this scene.");
  return result;
}

export async function placeShowScene(kit: ShowKit | undefined, scene: ShowScene, screen?: string, from?: number, alignEvent?: string) {
  const local = kit
    ? await write<{ scene: ShowScene; assets: Asset[] }>("import", { kit: kit.id, version: kit.version, scene: scene.id, screen })
    : { scene, assets: [] };
  insertScene((draft, at) => {
    const existing = new Set(draft.assets.map((a) => a.id));
    draft.assets.push(...local.assets.filter((a) => !existing.has(a.id)));
    return insertShowScene(draft, local.scene, at, screen, from, alignEvent);
  });
  // Serve the new asset ids to the player immediately instead of waiting for the edit debounce.
  if (local.assets.length) await actions.flushSave();
}

export function saveShowScene(shot: string, sceneName: string, role: string, kit: ShowKit | undefined, name: string, direction: string) {
  return write<{ kit: ShowKit }>("save", {
    shot, sceneName, role,
    ...(kit ? { kit: kit.id, version: kit.version } : { name, direction: direction || undefined }),
  });
}

/** Draft only. The person can supply the brief and review it before sending. */
export function draftBlenderScene(kit?: ShowKit) {
  const s = getState();
  const key = s.projectId + "/" + s.cutId;
  const text = [
    "Design an original, reusable Blender scene for this cut.",
    kit && "Match the “" + kit.name + "” show kit." + (kit.direction ? " " + kit.direction : ""),
    "Use render_blender for a proof before the final render. Keep any device screen replaceable with tracked corners. Use insert_show_scene so I can save the result to a show kit.",
  ].filter(Boolean).join("\n");
  actions.setAgentDraft(key, [s.agentDrafts[key], text].filter(Boolean).join("\n\n"));
  actions.setSide("agent");
  actions.setMakeWide(false);
}
