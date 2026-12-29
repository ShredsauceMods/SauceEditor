import { TREE_SIZE, type Vec3 } from "./types.js";

/** One of the terrain's trees (the format was worked out by Gheat1). */
export interface Tree {
  /** Which kind of tree. Every level seen so far only uses 0. */
  prototype: number;
  color: Vec3;
  lightmapColor: Vec3;
  heightScale: number;
  widthScale: number;
  /** 0..1 across the terrain (X, height, Z). */
  position: Vec3;
}

export function readTree(b: Uint8Array): Tree {
  if (b.length !== TREE_SIZE) throw new Error(`A tree is ${TREE_SIZE} bytes, got ${b.length}`);
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength), f = (i: number) => v.getFloat32(i * 4, true);
  return { prototype: v.getInt32(0, true), color: [f(1), f(2), f(3)], lightmapColor: [f(4), f(5), f(6)], heightScale: f(7), widthScale: f(8), position: [f(9), f(10), f(11)] };
}
export function writeTree(t: Tree): Uint8Array {
  const v = new DataView(new ArrayBuffer(TREE_SIZE));
  v.setInt32(0, t.prototype, true);
  [...t.color, ...t.lightmapColor, t.heightScale, t.widthScale, ...t.position].forEach((x, i) => v.setFloat32(4 + i * 4, x, true));
  return new Uint8Array(v.buffer);
}
