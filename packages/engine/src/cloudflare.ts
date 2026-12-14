/** Client for the standalone Worker in hosting/cloudflare. Only the editor's Worker receives the publishing key. */
import { setTimeout as wait } from "node:timers/promises";
import { z } from "zod";
import type { HostingProvider, ReviewHost, Upload } from "./hosting.ts";

const repository = "https://github.com/danny-hines/beatsheet";
const workerHostname = /^[a-z0-9-]+\.[a-z0-9-]+\.workers\.dev$/i;
const PART_SIZE = 8 * 1024 * 1024;
const revision = z.string().regex(/^[0-9a-f]{32}$/);
const published = z.object({ revision, number: z.int().positive(), expiresAt: z.iso.datetime() });
const feedback = published.extend({
  cursor: z.string().regex(/^[a-f0-9]{32}([a-f0-9]{32})?$/).optional(), closed: z.boolean().optional(),
  notes: z.array(z.object({
    id: z.string().min(1).max(128), revision, t: z.number().nonnegative(),
    text: z.string().max(2000), by: z.string().min(1).max(60),
    createdAt: z.iso.datetime(), approved: z.boolean().optional(),
  })),
});

export const cloudflare: HostingProvider = {
  id: "cloudflare",
  label: "Cloudflare",
  description: "You’ll need GitHub or GitLab. Cloudflare bills your account for usage beyond its free allowances.",
  deployUrl: `https://deploy.workers.cloudflare.com/?url=${repository}/tree/main/hosting/cloudflare`,
  setupUrl: `${repository}/blob/main/hosting/cloudflare/README.md`,
  setup: {
    prerequisite: { label: "Enable R2 in Cloudflare", url: "https://dash.cloudflare.com/?to=/:account/r2/overview" },
    deploy: [
      "Choose the account with R2 enabled. Connect GitHub or GitLab to copy the template.",
      "Give the Worker a unique name. Create a D1 database for DB and a private R2 bucket for VIDEO.",
    ],
    finish: "Keep “npm run deploy” as the deploy command, then click Deploy.",
    keyHelp: "Open the deployed Worker. In Settings → Variables and Secrets → Add, choose Secret, name it PUBLISH_KEY, paste the Beatsheet key and click Deploy.",
    address: {
      label: "Workers & Pages",
      url: "https://dash.cloudflare.com/?to=/:account/workers-and-pages",
      path: "your Worker → Domains → Worker URL → Production",
      hint: "Turn on Production so reviewers can reach your site. Leave Preview off. Paste the Production address ending in .workers.dev below. Beatsheet adds https:// if needed.",
      alternate: "No Domains tab? Look under Settings → Domains & Routes for workers.dev. Seeing a 404 when you open the site address by itself is normal.",
    },
  },
  endpointHint: "https://beatsheet-review.your-name.workers.dev",
  keyName: "PUBLISH_KEY",
  keyBytes: 32,
  endpoint(input) {
    // Cloudflare's Production row displays a bare hostname. Only infer HTTPS for that exact form.
    const address = input.trim();
    const url = URL.parse(workerHostname.test(address.replace(/\/$/, "")) ? `https://${address}` : address);
    if (!url || url.protocol !== "https:" || url.username || url.password || url.port || url.pathname !== "/" ||
        url.search || url.hash || !workerHostname.test(url.hostname))
      throw new Error("Copy the Production address from your Worker’s Domains tab, like beatsheet-review.your-name.workers.dev. Leave off anything after .workers.dev.");
    return url.origin;
  },
  reviewUrl: (url, id) => `${url}/r/${id}`,
  client,
};

function client(url: string, key: string): ReviewHost {
  /** Never follow redirects, and never echo an arbitrary server response (or the key) in an error or job log. */
  async function request(path: string, opts: { method?: string; json?: unknown; part?: Uint8Array<ArrayBuffer>; optional?: boolean } = {}) {
    const { json, part } = opts;
    const headers = { authorization: `Bearer ${key}`, "content-type": part ? "application/octet-stream" : "application/json" };
    for (let attempt = 0; ; attempt++) {
      const res = await fetch(`${url}/v1${path}`, {
        method: opts.method ?? (json ? "POST" : "GET"), headers, redirect: "error",
        body: part ?? (json ? JSON.stringify(json) : undefined),
        signal: AbortSignal.timeout(part ? 180_000 : 30_000),
      }).catch(() => undefined);
      // Uploading the same part again replaces it. Starting a new multipart upload on retry would leak uploads.
      if (part && attempt < 2 && (!res || res.status >= 500 || res.status === 429)) {
        await res?.body?.cancel();
        await wait(500 * (attempt + 1));
        continue;
      }
      if (!res) throw new Error("Couldn’t reach the review Worker. Check your connection and address, then make sure Production is on under Domains → Worker URL in Cloudflare.");
      if (!path && res.status === 404) throw new Error("Beatsheet couldn’t find the review service. In Cloudflare, open your Worker’s Domains tab, turn on Production and copy its address.");
      if (res.status === 404 && opts.optional) return undefined;
      if (res.status === 401 || res.status === 403) throw new Error("The Worker refused the publishing key. Check PUBLISH_KEY in Cloudflare.");
      if (res.status === 409) throw new Error("The remote version changed or expired. Sync feedback before publishing again.");
      if (!res.ok) throw new Error(`The review Worker returned HTTP ${res.status}. Check the deployment and its storage bindings.`);
      if (res.status === 204) return {};
      return await res.json().catch(() => null) as unknown;
    }
  }
  const decode = <T>(schema: z.ZodType<T>, response: unknown) => {
    const parsed = schema.safeParse(response);
    if (!parsed.success) throw new Error("This Worker doesn’t speak the expected Beatsheet review protocol. Check its URL and version.");
    return parsed.data;
  };
  return {
    async check() {
      decode(z.object({ protocol: z.literal(1), provider: z.literal("cloudflare") }), await request(""));
    },
    async publish({ id, revision, previous, number, title, days, comments, size, file, progress, beforeCommit }: Upload) {
      if (size > 10_000 * PART_SIZE) throw new Error("That export exceeds the review host’s multipart limit. Try a draft or a shorter range.");
      const path = `/${id}`;
      const init = await request(`${path}/start`, { json: { revision, previous, number, title, days, comments, size } });
      const { uploadId } = decode(z.object({ uploadId: z.string().min(1).max(4096) }), init);
      const parts: { partNumber: number; etag: string }[] = [];
      try {
        const buffer = new Uint8Array(Math.min(size, PART_SIZE));
        for (let offset = 0; offset < size; offset += PART_SIZE) {
          const partNumber = parts.length + 1;
          const part = buffer.subarray(0, Math.min(size - offset, PART_SIZE));
          let read = 0;
          while (read < part.length) {
            const { bytesRead } = await file.read(part, read, part.length - read, offset + read);
            if (!bytesRead) throw new Error("The export changed during upload. Choose the MP4 again or publish the current cut.");
            read += bytesRead;
          }
          const query = new URLSearchParams({ revision, uploadId, part: String(partNumber) });
          const result = await request(`${path}/part?${query}`, { method: "PUT", part });
          parts.push(decode(z.object({ partNumber: z.literal(partNumber), etag: z.string().min(1).max(512) }), result));
          progress(0.98 * (offset + read) / size);
        }
        await beforeCommit();
        const result = await request(`${path}/finish`, { json: { revision, uploadId, parts } });
        return decode(published, result);
      } catch (error) {
        await request(`${path}/abort`, { json: { revision, uploadId } }).catch(() => {});
        throw error;
      }
    },
    async read(id, cursor) {
      const result = await request(`/${id}${cursor ? "?cursor=" + encodeURIComponent(cursor) : ""}`, { optional: true });
      if (cursor && z.object({ unchanged: z.literal(true) }).safeParse(result).success) return "unchanged";
      return result === undefined ? undefined : decode(feedback, result);
    },
    async remove(id) {
      // DELETE is idempotent. A 404 from a misconfigured Worker doesn't confirm the link was revoked.
      decode(z.object({ ok: z.literal(true) }), await request(`/${id}`, { method: "DELETE" }));
    },
  };
}
