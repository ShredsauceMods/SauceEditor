import type { LevelObject } from "@sauce/format";

/** Undo history of the object list. Terrain isn't editable yet, so objects are all we need to snapshot. */
export class History {
  private undoStack: { label: string; objects: LevelObject[] }[] = [];
  private redoStack: { label: string; objects: LevelObject[] }[] = [];
  constructor(private limit = 200) {}

  /** Call BEFORE making a change, with the current objects. */
  push(label: string, objects: LevelObject[]): void {
    this.undoStack.push({ label, objects: clone(objects) });
    if (this.undoStack.length > this.limit) this.undoStack.shift();
    this.redoStack = [];
  }
  undo(current: LevelObject[]): { label: string; objects: LevelObject[] } | null {
    const s = this.undoStack.pop();
    if (!s) return null;
    this.redoStack.push({ label: s.label, objects: clone(current) });
    return s;
  }
  redo(current: LevelObject[]): { label: string; objects: LevelObject[] } | null {
    const s = this.redoStack.pop();
    if (!s) return null;
    this.undoStack.push({ label: s.label, objects: clone(current) });
    return s;
  }
  clear(): void { this.undoStack = []; this.redoStack = []; }
  get canUndo(): boolean { return this.undoStack.length > 0; }
  get canRedo(): boolean { return this.redoStack.length > 0; }
}

export function clone(objects: LevelObject[]): LevelObject[] {
  return objects.map((o) => ({
    ...o,
    position: [...o.position], rotation: [...o.rotation], scale: [...o.scale],
    color: o.color ? [...o.color] : null,
  }));
}
