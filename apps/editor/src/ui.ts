import { icon, type IconName } from "./icons";
/** Small UI pieces: menus, the command search, the button row under the viewport and tooltips. */

export interface Action {
  label: string;
  keys?: string;
  run?: () => void;
  title?: string;
  primary?: boolean;
  /** Ticked (a setting that is on, or the chosen one of several). */
  on?: boolean;
  disabled?: boolean;
  sub?: (Action | "-")[];
  icon?: IconName;
  /** Picture instead of an icon (object thumbnails). */
  img?: string | null;
  /** Other words people search for. */
  words?: string;
}
export type Items = (Action | "-")[];

export function renderActionBar(el: HTMLElement, actions: Items): void {
  el.textContent = "";
  for (const a of actions) {
    if (a === "-") continue;
    const b = document.createElement("button");
    b.className = "abtn" + (a.primary ? " primary" : "") + (a.on ? " on" : "");
    b.append(Object.assign(document.createElement("span"), { textContent: a.label }));
    tip(b, a.title ?? "", a.keys);
    b.onclick = (e) => { e.stopPropagation(); a.run?.(); };
    el.append(b);
  }
  el.style.display = el.childElementCount ? "flex" : "none";
}

// ---------- menus ----------
let stack: { el: HTMLDivElement; items: Action[]; from?: HTMLElement }[] = [];
let barOwner: HTMLElement | null = null;
/** The menu-bar button whose menu is open. */
export const openBar = (): HTMLElement | null => (stack.length ? barOwner : null);
export function closeMenu(): void { cut(0); }
function cut(depth: number): void {
  while (stack.length > depth) { const m = stack.pop()!; m.el.remove(); m.from?.classList.remove("on"); }
  if (!stack.length) { barOwner?.classList.remove("on"); barOwner = null; }
}
export interface MenuOpts { title?: string; above?: boolean; owner?: HTMLElement; /** Start typing to look through everything in the menu. */ typeToFind?: boolean }

/** Show a menu at (x, y). Submenus open beside it. */
export function openMenu(x: number, y: number, items: Items, opts: MenuOpts | boolean = {}): void {
  closeMenu();
  const o: MenuOpts = typeof opts === "boolean" ? { above: opts } : opts;
  barOwner = o.owner ?? null; barOwner?.classList.add("on");
  layer(x, y, items, o);
  if (o.typeToFind) finder = items; else finder = null;
}
let finder: Items | null = null;
function layer(x: number, y: number, items: Items, o: MenuOpts, from?: HTMLElement): void {
  const m = document.createElement("div");
  m.className = "ctxmenu"; m.setAttribute("role", "menu");
  if (o.title) m.append(Object.assign(document.createElement("div"), { className: "mtitle", textContent: o.title }));
  const list = items.filter((it): it is Action => it !== "-");
  const icons = list.some((it) => it.icon || it.on !== undefined || it.img);
  const depth = stack.length;
  for (const it of items) {
    if (it === "-") { m.append(document.createElement("hr")); continue; }
    const b = document.createElement("button");
    b.setAttribute("role", "menuitem");
    const lead = it.on !== undefined ? (it.on ? icon("check", 14) : "") : it.img ? `<img src="${it.img}" alt="">` : it.icon ? icon(it.icon, 14) : "";
    b.innerHTML = `${icons ? `<i>${lead}</i>` : ""}<span class="ml"></span><span class="kb">${it.keys ?? ""}</span>${it.sub ? icon("right", 13) : ""}`;
    b.querySelector(".ml")!.textContent = it.label;
    if (it.title) b.title = it.title;
    b.disabled = !!it.disabled || (!!it.sub && !it.sub.length);
    const sub = () => {
      if (!it.sub?.length || stack[depth + 1]?.from === b) return;
      cut(depth + 1);
      const r = b.getBoundingClientRect();
      b.classList.add("on");
      layer(r.right - 2, r.top - 5, it.sub, {}, b);
    };
    b.onpointerenter = () => { if (it.sub) sub(); else cut(depth + 1); b.focus({ preventScroll: true }); };
    b.onclick = (e) => {
      e.stopPropagation();
      if (it.sub) { sub(); return; }
      closeMenu();
      it.run?.();
    };
    m.append(b);
  }
  document.body.append(m);
  const r = m.getBoundingClientRect(), W = window.innerWidth, H = window.innerHeight;
  let left = x;
  if (left + r.width > W - 6) left = from ? from.getBoundingClientRect().left - r.width + 2 : W - r.width - 6;
  const top = o.above ? Math.max(6, y - r.height - 6) : Math.min(y, H - r.height - 6);
  m.style.left = `${Math.max(6, left)}px`;
  m.style.top = `${Math.max(6, top)}px`;
  stack.push({ el: m, items: list, from });
}
window.addEventListener("pointerdown", (e) => {
  if (!stack.length || stack.some((m) => m.el.contains(e.target as Node)) || barOwner?.contains(e.target as Node)) return;
  closeMenu();
}, true);
window.addEventListener("keydown", (e) => {
  if (!stack.length) return;
  const cur = document.activeElement as HTMLElement | null;
  const depth = Math.max(0, stack.findIndex((m) => m.el.contains(cur)));
  const at = stack[depth]!, btns = [...at.el.querySelectorAll<HTMLButtonElement>("button:not(:disabled)")], i = btns.indexOf(cur as HTMLButtonElement);
  const go = (b?: HTMLButtonElement) => b?.focus();
  const eat = () => { e.preventDefault(); e.stopImmediatePropagation(); };
  if (e.key === "Escape") { eat(); closeMenu(); }
  else if (e.key === "ArrowDown") { eat(); go(btns[(i + 1) % btns.length]); }
  else if (e.key === "ArrowUp") { eat(); go(btns[(i - 1 + btns.length) % btns.length]); }
  else if (e.key === "ArrowRight" && i >= 0) { eat(); if (btns[i]!.querySelector(".lucide:last-child") && !stack[depth + 1]) btns[i]!.click(); go(stack[depth + 1]?.el.querySelector("button") as HTMLButtonElement); }
  else if (e.key === "ArrowLeft" && depth > 0) { eat(); const f = at.from; cut(depth); f?.focus(); }
  else if (e.key === "Enter" || e.key === " ") { if (i >= 0) { eat(); btns[i]!.click(); } else if (e.key === " ") { eat(); closeMenu(); } }
  else if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
    eat();
    if (finder && /\S/.test(e.key)) { const r = stack[0]!.el.getBoundingClientRect(), all = flatten(finder); closeMenu(); openSearch(all, { x: r.left, y: r.top, start: e.key }); }
  } else if (!["Shift", "Control", "Alt", "Meta"].includes(e.key)) closeMenu();
}, true);
window.addEventListener("blur", closeMenu);

/** Turns buttons into a menu bar: click to open, slide along to switch. */
export function menuBar(btns: [HTMLElement, () => Items][]): void {
  for (const [b, items] of btns) {
    const show = () => { const r = b.getBoundingClientRect(); openMenu(r.left, r.bottom + 2, items(), { owner: b }); };
    b.onclick = () => { if (openBar() === b) closeMenu(); else show(); };
    b.onpointerenter = () => { const o = openBar(); if (o && o !== b && btns.some(([x]) => x === o)) show(); };
  }
}

// ---------- search ----------
export interface Found extends Action { path: string }
/** Every command inside a menu, with the menu names that lead to it. */
export function flatten(items: Items, path = ""): Found[] {
  return items.flatMap((it) => {
    if (it === "-" || it.disabled) return [];
    if (it.sub) return flatten(it.sub, path ? `${path} › ${it.label}` : it.label);
    return it.run ? [{ ...it, path }] : [];
  });
}
let searchEl: HTMLDivElement | null = null;
export const searchOpen = () => !!searchEl;
export function closeSearch(): void { searchEl?.remove(); searchEl = null; }
export function openSearch(all: Found[], o: { x: number; y: number; start?: string }): void {
  closeMenu(); closeSearch();
  const box = document.createElement("div"); box.className = "cmdsearch";
  box.innerHTML = `<label>${icon("search", 14)}<input spellcheck="false" autocomplete="off" aria-label="Search" placeholder="Search"></label><div class="cmdlist"></div>`;
  const inp = box.querySelector("input")!, list = box.querySelector<HTMLDivElement>(".cmdlist")!;
  let shown: Found[] = [], at = 0;
  const run = (f?: Found) => { if (!f) return; closeSearch(); f.run?.(); };
  const draw = () => {
    const words = inp.value.trim().toLowerCase().replace(/×/g, "x").split(/\s+/).filter(Boolean);
    const score = (f: Found) => {
      const l = f.label.toLowerCase(), hay = `${l} ${f.path.toLowerCase()} ${f.words ?? ""}`;
      if (!words.every((w) => hay.includes(w))) return -1;
      const q = words.join(" ");
      return (l === q ? 8 : l.startsWith(q) ? 5 : 0) + (words.every((w) => l.includes(w)) ? 3 : 0) + (words.some((w) => l.split(/\s+/).some((x) => x.startsWith(w))) ? 1 : 0);
    };
    shown = (words.length ? all.map((f) => [score(f), f] as const).filter((x) => x[0] >= 0).sort((a, b) => b[0] - a[0]).map((x) => x[1]) : all).slice(0, 12);
    at = 0;
    list.textContent = "";
    if (!shown.length) list.append(Object.assign(document.createElement("div"), { className: "muted pad", textContent: "Nothing found" }));
    shown.forEach((f, i) => {
      const b = document.createElement("button"); b.classList.toggle("on", !i);
      b.innerHTML = `<i>${f.img ? `<img src="${f.img}" alt="">` : icon(f.icon ?? (f.on ? "check" : "dot"), 14)}</i><span class="ml"></span><span class="path"></span><span class="kb">${f.keys ?? ""}</span>`;
      b.querySelector(".ml")!.textContent = f.label; b.querySelector(".path")!.textContent = f.path;
      b.onpointermove = () => mark(i); b.onclick = () => run(f);
      list.append(b);
    });
  };
  const mark = (i: number) => { at = (i + shown.length) % Math.max(1, shown.length); [...list.children].forEach((c, k) => c.classList.toggle("on", k === at)); };
  inp.oninput = draw;
  inp.onkeydown = (e) => {
    e.stopPropagation();
    if (e.key === "ArrowDown" || e.key === "ArrowUp") { e.preventDefault(); mark(at + (e.key === "ArrowDown" ? 1 : -1)); }
    else if (e.key === "Enter") { e.preventDefault(); run(shown[at]); }
    else if (e.key === "Escape" || e.key === "F3") { e.preventDefault(); closeSearch(); }
  };
  document.body.append(box); searchEl = box;
  inp.value = o.start ?? ""; draw();
  const r = box.getBoundingClientRect();
  box.style.left = `${Math.max(6, Math.min(o.x, window.innerWidth - r.width - 6))}px`; box.style.top = `${Math.max(6, Math.min(o.y, window.innerHeight - 360))}px`;
  inp.focus(); inp.setSelectionRange(inp.value.length, inp.value.length);
}
window.addEventListener("pointerdown", (e) => { if (searchEl && !searchEl.contains(e.target as Node)) closeSearch(); }, true);

// ---------- popovers (small panels of settings under a button) ----------
let pop: { el: HTMLDivElement; owner: HTMLElement } | null = null;
export function closePopover(): void { pop?.el.remove(); pop?.owner.classList.remove("open"); pop = null; }
export function togglePopover(owner: HTMLElement, fill: (el: HTMLDivElement, redraw: () => void) => void): void {
  if (pop?.owner === owner) { closePopover(); return; }
  closePopover(); closeMenu();
  const el = document.createElement("div"); el.className = "popover";
  const draw = () => { el.textContent = ""; fill(el, draw); };
  draw();
  document.body.append(el); owner.classList.add("open"); pop = { el, owner };
  const r = owner.getBoundingClientRect(), w = el.getBoundingClientRect().width;
  el.style.left = `${Math.max(6, Math.min(r.left + r.width / 2 - w / 2, window.innerWidth - w - 6))}px`; el.style.top = `${r.bottom + 4}px`;
}
window.addEventListener("pointerdown", (e) => { if (pop && !pop.el.contains(e.target as Node) && !pop.owner.contains(e.target as Node)) closePopover(); }, true);
window.addEventListener("keydown", (e) => { if (e.key === "Escape" && pop) { closePopover(); e.stopImmediatePropagation(); } }, true);

// ---------- tooltips ----------
const tipEl = document.createElement("div"); tipEl.className = "tip"; tipEl.setAttribute("role", "tooltip");
let tipTimer = 0, tipSoon = 0;
/** Name (and key) shown when the mouse rests on a button. */
export function tip(el: HTMLElement, name: string, keys = "", note = ""): void {
  if (name || keys) el.dataset.tip = name; else delete el.dataset.tip;
  if (keys) el.dataset.tipkeys = keys; else delete el.dataset.tipkeys;
  if (note) el.dataset.tipnote = note; else delete el.dataset.tipnote;
}
const hideTip = () => { clearTimeout(tipTimer); if (tipEl.isConnected) { tipSoon = performance.now(); tipEl.remove(); } };
document.addEventListener("pointerover", (e) => {
  const el = (e.target as HTMLElement).closest?.<HTMLElement>("[data-tip]");
  if (!el) { hideTip(); return; }
  if (tipEl.isConnected && tipEl.dataset.for === el.dataset.tip) return;
  hideTip();
  tipTimer = window.setTimeout(() => {
    if (!el.isConnected || stack.length) return;
    tipEl.textContent = el.dataset.tip!; tipEl.dataset.for = el.dataset.tip!;
    if (el.dataset.tipkeys) tipEl.append(Object.assign(document.createElement("span"), { className: "kb", textContent: el.dataset.tipkeys }));
    if (el.dataset.tipnote) tipEl.append(Object.assign(document.createElement("div"), { className: "muted", textContent: el.dataset.tipnote }));
    document.body.append(tipEl);
    const r = el.getBoundingClientRect(), t = tipEl.getBoundingClientRect(), side = el.closest("#toolbar, #ptabs");
    const x = side ? (el.closest("#ptabs") ? r.left - t.width - 8 : r.right + 8) : Math.min(window.innerWidth - t.width - 6, Math.max(6, r.left + r.width / 2 - t.width / 2));
    const y = side ? r.top + r.height / 2 - t.height / 2 : r.bottom + 6 + t.height > window.innerHeight ? r.top - t.height - 6 : r.bottom + 6;
    tipEl.style.left = `${x}px`; tipEl.style.top = `${y}px`;
  }, performance.now() - tipSoon < 400 ? 0 : 350);
});
document.addEventListener("pointerdown", hideTip, true);
document.addEventListener("keydown", hideTip, true);
