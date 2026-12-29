import type { Keymap } from "./settings";

/**
 * Remappable shortcuts. The editor's built-in keys stay as they are; a shortcut you change in
 * Settings takes over (and its old key stops doing that). Keys are stored as e.g. "Ctrl+Shift+KeyT".
 */

export type KeyContext = "always" | "object" | "edit";
export interface KeyAction {
  id: string;
  label: string;
  group: "General" | "Objects" | "Shape editing";
  ctx: KeyContext;
  /** Handled straight from this list (the older ones are built into the editor). */
  plain?: boolean;
  /** Built-in keys for each layout (first one is shown). */
  defaults: Partial<Record<Keymap, string[]>> & { all?: string[] };
}

const B = (...k: string[]) => k;
export const ACTIONS: KeyAction[] = [
  { id: "open", label: "Open level", group: "General", ctx: "always", defaults: { all: B("Ctrl+KeyO") } },
  { id: "save", label: "Save", group: "General", ctx: "always", defaults: { all: B("Ctrl+KeyS") } },
  { id: "saveAs", label: "Save as", group: "General", ctx: "always", defaults: { all: B("Ctrl+Shift+KeyS") } },
  { id: "test", label: "Test in game", group: "General", ctx: "always", defaults: { all: B("Ctrl+Enter") } },
  { id: "testHere", label: "Test from here", group: "General", ctx: "always", defaults: { all: B("Ctrl+Shift+Enter") } },
  { id: "undo", label: "Undo", group: "General", ctx: "always", defaults: { all: B("Ctrl+KeyZ") } },
  { id: "redo", label: "Redo", group: "General", ctx: "always", defaults: { all: B("Ctrl+Shift+KeyZ", "Ctrl+KeyY") } },

  { id: "search", label: "Search commands", group: "General", ctx: "always", defaults: { all: B("F3") } },
  { id: "full", label: "Hide panels", group: "General", ctx: "always", plain: true, defaults: { all: B("Shift+Space") } },
  { id: "add", label: "Add menu", group: "Objects", ctx: "object", plain: true, defaults: { shredsauce: B("Space"), unity: B("Space"), blender: B("Shift+KeyA") } },
  { id: "grab", label: "Move (type a value)", group: "Objects", ctx: "object", defaults: { all: B("KeyG") } },
  { id: "rotate", label: "Rotate (type a value)", group: "Objects", ctx: "object", defaults: { blender: B("KeyR"), shredsauce: B("KeyR") } },
  { id: "scale", label: "Scale (type a value)", group: "Objects", ctx: "object", defaults: { blender: B("KeyS"), shredsauce: B("KeyT") } },
  { id: "toolSelect", label: "Select tool", group: "Objects", ctx: "object", defaults: { unity: B("KeyQ") } },
  { id: "toolMove", label: "Move tool (arrows)", group: "Objects", ctx: "object", defaults: { unity: B("KeyW") } },
  { id: "toolRotate", label: "Rotate tool (rings)", group: "Objects", ctx: "object", defaults: { unity: B("KeyE") } },
  { id: "toolScale", label: "Scale tool", group: "Objects", ctx: "object", defaults: { unity: B("KeyR") } },
  { id: "duplicate", label: "Duplicate", group: "Objects", ctx: "object", defaults: { all: B("Ctrl+KeyD") } },
  { id: "dupGrab", label: "Duplicate and move", group: "Objects", ctx: "object", defaults: { blender: B("Shift+KeyD"), shredsauce: B("Shift+KeyD") } },
  { id: "repeat", label: "Repeat last move/rotate on a new copy", group: "Objects", ctx: "object", defaults: { all: B("Shift+KeyR") } },
  { id: "delete", label: "Delete", group: "Objects", ctx: "object", defaults: { all: B("Delete"), blender: B("KeyX", "Delete"), shredsauce: B("KeyX", "Delete") } },
  { id: "copy", label: "Copy", group: "Objects", ctx: "object", defaults: { all: B("Ctrl+KeyC") } },
  { id: "paste", label: "Paste", group: "Objects", ctx: "object", defaults: { all: B("Ctrl+KeyV") } },
  { id: "pasteHere", label: "Paste at the mouse", group: "Objects", ctx: "object", defaults: { all: B("Ctrl+Shift+KeyV") } },
  { id: "cut", label: "Cut", group: "Objects", ctx: "object", defaults: { all: B("Ctrl+KeyX") } },
  { id: "selectAll", label: "Select all", group: "Objects", ctx: "object", defaults: { all: B("Ctrl+KeyA"), blender: B("KeyA", "Ctrl+KeyA") } },
  { id: "selectNone", label: "Select none", group: "Objects", ctx: "object", defaults: { all: B("Escape"), blender: B("Alt+KeyA", "Escape"), shredsauce: B("Alt+KeyA", "Escape") } },
  { id: "invert", label: "Invert selection", group: "Objects", ctx: "object", defaults: { all: B("Ctrl+KeyI"), blender: B("KeyI", "Ctrl+KeyI"), shredsauce: B("KeyI", "Ctrl+KeyI") } },
  { id: "group", label: "Group", group: "Objects", ctx: "object", defaults: { all: B("Ctrl+KeyG") } },
  { id: "ungroup", label: "Ungroup", group: "Objects", ctx: "object", defaults: { all: B("Ctrl+Shift+KeyG") } },
  { id: "selectMenu", label: "Select more (same type / color / touching)", group: "Objects", ctx: "object", defaults: { all: B("Shift+KeyG") } },
  { id: "selectLinked", label: "Select touching", group: "Objects", ctx: "object", defaults: { all: B("Ctrl+KeyL") } },
  { id: "focus", label: "Focus on selection", group: "Objects", ctx: "object", defaults: { all: B("KeyF", "NumpadDecimal") } },
  { id: "drop", label: "Drop to ground", group: "Objects", ctx: "object", defaults: { all: B("End") } },
  { id: "hide", label: "Hide", group: "Objects", ctx: "object", defaults: { all: B("KeyH") } },
  { id: "isolate", label: "Show only selected", group: "Objects", ctx: "object", defaults: { all: B("Shift+KeyH") } },
  { id: "unhide", label: "Show everything", group: "Objects", ctx: "object", defaults: { all: B("Alt+KeyH") } },
  { id: "mirror", label: "Mirror menu", group: "Objects", ctx: "object", defaults: { all: B("Ctrl+KeyM") } },
  { id: "wire", label: "Wireframe on/off", group: "Objects", ctx: "object", defaults: { all: B("Shift+KeyZ") } },
  { id: "editShape", label: "Edit shape (enter edit mode)", group: "Objects", ctx: "object", defaults: { all: B("Tab") } },

  { id: "fan", label: "Fan", group: "Objects", ctx: "object", plain: true, defaults: { all: B("KeyV") } },
  { id: "chain", label: "Extend slab", group: "Objects", ctx: "object", plain: true, defaults: { all: B("KeyC") } },
  { id: "join", label: "Join edges", group: "Objects", ctx: "object", plain: true, defaults: { all: B("KeyJ") } },
  { id: "joints", label: "Check joints", group: "Objects", ctx: "object", plain: true, defaults: { all: B("Shift+KeyJ") } },
  { id: "array", label: "Row or circle", group: "Objects", ctx: "object", plain: true, defaults: { all: B("KeyB") } },
  { id: "path", label: "Along a path", group: "Objects", ctx: "object", plain: true, defaults: { all: B("KeyP") } },
  { id: "wireTool", label: "Wire, rail or pipe", group: "Objects", ctx: "object", plain: true, defaults: { all: B("KeyL") } },
  { id: "chunks", label: "Snow chunks", group: "Objects", ctx: "object", plain: true, defaults: { all: B("KeyK") } },
  { id: "measure", label: "Measure", group: "Objects", ctx: "object", plain: true, defaults: { all: B("KeyM") } },

  { id: "editDone", label: "Done (leave edit mode)", group: "Shape editing", ctx: "edit", defaults: { all: B("Tab") } },
  { id: "edges", label: "Edges", group: "Shape editing", ctx: "edit", defaults: { all: B("Digit2", "Numpad2") } },
  { id: "faces", label: "Faces", group: "Shape editing", ctx: "edit", defaults: { all: B("Digit3", "Numpad3") } },
  { id: "eMove", label: "Move edge/face", group: "Shape editing", ctx: "edit", defaults: { all: B("KeyG") } },
  { id: "eRotate", label: "Rotate edge/face", group: "Shape editing", ctx: "edit", defaults: { blender: B("KeyR"), shredsauce: B("KeyR") } },
  { id: "eScale", label: "Scale / taper", group: "Shape editing", ctx: "edit", defaults: { blender: B("KeyS"), shredsauce: B("KeyT", "Shift+KeyS") } },
  { id: "extrude", label: "Extrude", group: "Shape editing", ctx: "edit", defaults: { all: B("KeyE"), shredsauce: B("Shift+KeyE") } },
  { id: "inset", label: "Inset", group: "Shape editing", ctx: "edit", defaults: { all: B("KeyI") } },
  { id: "bevel", label: "Bevel", group: "Shape editing", ctx: "edit", defaults: { all: B("Ctrl+KeyB") } },
  { id: "loopCut", label: "Loop cut", group: "Shape editing", ctx: "edit", defaults: { all: B("Ctrl+KeyR") } },
  { id: "bridge", label: "Bridge two faces", group: "Shape editing", ctx: "edit", defaults: { all: B("KeyF") } },
  { id: "selectLoop", label: "Select edge loop", group: "Shape editing", ctx: "edit", defaults: { all: B("KeyL") } },
  { id: "deletePart", label: "Delete part", group: "Shape editing", ctx: "edit", defaults: { all: B("KeyX", "Delete") } },
];

export const CAMERA_KEYS = [
  { id: "forward", label: "Forward (where you look)", def: "KeyW" },
  { id: "back", label: "Back", def: "KeyS" },
  { id: "left", label: "Left", def: "KeyA" },
  { id: "right", label: "Right", def: "KeyD" },
  { id: "down", label: "Down", def: "KeyQ" },
  { id: "up", label: "Up", def: "KeyE" },
] as const;
export type CamKey = (typeof CAMERA_KEYS)[number]["id"];

export function defaultsFor(a: KeyAction, map: Keymap): string[] {
  return a.defaults[map] ?? a.defaults.all ?? [];
}

const MODS = new Set(["ControlLeft", "ControlRight", "ShiftLeft", "ShiftRight", "AltLeft", "AltRight", "MetaLeft", "MetaRight"]);
/** "Ctrl+Shift+KeyT" for a key event, or null for a lone modifier key. */
export function comboOf(e: KeyboardEvent): string | null {
  if (MODS.has(e.code) || !e.code) return null;
  return [(e.ctrlKey || e.metaKey) && "Ctrl", e.altKey && "Alt", e.shiftKey && "Shift", e.code].filter(Boolean).join("+");
}

/** "Ctrl+Shift+KeyT" → "Ctrl+Shift+T" */
/** Running on a Mac (the app's window or Safari)? Ctrl shortcuts are Cmd there. */
export const IS_MAC = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(`${navigator.platform} ${navigator.userAgent}`);

export function prettyCombo(c: string): string {
  if (!c) return "—";
  return c.split("+").map((p) => (IS_MAC ? p.replace(/^Ctrl$/, "⌘").replace(/^Alt$/, "⌥").replace(/^Shift$/, "⇧") : p)).map((p) => p.replace(/^Key/, "").replace(/^Digit/, "").replace(/^Numpad(.+)/, "Num $1").replace("Decimal", ".").replace("Escape", "Esc").replace("Delete", "Del").replace("ArrowUp", "↑").replace("ArrowDown", "↓").replace("ArrowLeft", "←").replace("ArrowRight", "→").replace("Space", "Space")).join("+");
}
