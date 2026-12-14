/** One creator-owned review site. The owner key never appears in a URL or in the review page. */
import { page } from "./page.ts";

type Env = { DB: D1Database; VIDEO: R2Bucket; PUBLISH_KEY: string };
type Movie = { id: string; revision: string; number: number; title: string; comments: number; object: string; size: number };
type Review = Movie & { expires: number };
type Upload = Movie & { upload: string; previous: string | null; days: number; committed: number; delete_at: number };
type Note = { id: string; revision: string; by: string; text: string; t: number; createdAt: string; approved: number };

const DAY = 86_400_000;
const PART = 8 * 1024 * 1024;
const ID = /^[a-f0-9]{32}$/;
const KEY = /^[a-f0-9]{64}$/;
const headers = {
  "Cache-Control": "private, no-store",
  "Content-Security-Policy": "default-src 'none'; media-src 'self'; connect-src 'self'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'",
  "X-Content-Type-Options": "nosniff",
  "X-Robots-Tag": "noindex, nofollow, noarchive",
  "Referrer-Policy": "no-referrer",
  "Cross-Origin-Resource-Policy": "same-origin",
};
const json = (value: unknown, status = 200) => Response.json(value, { status, headers });
function fail(status: number, error: string): never {
  throw json({ error }, status);
}
const missing = () => fail(404, "This link has expired or is no longer shared.");
const stale = () => fail(409, "This review has changed. Refresh it and try again.");
const iso = (time: number) => new Date(time).toISOString();

function authorize(req: Request, env: Env) {
  const token = req.headers.get("Authorization")?.match(/^Bearer ([a-f0-9]{64})$/)?.[1];
  const encoder = new TextEncoder();
  if (!KEY.test(env.PUBLISH_KEY) || !token || !crypto.subtle.timingSafeEqual(encoder.encode(env.PUBLISH_KEY), encoder.encode(token)))
    fail(401, "Check the publishing key in the Worker and Beatsheet.");
}

// Enforce the limit on the stream too, since chunked requests need not specify a length.
async function body(req: Request, limit = 16_384): Promise<Record<string, unknown>> {
  if (!req.body || !/^application\/json\b/i.test(req.headers.get("Content-Type") ?? "")) fail(400, "Expected JSON.");
  const reader = req.body.getReader();
  const decoder = new TextDecoder();
  let text = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    limit -= value.byteLength;
    if (limit < 0) fail(413, "Request too large.");
    text += decoder.decode(value, { stream: true });
  }
  try {
    const value = JSON.parse(text + decoder.decode());
    if (value && typeof value === "object" && !Array.isArray(value)) return value;
  } catch {}
  fail(400, "Invalid JSON.");
}

function string(value: unknown, max: number): string {
  if (typeof value !== "string" || value.length > max || !value.trim()) fail(400, "Missing or invalid text.");
  return value.trim();
}
function integer(value: unknown, max: number): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1 || value > max) fail(400, "Invalid number.");
  return value;
}
function revision(value: unknown): string {
  if (typeof value !== "string" || !ID.test(value)) fail(400, "Invalid revision.");
  return value;
}

const review = (db: D1Database, id: string) => db.prepare("SELECT * FROM reviews WHERE id=?").bind(id).first<Review>();
const details = (r: Review) => ({ revision: r.revision, number: r.number, expiresAt: iso(r.expires) });

async function info(db: D1Database, id: string, owner: boolean, cursor?: string | null) {
  // Get metadata and notes from one snapshot, even if a new version arrives during sync.
  const now = Date.now();
  const cutoff = now - (owner ? 30 * DAY : 0);
  // Feedback is append-only. Most polls need only the current revision and one indexed lookup.
  if (owner && cursor) {
    const last = await db.prepare(`
      SELECT revision, expires, (SELECT id FROM feedback WHERE review=? ORDER BY rowid DESC LIMIT 1) AS latest
      FROM reviews WHERE id=? AND expires>?
    `).bind(id, id, now).first<{ revision: string; latest: string | null }>();
    if (last && cursor === last.revision + (last.latest ?? "")) return json({ unchanged: true });
  }
  const result = await db.batch([
    db.prepare("SELECT * FROM reviews WHERE id=? AND expires>?").bind(id, cutoff),
    db.prepare(`
      SELECT f.id,f.revision,f.by,f.text,f.t,f.createdAt,f.approved FROM feedback f
      JOIN reviews r ON r.id=f.review WHERE r.id=? AND r.expires>?
      ${owner ? "" : "AND f.revision=r.revision"} ORDER BY f.rowid
    `).bind(id, cutoff),
  ]);
  const r = result[0]?.results[0] as Review | undefined;
  if (!r) return missing();
  const notes = (result[1]!.results as Note[]).map(({ approved, ...n }) => approved ? { ...n, approved: true } : n);
  return json({ ...details(r), notes, ...(owner
    ? { cursor: r.revision + (notes.at(-1)?.id ?? ""), closed: r.expires <= now }
    : { title: r.title, comments: !!r.comments }) });
}

async function note(req: Request, db: D1Database, r: Review) {
  const b = await body(req);
  if (revision(b.revision) !== r.revision) return stale();
  if (!r.comments) fail(403, "Feedback is disabled for this review.");
  const approved = b.approved === true;
  const by = string(b.by, 60);
  const text = approved ? "Approved" : string(b.text, 2000);
  const t = approved ? 0 : b.t;
  if (typeof t !== "number" || !Number.isFinite(t) || t < 0 || t > 604800) fail(400, "Invalid time.");
  const now = Date.now();
  // The current version, expiry, feedback permission and cap must still hold at the instant of insertion.
  const result = await db.prepare(`
    INSERT INTO feedback (id,review,revision,by,text,t,createdAt,approved)
    SELECT ?,id,revision,?,?,?,?,? FROM reviews WHERE id=? AND revision=? AND comments=1 AND expires>?
    AND (SELECT COUNT(*) FROM feedback WHERE review=?) < 2000
  `).bind(crypto.randomUUID().replaceAll("-", ""), by, text, t, iso(now), +approved, r.id, r.revision, now, r.id).run();
  if (!result.meta.changes) {
    const current = await review(db, r.id);
    if (!current || current.expires <= now) return missing();
    if (current.revision !== r.revision) return stale();
    fail(429, "This link has reached its feedback limit. Ask the editor for a new link.");
  }
  return json({ ok: true });
}

/** Single byte ranges (including open ends and suffixes) for scrubbing in a browser. */
async function video(req: Request, bucket: R2Bucket, r: Review): Promise<Response> {
  const range = req.headers.get("Range");
  let start = 0, end = r.size - 1;
  if (range) {
    const m = /^bytes=(\d*)-(\d*)$/.exec(range);
    if (m?.[1]) {
      start = Number(m[1]);
      if (m[2]) end = Math.min(end, Number(m[2]));
    } else if (m?.[2]) start = Math.max(0, r.size - Number(m[2]));
    else start = r.size;
    if (start > end) return new Response(null, { status: 416, headers: { ...headers, "Content-Range": "bytes */" + r.size } });
  }
  const length = end - start + 1;
  const object = req.method === "HEAD" ? null : await bucket.get(r.object, range ? { range: { offset: start, length } } : {});
  if (!object && req.method !== "HEAD") return missing();
  return new Response(object?.body ?? null, { status: range ? 206 : 200, headers: {
    ...headers, "Content-Type": "video/mp4", "Accept-Ranges": "bytes", "Content-Length": String(length),
    ...(range && { "Content-Range": `bytes ${start}-${end}/${r.size}` }),
  } });
}

async function start(req: Request, env: Env, id: string) {
  const b = await body(req);
  const next = revision(b.revision);
  const previous = b.previous === undefined ? null : revision(b.previous);
  const number = integer(b.number, Number.MAX_SAFE_INTEGER);
  const title = string(b.title, 300);
  const days = integer(b.days, 90);
  const size = integer(b.size, PART * 10_000);
  if (typeof b.comments !== "boolean") fail(400, "Specify whether to allow comments.");
  const comments = +b.comments;
  const current = await review(env.DB, id);
  if (current && current.expires <= Date.now()) fail(410, "This link has expired. Publish a new link.");
  if (next === previous || previous !== (current?.revision ?? null) || number !== (current?.number ?? 0) + 1) return stale();
  const prior = await env.DB.prepare("SELECT * FROM uploads WHERE id=? AND revision=?").bind(id, next).first<Upload>();
  if (prior) {
    if (prior.committed || prior.delete_at <= Date.now() || prior.previous !== previous || prior.size !== size ||
        prior.title !== title || prior.comments !== comments || prior.days !== days) return stale();
    return json({ uploadId: prior.upload });
  }
  // A fresh object per attempt prevents cleanup of an earlier abort from deleting a retry.
  const upload = await env.VIDEO.createMultipartUpload("reviews/" + crypto.randomUUID(), { httpMetadata: { contentType: "video/mp4" } });
  try {
    const result = await env.DB.prepare(`
      INSERT OR IGNORE INTO uploads (id,revision,previous,number,title,comments,days,size,object,upload,delete_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?)
    `).bind(id, next, previous, number, title, comments, days, size, upload.key, upload.uploadId, Date.now() + DAY).run();
    if (!result.meta.changes) return stale();
  } catch (e) {
    await upload.abort().catch(() => {});
    throw e;
  }
  return json({ uploadId: upload.uploadId });
}

/** Tombstones survive a failed R2 call. The next scheduled run retries the deletion. */
async function remove(env: Env, u: Upload) {
  if (!u.committed) {
    // A finish may already have made an R2 object before the desktop disconnected.
    await env.VIDEO.resumeMultipartUpload(u.object, u.upload).abort().catch(() => {});
  }
  await env.VIDEO.delete(u.object);
  await env.DB.prepare("DELETE FROM uploads WHERE id=? AND revision=? AND object=? AND delete_at=0")
    .bind(u.id, u.revision, u.object).run();
}

async function clean(env: Env, id?: string) {
  const now = Date.now();
  if (!id) {
    await env.DB.batch([
      env.DB.prepare("UPDATE uploads SET delete_at=0 WHERE delete_at>0 AND delete_at<=?").bind(now),
      env.DB.prepare("DELETE FROM reviews WHERE expires<=?").bind(now - 30 * DAY),
    ]);
  }
  // Stay inside a free Worker's subrequest budget, even for abandoned multipart uploads.
  const query = env.DB.prepare("SELECT * FROM uploads WHERE delete_at=0" + (id ? " AND id=?" : "") + " ORDER BY committed DESC LIMIT 10");
  const { results } = await (id ? query.bind(id) : query).all<Upload>();
  for (const u of results) await remove(env, u);
}

async function finish(env: Env, u: Upload, parts: unknown) {
  if (!Array.isArray(parts) || parts.length !== Math.ceil(u.size / PART) ||
      !parts.every((p, i) => p?.partNumber === i + 1 && typeof p.etag === "string" && p.etag && p.etag.length <= 512))
    fail(400, "Missing or invalid upload parts.");
  const upload = env.VIDEO.resumeMultipartUpload(u.object, u.upload);
  // If the R2 operation succeeded but D1 or the connection failed, a retry can finish the same object.
  const object = await upload.complete(parts).catch(() => env.VIDEO.head(u.object));
  if (!object || object.size !== u.size) fail(409, "Incomplete upload. Try publishing again.");
  const now = Date.now();
  const expires = now + u.days * DAY;
  // Compare and swap the active version in a single D1 transaction. A concurrent publisher, abort,
  // revoke or expiry between start and finish must never be undone by a late upload.
  const results = await env.DB.batch<Review>([
    env.DB.prepare(`
      INSERT INTO reviews (id,revision,number,title,comments,object,size,expires)
      SELECT id,revision,number,title,comments,object,size,? FROM uploads AS u
      WHERE id=? AND revision=? AND object=? AND committed=0 AND delete_at>?
      AND NOT EXISTS (SELECT 1 FROM feedback WHERE review=u.id AND revision=u.revision)
      AND ((previous IS NULL AND NOT EXISTS (SELECT 1 FROM reviews WHERE id=u.id))
        OR EXISTS (SELECT 1 FROM reviews WHERE id=u.id AND revision=u.previous AND number=u.number-1 AND expires>?))
      ON CONFLICT(id) DO UPDATE SET revision=excluded.revision,number=excluded.number,title=excluded.title,
        comments=excluded.comments,object=excluded.object,size=excluded.size,expires=excluded.expires
    `).bind(expires, u.id, u.revision, u.object, now, now),
    env.DB.prepare(`
      UPDATE uploads SET committed=1,delete_at=(SELECT expires FROM reviews WHERE id=?)
      WHERE id=? AND revision=? AND object=(SELECT object FROM reviews WHERE id=?)
    `).bind(u.id, u.id, u.revision, u.id),
    env.DB.prepare(`
      UPDATE uploads SET delete_at=0 WHERE id=? AND revision=?
      AND EXISTS (SELECT 1 FROM reviews WHERE id=? AND object=?)
    `).bind(u.id, u.previous, u.id, u.object),
    env.DB.prepare("SELECT * FROM reviews WHERE id=?").bind(u.id),
  ]);
  const current = results[3]?.results[0];
  if (current?.object !== u.object) {
    await env.VIDEO.delete(u.object);
    return stale();
  }
  if (u.previous) await clean(env, u.id).catch(() => {}); // publication succeeded, cron can retry R2 cleanup
  return json(details(current));
}

async function upload(req: Request, env: Env, id: string, action: string, url: URL) {
  const b = action === "part" ? Object.fromEntries(url.searchParams) : await body(req, action === "finish" ? 6_000_000 : 16_384);
  const next = revision(b.revision);
  const uploadId = string(b.uploadId, 4096);
  const u = await env.DB.prepare("SELECT * FROM uploads WHERE id=? AND revision=? AND upload=?")
    .bind(id, next, uploadId).first<Upload>();
  if (action === "abort") {
    // A client may have missed the successful finish response. Never delete a published version.
    await env.DB.prepare("UPDATE uploads SET delete_at=0 WHERE id=? AND revision=? AND upload=? AND committed=0")
      .bind(id, next, uploadId).run();
    await clean(env, id);
    return json({ ok: true });
  }
  if (!u || u.delete_at <= Date.now()) fail(404, "Upload not found or expired.");
  if (u.committed) {
    const r = await review(env.DB, id);
    if (action === "finish" && r?.object === u.object) return json(details(r));
    return stale();
  }
  if (action === "finish") return finish(env, u, b.parts);
  const n = integer(Number(b.part), Math.ceil(u.size / PART));
  const size = Math.min(PART, u.size - (n - 1) * PART);
  if (!req.body || Number(req.headers.get("Content-Length")) !== size) fail(400, "Incorrect upload part size.");
  const part = await env.VIDEO.resumeMultipartUpload(u.object, u.upload).uploadPart(n, req.body);
  return json({ partNumber: part.partNumber, etag: part.etag });
}

async function route(req: Request, env: Env): Promise<Response> {
  const url = new URL(req.url);
  const [, area, id, action, version, ...extra] = url.pathname.split("/");
  const { method } = req;
  if (area === "v1") {
    authorize(req, env);
    if (!id && method === "GET" && action === undefined) {
      // Verify the bindings and migration too, before the editor starts a render.
      await env.DB.prepare("SELECT id FROM reviews LIMIT 1").first();
      await env.VIDEO.head("beatsheet-connection-check");
      return json({ protocol: 1, provider: "cloudflare" });
    }
    if (!id || !ID.test(id) || version !== undefined) return missing();
    if (!action && method === "GET") return info(env.DB, id, true, url.searchParams.get("cursor"));
    if (!action && method === "DELETE") {
      await env.DB.batch([
        env.DB.prepare("DELETE FROM reviews WHERE id=?").bind(id),
        env.DB.prepare("UPDATE uploads SET delete_at=0 WHERE id=?").bind(id),
      ]);
      await clean(env, id);
      return json({ ok: true });
    }
    if (action === "start" && method === "POST") return start(req, env, id);
    if ((action === "part" && method === "PUT") || ((action === "finish" || action === "abort") && method === "POST"))
      return upload(req, env, id, action, url);
  }
  if (area !== "r" || !id || !ID.test(id) || extra.length) return missing();
  if (action === "info" && method === "GET" && version === undefined) return info(env.DB, id, false);
  const r = await review(env.DB, id);
  if (!r || r.expires <= Date.now()) return missing();
  if (action === "video" && version === r.revision && (method === "GET" || method === "HEAD")) return video(req, env.VIDEO, r);
  if (version !== undefined) return missing();
  if (!action && method === "GET") return new Response(page(), { headers: { ...headers, "Content-Type": "text/html; charset=utf-8" } });
  if (action === "notes" && method === "POST") return note(req, env.DB, r);
  return missing();
}

export default {
  async fetch(req: Request, env: Env) {
    try {
      return await route(req, env);
    } catch (error) {
      // Avoid returning bucket, database or credential details to viewers.
      if (error instanceof Response) return error;
      return json({ error: "Review storage is unavailable. Check the Worker bindings and database migrations." }, 503);
    }
  },
  async scheduled(_event: ScheduledController, env: Env) {
    await clean(env);
  },
} satisfies ExportedHandler<Env>;
