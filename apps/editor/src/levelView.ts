import * as THREE from "three";
import type { Level, LevelObject } from "@sauce/format";
import { getModel, type PrefabModel } from "./models";
import { toThreePos, toThreeQuat } from "./coords";
import { BOX_EDGES } from "./snapping";
import type { Shade } from "./settings";
import { Solids } from "./solids";

interface Batch { model: PrefabModel; mesh: THREE.InstancedMesh; objects: number[] }

const _m = new THREE.Matrix4();
const _p = new THREE.Vector3();
const _q = new THREE.Quaternion();
const _s = new THREE.Vector3();
const _c = new THREE.Color();

/** One gray material for every object (it ignores their own colors), for the plain and wireframe views. */
function grayMaterial(color: number, wireframe: boolean): THREE.MeshStandardMaterial {
  const m = new THREE.MeshStandardMaterial({ color, roughness: 0.75, metalness: 0, side: THREE.DoubleSide, wireframe });
  m.onBeforeCompile = (s) => { s.fragmentShader = s.fragmentShader.replace("#include <color_fragment>", ""); };
  m.customProgramCacheKey = () => "gray";
  return m;
}
const SOLID = grayMaterial(0xa0a0a0, false), WIRE = grayMaterial(0xe0e0e0, true);

/** Draws all level objects, one InstancedMesh per prefab. */
export class LevelView {
  readonly group = new THREE.Group();
  private batches = new Map<string, Batch>();
  private where: { batch: Batch; instance: number }[] = [];
  private selectionLines = new THREE.Group();
  /** Object ids hidden in the viewport (editor-only; not saved in the level). */
  readonly hidden = new Set<number>();
  /** Object ids that can't be selected (editor-only). */
  readonly locked = new Set<number>();
  /** Object ids temporarily not drawn (being reshaped in edit mode). */
  readonly suppressed = new Set<number>();
  /** Shapes made of many boxes, drawn as one piece. */
  readonly solids = new Solids();
  private readonly out = (id: number) => this.hidden.has(id) || this.suppressed.has(id);
  private readonly gone = { has: (id: number) => this.out(id) || this.solids.covers(id) };
  private tinted = new Map<string, THREE.Material>();
  private shade: Shade = "game";

  constructor() {
    this.group.name = "objects";
    this.group.add(this.solids.group);
    this.selectionLines.name = "selection";
  }

  get selectionGroup(): THREE.Group { return this.selectionLines; }

  /** Rebuild everything (after open, add, delete, duplicate, undo). */
  async rebuild(level: Level): Promise<void> {
    const byPrefab = new Map<string, number[]>();
    level.objects.forEach((o, i) => {
      let list = byPrefab.get(o.prefab);
      if (!list) byPrefab.set(o.prefab, (list = []));
      list.push(i);
    });
    const models = new Map<string, PrefabModel>();
    await Promise.all([...byPrefab.keys()].map(async (p) => models.set(p, await getModel(p))));

    for (const b of this.batches.values()) { this.group.remove(b.mesh); b.mesh.dispose(); }
    this.batches.clear();
    this.solids.reindex(level);
    this.where = new Array(level.objects.length);

    for (const [prefab, list] of byPrefab) {
      const model = models.get(prefab)!;
      const mesh = new THREE.InstancedMesh(model.geometry, model.material, list.length);
      mesh.name = prefab;
      mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      const batch: Batch = { model, mesh, objects: list };
      list.forEach((objIndex, inst) => {
        this.where[objIndex] = { batch, instance: inst };
        writeInstance(mesh, inst, level.objects[objIndex]!, this.gone);
      });
      mesh.instanceMatrix.needsUpdate = true;
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
      mesh.computeBoundingSphere();
      mesh.material = this.materialFor(model);
      this.batches.set(prefab, batch);
      this.group.add(mesh);
    }
    this.placeSolids(level);
  }

  /** Fast path after moving/rotating/scaling/recoloring existing objects. */
  update(level: Level, indices: Iterable<number>): void {
    const touched = new Set<Batch>();
    for (const i of indices) {
      const w = this.where[i];
      if (!w) continue;
      writeInstance(w.batch.mesh, w.instance, level.objects[i]!, this.gone);
      touched.add(w.batch);
    }
    for (const b of touched) {
      b.mesh.instanceMatrix.needsUpdate = true;
      if (b.mesh.instanceColor) b.mesh.instanceColor.needsUpdate = true;
      b.mesh.computeBoundingSphere();
    }
    this.placeSolids(level);
  }
  private placeSolids(level: Level): void { this.solids.place(level, this.out, this.solidMaterial); }
  /** The material for a shape drawn as one piece: like its boxes, in their color. */
  readonly solidMaterial = (o: LevelObject): THREE.Material => {
    if (this.shade !== "game") return SOLID;
    const key = `${o.prefab}|${o.color}`;
    let m = this.tinted.get(key);
    if (!m) {
      const own = (this.batches.get(o.prefab)?.model.material as THREE.MeshStandardMaterial | undefined)?.clone() ?? new THREE.MeshStandardMaterial();
      if (o.color) own.color.multiply(_c.setRGB(o.color[0], o.color[1], o.color[2], THREE.SRGBColorSpace));
      this.tinted.set(key, (m = own));
    }
    return m;
  };

  /** Nearest object under the ray, skipping hidden (and by default locked) objects and any in `exclude`. */
  pick(ray: THREE.Raycaster, level?: Level, opts: { exclude?: Set<number>; includeLocked?: boolean } = {}):
    { index: number; point: THREE.Vector3; normal: THREE.Vector3 | null } | null {
    const hits = ray.intersectObjects([...this.batches.values()].map((b) => b.mesh), false);
    const solid = this.solids.hits(ray).find((h) => !opts.exclude?.has(h.index) && (opts.includeLocked || !level || !this.isLocked(level, h.index)));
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
    return solid ?? null;
  }

  /** The model's own bounding box (before position/rotation/scale). */
  localBox(prefab: string): THREE.Box3 | null {
    return this.batches.get(prefab)?.model.geometry.boundingBox ?? null;
  }

  isHidden(level: Level, i: number): boolean { return this.hidden.has(level.objects[i]?.id ?? NaN); }
  isLocked(level: Level, i: number): boolean { return this.locked.has(level.objects[i]?.id ?? NaN); }

  /** `solids`: show shapes made of many boxes as one piece. */
  setShade(shade: Shade, solids: boolean, level: Level | null): void {
    this.shade = shade;
    this.solids.on = solids;
    if (level) this.update(level, level.objects.keys());
    for (const b of this.batches.values()) b.mesh.material = this.materialFor(b.model);
  }
  private materialFor(model: PrefabModel): THREE.Material { return this.shade === "solid" ? SOLID : this.shade === "wire" ? WIRE : model.material; }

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

  /** The corners to measure and snap to: the shape's when the object is part of one, else its box's. */
  points(level: Level, i: number): THREE.Vector3[] { return this.solids.points(level, i) ?? this.corners(level, i); }
  /** Pairs of points that outline an object, or the whole shape it's part of. */
  outline(level: Level, i: number): THREE.Vector3[] {
    const e = this.solids.edges(level, i);
    if (e) return e;
    const c = this.corners(level, i);
    return c.length === 8 ? BOX_EDGES.flatMap(([a, b]) => [c[a]!, c[b]!]) : [];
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
    const pts: number[] = [], done = new Set<number>();
    let n = 0;
    for (const i of selected) {
      if (done.has(i)) continue;
      if (n++ >= limit) break;
      for (const m of this.solids.members(level, i) ?? []) done.add(m);
      for (const p of this.outline(level, i)) pts.push(p.x, p.y, p.z);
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
function writeInstance(mesh: THREE.InstancedMesh, inst: number, o: LevelObject, hidden?: { has(id: number): boolean }): void {
  mesh.setMatrixAt(inst, hidden?.has(o.id) ? ZERO : composeMatrix(o, _m));
  if (o.color) _c.setRGB(o.color[0], o.color[1], o.color[2], THREE.SRGBColorSpace);
  else _c.setRGB(1, 1, 1);
  mesh.setColorAt(inst, _c);
}
