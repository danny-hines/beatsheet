/**
 * The desktop owns the mapping from a review to the local edit. A host sees the title, MP4 and publishing
 * options, never paths, project files, source footage, other notes or the keys for media services.
 */
import { createHash, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync, type BigIntStats } from "node:fs";
import { mkdtemp, open, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import { connectedHost, hostingProvider, type Feedback, type Publication } from "./hosting.ts";
import { projectDir } from "./paths.ts";
import { replaceFile } from "./platform.ts";
import { readSettings, SETTINGS_DIR } from "./settings.ts";
import { ConflictError, loadFile, loadProject, saveFile } from "./store.ts";

type Revision = Publication & { offset: number; duration: number; comments: boolean; at: string };
type Review = {
  id: string;
  provider: string;
  host: string;
  cut: string;
  format: string;
  revisions: Revision[];
  pending?: Revision;
  seen: string[];
  cursor?: string;
  closed?: boolean;
  approvals: string[];
};

export type ReviewLink = Pick<Review, "id" | "provider" | "host" | "cut" | "format" | "approvals"> &
  Pick<Revision, "number" | "comments" | "expiresAt" | "at"> & { connected: boolean; url: string; pending?: boolean };

const hash = (s: string) => createHash("sha256").update(s).digest("hex");
const token = () => randomBytes(16).toString("hex");
const day = 86_400_000;
// The directory's creation time distinguishes a fresh project reusing a deleted one's name.
function historyPath(id: string) {
  const dir = projectDir(id);
  return join(SETTINGS_DIR, "reviews", hash(dir + ":" + statSync(dir).birthtimeMs) + ".json");
}
function history(file: string): Review[] {
  return existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : [];
}
function keep(file: string, reviews: Review[]) {
  mkdirSync(join(SETTINGS_DIR, "reviews"), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(reviews), { mode: 0o600 });
  replaceFile(tmp, file);
}

export function reviewsOf(project: string): ReviewLink[] {
  const { publishing } = readSettings();
  return history(historyPath(project)).map(({ id, provider, host, cut, format, revisions, pending, approvals }) => {
    const { number, comments, expiresAt, at } = pending ?? revisions.at(-1)!;
    return {
      id, provider, host, cut, format, number, comments, expiresAt, at,
      connected: publishing?.[provider]?.url === host, pending: !!pending, approvals: pending ? [] : approvals,
      url: hostingProvider(provider).reviewUrl(host, id),
    };
  });
}

// Jobs, manual sync and automatic sync all go through the studio process. Don't interleave changes to a history.
const busy = new Set<string>();
async function exclusively<T>(project: string, work: (file: string, reviews: Review[]) => Promise<T>): Promise<T> {
  const file = historyPath(project);
  if (busy.has(file)) throw new Error("A review is being published or synced. Try again in a moment.");
  busy.add(file);
  try {
    return await work(file, history(file));
  } finally {
    busy.delete(file);
  }
}

export type ReviewMovie = {
  cut: string; format: string; title: string; offset: number; duration: number;
  path: string; stamp: string; source?: "selected";
};
// Finder tags and other extended attributes change ctime even when the movie is untouched.
// Keep the full file identity and write time without rounding either to a JS number.
export const movieStamp = (s: BigIntStats) => [s.dev, s.ino, s.size, s.mtimeNs].join(":");
const name = z.string().min(1);
const destination = z.strictObject({
  provider: name, host: name,
  days: z.int().min(1).max(90), comments: z.boolean(), replace: z.string().regex(/^[0-9a-f]{32}$/).optional(),
});
const renderOptions = destination.extend({
  render: z.strictObject({
    cut: name, format: name, version: name,
    range: z.strictObject({ from: z.number().nonnegative(), to: z.number().positive() }).refine(({ from, to }) => to > from).optional(),
  }),
});
export const PublishOptions = z.union([
  destination.extend({ job: name }),
  destination.extend({ selection: z.strictObject({ id: name, format: name, offset: z.number().nonnegative() }) }),
  renderOptions,
]);

function revisionTarget(reviews: Review[], { cut, format }: Pick<ReviewMovie, "cut" | "format">, opts: z.infer<typeof destination>) {
  if (!opts.replace) return;
  const prior = reviews.find((r) => r.id === opts.replace);
  if (!prior || prior.provider !== opts.provider || prior.host !== opts.host || prior.cut !== cut || prior.format !== format)
    throw new Error("Choose a link for this host, cut and format.");
  if (prior.pending) throw new Error("Sync this link before publishing another revision.");
  const last = prior.revisions.at(-1);
  if (last && Date.parse(last.expiresAt) <= Date.now()) throw new Error("This review has expired. Make a new link.");
  return prior;
}

/** Keep a direct review render private to its job, including when a normal export is running too. */
export async function renderAndPublish(project: string, opts: z.infer<typeof renderOptions>, progress: (phase: "rendering" | "uploading", n: number) => void) {
  const { cut, format, version, range } = opts.render;
  const loaded = loadProject(project, cut);
  if (loaded.version !== version) throw new Error("The cut has changed. Reload the project before publishing.");
  if (loaded.project.cut.id !== cut || !loaded.project.formats.some((f) => f.id === format))
    throw new Error("This cut or format no longer exists.");
  // Check the destination before rendering. Recheck under the history lock before uploading.
  if (opts.replace) revisionTarget(history(historyPath(project)), opts.render, opts);
  await (await connectedHost(opts.provider, opts.host)).check();
  const { renderProject } = await import("./render.ts");
  const folder = await mkdtemp(join(tmpdir(), "beatsheet-review-"));
  try {
    const path = join(folder, "review.mp4");
    let metadata: Omit<ReviewMovie, "path" | "stamp"> | undefined;
    await renderProject(project, {
      cut, format, range, project: loaded.project, out: path, kind: "mp4", quality: "original",
      onProgress: (n) => progress("rendering", n), onMovie: (output) => { metadata = output; },
    });
    if (!metadata || metadata.cut !== cut || metadata.format !== format) throw new Error("Couldn’t render the requested review.");
    const stamp = movieStamp(await stat(path, { bigint: true }));
    progress("uploading", 0);
    return await publishReview(project, { ...metadata, path, stamp }, opts, (n) => progress("uploading", n));
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}

function confirm(review: Review, result: Publication) {
  const pending = review.pending;
  if (pending?.revision === result.revision && pending.number === result.number) {
    review.revisions.push({ ...pending, expiresAt: result.expiresAt });
    review.approvals = [];
    delete review.cursor;
    delete review.closed;
  } else if (review.revisions.at(-1)?.revision !== result.revision) {
    throw new Error("The host has a revision this computer doesn’t recognise.");
  }
  delete review.pending;
}

/** Only a completed render or a verified picker selection. Open once and stream the same file throughout. */
export function publishReview(project: string, movie: ReviewMovie, opts: z.infer<typeof PublishOptions>, progress: (n: number) => void) {
  return exclusively(project, async (file, reviews) => {
    const { provider, host, days, comments } = opts;
    const cut = loadFile(project).doc.cuts.find((c) => c.id === movie.cut);
    if (!cut?.formats.some((f) => f.id === movie.format)) throw new Error("This cut or format no longer exists.");
    const prior = revisionTarget(reviews, movie, opts);
    const last = prior?.revisions.at(-1);
    const site = await connectedHost(provider, host);
    const review: Review = prior ?? {
      id: token(), provider, host, cut: movie.cut, format: movie.format, revisions: [], seen: [], approvals: [],
    };
    const revision = token();
    const number = (last?.number ?? 0) + 1;
    const handle = await open(movie.path, "r").catch((e: NodeJS.ErrnoException) => {
      if (e.code === "ENOENT") throw new Error("Can’t find the export. Choose the MP4 again or publish the current cut.");
      throw e;
    });
    try {
      const check = (info: BigIntStats) => {
        if (!info.isFile() || !info.size || movie.stamp !== movieStamp(info))
          throw new Error(movie.source === "selected"
            ? "The selected MP4 changed. Choose the file again to confirm which version to publish."
            : "The exported movie changed. Choose the MP4 again or publish the current cut.");
        return Number(info.size);
      };
      const result = await site.publish({
        id: review.id, revision, number, previous: last?.revision, title: movie.title.trim().slice(0, 300) || "Untitled review", days, comments,
        file: handle, size: check(await handle.stat({ bigint: true })), progress,
        async beforeCommit() {
          // An open handle still points to the original movie if a new render replaced it.
          check(await stat(movie.path, { bigint: true }));
          if (readSettings().publishing?.[provider]?.url !== host) throw new Error("The publishing account changed.");
          // A lost response after commit mustn't leave an active link we can't recover or revoke.
          review.pending = {
            revision, number, comments, offset: movie.offset, duration: movie.duration,
            at: new Date().toISOString(), expiresAt: new Date(Date.now() + days * day).toISOString(),
          };
          if (!prior) reviews.unshift(review);
          keep(file, reviews);
        },
      });
      if (result.revision !== revision) throw new Error("Sync this link to check which revision was published.");
      confirm(review, result);
      keep(file, reviews);
      return review.id;
    } finally {
      await handle.close();
    }
  });
}

export function revokeReview(project: string, id: string) {
  return exclusively(project, async (file, reviews) => {
    const link = reviews.find((r) => r.id === id);
    if (!link) throw new Error("Unknown review link.");
    await (await connectedHost(link.provider, link.host)).remove(id);
    keep(file, reviews.filter((r) => r !== link));
  });
}

type Inbox = { link: Review; notes: Feedback[]; cursor?: string; closed?: boolean };
/** Pull feedback on every revision, even if the studio was closed during one of them. Apply all imports in one versioned write. */
export function syncReviews(project: string, version: string, id?: string) {
  return exclusively(project, async (file, reviews) => {
    const { publishing } = readSettings();
    const links = reviews.filter((r) => id ? r.id === id : publishing?.[r.provider]?.url === r.host && !r.closed);
    if (id && !links.length) throw new Error("Unknown review link.");
    const errors: string[] = [];
    if (!links.length) return { imported: 0, errors };
    const before = JSON.stringify(reviews);
    const inbox: Inbox[] = [];
    const hosts = new Map<string, ReturnType<typeof connectedHost>>();
    for (const link of links) {
      try {
        const origin = link.provider + " " + link.host;
        const host = hosts.get(origin) ?? connectedHost(link.provider, link.host);
        hosts.set(origin, host);
        const remote = await (await host).read(link.id, link.pending ? undefined : link.cursor);
        if (remote === "unchanged") continue;
        if (!remote) {
          // A missing or expired review can still have imported notes. Leave those alone.
          if (Date.parse((link.pending ?? link.revisions.at(-1)!).expiresAt) < Date.now() - 30 * day)
            reviews.splice(reviews.indexOf(link), 1);
          else errors.push("This review couldn’t be found on the host. Check the deployment or remove the link.");
          continue;
        }
        confirm(link, remote);
        link.approvals = [...new Set(remote.notes.filter((n) => n.approved && n.revision === remote.revision).map((n) => n.by))];
        inbox.push({ link, notes: remote.notes, cursor: remote.cursor, closed: remote.closed });
      } catch (error) {
        errors.push(error instanceof Error ? error.message : "Couldn’t sync feedback.");
      }
    }
    if (!inbox.length) {
      if (JSON.stringify(reviews) !== before) keep(file, reviews);
      return { imported: 0, errors };
    }
    const loaded = loadFile(project);
    if (loaded.version !== version) throw new ConflictError(loaded.version);
    let imported = 0;
    for (const { link, notes, cursor, closed } of inbox) {
      const cut = loaded.doc.cuts.find((c) => c.id === link.cut);
      if (!cut) {
        errors.push("A reviewed cut no longer exists. Its feedback stayed on the host.");
        continue;
      }
      const seen = new Set(link.seen);
      const existing = new Set(cut.notes.map((n) => n.review?.source));
      const ids = new Set(cut.notes.map((n) => n.id));
      let k = cut.notes.length + 1;
      for (const n of notes) {
        const rev = link.revisions.find((r) => r.revision === n.revision);
        if (!rev?.comments) continue;
        const source = hash([link.id, rev.revision, n.id].join("/"));
        if (seen.has(source)) continue;
        seen.add(source);
        // The file may have been written just before the studio quit, or the editor may have deleted a synced note.
        if (existing.has(source)) continue;
        while (ids.has(`n${k}`)) k++;
        const t = Math.round((rev.offset + Math.min(rev.duration, n.t)) * 1000) / 1000;
        cut.notes.push({
          id: `n${k++}`, by: n.by, author: "reviewer", createdAt: n.createdAt, format: link.format,
          review: { number: rev.number, source, ...(n.approved && { approved: true }) },
          ...(n.approved
            ? { text: `Approved revision ${rev.number}`, status: "done", target: { kind: "project" } }
            : { text: n.text, status: "open", target: { kind: "time", t }, at: t }),
        });
        imported++;
      }
      link.seen = [...seen];
      link.cursor = cursor;
      link.closed = closed;
    }
    if (imported) saveFile(project, loaded.doc, version);
    if (JSON.stringify(reviews) !== before) keep(file, reviews);
    return { imported, errors };
  });
}
