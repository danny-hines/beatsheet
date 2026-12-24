/**
 * Scenes: designed shots the agent writes as React components (kinetic type, cards, a phone showing the site, an
 * exploded 3D model with labels), kept in the project's scenes/ folder and compiled here with esbuild for the studio's
 * player and the renderer. React, Remotion, three and beatsheet's motion kit come from the page, so a scene shares their
 * one copy (and Remotion's clock) with the composition; anything else it imports is bundled in.
 */
import { copyFileSync, existsSync, mkdirSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { build, type Plugin } from "esbuild";
import { resolveTimeline, sceneClock, sceneProps, wordTime, type Project, type SceneEvent, type SceneEventContext } from "@beatsheet/schema";
import { expandHome, projectDir, RESOURCES } from "./paths.ts";
import { loadFile } from "./store.ts";

/** What the page provides; a scene's imports of these are handed the page's own copy. */
export const HOST_MODULES = ["react", "react/jsx-runtime", "react-dom", "remotion", "@beatsheet/motion", "three"];

/** Where a project's scene code lives: its codeRoot, else the project folder. Shots name files relative to it. */
export function codeRoot(projectId: string): string {
  const { doc, dir } = loadFile(projectId);
  return doc.codeRoot ? resolve(dir, expandHome(doc.codeRoot)) : dir;
}

/** The folder new scenes are written to. */
export const scenesDir = (projectId: string) => join(projectDir(projectId), "scenes");

const inside = (root: string, p: string) => p === root || p.startsWith(root + sep);

/** A file a shot names, made absolute; refuses anything outside the code folder. */
export function sceneFile(projectId: string, path: string): string {
  const root = codeRoot(projectId);
  const file = resolve(root, path);
  if (!inside(root, file)) throw new Error(`${path} is outside the project's code folder`);
  return file;
}

export type Compiled = { code: string; hosts: string[]; exports: string[] } | { error: string };

const cache = new Map<string, { inputs: string[]; stamp: string; result: Compiled }>();
const stampOf = (files: string[]) => files.map((f) => (existsSync(f) ? statSync(f).mtimeMs : 0)).join("|");

/**
 * Compiles a scene file (and whatever it imports) into one CommonJS module for the page to run, with the page's own
 * React, Remotion, three and kit. Cached until any file it's built from changes.
 */
export async function compileScene(file: string, nodeModules: string[] = []): Promise<Compiled> {
  const hit = cache.get(file);
  if (hit && hit.stamp === stampOf(hit.inputs)) return hit.result;
  if (!existsSync(file)) return { error: `There's no ${basename(file)} in the project's scenes` };
  const hosts = new Set<string>();
  const host: Plugin = {
    name: "host-modules",
    setup(b) {
      // Exactly these specifiers; three's own subpaths (loaders, controls) are bundled and import "three" from here.
      const filter = new RegExp(`^(${HOST_MODULES.map((m) => m.replace(/[/@.-]/g, (c) => `\\${c}`)).join("|")})$`);
      b.onResolve({ filter }, (args) => {
        hosts.add(args.path);
        return { path: args.path, external: true };
      });
    },
  };
  // Paths are kept from the scene's own folder. The process's isn't fixed: Remotion moves it while it bundles, and inputs
  // looked for in the wrong place never seem to change, so later edits would go unnoticed.
  const from = dirname(file);
  let result: Compiled;
  try {
    const out = await build({
      absWorkingDir: from,
      entryPoints: [file],
      bundle: true,
      write: false,
      metafile: true,
      format: "cjs",
      platform: "browser",
      target: "es2022",
      jsx: "automatic",
      loader: { ".svg": "text", ".glsl": "text", ".json": "json" },
      nodePaths: [...nodeModules, join(RESOURCES, "node_modules")],
      plugins: [host],
      logLevel: "silent",
      sourcemap: "inline",
    });
    const meta = out.metafile!.outputs[Object.keys(out.metafile!.outputs)[0]!]!;
    const inputs = Object.keys(out.metafile!.inputs).map((p) => (isAbsolute(p) ? p : resolve(from, p)));
    const code = out.outputFiles[0]!.text;
    // CommonJS output lists its exports in one __export(...) call: { Name: () => Name, … }.
    const listed = /__export\(\w+, \{([\s\S]*?)\}\);/.exec(code)?.[1];
    const exports = listed ? [...listed.matchAll(/(?:^|,)\s*(\w+):/g)].map((m) => m[1]!) : (meta.exports ?? []);
    result = { code, hosts: [...hosts], exports };
    cache.set(file, { inputs, stamp: stampOf(inputs), result });
    return result;
  } catch (err) {
    const errors = (err as { errors?: { text: string; location?: { file: string; line: number; column: number; lineText: string } }[] }).errors;
    const lines = errors?.length
      ? errors.slice(0, 5).map((e) => (e.location ? `${relative(from, resolve(from, e.location.file)) || basename(file)}:${e.location.line}:${e.location.column}: ${e.text}\n    ${e.location.lineText.trim()}` : e.text))
      : [err instanceof Error ? err.message : String(err)];
    result = { error: lines.join("\n") };
    return result;
  }
}

/** What exports a compiled scene has, without running it (for the agent and get_project). */
export async function sceneExports(projectId: string, path: string): Promise<Compiled> {
  const root = codeRoot(projectId);
  return compileScene(sceneFile(projectId, path), [join(root, "node_modules")]);
}

const WRITABLE = new Set([".tsx", ".ts", ".jsx", ".js", ".css", ".json", ".svg", ".glsl", ".md"]);

/**
 * Writes a scene file into the project's scenes/ folder and compiles it, so mistakes come back straight away. Returns
 * the path shots use (relative to the code folder) and what it exports, or the compiler's errors.
 */
export async function writeScene(projectId: string, name: string, code: string): Promise<{ path: string; result: Compiled }> {
  const clean = name.replace(/^\/+|^scenes\//, "");
  if (!WRITABLE.has(extname(clean).toLowerCase())) throw new Error(`Scene files are .tsx, .ts, .jsx, .js, .css, .json, .svg, .glsl or .md (notes like BEATS.md), not ${extname(clean) || "no extension"}`);
  const dir = scenesDir(projectId);
  const file = resolve(dir, clean);
  if (!inside(dir, file)) throw new Error(`${name} is outside the project's scenes folder`);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, code);
  const path = relative(codeRoot(projectId), file).split(sep).join("/");
  const result = /\.(tsx|ts|jsx|js)$/.test(file) ? await compileScene(file, [join(codeRoot(projectId), "node_modules")]) : { code: "", hosts: [], exports: [] };
  return { path, result };
}

/**
 * Copies a file a scene needs (a 3D model, a font, an SVG logo, data) from anywhere on this Mac into the project's
 * scenes/files/ folder. Returns the path scenes load it by: useScene().file("scenes/files/<name>").
 */
export function importSceneFile(projectId: string, from: string, as?: string): string {
  const src = resolve(expandHome(from));
  if (!existsSync(src) || !statSync(src).isFile()) throw new Error(`There's no file at ${src}`);
  if (/[\\/]\.ssh[\\/]|[\\/]Keychains[\\/]|[\\/]Microsoft[\\/](Credentials|Vault)[\\/]|auth\.json$|\.credentials|\.env$/i.test(src)) throw new Error("That file holds secrets; it can't go into a project");
  const dir = join(scenesDir(projectId), "files");
  mkdirSync(dir, { recursive: true });
  const name = (as ?? basename(src)).replace(/[^\w.-]+/g, "-");
  copyFileSync(src, join(dir, name));
  // As scenes ask for it: relative to the code folder, like the shots' component paths.
  return relative(codeRoot(projectId), join(dir, name)).split(sep).join("/");
}

/** The scene files a project has, for get_project. */
export function listScenes(projectId: string): string[] {
  const dir = scenesDir(projectId);
  if (!existsSync(dir)) return [];
  const out: string[] = [];
  const walk = (d: string) => {
    for (const f of readdirSync(d, { withFileTypes: true })) {
      if (f.name.startsWith(".") || f.name === "node_modules") continue;
      const p = join(d, f.name);
      if (f.isDirectory()) walk(p);
      else if (/\.(tsx|ts|jsx|js)$/.test(f.name)) out.push(relative(codeRoot(projectId), p).split(sep).join("/"));
    }
  };
  walk(dir);
  return out;
}

/**
 * Pure stub modules handed to compiled scene code when evaluating a coded scene's optional `events(props, duration, ctx)`
 * export in Node (outside the browser/Remotion tree). Real math helpers (`prog`, `clamp`, `ease`) are provided so
 * scenes can derive exact event timestamps from the same animation math they render with.
 */
function sceneEventRequire(spec: string): unknown {
  const clamp = (x: number, lo = 0, hi = 1) => Math.max(lo, Math.min(hi, x));
  const prog = (t: number, start: number, dur: number) => (dur <= 0 ? (t >= start ? 1 : 0) : clamp((t - start) / dur));
  // Any member of a stand-in is another stand-in: it can be called, constructed, extended, and used as a number (0).
  const member = (_t: unknown, prop: PropertyKey): unknown => (prop === "__esModule" ? true : prop === Symbol.toPrimitive ? () => 0 : noopProxy());
  // `import * as THREE` copies a module onto an object that inherits from the module's prototype, so members have to be there too.
  const inherited = () => new Proxy({}, { get: member });
  const noopProxy = (): unknown =>
    new Proxy(
      function () {
        return noopProxy();
      },
      { get: member, getPrototypeOf: inherited },
    );
  if (spec === "@beatsheet/motion") {
    return new Proxy(
      {
        clamp,
        prog,
        ease: {
          out: (x: number) => 1 - Math.pow(1 - clamp(x), 3),
          in: (x: number) => Math.pow(clamp(x), 3),
          inOut: (x: number) => {
            const c = clamp(x);
            return c < 0.5 ? 4 * c * c * c : 1 - Math.pow(-2 * c + 2, 3) / 2;
          },
          spring: (x: number) => 1 - Math.exp(-6 * clamp(x)) * Math.cos(12 * clamp(x)),
        },
      },
      {
        get(target, prop) {
          if (prop in target) return (target as Record<PropertyKey, unknown>)[prop];
          return noopProxy();
        },
        getPrototypeOf: inherited,
      },
    );
  }
  return noopProxy();
}

/**
 * Evaluates optional pure `events(props, duration, ctx)` exports on every coded scene shot in `project` for `formatId`
 * and returns a map `shotId -> SceneEvent[]` that `resolveTimeline` uses to resolve `{ kind: "scene-event" }` anchors.
 * Never throws: any compile or runtime error in a scene simply yields no events for that shot. `runSceneEvents` says why.
 */
export async function sceneEventsForProject(projectId: string, project: Project, formatId?: string): Promise<Record<string, SceneEvent[]>> {
  return (await runSceneEvents(projectId, project, formatId)).events;
}

/** The same events, and for each shot whose `events` export failed, what it said. */
export async function runSceneEvents(projectId: string, project: Project, formatId?: string): Promise<{ events: Record<string, SceneEvent[]>; problems: Record<string, string> }> {
  const fmt = project.formats.find((f) => f.id === formatId) ?? project.formats[0];
  const out: Record<string, SceneEvent[]> = {}, problems: Record<string, string> = {}, done = { events: out, problems };
  if (!fmt) return done;
  const codedShots = project.shots.filter((s) => s.content.kind === "coded" && !s.content.component.startsWith("kit:"));
  if (!codedShots.length) return done;

  const baseTl = resolveTimeline(project, fmt.id);
  const byShotId = new Map(baseTl.shots.map((s) => [s.id, s]));
  const root = codeRoot(projectId);
  const nodeModules = [join(root, "node_modules")];
  for (const shot of codedShots) {
    if (shot.content.kind !== "coded") continue;
    const [filePart, exportName] = shot.content.component.split("#");
    if (!filePart) continue;
    let filePath: string;
    try {
      filePath = sceneFile(projectId, filePart);
    } catch {
      continue;
    }
    const compiled = await compileScene(filePath, nodeModules);
    if ("error" in compiled) continue;
    const fnName = exportName && compiled.exports.includes(`${exportName}Events`)
      ? `${exportName}Events`
      : compiled.exports.includes("events")
        ? "events"
        : undefined;
    if (!fnName) continue;

    const span = byShotId.get(shot.id);
    const duration = span && Number.isFinite(span.start) && Number.isFinite(span.end) && span.end > span.start ? span.end - span.start : 5;
    try {
      const mod: { exports: Record<string, unknown> } = { exports: {} };
      const run = new Function("require", "exports", "module", compiled.code) as (
        req: (s: string) => unknown,
        exp: Record<string, unknown>,
        m: { exports: Record<string, unknown> },
      ) => void;
      run(sceneEventRequire, mod.exports, mod);
      const fn = mod.exports[fnName];
      if (typeof fn !== "function") continue;
      const start = span && Number.isFinite(span.start) ? span.start : 0, clock = sceneClock(baseTl, start);
      const raw = (fn as (props: Record<string, unknown>, duration: number, ctx: SceneEventContext) => unknown)(sceneProps(shot.content.props, shot.knobs), duration, {
        fps: fmt.fps,
        width: fmt.width,
        height: fmt.height,
        start,
        ...clock,
        word: (w, nth = 0) => wordTime(clock.words, w, nth, duration),
      });
      if (!Array.isArray(raw)) continue;
      const clean: SceneEvent[] = raw
        .filter((e): e is { name: string; t: number } => !!e && typeof e === "object" && typeof (e as { name?: unknown }).name === "string" && typeof (e as { t?: unknown }).t === "number" && Number.isFinite((e as { t: number }).t))
        .map((e) => ({ name: e.name, t: Math.round(e.t * 10000) / 10000 }))
        .sort((a, b) => a.t - b.t);
      if (clean.length) out[shot.id] = clean;
    } catch (err) {
      problems[shot.id] = `${fnName} in ${filePart} stopped: ${err instanceof Error ? err.message : String(err)}`;
    }
  }
  return done;
}
