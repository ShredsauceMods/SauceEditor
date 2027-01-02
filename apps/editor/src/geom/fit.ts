import * as THREE from "three";
import { convexHull, clipPoints, hullEdges, planeBasis, type HFace } from "./hull";
import type { BoxOut } from "./decompose";
type V = THREE.Vector3;
export interface FitCell { pts: V[]; hull: HFace[]; faces: HFace[]; notches: V[][]; solve: boolean; style: number }
export interface FitOpts { eps: number; groundAt?: (x: number, z: number) => number | null; statics: BoxOut[]; poolMs?: number; budgetMs?: number; minT?: number; poke?: number; gap?: number; edge?: number; seed?: number; flat?: number }
interface Face { /** Spots no block can cover. */ lost: V[]; gaps: number[]; n: V; d: number; cell: number; style: number; poly: V[]; dots: number[] }
interface Box { f: number; ax: Float64Array; lo: Float64Array; hi: Float64Array; bits: Uint32Array; gain: number; thin: number }
const planesOf = (b: BoxOut, grow: number): number[] => {
  const out: number[] = [];
  for (let k = 0; k < 3; k++) { const a = new THREE.Vector3().setComponent(k, 1).applyQuaternion(b.q), h = b.size.getComponent(k) / 2 + grow, c = a.dot(b.center); out.push(a.x, a.y, a.z, c + h, -a.x, -a.y, -a.z, h - c); }
  return out;
};
/** Can somebody ride on a side that faces this way? There even a few millimeters throw you off. */
export const rideable = (n: V): boolean => n.y > 0.7;
/** Steep ones count when they're rectangles, like a quarter pipe's: exact blocks cost nothing extra there. */
export const ridden = (n: V, p: V[]): boolean => rideable(n) || (n.y > 0.05 && p.length === 4 && p.every((a, k) => { const u = p[(k + 1) % 4]!.clone().sub(a).normalize(), v = p[(k + 3) % 4]!.clone().sub(a).normalize(); return Math.abs(u.dot(v)) < 0.002; }));
/** How far a block may stand out of a surface people ride on, and how wide a joint across it may be. */
const FLUSH = 0.0005, JOINT = 0.002;
/** This close to the open side of a surface nobody rides. */
export const SIDE = 0.08;
function grown(c: FitCell, g: number): number[] {
  const out: number[] = [];
  for (const f of c.hull) out.push(f.n.x, f.n.y, f.n.z, f.d + (ridden(f.n, f.idx.map((i) => c.pts[i]!)) ? FLUSH : g));
  const add = (n: V, at: V) => { const l = n.length(); if (l < 1e-6) return; n.multiplyScalar(1 / l); out.push(n.x, n.y, n.z, n.dot(at) + g); };
  for (let i = 0; i < c.hull.length; i++) for (let j = i + 1; j < c.hull.length; j++) {
    const a = c.hull[i]!, b = c.hull[j]!; if (a.n.dot(b.n) > 0.3) continue;
    const sh = a.idx.filter((k) => b.idx.includes(k)); if (sh.length === 2) add(a.n.clone().add(b.n), c.pts[sh[0]!]!);
  }
  const byV = new Map<number, V>();
  for (const f of c.hull) for (const i of f.idx) byV.set(i, (byV.get(i) ?? new THREE.Vector3()).add(f.n));
  for (const [i, n] of byV) if (n.length() < 1.2) add(n, c.pts[i]!);
  return out;
}
const inside = (R: Float64Array, x: number, y: number, z: number, s: number) => { for (let i = 0; i < R.length; i += 4) if (R[i]! * x + R[i + 1]! * y + R[i + 2]! * z > R[i + 3]! + s) return false; return true; };

export function fitBoxes(cells: FitCell[], o: FitOpts): { box: BoxOut; style: number }[] {
  const T0 = performance.now();
  const eps = o.eps, poke = o.poke ?? eps * 0.9, gap = o.gap ?? eps * 0.2, edgeIn = o.edge ?? gap * 0.6, minT = o.minT ?? 0.02;
  let sd = o.seed ?? 1; const rnd = () => ((sd = (sd * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
  const all = new THREE.Box3(); cells.forEach((c) => c.solve && c.pts.forEach((p) => all.expandByPoint(p)));
  const diag = all.getSize(new THREE.Vector3()).length() * 1.1;
  // the ground: one flat plane where the slope is flat, else looked up point by point
  let G: Float64Array | null = null, below: Float64Array | null = null; const groundPts = !!o.groundAt;
  if (o.groundAt) {
    // blocks may hide under a flat plane that is below the snow everywhere around the shape
    const x0 = all.min.x - 0.5, x1 = all.max.x + 0.5, z0 = all.min.z - 0.5, z1 = all.max.z + 0.5, m = Math.min(40, Math.max(8, Math.ceil(Math.max(x1 - x0, z1 - z0) / 0.5)));
    const a = o.groundAt(x0, z0), b = o.groundAt(x1, z0), c = o.groundAt(x0, z1);
    if (a != null && b != null && c != null) {
      const gx = (b - a) / (x1 - x0), gz = (c - a) / (z1 - z0); let lo = 0, hi = 0, whole = true;
      for (let i = 0; i <= m && whole; i++) for (let j = 0; j <= m; j++) { const x = x0 + ((x1 - x0) * i) / m, z = z0 + ((z1 - z0) * j) / m, h = o.groundAt(x, z); if (h == null) { whole = false; break; } const e = h - (a + gx * (x - x0) + gz * (z - z0)); lo = Math.min(lo, e); hi = Math.max(hi, e); }
      if (whole) {
        const flat = hi - lo <= 0.01, l = Math.hypot(gx, 1, gz), d = (a - gx * x0 - gz * z0) / l;
        if (flat) G = new Float64Array([-gx / l, 1 / l, -gz / l, d]);
        below = new Float64Array([-gx / l, 1 / l, -gz / l, flat ? d + 0.002 : d + (lo * 1.15 - 0.01) / l, 1, 0, 0, x1, -1, 0, 0, -x0, 0, 0, 1, z1, 0, 0, -1, -z0]);
      }
    }
  }
  const under = (x: number, y: number, z: number, s: number) => { if (G) return G[0]! * x + G[1]! * y + G[2]! * z <= G[3]! + s; if (!groundPts) return false; const g = o.groundAt!(x, z); return g != null && y <= g + s; };
  const regs: Float64Array[] = cells.map((c) => new Float64Array(grown(c, c.solve ? poke : 5e-4))).concat(o.statics.map((b) => new Float64Array(planesOf(b, 1e-3))));
  if (below) regs.push(below);
  const exact = cells.map((c) => new Float64Array(c.hull.flatMap((f) => [f.n.x, f.n.y, f.n.z, f.d]))).concat(o.statics.map((b) => new Float64Array(planesOf(b, 0))));

  // notches: places inside a cell's hull that must stay empty (shrunk by how far a box may poke out)
  const notches = cells.flatMap((c, ci) => c.notches.map((pts) => ({ ...notchOf(pts, c, poke), cell: ci })));
  const inNotch = (x: number, y: number, z: number) => notches.some((n) => n.full.length && inside(n.full, x, y, z, -1e-6));
  // ---- faces and dots ----
  const MAX = 9000; const P = new Float64Array(MAX * 3), W = new Float64Array(MAX), FI = new Int32Array(MAX); let N = 0; // FI -1: "inside a box" dot
  const faces: Face[] = []; const edgeDots: number[] = [];
  let area = 0; const cand: { c: number; f: HFace; poly: V[] }[] = [];
  cells.forEach((c, ci) => { if (c.solve) for (const f of c.faces) { const poly = noSpecks(f.idx.map((i) => c.pts[i]!)); if (poly.length < 3) continue; for (let k = 1; k + 1 < poly.length; k++) area += poly[k]!.clone().sub(poly[0]!).cross(poly[k + 1]!.clone().sub(poly[0]!)).dot(f.n) / 2; cand.push({ c: ci, f, poly }); } });
  const visible = (x: number, y: number, z: number, n: V, self: number, h = 0.004) => { x += n.x * h; y += n.y * h; z += n.z * h; if (under(x, y, z, 0.01)) return false; for (let r = 0; r < exact.length; r++) if (r !== self && inside(exact[r]!, x, y, z, 1e-5) && !inNotch(x, y, z)) return false; return true; };
  const spacing = Math.max(0.08, Math.sqrt(area / 1500));
  const put = (p: V, fi: number, w: number) => { if (N >= MAX) return; P[N * 3] = p.x; P[N * 3 + 1] = p.y; P[N * 3 + 2] = p.z; W[N] = w; FI[N] = fi; (fi < 0 ? edgeDots : faces[fi]!.dots).push(N++); };
  const inwOf = (n: V, poly: V[], gaps?: number[]) => poly.map((a, k) => { const b = poly[(k + 1) % poly.length]!, e = b.clone().sub(a).normalize(), t = n.clone().cross(e); return { t, d: t.dot(a), e, a, len: b.distanceTo(a), g: gaps?.[k] ?? gap }; });
  // where one rideable face meets the next, the joint has to be tight
  // (long shapes are solved in stretches: the next stretch's surface counts as well)
  const decked = cells.flatMap((c) => c.faces.map((f) => ({ f, poly: noSpecks(f.idx.map((i) => c.pts[i]!)) }))).filter((q) => q.poly.length > 2 && ridden(q.f.n, q.poly));
  const rides = decked.map((q) => ({ q, inw: inwOf(q.f.n, q.poly) }));
  const meets = (p: V, but: HFace) => rides.some(({ q, inw }) => q.f !== but && Math.abs(q.f.n.dot(p) - q.f.d) < 0.005 && inw.every((l) => l.t.dot(p) - l.d > -0.005));
  const gapsOf = (f: HFace, poly: V[]) => poly.map((a, k) => (ridden(f.n, poly) && meets(a.clone().lerp(poly[(k + 1) % poly.length]!, 0.5), f) ? Math.min(gap, JOINT) : gap));
  for (const { c, f, poly } of cand) {
    const fi = faces.length, m = poly.length, gaps = gapsOf(f, poly), inw = inwOf(f.n, poly, gaps); faces.push({ lost: [], gaps, n: f.n, d: f.d, cell: c, style: cells[c]!.style, poly, dots: [] });
    const depth = (p: V) => { let d = Infinity; for (const l of inw) d = Math.min(d, l.t.dot(p) - l.d - l.g); return d; }; // how far inside, past the gap
    const low = f.n.y < -0.7; // an underside hugging the ground is never seen
    const dot = (p: V, w: number) => { if (!(low && under(p.x, p.y, p.z, 0.05)) && visible(p.x, p.y, p.z, f.n, c)) put(p, fi, w); };
    const u = inw.reduce((a, b) => (b.len > a.len ? b : a)).e, v = f.n.clone().cross(u), us = poly.map((p) => p.dot(u)), vs = poly.map((p) => p.dot(v));
    const u0 = Math.min(...us), u1 = Math.max(...us), v0 = Math.min(...vs), v1 = Math.max(...vs), nu = Math.max(1, Math.round((u1 - u0) / spacing)), nv = Math.max(1, Math.round((v1 - v0) / spacing));
    const base = f.n.clone().multiplyScalar(f.d);
    for (let i = 0; i < nu; i++) for (let j = 0; j < nv; j++) { const p = base.clone().addScaledVector(u, u0 + ((i + 0.5) * (u1 - u0)) / nu).addScaledVector(v, v0 + ((j + 0.5) * (v1 - v0)) / nv); if (depth(p) >= 0) dot(p, ((u1 - u0) * (v1 - v0)) / nu / nv); }
    for (const l of inw) { const k = Math.max(2, Math.ceil(l.len / spacing)); for (let i = 0; i <= k; i++) { const p = l.a.clone().addScaledVector(l.e, (i / k) * l.len).addScaledVector(l.t, l.g); if (depth(p) >= -1e-5) dot(p, spacing * gap); } }
    for (let k = 0; k < m; k++) { const a = inw[k]!, b = inw[(k + m - 1) % m]!, dir = a.e.clone().addScaledVector(b.e, -1).normalize(), sn = Math.max(1e-3, a.t.dot(dir)); for (let q = Math.max(a.g, b.g) / sn; q < spacing * 3; q *= 1.7) { const p = a.a.clone().addScaledVector(dir, q * 1.0001); if (depth(p) >= -1e-4) dot(p, spacing * gap); } }
  }
  // dots just inside every outward edge: some box must fill them, so edges stay closed and crisp
  cells.forEach((c, ci) => { if (!c.solve) return; const R = exact[ci]!; for (let i = 0; i < c.faces.length; i++) for (let j = i + 1; j < c.faces.length; j++) {
    const a = c.faces[i]!, b = c.faces[j]!, sh = a.idx.filter((k) => b.idx.includes(k)); if (sh.length !== 2) continue;
    const cs = a.n.dot(b.n); if (cs > 0.999) continue;
    const other = b.idx.find((k) => !sh.includes(k))!; if (a.n.dot(c.pts[other]!) > a.d + 1e-6) continue; // an inward crease closes by itself
    const A = c.pts[sh[0]!]!, B = c.pts[sh[1]!]!, len = A.distanceTo(B), edge = ridden(a.n, a.idx.map((q) => c.pts[q]!)) && ridden(b.n, b.idx.map((q) => c.pts[q]!)) ? Math.min(edgeIn, JOINT * 0.6) : edgeIn, off = a.n.clone().add(b.n).multiplyScalar(-edge / (1 + cs)), out = a.n.clone().add(b.n).normalize();
    if (off.length() > 0.5) off.setLength(0.5);
    const k = Math.max(3, Math.ceil(len / spacing)); for (let q = 0; q <= k; q++) { const t = Math.min(len - 1e-3, Math.max(1e-3, (len * q) / k)), p0 = A.clone().lerp(B, t / len); if (!visible(p0.x, p0.y, p0.z, out, ci) ) continue; const p = p0.add(off); let deep = true; for (let z = 0; z < R.length; z += 4) if (R[z]! * p.x + R[z + 1]! * p.y + R[z + 2]! * p.z > R[z + 3]! - edge * 0.99) { deep = false; break; } if (deep) put(p, -1 - cells[ci]!.style, spacing * gap); }
  } });
  const live = faces.map((f, i) => i).filter((i) => faces[i]!.dots.length);
  if (!N) return [];
  const words = (N >> 5) + 64, CAP = Math.min(MAX, words * 32);
  // points just outside the surface that no box may contain (dents, valleys, the ground line)
  const useForb = regs.length > 1; let forb = new Float64Array(0);
  if (useForb) { const F: number[] = []; for (let i = 0; i < N; i++) { if (FI[i]! < 0) continue; const n = faces[FI[i]!]!.n, g = poke + 0.012, x = P[i * 3]! + n.x * g, y = P[i * 3 + 1]! + n.y * g, z = P[i * 3 + 2]! + n.z * g; if (!under(x, y, z, 0.002) && !regs.some((R) => inside(R, x, y, z, 0))) F.push(x, y, z); }
    // and past a side's edge, where there's a narrow gap to the snow or to another part: a thin block along the side would bridge it
    const free = (x: number, y: number, z: number) => !under(x, y, z, 0.002) && !regs.some((R) => inside(R, x, y, z, 0));
    for (const c of cells) if (c.solve) for (const a of c.faces) for (const b of c.faces) {
      if (a === b || a.n.dot(b.n) > 0.9) continue; const sh = a.idx.filter((k) => b.idx.includes(k)); if (sh.length !== 2) continue;
      const A = c.pts[sh[0]!]!, B = c.pts[sh[1]!]!, along = b.n.clone().addScaledVector(a.n, -a.n.dot(b.n)).normalize(), g = (poke + 0.012) / along.dot(b.n), k = Math.max(2, Math.ceil(A.distanceTo(B) / 0.2));
      for (let q = 0; q <= k; q++) { const v = A.clone().lerp(B, Math.min(0.999, Math.max(0.001, q / k))).addScaledVector(a.n, -0.02), at = (d: number) => [v.x + along.x * d, v.y + along.y * d, v.z + along.z * d] as const;
        if (free(...at(g)) && [0.1, 0.2, 0.35, 0.5].some((d) => !free(...at(g + d)))) F.push(...at(g)); }
    }
    forb = new Float64Array(F); }

  /** Does the box stay out of every notch? (separating axes) */
  const clear = (ax: Float64Array, lo: Float64Array, hi: Float64Array, only = -1): boolean => {
    for (const n of notches) {
      const p = n.pts; if (!p.length || (only >= 0 && n.cell !== only)) continue; let sep = false;
      for (let k = 0; k < 3 && !sep; k++) { const a = ax[k * 3]!, b = ax[k * 3 + 1]!, c = ax[k * 3 + 2]!; let mn = Infinity, mx = -Infinity; for (let i = 0; i < p.length; i += 3) { const v = a * p[i]! + b * p[i + 1]! + c * p[i + 2]!; if (v < mn) mn = v; if (v > mx) mx = v; } if (mn >= hi[k]! || mx <= lo[k]!) sep = true; }
      const test = (x: number, y: number, z: number, pMin: number) => { let m = 0; for (let k = 0; k < 3; k++) { const s = x * ax[k * 3]! + y * ax[k * 3 + 1]! + z * ax[k * 3 + 2]!; m += s > 0 ? s * hi[k]! : s * lo[k]!; } return m <= pMin; };
      for (let i = 0; i < n.axes.length && !sep; i += 4) sep = test(n.axes[i]!, n.axes[i + 1]!, n.axes[i + 2]!, n.axes[i + 3]!);
      for (let e = 0; e < n.edges.length && !sep; e += 3) for (let k = 0; k < 3 && !sep; k++) {
        const x = n.edges[e + 1]! * ax[k * 3 + 2]! - n.edges[e + 2]! * ax[k * 3 + 1]!, y = n.edges[e + 2]! * ax[k * 3]! - n.edges[e]! * ax[k * 3 + 2]!, z = n.edges[e]! * ax[k * 3 + 1]! - n.edges[e + 1]! * ax[k * 3]!;
        if (x * x + y * y + z * z < 1e-10) continue; let mn = Infinity, mx = -Infinity; for (let i = 0; i < p.length; i += 3) { const v = x * p[i]! + y * p[i + 1]! + z * p[i + 2]!; if (v < mn) mn = v; if (v > mx) mx = v; }
        sep = test(x, y, z, mn) || test(-x, -y, -z, -mx);
      }
      if (!sep) return false;
    }
    return true;
  };
  // ---- is a box allowed? ----
  const C = new Float64Array(24), E = [0, 1, 2, 3, 4, 5, 6, 7, 0, 2, 1, 3, 4, 6, 5, 7, 0, 4, 1, 5, 2, 6, 3, 7].map((v) => v * 3), nR = regs.length;
  const cnt = new Int32Array(nR), iv0 = new Float64Array(nR), iv1 = new Float64Array(nR);
  let forbHit = 0;
  // one part's slack may lie on top of the next part's surface: no corner may stand on a rideable face
  /** The corners of a deck (a little in from its open sides), a hair above it. */
  const cornersOf = (f: HFace, poly: V[]): V[] => {
    const L = inwOf(f.n, poly, gapsOf(f, poly)).map((l) => ({ t: l.t, d: l.g > JOINT ? l.d + SIDE : l.d + 0.001 })), out: V[] = [];
    L.forEach((b, k) => { const a = L[(k + L.length - 1) % L.length]!, c = a.t.dot(b.t), w = 1 - c * c; if (w < 1e-6) return; // where both lines cross, on the deck
      const u = (a.d - c * b.d) / w, v = (b.d - c * a.d) / w, p = f.n.clone().multiplyScalar(f.d + 0.0015).addScaledVector(a.t, u).addScaledVector(b.t, v); if (L.every((l) => l.t.dot(p) > l.d - 1e-4)) out.push(p); });
    return out;
  };
  const decks = decked.map((q) => ({ n: q.f.n, d: q.f.d, top: inwOf(q.f.n, q.poly, gapsOf(q.f, q.poly)).map((l) => [l.t.x, l.t.y, l.t.z, l.g > JOINT ? l.d + SIDE : l.d] as const), at: cornersOf(q.f, q.poly), in: new Float64Array(inwOf(q.f.n, q.poly, gapsOf(q.f, q.poly)).flatMap((l) => [l.t.x, l.t.y, l.t.z, l.g > JOINT ? l.d - poke * 1.5 : l.d])) })); // (a corner hanging over the side counts too: its edge still crosses the deck)
  const above = (x: number, y: number, z: number): boolean => { deck: for (const g of decks) { const h = g.n.x * x + g.n.y * y + g.n.z * z - g.d; if (h < FLUSH * 1.5 || h > 0.08) continue; const E = g.in; for (let i = 0; i < E.length; i += 4) if (E[i]! * x + E[i + 1]! * y + E[i + 2]! * z < E[i + 3]! + 1e-4) continue deck; if (!exact.some((R) => inside(R, x, y, z, 1e-4))) return true; } return false; };
  /** The same for the box's edges: both corners can be out of the way while the middle crosses a deck. */
  const crosses = (ax: Float64Array, lo: Float64Array, hi: Float64Array): boolean => {
    const c: number[][] = []; for (let k = 0; k < 8; k++) { const a = k & 1 ? hi[2]! : lo[2]!, b = k & 2 ? hi[1]! : lo[1]!, d = k & 4 ? hi[0]! : lo[0]!; c.push([0, 1, 2].map((i) => ax[i]! * d + ax[3 + i]! * b + ax[6 + i]! * a)); }
    // a block that goes on up is a wall (the back of a takeoff, say), not a bump
    const wall = (n: V, x: number, y: number, z: number) => { x += n.x * 0.15; y += n.y * 0.15; z += n.z * 0.15; for (let k = 0; k < 3; k++) { const v = ax[k * 3]! * x + ax[k * 3 + 1]! * y + ax[k * 3 + 2]! * z; if (v < lo[k]! - 2e-3 || v > hi[k]! + 2e-3) return false; } return true; };
    for (const g of decks) {
      const h = c.map((p) => g.n.x * p[0]! + g.n.y * p[1]! + g.n.z * p[2]! - g.d); if (Math.max(...h) < 0.0015 || Math.min(...h) > 0.3) continue;
      if (g.top.some(([x, y, z, d]) => c.every((p) => x * p[0]! + y * p[1]! + z * p[2]! < d))) continue; // nowhere over this deck
      // the box stands on one of the deck's corners
      for (const p of g.at) { let hit = true; for (let k = 0; k < 3 && hit; k++) { const v = ax[k * 3]! * p.x + ax[k * 3 + 1]! * p.y + ax[k * 3 + 2]! * p.z; hit = v > lo[k]! && v < hi[k]!; } if (hit && !wall(g.n, p.x, p.y, p.z) && !exact.some((R) => inside(R, p.x, p.y, p.z, 1e-4))) return true; }
      for (let i = 0; i < 8; i++) for (const s of [1, 2, 4]) { if (i & s) continue; const p = c[i]!, q = c[i | s]!; let t0 = 0, t1 = 1;
        for (const [x, y, z, d] of g.top) { const u = x * p[0]! + y * p[1]! + z * p[2]! - d, v = x * q[0]! + y * q[1]! + z * q[2]! - d; if (u < 0 && v < 0) { t1 = -1; break; } if (u < 0) t0 = Math.max(t0, u / (u - v)); else if (v < 0) t1 = Math.min(t1, u / (u - v)); }
        if (t0 > t1) continue;
        const e0 = h[i]! + (h[i | s]! - h[i]!) * t0, e1 = h[i]! + (h[i | s]! - h[i]!) * t1; if (Math.max(e0, e1) < 0.0015 || Math.min(e0, e1) > 0.3) continue;
        for (let j = 0; j <= 6; j++) { const t = t0 + ((t1 - t0) * j) / 6, e = h[i]! + (h[i | s]! - h[i]!) * t; if (e < 0.0015 || e > 0.3) continue; const x = p[0]! + (q[0]! - p[0]!) * t, y = p[1]! + (q[1]! - p[1]!) * t, z = p[2]! + (q[2]! - p[2]!) * t; if (!wall(g.n, x, y, z) && !exact.some((R) => inside(R, x, y, z, 1e-4))) return true; }
      }
    }
    return false;
  };
  let strict = false, loose = false;
  const ok = (ax: Float64Array, lo: Float64Array, hi: Float64Array): boolean => fits(ax, lo, hi) && !(strict && crosses(ax, lo, hi));
  const fits = (ax: Float64Array, lo: Float64Array, hi: Float64Array): boolean => {
    for (let k = 0; k < 8; k++) { const a = k & 1 ? hi[2]! : lo[2]!, b = k & 2 ? hi[1]! : lo[1]!, c = k & 4 ? hi[0]! : lo[0]!; C[k * 3] = ax[0]! * c + ax[3]! * b + ax[6]! * a; C[k * 3 + 1] = ax[1]! * c + ax[4]! * b + ax[7]! * a; C[k * 3 + 2] = ax[2]! * c + ax[5]! * b + ax[8]! * a; }
    if (!useForb) { const R = regs[0]!; for (let k = 0; k < 24; k += 3) if (!inside(R, C[k]!, C[k + 1]!, C[k + 2]!, 0)) return false; return clear(ax, lo, hi); }
    for (let k = 0; k < 24; k += 3) if (above(C[k]!, C[k + 1]!, C[k + 2]!)) return false;
    let whole = false; cnt.fill(0);
    for (let k = 0; k < 24; k += 3) { const x = C[k]!, y = C[k + 1]!, z = C[k + 2]!; let m = false; for (let r = 0; r < nR; r++) if (inside(regs[r]!, x, y, z, 0)) { m = true; if (++cnt[r]! === 8) whole = true; } if (!m) return false; }
    // completely inside one part: only that part's own notches matter
    if (whole) { if (!notches.length) return true; for (let r = 0; r < nR; r++) if (cnt[r] === 8 && clear(ax, lo, hi, r)) return true; }
    if (notches.length && !clear(ax, lo, hi)) return false;
    if (whole) return true;
    for (let k0 = 0; k0 < forb.length; k0 += 3) {
      const k = (k0 + forbHit) % forb.length, x = forb[k]!, y = forb[k + 1]!, z = forb[k + 2]!;
      const c = ax[0]! * x + ax[1]! * y + ax[2]! * z; if (c <= lo[0]! || c >= hi[0]!) continue;
      const b = ax[3]! * x + ax[4]! * y + ax[5]! * z; if (b <= lo[1]! || b >= hi[1]!) continue;
      const a = ax[6]! * x + ax[7]! * y + ax[8]! * z; if (a > lo[2]! && a < hi[2]!) { forbHit = k; return false; }
    }
    for (let e = 0; e < 24; e += 2) {
      const i = E[e]!, j = E[e + 1]!, x = C[i]!, y = C[i + 1]!, z = C[i + 2]!, dx = C[j]! - x, dy = C[j + 1]! - y, dz = C[j + 2]! - z;
      for (let r = 0; r < nR; r++) { const R = regs[r]!; let t0 = 0, t1 = 1; for (let k = 0; k < R.length; k += 4) { const dn = R[k]! * dx + R[k + 1]! * dy + R[k + 2]! * dz, s = R[k + 3]! - (R[k]! * x + R[k + 1]! * y + R[k + 2]! * z); if (dn > 1e-12) { const t = s / dn; if (t < t1) t1 = t; } else if (dn < -1e-12) { const t = s / dn; if (t > t0) t0 = t; } else if (s < 0) t1 = -1; if (t0 > t1) break; } iv0[r] = t0; iv1[r] = t1; }
      const tl = 1e-3 / Math.max(1e-3, Math.hypot(dx, dy, dz)); let at = 0;
      for (;;) {
        let nx = at; for (let r = 0; r < nR; r++) if (iv0[r]! <= at + tl && iv1[r]! > nx) nx = iv1[r]!;
        if (nx >= 1 - tl) break;
        if (nx > at + 1e-9) { at = nx; continue; }
        return false;
      }
    }
    return true;
  };
  // sides that should stop exactly on a visible face parallel to them
  const stops = new Map<Float64Array, number[][]>();
  const stopsOf = (ax: Float64Array) => { let l = stops.get(ax); if (!l) { l = [[], [], [], [], [], []]; for (const f of faces) for (let k = 0; k < 3; k++) { const s = f.n.x * ax[k * 3]! + f.n.y * ax[k * 3 + 1]! + f.n.z * ax[k * 3 + 2]!; if (s > 1 - 1e-6) l[k * 2 + 1]!.push(f.d); else if (s < -1 + 1e-6) l[k * 2]!.push(-f.d); } stops.set(ax, l); } return l; };
  const grow = (ax: Float64Array, lo: Float64Array, hi: Float64Array, side: number, limit = diag) => {
    const k = side >> 1, up = side & 1, arr = up ? hi : lo, start = arr[k]!; let good = 0, bad = limit;
    if (!useForb) { // one convex shape: solve directly
      const R = regs[0]!, sg = up ? 1 : -1; let m = limit;
      for (let i = 0; i < R.length; i += 4) { const s = [0, 0, 0]; for (let q = 0; q < 3; q++) s[q] = R[i]! * ax[q * 3]! + R[i + 1]! * ax[q * 3 + 1]! + R[i + 2]! * ax[q * 3 + 2]!; const c = s[k]! * sg; if (c < 1e-9) continue; let v = s[k]! * start; for (let q = 0; q < 3; q++) if (q !== k) v += s[q]! > 0 ? s[q]! * hi[q]! : s[q]! * lo[q]!; m = Math.min(m, (R[i + 3]! - v) / c); }
      good = Math.max(0, m - 1e-9);
      if (notches.length) { const set = (d: number) => { arr[k] = up ? start + d : start - d; }; set(good); if (!clear(ax, lo, hi)) { bad = good; good = 0; const it = Math.ceil(Math.log2(bad / 0.002)); for (let i = 0; i < it; i++) { const m = (good + bad) / 2; set(m); if (clear(ax, lo, hi)) good = m; else bad = m; } } }
    } else { const it = Math.ceil(Math.log2(limit / 0.0004)); const set = (d: number) => { arr[k] = up ? start + d : start - d; }; set(bad); if (ok(ax, lo, hi)) good = bad; else for (let i = 0; i < it; i++) { const m = (good + bad) / 2; set(m); if (ok(ax, lo, hi)) good = m; else bad = m; } }
    let end = up ? start + good : start - good; const tol = poke * 1.05 + 2e-3;
    for (const v of stopsOf(ax)[side]!) if (up ? v >= start - 1e-6 && Math.abs(end - v) <= tol && (end > v || end > v - 3e-3) : v <= start + 1e-6 && Math.abs(end - v) <= tol && (end < v || end < v + 3e-3)) end = v;
    arr[k] = end;
  };
  // ---- which dots does a box take care of? ----
  const flushOf = (ax: Float64Array, lo: Float64Array, hi: Float64Array, f: Face): number => { for (let k = 0; k < 3; k++) { const s = f.n.x * ax[k * 3]! + f.n.y * ax[k * 3 + 1]! + f.n.z * ax[k * 3 + 2]!; if (Math.abs(s) > 1 - 2e-6) { const off = s > 0 ? hi[k]! - f.d : -lo[k]! - f.d; return off > (rideable(f.n) ? -4e-4 : -3e-3) && off < poke + 1e-3 ? k : -1; } } return -1; };
  const inBx = (ax: Float64Array, lo: Float64Array, hi: Float64Array, i: number, skip: number, s: number) => { const x = P[i * 3]!, y = P[i * 3 + 1]!, z = P[i * 3 + 2]!; for (let k = 0; k < 3; k++) { if (k === skip) continue; const p = ax[k * 3]! * x + ax[k * 3 + 1]! * y + ax[k * 3 + 2]! * z; if (p < lo[k]! - s || p > hi[k]! + s) return false; } return true; };
  const cover = (b: Box) => {
    const { ax, lo, hi, bits } = b; let g = 0; const style = faces[b.f]!.style;
    for (const fi of live) { const f = faces[fi]!; if (f.style !== style) continue; const k = flushOf(ax, lo, hi, f); if (k >= 0) for (const i of f.dots) if (inBx(ax, lo, hi, i, k, 1e-4)) { bits[i >> 5]! |= 1 << (i & 31); g += W[i]!; } }
    for (const i of edgeDots) if (FI[i] === -1 - style && inBx(ax, lo, hi, i, -1, 1e-4)) { bits[i >> 5]! |= 1 << (i & 31); g += W[i]!; }
    b.gain = g;
  };
  const pool: Box[] = [], byDot: Box[][] = Array.from({ length: CAP }, () => []); const seen = new Set<string>();
  const link = (b: Box) => { for (let w = 0; w < words; w++) { let x = b.bits[w]!; while (x) { const l = x & -x; byDot[(w << 5) + 31 - Math.clz32(l)]!.push(b); x ^= l; } } };
  const push = (f: number, ax: Float64Array, lo: Float64Array, hi: Float64Array): void => {
    let key = f + ""; for (let k = 0; k < 3; k++) key += "," + Math.round(ax[k]! * 100) + "," + Math.round(lo[k]! * 50) + "," + Math.round(hi[k]! * 50); if (seen.has(key)) return; seen.add(key);
    const b: Box = { f, ax, lo, hi, bits: new Uint32Array(words), gain: 0, thin: Math.min(hi[0]! - lo[0]!, hi[1]! - lo[1]!, hi[2]! - lo[2]!) }; cover(b);
    if (b.gain > 0) { const bk = b.bits.join(); if (seen.has(bk)) return; seen.add(bk); pool.push(b); link(b); }
  };
  const frames = faces.map((f) => {
    const out: Float64Array[] = []; const add = (d: V) => { d = d.clone().addScaledVector(f.n, -d.dot(f.n)); if (d.length() < 1e-3) return; d.normalize(); for (const a of out) { const c = Math.abs(a[0]! * d.x + a[1]! * d.y + a[2]! * d.z); if (c > 1 - 1e-6 || c < 1e-3) return; } const v = f.n.clone().cross(d); out.push(new Float64Array([d.x, d.y, d.z, v.x, v.y, v.z, f.n.x, f.n.y, f.n.z])); };
    for (let k = 0; k < f.poly.length; k++) add(f.poly[(k + 1) % f.poly.length]!.clone().sub(f.poly[k]!));
    for (const g of live) if (faces[g] !== f && Math.abs(faces[g]!.n.dot(f.n)) < 1e-5) add(f.n.clone().cross(faces[g]!.n));
    return out;
  });
  const depths = [minT, 0.1, 0.4, 1.5, diag];
  /** Grow a block from a dot. If it ends up over a deck, grow it again, more carefully. */
  const seedOne = (i: number, fi: number, ax: Float64Array, t: number, ord: number) => {
    const b = growOne(i, fi, ax, t, ord); if (!b) return;
    if (!useForb || loose || !crosses(ax, b.lo, b.hi)) return push(fi, ax, b.lo, b.hi);
    strict = true; const c = growOne(i, fi, ax, t, ord); strict = false; if (c) push(fi, ax, c.lo, c.hi);
  };
  const growOne = (i: number, fi: number, ax: Float64Array, t: number, ord: number) => {
    const f = faces[fi]!, x = P[i * 3]!, y = P[i * 3 + 1]!, z = P[i * 3 + 2]!, a = ax[0]! * x + ax[1]! * y + ax[2]! * z, b = ax[3]! * x + ax[4]! * y + ax[5]! * z, h = JOINT * 0.7;
    const lo = new Float64Array([a - h, b - h, f.d - minT]), hi = new Float64Array([a + h, b + h, f.d]);
    if (!ok(ax, lo, hi)) return null;
    if (t > minT) grow(ax, lo, hi, 4, t - minT);
    if (ord >= 2) { const r = ord === 2 ? 1 : ord - 2; let good = 0, bad = diag; const s = (d: number) => { lo[0] = a - h - d; hi[0] = a + h + d; lo[1] = b - h - d * r; hi[1] = b + h + d * r; }; for (let q = 0; q < 9; q++) { const m = (good + bad) / 2; s(m); if (ok(ax, lo, hi)) good = m; else bad = m; } s(good); }
    const sides = ord === 1 ? [2, 3, 0, 1] : [0, 1, 2, 3]; for (const s of sides) grow(ax, lo, hi, s);
    grow(ax, lo, hi, 4); return { lo, hi };
  };
  const ownFace = (i: number) => { if (FI[i]! >= 0) return FI[i]!; let best = live[0]!, bd = Infinity; for (const k of live) { const f = faces[k]!, d = Math.abs(f.n.x * P[i * 3]! + f.n.y * P[i * 3 + 1]! + f.n.z * P[i * 3 + 2]! - f.d) + rnd() * 0.01; if (-1 - f.style === FI[i]! && d < bd) { bd = d; best = k; } } return best; };
  const seedAll = (i: number) => { const fi = ownFace(i); for (const ax of frames[fi]!) for (const t of depths) for (let r = 0; r < 3; r++) seedOne(i, fi, ax, t, r); };
  const seedRnd = (i: number) => { const fi = ownFace(i), fr = frames[fi]!; seedOne(i, fi, fr[Math.floor(rnd() * fr.length)]!, rnd() < 0.3 ? minT : rnd() < 0.3 ? diag : minT * Math.exp(rnd() * 4), Math.min(2, Math.floor(rnd() * 3)) + (rnd() < 0.3 ? 1 + rnd() * 3 : 0)); };
  // go round the faces so a time limit hits them all equally
  const tEnd = T0 + (o.poolMs ?? 500); let rounds = 0;
  pooling: for (let q = 0; q < 24; q++) for (const fi of live) { const d = faces[fi]!.dots; if (q < d.length) seedAll(d[Math.floor(((q * 0.618034) % 1) * d.length)]!); if (performance.now() > tEnd) break pooling; rounds = q; }
  const tPool = performance.now() - T0;

  // ---- choose ----
  const covered = new Uint16Array(CAP); let chosen: Box[] = [];
  const val = (b: Box) => { let g = 0; const B = b.bits; for (let w = 0; w < words; w++) { let x = B[w]!; while (x) { const l = x & -x, i = (w << 5) + 31 - Math.clz32(l); if (!covered[i]) g += W[i]!; x ^= l; } } return g; };
  const apply = (b: Box, s: number) => { for (let w = 0; w < words; w++) { let x = b.bits[w]!; while (x) { const l = x & -x; covered[(w << 5) + 31 - Math.clz32(l)]! += s; x ^= l; } } };
  const pick = (list: Box[], noise: number) => { let best: Box | null = null, bv = 0; for (const b of list) { if (b.gain * (1 + noise) * 1.02 <= bv) continue; const v = val(b) * (noise ? 1 + noise * rnd() : 1) * (b.thin >= 0.1 ? 1.02 : 1); if (v > bv) { bv = v; best = b; } } return best; };
  const dead = new Uint8Array(CAP);
  /** No block fits here (right at a razor-sharp edge, say): settle for a wider hairline along that edge, so the same spot isn't tried over and over. */
  const rim = (i: number) => { if (FI[i]! < 0) return true; const f = faces[FI[i]!]!, p = new THREE.Vector3(P[i * 3], P[i * 3 + 1], P[i * 3 + 2]); return inwOf(f.n, f.poly).some((l) => l.t.dot(p) - l.d < 0.03); };
  const giveUp = (i: number) => {
    dead[i] = 1; if (FI[i]! < 0) return;
    const f = faces[FI[i]!]!, p = new THREE.Vector3(P[i * 3], P[i * 3 + 1], P[i * 3 + 2]); f.lost.push(p);
    let k = -1, near = 0.06; inwOf(f.n, f.poly).forEach((l, q) => { const d = l.t.dot(p) - l.d; if (d < near) { near = d; k = q; } });
    if (k >= 0) f.gaps[k] = Math.max(f.gaps[k]!, near + 0.004);
  };
  const rebuild = (noise: number, cap = Infinity): boolean => {
    for (;;) {
      if (chosen.length > cap) return false;
      let any = -1, few = Infinity; const st = Math.floor(rnd() * N); for (let q = 0; q < N; q++) { const i = (q + st) % N; if (!covered[i] && !dead[i] && byDot[i]!.length < few) { few = byDot[i]!.length; any = i; } }
      if (any < 0) return true;
      if (!few) { seedAll(any); if (!byDot[any]!.length && !rim(any)) { loose = true; seedAll(any); loose = false; } /* a hole would be worse */ if (!byDot[any]!.length) giveUp(any); continue; }
      const b = noise ? pick(byDot[any]!, noise) : pick(pool, 0); chosen.push(b!); apply(b!, 1);
    }
  };
  const prune = () => { for (const b of chosen.slice().sort((a, b) => a.gain - b.gain)) { let useful = false; for (let w = 0; w < words && !useful; w++) { let x = b.bits[w]!; while (x) { const l = x & -x, i = (w << 5) + 31 - Math.clz32(l); if (covered[i] === 1) { useful = true; break; } x ^= l; } } if (!useful) { apply(b, -1); chosen.splice(chosen.indexOf(b), 1); } } };
  /** Exact check: cut every box out of a face. What's left (wider than allowed) is a hole. */
  const holesIn = (f: Face, list: Box[]): V[] => {
    const inw = inwOf(f.n, f.poly), X = inw[0]!.e, Y = f.n.clone().cross(X), rects: number[][][] = [], out: V[] = [];
    let pcs: number[][][] = [insetPoly(f.poly.map((p) => [p.dot(X), p.dot(Y)]), f.gaps)];
    for (const b of list) {
      if (faces[b.f]!.style !== f.style) continue; const k = flushOf(b.ax, b.lo, b.hi, f); if (k < 0) continue;
      const hp: number[][] = []; for (let q = 0; q < 3; q++) if (q !== k) { const ux = b.ax[q * 3]! * X.x + b.ax[q * 3 + 1]! * X.y + b.ax[q * 3 + 2]! * X.z, uy = b.ax[q * 3]! * Y.x + b.ax[q * 3 + 1]! * Y.y + b.ax[q * 3 + 2]! * Y.z, un = (b.ax[q * 3]! * f.n.x + b.ax[q * 3 + 1]! * f.n.y + b.ax[q * 3 + 2]! * f.n.z) * f.d; hp.push([ux, uy, b.hi[q]! - un], [-ux, -uy, un - b.lo[q]!]); }
      rects.push(hp); const nx: number[][][] = [];
      for (const pc of pcs) { let rest = pc; for (const h of hp) { const o1 = clip2(rest, -h[0]!, -h[1]!, -h[2]!); if (o1.length > 2) nx.push(o1); rest = clip2(rest, h[0]!, h[1]!, h[2]!); if (rest.length < 3) break; } } pcs = nx;
    }
    // only the part above the snow counts
    if (G) { const at = f.n.clone().multiplyScalar(f.d), gx = G[0]! * X.x + G[1]! * X.y + G[2]! * X.z, gy = G[0]! * Y.x + G[1]! * Y.y + G[2]! * Y.z, gd = G[3]! + 0.012 - (G[0]! * at.x + G[1]! * at.y + G[2]! * at.z); if (Math.hypot(gx, gy) > 1e-6) pcs = pcs.map((pc) => clip2(pc, -gx, -gy, -gd)).filter((pc) => pc.length > 2); }
    const open = (cx: number, cy: number): V | null => {
      let r = Infinity; for (const hp of rects) { let d = -Infinity; for (const h of hp) d = Math.max(d, h[0]! * cx + h[1]! * cy - h[2]!); r = Math.min(r, d); }
      if (r < 0.0005) return null;
      const p = f.n.clone().multiplyScalar(f.d).addScaledVector(X, cx).addScaledVector(Y, cy); return visible(p.x, p.y, p.z, f.n, f.cell) ? p : null;
    };
    for (const pc of pcs) {
      let cx = 0, cy = 0, A = 0; for (let k = 0; k < pc.length; k++) { const a = pc[k]!, b = pc[(k + 1) % pc.length]!, w = a[0]! * b[1]! - a[1]! * b[0]!; A += w; cx += (a[0]! + b[0]!) * w; cy += (a[1]! + b[1]!) * w; } if (Math.abs(A) < 1e-6) continue; cx /= 3 * A; cy /= 3 * A;
      let p = open(cx, cy);
      // its middle can be hidden (by the snow or another part) while the rest is in plain view
      // (first right along its sides: with uneven snow often just a strip next to the last block shows)
      if (!p && Math.abs(A) > 0.002 && groundPts && !G) for (let k = 0; k < pc.length && !p; k++) {
        const a = pc[k]!, b = pc[(k + 1) % pc.length]!, l = dist([...a, 0], [...b, 0]), q = Math.min(60, Math.ceil(l / 0.25)), nx = ((A > 0 ? -1 : 1) * (b[1]! - a[1]!)) / (l || 1), ny = ((A > 0 ? 1 : -1) * (b[0]! - a[0]!)) / (l || 1);
        for (let i = 0; i < q && !p; i++) { const t = (i + 0.5) / q; p = open(a[0]! + (b[0]! - a[0]!) * t + nx * 0.03, a[1]! + (b[1]! - a[1]!) * t + ny * 0.03); }
      }
      if (!p && Math.abs(A) > 0.002) for (let k = 1; k + 1 < pc.length && !p; k++) {
        const o = pc[0]!, a = pc[k]!, b = pc[k + 1]!, m = Math.min(12, Math.max(2, Math.ceil(Math.max(dist([...o, 0], [...a, 0]), dist([...a, 0], [...b, 0]), dist([...b, 0], [...o, 0])) / 0.12)));
        for (let i = 0; i < m && !p; i++) for (let j = 0; i + j < m && !p; j++) { const u = (i + 1 / 3) / m, v = (j + 1 / 3) / m; p = open(o[0]! * (1 - u - v) + a[0]! * u + b[0]! * v, o[1]! * (1 - u - v) + a[1]! * u + b[1]! * v); }
      }
      if (p) out.push(p);
    }
    return out;
  };
  /** Every hole becomes a new dot, so the next rebuild has to cover it. */
  const holes = (): number => {
    let added = 0;
    for (const fi of live) { const f = faces[fi]!; for (const p of holesIn(f, chosen)) {
      if (N >= CAP - 1) break;
      if (f.lost.some((q) => q.distanceToSquared(p) < 4e-4)) continue;
      put(p, fi, spacing * gap); const i = N - 1; added++;
      for (const b of pool) { if (faces[b.f]!.style !== f.style) continue; const k = flushOf(b.ax, b.lo, b.hi, f); if (k >= 0 && inBx(b.ax, b.lo, b.hi, i, k, 1e-4)) { b.bits[i >> 5]! |= 1 << (i & 31); b.gain += W[i]!; byDot[i]!.push(b); } }
      covered[i] = 0; for (const b of chosen) if (b.bits[i >> 5]! & (1 << (i & 31))) covered[i]!++;
    } }
    return added;
  };
  const close = () => { for (let k = 0; k < 15; k++) { if (!holes()) break; rebuild(0.2); prune(); } };
  rebuild(0); prune(); close();
  const greedy = chosen.length; let best = chosen.slice(); const t1 = T0 + (o.budgetMs ?? 1200); let it = 0;
  const mid = (b: Box) => [0, 1, 2].map((q) => b.ax[q]! * (b.lo[0]! + b.hi[0]!) / 2 + b.ax[3 + q]! * (b.lo[1]! + b.hi[1]!) / 2 + b.ax[6 + q]! * (b.lo[2]! + b.hi[2]!) / 2);
  const recountOf = (list: Box[]) => { covered.fill(0); for (const b of list) apply(b, 1); };
  const recount = () => { covered.fill(0); for (const b of chosen) apply(b, 1); };
  let since = 0; const patience = 200 + best.length * 25;
  while (performance.now() < t1 && best.length > 1 && since++ < patience) {
    it++; const back = chosen.slice();
    const k = Math.min(chosen.length, 2 + Math.floor(rnd() * 5)), m0 = mid(chosen[Math.floor(rnd() * chosen.length)]!);
    const near = chosen.map((b) => ({ b, d: dist(mid(b), m0) })).sort((a, b) => a.d - b.d).slice(0, k * 2);
    for (let q = 0; q < k && near.length; q++) { const b = near.splice(Math.floor(rnd() * near.length), 1)[0]!.b; apply(b, -1); chosen.splice(chosen.indexOf(b), 1); }
    if (pool.length < 40000) { const un: number[] = []; for (let i = 0; i < N; i++) if (!covered[i]) un.push(i); if (un.length) for (let q = 0; q < 6; q++) seedRnd(un[Math.floor(rnd() * un.length)]!); }
    const good = rebuild(0.4, back.length + 1); if (good) prune();
    if (!good || chosen.length > back.length) { chosen = back; recount(); }
    else if (chosen.length < best.length) { since = 0; close(); if (chosen.length <= best.length) best = chosen.slice(); else { chosen = best.slice(); recount(); rebuild(0.2); prune(); if (chosen.length <= best.length) best = chosen.slice(); } }
  }
  chosen = best.slice(); recount(); close(); best = chosen.slice();
  // work on copies: pool boxes share nothing after this point
  best = best.map((b) => ({ ...b, lo: b.lo.slice(), hi: b.hi.slice() }));
  recountOf(best);
  // pull corners that stick out back in, as far as the dots allow
  const hulls = exact.slice(0, cells.length);
  // looked at along the edges too: both ends can be buried in other parts while the middle sticks out
  const EDGES: number[][] = []; for (let k = 0; k < 8; k++) for (const s of [1, 2, 4]) if (!(k & s)) EDGES.push([k, k | s]);
  const along = regs.length > 1 ? 10 : 0;
  const stick = (b: Box): number => {
    let sum = 0;
    const at = (p0: number, p1: number, p2: number): number => {
      const x = b.ax[0]! * p0 + b.ax[3]! * p1 + b.ax[6]! * p2, y = b.ax[1]! * p0 + b.ax[4]! * p1 + b.ax[7]! * p2, z = b.ax[2]! * p0 + b.ax[5]! * p1 + b.ax[8]! * p2;
      if (under(x, y, z, 0)) return 0; let m = Infinity;
      for (const R of exact) { let o1 = 0; for (let i = 0; i < R.length; i += 4) o1 = Math.max(o1, R[i]! * x + R[i + 1]! * y + R[i + 2]! * z - R[i + 3]!); m = Math.min(m, o1); }
      for (const n of notches) if (n.full.length && inside(n.full, x, y, z, 0)) { let d = Infinity; for (const i of n.solid) d = Math.min(d, n.full[i + 3]! - (n.full[i]! * x + n.full[i + 1]! * y + n.full[i + 2]! * z)); if (d < Infinity) m = Math.max(m, d); }
      return Math.max(0, m - 0.002);
    };
    const c = (k: number, q: number) => (k & (1 << q) ? b.hi[q]! : b.lo[q]!);
    for (let k = 0; k < 8; k++) sum += at(c(k, 0), c(k, 1), c(k, 2));
    if (along) for (const [i, j] of EDGES as [number, number][]) { let m = 0; for (let q = 1; q < along; q++) { const t = q / along; m += at(c(i, 0) + (c(j, 0) - c(i, 0)) * t, c(i, 1) + (c(j, 1) - c(i, 1)) * t, c(i, 2) + (c(j, 2) - c(i, 2)) * t); } sum += m / 3; }
    return sum;
  };
  const redo = (b: Box, lo: Float64Array, hi: Float64Array): Box => { const c: Box = { ...b, lo, hi, bits: new Uint32Array(words), gain: 0 }; cover(c); return c; };
  const keeps = (b: Box, c: Box) => { for (let w = 0; w < words; w++) { let x = b.bits[w]! & ~c.bits[w]!; while (x) { const l = x & -x; if (covered[(w << 5) + 31 - Math.clz32(l)]! < 2) return false; x ^= l; } } return true; };
  for (let round = 0; round < 3; round++) for (let bi = 0; bi < best.length; bi++) {
    let b = best[bi]!, now = stick(b); if (now < 1e-4) continue;
    for (const d of [4, 2, 1, 0.5, 0.25]) for (let side = 0; side < 6; side++) {
      const k = side >> 1, lo = b.lo.slice(), hi = b.hi.slice(); if (side & 1) hi[k]! -= d * poke; else lo[k]! += d * poke;
      if (hi[k]! - lo[k]! < minT * 0.8) continue;
      const c = redo(b, lo, hi); const st = stick(c); if (st > now - 1e-4 || !keeps(b, c)) continue;
      best[bi] = c;
      if (live.some((i) => flushOf(b.ax, b.lo, b.hi, faces[i]!) >= 0 && holesIn(faces[i]!, best).length)) { best[bi] = b; continue; }
      apply(b, -1); apply(c, 1); b = c; now = st;
    }
  }
  // and don't reach further underground than needed, so the shape stays tidy when it's moved later
  if (G || groundPts) for (let bi = 0; bi < best.length; bi++) for (let side = 0; side < 6; side++) {
    const b = best[bi]!, k = side >> 1, i1 = (k + 1) % 3, i2 = (k + 2) % 3, full = b.hi[k]! - b.lo[k]!;
    const at = (d: number) => { const lo = b.lo.slice(), hi = b.hi.slice(); if (side & 1) hi[k]! -= d; else lo[k]! += d; return { lo, hi }; };
    const buried = (d: number) => { const e = (side & 1 ? b.hi[k]! - d : b.lo[k]! + d); for (const u of [b.lo[i1]!, b.hi[i1]!]) for (const v of [b.lo[i2]!, b.hi[i2]!]) if (!under(b.ax[k * 3]! * e + b.ax[i1 * 3]! * u + b.ax[i2 * 3]! * v, b.ax[k * 3 + 1]! * e + b.ax[i1 * 3 + 1]! * u + b.ax[i2 * 3 + 1]! * v, b.ax[k * 3 + 2]! * e + b.ax[i1 * 3 + 2]! * u + b.ax[i2 * 3 + 2]! * v, -0.1)) return false; return true; };
    if (!buried(0)) continue;
    let good = 0, bad = full - minT;
    for (let q = 0; q < 10 && bad > 0; q++) {
      const m = (good + bad) / 2, { lo, hi } = at(m); if (!buried(m)) { bad = m; continue; }
      const c = redo(b, lo, hi); if (!keeps(b, c)) { bad = m; continue; }
      best[bi] = c; const holed = live.some((i) => flushOf(b.ax, b.lo, b.hi, faces[i]!) >= 0 && holesIn(faces[i]!, best).length); best[bi] = b;
      if (holed) bad = m; else good = m;
    }
    if (good > 0.01) { const { lo, hi } = at(good), c = redo(b, lo, hi); apply(b, -1); apply(c, 1); best[bi] = c; }
  }
  // close the last millimeters of every joint
  for (const b of best) for (let side = 0; side < 6; side++) { const lo = b.lo.slice(), hi = b.hi.slice(); grow(b.ax, b.lo, b.hi, side, 0.004); if (useForb && crosses(b.ax, b.lo, b.hi)) { b.lo.set(lo); b.hi.set(hi); } }
  Object.assign(stats, { left: live.reduce((n, i) => n + holesIn(faces[i]!, best).length, 0), pool: pool.length, N, tPool, greedy, it, rounds, dead: dead.reduce((a, b) => a + b, 0), deadAt: [...dead].flatMap((d, i) => (d ? [[P[i * 3]!, P[i * 3 + 1]!, P[i * 3 + 2]!, FI[i]!]] : [])) });
  return best.map((b) => {
    const s = new THREE.Vector3(b.hi[0]! - b.lo[0]!, b.hi[1]! - b.lo[1]!, b.hi[2]! - b.lo[2]!), m = [0, 1, 2].map((k) => (b.lo[k]! + b.hi[k]!) / 2);
    const X = new THREE.Vector3(b.ax[0], b.ax[1], b.ax[2]), Y = new THREE.Vector3(b.ax[3], b.ax[4], b.ax[5]), Z = new THREE.Vector3(b.ax[6], b.ax[7], b.ax[8]);
    return { style: faces[b.f]!.style, box: { center: X.clone().multiplyScalar(m[0]!).addScaledVector(Y, m[1]!).addScaledVector(Z, m[2]!), q: new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(X, Y, Z)), size: s } };
  });
}
/**
 * Two boxes never show a face in exactly the same place (that flickers or shows dark stripes in the
 * game): the smaller one goes a little deeper. `fixed` boxes are blocks already in the level.
 */
export function sinkOverlaps(boxes: BoxOut[], fixed: BoxOut[] = [], pass = 0): void {
  interface Side { b: BoxOut; k: number; n: V; d: number; A: number; fix: boolean; sink: number }
  const sides: Side[] = [];
  for (const [list, fix] of [[fixed, true], [boxes, false]] as const) for (const b of list) for (let k = 0; k < 3; k++) for (const s of [1, -1]) {
    const n = new THREE.Vector3().setComponent(k, s).applyQuaternion(b.q);
    sides.push({ b, k, n, d: n.dot(b.center) + b.size.getComponent(k) / 2, A: b.size.getComponent((k + 1) % 3) * b.size.getComponent((k + 2) % 3), fix, sink: 0 });
  }
  sides.sort((x, y) => Number(y.fix) - Number(x.fix) || y.A - x.A);
  const quad = (s: Side) => { const { t1, t2 } = planeBasis(s.n), a = new THREE.Vector3().setComponent((s.k + 1) % 3, 1).applyQuaternion(s.b.q), c = new THREE.Vector3().setComponent((s.k + 2) % 3, 1).applyQuaternion(s.b.q), ha = s.b.size.getComponent((s.k + 1) % 3) / 2, hc = s.b.size.getComponent((s.k + 2) % 3) / 2; return { t1, t2, p: [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([i, j]) => s.b.center.clone().addScaledVector(a, i! * ha).addScaledVector(c, j! * hc)) }; };
  const flat = (p: V[], t1: V, t2: V) => p.map((v) => [v.dot(t1), v.dot(t2)]);
  const quads = sides.map(quad);
  sides.forEach((s, i) => {
    if (s.fix) return;
    const step = s.n.y > 0.05 ? SINK_RIDE : SINK, q = quads[i]!, mine = turnLeft(flat(q.p, q.t1, q.t2)), over: { o: Side; p: number[][]; lo: number; hi: number }[] = [];
    for (let j = 0; j < i; j++) { const o = sides[j]!; if (o.b === s.b || o.n.dot(s.n) < 1 - 2e-5) continue;
      const p = turnLeft(flat(quads[j]!.p, q.t1, q.t2)), both = cross(mine, p); if (areaOf(both) <= 1e-5) continue;
      // faces that are a hair from parallel: how high the other one is, all over where they overlap (they may cross)
      const rel = both.map(([x, y]) => { const c = s.n.clone().multiplyScalar(s.d).addScaledVector(q.t1, x!).addScaledVector(q.t2, y!); return o.d - o.n.dot(c); }), lo = Math.min(...rel), hi = Math.max(...rel);
      if (lo < 0.08 && hi > -0.08) over.push({ o, p, lo, hi });
    }
    if (!over.length) return;
    // go down until it's nowhere seen at the same depth as another face (what lies under a third one doesn't matter)
    // (deep only where others cover it, or it would leave a dent)
    let bare = [mine]; for (const h of over) bare = bare.flatMap((x) => cutAway(x, h.p));
    // On surfaces people ride at most 2 mm: in the game a 6 mm drop costs speed, 2.7 mm doesn't.
    const deep = s.n.y > 0.05 ? 5 : bare.reduce((t, x) => t + areaOf(x), 0) < 0.01 ? 24 : 6;
    let best = 0, least = Infinity;
    for (let k = 0; k < deep; k++) {
      const at = -k * step; let seen = 0;
      for (const { o, p, lo, hi } of over) {
        if (lo - o.sink - at >= step * 0.8 || at - (hi - o.sink) >= step * 0.8) continue;
        let left = [cross(mine, p)];
        for (const h of over) if (h.o !== o && h.lo - h.o.sink > at + step * 0.8) left = left.flatMap((x) => cutAway(x, h.p));
        for (const x of left) seen += areaOf(x);
      }
      if (seen < least - 1e-9) { least = seen; best = k; }
      if (seen < 1e-5) break;
    }
    s.sink = best * step;
  });
  for (const s of sides) {
    if (!s.sink) continue;
    // a very thin block moves down as a whole, or there'd be nothing left of it
    const size = s.b.size.getComponent(s.k), cut = Math.min(Math.max(0, size - (s.n.y < -0.05 ? 0.005 : THIN)), s.sink);
    // (but not up: its top may be what people ride on)
    s.b.size.setComponent(s.k, size - cut); s.b.center.addScaledVector(s.n, cut / 2 - (s.n.y < -0.05 ? cut : s.sink));
  }
  // moving a thin block may have put another of its sides in line with something: look again
  if (pass < 2 && sides.some((s) => s.sink)) sinkOverlaps(boxes, fixed, pass + 1);
}
/** How much deeper an overlapping face goes (2.5 mm: too small to see, enough not to flicker). */
const SINK = 0.0025, SINK_RIDE = 0.0005;
/** No block gets thinner than this. */
const THIN = 0.015;
export const stats = { left: 0, pool: 0, N: 0, tPool: 0, greedy: 0, it: 0, rounds: 0, dead: 0, deadAt: [] as number[][] };
function clip2(p: number[][], a: number, b: number, c: number): number[][] { const out: number[][] = []; for (let i = 0; i < p.length; i++) { const u = p[i]!, v = p[(i + 1) % p.length]!, s = a * u[0]! + b * u[1]! - c, t = a * v[0]! + b * v[1]! - c; if (s <= 0) out.push(u); if ((s < 0 && t > 0) || (s > 0 && t < 0)) { const k = s / (s - t); out.push([u[0]! + (v[0]! - u[0]!) * k, u[1]! + (v[1]! - u[1]!) * k]); } } return out; }
function insetPoly(p: number[][], w: number[]): number[][] { let out = p; for (let i = 0; i < p.length && out.length > 2; i++) { const a = p[i]!, b = p[(i + 1) % p.length]!, l = Math.hypot(b[0]! - a[0]!, b[1]! - a[1]!), nx = (b[1]! - a[1]!) / l, ny = -(b[0]! - a[0]!) / l; out = clip2(out, nx, ny, nx * a[0]! + ny * a[1]! - w[i]!); } return out; }
/** An outline without edges of a few millimeters: their direction means nothing and can hide the whole face. */
function noSpecks(p: V[]): V[] { const out: V[] = []; for (const v of p) if (!out.length || v.distanceTo(out[out.length - 1]!) > 0.012) out.push(v); while (out.length > 1 && out[0]!.distanceTo(out[out.length - 1]!) <= 0.012) out.pop(); return out; }
const dist = (a: number[], b: number[]) => Math.hypot(a[0]! - b[0]!, a[1]! - b[1]!, a[2]! - b[2]!);
const areaOf = (p: number[][]): number => { let A = 0; for (let k = 0; k < p.length; k++) { const a = p[k]!, b = p[(k + 1) % p.length]!; A += a[0]! * b[1]! - a[1]! * b[0]!; } return Math.abs(A) / 2; };
const turnLeft = (p: number[][]): number[][] => { let A = 0; for (let k = 0; k < p.length; k++) { const a = p[k]!, b = p[(k + 1) % p.length]!; A += a[0]! * b[1]! - a[1]! * b[0]!; } return A < 0 ? p.slice().reverse() : p; };
const sideOf = (p: number[][], k: number): [number, number, number] => { const a = p[k]!, b = p[(k + 1) % p.length]!, l = Math.hypot(b[0]! - a[0]!, b[1]! - a[1]!) || 1, nx = (b[1]! - a[1]!) / l, ny = -(b[0]! - a[0]!) / l; return [nx, ny, nx * a[0]! + ny * a[1]!]; };
/** Where two convex outlines overlap. */
function cross(a: number[][], b: number[][]): number[][] { let out = a; for (let k = 0; k < b.length && out.length > 2; k++) out = clip2(out, ...sideOf(b, k)); return out.length > 2 ? out : []; }
/** What's left of one after taking the other away. */
function cutAway(a: number[][], b: number[][]): number[][][] { const out: number[][][] = []; let rest = a; for (let k = 0; k < b.length && rest.length > 2; k++) { const [x, y, c] = sideOf(b, k), off = clip2(rest, -x, -y, -c); if (off.length > 2) out.push(off); rest = clip2(rest, x, y, c); } return out; }
interface Notch { pts: number[]; axes: number[]; edges: number[]; full: Float64Array; /** offsets in `full` of the planes with solid behind them */ solid: number[] }
/** The empty space of a twisted face, shrunk by `poke` on the solid's side. */
function notchOf(pts: V[], c: FitCell, poke: number): Notch {
  const hull = convexHull(pts), full = new Float64Array(hull.flatMap((f) => [f.n.x, f.n.y, f.n.z, f.d]));
  const solid: number[] = [];
  let p: V[] | null = pts.map((q) => q.clone());
  for (const [fi, f] of hull.entries()) {
    if (c.hull.some((h) => h.n.dot(f.n) > 1 - 1e-7 && Math.abs(h.d - f.d) < 1e-4)) continue; // the open side
    solid.push(fi * 4);
    if (!p) continue;
    p = clipPoints(p, convexHull(p), f.n, f.d - (f.n.y < -0.7 ? FLUSH : poke));
    if (p && convexHull(p).length < 4) p = null;
  }
  if (!p) return { pts: [], axes: [], edges: [], full, solid };
  const h = convexHull(p), E: V[] = [];
  for (const [a, b] of hullEdges(h)) { const e = p[a]!.clone().sub(p[b]!).normalize(); if (!E.some((x) => Math.abs(x.dot(e)) > 1 - 1e-6)) E.push(e); }
  return { pts: p.flatMap((q) => [q.x, q.y, q.z]), axes: h.flatMap((f) => [-f.n.x, -f.n.y, -f.n.z, -f.d]), edges: E.flatMap((e) => [e.x, e.y, e.z]), full, solid };
}
