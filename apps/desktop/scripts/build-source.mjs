import { execFileSync } from "node:child_process";

// A bundler can import a new file before it's tracked. Include those files even when the user's Git
// settings hide them, while still respecting .gitignore for release output and local media.
export function hasChanges(repo) {
  return execFileSync("git", ["status", "--porcelain", "--untracked-files=normal"], { cwd: repo }).length > 0;
}

export function checkoutState(repo) {
  const commit = execFileSync("git", ["rev-parse", "HEAD"], { cwd: repo, encoding: "utf8" }).trim();
  return { commit, uncommitted: hasChanges(repo) };
}

// Keep the original commit. A dirty tree at either end or a different HEAD makes this a local build.
export function buildSource(start, end) {
  return { commit: start.commit, uncommitted: start.uncommitted || end.uncommitted || start.commit !== end.commit };
}
