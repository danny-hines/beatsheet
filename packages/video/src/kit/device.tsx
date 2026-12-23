/**
 * `kit:Device`: a phone, laptop or window in live 3D with the project's own screen on it. The body is drawn by three.js;
 * the display is ordinary page content pinned to its corners, so type on it stays sharp however close the camera goes
 * and a recording plays at any length, in any format, without a render.
 */
import { quadMatrix3d } from "@beatsheet/schema";
import type { ReactNode } from "react";
import { AbsoluteFill, Easing, Img } from "remotion";
import { BODIES, devicePose, fitScale, HALF, LENS, screenCorners, type DeviceKind, type DeviceMove, type Pose } from "./device-pose.ts";
import { ThreeCanvas, type ThreeContext } from "./media.tsx";
import { Background, isLight } from "./parts.tsx";
import { clamp01, useLook, useScene, type At } from "./scene.tsx";
import { stageIsLight } from "./stage.tsx";
import { SyncedVideo } from "./synced-video.tsx";

export type DeviceMoveAt = Omit<DeviceMove, "at"> & { at?: At };
export type CursorStop = { at: At; x: number; y: number; click?: boolean };
export type DeviceProps = {
  kind?: DeviceKind;
  /** What's on the display: a screenshot or a recording. Or pass children to draw your own. */
  asset?: string;
  /** Seconds into a recording. */
  from?: number;
  /** Where it opens, and the camera's moves from there: a view, or a box on the display to fill the frame with. */
  view?: DeviceMove["to"];
  moves?: DeviceMoveAt[];
  /** rise: comes up into place and turns to its view. none: already there (after a transition). */
  enter?: "rise" | "none";
  finish?: "graphite" | "silver" | (string & {});
  /** A pointer on the display, 0..1 from its top left, gliding between stops. */
  cursor?: CursorStop[];
  drift?: number;
  bg?: string;
  children?: ReactNode;
};

const arrive = Easing.bezier(0.16, 1, 0.3, 1);

/** Moves timed on spoken words, as seconds. */
export const timedMoves = (moves: DeviceMoveAt[] | undefined, word: (w: string, nth?: number) => number | undefined): DeviceMove[] =>
  (moves ?? []).map((m) => {
    if (typeof m.at !== "string") return m as DeviceMove;
    const [w, n] = m.at.split("#");
    return { ...m, at: word(w!, n ? Number(n) : 0) ?? 0 };
  });

export function Device({ kind = "laptop", asset, from = 0, view = "hero", moves, enter = "rise", finish = "graphite", cursor, drift = 1, bg = "stage", children }: DeviceProps) {
  const s = useScene();
  const l = useLook();
  const aspect = s.width / s.height;
  const known = Object.hasOwn(BODIES, kind) ? kind : "laptop";
  const settled = devicePose({ kind: known, view, moves: timedMoves(moves, s.word), drift, aspect }, s.t);
  const k = enter === "rise" ? arrive(clamp01(s.t / 1.5)) : 1;
  const pose: Pose = { ...settled, yaw: settled.yaw - (1 - k) * 26, pitch: settled.pitch + (1 - k) * 20, y: settled.y + (1 - k) * 0.62, size: settled.size * (0.9 + 0.1 * k) };
  const light = bg.startsWith("stage") ? stageIsLight(bg, l) : bg === "none" ? isLight(l.paper) : bg === "paper" || bg === "paper-grid" || (bg !== "ink" && bg !== "blueprint" && isLight(l.color(bg, l.paper)));
  const body = BODIES[known];

  const corners = screenCorners(known, pose, aspect);
  const px = corners.map(([x, y]) => [x * s.width, y * s.height] as [number, number]) as typeof corners;
  const span = (a: number, b: number) => Math.hypot(px[a]![0] - px[b]![0], px[a]![1] - px[b]![1]);
  // Drawn at the size it appears, so nothing is scaled up from a smaller picture.
  const W = Math.max(80, Math.min(5200, Math.ceil(Math.max(span(0, 1), span(3, 2)) / 40) * 40)), H = Math.round((W * body.screen.h) / body.screen.w);
  const matrix = quadMatrix3d(W, H, px);
  const a = asset ? s.assets.get(asset) : undefined;
  const radius = (body.radius / body.screen.h) * H;
  const sheen = 50 + pose.yaw * 2.2;

  return (
    <AbsoluteFill>
      <Background bg={bg} />
      <Body kind={known} pose={pose} finish={finish} light={light} />
      {matrix && (
        <div style={{ position: "absolute", left: 0, top: 0, width: W, height: H, transform: matrix, transformOrigin: "0 0", borderRadius: radius, overflow: "hidden", background: "#0b0c0f", backfaceVisibility: "hidden" }}>
          {children ? (
            <div style={{ position: "absolute", left: 0, top: 0, width: body.px.w, height: body.px.h, transform: `scale(${W / body.px.w})`, transformOrigin: "0 0" }}>{children}</div>
          ) : a?.kind === "video" ? (
            <SyncedVideo src={s.asset(asset!)} fit="cover" trimBefore={Math.max(0, Math.round(from * s.fps))} />
          ) : a ? (
            <Img src={s.asset(asset!, "original")} style={{ display: "block", width: "100%", height: "100%", objectFit: "cover", objectPosition: "50% 0%" }} pauseWhenLoading />
          ) : (
            <div style={{ position: "absolute", inset: 0, display: "grid", placeItems: "center", color: "#8b8f98", fontFamily: l.body, fontSize: H * 0.04 }}>{asset ? `No asset ${asset}` : "Choose what's on the screen"}</div>
          )}
          {cursor?.length ? <Cursor stops={cursor} unit={H} /> : null}
          {/* Light catching the glass, which slides across as the device turns. */}
          <div style={{ position: "absolute", inset: 0, background: `linear-gradient(112deg, transparent ${sheen - 34}%, rgba(255,255,255,${known === "window" ? 0 : 0.075}) ${sheen - 14}%, rgba(255,255,255,${known === "window" ? 0 : 0.02}) ${sheen + 4}%, transparent ${sheen + 5}%)` }} />
          <div style={{ position: "absolute", inset: 0, borderRadius: radius, boxShadow: `inset 0 0 0 ${Math.max(1, H * 0.0012)}px rgba(255,255,255,0.07)` }} />
          {known === "phone" && <div style={{ position: "absolute", top: H * 0.0135, left: "50%", width: W * 0.31, height: H * 0.0425, marginLeft: -W * 0.155, borderRadius: H, background: "#000" }} />}
        </div>
      )}
    </AbsoluteFill>
  );
}

/** A pointer that eases from stop to stop, in one smooth arc each time, and presses where it clicks. */
function Cursor({ stops, unit }: { stops: CursorStop[]; unit: number }) {
  const s = useScene();
  const l = useLook();
  const at = (v: At) => (typeof v === "number" ? v : s.word(v.split("#")[0]!, Number(v.split("#")[1] ?? 0)) ?? 0);
  const list = stops.map((c) => ({ ...c, t: at(c.at) })).sort((a, b) => a.t - b.t);
  const go = Easing.bezier(0.5, 0, 0.15, 1);
  let { x, y } = list[0]!;
  for (let i = 1; i < list.length; i++) {
    const a = list[i - 1]!, b = list[i]!;
    // It sets off late and arrives on time: longer trips take longer.
    const dur = Math.min(b.t - a.t, 0.45 + Math.hypot(b.x - a.x, b.y - a.y) * 0.7);
    if (dur <= 0 || s.t <= b.t - dur) break;
    const k = go(clamp01((s.t - (b.t - dur)) / dur));
    x = a.x + (b.x - a.x) * k;
    y = a.y + (b.y - a.y) * k - Math.sin(Math.PI * k) * 0.02;
  }
  const click = list.filter((c) => c.click && s.t >= c.t - 0.08).at(-1);
  const since = click ? s.t - click.t : Infinity;
  const press = since < 0.18 ? 1 - 0.16 * Math.sin(Math.PI * clamp01((since + 0.08) / 0.26)) : 1;
  const size = unit * 0.052;
  return (
    <>
      {since >= 0 && since < 0.6 && <div style={{ position: "absolute", left: `${click!.x * 100}%`, top: `${click!.y * 100}%`, width: size * 2.4, height: size * 2.4, margin: -size * 1.2, borderRadius: 999, border: `${size * 0.07}px solid color-mix(in srgb, ${l.accent} ${90 * (1 - since / 0.6)}%, transparent)`, transform: `scale(${0.25 + 0.75 * arrive(since / 0.6)})` }} />}
      <svg viewBox="0 0 24 24" style={{ position: "absolute", left: `${x * 100}%`, top: `${y * 100}%`, width: size, height: size, transform: `translate(-18%, -10%) scale(${press})`, transformOrigin: "18% 10%", filter: `drop-shadow(0 ${size * 0.06}px ${size * 0.1}px rgba(0,0,0,0.4))`, opacity: clamp01((s.t - list[0]!.t) / 0.25) }}>
        <path d="M4.5 2.5 L4.5 19.2 L8.9 15.2 L11.7 21.6 L14.6 20.3 L11.8 14 L17.8 13.6 Z" fill="#111" stroke="#fff" strokeWidth="1.5" strokeLinejoin="round" />
      </svg>
    </>
  );
}

type Rig = { device: import("three").Group };

/** The body, posed from the same numbers the display is pinned to. */
function Body({ kind, pose, finish, light }: { kind: DeviceKind; pose: Pose; finish: string; light: boolean }) {
  const s = useScene();
  const aspect = s.width / s.height;
  // Rebuilt only for another device or finish: a canvas keeps what it was set up with.
  const key = `${kind}-${finish}-${light}`;
  return (
    <ThreeCanvas<Rig>
      key={key}
      setup={async (ctx) => {
        const rig = build(ctx, kind, finish, light);
        // Off the main thread where the browser can, so the shot playing before this one doesn't hitch.
        await ctx.renderer.compileAsync(ctx.scene, ctx.camera);
        return rig;
      }}
      draw={({ device }, _t, { camera }) => {
        const scale = fitScale(kind, aspect) * pose.size, rad = Math.PI / 180;
        camera.fov = LENS.fov;
        camera.position.set(0, 0, LENS.distance);
        camera.near = 0.1;
        camera.far = 60;
        camera.lookAt(0, 0, 0);
        camera.updateProjectionMatrix();
        device.scale.setScalar(scale);
        // three applies "XYZ" as roll, then yaw, then pitch, as project() does.
        device.rotation.set(pose.pitch * rad, pose.yaw * rad, pose.roll * rad, "XYZ");
        device.position.set(pose.x * HALF * 2 * aspect, -pose.y * HALF * 2, 0);
      }}
    />
  );
}

const FINISHES: Record<string, string> = { graphite: "#4a4c52", silver: "#c4c5c7" };

function build({ THREE, scene, renderer }: ThreeContext, kind: DeviceKind, finish: string, light: boolean): Rig {
  renderer.toneMapping = THREE.NeutralToneMapping;
  renderer.toneMappingExposure = 1;

  // A studio made of soft boxes: what metal and glass have to reflect is what makes them look real.
  const room = new THREE.Scene();
  room.background = new THREE.Color(light ? 0x9c9c9a : 0x1c1c1b);
  // One plane, scaled, for every flat piece: headless Chrome 157 can abort ("Page crashed!") while rendering when planes
  // are made with whole sizes in one place and fractions in another.
  const plane = new THREE.PlaneGeometry(1, 1);
  const box = (w: number, h: number, power: number, at: [number, number, number]) => {
    const m = new THREE.Mesh(plane, new THREE.MeshBasicMaterial({ color: new THREE.Color(power, power, power), side: THREE.DoubleSide }));
    m.scale.set(w, h, 1);
    m.position.set(...at);
    m.lookAt(0, 0, 0);
    room.add(m);
  };
  box(9, 4, 7, [0, 8, 2]);
  box(1.6, 9, 9, [-8, 1, 2]);
  box(1.2, 8, 6, [8, 2, -1]);
  box(6, 1, 2.5, [2, -6, 5]);
  // Behind and above: what a keyboard deck and the top of a lid reflect towards the camera.
  box(13, 5, light ? 1.25 : 1.5, [-1, 6.5, -6.5]);
  const pmrem = new THREE.PMREMGenerator(renderer);
  scene.environment = pmrem.fromScene(room, 0.035).texture;
  pmrem.dispose();
  const key = new THREE.DirectionalLight(0xffffff, light ? 0.7 : 1);
  key.position.set(-3, 6, 6);
  scene.add(key);

  const colour = new THREE.Color(FINISHES[finish] ?? finish);
  const metal = new THREE.MeshPhysicalMaterial({ color: colour, metalness: 1, roughness: 0.3, envMapIntensity: 1.1 });
  const glass = new THREE.MeshPhysicalMaterial({ color: 0x050506, metalness: 0, roughness: 0.12, clearcoat: 1, clearcoatRoughness: 0.05, envMapIntensity: 0.55 });
  const rounded = (w: number, h: number, r: number) => {
    const p = new THREE.Shape(), x = -w / 2, y = -h / 2;
    p.moveTo(x + r, y);
    p.lineTo(x + w - r, y); p.absarc(x + w - r, y + r, r, -Math.PI / 2, 0, false);
    p.lineTo(x + w, y + h - r); p.absarc(x + w - r, y + h - r, r, 0, Math.PI / 2, false);
    p.lineTo(x + r, y + h); p.absarc(x + r, y + h - r, r, Math.PI / 2, Math.PI, false);
    p.lineTo(x, y + r); p.absarc(x + r, y + r, r, Math.PI, Math.PI * 1.5, false);
    return p;
  };
  /** A rounded slab whose front face is at z = `front`. */
  const slab = (w: number, h: number, r: number, depth: number, front: number, material: import("three").Material, bevel = 0.006) => {
    const b = Math.min(bevel, depth / 2.01);
    const g = new THREE.ExtrudeGeometry(rounded(w - b * 2, h - b * 2, Math.max(0.001, r - b)), { depth: depth - b * 2, bevelEnabled: true, bevelSize: b, bevelThickness: b, bevelSegments: 6, curveSegments: 28 });
    g.translate(0, 0, front - depth + b);
    return new THREE.Mesh(g, material);
  };
  const shadow = (w: number, h: number, alpha: number) => {
    // Worked out as numbers: a gradient drawn on a canvas is dithered, which shows as a weave once it's this large.
    const n = 128, half = THREE.DataUtils.toHalfFloat, data = new Uint16Array(n * n * 4);
    for (let i = 0; i < n * n; i++) {
      const r = Math.hypot((i % n) + 0.5 - n / 2, Math.floor(i / n) + 0.5 - n / 2) / (n / 2);
      // Falls off like a real penumbra: dense under the middle, a long soft tail.
      data.set([half(0.002), half(0.002), half(0.002), half(alpha * Math.pow(Math.max(0, 1 - r), 2.2))], i * 4);
    }
    const map = new THREE.DataTexture(data, n, n, THREE.RGBAFormat, THREE.HalfFloatType);
    map.magFilter = map.minFilter = THREE.LinearFilter;
    map.needsUpdate = true;
    const m = new THREE.Mesh(plane, new THREE.MeshBasicMaterial({ map, transparent: true, depthWrite: false, toneMapped: false }));
    m.scale.set(w, h, 1);
    m.renderOrder = -1;
    return m;
  };

  const device = new THREE.Group();
  const b = BODIES[kind], { w, h } = b.screen;
  if (kind === "phone") {
    const rim = 0.011, outer = b.bezel + rim;
    device.add(slab(w + outer * 2, h + outer * 2, b.radius + outer, b.depth, -0.004, metal, 0.009));
    device.add(slab(w + b.bezel * 2, h + b.bezel * 2, b.radius + b.bezel, 0.006, -0.0015, glass, 0.002));
    const side = w / 2 + outer;
    for (const [x, y, len] of [[-side, 0.235, 0.034], [-side, 0.155, 0.068], [-side, 0.07, 0.068], [side, 0.14, 0.108]] as const) {
      const button = slab(0.012, len, 0.0055, 0.017, 0.0085, metal, 0.003);
      button.position.set(x, y, -b.depth / 2 - 0.004);
      device.add(button);
    }
    const under = shadow(w * 3.1, h * 1.75, light ? 0.36 : 0.75);
    under.position.set(0.05, -0.12, -0.42);
    device.add(under);
  } else if (kind === "laptop") {
    const chin = 0.046, edge = b.bezel;
    const lid = slab(w + edge * 2, h + edge + chin, 0.042, b.depth, -0.003, metal, 0.005);
    const face = slab(w + edge * 2 - 0.012, h + edge + chin - 0.012, 0.037, 0.004, -0.0012, glass, 0.0015);
    lid.position.y = face.position.y = (edge - chin) / 2;
    device.add(lid, face);
    // The base lies flat on the desk while the lid leans back from it.
    const base = new THREE.Group();
    base.position.set(0, -h / 2 - chin - 0.004, -b.depth / 2);
    base.rotation.x = (b.lean * Math.PI) / 180;
    const bw = w + edge * 2, bd = 1.1, thick = 0.034;
    const flat = (m: import("three").Mesh, y: number, z: number) => {
      m.rotation.x = -Math.PI / 2;
      m.position.set(0, y, z);
      base.add(m);
    };
    flat(slab(bw, bd, 0.05, thick, 0, metal, 0.007), 0, bd / 2);
    const dark = new THREE.MeshPhysicalMaterial({ color: 0x0b0b0b, metalness: 0, roughness: 0.75, envMapIntensity: 0.35 });
    flat(slab(1.36, 0.47, 0.012, 0.002, 0.0008, dark, 0.0004), 0, 0.335);
    const cap = new THREE.MeshPhysicalMaterial({ color: 0x161616, roughness: 0.62, envMapIntensity: 0.5 });
    const keys = new THREE.InstancedMesh(slab(0.079, 0.071, 0.01, 0.008, 0.007, cap, 0.0022).geometry, cap, 5 * 15);
    const at = new THREE.Matrix4(), turn = new THREE.Matrix4().makeRotationX(-Math.PI / 2);
    for (let r = 0; r < 5; r++) for (let c = 0; c < 15; c++) keys.setMatrixAt(r * 15 + c, at.makeTranslation((c - 7) * 0.0892, 0.001, 0.155 + r * 0.0885).multiply(turn));
    base.add(keys);
    flat(slab(0.56, 0.36, 0.016, 0.003, 0.0012, new THREE.MeshPhysicalMaterial({ color: colour.clone().multiplyScalar(0.92), metalness: 0.9, roughness: 0.38 }), 0.0008), 0, 0.82);
    const under = shadow(bw * 1.9, bd * 2.1, light ? 0.62 : 0.85);
    flat(under, -thick - 0.012, bd * 0.52);
    device.add(base);
  } else {
    device.add(slab(w, h, b.radius, b.depth, -0.001, new THREE.MeshPhysicalMaterial({ color: 0x24262c, metalness: 0.4, roughness: 0.4 }), 0.002));
    const under = shadow(w * 1.9, h * 2, light ? 0.55 : 0.8);
    under.position.set(0, -0.12, -0.35);
    device.add(under);
  }
  scene.add(device);
  return { device };
}
