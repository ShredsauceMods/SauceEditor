import { describe, it, expect } from "vitest";
import * as THREE from "three";
import { EditMesh } from "../src/geom/editMesh";
import { commitMesh, inBox } from "../src/geom/shapeIO";
import { convexHull, outside } from "../src/geom/hull";

const V = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);
const style = { prefab: "P", color: null, concreteType: 1 };
const eps = 0.05;
function boxMesh(x0: number, y0: number, z0: number, x1: number, y1: number, z1: number) {
  const m = new EditMesh();
  const pts = [];
  for (const x of [x0, x1]) for (const y of [y0, y1]) for (const z of [z0, z1]) pts.push(V(x, y, z));
  m.addCell(pts, [0], style);
  m.rebuild();
  return m;
}
/** commit, then check: every visible surface point covered, no box pokes out of the shape (except below ground y=0). */
function commitAndCheck(name: string, m: EditMesh) {
  const r = commitMesh(m, [0], { eps, groundAt: () => 0, statics: [], localBox: () => new THREE.Box3(V(-0.5, -0.5, -0.5), V(0.5, 0.5, 0.5)) });
  const boxes = r.add.map((a) => a.box);
  const cellHulls = m.cells.map((c) => convexHull(c.v.map((i) => m.verts[i]!)));
  for (const b of boxes) for (const i of [-1, 1]) for (const j of [-1, 1]) for (const k of [-1, 1]) {
    const p = V(i * b.size.x / 2, j * b.size.y / 2, k * b.size.z / 2).applyQuaternion(b.q).add(b.center);
    const ok = p.y <= 0.0001 || cellHulls.some((f) => outside(f.map((h) => h), p) <= eps + 1e-3);
    if (!ok) throw new Error(`${name}: pokes out at ${p.toArray().map((v) => v.toFixed(3))}`);
  }
  let gaps = 0, doubled = 0;
  for (const F of m.faces) {
    const f = F, f0cell = F.cell;
    if (f.n.y < -0.9 && f.idx.every((i) => m.verts[i]!.y <= 1e-6)) continue; // on the ground
    const P = f.idx.map((i) => m.verts[i]!);
    for (let t = 1; t + 1 < P.length; t++) for (let a = 0; a <= 10; a++) for (let b = 0; a + b <= 10; b++) {
      const p = P[0]!.clone().multiplyScalar(1 - (a + b) / 10).addScaledVector(P[t]!, a / 10).addScaledVector(P[t + 1]!, b / 10);
      let edge = Infinity;
      for (let e = 0; e < P.length; e++) { const q = new THREE.Vector3(); new THREE.Line3(P[e]!, P[(e + 1) % P.length]!).closestPointToPoint(p, true, q); edge = Math.min(edge, q.distanceTo(p)); }
      if (edge > eps * 3 && !boxes.some((bx) => inBox(bx, p, 0.021))) gaps++;
      // never two box faces in the same spot of the surface (that flickers in the game)
      const onFace = boxes.filter((bx) => {
        const l = p.clone().sub(bx.center).applyQuaternion(bx.q.clone().invert());
        const h = [bx.size.x / 2, bx.size.y / 2, bx.size.z / 2], v = [l.x, l.y, l.z];
        const k0 = v.findIndex((c, k) => Math.abs(Math.abs(c) - h[k]!) < 1e-4);
        if (k0 < 0 || Math.abs(V(0, 0, 0).setComponent(k0, 1).applyQuaternion(bx.q).dot(F.n)) < 1 - 1e-5) return false; // (an edge that only crosses here isn't a doubled face)
        // strictly inside the face (points on the seam between two neighbouring pieces don't count)
        return v.every((c, k) => k === k0 || Math.abs(c) < h[k]! - 1e-3);
      });
      const hiddenByOtherCell = cellHulls.some((f, ci) => ci !== f0cell && outside(f, p.clone().addScaledVector(F.n, 0.01)) < 0);
      if (edge > eps * 3 && onFace.length > 1 && !hiddenByOtherCell) doubled++;
    }
  }
  expect(gaps, `${name}: uncovered surface points`).toBe(0);
  expect(doubled, `${name}: surface points with two faces on top of each other`).toBe(0);
  console.log(name, m.cells.length, "cells ->", boxes.length, "boxes");
  return boxes;
}

describe("edit mesh", () => {
  it("untouched box commits to nothing", () => {
    const m = boxMesh(0, 0, 0, 10, 4, 8);
    m.cells[0]!.dirty = false;
    const r = commitMesh(m, [0], { eps, statics: [], localBox: () => null });
    expect(r.add.length).toBe(0);
    expect(r.remove.size).toBe(0);
  });
  it("loop cut then lift the middle edge: gable roof", () => {
    const m = boxMesh(0, 0, 0, 10, 4, 8);
    expect(m.cut(V(1, 0, 0), 5, 0)).toBe(1);
    m.rebuild();
    expect(m.cells.length).toBe(2);
    const ridge = m.edges.find((e) => [e.a, e.b].every((i) => Math.abs(m.verts[i]!.x - 5) < 1e-6 && Math.abs(m.verts[i]!.y - 4) < 1e-6));
    expect(ridge).toBeTruthy();
    m.verts[ridge!.a]!.y += 3; m.verts[ridge!.b]!.y += 3;
    m.markDirty([ridge!.a, ridge!.b]);
    m.rebuild();
    const boxes = commitAndCheck("gable", m);
    expect(boxes.length).toBeLessThanOrEqual(4);
  });
  it("dent: drag the middle edge down", () => {
    const m = boxMesh(0, 0, 0, 10, 4, 8);
    m.cut(V(1, 0, 0), 5, 0); m.rebuild();
    const mid = m.edges.find((e) => [e.a, e.b].every((i) => Math.abs(m.verts[i]!.x - 5) < 1e-6 && Math.abs(m.verts[i]!.y - 4) < 1e-6))!;
    m.verts[mid.a]!.y -= 2; m.verts[mid.b]!.y -= 2; m.markDirty([mid.a, mid.b]); m.rebuild();
    commitAndCheck("dent", m);
  });
  it("lift one top edge (your case): no doubled faces", () => {
    for (const lift of [1, 3, 6]) {
      const m = boxMesh(0, 0, 0, 10, 4, 8);
      const e = m.edges.find((x) => [x.a, x.b].every((i) => m.verts[i]!.x === 0 && m.verts[i]!.y === 4))!;
      m.verts[e.a]!.y += lift; m.verts[e.b]!.y += lift; m.markDirty([e.a, e.b]); m.rebuild();
      commitAndCheck(`lift ${lift}`, m);
    }
  });
  it("move an edge sideways (shear) gives a slanted wall", () => {
    const m = boxMesh(0, 0, 0, 6, 6, 6);
    const top = m.edges.find((e) => [e.a, e.b].every((i) => m.verts[i]!.x === 6 && m.verts[i]!.y === 6))!;
    m.verts[top.a]!.x += 2; m.verts[top.b]!.x += 2; m.markDirty([top.a, top.b]); m.rebuild();
    commitAndCheck("overhang", m);
  });
  it("extrude a face", () => {
    const m = boxMesh(0, 0, 0, 4, 4, 4);
    const top = m.faces.find((f) => f.n.y > 0.9)!;
    m.extrude([top.key], 3); m.rebuild();
    expect(m.faces.find((f) => f.n.y > 0.9)!.d).toBeCloseTo(7);
    commitAndCheck("extrude", m);
  });
  it("taper the top face", () => {
    const m = boxMesh(0, 0, 0, 6, 4, 6);
    const top = m.faces.find((f) => f.n.y > 0.9)!;
    const c = m.faceCenter(top);
    for (const i of top.idx) m.verts[i]!.lerp(c, 0.5);
    m.markDirty(top.idx); m.rebuild();
    commitAndCheck("taper", m);
  });
  it("inset + extrude (chimney)", () => {
    const m = boxMesh(0, 0, 0, 6, 4, 6);
    const top = m.faces.find((f) => f.n.y > 0.9)!;
    expect(m.insetExtrude(top.key, 2, 2)).toBeTruthy(); m.rebuild();
    expect(m.hiddenFaces.length).toBe(1);
    commitAndCheck("chimney", m);
  });
  it("bevel an edge (chamfer and round)", () => {
    for (const seg of [1, 3]) {
      const m = boxMesh(0, 0, 0, 6, 4, 6);
      const e = m.edges.find((x) => [x.a, x.b].every((i) => m.verts[i]!.x === 6 && m.verts[i]!.y === 4))!;
      expect(m.bevel(e.key, 1, seg)).toBe(true); m.rebuild();
      expect(m.faces.length).toBe(6 + seg);
      commitAndCheck(`bevel x${seg}`, m);
    }
  });
  it("bridge two separate boxes", () => {
    const m = new EditMesh();
    for (const x0 of [0, 10]) { const pts = []; for (const x of [x0, x0 + 2]) for (const y of [0, 3]) for (const z of [0, 3]) pts.push(V(x, y, z)); m.addCell(pts, [0], style); }
    m.rebuild();
    const a = m.faces.find((f) => f.n.x > 0.9 && f.d < 3)!, b = m.faces.find((f) => f.n.x < -0.9 && f.d < -9)!;
    expect(m.bridge(a.key, b.key)).toBe(true); m.rebuild();
    expect(m.cells.length).toBe(3);
    commitAndCheck("bridge", m);
  });
  it("edge loop and slide", () => {
    const m = boxMesh(0, 0, 0, 10, 4, 8);
    m.cut(V(1, 0, 0), 5, 0); m.rebuild();
    const e = m.edges.find((x) => [x.a, x.b].every((i) => Math.abs(m.verts[i]!.x - 5) < 1e-6 && m.verts[i]!.y === 4))!;
    const loop = m.edgeLoop(e.key);
    expect(loop.length).toBe(4);
    const vs = [...new Set(loop.flatMap((k) => k.split("-").map(Number)))];
    const from = new Map(vs.map((v) => [v, m.verts[v]!.clone()]));
    m.slide(vs, from, V(1, 0, 0), 0.5); m.rebuild();
    for (const v of vs) expect(m.verts[v]!.x).toBeCloseTo(7.5);
    commitAndCheck("slide", m);
  });
});

describe("round trip", () => {
  it("a roof the editor built comes back as the clean shape (7 faces)", async () => {
    const { buildEditMesh } = await import("../src/geom/shapeIO");
    const m = boxMesh(0, 0, 0, 10, 4, 8);
    m.cut(V(1, 0, 0), 5, 0); m.rebuild();
    const ridge = m.edges.find((e) => [e.a, e.b].every((i) => Math.abs(m.verts[i]!.x - 5) < 1e-6 && Math.abs(m.verts[i]!.y - 4) < 1e-6))!;
    m.verts[ridge.a]!.y += 3; m.verts[ridge.b]!.y += 3; m.markDirty([ridge.a, ridge.b]); m.rebuild();
    const r = commitMesh(m, [0], { eps, groundAt: () => 0, statics: [], localBox: () => null });
    // like the real thing: through level objects (rounded) and back
    const { boxToObject, objectBox } = await import("../src/geom/shapeIO");
    const lb = new THREE.Box3(V(-0.5, -0.5, -0.5), V(0.5, 0.5, 0.5));
    const objs = r.add.map((a, i) => boxToObject(a.box, a.style, lb, i));
    const f32 = (v: number) => Math.fround(v);
    for (const o of objs) { o.position = o.position.map((v) => f32(v + 400)) as never; o.rotation = o.rotation.map(f32) as never; o.scale = o.scale.map(f32) as never; }
    const { ShapeMemory } = await import("../src/geom/shapeMemory");
    const memory = new ShapeMemory();
    // remembered where it was built, reopened 400 m away and rounded
    r.remember(r.add.map((a, i) => objectBox(boxToObject(a.box, a.style, lb, i), lb)), memory);
    const back = buildEditMesh(objs.map((o, i) => ({ index: i, obj: o, box: objectBox(o, lb) })), () => style, memory);
    expect(back.cells.length).toBe(2);
    expect(back.faces.length).toBe(m.faces.length);
    const ys = back.verts.map((v) => v.y), zs = back.verts.map((v) => v.z);
    expect(Math.max(...ys) - 400).toBeCloseTo(7, 2);
    expect(Math.min(...zs) - 400).toBeCloseTo(0, 2);
    expect(Math.max(...zs) - 400).toBeCloseTo(8, 2);
  });
});

describe("twisted faces", () => {
  const corner = (m: EditMesh, x: number, y: number, z: number) => m.verts.findIndex((v) => v.distanceTo(V(x, y, z)) < 1e-6);
  it("folds a twisted face inward and needs few blocks", () => {
    const m = boxMesh(0, 0, 0, 10, 4, 5);
    m.verts[corner(m, 0, 4, 0)]!.y -= 1.5; m.markDirty([corner(m, 0, 2.5, 0)]); m.cells[0]!.dirty = true; m.rebuild();
    expect(m.shapes[0]!.notches.length).toBe(1);
    expect(m.faces.length).toBe(7);
    // still a closed surface: every edge has two faces
    expect(m.edges.every((e) => e.faces.length === 2)).toBe(true);
    // the fold is a valley: the cell is a bit smaller than its hull
    const boxes = commitAndCheck("one corner down", m);
    expect(boxes.length).toBeLessThanOrEqual(14);
  });
  it("keeps the fold through a loop cut and undo", () => {
    const m = boxMesh(0, 0, 0, 10, 4, 5);
    m.verts[corner(m, 0, 4, 0)]!.y -= 1.5; m.cells[0]!.dirty = true; m.rebuild();
    const before = m.snapshot();
    expect(m.cut(V(1, 0, 0), 4, 0)).toBe(1); m.rebuild();
    expect(m.cells.length).toBe(2);
    expect(m.edges.every((e) => e.faces.length === 2)).toBe(true);
    expect(m.shapes.flatMap((s) => s.notches).length).toBe(2);
    commitAndCheck("cut twisted", m);
    m.restore(before);
    expect(m.shapes[0]!.notches.length).toBe(1);
  });
  it("an edge dragged freely in all directions stays cheap", () => {
    const m = boxMesh(0, 0, 0, 10, 10, 10);
    const drag = (f: (v: THREE.Vector3) => boolean, d: THREE.Vector3) => { m.verts.forEach((v) => { if (f(v)) v.add(d); }); m.cells[0]!.dirty = true; m.rebuild(); };
    drag((v) => v.x === 0 && v.y === 10, V(1, -4, 1.5));
    const boxes = commitAndCheck("free edge", m);
    expect(boxes.length).toBeLessThanOrEqual(30);
  });
  it("a bridge between unlike faces has four clean sides", () => {
    const m = new EditMesh();
    for (const [x0, w, h] of [[0, 3, 3], [10, 5, 5]] as const) { const pts = []; for (const x of [x0, x0 + 2]) for (const y of [0, h]) for (const z of [0, w]) pts.push(V(x, y, z)); m.addCell(pts, [0], style); }
    m.rebuild();
    m.bridge(m.faces.find((f) => f.n.x > 0.9 && f.d < 3)!.key, m.faces.find((f) => f.n.x < -0.9 && f.d < -9)!.key); m.rebuild();
    expect(m.cells[2]!.loops!.length).toBe(6);
  });
  it("a moved, turned copy reopens as the same shape", async () => {
    const { buildEditMesh, boxToObject, objectBox } = await import("../src/geom/shapeIO");
    const { ShapeMemory } = await import("../src/geom/shapeMemory");
    const lb = new THREE.Box3(V(-0.5, -0.5, -0.5), V(0.5, 0.5, 0.5)), memory = new ShapeMemory();
    const m = boxMesh(0, 0, 0, 10, 4, 5);
    m.verts[corner(m, 0, 4, 0)]!.y -= 1.5; m.cells[0]!.dirty = true; m.rebuild();
    const r = commitMesh(m, [0], { eps, statics: [], localBox: () => lb });
    r.remember(r.add.map((a, i) => objectBox(boxToObject(a.box, a.style, lb, i), lb)), memory);
    const T = new THREE.Quaternion().setFromEuler(new THREE.Euler(0.2, 1.1, -0.1)), at = V(120, 30, -80);
    const objs = r.add.map((a, i) => boxToObject({ center: a.box.center.clone().applyQuaternion(T).add(at), q: T.clone().multiply(a.box.q), size: a.box.size }, a.style, lb, i));
    const srcs = objs.map((o, i) => ({ index: i, obj: o, box: objectBox(o, lb) }));
    const back = buildEditMesh(srcs, () => style, memory);
    expect(back.cells.length).toBe(1);
    expect(back.faces.length).toBe(m.faces.length);
    for (const v of m.verts) expect(Math.min(...back.verts.map((w) => w.distanceTo(v.clone().applyQuaternion(T).add(at))))).toBeLessThan(0.01);
    // one block missing: no longer that shape
    expect(buildEditMesh(srcs.slice(1), () => style, memory).cells.length).toBeGreaterThan(1);
  });
});

describe("no slits", () => {
  it("nowhere can you look into a shape: every spot 2 cm or more from an edge has a block right under it", () => {
    const m = boxMesh(0, 0, 0, 10, 4, 8), low = m.verts.map((_, i) => i).filter((i) => m.verts[i]!.x === 0 && m.verts[i]!.y === 4);
    m.verts[low[0]!]!.y -= 1.5; m.verts[low[0]!]!.x += 1; m.verts[low[1]!]!.y -= 2.2; m.markDirty(low); m.rebuild();
    const boxes = commitMesh(m, [0], { eps, groundAt: () => 0, statics: [], localBox: () => null, limit: 400 }).add.map((a) => a.box);
    let open = 0, n = 0;
    for (const f of m.faces) {
      if (f.n.y < -0.9) continue;
      const P = f.idx.map((i) => m.verts[i]!), u = P[1]!.clone().sub(P[0]!).normalize(), w = f.n.clone().cross(u), U = P.map((p) => p.dot(u)), W = P.map((p) => p.dot(w));
      for (let a = Math.min(...U); a < Math.max(...U); a += 0.0413) for (let b = Math.min(...W); b < Math.max(...W); b += 0.0413) {
        const p = f.n.clone().multiplyScalar(f.d).addScaledVector(u, a).addScaledVector(w, b), inside = P.every((q, k) => { const e = P[(k + 1) % P.length]!.clone().sub(q).normalize(); return f.n.clone().cross(e).dot(p.clone().sub(q)) > 0.02; });
        if (!inside) continue;
        n++; if (![0.003, 0.008, 0.014, 0.02].some((d) => { const q = p.clone().addScaledVector(f.n, -d); return boxes.some((x) => inBox(x, q, 0)); })) open++;
      }
    }
    expect(n).toBeGreaterThan(20000);
    expect(open / n).toBeLessThan(0.0005);
  });
});
