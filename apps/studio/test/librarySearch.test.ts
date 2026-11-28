import { describe, expect, it } from "vitest";
import type { Asset, CastMember } from "@beatsheet/schema";
import { matchesAssetQuery, matchesCastQuery, searchTokens } from "../src/librarySearch.ts";

const assets: Asset[] = [
  {
    id: "img-101",
    kind: "image",
    path: "IMG_0101.JPG",
    label: "Pink flamingos in cypress pond",
    tags: ["flamingos", "pond", "landscape"],
    rating: 5,
  },
  {
    id: "vid-202",
    kind: "video",
    path: "zoo/IMG_0202.MOV",
    label: "Crocodile in clear pool past railing",
    tags: ["crocodile", "kids", "portrait"],
    rating: 4,
    moments: [
      { id: "splash", t: 2.4, label: "Tail splash near glass" },
      { id: "laugh", t: 5.1, label: "Kids laugh" },
    ],
    subjects: [{ id: "s1", label: "Theo", kind: "face", samples: [] }],
  },
  {
    id: "vid-203",
    kind: "video",
    path: "IMG_0203.MOV",
    label: "Slender-snouted crocodile close-up",
    tags: ["crocodile", "closeup"],
    rating: 4,
  },
  {
    id: "gen-301",
    kind: "video",
    path: "made/shot-04.mp4",
    label: "Café courtyard tracking shot",
    provenance: {
      source: "generated",
      prompt: "Tracking shot of @maya carrying espresso across sunlit cobblestones",
      cast: ["maya"],
    },
  },
  {
    id: "cut-401",
    kind: "image",
    path: "cutouts/bird.png",
    label: "Flamingo silhouette",
    cutout: { of: "img-101", box: { x: 0, y: 0, w: 1, h: 1 } },
  },
  {
    id: "rec-501",
    kind: "video",
    path: "recordings/screen.webm",
    label: "Screen recording · 3:14 PM",
    provenance: { source: "recorded" },
  },
  {
    id: "song-1",
    kind: "music",
    path: "music/sunny-marimba.mp3",
    label: "Sunny marimba groove",
  },
];

const cast: CastMember[] = [
  {
    id: "maya",
    name: "Maya Chen",
    kind: "character",
    about: "Warm crooked smile, tortoiseshell glasses",
    wears: "mustard cardigan",
    variants: [{ id: "rain", about: "yellow raincoat", faceAbout: "wet curls" }],
  },
  {
    id: "cypress-pond",
    name: "Cypress Pond",
    kind: "place",
    about: "Sun-dappled boardwalk over shallow water",
  },
  {
    id: "mochi",
    name: "Mochi",
    kind: "character",
    nonHuman: true,
    about: "Orange tabby cat",
  },
  {
    id: "guard",
    name: "Temple Guard",
    kind: "character",
    masked: true,
    about: "Matte white mask and hooded robe",
  },
];

describe("searchTokens", () => {
  it("normalizes whitespace, case, and diacritics", () => {
    expect(searchTokens("")).toEqual([]);
    expect(searchTokens("   ")).toEqual([]);
    expect(searchTokens("  Pink   Flamingos  ")).toEqual(["pink", "flamingos"]);
    expect(searchTokens("Café  Éclair")).toEqual(["cafe", "eclair"]);
  });
});

describe("matchesAssetQuery", () => {
  const filterIds = (q: string, sourceLabels?: Record<string, string>) => {
    const tokens = searchTokens(q);
    return assets.filter((a) => matchesAssetQuery(a, tokens, sourceLabels?.[a.id])).map((a) => a.id);
  };

  it("matches every asset when query is empty", () => {
    expect(filterIds("")).toEqual(assets.map((a) => a.id));
    expect(filterIds("   ")).toEqual(assets.map((a) => a.id));
  });

  it("filters by description and tags with multi-keyword AND matching", () => {
    expect(filterIds("flamingo")).toEqual(["img-101", "cut-401"]);
    expect(filterIds("flamingo pond")).toEqual(["img-101"]);
    expect(filterIds("crocodile")).toEqual(["vid-202", "vid-203"]);
    expect(filterIds("crocodile kids")).toEqual(["vid-202"]);
    expect(filterIds("portrait")).toEqual(["vid-202"]);
    expect(filterIds("crocodile nonexistent")).toEqual([]);
  });

  it("handles hyphenated words and compound spellings", () => {
    expect(filterIds("slender snouted")).toEqual(["vid-203"]);
    expect(filterIds("closeup")).toEqual(["vid-203"]);
    expect(filterIds("close-up")).toEqual(["vid-203"]);
  });

  it("matches moments, tracked subjects, filenames, prompts, @cast, diacritics, and source labels", () => {
    expect(filterIds("splash")).toEqual(["vid-202"]);
    expect(filterIds("theo")).toEqual(["vid-202"]);
    expect(filterIds("0203")).toEqual(["vid-203"]);
    expect(filterIds("espresso")).toEqual(["gen-301"]);
    expect(filterIds("@maya")).toEqual(["gen-301"]);
    expect(filterIds("cafe")).toEqual(["gen-301"]);
    expect(filterIds("day2", { "img-101": "Day2 Zoo" })).toEqual(["img-101"]);
  });

  it("matches kind/origin keywords as whole words without false substring hits", () => {
    expect(filterIds("photo flamingo")).toEqual(["img-101", "cut-401"]);
    expect(filterIds("video crocodile")).toEqual(["vid-202", "vid-203"]);
    expect(filterIds("cutout")).toEqual(["cut-401"]);
    expect(filterIds("recording")).toEqual(["rec-501"]);
    expect(filterIds("music")).toEqual(["song-1"]);
    // Partial strings inside "photo" ("ot") or "clip" ("li") must not falsely match every photo or video.
    expect(filterIds("ot")).toEqual(["gen-301"]);
    expect(filterIds("li")).toEqual(["vid-202", "gen-301"]);
  });
});

describe("matchesCastQuery", () => {
  const filterCast = (q: string) => {
    const tokens = searchTokens(q);
    return cast.filter((m) => matchesCastQuery(m, tokens)).map((m) => m.id);
  };

  it("matches cast members by name, @id, kind, description, wardrobe, and variants", () => {
    expect(filterCast("maya")).toEqual(["maya"]);
    expect(filterCast("@maya cardigan")).toEqual(["maya"]);
    expect(filterCast("raincoat")).toEqual(["maya"]);
    expect(filterCast("wet curls")).toEqual(["maya"]);
    expect(filterCast("set boardwalk")).toEqual(["cypress-pond"]);
    expect(filterCast("creature tabby")).toEqual(["mochi"]);
    expect(filterCast("masked robe")).toEqual(["guard"]);
  });
});
