/**
 * Sound effects:
 * - Built-in CC0-1.0 studio kit (287 Wyzowl SFX Kit + 33 recorded one-shots, 7 seamless ambient beds, 48 kHz 16-bit FLAC in
 *   `packages/engine/sfx/`, plus legacy short-name aliases so existing cuts upgrade automatically).
 * - Local SFX libraries: any folders the person configures in Settings → Sounds plus `<WORKSPACE>/library/sfx/`,
 *   recursively walked and cached by mtime/size so agents and the Studio sound browser can search, audition, and
 *   import real foley & personal SFX packs at $0.
 * - ElevenLabs text-to-sound generation (`generateSfx`) for bespoke custom foley.
 */
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, extname, join, relative, resolve, sep } from "node:path";
import {
  resolveBuiltinSfxId,
  everyWordThenAny,
  scoreSfxMatch,
  searchBuiltinSfx,
  SFX_CATALOG,
  SFX_CATEGORIES,
  sfxQueryTokens,
  slugify,
  type Asset,
  type SfxCatalogEntry,
  type SfxCategoryInfo,
  type SfxMarkers,
} from "@beatsheet/schema";
import { addAsset } from "./ingest.ts";
import { libraryDir } from "./library.ts";
import { expandHome, projectDir, RESOURCES, samePath } from "./paths.ts";
import { replaceFile } from "./platform.ts";
import { AUDIO_EXT, kindOf, probe } from "./probe.ts";
import { getSecret, readSettings, SETTINGS_DIR, updateSettings, type SoundFolder } from "./settings.ts";
import { loadProject } from "./store.ts";

export const SFX_DIR = join(RESOURCES, "packages", "engine", "sfx");
const INDEX_FILE = () => join(SETTINGS_DIR, "sfx-index.json");
const MAX_FILES_PER_FOLDER = 25_000;
const SKIP_DIRS = new Set(["node_modules", ".git", ".Trash", "__MACOSX", ".beatsheet", ".cache"]);

/** Resolves a built-in sound ID or legacy alias to its audio file on disk (`.flac` preferred, `.wav` fallback). */
export function builtinSfxFile(name: string): string | undefined {
  const canonical = resolveBuiltinSfxId(name);
  if (!canonical) return undefined;
  for (const ext of [".flac", ".wav"]) {
    const file = join(SFX_DIR, `${canonical}${ext}`);
    if (existsSync(file)) return file;
  }
  return undefined;
}

export type SoundFolderStatus = {
  id: string;
  path: string;
  label: string;
  exists: boolean;
  count: number;
  addedAt?: string;
  /** True for the automatic workspace `<WORKSPACE>/library/sfx/` folder. */
  workspace?: boolean;
};

export type LocalSfxEntry = {
  /** Opaque, path-safe ID (`local:<folderId>:<sha12>`) used for HTTP auditioning & `import_sfx`. */
  localId: string;
  folderId: string;
  folderLabel: string;
  /** Absolute path on disk. */
  path: string;
  /** Path relative to the configured folder, using forward slashes. */
  relPath: string;
  name: string;
  category: string;
  tags: string[];
  size: number;
  mtimeMs: number;
  duration?: number;
};

export type UnifiedSfxSource = "builtin" | "local" | "project";

export type UnifiedSfxHit = {
  source: UnifiedSfxSource;
  /** For `builtin` and `project`, usable directly as `cue.sound`. For `local`, pass `localId` to `import_sfx`. */
  id: string;
  name: string;
  category: string;
  description?: string;
  useFor?: string[];
  avoidFor?: string[];
  tags: string[];
  duration?: number;
  markers?: SfxMarkers;
  syncAt?: number;
  syncMeets?: string;
  lufs?: number;
  underVoiceoverDb?: number;
  character?: string;
  loopable?: boolean;
  /** Present for `local` hits: opaque ID for auditioning/importing, folder label, and relative path. */
  localId?: string;
  folderLabel?: string;
  relPath?: string;
  path?: string;
};

export type UnifiedSfxSearchOpts = {
  query?: string;
  category?: string;
  source?: "all" | UnifiedSfxSource;
  /** Optional project id so `project` SFX assets are included in search results. */
  project?: string;
  loopable?: boolean;
  minSeconds?: number;
  maxSeconds?: number;
  limit?: number;
};

export type UnifiedSfxSearchResult = {
  hits: UnifiedSfxHit[];
  categories: SfxCategoryInfo[];
  localCategories: string[];
  counts: { builtin: number; local: number; project: number };
  folders: SoundFolderStatus[];
  /** No sound matched every word, so these match some of them. */
  closest?: boolean;
};

type CachedProbe = { size: number; mtimeMs: number; duration?: number };
type FolderCache = {
  scannedAt: number;
  entries: LocalSfxEntry[];
};

const memFolders = new Map<string, FolderCache>();
const CACHE_TTL_MS = 15_000;
let probeCacheLoaded = false;
const probeCache = new Map<string, CachedProbe>();

function loadProbeCache() {
  if (probeCacheLoaded) return;
  probeCacheLoaded = true;
  try {
    const raw = JSON.parse(readFileSync(INDEX_FILE(), "utf8")) as { probes?: Record<string, CachedProbe> };
    if (raw.probes && typeof raw.probes === "object") {
      for (const [k, v] of Object.entries(raw.probes)) probeCache.set(k, v);
    }
  } catch {
    // First run or unreadable cache: start clean.
  }
}

function saveProbeCache() {
  try {
    mkdirSync(SETTINGS_DIR, { recursive: true });
    const obj: Record<string, CachedProbe> = {};
    // Cap persisted probe entries cleanly.
    let count = 0;
    for (const [k, v] of probeCache) {
      obj[k] = v;
      if (++count >= 50_000) break;
    }
    const tmp = `${INDEX_FILE()}.tmp`;
    writeFileSync(tmp, JSON.stringify({ version: 1, probes: obj }));
    replaceFile(tmp, INDEX_FILE());
  } catch {
    // Non-fatal: cache is purely an optimization.
  }
}

const hash12 = (s: string) => createHash("sha1").update(s).digest("hex").slice(0, 12);

/** Humanizes a filename like `SFX_Door_Creak_02.wav` -> `Door Creak 02`. */
function humanizeAudioName(file: string): string {
  const stem = basename(file, extname(file))
    .replace(/^(sfx|fx|snd)[_\-\s]+/i, "")
    .replace(/[_\-]+/g, " ")
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .replace(/\s+/g, " ")
    .trim();
  return stem || basename(file, extname(file));
}

function tokenizeParts(parts: string[]): string[] {
  const out = new Set<string>();
  for (const p of parts) {
    const split = p
      .replace(/([a-z])([A-Z])/g, "$1 $2")
      .toLowerCase()
      .split(/[^a-z0-9]+/);
    for (const tok of split) {
      if (tok.length >= 2 && !/^\d+$/.test(tok)) out.add(tok);
    }
  }
  return [...out];
}

function configuredFolders(): Array<{ id: string; path: string; label: string; addedAt?: string; workspace?: boolean }> {
  const out: Array<{ id: string; path: string; label: string; addedAt?: string; workspace?: boolean }> = [];
  const wsDir = join(libraryDir(), "sfx");
  if (existsSync(wsDir)) {
    out.push({ id: "workspace", path: wsDir, label: "Shared SFX library", workspace: true });
  }
  const saved = readSettings().sounds?.folders ?? [];
  for (const f of saved) {
    const abs = resolve(expandHome(f.path));
    if (out.some((x) => samePath(x.path, abs))) continue;
    out.push({
      id: f.id,
      path: abs,
      label: f.label?.trim() || basename(abs) || abs,
      addedAt: f.addedAt,
    });
  }
  return out;
}

function scanSoundFolder(folder: { id: string; path: string; label: string }, force = false): LocalSfxEntry[] {
  loadProbeCache();
  const root = resolve(expandHome(folder.path));
  if (!existsSync(root)) return [];
  const cached = memFolders.get(root);
  if (!force && cached && Date.now() - cached.scannedAt < CACHE_TTL_MS) {
    return cached.entries;
  }
  const entries: LocalSfxEntry[] = [];
  const seenDirs = new Set<string>();
  const walk = (dir: string, depth: number) => {
    if (depth > 8 || entries.length >= MAX_FILES_PER_FOLDER) return;
    if (seenDirs.has(dir)) return;
    seenDirs.add(dir);
    let dirents;
    try {
      dirents = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    dirents.sort((a, b) => a.name.localeCompare(b.name));
    for (const d of dirents) {
      if (entries.length >= MAX_FILES_PER_FOLDER) break;
      if (d.name.startsWith(".") || SKIP_DIRS.has(d.name)) continue;
      const full = join(dir, d.name);
      if (d.isDirectory()) {
        walk(full, depth + 1);
      } else if (d.isFile() && AUDIO_EXT.has(extname(d.name).toLowerCase())) {
        let st;
        try {
          st = statSync(full);
        } catch {
          continue;
        }
        const rel = relative(root, full).split(sep).join("/");
        const segs = rel.split("/");
        const dirSegs = segs.slice(0, -1);
        const topCat = dirSegs[0] ? slugify(dirSegs[0]) : slugify(folder.label) || "local";
        const name = humanizeAudioName(d.name);
        const tags = tokenizeParts([folder.label, ...dirSegs, name]);
        const probed = probeCache.get(full);
        const duration = probed && probed.size === st.size && probed.mtimeMs === st.mtimeMs ? probed.duration : undefined;
        entries.push({
          localId: `local:${folder.id}:${hash12(rel)}`,
          folderId: folder.id,
          folderLabel: folder.label,
          path: full,
          relPath: rel,
          name,
          category: topCat,
          tags,
          size: st.size,
          mtimeMs: st.mtimeMs,
          ...(duration !== undefined ? { duration } : {}),
        });
      }
    }
  };
  walk(root, 0);
  memFolders.set(root, { scannedAt: Date.now(), entries });
  return entries;
}

/** Lists configured local SFX folders (plus workspace `library/sfx/` when present) with indexed file counts. */
export function listSoundFolders(force = false): SoundFolderStatus[] {
  const folders = configuredFolders();
  return folders.map((f) => {
    const exists = existsSync(f.path);
    const entries = exists ? scanSoundFolder(f, force) : [];
    return {
      id: f.id,
      path: f.path,
      label: f.label,
      exists,
      count: entries.length,
      ...(f.addedAt ? { addedAt: f.addedAt } : {}),
      ...(f.workspace ? { workspace: true } : {}),
    };
  });
}

/** Adds a local sound effects folder to Settings → Sounds and immediately scans it. */
export function addSoundFolder(folderPath: string, label?: string): SoundFolderStatus {
  const abs = resolve(expandHome(folderPath));
  if (!existsSync(abs) || !statSync(abs).isDirectory()) {
    throw new Error(`No folder at ${abs}`);
  }
  const cleanLabel = label?.trim() || basename(abs) || abs;
  let folder!: SoundFolder;
  updateSettings((s) => {
    const list = (s.sounds ??= {}).folders ?? [];
    const existing = list.find((f) => samePath(resolve(expandHome(f.path)), abs));
    if (existing) {
      if (label?.trim()) existing.label = cleanLabel;
      folder = existing;
    } else {
      const used = new Set(list.map((f) => f.id));
      const base = slugify(cleanLabel).slice(0, 24) || "sfx";
      let id = base;
      for (let n = 2; used.has(id) || id === "workspace"; n++) id = `${base}-${n}`;
      folder = { id, path: abs, label: cleanLabel, addedAt: new Date().toISOString() };
      list.push(folder);
    }
    s.sounds.folders = list;
  });
  memFolders.delete(abs);
  const entries = scanSoundFolder({ id: folder.id, path: abs, label: folder.label ?? cleanLabel }, true);
  return {
    id: folder.id,
    path: abs,
    label: folder.label ?? cleanLabel,
    exists: true,
    count: entries.length,
    addedAt: folder.addedAt,
  };
}

/** Removes a configured local sound effects folder from Settings → Sounds. */
export function removeSoundFolder(idOrPath: string): SoundFolderStatus[] {
  const targetAbs = resolve(expandHome(idOrPath));
  updateSettings((s) => {
    const list = s.sounds?.folders ?? [];
    const next = list.filter((f) => f.id !== idOrPath && !samePath(resolve(expandHome(f.path)), targetAbs));
    if (next.length) (s.sounds ??= {}).folders = next;
    else if (s.sounds) delete s.sounds.folders;
  });
  memFolders.clear();
  return listSoundFolders(true);
}

/** Rescans all configured local sound effects folders. */
export function refreshSoundIndex(): { folders: SoundFolderStatus[]; totalLocal: number } {
  memFolders.clear();
  const folders = listSoundFolders(true);
  return { folders, totalLocal: folders.reduce((n, f) => n + f.count, 0) };
}

function allLocalEntries(force = false): LocalSfxEntry[] {
  const out: LocalSfxEntry[] = [];
  for (const f of configuredFolders()) {
    if (!existsSync(f.path)) continue;
    out.push(...scanSoundFolder(f, force));
  }
  return out;
}

/** Safely resolves an opaque `localId` back to its verified audio file on disk. */
export function resolveLocalSfxFile(localId: string): { file: string; entry: LocalSfxEntry } | undefined {
  const entry = allLocalEntries().find((e) => e.localId === localId);
  if (!entry || !existsSync(entry.path)) return undefined;
  // Double-check containment inside a configured sound folder root.
  const allowed = configuredFolders().some((f) => {
    const root = resolve(expandHome(f.path));
    return entry.path === root || entry.path.startsWith(root + sep);
  });
  if (!allowed) return undefined;
  return { file: entry.path, entry };
}

async function ensureDurations(entries: LocalSfxEntry[]) {
  const missing = entries.filter((e) => e.duration === undefined);
  if (!missing.length) return;
  loadProbeCache();
  let dirty = false;
  const concurrency = 4;
  let i = 0;
  await Promise.all(
    Array.from({ length: Math.min(concurrency, missing.length) }, async () => {
      while (i < missing.length) {
        const item = missing[i++]!;
        try {
          const info = await probe(item.path);
          if (info.duration !== undefined) {
            item.duration = Math.round(info.duration * 1000) / 1000;
            probeCache.set(item.path, { size: item.size, mtimeMs: item.mtimeMs, duration: item.duration });
            dirty = true;
          }
        } catch {
          probeCache.set(item.path, { size: item.size, mtimeMs: item.mtimeMs });
          dirty = true;
        }
      }
    }),
  );
  if (dirty) saveProbeCache();
}

function builtinToHit(e: SfxCatalogEntry): UnifiedSfxHit {
  return {
    source: "builtin",
    id: e.id,
    name: e.name,
    category: e.category,
    description: e.description,
    useFor: e.useFor,
    avoidFor: e.avoidFor,
    tags: e.tags,
    duration: e.duration,
    markers: e.markers,
    syncAt: e.syncAt,
    syncMeets: e.syncMeets,
    lufs: e.lufs,
    underVoiceoverDb: e.underVoiceoverDb,
    character: e.character,
    loopable: e.loopable,
  };
}

function localToHit(e: LocalSfxEntry): UnifiedSfxHit {
  return {
    source: "local",
    id: e.localId,
    localId: e.localId,
    name: e.name,
    category: e.category,
    tags: e.tags,
    duration: e.duration,
    folderLabel: e.folderLabel,
    relPath: e.relPath,
    path: e.path,
  };
}

/**
 * Searches across beatsheet's built-in 327-sound CC0 catalog, configured local SFX folders (+ `library/sfx/`), and
 * optionally a project's own `sfx` assets.
 */
export async function searchSfx(opts: UnifiedSfxSearchOpts = {}): Promise<UnifiedSfxSearchResult> {
  const source = opts.source ?? "all";
  const limit = Math.max(1, Math.min(200, opts.limit ?? 30));
  const tokens = sfxQueryTokens(opts.query);
  const raw = opts.query?.trim().toLowerCase() ?? "";
  const catFilter = opts.category?.trim().toLowerCase();

  const folders = listSoundFolders();
  const localAll = allLocalEntries();
  const localCatSet = new Set(localAll.map((e) => e.category));

  let projectSfx: Asset[] = [];
  if (opts.project) {
    try {
      const { project } = loadProject(opts.project);
      projectSfx = project.assets.filter((a) => a.kind === "sfx" || (a.kind === "audio" && a.tags?.includes("sfx")));
    } catch {
      // Unknown project id: skip project assets gracefully.
    }
  }

  const aliasTarget = raw ? resolveBuiltinSfxId(raw) : undefined;
  type Scored = { hit: UnifiedSfxHit; score: number; localEntry?: LocalSfxEntry };
  const { found: scored, closest } = everyWordThenAny(tokens, (anyWord) => {
    const scored: Scored[] = [];
    if (source === "all" || source === "builtin") {
      const builtinHits = searchBuiltinSfx({
        query: opts.query,
        category: opts.category,
        loopable: opts.loopable,
        minSeconds: opts.minSeconds,
        maxSeconds: opts.maxSeconds,
        limit: limit * 2,
        anyWord,
      }).filter((e) => anyWord || scoreSfxMatch(e, tokens, raw) > 0 || aliasTarget === e.id);
      for (const [idx, e] of builtinHits.entries()) {
        const base = tokens.length ? scoreSfxMatch(e, tokens, raw, anyWord) || 100 : 10;
        scored.push({ hit: builtinToHit(e), score: base + (builtinHits.length - idx) * 0.01 });
      }
    }

    if (source === "all" || source === "local") {
      for (const e of localAll) {
        if (opts.loopable) {
          const isLoop = e.tags.some((t) => t === "loop" || t === "ambience" || t === "ambient" || t === "bed" || t === "room");
          if (!isLoop) continue;
        }
        if (catFilter && e.category.toLowerCase() !== catFilter && !e.category.toLowerCase().includes(catFilter) && !e.folderLabel.toLowerCase().includes(catFilter)) {
          continue;
        }
        if (e.duration !== undefined) {
          if (opts.minSeconds !== undefined && e.duration < opts.minSeconds) continue;
          if (opts.maxSeconds !== undefined && e.duration > opts.maxSeconds) continue;
        }
        const sc = scoreSfxMatch(
          { id: e.relPath, name: e.name, category: e.category, tags: e.tags, folderPath: `${e.folderLabel}/${e.relPath}` },
          tokens,
          raw,
          anyWord,
        );
        if (sc <= 0) continue;
        // Slightly prefer local matches when a user explicitly has local SFX matching the query.
        scored.push({ hit: localToHit(e), score: tokens.length ? sc + 2 : 5, localEntry: e });
      }
    }

    if ((source === "all" || source === "project") && projectSfx.length) {
      for (const a of projectSfx) {
        if (opts.loopable) continue;
        if (catFilter && catFilter !== "project") continue;
        if (a.duration !== undefined) {
          if (opts.minSeconds !== undefined && a.duration < opts.minSeconds) continue;
          if (opts.maxSeconds !== undefined && a.duration > opts.maxSeconds) continue;
        }
        const desc = a.provenance?.prompt;
        const sc = scoreSfxMatch(
          { id: a.id, name: a.label ?? a.id, category: "project", tags: a.tags ?? [], description: desc },
          tokens,
          raw,
          anyWord,
        );
        if (sc <= 0) continue;
        scored.push({
          hit: {
            source: "project",
            id: a.id,
            name: a.label ?? a.id,
            category: "project",
            description: desc,
            tags: a.tags ?? ["sfx"],
            duration: a.duration,
            markers: a.audioMarkers,
          },
          score: tokens.length ? sc + 4 : 8,
        });
      }
    }
    return scored;
  });

  scored.sort((a, b) => b.score - a.score || a.hit.name.localeCompare(b.hit.name));
  const picked = scored.slice(0, limit);

  // Lazily probe duration for the returned local hits so results include accurate lengths.
  const localToProbe = picked.map((x) => x.localEntry).filter((x): x is LocalSfxEntry => !!x);
  if (localToProbe.length) {
    await ensureDurations(localToProbe);
    for (const item of picked) {
      if (item.localEntry?.duration !== undefined) item.hit.duration = item.localEntry.duration;
    }
  }

  const finalHits = picked
    .map((x) => x.hit)
    .filter((h) => {
      if (h.duration === undefined) return true;
      if (opts.minSeconds !== undefined && h.duration < opts.minSeconds) return false;
      if (opts.maxSeconds !== undefined && h.duration > opts.maxSeconds) return false;
      return true;
    });

  return {
    hits: finalHits,
    categories: [...SFX_CATEGORIES],
    localCategories: [...localCatSet].sort(),
    counts: {
      builtin: SFX_CATALOG.length,
      local: localAll.length,
      project: projectSfx.length,
    },
    folders,
    ...(closest && { closest }),
  };
}

/**
 * Imports a local sound effect (either by `localId` from `search_sfx` or a direct audio file path) into a project as
 * an `sfx` asset with computed `audioMarkers` (`onset`, `peak`, `tailEnd`). Copies into `projects/<id>/sfx/` by
 * default (deduplicating by file content hash so re-importing the same sound reuses the existing asset).
 */
export async function importSfx(
  projectId: string,
  opts: { localId?: string; file?: string; id?: string; label?: string; copy?: boolean },
): Promise<{ asset: Asset; reused: boolean }> {
  let srcPath: string | undefined;
  let folderLabel: string | undefined;
  let extraTags: string[] = [];
  let defaultLabel: string | undefined;

  if (opts.localId) {
    const resolved = resolveLocalSfxFile(opts.localId);
    if (!resolved) throw new Error(`No local sound "${opts.localId}" (refresh Settings → Sounds if the folder moved)`);
    srcPath = resolved.file;
    folderLabel = resolved.entry.folderLabel;
    extraTags = resolved.entry.tags.slice(0, 5);
    defaultLabel = resolved.entry.name;
  } else if (opts.file) {
    const p = resolve(expandHome(opts.file));
    if (/[\\/]\.ssh[\\/]|[\\/]Keychains[\\/]|[\\/]Microsoft[\\/](Credentials|Vault)[\\/]|auth\.json$|\.credentials|\.env$/i.test(p)) {
      throw new Error("That file holds secrets; it can't go into a project");
    }
    if (!existsSync(p) || !statSync(p).isFile()) throw new Error(`No audio file at ${p}`);
    if (kindOf(p) !== "audio") throw new Error(`${basename(p)} isn't an audio file`);
    srcPath = p;
    defaultLabel = humanizeAudioName(p);
  } else {
    throw new Error("Pass either `localId` (from search_sfx) or `file` (path to an audio file)");
  }

  const bytes = readFileSync(srcPath);
  const sha = createHash("sha256").update(bytes).digest("hex").slice(0, 12);
  const ext = extname(srcPath).toLowerCase() || ".wav";
  const label = opts.label?.trim() || defaultLabel || basename(srcPath, ext);
  const base = slugify(opts.id ?? label).slice(0, 36) || "sfx";

  // Reuse an already-imported identical SFX asset in this project if present.
  const { project } = loadProject(projectId);
  const existing = project.assets.find(
    (a) =>
      (a.kind === "sfx" || a.tags?.includes("sfx")) &&
      (a.provenance?.params?.sha === sha || samePath(a.path, srcPath!)),
  );
  if (existing) return { asset: existing, reused: true };

  let targetPath = srcPath;
  if (opts.copy !== false) {
    const dir = join(projectDir(projectId), "sfx");
    mkdirSync(dir, { recursive: true });
    targetPath = join(dir, `${base}-${sha.slice(0, 8)}${ext}`);
    if (!existsSync(targetPath)) copyFileSync(srcPath, targetPath);
  }

  const asset = await addAsset(projectId, targetPath, {
    id: opts.id ? slugify(opts.id) : `sfx-${base}`,
    label,
    tags: [...new Set(["sfx", ...extraTags])],
    provenance: {
      source: "import",
      provider: folderLabel ? "local-sfx" : "file",
      params: { sha, ...(folderLabel ? { folder: folderLabel } : {}), from: basename(srcPath) },
      createdAt: new Date().toISOString(),
    },
  });
  return { asset, reused: false };
}

type SoundRequest = { prompt: string; seconds?: number; label?: string; loop?: boolean };

export function planSfx(req: SoundRequest) {
  const text = req.prompt.trim();
  if (!text) throw new Error("Describe the sound to make");
  const seconds = req.seconds === undefined ? undefined : Math.min(30, Math.max(0.5, req.seconds));
  return {
    provider: "elevenlabs",
    input: { text, ...(seconds ? { duration_seconds: seconds } : {}), ...(req.loop ? { loop: true } : {}), prompt_influence: 0.5 },
    direction: [
      "Try search_sfx first. Name the sound source, material, distance and room.",
      req.loop
        ? "Ask for a continuous texture with steady level and no distinct entrance or exit. Specify the loop length."
        : "Describe one event, its attack and decay. Allow enough time for the tail and align the cue to its peak.",
    ],
  };
}

/** Makes a sound effect with ElevenLabs and adds it to the project's assets (kind sfx), for sfx cues to use by id. */
export async function generateSfx(projectId: string, req: SoundRequest): Promise<Asset> {
  if (!readSettings().services.elevenlabs) throw new Error("Making sound effects needs an ElevenLabs key; the person can add one in Settings → Media services. The built-in sounds (search_sfx) work without one.");
  const key = await getSecret("elevenlabs");
  if (!key) throw new Error("The ElevenLabs key isn't in the Keychain any more. The person can add it again in Settings → Media services.");
  const { input } = planSfx(req);
  const res = await fetch("https://api.elevenlabs.io/v1/sound-generation?output_format=mp3_44100_128", {
    method: "POST",
    headers: { "xi-api-key": key, "content-type": "application/json" },
    body: JSON.stringify(input),
    signal: AbortSignal.timeout(120_000),
  });
  if (!res.ok) {
    const body = (await res.json().catch(() => ({}))) as { detail?: { message?: string } | { msg?: string }[] | string };
    const d = body.detail;
    throw new Error(`ElevenLabs couldn't make the sound: ${typeof d === "string" ? d : Array.isArray(d) ? d.map((x) => x.msg).join("; ") : (d?.message ?? res.status)}`);
  }
  const dir = join(projectDir(projectId), "sfx");
  mkdirSync(dir, { recursive: true });
  const base = slugify(req.label ?? req.prompt).slice(0, 36) || "sound";
  let file = join(dir, `${base}.mp3`);
  for (let n = 2; existsSync(file); n++) file = join(dir, `${base}-${n}.mp3`);
  writeFileSync(file, Buffer.from(await res.arrayBuffer()));
  return addAsset(projectId, file, {
    id: `sfx-${base}`,
    label: req.label ?? req.prompt.slice(0, 60),
    tags: ["sfx"],
    provenance: { source: "generated", provider: "elevenlabs", model: "eleven_text_to_sound_v2", prompt: input.text, createdAt: new Date().toISOString() },
  });
}
