import { describe, it, expect } from "vitest";
import * as THREE from "three";
import type { LevelObject } from "@sauce/format";
import { buildEditMesh, commitMesh, objectBox } from "../src/geom/shapeIO";

const lb = new THREE.Box3(new THREE.Vector3(-5, -5, -5), new THREE.Vector3(5, 5, 5));
const block = (y: number, over: Partial<LevelObject>): LevelObject => ({
  id: y, prefab: "Objects/Primitives/10x10x10 cube", position: [0, y, 0], rotation: [0, 0, 0, 1], scale: [0.4, 0.1, 0.4],
  flag: 1, color: null, concreteType: 0, data: null, ...over,
});
const build = (objs: LevelObject[]) => buildEditMesh(
  objs.map((obj, index) => ({ index, obj, box: objectBox(obj, lb) })),
  (o) => ({ prefab: o.prefab, color: o.color, concreteType: o.concreteType }),
);

describe("edit mode keeps each block's look", () => {
  it("doesn't merge touching blocks of different colors", () => {
    const m = build([block(100, { color: [1, 0, 0] }), block(101, { color: [0, 0, 1] })]);
    expect(m.cells.length).toBe(2);
    m.cells.forEach((c) => { c.dirty = true; });
    const { add } = commitMesh(m, [0, 1], { eps: 0.05, statics: [], localBox: () => lb });
    expect(new Set(add.map((a) => JSON.stringify(a.style.color)))).toEqual(new Set(["[1,0,0]", "[0,0,1]"]));
  });
  it("doesn't merge different materials or concrete types", () => {
    expect(build([block(100, {}), block(101, { prefab: "Objects/Primitives/10x10x10 concrete" })]).cells.length).toBe(2);
    expect(build([block(100, { concreteType: 1 }), block(101, { concreteType: 2 })]).cells.length).toBe(2);
  });
  it("still merges matching blocks into one clean shape", () => {
    expect(build([block(100, { color: [1, 0, 0] }), block(101, { color: [1, 0, 0] })]).cells.length).toBe(1);
  });
});
