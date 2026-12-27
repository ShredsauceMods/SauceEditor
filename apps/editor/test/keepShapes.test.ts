import { describe, it, expect } from "vitest";
import * as THREE from "three";
import type { LevelObject } from "@sauce/format";
import { EditMesh, type CellStyle } from "../src/geom/editMesh";
import { boxToObject, buildEditMesh, commitMesh, objectBox, type SourceObj } from "../src/geom/shapeIO";
import { ShapeMemory } from "../src/geom/shapeMemory";
import { toThreePos, fromThreePos, toThreeQuat, fromThreeQuat } from "../src/coords";

const V = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);
const style: CellStyle = { prefab: "P", color: null, concreteType: 1 };
const lb = new THREE.Box3(V(-5, -5, -5), V(5, 5, 5)); // like the 10x10x10 cube
const opts = { eps: 0.05, statics: [], localBox: () => lb };

const block = (x0: number, y0: number, z0: number, x1: number, y1: number, z1: number) =>
  [x0, x1].flatMap((x) => [y0, y1].flatMap((y) => [z0, z1].map((z) => V(x, y, z))));
const square = (w: number, y: number) => [V(-w, y, -w), V(w, y, -w), V(-w, y, w), V(w, y, w)];
const taper = (w: number, h: number, top: number) => [...square(w, 0), ...square(w * top, h)];

function fakeStorage(): Pick<Storage, "getItem" | "setItem"> {
  const m = new Map<string, string>();
  return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => void m.set(k, v) };
}

/** What the editor does around edit mode, without the screen: objects in, objects out. */
class Editor {
  storage = fakeStorage();
  memory = new ShapeMemory(this.storage);
  objects: LevelObject[] = [];
  private nextId = 1;

  open(objs = this.objects): EditMesh {
    const srcs: SourceObj[] = objs.map((obj, index) => ({ index, obj, box: objectBox(obj, lb) }));
    return buildEditMesh(srcs, (o) => ({ prefab: o.prefab, color: o.color, concreteType: o.concreteType }), this.memory.recall(srcs));
  }
  done(mesh: EditMesh): number {
    const r = commitMesh(mesh, this.objects.map((_, i) => i), opts);
    const added = r.add.map((a) => boxToObject(a.box, a.style, lb, this.nextId++));
    this.memory.remember(r.parts.map((cells, k) => {
      const mine = added.filter((_, i) => r.add[i]!.part === k);
      return { cells, ids: mine.map((o) => o.id), boxes: mine.map((o) => objectBox(o, lb)) };
    }));
    this.objects = [...added, ...this.objects.filter((_, i) => !r.remove.has(i))];
    return this.objects.length;
  }
  make(...cells: THREE.Vector3[][]): number {
    const m = new EditMesh();
    for (const c of cells) m.addCell(c, [], style);
    m.rebuild();
    return this.done(m);
  }
  /** Close and reopen: storage and objects survive, with the 32-bit numbers a level file holds. */
  reload(): void {
    this.memory = new ShapeMemory(this.storage);
    const f = (a: number[]) => a.map(Math.fround) as never;
    this.objects = this.objects.map((o) => ({ ...o, position: f(o.position), rotation: f(o.rotation), scale: f(o.scale) }));
  }
  change(turn: THREE.Quaternion, scale: number, move: THREE.Vector3, objs = this.objects): LevelObject[] {
    return objs.map((o) => ({
      ...o, id: this.nextId++,
      position: fromThreePos(toThreePos(o.position).multiplyScalar(scale).applyQuaternion(turn).add(move)),
      rotation: fromThreeQuat(turn.clone().multiply(toThreeQuat(o.rotation))),
      scale: o.scale.map((s) => s * scale) as LevelObject["scale"],
    }));
  }
}

function nudge(m: EditMesh, near: THREE.Vector3, by: THREE.Vector3): void {
  const i = m.verts.reduce((best, p, k) => (p.distanceTo(near) < m.verts[best]!.distanceTo(near) ? k : best), 0);
  m.verts[i]!.add(by);
  m.markDirty([i]);
  m.rebuild();
}
/** The mesh has exactly these corner points (in any order). */
function expectCorners(m: EditMesh, pts: THREE.Vector3[], within = 1e-6): void {
  expect(m.verts.length).toBe(pts.length);
  for (const p of pts) expect(Math.min(...m.verts.map((v) => v.distanceTo(p)))).toBeLessThan(within);
}

describe("editing a finished shape again", () => {
  it("gives back the same cell, and nothing changes when nothing is edited", () => {
    const ed = new Editor(), pts = taper(1, 2, 0.5);
    expect(ed.make(pts)).toBeGreaterThan(5);
    const m = ed.open();
    expect(m.cells.length).toBe(1);
    expect(m.cells[0]!.dirty).toBe(false);
    expect(m.cells[0]!.style).toEqual(style);
    expectCorners(m, pts);
    const r = commitMesh(m, ed.objects.map((_, i) => i), opts);
    expect([r.add.length, r.remove.size]).toEqual([0, 0]);
  });

  it("edits in a row don't pile up boxes", () => {
    for (const pts of [taper(1, 2, 0.5), taper(3, 4, 0.5), block(-2, 0, -2, 2, 4, 2)]) {
      const ed = new Editor();
      ed.make(pts);
      let corners: THREE.Vector3[] = [];
      for (let k = 1; k <= 3; k++) {
        const m = ed.open();
        expect(m.cells.length).toBe(1);
        nudge(m, pts[7]!, V(0.3, 0.3, 0.3));
        corners = m.verts.map((v) => v.clone());
        ed.done(m);
      }
      expectCorners(ed.open(), corners);
      expect(ed.objects.length).toBeLessThanOrEqual(new Editor().make(corners)); // the same shape built in one go
    }
  }, 60000);

  it("works after moving, turning and scaling the boxes together", () => {
    const ed = new Editor(), pts = taper(1, 2, 0.5);
    ed.make(pts);
    const turn = new THREE.Quaternion().setFromEuler(new THREE.Euler(0.3, 1.1, -0.4));
    for (const scale of [1, 0.4, 3]) {
      const m = ed.open(ed.change(turn, scale, V(300, 40, -120)));
      expect(m.cells.length).toBe(1);
      expectCorners(m, pts.map((p) => p.clone().multiplyScalar(scale).applyQuaternion(turn).add(V(300, 40, -120))), 1e-3);
    }
  });

  it("works for a mirrored copy", () => {
    const ed = new Editor(), pts = taper(1, 2, 0.5);
    pts[7]!.add(V(2, 1, 0)); // lopsided, so a turned copy won't do
    ed.make(pts);
    const flip = (p: THREE.Vector3) => V(-p.x + 50, p.y, p.z);
    const mirrored = ed.objects.map((o) => {
      const b = objectBox(o, lb);
      const ax = [0, 1, 2].map((k) => { const a = V(0, 0, 0).setComponent(k, 1).applyQuaternion(b.q); return V(-a.x, a.y, a.z); });
      const q = new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(ax[0]!.negate(), ax[1]!, ax[2]!));
      return boxToObject({ center: flip(b.center), q, size: b.size }, style, lb, o.id);
    });
    const m = ed.open(mirrored);
    expect(m.cells.length).toBe(1);
    expectCorners(m, pts.map(flip), 1e-3);
  });

  it("tells a shape and its moved copy apart", () => {
    const ed = new Editor();
    ed.make(taper(1, 2, 0.5));
    const m = ed.open([...ed.objects, ...ed.change(new THREE.Quaternion(), 1, V(0.7, 0, 0))]);
    expect(m.cells.length).toBe(2);
  });

  it("works after a reload", () => {
    const ed = new Editor(), pts = taper(1, 2, 0.5).map((p) => p.add(V(700, 380, -900)));
    ed.make(pts);
    ed.reload();
    const m = ed.open();
    expect(m.cells.length).toBe(1);
    expectCorners(m, pts);
  });

  it("keeps cells that share corners connected after turning them", () => {
    const ed = new Editor(), a = taper(1, 2, 0.5);
    // a second taper on top, of another color so the two stay separate parts
    const b = [...a.slice(4), ...square(0.2, 5)];
    const m = new EditMesh();
    m.addCell(a, [], style);
    m.addCell(b, [], { ...style, color: [1, 0, 0] });
    m.rebuild();
    ed.done(m);
    const back = ed.open(ed.change(new THREE.Quaternion().setFromEuler(new THREE.Euler(0.3, 1.1, -0.4)), 1.7, V(300, 40, -120)));
    expect(back.cells.length).toBe(2);
    expect(back.verts.length).toBe(m.verts.length);
  });

  it("falls back to the boxes when the biggest is gone, moved away or recolored", () => {
    const ed = new Editor();
    ed.make(taper(1, 2, 0.5));
    const size = (o: LevelObject) => o.scale[0] * o.scale[1] * o.scale[2];
    const big = ed.objects.reduce((a, b) => (size(b) > size(a) ? b : a));
    const swap = (o: Partial<LevelObject>) => ed.objects.map((x) => (x === big ? { ...x, ...o } : x));
    const [x, y, z] = big.position;
    for (const objs of [ed.objects.filter((o) => o !== big), swap({ position: [x + 3, y, z] }), swap({ color: [1, 0, 0] })]) {
      expect(ed.open(objs).cells.length).toBeGreaterThan(1);
    }
  });

  it("survives broken or full storage", () => {
    const ed = new Editor();
    ed.memory = new ShapeMemory({ getItem: () => '[{"i":1}]', setItem: () => { throw new Error("full"); } });
    ed.make(taper(1, 2, 0.5));
    expect(ed.open().cells.length).toBe(1);
  });
});

describe("boxes that don't form one convex shape stay separate", () => {
  const cases = {
    "two separate boxes": [block(0, 0, 0, 2, 2, 2), block(5, 0, 0, 7, 2, 2)],
    "L shape": [block(0, 0, 0, 6, 2, 2), block(0, 2, 0, 2, 6, 2)],
    "wall with a doorway": [block(0, 0, 0, 4, 8, 1), block(6, 0, 0, 10, 8, 1), block(4, 5, 0, 6, 8, 1)],
  };
  for (const [name, cells] of Object.entries(cases)) it(name, () => {
    const ed = new Editor();
    ed.make(taper(1, 2, 0.5)); // something unrelated to remember
    ed.objects = [];
    expect(ed.make(...cells)).toBe(cells.length);
    expect(ed.open().cells.length).toBe(cells.length);
    ed.reload();
    expect(ed.open().cells.length).toBe(cells.length);
  });
});

describe("cells that still form one shape are built as one", () => {
  it("a loop cut that wasn't moved adds no boxes", () => {
    for (const pts of [taper(1, 2, 0.5), block(-2, 0, -2, 2, 4, 2)]) {
      const plain = new Editor().make(pts);
      const ed = new Editor(), m = new EditMesh();
      m.addCell(pts, [], style);
      m.rebuild();
      m.cut(V(1, 0, 0), 0.7, 0);
      m.cut(V(0, 0, 1), -0.4, 0);
      m.rebuild();
      expect(ed.done(m)).toBeLessThanOrEqual(plain);
      expect(m.cells.length).toBeGreaterThan(1); // only the boxes are joined, not the cells you edit
    }
  });
  it("cells of another style are left alone", () => {
    const m = new EditMesh();
    m.addCell(block(0, 0, 0, 2, 2, 2), [], style);
    m.addCell(block(2, 0, 0, 4, 2, 2), [], { ...style, color: [1, 0, 0] });
    expect(commitMesh(m, [], opts).add.length).toBe(2);
  });
});
