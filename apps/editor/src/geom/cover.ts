/**
 * Cover a convex polygon with as few rectangles as possible. This is the heart of turning a shape
 * into boxes: every flat side of the shape has to be made of rectangles.
 *
 * 1. Make thousands of candidate rectangles that fit in the polygon: lined up with each edge (and
 *    with the middle of each sharp corner), at many depths, each as long as it can be. Deep ones
 *    fill the middle, thin ones reach far into sharp corners.
 * 2. Pick a few that cover test points spread over the polygon, more of them near corners.
 * 3. Cut the picked rectangles out of the polygon exactly. If anything is left, put test points
 *    there and pick what's missing.
 * 4. Keep taking a few out and filling the hole again. Keep the result when it needs fewer. The last
 *    one to fill a hole is made to measure, so it doesn't have to be one of the candidates.
 */
export type P = [number, number];
export interface Rect2 {
  cx: number; cy: number; // center
  ux: number; uy: number; // unit direction of the width
  w: number; h: number; // width along u, height along v = (-uy, ux)
  /** Uses the extra room of limits with `far`. */
  far?: boolean;
}
/** Rectangles stay on the side n·p ≤ c. Their corners may cross it by `slack`, unless they lie flat along it. */
export interface Limit {
  n: P; c: number; slack: number;
  /** How far corners may cross it anywhere. Up to `slack` is only for right next to a corner of the polygon. */
  lip?: number;
  /** How much further they may go where nobody sees it (into the ground, a neighbouring part). */
  far?: number;
}

export interface CoverOpts {
  limits: Limit[];
  /** How wide a sliver may stay open along the outline. */
  open: number;
  /** Checks a rectangle that goes past a limit with `far`: `quick` looks at its corners only. */
  ok?: (r: Rect2, quick: boolean) => boolean;
  /** Parts that are covered already. */
  done?: Rect2[];
  /** How hard to look for fewer rectangles. */
  tries?: number;
}

/** A line just inside an edge, from `from` to `to` along t. */
interface Rim { a: P; t: P; from: number; to: number }
/**
 * A place that has to be covered. On a rim that means a stretch around `at`: a rectangle that only
 * touches the edge with a corner would leave a gap right next to it.
 */
interface Spot { p: P; rim?: Rim; at?: number }
const spot = (p: P): Spot => ({ p });

const dot = (a: P, b: P) => a[0] * b[0] + a[1] * b[1];

export function polyArea(poly: P[]): number {
  let s = 0;
  for (let i = 0; i < poly.length; i++) { const a = poly[i]!, b = poly[(i + 1) % poly.length]!; s += a[0] * b[1] - a[1] * b[0]; }
  return s / 2;
}
/** The part of a convex polygon where n·p ≤ c. */
export function clipPoly(poly: P[], n: P, c: number): P[] {
  const out: P[] = [];
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i]!, b = poly[(i + 1) % poly.length]!;
    const sa = dot(n, a) - c, sb = dot(n, b) - c;
    if (sa <= 0) out.push(a);
    if ((sa < 0 && sb > 0) || (sa > 0 && sb < 0)) { const t = sa / (sa - sb); out.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]); }
  }
  return out;
}
export function rectCorners(r: Rect2): P[] {
  const vx = -r.uy, vy = r.ux, hw = r.w / 2, hh = r.h / 2;
  return [[-hw, -hh], [hw, -hh], [hw, hh], [-hw, hh]].map(([a, b]) => [r.cx + r.ux * a! + vx * b!, r.cy + r.uy * a! + vy * b!] as P);
}

/** The four sides of a rectangle: it's where n·p ≤ c for all of them. */
export function sidesOf(r: Rect2): [P, number][] {
  const v: P = [-r.uy, r.ux], u: P = [r.ux, r.uy], cu = r.cx * u[0] + r.cy * u[1], cv = r.cx * v[0] + r.cy * v[1];
  return [[u, cu + r.w / 2], [[-u[0], -u[1]], -cu + r.w / 2], [v, cv + r.h / 2], [[-v[0], -v[1]], -cv + r.h / 2]];
}
/** What's left of the convex pieces after cutting out a rectangle. Slivers thinner than `thin` are dropped. */
export function cutOut(pieces: P[][], r: Rect2, thin: number): P[][] {
  const sides = sidesOf(r), out: P[][] = [];
  for (const piece of pieces) {
    if (sides.some(([n, c]) => piece.every((p) => dot(n, p) >= c - 1e-12))) { out.push(piece); continue; } // doesn't touch it
    let rest = piece;
    for (const [n, c] of sides) {
      const off = clipPoly(rest, [-n[0], -n[1]], -c);
      if (off.length >= 3 && thickness(off) > thin) out.push(off);
      rest = clipPoly(rest, n, c);
      if (rest.length < 3) break;
    }
  }
  return out;
}
/** Smallest width of a convex polygon. */
function thickness(poly: P[]): number {
  let best = Infinity;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i]!, b = poly[(i + 1) % poly.length]!, ex = b[0] - a[0], ey = b[1] - a[1], l = Math.hypot(ex, ey);
    if (l < 1e-12) continue;
    let far = 0;
    for (const p of poly) far = Math.max(far, ((p[1] - a[1]) * ex - (p[0] - a[0]) * ey) / l);
    best = Math.min(best, far);
  }
  return best === Infinity ? 0 : best;
}
const center = (poly: P[]): P => [poly.reduce((s, p) => s + p[0], 0) / poly.length, poly.reduce((s, p) => s + p[1], 0) / poly.length];

/** The polygon itself, when it already is a rectangle. */
function asRect(poly: P[]): Rect2 | null {
  if (poly.length !== 4) return null;
  const [a, b, c, d] = poly as [P, P, P, P], w = Math.hypot(b[0] - a[0], b[1] - a[1]), h = Math.hypot(d[0] - a[0], d[1] - a[1]);
  const u: P = [(b[0] - a[0]) / w, (b[1] - a[1]) / w], v: P = [(d[0] - a[0]) / h, (d[1] - a[1]) / h];
  if (Math.abs(dot(u, v)) > 1e-6 || Math.hypot(a[0] + c[0] - b[0] - d[0], a[1] + c[1] - b[1] - d[1]) > 1e-6 * (w + h)) return null;
  return { cx: (a[0] + c[0]) / 2, cy: (a[1] + c[1]) / 2, ux: u[0], uy: u[1], w, h };
}

export function coverPolygon(polyIn: P[], o: CoverOpts): Rect2[] {
  const poly = polyArea(polyIn) < 0 ? polyIn.slice().reverse() : polyIn;
  const n = poly.length;
  const whole = o.done?.length ? null : asRect(poly);
  if (whole) return [whole];
  // Slivers may stay open next to a corner, but not at its very tip, and not along the edges: people
  // ride those.
  let goal = poly;
  const tips: P[] = [];
  const rims: Rim[] = []; // just inside each edge, away from its corners
  poly.forEach((a, i) => {
    const b = poly[(i + 1) % n]!, p = poly[(i + n - 1) % n]!;
    const l = Math.hypot(b[0] - a[0], b[1] - a[1]), k = Math.hypot(p[0] - a[0], p[1] - a[1]);
    if (l < 1e-9 || k < 1e-9) return;
    const out: P = [(b[1] - a[1]) / l, -(b[0] - a[0]) / l];
    goal = clipPoly(goal, out, dot(out, a) - o.open);
    if (l > o.open * 6) rims.push({ a: [a[0] - out[0] * 1e-3, a[1] - out[1] * 1e-3], t: [(b[0] - a[0]) / l, (b[1] - a[1]) / l], from: o.open * 2, to: l - o.open * 2 });
    const m: P = [(b[0] - a[0]) / l + (p[0] - a[0]) / k, (b[1] - a[1]) / l + (p[1] - a[1]) / k], ml = Math.hypot(m[0], m[1]);
    const half = Math.sqrt(Math.max(0, 1 - (ml / 2) ** 2)); // sine of half the corner's angle
    for (let d = o.open * 1.1; half > 1e-3 && d < o.open / half; d += o.open * 0.5) tips.push([a[0] + (m[0] / ml) * d, a[1] + (m[1] / ml) * d]);
  });
  if (goal.length < 3) return [];
  const thin = o.open * 0.02, done = o.done ?? [];
  const start = done.reduce((pieces, r) => cutOut(pieces, r, thin), [goal]);
  const openRims = (rs: Rect2[]): Spot[] => rims.flatMap((e) => gaps(e, [...done, ...rs], o.open * 0.5));
  const openTips = tips.filter((p) => !done.some((r) => holds(r, p))).map(spot), rimsAtStart = openRims([]);
  if (!start.length && !openTips.length && !rimsAtStart.length) return [];
  /** Spots in the places these rectangles leave open: none when they cover everything. */
  const missed = (rs: Rect2[]): Spot[] => [
    ...rs.reduce((pieces, r) => (pieces.length ? cutOut(pieces, r, thin) : pieces), start)
      .flatMap((piece) => { const c = center(piece); return [c, ...piece.map((p): P => [p[0] + (c[0] - p[0]) * 0.1, p[1] + (c[1] - p[1]) * 0.1])]; }).map(spot),
    ...openTips.filter((s) => !rs.some((r) => holds(r, s.p))),
    ...openRims(rs),
  ];

  const search = new Search(candidates(poly, goal, o), [...start.flatMap((piece) => testPoints(piece, o.open)).map(spot), ...openTips, ...rimsAtStart]);
  const rects = (set: number[]) => set.map((c) => search.rects[c]!);
  const best = search.solve({
    tries: o.tries ?? 900,
    made: fitter(poly, o),
    allowed: (r) => o.ok?.(r, false) ?? true,
    missed: (set) => missed(rects(set)),
    cost: (r) => overhang(r, o.limits),
  });
  return tighten(rects(best), o, (rs) => !missed(rs).length);
}

/** Points in the stretches of a line that no rectangle covers (stretches shorter than `small` don't count). */
function gaps(e: Rim, rs: Rect2[], small: number): Spot[] {
  const covered = rs.map((r) => stretch(r, e)).filter((c): c is [number, number] => !!c);
  covered.sort((p, q) => p[0] - q[0]);
  const out: Spot[] = [];
  const add = (lo: number, hi: number) => {
    if (hi - lo <= small) return;
    const n = Math.min(12, Math.ceil((hi - lo) / (small * 8)));
    for (let k = 0; k <= n; k++) { const at = lo + ((hi - lo) * (k + 0.02)) / (n + 0.04); out.push({ p: [e.a[0] + e.t[0] * at, e.a[1] + e.t[1] * at], rim: e, at }); }
  };
  let at = e.from;
  for (const [lo, hi] of covered) { if (lo > at) add(at, Math.min(lo, e.to)); at = Math.max(at, hi); if (at >= e.to) return out; }
  add(at, e.to);
  return out;
}

/** How far a rectangle's corners stick out past the limits, added up. Where nobody sees it, that hardly counts. */
function overhang(r: Rect2, limits: Limit[]): number {
  let t = 0;
  for (const p of rectCorners(r)) for (const l of limits) t += Math.max(0, dot(l.n, p) - l.c) * (r.far && l.far ? 0.02 : 1);
  return t;
}
/** The stretch of a rim that a rectangle covers. */
function stretch(r: Rect2, e: Rim): [number, number] | null {
  let lo = -Infinity, hi = Infinity;
  for (const [ux, uy, half] of [[r.ux, r.uy, r.w / 2], [-r.uy, r.ux, r.h / 2]] as const) {
    const at = (e.a[0] - r.cx) * ux + (e.a[1] - r.cy) * uy, per = e.t[0] * ux + e.t[1] * uy;
    if (Math.abs(per) < 1e-9) { if (Math.abs(at) > half + 1e-7) return null; continue; }
    const p = (-half - at) / per, q = (half - at) / per;
    lo = Math.max(lo, Math.min(p, q)); hi = Math.min(hi, Math.max(p, q));
  }
  return hi > lo ? [lo, hi] : null;
}
/** The stretch of the rim around a spot that has to be covered by one rectangle. */
const need = (s: Spot): [number, number] => [Math.max(s.rim!.from, s.at! - 0.04), Math.min(s.rim!.to, s.at! + 0.04)];
/** Whether a rectangle that covers this stretch of the rim covers enough around the spot. */
function around(s: Spot, c: [number, number]): boolean {
  const [from, to] = need(s);
  return c[0] <= from + 1e-7 && c[1] >= to - 1e-7;
}
function covers(r: Rect2, s: Spot): boolean {
  if (!s.rim) return holds(r, s.p);
  const c = stretch(r, s.rim);
  return !!c && around(s, c);
}
function holds(r: Rect2, p: P): boolean {
  const dx = p[0] - r.cx, dy = p[1] - r.cy;
  return Math.abs(dx * r.ux + dy * r.uy) <= r.w / 2 + 1e-7 && Math.abs(dy * r.ux - dx * r.uy) <= r.h / 2 + 1e-7;
}

/** A limit as seen from a turned frame: a·x + b·y ≤ c. */
interface Line { a: number; b: number; c: number }
/** The limits as seen from a frame turned to u. Lying flat along a limit, a rectangle gets no slack. */
function limitsAlong(u: P, limits: Limit[], slack: (l: Limit) => number, far: boolean): Line[] {
  const v: P = [-u[1], u[0]];
  return limits.map((l) => {
    const a = dot(l.n, u), b = dot(l.n, v), len = Math.hypot(a, b), flat = Math.abs(a) < len * 2e-3 || Math.abs(b) < len * 2e-3;
    return { a, b, c: l.c + (far ? l.far ?? 0 : 0) + (flat ? 1e-5 : slack(l)) };
  });
}
/** How far left and right you can go at height y, between lo and hi. */
function span(L: Line[], y: number, lo: number, hi: number): [number, number] | null {
  for (const l of L) {
    const c = l.c - l.b * y;
    if (Math.abs(l.a) < 1e-9) { if (c < -1e-9) return null; } else if (l.a > 0) hi = Math.min(hi, c / l.a); else lo = Math.max(lo, c / l.a);
  }
  return hi > lo ? [lo, hi] : null;
}
/** Left, right, bottom and top, as seen from a turned frame. */
type Bounds = [number, number, number, number];
/** From a frame turned to u back to the polygon's. */
const turned = (u: P, x: number, y: number): P => [u[0] * x - u[1] * y, u[1] * x + u[0] * y];
function boundsOf(r: Rect2): Bounds {
  const x = r.cx * r.ux + r.cy * r.uy, y = r.cy * r.ux - r.cx * r.uy;
  return [x - r.w / 2, x + r.w / 2, y - r.h / 2, y + r.h / 2];
}
function rect(u: P, x0: number, x1: number, y0: number, y1: number, far: boolean): Rect2 {
  const [cx, cy] = turned(u, (x0 + x1) / 2, (y0 + y1) / 2);
  return { cx, cy, ux: u[0], uy: u[1], w: x1 - x0, h: y1 - y0, far };
}
/** Next to a corner of the polygon. */
const nearCorner = (p: P, poly: P[], o: CoverOpts) => poly.some((v) => Math.hypot(v[0] - p[0], v[1] - p[1]) < o.open * 9);
/** How much further than allowed along an edge a point sticks out. */
const excess = (p: P, l: Limit) => dot(l.n, p) - l.c - Math.max(2e-3, l.lip ?? 0);
/**
 * What sticks out is a bump for whoever rides that side. So up to `slack` is only allowed right next
 * to a corner of the polygon. Along an edge it's `lip`.
 */
function cleanPoint(p: P, poly: P[], o: CoverOpts, far: boolean): boolean {
  return o.limits.every((l) => (far && l.far) || excess(p, l) <= 0) || nearCorner(p, poly, o);
}
/** The same for a whole rectangle: a side that sticks out has to be near a corner from end to end. */
function clean(r: Rect2, poly: P[], o: CoverOpts): boolean {
  const c = rectCorners(r);
  return o.limits.every((l) => (r.far && l.far) || c.every((p, i) => {
    const q = c[(i + 1) % 4]!, a = excess(p, l), b = excess(q, l);
    if (a <= 0 && b <= 0) return true;
    const t = a / (a - b), cross: P = [p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t];
    return nearCorner(a > 0 ? p : cross, poly, o) && nearCorner(b > 0 ? q : cross, poly, o);
  }));
}

/** Makes rectangles to measure: around what one has to cover, if that fits in the polygon. */
function fitter(poly: P[], o: CoverOpts): Task["made"] {
  const lines = new Map<P, { full: Line[]; flush: Line[] }>();
  return (u, bounds) => {
    let f = lines.get(u);
    if (!f) lines.set(u, f = { full: limitsAlong(u, o.limits, (l) => l.slack, false), flush: limitsAlong(u, o.limits, () => 0, false) });
    const { full, flush } = f, under = (L: Line[], x: number, y: number) => L.every((l) => l.a * x + l.b * y <= l.c + 1e-9);
    const inside = (x: number, y: number) => under(full, x, y) && (under(flush, x, y) || cleanPoint(turned(u, x, y), poly, o, false));
    const fits = ([x0, x1, y0, y1]: Bounds) => inside(x0, y0) && inside(x1, y0) && inside(x1, y1) && inside(x0, y1);
    if (!fits(bounds)) return null;
    // a bit of overlap on every side with room for it, or else up to the edge (a rim is 1 mm inside it)
    let s = bounds;
    for (const k of [0, 1, 2, 3]) for (const more of [0.02, 1e-3]) {
      const t = s.slice() as Bounds;
      t[k]! += k % 2 ? more : -more;
      if (fits(t)) { s = t; break; }
    }
    const r = rect(u, ...s, false);
    return clean(r, poly, o) ? r : null;
  };
}
/** Pulls corners that stick out back in, as long as everything stays covered. */
function tighten(rs: Rect2[], o: CoverOpts, covers: (rs: Rect2[]) => boolean): Rect2[] {
  const out = rs.slice();
  for (let i = 0; i < out.length; i++) {
    if (out[i]!.far) { out[i] = shorten(out, i, o.limits, covers); continue; }
    const r = out[i]!, u: P = [r.ux, r.uy], [x0, x1, y0, y1] = boundsOf(r);
    for (const slack of [0, 0.35, 0.7]) {
      const L = limitsAlong(u, o.limits, (l) => Math.min(l.slack, l.slack * slack), !!r.far);
      const s = span(L, y0, x0, x1), t = s && span(L, y1, s[0], s[1]);
      if (!t) continue;
      const smaller = rect(u, t[0], t[1], y0, y1, !!r.far);
      if (smaller.w >= r.w - 1e-9) break;
      const next = out.slice(); next[i] = smaller;
      if (covers(next)) { out[i] = smaller; break; }
    }
  }
  return out;
}

/** Pulls in the sides of a rectangle that are in a hidden place, so it goes no deeper than needed. */
function shorten(rs: Rect2[], i: number, limits: Limit[], covers: (rs: Rect2[]) => boolean): Rect2 {
  const r = rs[i]!, s = boundsOf(r);
  const made = (e: Bounds) => rect([r.ux, r.uy], ...e, true);
  const corners = [[3, 0], [1, 2], [0, 1], [2, 3]]; // of each side
  const hidden = (q: Rect2, side: number) => { const c = rectCorners(q); return corners[side]!.some((k) => limits.some((l) => l.far && dot(l.n, c[k]!) > l.c + 1e-3)); };
  for (const side of [0, 1, 2, 3]) {
    if (!hidden(made(s), side)) continue;
    let keep = s[side]!, gone = s[side ^ 1]!;
    for (let k = 0; k < 14; k++) {
      const m = (keep + gone) / 2, e = s.slice() as Bounds;
      e[side] = m;
      const next = rs.slice(); next[i] = made(e);
      if (hidden(next[i]!, side) && covers(next)) keep = m; else gone = m;
    }
    s[side] = keep;
  }
  return made(s);
}

/** Numbers growing by a fixed factor: fine steps near an edge or corner, coarse ones further in. */
function steps(from: number, to: number, factor: number): number[] {
  const out: number[] = [];
  for (let d = from; d < to; d *= factor) out.push(d);
  return out;
}

function candidates(poly: P[], goal: P[], o: CoverOpts): Rect2[] {
  // Two directions are the same when that makes less than 0.2 mm difference at the far end. Any more
  // and a rectangle no longer lies flat along the edge.
  const dirs: P[] = [], same = 2e-4 / Math.max(...poly.map((p) => Math.hypot(p[0] - poly[0]![0], p[1] - poly[0]![1])));
  const addDir = (x: number, y: number) => {
    const l = Math.hypot(x, y);
    if (l < 1e-9) return;
    const d: P = [x / l, y / l];
    // (turned by a quarter it's the same direction)
    if (!dirs.some((e) => Math.abs(e[0] * d[1] - e[1] * d[0]) < same || Math.abs(dot(e, d)) < same)) dirs.push(d);
  };
  const n = poly.length;
  poly.forEach((a, i) => { const b = poly[(i + 1) % n]!; addDir(b[0] - a[0], b[1] - a[1]); });
  poly.forEach((a, i) => {
    const p = poly[(i + n - 1) % n]!, q = poly[(i + 1) % n]!;
    const lp = Math.hypot(p[0] - a[0], p[1] - a[1]) || 1, lq = Math.hypot(q[0] - a[0], q[1] - a[1]) || 1;
    const e: P = [(p[0] - a[0]) / lp, (p[1] - a[1]) / lp], f: P = [(q[0] - a[0]) / lq, (q[1] - a[1]) / lq];
    if (dot(e, f) > 0.17) addDir(e[0] + f[0], e[1] + f[1]); // sharper than 80 degrees
  });
  const out: Rect2[] = [];
  for (const u of dirs) {
    const v: P = [-u[1], u[0]];
    const ys = poly.map((p) => dot(p, v)), low = Math.min(...ys), high = Math.max(...ys);
    const xs = poly.map((p) => dot(p, u)), west = Math.min(...xs), east = Math.max(...xs), room = o.open * 4;
    const lines = (slack: (l: Limit) => number, far = false) => limitsAlong(u, o.limits, slack, far);
    const full = lines((l) => l.slack), lip = lines((l) => l.lip ?? 0), flush = lines(() => 0);
    /** Heights worth trying: the corners, and steps away from them that grow by `factor`. */
    const heights = (factor: number, even: number, beyond: number): number[] => {
      const marks: number[] = [];
      // (the first of a few marks in the same spot counts, so the exact ones come first)
      const add = (y: number) => { if (y > low - beyond && y < high + beyond && !marks.some((m) => Math.abs(m - y) < 1e-4)) marks.push(y); };
      for (const l of flush) if (Math.abs(l.a) < 2e-3 && Math.abs(l.b) > 1e-6) add((l.c - 1e-5) / l.b);
      const from = [...ys, ...goal.map((p) => dot(p, v))], grow = steps(o.open * 0.6, high - low + beyond, factor);
      from.forEach(add);
      for (const y of from) for (const d of grow) { add(y + d); add(y - d); }
      for (let k = 1; k < even; k++) add(low + ((high - low) * k) / even);
      return marks.sort((a, b) => a - b);
    };
    /** How far left and right a rectangle can go at height y: next to a corner further than elsewhere. */
    const ends = (y: number, more: Line[], less: Line[], away: number, far: boolean): [number, number] | null => {
      const m = span(more, y, west - away, east + away), s = span(less, y, west - away, east + away);
      if (!m) return null;
      const lo = cleanPoint(turned(u, m[0], y), poly, o, far) ? m[0] : s?.[0], hi = cleanPoint(turned(u, m[1], y), poly, o, far) ? m[1] : s?.[1];
      return lo !== undefined && hi !== undefined && hi > lo ? [lo, hi] : null;
    };
    const pairs = (Y: number[], S: ([number, number] | null)[], use: (lo: number, hi: number, y0: number, y1: number) => void) => {
      const fits = (k: number, lo: number, hi: number) => !!S[k] && S[k]![0] <= lo && S[k]![1] >= hi;
      for (let i = 0; i < Y.length; i++) for (let j = i + 1; S[i] && j < Y.length; j++) {
        if (!S[j]) continue;
        const lo = Math.max(S[i]![0], S[j]![0]), hi = Math.min(S[i]![1], S[j]![1]);
        // (if it can be higher or lower without getting shorter, that one is made too, and is better)
        if (hi - lo >= o.open && Y[j]! - Y[i]! >= o.open * 0.5 && !fits(i - 1, lo, hi) && !fits(j + 1, lo, hi)) use(lo, hi, Y[i]!, Y[j]!);
      }
    };
    const add = (r: Rect2) => { if (clean(r, poly, o)) out.push(r); };
    const Y = heights(1.6, 8, room);
    // some that stay inside, and some with corners that stick out as far as allowed
    pairs(Y, Y.map((y) => span(flush, y, west - room, east + room)), (lo, hi, y0, y1) => add(rect(u, lo, hi, y0, y1, false)));
    pairs(Y, Y.map((y) => ends(y, full, lip, room, false)), (lo, hi, y0, y1) => add(rect(u, lo, hi, y0, y1, false)));

    // Where nobody sees it, a rectangle may go further. How far depends on what's there, so try it out.
    if (!o.ok || !o.limits.some((l) => l.far)) continue;
    const fullFar = lines((l) => l.slack, true), lipFar = lines((l) => l.lip ?? 0, true), away = Math.min((east - west + high - low) * 0.5, Math.max(...o.limits.map((l) => l.far ?? 0)));
    const Z = heights(2.6, 4, away);
    pairs(Z, Z.map((y) => ends(y, fullFar, lipFar, away, true)), (lo, hi, y0, y1) => {
      const fits = (x0: number, x1: number) => o.ok!(rect(u, x0, x1, y0, y1, true), true);
      if (!fits(lo, hi)) {
        // start from the part inside the polygon and stretch each end as far as it goes
        const at = (y: number) => span(lip, Math.max(low, Math.min(high, y)), lo, hi), s = at(y0), t = at(y1);
        if (!s || !t) return;
        let x0 = Math.max(s[0], t[0]), x1 = Math.min(s[1], t[1]);
        if (x1 - x0 < o.open || !fits(x0, x1)) return;
        const reach = (from: number, to: number, ok: (x: number) => boolean) => { if (ok(to)) return to; for (let k = 0; k < 7; k++) { const m = (from + to) / 2; if (ok(m)) from = m; else to = m; } return from; };
        x1 = reach(x1, hi, (x) => fits(x0, x)); x0 = reach(x0, lo, (x) => fits(x, x1));
        lo = x0; hi = x1;
      }
      add(rect(u, lo, hi, y0, y1, true));
    });
  }
  return out;
}

/** Points to cover: an even grid, plus fans of points running into every corner. */
function testPoints(poly: P[], open: number): P[] {
  const c = center(poly), out: P[] = [c];
  const xs = poly.map((p) => p[0]), ys = poly.map((p) => p[1]);
  const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
  const N = 14;
  const inside = (p: P) => poly.every((a, i) => { const b = poly[(i + 1) % poly.length]!; return (b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]) >= 0; });
  for (let i = 0; i < N; i++) for (let j = 0; j < N; j++) { const p: P = [x0 + ((x1 - x0) * (i + 0.5)) / N, y0 + ((y1 - y0) * (j + 0.5)) / N]; if (inside(p)) out.push(p); }
  poly.forEach((a, i) => {
    const p = poly[(i + poly.length - 1) % poly.length]!, q = poly[(i + 1) % poly.length]!;
    for (const f of [0.0005, 0.12, 0.3, 0.5, 0.7, 0.88, 0.9995]) {
      const t: P = [p[0] + (q[0] - p[0]) * f, p[1] + (q[1] - p[1]) * f], l = Math.hypot(t[0] - a[0], t[1] - a[1]);
      for (const d of [open * 0.05, ...steps(open * 0.5, l, 1.5)]) out.push([a[0] + ((t[0] - a[0]) * d) / l, a[1] + ((t[1] - a[1]) * d) / l]);
    }
  });
  return out;
}

/** What a search has to know about the polygon. */
interface Task {
  tries: number;
  /** A rectangle along u around these bounds, if there's room for one. */
  made: (u: P, bounds: Bounds) => Rect2 | null;
  allowed: (r: Rect2) => boolean;
  /** Spots this set leaves open. */
  missed: (set: number[]) => Spot[];
  /** Of two answers with as many rectangles, the one that costs least wins. */
  cost: (r: Rect2) => number;
}

/** Which candidate rectangles cover which spots, and picking a small set that covers them all. */
class Search {
  private spots: Spot[] = [];
  private words: number;
  private bits: Uint32Array; // one row of `words` per candidate: the spots it covers
  private all: Uint32Array; // the spots in use
  private choices: number[] = []; // how many candidates cover each spot
  private on = new Map<number, number[]>(); // and which, for the spots where that was needed
  private bounds: Bounds[] = []; // of each candidate, as seen from its own direction
  private groups: { u: P; from: number; to: number }[] = []; // neighbours in the list with the same direction
  private dirs: P[]; // every direction there is
  private banned = new Set<number>();
  private approved = new Set<number>();
  private seed = 7;

  constructor(readonly rects: Rect2[], spots: Spot[]) {
    this.words = Math.ceil(spots.length / 32) + 8;
    this.bits = new Uint32Array(rects.length * this.words);
    this.all = new Uint32Array(this.words);
    rects.forEach((_, c) => this.list(c));
    this.dirs = this.groups.map((g) => g.u);
    this.add(spots);
  }
  private random(): number { return (this.seed = (this.seed * 16807) % 2147483647) / 2147483647; }

  private list(c: number): void {
    const r = this.rects[c]!, last = this.groups[this.groups.length - 1], [x0, x1, y0, y1] = boundsOf(r);
    if (last && last.u[0] === r.ux && last.u[1] === r.uy) last.to = c + 1; else this.groups.push({ u: [r.ux, r.uy], from: c, to: c + 1 });
    this.bounds.push([x0 - 1e-7, x1 + 1e-7, y0 - 1e-7, y1 + 1e-7]);
  }
  /** More spots to cover. Leaves out what no rectangle can reach, and tells how many are left. */
  private add(more: Spot[]): number {
    const from = this.spots.length, plain = more.filter((s) => !s.rim), rims = more.filter((s) => s.rim), spots = [...plain, ...rims];
    if (from + spots.length > this.words * 32) this.widen(from + spots.length);
    const { bits, words: W, bounds } = this, hits = new Uint32Array(spots.length);
    const hit = (c: number, k: number) => { bits[c * W + ((from + k) >> 5)]! |= 1 << ((from + k) & 31); hits[k]!++; };
    const a = new Float64Array(plain.length), b = new Float64Array(plain.length);
    for (const g of this.groups) {
      // the spots from low to high as seen from this direction, so each candidate only looks at a few
      const [ux, uy] = g.u, up = plain.map((s) => s.p[1] * ux - s.p[0] * uy), order = plain.map((_, k) => k).sort((p, q) => up[p]! - up[q]!);
      order.forEach((k, i) => { a[i] = plain[k]!.p[0] * ux + plain[k]!.p[1] * uy; b[i] = up[k]!; });
      for (let c = g.from; c < g.to; c++) {
        const [x0, x1, y0, y1] = bounds[c]!;
        let lo = 0, hi = b.length;
        while (lo < hi) { const m = (lo + hi) >> 1; if (b[m]! < y0) lo = m + 1; else hi = m; }
        for (; lo < b.length && b[lo]! <= y1; lo++) if (a[lo]! >= x0 && a[lo]! <= x1) hit(c, order[lo]!);
      }
    }
    for (const e of new Set(rims.map((s) => s.rim!))) this.rects.forEach((r, c) => {
      const s = stretch(r, e);
      if (s) rims.forEach((x, k) => { if (x.rim === e && around(x, s)) hit(c, plain.length + k); });
    });
    if (hits.every((n) => !n)) return 0;
    let added = 0;
    spots.forEach((s, k) => {
      const p = from + k;
      this.spots.push(s); this.choices.push(hits[k]!);
      if (hits[k] && (!this.banned.size || this.rectsOn(p).some((c) => !this.banned.has(c)))) { this.all[p >> 5]! |= 1 << (p & 31); added++; }
    });
    return added;
  }
  /** The candidates that cover a spot. */
  private rectsOn(p: number): number[] {
    let l = this.on.get(p);
    if (!l) {
      this.on.set(p, l = []);
      for (let c = 0, at = p >> 5; c < this.rects.length; c++, at += this.words) if (this.bits[at]! & (1 << (p & 31))) l.push(c);
    }
    return l;
  }
  /** Makes room for this many spots. */
  private widen(spots: number): void {
    const old = this.words, words = Math.ceil(spots / 32) + 8, bits = new Uint32Array(this.rects.length * words), all = new Uint32Array(words);
    for (let c = 0; c < this.rects.length; c++) bits.set(this.bits.subarray(c * old, (c + 1) * old), c * words);
    all.set(this.all);
    this.words = words; this.bits = bits; this.all = all;
  }
  /** One more candidate. Gives its number. */
  private include(r: Rect2): number {
    const c = this.rects.push(r) - 1, W = this.words;
    if (this.bits.length < (c + 1) * W) { const bits = new Uint32Array((c + 500) * W); bits.set(this.bits); this.bits = bits; }
    this.list(c);
    this.spots.forEach((s, p) => { if (covers(r, s)) { this.bits[c * W + (p >> 5)]! |= 1 << (p & 31); this.choices[p]!++; this.on.get(p)?.push(c); } });
    return c;
  }

  /**
   * Starts with a quick answer, then keeps taking a few rectangles out and filling the hole again.
   * `now` wanders between equally good answers, `best` is the best one so far.
   */
  solve(t: Task): number[] {
    let best: number[] | null = null, bestCost = 0, now: number[] = [];
    for (let k = 0; k < t.tries && best?.length !== 1; k++) {
      const keep = best || k > 8 ? now.slice() : []; // (at first, starting over beats piling up)
      if (best) for (let d = Math.min(keep.length, 2 + Math.floor(this.random() * 2)); d > 0; d--) keep.splice(Math.floor(this.random() * keep.length), 1);
      const filled = this.fill(keep, best ? now.length : Infinity, best ? 0.12 : 0, t);
      if (!filled) continue;
      let next = thinOut(filled, (set) => this.open(set).every((v) => !v));
      const bad = next.filter((c) => !this.approved.has(c) && !t.allowed(this.rects[c]!));
      for (const c of next) if (bad.includes(c)) this.banned.add(c); else this.approved.add(c);
      if (bad.length) { if (!best) now = next.filter((c) => !bad.includes(c)); continue; }
      const open = t.missed(next);
      if (open.length && this.add(open)) { if (!best) now = next; continue; }
      if (!best) next = thinOut(next, (set) => !t.missed(set).some((s) => this.reaches(s)));
      now = next;
      const cost = now.reduce((s, c) => s + t.cost(this.rects[c]!), 0);
      if (!best || now.length < best.length || (now.length === best.length && cost < bestCost - 1e-9)) { best = now; bestCost = cost; }
    }
    return best ?? now.filter((c) => t.allowed(this.rects[c]!));
  }
  private reaches(s: Spot): boolean { return this.rects.some((r, c) => !this.banned.has(c) && covers(r, s)); }
  /** The spots this set leaves open. */
  private open(set: number[]): Uint32Array {
    const W = this.words, open = this.all.slice();
    for (const c of set) for (let w = 0, at = c * W; w < W; w++) open[w]! &= ~this.bits[at + w]!;
    return open;
  }
  /**
   * Adds rectangles to the set until every spot is covered: always for the open spot with the
   * fewest choices, the rectangle that covers most open spots. Null when it takes more than `limit`.
   */
  private fill(from: number[], limit: number, noise: number, t: Task): number[] | null {
    const W = this.words, B = this.bits, set = from.slice(), open = this.open(set);
    let left = [...open.keys()].filter((w) => open[w]); // the words with open spots
    for (;;) {
      let p = -1, few = Infinity;
      for (const w of left) for (let v = open[w]!; v; v &= v - 1) { const k = lowest(v, w); if (this.choices[k]! < few) { few = this.choices[k]!; p = k; } }
      if (p < 0) return set;
      if (set.length >= limit) return null;
      if (set.length === limit - 2) { const c = this.madeFor(open, left, t); if (c >= 0) return [...set, c]; }
      let best = -1, most = 0;
      for (const c of this.rectsOn(p)) {
        let n = 0;
        for (let i = 0, at = c * W; i < left.length; i++) { const w = left[i]!, v = open[w]! & B[at + w]!; if (v) n += bitCount(v); }
        if (n * (1 + noise) <= most || this.banned.has(c)) continue;
        const score = noise ? n * (1 + noise * this.random()) : n;
        if (score > most) { most = score; best = c; }
      }
      if (best < 0) { open[p >> 5]! &= ~(1 << (p & 31)); continue; } // nothing reaches it: leave it open
      set.push(best);
      for (const w of left) open[w]! &= ~B[best * W + w]!;
      left = left.filter((w) => open[w]);
    }
  }
  /** One rectangle made to measure for everything that's still open. Gives its number, or -1 when there's no room for one. */
  private madeFor(open: Uint32Array, left: number[], t: Task): number {
    const pts: P[] = [];
    for (const w of left) for (let v = open[w]!; v; v &= v - 1) {
      const s = this.spots[lowest(v, w)]!, { p, rim } = s;
      if (rim) for (const d of need(s)) pts.push([rim.a[0] + rim.t[0] * d, rim.a[1] + rim.t[1] * d]); else pts.push(p);
    }
    if (pts.length > 200) return -1; // (that's never just one)
    for (const u of this.dirs) {
      const b: Bounds = [Infinity, -Infinity, Infinity, -Infinity];
      for (const p of pts) { const x = dot(p, u), y = p[1] * u[0] - p[0] * u[1]; b[0] = Math.min(b[0], x); b[1] = Math.max(b[1], x); b[2] = Math.min(b[2], y); b[3] = Math.max(b[3], y); }
      const r = t.made(u, b);
      if (r) return this.include(r);
    }
    return -1;
  }
}
/** Drops everything the rest can do without. */
function thinOut(set: number[], enough: (set: number[]) => boolean): number[] {
  for (const c of set.slice()) { const rest = set.filter((x) => x !== c); if (enough(rest)) set = rest; }
  return set;
}
/** The number of the lowest spot in word w with bits v. */
const lowest = (v: number, w: number) => w * 32 + 31 - Math.clz32(v & -v);
function bitCount(v: number): number {
  v -= (v >>> 1) & 0x55555555;
  v = (v & 0x33333333) + ((v >>> 2) & 0x33333333);
  return (((v + (v >>> 4)) & 0x0f0f0f0f) * 0x01010101) >>> 24;
}
