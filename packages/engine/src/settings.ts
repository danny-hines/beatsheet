/**
 * The person's setup: which agent they use by default and which optional services they've added. Preferences live in a
 * small file in Application Support (on Windows, %LOCALAPPDATA%\beatsheet); API keys live in the macOS Keychain (on
 * Windows, Credential Manager) and never touch disk in the clear.
 */
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { AgentId } from "./agent/session.ts";
import { windowsHelper } from "./native.ts";
import { appDataDir, capture, replaceFile } from "./platform.ts";

export const SETTINGS_DIR = process.env.BEATSHEET_HOME ?? appDataDir();
const FILE = join(SETTINGS_DIR, "settings.json");
/** The Keychain service every beatsheet key is filed under; the account is the service id ("fal", "elevenlabs"). */
const KEYCHAIN = "beatsheet";

export type Settings = {
  /** The agent new sessions use unless the person picks another, its model (and thinking level, if any), and optional fast model for lightweight planning. */
  agent?: { id: AgentId; model?: string; thinking?: string; fastModel?: string };
  /** What checking each agent CLI said last time (installed, signed in as whom). */
  checks: Partial<Record<AgentId, { ok: boolean; detail: string; at: string }>>;
  /** Services with a key in the Keychain, and what checking the key said. */
  services: Record<string, { addedAt: string; detail?: string }>;
  /** Review hosts owned by the editor. Publishing keys live in the OS credential store, scoped to the host. */
  publishing?: Record<string, { url: string; addedAt: string }>;
  /**
   * How much the agent does without asking. "ask" (the default): beatsheet's tools and looking around are free, and
   * anything else (a command that changes things, an edit outside the workspace, the web) asks first. "free": it runs
   * commands and edits files on its own. Either way it's kept away from the Keychain.
   */
  autonomy?: "ask" | "free";
  /**
   * Claude Code works in the person's own Chrome (through the Claude in Chrome extension), so it can reach pages they're
   * signed in to: a Google Photos album, a dashboard. The extension asks before acting on each site.
   */
  chrome?: boolean;
  /** Narration: the voice cuts read with unless they pick their own. (`model`: an ElevenLabs model picked before Settings stopped offering the choice; still used.) */
  voice?: { default?: string; model?: string };
  /** Set once the first-launch setup is finished. */
  setupDone?: boolean;
  /** On Windows: a Hugging Face token (in Credential Manager) that can download Meta's SAM 3.1, and whose it is. */
  huggingface?: { name?: string; addedAt: string };
  /** Making footage: optional preferred service for stills and for video, and what the agent may spend in a turn before asking. */
  make?: {
    /**
     * Optional preferred service for stills and for video (a key's service id, or a plan's: "fal", "chatgpt"). Every
     * connected service is available; setting a preference guides Auto and breaks ties when a model runs in more than
     * one place. Unset: Auto picks the best model and cheapest or free route across all connected services.
     */
    provider?: { image?: string; video?: string };
    /** Enable the CLI's experimental video plugin only in Muse Code processes started for making media. */
    museCodeVideo?: boolean;
    turnBudgetUsd?: number;
    /** A hard limit on what making may spend in all, from `since` on, whoever asks: the person, the agent or a script. */
    limit?: { usd: number; since: string };
  };
  /** Transcribing what's said: the size of Whisper's model here. */
  transcribe?: { whisperModel?: "fast" | "good" | "best" };
  /**
   * ComfyUI on this computer or the network, for the models that run on the person's own graphics card (comfy.ts), and
   * what checking it last said: what it runs on, and what each workflow ("scail2-animation.fast") would be missing there.
   */
  comfy?: { url: string; addedAt: string; detail?: string; ok?: boolean; device?: { type: string; name: string; memoryGb?: number }; workflows?: Record<string, string[]> };
  /** Local sound effects folders indexed alongside beatsheet's built-in CC0 SFX kit and workspace `library/sfx/`. */
  sounds?: { folders?: SoundFolder[] };
  /** Local Blender installation for procedural/3D CGI renders (`animatic`, `proof`, `final`) and clay blockouts. */
  blender?: { path?: string; version?: string; ok?: boolean; detail?: string; checkedAt?: string };
};

export type SoundFolder = {
  id: string;
  path: string;
  label?: string;
  addedAt: string;
};

export function readSettings(): Settings {
  try {
    return { services: {}, checks: {}, ...(JSON.parse(readFileSync(FILE, "utf8")) as Partial<Settings>) };
  } catch {
    return { services: {}, checks: {} };
  }
}

export function updateSettings(fn: (s: Settings) => void): Settings {
  const s = readSettings();
  fn(s);
  mkdirSync(SETTINGS_DIR, { recursive: true });
  writeFileSync(`${FILE}.tmp`, JSON.stringify(s, null, 2));
  replaceFile(`${FILE}.tmp`, FILE);
  return s;
}

export const settingsExist = () => existsSync(FILE);

// ---- Keys, in the login Keychain through the `security` tool.
/** Runs `security`, feeding `input` on stdin so a key never appears in a command line. */
function security(args: string[], input?: string): Promise<{ code: number; out: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn("/usr/bin/security", args, { stdio: ["pipe", "pipe", "pipe"] });
    let out = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (out += d));
    child.on("error", reject);
    child.on("close", (code) => resolve({ code: code ?? 1, out }));
    child.stdin.on("error", () => {});
    child.stdin.end(input ?? "");
  });
}

/** Keys are opaque tokens; refuse anything that could break out of the quoted command below. */
const SAFE_KEY = /^[\w\-.:+/=~]+$/;
const SAFE_NAME = /^[a-z0-9-]+$/;
/** Under Vitest, isolate secrets in memory so unit tests never touch or overwrite the person's real Keychain. */
const testSecrets = process.env.VITEST ? new Map<string, string>() : undefined;

export async function setSecret(name: string, value: string) {
  if (!SAFE_NAME.test(name)) throw new Error(`Bad key name "${name}"`);
  if (!SAFE_KEY.test(value)) throw new Error("That doesn't look like an API key (unexpected characters)");
  if (testSecrets) {
    testSecrets.set(name, value);
    return;
  }
  if (process.platform === "win32") {
    const r = await credentials(["set", name], value);
    if (r.code !== 0) throw new Error(`Couldn't save the key in Credential Manager: ${r.err}`);
    return;
  }
  // Interactive mode reads the command from stdin, keeping the key out of the process list.
  const r = await security(["-i"], `add-generic-password -U -s ${KEYCHAIN} -a ${name} -l "beatsheet: ${name}" -w "${value}"\n`);
  if (r.code !== 0 || /error/i.test(r.out)) throw new Error(`Couldn't save the key in the Keychain: ${r.out.trim()}`);
}

export async function getSecret(name: string): Promise<string | undefined> {
  if (!SAFE_NAME.test(name)) return undefined;
  if (testSecrets) return testSecrets.get(name);
  if (process.platform === "win32") {
    const r = await credentials(["get", name]);
    return r.code === 0 ? r.out.trim() || undefined : undefined;
  }
  const r = await security(["find-generic-password", "-s", KEYCHAIN, "-a", name, "-w"]);
  return r.code === 0 ? r.out.trim() || undefined : undefined;
}

export async function deleteSecret(name: string) {
  if (!SAFE_NAME.test(name)) return;
  if (testSecrets) {
    testSecrets.delete(name);
    return;
  }
  if (process.platform === "win32") {
    await credentials(["delete", name]);
    return;
  }
  await security(["delete-generic-password", "-s", KEYCHAIN, "-a", name]);
}

// ---- On Windows, in Credential Manager through beatsheet's own small helper (native/credentials.cs).
/** Runs the helper, the key (if any) on stdin so it never appears in a command line. */
async function credentials(args: string[], input?: string): Promise<{ code: number; out: string; err: string }> {
  const r = await capture(await windowsHelper("credentials"), args, { input });
  return { ...r, err: r.err.replace(/^error /m, "").trim() };
}
