import { describe, expect, it } from "vitest";
import { betaMenu, followsBeta, isBeta, updateMenu } from "../src/update-menu.ts";

describe("the menu item for updates", () => {
  it("isn't there in an app that doesn't look for updates", () => {
    expect(updateMenu({ kind: "off" })).toBeUndefined();
  });

  it("offers to check when there's nothing going on, after finding none, and after a look that failed", () => {
    for (const state of [{ kind: "idle" }, { kind: "current" }, { kind: "failed", why: "offline" }] as const) expect(updateMenu(state)).toEqual({ label: "Check for Updates…", enabled: true });
  });

  it("says what it's doing while it looks and while it fetches, and can't be chosen then", () => {
    expect(updateMenu({ kind: "checking" })).toEqual({ label: "Checking for Updates…", enabled: false });
    expect(updateMenu({ kind: "fetching", version: "0.2.0", percent: 41.6 })).toEqual({ label: "Downloading beatsheet 0.2.0… 42%", enabled: false });
  });

  it("becomes the way to restart once an update is ready", () => {
    expect(updateMenu({ kind: "ready", version: "0.2.0" })).toEqual({ label: "Restart to Update to 0.2.0…", enabled: true });
  });
});

describe("beta versions", () => {
  it("knows a beta from a released version", () => {
    expect(isBeta("0.2.0-beta.1")).toBe(true);
    expect(isBeta("0.2.0")).toBe(false);
    expect(isBeta("1.10.3")).toBe(false);
  });

  it("come to whoever installed one, until they say otherwise", () => {
    expect(followsBeta(undefined, "0.2.0-beta.1")).toBe(true);
    expect(followsBeta(undefined, "0.2.0")).toBe(false);
    expect(followsBeta(false, "0.2.0-beta.1")).toBe(false);
    expect(followsBeta(true, "0.2.0")).toBe(true);
  });

  it("have a tick in the menu of an app that looks for updates, which holds still while one is on its way", () => {
    expect(betaMenu({ kind: "off" }, true)).toBeUndefined();
    expect(betaMenu({ kind: "idle" }, false)).toEqual({ label: "Get Beta Versions", type: "checkbox", checked: false, enabled: true });
    expect(betaMenu({ kind: "ready", version: "0.2.0" }, true)).toEqual({ label: "Get Beta Versions", type: "checkbox", checked: true, enabled: true });
    expect(betaMenu({ kind: "checking" }, true)?.enabled).toBe(false);
    expect(betaMenu({ kind: "fetching", version: "0.2.0", percent: 3 }, true)?.enabled).toBe(false);
  });
});
