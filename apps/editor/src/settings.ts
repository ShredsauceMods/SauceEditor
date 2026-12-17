// Editor preferences, remembered between sessions.

export type Keymap = "blender" | "unity";
export type Tool = "select" | "move" | "rotate" | "scale" | "face" | "cut";
export type SnapMode = "grid" | "surface" | "points";

export interface Settings {
  keymap: Keymap;
  tool: Tool;
  orientation: "global" | "local";
  pivot: "median" | "individual";
  snap: { enabled: boolean; mode: SnapMode; move: number; rotate: number; scale: number; alignToSurface: boolean };
  wireframe: boolean;
}

const DEFAULTS: Settings = {
  keymap: "blender",
  tool: "move",
  orientation: "global",
  pivot: "median",
  snap: { enabled: false, mode: "grid", move: 1, rotate: 15, scale: 0.1, alignToSurface: true },
  wireframe: false,
};

const KEY = "sauce-editor-settings-v1";

function load(): Settings {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return structuredClone(DEFAULTS);
    const s = JSON.parse(raw);
    return { ...structuredClone(DEFAULTS), ...s, snap: { ...DEFAULTS.snap, ...(s.snap ?? {}) } };
  } catch {
    return structuredClone(DEFAULTS);
  }
}

export const settings: Settings = load();
const listeners = new Set<() => void>();

export function saveSettings(): void {
  try { localStorage.setItem(KEY, JSON.stringify(settings)); } catch {}
  for (const l of listeners) l();
}
export function onSettings(fn: () => void): void { listeners.add(fn); }
