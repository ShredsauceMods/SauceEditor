import * as THREE from "three";
import type { Level, LevelObject } from "@sauce/format";
import { EditMesh } from "./geom/editMesh";
import { shapeMemory, type ShapeMem } from "./geom/shapeMemory";
import { unpackBox } from "./geom/jobs";
import { objectBox } from "./geom/shapeIO";
import type { BoxOut } from "./geom/decompose";
import { boxOf, edgeLines, getManifest, isConcrete } from "./models";

/**
 * Shapes made of many blocks, shown and handled as one object (Gheat1's idea). The level still holds
 * the blocks: they're only left out of the picture while their shape stands in for them.
 */
type V = THREE.Vector3;
const ONE = new THREE.Vector3(1, 1, 1);
export interface Pose { center: V; q: THREE.Quaternion; size: V }
export interface ShapeCell { pts: V[]; loops: number[][]; style: number }

/** What all copies of a shape share, in the place where it was made. */
interface Look { geometry: THREE.BufferGeometry; edges: THREE.BufferGeometry; pts: V[]; segs: [V, V][]; frame: THREE.Quaternion; mid: V; size: V }
const looks = new WeakMap<ShapeMem, Look>();
export function memCells(m: ShapeMem): ShapeCell[] {
  return m.cells.map((c) => { const pts: V[] = []; for (let i = 0; i < c.v.length; i += 3) pts.push(new THREE.Vector3(c.v[i], c.v[i + 1], c.v[i + 2])); return { pts, loops: c.loops, style: c.style }; });
}
/** An editable shape from corner points and faces. */
export function meshOf(cells: ShapeCell[], src: number[], styleOf: (style: number) => EditMesh["cells"][number]["style"]): EditMesh {
  const mesh = new EditMesh();
  for (const c of cells) {
    const ids = c.pts.map((p) => mesh.addVertex(p)), cell = mesh.cells[mesh.addCell(ids, src, styleOf(c.style))]!;
    if (new Set(ids).size === ids.length) cell.loops = c.loops.map((l) => l.map((i) => ids[i]!));
  }
  mesh.rebuild();
  return mesh;
}
function lookOf(m: ShapeMem): Look {
  let l = looks.get(m);
  if (l) return l;
  const mesh = meshOf(memCells(m), [0], (style) => ({ prefab: String(style), color: null, concreteType: 0 }));
  const pos: number[] = [], geometry = new THREE.BufferGeometry();
  for (const st of [...new Set(m.cells.map((c) => c.style))].sort((a, b) => a - b)) {
    const from = pos.length / 3;
    for (const f of mesh.faces) if (Number(mesh.cells[f.cell]!.style.prefab) === st) for (let k = 1; k + 1 < f.idx.length; k++) for (const i of [f.idx[0]!, f.idx[k]!, f.idx[k + 1]!]) pos.push(...mesh.verts[i]!.toArray());
    geometry.addGroup(from, pos.length / 3 - from, st);
  }
  geometry.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  geometry.computeVertexNormals(); geometry.computeBoundingSphere();
  // a fold you can't feel isn't an edge
  const segs = mesh.edges.filter((e) => e.faces.length !== 2 || mesh.faces[e.faces[0]!]!.n.dot(mesh.faces[e.faces[1]!]!.n) < 1 - 1e-6).map((e) => [mesh.verts[e.a]!, mesh.verts[e.b]!] as [V, V]);
  const edges = new THREE.BufferGeometry().setFromPoints(segs.flat());
  const pts = [...new Set(mesh.faces.flatMap((f) => f.idx))].map((i) => mesh.verts[i]!);
  let frame = m.frame ? new THREE.Quaternion().fromArray(m.frame) : null;
  if (!frame) { // from before this was kept: the most upright block, big ones first
    let best = -1;
    for (const p of m.boxes) { const q = unpackBox(p).q, up = Math.max(...[0, 1, 2].map((k) => Math.abs(new THREE.Vector3().setComponent(k, 1).applyQuaternion(q).y))); if (up > best + 1e-4) { best = up; frame = q; } }
  }
  const back = frame!.clone().invert(), bb = new THREE.Box3().setFromPoints(pts.map((p) => p.clone().applyQuaternion(back)));
  l = { geometry, edges, pts, segs, frame: frame!, mid: bb.getCenter(new THREE.Vector3()).applyQuaternion(frame!), size: bb.getSize(new THREE.Vector3()) };
  looks.set(m, l);
  return l;
}

export class Solid {
  /** Where the shape is now, seen from where it was made. */
  place = new THREE.Matrix4();
  /** While it's being resized: how it's stretched (the blocks are only remade at the end). */
  stretch: THREE.Matrix4 | null = null;
  readonly look: Look;
  readonly mesh: THREE.Mesh;
  readonly lines: THREE.LineSegments;
  private back: THREE.Matrix4;
  private made: THREE.Matrix4;
  private rel: THREE.Matrix4[];
  private sizes: V[];
  lookKey = "";
  constructor(readonly mem: ShapeMem, readonly ids: number[], readonly anchor: number, place: THREE.Matrix4, boxes: BoxOut[]) {
    this.look = lookOf(mem);
    this.made = place.clone(); this.place.copy(place);
    const pose = (b: BoxOut) => new THREE.Matrix4().compose(b.center, b.q, ONE);
    this.back = pose(boxes[anchor]!).invert();
    this.rel = boxes.map((b) => this.back.clone().multiply(pose(b)));
    this.sizes = boxes.map((b) => b.size.clone());
    this.mesh = new THREE.Mesh(this.look.geometry, []);
    this.lines = new THREE.LineSegments(this.look.edges, LINE);
    this.mesh.matrixAutoUpdate = this.lines.matrixAutoUpdate = false;
    this.mesh.castShadow = this.mesh.receiveShadow = true;
  }
  /** Follow the blocks. False when they no longer sit the way they did. */
  follow(boxes: BoxOut[]): boolean {
    const a = new THREE.Matrix4().compose(boxes[this.anchor]!.center, boxes[this.anchor]!.q, ONE), m = new THREE.Matrix4(), p = new THREE.Vector3(), q = new THREE.Quaternion(), s = new THREE.Vector3();
    for (let i = 0; i < boxes.length; i++) {
      const b = boxes[i]!;
      if (b.size.distanceToSquared(this.sizes[i]!) > 4e-6) return false;
      m.multiplyMatrices(a, this.rel[i]!).decompose(p, q, s);
      if (p.distanceToSquared(b.center) > 1e-4 || Math.abs(q.dot(b.q)) < 1 - 1e-4) return false;
    }
    this.place.multiplyMatrices(a, this.back).multiply(this.made);
    return true;
  }
  get matrix(): THREE.Matrix4 { return this.stretch ? this.stretch.clone().multiply(this.place) : this.place; }
  points(): V[] { const m = this.matrix; return this.look.pts.map((p) => p.clone().applyMatrix4(m)); }
  segments(): [V, V][] { const m = this.matrix; return this.look.segs.map(([a, b]) => [a.clone().applyMatrix4(m), b.clone().applyMatrix4(m)]); }
  cells(): ShapeCell[] {
    const m = this.matrix, flip = m.determinant() < 0;
    return memCells(this.mem).map((c) => ({ ...c, pts: c.pts.map((p) => p.applyMatrix4(m)), loops: flip ? c.loops.map((l) => [...l].reverse()) : c.loops }));
  }
  /** Middle, turn and size, like a block's. */
  pose(): Pose {
    const q = new THREE.Quaternion().setFromRotationMatrix(this.place).multiply(this.look.frame);
    return { center: this.look.mid.clone().applyMatrix4(this.place), q, size: this.look.size.clone() };
  }
}
const LINE = new THREE.LineBasicMaterial({ color: 0x1d2330, transparent: true, opacity: 0.4 });
const mats = new Map<string, THREE.MeshStandardMaterial>();
function material(o: LevelObject, gray: boolean): THREE.MeshStandardMaterial {
  const key = gray ? "gray" : `${isConcrete(o.prefab)}|${o.color}`;
  let m = mats.get(key);
  if (!m) {
    m = new THREE.MeshStandardMaterial({ color: gray ? 0xb4b4b4 : isConcrete(o.prefab) ? 0xffffff : 0xd8d8d8, roughness: 0.85, metalness: 0.05, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1 });
    if (!gray && o.color) m.color.multiply(new THREE.Color().setRGB(o.color[0], o.color[1], o.color[2], THREE.SRGBColorSpace));
    mats.set(key, m);
  }
  return m;
}

export class Solids {
  readonly group = new THREE.Group();
  /** False: show the blocks instead (outline view, or switched off). */
  on = true;
  gray = false;
  list: Solid[] = [];
  private byId = new Map<number, Solid>();
  private index = new Map<number, number>();
  private seen = new Map<number, string>();
  private version = -1;
  /** Blocks somebody split up on purpose. */
  readonly loose = new Set<string>();
  static looseKey(o: LevelObject): string { return `${o.id}:${o.prefab}:${o.scale.map((v) => v.toFixed(3))}`; }

  of(id: number | undefined): Solid | undefined { return this.on && id !== undefined ? this.byId.get(id) : undefined; }
  covers(id: number): boolean { return this.on && this.byId.has(id); }
  /** Places in the level's list of a shape's blocks, the one that says where it is last. */
  members(s: Solid): number[] { return [...s.ids.filter((_, i) => i !== s.anchor), s.ids[s.anchor]!].map((id) => this.index.get(id)!); }

  private box(o: LevelObject | undefined): BoxOut | null { const lb = o && getManifest()?.prefabs[o.prefab]?.group === "Primitives" ? boxOf(o.prefab) : null; return lb ? objectBox(o!, lb) : null; }
  private boxes(s: Solid, level: Level): BoxOut[] | null { const b = s.ids.map((id) => this.box(level.objects[this.index.get(id) ?? -1])); return b.every((x) => x) ? (b as BoxOut[]) : null; }
  private drop(s: Solid): void { this.group.remove(s.mesh, s.lines); for (const id of s.ids) { this.byId.delete(id); this.seen.delete(id); } }

  forget(s: Solid): void { this.drop(s); }
  setLoose(keys: string[] | undefined): void { if (!keys || (keys.length === this.loose.size && keys.every((k) => this.loose.has(k)))) return; this.loose.clear(); keys.forEach((k) => this.loose.add(k)); this.seen.clear(); }

  /** Check the shapes we have and look for others among the remaining blocks. */
  sync(level: Level): void {
    const twice = new Set<number>();
    this.index.clear();
    level.objects.forEach((o, i) => { if (this.index.has(o.id)) twice.add(o.id); this.index.set(o.id, i); });
    if (this.version !== shapeMemory.version) { this.version = shapeMemory.version; this.seen.clear(); }
    this.list = this.list.filter((s) => {
      const b = this.boxes(s, level);
      if (b && s.follow(b) && !s.ids.some((id) => this.loose.has(Solids.looseKey(level.objects[this.index.get(id)!]!)))) return true;
      this.drop(s); return false;
    });
    const free: { o: LevelObject; box: BoxOut }[] = []; let fresh = false;
    for (const o of level.objects) {
      if (this.byId.has(o.id) || twice.has(o.id)) continue;
      const box = this.box(o);
      if (!box) continue;
      free.push({ o, box });
      const key = `${o.position}|${o.rotation}|${o.scale}`;
      if (this.seen.get(o.id) !== key) { fresh = true; this.seen.set(o.id, key); }
    }
    if (!fresh) return;
    const loose = free.map((f) => this.loose.has(Solids.looseKey(f.o)));
    for (const f of shapeMemory.find(free.map((x) => x.box), (i) => loose[i]!)) {
      if (f.at.length < 2) continue;
      const b = f.at.map((i) => free[i]!.box), q = new THREE.Quaternion().setFromRotationMatrix(f.place).multiply(lookOf(f.mem).frame);
      // the block turned like the shape says where it is
      let anchor = 0, best = -1; b.forEach((x, i) => { const d = Math.abs(x.q.dot(q)); if (d > best + 1e-5) { best = d; anchor = i; } });
      const s = new Solid(f.mem, f.at.map((i) => free[i]!.o.id), anchor, f.place, b);
      this.list.push(s); this.group.add(s.mesh, s.lines);
      for (const id of s.ids) this.byId.set(id, s);
    }
  }
  /** Blocks moved. Returns places of blocks whose shape came apart. */
  moved(level: Level, indices: Iterable<number>): number[] {
    const hit = new Set<Solid>(), out: number[] = [];
    for (const i of indices) { const s = this.byId.get(level.objects[i]?.id ?? NaN); if (s) hit.add(s); }
    for (const s of hit) {
      const b = s.stretch ? null : this.boxes(s, level);
      if (s.stretch || (b && s.follow(b))) continue;
      out.push(...s.ids.map((id) => this.index.get(id)!).filter((i) => i !== undefined));
      this.drop(s); this.list.splice(this.list.indexOf(s), 1);
    }
    return out;
  }
  /** Put the drawings where the shapes are. */
  draw(level: Level, gone: (id: number) => boolean): void {
    this.group.visible = this.on;
    if (!this.on) return;
    for (const s of this.list) {
      const of = (st: number) => level.objects[this.index.get(s.ids[Math.max(0, s.mem.styles.indexOf(st))]!)!]!;
      const styles = Math.max(...s.mem.cells.map((c) => c.style)) + 1, key = `${this.gray}|${Array.from({ length: styles }, (_, i) => `${of(i).prefab}${of(i).color}`)}`;
      if (key !== s.lookKey) { s.lookKey = key; s.mesh.material = Array.from({ length: styles }, (_, i) => material(of(i), this.gray)); }
      s.mesh.matrix.copy(s.matrix); s.lines.matrix.copy(s.mesh.matrix);
      s.mesh.matrixWorldNeedsUpdate = s.lines.matrixWorldNeedsUpdate = true;
      s.mesh.visible = !s.ids.some(gone); s.lines.visible = s.mesh.visible && edgeLines.value > 0;
    }
  }
  hits(ray: THREE.Raycaster): { index: number; point: V; normal: V | null; distance: number }[] {
    if (!this.on || !this.list.length) return [];
    this.group.updateMatrixWorld();
    const by = new Map<THREE.Object3D, Solid>(this.list.map((s) => [s.mesh, s]));
    return ray.intersectObjects(this.list.filter((s) => s.mesh.visible).map((s) => s.mesh), false).map((h) => {
      const s = by.get(h.object)!, normal = h.face ? h.face.normal.clone().applyNormalMatrix(new THREE.Matrix3().getNormalMatrix(h.object.matrixWorld)).normalize() : null;
      if (normal && normal.dot(ray.ray.direction) > 0) normal.negate();
      return { index: this.index.get(s.ids[s.anchor]!)!, point: h.point, normal, distance: h.distance };
    });
  }
}
