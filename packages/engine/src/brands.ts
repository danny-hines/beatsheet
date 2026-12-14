/**
 * Brand kits in the shared library. Keep their manifests and bytes separate from cast media (which
 * has its own garbage collector). A project always renders its own copy, even after unlink or delete.
 */
import { createHash } from "node:crypto";
import {
  closeSync,
  constants,
  copyFileSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, extname, join, resolve, sep } from "node:path";
import { buildSync } from "esbuild";
import { z } from "zod";
import { Asset, Brand, brandAssetIds, remapBrandAssets, slugify } from "@beatsheet/schema";
import { ensureCached } from "./ingest.ts";
import { libraryDir, type CastLibrarySyncStatus } from "./library.ts";
import { assetPath, expandHome, RESOURCES, samePath } from "./paths.ts";
import { replaceFile } from "./platform.ts";
import { HOST_MODULES } from "./scenes.ts";
import { ConflictError, currentVersion, listProjects, loadFile, saveFile } from "./store.ts";

const Entry = z.object({
  id: z.string(),
  name: z.string(),
  brand: Brand,
  version: z.string(),
  updatedAt: z.string(),
  fromProject: z.object({ id: z.string(), title: z.string() }),
  assets: z.array(Asset),
});
const Library = z.object({ schema: z.literal("beatsheet-brands/1"), entries: z.array(Entry) });
export type BrandSummary = z.infer<typeof Entry>;
type Entry = BrandSummary;
type Project = ReturnType<typeof loadFile>;
export type ProjectBrandSummary = { projectId: string; projectTitle: string; brand: Brand };
export type BrandList = { entries: BrandSummary[]; projects: ProjectBrandSummary[]; sync?: CastLibrarySyncStatus };
type BrandWrite = { libraryId?: string; baseVersion?: string; libraryVersion?: string; force?: boolean };
const root = () => join(libraryDir(), "brands");
const hash = (data: string | Uint8Array) => createHash("sha256").update(data).digest("hex").slice(0, 24);
const libraryPath = () => join(root(), "brands.json");
const inside = (dir: string, path: string) => path === dir || path.startsWith(dir + sep);

function readLibrary(): Entry[] {
  if (!existsSync(libraryPath())) return [];
  return Library.parse(JSON.parse(readFileSync(libraryPath(), "utf8"))).entries;
}

function writeLibrary(entries: Entry[]) {
  const data = Library.parse({ schema: "beatsheet-brands/1", entries });
  mkdirSync(root(), { recursive: true });
  const tmp = libraryPath() + "." + process.pid + ".tmp";
  writeFileSync(tmp, JSON.stringify(data, null, 2) + "\n");
  replaceFile(tmp, libraryPath());
}

function target(projectId: string, baseVersion?: string): Project {
  const project = loadFile(projectId);
  if (baseVersion && baseVersion !== project.version) throw new ConflictError(project.version);
  return project;
}

export class BrandConflictError extends Error {}

function checkVersion(entry: Entry | undefined, expected?: string) {
  if (expected && expected !== entry?.version) throw new BrandConflictError("This brand changed in the library. Review its latest version and try again.");
}

// Hash only the files the brand uses. Stream long clips in bounded chunks, and skip rehashing unchanged
// files when the studio reopens the library.
const hashes = new Map<string, { stamp: string; digest: string }>();
function fingerprint(file: string): string {
  if (!existsSync(file)) throw new Error(`Missing brand file: ${file}`);
  const s = statSync(file);
  if (!s.isFile()) throw new Error(`Expected a file at ${file}`);
  const stamp = [s.mtimeMs, s.ctimeMs, s.size, s.ino].join(":");
  const cached = hashes.get(file);
  if (cached?.stamp === stamp) return cached.digest;
  const h = createHash("sha256");
  const fd = openSync(file, "r");
  try {
    const buffer = Buffer.allocUnsafe(Math.min(s.size, 1024 * 1024));
    for (let n; (n = readSync(fd, buffer)); ) h.update(buffer.subarray(0, n));
  } finally {
    closeSync(fd);
  }
  const digest = h.digest("hex").slice(0, 24);
  hashes.set(file, { stamp, digest });
  return digest;
}

/** Every stored path is generated, including paths in a reloaded manifest. Never follow a library-supplied path outside its directory. */
function checkedFile(dir: string, name: string): string {
  if (!/^(?:media|fonts|scenes\/brands)\/[a-f0-9]{24}\.[a-z0-9]+$/.test(name)) throw new Error(`Invalid brand file name: ${name}`);
  const file = join(dir, name);
  if (!existsSync(file) || !inside(realpathSync(dir), realpathSync(file))) throw new Error(`Missing brand file: ${name}`);
  if (fingerprint(file) !== basename(name, extname(name))) throw new Error(`Brand file has changed: ${name}`);
  return file;
}

type Files = Map<string, string | Uint8Array>;
function copy(files: Files, name: string, dir: string, relative = name): string {
  const source = files.get(name) ?? checkedFile(root(), name);
  const dest = join(dir, relative);
  mkdirSync(dirname(dest), { recursive: true });
  if (!inside(realpathSync(dir), realpathSync(dirname(dest)))) throw new Error(`Brand file outside the destination: ${name}`);
  if (!existsSync(dest)) {
    if (typeof source === "string") copyFileSync(source, dest, constants.COPYFILE_EXCL);
    else writeFileSync(dest, source, { flag: "wx" });
  }
  if (!inside(realpathSync(dir), realpathSync(dest)) || fingerprint(dest) !== basename(name, extname(name))) {
    throw new Error(`A conflicting file exists at ${dest}`);
  }
  return dest;
}

/** Compile project-local imports into an editable JS module. Nothing from a scene is executed here.
 * React, Remotion, three and the kit still come from the destination player. */
function bundleScene(dir: string, component: string, files: Files): string {
  const [name, exported] = component.split("#");
  const file = resolve(dir, name!);
  if (!/\.[jt]sx?$/i.test(file) || !existsSync(file) || !inside(realpathSync(dir), realpathSync(file))) {
    throw new Error(`Missing or invalid brand scene "${component}" in the project's code folder`);
  }
  // Already bundled when imported. Preserve the exact bytes so a round trip does not change its version.
  if (name === `scenes/brands/${fingerprint(file)}.js`) {
    files.set(name, file);
    return component;
  }
  const result = buildSync({
    absWorkingDir: dir,
    entryPoints: [file],
    bundle: true,
    write: false,
    metafile: true,
    format: "esm",
    platform: "browser",
    target: "es2022",
    jsx: "automatic",
    loader: { ".svg": "text", ".glsl": "text", ".json": "json" },
    external: HOST_MODULES,
    nodePaths: [join(RESOURCES, "node_modules")],
    logLevel: "silent",
  });
  for (const input of Object.keys(result.metafile.inputs)) {
    const path = realpathSync(resolve(dir, input));
    if (!inside(realpathSync(dir), path) && !path.includes(sep + "node_modules" + sep)) {
      throw new Error(`Move "${input}" inside the project's code folder to share this graphic.`);
    }
  }
  const output = Object.values(result.metafile.outputs)[0]!;
  if (exported && !output.exports.includes(exported)) throw new Error(`No export named "${exported}" in ${name}`);
  if (
    output.imports.some((imp) => !HOST_MODULES.includes(imp.path)) ||
    /\b(?:file|fileUrl)\s*\(|\b(?:asset|assetUrl)\s*\(\s*['"]/.test(result.outputFiles[0]!.text)
  ) {
    throw new Error(`"${component}" uses project-specific files. Import them in the scene or pass media as asset props to share it.`);
  }
  const code = result.outputFiles[0]!.contents;
  const path = `scenes/brands/${hash(code)}.js`;
  files.set(path, code);
  return exported ? path + "#" + exported : path;
}

/** Portable identity is independent of local asset IDs, source paths, font names on disk and sync links. */
function pack({ doc, dir }: Project) {
  if (!doc.brand) throw new Error("This project has no brand kit.");
  const files: Files = new Map();
  const assets: Asset[] = [];
  const ids: Record<string, string> = Object.create(null);
  for (const id of brandAssetIds(doc.brand)) {
    const a = doc.assets.find((x) => x.id === id);
    if (!a) throw new Error(`Missing brand asset "${id}"`);
    const file = assetPath(doc, dir, a);
    const digest = fingerprint(file);
    const ext = extname(file).toLowerCase();
    if (!/^\.[a-z0-9]+$/.test(ext)) throw new Error(`Missing or invalid file extension for brand asset "${id}"`);
    const path = "media/" + digest + ext;
    const key = `brand-${a.kind}-${digest}`;
    ids[id] = key;
    if (assets.some((asset) => asset.id === key)) continue;
    files.set(path, file);
    // Cross-project copies must not retain references to source cuts, transcripts, jobs or versions.
    const { kind, label, width, height, duration, fps, color, tags, audioMarkers } = a;
    assets.push({
      id: key,
      path,
      kind,
      label,
      width,
      height,
      duration,
      fps,
      color,
      tags,
      audioMarkers,
      provenance: { source: a.provenance?.source ?? "import" },
    });
  }
  const brand = remapBrandAssets(doc.brand, ids);
  delete brand.library;
  for (const font of brand.fontFiles ?? []) {
    const file = resolve(dir, font.path);
    if (!/\.(woff2?|otf|ttf)$/i.test(file) || !existsSync(file) || !inside(realpathSync(dir), realpathSync(file))) {
      throw new Error(`Missing or invalid brand font "${font.path}". Use a font file in the project folder.`);
    }
    font.path = "fonts/" + fingerprint(file) + extname(file).toLowerCase();
    files.set(font.path, file);
  }
  for (const graphic of brand.graphics ?? []) {
    if (graphic.component.startsWith("kit:")) continue;
    graphic.component = bundleScene(resolve(dir, expandHome(doc.codeRoot ?? ".")), graphic.component, files);
  }
  return { brand, assets, files, version: hash(JSON.stringify(brand)) };
}

function syncStatus(project: Project, entries: Entry[]): CastLibrarySyncStatus | undefined {
  const link = project.doc.brand?.library;
  if (!link) return;
  const entry = entries.find((e) => e.id === link.id);
  let localVersion: string;
  try {
    localVersion = pack(project).version;
  } catch {
    // A lost logo/font or a scene with a compile error counts as a local edit. A pull can repair the copy.
    localVersion = "unavailable";
  }
  const state = !entry
    ? "missing"
    : localVersion === entry.version
      ? "synced"
      : localVersion === link.version
        ? "behind"
        : entry.version === link.version
          ? "ahead"
          : "diverged";
  return {
    libraryId: link.id,
    state,
    localVersion,
    syncedVersion: link.version,
    libraryVersion: entry?.version,
    libraryUpdatedAt: entry?.updatedAt,
    syncedAt: link.syncedAt,
  };
}

export function listBrands(projectId?: string, includeProjects = true): BrandList {
  const entries = readLibrary().sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  const projects: ProjectBrandSummary[] = [];
  for (const p of includeProjects ? listProjects() : []) {
    if (p.id === projectId) continue;
    try {
      const { brand, title } = loadFile(p.id).doc;
      if (brand) projects.push({ projectId: p.id, projectTitle: title, brand });
    } catch {
      // Skip unreadable projects, as in the cast library.
    }
  }
  return { entries, projects, sync: projectId ? syncStatus(loadFile(projectId), entries) : undefined };
}

/** Only registered assets and fonts are available to the preview. Never serve scene code or arbitrary files. */
export function brandMediaFile(libraryId: string, pathOrAssetId: string): string | undefined {
  const entry = readLibrary().find((e) => e.id === libraryId);
  if (!entry) return;
  const path = entry.assets.find((a) => a.id === pathOrAssetId)?.path ?? entry.brand.fontFiles?.find((f) => f.path === pathOrAssetId)?.path;
  if (path && /^(?:media|fonts)\//.test(path)) return checkedFile(root(), path);
}

export async function saveBrand(projectId: string, opts: BrandWrite = {}) {
  const project = target(projectId, opts.baseVersion);
  const { brand, assets, files, version } = pack(project);
  const link = project.doc.brand!.library;
  const entries = readLibrary();
  let id = opts.libraryId?.trim() || link?.id || slugify(brand.id);
  if (!/^[a-z0-9][a-z0-9-]*$/.test(id)) throw new Error("Use lowercase letters, digits and dashes for a brand library id.");
  if (!opts.libraryId?.trim() && !link) {
    const base = id;
    for (let n = 2; entries.some((e) => e.id === id); n++) id = base + "-" + n;
  }
  const prev = entries.find((e) => e.id === id);
  checkVersion(prev, opts.libraryVersion);
  if (prev && !opts.force && (link?.id !== id || (prev.version !== link.version && prev.version !== version))) {
    throw new BrandConflictError("This brand has other changes in the library. Review them before replacing it.");
  }
  const updatedAt = new Date().toISOString();
  const entry: Entry = { id, name: brand.name, brand, assets, version, updatedAt, fromProject: { id: projectId, title: project.doc.title } };
  for (const name of files.keys()) copy(files, name, root());
  const latest = currentVersion(projectId);
  if (latest !== project.version) throw new ConflictError(latest);
  writeLibrary([...entries.filter((e) => e.id !== id), entry]);
  project.doc.brand!.library = { id, version, syncedAt: updatedAt };
  const saved = saveFile(projectId, project.doc, project.version);
  return { entry, version: saved.version };
}

/** Import an independent copy from a project, or a versioned copy from the library. */
export async function importBrand(projectId: string, opts: BrandWrite & { fromProject?: string }) {
  if (!!opts.libraryId === !!opts.fromProject) throw new Error("Choose either a shared brand or another project.");
  if (opts.fromProject === projectId) throw new Error("Choose a different project to copy from.");
  const project = target(projectId, opts.baseVersion);
  const { dir, doc } = project;
  const entries = readLibrary();
  const entry = entries.find((e) => e.id === opts.libraryId);
  if (opts.libraryId && !entry) throw new Error(`No shared brand "${opts.libraryId}"`);
  checkVersion(entry, opts.libraryVersion);
  if (doc.brand && !opts.force) {
    const sync = syncStatus(project, entries);
    if (!entry || sync?.libraryId !== entry.id || !["synced", "behind"].includes(sync.state)) {
      throw new BrandConflictError("This will replace the current project brand. Review the changes before importing.");
    }
  }
  const source = entry ? { ...entry, files: new Map() as Files } : pack(loadFile(opts.fromProject!));
  const added: Asset[] = [];
  const ids: Record<string, string> = Object.create(null);
  for (const asset of source.assets) {
    const dest = copy(source.files, asset.path, dir, "made/library/" + basename(asset.path));
    const existing = doc.assets.find((a) => a.kind === asset.kind && samePath(assetPath(doc, dir, a), dest));
    if (existing) {
      ids[asset.id] = existing.id;
      continue;
    }
    let id = asset.id;
    for (let n = 2; doc.assets.some((a) => a.id === id); n++) id = asset.id + "-" + n;
    const local = { ...asset, id, path: dest, tags: [...new Set([...(asset.tags ?? []), "brand"])] };
    ids[asset.id] = id;
    doc.assets.push(local);
    added.push(local);
  }
  const brand = remapBrandAssets(source.brand, ids);
  for (const font of brand.fontFiles ?? []) copy(source.files, font.path, dir);
  for (const graphic of brand.graphics ?? []) {
    if (graphic.component.startsWith("kit:")) continue;
    const codeDir = resolve(dir, expandHome(doc.codeRoot ?? "."));
    if (!inside(dir, codeDir)) throw new Error("Use a project-local code folder to import custom brand scenes.");
    copy(source.files, graphic.component.split("#")[0]!, codeDir);
  }
  if (entry) brand.library = { id: entry.id, version: entry.version, syncedAt: new Date().toISOString() };
  doc.brand = brand;
  const saved = saveFile(projectId, doc, project.version);
  for (const asset of added) await ensureCached(doc, dir, asset).catch(() => {});
  return { brand, assetsAdded: added.length, version: saved.version };
}

export function detachBrand(projectId: string, baseVersion?: string) {
  const { doc, version } = target(projectId, baseVersion);
  if (!doc.brand?.library) throw new Error("This project has no linked brand.");
  delete doc.brand.library;
  return { version: saveFile(projectId, doc, version).version };
}

export function deleteBrand(libraryId: string, libraryVersion?: string) {
  const entries = readLibrary();
  const entry = entries.find((e) => e.id === libraryId);
  if (!entry) throw new Error(`No shared brand "${libraryId}"`);
  checkVersion(entry, libraryVersion);
  const keep = entries.filter((e) => e !== entry);
  writeLibrary(keep);
  const names = (e: Entry) => [
    ...e.assets.map((a) => a.path),
    ...(e.brand.fontFiles ?? []).map((f) => f.path),
    ...(e.brand.graphics ?? []).filter((g) => !g.component.startsWith("kit:")).map((g) => g.component.split("#")[0]!),
  ];
  const used = new Set(keep.flatMap(names));
  for (const name of new Set(names(entry))) {
    if (!used.has(name) && existsSync(join(root(), name))) rmSync(checkedFile(root(), name));
  }
  return { removed: libraryId };
}
