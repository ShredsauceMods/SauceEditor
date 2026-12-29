import type { LevelObject } from "@sauce/format";

/** Copies of the ground (only the parts a change touched). */
export interface TerrainSnap { heights?: Float32Array; weights?: Float32Array; trees?: Uint8Array[] }
/** Editor state that goes back together with the objects: what was selected (ids) and the groups. */
export interface Extra { selection: number[]; groups: unknown; /** blocks split up by hand */ loose?: string[] }
interface Entry { label: string; objects: LevelObject[]; terrain?: TerrainSnap; extra?: Extra }

/** Undo history of the object list, plus the ground for terrain edits. */
export class History {
  private undoStack: Entry[] = [];
  private redoStack: Entry[] = [];
  /** Set by the editor: the current selection and groups. */
  extra: () => Extra | undefined = () => undefined;
  /** Changes with every step, so others can tell whether something happened since. */
  stamp = 0;
  constructor(private limit = 200, private terrainLimit = 30) {}

  /** Call BEFORE making a change, with the current objects (and the ground, if the change edits it). */
  push(label: string, objects: LevelObject[], terrain?: TerrainSnap): void {
    this.stamp++;
    this.undoStack.push({ label, objects: clone(objects), terrain: terrain && copyTerrain(terrain), extra: this.extra() });
    if (this.undoStack.length > this.limit) this.undoStack.shift();
    this.trimTerrain(this.undoStack);
    this.redoStack = [];
  }
  /** `current` is used for the redo step; pass the current ground for the same parts the entry holds. */
  undo(current: LevelObject[], currentTerrain?: (t: TerrainSnap) => TerrainSnap): Entry | null {
    const s = this.undoStack.pop();
    if (!s) return null;
    this.stamp++;
    this.redoStack.push({ label: s.label, objects: clone(current), terrain: s.terrain && currentTerrain?.(s.terrain), extra: this.extra() });
    return s;
  }
  redo(current: LevelObject[], currentTerrain?: (t: TerrainSnap) => TerrainSnap): Entry | null {
    const s = this.redoStack.pop();
    if (!s) return null;
    this.stamp++;
    this.undoStack.push({ label: s.label, objects: clone(current), terrain: s.terrain && currentTerrain?.(s.terrain), extra: this.extra() });
    return s;
  }
  clear(): void { this.stamp++; this.undoStack = []; this.redoStack = []; }
  /** What each step was called, newest first. */
  get labels(): string[] { return this.undoStack.map((e) => e.label).reverse(); }
  get canUndo(): boolean { return this.undoStack.length > 0; }
  get canRedo(): boolean { return this.redoStack.length > 0; }
  /** Ground copies are big: keep only the newest few (older entries still undo their objects). */
  private trimTerrain(stack: Entry[]): void {
    let n = 0;
    for (let i = stack.length - 1; i >= 0; i--) if (stack[i]!.terrain && ++n > this.terrainLimit) stack[i]!.terrain = undefined;
  }
}

export function copyTerrain(t: TerrainSnap): TerrainSnap {
  return { heights: t.heights ? new Float32Array(t.heights) : undefined, weights: t.weights ? new Float32Array(t.weights) : undefined, trees: t.trees && [...t.trees] };
}

export function clone(objects: LevelObject[]): LevelObject[] {
  return objects.map((o) => ({
    ...o,
    position: [...o.position], rotation: [...o.rotation], scale: [...o.scale],
    color: o.color ? [...o.color] : null,
  }));
}
