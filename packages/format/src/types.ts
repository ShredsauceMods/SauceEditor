/** Three floats, in Unity's left-handed coordinates (Y up). */
export type Vec3 = [number, number, number];
/** Quaternion x, y, z, w. */
export type Quat = [number, number, number, number];
/** Linear RGB, each 0..1. The game tints the whole object with it. */
export type Rgb = [number, number, number];

export interface LevelObject {
  /** Unique within a level. Not sequential; many count down from 2^31-1. */
  id: number;
  /** Prefab path, e.g. "Objects/Primitives/10x10x10 cube" or "assets/features/{version}/{platform}/bigcylinder". */
  prefab: string;
  position: Vec3;
  rotation: Quat;
  scale: Vec3;
  /** Always 1 in every sample so far. Meaning unknown. */
  flag: number;
  /** null = no tint. The game lets players tint concrete, letters and some features; new concrete defaults to 0.729 gray. */
  color: Rgb | null;
  /** Concrete type: see CONCRETE_TYPES. 0 on everything that isn't concrete, and on concrete in older levels. */
  concreteType: number;
  /** Text the game stores with some objects: a custom feature's ID. null on everything else. */
  data: string | null;
}

export interface Heightmap {
  width: number;
  height: number;
  /** width*height heights, normalized 0..1 (multiply by worldSize[1]). Row order not yet confirmed. */
  heights: Float32Array;
}

export interface TerrainPaint {
  width: number;
  height: number;
  /** Third int of the paint header (512 in the sample). Meaning unknown. */
  unknownInt: number;
  /** Which terrain texture each layer uses. */
  layerIds: number[];
  /** width*height*layers weights, layer index changing fastest. Each cell sums to 1. */
  weights: Float32Array;
}

export interface Level {
  /** Format version byte. Only 5 is known. */
  version: number;
  /** Header bytes 1..8, kept as-is until decoded. */
  headerUnknown: Uint8Array;
  /** Probably terrain size: X, height, Z. */
  worldSize: Vec3;
  heightmap: Heightmap;
  paint: TerrainPaint;
  /** The terrain's trees, 48 bytes each; kept as-is. */
  unknownRecords: Uint8Array[];
  objects: LevelObject[];
  /** Bytes after the object list (4 zero bytes in every sample). Kept as-is. */
  trailing: Uint8Array;
}

export const UNKNOWN_RECORD_SIZE = 48;
export const SUPPORTED_VERSIONS = [5] as const;

/** The game editor's concrete type menu, by stored value. Confirmed with one block of each (Dec 2026). */
export const CONCRETE_TYPES = { 0: "unset", 1: "none", 2: "slide", 3: "box", 4: "rail" } as const;
export type ConcreteTypeName = (typeof CONCRETE_TYPES)[keyof typeof CONCRETE_TYPES];
