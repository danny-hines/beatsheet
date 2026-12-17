import { afterEach, describe, expect, it, vi } from "vitest";
// @ts-expect-error the static site builds with plain Node, without a compiler
import { download, siteReleases } from "../releases.mjs";

const updates = { owner: "owner", repo: "beatsheet" };
const repo = "https://github.com/owner/beatsheet";
function release(version: string) {
  return {
    tag_name: `v${version}`,
    published_at: "2026-12-01T12:00:00Z",
    prerelease: version.includes("-"),
    draft: false,
    assets: [`beatsheet-${version}-arm64.dmg`, `beatsheet-${version}-x64-setup.exe`, "latest.yml"].map((name) => ({
      name,
      state: "uploaded",
      browser_download_url: `${repo}/releases/download/v${version}/${name}`,
    })),
  };
}

async function buttons(latest: unknown, list: unknown) {
  vi.stubGlobal("fetch", async (url: string) => {
    const result = url.endsWith("/latest") ? latest : list;
    if (result instanceof Error) throw result;
    return result ? Response.json(result) : new Response(null, { status: 404 });
  });
  return download(await siteReleases(updates, false), repo, "hero");
}

afterEach(() => vi.unstubAllGlobals());

describe("site installer links", () => {
  it("offers the working sample and source when there are no public releases", async () => {
    const html = await buttons(null, []);
    expect(html).toContain('class="btn primary" href="' + repo + '#run-it"');
    expect(html).not.toMatch(/\/releases|Download/);
    expect(download(await siteReleases(updates, false), repo, "foot")).toContain('href="#sample"');
  });

  it("keeps the releases link when GitHub is unreachable", async () => {
    const html = await buttons(new Error("offline"), new Error("offline"));
    expect(html).toContain('href="' + repo + '/releases"');
    expect(html).not.toContain("first installer");
  });

  it("labels a beta even before there is a stable release and offers only the uploaded installer", async () => {
    const beta = release("0.2.0-beta.10");
    beta.assets[1]!.state = "starter";
    const html = await buttons(null, [release("0.2.0-beta.9"), beta]);
    expect(html).toContain(`href="${beta.assets[0]!.browser_download_url}">Download beta for Mac`);
    expect(html).toContain("beta updates");
    expect(html).not.toMatch(/Windows|\.exe|\.yml|beta\.9/);
  });

  it("keeps stable installers first and makes the next beta a separate opt-in", async () => {
    const stable = release("0.9.0");
    const html = await buttons(stable, [release("0.10.0-beta.1"), stable]);
    expect(html).toContain(`href="${stable.assets[0]!.browser_download_url}">Download for Mac`);
    expect(html).toContain(`href="${stable.assets[1]!.browser_download_url}">Download for Windows`);
    expect(html).toContain(`href="${repo}/releases/tag/v0.10.0-beta.1">Try the beta`);
    expect(html).not.toContain("Download beta");
  });

  it("keeps working if either endpoint fails and drops old betas", async () => {
    const stable = release("1.0.0");
    expect(await buttons(stable, new Error("offline"))).toContain("Download for Mac");
    const html = await buttons(new Error("offline"), [release("1.0.0-beta.4"), stable, release("0.9.0-beta.2")]);
    expect(html).toContain("Version 1.0.0");
    expect(html).not.toContain("beta");
  });

  it("skips drafts, alphas, incomplete releases, wrong channels and invalid download links", async () => {
    const broken = release("0.3.0");
    broken.assets[0]!.browser_download_url = "";
    broken.assets[1]!.browser_download_url = "https://example.org/installer.exe";
    const html = await buttons(broken, [
      { ...release("0.4.0-beta.1"), draft: true },
      { ...release("0.4.0"), published_at: null },
      { ...release("0.3.0-beta.1"), prerelease: false },
      release("1.0.0-alpha.1"),
      release("latest"),
      broken,
    ]);
    expect(html).toContain(`href="${repo}/releases"`);
    expect(html).toContain("Run it from source");
    expect(html).not.toContain("Download");
  });

  it("does not fetch for an offline site build", async () => {
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    const html = download(await siteReleases(updates, true), repo, "foot");
    expect(fetch).not.toHaveBeenCalled();
    expect(html).toContain("Check GitHub Releases");
  });
});
