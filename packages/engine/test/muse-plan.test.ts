import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { canEnableMuseVideo, museCodeImagePrompt, planImage, planStates, planVideo } from "../src/plans.ts";

const settings = vi.hoisted(() => ({ museCodeVideo: false }));
vi.mock("../src/settings.ts", async (load) => ({ ...await load<typeof import("../src/settings.ts")>(), readSettings: () => ({ make: settings }) }));

// Exercise the real stdio client with an isolated, offline CLI. Even a failed lookup
// cannot launch a system installation.
vi.mock("../src/platform.ts", async (load) => ({
  ...await load<typeof import("../src/platform.ts")>(),
  launch: (file: string, args: string[]) => {
    if (file !== join(root, "bin", process.platform === "win32" ? "muse.exe" : "muse")) throw new Error("Unexpected CLI");
    return { command: process.execPath, args: [join(root, "cli.cjs"), ...args] };
  },
}));

const fakeMuse = `
const fs = require("node:fs"), path = require("node:path");
const { version, mode } = JSON.parse(fs.readFileSync(path.join(__dirname, "fixture.json")));
if (process.env.META_API_KEY || process.env.MODEL_API_KEY || process.env.MUSE_AUTH_PATH) process.exit(1);
const args = process.argv.slice(2);
if (args[0] === "--version") { console.log("Muse Code " + version); process.exit(0); }
if (args[0] === "plugins") {
  const id = args[2];
  const enabled = id === "meta-image-generation" || mode !== "disabled" || process.env.MUSE_EXPERIMENTAL_META_VIDEO_GENERATION_PLUGIN === "on";
  console.log(JSON.stringify({ id, builtin: true, gate: { enabled } }));
  process.exit(0);
}
if (args[0] === "usage") {
  console.log(JSON.stringify(mode === "empty" ? { allowance: null, reason: "server_sent_no_usage" }
    : mode === "key" ? { allowance: null, reason: "api_key" } : { allowance: { tier: "Muse Code Power Usage" } }));
  process.exit(0);
}
const record = (name, value) => fs.writeFileSync(path.join(__dirname, name), JSON.stringify(value));
if (args[0] === "serve") {
  record("serve", true);
  require("node:readline").createInterface({ input: process.stdin }).on("line", line => {
    const { method, id, params } = JSON.parse(line);
    const reply = result => console.log(JSON.stringify({ id, result }));
    if (method === "initialize") return reply({ serverInfo: { version } });
    if (method === "account/read") return reply({ state: mode === "key" ? "apiKey" : "accountLogin" });
    if (method === "usage/refresh") return reply({ subscriptionActive: mode !== "inactive" });
    if (method === "session/start") return reply({ session: { sessionId: "s" } });
    const notify = (event) => console.log(JSON.stringify({ method: event, params: { sessionId: "s" } }));
    if (method === "turn/start") {
      record("turn", params.input);
      reply({});
      notify("approval/requested");
    }
    if (method === "approval/listPending") return reply({ approvals: [{ approvalId: "a", toolName: "image_generation", availableChoices: [{ choiceId: "once", decision: "approved" }] }] });
    if (method === "approval/decide") {
      record("decision", params.choiceId);
      fs.mkdirSync("generated_images");
      fs.writeFileSync("generated_images/old.png", "result");
      reply({});
      notify("turn/completed");
    }
  });
} else if (args[0] === "exec") {
  record("exec", { args, work: process.cwd(), web: process.env.MUSE_ENABLE_WEB_TOOLS });
  const data = JSON.parse(fs.readFileSync(args[args.indexOf("--prompt-file") + 1], "utf8").split("\\n\\n").at(-1));
  const tool = mode === "shell" ? "shell" : data.duration ? "video_generation" : "image_generation";
  record("turn", { data, files: fs.readdirSync(".").sort() });
  if (mode === "extra") data.reference_image_paths = ["../secret.jpg"];
  if (mode === "duration") data.duration++;
  if (mode === "rewrite") data.prompt = "some other scene";
  if (mode === "lost") process.exit(2);
  const hooks = JSON.parse(args.find(x => x.startsWith("hooks=")).slice(6));
  const call = hook_event_name => {
    const input = JSON.stringify({ hook_event_name, model_provider: "meta", tool_name: tool, tool_input: data, tool_use_id: "one" });
    const command = hooks[hook_event_name][0].hooks[0].command;
    const result = require("node:child_process").spawnSync(command, { shell: true, input, encoding: "utf8" });
    if (result.status !== 0) process.exit(1);
    return result.stdout;
  };
  call("PreToolUse");
  if (mode === "repeat") call("PreToolUse");
  const permission = JSON.parse(call("PermissionRequest"));
  record("decision", permission.hookSpecificOutput.decision.behavior);
  const video = tool === "video_generation";
  const dir = video ? "generated_videos" : "generated_images";
  fs.mkdirSync(dir);
  const out = path.join(dir, video ? "clip.mp4" : "still.png");
  if (mode === "link") fs.linkSync(path.join(__dirname, "fixture.json"), out);
  else fs.writeFileSync(out, "result");
  if (mode !== "no-receipt") {
    console.log(JSON.stringify({ payload_type: "tool.result", payload: { correlation_facts: { outcome: "success", tool_name: tool } } }));
  }
  process.exitCode = 1; // The one-model-step cap ends the CLI after its tool result.
}
`;

let root: string;
const fixture = (mode = "ok", version = "1.5.0") => writeFileSync(join(root, "fixture.json"), JSON.stringify({ mode, version }));
const read = (file: string) => JSON.parse(readFileSync(join(root, file), "utf8"));
const media = (file: string) => {
  const path = join(root, file);
  writeFileSync(path, "input");
  return path;
};
const gate = (gates: Record<string, boolean>) => writeFileSync(join(root, "muse", "feature-config", "test.json"), JSON.stringify({ gates }));
const video = { prompt: "Restyle @Video1 using @Image1", seconds: 6, aspect: "3:4" };

beforeEach(() => {
  settings.museCodeVideo = false;
  root = mkdtempSync(join(tmpdir(), "muse-plan-test-"));
  for (const key of ["XDG_CONFIG_HOME", "XDG_DATA_HOME", "CODEX_HOME", "GEMINI_HOME"]) vi.stubEnv(key, root);
  mkdirSync(join(root, "bin"));
  vi.stubEnv("PATH", join(root, "bin"));
  for (const key of ["META_API_KEY", "MODEL_API_KEY", "MUSE_AUTH_PATH"]) vi.stubEnv(key, "must-not-pass");
  vi.stubEnv("MUSE_EXPERIMENTAL_META_VIDEO_GENERATION_PLUGIN", undefined);
  mkdirSync(join(root, "muse", "feature-config"), { recursive: true });
  writeFileSync(join(root, "muse", "auth.json"), JSON.stringify({ providers: { meta: { subs_active: true } } }));
  writeFileSync(join(root, "bin", process.platform === "win32" ? "muse.exe" : "muse"), "");
  writeFileSync(join(root, "cli.cjs"), fakeMuse);
  fixture();
});

afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true, maxRetries: 5 });
});

describe("Muse Code plan", () => {
  it("keeps legacy images on earlier versions and blocks Muse 2 before launching a session", async () => {
    fixture("ok", "1.4.28");
    gate({ meta_image_generation_plugin: true });
    const state = planStates()["muse-code"]!;
    expect(state.state).toBe("ready");
    expect(Object.keys(state.endpoints!).sort()).toEqual(["muse-image-2.0", "muse-video-2.0"]);
    await expect(planVideo("muse-code", video)).rejects.toThrow("1.5.0");
    expect(existsSync(join(root, "serve"))).toBe(false);
    await expect(planImage("muse-code", { prompt: "Sunset", endpoint: "muse-image-1.0", refs: [media("sea.jpg")] })).resolves.toMatchObject({ contentType: "image/png" });
    expect(read("turn")[1]).toEqual({ type: "image", mediaType: "image/jpeg", base64Data: Buffer.from("input").toString("base64") });
    expect(read("decision")).toBe("once");
    expect(existsSync(join(root, "exec"))).toBe(false);
  });

  it("honors per-tool account gates and returns a single still from the native image tool", async () => {
    fixture("disabled");
    expect(Object.keys(planStates()["muse-code"]!.endpoints!).sort()).toEqual(["muse-image-1.0", "muse-video-2.0"]);
    expect(canEnableMuseVideo()).toBe(true);
    await expect(planVideo("muse-code", video)).rejects.toThrow("enabled");
    settings.museCodeVideo = true;
    expect(canEnableMuseVideo()).toBe(false);
    expect(planStates()["muse-code"]!.endpoints?.["muse-video-2.0"]).toBeUndefined();
    vi.stubEnv("MUSE_EXPERIMENTAL_META_VIDEO_GENERATION_PLUGIN", "off");
    expect(planStates()["muse-code"]!.endpoints?.["muse-video-2.0"]).toBeDefined();
    vi.stubEnv("MUSE_EXPERIMENTAL_META_VIDEO_GENERATION_PLUGIN", "on");
    expect(planStates()["muse-code"]!.endpoints?.["muse-video-2.0"]).toBeUndefined();
    const out = await planImage("muse-code", { prompt: "A boat", aspect: "3:2", endpoint: "muse-image-2.0", refs: [media("sea.jpg")] });
    expect(out.contentType).toBe("image/png");
    expect(read("exec").args).not.toContain("--disable-write");
    expect(read("turn").data).toMatchObject({ prompt: expect.stringContaining("3:2"), image_paths: ["image1.jpg"] });
    expect(museCodeImagePrompt(read("turn").data.prompt, "3:2")).toBe(read("turn").data.prompt);
  });

  it("doesn't start a turn on a stale sign-in, missing subscription or API-key account", async () => {
    fixture("key");
    await expect(planVideo("muse-code", video)).rejects.toMatchObject({ final: true });
    fixture("inactive");
    await expect(planVideo("muse-code", video)).rejects.toThrow("active subscription");
    rmSync(join(root, "muse", "auth.json"));
    expect(planStates()["muse-code"]!.state).toBe("missing");
    await expect(planImage("muse-code", { prompt: "Boat" })).rejects.toThrow("subscription");
    expect(existsSync(join(root, "turn"))).toBe(false);
  });

  it("respects a disabled native plugin even with the per-run switch", async () => {
    fixture("disabled");
    writeFileSync(join(root, "muse", "settings.json"), JSON.stringify({ schema_version: 1, plugins: { activation: { "meta-video-generation": false } } }));
    expect(canEnableMuseVideo()).toBe(false);
    settings.museCodeVideo = true;
    await expect(planVideo("muse-code", video)).rejects.toThrow("enabled");
    expect(existsSync(join(root, "serve"))).toBe(false);
  });

  it("stages ordered media, approves once, and cleans up after the first completed tool", async () => {
    fixture("empty");
    const out = await planVideo("muse-code", { ...video, refs: [media("sea.jpg"), media("sky.png")], videos: [media("wave.mp4")], audio: [media("voice.wav")], previous: media("prior.mp4") });
    expect(out).toEqual({ bytes: Buffer.from("result"), contentType: "video/mp4" });
    expect(read("turn")).toEqual({
      data: { operation: "generate", duration: 6, ratio: "3:4", prompt: video.prompt, reference_image_paths: ["image1.jpg", "image2.png"],
        reference_video_paths: ["video1.mp4"], previous_video_path: "previous1.mp4", reference_audio_paths: ["audio1.wav"] },
      files: ["audio1.wav", "image1.jpg", "image2.png", "previous1.mp4", "video1.mp4"],
    });
    expect(read("decision")).toBe("allow");
    const { args, web, work } = read("exec");
    expect(args).toEqual(expect.arrayContaining(["--disable-shell", "--disable-web-tools", "--provider", "meta", "--contributor-mode", "off", "--approval-judge", "--no-parallel-tool-calls", "--no-session-log", "--max-model-steps", "1"]));
    expect(web).toBe("0");
    expect(existsSync(work)).toBe(false);
  });

  it.each(["shell", "repeat", "extra", "duration", "rewrite", "link", "lost", "no-receipt"])("stops on %s without a retry", async (mode) => {
    fixture(mode);
    await expect(planVideo("muse-code", video)).rejects.toMatchObject({ final: true });
    if (!["link", "no-receipt"].includes(mode)) expect(existsSync(join(root, "decision"))).toBe(false);
    expect(existsSync(read("exec").work)).toBe(false);
  });
});
