/** Immutable media used by the shared brand and show kit libraries. */
import { createHash } from "node:crypto";
import { closeSync, constants, copyFileSync, existsSync, mkdirSync, openSync, readSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, extname, join, sep } from "node:path";

const inside = (dir: string, path: string) => path === dir || path.startsWith(dir + sep);

// Hash only the files the kit uses. Stream long clips in bounded chunks, and skip rehashing unchanged
// files when the studio reopens the library.
const hashes = new Map<string, { stamp: string; digest: string }>();
export function fingerprint(file: string): string {
  if (!existsSync(file)) throw new Error(`Missing library file: ${file}`);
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

/** The destination is always a generated path. Verify its digest even when reusing an earlier copy. */
export function copyLibraryFile(source: string | Uint8Array, dir: string, relative: string): string {
  const name = basename(relative);
  const dest = join(dir, relative);
  mkdirSync(dirname(dest), { recursive: true });
  if (!inside(realpathSync(dir), realpathSync(dirname(dest)))) throw new Error(`Library file outside the destination: ${name}`);
  if (!existsSync(dest)) {
    if (typeof source === "string") copyFileSync(source, dest, constants.COPYFILE_EXCL);
    else writeFileSync(dest, source, { flag: "wx" });
  }
  if (!inside(realpathSync(dir), realpathSync(dest)) || fingerprint(dest) !== basename(name, extname(name))) {
    throw new Error(`A conflicting file exists at ${dest}`);
  }
  return dest;
}
