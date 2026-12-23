import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import {
  Anchor, blenderSceneFromAssets, insertShowScene, swapBlenderScreen,
  type Project, type ShowKit, type ShowScene, type Shot,
} from "@beatsheet/schema";
import { planShowImport, listShowKits, saveShowScene } from "./show-kits.ts";
import { ConflictError, loadProject, saveProject, type Loaded } from "./store.ts";

const id = z.string().trim().min(1);
const project = id.describe("Project id");
const target = {
  project,
  cut: id.optional().describe("Cut id, defaults to the first cut"),
  baseVersion: id.optional().describe("Project version from get_project or list_show_kits. Rejects changes since that read."),
};
const kit = id.describe("Show kit id from list_show_kits");
const version = id.describe("Reviewed show kit version from list_show_kits");
const scene = id.describe("Scene id within the kit");
const screen = id.describe("Project image or video asset for the tracked screen");
const from = z.number().nonnegative().optional().describe("Start of the screen recording in seconds");
const placement = {
  start: Anchor.describe("Anchor in the cut, usually a word, beat or shot"),
  alignEvent: id.optional().describe("Place this named event on the anchor, e.g. cover over a cut. Defaults to placing the start there."),
  duration: z.number().positive().optional().describe("Seconds on screen, limited by the shortest video plate"),
  screen: screen.optional(), from,
  screenWidth: z.number().int().positive().optional().describe("Logical screen width in pixels before projection"),
  screenHeight: z.number().int().positive().optional().describe("Logical screen height in pixels before projection"),
  radius: z.number().nonnegative().optional().describe("Screen corner radius in logical pixels"),
  glare: z.number().min(0).max(1).optional(),
};
const request = z.object({ ...placement, scene });
const reply = (value: unknown) => ({ content: [{ type: "text" as const, text: JSON.stringify(value) }] });

function read({ project, cut, baseVersion }: { project: string; cut?: string; baseVersion?: string }) {
  const loaded = loadProject(project, cut);
  if (cut && loaded.project.cut.id !== cut) throw new Error("No such cut: " + cut);
  if (baseVersion && baseVersion !== loaded.version) throw new ConflictError(loaded.version);
  return loaded;
}

/** Keep the MCP response small even for a render carrying thousands of screen positions. */
function summary({ id, name, version, builtin, direction, scenes }: ShowKit) {
  return {
    id, name, version, builtin, direction,
    scenes: scenes.map(({ id, name, role, duration, props }) => ({
      id, name, role, duration,
      plates: props.plates.map(({ width, height, frames, fps, transparent, blend }) => ({ width, height, frames, fps, transparent, packed: !!blend })),
      screenSlot: !!props.plates[0]?.trackCorners, hasSample: !!props.screen,
      screenWidth: props.screenWidth, screenHeight: props.screenHeight, radius: props.radius, glare: props.glare, events: props.events,
    })),
  };
}

type Placement = z.infer<typeof request>;
function place(p: Project, source: ShowScene, opts: Omit<Placement, "scene">) {
  const { start, alignEvent, screen, from, duration, ...controls } = opts;
  const scene = { ...source, duration: duration ?? source.duration, props: { ...source.props, ...controls } };
  return insertShowScene(p, scene, start, screen, from ?? (screen ? 0 : undefined), alignEvent);
}

function placeShared(p: Project, kit: string, version: string, { scene, ...opts }: Placement) {
  if (p.stages.assemble.locked || p.stages.craft.locked) throw new Error("Unlock assembly and craft before adding graphics.");
  const imported = planShowImport(p, { kit, version, scene, screen: opts.screen, duration: opts.duration });
  p.assets.push(...imported.assets);
  return { shot: place(p, imported.scene, opts), copy: imported.copy };
}

function commit({ id, project, version }: Loaded, shots: Shot[]) {
  const saved = saveProject(id, project, version);
  return reply({
    baseVersion: saved.version, cut: project.cut.id,
    shots: shots.map(({ id, track, label, start, duration, content }) => ({
      id, track, label, start, duration,
      ...(content.kind === "coded" ? { screen: content.props?.screen, from: content.props?.from, events: content.props?.events } : {}),
    })),
  });
}

export function registerShowKitTools(server: McpServer) {
  server.registerTool(
    "list_show_kits",
    {
      description: "Browse reusable Blender scenes, their screen slots, available formats and timed events. Pass a project to include local Blender renders suitable for insert_show_scene.",
      inputSchema: { project: project.optional(), kit: kit.optional() },
    },
    async ({ project, kit }) => {
      const loaded = project ? loadProject(project) : undefined;
      return reply({
        baseVersion: loaded?.version,
        kits: listShowKits().filter((k) => !kit || k.id === kit).map(summary),
        renders: loaded?.project.assets.flatMap(({ id, label, kind, width, height, duration, blender }) => {
          if (!blender || (kind !== "video" && kind !== "image") || !width || !height) return [];
          const { trackCorners, ...settings } = blender;
          return [{ asset: id, label, kind, width, height, duration, ...settings, screenSlot: !!trackCorners }];
        }),
      });
    },
  );

  server.registerTool(
    "save_show_scene",
    {
      description: "Save an existing kit:BlenderScene shot to the shared show library only when asked. Supply name for a new kit or kit and version to add to an existing one. Other projects retain their own copies.",
      inputSchema: {
        ...target, shot: id, sceneName: id, role: id.describe("Editorial role such as demo, opener, transition or end-card"),
        kit: kit.optional(), version: version.optional(), name: id.optional(), direction: id.optional(),
      },
    },
    async ({ project, cut, baseVersion, ...input }) => {
      if (input.kit ? !input.version : !input.name || input.version) throw new Error("Use name for a new show kit or kit and version for an existing one.");
      const loaded = read({ project, cut, baseVersion });
      return reply(summary(saveShowScene(loaded.project, input)));
    },
  );

  server.registerTool(
    "insert_show_scene",
    {
      description: "Place one reusable graphic at a timeline anchor. Use kit, version and scene from list_show_kits, or assets for matching local Blender renders (one per aspect ratio). Set screen to bind a project image or recording. Keeps the graphic independent of the library.",
      inputSchema: {
        ...target, ...placement, kit: kit.optional(), version: version.optional(), scene: scene.optional(),
        assets: z.array(id).min(1).optional().describe("Local Blender render asset ids"), name: id.optional().describe("Label for local renders"),
      },
    },
    async ({ project, cut, baseVersion, kit, version, scene, assets, name, ...opts }) => {
      const loaded = read({ project, cut, baseVersion });
      const p = loaded.project;
      let shot: Shot;
      if (assets && !kit && !version && !scene) {
        const renders = assets.map((asset) => {
          const a = p.assets.find((x) => x.id === asset);
          if (!a) throw new Error("Unknown Blender render: " + asset);
          return a;
        });
        shot = place(p, blenderSceneFromAssets(renders, name ?? renders[0]!.label ?? "Blender scene", opts.duration), opts);
      } else if (kit && version && scene && !assets && !name) {
        const placement = placeShared(p, kit, version, { scene, ...opts });
        placement.copy();
        shot = placement.shot;
      } else throw new Error("Pass kit, version and scene, or local assets and an optional name.");
      return commit(loaded, [shot]);
    },
  );

  server.registerTool(
    "apply_show_kit",
    {
      description: "Place several scenes from one reviewed kit at individual anchors in the same cut. Each placement can bind its own screen. The project is saved once, only if all placements fit.",
      inputSchema: { ...target, kit, version, placements: z.array(request).min(1) },
    },
    async ({ project, cut, baseVersion, kit, version, placements }) => {
      const loaded = read({ project, cut, baseVersion });
      const plan = placements.map((opts) => placeShared(loaded.project, kit, version, opts));
      for (const step of plan) step.copy();
      return commit(loaded, plan.map((step) => step.shot));
    },
  );

  server.registerTool(
    "swap_blender_screen",
    {
      description: "Change a kit:BlenderScene shot's screen image or recording without rendering the 3D scene again. Checks the trim and coverage in all formats.",
      inputSchema: { ...target, shot: id, screen, from },
    },
    async ({ project, cut, baseVersion, shot, screen, from }) => {
      const loaded = read({ project, cut, baseVersion });
      const p = loaded.project;
      swapBlenderScreen(p, shot, screen, from);
      return commit(loaded, [p.shots.find((s) => s.id === shot)!]);
    },
  );
}
