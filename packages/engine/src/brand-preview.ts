import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve, sep } from "node:path";
import sharp, { type OverlayOptions } from "sharp";
import { Brand, brandGraphics, brandLook, checkCut, formatPreset, type Project } from "@beatsheet/schema";
import { loadProject } from "./store.ts";

type PreviewOptions = { cut?: string; format?: string; brands: Brand[]; title?: string; subtitle?: string };

/** Remove timeline dependencies, leaving the candidate's real art, fonts and the project's look available. */
function sample(project: Project, brand: Brand, opts: PreviewOptions): Project {
  const title = opts.title ?? project.title;
  const endCard = brandGraphics().find((graphic) => graphic.id === "end-card")!;
  return {
    ...project,
    brand,
    spine: "shots",
    music: undefined,
    voice: undefined,
    captions: undefined,
    sfx: undefined,
    markers: undefined,
    notes: [],
    end: undefined,
    tracks: [{ id: "pic", kind: "picture", label: "Brand preview" }],
    shots: [
      {
        id: "opening",
        track: "pic",
        start: { kind: "time", t: 0 },
        duration: 3,
        fidelity: "final",
        content: { kind: "coded", component: "kit:Brand", props: { variant: "opener", title, subtitle: opts.subtitle } },
      },
      {
        id: "closing",
        track: "pic",
        start: { kind: "shot", shot: "opening", edge: "end" },
        duration: 3,
        fidelity: "final",
        content: { kind: "coded", component: endCard.component, props: endCard.props },
      },
    ],
  };
}

/** Stack landscape frames and pair portrait frames horizontally to keep each choice roughly square. */
async function panel(stills: string[], project: Project, portrait: boolean): Promise<Buffer> {
  const row = await sharp(stills, { join: { across: portrait ? 2 : 1, shim: 6, background: "#222" } })
    .png()
    .toBuffer({ resolveWithObject: true });
  const c = brandLook(project).colors ?? {};
  const swatches = [...new Set([c.ink, c.paper, c.accent, ...Object.values(c)])]
    .filter((v): v is string => !!v && /^#(?:[a-f0-9]{3}|[a-f0-9]{6})$/i.test(v))
    .slice(0, 8);
  if (!swatches.length) return row.data;
  const { width, height } = row.info;
  const edge = (i: number) => Math.round((i * width) / swatches.length);
  const layers: OverlayOptions[] = swatches.map((background, i) => ({
    input: { create: { width: edge(i + 1) - edge(i), height: 26, channels: 3, background } },
    left: edge(i),
    top: height + 6,
  }));
  return sharp(row.data).extend({ bottom: 32, background: "#222" }).composite(layers).png().toBuffer();
}

/** One choose-card JPEG per candidate and a left-to-right comparison. The project and library stay unchanged. */
export async function previewBrands(projectId: string, opts: PreviewOptions): Promise<{ files: string[]; sheet: Buffer }> {
  if (opts.brands.length < 1 || opts.brands.length > 3) throw new Error("Preview between one and three brands.");
  const { project, dir } = loadProject(projectId, opts.cut);
  const format = opts.format === undefined ? project.formats[0] : (project.formats.find((f) => f.id === opts.format) ?? formatPreset(opts.format));
  if (!format) throw new Error(`Unknown preview format "${opts.format}".`);
  const candidates = opts.brands.map((candidate) => {
    const brand = Brand.parse(candidate);
    const draft = sample(project, brand, opts);
    draft.formats = [format];
    const issue = checkCut(draft).find((i) => i.path.startsWith("brand"));
    if (issue) throw new Error(`${brand.name} · ${issue.path} · ${issue.message}`);
    for (const font of brand.fontFiles ?? []) {
      const path = resolve(dir, font.path);
      if (!path.startsWith(dir + sep) || !existsSync(path)) throw new Error(`Missing project font "${font.path}" for ${brand.name}.`);
    }
    return draft;
  });
  const { renderStills } = await import("./render.ts");
  const work = mkdtempSync(join(tmpdir(), "beatsheet-brand-preview-"));
  try {
    const panels: Buffer[] = [];
    for (const draft of candidates) {
      const stills = await renderStills(projectId, {
        cut: opts.cut,
        format: format.id,
        project: draft,
        dir: work,
        times: [2, 5],
        scale: Math.min(1, 640 / Math.max(format.width, format.height)),
      });
      panels.push(await panel(stills, draft, format.height > format.width));
    }
    const comparison = panels.length === 1 ? sharp(panels[0]!) : sharp(panels, { join: { across: panels.length, shim: 18, background: "#1b1c20" } });
    const sheet = await comparison.jpeg({ quality: 90 }).toBuffer();
    const out = join(dir, "made", "brands");
    mkdirSync(out, { recursive: true });
    const files: string[] = [];
    for (const [i, image] of panels.entries()) {
      const file = join(out, `${candidates[i]!.brand!.id.slice(0, 64)}-${randomUUID()}.jpg`);
      writeFileSync(file, panels.length === 1 ? sheet : await sharp(image).jpeg({ quality: 90 }).toBuffer(), { flag: "wx" });
      files.push(file);
    }
    return { files, sheet };
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}
