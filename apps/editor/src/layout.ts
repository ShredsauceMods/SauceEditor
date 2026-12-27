/** Panel sizes, full screen, and which tabs are open. Remembered between sessions. */
export type PropsTab = "tool" | "level" | "object" | "arrange" | "surface";
interface Layout { right: number; bottom: number; level: number; full: boolean; tab: PropsTab; category: string; shut: string[] }

const KEY = "sauce-layout-v1";
const DEFAULTS: Layout = { right: 300, bottom: 222, level: 290, full: false, tab: "object", category: "Rails", shut: [] };
export const layout: Layout = (() => {
  try { return { ...DEFAULTS, ...(JSON.parse(localStorage.getItem(KEY) ?? "{}") as Partial<Layout>), full: false }; } catch { return { ...DEFAULTS }; }
})();
export function saveLayout(): void { try { localStorage.setItem(KEY, JSON.stringify(layout)); } catch {} }

type Size = "right" | "bottom" | "level";
const MIN: Record<Size, number> = { right: 230, bottom: 90, level: 96 };
/** The biggest each panel may get, so the others always keep some room. */
const max = (k: Size) => (k === "right" ? window.innerWidth - 420 : k === "bottom" ? window.innerHeight - 260 : window.innerHeight - 260);

export function applyLayout(): void {
  for (const k of ["right", "bottom", "level"] as Size[]) {
    document.body.style.setProperty(`--${k}`, `${Math.round(Math.max(MIN[k], Math.min(layout[k], max(k))))}px`);
  }
  document.body.classList.toggle("full", layout.full);
}
export function setFull(on: boolean): void { layout.full = on; applyLayout(); }

function splitter(id: string, k: Size, axis: "clientX" | "clientY", sign: 1 | -1): void {
  const el = document.getElementById(id)!;
  el.addEventListener("pointerdown", (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    el.setPointerCapture(e.pointerId);
    const from = e[axis], size = parseFloat(document.body.style.getPropertyValue(`--${k}`));
    document.body.classList.add("resizing");
    const move = (m: PointerEvent) => { layout[k] = Math.max(MIN[k], Math.min(size + sign * (m[axis] - from), max(k))); applyLayout(); };
    const stop = () => {
      el.removeEventListener("pointermove", move); el.removeEventListener("pointerup", stop); el.removeEventListener("pointercancel", stop);
      document.body.classList.remove("resizing");
      saveLayout();
    };
    el.addEventListener("pointermove", move); el.addEventListener("pointerup", stop); el.addEventListener("pointercancel", stop);
  });
  el.addEventListener("dblclick", () => { layout[k] = DEFAULTS[k]; applyLayout(); saveLayout(); });
}
splitter("splitRight", "right", "clientX", -1);
splitter("splitBottom", "bottom", "clientY", -1);
splitter("splitLevel", "level", "clientY", 1);
window.addEventListener("resize", applyLayout);
applyLayout();
