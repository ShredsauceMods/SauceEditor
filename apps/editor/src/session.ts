import { dbDelete, dbGet, dbSet } from "./store";
import type { OpenedFile } from "./io";

/**
 * The level open in this browser tab, so reloading the page brings it back (Gheat1's idea).
 * A new tab starts fresh: the tab's own memory only holds the name of its copy.
 */
export interface OpenLevel { file: OpenedFile; bytes: Uint8Array; dirty: boolean; savedPath: string | null; handle: unknown; recoveryKey: string; origin: { mine: boolean; urlid: string }; groups: unknown; time: number }
const TAB = "sauce-tab", CAM = "sauce-tab-camera", LIST = "tabs", OLD = 3 * 86400e3;

function tabId(make: boolean): string | null {
  try {
    let id = sessionStorage.getItem(TAB);
    if (!id && make) sessionStorage.setItem(TAB, (id = `tab:${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`));
    return id;
  } catch { return null; }
}
/** Forget copies of tabs closed days ago. */
async function tidy(id: string): Promise<void> {
  const list = (await dbGet<Record<string, number>>("known", LIST)) ?? {}, now = Date.now();
  list[id] = now;
  for (const [k, t] of Object.entries(list).sort((a, b) => b[1] - a[1]).slice(1)) if (now - t > OLD || Object.keys(list).length > 5) { delete list[k]; void dbDelete("known", k); }
  await dbSet("known", LIST, list);
}
export async function keepOpen(l: Omit<OpenLevel, "time">): Promise<void> {
  const id = tabId(true);
  if (id && (await dbSet("known", id, { ...l, time: Date.now() }))) void tidy(id);
}
export async function lastOpen(): Promise<OpenLevel | null> {
  const id = tabId(false), l = id ? await dbGet<OpenLevel>("known", id) : undefined;
  return l?.bytes?.length ? l : null;
}
export const keepCamera = (v: number[]): void => { try { sessionStorage.setItem(CAM, JSON.stringify(v)); } catch { /* no place to keep it */ } };
export function lastCamera(): number[] | null {
  try { const v = JSON.parse(sessionStorage.getItem(CAM) ?? "null") as unknown; return Array.isArray(v) && v.length === 6 && v.every((x) => Number.isFinite(x)) ? (v as number[]) : null; } catch { return null; }
}
