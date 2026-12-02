/**
 * Pure three.js scene construction and camera posing for `kit:Previs`, shared between the Remotion scene component
 * (`kit/previs.tsx`) and the studio's single-context visual preset previewer (`previsPreview.ts`).
 */
import {
  lensToFov,
  PREVIS_BY_ID,
  previsCameraAt,
  previsSubjectAt,
  rampProgress,
  type PrevisCameraOpts,
  type PrevisLook,
  type PrevisSet,
  type PrevisSubject,
  type SetCamera,
  type SetStage,
  type SetStageItem,
  type SetStageOpening,
  type SetWallSide,
} from "@beatsheet/schema";

export type ThreeMod = typeof import("three");

export type PrevisSceneRig = {
  nodes: { sub: PrevisSubject; node: import("three").Group }[];
  dispose: () => void;
};

/** Palette for each visual look. */
export function previsPaletteFor(look: PrevisLook) {
  switch (look) {
    case "sketch":
      return { bg: "#f4f1ea", floor: "#e6e1d6", grid1: "#b8b0a0", grid2: "#d2cbbd", wall: "#dcd6ca", edge: "#2a2620" };
    case "ink":
      return { bg: "#ffffff", floor: "#f8f8f8", grid1: "#1a1a1a", grid2: "#bbbbbb", wall: "#ffffff", edge: "#111111" };
    case "ghosts":
      return { bg: "#1c1e24", floor: "#262932", grid1: "#494f5e", grid2: "#343946", wall: "#2f333f", edge: "#8d96aa" };
    case "empty":
    case "pills":
    default:
      return { bg: "#8e9299", floor: "#72767d", grid1: "#4a4e54", grid2: "#5d6169", wall: "#83878f", edge: "#52565e" };
  }
}

/** Procedural bold diagonal stripe texture on a canvas so stand-ins carry colour and depth without looking human. */
function stripeTexture(
  THREE: ThreeMod,
  hex: string,
  inkOnly = false,
  cache?: Map<string, import("three").CanvasTexture>,
): { tex: import("three").CanvasTexture; owned: boolean } {
  const key = `${inkOnly ? "ink" : hex}`;
  const hit = cache?.get(key);
  if (hit) return { tex: hit, owned: false };
  const canvas = document.createElement("canvas");
  canvas.width = 256;
  canvas.height = 256;
  const g = canvas.getContext("2d")!;
  g.fillStyle = inkOnly ? "#ffffff" : hex;
  g.fillRect(0, 0, 256, 256);
  g.strokeStyle = inkOnly ? "#1a1a1a" : "#151518";
  g.lineWidth = inkOnly ? 8 : 28;
  for (let i = -256; i < 512; i += 56) {
    g.beginPath();
    g.moveTo(i, 0);
    g.lineTo(i + 256, 256);
    g.stroke();
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(2, 3);
  tex.colorSpace = THREE.SRGBColorSpace;
  if (cache) {
    cache.set(key, tex);
    return { tex, owned: false };
  }
  return { tex, owned: true };
}

/** Populates a three.js scene with fog, lights, matte-grey set geometry (or a custom parametric SetStage) and striped stand-ins. */
export function populatePrevisScene(
  THREE: ThreeMod,
  scene: import("three").Scene,
  opts: {
    set: PrevisSet;
    look: PrevisLook;
    subjects: PrevisSubject[];
    stage?: SetStage;
    hideWalls?: SetWallSide[];
    showCeiling?: boolean;
    textureCache?: Map<string, import("three").CanvasTexture>;
  },
): PrevisSceneRig {
  const { set, look, subjects, stage, hideWalls, showCeiling, textureCache } = opts;
  const pal = previsPaletteFor(look);
  const ownedGeos: import("three").BufferGeometry[] = [];
  const ownedMats: import("three").Material[] = [];
  const ownedTexs: import("three").Texture[] = [];

  const trackGeo = <T extends import("three").BufferGeometry>(g: T): T => {
    ownedGeos.push(g);
    return g;
  };
  const trackMat = <T extends import("three").Material>(m: T): T => {
    ownedMats.push(m);
    return m;
  };

  scene.background = new THREE.Color(pal.bg);
  scene.fog = stage ? null : new THREE.Fog(pal.bg, 12, 34);
  const amb = new THREE.AmbientLight(0xffffff, look === "ink" ? 1.15 : stage ? 0.62 : 0.72);
  const primaryStageLight = stage?.lights?.length
    ? [...stage.lights].sort((a, b) => (b.intensity ?? 1) - (a.intensity ?? 1))[0]
    : undefined;
  const key = new THREE.DirectionalLight(0xffffff, look === "ink" ? 0.35 : stage ? 1.05 : 0.88);
  if (primaryStageLight) {
    key.position.set(primaryStageLight.pos[0] * 2.2, Math.max(2.2, primaryStageLight.pos[1] * 1.6), primaryStageLight.pos[2] * 2.2);
  } else {
    key.position.set(5, 9, 6);
  }
  const fill = new THREE.DirectionalLight(0xd8e2f0, 0.38);
  fill.position.set(-key.position.x * 0.7, 4.5, -key.position.z * 0.7);
  scene.add(amb, key, fill);

  // Coarse set geometry so parallax and camera speed read clearly without dictating surface detail.
  const setGroup = new THREE.Group();
  const wire = look === "sketch" || look === "ink";
  const wallMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: pal.wall,
      roughness: 0.92,
      metalness: 0.04,
      ...(wire ? { polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1 } : {}),
    }),
  );
  const furnMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: look === "ink" ? "#f4f4f4" : look === "ghosts" ? "#3c4252" : "#959aa3",
      roughness: 0.86,
      metalness: 0.05,
      ...(wire ? { polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1 } : {}),
    }),
  );
  const accentMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: look === "ink" ? "#e5e5e5" : look === "ghosts" ? "#292d38" : "#646972",
      roughness: 0.82,
      metalness: 0.08,
    }),
  );
  const windowGlowMat = trackMat(
    new THREE.MeshBasicMaterial({
      color: look === "ghosts" ? "#6d7c99" : "#eef4fa",
    }),
  );
  const edgeMat = trackMat(new THREE.LineBasicMaterial({ color: pal.edge, transparent: true, opacity: wire ? 0.85 : 0.32 }));

  const addBox = (
    w: number,
    h: number,
    d: number,
    x: number,
    y: number,
    z: number,
    parent: import("three").Object3D = setGroup,
    mat: import("three").Material = wallMat,
    withEdges = true,
  ) => {
    if (!(w > 0.004 && h > 0.004 && d > 0.004)) return;
    const geo = trackGeo(new THREE.BoxGeometry(w, h, d));
    const mesh = new THREE.Mesh(geo, mat);
    mesh.position.set(x, y, z);
    parent.add(mesh);
    if (withEdges) {
      const edges = new THREE.LineSegments(trackGeo(new THREE.EdgesGeometry(geo)), edgeMat);
      edges.position.copy(mesh.position);
      parent.add(edges);
    }
  };

  let grid: import("three").GridHelper | undefined;
  if (stage) {
    const W = Math.max(1.5, stage.width);
    const D = Math.max(1.5, stage.depth);
    const H = Math.max(2.0, stage.height);
    const halfW = W / 2;
    const halfD = D / 2;
    const wallT = 0.14;
    const hidden = new Set(hideWalls ?? []);

    // Interior floor slab + subtle architectural grid.
    const floorGeo = trackGeo(new THREE.PlaneGeometry(W, D));
    const floorMat = trackMat(new THREE.MeshStandardMaterial({ color: pal.floor, roughness: 0.95 }));
    const floor = new THREE.Mesh(floorGeo, floorMat);
    floor.rotation.x = -Math.PI / 2;
    setGroup.add(floor);

    const gridSpan = Math.max(W, D);
    const divs = Math.max(4, Math.round(gridSpan * 2));
    grid = new THREE.GridHelper(gridSpan, divs, pal.grid1, pal.grid2);
    grid.scale.set(W / gridSpan, 1, D / gridSpan);
    grid.position.y = 0.003;
    setGroup.add(grid);

    // Optional matte ceiling slab for interior eye-level camera pins (hidden for overhead / cutaway views).
    const shouldCeil = showCeiling !== undefined ? showCeiling : !hidden.size && stage.openTop === false;
    if (shouldCeil) {
      const ceilGeo = trackGeo(new THREE.PlaneGeometry(W, D));
      const ceilMat = trackMat(new THREE.MeshStandardMaterial({ color: pal.wall, roughness: 0.96 }));
      const ceil = new THREE.Mesh(ceilGeo, ceilMat);
      ceil.rotation.x = Math.PI / 2;
      ceil.position.y = H;
      setGroup.add(ceil);
    }

    // Perimeter walls placed outside interior dimensions with clean cut-outs for doors, windows and archways.
    const buildWall = (side: SetWallSide) => {
      if (hidden.has(side)) return;
      const horizontal = side === "north" || side === "south";
      const span = horizontal ? W : D;
      const half = span / 2;
      const wallGroup = new THREE.Group();
      if (side === "north") wallGroup.position.set(0, 0, -halfD - wallT / 2);
      else if (side === "south") wallGroup.position.set(0, 0, halfD + wallT / 2);
      else if (side === "east") {
        wallGroup.position.set(halfW + wallT / 2, 0, 0);
        wallGroup.rotation.y = -Math.PI / 2;
      } else {
        wallGroup.position.set(-halfW - wallT / 2, 0, 0);
        wallGroup.rotation.y = -Math.PI / 2;
      }
      // In wallGroup local coordinates: u runs along [-half, +half] (+X for N/S walls, +Z for E/W walls).
      const openings: SetStageOpening[] = (stage.openings ?? [])
        .filter((o) => o.wall === side)
        .map((o) => ({
          ...o,
          at: Math.max(-half + o.width / 2 + 0.05, Math.min(half - o.width / 2 - 0.05, o.at)),
        }))
        .sort((a, b) => a.at - b.at);

      let cursor = -half;
      for (const o of openings) {
        const left = Math.max(cursor, o.at - o.width / 2);
        const right = Math.min(half, o.at + o.width / 2);
        if (left - cursor > 0.02) {
          addBox(left - cursor, H, wallT, (cursor + left) / 2, H / 2, 0, wallGroup, wallMat);
        }
        const sill = Math.max(0, Math.min(H - 0.3, o.sill ?? (o.kind === "window" ? 0.85 : 0)));
        const top = Math.min(H, sill + o.height);
        const ow = Math.max(0.1, right - left);
        const oh = Math.max(0.1, top - sill);
        const cx = (left + right) / 2;
        if (sill > 0.02) {
          addBox(ow, sill, wallT, cx, sill / 2, 0, wallGroup, wallMat);
        }
        if (H - top > 0.02) {
          addBox(ow, H - top, wallT, cx, top + (H - top) / 2, 0, wallGroup, wallMat);
        }
        // Frame trim & architectural cues inside the opening.
        const frameT = 0.05;
        addBox(frameT, oh, wallT + 0.02, left + frameT / 2, sill + oh / 2, 0, wallGroup, accentMat);
        addBox(frameT, oh, wallT + 0.02, right - frameT / 2, sill + oh / 2, 0, wallGroup, accentMat);
        addBox(ow, frameT, wallT + 0.02, cx, top - frameT / 2, 0, wallGroup, accentMat);
        if (o.kind === "window") {
          addBox(ow, frameT, wallT + 0.04, cx, sill + frameT / 2, 0, wallGroup, accentMat);
          // Center vertical mullion + bright exterior daylight pane so image models read it as a sunlit window.
          if (ow >= 1.1) addBox(0.035, oh - frameT * 2, 0.05, cx, sill + oh / 2, 0, wallGroup, accentMat);
          const paneGeo = trackGeo(new THREE.PlaneGeometry(Math.max(0.05, ow - frameT * 2), Math.max(0.05, oh - frameT * 2)));
          const pane = new THREE.Mesh(paneGeo, windowGlowMat);
          const outsideSign = side === "north" || side === "east" ? -1 : 1;
          pane.position.set(cx, sill + oh / 2, outsideSign * (wallT * 0.42));
          if (outsideSign > 0) pane.rotation.y = Math.PI;
          wallGroup.add(pane);
        } else if (o.kind === "door") {
          // Recessed closed door slab + subtle handle so doorways read clearly in reverse shots.
          addBox(ow - frameT * 2, oh - frameT, 0.045, cx, sill + (oh - frameT) / 2, 0, wallGroup, furnMat);
          addBox(0.11, 0.03, 0.09, right - frameT - 0.14, sill + Math.min(1.0, oh * 0.48), 0, wallGroup, accentMat);
        }
        cursor = Math.max(cursor, right);
      }
      if (half - cursor > 0.02) {
        addBox(half - cursor, H, wallT, (cursor + half) / 2, H / 2, 0, wallGroup, wallMat);
      }
      setGroup.add(wallGroup);
    };

    buildWall("north");
    buildWall("east");
    buildWall("south");
    buildWall("west");

    // Recognizable matte-grey architectural silhouettes for furniture & room props.
    const buildItem = (item: SetStageItem) => {
      const g = new THREE.Group();
      const baseY = item.y ?? 0;
      g.position.set(item.x, baseY, item.z);
      g.rotation.y = ((item.rot ?? 0) * Math.PI) / 180;
      const { w, h, d, kind } = item;

      if (kind === "rug") {
        addBox(w, Math.max(0.012, h), d, 0, Math.max(0.012, h) / 2 + 0.004, 0, g, accentMat, true);
      } else if (kind === "desk" || kind === "table") {
        const topT = Math.min(0.06, h * 0.15);
        addBox(w, topT, d, 0, h - topT / 2, 0, g, furnMat);
        const legW = Math.min(0.065, Math.min(w, d) * 0.14);
        const legH = Math.max(0.05, h - topT);
        const lx = Math.max(0, w / 2 - legW * 1.1);
        const lz = Math.max(0, d / 2 - legW * 1.1);
        for (const sx of [-1, 1]) {
          for (const sz of [-1, 1]) {
            addBox(legW, legH, legW, sx * lx, legH / 2, sz * lz, g, accentMat);
          }
        }
      } else if (kind === "chair" || kind === "sofa") {
        const seatH = Math.min(0.45, h * 0.48);
        const backT = Math.min(0.16, d * 0.24);
        addBox(w, seatH, d, 0, seatH / 2, 0, g, furnMat);
        addBox(w, Math.max(0.1, h - seatH), backT, 0, seatH + (h - seatH) / 2, -d / 2 + backT / 2, g, furnMat);
        if (kind === "sofa") {
          const armW = Math.min(0.14, w * 0.16);
          const armH = Math.min(0.24, (h - seatH) * 0.65);
          addBox(armW, armH, d, -w / 2 + armW / 2, seatH + armH / 2, 0, g, furnMat);
          addBox(armW, armH, d, w / 2 - armW / 2, seatH + armH / 2, 0, g, furnMat);
        }
      } else if (kind === "shelf") {
        const sideT = 0.035;
        const wideX = w >= d;
        if (wideX) {
          addBox(w, h, sideT, 0, h / 2, -d / 2 + sideT / 2, g, accentMat);
          addBox(sideT, h, d, -w / 2 + sideT / 2, h / 2, 0, g, furnMat);
          addBox(sideT, h, d, w / 2 - sideT / 2, h / 2, 0, g, furnMat);
          const shelves = Math.max(3, Math.round(h / 0.42));
          for (let i = 0; i <= shelves; i++) {
            const sy = (i / shelves) * (h - sideT) + sideT / 2;
            addBox(w - sideT * 2, sideT, d, 0, sy, 0, g, furnMat);
          }
        } else {
          addBox(sideT, h, d, w / 2 - sideT / 2, h / 2, 0, g, accentMat);
          addBox(w, h, sideT, 0, h / 2, -d / 2 + sideT / 2, g, furnMat);
          addBox(w, h, sideT, 0, h / 2, d / 2 - sideT / 2, g, furnMat);
          const shelves = Math.max(3, Math.round(h / 0.42));
          for (let i = 0; i <= shelves; i++) {
            const sy = (i / shelves) * (h - sideT) + sideT / 2;
            addBox(w, sideT, d - sideT * 2, 0, sy, 0, g, furnMat);
          }
        }
      } else if (kind === "screen") {
        const standH = Math.min(0.14, h * 0.3);
        const panelH = Math.max(0.1, h - standH);
        addBox(Math.min(w * 0.4, 0.24), 0.02, Math.max(d, 0.16), 0, 0.01, 0, g, accentMat);
        addBox(0.05, standH, 0.05, 0, standH / 2 + 0.01, 0, g, accentMat);
        addBox(w, panelH, Math.max(0.03, d), 0, standH + panelH / 2, 0, g, accentMat);
      } else if (kind === "lamp") {
        const baseR = Math.min(w, d) * 0.36;
        const shadeR = Math.min(w, d) * 0.48;
        const shadeH = Math.min(0.28, h * 0.34);
        const stemH = Math.max(0.08, h - shadeH);
        const baseMesh = new THREE.Mesh(trackGeo(new THREE.CylinderGeometry(baseR, baseR * 1.1, 0.03, 14)), accentMat);
        baseMesh.position.y = 0.015;
        g.add(baseMesh);
        const stemMesh = new THREE.Mesh(trackGeo(new THREE.CylinderGeometry(0.018, 0.022, stemH, 10)), accentMat);
        stemMesh.position.y = stemH / 2;
        g.add(stemMesh);
        const shadeGeo = trackGeo(new THREE.CylinderGeometry(shadeR * 0.62, shadeR, shadeH, 14));
        const shadeMesh = new THREE.Mesh(shadeGeo, furnMat);
        shadeMesh.position.y = stemH + shadeH * 0.45;
        g.add(shadeMesh);
        const se = new THREE.LineSegments(trackGeo(new THREE.EdgesGeometry(shadeGeo, 24)), edgeMat);
        se.position.copy(shadeMesh.position);
        g.add(se);
      } else if (kind === "plant") {
        const potH = Math.min(0.42, h * 0.38);
        const potR = Math.min(w, d) * 0.34;
        const potGeo = trackGeo(new THREE.CylinderGeometry(potR, potR * 0.78, potH, 12));
        const pot = new THREE.Mesh(potGeo, accentMat);
        pot.position.y = potH / 2;
        g.add(pot);
        const folR = Math.min(w, d) * 0.48;
        const folGeo = trackGeo(new THREE.DodecahedronGeometry(folR, 0));
        const fol = new THREE.Mesh(folGeo, furnMat);
        fol.scale.set(1, Math.max(0.7, (h - potH) / (folR * 2)), 1);
        fol.position.y = potH + (h - potH) * 0.52;
        g.add(fol);
        const fe = new THREE.LineSegments(trackGeo(new THREE.EdgesGeometry(folGeo)), edgeMat);
        fe.position.copy(fol.position);
        fe.scale.copy(fol.scale);
        g.add(fe);
      } else if (kind === "bed") {
        const matH = Math.min(0.55, h * 0.75);
        addBox(w, matH, d, 0, matH / 2, 0, g, furnMat);
        const headH = Math.max(matH + 0.45, 1.05);
        if (w >= d) addBox(0.1, headH, d, w / 2 - 0.05, headH / 2, 0, g, accentMat);
        else addBox(w, headH, 0.1, 0, headH / 2, -d / 2 + 0.05, g, accentMat);
      } else {
        addBox(w, h, d, 0, h / 2, 0, g, furnMat);
      }
      setGroup.add(g);
    };

    for (const item of stage.items ?? []) buildItem(item);
  } else {
    const floorGeo = trackGeo(new THREE.PlaneGeometry(44, 44));
    const floorMat = trackMat(new THREE.MeshStandardMaterial({ color: pal.floor, roughness: 0.95 }));
    const floor = new THREE.Mesh(floorGeo, floorMat);
    floor.rotation.x = -Math.PI / 2;
    setGroup.add(floor);

    grid = new THREE.GridHelper(32, 32, pal.grid1, pal.grid2);
    grid.position.y = 0.004;
    setGroup.add(grid);

    if (set === "room") {
      addBox(10, 3.6, 0.25, 0, 1.8, -4.5);
      addBox(0.25, 3.6, 10, -5, 1.8, 0.5);
      addBox(0.25, 3.6, 10, 5, 1.8, 0.5);
      addBox(2.2, 0.78, 0.9, -2.2, 0.39, -3.5);
      addBox(1.8, 1.4, 0.3, 1.6, 1.9, -4.32);
    } else if (set === "street") {
      for (let z = -10; z <= 8; z += 4.5) {
        addBox(2.8, 5.5 + ((Math.abs(z) * 1.7) % 3), 3.4, -5.8, 2.75, z);
        addBox(2.8, 4.8 + ((Math.abs(z + 2) * 2.1) % 3.5), 3.4, 5.8, 2.4, z + 1);
      }
      addBox(0.4, 0.16, 26, -3.4, 0.08, 0);
      addBox(0.4, 0.16, 26, 3.4, 0.08, 0);
    } else if (set === "alley") {
      addBox(1.8, 6.2, 18, -3.1, 3.1, -1);
      addBox(1.8, 6.2, 18, 3.1, 3.1, -1);
      addBox(6.4, 5.0, 0.5, 0, 2.5, -10.5);
      addBox(0.9, 1.1, 1.3, -1.7, 0.55, -2.8);
      addBox(0.7, 0.85, 0.7, 1.65, 0.425, 1.2);
    } else if (set === "corridor") {
      addBox(0.3, 3.2, 22, -2.0, 1.6, -2);
      addBox(0.3, 3.2, 22, 2.0, 1.6, -2);
      for (let z = -10; z <= 6; z += 2.5) addBox(4.0, 0.25, 0.25, 0, 3.1, z);
      addBox(0.45, 3.2, 0.45, -1.35, 1.6, 1.9);
    } else if (set === "clearing") {
      const trunkGeo = trackGeo(new THREE.CylinderGeometry(0.24, 0.34, 5.2, 10));
      const trunkEdgesGeo = wire ? trackGeo(new THREE.EdgesGeometry(trunkGeo)) : undefined;
      for (let i = 0; i < 12; i++) {
        const a = (i / 12) * Math.PI * 2;
        const r = 5.4 + (i % 3) * 1.4;
        const m = new THREE.Mesh(trunkGeo, wallMat);
        m.position.set(Math.cos(a) * r, 2.6, Math.sin(a) * r);
        setGroup.add(m);
        if (trunkEdgesGeo) {
          const e = new THREE.LineSegments(trunkEdgesGeo, edgeMat);
          e.position.copy(m.position);
          setGroup.add(e);
        }
      }
    } else {
      addBox(1.4, 0.08, 1.4, 0, 0.04, 0);
      addBox(12, 5, 0.2, 0, 2.5, -6.5);
    }
  }
  scene.add(setGroup);

  // Stand-in capsules (people) and blocks (props).
  const ghost = look === "ghosts";
  const nodes = subjects.map((s) => {
    const group = new THREE.Group();
    const isProp = s.kind === "prop" || s.kind === "box";
    const h = s.height ?? (isProp ? 0.55 : 1.75);
    const color = s.color ?? "#e5484d";
    let mat: import("three").MeshStandardMaterial;
    if (ghost) {
      mat = trackMat(new THREE.MeshStandardMaterial({ color, transparent: true, opacity: 0.42, roughness: 0.55 }));
    } else {
      const { tex, owned } = stripeTexture(THREE, color, look === "ink", textureCache);
      if (owned) ownedTexs.push(tex);
      mat = trackMat(
        new THREE.MeshStandardMaterial({
          map: tex,
          roughness: 0.72,
          metalness: 0.05,
          ...(wire ? { polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1 } : {}),
        }),
      );
    }

    if (isProp) {
      const geo = trackGeo(new THREE.BoxGeometry(h * 0.9, h, h * 0.9));
      const mesh = new THREE.Mesh(geo, mat);
      mesh.position.y = h / 2 + 0.08;
      group.add(mesh);
      if (wire) {
        const e = new THREE.LineSegments(trackGeo(new THREE.EdgesGeometry(geo)), trackMat(new THREE.LineBasicMaterial({ color: "#151518" })));
        e.position.copy(mesh.position);
        group.add(e);
      }
    } else {
      const r = Math.min(0.24, h * 0.13);
      const bodyLen = Math.max(0.2, h - r * 2);
      const geo = trackGeo(new THREE.CapsuleGeometry(r, bodyLen, 10, 20));
      const mesh = new THREE.Mesh(geo, mat);
      mesh.position.y = h / 2;
      group.add(mesh);
      if (wire) {
        const e = new THREE.LineSegments(trackGeo(new THREE.EdgesGeometry(geo, 22)), trackMat(new THREE.LineBasicMaterial({ color: "#1a1a1a" })));
        e.position.copy(mesh.position);
        group.add(e);
      }
      const eye = new THREE.Mesh(
        trackGeo(new THREE.SphereGeometry(r * 0.24, 12, 12)),
        trackMat(new THREE.MeshBasicMaterial({ color: look === "ink" ? "#111111" : "#ffffff" })),
      );
      eye.position.set(0, h * 0.85, r * 0.92);
      group.add(eye);
    }

    group.rotation.y = ((s.facing ?? 0) * Math.PI) / 180;
    group.position.set(s.x ?? 0, 0, s.z ?? 0);
    scene.add(group);
    return { sub: s, node: group };
  });

  const dispose = () => {
    grid?.dispose();
    for (const g of ownedGeos) g.dispose();
    for (const m of ownedMats) m.dispose();
    for (const t of ownedTexs) t.dispose();
  };

  return { nodes, dispose };
}

/** Poses a perspective camera directly at a static `SetCamera` pin inside a custom 3D room stage. */
export function poseSetCamera(camera: import("three").PerspectiveCamera, cam: SetCamera) {
  camera.fov = lensToFov(cam.lens ?? 35);
  camera.position.set(...cam.pos);
  camera.up.set(0, 1, 0);
  camera.lookAt(...cam.target);
  camera.updateProjectionMatrix();
}

/** Poses camera and moving stand-ins at normalized progress `u` (0..1) for a preset move. */
export function posePrevisScene(
  camera: import("three").PerspectiveCamera,
  nodes: PrevisSceneRig["nodes"],
  moveId: string,
  u: number,
  opts: PrevisCameraOpts = {},
) {
  const preset = PREVIS_BY_ID.get(moveId) ?? PREVIS_BY_ID.get("push-in")!;
  const prog = Math.min(1, Math.max(0, u));
  const cam = previsCameraAt(preset.id, prog, opts);
  const subProg = rampProgress(prog, opts.speedRamp);
  for (const { sub, node } of nodes) {
    const pos = previsSubjectAt(sub, subProg);
    node.position.x = pos.x;
    node.position.z = pos.z;
  }
  camera.fov = cam.fov;
  camera.position.set(...cam.pos);
  camera.up.set(Math.sin(cam.roll), Math.cos(cam.roll), 0);
  camera.lookAt(...cam.target);
  camera.updateProjectionMatrix();
}
