/** The controls in the properties panels: collapsible sections, rows, number boxes, checkboxes, dropdowns. */
import { icon } from "./icons";
import { layout, saveLayout } from "./layout";
import { readNumber } from "./numbers";

const make = <K extends keyof HTMLElementTagNameMap>(tag: K, cls = "", text = ""): HTMLElementTagNameMap[K] => {
  const el = document.createElement(tag);
  if (cls) el.className = cls;
  if (text) el.textContent = text;
  return el;
};

/** A section you can fold away. It stays the way you left it. */
export function section(title: string, ...content: (Node | null)[]): HTMLElement {
  const s = make("section", "sect"), head = make("button", "shead"), fold = make("div", "fold"), body = make("div", "sbody2");
  head.type = "button";
  head.innerHTML = icon("right", 12);
  head.append(title);
  const sync = () => { const open = !layout.shut.includes(title); s.classList.toggle("open", open); head.setAttribute("aria-expanded", String(open)); };
  head.onclick = () => { layout.shut = layout.shut.includes(title) ? layout.shut.filter((t) => t !== title) : [...layout.shut, title]; saveLayout(); sync(); };
  body.append(...content.filter((c): c is Node => !!c));
  fold.append(body);
  s.append(head, fold);
  sync();
  return s;
}
export function line(label: string, ...controls: (Node | string)[]): HTMLElement {
  const r = make("div", "line"), c = make("div", "lc");
  c.append(...controls);
  r.append(make("span", "ll", label), c);
  return r;
}
export function buttonRow(...buttons: HTMLElement[]): HTMLElement { const g = make("div", "joined"); g.append(...buttons); return g; }
export function stack(...fields: HTMLElement[]): HTMLElement { const g = make("div", "stack"); g.append(...fields); return g; }
export function button(text: string, onClick: () => void, title = ""): HTMLButtonElement {
  const b = make("button", "", text);
  b.type = "button"; b.onclick = onClick;
  if (title) b.title = title;
  return b;
}
export function note(text: string, cls = "muted"): HTMLElement { return make("p", `note ${cls}`, text); }

export function checkbox(label: string, on: boolean, set: (v: boolean) => void): HTMLElement {
  const l = make("label", "check"), c = make("input");
  c.type = "checkbox"; c.checked = on;
  c.onchange = () => set(c.checked);
  l.append(c, label);
  return l;
}
export function dropdown(options: readonly (readonly [string, string])[], value: string, set: (v: string) => void, label = ""): HTMLSelectElement {
  const s = make("select");
  for (const [v, n] of options) s.add(new Option(n, v));
  s.value = value;
  if (label) s.setAttribute("aria-label", label);
  s.onchange = () => set(s.value);
  return s;
}

const show = (v: number) => String(Math.round(v * 1000) / 1000);
let dragging = false;
/** True while a number is being dragged, so the panel isn't redrawn under the mouse. */
export const isDraggingNumber = () => dragging;

export interface NumberOptions {
  /** Inside the box, on the left. */
  label?: string;
  /** For screen readers and the tooltip. */
  name: string;
  /** Null = the selected objects have different values. */
  value: number | null;
  set: (v: number) => void;
  min?: number;
  max?: number;
  /** How much one pixel of dragging changes it. */
  step?: number;
  /** Draw it as a bar from min to max. */
  bar?: boolean;
  /** Dragging can change things many times but should be one undo step: begin runs once, then set for every change, then end. */
  begin?: () => void;
  drag?: (v: number) => void;
  end?: () => void;
}

/** A number you can drag sideways (Shift for small steps) or click to type in. */
export function numberField(o: NumberOptions): HTMLElement {
  const box = make("div", "num" + (o.bar ? " bar" : "")), input = make("input");
  box.title = `${o.name}. Drag to change, or click to type.`;
  input.type = "text"; input.inputMode = "decimal"; input.spellcheck = false; input.autocomplete = "off";
  input.setAttribute("aria-label", o.name);
  let value = o.value;
  const lo = o.min ?? -Infinity, hi = o.max ?? Infinity;
  const fill = o.bar ? make("i") : null;
  const paint = () => {
    input.value = value === null ? "" : show(value);
    if (fill && value !== null) fill.style.width = `${((value - lo) / (hi - lo)) * 100}%`;
  };
  if (value === null) input.placeholder = "mixed";
  if (fill) box.append(fill);
  if (o.label) box.append(make("span", "", o.label));
  box.append(input);
  paint();

  input.addEventListener("change", () => {
    const v = readNumber(input.value);
    if (v === null || v < lo || v > hi) { paint(); return; }
    value = v; paint(); o.set(v);
  });
  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter") input.blur();
    else if (e.key === "Escape") { paint(); input.blur(); }
  });
  box.addEventListener("pointerdown", (e) => {
    if (e.button !== 0 || document.activeElement === input) return;
    e.preventDefault();
    const active = document.activeElement as HTMLElement | null;
    active?.blur();
    const from = value;
    let last = e.clientX, at = from ?? 0, moved = false;
    box.setPointerCapture(e.pointerId);
    const move = (m: PointerEvent) => {
      if (from === null) return;
      if (!moved) {
        if (Math.abs(m.clientX - e.clientX) < 3) return;
        moved = dragging = true; last = m.clientX;
        document.body.classList.add("scrubbing");
        o.begin?.();
        return;
      }
      const per = o.bar ? (hi - lo) / box.clientWidth : o.step ?? 0.05;
      at = Math.max(lo, Math.min(hi, at + (m.clientX - last) * per * (m.shiftKey ? 0.1 : 1)));
      last = m.clientX;
      const next = o.bar && o.step ? Math.round(at / o.step) * o.step : Math.round(at * 1000) / 1000;
      if (next === value) return;
      value = next; paint();
      (o.drag ?? o.set)(next);
    };
    const stop = () => {
      box.removeEventListener("pointermove", move); box.removeEventListener("pointerup", stop); box.removeEventListener("pointercancel", stop);
      dragging = false;
      document.body.classList.remove("scrubbing");
      if (moved) o.end?.(); else { input.focus(); input.select(); }
    };
    box.addEventListener("pointermove", move); box.addEventListener("pointerup", stop); box.addEventListener("pointercancel", stop);
  });
  return box;
}
