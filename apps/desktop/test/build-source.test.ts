import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
// @ts-expect-error a plain script, without types
import { buildSource, hasChanges } from "../scripts/build-source.mjs";

describe("desktop build source", () => {
  it("counts untracked source even if Git normally hides it and ignores generated output", () => {
    const repo = mkdtempSync(join(tmpdir(), "beatsheet-build-test-"));
    try {
      const git = (...args: string[]) => execFileSync("git", args, { cwd: repo });
      git("init", "--quiet");
      git("config", "--local", "status.showUntrackedFiles", "no");
      copyFileSync(new URL("../../../.gitignore", import.meta.url), join(repo, ".git/info/exclude"));
      for (const dir of ["apps/desktop/release/dist", "apps/studio/dist", "apps/studio/src"]) mkdirSync(join(repo, dir), { recursive: true });
      writeFileSync(join(repo, "apps/desktop/release/dist/build.json"), "{}");
      writeFileSync(join(repo, "apps/studio/dist/index.html"), "");
      expect(hasChanges(repo)).toBe(false);
      writeFileSync(join(repo, "apps/studio/src/new-file.ts"), "export const demo = true;");
      expect(hasChanges(repo)).toBe(true);
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  });

  it("requires the same clean commit at both ends of packaging", () => {
    const clean = { commit: "a".repeat(40), uncommitted: false };
    const dirty = { ...clean, uncommitted: true };
    expect(buildSource(clean, clean)).toEqual(clean);
    expect(buildSource(dirty, clean)).toEqual(dirty);
    expect(buildSource(clean, dirty)).toEqual(dirty);
    expect(buildSource(clean, { ...clean, commit: "b".repeat(40) })).toEqual(dirty);
  });
});
