import { describe, it, expect } from "vitest";
import * as THREE from "three";
import { slabFrame, topEdge, spinFan, fanStep, chainSlabs, attachTo, runJoints, evenOut, tube, samplePath, hangWire, scatter, outerTopEdges, pathLength } from "../src/geom/build";
import { inBox, boxCorners8 } from "../src/geom/shapeIO";
import type { BoxOut } from "../src/geom/decompose";

const V = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);
const slab = (o: Partial<{ c: THREE.Vector3; size: THREE.Vector3; e: [number, number, number] }> = {}): BoxOut => ({ center: o.c ?? V(0, 100, 0), size: o.size ?? V(8, 0.5, 6), q: new THREE.Quaternion().setFromEuler(new THREE.Euler(...(o.e ?? [0, 0, 0]))) });
const fwd = V(0, 0, 1);

describe("spin fan", () => {
  it("leaves no gap or ridge: the outline stays close to a circle", () => {
    const b = slab(), fr = slabFrame(b, fwd);
    const step = fanStep(fr.L, fr.t, "center");
    const all = [b, ...spinFan(b, fr, { axis: "tilt", arc: 90, step, both: true, pivot: "center" })];
    // look outward from the centre over the swept arc: how far does the shape reach?
    const reach = (deg: number) => { const d = V(0, Math.sin(deg * Math.PI / 180), Math.cos(deg * Math.PI / 180)); let r = 0; for (let k = 0; k <= 400; k++) { const p = b.center.clone().addScaledVector(d, (k / 400) * 3.3); if (all.some((x) => inBox(x, p))) r = (k / 400) * 3.3; } return r; };
    const rs = Array.from({ length: 81 }, (_, i) => reach(-40 + i));
    expect(Math.max(...rs) - Math.min(...rs)).toBeLessThan(0.03);
  });
  it("doesn't put a copy on top of the original for a full turn", () => {
    const b = slab(), fr = slabFrame(b, fwd);
    const c = spinFan(b, fr, { axis: "tilt", arc: 180, step: 10, both: false, pivot: "center" });
    expect(c.length).toBe(17);
    expect(c.every((x) => Math.abs(x.q.dot(b.q)) < 0.9999)).toBe(true);
  });
  it("turns about the chosen edge", () => {
    const b = slab({ e: [0.2, 0.5, 0.1] }), fr = slabFrame(b, fwd);
    const E = topEdge(b, fr, 1);
    for (const c of spinFan(b, fr, { axis: "tilt", arc: 40, step: 5, both: false, pivot: "farTop" })) {
      const p = E.clone().sub(c.center).applyQuaternion(c.q.clone().invert()), q = E.clone().sub(b.center).applyQuaternion(b.q.clone().invert());
      expect(p.distanceTo(q)).toBeLessThan(1e-6);
    }
  });
});

describe("chain", () => {
  const cases = [{ pitch: 5, turn: 0, bank: 0 }, { pitch: -5, turn: 0, bank: 0 }, { pitch: 0, turn: 6, bank: 0 }, { pitch: 3, turn: -4, bank: 2 }];
  for (const c of cases) it(`top edges meet and the top has no holes (${JSON.stringify(c)})`, () => {
    const b = slab({ e: [0.1, 0.7, 0] }), fr = slabFrame(b, V(0.6, 0, 0.8));
    const out = chainSlabs(b, fr, { count: 8, length: 5, ...c });
    expect(out.length).toBe(8);
    const all = [b, ...out];
    // walk the middle and both sides of the ride line just under the surface: always inside some slab
    const F = [fr, ...out.map((x) => { const L = x.size.getComponent(fr.kF); const f = V(0, 0, 0).setComponent(fr.kF, fr.sF).applyQuaternion(x.q), u = V(0, 0, 0).setComponent(fr.kU, fr.sU).applyQuaternion(x.q); return { f, u, r: V(0, 0, 0).crossVectors(f, u), L }; })];
    for (let i = 0; i + 1 < all.length; i++) {
      const A = all[i]!, a = F[i]!, B = all[i + 1]!, bb = F[i + 1]!;
      const ea = A.center.clone().addScaledVector(a.f, A.size.getComponent(fr.kF) / 2).addScaledVector(a.u, 0.25);
      const eb = B.center.clone().addScaledVector(bb.f, B.size.getComponent(fr.kF) / 2 - 5).addScaledVector(bb.u, 0.25);
      expect(ea.distanceTo(eb)).toBeLessThan(1e-6);
      if (!c.bank) for (const s of [-3.6, 0, 3.6]) for (let k = -10; k <= 10; k++) {
        const base = ea.clone().addScaledVector(k < 0 ? a.f : bb.f, k * 0.05).addScaledVector(k < 0 ? a.r : bb.r, s).addScaledVector(k < 0 ? a.u : bb.u, -0.06);
        expect(all.some((x) => inBox(x, base, 0.02))).toBe(true);
      }
    }
  });
  it("attach matches the target's angle and meets its edge", () => {
    const t = slab({ e: [0.3, 0.4, 0.1] }), tf = slabFrame(t, fwd);
    const b = slab({ c: V(20, 90, 5), e: [-0.2, 1, 0], size: V(8, 0.5, 4) }), bf = slabFrame(b, fwd);
    const r = attachTo(b, bf, t, tf, { match: true, pitch: 0 }), rf = slabFrame(r, tf.f);
    expect(topEdge(r, rf, -1).distanceTo(topEdge(t, tf, 1))).toBeLessThan(1e-6);
    expect(rf.u.dot(tf.u)).toBeCloseTo(1, 6);
  });
});

describe("runs", () => {
  const bumpy = () => {
    const b = slab(), fr = slabFrame(b, fwd);
    const run = [b, ...chainSlabs(b, fr, { count: 9, pitch: 4, turn: 0, bank: 0, length: 6 })];
    return run.map((x, i) => { const y = i > 1 && i < 8 ? [0.4, -0.3, 0.5, -0.4, 0.2, -0.5][i - 2]! : 0; return { ...x, center: x.center.clone().add(V(0, y, 0)) }; });
  };
  it("reads the bend at a joint", () => {
    const b = slab(), fr = slabFrame(b, fwd);
    const j = runJoints([b, ...chainSlabs(b, fr, { count: 3, pitch: 7, turn: 0, bank: 0, length: 6 })]);
    expect(j.map((x) => Math.round(Math.abs(x.angle)))).toEqual([7, 7, 7]);
    expect(Math.max(...j.map((x) => Math.abs(x.bump)))).toBeLessThan(0.05);
  });
  it("evens out a bumpy run without moving its ends", () => {
    const run = bumpy(), done = evenOut(run, 1);
    const worst = (r: BoxOut[]) => Math.max(...runJoints(r).map((x) => Math.abs(x.bump)));
    expect(worst(run)).toBeGreaterThan(0.3);
    expect(worst(done)).toBeLessThan(0.05);
    const a = runJoints(done).map((x) => x.angle);
    expect(Math.max(...a) - Math.min(...a)).toBeLessThan(1); // an even bend from joint to joint
    const o = (r: BoxOut[]) => { const f0 = slabFrame(r[0]!, fwd), f9 = slabFrame(r[9]!, fwd); return [topEdge(r[0]!, f0, -1), topEdge(r[9]!, f9, 1)]; };
    o(run).forEach((p, i) => expect(p.distanceTo(o(done)[i]!)).toBeLessThan(1e-3));
    expect(done.every((d, i) => Math.abs(d.size.x - run[i]!.size.x) < 1e-9 && Math.abs(d.size.y - run[i]!.size.y) < 1e-9)).toBe(true);
  });
});

describe("paths, wires and chunks", () => {
  it("samples evenly and keeps the ends", () => {
    const pts = [V(0, 0, 0), V(10, 0, 0), V(10, 0, 10)];
    const s = samplePath(pts, 4);
    expect(s.map((x) => x.p.toArray())).toEqual([[0, 0, 0], [5, 0, 0], [10, 0, 0], [10, 0, 5], [10, 0, 10]]);
    expect(pathLength(pts)).toBe(20);
  });
  it("hangs a wire with the sag you asked for, from post to post", () => {
    const w = hangWire([V(0, 10, 0), V(20, 10, 0), V(40, 14, 0)], 2, 8);
    expect(w[0]!.y).toBe(10); expect(w[4]!.y).toBeCloseTo(8); expect(w[8]!.y).toBeCloseTo(10); expect(w[16]!.y).toBeCloseTo(14);
    expect(w.length).toBe(17);
  });
  it("square pipe turns a corner without a notch", () => {
    const [a, b] = tube([V(0, 0, 0), V(0, 3, 0), V(0, 3, 5)], 0.4, 1) as [any, any];
    const has = (x: any, p: any) => { const l = p.clone().sub(x.center).applyQuaternion(x.q.clone().invert()); return Math.abs(l.x) <= x.size.x / 2 + 1e-6 && Math.abs(l.y) <= x.size.y / 2 + 1e-6 && Math.abs(l.z) <= x.size.z / 2 + 1e-6; };
    expect(has(a, V(0.2, 3.2, -0.2)) || has(b, V(0.2, 3.2, -0.2))).toBe(true);
    expect(a.size.z).toBeCloseTo(3.2, 6); expect(b.size.z).toBeCloseTo(5.2, 6);
  });
  it("makes round bars that stay inside their diameter", () => {
    const t = tube([V(0, 0, 0), V(0, 0, 5)], 1, 4);
    expect(t.length).toBe(4);
    for (const b of t) for (const c of boxCorners8(b)) expect(Math.hypot(c.x, c.y)).toBeCloseTo(0.5, 6);
  });
  it("scatters the same chunks for the same seed, only along outer edges", () => {
    const a = slab(), b = slab({ c: V(0, 100, 6) });
    const edges = outerTopEdges([a, b]);
    expect(edges.length).toBe(6); // 8 edges minus the shared joint's two
    const o = { perUnit: 2, min: 0.2, max: 0.6, spread: 0.5, seed: 3, foot: false };
    const one = scatter(edges, o, () => null), two = scatter(edges, o, () => null);
    expect(one.length).toBeGreaterThan(60);
    expect(JSON.stringify(one)).toBe(JSON.stringify(two));
    expect(JSON.stringify(scatter(edges, { ...o, seed: 4 }, () => null))).not.toBe(JSON.stringify(one));
  });
});
