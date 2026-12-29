import * as THREE from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import { readTree, writeTree, type Level, type Tree } from "@sauce/format";
import { TERRAIN_HALF } from "./coords";
import { falloff, type BrushShape } from "./terrainTools";

/**
 * The terrain's trees. They aren't objects: a level keeps them in their own list, so they're planted
 * and removed with a brush. We have no tree model, so they're drawn as a simple pine.
 */
export const MAX_TREES = 5000;
const SPAN = 2 * TERRAIN_HALF;
type Ground = (x: number, z: number) => number | null;
interface Item { tree: Tree; bytes: Uint8Array; x: number; y: number; z: number }

function pine(): THREE.BufferGeometry {
  const paint = (g: THREE.BufferGeometry, c: number, y: number) => {
    g.translate(0, y, 0);
    const col = new THREE.Color(c), n = g.getAttribute("position").count, a = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) a.set([col.r, col.g, col.b], i * 3);
    g.setAttribute("color", new THREE.BufferAttribute(a, 3));
    return g;
  };
  return mergeGeometries([paint(new THREE.CylinderGeometry(0.22, 0.32, 2, 6), 0x5b4230, 1), ...[[2.3, 4, 3.4], [1.8, 3.6, 5.6], [1.2, 3.2, 8.4]].map(([r, h, y]) => paint(new THREE.ConeGeometry(r, h, 8), 0x2f5a3a, y!))])!;
}

export class Trees {
  readonly group = new THREE.Group();
  private items: Item[] = [];
  private mesh: THREE.InstancedMesh | null = null;
  private geo = pine();
  private mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.9, flatShading: true });
  get count(): number { return this.items.length; }

  load(level: Level): void {
    this.items = level.trees.map((bytes) => {
      const tree = readTree(bytes), [px, py, pz] = tree.position;
      return { tree, bytes, x: TERRAIN_HALF - px * SPAN, y: py * level.worldSize[1], z: pz * SPAN - TERRAIN_HALF };
    });
    this.draw();
  }
  look(mode: "wire" | "gray" | "color"): void {
    const colors = mode !== "gray";
    this.mat.wireframe = mode === "wire";
    if (this.mat.vertexColors !== colors) { this.mat.vertexColors = colors; this.mat.color.set(colors ? 0xffffff : 0x9a9a9a); this.mat.needsUpdate = true; }
  }
  private save(level: Level): void { level.trees = this.items.map((t) => t.bytes); this.draw(); }

  /** Plant around a point, keeping `gap` meters between trees. Returns how many were added. */
  plant(level: Level, at: THREE.Vector3, o: { radius: number; shape: BrushShape; gap: number; size: number; vary: number; tries: number; first: boolean }, ground: Ground): number {
    const near = this.items.filter((t) => Math.hypot(t.x - at.x, t.z - at.z) < o.radius * 1.5 + o.gap), kind = this.items[0]?.tree.prototype ?? 0;
    let n = 0;
    for (let k = 0; k < o.tries && this.items.length < MAX_TREES; k++) {
      const c = o.first && !k, dx = c ? 0 : (Math.random() * 2 - 1) * o.radius, dz = c ? 0 : (Math.random() * 2 - 1) * o.radius;
      if (Math.random() > falloff(dx, dz, o.radius, o.shape) && !c) continue;
      const x = at.x + dx, z = at.z + dz, y = ground(x, z);
      if (y === null || near.some((t) => Math.hypot(t.x - x, t.z - z) < o.gap)) continue;
      const v = () => Math.max(0.05, o.size * (1 + (Math.random() * 2 - 1) * o.vary)), h = v();
      const tree: Tree = { prototype: kind, color: [1, 1, 1], lightmapColor: [1, 1, 1], heightScale: h, widthScale: (h + v()) / 2, position: [(TERRAIN_HALF - x) / SPAN, y / level.worldSize[1], (z + TERRAIN_HALF) / SPAN] };
      const it = { tree, bytes: writeTree(tree), x, y, z };
      this.items.push(it); near.push(it); n++;
    }
    if (n) this.save(level);
    return n;
  }
  remove(level: Level, at: THREE.Vector3, radius: number, shape: BrushShape): number {
    const was = this.items.length;
    this.items = this.items.filter((t) => falloff(t.x - at.x, t.z - at.z, radius, shape) <= 0);
    if (this.items.length !== was) this.save(level);
    return was - this.items.length;
  }
  clear(level: Level): void { this.items = []; this.save(level); }
  /** The ground moved: trees go with it. `before` is the ground as it was. */
  follow(level: Level, before: Ground, now: Ground): void {
    let any = false;
    for (const t of this.items) {
      const a = before(t.x, t.z), b = now(t.x, t.z);
      if (a === null || b === null || Math.abs(a - b) < 1e-6) continue;
      t.y += b - a; t.tree.position[1] = t.y / level.worldSize[1]; t.bytes = writeTree(t.tree); any = true;
    }
    if (any) this.save(level);
  }

  private draw(): void {
    if (this.mesh && this.mesh.instanceMatrix.count < this.items.length) { this.group.remove(this.mesh); this.mesh.dispose(); this.mesh = null; }
    if (!this.mesh) {
      if (!this.items.length) return;
      this.mesh = new THREE.InstancedMesh(this.geo, this.mat, Math.max(64, Math.ceil(this.items.length * 1.5)));
      this.mesh.castShadow = this.mesh.receiveShadow = true;
      this.group.add(this.mesh);
    }
    const m = new THREE.Matrix4();
    this.items.forEach((t, i) => this.mesh!.setMatrixAt(i, m.makeScale(t.tree.widthScale, t.tree.heightScale, t.tree.widthScale).setPosition(t.x, t.y, t.z)));
    this.mesh.count = this.items.length;
    this.mesh.instanceMatrix.needsUpdate = true;
    this.mesh.computeBoundingSphere();
  }
}
