import { dbAll, dbDelete, dbSet } from "./store";

/** Copies of unsaved work, kept on this computer so a crash or closed window doesn't lose it. */
export interface Recovery { key: string; name: string; title: string; path: string | null; meta: Record<string, unknown> | null; bytes: Uint8Array; time: number; objects: number; origin?: { mine: boolean; urlid: string }; groups?: unknown }
const KEEP = 5;

export const saveRecovery = (r: Recovery): Promise<boolean> => dbSet("recovery", r.key, r);
export const dropRecovery = (key: string): Promise<boolean> => dbDelete("recovery", key);
/** Newest first. Older ones past the limit are cleaned up. */
export async function listRecoveries(): Promise<Recovery[]> {
  const all = (await dbAll<Recovery>("recovery")).filter((r) => r?.bytes?.length).sort((a, b) => b.time - a.time);
  for (const r of all.slice(KEEP)) void dropRecovery(r.key);
  return all.slice(0, KEEP);
}
