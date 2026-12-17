import * as THREE from "three";
import type { Level, LevelObject } from "@sauce/format";
import { getModel, type PrefabModel } from "./models";
import { toThreePos, toThreeQuat } from "./coords";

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

  constructor() {
    this.group.name = "objects";
    this.selectionLines.name = "selection";
  }

  get selectionGroup(): THREE.Group { return this.selectionLines; }

  /** Rebuild everything (after open, add, delete, duplicate, undo). */
  async rebuild(level: Level): Promise<void> {
    const run = async () => {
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
          writeInstance(mesh, inst, level.objects[objIndex]!);
        });
        mesh.instanceMatrix.needsUpdate = true;
        if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
        mesh.computeBoundingSphere();
        this.batches.set(prefab, batch);
        this.group.add(mesh);
      }
    };
    this.building = run();
    await this.building;
  }

  /** Fast path after moving/rotating/scaling/recoloring existing objects. */
  update(level: Level, indices: Iterable<number>): void {
    const touched = new Set<Batch>();
    for (const i of indices) {
      const w = this.where[i];
      if (!w) continue;
      writeInstance(w.batch.mesh, w.instance, level.objects[i]!);
      touched.add(w.batch);
    }
    for (const b of touched) {
      b.mesh.instanceMatrix.needsUpdate = true;
      if (b.mesh.instanceColor) b.mesh.instanceColor.needsUpdate = true;
      b.mesh.computeBoundingSphere();
    }
  }

  /** Object index under the ray, or -1. */
  pick(ray: THREE.Raycaster): { index: number; point: THREE.Vector3 } | null {
    const hits = ray.intersectObjects([...this.batches.values()].map((b) => b.mesh), false);
    for (const h of hits) {
      const b = this.batches.get(h.object.name);
      if (b && h.instanceId !== undefined) return { index: b.objects[h.instanceId]!, point: h.point };
    }
    return null;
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
    for (const i of selected) {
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

function writeInstance(mesh: THREE.InstancedMesh, inst: number, o: LevelObject): void {
  mesh.setMatrixAt(inst, composeMatrix(o, _m));
  if (o.color) _c.setRGB(o.color[0], o.color[1], o.color[2], THREE.SRGBColorSpace);
  else _c.setRGB(1, 1, 1);
  mesh.setColorAt(inst, _c);
}
