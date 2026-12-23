import { describe, expect, it } from "vitest";
import { motionWindow, Project, resolveTimeline, STAGE_IDS } from "../src/index.ts";

const project = (transition?: { kind: string; duration?: number }, kind: "coded" | "clip" = "coded") =>
  Project.parse({
    title: "Demo", id: "demo", recipe: "story", brief: { goal: "Test" }, spine: "shots",
    formats: [{ id: "wide", width: 1920, height: 1080, fps: 30, label: "16:9" }],
    stages: Object.fromEntries(STAGE_IDS.map((s) => [s, { status: "todo" }])),
    assets: [{ id: "a", kind: "video", path: "a.mp4", label: "A", duration: 10 }],
    tracks: [{ id: "pic", kind: "picture", label: "Picture" }],
    shots: [
      { id: "one", track: "pic", fidelity: "rough", start: { kind: "time", t: 0 }, duration: 3, content: { kind: "coded", component: "kit:Type", props: { text: "One" } } },
      { id: "two", track: "pic", fidelity: "rough", duration: 3, ...(transition ? { transition } : {}), content: kind === "coded" ? { kind: "coded", component: "kit:Type", props: { text: "Two" } } : { kind: "clip", asset: "a" } },
    ],
    notes: [],
  });
const into = (p: Project) => { const w = motionWindow(p, resolveTimeline(p, "wide"), { into: "two" }); return [w.from, w.to].map((x) => Math.round(x * 100) / 100); };

describe("the stretch a motion strip looks at", () => {
  it("covers a designed shot's own entrance when it has no transition", () => expect(into(project())).toEqual([2.6, 4.4]));
  it("stays close to a plain cut between clips", () => expect(into(project(undefined, "clip"))).toEqual([2.8, 3.5]));
  it("runs as long as the transition does", () => expect(into(project({ kind: "push", duration: 1 }))).toEqual([2.8, 4.3]));
});
