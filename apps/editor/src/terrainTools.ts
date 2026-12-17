import * as THREE from "three";
import type { Level } from "@sauce/format";
import { TERRAIN_HALF } from "./coords";
import { vertexColor } from "./terrain";

/**
 * Terrain brushes, like the game editor's Terrain tab: raise/lower, flatten, smooth and paint, with
 * Size, Amount and three brush shapes, plus Slope up/down for the whole hill.
 * Heights are stored 0..1 (times the level's height scale); paint is per-layer weights that add to 1.
 */

export type BrushShape = "soft" | "hard" | "square";
export type HeightMode = "raise" | "lower" | "flatten" | "smooth";
export interface Brush { radius: number; amount: number; shape: BrushShape }
export interface Region { r0: number; r1: number; c0: number; c1: number }

const SPAN = 2 * TERRAIN_HALF;

/** How strongly the brush acts at offset (dx, dz) from its middle, 0..1. */
export function falloff(dx: number, dz: number, radius: number, shape: BrushShape): number {
  if (shape === "square") {
    const d = Math.max(Math.abs(dx), Math.abs(dz)) / radius;
    return d >= 1 ? 0 : d < 0.6 ? 1 : 0.5 + 0.5 * Math.cos(((d - 0.6) / 0.4) * Math.PI);
  }
  const d = Math.hypot(dx, dz) / radius;
  if (d >= 1) return 0;
  return shape === "hard" ? 1 : 0.5 + 0.5 * Math.cos(d * Math.PI);
}

/** Heightmap vertex (row, column) ↔ three.js x/z. */
const colOf = (x: number, w: number) => ((-x + TERRAIN_HALF) / SPAN) * (w - 1);
const rowOf = (z: number, h: number) => ((z + TERRAIN_HALF) / SPAN) * (h - 1);
const xOf = (c: number, w: number) => -(-TERRAIN_HALF + (c / (w - 1)) * SPAN);
const zOf = (r: number, h: number) => -TERRAIN_HALF + (r / (h - 1)) * SPAN;

function regionAround(x: number, z: number, radius: number, w: number, h: number): Region | null {
  const cs = (radius / SPAN) * (w - 1), rs = (radius / SPAN) * (h - 1);
  const c = colOf(x, w), r = rowOf(z, h);
  const reg = {
    r0: Math.max(0, Math.floor(r - rs)), r1: Math.min(h - 1, Math.ceil(r + rs)),
    c0: Math.max(0, Math.floor(c - cs)), c1: Math.min(w - 1, Math.ceil(c + cs)),
  };
  return reg.r0 > reg.r1 || reg.c0 > reg.c1 ? null : reg;
}

/** Height (world units) at a heightmap vertex. */
export function heightAtVertex(level: Level, r: number, c: number): number {
  return level.heightmap.heights[r * level.heightmap.width + c]! * level.worldSize[1];
}

/**
 * One step of a height brush at (x, z), dt seconds long. `flattenTo` is the height (world units)
 * flatten pulls toward. Returns the vertices that changed.
 */
export function heightBrush(level: Level, x: number, z: number, b: Brush, mode: HeightMode, dt: number, flattenTo = 0): Region | null {
  const { width: w, height: h, heights } = level.heightmap;
  const sizeY = level.worldSize[1] || 1;
  const reg = regionAround(x, z, b.radius, w, h);
  if (!reg) return null;
  const amt = Math.max(0.01, Math.min(1, b.amount));
  const rate = amt * 25 * dt; // world units per second at full strength
  const pull = Math.min(1, amt * 6 * dt);
  const src = mode === "smooth" ? new Float32Array(heights) : null;
  for (let r = reg.r0; r <= reg.r1; r++) {
    for (let c = reg.c0; c <= reg.c1; c++) {
      const f = falloff(xOf(c, w) - x, zOf(r, h) - z, b.radius, b.shape);
      if (f <= 0) continue;
      const i = r * w + c;
      let v = heights[i]!;
      if (mode === "raise") v += (rate * f) / sizeY;
      else if (mode === "lower") v -= (rate * f) / sizeY;
      else if (mode === "flatten") v += (flattenTo / sizeY - v) * pull * f;
      else {
        let s = 0, n = 0;
        for (const [dr, dc] of [[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [-1, -1], [1, -1], [-1, 1]] as const) {
          const rr = r + dr, cc = c + dc;
          if (rr < 0 || cc < 0 || rr >= h || cc >= w) continue;
          s += src![rr * w + cc]!; n++;
        }
        v += (s / n - v) * pull * f;
      }
      heights[i] = Math.min(1, Math.max(0, v));
    }
  }
  return reg;
}

/** One step of painting `layer` at (x, z). Weights of each spot stay summed to 1. Returns vertices to recolor. */
export function paintBrush(level: Level, x: number, z: number, b: Brush, layer: number, dt: number): Region | null {
  const { width: pw, height: ph, layerIds, weights } = level.paint;
  const L = layerIds.length;
  if (!L || !pw || !ph || layer < 0 || layer >= L) return null;
  const preg = regionAround(x, z, b.radius, pw, ph);
  if (!preg) return null;
  const add = Math.min(1, Math.max(0.01, b.amount) * 4 * dt);
  for (let r = preg.r0; r <= preg.r1; r++) {
    for (let c = preg.c0; c <= preg.c1; c++) {
      const f = falloff(xOf(c, pw) - x, zOf(r, ph) - z, b.radius, b.shape);
      if (f <= 0) continue;
      const base = (r * pw + c) * L;
      weights[base + layer] = weights[base + layer]! + add * f;
      let sum = 0;
      for (let k = 0; k < L; k++) sum += Math.max(0, weights[base + k]!);
      for (let k = 0; k < L; k++) weights[base + k] = Math.max(0, weights[base + k]!) / sum;
    }
  }
  return regionAround(x, z, b.radius + SPAN / (level.heightmap.width - 1), level.heightmap.width, level.heightmap.height);
}

/**
 * Tilt the whole terrain (Slope up / Slope down). `amount` is in world units at each end: the end
 * where the run starts goes up by it and the far end down (negative = flatter).
 * Returns how much each heightmap row moved, so objects can be moved along.
 */
export function slopeTerrain(level: Level, amount: number, startAtLowRows: boolean): { clipped: boolean; rowShift: (z: number) => number } {
  const { width: w, height: h, heights } = level.heightmap;
  const sizeY = level.worldSize[1] || 1;
  let clipped = false;
  const shiftOfRow = (r: number) => amount * (startAtLowRows ? 1 - (2 * r) / (h - 1) : (2 * r) / (h - 1) - 1);
  for (let r = 0; r < h; r++) {
    const d = shiftOfRow(r) / sizeY;
    for (let c = 0; c < w; c++) {
      const i = r * w + c;
      const v = heights[i]! + d;
      if (v < 0 || v > 1) clipped = true;
      heights[i] = Math.min(1, Math.max(0, v));
    }
  }
  return { clipped, rowShift: (z: number) => shiftOfRow(Math.min(h - 1, Math.max(0, rowOf(z, h)))) };
}

/** Push changed heights/colors into the terrain mesh. */
export function refreshTerrainMesh(mesh: THREE.Mesh, level: Level, reg: Region | null, colors = false): void {
  const { width: w, height: h, heights } = level.heightmap;
  const sizeY = level.worldSize[1];
  const g = mesh.geometry;
  const pos = g.getAttribute("position") as THREE.BufferAttribute;
  const col = g.getAttribute("color") as THREE.BufferAttribute;
  const R = reg ?? { r0: 0, r1: h - 1, c0: 0, c1: w - 1 };
  for (let r = R.r0; r <= R.r1; r++) {
    for (let c = R.c0; c <= R.c1; c++) {
      const i = r * w + c;
      pos.setY(i, heights[i]! * sizeY);
      if (colors) { const [a, b, d] = vertexColor(level, r, c); col.setXYZ(i, a, b, d); }
    }
  }
  pos.needsUpdate = true;
  if (colors) col.needsUpdate = true;
  g.computeVertexNormals();
  g.computeBoundingBox();
  g.computeBoundingSphere();
}
