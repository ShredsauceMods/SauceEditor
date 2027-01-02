/**
 * Rebuild a 3D model out of blocks. The model becomes a solid (a distance grid, so holes and loose
 * faces don't matter); then blocks at any angle are grown inside it, and the ones that cover the most
 * of what's still bare, in a matching color, are kept.
 */
export interface Soup {
  /** 9 numbers per triangle. */ pos: Float32Array;
  /** 6 per triangle: where its corners are on the picture. */ uv: Float32Array | null;
  /** 9 per triangle: colors of its corners. */ tint: Float32Array | null;
  /** Which material a triangle has. */ mat: Uint16Array;
  mats: { color: [number, number, number]; pic: { w: number; h: number; data: Uint8ClampedArray } | null }[];
}
const linear = Array.from({ length: 256 }, (_, i) => (i / 255 <= 0.04045 ? i / 255 / 12.92 : ((i / 255 + 0.055) / 1.055) ** 2.4));
/** Color at a spot of a triangle (amounts of light, 0 to 1). */
function colorOf(m: Soup, t: number, u: number, v: number): [number, number, number] {
  const mt = m.mats[m.mat[t]!]!, c: [number, number, number] = [...mt.color], w = [1 - u - v, u, v];
  if (m.tint) for (let q = 0; q < 3; q++) c[q]! *= w[0]! * m.tint[t * 9 + q]! + w[1]! * m.tint[t * 9 + 3 + q]! + w[2]! * m.tint[t * 9 + 6 + q]!;
  if (mt.pic && m.uv) { const p = mt.pic, a = w[0]! * m.uv[t * 6]! + w[1]! * m.uv[t * 6 + 2]! + w[2]! * m.uv[t * 6 + 4]!, b = w[0]! * m.uv[t * 6 + 1]! + w[1]! * m.uv[t * 6 + 3]! + w[2]! * m.uv[t * 6 + 5]!, i = (Math.min(p.h - 1, Math.floor((b - Math.floor(b)) * p.h)) * p.w + Math.min(p.w - 1, Math.floor((a - Math.floor(a)) * p.w))) * 4; for (let q = 0; q < 3; q++) c[q]! *= linear[p.data[i + q]!]!; }
  return c;
}
export interface ModelOpts { /** How far a block may stand out, as a share of the model's size. */ slack: number; maxBlocks: number; budgetMs?: number; seed?: number; grid?: number }
export interface ModelBlock { c: [number, number, number]; /** Three axes, one after another. */ ax: number[]; s: [number, number, number]; color: [number, number, number] }
export interface ModelFit { blocks: ModelBlock[]; /** Share of the visible surface that's covered. */ covered: number; ms: number }

type N3 = [number, number, number];
const cross = (a: number[], b: number[]): N3 => [a[1]! * b[2]! - a[2]! * b[1]!, a[2]! * b[0]! - a[0]! * b[2]!, a[0]! * b[1]! - a[1]! * b[0]!];
const dot = (a: ArrayLike<number>, b: ArrayLike<number>) => a[0]! * b[0]! + a[1]! * b[1]! + a[2]! * b[2]!;
const unit = (a: number[]): N3 | null => { const l = Math.hypot(a[0]!, a[1]!, a[2]!); return l < 1e-12 ? null : [a[0]! / l, a[1]! / l, a[2]! / l]; };

/** Squared distance from a point to a triangle. */
function triDist2(px: number, py: number, pz: number, t: Float32Array, o: number): number {
  const ax = t[o]!, ay = t[o + 1]!, az = t[o + 2]!, abx = t[o + 3]! - ax, aby = t[o + 4]! - ay, abz = t[o + 5]! - az, acx = t[o + 6]! - ax, acy = t[o + 7]! - ay, acz = t[o + 8]! - az;
  const apx = px - ax, apy = py - ay, apz = pz - az, d1 = abx * apx + aby * apy + abz * apz, d2 = acx * apx + acy * apy + acz * apz;
  const at = (u: number, v: number) => { const x = apx - u * abx - v * acx, y = apy - u * aby - v * acy, z = apz - u * abz - v * acz; return x * x + y * y + z * z; };
  if (d1 <= 0 && d2 <= 0) return at(0, 0);
  const bpx = apx - abx, bpy = apy - aby, bpz = apz - abz, d3 = abx * bpx + aby * bpy + abz * bpz, d4 = acx * bpx + acy * bpy + acz * bpz;
  if (d3 >= 0 && d4 <= d3) return at(1, 0);
  const vc = d1 * d4 - d3 * d2; if (vc <= 0 && d1 >= 0 && d3 <= 0) return at(d1 / (d1 - d3 || 1), 0);
  const cpx = apx - acx, cpy = apy - acy, cpz = apz - acz, d5 = abx * cpx + aby * cpy + abz * cpz, d6 = acx * cpx + acy * cpy + acz * cpz;
  if (d6 >= 0 && d5 <= d6) return at(0, 1);
  const vb = d5 * d2 - d1 * d6; if (vb <= 0 && d2 >= 0 && d6 <= 0) return at(0, d2 / (d2 - d6 || 1));
  const va = d3 * d6 - d5 * d4; if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) { const w = (d4 - d3) / (d4 - d3 + (d5 - d6) || 1); return at(1 - w, w); }
  const k = 1 / (va + vb + vc || 1); return at(vb * k, vc * k);
}

export function fitModel(m: Soup, o: ModelOpts): ModelFit {
  const T0 = performance.now(), P = m.pos, nT = P.length / 9; let sd = (o.seed ?? 1) * 7919 + 13; const rnd = () => ((sd = (sd * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity]; for (let i = 0; i < P.length; i++) { const k = i % 3; lo[k] = Math.min(lo[k]!, P[i]!); hi[k] = Math.max(hi[k]!, P[i]!); }
  const big = Math.max(hi[0]! - lo[0]!, hi[1]! - lo[1]!, hi[2]! - lo[2]!); if (!(big > 0)) return { blocks: [], covered: 0, ms: 0 };
  const eps = big * o.slack, h = Math.max(big / (o.grid ?? 128), eps * 0.45), pad = 4;
  // ---- distance grid ----
  const n = [0, 1, 2].map((k) => Math.ceil((hi[k]! - lo[k]!) / h) + 1 + 2 * pad) as N3, org = lo.map((v) => v - pad * h), sy = n[0], sz = n[0] * n[1], D = new Float32Array(n[0] * n[1] * n[2]).fill(1e9), band = 3;
  for (let t = 0; t < nT; t++) {
    const q = t * 9, a = [0, 0, 0], b = [0, 0, 0]; for (let k = 0; k < 3; k++) { const x = P[q + k]!, y = P[q + 3 + k]!, z = P[q + 6 + k]!; a[k] = Math.max(0, Math.floor((Math.min(x, y, z) - org[k]!) / h) - band); b[k] = Math.min(n[k]! - 1, Math.ceil((Math.max(x, y, z) - org[k]!) / h) + band); }
    // big slanted triangles: skip nodes far from the plane
    const N = unit(cross([P[q + 3]! - P[q]!, P[q + 4]! - P[q + 1]!, P[q + 5]! - P[q + 2]!], [P[q + 6]! - P[q]!, P[q + 7]! - P[q + 1]!, P[q + 8]! - P[q + 2]!])), d0 = N ? N[0] * P[q]! + N[1] * P[q + 1]! + N[2] * P[q + 2]! : 0, lim = band * h;
    for (let k = a[2]!; k <= b[2]!; k++) for (let j = a[1]!; j <= b[1]!; j++) for (let i = a[0]!; i <= b[0]!; i++) {
      const x = org[0]! + i * h, y = org[1]! + j * h, z = org[2]! + k * h; if (N && Math.abs(N[0] * x + N[1] * y + N[2] * z - d0) > lim) continue;
      const id = i + j * sy + k * sz, d = triDist2(x, y, z, P, q); if (d < D[id]!) D[id] = d;
    }
  }
  for (let i = 0; i < D.length; i++) D[i] = Math.sqrt(D[i]!);
  // everything reachable from outside is outside; the rest (walls and what they close in) is solid
  const out = new Uint8Array(D.length), stack = [0]; out[0] = 1; const wall = 0.75 * h;
  while (stack.length) { const id = stack.pop()!, i = id % sy, j = Math.floor((id % sz) / sy), k = Math.floor(id / sz); for (const [q, ok] of [[id - 1, i > 0], [id + 1, i < n[0] - 1], [id - sy, j > 0], [id + sy, j < n[1] - 1], [id - sz, k > 0], [id + sz, k < n[2] - 1]] as [number, boolean][]) if (ok && !out[q] && D[q]! > wall) { out[q] = 1; stack.push(q); } }
  for (let i = 0; i < D.length; i++) D[i] = Math.min(D[i]!, 4 * h) * (out[i] || D[i]! <= wall ? 1 : -1);
  const at = (x: number, y: number, z: number): number => {
    const u = (x - org[0]!) / h, v = (y - org[1]!) / h, w = (z - org[2]!) / h, i = Math.floor(u), j = Math.floor(v), k = Math.floor(w); if (i < 0 || j < 0 || k < 0 || i >= n[0] - 1 || j >= n[1] - 1 || k >= n[2] - 1) return 4 * h;
    const a = u - i, b = v - j, c = w - k, q = i + j * sy + k * sz;
    return ((D[q]! * (1 - a) + D[q + 1]! * a) * (1 - b) + (D[q + sy]! * (1 - a) + D[q + sy + 1]! * a) * b) * (1 - c) + ((D[q + sz]! * (1 - a) + D[q + sz + 1]! * a) * (1 - b) + (D[q + sz + sy]! * (1 - a) + D[q + sz + sy + 1]! * a) * b) * c;
  };
  // ---- spots on the surface ----
  const area = new Float64Array(nT + 1), norm: (N3 | null)[] = []; for (let t = 0; t < nT; t++) { const q = t * 9, c = cross([P[q + 3]! - P[q]!, P[q + 4]! - P[q + 1]!, P[q + 5]! - P[q + 2]!], [P[q + 6]! - P[q]!, P[q + 7]! - P[q + 1]!, P[q + 8]! - P[q + 2]!]); norm.push(unit(c)); area[t + 1] = area[t]! + Math.hypot(...c) / 2; }
  let SC0: N3[] = [];
  const want = 24000, S: number[] = [], SN: N3[] = [], SC: N3[] = [], ST: number[] = [];
  for (let q = 0, t = 0; q < want; q++) {
    const a = ((q + rnd()) / want) * area[nT]!; while (t < nT - 1 && area[t + 1]! < a) t++; const N = norm[t]; if (!N) continue;
    let u = rnd(), v = rnd(); if (u + v > 1) { u = 1 - u; v = 1 - v; } const b = t * 9, p = [0, 1, 2].map((k) => P[b + k]! + u * (P[b + 3 + k]! - P[b + k]!) + v * (P[b + 6 + k]! - P[b + k]!));
    // only what can be seen: outside air right next to it, on one side or the other
    const see = (s: number) => { const r = 1.6 * h, g = (Math.round((p[0]! + N[0] * s * r - org[0]!) / h)) + Math.round((p[1]! + N[1] * s * r - org[1]!) / h) * sy + Math.round((p[2]! + N[2] * s * r - org[2]!) / h) * sz; return !!out[g]; };
    const f = see(1), g = !f && see(-1); if (!f && !g) continue; S.push(p[0]!, p[1]!, p[2]!); SN.push(g ? [-N[0], -N[1], -N[2]] : N); SC.push(colorOf(m, t, u, v)); ST.push(t);
  }
  // the color of the nearest visible spot, for the air and the skin around the model
  const CF = new Int32Array(D.length).fill(-1), CD = new Float32Array(D.length).fill(1e9);
  for (let i = 0; i < SN.length; i++) { const a = [0, 1, 2].map((k) => Math.round((S[i * 3 + k]! - org[k]!) / h)); for (let z = -2; z <= 2; z++) for (let y = -2; y <= 2; y++) for (let x = -2; x <= 2; x++) { const q = [a[0]! + x, a[1]! + y, a[2]! + z]; if (q.some((v, k) => v < 0 || v >= n[k]!)) continue; const id = q[0]! + q[1]! * sy + q[2]! * sz, d = (org[0]! + q[0]! * h - S[i * 3]!) ** 2 + (org[1]! + q[1]! * h - S[i * 3 + 1]!) ** 2 + (org[2]! + q[2]! * h - S[i * 3 + 2]!) ** 2; if (d < CD[id]!) { CD[id] = d; CF[id] = i; } } }
  const colorAt = (x: number, y: number, z: number): number => { const i = Math.round((x - org[0]!) / h), j = Math.round((y - org[1]!) / h), k = Math.round((z - org[2]!) / h); return i < 0 || j < 0 || k < 0 || i >= n[0] || j >= n[1] || k >= n[2] ? -1 : CF[i + j * sy + k * sz]!; };
  // fewer spots are enough for scoring
  { const keep = Math.max(1, Math.floor(SN.length / 7000)); if (keep > 1) { const m0 = SN.length; SC0 = SC.slice(); let w = 0; for (let i = 0; i < m0; i += keep, w++) { for (let k = 0; k < 3; k++) S[w * 3 + k] = S[i * 3 + k]!; SN[w] = SN[i]!; SC[w] = SC[i]!; ST[w] = ST[i]!; } S.length = w * 3; SN.length = w; SC.length = w; ST.length = w; } else SC0 = SC; }
  const nS = SN.length; if (!nS) return { blocks: [], covered: 0, ms: performance.now() - T0 };
  // ---- growing a block ----
  let tight: N3 | null = null; // set while growing a block that must stay within its own color
  const tmp = [0, 0, 0], okAt = (ax: number[], a: number, b: number, c: number) => { for (let k = 0; k < 3; k++) tmp[k] = ax[k]! * a + ax[3 + k]! * b + ax[6 + k]! * c; const d = at(tmp[0]!, tmp[1]!, tmp[2]!); if (d > eps) return false; if (!tight || d < -0.8 * eps) return true; const q = colorAt(tmp[0]!, tmp[1]!, tmp[2]!); return q < 0 || like(SC0[q]!, tight) > 0; };
  const sideOk = (ax: number[], L: number[], H: number[], k: number, v: number): boolean => {
    const i1 = (k + 1) % 3, i2 = (k + 2) % 3, m1 = Math.min(24, Math.max(1, Math.ceil((H[i1]! - L[i1]!) / (1.2 * h)))), m2 = Math.min(24, Math.max(1, Math.ceil((H[i2]! - L[i2]!) / (1.2 * h)))), c = [0, 0, 0]; c[k] = v;
    // corners and edges fail most often: outside in
    for (const [s1, s2] of [[m1, m2], [1, 1]] as const) { if (s1 === 1 && s2 === 1 && (m1 > 1 || m2 > 1)) continue; for (let i = 0; i <= s1; i += s1) for (let j = 0; j <= s2; j += s2) { c[i1] = L[i1]! + ((H[i1]! - L[i1]!) * i) / s1; c[i2] = L[i2]! + ((H[i2]! - L[i2]!) * j) / s2; if (!okAt(ax, c[0]!, c[1]!, c[2]!)) return false; } }
    for (let i = 0; i <= m1; i++) for (let j = 0; j <= m2; j++) { c[i1] = L[i1]! + ((H[i1]! - L[i1]!) * i) / m1; c[i2] = L[i2]! + ((H[i2]! - L[i2]!) * j) / m2; if (!okAt(ax, c[0]!, c[1]!, c[2]!)) return false; }
    return true;
  };
  const grow = (ax: number[], L: number[], H: number[], side: number, limit = Infinity) => {
    const k = side >> 1, up = side & 1, s = up ? 1 : -1, arr = up ? H : L; let step = h, left = Math.min(limit, 2 * big), v = arr[k]!;
    while (left > 1e-9 && step > h * 0.1) { const d = Math.min(step, left); if (sideOk(ax, L, H, k, v + s * d)) { v += s * d; left -= d; } else step *= 0.4; }
    arr[k] = v;
  };
  // compared the way eyes do (dark colors apart too), not by amounts of light
  const eye = (v: number) => Math.sqrt(Math.max(0, v)), like = (a: N3, b: N3) => { const d = Math.hypot(eye(a[0]) - eye(b[0]), eye(a[1]) - eye(b[1]), eye(a[2]) - eye(b[2])); return d < 0.13 ? 1 : d > 0.3 ? -0.6 : 1 - (1.6 * (d - 0.13)) / 0.17; };
  const reach = eps * 1.05;
  /** Spots a block takes care of (w: how well its color fits) and, as negative w, spots it would paint over in a wrong color. */
  const touched = (ax: number[], L: number[], H: number[], color: N3): { hit: number[]; w: number[] } => {
    const hit: number[] = [], w: number[] = [];
    for (let i = 0; i < nS; i++) { const x = S[i * 3]!, y = S[i * 3 + 1]!, z = S[i * 3 + 2]!; const a = ax[0]! * x + ax[1]! * y + ax[2]! * z; if (a < L[0]! - reach || a > H[0]! + reach) continue; const b = ax[3]! * x + ax[4]! * y + ax[5]! * z; if (b < L[1]! - reach || b > H[1]! + reach) continue; const c = ax[6]! * x + ax[7]! * y + ax[8]! * z; if (c < L[2]! - reach || c > H[2]! + reach) continue;
      const l = like(SC[i]!, color); if (l > 0) { hit.push(i); w.push(l); continue; }
      if (a > L[0]! && a < H[0]! && b > L[1]! && b < H[1]! && c > L[2]! - 1e-4 * big && c < H[2]! + 1e-4 * big) { hit.push(i); w.push(l); } }
    return { hit, w };
  };
  /** How clean a block's outside is: 1 when all of it lies on or in the model, less for corners in the air. */
  const clean = (ax: number[], L: number[], H: number[]): number => {
    let air = 0, all = 0; for (let k = 0; k < 3; k++) for (const v of [L[k]!, H[k]!]) { const i1 = (k + 1) % 3, i2 = (k + 2) % 3, A = (H[i1]! - L[i1]!) * (H[i2]! - L[i2]!); for (let i = 0; i < 6; i++) for (let j = 0; j < 6; j++) { const c = [0, 0, 0]; c[k] = v; c[i1] = L[i1]! + ((H[i1]! - L[i1]!) * (i + 0.5)) / 6; c[i2] = L[i2]! + ((H[i2]! - L[i2]!) * (j + 0.5)) / 6; for (let q = 0; q < 3; q++) tmp[q] = ax[q]! * c[0]! + ax[3 + q]! * c[1]! + ax[6 + q]! * c[2]!; const d = at(tmp[0]!, tmp[1]!, tmp[2]!); if (d < -0.8 * h) continue; all += A; air += A * Math.min(1, Math.max(0, (d - 0.25 * eps) / (0.75 * eps))); } }
    return all ? 1 - 0.75 * (air / all) : 1;
  };
  // left and right the same?
  const mid0 = lo.map((v, k) => (v + hi[k]!) / 2); let mirror = -1; for (const k of [0, 2]) { let ok = 0; for (let i = 0; i < nS; i += 3) { const p = [S[i * 3]!, S[i * 3 + 1]!, S[i * 3 + 2]!]; p[k] = 2 * mid0[k]! - p[k]!; if (Math.abs(at(p[0]!, p[1]!, p[2]!)) < 0.8 * h) ok++; } if (ok / Math.ceil(nS / 3) > 0.9) { mirror = k; break; } }
  const done = new Uint8Array(nS); interface Cand { ax: number[]; L: number[]; H: number[]; hit: number[]; w: number[]; color: N3; gain: number; good: number; twin?: Cand | null }
  const value = (c: Cand) => { let g = 0; for (let k = 0; k < c.hit.length; k++) { const l = c.w[k]!; if (l > 0) { if (!done[c.hit[k]!]) g += l; } else g += done[c.hit[k]!] ? l * 2.5 : l * 0.6; } return g * (g > 0 ? c.good : 1); };
  const straight = (ax: number[]) => { let n = 0; for (let k = 0; k < 9; k++) if (Math.abs(ax[k]!) > 0.9995) n++; return n === 3 ? 1 : n ? 0.93 : 0.8; };
  const push = (res: Cand[], ax: number[], L: number[], H: number[], color: N3) => { const c: Cand = { ax, L, H, ...touched(ax, L, H, color), color, gain: 0, good: clean(ax, L, H) * straight(ax) }; c.gain = value(c); if (c.gain > 0) res.push(c); };
  /** The same block on the other side of a symmetrical model. */
  const twinOf = (c: Cand): Cand | null => {
    if (mirror < 0) return null; const k = mirror, m = 2 * mid0[k]!, ax = c.ax.slice(), L = c.L.slice(), H = c.H.slice();
    for (let a = 0; a < 3; a++) { ax[a * 3 + k] = -ax[a * 3 + k]!; L[a]! += ax[a * 3 + k]! * m; H[a]! += ax[a * 3 + k]! * m; }
    // mirrored axes are left-handed: turn one around
    for (let q = 0; q < 3; q++) ax[q] = -ax[q]!; [L[0], H[0]] = [-H[0]!, -L[0]!];
    const t: Cand = { ax, L, H, ...touched(ax, L, H, c.color), color: c.color, gain: 0, good: clean(ax, L, H) * straight(ax) };
    // it is its own twin when it sits in the middle
    const ca = [0, 1, 2].map((q) => c.ax[q]! * (c.L[0]! + c.H[0]!) / 2 + c.ax[3 + q]! * (c.L[1]! + c.H[1]!) / 2 + c.ax[6 + q]! * (c.L[2]! + c.H[2]!) / 2); return Math.abs(ca[k]! - mid0[k]!) < eps * 0.6 && c.ax.every((v, q) => q % 3 !== k || Math.abs(v) < 0.02 || Math.abs(v) > 0.98) ? null : t;
  };
  const seed = (i: number): Cand[] => {
    const N = SN[i]!, p = [S[i * 3]!, S[i * 3 + 1]!, S[i * 3 + 2]!], q = ST[i]! * 9, dirs: N3[] = [];
    const add = (d: number[]) => { const e = unit([0, 1, 2].map((k) => d[k]! - N[k]! * dot(d, N))); if (e && !dirs.some((x) => { const c = Math.abs(dot(x, e)); return c > 0.999 || c < 0.03; })) dirs.push(e); };
    const E = [0, 3, 6].map((a, k) => { const b = [3, 6, 0][k]!; return [0, 1, 2].map((c) => P[q + b + c]! - P[q + a + c]!); }).sort((a, b) => Math.hypot(...b as N3) - Math.hypot(...a as N3));
    if (Math.abs(N[1]) < 0.98) add([0, 1, 0]); else add([1, 0, 0]); for (const e of E) add(e);
    const res: Cand[] = [];
    for (const d of dirs.slice(0, 4)) { const e = cross(N, d), ax = [...d, ...e, ...N], c = [dot(p, d), dot(p, e), dot(p, N)], t = h * 0.3;
      for (const way of [0, 1, 2]) {
        const L = [c[0]! - t, c[1]! - t, c[2]! - h * 0.5], H = [c[0]! + t, c[1]! + t, c[2]!];
        if (way === 1) grow(ax, L, H, 4); if (way === 2) { for (let r = 0; r < 4; r++) for (const s of [0, 1, 2, 3]) grow(ax, L, H, s, h * 3 * 2 ** r); }
        const L2 = L.slice(), H2 = H.slice();
        for (const s of way === 0 ? [2, 3, 0, 1, 4] : [0, 1, 2, 3, 4]) grow(ax, L, H, s);
        push(res, ax, L, H, SC[i]!);
        tight = SC[i]!; if (way !== 2) for (const s of way === 0 ? [2, 3, 0, 1, 4] : [0, 1, 2, 3, 4]) grow(ax, L2, H2, s); else { L2[0] = L2[0]! * 0 + c[0]! - t; L2[1] = c[1]! - t; H2[0] = c[0]! + t; H2[1] = c[1]! + t; for (let r = 0; r < 6; r++) for (const s of [0, 1, 2, 3]) grow(ax, L2, H2, s, h * 3 * 2 ** r); grow(ax, L2, H2, 4); }
        tight = null; push(res, ax, L2, H2, SC[i]!);
      } }
    return res;
  };
  // ---- pick the best, over and over ----
  let pool: Cand[] = []; const chosen: Cand[] = [], end = T0 + (o.budgetMs ?? 8000), least = nS * 0.0006;
  for (const share of [0.5, 0.75, 0.92]) { // plenty of candidates first, then fill in what's left
    const stop = T0 + (o.budgetMs ?? 8000) * share; let tries = 0;
    while (performance.now() < stop && tries++ < 900) { let i = Math.floor(rnd() * nS), g = 0; while (done[i] && g++ < 60) i = Math.floor(rnd() * nS); if (done[i]) break; pool.push(...seed(i)); }
    pool.sort((a, b) => b.gain - a.gain);
    while (chosen.length < o.maxBlocks) {
      let best: Cand | null = null, bv = least; pool.sort((a, b) => b.gain - a.gain);
      for (const c of pool) { if (c.gain <= bv) break; c.gain = value(c); if (c.gain > bv) { bv = c.gain; best = c; } }
      if (!best || performance.now() > end) break;
      if (share < 0.9 && bv < nS * 0.004 / (share > 0.6 ? 2 : 1)) break; // small gains: look for better ones first
      const take = (c: Cand) => { chosen.push(c); c.gain = 0; for (let k = 0; k < c.hit.length; k++) if (c.w[k]! > 0) done[c.hit[k]!] = 1; else done[c.hit[k]!] = 0; };
      take(best); const tw = twinOf(best); if (tw && chosen.length < o.maxBlocks && value(tw) > least * 0.7) take(tw);
    }
    pool = pool.filter((c) => c.gain > least);
  }
  // blocks that no longer show anything of their own go
  const uses = new Int32Array(nS); for (const c of chosen) c.hit.forEach((i, k) => { if (c.w[k]! > 0) uses[i]!++; });
  for (const c of chosen.slice().sort((a, b) => a.hit.length - b.hit.length)) { let own = 0; c.hit.forEach((i, k) => { if (c.w[k]! > 0 && uses[i] === 1) own += c.w[k]!; }); if (own < least * 0.5) { c.hit.forEach((i, k) => { if (c.w[k]! > 0) uses[i]!--; }); chosen.splice(chosen.indexOf(c), 1); } }
  // Where blocks of different colors share a spot, the one with the right color has to be on top.
  // `top`: how far a block reaches out over a spot, and through which of its sides.
  const topOf = (c: Cand, i: number): { t: number; k: number; up: boolean; cos: number } | null => {
    const N = SN[i]!, p = [S[i * 3]!, S[i * 3 + 1]!, S[i * 3 + 2]!]; let t = Infinity, k0 = -1, up = false, cos = 1; const v = [0, 0, 0], d = [0, 0, 0];
    for (let k = 0; k < 3; k++) { v[k] = c.ax[k * 3]! * p[0]! + c.ax[k * 3 + 1]! * p[1]! + c.ax[k * 3 + 2]! * p[2]!; d[k] = c.ax[k * 3]! * N[0] + c.ax[k * 3 + 1]! * N[1] + c.ax[k * 3 + 2]! * N[2]; if (Math.abs(d[k]!) < 0.05) continue; const e = ((d[k]! > 0 ? c.H[k]! : c.L[k]!) - v[k]!) / d[k]!; if (e < t) { t = e; k0 = k; up = d[k]! > 0; cos = Math.abs(d[k]!); } }
    if (k0 < 0 || t < -2.5 * eps || t > 3 * eps) return null; for (let k = 0; k < 3; k++) { const e = v[k]! + d[k]! * t; if (e < c.L[k]! - 0.02 * eps || e > c.H[k]! + 0.02 * eps) return null; }
    return { t, k: k0, up, cos };
  };
  const by: { b: number; ok: boolean }[][] = Array.from({ length: nS }, () => []); chosen.forEach((c, b) => c.hit.forEach((i, k) => by[i]!.push({ b, ok: c.w[k]! > 0 })));
  // blocks can lie over a spot they were never matched with, too
  chosen.forEach((c, b) => { const has = new Set(c.hit); for (let i = 0; i < nS; i++) if (!has.has(i) && like(SC[i]!, c.color) <= 0) { const t = topOf(c, i); if (t) by[i]!.push({ b, ok: false }); } });
  // a side that shows a lot of its own color may only go down a little
  const own = new Int32Array(chosen.length * 6), sunk = new Float64Array(chosen.length * 6); chosen.forEach((c, b) => { c.hit.forEach((i, k) => { if (c.w[k]! > 0) { const t = topOf(c, i); if (t) own[b * 6 + t.k * 2 + (t.up ? 1 : 0)]!++; } }); });
  for (let round = 0; round < 10; round++) {
    const need = new Map<number, number[]>();
    for (let i = 0; i < nS; i++) {
      if (!by[i]!.some((x) => !x.ok)) continue; let best = -Infinity; for (const x of by[i]!) if (x.ok) { const t = topOf(chosen[x.b]!, i); if (t && t.t > best) best = t.t; } if (best === -Infinity) continue;
      for (const x of by[i]!) if (!x.ok) { const t = topOf(chosen[x.b]!, i); if (!t || t.t < best - 0.1 * eps) continue; const id = x.b * 6 + t.k * 2 + (t.up ? 1 : 0), l = need.get(id); const v = (t.t - best + 0.15 * eps) * t.cos; if (l) l.push(v); else need.set(id, [v]); }
    }
    let moved = false; for (const [id, l] of need) { if (l.length < 2) continue; l.sort((a, b) => a - b); const c = chosen[Math.floor(id / 6)]!, k = (id % 6) >> 1, d = Math.min(l[Math.floor(l.length * 0.95)]!, 1.5 * eps, (c.H[k]! - c.L[k]!) * 0.35, (own[id]! > l.length ? 0.6 : 4) * eps - sunk[id]!); if (d < 1e-3 * eps) continue; sunk[id]! += d; if (id & 1) c.H[k]! -= d; else c.L[k]! += d; moved = true; }
    if (!moved) break;
  }
  let cov = 0; for (let i = 0; i < nS; i++) cov += uses[i] ? 1 : 0;
  // one shade for blocks that nearly match, or every wall looks patched
  const shade = chosen.map((c) => { const col: N3 = [0, 0, 0]; let w = 0; c.hit.forEach((i, k) => { if (c.w[k]! > 0.5) { w++; for (let q = 0; q < 3; q++) col[q]! += eye(SC[i]![q]!); } }); return { col: (w ? col.map((v) => v / w) : c.color.map(eye)) as N3, w: w || 1 }; });
  const tones: { col: N3; w: number }[] = []; const toneOf = shade.map(() => 0);
  shade.map((_, i) => i).sort((a, b) => shade[b]!.w - shade[a]!.w).forEach((i) => { const a = shade[i]!; let t = tones.findIndex((x) => Math.hypot(x.col[0] - a.col[0], x.col[1] - a.col[1], x.col[2] - a.col[2]) < 0.085); if (t < 0) { t = tones.length; tones.push({ col: [...a.col], w: a.w }); } else { const x = tones[t]!; for (let q = 0; q < 3; q++) x.col[q] = (x.col[q]! * x.w + a.col[q]! * a.w) / (x.w + a.w); x.w += a.w; } toneOf[i] = t; });
  return {
    covered: cov / nS, ms: performance.now() - T0,
    blocks: chosen.map((c, i) => {
      const col = tones[toneOf[i]!]!.col.map((v) => v * v) as N3, mid = [0, 1, 2].map((k) => (c.L[k]! + c.H[k]!) / 2);
      return { ax: c.ax, c: [0, 1, 2].map((k) => c.ax[k]! * mid[0]! + c.ax[3 + k]! * mid[1]! + c.ax[6 + k]! * mid[2]!) as N3, s: [0, 1, 2].map((k) => c.H[k]! - c.L[k]!) as N3, color: col };
    }),
  };
}
