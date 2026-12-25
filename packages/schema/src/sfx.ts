/**
 * Pure built-in sound effects catalog, alias resolution, sync-point lookup, and shared multi-token search scoring.
 *
 * Built-in defaults bundle 320 CC0-1.0 one-shots (Wyzowl SFX Kit, 33 of them replaced with recordings) plus 7 seamless CC0 ambient beds
 * (327 canonical sounds across 29 categories), alongside 23 legacy short-name aliases so every existing project stays
 * valid and immediately upgrades to the new audio.
 */
import { SFX_ALIASES, SFX_CATALOG, SFX_CATEGORIES, type SfxCatalogEntry, type SfxCategoryInfo, type SfxMarkers } from "./sfxData.ts";

export { SFX_ALIASES, SFX_CATALOG, SFX_CATEGORIES, type SfxCatalogEntry, type SfxCategoryInfo, type SfxMarkers };

export type LegacySfxSoundName = keyof typeof SFX_ALIASES;
export type SfxSoundName = string;

export const SFX_BY_ID: ReadonlyMap<string, SfxCatalogEntry> = new Map(SFX_CATALOG.map((e) => [e.id, e]));

/** Resolves any built-in sound name or legacy alias to its canonical catalog ID (or undefined if not built-in). */
export function resolveBuiltinSfxId(name: string): string | undefined {
  if (SFX_BY_ID.has(name)) return name;
  const aliased = (SFX_ALIASES as Record<string, string>)[name];
  return aliased && SFX_BY_ID.has(aliased) ? aliased : undefined;
}

/** Looks up the catalog entry for a canonical built-in ID or legacy alias. */
export function builtinSfxEntry(name: string): SfxCatalogEntry | undefined {
  const id = resolveBuiltinSfxId(name);
  return id ? SFX_BY_ID.get(id) : undefined;
}

/** True when `name` is a built-in sound (either canonical ID or legacy alias). */
export function isBuiltinSfx(name: string): boolean {
  return resolveBuiltinSfxId(name) !== undefined;
}

/** All valid built-in sound IDs (327 canonical IDs plus the 23 legacy aliases). */
export const SFX_SOUNDS: readonly string[] = [
  ...SFX_CATALOG.map((e) => e.id),
  ...Object.keys(SFX_ALIASES).filter((k) => !SFX_BY_ID.has(k)),
];

const secondsMap: Record<string, number> = {};
const markersMap: Record<string, SfxMarkers> = {};
for (const e of SFX_CATALOG) {
  secondsMap[e.id] = e.duration;
  markersMap[e.id] = e.markers;
}
for (const [alias, target] of Object.entries(SFX_ALIASES)) {
  const e = SFX_BY_ID.get(target);
  if (e) {
    secondsMap[alias] = e.duration;
    markersMap[alias] = e.markers;
  }
}

/** Duration in seconds for every built-in sound and legacy alias. */
export const SFX_SECONDS = secondsMap as Record<LegacySfxSoundName, number> & Record<string, number>;

/** Curated alignment markers (onset, curated sync point `peak`, audible `tailEnd`) for every built-in sound and alias. */
export const SFX_MARKERS = markersMap as Record<LegacySfxSoundName, SfxMarkers> & Record<string, SfxMarkers>;

export type SfxSearchQuery = {
  query?: string;
  category?: string;
  loopable?: boolean;
  minSeconds?: number;
  maxSeconds?: number;
  limit?: number;
  /** Any of the words will do. Left out, that's only tried when no sound matches them all. */
  anyWord?: boolean;
};

/** Normalizes a search query into lowercase alphanumeric tokens. */
export function sfxQueryTokens(query?: string): string[] {
  if (!query) return [];
  return query
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .map((t) => t.trim())
    .filter((t) => t.length > 0);
}

const FILLER = new Set(["the", "and", "for", "with", "into", "from", "that", "this"]);

/**
 * Shared weighted relevance scorer for SFX search (used for both the built-in catalog and local user SFX folders).
 * Returns 0 when not every query token matches at least one searchable field. With `anyWord`, one matching word is
 * enough, and the more of them match the higher it scores.
 */
export function scoreSfxMatch(
  fields: {
    id: string;
    name: string;
    category?: string;
    tags?: readonly string[];
    description?: string;
    useFor?: readonly string[];
    character?: string;
    folderPath?: string;
  },
  tokens: readonly string[],
  rawQuery = "",
  anyWord = false,
): number {
  if (!tokens.length) return 1;
  const idL = fields.id.toLowerCase();
  const nameL = fields.name.toLowerCase();
  const catL = (fields.category ?? "").toLowerCase();
  const tagsL = (fields.tags ?? []).map((t) => t.toLowerCase());
  const descL = (fields.description ?? "").toLowerCase();
  const useL = (fields.useFor ?? []).join(" ").toLowerCase();
  const charL = (fields.character ?? "").toLowerCase();
  const pathL = (fields.folderPath ?? "").toLowerCase();
  const qL = rawQuery.trim().toLowerCase();

  let score = 0, matched = 0;
  if (qL && idL === qL) score += 100;
  else if (qL && idL.startsWith(qL)) score += 40;

  for (const tok of tokens) {
    if (anyWord && (tok.length < 3 || FILLER.has(tok))) continue;
    let tokScore = 0;
    if (idL === tok || idL.split("-").includes(tok)) tokScore = Math.max(tokScore, 30);
    else if (idL.includes(tok)) tokScore = Math.max(tokScore, 18);

    if (tagsL.includes(tok)) tokScore = Math.max(tokScore, 26);
    else if (tagsL.some((t) => t.includes(tok))) tokScore = Math.max(tokScore, 14);

    if (catL === tok || catL.split("-").includes(tok)) tokScore = Math.max(tokScore, 22);
    else if (catL.includes(tok)) tokScore = Math.max(tokScore, 12);

    if (nameL.includes(tok)) tokScore = Math.max(tokScore, 20);
    if (useL.includes(tok)) tokScore = Math.max(tokScore, 16);
    if (charL.includes(tok)) tokScore = Math.max(tokScore, 14);
    if (pathL.includes(tok)) tokScore = Math.max(tokScore, 14);
    if (descL.includes(tok)) tokScore = Math.max(tokScore, 10);

    // Every token must hit somewhere so multi-word queries stay precise ("soft wooden door").
    if (tokScore === 0 && !anyWord) return 0;
    if (tokScore) matched++;
    score += tokScore;
  }
  return anyWord ? (score * matched) / tokens.length : score;
}

/**
 * Runs a search that wants every word first, and only when nothing has them all, again for any of them. A person or an
 * agent describes a moment ("drawer closing, wood"), and no sound is tagged with exactly those words.
 */
export function everyWordThenAny<T>(tokens: readonly string[], search: (anyWord: boolean) => T[]): { found: T[]; closest: boolean } {
  const found = search(false);
  if (found.length || tokens.length < 2) return { found, closest: false };
  const near = search(true);
  return { found: near, closest: near.length > 0 };
}

/** Searches the built-in CC0 sound catalog by free-text query, category, loopability and duration range. */
export function searchBuiltinSfx(opts: SfxSearchQuery = {}): SfxCatalogEntry[] {
  const tokens = sfxQueryTokens(opts.query);
  const catFilter = opts.category?.trim().toLowerCase();
  const raw = opts.query?.trim().toLowerCase() ?? "";
  // Direct legacy alias match boosts the canonical entry to #1.
  const aliasTarget = raw ? resolveBuiltinSfxId(raw) : undefined;

  const search = (anyWord: boolean) => {
    const scored: { entry: SfxCatalogEntry; score: number }[] = [];
    for (const e of SFX_CATALOG) {
      if (catFilter && e.category.toLowerCase() !== catFilter && !e.category.toLowerCase().includes(catFilter)) continue;
      if (opts.loopable !== undefined && !!e.loopable !== opts.loopable) continue;
      if (opts.minSeconds !== undefined && e.duration < opts.minSeconds) continue;
      if (opts.maxSeconds !== undefined && e.duration > opts.maxSeconds) continue;

      let score = aliasTarget === e.id ? 200 : scoreSfxMatch(e, tokens, raw, anyWord);
      if (score <= 0) continue;
      // Slight preference for balanced "medium" variants when the query didn't ask for soft/hard/fast/slow.
      if (tokens.length && e.id.includes("-medium")) score += 1.5;
      scored.push({ entry: e, score });
    }
    return scored;
  };
  const scored = opts.anyWord ? search(true) : everyWordThenAny(tokens, search).found;
  scored.sort((a, b) => b.score - a.score || a.entry.id.localeCompare(b.entry.id));
  const limit = opts.limit ?? 30;
  return scored.slice(0, limit).map((x) => x.entry);
}
