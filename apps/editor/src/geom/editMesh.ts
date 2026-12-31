import * as THREE from "three";
import { convexHull, clipPoints, centroidOf, polyCentroid, pointInFace, volumeOf, orderFace, tolFor, type HFace } from "./hull";

/**
 * The shape being edited in edit mode: convex "cells" that share corner points.
 *
 * Each cell is the convex hull of its points, so it can never turn into something boxes can't
 * build. Cells that touch share points, so dragging an edge between two cells bends both (that's
 * how a dent or a ridge stays connected). Loop cuts split cells, extrude/inset/bridge add cells,
 * bevel trims them.
 */

type V = THREE.Vector3;

export interface CellStyle { prefab: string; color: [number, number, number] | null; concreteType: number }
export interface Cell {
  v: number[]; src: number[]; dirty: boolean; style: CellStyle;
  /** The faces as corner loops. They stay the same while corners move, so a face that gets twisted is still one face. */
  loops?: number[][];
}
/**
 * What a cell really looks like: its convex hull minus a shallow notch for every twisted face.
 * A twisted 4-corner face has to fold along a diagonal. Folding it inward (a valley) is what two
 * crossing slabs do by themselves; folding it outward (a ridge) takes a heap of tiny blocks.
 */
export interface CellShape { hull: HFace[]; faces: HFace[]; notches: number[][] }

/** A face you can see and select (faces pressed against another cell are left out). */
export interface MFace { key: string; cell: number; n: V; d: number; idx: number[] }
export interface MEdge { key: string; a: number; b: number; faces: number[] }

export const edgeKey = (a: number, b: number) => (a < b ? `${a}-${b}` : `${b}-${a}`);
export const faceKey = (idx: number[]) => idx.slice().sort((a, b) => a - b).join(",");

export interface Snapshot { verts: number[]; cells: Cell[] }

export class EditMesh {
  verts: V[] = [];
  cells: Cell[] = [];
  faces: MFace[] = [];
  edges: MEdge[] = [];
  /** All hull faces per cell (including hidden ones), indices are global vertex ids. */
  cellFaces: HFace[][] = [];
  hiddenFaces: MFace[] = [];
  /** Per cell: hull, real faces and notches (global vertex ids). */
  shapes: CellShape[] = [];
  weldTol = 1e-4;
  /** While an operation is being dragged, keep point numbers stable (no merging or tidying). */
  frozen = false;

  // ---------- building ----------
  addVertex(p: V): number {
    for (let i = 0; i < this.verts.length; i++) if (this.verts[i]!.distanceToSquared(p) <= this.weldTol * this.weldTol) return i;
    this.verts.push(p.clone());
    return this.verts.length - 1;
  }
  addCell(points: V[] | number[], src: number[], style: CellStyle): number {
    const v = (points as (V | number)[]).map((p) => (typeof p === "number" ? p : this.addVertex(p)));
    this.cells.push({ v: [...new Set(v)], src: [...src], dirty: true, style: { ...style, color: style.color ? [...style.color] as [number, number, number] : null } });
    return this.cells.length - 1;
  }

  snapshot(): Snapshot {
    return {
      verts: this.verts.flatMap((p) => [p.x, p.y, p.z]),
      cells: this.cells.map((c) => ({ ...c, v: [...c.v], loops: c.loops?.map((l) => [...l]), src: [...c.src], style: { ...c.style, color: c.style.color ? [...c.style.color] as [number, number, number] : null } })),
    };
  }
  restore(s: Snapshot): void {
    this.verts = [];
    for (let i = 0; i < s.verts.length; i += 3) this.verts.push(new THREE.Vector3(s.verts[i], s.verts[i + 1], s.verts[i + 2]));
    this.cells = s.cells.map((c) => ({ ...c, v: [...c.v], loops: c.loops?.map((l) => [...l]), src: [...c.src], style: { ...c.style } }));
    this.rebuild();
  }

  /** Recompute hulls, visible faces and edges. Call after any change. */
  rebuild(): void {
    this.weld();
    this.cellFaces = [];
    this.shapes = [];
    const all: MFace[] = [];
    this.cells.forEach((c, ci) => {
      const pts = c.v.map((i) => this.verts[i]!);
      const hf = convexHull(pts, Math.max(1e-6, tolFor(pts)));
      const g = hf.map((f) => ({ n: f.n, d: f.d, idx: f.idx.map((k) => c.v[k]!) }));
      // Drop points that ended up inside the cell (not corners any more).
      const used = new Set(g.flatMap((f) => f.idx));
      if (!this.frozen && used.size >= 4) c.v = c.v.filter((i) => used.has(i));
      let shape = c.loops ? this.foldLoops(g, c.loops) : null;
      if (!shape) { shape = { hull: g, faces: g, notches: [] }; if (!this.frozen) c.loops = g.map((f) => [...f.idx]); }
      this.shapes.push(shape);
      this.cellFaces.push(shape.faces);
      for (const f of shape.faces) all.push({ key: faceKey(f.idx), cell: ci, n: f.n, d: f.d, idx: f.idx });
    });
    // two cells sharing a twisted face: nothing of it can be seen
    const shared = new Map<string, number>();
    for (const s of this.shapes) for (const l of s.notches) shared.set(faceKey(l), (shared.get(faceKey(l)) ?? 0) + 1);
    const inside = new Set<MFace>();
    this.shapes.forEach((s, ci) => {
      s.notches = s.notches.filter((l) => {
        if (shared.get(faceKey(l))! < 2) return true;
        for (const f of all) if (f.cell === ci && f.idx.every((i) => l.includes(i))) inside.add(f);
        return false;
      });
    });
    // A face is hidden if it lies flat against a face of another cell that covers it.
    const tol = 1e-3;
    const hidden = inside;
    for (const f of all) {
      for (const g of all) {
        if (g.cell === f.cell || f.n.dot(g.n) > -1 + 1e-5 || Math.abs(f.d + g.d) > tol) continue;
        const gh: HFace = { n: g.n, d: g.d, idx: g.idx };
        if (f.idx.every((i) => pointInFace(this.verts, gh, this.verts[i]!, tol))) { hidden.add(f); break; }
      }
    }
    this.faces = all.filter((f) => !hidden.has(f));
    this.hiddenFaces = all.filter((f) => hidden.has(f));
    const edges = new Map<string, MEdge>();
    this.faces.forEach((f, fi) => {
      for (let k = 0; k < f.idx.length; k++) {
        const a = f.idx[k]!, b = f.idx[(k + 1) % f.idx.length]!;
        const key = edgeKey(a, b);
        let e = edges.get(key);
        if (!e) edges.set(key, (e = { key, a: Math.min(a, b), b: Math.max(a, b), faces: [] }));
        e.faces.push(fi);
      }
    });
    this.edges = [...edges.values()];
  }

  /**
   * Work out the real faces from the hull and the remembered corner loops. Returns null when the
   * loops no longer fit the shape (a corner got pulled inside, say); then the plain hull is used.
   */
  private foldLoops(hull: HFace[], loops: number[][]): CellShape | null {
    const V3 = (i: number) => this.verts[i]!;
    const on = new Set(hull.flatMap((f) => f.idx));
    const left = new Set(hull);
    const faces: HFace[] = [], notches: number[][] = [], bodies: V[][] = [];
    const twisted: { l: number[]; pts: V[]; top: HFace[]; low: HFace[]; up: number }[] = [];
    for (const l of loops) {
      if (new Set(l).size !== l.length || !l.every((i) => on.has(i))) return null;
      const flat = hull.find((f) => l.every((i) => f.idx.includes(i)));
      if (flat) { if (left.delete(flat)) faces.push(flat); continue; }
      const top = hull.filter((f) => f.idx.every((i) => l.includes(i)));
      if (top.reduce((s, f) => s + f.idx.length - 2, 0) !== l.length - 2) return null;
      for (const f of top) if (!left.delete(f)) return null;
      const pts = l.map(V3), up = new THREE.Vector3();
      pts.forEach((p, k) => up.add(new THREE.Vector3().crossVectors(p, pts[(k + 1) % pts.length]!)));
      up.normalize();
      const low = convexHull(pts).filter((f) => f.n.dot(up) < 0);
      const ok = top.every((f) => f.n.dot(up) > 0.05) && low.every((f) => f.n.dot(up) < -0.05) && low.reduce((s, f) => s + f.idx.length - 2, 0) === l.length - 2;
      twisted.push({ l, pts, top, low: ok ? low : [], up: up.y });
    }
    if (left.size) return null;
    // Fold inward where there's room. In a thin slab the top and bottom folds would meet: the side facing up wins.
    for (const t of twisted.sort((a, b) => b.up - a.up)) {
      if (!t.low.length || bodies.some((b) => hullsOverlap(b, t.pts))) { faces.push(...t.top); continue; }
      for (const f of t.low) faces.push({ n: f.n.clone().negate(), d: -f.d, idx: f.idx.map((k) => t.l[k]!).reverse() });
      notches.push([...t.l]); bodies.push(t.pts);
    }
    return { hull, faces, notches };
  }

  /** Cut one cell by a plane, keeping the side n·x ≤ d. Works on the real faces, so they stay whole. */
  private clipCell(ci: number, n: V, d: number): { v: number[]; loops: number[][] } | null {
    const c = this.cells[ci]!, tol = 1e-6 + tolFor(c.v.map((i) => this.verts[i]!));
    const loops = c.loops ?? this.cellFaces[ci]?.map((f) => [...f.idx]) ?? this.localFaces(ci).map((f) => f.idx.map((k) => c.v[k]!));
    const s = (i: number) => n.dot(this.verts[i]!) - d;
    const out: number[][] = [], rim = new Set<number>();
    for (const l of loops) {
      const r: number[] = [];
      l.forEach((a, k) => {
        const b = l[(k + 1) % l.length]!, sa = s(a), sb = s(b);
        if (sa <= tol) r.push(a);
        if (Math.abs(sa) <= tol) rim.add(a);
        if ((sa < -tol && sb > tol) || (sa > tol && sb < -tol)) { const lo = Math.min(a, b), hi = Math.max(a, b), sl = s(lo); const p = this.addVertex(this.verts[lo]!.clone().lerp(this.verts[hi]!, sl / (sl - s(hi)))); r.push(p); rim.add(p); }
      });
      const u = r.filter((v, k) => v !== r[(k + 1) % r.length]);
      if (new Set(u).size > 2 && !u.every((i) => rim.has(i))) out.push(u);
    }
    if (!out.length) return null;
    if (rim.size > 2) { const ids = [...rim], ord = orderFace(ids.map((i) => this.verts[i]!), ids.map((_, k) => k), n); if (ord.length > 2) out.push(ord.map((k) => ids[k]!)); }
    const v = [...new Set(out.flat())];
    return v.length >= 4 ? { v, loops: out } : null;
  }

  /** Merge points that sit on top of each other and drop flat or empty cells. */
  weld(): void {
    if (this.frozen) return;
    const map = new Map<number, number>();
    const keep: V[] = [];
    this.verts.forEach((p, i) => {
      let j = keep.findIndex((q) => q.distanceToSquared(p) <= this.weldTol * this.weldTol);
      if (j < 0) { keep.push(p); j = keep.length - 1; }
      map.set(i, j);
    });
    // Only keep points some cell uses.
    const used = new Set<number>();
    for (const c of this.cells) { c.v = [...new Set(c.v.map((i) => map.get(i)!))]; if (c.loops) c.loops = c.loops.map((l) => l.map((i) => map.get(i)!).filter((v, k, a) => v !== a[(k + 1) % a.length])).filter((l) => l.length > 2); c.v.forEach((i) => used.add(i)); }
    const remap = new Map<number, number>();
    const verts: V[] = [];
    [...used].sort((a, b) => a - b).forEach((i) => { remap.set(i, verts.length); verts.push(keep[i]!); });
    for (const c of this.cells) { c.v = c.v.map((i) => remap.get(i)!); if (c.loops) { const l = c.loops.map((x) => x.map((i) => remap.get(i) ?? -1)); c.loops = l.some((x) => x.includes(-1)) ? undefined : l; } }
    this.verts = verts;
    this.cells = this.cells.filter((c) => {
      if (c.v.length < 4) return false;
      const pts = c.v.map((i) => this.verts[i]!);
      const f = convexHull(pts);
      return f.length >= 4 && volumeOf(pts, f) > 1e-6;
    });
  }

  // ---------- queries ----------
  face(key: string): MFace | undefined { return this.faces.find((f) => f.key === key); }
  edge(key: string): MEdge | undefined { return this.edges.find((e) => e.key === key); }
  cellsWith(vs: number[]): number[] {
    return this.cells.map((c, i) => (vs.every((v) => c.v.includes(v)) ? i : -1)).filter((i) => i >= 0);
  }
  markDirty(vs: Iterable<number>): void {
    const set = new Set(vs);
    for (const c of this.cells) if (c.v.some((i) => set.has(i))) c.dirty = true;
  }
  faceCenter(f: MFace): V { return polyCentroid(this.verts, f.idx); }

  // ---------- operations ----------
  /** Extrude faces outward by `dist` (each along its own normal). Returns the new end faces' vertex lists. */
  extrude(faceKeys: string[], dist: number): number[][] {
    const caps: number[][] = [];
    for (const key of faceKeys) {
      const f = this.face(key);
      if (!f) continue;
      const style = this.cells[f.cell]!.style;
      const cap = f.idx.map((i) => this.addVertexNew(this.verts[i]!.clone().addScaledVector(f.n, dist)));
      this.addCell([...f.idx, ...cap], this.cells[f.cell]!.src, style);
      caps.push(cap);
    }
    return caps;
  }
  /** A point that is always new (not welded), so moving it doesn't drag others along. */
  addVertexNew(p: V): number { this.verts.push(p.clone()); return this.verts.length - 1; }

  /** Inset a face by `border` and pull the inner part out by `height`. Returns the new top face. */
  insetExtrude(key: string, border: number, height: number): number[] | null {
    const f = this.face(key);
    if (!f) return null;
    const P = f.idx.map((i) => this.verts[i]!);
    const inner = insetPolygon(P, f.n, border);
    if (!inner) return null;
    const base = inner.map((p) => this.addVertexNew(p));
    const top = inner.map((p) => this.addVertexNew(p.clone().addScaledVector(f.n, height)));
    this.addCell([...base, ...top], this.cells[f.cell]!.src, this.cells[f.cell]!.style);
    return top;
  }

  /** New cell spanning two faces. */
  bridge(keyA: string, keyB: string): boolean {
    const a = this.face(keyA), b = this.face(keyB);
    if (!a || !b) return false;
    const ids = [...new Set([...a.idx, ...b.idx])];
    const pts = ids.map((i) => this.verts[i]!);
    if (convexHull(pts).length < 4) return false;
    const ci = this.addCell(ids, [...new Set([...this.cells[a.cell]!.src, ...this.cells[b.cell]!.src])], this.cells[a.cell]!.style);
    // same number of corners: join them one to one (closest match), so each side is one clean face
    if (a.idx.length === b.idx.length && !a.idx.some((i) => b.idx.includes(i))) {
      const m = a.idx.length, A = [...a.idx].reverse(), at = (r: number, k: number) => b.idx[(r + k) % m]!;
      let best = 0, bd = Infinity;
      for (let r = 0; r < m; r++) { let s = 0; for (let k = 0; k < m; k++) s += this.verts[A[k]!]!.distanceTo(this.verts[at(r, k)]!); if (s < bd) { bd = s; best = r; } }
      this.cells[ci]!.loops = [A, b.idx.slice().reverse(), ...A.map((v, k) => [A[(k + 1) % m]!, v, at(best, k), at(best, k + 1)])];
    }
    return true;
  }

  /** Split every cell crossed by the plane n·x = d that is connected to `startCell`. */
  cut(n: V, d: number, startCell: number): number {
    const seen = this.cutCells(n, d, startCell);
    let count = 0;
    const next: Cell[] = [];
    this.cells.forEach((c, ci) => {
      if (!seen.has(ci)) { next.push(c); return; }
      for (const part of [this.clipCell(ci, n, d), this.clipCell(ci, n.clone().negate(), -d)]) {
        if (part) next.push({ ...part, src: [...c.src], dirty: true, style: c.style });
      }
      count++;
    });
    this.cells = next;
    return count;
  }

  /** Where a cut would go: outline loops of the plane through each cell it would split. */
  cutPreview(n: V, d: number, startCell: number): V[][] {
    const loops: V[][] = [];
    for (const ci of this.cutCells(n, d, startCell)) {
      const loops0 = this.cells[ci]!.loops ?? this.cellFaces[ci]!.map((f) => f.idx);
      const cross: V[] = [];
      for (const f of loops0) for (let k = 0; k < f.length; k++) {
        const a = this.verts[f[k]!]!, b = this.verts[f[(k + 1) % f.length]!]!;
        const sa = n.dot(a) - d, sb = n.dot(b) - d;
        if ((sa < 0 && sb > 0) || (sa > 0 && sb < 0)) cross.push(a.clone().lerp(b, sa / (sa - sb)));
        else if (Math.abs(sa) < 1e-6) cross.push(a.clone());
      }
      if (cross.length < 3) continue;
      const order = orderFace(cross, cross.map((_, i) => i), n);
      loops.push(order.map((i) => cross[i]!));
    }
    return loops;
  }

  /** Cells a cut would split: crossed by the plane and connected to the start cell. */
  cutCells(n: V, d: number, startCell: number): Set<number> {
    const crosses = (ci: number) => {
      const c = this.cells[ci]!;
      let lo = Infinity, hi = -Infinity;
      for (const i of c.v) { const s = n.dot(this.verts[i]!) - d; lo = Math.min(lo, s); hi = Math.max(hi, s); }
      const t = 1e-4;
      return lo < -t && hi > t;
    };
    // cells reachable from the start through shared points, staying among crossed cells
    const todo = [startCell], seen = new Set<number>();
    while (todo.length) {
      const ci = todo.pop()!;
      if (seen.has(ci) || !crosses(ci)) continue;
      seen.add(ci);
      const vs = new Set(this.cells[ci]!.v);
      this.cells.forEach((c, j) => { if (!seen.has(j) && c.v.filter((i) => vs.has(i)).length >= 2) todo.push(j); });
    }
    return seen;
  }

  /** Cut off everything beyond the plane (keep n·x ≤ d) from the given cells. */
  trim(cells: number[], n: V, d: number): void {
    const set = new Set(cells);
    this.cells = this.cells.map((c, ci) => {
      if (!set.has(ci)) return c;
      const part = this.clipCell(ci, n, d);
      return part ? { ...c, ...part, dirty: true } : null;
    }).filter((c): c is Cell => !!c);
  }

  /** Hull faces of a cell with indices local to the cell's own point list. */
  localFaces(ci: number): HFace[] {
    const c = this.cells[ci]!;
    const pts = c.v.map((i) => this.verts[i]!);
    return convexHull(pts);
  }

  /**
   * Bevel (chamfer or round) an edge: cut the corner off every cell that has this edge.
   * `width` is measured along each face from the edge. Returns false for edges that can't be
   * bevelled (flat or inward-facing corners).
   */
  bevel(key: string, width: number, segments: number): boolean {
    this.bevelled = segments;
    const e = this.edge(key);
    if (!e || e.faces.length !== 2) return false;
    const f1 = this.faces[e.faces[0]!]!, f2 = this.faces[e.faces[1]!]!;
    const A = this.verts[e.a]!, B = this.verts[e.b]!;
    const dir = B.clone().sub(A).normalize();
    const inward = (f: MFace) => {
      const t = new THREE.Vector3().crossVectors(f.n, dir).normalize();
      const c = this.faceCenter(f);
      return t.dot(c.clone().sub(A)) < 0 ? t.negate() : t;
    };
    const t1 = inward(f1), t2 = inward(f2);
    // Inside corner: fill it with a rounded strip instead of cutting a round one off.
    if (t1.dot(f2.n) > 1e-6 && t2.dot(f1.n) > 1e-6) return this.fillCorner(e.a, e.b, f1, f2, t1, t2, width, segments);
    if (t1.dot(f2.n) > -1e-6 || t2.dot(f1.n) > -1e-6) return false;
    const cells = this.cellsWith([e.a, e.b]);
    if (!cells.length) return false;
    const angle = t1.angleTo(t2); // inside angle of the corner
    const T1 = A.clone().addScaledVector(t1, width), T2 = A.clone().addScaledVector(t2, width);
    const bis = t1.clone().add(t2).normalize();
    const C = A.clone().addScaledVector(bis, width / Math.cos(angle / 2)); // center of the round
    const pts: V[] = [];
    if (segments <= 1) pts.push(T1, T2);
    else {
      const r1 = T1.clone().sub(C), r2 = T2.clone().sub(C);
      const ang = r1.angleTo(r2);
      const axis = new THREE.Vector3().crossVectors(r1, r2).normalize();
      for (let k = 0; k <= segments; k++) pts.push(C.clone().add(r1.clone().applyAxisAngle(axis, (ang * k) / segments)));
    }
    const planes: { n: V; d: number }[] = [];
    for (let k = 0; k + 1 < pts.length; k++) {
      const p = pts[k]!, q = pts[k + 1]!;
      const n = new THREE.Vector3().crossVectors(q.clone().sub(p), dir).normalize();
      if (n.dot(C.clone().sub(p)) > 0) n.negate(); // keep the side with the solid in it
      planes.push({ n, d: n.dot(p) });
    }
    const set = new Set(cells);
    this.cells = this.cells.map((c, ci) => {
      if (!set.has(ci)) return c;
      const keep = this.cells;
      let cur: Cell | null = c;
      for (const pl of planes) {
        this.cells = keep.map((x, k) => (k === ci ? cur! : x));
        const part = this.clipCell(ci, pl.n, pl.d);
        cur = part ? { ...cur, ...part, dirty: true } : null;
        if (!cur) break;
      }
      this.cells = keep;
      return cur;
    }).filter((c): c is Cell => !!c);
    return true;
  }

  /** How many segments the last bevel really got (a twisted inside corner can only take so many). */
  bevelled = 1;

  /** Round an inside corner: cut both faces where the round starts, then lay wedges over the crease. */
  private fillCorner(ia: number, ib: number, f1: MFace, f2: MFace, t1: V, t2: V, width: number, segments: number): boolean {
    const ends = [ia, ib].map((i) => this.verts[i]!.clone());
    // how each end moves for one metre away from the crease: along the edge that is already there
    const sideways = (f: MFace, t: V) => [ia, ib].map((i, k) => {
      const l = this.cells[f.cell]!.loops?.find((l) => f.idx.every((x) => l.includes(x))) ?? f.idx; // a twisted face: its outline, not its fold
      const at = l.indexOf(i), n = l.length, o = [ia, ib][1 - k]!, w = [l[(at + 1) % n]!, l[(at + n - 1) % n]!].find((x) => x !== o);
      const d = this.verts[w ?? i]!.clone().sub(ends[k]!), run = d.dot(t);
      return run > 1e-4 ? { s: d.multiplyScalar(1 / run), run } : null;
    });
    const S1 = sideways(f1, t1), S2 = sideways(f2, t2), all = [...S1, ...S2];
    if (all.some((x) => !x)) return false;
    const before = this.snapshot();
    const room = Math.min(...all.map((x) => x!.run)), w = Math.min(width, room), n1 = f1.n.clone(), n2 = f2.n.clone();
    const src = this.cells[f1.cell]!.src, style = this.cells[f1.cell]!.style, at = (k: number, a: number, b: number) => ends[k]!.clone().addScaledVector(S1[k]!.s, a).addScaledVector(S2[k]!.s, b);
    // the round, as amounts along the two faces
    const cos = t1.dot(t2), half = Math.acos(THREE.MathUtils.clamp(cos, -1, 1)) / 2, C = t1.clone().add(t2).normalize().multiplyScalar(w / Math.cos(half));
    const r1 = t1.clone().multiplyScalar(w).sub(C), r2 = t2.clone().multiplyScalar(w).sub(C), ang = r1.angleTo(r2), axis = new THREE.Vector3().crossVectors(r1, r2).normalize(), n = Math.max(1, segments);
    const arc = Array.from({ length: n + 1 }, (_, k) => {
      if (k === 0) return [w, 0]; if (k === n) return [0, w];
      const p = C.clone().add(r1.clone().applyAxisAngle(axis, (ang * k) / n)), x = p.dot(t1), y = p.dot(t2), q = 1 - cos * cos;
      return [(x - cos * y) / q, (y - cos * x) / q];
    }) as [number, number][];
    for (const [nn, S, first] of [[n1, S1, true], [n2, S2, false]] as const) {
      if (S.every((x) => x!.run - w < 1e-3)) continue; // starts right at the face's far edge
      const p = first ? at(0, w, 0) : at(0, 0, w), q = first ? at(1, w, 0) : at(1, 0, w), pn = q.clone().sub(p).cross(nn).normalize();
      const f = this.faces.find((f) => f.n.dot(nn) > 1 - 1e-6 && ends.every((e) => f.idx.some((i) => this.verts[i]!.distanceTo(e) < 1e-3)));
      if (!f) return false;
      this.cut(pn, pn.dot(p), f.cell); this.rebuild();
    }
    for (let k = 0; k < n; k++) {
      const v = [0, 1].flatMap((e) => [ends[e]!, at(e, ...arc[k]!), at(e, ...arc[k + 1]!)]).map((p) => this.addVertex(p)), mid = polyCentroid(this.verts, v);
      this.cells[this.addCell(v, src, style)]!.loops = [[0, 1, 2], [3, 5, 4], [0, 3, 4, 1], [1, 4, 5, 2], [2, 5, 3, 0]].map((l) => {
        const q = l.map((i) => v[i]!), c = polyCentroid(this.verts, q), N = new THREE.Vector3();
        q.forEach((i, j) => N.add(this.verts[i]!.clone().sub(c).cross(this.verts[q[(j + 1) % q.length]!]!.clone().sub(c))));
        return N.dot(c.sub(mid)) < 0 ? q.reverse() : q;
      });
    }
    // On twisted faces very thin wedges stop fitting together: then use fewer.
    if (n > 1) {
      this.rebuild();
      const on = (i: number) => ends.some((e) => this.verts[i]!.distanceTo(e) < 1e-3);
      if (this.edges.some((e) => on(e.a) && on(e.b))) {
        this.restore(before);
        const e = this.edges.find((e) => on(e.a) && on(e.b));
        return !!e && this.bevel(e.key, width, n - 1);
      }
    }
    return true;
  }

  /**
   * Slide vertices along their neighbouring edges. `amount` is a fraction (-1..1) of each
   * neighbouring edge; `dir` picks which neighbour (the one most in that direction).
   */
  slide(vs: number[], from: Map<number, V>, dir: V, amount: number): void {
    const set = new Set(vs);
    for (const v of vs) {
      const p0 = from.get(v)!;
      let best: V | null = null, bestDot = -Infinity;
      for (const e of this.edges) {
        const o = e.a === v ? e.b : e.b === v ? e.a : -1;
        if (o < 0 || set.has(o)) continue;
        const q = this.verts[o]!;
        const d = q.clone().sub(p0);
        const s = (amount >= 0 ? 1 : -1) * d.clone().normalize().dot(dir);
        if (s > bestDot) { bestDot = s; best = q; }
      }
      if (best) this.verts[v]!.copy(p0).lerp(best, Math.min(0.999, Math.abs(amount)));
    }
    this.markDirty(vs);
  }

  /** Neighbours of an edge across a 4-sided vertex (for edge-loop select). */
  edgeLoop(key: string): string[] {
    const start = this.edge(key);
    if (!start) return [];
    const out = new Set<string>([start.key]);
    const walk = (e: MEdge, from: number) => {
      let cur = e, v = from;
      for (let guard = 0; guard < 500; guard++) {
        const around = this.edges.filter((x) => x !== cur && (x.a === v || x.b === v));
        if (around.length !== 3) return; // only continue straight through 4-way corners
        const shareFace = (x: MEdge) => x.faces.some((f) => cur.faces.includes(f));
        const nextE = around.find((x) => !shareFace(x));
        if (!nextE || out.has(nextE.key)) return;
        out.add(nextE.key);
        v = nextE.a === v ? nextE.b : nextE.a;
        cur = nextE;
      }
    };
    walk(start, start.a);
    walk(start, start.b);
    return [...out];
  }

  /** Bounding info for the whole shape. */
  center(): V { return centroidOf(this.verts); }
}

/** Shrink a convex polygon (in its plane) by moving every edge inward by `w`. */
export function insetPolygon(P: V[], n: V, w: number): V[] | null {
  const m = P.length;
  const lines = P.map((a, k) => {
    const b = P[(k + 1) % m]!;
    const e = b.clone().sub(a).normalize();
    const inward = new THREE.Vector3().crossVectors(n, e).normalize();
    return { p: a.clone().addScaledVector(inward, w), e };
  });
  const out: V[] = [];
  for (let k = 0; k < m; k++) {
    const L1 = lines[(k + m - 1) % m]!, L2 = lines[k]!;
    // intersect L1 and L2 (both in the plane)
    const w0 = L1.p.clone().sub(L2.p);
    const a = L1.e.dot(L1.e), b = L1.e.dot(L2.e), c = L2.e.dot(L2.e), d = L1.e.dot(w0), e = L2.e.dot(w0);
    const den = a * c - b * b;
    if (Math.abs(den) < 1e-12) out.push(L2.p.clone());
    else { const s = (b * e - c * d) / den; out.push(L1.p.clone().addScaledVector(L1.e, s)); }
  }
  // collapsed (border too wide)?
  const area = (Q: V[]) => { const s = new THREE.Vector3(); for (let k = 0; k < Q.length; k++) s.add(new THREE.Vector3().crossVectors(Q[k]!, Q[(k + 1) % Q.length]!)); return s.dot(n) / 2; };
  if (area(out) <= 1e-6 || Math.sign(area(out)) !== Math.sign(area(P))) return null;
  return out;
}

/** Do two small convex point sets overlap (more than touching)? Separating-axis test. */
function hullsOverlap(a: V[], b: V[]): boolean {
  const fa = convexHull(a), fb = convexHull(b);
  const ea = a.flatMap((p, i) => a.slice(i + 1).map((q) => q.clone().sub(p))), eb = b.flatMap((p, i) => b.slice(i + 1).map((q) => q.clone().sub(p)));
  const axes = [...fa.map((f) => f.n), ...fb.map((f) => f.n), ...ea.flatMap((u) => eb.map((v) => u.clone().cross(v)))];
  for (const x of axes) {
    const l = x.length();
    if (l < 1e-9) continue;
    const A = a.map((p) => p.dot(x) / l), B = b.map((p) => p.dot(x) / l);
    if (Math.min(...A) >= Math.max(...B) - 1e-5 || Math.min(...B) >= Math.max(...A) - 1e-5) return false;
  }
  return true;
}
