import { createHash } from "node:crypto";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { basename, dirname, extname, join } from "node:path";
import { addAsset } from "./ingest.ts";
import { AUDIO_EXT } from "./probe.ts";
import { loadFile } from "./store.ts";

export const MAX_BRAND_FILE = 24 * 1024 * 1024;
const fonts = new Map([
  [".woff", "wOFF"],
  [".woff2", "wOF2"],
  [".otf", "OTTO"],
  [".ttf", "00010000"],
]);
const uploads = new Map<string, Promise<{ asset: string }>>();

/** Original artwork stays intact, including SVG vectors and transparency. Font paths are project-relative. */
export async function uploadBrandFile(id: string, name: string, bytes: Buffer) {
  const { doc, dir } = loadFile(id);
  const ext = extname(name).toLowerCase();
  const audio = AUDIO_EXT.has(ext);
  const font = fonts.get(ext);
  if (!font && !audio && ![".svg", ".jpg", ".jpeg", ".png", ".webp"].includes(ext)) throw new Error("Choose a logo, reference image, font or sound file.");
  if (bytes.length < 4 || bytes.length > MAX_BRAND_FILE) throw new Error("Choose a nonempty file up to 24 MB.");
  if (font && (bytes.length < 12 || bytes.subarray(0, 4).toString(ext === ".ttf" ? "hex" : "ascii") !== font)) {
    throw new Error("The file doesn't match its font format.");
  }
  const hash = createHash("sha256").update(bytes).digest("hex").slice(0, 24);
  // Keep these copies in the same locations as library imports. This lets pulls reuse them and
  // avoids treating uploaded logos as originals that would block sending the project to the Trash.
  const path = (font ? "fonts/" : "made/library/") + hash + ext;
  const dest = join(dir, path);
  mkdirSync(dirname(dest), { recursive: true });
  if (!existsSync(dest)) writeFileSync(dest, bytes, { flag: "wx" });
  if (font) return { path };
  const existing = doc.assets.find((a) => a.path === dest);
  if (existing) return { asset: existing.id };
  const running = uploads.get(dest);
  if (running) return running;
  const upload = addAsset(id, dest, {
    id: "brand-" + hash,
    label: basename(name, extname(name)),
    tags: audio ? ["brand", "sfx"] : ["brand"],
    provenance: { source: "import" },
  })
    .then((asset) => ({ asset: asset.id }))
    .finally(() => uploads.delete(dest));
  uploads.set(dest, upload);
  return upload;
}
