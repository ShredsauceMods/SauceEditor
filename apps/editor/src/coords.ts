import * as THREE from "three";
import type { Quat, Vec3 } from "@sauce/format";

// Shredsauce (Unity) uses left-handed coordinates; three.js is right-handed.
// We mirror the X axis: unity (x, y, z) <-> three (-x, y, z).
// Mirroring X maps a quaternion (x, y, z, w) to (x, -y, -z, w). The OBJ models were exported
// with the same X mirror, so meshes need no extra change.

export function toThreePos(p: Vec3, out = new THREE.Vector3()): THREE.Vector3 {
  return out.set(-p[0], p[1], p[2]);
}
export function fromThreePos(v: THREE.Vector3): Vec3 {
  return [-v.x, v.y, v.z];
}
export function toThreeQuat(q: Quat, out = new THREE.Quaternion()): THREE.Quaternion {
  return out.set(q[0], -q[1], -q[2], q[3]);
}
export function fromThreeQuat(q: THREE.Quaternion): Quat {
  return [q.x, -q.y, -q.z, q.w];
}

/** Unity-style Euler angles in degrees (applied Z, then X, then Y), as the game's inspector shows them. */
export function unityEuler(q: Quat): Vec3 {
  const e = new THREE.Euler().setFromQuaternion(new THREE.Quaternion(q[0], q[1], q[2], q[3]).normalize(), "YXZ");
  const d = THREE.MathUtils.radToDeg;
  return [round(d(e.x)), round(d(e.y)), round(d(e.z))];
}
export function unityQuatFromEuler(deg: Vec3): Quat {
  const r = THREE.MathUtils.degToRad;
  const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(r(deg[0]), r(deg[1]), r(deg[2]), "YXZ"));
  return [q.x, q.y, q.z, q.w];
}

const round = (v: number) => Math.round(v * 1000) / 1000;

/** Axis in three.js space for a Unity axis index (0 = X, 1 = Y, 2 = Z). */
export function threeAxis(i: number): THREE.Vector3 {
  return i === 0 ? new THREE.Vector3(-1, 0, 0) : i === 1 ? new THREE.Vector3(0, 1, 0) : new THREE.Vector3(0, 0, 1);
}

/** Terrain covers -1024..1024 on X and Z; heightmap rows run along Z. Confirmed from objects sitting on it. */
export const TERRAIN_HALF = 1024;
