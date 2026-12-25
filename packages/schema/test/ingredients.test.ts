import { existsSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { builtinSfxEntry, CASES, INGREDIENTS, motionProfile, OVERLAPS, sampleFrames, searchCases, searchIngredients, TRANSITION_KINDS, transitionOverlap, VIBES } from "../src/index.ts";

const root = join(import.meta.dirname, "../../..");

describe("ingredients", () => {
  it("describes every transition, once", () => {
    expect(INGREDIENTS.filter((x) => x.kind === "transition").map((x) => x.id).sort()).toEqual([...TRANSITION_KINDS].sort());
    expect(new Set(INGREDIENTS.map((x) => x.id)).size).toBe(INGREDIENTS.length);
  });
  it("names only sounds that exist, and says what each piece is and isn't for", () => {
    for (const x of INGREDIENTS) {
      for (const s of x.sounds ?? []) expect(builtinSfxEntry(s.sound), `${x.id}: ${s.sound}`).toBeDefined();
      expect(x.useFor.length, x.id).toBeGreaterThan(0);
      expect(x.avoidFor.length, x.id).toBeGreaterThan(0);
    }
  });
  it("has vibes made of real pieces, with their guides", () => {
    const ids = new Set(INGREDIENTS.map((x) => x.id));
    for (const v of VIBES) {
      expect(v.pieces.filter((p) => !ids.has(p))).toEqual([]);
      expect(existsSync(join(root, v.guide)), v.guide).toBe(true);
    }
  });
  it("has cases that are written up, belong to a vibe and can be found by the problem they help with", () => {
    for (const c of CASES) {
      expect(existsSync(join(root, c.file)), c.file).toBe(true);
      expect(VIBES.some((v) => v.id === c.vibe), c.id).toBe(true);
    }
    expect(new Set(CASES.map((c) => c.vibe))).toEqual(new Set(VIBES.map((v) => v.id)));
    expect(searchCases({ query: "slideshow" })[0]!.id).toBe("backwards-wheel");
    expect(searchCases({ query: "generic music" })[0]!.id).toBe("beatsheet-demo");
    expect(searchCases({ query: "exploded view" })[0]!.id).toBe("muse-cam-short");
    expect(searchCases({ query: "opening credits" })[0]!.id).toBe("depth-chart");
    expect(searchCases({ query: "crisp 3d" })[0]!.id).toBe("depth-chart");
    expect(searchCases({ query: "slow dark credits for a submarine documentary" })[0]!.id).toBe("depth-chart");
    expect(searchCases({ query: "water ripple" })[0]!.id).toBe("depth-chart");
    expect(searchCases({ query: "stops too abruptly" })[0]!.id).toBe("depth-chart");
    expect(searchCases({ query: "kinetic type" })[0]!.id).toBe("one-long-sentence");
    expect(searchCases({ query: "blender assembly" })[0]!.id).toBe("continue");
    expect(searchCases({ query: "physical product nobody recognises" })[0]!.id).toBe("continue");
    expect(searchCases({ query: "statistics" })[0]!.id).toBe("one-in-a-hundred");
    expect(searchCases({ query: "survey chart with percentages" })[0]!.id).toBe("one-in-a-hundred");
    expect(searchCases({ query: "travel route on a map" })[0]!.id).toBe("slow-train");
    expect(searchCases({ query: "model looks like basic shapes" })[0]!.id).toBe("slow-train");
    expect(searchCases({ vibe: "product-demo", query: "slideshow" })).toEqual([]);
  });
  it("finds a piece by what the moment needs, and keeps a vibe to its own", () => {
    expect(searchIngredients({ query: "next feature" })[0]!.id).toBe("push");
    expect(searchIngredients({ query: "device screen", kind: "transition" })[0]!.id).toBe("expand");
    expect(searchIngredients({ vibe: "product-demo" }).some((x) => x.id === "glitch" || x.id === "slam")).toBe(false);
    expect(searchIngredients({ query: "glitch", vibe: "product-demo" })).toEqual([]);
    expect(searchIngredients({ query: "match cut", vibe: "social-short" })[0]!.id).toBe("move-anchor");
    expect(searchIngredients({ vibe: "social-short" }).some((x) => x.id === "whip" || x.id === "type-focus")).toBe(false);
    expect(searchIngredients({ query: "camera diagram", vibe: "explainer" })[0]!.id).toBe("move-one-shot");
    expect(searchIngredients({ query: "credits", vibe: "title-sequence" })[0]!.id).toBe("type-in-world");
  });
});

describe("transitions that keep the shot before", () => {
  it("overlaps by its own default or what the shot says, and not at all for a one-sided entrance", () => {
    for (const [kind, seconds] of Object.entries(OVERLAPS)) expect(transitionOverlap({ transition: { kind } })).toBe(seconds);
    expect(transitionOverlap({ transition: { kind: "push", duration: 1.2 } })).toBe(1.2);
    expect(transitionOverlap({ transition: { kind: "pop" } })).toBe(0);
    expect(transitionOverlap({ transition: { kind: "toString" } })).toBe(0);
    expect(transitionOverlap(undefined)).toBe(0);
  });
});

describe("motion strips", () => {
  it("samples whole frames inside the cut, in order, without repeats", () => {
    const f = sampleFrames(0.9, 1.5, 30, 40, 18);
    expect(f).toEqual([...new Set(f)].sort((a, b) => a - b));
    expect(f.every((x) => Number.isInteger(x) && x >= 0 && x < 40)).toBe(true);
  });
  it("tells an eased move from a jump", () => {
    const times = Array.from({ length: 11 }, (_, i) => i * 0.1);
    const eased = motionProfile(times, [0.01, 0.03, 0.07, 0.1, 0.08, 0.05, 0.03, 0.02, 0.01, 0.005]);
    const jump = motionProfile(times, [0, 0, 0, 0, 0.3, 0, 0, 0, 0, 0]);
    expect(eased.notes.join()).not.toMatch(/jump/i);
    expect(jump.notes.join()).toMatch(/jump/i);
  });
});
