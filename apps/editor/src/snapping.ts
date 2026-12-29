import * as THREE from "three";
import type { BoxOut } from "./geom/decompose";
import { slabFrame, topEdge } from "./geom/build";

/**
 * Point snapping: while moving, the selection's corners, edge midpoints and face centres
 * jump onto the same points of nearby objects when they come within a few pixels on screen.
 */

const EDGES = [[0, 1], [0, 2], [0, 4], [1, 3], [1, 5], [2, 3], [2, 6], [3, 7], [4, 5], [4, 6], [5, 7], [6, 7]] as const;
const FACES = [[0, 1, 2, 3], [4, 5, 6, 7], [0, 1, 4, 5], [2, 3, 6, 7], [0, 2, 4, 6], [1, 3, 5, 7]] as const;

/** Corner (8), edge-midpoint (12), face-centre (6) and centre points of an oriented box given its 8 corners. */
export function snapPointsOfBox(c: THREE.Vector3[], out: THREE.Vector3[] = []): THREE.Vector3[] {
  if (c.length !== 8) return out;
  for (const p of c) out.push(p.clone());
  for (const [a, b] of EDGES) out.push(c[a]!.clone().add(c[b]!).multiplyScalar(0.5));
  for (const f of FACES) out.push(f.reduce((s, i) => s.add(c[i]!), new THREE.Vector3()).multiplyScalar(0.25));
  out.push(c.reduce((s, p) => s.add(p), new THREE.Vector3()).multiplyScalar(1 / 8));
  return out;
}

/** Only the points of a slab's top edges (4 corners, 4 edge middles): for making ride surfaces meet. */
export function topEdgePoints(b: BoxOut, out: THREE.Vector3[] = []): THREE.Vector3[] {
  const fr = slabFrame(b, new THREE.Vector3(0, 0, 1)), side = slabFrame(b, fr.r);
  for (const end of [1, -1] as const) out.push(topEdge(b, side, end));
  for (const end of [1, -1] as const) out.push(topEdge(b, fr, end).addScaledVector(fr.r, -fr.W / 2), topEdge(b, fr, end).addScaledVector(fr.r, fr.W / 2));
  return out;
}

export class PointSnapper {
  private targets: THREE.Vector3[] = [];
  private screen = new Float32Array(0);
  private visible = new Uint8Array(0);

  /** targets: points on other objects (three.js space). Rebuild once per drag. */
  setTargets(points: THREE.Vector3[]): void {
    this.targets = points;
    this.screen = new Float32Array(points.length * 2);
    this.visible = new Uint8Array(points.length);
  }
  get count(): number { return this.targets.length; }

  /**
   * Given the selection's snap points (already moved by `delta`), returns a corrected delta that
   * lands the closest pair exactly on top of each other, or null if nothing is within `px`.
   */
  snap(movedPoints: THREE.Vector3[], camera: THREE.Camera, rect: DOMRect, px = 14): { delta: THREE.Vector3; at: THREE.Vector3 } | null {
    if (!this.targets.length || !movedPoints.length) return null;
    const v = new THREE.Vector3();
    for (let i = 0; i < this.targets.length; i++) {
      v.copy(this.targets[i]!).project(camera);
      this.visible[i] = v.z > -1 && v.z < 1 ? 1 : 0;
      this.screen[i * 2] = ((v.x + 1) / 2) * rect.width;
      this.screen[i * 2 + 1] = ((1 - v.y) / 2) * rect.height;
    }
    let best = px * px, bi = -1, bj = -1;
    for (let j = 0; j < movedPoints.length; j++) {
      v.copy(movedPoints[j]!).project(camera);
      if (v.z <= -1 || v.z >= 1) continue;
      const sx = ((v.x + 1) / 2) * rect.width, sy = ((1 - v.y) / 2) * rect.height;
      for (let i = 0; i < this.targets.length; i++) {
        if (!this.visible[i]) continue;
        const dx = this.screen[i * 2]! - sx, dy = this.screen[i * 2 + 1]! - sy;
        const d = dx * dx + dy * dy;
        if (d < best) { best = d; bi = i; bj = j; }
      }
    }
    if (bi < 0) return null;
    return { delta: this.targets[bi]!.clone().sub(movedPoints[bj]!), at: this.targets[bi]!.clone() };
  }
}

/** Snap a value to a step (step <= 0 leaves it alone). */
export const stepSnap = (v: number, step: number) => (step > 0 ? Math.round(v / step) * step : v);
