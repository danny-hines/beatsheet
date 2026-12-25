import { describe, expect, it } from "vitest";
import {
  builtinSfxEntry,
  isBuiltinSfx,
  resolveBuiltinSfxId,
  resolveTimeline,
  searchBuiltinSfx,
  SFX_ALIASES,
  SFX_CATALOG,
  SFX_CATEGORIES,
  SFX_MARKERS,
  SFX_SECONDS,
  type Project,
} from "../src/index.ts";

describe("built-in SFX catalog and sync alignment", () => {
  it("bundles 327 CC0 studio sounds + ambient beds with complete metadata and valid legacy aliases", () => {
    expect(SFX_CATALOG.length).toBe(327);
    expect(SFX_CATEGORIES.length).toBe(29);
    for (const [alias, target] of Object.entries(SFX_ALIASES)) {
      expect(isBuiltinSfx(alias)).toBe(true);
      expect(resolveBuiltinSfxId(alias)).toBe(target);
      expect(SFX_SECONDS[alias]).toBeGreaterThan(0);
      expect(SFX_MARKERS[alias]).toBeDefined();
      expect(builtinSfxEntry(alias)?.id).toBe(target);
    }
    expect(isBuiltinSfx("not-a-real-sound")).toBe(false);
    expect(resolveBuiltinSfxId("not-a-real-sound")).toBeUndefined();
  });

  it("searches built-in sounds accurately by query, category, duration, loopability and legacy alias", () => {
    const whooshes = searchBuiltinSfx({ query: "whoosh fast hard", limit: 5 });
    expect(whooshes[0]?.id).toBe("whoosh-fast-hard");

    const beds = searchBuiltinSfx({ loopable: true });
    expect(beds.length).toBe(7);
    expect(beds.every((b) => b.category === "ambience" && b.loopable)).toBe(true);

    const rain = searchBuiltinSfx({ query: "rain" });
    expect(rain.some((r) => r.id === "bed-rain-soft")).toBe(true);

    const aliasHit = searchBuiltinSfx({ query: "shutter" });
    expect(aliasHit[0]?.id).toBe("mechanical-shutter-heavy");

    const shortClicks = searchBuiltinSfx({ category: "interface", maxSeconds: 0.05 });
    expect(shortClicks.length).toBeGreaterThan(5);
    expect(shortClicks.every((c) => c.category === "interface" && c.duration <= 0.05)).toBe(true);
  });

  it("falls back to the closest sounds when none matches every word", () => {
    expect(searchBuiltinSfx({ query: "drawer close open wood", limit: 3 }).map((s) => s.id)).toContain("mechanical-slider-heavy");
    expect(searchBuiltinSfx({ query: "room tone quiet evening ambience", limit: 1 })[0]?.id).toBe("bed-room-tone");
    // A query that does match keeps to the sounds that have every word.
    expect(searchBuiltinSfx({ query: "whoosh fast hard" }).every((s) => /fast/.test(s.id))).toBe(true);
    // One unknown word is still nothing, and filler words alone don't count as a match.
    expect(searchBuiltinSfx({ query: "xylophonist" })).toEqual([]);
    expect(searchBuiltinSfx({ query: "xylophonist with the" })).toEqual([]);
  });

  it("resolves align:'sync' using hand-authored syncAt independently of acoustic peak", () => {
    const p: Project = {
      id: "sfx-sync-test",
      title: "SFX sync test",
      recipe: "film",
      cut: { id: "main", name: "Main" },
      sources: [],
      brief: { goal: "Test" },
      spec: {},
      formats: [{ id: "16x9", label: "Wide", width: 1920, height: 1080, fps: 30 }],
      stages: {
        brief: { status: "done" },
        material: { status: "done" },
        structure: { status: "done" },
        board: { status: "done" },
        assemble: { status: "done" },
        craft: { status: "done" },
        sound: { status: "done" },
        finish: { status: "todo" },
      },
      spine: "shots",
      assets: [],
      tracks: [{ id: "pic", kind: "picture", label: "Picture" }],
      shots: [{ id: "s1", track: "pic", duration: 6, fidelity: "rough", content: { kind: "text", text: "Hi" } }],
      sfx: [
        // keyboard-typing-steady-short has syncAt=0 (action-start) even though acoustic peak is later
        { id: "type-sync", sound: "keyboard-typing-steady-short", at: { kind: "time", t: 2 }, align: "sync" },
        { id: "type-peak", sound: "keyboard-typing-steady-short", at: { kind: "time", t: 2 }, align: "peak" },
        // reverse-whoosh-short-strong has syncAt around 0.34s (sudden stop)
        { id: "rev-sync", sound: "reverse-whoosh-short-strong", at: { kind: "time", t: 3 }, align: "sync" },
      ],
      notes: [],
    };
    const tl = resolveTimeline(p, "16x9");
    expect(tl.diagnostics).toEqual([]);
    const typeSync = tl.sfx.find((x) => x.id === "type-sync")!;
    const typePeak = tl.sfx.find((x) => x.id === "type-peak")!;
    const revSync = tl.sfx.find((x) => x.id === "rev-sync")!;
    expect(typeSync.t).toBeCloseTo(2, 3);
    expect(typePeak.t).toBeLessThan(2);
    expect(revSync.t).toBeCloseTo(3 - (builtinSfxEntry("reverse-whoosh-short-strong")!.syncAt ?? 0), 3);
  });
});
