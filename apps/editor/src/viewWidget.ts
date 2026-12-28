import * as THREE from "three";
import { threeAxis } from "./coords";

/**
 * Orientation widget (top-right of the viewport), labelled in the game's axes.
 * Click an axis ball to look along it; click the same one again to look from the opposite side.
 */
export class ViewWidget {
  private svg: SVGSVGElement;
  private last = "";
  constructor(container: HTMLElement, private onPick: (dirThree: THREE.Vector3) => void) {
    this.svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    this.svg.setAttribute("viewBox", "-50 -50 100 100");
    this.svg.classList.add("viewwidget");
    container.append(this.svg);
  }

  update(camera: THREE.Camera): void {
    const q = camera.quaternion.clone().invert();
    const key = q.toArray().map((v) => v.toFixed(3)).join();
    if (key === this.last) return;
    this.last = key;
    const axes = [
      { name: "X", i: 0, color: "#ff3352" }, { name: "Y", i: 1, color: "#8bdc00" }, { name: "Z", i: 2, color: "#4a90ff" },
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
    const ns = "http://www.w3.org/2000/svg";
    const bg = document.createElementNS(ns, "circle");
    bg.setAttribute("r", "48"); bg.setAttribute("class", "vwbg");
    this.svg.append(bg);
    for (const it of items) {
      if (it.pos) {
        const line = document.createElementNS(ns, "line");
        line.setAttribute("x1", "0"); line.setAttribute("y1", "0");
        line.setAttribute("x2", it.x.toFixed(1)); line.setAttribute("y2", it.y.toFixed(1));
        line.setAttribute("stroke", it.color); line.setAttribute("stroke-width", "2.5");
        this.svg.append(line);
      }
      const g = document.createElementNS(ns, "g");
      g.setAttribute("class", "vwball");
      g.setAttribute("transform", `translate(${it.x.toFixed(1)} ${it.y.toFixed(1)})`);
      const c = document.createElementNS(ns, "circle");
      c.setAttribute("r", it.pos ? "10" : "7.5");
      c.setAttribute("fill", it.pos ? it.color : { X: "#5e1c28", Y: "#3d5a14", Z: "#1e3a66" }[it.label.slice(-1)]!);
      c.setAttribute("stroke", it.color); c.setAttribute("stroke-width", "2");
      g.append(c);
      if (it.pos) {
        const t = document.createElementNS(ns, "text");
        t.textContent = it.label; t.setAttribute("text-anchor", "middle"); t.setAttribute("dy", "4.2");
        g.append(t);
      }
      const title = document.createElementNS(ns, "title");
      title.textContent = `View from ${it.label}`;
      g.append(title);
      g.addEventListener("click", (e) => { e.stopPropagation(); this.onPick(it.dir); });
      this.svg.append(g);
    }
  }
}
