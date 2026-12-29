import {
  Activity, ArrowDownToLine, ArrowUpDown, Axis3d, Brush, Cable, ChevronDown, ChevronRight, ChevronUp, CircleQuestionMark, ClipboardPaste, Copy, CopyPlus,
  DoorOpen, Ellipsis, Eye, EyeOff, Fan, FileDown, FlipHorizontal2, Focus, FolderInput, FolderOpen, Globe, Group, Layers, Link, ListEnd, Lock, LockOpen,
  Magnet, Maximize2, Merge, Minus, MousePointer2, MousePointerClick, Move, MoveHorizontal, Pencil, Pipette, Play, Redo2, Repeat, Rotate3d, RotateCcw, RotateCw,
  Route, Ruler, Save, SaveAll, Scaling, Scissors, Settings, Share2, Snowflake, Spline, Square, SquareDashed, SquareSplitHorizontal, Star, Trash2, Undo2,
  Ungroup, VectorSquare, Waves, X, Grid3x3, Crosshair, Download, Import, Package, MountainSnow, Search, Check, Dot, Box, Circle, Sun, Wrench, Folder, History as HistoryIcon, ArrowUpFromLine, SquareSquare,
  SquareRoundCorner, FoldVertical, TrendingUp, Flag, Cuboid, CircleDot, Plus, PersonStanding, SlidersHorizontal, PanelBottom, House, TreePine, type IconNode,
} from "lucide";

/** All icons in the editor are Lucide (https://lucide.dev, ISC license). Add new ones here. */
const SET = {
  select: MousePointer2, move: Move, rotate: Rotate3d, scale: Scaling, local: Axis3d, world: Globe, shape: VectorSquare, cut: SquareSplitHorizontal,
  edge: Minus, face: Square, undo: Undo2, redo: Redo2, settings: Settings, help: CircleQuestionMark, down: ChevronDown, up: ChevronUp, right: ChevronRight,
  open: FolderOpen, save: Save, saveAs: SaveAll, play: Play, snap: Magnet, stepMove: MoveHorizontal, stepRotate: RotateCw, stepScale: Maximize2,
  focus: Focus, duplicate: CopyPlus, reset: RotateCcw, delete: Trash2, repeat: Repeat, more: Ellipsis, close: X, star: Star,
  copy: Copy, paste: ClipboardPaste, choose: MousePointerClick, mirror: FlipHorizontal2, drop: ArrowDownToLine, point: Crosshair, group: Group, ungroup: Ungroup,
  part: Package, show: Eye, hide: EyeOff, lock: Lock, unlock: LockOpen, wireframe: Grid3x3, rename: Pencil, folder: FolderInput, share: Share2, file: FileDown,
  import: Import, download: Download, pick: Pipette, tools: Layers,
  extend: ListEnd, fan: Fan, join: Link, hinge: DoorOpen, smooth: Spline, joints: Activity, row: SquareDashed, path: Route, wire: Cable, chunks: Snowflake,
  hole: Scissors, measure: Ruler, bridge: Merge, raise: ArrowUpDown, flatten: FoldVertical, wave: Waves, brush: Brush, mountain: MountainSnow,
  search: Search, check: Check, dot: Dot, box: Box, solid: Circle, colors: Sun, tool: Wrench, category: Folder, history: HistoryIcon, layers: Layers,
  extrude: ArrowUpFromLine, inset: SquareSquare, bevel: SquareRoundCorner, jumps: TrendingUp, deco: Flag, cube: Cuboid, pivot: CircleDot, plus: Plus, minus: Minus,
  person: PersonStanding, options: SlidersHorizontal, shelf: PanelBottom, home: House, tree: TreePine,
} satisfies Record<string, IconNode>;
export type IconName = keyof typeof SET;

/** An icon as SVG text. */
export function icon(name: IconName, size = 16): string {
  const kids = SET[name].map(([tag, a]) => `<${tag} ${Object.entries(a).map(([k, v]) => `${k}="${v}"`).join(" ")}/>`).join("");
  return `<svg class="lucide" xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${kids}</svg>`;
}
