import * as THREE from "three";
import { convexHull, volumeOf, type HFace } from "./hull";
import type { CellStyle } from "./editMesh";

/** A cell (or several joined ones) as its corner points and hull. `cells` says which cells it is made of. */
export interface Joined { cells: number[]; pts: THREE.Vector3[]; faces: HFace[]; style: CellStyle }

const sameStyle = (a: CellStyle, b: CellStyle) =>
  a.prefab === b.prefab && a.concreteType === b.concreteType && JSON.stringify(a.color) === JSON.stringify(b.color);

/**
 * Join cells that sit face to face and together still form one convex shape (like the two halves
 * left by a loop cut nobody moved). One bigger cell needs fewer boxes than its halves.
 */
export function joinCells(cells: Joined[]): Joined[] {
  const out = [...cells];
  for (let i = 0; i < out.length; i++) {
    for (let j = 0; j < out.length; j++) {
      const both = i !== j && join(out[i]!, out[j]!);
      if (!both) continue;
      out[i] = both;
      out.splice(j, 1);
      // the bigger shape may now fit next to ones that didn't fit before: start over
      i = -1;
      break;
    }
  }
  return out;
}

function join(a: Joined, b: Joined): Joined | null {
  if (!sameStyle(a.style, b.style)) return null;
  // Two faces back to back in one plane: the cells lie on either side of it, so they can't overlap.
  const touch = a.faces.some((f) => b.faces.some((g) => f.n.dot(g.n) < -1 + 1e-5 && Math.abs(f.d + g.d) < 1e-3));
  if (!touch) return null;
  const box = new THREE.Box3().setFromPoints(a.pts).expandByScalar(1e-3);
  if (!box.intersectsBox(new THREE.Box3().setFromPoints(b.pts))) return null;
  // They form one convex shape when the hull around both holds nothing but the two of them.
  const all = [...a.pts, ...b.pts];
  const hull = convexHull(all);
  const volume = volumeOf(all, hull);
  if (volume - volumeOf(a.pts, a.faces) - volumeOf(b.pts, b.faces) > volume * 1e-5) return null;
  const corners = [...new Set(hull.flatMap((f) => f.idx))].map((i) => all[i]!);
  return { cells: [...a.cells, ...b.cells], pts: corners, faces: convexHull(corners), style: a.style };
}
