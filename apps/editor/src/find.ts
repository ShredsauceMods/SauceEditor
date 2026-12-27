/** Find anything (F3): type part of a name to run an action or pick an object to place. */
export interface Findable { label: string; note?: string; run: () => void }
let box: HTMLElement | null = null;
export function closeFind(): void { box?.remove(); box = null; }

export function openFind(all: Findable[]): void {
  closeFind();
  const el = document.createElement("section");
  el.className = "find"; el.setAttribute("aria-label", "Find anything");
  const input = document.createElement("input");
  input.placeholder = "Find an object or action"; input.setAttribute("aria-label", "Find anything"); input.spellcheck = false;
  const list = document.createElement("div");
  el.append(input, list);
  let hits: Findable[] = [], at = 0;
  const run = (h: Findable | undefined) => { if (!h) return; closeFind(); h.run(); };
  const draw = () => {
    const words = input.value.trim().toLowerCase().split(/\s+/).filter(Boolean);
    const starts = (h: Findable) => (words.length && h.label.toLowerCase().startsWith(words[0]!) ? 0 : 1);
    hits = all.filter((h) => words.every((w) => h.label.toLowerCase().includes(w))).sort((a, b) => starts(a) - starts(b)).slice(0, 12);
    list.textContent = hits.length ? "" : "Nothing called that";
    hits.forEach((h, i) => {
      const b = document.createElement("button"); b.type = "button"; b.classList.toggle("on", i === at);
      b.append(Object.assign(document.createElement("span"), { textContent: h.label }), Object.assign(document.createElement("span"), { className: "kb", textContent: h.note ?? "" }));
      b.onclick = () => run(h);
      list.append(b);
    });
  };
  input.oninput = () => { at = 0; draw(); };
  el.addEventListener("keydown", (e) => {
    e.stopPropagation();
    if (e.key === "Escape") closeFind();
    else if (e.key === "Enter") run(hits[at]);
    else if (e.key === "ArrowDown" || e.key === "ArrowUp") { at = (at + (e.key === "ArrowDown" ? 1 : hits.length - 1)) % Math.max(1, hits.length); draw(); }
    else return;
    e.preventDefault();
  });
  document.body.append(el);
  box = el;
  draw();
  input.focus();
}
window.addEventListener("pointerdown", (e) => { if (box && !box.contains(e.target as Node)) closeFind(); }, true);
