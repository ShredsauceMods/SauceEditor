import * as THREE from "three";
import type { EditMesh } from "./editMesh";
import type { BoxOut } from "./decompose";

/** How far a shape's blocks are from the shape as drawn. */
export interface Mismatch {
  /** Furthest a block sticks out of the shape, in meters. */
  out: number;
  /** Share of the visible surface with no block behind it. */
  open: number;
  /** Biggest open patch, in square meters (roughly). */
  hole: number;
}
type Ground = (x: number, z: number) => number | null;

/**
 * Compare blocks with the shape they stand for. What the editor draws is the shape, what the game gets
 * is the blocks, so this is the check that both are the same. Anything under the snow is ignored.
 */
export function compareShape(mesh: EditMesh, boxes: BoxOut[], ground: Ground = () => null): Mismatch {
  const hulls = mesh.shapes.map((s) => s.hull.map((f) => [f.n.x, f.n.y, f.n.z, f.d] as const)).filter((h) => h.length);
  const buried = (p: THREE.Vector3, by = 0) => { const g = ground(p.x, p.z); return g !== null && p.y < g + by; };
  const p = new THREE.Vector3(), ax = [0, 1, 2].map(() => new THREE.Vector3());
  let out = 0;
  for (const b of boxes) {
    const s = b.size.toArray(), n = s.map((v) => Math.min(24, Math.max(2, Math.ceil(v / 0.25))));
    ax.forEach((a, k) => a.set(0, 0, 0).setComponent(k, 1).applyQuaternion(b.q));
    for (let i = 0; i <= n[0]!; i++) for (let j = 0; j <= n[1]!; j++) for (let k = 0; k <= n[2]!; k++) {
      if (i % n[0]! && j % n[1]! && k % n[2]!) continue; // inside
      p.copy(b.center).addScaledVector(ax[0]!, (i / n[0]! - 0.5) * s[0]!).addScaledVector(ax[1]!, (j / n[1]! - 0.5) * s[1]!).addScaledVector(ax[2]!, (k / n[2]! - 0.5) * s[2]!);
      let near = Infinity;
      for (const h of hulls) { let d = 0; for (const f of h) { d = Math.max(d, f[0] * p.x + f[1] * p.y + f[2] * p.z - f[3]); if (d >= near) break; } near = Math.min(near, d); if (near <= out) break; }
      if (near > out && !buried(p)) out = near;
    }
  }
  const inv = boxes.map((b) => ({ c: b.center, q: b.q.clone().invert(), h: b.size.clone().multiplyScalar(0.5).addScalar(0.0005) })), l = new THREE.Vector3(), r = new THREE.Vector3(), q = new THREE.Vector3();
  /** Is there a block within 5 cm of this spot, straight in or out? */
  const solid = (at: THREE.Vector3, n: THREE.Vector3) => inv.some((b) => {
    l.copy(at).sub(b.c).applyQuaternion(b.q); r.copy(n).applyQuaternion(b.q);
    let t0 = -0.05, t1 = 0.05;
    for (let k = 0; k < 3; k++) { const o = l.getComponent(k), d = r.getComponent(k), h = b.h.getComponent(k); if (Math.abs(d) < 1e-9) { if (Math.abs(o) > h) return false; continue; } const x = (-h - o) / d, y = (h - o) / d; t0 = Math.max(t0, Math.min(x, y)); t1 = Math.min(t1, Math.max(x, y)); if (t0 > t1) return false; }
    return true;
  });
  /** Built, or a spot against another part of the same shape, which can't be seen. */
  const near = new THREE.Vector3(), fine = (at: THREE.Vector3, n: THREE.Vector3) => solid(at, n)
    || (q.copy(at).addScaledVector(n, 0.004), hulls.some((h) => h.every((x) => x[0] * q.x + x[1] * q.y + x[2] * q.z <= x[3])));
  let seen = 0, miss = 0, hole = 0;
  const e1 = new THREE.Vector3(), e2 = new THREE.Vector3();
  for (const f of mesh.faces) {
    const P = f.idx.map((i) => mesh.verts[i]!), w = P.map((_, k) => (k > 0 && k + 1 < P.length ? e1.copy(P[k]!).sub(P[0]!).cross(e2.copy(P[k + 1]!).sub(P[0]!)).length() / 2 : 0)), area = w.reduce((a, b) => a + b, 0);
    let bad = 0, all = 0;
    for (let k = 1; k + 1 < P.length; k++) {
      const m = Math.min(40, Math.max(3, Math.ceil(Math.sqrt(w[k]! * 2) / 0.2)));
      for (let i = 0; i < m; i++) for (let j = 0; i + j < m; j++) {
        const u = (i + 1 / 3) / m, v = (j + 1 / 3) / m;
        p.copy(P[0]!).multiplyScalar(1 - u - v).addScaledVector(P[k]!, u).addScaledVector(P[k + 1]!, v);
        if (buried(p, 0.05)) continue;
        // hairlines along the edges are normal
        let edge = Infinity; for (let a = 0; a < P.length; a++) { e1.copy(P[(a + 1) % P.length]!).sub(P[a]!); e2.copy(p).sub(P[a]!); edge = Math.min(edge, e2.addScaledVector(e1, -THREE.MathUtils.clamp(e2.dot(e1) / (e1.lengthSq() || 1), 0, 1)).length()); }
        if (edge < 0.04) continue;
        const share = w[k]! / ((m * (m + 1)) / 2);
        all += share;
        if (fine(p, f.n)) continue;
        // only gaps wider than a hairline count
        e1.copy(P[k]!).sub(P[0]!).normalize(); e2.copy(f.n).cross(e1);
        let wide = true; for (const [a, b] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) if (fine(near.copy(p).addScaledVector(e1, a * 0.035).addScaledVector(e2, b * 0.035), f.n)) { wide = false; break; }
        if (wide) bad += share;
      }
    }
    seen += all ? area : 0; miss += bad; hole = Math.max(hole, bad);
  }
  return { out, open: seen ? miss / seen : 0, hole };
}
