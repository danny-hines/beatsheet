import { describe, expect, it } from "vitest";
import {
  blockoutProject,
  castOf,
  castPrompt,
  checkReferences,
  createSetStagePreset,
  facingFromCamera,
  inferLightSideFromFacing,
  lightSideFromCamera,
  mergeLook,
  packCastPictures,
  parseCastKey,
  picturesGiven,
  renameCast,
  resolveSetViews,
  SET_STAGE_PRESETS,
  STAGE_IDS,
  visibleZonesForFacing,
  type CastMember,
  type ProjectFile,
} from "../src/index.ts";

function officeCast(): CastMember {
  const preset = createSetStagePreset("home-office");
  preset.views[0]!.asset = "v-master";
  preset.views[1]!.asset = "v-reverse";
  preset.views[1]!.guide = "g-reverse";
  preset.views[2]!.asset = "v-ots";
  preset.views[3]!.asset = "v-side";
  return {
    id: "office",
    name: "Home Office",
    kind: "place",
    about: preset.about,
    spatial: preset.spatial,
    stage: preset.stage,
    cutaway: "cutaway-day",
    tour: "tour-day",
    views: preset.views,
    variants: [
      {
        id: "night",
        about: "Late night: dark north window, warm glowing brass banker's lamp on desk",
        views: [
          { id: "master", label: "Master corner", anchor: true, asset: "v-master-night" },
          { id: "desk-reverse", label: "Desk reverse (toward door)", asset: "v-reverse-night" },
        ],
      },
    ],
  };
}

function sampleFile(office: CastMember): ProjectFile {
  const stages = Object.fromEntries(STAGE_IDS.map((k) => [k, { status: "done" as const }])) as ProjectFile["cuts"][0]["stages"];
  return {
    schema: "beatsheet/0.2",
    id: "set-test",
    title: "Set Test",
    sources: [],
    brief: { goal: "Test multi-angle sets" },
    assets: [
      { id: "v-master", kind: "image", path: "master.jpg" },
      { id: "v-reverse", kind: "image", path: "reverse.jpg" },
      { id: "g-reverse", kind: "image", path: "reverse-guide.jpg" },
      { id: "v-ots", kind: "image", path: "ots.jpg" },
      { id: "v-side", kind: "image", path: "side.jpg" },
      { id: "v-master-night", kind: "image", path: "master-night.jpg" },
      { id: "v-reverse-night", kind: "image", path: "reverse-night.jpg" },
      { id: "cutaway-day", kind: "image", path: "cutaway.jpg" },
      { id: "tour-day", kind: "video", path: "tour.mp4", duration: 8 },
    ],
    cast: [office],
    cuts: [
      {
        id: "main",
        name: "Main",
        recipe: "film",
        spine: "shots",
        spec: {},
        stages,
        formats: [{ id: "wide", label: "16:9", width: 1920, height: 1080, fps: 24 }],
        tracks: [{ id: "pic", kind: "picture", label: "Picture" }],
        shots: [
          {
            id: "s1",
            track: "pic",
            duration: 4,
            fidelity: "idea",
            content: {
              kind: "generated",
              prompt: "Medium shot in @office:desk-reverse talking to camera",
              cast: ["office:desk-reverse"],
              videoRefs: [{ kind: "set-tour", cast: "office", asset: "tour-day", from: 0, to: 8 }],
            },
          },
          {
            id: "s2",
            track: "pic",
            duration: 4,
            fidelity: "idea",
            content: {
              kind: "generated",
              prompt: "Late night reaction in @office/night:desk-reverse",
              cast: ["office/night:desk-reverse"],
            },
          },
        ],
        notes: [],
      },
    ],
  };
}

describe("Multi-angle Set schema, geometry, lighting & addressing", () => {
  it("computes compass facing and physical camera-relative lightSide accurately for the home-office stage", () => {
    const preset = createSetStagePreset("home-office");
    expect(SET_STAGE_PRESETS.some((p) => p.id === "home-office")).toBe(true);
    const reverse = preset.views.find((v) => v.id === "desk-reverse")!;
    const ots = preset.views.find((v) => v.id === "ots-desk")!;
    const side = preset.views.find((v) => v.id === "side-profile")!;

    // North window is at z = -1.86.
    expect(facingFromCamera(ots.camera!)).toBe("north");
    expect(lightSideFromCamera(ots.camera!, preset.stage)).toBe("back"); // looking toward window = backlit

    expect(facingFromCamera(reverse.camera!)).toBe("south");
    expect(lightSideFromCamera(reverse.camera!, preset.stage)).toBe("front"); // window is behind camera = front-lit

    expect(facingFromCamera(side.camera!)).toBe("east");
    expect(lightSideFromCamera(side.camera!, preset.stage)).toBe("left"); // looking East, North window is camera-left

    // Looking West from East wall puts North window on camera-right.
    expect(lightSideFromCamera({ pos: [1.5, 1.4, 0], target: [-1.5, 1.1, 0], lens: 35 }, preset.stage)).toBe("right");

    // Overhead camera detection.
    expect(facingFromCamera({ pos: [0, 3.2, 0.1], target: [0, 0, 0], lens: 35 })).toBe("overhead");
  });

  it("rotates lightSide cleanly by compass bearing when no 3D stage is attached", () => {
    expect(inferLightSideFromFacing("east", "left", "west")).toBe("right");
    expect(inferLightSideFromFacing("east", "left", "south")).toBe("front");
    expect(inferLightSideFromFacing("east", "left", "north")).toBe("back");
    expect(inferLightSideFromFacing("north", "back", "south")).toBe("front");
  });

  it("separates visible zones from behind-camera zones for reverse angles", () => {
    const preset = createSetStagePreset("home-office");
    const revVis = visibleZonesForFacing(preset.spatial.zones, "south");
    expect(revVis.ahead).toContain("south wall");
    expect(revVis.left).toContain("east wall");
    expect(revVis.right).toContain("west wall");
    expect(revVis.behind).toContain("north wall");
  });

  it("parses @set:view and @set/variant:view without breaking plain punctuation colons", () => {
    expect(parseCastKey("office/night:desk-reverse")).toEqual({ id: "office", variant: "night", view: "desk-reverse" });
    const office = officeCast();

    // Targeted angle sends ONLY that single view plate (role "set-view").
    const usesRev = castOf("Close medium in @office:desk-reverse smiling", [office]);
    expect(usesRev).toHaveLength(1);
    expect(usesRev[0]!.id).toBe("office:desk-reverse");
    expect(usesRev[0]!.view?.asset).toBe("v-reverse");
    expect(picturesGiven(usesRev[0]!, [office])).toEqual(["v-reverse"]);

    const packedRev = packCastPictures(usesRev, { max: 4, strategy: "split-360", cast: [office] });
    expect(packedRev).toHaveLength(1);
    expect(packedRev[0]!.role).toBe("set-view");
    expect(packedRev[0]!.asset).toBe("v-reverse");

    const promptRev = castPrompt("Close medium in @office:desk-reverse smiling", usesRev, packedRev, [office]);
    expect(promptRev).toContain("Home Office");
    expect(promptRev).toContain("Desk reverse (toward door)");
    expect(promptRev).toContain("Image 1 is the setting");

    // Variant + targeted angle resolves the variant's own relit plate.
    const usesNightRev = castOf("Night beat in @office/night:desk-reverse", [office]);
    expect(usesNightRev[0]!.id).toBe("office/night:desk-reverse");
    expect(usesNightRev[0]!.view?.asset).toBe("v-reverse-night");
    expect(usesNightRev[0]!.view?.baseAsset).toBe("v-reverse");

    // Bare @office packs a 1-slot procedural 2x2 room sheet on split-360, and single master plate on split-single.
    const usesBare = castOf("Slow dolly through @office", [office]);
    const packed360 = packCastPictures(usesBare, { max: 4, strategy: "split-360", cast: [office] });
    expect(packed360).toHaveLength(1);
    expect(packed360[0]!.role).toBe("set-sheet");
    expect(packed360[0]!.setSheet?.views.map((v) => v.asset)).toEqual(["v-master", "v-reverse", "v-ots", "v-side"]);

    const packedSingle = packCastPictures(usesBare, { max: 4, strategy: "split-single", cast: [office] });
    expect(packedSingle).toHaveLength(1);
    expect(packedSingle[0]!.role).toBe("place");
    expect(packedSingle[0]!.asset).toBe("v-master");

    // Trailing colon with non-view text is preserved literally in prose.
    const usesColon = castOf("Look at @office: warm afternoon glow", [office]);
    expect(usesColon[0]!.id).toBe("office");
    const promptColon = castPrompt("Look at @office: warm afternoon glow", usesColon, [], [office]);
    expect(promptColon).toContain(": warm afternoon glow");
  });

  it("validates set references, renames @set preserving :view suffixes, and merges variant views", () => {
    const office = officeCast();
    const file = sampleFile(office);
    expect(checkReferences(file)).toEqual([]);

    expect(renameCast(file, "office", "study")).toBe(true);
    const s1 = file.cuts[0]!.shots[0]!.content;
    const s2 = file.cuts[0]!.shots[1]!.content;
    expect(s1.kind === "generated" && s1.prompt).toContain("@study:desk-reverse");
    expect(s1.kind === "generated" && s1.cast).toEqual(["study:desk-reverse"]);
    expect(s2.kind === "generated" && s2.prompt).toContain("@study/night:desk-reverse");

    expect(mergeLook(file, "study/night")).toBe(true);
    const merged = file.cast![0]!;
    expect(merged.variants).toBeUndefined();
    const resolved = resolveSetViews(merged);
    expect(resolved.find((v) => v.id === "desk-reverse")?.asset).toBe("v-reverse-night");
    expect(resolved.find((v) => v.id === "desk-reverse")?.takes).toContain("v-reverse");
    expect(s2.kind === "generated" && s2.prompt).toContain("@study:desk-reverse");
  });

  it("scrubs base-era room prose and spatial zones on redress variants while preserving them on relight variants", () => {
    const office = officeCast();
    office.about = "Depressing 1990s home office with beige CRT monitor and dusty particleboard desk";
    office.views![1]!.about = "Past the bulky beige CRT toward the stained door";
    office.variants!.push({
      id: "modern",
      setMode: "redress",
      about: "Bright modern minimalist home office with oak sit-stand desk and ultrawide monitor",
      views: [
        { id: "master", label: "Master corner", anchor: true, asset: "v-master-modern" },
        { id: "desk-reverse", label: "Desk reverse (toward door)", asset: "v-reverse-modern" },
      ],
    });

    // Redress variant: castPrompt must use modern prose and NOT leak base 90s about, spatial zones, or base view.about.
    const usesModern = castOf("Working happily in @office/modern:desk-reverse", [office]);
    expect(usesModern[0]!.view?.about).toBeUndefined();
    const packedModern = packCastPictures(usesModern, { max: 4, strategy: "split-360", cast: [office] });
    const modernPrompt = castPrompt("Working happily in @office/modern:desk-reverse", usesModern, packedModern, [office]);
    expect(modernPrompt).toContain("Bright modern minimalist home office");
    expect(modernPrompt).not.toContain("Depressing 1990s");
    expect(modernPrompt).not.toContain("bulky beige CRT");
    expect(modernPrompt).not.toContain("surfaces:");

    // Relight variant: keeps base room description + adds lighting variant prose.
    const usesNight = castOf("Working late in @office/night:desk-reverse", [office]);
    expect(usesNight[0]!.view?.about).toBe("Past the bulky beige CRT toward the stained door");
    const packedNight = packCastPictures(usesNight, { max: 4, strategy: "split-360", cast: [office] });
    const nightPrompt = castPrompt("Working late in @office/night:desk-reverse", usesNight, packedNight, [office]);
    expect(nightPrompt).toContain("Depressing 1990s");
    expect(nightPrompt).toContain("warm glowing brass banker's lamp");
  });

  it("injects a set's 3D room stage automatically into kit:Previs blockouts", () => {
    const office = officeCast();
    const file = sampleFile(office);
    const bp = blockoutProject(
      { ...file, formats: file.cuts[0]!.formats },
      "s1",
      { beats: [{ id: "b1", duration: 4, component: "kit:Previs", props: { move: "push-in", place: "office" } }] },
    );
    const beatShot = bp.project.shots[0]!;
    expect(beatShot.content.kind).toBe("coded");
    if (beatShot.content.kind === "coded") {
      expect(beatShot.content.props?.stage).toEqual(office.stage);
    }
  });
});
