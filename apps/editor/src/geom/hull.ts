import * as THREE from "three";
import { ConvexHull } from "three/examples/jsm/math/ConvexHull.js";

/**
 * Small, exact-ish convex geometry helpers for edit mode.
 * Shapes here are convex cells made of a handful of points, so clarity beats speed.
 */

type V = THREE.Vector3;

/** A planar face of a convex hull: outward normal n, plane n·x = d, point indices in CCW order around n. */
export interface HFace { n: V; d: number; idx: number[] }

const _a = new THREE.Vector3(), _b = new THREE.Vector3();

export function tolFor(pts: V[]): number {
  const box = new THREE.Box3().setFromPoints(pts);
  const size = box.getSize(_a).length();
  // far from the origin, saved (32-bit) coordinates carry more rounding: allow for it
  const far = Math.max(Math.abs(box.min.x), Math.abs(box.min.y), Math.abs(box.min.z), Math.abs(box.max.x), Math.abs(box.max.y), Math.abs(box.max.z));
  return Math.max(1e-6, size * 2e-6, far * 4e-7);
}

/** Indices of the points that are corners of the convex hull (fast pre-pass for big point sets). */
export function extremePoints(pts: V[]): number[] {
  if (pts.length <= 24) return pts.map((_, i) => i);
  try {
    const h = new ConvexHull().setFromPoints(pts);
    const index = new Map(pts.map((p, i) => [p, i] as const));
    const keep = new Set<number>();
    for (const f of h.faces) {
      let e = f.edge;
      do {
        const i = index.get(e.head().point);
        if (i !== undefined) keep.add(i);
        e = e.next;
      } while (e !== f.edge);
    }
    return keep.size >= 4 ? [...keep] : pts.map((_, i) => i);
  } catch {
    return pts.map((_, i) => i);
  }
}

/**
 * Convex hull as planar faces (coplanar triangles merged). Brute force over point triples, which is
 * robust with coplanar points and fine for the small point sets edit mode uses. Returns [] for
 * flat or degenerate input.
 */
export function convexHull(pts: V[], tol = tolFor(pts)): HFace[] {
  const cand = extremePoints(pts);
  const faces: HFace[] = [];
  const n = new THREE.Vector3();
  const m = cand.length;
  for (let i = 0; i < m; i++) {
    for (let j = i + 1; j < m; j++) {
      for (let k = j + 1; k < m; k++) {
        const pi = pts[cand[i]!]!, pj = pts[cand[j]!]!, pk = pts[cand[k]!]!;
        n.crossVectors(_a.subVectors(pj, pi), _b.subVectors(pk, pi));
        const len = n.length();
        if (len < tol * 1e-3 + 1e-12) continue;
        n.multiplyScalar(1 / len);
        let d = n.dot(pi);
        let max = -Infinity, min = Infinity;
        for (const c of cand) { const s = n.dot(pts[c]!) - d; if (s > max) max = s; if (s < min) min = s; }
        let nn: V;
        if (max <= tol) nn = n.clone();
        else if (min >= -tol) { nn = n.clone().negate(); d = -d; }
        else continue;
        if (faces.some((f) => f.n.dot(nn) > 1 - 1e-7 && Math.abs(f.d - d) < tol * 4)) continue;
        // Recompute a better plane from all points on it later; collect points now.
        const on: number[] = [];
        for (const c of cand) if (Math.abs(nn.dot(pts[c]!) - d) <= tol * 4) on.push(c);
        faces.push({ n: nn, d, idx: on });
      }
    }
  }
  // Order each face's points CCW around its normal and drop points in the middle of edges.
  for (const f of faces) f.idx = orderFace(pts, f.idx, f.n, tol);
  const out = faces.filter((f) => f.idx.length >= 3);
  // Nearly flat neighbours can confuse the tests above and leave a gap. Then build it the sturdy way.
  return out.length < 4 || isClosed(out) ? out : sturdyHull(pts, tol) ?? out;
}

/** Does every edge have exactly one face on each side? */
export function isClosed(faces: HFace[]): boolean {
  const seen = new Set<string>();
  for (const f of faces) for (let k = 0; k < f.idx.length; k++) {
    const e = `${f.idx[k]},${f.idx[(k + 1) % f.idx.length]}`;
    if (seen.has(e)) return false;
    seen.add(e);
  }
  for (const e of seen) { const [a, b] = e.split(","); if (!seen.has(`${b},${a}`)) return false; }
  return true;
}

/** Hull from triangles that are only merged across a shared edge, so it can't come apart. */
function sturdyHull(pts: V[], tol: number): HFace[] | null {
  try {
    const h = new ConvexHull(); h.tolerance = tol; h.setFromPoints(pts);
    const index = new Map(pts.map((p, i) => [p, i] as const));
    let faces: HFace[] = h.faces.map((f) => {
      const idx: number[] = []; let e = f.edge;
      do { idx.push(index.get(e.tail()!.point)!); e = e.next; } while (e !== f.edge);
      return { n: f.normal.clone(), d: f.constant, idx };
    });
    for (let again = true; again;) {
      again = false;
      merging: for (let i = 0; i < faces.length; i++) for (let j = i + 1; j < faces.length; j++) {
        const a = faces[i]!, b = faces[j]!, k = a.idx.findIndex((x, q) => { const m = b.idx.indexOf(a.idx[(q + 1) % a.idx.length]!); return m >= 0 && b.idx[(m + 1) % b.idx.length] === x; });
        if (k < 0) continue;
        const big = a.idx.length >= b.idx.length ? a : b, small = big === a ? b : a;
        if (!small.idx.every((q) => Math.abs(big.n.dot(pts[q]!) - big.d) <= tol * 4)) continue;
        const u = a.idx[k]!, v = a.idx[(k + 1) % a.idx.length]!, from = (l: number[], x: number) => { const m = l.indexOf(x); return [...l.slice(m), ...l.slice(0, m)]; };
        const loop = [...from(a.idx, v), ...from(b.idx, u).slice(1, -1)]; // around a from v to u, then around b back to v
        if (new Set(loop).size !== loop.length) continue;
        faces[i] = { n: big.n, d: big.d, idx: loop }; faces.splice(j, 1); again = true; break merging;
      }
    }
    return faces.length >= 4 && isClosed(faces) ? faces : null;
  } catch { return null; }
}

/** 2D convex hull (CCW around n) of points on a plane, as indices. */
export function orderFace(pts: V[], idx: number[], n: V, tol = 1e-6): number[] {
  const { t1, t2 } = planeBasis(n);
  const p2 = idx.map((i) => ({ i, x: pts[i]!.dot(t1), y: pts[i]!.dot(t2) }));
  p2.sort((a, b) => a.x - b.x || a.y - b.y);
  const cross = (o: typeof p2[0], a: typeof p2[0], b: typeof p2[0]) => (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
  const eps = tol * tol * 4;
  const lower: typeof p2 = [];
  for (const p of p2) {
    while (lower.length >= 2 && cross(lower[lower.length - 2]!, lower[lower.length - 1]!, p) <= eps) lower.pop();
    lower.push(p);
  }
  const upper: typeof p2 = [];
  for (let k = p2.length - 1; k >= 0; k--) {
    const p = p2[k]!;
    while (upper.length >= 2 && cross(upper[upper.length - 2]!, upper[upper.length - 1]!, p) <= eps) upper.pop();
    upper.push(p);
  }
  const ring = lower.slice(0, -1).concat(upper.slice(0, -1));
  // remove near-duplicates
  const out: number[] = [];
  for (const p of ring) {
    const last = out.length ? pts[out[out.length - 1]!]! : null;
    if (last && last.distanceTo(pts[p.i]!) <= tol) continue;
    out.push(p.i);
  }
  if (out.length > 1 && pts[out[0]!]!.distanceTo(pts[out[out.length - 1]!]!) <= tol) out.pop();
  return out;
}

/** Two unit vectors spanning the plane with normal n, with t1 × t2 = n. */
export function planeBasis(n: V): { t1: V; t2: V } {
  const ref = Math.abs(n.y) < 0.9 ? new THREE.Vector3(0, 1, 0) : new THREE.Vector3(1, 0, 0);
  const t1 = new THREE.Vector3().crossVectors(ref, n).normalize();
  const t2 = new THREE.Vector3().crossVectors(n, t1).normalize();
  return { t1, t2 };
}

/** Unique edges (index pairs) of a hull. */
export function hullEdges(faces: HFace[]): [number, number][] {
  const seen = new Set<string>();
  const out: [number, number][] = [];
  for (const f of faces) {
    for (let k = 0; k < f.idx.length; k++) {
      const a = f.idx[k]!, b = f.idx[(k + 1) % f.idx.length]!;
      const key = a < b ? `${a},${b}` : `${b},${a}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(a < b ? [a, b] : [b, a]);
    }
  }
  return out;
}

/** Signed distance of p outside the convex shape (max over face planes; ≤ 0 inside). */
export function outside(faces: HFace[], p: V): number {
  let m = -Infinity;
  for (const f of faces) { const s = f.n.dot(p) - f.d; if (s > m) m = s; }
  return m;
}

/**
 * Clip a convex point set (with its hull) to the half-space n·x ≤ d. Returns the new corner points
 * (old points kept + edge crossings), or null if nothing is left.
 */
export function clipPoints(pts: V[], faces: HFace[], n: V, d: number, tol = tolFor(pts)): V[] | null {
  const s = pts.map((p) => n.dot(p) - d);
  const out: V[] = [];
  pts.forEach((p, i) => { if (s[i]! <= tol) out.push(p.clone()); });
  for (const [a, b] of hullEdges(faces)) {
    const sa = s[a]!, sb = s[b]!;
    if ((sa < -tol && sb > tol) || (sa > tol && sb < -tol)) {
      const t = sa / (sa - sb);
      out.push(pts[a]!.clone().lerp(pts[b]!, t));
    }
  }
  return out.length >= 4 ? out : null;
}

export function volumeOf(pts: V[], faces: HFace[]): number {
  if (!faces.length) return 0;
  const c = centroidOf(pts);
  let v = 0;
  for (const f of faces) {
    const p0 = pts[f.idx[0]!]!;
    for (let k = 1; k + 1 < f.idx.length; k++) {
      const p1 = pts[f.idx[k]!]!, p2 = pts[f.idx[k + 1]!]!;
      v += Math.abs(_a.subVectors(p1, p0).cross(_b.subVectors(p2, p0)).dot(new THREE.Vector3().subVectors(p0, c))) / 6;
    }
  }
  return v;
}

export function centroidOf(pts: V[]): V {
  const c = new THREE.Vector3();
  for (const p of pts) c.add(p);
  return c.multiplyScalar(1 / Math.max(1, pts.length));
}

export function polyCentroid(pts: V[], idx: number[]): V {
  const c = new THREE.Vector3();
  for (const i of idx) c.add(pts[i]!);
  return c.multiplyScalar(1 / idx.length);
}

/** Is point p (on the face's plane) inside the face polygon, with tolerance? */
export function pointInFace(pts: V[], f: HFace, p: V, tol: number): boolean {
  for (let k = 0; k < f.idx.length; k++) {
    const a = pts[f.idx[k]!]!, b = pts[f.idx[(k + 1) % f.idx.length]!]!;
    const e = _a.subVectors(b, a);
    const inward = _b.crossVectors(f.n, e).normalize();
    if (inward.dot(new THREE.Vector3().subVectors(p, a)) < -tol) return false;
  }
  return true;
}

/**
 * Remove tiny facets from a convex shape: any face that could be dropped while the shape grows by
 * at most `tol` is dropped (the shape becomes the intersection of the remaining face planes).
 * Undoes the 2 cm pull-backs and similar slivers when blocks are turned back into an editable shape.
 */
