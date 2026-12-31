import * as THREE from "three";
import type { LevelObject } from "@sauce/format";
import { toThreePos, fromThreePos, toThreeQuat, fromThreeQuat } from "../coords";
import { EditMesh, type CellStyle } from "./editMesh";
import { convexHull, outside } from "./hull";
import type { BoxOut } from "./decompose";
import { sinkOverlaps } from "./fit";
import { packBox, packCell, sampleGround, solveNow, unpackBox, type FitJob } from "./jobs";
import { shapeMemory, type ShapeMemory } from "./shapeMemory";

/** Conversions between level objects (boxes) and edit-mode cells. */

type V = THREE.Vector3;

/** World-space box of an object, from its model's own bounding box. */
export function objectBox(o: LevelObject, lb: THREE.Box3): BoxOut {
  const q = toThreeQuat(o.rotation).normalize();
  const s = new THREE.Vector3(o.scale[0], o.scale[1], o.scale[2]);
  const lc = lb.getCenter(new THREE.Vector3()).multiply(s);
  const size = lb.getSize(new THREE.Vector3()).multiply(s);
  const center = toThreePos(o.position).add(lc.applyQuaternion(q));
  return { center, q, size: new THREE.Vector3(Math.abs(size.x), Math.abs(size.y), Math.abs(size.z)) };
}

export function boxCorners8(b: BoxOut): V[] {
  const out: V[] = [];
  for (const i of [-1, 1]) for (const j of [-1, 1]) for (const k of [-1, 1]) {
    out.push(new THREE.Vector3(i * b.size.x / 2, j * b.size.y / 2, k * b.size.z / 2).applyQuaternion(b.q).add(b.center));
  }
  return out;
}

export function inBox(b: BoxOut, p: V, slack = 0): boolean {
  const l = p.clone().sub(b.center).applyQuaternion(b.q.clone().invert());
  return Math.abs(l.x) <= b.size.x / 2 + slack && Math.abs(l.y) <= b.size.y / 2 + slack && Math.abs(l.z) <= b.size.z / 2 + slack;
}

/**
 * The same box, described with the axis order and directions closest to a reference rotation
 * (a box can be written 24 ways). Keeps rotations tidy and close to the block it came from.
 */
export function alignBox(b: BoxOut, ref: THREE.Quaternion): BoxOut {
  const m = new THREE.Matrix4().makeRotationFromQuaternion(b.q);
  const ax = [0, 1, 2].map((k) => new THREE.Vector3().setFromMatrixColumn(m, k));
  const rm = new THREE.Matrix4().makeRotationFromQuaternion(ref);
  const rx = [0, 1, 2].map((k) => new THREE.Vector3().setFromMatrixColumn(rm, k));
  let best: BoxOut = b, bestScore = -Infinity;
  for (const perm of [[0, 1, 2], [0, 2, 1], [1, 0, 2], [1, 2, 0], [2, 0, 1], [2, 1, 0]]) {
    for (const sx of [1, -1]) for (const sy of [1, -1]) {
      const X = ax[perm[0]!]!.clone().multiplyScalar(sx), Y = ax[perm[1]!]!.clone().multiplyScalar(sy);
      const Z = new THREE.Vector3().crossVectors(X, Y);
      const score = X.dot(rx[0]!) + Y.dot(rx[1]!) + Z.dot(rx[2]!);
      if (score > bestScore + 1e-9) {
        bestScore = score;
        const q = new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(X, Y, Z));
        const sz = [b.size.x, b.size.y, b.size.z];
        best = { center: b.center.clone(), q, size: new THREE.Vector3(sz[perm[0]!]!, sz[perm[1]!]!, sz[perm[2]!]!) };
      }
    }
  }
  return best;
}

/** A level object of the given template's kind that fills box b exactly. */
export function boxToObject(b: BoxOut, style: CellStyle, lb: THREE.Box3, id: number): LevelObject {
  const ls = lb.getSize(new THREE.Vector3());
  const scale = new THREE.Vector3(b.size.x / (ls.x || 1), b.size.y / (ls.y || 1), b.size.z / (ls.z || 1));
  const lc = lb.getCenter(new THREE.Vector3()).multiply(scale).applyQuaternion(b.q);
  const pos = b.center.clone().sub(lc);
  const r = (v: number) => Math.round(v * 1e5) / 1e5;
  return {
    id,
    prefab: style.prefab,
    position: fromThreePos(pos).map(r) as LevelObject["position"],
    rotation: fromThreeQuat(b.q.clone().normalize()),
    scale: [r(scale.x), r(scale.y), r(scale.z)],
    flag: 1,
    color: style.color ? [...style.color] as [number, number, number] : null,
    concreteType: style.concreteType,
    data: null,
  };
}

/** Do two boxes touch or overlap (separating axis test, with a little slack)? */
export function boxesTouch(a: BoxOut, b: BoxOut, slack = 0.01): boolean {
  const ax = [0, 1, 2].map((k) => new THREE.Vector3().setComponent(k, 1).applyQuaternion(a.q));
  const bx = [0, 1, 2].map((k) => new THREE.Vector3().setComponent(k, 1).applyQuaternion(b.q));
  const axes = [...ax, ...bx];
  for (const u of ax) for (const v of bx) { const c = new THREE.Vector3().crossVectors(u, v); if (c.lengthSq() > 1e-10) axes.push(c.normalize()); }
  const d = b.center.clone().sub(a.center);
  const ra = (L: V, box: BoxOut, xs: V[]) => xs.reduce((s, x, k) => s + Math.abs(x.dot(L)) * box.size.getComponent(k) / 2, 0);
  for (const L of axes) if (Math.abs(d.dot(L)) > ra(L, a, ax) + ra(L, b, bx) + slack) return false;
  return true;
}

export interface SourceObj { index: number; obj: LevelObject; box: BoxOut; /** split up by hand: not part of a remembered shape */ loose?: boolean }

/**
 * Edit-mode shape for the selected boxes. Touching boxes are grouped; a group that already forms one
 * convex shape (like a roof the editor built earlier) becomes a single cell, otherwise each box is
 * its own cell.
 */
export function buildEditMesh(all: SourceObj[], styleOf: (o: LevelObject) => CellStyle, memory: ShapeMemory = shapeMemory): EditMesh {
  const mesh = new EditMesh();
  // shapes made here before come back exactly as they were drawn
  const known = new Set<SourceObj>();
  for (const f of memory.find(all.map((s) => s.box), (i) => !!all[i]!.loose)) {
    const from = f.at.map((i) => all[i]!), looks = new Map<number, string>();
    // repainted only in part: the remembered shape no longer says which part has which look
    if (from.some((s, i) => { const l = JSON.stringify(styleOf(s.obj)), k = f.mem.styles[i]!; if (!looks.has(k)) looks.set(k, l); return looks.get(k) !== l; })) continue;
    from.forEach((s) => known.add(s));
    for (const c of f.mem.cells) {
      const p: V[] = []; for (let i = 0; i < c.v.length; i += 3) p.push(new THREE.Vector3(c.v[i]!, c.v[i + 1]!, c.v[i + 2]!).applyMatrix4(f.place));
      const ids = p.map((q) => mesh.addVertex(q)), own = from.filter((_, i) => f.mem.styles[i] === c.style);
      const cell = mesh.cells[mesh.addCell(ids, from.map((s) => s.index), styleOf((own[0] ?? from[0]!).obj))]!;
      cell.loops = c.loops.map((l) => l.map((i) => ids[i]!)); cell.dirty = false;
    }
  }
  const srcs = all.filter((s) => !known.has(s));
  // groups of touching boxes that look the same: one cell has one look, so merging blocks of
  // different colors or materials would repaint them
  const look = srcs.map((s) => JSON.stringify(styleOf(s.obj)));
  const parent = srcs.map((_, i) => i);
  const find = (i: number): number => (parent[i] === i ? i : (parent[i] = find(parent[i]!)));
  for (let i = 0; i < srcs.length; i++) for (let j = i + 1; j < srcs.length; j++) {
    if (look[i] === look[j] && boxesTouch(srcs[i]!.box, srcs[j]!.box)) parent[find(i)] = find(j);
  }
  const groups = new Map<number, SourceObj[]>();
  srcs.forEach((s, i) => { const r = find(i); groups.set(r, [...(groups.get(r) ?? []), s]); });
  for (const g of groups.values()) {
    const corners = g.flatMap((s) => boxCorners8(s.box));
    if (g.length > 1 && isConvexUnion(g.map((s) => s.box), corners)) {
      // undo the 2 cm pull-backs so the shape comes back clean
      const ext = unRecess(g.map((s) => s.box), 0.03);
      const cell = mesh.addCell(ext.flatMap(boxCorners8), g.map((s) => s.index), styleOf(g[0]!.obj));
      mesh.cells[cell]!.dirty = false;
    } else {
      for (const s of g) {
        const cell = mesh.addCell(boxCorners8(s.box), [s.index], styleOf(s.obj));
        mesh.cells[cell]!.dirty = false;
      }
    }
  }
  mesh.rebuild();
  return mesh;
}

/**
 * Pieces the editor made overlap-free by pulling them back 2 cm from a face another piece already
 * covers. Push such faces back out (any face that sits just behind a parallel face of another
 * piece, by at most `tol`), so the outline is exact again.
 */
export function unRecess(boxes: BoxOut[], tol: number): BoxOut[] {
  const axes = (b: BoxOut) => [0, 1, 2].map((k) => new THREE.Vector3().setComponent(k, 1).applyQuaternion(b.q));
  const faces = boxes.map((b) => {
    const ax = axes(b);
    return ax.flatMap((a, k) => [1, -1].map((sg) => {
      const n = a.clone().multiplyScalar(sg);
      return { n, k, sg, off: n.dot(b.center) + b.size.getComponent(k) / 2 };
    }));
  });
  return boxes.map((b, i) => {
    const out: BoxOut = { center: b.center.clone(), q: b.q.clone(), size: b.size.clone() };
    for (const f of faces[i]!) {
      let grow = 0;
      for (let j = 0; j < boxes.length; j++) {
        if (j === i) continue;
        for (const g of faces[j]!) {
          if (g.n.dot(f.n) < 1 - 1e-6) continue;
          const d = g.off - f.off;
          if (d > 1e-5 && d <= tol) grow = Math.max(grow, d);
        }
      }
      if (grow > 0) {
        out.size.setComponent(f.k, out.size.getComponent(f.k) + grow);
        out.center.addScaledVector(f.n, grow / 2);
      }
    }
    return out;
  });
}

/** Does a set of boxes fill (almost all of) its own convex hull? */
function isConvexUnion(boxes: BoxOut[], corners: V[]): boolean {
  const faces = convexHull(corners);
  if (faces.length < 4) return false;
  const bb = new THREE.Box3().setFromPoints(corners);
  const size = bb.getSize(new THREE.Vector3());
  let inHull = 0, inUnion = 0;
  let seed = 12345;
  const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
  const slack = Math.max(size.x, size.y, size.z) * 0.002;
  for (let k = 0; k < 4000; k++) {
    const p = new THREE.Vector3(bb.min.x + rnd() * size.x, bb.min.y + rnd() * size.y, bb.min.z + rnd() * size.z);
    if (outside(faces, p) > 0) continue;
    inHull++;
    if (boxes.some((b) => inBox(b, p, slack))) inUnion++;
  }
  return inHull > 0 && inUnion / inHull >= 0.985;
}

export interface CommitCtx {
  /** Rotation of a source object (to keep new blocks turned like the old ones). */
  refRotation?: (srcIndex: number) => THREE.Quaternion | null;
  eps: number;
  groundAt?: (x: number, z: number) => number | null;
  /** Boxes of other objects nearby. New faces don't land exactly on theirs; pieces never hide in them (they can be moved away). */
  statics: BoxOut[];
  localBox: (prefab: string) => THREE.Box3 | null;
  /** The block behind a source index (so new faces don't land exactly on ones that stay). */
  srcBox?: (srcIndex: number) => BoxOut | null;
  /** Most time to spend per part, in ms (live previews can't wait). */
  limit?: number;
  /** Another starting point for the solver, to get another answer. */
  seed?: number;
}

/** A group of touching cells that is solved in one go. */
interface Chunk { cells: number[]; job: FitJob | null; styles: CellStyle[]; shape: number }
export interface CommitPlan { remove: Set<number>; chunks: Chunk[] }
const CHUNK = 8; // cells solved together; more gets slow

/** The box a cell is, if it is a plain box. */
function cellBox(mesh: EditMesh, ci: number): BoxOut | null {
  const c = mesh.cells[ci]!, s = mesh.shapes[ci]!;
  if (c.v.length !== 8 || s.hull.length !== 6 || s.faces !== s.hull) return null;
  const n: V[] = []; for (const f of s.hull) if (!n.some((x) => Math.abs(x.dot(f.n)) > 1 - 1e-7)) n.push(f.n);
  if (n.length !== 3 || Math.abs(n[0]!.dot(n[1]!)) > 1e-5 || Math.abs(n[0]!.dot(n[2]!)) > 1e-5 || Math.abs(n[1]!.dot(n[2]!)) > 1e-5) return null;
  const x = n[0]!.clone(), y = n[1]!.clone().addScaledVector(x, -n[1]!.dot(x)).normalize(), z = x.clone().cross(y);
  const q = new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(x, y, z));
  const size = new THREE.Vector3(), center = new THREE.Vector3();
  [x, y, z].forEach((a, k) => { const d = c.v.map((i) => mesh.verts[i]!.dot(a)), lo = Math.min(...d), hi = Math.max(...d); size.setComponent(k, hi - lo); center.addScaledVector(a, (lo + hi) / 2); });
  return { center, q, size };
}
/** Join two boxes that together are exactly one box. */
function joinBoxes(a: BoxOut, b: BoxOut): BoxOut | null {
  const m = alignBox(b, a.q);
  if (Math.abs(m.q.dot(a.q)) < 1 - 1e-8) return null;
  const d = m.center.clone().sub(a.center).applyQuaternion(a.q.clone().invert());
  for (let k = 0; k < 3; k++) {
    const o = [0, 1, 2].filter((x) => x !== k);
    if (o.some((x) => Math.abs(d.getComponent(x)) > 1e-4 || Math.abs(a.size.getComponent(x) - m.size.getComponent(x)) > 1e-4)) continue;
    const la = a.size.getComponent(k), lb = m.size.getComponent(k), D = d.getComponent(k);
    if (Math.abs(Math.abs(D) - (la + lb) / 2) > 1e-4) continue;
    const size = a.size.clone().setComponent(k, la + lb), off = new THREE.Vector3().setComponent(k, (Math.sign(D) * lb) / 2).applyQuaternion(a.q);
    return { center: a.center.clone().add(off), q: a.q.clone(), size };
  }
  return null;
}

/** What has to be rebuilt after an edit, split into jobs for the block solver. */
export function planCommit(mesh: EditMesh, allSrc: number[], ctx: CommitCtx): CommitPlan {
  mesh.rebuild();
  const present = new Set(mesh.cells.flatMap((c) => c.src));
  const dirtySrc = new Set<number>(allSrc.filter((i) => !present.has(i)));
  for (const c of mesh.cells) if (c.dirty) c.src.forEach((i) => dirtySrc.add(i));
  // a clean cell sharing a source object with a changed one has to be rebuilt too
  for (let changed = true; changed;) {
    changed = false;
    for (const c of mesh.cells) if (!c.dirty && c.src.some((i) => dirtySrc.has(i))) { c.dirty = true; c.src.forEach((i) => dirtySrc.add(i)); changed = true; }
  }
  const boxes = mesh.cells.map((c) => new THREE.Box3().setFromPoints(c.v.map((i) => mesh.verts[i]!)));
  const near = (a: number, b: number) => boxes[a]!.clone().expandByScalar(0.05).intersectsBox(boxes[b]!);
  const left = new Set(mesh.cells.map((_, i) => i).filter((i) => mesh.cells[i]!.dirty)), chunks: Chunk[] = [];
  // cells made from the same objects become one shape, so they're solved (and remembered) together
  const part = mesh.cells.map((_, i) => i), root = (i: number): number => (part[i] === i ? i : (part[i] = root(part[i]!))), owner = new Map<number, number>();
  mesh.cells.forEach((c, i) => c.src.forEach((s) => { const o = owner.get(s); if (o === undefined) owner.set(s, i); else part[root(i)] = root(o); }));
  while (left.size) {
    const first = left.values().next().value!, group = [first]; left.delete(first);
    for (let k = 0; k < group.length && group.length < CHUNK; k++) for (const j of [...left]) if (group.length < CHUNK && root(j) === root(first) && near(group[k]!, j)) { group.push(j); left.delete(j); }
    const styles: CellStyle[] = [], styleIx = group.map((ci) => { const s = mesh.cells[ci]!.style, key = JSON.stringify(s); let i = styles.findIndex((x) => JSON.stringify(x) === key); if (i < 0) i = styles.push(s) - 1; return i; });
    if (group.every((ci) => cellBox(mesh, ci))) { chunks.push({ cells: group, job: null, styles, shape: root(first) }); continue; }
    const inGroup = new Set(group), pack = (ci: number, solve: boolean, style: number) => {
      const c = mesh.cells[ci]!, s = mesh.shapes[ci]!, at = new Map(c.v.map((v, k) => [v, k])), loc = (f: typeof s.hull[number]) => ({ n: f.n, d: f.d, idx: f.idx.map((i) => at.get(i)!) }), hull = s.hull.map(loc);
      return packCell({ pts: c.v.map((i) => mesh.verts[i]!), hull, faces: s.faces === s.hull ? hull : s.faces.map(loc), notches: s.notches.map((l) => l.map((i) => mesh.verts[i]!)), solve, style });
    };
    const cells = group.map((ci, k) => pack(ci, true, styleIx[k]!));
    mesh.cells.forEach((_, ci) => { if (!inGroup.has(ci) && group.some((g) => near(g, ci))) cells.push(pack(ci, false, -1)); });
    const bb = new THREE.Box3(); group.forEach((ci) => bb.union(boxes[ci]!));
    chunks.push({ cells: group, styles, shape: root(first), job: { cells, statics: [], eps: ctx.eps, ground: ctx.groundAt ? sampleGround(ctx.groundAt, bb) : null, ...(ctx.seed ? { seed: ctx.seed } : {}) } });
  }
  return { remove: dirtySrc, chunks };
}
export const planJobs = (p: CommitPlan): FitJob[] => p.chunks.flatMap((c) => (c.job ? [c.job] : []));

/** Which source objects to remove and which boxes to add for the edited cells. */
export function commitMesh(mesh: EditMesh, allSrc: number[], ctx: CommitCtx): { remove: Set<number>; add: { box: BoxOut; style: CellStyle }[]; remember: (final: BoxOut[], memory?: ShapeMemory) => void } {
  const plan = planCommit(mesh, allSrc, ctx), solved = solveNow(planJobs(plan), ctx.limit);
  const add: { box: BoxOut; style: CellStyle }[] = [], parts: { from: number; to: number; chunk: Chunk; ix: number[] }[] = [];
  let k = 0;
  for (const ch of plan.chunks) {
    const from = add.length, ix: number[] = [];
    if (ch.job) for (const r of solved[k++]!) { add.push({ box: unpackBox(r.box), style: ch.styles[r.style]! }); ix.push(r.style); }
    else {
      const list = ch.cells.map((ci) => ({ box: cellBox(mesh, ci)!, style: mesh.cells[ci]!.style, look: JSON.stringify(mesh.cells[ci]!.style) }));
      for (let again = true; again;) { again = false; for (let i = 0; i < list.length && !again; i++) for (let j = i + 1; j < list.length; j++) { const u = list[i]!.look === list[j]!.look && joinBoxes(list[i]!.box, list[j]!.box); if (u) { list[i]!.box = u; list.splice(j, 1); again = true; break; } } }
      for (const l of list) { add.push({ box: l.box, style: l.style }); ix.push(ch.styles.findIndex((s) => JSON.stringify(s) === l.look)); }
    }
    const src = mesh.cells[ch.cells[0]!]!.src[0], ref = (src !== undefined && ctx.refRotation?.(src)) || new THREE.Quaternion();
    for (let i = from; i < add.length; i++) add[i]!.box = alignBox(add[i]!.box, ref);
    parts.push({ from, to: add.length, chunk: ch, ix });
  }
  if (solved.length) sinkOverlaps(add.map((a) => a.box), [...ctx.statics, ...allSrc.filter((i) => !plan.remove.has(i)).flatMap((i) => ctx.srcBox?.(i) ?? [])]);
  const verts = mesh.verts.map((v) => v.clone()), cells = mesh.cells.map((c) => ({ v: [...c.v], loops: (c.loops ?? []).map((l) => [...l]) }));
  return {
    remove: plan.remove, add,
    remember: (final, memory = shapeMemory) => {
      for (const id of new Set(parts.map((p) => p.chunk.shape))) {
        const looks: string[] = [], look = (st: CellStyle) => { const k = JSON.stringify(st); let i = looks.indexOf(k); if (i < 0) i = looks.push(k) - 1; return i; };
        const mine = parts.filter((p) => p.chunk.shape === id), boxes = mine.flatMap((p) => p.ix.map((st, i) => ({ box: final[p.from + i]!, style: look(p.chunk.styles[st]!) })));
        if (boxes.length < 2) continue; // it's just a block
        // biggest block first: that's the one a shape is recognised by
        boxes.sort((a, b) => vol(b.box) - vol(a.box));
        const src = mesh.cells[mine[0]!.chunk.cells[0]!]!.src[0], frame = src === undefined ? null : ctx.refRotation?.(src);
        memory.add({
          eps: ctx.eps, boxes: boxes.map((b) => packBox(b.box)), styles: boxes.map((b) => b.style), ...(frame ? { frame: frame.toArray() } : {}),
          cells: mine.flatMap((p) => p.chunk.cells).map((ci) => { const c = cells[ci]!, at = new Map(c.v.map((v, i) => [v, i])); return { v: c.v.flatMap((i) => verts[i]!.toArray()), loops: c.loops.map((l) => l.map((i) => at.get(i)!)), style: look(mesh.cells[ci]!.style) }; }),
        });
      }
    },
  };
}
const vol = (b: BoxOut) => b.size.x * b.size.y * b.size.z;
