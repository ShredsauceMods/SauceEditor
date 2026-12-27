import type { Level } from "@sauce/format";
import { icon, type IconName } from "./icons";
import { displayName, getManifest } from "./models";
import type { LevelView } from "./levelView";

export interface OutlinerActions {
  select(indices: number[], mode: "set" | "add" | "toggle"): void;
  setHidden(ids: number[], hidden: boolean): void;
  setLocked(ids: number[], locked: boolean): void;
  frame(indices: number[]): void;
  menu(e: MouseEvent, indices: number[]): void;
  /** All objects of the shape that object i is part of, when shapes are shown as one piece. */
  shapeOf(i: number): number[] | null;
}

/** At most this many objects of one type are listed at once. */
const ROW_LIMIT = 300;
const ORDER = ["Start", "Shapes", "Blocks", "Rails", "Jumps", "Landings", "Pipe", "Letters", "Decoration", "Features", "Other"];

/** "Rails", "Blocks" and so on: the groups of the object browser, plus a few that only levels have. */
function category(prefab: string): string {
  if (prefab === "Objects/PlayerStartPosition") return "Start";
  if (prefab.includes("/letters/")) return "Letters";
  const g = getManifest()?.prefabs[prefab]?.group ?? "Other";
  return g === "Primitives" ? "Blocks" : g;
}

/** Everything in the level: groups, then types, then single objects. With search, hide and lock. */
export class Outliner {
  private open = new Set<string>(["Blocks", "Rails"]);
  private filter = "";
  private pending = 0;
  private level: Level | null = null;
  private view: LevelView | null = null;
  private selected = new Set<number>();
  private revealed = -1;

  constructor(private root: HTMLElement, private search: HTMLInputElement, private actions: OutlinerActions) {
    search.addEventListener("input", () => { this.filter = search.value.trim().toLowerCase(); this.refreshNow(); });
  }

  refresh(level: Level | null, view: LevelView, selected: Set<number>): void {
    if (level !== this.level) this.revealed = -1;
    this.level = level; this.view = view; this.selected = selected;
    cancelAnimationFrame(this.pending);
    this.pending = requestAnimationFrame(() => this.refreshNow());
  }

  private refreshNow(): void {
    const { level, view } = this;
    if (!level || !view) { this.root.innerHTML = `<p class="note muted">No level open</p>`; return; }
    // One newly selected object: open its groups and scroll to it.
    const first = this.selected.size ? [...this.selected][0]! : -1;
    const only = this.selected.size === 1 || (first >= 0 && this.actions.shapeOf(first)?.length === this.selected.size) ? first : -1;
    const onlyId = level.objects[only]?.id ?? -1;
    const reveal = onlyId >= 0 && onlyId !== this.revealed;
    this.revealed = onlyId;
    if (reveal && !this.filter) { const p = level.objects[only]!.prefab; this.open.add(this.actions.shapeOf(only) ? "Shapes" : category(p)); this.open.add(p); }

    const top = this.root.scrollTop;
    const groups = new Map<string, Map<string, number[]>>();
    const inShape = new Set<number>();
    level.objects.forEach((o, i) => {
      if (inShape.has(i)) return;
      const shape = this.actions.shapeOf(i);
      if (shape) {
        for (const k of shape) inShape.add(k);
        if (this.filter && !"shapes".includes(this.filter) && !shape.some((k) => String(level.objects[k]!.id).includes(this.filter))) return;
        (groups.get("Shapes") ?? groups.set("Shapes", new Map()).get("Shapes")!).set(`shape ${o.id}`, shape);
        return;
      }
      const cat = category(o.prefab);
      if (this.filter && !displayName(o.prefab).toLowerCase().includes(this.filter) && !cat.toLowerCase().includes(this.filter) && !String(o.id).includes(this.filter)) return;
      const types = groups.get(cat) ?? groups.set(cat, new Map()).get(cat)!;
      (types.get(o.prefab) ?? types.set(o.prefab, []).get(o.prefab)!).push(i);
    });
    const rows = document.createDocumentFragment();
    for (const cat of [...groups.keys()].sort((a, b) => ORDER.indexOf(a) - ORDER.indexOf(b))) {
      const types = groups.get(cat)!;
      const all = [...types.values()].flat();
      const isOpen = this.open.has(cat) || !!this.filter;
      rows.append(this.row(0, cat, cat === "Shapes" ? "edit" : cat === "Letters" ? "letters" : cat === "Start" ? "flag" : "folder", all, isOpen, cat, cat === "Shapes" ? types.size : all.length));
      if (!isOpen) continue;
      for (const [prefab, idx] of [...types].sort((a, b) => b[1].length - a[1].length || displayName(a[0]).localeCompare(displayName(b[0])))) {
        if (cat === "Shapes") { rows.append(this.row(1, `Shape of ${idx.length} boxes`, "edit", idx)); continue; }
        const typeOpen = this.open.has(prefab) || (!!this.filter && idx.length <= 50);
        rows.append(this.row(1, displayName(prefab), "part", idx, typeOpen, prefab));
        if (!typeOpen) continue;
        // a long list shows the part around the selected object
        const at = only >= 0 ? idx.indexOf(only) : -1;
        const from = at < ROW_LIMIT ? 0 : Math.min(at - ROW_LIMIT / 2, idx.length - ROW_LIMIT);
        const more = (n: number, where: string) => { if (n > 0) rows.append(Object.assign(document.createElement("p"), { className: "note muted omore", textContent: `${n.toLocaleString()} more ${where}. Search by ID to find one.` })); };
        more(from, "above");
        for (const i of idx.slice(from, from + ROW_LIMIT)) rows.append(this.row(2, `#${level.objects[i]!.id}`, "object", [i]));
        more(idx.length - from - ROW_LIMIT, "below");
      }
    }
    if (!groups.size) rows.append(Object.assign(document.createElement("p"), { className: "note muted", textContent: "No matches" }));
    this.root.replaceChildren(rows);
    this.root.scrollTop = top;
    if (reveal) this.root.querySelector(".orow.one.sel")?.scrollIntoView({ block: "nearest" });
  }

  private row(depth: number, name: string, ic: IconName, idx: number[], isOpen?: boolean, key?: string, total = idx.length): HTMLElement {
    const level = this.level!, view = this.view!;
    const ids = idx.map((i) => level.objects[i]!.id);
    const hidden = ids.every((id) => view.hidden.has(id)), locked = ids.every((id) => view.locked.has(id));
    const n = this.selected.size ? idx.reduce((t, i) => t + (this.selected.has(i) ? 1 : 0), 0) : 0;
    const r = document.createElement("div");
    r.className = `orow${key ? "" : " one"}${n === idx.length ? " sel" : n ? " partial" : ""}${hidden ? " hid" : ""}`;
    r.style.paddingLeft = `${4 + depth * 15}px`;
    const btn = (cls: string, html: string, title: string, run: (e: MouseEvent) => void) => {
      const b = document.createElement("button"); b.type = "button"; b.className = cls; b.innerHTML = html;
      if (title) { b.title = title; b.setAttribute("aria-label", title); }
      b.onclick = run; r.append(b);
      return b;
    };
    if (key) btn(`otog${isOpen ? " open" : ""}`, icon("right", 11), isOpen ? "Fold" : "Unfold", () => { if (this.open.has(key)) this.open.delete(key); else this.open.add(key); this.refreshNow(); });
    const label = btn("oname", icon(ic, 13), "", (e) => this.actions.select(idx, e.ctrlKey || e.metaKey ? "toggle" : e.shiftKey ? "add" : "set"));
    label.append(Object.assign(document.createElement("span"), { textContent: name }));
    label.ondblclick = () => this.actions.frame(idx);
    label.oncontextmenu = (e) => { e.preventDefault(); this.actions.menu(e, idx); };
    if (key) r.append(Object.assign(document.createElement("span"), { className: "ometa", textContent: total.toLocaleString() }));
    btn("oeye", icon(hidden ? "eyeOff" : "eye", 13), hidden ? "Show" : "Hide", () => this.actions.setHidden(ids, !hidden));
    btn(`olock${locked ? " on" : ""}`, icon(locked ? "lock" : "unlock", 12), locked ? "Unlock" : "Lock", () => this.actions.setLocked(ids, !locked));
    return r;
  }
}
