import type { Level } from "./types.js";

// Lossless JSON form of a level. Objects stay readable; big binary arrays become base64.

export interface LevelJson {
  format: "shredsauce-level";
  formatVersion: 1;
  version: number;
  headerUnknown: string;
  worldSize: Level["worldSize"];
  heightmap: { width: number; height: number; heights: string };
  paint: { width: number; height: number; unknownInt: number; layerIds: number[]; weights: string };
  trees: string[];
  objects: Level["objects"];
  trailing: string;
}

const toB64 = (u8: Uint8Array): string => {
  let s = "";
  for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode(...u8.subarray(i, i + 0x8000));
  return btoa(s);
};
const fromB64 = (s: string): Uint8Array => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
const f32ToB64 = (a: Float32Array) => toB64(new Uint8Array(a.buffer, a.byteOffset, a.byteLength));
const b64ToF32 = (s: string) => {
  const b = fromB64(s);
  if (b.length % 4) throw new Error("Float array data has a length that isn't a multiple of 4");
  return new Float32Array(b.buffer, b.byteOffset, b.length / 4);
};

export function levelToJson(level: Level): LevelJson {
  return {
    format: "shredsauce-level",
    formatVersion: 1,
    version: level.version,
    headerUnknown: toB64(level.headerUnknown),
    worldSize: level.worldSize,
    heightmap: { width: level.heightmap.width, height: level.heightmap.height, heights: f32ToB64(level.heightmap.heights) },
    paint: { ...level.paint, layerIds: [...level.paint.layerIds], weights: f32ToB64(level.paint.weights) },
    trees: level.trees.map(toB64),
    objects: level.objects,
    trailing: toB64(level.trailing),
  };
}

export function levelFromJson(j: LevelJson): Level {
  if (j.format !== "shredsauce-level") throw new Error("Not a Shredsauce level JSON file");
  return {
    version: j.version,
    headerUnknown: fromB64(j.headerUnknown),
    worldSize: j.worldSize,
    heightmap: { width: j.heightmap.width, height: j.heightmap.height, heights: b64ToF32(j.heightmap.heights) },
    paint: { width: j.paint.width, height: j.paint.height, unknownInt: j.paint.unknownInt, layerIds: j.paint.layerIds, weights: b64ToF32(j.paint.weights) },
    trees: (j.trees ?? (j as { unknownRecords?: string[] }).unknownRecords ?? []).map(fromB64),
    objects: j.objects.map((o) => ({ ...o, color: o.color ?? null, data: o.data ?? null })),
    trailing: fromB64(j.trailing),
  };
}
