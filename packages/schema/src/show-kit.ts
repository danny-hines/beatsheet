/** A kit is a library of recipes. A cut owns a snapshot of each placement, including its timing and local media ids. */
import { z } from "zod";
import { Asset, BlenderEvents, BlenderRenderData, type Anchor, type Project, type Shot } from "./types.ts";
import { frozen } from "./edit.ts";
import { insertBrandGraphic } from "./brand-edit.ts";
import { slugify } from "./formats.ts";
import { resolveTimeline } from "./resolve.ts";

const label = z.string().trim().min(1);
const dimension = z.number().int().positive();
export const BlenderPlate = BlenderRenderData.omit({ events: true }).extend({
  asset: label, width: dimension, height: dimension,
});
export type BlenderPlate = z.infer<typeof BlenderPlate>;

export const BlenderSceneProps = z.object({
  plates: z.array(BlenderPlate).min(1),
  fit: z.enum(["contain", "cover"]).optional(),
  screen: label.optional(),
  from: z.number().nonnegative().optional(),
  screenWidth: dimension.optional(),
  screenHeight: dimension.optional(),
  radius: z.number().nonnegative().optional(),
  glare: z.number().min(0).max(1).optional(),
  events: BlenderEvents.optional(),
  kit: z.object({ id: label, version: label, scene: label }).optional(),
}).refine((p) => p.plates.every((a) => !!a.trackCorners === !!p.plates[0]?.trackCorners), "All formats must use the same screen slot");
export type BlenderSceneProps = z.infer<typeof BlenderSceneProps>;
export const ShowScene = z.object({ id: label, name: label, role: label, duration: z.number().positive(), props: BlenderSceneProps });
export type ShowScene = z.infer<typeof ShowScene>;
export const ShowKit = z.object({
  id: label, name: label, version: label, direction: z.string().optional(), builtin: z.boolean().optional(),
  scenes: z.array(ShowScene).min(1), assets: z.array(Asset),
});
export type ShowKit = z.infer<typeof ShowKit>;

/** Match the shot to the output aspect without assuming particular format ids. A tie favors more pixels. */
export function selectBlenderPlate(plates: BlenderPlate[], width: number, height: number): BlenderPlate {
  const distance = (p: BlenderPlate) => Math.abs(Math.log((p.width * height) / (p.height * width)));
  return plates.reduce((best, p) => {
    const delta = distance(p) - distance(best);
    return delta < -1e-8 || (Math.abs(delta) <= 1e-8 && p.width * p.height > best.width * best.height) ? p : best;
  });
}

/** Build a scene from one or more matching camera renders. Durations are measured in source frames. */
export function blenderSceneFromAssets(assets: Asset[], name: string, duration?: number): ShowScene {
  if (!assets.length) throw new Error("Choose a Blender render.");
  const plates = assets.map(({ id, kind, blender, width, height }) => {
    if (!blender || !width || !height || (kind !== "image" && kind !== "video")) throw new Error("Choose a rendered Blender image or video.");
    return BlenderPlate.parse({ ...blender, asset: id, width, height });
  });
  const movies = plates.filter((_, i) => assets[i]!.kind === "video");
  const span = duration ?? (movies.length ? Math.min(...movies.map((m) => m.frames / m.fps)) : 4);
  const events = assets[0]!.blender?.events;
  for (const a of assets.slice(1)) {
    const other = a.blender?.events ?? [];
    if (other.length !== (events?.length ?? 0) || !other.every((e) => events?.some((x) => x.name === e.name && Math.abs(x.t - e.t) < .001))) {
      throw new Error("Use matching event names and times for all formats.");
    }
  }
  return ShowScene.parse({
    id: slugify(name), name, role: plates[0]!.trackCorners ? "demo" : "background", duration: span, props: { plates, events: events?.filter((e) => e.t < span) },
  });
}

/** Validate replacements against all formats before changing any shot. */
export function checkBlenderMedia(assets: Asset[], props: BlenderSceneProps, duration: number | undefined, allowEmpty = false): void {
  if (duration !== undefined && !(duration > 0 && Number.isFinite(duration))) throw new Error("Choose a positive scene duration.");
  for (const plate of props.plates) {
    const a = assets.find((x) => x.id === plate.asset);
    if (!a || (a.kind !== "image" && a.kind !== "video")) throw new Error("Missing Blender render “" + plate.asset + "”.");
    if (a.width && a.height && (a.width !== plate.width || a.height !== plate.height)) throw new Error("The render dimensions differ from the screen tracking.");
    if (duration !== undefined && a.kind === "video" && Math.min(plate.frames / plate.fps, a.duration ?? Infinity) + .001 < duration) throw new Error("The scene outlasts its Blender render.");
  }
  if (duration !== undefined && props.events?.some((e) => e.t >= duration)) throw new Error("A Blender event falls outside this scene.");
  if (!props.plates[0]!.trackCorners) {
    if (props.screen) throw new Error("This scene has no screen surface.");
    return;
  }
  if (allowEmpty && !props.screen) return;
  const a = assets.find((x) => x.id === props.screen);
  if (!a || (a.kind !== "image" && a.kind !== "video") || props.plates.some((p) => p.asset === a.id)) {
    throw new Error("Choose an image or recording for the screen.");
  }
  const needed = (duration ?? 0) + (props.from ?? 0);
  if (a.kind === "video" && (a.duration == null || a.duration + .001 < needed)) {
    throw new Error("Choose a recording with at least " + needed.toFixed(2) + " seconds including the trim.");
  }
}

export function insertShowScene(p: Project, scene: ShowScene, at: Anchor, screen?: string, from?: number, alignEvent?: string): Shot {
  const { name, duration, props } = ShowScene.parse(scene);
  if (screen !== undefined) props.screen = screen;
  if (from !== undefined) props.from = z.number().nonnegative().parse(from);
  checkBlenderMedia(p.assets, props, duration);
  const event = alignEvent && props.events?.find((e) => e.name === alignEvent);
  if (alignEvent && !event) throw new Error("This scene has no event named “" + alignEvent + "”.");
  const start = event ? { ...at, offset: (at.offset ?? 0) - event.t } : at;
  return insertBrandGraphic(p, { id: scene.id, name, duration, component: "kit:BlenderScene", props, fields: [] }, start, { lane: "Show graphics", appendAtEnd: scene.role !== "transition" });
}

export function swapBlenderScreen(p: Project, shotId: string, screen: string, from = 0): void {
  const s = p.shots.find((x) => x.id === shotId);
  if (!s || s.content.kind !== "coded" || s.content.component !== "kit:BlenderScene") throw new Error("Select a Blender scene.");
  if (frozen(p, s) || p.stages.craft.locked || p.stages.assemble.locked) throw new Error("Unlock the scene, track, assembly and craft to change its screen.");
  const props = BlenderSceneProps.parse({ ...s.content.props, screen, from });
  const lengths = p.formats.flatMap((f) => {
    const r = resolveTimeline(p, f.id).shots.find((x) => x.id === s.id);
    return r ? [r.end - r.start] : [];
  });
  checkBlenderMedia(p.assets, props, Math.max(...lengths));
  s.content.props = props;
}
