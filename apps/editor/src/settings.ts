// Editor preferences, remembered between sessions.

export type Keymap = "blender" | "unity" | "shredsauce";
export type Tool = "select" | "move" | "rotate" | "scale" | "cut";
export type SnapMode = "grid" | "surface" | "points";

export interface Settings {
  keymap: Keymap;
  tool: Tool;
  orientation: "global" | "local";
  pivot: "median" | "individual" | "point";
  snap: { enabled: boolean; mode: SnapMode; move: number; rotate: number; scale: number; alignToSurface: boolean };
  wireframe: boolean;
  /** Edit mode: how far a block may stick out at sharp corners (units). */
  precision: number;
  /** Size of panels and buttons (1 = 100%). */
  uiScale: number;
  selMode: "edge" | "face";
  /** Tool used in edit mode (separate, so the gizmo doesn't cover the edges you want to click). */
  editTool: "select" | "move" | "rotate" | "scale";
}

const DEFAULTS: Settings = {
  keymap: "shredsauce",
  tool: "move",
  orientation: "local",
  pivot: "median",
  snap: { enabled: false, mode: "grid", move: 1, rotate: 15, scale: 0.1, alignToSurface: true },
  wireframe: false,
  precision: 0.05,
  uiScale: 1,
  selMode: "face",
  editTool: "select",
};

const KEY = "sauce-editor-settings-v1";

function load(): Settings {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return structuredClone(DEFAULTS);
    const s = JSON.parse(raw);
    const out = { ...structuredClone(DEFAULTS), ...s, snap: { ...DEFAULTS.snap, ...(s.snap ?? {}) } };
    if (!["select", "move", "rotate", "scale"].includes(out.tool)) out.tool = "move";
    return out;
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
