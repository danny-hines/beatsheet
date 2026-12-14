import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { getDefaultEnvironment, StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { afterAll, beforeAll, expect, it } from "vitest";
import type { ProjectFile } from "@beatsheet/schema";

// Exercise the same Node entrypoint as an agent, with a disposable cut, no credentials and no provider calls.
const root = mkdtempSync(join(tmpdir(), "beatsheet-preview-"));
const project = "test-cut";
const file = join(root, "projects", project, "project.json");
const repo = resolve(import.meta.dirname, "../../..");
const client = new Client({ name: "preview-test", version: "1" });
let before: string;
beforeAll(async () => {
  const doc: ProjectFile = JSON.parse(readFileSync(join(repo, "examples/lisbon-montage/project.json"), "utf8"));
  const cut = doc.cuts[0]!;
  const shot = cut.shots[1]!;
  shot.content = { kind: "placeholder", description: "A gull flies over the tram." };
  shot.intent = "Bridge the street and the river.";
  cut.notes = [{ id: "n1", text: "Keep the bird on the left.", status: "queued", target: { kind: "shot", shot: shot.id }, author: "you", createdAt: "2026-01-01" }];
  doc.brief.goal = "Private editorial context";
  const sheets = ["ada-face", "ada-outfit", "jo-face", "jo-outfit", "room", "cup"];
  doc.assets.push(...sheets.map((id) => ({ id, kind: "image" as const, path: id + ".jpg", provenance: { source: "generated" as const } })));
  doc.cast = [
    ...["ada", "jo"].map((id) => ({ id, name: id, kind: "character" as const, faceSheet: id + "-face", outfitSheet: id + "-outfit" })),
    { id: "room", name: "Room", kind: "place", sheet: "room" },
    { id: "cup", name: "Cup", kind: "prop", sheet: "cup" },
  ];
  mkdirSync(join(root, "projects", project), { recursive: true });
  before = JSON.stringify(doc);
  writeFileSync(file, before);
  writeFileSync(join(root, "settings.json"), JSON.stringify({
    services: Object.fromEntries(["fal", "tein", "higgsfield"].map((id) => [id, { addedAt: "2026-01-01" }])),
    make: { turnBudgetUsd: 4 },
  }));
  await client.connect(new StdioClientTransport({
    command: process.execPath, args: [join(repo, "packages/engine/src/mcp.ts")],
    env: { ...getDefaultEnvironment(), BEATSHEET_HOME: root, BEATSHEET_WORKSPACE: root, HOME: root, USERPROFILE: root, CODEX_HOME: root, GEMINI_HOME: root },
  }));
});
afterAll(async () => {
  await client.close();
  try {
    expect(readFileSync(file, "utf8")).toBe(before);
    expect(readdirSync(join(root, "projects", project))).toEqual(["project.json"]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

async function preview(tool: string, args: Record<string, unknown>) {
  const result = await client.callTool({ name: tool, arguments: { project, ...args } });
  const [{ text }] = result.content as [{ text: string }];
  expect(result.isError, text).toBeFalsy();
  return JSON.parse(text);
}

it("finds the jump in source seconds and proposes it on the drop without writing", async () => {
  const found = await preview("search_moments", { query: "cliff jump", seconds: 4 });
  expect(found.matches[0]).toMatchObject({ asset: "cliff-jump", moment: "jump", at: 7.6, from: 5.6, to: 9.6 });
  const cut = await preview("first_cut", { preview: true });
  expect(cut.diagnostics).toEqual([]);
  expect(cut.shots).toContainEqual(expect.objectContaining({ sync: expect.objectContaining({ moment: "jump" }) }));
});

it("compares the same shot across two models with one charge estimate and separate editorial context", async () => {
  const plan = await preview("plan_generation", { op: "video", shot: "s02", models: ["kling-4", "seedance-2.5"], count: 1, via: "fal", refs: ["viewpoint-us"] });
  expect(plan, JSON.stringify(plan)).toMatchObject({ preview: true, ready: true, remainingTurnUsd: 4 });
  const [kling, seedance] = plan.plans;
  expect(plan.context.shots[0]).toMatchObject({
    previous: { id: "s01" }, next: { id: "s03" }, intent: "Bridge the street and the river.", notes: [{ id: "n1" }],
  });
  expect(kling).toMatchObject({ model: "kling-4", via: "fal", count: 1, pictures: [{ asset: "viewpoint-us", as: "ref" }] });
  expect(kling.direction[0]).toMatch(/camera/i);
  expect(seedance.direction[0]).toMatch(/continuous shot/i);
  expect(seedance.told).toMatch(/@Image1/);
  expect(seedance.told).not.toMatch(/Private editorial|Keep the bird/);
  expect(seedance.sourceIn).toBeGreaterThanOrEqual(0);
  expect(plan.estimatedUsd).toBeCloseTo(kling.usd + seedance.usd, 3);
});

it("uses generate's default count, flags the batch budget, and keeps alternatives when one route fails", async () => {
  const req = { op: "video", prompt: "Slow push in.", seconds: 15, via: "fal" };
  const plan = await preview("plan_generation", { ...req, model: "seedance-2.5" });
  expect(plan).toMatchObject({ ready: false, plans: [{ ok: true, count: 2 }] });
  expect(plan.estimatedUsd).toBeGreaterThan(4);
  expect(plan.blockers.join(" ")).toMatch(/without asking/);
  const comparison = await preview("plan_generation", { ...req, seconds: 4, count: 1, start: "viewpoint-us", refs: ["viewpoint-us"], models: ["kling-4", "magi-2"] });
  expect(comparison).toMatchObject({ ready: false, estimatedUsd: null, plans: [{ ok: true }, { ok: false }] });
  expect(comparison.plans[1].direction.join(" ")).toMatch(/synopsis/i);
});

it("quotes all four opt-in fal routes for the same ten-second camera move", async () => {
  const req = { op: "video", prompt: "Slow push in.", quality: "final", via: "fal", count: 1,
    refs: ["viewpoint-us"], camera: { asset: "cliff-jump", from: 0, to: 10 } };
  for (const [model, usd] of Object.entries({ "magi-2": 1, "flux-3.1-fast": 2.1, "flux-3.1": 2.3, happywan: 4 })) {
    const plan = await preview("plan_generation", { ...req, model });
    expect(plan, model).toMatchObject({ ready: true, estimatedUsd: usd, plans: [{ model, via: "fal", seconds: 10, usd }] });
  }
});

it("reserves FLUX slots for camera and sound, keeping the set, prop and two whole characters", async () => {
  const plan = await preview("plan_generation", {
    op: "video", prompt: "@ada hands @jo a @cup in @room.", model: "flux-3.1-fast", count: 1,
    refs: ["viewpoint-us"], includeCastRefs: true, camera: { asset: "cliff-jump", from: 0, to: 10 },
    audioRefs: [{ kind: "asset", asset: "cliff-jump", from: 0, to: 5 }],
  });
  expect(plan, JSON.stringify(plan)).toMatchObject({ ready: true, estimatedUsd: 1.1 });
  const [take] = plan.plans;
  expect(take.pictures).toHaveLength(5);
  expect(take.pictures.filter((p: { composite?: unknown }) => p.composite)).toHaveLength(2);
  expect(take.pictures).toEqual(expect.arrayContaining(["room", "cup", "viewpoint-us"].map((asset) => expect.objectContaining({ asset }))));
  expect(take.warnings.join(" ")).toMatch(/combined face/i);
});

it("keeps a HappyWan last frame and counts input and new video separately for native extension", async () => {
  const req = { op: "video", prompt: "A walk.", model: "happywan", via: "fal", count: 1 };
  const landing = await preview("plan_generation", { ...req, end: "viewpoint-us", seconds: 45 });
  expect(landing).toMatchObject({ ready: true, estimatedUsd: 2.25, plans: [{ seconds: 45, pictures: [{ asset: "viewpoint-us", as: "end" }] }] });
  const next = await preview("plan_generation", { ...req, seconds: 6, extend: { asset: "cliff-jump", from: 4, to: 7 } });
  expect(next, JSON.stringify(next)).toMatchObject({ ready: true, estimatedUsd: 0.45, plans: [{ seconds: 6, referenceVideoSeconds: 3 }] });
});

it("estimates a selected native HappyWan edit including the original clip and its return", async () => {
  const result = await client.callTool({ name: "restyle_clip", arguments: {
    project, asset: "cliff-jump", from: 1, to: 6, props: "Change the hat.", estimate: true, model: "happywan", via: "fal", quality: "final",
  } });
  const [{ text }] = result.content as [{ text: string }];
  expect(text).toMatch(/HappyWan on fal.*\$2.00/);
  expect(text).toContain("0.2s");
});

it("reports a lost lock and describes Tein's voice reference as the real adapter does", async () => {
  const plan = await preview("plan_generation", {
    op: "video", model: "seedance-2.5", via: "tein", seconds: 5, count: 1,
    prompt: "The guide calls out.", start: "viewpoint-us", audioRefs: [{ kind: "asset", asset: "cliff-jump", role: "voice", from: 0, to: 6.2 }],
  });
  expect(plan.plans[0], JSON.stringify(plan)).toMatchObject({ ok: true });
  expect(plan.plans[0].warnings.join(" ")).toMatch(/start is not locked/);
  expect(plan.plans[0].told).toMatch(/reference video/i);
  expect(plan.plans[0].referenceVideoSeconds).toBe(7);
  expect(plan.estimatedUsd).toBeCloseTo((plan.plans[0].seconds + 7) * 0.0809, 3);
});

it("checks hand-written reference numbers against the packed inputs without rewriting the prompt", async () => {
  const prompt = "Match @Image1. The subject in @Image2 turns towards @Audio1.";
  const plan = await preview("plan_generation", {
    op: "video", model: "seedance-2.5", via: "fal", seconds: 5, count: 1,
    prompt, rawPrompt: true, refs: ["viewpoint-us"],
  });
  expect(plan.plans[0].told).toContain(prompt);
  const issue = plan.plans[0].lint.find((l: { id: string }) => l.id === "missing-reference");
  expect(issue.message).toMatch(/@Image2.*@Audio1/);
  expect(issue.message).not.toContain("@Image1");
});

it("shows the still model recipe and catches provider-added words over the prompt cap", async () => {
  const image = await preview("plan_generation", { op: "image", prompt: "A sunlit station.", model: "nano-banana", count: 1, via: "fal" });
  expect(image.plans[0], JSON.stringify(image)).toMatchObject({ ok: true, count: 1 });
  expect(image.plans[0].direction[0]).toMatch(/composition/i);
  const long = await preview("plan_generation", { op: "video", model: "magi-2", via: "higgsfield", prompt: "x".repeat(14999), refs: ["viewpoint-us"], seconds: 4 });
  expect(long.ready).toBe(false);
  expect(long.plans[0].error).toMatch(/15,000/);
});

it("previews the whole score and a loopable sound without an ElevenLabs connection", async () => {
  const music = await preview("generate_music", { preview: true, prompt: "Muted brass, 96 BPM", fromCut: true });
  expect(music).toMatchObject({ preview: true, instrumental: true, seconds: 31 });
  expect(music.prompt).toMatch(/Muted brass.*2[7-9]\.\ds:/);
  expect(music.prompt).toContain("15.48s (Leaves the rock)");
  const fx = await preview("generate_sfx", { preview: true, prompt: "Distant surf", loop: true, seconds: 8 });
  expect(fx.input).toEqual({ text: "Distant surf", loop: true, duration_seconds: 8, prompt_influence: 0.5 });
});
