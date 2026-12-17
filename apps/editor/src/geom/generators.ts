import * as THREE from "three";
import type { BoxOut } from "./decompose";

/**
 * Ready-made ski features built the way map makers build them by hand: a curve made of thin slabs,
 * each turned a little more than the last. Coordinates: the feature starts at the origin and runs
 * along +Z, up is +Y, width along X.
 */

export type GenKind = "kicker" | "quarter" | "hill";
export interface GenParams {
  height: number; // kicker/quarter: lip height; hill: top height
  angle: number; // degrees at the lip (kicker/quarter)
  length: number; // hill: total length
  width: number;
  slabs: number;
  thickness: number;
  deck: number; // flat top behind the lip (kicker/quarter)
  fill: boolean; // blocks underneath so it's solid
}

export const GEN_DEFAULTS: Record<GenKind, GenParams> = {
  kicker: { height: 3, angle: 30, length: 12, width: 6, slabs: 10, thickness: 0.4, deck: 0, fill: true },
  quarter: { height: 5, angle: 85, length: 12, width: 8, slabs: 14, thickness: 0.4, deck: 3, fill: true },
  hill: { height: 4, angle: 30, length: 24, width: 10, slabs: 16, thickness: 0.5, deck: 0, fill: true },
};

/** Surface profile as points (z, y), riding surface on the upper side. */
export function profile(kind: GenKind, p: GenParams): [number, number][] {
  const n = Math.max(1, Math.round(p.slabs));
  if (kind === "hill") {
    const L = Math.max(0.5, p.length);
    return Array.from({ length: n + 1 }, (_, i) => { const z = (L * i) / n; return [z, (p.height * (1 - Math.cos((2 * Math.PI * z) / L))) / 2]; });
  }
  const A = THREE.MathUtils.degToRad(Math.min(89.5, Math.max(1, p.angle)));
  const R = p.height / (1 - Math.cos(A));
  return Array.from({ length: n + 1 }, (_, i) => { const a = (A * i) / n; return [R * Math.sin(a), R * (1 - Math.cos(a))]; });
}

function slabBetween(z0: number, y0: number, z1: number, y1: number, width: number, t: number): BoxOut {
  const d = new THREE.Vector3(0, y1 - y0, z1 - z0);
  const len = d.length();
  d.normalize();
  const up = new THREE.Vector3(0, d.z, -d.y); // the chord turned 90° toward the sky
  if (up.y < 0) up.negate();
  const X = new THREE.Vector3().crossVectors(up, d).normalize();
  const center = new THREE.Vector3(0, (y0 + y1) / 2, (z0 + z1) / 2).addScaledVector(up, -t / 2);
  const q = new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(X, up, d));
  return { center, q, size: new THREE.Vector3(width, t, len) };
}

const flat = (z0: number, z1: number, y0: number, y1: number, width: number): BoxOut => ({
  center: new THREE.Vector3(0, (y0 + y1) / 2, (z0 + z1) / 2),
  q: new THREE.Quaternion(),
  size: new THREE.Vector3(width, y1 - y0, z1 - z0),
});

export function generate(kind: GenKind, p: GenParams): BoxOut[] {
  const pts = profile(kind, p);
  const out: BoxOut[] = [];
  const t = Math.max(0.05, p.thickness);
  for (let i = 0; i + 1 < pts.length; i++) {
    const [z0, y0] = pts[i]!, [z1, y1] = pts[i + 1]!;
    out.push(slabBetween(z0, y0, z1, y1, p.width, t));
    if (p.fill) {
      // a block under this slab, kept just below the riding surface
      const top = Math.min(y0, y1) - t * 0.5;
      if (top > 0.15) out.push(flat(Math.min(z0, z1), Math.max(z0, z1), 0, top, p.width));
    }
  }
  if (kind !== "hill" && p.deck > 0) {
    const [zl, yl] = pts[pts.length - 1]!;
    out.push(flat(zl, zl + p.deck, p.fill ? 0 : yl - t, yl, p.width));
  }
  return out;
}
