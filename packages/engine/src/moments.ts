/** Local footage search. Only a log, a track, or a transcript can place a hit in source time. */
import { subjectAt, whoSpeaks, type Project, type SaidWord, type SubjectTrack } from "@beatsheet/schema";
import { loadProject } from "./store.ts";
import { readTranscript } from "./transcribe.ts";

export type MomentSearch = {
  cut?: string;
  query?: string;
  seconds?: number;
  limit?: number;
  ids?: string[];
  kind?: "video" | "image" | "audio";
  filter?: "all" | "used" | "unused";
};

export type MomentMatch = {
  asset: string;
  kind: NonNullable<MomentSearch["kind"]>;
  label?: string;
  rating: number;
  used: boolean;
  /** Preview window, in source seconds. Stills have no time bounds. */
  from?: number;
  to?: number;
  /** First matching word, logged moment, sound onset or tracked sample. Omitted for asset-level matches. */
  at?: number;
  moment?: string;
  strength?: number;
  speaker?: string;
  subject?: string;
  via: "moment" | "subject" | "speech" | "event" | "asset";
  evidence: string;
};

type Evidence = Pick<MomentMatch, "via" | "evidence" | "at" | "moment" | "strength" | "speaker" | "subject">;
type Ranked = { rank: number; hit: MomentMatch };

const tokens = (s: string): string[] => s.normalize("NFKD").toLowerCase().replace(/[\p{M}'’]/gu, "").match(/[\p{L}\p{N}]+/gu) ?? [];
const short = (s: string, max: number) => s.length > max ? s.slice(0, max - 1).trimEnd() + "…" : s;
const round = (s: number) => Math.round(s * 1e6) / 1e6;

/** Bound memory even if a phrase appears thousands of times. Competing previews of the same stretch keep the stronger evidence. */
function offer(top: Ranked[], candidate: Ranked, limit: number) {
  if (top.length >= limit && candidate.rank <= top.at(-1)!.rank) return;
  const { hit } = candidate;
  const overlaps = (other: MomentMatch) =>
    hit.asset === other.asset && (hit.from === undefined || other.from === undefined || Math.abs(hit.from - other.from) < (hit.to! - hit.from) / 2);
  if (top.some((r) => overlaps(r.hit) && r.rank >= candidate.rank)) return;
  for (let i = top.length - 1; i >= 0; i--) if (overlaps(top[i]!.hit)) top.splice(i, 1);
  const i = top.findIndex((r) => r.rank < candidate.rank);
  top.splice(i < 0 ? top.length : i, 0, candidate);
  if (top.length > limit) top.pop();
}

/**
 * Track the most recent word for each query term, never combining speakers or searching across a long pause.
 * A phrase late in a long answer lands on its own first word, not the start of the answer.
 */
function speechHits(
  words: SaidWord[],
  project: Project,
  asset: string,
  seconds: number,
  query: string[],
  metadata: Set<string>,
  emit: (hit: Evidence, until: number) => void,
) {
  const last = new Map<string, number>();
  const voices = new Map<string, string>();
  let voice = "";
  let needed: string[] = [];
  let prev: SaidWord | undefined;
  for (let i = 0; i < words.length; i++) {
    const w = words[i]!;
    if (!w || typeof w.w !== "string" || (w.speaker != null && typeof w.speaker !== "string") || !Number.isFinite(w.s) || !Number.isFinite(w.e) || w.s < 0 || w.e < w.s) {
      prev = undefined;
      continue;
    }
    const start = !prev || prev.speaker !== w.speaker || w.s - prev.e > 0.8 || w.s < prev.s;
    if (start) {
      last.clear();
      if (w.speaker && !voices.has(w.speaker)) {
        const member = whoSpeaks(project.cast, asset, w.speaker);
        voices.set(w.speaker, member ? `${member.name} @${member.id} (${w.speaker})` : w.speaker);
      }
      voice = w.speaker ? voices.get(w.speaker)! : "";
      const names = new Set(tokens(voice));
      needed = query.filter((q) => !metadata.has(q) && !names.has(q));
    }
    prev = w;
    const found = tokens(w.w).filter((q) => query.includes(q));
    if (!found.length && !(start && voice && !needed.length)) continue;
    for (const q of found) last.set(q, i);
    for (const [q, j] of last) if (w.e - words[j]!.s > seconds) last.delete(q);
    if (needed.some((q) => !last.has(q)) || w.e - w.s > seconds) continue;
    const begin = Math.min(i, ...last.values());
    // Limit both quoted text and work on pathological transcripts with many words at one timestamp.
    if (i - begin > 96) continue;
    const quote = words.slice(begin, i + 1).map((x) => x.w).join(" ");
    emit({ via: "speech", at: words[begin]!.s, speaker: w.speaker, evidence: `${voice} “${quote}”`.trim() }, w.e);
  }
}

/** Read each eligible transcript at most once. Never transcribe, generate, inspect originals or change the cut. */
export function searchMoments(projectId: string, opts: MomentSearch = {}) {
  const { project } = loadProject(projectId, opts.cut);
  if (opts.cut && project.cut.id !== opts.cut) throw new Error(`No cut "${opts.cut}"`);
  const limit = opts.limit ?? 8;
  if (!Number.isInteger(limit) || limit < 1 || limit > 30) throw new Error("Use a limit between 1 and 30");
  if (opts.seconds !== undefined && !(opts.seconds > 0 && opts.seconds <= 60)) throw new Error("Ask for a positive length up to 60 seconds");
  if ((opts.query?.length ?? 0) > 256) throw new Error("Use up to 256 characters of keywords");
  const query = [...new Set(tokens(opts.query ?? ""))];
  const ids = opts.ids && new Set(opts.ids);
  const used = new Set(project.music?.cues.map((c) => c.asset));
  for (const cue of project.sfx ?? []) used.add(cue.sound);
  for (const { content } of project.shots) {
    if (content.kind === "clip") {
      used.add(content.asset);
      if (content.version) used.add(content.version);
    }
    if (content.kind === "generated" && content.take) used.add(content.take);
  }

  // The same person may be tagged hundreds of times. Index the sightings once for all tracks and assets.
  const seenIn = new Map<string, Map<string | undefined, string[]>>();
  for (const c of project.cast ?? []) {
    for (const { asset, subject } of c.seen ?? []) {
      const tracks = seenIn.get(asset) ?? new Map<string | undefined, string[]>();
      tracks.set(subject, [...(tracks.get(subject) ?? []), `${c.name} @${c.id}`]);
      seenIn.set(asset, tracks);
    }
  }

  const top: Ranked[] = [];
  let searched = 0, transcripts = 0, missingTranscripts = 0;
  for (const a of project.assets) {
    if (a.kind !== "video" && a.kind !== "audio" && a.kind !== "image") continue;
    if (a.rating === -1 || (ids && !ids.has(a.id)) || (opts.kind && a.kind !== opts.kind)) continue;
    const inCut = used.has(a.id);
    if ((opts.filter === "used" && !inCut) || (opts.filter === "unused" && inCut)) continue;
    const still = a.kind === "image";
    const duration = still ? 0 : a.duration ?? 0;
    if (!still && (duration <= 0 || duration < (opts.seconds ?? 0))) continue;
    const seconds = opts.seconds ?? Math.min(3, duration);
    searched++;

    const names = (subject?: string) => seenIn.get(a.id)?.get(subject) ?? [];
    const description = [a.label, ...(a.tags ?? []), ...names()].filter(Boolean).join(" · ");
    const metadata = new Set(tokens(`${a.id} ${description}`));
    const tracks = (a.subjects ?? []).map((track) => {
      const text = [track.label, track.id, ...names(track.id)].join(" ");
      return { track, text, terms: new Set(tokens(text)) };
    });
    const base = { asset: a.id, kind: a.kind, label: a.label && short(a.label, 100), rating: a.rating ?? 0, used: inCut };
    let matched = false;

    const consider = (hit: Evidence, until = hit.at) => {
      const at = hit.at;
      if (!still && at !== undefined && !(at >= 0 && at < duration)) return;
      const local = new Set(tokens([hit.evidence, hit.moment].join(" ")));
      const missing = query.filter((q) => !local.has(q) && !metadata.has(q));
      // “@alex jump” can combine a logged jump with a track, but only if Alex is there at the jump.
      if (missing.length && hit.via === "moment" && at !== undefined && query.some((q) => local.has(q))) {
        const seen = tracks.find(({ track, terms }) => missing.every((q) => terms.has(q)) && visibleAt(track, at));
        if (seen) {
          hit.subject = seen.track.id;
          hit.evidence += ` · ${seen.text}`;
          for (const q of missing) local.add(q);
        } else return;
      } else if (missing.length) return;
      const context = query.filter((q) => !local.has(q));
      const direct = hit.via === "asset" ? 0 : query.length - context.length;
      if (query.length && !direct && hit.via !== "asset") return;
      if (context.length) hit.evidence += ` · asset keywords: ${context.join(", ")}`;
      hit.evidence = short(hit.evidence, 220);

      // Centre the action or phrase, shifting the whole preview away from an edge instead of truncating it.
      const span = at === undefined ? 0 : Math.max(0, Math.min(seconds, (until ?? at) - at));
      const from = at === undefined ? 0 : Math.max(0, Math.min(duration - seconds, at - (seconds - span) / 2));
      const window = still ? {} : { from: round(from), to: Math.min(duration, round(from + seconds)) };
      const handles = Math.min(from, duration - from - seconds) >= 0.25;
      // Local evidence beats a match only in the asset label. Ratings and spare footage break close calls.
      const weight = { moment: 4 + 5 * (hit.strength ?? 0.5), speech: 7, event: 5, subject: 4, asset: 0 };
      const rank = direct * 20 + weight[hit.via] + base.rating + (handles ? 0.5 : 0);
      matched = true;
      offer(top, { rank, hit: { ...base, ...window, ...hit } }, limit);
    };

    if (!still) {
      for (const m of a.moments ?? []) {
        consider({ via: "moment", at: m.t, moment: m.id, strength: m.score, evidence: m.label }, m.end);
      }
    }
    for (const { track, text } of tracks) {
      // Each time the subject returns is another candidate. Use a real sample, never a midpoint in a gap.
      const samples = track.samples;
      let first = 0;
      for (let j = 1; j <= samples.length; j++) {
        if (j < samples.length && samples[j]![0]! - samples[j - 1]![0]! <= 1.5) continue;
        const sample = samples[Math.floor((first + j) / 2)]!;
        consider({ via: "subject", at: still ? undefined : sample[0], subject: track.id, evidence: text });
        first = j;
      }
    }
    if (a.transcript && !still) {
      const t = /[/\\]/.test(a.id) ? undefined : readTranscript(projectId, a.id);
      if (!Array.isArray(t?.words)) missingTranscripts++;
      else {
        transcripts++;
        if (query.length) speechHits(t.words, project, a.id, seconds, query, metadata, consider);
        if (Array.isArray(t.events)) {
          for (const e of t.events) {
            if (typeof e?.label === "string" && Number.isFinite(e.s) && Number.isFinite(e.e)) consider({ via: "event", at: e.s, evidence: e.label }, e.e);
          }
        }
      }
    }
    if (!matched && (query.length || a.rating || description)) {
      consider({ via: "asset", evidence: description || a.id });
    }
  }
  return { searched, transcripts, missingTranscripts, matches: top.map((r) => r.hit) };
}

function visibleAt(track: SubjectTrack, t: number) {
  if (track.samples.length === 1) return Math.abs(track.samples[0]![0]! - t) <= 0.3;
  return !!subjectAt(track, t);
}
