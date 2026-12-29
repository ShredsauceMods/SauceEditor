/**
 * Cover a convex polygon with rectangles: the 2D heart of turning slanted shapes into boxes.
 *
 * The polygon is cut into horizontal strips (in a frame lined up with one of its edges). Each strip
 * gets the biggest rectangle that fits inside it. What's left over is a thin sawtooth along each
 * slanted edge, which is covered by "band" rectangles lying flat against that edge. A band that
 * would stick out at a sharp corner is split into shorter, thinner pieces until every piece passes
 * the caller's `ok` test (which knows what may be poked into: the ground, neighbouring parts…).
 * Leftovers smaller than `eps` at sharp corners are allowed.
 */

export interface Rect2 {
  cx: number; cy: number; // center
  ux: number; uy: number; // unit direction of the width
  w: number; h: number; // width along u, height along v = (-uy, ux)
  /** Covers slivers next to a slanted edge and overlaps the strips (so its end faces get pulled back). */
  band?: boolean;
}
type P = [number, number];

export interface CoverOpts {
  eps: number;
  /** Is this rectangle allowed (doesn't poke out where it would be seen)? */
  ok: (r: Rect2) => boolean;
  /** Direction for the strips (e.g. along the ground edge). Defaults to the longest edge. */
  dir?: P;
}

const dot = (a: P, b: P) => a[0] * b[0] + a[1] * b[1];
const sub = (a: P, b: P): P => [a[0] - b[0], a[1] - b[1]];

export function polyArea(poly: P[]): number {
  let s = 0;
  for (let i = 0; i < poly.length; i++) { const a = poly[i]!, b = poly[(i + 1) % poly.length]!; s += a[0] * b[1] - a[1] * b[0]; }
  return s / 2;
}

/** Clip a convex polygon to the half-plane n·p ≤ c. */
export function clipPoly(poly: P[], n: P, c: number): P[] {
  const out: P[] = [];
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i]!, b = poly[(i + 1) % poly.length]!;
    const sa = dot(n, a) - c, sb = dot(n, b) - c;
    if (sa <= 0) out.push(a);
    if ((sa < 0 && sb > 0) || (sa > 0 && sb < 0)) {
      const t = sa / (sa - sb);
      out.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
    }
  }
  return out;
}

export function rectCorners(r: Rect2): P[] {
  const vx = -r.uy, vy = r.ux;
  const hw = r.w / 2, hh = r.h / 2;
  return [[-hw, -hh], [hw, -hh], [hw, hh], [-hw, hh]].map(([a, b]) => [r.cx + r.ux * a! + vx * b!, r.cy + r.uy * a! + vy * b!] as P);
}

export function rectContains(r: Rect2, p: P, slack = 0): boolean {
  const dx = p[0] - r.cx, dy = p[1] - r.cy;
  const a = dx * r.ux + dy * r.uy, b = -dx * r.uy + dy * r.ux;
  return Math.abs(a) <= r.w / 2 + slack && Math.abs(b) <= r.h / 2 + slack;
}

/** Try several strip counts and keep the cover with the fewest pieces. */
export function cover2D(polyIn: P[], opts: CoverOpts): Rect2[] {
  const dirs: P[] = [];
  if (opts.dir) dirs.push(opts.dir);
  else {
    // every distinct edge direction, longest first
    const es = polyIn.map((a, i) => { const b = polyIn[(i + 1) % polyIn.length]!; return [b[0] - a[0], b[1] - a[1]] as P; })
      .sort((p, q) => Math.hypot(q[0], q[1]) - Math.hypot(p[0], p[1]));
    for (const e of es) {
      const l = Math.hypot(e[0], e[1]);
      if (l < 1e-9) continue;
      const d: P = [e[0] / l, e[1] / l];
      if (!dirs.some((x) => Math.abs(x[0] * d[1] - x[1] * d[0]) < 1e-6)) dirs.push(d);
    }
  }
  let best: Rect2[] | null = null;
  for (const dir of dirs.slice(0, 8)) {
    for (const m of [1, 2, 3, 4, 6, 8, 12, 16]) {
      const r = coverWith(polyIn, { ...opts, dir }, m);
      if (r && (!best || r.length < best.length)) best = r;
      if (best && best.length <= 1) return best;
    }
  }
  return best ?? coverWith(polyIn, opts, 32) ?? [];
}

function coverWith(polyIn: P[], opts: CoverOpts, mult: number): Rect2[] | null {
  const poly = polyArea(polyIn) < 0 ? polyIn.slice().reverse() : polyIn.slice();
  const n = poly.length;
  if (n < 3) return [];
  // Frame: u along the chosen direction, v to its left.
  let u: P;
  if (opts.dir) { const l = Math.hypot(opts.dir[0], opts.dir[1]); u = [opts.dir[0] / l, opts.dir[1] / l]; }
  else {
    let bestL = -1; u = [1, 0];
    for (let i = 0; i < n; i++) {
      const e = sub(poly[(i + 1) % n]!, poly[i]!);
      const l = Math.hypot(e[0], e[1]);
      if (l > bestL + 1e-9) { bestL = l; u = [e[0] / l, e[1] / l]; }
    }
  }
  const v: P = [-u[1], u[0]];
  const loc = poly.map((p) => [dot(p, u), dot(p, v)] as P);
  const size = Math.max(...loc.map((p) => Math.abs(p[0]))) + Math.max(...loc.map((p) => Math.abs(p[1])));
  const tiny = Math.max(1e-7, size * 1e-7);

  // Edges in the local frame.
  const edges = loc.map((a, i) => {
    const b = loc[(i + 1) % n]!;
    const dx = b[0] - a[0], dy = b[1] - a[1], len = Math.hypot(dx, dy);
    return { i, a, b, len, slanted: Math.abs(dx) > len * 1e-6 && Math.abs(dy) > len * 1e-6 };
  });

  const ys = [...new Set(loc.map((p) => p[1]))].sort((a, b) => a - b);
  const breaks: number[] = [];
  for (const y of ys) if (!breaks.length || y - breaks[breaks.length - 1]! > tiny) breaks.push(y);

  const xRange = (y: number): [number, number] => {
    let lo = Infinity, hi = -Infinity;
    for (const e of edges) {
      const y0 = Math.min(e.a[1], e.b[1]), y1 = Math.max(e.a[1], e.b[1]);
      if (y < y0 - tiny || y > y1 + tiny) continue;
      if (Math.abs(e.b[1] - e.a[1]) < tiny) { lo = Math.min(lo, e.a[0], e.b[0]); hi = Math.max(hi, e.a[0], e.b[0]); continue; }
      const t = Math.min(1, Math.max(0, (y - e.a[1]) / (e.b[1] - e.a[1])));
      const x = e.a[0] + (e.b[0] - e.a[0]) * t;
      lo = Math.min(lo, x); hi = Math.max(hi, x);
    }
    return [lo, hi];
  };
  // Which edge forms the left / right boundary between two y values (the interval has no vertex inside).
  const sideEdge = (y0: number, y1: number, left: boolean) => {
    const ym = (y0 + y1) / 2;
    let best: typeof edges[0] | null = null, bx = left ? Infinity : -Infinity;
    for (const e of edges) {
      const lo = Math.min(e.a[1], e.b[1]), hi = Math.max(e.a[1], e.b[1]);
      if (ym < lo || ym > hi || hi - lo < tiny) continue;
      const x = e.a[0] + (e.b[0] - e.a[0]) * ((ym - e.a[1]) / (e.b[1] - e.a[1]));
      if (left ? x < bx : x > bx) { bx = x; best = e; }
    }
    return best;
  };

  const out: Rect2[] = [];
  const toWorld = (x0: number, x1: number, y0: number, y1: number): Rect2 => {
    const cxl = (x0 + x1) / 2, cyl = (y0 + y1) / 2;
    return { cx: u[0] * cxl + v[0] * cyl, cy: u[1] * cxl + v[1] * cyl, ux: u[0], uy: u[1], w: x1 - x0, h: y1 - y0 };
  };
  const need = new Map<number, number>(); // slanted edge index -> band depth needed

  for (let k = 0; k + 1 < breaks.length; k++) {
    const Y0 = breaks[k]!, Y1 = breaks[k + 1]!;
    const le = sideEdge(Y0, Y1, true), re = sideEdge(Y0, Y1, false);
    const slanted = (le?.slanted ? 1 : 0) + (re?.slanted ? 1 : 0);
    const parts = slanted ? mult : 1;
    for (let s = 0; s < parts; s++) {
      const y0 = Y0 + ((Y1 - Y0) * s) / parts, y1 = Y0 + ((Y1 - Y0) * (s + 1)) / parts;
      const r0 = xRange(y0), r1 = xRange(y1);
      const L = Math.max(r0[0], r1[0]), R = Math.min(r0[1], r1[1]);
      const hasRect = R - L > tiny * 10;
      if (hasRect) out.push(toWorld(L, R, y0, y1));
      // Leftover slivers on each side, measured from their own edge.
      let slice = clipPoly(loc, [0, -1], -y0);
      slice = clipPoly(slice, [0, 1], y1);
      const mid = hasRect ? null : (Math.max(r0[0], r1[0]) + Math.min(r0[1], r1[1])) / 2;
      for (const [edge, leftSide] of [[le, true], [re, false]] as const) {
        if (!edge || !edge.slanted) continue;
        const cut = leftSide ? (hasRect ? L : Math.max(mid!, Math.min(r0[0], r1[0]))) : (hasRect ? R : Math.min(mid!, Math.max(r0[1], r1[1])));
        // If the other side isn't slanted, this edge has to cover the whole leftover.
        const other = leftSide ? re : le;
        const whole = !hasRect && !other?.slanted;
        const part = whole ? slice : leftSide ? clipPoly(slice, [1, 0], cut) : clipPoly(slice, [-1, 0], -cut);
        const ex = edge.b[0] - edge.a[0], ey = edge.b[1] - edge.a[1];
        const nx = -ey / edge.len, ny = ex / edge.len; // inward normal (polygon is CCW)
        let dmax = 0;
        for (const p of part) dmax = Math.max(dmax, (p[0] - edge.a[0]) * nx + (p[1] - edge.a[1]) * ny);
        need.set(edge.i, Math.max(need.get(edge.i) ?? 0, dmax));
      }
    }
  }

  for (const [ei, D] of need) {
    if (D <= opts.eps * 0.5) continue;
    const a = poly[ei]!, b = poly[(ei + 1) % n]!;
    const bands = band(poly, a, b, D + opts.eps * 0.25, opts);
    if (!bands) return null;
    out.push(...bands);
  }
  return out;
}

/** Rectangles flat against edge a→b, inward depth up to D, split near sharp corners until they pass ok(). */
function band(poly: P[], a: P, b: P, D: number, opts: CoverOpts): Rect2[] | null {
  const ex = b[0] - a[0], ey = b[1] - a[1], len = Math.hypot(ex, ey);
  const t: P = [ex / len, ey / len];
  const nI: P = [-t[1], t[0]];
  const rect = (x0: number, x1: number, d: number): Rect2 => ({
    cx: a[0] + t[0] * (x0 + x1) / 2 + nI[0] * d / 2,
    cy: a[1] + t[1] * (x0 + x1) / 2 + nI[1] * d / 2,
    ux: t[0], uy: t[1], w: x1 - x0, h: d,
  });
  // Depth actually needed over [x0, x1]: how far the polygon reaches from the edge there (at most D).
  const req = (x0: number, x1: number) => {
    let s = clipPoly(poly, [-t[0], -t[1]], -(dot(a, t) + x0));
    s = clipPoly(s, t, dot(a, t) + x1);
    let m = 0;
    for (const p of s) m = Math.max(m, (p[0] - a[0]) * nI[0] + (p[1] - a[1]) * nI[1]);
    return Math.min(D, m);
  };
  const minLen = Math.max(opts.eps * 0.1, len * 1e-4);
  // Deepest passing piece over [x0, x1], or null if it can't reach the depth needed there.
  const fit = (x0: number, x1: number): Rect2 | null | "skip" => {
    const r = req(x0, x1);
    if (r <= opts.eps * 0.5) return "skip"; // only a sliver thinner than the tolerance is left here
    if (opts.ok(rect(x0, x1, D))) return { ...rect(x0, x1, D), band: true };
    const lo = Math.max(r - opts.eps * 0.75, Math.min(r, opts.eps * 0.1));
    if (!opts.ok(rect(x0, x1, lo))) return null;
    let good = lo, bad = D;
    for (let k = 0; k < 10; k++) { const m = (good + bad) / 2; if (opts.ok(rect(x0, x1, m))) good = m; else bad = m; }
    return { ...rect(x0, x1, good), band: true };
  };
  // Greedy from each end toward the middle: the longest piece that fits, then the next.
  const out: Rect2[] = [];
  let x = 0, guard = 0;
  while (x < len - 1e-9) {
    if (++guard > 300) return null;
    const whole = fit(x, len);
    if (whole) { if (whole !== "skip") out.push(whole); break; }
    let good = -1, bad = len;
    if (fit(x, x + minLen)) good = x + minLen;
    else return null;
    for (let k = 0; k < 14; k++) { const m = (good + bad) / 2; if (fit(x, m)) good = m; else bad = m; }
    const piece = fit(x, good)!;
    if (piece !== "skip") out.push(piece);
    x = good;
  }
  return out;
}

/** For tests: points of the polygon (deeper than eps from its border) that no rectangle covers. */
export function uncovered(poly: P[], rects: Rect2[], eps: number, samples = 60): P[] {
  const xs = poly.map((p) => p[0]), ys = poly.map((p) => p[1]);
  const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
  const ccw = polyArea(poly) < 0 ? poly.slice().reverse() : poly;
  const missed: P[] = [];
  for (let i = 0; i <= samples; i++) for (let j = 0; j <= samples; j++) {
    const p: P = [x0 + ((x1 - x0) * i) / samples, y0 + ((y1 - y0) * j) / samples];
    let depth = Infinity;
    for (let k = 0; k < ccw.length; k++) {
      const a = ccw[k]!, b = ccw[(k + 1) % ccw.length]!;
      const e = sub(b, a), l = Math.hypot(e[0], e[1]);
      depth = Math.min(depth, ((p[0] - a[0]) * -e[1] + (p[1] - a[1]) * e[0]) / l);
    }
    if (depth <= eps) continue;
    if (!rects.some((r) => rectContains(r, p, 1e-9))) missed.push(p);
  }
  return missed;
}
