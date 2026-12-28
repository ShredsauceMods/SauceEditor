import * as THREE from "three";
import { packBox, unpackBox, type PackedBox } from "./jobs";
import type { BoxOut } from "./decompose";

/**
 * A level file only holds blocks. To reopen a shape exactly as it was drawn, the editor remembers
 * which blocks each shape turned into. A shape is found again by its blocks' sizes and how they sit
 * next to each other, so it still works after moving, turning or copying it.
 */
export interface MemCell { v: number[]; loops: number[][]; style: number }
export interface ShapeMem { boxes: PackedBox[]; styles: number[]; cells: MemCell[] }
export interface Found { mem: ShapeMem; /** which candidate each remembered box is */ at: number[]; place: THREE.Matrix4 }

const MAX = 600;
export class ShapeMemory {
  private list: ShapeMem[] = [];
  onChange: (list: ShapeMem[]) => void = () => {};
  load(list: unknown): void { if (Array.isArray(list)) this.list = (list as ShapeMem[]).filter((m) => m?.boxes?.length && m.cells?.length && m.styles?.length === m.boxes.length).concat(this.list).slice(-MAX); }
  add(m: ShapeMem): void { this.list.push(m); if (this.list.length > MAX) this.list.splice(0, this.list.length - MAX); this.onChange(this.list); }
  /** Shapes that are completely among these boxes (each box used once, newest shape first). */
  find(boxes: BoxOut[]): Found[] {
    const free = new Set(boxes.map((_, i) => i)), out: Found[] = [];
    const same = (b: BoxOut, m: PackedBox, t: number) => Math.abs(b.size.x - m[7]) < t && Math.abs(b.size.y - m[8]) < t && Math.abs(b.size.z - m[9]) < t;
    for (let k = this.list.length - 1; k >= 0 && free.size; k--) {
      const mem = this.list[k]!;
      if (mem.boxes.length > free.size) continue;
      for (const i of [...free]) {
        const b = boxes[i]!;
        if (!free.has(i) || !same(b, mem.boxes[0]!, 1e-3)) continue;
        const m0 = unpackBox(mem.boxes[0]!), one = new THREE.Vector3(1, 1, 1);
        const place = new THREE.Matrix4().compose(b.center, b.q, one).multiply(new THREE.Matrix4().compose(m0.center, m0.q, one).invert());
        const at = [i], used = new Set(at), q = new THREE.Quaternion().setFromRotationMatrix(place);
        for (let n = 1; n < mem.boxes.length; n++) {
          const u = unpackBox(mem.boxes[n]!), c = u.center.applyMatrix4(place), r = q.clone().multiply(u.q);
          const hit = [...free].find((x) => !used.has(x) && same(boxes[x]!, mem.boxes[n]!, 1e-3) && boxes[x]!.center.distanceTo(c) < 0.01 && Math.abs(boxes[x]!.q.dot(r)) > 1 - 1e-4);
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
