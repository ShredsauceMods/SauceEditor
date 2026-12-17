import * as THREE from "three";
import { convexHull, outside, planeBasis, tolFor, centroidOf, type HFace } from "./hull";
import { cover2D, type Rect2 } from "./cover2d";

/**
 * Turn one convex cell (any convex shape) into boxes, which is all a Shredsauce level can hold.
 *
 * - Prisms (the same outline all the way through: ramps, roofs, wedges, plain boxes) are solved in
 *   2D: the outline is covered with rectangles and each one becomes a box running the full length.
 *   The end faces come out exact.
 * - Anything else (tapers, bridges between unlike faces) gets a shell: each visible face is covered
 *   with thin slabs lying flat in that face, plus a solid core box inside.
 *
 * Every box is checked so it never sticks out more than `eps`, except into places nobody sees:
 * the ground, neighbouring parts of the same shape, or other boxes it rests on (`allowed`).
 */

type V = THREE.Vector3;
export interface BoxOut { center: V; q: THREE.Quaternion; size: V }

export interface DecomposeOpts {
  eps: number;
  /** Extra places a box may poke into (ground, neighbouring cells, blocks it rests on). */
  allowed?: (p: V) => boolean;
  /** Faces that nobody can see (on the ground, against a neighbour); shells skip them. */
  hidden?: (f: HFace, pts: V[]) => boolean;
  minThickness?: number;
  maxShell?: number;
  /**
   * How far overlapping pieces are pulled back from a face they share with another piece, so two
   * faces never sit in the same spot (that flickers or shows dark stripes in the game). Default 2 cm.
   */
  recess?: number;
}

/** 27 sample points of a box: corners, edge middles, face middles, center. */
function samples(b: BoxOut): V[] {
  const out: V[] = [];
  const ax = new THREE.Vector3(1, 0, 0).applyQuaternion(b.q).multiplyScalar(b.size.x / 2);
  const ay = new THREE.Vector3(0, 1, 0).applyQuaternion(b.q).multiplyScalar(b.size.y / 2);
  const az = new THREE.Vector3(0, 0, 1).applyQuaternion(b.q).multiplyScalar(b.size.z / 2);
  for (const i of [-1, 0, 1]) for (const j of [-1, 0, 1]) for (const k of [-1, 0, 1]) {
    out.push(b.center.clone().addScaledVector(ax, i).addScaledVector(ay, j).addScaledVector(az, k));
  }
  return out;
}

export function boxCorners(b: BoxOut): V[] {
  return samples(b).filter((_, n) => { const i = Math.floor(n / 9), j = Math.floor(n / 3) % 3, k = n % 3; return i !== 1 && j !== 1 && k !== 1; });
}

function basisQuat(x: V, y: V, z: V): THREE.Quaternion {
  return new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(x, y, z));
}

/** Find an axis along which the shape is a prism: two opposite faces, every other face parallel to the axis. */
export function findPrism(faces: HFace[]): { end: HFace; other: HFace } | null {
  let best: { end: HFace; other: HFace; area: number } | null = null;
  for (const f of faces) {
    const g = faces.find((h) => h !== f && h.n.dot(f.n) < -1 + 1e-6);
    if (!g) continue;
    if (!faces.every((h) => h === f || h === g || Math.abs(h.n.dot(f.n)) < 1e-6)) continue;
    // Prefer the axis with the fewest outline corners (a box: any; a ramp: its triangle side).
    const score = -f.idx.length;
    if (!best || score > best.area) best = { end: f, other: g, area: score };
  }
  return best ? { end: best.end, other: best.other } : null;
}

export function decomposeCell(ptsIn: V[], opts: DecomposeOpts): BoxOut[] {
  const pts = ptsIn.map((p) => p.clone());
  const tol = tolFor(pts);
  const faces = convexHull(pts, tol);
  if (faces.length < 4) return [];
  const eps = opts.eps;
  const allowed = (p: V) => outside(faces, p) <= eps * 0.98 || (opts.allowed?.(p) ?? false);
  const boxOk = (b: BoxOut) => samples(b).every(allowed);

  const prism = findPrism(faces);
  if (prism) {
    const n = prism.end.n; // outward normal of the end face
    const L = prism.end.d + prism.other.d; // distance between the end planes
    const { t1, t2 } = planeBasis(n);
    const origin = n.clone().multiplyScalar(prism.end.d); // point on the end plane
    const poly = prism.end.idx.map((i) => [pts[i]!.dot(t1), pts[i]!.dot(t2)] as [number, number]);
    const recess = Math.min(opts.recess ?? 0.02, eps, L / 4);
    const toBox = (r: Rect2): BoxOut => {
      const x = t1.clone().multiplyScalar(r.ux).addScaledVector(t2, r.uy);
      const y = t1.clone().multiplyScalar(-r.uy).addScaledVector(t2, r.ux);
      const center = origin.clone().addScaledVector(t1, r.cx).addScaledVector(t2, r.cy).addScaledVector(n, -L / 2);
      // Bands overlap the strips on the two end faces: pull their ends back so only one face shows.
      return { center, q: basisQuat(x, y, n.clone()), size: new THREE.Vector3(r.w, r.h, r.band ? L - 2 * recess : L) };
    };
    // Prefer strips along an edge that rests on something hidden (the ground), else the longest.
    let dir: [number, number] | undefined;
    if (opts.hidden) {
      let bestLen = 0;
      const side = faces.filter((f) => f !== prism.end && f !== prism.other && opts.hidden!(f, pts));
      for (const f of side) {
        const along = new THREE.Vector3().crossVectors(f.n, n); // runs along the outline edge
        const l = f.idx.length ? Math.max(...f.idx.map((i) => Math.abs(pts[i]!.dot(along)))) : 0;
        if (l >= bestLen) { bestLen = l; dir = [along.dot(t1), along.dot(t2)]; }
      }
    }
    let rects = cover2D(poly, { eps, ok: (r) => boxOk(toBox(r)), dir });
    if (dir) {
      const free = cover2D(poly, { eps, ok: (r) => boxOk(toBox(r)) });
      if (free.length && free.length < rects.length) rects = free;
    }
    return rects.filter((r) => r.w > 1e-6 && r.h > 1e-6).map(toBox);
  }

  // Shell: thin slabs on each visible face, plus a core box inside.
  const out: BoxOut[] = [];
  const minT = opts.minThickness ?? 0.02;
  const size = new THREE.Box3().setFromPoints(pts).getSize(new THREE.Vector3());
  const maxT = Math.min(opts.maxShell ?? 1, Math.max(minT, Math.min(size.x, size.y, size.z) / 2));
  for (const f of faces) {
    if (opts.hidden?.(f, pts)) continue;
    const { t1, t2 } = planeBasis(f.n);
    const origin = f.n.clone().multiplyScalar(f.d);
    const poly = f.idx.map((i) => [pts[i]!.dot(t1), pts[i]!.dot(t2)] as [number, number]);
    const slab = (r: Rect2, t: number): BoxOut => {
      const x = t1.clone().multiplyScalar(r.ux).addScaledVector(t2, r.uy);
      const y = t1.clone().multiplyScalar(-r.uy).addScaledVector(t2, r.ux);
      const center = origin.clone().addScaledVector(t1, r.cx).addScaledVector(t2, r.cy).addScaledVector(f.n, -t / 2);
      return { center, q: basisQuat(x, y, f.n.clone()), size: new THREE.Vector3(r.w, r.h, t) };
    };
    const thickest = (r: Rect2): number => {
      if (boxOk(slab(r, maxT))) return maxT;
      if (!boxOk(slab(r, minT))) return 0;
      let good = minT, bad = maxT;
      for (let k = 0; k < 10; k++) { const m = (good + bad) / 2; if (boxOk(slab(r, m))) good = m; else bad = m; }
      return good;
    };
    const rects = cover2D(poly, { eps, ok: (r) => thickest(r) >= minT });
    const recess = Math.min(opts.recess ?? 0.02, eps);
    for (const r of rects) {
      if (!(r.w > 1e-6 && r.h > 1e-6)) continue;
      const t = thickest(r);
      if (!r.band || t <= recess * 2) { out.push(slab(r, t)); continue; }
      // a band overlapping strips on this face: sink it slightly below the face
      const b = slab(r, t - recess);
      b.center.addScaledVector(f.n, -recess);
      out.push(b);
    }
  }
  const core = coreBox(pts, faces, tol);
  if (core) out.push(core);
  return out;
}

/** A big box that fits inside the convex shape (fills it so it's solid to ride). */
export function coreBox(pts: V[], faces: HFace[], tol: number): BoxOut | null {
  const c = centroidOf(pts);
  // Orientation: the biggest face's frame.
  let big = faces[0]!, bigA = -1;
  for (const f of faces) {
    let a = 0;
    for (let k = 1; k + 1 < f.idx.length; k++) {
      a += new THREE.Vector3().subVectors(pts[f.idx[k]!]!, pts[f.idx[0]!]!).cross(new THREE.Vector3().subVectors(pts[f.idx[k + 1]!]!, pts[f.idx[0]!]!)).length();
    }
    if (a > bigA) { bigA = a; big = f; }
  }
  const { t1, t2 } = planeBasis(big.n);
  const q = basisQuat(t1, t2, big.n.clone());
  const ext = new THREE.Vector3();
  for (const p of pts) {
    const d = p.clone().sub(c);
    ext.x = Math.max(ext.x, Math.abs(d.dot(t1)));
    ext.y = Math.max(ext.y, Math.abs(d.dot(t2)));
    ext.z = Math.max(ext.z, Math.abs(d.dot(big.n)));
  }
  const fits = (s: V, center: V) => boxCorners({ center, q, size: s }).every((p) => outside(faces, p) <= tol * 10);
  let good = 0, bad = 2;
  for (let k = 0; k < 20; k++) { const m = (good + bad) / 2; if (fits(ext.clone().multiplyScalar(m), c)) good = m; else bad = m; }
  if (good < 0.05) return null;
  const s = ext.clone().multiplyScalar(good);
  // Then grow each axis on its own as far as it goes.
  for (const axis of ["x", "y", "z"] as const) {
    let g = s[axis], b = ext[axis] * 2;
    for (let k = 0; k < 16; k++) { const m = (g + b) / 2; const t = s.clone(); t[axis] = m; if (fits(t, c)) g = m; else b = m; }
    s[axis] = g;
  }
  return { center: c, q, size: s };
}
