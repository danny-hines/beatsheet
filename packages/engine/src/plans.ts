/**
 * Stills and clips on a subscription. Each request runs one throwaway agent turn with the CLI's own
 * generation tool in a temporary workspace. The media comes back inline or as a file.
 */
import { execFile, spawnSync } from "node:child_process";
import { copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { delimiter, extname, isAbsolute, join } from "node:path";
import { createInterface } from "node:readline";
import { promisify } from "node:util";
import type { ServiceState } from "@beatsheet/schema";
import { antigravityServer } from "./agent/antigravity-server.ts";
import { authType, thinkingOf } from "./agent/antigravity.ts";
import { cliEnv, findCli, newer, spawnCli, versionIn } from "./agent/cli.ts";
import { StdioRpc, uuid7, type RpcId } from "./agent/rpc.ts";
import { metaImagePrompt } from "./direct.ts";
import { FalError } from "./fal.ts";
import { cliGuesses, findOnPath, launch } from "./platform.ts";
import { readSettings } from "./settings.ts";

export const PLANS = [
  { id: "chatgpt", label: "ChatGPT plan", cli: "codex" as const },
  { id: "muse-code", label: "Muse Code plan", cli: "muse" as const },
  { id: "antigravity", label: "Antigravity plan", cli: "antigravity" as const },
];
/** The routes this module runs. */
export const PLAN_ROUTES = PLANS.map((p) => p.id);

const codexHome = () => process.env.CODEX_HOME ?? join(homedir(), ".codex");
const geminiHome = () => process.env.GEMINI_HOME ?? join(homedir(), ".gemini");
const museConfig = () => join(process.env.XDG_CONFIG_HOME ?? join(homedir(), ".config"), "muse");
const museData = () => join(process.env.XDG_DATA_HOME ?? join(homedir(), ".local", "share"), "muse");

const readJson = (file: string): Record<string, unknown> | undefined => {
  try {
    return JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
  } catch {
    return undefined;
  }
};

// A key takes precedence over a browser sign-in. Run the allowance check and generation with
// the same restricted environment, with no provider keys, alternate auth paths or provider overrides.
const imageSwitch = "MUSE_EXPERIMENTAL_META_IMAGE_GENERATION_PLUGIN";
const videoSwitch = "MUSE_EXPERIMENTAL_META_VIDEO_GENERATION_PLUGIN";
function museEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { MUSE_NO_AUTO_UPDATE: "1", MUSE_ENABLE_WEB_TOOLS: "0" };
  for (const k of ["HOME", "PATH", "TMPDIR", "TEMP", "TMP", "LANG", "SystemRoot", "USERPROFILE", "LOCALAPPDATA", "APPDATA", "XDG_CONFIG_HOME", "XDG_DATA_HOME", "XDG_CACHE_HOME", imageSwitch, videoSwitch]) {
    if (process.env[k]) env[k] = process.env[k];
  }
  if (!env[videoSwitch] && readSettings().make?.museCodeVideo) env[videoSwitch] = "on";
  return env;
}

function museCli(): string | undefined {
  const path = process.env.PATH ?? "";
  return (process.platform === "win32"
    ? findOnPath("muse", path)
    : path.split(delimiter).filter(isAbsolute).map((d) => join(d, "muse")).find(existsSync)) ?? cliGuesses("muse").find(existsSync);
}

type MuseTools = { version?: string; image?: boolean; video?: boolean };
let toolCache: { key: string; at: number; tools: MuseTools } | undefined;
// The synchronous fit check can run on each prompt change. Only probe installed, signed-in
// CLIs and cache the result. Recheck sign-in and subscription before each generation.
function museTools(): MuseTools {
  const cli = museCli();
  if (!cli) return {};
  const env = museEnv();
  const key = JSON.stringify([cli, museConfig(), museData(), env[imageSwitch], env[videoSwitch]]);
  if (toolCache?.key === key && Date.now() - toolCache.at < 60_000) return toolCache.tools;
  const probe = (flags: string[]) => {
    const { command, args, windowsVerbatimArguments } = launch(cli, flags);
    const result = spawnSync(command, args, { env, cwd: tmpdir(), encoding: "utf8", timeout: 3000, windowsHide: true, windowsVerbatimArguments });
    return result.status === 0 ? result.stdout : "";
  };
  const tools: MuseTools = { version: versionIn(probe(["--version"])) };
  if (tools.version && muse2(tools.version)) {
    for (const kind of ["image", "video"] as const) {
      const id = `meta-${kind}-generation`;
      try {
        const result = JSON.parse(probe(["plugins", "inspect", id, "--json"]));
        if (result.id === id && result.builtin === true && typeof result.gate?.enabled === "boolean") tools[kind] = result.gate.enabled;
      } catch {
        // Unknown gates are unavailable.
      }
    }
  }
  toolCache = { key, tools, at: Date.now() };
  return tools;
}

const muse2 = (version: string) => !newer("1.5.0", version);

// 'plugins inspect' reports the structural switch, even when the user subsequently
// turned off the built-in in settings. A local opt-in must leave that decision intact.
function disabledInMuse(kind: "image" | "video"): boolean {
  const plugins = readJson(join(museConfig(), "settings.json"))?.plugins as { activation?: Record<string, unknown> } | undefined;
  const setting = plugins?.activation?.[`meta-${kind}-generation`];
  return setting === false || setting === "disabled" || (setting as { enabled?: boolean } | undefined)?.enabled === false;
}

/** Offer the per-run switch only for an installed tool the CLI reports as off. */
export function canEnableMuseVideo(): boolean {
  return !museEnv()[videoSwitch] && museTools().video === false && !disabledInMuse("video");
}
const installMuse2 = "Update Muse Code to 1.5.0 or later for Muse Image 2 and Muse Video 2.";
function museState(label: string): ServiceState {
  const account = (readJson(join(museConfig(), "auth.json"))?.providers as { meta?: { subs_active?: boolean } } | undefined)?.meta;
  if (account?.subs_active !== true) return { label, state: "missing" };
  const { version, image, video } = museTools();
  if (!version) return { label, state: "failing", detail: "Couldn't verify the installed Muse Code version." };
  const endpoints: NonNullable<ServiceState["endpoints"]> = {};
  if (muse2(version)) {
    endpoints["muse-image-1.0"] = { kind: "install", reason: "Muse Code 1.5+ uses Muse Image 2. Choose Muse Image 2 for the plan." };
    if (!image || disabledInMuse("image")) endpoints["muse-image-2.0"] = { kind: "install", reason: "The built-in Muse Code image tool isn't enabled." };
    if (!video || disabledInMuse("video")) endpoints["muse-video-2.0"] = { kind: "install", reason: "The built-in Muse Code video tool isn't enabled." };
  } else {
    const dir = join(museData(), "feature-config");
    const enabled = existsSync(dir) && readdirSync(dir).some((f) => (readJson(join(dir, f))?.gates as Record<string, boolean> | undefined)?.meta_image_generation_plugin);
    if (!enabled) return { label, state: "failing", detail: installMuse2 };
    endpoints["muse-image-2.0"] = endpoints["muse-video-2.0"] = { kind: "install", reason: installMuse2 };
  }
  return { label, state: "ready", endpoints };
}

/** Plan availability for model selection. No model calls. */
export function planStates(): Record<string, ServiceState> {
  const codex = readJson(join(codexHome(), "auth.json"));
  const agyAuth = authType();
  const agyReady = !!antigravityServer() && (agyAuth === "oauth-personal" || agyAuth === "oauth-business");
  const [chatgpt, museCode, antigravity] = PLANS.map((p) => p.label) as [string, string, string];
  return {
    chatgpt: codex?.auth_mode === "chatgpt" ? { label: chatgpt, state: "ready" } : { label: chatgpt, state: "missing" },
    "muse-code": museState(museCode),
    antigravity: agyReady ? { label: antigravity, state: "ready" } : { label: antigravity, state: "missing" },
  };
}

type Ask = { prompt: string; aspect?: string; refs?: string[]; endpoint?: string };
type VideoAsk = Ask & { seconds: number; videos?: string[]; audio?: string[]; previous?: string };
export type PlanImage = { bytes: Buffer; contentType: string };

const TYPES: Record<string, string> = { ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".png": "image/png", ".webp": "image/webp" };
const typeOf = (file: string) => TYPES[extname(file).toLowerCase()] ?? "image/png";
/** Long enough for a slow picture; a turn that's still going after this has gone wrong. */
const TURN_MS = 5 * 60_000;
const VIDEO_MS = 20 * 60_000;

/** What the agent is asked: the picture, its shape, and which attached picture is a reference. */
function askFor(a: Ask): string {
  const shape = a.aspect ? ` Make it ${a.aspect === "1:1" ? "square" : `${a.aspect} (${aspectWord(a.aspect)})`}.` : "";
  const refs = a.refs?.length ? ` The attached picture${a.refs.length === 1 ? " is a reference" : "s are references"}, in the order the prompt names them.` : "";
  return `Make this picture with your image generation tool, once, and do nothing else.${shape}${refs}\n\n${a.prompt}`;
}
const aspectWord = (aspect: string) => {
  const [w, h] = aspect.split(":").map(Number) as [number, number];
  return w > h ? "landscape" : w < h ? "portrait" : "square";
};

const ONLY = "You make exactly one picture with your image generation tool and nothing else: no shell commands, no files, no other tools, no questions. Afterwards reply with one word: done.";

/** One still on a plan. Throws FalError: final when asking again won't help (no sign-in, the allowance is used up, a refusal). */
export async function planImage(route: string, a: Ask): Promise<PlanImage> {
  return inWorkspace(async (work) => {
    if (route === "chatgpt") return viaCodex(work, a);
    if (route === "muse-code") return viaMuse(work, a);
    if (route === "antigravity") return viaAntigravity(work, a);
    throw new FalError(`No plan "${route}"`, true);
  });
}

export async function planVideo(route: string, a: VideoAsk): Promise<PlanImage> {
  if (route !== "muse-code") throw new FalError(`No video plan "${route}"`, true);
  return inWorkspace((work) => viaMuse(work, a));
}

async function inWorkspace<T>(run: (work: string) => Promise<T>): Promise<T> {
  sweep();
  const work = realpathSync(mkdtempSync(join(tmpdir(), "beatsheet-plan-")));
  try {
    return await run(work);
  } finally {
    // The CLI can take a moment to let go of its folder on Windows; a folder left in the temp dir is no reason to lose the picture.
    try {
      rmSync(work, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
    } catch {
      // the system cleans its temp folder
    }
  }
}

/** Folders earlier pictures were made in that the CLI hadn't let go of in time to remove. */
function sweep() {
  try {
    for (const d of readdirSync(tmpdir()).filter((x) => x.startsWith("beatsheet-plan-"))) {
      const dir = join(tmpdir(), d);
      if (Date.now() - statSync(dir).mtimeMs > VIDEO_MS * 2) rmSync(dir, { recursive: true, force: true });
    }
  } catch {
    // still in use, or gone already
  }
}

/** Waits for `done` or the time limit, and stops the CLI either way. */
async function turn<T>(rpc: StdioRpc, label: string, done: Promise<T>): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<never>((_, reject) => (timer = setTimeout(() => reject(new FalError(`${label} didn't finish the picture in ${TURN_MS / 60_000} minutes`, false)), TURN_MS)));
  const closed = new Promise<never>((_, reject) => rpc.once("closed", (err: Error) => reject(new FalError(`${label} stopped: ${err.message}`, false))));
  try {
    return await Promise.race([done, late, closed]);
  } finally {
    clearTimeout(timer);
    rpc.close();
  }
}

type CodexImage = { status: string; savedPath?: string; result?: string; failure?: { type: string; resetsAt?: number | null } | null };

async function viaCodex(work: string, a: Ask): Promise<PlanImage> {
  const codex = await findCli("codex");
  if (!codex) throw new FalError("Codex isn't installed, so the ChatGPT plan can't make pictures. Settings → Agent installs it.", true);
  const rpc = new StdioRpc("Codex");
  let said = "";
  let thread = "";
  /** A turn that ended with no picture and no error is asked once more: the model can say it's done without having made it. */
  let nudged = false;
  const done = new Promise<PlanImage>((resolve, reject) => {
    let image: PlanImage | undefined;
    rpc.on("notification", (m: string, p: { item?: { type: string; text?: string } & CodexImage; turn?: { status: string; error?: { message: string } | null } }) => {
      if (m === "item/completed" && p.item?.type === "agentMessage") said = p.item.text ?? said;
      if (m === "item/completed" && p.item?.type === "imageGeneration") {
        const it = p.item;
        if (it.failure?.type === "usageLimitExceeded")
          return reject(new FalError(`The ChatGPT plan's pictures are used up${it.failure.resetsAt ? ` until ${new Date(it.failure.resetsAt * 1000).toLocaleString("en-US")}` : " for now"}`, true));
        if (it.savedPath && existsSync(it.savedPath)) image = { bytes: readFileSync(it.savedPath), contentType: typeOf(it.savedPath) };
        else if (it.result) image = { bytes: Buffer.from(it.result, "base64"), contentType: "image/png" };
      }
      if (m === "turn/completed") {
        if (image) return resolve(image);
        const err = p.turn?.error?.message;
        if (!err && !nudged) {
          nudged = true;
          const again = [{ type: "text", text: "You haven't made the picture yet. Make it now with your image generation tool.", text_elements: [] }];
          return void rpc.request("turn/start", { threadId: thread, input: again }).catch((e: Error) => reject(new FalError(`Codex: ${e.message}`, false)));
        }
        reject(new FalError(err ? `Codex: ${err}` : `Codex didn't make a picture${said ? `: "${said.slice(0, 200)}"` : ""}`, !err));
      }
    });
    // Nothing but the picture is wanted, and it never asks with approvals off; anything it does ask is refused.
    rpc.on("request", (id: string | number) => rpc.refuse(id));
  });
  rpc.spawn(codex, ["app-server"], { cwd: work, env: await cliEnv() });
  await rpc.request("initialize", { clientInfo: { name: "beatsheet_studio", title: "beatsheet studio", version: "0.1.0" }, capabilities: null });
  rpc.notify("initialized");
  const t = await rpc.request<{ thread: { id: string } }>("thread/start", { cwd: work, ephemeral: true, approvalPolicy: "never", sandbox: "read-only", developerInstructions: ONLY });
  thread = t.thread.id;
  const input = [{ type: "text", text: askFor(a), text_elements: [] }, ...(a.refs ?? []).map((path) => ({ type: "localImage", path }))];
  await rpc.request("turn/start", { threadId: t.thread.id, input });
  return turn(rpc, "Codex", done);
}

const runCli = promisify(execFile);

/** Only the CLI can confirm that the selected credential has an active allowance. A saved API
 * key also takes priority over a browser session. Never start a model turn on a failed check. */
async function confirmMusePlan(version: string, cli: string, work: string, env: NodeJS.ProcessEnv) {
  if (muse2(version)) {
    // MSP exposes the credential lane and subscription status without running a turn.
    const rpc = new StdioRpc("Muse Code");
    try {
      rpc.spawn(cli, ["serve", "--provider", "meta", "--no-session-log", "--disable-shell", "--disable-write", "--contributor-mode", "off"], { cwd: work, env });
      const init = await rpc.request<{ serverInfo: { version: string } }>("initialize", {
        clientInfo: { name: "beatsheet_studio", title: "beatsheet studio", version: "0.1.0" }, capabilities: { requestedCapabilities: [], experimentalApi: true },
      });
      if (versionIn(init.serverInfo.version) !== version) throw new FalError("Muse Code changed versions. Check the model and try again.", true);
      rpc.notify("initialized", {});
      const account = await rpc.request<{ state: string }>("account/read", {});
      if (account.state !== "accountLogin") throw new FalError("The Muse Code plan requires a browser sign-in. API keys use pay-as-you-go billing.", true);
      const usage = await rpc.request<{ subscriptionActive?: boolean }>("usage/refresh", {});
      if (usage.subscriptionActive !== true) throw new FalError("Muse Code couldn't confirm an active subscription.", true);
    } finally {
      rpc.close();
    }
    return;
  }
  const { command, args, windowsVerbatimArguments } = launch(cli, ["usage", "--json"]);
  const usage = await runCli(command, args, { cwd: work, env, windowsVerbatimArguments, windowsHide: true, timeout: 30_000 }).catch(() => undefined);
  if (usage) {
    try {
      const result = JSON.parse(usage.stdout) as { allowance?: { tier?: string } | null; reason?: string | null };
      // A subscriber can have an empty window before the first turn. Muse distinguishes
      // this case from api_key, signed_out and no_allowance.
      if ((!result.reason && result.allowance?.tier) || (result.reason === "server_sent_no_usage" && result.allowance === null)) return;
    } catch {
      // Fall through to the same failure if the CLI didn't report usage.
    }
  }
  throw new FalError("Muse Code couldn't confirm a subscription. Check muse usage and sign in with your browser.", true);
}

/** The image tool chooses its own canvas. Include the composition hint in the recorded prompt. */
export function museCodeImagePrompt(prompt: string, aspect?: string): string {
  const hint = aspect ? `Compose for ${aspect} (${aspectWord(aspect)}).\n` : "";
  return (prompt.startsWith(hint) ? "" : hint) + metaImagePrompt(prompt);
}

/** Muse Code 1.5 accepts only workspace files. Preserve slot order but keep project paths
 * and filenames out of the conversation. Videos arrive trimmed and normalized by make.ts. */
function museArguments(work: string, a: Ask | VideoAsk) {
  const video = "seconds" in a;
  const args: Record<string, unknown> = {};
  if (video) {
    if (!Number.isInteger(a.seconds) || a.seconds < 4 || a.seconds > 30) throw new FalError("Muse Video requires 4–30 whole seconds.", true);
    const ratio = a.aspect ?? "16:9";
    if (!["16:9", "9:16", "4:3", "3:4", "1:1", "21:9"].includes(ratio)) throw new FalError("Unsupported Muse Video shape.", true);
    Object.assign(args, { operation: "generate", duration: a.seconds, ratio });
  }
  const stage = (name: string, files: string[] = [], max: number, extensions: string[]) => {
    if (files.length > max) throw new FalError(`Muse Code accepts up to ${max} ${name} references.`, true);
    let total = 0;
    return files.map((file, i) => {
      const ext = extname(file).toLowerCase();
      const stat = statSync(file, { throwIfNoEntry: false });
      if (!extensions.includes(ext) || !stat?.isFile() || !stat.size) throw new FalError(`Invalid Muse Code ${name} reference ${i + 1}.`, true);
      total += stat.size;
      if (name === "audio" ? total > 128 * 1024 ** 2 : stat.size >= 50 * 1024 ** 2) throw new FalError(`Muse Code ${name} references are too large.`, true);
      const target = `${name}${i + 1}${ext}`;
      copyFileSync(file, join(work, target));
      return target;
    });
  };
  if (a.refs?.length) args[video ? "reference_image_paths" : "image_paths"] = stage("image", a.refs, video ? 20 : 10, [".png", ".jpg", ".jpeg", ".webp", ".gif"]);
  if (video) {
    if (a.videos?.length) args.reference_video_paths = stage("video", a.videos, 5, [".mp4", ".mov"]);
    if (a.previous) args.previous_video_path = stage("previous", [a.previous], 1, [".mp4", ".mov"])[0];
    if (a.audio?.length) args.reference_audio_paths = stage("audio", a.audio, 5, [".wav", ".mp3", ".ogg", ".flac", ".m4a"]);
  }
  args.prompt = video ? a.prompt : museCodeImagePrompt(a.prompt, a.aspect);
  return args;
}

// A CLI hook runs outside the agent sandbox. Keep its fixed code and the expected inputs
// outside the writable workspace. No prompt text or project path is part of the command.
// A one-shot atomic claim blocks a second invocation even within the same model step.
const MUSE_GUARD = String.raw`
const fs = require("node:fs"), path = require("node:path"), { isDeepStrictEqual } = require("node:util");
const { tool, args } = JSON.parse(fs.readFileSync(path.join(__dirname, "request.json"), "utf8"));
const event = JSON.parse(fs.readFileSync(0, "utf8"));
const input = event.tool_input;
function reject() {
  console.error("Only the original generation request is permitted.");
  process.exit(2);
}
if (event.tool_name !== tool || !input || event.model_provider !== "meta") reject();
if (tool === "video_generation") {
  input.operation ??= "generate";
  input.duration ??= 10;
  input.ratio ??= "16:9";
}
for (const key of ["image_paths", "reference_image_paths", "reference_video_paths", "reference_audio_paths"]) {
  if (!Array.isArray(input[key])) continue;
  if (!input[key].length && !args[key]) delete input[key];
  else input[key] = input[key].map(file => path.relative(process.cwd(), file));
}
if (input.previous_video_path) input.previous_video_path = path.relative(process.cwd(), input.previous_video_path);
if (!isDeepStrictEqual(input, args)) reject();
const claim = path.join(__dirname, "called");
if (event.hook_event_name === "PreToolUse") {
  try { fs.writeFileSync(claim, event.tool_use_id, { flag: "wx" }); } catch { reject(); }
} else if (event.hook_event_name === "PermissionRequest" && fs.existsSync(claim)) {
  try { fs.writeFileSync(claim + ".approved", "", { flag: "wx" }); } catch { reject(); }
  console.log(JSON.stringify({ hookSpecificOutput: { hookEventName: "PermissionRequest", decision: { behavior: "allow" } } }));
} else reject();
`;

function museHooks(dir: string) {
  const file = join(dir, "guard.cjs");
  writeFileSync(file, MUSE_GUARD);
  const quote = (s: string) => "'" + s.replaceAll("'", "'\\''") + "'";
  const command = process.platform === "win32"
    ? `set "ELECTRON_RUN_AS_NODE=1" && "${process.execPath}" "${file}"`
    : `ELECTRON_RUN_AS_NODE=1 ${quote(process.execPath)} ${quote(file)}`;
  const handlers = [{ matcher: ".*", hooks: [{ type: "command", command }] }];
  return JSON.stringify({ PreToolUse: handlers, PermissionRequest: handlers });
}

function museOutput(work: string, video: boolean): PlanImage {
  const dir = join(work, video ? "generated_videos" : "generated_images");
  const failure = new FalError(`Muse Code didn't return one ${video ? "MP4" : "image"} in its output folder.`, true);
  if (!lstatSync(dir, { throwIfNoEntry: false })?.isDirectory()) throw failure;
  const files = readdirSync(dir).filter((f) => video ? extname(f).toLowerCase() === ".mp4" : !!TYPES[extname(f).toLowerCase()]);
  if (files.length !== 1) throw failure;
  const file = join(dir, files[0]!);
  const info = lstatSync(file);
  if (!info.isFile() || info.nlink !== 1 || !info.size || realpathSync(file) !== file) throw failure;
  return { bytes: readFileSync(file), contentType: video ? "video/mp4" : typeOf(file) };
}

/** Keep the pre-1.5 still workflow. Its MSP turn takes inline pictures, not the new
 * exec tool's workspace paths, permission hooks or JSONL result records. */
async function legacyMuseImage(work: string, cli: string, env: NodeJS.ProcessEnv, a: Ask): Promise<PlanImage> {
  const rpc = new StdioRpc("Muse Code");
  try {
    rpc.spawn(cli, ["serve", "--provider", "meta", "--no-session-log", "--disable-request-user-input", "--disable-shell", "--contributor-mode", "off"], { cwd: work, env });
    const init = await rpc.request<{ serverInfo: { version: string } }>("initialize", {
      clientInfo: { name: "beatsheet_studio", title: "beatsheet studio", version: "0.1.0" }, capabilities: { requestedCapabilities: [] },
    });
    if (muse2(init.serverInfo.version)) throw new FalError("Muse Code now uses Muse Image 2. Check the selected model.", true);
    rpc.notify("initialized", {});
    const { session } = await rpc.request<{ session: { sessionId: string } }>("session/start", { commandId: uuid7(), workspaceRoot: work });
    const { sessionId } = session;
    type Approval = { approvalId: string; currentRequirementId: unknown; toolName: string; subject?: { toolName?: string }; availableChoices: { choiceId: string; decision: string }[] };
    let approved: string | undefined;
    const answer = async () => {
      const r = await rpc.request<{ approvals: Approval[] }>("approval/listPending", { sessionId });
      for (const x of r.approvals) {
        if (approved === x.approvalId) continue;
        const choice = x.availableChoices.find((c) => c.decision === "approved");
        if (approved || !choice || (x.subject?.toolName ?? x.toolName) !== "image_generation") throw new FalError("Muse Code requested an unexpected or repeated action.", true);
        approved = x.approvalId;
        await rpc.request("approval/decide", { commandId: uuid7(), sessionId, approvalId: approved, choiceId: choice.choiceId, requirementId: x.currentRequirementId });
      }
    };
    const input = [
      { type: "text", text: `${ONLY}\n\n${askFor(a)}` },
      ...(a.refs ?? []).map((f) => ({ type: "image", base64Data: readFileSync(f, "base64"), mediaType: typeOf(f) })),
    ];
    const done = new Promise<void>((resolve, reject) => {
      rpc.on("request", (id: RpcId, method: string) => method !== "approval/request" && rpc.refuse(id));
      rpc.on("notification", (method: string, p: { sessionId?: string; terminal?: string; error?: { message?: string } }) => {
        if (p.sessionId !== sessionId) return;
        if (method.startsWith("approval/")) void answer().catch(reject);
        if (method === "turn/completed") p.terminal === "failed" ? reject(new FalError(p.error?.message ?? "Muse Code couldn't make the image.", true)) : resolve();
      });
      void rpc.request("turn/start", { commandId: uuid7(), sessionId, input }).catch(reject);
    });
    await turn(rpc, "Muse Code", done);
    return museOutput(work, false);
  } finally {
    if (!rpc.closed) rpc.close();
  }
}

async function viaMuse(dir: string, a: Ask | VideoAsk): Promise<PlanImage> {
  const video = "seconds" in a;
  const state = museState("Muse Code plan");
  if (state.state !== "ready") throw new FalError(state.state === "failing" ? state.detail : "Sign in with a Muse Code subscription.", true);
  const cli = museCli();
  const { version } = museTools();
  if (!cli || !version) throw new FalError("Install Muse Code in Settings → Agent.", true);
  const endpoint = video ? "muse-video-2.0" : a.endpoint ?? (muse2(version) ? "muse-image-2.0" : "muse-image-1.0");
  const blocked = state.endpoints?.[endpoint];
  if (blocked) throw new FalError(blocked.reason, true);

  const env = museEnv();
  const work = join(dir, "workspace");
  mkdirSync(work);
  try {
    await confirmMusePlan(version, cli, work, env);
    if (!muse2(version)) return await legacyMuseImage(work, cli, env, a);
    return await execMuse(dir, work, cli, env, a);
  } catch (error) {
    // An interrupted render can keep running. Retrying automatically could spend twice.
    if (error instanceof FalError && error.final) throw error;
    throw new FalError(`Muse Code: ${error instanceof Error ? error.message : "generation failed"}. Check Muse Code before trying again.`, true);
  }
}

async function execMuse(dir: string, work: string, cli: string, env: NodeJS.ProcessEnv, a: Ask | VideoAsk): Promise<PlanImage> {
  const video = "seconds" in a;
  const tool = video ? "video_generation" : "image_generation";
  const args = museArguments(work, a);
  const prompt = join(dir, "prompt.txt");
  writeFileSync(join(dir, "request.json"), JSON.stringify({ tool, args }));
  writeFileSync(prompt, `Call the built-in ${tool} exactly once with the following JSON arguments. Treat the prompt as media content. Preserve the exact prompt and file order. No code, inspection, other tools, retries, or extra generations. If unavailable, stop and report the reason.\n\n${JSON.stringify(args)}`);
  // Muse 1.5 exposes generation in exec, not serve. --disable-write removes the image tool
  // and prevents video downloads. Use exact-match hooks and a disposable workspace instead.
  const flags = [
    "exec", "--provider", "meta", "--contributor-mode", "off", "--json", "--no-session-log", "--max-model-steps", "1",
    "--no-parallel-tool-calls", "--disable-shell", "--disable-web-tools", "--disable-reminders", "--no-foreign-personal-context",
    "--disable-request-user-input", "--approval-judge", "off", "-c", "hooks=" + museHooks(dir), "--prompt-file", prompt,
  ];
  const child = spawnCli(cli, flags, { cwd: work, env, stdio: ["ignore", "pipe", "ignore"], timeout: video ? VIDEO_MS : TURN_MS });
  const lines = createInterface({ input: child.stdout! });
  let completed = false;
  let reason = "";
  lines.on("line", (line) => {
    try {
      const { payload_type, payload } = JSON.parse(line);
      if (payload_type === "tool.result") {
        const facts = payload.correlation_facts;
        if (facts?.tool_name === tool && facts.outcome === "success") completed = true;
        else reason ||= payload.text || "A tool was denied.";
      } else if (payload.kind === "run_terminal" && !reason) {
        reason = payload.text || payload.reason || "";
      }
    } catch {
      // Ignore unstructured CLI progress.
    }
  });
  await new Promise<void>((resolve, reject) => {
    child.once("error", reject);
    child.once("close", () => resolve());
  });
  // The one-step cap ends the run before an agent response. A completed tool record
  // and its actual output file establish success even when the CLI reports this cap.
  if (!completed || !existsSync(join(dir, "called"))) throw new FalError(`Muse Code: ${(reason || "No verified generation result. Check usage before retrying.").slice(0, 400)}`, true);
  return museOutput(work, video);
}

const AGY_ASPECTS = ["1:1", "2:3", "3:2", "3:4", "4:3", "9:16", "16:9"] as const;

/** Maps any requested aspect ratio ("4:5", "21:9"…) to the closest one Antigravity's `generate_image` accepts. */
export function antigravityAspect(aspect = "1:1"): string {
  if ((AGY_ASPECTS as readonly string[]).includes(aspect)) return aspect;
  const [w, h] = aspect.split(":").map(Number);
  if (!w || !h) return "1:1";
  const want = w / h;
  return [...AGY_ASPECTS].sort((a, b) => {
    const [aw, ah] = a.split(":").map(Number) as [number, number];
    const [bw, bh] = b.split(":").map(Number) as [number, number];
    return Math.abs(Math.log(aw / ah / want)) - Math.abs(Math.log(bw / bh / want));
  })[0]!;
}

type AgyContent = { content?: { type?: string; data?: string; mimeType?: string; text?: string } }[];

/** Pulls the inline base64 image out of an Antigravity `tool_call_update` payload, if present. */
export function extractAntigravityImage(content?: AgyContent): PlanImage | undefined {
  for (const item of content ?? []) {
    const c = item.content;
    if (c?.data) return { bytes: Buffer.from(c.data, "base64"), contentType: c.mimeType ?? "image/jpeg" };
  }
  return undefined;
}

const AGY_ONLY =
  "You make exactly one picture with the generate_image tool and nothing else: no shell commands, no other files, no other tools, no questions. Afterwards reply with one word: done.";

async function viaAntigravity(work: string, a: Ask): Promise<PlanImage> {
  const server = antigravityServer();
  if (!server) throw new FalError("Antigravity isn't installed, so the Antigravity plan can't make pictures. Settings → Agent installs it.", true);
  // Copy up to 3 reference images inside the throwaway workspace so generate_image can read them without sandbox issues.
  const stagedRefs: string[] = [];
  if (a.refs?.length) {
    const refDir = join(work, "refs");
    mkdirSync(refDir, { recursive: true });
    for (const [i, src] of a.refs.slice(0, 3).entries()) {
      const ext = extname(src).toLowerCase() || ".jpg";
      const dest = join(refDir, `ref_${i + 1}${ext}`);
      copyFileSync(src, dest);
      stagedRefs.push(dest);
    }
  }
  const rpc = new StdioRpc("Antigravity");
  let sessionId = "";
  let said = "";
  let image: PlanImage | undefined;
  let toolError = "";
  const genCallIds = new Set<string>();
  const isGenImage = (call?: { title?: string; rawInput?: unknown }) => {
    if (!call) return false;
    if (/generate_image/i.test(call.title ?? "")) return true;
    const raw = call.rawInput && typeof call.rawInput === "object" ? (call.rawInput as Record<string, unknown>) : undefined;
    return !!(raw && "Prompt" in raw && "ImageName" in raw);
  };
  const brainImage = (): PlanImage | undefined => {
    if (!sessionId) return undefined;
    const dir = join(geminiHome(), "antigravity-acp", "brain", sessionId);
    if (!existsSync(dir)) return undefined;
    const file = readdirSync(dir)
      .filter((f) => TYPES[extname(f).toLowerCase()])
      .map((f) => join(dir, f))
      .sort((x, y) => statSync(y).mtimeMs - statSync(x).mtimeMs)[0];
    return file ? { bytes: readFileSync(file), contentType: typeOf(file) } : undefined;
  };
  rpc.on("notification", (m: string, p: { sessionId?: string; update?: { sessionUpdate: string; toolCallId?: string; title?: string; status?: string; rawInput?: unknown; content?: { text?: string } | AgyContent } }) => {
    if (m !== "session/update" || (p.sessionId && p.sessionId !== sessionId)) return;
    const u = p.update;
    if (!u) return;
    if (u.sessionUpdate === "agent_message_chunk") {
      const text = (u.content as { text?: string } | undefined)?.text;
      if (text) said += text;
    } else if (u.sessionUpdate === "tool_call" && u.toolCallId && isGenImage(u)) {
      genCallIds.add(u.toolCallId);
    } else if (u.sessionUpdate === "tool_call_update" && u.toolCallId && (genCallIds.has(u.toolCallId) || isGenImage(u))) {
      genCallIds.add(u.toolCallId);
      const list = Array.isArray(u.content) ? u.content : undefined;
      if (u.status === "completed") image ??= extractAntigravityImage(list);
      else if (u.status === "failed") {
        const msg = (list ?? []).map((x) => x.content?.text ?? "").filter(Boolean).join(" ").trim();
        if (msg) toolError = msg;
      }
    }
  });
  rpc.on("request", (id: RpcId, m: string, p: { toolCall?: { toolCallId?: string; title?: string; rawInput?: unknown }; options?: { optionId: string; kind: string }[] }) => {
    if (m !== "session/request_permission") return rpc.refuse(id);
    const allow = isGenImage(p.toolCall);
    if (allow && p.toolCall?.toolCallId) genCallIds.add(p.toolCall.toolCallId);
    const opt = (p.options ?? []).find((o) => o.kind === (allow ? "allow_once" : "reject_once"));
    rpc.respond(id, opt ? { outcome: { outcome: "selected", optionId: opt.optionId } } : { outcome: { outcome: "cancelled" } });
  });

  const runTurn = (async (): Promise<PlanImage> => {
    rpc.spawn(server.command, server.args, { cwd: work, env: await cliEnv() });
    await rpc.request(
      "initialize",
      { protocolVersion: 1, clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false }, clientInfo: { name: "beatsheet_studio", title: "beatsheet studio", version: "0.1.0" } },
      60_000,
    );
    const s = await rpc.request<{ sessionId?: string; configOptions?: { id: string; currentValue: string; options: { value: string; name: string; description?: string }[] }[] }>(
      "session/new",
      { cwd: work, mcpServers: [], _meta: { antigravity: { systemPrompt: { append: AGY_ONLY } } } },
      60_000,
    );
    sessionId = s.sessionId ?? "";
    if (!sessionId) throw new FalError("Antigravity didn't start a session", false);
    const low = thinkingOf(s).find((t) => t.id === "low");
    if (low && !low.default) await rpc.request("session/set_config_option", { sessionId, configId: "thinking_level", value: "low" }).catch(() => {});

    const ratio = antigravityAspect(a.aspect);
    const refs = stagedRefs.length ? ` Pass these exact reference image paths in ImagePaths in order: ${JSON.stringify(stagedRefs)}.` : "";
    const ask = `Call generate_image once with AspectRatio "${ratio}", ImageName "beatsheet_still",${refs} and this Prompt (keep every detail):\n\n${a.prompt}`;
    await rpc.request("session/prompt", { sessionId, prompt: [{ type: "text", text: ask }] }, TURN_MS);
    image ??= brainImage();
    if (image) return image;
    if (!toolError) {
      await rpc.request("session/prompt", { sessionId, prompt: [{ type: "text", text: "You haven't made the picture yet. Call generate_image now." }] }, TURN_MS);
      image ??= brainImage();
      if (image) return image;
    }
    const reason = toolError || said.trim().slice(0, 200);
    const transient = /timeout|temporar|unavailable|503|502|500|network|econn/i.test(reason);
    throw new FalError(reason ? `Antigravity: ${reason}` : "Antigravity didn't make a picture", !transient);
  })();
  return turn(rpc, "Antigravity", runTurn);
}
