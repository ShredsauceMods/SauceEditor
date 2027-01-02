import * as THREE from "three";
import type { LevelObject } from "@sauce/format";
import { fromThreePos, toThreePos, toThreeQuat, fromThreeQuat, threeAxis } from "./coords";
import { boxToObject, boxCorners8 } from "./geom/shapeIO";
import type { BoxOut } from "./geom/decompose";
import * as G from "./geom/build";
import type { Result, ToolSpec, Vals } from "./toolPanel";

/** Everything the building tools need from the editor. */
export interface BuildCtx {
  objects: () => LevelObject[];
  selection: () => number[];
  box: (o: LevelObject) => BoxOut | null;
  localBox: (prefab: string) => THREE.Box3 | null;
  isBlock: (prefab: string) => boolean;
  camera: THREE.Camera;
  /** The line of sight under the mouse. */
  ray: (e: PointerEvent) => THREE.Ray;
  surface: (e: PointerEvent, excludeIds?: Set<number>) => { point: THREE.Vector3; index?: number } | null;
  toScreen: (v: THREE.Vector3) => THREE.Vector2;
  groundAt: (x: number, z: number) => number | null;
  toast: (m: string) => void;
  /** Ids of everything that belongs with an object: itself, or all blocks of its shape. */
  unit: (o: LevelObject) => number[];
  /** Edges of the shape an object is part of, if it is. */
  segments: (o: LevelObject) => [THREE.Vector3, THREE.Vector3][] | null;
}
export interface CutResult { added: LevelObject[]; targets: number[]; cutter: number[]; keep: () => void }
type V = THREE.Vector3;
const CUBE = "Objects/Primitives/10x10x10 cube", CONCRETE = "Objects/Primitives/1x1x1 concrete block";
const COLORS: Record<string, [number, number, number]> = { black: [0.07, 0.07, 0.08], grey: [0.45, 0.46, 0.48], white: [0.94, 0.95, 0.97], blue: [0.12, 0.32, 0.6], red: [0.7, 0.12, 0.1], wood: [0.45, 0.31, 0.19] };
const COLOR_OPTS = Object.keys(COLORS).map((c) => [c, c[0]!.toUpperCase() + c.slice(1)] as [string, string]);
const num = (v: Vals, k: string) => v[k] as number;
const fmt = (v: number, d = 2) => String(Math.round(v * 10 ** d) / 10 ** d);
const edgesOf = (b: BoxOut): [V, V][] => { const c = boxCorners8(b); return [[0, 1], [0, 2], [0, 4], [1, 3], [1, 5], [2, 3], [2, 6], [3, 7], [4, 5], [4, 6], [5, 7], [6, 7]].map(([a, z]) => [c[a!]!, c[z!]!]); };

export function makeBuildTools(ctx: BuildCtx) {
  const ahead = () => { const d = ctx.camera.getWorldDirection(new THREE.Vector3()); d.y = 0; return d.lengthSq() < 1e-6 ? new THREE.Vector3(0, 0, 1) : d.normalize(); };
  const sel = () => ctx.selection().map((i) => ctx.objects()[i]!).filter((o) => o && o.prefab !== "Objects/PlayerStartPosition");
  const blocks = () => sel().filter((o) => ctx.isBlock(o.prefab) && ctx.box(o));
  const like = (b: BoxOut, o: LevelObject, id = 0): LevelObject => boxToObject(b, { prefab: o.prefab, color: o.color, concreteType: o.concreteType }, ctx.localBox(o.prefab)!, id);
  const made = (b: BoxOut, prefab: string, color: [number, number, number] | null, type: number): LevelObject | null => { const lb = ctx.localBox(prefab); return lb && boxToObject(b, { prefab, color, concreteType: type }, lb, 0); };
  /** Move, turn and resize a whole object about a point. */
  const moved = (o: LevelObject, about: V, to: V, dq: THREE.Quaternion, k = 1): LevelObject => ({
    ...o, id: 0, color: o.color ? [...o.color] as [number, number, number] : null,
    position: fromThreePos(toThreePos(o.position).sub(about).multiplyScalar(k).applyQuaternion(dq).add(to)),
    rotation: fromThreeQuat(dq.clone().multiply(toThreeQuat(o.rotation)).normalize()),
    scale: o.scale.map((s) => s * k) as LevelObject["scale"],
  });
  const bounds = (os: LevelObject[]) => { const bb = new THREE.Box3(); for (const o of os) { const b = ctx.box(o); if (b) for (const c of boxCorners8(b)) bb.expandByPoint(c); else bb.expandByPoint(toThreePos(o.position)); } return bb; };
  const need = (ok: boolean, msg: string) => { if (!ok) ctx.toast(msg); return ok; };

  /** Points clicked in the level, shared by the path, wire and measure tools. */
  function clicks(o: { exclude?: () => Set<number>; corner?: boolean; first?: () => V | null; ground?: () => boolean } = {}) {
    const pts: V[] = []; let hover: V | null = null, guide: [V, V] | null = null, cornerHit = false, yaw0 = 0;
    const UP = new THREE.Vector3(0, 1, 0), heading = (a: number) => new THREE.Vector3(Math.sin(a), 0, Math.cos(a));
    /** Hold Ctrl: the next point goes straight up, straight ahead or square to the side, whichever is closest to the mouse. */
    const square = (e: PointerEvent, hit: V | null): V | null => {
      const all = [...(o.first?.() ? [o.first()!] : []), ...pts], from = all[all.length - 1]!, last = all.length > 1 ? from.clone().sub(all[all.length - 2]!) : null;
      const yaws = [yaw0]; if (last && Math.hypot(last.x, last.z) > 0.02) yaws.unshift(Math.atan2(last.x, last.z));
      const axes = yaws.flatMap((a) => [heading(a), heading(a + Math.PI / 2)]);
      if (o.ground?.()) { // follows the snow: only the heading counts
        if (!hit) return null;
        const d = hit.clone().sub(from).setY(0), a = axes.reduce((x, y) => (Math.abs(y.dot(d)) > Math.abs(x.dot(d)) + 1e-6 ? y : x)), p = from.clone().addScaledVector(a, a.dot(d));
        p.y = ctx.groundAt(p.x, p.z) ?? hit.y; guide = [from, p]; return p;
      }
      axes.push(UP); if (last && last.length() > 0.02 && Math.abs(last.y) > 1e-3) axes.push(last.clone().normalize());
      const ray = ctx.ray(e), m = new THREE.Vector2(e.clientX, e.clientY), w = from.clone().sub(ray.origin); let best: V | null = null, bd = Infinity;
      for (const a of axes) {
        const c = a.dot(ray.direction), k = 1 - c * c; if (k < 2e-3) continue; // pointing right at the camera
        let t = (c * w.dot(ray.direction) - w.dot(a)) / k; const p = from.clone().addScaledVector(a, t);
        if (Math.abs(t) > 2000 || p.clone().sub(ray.origin).dot(ray.direction) < 0.05) continue;
        const d = ctx.toScreen(p).distanceTo(m); if (d > bd - 0.5) continue;
        if (cornerHit && hit) t = hit.clone().sub(from).dot(a); // line up with the corner under the mouse
        bd = d; best = from.clone().addScaledVector(a, t);
      }
      if (best) guide = [from, best]; return best;
    };
    const at = (e: PointerEvent): V | null => {
      guide = null; cornerHit = false;
      const p = free(e); if (!(e.ctrlKey || e.metaKey) || !(pts.length || o.first?.())) return p;
      return square(e, p) ?? p;
    };
    const free = (e: PointerEvent): V | null => {
      const hit = ctx.surface(e, o.exclude?.());
      if (!hit) return null;
      if (!pts.length) { const b = hit.index !== undefined ? ctx.box(ctx.objects()[hit.index]!) : null; yaw0 = 0; // start on a turned block: go by its sides
        if (b) { const s = [0, 1, 2].map((k) => G.axisOf(b, k)).filter((a) => Math.abs(a.y) < 0.7).sort((a, z) => Math.abs(a.y) - Math.abs(z.y))[0]; if (s) yaw0 = Math.atan2(s.x, s.z); } }
      if (o.corner && hit.index !== undefined) { // jump to a corner or edge middle close to the mouse
        const ob = ctx.objects()[hit.index]!, b = ctx.box(ob), segs = ctx.segments(ob) ?? (b ? edgesOf(b) : []), m = new THREE.Vector2(e.clientX, e.clientY);
        let best: V | null = null, bd = 12;
        for (const [a, z] of segs) for (const p of [a, z, a.clone().add(z).multiplyScalar(0.5)]) { const d = ctx.toScreen(p).distanceTo(m); if (d < bd) { bd = d; best = p; } }
        if (best) { cornerHit = true; return best.clone(); }
      }
      return hit.point.clone();
    };
    return {
      pts,
      /** The straight line Ctrl holds you to, drawn a bit past the point. */
      guides: (): [V, V][] => { if (!guide || !hover) return []; const d = guide[1].clone().sub(guide[0]), L = d.length(); return L < 1e-3 ? [] : [[guide[0], guide[1].clone().addScaledVector(d, Math.max(1, L * 0.25) / L)]]; },
      line: () => { const f = o.first?.(); return [...(f ? [f] : []), ...pts, ...(hover ? [hover] : [])]; },
      click: (e: PointerEvent) => { const p = at(e); if (p && !(pts.length && p.distanceTo(pts[pts.length - 1]!) < 1e-3)) { pts.push(p); hover = null; } },
      move: (e: PointerEvent) => { hover = at(e); return true; },
      back: () => { hover = null; return !!pts.pop(); },
      settle: () => { if (pts.length > (o.first ? 0 : 1)) hover = null; }, // nothing clicked yet: the mouse is the end point
    };
  }

  function fan(): ToolSpec | null {
    const src = blocks();
    if (!need(src.length > 0, "Select a snow or concrete block.")) return null;
    const items = src.map((o) => { const b = ctx.box(o)!; return { o, b, fr: G.slabFrame(b, ahead()) }; });
    const stepOf = (v: Vals, i: (typeof items)[0]) => (v.auto ? G.fanStep(v.axis === "roll" ? i.fr.W : i.fr.L, v.axis === "turn" ? Math.min(i.fr.W, i.fr.L) : i.fr.t, v.pivot as G.FanPivot) : num(v, "step"));
    return {
      id: "fan", title: "Fan Slab", label: "Fan",
      help: "Wheel: turn",
      defaults: { arc: 30, axis: "tilt", pivot: "center", both: false, auto: true, step: 3 },
      params: [
        { key: "arc", label: "Turn (°)", kind: "num", step: 5, min: -360, max: 360 },
        { key: "axis", label: "Direction", kind: "sel", options: [["tilt", "Tilt"], ["roll", "Roll"], ["turn", "Turn Flat"]] },
        { key: "pivot", label: "Around", kind: "sel", options: [["center", "Middle"], ["farTop", "Far Top Edge"], ["nearTop", "Near Top Edge"], ["farBottom", "Far Bottom Edge"], ["nearBottom", "Near Bottom Edge"]], adv: true },
        { key: "both", label: "Both Directions", kind: "bool", adv: true },
        { key: "auto", label: "No Gaps", kind: "bool", adv: true },
        { key: "step", label: "Step (°)", kind: "num", step: 0.5, min: 0.25, max: 90, show: (v) => !v.auto, adv: true },
      ],
      wheel: { plain: ["arc", 5], shift: ["arc", 1] },
      compute: (v) => {
        const objects = items.flatMap((i) => G.spinFan(i.b, i.fr, { axis: v.axis as "tilt", arc: num(v, "arc"), step: stepOf(v, i), both: !!v.both, pivot: v.pivot as G.FanPivot }).map((b) => like(b, i.o)));
        return { objects, info: `${objects.length} copies, one every ${fmt(stepOf(v, items[0]!), 1)}°` };
      },
    };
  }

  function chain(): ToolSpec | null {
    const src = blocks();
    const o = src[src.length - 1];
    if (!need(!!o, "Select a snow or concrete block.")) return null;
    const b = ctx.box(o!)!, a = ahead();
    const dirs: Record<string, V> = { far: a, near: a.clone().negate(), right: new THREE.Vector3().crossVectors(a, new THREE.Vector3(0, 1, 0)), left: new THREE.Vector3().crossVectors(new THREE.Vector3(0, 1, 0), a) };
    const len = (end: string) => Math.round(G.slabFrame(b, dirs[end]!).L * 1000) / 1000;
    return {
      id: "chain", title: "Extend Slab", label: "Extend slab",
      help: "Wheel: bend · Shift+wheel: turn · Alt+wheel: bank · + −: slabs",
      defaults: { count: 5, pitch: 4, turn: 0, bank: 0, end: "far", length: len("far") },
      params: [
        { key: "count", label: "Slabs", kind: "num", step: 1, min: 1, max: 300 },
        { key: "pitch", label: "Bend (°)", kind: "num", step: 0.5, min: -80, max: 80 },
        { key: "turn", label: "Turn (°)", kind: "num", step: 0.5, min: -80, max: 80 },
        { key: "bank", label: "Bank (°)", kind: "num", step: 0.5, min: -45, max: 45, adv: true },
        { key: "length", label: "Length", kind: "num", step: 0.5, min: 0.05, adv: true },
        { key: "end", label: "From", kind: "sel", options: [["far", "Far Edge"], ["near", "Near Edge"], ["right", "Right Edge"], ["left", "Left Edge"]], adv: true },
      ],
      wheel: { plain: ["pitch", 0.5], shift: ["turn", 1], alt: ["bank", 1] },
      buttons: [{ text: "+1 Slab", run: (v) => { v.count = num(v, "count") + 1; } }],
      compute: (v) => {
        const fr = G.slabFrame(b, dirs[v.end as string]!);
        const out = G.chainSlabs(b, fr, { count: Math.round(num(v, "count")), pitch: num(v, "pitch"), turn: num(v, "turn"), bank: num(v, "bank"), length: num(v, "length") });
        return { objects: out.map((x) => like(x, o!)), info: `${out.length} slabs · bends ${fmt(num(v, "pitch") * out.length, 1)}°${v.turn ? `, turns ${fmt(num(v, "turn") * out.length, 1)}°` : ""} in all` };
      },
    };
  }

  function join(): ToolSpec | null {
    const src = blocks();
    const o = src[0];
    if (!need(src.length === 1, "Select one block.")) return null;
    const b = ctx.box(o!)!;
    type Edge = { b: BoxOut; fr: G.SlabFrame };
    let hot: Edge | null = null, target: Edge | null = null, quarter = false;
    const find = (e: PointerEvent): Edge | null => {
      const hit = ctx.surface(e, new Set([o!.id]));
      const t = hit?.index === undefined ? null : ctx.objects()[hit.index]!;
      if (!t || !ctx.isBlock(t.prefab)) return null;
      const tb = ctx.box(t)!, m = new THREE.Vector2(e.clientX, e.clientY);
      let best: Edge | null = null, bd = Infinity;
      for (const k of [0, 1, 2]) for (const s of [1, -1]) {
        const fr = G.slabFrame(tb, G.axisOf(tb, k).multiplyScalar(s));
        if (fr.kF !== k) continue;
        const E = G.topEdge(tb, fr, 1), p = ctx.toScreen(E.clone().addScaledVector(fr.r, fr.W / 2)), q = ctx.toScreen(E.clone().addScaledVector(fr.r, -fr.W / 2));
        const pq = q.clone().sub(p), u = THREE.MathUtils.clamp(m.clone().sub(p).dot(pq) / Math.max(1e-6, pq.lengthSq()), 0, 1), d = p.addScaledVector(pq, u).distanceTo(m);
        if (d < bd) { bd = d; best = { b: tb, fr }; }
      }
      return best;
    };
    const line = (t: Edge): [V, V] => { const E = G.topEdge(t.b, t.fr, 1); return [E.clone().addScaledVector(t.fr.r, t.fr.W / 2), E.clone().addScaledVector(t.fr.r, -t.fr.W / 2)]; };
    return {
      id: "join", title: "Join Slab Edges", label: "Join edges", apply: "Join",
      help: "Click another slab's edge · Wheel: bend",
      defaults: { match: true, pitch: 0 },
      params: [{ key: "match", label: "Match Angle", kind: "bool" }, { key: "pitch", label: "Bend (°)", kind: "num", step: 0.5, min: -90, max: 90, show: (v) => !!v.match }],
      wheel: { plain: ["pitch", 0.5], shift: ["pitch", 5] },
      buttons: [{ text: "Turn 90°", run: () => { quarter = !quarter; } }],
      onMove: (e) => { hot = find(e); return true; },
      onClick: (e) => { const t = find(e); if (t) target = t; },
      done: () => "Joined",
      compute: (v) => {
        const t = target ?? hot;
        if (!t) return { objects: [], info: "Click an edge" };
        if (!target) return { objects: [], lines: [line(t)], info: "Click to join" };
        const fr0 = G.slabFrame(b, t.fr.f), fr = quarter ? G.slabFrame(b, fr0.r) : fr0;
        return { objects: [like(G.attachTo(b, fr, t.b, t.fr, { match: !!v.match, pitch: num(v, "pitch") }), o!, o!.id)], replace: [o!.id], lines: [line(t), ...(hot && hot !== t ? [line(hot)] : [])], info: "Enter to join" };
      },
    };
  }

  function hinge(): ToolSpec | null {
    const src = blocks();
    if (!need(src.length === 1, "Select one block.")) return null;
    const o = src[0]!, b = ctx.box(o)!, a = ahead();
    const side = new THREE.Vector3().crossVectors(a, new THREE.Vector3(0, 1, 0));
    const dirs: Record<string, V> = { far: a, near: a.clone().negate(), right: side, left: side.clone().negate() };
    return {
      id: "hinge", title: "Hinge", label: "Hinge", apply: "Turn",
      help: "Wheel: angle",
      defaults: { angle: 5, edge: "near", top: true },
      params: [
        { key: "angle", label: "Angle (°)", kind: "num", step: 1, min: -360, max: 360 },
        { key: "edge", label: "Hinge Edge", kind: "sel", options: [["near", "Near"], ["far", "Far"], ["left", "Left"], ["right", "Right"]] },
        { key: "top", label: "Top Edge", kind: "bool" },
      ],
      wheel: { plain: ["angle", 1], shift: ["angle", 5] },
      done: () => "Turned",
      compute: (v) => {
        const fr = G.slabFrame(b, dirs[v.edge as string]!);
        const E = b.center.clone().addScaledVector(fr.f, fr.L / 2).addScaledVector(fr.u, v.top ? fr.t / 2 : -fr.t / 2);
        const dq = new THREE.Quaternion().setFromAxisAngle(fr.r, THREE.MathUtils.degToRad(-num(v, "angle")));
        const s = fr.r.clone().multiplyScalar(fr.W / 2);
        return { objects: [like(G.turnBox(b, E, dq), o, o.id)], replace: [o.id], lines: [[E.clone().add(s), E.clone().sub(s)]], info: `${fmt(num(v, "angle"), 1)}°` };
      },
    };
  }

  const jointLabels = (bx: BoxOut[]) => G.runJoints(bx).map((j) => ({ at: j.at, bad: Math.abs(j.bump) > 0.04 || j.gap > 0.03, text: `${fmt(j.angle, 1)}°${j.gap > 0.03 ? ` · gap ${fmt(j.gap)}` : ""}${Math.abs(j.bump) > 0.04 ? ` · ${j.bump > 0 ? "step up" : "drop"} ${fmt(Math.abs(j.bump))}` : ""}` }));
  function joints(): ToolSpec | null {
    const src = blocks();
    if (!need(src.length >= 2, "Select 2 or more slabs.")) return null;
    const bx = src.slice(0, 200).map((o) => ctx.box(o)!);
    return {
      id: "joints", title: "Check Slab Joints", label: "", readOnly: true, defaults: {}, params: [],
      help: "Red: bump or gap",
      compute: () => { const labels = jointLabels(bx), bad = labels.filter((l) => l.bad).length; return { objects: [], labels, info: bad ? `${bad} of ${labels.length} joints need work` : `All ${labels.length} joints are clean` }; },
    };
  }
  function even(): ToolSpec | null {
    const src = blocks();
    if (!need(src.length >= 3, "Select 3 or more slabs in a row.")) return null;
    const bx = src.map((o) => ctx.box(o)!);
    const worst = (r: BoxOut[]) => Math.max(...G.runJoints(r).map((j) => Math.max(Math.abs(j.bump), j.gap)));
    const before = worst(bx);
    return {
      id: "even", title: "Smooth Slabs", label: "Smooth", apply: "Smooth",
      help: "Ends stay put · Wheel: amount",
      defaults: { amount: 100 },
      params: [{ key: "amount", label: "Amount (%)", kind: "num", step: 10, min: 0, max: 100 }],
      wheel: { plain: ["amount", 10] },
      done: (n) => `Smoothed ${n} slabs`,
      compute: (v) => { const out = G.evenOut(bx, num(v, "amount") / 100); return { objects: out.map((b, i) => like(b, src[i]!, src[i]!.id)), replace: src.map((o) => o.id), labels: src.length <= 60 ? jointLabels(out) : [], info: `Worst step ${fmt(before)} → ${fmt(worst(out))}` }; },
    };
  }

  function array(): ToolSpec | null {
    const src = sel();
    if (!need(src.length > 0, "Select what to copy.")) return null;
    const bb = bounds(src), c = bb.getCenter(new THREE.Vector3()), base = new THREE.Vector3(c.x, bb.min.y, c.z);
    const act = src[src.length - 1]!, q0 = toThreeQuat(act.rotation).normalize();
    const one = src.length === 1 ? ctx.box(act) : null;
    const size = one ? one.size : bb.getSize(new THREE.Vector3());
    const wide = Math.round(Math.max(0.1, size.x) * 100) / 100;
    return {
      id: "array", title: "Row or Circle", label: "Copies",
      help: "Wheel: count",
      defaults: { layout: "line", count: 5, dx: wide, dy: 0, dz: 0, own: true, each: 0, radius: Math.round(Math.max(size.x, size.z) * 200) / 100, arc: 360, ring: "flat", face: true, jt: 0, js: 0, seed: 1 },
      params: [
        { key: "layout", label: "Layout", kind: "sel", options: [["line", "Row"], ["circle", "Circle"]] },
        { key: "count", label: "Copies", kind: "num", step: 1, min: 1, max: 1000 },
        { key: "dx", label: "Step X", kind: "num", step: 0.1, show: (v) => v.layout === "line" }, { key: "dy", label: "Step Up", kind: "num", step: 0.1, show: (v) => v.layout === "line" }, { key: "dz", label: "Step Z", kind: "num", step: 0.1, show: (v) => v.layout === "line" },
        { key: "own", label: "Along Its Own Axes", kind: "bool", show: (v) => v.layout === "line", adv: true },
        { key: "each", label: "Turn Each (°)", kind: "num", step: 1, show: (v) => v.layout === "line", adv: true },
        { key: "radius", label: "Radius", kind: "num", step: 0.5, min: 0, show: (v) => v.layout === "circle" }, { key: "arc", label: "Degrees", kind: "num", step: 15, min: -360, max: 360, show: (v) => v.layout === "circle" },
        { key: "ring", label: "Circle", kind: "sel", options: [["flat", "Flat"], ["front", "Standing, Facing You"], ["side", "Standing, Side On"]], show: (v) => v.layout === "circle" }, { key: "face", label: "Turn With Circle", kind: "bool", show: (v) => v.layout === "circle", adv: true },
        { key: "jt", label: "Random Tilt (°)", kind: "num", step: 1, min: 0, max: 90, adv: true }, { key: "js", label: "Random Size (%)", kind: "num", step: 5, min: 0, max: 90, adv: true },
      ],
      wheel: { plain: ["count", 1], shift: ["count", 5] },
      buttons: [{ text: "Shuffle", run: (v) => { v.seed = ((v.seed as number) ?? 1) + 1; } }],
      compute: (v) => {
        const n = Math.round(num(v, "count")), rnd = G.seeded(num(v, "seed")), out: LevelObject[] = [];
        const wob = () => { const t = THREE.MathUtils.degToRad(num(v, "jt")); return { q: new THREE.Quaternion().setFromEuler(new THREE.Euler((rnd() - 0.5) * 2 * t, 0, (rnd() - 0.5) * 2 * t)), k: 1 + ((rnd() - 0.5) * 2 * num(v, "js")) / 100 }; };
        if (v.layout === "line") {
          const step = new THREE.Vector3(-num(v, "dx"), num(v, "dy"), num(v, "dz")); if (v.own) step.applyQuaternion(q0);
          for (let i = 1; i <= n; i++) { const w = wob(), dq = w.q.multiply(new THREE.Quaternion().setFromAxisAngle(threeAxis(1), -THREE.MathUtils.degToRad(num(v, "each") * i))); for (const o of src) out.push(moved(o, base, base.clone().addScaledVector(step, i), dq, w.k)); }
        } else {
          const a = ahead(), up = new THREE.Vector3(0, 1, 0), side = new THREE.Vector3().crossVectors(a, up);
          const ax = v.ring === "flat" ? up : v.ring === "front" ? a : side, toC = v.ring === "flat" ? a : up.clone().negate();
          const center = c.clone().addScaledVector(toC, num(v, "radius")), arc = num(v, "arc"), full = Math.abs(Math.abs(arc) - 360) < 1e-6;
          for (let i = 1; i <= n; i++) { const dq = new THREE.Quaternion().setFromAxisAngle(ax, (THREE.MathUtils.degToRad(arc) * i) / (full ? n + 1 : n)), w = wob(); const at = c.clone().sub(center).applyQuaternion(dq).add(center); for (const o of src) out.push(moved(o, c, at, w.q.multiply(v.face ? dq : new THREE.Quaternion()), w.k)); }
        }
        return { objects: out, copiesOf: src.map((o) => o.id), info: `${n} cop${n === 1 ? "y" : "ies"}${src.length > 1 ? ` of ${src.length} objects` : ""} · ${out.length} new` };
      },
    };
  }

  function path(): ToolSpec | null {
    const src = sel();
    if (!need(src.length > 0, "Select what to repeat.")) return null;
    const bb = bounds(src), c = bb.getCenter(new THREE.Vector3()), base = new THREE.Vector3(c.x, bb.min.y, c.z), size = bb.getSize(new THREE.Vector3());
    const ids = new Set(src.map((o) => o.id));
    const cl = clicks({ exclude: () => ids, first: () => base, ground: () => true });
    const single = src.length === 1 && ctx.isBlock(src[0]!.prefab) ? ctx.box(src[0]!) : null;
    const long = single ? Math.max(single.size.x, single.size.z) : Math.max(size.x, size.z);
    return {
      id: "path", title: "Along a Path", label: "Along a path",
      help: "Click points · Ctrl: 90° · Backspace: undo point",
      defaults: { mode: "copies", spacing: Math.round(long * 100) / 100, smooth: true, face: true, ground: true, jt: 0, js: 0, seed: 1 },
      params: [
        ...(single ? [{ key: "mode", label: "Pieces", kind: "sel" as const, options: [["copies", "Copies"], ["join", "Joined"]] as [string, string][] }] : []),
        { key: "spacing", label: "Spacing", kind: "num", step: 0.5, min: 0.05 },
        { key: "smooth", label: "Curved", kind: "bool" }, { key: "ground", label: "Follow the Ground", kind: "bool", adv: true },
        { key: "face", label: "Turn Along Path", kind: "bool", show: (v) => v.mode !== "join", adv: true },
        { key: "jt", label: "Random Tilt (°)", kind: "num", step: 1, min: 0, max: 90, show: (v) => v.mode !== "join", adv: true }, { key: "js", label: "Random Size (%)", kind: "num", step: 5, min: 0, max: 90, show: (v) => v.mode !== "join", adv: true },
      ],
      wheel: { plain: ["spacing", 0.25], shift: ["spacing", 1] },
      buttons: [{ text: "Shuffle", run: (v) => { v.seed = ((v.seed as number) ?? 1) + 1; } }],
      onClick: (e) => cl.click(e), onMove: (e) => cl.move(e), back: () => cl.back(), settle: () => cl.settle(),
      compute: (v) => {
        const line = cl.line();
        if (line.length < 2) return { objects: [], dots: line, info: "Click where it goes" };
        const pts = G.pathCurve(line, !!v.smooth), total = G.pathLength(pts), sp = Math.max(0.05, num(v, "spacing"));
        const n = Math.min(1500, Math.max(1, Math.round(total / sp)));
        const lift = base.y - (ctx.groundAt(base.x, base.z) ?? base.y);
        const fix = (p: V) => { if (v.ground) { const g = ctx.groundAt(p.x, p.z); if (g !== null) p.y = g + lift; } return p; };
        const out: LevelObject[] = [], rnd = G.seeded(num(v, "seed"));
        if (single && v.mode === "join") {
          const legs = v.smooth ? [pts] : line.slice(1).map((p, i) => [line[i]!, p]);
          const seq = legs.flatMap((l, i) => G.samplePath(l, Math.max(1, Math.round(G.pathLength(l) / sp))).slice(i ? 1 : 0)).slice(0, 1500).map((s) => fix(s.p.clone()));
          const up = new THREE.Vector3(0, 1, 0), q = new THREE.Quaternion(), flat: BoxOut = { center: base.clone(), q, size: single.size.clone() };
          const kU = [0, 1, 2].reduce((a, k) => (Math.abs(G.axisOf(single, k).y) > Math.abs(G.axisOf(single, a).y) ? k : a), 0), rest = [0, 1, 2].filter((k) => k !== kU), kF = single.size.getComponent(rest[0]!) >= single.size.getComponent(rest[1]!) ? rest[0]! : rest[1]!;
          const fr = { kU, sU: 1 as const, kF, sF: 1 as const, u: up, f: up, r: up, L: single.size.getComponent(kF), W: single.size.getComponent(rest.find((k) => k !== kF)!), t: single.size.getComponent(kU) };
          for (let i = 0; i + 1 < seq.length; i++) {
            const d = seq[i + 1]!.clone().sub(seq[i]!); if (d.length() < 0.02) continue;
            const bend = Math.max(...[seq[i - 1], seq[i + 2]].map((p, k) => (p ? d.angleTo(k ? p.clone().sub(seq[i + 1]!) : seq[i]!.clone().sub(p)) : 0)));
            out.push(like(G.slabAlong(seq[i]!.clone().addScaledVector(up, fr.t), seq[i + 1]!.clone().addScaledVector(up, fr.t), up, flat, fr, Math.min(d.length() / 2, (fr.W / 2) * Math.tan(Math.min(1.2, bend) / 2))), src[0]!));
          }
          return { objects: out, replace: [src[0]!.id], dots: line, info: `${out.length} pieces · ${fmt(total, 1)} long` };
        }
        const samples = G.samplePath(pts, n), yaw = (d: V) => Math.atan2(d.x, d.z), y0 = yaw(samples[0]!.dir);
        samples.slice(1).forEach((s) => {
          const t = THREE.MathUtils.degToRad(num(v, "jt")), k = 1 + ((rnd() - 0.5) * 2 * num(v, "js")) / 100;
          const dq = new THREE.Quaternion().setFromEuler(new THREE.Euler((rnd() - 0.5) * 2 * t, 0, (rnd() - 0.5) * 2 * t)).multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), v.face ? yaw(s.dir) - y0 : 0));
          const p = fix(s.p.clone());
          for (const o of src) out.push(moved(o, base, p, dq, k));
        });
        const drawn = pts.length > 200 ? pts.filter((_, i) => i % 3 === 0) : pts;
        return { objects: out, copiesOf: src.map((o) => o.id), dots: line, lines: drawn.slice(1).map((p, i) => [drawn[i]!, p]), info: `${n} copies · every ${fmt(total / n)} · ${fmt(total, 1)} long` };
      },
    };
  }

  function wire(): ToolSpec {
    const cl = clicks({ corner: true });
    return {
      id: "wire", title: "Wire, Rail or Pipe", label: "Wire",
      help: "Click points · Ctrl: 90° · Wheel: sag · Backspace: undo point",
      defaults: { width: 0.08, sag: 1, curve: false, pieces: 8, plates: 1, lift: 0, type: "1", color: "black" },
      params: [
        { key: "width", label: "Thickness", kind: "num", step: 0.02, min: 0.05, max: 20 },
        { key: "curve", label: "Curved", kind: "bool" }, { key: "sag", label: "Sag", kind: "num", step: 0.1, min: 0, show: (v) => !v.curve },
        { key: "pieces", label: "Pieces per Span", kind: "num", step: 1, min: 1, max: 60, adv: true },
        { key: "plates", label: "Shape", kind: "sel", options: [["1", "Square"], ["3", "Round"], ["6", "Rounder"], ["12", "Very Round"]] },
        { key: "lift", label: "Height Above Click", kind: "num", step: 0.1, adv: true },
        { key: "type", label: "Slides Like", kind: "sel", options: [["1", "Nothing"], ["2", "Slide"], ["3", "Box"], ["4", "Rail"]] },
        { key: "color", label: "Color", kind: "sel", options: COLOR_OPTS },
      ],
      wheel: { plain: ["sag", 0.1], shift: ["width", 0.02] },
      onClick: (e) => cl.click(e), onMove: (e) => cl.move(e), back: () => cl.back(), settle: () => cl.settle(),
      compute: (v) => {
        const line = cl.line().map((p) => p.clone().add(new THREE.Vector3(0, num(v, "lift"), 0)));
        if (line.length < 2) return { objects: [], dots: line, info: "Click the first point" };
        const n = Math.round(num(v, "pieces"));
        const pts = v.curve ? G.samplePath(G.pathCurve(line, true), Math.min(1000, n * (line.length - 1))).map((s) => s.p) : G.hangWire(line, num(v, "sag"), num(v, "sag") > 0 ? n : 1);
        const w = num(v, "width"), m = Number(v.plates);
        const objects = G.tube(pts, w, m, w * 0.08).map((b) => { b.size.x = Math.max(0.05, b.size.x); b.size.y = Math.max(0.05, b.size.y); return made(b, CONCRETE, COLORS[v.color as string]!, Number(v.type)); }).filter((o): o is LevelObject => !!o);
        return { objects, dots: line, lines: cl.guides().map((l) => l.map((p) => p.clone().add(new THREE.Vector3(0, num(v, "lift"), 0))) as [V, V]), info: `${objects.length} pieces · ${fmt(G.pathLength(pts), 1)} long` };
      },
    };
  }

  function chunks(): ToolSpec | null {
    const src = blocks();
    if (!need(src.length > 0, "Select snow or concrete blocks.")) return null;
    const bx = src.slice(0, 400).map((o) => ctx.box(o)!), edges = G.outerTopEdges(bx), o0 = src[0]!;
    const total = edges.reduce((s, e) => s + e.a.distanceTo(e.b), 0);
    return {
      id: "scatter", title: "Snow Chunks", label: "Snow chunks",
      help: "Wheel: amount",
      defaults: { per: 1.5, min: 0.5, max: 1.1, spread: 0.6, foot: false, snow: true, seed: 1 },
      params: [
        { key: "per", label: "Per Meter", kind: "num", step: 0.25, min: 0.05, max: 20 }, { key: "min", label: "Smallest", kind: "num", step: 0.1, min: 0.05 }, { key: "max", label: "Biggest", kind: "num", step: 0.1, min: 0.05 },
        { key: "spread", label: "Spread", kind: "num", step: 0.1, min: 0, adv: true }, { key: "foot", label: "On the Ground", kind: "bool", adv: true }, { key: "snow", label: "Use Snow", kind: "bool", adv: true },
      ],
      wheel: { plain: ["per", 0.25], shift: ["max", 0.1] },
      buttons: [{ text: "Shuffle", run: (v) => { v.seed = ((v.seed as number) ?? 1) + 1; } }],
      compute: (v) => {
        const objects = G.scatter(edges, { perUnit: num(v, "per"), min: num(v, "min"), max: num(v, "max"), spread: num(v, "spread"), seed: num(v, "seed"), foot: !!v.foot }, ctx.groundAt).map((b) => {
          const prefab = v.snow ? CUBE : o0.prefab, lb = ctx.localBox(prefab);
          if (lb) b.size.max(lb.getSize(new THREE.Vector3()).multiplyScalar(0.05)); // the smallest size the game's own editor makes
          return made(b, prefab, v.snow ? null : o0.color, v.snow ? 0 : o0.concreteType);
        }).filter((o): o is LevelObject => !!o);
        return { objects, info: `${objects.length} chunks along ${fmt(total, 1)}` };
      },
    };
  }

  function measure(): ToolSpec {
    const cl = clicks({ corner: true });
    return {
      id: "measure", title: "Measure", label: "", readOnly: true, defaults: {}, params: [],
      help: "Click points · Ctrl: 90° · Backspace: undo point",
      onClick: (e) => cl.click(e), onMove: (e) => cl.move(e), back: () => cl.back(), settle: () => cl.settle(),
      compute: () => {
        const p = cl.line(); let total = 0;
        const labels = p.slice(1).map((b, i) => { const a = p[i]!, d = b.clone().sub(a), flat = Math.hypot(d.x, d.z); total += d.length(); return { at: a.clone().add(b).multiplyScalar(0.5), text: `${fmt(d.length())} · ${fmt(d.y)} up · ${fmt(THREE.MathUtils.radToDeg(Math.atan2(d.y, flat)), 1)}°` }; });
        return { objects: [], dots: p, lines: p.slice(1).map((b, i) => [p[i]!, b]), labels, info: p.length < 2 ? "Click the first point" : `${fmt(total)} in all` };
      },
    };
  }

  /** Click something to copy its color and type onto the selection. */
  function eyedropper(use: (o: LevelObject) => void): ToolSpec | null {
    if (!need(sel().length > 0, "Select something first.")) return null;
    return { id: "eyedropper", title: "Pick a Color", label: "", readOnly: true, defaults: {}, params: [], help: "Click an object", compute: () => ({ objects: [] }),
      onClick: (e) => { const hit = ctx.surface(e); const o = hit?.index === undefined ? null : ctx.objects()[hit.index]; if (o) use(o); } };
  }

  /** `cut` does the actual cutting (shared with the instant version); this adds the red preview, swap and keep. */
  function subtract(cut: (cutterId: number, ids: number[]) => CutResult | string): ToolSpec | null {
    const all = blocks(), first = new Map<number, LevelObject>();
    for (const o of all) { const k = Math.min(...ctx.unit(o)), was = first.get(k); first.delete(k); first.set(k, was ?? o); } // one per shape, last picked last
    const src = [...first.values()];
    if (!need(src.length >= 2, "Select the wall and the block that cuts it.")) return null;
    let k = src.length - 1;
    return {
      id: "subtract", title: "Cut a Hole", label: "Cut a hole", apply: "Cut", lineColor: 0xff4d4d,
      help: "Red gets cut out",
      defaults: { keep: false }, params: [{ key: "keep", label: "Keep Cutter", kind: "bool" }],
      buttons: [{ text: "Swap", title: "Cut with another block", run: () => { k = (k + src.length - 1) % src.length; } }],
      done: (n) => `Cut into ${n} blocks`,
      compute: (v): Result => {
        const c = src[k]!, r = cut(c.id, src.filter((o) => o !== c).flatMap((o) => ctx.unit(o))), lines = ctx.segments(c) ?? edgesOf(ctx.box(c)!);
        if (typeof r === "string") return { objects: [], lines, info: r };
        return { objects: r.added, replace: v.keep ? r.targets : [...r.targets, ...r.cutter], keep: r.keep, lines, info: `${r.targets.length} block${r.targets.length > 1 ? "s become" : " becomes"} ${r.added.length}` };
      },
    };
  }
  return { fan, chain, join, hinge, joints, even, array, path, wire, chunks, measure, subtract, eyedropper };
}
