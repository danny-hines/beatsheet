import type { Asset, CastMember } from "@beatsheet/schema";

/** Fold case and diacritics so keyword filtering ignores capitalization and accents. */
function fold(s: string): string {
  return s
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();
}

/** Split a search string into normalized keyword tokens (whitespace-separated AND terms). */
export function searchTokens(query: string): string[] {
  const f = fold(query).trim();
  return f ? f.split(/\s+/) : [];
}

/** Exact-word aliases for asset kind/origin so "photo" or "video" narrows by type without false substring hits. */
function assetKindKeywords(a: Asset): Set<string> {
  const words = new Set<string>();
  if (a.kind === "image") {
    words.add("image");
    words.add("images");
    words.add("photo");
    words.add("photos");
  } else if (a.kind === "video") {
    words.add("video");
    words.add("videos");
    words.add("clip");
    words.add("clips");
  } else if (a.kind === "music") {
    words.add("music");
  } else if (a.kind === "audio") {
    words.add("audio");
  } else if (a.kind === "voice") {
    words.add("voice");
  } else if (a.kind === "sfx") {
    words.add("sfx");
  }
  if (a.cutout) {
    words.add("cutout");
    words.add("cut-out");
    words.add("cutouts");
  }
  if (a.provenance?.source === "recorded") {
    words.add("recording");
    words.add("recordings");
    words.add("recorded");
  }
  return words;
}

function matchesText(haystack: string, noHyphen: string, token: string): boolean {
  if (haystack.includes(token)) return true;
  const compact = token.replace(/-/g, "");
  return compact.length > 0 && noHyphen.includes(compact);
}

/**
 * Whether an asset matches every keyword in a query across its description (label), tags,
 * logged moments, tracked subjects, path/id, generation prompt/cast, source folder, and kind.
 */
export function matchesAssetQuery(a: Asset, tokens: string[], sourceLabel?: string): boolean {
  if (!tokens.length) return true;
  const parts: string[] = [a.id, a.path];
  if (a.label) parts.push(a.label);
  if (a.tags?.length) parts.push(...a.tags);
  if (a.moments?.length) for (const m of a.moments) parts.push(m.label);
  if (a.subjects?.length) for (const s of a.subjects) parts.push(s.label);
  if (a.provenance?.prompt) parts.push(a.provenance.prompt);
  if (a.provenance?.cast?.length) for (const c of a.provenance.cast) parts.push(c, `@${c}`);
  if (sourceLabel) parts.push(sourceLabel);
  const haystack = fold(parts.join(" "));
  const noHyphen = haystack.replace(/-/g, "");
  const kinds = assetKindKeywords(a);
  return tokens.every((tok) => kinds.has(tok) || matchesText(haystack, noHyphen, tok));
}

/** Whether a cast or set member matches every keyword in a query. */
export function matchesCastQuery(m: CastMember, tokens: string[]): boolean {
  if (!tokens.length) return true;
  const kindWord =
    m.kind === "place"
      ? "set place"
      : m.kind === "character" && m.masked
        ? "character masked figure"
        : m.kind === "character" && m.nonHuman
          ? "character creature"
          : m.kind;
  const parts: string[] = [m.id, `@${m.id}`, m.name, kindWord];
  if (m.about) parts.push(m.about);
  if (m.wears) parts.push(m.wears);
  if (m.variants?.length) {
    for (const v of m.variants) {
      parts.push(v.id, `@${m.id}/${v.id}`, v.about);
      if (v.faceAbout) parts.push(v.faceAbout);
    }
  }
  const haystack = fold(parts.join(" "));
  const noHyphen = haystack.replace(/-/g, "");
  return tokens.every((tok) => matchesText(haystack, noHyphen, tok));
}
