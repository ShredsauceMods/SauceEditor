import { icon } from "./icons";
import { btn, checkField, frow, numField, scrubbing, selectField, textField } from "./fields";
import type { Param, Vals, Val } from "./toolPanel";

/** One row of a tool's settings, wired to a value. */
export function paramRow(p: Param, value: Val, set: (v: Val) => void, live = false): HTMLElement {
  if (p.kind === "bool") { const c = checkField(p.label, !!value, set, p.key); if (p.title) c.title = p.title; return frow("", c); }
  if (p.kind === "sel") return frow(p.label, selectField(p.options!, String(value), set, p.key), p.title);
  if (p.kind === "text") return frow(p.label, textField(String(value), set, p.key), p.title);
  const unit = p.unit ?? (/\((°|%)\)$/.exec(p.label)?.[1] ?? "");
  return frow(p.label.replace(/ \((°|%)\)$/, ""), numField({ value: value as number, unit, step: p.step ?? 1, min: p.min, max: p.max, whole: p.step === 1 && !unit, key: p.key, live, set: (_f, now) => { if (now !== null) set(Math.round(now * 1e4) / 1e4); } }), p.title);
}

/** Something just done that can still be changed. */
export interface LastOp {
  title: string;
  params: Param[];
  values: Vals;
  /** Take it back and do it again with these values. Return false if that's no longer possible. */
  redo: (v: Vals) => boolean;
  /** Where the editor's history stood right after it: any other change ends the chance to adjust. */
  stamp: () => unknown;
}

/** Bottom-left panel: change what you just did, without undoing it yourself. */
export class AdjustPanel {
  private op: LastOp | null = null;
  private at: unknown = null;
  private el: HTMLElement | null = null;
  private shut = localStorage.getItem("sauce-adjust-shut") === "1";
  private more = false;
  busy = false;
  constructor(private host: HTMLElement) {}
  get current(): LastOp | null { return this.op; }

  show(op: LastOp): void { this.op = op; this.at = op.stamp(); this.more = false; this.draw(); }
  hide(): void { this.op = null; this.el?.remove(); this.el = null; }
  /** Call after anything that may have changed the level or the selection. */
  check(): void { if (this.op && !this.busy && this.op.stamp() !== this.at) this.hide(); }

  /** Change one value and redo (also used by automated checks). */
  set(key: string, v: Val): void {
    const op = this.op;
    if (!op) return;
    const p = op.params.find((x) => x.key === key);
    if (typeof v === "number" && p) v = Math.min(p.max ?? Infinity, Math.max(p.min ?? -Infinity, v));
    const before = this.shown();
    op.values = { ...op.values, [key]: v };
    this.busy = true;
    let ok = false;
    try { ok = op.redo(op.values); } finally { this.busy = false; }
    if (!ok) { this.hide(); return; }
    this.at = op.stamp();
    if (!scrubbing && this.shown() !== before) this.draw();
  }
  private list(): Param[] { return this.op!.params.filter((p) => (this.more || !p.adv) && (!p.show || p.show(this.op!.values))); }
  private shown(): string { return this.list().map((p) => p.key).join(); }
  private draw(): void {
    const op = this.op!;
    const el = document.createElement("section"); el.className = `oppanel adjust${this.shut ? " shut" : ""}`;
    const h = document.createElement("button"); h.className = "phead"; h.innerHTML = `${icon("down", 13)}<span></span>`; h.lastElementChild!.textContent = op.title;
    h.onclick = () => { this.shut = el.classList.toggle("shut"); try { localStorage.setItem("sauce-adjust-shut", this.shut ? "1" : ""); } catch {} };
    el.append(h);
    for (const p of this.list()) el.append(paramRow(p, op.values[p.key]!, (v) => this.set(p.key, v)));
    if (op.params.some((p) => p.adv)) { const b = btn(this.more ? "Fewer Options" : "More Options", () => { this.more = !this.more; this.draw(); }); b.className = "tmore"; el.append(b); }
    if (this.el) this.el.replaceWith(el); else this.host.append(el);
    this.el = el;
  }
}
