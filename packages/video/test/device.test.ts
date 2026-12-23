import { Euler, PerspectiveCamera, Vector3 } from "three";
import { describe, expect, it } from "vitest";
import { BODIES, devicePose, fitScale, HALF, LENS, poseOf, project, screenBox, screenCorners, type DeviceKind } from "../src/kit/device-pose.ts";
import { growing, handoverSide } from "../src/handover.tsx";

const wide = 16 / 9;
const KINDS = Object.keys(BODIES) as DeviceKind[];

describe("a device's display", () => {
  it("is pinned where three.js draws the body", () => {
    const camera = new PerspectiveCamera(LENS.fov, wide, 0.1, 60);
    camera.position.set(0, 0, LENS.distance);
    camera.updateMatrixWorld();
    for (const kind of KINDS)
      for (const view of ["hero", "hero-left", "close", "top"] as const) {
        const pose = poseOf(view, kind, wide), rad = Math.PI / 180;
        const p = new Vector3(0.4, -0.3, 0.05).multiplyScalar(fitScale(kind, wide) * pose.size);
        p.applyEuler(new Euler(pose.pitch * rad, pose.yaw * rad, pose.roll * rad, "XYZ"));
        p.add(new Vector3(pose.x * HALF * 2 * wide, -pose.y * HALF * 2, 0)).project(camera);
        const [x, y] = project(kind, pose, wide, [0.4, -0.3, 0.05]);
        expect(x).toBeCloseTo((p.x + 1) / 2, 6);
        expect(y).toBeCloseTo((1 - p.y) / 2, 6);
      }
  });
  it("puts the box it was asked for in the middle of the frame, in either shape", () => {
    const box = { x: 0.1, y: 0.6, w: 0.3, h: 0.2 };
    for (const kind of KINDS)
      for (const aspect of [wide, 9 / 16]) {
        const [tl, , br] = screenCorners(kind, poseOf(box, kind, aspect), aspect);
        const at = (u: number, v: number) => [tl[0] + (br[0] - tl[0]) * u, tl[1] + (br[1] - tl[1]) * v];
        const [cx, cy] = at(box.x + box.w / 2, box.y + box.h / 2);
        expect(cx).toBeCloseTo(0.5, 6);
        expect(cy).toBeCloseTo(0.5, 6);
        const [x0, y0] = at(box.x, box.y), [x1, y1] = at(box.x + box.w, box.y + box.h);
        expect(Math.max(x1! - x0!, y1! - y0!)).toBeCloseTo(0.84, 6);
      }
  });
  it("ends a move to front square to the frame and still", () => {
    const opts = { kind: "laptop" as const, view: "hero" as const, moves: [{ at: 1, to: "front" as const }], aspect: wide };
    const a = devicePose(opts, 2.4), b = devicePose(opts, 5);
    expect(a.yaw).toBeCloseTo(0, 6);
    expect(b).toEqual(a);
    const box = screenBox("laptop", b, 1920, 1080);
    expect((box.w * 1920) / (box.h * 1080)).toBeCloseTo(1.6, 6);
  });
  it("never turns back during a move", () => {
    const opts = { kind: "window" as const, view: "hero" as const, moves: [{ at: 0, to: { x: 0.2, y: 0.2, w: 0.3, h: 0.3 } }], aspect: wide, drift: 0 };
    const sizes = Array.from({ length: 40 }, (_, i) => devicePose(opts, i * 0.03).size);
    for (let i = 1; i < sizes.length; i++) expect(sizes[i]!).toBeGreaterThanOrEqual(sizes[i - 1]! - 1e-9);
  });
});

describe("handovers", () => {
  it("grows from its box to exactly the frame", () => {
    const box = { x: 0.2, y: 0.1, w: 0.5, h: 0.6, radius: 0.02 };
    expect(growing(box, 0)).toEqual(box);
    const end = growing(box, 1);
    for (const [k, v] of Object.entries({ x: 0, y: 0, w: 1, h: 1, radius: 0 })) expect(end[k as keyof typeof end]).toBeCloseTo(v, 9);
  });
  it("starts with the old shot untouched and ends with the new one alone", () => {
    for (const kind of ["push", "through", "expand"]) {
      const at = (side: "in" | "out", p: number) => handoverSide({ kind }, side, p, 1920, 1080, 30, 0.9);
      expect(at("out", 1).style.visibility, kind).toBe("hidden");
      expect(at("in", 1).blur, kind).toBeUndefined();
      expect(at("in", 1).style.clipPath, kind).toBeUndefined();
      expect(at("in", 1).style.maskImage, kind).toBeUndefined();
    }
  });
  it("leaves no gap in a push: the old shot always reaches under the new one's soft edge", () => {
    const shift = (s: ReturnType<typeof handoverSide>) => Number(/translate\((-?[\d.e-]+)px/.exec(String(s.style.transform))![1]) / 1920;
    for (let p = 0.02; p < 1; p += 0.02) {
      const out = shift(handoverSide({ kind: "push" }, "out", p, 1920, 1080, 30, 0.8)), side = handoverSide({ kind: "push" }, "in", p, 1920, 1080, 30, 0.8);
      const soft = Number(/#000 ([\d.]+)%\)$/.exec(String(side.style.maskImage))?.[1] ?? 0) / 100;
      expect(1 + out + 1e-9).toBeGreaterThanOrEqual(shift(side) + soft);
    }
  });
});
