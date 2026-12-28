import { icon } from "./icons";
/** Form pieces in the panels: number boxes you can drag, slider bars, dropdowns, rows and folding panels. */

const round = (v: number) => Math.round(v * 1000) / 1000;

/** What a number box holds: a plain number, or a change to the old one (+=2, -=2, *2, /2, 12+3). Units are ignored. */
export function parseEntry(t: string): ((old: number) => number) | null {
  const s = t.replace(/(m|°|%)\s*$/i, "").replace(/\s/g, "").replace(/,/g, "."), N = "(-?\\d*\\.?\\d+(?:e-?\\d+)?)";
  let m = s.match(new RegExp(`^(\\+=|-=|\\*=?|/=?|\\+)${N}$`, "i"));
  if (m) { const v = Number(m[2]), op = m[1]![0]!; if (op === "/" && !v) return null; return (o) => (op === "+" ? o + v : op === "-" ? o - v : op === "*" ? o * v : o / v); }
  m = s.match(new RegExp(`^${N}(?:([-+*/])${N})?$`, "i"));
  if (!m) return null;
  const a = Number(m[1]), b = Number(m[3] ?? 0), v = !m[2] ? a : m[2] === "+" ? a + b : m[2] === "-" ? a - b : m[2] === "*" ? a * b : a / b;
  return Number.isFinite(v) ? () => v : null;
}

export interface NumOpts {
  /** null = the selected objects differ. */
  value: number | null;
  unit?: string;
  /** Change per arrow key press. */
  step?: number;
  /** Change per pixel when dragging the box sideways. */
  drag?: number;
  min?: number; max?: number;
  /** Fill the box like a slider between min and max. */
  bar?: boolean;
  whole?: boolean;
  cls?: string; key?: string;
  /** A finished entry: typed, or an arrow key. */
  set: (f: (old: number) => number, now: number | null) => void;
  /** While dragging: the change since the drag began. Without it, `set` is called as you go. */
  scrub?: (f: (old: number) => number) => void;
  scrubEnd?: () => void;
  /** Follow along while a plain number is being typed. */
  live?: boolean;
  /** The box lost the keyboard. */
  left?: () => void;
}
export interface NumField extends HTMLSpanElement { sync(v: number | null): void; input: HTMLInputElement }

/** True while a number box is being dragged (panels must not be rebuilt under the mouse). */
export let scrubbing = false;
/** True from pressing a number box until letting go. */
export let pressing = false;

export function numField(o: NumOpts): NumField {
  const box = document.createElement("span") as NumField; box.className = `f${o.bar ? " bar" : ""}${o.cls ? ` ${o.cls}` : ""}`;
  const el = document.createElement("input"); box.input = el;
  el.type = "text"; el.inputMode = "decimal"; el.spellcheck = false; el.autocomplete = "off";
  if (o.key) el.dataset.key = o.key;
  let value = o.value, last = "";
  const fit = (v: number) => { v = Math.min(o.max ?? Infinity, Math.max(o.min ?? -Infinity, v)); return o.whole ? Math.round(v) : v; };
  const text = () => (value === null ? "" : String(round(value)));
  const show = () => {
    el.placeholder = value === null ? "Mixed" : "";
    el.value = document.activeElement === el ? text() : value === null ? "" : `${text()}${o.unit ? (o.unit === "°" || o.unit === "%" ? o.unit : ` ${o.unit}`) : ""}`;
    last = el.value;
    if (o.bar && value !== null) box.style.setProperty("--fill", `${Math.max(0, Math.min(100, ((value - o.min!) / (o.max! - o.min!)) * 100))}%`);
  };
  box.sync = (v) => { value = v; if (document.activeElement !== el && !scrubbing) show(); };
  const use = () => {
    if (el.value === last) return;
    const f = parseEntry(el.value);
    if (!f) { show(); return; }
    const g = (old: number) => fit(f(old));
    if (value !== null) value = g(value);
    last = el.value;
    o.set(g, value); show();
  };
  el.addEventListener("change", use);
  el.addEventListener("focus", () => { if (value !== null) { el.value = last = text(); } el.select(); });
  el.addEventListener("blur", () => { use(); show(); o.left?.(); });
  el.addEventListener("keydown", (e) => {
    if (e.key === "Enter") { use(); el.blur(); }
    else if (e.key === "Escape") { el.value = last; el.blur(); e.stopPropagation(); }
    else if (e.key === "ArrowUp" || e.key === "ArrowDown") {
      e.preventDefault(); const d = (e.key === "ArrowUp" ? 1 : -1) * (o.step ?? 1) * (e.shiftKey && !o.whole ? 0.1 : 1);
      el.value = value === null ? `+=${d}` : String(round(value + d)); use(); el.select();
    }
  });
  if (o.live) el.addEventListener("input", () => { const f = parseEntry(el.value); if (f && value !== null && !/^[-+*/]?=?$/.test(el.value)) { const v = fit(f(value)); if (/^-?[\d.,\s]+$/.test(el.value)) o.set(() => v, v); } });
  // drag sideways to change it, click to type
  el.addEventListener("mousedown", (e) => { if (e.button === 0 && document.activeElement !== el) e.preventDefault(); }); // focus comes on release, once it's clear this isn't a drag
  el.addEventListener("pointerdown", (e) => {
    if (e.button !== 0 || document.activeElement === el) return;
    e.preventDefault(); pressing = true;
    const x0 = e.clientX, v0 = value; let on = false, d = 0;
    const move = (m: PointerEvent) => {
      const dx = m.clientX - x0;
      if (!on && Math.abs(dx) < 4) return;
      if (!on) { on = scrubbing = true; (document.activeElement as HTMLElement | null)?.blur?.(); document.body.classList.add("scrubbing"); }
      if (o.bar) {
        const r = box.getBoundingClientRect(), t = Math.min(1, Math.max(0, (m.clientX - r.left) / r.width));
        value = fit(round(o.min! + t * (o.max! - o.min!))); o.set(() => value!, value); show(); return;
      }
      const per = (o.drag ?? (o.step ?? 1) / 10) * (m.shiftKey ? 0.1 : 1);
      d = o.whole ? Math.round(dx * per) : round(dx * per);
      if (v0 !== null) value = fit(v0 + d);
      show();
      if (o.scrub) o.scrub((old) => fit(round(old + d))); else if (v0 !== null) { const v = value!; o.set(() => v, v); }
    };
    const up = () => {
      window.removeEventListener("pointermove", move); window.removeEventListener("pointerup", up); window.removeEventListener("pointercancel", up);
      document.body.classList.remove("scrubbing"); pressing = false;
      if (!on) { el.focus(); return; }
      scrubbing = false; o.scrubEnd?.();
    };
    window.addEventListener("pointermove", move); window.addEventListener("pointerup", up); window.addEventListener("pointercancel", up);
  });
  box.append(el); show();
  return box;
}

export function selectField(options: [string, string][], value: string, set: (v: string) => void, key?: string): HTMLSelectElement {
  const s = document.createElement("select"); s.className = "w";
  for (const [v, n] of options) s.add(new Option(n, v));
  s.value = value; if (key) s.dataset.key = key;
  s.onchange = () => { set(s.value); s.blur(); };
  return s;
}
export function checkField(label: string, value: boolean, set: (v: boolean) => void, key?: string): HTMLLabelElement {
  const l = document.createElement("label"); l.className = "ck";
  const c = document.createElement("input"); c.type = "checkbox"; c.checked = value; if (key) c.dataset.key = key;
  c.onchange = () => { set(c.checked); c.blur(); };
  l.append(c, Object.assign(document.createElement("span"), { textContent: label }));
  return l;
}
export function textField(value: string, set: (v: string) => void, key?: string): HTMLSpanElement {
  const b = document.createElement("span"); b.className = "f txt";
  const x = document.createElement("input"); x.type = "text"; x.value = value; x.spellcheck = false; if (key) x.dataset.key = key;
  x.onchange = () => set(x.value); x.onkeydown = (e) => { if (e.key === "Enter") x.blur(); };
  b.append(x); return b;
}
export function btn(text: string, run: () => void, title = "", cls = ""): HTMLButtonElement {
  const b = document.createElement("button"); b.type = "button"; b.textContent = text; b.onclick = run; b.className = `b ${cls}`.trim();
  if (title) b.title = title;
  return b;
}
/** Label on the left, field on the right. */
export function frow(label: string, field: HTMLElement, title = ""): HTMLDivElement {
  const r = document.createElement("div"); r.className = "frow"; if (title) r.title = title;
  r.append(Object.assign(document.createElement("label"), { textContent: label }), field);
  return r;
}
/** Rows that belong together (X, Y, Z). */
export function fgroup(...rows: HTMLElement[]): HTMLDivElement { const g = document.createElement("div"); g.className = "fgroup"; g.append(...rows); return g; }

const PANELS = "sauce-panels";
const folded = (() => { try { return JSON.parse(localStorage.getItem(PANELS) ?? "{}") as Record<string, boolean>; } catch { return {}; } })();
/** A folding panel. Remembers whether it's open. */
export function panel(id: string, title: string, open: boolean, ...kids: (HTMLElement | null)[]): HTMLElement {
  const s = document.createElement("section"); s.className = "panel"; s.dataset.panel = id;
  const isOpen = folded[id] ?? open;
  const h = document.createElement("button"); h.type = "button"; h.className = "phead"; h.innerHTML = `${icon("down", 13)}<span></span>`; h.lastElementChild!.textContent = title;
  h.setAttribute("aria-expanded", String(isOpen));
  const body = document.createElement("div"); body.className = "pbody"; body.append(...kids.filter((k): k is HTMLElement => !!k));
  s.classList.toggle("shut", !isOpen);
  h.onclick = () => { const o = s.classList.toggle("shut"); folded[id] = !o; h.setAttribute("aria-expanded", String(!o)); try { localStorage.setItem(PANELS, JSON.stringify(folded)); } catch {} };
  s.append(h, body);
  return s;
}
