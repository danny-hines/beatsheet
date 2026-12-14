import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { brandFromLook, brandGraphics, type Brand, Project, STAGE_IDS } from "@beatsheet/schema";
import { BeatsheetVideo, BrandPreview, KIT_PROPS } from "../src/index.ts";

const clock = vi.hoisted(() => ({ frame: 36, width: 1920, height: 1080 }));
vi.mock("remotion", async (importOriginal) => ({
  ...(await importOriginal<typeof import("remotion")>()),
  useCurrentFrame: () => clock.frame,
  useVideoConfig: () => ({ width: clock.width, height: clock.height, fps: 30, durationInFrames: 90 }),
  AbsoluteFill: "div",
  Sequence: ({ children }: { children: ReactNode }) => children,
  Img: ({ src }: { src: string }) => createElement("img", { src }),
}));

const logos = { primary: "full", mark: "badge", dark: "dark", light: "light" };
const kit: Brand = { ...brandFromLook({ title: "Trail" }), logos };
const base = Project.parse({
  title: "Trip", id: "trip", recipe: "story", brief: { goal: "Test" }, spine: "voice",
  formats: [{ id: "wide", width: 1920, height: 1080, fps: 30, label: "16:9" }],
  stages: Object.fromEntries(STAGE_IDS.map((s) => [s, { status: "todo" }])),
  notes: [], tracks: [{ id: "pic", kind: "picture", label: "Picture" }],
  look: { colors: { ink: "#000012" }, fonts: { display: "Arial" } },
  assets: Object.values(logos).map((id) => ({ id, kind: "image", path: id + ".png" })),
  voice: { leadIn: 0, lines: [{ id: "a", text: "Hello", duration: 2, words: [{ w: "Hello", s: 0, e: 2 }] }] },
  captions: {},
  shots: [{ id: "a", track: "pic", start: { kind: "line", line: "a" }, duration: 2, fidelity: "final", content: { kind: "coded", component: "kit:Brand", props: { title: "Watch now" } } }],
});
function preview(props: Record<string, unknown>, brand = kit, component = "kit:Brand") {
  const project = { ...base, brand };
  return renderToStaticMarkup(createElement(BrandPreview, { project, mediaBase: "/media/test", component, props }));
}

describe("brand graphics", () => {
  beforeEach(() => {
    Object.assign(clock, { frame: 36, width: 1920, height: 1080 });
  });

  it("applies the same identity to a timeline scene and live captions without changing the base look", () => {
    const project = { ...base, brand: { ...kit, fonts: { display: "Georgia", caps: false } } };
    const html = renderToStaticMarkup(createElement(BeatsheetVideo, { project, mediaBase: "/media/test", quality: "proxy", format: "wide" }));
    expect(html).toContain("Watch now");
    expect(html).toContain("/media/test/asset/light/original");
    const caption = html.split('data-beatsheet-role="caption"')[1];
    expect(caption).toContain("font-family:Georgia");
    expect(caption).toContain(`color:${kit.colors!.accent}`);
    expect(project.look?.fonts?.display).toBe("Arial");
  });

  it("renders each default scene in landscape and portrait with the approved copy and colors", () => {
    expect(KIT_PROPS.Brand).toContain("opener");
    for (const [width, height] of [[1920, 1080], [1080, 1920]]) {
      Object.assign(clock, { width, height });
      for (const g of brandGraphics(kit)) {
        const html = preview(g.props!, kit, g.component);
        expect(html).toContain(String(g.props?.title));
        expect(html).toContain(String(g.props?.subtitle));
        expect(html).toContain(kit.colors!.ink);
        expect(html).not.toMatch(/NaN|Infinity|data-beatsheet-error/);
      }
    }
  });

  it("uses the original artwork for the surface and respects explicit logo overrides", () => {
    expect(preview({})).toContain("/media/test/asset/light/original");
    expect(preview({ bg: "paper" })).toContain("/media/test/asset/dark/original");
    expect(preview({ logo: "primary" })).toContain("/media/test/asset/full/original");
    expect(preview({}, { ...kit, logoMode: "mark" })).toContain("/media/test/asset/badge/original");
    expect(preview({ logo: "none" })).not.toContain("<img");
    expect(preview({}, { ...kit, logoMode: "none" })).not.toContain("Trail");
  });

  it("uses knob values as scene defaults in both the preview and inserted shot", () => {
    const knobs = { title: { value: "Fallback" }, subtitle: { value: "Knob copy" } };
    const project = { ...base, brand: kit, shots: [{ ...base.shots[0]!, knobs }] };
    const sample = renderToStaticMarkup(createElement(BrandPreview, { project, mediaBase: "", component: "kit:Brand", knobs }));
    expect(sample).toContain("Fallback");
    const inserted = renderToStaticMarkup(createElement(BeatsheetVideo, { project, mediaBase: "", quality: "original", format: "wide" }));
    expect(inserted).toContain("Knob copy");
    expect(inserted).toContain("Watch now");
    expect(inserted).not.toContain("Fallback");
  });

  it("only draws the selected background motif on full-frame graphics", () => {
    expect(preview({}, { ...kit, motif: undefined })).not.toContain("<svg");
    expect(preview({}, { ...kit, motif: "contours" })).toContain("<path");
    expect(preview({ motif: "grid" })).toContain("linear-gradient");
    expect(preview({ motif: "grid", variant: "lower-third" })).not.toContain("linear-gradient");
    expect(preview({ motif: "contours", bg: "none" })).not.toContain("<svg");
  });

  it("plays each motion deterministically and supports cutting in after a delay", () => {
    clock.frame = 7;
    expect(preview({})).toContain("clip-path:polygon");
    expect(preview({ motion: "rise" })).toContain("translateY");
    expect(preview({ motion: "fade" })).toContain("opacity:0.");
    expect(preview({ motion: "cut", at: 1 })).toContain("opacity:0");
    expect(preview({ motion: "cut" })).not.toContain("opacity:0");
    clock.frame = 36;
    expect(preview({ motion: "cut", at: 1 })).not.toContain("opacity:0");
  });

  it("isolates local fonts from the live project and also styles existing kit scenes", () => {
    const brand = { ...kit, fonts: { display: "'Our Type', sans-serif" }, fontFiles: [{ family: "Our Type", path: "fonts/face.ttf" }] };
    const html = preview({ text: "Hello" }, brand, "kit:Title");
    expect(html).toContain("font-family:bs-preview-");
    expect(html).toContain(", sans-serif");
    expect(brand.fonts.display).toBe("'Our Type', sans-serif");
  });
});
