/** D1-style calls over the real migration and in-memory SQLite, plus a private multipart test bucket. */
import { timingSafeEqual } from "node:crypto";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { vi } from "vitest";
import type worker from "../worker.ts";

function database(sqlite: DatabaseSync) {
  sqlite.exec(readFileSync(new URL("../migrations/0001_reviews.sql", import.meta.url), "utf8"));
  return {
    prepare(sql: string) {
      const query = sqlite.prepare(sql);
      let params: (string | number | null)[] = [];
      return {
        bind(...args: typeof params) { params = args; return this; },
        first: () => query.get(...params) ?? null,
        run: () => ({ meta: query.run(...params) }),
        all: () => ({ results: query.all(...params) }),
      };
    },
    batch(queries: { all: () => unknown }[]) {
      sqlite.exec("BEGIN");
      try {
        const result = queries.map(q => q.all());
        sqlite.exec("COMMIT");
        return result;
      } catch (error) {
        sqlite.exec("ROLLBACK");
        throw error;
      }
    },
  };
}

function bucket() {
  const objects = new Map<string, Buffer>();
  const pending = new Map<string, Map<number, Buffer>>();
  const resume = (key: string, uploadId: string) => ({
    key, uploadId,
    async uploadPart(partNumber: number, data: ReadableStream) {
      const parts = pending.get(uploadId);
      if (!parts) throw new Error("Upload missing");
      parts.set(partNumber, Buffer.from(await new Response(data).arrayBuffer()));
      return { partNumber, etag: "e".repeat(171) };
    },
    async complete(parts: { partNumber: number }[]) {
      const upload = pending.get(uploadId);
      if (!upload) throw new Error("Upload missing");
      const data = Buffer.concat(parts.map(p => upload.get(p.partNumber)!));
      pending.delete(uploadId);
      objects.set(key, data);
      return { size: data.length };
    },
    async abort() { pending.delete(uploadId); },
  });
  return {
    objects, pending,
    createMultipartUpload(key: string) {
      const upload = resume(key, crypto.randomUUID());
      pending.set(upload.uploadId, new Map());
      return upload;
    },
    resumeMultipartUpload: resume,
    head: (key: string) => objects.has(key) ? { size: objects.get(key)!.length } : null,
    get(key: string, { range }: { range?: { offset: number; length: number } }) {
      const data = objects.get(key);
      if (!data) return null;
      return { body: range ? data.subarray(range.offset, range.offset + range.length) : data };
    },
    delete: vi.fn(async (key: string) => { objects.delete(key); }),
  };
}

export function createEnv(key: string) {
  // workerd supplies timingSafeEqual on SubtleCrypto. Restore globals and close sqlite after the test.
  vi.stubGlobal("crypto", { randomUUID: crypto.randomUUID.bind(crypto), getRandomValues: crypto.getRandomValues.bind(crypto), subtle: { timingSafeEqual } });
  const sqlite = new DatabaseSync(":memory:");
  const storage = bucket();
  const env = { PUBLISH_KEY: key, DB: database(sqlite), VIDEO: storage } as unknown as Parameters<typeof worker.fetch>[1];
  return { ...env, storage, sqlite };
}
