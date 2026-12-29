import * as THREE from "three";
import type { Level, LevelObject } from "@sauce/format";
import { getModel, boxOf, type PrefabModel } from "./models";
import { toThreePos, toThreeQuat } from "./coords";
import { Solids, type Solid } from "./solids";

interface Batch { prefab: string; model: PrefabModel; mesh: THREE.InstancedMesh; objects: number[] }

const _m = new THREE.Matrix4();
const _p = new THREE.Vector3();
const _q = new THREE.Quaternion();
const _s = new THREE.Vector3();
const _c = new THREE.Color();

/** Draws all level objects, one InstancedMesh per prefab. */
export class LevelView {
  readonly group = new THREE.Group();
  private batches = new Map<string, Batch>();
  private where: { batch: Batch; instance: number }[] = [];
  private selectionLines = new THREE.Group();
  private building: Promise<void> | null = null;
  /** Object ids hidden in the viewport (editor-only; not saved in the level). */
  readonly hidden = new Set<number>();
  /** Object ids that can't be selected (editor-only). */
  readonly locked = new Set<number>();
  /** Object ids temporarily not drawn (being reshaped in edit mode). */
  readonly suppressed = new Set<number>();
  /** Shapes made of many blocks, drawn as one. */
  readonly solids = new Solids();
  private readonly off = (id: number) => this.hidden.has(id) || this.suppressed.has(id);
  private readonly gone = { has: (id: number) => this.off(id) || this.solids.covers(id) };
  private wire = false;

  constructor() {
    this.group.name = "objects";
    this.selectionLines.name = "selection";
    this.group.add(this.solids.group);
  }

  /** Goes up whenever something drawn changes (shadows are only redone then). */
  version = 0;
  get selectionGroup(): THREE.Group { return this.selectionLines; }

  private turn = 0;
  /** Rebuild everything (after open, add, delete, duplicate, undo). */
  async rebuild(level: Level): Promise<void> {
    this.last = level;
    const mine = ++this.turn;
    const run = async () => {
      const models = new Map<string, PrefabModel>();
      await Promise.all([...new Set(level.objects.map((o) => o.prefab))].map(async (p) => models.set(p, await getModel(p))));
      if (mine !== this.turn) return; // the level changed again meanwhile: the newer call draws it
      const byPrefab = new Map<string, number[]>();
      level.objects.forEach((o, i) => {
        let list = byPrefab.get(o.prefab);
        if (!list) byPrefab.set(o.prefab, (list = []));
        list.push(i);
      });

      this.solids.sync(level);
      for (const b of this.batches.values()) { this.group.remove(b.mesh); b.mesh.dispose(); }
      this.batches.clear();
      this.where = new Array(level.objects.length);

      for (const [prefab, list] of byPrefab) {
        const model = models.get(prefab)!;
        const mesh = new THREE.InstancedMesh(model.geometry, model.material, list.length);
        mesh.name = prefab;
        mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
        mesh.castShadow = true;
        mesh.receiveShadow = true;
        const batch: Batch = { prefab, model, mesh, objects: list };
        list.forEach((objIndex, inst) => {
          this.where[objIndex] = { batch, instance: inst };
          writeInstance(mesh, inst, level.objects[objIndex]!, this.gone, this.mode !== "gray");
        });
        mesh.instanceMatrix.needsUpdate = true;
        if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
        mesh.computeBoundingSphere();
        this.dress(batch);
        this.batches.set(prefab, batch);
        this.group.add(mesh);
      }
      this.solids.draw(level, this.off);
      this.version++;
    };
    this.building = run();
    await this.building;
  }

  /** Fast path after moving/rotating/scaling/recoloring existing objects. */
  update(level: Level, indices: Iterable<number>): void {
    this.version++; this.last = level;
    const touched = new Set<Batch>(), list = [...indices];
    list.push(...this.solids.moved(level, list));
    for (const i of list) {
      const w = this.where[i];
      if (!w) continue;
      writeInstance(w.batch.mesh, w.instance, level.objects[i]!, this.gone, this.mode !== "gray");
      touched.add(w.batch);
    }
    for (const b of touched) {
      b.mesh.instanceMatrix.needsUpdate = true;
      if (b.mesh.instanceColor) b.mesh.instanceColor.needsUpdate = true;
      b.mesh.computeBoundingSphere();
    }
    this.solids.draw(level, this.off);
  }

  /** The shape object i is a block of, if it's shown as one. */
  solidAt(level: Level, i: number): Solid | undefined { return this.solids.of(level.objects[i]?.id); }
  /** Show shapes as one piece, or as the blocks they're made of. */
  setSolid(on: boolean): void {
    this.wantSolid = on;
    const now = on && this.mode !== "wire";
    if (now === this.solids.on) return;
    this.solids.on = now;
    if (!this.last) return;
    const ids = new Set(this.solids.list.flatMap((s) => s.ids));
    this.update(this.last, this.last.objects.map((_, i) => i).filter((i) => ids.has(this.last!.objects[i]!.id)));
  }
  private wantSolid = true;

  /** Nearest object under the ray, skipping hidden (and by default locked) objects and any in `exclude`. */
  pick(ray: THREE.Raycaster, level?: Level, opts: { exclude?: Set<number>; includeLocked?: boolean } = {}):
    { index: number; point: THREE.Vector3; normal: THREE.Vector3 | null } | null {
    const hits = ray.intersectObjects([...this.batches.values()].map((b) => b.mesh), false);
    const ok = (index: number) => { const id = level?.objects[index]?.id; return !opts.exclude?.has(index) && !(id !== undefined && (this.off(id) || (!opts.includeLocked && this.locked.has(id)))); };
    const solid = this.solids.hits(ray).find((h) => ok(h.index));
    for (const h of hits) {
      if (solid && solid.distance < h.distance) break;
      const b = this.batches.get(h.object.name);
      if (!b || h.instanceId === undefined) continue;
      const index = b.objects[h.instanceId]!;
      if (opts.exclude?.has(index)) continue;
      const id = level?.objects[index]?.id;
      if (id !== undefined && (this.gone.has(id) || (!opts.includeLocked && this.locked.has(id)))) continue;
      let normal: THREE.Vector3 | null = null;
      if (h.face) {
        const m = new THREE.Matrix4();
        b.mesh.getMatrixAt(h.instanceId, m);
        normal = h.face.normal.clone().transformDirection(m).normalize();
      }
      return { index, point: h.point, normal };
    }
    return solid ? { index: solid.index, point: solid.point, normal: solid.normal } : null;
  }

  /** The model's own bounding box (before position/rotation/scale). */
  localBox(prefab: string): THREE.Box3 | null {
    return this.batches.get(prefab)?.model.geometry.boundingBox ?? boxOf(prefab);
  }

  isHidden(level: Level, i: number): boolean { return this.hidden.has(level.objects[i]?.id ?? NaN); }
  isLocked(level: Level, i: number): boolean { return this.locked.has(level.objects[i]?.id ?? NaN); }

  private mode: "wire" | "gray" | "color" = "color";
  private last: Level | null = null;
  /** Outlines, plain gray, or the game's colors. */
  setMode(mode: "wire" | "gray" | "color"): void {
    const colors = (mode === "gray") !== (this.mode === "gray");
    this.mode = mode; this.wire = mode === "wire"; this.version++;
    for (const b of this.batches.values()) { if (colors) this.recolor(b); this.dress(b); }
    this.solids.gray = mode === "gray";
    this.setSolid(this.wantSolid);
    if (this.last) this.solids.draw(this.last, this.off);
  }
  private dress(b: Batch): void {
    const m = (this.mode === "gray" ? grayOf(b.model) : b.model.material) as THREE.MeshStandardMaterial;
    b.mesh.material = m; m.wireframe = this.wire;
  }
  private recolor(b: Batch): void {
    if (this.mode === "gray") { b.mesh.instanceColor = null; return; }
    if (this.last) b.objects.forEach((o, k) => writeColor(b.mesh, k, this.last!.objects[o]!));
    if (b.mesh.instanceColor) b.mesh.instanceColor.needsUpdate = true;
  }

  /** World-space oriented box corners of an object (for highlight and box select). */
  corners(level: Level, i: number): THREE.Vector3[] {
    const w = this.where[i];
    if (!w) return [];
    const bb = w.batch.model.geometry.boundingBox!;
    composeMatrix(level.objects[i]!, _m);
    const out: THREE.Vector3[] = [];
    for (const x of [bb.min.x, bb.max.x]) for (const y of [bb.min.y, bb.max.y]) for (const z of [bb.min.z, bb.max.z]) {
      out.push(new THREE.Vector3(x, y, z).applyMatrix4(_m));
    }
    return out;
  }

  center(level: Level, i: number): THREE.Vector3 {
    const c = this.corners(level, i);
    if (!c.length) return toThreePos(level.objects[i]!.position);
    return c.reduce((a, b) => a.add(b), new THREE.Vector3()).multiplyScalar(1 / c.length);
  }

  isPlaceholder(prefab: string): boolean {
    return this.batches.get(prefab)?.model.placeholder ?? false;
  }

  /** Redraw orange outlines around the selected objects (capped so huge selections stay fast). */
  showSelection(level: Level, selected: Set<number>, limit = 400): void {
    for (const c of this.selectionLines.children) (c as THREE.LineSegments).geometry.dispose();
    this.selectionLines.clear();
    const EDGES = [[0, 1], [0, 2], [0, 4], [1, 3], [1, 5], [2, 3], [2, 6], [3, 7], [4, 5], [4, 6], [5, 7], [6, 7]] as const;
    const pts: number[] = [];
    let n = 0;
    const done = new Set<Solid>();
    for (const i of selected) {
      const s = this.solidAt(level, i);
      if (s) { if (!done.has(s) && done.size < limit) { done.add(s); for (const [a, b] of s.segments()) pts.push(a.x, a.y, a.z, b.x, b.y, b.z); } continue; }
      if (n++ >= limit) break;
      const c = this.corners(level, i);
      if (c.length !== 8) continue;
      for (const [a, b] of EDGES) pts.push(c[a]!.x, c[a]!.y, c[a]!.z, c[b]!.x, c[b]!.y, c[b]!.z);
    }
    if (!pts.length) return;
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute(pts, 3));
    const lines = new THREE.LineSegments(g, new THREE.LineBasicMaterial({ color: 0xffb347, depthTest: false, transparent: true }));
    lines.renderOrder = 999;
    this.selectionLines.add(lines);
  }
}

export function composeMatrix(o: LevelObject, out: THREE.Matrix4): THREE.Matrix4 {
  return out.compose(toThreePos(o.position, _p), toThreeQuat(o.rotation, _q).normalize(), _s.set(o.scale[0], o.scale[1], o.scale[2]));
}

const ZERO = new THREE.Matrix4().makeScale(0, 0, 0);
function writeInstance(mesh: THREE.InstancedMesh, inst: number, o: LevelObject, hidden?: { has(id: number): boolean }, color = true): void {
  mesh.setMatrixAt(inst, hidden?.has(o.id) ? ZERO : composeMatrix(o, _m));
  if (color) writeColor(mesh, inst, o);
}
function writeColor(mesh: THREE.InstancedMesh, inst: number, o: LevelObject): void {
  if (o.color) _c.setRGB(o.color[0], o.color[1], o.color[2], THREE.SRGBColorSpace);
  else _c.setRGB(1, 1, 1);
  mesh.setColorAt(inst, _c);
}
const grays = new WeakMap<PrefabModel, THREE.Material>();
/** The model's plain gray look: same block edges, no picture, no color. */
function grayOf(model: PrefabModel): THREE.Material {
  let g = grays.get(model);
  if (!g) {
    const src = model.material as THREE.MeshStandardMaterial, m = src.clone();
    m.map = null; m.color.set(0xb4b4b4); m.onBeforeCompile = src.onBeforeCompile; m.customProgramCacheKey = src.customProgramCacheKey;
    grays.set(model, (g = m));
  }
  return g;
}
