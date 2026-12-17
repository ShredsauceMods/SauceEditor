import * as THREE from "three";
import type { LevelObject } from "@sauce/format";
import { composeMatrix } from "./levelView";
import { toThreePos, fromThreePos, toThreeQuat } from "./coords";

/**
 * Blender-style face extrude and loop cut for box-shaped primitives.
 *
 * A Shredsauce level can only hold the game's objects (placed, rotated, scaled, tinted), so these
 * edits are done on whole boxes: stretching a box moves one face, extruding adds a new box on a
 * face, and a loop cut splits a box into several boxes. Everything is computed from the model's own
 * bounding box, so it also works for models whose pivot isn't in the middle.
 */

export interface Face { index: number; axis: number; sign: 1 | -1 }

/**
 * A slice of a box along one of its own axes, as a new object. t0..t1 are fractions of the box's
 * length along that axis: 0..1 is the whole box, 0..0.5 its first half, 1..1.25 a new piece
 * sticking out past the +face by a quarter of the length.
 */
export function slab(o: LevelObject, box: THREE.Box3, axis: number, t0: number, t1: number): LevelObject {
  if (t1 < t0) [t0, t1] = [t1, t0];
  const m = box.min.getComponent(axis), M = box.max.getComponent(axis);
  const len = M - m;
  const s = o.scale[axis]!;
  const s2 = s * (t1 - t0);
  const offset = m * s + t0 * len * s - m * s2; // along the model's own axis, in world units
  const dir = new THREE.Vector3().setComponent(axis, 1).applyQuaternion(toThreeQuat(o.rotation).normalize());
  const pos = toThreePos(o.position).addScaledVector(dir, offset);
  const scale = [...o.scale] as LevelObject["scale"];
  scale[axis] = s2;
  return {
    ...o,
    position: fromThreePos(pos),
    rotation: [...o.rotation],
    scale,
    color: o.color ? [...o.color] : null,
  };
}

/** World length of a box along one of its own axes. */
export function lengthAlong(o: LevelObject, box: THREE.Box3, axis: number): number {
  return (box.max.getComponent(axis) - box.min.getComponent(axis)) * Math.abs(o.scale[axis]!);
}

/** Which face of the box a world-space point lies on (closest face, measured in world units). */
export function faceAt(o: LevelObject, box: THREE.Box3, worldPoint: THREE.Vector3): { axis: number; sign: 1 | -1; local: THREE.Vector3 } {
  const inv = composeMatrix(o, new THREE.Matrix4()).invert();
  const p = worldPoint.clone().applyMatrix4(inv);
  let best = Infinity, axis = 1, sign: 1 | -1 = 1;
  for (let k = 0; k < 3; k++) {
    const s = Math.abs(o.scale[k]!);
    const dMax = Math.abs(p.getComponent(k) - box.max.getComponent(k)) * s;
    const dMin = Math.abs(p.getComponent(k) - box.min.getComponent(k)) * s;
    if (dMax < best) { best = dMax; axis = k; sign = 1; }
    if (dMin < best) { best = dMin; axis = k; sign = -1; }
  }
  return { axis, sign, local: p };
}

/** The 4 world-space corners of a face, in loop order. */
export function faceCorners(o: LevelObject, box: THREE.Box3, axis: number, sign: 1 | -1): THREE.Vector3[] {
  const [u, v] = [0, 1, 2].filter((k) => k !== axis) as [number, number];
  const fixed = sign > 0 ? box.max.getComponent(axis) : box.min.getComponent(axis);
  const mat = composeMatrix(o, new THREE.Matrix4());
  const pts: THREE.Vector3[] = [];
  for (const [a, b] of [[0, 0], [1, 0], [1, 1], [0, 1]] as const) {
    const p = new THREE.Vector3();
    p.setComponent(axis, fixed);
    p.setComponent(u, a ? box.max.getComponent(u) : box.min.getComponent(u));
    p.setComponent(v, b ? box.max.getComponent(v) : box.min.getComponent(v));
    pts.push(p.applyMatrix4(mat));
  }
  return pts;
}

/** Outward normal of a face in world space. */
export function faceNormal(o: LevelObject, axis: number, sign: 1 | -1): THREE.Vector3 {
  return new THREE.Vector3().setComponent(axis, sign * Math.sign(o.scale[axis] || 1)).applyQuaternion(toThreeQuat(o.rotation).normalize()).normalize();
}

/** The ring (4 corners) where a cut at fraction t along `axis` meets the box surface. */
export function cutRing(o: LevelObject, box: THREE.Box3, axis: number, t: number): THREE.Vector3[] {
  const [u, v] = [0, 1, 2].filter((k) => k !== axis) as [number, number];
  const c = box.min.getComponent(axis) + t * (box.max.getComponent(axis) - box.min.getComponent(axis));
  const mat = composeMatrix(o, new THREE.Matrix4());
  return ([[0, 0], [1, 0], [1, 1], [0, 1]] as const).map(([a, b]) => {
    const p = new THREE.Vector3();
    p.setComponent(axis, c);
    p.setComponent(u, a ? box.max.getComponent(u) : box.min.getComponent(u));
    p.setComponent(v, b ? box.max.getComponent(v) : box.min.getComponent(v));
    return p.applyMatrix4(mat);
  });
}

/**
 * Blender picks the loop from the edge nearest the cursor: the cut runs across that edge.
 * Given the hovered face and the cursor's local position, returns the axis to cut along.
 */
export function cutAxisFromHover(o: LevelObject, box: THREE.Box3, faceAxis: number, local: THREE.Vector3): number {
  const [u, v] = [0, 1, 2].filter((k) => k !== faceAxis) as [number, number];
  const frac = (k: number) => (local.getComponent(k) - box.min.getComponent(k)) / Math.max(1e-9, box.max.getComponent(k) - box.min.getComponent(k));
  const edgeDist = (k: number) => Math.min(frac(k), 1 - frac(k)) * lengthAlong(o, box, k);
  // Nearest edges are those at u = min/max when edgeDist(u) is smaller; they run along v, so cut along v.
  return edgeDist(u) < edgeDist(v) ? v : u;
}

/** Draws hover / selected faces and cut previews. */
export class FaceOverlay {
  readonly group = new THREE.Group();
  private hoverMesh: THREE.Mesh;
  private selMesh: THREE.Mesh;
  private rings: THREE.LineSegments;

  constructor() {
    const mk = (color: number, opacity: number) => {
      const g = new THREE.BufferGeometry();
      g.setAttribute("position", new THREE.Float32BufferAttribute(new Float32Array(12), 3));
      g.setIndex([0, 1, 2, 0, 2, 3]);
      const m = new THREE.Mesh(g, new THREE.MeshBasicMaterial({ color, transparent: true, opacity, side: THREE.DoubleSide, depthTest: false }));
      m.renderOrder = 998;
      m.visible = false;
      m.frustumCulled = false;
      return m;
    };
    this.hoverMesh = mk(0xffffff, 0.25);
    this.selMesh = mk(0xff8a3d, 0.45);
    this.rings = new THREE.LineSegments(new THREE.BufferGeometry(), new THREE.LineBasicMaterial({ color: 0xffd43b, depthTest: false, transparent: true }));
    this.rings.renderOrder = 999;
    this.rings.frustumCulled = false;
    this.group.add(this.hoverMesh, this.selMesh, this.rings);
  }

  private setQuad(m: THREE.Mesh, pts: THREE.Vector3[] | null): void {
    if (!pts) { m.visible = false; return; }
    const a = m.geometry.getAttribute("position") as THREE.BufferAttribute;
    pts.forEach((p, i) => a.setXYZ(i, p.x, p.y, p.z));
    a.needsUpdate = true;
    m.geometry.computeBoundingSphere();
    m.visible = true;
  }
  hover(pts: THREE.Vector3[] | null): void { this.setQuad(this.hoverMesh, pts); }
  selected(pts: THREE.Vector3[] | null): void { this.setQuad(this.selMesh, pts); }
  showRings(rings: THREE.Vector3[][]): void {
    const arr: number[] = [];
    for (const r of rings) for (let i = 0; i < 4; i++) { const a = r[i]!, b = r[(i + 1) % 4]!; arr.push(a.x, a.y, a.z, b.x, b.y, b.z); }
    this.rings.geometry.dispose();
    this.rings.geometry = new THREE.BufferGeometry();
    this.rings.geometry.setAttribute("position", new THREE.Float32BufferAttribute(arr, 3));
    this.rings.visible = arr.length > 0;
  }
  clear(): void { this.hover(null); this.selected(null); this.showRings([]); }
}
