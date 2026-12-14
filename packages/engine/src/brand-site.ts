/** Suggest an identity from rendered CSS. A website supplies hints, never project assets or scene code. */
import { openBrowser } from "@remotion/renderer";
import { slugify, type Brand } from "@beatsheet/schema";
import { renderBrowser } from "./chrome.ts";

type LogoHint = { kind: "image" | "inline-svg" | "icon"; url?: string };
export type SiteBrandInspection = {
  brand: Brand;
  url: string;
  palette: string[];
  contrast: { inkOnPaper: number; accentOnInk?: number; accentOnPaper?: number };
  logoHints: LogoHint[];
  notes: string[];
};

/** Serialized by Remotion into the page. Return only a bounded style summary, never arbitrary page copy or markup. */
async function sampleStyles() {
  await Promise.race([document.fonts.ready, new Promise((resolve) => setTimeout(resolve, 1500))]);
  const area = innerWidth * innerHeight;
  const bg = new Map<string, number>();
  const fg = new Map<string, number>();
  const accents = new Map<string, number>();
  const logos: LogoHint[] = [];
  const pixel = document.createElement("canvas").getContext("2d", { willReadFrequently: true })!;
  const colors = new Map<string, string>();
  // Let Chrome resolve computed modern CSS colors (including oklch and color-mix) to sRGB.
  const color = (css: string) => {
    if (!colors.has(css)) {
      pixel.clearRect(0, 0, 1, 1);
      pixel.fillStyle = css;
      pixel.fillRect(0, 0, 1, 1);
      const rgba = pixel.getImageData(0, 0, 1, 1).data;
      const hex = "#" + Array.from(rgba.subarray(0, 3), (n) => n.toString(16).padStart(2, "0")).join("");
      colors.set(css, rgba[3]! < 230 ? "" : hex);
    }
    return colors.get(css)!;
  };
  const add = (map: Map<string, number>, key: string, weight: number) => {
    if (key) map.set(key, (map.get(key) ?? 0) + weight);
  };
  const hint = (kind: "image" | "icon", source: string) => {
    if (!/^https?:\/\//i.test(source) || source.length > 2048 || logos.length >= 5) return;
    const url = new URL(source);
    if (!url.username && !url.password && !logos.some((l) => l.url === url.href)) logos.push({ kind, url: url.href });
  };
  const type = (style: CSSStyleDeclaration) => ({
    family: style.fontFamily.slice(0, 320),
    weight: Math.max(100, Math.min(1000, Math.round(parseFloat(style.fontWeight) || 400))),
    caps: style.textTransform === "uppercase",
  });
  const body = getComputedStyle(document.body);
  let heading = type(body);
  let lead = 0;
  let paragraph = body.fontFamily;
  let longest = 0;
  let mono: string | undefined;
  const elements = document.querySelectorAll("html,body,body *");
  for (let i = 0; i < Math.min(elements.length, 3000); i++) {
    const el = elements[i]!;
    const box = el.getBoundingClientRect();
    const width = Math.min(innerWidth, box.right) - Math.max(0, box.left);
    const height = Math.min(innerHeight, box.bottom) - Math.max(0, box.top);
    if (width <= 0 || height <= 0 || !el.checkVisibility({ opacityProperty: true, visibilityProperty: true })) continue;
    const style = getComputedStyle(el);
    const button = el.matches('button, [role="button"], a[href]');
    const background = color(style.backgroundColor);
    const foreground = color(style.color);
    const size = parseFloat(style.fontSize);
    const letters = Math.min(
      300,
      Array.from(el.childNodes).reduce((n, node) => n + (node.nodeType === Node.TEXT_NODE ? (node.nodeValue ?? "").trim().length : 0), 0),
    );
    // The body's background paints the viewport even when its last child is above the fold.
    const coverage = el === document.body ? area : width * height;
    add(bg, background, coverage);
    add(accents, background, button ? 20 : Math.min(4, (coverage / area) * 8));
    if (letters) {
      add(fg, foreground, letters * size);
      add(accents, foreground, button ? 6 : 1);
      const score = size + (el.closest("h1") ? 500 : el.closest('h2, h3, [role="heading"]') ? 200 : 0);
      if (score > lead) {
        heading = type(style);
        lead = score;
      }
      if (el.closest("p, article") && !button && letters > longest) {
        paragraph = style.fontFamily;
        longest = letters;
      }
      if (!mono && el.closest("pre, code")) mono = style.fontFamily;
    }
    if (el.matches("img,svg") && logos.length < 5) {
      const labels = ["alt", "aria-label", "class", "id", "src"].map((k) => el.getAttribute(k)).join(" ");
      if (/logo|wordmark|brand[-_ ]?mark/i.test(labels) || el.closest('header a[href="/"], nav a[href="/"]')) {
        if (el instanceof HTMLImageElement) hint("image", el.currentSrc || el.src);
        else if (!logos.some((l) => l.kind === "inline-svg")) logos.push({ kind: "inline-svg" });
      }
    }
  }
  for (const icon of Array.from(document.querySelectorAll<HTMLLinkElement>('link[rel~="icon"]')).slice(0, 2)) hint("icon", icon.href);
  const title =
    document.querySelector<HTMLMetaElement>('meta[property="og:site_name"], meta[name="application-name"]')?.content ||
    document.title.split(/\s+[-–—|·]\s+/)[0] ||
    location.hostname;
  const top = (map: Map<string, number>) =>
    Array.from(map)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 16)
      .map(([key]) => key);
  return {
    title: title.trim().slice(0, 80),
    logos,
    heading,
    paragraph: paragraph.slice(0, 320),
    mono: mono?.slice(0, 320),
    backgrounds: top(bg),
    text: top(fg),
    accents: top(accents),
  };
}

function channels(hex: string) {
  return [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
}

function luminance(color: string) {
  const rgb = channels(color).map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * rgb[0]! + 0.7152 * rgb[1]! + 0.0722 * rgb[2]!;
}

function contrast(a: string, b: string) {
  const x = luminance(a),
    y = luminance(b);
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}

export async function inspectBrandSite(url: string): Promise<SiteBrandInspection> {
  if (!/^https?:\/\//i.test(url)) throw new Error("Give a full website address starting with https:// or http://.");
  const address = new URL(url);
  if (address.username || address.password) throw new Error("Use a public site address without credentials.");
  const browser = await openBrowser("chrome", { chromiumOptions: { gl: "angle" }, logLevel: "error", browserExecutable: await renderBrowser() });
  try {
    const page = await browser.newPage({ context: () => null, logLevel: "error", indent: false, pageIndex: 0, onBrowserLog: null, onLog: () => undefined });
    await page.setViewport({ width: 1440, height: 900, deviceScaleFactor: 1 });
    const response = await page.goto({ url: address.href, timeout: 45_000 });
    if (response && response.status() >= 400) throw new Error(`The site returned HTTP ${response.status()}. Check the address or supply brand files.`);
    const sample = await page.evaluate(sampleStyles);
    const notes: string[] = [];
    const name = sample.title || address.hostname;
    const paper = sample.backgrounds[0] ?? "#ffffff";
    let ink = sample.text.find((c) => contrast(c, paper) >= 4.5);
    if (!ink) {
      ink = contrast("#000000", paper) >= 4.5 ? "#000000" : "#ffffff";
      notes.push("No visible text color gave enough contrast against the main background. A neutral text color was substituted.");
    }
    const highlights = sample.accents.filter((c) => {
      const rgb = channels(c);
      return c !== ink && c !== paper && Math.max(...rgb) - Math.min(...rgb) > 0.12;
    });
    const accent = highlights.find((c) => contrast(c, ink!) >= 3) ?? highlights[0];
    if (!accent) notes.push("No distinct accent was visible. Choose a highlight from the brand's artwork.");
    else if (contrast(accent, ink) < 3) notes.push("The accent has limited contrast against ink. Check any colored type over that background.");
    const colors = { paper, ink, ...(accent ? { accent } : {}) };
    const { family: display, weight: displayWeight, caps } = sample.heading;
    const fonts = { display, displayWeight, caps, body: sample.paragraph, ...(sample.mono ? { mono: sample.mono } : {}) };
    notes.push("Check the suggested colors and type in a video frame. Supply original logo artwork and licensed fonts separately.");
    const ratio = (a: string, b: string) => Number(contrast(a, b).toFixed(2));
    return {
      brand: { id: slugify(name), name, colors, fonts },
      url: page.url(),
      palette: [...new Set([...sample.backgrounds, ...sample.text, ...sample.accents])].slice(0, 16),
      contrast: { inkOnPaper: ratio(ink, paper), ...(accent ? { accentOnInk: ratio(accent, ink), accentOnPaper: ratio(accent, paper) } : {}) },
      logoHints: sample.logos,
      notes,
    };
  } finally {
    await browser.close({ silent: true }).catch(() => {});
  }
}
