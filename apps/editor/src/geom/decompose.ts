import * as THREE from "three";
import { convexHull, orderFace, outside, planeBasis, tolFor, centroidOf, type HFace } from "./hull";
import { clipPoly, coverPolygon, cutOut, polyArea, rectCorners, sidesOf, type Limit, type P, type Rect2 } from "./cover";

/**
 * Turn one convex cell (any convex shape) into boxes, which is all a Shredsauce level can hold.
 *
 * - Prisms (the same outline all the way through: ramps, roofs, wedges, plain boxes) are solved in
 *   2D: the outline is covered with rectangles and each one becomes a box running the full length.
 *   The end faces come out exact.
 * - Anything else (tapers, bridges between unlike faces) gets a shell: each visible face is covered
 *   with boxes lying flat in that face, as thick as they fit, plus a solid core box inside.
 *
 * Sides that are flat give or take a few millimeters count as flat, so a corner that's off by a hair
 * doesn't double the number of boxes.
 *
 * cover.ts finds the fewest rectangles for each. Their corners may stick out up to `eps` right next to
 * a corner of the shape, and up to `LIP` elsewhere (a step that small can't be felt). Boxes may
 * go further only where nobody sees it: into the ground, neighbouring parts of the same shape, or
 * other boxes it rests on (`allowed`).
 */

type V = THREE.Vector3;
/** How far a corner may stick out in the middle of a side. */
const LIP = 0.01;
/** How far a side may be from flat and still count as flat. */
const FLAT = 0.008;
export interface BoxOut { center: V; q: THREE.Quaternion; size: V }

export interface DecomposeOpts {
  eps: number;
  /** Extra places a box may poke into (ground, neighbouring cells, blocks it rests on). */
  allowed?: (p: V) => boolean;
  /** Faces that nobody can see (on the ground, against a neighbour); shells skip them. */
  hidden?: (f: HFace, pts: V[]) => boolean;
  minThickness?: number;
  /**
   * How far overlapping pieces are pulled back from a face they share with another piece, so two
   * faces never sit in the same spot (that flickers or shows dark stripes in the game). Default 2 cm.
   */
  recess?: number;
}

/** Points all over the outside of a box, close together on small ones. */
function surface(b: BoxOut): V[] {
  const n = b.size.toArray().map((s) => Math.max(2, Math.min(24, Math.ceil(s * 8))));
  const out: V[] = [];
  for (let i = 0; i <= n[0]!; i++) for (let j = 0; j <= n[1]!; j++) for (let k = 0; k <= n[2]!; k++) {
    if (i % n[0]! && j % n[1]! && k % n[2]!) continue;
    out.push(new THREE.Vector3((i / n[0]! - 0.5) * b.size.x, (j / n[1]! - 0.5) * b.size.y, (k / n[2]! - 0.5) * b.size.z).applyQuaternion(b.q).add(b.center));
  }
  return out;
}

function boxCorners(b: BoxOut): V[] {
  const out: V[] = [];
  for (const i of [-1, 1]) for (const j of [-1, 1]) for (const k of [-1, 1]) out.push(new THREE.Vector3(i * b.size.x / 2, j * b.size.y / 2, k * b.size.z / 2).applyQuaternion(b.q).add(b.center));
  return out;
}

/** Points close together along the 12 edges of a box: wherever it leaves a hidden place, an edge does so first. */
function edges(b: BoxOut): V[] {
  const c = boxCorners(b), out: V[] = [];
  for (let i = 0; i < 8; i++) for (const bit of [1, 2, 4]) {
    if (i & bit) continue;
    const from = c[i]!, to = c[i | bit]!, n = Math.min(400, Math.ceil(from.distanceTo(to) / 0.02));
    for (let k = 0; k <= n; k++) out.push(from.clone().lerp(to, k / n));
  }
  return out;
}

function basisQuat(x: V, y: V, z: V): THREE.Quaternion {
  return new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(x, y, z));
}

/** Box under rectangle r of a face plane (origin on it, t1/t2 spanning it, normal n), its middle `depth` / 2 below the face. */
function boxUnder(r: Rect2, origin: V, t1: V, t2: V, n: V, depth: number, thickness = depth): BoxOut {
  const x = t1.clone().multiplyScalar(r.ux).addScaledVector(t2, r.uy);
  const y = t1.clone().multiplyScalar(-r.uy).addScaledVector(t2, r.ux);
  const center = origin.clone().addScaledVector(t1, r.cx).addScaledVector(t2, r.cy).addScaledVector(n, -depth / 2);
  return { center, q: basisQuat(x, y, n.clone()), size: new THREE.Vector3(r.w, r.h, thickness) };
}

/** The side of face plane (origin, t1, t2) where a box doesn't cross face g. */
function limitOf(g: HFace, origin: V, t1: V, t2: V, slack: number): Limit {
  return { n: [g.n.dot(t1), g.n.dot(t2)], c: g.d - g.n.dot(origin), slack, lip: LIP };
}
/** The side of box b that lies in face f (or up to `below` under it), if it has one: the rectangle it covers, its axis and its height. */
function footprint(b: BoxOut, f: HFace, t1: V, t2: V, below = 0.021): { r: Rect2; k: number; top: number }[] {
  const ax = [0, 1, 2].map((k) => new THREE.Vector3().setComponent(k, 1).applyQuaternion(b.q));
  const k = ax.findIndex((a) => Math.abs(a.dot(f.n)) > 1 - 1e-6);
  if (k < 0) return [];
  const top = b.center.dot(f.n) + b.size.getComponent(k) / 2;
  if (Math.abs(top - f.d) > below) return [];
  // (on a big box even a tiny angle adds up: then it lies in the side next to this one)
  const u = ax[(k + 1) % 3]!, v = ax[(k + 2) % 3]!;
  if ((Math.abs(u.dot(f.n)) * b.size.getComponent((k + 1) % 3) + Math.abs(v.dot(f.n)) * b.size.getComponent((k + 2) % 3)) / 2 > FLAT / 2) return [];
  const r = { cx: b.center.dot(t1), cy: b.center.dot(t2), ux: u.dot(t1), uy: u.dot(t2), w: b.size.getComponent((k + 1) % 3), h: b.size.getComponent((k + 2) % 3) };
  return [{ r, k, top }];
}
/**
 * Two boxes with a side in the same spot of the surface flicker in the game. Where that happens, pull
 * the smaller one's side back by a few millimeters, unless a higher one hides it anyway. The biggest
 * one stays where it is, so most of a side is one smooth piece.
 */
export function separate(boxes: BoxOut[], faces: HFace[], recess = 0.02): BoxOut[] {
  const step = Math.min(0.004, recess / 4);
  const out = boxes.map((b): BoxOut => ({ center: b.center.clone(), q: b.q, size: b.size.clone() }));
  // (neighbouring parts can have sides on the same plane: that's one side here)
  const planes = faces.filter((f, i) => !faces.slice(0, i).some((g) => g.n.dot(f.n) > 1 - 1e-6 && Math.abs(g.d - f.d) < 1e-3));
  for (const f of planes) {
    const { t1, t2 } = planeBasis(f.n);
    // (what was pulled back before goes last, so doing this twice changes little)
    const sides = boxes.flatMap((b, i) => footprint(b, f, t1, t2, recess + 1e-3).map((s) => ({ ...s, i, level: Math.round((f.d - s.top) / step) }))).sort((a, b) => a.level - b.level || b.r.w * b.r.h - a.r.w * a.r.h);
    const placed: { r: Rect2; top: number }[] = [];
    for (const { r, i, k, top } of sides) {
      const b = out[i]!, thick = b.size.getComponent(k);
      let back = 0, least = Infinity;
      for (let d = 0; least > 0 && f.d - top + d < recess + 1e-3; d += step) {
        const seen = clash(r, top - d, placed, step * 0.6);
        if (seen < least) { least = seen; back = d; }
      }
      placed.push({ r, top: top - back });
      const left = Math.max(thick - back, Math.min(thick, 0.02)); // (a thin one moves down instead)
      b.size.setComponent(k, left);
      b.center.addScaledVector(f.n, (thick - left) / 2 - back);
    }
  }
  return out;
}
/** How much of a side at this height would be seen in the same spot as another one. */
function clash(r: Rect2, top: number, placed: { r: Rect2; top: number }[], close: number): number {
  const higher = placed.filter((o) => o.top > top + close);
  let area = 0;
  for (const o of placed) {
    if (Math.abs(o.top - top) > close) continue;
    const both = sidesOf(o.r).reduce((poly, [n, c]) => clipPoly(poly, n, c), rectCorners(r));
    if (both.length < 3 || polyArea(both) < 1e-6) continue;
    area += higher.reduce((pieces, h) => (pieces.length ? cutOut(pieces, h.r, 1e-3) : pieces), [both]).reduce((t, p) => t + polyArea(p), 0);
  }
  return area;
}

/**
 * Sides that are almost one flat side (moving a corner by a hair folds a side in two) become one, as
 * long as nothing moves by more than `give`. Otherwise a fold nobody can feel doubles the boxes.
 */
function joinFlat(faces: HFace[], pts: V[], give: number): HFace[] {
  const out: HFace[] = [];
  let left = bySize(faces, pts);
  while (left.length) {
    const f = left[0]!, near = (i: number) => f.n.dot(pts[i]!) > f.d - give;
    out.push({ ...f, idx: orderFace(pts, pts.map((_, i) => i).filter(near), f.n) });
    left = left.filter((g) => g !== f && !(g.n.dot(f.n) > 0.9 && g.idx.every(near)));
  }
  return out;
}
/** The outline of a face, on its own plane. */
function outline(f: HFace, pts: V[]): P[] {
  const { t1, t2 } = planeBasis(f.n);
  return f.idx.map((i) => [pts[i]!.dot(t1), pts[i]!.dot(t2)] as P);
}
/** Faces from big to small. */
function bySize(faces: HFace[], pts: V[]): HFace[] {
  return faces.map((f) => ({ f, area: Math.abs(polyArea(outline(f, pts))) })).sort((a, b) => b.area - a.area).map((x) => x.f);
}

/** Find an axis along which the shape is a prism, give or take `give`: two opposite faces, every other face parallel to the axis. */
function findPrism(faces: HFace[], pts: V[], give: number): { end: HFace; length: number } | null {
  let best: { end: HFace; length: number } | null = null;
  for (const f of faces) {
    const low = Math.min(...pts.map((p) => f.n.dot(p))), length = f.d - low;
    const other = faces.find((g) => g !== f && g.n.dot(f.n) < -0.9 && g.idx.every((i) => f.n.dot(pts[i]!) < low + give));
    if (!other || !faces.every((h) => h === f || h === other || Math.abs(h.n.dot(f.n)) * length < give)) continue;
    // Prefer the axis with the fewest outline corners (a box: any; a ramp: its triangle side).
    if (!best || f.idx.length < best.end.idx.length) best = { end: f, length };
  }
  return best;
}

export function decomposeCell(ptsIn: V[], opts: DecomposeOpts): BoxOut[] {
  const pts = ptsIn.map((p) => p.clone());
  const tol = tolFor(pts);
  const hull = convexHull(pts, tol);
  if (hull.length < 4) return [];
  const eps = opts.eps;
  const size = new THREE.Box3().setFromPoints(pts).getSize(new THREE.Vector3()).length();
  const thin = Math.min(...hull.map((f) => f.d - Math.min(...pts.map((p) => f.n.dot(p)))));
  const give = Math.min(FLAT, eps / 4, size / 100, thin / 4); // (small shapes have small folds)
  const faces = joinFlat(hull, pts, give);
  const allowed = (p: V) => outside(faces, p) <= eps * 0.98 || (opts.allowed?.(p) ?? false);
  const boxOk = (b: BoxOut, quick = false) => boxCorners(b).every((p) => outside(faces, p) <= eps * 0.98) || (opts.allowed ? (quick ? boxCorners(b) : [...edges(b), ...surface(b)]).every(allowed) : false);
  const reach = size / 2;
  /** How far boxes may go past a face that nobody sees, where there's most room. */
  const past = (f: HFace): number => {
    if (!opts.allowed || !opts.hidden?.(f, pts)) return 0;
    const c = centroidOf(f.idx.map((i) => pts[i]!)), probes = [c, ...f.idx.map((i) => pts[i]!.clone().lerp(c, 0.02))];
    return Math.max(...probes.map((p) => { let far = 0; for (let d = eps; d < reach && opts.allowed!(p.clone().addScaledVector(f.n, d)); d *= 1.4) far = d; return far; }));
  };

  const recess = Math.min(opts.recess ?? 0.02, eps);
  const prism = findPrism(faces, pts, give);
  if (prism) {
    const { end, length: L } = prism, n = end.n; // outward normal of the end face
    const { t1, t2 } = planeBasis(n);
    const origin = n.clone().multiplyScalar(end.d); // point on the end plane
    const poly = outline(end, pts);
    const toBox = (r: Rect2) => boxUnder(r, origin, t1, t2, n, L);
    // (a side that leans a hair is a hair further in or out at the other end)
    const limits = faces.filter((f) => Math.abs(f.n.dot(n)) < 0.5).map((f): Limit => ({ ...limitOf(f, origin, t1, t2, eps * 0.97 - Math.abs(f.n.dot(n)) * L), far: past(f) }));
    const rects = coverPolygon(poly, { limits, open: eps * 0.5, ok: (r, quick) => boxOk(toBox(r), quick), tries: 3000 });
    return separate(rects.map(toBox), faces, recess);
  }

  // Every visible face is covered with slabs lying flat in it, plus a core box inside.
  const out: BoxOut[] = [];
  const minT = opts.minThickness ?? 0.02;
  /** How thick the shape is under a point of face f. */
  const depth = (f: HFace, p: V) => Math.min(...faces.map((g) => { const down = -g.n.dot(f.n); return down > 1e-6 ? (g.d - g.n.dot(p)) / down : Infinity; }));
  for (const f of bySize(faces, pts)) {
    if (opts.hidden?.(f, pts)) continue;
    const { t1, t2 } = planeBasis(f.n);
    const origin = f.n.clone().multiplyScalar(f.d);
    const poly = outline(f, pts);
    const slab = (r: Rect2, t: number) => boxUnder(r, origin, t1, t2, f.n, t);
    // the slab's lower side has to stay inside too (even when it moves down to not flicker), so sharp
    // edges push the limits in a little
    const limits = faces.filter((g) => g !== f && g.n.dot(f.n) > -1 + 1e-6).map((g) => {
      const l = limitOf(g, origin, t1, t2, eps * 0.97), lean = Math.max(0, -g.n.dot(f.n)) * (minT + recess);
      return { ...l, slack: l.slack - lean, far: past(g) };
    });
    // boxes made for other faces may already lie flat in this one
    const done = out.flatMap((b) => footprint(b, f, t1, t2).map((s) => s.r));
    const rects = coverPolygon(poly, { limits, open: eps * 0.5, ok: (r, quick) => boxOk(slab(r, minT), quick), done });
    for (const r of rects) {
      // As thick as it fits, but its far side has to stay inside: near sharp edges that makes it flat.
      const fine = (p: V, more: number) => outside(faces, p) <= more || p.dot(f.n) > f.d - 1e-6 || (opts.allowed?.(p) ?? false);
      const inside = (t: number) => {
        const b = slab(r, t), c = boxCorners(b);
        if (!c.every((p) => fine(p, 1e-3))) return false;
        // with a corner in a hidden place, the way there has to be hidden too
        return !opts.allowed || c.every((p) => outside(faces, p) <= eps * 0.98) || edges(b).every((p) => fine(p, eps * 0.98));
      };
      const maxT = Math.max(minT, depth(f, boxUnder(r, origin, t1, t2, f.n, 0).center));
      let good = minT, bad = maxT;
      if (inside(maxT)) good = maxT;
      else for (let k = 0; k < 14; k++) { const m = (good + bad) / 2; if (inside(m)) good = m; else bad = m; }
      out.push(slab(r, good));
    }
  }
  const core = coreBox(pts, faces, tol);
  if (core && !filled(core, out)) out.push(core);
  return separate(out, faces, recess);
}

/** Whether the others already fill this box (looking at a grid of points in it). */
function filled(b: BoxOut, others: BoxOut[]): boolean {
  const back = others.map((o) => o.q.clone().invert()), n = 12, l = new THREE.Vector3();
  const taken = (p: V) => others.some((o, i) => { l.subVectors(p, o.center).applyQuaternion(back[i]!); return Math.abs(l.x) <= o.size.x / 2 && Math.abs(l.y) <= o.size.y / 2 && Math.abs(l.z) <= o.size.z / 2; });
  for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) for (let k = 0; k < n; k++) {
    const p = new THREE.Vector3(((i + 0.5) / n - 0.5) * b.size.x, ((j + 0.5) / n - 0.5) * b.size.y, ((k + 0.5) / n - 0.5) * b.size.z).applyQuaternion(b.q).add(b.center);
    if (!taken(p)) return false;
  }
  return true;
}

/** A big box that fits inside the convex shape (fills it so it's solid to ride). */
function coreBox(pts: V[], faces: HFace[], tol: number): BoxOut | null {
  const c = centroidOf(pts);
  // Orientation: the biggest face's frame.
  const big = bySize(faces, pts)[0]!;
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
