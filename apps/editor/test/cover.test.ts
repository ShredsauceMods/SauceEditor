import { describe, it, expect } from "vitest";
import { coverPolygon, rectCorners, type Limit, type P, type Rect2 } from "../src/geom/cover";

const slack = 0.05, lip = 0.01, open = 0.025;
/** The polygon's own edges as limits; edges marked `soft` rest on something, so boxes may go 5 further there. */
const limitsOf = (poly: P[], soft: boolean[]): Limit[] => poly.map((a, i) => {
  const b = poly[(i + 1) % poly.length]!, l = Math.hypot(b[0] - a[0], b[1] - a[1]), n: P = [(b[1] - a[1]) / l, -(b[0] - a[0]) / l];
  return { n, c: n[0] * a[0] + n[1] * a[1], slack, lip, far: soft[i] ? 5 : 0 };
});
const inside = (r: Rect2, p: P) => {
  const dx = p[0] - r.cx, dy = p[1] - r.cy;
  return Math.abs(dx * r.ux + dy * r.uy) <= r.w / 2 + 1e-6 && Math.abs(dy * r.ux - dx * r.uy) <= r.h / 2 + 1e-6;
};
const cases: [name: string, poly: P[], soft: boolean[], most: number][] = [
  ["rectangle", [[0, 0], [10, 0], [10, 4], [0, 4]], [], 1],
  ["ramp", [[0, 0], [10, 0], [10, 4]], [], 12],
  ["ramp on the ground", [[0, 0], [10, 0], [10, 4]], [true], 4],
  ["gable half", [[0, 0], [5, 0], [5, 7], [0, 4]], [true, true], 3],
  ["house", [[0, 0], [10, 0], [10, 4], [5, 7], [0, 4]], [], 3],
  ["steep triangle", [[0, 0], [4, 0], [2, 8]], [true], 10],
  ["turned hexagon", Array.from({ length: 6 }, (_, k): P => [3 * Math.cos((k * Math.PI) / 3 + 0.3), 3 * Math.sin((k * Math.PI) / 3 + 0.3)]), [], 4],
  ["thin sliver", [[0, 0], [20, 0], [20, 0.6]], [], 8],
];
describe("coverPolygon", () => {
  for (const [name, poly, soft, most] of cases) it(name, () => {
    const limits = limitsOf(poly, soft);
    const ok = (r: Rect2) => rectCorners(r).every((p) => limits.every((l) => l.n[0] * p[0] + l.n[1] * p[1] <= l.c + l.slack + (l.far ?? 0)));
    const rects = coverPolygon(poly, { limits, open, ok, tries: 3000 });
    expect(rects.length).toBeLessThanOrEqual(most);
    for (const r of rects) for (const p of rectCorners(r)) for (const l of limits) expect(l.n[0] * p[0] + l.n[1] * p[1]).toBeLessThanOrEqual(l.c + l.slack + (l.far ?? 0) + 1e-6);
    // every point is covered, apart from slivers right next to the outline
    const xs = poly.map((p) => p[0]), ys = poly.map((p) => p[1]), missed: P[] = [];
    for (let i = 0; i <= 90; i++) for (let j = 0; j <= 90; j++) {
      const p: P = [Math.min(...xs) + ((Math.max(...xs) - Math.min(...xs)) * i) / 90, Math.min(...ys) + ((Math.max(...ys) - Math.min(...ys)) * j) / 90];
      if (limits.every((l) => l.n[0] * p[0] + l.n[1] * p[1] < l.c - open * 1.2) && !rects.some((r) => inside(r, p))) missed.push(p);
    }
    expect(missed).toEqual([]);
  });
  it("skips what's covered already", () => {
    const poly: P[] = [[0, 0], [10, 0], [10, 4], [0, 4]];
    expect(coverPolygon(poly, { limits: limitsOf(poly, []), open, done: [{ cx: 5, cy: 2, ux: 1, uy: 0, w: 10, h: 4 }] })).toEqual([]);
  });
});
