/**
 * Workspace-level shared library for reusable characters, wardrobes, sets, props and styles across projects.
 *
 * Lives in `<WORKSPACE>/library/` (`library.json` + content-addressed `media/<sha16><ext>` + `.cache/`).
 * Copy-on-add keeps every project self-contained (validation, rendering, sharing, undo and Trash all work without
 * cross-project links), while storing a lightweight `library` fingerprint on copied cast members so projects can
 * detect local edits or upstream updates and explicitly Push or Pull whenever they want.
 */
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, extname, join } from "node:path";
import {
  CAST_ID,
  castDependencies,
  castMemberAssets,
  castPictureAsset,
  checkLibrary,
  LIBRARY_SCHEMA_VERSION,
  parseLibrary,
  remapCastAssets,
  remapCastRefs,
  slugify,
  type Asset,
  type CastLibraryLink,
  type CastMember,
  type LibraryEntry,
  type LibraryFile,
  type ProjectFile,
  type SubjectTrack,
} from "@beatsheet/schema";
import { ensureCached } from "./ingest.ts";
import { assetPath, cachePaths, ROOTS, samePath } from "./paths.ts";
import { replaceFile } from "./platform.ts";
import { InvalidProjectError, listProjects, loadFile, updateFile } from "./store.ts";

export type LibrarySyncState = "synced" | "ahead" | "behind" | "diverged" | "missing";

export type CastLibrarySyncStatus = {
  libraryId: string;
  state: LibrarySyncState;
  syncedVersion: string;
  localVersion: string;
  libraryVersion?: string;
  libraryUpdatedAt?: string;
  syncedAt?: string;
};

export type LibrarySummary = {
  id: string;
  name: string;
  kind: CastMember["kind"];
  nonHuman?: boolean;
  masked?: boolean;
  about?: string;
  wears?: string;
  posterAsset?: string;
  variants: string[];
  hasPortrait: boolean;
  hasFaceSheet: boolean;
  hasOutfitSheet: boolean;
  hasVoiceSheet: boolean;
  hasScaleVideo: boolean;
  hasSheet: boolean;
  outfit?: string;
  style?: string;
  voice?: string;
  tags?: string[];
  version: string;
  updatedAt: string;
  fromProject?: { id: string; title?: string };
};

export type ProjectCastSummary = {
  projectId: string;
  projectTitle: string;
  where: "projects" | "examples";
  id: string;
  name: string;
  kind: CastMember["kind"];
  nonHuman?: boolean;
  masked?: boolean;
  about?: string;
  wears?: string;
  posterAsset?: string;
  variants: string[];
  hasPortrait: boolean;
  hasFaceSheet: boolean;
  hasOutfitSheet: boolean;
  hasVoiceSheet: boolean;
  hasScaleVideo: boolean;
  hasSheet: boolean;
  outfit?: string;
  style?: string;
  library?: CastLibraryLink;
};

export type SaveToLibraryResult = {
  entry: LibraryEntry;
  deps: LibraryEntry[];
  version: string;
};

export type ImportCastResult = {
  member: CastMember;
  deps: CastMember[];
  assetsAdded: number;
  updated: boolean;
};

/** Where the workspace shared library lives on disk. Respects BEATSHEET_LIBRARY overrides (including in tests). */
export function libraryDir(): string {
  return process.env.BEATSHEET_LIBRARY || ROOTS.library;
}

const libraryFilePath = () => join(libraryDir(), "library.json");
const serialize = (file: LibraryFile) => JSON.stringify(file, null, 2) + "\n";
const textVersion = (text: string) => createHash("sha1").update(text).digest("hex").slice(0, 12);

const hashCache = new Map<string, { mtimeMs: number; size: number; hash: string }>();

/** Content hash (16 hex chars of SHA-256) of a file on disk, cached by mtime+size so status checks stay instant. */
function fileHash(file: string): string | undefined {
  if (!existsSync(file)) return undefined;
  try {
    const s = statSync(file);
    const cached = hashCache.get(file);
    if (cached && cached.mtimeMs === s.mtimeMs && cached.size === s.size) return cached.hash;
    const hash = createHash("sha256").update(readFileSync(file)).digest("hex").slice(0, 16);
    hashCache.set(file, { mtimeMs: s.mtimeMs, size: s.size, hash });
    return hash;
  } catch {
    return undefined;
  }
}

/** Current version hash of library.json, or "empty" when no library has been created yet. */
export function libraryVersion(): string {
  const file = libraryFilePath();
  if (!existsSync(file)) return "empty";
  return textVersion(readFileSync(file, "utf8"));
}

/** Loads the workspace shared library (returning an empty library when library.json doesn't exist yet). */
export function loadLibrary(): { file: LibraryFile; version: string; dir: string } {
  const dir = libraryDir();
  const path = join(dir, "library.json");
  if (!existsSync(path)) {
    return { file: { schema: LIBRARY_SCHEMA_VERSION, assets: [], cast: [] }, version: "empty", dir };
  }
  const text = readFileSync(path, "utf8");
  const parsed = parseLibrary(JSON.parse(text));
  if (!parsed.ok) throw new InvalidProjectError(parsed.issues);
  return { file: parsed.file, version: textVersion(text), dir };
}

/** Prunes unreferenced assets from library.json and orphaned files from library/media/ and library/.cache/. */
function pruneLibrary(file: LibraryFile, dir: string): LibraryFile {
  const used = new Set<string>();
  for (const m of file.cast) {
    for (const aid of castMemberAssets(m, { includeSeen: "all" })) used.add(aid);
  }
  const assets = file.assets.filter((a) => used.has(a.id));
  const usedMedia = new Set(assets.map((a) => basename(a.path)));
  const mediaDir = join(dir, "media");
  if (existsSync(mediaDir)) {
    for (const f of readdirSync(mediaDir)) {
      if (!usedMedia.has(f)) rmSync(join(mediaDir, f), { force: true });
    }
  }
  for (const a of file.assets) {
    if (used.has(a.id)) continue;
    const c = cachePaths(dir, a.id);
    for (const p of Object.values(c)) rmSync(p, { force: true });
  }
  return { ...file, assets };
}

function writeLibrary(file: LibraryFile): { file: LibraryFile; version: string } {
  const dir = libraryDir();
  const pruned = pruneLibrary(file, dir);
  const parsed = parseLibrary(pruned);
  if (!parsed.ok) throw new InvalidProjectError(parsed.issues);
  const issues = checkLibrary(parsed.file);
  if (issues.length) throw new InvalidProjectError(issues);
  mkdirSync(dir, { recursive: true });
  const target = join(dir, "library.json");
  const text = serialize(parsed.file);
  const tmp = `${target}.${process.pid}.tmp`;
  writeFileSync(tmp, text);
  replaceFile(tmp, target);
  return { file: parsed.file, version: textVersion(text) };
}

/** Merges subject tracks from `incoming` into `existing` without losing existing tracks or duplicating ids. */
function mergeSubjects(existing: SubjectTrack[] | undefined, incoming: SubjectTrack[] | undefined): SubjectTrack[] | undefined {
  if (!incoming?.length) return existing;
  if (!existing?.length) return structuredClone(incoming);
  const out = structuredClone(existing);
  for (const s of incoming) {
    if (!out.some((x) => x.id === s.id)) out.push(structuredClone(s));
  }
  return out;
}

/** Sanitizes asset provenance when crossing project boundaries so no dangling project-local refs/jobs remain. */
function portableProvenance(p: Asset["provenance"]): Asset["provenance"] {
  if (!p) return undefined;
  const out: NonNullable<Asset["provenance"]> = { source: p.source };
  if (p.provider) out.provider = p.provider;
  if (p.model) out.model = p.model;
  if (p.prompt) out.prompt = p.prompt;
  if (p.seed !== undefined) out.seed = p.seed;
  if (p.costUsd !== undefined) out.costUsd = p.costUsd;
  if (p.createdAt) out.createdAt = p.createdAt;
  if (p.op) out.op = p.op;
  if (p.params) out.params = structuredClone(p.params);
  return out;
}

/** Builds a clean portable Asset record for a copied media file. */
function makeCopiedAsset(src: Asset, id: string, path: string): Asset {
  return {
    id,
    kind: src.kind,
    path,
    ...(src.label ? { label: src.label } : {}),
    ...(src.duration !== undefined ? { duration: src.duration } : {}),
    ...(src.width !== undefined ? { width: src.width } : {}),
    ...(src.height !== undefined ? { height: src.height } : {}),
    ...(src.fps !== undefined ? { fps: src.fps } : {}),
    ...(src.capturedAt ? { capturedAt: src.capturedAt } : {}),
    ...(src.tags?.length ? { tags: [...src.tags] } : {}),
    ...(src.audioMarkers ? { audioMarkers: structuredClone(src.audioMarkers) } : {}),
    ...(src.provenance ? { provenance: portableProvenance(src.provenance) } : {}),
    ...(src.color ? { color: src.color } : {}),
    ...(src.subjects?.length ? { subjects: structuredClone(src.subjects) } : {}),
  };
}

/**
 * Deterministic content fingerprint for a cast member (metadata + referenced media byte hashes).
 * Produces the exact same 12-char hash on a project's local copy and on its workspace library entry, even if
 * local `@id`s or asset IDs differ, so Push/Pull sync never reports false positives.
 */
function castFingerprint(
  m: CastMember,
  assets: Asset[],
  resolveHash: (assetId: string) => string | undefined,
  resolveRef: (ref: string | undefined) => string | undefined,
): string {
  const byId = new Map(assets.map((a) => [a.id, a]));
  const one = (id: string | undefined) => (id ? (resolveHash(id) ?? id) : undefined);
  const many = (ids: string[] | undefined) => {
    const out = (ids ?? []).map((id) => resolveHash(id) ?? id).filter(Boolean);
    return out.length ? out : undefined;
  };
  const lookShape = (l: CastMember | NonNullable<CastMember["variants"]>[number]) => ({
    faces: many(l.faces),
    wardrobe: many(l.wardrobe),
    portrait: one(l.portrait),
    portraits: many(l.portraits),
    faceSheet: one(l.faceSheet),
    faceSheets: many(l.faceSheets),
    outfit: resolveRef(l.outfit),
    outfitSheet: one(l.outfitSheet),
    outfitSheets: many(l.outfitSheets),
    headwear: l.headwear,
    headlessCut: l.headlessCut,
    voiceSheet: one(l.voiceSheet),
    voiceSheets: many(l.voiceSheets),
    cutaway: one(l.cutaway),
    cutaways: many(l.cutaways),
    tour: one(l.tour),
    tours: many(l.tours),
    views: l.views?.length
      ? l.views.map((v) => ({
          id: v.id,
          label: v.label,
          anchor: v.anchor || undefined,
          about: v.about || undefined,
          facing: v.facing,
          lightSide: v.lightSide,
          camera: v.camera,
          guide: one(v.guide),
          asset: one(v.asset),
          takes: many(v.takes),
        }))
      : undefined,
    sheet: one(l.sheet),
    sheets: many(l.sheets),
    images: many(l.images),
    kept: many(l.kept),
  });
  const seen = (m.seen ?? [])
    .filter((s) => byId.get(s.asset)?.kind === "image")
    .map((s) => ({ hash: resolveHash(s.asset) ?? s.asset, ...(s.subject ? { subject: s.subject } : {}) }));
  const canonical = {
    name: m.name,
    kind: m.kind,
    nonHuman: m.nonHuman || undefined,
    masked: m.masked || undefined,
    about: m.about || undefined,
    wears: m.wears || undefined,
    spatial: m.spatial || undefined,
    stage: m.stage || undefined,
    ...lookShape(m),
    seen: seen.length ? seen : undefined,
    variants: m.variants?.length
      ? m.variants.map((v) => ({
          id: v.id,
          about: v.about,
          faceAbout: v.faceAbout || undefined,
          setMode: v.setMode || undefined,
          ...lookShape(v),
        }))
      : undefined,
    voice: m.voice || undefined,
    voiceSample: one(m.voiceSample),
    voiceProfile: m.voiceProfile || undefined,
    actingProfile: m.actingProfile || undefined,
    height: m.height || undefined,
    build: m.build || undefined,
    realSize: m.realSize || undefined,
    scaleVideo: one(m.scaleVideo),
    scaleVideos: many(m.scaleVideos),
    style: resolveRef(m.style),
  };
  return createHash("sha1").update(JSON.stringify(canonical)).digest("hex").slice(0, 12);
}

/** Resolves a local cast reference ("cloak" or "cloak/torn") to its canonical library id when linked. */
function projectRefResolver(cast: CastMember[] | undefined): (ref: string | undefined) => string | undefined {
  const byId = new Map((cast ?? []).map((m) => [m.id, m]));
  return (ref) => {
    if (!ref) return undefined;
    const [base, variant] = ref.split("/") as [string, string?];
    const target = byId.get(base);
    const key = target?.library?.id ?? base;
    return variant ? `${key}/${variant}` : key;
  };
}

function summarizeCast(m: CastMember, assets: Asset[]) {
  const looks = [m, ...(m.variants ?? [])];
  return {
    id: m.id,
    name: m.name,
    kind: m.kind,
    ...(m.nonHuman ? { nonHuman: true } : {}),
    ...(m.masked ? { masked: true } : {}),
    ...(m.about ? { about: m.about } : {}),
    ...(m.wears ? { wears: m.wears } : {}),
    posterAsset: castPictureAsset(m, assets),
    variants: (m.variants ?? []).map((v) => v.id),
    hasPortrait: looks.some((l) => !!l.portrait),
    hasFaceSheet: looks.some((l) => !!l.faceSheet),
    hasOutfitSheet: looks.some((l) => !!l.outfitSheet),
    hasVoiceSheet: looks.some((l) => !!l.voiceSheet),
    hasScaleVideo: !!m.scaleVideo,
    hasSheet: looks.some((l) => !!l.sheet || !!l.images?.length),
    ...(m.outfit ? { outfit: m.outfit } : {}),
    ...(m.style ? { style: m.style } : {}),
    ...(m.voice ? { voice: m.voice } : {}),
  };
}

/** Lists entries in the workspace shared library, newest updates first, optionally filtered by kind or search query. */
export function listLibrary(opts?: { kind?: CastMember["kind"]; query?: string }): { entries: LibrarySummary[]; version: string } {
  const { file, version } = loadLibrary();
  const q = opts?.query?.trim().toLowerCase();
  const entries = file.cast
    .filter((m) => {
      if (opts?.kind && m.kind !== opts.kind) return false;
      if (!q) return true;
      const hay = [m.id, m.name, m.kind, m.about, m.wears, ...(m.tags ?? []), m.fromProject?.title].filter(Boolean).join(" ").toLowerCase();
      return q.split(/\s+/).every((tok) => hay.includes(tok));
    })
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    .map(
      (m): LibrarySummary => ({
        ...summarizeCast(m, file.assets),
        ...(m.tags?.length ? { tags: m.tags } : {}),
        version: m.version,
        updatedAt: m.updatedAt,
        ...(m.fromProject ? { fromProject: m.fromProject } : {}),
      }),
    );
  return { entries, version };
}

/** Returns one shared library entry together with its assets and transitive wardrobe/style dependencies. */
export function getLibraryEntry(libraryId: string): { entry: LibraryEntry; assets: Asset[]; deps: LibraryEntry[]; version: string } {
  const { file, version } = loadLibrary();
  const entry = file.cast.find((m) => m.id === libraryId);
  if (!entry) throw new Error(`No "${libraryId}" in the shared library`);
  const chain = castDependencies(libraryId, file.cast);
  const deps = chain.filter((m) => m.id !== libraryId);
  const assetIds = new Set(chain.flatMap((m) => castMemberAssets(m, { includeSeen: "all" })));
  const assets = file.assets.filter((a) => assetIds.has(a.id));
  return { entry, assets, deps, version };
}

/** Lists cast members across other projects so the studio and agents can import directly between projects. */
export function listProjectCast(excludeProjectId?: string): ProjectCastSummary[] {
  const out: ProjectCastSummary[] = [];
  const projects = listProjects().sort((a, b) => {
    if (a.where !== b.where) return a.where === "projects" ? -1 : 1;
    return (b.edited ?? "").localeCompare(a.edited ?? "");
  });
  for (const p of projects) {
    if (excludeProjectId && p.id === excludeProjectId) continue;
    try {
      const { doc } = loadFile(p.id);
      for (const m of doc.cast ?? []) {
        out.push({
          projectId: p.id,
          projectTitle: doc.title,
          where: p.where,
          ...summarizeCast(m, doc.assets),
          ...(m.library ? { library: m.library } : {}),
        });
      }
    } catch {
      // Skip unreadable projects.
    }
  }
  return out;
}

/** Allocates a valid, collision-free cast id (`base`, `base-2`, ...). */
function freeCastId(preferred: string, taken: Set<string>, fallback: string): string {
  const cleaned = slugify(preferred).slice(0, 32) || fallback;
  const base = CAST_ID.test(cleaned) ? cleaned : fallback;
  let id = base;
  for (let n = 2; taken.has(id); n++) id = `${base}-${n}`;
  return id;
}

/** Allocates a collision-free asset id in a project. */
function freeAssetId(base: string, taken: Set<string>): string {
  const cleaned = slugify(base).slice(0, 32) || "lib-asset";
  let id = cleaned;
  for (let n = 2; taken.has(id); n++) id = `${cleaned}-${n}`;
  taken.add(id);
  return id;
}

/**
 * Copies one source asset file into `<libraryDir>/media/<sha16><ext>` (content-addressed, deduplicated) and ensures
 * its thumbnail/proxy cache exists in the library. Returns the library asset id (`lib-<sha16>`).
 */
async function storeAssetInLibrary(
  libFile: LibraryFile,
  libDir: string,
  srcAsset: Asset,
  srcFile: string,
): Promise<{ id: string; hash: string }> {
  const hash = fileHash(srcFile);
  if (!hash) throw new Error(`Missing media file for asset "${srcAsset.id}" (${srcFile})`);
  const ext = (extname(srcFile) || (srcAsset.kind === "video" ? ".mp4" : srcAsset.kind === "image" ? ".jpg" : ".wav")).toLowerCase();
  const relPath = `media/${hash}${ext}`;
  const dest = join(libDir, "media", `${hash}${ext}`);
  mkdirSync(join(libDir, "media"), { recursive: true });
  if (!existsSync(dest)) copyFileSync(srcFile, dest);

  const libAssetId = `lib-${hash}`;
  const existing = libFile.assets.find((a) => a.id === libAssetId);
  let targetAsset: Asset;
  if (existing) {
    existing.subjects = mergeSubjects(existing.subjects, srcAsset.subjects);
    if (!existing.label && srcAsset.label) existing.label = srcAsset.label;
    if (!existing.color && srcAsset.color) existing.color = srcAsset.color;
    targetAsset = existing;
  } else {
    targetAsset = makeCopiedAsset(srcAsset, libAssetId, relPath);
    libFile.assets.push(targetAsset);
  }
  await ensureCached({ sources: [] }, libDir, targetAsset).catch(() => {});
  return { id: libAssetId, hash };
}

/**
 * Saves (or pushes updates for) a cast member from a project into the workspace shared library.
 * Transitive dependencies (linked `outfit` wardrobes and `style` entries) are saved alongside so the library entry
 * stays completely self-contained. Stamps `library` link metadata back onto the source project's cast entries.
 */
export async function saveToLibrary(
  projectId: string,
  castId: string,
  opts?: { libraryId?: string; tags?: string[]; includeDeps?: boolean },
): Promise<SaveToLibraryResult> {
  const { doc, dir: srcDir } = loadFile(projectId);
  const primary = doc.cast?.find((m) => m.id === castId);
  if (!primary) throw new Error(`No cast member "${castId}" in project "${projectId}"`);

  const chain = opts?.includeDeps === false ? [primary] : castDependencies(castId, doc.cast);
  const loaded = loadLibrary();
  const libFile: LibraryFile = structuredClone(loaded.file);
  const libDir = loaded.dir;
  const now = new Date().toISOString();

  const libIdByLocal = new Map<string, string>();
  const existingLibIds = new Set(libFile.cast.map((m) => m.id));
  const savedEntries: LibraryEntry[] = [];
  const stamped = new Map<string, CastLibraryLink>();

  for (const m of chain) {
    const isPrimary = m.id === primary.id;
    let targetLibId: string;
    if (isPrimary && opts?.libraryId?.trim()) {
      const cleaned = slugify(opts.libraryId.trim());
      if (!CAST_ID.test(cleaned)) throw new Error(`"${opts.libraryId}" can't be a library id: use lowercase letters, numbers and dashes`);
      targetLibId = cleaned;
    } else if (m.library?.id) {
      targetLibId = m.library.id;
    } else {
      // Reuse the member's own id if it doesn't clash with a different kind in the library.
      const clash = libFile.cast.find((x) => x.id === m.id);
      if (clash && clash.kind !== m.kind) {
        targetLibId = freeCastId(m.id, existingLibIds, m.kind);
      } else {
        targetLibId = CAST_ID.test(m.id) ? m.id : freeCastId(m.name || m.id, existingLibIds, m.kind);
      }
    }
    existingLibIds.add(targetLibId);
    libIdByLocal.set(m.id, targetLibId);
  }

  for (const m of chain) {
    const isPrimary = m.id === primary.id;
    const targetLibId = libIdByLocal.get(m.id)!;
    const assetIds = castMemberAssets(m, { includeSeen: "images", assets: doc.assets });
    const assetMap = new Map<string, string>();
    const hashByLibId = new Map<string, string>();

    for (const aid of assetIds) {
      const srcAsset = doc.assets.find((a) => a.id === aid);
      if (!srcAsset) continue;
      const srcFile = assetPath(doc, srcDir, srcAsset);
      if (!existsSync(srcFile)) continue;
      const stored = await storeAssetInLibrary(libFile, libDir, srcAsset, srcFile);
      assetMap.set(aid, stored.id);
      hashByLibId.set(stored.id, stored.hash);
    }

    const remappedAssets = remapCastAssets(m, assetMap, { dropUnmapped: true, dropHeard: true });
    const remapped = remapCastRefs(remappedAssets, libIdByLocal);
    // Drop dangling cross-cast refs when includeDeps was explicitly false and the dep isn't in the library.
    if (remapped.style && !libFile.cast.some((x) => x.id === remapped.style && x.kind === "style")) delete remapped.style;
    const hasLibWardrobe = (ref: string) => {
      const [wid, vid] = ref.split("/") as [string, string?];
      const w = libFile.cast.find((x) => x.id === wid && x.kind === "wardrobe");
      return !!w && (!vid || !!w.variants?.some((v) => v.id === vid));
    };
    if (remapped.outfit && !hasLibWardrobe(remapped.outfit)) delete remapped.outfit;
    for (const v of remapped.variants ?? []) {
      if (v.outfit && !hasLibWardrobe(v.outfit)) delete v.outfit;
    }
    delete remapped.library;
    remapped.id = targetLibId;

    const entryVersion = castFingerprint(
      remapped,
      libFile.assets,
      (aid) => hashByLibId.get(aid) ?? fileHash(join(libDir, libFile.assets.find((a) => a.id === aid)?.path ?? "")),
      (ref) => ref,
    );
    const prev = libFile.cast.find((x) => x.id === targetLibId);
    const tags = isPrimary && opts?.tags !== undefined ? opts.tags.map((t) => t.trim()).filter(Boolean) : prev?.tags;
    const entry: LibraryEntry = {
      ...remapped,
      version: entryVersion,
      updatedAt: now,
      fromProject: { id: projectId, title: doc.title },
      ...(tags?.length ? { tags } : {}),
    };
    const idx = libFile.cast.findIndex((x) => x.id === targetLibId);
    if (idx >= 0) libFile.cast[idx] = entry;
    else libFile.cast.push(entry);
    savedEntries.push(entry);
    stamped.set(m.id, { id: targetLibId, version: entryVersion, syncedAt: now });
  }

  const written = writeLibrary(libFile);

  // Stamp the shared library link back onto the source project so it tracks sync state cleanly.
  updateFile(projectId, (draft) => {
    for (const [localId, link] of stamped) {
      const m = draft.cast?.find((x) => x.id === localId);
      if (m) m.library = link;
    }
  });

  const savedPrimary = written.file.cast.find((x) => x.id === libIdByLocal.get(primary.id))!;
  const savedDeps = savedEntries.filter((x) => x.id !== savedPrimary.id).map((x) => written.file.cast.find((c) => c.id === x.id)!);
  return { entry: savedPrimary, deps: savedDeps, version: written.version };
}

/** Copies one file from `srcFile` into `<targetDir>/made/library/<sha16><ext>` and returns/reuses its project Asset id. */
async function copyAssetIntoProject(
  draft: ProjectFile,
  targetDir: string,
  srcAsset: Asset,
  srcFile: string,
  preferredId: string,
  takenAssetIds: Set<string>,
): Promise<{ assetId: string; added: boolean }> {
  const hash = fileHash(srcFile);
  if (!hash) throw new Error(`Missing media file for "${srcAsset.id}"`);
  const ext = (extname(srcFile) || (srcAsset.kind === "video" ? ".mp4" : srcAsset.kind === "image" ? ".jpg" : ".wav")).toLowerCase();
  const libSubdir = join(targetDir, "made", "library");
  mkdirSync(libSubdir, { recursive: true });
  const dest = join(libSubdir, `${hash}${ext}`);
  if (!existsSync(dest)) copyFileSync(srcFile, dest);

  // Reuse an existing project asset if this exact file is already registered in the project.
  const existing = draft.assets.find((a) => {
    const p = assetPath(draft, targetDir, a);
    return samePath(p, dest) || fileHash(p) === hash;
  });
  if (existing) {
    existing.subjects = mergeSubjects(existing.subjects, srcAsset.subjects);
    return { assetId: existing.id, added: false };
  }

  const assetId = freeAssetId(preferredId, takenAssetIds);
  const copied = makeCopiedAsset(srcAsset, assetId, dest);
  draft.assets.push(copied);
  await ensureCached(draft, targetDir, copied).catch(() => {});
  return { assetId, added: true };
}

/** Strips `LibraryEntry`-only wrapper fields to obtain a plain `CastMember`. */
function stripLibraryMeta(entry: LibraryEntry): CastMember {
  const copy = structuredClone(entry) as Record<string, unknown>;
  delete copy.version;
  delete copy.updatedAt;
  delete copy.fromProject;
  delete copy.tags;
  return copy as CastMember;
}

/**
 * Imports a shared library entry into a project (copy-on-add), or pulls updates into an existing linked cast member
 * (`mode: "update"`, preserving its local `@id`, shot references, and project-local footage/transcript links).
 */
export async function importFromLibrary(
  projectId: string,
  libraryId: string,
  opts?: { asId?: string; mode?: "add" | "update"; targetId?: string; includeDeps?: boolean },
): Promise<ImportCastResult> {
  const { file: libFile, dir: libDir } = loadLibrary();
  const primaryEntry = libFile.cast.find((m) => m.id === libraryId);
  if (!primaryEntry) throw new Error(`No "${libraryId}" in the shared library`);

  const mode = opts?.mode ?? "add";
  const chain = opts?.includeDeps === false ? [primaryEntry] : castDependencies(libraryId, libFile.cast);
  const { doc: initialDoc, dir: targetDir } = loadFile(projectId);
  const draft = structuredClone(initialDoc);
  const cast = (draft.cast ??= []);
  const takenCastIds = new Set(cast.map((m) => m.id));
  const takenAssetIds = new Set(draft.assets.map((a) => a.id));
  const now = new Date().toISOString();

  // Decide which local cast id each library entry in `chain` maps to, and whether it's newly added or updated in place.
  const localIdByLib = new Map<string, string>();
  const actionByLib = new Map<string, "add" | "update" | "reuse">();

  for (const entry of chain) {
    const isPrimary = entry.id === primaryEntry.id;
    if (isPrimary && mode === "update") {
      const existing =
        (opts?.targetId ? cast.find((m) => m.id === opts.targetId) : undefined) ??
        cast.find((m) => m.library?.id === entry.id) ??
        cast.find((m) => m.id === entry.id && m.kind === entry.kind);
      if (!existing) throw new Error(`No cast member "${opts?.targetId ?? entry.id}" to update in "${projectId}"`);
      localIdByLib.set(entry.id, existing.id);
      actionByLib.set(entry.id, "update");
      continue;
    }

    if (!isPrimary) {
      // Dependency (wardrobe or style): reuse an already-linked local copy (or matching id+kind) if present.
      const existing = cast.find((m) => m.library?.id === entry.id && m.kind === entry.kind) ?? cast.find((m) => m.id === entry.id && m.kind === entry.kind);
      if (existing) {
        localIdByLib.set(entry.id, existing.id);
        // If pulling updates and the local dependency is missing a variant referenced by the primary entry, or is behind
        // without local edits, update the dependency cleanly too so all outfit/style references stay valid.
        const neededVariants = new Set<string>();
        for (const r of [primaryEntry.outfit, ...(primaryEntry.variants ?? []).map((v) => v.outfit)]) {
          if (r?.startsWith(`${entry.id}/`)) neededVariants.add(r.slice(entry.id.length + 1));
        }
        const missingVariant = [...neededVariants].some((vid) => !existing.variants?.some((v) => v.id === vid));
        const localStatus = existing.library?.id === entry.id ? syncStateOf(existing, draft, targetDir, libFile) : undefined;
        actionByLib.set(entry.id, missingVariant || (mode === "update" && localStatus === "behind") ? "update" : "reuse");
        continue;
      }
    }

    const desired = isPrimary && opts?.asId?.trim() ? opts.asId.trim() : entry.id;
    const localId = freeCastId(desired, takenCastIds, entry.kind);
    takenCastIds.add(localId);
    localIdByLib.set(entry.id, localId);
    actionByLib.set(entry.id, "add");
  }

  let assetsAdded = 0;
  const importedMembers: CastMember[] = [];

  for (const entry of chain) {
    const act = actionByLib.get(entry.id)!;
    const localId = localIdByLib.get(entry.id)!;
    if (act === "reuse") {
      importedMembers.push(cast.find((m) => m.id === localId)!);
      continue;
    }

    // Copy every referenced library asset into projects/<id>/made/library/.
    const assetIds = castMemberAssets(entry, { includeSeen: "all" });
    const assetMap = new Map<string, string>();
    for (const libAid of assetIds) {
      const libAsset = libFile.assets.find((a) => a.id === libAid);
      if (!libAsset) continue;
      const srcFile = join(libDir, libAsset.path);
      if (!existsSync(srcFile)) continue;
      const copied = await copyAssetIntoProject(draft, targetDir, libAsset, srcFile, `${localId}-${libAsset.kind === "video" ? "clip" : "ref"}`, takenAssetIds);
      assetMap.set(libAid, copied.assetId);
      if (copied.added) assetsAdded++;
    }

    const baseMember = stripLibraryMeta(entry);
    const remapped = remapCastRefs(remapCastAssets(baseMember, assetMap, { dropUnmapped: true, dropHeard: true }), localIdByLib);
    remapped.id = localId;
    remapped.library = { id: entry.id, version: entry.version, syncedAt: now };

    if (act === "update") {
      const idx = cast.findIndex((m) => m.id === localId);
      const prev = cast[idx]!;
      // Preserve project-local transcript links (`heard`) and project-local video `seen` links when pulling an update.
      if (prev.heard?.length) remapped.heard = prev.heard;
      const prevVideoSeen = (prev.seen ?? []).filter((s) => draft.assets.find((a) => a.id === s.asset)?.kind === "video");
      if (prevVideoSeen.length) {
        const mergedSeen = [...(remapped.seen ?? [])];
        for (const s of prevVideoSeen) if (!mergedSeen.some((x) => x.asset === s.asset && x.subject === s.subject)) mergedSeen.push(s);
        remapped.seen = mergedSeen;
      }
      cast[idx] = remapped;
    } else {
      cast.push(remapped);
    }
    importedMembers.push(remapped);
  }

  // Persist atomically onto the project (re-applying cleanly on top of latest file to avoid clobbering concurrent edits).
  updateFile(projectId, (latest) => {
    for (const a of draft.assets) {
      const idx = latest.assets.findIndex((x) => x.id === a.id);
      if (idx >= 0) latest.assets[idx] = a;
      else latest.assets.push(a);
    }
    const targetCast = (latest.cast ??= []);
    for (const m of importedMembers) {
      const idx = targetCast.findIndex((x) => x.id === m.id);
      if (idx >= 0) targetCast[idx] = m;
      else targetCast.push(m);
    }
  });

  const primaryLocalId = localIdByLib.get(primaryEntry.id)!;
  const finalPrimary = importedMembers.find((m) => m.id === primaryLocalId)!;
  const deps = importedMembers.filter((m) => m.id !== primaryLocalId);
  return { member: finalPrimary, deps, assetsAdded, updated: actionByLib.get(primaryEntry.id) === "update" };
}

/**
 * Imports a cast member (plus transitive wardrobe/style dependencies and media) directly from another project.
 * When `saveToLibrary` is true, saves it to the workspace shared library first and imports from there so both
 * projects are linked for future push/pull sync.
 */
export async function importCastFromProject(
  targetProjectId: string,
  sourceProjectId: string,
  castId: string,
  opts?: { asId?: string; saveToLibrary?: boolean; tags?: string[] },
): Promise<ImportCastResult & { libraryId?: string }> {
  if (targetProjectId === sourceProjectId) throw new Error("Choose a different project to import from");
  if (opts?.saveToLibrary) {
    const saved = await saveToLibrary(sourceProjectId, castId, { tags: opts.tags });
    const imported = await importFromLibrary(targetProjectId, saved.entry.id, { asId: opts.asId });
    return { ...imported, libraryId: saved.entry.id };
  }

  const { doc: srcDoc, dir: srcDir } = loadFile(sourceProjectId);
  const primary = srcDoc.cast?.find((m) => m.id === castId);
  if (!primary) throw new Error(`No cast member "${castId}" in project "${sourceProjectId}"`);
  const chain = castDependencies(castId, srcDoc.cast);

  const { doc: targetDoc, dir: targetDir } = loadFile(targetProjectId);
  const draft = structuredClone(targetDoc);
  const cast = (draft.cast ??= []);
  const takenCastIds = new Set(cast.map((m) => m.id));
  const takenAssetIds = new Set(draft.assets.map((a) => a.id));

  const localIdBySrc = new Map<string, string>();
  const reuse = new Set<string>();
  for (const m of chain) {
    const isPrimary = m.id === primary.id;
    if (!isPrimary) {
      const existing = (m.library?.id ? cast.find((x) => x.library?.id === m.library!.id && x.kind === m.kind) : undefined) ?? cast.find((x) => x.id === m.id && x.kind === m.kind);
      if (existing) {
        const neededVariants = new Set<string>();
        for (const r of [primary.outfit, ...(primary.variants ?? []).map((v) => v.outfit)]) {
          if (r?.startsWith(`${m.id}/`)) neededVariants.add(r.slice(m.id.length + 1));
        }
        const hasAllVariants = [...neededVariants].every((vid) => existing.variants?.some((v) => v.id === vid));
        if (hasAllVariants) {
          localIdBySrc.set(m.id, existing.id);
          reuse.add(m.id);
          continue;
        }
      }
    }
    const desired = isPrimary && opts?.asId?.trim() ? opts.asId.trim() : m.id;
    const localId = freeCastId(desired, takenCastIds, m.kind);
    takenCastIds.add(localId);
    localIdBySrc.set(m.id, localId);
  }

  let assetsAdded = 0;
  const importedMembers: CastMember[] = [];
  for (const m of chain) {
    const localId = localIdBySrc.get(m.id)!;
    if (reuse.has(m.id)) {
      importedMembers.push(cast.find((x) => x.id === localId)!);
      continue;
    }
    const assetIds = castMemberAssets(m, { includeSeen: "images", assets: srcDoc.assets });
    const assetMap = new Map<string, string>();
    for (const srcAid of assetIds) {
      const srcAsset = srcDoc.assets.find((a) => a.id === srcAid);
      if (!srcAsset) continue;
      const srcFile = assetPath(srcDoc, srcDir, srcAsset);
      if (!existsSync(srcFile)) continue;
      const copied = await copyAssetIntoProject(draft, targetDir, srcAsset, srcFile, `${localId}-${srcAsset.kind === "video" ? "clip" : "ref"}`, takenAssetIds);
      assetMap.set(srcAid, copied.assetId);
      if (copied.added) assetsAdded++;
    }
    const remapped = remapCastRefs(remapCastAssets(m, assetMap, { dropUnmapped: true, dropHeard: true }), localIdBySrc);
    remapped.id = localId;
    cast.push(remapped);
    importedMembers.push(remapped);
  }

  updateFile(targetProjectId, (latest) => {
    for (const a of draft.assets) {
      const idx = latest.assets.findIndex((x) => x.id === a.id);
      if (idx >= 0) latest.assets[idx] = a;
      else latest.assets.push(a);
    }
    const targetCast = (latest.cast ??= []);
    for (const m of importedMembers) {
      if (!targetCast.some((x) => x.id === m.id)) targetCast.push(m);
    }
  });

  const finalPrimary = importedMembers.find((m) => m.id === localIdBySrc.get(primary.id))!;
  const deps = importedMembers.filter((m) => m.id !== finalPrimary.id);
  return { member: finalPrimary, deps, assetsAdded, updated: false };
}

/** Updates editable metadata (name or tags) on a shared library entry. */
export function updateLibraryEntry(libraryId: string, patch: { name?: string; tags?: string[] }): LibraryEntry {
  const { file } = loadLibrary();
  const copy = structuredClone(file);
  const entry = copy.cast.find((m) => m.id === libraryId);
  if (!entry) throw new Error(`No "${libraryId}" in the shared library`);
  if (patch.name !== undefined) entry.name = patch.name.trim();
  if (patch.tags !== undefined) {
    const clean = [...new Set(patch.tags.map((t) => t.trim()).filter(Boolean))];
    if (clean.length) entry.tags = clean;
    else delete entry.tags;
  }
  const libDir = libraryDir();
  entry.version = castFingerprint(
    entry,
    copy.assets,
    (aid) => fileHash(join(libDir, copy.assets.find((a) => a.id === aid)?.path ?? "")),
    (ref) => ref,
  );
  entry.updatedAt = new Date().toISOString();
  const written = writeLibrary(copy);
  return written.file.cast.find((m) => m.id === libraryId)!;
}

/**
 * Removes an entry from the workspace shared library and cleans up any unreferenced media files.
 * Existing project copies keep working untouched. Refuses when another library entry still references it
 * unless `force` is true (which clears those links first).
 */
export function deleteLibraryEntry(libraryId: string, opts?: { force?: boolean }): { removed: string } {
  const { file } = loadLibrary();
  const copy = structuredClone(file);
  const idx = copy.cast.findIndex((m) => m.id === libraryId);
  if (idx < 0) throw new Error(`No "${libraryId}" in the shared library`);
  const dependents = copy.cast.filter(
    (m) =>
      m.id !== libraryId &&
      (m.style === libraryId || m.outfit?.split("/")[0] === libraryId || m.variants?.some((v) => v.outfit?.split("/")[0] === libraryId)),
  );
  if (dependents.length && !opts?.force) {
    throw new Error(`Still used in the shared library by ${dependents.map((d) => `@${d.id}`).join(", ")} — remove or update them first`);
  }
  for (const d of dependents) {
    if (d.style === libraryId) delete d.style;
    if (d.outfit?.split("/")[0] === libraryId) delete d.outfit;
    for (const v of d.variants ?? []) if (v.outfit?.split("/")[0] === libraryId) delete v.outfit;
  }
  copy.cast.splice(idx, 1);
  writeLibrary(copy);
  return { removed: libraryId };
}

function syncStateOf(m: CastMember, doc: ProjectFile, dir: string, libFile: LibraryFile): LibrarySyncState {
  if (!m.library) return "missing";
  const libEntry = libFile.cast.find((x) => x.id === m.library!.id);
  if (!libEntry) return "missing";
  const localVersion = castFingerprint(
    m,
    doc.assets,
    (aid) => {
      const a = doc.assets.find((x) => x.id === aid);
      return a ? fileHash(assetPath(doc, dir, a)) : undefined;
    },
    projectRefResolver(doc.cast),
  );
  if (localVersion === libEntry.version) return "synced";
  const localChanged = localVersion !== m.library.version;
  const libChanged = libEntry.version !== m.library.version;
  if (localChanged && libChanged) return "diverged";
  if (localChanged) return "ahead";
  if (libChanged) return "behind";
  return "synced";
}

/** Computes sync state for every cast member in a project that is linked to the shared library. */
export function librarySyncStatus(projectId: string): Record<string, CastLibrarySyncStatus> {
  const { doc, dir } = loadFile(projectId);
  const { file: libFile } = loadLibrary();
  const out: Record<string, CastLibrarySyncStatus> = {};
  const resolveRef = projectRefResolver(doc.cast);
  for (const m of doc.cast ?? []) {
    if (!m.library) continue;
    const libEntry = libFile.cast.find((x) => x.id === m.library!.id);
    const localVersion = castFingerprint(
      m,
      doc.assets,
      (aid) => {
        const a = doc.assets.find((x) => x.id === aid);
        return a ? fileHash(assetPath(doc, dir, a)) : undefined;
      },
      resolveRef,
    );
    let state: LibrarySyncState;
    if (!libEntry) state = "missing";
    else if (localVersion === libEntry.version) state = "synced";
    else {
      const localChanged = localVersion !== m.library.version;
      const libChanged = libEntry.version !== m.library.version;
      state = localChanged && libChanged ? "diverged" : localChanged ? "ahead" : libChanged ? "behind" : "synced";
    }
    out[m.id] = {
      libraryId: m.library.id,
      state,
      syncedVersion: m.library.version,
      localVersion,
      ...(libEntry ? { libraryVersion: libEntry.version, libraryUpdatedAt: libEntry.updatedAt } : {}),
      ...(m.library.syncedAt ? { syncedAt: m.library.syncedAt } : {}),
    };
  }
  return out;
}

/** Convenience helper used by HTTP media serving to locate and cache a library asset. */
export async function libraryMediaFile(assetId: string, kind: string | undefined): Promise<{ file: string; asset: Asset; dir: string } | undefined> {
  const { file: libFile, dir } = loadLibrary();
  const a = libFile.assets.find((x) => x.id === assetId);
  if (!a) return undefined;
  const original = join(dir, a.path);
  const c = cachePaths(dir, a.id);
  const missing = (kind === "poster" && !existsSync(c.poster)) || (kind === "strip" && a.kind === "video" && !existsSync(c.strip)) || (kind === "image" && a.kind === "image" && !existsSync(c.image));
  if (missing && existsSync(original)) await ensureCached({ sources: [] }, dir, a).catch(() => {});
  const pick =
    kind === "proxy" ? (existsSync(c.proxy) ? c.proxy : original)
    : kind === "image" ? (existsSync(c.image) ? c.image : original)
    : kind === "poster" ? (existsSync(c.poster) ? c.poster : original)
    : kind === "strip" ? c.strip
    : original;
  return { file: pick, asset: a, dir };
}
