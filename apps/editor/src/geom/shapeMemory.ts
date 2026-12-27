import * as THREE from "three";
import { objectStyleKey, type SourceObj } from "./shapeIO";
import type { BoxOut } from "./decompose";

/**
 * Remembers which boxes were made from which edited shape, so editing them again starts from the
 * real shape instead of a guess. A level can only hold boxes, so this lives outside the level (in
 * the browser's storage).
 *
 * Boxes are recognised by how they sit relative to each other, not by their ids. That way copies,
 * mirrored copies, undone edits and reopened files all work, and boxes that were changed one by one
 * (or are partly missing) are not mistaken for the old shape.
 */

type V = THREE.Vector3;

/** Boxes made together, and the corner points of the cells they were made from. */
export interface Part { cells: V[][]; boxes: BoxOut[]; ids: number[] }
/** Selected boxes that turned out to be a remembered part, with its cells moved to where they are now. */
export interface Recalled { srcs: SourceObj[]; cells: V[][]; part?: Part }

/** Where a part went since it was made: p -> m·p + t. `tol` is how far off a box may be. */
interface Pose { m: THREE.Matrix3; t: V; tol: number }
/** A box as its center and half its edges. */
interface Frame { c: V; h: V[] }

const KEY = "sauce-shapes-v1";
/** Limits, counted in boxes: this session, and saved (about 0.3 MB). The newest shapes stay. */
const MAX_BOXES = 30000, MAX_SAVED = 3000;

export class ShapeMemory {
  private parts: Part[]; // newest first

  constructor(private storage: Pick<Storage, "getItem" | "setItem"> | null) {
    this.parts = load(storage);
  }

  remember(parts: Part[]): void {
    // A single box already is its own shape. Remembering it would also match every box like it.
    const fresh = parts.filter((p) => p.boxes.length > 1);
    if (!fresh.length) return;
    this.parts = newest([...fresh, ...this.parts], MAX_BOXES);
    this.save();
  }
  /** Lets go of the shapes these boxes make. */
  forget(srcs: SourceObj[]): void {
    for (let found = this.recall(srcs); found.length; found = this.recall(srcs)) {
      const gone = new Set(found.map((r) => r.part));
      this.parts = this.parts.filter((p) => !gone.has(p));
    }
    this.save();
  }
  private save(): void { try { this.storage?.setItem(KEY, JSON.stringify(newest(this.parts, MAX_SAVED).map(pack))); } catch {} }

  /** Remembered parts among the given boxes. Every box is used at most once. */
  recall(srcs: SourceObj[]): Recalled[] {
    const free = new Free(srcs);
    const ids = new Set(srcs.map((s) => s.obj.id));
    // Different shapes can give the same boxes: the one made for these very objects goes first.
    // After that the biggest, so a small part can't take boxes away from the one they belong to.
    const own = new Map(this.parts.map((p) => [p, p.ids.every((id) => ids.has(id))]));
    const order = this.parts.filter((p) => p.boxes.length <= srcs.length)
      .sort((a, b) => Number(own.get(b)) - Number(own.get(a)) || b.boxes.length - a.boxes.length);
    const out: Recalled[] = [];
    // Parts moved together share one pose, so points they have in common stay in the same spot.
    const poses: Pose[] = [{ m: new THREE.Matrix3(), t: new THREE.Vector3(), tol: 2e-4 }];
    for (const part of order) {
      const frames = part.boxes.map(frameOf);
      for (;;) {
        const hit = place(part, frames, free, poses);
        if (!hit) break;
        if (!poses.includes(hit.pose)) poses.push(hit.pose);
        hit.srcs.forEach((s) => free.left.delete(s));
        out.push({ srcs: hit.srcs, cells: part.cells.map((c) => c.map((p) => moved(p, hit.pose))), part });
      }
    }
    return out;
  }
}

/** The boxes no part has claimed yet, sorted into a grid so the one at a given spot is found right away. */
class Free {
  readonly left: Set<SourceObj>;
  private grid = new Map<string, (Frame & { src: SourceObj; style: string })[]>();

  constructor(srcs: SourceObj[]) {
    this.left = new Set(srcs);
    for (const src of srcs) {
      const f = { ...frameOf(src.box), src, style: objectStyleKey(src.obj) };
      const key = f.c.toArray().map(Math.floor).join();
      this.grid.set(key, [...(this.grid.get(key) ?? []), f]);
    }
  }
  /** Free boxes with their center within `tol` of a point. */
  near(p: V, tol: number) {
    const out = [];
    for (let x = Math.floor(p.x - tol); x <= p.x + tol; x++) for (let y = Math.floor(p.y - tol); y <= p.y + tol; y++) for (let z = Math.floor(p.z - tol); z <= p.z + tol; z++) {
      for (const f of this.grid.get(`${x},${y},${z}`) ?? []) if (this.left.has(f.src) && f.c.distanceToSquared(p) <= tol * tol) out.push(f);
    }
    return out;
  }
}

const moved = (p: V, pose: Pose) => p.clone().applyMatrix3(pose.m).add(pose.t);

function frameOf(b: BoxOut): Frame {
  return { c: b.center, h: [0, 1, 2].map((k) => new THREE.Vector3().setComponent(k, b.size.getComponent(k) / 2).applyQuaternion(b.q)) };
}

/** Find a pose that puts every box of the part exactly on a free box. */
function place(part: Part, frames: Frame[], free: Free, poses: Pose[]): { srcs: SourceObj[]; pose: Pose } | null {
  if (frames.length > free.left.size) return null;
  for (const pose of poses) { const srcs = fit(frames, free, pose); if (srcs) return { srcs, pose }; }
  // Try to lay the biggest box (it gives the most exact pose) on each box of the same proportions.
  const big = part.boxes.reduce((a, b) => (b.size.lengthSq() > a.size.lengthSq() ? b : a));
  const len = big.size.length();
  for (const s of free.left) {
    let scale = s.box.size.length() / len;
    if (!(scale > 0) || [0, 1, 2].some((k) => Math.abs(s.box.size.getComponent(k) - big.size.getComponent(k) * scale) > 1e-3 * Math.max(1, scale))) continue;
    if (Math.abs(scale - 1) * len < 1e-4) scale = 1; // only rounding
    // Mirroring a box flips its x axis (see mirrorSelection), so try that way round too.
    for (const flip of [1, -1]) {
      const m = new THREE.Matrix4().makeRotationFromQuaternion(s.box.q)
        .multiply(new THREE.Matrix4().makeScale(flip * scale, scale, scale))
        .multiply(new THREE.Matrix4().makeRotationFromQuaternion(big.q.clone().invert()));
      const t = s.box.center.clone().sub(big.center.clone().applyMatrix4(m));
      const pose: Pose = { m: new THREE.Matrix3().setFromMatrix4(m), t, tol: Math.max(2e-4, 1e-3 * scale) };
      const srcs = fit(frames, free, pose);
      if (srcs) return { srcs, pose };
    }
  }
  return null;
}

/** The free boxes the part's boxes land on, or null if one of them lands on nothing. */
function fit(frames: Frame[], free: Free, pose: Pose): SourceObj[] | null {
  const used = new Set<SourceObj>();
  let style: string | null = null;
  const h = new THREE.Vector3();
  for (const f of frames) {
    const c = moved(f.c, pose);
    // saved levels hold 32-bit numbers, which get coarser far from the middle
    const tol = pose.tol + 1e-7 * Math.max(Math.abs(c.x), Math.abs(c.y), Math.abs(c.z));
    const near = free.near(c, tol);
    if (!near.length) return null;
    const half = f.h.map((v) => v.clone().applyMatrix3(pose.m));
    // same edges, whichever way they point
    const g = near.find((n) => !used.has(n.src) && (style === null || n.style === style)
      && half.every((v, k) => h.copy(v).sub(n.h[k]!).length() <= tol || h.copy(v).add(n.h[k]!).length() <= tol));
    if (!g) return null;
    used.add(g.src);
    style = g.style;
  }
  return [...used];
}

function newest(parts: Part[], max: number): Part[] {
  let room = max;
  return parts.filter((p) => p.boxes.length <= room && (room -= p.boxes.length, true));
}

// ---------- storage ----------
interface Packed { i: number[]; c: number[][]; b: number[] }

const round = (v: number) => Math.round(v * 1e7) / 1e7;

function pack(p: Part): Packed {
  return {
    i: p.ids,
    c: p.cells.map((c) => c.flatMap((v) => v.toArray().map(round))),
    b: p.boxes.flatMap((b) => [...b.center.toArray(), ...b.q.toArray(), ...b.size.toArray()].map(round)),
  };
}

function unpack(p: Packed): Part {
  if (![...p.i, ...p.c.flat(), ...p.b].every(Number.isFinite)) throw new Error("bad number");
  const vec = (a: number[], i: number) => new THREE.Vector3(a[i], a[i + 1], a[i + 2]);
  const boxes: BoxOut[] = [];
  for (let i = 0; i + 9 < p.b.length; i += 10) boxes.push({ center: vec(p.b, i), q: new THREE.Quaternion(p.b[i + 3], p.b[i + 4], p.b[i + 5], p.b[i + 6]).normalize(), size: vec(p.b, i + 7) });
  return { ids: p.i, boxes, cells: p.c.map((c) => { const pts: V[] = []; for (let i = 0; i + 2 < c.length; i += 3) pts.push(vec(c, i)); return pts; }) };
}

function load(storage: Pick<Storage, "getItem"> | null): Part[] {
  try { return (JSON.parse(storage?.getItem(KEY) ?? "[]") as Packed[]).map(unpack).filter((p) => p.boxes.length > 1); } catch { return []; }
}
