import type { Level } from "@sauce/format";
import { icon, type IconName } from "./icons";
import { displayName, getManifest } from "./models";
import type { LevelView } from "./levelView";
import type { Group } from "./groups";

export interface OutlinerActions {
  select(indices: number[], mode: "set" | "add" | "toggle"): void;
  setHidden(ids: number[], hidden: boolean): void;
  setLocked(ids: number[], locked: boolean): void;
  frame(indices: number[]): void;
  groups(): { group: Group; ids: number[] }[];
  groupMenu(g: Group, x: number, y: number): void;
  renameGroup(g: Group): void;
  title(): string;
  /** All blocks of the shape object i belongs to (its main one last), or null. */
  shape(i: number): number[] | null;
  /** Right-click on objects: select them first, then show the menu. */
  menu(x: number, y: number): void;
}

const ROW_LIMIT = 300;
const START = "Objects/PlayerStartPosition";
/** Same order as the game's editor. */
export const CATEGORIES = ["Rails", "Jumps", "Landings", "Pipe", "Primitives", "Decoration", "Features", "Other"];

interface Row { name: string; icon: IconName; meta?: string; depth: number; idx: number[]; cls?: string; key?: string; open?: boolean }

/** The level as a tree: your groups, then everything else by kind, with search, hide and lock. */
export class Outliner {
  private open = new Map<string, boolean>();
  /** Small folders start unfolded. */
  private isOpen(key: string, n: number): boolean { return this.open.get(key) ?? (key === "level" || n <= 12); }
  private filter = "";
  private pending = 0;
  private level: Level | null = null;
  private view: LevelView | null = null;
  private selected = new Set<number>();

  constructor(private root: HTMLElement, search: HTMLInputElement, private actions: OutlinerActions) {
    search.addEventListener("input", () => { this.filter = search.value.trim().toLowerCase(); this.refreshNow(); });
    search.addEventListener("keydown", (e) => { if (e.key === "Escape") { search.value = ""; this.filter = ""; this.refreshNow(); search.blur(); } });
  }

  refresh(level: Level | null, view: LevelView, selected: Set<number>): void {
    this.level = level; this.view = view; this.selected = selected;
    cancelAnimationFrame(this.pending);
    this.pending = requestAnimationFrame(() => this.refreshNow());
  }

  /** Unfold everything around the selection and scroll to it. */
  reveal(): void {
    if (!this.level) return;
    const inGroup = new Map<number, string>();
    for (const g of this.actions.groups()) for (const id of g.ids) inGroup.set(id, g.group.id);
    this.open.set("level", true);
    for (const i of this.selected) {
      const o = this.level.objects[i];
      if (!o) continue;
      const g = inGroup.get(o.id);
      if (g) this.open.set(`g:${g}`, true); else { this.open.set(`c:${category(o.prefab)}`, true); this.open.set(`t:${o.prefab}`, true); }
    }
    this.refreshNow();
    this.root.querySelector(".orow.sel")?.scrollIntoView({ block: "center" });
  }

  private refreshNow(): void {
    const { level, view } = this, scroll = this.root.scrollTop;
    this.root.textContent = "";
    if (!level || !view) return;
    const q = this.filter, objs = level.objects;
    const at = new Map(objs.map((o, i) => [o.id, i]));
    const frag = document.createDocumentFragment();
    const active = [...this.selected].pop();
    const last = active === undefined ? -1 : active;
    const add = (r: Row, on: { name?: (e: MouseEvent) => void; dbl?: () => void; menu?: (e: MouseEvent) => void }) => frag.append(this.row(r, last, on));
    const pick = (idx: number[]) => (e: MouseEvent) => this.actions.select(idx, e.ctrlKey || e.metaKey ? "toggle" : e.shiftKey ? "add" : "set");
    const item = (i: number, depth: number) => {
      const o = objs[i]!, start = o.prefab === START, all = this.actions.shape(i);
      add({ name: start ? "Player start" : displayName(o.prefab), icon: start ? "person" : all ? "shape" : "box", meta: all ? `${all.length} blocks` : undefined, depth, idx: all ?? [i], cls: "oitem" }, {
        name: pick(all ?? [i]), dbl: () => this.actions.frame(all ?? [i]),
        menu: (e) => { if (!this.selected.has(i)) this.actions.select([i], "set"); this.actions.menu(e.clientX, e.clientY); },
      });
    };
    const units = (idx: number[]) => idx.filter((i) => { const s = this.actions.shape(i); return !s || s[s.length - 1] === i; });
    const items = (idx: number[], depth: number) => {
      idx = units(idx);
      for (const i of idx.slice(0, ROW_LIMIT)) item(i, depth);
      if (idx.length > ROW_LIMIT) frag.append(Object.assign(document.createElement("div"), { className: "muted pad", textContent: `${(idx.length - ROW_LIMIT).toLocaleString()} more: use search` }));
    };

    if (!q) add({ name: this.actions.title(), icon: "mountain", depth: 0, idx: objs.map((_, i) => i), key: "level", cls: "oroot" }, {});
    if (!q && !this.isOpen("level", 0)) { this.root.append(frag); return; }
    const d = q ? 0 : 1;
    let n = 0;
    objs.forEach((o, i) => { if (o.prefab === START && (!q || "player start".includes(q))) { item(i, d); n++; } });

    // groups
    const grouped = new Set<number>();
    for (const { group, ids } of this.actions.groups()) {
      const idx = ids.map((id) => at.get(id)!);
      idx.forEach((i) => grouped.add(i));
      if (q && !group.name.toLowerCase().includes(q)) { idx.forEach((i) => grouped.delete(i)); continue; }
      n++;
      add({ name: group.name, icon: "category", meta: `${units(idx).length}`, depth: d, idx, key: `g:${group.id}`, cls: "ogroup", open: this.isOpen(`g:${group.id}`, units(idx).length) }, {
        name: pick(idx), dbl: () => this.actions.renameGroup(group), menu: (e) => this.actions.groupMenu(group, e.clientX, e.clientY),
      });
      if (this.isOpen(`g:${group.id}`, units(idx).length)) items(idx, d + 1);
    }

    // everything else: kind → type → object
    const kinds = new Map<string, Map<string, number[]>>();
    objs.forEach((o, i) => {
      if (o.prefab === START || grouped.has(i)) return;
      const name = displayName(o.prefab);
      if (q && !name.toLowerCase().includes(q) && String(o.id) !== q) return;
      const c = category(o.prefab);
      let k = kinds.get(c); if (!k) kinds.set(c, (k = new Map()));
      let t = k.get(o.prefab); if (!t) k.set(o.prefab, (t = []));
      t.push(i);
    });
    for (const c of [...kinds.keys()].sort((a, b) => CATEGORIES.indexOf(a) - CATEGORIES.indexOf(b))) {
      const types = [...kinds.get(c)!].sort((a, b) => displayName(a[0]).localeCompare(displayName(b[0])));
      const all = types.flatMap((t) => t[1]); n++;
      const folder = (name: string, key: string, idx: number[], depth: number) => add({ name, icon: "category", meta: units(idx).length.toLocaleString(), depth, idx, key, cls: "ohead", open: this.isOpen(key, units(idx).length) || (!!q && idx.length <= 50) }, {
        name: (e) => { if (e.shiftKey || e.ctrlKey || e.metaKey) pick(idx)(e); else this.toggle(key, this.isOpen(key, units(idx).length)); },
        dbl: () => { this.actions.select(idx, "set"); this.actions.frame(idx); },
        menu: (e) => { this.actions.select(idx, "set"); this.actions.menu(e.clientX, e.clientY); },
      });
      folder(c, `c:${c}`, all, d);
      if (!this.isOpen(`c:${c}`, units(all).length) && !(q && all.length <= 50)) continue;
      for (const [prefab, idx] of types) {
        if (types.length === 1 || idx.length === 1) { items(idx, d + 1); continue; }
        folder(displayName(prefab), `t:${prefab}`, idx, d + 1);
        if (this.isOpen(`t:${prefab}`, units(idx).length) || (q && idx.length <= 50)) items(idx, d + 2);
      }
    }
    if (q && !n) frag.append(Object.assign(document.createElement("div"), { className: "muted pad", textContent: "Nothing found" }));
    this.root.append(frag); this.root.scrollTop = scroll;
  }

  private toggle(key: string, was: boolean): void { this.open.set(key, !was); this.refreshNow(); }

  private row(r: Row, last: number, on: { name?: (e: MouseEvent) => void; dbl?: () => void; menu?: (e: MouseEvent) => void }): HTMLDivElement {
    const { level, view } = this, ids = r.idx.map((i) => level!.objects[i]!.id);
    const hid = ids.length > 0 && ids.every((id) => view!.hidden.has(id)), lock = ids.length > 0 && ids.every((id) => view!.locked.has(id));
    const count = r.cls === "oroot" ? 0 : r.idx.reduce((s, i) => s + (this.selected.has(i) ? 1 : 0), 0), full = count > 0 && count === r.idx.length;
    const open = r.open ?? (r.key ? this.isOpen(r.key, r.idx.length) : undefined);
    const el = document.createElement("div");
    el.className = `orow ${r.cls ?? ""}${full ? (r.cls === "oitem" && !r.idx.includes(last) ? " in" : " sel") : count ? " partial" : ""}${r.idx.includes(last) && full ? " act" : ""}${hid ? " hid" : ""}`;
    el.style.setProperty("--d", String(r.depth));
    el.innerHTML = `<button class="otw${r.key ? "" : " none"}" tabindex="-1" aria-label="${open ? "Fold" : "Unfold"}">${icon(open ? "down" : "right", 13)}</button><span class="oicon">${icon(r.icon, 14)}</span><span class="oname"></span>${r.meta ? `<span class="ometa">${r.meta}</span>` : ""}`
      + `<button class="olock${lock ? " on" : ""}" tabindex="-1" data-tip="${lock ? "Unlock" : "Lock"}">${icon(lock ? "lock" : "unlock", 13)}</button><button class="oeye${hid ? " off" : ""}" tabindex="-1" data-tip="${hid ? "Show" : "Hide"}">${icon(hid ? "hide" : "show", 14)}</button>`;
    const name = el.querySelector<HTMLElement>(".oname")!;
    name.textContent = r.name;
    if (r.key) el.querySelector<HTMLElement>(".otw")!.onclick = (e) => { e.stopPropagation(); this.toggle(r.key!, !!open); };
    name.onclick = (e) => (on.name ? on.name(e) : this.toggle(r.key!, !!open));
    if (on.dbl) name.ondblclick = on.dbl;
    el.oncontextmenu = (e) => { e.preventDefault(); on.menu?.(e); };
    el.querySelector<HTMLElement>(".oeye")!.onclick = () => this.actions.setHidden(ids, !hid);
    el.querySelector<HTMLElement>(".olock")!.onclick = () => this.actions.setLocked(ids, !lock);
    return el;
  }
}
const category = (prefab: string): string => getManifest()?.prefabs[prefab]?.group ?? "Other";
