import type { Level, LevelObject } from "./types.js";

export type Severity = "error" | "warning";
export interface Issue {
  severity: Severity;
  message: string;
  /** Index into level.objects, when the issue is about one object. */
  object?: number;
}

/**
 * Catalog objects the game downloads on demand even though they live under "Objects/".
 * Confirmed from the game's own save requests (December 2026). This list changes between game versions:
 * an older level used "Objects/Rails/Box" without listing it.
 */
export const REMOTE_CATALOG_PREFABS: readonly string[] = [
  "Objects/Rails/Battleship",
  "Objects/Rails/Box",
  "Objects/Rails/dfd rail",
];

/**
 * Prefabs that must be listed in the save request's dependencies.remoteFeatures:
 * anything under "assets/" or "level/assets/", plus REMOTE_CATALOG_PREFABS.
 * Bare names with no folder (e.g. "shinylightcube", the light tower's own lights) are not listed.
 */
export function isRemoteFeature(prefab: string, remoteCatalog: readonly string[] = REMOTE_CATALOG_PREFABS): boolean {
  return prefab.startsWith("assets/") || prefab.startsWith("level/assets/") || remoteCatalog.includes(prefab);
}

/** The save request's remoteFeatures list: unique, in the order objects appear in the file (matches the game). */
export function remoteFeatures(level: Level, remoteCatalog: readonly string[] = REMOTE_CATALOG_PREFABS): string[] {
  const seen = new Set<string>();
  for (const o of level.objects) if (isRemoteFeature(o.prefab, remoteCatalog)) seen.add(o.prefab);
  return [...seen];
}

/**
 * A new id not used by any object: one above the highest id in use, like the game's current editor
 * (it counts up, and keeps the newest object first in the file). Falls back downward if that overflows.
 */
export function newObjectId(level: Level, taken: Set<number> = new Set(level.objects.map((o) => o.id))): number {
  let max = -1;
  for (const t of taken) if (t > max) max = t;
  let id = max < 2147483647 ? max + 1 : 2147483646;
  while (taken.has(id)) id--;
  return id;
}

const finite = (xs: readonly number[]) => xs.every(Number.isFinite);

/**
 * Checks a level for things that are likely to break or misbehave in the game.
 * Errors: the game will very likely reject or mis-load it. Warnings: unusual, worth a look.
 * Limits the game enforces (object count, file size, bounds) are still unknown and not checked yet.
 */
export function validateLevel(level: Level, opts: { dependencies?: string[] } = {}): Issue[] {
  const issues: Issue[] = [];
  const add = (severity: Severity, message: string, object?: number) => issues.push({ severity, message, object });

  if (!finite(level.worldSize)) add("error", "World size contains NaN or infinity");

  const h = level.heightmap.heights;
  let badH = 0;
  for (let i = 0; i < h.length; i++) if (!(h[i]! >= 0 && h[i]! <= 1)) badH++;
  if (badH) add("warning", `${badH} terrain heights are outside 0..1`);

  const { weights, layerIds } = level.paint;
  const L = layerIds.length;
  if (L) {
    let badW = 0;
    for (let i = 0; i < weights.length; i += L) {
      let s = 0;
      for (let k = 0; k < L; k++) s += weights[i + k]!;
      if (Math.abs(s - 1) > 0.02) badW++; // game data is only ~0.2% exact
    }
    if (badW) add("warning", `${badW} terrain paint cells don't add up to 1`);
  }

  const ids = new Map<number, number>();
  level.objects.forEach((o: LevelObject, i) => {
    if (ids.has(o.id)) add("error", `Duplicate object id ${o.id} (also object ${ids.get(o.id)})`, i);
    else ids.set(o.id, i);
    if (!o.prefab) add("error", "Object has an empty prefab path", i);
    if (!finite(o.position) || !finite(o.rotation) || !finite(o.scale)) add("error", "Object has NaN or infinite values", i);
    const q = Math.hypot(...o.rotation);
    if (Math.abs(q - 1) > 1e-3) add("warning", `Rotation isn't a unit quaternion (length ${q.toFixed(4)})`, i);
    if (o.scale.some((s) => s === 0)) add("warning", "Object has a zero scale", i);
    if (o.color && !o.color.every((c) => c >= 0 && c <= 1)) add("warning", "Color is outside 0..1", i);
    if (o.concreteType !== 0 && !o.prefab.includes("concrete")) add("warning", `Concrete type ${o.concreteType} on an object that isn't concrete`, i);
    if (o.concreteType < 0 || o.concreteType > 4) add("warning", `Unknown concrete type ${o.concreteType} (known: 1 none, 2 slide, 3 box, 4 rail)`, i);
    if (o.flag !== 1) add("warning", `Object flag is ${o.flag}; every known level uses 1`, i);
    if (o.unknownByte !== 0) add("warning", `Object's last byte is ${o.unknownByte}; every known level uses 0`, i);
  });

  const starts = level.objects.filter((o) => o.prefab === "Objects/PlayerStartPosition").length;
  if (starts === 0) add("warning", "No player start position");
  if (starts > 1) add("warning", `${starts} player start positions`);

  if (opts.dependencies) {
    const listed = new Set(opts.dependencies);
    for (const f of remoteFeatures(level)) if (!listed.has(f)) add("error", `Remote feature "${f}" is used but not listed in dependencies`);
  }
  return issues;
}
