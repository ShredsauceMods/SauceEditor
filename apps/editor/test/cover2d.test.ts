import { describe, it, expect } from "vitest";
import { cover2D, uncovered, rectCorners, type Rect2 } from "../src/geom/cover2d";
type P = [number, number];

// ok(): every corner inside the polygon (within eps), except across edges marked as hidden (ground).
function okFor(poly: P[], eps: number, hidden: boolean[] = []) {
  return (r: Rect2) => rectCorners(r).every((p) => poly.every((a, i) => {
    const b = poly[(i + 1) % poly.length]!;
    const ex = b[0] - a[0], ey = b[1] - a[1], l = Math.hypot(ex, ey);
    const d = ((p[0] - a[0]) * -ey + (p[1] - a[1]) * ex) / l; // inward distance
    return d >= -eps - 1e-9 || hidden[i];
  }));
}
const eps = 0.05;
const cases: [string, P[], boolean[]][] = [
  ["rectangle", [[0, 0], [10, 0], [10, 4], [0, 4]], []],
  ["ramp on ground", [[0, 0], [10, 0], [10, 4]], [true]],
  ["gable half", [[0, 0], [5, 0], [5, 7], [0, 4]], [true, true]],
  ["pentagon house", [[0, 0], [10, 0], [10, 4], [5, 7], [0, 4]], [true]],
  ["steep triangle", [[0, 0], [4, 0], [2, 8]], [true]],
  ["rotated hexagon", Array.from({ length: 6 }, (_, k) => [3 * Math.cos(k + 0.3), 3 * Math.sin(k + 0.3)] as P), []],
  ["thin sliver", [[0, 0], [20, 0], [20, 0.6]], []],
];
describe("cover2D", () => {
  for (const [name, poly, hidden] of cases) it(name, () => {
    const ok = okFor(poly, eps, hidden);
    const rects = cover2D(poly, { eps, ok });
    expect(rects.length).toBeGreaterThan(0);
    for (const r of rects) expect(ok(r)).toBe(true);
    expect(uncovered(poly, rects, eps * 1.01)).toEqual([]);
    console.log(name, rects.length, "pieces");
  });
});
