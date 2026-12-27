/** The action bar under the viewport and the right-click menu. */
import { icon } from "./icons";

export interface Action {
  label: string;
  keys?: string;
  run?: () => void;
  title?: string;
  primary?: boolean;
  on?: boolean;
  sub?: (Action | "-")[];
}

const kbd = (k: string) => k.split(" / ").map((x) => `<kbd>${x}</kbd>`).join(" ");

export function renderActionBar(el: HTMLElement, actions: (Action | "-")[], note = ""): void {
  el.textContent = "";
  if (note) { const n = document.createElement("span"); n.className = "abnote"; n.textContent = note; el.append(n); }
  for (const a of actions) {
    if (a === "-") { const sep = document.createElement("span"); sep.className = "absep"; el.append(sep); continue; }
    const b = document.createElement("button");
    b.className = "abtn" + (a.primary ? " primary" : "") + (a.on ? " on" : "");
    b.innerHTML = `<span>${a.label}</span>${a.sub ? icon("up", 13) : ""}${a.keys ? kbd(a.keys) : ""}`;
    if (a.title) b.title = a.title;
    b.onclick = (e) => {
      e.stopPropagation();
      if (a.sub) { const r = b.getBoundingClientRect(); openMenu(r.left, r.top, a.sub, true); return; }
      a.run?.();
    };
    el.append(b);
  }
  el.style.display = el.childElementCount ? "flex" : "none";
}

let menuEl: HTMLDivElement | null = null;
export function closeMenu(): void { menuEl?.remove(); menuEl = null; }
/** Show a menu at (x, y); `above` opens it upward from that point (for the action bar). */
export function openMenu(x: number, y: number, items: (Action | "-")[], above = false): void {
  closeMenu();
  const m = document.createElement("div");
  m.className = "ctxmenu";
  for (const it of items) {
    if (it === "-") { m.append(document.createElement("hr")); continue; }
    const b = document.createElement("button");
    b.innerHTML = `<span>${it.label}</span><span class="kb">${it.keys ?? ""}${it.sub ? icon("right", 13) : ""}</span>`;
    if (it.title) b.title = it.title;
    b.onclick = (e) => {
      e.stopPropagation();
      if (it.sub) { const r = b.getBoundingClientRect(); openMenu(r.right, r.top, it.sub); return; }
      closeMenu();
      it.run?.();
    };
    m.append(b);
  }
  document.body.append(m);
  const r = m.getBoundingClientRect();
  const left = Math.min(x, window.innerWidth - r.width - 6);
  const top = above ? Math.max(6, y - r.height - 6) : Math.min(y, window.innerHeight - r.height - 6);
  m.style.left = `${Math.max(6, left)}px`;
  m.style.top = `${top}px`;
  menuEl = m;
}
window.addEventListener("pointerdown", (e) => { if (menuEl && !menuEl.contains(e.target as Node)) closeMenu(); }, true);
window.addEventListener("keydown", (e) => { if (e.key === "Escape" && menuEl) { closeMenu(); e.stopImmediatePropagation(); } }, true);
