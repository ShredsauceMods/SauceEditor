import { it, expect } from "vitest";
import * as THREE from "three";
import { buildEditMesh } from "../src/geom/shapeIO";
it("30 touching rotated blocks open in edit mode quickly", () => {
  const srcs = [];
  let seed = 7; const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  for (let i = 0; i < 30; i++) {
    const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(rnd() * 0.5, rnd() * 3, rnd() * 0.5));
    srcs.push({ index: i, obj: { prefab: "P", color: null, concreteType: 1 } as never, box: { center: new THREE.Vector3(i * 1.5, rnd(), rnd()), q, size: new THREE.Vector3(3, 1 + rnd(), 2) } });
  }
  const t0 = performance.now();
  const m = buildEditMesh(srcs, () => ({ prefab: "P", color: null, concreteType: 1 }));
  const ms = performance.now() - t0;
  console.log("cells", m.cells.length, "ms", ms.toFixed(0));
  expect(ms).toBeLessThan(3000);
});
