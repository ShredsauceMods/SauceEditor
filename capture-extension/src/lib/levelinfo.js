// Best-effort summary of a Shredsauce saveString (format version 5, as decoded so far).
// Used only to show "does this capture look valid?" in the captures page. Never throws.
//
// Layout known so far (little-endian, C# BinaryWriter):
//   u8 version | i32 ? | u8 ? | u8 ? | u16 ? | f32 sizeX | f32 sizeY | f32 sizeZ
//   i32 hmW | i32 hmH | f32[hmW*hmH] heights (0..1)
//   i32 splatW | i32 splatH | i32 ? | i32 layers | i32[layers] layerIds | f32[splatW*splatH*layers]
//   i32 trees | trees * 48 bytes
//   i32 objectCount | objects: i32 id | string path | f32 pos[3] | f32 rot[4] | f32 scale[3]
//                     | u8 flag | u8 hasColor | [f32 rgb[3] if hasColor] | i32 concrete type | u8 hasData | [string data if hasData]
//   i32 trailing (0 in all samples so far)

export function readString(dv, u8, p) {
  let len = 0, shift = 0, b;
  do { b = u8[p++]; len |= (b & 0x7f) << shift; shift += 7; } while (b & 0x80 && shift < 35);
  return { s: new TextDecoder().decode(u8.subarray(p, p + len)), next: p + len, len };
}

export function summarizeLevel(buf) {
  const out = { ok: false };
  try {
    const u8 = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
    const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
    let p = 0;
    out.version = u8[0];
    out.worldSize = [dv.getFloat32(9, true), dv.getFloat32(13, true), dv.getFloat32(17, true)];
    p = 21;
    const hw = dv.getInt32(p, true), hh = dv.getInt32(p + 4, true); p += 8;
    if (hw <= 0 || hh <= 0 || hw > 8193 || hh > 8193) throw new Error("bad heightmap size");
    out.heightmap = [hw, hh];
    p += hw * hh * 4;
    const sw = dv.getInt32(p, true), sh = dv.getInt32(p + 4, true), sx = dv.getInt32(p + 8, true), layers = dv.getInt32(p + 12, true);
    p += 16;
    if (layers < 0 || layers > 64) throw new Error("bad layer count");
    const ids = [];
    for (let i = 0; i < layers; i++) { ids.push(dv.getInt32(p, true)); p += 4; }
    out.splat = { w: sw, h: sh, extra: sx, layers, layerIds: ids };
    p += sw * sh * layers * 4;
    const n = dv.getInt32(p, true); p += 4;
    out.treeCount = n;
    p += n * 48;
    const count = dv.getInt32(p, true); p += 4;
    out.objectCount = count;
    out.objectsOffset = p;

    const types = {};
    let found = 0;
    for (let i = 0; i < count; i++) {
      p += 4; // id
      const { s: path, next } = readString(dv, u8, p);
      p = next + 40;
      const hasColor = u8[p + 1];
      if (hasColor > 1) throw new Error(`unexpected value in object ${i}`);
      p += 2 + (hasColor ? 12 : 0) + 4;
      if (u8[p++]) p = readString(dv, u8, p).next; // a custom feature's ID
      if (p > u8.length) throw new Error("ran past end of file");
      types[path] = (types[path] || 0) + 1;
      found++;
    }
    out.trailing = u8.length - p === 4 ? dv.getInt32(p, true) : `${u8.length - p} bytes`;
    out.objectsFound = found;
    out.types = types;
    out.ok = found === count && u8.length - p === 4;
  } catch (e) {
    out.error = String(e.message || e);
  }
  return out;
}
