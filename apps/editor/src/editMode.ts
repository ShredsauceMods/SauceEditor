import * as THREE from "three";
import type { Param, Vals } from "./toolPanel";
import { LineSegments2 } from "three/examples/jsm/lines/LineSegments2.js";
import { LineSegmentsGeometry } from "three/examples/jsm/lines/LineSegmentsGeometry.js";
import { LineMaterial } from "three/examples/jsm/lines/LineMaterial.js";
import { EditMesh, faceKey, edgeKey, type MFace, type Snapshot } from "./geom/editMesh";
import { insetPolygon } from "./geom/editMesh";
import { stepSnap } from "./snapping";
import { threeAxis, fromThreePos, toThreePos } from "./coords";

/**
 * Edit mode: reshape selected blocks like in Blender (edges and faces), then turn the result back
 * into the game's boxes when you leave (Tab / Done).
 */

type V = THREE.Vector3;
export type SelMode = "edge" | "face";

export interface EditCtx {
  scene: THREE.Scene;
  camera: THREE.PerspectiveCamera;
  canvas: HTMLCanvasElement;
  rayFrom(e: { clientX: number; clientY: number }): THREE.Raycaster;
  toScreen(v: V): THREE.Vector2;
  hint(text: string | null): void;
  status(msg: string): void;
  snapping(): boolean;
  snapStep(): number;
  rotateStep(): number;
  localAxes(): boolean;
  lastMouse: THREE.Vector2;
  changed(): void; // selection or shape changed (refresh buttons)
  done(op: ShapeOp): void; // an operation finished: its numbers can still be changed
  pieces(mesh: EditMesh, ready: (blocks: number) => void): void; // work out the blocks in the background
}

/** What was just done to the shape, as numbers. */
export interface ShapeOp { title: string; params: Param[]; values: Vals }
type ModalKind = "move" | "rotate" | "scale" | "extrude" | "inset" | "bevel" | "slide" | "cutslide";
interface Modal {
  kind: ModalKind;
  before: Snapshot;
  verts: number[];
  orig: Map<number, V>;
  pivot: V;
  normal: V; // selection's "local" up (face normal / average of an edge's faces)
  side: V; // a second local axis (edge direction)
  startMouse: THREE.Vector2;
  typed: string;
  axis: number | "n" | null; // global axis 0..2 (Unity numbering), "n" = along normal / local
  alongNormal: boolean; // face drag: move along the normal by default
  fromDrag: boolean;
  label: string;
  extra?: Record<string, unknown>;
}

const ORANGE = 0xff9f1c, HOVER = 0xfff1b8, CUT = 0xffe066;

export class EditSession {
  readonly group = new THREE.Group();
  selMode: SelMode = "face";
  selEdges = new Set<string>();
  selFaces = new Set<string>();
  hoverKey: string | null = null;
  tool: "select" | "cut" = "select";
  cutCount = 1;
  modal: Modal | null = null;
  private undoStack: Snapshot[] = [];
  private redoStack: Snapshot[] = [];
  private triFace: { mesh: THREE.Mesh; map: number[] }[] = [];
  private lineMats: LineMaterial[] = [];
  private down: { x: number; y: number; key: string | null; shift: boolean } | null = null;
  private cutHover: { a: number; b: number; t: number } | null = null;
  changedSinceEnter = false;
  private piecesTimer = 0;
  piecesCount = 0;

  constructor(readonly mesh: EditMesh, readonly src: number[], private ctx: EditCtx) {
    ctx.scene.add(this.group);
    this.redraw();
  }

  dispose(): void {
    this.ctx.scene.remove(this.group);
    this.clearGroup();
    clearTimeout(this.piecesTimer);
  }

  // ---------- history ----------
  private push(): void {
    this.stamp++;
    this.undoStack.push(this.mesh.snapshot());
    if (this.undoStack.length > 100) this.undoStack.shift();
    this.redoStack = [];
    this.changedSinceEnter = true;
  }
  undo(redo = false): boolean {
    const from = redo ? this.redoStack : this.undoStack, to = redo ? this.undoStack : this.redoStack;
    const s = from.pop();
    if (!s) return false;
    this.stamp++;
    to.push(this.mesh.snapshot());
    this.mesh.restore(s);
    this.validateSelection();
    this.afterShapeChange();
    return true;
  }
  get canUndo(): boolean { return this.undoStack.length > 0; }
  get canRedo(): boolean { return this.redoStack.length > 0; }
  /** Changes with every step, undo and click, so the last operation is only adjustable until then. */
  stamp = 0;
  recount(): void { this.afterShapeChange(); }

  // ---------- selection ----------
  setSelMode(m: SelMode): void {
    if (this.selMode === m) return;
    // carry the selection over: faces -> their edges, edges -> faces whose edges are all selected
    if (m === "edge") {
      const keys = new Set<string>();
      for (const k of this.selFaces) { const f = this.mesh.face(k); if (f) f.idx.forEach((a, i) => keys.add(edgeKey(a, f.idx[(i + 1) % f.idx.length]!))); }
      this.selEdges = keys;
    } else {
      this.selFaces = new Set(this.mesh.faces.filter((f) => f.idx.every((a, i) => this.selEdges.has(edgeKey(a, f.idx[(i + 1) % f.idx.length]!)))).map((f) => f.key));
    }
    this.selMode = m;
    this.redraw();
    this.ctx.changed();
  }
  selectedVerts(): number[] {
    const s = new Set<number>();
    if (this.selMode === "face") for (const k of this.selFaces) this.mesh.face(k)?.idx.forEach((i) => s.add(i));
    else for (const k of this.selEdges) { const e = this.mesh.edge(k); if (e) { s.add(e.a); s.add(e.b); } }
    return [...s];
  }
  get selectionCount(): number { return this.selMode === "face" ? this.selFaces.size : this.selEdges.size; }
  selectAll(on: boolean): void {
    if (this.selMode === "face") this.selFaces = new Set(on ? this.mesh.faces.map((f) => f.key) : []);
    else this.selEdges = new Set(on ? this.mesh.edges.map((e) => e.key) : []);
    this.redraw(); this.ctx.changed();
  }
  private validateSelection(): void {
    this.selFaces = new Set([...this.selFaces].filter((k) => this.mesh.face(k)));
    this.selEdges = new Set([...this.selEdges].filter((k) => this.mesh.edge(k)));
  }
  private selectPoints(pointsList: V[][]): void {
    // select faces/edges by corner positions (after operations that renumber points)
    const near = (a: V, b: V) => a.distanceTo(b) < 1e-3;
    if (this.selMode === "face") {
      this.selFaces = new Set(this.mesh.faces.filter((f) => pointsList.some((P) => P.length === f.idx.length && P.every((p) => f.idx.some((i) => near(this.mesh.verts[i]!, p))))).map((f) => f.key));
    } else {
      this.selEdges = new Set(this.mesh.edges.filter((e) => pointsList.some((P) => P.length === 2 && P.every((p) => near(this.mesh.verts[e.a]!, p) || near(this.mesh.verts[e.b]!, p)))).map((e) => e.key));
    }
  }

  /** Normal and a side direction for the selection (for "local" moves and the gizmo). */
  selectionFrame(): { pivot: V; normal: V; side: V } {
    const vs = this.selectedVerts();
    const pivot = new THREE.Vector3();
    for (const v of vs) pivot.add(this.mesh.verts[v]!);
    pivot.multiplyScalar(1 / Math.max(1, vs.length));
    const normal = new THREE.Vector3(), side = new THREE.Vector3();
    if (this.selMode === "face") {
      for (const k of this.selFaces) { const f = this.mesh.face(k); if (f) normal.add(f.n); }
      const f0 = this.mesh.face([...this.selFaces][0] ?? "");
      if (f0) side.subVectors(this.mesh.verts[f0.idx[1]!]!, this.mesh.verts[f0.idx[0]!]!);
    } else {
      for (const k of this.selEdges) {
        const e = this.mesh.edge(k);
        if (!e) continue;
        for (const fi of e.faces) normal.add(this.mesh.faces[fi]!.n);
        if (side.lengthSq() === 0) side.subVectors(this.mesh.verts[e.b]!, this.mesh.verts[e.a]!);
      }
    }
    if (normal.lengthSq() < 1e-9) normal.set(0, 1, 0);
    normal.normalize();
    side.addScaledVector(normal, -side.dot(normal));
    if (side.lengthSq() < 1e-9) side.set(1, 0, 0).addScaledVector(normal, -normal.x);
    side.normalize();
    return { pivot, normal, side };
  }
  frameQuat(): THREE.Quaternion {
    const { normal, side } = this.selectionFrame();
    const z = new THREE.Vector3().crossVectors(side, normal).normalize();
    return new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(side, normal, z));
  }

  // ---------- picking ----------
  pickFace(e: { clientX: number; clientY: number }): { face: MFace; point: V } | null {
    const r = this.ctx.rayFrom(e);
    const hits = r.intersectObjects(this.triFace.map((t) => t.mesh), false);
    for (const h of hits) {
      const t = this.triFace.find((x) => x.mesh === h.object);
      if (!t || h.faceIndex == null) continue;
      const fi = t.map[h.faceIndex];
      if (fi == null) continue;
      return { face: this.mesh.faces[fi]!, point: h.point };
    }
    return null;
  }
  pickEdge(e: { clientX: number; clientY: number }, maxPx = 12): string | null {
    const m = new THREE.Vector2(e.clientX, e.clientY);
    const cands: { key: string; d: number; mid: V }[] = [];
    for (const ed of this.mesh.edges) {
      const a = this.mesh.verts[ed.a]!, b = this.mesh.verts[ed.b]!;
      const sa = this.ctx.toScreen(a), sb = this.ctx.toScreen(b);
      const ab = sb.clone().sub(sa);
      const t = ab.lengthSq() > 1e-6 ? Math.min(1, Math.max(0, m.clone().sub(sa).dot(ab) / ab.lengthSq())) : 0;
      const d = sa.clone().addScaledVector(ab, t).distanceTo(m);
      if (d <= maxPx) cands.push({ key: ed.key, d, mid: a.clone().lerp(b, t) });
    }
    cands.sort((x, y) => x.d - y.d);
    // first one that isn't hidden behind the shape
    for (const c of cands) {
      const camPos = this.ctx.camera.position;
      const dir = c.mid.clone().sub(camPos);
      const dist = dir.length();
      const rc = new THREE.Raycaster(camPos, dir.normalize(), 0, dist - Math.max(0.02, dist * 0.002));
      if (!rc.intersectObjects(this.triFace.map((t) => t.mesh), false).length) return c.key;
    }
    return null;
  }

  // ---------- drawing ----------
  private clearGroup(): void {
    this.group.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.geometry) m.geometry.dispose();
      const mat = m.material as THREE.Material | THREE.Material[] | undefined;
      if (Array.isArray(mat)) mat.forEach((x) => x.dispose()); else mat?.dispose();
    });
    this.group.clear();
    this.triFace = [];
    this.lineMats = [];
  }
  resize(w: number, h: number): void { for (const m of this.lineMats) m.resolution.set(w, h); }

  redraw(): void {
    this.clearGroup();
    const M = this.mesh;
    // one mesh per cell, colored like its blocks
    const byCell = new Map<number, number[]>();
    M.faces.forEach((f, i) => byCell.set(f.cell, [...(byCell.get(f.cell) ?? []), i]));
    for (const [ci, fis] of byCell) {
      const pos: number[] = [], map: number[] = [];
      for (const fi of fis) {
        const f = M.faces[fi]!;
        for (let k = 1; k + 1 < f.idx.length; k++) {
          for (const i of [f.idx[0]!, f.idx[k]!, f.idx[k + 1]!]) { const p = M.verts[i]!; pos.push(p.x, p.y, p.z); }
          map.push(fi);
        }
      }
      const g = new THREE.BufferGeometry();
      g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
      g.computeVertexNormals();
      const c = M.cells[ci]!.style.color;
      const color = new THREE.Color().setRGB(c?.[0] ?? 0.85, c?.[1] ?? 0.85, c?.[2] ?? 0.85, THREE.SRGBColorSpace);
      const mesh = new THREE.Mesh(g, new THREE.MeshStandardMaterial({ color, flatShading: true, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1 }));
      this.group.add(mesh);
      this.triFace.push({ mesh, map });
    }
    // all edges, thin and dark
    const ep: number[] = [];
    for (const e of M.edges) { const a = M.verts[e.a]!, b = M.verts[e.b]!; ep.push(a.x, a.y, a.z, b.x, b.y, b.z); }
    const eg = new THREE.BufferGeometry();
    eg.setAttribute("position", new THREE.Float32BufferAttribute(ep, 3));
    this.group.add(new THREE.LineSegments(eg, new THREE.LineBasicMaterial({ color: 0x1d2330 })));
    // selection and hover
    const faceOverlay = (keys: Iterable<string>, color: number, opacity: number) => {
      const pos: number[] = [];
      for (const k of keys) {
        const f = M.face(k);
        if (!f) continue;
        for (let i = 1; i + 1 < f.idx.length; i++) for (const j of [f.idx[0]!, f.idx[i]!, f.idx[i + 1]!]) { const p = M.verts[j]!.clone().addScaledVector(f.n, 0.002); pos.push(p.x, p.y, p.z); }
      }
      if (!pos.length) return;
      const g = new THREE.BufferGeometry();
      g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
      const m = new THREE.Mesh(g, new THREE.MeshBasicMaterial({ color, transparent: true, opacity, side: THREE.DoubleSide, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 }));
      m.renderOrder = 5;
      this.group.add(m);
    };
    const thick = (segs: [V, V][], color: number, width: number, onTop = false) => {
      if (!segs.length) return;
      const g = new LineSegmentsGeometry();
      g.setPositions(segs.flatMap(([a, b]) => [a.x, a.y, a.z, b.x, b.y, b.z]));
      const mat = new LineMaterial({ color, linewidth: width, depthTest: !onTop, transparent: onTop });
      const r = this.ctx.canvas.getBoundingClientRect();
      mat.resolution.set(r.width, r.height);
      this.lineMats.push(mat);
      const l = new LineSegments2(g, mat);
      l.renderOrder = onTop ? 20 : 6;
      this.group.add(l);
    };
    const edgeSegs = (keys: Iterable<string>) => [...keys].map((k) => M.edge(k)).filter((e) => !!e).map((e) => [M.verts[e!.a]!, M.verts[e!.b]!] as [V, V]);
    const faceEdges = (keys: Iterable<string>) => {
      const out: [V, V][] = [];
      for (const k of keys) { const f = M.face(k); if (f) f.idx.forEach((a, i) => out.push([M.verts[a]!, M.verts[f.idx[(i + 1) % f.idx.length]!]!])); }
      return out;
    };
    if (this.selMode === "face") {
      faceOverlay(this.selFaces, ORANGE, 0.45);
      thick(faceEdges(this.selFaces), ORANGE, 3);
      if (this.hoverKey && !this.selFaces.has(this.hoverKey) && this.tool === "select" && !this.modal) { faceOverlay([this.hoverKey], HOVER, 0.3); thick(faceEdges([this.hoverKey]), HOVER, 2); }
    } else {
      thick(edgeSegs(this.selEdges), ORANGE, 5);
      if (this.hoverKey && !this.selEdges.has(this.hoverKey) && this.tool === "select" && !this.modal) thick(edgeSegs([this.hoverKey]), HOVER, 4);
    }
    // loop cut preview
    if (this.tool === "cut" && this.cutHover && !this.modal) {
      const segs: [V, V][] = [];
      for (const loop of this.cutLoops()) loop.forEach((p, i) => segs.push([p, loop[(i + 1) % loop.length]!]));
      thick(segs, CUT, 3, true);
      const e = [M.verts[this.cutHover.a]!, M.verts[this.cutHover.b]!] as [V, V];
      thick([e], HOVER, 4);
    }
    if (this.modal?.kind === "cutslide") {
      const segs: [V, V][] = [];
      for (const loop of this.cutLoops()) loop.forEach((p, i) => segs.push([p, loop[(i + 1) % loop.length]!]));
      thick(segs, CUT, 3, true);
    }
    if (this.modal?.kind === "inset" && this.modal.extra?.inner) {
      const inner = this.modal.extra.inner as V[];
      thick(inner.map((p, i) => [p, inner[(i + 1) % inner.length]!] as [V, V]), CUT, 3, true);
    }
  }

  // ---------- loop cut ----------
  private cutPlanes(): { n: V; d: number; start: number }[] {
    const h = this.cutHover;
    if (!h) return [];
    const A = this.mesh.verts[h.a]!, B = this.mesh.verts[h.b]!;
    const n = B.clone().sub(A).normalize();
    const start = this.mesh.cellsWith([h.a, h.b])[0] ?? this.mesh.cells.findIndex((c) => c.v.includes(h.a));
    if (start < 0) return [];
    const ts = this.modal?.kind === "cutslide" || this.cutCount === 1 && h.t >= 0 ? [h.t >= 0 ? h.t : 0.5] : Array.from({ length: this.cutCount }, (_, k) => (k + 1) / (this.cutCount + 1));
    return ts.map((t) => ({ n, d: n.dot(A.clone().lerp(B, t)), start }));
  }
  private cutLoops(): V[][] { return this.cutPlanes().flatMap((p) => this.mesh.cutPreview(p.n, p.d, p.start)); }
  private applyCuts(): void {
    if (!this.cutPlanes().length) return;
    const h = { ...this.cutHover! }, before = this.mesh.snapshot();
    this.push();
    const one = h.t >= 0 && this.cutCount === 1;
    const run = (count: number, t: number): V[][] => { this.cutHover = { ...h, t: count === 1 ? t : -1 }; const was = this.cutCount; this.cutCount = count; const out = this.cutNow(); this.cutCount = was; return out; };
    const n = run(this.cutCount, h.t).length;
    this.ctx.hint(null);
    this.afterShapeChange();
    this.ctx.status(n ? "Cut" : "Nothing to cut there.");
    if (n) {
      this.last = { before, run: (v) => run(v.n as number, (v.t as number) / 100) };
      this.ctx.done({ title: "Loop Cut", params: [{ key: "n", label: "Cuts", kind: "num", step: 1, min: 1, max: 32 }, { key: "t", label: "Position", kind: "num", step: 5, min: 2, max: 98, unit: "%", show: (v) => v.n === 1 }], values: { n: this.cutCount, t: one ? Math.round(h.t * 1000) / 10 : 50 } });
    }
  }
  /** Make the cuts under the mouse and select the new edges. Returns those edges' ends. */
  private cutNow(): V[][] {
    const planes = this.cutPlanes();
    let n = 0;
    const A = this.mesh.verts[this.cutHover!.a]!.clone(), B = this.mesh.verts[this.cutHover!.b]!.clone();
    for (const p of planes) {
      // earlier cuts split the cells: start from the one this plane meets on the edge
      const at = A.clone().lerp(B, (p.d - p.n.dot(A)) / Math.max(1e-9, p.n.dot(B) - p.n.dot(A)));
      const start = this.mesh.cells.findIndex((c, ci) => new THREE.Box3().setFromPoints(c.v.map((i) => this.mesh.verts[i]!)).expandByScalar(1e-3).containsPoint(at) && this.mesh.cutCells(p.n, p.d, ci).size > 0);
      if (start >= 0) n += this.mesh.cut(p.n, p.d, start);
      this.mesh.rebuild();
    }
    this.cutHover = null;
    this.tool = "select"; // one cut at a time, like Blender: back to selecting
    if (!n) return [];
    // select the new cut edges so you can drag them straight away
    this.setSelMode("edge");
    const mine = this.mesh.edges.filter((e) => planes.some((p) => Math.abs(p.n.dot(this.mesh.verts[e.a]!) - p.d) < 1e-3 && Math.abs(p.n.dot(this.mesh.verts[e.b]!) - p.d) < 1e-3));
    this.selEdges = new Set(mine.map((e) => e.key));
    this.redraw();
    this.ctx.changed();
    return mine.map((e) => [this.mesh.verts[e.a]!.clone(), this.mesh.verts[e.b]!.clone()]);
  }
  setTool(t: "select" | "cut"): void {
    this.tool = t;
    this.cutHover = null;
    this.redraw();
    this.ctx.changed();
    if (t === "cut") this.ctx.hint(`Hover an edge · wheel: ${this.cutCount} cut${this.cutCount > 1 ? "s" : ""} · Esc to stop`);
    else this.ctx.hint(null);
  }
  wheel(deltaY: number): boolean {
    if (this.tool === "cut" && this.cutHover && !this.modal) {
      this.cutCount = Math.max(1, Math.min(32, this.cutCount + (deltaY < 0 ? 1 : -1)));
      this.cutHover.t = -1;
      this.redraw();
      this.ctx.hint(`${this.cutCount} cut${this.cutCount > 1 ? "s" : ""} · wheel for more · click to cut`);
      return true;
    }
    if (this.modal?.kind === "bevel") {
      const seg = Math.max(1, Math.min(12, ((this.modal.extra!.segments as number) ?? 1) + (deltaY < 0 ? 1 : -1)));
      this.modal.extra!.segments = seg;
      this.updateModal();
      return true;
    }
    return false;
  }

  // ---------- pointer ----------
  pointerMove(e: PointerEvent): void {
    if (this.modal) { this.updateModal(e); return; }
    if (this.down && Math.hypot(e.clientX - this.down.x, e.clientY - this.down.y) > 4 && this.down.key) {
      // drag a face along its normal, or an edge across the screen
      const start = new THREE.Vector2(this.down.x, this.down.y);
      this.down = null;
      this.startModal("move", { fromDrag: true, startMouse: start, alongNormal: this.selMode === "face" });
      return;
    }
    if (this.tool === "cut") {
      const key = this.pickEdge(e, 14);
      if (key) {
        const ed = this.mesh.edge(key)!;
        const t = this.cutCount === 1 ? this.edgeParam(ed.a, ed.b, e) : -1;
        this.cutHover = { a: ed.a, b: ed.b, t: t >= 0 ? Math.min(0.95, Math.max(0.05, t)) : -1 };
      } else this.cutHover = null;
      this.redraw();
      return;
    }
    const key = this.selMode === "face" ? this.pickFace(e)?.face.key ?? null : this.pickEdge(e);
    if (key !== this.hoverKey) { this.hoverKey = key; this.redraw(); }
  }
  /** Where along edge a→b the mouse is (0..1), snapped to the grid step if snapping. */
  private edgeParam(a: number, b: number, e: { clientX: number; clientY: number }): number {
    const A = this.mesh.verts[a]!, B = this.mesh.verts[b]!;
    const sa = this.ctx.toScreen(A), sb = this.ctx.toScreen(B);
    const ab = sb.clone().sub(sa);
    let t = ab.lengthSq() > 1 ? new THREE.Vector2(e.clientX, e.clientY).sub(sa).dot(ab) / ab.lengthSq() : 0.5;
    const L = A.distanceTo(B);
    if (this.ctx.snapping() && L > 0) { const step = this.ctx.snapStep() / L; if (step < 0.5) t = Math.round(t / step) * step; }
    return Math.min(1, Math.max(0, t));
  }
  pointerDown(e: PointerEvent): void {
    if (this.modal) { this.confirmModal(); return; }
    if (this.tool === "cut") {
      if (!this.cutHover) return;
      if (this.cutCount === 1) { this.startModal("cutslide", {}); this.updateModal(e); }
      else this.applyCuts();
      return;
    }
    const shift = e.shiftKey || e.ctrlKey || e.metaKey;
    let key: string | null = null;
    if (this.selMode === "face") key = this.pickFace(e)?.face.key ?? null;
    else key = this.pickEdge(e);
    if (key && e.altKey && this.selMode === "edge") {
      const loop = this.mesh.edgeLoop(key);
      this.selEdges = new Set(shift ? [...this.selEdges, ...loop] : loop);
      this.redraw(); this.ctx.changed();
      this.ctx.status(`Selected ${loop.length} edges`);
      return;
    }
    this.stamp++;
    const sel = this.selMode === "face" ? this.selFaces : this.selEdges;
    if (!key) { if (!shift) { sel.clear(); this.redraw(); this.ctx.changed(); } return; }
    if (shift) { if (sel.has(key)) sel.delete(key); else sel.add(key); }
    else if (!sel.has(key)) { sel.clear(); sel.add(key); }
    this.down = { x: e.clientX, y: e.clientY, key, shift };
    this.redraw();
    this.ctx.changed();
  }
  pointerUp(e: PointerEvent): void {
    if (this.down && !this.down.shift && this.down.key) {
      // plain click on an already-selected element with others: keep just that one
      const sel = this.selMode === "face" ? this.selFaces : this.selEdges;
      if (sel.size > 1) { sel.clear(); sel.add(this.down.key); this.redraw(); this.ctx.changed(); }
    }
    this.down = null;
    if (this.modal?.fromDrag) this.confirmModal();
    void e;
  }

  // ---------- modal operations ----------
  startModal(kind: ModalKind, opts: { fromDrag?: boolean; startMouse?: THREE.Vector2; alongNormal?: boolean; axis?: number | "n" | null } = {}): boolean {
    if (this.modal) return false;
    const before = this.mesh.snapshot();
    let verts = this.selectedVerts();
    const frame = this.selectionFrame();
    const extra: Record<string, unknown> = { wasFaces: [...this.selFaces], wasEdges: [...this.selEdges] };
    if (kind === "extrude") {
      if (this.selMode !== "face" || !this.selFaces.size) { this.ctx.status("Select a face first."); return false; }
      const faces = [...this.selFaces].map((k) => this.mesh.face(k)!).filter(Boolean);
      extra.keys = faces.map((f) => f.key);
      this.mesh.frozen = true;
      const caps = this.mesh.extrude(faces.map((f) => f.key), 0.01);
      this.mesh.rebuild();
      this.selFaces = new Set(caps.map((c) => faceKey(c)).filter((k) => this.mesh.face(k)));
      verts = caps.flat();
      extra.normals = new Map(caps.flatMap((c, i) => c.map((v) => [v, faces[i]!.n.clone()] as [number, V])));
      extra.base = new Map(caps.flatMap((c, i) => c.map((v, j) => [v, this.mesh.verts[faces[i]!.idx[j]!]!.clone()] as [number, V])));
    } else if (kind === "inset") {
      if (this.selMode !== "face" || this.selFaces.size !== 1) { this.ctx.status("Select one face first."); return false; }
      extra.face = [...this.selFaces][0];
      extra.phase = 1;
    } else if (kind === "bevel") {
      if (this.selMode !== "edge" || !this.selEdges.size) { this.ctx.status("Select an edge first."); return false; }
      extra.edges = [...this.selEdges].map((k) => { const e = this.mesh.edge(k)!; return [this.mesh.verts[e.a]!.clone(), this.mesh.verts[e.b]!.clone()]; });
      // how far the snow turns over this edge, to say how tight the round is
      const turns = [...this.selEdges].map((k) => this.mesh.edge(k)!).filter((e) => e.faces.length === 2).map((e) => e.faces.map((f) => this.mesh.faces[f]!.n)).filter(([a, b]) => a!.y > 0.5 && b!.y > 0.5).map(([a, b]) => THREE.MathUtils.radToDeg(a!.angleTo(b!)));
      extra.bend = Math.max(0, ...turns);
      extra.segments = extra.bend as number > 1 ? THREE.MathUtils.clamp(Math.round((extra.bend as number) / 5), 1, 12) : 1;
    } else if (kind === "slide") {
      if (this.selMode !== "edge" || !this.selEdges.size) { this.ctx.status("Select an edge first."); return false; }
    } else if (kind === "cutslide") {
      // nothing extra
    } else if (!verts.length) { this.ctx.status(this.selMode === "face" ? "Click a face first." : "Click an edge first."); return false; }
    const orig = new Map(verts.map((v) => [v, this.mesh.verts[v]!.clone()]));
    this.mesh.frozen = kind !== "bevel";
    this.modal = {
      kind, before, verts, orig, pivot: frame.pivot, normal: frame.normal, side: frame.side,
      startMouse: (opts.startMouse ?? this.ctx.lastMouse).clone(), typed: "", axis: opts.axis ?? null,
      alongNormal: !!opts.alongNormal, fromDrag: !!opts.fromDrag, label: "", extra,
    };
    this.hoverKey = null;
    this.updateModal();
    return true;
  }

  key(code: string, key: string): boolean {
    const m = this.modal;
    if (!m) return false;
    if (code === "Escape") { this.cancelModal(); return true; }
    if (code === "Enter" || code === "NumpadEnter" || code === "Space") { this.confirmModal(); return true; }
    if ((m.kind === "move" || m.kind === "rotate" || m.kind === "scale") && (code === "KeyX" || code === "KeyY" || code === "KeyZ")) {
      const a = { KeyX: 0, KeyY: 1, KeyZ: 2 }[code]!;
      m.axis = m.axis === a ? "n" : m.axis === "n" ? null : a;
      m.alongNormal = false;
      this.updateModal(); return true;
    }
    if (m.kind === "move" && code === "KeyN") { m.axis = m.axis === "n" ? null : "n"; m.alongNormal = false; this.updateModal(); return true; }
    if (code === "KeyG" && m.kind === "move" && this.selMode === "edge" && !m.fromDrag) {
      // G twice: edge slide (Blender)
      this.cancelModal();
      this.startModal("slide");
      return true;
    }
    if (m.kind === "bevel" && (key === "+" || key === "=" || key === "-")) {
      m.extra!.segments = Math.max(1, Math.min(12, (m.extra!.segments as number) + (key === "-" ? -1 : 1)));
      this.updateModal(); return true;
    }
    if (code === "Backspace") { m.typed = m.typed.slice(0, -1); this.updateModal(); return true; }
    if (/^[0-9]$/.test(key) || key === "." || (key === "-" && m.typed === "")) { m.typed += key; this.updateModal(); return true; }
    if (key === "-") { m.typed = m.typed.startsWith("-") ? m.typed.slice(1) : "-" + m.typed; this.updateModal(); return true; }
    return true; // swallow other keys while an operation is running
  }

  private worldPerPixel(at: V): number {
    const cam = this.ctx.camera;
    const dist = cam.position.distanceTo(at);
    return (2 * dist * Math.tan(THREE.MathUtils.degToRad(cam.fov / 2))) / this.ctx.canvas.clientHeight;
  }
  /** Mouse movement measured along a world direction through the pivot (world units). */
  private along(dir: V, m: Modal, mouse: THREE.Vector2): number {
    const s = this.ctx.toScreen(m.pivot.clone().add(dir)).sub(this.ctx.toScreen(m.pivot));
    return s.lengthSq() > 1e-6 ? mouse.clone().sub(m.startMouse).dot(s) / s.lengthSq() : 0;
  }
  private axisDir(m: Modal): V | null {
    if (m.axis === "n") return this.ctx.localAxes() || this.selMode === "face" ? m.normal.clone() : m.normal.clone();
    if (typeof m.axis === "number") return threeAxis(m.axis);
    return null;
  }

  updateModal(e?: PointerEvent): void {
    const m = this.modal;
    if (!m) return;
    const mouse = e ? new THREE.Vector2(e.clientX, e.clientY) : this.ctx.lastMouse.clone();
    const typed = m.typed !== "" && m.typed !== "-" && m.typed !== "." ? parseFloat(m.typed) : null;
    const snap = this.ctx.snapping();
    const step = this.ctx.snapStep();
    const fmt = (v: number) => (Math.round(v * 1000) / 1000).toString();
    const M = this.mesh;
    for (const [v, p] of m.orig) M.verts[v]?.copy(p);
    let label = "";

    if (m.kind === "move") {
      let delta: V;
      const axis = this.axisDir(m);
      // a typed distance with no axis picked pushes/pulls along the normal (it used to be ignored)
      const byNormal = m.alongNormal || (!axis && typed !== null);
      const dir = byNormal ? m.normal.clone() : axis;
      if (dir) {
        let amt = typed ?? this.along(dir, m, mouse);
        if (typed === null && snap) amt = stepSnap(amt, step);
        delta = dir.clone().multiplyScalar(amt);
        label = `Move ${byNormal || m.axis === "n" ? "along normal" : `${"XYZ"[m.axis as number]}`} ${fmt(amt)}`;
      } else {
        const per = this.worldPerPixel(m.pivot);
        const cam = this.ctx.camera;
        const right = new THREE.Vector3().setFromMatrixColumn(cam.matrixWorld, 0), up = new THREE.Vector3().setFromMatrixColumn(cam.matrixWorld, 1);
        const md = mouse.clone().sub(m.startMouse);
        delta = new THREE.Vector3().addScaledVector(right, md.x * per).addScaledVector(up, -md.y * per);
        if (snap) delta.set(stepSnap(delta.x, step), stepSnap(delta.y, step), stepSnap(delta.z, step));
        const u = fromThreePos(delta);
        label = `Move ${fmt(u[0])}, ${fmt(u[1])}, ${fmt(u[2])}`;
      }
      m.extra!.delta = delta.clone();
      for (const v of m.verts) M.verts[v]!.copy(m.orig.get(v)!).add(delta);
    } else if (m.kind === "scale") {
      const c = this.ctx.toScreen(m.pivot);
      const d0 = m.startMouse.distanceTo(c), d1 = mouse.distanceTo(c);
      let f = typed ?? (d0 > 1 ? d1 / d0 : 1);
      if (typed === null && snap) f = Math.max(0.1, stepSnap(f, 0.1));
      const dir = this.axisDir(m);
      m.extra!.f = f; m.extra!.dir = dir;
      for (const v of m.verts) {
        const off = m.orig.get(v)!.clone().sub(m.pivot);
        if (dir) off.addScaledVector(dir, off.dot(dir) * (f - 1)); else off.multiplyScalar(f);
        M.verts[v]!.copy(m.pivot).add(off);
      }
      label = `${this.selMode === "face" && !dir ? "Taper" : "Scale"} ×${fmt(f)}${dir ? ` along ${m.axis === "n" ? "normal" : "XYZ"[m.axis as number]}` : ""}`;
    } else if (m.kind === "rotate") {
      const c = this.ctx.toScreen(m.pivot);
      const a0 = Math.atan2(m.startMouse.y - c.y, m.startMouse.x - c.x), a1 = Math.atan2(mouse.y - c.y, mouse.x - c.x);
      const axis = this.axisDir(m) ?? this.ctx.camera.getWorldDirection(new THREE.Vector3()).negate();
      // follow the mouse from either side of the axis (typed degrees always match the game's numbers)
      const away = axis.dot(this.ctx.camera.position.clone().sub(m.pivot)) < 0;
      const flip = typeof m.axis === "number" ? !away : away;
      let deg = typed ?? THREE.MathUtils.radToDeg(a0 - a1) * (flip ? -1 : 1);
      if (typed === null && snap) deg = stepSnap(deg, this.ctx.rotateStep());
      const q = new THREE.Quaternion().setFromAxisAngle(axis, THREE.MathUtils.degToRad(deg) * (typeof m.axis === "number" ? -1 : 1));
      for (const v of m.verts) M.verts[v]!.copy(m.orig.get(v)!.clone().sub(m.pivot).applyQuaternion(q).add(m.pivot));
      m.extra!.deg = deg; m.extra!.axis = q.w < 1 ? new THREE.Vector3(q.x, q.y, q.z).normalize().multiplyScalar(deg < 0 !== (typeof m.axis === "number") ? -1 : 1) : null;
      label = `Rotate ${fmt(deg)}°`;
    } else if (m.kind === "extrude") {
      const normals = m.extra!.normals as Map<number, V>, base = m.extra!.base as Map<number, V>;
      let d = typed ?? this.along(m.normal, m, mouse);
      if (typed === null && snap) d = stepSnap(d, step);
      d = Math.max(0.01, d);
      for (const v of m.verts) M.verts[v]!.copy(base.get(v)!).addScaledVector(normals.get(v)!, d);
      m.extra!.d = d;
      label = `Extrude ${fmt(d)}`;
    } else if (m.kind === "inset") {
      const f = M.face(m.extra!.face as string);
      if (m.extra!.phase === 1 && f) {
        const c = M.faceCenter(f);
        const per = this.worldPerPixel(c);
        const d0 = m.startMouse.distanceTo(this.ctx.toScreen(c)), d1 = mouse.distanceTo(this.ctx.toScreen(c));
        let w = typed ?? Math.max(0, (d0 - d1) * per);
        if (typed === null && snap) w = stepSnap(w, step / 2);
        const inner = insetPolygon(f.idx.map((i) => M.verts[i]!), f.n, Math.max(0.001, w));
        m.extra!.inner = inner;
        m.extra!.width = w;
        label = inner ? `Inset border ${fmt(w)} · click, then pull it out` : "Border too wide";
      } else if (m.extra!.phase === 2) {
        const normals = m.extra!.normals as Map<number, V>, base = m.extra!.base as Map<number, V>;
        let d = typed ?? this.along(m.normal, m, mouse);
        if (typed === null && snap) d = stepSnap(d, step);
        d = Math.max(0.01, d);
        for (const v of m.verts) M.verts[v]!.copy(base.get(v)!).addScaledVector(normals.get(v)!, d);
        m.extra!.d = d;
        label = `Inset height ${fmt(d)}`;
      }
    } else if (m.kind === "bevel") {
      M.restore(m.before);
      const per = this.worldPerPixel(m.pivot);
      const c = this.ctx.toScreen(m.pivot);
      let w = typed ?? Math.max(0, (mouse.distanceTo(c) - m.startMouse.distanceTo(c)) * per);
      if (typed === null && snap) w = stepSnap(w, step / 4);
      w = Math.max(0.01, w);
      const ok = M.bevelAll(m.extra!.edges as [V, V][], w, m.extra!.segments as number), seg = Math.min(m.extra!.segments as number, M.bevelled);
      m.extra!.segments = seg; const bend = m.extra!.bend as number;
      label = ok ? `Bevel ${fmt(w)} · ${seg} segment${seg > 1 ? "s" : ""} (wheel or +/-)${bend > 1 ? ` · ${Math.round(bend)}° bend, ${Math.round(w / Math.tan(THREE.MathUtils.degToRad(bend) / 2))} m radius` : ""}` : "These edges can't be bevelled";
      m.extra!.ok = ok; m.extra!.w = w;
    } else if (m.kind === "slide") {
      const per = this.worldPerPixel(m.pivot);
      const cam = this.ctx.camera;
      const right = new THREE.Vector3().setFromMatrixColumn(cam.matrixWorld, 0), up = new THREE.Vector3().setFromMatrixColumn(cam.matrixWorld, 1);
      const md = mouse.clone().sub(m.startMouse);
      const dirW = new THREE.Vector3().addScaledVector(right, md.x).addScaledVector(up, -md.y);
      if (dirW.lengthSq() > 1e-6) {
        dirW.normalize();
        // fraction = mouse travel / screen length of the neighbouring edge
        let frac = 0;
        const v0 = m.verts[0]!;
        let best: V | null = null, bd = -Infinity;
        for (const e of M.edges) {
          const o = e.a === v0 ? e.b : e.b === v0 ? e.a : -1;
          if (o < 0 || m.orig.has(o)) continue;
          const dd = M.verts[o]!.clone().sub(m.orig.get(v0)!).normalize().dot(dirW);
          if (dd > bd) { bd = dd; best = M.verts[o]!; }
        }
        if (best) {
          const s = this.ctx.toScreen(best).sub(this.ctx.toScreen(m.orig.get(v0)!));
          frac = s.lengthSq() > 1 ? Math.max(0, md.dot(s) / s.lengthSq()) : 0;
        }
        if (typed !== null) frac = typed;
        M.slide(m.verts, m.orig, dirW, Math.min(0.98, frac)); m.extra!.dirW = dirW.clone(); m.extra!.frac = Math.min(0.98, frac);
        label = `Edge slide ${Math.round(frac * 100)}%`;
        void per;
      } else label = "Edge slide: move the mouse along the shape";
    } else if (m.kind === "cutslide") {
      const h = this.cutHover;
      if (h) {
        h.t = typed !== null ? Math.min(0.99, Math.max(0.01, typed / Math.max(1e-6, M.verts[h.a]!.distanceTo(M.verts[h.b]!)))) : Math.min(0.98, Math.max(0.02, this.edgeParam(h.a, h.b, mouse.x ? { clientX: mouse.x, clientY: mouse.y } : { clientX: 0, clientY: 0 })));
        const L = M.verts[h.a]!.distanceTo(M.verts[h.b]!);
        label = `Loop cut at ${fmt(h.t * L)} of ${fmt(L)} · click to cut`;
      }
    }
    if (m.kind !== "bevel" && m.kind !== "cutslide" && m.kind !== "inset") { M.markDirty(m.verts); M.rebuild(); }
    else if (m.kind === "inset" && m.extra!.phase === 2) { M.markDirty(m.verts); M.rebuild(); }
    m.label = label;
    this.redraw();
    const axisNote = m.kind === "move" || m.kind === "rotate" || m.kind === "scale" ? " · X/Y/Z axis (twice: along normal)" : "";
    this.ctx.hint(`${label}${m.typed ? `   [${m.typed}]` : ""}${axisNote} · type a value · Esc cancels`);
  }

  confirmModal(): void {
    const m = this.modal;
    if (!m) return;
    if (m.kind === "inset" && m.extra!.phase === 1) {
      // second step: pull the inset part out
      const f = this.mesh.face(m.extra!.face as string);
      const w = m.extra!.width as number;
      if (!f || !m.extra!.inner) { this.cancelModal(); return; }
      const top = this.mesh.insetExtrude(f.key, Math.max(0.001, w), 0.01);
      if (!top) { this.cancelModal(); return; }
      this.mesh.rebuild();
      const inner = m.extra!.inner as V[];
      m.extra!.phase = 2;
      m.verts = top;
      m.orig = new Map(top.map((v) => [v, this.mesh.verts[v]!.clone()]));
      m.extra!.normals = new Map(top.map((v) => [v, f.n.clone()]));
      m.extra!.base = new Map(top.map((v, j) => [v, inner[j]!.clone()]));
      m.extra!.inner = null;
      m.startMouse = this.ctx.lastMouse.clone();
      m.typed = "";
      this.selFaces = new Set([faceKey(top)].filter((k) => this.mesh.face(k)));
      this.updateModal();
      return;
    }
    if (m.kind === "bevel" && !m.extra!.ok) { this.cancelModal(); return; }
    this.modal = null;
    this.mesh.frozen = false;
    this.ctx.hint(null);
    if (m.kind === "cutslide") {
      this.applyCuts(); // pushes history itself
      return;
    }
    // record history: the state before the operation
    this.stamp++;
    this.undoStack.push(m.before);
    this.redoStack = [];
    this.changedSinceEnter = true;
    // keep a sensible selection
    if (m.kind === "bevel") {
      this.selEdges.clear();
    } else if (m.kind === "extrude" || m.kind === "inset") {
      // selection already points at the new end faces; refresh keys in case points were renumbered
      const pts = [...this.selFaces].map((k) => this.mesh.face(k)?.idx.map((i) => this.mesh.verts[i]!.clone()) ?? []);
      this.mesh.rebuild();
      this.selectPoints(pts);
    } else {
      const pts = this.selMode === "face"
        ? [...this.selFaces].map((k) => this.mesh.face(k)?.idx.map((i) => this.mesh.verts[i]!.clone()) ?? [])
        : [...this.selEdges].map((k) => { const e = this.mesh.edge(k); return e ? [this.mesh.verts[e.a]!.clone(), this.mesh.verts[e.b]!.clone()] : []; });
      this.mesh.rebuild();
      this.selectPoints(pts);
    }
    this.afterShapeChange();
    const done: Record<ModalKind, string> = { move: "Moved", rotate: "Rotated", scale: "Scaled", extrude: "Extruded", inset: "Inset done", bevel: "Bevelled", slide: "Slid", cutslide: "Cut" };
    this.ctx.status(done[m.kind]);
    this.offer(m);
  }
  cancelModal(): void {
    const m = this.modal;
    if (!m) return;
    this.modal = null;
    this.mesh.frozen = false;
    this.mesh.restore(m.before);
    this.validateSelection();
    if (m.kind === "extrude" || m.kind === "inset") this.selFaces = new Set([...this.selFaces].filter((k) => this.mesh.face(k)));
    this.ctx.hint(this.tool === "cut" ? "Hover an edge · click to cut · Esc to stop" : null);
    this.redraw();
    this.ctx.changed();
  }

  // ---------- adjusting the last operation ----------
  private last: { before: Snapshot; run: (v: Vals) => V[][] } | null = null;
  /** Hand the finished operation over as numbers. */
  private offer(m: Modal): void {
    const x = m.extra!, M = this.mesh, r3 = (v: number) => Math.round(v * 1000) / 1000, num = (v: Vals, k: string) => v[k] as number;
    const pts = () => (this.selMode === "face" ? [...this.selFaces].map((k) => M.face(k)?.idx ?? []) : [...this.selEdges].map((k) => { const e = M.edge(k); return e ? [e.a, e.b] : []; })).map((l) => l.map((i) => M.verts[i]!.clone()));
    const give = (title: string, params: Param[], values: Vals, run: (v: Vals) => V[][]) => { this.last = { before: m.before, run }; this.ctx.done({ title, params, values }); };
    const keyed = this.selMode === "face" ? new Set(x.wasFaces as string[]) : new Set(x.wasEdges as string[]);
    const shift = (fn: (p: V, i: number) => V) => { for (const v of m.verts) M.verts[v]!.copy(fn(m.orig.get(v)!.clone(), v)); M.markDirty(m.verts); M.frozen = true; M.rebuild(); if (this.selMode === "face") this.selFaces = new Set([...keyed].filter((k) => M.face(k))); else this.selEdges = new Set([...keyed].filter((k) => M.edge(k))); const out = pts(); M.frozen = false; return out; };
    if (m.kind === "move") {
      const u = fromThreePos(x.delta as V).map(r3);
      give("Move", [{ key: "x", label: "Move X", kind: "num", step: 0.5, unit: "m" }, { key: "y", label: "Y", kind: "num", step: 0.5, unit: "m" }, { key: "z", label: "Z", kind: "num", step: 0.5, unit: "m" }], { x: u[0]!, y: u[1]!, z: u[2]! }, (v) => { const d = toThreePos([num(v, "x"), num(v, "y"), num(v, "z")]); return shift((p) => p.add(d)); });
    } else if (m.kind === "scale") {
      const dir = x.dir as V | null;
      give(this.selMode === "face" && !dir ? "Taper" : "Scale", [{ key: "f", label: "Size", kind: "num", step: 0.1, min: 0.01 }], { f: r3(x.f as number) }, (v) => shift((p) => { const off = p.sub(m.pivot), f = num(v, "f"); if (dir) off.addScaledVector(dir, off.dot(dir) * (f - 1)); else off.multiplyScalar(f); return off.add(m.pivot); }));
    } else if (m.kind === "rotate" && x.axis) {
      const axis = x.axis as V, sg = typeof m.axis === "number" ? -1 : 1;
      give("Rotate", [{ key: "a", label: "Angle", kind: "num", step: 1, unit: "°", min: -360, max: 360 }], { a: r3(x.deg as number) }, (v) => { const q = new THREE.Quaternion().setFromAxisAngle(axis, THREE.MathUtils.degToRad(num(v, "a")) * sg); return shift((p) => p.sub(m.pivot).applyQuaternion(q).add(m.pivot)); });
    } else if (m.kind === "extrude") {
      give("Extrude", [{ key: "d", label: "Distance", kind: "num", step: 0.5, min: 0.01, unit: "m" }, { key: "dir", label: "Direction", kind: "sel", options: [["n", "Along Face"], ["x", "X"], ["y", "Y (Up)"], ["z", "Z"]] }], { d: r3(x.d as number), dir: "n" }, (v) => {
        const faces = (x.keys as string[]).map((k) => M.face(k)!), way = v.dir === "n" ? null : threeAxis({ x: 0, y: 1, z: 2 }[v.dir as "x"]!);
        M.frozen = true;
        const caps = M.extrude(x.keys as string[], 0.01), out = caps.map((c, i) => { const f = faces[i]!, to = way ? way.clone().multiplyScalar(Math.sign(way.dot(f.n)) || 1) : f.n; return c.map((p, j) => M.verts[p]!.copy(M.verts[f.idx[j]!]!).addScaledVector(to, num(v, "d")).clone()); });
        M.rebuild(); M.frozen = false; return out;
      });
    } else if (m.kind === "inset") {
      give("Inset", [{ key: "w", label: "Border", kind: "num", step: 0.1, min: 0.01, unit: "m" }, { key: "d", label: "Height", kind: "num", step: 0.5, min: 0.01, unit: "m" }], { w: r3(x.width as number), d: r3(x.d as number) }, (v) => {
        const top = M.insetExtrude(x.face as string, num(v, "w"), num(v, "d")); M.rebuild(); return top ? [top.map((i) => M.verts[i]?.clone()).filter((p): p is V => !!p)] : [];
      });
    } else if (m.kind === "bevel") {
      give("Bevel", [{ key: "w", label: "Width", kind: "num", step: 0.1, min: 0.01, unit: "m" }, { key: "n", label: "Segments", kind: "num", step: 1, min: 1, max: 12 }], { w: r3(x.w as number), n: x.segments as number }, (v) => {
        M.bevelAll(x.edges as [V, V][], num(v, "w"), num(v, "n"));
        return [];
      });
    } else if (m.kind === "slide" && x.dirW) {
      give("Slide", [{ key: "p", label: "Amount", kind: "num", step: 5, min: 0, max: 98, unit: "%" }], { p: r3((x.frac as number) * 100) }, (v) => { M.slide(m.verts, m.orig, x.dirW as V, num(v, "p") / 100); M.markDirty(m.verts); M.frozen = true; M.rebuild(); const out = pts(); M.frozen = false; return out; });
    }
  }
  /** Do the last operation again with other numbers. */
  redoOp(v: Vals): void {
    if (!this.last) return;
    this.mesh.restore(this.last.before);
    const pts = this.last.run(v);
    this.mesh.rebuild(); this.selFaces.clear(); this.selEdges.clear(); this.hoverKey = null;
    if (pts.length) this.selectPoints(pts);
    this.changedSinceEnter = true;
    this.afterShapeChange();
  }

  // ---------- one-shot operations ----------
  bridge(): boolean {
    if (this.selMode !== "face" || this.selFaces.size !== 2) { this.ctx.status("Select two faces first."); return false; }
    const [a, b] = [...this.selFaces];
    this.push();
    if (!this.mesh.bridge(a!, b!)) { this.undoStack.pop(); this.ctx.status("Those faces can't be bridged."); return false; }
    this.mesh.rebuild();
    this.selFaces.clear();
    this.afterShapeChange();
    this.ctx.status("Bridged");
    return true;
  }
  deleteParts(): void {
    const cells = new Set<number>();
    if (this.selMode === "face") for (const k of this.selFaces) { const f = this.mesh.face(k); if (f) cells.add(f.cell); }
    else for (const k of this.selEdges) { const e = this.mesh.edge(k); if (e) this.mesh.cellsWith([e.a, e.b]).forEach((c) => cells.add(c)); }
    if (!cells.size) return;
    if (cells.size >= this.mesh.cells.length) { this.ctx.status("That's the whole shape. Press Tab, then Delete."); return; }
    this.push();
    this.mesh.cells = this.mesh.cells.filter((_, i) => !cells.has(i));
    this.mesh.rebuild();
    this.selFaces.clear(); this.selEdges.clear();
    this.afterShapeChange();
    this.ctx.status(`Deleted ${cells.size} part${cells.size > 1 ? "s" : ""}`);
  }
  selectLoop(): void {
    if (this.selMode !== "edge" || !this.selEdges.size) return;
    const k = [...this.selEdges].pop()!;
    this.selEdges = new Set([...this.selEdges, ...this.mesh.edgeLoop(k)]);
    this.redraw(); this.ctx.changed();
  }

  /** Gizmo drags: apply a transform of the selected points relative to where the drag started. */
  gizmoBegin(): void { this.mesh.frozen = true; this.gizmoStart = { before: this.mesh.snapshot(), verts: this.selectedVerts() }; this.gizmoOrig = new Map(this.gizmoStart.verts.map((v) => [v, this.mesh.verts[v]!.clone()])); }
  private gizmoStart: { before: Snapshot; verts: number[] } | null = null;
  private gizmoOrig = new Map<number, V>();
  gizmoApply(fn: (p: V) => V): void {
    if (!this.gizmoStart) return;
    for (const [v, p] of this.gizmoOrig) this.mesh.verts[v]!.copy(fn(p.clone()));
    this.mesh.markDirty(this.gizmoStart.verts);
    this.mesh.rebuild();
    this.redraw();
  }
  gizmoEnd(): void {
    this.mesh.frozen = false;
    if (!this.gizmoStart) return;
    const moved = [...this.gizmoOrig].some(([v, p]) => this.mesh.verts[v] && this.mesh.verts[v]!.distanceTo(p) > 1e-7);
    if (moved) {
      this.undoStack.push(this.gizmoStart.before); this.redoStack = []; this.changedSinceEnter = true;
      const pts = this.selMode === "face"
        ? [...this.selFaces].map((k) => this.mesh.face(k)?.idx.map((i) => this.mesh.verts[i]!.clone()) ?? [])
        : [...this.selEdges].map((k) => { const e = this.mesh.edge(k); return e ? [this.mesh.verts[e.a]!.clone(), this.mesh.verts[e.b]!.clone()] : []; });
      this.selectPoints(pts);
      this.afterShapeChange();
    }
    this.gizmoStart = null;
  }

  private afterShapeChange(): void {
    this.validateSelection();
    this.redraw();
    this.ctx.changed();
    clearTimeout(this.piecesTimer);
    this.piecesCount = 0; // not known until it's worked out
    const run = () => {
      if (this.modal || this.mesh.frozen) { this.piecesTimer = window.setTimeout(run, 200); return; }
      try { this.ctx.pieces(this.mesh, (n) => { this.piecesCount = n; this.ctx.changed(); }); } catch { /* counted when leaving */ }
    };
    this.piecesTimer = window.setTimeout(run, 120);
  }
}
