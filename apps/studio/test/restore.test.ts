import { chooseFixer, type CleanStrength, type FixerState } from "@beatsheet/schema";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { CleanerPicker, CleanSound } from "../src/components/Restore";

vi.mock("../src/lib", () => ({ runJob: vi.fn() }));
vi.mock("../src/store", () => ({ useStore: () => undefined }));

function picker(states: Record<string, FixerState>, pick = "", strength: CleanStrength = "light") {
  const choices = chooseFixer("clean", states, { seconds: 30 });
  return renderToStaticMarkup(createElement(CleanerPicker, { choices, pick, setPick: vi.fn(), strength, setStrength: vi.fn() }));
}

describe("Speech restoration in Inspect", () => {
  it("requires a choice even when RE-USE is the only available cleaner", () => {
    const html = picker({ reuse: { state: "ready" } });
    expect(html).toContain("Choose a cleaner");
    expect(html).toContain("choose RE-USE");
    expect(html).not.toContain("Auto (");
    expect(html).not.toContain('value="reuse" selected');
  });

  it("offers setup alongside ordinary noise cleanup", () => {
    const html = picker({ deepfilter: { state: "ready" }, reuse: { state: "install", detail: "Install" } });
    expect(html).toContain("Auto (DeepFilterNet");
    expect(html).toContain("set up RE-USE");
  });

  it("explains the risk to other speakers and offers two presets", () => {
    const html = picker({ reuse: { state: "ready" } }, "reuse");
    expect(html).toContain('value="reuse" selected');
    expect(html).toContain("suppress one of the voices");
    expect(html).toContain(">Light</button>");
    expect(html).toContain(">Full</button>");
  });

  it.each([["light", 75], ["full", 100], [0, 0], [0.57, 57], [1, 100]] as const)("shows the restored fraction for %s", (strength, percent) => {
    const html = picker({ reuse: { state: "ready" } }, "reuse", strength);
    expect(html).toContain('type="range"');
    expect(html).toContain(`value="${percent}"`);
    expect(html).toContain(`>${percent}%</span>`);
  });

  it("switches back to named presets for ordinary cleanup", () => {
    const html = picker({ deepfilter: { state: "ready" }, reuse: { state: "ready" } }, "deepfilter", 0.57);
    expect(html).not.toContain('type="range"');
    expect(html).toContain('value="light" selected');
    expect(html).toContain('value="full"');
  });

  it("labels the restored mix and keeps access to the recording", () => {
    const html = renderToStaticMarkup(createElement(CleanSound, {
      a: { id: "phone", kind: "video", path: "phone.mov", cleaned: { by: "reuse", strength: 0.57, keepMusic: true, at: "2026-01-01" } },
      hear: "clean",
      setHear: vi.fn(),
    }));
    expect(html).toContain("NVIDIA RE-USE");
    expect(html).toContain("speech restored (57%)");
    expect(html).toContain("music kept (Demucs)");
    expect(html).toContain("As recorded");
    expect(html).toContain("Cleaned");
  });
});
