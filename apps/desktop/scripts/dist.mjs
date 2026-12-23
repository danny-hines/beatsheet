// Makes the app people install: on a Mac apps/desktop/release/dist/beatsheet-<version>-<arch>.dmg (and a .zip of the
// app, for updates), on Windows beatsheet-<version>-<arch>-setup.exe (an installer for one person's account, which is
// also what updates come as). Unlike the personal build (make-app.mjs), it runs without this folder: everything it
// needs is inside it.
//
//   npm run dist             the DMG and the zip, or the installer
//   npm run dist -- --dir    just the app, in release/dist/mac-<arch>/ or win-unpacked/ (quicker, for trying it)
//
// What goes in (release/stage, laid out like the repository so the engine finds things where it always has):
//   - the build (apps/desktop/dist: the main process, the MCP server, the video bundle, the programs it carries) and
//     the built studio;
//   - what the engine reads as it runs (its helpers' sources, workers, sounds, workflows, the examples) and what it
//     puts in the person's workspace (the instructions, the recipes, the files they point at);
//   - the packages the built code loads at run time, with everything they depend on, copied from node_modules as
//     installed, so the app runs exactly what the checkout was tested with.
// The staged folder becomes Contents/Resources/beatsheet (resources\beatsheet on Windows). Electron's own app folder
// holds only a loader for it.
//
// Signing. With a Developer ID Application certificate in the keychain the app is signed for the hardened runtime
// (build/entitlements.mac.plist) and notarized with the notarytool profile named by BEATSHEET_NOTARY_PROFILE
// ("beatsheet-notary" unless set; make it once with `xcrun notarytool store-credentials beatsheet-notary`), and so is
// the DMG; --no-notarize signs without sending anything to Apple, for trying things. The
// certificate and the credentials stay in the keychain: this script never sees them. Without a certificate the app is
// signed for this Mac only, and says so: it's for trying the packaging, not for giving to anyone.
//
// Updates. The installed app looks for newer versions where "updates" in apps/desktop/package.json says: an
// electron-builder publish entry, such as { "provider": "github", "owner": "…", "repo": "…" } for a public
// repository's releases, or { "provider": "generic", "url": "https://…/" } for a folder on a web server
// (BEATSHEET_UPDATE_URL names such a folder for one build, for trying it). With one set, this also writes
// latest-mac.yml beside the zip: put the three (the yml, the zip and its blockmap) where the entry points, with the
// DMG for people to download (for GitHub, a release tagged v<version>: `npm run release` puts them in a draft of one).
// Nothing is uploaded from here. With none set, the app doesn't look for updates. On Windows the three are latest.yml,
// the installer and its blockmap. A beta version (0.3.0-beta.1) is built the same way, with the same file names;
// what makes it a beta for the apps that look is that its release is marked a pre-release (updates.ts).
// It also writes build.json, saying what was built and from which commit, which `npm run release` goes by.
//
// Windows. The installer isn't signed yet: Windows says it's from an unknown publisher, and SmartScreen warns before
// it runs. The app carries its C# helpers ready-made (build.mjs). It carries ffmpeg only when one has been put in
// apps/desktop/vendor/win32-<arch>/ (ffmpeg.exe, ffprobe.exe and FFMPEG.txt, saying what they were built from);
// without it the app uses the ffmpeg on the PATH and says how to get one when there's none.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { build as packageApp, Platform } from "electron-builder";
import { buildSource, checkoutState } from "./build-source.mjs";
import { writeIcns, writeIco } from "./icon.mjs";

const MAC = process.platform === "darwin";
const WINDOWS = process.platform === "win32";
if (!MAC && !WINDOWS) {
  console.error("npm run dist makes the Mac app and the Windows installer. There's no Linux build yet.");
  process.exit(1);
}

const desktop = join(dirname(fileURLToPath(import.meta.url)), "..");
const repo = join(desktop, "..", "..");
const started = checkoutState(repo);
if (started.uncommitted) console.log("Uncommitted changes or untracked files found. This build is for local testing only.");
const release = join(desktop, "release");
const stage = join(release, "stage");
const out = join(release, "dist");
const arch = process.arch; // arm64, or x64 on an Intel Mac or a PC
const dirOnly = process.argv.includes("--dir");
const exe = WINDOWS ? ".exe" : "";
// npm is npm.cmd on Windows, which only a shell can start, and a shell takes one line (these have nothing to quote).
const run = (cmd, args, opts = {}) => (WINDOWS && cmd === "npm" ? execFileSync([cmd, ...args].join(" "), { cwd: repo, stdio: "inherit", shell: true, ...opts }) : execFileSync(cmd, args, { cwd: repo, stdio: "inherit", ...opts }));
const { version, description, updates } = JSON.parse(readFileSync(join(desktop, "package.json"), "utf8"));
const feed = process.env.BEATSHEET_UPDATE_URL ? { provider: "generic", url: process.env.BEATSHEET_UPDATE_URL } : (updates ?? null);

// The oldest macOS it runs on, set by the Swift helpers (SWIFT_TARGET) and matched by the ffmpeg build.
const { SWIFT_TARGET } = await import("../../../packages/engine/src/native.ts");
const { REFERENCE } = await import("../../../packages/engine/src/workspace.ts");
const MACOS_MIN = /macos([\d.]+)$/.exec(SWIFT_TARGET)[1];

// ---- The build

const ownFfmpeg = existsSync(join(desktop, "vendor", `${process.platform}-${arch}`, `ffmpeg${exe}`));
if (MAC && !ownFfmpeg) {
  console.error("The app carries its own ffmpeg, and it hasn't been built yet. Run scripts/build-ffmpeg.sh (about ten minutes, once), then this again.");
  process.exit(1);
}
if (WINDOWS && !ownFfmpeg) console.log(`  Note: no ffmpeg in apps/desktop/vendor/win32-${arch}/, so this app uses the one on the PATH (and asks for one when there's none).`);
console.log("Building the studio and the app's own pieces…");
run("npm", ["run", "build", "-w", "@beatsheet/studio"]);
run(process.execPath, [join(desktop, "scripts", "build.mjs")]);
for (const need of ["main.cjs", "preload.cjs", "mcp.mjs", "video/index.html", ...(ownFfmpeg ? [`bin/ffmpeg${exe}`, `bin/ffprobe${exe}`] : [])]) {
  if (!existsSync(join(desktop, "dist", need))) throw new Error(`The build is missing apps/desktop/dist/${need}`);
}
const helpers = readdirSync(join(desktop, "dist", "bin"));
if (MAC && !helpers.some((f) => f.startsWith("beatsheet-vision-"))) throw new Error("The Swift helpers weren't built (they need Xcode's command line tools)");
for (const name of WINDOWS ? ["credentials", "speech"] : []) {
  if (!helpers.some((f) => f.startsWith(`beatsheet-${name}-`) && f.endsWith(".exe"))) throw new Error(`The ${name} helper wasn't built (build.mjs says why)`);
}

// ---- Staging

console.log("Gathering what the app carries…");
rmSync(stage, { recursive: true, force: true });
mkdirSync(stage, { recursive: true });

/**
 * Copies something this build made (a folder outside git) to the same place in the staged folder. Source maps stay
 * behind, except the video bundle's: Remotion opens them when it renders.
 */
const carryBuilt = (path) => {
  mkdirSync(dirname(join(stage, path)), { recursive: true });
  const video = join(repo, "apps", "desktop", "dist", "video") + sep;
  cpSync(join(repo, path), join(stage, path), { recursive: true, filter: (src) => (!src.endsWith(".map") || src.startsWith(video)) && !src.endsWith(".DS_Store") });
};
/**
 * Copies a file or folder of the repository to the same place in the staged folder: the files git tracks, as they are
 * here now. What merely sits in the folder (an example's previews and renders, a stray download) doesn't ship.
 */
const carry = (path) => {
  const files = execFileSync("git", ["ls-files", "-z", "--", path], { cwd: repo }).toString().split("\0").filter(Boolean);
  if (!files.length) throw new Error(`Nothing under ${path} is tracked by git`);
  for (const file of files) {
    mkdirSync(dirname(join(stage, file)), { recursive: true });
    cpSync(join(repo, file), join(stage, file));
  }
};

carryBuilt("apps/desktop/dist");
carryBuilt("apps/studio/dist");
for (const dir of ["native", "py", "sfx", "comfy", "show-kits"]) carry(`packages/engine/${dir}`);
carry("examples");
// What the workspace is given (workspace.ts): the instructions, the recipes, and the files they point at.
carry("LICENSE");
carry("CLAUDE.md");
carry(".agents/skills");
for (const path of REFERENCE) carry(path);

/**
 * The packages the built code loads as it runs (what the bundles leave outside: see build.mjs), plus the two it runs
 * or reads without importing: three, which scenes' imports are bundled from, and Chrome DevTools MCP. @remotion/bundler
 * stays behind: the video is bundled already.
 */
const RUNTIME_PACKAGES = ["sharp", "@remotion/renderer", "esbuild", "zod", "@modelcontextprotocol/sdk", "electron-updater", "three", "chrome-devtools-mcp"];

/** Where Node would find `name` from `from`: the nearest node_modules holding it. */
function installed(name, from) {
  for (let dir = from; ; dir = dirname(dir)) {
    const candidate = join(dir, "node_modules", name);
    if (existsSync(join(candidate, "package.json"))) return realpathSync(candidate);
    if (dir === repo || dir === dirname(dir)) return undefined;
  }
}

/** Every package `names` need at run time, as folders under the repository's node_modules. */
function withDependencies(names) {
  const found = new Set();
  const visit = (name, from, required) => {
    const dir = installed(name, from);
    if (!dir) {
      // Packages for other kinds of computer, and optional peers nobody installed, aren't there and aren't needed.
      if (required) throw new Error(`${name} (needed by ${relative(repo, from)}) isn't installed`);
      return;
    }
    if (found.has(dir)) return;
    if (!dir.startsWith(join(repo, "node_modules") + sep)) throw new Error(`${name} isn't under node_modules (${dir}); it can't be staged where Node would look for it`);
    found.add(dir);
    const pkg = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
    for (const dep of Object.keys(pkg.dependencies ?? {})) visit(dep, dir, true);
    for (const dep of Object.keys(pkg.optionalDependencies ?? {})) visit(dep, dir, false);
    // A peer is the package's to use but someone else's to install (remotion's React); ones marked optional are skipped.
    for (const dep of Object.keys(pkg.peerDependencies ?? {})) if (!pkg.peerDependenciesMeta?.[dep]?.optional) visit(dep, dir, false);
  };
  for (const name of names) visit(name, repo, true);
  return [...found].sort();
}

const packages = withDependencies(RUNTIME_PACKAGES);
for (const dir of packages) {
  // Each package's own files; the packages nested inside it are in the list themselves when they're needed.
  cpSync(dir, join(stage, relative(repo, dir)), { recursive: true, filter: (src) => !src.endsWith(".map") && !src.endsWith(".DS_Store") && !relative(dir, src).split(sep).includes("node_modules") });
}

/**
 * Points programs that name their libraries bare ("libavcodec.dylib", as Remotion's ffmpeg does) at the copy beside
 * them (@loader_path). Bare names only resolve through DYLD_LIBRARY_PATH, which the hardened runtime of a signed app
 * ignores: the program would stop before it starts. Done in the staged copy, before anything is signed.
 */
function loadFromBeside(root) {
  let changed = 0;
  for (const entry of readdirSync(root, { withFileTypes: true, recursive: true })) {
    if (!entry.isFile()) continue;
    const file = join(entry.parentPath, entry.name);
    const program = /\.(dylib|node)$/.test(entry.name) || (!entry.name.includes(".") && (statSync(file).mode & 0o111) !== 0);
    if (!program) continue;
    let libraries;
    try {
      libraries = execFileSync("otool", ["-L", file], { stdio: ["ignore", "pipe", "ignore"] }).toString().split("\n").slice(1).map((line) => line.trim().split(" ")[0]);
    } catch {
      continue; // a script, not a program
    }
    const beside = [...new Set(libraries)].filter((name) => name && !name.includes("/") && name !== entry.name && existsSync(join(entry.parentPath, name)));
    if (!beside.length) continue;
    execFileSync("install_name_tool", [...beside.flatMap((name) => ["-change", name, `@loader_path/${name}`]), file], { stdio: "ignore" });
    changed++;
  }
  return changed;
}
const pointed = MAC ? loadFromBeside(join(stage, "node_modules")) : 0;
if (pointed) console.log(`  ${pointed} programs pointed at the libraries beside them`);

writeFileSync(join(stage, "package.json"), `${JSON.stringify({ name: "beatsheet", version, private: true, license: "MIT", description }, null, 2)}\n`);
const megabytes = (dir) => Math.round(readdirSync(dir, { withFileTypes: true, recursive: true }).reduce((n, e) => (e.isFile() ? n + statSync(join(e.parentPath, e.name)).size : n), 0) / 1048576);
console.log(`  ${packages.length} packages, ${megabytes(stage)} MB in all`);
if (WINDOWS) {
  // Windows stops at 260 characters unless long paths are switched on; the app goes under AppData\Local\Programs.
  const longest = readdirSync(stage, { withFileTypes: true, recursive: true }).reduce((max, e) => Math.max(max, relative(stage, join(e.parentPath, e.name)).length), 0);
  const room = 260 - "C:\\Users\\a-twenty-letter-name\\AppData\\Local\\Programs\\beatsheet\\resources\\beatsheet\\".length;
  if (longest > room) throw new Error(`A staged file's path is ${longest} characters, more than the ${room} that fit under where the app is installed`);
}

// ---- Packaging

// Electron's own app folder: a name, a version and a loader for the real thing, which sits beside it in Resources.
const shell = join(release, "shell");
rmSync(shell, { recursive: true, force: true });
mkdirSync(shell, { recursive: true });
// Windows shows the description as what the installer is, and the author as whose it is (Electron's own otherwise).
writeFileSync(join(shell, "package.json"), `${JSON.stringify({ name: "beatsheet", productName: "beatsheet", version, description: WINDOWS ? "beatsheet" : description, ...(WINDOWS ? { author: "beatsheet" } : {}), main: "index.js" }, null, 2)}\n`);
writeFileSync(join(shell, "index.js"), `require(require("node:path").join(process.resourcesPath, "beatsheet", "apps", "desktop", "dist", "main.cjs"));\n`);
const icon = join(release, MAC ? "beatsheet.icns" : "beatsheet.ico");
await (MAC ? writeIcns(icon) : writeIco(icon));

const identities = MAC ? execFileSync("security", ["find-identity", "-v", "-p", "codesigning"]).toString() : "";
const identity = /"(Developer ID Application: [^"]+)"/.exec(identities)?.[1];
const signed = !!identity;
const notarize = signed && !process.argv.includes("--no-notarize");
if (notarize) process.env.APPLE_KEYCHAIN_PROFILE ??= process.env.BEATSHEET_NOTARY_PROFILE ?? "beatsheet-notary";
console.log(
  WINDOWS
    ? "Not signing: there's no Windows certificate yet. Windows will say the installer is from an unknown publisher."
    : signed
      ? `Signing with the Developer ID certificate in the keychain${notarize ? `, and notarizing with the "${process.env.APPLE_KEYCHAIN_PROFILE}" profile` : " (not notarizing)"}.`
      : "No Developer ID Application certificate in the keychain: signing for this Mac only. This build is for trying the packaging; it won't open on another Mac.",
);

rmSync(out, { recursive: true, force: true });
const electronVersion = JSON.parse(readFileSync(join(repo, "node_modules", "electron", "package.json"), "utf8")).version;
await packageApp({
  targets: (MAC ? Platform.MAC : Platform.WINDOWS).createTarget(),
  // Where the app looks for updates is written into it; putting the files there is someone's own step.
  publish: "never",
  config: {
    appId: "dev.beatsheet.studio",
    productName: "beatsheet",
    directories: { app: shell, output: out, buildResources: join(desktop, "build") },
    // The Electron already installed and tested here, not one fetched for the occasion.
    electronDist: join(repo, "node_modules", "electron", "dist"),
    electronVersion,
    // Nothing to compile: every package comes ready-made from node_modules.
    npmRebuild: false,
    nodeGypRebuild: false,
    publish: feed,
    // The file an installed app reads is latest-mac.yml (latest.yml) for a beta too. Named after the channel, the
    // channel would also be written into the app, and a beta that stopped taking betas would look for a file that
    // released versions don't have.
    detectUpdateChannel: false,
    // With a certificate, an app that came out unsigned is a failure, not a warning.
    forceCodeSigning: signed,
    // Electron runs as Node for beatsheet's MCP server (agent/cli.ts), so that switch stays as Electron ships it: on.
    // The staged folder goes in before signing, exactly as staged.
    afterPack: (context) => {
      const resources = MAC ? join(context.appOutDir, `${context.packager.appInfo.productFilename}.app`, "Contents", "Resources") : join(context.appOutDir, "resources");
      cpSync(stage, join(resources, "beatsheet"), { recursive: true, verbatimSymlinks: true });
      // Electron's own welcome app, which a copy of the installed Electron brings along; app.asar is what runs.
      rmSync(join(resources, "default_app.asar"), { force: true });
    },
    mac: {
      target: dirOnly ? [{ target: "dir", arch: [arch] }] : [{ target: "dmg", arch: [arch] }, { target: "zip", arch: [arch] }],
      category: "public.app-category.video",
      icon,
      minimumSystemVersion: MACOS_MIN,
      extendInfo: {
        // What macOS says when beatsheet first asks for the camera or microphone (recording, cloning your voice).
        NSCameraUsageDescription: "beatsheet records from your camera when you choose Record → Camera.",
        NSMicrophoneUsageDescription: "beatsheet records your voice for voiceovers and screen recordings, and to clone your voice for narration.",
      },
      // Programs are signed one by one (ffmpeg, the helpers, the packages' own); the pictures, sounds and fonts beside
      // them are covered by the app's seal and don't need signatures of their own.
      signIgnore: ["/Contents/Resources/beatsheet/.*\\.(?!node$|dylib$)[A-Za-z0-9_-]+$"],
      ...(signed
        ? { hardenedRuntime: true, gatekeeperAssess: false, entitlements: join(desktop, "build", "entitlements.mac.plist"), entitlementsInherit: join(desktop, "build", "entitlements.mac.plist"), notarize }
        : { identity: "-", hardenedRuntime: false, notarize: false }),
    },
    dmg: { title: `beatsheet ${version}` },
    win: {
      target: [{ target: dirOnly ? "dir" : "nsis", arch: [arch] }],
      icon,
    },
    // Installed for the person who runs it, in their own AppData, with no questions: no administrator needed, and an
    // update can go in the same way. Their projects and settings stay when it's uninstalled.
    nsis: { oneClick: true, perMachine: false, artifactName: "beatsheet-${version}-${arch}-setup.${ext}", shortcutName: "beatsheet", uninstallDisplayName: "beatsheet", deleteAppDataOnUninstall: false },
  },
});

// ---- Checking what was made

const app = MAC ? join(out, `mac${arch === "x64" ? "" : `-${arch}`}`, "beatsheet.app") : join(out, `win${arch === "x64" ? "" : `-${arch}`}-unpacked`);
if (!existsSync(MAC ? app : join(app, "beatsheet.exe"))) throw new Error(`The app isn't where it was expected: ${app}`);
const inside = MAC ? join(app, "Contents", "Resources", "beatsheet") : join(app, "resources", "beatsheet");
for (const need of ["LICENSE", "apps/desktop/dist/main.cjs", "apps/desktop/dist/video/bundle.js.map", ...(ownFfmpeg ? [`apps/desktop/dist/bin/ffmpeg${exe}`] : []), "apps/studio/dist/index.html", ".agents/skills/montage/SKILL.md", "node_modules/three/examples/jsm", "node_modules/sharp/package.json", "packages/engine/sfx"]) {
  if (!existsSync(join(inside, need))) throw new Error(`The packaged app is missing ${need}`);
}
if (MAC) run("codesign", ["--verify", "--deep", "--strict", app]);
// Remotion's ffmpeg starts with nothing in the environment to tell it where its libraries are, as it has to in a
// signed app (loadFromBeside). On Windows its libraries are found beside it; SystemRoot is the least a program needs.
for (const program of ["ffmpeg", "ffprobe"]) {
  if (MAC) run(join(inside, "node_modules", "@remotion", `compositor-darwin-${arch}`, program), ["-version"], { env: {}, cwd: "/", stdio: "ignore" });
  else run(join(inside, "node_modules", "@remotion", `compositor-win32-${arch}-msvc`, `${program}.exe`), ["-version"], { env: { SystemRoot: process.env.SystemRoot }, cwd: app, stdio: "ignore" });
}
if (notarize) {
  // As Gatekeeper will judge it on someone else's Mac (one that isn't notarized, it turns away).
  run("spctl", ["--assess", "--type", "execute", "--verbose=2", app]);
  run("xcrun", ["stapler", "validate", app]);
}

// The disk image is what people download, so it's signed, notarized and stapled as well: it opens without a word
// from macOS, with or without a connection. That changes the file, so what latest-mac.yml says of it is brought up
// to date; its blockmap, which described the file as it was and which nothing reads (a Mac updates from the zip),
// goes.
if (signed && !dirOnly) {
  const fingerprint = (file) => createHash("sha512").update(readFileSync(file)).digest("base64");
  for (const name of readdirSync(out).filter((f) => f.endsWith(".dmg"))) {
    const dmg = join(out, name);
    const before = { sha512: fingerprint(dmg), size: statSync(dmg).size };
    run("codesign", ["--force", "--timestamp", "--sign", identity, dmg]);
    if (notarize) {
      console.log(`Notarizing ${name}…`);
      run("xcrun", ["notarytool", "submit", dmg, "--keychain-profile", process.env.APPLE_KEYCHAIN_PROFILE, "--wait"]);
      run("xcrun", ["stapler", "staple", dmg]);
      run("spctl", ["--assess", "--type", "open", "--context", "context:primary-signature", "--verbose=2", dmg]);
    }
    rmSync(`${dmg}.blockmap`, { force: true });
    const yml = join(out, "latest-mac.yml");
    if (existsSync(yml)) {
      const text = readFileSync(yml, "utf8");
      const entry = `sha512: ${before.sha512}\n    size: ${before.size}`;
      if (!text.includes(entry)) throw new Error(`latest-mac.yml doesn't describe ${name} as it was built; it can't be brought up to date`);
      writeFileSync(yml, text.replace(entry, `sha512: ${fingerprint(dmg)}\n    size: ${statSync(dmg).size}`));
    }
  }
}
// What `npm run release` checks before anything goes to GitHub: which version and commit this is, and how it's signed.
if (!dirOnly) {
  const source = buildSource(started, checkoutState(repo));
  if (source.uncommitted && !started.uncommitted) console.warn("The checkout changed during packaging. This build is for local testing only.");
  writeFileSync(join(out, "build.json"), `${JSON.stringify({ version, platform: process.platform, arch, ...source, signed, notarized: notarize, ownFfmpeg, feed }, null, 2)}\n`);
}
console.log(`\nMade ${relative(repo, app)} (${megabytes(app)} MB)`);
if (!dirOnly) for (const f of readdirSync(out).filter((f) => /\.(dmg|zip|exe)$/.test(f))) console.log(`     ${relative(repo, join(out, f))} (${Math.round(statSync(join(out, f)).size / 1048576)} MB)`);
console.log(feed ? `Looks for updates at ${feed.url ?? `${feed.provider}: ${feed.owner}/${feed.repo}`}${signed || WINDOWS ? "" : " (an update only goes in when the app is signed with a Developer ID)"}.` : "Doesn't look for updates: no \"updates\" entry in apps/desktop/package.json.");
if (MAC && !signed) console.log("Signed for this Mac only: not something to give to anyone.");
if (WINDOWS) console.log("Not signed: fine for trying it, and Windows will warn anyone else who opens it.");
