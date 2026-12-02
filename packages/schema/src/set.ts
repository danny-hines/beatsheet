/**
 * Multi-angle set geometry, lighting direction math, room stage presets, and view resolution.
 *
 * Pure TypeScript (no DOM or Node APIs) so the schema, engine, video renderer (`kit:Previs`) and Studio UI all share
 * the exact same coordinate frame and spatial continuity rules:
 * - Room center on the floor is `[0, 0, 0]`, units in metres.
 * - `-Z` = North, `+X` = East, `+Z` = South, `-X` = West, `+Y` = Up.
 */
import type {
  CastMember,
  SetCamera,
  SetFacing,
  SetLightSide,
  SetSpatial,
  SetStage,
  SetView,
  SetWallSide,
} from "./types.ts";

/** One resolved camera angle of a set (merging base set metadata with any variant overrides). */
export type ResolvedSetView = {
  id: string;
  label: string;
  anchor?: boolean;
  about?: string;
  facing?: SetFacing;
  lightSide?: SetLightSide;
  camera?: SetCamera;
  guide?: string;
  /** Chosen image asset id for the active look (plain or variant). */
  asset?: string;
  /** Other generated or imported takes for the active look. */
  takes?: string[];
  /** On a state variant (e.g. @office/night), the plain look's chosen asset for this exact angle (for 1:1 relighting). */
  baseAsset?: string;
  /** True when `asset` fell back to the plain look because this variant doesn't have its own plate for this angle yet. */
  inherited?: boolean;
};

export type SetStagePreset = {
  id: string;
  label: string;
  summary: string;
  about: string;
  spatial: SetSpatial;
  stage: SetStage;
  views: SetView[];
};

const COMPASS_DEG: Partial<Record<SetFacing, number>> = {
  north: 0,
  "north-east": 45,
  east: 90,
  "south-east": 135,
  south: 180,
  "south-west": 225,
  west: 270,
  "north-west": 315,
};

const COMPASS_LIST: SetFacing[] = [
  "north",
  "north-east",
  "east",
  "south-east",
  "south",
  "south-west",
  "west",
  "north-west",
];

/** Normalizes any angle in degrees into `[0, 360)`. */
const mod360 = (deg: number) => ((deg % 360) + 360) % 360;

/** Computes the compass facing of a 3D camera pin (`-Z` = north, `+X` = east, `+Z` = south, `-X` = west). */
export function facingFromCamera(cam: SetCamera): SetFacing {
  const dx = cam.target[0] - cam.pos[0];
  const dy = cam.target[1] - cam.pos[1];
  const dz = cam.target[2] - cam.pos[2];
  const horiz = Math.hypot(dx, dz);
  if (dy < 0 && Math.abs(dy) > horiz * 1.35) return "overhead";
  if (horiz < 1e-4) return "north";
  // Bearing clockwise from North (-Z): atan2(dx, -dz).
  const deg = mod360((Math.atan2(dx, -dz) * 180) / Math.PI);
  const idx = Math.round(deg / 45) % 8;
  return COMPASS_LIST[idx]!;
}

/**
 * Computes where the dominant light source in `stage` sits relative to `cam` (`left`, `right`, `front` = behind
 * camera illuminating the subject face-on, `back` = ahead of camera backlighting the subject, or `overhead`).
 */
export function lightSideFromCamera(cam: SetCamera, stage?: SetStage): SetLightSide | undefined {
  if (!stage) return undefined;
  const lights = stage.lights?.length
    ? stage.lights
    : stage.openings
        .filter((o) => o.kind === "window")
        .map((o) => {
          const halfW = stage.width / 2;
          const halfD = stage.depth / 2;
          const cy = (o.sill ?? 0.85) + o.height * 0.55;
          const pos: [number, number, number] =
            o.wall === "north"
              ? [o.at, cy, -halfD]
              : o.wall === "south"
                ? [o.at, cy, halfD]
                : o.wall === "east"
                  ? [halfW, cy, o.at]
                  : [-halfW, cy, o.at];
          return { id: o.id, kind: "window" as const, pos, intensity: 1 };
        });
  if (!lights.length) return undefined;
  const primary = [...lights].sort((a, b) => (b.intensity ?? 1) - (a.intensity ?? 1))[0]!;
  if (primary.kind === "overhead") return "overhead";

  const fx = cam.target[0] - cam.pos[0];
  const fz = cam.target[2] - cam.pos[2];
  const flen = Math.hypot(fx, fz);
  if (flen < 1e-4) return "overhead";
  const fnx = fx / flen;
  const fnz = fz / flen;
  // Right-handed Three.js basis: forward × up([0,1,0]) = [-fnz, 0, fnx].
  const rnx = -fnz;
  const rnz = fnx;

  // Direction from scene focal center (midpoint between target and room center) toward the primary light.
  const refX = cam.target[0] * 0.65;
  const refZ = cam.target[2] * 0.65;
  const lx = primary.pos[0] - refX;
  const lz = primary.pos[2] - refZ;
  const llen = Math.hypot(lx, lz);
  if (llen < 0.2 && primary.pos[1] > cam.target[1] + 0.8) return "overhead";
  if (llen < 1e-4) return "even";
  const lnx = lx / llen;
  const lnz = lz / llen;

  const dotForward = lnx * fnx + lnz * fnz;
  const dotRight = lnx * rnx + lnz * rnz;
  if (Math.abs(dotRight) >= Math.abs(dotForward)) {
    return dotRight >= 0 ? "right" : "left";
  }
  // Light vector points in the camera's forward direction → light source is ahead of the camera (backlighting the subject).
  // Light vector points opposite camera forward → light source is behind the camera (front-lighting the visible wall/subject).
  return dotForward >= 0 ? "back" : "front";
}

/**
 * Infers camera-relative light direction for another view when no 3D stage exists, by rotating the anchor view's
 * known `lightSide` by the compass angle difference between `anchorFacing` and `viewFacing`.
 */
export function inferLightSideFromFacing(
  anchorFacing: SetFacing | undefined,
  anchorLightSide: SetLightSide | undefined,
  viewFacing: SetFacing | undefined,
): SetLightSide | undefined {
  if (!anchorLightSide) return undefined;
  if (anchorLightSide === "overhead" || anchorLightSide === "even") return anchorLightSide;
  if (!anchorFacing || !viewFacing) return undefined;
  const aDeg = COMPASS_DEG[anchorFacing];
  const vDeg = COMPASS_DEG[viewFacing];
  if (aDeg === undefined || vDeg === undefined) return undefined;
  // Relative azimuth of light from camera forward: back (ahead) = 0°, right = 90°, front (behind cam) = 180°, left = 270°.
  const sideRel: Record<"back" | "right" | "front" | "left", number> = { back: 0, right: 90, front: 180, left: 270 };
  const worldLightDeg = mod360(aDeg + sideRel[anchorLightSide]);
  const nextRel = mod360(worldLightDeg - vDeg);
  if (nextRel < 45 || nextRel >= 315) return "back";
  if (nextRel < 135) return "right";
  if (nextRel < 225) return "front";
  return "left";
}

/**
 * Splits `zones` into walls visible ahead/left/right vs behind the camera for `facing`, so image models never paste
 * opposite-wall landmarks (like the main window on a reverse angle) into the frame.
 */
export function visibleZonesForFacing(
  zones: SetSpatial["zones"] | undefined,
  facing: SetFacing | undefined,
): { ahead?: string; left?: string; right?: string; behind?: string; center?: string } {
  if (!zones) return {};
  const deg = facing ? COMPASS_DEG[facing] : undefined;
  const wallText = (w: SetWallSide) => zones[w]?.trim() || undefined;
  const center = zones.center?.trim() || undefined;
  if (deg === undefined) return { ...(center ? { center } : {}) };

  const wallAt = (d: number): SetWallSide => {
    const n = mod360(d);
    if (n < 45 || n >= 315) return "north";
    if (n < 135) return "east";
    if (n < 225) return "south";
    return "west";
  };

  // For diagonal corner views (NE, SE, SW, NW), both adjacent forward walls are visible ahead (left-ahead & right-ahead),
  // and both rear walls are behind the camera.
  if (deg % 90 === 45) {
    const leftAhead = wallAt(deg - 45);
    const rightAhead = wallAt(deg + 45);
    const behindA = wallAt(deg + 135);
    const behindB = wallAt(deg - 135);
    const ahead = [
      wallText(leftAhead) ? `${leftAhead} wall on camera-left (${wallText(leftAhead)})` : undefined,
      wallText(rightAhead) ? `${rightAhead} wall on camera-right (${wallText(rightAhead)})` : undefined,
    ]
      .filter(Boolean)
      .join("; ");
    const behind = [
      wallText(behindA) ? `${behindA} wall (${wallText(behindA)})` : undefined,
      wallText(behindB) ? `${behindB} wall (${wallText(behindB)})` : undefined,
    ]
      .filter(Boolean)
      .join("; ");
    return {
      ...(ahead ? { ahead } : {}),
      ...(behind ? { behind } : {}),
      ...(center ? { center } : {}),
    };
  }

  const aheadW = wallAt(deg);
  const leftW = wallAt(deg - 90);
  const rightW = wallAt(deg + 90);
  const behindW = wallAt(deg + 180);
  return {
    ...(wallText(aheadW) ? { ahead: `${aheadW} wall (${wallText(aheadW)})` } : {}),
    ...(wallText(leftW) ? { left: `${leftW} wall (${wallText(leftW)})` } : {}),
    ...(wallText(rightW) ? { right: `${rightW} wall (${wallText(rightW)})` } : {}),
    ...(wallText(behindW) ? { behind: `${behindW} wall (${wallText(behindW)})` } : {}),
    ...(center ? { center } : {}),
  };
}

/** Turns a camera-relative `lightSide` into unambiguous physical cinematography lighting instructions. */
export function describeLightSide(side: SetLightSide, lightSource?: string): string {
  const src = lightSource?.trim() ? ` (${lightSource.trim()})` : "";
  switch (side) {
    case "left":
      return `Physical light direction: primary key light enters from camera-left${src}, illuminating surfaces facing left and casting natural shadows toward camera-right.`;
    case "right":
      return `Physical light direction: primary key light enters from camera-right${src}, illuminating surfaces facing right and casting natural shadows toward camera-left.`;
    case "front":
      return `Physical light direction: primary light source${src} is BEHIND the camera, casting soft front-lighting onto the visible wall and furniture with shadows falling away from camera — do NOT place the main window or primary source on the wall ahead.`;
    case "back":
      return `Physical light direction: primary light source${src} is AHEAD of the camera on the far wall, rim-lighting and backlighting furniture silhouettes toward the camera with soft shadows falling forward.`;
    case "overhead":
      return `Physical light direction: primary light falls from overhead${src}, grounding objects with soft downward shadows.`;
    case "even":
      return `Physical light direction: soft, even ambient room illumination${src} with gentle contact shadows.`;
  }
}

/**
 * Resolves every named view of a `place` set for either the plain look or a state variant (`@office/night`),
 * filling in automatic compass `facing` and camera-relative `lightSide` when omitted, and exposing `baseAsset`
 * on variants so 1:1 relighting always anchors on the exact matching daylight plate.
 */
export function resolveSetViews(
  member: Pick<CastMember, "kind" | "views" | "stage" | "images">,
  variant?: Pick<NonNullable<CastMember["variants"]>[number], "views" | "images" | "setMode">,
): ResolvedSetView[] {
  if (member.kind !== "place") return [];
  const baseViews = member.views ?? [];
  const varViews = variant?.views ?? [];
  const baseAnchor = baseViews.find((v) => v.anchor) ?? baseViews[0];
  const anchorFacing = baseAnchor?.facing ?? (baseAnchor?.camera ? facingFromCamera(baseAnchor.camera) : undefined);
  const anchorLight =
    baseAnchor?.lightSide ?? (baseAnchor?.camera ? lightSideFromCamera(baseAnchor.camera, member.stage) : undefined);

  const ids = [...new Set([...baseViews.map((v) => v.id), ...varViews.map((v) => v.id)])];
  return ids.map((id, idx): ResolvedSetView => {
    const bv = baseViews.find((v) => v.id === id);
    const vv = varViews.find((v) => v.id === id);
    const camera = vv?.camera ?? bv?.camera;
    const facing = vv?.facing ?? bv?.facing ?? (camera ? facingFromCamera(camera) : undefined);
    const lightSide =
      vv?.lightSide ??
      bv?.lightSide ??
      (camera ? lightSideFromCamera(camera, member.stage) : undefined) ??
      (bv !== baseAnchor ? inferLightSideFromFacing(anchorFacing, anchorLight, facing) : undefined);
    const guide = vv?.guide ?? bv?.guide;
    const ownAsset = variant ? vv?.asset : bv?.asset;
    const asset = ownAsset ?? (variant ? bv?.asset : undefined);
    const takes = variant ? vv?.takes : bv?.takes;
    const about = variant?.setMode === "redress" ? vv?.about : (vv?.about ?? bv?.about);
    return {
      id,
      label: vv?.label ?? bv?.label ?? id,
      ...(bv?.anchor || vv?.anchor || (!baseAnchor && idx === 0) ? { anchor: true } : {}),
      ...(about ? { about } : {}),
      ...(facing ? { facing } : {}),
      ...(lightSide ? { lightSide } : {}),
      ...(camera ? { camera } : {}),
      ...(guide ? { guide } : {}),
      ...(asset ? { asset } : {}),
      ...(takes?.length ? { takes } : {}),
      ...(variant && bv?.asset ? { baseAsset: bv.asset } : {}),
      ...(variant && !ownAsset && bv?.asset ? { inherited: true } : {}),
    };
  });
}

/** Returns the anchor (master) view of a set, if it has named views. */
export function setAnchorView(
  member: Pick<CastMember, "kind" | "views" | "stage" | "images">,
  variant?: Pick<NonNullable<CastMember["variants"]>[number], "views" | "images">,
): ResolvedSetView | undefined {
  const views = resolveSetViews(member, variant);
  return views.find((v) => v.anchor && v.asset) ?? views.find((v) => v.anchor) ?? views.find((v) => v.asset) ?? views[0];
}

/** Returns the chosen master/hero image asset id of a set (anchor view → first view with asset → legacy `images[0]`). */
export function setAnchorAsset(
  member: Pick<CastMember, "kind" | "views" | "stage" | "images">,
  variant?: Pick<NonNullable<CastMember["variants"]>[number], "views" | "images">,
): string | undefined {
  const views = resolveSetViews(member, variant);
  const vAsset = (views.find((v) => v.anchor && v.asset) ?? views.find((v) => v.asset))?.asset;
  if (vAsset) return vAsset;
  return variant?.images?.[0] ?? member.images?.[0];
}

/** Concise spatial continuity summary injected into prompts when referencing a set (or a specific angle of it). */
export function setSpatialSummary(member: Pick<CastMember, "spatial">, view?: Pick<ResolvedSetView, "label" | "about" | "facing" | "lightSide">): string {
  const parts: string[] = [];
  if (view?.label) parts.push(`angle: ${view.label}`);
  if (view?.about?.trim()) parts.push(view.about.trim());
  if (member.spatial?.surfaces?.trim()) parts.push(`surfaces: ${member.spatial.surfaces.trim()}`);
  if (member.spatial?.zones && view?.facing) {
    const vis = visibleZonesForFacing(member.spatial.zones, view.facing);
    const seen = [vis.ahead, vis.left ? `camera-left: ${vis.left}` : undefined, vis.right ? `camera-right: ${vis.right}` : undefined, vis.center].filter(Boolean);
    if (seen.length) parts.push(`visible: ${seen.join("; ")}`);
  } else if (member.spatial?.zones) {
    const all = Object.entries(member.spatial.zones)
      .filter(([, v]) => v?.trim())
      .map(([k, v]) => `${k}: ${v!.trim()}`);
    if (all.length) parts.push(all.join("; "));
  }
  if (member.spatial?.light?.trim()) parts.push(`light: ${member.spatial.light.trim()}`);
  return parts.join("; ");
}

/** Built-in parametric 3D room presets with sensible real-world proportions, openings, furniture, lights, and starter angles. */
export const SET_STAGE_PRESETS: SetStagePreset[] = [
  {
    id: "home-office",
    label: "Home Office",
    summary: "Desk by north window, east built-in bookshelves, south doorway, SW reading corner — 5 ready angles.",
    about: "Warm, lived-in home office with walnut desk near a tall north window, built-in bookshelves, leather reading chair, soft natural daylight",
    spatial: {
      surfaces: "Warm matte oak plank flooring with woven wool area rug, soft off-white plaster walls, painted timber baseboards, 2.8m flat plaster ceiling",
      zones: {
        north: "Tall casement window with sheer linen curtains, walnut writing desk centered below with wide monitor, brass desk lamp, ceramic mug, and ergonomic chair",
        east: "Floor-to-ceiling built-in dark sage bookshelves filled with books, notebooks, and small ceramics",
        south: "White paneled interior door on the left, brass wall hooks, two framed minimalist prints on the right",
        west: "Cognac leather reading armchair angled toward center, small round side table, arched brass floor lamp, potted ficus",
        center: "Low-pile patterned wool area rug grounding the desk chair and reading corner",
      },
      light: "Soft warm afternoon daylight through the north window; secondary warm brass desk lamp on the east side of the desk",
    },
    stage: {
      preset: "home-office",
      width: 4.2,
      depth: 3.8,
      height: 2.8,
      openTop: true,
      openings: [
        { id: "win-north", kind: "window", wall: "north", at: -0.15, width: 1.8, height: 1.55, sill: 0.85, label: "North window" },
        { id: "door-south", kind: "door", wall: "south", at: -1.05, width: 0.9, height: 2.1, sill: 0, label: "Entry door" },
      ],
      items: [
        { id: "desk", label: "Desk", kind: "desk", x: -0.15, z: -1.05, y: 0, w: 1.65, h: 0.75, d: 0.78 },
        { id: "monitor", label: "Monitor", kind: "screen", x: -0.15, z: -1.28, y: 0.75, w: 0.72, h: 0.45, d: 0.08 },
        { id: "lamp", label: "Desk lamp", kind: "lamp", x: 0.45, z: -1.24, y: 0.75, w: 0.24, h: 0.46, d: 0.24 },
        { id: "chair", label: "Desk chair", kind: "chair", x: -0.15, z: -0.32, y: 0, w: 0.64, h: 1.02, d: 0.62, rot: 180 },
        { id: "bookshelf", label: "Bookshelves", kind: "shelf", x: 1.88, z: -0.15, y: 0, w: 0.4, h: 2.35, d: 2.5 },
        { id: "armchair", label: "Reading chair", kind: "sofa", x: -1.35, z: 0.92, y: 0, w: 0.86, h: 0.86, d: 0.84, rot: 38 },
        { id: "floor-lamp", label: "Floor lamp", kind: "lamp", x: -1.68, z: 0.12, y: 0, w: 0.36, h: 1.6, d: 0.36 },
        { id: "plant", label: "Potted plant", kind: "plant", x: 1.48, z: -1.48, y: 0, w: 0.48, h: 1.15, d: 0.48 },
        { id: "rug", label: "Area rug", kind: "rug", x: -0.05, z: 0.25, y: 0, w: 2.35, h: 0.02, d: 2.0 },
      ],
      lights: [
        { id: "sun-north", label: "North window", kind: "window", pos: [-0.15, 1.75, -1.86], intensity: 1.0 },
        { id: "desk-lamp", label: "Desk lamp", kind: "lamp", pos: [0.45, 1.18, -1.24], intensity: 0.35 },
      ],
    },
    views: [
      {
        id: "master",
        label: "Master corner",
        anchor: true,
        about: "Wide 3/4 establishing corner from south-east doorway looking diagonally across the desk, north window, east bookshelves, and warm wood floor",
        facing: "north-west",
        camera: { pos: [1.45, 1.48, 1.48], target: [-0.38, 1.02, -0.95], lens: 28 },
      },
      {
        id: "desk-reverse",
        label: "Desk reverse (toward door)",
        about: "Eye-level reverse angle from behind the monitor looking back toward the desk chair, south paneled door, framed prints, and reading corner",
        facing: "south",
        camera: { pos: [-0.18, 1.32, -1.22], target: [-0.12, 1.12, 1.55], lens: 35 },
      },
      {
        id: "ots-desk",
        label: "Over desk toward window",
        about: "Medium angle from behind the right shoulder of the desk chair looking past the chair toward the monitor, desk lamp, and sunlit north window",
        facing: "north",
        camera: { pos: [0.52, 1.42, 0.58], target: [-0.18, 1.02, -1.22], lens: 40 },
      },
      {
        id: "side-profile",
        label: "Side profile (bookshelves)",
        about: "Side angle from the west wall looking across the desk and chair profile with the built-in east bookshelves filling the background",
        facing: "east",
        camera: { pos: [-1.52, 1.35, -0.35], target: [1.35, 1.05, -0.45], lens: 35 },
      },
      {
        id: "chair-corner",
        label: "Reading corner",
        about: "Angle from the north-east corner looking back across the rug toward the cognac reading armchair, floor lamp, and south doorway",
        facing: "south-west",
        camera: { pos: [1.32, 1.38, -1.15], target: [-1.18, 0.92, 0.85], lens: 35 },
      },
    ],
  },
  {
    id: "living-room",
    label: "Living Room",
    summary: "Sofa, coffee table, media wall, tall north window, side armchair — 4 angles.",
    about: "Inviting contemporary living room with linen sofa, wooden coffee table, media console, tall windows, warm afternoon light",
    spatial: {
      surfaces: "Wide-plank light oak floor, warm eggshell plaster walls, textured wool rug, 2.9m ceiling",
      zones: {
        north: "Wide floor-to-ceiling windows with light curtains",
        east: "Low walnut media console with framed artwork and tall houseplant",
        south: "Open hallway doorway and framed gallery wall",
        west: "Deep three-seat linen sofa with throw pillows and floor lamp",
        center: "Rectangular oak coffee table over a large woven rug",
      },
      light: "Soft daylight streaming through the north windows across the sofa and coffee table",
    },
    stage: {
      preset: "living-room",
      width: 5.6,
      depth: 4.6,
      height: 2.9,
      openTop: true,
      openings: [
        { id: "win-north", kind: "window", wall: "north", at: 0, width: 3.0, height: 1.9, sill: 0.55, label: "North windows" },
        { id: "door-south", kind: "arch", wall: "south", at: 1.4, width: 1.3, height: 2.25, sill: 0, label: "Hallway opening" },
      ],
      items: [
        { id: "sofa", label: "Sofa", kind: "sofa", x: -1.85, z: 0.1, y: 0, w: 0.95, h: 0.82, d: 2.35 },
        { id: "coffee-table", label: "Coffee table", kind: "table", x: -0.45, z: 0.1, y: 0, w: 0.75, h: 0.42, d: 1.35 },
        { id: "console", label: "Media console", kind: "cabinet", x: 2.32, z: 0.1, y: 0, w: 0.48, h: 0.62, d: 2.1 },
        { id: "tv", label: "Screen", kind: "screen", x: 2.48, z: 0.1, y: 0.72, w: 0.08, h: 0.82, d: 1.4 },
        { id: "armchair", label: "Accent chair", kind: "chair", x: 0.35, z: 1.45, y: 0, w: 0.82, h: 0.85, d: 0.82, rot: -140 },
        { id: "floor-lamp", label: "Floor lamp", kind: "lamp", x: -2.15, z: -1.35, y: 0, w: 0.4, h: 1.7, d: 0.4 },
        { id: "plant", label: "Tree plant", kind: "plant", x: 2.15, z: -1.65, y: 0, w: 0.6, h: 1.65, d: 0.6 },
        { id: "rug", label: "Area rug", kind: "rug", x: -0.35, z: 0.15, y: 0, w: 3.1, h: 0.02, d: 2.8 },
      ],
      lights: [{ id: "win-light", label: "North windows", kind: "window", pos: [0, 1.6, -2.25], intensity: 1.0 }],
    },
    views: [
      { id: "master", label: "Master wide", anchor: true, facing: "north-west", camera: { pos: [2.1, 1.48, 1.8], target: [-0.8, 0.95, -0.3], lens: 28 } },
      { id: "sofa-front", label: "Facing sofa", facing: "west", camera: { pos: [1.65, 1.35, 0.1], target: [-1.8, 0.9, 0.1], lens: 35 } },
      { id: "reverse-console", label: "Reverse toward console", facing: "east", camera: { pos: [-1.6, 1.35, 0.1], target: [2.2, 0.95, 0.1], lens: 35 } },
      { id: "toward-window", label: "Toward north windows", facing: "north", camera: { pos: [-0.2, 1.42, 1.85], target: [-0.2, 1.1, -1.9], lens: 32 } },
    ],
  },
  {
    id: "kitchen",
    label: "Kitchen",
    summary: "Central island, counter run under window, fridge wall, doorway — 4 angles.",
    about: "Bright residential kitchen with stone central island, timber cabinets, tiled backsplash, window over the sink",
    spatial: {
      surfaces: "Honed limestone tile floor, matte cream plaster walls, warm oak cabinetry, veined stone countertops",
      zones: {
        north: "Countertop run with ceramic sink centered under a wide garden window and upper open shelves",
        east: "Range stove with hood and tiled backsplash",
        south: "Open doorway toward dining area and tall pantry cabinets",
        west: "Tall refrigerator and coffee nook counter",
        center: "Stone-topped kitchen island with three wooden barstools on the south side",
      },
      light: "Bright natural daylight from the north sink window plus warm pendant lights over the island",
    },
    stage: {
      preset: "kitchen",
      width: 4.8,
      depth: 4.2,
      height: 2.8,
      openTop: true,
      openings: [
        { id: "win-sink", kind: "window", wall: "north", at: 0, width: 1.9, height: 1.25, sill: 1.05, label: "Sink window" },
        { id: "door-south", kind: "arch", wall: "south", at: -1.1, width: 1.2, height: 2.2, sill: 0, label: "Dining archway" },
      ],
      items: [
        { id: "counter-n", label: "North counter", kind: "cabinet", x: 0, z: -1.75, y: 0, w: 4.2, h: 0.9, d: 0.65 },
        { id: "counter-e", label: "Stove counter", kind: "cabinet", x: 2.05, z: -0.1, y: 0, w: 0.65, h: 0.9, d: 2.7 },
        { id: "fridge", label: "Fridge & pantry", kind: "cabinet", x: -2.02, z: -0.6, y: 0, w: 0.72, h: 2.15, d: 1.5 },
        { id: "island", label: "Kitchen island", kind: "table", x: -0.1, z: 0.15, y: 0, w: 2.1, h: 0.9, d: 0.95 },
        { id: "stool-1", label: "Stool 1", kind: "chair", x: -0.7, z: 0.82, y: 0, w: 0.4, h: 0.68, d: 0.4 },
        { id: "stool-2", label: "Stool 2", kind: "chair", x: -0.1, z: 0.82, y: 0, w: 0.4, h: 0.68, d: 0.4 },
        { id: "stool-3", label: "Stool 3", kind: "chair", x: 0.5, z: 0.82, y: 0, w: 0.4, h: 0.68, d: 0.4 },
      ],
      lights: [{ id: "win-light", label: "Sink window", kind: "window", pos: [0, 1.75, -2.05], intensity: 1.0 }],
    },
    views: [
      { id: "master", label: "Master wide", anchor: true, facing: "north-east", camera: { pos: [-1.75, 1.5, 1.65], target: [0.3, 1.0, -0.7], lens: 28 } },
      { id: "across-island", label: "Across island toward window", facing: "north", camera: { pos: [-0.1, 1.42, 1.65], target: [-0.1, 1.05, -1.5], lens: 35 } },
      { id: "reverse-island", label: "Reverse from sink", facing: "south", camera: { pos: [0, 1.45, -1.35], target: [-0.1, 1.05, 1.5], lens: 35 } },
      { id: "stove-side", label: "Toward stove & counter", facing: "east", camera: { pos: [-1.5, 1.4, 0.15], target: [1.85, 1.05, -0.15], lens: 35 } },
    ],
  },
  {
    id: "bedroom",
    label: "Bedroom",
    summary: "Bed centered on east wall, nightstands, north window, west dresser — 4 angles.",
    about: "Calm bedroom with linen-dressed platform bed, twin nightstands with warm lamps, north window, wooden dresser",
    spatial: {
      surfaces: "Warm timber floor with soft woven rug, muted plaster walls, 2.8m flat ceiling",
      zones: {
        north: "Wide window with draped curtains",
        east: "Queen platform bed centered on wall with twin nightstands and bedside lamps",
        south: "Bedroom door and full-length leaning mirror",
        west: "Low wooden dresser with framed artwork above",
      },
      light: "Soft morning light through the north window; warm bedside lamps on the east wall",
    },
    stage: {
      preset: "bedroom",
      width: 4.4,
      depth: 4.0,
      height: 2.8,
      openTop: true,
      openings: [
        { id: "win-north", kind: "window", wall: "north", at: -0.2, width: 1.8, height: 1.5, sill: 0.8, label: "North window" },
        { id: "door-south", kind: "door", wall: "south", at: -1.1, width: 0.9, height: 2.1, sill: 0, label: "Bedroom door" },
      ],
      items: [
        { id: "bed", label: "Bed", kind: "bed", x: 1.05, z: 0.0, y: 0, w: 2.1, h: 0.62, d: 1.65 },
        { id: "night-n", label: "North nightstand", kind: "cabinet", x: 1.85, z: -1.15, y: 0, w: 0.5, h: 0.56, d: 0.48 },
        { id: "night-s", label: "South nightstand", kind: "cabinet", x: 1.85, z: 1.15, y: 0, w: 0.5, h: 0.56, d: 0.48 },
        { id: "dresser", label: "Dresser", kind: "cabinet", x: -1.88, z: -0.1, y: 0, w: 0.52, h: 0.85, d: 1.45 },
        { id: "rug", label: "Rug", kind: "rug", x: 0.65, z: 0, y: 0, w: 2.4, h: 0.02, d: 2.5 },
      ],
      lights: [{ id: "win-light", label: "North window", kind: "window", pos: [-0.2, 1.6, -1.95], intensity: 1.0 }],
    },
    views: [
      { id: "master", label: "Master wide", anchor: true, facing: "north-east", camera: { pos: [-1.6, 1.42, 1.55], target: [0.8, 0.85, -0.2], lens: 28 } },
      { id: "bed-front", label: "Facing bed", facing: "east", camera: { pos: [-1.4, 1.3, 0], target: [1.4, 0.85, 0], lens: 35 } },
      { id: "reverse-dresser", label: "Reverse from bed", facing: "west", camera: { pos: [1.55, 1.28, 0], target: [-1.75, 0.95, -0.1], lens: 35 } },
      { id: "window-side", label: "Toward window", facing: "north", camera: { pos: [0.2, 1.35, 1.55], target: [-0.1, 1.05, -1.75], lens: 35 } },
    ],
  },
  {
    id: "empty-room",
    label: "Empty Room",
    summary: "Clean 5m × 4m blank room with one window, one doorway, and 4 cardinal corner cameras.",
    about: "Clean architectural interior room with one tall window, one doorway, even natural daylight",
    spatial: {
      surfaces: "Natural wood flooring, smooth matte plaster walls, 2.8m ceiling",
      zones: {
        north: "Large window centered on the north wall",
        south: "Interior doorway on the south wall",
      },
      light: "Soft natural daylight entering from the north window",
    },
    stage: {
      preset: "empty-room",
      width: 5.0,
      depth: 4.0,
      height: 2.8,
      openTop: true,
      openings: [
        { id: "win-north", kind: "window", wall: "north", at: 0, width: 1.8, height: 1.5, sill: 0.85, label: "North window" },
        { id: "door-south", kind: "door", wall: "south", at: 0, width: 0.95, height: 2.1, sill: 0, label: "South door" },
      ],
      items: [],
      lights: [{ id: "win-light", label: "North window", kind: "window", pos: [0, 1.65, -1.95], intensity: 1.0 }],
    },
    views: [
      { id: "master", label: "Master (NE corner)", anchor: true, facing: "north-west", camera: { pos: [1.9, 1.48, 1.5], target: [-0.4, 1.1, -0.8], lens: 28 } },
      { id: "reverse", label: "Reverse (toward south)", facing: "south", camera: { pos: [0, 1.45, -1.55], target: [0, 1.15, 1.75], lens: 35 } },
      { id: "east-wall", label: "Facing east wall", facing: "east", camera: { pos: [-1.85, 1.45, 0], target: [2.0, 1.15, 0], lens: 35 } },
      { id: "west-wall", label: "Facing west wall", facing: "west", camera: { pos: [1.85, 1.45, 0], target: [-2.0, 1.15, 0], lens: 35 } },
    ],
  },
];

export const SET_STAGE_PRESET_BY_ID = new Map(SET_STAGE_PRESETS.map((p) => [p.id, p]));

/** Returns a fresh deep clone of a room stage preset (`stage`, starter `views`, and `spatial` notes). */
export function createSetStagePreset(presetId: string): { stage: SetStage; views: SetView[]; spatial: SetSpatial; about: string } {
  const p = SET_STAGE_PRESET_BY_ID.get(presetId) ?? SET_STAGE_PRESETS[0]!;
  return {
    stage: structuredClone(p.stage),
    views: structuredClone(p.views),
    spatial: structuredClone(p.spatial),
    about: p.about,
  };
}
