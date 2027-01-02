import * as THREE from "three";
import type { Level, LevelObject } from "@sauce/format";
import { LevelView } from "./levelView";
import { icon } from "./icons";
import { btn, type NumField } from "./fields";
import { paramRow } from "./adjust";

/**
 * Tools with a live preview: a small panel of numbers, the wheel for the main one, and the result
 * drawn in the level as you change things. Nothing is changed until you press Enter / Add.
 */
export type Val = number | boolean | string;
export type Vals = Record<string, Val>;
export interface Param {
  key: string; label: string; title?: string;
  kind: "num" | "bool" | "sel" | "text";
  step?: number; min?: number; max?: number;
  options?: [string, string][];
  show?: (v: Vals) => boolean;
  /** Rarely needed: kept under "More options". */
  adv?: boolean;
  unit?: string;
}
export interface Result {
  objects: LevelObject[];
  /** Ids of level objects the result takes the place of. */
  replace?: Iterable<number>;
  /** The objects are whole copies of these (in this order), so grouped things stay grouped. */
  copiesOf?: number[];
  /** Put everything in a group with this name. */
  group?: string;
  /** Called when the result goes into the level. */
  keep?: () => void;
  info?: string;
  /** Extra lines and dots to draw (paths, measurements, the red cutter). */
  lines?: [THREE.Vector3, THREE.Vector3][];
  dots?: THREE.Vector3[];
  labels?: { at: THREE.Vector3; text: string; bad?: boolean }[];
}
export interface ToolSpec {
  id: string; title: string; help: string;
  params: Param[]; defaults: Vals;
  /** Numbers the wheel changes: plain, with Shift, with Alt. */
  wheel?: { plain?: [string, number]; shift?: [string, number]; alt?: [string, number] };
  compute(v: Vals): Result | null;
  /** History label and status text. */
  label: string;
  done?: (n: number) => string;
  apply?: string;
  lineColor?: number;
  /** Can't be adjusted after adding it. */
  once?: boolean;
  /** Show the preview in its own colors, not lit up. */
  plain?: boolean;
  /** Settings that start fresh every time. */
  forget?: string[];
  /** Read-only tools (measuring) have nothing to add. */
  readOnly?: boolean;
  buttons?: { text: string; title?: string; run: (v: Vals) => void }[];
  onClick?: (e: PointerEvent, v: Vals) => void;
  onMove?: (e: PointerEvent, v: Vals) => boolean;
  /** Drop the point that follows the mouse, so only what you clicked is added. */
  settle?: () => void;
  /** Backspace / Ctrl+Z inside the tool. Return false if there was nothing to take back. */
  back?: () => boolean;
}
export interface ToolHost {
  scene: THREE.Scene; viewport: HTMLElement;
  level: () => Level | null;
  toScreen: (v: THREE.Vector3) => THREE.Vector2;
  camera: THREE.Camera;
  suppress: (ids: Iterable<number>, on: boolean) => void;
  commit: (spec: ToolSpec, r: Result, v: Vals) => void;
  changed: () => void;
}

export class ToolPanel {
  private spec: ToolSpec | null = null;
  private v: Vals = {};
  private result: Result | null = null;
  private hidden: number[] = [];
  private el: HTMLDivElement | null = null;
  private readonly ghost = new LevelView();
  private lines = new THREE.LineSegments(new THREE.BufferGeometry(), new THREE.LineBasicMaterial({ color: 0x7ee787, depthTest: false, transparent: true }));
  private dots = new THREE.Points(new THREE.BufferGeometry(), new THREE.PointsMaterial({ color: 0xffe066, size: 8, sizeAttenuation: false, depthTest: false }));
  private tags: HTMLDivElement;
  private token = 0;

  constructor(private host: ToolHost) {
    this.lines.renderOrder = 1001; this.dots.renderOrder = 1002;
    this.lines.frustumCulled = this.dots.frustumCulled = false;
    this.lines.visible = this.dots.visible = false;
    host.scene.add(this.ghost.group, this.ghost.selectionGroup, this.lines, this.dots);
    this.tags = document.createElement("div"); this.tags.className = "toollabels";
    host.viewport.append(this.tags);
  }
  /** Changes when the preview does. */
  get version(): number { return this.ghost.version; }
  get active(): boolean { return !!this.spec; }
  get current(): ToolSpec | null { return this.spec; }
  get values(): Vals { return this.v; }
  get preview(): LevelObject[] { return this.result?.objects ?? []; }

  start(spec: ToolSpec, over: Vals = {}): void {
    this.cancel();
    this.spec = spec;
    let saved: Vals = {};
    try { saved = JSON.parse(localStorage.getItem(`sauce-tool-${spec.id}`) ?? "{}") as Vals; } catch {}
    this.v = { ...spec.defaults };
    for (const p of spec.params) if (!spec.forget?.includes(p.key) && typeof saved[p.key] === typeof spec.defaults[p.key]) this.v[p.key] = saved[p.key]!;
    Object.assign(this.v, over);
    this.more = spec.params.some((p) => p.adv && this.v[p.key] !== spec.defaults[p.key]); // never hide a changed value
    this.build();
    this.refresh();
    this.host.changed();
  }
  set(key: string, val: Val): void {
    if (!this.spec) return; // a box losing focus as the panel closes
    const p = this.spec?.params.find((x) => x.key === key);
    if (typeof val === "number" && p) val = Math.min(p.max ?? Infinity, Math.max(p.min ?? -Infinity, Math.round(val * 1e4) / 1e4));
    this.v[key] = val;
    this.sync(); this.refresh();
  }
  private more = false;
  private visible(): Param[] { return this.spec!.params.filter((p) => (this.more || !p.adv) && (!p.show || p.show(this.v))); }
  private shown(): string { return this.visible().map((p) => p.key).join(); }
  private built = "";
  /** Update the numbers in place; only rebuild when other fields should appear (a rebuild mid-click would swallow the click). */
  private sync(): void {
    if (!this.el || this.built !== this.shown()) { this.build(); return; }
    for (const x of this.el.querySelectorAll<HTMLInputElement | HTMLSelectElement>("[data-key]")) {
      const val = this.v[x.dataset.key!]!, box = x.closest<NumField>(".f");
      if (x instanceof HTMLInputElement && x.type === "checkbox") x.checked = !!val; else if (box?.sync) box.sync(val as number); else if (x.value !== String(val)) x.value = String(val);
    }
  }
  /** Recalculate and redraw the preview. */
  refresh(): void {
    const s = this.spec;
    if (!s) return;
    let r: Result | null = null;
    try { r = s.compute(this.v); } catch (e) { console.error(e); }
    this.result = r;
    const hide = r?.replace ? [...r.replace] : [];
    if (hide.length !== this.hidden.length || hide.some((x, i) => x !== this.hidden[i])) {
      this.host.suppress(this.hidden, false); this.hidden = hide; this.host.suppress(hide, true);
    }
    const objs = r?.objects ?? [];
    const lv = { ...(this.host.level() ?? {}), objects: objs } as Level;
    const mine = ++this.token;
    void this.ghost.rebuild(lv).then(() => { if (mine === this.token) if (this.spec?.plain) this.ghost.selectionGroup.clear(); else this.ghost.showSelection(lv, new Set(objs.map((_, i) => i)), 300); });
    this.lines.geometry.dispose(); this.lines.geometry = new THREE.BufferGeometry().setFromPoints((r?.lines ?? []).flat());
    (this.lines.material as THREE.LineBasicMaterial).color.set(s.lineColor ?? 0x7ee787);
    this.lines.visible = !!r?.lines?.length;
    this.dots.geometry.dispose(); this.dots.geometry = new THREE.BufferGeometry().setFromPoints(r?.dots ?? []);
    this.dots.visible = !!r?.dots?.length;
    this.tags.textContent = "";
    for (const l of r?.labels ?? []) { const d = document.createElement("div"); d.textContent = l.text; d.classList.toggle("bad", !!l.bad); this.tags.append(d); }
    this.place();
    const info = this.el?.querySelector(".tinfo");
    if (info) info.textContent = r?.info ?? (objs.length ? `${objs.length} block${objs.length === 1 ? "" : "s"}` : "");
    const ok = this.el?.querySelector<HTMLButtonElement>(".tapply");
    if (ok) ok.disabled = !objs.length && !hide.length;
  }
  /** Keep the labels over their spots as the camera moves (called every frame). */
  place(): void {
    const ls = this.result?.labels;
    if (!ls?.length) return;
    const r = this.host.viewport.getBoundingClientRect(), dir = this.host.camera.getWorldDirection(new THREE.Vector3());
    ls.forEach((l, i) => {
      const d = this.tags.children[i] as HTMLElement | undefined;
      if (!d) return;
      const s = this.host.toScreen(l.at);
      d.style.display = l.at.clone().sub(this.host.camera.position).dot(dir) > 0 ? "" : "none";
      d.style.transform = `translate(${s.x - r.left}px, ${s.y - r.top}px) translate(-50%, -140%)`;
    });
  }
  apply(): void {
    const s = this.spec;
    if (!s) return;
    if (s.settle) { s.settle(); this.refresh(); }
    const r = this.result;
    if (s.readOnly) { this.cancel(); return; }
    if (!r || (!r.objects.length && !r.replace)) return;
    const save: Vals = {};
    for (const p of s.params) save[p.key] = this.v[p.key]!;
    try { localStorage.setItem(`sauce-tool-${s.id}`, JSON.stringify(save)); } catch {}
    const v = { ...this.v };
    this.close();
    this.host.changed();
    this.host.commit(s, r, v);
  }
  cancel(): void { if (this.spec) { this.close(); this.host.changed(); } }

  private close(): void {
    this.spec = null; this.result = null; this.token++;
    this.host.suppress(this.hidden, false); this.hidden = [];
    this.el?.remove(); this.el = null;
    this.tags.textContent = "";
    this.lines.visible = this.dots.visible = false;
    void this.ghost.rebuild({ ...(this.host.level() ?? {}), objects: [] } as unknown as Level).then(() => { if (!this.spec) this.ghost.selectionGroup.clear(); });
    this.ghost.selectionGroup.clear();
  }

  /** The wheel over the level. Returns true when it was used. */
  wheel(e: WheelEvent): boolean {
    const w = this.spec?.wheel;
    if (!w || e.ctrlKey || e.metaKey) return false;
    const use = e.altKey && w.alt ? w.alt : e.shiftKey && w.shift ? w.shift : w.plain;
    const d = e.deltaY || e.deltaX; // Shift turns the wheel sideways on some systems
    if (!use || !d) return false;
    this.set(use[0], (this.v[use[0]] as number) + (d < 0 ? 1 : -1) * use[1]);
    return true;
  }
  /** Keys while a tool is open. Returns true when the key belongs to the tool. */
  key(e: KeyboardEvent): boolean {
    if (!this.spec) return false;
    if (e.key === "Escape") { this.cancel(); return true; }
    if (e.key === "Enter") { (document.activeElement as HTMLElement | null)?.blur?.(); this.apply(); return true; }
    if (this.spec.params.some((p) => p.key === "count") && /^[+=\-]$/.test(e.key) && !e.ctrlKey && !e.metaKey && !(e.target as HTMLElement).matches?.("input")) {
      this.set("count", (this.v.count as number) + (e.key === "-" ? -1 : 1)); return true;
    }
    if ((e.key === "Backspace" || ((e.ctrlKey || e.metaKey) && e.code === "KeyZ")) && !(e.target as HTMLElement).matches?.("input")) {
      if (this.spec.back?.()) this.refresh(); else if (e.key !== "Backspace") this.cancel();
      return true;
    }
    return false;
  }
  pointerDown(e: PointerEvent): void { const s = this.spec; if (s?.onClick) { s.onClick(e, this.v); if (this.spec === s) this.refresh(); } }
  private lastMove: PointerEvent | null = null;
  /** Ctrl went down or up: show what that changes without waiting for the mouse to move. */
  modifier(held: boolean): void { const m = this.lastMove; if (this.spec?.onMove && m) this.pointerMove({ clientX: m.clientX, clientY: m.clientY, ctrlKey: held, metaKey: false } as PointerEvent); }
  pointerMove(e: PointerEvent): void { this.lastMove = e; if (this.spec?.onMove?.(e, this.v)) this.refresh(); }

  private build(): void {
    const s = this.spec!;
    this.built = this.shown();
    const had = this.el?.contains(document.activeElement) ? (document.activeElement as HTMLElement).dataset.key : null;
    const el = document.createElement("div"); el.className = "oppanel toolpanel";
    el.append(Object.assign(document.createElement("div"), { className: "phead", innerHTML: `${icon("down", 13)}<span></span>` }), Object.assign(document.createElement("div"), { className: "ophelp", textContent: s.help }));
    el.querySelector(".phead span")!.textContent = s.title;
    for (const p of this.visible()) el.append(paramRow(p, this.v[p.key]!, (v) => this.set(p.key, v), true));
    if (s.params.some((p) => p.adv && (!p.show || p.show(this.v)))) {
      const b = btn(this.more ? "Fewer Options" : "More Options", () => { this.more = !this.more; this.build(); this.refresh(); }); b.className = "tmore"; b.insertAdjacentHTML("afterbegin", icon(this.more ? "up" : "down", 13));
      el.append(b);
    }
    const foot = document.createElement("div"); foot.className = "opfoot";
    foot.append(Object.assign(document.createElement("span"), { className: "tinfo" }));
    for (const b of s.buttons ?? []) foot.append(btn(b.text, () => { b.run(this.v); if (this.spec === s) { this.sync(); this.refresh(); } }, b.title));
    const row = document.createElement("div"); row.className = "oprow";
    row.append(btn(s.readOnly ? "Close" : "Cancel", () => this.cancel(), "Esc"));
    if (!s.readOnly) row.append(btn(s.apply ?? "Add", () => this.apply(), "Enter", "accent tapply"));
    el.append(foot, row);
    el.addEventListener("wheel", (e) => { if (this.wheel(e)) e.preventDefault(); }, { passive: false }); // the mouse is often here after picking a tool
    if (this.el) this.el.replaceWith(el); else { document.querySelector(".oppanel")?.remove(); this.host.viewport.append(el); }
    this.el = el;
    if (had) (el.querySelector(`[data-key="${had}"]`) as HTMLElement | null)?.focus();
  }
}
