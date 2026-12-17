import * as THREE from "three";
import {
  readLevel, writeLevel, validateLevel, newObjectId, CONCRETE_TYPES,
  type Level, type LevelObject, type Vec3,
} from "@sauce/format";
import { CameraRig } from "./camera";
import { buildTerrain } from "./terrain";
import { LevelView } from "./levelView";
import { loadManifest, getManifest, displayName, iconUrl, isConcrete } from "./models";
import { toThreePos, fromThreePos, toThreeQuat, fromThreeQuat, unityEuler, unityQuatFromEuler, threeAxis } from "./coords";
import { History, clone } from "./history";
import { openDialog, saveBytes, sendToTestSlot, fromBytes, isTauri, type OpenedFile } from "./io";
import { settings, saveSettings, type Tool } from "./settings";
import { Gizmo } from "./gizmo";
import { PointSnapper, snapPointsOfBox, stepSnap } from "./snapping";
import { Outliner } from "./outliner";
import { ViewWidget } from "./viewWidget";
import { FaceOverlay, slab, lengthAlong, faceAt, faceCorners, faceNormal, cutRing, cutAxisFromHover, type Face } from "./faceTools";

// ---------- DOM ----------
const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const canvas = $<HTMLCanvasElement>("canvas");
const viewportEl = $("viewport");
const modeHint = $("modeHint");
const statusText = $("statusText");
const toastEl = $("toast");

let toastTimer = 0;
function toast(msg: string, ms = 3500): void {
  toastEl.textContent = msg;
  toastEl.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => toastEl.classList.remove("show"), ms);
}
const status = (msg: string) => { statusText.textContent = msg; };
const fmt = (v: number) => (Math.round(v * 1000) / 1000).toString();

// ---------- three.js ----------
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, preserveDrawingBuffer: true });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
const scene = new THREE.Scene();
scene.background = new THREE.Color(0xa9c6e8);
scene.fog = new THREE.Fog(0xa9c6e8, 900, 3200);
const camera = new THREE.PerspectiveCamera(55, 1, 0.3, 8000);
scene.add(new THREE.HemisphereLight(0xdfefff, 0x5b5f68, 1.1));
const sun = new THREE.DirectionalLight(0xfff4e6, 2.6);
sun.position.set(-600, 700, 200);
scene.add(sun);
const rig = new CameraRig(camera, canvas);
const view = new LevelView();
scene.add(view.group, view.selectionGroup);
let terrain: THREE.Mesh | null = null;

const axisLine = new THREE.Line(
  new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(-5000, 0, 0), new THREE.Vector3(5000, 0, 0)]),
  new THREE.LineBasicMaterial({ color: 0xffffff, depthTest: false, transparent: true }),
);
axisLine.renderOrder = 1000;
axisLine.visible = false;
scene.add(axisLine);

const snapMarker = new THREE.Mesh(new THREE.SphereGeometry(1, 12, 8), new THREE.MeshBasicMaterial({ color: 0xff3df5, depthTest: false }));
snapMarker.renderOrder = 1001;
snapMarker.visible = false;
scene.add(snapMarker);

const gizmo = new Gizmo(camera, canvas, scene);
const faceOverlay = new FaceOverlay();
scene.add(faceOverlay.group);
const widget = new ViewWidget($("viewWidget"), (dir) => rig.viewFromDir(dir));

function resize(): void {
  const w = viewportEl.clientWidth, h = viewportEl.clientHeight;
  renderer.setSize(w, h, false);
  camera.aspect = w / Math.max(1, h);
  camera.updateProjectionMatrix();
}
new ResizeObserver(resize).observe(viewportEl);
resize();

let lastT = performance.now();
renderer.setAnimationLoop((t) => {
  const dt = Math.min(0.1, (t - lastT) / 1000);
  lastT = t;
  rig.tick(dt);
  if (snapMarker.visible) snapMarker.scale.setScalar(camera.position.distanceTo(snapMarker.position) * 0.006);
  widget.update(camera);
  renderer.render(scene, camera);
});

// ---------- state ----------
let level: Level | null = null;
let file: OpenedFile | null = null;
let savedPath: string | null = null;
let dirty = false;
const selected = new Set<number>(); // insertion order: last = active object
const history = new History();
let armedPrefab: string | null = null;
let clipboard: LevelObject[] = [];

const activeIndex = () => { let a = -1; for (const i of selected) a = i; return a; };
const title = () => (file?.meta?.title as string | undefined) || file?.name?.replace(/\.(zip|bin)$/i, "") || "level";

function markDirty(): void { dirty = true; refreshTop(); scheduleLevelPanel(); }

// ---------- open / save / test ----------
async function openFile(f: OpenedFile): Promise<void> {
  try {
    const lvl = readLevel(f.bytes);
    level = lvl; file = f; savedPath = f.path; dirty = false;
    selected.clear(); history.clear(); view.hidden.clear(); view.locked.clear();
    $("dropHint").style.display = "none";
    status("Loading models…");
    if (terrain) { scene.remove(terrain); terrain.geometry.dispose(); }
    terrain = buildTerrain(lvl);
    (terrain.material as THREE.MeshStandardMaterial).wireframe = settings.wireframe;
    scene.add(terrain);
    await view.rebuild(lvl);
    view.setWireframe(settings.wireframe);
    const start = lvl.objects.find((o) => o.prefab === "Objects/PlayerStartPosition");
    const at = start ? toThreePos(start.position) : new THREE.Vector3(0, 400, -1000);
    rig.frame(at.clone().add(new THREE.Vector3(0, -10, 60)), 45);
    rig.orbitTo(1.12, Math.PI);
    afterSelection();
    renderLevelPanel();
    status(`Opened ${f.name}: ${lvl.objects.length.toLocaleString()} objects`);
  } catch (e) {
    toast(`Couldn't open ${f.name}: ${(e as Error).message}`, 6000);
    status("Open failed");
  }
}

async function doOpen(): Promise<void> {
  if (dirty && !confirm("You have unsaved changes. Open another level anyway?")) return;
  const f = await openDialog();
  if (f) await openFile(f);
}

const safeName = (s: string) => s.replace(/[^\p{L}\p{N} ._-]+/gu, "").trim() || "level";

async function doSave(askForPath: boolean): Promise<void> {
  if (!level) return;
  const bytes = writeLevel(level);
  const name = `${safeName(title())}.levelData.bin`;
  try {
    const p = await saveBytes(bytes, name, savedPath, askForPath);
    if (p) savedPath = p;
    if (p || !isTauri) { dirty = false; refreshTop(); toast(p ? `Saved ${p}` : `Downloaded ${name}`); }
  } catch (e) {
    toast(`Save failed: ${(e as Error).message}`, 6000);
  }
}

async function doTest(): Promise<void> {
  if (!level) return;
  const errors = validateLevel(level).filter((i) => i.severity === "error");
  if (errors.length && !confirm(`This level has ${errors.length} problem(s), e.g. "${errors[0]!.message}". Test anyway?`)) return;
  const r = await sendToTestSlot(writeLevel(level), title());
  toast(r.message, 6000);
  status(r.message);
}

viewportEl.addEventListener("dragover", (e) => { e.preventDefault(); $("dropHint").classList.add("drag"); $("dropHint").style.display = "grid"; });
viewportEl.addEventListener("dragleave", () => { $("dropHint").classList.remove("drag"); if (level) $("dropHint").style.display = "none"; });
viewportEl.addEventListener("drop", async (e) => {
  e.preventDefault();
  $("dropHint").classList.remove("drag");
  const f = e.dataTransfer?.files?.[0];
  if (!f) return;
  if (dirty && !confirm("You have unsaved changes. Open this level anyway?")) return;
  await openFile(await fromBytes(f.name, null, new Uint8Array(await f.arrayBuffer())));
});

// ---------- picking ----------
const raycaster = new THREE.Raycaster();
const ndc = new THREE.Vector2();
function rayFrom(e: { clientX: number; clientY: number }): THREE.Raycaster {
  const r = canvas.getBoundingClientRect();
  ndc.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
  raycaster.setFromCamera(ndc, camera);
  return raycaster;
}
function toScreen(v: THREE.Vector3): THREE.Vector2 {
  const p = v.clone().project(camera);
  const r = canvas.getBoundingClientRect();
  return new THREE.Vector2(r.left + ((p.x + 1) / 2) * r.width, r.top + ((1 - p.y) / 2) * r.height);
}
/** First surface (terrain or visible object) under the cursor, optionally ignoring some objects. */
function surfaceAt(e: { clientX: number; clientY: number }, exclude?: Set<number>): { point: THREE.Vector3; normal: THREE.Vector3 } | null {
  if (!level) return null;
  const r = rayFrom(e);
  const obj = view.pick(r, level, { exclude, includeLocked: true });
  let ter: { point: THREE.Vector3; normal: THREE.Vector3 } | null = null;
  if (terrain) {
    const h = r.intersectObject(terrain, false)[0];
    if (h) ter = { point: h.point, normal: h.face ? h.face.normal.clone().transformDirection(terrain.matrixWorld) : new THREE.Vector3(0, 1, 0) };
  }
  if (obj && (!ter || obj.point.distanceTo(r.ray.origin) < ter.point.distanceTo(r.ray.origin))) return { point: obj.point, normal: obj.normal ?? new THREE.Vector3(0, 1, 0) };
  return ter;
}
rig.pickPoint = (x, y) => surfaceAt({ clientX: x, clientY: y })?.point ?? null;

const lastMouse = new THREE.Vector2();
window.addEventListener("pointermove", (e) => lastMouse.set(e.clientX, e.clientY), { capture: true });
const keysDown = new Set<string>();
window.addEventListener("keyup", (e) => { keysDown.delete(e.code); if (e.key === "Control") { applyGizmoSnap(); if (modal) updateModal(); } });
window.addEventListener("blur", () => keysDown.clear());
const ctrlHeld = () => keysDown.has("ControlLeft") || keysDown.has("ControlRight");
/** Snapping is on when the toggle is on, or flipped by holding Ctrl. */
const snapping = () => settings.snap.enabled !== ctrlHeld();

// ---------- selection ----------
type SelMode = "set" | "add" | "toggle" | "remove";
function setSelection(indices: Iterable<number>, mode: SelMode = "set"): void {
  if (mode === "set") selected.clear();
  for (const i of indices) {
    if (!level || !level.objects[i]) continue;
    if (mode === "remove") selected.delete(i);
    else if (mode === "toggle" && selected.has(i)) selected.delete(i);
    else { selected.delete(i); selected.add(i); }
  }
  afterSelection();
}
function afterSelection(): void {
  if (level) view.showSelection(level, selected);
  placeGizmo();
  renderProps();
  refreshTop();
  outliner.refresh(level, view, selected);
  if (settings.tool === "face" || settings.tool === "cut") drawFaceOverlay();
}

let boxStart: THREE.Vector2 | null = null;
const boxEl = document.createElement("div");
boxEl.style.cssText = "position:fixed;border:1px dashed #ffb347;background:rgba(255,179,71,.08);pointer-events:none;display:none;z-index:5";
document.body.appendChild(boxEl);

canvas.addEventListener("pointerdown", (e) => {
  if (!level || e.button !== 0 || e.altKey || rig.busy) return;
  if (modal) { confirmModal(); return; }
  if (gizmo.busy) return;
  if (armedPrefab) { placeAt(e); return; }
  if (settings.tool === "face" || settings.tool === "cut") { faceToolDown(e); return; }
  boxStart = new THREE.Vector2(e.clientX, e.clientY);
});
window.addEventListener("pointermove", (e) => {
  if (modal) { updateModal(e); return; }
  if (faceModal) { updateFaceModal(e); return; }
  if (settings.tool === "face" || settings.tool === "cut") { faceToolMove(e); return; }
  if (!boxStart) return;
  const x = Math.min(boxStart.x, e.clientX), y = Math.min(boxStart.y, e.clientY);
  const w = Math.abs(e.clientX - boxStart.x), h = Math.abs(e.clientY - boxStart.y);
  if (w + h > 6) Object.assign(boxEl.style, { display: "block", left: `${x}px`, top: `${y}px`, width: `${w}px`, height: `${h}px` });
});
window.addEventListener("pointerup", (e) => {
  if (!boxStart || !level) return;
  const start = boxStart;
  boxStart = null;
  const dragged = boxEl.style.display === "block";
  boxEl.style.display = "none";
  const mode: SelMode = e.ctrlKey || e.metaKey ? (dragged ? "remove" : "toggle") : e.shiftKey ? (dragged ? "add" : "toggle") : "set";
  if (!dragged) {
    const hit = view.pick(rayFrom(e), level);
    if (!hit) { if (mode === "set") setSelection([]); return; }
    setSelection([hit.index], mode);
    return;
  }
  const x0 = Math.min(start.x, e.clientX), x1 = Math.max(start.x, e.clientX);
  const y0 = Math.min(start.y, e.clientY), y1 = Math.max(start.y, e.clientY);
  const inside: number[] = [];
  const camDir = new THREE.Vector3(); camera.getWorldDirection(camDir);
  level.objects.forEach((o, i) => {
    if (view.isHidden(level!, i) || view.isLocked(level!, i)) return;
    const p = toThreePos(o.position);
    if (p.clone().sub(camera.position).dot(camDir) <= 0) return;
    const s = toScreen(p);
    if (s.x >= x0 && s.x <= x1 && s.y >= y0 && s.y <= y1) inside.push(i);
  });
  setSelection(inside, mode);
});

// ---------- placing new objects ----------
function armPrefab(prefab: string | null): void {
  armedPrefab = prefab;
  document.querySelectorAll(".pitem").forEach((el) => el.classList.toggle("armed", (el as HTMLElement).dataset.prefab === prefab));
  canvas.style.cursor = prefab ? "crosshair" : "";
  status(prefab ? `Click to place ${displayName(prefab)}. Esc to stop.` : "Ready");
}

function placeAt(e: PointerEvent): void {
  if (!level || !armedPrefab) return;
  const hit = surfaceAt(e);
  if (!hit) return;
  const point = hit.point.clone();
  if (snapping() && settings.snap.mode === "grid") { point.x = stepSnap(point.x, settings.snap.move); point.z = stepSnap(point.z, settings.snap.move); }
  const up = hit.normal.y > 0.2 ? hit.normal : new THREE.Vector3(0, 1, 0);
  const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), up);
  const info = getManifest()?.prefabs[armedPrefab];
  const obj: LevelObject = {
    id: newObjectId(level),
    prefab: armedPrefab,
    position: fromThreePos(point),
    rotation: fromThreeQuat(q),
    scale: (info?.defaultScale ?? [1, 1, 1]) as Vec3,
    flag: 1,
    color: isConcrete(armedPrefab) ? [0.7294118, 0.7294118, 0.7294118] : null,
    concreteType: isConcrete(armedPrefab) ? 1 : 0,
    unknownByte: 0,
  };
  history.push(`Add ${displayName(armedPrefab)}`, level.objects);
  insertObjects([obj]);
  markDirty();
}

/** Insert new objects at the front (the game keeps newest first) and select them. */
function insertObjects(objs: LevelObject[]): void {
  if (!level) return;
  level.objects.unshift(...objs);
  selected.clear();
  objs.forEach((_, i) => selected.add(i));
  view.rebuild(level).then(afterSelection);
}

// ---------- transform core (shared by the gizmo and the G/R/S keys) ----------
interface Xform {
  before: LevelObject[];
  originals: Map<number, LevelObject>;
  pivot: THREE.Vector3;
  basis: THREE.Quaternion; // axes used by applyScale (changes with the axis mode)
  basis0: THREE.Quaternion; // the active object's own orientation
  snapPts: THREE.Vector3[]; // selection's snap points at the start (three space)
  bottom: number; // selection's lowest point minus pivot.y (for surface snap)
}
const snapper = new PointSnapper();

function beginXform(): Xform | null {
  if (!level || !selected.size) return null;
  const originals = new Map<number, LevelObject>();
  const pivot = new THREE.Vector3();
  for (const i of selected) { originals.set(i, clone([level.objects[i]!])[0]!); pivot.add(toThreePos(level.objects[i]!.position)); }
  pivot.multiplyScalar(1 / selected.size);
  const a = activeIndex();
  const basis = a >= 0 ? toThreeQuat(level.objects[a]!.rotation).normalize() : new THREE.Quaternion();
  const snapPts: THREE.Vector3[] = [];
  let minY = Infinity;
  const all = [...selected];
  for (const i of all) {
    const c = view.corners(level, i);
    for (const p of c) minY = Math.min(minY, p.y);
    if (all.length <= 40) snapPointsOfBox(c, snapPts);
  }
  if (all.length > 40) { // big selection: just its overall box
    const box = new THREE.Box3();
    for (const i of all) for (const p of view.corners(level, i)) box.expandByPoint(p);
    const c: THREE.Vector3[] = [];
    for (const x of [box.min.x, box.max.x]) for (const y of [box.min.y, box.max.y]) for (const z of [box.min.z, box.max.z]) c.push(new THREE.Vector3(x, y, z));
    snapPointsOfBox(c, snapPts);
  }
  // Snap targets: points of nearby visible objects that aren't being moved.
  const targets: THREE.Vector3[] = [];
  if (settings.snap.mode === "points") {
    const radius = 400;
    level.objects.forEach((o, i) => {
      if (selected.has(i) || view.isHidden(level!, i)) return;
      if (toThreePos(o.position).distanceTo(pivot) > radius) return;
      snapPointsOfBox(view.corners(level!, i), targets);
    });
  }
  snapper.setTargets(targets);
  return { before: clone(level.objects), originals, pivot, basis: basis.clone(), basis0: basis, snapPts, bottom: (isFinite(minY) ? minY : pivot.y) - pivot.y };
}

/** Snap a free move delta using the current snap mode. `axes` limits which three.js axes may change. */
function snapDelta(x: Xform, delta: THREE.Vector3, axes: [boolean, boolean, boolean] = [true, true, true]): THREE.Vector3 {
  snapMarker.visible = false;
  if (!snapping()) return delta;
  const mode = settings.snap.mode;
  if (mode === "grid") {
    const s = settings.snap.move;
    return new THREE.Vector3(axes[0] ? stepSnap(delta.x, s) : delta.x, axes[1] ? stepSnap(delta.y, s) : delta.y, axes[2] ? stepSnap(delta.z, s) : delta.z);
  }
  if (mode === "points") {
    const moved = x.snapPts.map((p) => p.clone().add(delta));
    const hit = snapper.snap(moved, camera, canvas.getBoundingClientRect());
    if (hit) {
      const d = delta.clone().add(hit.delta);
      if (!axes[0]) d.x = delta.x; if (!axes[1]) d.y = delta.y; if (!axes[2]) d.z = delta.z;
      snapMarker.position.copy(hit.at);
      snapMarker.visible = true;
      return d;
    }
  }
  return delta;
}

function applyTranslate(x: Xform, delta: THREE.Vector3): void {
  if (!level) return;
  for (const [i, o] of x.originals) level.objects[i]!.position = fromThreePos(toThreePos(o.position).add(delta));
}
function applyRotate(x: Xform, dq: THREE.Quaternion): void {
  if (!level) return;
  for (const [i, o] of x.originals) {
    const obj = level.objects[i]!;
    if (settings.pivot === "median" && x.originals.size > 1) obj.position = fromThreePos(toThreePos(o.position).sub(x.pivot).applyQuaternion(dq).add(x.pivot));
    obj.rotation = fromThreeQuat(dq.clone().multiply(toThreeQuat(o.rotation)));
  }
}
/** Scale by factors along the axes of `x.basis` (the active object's own axes). */
function applyScale(x: Xform, f: THREE.Vector3): void {
  if (!level) return;
  const inv = x.basis.clone().invert();
  for (const [i, o] of x.originals) {
    const obj = level.objects[i]!;
    obj.scale = [o.scale[0] * f.x, o.scale[1] * f.y, o.scale[2] * f.z];
    if (settings.pivot === "median" && x.originals.size > 1) {
      const off = toThreePos(o.position).sub(x.pivot).applyQuaternion(inv).multiply(f).applyQuaternion(x.basis);
      obj.position = fromThreePos(off.add(x.pivot));
    }
  }
}
function previewXform(x: Xform): void {
  if (!level) return;
  view.update(level, x.originals.keys());
  view.showSelection(level, selected);
  scheduleProps();
}
function endXform(x: Xform, label: string, record = true): void {
  snapMarker.visible = false;
  if (record) history.push(label, x.before);
  markDirty();
  placeGizmo();
  renderProps();
}
function cancelXform(x: Xform): void {
  if (!level) return;
  snapMarker.visible = false;
  for (const [i, o] of x.originals) level.objects[i] = o;
  previewXform(x);
  placeGizmo();
}

/** Surface snap for a move: put the selection on the surface under the cursor. Returns the delta. */
function surfaceDelta(x: Xform): THREE.Vector3 | null {
  const hit = surfaceAt({ clientX: lastMouse.x, clientY: lastMouse.y }, new Set(x.originals.keys()));
  if (!hit) return null;
  const target = hit.point.clone();
  target.y -= x.bottom; // rest the lowest point on the surface
  return target.sub(x.pivot);
}
function alignToSurface(x: Xform): void {
  if (!level || x.originals.size !== 1 || !settings.snap.alignToSurface) return;
  const hit = surfaceAt({ clientX: lastMouse.x, clientY: lastMouse.y }, new Set(x.originals.keys()));
  if (!hit) return;
  const [i, o] = [...x.originals][0]!;
  const q0 = toThreeQuat(o.rotation);
  const e = new THREE.Euler().setFromQuaternion(q0, "YXZ");
  const yaw = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), e.y);
  const tilt = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), hit.normal.y > 0.2 ? hit.normal : new THREE.Vector3(0, 1, 0));
  level.objects[i]!.rotation = fromThreeQuat(tilt.multiply(yaw));
  const box = view.localBox(o.prefab);
  const lift = box ? -box.min.y * o.scale[1] : 0;
  level.objects[i]!.position = fromThreePos(hit.point.clone().addScaledVector(hit.normal.y > 0.2 ? hit.normal : new THREE.Vector3(0, 1, 0), lift));
}

// ---------- gizmo ----------
let gx: Xform | null = null;
function placeGizmo(): void {
  const mode = settings.tool === "move" ? "translate" : settings.tool === "rotate" ? "rotate" : settings.tool === "scale" ? "scale" : null;
  gizmo.setMode(mode);
  gizmo.setSpace(settings.orientation === "local" ? "local" : "world");
  applyGizmoSnap();
  if (!level || !selected.size || modal || faceModal) { gizmo.place(null, new THREE.Quaternion()); return; }
  const pivot = new THREE.Vector3();
  for (const i of selected) pivot.add(toThreePos(level.objects[i]!.position));
  pivot.multiplyScalar(1 / selected.size);
  const a = activeIndex();
  const q = settings.orientation === "local" || settings.tool === "scale" ? toThreeQuat(level.objects[a]!.rotation).normalize() : new THREE.Quaternion();
  gizmo.place(pivot, q);
}
function applyGizmoSnap(): void {
  const on = snapping();
  gizmo.setSnap(on && settings.snap.mode === "grid" ? settings.snap.move : null, on ? settings.snap.rotate : null, on ? settings.snap.scale : null);
}
gizmo.onBegin = () => { gx = beginXform(); };
gizmo.onChange = () => {
  if (!gx || !level) return;
  const mode = gizmo.tc.mode;
  if (mode === "translate") {
    const axis = gizmo.tc.axis ?? "XYZ";
    let delta = gizmo.proxy.position.clone().sub(gizmo.startPosition);
    if (snapping() && settings.snap.mode === "surface" && axis.length >= 2 && settings.orientation === "global") {
      const d = surfaceDelta(gx);
      if (d) delta = d;
    } else if (snapping() && settings.snap.mode === "points" && settings.orientation === "global") {
      delta = snapDelta(gx, delta, [axis.includes("X"), axis.includes("Y"), axis.includes("Z")]);
      gizmo.proxy.position.copy(gizmo.startPosition).add(delta);
    }
    applyTranslate(gx, delta);
    if (snapping() && settings.snap.mode === "surface" && axis.length >= 2) alignToSurface(gx);
    const u = fromThreePos(delta);
    hint(`Move ${fmt(u[0])}, ${fmt(u[1])}, ${fmt(u[2])}`);
  } else if (mode === "rotate") {
    const dq = gizmo.proxy.quaternion.clone().multiply(gizmo.startQuaternion.clone().invert());
    applyRotate(gx, dq);
    hint(`Rotate ${fmt(THREE.MathUtils.radToDeg(2 * Math.acos(Math.min(1, Math.abs(dq.w)))))}°`);
  } else {
    gx.basis.copy(gizmo.startQuaternion);
    applyScale(gx, gizmo.proxy.scale);
    hint(`Scale ×${fmt(gizmo.proxy.scale.x)}, ${fmt(gizmo.proxy.scale.y)}, ${fmt(gizmo.proxy.scale.z)}`);
  }
  previewXform(gx);
};
gizmo.onEnd = () => {
  if (!gx) return;
  const changed = [...gx.originals].some(([i, o]) => JSON.stringify(level!.objects[i]) !== JSON.stringify(o));
  endXform(gx, ({ translate: "Move", rotate: "Rotate", scale: "Scale" } as const)[gizmo.tc.mode], changed);
  gx = null;
  hint(null);
};

function hint(text: string | null): void {
  modeHint.style.display = text ? "block" : "none";
  if (text) modeHint.textContent = text;
}

// ---------- G / R / S (keyboard) ----------
type ModalKind = "grab" | "rotate" | "scale";
interface Modal {
  kind: ModalKind;
  axis: number | null; // Unity axis 0/1/2
  local: boolean;
  typed: string;
  x: Xform;
  pivotScreen: THREE.Vector2;
  startMouse: THREE.Vector2;
  mouse: THREE.Vector2;
  fromDuplicate: boolean;
}
let modal: Modal | null = null;

function startModal(kind: ModalKind, fromDuplicate = false): void {
  if (!level || !selected.size || gizmo.dragging) return;
  const x = beginXform();
  if (!x) return;
  modal = { kind, axis: null, local: false, typed: "", x, pivotScreen: toScreen(x.pivot), startMouse: lastMouse.clone(), mouse: lastMouse.clone(), fromDuplicate };
  placeGizmo();
  updateModal();
}

function modalAxisDir(m: Modal): THREE.Vector3 {
  const a = threeAxis(m.axis!);
  return m.local ? a.applyQuaternion(m.x.basis0) : a;
}

function updateModal(e?: PointerEvent): void {
  if (!modal || !level) return;
  if (e) modal.mouse.set(e.clientX, e.clientY);
  const m = modal;
  const x = m.x;
  const typed = m.typed !== "" && m.typed !== "-" && m.typed !== "." ? parseFloat(m.typed) : null;
  for (const [i, o] of x.originals) level.objects[i] = clone([o])[0]!;
  let label = "";

  if (m.kind === "grab") {
    let delta: THREE.Vector3;
    if (m.axis !== null) {
      const a = modalAxisDir(m);
      let amount: number;
      if (typed !== null) amount = typed;
      else {
        const s = toScreen(x.pivot.clone().add(a)).sub(m.pivotScreen);
        const md = m.mouse.clone().sub(m.startMouse);
        amount = s.lengthSq() > 1e-6 ? md.dot(s) / s.lengthSq() : 0;
        if (snapping() && settings.snap.mode === "grid") amount = stepSnap(amount, settings.snap.move);
      }
      delta = a.clone().multiplyScalar(amount);
      if (typed === null && snapping() && settings.snap.mode === "points" && !m.local) {
        delta = snapDelta(x, delta, [m.axis === 0, m.axis === 1, m.axis === 2]);
      }
      label = `Move ${m.local ? "local " : ""}${"XYZ"[m.axis]} ${fmt(typed ?? (m.local ? amount : fromThreePos(delta)[m.axis]!))}`;
    } else if (typed === null && snapping() && settings.snap.mode === "surface") {
      delta = surfaceDelta(x) ?? new THREE.Vector3();
      label = "Move onto surface";
    } else {
      const dist = camera.position.distanceTo(x.pivot);
      const perPx = (2 * dist * Math.tan(THREE.MathUtils.degToRad(camera.fov / 2))) / canvas.clientHeight;
      const right = new THREE.Vector3().setFromMatrixColumn(camera.matrixWorld, 0);
      const up = new THREE.Vector3().setFromMatrixColumn(camera.matrixWorld, 1);
      const md = m.mouse.clone().sub(m.startMouse);
      delta = new THREE.Vector3().addScaledVector(right, md.x * perPx).addScaledVector(up, -md.y * perPx);
      if (typed !== null) delta = threeAxis(0).multiplyScalar(typed);
      else delta = snapDelta(x, delta);
      const u = fromThreePos(delta);
      label = `Move ${fmt(u[0])}, ${fmt(u[1])}, ${fmt(u[2])}`;
    }
    applyTranslate(x, delta);
    if (m.axis === null && typed === null && snapping() && settings.snap.mode === "surface") alignToSurface(x);
  } else if (m.kind === "rotate") {
    const a0 = Math.atan2(m.startMouse.y - m.pivotScreen.y, m.startMouse.x - m.pivotScreen.x);
    const a1 = Math.atan2(m.mouse.y - m.pivotScreen.y, m.mouse.x - m.pivotScreen.x);
    let deg = typed !== null ? typed : THREE.MathUtils.radToDeg(a0 - a1);
    if (typed === null && snapping()) deg = stepSnap(deg, settings.snap.rotate);
    const axis = m.axis !== null ? modalAxisDir(m) : camera.getWorldDirection(new THREE.Vector3()).negate();
    const sign = m.axis !== null ? -1 : 1; // X is mirrored on screen; flip so typed degrees match the game
    applyRotate(x, new THREE.Quaternion().setFromAxisAngle(axis, THREE.MathUtils.degToRad(deg) * sign));
    label = `Rotate ${m.axis !== null ? `${m.local ? "local " : ""}${"XYZ"[m.axis]} ` : ""}${fmt(deg)}°`;
  } else {
    const d0 = m.startMouse.distanceTo(m.pivotScreen), d1 = m.mouse.distanceTo(m.pivotScreen);
    let f = typed !== null ? typed : d0 > 1 ? d1 / d0 : 1;
    if (typed === null && snapping()) f = Math.max(settings.snap.scale, stepSnap(f, settings.snap.scale));
    const fv = m.axis === null ? new THREE.Vector3(f, f, f) : new THREE.Vector3(m.axis === 0 ? f : 1, m.axis === 1 ? f : 1, m.axis === 2 ? f : 1);
    if (m.axis !== null && !m.local) x.basis.identity(); else x.basis.copy(x.basis0);
    applyScale(x, fv);
    label = `Scale ${m.axis !== null ? `${m.local ? "local " : ""}${"XYZ"[m.axis]} ` : ""}×${fmt(f)}`;
  }

  if (m.axis !== null) {
    axisLine.visible = true;
    axisLine.position.copy(x.pivot);
    const dir = modalAxisDir(m);
    axisLine.quaternion.setFromUnitVectors(new THREE.Vector3(1, 0, 0), dir.x < 0 ? dir.clone().negate() : dir);
    (axisLine.material as THREE.LineBasicMaterial).color.set(["#e5484d", "#46a758", "#3e7bfa"][m.axis]!);
  } else axisLine.visible = false;

  previewXform(x);
  const snapNote = snapping() ? ` · snap: ${settings.snap.mode}` : "";
  hint(`${label}${m.typed ? `   [${m.typed}]` : ""}${snapNote}   ·   X/Y/Z axis (twice: local) · type a value · Ctrl flips snap · Enter/click OK · Esc/right-click cancel`);
}

function confirmModal(): void {
  if (!modal) return;
  const m = modal;
  modal = null;
  axisLine.visible = false;
  hint(null);
  endXform(m.x, m.fromDuplicate ? "Duplicate" : ({ grab: "Move", rotate: "Rotate", scale: "Scale" } as const)[m.kind], !m.fromDuplicate);
}
function cancelModal(): void {
  if (!modal) return;
  const m = modal;
  modal = null;
  axisLine.visible = false;
  hint(null);
  cancelXform(m.x);
  if (m.fromDuplicate) undo(); // Esc right after Shift+D removes the copies
}
canvas.addEventListener("contextmenu", (e) => { if (modal) { e.preventDefault(); cancelModal(); } });
canvas.addEventListener("pointerdown", (e) => { if (modal && e.button === 2) { e.stopImmediatePropagation(); cancelModal(); } }, true);

// ---------- commands ----------
function duplicate(thenGrab: boolean): void {
  if (!level || !selected.size) return;
  history.push("Duplicate", level.objects);
  const ids = new Set(level.objects.map((o) => o.id));
  const copies = [...selected].sort((a, b) => a - b).map((i) => {
    const c = clone([level!.objects[i]!])[0]!;
    c.id = newObjectId(level!, ids);
    ids.add(c.id);
    return c;
  });
  level.objects.unshift(...copies);
  selected.clear();
  copies.forEach((_, i) => selected.add(i));
  view.rebuild(level).then(() => { afterSelection(); if (thenGrab) startModal("grab", true); });
  markDirty();
  status(`Duplicated ${copies.length}`);
}

function deleteSelection(): void {
  if (!level || !selected.size) return;
  history.push(`Delete ${selected.size}`, level.objects);
  const n = selected.size;
  level.objects = level.objects.filter((_, i) => !selected.has(i));
  selected.clear();
  view.rebuild(level).then(afterSelection);
  markDirty();
  status(`Deleted ${n}`);
}

function copySelection(): void {
  if (!level || !selected.size) return;
  clipboard = clone([...selected].sort((a, b) => a - b).map((i) => level!.objects[i]!));
  status(`Copied ${clipboard.length}`);
}
function paste(): void {
  if (!level || !clipboard.length) return;
  history.push("Paste", level.objects);
  const ids = new Set(level.objects.map((o) => o.id));
  const copies = clone(clipboard).map((c) => { c.id = newObjectId(level!, ids); ids.add(c.id); return c; });
  insertObjects(copies);
  markDirty();
  status(`Pasted ${copies.length} (in place). Press G or use the gizmo to move them.`);
}

function undo(redo = false): void {
  if (!level || modal || gizmo.dragging) return;
  const s = redo ? history.redo(level.objects) : history.undo(level.objects);
  if (!s) return;
  level.objects = s.objects;
  faceSel = null; faceHover = null; cutSlide = null;
  for (const i of [...selected]) if (i >= level.objects.length) selected.delete(i);
  view.rebuild(level).then(afterSelection);
  markDirty();
  status(`${redo ? "Redid" : "Undid"}: ${s.label}`);
}

function setHidden(ids: number[], hide: boolean): void {
  if (!level) return;
  for (const id of ids) hide ? view.hidden.add(id) : view.hidden.delete(id);
  if (hide) for (const i of [...selected]) if (view.hidden.has(level.objects[i]!.id)) selected.delete(i);
  view.update(level, level.objects.map((_, i) => i));
  afterSelection();
}
function setLocked(ids: number[], lock: boolean): void {
  if (!level) return;
  for (const id of ids) lock ? view.locked.add(id) : view.locked.delete(id);
  if (lock) for (const i of [...selected]) if (view.locked.has(level.objects[i]!.id)) selected.delete(i);
  afterSelection();
}
const selectedIds = () => [...selected].map((i) => level!.objects[i]!.id);
function hideSelected(): void { if (level && selected.size) { const n = selected.size; setHidden(selectedIds(), true); status(`Hid ${n}. Alt+H shows everything again.`); } }
function unhideAll(): void { if (level) { setHidden([...view.hidden], false); status("Everything visible"); } }
function isolate(): void {
  if (!level || !selected.size) return;
  setHidden(level.objects.filter((_, i) => !selected.has(i)).map((o) => o.id), true);
  status("Showing only the selection. Alt+H shows everything again.");
}
function lockSelected(): void { if (level && selected.size) { const n = selected.size; setLocked(selectedIds(), true); status(`Locked ${n}. Unlock them in the Outliner.`); } }

const selectable = (i: number) => !!level && !view.isHidden(level, i) && !view.isLocked(level, i);
function selectAll(): void { if (level) setSelection(level.objects.map((_, i) => i).filter(selectable)); }
function invertSelection(): void { if (level) setSelection(level.objects.map((_, i) => i).filter((i) => selectable(i) && !selected.has(i))); }
function selectSimilar(): void {
  if (!level || !selected.size) return;
  const types = new Set([...selected].map((i) => level!.objects[i]!.prefab));
  setSelection(level.objects.map((_, i) => i).filter((i) => selectable(i) && types.has(level!.objects[i]!.prefab)));
  status(`Selected every ${[...types].map(displayName).join(", ")}`);
}

/** Drop each selected object straight down onto whatever is below it. */
function dropToGround(): void {
  if (!level || !selected.size) return;
  history.push("Drop to ground", level.objects);
  const rc = new THREE.Raycaster();
  const ex = new Set(selected);
  let moved = 0;
  for (const i of selected) {
    const c = view.corners(level, i);
    if (!c.length) continue;
    const box = new THREE.Box3().setFromPoints(c);
    const center = box.getCenter(new THREE.Vector3());
    rc.set(new THREE.Vector3(center.x, box.min.y + 0.05, center.z), new THREE.Vector3(0, -1, 0));
    let best = Infinity;
    if (terrain) { const h = rc.intersectObject(terrain, false)[0]; if (h) best = h.distance; }
    const oh = view.pick(rc, level, { exclude: ex, includeLocked: true });
    if (oh) best = Math.min(best, oh.point.distanceTo(rc.ray.origin));
    if (!isFinite(best)) continue;
    const p = toThreePos(level.objects[i]!.position);
    p.y -= best - 0.05;
    level.objects[i]!.position = fromThreePos(p);
    moved++;
  }
  view.update(level, selected);
  afterSelection();
  markDirty();
  status(`Dropped ${moved} to the ground`);
}

/** Align selected objects' boxes along a game axis (0 X, 1 Y, 2 Z). */
function align(axis: number, where: "min" | "center" | "max"): void {
  if (!level || selected.size < 2) return;
  history.push(`Align ${"XYZ"[axis]} ${where}`, level.objects);
  const info = [...selected].map((i) => {
    const pts = view.corners(level!, i).map((p) => fromThreePos(p)[axis]!);
    const lo = Math.min(...pts), hi = Math.max(...pts);
    return { i, lo, hi, c: (lo + hi) / 2 };
  });
  const lo = Math.min(...info.map((d) => d.lo)), hi = Math.max(...info.map((d) => d.hi));
  for (const d of info) {
    const shift = where === "min" ? lo - d.lo : where === "max" ? hi - d.hi : (lo + hi) / 2 - d.c;
    level.objects[d.i]!.position[axis] += shift;
  }
  view.update(level, selected);
  afterSelection();
  markDirty();
}
function distribute(axis: number): void {
  if (!level || selected.size < 3) return;
  history.push(`Distribute ${"XYZ"[axis]}`, level.objects);
  const info = [...selected].map((i) => {
    const pts = view.corners(level!, i).map((p) => fromThreePos(p)[axis]!);
    return { i, c: (Math.min(...pts) + Math.max(...pts)) / 2 };
  }).sort((a, b) => a.c - b.c);
  const first = info[0]!.c, last = info[info.length - 1]!.c, step = (last - first) / (info.length - 1);
  info.forEach((d, k) => { level!.objects[d.i]!.position[axis] += first + step * k - d.c; });
  view.update(level, selected);
  afterSelection();
  markDirty();
}

function frameIndices(idx: number[]): void {
  if (!level || !idx.length) return;
  const box = new THREE.Box3();
  for (const i of idx.slice(0, 5000)) for (const c of view.corners(level, i)) box.expandByPoint(c);
  if (box.isEmpty()) return;
  const sphere = box.getBoundingSphere(new THREE.Sphere());
  rig.frame(sphere.center, sphere.radius);
}
function frameSelection(): void { if (level) frameIndices(selected.size ? [...selected] : level.objects.map((_, i) => i)); }

let lastObjectTool: Tool = "move";
function setTool(t: Tool): void {
  if (t !== "face" && t !== "cut") lastObjectTool = t;
  if (faceModal) cancelFaceModal();
  cutSlide = null; faceHover = null;
  if (t !== "face") faceSel = null;
  settings.tool = t; saveSettings(); syncToolbar(); placeGizmo(); drawFaceOverlay();
  if (t === "face") status("Face: click a face of a cube or concrete block, then drag it, or press E to extrude a new block. Type a number while dragging.");
  else if (t === "cut") status("Loop cut: hover a cube or concrete block. Wheel for more cuts, click to cut. With one cut, move to slide it, click again to confirm.");
}
function toggleWire(): void {
  settings.wireframe = !settings.wireframe; saveSettings();
  view.setWireframe(settings.wireframe);
  if (terrain) (terrain.material as THREE.MeshStandardMaterial).wireframe = settings.wireframe;
  syncToolbar();
}
function toggleSnap(): void { settings.snap.enabled = !settings.snap.enabled; saveSettings(); syncToolbar(); applyGizmoSnap(); }


// ---------- face tools: extrude and loop cut (box primitives) ----------
let faceSel: Face | null = null;
let faceHover: (Face & { local: THREE.Vector3 }) | null = null;
let cutCount = 1;
let cutSlide: { index: number; axis: number; t: number } | null = null;
let faceDown: { x: number; y: number; face: Face } | null = null;

interface FaceModal {
  kind: "pull" | "extrude";
  face: Face; // face of the object being stretched (pull) or of the original (extrude)
  target: number; // index of the object being changed (pull: the object; extrude: the new block, at 0)
  orig: LevelObject; // object as it was (pull) / the original block (extrude)
  before: LevelObject[];
  startMouse: THREE.Vector2;
  typed: string;
  center: THREE.Vector3;
  normal: THREE.Vector3;
  ready: boolean;
  fromDrag: boolean;
}
let faceModal: FaceModal | null = null;

const isBox = (prefab: string) => getManifest()?.prefabs[prefab]?.group === "Primitives";

function hoverFace(e: { clientX: number; clientY: number }): (Face & { local: THREE.Vector3 }) | null {
  if (!level) return null;
  const hit = view.pick(rayFrom(e), level);
  if (!hit) return null;
  const o = level.objects[hit.index]!;
  const box = view.localBox(o.prefab);
  if (!box || !isBox(o.prefab)) { status(`${displayName(o.prefab)} isn't a box: face tools work on the cube and the concrete blocks.`); return null; }
  const f = faceAt(o, box, hit.point);
  return { index: hit.index, axis: f.axis, sign: f.sign, local: f.local };
}

function drawFaceOverlay(): void {
  if (!level) { faceOverlay.clear(); return; }
  const quad = (f: Face | null) => {
    if (!f) return null;
    const o = level!.objects[f.index]; const box = o && view.localBox(o.prefab);
    return o && box ? faceCorners(o, box, f.axis, f.sign) : null;
  };
  faceOverlay.selected(settings.tool === "face" ? quad(faceSel) : null);
  faceOverlay.hover(settings.tool === "face" && faceHover && !faceModal ? quad(faceHover) : null);
  let rings: THREE.Vector3[][] = [];
  if (settings.tool === "cut") {
    const src = cutSlide ?? (faceHover ? { index: faceHover.index, axis: cutAxisFromHover(level.objects[faceHover.index]!, view.localBox(level.objects[faceHover.index]!.prefab)!, faceHover.axis, faceHover.local), t: -1 } : null);
    if (src) {
      const o = level.objects[src.index]!; const box = view.localBox(o.prefab)!;
      const ts = src.t >= 0 ? [src.t] : Array.from({ length: cutCount }, (_, k) => (k + 1) / (cutCount + 1));
      rings = ts.map((t) => cutRing(o, box, src.axis, t));
    }
  }
  faceOverlay.showRings(rings);
}

function faceToolMove(e?: PointerEvent): void {
  if (!level) return;
  const ev = e ?? { clientX: lastMouse.x, clientY: lastMouse.y };
  if (cutSlide) {
    const o = level.objects[cutSlide.index]!; const box = view.localBox(o.prefab)!;
    const a = toScreen(cutRing(o, box, cutSlide.axis, 0).reduce((s, p) => s.add(p), new THREE.Vector3()).multiplyScalar(0.25));
    const b = toScreen(cutRing(o, box, cutSlide.axis, 1).reduce((s, p) => s.add(p), new THREE.Vector3()).multiplyScalar(0.25));
    const ab = b.clone().sub(a);
    let t = ab.lengthSq() > 1 ? new THREE.Vector2(ev.clientX, ev.clientY).sub(a).dot(ab) / ab.lengthSq() : 0.5;
    t = Math.min(0.98, Math.max(0.02, t));
    if (snapping() && settings.snap.mode === "grid") {
      const L = lengthAlong(o, box, cutSlide.axis);
      const step = settings.snap.move / Math.max(1e-6, L);
      if (step < 0.5) t = Math.min(1 - step, Math.max(step, Math.round(t / step) * step));
    }
    cutSlide.t = t;
    const L = lengthAlong(o, box, cutSlide.axis);
    hint(`Loop cut at ${fmt(t * L)} of ${fmt(L)} (${Math.round(t * 100)}%)  ·  click to cut · Esc cancel · Ctrl flips grid snap`);
  } else {
    if (faceDown && e && Math.hypot(e.clientX - faceDown.x, e.clientY - faceDown.y) > 4) {
      faceSel = faceDown.face;
      const start = new THREE.Vector2(faceDown.x, faceDown.y);
      faceDown = null;
      startFaceModal("pull", start);
      return;
    }
    faceHover = hoverFace(ev);
    if (settings.tool === "cut" && faceHover) hint(`${cutCount} cut${cutCount > 1 ? "s" : ""}  ·  wheel or +/- for more · click to cut`);
    else if (!faceModal) hint(null);
  }
  drawFaceOverlay();
}

function faceToolDown(e: PointerEvent): void {
  if (!level) return;
  if (faceModal) { confirmFaceModal(); return; }
  if (settings.tool === "cut") {
    if (cutSlide) { applyCut(cutSlide.index, cutSlide.axis, [cutSlide.t]); cutSlide = null; hint(null); return; }
    const f = hoverFace(e);
    if (!f) return;
    const o = level.objects[f.index]!;
    const axis = cutAxisFromHover(o, view.localBox(o.prefab)!, f.axis, f.local);
    if (cutCount === 1) { cutSlide = { index: f.index, axis, t: 0.5 }; faceToolMove(e); }
    else applyCut(f.index, axis, Array.from({ length: cutCount }, (_, k) => (k + 1) / (cutCount + 1)));
    return;
  }
  const f = hoverFace(e);
  if (!f) { faceSel = null; drawFaceOverlay(); return; }
  faceSel = { index: f.index, axis: f.axis, sign: f.sign };
  faceDown = { x: e.clientX, y: e.clientY, face: faceSel };
  setSelection([f.index]);
  drawFaceOverlay();
}
window.addEventListener("pointerup", () => { faceDown = null; if (faceModal?.fromDrag) confirmFaceModal(); });

// Wheel changes the number of cuts while hovering a box with the Cut tool (instead of zooming).
canvas.addEventListener("wheel", (e) => {
  if (settings.tool !== "cut" || !faceHover || cutSlide) return;
  e.preventDefault();
  e.stopImmediatePropagation();
  cutCount = Math.max(1, Math.min(32, cutCount + (e.deltaY < 0 ? 1 : -1)));
  faceToolMove();
}, { capture: true, passive: false });

function applyCut(index: number, axis: number, ts: number[]): void {
  if (!level) return;
  const o = level.objects[index]!;
  const box = view.localBox(o.prefab);
  if (!box) return;
  history.push(`Loop cut ×${ts.length}`, level.objects);
  const bounds = [0, ...ts.slice().sort((a, b) => a - b), 1];
  const ids = new Set(level.objects.map((x) => x.id));
  const pieces = bounds.slice(0, -1).map((t0, k) => {
    const p = slab(o, box, axis, t0, bounds[k + 1]!);
    if (k > 0) { p.id = newObjectId(level!, ids); ids.add(p.id); }
    return p;
  });
  level.objects.splice(index, 1, ...pieces);
  selected.clear();
  pieces.forEach((_, k) => selected.add(index + k));
  faceHover = null; faceSel = null;
  view.rebuild(level).then(() => { afterSelection(); drawFaceOverlay(); });
  markDirty();
  status(`Cut ${displayName(o.prefab)} into ${pieces.length} pieces (each is its own object: move, extrude or color them separately).`);
}

function startFaceModal(kind: "pull" | "extrude", startMouse?: THREE.Vector2): void {
  if (!level) return;
  const face = faceSel ?? (faceHover ? { index: faceHover.index, axis: faceHover.axis, sign: faceHover.sign } : null);
  if (!face) { status("Click a face of a cube or concrete block first."); return; }
  const o = level.objects[face.index]!;
  const box = view.localBox(o.prefab);
  if (!box) return;
  const before = clone(level.objects);
  let target = face.index;
  const orig = clone([o])[0]!;
  if (kind === "extrude") {
    const fresh = slab(o, box, face.axis, face.sign > 0 ? 1 : -0.001, face.sign > 0 ? 1.001 : 0);
    fresh.id = newObjectId(level);
    level.objects.unshift(fresh);
    face.index += 1; // the original moved down one place
    target = 0;
    selected.clear(); selected.add(0);
  }
  const corners = faceCorners(orig, box, face.axis, face.sign);
  faceModal = {
    kind, face: { ...face }, target, orig, before,
    startMouse: (startMouse ?? lastMouse).clone(), typed: "",
    center: corners.reduce((s, p) => s.add(p), new THREE.Vector3()).multiplyScalar(0.25),
    normal: faceNormal(orig, face.axis, face.sign),
    ready: kind !== "extrude",
    fromDrag: !!startMouse,
  };
  faceSel = face;
  placeGizmo();
  const go = () => { if (faceModal) { faceModal.ready = true; updateFaceModal(); } };
  if (kind === "extrude") view.rebuild(level).then(go); else go();
}

function updateFaceModal(e?: PointerEvent): void {
  if (!faceModal || !level) return;
  const fm = faceModal;
  if (!fm.ready) return;
  const box = view.localBox(fm.orig.prefab);
  if (!box) return;
  const mouse = e ? new THREE.Vector2(e.clientX, e.clientY) : lastMouse.clone();
  const L = lengthAlong(fm.orig, box, fm.face.axis);
  const typed = fm.typed !== "" && fm.typed !== "-" && fm.typed !== "." ? parseFloat(fm.typed) : null;
  let d: number;
  if (typed !== null) d = typed;
  else {
    const s = toScreen(fm.center.clone().add(fm.normal)).sub(toScreen(fm.center));
    d = s.lengthSq() > 1e-6 ? mouse.clone().sub(fm.startMouse).dot(s) / s.lengthSq() : 0;
    if (snapping()) d = stepSnap(d, settings.snap.move);
  }
  const k = fm.face.axis;
  if (fm.kind === "pull") {
    d = Math.max(d, -L + 0.01);
    const r = d / L;
    level.objects[fm.target] = slab(fm.orig, box, k, fm.face.sign > 0 ? 0 : -r, fm.face.sign > 0 ? 1 + r : 1);
    level.objects[fm.target]!.id = fm.orig.id;
  } else {
    d = Math.max(d, 0.01);
    const r = d / L;
    const id = level.objects[0]!.id;
    level.objects[0] = slab(fm.orig, box, k, fm.face.sign > 0 ? 1 : -r, fm.face.sign > 0 ? 1 + r : 0);
    level.objects[0]!.id = id;
  }
  view.update(level, [fm.target]);
  view.showSelection(level, selected);
  faceSel = fm.kind === "pull" ? { index: fm.target, axis: k, sign: fm.face.sign } : { index: 0, axis: k, sign: fm.face.sign };
  drawFaceOverlay();
  scheduleProps();
  const len = fm.kind === "pull" ? L + d : d;
  hint(`${fm.kind === "pull" ? "Move face" : "Extrude"} ${fmt(d)}${fm.typed ? `   [${fm.typed}]` : ""}  ·  new length ${fmt(len)}  ·  type a value · Ctrl flips grid snap · Enter/click OK · Esc cancel`);
}

function confirmFaceModal(): void {
  if (!faceModal || !level) return;
  const fm = faceModal;
  faceModal = null;
  history.push(fm.kind === "pull" ? "Move face" : "Extrude", fm.before);
  hint(null);
  markDirty();
  afterSelection();
  drawFaceOverlay();
  status(fm.kind === "extrude" ? "Extruded a new block. Press E again to keep extruding from its end." : "Face moved.");
}

function cancelFaceModal(): void {
  if (!faceModal || !level) return;
  const fm = faceModal;
  faceModal = null;
  level.objects = fm.before;
  faceSel = { index: fm.kind === "extrude" ? fm.face.index - 1 : fm.face.index, axis: fm.face.axis, sign: fm.face.sign };
  selected.clear(); selected.add(faceSel.index);
  hint(null);
  view.rebuild(level).then(() => { afterSelection(); drawFaceOverlay(); });
}

// ---------- keyboard ----------
window.addEventListener("keydown", (e) => {
  keysDown.add(e.code);
  if (e.key === "Control") { applyGizmoSnap(); if (modal) updateModal(); }
  const t = e.target as HTMLElement;
  if (t && (t.tagName === "INPUT" || t.tagName === "SELECT" || t.tagName === "TEXTAREA")) return;
  if (rig.busy) return;
  const ctrl = e.ctrlKey || e.metaKey;
  const unity = settings.keymap === "unity";
  const k = e.code;

  // Always available
  if (ctrl && k === "KeyO") { e.preventDefault(); doOpen(); return; }
  if (ctrl && k === "KeyS") { e.preventDefault(); doSave(e.shiftKey); return; }
  if (ctrl && k === "KeyT") { e.preventDefault(); doTest(); return; }
  if (ctrl && k === "KeyZ") { e.preventDefault(); undo(e.shiftKey); return; }
  if (ctrl && k === "KeyY") { e.preventDefault(); undo(true); return; }
  if (!level) return;

  if (modal) {
    e.preventDefault();
    if (k === "Escape") cancelModal();
    else if (k === "Enter" || k === "NumpadEnter" || k === "Space") confirmModal();
    else if (k === "KeyX" || k === "KeyY" || k === "KeyZ") {
      const a = { KeyX: 0, KeyY: 1, KeyZ: 2 }[k]!;
      // Blender: once = global axis, twice = local axis, three times = free
      if (modal.axis !== a) { modal.axis = a; modal.local = false; }
      else if (!modal.local) modal.local = true;
      else { modal.axis = null; modal.local = false; }
      updateModal();
    } else if (k === "KeyG" || k === "KeyR" || k === "KeyS") {
      modal.kind = ({ KeyG: "grab", KeyR: "rotate", KeyS: "scale" } as const)[k];
      updateModal();
    } else if (k === "Backspace") { modal.typed = modal.typed.slice(0, -1); updateModal(); }
    else if (/^[0-9]$/.test(e.key) || e.key === "." || (e.key === "-" && modal.typed === "")) { modal.typed += e.key; updateModal(); }
    else if (e.key === "-") { modal.typed = modal.typed.startsWith("-") ? modal.typed.slice(1) : "-" + modal.typed; updateModal(); }
    return;
  }
  if (gizmo.dragging) return;

  if (faceModal) {
    e.preventDefault();
    if (k === "Escape") cancelFaceModal();
    else if (k === "Enter" || k === "NumpadEnter" || k === "Space") confirmFaceModal();
    else if (k === "Backspace") { faceModal.typed = faceModal.typed.slice(0, -1); updateFaceModal(); }
    else if (/^[0-9]$/.test(e.key) || e.key === "." || (e.key === "-" && faceModal.typed === "")) { faceModal.typed += e.key; updateFaceModal(); }
    return;
  }
  if (k === "Tab") { e.preventDefault(); setTool(settings.tool === "face" ? lastObjectTool : "face"); return; }
  if (ctrl && k === "KeyR") { e.preventDefault(); setTool("cut"); return; }
  if (settings.tool === "face" && k === "KeyE" && !ctrl) { e.preventDefault(); startFaceModal("extrude"); return; }
  if (settings.tool === "face" && k === "KeyG" && !ctrl && !e.shiftKey) { e.preventDefault(); startFaceModal("pull"); return; }
  if ((settings.tool === "face" || settings.tool === "cut") && k === "Escape") {
    if (cutSlide) { cutSlide = null; drawFaceOverlay(); return; }
    if (faceSel) { faceSel = null; drawFaceOverlay(); return; }
    setTool(lastObjectTool); return;
  }
  if (settings.tool === "cut" && (e.key === "+" || e.key === "=" || e.key === "-")) { cutCount = Math.max(1, Math.min(32, cutCount + (e.key === "-" ? -1 : 1))); faceToolMove(); return; }

  if (ctrl && k === "KeyC") { e.preventDefault(); return copySelection(); }
  if (ctrl && k === "KeyV") { e.preventDefault(); return paste(); }
  if (ctrl && k === "KeyX") { e.preventDefault(); copySelection(); return deleteSelection(); }
  if (ctrl && k === "KeyD") { e.preventDefault(); return duplicate(false); }
  if (ctrl && k === "KeyI") { e.preventDefault(); return invertSelection(); }
  if (ctrl && k === "KeyA") { e.preventDefault(); return selectAll(); }
  if (k === "Escape") { if (armedPrefab) armPrefab(null); else setSelection([]); return; }
  if (k === "Delete") return deleteSelection();
  if (k === "End") return dropToGround();
  if (k === "KeyH" && e.altKey) { e.preventDefault(); return unhideAll(); }
  if (k === "KeyH" && e.shiftKey) return isolate();
  if (k === "KeyH") return hideSelected();
  if (k === "KeyG" && e.shiftKey) return selectSimilar();
  if (k === "KeyZ" && e.shiftKey) return toggleWire();
  if (k === "KeyF" || k === "NumpadDecimal") return frameSelection();
  if (k === "Numpad1") return rig.view(ctrl ? "back" : "front");
  if (k === "Numpad3") return rig.view(ctrl ? "left" : "right");
  if (k === "Numpad7") return rig.view(ctrl ? "bottom" : "top");

  if (unity) {
    if (k === "KeyQ") return setTool("select");
    if (k === "KeyW") return setTool("move");
    if (k === "KeyE") return setTool("rotate");
    if (k === "KeyR") return setTool("scale");
    if (k === "KeyG") return startModal("grab");
  } else {
    if (k === "KeyG") return startModal("grab");
    if (k === "KeyR") return startModal("rotate");
    if (k === "KeyS") return startModal("scale");
    if (k === "KeyD" && e.shiftKey) { e.preventDefault(); return duplicate(true); }
    if (k === "KeyX") return deleteSelection();
    if (k === "KeyA" && e.altKey) { e.preventDefault(); return setSelection([]); }
    if (k === "KeyA") return selectAll();
    if (k === "KeyI" && !ctrl) return invertSelection();
  }
});

// ---------- properties panel ----------
let propsPending = 0;
function scheduleProps(): void { cancelAnimationFrame(propsPending); propsPending = requestAnimationFrame(renderProps); }

function numInput(value: number | null, cls: string, onChange: (v: number) => void): HTMLInputElement {
  const el = document.createElement("input");
  el.type = "number"; el.step = "any"; el.className = cls;
  if (value === null) { el.placeholder = "mixed"; el.value = ""; }
  else el.value = String(Math.round(value * 1000) / 1000);
  el.addEventListener("change", () => { const v = parseFloat(el.value); if (Number.isFinite(v)) onChange(v); });
  el.addEventListener("keydown", (e) => { if (e.key === "Enter") el.blur(); });
  return el;
}
function row(label: string, ...inputs: HTMLElement[]): HTMLDivElement {
  const r = document.createElement("div");
  r.className = inputs.length === 1 ? "row two" : "row";
  const l = document.createElement("label"); l.textContent = label;
  r.append(l, ...inputs);
  return r;
}
function button(text: string, onClick: () => void, title = ""): HTMLButtonElement {
  const b = document.createElement("button"); b.textContent = text; b.onclick = onClick; if (title) b.title = title; return b;
}
function editSelected(label: string, fn: (o: LevelObject) => void): void {
  if (!level) return;
  history.push(label, level.objects);
  for (const i of selected) fn(level.objects[i]!);
  view.update(level, selected);
  view.showSelection(level, selected);
  markDirty();
  placeGizmo();
  renderProps();
}
const toHex = (c: [number, number, number]) => "#" + c.map((v) => Math.round(Math.max(0, Math.min(1, v)) * 255).toString(16).padStart(2, "0")).join("");
const fromHex = (h: string): [number, number, number] => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16) / 255) as [number, number, number];
const same = (vals: number[]) => (vals.every((v) => Math.abs(v - vals[0]!) < 1e-4) ? vals[0]! : null);

function renderProps(): void {
  const body = $("propsBody");
  if (document.activeElement && body.contains(document.activeElement)) return; // don't fight the user's typing
  body.textContent = "";
  body.classList.toggle("muted", !selected.size);
  if (!level || !selected.size) { body.textContent = "Nothing selected"; return; }
  const idx = [...selected];
  const objs = idx.map((i) => level!.objects[i]!);
  const first = level.objects[activeIndex()]!;

  const name = document.createElement("div");
  name.className = "pname";
  const types = new Set(objs.map((o) => o.prefab));
  name.textContent = idx.length === 1 ? displayName(first.prefab) : `${idx.length} objects${types.size === 1 ? ` · ${displayName(first.prefab)}` : ""}`;
  body.append(name);
  if (idx.length === 1) {
    const id = document.createElement("div"); id.className = "muted"; id.textContent = `${first.prefab} · id ${first.id}`;
    body.append(id);
    if (view.isPlaceholder(first.prefab)) {
      const w = document.createElement("div"); w.className = "warn"; w.textContent = "No model for this object yet: shown as a box.";
      body.append(w);
    }
  }

  const axes = ["ax-x", "ax-y", "ax-z"];
  // Position / rotation / scale; with several objects, a typed value applies to all and blanks mean "mixed".
  body.append(row("Position", ...[0, 1, 2].map((k) => numInput(same(objs.map((o) => o.position[k]!)), axes[k]!, (v) => editSelected("Move", (x) => { x.position[k] = v; })))));
  const euls = objs.map((o) => unityEuler(o.rotation));
  body.append(row("Rotation", ...[0, 1, 2].map((k) => numInput(same(euls.map((e) => e[k]!)), axes[k]!, (v) => editSelected("Rotate", (x) => {
    const e2 = unityEuler(x.rotation); e2[k] = v; x.rotation = unityQuatFromEuler(e2);
  })))));
  body.append(row("Scale", ...[0, 1, 2].map((k) => numInput(same(objs.map((o) => o.scale[k]!)), axes[k]!, (v) => editSelected("Scale", (x) => { x.scale[k] = v; })))));

  const colorIn = document.createElement("input");
  colorIn.type = "color";
  colorIn.value = first.color ? toHex(first.color) : "#ffffff";
  colorIn.addEventListener("change", () => editSelected("Color", (x) => { x.color = fromHex(colorIn.value); }));
  const tint = document.createElement("select");
  tint.innerHTML = `<option value="on">Tinted</option><option value="off">No tint</option>`;
  tint.value = first.color ? "on" : "off";
  tint.addEventListener("change", () => editSelected("Color", (x) => { x.color = tint.value === "on" ? (x.color ?? [1, 1, 1]) : null; }));
  body.append(row("Color", colorIn), row("", tint));

  if (objs.every((o) => isConcrete(o.prefab))) {
    const sel = document.createElement("select");
    for (const [v, n] of Object.entries(CONCRETE_TYPES)) if (v !== "0") sel.add(new Option(n, v));
    sel.value = String(first.concreteType || 1);
    sel.addEventListener("change", () => editSelected("Concrete type", (x) => { x.concreteType = Number(sel.value); }));
    body.append(row("Type", sel));
  }

  const r1 = document.createElement("div"); r1.className = "btnrow";
  r1.append(
    button("Duplicate", () => duplicate(false), "Ctrl+D"), button("Delete", deleteSelection, "Del"),
    button("Drop", dropToGround, "Drop to the surface below (End)"), button("Hide", hideSelected, "H"), button("Lock", lockSelected),
  );
  body.append(r1);

  if (idx.length >= 2) {
    const lab = document.createElement("div"); lab.className = "sublabel"; lab.textContent = "Align (by bounding box)";
    body.append(lab);
    for (const a of [0, 1, 2]) {
      const r = document.createElement("div"); r.className = "btnrow";
      const n = "XYZ"[a]!;
      r.append(button(`${n} min`, () => align(a, "min")), button(`${n} center`, () => align(a, "center")), button(`${n} max`, () => align(a, "max")));
      if (idx.length >= 3) r.append(button(`Spread ${n}`, () => distribute(a), `Space evenly along ${n}`));
      body.append(r);
    }
  }
}

// ---------- level panel / top bar ----------
let levelPanelTimer = 0;
function scheduleLevelPanel(): void { clearTimeout(levelPanelTimer); levelPanelTimer = window.setTimeout(renderLevelPanel, 300); }
function renderLevelPanel(): void {
  const body = $("levelBody");
  if (!level) { body.textContent = "No level open"; return; }
  body.classList.remove("muted");
  const bytes = writeLevel(level).length;
  const issues = validateLevel(level);
  const errs = issues.filter((i) => i.severity === "error").length;
  const missing = new Set(level.objects.map((o) => o.prefab).filter((p) => view.isPlaceholder(p)));
  body.innerHTML = "";
  const add = (html: string, cls = "") => { const d = document.createElement("div"); d.innerHTML = html; if (cls) d.className = cls; body.append(d); };
  add(`<b>${escapeHtml(title())}</b>`);
  add(`${level.objects.length.toLocaleString()} objects · ${(bytes / 1048576).toFixed(2)} MB${view.hidden.size ? ` · ${view.hidden.size} hidden` : ""}`);
  add(`Terrain ${level.heightmap.width}×${level.heightmap.height}, ${level.paint.layerIds.length} paint layer(s)`, "muted");
  add(errs ? `${errs} problem(s): ${escapeHtml(issues.find((i) => i.severity === "error")!.message)}` : `${issues.length} note(s), no problems`, errs ? "warn" : "muted");
  if (missing.size) add(`Shown as boxes (no model yet): ${[...missing].map((p) => escapeHtml(displayName(p))).join(", ")}`, "muted");
  add(isTauri ? "Test in game: pick your test-slot level in the helper extension, click Test, then open that level in Shredsauce." : "Test in game needs the desktop app.", "muted");
}
const escapeHtml = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

function refreshTop(): void {
  $("fileName").textContent = level ? `${title()}${dirty ? " •" : ""}` : "";
  $("stats").textContent = level ? `${selected.size ? `${selected.size} selected · ` : ""}${level.objects.length.toLocaleString()} objects` : "";
  for (const id of ["btnSave", "btnSaveAs", "btnTest"]) ($(id) as HTMLButtonElement).disabled = !level;
  ($("btnUndo") as HTMLButtonElement).disabled = !history.canUndo;
  ($("btnRedo") as HTMLButtonElement).disabled = !history.canRedo;
  document.title = level ? `${title()}${dirty ? " •" : ""} – Sauce Editor` : "Sauce Editor";
}

// ---------- keys help ----------
function renderKeys(): void {
  const unity = settings.keymap === "unity";
  const k = (s: string) => s.split("+").map((p) => `<kbd>${p}</kbd>`).join("+");
  const lines = unity ? [
    `${k("Q")} select ${k("W")} move ${k("E")} rotate ${k("R")} scale`,
    `${k("Ctrl+D")} duplicate · ${k("Del")} delete · ${k("F")} frame`,
    `${k("Ctrl+C")}/${k("Ctrl+V")} copy/paste · ${k("Ctrl+A")} all`,
    `${k("H")} hide · ${k("Shift+H")} isolate · ${k("Alt+H")} show all`,
    `${k("End")} drop to ground · ${k("Shift+G")} select same type`,
    `Alt+left orbit · middle pan · Alt+right zoom · wheel zooms to cursor`,
    `Right-drag + ${k("W")}${k("A")}${k("S")}${k("D")} fly · ${k("Ctrl")} flips snapping`,
    `${k("Tab")} face tool: drag a face · ${k("E")} extrude · ${k("Ctrl+R")} loop cut (wheel: more cuts)`,
  ] : [
    `${k("G")} move ${k("R")} rotate ${k("S")} scale, then ${k("X")}/${k("Y")}/${k("Z")} (twice: local), type a value, ${k("Enter")}`,
    `${k("Shift+D")} duplicate · ${k("X")}/${k("Del")} delete · ${k("F")} frame`,
    `${k("A")} all · ${k("Alt+A")} none · ${k("Ctrl+I")} invert · ${k("Shift+G")} same type`,
    `${k("Ctrl+C")}/${k("Ctrl+V")} copy/paste · ${k("End")} drop to ground`,
    `${k("H")} hide · ${k("Shift+H")} isolate · ${k("Alt+H")} show all`,
    `Middle orbit · Shift+middle pan · Ctrl+middle zoom · Alt+left orbit`,
    `Right-drag + ${k("W")}${k("A")}${k("S")}${k("D")} fly · ${k("Ctrl")} flips snapping · numpad views`,
    `${k("Tab")} face tool: drag a face · ${k("E")} extrude · ${k("Ctrl+R")} loop cut (wheel: more cuts)`,
  ];
  document.querySelector(".keys")!.innerHTML = lines.map((l) => `<div>${l}</div>`).join("");
}

// ---------- toolbar & settings ----------
function syncToolbar(): void {
  document.querySelectorAll<HTMLButtonElement>("#toolSeg button").forEach((b) => b.classList.toggle("on", b.dataset.tool === settings.tool));
  ($("orientSel") as HTMLSelectElement).value = settings.orientation;
  ($("pivotSel") as HTMLSelectElement).value = settings.pivot;
  $("snapBtn").classList.toggle("on", settings.snap.enabled);
  ($("snapMode") as HTMLSelectElement).value = settings.snap.mode;
  ($("snapMove") as HTMLInputElement).value = String(settings.snap.move);
  ($("snapRot") as HTMLInputElement).value = String(settings.snap.rotate);
  ($("snapScale") as HTMLInputElement).value = String(settings.snap.scale);
  ($("snapAlign") as HTMLInputElement).checked = settings.snap.alignToSurface;
  $("snapAlign").parentElement!.style.display = settings.snap.mode === "surface" ? "" : "none";
  $("wireBtn").classList.toggle("on", settings.wireframe);
  ($("keymap") as HTMLSelectElement).value = settings.keymap;
}
document.querySelectorAll<HTMLButtonElement>("#toolSeg button").forEach((b) => b.addEventListener("click", () => setTool(b.dataset.tool as Tool)));
$("orientSel").addEventListener("change", (e) => { settings.orientation = (e.target as HTMLSelectElement).value as "global" | "local"; saveSettings(); placeGizmo(); });
$("pivotSel").addEventListener("change", (e) => { settings.pivot = (e.target as HTMLSelectElement).value as "median" | "individual"; saveSettings(); });
$("snapBtn").addEventListener("click", toggleSnap);
$("snapMode").addEventListener("change", (e) => { settings.snap.mode = (e.target as HTMLSelectElement).value as typeof settings.snap.mode; saveSettings(); syncToolbar(); applyGizmoSnap(); });
const numSetting = (id: string, set: (v: number) => void) => $(id).addEventListener("change", (e) => {
  const v = parseFloat((e.target as HTMLInputElement).value);
  if (Number.isFinite(v) && v >= 0) { set(v); saveSettings(); applyGizmoSnap(); }
  syncToolbar();
});
numSetting("snapMove", (v) => { settings.snap.move = v; });
numSetting("snapRot", (v) => { settings.snap.rotate = v; });
numSetting("snapScale", (v) => { settings.snap.scale = v; });
$("snapAlign").addEventListener("change", (e) => { settings.snap.alignToSurface = (e.target as HTMLInputElement).checked; saveSettings(); });
$("wireBtn").addEventListener("click", toggleWire);
$("keymap").addEventListener("change", (e) => {
  settings.keymap = (e.target as HTMLSelectElement).value as "blender" | "unity"; saveSettings(); renderKeys();
  toast(settings.keymap === "unity" ? "Unity keys: Q/W/E/R tools, Alt+left orbit, middle pan, Ctrl+D duplicate" : "Blender keys: G/R/S, middle orbit, Shift+D duplicate");
});

// Left panel tabs
document.querySelectorAll<HTMLButtonElement>(".tabs button").forEach((b) => b.addEventListener("click", () => {
  document.querySelectorAll(".tabs button").forEach((x) => x.classList.toggle("on", x === b));
  document.querySelectorAll<HTMLElement>(".tabpane").forEach((p) => p.classList.toggle("on", p.dataset.pane === b.dataset.tab));
  if (b.dataset.tab === "outliner") { outliner.reveal(); outliner.refresh(level, view, selected); }
}));

// Edit menu
const editItems: ([string, string, () => void] | "-")[] = [
  ["Undo", "Ctrl+Z", () => undo(false)], ["Redo", "Ctrl+Shift+Z", () => undo(true)], "-",
  ["Copy", "Ctrl+C", copySelection], ["Paste", "Ctrl+V", paste], ["Duplicate", "Ctrl+D", () => duplicate(false)], ["Delete", "Del", deleteSelection], "-",
  ["Select all", "Ctrl+A", selectAll], ["Select none", "Esc", () => setSelection([])], ["Invert selection", "Ctrl+I", invertSelection], ["Select same type", "Shift+G", selectSimilar], "-",
  ["Hide selected", "H", hideSelected], ["Show only selected", "Shift+H", isolate], ["Show everything", "Alt+H", unhideAll], ["Lock selected", "", lockSelected], "-",
  ["Drop to ground", "End", dropToGround], ["Frame selection", "F", frameSelection], ["Wireframe", "Shift+Z", toggleWire],
];
const editMenu = $("editMenu");
for (const it of editItems) {
  if (it === "-") { editMenu.append(document.createElement("hr")); continue; }
  const b = document.createElement("button");
  b.innerHTML = `<span>${it[0]}</span><span class="kb">${it[1]}</span>`;
  b.onclick = () => { editMenu.classList.remove("open"); it[2](); };
  editMenu.append(b);
}
$("btnEdit").addEventListener("click", (e) => { e.stopPropagation(); editMenu.classList.toggle("open"); });
window.addEventListener("click", () => editMenu.classList.remove("open"));

// ---------- outliner ----------
const outliner = new Outliner($("outlinerList"), $<HTMLInputElement>("outlinerFilter"), {
  select: (idx, mode) => setSelection(idx, mode),
  setHidden: (ids, h) => setHidden(ids, h),
  setLocked: (ids, l) => setLocked(ids, l),
  frame: (idx) => frameIndices(idx),
});

// ---------- palette ----------
async function buildPalette(): Promise<void> {
  const m = await loadManifest();
  const list = $("paletteList");
  const filter = $<HTMLInputElement>("paletteFilter");
  const groups = new Map<string, string[]>();
  for (const [prefab, info] of Object.entries(m.prefabs)) {
    if (prefab === "Objects/PlayerStartPosition") continue;
    let g = groups.get(info.group);
    if (!g) groups.set(info.group, (g = []));
    g.push(prefab);
  }
  const order = ["Primitives", "Rails", "Jumps", "Landings", "Pipe", "Decoration", "Features", "Other"];
  const draw = () => {
    const q = filter.value.trim().toLowerCase();
    list.textContent = "";
    for (const gname of [...groups.keys()].sort((a, b) => order.indexOf(a) - order.indexOf(b))) {
      const items = groups.get(gname)!.filter((p) => !q || displayName(p).toLowerCase().includes(q));
      if (!items.length) continue;
      const h = document.createElement("div"); h.className = "pgroup"; h.textContent = gname;
      const grid = document.createElement("div"); grid.className = "pgrid";
      for (const p of items) {
        const it = document.createElement("div");
        it.className = "pitem" + (p === armedPrefab ? " armed" : "");
        it.dataset.prefab = p;
        it.title = `${p}\nClick, then click in the level to place. Esc to stop.`;
        const url = iconUrl(p);
        if (url) { const img = document.createElement("img"); img.src = url; img.alt = ""; it.append(img); }
        else { const d = document.createElement("div"); d.className = "noimg"; d.textContent = "?"; it.append(d); }
        it.append(displayName(p));
        it.onclick = () => armPrefab(armedPrefab === p ? null : p);
        grid.append(it);
      }
      list.append(h, grid);
    }
  };
  filter.addEventListener("input", draw);
  draw();
}

// ---------- wire up ----------
$("btnOpen").onclick = doOpen;
$("btnSave").onclick = () => doSave(false);
$("btnSaveAs").onclick = () => doSave(true);
$("btnUndo").onclick = () => undo(false);
$("btnRedo").onclick = () => undo(true);
$("btnTest").onclick = doTest;
window.addEventListener("beforeunload", (e) => { if (dirty) { e.preventDefault(); e.returnValue = ""; } });

syncToolbar();
renderKeys();
buildPalette();
afterSelection();
renderLevelPanel();

// Test hooks (used by automated checks; harmless in normal use).
(window as unknown as { sauce: unknown }).sauce = {
  openBytes: (name: string, bytes: Uint8Array) => fromBytes(name, null, bytes).then(openFile),
  get level() { return level; },
  get selected() { return [...selected]; },
  select: (i: number[]) => setSelection(i),
  write: () => (level ? writeLevel(level) : null),
  settings, setTool, gizmo, camera, rig, toScreen: (v: number[]) => toScreen(new THREE.Vector3(v[0], v[1], v[2])).toArray(),
  threePos: (i: number) => (level ? toThreePos(level.objects[i]!.position).toArray() : null),
  align, distribute, dropToGround, copySelection, paste, isolate, unhideAll, selectSimilar,
  view: (v: "front" | "top") => rig.view(v),
  hidden: () => [...view.hidden],
  faceState: () => ({ faceSel, cutCount, cutSlide, faceModal: faceModal ? faceModal.kind : null }),
  corners: (i: number) => (level ? view.corners(level, i).map((p) => fromThreePos(p)) : null),
};
