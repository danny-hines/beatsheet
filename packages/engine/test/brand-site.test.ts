import { existsSync } from "node:fs";
import { createServer } from "node:http";
import { describe, expect, it } from "vitest";
import { Brand } from "@beatsheet/schema";
import { inspectBrandSite } from "../src/brand-site.ts";

// Keep a clean checkout offline. Only use Remotion's locally installed browser for the integration fixture.
const chrome = existsSync(new URL("../../../node_modules/.remotion/chrome-headless-shell/VERSION", import.meta.url));

describe("website brand inspection", () => {
  it("rejects local file paths and embedded credentials before launching a browser", async () => {
    await expect(inspectBrandSite("file:///tmp/index.html")).rejects.toThrow(/website address/);
    await expect(inspectBrandSite("https://user:password@example.com")).rejects.toThrow(/credentials/);
  });

  it.skipIf(!chrome)(
    "reads visible CSS and logo hints, substitutes readable text when necessary and rejects error pages",
    async () => {
      const server = createServer((req, res) => {
        if (req.url === "/mark.svg") {
          res.setHeader("content-type", "image/svg+xml");
          return res.end('<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32"><circle cx="16" cy="16" r="10" /></svg>');
        }
        res.setHeader("content-type", "text/html");
        if (req.url === "/")
          return res.end(`<!doctype html>
        <title>Expeditions</title><meta property="og:site_name" content="North Ridge">
        <style>
          body { background: #fff7da; color: #112f2e; font-family: Arial, sans-serif; }
          h1 { font: 800 64px "Ridge Sans", serif; text-transform: uppercase; }
          button { background: color(srgb 1 0.745 0.27); color: #112f2e; }
        </style>
        <header><img alt="North Ridge logo" src="/mark.svg"></header>
        <h1>Walk the high route</h1><p>Expeditions for small groups in the alpine ranges.</p>
        <button>Join a trip</button>
        <button hidden style="background: #ee0000">Hidden</button>
        <a style="position:absolute;top:1200px;background:#db12df">Off-screen</a>`);
        if (req.url === "/quiet")
          return res.end(`<!doctype html>
        <title>Daylight | Journal</title><body style="background:#fff;color:#aaa"><p>Quiet lighting.</p></body>`);
        res.writeHead(404).end();
      });
      await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
      try {
        const address = server.address();
        if (!address || typeof address === "string") throw new Error("Missing fixture address");
        const origin = "http://127.0.0.1:" + address.port;
        const result = await inspectBrandSite(origin);
        expect(Brand.parse(result.brand)).toMatchObject({
          id: "north-ridge",
          name: "North Ridge",
          colors: { paper: "#fff7da", ink: "#112f2e", accent: "#ffbe45" },
          fonts: { display: '"Ridge Sans", serif', displayWeight: 800, body: "Arial, sans-serif", caps: true },
        });
        expect(result.logoHints).toEqual([{ kind: "image", url: origin + "/mark.svg" }]);
        expect(result.brand.logos).toBeUndefined();
        expect(result.brand.fontFiles).toBeUndefined();
        expect(result.palette).not.toContain("#ee0000");
        expect(result.palette).not.toContain("#db12df");
        expect(result.contrast.inkOnPaper).toBeGreaterThan(4.5);
        const quiet = await inspectBrandSite(origin + "/quiet");
        expect(quiet.brand.name).toBe("Daylight");
        expect(quiet.brand.colors).toEqual({ ink: "#000000", paper: "#ffffff" });
        expect(quiet.contrast.inkOnPaper).toBe(21);
        expect(quiet.notes.join(" ")).toMatch(/substituted/);
        await expect(inspectBrandSite(origin + "/missing")).rejects.toThrow(/404/);
      } finally {
        await new Promise<void>((done) => server.close(() => done()));
      }
    },
    20_000,
  );
});
