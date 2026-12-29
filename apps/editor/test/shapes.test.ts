import { describe, expect, it } from "vitest";
import * as THREE from "three";
import { EditMesh } from "../src/geom/editMesh";
import { commitMesh } from "../src/geom/shapeIO";
import { ShapeMemory } from "../src/geom/shapeMemory";
import type { BoxOut } from "../src/geom/decompose";

const V = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z), style = { prefab: "c", color: null, concreteType: 0 };
const corners = (x0: number, x1: number) => [x0, x1].flatMap((x) => [0, 4].flatMap((y) => [0, 5].map((z) => V(x, y, z))));
const ctx = { eps: 0.05, statics: [], localBox: () => null, limit: 200, refRotation: () => new THREE.Quaternion() };
const lower = (m: EditMesh, x: number) => { const ids = m.verts.map((_, i) => i).filter((i) => Math.abs(m.verts[i]!.x - x) < 1e-6 && m.verts[i]!.y > 3); for (const i of ids) m.verts[i]!.y -= 2; m.markDirty(ids); m.rebuild(); };
const boxesOf = (r: ReturnType<typeof commitMesh>) => r.add.map((a) => a.box);

describe("which blocks make one shape", () => {
  it("parts of one block stay together, two blocks stay two", () => {
    const one = new EditMesh(); one.addCell(corners(0, 10), [0], style); one.rebuild(); one.cut(V(1, 0, 0), 5, 0); one.rebuild(); lower(one, 0);
    const a = new ShapeMemory(), r = commitMesh(one, [0], ctx); r.remember(boxesOf(r), a);
    expect(a.find(boxesOf(r)).map((f) => f.at.length)).toEqual([r.add.length]);
    const two = new EditMesh(); two.addCell(corners(0, 10), [0], style); two.addCell(corners(10, 20), [1], style); two.rebuild(); lower(two, 0); lower(two, 20);
    const b = new ShapeMemory(), s = commitMesh(two, [0, 1], ctx); s.remember(boxesOf(s), b);
    expect(b.find(boxesOf(s)).length).toBe(2);
  });
  it("finds copies that were moved and turned, not ones that changed", () => {
    const m = new EditMesh(); m.addCell(corners(0, 10), [0], style); m.rebuild(); lower(m, 0);
    const mem = new ShapeMemory(), r = commitMesh(m, [0], ctx), boxes = boxesOf(r); r.remember(boxes, mem);
    const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(0.3, 1.1, -0.2)), copy = boxes.map((b): BoxOut => ({ center: b.center.clone().applyQuaternion(q).add(V(100, 5, -40)), q: q.clone().multiply(b.q), size: b.size.clone() }));
    expect(mem.find([...boxes, ...copy]).length).toBe(2);
    copy[0]!.center.x += 0.1;
    expect(mem.find([...boxes, ...copy]).length).toBe(1);
    expect(mem.find(boxes, () => true).length).toBe(0);
  });
});
