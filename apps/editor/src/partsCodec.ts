import type { LevelObject } from "@sauce/format";

/**
 * Parts: groups of objects saved to use again and to share. A part travels as a small .saucepart
 * file or as a line of text you can paste in a chat. Everything read from outside goes through
 * cleanPart, so a damaged or hand-made file can never put something in a level that breaks saving.
 */
export const MAX_OBJECTS = 500;
export const CODE_PREFIX = "SAUCE1:";
/** "yes" may be passed on; "no" came from a level that isn't known to be yours. */
export type Share = "yes" | "no";
export interface Part { key: string; name: string; folder: string; author: string; objects: LevelObject[]; created: number; share: Share; thumb?: string }

const START = "Objects/PlayerStartPosition";
const fin = (v: unknown, max = 1e5): v is number => typeof v === "number" && Number.isFinite(v) && Math.abs(v) <= max;
const nums = (v: unknown, n: number, max?: number): v is number[] => Array.isArray(v) && v.length === n && v.every((x) => fin(x, max));
export const cleanText = (s: unknown, max = 60): string => (typeof s === "string" ? s.replace(/[\p{C}<>]/gu, " ").replace(/\s+/g, " ").trim().slice(0, max) : "");
const byte = (v: unknown, d: number) => (fin(v) && v >= 0 && v <= 255 ? Math.round(v) : d);

export function cleanObject(o: unknown, known: (prefab: string) => boolean): LevelObject | null {
  const r = o as Partial<LevelObject> | null;
  if (!r || typeof r !== "object" || typeof r.prefab !== "string" || r.prefab === START || !known(r.prefab)) return null;
  if (!nums(r.position, 3) || !nums(r.rotation, 4) || !nums(r.scale, 3, 1e4) || r.scale.some((s) => Math.abs(s) < 1e-6)) return null;
  const len = Math.hypot(...r.rotation);
  if (len < 1e-3) return null;
  const concrete = /concrete/i.test(r.prefab);
  const type = byte(r.concreteType, concrete ? 1 : 0);
  return {
    id: 0, prefab: r.prefab, position: [...r.position] as LevelObject["position"], rotation: r.rotation.map((v) => v / len) as LevelObject["rotation"], scale: [...r.scale] as LevelObject["scale"],
    flag: byte(r.flag, 1), color: nums(r.color, 3) ? (r.color.map((c) => Math.min(1, Math.max(0, c))) as LevelObject["color"]) : null,
    concreteType: concrete ? Math.min(4, Math.max(1, type)) : type <= 4 ? type : 0, data: null,
  };
}
/** A usable part from anything, or null. `dropped` = objects left out because they were broken or unknown. */
export function cleanPart(raw: unknown, known: (prefab: string) => boolean): { name: string; author: string; folder: string; objects: LevelObject[]; dropped: number } | null {
  const p = raw as { name?: unknown; author?: unknown; folder?: unknown; objects?: unknown } | null;
  if (!p || typeof p !== "object" || !Array.isArray(p.objects)) return null;
  const objects = p.objects.slice(0, MAX_OBJECTS).map((o) => cleanObject(o, known)).filter((o): o is LevelObject => !!o);
  if (!objects.length) return null;
  return { name: cleanText(p.name) || "Part", author: cleanText(p.author, 40), folder: cleanText(p.folder, 40), objects, dropped: p.objects.length - objects.length };
}

/** Text for a .saucepart file. */
export function partsFile(parts: Part[]): string {
  return JSON.stringify({ saucePart: 1, parts: parts.map((p) => ({ name: p.name, author: p.author, folder: p.folder, objects: p.objects.map(({ id: _id, ...o }) => o) })) }, (_k, v: unknown) => (typeof v === "number" ? Math.round(v * 1e6) / 1e6 : v));
}
/** Reads a .saucepart file or an older .sauceparts.json. */
export function readPartsFile(text: string, known: (prefab: string) => boolean): NonNullable<ReturnType<typeof cleanPart>>[] {
  let d: unknown;
  try { d = JSON.parse(text); } catch { throw new Error("That isn't a parts file."); }
  const list = (d as { parts?: unknown } | null)?.parts;
  if (!Array.isArray(list)) throw new Error("That isn't a parts file.");
  const out = list.slice(0, 1000).map((p) => cleanPart(p, known)).filter((p): p is NonNullable<typeof p> => !!p);
  if (!out.length) throw new Error("There are no usable parts in that file.");
  return out;
}

// ---------- text codes ----------
class Out {
  b: number[] = [];
  u(v: number): void { v = Math.max(0, Math.round(v)); while (v > 127) { this.b.push((v % 128) + 128); v = Math.floor(v / 128); } this.b.push(v); }
  i(v: number): void { v = Math.round(v); this.u(v < 0 ? -v * 2 - 1 : v * 2); }
  s(t: string): void { const e = new TextEncoder().encode(t); this.u(e.length); for (const x of e) this.b.push(x); }
}
class In {
  p = 0;
  constructor(private b: Uint8Array) {}
  u(): number { let v = 0, m = 1; for (let k = 0; k < 8; k++) { if (this.p >= this.b.length) throw new Error("cut off"); const x = this.b[this.p++]!; v += (x & 127) * m; if (x < 128) return v; m *= 128; } throw new Error("bad number"); }
  i(): number { const v = this.u(); return v % 2 ? -(v + 1) / 2 : v / 2; }
  s(): string { const n = this.u(); if (this.p + n > this.b.length) throw new Error("cut off"); const t = new TextDecoder().decode(this.b.subarray(this.p, this.p + n)); this.p += n; return t; }
}
const Q = 32767;
function pack(p: { name: string; author: string; objects: LevelObject[] }): Uint8Array {
  const o = new Out(), prefabs = [...new Set(p.objects.map((x) => x.prefab))], n = p.objects;
  const cols = [...new Set(n.map((x) => (x.color ? x.color.map((c) => Math.round(c * 255)).join() : "")))];
  o.s(p.name); o.s(p.author); o.u(prefabs.length); prefabs.forEach((x) => o.s(x));
  o.u(cols.length); for (const c of cols) { o.u(c ? 1 : 0); if (c) c.split(",").forEach((v) => o.u(Number(v))); }
  o.u(n.length);
  // one column at a time: neighbours are alike, which compresses far better
  n.forEach((x) => o.u(prefabs.indexOf(x.prefab)));
  n.forEach((x) => o.u(cols.indexOf(x.color ? x.color.map((c) => Math.round(c * 255)).join() : "")));
  for (const f of ["flag", "concreteType"] as const) n.forEach((x) => o.u(x[f]));
  n.forEach(() => o.u(0)); // (always 0: older versions expect it)
  for (const k of [0, 1, 2]) { let last = 0; n.forEach((x) => { const v = Math.round(x.scale[k]! * 1e5); o.i(v - last); last = v; }); }
  for (const k of [0, 1, 2]) { let last = 0; n.forEach((x) => { const v = Math.round(x.position[k]! * 1000); o.i(v - last); last = v; }); }
  for (const k of [0, 1, 2, 3]) { let last = 0; n.forEach((x) => { const v = Math.round(x.rotation[k]! * Q); o.i(v - last); last = v; }); }
  return Uint8Array.from(o.b);
}
function unpack(b: Uint8Array): unknown {
  const r = new In(b), name = r.s(), author = r.s();
  const small = (v: number, max: number) => { if (v > max) throw new Error("too big"); return v; };
  const prefabs = Array.from({ length: small(r.u(), 300) }, () => r.s());
  const cols = Array.from({ length: small(r.u(), MAX_OBJECTS) }, () => (r.u() ? [r.u() / 255, r.u() / 255, r.u() / 255] : null));
  const n = small(r.u(), MAX_OBJECTS), ix = Array.from({ length: n }, (_, i) => i);
  const pf = ix.map(() => r.u()), cl = ix.map(() => r.u()), [flag, type] = [0, 1, 2].map(() => ix.map(() => r.u()));
  const run = (m: number) => { let last = 0; return ix.map(() => (last += r.i()) / m); };
  const s = [0, 1, 2].map(() => run(1e5)), p = [0, 1, 2].map(() => run(1000)), q = [0, 1, 2, 3].map(() => run(Q));
  return { name, author, objects: ix.map((i) => ({ prefab: prefabs[pf[i]!], color: cols[cl[i]!] ?? null, flag: flag![i], concreteType: type![i], scale: s.map((c) => c[i]), position: p.map((c) => c[i]), rotation: q.map((c) => c[i]) })) };
}
function crc32(b: Uint8Array): number { let c = ~0; for (const x of b) { c ^= x; for (let k = 0; k < 8; k++) c = c & 1 ? (c >>> 1) ^ 0xedb88320 : c >>> 1; } return ~c >>> 0; }
async function pipe(b: Uint8Array, t: CompressionStream | DecompressionStream, max = Infinity): Promise<Uint8Array> {
  const rd = new Blob([b as Uint8Array<ArrayBuffer>]).stream().pipeThrough(t as unknown as TransformStream<Uint8Array<ArrayBuffer>, Uint8Array<ArrayBuffer>>).getReader();
  const parts: Uint8Array[] = []; let n = 0;
  for (;;) { const { done, value } = await rd.read(); if (done) break; n += value.length; if (n > max) { void rd.cancel(); throw new Error("too big"); } parts.push(value); }
  const out = new Uint8Array(n); let at = 0; for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
}
/** One line of text that holds the whole part. */
export async function partToCode(p: { name: string; author: string; objects: LevelObject[] }): Promise<string> {
  const z = await pipe(pack(p), new CompressionStream("deflate-raw")), c = crc32(z);
  const all = new Uint8Array(z.length + 4); all.set(z); new DataView(all.buffer).setUint32(z.length, c);
  let s = ""; for (const x of all) s += String.fromCharCode(x);
  return CODE_PREFIX + btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
export const looksLikeCode = (t: string): boolean => t.includes(CODE_PREFIX);
export async function codeToPart(text: string, known: (prefab: string) => boolean): Promise<NonNullable<ReturnType<typeof cleanPart>>> {
  const at = text.indexOf(CODE_PREFIX);
  if (at < 0) throw new Error("That isn't a part code. It should start with " + CODE_PREFIX);
  // chat apps add line breaks, quotes or code marks around it
  const body = text.slice(at + CODE_PREFIX.length).replace(/\s+/g, "").match(/^[A-Za-z0-9_-]*/)![0];
  let raw: unknown;
  try {
    const bin = Uint8Array.from(atob(body.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0)), z = bin.subarray(0, -4);
    if (bin.length < 8 || crc32(z) !== new DataView(bin.buffer).getUint32(bin.length - 4)) throw new Error("cut off");
    raw = unpack(await pipe(z, new DecompressionStream("deflate-raw"), 400_000));
  } catch { throw new Error("This code is damaged or cut off. Long codes get cut by some chat apps: ask for the .saucepart file instead."); }
  const p = cleanPart(raw, known);
  if (!p) throw new Error("There are no usable objects in this code.");
  return p;
}
