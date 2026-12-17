// Puts what `npm run dist` made into a draft release on GitHub, where installed apps look for updates.
//
//   npm run release                      this computer's build of the version in apps/desktop/package.json
//   npm run release -- --notes notes.md  with something to say above the list of files (kept by later runs)
//   npm run release -- --dry-run         says what it would do, and touches nothing on GitHub
//   npm run release -- --replace         when the draft was made from an older commit: deletes it and makes it again
//
// A version is released from two computers: the Mac makes the draft (the DMG, the zip apps update from, and the
// sources of the ffmpeg inside), and the PC adds its installer to the same draft. Either can go first. Both have to
// build the same commit, pushed to main; the tag v<version> is made at that commit when the draft is published.
// When the code has moved on since the draft was made, --replace starts the draft again from this computer's build,
// and the other computer builds that commit and adds its own.
//
// It only ever makes or adds to a draft, which nobody sees and no installed app finds. Publishing is a person's step,
// on GitHub or with the command this prints. A published release isn't touched: to change one, release a new version.
//
// Channels. 0.3.0 is a released version, which everyone gets. 0.3.0-beta.1 is a beta: its release is marked a
// pre-release, so GitHub doesn't call it the latest, the site labels its downloads separately, and only apps
// with Get Beta Versions ticked take it (apps/desktop/src/updates.ts).
//
// It uses the `gh` command, signed in as someone who can write to the repository, and refuses a build that isn't the
// one it's about to describe (release-files.mjs): another version, another commit, uncommitted changes, or a Mac app
// that isn't signed and notarized.
import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { builtFiles, channelCopy, channelOf, notes, problems } from "./release-files.mjs";

const desktop = join(dirname(fileURLToPath(import.meta.url)), "..");
const repo = join(desktop, "..", "..");
const out = join(desktop, "release", "dist");
const dryRun = process.argv.includes("--dry-run");
const replace = process.argv.includes("--replace");
const notesArg = process.argv.indexOf("--notes");
const notesFile = notesArg > 0 ? process.argv[notesArg + 1] : undefined;
const MARK = "<!-- files: everything below is written by npm run release -->";

const stop = (message) => {
  console.error(`Can't release: ${message}`);
  process.exit(1);
};
if (notesArg > 0 && (!notesFile || notesFile.startsWith("--"))) stop("Give --notes the path to a Markdown file.");
const git = (...args) => execFileSync("git", args, { cwd: repo }).toString().trim();
// What gh printed, or nothing when its output went straight to the terminal (an upload's progress).
const gh = (args, opts = {}) => execFileSync("gh", args, { cwd: repo, stdio: ["ignore", "pipe", "pipe"], ...opts })?.toString() ?? "";

const { version, updates } = JSON.parse(readFileSync(join(desktop, "package.json"), "utf8"));
let channel;
try {
  channel = channelOf(version);
} catch (err) {
  stop(err.message);
}
if (updates?.provider !== "github") stop('"updates" in apps/desktop/package.json doesn\'t name a GitHub repository.');
const where = `${updates.owner}/${updates.repo}`;
const tag = `v${version}`;
const { platform, arch } = process;

// ---- The build

if (!existsSync(join(out, "build.json"))) stop("there's no build in apps/desktop/release/dist. Run `npm run dist` first.");
const build = JSON.parse(readFileSync(join(out, "build.json"), "utf8"));
const head = git("rev-parse", "HEAD");
const wrong = problems(build, { version, platform, arch, head });
if (wrong.length) stop(`the build in apps/desktop/release/dist isn't one to give out:\n${wrong.map((w) => `  - ${w}`).join("\n")}\nRun \`npm run dist\` again.`);
git("fetch", "--quiet", "origin", "main");
try {
  git("merge-base", "--is-ancestor", head, "origin/main");
} catch {
  stop(`${head.slice(0, 7)} isn't on origin's main yet. Push it first: the release's tag is made at that commit.`);
}

const files = builtFiles(version, platform, arch).map((name) => join(out, name));
for (const file of files) if (!existsSync(file)) stop(`${relative(repo, file)} is missing. Run \`npm run dist\` again.`);

// The ffmpeg inside the app is under the GPL: its sources, exactly as built, go beside it.
const sourcesDir = platform === "darwin" ? join(desktop, "vendor", "sources") : join(desktop, "vendor", `${platform}-${arch}`, "sources");
const sources = build.ownFfmpeg && existsSync(sourcesDir) ? readdirSync(sourcesDir).filter((f) => !f.startsWith(".")).map((f) => join(sourcesDir, f)) : [];
if (build.ownFfmpeg && !sources.length) stop(`the app carries its own ffmpeg, which is under the GPL, and the sources it was built from aren't in ${relative(repo, sourcesDir)}.`);

// A beta's update file goes up under the channel's name as well (channelCopy says why).
const scratch = mkdtempSync(join(tmpdir(), "beatsheet-release-"));
const copies = [];
for (const file of files) {
  const name = channelCopy(basename(file), channel);
  if (!name) continue;
  copyFileSync(file, join(scratch, name));
  copies.push(join(scratch, name));
}
const uploads = [...files, ...copies, ...sources];
const size = (file) => statSync(file).size;
const megabytes = (file) => (size(file) < 1048576 ? `${Math.max(1, Math.round(size(file) / 1024))} KB` : `${Math.round(size(file) / 1048576)} MB`);

// ---- The release as it is on GitHub

let existing;
try {
  existing = JSON.parse(gh(["release", "view", tag, "--repo", where, "--json", "isDraft,isPrerelease,targetCommitish,assets,body,url"]));
} catch (err) {
  const said = String(err.stderr ?? err.message);
  if (err.code === "ENOENT") stop("the `gh` command isn't installed (https://cli.github.com), or isn't on the PATH.");
  if (!/release not found/i.test(said)) stop(`GitHub didn't answer about ${tag}: ${said.trim().split("\n")[0]}`);
}
if (existing && !existing.isDraft) stop(`${tag} is already published (${existing.url}). A published release stays as it is: set a new version in apps/desktop/package.json.`);
const replacing = existing && existing.targetCommitish !== head ? existing : undefined;
if (replacing) {
  if (!replace) stop(`the draft of ${tag} was made from ${existing.targetCommitish.slice(0, 7)}, and this build is from ${head.slice(0, 7)}. Both computers build the same commit. To start the draft again from this build, run \`npm run release -- --replace\`; the other computer then builds ${head.slice(0, 7)} and adds its own.`);
  // The replacement starts with this build's assets. Leave the old draft intact until the
  // upload list and release notes have been prepared successfully.
  existing = undefined;
}
if (existing && existing.isPrerelease !== !!channel) stop(`the draft of ${tag} is ${existing.isPrerelease ? "" : "not "}marked a pre-release, which doesn't fit version ${version}. Delete the draft and run this again.`);
// The two computers' ffmpeg sources may share a name; they have to be the same file then.
for (const file of sources) {
  const there = existing?.assets.find((a) => a.name === basename(file));
  if (there && there.size !== size(file)) stop(`the draft already has a ${there.name} of another size (${there.size} bytes, this one ${size(file)}). Rename this computer's, so both are published.`);
}

console.log(`${existing ? "Adding to the draft of" : "Making a draft of"} ${tag} in ${where} (${channel ? `a ${channel}: a pre-release` : "a released version"}), from ${head.slice(0, 7)}:`);
for (const file of uploads) console.log(`  ${basename(file)}  ${megabytes(file)}`);

// What's said above the list of files stays as someone wrote it, here or on GitHub.
const above = notesFile ? readFileSync(notesFile, "utf8") : existing?.body?.includes(MARK) ? existing.body.slice(0, existing.body.indexOf(MARK)) : "";
// And the list says which computers' builds are in it, counting what's about to go up.
const names = new Set([...(existing?.assets.map((a) => a.name) ?? []), ...uploads.map((file) => basename(file))]);
const has = { mac: [...names].some((n) => n.endsWith(".dmg")) && names.has("latest-mac.yml"), windows: [...names].some((n) => n.endsWith("-setup.exe")) && names.has("latest.yml") };
const body = `${above.trim() ? `${above.trim()}\n\n` : ""}${MARK}\n${notes(version, has)}`;
const bodyFile = join(scratch, "notes.md");
writeFileSync(bodyFile, body);

if (replacing) {
  console.log(`${dryRun ? "Would delete" : "Deleting"} the draft of ${tag} made from ${replacing.targetCommitish.slice(0, 7)} (${replacing.assets.length} files), to make it again from ${head.slice(0, 7)}.`);
  if (!dryRun) gh(["release", "delete", tag, "--repo", where, "--yes"]);
}
if (dryRun) {
  console.log(`\nA dry run: nothing was sent. The release would say:\n\n${body}`);
} else {
  const quiet = { stdio: ["ignore", "inherit", "inherit"] };
  if (existing) {
    gh(["release", "upload", tag, "--repo", where, "--clobber", ...uploads], quiet);
    gh(["release", "edit", tag, "--repo", where, "--notes-file", bodyFile], quiet);
  } else {
    gh(["release", "create", tag, "--repo", where, "--draft", "--title", `beatsheet ${version}`, "--target", head, "--notes-file", bodyFile, ...(channel ? ["--prerelease"] : []), ...uploads], quiet);
  }
  const now = JSON.parse(gh(["release", "view", tag, "--repo", where, "--json", "url"]));
  console.log(`\nThe draft: ${now.url}`);
  console.log(`  Mac: ${has.mac ? "there" : "not yet (run this on the Mac, at the same commit)"}`);
  console.log(`  Windows: ${has.windows ? "there" : "not yet (run this on the PC, at the same commit)"}`);
  console.log(`Nobody sees it until it's published, on that page or with:\n  gh release edit ${tag} --repo ${where} --draft=false`);
  console.log(channel ? "Published, it reaches only the apps with Get Beta Versions ticked." : "Published, every installed app updates to it, and the site's download buttons point at it the next time the site is built (node apps/site/build.mjs).");
}
rmSync(scratch, { recursive: true, force: true });
