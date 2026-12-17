import { CATALOG, chooseModels } from "@beatsheet/schema";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { CreatePage, type CreateLaunch } from "../src/components/CreatePage";

vi.mock("../src/store", () => ({
  useStore: () => undefined,
  useProject: () => ({
    formats: [{ width: 1920, height: 1080 }],
    shots: [],
    assets: ["first", "last", "coat"].map((id) => ({ id, kind: "image" })),
  }),
  useTimeline: () => ({ shots: [] }),
}));
vi.mock("../src/lib", () => ({ WINDOWS: false, hideBroken: vi.fn(), posterUrl: (_: string, id: string) => `/${id}` }));
const quote = vi.hoisted(() => vi.fn());
vi.mock("../src/components/Takes", async (load) => ({ ...await load<typeof import("../src/components/Takes")>(), useChoices: quote }));

function render(draft: CreateLaunch["draft"]) {
  const op = draft?.op ?? "video";
  const prompt = "Follow the ferry.";
  const model = op === "video" ? "muse-video-2" : "muse-image-2";
  const services = {
    meta: { label: "Meta", state: "ready" },
    "muse-code": { label: "Muse Code", state: "ready" },
    fal: { label: "fal", state: "ready" },
    openrouter: { label: "OpenRouter", state: "ready" },
  } as const;
  quote.mockImplementation(({ start, refs }: { start?: string; refs?: string }) => ({
    choices: chooseModels(CATALOG, { op, prompt, start, refs: refs?.split(",") }, services),
    absent: [],
  }));
  const launch = { draft: { op, model, prompt, ...draft } };
  return renderToStaticMarkup(createElement(CreatePage, { launch, onStarted: vi.fn(), onClose: vi.fn() }));
}

describe("Muse provider choices in Create", () => {
  it("exposes a single start frame on fal without an end frame", () => {
    const html = render({ via: "fal", start: "first", inputMode: "board" });
    expect(quote).toHaveBeenLastCalledWith(expect.objectContaining({ start: "first", end: "none", refs: undefined }));
    expect(html).toContain(">Start frame</span>");
    expect(html).toContain(">From board</button>");
    expect(html).not.toContain("Pick end frame");
  });

  it.each(["meta", "muse-code", "openrouter"])("keeps the board as a numbered guide on %s", (via) => {
    const html = render({ via, start: "first", inputMode: "board" });
    expect(quote).toHaveBeenLastCalledWith(expect.objectContaining({ start: undefined, refs: "first" }));
    expect(html).not.toContain(">From board</button>");
    expect(html).not.toContain(">Start frame</span>");
    expect(html).toContain("@Image1");
    if (via === "openrouter") expect(html).toContain("temporary HTTPS links");
  });

  it.each(["fal", "openrouter"])("keeps both keyframes in order before other references on %s", (via) => {
    render({ via, start: "first", end: "last", refs: ["coat", "first"], inputMode: "board" });
    expect(quote).toHaveBeenLastCalledWith(expect.objectContaining({ start: undefined, end: "none", refs: "first,last,coat" }));
  });

  it("keeps a board and an extra picture together in fal reference mode", () => {
    render({ via: "fal", start: "first", refs: ["coat"], inputMode: "board" });
    expect(quote).toHaveBeenLastCalledWith(expect.objectContaining({ start: undefined, refs: "first,coat" }));
  });

  it("preserves sound and motion guides alongside a fal board when opening a draft", () => {
    const audioRefs = [{ kind: "asset", asset: "waves", role: "music" } as const];
    const videoRefs = [{ kind: "clip", asset: "boat", from: 0, to: 4 } as const];
    for (const inputMode of ["board", undefined] as const) {
      render({ via: "fal", start: "first", inputMode, audioRefs, videoRefs });
      expect(quote).toHaveBeenLastCalledWith(expect.objectContaining({
        start: undefined, refs: "first", audioRefs: JSON.stringify(audioRefs), videoRefs: JSON.stringify(videoRefs),
      }));
    }
  });

  it.each(["fal", "openrouter"])("shows Muse Image 2 reference slots and wide framing on %s", (via) => {
    const html = render({ op: "image", via, inputMode: "refs", refs: ["first"] });
    expect(html).toContain("Up to 10 refs");
    expect(html).toContain("@Image1");
    expect(html).toContain('value="4:1"');
    expect(html).toContain(via === "fal" ? "2560×1440" : "JPEG");
  });
});
