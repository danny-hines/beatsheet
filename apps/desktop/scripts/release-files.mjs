// What a release on GitHub holds for one version, worked out apart from release.mjs so it can be tested.

/** A version as this repository writes them: 0.2.0, or 0.2.0-beta.1 for a beta. */
const VERSION = /^\d+\.\d+\.\d+(-(alpha|beta)\.\d+)?$/;

/** The channel a version goes out on: "beta" (or "alpha") for one made before its release, else undefined. */
export function channelOf(version) {
  const match = VERSION.exec(version);
  if (!match) throw new Error(`"${version}" isn't a version this can release: write 0.2.0, or 0.2.0-beta.1 for a beta`);
  return match[2];
}

/**
 * The files `npm run dist` made that a release needs, by name: what people download first, then what installed apps
 * update from. A Mac updates from the zip, a PC from the installer itself.
 */
export function builtFiles(version, platform, arch) {
  if (platform === "darwin") return [`beatsheet-${version}-${arch}.dmg`, `beatsheet-${version}-${arch}-mac.zip`, `beatsheet-${version}-${arch}-mac.zip.blockmap`, "latest-mac.yml"];
  if (platform === "win32") return [`beatsheet-${version}-${arch}-setup.exe`, `beatsheet-${version}-${arch}-setup.exe.blockmap`, "latest.yml"];
  throw new Error(`There's no release for ${platform}`);
}

/**
 * The name an app taking betas asks for first in a beta's release (beta-mac.yml, beta.yml), before it falls back to
 * the usual one. The release carries the same file under both, so nothing depends on the falling back.
 */
export function channelCopy(name, channel) {
  return channel && /^latest(-mac)?\.yml$/.test(name) ? name.replace(/^latest/, channel) : undefined;
}

/** Why a build can't be released, one line each; none when it can. `head` is the commit the checkout is at. */
export function problems(build, { version, platform, arch, head }) {
  const why = [];
  if (build.version !== version) why.push(`it's version ${build.version}, and apps/desktop/package.json says ${version}`);
  if (build.platform !== platform || build.arch !== arch) why.push(`it was made for ${build.platform} ${build.arch}, not ${platform} ${arch}`);
  if (build.commit !== head) why.push(`it was built from ${String(build.commit).slice(0, 7)}, and the checkout is now at ${head.slice(0, 7)}`);
  if (build.uncommitted) why.push("it was built with changes that weren't committed");
  if (build.feed?.provider !== "github") why.push("it doesn't look for updates in a GitHub repository");
  if (platform === "darwin" && !(build.signed && build.notarized)) why.push("it isn't signed with a Developer ID and notarized, so it won't open on anyone else's Mac");
  return why;
}

/**
 * What the release says under its title: which file to install, for each kind of computer whose build is in it
 * (`has.mac`, `has.windows`).
 */
export function notes(version, has) {
  const lines = [
    ...(channelOf(version) ? ["This is a beta: a version to try before it's released. An installed beatsheet only takes it with **Get Beta Versions** ticked in its menu.", ""] : []),
    "**To install**",
    "",
    ...(has.mac ? [`- Mac (Apple Silicon, macOS 14 or later): \`beatsheet-${version}-arm64.dmg\``] : []),
    ...(has.windows ? [`- Windows 11: \`beatsheet-${version}-x64-setup.exe\`. It isn't signed yet, so Windows warns before running it: choose More info, then Run anyway.`] : []),
    "",
    "An installed beatsheet updates itself. The other files are what it updates from, and the sources of the ffmpeg inside the app, which is under the GPL.",
  ];
  return `${lines.join("\n")}\n`;
}
