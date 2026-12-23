import { slugify } from "./formats.ts";
import type { Brand, BrandGraphic, Knob, Look, Project, Shot } from "./types.ts";

/** Use the same values for rendering and the scene's timed events. Explicit props take priority. */
export function sceneProps(props?: Record<string, unknown>, knobs?: Record<string, Knob>): Record<string, unknown> {
  return knobs ? { ...Object.fromEntries(Object.entries(knobs).map(([k, v]) => [k, v.value])), ...props } : (props ?? {});
}

/** Resolve the drawing identity at render time. Removing a kit restores the entire original look. */
export function brandLook({ look, brand }: Pick<Project, "look" | "brand">): Look {
  if (!brand) return look ?? {};
  const logos = brand.logos;
  const files = brand.fontFiles ?? [];
  const families = new Set(files.map((f) => f.family));
  return {
    ...look,
    colors: { ...look?.colors, ...brand.colors },
    fonts: { ...look?.fonts, ...brand.fonts },
    fontFiles: [...(look?.fontFiles ?? []).filter((f) => !families.has(f.family)), ...files],
    logo: brand.logoMode === "none" ? undefined : (brand.logoMode === "mark" && logos?.mark) || logos?.primary || logos?.mark || logos?.dark || logos?.light,
  };
}

export function brandFromLook({ title, look }: Pick<Project, "title" | "look">, starter = true): Brand {
  const name = look?.name?.trim() || title.trim() || "My brand";
  return structuredClone({
    id: slugify(name),
    name,
    colors: look?.colors ?? (starter ? { paper: "#fff7da", ink: "#112f2e", accent: "#ffbe45" } : undefined),
    fonts: look?.fonts ?? (starter ? { display: "Helvetica Neue, Arial, sans-serif", displayWeight: 800, caps: false } : undefined),
    fontFiles: look?.fontFiles,
    logos: look?.logo ? { primary: look.logo } : undefined,
    motion: "wipe" as const,
    motif: starter ? ("contours" as const) : undefined,
    direction: look?.note,
  });
}

const builtins: BrandGraphic[] = [
  {
    id: "opener",
    name: "Opener",
    component: "kit:Brand",
    props: { variant: "opener", title: "Opening title", subtitle: "An introduction", kicker: "Episode 01" },
    duration: 4,
    captions: false,
  },
  {
    id: "lower-third",
    name: "Lower third",
    component: "kit:Brand",
    props: { variant: "lower-third", title: "Alex Morgan", subtitle: "Creative director", kicker: "" },
    duration: 4,
  },
  {
    id: "callout",
    name: "Callout",
    component: "kit:Brand",
    props: { variant: "callout", title: "A closer look", subtitle: "Highlight a detail", kicker: "" },
    duration: 3,
  },
  {
    id: "stat",
    name: "Statistic",
    component: "kit:Brand",
    props: { variant: "stat", title: "72%", subtitle: "Year over year", kicker: "Growth" },
    duration: 3,
    captions: false,
  },
  {
    id: "end-card",
    name: "End card",
    component: "kit:Brand",
    props: { variant: "end-card", title: "Discover more", subtitle: "example.com", kicker: "" },
    duration: 4,
    captions: false,
  },
];

export function brandGraphics(brand?: Brand): BrandGraphic[] {
  return structuredClone([...builtins, ...(brand?.graphics ?? [])]);
}

/** Editable primitive props, independent of a custom scene's own knobs. */
export function graphicFields(graphic: BrandGraphic): string[] {
  return Object.entries(graphic.props ?? {})
    .filter(([k, v]) => !["variant", "logo"].includes(k) && ["string", "number", "boolean"].includes(typeof v))
    .map(([k]) => k);
}

export function brandAssetIds(brand: Brand): string[] {
  return [
    ...new Set(
      [...Object.values(brand.logos ?? {}), ...(brand.refs ?? []), brand.sound, ...(brand.graphics ?? []).flatMap((g) => g.assets ?? [])].filter(
        (s): s is string => !!s,
      ),
    ),
  ];
}

/** Protect original footage selection from logo files and style boards, including a previous kit's imports. */
export function footageAssets(p: Pick<Project, "assets" | "brand">) {
  const kit = new Set(p.brand && brandAssetIds(p.brand));
  return p.assets.filter((a) => !kit.has(a.id) && !(a.id.startsWith("brand-") && a.tags?.includes("brand")) && !a.tags?.includes("show-kit"));
}

/** Asset IDs in a kit are local to its host. Only rewrite strings declared as graphic dependencies. */
export function remapBrandAssets(brand: Brand, ids: Record<string, string>): Brand {
  const out = structuredClone(brand);
  const mapped = (id: string) => (Object.hasOwn(ids, id) ? ids[id]! : id);
  if (out.logos) out.logos = Object.fromEntries(Object.entries(out.logos).map(([k, v]) => [k, v && mapped(v)]));
  if (out.refs) out.refs = out.refs.map(mapped);
  if (out.sound) out.sound = mapped(out.sound);
  for (const g of out.graphics ?? []) {
    const keys = new Set(g.assets);
    const rewrite = (v: unknown): unknown => {
      if (typeof v === "string" && keys.has(v)) return mapped(v);
      if (Array.isArray(v)) return v.map(rewrite);
      if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, s]) => [k, rewrite(s)]));
      return v;
    };
    if (g.assets) g.assets = g.assets.map(mapped);
    if (g.props) g.props = rewrite(g.props) as BrandGraphic["props"];
    if (g.knobs) g.knobs = rewrite(g.knobs) as BrandGraphic["knobs"];
  }
  return out;
}

/** Capture values, never a particular project's timing anchors, track or shot id. */
export function graphicFromShot(p: Project, shot: Shot, name: string, duration?: number): BrandGraphic {
  if (shot.content.kind !== "coded") throw new Error("Select a designed shot to save as a graphic.");
  if (shot.content.component === "kit:BlenderScene") throw new Error("Save this scene to a show kit to keep its screen replaceable.");
  const base = slugify(name);
  const taken = new Set(brandGraphics(p.brand).map((g) => g.id));
  let id = base;
  for (let n = 2; taken.has(id); n++) id = base + "-" + n;
  const ids = new Set(p.assets.map((a) => a.id));
  const assets = new Set<string>();
  function collect(v: unknown) {
    if (typeof v === "string" && ids.has(v)) assets.add(v);
    else if (v && typeof v === "object") Object.values(v).forEach(collect);
  }
  collect(shot.content.props);
  for (const knob of Object.values(shot.knobs ?? {})) collect(knob.value);
  const g: BrandGraphic = {
    id,
    name: name.trim() || "Graphic",
    component: shot.content.component,
    props: structuredClone(shot.content.props),
    knobs: structuredClone(shot.knobs),
    duration: duration && Number.isFinite(duration) && duration > 0 ? duration : shot.duration,
    captions: shot.captions,
    assets: [...assets],
  };
  g.fields = shot.content.brandFields?.slice() ?? graphicFields(g).filter((k) => !assets.has(String(g.props?.[k])));
  return g;
}
