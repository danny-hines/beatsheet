import { describe, expect, it } from "vitest";
// @ts-expect-error a plain script, without types
import { builtFiles, channelCopy, channelOf, notes, problems } from "../scripts/release-files.mjs";

describe("what a release holds", () => {
  it("tells a released version from a beta, and refuses anything else", () => {
    expect(channelOf("0.2.0")).toBeUndefined();
    expect(channelOf("0.2.0-beta.1")).toBe("beta");
    expect(channelOf("1.0.0-alpha.12")).toBe("alpha");
    for (const bad of ["0.2", "v0.2.0", "0.2.0-beta", "0.2.0-rc.1", "0.2.0-beta.1+mac"]) expect(() => channelOf(bad)).toThrow(/isn't a version/);
  });

  it("names a Mac's files and a PC's as npm run dist makes them", () => {
    expect(builtFiles("0.2.0-beta.1", "darwin", "arm64")).toEqual(["beatsheet-0.2.0-beta.1-arm64.dmg", "beatsheet-0.2.0-beta.1-arm64-mac.zip", "beatsheet-0.2.0-beta.1-arm64-mac.zip.blockmap", "latest-mac.yml"]);
    expect(builtFiles("0.2.0", "win32", "x64")).toEqual(["beatsheet-0.2.0-x64-setup.exe", "beatsheet-0.2.0-x64-setup.exe.blockmap", "latest.yml"]);
    expect(() => builtFiles("0.2.0", "linux", "x64")).toThrow();
  });

  it("gives a beta's update file the channel's name too, and nothing else a second name", () => {
    expect(channelCopy("latest-mac.yml", "beta")).toBe("beta-mac.yml");
    expect(channelCopy("latest.yml", "beta")).toBe("beta.yml");
    expect(channelCopy("latest-mac.yml", undefined)).toBeUndefined();
    expect(channelCopy("beatsheet-0.2.0-beta.1-arm64.dmg", "beta")).toBeUndefined();
  });

  const head = "a".repeat(40);
  const good = { version: "0.2.0", platform: "darwin", arch: "arm64", commit: head, uncommitted: false, signed: true, notarized: true, feed: { provider: "github", owner: "o", repo: "r" } };
  const now = { version: "0.2.0", platform: "darwin", arch: "arm64", head };

  it("passes a signed, notarized build of this version at this commit", () => {
    expect(problems(good, now)).toEqual([]);
    expect(problems({ ...good, platform: "win32", arch: "x64", signed: false, notarized: false }, { ...now, platform: "win32", arch: "x64" })).toEqual([]);
  });

  it("says why any other build can't go out", () => {
    expect(problems({ ...good, version: "0.1.0" }, now)).toEqual([expect.stringContaining("version 0.1.0")]);
    expect(problems({ ...good, commit: "b".repeat(40) }, now)).toEqual([expect.stringContaining("built from bbbbbbb")]);
    expect(problems({ ...good, uncommitted: true }, now)).toEqual([expect.stringContaining("weren't committed")]);
    expect(problems({ ...good, notarized: false }, now)).toEqual([expect.stringContaining("notarized")]);
    expect(problems({ ...good, feed: null }, now)).toEqual([expect.stringContaining("updates")]);
    expect(problems({ ...good, platform: "win32", arch: "x64" }, now)).toHaveLength(1);
  });

  it("says which file is whose, for the computers whose builds are in it, and that a beta is one", () => {
    const both = notes("0.2.0", { mac: true, windows: true });
    expect(both).toContain("beatsheet-0.2.0-arm64.dmg");
    expect(both).toContain("beatsheet-0.2.0-x64-setup.exe");
    expect(both).not.toContain("beta");
    const macOnly = notes("0.2.0-beta.1", { mac: true, windows: false });
    expect(macOnly).toContain("beatsheet-0.2.0-beta.1-arm64.dmg");
    expect(macOnly).not.toContain("setup.exe");
    expect(macOnly).toContain("Get Beta Versions");
  });
});
