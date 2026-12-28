import type { Level, LevelObject } from "@sauce/format";
import { dbAll, dbSet } from "./store";

/**
 * Is the open level yours? The helper extension only captures levels from your own account, so
 * its captures are; so is any file that still matches one of them. Parts from a level that can't be
 * matched can be used here, but not passed on.
 */
export interface Origin { mine: boolean; urlid: string }
interface Known { urlid: string; marks: number[]; time: number }

const mark = (o: LevelObject): number => {
  let h = 2166136261;
  const s = `${o.id}|${o.prefab}|${o.position.map((v) => v.toFixed(3)).join()}|${o.scale.map((v) => v.toFixed(3)).join()}`;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h >>> 0;
};
const START = "Objects/PlayerStartPosition";
const marksOf = (l: Level) => l.objects.filter((o) => o.prefab !== START).slice(0, 5000).map(mark);

export async function findOrigin(level: Level, meta: Record<string, unknown> | null): Promise<Origin> {
  const urlid = typeof meta?.urlid === "string" ? meta.urlid : "";
  if (meta && (meta.kind === "save" || meta.kind === "load") && typeof meta.toolVersion === "string") { await remember(level, urlid); return { mine: true, urlid }; }
  if (meta?.practice === true) return { mine: true, urlid }; // starts empty, so all of it is yours
  const m = marksOf(level);
  if (!m.length) return { mine: false, urlid };
  let best: Known | null = null, most = 0;
  for (const k of await dbAll<Known>("known")) {
    const s = new Set(k.marks), n = m.filter((x) => s.has(x)).length;
    if (n > most) { most = n; best = k; }
  }
  return best && most >= Math.max(1, m.length * 0.5) ? { mine: true, urlid: best.urlid } : { mine: false, urlid };
}
/** Note what a level of yours looks like now, so the saved file is recognised next time. */
export async function remember(level: Level, urlid: string, key = urlid): Promise<void> {
  const marks = marksOf(level);
  if (marks.length) await dbSet("known", key || `s${Date.now()}`, { urlid, marks, time: Date.now() } satisfies Known);
}
