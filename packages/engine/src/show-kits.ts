/** A saved recipe owns its renders, optional packed source, tracking and events. Each cut supplies its own screen. */
import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { basename, extname, join, sep } from "node:path";
import { z } from "zod";
import {
  BlenderSceneProps, ShowKit, ShowScene, checkBlenderMedia, resolveTimeline, slugify,
  type Asset, type Project,
} from "@beatsheet/schema";
import { libraryDir } from "./library.ts";
import { copyLibraryFile, fingerprint } from "./library-files.ts";
import { assetPath, projectDir, RESOURCES } from "./paths.ts";
import { replaceFile } from "./platform.ts";

const builtinRoot = join(RESOURCES, "packages/engine/show-kits/side-a");
const root = () => join(libraryDir(), "show-kits");
const manifest = () => join(root(), "kits.json");
const library = z.object({ schema: z.literal("beatsheet-shows/1"), kits: z.array(ShowKit) });
const text = z.string().trim().min(1);
const Import = z.object({ kit: text, version: text, scene: text, screen: text.optional(), duration: z.number().positive().optional() });
const Save = z.object({
  shot: text, sceneName: text, role: text,
  kit: text.optional(), version: text.optional(), name: text.optional(), direction: text.optional(),
});
export class ShowKitConflictError extends Error {}

function personalKits() {
  if (!existsSync(manifest())) return [];
  return library.parse(JSON.parse(readFileSync(manifest(), "utf8"))).kits.map(({ builtin: _, ...kit }) => kit);
}

export function listShowKits(): ShowKit[] {
  const builtin = ShowKit.parse(JSON.parse(readFileSync(join(builtinRoot, "kit.json"), "utf8")));
  return [builtin, ...personalKits()];
}

function writeKits(kits: ShowKit[]) {
  const data = library.parse({ schema: "beatsheet-shows/1", kits });
  mkdirSync(root(), { recursive: true });
  const tmp = manifest() + "." + randomUUID() + ".tmp";
  writeFileSync(tmp, JSON.stringify(data) + "\n");
  replaceFile(tmp, manifest());
}

function current(kits: ShowKit[], id: string, version?: string) {
  const kit = kits.find((k) => k.id === id);
  if (!kit || kit.version !== version) throw new ShowKitConflictError("The show kit changed. Reopen Show kits and review the latest version.");
  return kit;
}

function unique(items: {id: string}[], seed: string) {
  let id = seed;
  for (let i = 2; items.some((item) => item.id === id); i++) id = seed + "-" + i;
  return id;
}

const mediaExt = /^\.(mp4|mov|webm|png|jpe?g|webp)$/;
function inside(dir: string, file: string) {
  if (!realpathSync(file).startsWith(realpathSync(dir) + sep)) throw new Error("Show kit file outside its folder.");
  return file;
}

function stored(kit: ShowKit, name: string, source = false) {
  const dir = kit.builtin ? builtinRoot : root();
  if (!/^[a-z0-9-]+\.[a-z0-9]+$/.test(name) || !(source ? extname(name) === ".blend" : mediaExt.test(extname(name)))) {
    throw new Error("Invalid show kit file.");
  }
  const file = inside(dir, join(dir, name));
  if (!kit.builtin && fingerprint(file) !== basename(name, extname(name))) throw new Error("A show kit file has changed.");
  return file;
}

/** Only registered images and movies can be previewed. Source files are local to the library and project. */
export function showMediaFile(kitId: string, assetId: string) {
  if (!/^[a-z0-9-]+$/.test(assetId)) return undefined;
  const kit = listShowKits().find((k) => k.id === kitId);
  const a = kit?.assets.find((a) => a.id === assetId);
  return kit && a ? { file: stored(kit, a.path), asset: a, dir: kit.builtin ? builtinRoot : root() } : undefined;
}

/** Copy only the selected scene. The caller adds its records and the shot together as a single undoable edit. */
export function importShowScene(p: Project, input: z.infer<typeof Import>): { scene: ShowScene; assets: Asset[] } {
  const { scene, assets, copy } = planShowImport(p, input);
  copy();
  return { scene, assets };
}

/** Resolve the entire batch before writing any media. Failed placement or trim checks leave no project files. */
export function planShowImport(p: Project, input: z.infer<typeof Import>) {
  const opts = Import.parse(input);
  const kit = current(listShowKits(), opts.kit, opts.version);
  const scene = kit.scenes.find((s) => s.id === opts.scene);
  if (!scene) throw new Error("Choose a scene from this show kit.");
  const dir = projectDir(p.id);
  const assets: Asset[] = [];
  const files = new Map<string, string>();
  const local = (file: string) => {
    const relative = "made/show-kits/" + fingerprint(file) + extname(file);
    files.set(relative, file);
    return { relative, path: join(dir, relative) };
  };
  const bind = (id: string, blend?: string) => {
    const a = kit.assets.find((x) => x.id === id);
    if (!a) throw new Error("Missing show kit asset " + id);
    const { path } = local(stored(kit, a.path));
    const all = [...p.assets, ...assets];
    const prior = all.find((x) => x.path === path && x.tags?.includes("show-kit") && x.kind === a.kind && x.blender?.blend === blend);
    if (prior) return prior.id;
    const key = unique(all, "show-" + basename(path, extname(path)));
    assets.push({ ...a, id: key, path, tags: ["show-kit", "blender"], provenance: { source: "import" } });
    return key;
  };
  const props = scene.props;
  for (const plate of props.plates) {
    if (plate.blend) plate.blend = local(stored(kit, plate.blend, true)).relative;
    plate.asset = bind(plate.asset, plate.blend);
    const a = assets.find((x) => x.id === plate.asset);
    if (a) {
      const { asset, width, height, ...render } = plate;
      a.blender = { ...render, events: props.events };
    }
  }
  if (opts.duration !== undefined) {
    scene.duration = opts.duration;
    props.events = props.events?.filter((event) => event.t < scene.duration);
  }
  if (opts.screen) {
    props.screen = opts.screen;
    delete props.from;
  } else if (props.screen) props.screen = bind(props.screen);
  props.kit = { id: kit.id, version: kit.version, scene: scene.id };
  checkBlenderMedia([...p.assets, ...assets], props, scene.duration, !opts.screen);
  return {
    scene, assets,
    copy() {
      for (const [relative, file] of files) copyLibraryFile(file, dir, relative);
    },
  };
}

/** Append an independent recipe. Never export shot anchors, project paths, recording IDs or recording trims. */
export function saveShowScene(p: Project, input: z.infer<typeof Save>): ShowKit {
  const opts = Save.parse(input);
  const kits = listShowKits();
  const prior = opts.kit ? current(kits, opts.kit, opts.version) : undefined;
  if (prior?.builtin) throw new Error("Save to a personal kit to customize a built-in scene.");
  if (!prior && !opts.name) throw new Error("Give your new show kit a name.");
  const kit: ShowKit = prior ?? {
    id: unique(kits, slugify(opts.name!)), name: opts.name!, direction: opts.direction, scenes: [], assets: [], version: "",
  };
  const shot = p.shots.find((s) => s.id === opts.shot);
  if (shot?.content.kind !== "coded" || shot.content.component !== "kit:BlenderScene") throw new Error("Select a Blender scene to save.");
  const props = BlenderSceneProps.parse(shot.content.props);
  delete props.screen;
  delete props.from;
  delete props.kit;
  const lengths = p.formats.flatMap((f) => {
    const r = resolveTimeline(p, f.id).shots.find((s) => s.id === shot.id);
    return r ? [r.end - r.start] : [];
  });
  const duration = shot.duration ?? Math.max(...lengths);
  checkBlenderMedia(p.assets, props, duration, true);
  const dir = projectDir(p.id);
  const files = new Map<string, string>();
  const pack = (file: string) => {
    const name = fingerprint(file) + extname(file).toLowerCase();
    files.set(name, file);
    return name;
  };
  for (const plate of props.plates) {
    const a = p.assets.find((x) => x.id === plate.asset)!;
    const file = assetPath(p, dir, a);
    if (!a.blender || !mediaExt.test(extname(file).toLowerCase())) throw new Error("Choose an original Blender render to share.");
    if (plate.blend) {
      if (plate.blend !== a.blender.blend || !/^made\/(?:blender|show-kits)\/[^/\\]+\.blend$/.test(plate.blend)) {
        throw new Error("The packed scene must belong to this Blender render.");
      }
      plate.blend = pack(inside(dir, join(dir, plate.blend)));
    }
    const path = pack(file);
    const id = "show-" + basename(path, extname(path));
    plate.asset = id;
    if (!kit.assets.some((x) => x.id === id)) {
      const { kind, width, height, fps, duration } = a;
      const { frames, fps: rate, transparent } = plate;
      kit.assets.push({ id, kind, path, width, height, fps, duration, blender: { frames, fps: rate, transparent } });
    }
  }
  const scene = ShowScene.parse({ id: unique(kit.scenes, slugify(opts.sceneName)), name: opts.sceneName, role: opts.role, duration, props });
  kit.scenes.push(scene);
  kit.version = createHash("sha256").update(JSON.stringify(kit)).digest("hex").slice(0, 24);
  for (const [name, file] of files) copyLibraryFile(file, root(), name);
  if (!prior) kits.push(kit);
  writeKits(kits.filter((k) => !k.builtin));
  return kit;
}
