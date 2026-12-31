import * as THREE from "three";
import { packBox, unpackBox, type PackedBox } from "./jobs";
import type { BoxOut } from "./decompose";

/**
 * A level file only holds blocks. To reopen a shape exactly as it was drawn, the editor remembers
 * which blocks each shape turned into. A shape is found again by its blocks' sizes and how they sit
 * next to each other, so it still works after moving, turning or copying it.
 */
export interface MemCell { v: number[]; loops: number[][]; style: number }
export interface ShapeMem {
  boxes: PackedBox[]; styles: number[]; cells: MemCell[];
  /** How the shape is turned (x, y, z, w), so its size and arrows line up with it. */
  frame?: number[];
  /** The precision its blocks were made with. */
  eps?: number;
}
export interface Found { mem: ShapeMem; /** which candidate each remembered box is */ at: number[]; place: THREE.Matrix4 }

const MAX = 2000;
export class ShapeMemory {
  private list: ShapeMem[] = [];
  /** Goes up when a shape is added. */
  version = 0;
  onChange: (list: ShapeMem[]) => void = () => {};
  load(list: unknown): void { if (Array.isArray(list)) { this.version++; this.list = (list as ShapeMem[]).filter((m) => m?.boxes?.length && m.cells?.length && m.styles?.length === m.boxes.length).concat(this.list).slice(-MAX); } }
  add(m: ShapeMem): void { this.version++; this.list.push(m); if (this.list.length > MAX) this.list.splice(0, this.list.length - MAX); this.onChange(this.list); }
  /** Shapes that are completely among these boxes (each box used once, newest shape first). `skip` leaves boxes out. */
  find(boxes: BoxOut[], skip: (i: number) => boolean = () => false): Found[] {
    const free = new Set<number>(), out: Found[] = [], bySize = new Map<number, number[]>(), STEP = 0.02;
    boxes.forEach((b, i) => {
      if (skip(i)) return;
      free.add(i);
      const k = Math.round((b.size.x + b.size.y + b.size.z) / STEP); let l = bySize.get(k); if (!l) bySize.set(k, (l = [])); l.push(i);
    });
    const like = (m: PackedBox): number[] => { const k = Math.round((m[7] + m[8] + m[9]) / STEP); return [k - 1, k, k + 1].flatMap((x) => bySize.get(x) ?? []).filter((i) => free.has(i) && same(boxes[i]!, m, 1e-3)); };
    const same = (b: BoxOut, m: PackedBox, t: number) => Math.abs(b.size.x - m[7]) < t && Math.abs(b.size.y - m[8]) < t && Math.abs(b.size.z - m[9]) < t;
    for (let k = this.list.length - 1; k >= 0 && free.size; k--) {
      const mem = this.list[k]!;
      if (mem.boxes.length > free.size) continue;
      const first = like(mem.boxes[0]!);
      if (!first.length) continue;
      const rest = mem.boxes.map(like);
      for (const i of first) {
        const b = boxes[i]!;
        if (!free.has(i)) continue;
        const m0 = unpackBox(mem.boxes[0]!), one = new THREE.Vector3(1, 1, 1);
        const place = new THREE.Matrix4().compose(b.center, b.q, one).multiply(new THREE.Matrix4().compose(m0.center, m0.q, one).invert());
        const at = [i], used = new Set(at), q = new THREE.Quaternion().setFromRotationMatrix(place);
        for (let n = 1; n < mem.boxes.length; n++) {
          const u = unpackBox(mem.boxes[n]!), c = u.center.applyMatrix4(place), r = q.clone().multiply(u.q);
          const hit = rest[n]!.find((x) => free.has(x) && !used.has(x) && boxes[x]!.center.distanceTo(c) < 0.01 && Math.abs(boxes[x]!.q.dot(r)) > 1 - 1e-4);
          if (hit === undefined) break;
          at.push(hit); used.add(hit);
        }
        if (at.length < mem.boxes.length) continue;
        at.forEach((x) => free.delete(x)); out.push({ mem, at, place });
      }
    }
    return out;
  }
}
export const shapeMemory = new ShapeMemory();
export { packBox };
