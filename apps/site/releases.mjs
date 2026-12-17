import { builtFiles, channelOf } from "../desktop/scripts/release-files.mjs";

/** Only offer the actual installer for this version, never an updater, a draft, or an alpha. */
function installer(release, repoUrl) {
  if (!release || release.draft || !release.published_at || !Array.isArray(release.assets)) return;
  const version = String(release.tag_name).replace(/^v/, "");
  let channel;
  try {
    channel = channelOf(version);
  } catch {
    return; // Unrelated tag.
  }
  const beta = channel === "beta";
  if (channel === "alpha" || beta !== release.prerelease) return;
  const file = (name) => {
    const url = `${repoUrl}/releases/download/${release.tag_name}/${name}`;
    return release.assets.some((a) => a?.name === name && a.state === "uploaded" && a.browser_download_url === url) ? url : undefined;
  };
  const mac = file(builtFiles(version, "darwin", "arm64")[0]);
  const windows = file(builtFiles(version, "win32", "x64")[0]);
  if (mac || windows) return { version, beta, page: `${repoUrl}/releases/tag/${release.tag_name}`, mac, windows };
}

// /latest names GitHub's stable release. The public list also includes betas, even before the first stable.
export async function siteReleases({ owner, repo }, offline = process.env.SITE_OFFLINE) {
  if (offline) return {};
  const read = async (suffix) => {
    try {
      const res = await fetch(`https://api.github.com/repos/${owner}/${repo}/releases${suffix}`, {
        headers: { accept: "application/vnd.github+json", "user-agent": "site-build" },
        signal: AbortSignal.timeout(8000),
      });
      if (res.ok) return await res.json();
    } catch {
      // One failed lookup shouldn't hide the other one's installers or break the static build.
    }
  };
  const [latest, list] = await Promise.all([read("/latest"), read("?per_page=100")]);
  const pick = (r) => installer(r, `https://github.com/${owner}/${repo}`);
  const compare = new Intl.Collator("en", { numeric: true }).compare;
  const recent = (Array.isArray(list) ? list : []).map(pick).filter(Boolean).sort((a, b) => compare(b.version, a.version));
  const current = pick(latest);
  const stable = current && !current.beta ? current : recent.find((r) => !r.beta);
  const beta = recent.find((r) => r.beta && (!stable || compare(r.version.split("-")[0], stable.version) > 0));
  // The public list is authoritative when it loads. On a failed lookup, keep a manual way
  // to find published installers instead of claiming the repository has none.
  return { stable, beta, empty: Array.isArray(list) && !list.length && !latest };
}

/** Stable stays first. Before the first stable, label the beta on the download button itself. */
export function download({ stable, beta, empty }, repoUrl, place) {
  const release = stable ?? beta;
  if (empty) {
    return `<div class="get">
        <a class="btn primary" href="${repoUrl}#run-it">Run it from source</a>
        <a class="btn" href="${place === "hero" ? repoUrl : "#sample"}">${place === "hero" ? "GitHub" : "Try the sample"}</a>
      </div>
      <p class="get-note">The first installer is in the works. Try the sample here without signing in.</p>`;
  }
  if (!release) {
    return `<div class="get">
        <a class="btn primary" href="${repoUrl}/releases">Check GitHub Releases</a>
        <a class="btn" href="${repoUrl}#run-it">Run it from source</a>
      </div>
      <p class="get-note">If there’s no installer for your computer yet, you can build beatsheet from source.</p>`;
  }
  const label = release.beta ? "Download beta" : "Download";
  const buttons = [
    release.mac && `<a class="btn primary" href="${release.mac}">${label} for Mac</a>`,
    release.windows && `<a class="btn${release.mac ? "" : " primary"}" href="${release.windows}">${label} for Windows</a>`,
    place === "hero" && `<a class="btn quiet" href="${repoUrl}">GitHub</a>`,
  ].filter(Boolean);
  const notes = [
    `<a href="${release.page}">Version ${release.version}</a>`,
    release.mac && "Apple Silicon, macOS 14 or later",
    release.windows && "Windows 11",
    release.beta && "Includes beta updates until you turn them off",
    stable && beta && `<a href="${beta.page}">Try the beta (${beta.version})</a>`,
  ].filter(Boolean);
  return `<div class="get">
        ${buttons.join("\n        ")}
      </div>
      <p class="get-note">${notes.join(" · ")}</p>`;
}
