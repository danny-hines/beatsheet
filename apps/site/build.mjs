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
// Stable installers come first, with public betas clearly labeled. Build again after publishing a release.
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { download, siteReleases } from "./releases.mjs";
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

const releases = await siteReleases(updates);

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
  .replace("{{GET_HERO}}", download(releases, repoUrl, "hero"))
  .replace("{{GET_FOOT}}", download(releases, repoUrl, "foot"))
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
// Only include the curated web copies linked from the page. Building never needs a local project.
const films = new Set([...page.matchAll(/(?:href|poster|data-preview)="(showcase\/[a-z0-9-]+\/[a-z0-9-]+\.(?:jpg|mp4))"/g)].map((m) => m[1]));
for (const file of films) cpSync(join(here, "src", file), join(out, file));
for (const r of recipes) cpSync(join(repo, "apps", "studio", "src", "assets", "recipes", `${r.id}.mp4`), join(out, "media", "recipes", `${r.id}.mp4`));

const release = releases.stable ?? releases.beta;
console.log(`Made apps/site/dist: ${recipes.length} recipe previews; ${release ? `download buttons for ${release.version}${release.mac ? " (Mac)" : ""}${release.windows ? " (Windows)" : ""}` : releases.empty ? "no public releases yet, linking to source" : "linking to GitHub Releases and source"}.`);
