import * as THREE from "three";
import { fitBoxes, type FitCell } from "./fit";
import { decomposeCell, type BoxOut } from "./decompose";

/**
 * Shape-to-blocks jobs as plain numbers, so the same job can be solved in the background while the
 * user keeps editing, or right away when they leave Shape mode before it's done.
 */
type N3 = [number, number, number];
export interface PackedCell { p: number[]; hull: PackedFace[]; faces: PackedFace[] | null; notches: number[][]; solve: boolean; style: number }
type PackedFace = [number, number, number, number, ...number[]];
export interface GroundGrid { x: number; z: number; step: number; nx: number; nz: number; h: (number | null)[] }
export type PackedBox = [number, number, number, number, number, number, number, number, number, number];
export interface FitJob { cells: PackedCell[]; statics: PackedBox[]; eps: number; ground: GroundGrid | null; /** Another starting point, to get another answer. */ seed?: number }
export interface Solved { box: PackedBox; style: number }

const v = (a: number[], i: number) => new THREE.Vector3(a[i]!, a[i + 1]!, a[i + 2]!);
export const packBox = (b: BoxOut): PackedBox => [b.center.x, b.center.y, b.center.z, b.q.x, b.q.y, b.q.z, b.q.w, b.size.x, b.size.y, b.size.z];
export const unpackBox = (a: PackedBox): BoxOut => ({ center: v(a, 0), q: new THREE.Quaternion(a[3], a[4], a[5], a[6]), size: v(a, 7) });
const packFace = (f: FitCell["faces"][number]): PackedFace => [f.n.x, f.n.y, f.n.z, f.d, ...f.idx];
export function packCell(c: FitCell): PackedCell {
  return { p: c.pts.flatMap((q) => [q.x, q.y, q.z]), hull: c.hull.map(packFace), faces: c.faces === c.hull ? null : c.faces.map(packFace), notches: c.notches.map((n) => n.flatMap((q) => [q.x, q.y, q.z])), solve: c.solve, style: c.style };
}
function unpackCell(c: PackedCell): FitCell {
  const pts = (a: number[]) => { const out: THREE.Vector3[] = []; for (let i = 0; i < a.length; i += 3) out.push(v(a, i)); return out; };
  const face = (f: PackedFace) => ({ n: v(f, 0), d: f[3], idx: f.slice(4) });
  const hull = c.hull.map(face);
  return { pts: pts(c.p), hull, faces: c.faces ? c.faces.map(face) : hull, notches: c.notches.map(pts), solve: c.solve, style: c.style };
}

/** Ground heights around a shape, on a grid. */
export function sampleGround(at: (x: number, z: number) => number | null, bb: THREE.Box3): GroundGrid {
  const pad = Math.min(20, bb.getSize(new THREE.Vector3()).length()), x = bb.min.x - pad, z = bb.min.z - pad, w = bb.max.x - bb.min.x + 2 * pad, d = bb.max.z - bb.min.z + 2 * pad;
  const step = Math.max(0.5, Math.max(w, d) / 48), nx = Math.ceil(w / step) + 1, nz = Math.ceil(d / step) + 1, h: (number | null)[] = [];
  for (let j = 0; j < nz; j++) for (let i = 0; i < nx; i++) h.push(at(x + i * step, z + j * step));
  return { x, z, step, nx, nz, h };
}
function groundOf(g: GroundGrid): (x: number, z: number) => number | null {
  return (x, z) => {
    const u = Math.min(g.nx - 1.000001, Math.max(0, (x - g.x) / g.step)), w = Math.min(g.nz - 1.000001, Math.max(0, (z - g.z) / g.step));
    const i = Math.floor(u), j = Math.floor(w), fu = u - i, fw = w - j, a = g.h[j * g.nx + i], b = g.h[j * g.nx + i + 1], c = g.h[(j + 1) * g.nx + i], d = g.h[(j + 1) * g.nx + i + 1];
    if (a == null || b == null || c == null || d == null) return null;
    return (a * (1 - fu) + b * fu) * (1 - fw) + (c * (1 - fu) + d * fu) * fw;
  };
}
export function solveJob(j: FitJob, ms: number): Solved[] {
  // work near the origin: levels sit hundreds of meters away, which costs precision
  const o: N3 = [j.cells[0]!.p[0]!, j.cells[0]!.p[1]!, j.cells[0]!.p[2]!], O = new THREE.Vector3(...o);
  const cells = j.cells.map(unpackCell);
  for (const c of cells) { c.pts.forEach((p) => p.sub(O)); c.notches.forEach((n) => n.forEach((p) => p.sub(O))); for (const f of new Set([...c.hull, ...c.faces])) f.d -= f.n.dot(O); }
  const g = j.ground && groundOf(j.ground);
  const out = fitBoxes(cells, { eps: j.eps, seed: j.seed, statics: j.statics.map((s) => { const b = unpackBox(s); b.center.sub(O); return b; }), poolMs: ms * 0.45, budgetMs: ms, groundAt: g ? (x, z) => { const h = g(x + o[0], z + o[2]); return h == null ? null : h - o[1]; } : undefined });
  return out.map((r) => { r.box.center.add(O); return { box: packBox(r.box), style: r.style }; });
}

/** Fallback: every part on its own, ignoring what's around it. */
const simple = (j: FitJob): Solved[] => j.cells.filter((c) => c.solve).flatMap((c) => decomposeCell(unpackCell(c).pts, { eps: j.eps }).map((b) => ({ box: packBox(b), style: c.style })));

// ---- solving ahead of time ----
const done = new Map<string, Solved[]>();
const keyOf = (j: FitJob) => JSON.stringify(j, (_, x) => (typeof x === "number" ? Math.round(x * 1e6) / 1e6 : x));
const keep = (k: string, r: Solved[]) => { done.set(k, r); while (done.size > 60) done.delete(done.keys().next().value!); };
/** `limit`: most time to spend, in ms. More time finds slightly fewer blocks, never a less accurate shape. */
export function solveNow(jobs: FitJob[], limit = 1200): Solved[][] {
  const open = jobs.filter((j) => !done.has(keyOf(j))).length, ms = Math.min(limit, Math.max(250, 3000 / Math.max(1, open)));
  return jobs.map((j) => {
    const k = keyOf(j);
    let r = done.get(k);
    if (r?.length) return r;
    try { r = solveJob(j, ms); } catch (e) { console.warn("block solver failed, using the simple one", e); r = []; }
    // nothing of it shows (buried, say): it still has to exist, so build it as if it stood free
    if (!r.length && (j.ground || j.statics.length)) try { r = solveJob({ ...j, ground: null, statics: [], cells: j.cells.filter((c) => c.solve) }, ms); } catch { /* the simple one below */ }
    if (!r.length) r = simple(j);
    keep(k, r);
    return r;
  });
}
let worker: Worker | null = null;
export function stopSolving(): void { worker?.terminate(); worker = null; }
/** Solve in the background; calls back once, with the number of blocks. A newer request replaces an older one. */
export function solveAhead(jobs: FitJob[], ready: (blocks: number) => void, ms = 2000): void {
  stopSolving();
  const count = () => ready(jobs.reduce((n, j) => n + (done.get(keyOf(j))?.length ?? 0), 0));
  const todo = jobs.filter((j) => !done.has(keyOf(j)));
  if (!todo.length) return count();
  try {
    const w = (worker = new Worker(new URL("./fit.worker.ts", import.meta.url), { type: "module" }));
    let left = todo.length;
    w.onmessage = (e: MessageEvent<{ i: number; r: Solved[] }>) => { if (worker !== w) return; keep(keyOf(todo[e.data.i]!), e.data.r); if (!--left) { stopSolving(); count(); } };
    w.onerror = () => { if (worker === w) stopSolving(); };
    w.postMessage({ jobs: todo, ms });
  } catch { stopSolving(); }
}
