/**
 * HTTP for the studio and for rendering: the project API and media files (with byte ranges, which video seeking
 * needs). The studio mounts this inside Vite; renders and the MCP server start it standalone.
 */
import { execFile } from "node:child_process";
import { createReadStream, createWriteStream, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { basename, dirname, extname, isAbsolute, join, resolve, sep } from "node:path";
import { promisify } from "node:util";
import { compTakes, EXPORT_KINDS, PEAK_RATE, resolveTimeline, SFX_CATALOG, SFX_CATEGORIES, slugify, VideoRef, type Brief, type CleanStrength, type CutSpec, type ExportKind, type ReangleBeat, type Rect, type RestoreSteps, type Spine, type TakeSlice } from "@beatsheet/schema";
import { createHash } from "node:crypto";
import { makeFrames, makeFullPicture, makePeaks, makeVideoProxy, needsConverting } from "./media.ts";
import { cancelInstall, checkComfy, COMFY_DEFAULT, comfyUrl, connectComfy, disconnectComfy, installModels, installStatus, OWN_WORKFLOWS, recheckComfy } from "./comfy.ts";
import { cancelToolInstall, installTool, removeTool, toolStatus, type ToolId } from "./fixtools.ts";

const TOOLS: ToolId[] = ["deepfilter", "reuse", "realesrgan", "rife"];
import { agentStudio, AGENT_IDS, AGENT_LABELS, type AgentId } from "./agent/index.ts";
import { listAgents } from "./agents.ts";
import { PLANS, canEnableMuseVideo, planStates } from "./plans.ts";
import { readTranscript, transcribeAsset, transcribeChoices, transcriberStates, transcriptLines } from "./transcribe.ts";
import { cancelWhisperInstall, installWhisper, installWhisperSpeakers, MODELS, removeWhisper, whisperStatus, type ModelSize } from "./whispercpp.ts";
import { addServiceKey, capabilities, findSavedKeys, listServices, recheckService, removeServiceKey } from "./services.ts";
import { readSettings, updateSettings } from "./settings.ts";
import { connectedHost, connectHosting, disconnectHosting, listHosting } from "./hosting.ts";
import { movieStamp, PublishOptions, publishReview, renderAndPublish, reviewsOf, revokeReview, syncReviews, type ReviewMovie } from "./publishing.ts";
import { pickReviewFile, reviewFromSelection } from "./review-file.ts";
import { answerMessage, currentTurn, keepProposals, skipAsk, takeNotes, turnTiming, undoAgentTurn, type Answer } from "./turns.ts";
import { streamEvents } from "./events.ts";
import { cancelSamInstall, installSam, removeSam, samStatus } from "./sam.ts";
import { setSamToken } from "./sam-cuda.ts";
import { cancelKokoroInstall, installKokoro, kokoroStatus, removeKokoro } from "./kokoro.ts";
import { narrate } from "./narrate.ts";
import { addCastPhotos, castFromSubject, saveSetGuide, wardrobeFrom, type CastPhotoRole } from "./castfrom.ts";
import {
  deleteLibraryEntry,
  getLibraryEntry,
  importCastFromProject,
  importFromLibrary,
  libraryDir,
  libraryMediaFile,
  librarySyncStatus,
  listLibrary,
  listProjectCast,
  saveToLibrary,
  updateLibraryEntry,
} from "./library.ts";
import { stillFromClip } from "./frames.ts";
import { describeCast } from "./describe.ts";
import { cancelJobs, chooseProvider, driveJobs, estimate, listJobs, makeChoices, providerRows, mergeInJobs, renameInJobs, retryJobs, spentSince, startMake, startMakeAll, startPicked, turnBudget, type MakeAsk, type SheetKind } from "./make.ts";
import { prepareMake } from "./prepare.ts";
import { codeRoot, compileScene, sceneEventsForProject, sceneFile } from "./scenes.ts";
import {
  addSoundFolder,
  builtinSfxFile,
  importSfx,
  listSoundFolders,
  refreshSoundIndex,
  removeSoundFolder,
  resolveLocalSfxFile,
  searchSfx,
} from "./sounds.ts";
import { addRecording, incomingPath, type RecordingKind } from "./record.ts";
import { BrandConflictError, brandMediaFile, deleteBrand, detachBrand, importBrand, listBrands, saveBrand } from "./brands.ts";
import { importShowScene, listShowKits, saveShowScene, showMediaFile, ShowKitConflictError } from "./show-kits.ts";
import { MAX_BRAND_FILE, uploadBrandFile } from "./brand-files.ts";
import { listVoices, previewFile, setVoiceSettings } from "./voices.ts";
import { cutOut, findSubjects, joinSubjects, trackSubject, visionStatus, type CutOutOptions } from "./subjects.ts";
import { addFootage, addSong, ensureCached, importFolder, lookAgain, scanFolder } from "./ingest.ts";
import { assetPath, cachePaths, isProjectId, mediaPath, NoProjectError, projectDir, RUNTIME, sourceRoot } from "./paths.ts";
import { IS_WINDOWS, pickerCommand, revealCommand, run as runLaunch } from "./platform.ts";
import { ConflictError, InvalidProjectError, listProjects, loadFile, loadProject, readRaw, saveFile, saveProject, trashPlan, trashProject, updateFile } from "./store.ts";

const run = promisify(execFile);

type Next = (err?: unknown) => void;

const TYPES: Record<string, string> = {
  ".mp4": "video/mp4", ".mov": "video/quicktime", ".m4v": "video/mp4", ".webm": "video/webm",
  ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".png": "image/png", ".webp": "image/webp",
  ".mp3": "audio/mpeg", ".wav": "audio/wav", ".m4a": "audio/mp4", ".aac": "audio/aac", ".aiff": "audio/aiff", ".flac": "audio/flac", ".ogg": "audio/ogg",
  ".svg": "image/svg+xml", ".json": "application/json", ".glb": "model/gltf-binary", ".gltf": "model/gltf+json", ".stl": "model/stl", ".obj": "text/plain",
  ".woff2": "font/woff2", ".woff": "font/woff", ".ttf": "font/ttf", ".otf": "font/otf",
};

/** Appends to studio.log in the runtime folder (.beatsheet in a checkout), keeping the newest half when it passes half a megabyte. */
function appendStudioLog(entry: string) {
  const file = join(RUNTIME, "studio.log");
  mkdirSync(RUNTIME, { recursive: true });
  const old = existsSync(file) ? readFileSync(file, "utf8") : "";
  writeFileSync(file, (old.length > 512 * 1024 ? old.slice(-256 * 1024) : old) + entry + "\n");
}

const json = (res: ServerResponse, status: number, body: unknown) => {
  res.statusCode = status;
  res.setHeader("content-type", "application/json");
  res.end(JSON.stringify(body));
};

const readBody = (req: IncomingMessage) =>
  new Promise<string>((ok, fail) => {
    let data = "";
    req.on("data", (c) => (data += c));
    req.on("end", () => ok(data));
    req.on("error", fail);
  });

/** Streams a file, honouring Range requests. */
export function sendFile(req: IncomingMessage, res: ServerResponse, file: string) {
  if (!existsSync(file)) return json(res, 404, { error: "not found" });
  const size = statSync(file).size;
  res.setHeader("content-type", TYPES[extname(file).toLowerCase()] ?? "application/octet-stream");
  if (extname(file).toLowerCase() === ".svg") res.setHeader("content-security-policy", "sandbox; default-src 'none'; style-src 'unsafe-inline'; img-src data:");
  res.setHeader("accept-ranges", "bytes");
  res.setHeader("cache-control", "no-cache");
  res.setHeader("access-control-allow-origin", "*");
  const range = req.headers.range?.match(/bytes=(\d*)-(\d*)/);
  if (range) {
    const start = range[1] ? Number(range[1]) : Math.max(0, size - Number(range[2]));
    const end = range[1] && range[2] ? Math.min(Number(range[2]), size - 1) : size - 1;
    if (start >= size) {
      res.statusCode = 416;
      res.setHeader("content-range", `bytes */${size}`);
      return res.end();
    }
    res.statusCode = 206;
    res.setHeader("content-range", `bytes ${start}-${end}/${size}`);
    res.setHeader("content-length", end - start + 1);
    if (req.method === "HEAD") return res.end();
    return createReadStream(file, { start, end }).pipe(res);
  }
  res.setHeader("content-length", size);
  if (req.method === "HEAD") return res.end();
  createReadStream(file).pipe(res);
}

export type Job = {
  id: string;
  kind: "render" | "publish" | "import" | "install" | "subjects" | "record" | "narrate" | "transcribe" | "clean" | "restore" | "angles" | "stems" | "swap" | "perform" | "ltx";
  project: string;
  format?: string;
  status: "running" | "done" | "error";
  phase?: "rendering" | "uploading";
  progress: number;
  log: string[];
  output?: string;
  /** What reviewers will see and how much will be uploaded. Present on reviewable MP4 exports. */
  movie?: { title: string; bytes: number };
  error?: string;
};
const JOB_WORDS: Record<Job["kind"], string> = {
  render: "exporting",
  publish: "publishing a review",
  import: "bringing in footage",
  install: "installing",
  subjects: "finding people",
  record: "saving a recording",
  narrate: "voicing the narration",
  transcribe: "transcribing",
  clean: "cleaning the sound",
  restore: "restoring",
  ltx: "editing with LTX 2.5",
  angles: "lining up cameras",
  stems: "separating stems",
  swap: "preparing character swap",
  perform: "tracking facial performance",
};
/** Kept for older imports. */
export type RenderJob = Job;
const jobs = new Map<string, Job>();
/** Completed renders keep their original cut and offset. No publish request accepts a file path. */
const movies = new WeakMap<Job, ReviewMovie>();

function startJob(kind: Job["kind"], project: string, work: (job: Job) => Promise<string | void>, extra: Partial<Job> = {}): Job {
  const job: Job = { id: `${kind[0]}${Date.now().toString(36)}`, kind, project, status: "running", progress: 0, log: [], ...extra };
  jobs.set(job.id, job);
  work(job)
    .then((out) => Object.assign(job, { status: "done", progress: 1, output: out ?? undefined }))
    .catch((err) => Object.assign(job, { status: "error", error: said(err) }));
  return job;
}

/** An error as a person should read it; a missing tool says how to get it. */
function said(err: unknown): string {
  const msg = err instanceof Error ? err.message : String(err);
  const tool = /spawn (ffmpeg|ffprobe|uv)\b.*ENOENT/.exec(msg)?.[1];
  if (IS_WINDOWS && (tool === "ffmpeg" || tool === "ffprobe")) return "beatsheet needs ffmpeg to read and convert video, and it isn't on this PC. Install it (winget install Gyan.FFmpeg in a terminal), then restart beatsheet.";
  if (IS_WINDOWS && tool === "uv") return "beatsheet needs uv (a Python tool) to analyse songs. Install it (winget install astral-sh.uv in a terminal), then try again.";
  if (tool === "ffmpeg" || tool === "ffprobe") return "beatsheet needs ffmpeg to read and convert video, and it isn't on this Mac. Install it with Homebrew (brew install ffmpeg), then try again.";
  if (tool === "uv") return "beatsheet needs uv (a Python tool) to analyse songs. Install it (brew install uv), then try again.";
  return msg;
}

export type NewProjectRequest = {
  brand?: { libraryId: string; libraryVersion: string };
  title: string;
  id?: string;
  folder?: string;
  song?: string;
  recipe?: string;
  spine?: Spine;
  style?: string;
  formats?: string[];
  brief?: Partial<Brief>;
  spec?: Partial<CutSpec>;
  firstCut?: boolean;
};

/** A free project id based on the title: trip, trip-2, trip-3… */
export function freeId(title: string): string {
  const base = slugify(title);
  const taken = new Set(listProjects().map((p) => p.id));
  let id = base;
  for (let n = 2; taken.has(id); n++) id = `${base}-${n}`;
  return id;
}

/** macOS (or Windows) file and folder pickers, so the studio gets real paths. */
async function pick(kind: "folder" | "audio" | "file"): Promise<string | null> {
  if (IS_WINDOWS) {
    const r = await runLaunch(pickerCommand(kind), { timeout: 10 * 60_000 }).catch(() => undefined);
    return r?.out.trim() || null;
  }
  const choose =
    kind === "folder"
      ? 'POSIX path of (choose folder with prompt "Choose a folder")'
      : kind === "file"
        ? 'POSIX path of (choose file with prompt "Choose a file")'
        : 'POSIX path of (choose file with prompt "Choose a song or recording" of type {"public.audio"})';
  try {
    const { stdout } = await run("osascript", ["-e", "activate", "-e", choose], { timeout: 10 * 60_000 });
    return stdout.trim().replace(/\/$/, "") || null;
  } catch {
    return null; // cancelled
  }
}

/** Shows a file in Finder (on Windows, File Explorer), selected. */
async function reveal(path: string) {
  const l = revealCommand(path);
  // File Explorer answers 1 even when it worked, so only a failure to start counts.
  if (IS_WINDOWS) await runLaunch(l);
  else await run(l.command, l.args);
}

/** Connect-style handler for /api/* and /media/*; anything else goes to `next`. */
/**
 * Requests from this machine's studio only. The host must be the loopback name the server was opened on (which stops
 * a web page from reaching it through a DNS trick), and anything that changes something must carry the studio's
 * header, which a page on another site can't add without the server's permission (never given).
 */
function trusted(req: IncomingMessage): boolean {
  const host = (req.headers.host ?? "").replace(/:\d+$/, "");
  if (!["localhost", "127.0.0.1", "[::1]"].includes(host)) return false;
  return req.method === "GET" || req.method === "HEAD" || req.headers["x-beatsheet"] === "1";
}

export function beatsheetHandler(pickReviewExport: () => Promise<string | null> = () => pick("file")) {
  return async (req: IncomingMessage, res: ServerResponse, next?: Next) => {
    const url = new URL(req.url ?? "/", "http://local");
    const parts = url.pathname.split("/").filter(Boolean).map(decodeURIComponent);
    try {
      if ((parts[0] === "api" || parts[0] === "media") && !trusted(req)) return json(res, 403, { error: "Not from the studio" });
      if (parts[0] === "api" && parts[1] === "events" && req.method === "GET") return streamEvents(req, res);
      if (parts[0] === "api") return await api(req, res, parts.slice(1), pickReviewExport);
      if (parts[0] === "media") return await media(req, res, parts.slice(1));
      if (next) return next();
      json(res, 404, { error: "not found" });
    } catch (err) {
      if (err instanceof ConflictError) return json(res, 409, { error: err.message, version: err.current });
      if (err instanceof InvalidProjectError) return json(res, 400, { error: err.message, issues: err.issues });
      if (err instanceof NoProjectError) return json(res, 404, { error: err.message });
      json(res, 500, { error: said(err) });
    }
  };
}

async function api(req: IncomingMessage, res: ServerResponse, parts: string[], pickReviewExport: () => Promise<string | null>) {
  const [section, id, action] = parts;
  if (section === "projects" && !id && req.method === "GET") return json(res, 200, listProjects());
  if (section === "projects" && !id && req.method === "POST") {
    const body = JSON.parse(await readBody(req)) as NewProjectRequest;
    if (!body.title?.trim()) return json(res, 400, { error: "A title is required" });
    const projectId = body.id?.trim() || freeId(body.title);
    if (!isProjectId(projectId)) return json(res, 400, { error: `"${projectId}" can't be a project id: use letters, numbers and dashes` });
    if (listProjects().some((p) => p.id === projectId)) return json(res, 409, { error: `There's already a project called ${projectId}` });
    const brand = body.brand;
    if (brand && !listBrands(undefined, false).entries.some((e) => e.id === brand.libraryId && e.version === brand.libraryVersion)) {
      return json(res, 409, { error: "That brand changed. Reopen New project to choose the latest version." });
    }
    const job = startJob("import", projectId, async (j) => {
      await importFolder({
        id: projectId,
        title: body.title.trim(),
        folder: body.folder?.trim() || undefined,
        song: body.song?.trim() || undefined,
        recipe: body.recipe?.trim() || undefined,
        spine: body.spine,
        style: body.style?.trim() || undefined,
        formats: body.formats,
        brief: body.brief,
        spec: body.spec,
        firstCut: body.firstCut,
        log: (m) => j.log.push(m),
        onProgress: (f) => (j.progress = f),
      });
      if (brand) await importBrand(projectId, { libraryId: brand.libraryId, libraryVersion: brand.libraryVersion });
    });
    return json(res, 202, job);
  }
  if (section === "pick" && req.method === "POST") {
    const body = JSON.parse((await readBody(req)) || "{}") as { kind?: "folder" | "audio" | "file" };
    return json(res, 200, { path: await pick(body.kind === "audio" || body.kind === "file" ? body.kind : "folder") });
  }
  // Shows a project's file in Finder: the footage stays where it is, so this is how you get back to it. Without an
  // asset, the project's own folder.
  if (section === "reveal" && req.method === "POST") {
    const body = JSON.parse((await readBody(req)) || "{}") as { project?: string; asset?: string };
    if (!body.project || !isProjectId(body.project)) return json(res, 400, { error: "Which project?" });
    if (!body.asset) {
      await reveal(projectDir(body.project));
      return json(res, 200, { ok: true });
    }
    const { project, dir } = loadProject(body.project);
    const a = project.assets.find((x) => x.id === body.asset);
    if (!a) return json(res, 404, { error: `no asset ${body.asset}` });
    const path = assetPath(project, dir, a);
    if (!existsSync(path)) return json(res, 404, { error: `${path} isn't there any more` });
    await reveal(path);
    return json(res, 200, { ok: true });
  }
  if (section === "scan" && req.method === "GET") {
    const path = new URL(req.url ?? "", "http://local").searchParams.get("path") ?? "";
    try {
      const { videos, photos } = scanFolder(path);
      return json(res, 200, { ok: true, videos, photos });
    } catch {
      return json(res, 200, { ok: false, videos: 0, photos: 0 });
    }
  }
  if (section === "agents" && !id && req.method === "GET") return json(res, 200, listAgents());
  if (section === "turn" && id === "undo" && req.method === "POST") {
    const body = JSON.parse((await readBody(req)) || "{}") as { project?: string };
    if (!body.project || !isProjectId(body.project)) return json(res, 400, { error: "Which project?" });
    const r = undoAgentTurn(body.project);
    return json(res, r.restored ? 200 : 409, r.restored ? { ok: true } : { error: r.reason });
  }
  if (section === "turn" && id === "skip" && req.method === "POST") {
    const body = JSON.parse((await readBody(req)) || "{}") as { project?: string };
    if (!body.project || !isProjectId(body.project)) return json(res, 400, { error: "Which project?" });
    skipAsk(body.project);
    return json(res, 200, { ok: true });
  }
  // The person's answer to the agent's hand-off becomes the agent's next message, with the notes they attached. Each
  // cut has its own conversation: with none open on this cut, their default agent starts one and gets the answer with
  // its opening (unless the agent is busy elsewhere, which a new conversation would cut off). "ask" is a request the
  // studio words for the person (Find the cast in my photos), delivered the same way.
  if (section === "turn" && (id === "answer" || id === "ask") && req.method === "POST") {
    const body = JSON.parse((await readBody(req)) || "{}") as Omit<Answer, "notes"> & { project?: string; cut?: string; notes?: boolean };
    if (!body.project || !isProjectId(body.project)) return json(res, 400, { error: "Which project?" });
    const agent = agentStudio();
    const open = agent.openOn(body.project, body.cut);
    if (!open && agent.busyElsewhere(body.project, body.cut)) {
      const v = agent.viewFor(body.project);
      const where = `the cut "${v.cut ? (loadFile(body.project).doc.cuts.find((c) => c.id === v.cut)?.name ?? v.cut) : "another cut"}"`;
      return json(res, 423, { error: `${AGENT_LABELS[v.agent ?? "claude"]} is still working on ${where}. Wait for it to hand back, or stop it, then send this again.` });
    }
    const preferred = readSettings().agent;
    if (!open && !preferred) return json(res, 409, { error: "No agent is set up yet. Pick one in Settings." });
    // Only once it's sure to be delivered: the notes it takes, and the cast members kept, would otherwise go twice.
    if (id === "ask" && !body.text?.trim()) return json(res, 400, { error: "Ask what?" });
    const taken = body.notes ? takeNotes(body.project, body.cut) : undefined;
    const notes = taken?.line;
    // A take an option planned starts as it's picked, before the agent hears of it: what the card showed is what's sent.
    const started = id === "answer" ? startPicked(body.project, body) : [];
    const message =
      id === "ask"
        ? `On project ${body.project}${body.cut ? `, cut ${body.cut}` : ""}: ${body.text!.trim()}`
        : answerMessage(body.project, currentTurn(body.project), { ...body, notes }, keepProposals(body.project, { keep: body.keep }), started);
    const unstarted = started.flatMap((s) => ("error" in s ? [`"${s.label}" wasn't started: ${s.error}`] : []));
    if (open) {
      const queued = await agent.send(message, taken?.batch ? { project: body.project, cut: body.cut, batch: taken.batch } : undefined, body.project);
      return json(res, 200, { delivered: queued ? "queued" : "session", ...(unstarted.length ? { unstarted } : {}) });
    }
    void agent.start(preferred!.id, { model: preferred!.model, thinking: preferred!.thinking, project: body.project, cut: body.cut, then: message });
    return json(res, 200, { delivered: "started", agent: preferred!.id, ...(unstarted.length ? { unstarted } : {}) });
  }
  // What went wrong in the studio page, kept where it can be read later (the Mac app has no console to open).
  if (section === "log" && req.method === "POST") {
    const body = JSON.parse((await readBody(req)) || "{}") as { where?: string; message?: string; stack?: string; url?: string };
    appendStudioLog(`${new Date().toISOString()} ${body.where ?? "?"} ${body.url ?? ""}\n${body.message ?? ""}\n${body.stack ?? ""}\n`);
    return json(res, 200, { ok: true });
  }
  if (section === "publishing") {
    res.setHeader("cache-control", "no-store");
    if (!id && req.method === "GET") return json(res, 200, listHosting());
    if (!id || parts.length > 3) return json(res, 404, { error: "Unknown publishing action." });
    if (req.method === "POST" && action === "check") await (await connectedHost(id)).check();
    else if (req.method === "POST" && !action) {
      const body = JSON.parse(await readBody(req)) as { url?: string; key?: string };
      if (typeof body?.url !== "string" || typeof body?.key !== "string") return json(res, 400, { error: "Enter the site address and publishing key." });
      await connectHosting(id, body.url, body.key);
    } else if (req.method === "DELETE" && !action) await disconnectHosting(id);
    else return json(res, 404, { error: "Unknown publishing action." });
    return json(res, 200, { ok: true });
  }
  if (section === "settings") {
    const body = req.method === "POST" ? (JSON.parse((await readBody(req)) || "{}") as { id?: string; model?: string; fastModel?: string; thinking?: string; key?: string; level?: string; on?: boolean }) : {};
    if (!id && req.method === "GET") {
      await findSavedKeys();
      return json(res, 200, { settings: readSettings(), services: listServices(), capabilities: capabilities(), vision: await visionStatus(), sam: samStatus() });
    }
    if (id === "sounds") {
      const payload = (force = false) => ({
        folders: listSoundFolders(force),
        builtinCount: SFX_CATALOG.length,
        categories: SFX_CATEGORIES,
        workspaceDir: join(libraryDir(), "sfx"),
      });
      if (!action && req.method === "GET") return json(res, 200, payload());
      if (action === "refresh" && req.method === "POST") {
        refreshSoundIndex();
        return json(res, 200, payload(false));
      }
      if (action === "folders" && req.method === "POST") {
        const reqBody = body as unknown as { path?: string; label?: string };
        if (!reqBody.path?.trim()) return json(res, 400, { error: "Which folder?" });
        try {
          const added = addSoundFolder(reqBody.path, reqBody.label);
          return json(res, 200, { ...payload(), added });
        } catch (err) {
          return json(res, 400, { error: said(err) });
        }
      }
      if (action === "folders" && parts[3] && req.method === "DELETE") {
        removeSoundFolder(parts[3]);
        return json(res, 200, payload());
      }
    }
    // SAM 3 on this Mac: installed in the background; the page follows along by asking for the status.
    if (id === "sam" && req.method === "GET") return json(res, 200, samStatus());
    if (id === "sam" && action === "install" && req.method === "POST") return json(res, 202, installSam());
    // Windows: the Hugging Face token Meta's SAM 3.1 downloads with, checked before it's kept.
    if (id === "sam" && action === "token" && req.method === "POST") {
      if (!IS_WINDOWS) return json(res, 400, { error: "This Mac's SAM 3 doesn't need a token" });
      try {
        return json(res, 200, await setSamToken(body.key ?? ""));
      } catch (err) {
        return json(res, 400, { error: said(err) });
      }
    }
    if (id === "sam" && action === "cancel" && req.method === "POST") {
      cancelSamInstall();
      return json(res, 200, samStatus());
    }
    if (id === "sam" && !action && req.method === "DELETE") {
      await removeSam();
      return json(res, 200, samStatus());
    }
    // Kokoro on this Mac, installed and removed like SAM 3.
    // Transcribing: Whisper on this computer (its install, sized for this machine), what each transcriber can do
    // here, and the size of Whisper's model.
    if (id === "transcribe" && req.method === "GET") {
      const t = readSettings().transcribe ?? {};
      return json(res, 200, { whisper: await whisperStatus(), states: await transcriberStates(), whisperModel: t.whisperModel });
    }
    if (id === "transcribe" && req.method === "POST") {
      const change = body as unknown as { whisperModel?: ModelSize | null };
      updateSettings((s) => {
        const t = (s.transcribe ??= {});
        if (change.whisperModel === null) delete t.whisperModel;
        else if (change.whisperModel && change.whisperModel in MODELS) t.whisperModel = change.whisperModel;
      });
      const t = readSettings().transcribe ?? {};
      return json(res, 200, { whisper: await whisperStatus(), states: await transcriberStates(), whisperModel: t.whisperModel });
    }
    if (id === "whisper" && action === "install" && req.method === "POST") return json(res, 202, await installWhisper((body as { model?: ModelSize }).model));
    if (id === "whisper" && action === "speakers" && req.method === "POST") return json(res, 202, await installWhisperSpeakers());
    if (id === "whisper" && action === "cancel" && req.method === "POST") {
      cancelWhisperInstall();
      return json(res, 200, await whisperStatus());
    }
    if (id === "whisper" && !action && req.method === "DELETE") {
      removeWhisper();
      return json(res, 200, await whisperStatus());
    }
    // Restoring: the programs that clean sound and restore picture here, and what each fixer can do here.
    if (id === "restore" && req.method === "GET") {
      const { fixerStates } = await import("./clean.ts");
      const { demucsMachine, demucsStatus } = await import("./demucs.ts");
      await demucsMachine();
      const { rubberbandStatus } = await import("./audio.ts");
      const { visionPrepStatus } = await import("./visiontools.ts");
      return json(res, 200, {
        tools: Object.fromEntries(TOOLS.map((t) => [t, toolStatus(t)])),
        states: await fixerStates(),
        demucs: demucsStatus(),
        rubberband: rubberbandStatus(),
        visionPrep: visionPrepStatus(),
      });
    }
    if (id === "vision-prep") {
      const { cancelVisionPrepInstall, installVisionPrep, removeVisionPrep, visionPrepStatus } = await import("./visiontools.ts");
      if (action === "install" && req.method === "POST") return json(res, 202, installVisionPrep());
      if (action === "cancel" && req.method === "POST") {
        cancelVisionPrepInstall();
        return json(res, 200, visionPrepStatus());
      }
      if (!action && req.method === "DELETE") {
        removeVisionPrep();
        return json(res, 200, visionPrepStatus());
      }
      if (!action && req.method === "GET") return json(res, 200, visionPrepStatus());
    }
    if (id === "rubberband") {
      const { installRubberband, removeRubberband, rubberbandStatus } = await import("./audio.ts");
      // It's a 2 MB download, so the answer waits for it; what went wrong is in the status.
      if (action === "install" && req.method === "POST") {
        await installRubberband().catch(() => {});
        return json(res, 200, rubberbandStatus());
      }
      if (!action && req.method === "DELETE") {
        removeRubberband();
        return json(res, 200, rubberbandStatus());
      }
      if (!action && req.method === "GET") return json(res, 200, rubberbandStatus());
    }
    if (id === "demucs") {
      const { cancelDemucsInstall, demucsMachine, demucsStatus, installDemucs, removeDemucs } = await import("./demucs.ts");
      await demucsMachine();
      if (action === "install" && req.method === "POST") return json(res, 202, installDemucs());
      if (action === "cancel" && req.method === "POST") {
        cancelDemucsInstall();
        return json(res, 200, demucsStatus());
      }
      if (!action && req.method === "DELETE") {
        removeDemucs();
        return json(res, 200, demucsStatus());
      }
      if (!action && req.method === "GET") return json(res, 200, demucsStatus());
    }
    if (id === "fix" && action && (TOOLS as string[]).includes(action)) {
      const tool = action as ToolId;
      if (parts[3] === "install" && req.method === "POST") return json(res, 202, installTool(tool));
      if (parts[3] === "cancel" && req.method === "POST") {
        cancelToolInstall(tool);
        return json(res, 200, toolStatus(tool));
      }
      if (!parts[3] && req.method === "DELETE") {
        removeTool(tool);
        return json(res, 200, toolStatus(tool));
      }
      if (!parts[3] && req.method === "GET") return json(res, 200, toolStatus(tool));
    }
    if (id === "kokoro" && req.method === "GET") return json(res, 200, kokoroStatus());
    if (id === "kokoro" && action === "install" && req.method === "POST") return json(res, 202, installKokoro());
    if (id === "kokoro" && action === "cancel" && req.method === "POST") {
      cancelKokoroInstall();
      return json(res, 200, kokoroStatus());
    }
    if (id === "kokoro" && !action && req.method === "DELETE") {
      await removeKokoro();
      return json(res, 200, kokoroStatus());
    }
    if (id === "agent" && req.method === "POST") {
      if (!AGENT_IDS.includes(body.id as AgentId)) return json(res, 400, { error: "Which agent?" });
      if (body.thinking && !/^[\w.:/-]+$/.test(body.thinking)) return json(res, 400, { error: `Unknown thinking level "${body.thinking}"` });
      if (body.fastModel && !/^[\w.:/-]+$/.test(body.fastModel)) return json(res, 400, { error: `Unknown fast model "${body.fastModel}"` });
      return json(
        res,
        200,
        updateSettings(
          (s) =>
            void (s.agent = {
              id: body.id as AgentId,
              model: body.model,
              ...(body.thinking ? { thinking: body.thinking } : {}),
              ...(body.fastModel ? { fastModel: body.fastModel } : {}),
            }),
        ),
      );
    }
    if (id === "done" && req.method === "POST") return json(res, 200, updateSettings((s) => void (s.setupDone = true)));
    // How much the agent does without asking. It applies to the session that's open now, mid-turn included.
    if (id === "autonomy" && req.method === "POST") {
      const level = body.level === "free" ? "free" : "ask";
      const saved = updateSettings((s) => void (s.autonomy = level));
      await agentStudio().autonomyChanged(level);
      return json(res, 200, saved);
    }
    // Claude Code in the person's own Chrome, for pages they're signed in to.
    if (id === "chrome" && req.method === "POST") {
      const saved = updateSettings((s) => void (s.chrome = !!body.on));
      await agentStudio().chromeChanged();
      return json(res, 200, saved);
    }
    // Making: the spending limit (and what's been spent under it), what the agent may spend in a turn, and the
    // services stills and video can come from (every connected one is ready; an optional preference guides Auto).
    const makeSettings = () => {
      const make = readSettings().make ?? {};
      const states = planStates();
      const plans = PLANS.map((p) => ({ id: p.id, ...states[p.id]! }));
      const optIn = states["muse-code"]?.state === "ready" && canEnableMuseVideo();
      return {
        ...make,
        museCodeVideo: make.museCodeVideo || (optIn ? false : undefined),
        turnBudgetUsd: turnBudget(),
        spent: make.limit ? spentSince(make.limit.since) : undefined,
        plans,
        providers: { image: providerRows("image"), video: providerRows("video") },
      };
    };
    if (id === "make" && req.method === "GET") return json(res, 200, makeSettings());
    if (id === "make" && req.method === "POST") {
      const change = body as unknown as { limit?: { usd: number; since?: string } | null; turnBudgetUsd?: number; provider?: { image?: string | null; video?: string | null }; museCodeVideo?: boolean };
      if (change.museCodeVideo !== undefined && typeof change.museCodeVideo !== "boolean") return json(res, 400, { error: "museCodeVideo must be a boolean" });
      try {
        for (const op of ["image", "video"] as const) if (change.provider?.[op] !== undefined) chooseProvider(op, change.provider[op]!);
      } catch (err) {
        return json(res, 400, { error: said(err) });
      }
      updateSettings((s) => {
        const make = (s.make ??= {});
        if (change.museCodeVideo === true) make.museCodeVideo = true;
        if (change.museCodeVideo === false) delete make.museCodeVideo;
        if (change.limit === null) delete make.limit;
        else if (change.limit && change.limit.usd > 0) make.limit = { usd: change.limit.usd, since: change.limit.since ?? make.limit?.since ?? new Date().toISOString() };
        if (change.turnBudgetUsd !== undefined && change.turnBudgetUsd >= 0) make.turnBudgetUsd = change.turnBudgetUsd;
      });
      return json(res, 200, makeSettings());
    }
    // ComfyUI, for the models that run on the person's own graphics card: connecting it (checked first, like a key),
    // checking it again, and what each workflow here would need from it.
    if (id === "comfy") {
      const view = (check: Awaited<ReturnType<typeof checkComfy>>) => ({ connected: readSettings().comfy, check, suggested: COMFY_DEFAULT, folder: OWN_WORKFLOWS, install: installStatus() });
      // Fetching the model files its workflows are missing into a ComfyUI on this computer, followed by asking again.
      if (action === "install" && req.method === "POST") return json(res, 202, await installModels((body as { workflows?: string[] }).workflows));
      if (action === "install" && req.method === "GET") return json(res, 200, installStatus());
      if (action === "cancel" && req.method === "POST") {
        cancelInstall();
        return json(res, 200, installStatus());
      }
      if (req.method === "GET") return json(res, 200, view(comfyUrl() ? await recheckComfy() : await checkComfy(undefined)));
      if (req.method === "POST") {
        const url = (body as { url?: string }).url;
        return json(res, 200, view(url ? await connectComfy(url) : await recheckComfy()));
      }
      if (req.method === "DELETE") {
        disconnectComfy();
        return json(res, 200, view(await checkComfy(undefined)));
      }
    }
    // Local Blender CGI backend detection & optional custom executable path.
    if (id === "blender") {
      const { checkBlender, configureBlender } = await import("./blender.ts");
      if (req.method === "GET") return json(res, 200, await checkBlender());
      if (req.method === "POST") {
        const p = (body as { path?: string | null }).path;
        return json(res, 200, await configureBlender(p));
      }
      if (req.method === "DELETE") {
        return json(res, 200, await configureBlender(null));
      }
    }
    if (id === "service" && action && req.method === "POST") return json(res, 200, body.key ? await addServiceKey(action, body.key) : await recheckService(action));
    if (id === "service" && action && req.method === "DELETE") {
      await removeServiceKey(action);
      return json(res, 200, { ok: true });
    }
  }
  if (section === "agent") {
    const agent = agentStudio();
    if (!id && req.method === "GET") {
      const project = new URL(req.url ?? "", "http://local").searchParams.get("project");
      return json(res, 200, project !== null ? agent.viewFor(project) : agent.views());
    }
    if (id === "list" && req.method === "GET") return json(res, 200, await agent.agents(new URL(req.url ?? "", "http://local").searchParams.has("quick")));
    if (id === "sessions" && req.method === "GET") {
      const params = new URL(req.url ?? "", "http://local").searchParams;
      const which = params.get("agent") as AgentId;
      if (!AGENT_IDS.includes(which)) return json(res, 400, { error: "Which agent?" });
      return json(res, 200, await agent.sessions(which, params.get("project") ?? undefined, params.get("cut") ?? undefined));
    }
    if (req.method === "POST") {
      const body = JSON.parse((await readBody(req)) || "{}") as { id?: string; agent?: AgentId; model?: string; thinking?: string; project?: string; cut?: string; session?: string; text?: string; approvalId?: string; choiceId?: string; then?: string };
      if (["start", "resume", "check", "install", "update", "signin"].includes(id ?? "") && !AGENT_IDS.includes(body.agent!)) return json(res, 400, { error: "Which agent?" });
      // Updating runs the CLI's own updater, followed the same way as an install.
      if (id === "update") {
        const which = body.agent!;
        return json(res, 202, startJob("install", "", (j) => agent.update(which, (line) => j.log.push(line))));
      }
      // Installing runs the CLI's official installer; the page follows the job's log, then checks the agent.
      if (id === "install") {
        const which = body.agent!;
        return json(
          res,
          202,
          startJob("install", "", async (j) => {
            await agent.install(which, (line) => j.log.push(line));
            const check = await agent.check(which);
            updateSettings((s) => void (s.checks[which] = { ...check, at: new Date().toISOString() }));
          }),
        );
      }
      // Reopens a project's conversation; with `then`, carries on an interrupted turn or hands it back to the person.
      if (id === "pickup") {
        if (!body.project || !isProjectId(body.project)) return json(res, 400, { error: "Which project?" });
        return json(res, 200, await agent.pickup(body.project, body.cut, body.then === "continue" || body.then === "takeback" ? body.then : undefined));
      }
      if (id === "signin") {
        await agent.signIn(body.agent!);
        return json(res, 200, { ok: true });
      }
      if (id === "check") {
        const check = await agent.check(body.agent!);
        updateSettings((s) => void (s.checks[body.agent!] = { ...check, at: new Date().toISOString() }));
        return json(res, 200, check);
      }
      if (body.model && !/^[\w.:/-]+$/.test(body.model)) return json(res, 400, { error: `Unknown model "${body.model}"` });
      if (body.thinking && !/^[\w.:/-]+$/.test(body.thinking)) return json(res, 400, { error: `Unknown thinking level "${body.thinking}"` });
      // Starting takes a while (the CLI boots, then the first message); the page follows along through change events.
      if (id === "start") void agent.start(body.agent!, { model: body.model, thinking: body.thinking, project: body.project, cut: body.cut });
      else if (id === "resume" && body.session) void agent.resume(body.agent!, body.session, body.project, body.cut);
      else if (id === "send" && body.text?.trim()) await agent.send(body.text.trim(), undefined, body.project);
      else if (id === "send-now" && body.id) await agent.sendQueued(body.id, body.project);
      else if (id === "unqueue" && body.id) agent.removeQueued(body.id, body.project);
      else if (id === "interrupt") await agent.interrupt(body.project);
      else if (id === "approval" && body.approvalId && body.choiceId) await agent.decide(body.approvalId, body.choiceId, body.project);
      else if (id === "stop") agent.stop(body.project);
      else return json(res, 400, { error: "Bad agent request" });
      return json(res, 200, { ok: true });
    }
  }
  if (section === "projects" && id && !action) {
    if (req.method === "GET") {
      // Takes still being made when the engine last stopped are picked up again, and old video brought in before
      // beatsheet made playable copies gets one.
      void driveJobs(id);
      void lookAgain(id).catch(() => undefined);
      const raw = readRaw(id);
      return json(res, 200, { project: raw.json, version: raw.version });
    }
    if (req.method === "PUT") {
      const body = JSON.parse(await readBody(req)) as { project: unknown; version?: string };
      // The studio sends the whole file: every cut, plus the shared material.
      const saved = saveFile(id, body.project, body.version);
      return json(res, 200, { version: saved.version });
    }
    // To the Trash: the project's own folder only, never its footage (see trashPlan).
    if (req.method === "DELETE") {
      const busy = [...jobs.values()].find((j) => j.project === id && j.status === "running");
      if (busy) return json(res, 409, { error: `It's still ${JOB_WORDS[busy.kind]}. Try again when that's done.` });
      const agent = agentStudio();
      agent.stop(id);
      await trashProject(id);
      return json(res, 200, { ok: true });
    }
  }
  if (section === "projects" && id && action === "turn-timing" && req.method === "GET") {
    const q = new URL(req.url ?? "", "http://local").searchParams;
    const review = turnTiming(id, q.get("cut") ?? undefined, q.get("version") ?? undefined);
    if (!review) return json(res, 404, { error: "There’s no earlier snapshot of this cut for the last turn." });
    return json(res, 200, review);
  }
  if (section === "projects" && id && action === "trash" && req.method === "GET") {
    const onlineReviews = reviewsOf(id).filter((r) => r.pending || Date.parse(r.expiresAt) > Date.now()).length;
    return json(res, 200, { ...trashPlan(id), onlineReviews });
  }
  // Making takes from the studio: which models could make one (and why the others can't), making them, and the jobs.
  // The person asks here themselves, so there's no turn budget; each button says what it costs.
  if (section === "projects" && id && action === "make" && req.method === "GET") {
    const q = new URL(req.url ?? "", "http://local").searchParams;
    const op = q.get("op") === "video" ? "video" : "image";
    const seconds = Number(q.get("seconds"));
    const quality = q.get("quality");
    // The clip a take copies movement from: drive (an asset id, or "none" for none), from and to.
    const follow = q.get("drive");
    const at = (k: string) => (q.get(k) === null || q.get(k) === "" ? undefined : Number(q.get(k)));
    // What a take lip-syncs to: speech "lines" (the ones heard while the shot plays, or `lines`), a file's id (from
    // speechFrom to speechTo), or "none"; and clip "take" to change the mouths in the clip the shot shows.
    const says = q.get("speech");
    const lines = q.get("lines")?.split(",").filter(Boolean);
    // The blockout a take keeps the camera of: "blockout" (shot's own blockout), a legacy cut id, or "none"; plus cameraShots and cameraMode.
    const keeps = q.get("camera");
    const cameraShots = q.get("cameraShots")?.split(",").filter(Boolean);
    const cameraMode = q.get("cameraMode") === "sheet" ? ("sheet" as const) : q.get("cameraMode") === "video" ? ("video" as const) : undefined;
    const refs = q.get("refs")?.split(",").filter(Boolean);
    const rawVideo = q.get("videoRefs");
    let videoRefs: VideoRef[] | null | undefined;
    if (rawVideo === "none") videoRefs = null;
    else if (rawVideo !== null) {
      try {
        videoRefs = VideoRef.array().parse(JSON.parse(rawVideo));
      } catch {
        return json(res, 400, { error: "videoRefs must be a JSON array of video references" });
      }
    }
    const rawAudio = q.get("audioRefs");
    let audioRefsAsk: { audioRefs?: MakeAsk["audioRefs"] } = {};
    if (rawAudio === "none") audioRefsAsk = { audioRefs: null };
    else if (rawAudio) {
      try {
        const parsed = JSON.parse(rawAudio);
        if (Array.isArray(parsed)) audioRefsAsk = { audioRefs: parsed as NonNullable<MakeAsk["audioRefs"]> };
      } catch {
        return json(res, 400, { error: "audioRefs must be JSON" });
      }
    }
    const speech = says === "none" ? { speech: null } : says === "lines" ? { speech: lines?.length ? { lines } : {} } : says ? { speech: { asset: says, from: at("speechFrom"), to: at("speechTo") } } : {};
    const cameraAsk =
      keeps === "none"
        ? { camera: null }
        : keeps === "blockout"
          ? { camera: { blockout: true as const, ...(cameraMode ? { mode: cameraMode } : {}) } }
          : keeps
            ? { camera: { cut: keeps, ...(cameraShots?.length ? { shots: cameraShots } : {}), ...(cameraMode ? { mode: cameraMode } : {}) } }
            : {};
    try {
      const sheetKindRaw = q.get("sheetKind");
      const sheetKind =
        sheetKindRaw === "portrait" ||
        sheetKindRaw === "face-sheet" ||
        sheetKindRaw === "outfit-sheet" ||
        sheetKindRaw === "sheet" ||
        sheetKindRaw === "set-hero" ||
        sheetKindRaw === "set-cutaway" ||
        sheetKindRaw === "set-view" ||
        sheetKindRaw === "set-tour"
          ? (sheetKindRaw as SheetKind)
          : undefined;
      const view = q.get("view") ?? undefined;
      const castPackRaw = q.get("castPack");
      const castPack =
        castPackRaw === "split-360" || castPackRaw === "split-single" || castPackRaw === "combined" ? castPackRaw : undefined;
      return json(
        res,
        200,
        makeChoices(id, {
          op,
          cut: q.get("cut") ?? undefined,
          shot: q.get("shot") ?? undefined,
          sheet: q.get("sheet") ?? undefined,
          ...(sheetKind ? { sheetKind } : {}),
          ...(view ? { view } : {}),
          ...(q.get("portrait") === "1" ? { portrait: true } : {}),
          ...(q.get("usePortrait") === "0" ? { usePortrait: false } : {}),
          ...(q.get("includeCastRefs") === "1" ? { includeCastRefs: true } : {}),
          ...(castPack ? { castPack } : {}),
          start: q.get("start") ?? undefined,
          ...(q.get("end") === "none" ? { end: null } : q.get("end") ? { end: q.get("end")! } : {}),
          ...(refs?.length ? { refs } : {}),
          ...(follow === "none" ? { drive: null } : follow ? { drive: { asset: follow, from: at("from"), to: at("to") } } : {}),
          ...speech,
          ...cameraAsk,
          videoRefs,
          ...audioRefsAsk,
          ...(q.get("clip") === "take" ? { clip: "take" as const } : {}),
          ...(q.get("fromDraft") ? { fromDraft: q.get("fromDraft")! } : {}),
          prompt: q.get("prompt") ?? undefined,
          aspect: q.get("aspect") ?? undefined,
          count: Number(q.get("count")) || undefined,
          via: q.get("via") ?? undefined,
          ...(quality === "rough" || quality === "final" ? { quality } : {}),
          ...(seconds > 0 ? { seconds } : {}),
        }),
      );
    } catch (err) {
      return json(res, 400, { error: said(err) });
    }
  }
  // Smart Prep: lightweight fast-model planning that turns a short description into a pre-filled Creation Screen plan.
  if (section === "projects" && id && action === "make" && parts[3] === "prepare" && req.method === "POST") {
    const body = JSON.parse((await readBody(req)) || "{}") as { cut?: string; shot?: string; intent?: string };
    if (!body.intent?.trim()) return json(res, 400, { error: "Describe what you want to make" });
    try {
      return json(res, 200, await prepareMake(id, { cut: body.cut, shot: body.shot, intent: body.intent.trim() }));
    } catch (err) {
      return json(res, 400, { error: said(err) });
    }
  }
  // A pass over many shots: what it would cost with each model, then making it (all or nothing).
  if (section === "projects" && id && action === "make" && parts[3] === "estimate" && req.method === "POST") {
    const body = JSON.parse((await readBody(req)) || "{}") as { asks?: MakeAsk[] };
    if (!body.asks?.length) return json(res, 400, { error: "Estimate what?" });
    return json(res, 200, estimate(id, body.asks));
  }
  if (section === "projects" && id && action === "make" && !parts[3] && req.method === "POST") {
    const body = JSON.parse((await readBody(req)) || "{}") as MakeAsk & { asks?: MakeAsk[] };
    const asks = body.asks ?? [body];
    if (!asks.length || asks.some((a) => a.op !== "image" && a.op !== "video")) return json(res, 400, { error: "Make a still or a video?" });
    try {
      if (!body.asks) return json(res, 200, startMake(id, body));
      const { plans, usd } = startMakeAll(id, asks);
      return json(res, 200, { jobs: plans.flatMap((p) => p.jobs), usd });
    } catch (err) {
      return json(res, 400, { error: said(err) });
    }
  }
  if (section === "projects" && id && action === "jobs" && req.method === "GET") {
    void driveJobs(id);
    return json(res, 200, listJobs(id));
  }
  if (section === "projects" && id && action === "jobs" && parts[3] === "cancel" && req.method === "POST") {
    const body = JSON.parse((await readBody(req)) || "{}") as { ids?: string[] };
    return json(res, 200, await cancelJobs(id, body.ids ?? []));
  }
  // Someone found in a clip or photo becomes a cast member (or joins one), with a still of them cut from it.
  // A cast member (or variant) was renamed in the studio: the jobs still being made follow it.
  if (section === "projects" && id && action === "jobs" && parts[3] === "rename" && req.method === "POST") {
    const body = JSON.parse((await readBody(req)) || "{}") as { from?: string; to?: string; merge?: string };
    // A look merged into the plain one ("cat/heist" into "cat") moves its jobs the same way.
    if (body.merge?.includes("/")) return json(res, 200, { moved: mergeInJobs(id, body.merge) });
    if (!body.from || !body.to) return json(res, 400, { error: "Renamed from what, to what?" });
    return json(res, 200, { moved: renameInJobs(id, body.from, body.to) });
  }
  // What was said in a clip: who could transcribe it here and for how much, then doing it (a job), then reading it.
  if (section === "projects" && id && action === "transcribe" && req.method === "GET") {
    const q = new URL(req.url ?? "", "http://local").searchParams;
    const a = loadProject(id).project.assets.find((x) => x.id === q.get("asset"));
    return json(res, 200, await transcribeChoices(a?.duration, q.get("speakers") === "1"));
  }
  if (section === "projects" && id && action === "transcribe" && req.method === "POST") {
    const body = JSON.parse((await readBody(req)) || "{}") as { asset?: string; with?: string; speakers?: boolean; people?: number };
    if (!body.asset) return json(res, 400, { error: "Transcribe which clip?" });
    const job = startJob("transcribe", id, async (j) => {
      const r = await transcribeAsset(id, body.asset!, { with: body.with, speakers: body.speakers, people: body.people, onProgress: (f) => (j.progress = f * 0.95) });
      return `${r.transcript.words.length}`;
    });
    return json(res, 202, job);
  }
  // Who a speaker in a transcript is (a cast member, or someone new), then the same voice looked for in the other
  // clips; or just the looking.
  if (section === "projects" && id && action === "speakers" && req.method === "POST") {
    const body = JSON.parse((await readBody(req)) || "{}") as { asset?: string; speaker?: string; cast?: string; name?: string };
    if (!body.asset || !body.speaker) return json(res, 400, { error: "Which speaker, in which clip?" });
    const { nameSpeaker, findVoices } = await import("./heard.ts");
    const member = nameSpeaker(id, body.asset, body.speaker, { cast: body.cast, name: body.name });
    if (!member) return json(res, 200, { member: null, found: [] });
    const job = startJob("transcribe", id, async () => {
      const r = await findVoices(id, { members: [member] });
      // Their face, wherever their voice is now known.
      const { followPeople } = await import("./heard.ts");
      const more = await followPeople(id, [body.asset!, ...r.found.map((f) => f.asset)]);
      return JSON.stringify({ member, found: [...r.found, ...more.found], joined: more.joined, why: r.why });
    });
    return json(res, 202, job);
  }
  if (section === "projects" && id && action === "transcripts" && parts[3] && req.method === "GET") {
    const t = readTranscript(id, parts[3]);
    if (!t) return json(res, 404, { error: "It hasn't been transcribed" });
    return json(res, 200, { ...t, lines: transcriptLines(t) });
  }
  // A word heard wrong, put right (what captions and subtitles show); its timing stays.
  if (section === "projects" && id && action === "transcripts" && parts[3] && req.method === "POST") {
    const body = JSON.parse((await readBody(req)) || "{}") as { i?: number; w?: string; touch?: boolean };
    const { correctWord } = await import("./transcribe.ts");
    try {
      return json(res, 200, correctWord(id, parts[3], body.i ?? -1, body.w ?? "", { touch: body.touch }));
    } catch (err) {
      return json(res, 400, { error: err instanceof Error ? err.message : String(err) });
    }
  }
  // What's said in a cut as a subtitle file (.srt or .vtt), from its narration and its footage's transcripts.
  if (section === "projects" && id && action === "subtitles" && req.method === "GET") {
    const q = new URL(req.url ?? "", "http://local").searchParams;
    const kind = q.get("kind") === "vtt" ? "vtt" : "srt";
    const { subtitlesFor } = await import("./transcribe.ts");
    const text = subtitlesFor(id, { cut: q.get("cut") ?? undefined, format: q.get("format") ?? undefined, kind });
    res.setHeader("content-type", kind === "vtt" ? "text/vtt; charset=utf-8" : "application/x-subrip; charset=utf-8");
    res.setHeader("content-disposition", `attachment; filename="${id}.${kind}"`);
    return res.end(text);
  }
  // Its voices cleaned of hiss and hum: who could do it here and for how much, then doing it (a job), or undoing it.
  if (section === "projects" && id && action === "clean" && req.method === "GET") {
    const q = new URL(req.url ?? "", "http://local").searchParams;
    const a = loadProject(id).project.assets.find((x) => x.id === q.get("asset"));
    const { fixChoices } = await import("./clean.ts");
    return json(res, 200, await fixChoices("clean", { seconds: a?.duration ?? 0 }));
  }
  if (section === "projects" && id && action === "clean" && req.method === "POST") {
    const body = JSON.parse((await readBody(req)) || "{}") as { asset?: string; with?: string; strength?: CleanStrength; everywhere?: boolean; keepMusic?: boolean; again?: boolean };
    if (!body.asset) return json(res, 400, { error: "Clean which clip?" });
    const { cleanSound } = await import("./clean.ts");
    const job = startJob("clean", id, async (j) => {
      const r = await cleanSound(id, body.asset!, { ...body, onProgress: (f) => (j.progress = f * 0.98) });
      return JSON.stringify({ by: r.choice.label, spans: r.spans, reused: r.reused, keepMusic: r.keepMusic, costUsd: r.costUsd });
    });
    return json(res, 202, job);
  }
  if (section === "projects" && id && action === "stems" && req.method === "POST") {
    const body = JSON.parse((await readBody(req)) || "{}") as { asset?: string; mode?: "two-stem" | "four-stem"; addAssets?: boolean; again?: boolean };
    if (!body.asset) return json(res, 400, { error: "Separate stems for which clip?" });
    const { separateStems } = await import("./demucs.ts");
    const job = startJob("stems", id, async (j) => {
      const r = await separateStems(id, body.asset!, { mode: body.mode, addAssets: body.addAssets, again: body.again, onProgress: (f) => (j.progress = f * 0.98) });
      return JSON.stringify({ tracks: r.asset.stems?.tracks ?? [], reused: r.reused, added: r.added.map((a) => a.id) });
    });
    return json(res, 202, job);
  }
  if (section === "projects" && id && action === "shift-audio" && req.method === "POST") {
    const body = JSON.parse((await readBody(req)) || "{}") as { asset?: string; semitones?: number; speed?: number; keepMusic?: boolean; formantPreserve?: boolean };
    if (!body.asset) return json(res, 400, { error: "Shift audio on which clip?" });
    const { shiftAudio } = await import("./audio.ts");
    try {
      const r = await shiftAudio(id, body.asset, body);
      return json(res, 200, { pitch: r.asset.pitch, engine: r.engine, keepMusic: r.keepMusic });
    } catch (err) {
      return json(res, 400, { error: said(err) });
    }
  }
  if (section === "projects" && id && action === "shift-audio" && req.method === "DELETE") {
    const q = new URL(req.url ?? "", "http://local").searchParams;
    const { unpitchAudio } = await import("./audio.ts");
    unpitchAudio(id, q.get("asset") ?? "");
    return json(res, 200, { ok: true });
  }
  // Several cameras on one event, lined up by their sound (a job), and which of them has each speaker.
  if (section === "projects" && id && action === "angles" && req.method === "POST") {
    const body = JSON.parse((await readBody(req)) || "{}") as { assets?: string[] };
    const { syncAngles } = await import("./multicam.ts");
    const job = startJob("angles", id, async (j) => JSON.stringify(await syncAngles(id, body.assets ?? [], (f) => (j.progress = f * 0.98))));
    return json(res, 202, job);
  }
  // How loud each clip shot's words are, and the volume that evens them out.
  if (section === "projects" && id && action === "even-out" && req.method === "GET") {
    const { evenOut } = await import("./multicam.ts");
    return json(res, 200, await evenOut(id, new URL(req.url ?? "", "http://local").searchParams.get("cut") ?? undefined));
  }
  // Quantitative color-grade matching across clips, AI-generated takes, and coded/3D shots.
  if (section === "projects" && id && action === "match-grade" && req.method === "POST") {
    const body = JSON.parse((await readBody(req)) || "{}") as import("./grade.ts").MatchGradeRequest;
    const { matchGrade } = await import("./grade.ts");
    try {
      const r = await matchGrade(id, body);
      return json(res, 200, {
        grade: r.grade,
        applied: r.applied,
        target: r.target,
        reference: r.reference,
        before: r.before,
        after: r.after,
        referenceTone: r.referenceTone,
        table: r.table,
        sheetUrl: r.sheetUrl,
      });
    } catch (err) {
      return json(res, 400, { error: said(err) });
    }
  }
  if (section === "projects" && id && action === "angles" && req.method === "GET") {
    const group = new URL(req.url ?? "", "http://local").searchParams.get("group") ?? "";
    const { speakersOfGroup } = await import("./multicam.ts");
    return json(res, 200, await speakersOfGroup(id, group));
  }
  if (section === "projects" && id && action === "clean" && req.method === "DELETE") {
    const q = new URL(req.url ?? "", "http://local").searchParams;
    const { uncleanSound } = await import("./clean.ts");
    uncleanSound(id, q.get("asset") ?? "");
    return json(res, 200, { ok: true });
  }
  // A stretch of a clip restored (less noise, steadier, bigger, smoother): what it'd take, then doing it (a job).
  if (section === "projects" && id && action === "restore" && req.method === "GET") {
    const q = new URL(req.url ?? "", "http://local").searchParams;
    const a = loadProject(id).project.assets.find((x) => x.id === q.get("asset"));
    const { fixChoices } = await import("./clean.ts");
    const { restoredSize } = await import("@beatsheet/schema");
    const seconds = Number(q.get("to") ?? a?.duration ?? 0) - Number(q.get("from") ?? 0);
    const upscale = Number(q.get("upscale") ?? 2);
    const fps = q.get("fps") ? Number(q.get("fps")) : undefined;
    const ask = { seconds, width: a?.width, height: a?.height, fps: restoredSize(a ?? {}, { fps }).fps ?? a?.fps, upscale };
    return json(res, 200, { upscale: await fixChoices("upscale", ask), frames: await fixChoices("frames", { ...ask, fps: a?.fps }) });
  }
  if (section === "projects" && id && action === "restore" && req.method === "POST") {
    const body = JSON.parse((await readBody(req)) || "{}") as { asset?: string; from?: number; to?: number; steps?: RestoreSteps; upscaleWith?: string; use?: boolean; cut?: string };
    if (!body.asset || !body.steps) return json(res, 400, { error: "Restore which clip, and how?" });
    const { restoreClip, restorePlan } = await import("./restore.ts");
    // Asked about first, so a request that can't run says why at once rather than as a failed job.
    try {
      await restorePlan(id, body.asset, { from: body.from, to: body.to, steps: body.steps, upscaleWith: body.upscaleWith });
    } catch (err) {
      return json(res, 400, { error: said(err) });
    }
    const job = startJob("restore", id, async (j) => {
      const r = await restoreClip(id, body.asset!, {
        from: body.from,
        to: body.to,
        steps: body.steps!,
        upscaleWith: body.upscaleWith,
        ...(body.use ? { use: { cut: body.cut } } : {}),
        onProgress: (f, stage) => {
          j.progress = f * 0.99;
          if (stage && j.log.at(-1) !== stage) j.log.push(stage);
        },
      });
      return JSON.stringify({ asset: r.asset.id, shots: r.shots, costUsd: r.costUsd, seconds: r.seconds });
    });
    return json(res, 202, job);
  }
  // Shots of a clip showing one of its versions, or back to the clip.
  if (section === "projects" && id && action === "version" && req.method === "POST") {
    const body = JSON.parse((await readBody(req)) || "{}") as { version?: string; cut?: string; shots?: string[]; off?: boolean };
    if (!body.version) return json(res, 400, { error: "Which version?" });
    const { useVersion } = await import("./restore.ts");
    try {
      return json(res, 200, { shots: useVersion(id, body.version, { cut: body.cut, shots: body.shots, off: body.off }) });
    } catch (err) {
      return json(res, 400, { error: said(err) });
    }
  }
  // Light Sphere Relighting: estimate cost / model choices, start a relight job, or extract a light sphere from a still.
  if (section === "projects" && id && action === "relight" && req.method === "GET") {
    const q = new URL(req.url ?? "", "http://local").searchParams;
    const asset = q.get("asset");
    if (!asset) return json(res, 400, { error: "Relight which clip?" });
    const { relightPlan } = await import("./relight.ts");
    try {
      const from = q.get("from") ? Number(q.get("from")) : undefined;
      const to = q.get("to") ? Number(q.get("to")) : undefined;
      const quality = q.get("quality") === "final" ? ("final" as const) : ("rough" as const);
      return json(
        res,
        200,
        relightPlan(id, asset, {
          cut: q.get("cut") ?? undefined,
          from,
          to,
          preset: q.get("preset") ?? undefined,
          sphere: q.get("sphere") ?? undefined,
          prompt: q.get("prompt") ?? undefined,
          quality,
          model: q.get("model") ?? undefined,
          via: q.get("via") ?? undefined,
        }),
      );
    } catch (err) {
      return json(res, 400, { error: said(err) });
    }
  }
  if (section === "projects" && id && action === "relight" && req.method === "POST") {
    const body = JSON.parse((await readBody(req)) || "{}") as {
      asset?: string;
      cut?: string;
      from?: number;
      to?: number;
      preset?: string;
      sphere?: string;
      prompt?: string;
      quality?: "rough" | "final";
      model?: string;
      via?: string;
      use?: boolean;
      saveToLook?: boolean;
    };
    if (!body.asset) return json(res, 400, { error: "Relight which clip?" });
    const { relightClip } = await import("./relight.ts");
    try {
      return json(res, 200, await relightClip(id, body.asset, body));
    } catch (err) {
      return json(res, 400, { error: said(err) });
    }
  }
  // Live-footage restyle: lock acting, camera, and audio while upgrading location, lighting, wardrobe, or held props.
  if (section === "projects" && id && action === "restyle" && req.method === "GET") {
    const q = new URL(req.url ?? "", "http://local").searchParams;
    const asset = q.get("asset");
    if (!asset) return json(res, 400, { error: "Restyle which clip?" });
    const { restylePlan } = await import("./restyle.ts");
    try {
      const from = q.get("from") ? Number(q.get("from")) : undefined;
      const to = q.get("to") ? Number(q.get("to")) : undefined;
      const count = q.get("count") ? Number(q.get("count")) : undefined;
      const quality = q.get("quality") === "final" ? ("final" as const) : ("rough" as const);
      const list = (k: string) => q.getAll(k).flatMap((v) => v.split(",")).map((s) => s.trim()).filter(Boolean);
      const plan = restylePlan(id, asset, {
        cut: q.get("cut") ?? undefined,
        from,
        to,
        location: q.get("location") ?? undefined,
        lighting: q.get("lighting") ?? undefined,
        wardrobe: q.get("wardrobe") ?? undefined,
        props: q.get("props") ?? undefined,
        prompt: q.get("prompt") ?? undefined,
        locationRef: q.get("locationRef") ?? undefined,
        lookRef: q.get("lookRef") ?? undefined,
        propRefs: list("propRef"),
        refs: list("ref"),
        cast: list("cast"),
        count,
        quality,
        model: q.get("model") ?? undefined,
        via: q.get("via") ?? undefined,
      });
      return json(res, 200, {
        from: plan.from,
        to: plan.to,
        seconds: plan.seconds,
        count: plan.count,
        prompt: plan.prompt,
        choices: plan.choices,
      });
    } catch (err) {
      return json(res, 400, { error: said(err) });
    }
  }
  if (section === "projects" && id && action === "restyle" && req.method === "POST") {
    const body = JSON.parse((await readBody(req)) || "{}") as import("./restyle.ts").RestyleOpts & { asset?: string };
    if (!body.asset) return json(res, 400, { error: "Restyle which clip?" });
    const { restyleClip } = await import("./restyle.ts");
    try {
      return json(res, 200, restyleClip(id, body.asset, body));
    } catch (err) {
      return json(res, 400, { error: said(err) });
    }
  }
  // The quote covers the complete plan, including its price, resolved frame times and dimensions.
  if (section === "projects" && id && action === "ltx" && req.method === "POST") {
    const { LtxOptions, ltxClip, ltxPlan } = await import("./ltx.ts");
    const { z } = await import("zod");
    try {
      const ask = LtxOptions.extend({
        asset: z.string().min(1), preview: z.boolean().default(true), quote: z.string().optional(),
      }).strict();
      const { asset, preview, quote, ...opts } = ask.parse(JSON.parse(await readBody(req)));
      const plan = ltxPlan(id, asset, opts);
      const current = createHash("sha256").update(JSON.stringify([id, plan])).digest("hex");
      const connected = !!readSettings().services.fal;
      if (preview) return json(res, 200, { ...plan, quote: current, connected });
      if (quote !== current) return json(res, 409, { error: "Preview the current edit and price before starting it." });
      if (!connected) return json(res, 400, { error: "Connect fal in Settings → Media services." });
      const job = startJob("ltx", id, async (j) => {
        const result = await ltxClip(id, asset, {
          ...opts,
          onProgress: (progress, stage) => {
            j.progress = progress;
            if (stage) j.log.push(stage);
          },
        });
        return result.asset.id;
      });
      return json(res, 202, job);
    } catch (err) {
      return json(res, 400, { error: said(err) });
    }
  }
  if (section === "projects" && id && action === "light-sphere" && req.method === "POST") {
    const body = JSON.parse((await readBody(req)) || "{}") as { asset?: string; preset?: string; prompt?: string; model?: string; via?: string; setLook?: boolean };
    const { ensurePresetSphere, extractLightSphere } = await import("./relight.ts");
    try {
      if (body.preset) {
        const asset = await ensurePresetSphere(id, body.preset);
        if (body.setLook) {
          updateFile(id, (d) => {
            const look = (d.look ??= {});
            look.lightSphere = asset.id;
            look.lightPreset = body.preset;
          });
        }
        return json(res, 200, { asset });
      }
      if (!body.asset) return json(res, 400, { error: "Pass a reference still (asset) or a built-in preset" });
      return json(res, 200, extractLightSphere(id, { asset: body.asset, prompt: body.prompt, model: body.model, via: body.via }));
    } catch (err) {
      return json(res, 400, { error: said(err) });
    }
  }
  // Infinite Camera Angles & Multi-Pass Evolution (reangle_clip): estimate or start.
  if (section === "projects" && id && action === "reangle" && req.method === "POST") {
    const body = JSON.parse((await readBody(req)) || "{}") as {
      asset?: string;
      cut?: string;
      from?: number;
      to?: number;
      fromCut?: { cut?: string; from: number; to: number };
      angles?: ReangleBeat[];
      prompt?: string;
      cast?: string[];
      refs?: string[];
      quality?: "rough" | "final";
      model?: string;
      via?: string;
      count?: number;
      paddingSeconds?: number;
      registerAsAngle?: boolean;
      angleGroup?: string;
      label?: string;
      estimate?: boolean;
    };
    if (!body.angles?.length) return json(res, 400, { error: "Add at least one camera angle beat" });
    const { reangleClip, reanglePlan } = await import("./reangle.ts");
    try {
      if (body.estimate) return json(res, 200, reanglePlan(id, body.asset, { ...body, angles: body.angles }));
      return json(res, 200, await reangleClip(id, body.asset, { ...body, angles: body.angles }));
    } catch (err) {
      return json(res, 400, { error: said(err) });
    }
  }
  // Copyright-Safe Look Extractor (cinematography lock, palette, optional light sphere & own-photo restyle).
  if (section === "projects" && id && action === "extract-look" && req.method === "POST") {
    const body = JSON.parse((await readBody(req)) || "{}") as {
      asset?: string;
      saveToLook?: boolean;
      extractSphere?: boolean;
      restyleAsset?: string;
      model?: string;
      via?: string;
    };
    if (!body.asset) return json(res, 400, { error: "Pass a reference still (asset)" });
    const { extractLook } = await import("./look.ts");
    try {
      return json(res, 200, await extractLook(id, { ...body, asset: body.asset }));
    } catch (err) {
      return json(res, 400, { error: said(err) });
    }
  }
  // ElevenLabs Voice Design (preview 3 candidates or save one and assign to cast).
  if (section === "projects" && id && action === "voice-design" && req.method === "POST") {
    const body = JSON.parse((await readBody(req)) || "{}") as {
      action?: "preview" | "save";
      description?: string;
      text?: string;
      generatedVoiceId?: string;
      name?: string;
      cast?: string;
    };
    const { designVoicePreviews, saveDesignedVoice } = await import("./voices.ts");
    try {
      if (body.action === "save") {
        if (!body.generatedVoiceId || !body.name?.trim() || !body.description?.trim()) {
          return json(res, 400, { error: "Pass generatedVoiceId, name, and description" });
        }
        const saved = await saveDesignedVoice({ name: body.name.trim(), description: body.description.trim(), generatedVoiceId: body.generatedVoiceId });
        if (body.cast) {
          updateFile(id, (d) => {
            const m = d.cast?.find((x) => x.id === body.cast);
            if (m) {
              m.voice = saved.voiceId;
              if (!m.voiceProfile) m.voiceProfile = body.description!.trim();
            }
          });
        }
        return json(res, 200, saved);
      }
      if (!body.description?.trim()) return json(res, 400, { error: "Describe the voice to design" });
      const { PHONETIC_PANGRAMS } = await import("./voicesheet.ts");
      const outDir = join(projectDir(id), "made", "voices");
      const { previews } = await designVoicePreviews({ description: body.description.trim(), text: body.text?.trim() || PHONETIC_PANGRAMS.en, outDir });
      return json(res, 200, {
        previews: previews.map((p) => ({
          generatedVoiceId: p.generatedVoiceId,
          audioBase64: readFileSync(p.file).toString("base64"),
          mediaType: p.mediaType ?? "audio/mpeg",
          duration: p.duration,
        })),
      });
    } catch (err) {
      return json(res, 400, { error: said(err) });
    }
  }
  // Speaking Video Character Reference (voiceSheet) and Silent Prop Scale Video (scaleVideo).
  if (section === "projects" && id && action === "voice-sheet" && req.method === "POST") {
    const body = JSON.parse((await readBody(req)) || "{}") as {
      cast?: string;
      cut?: string;
      voiceSample?: string;
      voice?: string;
      language?: "en" | "ko";
      personality?: "neutral" | "cool" | "warm" | "bratty" | "timid" | "aggressive";
      text?: string;
      quality?: "rough" | "final";
      model?: string;
      via?: string;
    };
    if (!body.cast) return json(res, 400, { error: "Which cast member?" });
    const { makeVoiceSheet } = await import("./voicesheet.ts");
    try {
      return json(res, 200, await makeVoiceSheet(id, body.cast, body));
    } catch (err) {
      return json(res, 400, { error: said(err) });
    }
  }
  if (section === "projects" && id && action === "prop-scale" && req.method === "POST") {
    const body = JSON.parse((await readBody(req)) || "{}") as {
      prop?: string;
      cut?: string;
      carrier?: string;
      realSize?: string;
      seconds?: number;
      quality?: "rough" | "final";
      model?: string;
      via?: string;
    };
    if (!body.prop) return json(res, 400, { error: "Which prop?" });
    const { makePropScaleVideo } = await import("./voicesheet.ts");
    try {
      return json(res, 200, makePropScaleVideo(id, body.prop, body));
    } catch (err) {
      return json(res, 400, { error: said(err) });
    }
  }
  // Coded scene emitted events (`events(props, duration, ctx)`) for `scene-event` timeline anchors.
  if (section === "projects" && id && action === "scene-events" && req.method === "GET") {
    const q = new URL(req.url ?? "", "http://local").searchParams;
    try {
      const { project } = loadProject(id, q.get("cut") ?? undefined);
      const events = await sceneEventsForProject(id, project, q.get("format") ?? undefined);
      return json(res, 200, { events });
    } catch (err) {
      return json(res, 400, { error: said(err) });
    }
  }
  // DAW-style Take Comping / Mining: split a generated shot into ordered sub-slices across takes.
  if (section === "projects" && id && action === "comp-takes" && req.method === "POST") {
    const body = JSON.parse((await readBody(req)) || "{}") as { cut?: string; shot?: string; slices?: TakeSlice[] };
    if (!body.shot || !body.slices?.length) return json(res, 400, { error: "Pass shot and at least one take slice" });
    try {
      const { project, version } = loadProject(id, body.cut);
      const doc = structuredClone(project);
      const tl = resolveTimeline(doc, doc.formats[0]!.id);
      const created = compTakes(doc, tl, body.shot, body.slices);
      if (!created?.length) return json(res, 400, { error: `Couldn't comp shot "${body.shot}" with those slices` });
      const saved = saveProject(id, doc, version);
      return json(res, 200, { ok: true, shots: created, version: saved.version });
    } catch (err) {
      return json(res, 400, { error: said(err) });
    }
  }
  // Detect visual cuts inside a clip or multi-shot take (populates shot-1, shot-2... moments).
  if (section === "projects" && id && action === "split-cuts" && req.method === "POST") {
    const body = JSON.parse((await readBody(req)) || "{}") as { asset?: string; threshold?: number };
    if (!body.asset) return json(res, 400, { error: "Split which clip?" });
    const { splitAtCuts } = await import("./shotsplit.ts");
    try {
      return json(res, 200, { moments: await splitAtCuts(id, body.asset, { threshold: body.threshold }) });
    } catch (err) {
      return json(res, 400, { error: said(err) });
    }
  }
  // Character Replacement (Fast face mesh / Advanced depth+silhouette+mesh) via Seedance 2.5.
  if (section === "projects" && id && action === "swap" && req.method === "GET") {
    const q = new URL(req.url ?? "", "http://local").searchParams;
    const asset = q.get("asset");
    const cast = q.get("cast");
    if (!asset || !cast) return json(res, 400, { error: "Pass asset and cast" });
    const { swapPlan } = await import("./swap.ts");
    try {
      return json(
        res,
        200,
        swapPlan(id, asset, {
          cut: q.get("cut") ?? undefined,
          cast,
          mode: q.get("mode") === "advanced" ? "advanced" : "fast",
          subject: q.get("subject") ?? undefined,
          from: q.get("from") ? Number(q.get("from")) : undefined,
          to: q.get("to") ? Number(q.get("to")) : undefined,
          quality: q.get("quality") === "final" ? "final" : "rough",
          prompt: q.get("prompt") ?? undefined,
        }),
      );
    } catch (err) {
      return json(res, 400, { error: said(err) });
    }
  }
  if (section === "projects" && id && action === "swap" && req.method === "POST") {
    const body = JSON.parse((await readBody(req)) || "{}") as {
      asset?: string;
      cut?: string;
      cast?: string;
      mode?: "fast" | "advanced";
      subject?: string;
      matteAsset?: string;
      from?: number;
      to?: number;
      prompt?: string;
      quality?: "rough" | "final";
      model?: string;
      via?: string;
      use?: boolean;
      pitchShift?: number;
      keepMusic?: boolean;
    };
    if (!body.asset || !body.cast) return json(res, 400, { error: "Swap which clip, and into which character?" });
    const { swapCharacter } = await import("./swap.ts");
    try {
      return json(res, 200, await swapCharacter(id, body.asset, { ...body, cast: body.cast }));
    } catch (err) {
      return json(res, 400, { error: said(err) });
    }
  }
  // Facial Performance Transfer ("Act it yourself"): MediaPipe ARKit blendshapes -> kit:ClayHead mask -> Seedance 2.5.
  if (section === "projects" && id && action === "face-track" && req.method === "POST") {
    const body = JSON.parse((await readBody(req)) || "{}") as { asset?: string; from?: number; to?: number; again?: boolean };
    if (!body.asset) return json(res, 400, { error: "Track facial performance on which clip?" });
    const { trackFacePerformance } = await import("./perform.ts");
    const job = startJob("perform", id, async (j) => {
      j.progress = 0.2;
      const r = await trackFacePerformance(id, body.asset!, { from: body.from, to: body.to, again: body.again });
      j.progress = 0.99;
      return JSON.stringify({ file: r.file, frames: r.track.frames.length, duration: r.track.duration, reused: r.reused });
    });
    return json(res, 202, job);
  }
  if (section === "projects" && id && action === "perform" && req.method === "GET") {
    const q = new URL(req.url ?? "", "http://local").searchParams;
    const driver = q.get("driver");
    if (!driver) return json(res, 400, { error: "Pass driver clip asset id" });
    const { performPlan } = await import("./perform.ts");
    try {
      return json(
        res,
        200,
        performPlan(id, {
          cut: q.get("cut") ?? undefined,
          driver,
          shot: q.get("shot") ?? undefined,
          cast: q.get("cast") ?? undefined,
          start: q.get("start") ?? undefined,
          from: q.get("from") ? Number(q.get("from")) : undefined,
          to: q.get("to") ? Number(q.get("to")) : undefined,
          quality: q.get("quality") === "final" ? "final" : "rough",
          prompt: q.get("prompt") ?? undefined,
        }),
      );
    } catch (err) {
      return json(res, 400, { error: said(err) });
    }
  }
  if (section === "projects" && id && action === "perform" && req.method === "POST") {
    const body = JSON.parse((await readBody(req)) || "{}") as {
      cut?: string;
      driver?: string;
      from?: number;
      to?: number;
      shot?: string;
      cast?: string;
      start?: string;
      prompt?: string;
      intensity?: number;
      smooth?: number;
      quality?: "rough" | "final";
      model?: string;
      via?: string;
      count?: number;
    };
    if (!body.driver) return json(res, 400, { error: "Which performance clip should drive the face?" });
    const { transferPerformance } = await import("./perform.ts");
    try {
      return json(res, 200, await transferPerformance(id, { ...body, driver: body.driver }));
    } catch (err) {
      return json(res, 400, { error: said(err) });
    }
  }
  // A long file (a tape, a DVD) split into its shots, as moments.
  if (section === "projects" && id && action === "split" && req.method === "POST") {
    const body = JSON.parse((await readBody(req)) || "{}") as { asset?: string; threshold?: number };
    if (!body.asset) return json(res, 400, { error: "Split which clip?" });
    try {
      const { splitAtCuts } = await import("./shotsplit.ts");
      return json(res, 200, { shots: await splitAtCuts(id, body.asset, { threshold: body.threshold }) });
    } catch (err) {
      return json(res, 400, { error: said(err) });
    }
  }
  // A still of a clip's last frame (or of a moment in it), to start the next clip from.
  if (section === "projects" && id && action === "frame" && req.method === "POST") {
    const body = JSON.parse((await readBody(req)) || "{}") as { asset?: string; at?: number };
    if (!body.asset) return json(res, 400, { error: "From which clip?" });
    try {
      return json(res, 200, await stillFromClip(id, body.asset, typeof body.at === "number" ? body.at : undefined));
    } catch (err) {
      return json(res, 400, { error: said(err) });
    }
  }
  if (section === "projects" && id && action === "cast" && parts[3] === "from-subject" && req.method === "POST") {
    const body = JSON.parse((await readBody(req)) || "{}") as { asset?: string; subject?: string; into?: string };
    if (!body.asset || !body.subject) return json(res, 400, { error: "Which asset, and which subject in it?" });
    try {
      return json(res, 200, await castFromSubject(id, { asset: body.asset, subject: body.subject, into: body.into }));
    } catch (err) {
      return json(res, 400, { error: said(err) });
    }
  }
  // A cast member's description, written from its pictures by a vision model; the studio puts it in the field to edit.
  // What a cast member wears in one of their photos, cut below the face, into one of its looks' wardrobe.
  if (section === "projects" && id && action === "cast" && parts[3] && parts[4] === "wardrobe" && req.method === "POST") {
    const body = JSON.parse((await readBody(req)) || "{}") as { asset?: string; look?: string };
    if (!body.asset) return json(res, 400, { error: "From which photo?" });
    try {
      return json(res, 200, await wardrobeFrom(id, { asset: body.asset, look: body.look ? `${parts[3]}/${body.look}` : parts[3] }));
    } catch (err) {
      return json(res, 400, { error: said(err) });
    }
  }
  if (section === "projects" && id && action === "cast" && parts[3] && parts[4] === "photos" && req.method === "POST") {
    const body = JSON.parse((await readBody(req)) || "{}") as {
      paths?: string[];
      files?: { name: string; data: string }[];
      look?: string;
      role?: CastPhotoRole;
      view?: string;
    };
    try {
      return json(res, 200, await addCastPhotos(id, parts[3], body));
    } catch (err) {
      return json(res, 400, { error: said(err) });
    }
  }
  if (section === "projects" && id && action === "cast" && parts[3] && parts[4] === "set-guide" && req.method === "POST") {
    const body = JSON.parse((await readBody(req)) || "{}") as {
      data?: string;
      view?: string;
      look?: string;
      target?: "view-guide" | "cutaway";
      label?: string;
    };
    if (!body.data) return json(res, 400, { error: "Provide base64 image data for the clay guide" });
    try {
      return json(res, 200, await saveSetGuide(id, parts[3], { data: body.data, view: body.view, look: body.look, target: body.target, label: body.label }));
    } catch (err) {
      return json(res, 400, { error: said(err) });
    }
  }
  if (section === "projects" && id && action === "cast" && parts[3] && parts[4] === "describe" && req.method === "POST") {
    try {
      return json(res, 200, { about: await describeCast(id, parts[3]) });
    } catch (err) {
      return json(res, 400, { error: said(err) });
    }
  }
  if (section === "show-kits" && req.method === "GET") return json(res, 200, { kits: listShowKits() });
  if (section === "projects" && id && action === "show-kit" && req.method === "POST") {
    try {
      const opts = JSON.parse(await readBody(req));
      const { project, version } = loadProject(id, opts.cut);
      if (opts.baseVersion !== version) throw new ConflictError(version);
      if (opts.cut && project.cut.id !== opts.cut) throw new Error("No such cut.");
      if (parts[3] === "import") return json(res, 200, importShowScene(project, opts));
      if (parts[3] === "save") return json(res, 200, { kit: saveShowScene(project, opts) });
      return json(res, 400, { error: "Unknown show kit action." });
    } catch (err) {
      if (err instanceof ConflictError || err instanceof InvalidProjectError || err instanceof NoProjectError) throw err;
      return json(res, err instanceof ShowKitConflictError ? 409 : 400, { error: said(err) });
    }
  }
  if (section === "brands" && req.method === "GET") return json(res, 200, listBrands(id, !!id));
  if (section === "brands" && id === "inspect" && req.method === "POST") {
    try {
      const { url } = JSON.parse(await readBody(req));
      const { inspectBrandSite } = await import("./brand-site.ts");
      return json(res, 200, await inspectBrandSite(url));
    } catch (err) {
      return json(res, 400, { error: said(err) });
    }
  }
  if (section === "projects" && id && action === "brand" && req.method === "POST") {
    try {
      const op = parts[3];
      if (op === "file") {
        const chunks: Buffer[] = [];
        let size = 0;
        for await (const chunk of req) {
          size += chunk.length;
          if (size > MAX_BRAND_FILE) return json(res, 413, { error: "Brand files must be 24 MB or smaller." });
          chunks.push(chunk);
        }
        return json(res, 200, await uploadBrandFile(id, parts[4] ?? "", Buffer.concat(chunks)));
      }
      const opts = JSON.parse((await readBody(req)) || "{}") as {
        libraryId?: string;
        fromProject?: string;
        libraryVersion?: string;
        baseVersion?: string;
        force?: boolean;
      };
      if (op === "save") return json(res, 200, await saveBrand(id, opts));
      if (op === "import") return json(res, 200, await importBrand(id, opts));
      if (op === "detach") return json(res, 200, await detachBrand(id, opts.baseVersion));
      if (op === "delete" && opts.libraryId && opts.libraryVersion) return json(res, 200, await deleteBrand(opts.libraryId, opts.libraryVersion));
      return json(res, 400, { error: "Unknown brand action or missing library version." });
    } catch (err) {
      if (err instanceof ConflictError || err instanceof InvalidProjectError || err instanceof NoProjectError) throw err;
      return json(res, err instanceof BrandConflictError ? 409 : 400, { error: said(err) });
    }
  }
  // Workspace shared library: reusable characters, wardrobes, sets, props and styles across projects.
  if (section === "library") {
    const q = new URL(req.url ?? "", "http://local").searchParams;
    if (!id && req.method === "GET") {
      const kindRaw = q.get("kind") ?? undefined;
      const kind = kindRaw && ["character", "wardrobe", "place", "prop", "style"].includes(kindRaw) ? (kindRaw as "character" | "wardrobe" | "place" | "prop" | "style") : undefined;
      return json(res, 200, listLibrary({ kind, query: q.get("q") ?? undefined }));
    }
    if (id === "projects" && !action && req.method === "GET") {
      return json(res, 200, { items: listProjectCast(q.get("exclude") ?? undefined) });
    }
    if (id && !action && req.method === "GET") {
      try {
        return json(res, 200, getLibraryEntry(id));
      } catch (err) {
        return json(res, 404, { error: said(err) });
      }
    }
    if (id && !action && req.method === "PATCH") {
      const body = JSON.parse((await readBody(req)) || "{}") as { name?: string; tags?: string[] };
      try {
        return json(res, 200, updateLibraryEntry(id, body));
      } catch (err) {
        return json(res, 400, { error: said(err) });
      }
    }
    if (id && !action && req.method === "DELETE") {
      try {
        return json(res, 200, deleteLibraryEntry(id, { force: q.get("force") === "1" }));
      } catch (err) {
        return json(res, 400, { error: said(err) });
      }
    }
  }
  // Unified SFX search & auditioning (built-in 327 CC0 studio kit, local SFX folders, and project SFX assets).
  if (section === "sounds") {
    if (id === "search" && req.method === "GET") {
      const q = new URL(req.url ?? "", "http://local").searchParams;
      const num = (k: string) => {
        const raw = q.get(k);
        if (!raw) return undefined;
        const n = Number(raw);
        return Number.isFinite(n) ? n : undefined;
      };
      const src = q.get("source");
      const source = src === "builtin" || src === "local" || src === "project" ? src : "all";
      const loopParam = q.get("loopable");
      return json(
        res,
        200,
        await searchSfx({
          query: q.get("q") ?? undefined,
          category: q.get("category") ?? undefined,
          source,
          project: q.get("project") ?? undefined,
          ...(loopParam === "1" || loopParam === "true" ? { loopable: true } : loopParam === "0" || loopParam === "false" ? { loopable: false } : {}),
          minSeconds: num("minSeconds"),
          maxSeconds: num("maxSeconds"),
          limit: num("limit"),
        }),
      );
    }
    if (id === "builtin" && action && req.method === "GET") {
      const file = builtinSfxFile(action);
      if (!file) return json(res, 404, { error: `no sound "${action}"` });
      return sendFile(req, res, file);
    }
    if (id === "local" && action && req.method === "GET") {
      const found = resolveLocalSfxFile(action);
      if (!found) return json(res, 404, { error: `no local sound "${action}"` });
      return sendFile(req, res, found.file);
    }
  }
  if (section === "projects" && id && action === "sfx" && parts[3] === "import" && req.method === "POST") {
    const body = JSON.parse((await readBody(req)) || "{}") as { localId?: string; file?: string; id?: string; label?: string; copy?: boolean };
    try {
      return json(res, 200, await importSfx(id, body));
    } catch (err) {
      return json(res, 400, { error: said(err) });
    }
  }
  if (section === "projects" && id && action === "cast" && parts[3] === "library-status" && req.method === "GET") {
    return json(res, 200, { status: librarySyncStatus(id) });
  }
  if (section === "projects" && id && action === "cast" && parts[3] === "import" && req.method === "POST") {
    const body = JSON.parse((await readBody(req)) || "{}") as {
      libraryId?: string;
      fromProject?: string;
      castId?: string;
      asId?: string;
      mode?: "add" | "update";
      targetId?: string;
      includeDeps?: boolean;
      saveToLibrary?: boolean;
      tags?: string[];
    };
    try {
      if (body.libraryId) {
        return json(res, 200, await importFromLibrary(id, body.libraryId, { asId: body.asId, mode: body.mode, targetId: body.targetId, includeDeps: body.includeDeps }));
      }
      if (body.fromProject && body.castId) {
        return json(res, 200, await importCastFromProject(id, body.fromProject, body.castId, { asId: body.asId, saveToLibrary: body.saveToLibrary, tags: body.tags }));
      }
      return json(res, 400, { error: "Pass libraryId, or fromProject and castId" });
    } catch (err) {
      return json(res, 400, { error: said(err) });
    }
  }
  if (section === "projects" && id && action === "cast" && parts[3] && parts[4] === "library" && req.method === "POST") {
    const body = JSON.parse((await readBody(req)) || "{}") as { libraryId?: string; tags?: string[]; includeDeps?: boolean };
    try {
      return json(res, 200, await saveToLibrary(id, parts[3], body));
    } catch (err) {
      return json(res, 400, { error: said(err) });
    }
  }
  if (section === "projects" && id && action === "cast" && parts[3] && parts[4] === "pull" && req.method === "POST") {
    const body = JSON.parse((await readBody(req)) || "{}") as { libraryId?: string };
    try {
      const { doc } = loadFile(id);
      const member = doc.cast?.find((m) => m.id === parts[3]);
      const libId = body.libraryId ?? member?.library?.id;
      if (!libId) return json(res, 400, { error: `@${parts[3]} isn't linked to a shared library entry` });
      return json(res, 200, await importFromLibrary(id, libId, { mode: "update", targetId: parts[3] }));
    } catch (err) {
      return json(res, 400, { error: said(err) });
    }
  }
  if (section === "projects" && id && action === "jobs" && parts[3] === "retry" && req.method === "POST") {
    const body = JSON.parse((await readBody(req)) || "{}") as { ids?: string[] };
    return json(res, 200, retryJobs(id, body.ids ?? []));
  }
  if (section === "projects" && id && action === "footage" && req.method === "POST") {
    // Folders, single files, or both (what was picked or dropped).
    const body = JSON.parse((await readBody(req)) || "{}") as { folder?: string; paths?: string[] };
    const paths = body.paths?.length ? body.paths : body.folder ? [body.folder] : [];
    if (!paths.length) return json(res, 400, { error: "Which files or folder?" });
    const job = startJob("import", id, async (j) => {
      const r = await addFootage(id, paths, (m) => j.log.push(m), (f) => (j.progress = f));
      return `${r.added}`;
    });
    return json(res, 202, job);
  }
  if (section === "projects" && id && action === "subjects" && parts[3] === "join" && req.method === "POST") {
    const body = JSON.parse((await readBody(req)) || "{}") as { asset?: string; keep?: string; others?: string[] };
    if (!body.asset || !body.keep || !body.others?.length) return json(res, 400, { error: "Which subjects?" });
    const t = joinSubjects(id, body.asset, body.keep, body.others);
    return json(res, 200, { id: t.id, label: t.label });
  }
  // Subjects and cut-outs (Apple Vision on this Mac): find faces and people, follow a boxed thing, lift a subject out.
  if (section === "projects" && id && (action === "subjects" || action === "track" || action === "cutout") && req.method === "POST") {
    const body = JSON.parse((await readBody(req)) || "{}") as { asset?: string; at?: number; box?: Rect; label?: string } & CutOutOptions;
    if (!body.asset) return json(res, 400, { error: "Which asset?" });
    const asset = body.asset;
    if (action === "track" && (body.at === undefined || !body.box)) return json(res, 400, { error: "Box something first" });
    const job = startJob("subjects", id, async (j) => {
      const progress = (f: number) => (j.progress = f);
      if (action === "subjects") {
        const found = await findSubjects(id, asset, progress);
        return `${found.length}`;
      }
      if (action === "track") {
        const t = await trackSubject(id, asset, { at: body.at!, box: body.box!, label: body.label?.trim() || "Subject" }, progress);
        return t.id;
      }
      const made = await cutOut(id, asset, body, progress);
      return made.map((a) => a.id).join(",");
    });
    return json(res, 202, job);
  }
  // Narration voices: what's on hand, a sample of each, the default, and making new ones with ElevenLabs.
  if (section === "voices") {
    if (!id && req.method === "GET") return json(res, 200, await listVoices());
    if (id === "preview" && req.method === "GET") {
      const voice = new URL(req.url ?? "", "http://local").searchParams.get("voice");
      if (!voice) return json(res, 400, { error: "Which voice?" });
      return sendFile(req, res, await previewFile(voice));
    }
    if (id === "settings" && req.method === "POST") {
      const body = JSON.parse((await readBody(req)) || "{}") as { default?: string | null };
      setVoiceSettings(body);
      return json(res, 200, { ok: true });
    }
  }
  // A recording from the studio: the bytes stream straight to disk (a screen recording can be big), then it's tidied
  // into an MP4 or M4A and added to the media in the background.
  if (section === "projects" && id && action === "recordings" && req.method === "POST") {
    const params = new URL(req.url ?? "", "http://local").searchParams;
    const kind = params.get("kind") as RecordingKind;
    if (!["screen", "camera", "voice"].includes(kind)) return json(res, 400, { error: "What kind of recording?" });
    const type = String(req.headers["content-type"] ?? "");
    const upload = incomingPath(id, type);
    await new Promise<void>((ok, fail) => {
      const out = createWriteStream(upload);
      req.pipe(out);
      out.on("finish", ok);
      out.on("error", fail);
      req.on("error", fail);
    });
    const at = Number(params.get("at")) || Date.now();
    const job = startJob("record", id, async () => (await addRecording(id, upload, { kind, label: params.get("label") ?? undefined, at: new Date(at) })).id);
    return json(res, 202, job);
  }
  // Voices a cut's lines (all that need it, or the ones named) in its voice, or in a new one.
  if (section === "projects" && id && action === "narrate" && req.method === "POST") {
    const body = JSON.parse((await readBody(req)) || "{}") as { cut?: string; voice?: string; lines?: string[]; force?: boolean };
    const job = startJob("narrate", id, async (j) => {
      const r = await narrate(id, { cut: body.cut, voice: body.voice, only: body.lines, force: body.force, onProgress: (f, line) => ((j.progress = f), line && j.log.push(line)) });
      return `${r.voiced.length}`;
    });
    return json(res, 202, job);
  }
  if (section === "projects" && id && action === "song" && req.method === "POST") {
    const body = JSON.parse((await readBody(req)) || "{}") as { file?: string; cut?: string };
    if (!body.file) return json(res, 400, { error: "Which song?" });
    const a = await addSong(id, body.file, () => {}, body.cut);
    return json(res, 200, { asset: a.id, label: a.label, bpm: a.grid?.bpm });
  }
  if (section === "projects" && id && action === "render" && req.method === "POST") {
    const body = JSON.parse((await readBody(req)) || "{}") as { cut?: string; format?: string; quality?: "proxy" | "original"; saveAs?: string; kind?: ExportKind; range?: { from: number; to: number } };
    const kind = body.kind && body.kind in EXPORT_KINDS ? body.kind : "mp4";
    const ext = EXPORT_KINDS[kind].ext;
    // Where the person chose in the save dialog: a file of that kind in a folder that exists.
    if (body.saveAs !== undefined && (!isAbsolute(body.saveAs) || !body.saveAs.toLowerCase().endsWith(`.${ext}`) || !existsSync(dirname(body.saveAs))))
      return json(res, 400, { error: `Save it as a .${ext} in a folder that exists` });
    if (body.range && !(body.range.to > body.range.from)) return json(res, 400, { error: "That stretch ends before it starts" });
    const job = startJob(
      "render",
      id,
      async (j) => {
        const { renderProject } = await import("./render.ts");
        let movie: Omit<ReviewMovie, "path" | "stamp"> | undefined;
        const path = await renderProject(id, {
          cut: body.cut, format: body.format, quality: body.quality, saveAs: body.saveAs, kind, range: body.range,
          onProgress: (p) => (j.progress = p), onMovie: (output) => { movie = output; },
        });
        if (movie) {
          const stat = statSync(path, { bigint: true });
          const title = movie.title.trim().slice(0, 300) || "Untitled review";
          movies.set(j, { ...movie, title, path, stamp: movieStamp(stat) });
          j.movie = { title, bytes: Number(stat.size) };
        }
        return path;
      },
      { format: body.format },
    );
    return json(res, 202, job);
  }
  // A full-size picture of the cut at a moment (a thumbnail), and the cut as a timeline file for another editor.
  if (section === "projects" && id && action === "poster" && req.method === "POST") {
    const body = JSON.parse((await readBody(req)) || "{}") as { cut?: string; format?: string; t?: number; saveAs?: string };
    if (body.saveAs !== undefined && (!isAbsolute(body.saveAs) || !/\.png$/i.test(body.saveAs) || !existsSync(dirname(body.saveAs)))) return json(res, 400, { error: "Save it as a .png in a folder that exists" });
    const { renderPoster } = await import("./render.ts");
    const job = startJob("render", id, () => renderPoster(id, { cut: body.cut, format: body.format, t: body.t ?? 0, saveAs: body.saveAs }), { format: body.format });
    return json(res, 202, job);
  }
  if (section === "projects" && id && action === "timeline-file" && req.method === "POST") {
    const body = JSON.parse((await readBody(req)) || "{}") as { cut?: string; format?: string; kind?: "otio" | "xml"; bake?: boolean; version?: string };
    const { timelineFile } = await import("./render.ts");
    const opts = { cut: body.cut, format: body.format, kind: body.kind === "xml" ? "xml" as const : "otio" as const };
    if (body.version !== undefined && readRaw(id).version !== body.version) return json(res, 409, { error: "The cut has changed. Reopen export to review the latest version." });
    if (body.bake === true) {
      const job = startJob("render", id, (j) => timelineFile(id, { ...opts, bake: true, onProgress: (p) => (j.progress = p) }), { format: body.format });
      return json(res, 202, job);
    }
    return json(res, 200, { path: await timelineFile(id, opts) });
  }
  if (section === "projects" && id && action === "reviews") {
    res.setHeader("cache-control", "no-store");
    const link = parts[3];
    if (parts.length > 4) return json(res, 404, { error: "Unknown review action." });
    if (!link && req.method === "GET") return json(res, 200, reviewsOf(id));
    if (req.method === "POST" && link === "pick") {
      const body = JSON.parse(await readBody(req)) as { cut?: string };
      if (!body?.cut || typeof body.cut !== "string" || Object.keys(body).length !== 1)
        return json(res, 400, { error: "Choose a cut before selecting a review file." });
      return json(res, 200, await pickReviewFile(id, body.cut, pickReviewExport));
    }
    if (req.method === "POST" && link === "sync") {
      const body = JSON.parse(await readBody(req)) as { version?: string; link?: string };
      if (!body?.version || typeof body.version !== "string" || (body.link !== undefined && !/^[0-9a-f]{32}$/.test(body.link)))
        return json(res, 400, { error: "Choose a review and save the project first." });
      return json(res, 200, await syncReviews(id, body.version, body.link));
    }
    if (req.method === "POST" && !link) {
      const opts = PublishOptions.safeParse(JSON.parse(await readBody(req)));
      if (!opts.success) return json(res, 400, { error: "Choose a review host, one source and an expiry between 1 and 90 days." });
      const source = opts.data;
      if ("render" in source) {
        return json(res, 202, startJob("publish", id, (j) => renderAndPublish(id, source, (phase, n) => {
          j.phase = phase;
          j.progress = n;
        }), { format: source.render.format, phase: "rendering" }));
      }
      let movie: ReviewMovie | undefined;
      if ("selection" in source) {
        const { id: selection, format, offset } = source.selection;
        movie = reviewFromSelection(id, selection, format, offset);
      } else {
        const job = jobs.get(source.job);
        if (job?.project === id && job.status === "done") movie = movies.get(job);
      }
      if (!movie) return json(res, 400, { error: "Choose an H.264 MP4 or publish the current cut." });
      return json(res, 202, startJob("publish", id, (j) => publishReview(id, movie, source, (n) => (j.progress = n)), { format: movie.format, phase: "uploading" }));
    }
    if (req.method === "DELETE" && link) {
      await revokeReview(id, link);
      return json(res, 200, { ok: true });
    }
    return json(res, 404, { error: "Unknown review action." });
  }
  // Sharing an export for review on the local network: the links, sharing one, and stopping.
  if (section === "projects" && id && action === "shares" && req.method === "GET") {
    const { sharesOf } = await import("./share.ts");
    return json(res, 200, await sharesOf(id));
  }
  if (section === "projects" && id && action === "shares" && req.method === "POST") {
    const body = JSON.parse((await readBody(req)) || "{}") as { cut?: string; format?: string; file?: string; offset?: number };
    const { project, dir } = loadProject(id, body.cut);
    // Only an export of this project: a file in its out folder, or one the studio saved for it.
    const file = body.file && isAbsolute(body.file) ? body.file : body.file ? join(dir, "out", body.file) : undefined;
    if (!file || !existsSync(file) || !/.(mp4|mov|webm)$/i.test(file)) return json(res, 400, { error: "Share which export?" });
    const { share } = await import("./share.ts");
    return json(res, 200, await share(id, { cut: project.cut.id, format: body.format, file, offset: Math.max(0, Number(body.offset ?? 0)) || undefined }));
  }
  if (section === "projects" && id && action === "shares" && parts[3] && req.method === "DELETE") {
    const { unshare } = await import("./share.ts");
    unshare(parts[3]);
    return json(res, 200, { ok: true });
  }
  if (section === "jobs" && id && req.method === "GET") {
    const job = jobs.get(id);
    return job ? json(res, 200, job) : json(res, 404, { error: "no such job" });
  }
  json(res, 404, { error: "not found" });
}

/** The sound at the speed a cue's `pitch` asks for (`?rate=`). */
async function atRate(req: IncomingMessage, file: string): Promise<string> {
  const rate = Number(new URL(req.url ?? "", "http://local").searchParams.get("rate"));
  return rate ? (await import("./audio.ts")).resampled(file, rate) : file;
}

async function media(req: IncomingMessage, res: ServerResponse, parts: string[]) {
  const [id, what, ...rest] = parts;
  if (id === "_shows" && what) {
    // Previews can combine a library plate with a project recording and project fonts.
    const project = rest[0] === "project" && rest[1] && isProjectId(rest[1]) ? rest[1] : undefined;
    const path = project ? rest.slice(2) : rest;
    const [type, key, quality] = path;
    if (type === "asset" && key) {
      const result = showMediaFile(what, key);
      if (result) {
        const { asset, file, dir } = result;
        if (quality === "proxy" && asset.kind === "video" && asset.blender?.transparent && !file.endsWith(".webm")) {
          await ensureCached({ sources: [] }, dir, asset);
          return sendFile(req, res, cachePaths(dir, asset.id, true).proxy);
        }
        return sendFile(req, res, file);
      }
    }
    if (project && (type === "asset" || type === "file" || type === "project-file")) return media(req, res, [project, ...path]);
    return json(res, 404, { error: "Show kit media not found." });
  }
  if (id === "_brands" && what) {
    const [kind, ...path] = rest;
    const ref = kind === "asset" ? path[0] : kind === "project-file" || kind === "file" ? path.join("/") : undefined;
    const file = ref && await brandMediaFile(what,ref);
    return file ? sendFile(req,res,file) : json(res,404,{ error: "Brand file not found" });
  }
  if (id === "_library" && what === "asset") {
    const [assetId, kind] = rest;
    if (!assetId) return json(res, 404, { error: "no asset" });
    const found = await libraryMediaFile(assetId, kind);
    if (!found) return json(res, 404, { error: `no library asset ${assetId}` });
    if (found.asset.kind === "image" && (!kind || kind === "original") && needsConverting(found.file) && existsSync(found.file)) {
      const c = cachePaths(found.dir, found.asset.id);
      await makeFullPicture(found.file, c.full);
      return sendFile(req, res, c.full);
    }
    return sendFile(req, res, found.file);
  }
  const { project, dir } = loadProject(id!);
  if (what === "asset") {
    const [assetId, kind] = rest;
    const a = project.assets.find((x) => x.id === assetId);
    if (!a) return json(res, 404, { error: `no asset ${assetId}` });
    const c = cachePaths(dir, a.id, a.blender?.transparent);
    const original = assetPath(project, dir, a);
    if (kind === "original" && req.url?.includes("rate=")) return sendFile(req, res, await atRate(req, original));
    // A decoder can request separate byte ranges from the same URL. Don't switch from
    // the original to a different bitstream halfway through a shot as thumbnails warm up.
    if (kind === "proxy" && a.kind === "video" && a.blender && existsSync(original)) {
      if (Math.min(a.width ?? Infinity, a.height ?? Infinity) <= 720 && /\.(mp4|webm)$/i.test(original)) {
        return sendFile(req, res, original);
      }
      await makeVideoProxy(original, c.proxy, a.blender);
      return sendFile(req, res, c.proxy);
    }
    // Files added after import (by an agent, say) get their previews the first time one is asked for. One that's being
    // made already (by the import, or another request) is waited for, not made again.
    const missing = (kind === "poster" && !existsSync(c.poster)) || (kind === "strip" && a.kind === "video" && !existsSync(c.strip))
      || (a.blender?.transparent && kind === "image" && !existsSync(c.image));
    if (missing && existsSync(original)) await ensureCached(project, dir, a).catch(() => {});
    if (kind === "sound") {
      const { soundFile } = await import("./clean.ts");
      // The inspector auditions the restoration itself, even on clips with a separate pitch edit.
      const previewClean = new URL(req.url ?? "", "http://local").searchParams.get("preview") === "clean";
      return sendFile(req, res, soundFile(project, dir, previewClean ? { ...a, pitch: undefined } : a));
    }
    // The waveform of what the clip's shots play (its cleaned sound, once cleaned), made the first time it's asked for.
    if (kind === "peaks") {
      if (a.kind === "image") return json(res, 200, { rate: PEAK_RATE, peaks: "" });
      const { soundFile } = await import("./clean.ts");
      const stamp = a.pitch?.at ?? a.cleaned?.at;
      const out = stamp ? c.peaks.replace(/\.json$/, `-${Date.parse(stamp).toString(36)}.json`) : c.peaks;
      await makePeaks(soundFile(project, dir, a), out);
      res.setHeader("cache-control", "no-cache");
      return sendFile(req, res, out);
    }
    if (kind === "frames") {
      if (a.kind !== "video") return json(res, 404, { error: "only a video has a filmstrip" });
      await makeFrames(existsSync(c.proxy) ? c.proxy : original, c.frames, a.duration ?? 1);
      return sendFile(req, res, c.frames);
    }
    const pick =
      kind === "proxy" ? (existsSync(c.proxy) ? c.proxy : original)
      : kind === "image" ? (existsSync(c.image) ? c.image : original)
      : kind === "poster" ? c.poster
      : kind === "strip" ? c.strip
      : original;
    // The file itself is what a finished export draws, and Chrome can't draw a phone's HEIC: it gets a full-size JPEG.
    if (pick === original && a.kind === "image" && needsConverting(original) && existsSync(original)) {
      await makeFullPicture(original, c.full);
      return sendFile(req, res, c.full);
    }
    return sendFile(req, res, pick);
  }
  if (what === "file") {
    // Only files inside one of the project's footage folders or the project folder itself.
    const path = mediaPath(project, dir, rest.join("/"));
    const roots = [...project.sources.map((s) => sourceRoot(project, dir, s.id)), dir].map((r) => r + sep);
    if (!roots.some((r) => path.startsWith(r))) return json(res, 403, { error: "outside the project" });
    return sendFile(req, res, path);
  }
  if (what === "out") return sendFile(req, res, join(dir, "out", rest.join("/")));
  if (what === "grade") {
    const name = basename(rest[0] ?? "");
    if (!name || name === "." || name === "..") return json(res, 404, { error: "not found" });
    res.setHeader("cache-control", "no-cache");
    return sendFile(req, res, join(dir, ".cache", "grade", name));
  }
  // The waveform of a file the cut plays from its folders (a voiced line, say), with the same limits as playing it.
  if (what === "peaks") {
    const path = mediaPath(project, dir, rest.join("/"));
    const roots = [...project.sources.map((s) => sourceRoot(project, dir, s.id)), dir].map((r) => r + sep);
    if (!roots.some((r) => path.startsWith(r)) || !existsSync(path)) return json(res, 404, { error: "no such file" });
    const key = createHash("sha1").update(`${path}|${statSync(path).mtimeMs}`).digest("hex").slice(0, 16);
    const out = join(dir, ".cache", "peaks", `file-${key}.json`);
    await makePeaks(path, out);
    return sendFile(req, res, out);
  }
  // A scene's code, compiled for the page (React, Remotion, three and the kit come from the page itself).
  if (what === "code") {
    const file = sceneFile(id!, rest.join("/"));
    const compiled = await compileScene(file, [join(codeRoot(id!), "node_modules")]);
    res.setHeader("cache-control", "no-cache");
    res.setHeader("access-control-allow-origin", "*");
    if ("error" in compiled) {
      res.statusCode = 422;
      res.setHeader("content-type", "text/plain; charset=utf-8");
      return res.end(compiled.error);
    }
    res.setHeader("content-type", "text/javascript; charset=utf-8");
    return res.end(`/*bs-hosts:${JSON.stringify(compiled.hosts)}*/\n${compiled.code}`);
  }
  // Files scenes load (models, SVGs, data) from the code folder, and the look's fonts from the project folder.
  if (what === "scene-file") return sendFile(req, res, sceneFile(id!, rest.join("/")));
  if (what === "project-file") {
    const path = resolve(dir, rest.join("/"));
    if (!(path + sep).startsWith(dir + sep)) return json(res, 403, { error: "outside the project" });
    return sendFile(req, res, path);
  }
  // beatsheet's own sound effects (327 CC0 studio FLACs + legacy short-name aliases).
  if (what === "sfx") {
    const name = rest[0] ?? "";
    const file = builtinSfxFile(name);
    if (!file) return json(res, 404, { error: `no sound "${name}"` });
    return sendFile(req, res, await atRate(req, file));
  }
  json(res, 404, { error: "not found" });
}

let standalone: Promise<string> | undefined;
/** Starts the handler on a free local port once per process; resolves to its origin. */
export function startServer(): Promise<string> {
  return (standalone ??= new Promise((ok) => {
    const server = createServer((req, res) => void beatsheetHandler()(req, res));
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      ok(`http://127.0.0.1:${typeof addr === "object" && addr ? addr.port : 0}`);
    });
    server.unref();
  }));
}
