import type { Level } from "@sauce/format";
import { icon } from "./icons";
import { displayName } from "./models";
import type { LevelView } from "./levelView";

export interface OutlinerActions {
  select(indices: number[], mode: "set" | "add" | "toggle"): void;
  setHidden(ids: number[], hidden: boolean): void;
  setLocked(ids: number[], locked: boolean): void;
  frame(indices: number[]): void;
}

const ROW_LIMIT = 300;

/** List of every object, grouped by type, with search, hide and lock. */
export class Outliner {
  private open = new Set<string>();
  private filter = "";
  private pending = 0;

  constructor(private root: HTMLElement, private search: HTMLInputElement, private actions: OutlinerActions) {
    search.addEventListener("input", () => { this.filter = search.value.trim().toLowerCase(); this.refreshNow(); });
  }

  private level: Level | null = null;
  private view: LevelView | null = null;
  private selected = new Set<number>();

  refresh(level: Level | null, view: LevelView, selected: Set<number>): void {
    this.level = level; this.view = view; this.selected = selected;
    cancelAnimationFrame(this.pending);
    this.pending = requestAnimationFrame(() => this.refreshNow());
  }

  /** Expand the groups that contain the selection so it can be seen. */
  reveal(): void {
    if (!this.level) return;
    for (const i of this.selected) { const o = this.level.objects[i]; if (o) this.open.add(o.prefab); }
  }

  private refreshNow(): void {
    const { level, view } = this;
    this.root.textContent = "";
    if (!level || !view) { this.root.innerHTML = `<p class="muted pad">No level open</p>`; return; }
    const groups = new Map<string, number[]>();
    level.objects.forEach((o, i) => {
      const name = displayName(o.prefab);
      if (this.filter && !name.toLowerCase().includes(this.filter) && !String(o.id).includes(this.filter)) return;
      let g = groups.get(o.prefab);
      if (!g) groups.set(o.prefab, (g = []));
      g.push(i);
    });
    const sorted = [...groups.entries()].sort((a, b) => displayName(a[0]).localeCompare(displayName(b[0])));
    for (const [prefab, idx] of sorted) {
      const ids = idx.map((i) => level.objects[i]!.id);
      const allHidden = ids.every((id) => view.hidden.has(id));
      const allLocked = ids.every((id) => view.locked.has(id));
      const isOpen = this.open.has(prefab) || (this.filter !== "" && idx.length <= 50);
      const head = row(
        displayName(prefab), `${idx.length}`, allHidden, allLocked,
        idx.some((i) => this.selected.has(i)) ? "partial" : "",
      );
      head.classList.add("ohead");
      head.querySelector(".oname")!.insertAdjacentHTML("afterbegin", icon(isOpen ? "down" : "right", 13));
      head.querySelector(".oname")!.addEventListener("click", (e) => {
        const me = e as MouseEvent;
        if (me.shiftKey || me.ctrlKey || me.metaKey) { this.actions.select(idx, me.ctrlKey || me.metaKey ? "toggle" : "add"); return; }
        if (this.open.has(prefab)) this.open.delete(prefab); else this.open.add(prefab);
        this.refreshNow();
      });
      head.querySelector(".oname")!.addEventListener("dblclick", () => { this.actions.select(idx, "set"); this.actions.frame(idx); });
      head.querySelector(".oeye")!.addEventListener("click", () => this.actions.setHidden(ids, !allHidden));
      head.querySelector(".olock")!.addEventListener("click", () => this.actions.setLocked(ids, !allLocked));
      this.root.append(head);
      if (!isOpen) continue;
      for (const i of idx.slice(0, ROW_LIMIT)) {
        const o = level.objects[i]!;
        const r = row(displayName(o.prefab), `#${o.id}`, view.hidden.has(o.id), view.locked.has(o.id), this.selected.has(i) ? "sel" : "");
        r.classList.add("oitem");
        r.querySelector(".oname")!.addEventListener("click", (e) => {
          const me = e as MouseEvent;
          this.actions.select([i], me.ctrlKey || me.metaKey ? "toggle" : me.shiftKey ? "add" : "set");
        });
        r.querySelector(".oname")!.addEventListener("dblclick", () => this.actions.frame([i]));
        r.querySelector(".oeye")!.addEventListener("click", () => this.actions.setHidden([o.id], !view.hidden.has(o.id)));
        r.querySelector(".olock")!.addEventListener("click", () => this.actions.setLocked([o.id], !view.locked.has(o.id)));
        this.root.append(r);
      }
      if (idx.length > ROW_LIMIT) {
        const more = document.createElement("div");
        more.className = "muted pad";
        more.textContent = `${idx.length - ROW_LIMIT} more. Search to find them.`;
        this.root.append(more);
      }
    }
    if (!sorted.length) this.root.innerHTML = `<p class="muted pad">No matches</p>`;
  }
}

function row(name: string, meta: string, hidden: boolean, locked: boolean, state: string): HTMLDivElement {
  const r = document.createElement("div");
  r.className = `orow ${state}`;
  r.innerHTML = `<span class="oname"></span><span class="ometa"></span>` +
    `<button class="oeye ${hidden ? "off" : ""}" title="${hidden ? "Show" : "Hide"}">${icon(hidden ? "eyeOff" : "eye", 13)}</button>` +
    `<button class="olock ${locked ? "on" : ""}" title="${locked ? "Unlock" : "Lock"}">${icon(locked ? "lock" : "unlock", 13)}</button>`;
  r.querySelector(".oname")!.textContent = name;
  r.querySelector(".ometa")!.textContent = meta;
  return r;
}
