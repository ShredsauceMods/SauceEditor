import * as THREE from "three";
import type { LevelObject } from "@sauce/format";
import { toThreePos, fromThreePos, toThreeQuat, fromThreeQuat } from "../coords";
import { EditMesh, type CellStyle } from "./editMesh";
import { convexHull, outside, type HFace } from "./hull";
import { decomposeCell, separate, type BoxOut } from "./decompose";
import { findShape } from "./findShape";
import { joinCells, type Joined } from "./mergeCells";
import type { Recalled } from "./shapeMemory";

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
function alignBox(b: BoxOut, ref: THREE.Quaternion): BoxOut {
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

export interface SourceObj { index: number; obj: LevelObject; box: BoxOut }

/** Equal for objects that look the same apart from their place and size. */
export const objectStyleKey = (o: LevelObject) => JSON.stringify([o.prefab, o.color, o.concreteType]);

/**
 * Edit-mode shape for the selected boxes. Boxes made from a shape the editor remembers (`recalled`)
 * get that shape's cells back. The rest is worked out from the boxes: touching boxes are grouped; a
 * group that already forms one convex shape (like a roof built from strips) becomes a single cell,
 * otherwise each box is its own cell.
 */
export function buildEditMesh(all: SourceObj[], styleOf: (o: LevelObject) => CellStyle, recalled: Recalled[] = []): EditMesh {
  const mesh = new EditMesh();
  const known = new Set<SourceObj>();
  for (const r of recalled) {
    for (const s of r.srcs) known.add(s);
    for (const c of r.cells) mesh.cells[mesh.addCell(c, r.srcs.map((s) => s.index), styleOf(r.srcs[0]!.obj))]!.dirty = false;
  }
  const srcs = all.filter((s) => !known.has(s));
  // groups of touching boxes
  const parent = srcs.map((_, i) => i);
  const find = (i: number): number => (parent[i] === i ? i : (parent[i] = find(parent[i]!)));
  for (let i = 0; i < srcs.length; i++) for (let j = i + 1; j < srcs.length; j++) {
    if (boxesTouch(srcs[i]!.box, srcs[j]!.box)) parent[find(i)] = find(j);
  }
  const groups = new Map<number, SourceObj[]>();
  srcs.forEach((s, i) => { const r = find(i); groups.set(r, [...(groups.get(r) ?? []), s]); });
  for (const g of groups.values()) {
    const corners = g.flatMap((s) => boxCorners8(s.box));
    const alike = g.every((s) => objectStyleKey(s.obj) === objectStyleKey(g[0]!.obj)); // (one cell has one color)
    const shape = g.length > 1 && alike ? findShape(g.map((s) => s.box), corners) : null;
    if (shape) mesh.cells[mesh.addCell(shape, g.map((s) => s.index), styleOf(g[0]!.obj))]!.dirty = false;
    else if (g.length > 1 && isConvexUnion(g.map((s) => s.box), corners)) {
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
function unRecess(boxes: BoxOut[], tol: number): BoxOut[] {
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
  /** Boxes of other objects nearby that pieces may poke into (things the shape rests on). */
  statics: BoxOut[];
  localBox: (prefab: string) => THREE.Box3 | null;
}

export interface Commit {
  /** Source objects (indices) the new boxes replace. */
  remove: Set<number>;
  /** New boxes. `part` is the entry of `parts` a box was made for. */
  add: { box: BoxOut; style: CellStyle; part: number }[];
  /** Corner points of the cells behind each part. */
  parts: V[][][];
}

/** Which source objects to remove and which boxes to add for the edited cells. */
export function commitMesh(mesh: EditMesh, allSrc: number[], ctx: CommitCtx): Commit {
  mesh.rebuild();
  const present = new Set(mesh.cells.flatMap((c) => c.src));
  const dirtySrc = new Set<number>(allSrc.filter((i) => !present.has(i)));
  for (const c of mesh.cells) if (c.dirty) c.src.forEach((i) => dirtySrc.add(i));
  // a clean cell sharing a source object with a changed one has to be rebuilt too
  for (let changed = true; changed;) {
    changed = false;
    for (const c of mesh.cells) if (!c.dirty && c.src.some((i) => dirtySrc.has(i))) { c.dirty = true; c.src.forEach((i) => dirtySrc.add(i)); changed = true; }
  }
  const hulls: Joined[] = mesh.cells.map((c, ci) => {
    const pts = c.v.map((i) => mesh.verts[i]!);
    return { cells: [ci], pts, faces: convexHull(pts), style: c.style };
  });
  const groundBelow = (p: V) => { const g = ctx.groundAt?.(p.x, p.z); return g != null && p.y <= g - 0.01; };
  const samePlane = (a: { n: V; d: number }, b: { n: V; d: number }) => a.n.dot(b.n) > 1 - 1e-5 && Math.abs(a.d - b.d) < 1e-3;
  const boxesFor = (g: Joined): BoxOut[] => {
    const others = hulls.filter((_, i) => !g.cells.includes(i));
    const boxes = decomposeCell(g.pts, {
      eps: ctx.eps,
      allowed: (p) => groundBelow(p) || others.some((h) => outside(h.faces, p) <= 1e-4) || ctx.statics.some((b) => inBox(b, p, 1e-4)),
      hidden: (f: HFace, P: V[]) => {
        // a face joined from several cells is hidden only if each cell's piece of it is
        const pieces = g.cells.filter((ci) => hulls[ci]!.faces.some((h) => samePlane(h, f)));
        if (pieces.length && pieces.every((ci) => mesh.hiddenFaces.some((h) => h.cell === ci && samePlane(h, f)))) return true;
        const poly = f.idx.map((i) => P[i]!);
        if (f.n.y < -0.7 && poly.every((p) => { const y = ctx.groundAt?.(p.x, p.z); return y != null && p.y <= y + 0.05; })) return true;
        const c0 = poly.reduce((a, p) => a.add(p), new THREE.Vector3()).multiplyScalar(1 / poly.length);
        const probes = [c0, ...poly.map((p) => p.clone().lerp(c0, 0.02))].map((p) => p.clone().addScaledVector(f.n, 0.02));
        return ctx.statics.some((b) => probes.every((p) => inBox(b, p, 1e-3)));
      },
    });
    const src = g.cells.flatMap((ci) => mesh.cells[ci]!.src);
    const ref = (src.length && ctx.refRotation?.(src[0]!)) || new THREE.Quaternion();
    return boxes.map((b) => alignBox(b, ref));
  };
  const add: Commit["add"] = [];
  const parts: V[][][] = [];
  const put = (g: Joined, boxes: BoxOut[]) => {
    for (const box of boxes) add.push({ box, style: g.style, part: parts.length });
    parts.push(g.cells.map((ci) => hulls[ci]!.pts.map((p) => p.clone())));
  };
  for (const g of joinCells(hulls.filter((_, ci) => mesh.cells[ci]!.dirty))) {
    const joined = boxesFor(g);
    // Joined cells can still need more boxes than apart (two simple blocks forming an odd shape).
    // Stop as soon as apart can't win any more: this is the slow step.
    const apart: BoxOut[][] = [];
    let left = g.cells.length > 1 ? joined.length : 0;
    for (const ci of g.cells) {
      if (left <= 0) break;
      const boxes = boxesFor(hulls[ci]!);
      apart.push(boxes);
      left -= boxes.length;
    }
    if (left > 0) g.cells.forEach((ci, k) => put(hulls[ci]!, apart[k]!));
    else put(g, joined);
  }
  // pieces of neighbouring parts reach into each other, so compare them all
  const spread = separate(add.map((a) => a.box), hulls.flatMap((h) => h.faces));
  add.forEach((a, i) => { a.box = spread[i]!; });
  return { remove: dirtySrc, add, parts };
}
