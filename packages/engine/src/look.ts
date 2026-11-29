/**
 * Copyright-Safe Look Extractor (`extract_look`): turns any reference film still or photograph into a structured
 * `Cinematography` lock (`look.cinematography`), dominant color palette (`look.colors`), optional matte-grey lighting
 * calibration sphere (`extractLightSphere`), and optional restyle of the user's OWN location photo — so third-party
 * copyrighted frames never get sent directly to video models.
 */
import { existsSync } from "node:fs";
import sharp from "sharp";
import {
  cinematographyPrefix,
  lookColorsFrom,
  paletteOf,
  type Cinematography,
  type LookColors,
} from "@beatsheet/schema";
import { startMake, type MakeJob } from "./make.ts";
import { assetPath } from "./paths.ts";
import { extractLightSphere } from "./relight.ts";
import { getSecret, readSettings } from "./settings.ts";
import { loadProject, updateFile } from "./store.ts";

const GEMINI = process.env.BEATSHEET_GEMINI ?? "https://generativelanguage.googleapis.com/v1beta";
const VISION_MODELS = ["gemini-flash-latest", "gemini-3.8-flash"];

export type ExtractLookOpts = {
  /** Reference image asset ID (film still, photo, or moodboard frame). */
  asset: string;
  /** Save the extracted `Cinematography` (and colors if unset) onto `project.look` (default true). */
  saveToLook?: boolean;
  /** Also start an `extractLightSphere` job to generate a copyright-clean matte-grey 3D lighting sphere. */
  extractSphere?: boolean;
  /**
   * Optional asset ID of the user's OWN original location/scene photo: starts an image-edit job re-grading that own
   * photo into the extracted cinematography look (via text only, never sending the third-party frame to video models).
   */
  restyleAsset?: string;
  model?: string;
  via?: string;
  spendable?: number;
};

export type ExtractLookResult = {
  cinematography: Cinematography;
  prefix: string;
  colors: LookColors;
  analyzedByVision: boolean;
  saved: boolean;
  sphereJobs?: MakeJob[];
  restyleJobs?: MakeJob[];
};

async function measurePalette(file: string): Promise<{ colors: LookColors; colorBands: string; mood: string }> {
  const buf = await sharp(file).resize(64, 64, { fit: "fill" }).removeAlpha().raw().toBuffer();
  const { swatches, vivid, mood } = paletteOf(new Uint8Array(buf));
  const colors = lookColorsFrom({ swatches, vivid });
  const dom = swatches[0]?.hex ?? colors.paper;
  const sec = swatches[1]?.hex ?? colors.ink;
  const acc = vivid[0]?.hex ?? colors.accent;
  const colorBands = `70% dominant ${dom}, 20% secondary ${sec}, 10% accent ${acc}`;
  const tone = mood.light < 0.38 ? "low-key moody" : mood.light > 0.68 ? "high-key airy" : "balanced mid-key";
  const temp = mood.warmth > 0.015 ? "warm" : mood.warmth < -0.015 ? "cool" : "neutral";
  const sat = mood.colour > 0.08 ? "richly saturated" : mood.colour < 0.04 ? "desaturated muted" : "natural-chroma";
  return { colors, colorBands, mood: `${tone}, ${temp}, ${sat}` };
}

async function analyzeCinematographyWithGemini(file: string): Promise<Cinematography | undefined> {
  if (!readSettings().services.gemini) return undefined;
  const key = await getSecret("gemini");
  if (!key) return undefined;
  const jpg = await sharp(file).resize({ width: 896, height: 896, fit: "inside", withoutEnlargement: true }).jpeg({ quality: 86 }).toBuffer();
  const ask =
    "Analyze ONLY the cinematography, optics, lighting, and color grade of this reference image. " +
    "Do NOT name any movie title, franchise, copyrighted IP, logos, actors, or specific characters. " +
    "Return strictly a single JSON object (no markdown fences) with these optional short string fields: " +
    '{"camera":"camera/sensor format","lens":"lens optics & focal character","stock":"film stock or digital grain/texture","lighting":"key/fill/rim motivation & contrast ratio","grade":"color grade, blacks, highlights & saturation","colorBands":"70% dominant / 20% secondary / 10% accent color palette description","note":"one concise photographic craft note"}.';
  const parts = [{ text: ask }, { inline_data: { mime_type: "image/jpeg", data: jpg.toString("base64") } }];
  for (const model of VISION_MODELS) {
    const res = await fetch(`${GEMINI}/models/${model}:generateContent`, {
      method: "POST",
      headers: { "x-goog-api-key": key, "content-type": "application/json" },
      body: JSON.stringify({
        contents: [{ parts }],
        generationConfig: { temperature: 0.2, maxOutputTokens: 700, responseMimeType: "application/json" },
      }),
      signal: AbortSignal.timeout(30_000),
    }).catch(() => undefined);
    if (!res?.ok) continue;
    const body = (await res.json().catch(() => ({}))) as { candidates?: { content?: { parts?: { text?: string }[] } }[] };
    const raw = body.candidates?.[0]?.content?.parts?.map((p) => p.text ?? "").join("").trim();
    if (!raw) continue;
    try {
      const cleaned = raw.replace(/^```json\s*/i, "").replace(/```$/i, "").trim();
      const parsed = JSON.parse(cleaned) as Record<string, unknown>;
      const pick = (k: string) => (typeof parsed[k] === "string" && parsed[k]!.trim() ? parsed[k]!.trim() : undefined);
      const out: Cinematography = {
        ...(pick("camera") ? { camera: pick("camera") } : {}),
        ...(pick("lens") ? { lens: pick("lens") } : {}),
        ...(pick("stock") ? { stock: pick("stock") } : {}),
        ...(pick("lighting") ? { lighting: pick("lighting") } : {}),
        ...(pick("grade") ? { grade: pick("grade") } : {}),
        ...(pick("colorBands") ? { colorBands: pick("colorBands") } : {}),
        ...(pick("note") ? { note: pick("note") } : {}),
      };
      if (Object.keys(out).length) return out;
    } catch {
      // Try next model or fall back cleanly.
    }
  }
  return undefined;
}

/**
 * Extracts a structured `Cinematography` lock & palette from a reference image asset, optionally saving it to
 * `project.look`, starting a matte-grey lighting sphere extraction, and/or restyling the user's own location photo.
 */
export async function extractLook(projectId: string, opts: ExtractLookOpts): Promise<ExtractLookResult> {
  const { project, dir } = loadProject(projectId);
  const ref = project.assets.find((a) => a.id === opts.asset);
  if (!ref) throw new Error(`No asset "${opts.asset}"`);
  if (ref.kind !== "image") throw new Error(`"${opts.asset}" is a ${ref.kind}; extract_look needs an image still`);
  const file = assetPath(project, dir, ref);
  if (!existsSync(file)) throw new Error(`Reference file for "${opts.asset}" isn't on disk`);

  const measured = await measurePalette(file);
  const vision = await analyzeCinematographyWithGemini(file);
  const cinematography: Cinematography = vision
    ? { ...vision, ...(vision.colorBands ? {} : { colorBands: measured.colorBands }) }
    : {
        lighting: `${measured.mood} tonal exposure`,
        colorBands: measured.colorBands,
        note: `Extracted color palette (${measured.mood} mood) from reference frame.`,
      };
  const prefix = cinematographyPrefix(cinematography) ?? "";

  const saved = opts.saveToLook !== false;
  if (saved) {
    updateFile(projectId, (d) => {
      const look = (d.look ??= {});
      look.cinematography = cinematography;
      if (!look.colors) look.colors = measured.colors;
    });
  }

  let sphereJobs: MakeJob[] | undefined;
  if (opts.extractSphere) {
    sphereJobs = extractLightSphere(projectId, {
      asset: ref.id,
      model: opts.model,
      via: opts.via,
      spendable: opts.spendable,
    }).jobs;
  }

  let restyleJobs: MakeJob[] | undefined;
  if (opts.restyleAsset) {
    const own = project.assets.find((a) => a.id === opts.restyleAsset);
    if (!own) throw new Error(`No own photo asset "${opts.restyleAsset}" to restyle`);
    if (own.kind !== "image") throw new Error(`"${opts.restyleAsset}" is a ${own.kind}; restyleAsset must be an image`);
    const prompt = `Re-light and color-grade this exact photograph to match this cinematography specification while preserving every subject, object, building, layout, and perspective verbatim: ${prefix || measured.colorBands}.`;
    restyleJobs = startMake(
      projectId,
      {
        op: "image",
        prompt,
        refs: [own.id],
        ...(opts.model ? { model: opts.model } : {}),
        ...(opts.via ? { via: opts.via } : {}),
        count: 1,
      },
      { spendable: opts.spendable },
    ).jobs;
  }

  return {
    cinematography,
    prefix,
    colors: measured.colors,
    analyzedByVision: !!vision,
    saved,
    ...(sphereJobs ? { sphereJobs } : {}),
    ...(restyleJobs ? { restyleJobs } : {}),
  };
}
