import type { ProviderRow } from "@beatsheet/engine";
import { CATALOG, chooseModels } from "@beatsheet/schema";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { ProvidersSection } from "../src/components/MakeSettings";
import { passCost, pinPassPlans } from "../src/components/MakeShots";
import { cost, fitOf, ModelPicker, pickOf } from "../src/components/Takes";

vi.mock("../src/store", () => ({}));
vi.mock("../src/lib", () => ({ WINDOWS: false }));

describe("Muse Code subscription in Studio", () => {
  const plan: ProviderRow = { id: "muse-code", label: "Muse Code plan", kind: "plan", state: "ready", models: ["Muse Video 2.0"], preferred: false };
  const key: ProviderRow = { ...plan, id: "meta", label: "Meta", kind: "key" };

  it("distinguishes shared allowance from key billing and explains unavailable tools", () => {
    const render = (row: ProviderRow) => renderToStaticMarkup(createElement(ProvidersSection, { providers: { image: [], video: [row, key] } }));
    expect(render(plan)).toMatch(/4–30 seconds.*shared Muse Code allowance.*billed separately/);
    expect(render(plan)).toContain(">Prefer</button>");
    const gated = render({ ...plan, state: "failing", detail: "Update Muse Code to 1.5 or later." });
    expect(gated).toContain("Update Muse Code to 1.5 or later.");
    expect(gated).not.toContain(">Prefer</button>");
    expect(render({ ...plan, state: "failing", preferred: true })).toContain(">Use any</button>");
  });

  it("offers video opt-in only when eligible or already enabled in Making", () => {
    const render = (museCodeVideo?: boolean) => renderToStaticMarkup(createElement(ProvidersSection, {
      providers: { image: [], video: [museCodeVideo ? plan : { ...plan, state: "failing" }, key] },
      museCodeVideo,
    }));
    expect(render()).not.toContain("experimental video tool");
    expect(render(false)).toContain("experimental video tool in Beatsheet");
    expect(render(false)).not.toContain("checked=");
    expect(render(true)).toContain('type="checkbox" checked=""');
    expect(render(true)).toContain("Other Muse Code sessions stay unchanged.");
  });

  it.each(["image", "video"] as const)("keeps a quoted %s plan on the same service even for Auto", (op) => {
    const request = { op, prompt: "Sunrise", seconds: 5 };
    const both = chooseModels(CATALOG, request, { meta: key, "muse-code": plan });
    const quote = both.auto!;
    const pinned = { model: quote.model, via: "muse-code" };
    expect(cost(quote)).toBe("on your plan");
    expect(pickOf("", quote)).toEqual(pinned);
    expect(pickOf(quote.model, quote)).toEqual(pinned);
    expect(pickOf(`${quote.model}@meta`, quote)).toEqual({ model: quote.model, via: "meta" });
    const paid = chooseModels(CATALOG, request, { meta: key });
    expect(fitOf(paid, `${quote.model}@muse-code`)).toBeUndefined();
    const unavailable = renderToStaticMarkup(createElement(ModelPicker, { choices: paid, model: `${quote.model}@muse-code`, setModel: vi.fn() }));
    expect(unavailable).toContain("Muse Code unavailable");
    expect(unavailable).not.toContain("~$");
    expect(cost(paid.auto!)).toMatch(/^~\$/);
    expect(pickOf("", paid.auto)).toEqual({});
  });

  it("keeps per-shot subscription choices in a mixed pass and leaves other shots alone", () => {
    const onPlan = { sky: { model: "muse-image-2", via: "muse-code" } };
    const asks = ["sky", "constructor"].map((shot) => ({ shot, op: "image" as const }));
    expect(pinPassPlans(asks, onPlan)).toEqual([{ ...asks[0], ...onPlan.sky }, asks[1]]);
    expect(passCost({ made: 1, usd: 0, onPlan })).toBe("on Muse Code");
    expect(passCost({ made: 2, usd: 0.02, onPlan })).toBe("~$0.02 + Muse Code");
    expect(passCost({ made: 2, usd: 0, onPlan })).toBe("on Muse Code + your graphics card");
  });
});
