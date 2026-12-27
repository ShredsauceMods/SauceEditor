import { FormatError, Reader, Writer } from "./binary.js";
import { SUPPORTED_VERSIONS, UNKNOWN_RECORD_SIZE, type Level, type LevelObject, type Rgb } from "./types.js";

// Sanity limits so a corrupt file fails cleanly instead of allocating gigabytes.
const MAX_GRID = 8193;
const MAX_LAYERS = 64;
const MAX_UNKNOWN_RECORDS = 1_000_000;
const MAX_OBJECTS = 5_000_000;

/** Parse a level ("saveString" / levelData.bin). Throws FormatError with a byte offset on bad input. */
export function readLevel(bytes: Uint8Array): Level {
  const r = new Reader(bytes);

  const version = r.u8("format version");
  if (!(SUPPORTED_VERSIONS as readonly number[]).includes(version)) {
    throw new FormatError(`Unsupported level format version ${version} (supported: ${SUPPORTED_VERSIONS.join(", ")})`, 0);
  }
  const headerUnknown = r.raw(8, "header");
  const worldSize: Level["worldSize"] = [r.f32("world size X"), r.f32("world size Y"), r.f32("world size Z")];

  const hw = r.i32("heightmap width");
  const hh = r.i32("heightmap height");
  checkRange(hw, 1, MAX_GRID, "heightmap width", r.pos - 8);
  checkRange(hh, 1, MAX_GRID, "heightmap height", r.pos - 4);
  const heights = r.f32array(hw * hh, "heightmap");

  const pw = r.i32("paint width");
  const ph = r.i32("paint height");
  const pUnknown = r.i32("paint header");
  const layers = r.i32("paint layer count");
  checkRange(pw, 0, MAX_GRID, "paint width", r.pos - 16);
  checkRange(ph, 0, MAX_GRID, "paint height", r.pos - 12);
  checkRange(layers, 0, MAX_LAYERS, "paint layer count", r.pos - 4);
  const layerIds: number[] = [];
  for (let i = 0; i < layers; i++) layerIds.push(r.i32("paint layer id"));
  const weights = r.f32array(pw * ph * layers, "paint weights");

  const nUnknown = r.i32("unknown record count");
  checkRange(nUnknown, 0, MAX_UNKNOWN_RECORDS, "unknown record count", r.pos - 4);
  const unknownRecords: Uint8Array[] = [];
  for (let i = 0; i < nUnknown; i++) unknownRecords.push(r.raw(UNKNOWN_RECORD_SIZE, `unknown record ${i}`));

  const count = r.i32("object count");
  checkRange(count, 0, MAX_OBJECTS, "object count", r.pos - 4);
  const objects: LevelObject[] = [];
  for (let i = 0; i < count; i++) {
    const what = `object ${i}`;
    const start = r.pos;
    const id = r.i32(what);
    const prefab = r.string(`${what} prefab`);
    const position: LevelObject["position"] = [r.f32(what), r.f32(what), r.f32(what)];
    const rotation: LevelObject["rotation"] = [r.f32(what), r.f32(what), r.f32(what), r.f32(what)];
    const scale: LevelObject["scale"] = [r.f32(what), r.f32(what), r.f32(what)];
    const flag = r.u8(what);
    const hasColor = r.u8(what);
    if (hasColor > 1) throw new FormatError(`${what} ("${prefab}"): unexpected color flag ${hasColor}`, start);
    const color: Rgb | null = hasColor ? [r.f32(what), r.f32(what), r.f32(what)] : null;
    const concreteType = r.i32(what);
    const hasData = r.u8(what);
    if (hasData > 1) throw new FormatError(`${what} ("${prefab}"): unexpected data flag ${hasData}`, r.pos - 1);
    const data = hasData ? r.string(`${what} data`) : null;
    objects.push({ id, prefab, position, rotation, scale, flag, color, concreteType, data });
  }

  const trailing = r.raw(r.remaining, "trailing bytes");

  return {
    version,
    headerUnknown,
    worldSize,
    heightmap: { width: hw, height: hh, heights },
    paint: { width: pw, height: ph, unknownInt: pUnknown, layerIds, weights },
    unknownRecords,
    objects,
    trailing,
  };
}

/** Serialize a level. For an unmodified level this reproduces the original bytes exactly. */
export function writeLevel(level: Level): Uint8Array {
  const issues = structuralIssues(level);
  if (issues.length) throw new Error(`Cannot write level: ${issues.join("; ")}`);

  const w = new Writer(estimateSize(level));
  w.u8(level.version);
  w.raw(level.headerUnknown);
  for (const v of level.worldSize) w.f32(v);

  const { heightmap: hm, paint } = level;
  w.i32(hm.width);
  w.i32(hm.height);
  w.f32array(hm.heights);

  w.i32(paint.width);
  w.i32(paint.height);
  w.i32(paint.unknownInt);
  w.i32(paint.layerIds.length);
  for (const id of paint.layerIds) w.i32(id);
  w.f32array(paint.weights);

  w.i32(level.unknownRecords.length);
  for (const rec of level.unknownRecords) w.raw(rec);

  w.i32(level.objects.length);
  for (const o of level.objects) {
    w.i32(o.id);
    w.string(o.prefab);
    for (const v of o.position) w.f32(v);
    for (const v of o.rotation) w.f32(v);
    for (const v of o.scale) w.f32(v);
    w.u8(o.flag);
    if (o.color) {
      w.u8(1);
      for (const v of o.color) w.f32(v);
    } else {
      w.u8(0);
    }
    w.i32(o.concreteType);
    if (o.data == null) w.u8(0);
    else { w.u8(1); w.string(o.data); }
  }

  w.raw(level.trailing);
  return w.finish();
}

/** Problems that make a level impossible to write in this format (not game-rule checks; see validate.ts). */
export function structuralIssues(level: Level): string[] {
  const out: string[] = [];
  const { heightmap: hm, paint } = level;
  if (level.headerUnknown.length !== 8) out.push("header must be 8 bytes");
  if (hm.heights.length !== hm.width * hm.height) out.push(`heightmap has ${hm.heights.length} values, expected ${hm.width * hm.height}`);
  const expected = paint.width * paint.height * paint.layerIds.length;
  if (paint.weights.length !== expected) out.push(`paint has ${paint.weights.length} weights, expected ${expected}`);
  level.unknownRecords.forEach((r, i) => {
    if (r.length !== UNKNOWN_RECORD_SIZE) out.push(`unknown record ${i} is ${r.length} bytes, expected ${UNKNOWN_RECORD_SIZE}`);
  });
  level.objects.forEach((o, i) => {
    if (!Number.isInteger(o.id) || o.id < -2147483648 || o.id > 2147483647) out.push(`object ${i}: id must be a 32-bit integer`);
    if (!Number.isInteger(o.concreteType) || o.concreteType < -2147483648 || o.concreteType > 2147483647) out.push(`object ${i}: concreteType must be a 32-bit integer`);
    if (o.flag < 0 || o.flag > 255) out.push(`object ${i}: byte field out of range`);
  });
  return out;
}

function checkRange(v: number, min: number, max: number, what: string, offset: number): void {
  if (v < min || v > max) throw new FormatError(`${what} is ${v}, expected ${min}..${max}`, offset);
}

function estimateSize(level: Level): number {
  return 64 + level.heightmap.heights.byteLength + level.paint.weights.byteLength +
    level.unknownRecords.length * UNKNOWN_RECORD_SIZE + level.objects.length * 120 + level.trailing.length;
}
