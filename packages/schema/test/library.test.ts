import { describe, expect, it } from "vitest";
import {
  castDependencies,
  castMemberAssets,
  castPictureAsset,
  checkLibrary,
  LIBRARY_SCHEMA_VERSION,
  parseLibrary,
  remapCastAssets,
  remapCastRefs,
  type Asset,
  type CastMember,
  type LibraryFile,
} from "../src/index.ts";

describe("shared library schema & cast bundle helpers", () => {
  it("parses and validates a well-formed LibraryFile with dependencies", () => {
    const lib: LibraryFile = {
      schema: LIBRARY_SCHEMA_VERSION,
      assets: [
        { id: "lib-face", kind: "image", path: "media/face.jpg" },
        { id: "lib-outfit", kind: "image", path: "media/outfit.jpg" },
        { id: "lib-voice", kind: "audio", path: "media/voice.wav" },
      ],
      cast: [
        {
          id: "noir",
          name: "Film noir",
          kind: "style",
          about: "high contrast black and white",
          version: "aaa111222333",
          updatedAt: "2026-11-29T12:00:00.000Z",
        },
        {
          id: "trench",
          name: "Trench coat",
          kind: "wardrobe",
          about: "weathered tan trench coat",
          outfitSheet: "lib-outfit",
          variants: [{ id: "rain", about: "dark wet trench coat", outfitSheet: "lib-outfit" }],
          version: "bbb111222333",
          updatedAt: "2026-11-29T12:00:00.000Z",
        },
        {
          id: "detective",
          name: "Marlowe",
          kind: "character",
          about: "weathered private eye in his forties",
          faceSheet: "lib-face",
          outfit: "trench",
          style: "noir",
          voiceSample: "lib-voice",
          variants: [{ id: "storm", about: "soaked in rain", outfit: "trench/rain" }],
          version: "ccc111222333",
          updatedAt: "2026-11-29T12:00:00.000Z",
        },
      ],
    };
    const parsed = parseLibrary(lib);
    expect(parsed.ok).toBe(true);
    if (parsed.ok) expect(checkLibrary(parsed.file)).toEqual([]);
  });

  it("flags dangling assets, missing wardrobe/style refs, and invalid ids in checkLibrary", () => {
    const bad: LibraryFile = {
      schema: LIBRARY_SCHEMA_VERSION,
      assets: [{ id: "lib-1", kind: "image", path: "media/1.jpg" }],
      cast: [
        {
          id: "Bad_Id",
          name: "Broken",
          kind: "character",
          faceSheet: "missing-asset",
          outfit: "missing-robe",
          style: "missing-style",
          voiceSample: "missing-voice",
          version: "v1",
          updatedAt: "2026-11-29T12:00:00.000Z",
        },
      ],
    };
    const issues = checkLibrary(bad);
    expect(issues.map((i) => i.path)).toEqual(expect.arrayContaining(["cast.0.id", "cast.0", "cast.0.voiceSample", "cast.0.style", "cast.0.outfit"]));
  });

  it("resolves transitive cast dependencies in topological order without looping on cycles", () => {
    const cast: CastMember[] = [
      { id: "hero", name: "Hero", kind: "character", outfit: "cloak", style: "anime", variants: [{ id: "gala", about: "formal", outfit: "tux/clean" }] },
      { id: "cloak", name: "Cloak", kind: "wardrobe", style: "anime" },
      { id: "tux", name: "Tuxedo", kind: "wardrobe", variants: [{ id: "clean", about: "pressed" }] },
      { id: "anime", name: "Anime", kind: "style" },
    ];
    const order = castDependencies("hero", cast).map((m) => m.id);
    expect(order.indexOf("anime")).toBeLessThan(order.indexOf("cloak"));
    expect(order.indexOf("cloak")).toBeLessThan(order.indexOf("hero"));
    expect(order.indexOf("tux")).toBeLessThan(order.indexOf("hero"));
    expect(order.at(-1)).toBe("hero");
  });

  it("collects cast member assets with image-only seen filtering and remaps all fields cleanly", () => {
    const assets: Asset[] = [
      { id: "p-face", kind: "image", path: "face.jpg" },
      { id: "p-sheet", kind: "image", path: "sheet.jpg" },
      { id: "p-seen-photo", kind: "image", path: "photo.jpg" },
      { id: "v-seen-clip", kind: "video", path: "clip.mp4" },
      { id: "a-voice", kind: "audio", path: "voice.wav" },
      { id: "v-scale", kind: "video", path: "scale.mp4" },
    ];
    const member: CastMember = {
      id: "hero",
      name: "Hero",
      kind: "character",
      portrait: "p-face",
      faceSheet: "p-sheet",
      voiceSample: "a-voice",
      scaleVideo: "v-scale",
      seen: [
        { asset: "p-seen-photo", subject: "s1" },
        { asset: "v-seen-clip", subject: "s2" },
      ],
      heard: [{ asset: "v-seen-clip", speaker: "speaker_0" }],
      variants: [{ id: "wet", about: "wet", portraits: ["p-face"] }],
      outfit: "cloak/torn",
      style: "noir",
    };

    expect(castMemberAssets(member, { includeSeen: "images", assets })).toEqual(
      expect.arrayContaining(["p-face", "p-sheet", "p-seen-photo", "a-voice", "v-scale"]),
    );
    expect(castMemberAssets(member, { includeSeen: "images", assets })).not.toContain("v-seen-clip");
    expect(castPictureAsset(member, assets)).toBe("p-face");

    const map = new Map([
      ["p-face", "lib-face"],
      ["p-sheet", "lib-sheet"],
      ["p-seen-photo", "lib-photo"],
      ["a-voice", "lib-voice"],
      ["v-scale", "lib-scale"],
    ]);
    const remapped = remapCastRefs(
      remapCastAssets(member, map, { dropUnmapped: true, dropHeard: true }),
      new Map([
        ["cloak", "cloak-2"],
        ["noir", "noir-2"],
      ]),
    );
    expect(remapped.portrait).toBe("lib-face");
    expect(remapped.faceSheet).toBe("lib-sheet");
    expect(remapped.voiceSample).toBe("lib-voice");
    expect(remapped.scaleVideo).toBe("lib-scale");
    expect(remapped.seen).toEqual([{ asset: "lib-photo", subject: "s1" }]);
    expect(remapped.heard).toBeUndefined();
    expect(remapped.variants?.[0]?.portraits).toEqual(["lib-face"]);
    expect(remapped.outfit).toBe("cloak-2/torn");
    expect(remapped.style).toBe("noir-2");
  });
});
