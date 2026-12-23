import type { BrandList } from "@beatsheet/engine";
import { insertBrandGraphic, type Brand, type BrandGraphic } from "@beatsheet/schema";
import { insertScene } from "./insertScene";
import { actions, getState, setState } from "./store";
export type { BrandList } from "@beatsheet/engine";

export const brandMediaUrl = (id: string, ref: string) => "/media/_brands/" + encodeURIComponent(id) + "/file/" + encodeURIComponent(ref);

export function openBrandEditor(initialGraphicId?: string) {
  if (getState().playing) actions.togglePlay();
  setState({ brandsOpen: true, libraryOpen: false, initialGraphicId });
}

export function insertGraphic(graphic: BrandGraphic) {
  insertScene((draft, at) => insertBrandGraphic(draft, graphic, at));
  setState({ brandsOpen: false });
}

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, init);
  const data = await res.json();
  if (!res.ok) throw new Error(data.error ?? "Couldn't access the brand library.");
  return data;
}

export const loadBrands = (id?: string) => request<BrandList>("/api/brands" + (id ? "/" + encodeURIComponent(id) : ""));
export const inspectBrandSite = (url: string) =>
  request<{ brand: Brand; notes: string[] }>("/api/brands/inspect", { method: "POST", body: JSON.stringify({ url }) });

async function write<T>(op: string, body: (version: string) => BodyInit): Promise<T> {
  const id = getState().projectId;
  await actions.flushSave();
  const state = getState();
  if (!id || id !== state.projectId || !state.version || state.save !== "saved") throw new Error("Save the open project before changing its brand.");
  const payload = body(state.version);
  return actions.quietly(async () => {
    const result = await request<T>("/api/projects/" + id + "/brand/" + op, { method: "POST", body: payload });
    if (getState().projectId !== id) throw new Error("The open project changed.");
    if (op !== "delete") await actions.reload();
    return result;
  });
}

export async function brandAction(
  action: "save" | "import" | "delete" | "detach",
  opts: { libraryId?: string; fromProject?: string; libraryVersion?: string; force?: boolean } = {},
): Promise<void> {
  await write(action, (baseVersion) => JSON.stringify({ ...opts, baseVersion }));
}

export async function uploadBrandFile(file: File): Promise<{ asset?: string; path?: string }> {
  if (file.size > 24 * 1024 * 1024) throw new Error("Choose a file up to 24 MB.");
  return write("file/" + encodeURIComponent(file.name), () => file);
}
