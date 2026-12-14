import { describe, expect, it } from "vitest";
import { filterShortcuts, shortcutGroups } from "../src/shortcuts.ts";

const mac = shortcutGroups(false);
const windows = shortcutGroups(true);
const matches = (query: string, groups = mac) => filterShortcuts(groups, query).flatMap((g) => g.rows.map(([, name]) => name));

describe("keyboard shortcut search", () => {
  it("preserves the groups, filters by section or action, and drops empty sections", () => {
    expect(filterShortcuts(mac, "  ")).toBe(mac);
    expect(filterShortcuts(mac, "  pLaYbaCk  ")).toEqual([mac[0]]);
    expect(matches("playback frame")).toHaveLength(1);
    expect(matches("unknown action")).toEqual([]);
  });

  it("finds an individual key without matching the letter in action names", () => {
    expect(matches("S")).toEqual(["Split at the playhead"]);
    expect(matches("5")).toEqual(["Cut to a synced camera angle"]);
    expect(matches("escape")).toEqual(["Clear selection"]);
    expect(matches("←")).toEqual(matches("left"));
  });

  it("accepts platform-specific bindings, glyphs and written modifiers", () => {
    expect(matches("⌘B")).toEqual(["Split at the playhead"]);
    expect(matches("command b")).toEqual(matches("Ctrl+B", windows));
    expect(matches("shift cmd z")).toEqual(["Redo"]);
    expect(matches("ctrl y", windows)).toEqual(["Redo"]);
    expect(matches("option .")).toEqual(["Slip footage one frame"]);
    expect(matches("Alt+.", windows)).toEqual(matches("option ."));
  });
});
