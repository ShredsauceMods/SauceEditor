import { describe, it, expect } from "vitest";
import * as THREE from "three";
import { decomposeCell, type BoxOut } from "../src/geom/decompose";
import { findShape } from "../src/geom/findShape";
import { boxCorners8 } from "../src/geom/shapeIO";

const V = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);
const box = (x: number, y: number, z: number, w: number, h: number, l: number): BoxOut => ({ center: V(x + w / 2, y + h / 2, z + l / 2), q: new THREE.Quaternion(), size: V(w, h, l) });
const find = (boxes: BoxOut[]) => findShape(boxes, boxes.flatMap(boxCorners8));

const shapes: [string, THREE.Vector3[]][] = [
  ["ramp", [V(0, 0, 0), V(10, 0, 0), V(10, 4, 0), V(0, 0, 5), V(10, 0, 5), V(10, 4, 5)]],
  ["house", [0, 8].flatMap((z) => [V(0, 0, z), V(10, 0, z), V(10, 4, z), V(5, 7, z), V(0, 4, z)])],
  ["taper", [V(0, 0, 0), V(6, 0, 0), V(6, 0, 6), V(0, 0, 6), V(1.5, 3, 1.5), V(4.5, 3, 1.5), V(4.5, 3, 4.5), V(1.5, 3, 4.5)]],
  ["pyramid", [V(0, 0, 0), V(6, 0, 0), V(6, 0, 6), V(0, 0, 6), V(3, 5, 3)]],
  ["ramp with slanted sides", [V(0, 0, 0), V(8, 0, 0), V(8, 3, 1), V(8, 3, 5), V(0, 0, 6), V(8, 0, 6)]],
];
describe("findShape", () => {
  for (const [name, pts] of shapes) it(`${name}: finds the shape its boxes were made from`, () => {
    const turn = new THREE.Quaternion().setFromEuler(new THREE.Euler(0.2, 1.1, -0.3)), moved = pts.map((p) => p.clone().applyQuaternion(turn).add(V(300, 400, -700)));
    const found = find(decomposeCell(moved, { eps: 0.05 }))!;
    expect(found?.length).toBe(pts.length);
    for (const p of moved) expect(Math.min(...found.map((q) => q.distanceTo(p)))).toBeLessThan(0.01);
  });
  it("leaves things that aren't one solid shape alone", () => {
    const L = [box(0, 0, 0, 6, 2, 2), box(0, 0, 2, 2, 2, 4)];
    const doorway = [box(0, 0, 0, 2, 4, 1), box(4, 0, 0, 2, 4, 1), box(2, 3, 0, 2, 1, 1)];
    const table = [box(0, 3, 0, 6, 1, 6), box(0, 0, 0, 1, 3, 1), box(5, 0, 0, 1, 3, 1), box(0, 0, 5, 1, 3, 1), box(5, 0, 5, 1, 3, 1)];
    const walls = [box(0, 0, 0, 8, 4, 0.3), box(0, 0, 7.7, 8, 4, 0.3), box(0, 0, 0, 0.3, 4, 8), box(7.7, 0, 0, 0.3, 4, 8)];
    const room = [...walls, box(0, 3.7, 0, 8, 0.3, 8), box(0, 0, 0, 8, 0.3, 8)], hut = room.slice(0, 5);
    for (const boxes of [L, doorway, table, walls, room, hut]) expect(find(boxes)).toBeNull();
  });
});
