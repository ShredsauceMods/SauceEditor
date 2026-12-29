// Editor preferences, remembered between sessions.

export type Keymap = "blender" | "unity" | "shredsauce";
export type Tool = "select" | "move" | "rotate" | "scale" | "cut";
export type SnapMode = "grid" | "surface" | "points" | "edges";

export interface Settings {
  keymap: Keymap;
  tool: Tool;
  orientation: "global" | "local";
  pivot: "median" | "individual" | "point";
  snap: { enabled: boolean; mode: SnapMode; move: number; rotate: number; scale: number; alignToSurface: boolean };
  /** How the level is drawn: outlines, plain gray, or the game's colors. */
  viewMode: "wire" | "gray" | "color";
  wireframe: boolean;
  /** Edit mode: how far a block may stick out at sharp corners (units). */
  precision: number;
  /** Size of panels and buttons (1 = 100%). */
  uiScale: number;
  /** Where Test in game starts the ride, and how far before a selected feature. */
  testFrom: "start" | "here" | "feature";
  runUp: number;
  /** Shortcuts you changed: action id -> key ("" = no key). */
  keys: Record<string, string>;
  /** Camera movement keys. */
  camKeys: Record<string, string>;
  moveSpeed: number;
  lookSens: number;
  orbitSens: number;
  zoomSpeed: number;
  invertY: boolean;
  hoverOutline: boolean;
  showActionBar: boolean;
  showMouseHint: boolean;
  showShelf: boolean;
  /** Reshaped blocks look and act like one object. */
  solidShapes: boolean;
  /** New objects stand upright instead of tilting to the surface. */
  placeUpright: boolean;
  /** Sun shadows, and thin lines along block edges, so white blocks on white snow stay readable. */
  shadows: boolean;
  edgeLines: boolean;
  /** Name put on parts you share. */
  author: string;
  /** Placed parts become a group (one click selects all of it). */
  groupParts: boolean;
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
  viewMode: "color",
  wireframe: false,
  precision: 0.05,
  uiScale: 1,
  testFrom: "start",
  runUp: 30,
  keys: {},
  camKeys: { forward: "KeyW", back: "KeyS", left: "KeyA", right: "KeyD", down: "KeyQ", up: "KeyE" },
  moveSpeed: 60,
  lookSens: 1,
  orbitSens: 1,
  zoomSpeed: 1,
  invertY: false,
  hoverOutline: true,
  showActionBar: true,
  showMouseHint: true,
  showShelf: true,
  solidShapes: true,
  placeUpright: false,
  shadows: true,
  edgeLines: true,
  author: "",
  groupParts: true,
  selMode: "face",
  editTool: "select",
};

const KEY = "sauce-editor-settings-v1";

function load(): Settings {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return structuredClone(DEFAULTS);
    const s = JSON.parse(raw);
    const out = { ...structuredClone(DEFAULTS), ...s, snap: { ...DEFAULTS.snap, ...(s.snap ?? {}) }, camKeys: { ...DEFAULTS.camKeys, ...(s.camKeys ?? {}) }, keys: { ...(s.keys ?? {}) } };
    if (!["select", "move", "rotate", "scale"].includes(out.tool)) out.tool = "move";
    if (!s.viewMode) out.viewMode = out.wireframe ? "wire" : "color"; // from before there were three view modes
    return out;
  } catch {
    return structuredClone(DEFAULTS);
  }
}

export const DEFAULT_SETTINGS = (): Settings => structuredClone(DEFAULTS);
export const settings: Settings = load();
const listeners = new Set<() => void>();

export function saveSettings(): void {
  try { localStorage.setItem(KEY, JSON.stringify(settings)); } catch {}
  for (const l of listeners) l();
}
export function onSettings(fn: () => void): void { listeners.add(fn); }
