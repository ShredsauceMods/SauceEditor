import * as THREE from "three";
import type { BoxOut } from "./decompose";
import { inBox } from "./shapeIO";

/**
 * Hands-on building with your own blocks: spin a slab into a smooth knuckle, chain slabs end to end,
 * even out a run, follow a path, hang a wire, scatter chunks along an edge. Pure geometry on boxes in
 * three.js space; the editor turns the results into level objects.
 */
type V = THREE.Vector3;
const v3 = (x = 0, y = 0, z = 0) => new THREE.Vector3(x, y, z);
const RAD = Math.PI / 180;
export const axisOf = (b: BoxOut, k: number): V => v3().setComponent(k, 1).applyQuaternion(b.q);
export const cloneBox = (b: BoxOut): BoxOut => ({ center: b.center.clone(), q: b.q.clone(), size: b.size.clone() });
/** Turn a box about an axis through a point. */
export function turnBox(b: BoxOut, pivot: V, dq: THREE.Quaternion): BoxOut {
  return { center: b.center.clone().sub(pivot).applyQuaternion(dq).add(pivot), q: dq.clone().multiply(b.q), size: b.size.clone() };
}

/** Which way a slab's top faces, and the direction it runs in. */
export interface SlabFrame { kU: number; sU: 1 | -1; kF: number; sF: 1 | -1; u: V; f: V; r: V; L: number; W: number; t: number }
/** `toward`: the slab "runs" along whichever of its level axes points most this way. */
export function slabFrame(b: BoxOut, toward: V): SlabFrame {
  const ax = [0, 1, 2].map((k) => axisOf(b, k));
  // the top is the flat side: prefer the thin axis, unless it lies on its side
  const score = ax.map((a, k) => Math.abs(a.y) * (b.size.getComponent(k) <= Math.min(...b.size.toArray()) + 1e-6 ? 1.6 : 1));
  const kU = score.indexOf(Math.max(...score));
  const sU = ax[kU]!.y >= 0 ? 1 : -1;
  const rest = [0, 1, 2].filter((k) => k !== kU);
  const d = rest.map((k) => ax[k]!.dot(toward));
  const j = Math.abs(d[0]!) >= Math.abs(d[1]!) ? 0 : 1;
  const kF = rest[j]!, sF = d[j]! >= 0 ? 1 : -1;
  const u = ax[kU]!.clone().multiplyScalar(sU), f = ax[kF]!.clone().multiplyScalar(sF);
  return { kU, sU, kF, sF, u, f, r: v3().crossVectors(f, u), L: b.size.getComponent(kF), W: b.size.getComponent(rest[1 - j]!), t: b.size.getComponent(kU) };
}
/** Middle of the slab's top edge at its far (end = 1) or near (end = -1) end. */
export const topEdge = (b: BoxOut, fr: SlabFrame, end: 1 | -1): V => b.center.clone().addScaledVector(fr.f, (end * fr.L) / 2).addScaledVector(fr.u, fr.t / 2);

// ---------- spin fan ----------
export type FanPivot = "center" | "farTop" | "nearTop" | "farBottom" | "nearBottom";
/** Largest step (degrees) between copies that leaves no gaps or ridges: about twice thickness / length around the centre. */
export function fanStep(length: number, thickness: number, pivot: FanPivot): number {
  const s = (pivot === "center" ? 2 : 1) * (thickness / Math.max(1e-6, length));
  return THREE.MathUtils.clamp(s / RAD, 0.25, 45);
}
/** Copies of a slab spun about its width (tilt), its length (roll) or its flat side (turn). The original isn't included. */
export function spinFan(b: BoxOut, fr: SlabFrame, o: { axis: "tilt" | "roll" | "turn"; arc: number; step: number; both: boolean; pivot: FanPivot }): BoxOut[] {
  const axis = o.axis === "tilt" ? fr.r : o.axis === "roll" ? fr.f : fr.u;
  const along = o.axis === "roll" ? fr.r : fr.f, half = (o.axis === "roll" ? fr.W : fr.L) / 2;
  const pivot = b.center.clone();
  if (o.pivot !== "center") pivot.addScaledVector(along, o.pivot.startsWith("far") ? half : -half).addScaledVector(fr.u, o.pivot.endsWith("Top") ? fr.t / 2 : -fr.t / 2);
  const step = Math.max(0.1, Math.abs(o.step)), arc = THREE.MathUtils.clamp(o.arc, -360, 360);
  const out: BoxOut[] = [];
  const side = (a: number) => {
    const n = Math.min(360, Math.ceil(Math.abs(a) / step - 1e-6));
    // a full circle would put the last copy on top of the original (half a circle, spinning about the centre)
    const turnsBack = Math.abs(Math.abs(a) - 360) < 1e-6 || (o.pivot === "center" && Math.abs(Math.abs(a) - 180) < 1e-6);
    for (let i = 1; i <= n - (turnsBack ? 1 : 0); i++) out.push(turnBox(b, pivot, new THREE.Quaternion().setFromAxisAngle(axis, (a * i * RAD) / n)));
  };
  if (!arc) return out;
  if (o.both) { side(arc / 2); side(-arc / 2); } else side(arc);
  return out;
}

// ---------- chain ----------
export interface ChainOpts { count: number; pitch: number; turn: number; bank: number; length: number }
/**
 * Continue a slab: each new one starts exactly at the last one's top edge, turned a little more.
 * pitch + bends up, turn + goes right, bank + dips the right side. New slabs reach back under the
 * joint where it would otherwise open up.
 */
export function chainSlabs(b: BoxOut, fr: SlabFrame, o: ChainOpts): BoxOut[] {
  const out: BoxOut[] = [];
  let q = b.q.clone();
  let f = fr.f.clone(), u = fr.u.clone(), r = fr.r.clone();
  const E = topEdge(b, fr, 1);
  const L = Math.max(0.05, o.length);
  const sq = (axis: V, deg: number) => new THREE.Quaternion().setFromAxisAngle(axis, deg * RAD);
  for (let i = 0; i < Math.min(500, o.count); i++) {
    for (const [ax, deg] of [["u", -o.turn], ["r", o.pitch], ["f", o.bank]] as const) {
      if (!deg) continue;
      const dq = sq(ax === "u" ? u : ax === "r" ? r : f, deg);
      f.applyQuaternion(dq); u.applyQuaternion(dq); r.applyQuaternion(dq); q.premultiply(dq);
    }
    const back = Math.min(L / 2, (o.pitch > 0 ? fr.t * Math.tan(Math.min(80, o.pitch) * RAD) : 0) + (fr.W / 2) * Math.tan(Math.min(80, Math.abs(o.turn)) * RAD));
    const size = b.size.clone(); size.setComponent(fr.kF, L + back);
    out.push({ center: E.clone().addScaledVector(f, (L - back) / 2).addScaledVector(u, -fr.t / 2), q: q.clone().normalize(), size });
    E.addScaledVector(f, L);
  }
  return out;
}

/** Move a slab so its near top edge meets another slab's top edge; optionally continue at the same angle (+ pitch). */
export function attachTo(b: BoxOut, fr: SlabFrame, target: BoxOut, tf: SlabFrame, o: { match: boolean; pitch: number }): BoxOut {
  const E = topEdge(target, tf, 1);
  let q = b.q.clone(), f = fr.f.clone(), u = fr.u.clone();
  if (o.match) {
    const from = new THREE.Matrix4().makeBasis(fr.r, fr.u, fr.f.clone().negate()), to = new THREE.Matrix4().makeBasis(tf.r, tf.u, tf.f.clone().negate());
    const dq = new THREE.Quaternion().setFromRotationMatrix(to.multiply(from.transpose()));
    const bend = new THREE.Quaternion().setFromAxisAngle(tf.r, o.pitch * RAD).multiply(dq);
    q.premultiply(bend); f.applyQuaternion(bend); u.applyQuaternion(bend);
  }
  return { center: E.addScaledVector(f, fr.L / 2).addScaledVector(u, -fr.t / 2), q: q.normalize(), size: b.size.clone() };
}

// ---------- runs of slabs: order, joints, even out ----------
export interface Joint { at: V; angle: number; bump: number; gap: number }
export interface Run { order: number[]; frames: SlabFrame[] }
/** Put slabs in riding order along their overall direction. */
export function orderRun(boxes: BoxOut[]): Run {
  const c = boxes.map((b) => b.center);
  // farthest pair of middles gives the direction (good enough, and works for curved runs)
  let a = 0, z = 0, best = -1;
  for (let i = 0; i < c.length; i++) for (let j = i + 1; j < c.length; j++) { const d = c[i]!.distanceToSquared(c[j]!); if (d > best) { best = d; a = i; z = j; } }
  const left = new Set(boxes.map((_, i) => i)); left.delete(a);
  const order = [a];
  while (left.size) { // nearest next one
    const last = c[order[order.length - 1]!]!;
    let n = -1, bd = Infinity;
    for (const i of left) { const d = last.distanceToSquared(c[i]!) * (i === z && left.size > 1 ? 1.5 : 1); if (d < bd) { bd = d; n = i; } }
    order.push(n); left.delete(n);
  }
  const frames = order.map((i, k) => {
    const p = c[order[Math.max(0, k - 1)]!]!, n = c[order[Math.min(order.length - 1, k + 1)]!]!;
    return slabFrame(boxes[i]!, n.clone().sub(p));
  });
  return { order, frames };
}
/** Bend, height step and gap at each joint. bump > 0: the edge you ride onto sticks up by that much. */
export function runJoints(boxes: BoxOut[], run = orderRun(boxes)): Joint[] {
  const out: Joint[] = [];
  for (let k = 0; k + 1 < run.order.length; k++) {
    const A = boxes[run.order[k]!]!, B = boxes[run.order[k + 1]!]!, fa = run.frames[k]!, fb = run.frames[k + 1]!;
    const ea = topEdge(A, fa, 1), eb = topEdge(B, fb, -1);
    const angle = (Math.atan2(v3().crossVectors(fa.f, fb.f).dot(fa.r), fa.f.dot(fb.f)) / RAD);
    const at = ea.clone().add(eb).multiplyScalar(0.5);
    const along = eb.clone().sub(ea).dot(fa.f);
    // Where the two tops cross is the real joint; an end that runs past it and below is buried, not a bump.
    const aOverB = ea.clone().sub(eb).dot(fb.u), bOverA = eb.clone().sub(ea).dot(fa.u);
    const bump = along > 0.02 ? eb.clone().sub(ea).dot(fa.u) : Math.max(0, aOverB, bOverA) * (Math.abs(aOverB) > Math.abs(bOverA) ? -1 : 1);
    out.push({ at, angle, bump, gap: Math.max(0, along) });
  }
  return out;
}
/** Smooth a run: first and last ends stay put, the joints between move toward an even curve. strength 0..1 */
export function evenOut(boxes: BoxOut[], strength: number): BoxOut[] {
  if (boxes.length < 3) return boxes.map(cloneBox);
  const run = orderRun(boxes);
  const n = run.order.length;
  const B = run.order.map((i) => boxes[i]!);
  const P: V[] = [topEdge(B[0]!, run.frames[0]!, -1)];
  for (let k = 0; k + 1 < n; k++) P.push(topEdge(B[k]!, run.frames[k]!, 1).add(topEdge(B[k + 1]!, run.frames[k + 1]!, -1)).multiplyScalar(0.5));
  P.push(topEdge(B[n - 1]!, run.frames[n - 1]!, 1));
  let Q = P.map((p) => p.clone());
  // minimise the change of bend from joint to joint, keeping both ends and their directions
  const at = (i: number): V => (i < 0 ? Q[0]!.clone().multiplyScalar(2).sub(P[1]!) : i > n ? Q[n]!.clone().multiplyScalar(2).sub(P[n - 1]!) : Q[i]!);
  for (let it = 0; it < 60 * n; it++) {
    const N = Q.map((p) => p.clone());
    for (let i = 1; i < n; i++) {
      const s = at(i - 1).clone().add(at(i + 1)).multiplyScalar(4).sub(at(i - 2)).sub(at(i + 2)).multiplyScalar(1 / 6);
      N[i]!.lerp(s, 0.6);
    }
    Q = N;
  }
  Q = Q.map((p, i) => P[i]!.clone().lerp(p, THREE.MathUtils.clamp(strength, 0, 1)));
  const out: BoxOut[] = new Array(boxes.length);
  for (let k = 0; k < n; k++) {
    const fr = run.frames[k]!, b = B[k]!;
    out[run.order[k]!] = slabAlong(Q[k]!, Q[k + 1]!, fr.u, b, fr);
  }
  return out;
}
/** The slab `b` stretched to run between two surface points, keeping its width, thickness and lean. */
export function slabAlong(p0: V, p1: V, upHint: V, b: BoxOut, fr: SlabFrame, extend = 0): BoxOut {
  const f = p1.clone().sub(p0); const L = f.length(); f.normalize();
  const u = upHint.clone().addScaledVector(f, -upHint.dot(f)).normalize();
  const r = v3().crossVectors(f, u);
  const m = new THREE.Matrix4(), col: V[] = [v3(), v3(), v3()];
  const kR = 3 - fr.kU - fr.kF;
  col[fr.kF] = f.clone().multiplyScalar(fr.sF); col[fr.kU] = u.clone().multiplyScalar(fr.sU);
  col[kR] = r.clone();
  if (v3().crossVectors(col[0]!, col[1]!).dot(col[2]!) < 0) col[kR]!.negate();
  m.makeBasis(col[0]!, col[1]!, col[2]!);
  const size = b.size.clone(); size.setComponent(fr.kF, L + 2 * extend);
  return { center: p0.clone().add(p1).multiplyScalar(0.5).addScaledVector(u, -fr.t / 2), q: new THREE.Quaternion().setFromRotationMatrix(m), size };
}

// ---------- paths ----------
/** Smooth (or straight) line through points, as closely spaced points. */
export function pathCurve(points: V[], smooth: boolean): V[] {
  if (points.length < 2) return points.map((p) => p.clone());
  if (!smooth || points.length < 3) return points.map((p) => p.clone());
  return new THREE.CatmullRomCurve3(points, false, "centripetal").getPoints((points.length - 1) * 24);
}
export const pathLength = (pts: V[]): number => pts.slice(1).reduce((s, p, i) => s + p.distanceTo(pts[i]!), 0);
/** n + 1 points evenly spaced along a polyline, with the direction at each. */
export function samplePath(pts: V[], n: number): { p: V; dir: V }[] {
  const total = pathLength(pts), out: { p: V; dir: V }[] = [];
  let seg = 0, before = 0;
  for (let i = 0; i <= n; i++) {
    const want = (total * i) / Math.max(1, n);
    while (seg < pts.length - 2 && before + pts[seg]!.distanceTo(pts[seg + 1]!) < want - 1e-9) { before += pts[seg]!.distanceTo(pts[seg + 1]!); seg++; }
    const a = pts[seg]!, b = pts[seg + 1] ?? a, len = a.distanceTo(b);
    out.push({ p: a.clone().lerp(b, len ? Math.min(1, (want - before) / len) : 0), dir: b.clone().sub(a).normalize() });
  }
  return out;
}
/** Points of a wire hanging between posts. sag = how far each span dips in the middle. */
export function hangWire(points: V[], sag: number, perSpan: number): V[] {
  const out: V[] = [];
  for (let i = 0; i + 1 < points.length; i++) for (let k = i ? 1 : 0; k <= perSpan; k++) {
    const s = k / perSpan;
    const a = points[i]!, b = points[i + 1]!, L = a.distanceTo(b), p = a.clone().lerp(b, s); if (L > 0) p.y -= 4 * sag * s * (1 - s) * (Math.hypot(b.x - a.x, b.z - a.z) / L); // an upright span doesn't hang
    out.push(p);
  }
  return out;
}
/** Bars along a line of points (length along Z). At a bend both reach the outer corner; the open ends get `extend`. plates > 1 makes the bar round from that many crossed plates. */
export function tube(pts: V[], diameter: number, plates: number, extend = 0): BoxOut[] {
  const out: BoxOut[] = [], m = Math.max(1, Math.round(plates));
  for (let i = 0; i + 1 < pts.length; i++) {
    const f = pts[i + 1]!.clone().sub(pts[i]!); const L = f.length();
    if (L < 1e-4) continue;
    f.normalize();
    const side = [pts[i + 2]?.clone().sub(pts[i + 1]!), pts[i - 1] && pts[i]!.clone().sub(pts[i - 1]!)].find((d) => d && Math.hypot(d.x, d.z) > 1e-3); // an upright piece lines up with the one it meets
    const hint = Math.abs(f.y) > 0.99 ? side?.setY(0) ?? v3(1, 0, 0) : v3(0, 1, 0);
    const u = hint.addScaledVector(f, -hint.dot(f)).normalize(), r = v3().crossVectors(u, f);
    const q0 = new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(r, u, f));
    const reach = (a: V | undefined, b: V | undefined) => { const d = a && b ? b.clone().sub(a) : null; return d && d.lengthSq() > 1e-8 ? Math.max(extend, (diameter / 2) * Math.tan(Math.min(d.angleTo(f), 1.75) / 2)) : extend; };
    const e0 = reach(pts[i - 1], pts[i]), e1 = reach(pts[i + 1], pts[i + 2]);
    const mid = pts[i]!.clone().add(pts[i + 1]!).multiplyScalar(0.5).addScaledVector(f, (e1 - e0) / 2);
    for (let k = 0; k < m; k++) {
      const h = m === 1 ? diameter : diameter * Math.cos(Math.PI / (2 * m)), w = m === 1 ? diameter : diameter * Math.sin(Math.PI / (2 * m));
      out.push({ center: mid.clone(), q: new THREE.Quaternion().setFromAxisAngle(f, (Math.PI * k) / m).multiply(q0), size: v3(w, h, L + e0 + e1) });
    }
  }
  return out;
}

// ---------- scatter ----------
/** Same numbers every time for the same seed, so a preview is exactly what you get. */
export function seeded(seed: number): () => number {
  let a = (seed * 2654435761) >>> 0;
  return () => { a = (a + 0x6d2b79f5) >>> 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
/** Outer top edges of a set of blocks: edges covered by a neighbouring block are left out. */
export function outerTopEdges(boxes: BoxOut[]): { a: V; b: V; out: V; box: number }[] {
  const res: { a: V; b: V; out: V; box: number }[] = [];
  boxes.forEach((b, bi) => {
    const fr = slabFrame(b, v3(0, 0, 1));
    const kR = 3 - fr.kU - fr.kF;
    for (const [k, o] of [[fr.kF, kR], [kR, fr.kF]] as const) for (const s of [1, -1]) {
      const n = axisOf(b, k).multiplyScalar(s), along = axisOf(b, o);
      const mid = b.center.clone().addScaledVector(n, b.size.getComponent(k) / 2).addScaledVector(fr.u, fr.t / 2);
      const half = b.size.getComponent(o) / 2;
      // keep the stretches of this edge that no other block covers
      const parts = 12; let from: number | null = null;
      const free = (t: number) => { const p = mid.clone().addScaledVector(along, t).addScaledVector(n, 0.05).addScaledVector(fr.u, -Math.min(0.05, fr.t / 2)); return !boxes.some((x, xi) => xi !== bi && inBox(x, p, 0.02)); };
      for (let i = 0; i <= parts; i++) {
        const ok = i < parts && free(-half + ((i + 0.5) / parts) * 2 * half);
        if (ok && from === null) from = i;
        if (!ok && from !== null) { res.push({ a: mid.clone().addScaledVector(along, -half + (from / parts) * 2 * half), b: mid.clone().addScaledVector(along, -half + (i / parts) * 2 * half), out: n.clone(), box: bi }); from = null; }
      }
    }
  });
  return res;
}
export interface ScatterOpts { perUnit: number; min: number; max: number; spread: number; seed: number; foot: boolean }
/** Randomly sized and turned chunks along edges (or on the ground below them). */
export function scatter(edges: { a: V; b: V; out: V }[], o: ScatterOpts, groundAt: (x: number, z: number) => number | null, limit = 1500): BoxOut[] {
  const rnd = seeded(o.seed), out: BoxOut[] = [];
  const lo = Math.min(o.min, o.max), hi = Math.max(o.min, o.max);
  let carry = 0;
  for (const e of edges) {
    carry += e.a.distanceTo(e.b) * o.perUnit;
    for (; carry >= 1 && out.length < limit; carry--) {
      const s = lo + (hi - lo) * rnd() ** 1.6; // more small ones than big ones
      const size = v3(s * (0.7 + 0.6 * rnd()), s * (0.5 + 0.5 * rnd()), s * (0.7 + 0.6 * rnd()));
      const c = e.a.clone().lerp(e.b, rnd()).addScaledVector(e.out, (rnd() - 0.35) * o.spread);
      const g = groundAt(c.x, c.z);
      if (o.foot && g !== null) c.y = g + size.y * 0.25;
      else c.y -= size.y * (0.1 + 0.3 * rnd());
      out.push({ center: c, q: new THREE.Quaternion().setFromEuler(new THREE.Euler((rnd() - 0.5) * 1.2, rnd() * Math.PI * 2, (rnd() - 0.5) * 1.2, "YXZ")), size });
    }
  }
  return out;
}
