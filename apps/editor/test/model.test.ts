import { describe, it, expect } from "vitest";
import * as THREE from "three";
import { fitModel, type Soup } from "../src/geom/modelFit";
import { soupOf } from "../src/modelFile";

const box = (x: number, y: number, z: number, at: [number, number, number], color: number) => { const m = new THREE.Mesh(new THREE.BoxGeometry(x, y, z), new THREE.MeshStandardMaterial({ color })); m.position.set(...at); return m; };
const lamp = (): Soup => { const g = new THREE.Group(); g.add(box(0.4, 3, 0.4, [0, 1.5, 0], 0x333333), box(1.5, 0.5, 1.5, [0, 3.25, 0], 0xff2200)); return soupOf(g); };

describe("3D models into blocks", () => {
  it("rebuilds plain boxes with a few blocks in the right colors and size", () => {
    const f = fitModel(lamp(), { slack: 0.008, maxBlocks: 60 });
    expect(f.blocks.length).toBeLessThanOrEqual(8);
    expect(f.covered).toBeGreaterThan(0.95);
    const lo = new THREE.Vector3(9, 9, 9), hi = lo.clone().negate(), v = new THREE.Vector3();
    for (const b of f.blocks) for (let c = 0; c < 8; c++) { v.set(...b.c); for (let k = 0; k < 3; k++) for (let q = 0; q < 3; q++) v.setComponent(q, v.getComponent(q) + (c >> k & 1 ? 0.5 : -0.5) * b.s[k]! * b.ax[k * 3 + q]!); lo.min(v); hi.max(v); }
    expect(lo.distanceTo(new THREE.Vector3(-0.75, 0, -0.75))).toBeLessThan(0.1);
    expect(hi.distanceTo(new THREE.Vector3(0.75, 3.5, 0.75))).toBeLessThan(0.1);
    expect(f.blocks.some((b) => b.color[0] > 0.8 && b.color[2] < 0.1)).toBe(true);
  }, 60000);
  it("stays within the block limit", () => { const m = new THREE.Mesh(new THREE.TorusKnotGeometry(1, 0.3, 60, 8), new THREE.MeshStandardMaterial()); expect(fitModel(soupOf(m), { slack: 0.008, maxBlocks: 20, budgetMs: 4000 }).blocks.length).toBeLessThanOrEqual(20); }, 60000);
});
