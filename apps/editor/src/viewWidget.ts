import * as THREE from "three";
import { threeAxis } from "./coords";

const SVG_NS = "http://www.w3.org/2000/svg";

/** Calls `move` with every mouse movement while `el` is held, and `click` if the mouse never moved. */
export function dragView(el: HTMLElement, move: (dx: number, dy: number) => void, click: (start: PointerEvent) => void = () => {}): void {
  el.addEventListener("pointerdown", (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    el.setPointerCapture(e.pointerId);
    let x = e.clientX, y = e.clientY, moved = false;
    const onMove = (m: PointerEvent) => {
      if (!moved && Math.hypot(m.clientX - x, m.clientY - y) < 3) return;
      moved = true;
      el.classList.add("held");
      move(m.clientX - x, m.clientY - y);
      x = m.clientX; y = m.clientY;
    };
    const stop = (u: PointerEvent) => {
      el.removeEventListener("pointermove", onMove); el.removeEventListener("pointerup", stop); el.removeEventListener("pointercancel", stop);
      el.classList.remove("held");
      if (!moved && u.type === "pointerup") click(e);
    };
    el.addEventListener("pointermove", onMove); el.addEventListener("pointerup", stop); el.addEventListener("pointercancel", stop);
  });
}

/** Orientation widget (top-right of the viewport), labelled in the game's axes. Drag it to turn the view, or click an axis ball to look along it. */
export class ViewWidget {
  private svg: SVGSVGElement;
  private last = "";
  private balls = new Map<Element, THREE.Vector3>();
  constructor(container: HTMLElement, onPick: (dirThree: THREE.Vector3) => void, onTurn: (dx: number, dy: number) => void) {
    this.svg = document.createElementNS(SVG_NS, "svg");
    this.svg.setAttribute("viewBox", "-50 -50 100 100");
    this.svg.classList.add("viewwidget");
    container.append(this.svg);
    // (the balls are redrawn as the view turns, so the box around them does the listening)
    dragView(container, onTurn, (e) => {
      const ball = (e.target as Element).closest(".vwball"), dir = ball && this.balls.get(ball);
      if (dir) onPick(dir);
    });
  }

  update(camera: THREE.Camera): void {
    const q = camera.quaternion.clone().invert();
    const key = q.toArray().map((v) => v.toFixed(3)).join();
    if (key === this.last) return;
    this.last = key;
    const axes = [
      { name: "X", i: 0, color: "#ff3352" }, { name: "Y", i: 1, color: "#8bdc00" }, { name: "Z", i: 2, color: "#2890ff" },
    ];
    const items: { label: string; color: string; x: number; y: number; z: number; pos: boolean; dir: THREE.Vector3 }[] = [];
    for (const a of axes) {
      for (const sign of [1, -1]) {
        const dir = threeAxis(a.i).multiplyScalar(sign);
        const v = dir.clone().applyQuaternion(q);
        items.push({ label: (sign < 0 ? "-" : "") + a.name, color: a.color, x: v.x * 34, y: -v.y * 34, z: v.z, pos: sign > 0, dir });
      }
    }
    items.sort((a, b) => a.z - b.z);
    this.svg.textContent = "";
    this.balls.clear();
    const bg = document.createElementNS(SVG_NS, "circle");
    bg.setAttribute("r", "48"); bg.setAttribute("class", "vwbg");
    this.svg.append(bg);
    for (const it of items) {
      if (it.pos) {
        const line = document.createElementNS(SVG_NS, "line");
        line.setAttribute("x1", "0"); line.setAttribute("y1", "0");
        line.setAttribute("x2", it.x.toFixed(1)); line.setAttribute("y2", it.y.toFixed(1));
        line.setAttribute("stroke", it.color); line.setAttribute("stroke-width", "2.5");
        this.svg.append(line);
      }
      const g = document.createElementNS(SVG_NS, "g");
      g.setAttribute("class", "vwball");
      g.setAttribute("transform", `translate(${it.x.toFixed(1)} ${it.y.toFixed(1)})`);
      const c = document.createElementNS(SVG_NS, "circle");
      c.setAttribute("r", it.pos ? "9" : "6.5");
      c.setAttribute("fill", it.pos ? it.color : "rgba(40,40,40,.6)");
      c.setAttribute("stroke", it.color); c.setAttribute("stroke-width", "2");
      g.append(c);
      if (it.pos) {
        const t = document.createElementNS(SVG_NS, "text");
        t.textContent = it.label; t.setAttribute("text-anchor", "middle"); t.setAttribute("dy", "3.5");
        g.append(t);
      }
      const title = document.createElementNS(SVG_NS, "title");
      title.textContent = `View from ${it.label}`;
      g.append(title);
      this.balls.set(g, it.dir);
      this.svg.append(g);
    }
  }
}
