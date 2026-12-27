import * as THREE from "three";
import type { Level, LevelObject } from "@sauce/format";
import { convexHull } from "./geom/hull";
import { objectStyleKey, type SourceObj } from "./geom/shapeIO";
import type { Recalled } from "./geom/shapeMemory";
import { toThreePos, toThreeQuat } from "./coords";

/**
 * Shapes that are made of many boxes, shown and handled as one piece. The level still holds the
 * boxes: they're only left out of the picture while their shape stands in for them.
 */

type V = THREE.Vector3;
interface Solid {
  ids: number[];
  /** The box that tells where the shape is and how it's turned (its id). */
  anchor: number;
  /** For each box, where it sits as seen from the anchor. When that changes, it isn't this shape any more. */
  rel: THREE.Matrix4[];
  /** Turns "where the anchor was when this was made" back into nothing. */
  undo: THREE.Matrix4;
  /** How the shape has moved since. */
  move: THREE.Matrix4;
  cells: V[][];
  points: V[];
  edges: V[];
  mesh: THREE.Mesh;
  style: string;
}

const matrixOf = (o: LevelObject) => new THREE.Matrix4().compose(toThreePos(o.position), toThreeQuat(o.rotation).normalize(), new THREE.Vector3(...o.scale));
const placeKey = (o: LevelObject) => `${o.position}|${o.rotation}|${o.scale}|${o.color}|${o.concreteType}`;

export class Solids {
  readonly group = new THREE.Group();
  /** False: show the boxes instead (wireframe, or switched off). */
  on = true;
  private list: Solid[] = [];
  private byId = new Map<number, Solid>();
  private index = new Map<number, number>(); // object id -> place in the level's list
  private seen = new Map<number, string>(); // boxes that turned out not to belong to a shape, and where they were

  /** Is this object drawn as part of a shape? */
  covers(id: number): boolean { return this.on && this.byId.has(id); }
  private at(level: Level, i: number): Solid | undefined { const o = level.objects[i]; return o && this.on ? this.byId.get(o.id) : undefined; }
  /** All objects of the shape that object i belongs to, its anchor last. Null when it isn't in one. */
  members(level: Level, i: number): number[] | null {
    const s = this.at(level, i);
    if (!s) return null;
    return [...s.ids.filter((id) => id !== s.anchor), s.anchor].map((id) => this.index.get(id)!);
  }
  /** The shape's corners and its edges (pairs of points), where they are now. */
  points(level: Level, i: number): V[] | null { const s = this.at(level, i); return s ? s.points.map((p) => p.clone().applyMatrix4(s.move)) : null; }
  edges(level: Level, i: number): V[] | null { const s = this.at(level, i); return s ? s.edges.map((p) => p.clone().applyMatrix4(s.move)) : null; }
  cells(level: Level, i: number): V[][] | null { const s = this.at(level, i); return s ? s.cells.map((c) => c.map((p) => p.clone().applyMatrix4(s.move))) : null; }

  /** The level's list of objects changed: find everyone's place again, and let go of shapes that lost a box. */
  reindex(level: Level): void {
    this.index = new Map(level.objects.map((o, i) => [o.id, i]));
    this.keep((s) => s.ids.every((id) => this.index.has(id)));
  }
  /** Lets go of the shapes with these boxes. */
  drop(ids: number[]): void { const gone = new Set(ids); this.keep((s) => !s.ids.some((id) => gone.has(id))); this.lookAgain(); }
  /** Boxes were remembered as a new shape, so ones we looked at before may belong to it. */
  lookAgain(): void { this.seen.clear(); }

  /**
   * Checks the shapes we have and looks for new ones among the other boxes. True when anything changed.
   * `srcOf` gives a box for an object, or null for things that aren't boxes.
   */
  refresh(level: Level, srcOf: (o: LevelObject, i: number) => SourceObj | null, recall: (srcs: SourceObj[]) => Recalled[], materialOf: (o: LevelObject) => THREE.Material): boolean {
    const before = this.list.length;
    this.reindex(level);
    this.keep((s) => this.intact(s, level));
    let changed = this.list.length !== before, fresh = false;
    const free: SourceObj[] = [];
    level.objects.forEach((o, i) => {
      if (this.byId.has(o.id)) return;
      const src = srcOf(o, i);
      if (!src) return;
      free.push(src);
      const key = placeKey(o);
      if (this.seen.get(o.id) !== key) { fresh = true; this.seen.set(o.id, key); }
    });
    if (fresh && free.length > 1) for (const r of recall(free)) { this.add(r, materialOf); changed = true; }
    return changed;
  }

  private add(r: Recalled, materialOf: (o: LevelObject) => THREE.Material): void {
    const objs = r.srcs.map((s) => s.obj);
    // The anchor is the most upright box, then the biggest: that's how people think the shape is turned.
    const score = (s: SourceObj) => {
      const q = s.box.q, up = Math.max(...[0, 1, 2].map((k) => Math.abs(new THREE.Vector3().setComponent(k, 1).applyQuaternion(q).y)));
      return Math.round(up * 1000) * 1e6 + Math.min(1e5, s.box.size.x * s.box.size.y * s.box.size.z);
    };
    const anchor = r.srcs.reduce((a, b) => (score(b) > score(a) ? b : a)).obj;
    const undo = matrixOf(anchor).invert();
    const tris: number[] = [], edges: V[] = [], points: V[] = [];
    for (const pts of r.cells) {
      const faces = convexHull(pts), done = new Set<string>();
      for (const f of faces) {
        for (let k = 1; k + 1 < f.idx.length; k++) for (const j of [0, k, k + 1]) tris.push(...pts[f.idx[j]!]!.toArray());
        f.idx.forEach((a, k) => {
          const b = f.idx[(k + 1) % f.idx.length]!, key = a < b ? `${a},${b}` : `${b},${a}`;
          if (!done.has(key)) { done.add(key); edges.push(pts[a]!.clone(), pts[b]!.clone()); }
        });
      }
      for (const i of new Set(faces.flatMap((f) => f.idx))) points.push(pts[i]!.clone());
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute(tris, 3));
    g.setAttribute("uv", new THREE.BufferAttribute(new Float32Array((tris.length / 3) * 2), 2));
    g.computeVertexNormals();
    g.computeBoundingSphere();
    const mesh = new THREE.Mesh(g, materialOf(anchor));
    mesh.matrixAutoUpdate = false;
    const s: Solid = {
      ids: objs.map((o) => o.id), anchor: anchor.id, rel: objs.map((o) => undo.clone().multiply(matrixOf(o))), undo, move: new THREE.Matrix4(),
      cells: r.cells.map((c) => c.map((p) => p.clone())), points, edges, mesh, style: objectStyleKey(anchor),
    };
    this.list.push(s);
    for (const id of s.ids) this.byId.set(id, s);
    this.group.add(mesh);
  }

  /** Do the boxes still sit the same way relative to each other, and look alike? */
  private intact(s: Solid, level: Level): boolean {
    const now = matrixOf(level.objects[this.index.get(s.anchor)!]!), m = new THREE.Matrix4();
    return s.ids.every((id, k) => {
      const o = level.objects[this.index.get(id)!]!;
      if (objectStyleKey(o) !== objectStyleKey(level.objects[this.index.get(s.anchor)!]!)) return false;
      const want = m.multiplyMatrices(now, s.rel[k]!).elements, got = matrixOf(o).elements;
      return want.every((v, e) => Math.abs(v - got[e]!) < (e > 11 ? 3e-3 : 3e-3 * Math.max(1, Math.abs(v))));
    });
  }
  private keep(test: (s: Solid) => boolean): void {
    this.list = this.list.filter((s) => {
      if (test(s)) return true;
      this.group.remove(s.mesh);
      s.mesh.geometry.dispose();
      for (const id of s.ids) { this.byId.delete(id); this.seen.delete(id); }
      return false;
    });
  }

  /** Puts every shape where its boxes are now. */
  place(level: Level, gone: (id: number) => boolean, materialOf: (o: LevelObject) => THREE.Material): void {
    this.group.visible = this.on;
    if (!this.on) return;
    for (const s of this.list) {
      const o = level.objects[this.index.get(s.anchor)!];
      if (!o || o.id !== s.anchor) continue;
      s.move.multiplyMatrices(matrixOf(o), s.undo);
      s.mesh.matrix.copy(s.move);
      s.mesh.matrixWorldNeedsUpdate = true;
      s.mesh.visible = !gone(s.anchor);
      s.mesh.material = materialOf(o);
    }
  }
  /** What a ray hits, as the index of the shape's anchor. */
  hits(ray: THREE.Raycaster): { index: number; distance: number; point: V; normal: V | null }[] {
    if (!this.on) return [];
    const by = new Map(this.list.map((s) => [s.mesh as THREE.Object3D, s]));
    this.group.updateMatrixWorld();
    return ray.intersectObjects(this.list.filter((s) => s.mesh.visible).map((s) => s.mesh), false).map((h) => ({
      index: this.index.get(by.get(h.object)!.anchor)!, distance: h.distance, point: h.point,
      normal: h.face ? h.face.normal.clone().applyMatrix3(new THREE.Matrix3().getNormalMatrix(h.object.matrixWorld)).normalize() : null,
    }));
  }
}
