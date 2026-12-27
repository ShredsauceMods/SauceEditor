/** Menus, dropdowns and popovers, and the action bar under the viewport. */
import { icon } from "./icons";

export interface Action {
  label: string;
  keys?: string;
  run?: () => void;
  title?: string;
  primary?: boolean;
  on?: boolean;
  sub?: Items;
}
export type Items = (Action | "-")[];
type Side = "below" | "above" | "right";
interface Box { left: number; top: number; right: number; bottom: number }

const EDGE = 8; // menus keep this far from the window's edges

/** Puts a menu next to its anchor, on the other side when there's no room, and never outside the window. */
function place(el: HTMLElement, a: Box, side: Side): void {
  const W = window.innerWidth, H = window.innerHeight;
  el.style.maxHeight = `${H - EDGE * 2}px`;
  const w = el.offsetWidth;
  let h = el.offsetHeight, left: number, top: number;
  if (side === "right") {
    left = a.right + 2 + w <= W - EDGE ? a.right + 2 : a.left - w - 2;
    top = a.top - 5;
  } else {
    const above = a.top - EDGE - 4, below = H - a.bottom - EDGE - 4;
    const up = side === "above" ? h <= above || above >= below : h > below && above > below;
    h = Math.min(h, up ? above : below);
    el.style.maxHeight = `${Math.max(h, 80)}px`;
    left = a.left + w <= W - EDGE ? a.left : a.right - w;
    top = up ? a.top - h - 4 : a.bottom + 4;
  }
  el.style.left = `${Math.max(EDGE, Math.min(left, W - w - EDGE))}px`;
  el.style.top = `${Math.max(EDGE, Math.min(top, H - h - EDGE))}px`;
}

// ---------- menus ----------
/** Open menus, outermost first: a submenu stays next to the item it came from. */
const open: { el: HTMLElement; from: HTMLElement | null }[] = [];
let justClosed: HTMLElement | null = null; // its own button was pressed again: that press only closes it

function closeFrom(depth: number): void {
  for (const m of open.splice(depth)) { m.el.remove(); m.from?.classList.remove("open"); }
}
export function closeMenu(): void { closeFrom(0); }

function show(items: Items, anchor: Box, side: Side, from: HTMLElement | null, depth: number): HTMLElement {
  closeFrom(depth);
  const m = document.createElement("div");
  m.className = "ctxmenu";
  m.setAttribute("role", "menu");
  const checks = items.some((it) => it !== "-" && it.on !== undefined);
  for (const it of items) {
    if (it === "-") { m.append(document.createElement("hr")); continue; }
    const b = document.createElement("button");
    b.type = "button";
    b.setAttribute("role", "menuitem");
    b.innerHTML = `${checks ? `<i>${it.on ? icon("check", 14) : ""}</i>` : ""}<span>${it.label}</span><span class="kb">${it.keys ?? ""}</span>${it.sub ? icon("right", 14) : ""}`;
    if (it.title) b.title = it.title;
    const openSub = () => { if (open[depth + 1]?.from !== b) show(it.sub!, b.getBoundingClientRect(), "right", b, depth + 1); };
    b.addEventListener("pointerenter", () => { if (it.sub) openSub(); else closeFrom(depth + 1); });
    b.onclick = (e) => {
      e.stopPropagation();
      if (it.sub) { openSub(); return; }
      closeMenu();
      it.run?.();
    };
    m.append(b);
  }
  document.body.append(m);
  open.push({ el: m, from });
  from?.classList.add("open");
  place(m, anchor, side);
  return m;
}

/** A menu at a point (right-click, keyboard). */
export function openMenu(x: number, y: number, items: Items): void {
  show(items, { left: x, top: y, right: x, bottom: y }, "below", null, 0);
}
// With a menu bar's menu open, moving to the next name in that bar opens its menu.
document.addEventListener("pointerover", (e) => {
  const from = open[0]?.from, to = e.target instanceof Element ? e.target.closest<HTMLElement>(".menubar > button") : null;
  if (from && to && to !== from && from.parentElement?.classList.contains("menubar")) to.click();
});

/** A menu that belongs to a button. Pressing the button again closes it. */
export function openMenuFor(button: HTMLElement, items: Items, side: Side = "below"): void {
  if (justClosed === button) { justClosed = null; return; }
  show(items, button.getBoundingClientRect(), side, button, 0);
}

// ---------- dropdowns ----------
// Every <select> opens our menu instead of the system's, so they all look alike and stay next to their box.
function openSelect(s: HTMLSelectElement): void {
  if (justClosed === s) { justClosed = null; return; }
  const items = [...s.options].map((o): Action => ({
    label: o.text, on: o.selected,
    run: () => { s.blur(); if (s.value !== o.value) { s.value = o.value; s.dispatchEvent(new Event("change", { bubbles: true })); } },
  }));
  const m = show(items, s.getBoundingClientRect(), "below", s, 0);
  m.style.minWidth = `${s.getBoundingClientRect().width}px`;
  place(m, s.getBoundingClientRect(), "below");
}
const selectAt = (e: Event) => (e.target instanceof Element ? e.target.closest<HTMLSelectElement>("select:not(:disabled)") : null);
document.addEventListener("mousedown", (e) => {
  const s = selectAt(e);
  if (!s || e.button !== 0) return;
  e.preventDefault();
  s.focus();
  openSelect(s);
}, true);

// ---------- popovers ----------
let popover: { el: HTMLElement; from: HTMLElement } | null = null;
export function closePopover(): void {
  if (!popover) return;
  popover.el.hidden = true;
  popover.from.classList.remove("open");
  popover = null;
}
/** Shows a panel of controls under its button. */
export function openPopover(button: HTMLElement, panel: HTMLElement): void {
  if (justClosed === button) { justClosed = null; return; }
  closePopover();
  panel.hidden = false;
  popover = { el: panel, from: button };
  button.classList.add("open");
  place(panel, button.getBoundingClientRect(), "below");
}

window.addEventListener("pointerdown", (e) => {
  const t = e.target as Node;
  justClosed = null;
  const inMenu = open.some((m) => m.el.contains(t));
  if (open.length && !inMenu) { const from = open[0]!.from; closeMenu(); if (from?.contains(t)) justClosed = from; }
  if (popover && !inMenu && !popover.el.contains(t)) { const { from } = popover; closePopover(); if (from.contains(t)) justClosed = from; }
}, true);
window.addEventListener("resize", () => { closeMenu(); closePopover(); });
window.addEventListener("blur", closeMenu);
window.addEventListener("keydown", (e) => {
  if (!open.length) {
    const s = selectAt(e);
    if (s && ["Enter", " ", "ArrowDown", "ArrowUp"].includes(e.key)) { e.preventDefault(); e.stopImmediatePropagation(); openSelect(s); focusItem(1); }
    else if (e.key === "Escape" && popover) { closePopover(); e.stopImmediatePropagation(); }
    return;
  }
  // an open menu owns the keyboard
  e.stopImmediatePropagation();
  const active = document.activeElement as HTMLElement | null;
  if (e.key === "Escape" || e.key === "Tab") { e.preventDefault(); closeMenu(); }
  else if (e.key === "ArrowDown") { e.preventDefault(); focusItem(1); }
  else if (e.key === "ArrowUp") { e.preventDefault(); focusItem(-1); }
  else if (e.key === "ArrowRight" && open.at(-1)!.el.contains(active)) { const n = open.length; active!.click(); if (open.length > n) focusItem(1); }
  else if (e.key === "ArrowLeft" && open.length > 1) { const from = open.at(-1)!.from; closeFrom(open.length - 1); from?.focus(); }
}, true);
function focusItem(step: 1 | -1): void {
  const items = [...open.at(-1)!.el.querySelectorAll<HTMLElement>("button")];
  const i = items.indexOf(document.activeElement as HTMLElement);
  items[i < 0 ? (step > 0 ? 0 : items.length - 1) : (i + step + items.length) % items.length]?.focus();
}

// ---------- action bar ----------
const kbd = (k: string) => k.split(" / ").map((x) => `<kbd>${x}</kbd>`).join(" ");

export function renderActionBar(el: HTMLElement, actions: Items, note = ""): void {
  el.textContent = "";
  if (note) { const n = document.createElement("span"); n.className = "abnote"; n.textContent = note; el.append(n); }
  for (const a of actions) {
    if (a === "-") { const sep = document.createElement("span"); sep.className = "absep"; el.append(sep); continue; }
    const b = document.createElement("button");
    b.className = "abtn" + (a.primary ? " primary" : "") + (a.on ? " on" : "");
    b.innerHTML = `<span>${a.label}</span>${a.sub ? icon("up", 12) : ""}${a.keys ? kbd(a.keys) : ""}`;
    if (a.title) b.title = a.title;
    b.onclick = (e) => { e.stopPropagation(); if (a.sub) openMenuFor(b, a.sub, "above"); else a.run?.(); };
    el.append(b);
  }
  el.style.display = el.childElementCount ? "flex" : "none";
}
