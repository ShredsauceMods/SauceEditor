/** Small UI pieces: icon toolbar, the action bar under the viewport, and the right-click menu. */

export interface Action {
  label: string;
  keys?: string;
  run?: () => void;
  title?: string;
  primary?: boolean;
  on?: boolean;
  sub?: (Action | "-")[];
}

const s = (d: string) => `<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">${d}</svg>`;
export const ICONS: Record<string, string> = {
  select: s('<path d="M5 3l13 8-6 1.5L9 19z"/>'),
  move: s('<path d="M12 3v18M3 12h18M12 3l-3 3M12 3l3 3M12 21l-3-3M12 21l3-3M3 12l3-3M3 12l3 3M21 12l-3-3M21 12l-3 3"/>'),
  rotate: s('<path d="M20 12a8 8 0 1 1-2.3-5.6"/><path d="M20 4v5h-5"/>'),
  scale: s('<rect x="3" y="11" width="10" height="10" rx="1"/><path d="M13 11l8-8M15 3h6v6"/>'),
  cut: s('<rect x="3" y="5" width="18" height="14" rx="1.5"/><path d="M12 3v18" stroke-dasharray="2.5 2"/>'),
  object: s('<path d="M12 3l8 4.5v9L12 21l-8-4.5v-9z"/><path d="M12 12l8-4.5M12 12v9M12 12L4 7.5"/>'),
  edit: s('<path d="M12 3l8 4.5v9L12 21l-8-4.5v-9z"/><circle cx="12" cy="3" r="1.8" fill="currentColor"/><circle cx="20" cy="7.5" r="1.8" fill="currentColor"/><circle cx="4" cy="16.5" r="1.8" fill="currentColor"/>'),
  local: s('<path d="M12 12l7-4M12 12v8M12 12L5 8"/><rect x="8" y="8" width="8" height="8" rx="1" transform="rotate(20 12 12)"/>'),
  world: s('<circle cx="12" cy="12" r="8.5"/><path d="M3.5 12h17M12 3.5c3 3 3 14 0 17M12 3.5c-3 3-3 14 0 17"/>'),
  shape: s('<path d="M4 18l6-12 10 4-4 10z"/><circle cx="4" cy="18" r="1.8" fill="currentColor"/><circle cx="10" cy="6" r="1.8" fill="currentColor"/><circle cx="20" cy="10" r="1.8" fill="currentColor"/><circle cx="16" cy="20" r="1.8" fill="currentColor"/>'),
  pivot: s('<circle cx="12" cy="12" r="3"/><path d="M12 2v5M12 17v5M2 12h5M17 12h5"/>'),
  edge: s('<path d="M4 18L20 6" stroke-width="3"/><circle cx="4" cy="18" r="2"/><circle cx="20" cy="6" r="2"/>'),
  face: s('<path d="M4 8l8-4 8 4-8 4z" fill="currentColor" fill-opacity=".35"/><path d="M4 8v8l8 4 8-4V8"/>'),
};

const kbd = (k: string) => k.split(" / ").map((x) => `<kbd>${x}</kbd>`).join(" ");

export function renderActionBar(el: HTMLElement, actions: (Action | "-")[], note = ""): void {
  el.textContent = "";
  if (note) { const n = document.createElement("span"); n.className = "abnote"; n.textContent = note; el.append(n); }
  for (const a of actions) {
    if (a === "-") { const sep = document.createElement("span"); sep.className = "absep"; el.append(sep); continue; }
    const b = document.createElement("button");
    b.className = "abtn" + (a.primary ? " primary" : "") + (a.on ? " on" : "");
    b.innerHTML = `<span>${a.label}${a.sub ? " ▴" : ""}</span>${a.keys ? kbd(a.keys) : ""}`;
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
    b.innerHTML = `<span>${it.label}${it.sub ? " ▸" : ""}</span><span class="kb">${it.keys ?? ""}</span>`;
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
