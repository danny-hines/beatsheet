import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CATALOG, chooseModels, fitModel } from "@beatsheet/schema";
import { afterEach, describe, expect, it, vi } from "vitest";
import { directImage, metaImagePrompt } from "../src/direct.ts";

const services = { meta: { label: "Meta", state: "ready" } } as const;
const model = CATALOG.find((m) => m.id === "muse-image-2")!;
const bytes = Buffer.from("finished picture");
const mockImages = () => vi.spyOn(globalThis, "fetch").mockImplementation(async () =>
  Response.json({ data: [{ b64_json: bytes.toString("base64") }], output_format: "jpeg" }),
);
afterEach(() => vi.restoreAllMocks());

describe("Muse Image 2.0 on Meta Model API", () => {
  it("prefers 2.0 on a Meta key, prices each result and caps edits at ten inputs", () => {
    const ask = { op: "image" as const, prompt: "Paint the sea", count: 3 };
    const refs = Array.from({ length: 10 }, (_, i) => `photo-${i}`);
    expect(chooseModels(CATALOG, ask, services).auto).toMatchObject({ model: model.id, route: "meta", endpoint: "muse-image-2.0", usd: 0.03 });
    expect(fitModel(model, { ...ask, refs }, services)).toMatchObject({ ok: true, endpoint: "muse-image-2.0", usd: 0.03 });
    expect(fitModel(model, { ...ask, refs: [...refs, "extra"] }, services)).toMatchObject({ ok: false, why: { fix: "drop-refs" } });
    const legacy = CATALOG.find((m) => m.id === "muse-image")!;
    expect(fitModel(legacy, ask, services)).toMatchObject({ ok: true, endpoint: "muse-image-1.0" });
  });

  it("requests exact pixels with the Images API and decodes one picture at the flat price", async () => {
    const fetch = mockImages();
    const out = await directImage("meta", "muse-image-2.0", "test-key", { prompt: "A pier", aspect: "16:9" });
    const [url, init] = fetch.mock.calls[0]!;
    expect(url).toBe("https://api.meta.ai/v1/images/generations");
    expect(init).toMatchObject({ method: "POST", headers: { Authorization: "Bearer test-key", "content-type": "application/json" } });
    expect(JSON.parse(String(init!.body))).toEqual({
      model: "muse-image-2.0", prompt: "A pier", size: "2560x1440", n: 1, output_format: "jpeg", response_format: "b64_json",
    });
    expect(out).toEqual({ bytes, contentType: "image/jpeg", usd: 0.01 });
  });

  it("keeps all advertised aspects exact within the pixel budget", async () => {
    const fetch = mockImages();
    for (const aspect of model.aspects) {
      await directImage("meta", "muse-image-2.0", "test-key", { prompt: "A pier", aspect });
      const [w, h] = JSON.parse(String(fetch.mock.calls.at(-1)![1]!.body)).size.split("x").map(Number);
      const [a, b] = aspect.split(":").map(Number);
      expect(w * b).toBe(h * a);
      expect(w * h).toBeGreaterThanOrEqual(262_144);
      expect(Math.ceil(w / 16) * Math.ceil(h / 16) * 256).toBeLessThanOrEqual(4_608_000);
    }
  });

  it("converts set and cast labels only once and leaves other text alone", () => {
    const text = 'Print "Image 3 is missing" on the wall.';
    const tags = "Reference pictures, in order: Image 1 shows the room; Image 2 is a guide with details from Image 1.";
    const expected = "Reference pictures, in order: @Image1 shows the room; @Image2 is a guide with details from @Image1.";
    expect(metaImagePrompt(`${text} ${tags} ${text}`)).toBe(`${text} ${expected} ${text}`);
    expect(metaImagePrompt(expected)).toBe(expected);
    expect(metaImagePrompt("Place @Image2 beside @Image1")).toBe("Place @Image2 beside @Image1");
  });

  it("sends ordered data URLs and translates generated role labels without rewriting lettering", async ({ onTestFinished }) => {
    const fetch = mockImages();
    const dir = mkdtempSync(join(tmpdir(), "beatsheet-muse-image-"));
    onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
    const refs = [join(dir, "portrait.png"), join(dir, "coat.jpg")];
    writeFileSync(refs[0]!, "actor");
    writeFileSync(refs[1]!, "coat");
    const prompt = 'Print "Image 1". Reference pictures, in order: Image 1 is the actor; Image 2 is the outfit.';
    await directImage("meta", "muse-image-2.0", "test-key", { prompt, aspect: "9:16", refs });
    const [url, init] = fetch.mock.calls[0]!;
    expect(url).toBe("https://api.meta.ai/v1/images/edits");
    expect(JSON.parse(String(init!.body))).toMatchObject({
      model: "muse-image-2.0", size: "1440x2560",
      prompt: 'Print "Image 1". Reference pictures, in order: @Image1 is the actor; @Image2 is the outfit.',
      images: [
        { image_url: `data:image/png;base64,${Buffer.from("actor").toString("base64")}` },
        { image_url: `data:image/jpeg;base64,${Buffer.from("coat").toString("base64")}` },
      ],
    });
  });
});
