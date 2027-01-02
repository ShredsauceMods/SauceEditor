import * as THREE from "three";
import type { LevelObject } from "@sauce/format";
import { boxToObject } from "./geom/shapeIO";
import { sinkOverlaps } from "./geom/fit";
import type { BoxOut } from "./geom/decompose";
import type { ModelFit, ModelOpts, Soup } from "./geom/modelFit";
import type { ToolSpec, Vals } from "./toolPanel";

const CUBE = "Objects/Primitives/10x10x10 cube", CONCRETE = "Objects/Primitives/1x1x1 concrete block";
const DETAIL: Record<string, Omit<ModelOpts, "maxBlocks">> = { rough: { slack: 0.014, budgetMs: 5000 }, normal: { slack: 0.008, budgetMs: 9000 }, fine: { slack: 0.005, budgetMs: 16000, grid: 160 } };

const screen = (c: [number, number, number]): [number, number, number] => { const k = new THREE.Color().setRGB(...c).getRGB({ r: 0, g: 0, b: 0 }, THREE.SRGBColorSpace); return [k.r, k.g, k.b]; };

/** A 3D model rebuilt out of blocks: pick the size and detail, click where it goes. */
export function modelTool(name: string, soup: Soup, ctx: { at: THREE.Vector3; surface: (e: PointerEvent) => { point: THREE.Vector3 } | null; localBox: (p: string) => THREE.Box3 | null; refresh: () => void }): ToolSpec {
  const lo = new THREE.Vector3(Infinity, Infinity, Infinity), hi = lo.clone().negate(), v = new THREE.Vector3();
  for (let i = 0; i < soup.pos.length; i += 3) { v.set(soup.pos[i]!, soup.pos[i + 1]!, soup.pos[i + 2]!); lo.min(v); hi.max(v); }
  const size = hi.clone().sub(lo), big = Math.max(size.x, size.y, size.z) || 1, natural = big >= 2 && big <= 60 ? 1 : 4 / big; // files come in all sizes
  const done = new Map<string, ModelFit>(); let at = ctx.at.clone(), worker: Worker | null = null, busy = "", failed = "";
  const key = (p: Vals) => `${p.detail}/${p.blocks}`;
  const solve = (p: Vals) => {
    const k = key(p); if (busy === k) return; worker?.terminate(); busy = k; failed = "";
    const w = (worker = new Worker(new URL("./geom/model.worker.ts", import.meta.url), { type: "module" }));
    w.onmessage = (e: MessageEvent<ModelFit>) => { if (worker !== w) return; done.set(k, e.data); busy = ""; w.terminate(); worker = null; ctx.refresh(); };
    w.onerror = () => { if (worker !== w) return; failed = k; busy = ""; w.terminate(); worker = null; ctx.refresh(); };
    w.postMessage({ soup, opts: { ...DETAIL[p.detail as string]!, maxBlocks: p.blocks as number } });
  };
  return {
    id: "model", title: "3D Model", label: "Import 3D model", once: true, plain: true,
    help: "Click where it goes · Wheel: size · Shift+Wheel: turn",
    defaults: { detail: "normal", blocks: 150, height: Math.round(Math.max(0.05, size.y * natural) * 100) / 100, turn: 0, up: "y", made: "color", type: "1" },
    params: [
      { key: "detail", label: "Detail", kind: "sel", options: [["rough", "Rough"], ["normal", "Normal"], ["fine", "Fine"]] },
      { key: "blocks", label: "Most Blocks", kind: "num", step: 25, min: 5, max: 600 },
      { key: "height", label: "Height", kind: "num", step: 0.25, min: 0.05, max: 300 },
      { key: "turn", label: "Turn (°)", kind: "num", step: 15, min: -360, max: 360 },
      { key: "made", label: "Made Of", kind: "sel", options: [["color", "Colored Blocks"], ["snow", "Snow"]] },
      { key: "up", label: "Stand It Up", kind: "sel", options: [["y", "As It Is"], ["z", "Tip Forward"], ["-z", "Tip Back"]], adv: true },
      { key: "type", label: "Slides Like", kind: "sel", options: [["1", "Nothing"], ["2", "Slide"], ["3", "Box"], ["4", "Rail"]], adv: true, show: (p) => p.made !== "snow" },
    ],
    wheel: { plain: ["height", 0.5], shift: ["turn", 15] },
    forget: ["height", "turn", "up"],
    onClick: (e) => { const h = ctx.surface(e); if (h) at = h.point.clone(); },
    done: (n) => `Added ${name}: ${n} blocks`,
    compute: (p) => {
      const fit = done.get(key(p)); if (!fit) { if (failed === key(p)) return { objects: [], info: "That didn't work. Try less detail." }; solve(p); return { objects: [], dots: [at], info: "Building blocks…" }; }
      const tip = p.up === "z" ? Math.PI / 2 : p.up === "-z" ? -Math.PI / 2 : 0, q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), THREE.MathUtils.degToRad(p.turn as number)).multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), tip));
      const bb = new THREE.Box3(); for (let c = 0; c < 8; c++) bb.expandByPoint(v.set(c & 1 ? hi.x : lo.x, c & 2 ? hi.y : lo.y, c & 4 ? hi.z : lo.z).applyQuaternion(q));
      const k = (p.height as number) / (tip ? size.z || 1 : size.y || 1), foot = new THREE.Vector3((bb.min.x + bb.max.x) / 2, bb.min.y, (bb.min.z + bb.max.z) / 2);
      const boxes: BoxOut[] = fit.blocks.map((b) => ({ center: new THREE.Vector3(...b.c).applyQuaternion(q).sub(foot).multiplyScalar(k).add(at), q: q.clone().multiply(new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(new THREE.Vector3(b.ax[0], b.ax[1], b.ax[2]), new THREE.Vector3(b.ax[3], b.ax[4], b.ax[5]), new THREE.Vector3(b.ax[6], b.ax[7], b.ax[8])))).normalize(), size: new THREE.Vector3(...b.s).multiplyScalar(k).max(new THREE.Vector3(0.02, 0.02, 0.02)) }));
      sinkOverlaps(boxes);
      const snow = p.made === "snow", prefab = snow ? CUBE : CONCRETE, lb = ctx.localBox(prefab); if (!lb) return { objects: [], info: "Loading…" };
      const objects: LevelObject[] = boxes.map((b, i) => boxToObject(b, { prefab, color: snow ? null : screen(fit.blocks[i]!.color), concreteType: snow ? 0 : Number(p.type) }, lb, 0));
      return { objects, group: name, info: `${objects.length} blocks` };
    },
  };
}
