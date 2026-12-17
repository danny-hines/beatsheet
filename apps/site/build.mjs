// Makes apps/site/dist: beatsheet's one-page site, as plain files any static host can serve.
//
//   node apps/site/build.mjs             builds it (asks GitHub for the latest release, for the download buttons)
//   SITE_OFFLINE=1 node apps/site/build.mjs   builds it without asking anyone
//
// Nothing to install: it needs Node and this repository. What it takes from the rest of the repository, so the site
// can't drift from the app:
//   - the icon (apps/desktop/scripts/icon.mjs), as the favicon and the mark in the header;
//   - the recipes' titles and preview clips (apps/studio/src/recipes.ts and assets/recipes), as the gallery;
//   - where releases are published ("updates" in apps/desktop/package.json), for the links.
// The download buttons point at the latest published release's own files. Until one is published they say so, and
// point at the repository. Build again after publishing a release.
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { sampleMedia, sampleTimelines } from "../studio/src/demo/sample.ts";

const here = dirname(fileURLToPath(import.meta.url));
const repo = join(here, "..", "..");
const out = join(here, "dist");
const read = (...path) => readFileSync(join(repo, ...path), "utf8");
const esc = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

const { updates } = JSON.parse(read("apps", "desktop", "package.json"));
if (updates?.provider !== "github") throw new Error('The site links to GitHub releases, and "updates" in apps/desktop/package.json doesn\'t name a GitHub repository.');
const repoUrl = `https://github.com/${updates.owner}/${updates.repo}`;
// Link previews need an absolute URL even when the page is shared with a fragment.
const publicHost = process.env.VERCEL_PROJECT_PRODUCTION_URL || "beatsheet-six.vercel.app";
const preview = new URL("/share.jpg", `https://${publicHost}`).href;

// ---- The icon

const icon = /export const svg = `([\s\S]*?)`;/.exec(read("apps", "desktop", "scripts", "icon.mjs"))?.[1];
if (!icon) throw new Error("Couldn't find the icon's SVG in apps/desktop/scripts/icon.mjs");
const mark = icon.replace(/ width="\d+" height="\d+"/, ' class="mark" aria-hidden="true"');

// ---- The gallery: every recipe that has a preview clip, in the studio's order

const recipes = [...read("apps", "studio", "src", "recipes.ts").matchAll(/id: "([a-z-]+)",\s*title: "([^"]+)",\s*subtitle: "([^"]+)"/g)]
  .map(([, id, title, subtitle]) => ({ id, title, subtitle }))
  .filter((r) => existsSync(join(repo, "apps", "studio", "src", "assets", "recipes", `${r.id}.mp4`)));
if (recipes.length < 6) throw new Error(`Only ${recipes.length} recipes with preview clips were found; recipes.ts may have changed shape.`);
const gallery = recipes
  .map(
    (r) => `<figure class="recipe">
        <video muted loop playsinline preload="none" data-src="media/recipes/${r.id}.mp4" aria-label="${esc(r.title)}: a preview"></video>
        <figcaption><b>${esc(r.title)}</b><span>${esc(r.subtitle)}</span></figcaption>
      </figure>`,
  )
  .join("\n      ");

// ---- The latest release

async function latestRelease() {
  if (process.env.SITE_OFFLINE) return null;
  try {
    const res = await fetch(`https://api.github.com/repos/${updates.owner}/${updates.repo}/releases/latest`, {
      headers: { accept: "application/vnd.github+json", "user-agent": "site-build" },
      signal: AbortSignal.timeout(8000),
    });
    // 404 is the answer while nothing has been published (drafts don't count).
    if (!res.ok) return null;
    const release = await res.json();
    const file = (pattern) => release.assets?.find((a) => pattern.test(a.name))?.browser_download_url;
    return { version: String(release.tag_name).replace(/^v/, ""), page: release.html_url, mac: file(/\.dmg$/), windows: file(/-setup\.exe$/) };
  } catch {
    return null;
  }
}

const release = await latestRelease();
const MAC_NEEDS = "Apple Silicon, macOS 14 or later";
function download(place) {
  if (!release?.mac && !release?.windows) {
    return `<div class="get">
        <a class="btn primary" href="${repoUrl}">Get it on GitHub</a>
        <a class="btn" href="${repoUrl}#run-it">Run it from source</a>
      </div>
      <p class="get-note">The first installable version is on its way. Until then it runs from the repository on a Mac or a PC.</p>`;
  }
  const buttons = [
    release.mac && `<a class="btn primary" href="${esc(release.mac)}">Download for Mac</a>`,
    release.windows && `<a class="btn${release.mac ? "" : " primary"}" href="${esc(release.windows)}">Download for Windows</a>`,
    place === "hero" && `<a class="btn quiet" href="${repoUrl}">GitHub</a>`,
  ].filter(Boolean);
  const notes = [`<a href="${esc(release.page)}">Version ${esc(release.version)}</a>`, release.mac && MAC_NEEDS, release.windows ? "Windows 11" : "Windows is in testing"].filter(Boolean);
  return `<div class="get">
        ${buttons.join("\n        ")}
      </div>
      <p class="get-note">${notes.join(" · ")}</p>`;
}

// Resolve the studio sample here. Visitors get the same player, with no runtime dependencies.
const media = sampleMedia((id) => {
  if (!recipes.some((r) => r.id === id)) throw new Error("Missing demo clip " + id);
  return `media/recipes/${id}.mp4`;
});
const player = stripTypeScriptTypes(read("apps", "studio", "src", "demo", "player.ts"));
const demo = `${player}\nmountSample(document.querySelector(".cut-demo"), ${JSON.stringify(sampleTimelines())}, ${JSON.stringify(media)});`;

// ---- The page (an inline module also works when opening dist/index.html directly from disk)

const page = readFileSync(join(here, "src", "index.html"), "utf8")
  .replaceAll("{{MARK}}", mark)
  .replaceAll("{{REPO}}", repoUrl)
  .replace("{{PREVIEW}}", esc(preview))
  .replace("{{GET_HERO}}", download("hero"))
  .replace("{{GET_FOOT}}", download("foot"))
  .replace("{{GALLERY}}", gallery)
  .replace("{{DEMO}}", () => demo);
const left = /\{\{[A-Z_]+\}\}/.exec(page);
if (left) throw new Error(`The page still has ${left[0]} in it`);

rmSync(out, { recursive: true, force: true });
mkdirSync(join(out, "media", "recipes"), { recursive: true });
writeFileSync(join(out, "index.html"), page);
writeFileSync(join(out, "favicon.svg"), icon);
cpSync(join(here, "src", "share.jpg"), join(out, "share.jpg"));
writeFileSync(join(out, "site.css"), read("apps", "site", "src", "site.css") + read("apps", "studio", "src", "demo", "demo.css"));
cpSync(join(here, "src", "site.js"), join(out, "site.js"));
for (const r of recipes) cpSync(join(repo, "apps", "studio", "src", "assets", "recipes", `${r.id}.mp4`), join(out, "media", "recipes", `${r.id}.mp4`));

console.log(`Made apps/site/dist: ${recipes.length} recipe previews; ${release ? `download buttons for ${release.version}${release.mac ? " (Mac)" : ""}${release.windows ? " (Windows)" : ""}` : "no published release yet, so the buttons point at the repository"}.`);
