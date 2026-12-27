import * as THREE from "three";
import { centroidOf, clipPoints, convexHull, outside, planeBasis, type HFace } from "./hull";
import type { BoxOut } from "./decompose";

/**
 * Works out which convex shape a group of boxes was made from, for shapes nobody remembers (made in
 * an older version, or on another computer).
 *
 * Every side of the original has boxes lying flat in it, so its planes are among the sides of the
 * boxes: the ones with (nearly) nothing in front of them. Cutting space along those planes gives the
 * shape back exactly, without the corners that stick out a little. Then it has to pass as that
 * shape: boxes all over its surface, and not hollow like a room.
 */

type V = THREE.Vector3;
/** Boxes may stick out this much (`eps` when they were made), and be pulled back this much. */
const OUT = 0.052, BACK = 0.021;

export function findShape(boxes: BoxOut[], corners: V[]): V[] | null {
  const sides: { n: V; d: number; area: number }[] = [];
  for (const b of boxes) for (let k = 0; k < 3; k++) for (const sign of [1, -1]) {
    const n = new THREE.Vector3().setComponent(k, sign).applyQuaternion(b.q), d = n.dot(b.center) + b.size.getComponent(k) / 2;
    const area = b.size.getComponent((k + 1) % 3) * b.size.getComponent((k + 2) % 3);
    // (sides pulled back a little belong to the plane in front of them)
    const same = sides.find((s) => s.n.dot(n) > 1 - 1e-6 && Math.abs(s.d - d) < BACK + 1e-3);
    if (same) { same.d = Math.max(same.d, d); same.area += area; } else sides.push({ n, d, area });
  }
  const outer = sides.filter((s) => corners.every((p) => s.n.dot(p) <= s.d + OUT)).sort((a, b) => b.area - a.area);
  if (outer.length < 4) return null;

  const bounds = new THREE.Box3().setFromPoints(corners), room = bounds.clone().expandByScalar(1);
  let pts: V[] = [];
  for (const x of [room.min.x, room.max.x]) for (const y of [room.min.y, room.max.y]) for (const z of [room.min.z, room.max.z]) pts.push(new THREE.Vector3(x, y, z));
  let faces = convexHull(pts);
  for (const s of outer) {
    // one that would only shave off a corner is the end of some small box, not a side of the shape
    if (Math.max(...pts.map((p) => s.n.dot(p))) - s.d <= OUT) continue;
    const cut = clipPoints(pts, faces, s.n, s.d);
    if (!cut) return null;
    pts = cut;
    faces = convexHull(pts);
    if (faces.length < 4) return null;
    pts = [...new Set(faces.flatMap((f) => f.idx))].map((i) => pts[i]!);
    faces = convexHull(pts);
  }
  if (pts.some((p) => bounds.distanceToPoint(p) > OUT * 4)) return null; // a side is missing
  return looksLike(boxes, pts, faces) ? pts : null;
}

function looksLike(boxes: BoxOut[], pts: V[], faces: HFace[]): boolean {
  const inv = boxes.map((b) => ({ b, q: b.q.clone().invert() })), l = new THREE.Vector3();
  const covered = (p: V, slack: number) => inv.some(({ b, q }) => {
    l.subVectors(p, b.center).applyQuaternion(q);
    return Math.abs(l.x) <= b.size.x / 2 + slack && Math.abs(l.y) <= b.size.y / 2 + slack && Math.abs(l.z) <= b.size.z / 2 + slack;
  });
  // a shape has a core box in the middle and is filled for a good part, a room is mostly empty
  const box = new THREE.Box3().setFromPoints(pts), size = box.getSize(new THREE.Vector3());
  let all = 0, full = 0;
  for (let i = 0; i < 14; i++) for (let j = 0; j < 14; j++) for (let k = 0; k < 14; k++) {
    const p = new THREE.Vector3((i + 0.5) / 14, (j + 0.5) / 14, (k + 0.5) / 14).multiply(size).add(box.min);
    if (outside(faces, p) > -0.01) continue;
    all++;
    if (covered(p, 1e-3)) full++;
  }
  const filled = all ? full / all : 0;
  if (filled < 0.2 || !covered(centroidOf(pts), 0)) return false;
  return faces.every((f) => {
    const { t1, t2 } = planeBasis(f.n), P = f.idx.map((i) => [pts[i]!.dot(t1), pts[i]!.dot(t2)] as const);
    const xs = P.map((p) => p[0]), ys = P.map((p) => p[1]), x0 = Math.min(...xs), y0 = Math.min(...ys), w = Math.max(...xs) - x0, h = Math.max(...ys) - y0;
    let n = 0, open = 0;
    for (let i = 0; i < 24; i++) for (let j = 0; j < 24; j++) {
      const x = x0 + (w * (i + 0.5)) / 24, y = y0 + (h * (j + 0.5)) / 24;
      const deep = Math.min(...P.map((a, k) => { const b = P[(k + 1) % P.length]!; return ((b[0] - a[0]) * (y - a[1]) - (b[1] - a[1]) * (x - a[0])) / (Math.hypot(b[0] - a[0], b[1] - a[1]) || 1); }));
      if (deep < OUT) continue;
      n++;
      if (!covered(t1.clone().multiplyScalar(x).addScaledVector(t2, y).addScaledVector(f.n, f.d), BACK + 1e-3)) open++;
    }
    // the side it rests on is left out when it was in the ground
    return open <= n * 0.01 || (f.n.y < -0.7 && filled > 0.6);
  });
}
