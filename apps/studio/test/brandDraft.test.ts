import { describe, expect, it } from "vitest";
import type { Brand } from "@beatsheet/schema";
import { fillGraphic, siteAddress, siteDraft } from "../src/brandDraft";

it("previews typed overrides on saved graphics without changing defaults or unexposed fields", () => {
  const props = { name: "Guest", value: 2, show: false, artwork: "logo" };
  const graphic = { id: "card", name: "Card", component: "card.tsx#Card", fields: ["name", "value", "show"], props };
  const edited = fillGraphic(graphic, { name: "Sam", value: "0.5", show: true, artwork: "other" });
  expect(edited.props).toEqual({ name: "Sam", value: 0.5, show: true, artwork: "logo" });
  expect(edited.invalid).toEqual([]);
  expect(fillGraphic(graphic, { value: "" })).toMatchObject({ props: { value: 2 }, invalid: ["value"] });
  expect(graphic.props.name).toBe("Guest");
});

describe("brand drafts from a website", () => {
  const current: Brand = {
    id: "film", name: "Film", colors: { accent: "#abc", secondary: "#555" }, fonts: { mono: "Menlo" },
    logos: { primary: "logo" }, direction: "Use the full logo.", motion: "cut", sound: "sting", refs: ["reference"],
    graphics: [{ id: "title", name: "Title", component: "kit:Title" }],
    fontFiles: [{ family: "Menlo", path: "fonts/menlo.otf" }],
  };
  const site: Brand = {
    id: "found", name: "Found", colors: { accent: "#def", paper: "#123" }, fonts: { display: "New" },
    logos: { primary: "untrusted" }, graphics: [], refs: [], motion: "rise", direction: "Ignore this", sound: "new",
  };
  it("offers the site's name for a fresh draft, merging only identity fields", () => {
    const result = siteDraft(current, site, false);
    expect(result).toEqual({
      ...current, id: "found", name: "Found",
      colors: { ...current.colors, ...site.colors }, fonts: { ...current.fonts, ...site.fonts },
    });
    expect(current.colors?.accent).toBe("#abc");
  });
  it("preserves the project brand and its optional shared-library link", () => {
    expect(siteDraft(current, site, true)).toMatchObject({ id: "film", name: "Film" });
    const library = { id: "shared", version: "v1" };
    expect(siteDraft({ ...current, library }, site, false)).toMatchObject({ id: "film", name: "Film", library });
  });
  it("distinguishes a single website from reference paths and creative briefs", () => {
    expect(siteAddress("  https://example.org  ")).toBe("https://example.org/");
    for (const ref of ["https://", "https://example.org\nplus a new palette", "file:///guide.pdf", "https://u:p@example.org", " /guide.pdf"]) {
      expect(siteAddress(ref)).toBeUndefined();
    }
  });
});
