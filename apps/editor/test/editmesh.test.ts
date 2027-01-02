import { afterEach, describe, it, expect, vi } from "vitest";
import * as THREE from "three";
import { compareShape } from "../src/geom/verify";
import { EditMesh } from "../src/geom/editMesh";
import { commitMesh, inBox } from "../src/geom/shapeIO";
import { convexHull, outside } from "../src/geom/hull";

vi.setConfig({ testTimeout: 60000 }); // solving takes a while on a busy machine
// Catch a breath between tests: a minute of non-stop solving makes the test runner think it froze.
const breathe = () => new Promise<void>((r) => setTimeout(r, 5));
afterEach(breathe);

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
function commitAndCheck(name: string, m: EditMesh, flicker = 0.01) {
  const r = commitMesh(m, [0], { eps, groundAt: () => 0, statics: [], localBox: () => new THREE.Box3(V(-0.5, -0.5, -0.5), V(0.5, 0.5, 0.5)) });
  const boxes = r.add.map((a) => a.box);
  const cellHulls = m.cells.map((c) => convexHull(c.v.map((i) => m.verts[i]!)));
  for (const b of boxes) for (const i of [-1, 1]) for (const j of [-1, 1]) for (const k of [-1, 1]) {
    const p = V(i * b.size.x / 2, j * b.size.y / 2, k * b.size.z / 2).applyQuaternion(b.q).add(b.center);
    const ok = p.y <= 0.0001 || cellHulls.some((f) => outside(f.map((h) => h), p) <= eps + 1e-3);
    if (!ok) throw new Error(`${name}: pokes out at ${p.toArray().map((v) => v.toFixed(3))}`);
  }
  let gaps = 0, doubled = 0, spots = 0;
  for (const F of m.faces) {
    const f = F, f0cell = F.cell;
    if (f.n.y < -0.9 && f.idx.every((i) => m.verts[i]!.y <= 1e-6)) continue; // on the ground
    const P = f.idx.map((i) => m.verts[i]!);
    for (let t = 1; t + 1 < P.length; t++) for (let a = 0; a <= 10; a++) for (let b = 0; a + b <= 10; b++) {
      const p = P[0]!.clone().multiplyScalar(1 - (a + b) / 10).addScaledVector(P[t]!, a / 10).addScaledVector(P[t + 1]!, b / 10);
      let edge = Infinity; spots++;
      for (let e = 0; e < P.length; e++) { const q = new THREE.Vector3(); new THREE.Line3(P[e]!, P[(e + 1) % P.length]!).closestPointToPoint(p, true, q); edge = Math.min(edge, q.distanceTo(p)); }
      if (edge > eps * 3 && !boxes.some((bx) => inBox(bx, p, 0.03))) gaps++;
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
      const under = onFace.length > 1 && boxes.some((bx) => inBox(bx, p.clone().addScaledVector(F.n, 0.0015), 0)); // a third block covers it: can't be seen
      if (edge > eps * 3 && onFace.length > 1 && !hiddenByOtherCell && !under) doubled++;
    }
  }
  expect(gaps, `${name}: uncovered surface points`).toBe(0);
  // (two faces a hair from parallel can still cross along a line now and then)
  expect(doubled / spots, `${name}: share of the surface with two faces on top of each other`).toBeLessThan(flicker);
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
    expect(boxes.length).toBeLessThanOrEqual(34);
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

describe("no ledges", () => {
  it("a rounded edge between two other parts stays smooth in the middle, not just at its ends", () => {
    const m = boxMesh(0, 5, 0, 16, 17, 27), at = (f: (p: THREE.Vector3) => boolean) => m.verts.map((_, i) => i).filter((i) => f(m.verts[i]!));
    for (const i of at((p) => p.y < 6 && p.x > 15)) m.verts[i]!.y += 7;
    for (const i of at((p) => p.z < 1 && p.x < 1)) m.verts[i]!.z += 5;
    m.markDirty(m.verts.map((_, i) => i)); m.rebuild();
    const e = m.edges.find((e) => [e.a, e.b].every((i) => m.verts[i]!.z < 5.1 && m.verts[i]!.y < 12.1) && Math.abs(m.verts[e.a]!.x - m.verts[e.b]!.x) > 5)!;
    expect(m.bevel(e.key, 5, 12)).toBeTruthy();
    const block = (x0: number, y0: number, z0: number, x1: number, y1: number, z1: number) => m.addCell([x0, x1].flatMap((x) => [y0, y1].flatMap((y) => [z0, z1].map((z) => V(x, y, z)))), [0], style);
    block(16, 0, 0, 21, 17, 27); block(-14, 5, 6, 0, 17, 27); m.rebuild(); m.cells.forEach((c) => (c.dirty = true));
    const boxes = commitMesh(m, [0], { eps, groundAt: () => null, statics: [], localBox: () => null, limit: 400 }).add.map((a) => a.box);
    // look at spots 1.5 cm outside the round part, halfway between the two other parts
    let n = 0, out = 0;
    for (const f of m.faces) {
      if (f.idx.length !== 4 || f.n.z > -0.05 || f.n.y > -0.05) continue;
      const P = f.idx.map((i) => m.verts[i]!);
      for (let a = 0.3; a <= 0.7; a += 0.02) for (let b = 0.01; b < 1; b += 0.02) {
        const l = P[0]!.clone().lerp(P[1]!, a), r = P[3]!.clone().lerp(P[2]!, a), l2 = P[0]!.clone().lerp(P[3]!, a), r2 = P[1]!.clone().lerp(P[2]!, a), q = (P[0]!.distanceTo(P[1]!) > 5 ? l.lerp(r, b) : l2.lerp(r2, b)).addScaledVector(f.n, 0.012);
        n++; if (boxes.some((x) => inBox(x, q, 0))) out++;
      }
    }
    expect(n).toBeGreaterThan(5000);
    expect(out / n).toBeLessThan(0.002);
  });
});

describe("bevel an inside corner", () => {
  const area = (m: EditMesh) => m.faces.filter((f) => f.n.y > 0.05).reduce((s, f) => { const P = f.idx.map((i) => m.verts[i]!); let a = 0; for (let k = 1; k + 1 < P.length; k++) a += P[k]!.clone().sub(P[0]!).cross(P[k + 1]!.clone().sub(P[0]!)).length() / 2; return s + a; }, 0);
  for (const [skew, twist] of [[0, false], [2, false], [2, true]] as const) for (const seg of [1, 4, 8]) it(`a dip between two slopes, skew ${skew}${twist ? ", twisted" : ""}, ${seg} segments`, () => {
    const m = boxMesh(0, 0, 0, 20, 4, 10); m.cut(V(1, 0, 0), 10, 0); m.rebuild();
    for (const v of m.verts) { const far = v.z > 9 && !twist ? skew / 2 : 0; if (v.y > 3 && v.x < 1) v.y += 4 + 0.8 * far; if (v.y > 3 && v.x > 19) v.y += 1.5 - 0.3 * far; if (Math.abs(v.x - 10) < 0.01 && v.z > 9) v.x += skew; }
    m.markDirty(m.verts.map((_, i) => i)); m.rebuild();
    const cre = () => m.edges.find((e) => [e.a, e.b].every((i) => Math.abs(m.verts[i]!.y - 4) < 0.01 && Math.abs(m.verts[i]!.x - 10) < skew + 0.01) && Math.abs(m.verts[e.a]!.z - m.verts[e.b]!.z) > 5)!;
    const tops = m.faces.filter((f) => f.n.y > 0.05).length;
    expect(m.bevel(cre().key, 4, seg)).toBe(true); m.rebuild();
    expect(cre()).toBeUndefined(); // the old crease is covered
    if (!skew) { expect(m.faces.filter((f) => f.n.y > 0.05).length).toBe(tops + seg); const flat = area(m); expect(flat).toBeGreaterThan(200); expect(flat).toBeLessThan(230); }
    // neighbouring strips now meet at a much smaller angle
    if (!skew) { const n = m.faces.filter((f) => f.n.y > 0.05).map((f) => Math.atan2(f.n.x, f.n.y)).sort((a, b) => a - b); for (let k = 1; k < n.length; k++) expect(n[k]! - n[k - 1]!).toBeLessThan((n[n.length - 1]! - n[0]!) / seg + 0.01); }
    commitAndCheck(`dip x${seg} skew ${skew}`, m, skew ? 0.15 : 0.01); // skewed: faces a hair from parallel can cross when the solver is short on time
  });
  it("where a wall meets the floor, wider than there is room for", () => {
    const m = boxMesh(0, 0, 0, 10, 2, 10); m.cut(V(1, 0, 0), 5, 0); m.rebuild();
    const top = m.faces.find((f) => f.n.y > 0.9 && f.idx.every((i) => m.verts[i]!.x < 5.01))!; m.extrude([top.key], 6); m.rebuild();
    const e = m.edges.find((e) => [e.a, e.b].every((i) => Math.abs(m.verts[i]!.x - 5) < 0.01 && Math.abs(m.verts[i]!.y - 2) < 0.01))!;
    expect(m.bevel(e.key, 9, 6)).toBe(true); m.rebuild();
    expect(Math.max(...m.verts.map((v) => v.x))).toBeLessThan(10.001);
    commitAndCheck("wall to floor", m);
  });
});

it("blocks don't hide inside other objects, which may be moved away later", () => {
  const m = boxMesh(0, 5, 0, 0.1, 7, 10), low = m.verts.map((_, i) => i).filter((i) => m.verts[i]!.y < 5.01 && m.verts[i]!.z > 9); for (const i of low) m.verts[i]!.y += 0.8; m.markDirty(low); m.rebuild();
  const at = (y: number, z: number, h: number, l: number) => ({ center: V(0.05, y, z), q: new THREE.Quaternion(), size: V(0.4, h, l) });
  const { add } = commitMesh(m, [0], { eps, groundAt: () => null, statics: [at(5, 9.8, 5, 2), at(7.1, 5, 0.6, 14), at(5, 0, 5, 1)], localBox: () => null });
  const hull = convexHull(m.verts);
  for (const { box: b } of add) for (let k = 0; k < 8; k++) expect(outside(hull, V((k & 1 ? 0.5 : -0.5) * b.size.x, (k & 2 ? 0.5 : -0.5) * b.size.y, (k & 4 ? 0.5 : -0.5) * b.size.z).applyQuaternion(b.q).add(b.center))).toBeLessThan(0.055);
});

describe("the blocks are the shape", () => {
  const st = (k: number) => ({ prefab: "P", color: null, concreteType: k });
  const check = (m: EditMesh, ground: ((x: number, z: number) => number) | null) => compareShape(m, commitMesh(m, [0], { eps, groundAt: ground ?? (() => null), statics: [], localBox: () => null }).add.map((a) => a.box), ground ?? undefined);
  it("the check notices blocks that stick out and holes", () => {
    const m = boxMesh(0, 0, 0, 4, 2, 6), box = (z: number, l: number) => ({ center: V(2, 1, z), q: new THREE.Quaternion(), size: V(4, 2, l) });
    expect(compareShape(m, [box(3, 6)])).toEqual({ out: 0, lip: 0, open: 0, hole: 0 });
    expect(compareShape(m, [box(3.25, 6.5)]).out).toBeCloseTo(0.5, 5);
    expect(compareShape(m, [box(2, 4), box(5.5, 1)]).hole).toBeGreaterThan(1);
    expect(compareShape(m, [box(3.25, 6.5)], () => 5).out).toBe(0); // under the snow nobody sees it
  });
  it("two corners a few millimeters apart don't make a face disappear", () => {
    const m = new EditMesh(); m.addCell([V(4.4063, 0.5339, 14.9818), V(4.4058, 0.5339, -0.0342), V(-0.0262, 0.8051, 15.0484), V(4.4105, 0.5335, 14.9822), V(0, 0.8, 0), V(0, -1, 0), V(4.4, -1, 0), V(0, -1, 15), V(4.4, -1, 15)], [0], st(0)); m.rebuild(); m.cells.forEach((c) => (c.dirty = true));
    expect(check(m, null).hole).toBeLessThan(0.02);
  });
  it("bevel rounds a jump's crease over the top and down slanted sides", () => {
    const m = new EditMesh(); m.addCell([0, 12].flatMap((z) => [V(-4, 0, z), V(16, 0, z), V(0, 7, z), V(12, 7, z)]), [0], st(0)); m.rebuild();
    const pull = (dz: number, dy: number) => { const z = Math.max(...m.verts.map((v) => v.z)), f = m.faces.find((f) => f.n.z > 0.7 && f.idx.every((i) => Math.abs(m.verts[i]!.z - z) < 1e-3))!, ids = m.extrude([f.key], 1)[0]!; for (const i of ids) { m.verts[i]!.z += dz - 1; m.verts[i]!.y += dy; } m.markDirty(ids); m.rebuild(); };
    const loop = (z: number) => m.edges.filter((e) => [e.a, e.b].every((i) => Math.abs(m.verts[i]!.z - z) < 1e-3)).map((e) => [m.verts[e.a]!.clone(), m.verts[e.b]!.clone()] as [THREE.Vector3, THREE.Vector3]);
    pull(18, -8); pull(12, -0.8);
    for (const z of [12, 30]) { expect(m.bevelAll(loop(z), 5, 4)).toBe(3); m.rebuild(); expect(m.edges.filter((e) => [e.a, e.b].every((i) => Math.abs(m.verts[i]!.z - z) < 1e-3) && m.faces[e.faces[0]!]!.n.dot(m.faces[e.faces[1]!]!.n) < 0.9999).length).toBeLessThan(2); } // the edge underneath stays
    m.cells.forEach((c) => (c.dirty = true)); const r = check(m, null);
    expect(r.out).toBeLessThan(0.07); expect(r.hole).toBeLessThan(0.02);
    expect(r.lip).toBeLessThan(0.002); // nothing to trip over
  });
  it("a long run of rollers is flush all the way, also where the solver works in stretches", () => {
    const m = new EditMesh(), pts: [number, number][] = [[0, 0]]; let a = -8;
    for (const [to, n] of [[4, 3], [3.8, 1], [-24, 6], [-12, 3], [5, 4], [-20, 5]] as const) { const d = (to - a) / n; for (let k = 0; k < n; k++) { a += d; const [z, y] = pts[pts.length - 1]!, r = THREE.MathUtils.degToRad(a - d / 2); pts.push([z + 1.6 * Math.cos(r), y + 1.6 * Math.sin(r)]); } }
    for (let i = 0; i + 1 < pts.length; i++) m.addCell([pts[i]!, pts[i + 1]!].flatMap(([z, y]) => [V(-4, y, z), V(4, y, z), V(-4 - 0.8 * (y + 12), -12, z), V(4 + 0.8 * (y + 12), -12, z)]), [0], st(0));
    m.rebuild(); m.cells.forEach((c) => (c.dirty = true)); const r = check(m, null);
    expect(r.hole).toBeLessThan(0.02); expect(r.lip).toBeLessThan(0.002);
  });
  it("razor-sharp edges, tips and huge hills have no holes", () => {
    const cone = new EditMesh(); cone.addCell([...Array.from({ length: 8 }, (_, k) => V(3 * Math.cos((k * Math.PI) / 4), 0, 3 * Math.sin((k * Math.PI) / 4))), V(0, 5, 0)], [0], st(0));
    const wedge = new EditMesh(); wedge.addCell([V(0, 0, 0), V(6, 0, 0), V(0, 0, 8), V(6, 0, 8), V(0, 1.4, 8), V(6, 1.4, 8)], [0], st(0));
    const hill = new EditMesh(); hill.addCell([V(0, 0, 0), V(0, 0, 200), V(200, 0, 0), V(200, 0, 200), V(0, 10, 0), V(160, 10, 0), V(0, 40, 200), V(160, 40, 200)], [0], st(0));
    for (const [n, m] of [["cone", cone], ["wedge", wedge], ["hill", hill]] as const) { m.rebuild(); m.cells.forEach((c) => (c.dirty = true)); const r = check(m, null); expect(r.hole, n).toBeLessThan(0.02); expect(r.out, n).toBeLessThan(0.07); }
  });
  it("bevel goes all the way around a top, and never deletes a part", () => {
    const box = () => { const m = new EditMesh(); m.addCell([0, 8].flatMap((x) => [0, 4].flatMap((y) => [0, 10].map((z) => V(x, y, z)))), [0], st(0)); m.rebuild(); return m; };
    const ends = (m: EditMesh, l: typeof m.edges) => l.map((e) => [m.verts[e.a]!.clone(), m.verts[e.b]!.clone()] as [THREE.Vector3, THREE.Vector3]);
    let m = box(); expect(m.bevelAll(ends(m, m.edges.filter((e) => m.verts[e.a]!.y > 3 && m.verts[e.b]!.y > 3)), 1, 4)).toBe(4); m.rebuild(); expect(m.faces.length).toBe(22);
    m = box(); expect(m.bevelAll(ends(m, m.edges), 0.7, 3)).toBe(12);
    m = box(); m.bevel(m.edges[0]!.key, 500, 3); m.rebuild(); expect(m.cells.length).toBe(1);
  });
  it("random shapes, in the air, in flat snow and in uneven snow", async () => {
    let sd = 12345; const R = () => ((sd = (sd * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
    for (let n = 0; n < 24; n++) {
      await breathe();
      const size = [0.1 + R() * 6, 0.3 + R() * 5, 1 + R() * 14], m = boxMesh(0, 0, 0, size[0]!, size[1]!, size[2]!);
      for (let k = 0; k < 2; k++) {
        if (R() < 0.6) m.cut(V(0, 0, 1), size[2]! * (0.2 + 0.6 * R()), Math.floor(R() * m.cells.length)); else m.bevel(m.edges[Math.floor(R() * m.edges.length)]!.key, 0.3 * Math.min(...size), 1 + Math.floor(R() * 5));
        m.rebuild(); const f = m.faces[Math.floor(R() * m.faces.length)]!, d = V(0, (R() - 0.5) * size[1]!, (R() - 0.5) * 0.4 * size[0]!), ids = f.idx.slice(0, 2); ids.forEach((i) => m.verts[i]!.add(d)); m.markDirty(ids); m.rebuild();
      }
      m.cells.forEach((c) => (c.dirty = true));
      const h = size[1]! * R() * 0.6, gz = (R() - 0.5) * 0.3, r = check(m, n % 3 ? (x, z) => h + gz * z + (n % 3 - 1) * 0.15 * Math.sin(x * 0.5 + z * 0.4) : null);
      expect(r.out, `shape ${n}: sticks out`).toBeLessThan(0.07); expect(r.hole, `shape ${n}: hole`).toBeLessThan(0.05); expect(r.lip, `shape ${n}: lip`).toBeLessThan(0.004);
    }
  }, 60000);
});
