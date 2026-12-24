import { describe, expect, it } from "vitest";
import { FORMAT_PRESETS } from "@beatsheet/schema";
import { encodesWhileDrawing } from "../src/render.ts";

describe("encoding while drawing", () => {
  it("is on for a full-size export in every built-in format", () => {
    for (const f of FORMAT_PRESETS) expect(encodesWhileDrawing(f.width, f.height), f.id).toBe(true);
  });

  it("is off when a review's small copy wouldn't be a whole number of pixels", () => {
    expect(encodesWhileDrawing(1920, 1080, 0.3)).toBe(true);
    expect(encodesWhileDrawing(1080, 1920, 0.3)).toBe(true);
    expect(encodesWhileDrawing(1080, 1350, 0.3)).toBe(false);
    expect(encodesWhileDrawing(1920, 804, 0.3)).toBe(false);
  });
});
