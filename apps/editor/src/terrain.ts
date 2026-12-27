import * as THREE from "three";
import type { Level } from "@sauce/format";
import { TERRAIN_HALF } from "./coords";
import type { Shade } from "./settings";

// Placeholder colors per terrain texture id until the real terrain textures are mapped.
const LAYER_COLORS: Record<number, [number, number, number]> = {
  0: [0.93, 0.95, 0.99], // snow
  1: [0.75, 0.78, 0.82],
  2: [0.45, 0.39, 0.31], // dirt / forest floor
  3: [0.36, 0.47, 0.27], // grass
  4: [0.52, 0.5, 0.47],  // rock
};
export const layerColor = (id: number): [number, number, number] => LAYER_COLORS[id] ?? [0.6, 0.6, 0.6];

/** Ground color at heightmap vertex (r, c), mixed from the paint layers. */
export function vertexColor(level: Level, r: number, c: number): [number, number, number] {
  const { width: w, height: h } = level.heightmap;
  const { width: pw, height: ph, layerIds, weights } = level.paint;
  const L = layerIds.length;
  if (!L || !pw || !ph) return [0.93, 0.95, 0.99];
  const pr = Math.min(ph - 1, Math.round((r / (h - 1)) * (ph - 1)));
  const pc = Math.min(pw - 1, Math.round((c / (w - 1)) * (pw - 1)));
  const base = (pr * pw + pc) * L;
  let cr = 0, cg = 0, cb = 0;
  for (let k = 0; k < L; k++) {
    const wt = weights[base + k]!;
    const [a, b, d] = layerColor(layerIds[k]!);
    cr += a * wt; cg += b * wt; cb += d * wt;
  }
  return [cr, cg, cb];
}

export function buildTerrain(level: Level): THREE.Mesh {
  const { width: w, height: h, heights } = level.heightmap;
  const sizeY = level.worldSize[1];

  const pos = new Float32Array(w * h * 3);
  const uv = new Float32Array(w * h * 2);
  const col = new Float32Array(w * h * 3);
  for (let r = 0; r < h; r++) {
    for (let c = 0; c < w; c++) {
      const i = r * w + c;
      const ux = -TERRAIN_HALF + (c / (w - 1)) * 2 * TERRAIN_HALF;
      const uz = -TERRAIN_HALF + (r / (h - 1)) * 2 * TERRAIN_HALF;
      pos[i * 3] = -ux;
      pos[i * 3 + 1] = heights[i]! * sizeY;
      pos[i * 3 + 2] = uz;
      uv[i * 2] = -ux / GRID; uv[i * 2 + 1] = uz / GRID;

      const [cr, cg, cb] = vertexColor(level, r, c);
      col[i * 3] = cr; col[i * 3 + 1] = cg; col[i * 3 + 2] = cb;
    }
  }

  const idx = new Uint32Array((w - 1) * (h - 1) * 6);
  let k = 0;
  for (let r = 0; r < h - 1; r++) {
    for (let c = 0; c < w - 1; c++) {
      const a = r * w + c, b = a + 1, d = a + w, e = d + 1;
      // X is mirrored, so this winding faces up.
      idx[k++] = a; idx[k++] = b; idx[k++] = d;
      idx[k++] = b; idx[k++] = e; idx[k++] = d;
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.BufferAttribute(pos, 3));
  geo.setAttribute("color", new THREE.BufferAttribute(col, 3));
  geo.setAttribute("uv", new THREE.BufferAttribute(uv, 2));
  geo.setIndex(new THREE.BufferAttribute(idx, 1));
  geo.computeVertexNormals();
  // Safety: if the winding came out facing down, flip it.
  const n = geo.getAttribute("normal") as THREE.BufferAttribute;
  if (n.getY(Math.floor((w * h) / 2)) < 0) {
    for (let i = 0; i < idx.length; i += 3) { const t = idx[i + 1]!; idx[i + 1] = idx[i + 2]!; idx[i + 2] = t; }
    geo.index!.needsUpdate = true;
    geo.computeVertexNormals();
  }
  geo.computeBoundingBox();
  geo.computeBoundingSphere();

  const mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.95, metalness: 0, map: gridTexture() });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.name = "terrain";
  mesh.receiveShadow = true;
  return mesh;
}

const plain = (color: number, wireframe: boolean) => new THREE.MeshStandardMaterial({ color, roughness: 0.95, metalness: 0, wireframe });
const PLAIN: Partial<Record<Shade, THREE.Material>> = { solid: plain(0x5a5a5a, false), wire: plain(0x666666, true) };
/** Draw the ground as in the game, in plain gray, or as lines. */
export function shadeTerrain(mesh: THREE.Mesh, shade: Shade): void {
  mesh.userData.own ??= mesh.material;
  mesh.material = PLAIN[shade] ?? mesh.userData.own as THREE.Material;
}

/** World units per grid square drawn on the terrain. */
const GRID = 10;

function gridTexture(): THREE.Texture {
  const size = 128;
  const c = document.createElement("canvas");
  c.width = c.height = size;
  const g = c.getContext("2d")!;
  g.fillStyle = "#ffffff";
  g.fillRect(0, 0, size, size);
  g.fillStyle = "rgba(60,80,110,0.16)";
  g.fillRect(0, 0, size, 2);
  g.fillRect(0, 0, 2, size);
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.anisotropy = 8;
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}
