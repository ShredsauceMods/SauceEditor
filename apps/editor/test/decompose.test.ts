import { describe, it, expect } from "vitest";
import * as THREE from "three";
import { decomposeCell, type BoxOut } from "../src/geom/decompose";
import { convexHull, outside } from "../src/geom/hull";

const V = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);
const eps = 0.05;
function inBox(b: BoxOut, p: THREE.Vector3, slack: number) {
  const l = p.clone().sub(b.center).applyQuaternion(b.q.clone().invert());
  return Math.abs(l.x) <= b.size.x / 2 + slack && Math.abs(l.y) <= b.size.y / 2 + slack && Math.abs(l.z) <= b.size.z / 2 + slack;
}
/** Points on the visible surface not covered by any box (allowing eps). */
function surfaceGaps(pts: THREE.Vector3[], boxes: BoxOut[], hidden: (n: THREE.Vector3, c: THREE.Vector3) => boolean) {
  const faces = convexHull(pts);
  const gaps: THREE.Vector3[] = [];
  for (const f of faces) {
    const poly = f.idx.map((i) => pts[i]!);
    const c = poly.reduce((a, p) => a.add(p), V(0, 0, 0)).multiplyScalar(1 / poly.length);
    if (hidden(f.n, c)) continue;
    for (let k = 1; k + 1 < poly.length; k++) {
      for (let i = 0; i <= 12; i++) for (let j = 0; i + j <= 12; j++) {
        const p = poly[0]!.clone().multiplyScalar(1 - (i + j) / 12).addScaledVector(poly[k]!, i / 12).addScaledVector(poly[k + 1]!, j / 12);
        // skip points within eps*2 of the face border (sharp corners may leave tiny slivers)
        if (!boxes.some((b) => inBox(b, p, 0.021))) {
          let edgeDist = Infinity;
          for (let e = 0; e < poly.length; e++) {
            const a = poly[e]!, bb = poly[(e + 1) % poly.length]!;
            const line = new THREE.Line3(a, bb); const q = new THREE.Vector3(); line.closestPointToPoint(p, true, q);
            edgeDist = Math.min(edgeDist, q.distanceTo(p));
          }
          if (edgeDist > eps * 3) gaps.push(p);
        }
      }
    }
  }
  return gaps;
}
function check(name: string, pts: THREE.Vector3[], groundY = -Infinity, extra?: (p: THREE.Vector3) => boolean) {
  const allowed = (p: THREE.Vector3) => p.y <= groundY + 1e-6 || (extra?.(p) ?? false);
  const boxes = decomposeCell(pts, {
    eps, allowed,
    hidden: (f, P) => f.n.y < -0.9 && f.idx.every((i) => P[i]!.y <= groundY + 1e-6),
  });
  const faces = convexHull(pts);
  // no box pokes out more than eps where it isn't allowed
  for (const b of boxes) {
    const l = [-1, 1];
    for (const i of l) for (const j of l) for (const k of l) {
      const p = b.center.clone().add(V(i * b.size.x / 2, j * b.size.y / 2, k * b.size.z / 2).applyQuaternion(b.q));
      if (!(outside(faces, p) <= eps + 1e-4 || allowed(p))) throw new Error(`${name}: box pokes out at ${p.toArray()}`);
    }
  }
  const gaps = surfaceGaps(pts, boxes, (n, c) => n.y < -0.9 && c.y <= groundY + 1e-6);
  expect(gaps.length, `${name} gaps`).toBe(0);
  return boxes;
}

describe("decomposeCell", () => {
  it("box stays one box", () => {
    const pts = [];
    for (const x of [0, 4]) for (const y of [0, 2]) for (const z of [0, 6]) pts.push(V(x, y, z));
    const b = check("box", pts);
    expect(b.length).toBe(1);
    expect(b[0]!.size.toArray().map((v) => Math.round(v * 1000) / 1000).sort()).toEqual([2, 4, 6]);
  });
  it("rotated box stays one box", () => {
    const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(0.3, 0.7, -0.2));
    const pts = [];
    for (const x of [-2, 2]) for (const y of [-1, 1]) for (const z of [-3, 3]) pts.push(V(x, y, z).applyQuaternion(q));
    expect(check("rotated box", pts).length).toBe(1);
  });
  it("ramp on the ground", () => {
    const pts = [V(0, 0, 0), V(10, 0, 0), V(10, 4, 0), V(0, 0, 5), V(10, 0, 5), V(10, 4, 5)];
    expect(check("ramp", pts, 0).length).toBeLessThanOrEqual(4);
  });
  it("house (box + gable) in one cell", () => {
    const pts = [];
    for (const z of [0, 8]) pts.push(V(0, 0, z), V(10, 0, z), V(10, 4, z), V(5, 7, z), V(0, 4, z));
    expect(check("house", pts, 0).length).toBeLessThanOrEqual(3);
  });
  it("big block with a corner lifted a few centimeters", () => {
    // Its top is two sides that are almost in line: a box flat in one isn't flat in the other.
    const tops = [18.03033, 18.03033, 18.065092, 18.03033], turn = new THREE.Quaternion(0.503862, 0.13201, 0.474617, 0.709531).normalize();
    const pts = [0, 1].flatMap((up) => [0, 25.668682].flatMap((x, i) => [0, 27.685399].map((z, k) => V(x, up ? tops[i * 2 + k]! : 0, z).applyQuaternion(turn))));
    check("lifted corner", pts);
  });
  it("taper (frustum) uses a shell", () => {
    const pts = [V(0, 0, 0), V(6, 0, 0), V(6, 0, 6), V(0, 0, 6), V(1.5, 3, 1.5), V(4.5, 3, 1.5), V(4.5, 3, 4.5), V(1.5, 3, 4.5)];
    expect(check("taper", pts, 0).length).toBeLessThanOrEqual(16);
    expect(check("taper in the air", pts).length).toBeLessThanOrEqual(33); // (43 with strips and bands)
  });
  it("bridge between unlike faces", () => {
    const pts = [V(0, 2, 0), V(0, 4, 0), V(0, 4, 3), V(0, 2, 3), V(8, 0, -1), V(8, 5, -1), V(8, 5, 5), V(8, 0, 5)];
    expect(check("bridge", pts).length).toBeLessThanOrEqual(29);
  });
});
