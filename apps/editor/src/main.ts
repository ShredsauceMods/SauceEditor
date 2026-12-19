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
import { History, clone, type TerrainSnap } from "./history";
import { heightBrush, paintBrush, slopeTerrain, refreshTerrainMesh, falloff, type BrushShape, type HeightMode } from "./terrainTools";
import { layerColor } from "./terrain";
import { openDialog, saveBytes, sendToTestSlot, fromBytes, isTauri, type OpenedFile } from "./io";
import { settings, saveSettings, DEFAULT_SETTINGS, type Tool } from "./settings";
import { ACTIONS, CAMERA_KEYS, comboOf, prettyCombo, defaultsFor, IS_MAC, type KeyAction } from "./keybinds";

// On a Mac, every key name in the interface says ⌘/⌥ instead of Ctrl/Alt (Cmd does what Ctrl does)
if (IS_MAC) {
  const mac = (t: string) => t.replace(/\bCtrl(?=\+|\b)/g, "⌘").replace(/\bAlt(?=\+)/g, "⌥");
  const KEYISH = /\bCtrl\b|\bAlt\+/;
  const fix = (root: Node) => {
    if (root.nodeType === Node.TEXT_NODE) {
      if (KEYISH.test(root.nodeValue ?? "") && !(root.parentElement?.closest("input, textarea"))) root.nodeValue = mac(root.nodeValue ?? "");
      return;
    }
    if (!(root instanceof Element)) return;
    for (const el of [root, ...root.querySelectorAll("[title]")]) if (el.hasAttribute("title") && KEYISH.test(el.getAttribute("title")!)) el.setAttribute("title", mac(el.getAttribute("title")!));
    const w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let n = w.nextNode(); n; n = w.nextNode()) fix(n);
  };
  fix(document.body);
  new MutationObserver((ms) => { for (const m of ms) { if (m.type === "characterData") fix(m.target); else m.addedNodes.forEach(fix); } })
    .observe(document.body, { childList: true, subtree: true, characterData: true });
}
import { Gizmo } from "./gizmo";
import { PointSnapper, snapPointsOfBox, stepSnap } from "./snapping";
import { Outliner } from "./outliner";
import { ViewWidget } from "./viewWidget";
import { EditSession, type EditCtx } from "./editMode";
import { EditMesh } from "./geom/editMesh";
import { objectBox, boxToObject, buildEditMesh, commitMesh, boxesTouch, boxCorners8, type CommitCtx } from "./geom/shapeIO";
import { convexHull, clipPoints } from "./geom/hull";
import type { BoxOut } from "./geom/decompose";
import { generate, profile, GEN_DEFAULTS, type GenKind, type GenParams } from "./geom/generators";
import { ICONS, renderActionBar, openMenu, closeMenu, type Action } from "./ui";
import { TERRAIN_HALF } from "./coords";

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
const hoverLines = new THREE.LineSegments(new THREE.BufferGeometry(), new THREE.LineBasicMaterial({ color: 0x3fa9ff, transparent: true, opacity: 0.95, depthTest: false }));
hoverLines.renderOrder = 998;
scene.add(hoverLines);
const widget = new ViewWidget($("viewWidget"), (dir) => rig.viewFromDir(dir));

function resize(): void {
  const w = viewportEl.clientWidth, h = viewportEl.clientHeight;
  renderer.setSize(w, h, false);
  camera.aspect = w / Math.max(1, h);
  camera.updateProjectionMatrix();
  edit?.resize(w, h);
}
new ResizeObserver(resize).observe(viewportEl);
resize();

let lastT = performance.now();
renderer.setAnimationLoop((t) => {
  const dt = Math.min(0.1, (t - lastT) / 1000);
  lastT = t;
  rig.tick(dt);
  if (stroke) terrainTick(dt);
  if (snapMarker.visible) snapMarker.scale.setScalar(camera.position.distanceTo(snapMarker.position) * 0.006);
  for (const k of knobs.children) k.scale.setScalar(camera.position.distanceTo(k.position) * 0.012);
  if (pivotMarker.visible) pivotMarker.scale.setScalar(camera.position.distanceTo(pivotMarker.position) * 0.008);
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
let edit: EditSession | null = null;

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
    if (rtab === "terrain") renderTerrainPanel();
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
  if (edit) exitEdit(true);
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

type TestFrom = "start" | "here" | "feature";
const TEST_LABEL: Record<TestFrom, string> = { start: "Test in game", here: "Test from here", feature: "Test this feature" };

/**
 * Where the rider should start for a quick test (only in the copy sent to the game; the level you
 * save keeps its real start). "here": on the ground in the middle of the view, facing the way the
 * camera looks. "feature": a run-up before the selection, approaching it the way the camera looks.
 */
function testStart(from: TestFrom): { pos: THREE.Vector3; dir: THREE.Vector3 } | null {
  if (!level || from === "start") return null;
  const dir = new THREE.Vector3(); camera.getWorldDirection(dir); dir.y = 0;
  if (dir.lengthSq() < 1e-6) dir.set(0, 0, 1);
  dir.normalize();
  const ground = (x: number, z: number, fallback: number) => {
    const ray = new THREE.Raycaster(new THREE.Vector3(x, 5000, z), new THREE.Vector3(0, -1, 0));
    const hit = view.pick(ray, level!) ;
    const g = terrainHeight(x, z);
    const hy = hit && hit.point ? hit.point.y : -Infinity;
    return Math.max(hy, g ?? -Infinity, Number.isFinite(hy) || g != null ? -Infinity : fallback);
  };
  if (from === "here") {
    const r = canvas.getBoundingClientRect();
    const hit = surfaceAt({ clientX: r.left + r.width / 2, clientY: r.top + r.height / 2 });
    const p = hit ? hit.point.clone() : camera.position.clone();
    p.y = ground(p.x, p.z, p.y);
    return { pos: p, dir };
  }
  if (!selected.size) return null;
  const box = new THREE.Box3();
  for (const i of selected) for (const c of view.corners(level, i)) box.expandByPoint(c);
  const c = box.getCenter(new THREE.Vector3());
  // start before the feature's near side, so the run-up is runUp long
  const half = Math.abs(box.getSize(new THREE.Vector3()).dot(new THREE.Vector3(Math.abs(dir.x), 0, Math.abs(dir.z)))) / 2;
  const p = c.clone().addScaledVector(dir, -(half + settings.runUp));
  p.y = ground(p.x, p.z, box.min.y);
  return { pos: p, dir };
}

async function doTest(from: TestFrom = settings.testFrom): Promise<void> {
  if (!level) return;
  if (edit) exitEdit(true);
  if (from === "feature" && !selected.size) { toast("Select the jump or feature first, then Test this feature."); return; }
  const errors = validateLevel(level).filter((i) => i.severity === "error");
  if (errors.length && !confirm(`This level has ${errors.length} problem(s), e.g. "${errors[0]!.message}". Test anyway?`)) return;
  let send: Level = level;
  const st = testStart(from);
  if (st) {
    const si = level.objects.findIndex((o) => o.prefab === "Objects/PlayerStartPosition");
    if (si < 0) { toast("This level has no start position to move, so the test starts where the level does."); }
    else {
      const o = level.objects[si]!;
      // keep the start's own height above the ground
      const og = toThreePos(o.position);
      const lift = Math.min(5, Math.max(0, og.y - (terrainHeight(og.x, og.z) ?? og.y)));
      const pos = st.pos.clone(); pos.y += lift || 0.5;
      // turn to face dir (yaw only, in the game's axes)
      const u = fromThreePos(st.dir);
      const yaw = Math.atan2(u[0], u[2]);
      const copy = { ...o, position: fromThreePos(pos), rotation: [0, Math.sin(yaw / 2), 0, Math.cos(yaw / 2)] as LevelObject["rotation"] };
      send = { ...level, objects: level.objects.map((x, i) => (i === si ? copy : x)) };
    }
  }
  const r = await sendToTestSlot(writeLevel(send), title());
  const where = from === "here" ? " Starts where your view is centred." : from === "feature" ? ` Starts ${settings.runUp} before the selected feature.` : "";
  toast(r.ok ? `Sent.${where} Open your test-slot level again in the game's level list (no page reload needed).` : r.message, 7000);
  status(r.ok ? `Sent to the test slot.${where}` : r.message);
}
function testMenu(x: number, y: number): void {
  const pick = (f: TestFrom) => () => { settings.testFrom = f; saveSettings(); syncTestButton(); doTest(f); };
  openMenu(x, y, [
    { label: "From the start", keys: "Ctrl+T", run: pick("start"), title: "Ride the level from its real start" },
    { label: "From here", keys: "Ctrl+Shift+T", run: pick("here"), title: "Start on the ground in the middle of your view, facing where the camera looks" },
    { label: `Before the selected feature (${settings.runUp} run-up)`, run: pick("feature"), title: "Start a run-up before what you selected, coming from the camera's side" },
    "-",
    { label: "Run-up length…", run: () => { const v = parseFloat(window.prompt?.("Run-up before the feature (units)", String(settings.runUp)) ?? ""); if (v > 0) { settings.runUp = v; saveSettings(); } } },
  ]);
}
function syncTestButton(): void {
  $("btnTest").textContent = TEST_LABEL[settings.testFrom];
  $("btnTest").title = `${TEST_LABEL[settings.testFrom]} (the ▾ picks where the ride starts)`;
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
rig.keysBlocked = () => !!modal || !!edit?.modal || gizmo.dragging;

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
  if (edit) exitEdit(true);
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
  refreshActions();
  drawKnobs();
  drawPivotMarker();
}

let boxStart: THREE.Vector2 | null = null;
const boxEl = document.createElement("div");
boxEl.style.cssText = "position:fixed;border:1px dashed #ffb347;background:rgba(255,179,71,.08);pointer-events:none;display:none;z-index:5";
document.body.appendChild(boxEl);

canvas.addEventListener("pointerdown", (e) => {
  if (!level || e.button !== 0 || rig.busy) return;
  if (e.altKey && !(edit && edit.selMode === "edge")) return; // Alt+left orbits (except Alt+click = edge loop)
  if (modal) { confirmModal(); return; }
  if (gizmo.busy) return;
  if (edit) { edit.pointerDown(e); return; }
  if (armedPrefab) { placeAt(e); return; }
  boxStart = new THREE.Vector2(e.clientX, e.clientY);
});
window.addEventListener("pointermove", (e) => {
  if (modal) { updateModal(e); return; }
  if (edit) { if (e.target === canvas || edit.modal) edit.pointerMove(e); return; }
  if (!boxStart) { if (e.target === canvas && rtab !== "terrain") scheduleHover(e); else setHover(null); return; }
  const x = Math.min(boxStart.x, e.clientX), y = Math.min(boxStart.y, e.clientY);
  const w = Math.abs(e.clientX - boxStart.x), h = Math.abs(e.clientY - boxStart.y);
  if (w + h > 6) Object.assign(boxEl.style, { display: "block", left: `${x}px`, top: `${y}px`, width: `${w}px`, height: `${h}px` });
});
window.addEventListener("pointerup", (e) => {
  if (edit && e.button === 0) { edit.pointerUp(e); return; }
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
  const what = !prefab ? "" : prefab.startsWith("gen:") ? GEN_NAMES[prefab.slice(4) as GenKind] : prefab.startsWith("part:") ? loadParts()[Number(prefab.slice(5))]?.name ?? "part" : displayName(prefab);
  status(prefab ? `Click to place ${what}. Esc to stop.` : "Ready");
  if (!prefab) document.querySelector(".genpanel")?.remove();
}

function placeAt(e: { clientX: number; clientY: number }, prefab: string | null = armedPrefab): void {
  if (!level || !prefab) return;
  const armedBefore = armedPrefab;
  armedPrefab = prefab;
  try { placeArmed(e); } finally { armedPrefab = armedBefore; }
}
function placeArmed(e: { clientX: number; clientY: number }): void {
  if (!level || !armedPrefab) return;
  if (armedPrefab.startsWith("part:")) { placePart(armedPrefab.slice(5), e); return; }
  if (armedPrefab.startsWith("gen:")) { placeGenerated(armedPrefab.slice(4) as GenKind, e); return; }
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
  if (settings.pivot === "point" && customPivot) pivot.copy(customPivot);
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

/** Do objects swing around the pivot (median of several, or a picked point) rather than turning in place? */
const pivotMoves = (x: Xform) => (settings.pivot === "median" && x.originals.size > 1) || (settings.pivot === "point" && !!customPivot);

function applyTranslate(x: Xform, delta: THREE.Vector3): void {
  if (!level) return;
  for (const [i, o] of x.originals) level.objects[i]!.position = fromThreePos(toThreePos(o.position).add(delta));
}
function applyRotate(x: Xform, dq: THREE.Quaternion): void {
  if (!level) return;
  for (const [i, o] of x.originals) {
    const obj = level.objects[i]!;
    if (pivotMoves(x)) obj.position = fromThreePos(toThreePos(o.position).sub(x.pivot).applyQuaternion(dq).add(x.pivot));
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
    if (pivotMoves(x)) {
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
/** The last move/rotate/scale of objects, so it can be repeated on fresh copies (Shift+R). */
let lastXform: { T: THREE.Matrix4; ratio: THREE.Vector3 } | null = null;
const poseOf = (o: LevelObject) => new THREE.Matrix4().compose(toThreePos(o.position), toThreeQuat(o.rotation).normalize(), new THREE.Vector3(1, 1, 1));
function rememberXform(x: Xform): void {
  if (!level) return;
  const a = activeIndex();
  const before = x.originals.get(a), after = level.objects[a];
  if (!before || !after) return;
  const T = poseOf(after).multiply(poseOf(before).invert());
  const ratio = new THREE.Vector3(...[0, 1, 2].map((k) => (before.scale[k] ? after.scale[k]! / before.scale[k]! : 1)) as [number, number, number]);
  const id = new THREE.Matrix4();
  if (T.elements.every((v, k) => Math.abs(v - id.elements[k]!) < 1e-6) && Math.abs(ratio.x - 1) + Math.abs(ratio.y - 1) + Math.abs(ratio.z - 1) < 1e-6) return;
  lastXform = { T, ratio };
}
/** Copy the selection n times, each copy moved/rotated/scaled like the last transform. */
function repeatLast(n = 1): void {
  if (!level || !selected.size) return;
  if (!lastXform) { status("Nothing to repeat yet: duplicate something and move or rotate the copy first."); return; }
  const L = lastXform;
  history.push(`Repeat ×${n}`, level.objects);
  const ids = new Set(level.objects.map((o) => o.id));
  let cur = [...selected].sort((a, b) => a - b).map((i) => level!.objects[i]!);
  const all: LevelObject[] = [];
  for (let k = 0; k < n; k++) {
    cur = cur.map((o) => {
      const c = clone([o])[0]!;
      c.id = newObjectId(level!, ids); ids.add(c.id);
      const p = new THREE.Vector3(), q = new THREE.Quaternion(), sc = new THREE.Vector3();
      L.T.clone().multiply(poseOf(o)).decompose(p, q, sc);
      c.position = fromThreePos(p);
      c.rotation = fromThreeQuat(q.normalize());
      c.scale = [o.scale[0] * L.ratio.x, o.scale[1] * L.ratio.y, o.scale[2] * L.ratio.z];
      return c;
    });
    all.push(...cur);
  }
  // newest first, like the game; select the last batch
  const ordered = [...all].reverse();
  level.objects.unshift(...ordered);
  selected.clear();
  for (let i = 0; i < cur.length; i++) selected.add(i);
  view.rebuild(level).then(afterSelection);
  markDirty();
  status(`Repeated ${n} time${n > 1 ? "s" : ""}: ${all.length} new object${all.length > 1 ? "s" : ""}`);
}

function endXform(x: Xform, label: string, record = true): void {
  snapMarker.visible = false;
  rememberXform(x);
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
const activeTool = (): Tool => (edit ? settings.editTool : settings.tool);
function placeGizmo(): void {
  drawKnobs();
  const tool = activeTool();
  const mode = tool === "move" ? "translate" : tool === "rotate" ? "rotate" : tool === "scale" ? "scale" : null;
  gizmo.setMode(mode);
  gizmo.setSpace(settings.orientation === "local" ? "local" : "world");
  applyGizmoSnap();
  if (edit) {
    const n = edit.selectionCount;
    if (!n || edit.modal || edit.tool === "cut" || !mode) { gizmo.place(null, new THREE.Quaternion()); return; }
    const f = edit.selectionFrame();
    gizmo.place(f.pivot, settings.orientation === "local" || tool === "scale" ? edit.frameQuat() : new THREE.Quaternion());
    return;
  }
  if (!level || !selected.size || modal) { gizmo.place(null, new THREE.Quaternion()); return; }
  const pivot = new THREE.Vector3();
  for (const i of selected) pivot.add(toThreePos(level.objects[i]!.position));
  pivot.multiplyScalar(1 / selected.size);
  if (settings.pivot === "point" && customPivot) pivot.copy(customPivot);
  const a = activeIndex();
  const q = settings.orientation === "local" || settings.tool === "scale" ? toThreeQuat(level.objects[a]!.rotation).normalize() : new THREE.Quaternion();
  gizmo.place(pivot, q);
}
function applyGizmoSnap(): void {
  const on = snapping();
  gizmo.setSnap(on && settings.snap.mode === "grid" ? settings.snap.move : null, on ? settings.snap.rotate : null, on ? settings.snap.scale : null);
}
gizmo.onBegin = () => { if (edit) { edit.gizmoBegin(); return; } gx = beginXform(); };
gizmo.onChange = () => {
  if (edit) {
    const pivot = gizmo.startPosition.clone();
    const mode = gizmo.tc.mode;
    if (mode === "translate") {
      const d = gizmo.proxy.position.clone().sub(gizmo.startPosition);
      edit.gizmoApply((p) => p.add(d));
      const u = fromThreePos(d); hint(`Move ${fmt(u[0])}, ${fmt(u[1])}, ${fmt(u[2])}`);
    } else if (mode === "rotate") {
      const dq = gizmo.proxy.quaternion.clone().multiply(gizmo.startQuaternion.clone().invert());
      edit.gizmoApply((p) => p.sub(pivot).applyQuaternion(dq).add(pivot));
    } else {
      const q = gizmo.startQuaternion.clone(), qi = q.clone().invert(), sc = gizmo.proxy.scale.clone();
      edit.gizmoApply((p) => p.sub(pivot).applyQuaternion(qi).multiply(sc).applyQuaternion(q).add(pivot));
      hint(`Scale ×${fmt(sc.x)}, ${fmt(sc.y)}, ${fmt(sc.z)}`);
    }
    return;
  }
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
  if (edit) { edit.gizmoEnd(); hint(null); placeGizmo(); return; }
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
  if (edit) {
    if (edit.modal) return;
    if (!edit.undo(redo)) status(redo ? "Nothing to redo in edit mode" : "Nothing to undo in edit mode. Tab finishes, Cancel throws the changes away.");
    placeGizmo();
    return;
  }
  const lv = level;
  const curTerrain = (t: TerrainSnap): TerrainSnap => ({
    heights: t.heights ? new Float32Array(lv.heightmap.heights) : undefined,
    weights: t.weights ? new Float32Array(lv.paint.weights) : undefined,
  });
  const s = redo ? history.redo(level.objects, curTerrain) : history.undo(level.objects, curTerrain);
  if (!s) return;
  level.objects = s.objects;
  if (s.terrain && terrain) {
    if (s.terrain.heights) level.heightmap.heights.set(s.terrain.heights);
    if (s.terrain.weights) level.paint.weights.set(s.terrain.weights);
    refreshTerrainMesh(terrain, level, null, !!s.terrain.weights);
  }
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

/** Rotation back to upright for each selected object, keeping its middle where it was. */
function resetRotation(): void {
  if (!level || !selected.size) return;
  history.push("Reset rotation", level.objects);
  for (const i of selected) {
    const o = level.objects[i]!;
    const before = view.center(level, i);
    o.rotation = [0, 0, 0, 1];
    view.update(level, [i]);
    const after = view.center(level, i);
    o.position = fromThreePos(toThreePos(o.position).add(before.sub(after)));
  }
  view.update(level, selected);
  afterSelection();
  markDirty();
  status(`Reset rotation of ${selected.size} object${selected.size > 1 ? "s" : ""}`);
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

function setTool(t: Tool): void {
  if (t === "cut") {
    if (!edit) enterEdit();
    if (!edit) return;
    edit.setTool(edit.tool === "cut" ? "select" : "cut");
  } else {
    if (edit) settings.editTool = t; else settings.tool = t;
    saveSettings();
    if (edit && edit.tool === "cut") edit.setTool("select");
  }
  syncToolbar(); placeGizmo(); refreshActions();
}
function toggleWire(): void {
  settings.wireframe = !settings.wireframe; saveSettings();
  view.setWireframe(settings.wireframe);
  if (terrain) (terrain.material as THREE.MeshStandardMaterial).wireframe = settings.wireframe;
  syncToolbar();
}
function toggleSnap(): void { settings.snap.enabled = !settings.snap.enabled; saveSettings(); syncToolbar(); applyGizmoSnap(); }


const isBox = (prefab: string) => getManifest()?.prefabs[prefab]?.group === "Primitives";

// ---------- keyboard ----------
window.addEventListener("keydown", (e) => {
  keysDown.add(e.code);
  if (e.key === "Control") { applyGizmoSnap(); if (modal) updateModal(); }
  const t = e.target as HTMLElement;
  if (t && (t.tagName === "INPUT" || t.tagName === "SELECT" || t.tagName === "TEXTAREA")) return;
  if (rig.busy) return;
  if (rig.walkKey(e)) return; // Shredsauce layout: W/A/S/D/Q/E move the camera
  const ctrl = e.ctrlKey || e.metaKey;
  const unity = settings.keymap === "unity";
  const shred = settings.keymap === "shredsauce";
  const k = e.code;

  // Always available
  if (ctrl && k === "KeyO") { e.preventDefault(); doOpen(); return; }
  if (ctrl && k === "KeyS") { e.preventDefault(); doSave(e.shiftKey); return; }
  if (ctrl && k === "KeyT") { e.preventDefault(); doTest(e.shiftKey ? "here" : "start"); return; }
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

  if (edit) {
    if (edit.modal) { e.preventDefault(); edit.key(k, e.key); placeGizmo(); refreshActions(); return; }
    const ed = edit;
    const go = (fn: () => unknown) => { e.preventDefault(); fn(); placeGizmo(); refreshActions(); };
    if (k === "Tab") return go(() => exitEdit(true));
    if (k === "Escape") return go(() => { if (ed.tool === "cut") ed.setTool("select"); else ed.selectAll(false); });
    if (ctrl && k === "KeyR") return go(() => setTool("cut"));
    if (ctrl && k === "KeyB") return go(() => ed.startModal("bevel"));
    if (ctrl && k === "KeyA") return go(() => ed.selectAll(true));
    if (ctrl) return;
    if (k === "Digit2" || k === "Numpad2") return go(() => setSelMode("edge"));
    if (k === "Digit3" || k === "Numpad3") return go(() => setSelMode("face"));
    if (k === "Digit1") return go(() => status("Single corners can't be moved on their own here: use Edges (2) or Faces (3)."));
    if (k === "KeyG") return go(() => ed.startModal("move"));
    if (k === "KeyR" && !unity) return go(() => ed.startModal("rotate"));
    if (k === "KeyS" && !unity && (!shred || e.shiftKey)) return go(() => ed.startModal("scale"));
    if (k === "KeyT" && shred) return go(() => ed.startModal("scale"));
    if (k === "KeyE" && (!shred || e.shiftKey)) return go(() => ed.startModal("extrude"));
    if (k === "KeyI") return go(() => ed.startModal("inset"));
    if (k === "KeyF") return go(() => (ed.selMode === "face" && ed.selFaces.size === 2 ? ed.bridge() : frameEdit()));
    if (k === "KeyL") return go(() => ed.selectLoop());
    if (k === "KeyX" || k === "Delete") return go(() => ed.deleteParts());
    if (k === "KeyA" && e.altKey) return go(() => ed.selectAll(false));
    if (k === "KeyA" && !shred) return go(() => ed.selectAll(true));
    if (k === "NumpadDecimal") return go(frameEdit);
    if (unity && k === "KeyW") return setTool("move");
    if (unity && k === "KeyR") return setTool("scale");
    if (unity && k === "KeyQ") return setTool("select");
    if (k === "Numpad1") return rig.view(ctrl ? "back" : "front");
    if (k === "Numpad7") return rig.view(ctrl ? "bottom" : "top");
    return;
  }
  if (k === "Tab") { e.preventDefault(); enterEdit(); return; }
  if (ctrl && k === "KeyR") { e.preventDefault(); setTool("cut"); return; }
  if (ctrl && k === "KeyL") { e.preventDefault(); return selectLinked(); }
  if (ctrl && k === "KeyM") { e.preventDefault(); return openMenu(lastMouse.x, lastMouse.y, mirrorItems()); }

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
  if (k === "KeyG" && e.shiftKey) return openMenu(lastMouse.x, lastMouse.y, selectItems());
  if (k === "KeyZ" && e.shiftKey) return toggleWire();
  if (k === "KeyF" || k === "NumpadDecimal") return frameSelection();
  if (k === "Numpad1") return rig.view(ctrl ? "back" : "front");
  if (k === "Numpad3") return rig.view(ctrl ? "left" : "right");
  if (k === "Numpad7") return rig.view(ctrl ? "bottom" : "top");

  if (k === "KeyR" && e.shiftKey) { e.preventDefault(); return repeatLast(1); }
  if (unity) {
    if (k === "KeyQ") return setTool("select");
    if (k === "KeyW") return setTool("move");
    if (k === "KeyE") return setTool("rotate");
    if (k === "KeyR") return setTool("scale");
    if (k === "KeyG") return startModal("grab");
  } else {
    if (k === "KeyG") return startModal("grab");
    if (k === "KeyR") return startModal("rotate");
    if (k === "KeyS" && !shred) return startModal("scale");
    if (k === "KeyT" && shred) return startModal("scale");
    if (k === "KeyD" && e.shiftKey) { e.preventDefault(); return duplicate(true); }
    if (k === "KeyX") return deleteSelection();
    if (k === "KeyA" && e.altKey) { e.preventDefault(); return setSelection([]); }
    if (k === "KeyA" && !shred) return selectAll();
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
  body.classList.toggle("muted", !selected.size && !edit);
  if (edit) { renderEditProps(body); return; }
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

/** Edit mode: color and type of the parts you have selected (or all parts when nothing is). */
function renderEditProps(body: HTMLElement): void {
  if (!edit) return;
  const ed = edit;
  const cells = new Set<number>();
  if (ed.selMode === "face") for (const k of ed.selFaces) { const f = ed.mesh.face(k); if (f) cells.add(f.cell); }
  else for (const k of ed.selEdges) { const e = ed.mesh.edge(k); if (e) ed.mesh.cellsWith([e.a, e.b]).forEach((c) => cells.add(c)); }
  const target = cells.size ? [...cells] : ed.mesh.cells.map((_, i) => i);
  const name = document.createElement("div"); name.className = "pname";
  name.textContent = `Editing shape · ${ed.mesh.cells.length} part${ed.mesh.cells.length > 1 ? "s" : ""}`;
  const sub = document.createElement("div"); sub.className = "muted";
  sub.textContent = cells.size ? `${cells.size} part${cells.size > 1 ? "s" : ""} selected (color and type below apply to ${cells.size > 1 ? "them" : "it"})` : "Nothing selected: color and type apply to every part";
  body.append(name, sub);
  const first = ed.mesh.cells[target[0]!]!.style;
  const restyle = (fn: (st: typeof first) => void) => {
    for (const ci of target) { const c = ed.mesh.cells[ci]!; c.style = { ...c.style }; fn(c.style); c.dirty = true; }
    ed.changedSinceEnter = true;
    ed.redraw();
    renderProps();
  };
  const colorIn = document.createElement("input");
  colorIn.type = "color";
  colorIn.value = first.color ? toHex(first.color) : "#ffffff";
  colorIn.addEventListener("change", () => restyle((st) => { st.color = fromHex(colorIn.value); }));
  body.append(row("Color", colorIn));
  if (isConcrete(first.prefab)) {
    const sel = document.createElement("select");
    for (const [v, n] of Object.entries(CONCRETE_TYPES)) if (v !== "0") sel.add(new Option(n, v));
    sel.value = String(first.concreteType || 1);
    sel.addEventListener("change", () => restyle((st) => { st.concreteType = Number(sel.value); }));
    body.append(row("Type", sel));
  }
  const tip = document.createElement("div"); tip.className = "muted"; tip.style.marginTop = "8px";
  tip.textContent = "Every part becomes its own blocks when you press Done. Slanted parts are built from several blocks: raise Precision (top bar) for fewer blocks, lower it for sharper corners.";
  body.append(tip);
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
  const br = document.createElement("div"); br.className = "btnrow"; br.style.marginTop = "8px";
  br.append(button("Save", () => doSave(false), "Ctrl+S"), button("Save as", () => doSave(true)), button("Play (test in game)", () => doTest(), "Ctrl+T"), button("Test from here", () => doTest("here"), "Ctrl+Shift+T"));
  body.append(br);
  add(isTauri ? "Test in game: pick your test-slot level in the helper extension (once), then Test sends it and brings the game forward. Open the level again from the game's level list; no reload or sign-in needed." : "Test in game needs the desktop app.", "muted");
}
const escapeHtml = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

function refreshTop(): void {
  $("fileName").textContent = level ? `${title()}${dirty ? " •" : ""}` : "";
  $("stats").textContent = level ? `${selected.size ? `${selected.size} selected · ` : ""}${level.objects.length.toLocaleString()} objects` : "";
  for (const id of ["btnSave", "btnSaveAs", "btnTest", "btnTestMenu"]) ($(id) as HTMLButtonElement).disabled = !level;
  ($("btnUndo") as HTMLButtonElement).disabled = !history.canUndo;
  ($("btnRedo") as HTMLButtonElement).disabled = !history.canRedo;
  document.title = level ? `${title()}${dirty ? " •" : ""} – Sauce Editor` : "Sauce Editor";
}

// ---------- keys help ----------
function renderKeys(): void {
  const unity = settings.keymap === "unity";
  const k = (s: string) => s.split("+").map((p) => `<kbd>${p}</kbd>`).join("+");
  const shredLines = [
    `<b>Shredsauce layout</b> · ${k("W")}${k("A")}${k("S")}${k("D")} move (W = where you look) · ${k("Q")}/${k("E")} down/up`,
    `Right-drag turns the view · wheel zooms · middle drag pans · ${k("F")} focus`,
    `${k("G")} move ${k("R")} rotate ${k("T")} scale, then ${k("X")}/${k("Y")}/${k("Z")} (twice: local), type a value, ${k("Enter")}`,
    `${k("Ctrl+D")} duplicate · ${k("Shift+R")} repeat · ${k("Del")} delete · ${k("Ctrl+Z")} undo`,
    `${k("Tab")} edit shape (${k("Shift+E")} extrude, ${k("Shift+S")} taper) · right-click for more`,
  ];
  const lines = settings.keymap === "shredsauce" ? shredLines : unity ? [
    `${k("Q")} select ${k("W")} move ${k("E")} rotate ${k("R")} scale`,
    `${k("Ctrl+D")} duplicate · ${k("Del")} delete · ${k("F")} frame`,
    `${k("Ctrl+C")}/${k("Ctrl+V")} copy/paste · ${k("Ctrl+A")} all`,
    `${k("H")} hide · ${k("Shift+H")} isolate · ${k("Alt+H")} show all`,
    `${k("End")} drop to ground · ${k("Shift+G")} select same type`,
    `Alt+left orbit · middle pan · Alt+right zoom · wheel zooms to cursor`,
    `Right-drag + ${k("W")}${k("A")}${k("S")}${k("D")} fly · ${k("Ctrl")} flips snapping`,
    `${k("Tab")} edit shape · ${k("Ctrl+L")} select linked · ${k("Ctrl+M")} mirror · right-click for more`,
  ] : [
    `${k("G")} move ${k("R")} rotate ${k("S")} scale, then ${k("X")}/${k("Y")}/${k("Z")} (twice: local), type a value, ${k("Enter")}`,
    `${k("Shift+D")} duplicate · ${k("X")}/${k("Del")} delete · ${k("F")} frame`,
    `${k("A")} all · ${k("Alt+A")} none · ${k("Ctrl+I")} invert · ${k("Shift+G")} same type`,
    `${k("Ctrl+C")}/${k("Ctrl+V")} copy/paste · ${k("End")} drop to ground`,
    `${k("H")} hide · ${k("Shift+H")} isolate · ${k("Alt+H")} show all`,
    `Middle orbit · Shift+middle pan · Ctrl+middle zoom · Alt+left orbit`,
    `Right-drag + ${k("W")}${k("A")}${k("S")}${k("D")} fly · ${k("Ctrl")} flips snapping · numpad views`,
    `${k("Tab")} edit shape · ${k("Ctrl+L")} select linked · ${k("Ctrl+M")} mirror · right-click for more`,
  ];
  const editLines = [
    `<b>Edit mode</b> · ${k("2")} edges ${k("3")} faces · click, Shift+click adds · Alt+click edge loop`,
    `Drag a face: push/pull · drag an edge: move it · ${k("G")} move ${k("S")} scale/taper`,
    `${k("E")} extrude ${k("I")} inset ${k("Ctrl+B")} bevel (wheel: rounder) ${k("F")} bridge 2 faces`,
    `${k("Ctrl+R")} loop cut · ${k("G")}${k("G")} edge slide · ${k("X")} delete part · ${k("Tab")} done`,
  ];
  const mine = Object.keys(settings.keys).length ? [`You changed ${Object.keys(settings.keys).length} shortcut(s): see ⚙ Settings → Shortcuts.`] : [];
  if (edit) { document.querySelector(".keys")!.innerHTML = [...mine, ...editLines].map((l) => `<div>${l}</div>`).join(""); return; }
  document.querySelector(".keys")!.innerHTML = [...mine, ...lines].map((l) => `<div>${l}</div>`).join("");
}

// ---------- toolbar & settings ----------
function applyUiScale(): void {
  const z = String(settings.uiScale || 1);
  for (const id of ["props", "palette", "actionbar", "toolbar", "vpbar"]) ($(id).style as CSSStyleDeclaration & { zoom: string }).zoom = z;
}
function syncToolbar(): void {
  renderToolbar();
  document.body.classList.toggle("editing", !!edit);
  document.querySelectorAll<HTMLButtonElement>("#modeSeg button").forEach((b) => b.classList.toggle("on", (b.dataset.mode === "edit") === !!edit));
  document.querySelectorAll<HTMLButtonElement>("#selSeg button").forEach((b) => b.classList.toggle("on", !!edit && b.dataset.sel === edit.selMode));
  ($("precision") as HTMLInputElement).value = String(settings.precision);
  ($("orientSel") as HTMLSelectElement).value = settings.orientation;
  renderEditorSettings();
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
document.querySelectorAll<HTMLButtonElement>("#modeSeg button").forEach((b) => b.addEventListener("click", () => { if (b.dataset.mode === "edit") enterEdit(); else exitEdit(true); }));
document.querySelectorAll<HTMLButtonElement>("#selSeg button").forEach((b) => b.addEventListener("click", () => setSelMode(b.dataset.sel as "edge" | "face")));
document.querySelectorAll<HTMLElement>("[data-icon]").forEach((el) => { el.innerHTML = ICONS[el.dataset.icon!] ?? ""; });
$("precision").addEventListener("change", (e) => {
  const v = parseFloat((e.target as HTMLInputElement).value);
  if (Number.isFinite(v) && v >= 0.005) { settings.precision = v; saveSettings(); }
  syncToolbar();
});
$("orientSel").addEventListener("change", (e) => { settings.orientation = (e.target as HTMLSelectElement).value as "global" | "local"; saveSettings(); syncToolbar(); placeGizmo(); });

// Right panel tabs: Terrain | Features | Level (as in the game's editor)
let rtab: "terrain" | "features" | "level" = "features";
function setRightTab(t: typeof rtab): void {
  if (t === rtab) return;
  if (t === "terrain" && edit) exitEdit(true);
  rtab = t;
  document.querySelectorAll<HTMLButtonElement>("#rtabs button").forEach((b) => b.classList.toggle("on", b.dataset.rtab === t));
  document.querySelectorAll<HTMLElement>(".rpane").forEach((p) => p.classList.toggle("on", p.dataset.rpane === t));
  onRightTab(t);
}
document.querySelectorAll<HTMLButtonElement>("#rtabs button").forEach((b) => b.addEventListener("click", () => setRightTab(b.dataset.rtab as typeof rtab)));
/** Hook for the terrain tools (turns brushes on/off). */
let onRightTab: (t: typeof rtab) => void = () => {};

function renderEditorSettings(): void {
  const el = $("editorSettings");
  if (document.activeElement && el.contains(document.activeElement)) return;
  el.textContent = "";
  const size = document.createElement("select");
  for (const v of [1, 1.15, 1.3, 1.5]) size.add(new Option(`${Math.round(v * 100)}%`, String(v)));
  size.value = String(settings.uiScale || 1);
  size.onchange = () => { settings.uiScale = parseFloat(size.value); saveSettings(); applyUiScale(); };
  const layout = document.createElement("select");
  for (const [v, n] of [["shredsauce", "Shredsauce layout"], ["blender", "Blender keys"], ["unity", "Unity keys"]]) layout.add(new Option(n, v));
  layout.value = settings.keymap;
  layout.onchange = () => { ($("keymap") as HTMLSelectElement).value = layout.value; $("keymap").dispatchEvent(new Event("change")); };
  const axes = document.createElement("select");
  axes.add(new Option("Object's own axes", "local")); axes.add(new Option("World axes", "global"));
  axes.value = settings.orientation;
  axes.onchange = () => { settings.orientation = axes.value as "local" | "global"; saveSettings(); syncToolbar(); placeGizmo(); };
  const row2 = (label: string, input: HTMLElement) => { const r = document.createElement("div"); r.className = "setrow"; const l = document.createElement("label"); l.textContent = label; r.append(l, input); return r; };
  el.append(row2("Controls", layout), row2("Arrows follow", axes), row2("Interface size", size));
}
$("pivotSel").addEventListener("change", (e) => {
  settings.pivot = (e.target as HTMLSelectElement).value as "median" | "individual" | "point"; saveSettings();
  if (settings.pivot === "point" && !customPivot) startPivotPick(); else placeGizmo();
  drawPivotMarker();
});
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
  settings.keymap = (e.target as HTMLSelectElement).value as "blender" | "unity" | "shredsauce";
  if (settings.keymap === "shredsauce") settings.orientation = "local"; // the game's editor moves along the object's own axes
  saveSettings(); renderKeys(); syncToolbar(); placeGizmo(); refreshActions();
  toast(settings.keymap === "unity" ? "Unity keys: Q/W/E/R tools, Alt+left orbit, middle pan, Ctrl+D duplicate"
    : settings.keymap === "shredsauce" ? "Shredsauce layout: WASD to move, Q/E down/up, right-drag to look. Arrows follow the object's own axes."
    : "Blender keys: G/R/S, middle orbit, Shift+D duplicate");
});

// Left panel tabs
document.querySelectorAll<HTMLButtonElement>("#palette .tabs button").forEach((b) => b.addEventListener("click", () => {
  document.querySelectorAll("#palette .tabs button").forEach((x) => x.classList.toggle("on", x === b));
  document.querySelectorAll<HTMLElement>("#palette .tabpane").forEach((p) => p.classList.toggle("on", p.dataset.pane === b.dataset.tab));
  if (b.dataset.tab === "outliner") { outliner.reveal(); outliner.refresh(level, view, selected); }
}));

// Edit menu
const editItems: ([string, string, () => void] | "-")[] = [
  ["Undo", "Ctrl+Z", () => undo(false)], ["Redo", "Ctrl+Shift+Z", () => undo(true)], "-",
  ["Copy", "Ctrl+C", copySelection], ["Paste", "Ctrl+V", paste], ["Duplicate", "Ctrl+D", () => duplicate(false)], ["Delete", "Del", deleteSelection], "-",
  ["Select all", "Ctrl+A", selectAll], ["Select none", "Esc", () => setSelection([])], ["Invert selection", "Ctrl+I", invertSelection], ["Select same type", "Shift+G", selectSimilar], ["Select same color", "", selectSameColor], ["Select linked", "Ctrl+L", selectLinked], "-",
  ["Edit shape (edges, faces)", "Tab", () => enterEdit()], ["Mirror copy across X", "", () => mirrorSelection(0, true)], ["Subtract (cut a hole)", "", subtractSelection], "-",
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
interface PaletteItem {
  key: string; label: string; title: string; icon?: string | null; glyph?: string;
  arm: () => void; drop: (e: PointerEvent) => void; extra?: () => HTMLElement;
}
/** Extra palette groups (saved parts, shape generators) added by other features. */
const extraGroups: (() => { name: string; items: PaletteItem[]; header?: () => HTMLElement } | null)[] = [];
const paletteExtras = () => extraGroups.map((f) => f()).filter((g): g is NonNullable<typeof g> => !!g);
let redrawPalette: () => void = () => {};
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
  // Same order as the game's own editor.
  const order = ["My parts", "Build", "Rails", "Jumps", "Landings", "Pipe", "Primitives", "Decoration", "Features", "Other"];
  const shut = new Set<string>(JSON.parse(localStorage.getItem("sauce-palette-shut") ?? "[]") as string[]);
  const saveShut = () => { try { localStorage.setItem("sauce-palette-shut", JSON.stringify([...shut])); } catch {} };
  const draw = () => {
    const q = filter.value.trim().toLowerCase();
    list.textContent = "";
    const all = new Map(groups);
    for (const g of paletteExtras()) all.set(g.name, []);
    for (const gname of [...all.keys()].sort((a, b) => order.indexOf(a) - order.indexOf(b))) {
      const extra = paletteExtras().find((g) => g.name === gname);
      const items: PaletteItem[] = extra ? extra.items : groups.get(gname)!.map((p) => ({
        key: p, label: displayName(p), icon: iconUrl(p), title: `${p}\nClick, then click in the level to place, or drag it into the level. Esc to stop.`,
        arm: () => armPrefab(armedPrefab === p ? null : p), drop: (e: PointerEvent) => placeAt(e, p),
      }));
      const shown = items.filter((it) => !q || it.label.toLowerCase().includes(q));
      if (!shown.length && !(extra && !q)) continue;
      const h = document.createElement("div"); h.className = "pgroup" + (shut.has(gname) && !q ? " shut" : ""); h.textContent = gname;
      h.onclick = () => { if (shut.has(gname)) shut.delete(gname); else shut.add(gname); saveShut(); draw(); };
      list.append(h);
      if (shut.has(gname) && !q) continue;
      const grid = document.createElement("div"); grid.className = "pgrid";
      if (extra?.header) grid.append(extra.header());
      for (const p of shown) {
        const it = document.createElement("div");
        it.className = "pitem" + (p.key === armedPrefab ? " armed" : "");
        it.dataset.prefab = p.key;
        it.title = p.title;
        if (p.icon) { const img = document.createElement("img"); img.src = p.icon; img.alt = ""; img.draggable = false; it.append(img); }
        else { const d = document.createElement("div"); d.className = "noimg"; d.textContent = p.glyph ?? "?"; it.append(d); }
        it.append(p.label);
        if (p.extra) it.append(p.extra());
        let dragged = false;
        it.addEventListener("pointerdown", (e) => {
          if (e.button !== 0) return;
          dragged = false;
          const sx = e.clientX, sy = e.clientY;
          let ghost: HTMLDivElement | null = null;
          const move = (m: PointerEvent) => {
            if (!dragged && Math.hypot(m.clientX - sx, m.clientY - sy) < 6) return;
            dragged = true;
            if (!ghost) { ghost = document.createElement("div"); ghost.className = "dragghost"; ghost.textContent = p.label; document.body.append(ghost); }
            ghost.style.left = `${m.clientX}px`; ghost.style.top = `${m.clientY}px`;
          };
          const up = (u: PointerEvent) => {
            window.removeEventListener("pointermove", move); window.removeEventListener("pointerup", up);
            ghost?.remove();
            if (dragged && document.elementFromPoint(u.clientX, u.clientY) === canvas) p.drop(u);
          };
          window.addEventListener("pointermove", move); window.addEventListener("pointerup", up);
        });
        it.onclick = () => { if (!dragged) p.arm(); };
        grid.append(it);
      }
      list.append(grid);
    }
  };
  redrawPalette = draw;
  filter.addEventListener("input", draw);
  draw();
}

// ---------- edit mode (reshape blocks by edges and faces) ----------
const unitBox = new THREE.Box3(new THREE.Vector3(-0.5, -0.5, -0.5), new THREE.Vector3(0.5, 0.5, 0.5));
/** Ground height under a point (three.js x/z), using the same triangles the terrain mesh draws. */
function terrainHeight(x: number, z: number): number | null {
  if (!level) return null;
  const { width: w, height: h, heights } = level.heightmap;
  const c = ((-x + TERRAIN_HALF) / (2 * TERRAIN_HALF)) * (w - 1), r = ((z + TERRAIN_HALF) / (2 * TERRAIN_HALF)) * (h - 1);
  if (!(c >= 0 && r >= 0 && c <= w - 1 && r <= h - 1)) return null;
  const c0 = Math.min(w - 2, Math.floor(c)), r0 = Math.min(h - 2, Math.floor(r));
  const fc = c - c0, fr = r - r0;
  const H = (rr: number, cc: number) => heights[rr * w + cc]!;
  const v = fc + fr <= 1
    ? H(r0, c0) + (H(r0, c0 + 1) - H(r0, c0)) * fc + (H(r0 + 1, c0) - H(r0, c0)) * fr
    : H(r0 + 1, c0 + 1) + (H(r0 + 1, c0) - H(r0 + 1, c0 + 1)) * (1 - fc) + (H(r0, c0 + 1) - H(r0 + 1, c0 + 1)) * (1 - fr);
  return v * level.worldSize[1];
}
/** Boxes of other blocks near a shape (a piece may poke into blocks the shape rests on). */
function staticsNear(points: THREE.Vector3[], exclude: Set<number>): BoxOut[] {
  if (!level || !points.length) return [];
  const bb = new THREE.Box3().setFromPoints(points).expandByScalar(1);
  const out: BoxOut[] = [];
  level.objects.forEach((o, i) => {
    if (exclude.has(i) || !isBox(o.prefab) || view.isHidden(level!, i)) return;
    const lb = view.localBox(o.prefab);
    if (!lb) return;
    const b = objectBox(o, lb);
    if (bb.distanceToPoint(b.center) > b.size.length() / 2) return;
    out.push(b);
  });
  return out;
}
let editStatics: BoxOut[] = [];
function commitCtx(): CommitCtx {
  return {
    eps: settings.precision, groundAt: terrainHeight, statics: editStatics, localBox: (p) => view.localBox(p),
    refRotation: (i) => (level?.objects[i] ? toThreeQuat(level.objects[i]!.rotation).normalize() : null),
  };
}
const editCtx: EditCtx = {
  scene, camera, canvas, rayFrom, toScreen, hint, status, snapping,
  snapStep: () => settings.snap.move, rotateStep: () => settings.snap.rotate,
  localAxes: () => settings.orientation === "local",
  lastMouse,
  changed: () => { placeGizmo(); refreshActions(); syncToolbar(); renderProps(); },
  pieces: (mesh: EditMesh) => {
    const snap = mesh.snapshot();
    try { return commitMesh(mesh, edit?.src ?? [], commitCtx()).add.length; } finally { mesh.restore(snap); }
  },
};

function enterEdit(): void {
  if (!level || edit) return;
  if (modal) confirmModal();
  const idx = [...selected].filter((i) => isBox(level!.objects[i]!.prefab) && view.localBox(level!.objects[i]!.prefab));
  if (!idx.length) {
    toast(selected.size ? "Edit mode works on cubes and concrete blocks. Select some, then press Tab." : "Select one or more cubes or concrete blocks first, then press Tab (or click Edit).", 5000);
    return;
  }
  armPrefab(null);
  const srcs = idx.map((i) => ({ index: i, obj: level!.objects[i]!, box: objectBox(level!.objects[i]!, view.localBox(level!.objects[i]!.prefab)!) }));
  const mesh = buildEditMesh(srcs, (o) => ({ prefab: o.prefab, color: o.color ? [...o.color] as [number, number, number] : null, concreteType: o.concreteType }));
  editStatics = staticsNear(mesh.verts, new Set(idx));
  for (const i of idx) view.suppressed.add(level.objects[i]!.id);
  view.update(level, idx);
  view.showSelection(level, new Set());
  setHover(null);
  edit = new EditSession(mesh, idx, editCtx);
  edit.selMode = settings.selMode;
  const r = canvas.getBoundingClientRect(); edit.resize(r.width, r.height);
  const skipped = selected.size - idx.length;
  status(`Edit mode: ${mesh.cells.length} part${mesh.cells.length > 1 ? "s" : ""}.${skipped ? ` (${skipped} non-block object${skipped > 1 ? "s" : ""} left out.)` : ""} Click a face or edge, drag it. Tab when done.`);
  syncToolbar(); renderKeys(); placeGizmo(); refreshActions(); renderProps();
}

/** Leave edit mode. apply = turn the shape into blocks; otherwise throw the changes away. */
function exitEdit(apply = true): void {
  if (!edit || !level) return;
  const s = edit;
  if (s.modal) s.confirmModal();
  edit = null;
  s.dispose();
  for (const i of s.src) view.suppressed.delete(level.objects[i]!.id);
  hint(null);
  let msg = "Left edit mode (no changes)";
  if (apply && s.changedSinceEnter) {
    const r = commitMesh(s.mesh, s.src, commitCtx());
    history.push("Edit shape", level.objects);
    const ids = new Set(level.objects.map((o) => o.id));
    const added = r.add.map((a) => {
      const o = boxToObject(a.box, a.style, view.localBox(a.style.prefab) ?? unitBox, newObjectId(level!, ids));
      ids.add(o.id);
      return o;
    });
    const keptIds = new Set(s.src.filter((i) => !r.remove.has(i)).map((i) => level!.objects[i]!.id));
    level.objects = level.objects.filter((_, i) => !r.remove.has(i));
    level.objects.unshift(...added);
    selected.clear();
    level.objects.forEach((o, i) => { if (i < added.length || keptIds.has(o.id)) selected.add(i); });
    msg = `Shape done: ${r.remove.size} block${r.remove.size === 1 ? "" : "s"} became ${added.length}.`;
    view.rebuild(level).then(() => { afterSelection(); });
    markDirty();
  } else {
    if (!apply && s.changedSinceEnter) msg = "Edit cancelled: changes thrown away";
    view.update(level, s.src);
    afterSelection();
  }
  editStatics = [];
  status(msg);
  syncToolbar(); renderKeys(); placeGizmo(); refreshActions();
}

function setSelMode(m: "edge" | "face"): void {
  settings.selMode = m; saveSettings();
  if (!edit) { enterEdit(); if (!edit) return; }
  edit!.setSelMode(m);
  syncToolbar(); placeGizmo(); refreshActions();
}
function frameEdit(): void {
  if (!edit) return;
  const vs = edit.selectedVerts();
  const pts = (vs.length ? vs : edit.mesh.verts.map((_, i) => i)).map((i) => edit!.mesh.verts[i]!);
  const sp = new THREE.Box3().setFromPoints(pts).getBoundingSphere(new THREE.Sphere());
  rig.frame(sp.center, Math.max(1, sp.radius));
}
canvas.addEventListener("wheel", (e) => {
  if (edit && edit.wheel(e.deltaY)) { e.preventDefault(); e.stopImmediatePropagation(); }
}, { capture: true, passive: false });
canvas.addEventListener("pointerdown", (e) => {
  if (edit?.modal && e.button === 2) { e.stopImmediatePropagation(); edit.cancelModal(); placeGizmo(); refreshActions(); }
}, true);

// ---------- object tools: mirror, subtract, select linked / same color ----------
function mirrorSelection(axis: number, copy: boolean): void {
  if (!level || !selected.size) return;
  const idx = [...selected].sort((a, b) => a - b);
  const a3 = threeAxis(axis);
  let lo = Infinity, hi = -Infinity;
  for (const i of idx) for (const p of view.corners(level, i)) { const d = p.dot(a3); lo = Math.min(lo, d); hi = Math.max(hi, d); }
  if (!isFinite(lo)) return;
  const c = copy ? hi : (lo + hi) / 2;
  const refl = (v: THREE.Vector3, point: boolean) => v.clone().addScaledVector(a3, -2 * (v.dot(a3) - (point ? c : 0)));
  history.push(copy ? `Mirror copy ${"XYZ"[axis]}` : `Flip ${"XYZ"[axis]}`, level.objects);
  const ids = new Set(level.objects.map((o) => o.id));
  const out = idx.map((i) => {
    const o = level!.objects[i]!;
    const lb = view.localBox(o.prefab) ?? unitBox;
    const b = objectBox(o, lb);
    const x = refl(new THREE.Vector3(1, 0, 0).applyQuaternion(b.q), false).negate();
    const y = refl(new THREE.Vector3(0, 1, 0).applyQuaternion(b.q), false);
    const z = refl(new THREE.Vector3(0, 0, 1).applyQuaternion(b.q), false);
    const q = new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(x, y, z));
    const nb: BoxOut = { center: refl(b.center, true), q, size: b.size.clone() };
    const m = boxToObject(nb, { prefab: o.prefab, color: o.color, concreteType: o.concreteType }, lb, copy ? newObjectId(level!, ids) : o.id);
    ids.add(m.id);
    return { ...o, position: m.position, rotation: m.rotation, scale: [Math.sign(o.scale[0]) * Math.abs(m.scale[0]), Math.sign(o.scale[1]) * Math.abs(m.scale[1]), Math.sign(o.scale[2]) * Math.abs(m.scale[2])] as LevelObject["scale"], id: m.id, color: o.color ? [...o.color] as [number, number, number] : null };
  });
  const odd = idx.some((i) => !isBox(level!.objects[i]!.prefab));
  if (copy) insertObjects(out);
  else { idx.forEach((i, k) => { level!.objects[i] = out[k]!; }); view.update(level, idx); afterSelection(); }
  markDirty();
  status(`${copy ? "Mirrored copies" : "Flipped"} across ${"XYZ"[axis]}${odd ? " (models that aren't symmetric come out turned, not mirrored)" : ""}`);
}

/** Cut the active (last clicked) object out of the other selected blocks: doors, windows, holes. */
function subtractSelection(): void {
  if (!level || selected.size < 2) { toast("Select the blocks to cut, then Shift+click the cutter last."); return; }
  const cutterI = activeIndex();
  const cutter = level.objects[cutterI]!;
  const cb = objectBox(cutter, view.localBox(cutter.prefab) ?? unitBox);
  const targets = [...selected].filter((i) => i !== cutterI && isBox(level!.objects[i]!.prefab) && boxesTouch(objectBox(level!.objects[i]!, view.localBox(level!.objects[i]!.prefab)!), cb, -1e-4));
  if (!targets.length) { toast("The cutter (the object you selected last) doesn't overlap any selected block."); return; }
  const planes = [0, 1, 2].flatMap((k) => [1, -1].map((sgn) => {
    const n = new THREE.Vector3().setComponent(k, sgn).applyQuaternion(cb.q);
    return { n, d: n.dot(cb.center) + cb.size.getComponent(k) / 2 };
  }));
  const mesh = new EditMesh();
  for (const t of targets) {
    const o = level.objects[t]!;
    let rest: THREE.Vector3[] | null = boxCorners8(objectBox(o, view.localBox(o.prefab)!));
    for (const pl of planes) {
      if (!rest) break;
      const out = clipPoints(rest, convexHull(rest), pl.n.clone().negate(), -pl.d);
      if (out) mesh.addCell(out, [t], { prefab: o.prefab, color: o.color, concreteType: o.concreteType });
      rest = clipPoints(rest, convexHull(rest), pl.n, pl.d);
    }
  }
  mesh.rebuild();
  editStatics = staticsNear(mesh.verts, new Set([...targets, cutterI]));
  const r = commitMesh(mesh, targets, commitCtx());
  editStatics = [];
  history.push("Subtract", level.objects);
  const ids = new Set(level.objects.map((o) => o.id));
  const added = r.add.map((a) => { const ob = boxToObject(a.box, a.style, view.localBox(a.style.prefab) ?? unitBox, newObjectId(level!, ids)); ids.add(ob.id); return ob; });
  const remove = new Set([...targets, cutterI]);
  level.objects = level.objects.filter((_, i) => !remove.has(i));
  insertObjects(added);
  markDirty();
  status(`Cut ${displayName(cutter.prefab)} out of ${targets.length} block${targets.length > 1 ? "s" : ""}: now ${added.length} blocks. The cutter was removed (Ctrl+Z brings it back).`);
}

function objBoxes(): (BoxOut | null)[] {
  return level!.objects.map((o, i) => (view.isHidden(level!, i) ? null : objectBox(o, view.localBox(o.prefab) ?? unitBox)));
}
/** Select everything touching the selection, and everything touching those, and so on. */
function selectLinked(): void {
  if (!level || !selected.size) return;
  const boxes = objBoxes();
  const cell = 16;
  const grid = new Map<string, number[]>();
  const keyOf = (x: number, y: number, z: number) => `${x},${y},${z}`;
  boxes.forEach((b, i) => {
    if (!b) return;
    const r = b.size.length() / 2;
    const lo = b.center.clone().subScalar(r).divideScalar(cell).floor(), hi = b.center.clone().addScalar(r).divideScalar(cell).floor();
    if ((hi.x - lo.x + 1) * (hi.y - lo.y + 1) * (hi.z - lo.z + 1) > 512) { lo.copy(b.center).divideScalar(cell).floor(); hi.copy(lo); }
    for (let x = lo.x; x <= hi.x; x++) for (let y = lo.y; y <= hi.y; y++) for (let z = lo.z; z <= hi.z; z++) {
      const k = keyOf(x, y, z); let g = grid.get(k); if (!g) grid.set(k, (g = [])); g.push(i);
    }
  });
  const seen = new Set<number>(selected);
  const todo = [...selected];
  while (todo.length) {
    const i = todo.pop()!;
    const b = boxes[i];
    if (!b) continue;
    const r = b.size.length() / 2 + 0.05;
    const lo = b.center.clone().subScalar(r).divideScalar(cell).floor(), hi = b.center.clone().addScalar(r).divideScalar(cell).floor();
    const near = new Set<number>();
    for (let x = lo.x; x <= hi.x; x++) for (let y = lo.y; y <= hi.y; y++) for (let z = lo.z; z <= hi.z; z++) for (const j of grid.get(keyOf(x, y, z)) ?? []) near.add(j);
    for (const j of near) {
      if (seen.has(j) || !selectable(j)) continue;
      if (boxesTouch(b, boxes[j]!, 0.02)) { seen.add(j); todo.push(j); }
    }
  }
  const n0 = selected.size;
  setSelection(seen);
  status(`Selected ${seen.size} connected object${seen.size > 1 ? "s" : ""} (${seen.size - n0} added)`);
}
function selectSameColor(): void {
  if (!level || !selected.size) return;
  const ref = level.objects[activeIndex()]!.color;
  const same = (c: [number, number, number] | null) => (!c || !ref ? c === ref : c.every((v, k) => Math.abs(v - ref[k]!) < 0.003));
  const idx = level.objects.map((_, i) => i).filter((i) => selectable(i) && same(level!.objects[i]!.color));
  setSelection(idx);
  status(ref ? `Selected ${idx.length} object${idx.length > 1 ? "s" : ""} with this color` : `Selected ${idx.length} untinted object${idx.length > 1 ? "s" : ""}`);
}
const selectItems = (): (Action | "-")[] => [
  { label: "Same type", keys: "Shift+G", run: selectSimilar },
  { label: "Same color", run: selectSameColor },
  { label: "Linked (touching)", keys: "Ctrl+L", run: selectLinked },
  "-",
  { label: "All", keys: keyFor("all"), run: selectAll },
  { label: "Invert", keys: "Ctrl+I", run: invertSelection },
];
const mirrorItems = (): (Action | "-")[] => [
  ...[0, 1, 2].map((a) => ({ label: `Mirror copy across ${"XYZ"[a]}`, run: () => mirrorSelection(a, true), title: `Adds a mirrored copy on the +${"XYZ"[a]} side, touching the original` })),
  "-",
  ...[0, 1, 2].map((a) => ({ label: `Flip in place on ${"XYZ"[a]}`, run: () => mirrorSelection(a, false) })),
];

// ---------- hover highlight ----------
let hoverIndex = -1, hoverPending = 0, hoverEvent: { clientX: number; clientY: number } | null = null;
function setHover(i: number | null): void {
  const idx = i ?? -1;
  if (idx === hoverIndex) return;
  hoverIndex = idx;
  const g = hoverLines.geometry;
  if (idx < 0 || !level || selected.has(idx)) { hoverLines.visible = false; return; }
  const c = view.corners(level, idx);
  if (c.length !== 8) { hoverLines.visible = false; return; }
  const E = [[0, 1], [0, 2], [0, 4], [1, 3], [1, 5], [2, 3], [2, 6], [3, 7], [4, 5], [4, 6], [5, 7], [6, 7]];
  g.setAttribute("position", new THREE.Float32BufferAttribute(E.flatMap(([a, b]) => [c[a!]!.x, c[a!]!.y, c[a!]!.z, c[b!]!.x, c[b!]!.y, c[b!]!.z]), 3));
  g.computeBoundingSphere();
  hoverLines.visible = true;
}
function scheduleHover(e: { clientX: number; clientY: number }): void {
  if (!settings.hoverOutline) { setHover(null); return; }
  hoverEvent = { clientX: e.clientX, clientY: e.clientY };
  if (hoverPending) return;
  hoverPending = window.setTimeout(() => {
    hoverPending = 0;
    if (!level || !hoverEvent || modal || gizmo.dragging || rig.busy || edit) { setHover(null); return; }
    const hit = view.pick(rayFrom(hoverEvent), level);
    setHover(hit ? hit.index : null);
  }, 40);
}

// ---------- toolbar, action bar, right-click menu ----------
function renderToolbar(): void {
  const el = $("toolbar");
  const tools: [Tool, string, string][] = [
    ["select", "select", "Select: click and box-select only"],
    ["move", "move", "Move with the arrows (G)"],
    ["rotate", "rotate", "Rotate with the rings (R)"],
    ["scale", "scale", "Scale with the handles (S)"],
  ];
  el.textContent = "";
  for (const [t, icon, title] of tools) {
    const b = document.createElement("button");
    b.innerHTML = ICONS[icon]!;
    b.title = title;
    b.classList.toggle("on", activeTool() === t && !(edit && edit.tool === "cut"));
    b.onclick = () => setTool(t);
    el.append(b);
  }
  // 5th tool, like the game's editor: move along the object's own axes or the world's
  const ow = document.createElement("button");
  const loc = settings.orientation === "local";
  ow.innerHTML = ICONS[loc ? "local" : "world"]!;
  ow.title = loc ? "Moving along the object's own axes (click for world axes)" : "Moving along the world axes (click for the object's own axes)";
  ow.onclick = () => { settings.orientation = loc ? "global" : "local"; saveSettings(); syncToolbar(); placeGizmo(); };
  el.append(ow);
  el.append(document.createElement("hr"));
  const sh = document.createElement("button");
  sh.innerHTML = ICONS.shape!;
  sh.title = edit ? "Shape editing is on: click (or Tab) to finish" : "Edit shape: reshape blocks by their edges and faces (Tab)";
  sh.classList.toggle("on", !!edit);
  sh.onclick = () => (edit ? exitEdit(true) : enterEdit());
  el.append(sh);
  if (edit) {
    const b = document.createElement("button");
    b.innerHTML = ICONS.cut!;
    b.title = "Loop cut (Ctrl+R): hover an edge, wheel for more cuts, click to cut";
    b.classList.toggle("on", edit.tool === "cut");
    b.onclick = () => setTool("cut");
    el.append(b);
  }
}

/** Key names shown on buttons, for the chosen layout. */
/** The key shown for an action: yours if you changed it in Settings, else the layout's first one. */
function shownKey(id: string): string {
  const a = ACTIONS.find((x) => x.id === id);
  if (id in settings.keys) return settings.keys[id] ? prettyCombo(settings.keys[id]!) : "";
  return a ? prettyCombo(defaultsFor(a, settings.keymap)[0] ?? "") : "";
}
function keyFor(what: "dup" | "del" | "all" | "extrude" | "taper"): string {
  const id = { dup: settings.keymap === "blender" ? "dupGrab" : "duplicate", del: "delete", all: "selectAll", extrude: "extrude", taper: "eScale" }[what];
  if (id in settings.keys) return shownKey(id);
  const m = settings.keymap;
  return {
    dup: m === "blender" ? "Shift+D" : "Ctrl+D",
    del: m === "blender" ? "X" : "Del",
    all: m === "blender" ? "A" : "Ctrl+A",
    extrude: m === "shredsauce" ? "Shift+E" : "E",
    taper: m === "shredsauce" ? "Shift+S" : "S",
  }[what];
}

function currentActions(): (Action | "-")[] {
  if (!level) return [];
  if (edit) {
    const ed = edit;
    const out: (Action | "-")[] = [];
    if (ed.selMode === "face" && ed.selFaces.size) {
      out.push(
        { label: "Extrude", keys: keyFor("extrude"), run: () => ed.startModal("extrude"), title: "Pull a new part out of the face" },
        { label: "Inset", keys: "I", run: () => ed.startModal("inset"), title: "Draw a smaller face inside this one, then pull it out (chimneys, ledges)" },
        { label: "Push/pull", keys: "G", run: () => ed.startModal("move", { alongNormal: true }), title: "Move the face straight out or in (or just drag the face)" },
        { label: "Taper", keys: keyFor("taper"), run: () => ed.startModal("scale"), title: "Shrink or grow the face (makes slopes)" },
      );
      if (ed.selFaces.size === 2) out.push({ label: "Bridge", keys: "F", run: () => ed.bridge(), title: "Fill the space between the two faces" });
      out.push({ label: "Delete part", keys: "X", run: () => ed.deleteParts() }, "-");
    } else if (ed.selMode === "edge" && ed.selEdges.size) {
      out.push(
        { label: "Move", keys: "G", run: () => ed.startModal("move"), title: "Move the edge (or just drag it). X/Y/Z to lock an axis" },
        { label: "Bevel", keys: "Ctrl+B", run: () => ed.startModal("bevel"), title: "Cut the corner off; wheel for a rounder corner" },
        { label: "Slide", keys: "G G", run: () => ed.startModal("slide"), title: "Slide the edge along the shape" },
        { label: "Delete part", keys: "X", run: () => ed.deleteParts() }, "-",
      );
    }
    out.push(
      { label: "Loop cut", keys: "Ctrl+R", on: ed.tool === "cut", run: () => setTool("cut"), title: "Split the shape so you can bend it (wheel: more cuts)" },
      { label: "Cancel", run: () => exitEdit(false), title: "Leave edit mode and throw away the changes" },
      { label: "Done", keys: "Tab", primary: true, run: () => exitEdit(true), title: "Turn the shape into blocks" },
    );
    return out;
  }
  if (!selected.size) return [];
  const idx = [...selected];
  const boxes = idx.some((i) => isBox(level!.objects[i]!.prefab));
  // First the same four buttons as the game's editor, then the extras.
  const out: (Action | "-")[] = [
    { label: "Focus", keys: "F", run: frameSelection, title: "Point the camera at the selection" },
    { label: "Duplicate", keys: keyFor("dup"), run: () => duplicate(settings.keymap === "blender") },
    { label: "Reset rotation", run: resetRotation, title: "Stand the selection back upright (keeps it where it is)" },
    { label: "Delete", keys: keyFor("del"), run: deleteSelection },
    "-",
  ];
  if (lastXform) out.push({ label: "Repeat", keys: "Shift+R", sub: [1, 5, 10, 20].map((n) => ({ label: `Repeat ×${n}`, run: () => repeatLast(n) })), title: "Duplicate again with the same move/rotate as last time (for fans of slabs)" });
  if (boxes) out.push({ label: "Edit shape", keys: "Tab", primary: true, run: enterEdit, title: "Reshape the selected blocks by their edges and faces" });
  out.push(
    { label: "Set pivot", run: startPivotPick, on: settings.pivot === "point" && !!customPivot, title: "Pick a corner or edge to rotate and scale around (for fans of slabs)" },
    { label: "Select", sub: selectItems(), title: "Select more: same type, same color, touching (Shift+G)" },
  );
  const more: (Action | "-")[] = [
    { label: "Mirror", sub: mirrorItems(), keys: "Ctrl+M" },
    ...(idx.length >= 2 ? [{ label: "Subtract (cut a hole)", run: subtractSelection, title: "Cut the object you selected last out of the other blocks (doors, windows)" }] : []),
    { label: "Drop to ground", keys: "End", run: dropToGround },
    { label: "Save as part", run: saveAsPart, title: "Keep this selection in My parts to place again (in any level)" },
  ];
  out.push({ label: "More", sub: more });
  return out;
}
function refreshActions(): void {
  const acts = currentActions();
  let note = "";
  if (edit) {
    const n = edit.piecesCount;
    note = edit.selectionCount ? `${edit.selectionCount} ${edit.selMode === "face" ? "face" : "edge"}${edit.selectionCount > 1 ? "s" : ""}` : (edit.tool === "cut" ? "Hover an edge" : `Click ${edit.selMode === "face" ? "a face" : "an edge"}`);
    if (edit.changedSinceEnter && n > 0) note += ` · ${n} block${n > 1 ? "s" : ""}`;
  }
  renderActionBar($("actionbar"), acts, note);
  const mh = $("mouseHint");
  const orbit = settings.keymap === "shredsauce" ? "<b>WASD</b> move · <b>Right-drag</b> look" : settings.keymap === "unity" ? "Alt+left orbit" : "middle orbit";
  mh.innerHTML = !level ? "" : edit
    ? (edit.modal ? "<b>Click</b> confirm · <b>Right-click</b> / Esc cancel" : `<b>Click</b> select · <b>Drag</b> ${edit.selMode === "face" ? "push/pull face" : "move edge"} · <b>Right-click</b> menu · ${orbit}`)
    : modal ? "<b>Click</b> confirm · <b>Right-click</b> / Esc cancel"
    : `<b>Click</b> select · <b>Drag</b> box select · <b>Right-click</b> menu · ${orbit}${settings.keymap === "shredsauce" ? "" : " · <b>Right-drag</b>+WASD fly"}`;
}

function contextActions(): (Action | "-")[] {
  if (!level) return [];
  if (edit) {
    const ed = edit;
    return [
      ...currentActions().filter((a) => a === "-" || !(a as Action).primary),
      "-",
      ...(ed.selMode === "edge" && ed.selEdges.size ? [{ label: "Select edge loop", keys: "Alt+click", run: () => ed.selectLoop() }] : []),
      { label: "Undo", keys: "Ctrl+Z", run: () => undo(false) },
      { label: ed.selMode === "face" ? "Switch to edges" : "Switch to faces", keys: ed.selMode === "face" ? "2" : "3", run: () => setSelMode(ed.selMode === "face" ? "edge" : "face") },
      { label: "Select all", keys: "A", run: () => ed.selectAll(true) },
      { label: "Frame", keys: "Num .", run: frameEdit },
      { label: "Done", keys: "Tab", run: () => exitEdit(true) },
    ];
  }
  const out: (Action | "-")[] = currentActions();
  if (out.length) out.push("-");
  if (selected.size) out.push(
    { label: "Copy", keys: "Ctrl+C", run: copySelection },
    { label: "Hide", keys: "H", run: hideSelected },
    { label: "Show only these", keys: "Shift+H", run: isolate },
    { label: "Frame", keys: "F", run: frameSelection },
  );
  if (clipboard.length) out.push({ label: "Paste", keys: "Ctrl+V", run: paste });
  out.push("-", { label: "Test from here", keys: "Ctrl+Shift+T", run: () => doTest("here") });
  if (selected.size) out.push({ label: "Test this feature", run: () => doTest("feature") });
  if (view.hidden.size) out.push({ label: "Show everything", keys: "Alt+H", run: unhideAll });
  if (!selected.size) out.push({ label: "Select all", keys: "A", run: selectAll });
  return out;
}
let rmbDown: { x: number; y: number; t: number } | null = null;
canvas.addEventListener("pointerdown", (e) => { if (e.button === 2) rmbDown = { x: e.clientX, y: e.clientY, t: e.timeStamp }; });
window.addEventListener("pointerup", (e) => {
  if (e.button !== 2 || !rmbDown) return;
  const quick = Math.hypot(e.clientX - rmbDown.x, e.clientY - rmbDown.y) < 5 && e.timeStamp - rmbDown.t < 450;
  rmbDown = null;
  if (!quick || modal || edit?.modal || !level) return;
  if (!edit && !selected.size) {
    const hit = view.pick(rayFrom(e), level);
    if (hit) setSelection([hit.index]);
  }
  const items = contextActions();
  if (items.length) openMenu(e.clientX, e.clientY, items);
});
canvas.addEventListener("contextmenu", (e) => e.preventDefault());

// ---------- Build: ready-made kickers, quarters, hills (made of slabs, like by hand) ----------
const GEN_NAMES: Record<GenKind, string> = { kicker: "Kicker", quarter: "Quarter pipe", hill: "Hill / roller" };
const GEN_FIELDS: Record<GenKind, (keyof GenParams)[]> = {
  kicker: ["height", "angle", "width", "slabs", "thickness", "deck", "fill"],
  quarter: ["height", "angle", "width", "slabs", "thickness", "deck", "fill"],
  hill: ["height", "length", "width", "slabs", "thickness", "fill"],
};
const FIELD_LABEL: Record<keyof GenParams, string> = { height: "Height", angle: "Lip angle °", length: "Length", width: "Width", slabs: "Slabs", thickness: "Slab thickness", deck: "Deck length", fill: "Solid underneath" };
function genParams(kind: GenKind): GenParams {
  try { return { ...GEN_DEFAULTS[kind], ...(JSON.parse(localStorage.getItem(`sauce-gen-${kind}`) ?? "{}") as Partial<GenParams>) }; } catch { return { ...GEN_DEFAULTS[kind] }; }
}
let genMaterial: "cube" | "concrete" = (localStorage.getItem("sauce-gen-material") as "cube" | "concrete") ?? "cube";
function showGenPanel(kind: GenKind): void {
  document.querySelector(".genpanel")?.remove();
  const p = genParams(kind);
  const el = document.createElement("div");
  el.className = "genpanel";
  el.innerHTML = `<div class="gtitle">${GEN_NAMES[kind]}</div>`;
  for (const f of GEN_FIELDS[kind]) {
    const r = document.createElement("label"); r.className = "setrow";
    const inp = document.createElement("input");
    if (f === "fill") { inp.type = "checkbox"; inp.checked = p.fill; }
    else { inp.type = "number"; inp.step = f === "slabs" ? "1" : "any"; inp.value = String(p[f]); }
    inp.onchange = () => {
      const v = f === "fill" ? inp.checked : parseFloat(inp.value);
      if (typeof v === "number" && !(v > 0) && f !== "deck") return;
      (p as unknown as Record<string, number | boolean>)[f] = v;
      try { localStorage.setItem(`sauce-gen-${kind}`, JSON.stringify(p)); } catch {}
      el.querySelector(".gcount")!.textContent = `${generate(kind, p).length} blocks`;
    };
    r.append(Object.assign(document.createElement("span"), { textContent: FIELD_LABEL[f] }), inp);
    el.append(r);
  }
  const mat = document.createElement("select");
  mat.add(new Option("Snow cube", "cube")); mat.add(new Option("Concrete (colorable)", "concrete"));
  mat.value = genMaterial;
  mat.onchange = () => { genMaterial = mat.value as "cube" | "concrete"; try { localStorage.setItem("sauce-gen-material", genMaterial); } catch {} };
  const mr = document.createElement("label"); mr.className = "setrow"; mr.append(Object.assign(document.createElement("span"), { textContent: "Made of" }), mat);
  el.append(mr);
  const foot = document.createElement("div"); foot.className = "gfoot";
  foot.innerHTML = `<span class="gcount muted">${generate(kind, p).length} blocks</span>`;
  const close = document.createElement("button"); close.textContent = "Close"; close.onclick = () => { el.remove(); if (armedPrefab?.startsWith("gen:")) armPrefab(null); };
  foot.append(close);
  el.append(foot, Object.assign(document.createElement("div"), { className: "muted", textContent: "Click in the level to place it, facing away from the camera. Then move, rotate or Edit shape it like anything else." }));
  viewportEl.append(el);
}
/** Little side-view picture of a generated feature (its slabs), for the object list. */
function genIcon(kind: GenKind): string {
  const pts = profile(kind, { ...GEN_DEFAULTS[kind], slabs: 8 });
  const maxZ = Math.max(...pts.map((p) => p[0])), maxY = Math.max(...pts.map((p) => p[1]), 1);
  const sc = 80 / Math.max(maxZ, maxY * 1.3);
  const P = pts.map(([z, y]) => [10 + z * sc, 88 - y * sc] as const);
  const surf = P.map(([x, y], i) => `${i ? "L" : "M"}${x.toFixed(1)} ${y.toFixed(1)}`).join(" ");
  const fill = `${surf} L${P[P.length - 1]![0].toFixed(1)} 88 L${P[0]![0].toFixed(1)} 88 Z`;
  const ticks = P.map(([x, y]) => `<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="1.8" fill="#ffb347"/>`).join("");
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><rect width="100" height="100" fill="#383b42"/><path d="${fill}" fill="#e9eef5"/><path d="${surf}" fill="none" stroke="#9fb3c8" stroke-width="2"/>${ticks}</svg>`;
  return `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;
}
function placeGenerated(kind: GenKind, e: { clientX: number; clientY: number }): void {
  if (!level) return;
  const hit = surfaceAt(e);
  if (!hit) return;
  const fwd = new THREE.Vector3(); camera.getWorldDirection(fwd); fwd.y = 0;
  if (fwd.lengthSq() < 1e-6) fwd.set(0, 0, 1);
  fwd.normalize();
  const side = new THREE.Vector3().crossVectors(new THREE.Vector3(0, 1, 0), fwd).normalize();
  const frame = new THREE.Matrix4().makeBasis(side, new THREE.Vector3(0, 1, 0), fwd).setPosition(hit.point);
  const fq = new THREE.Quaternion().setFromRotationMatrix(frame);
  const prefab = genMaterial === "cube" ? "Objects/Primitives/10x10x10 cube" : "Objects/Primitives/1x1x1 concrete block";
  const lb = view.localBox(prefab) ?? unitBox;
  const style = { prefab, color: genMaterial === "cube" ? null : [0.92, 0.94, 0.97] as [number, number, number], concreteType: genMaterial === "cube" ? 0 : 1 };
  const ids = new Set(level.objects.map((o) => o.id));
  const objs = generate(kind, genParams(kind)).map((b) => {
    const wb: BoxOut = { center: b.center.clone().applyMatrix4(frame), q: fq.clone().multiply(b.q), size: b.size };
    const o = boxToObject(wb, style, lb, newObjectId(level!, ids)); ids.add(o.id); return o;
  });
  history.push(`Add ${GEN_NAMES[kind]}`, level.objects);
  insertObjects(objs.reverse());
  markDirty();
  status(`Added a ${GEN_NAMES[kind].toLowerCase()}: ${objs.length} blocks, all selected. Move or rotate them together, or Esc to stop placing.`);
}
extraGroups.push(() => ({
  name: "Build",
  items: (Object.keys(GEN_NAMES) as GenKind[]).map((k) => ({
    key: `gen:${k}`, label: GEN_NAMES[k], icon: genIcon(k),
    title: `${GEN_NAMES[k]} made of slabs (like building it by hand, in one click). Click to set it up, then click in the level.`,
    arm: () => { if (armedPrefab === `gen:${k}`) { armPrefab(null); document.querySelector(".genpanel")?.remove(); } else { armPrefab(`gen:${k}`); showGenPanel(k); } },
    drop: (e: PointerEvent) => placeGenerated(k, e),
  })),
}));

// ---------- My parts: save a selection, place it again in any level ----------
interface SavedPart { name: string; objects: LevelObject[]; created: number }
const PARTS_KEY = "sauce-parts-v1";
function loadParts(): SavedPart[] { try { return JSON.parse(localStorage.getItem(PARTS_KEY) ?? "[]") as SavedPart[]; } catch { return []; } }
function storeParts(parts: SavedPart[]): void {
  try { localStorage.setItem(PARTS_KEY, JSON.stringify(parts)); } catch { toast("Couldn't save parts (storage full?)"); }
  redrawPalette();
}
function saveAsPart(): void {
  if (!level || !selected.size) return;
  const idx = [...selected].sort((a, b) => a - b);
  const box = new THREE.Box3();
  for (const i of idx) for (const c of view.corners(level, i)) box.expandByPoint(c);
  const anchor = fromThreePos(new THREE.Vector3((box.min.x + box.max.x) / 2, box.min.y, (box.min.z + box.max.z) / 2));
  const objects = clone(idx.map((i) => level!.objects[i]!)).map((o) => ({ ...o, position: [o.position[0] - anchor[0], o.position[1] - anchor[1], o.position[2] - anchor[2]] as LevelObject["position"] }));
  const parts = loadParts();
  const name = `Part ${parts.length + 1} (${objects.length} object${objects.length > 1 ? "s" : ""})`;
  parts.push({ name, objects, created: Date.now() });
  storeParts(parts);
  status(`Saved "${name}" to My parts (left panel). Double-click it there to rename.`);
}
function placePart(key: string, e: { clientX: number; clientY: number }): void {
  if (!level) return;
  const part = loadParts()[Number(key)];
  const hit = surfaceAt(e);
  if (!part || !hit) return;
  const at = fromThreePos(hit.point);
  const ids = new Set(level.objects.map((o) => o.id));
  const objs = clone(part.objects).map((o) => {
    const c = { ...o, position: [o.position[0] + at[0], o.position[1] + at[1], o.position[2] + at[2]] as LevelObject["position"], id: newObjectId(level!, ids) };
    ids.add(c.id); return c;
  });
  history.push(`Add ${part.name}`, level.objects);
  insertObjects(objs);
  markDirty();
  status(`Placed ${part.name}`);
}
extraGroups.push(() => {
  const parts = loadParts();
  return {
    name: "My parts",
    header: () => {
      const h = document.createElement("div"); h.className = "partsbar";
      const ex = document.createElement("button"); ex.textContent = "Export"; ex.title = "Save all your parts to a file to share or back up";
      ex.onclick = async () => {
        const bytes = new TextEncoder().encode(JSON.stringify({ sauceParts: 1, parts: loadParts() }, null, 1));
        try { await saveBytes(bytes, "my-parts.sauceparts.json", null, true); } catch (err) { toast(`Export failed: ${(err as Error).message}`); }
      };
      const im = document.createElement("button"); im.textContent = "Import"; im.title = "Add parts from a .sauceparts.json file";
      im.onclick = () => {
        const f = document.createElement("input"); f.type = "file"; f.accept = ".json,application/json";
        f.onchange = async () => {
          const file = f.files?.[0]; if (!file) return;
          try {
            const data = JSON.parse(await file.text()) as { parts?: SavedPart[] };
            const ok = (data.parts ?? []).filter((p) => p && typeof p.name === "string" && Array.isArray(p.objects) && p.objects.every((o) => typeof o.prefab === "string" && o.position?.length === 3 && o.rotation?.length === 4 && o.scale?.length === 3));
            storeParts([...loadParts(), ...ok]);
            toast(`Imported ${ok.length} part${ok.length === 1 ? "" : "s"}`);
          } catch { toast("That file isn't a parts file."); }
        };
        f.click();
      };
      h.append(ex, im);
      if (!parts.length) h.append(Object.assign(document.createElement("div"), { className: "muted", textContent: "Select objects, then More → Save as part." }));
      return h;
    },
    items: parts.map((pt, i) => ({
      key: `part:${i}`, label: pt.name, glyph: "★",
      title: `${pt.name}\nClick, then click in the level (or drag it in). Double-click to rename.`,
      arm: () => armPrefab(armedPrefab === `part:${i}` ? null : `part:${i}`),
      drop: (e: PointerEvent) => placePart(String(i), e),
      extra: () => {
        const x = document.createElement("button"); x.className = "pdel"; x.textContent = "×"; x.title = "Delete this part";
        x.onclick = (ev) => { ev.stopPropagation(); if (confirm(`Delete "${pt.name}" from My parts?`)) { const ps = loadParts(); ps.splice(i, 1); storeParts(ps); } };
        x.ondblclick = (ev) => ev.stopPropagation();
        return x;
      },
    })),
  };
});
$("paletteList").addEventListener("dblclick", (e) => {
  const it = (e.target as HTMLElement).closest<HTMLElement>(".pitem");
  const key = it?.dataset.prefab;
  if (!key?.startsWith("part:")) return;
  const i = Number(key.slice(5));
  const parts = loadParts();
  const name = (window.prompt?.("Name this part", parts[i]?.name ?? "") ?? "").trim();
  if (name && parts[i]) { parts[i]!.name = name; storeParts(parts); }
});

// ---------- Terrain tab: brushes like the game's editor ----------
type TTool = "raise" | "flatten" | "smooth" | "paint";
const tset = (() => {
  const d = { tool: "raise" as TTool, size: 24, amount: 0.35, lower: false, shape: "soft" as BrushShape, layer: 0, slopeStep: 10, moveObjects: true };
  try { return { ...d, ...(JSON.parse(localStorage.getItem("sauce-terrain-v1") ?? "{}") as Partial<typeof d>) }; } catch { return d; }
})();
const saveT = () => { try { localStorage.setItem("sauce-terrain-v1", JSON.stringify(tset)); } catch {} };
const brushRing = new THREE.LineLoop(new THREE.BufferGeometry(), new THREE.LineBasicMaterial({ color: 0xffffff, depthTest: false, transparent: true, opacity: 0.9 }));
const brushInner = new THREE.LineLoop(new THREE.BufferGeometry(), new THREE.LineBasicMaterial({ color: 0xffffff, depthTest: false, transparent: true, opacity: 0.45 }));
brushRing.renderOrder = brushInner.renderOrder = 1005; brushRing.visible = brushInner.visible = false;
scene.add(brushRing, brushInner);
let brushAt: THREE.Vector3 | null = null;
let stroke: { mode: HeightMode | "paint"; flatTo: number } | null = null;
const terrainActive = () => rtab === "terrain" && !!level && !!terrain;

/** Where a ray meets the ground (marching the heightmap; cheaper than testing every triangle). */
function groundHit(r: THREE.Raycaster): THREE.Vector3 | null {
  const o = r.ray.origin, d = r.ray.direction;
  let prev = 0;
  const above = (t: number) => { const p = o.clone().addScaledVector(d, t); const g = terrainHeight(p.x, p.z); return g == null ? null : p.y - g; };
  for (let t = 0; t < 6000; t += 2) {
    const a = above(t);
    if (a == null) { prev = t; continue; }
    if (a <= 0) {
      let lo = prev, hi = t;
      for (let k = 0; k < 20; k++) { const m = (lo + hi) / 2; const v = above(m); if (v != null && v > 0) lo = m; else hi = m; }
      return o.clone().addScaledVector(d, hi);
    }
    prev = t;
  }
  return null;
}
function drawBrush(): void {
  const show = terrainActive() && !!brushAt;
  brushRing.visible = brushInner.visible = show;
  if (!show || !brushAt) return;
  const ring = (rad: number) => Array.from({ length: 64 }, (_, k) => {
    const a = (k / 64) * Math.PI * 2;
    const x = tset.shape === "square" ? brushAt!.x + rad * Math.max(-1, Math.min(1, Math.cos(a) * 1.42)) : brushAt!.x + rad * Math.cos(a);
    const z = tset.shape === "square" ? brushAt!.z + rad * Math.max(-1, Math.min(1, Math.sin(a) * 1.42)) : brushAt!.z + rad * Math.sin(a);
    return new THREE.Vector3(x, (terrainHeight(x, z) ?? brushAt!.y) + 0.3, z);
  });
  brushRing.geometry.setFromPoints(ring(tset.size));
  brushInner.geometry.setFromPoints(ring(tset.size * (tset.shape === "hard" ? 0.98 : 0.5)));
}
function terrainTick(dt: number): void {
  if (!stroke || !brushAt || !level || !terrain) return;
  const b = { radius: tset.size, amount: tset.amount, shape: tset.shape };
  const reg = stroke.mode === "paint" ? paintBrush(level, brushAt.x, brushAt.z, b, tset.layer, dt) : heightBrush(level, brushAt.x, brushAt.z, b, stroke.mode, dt, stroke.flatTo);
  if (reg) { refreshTerrainMesh(terrain, level, reg, stroke.mode === "paint"); drawBrush(); }
}
canvas.addEventListener("pointerdown", (e) => {
  if (!terrainActive() || e.button !== 0 || e.altKey) return;
  e.stopImmediatePropagation(); e.preventDefault();
  const hit = groundHit(rayFrom(e));
  if (!hit || !level) return;
  brushAt = hit;
  const mode: HeightMode | "paint" = tset.tool === "paint" ? "paint" : tset.tool === "raise" ? ((tset.lower !== e.shiftKey) ? "lower" : "raise") : tset.tool;
  if (mode === "paint" && !level.paint.layerIds.length) { toast("This level has no paint layers to paint with."); return; }
  history.push(`Terrain: ${mode}`, level.objects, mode === "paint" ? { weights: level.paint.weights } : { heights: level.heightmap.heights });
  stroke = { mode, flatTo: hit.y };
  canvas.setPointerCapture(e.pointerId);
}, true);
canvas.addEventListener("pointermove", (e) => {
  if (!terrainActive()) { if (brushRing.visible) drawBrush(); return; }
  brushAt = groundHit(rayFrom(e));
  drawBrush();
});
window.addEventListener("pointerup", () => {
  if (!stroke) return;
  stroke = null;
  markDirty();
  status("Terrain changed. Ctrl+Z undoes the whole stroke.");
});
window.addEventListener("keydown", (e) => {
  if (!terrainActive() || (e.target as HTMLElement)?.tagName === "INPUT") return;
  if (e.key === "[" || e.key === "]") { tset.size = Math.max(2, Math.min(200, Math.round(tset.size * (e.key === "]" ? 1.2 : 1 / 1.2)))); saveT(); renderTerrainPanel(); drawBrush(); }
});

function slopeBy(dir: 1 | -1): void {
  if (!level || !terrain) return;
  history.push(dir > 0 ? "Slope up" : "Slope down", level.objects, { heights: level.heightmap.heights });
  const start = level.objects.find((o) => o.prefab === "Objects/PlayerStartPosition");
  const startLow = start ? toThreePos(start.position).z < 0 : true;
  const r = slopeTerrain(level, dir * tset.slopeStep, startLow);
  if (tset.moveObjects) {
    for (const o of level.objects) { const p = toThreePos(o.position); p.y += r.rowShift(p.z); o.position = fromThreePos(p); }
    view.update(level, level.objects.map((_, i) => i));
  }
  refreshTerrainMesh(terrain, level, null);
  afterSelection();
  markDirty();
  status(`${dir > 0 ? "Steeper" : "Flatter"}: the start end moved ${dir > 0 ? "up" : "down"} ${tset.slopeStep} and the far end ${dir > 0 ? "down" : "up"} ${tset.slopeStep}${tset.moveObjects ? ", objects moved with the ground" : ""}.${r.clipped ? " Some ground hit the height limit and was clipped." : ""}`);
}

function renderTerrainPanel(): void {
  const el = $("terrainBody");
  if (!level) { el.textContent = "Open a level first"; el.classList.add("muted"); return; }
  el.classList.remove("muted");
  el.textContent = "";
  const tools: [TTool | "trees", string, string][] = [
    ["raise", "Raise/Lower Height", "⇅"], ["flatten", "Flatten", "▭"], ["smooth", "Smooth", "∿"], ["paint", "Paint", "🖌"], ["trees", "Trees", "🌲"],
  ];
  const row = document.createElement("div"); row.className = "ttools";
  for (const [t, name, g] of tools) {
    const b = document.createElement("button"); b.textContent = g; b.title = name;
    b.classList.toggle("on", tset.tool === t);
    if (t === "trees") { b.disabled = true; b.title = "Trees: send me a capture of a level where you placed a few trees with the game's tree tool, and this button will work too."; }
    else b.onclick = () => { tset.tool = t; saveT(); renderTerrainPanel(); };
    row.append(b);
  }
  const title = document.createElement("div"); title.className = "ttitle"; title.textContent = tools.find((x) => x[0] === tset.tool)![1];
  el.append(row, title);
  const slider = (label: string, min: number, max: number, step: number, val: number, set: (v: number) => void) => {
    const r = document.createElement("label"); r.className = "tslider";
    const inp = document.createElement("input"); inp.type = "range"; inp.min = String(min); inp.max = String(max); inp.step = String(step); inp.value = String(val);
    const out = document.createElement("span"); out.textContent = String(val);
    inp.oninput = () => { set(parseFloat(inp.value)); out.textContent = inp.value; saveT(); drawBrush(); };
    r.append(Object.assign(document.createElement("span"), { textContent: label }), inp, out);
    return r;
  };
  el.append(slider("Size", 2, 200, 1, tset.size, (v) => { tset.size = v; }), slider("Amount", 0.02, 1, 0.02, tset.amount, (v) => { tset.amount = v; }));
  if (tset.tool === "raise") {
    const ck = document.createElement("div"); ck.className = "tchecks";
    for (const [lab, low] of [["Raise", false], ["Lower", true]] as const) {
      const l = document.createElement("label"); const c = document.createElement("input"); c.type = "checkbox"; c.checked = tset.lower === low;
      c.onchange = () => { tset.lower = low; saveT(); renderTerrainPanel(); };
      l.append(c, ` ${lab}`); ck.append(l);
    }
    el.append(ck);
  }
  if (tset.tool === "paint") {
    const lay = document.createElement("div"); lay.className = "tlayers";
    level.paint.layerIds.forEach((id, k) => {
      const b = document.createElement("button");
      const [r, g, bl] = layerColor(id);
      b.innerHTML = `<i style="background:rgb(${r * 255},${g * 255},${bl * 255})"></i>Layer ${k + 1}`;
      b.title = `Texture ${id}`;
      b.classList.toggle("on", tset.layer === k);
      b.onclick = () => { tset.layer = k; saveT(); renderTerrainPanel(); };
      lay.append(b);
    });
    if (!level.paint.layerIds.length) lay.textContent = "This level has no paint layers.";
    el.append(lay);
  }
  const shapes = document.createElement("div"); shapes.className = "tshapes";
  for (const sh of ["soft", "hard", "square"] as BrushShape[]) {
    const b = document.createElement("button"); b.className = `tshape ${sh}`; b.title = { soft: "Soft round", hard: "Hard round", square: "Soft square" }[sh];
    b.classList.toggle("on", tset.shape === sh);
    b.onclick = () => { tset.shape = sh; saveT(); renderTerrainPanel(); drawBrush(); };
    shapes.append(b);
  }
  el.append(shapes);
  const sl = document.createElement("div"); sl.className = "btnrow tslope";
  sl.append(button("Slope up", () => slopeBy(1), "Make the whole hill steeper"), button("Slope down", () => slopeBy(-1), "Make the whole hill flatter"));
  const step = document.createElement("label"); step.className = "tslider";
  const si = document.createElement("input"); si.type = "number"; si.min = "1"; si.step = "1"; si.value = String(tset.slopeStep); si.style.width = "60px";
  si.onchange = () => { const v = parseFloat(si.value); if (v > 0) { tset.slopeStep = v; saveT(); } };
  step.append(Object.assign(document.createElement("span"), { textContent: "Slope step" }), si);
  const mo = document.createElement("label"); mo.className = "tchecks";
  const mc = document.createElement("input"); mc.type = "checkbox"; mc.checked = tset.moveObjects;
  mc.onchange = () => { tset.moveObjects = mc.checked; saveT(); };
  mo.append(mc, " Move objects with the ground");
  el.append(sl, step, mo);
  const tip = document.createElement("div"); tip.className = "muted"; tip.style.marginTop = "10px";
  tip.textContent = "Left-drag on the ground to use the brush. Shift flips raise/lower, [ and ] change the size. Right-drag and WASD still move the camera. Each stroke is one undo.";
  el.append(tip);
}
onRightTab = (t) => {
  if (t === "terrain") { renderTerrainPanel(); gizmo.place(null, new THREE.Quaternion()); setHover(null); status("Terrain: left-drag on the ground to shape it."); }
  else { brushAt = null; drawBrush(); placeGizmo(); }
};

// ---------- picked pivot point ----------
let customPivot: THREE.Vector3 | null = null;
let pivotPick: THREE.Vector3[] | null = null;
const pivotDots = new THREE.Points(new THREE.BufferGeometry(), new THREE.PointsMaterial({ color: 0xffe066, size: 9, sizeAttenuation: false, depthTest: false }));
pivotDots.renderOrder = 1002; pivotDots.visible = false; scene.add(pivotDots);
const pivotMarker = new THREE.Mesh(new THREE.OctahedronGeometry(1), new THREE.MeshBasicMaterial({ color: 0xff8c00, depthTest: false }));
pivotMarker.renderOrder = 1003; pivotMarker.visible = false; scene.add(pivotMarker);
function drawPivotMarker(): void {
  pivotMarker.visible = !!customPivot && settings.pivot === "point" && !edit;
  if (customPivot) pivotMarker.position.copy(customPivot);
}
/** Show the selection's corners, edge middles and face middles; the next click picks one as the pivot. */
function startPivotPick(): void {
  if (!level || !selected.size) { toast("Select something first, then Set pivot and click one of its corners or edges."); return; }
  const pts: THREE.Vector3[] = [];
  for (const i of [...selected].slice(0, 60)) snapPointsOfBox(view.corners(level, i), pts);
  pivotPick = pts;
  pivotDots.geometry.setFromPoints(pts);
  pivotDots.visible = true;
  hint("Click a yellow dot (a corner, edge middle or face middle) to rotate and scale around it · Esc cancels");
}
function endPivotPick(): void { pivotPick = null; pivotDots.visible = false; hint(null); }
canvas.addEventListener("pointerdown", (e) => {
  if (!pivotPick || e.button !== 0) return;
  e.stopImmediatePropagation(); e.preventDefault();
  const m = new THREE.Vector2(e.clientX, e.clientY);
  let best: THREE.Vector3 | null = null, bd = 16;
  for (const p of pivotPick) { const d = toScreen(p).distanceTo(m); if (d < bd) { bd = d; best = p; } }
  if (!best) return;
  customPivot = best.clone();
  settings.pivot = "point"; saveSettings();
  endPivotPick(); syncToolbar(); placeGizmo(); drawPivotMarker(); refreshActions();
  status("Pivot set: rotating and scaling now turn around that point. Pivot menu → Median to go back.");
}, true);
window.addEventListener("keydown", (e) => { if (pivotPick && e.key === "Escape") { e.stopImmediatePropagation(); endPivotPick(); } }, true);

// ---------- one-sided stretch (Scale tool, one block: drag a face knob) ----------
const knobGeo = new THREE.BoxGeometry(1, 1, 1);
const knobs = new THREE.Group(); scene.add(knobs);
let knobInfo: { axis: number; sign: 1 | -1; pos: THREE.Vector3; n: THREE.Vector3 }[] = [];
function drawKnobs(): void {
  knobs.clear(); knobInfo = [];
  if (!level || edit || modal || activeTool() !== "scale" || selected.size !== 1) return;
  const i = activeIndex(), o = level.objects[i]!;
  const lb = view.localBox(o.prefab);
  if (!lb || !isBox(o.prefab)) return;
  const b = objectBox(o, lb);
  for (let axis = 0; axis < 3; axis++) for (const sign of [1, -1] as const) {
    const n = new THREE.Vector3().setComponent(axis, sign).applyQuaternion(b.q);
    const pos = b.center.clone().addScaledVector(n, b.size.getComponent(axis) / 2);
    const k = new THREE.Mesh(knobGeo, new THREE.MeshBasicMaterial({ color: 0x3fa9ff, depthTest: false }));
    k.position.copy(pos); k.quaternion.copy(b.q); k.renderOrder = 1004;
    k.scale.setScalar(camera.position.distanceTo(pos) * 0.012);
    knobs.add(k);
    knobInfo.push({ axis, sign, pos, n });
  }
}
let stretch: { i: number; before: LevelObject[]; o0: LevelObject; axis: number; sign: 1 | -1; n: THREE.Vector3; start: THREE.Vector2; at: THREE.Vector3 } | null = null;
canvas.addEventListener("pointerdown", (e) => {
  if (e.button !== 0 || !knobInfo.length || !level || pivotPick) return;
  const m = new THREE.Vector2(e.clientX, e.clientY);
  const hit = knobInfo.find((k) => toScreen(k.pos).distanceTo(m) < 11);
  if (!hit) return;
  e.stopImmediatePropagation(); e.preventDefault();
  const i = activeIndex();
  stretch = { i, before: clone(level.objects), o0: clone([level.objects[i]!])[0]!, axis: hit.axis, sign: hit.sign, n: hit.n, start: m, at: hit.pos.clone() };
}, true);
window.addEventListener("pointermove", (e) => {
  if (!stretch || !level) return;
  const st = stretch;
  const sdir = toScreen(st.at.clone().add(st.n)).sub(toScreen(st.at));
  let d = sdir.lengthSq() > 1e-6 ? new THREE.Vector2(e.clientX, e.clientY).sub(st.start).dot(sdir) / sdir.lengthSq() : 0;
  if (snapping()) d = stepSnap(d, settings.snap.move);
  const lb = view.localBox(st.o0.prefab)!;
  const b = objectBox(st.o0, lb);
  const L0 = b.size.getComponent(st.axis);
  d = Math.max(d, 0.01 - L0);
  b.size.setComponent(st.axis, L0 + d);
  b.center.addScaledVector(st.n, d / 2);
  const m = boxToObject(b, { prefab: st.o0.prefab, color: st.o0.color, concreteType: st.o0.concreteType }, lb, st.o0.id);
  level.objects[st.i] = { ...st.o0, position: m.position, scale: st.o0.scale.map((v, k) => (k === st.axis ? Math.sign(v || 1) * Math.abs(m.scale[k]!) : v)) as LevelObject["scale"] };
  view.update(level, [st.i]); view.showSelection(level, selected); drawKnobs(); scheduleProps();
  hint(`Stretch one side: ${fmt(d)} · new length ${fmt(L0 + d)}${snapping() ? " · snap" : ""}`);
});
window.addEventListener("pointerup", () => {
  if (!stretch || !level) return;
  const st = stretch; stretch = null; hint(null);
  if (JSON.stringify(level.objects[st.i]) !== JSON.stringify(st.o0)) { history.push("Stretch", st.before); markDirty(); }
  afterSelection();
});

// ---------- your own shortcuts (Settings) ----------
function runAction(id: string): void {
  const ed = edit;
  const R: Record<string, () => unknown> = {
    open: doOpen, save: () => doSave(false), saveAs: () => doSave(true), test: () => doTest("start"), testHere: () => doTest("here"),
    undo: () => undo(false), redo: () => undo(true),
    grab: () => startModal("grab"), rotate: () => startModal("rotate"), scale: () => startModal("scale"),
    toolSelect: () => setTool("select"), toolMove: () => setTool("move"), toolRotate: () => setTool("rotate"), toolScale: () => setTool("scale"),
    duplicate: () => duplicate(false), dupGrab: () => duplicate(true), repeat: () => repeatLast(1), delete: deleteSelection,
    copy: copySelection, paste, cut: () => { copySelection(); deleteSelection(); },
    selectAll, selectNone: () => { if (armedPrefab) armPrefab(null); else setSelection([]); }, invert: invertSelection,
    selectMenu: () => openMenu(lastMouse.x, lastMouse.y, selectItems()), selectLinked, focus: frameSelection, drop: dropToGround,
    hide: hideSelected, isolate, unhide: unhideAll, mirror: () => openMenu(lastMouse.x, lastMouse.y, mirrorItems()), wire: toggleWire, editShape: enterEdit,
    editDone: () => exitEdit(true), edges: () => setSelMode("edge"), faces: () => setSelMode("face"),
    eMove: () => ed?.startModal("move"), eRotate: () => ed?.startModal("rotate"), eScale: () => ed?.startModal("scale"),
    extrude: () => ed?.startModal("extrude"), inset: () => ed?.startModal("inset"), bevel: () => ed?.startModal("bevel"),
    loopCut: () => setTool("cut"), bridge: () => ed?.bridge(), selectLoop: () => ed?.selectLoop(), deletePart: () => ed?.deleteParts(),
  };
  R[id]?.();
  placeGizmo(); refreshActions();
}
let capturingKey = false;
window.addEventListener("keydown", (e) => {
  if (capturingKey) return;
  if (document.getElementById("settingsOverlay")) {
    // the dialog is open: keys don't reach the level behind it (Esc closes the dialog)
    if (e.key !== "Escape" && !["INPUT", "SELECT", "TEXTAREA"].includes((e.target as HTMLElement)?.tagName)) e.stopImmediatePropagation();
    return;
  }
  if (!Object.keys(settings.keys).length) return;
  const t = e.target as HTMLElement;
  if (t && (t.tagName === "INPUT" || t.tagName === "SELECT" || t.tagName === "TEXTAREA")) return;
  if (modal || edit?.modal || gizmo.dragging || rig.busy || stroke) return;
  const combo = comboOf(e);
  if (!combo) return;
  const here = ACTIONS.filter((a) => a.ctx === "always" || a.ctx === (edit ? "edit" : "object"));
  const mine = here.find((a) => settings.keys[a.id] === combo);
  if (mine) {
    e.preventDefault(); e.stopImmediatePropagation();
    if (mine.ctx === "always" || level) runAction(mine.id);
    return;
  }
  // the old key of a shortcut you moved no longer does that (unless another action still uses it)
  if (combo === "Escape") return;
  const moved = here.find((a) => a.id in settings.keys && defaultsFor(a, settings.keymap).includes(combo));
  if (moved && !here.some((a) => !(a.id in settings.keys) && defaultsFor(a, settings.keymap).includes(combo))) { e.preventDefault(); e.stopImmediatePropagation(); }
}, true);

// ---------- Settings dialog ----------
let settingsTab: "controls" | "shortcuts" | "interface" | "editing" = "controls";
function applyInterfaceSettings(): void {
  document.body.classList.toggle("no-actionbar", !settings.showActionBar);
  document.body.classList.toggle("no-mousehint", !settings.showMouseHint);
  rig.flySpeed = settings.moveSpeed;
  applyUiScale();
  if (!settings.hoverOutline) setHover(null);
}
rig.speedChanged = () => saveSettings();
function openSettings(): void {
  document.getElementById("settingsOverlay")?.remove();
  const ov = document.createElement("div"); ov.id = "settingsOverlay";
  const box = document.createElement("div"); box.className = "settings";
  ov.append(box);
  ov.addEventListener("pointerdown", (e) => { if (e.target === ov) close(); });
  const close = () => { ov.remove(); window.removeEventListener("keydown", escClose, true); renderKeys(); syncToolbar(); refreshActions(); placeGizmo(); };
  const escClose = (e: KeyboardEvent) => { if (e.key === "Escape" && !capturingKey) { e.stopImmediatePropagation(); close(); } };
  window.addEventListener("keydown", escClose, true);
  const save = () => { saveSettings(); applyInterfaceSettings(); };

  const draw = () => {
    box.textContent = "";
    const head = document.createElement("header");
    head.innerHTML = "<h2>Settings</h2>";
    const x = document.createElement("button"); x.textContent = "Close"; x.onclick = close; head.append(x);
    const tabs = document.createElement("div"); tabs.className = "stabs";
    for (const [id, name] of [["controls", "Camera & controls"], ["shortcuts", "Shortcuts"], ["interface", "Interface"], ["editing", "Editing & testing"]] as const) {
      const b = document.createElement("button"); b.textContent = name; b.classList.toggle("on", settingsTab === id);
      b.onclick = () => { settingsTab = id; draw(); };
      tabs.append(b);
    }
    const body = document.createElement("div"); body.className = "sbody";
    const h = (t: string) => body.append(Object.assign(document.createElement("h4"), { textContent: t }));
    const row = (label: string, input: HTMLElement, extra?: HTMLElement, note?: string) => {
      const r = document.createElement("div"); r.className = "srow";
      r.append(Object.assign(document.createElement("span"), { textContent: label }), input, extra ?? document.createElement("span"));
      if (note) r.append(Object.assign(document.createElement("div"), { className: "note", textContent: note }));
      body.append(r);
    };
    const slider = (label: string, min: number, max: number, step: number, get: () => number, set: (v: number) => void, unit = "") => {
      const wrap = document.createElement("div"); wrap.style.display = "flex"; wrap.style.gap = "8px"; wrap.style.alignItems = "center";
      const inp = document.createElement("input"); inp.type = "range"; inp.min = String(min); inp.max = String(max); inp.step = String(step); inp.value = String(get());
      const out = document.createElement("span"); out.style.minWidth = "52px"; out.textContent = `${get()}${unit}`;
      inp.oninput = () => { set(parseFloat(inp.value)); out.textContent = `${inp.value}${unit}`; save(); };
      wrap.append(inp, out);
      row(label, wrap);
    };
    const check = (label: string, get: () => boolean, set: (v: boolean) => void, note?: string) => {
      const c = document.createElement("input"); c.type = "checkbox"; c.checked = get();
      c.onchange = () => { set(c.checked); save(); };
      row(label, c, undefined, note);
    };
    const select = (label: string, opts: [string, string][], get: () => string, set: (v: string) => void) => {
      const s = document.createElement("select");
      for (const [v, n] of opts) s.add(new Option(n, v));
      s.value = get();
      s.onchange = () => { set(s.value); save(); draw(); };
      row(label, s);
    };
    const number = (label: string, step: number, min: number, get: () => number, set: (v: number) => void) => {
      const i = document.createElement("input"); i.type = "number"; i.step = String(step); i.min = String(min); i.value = String(get());
      i.onchange = () => { const v = parseFloat(i.value); if (Number.isFinite(v) && v >= min) { set(v); save(); } else i.value = String(get()); };
      row(label, i);
    };
    /** A button that waits for the next key press. */
    const keyButton = (current: string, changed: boolean, onKey: (combo: string) => void) => {
      const b = document.createElement("button"); b.className = "keybtn" + (changed ? " changed" : "");
      b.textContent = prettyCombo(current);
      b.title = "Click, then press the new key (Esc cancels)";
      b.onclick = () => {
        capturingKey = true;
        b.classList.add("wait"); b.textContent = "Press a key…";
        const grab = (e: KeyboardEvent) => {
          const combo = comboOf(e);
          if (!combo) return;
          e.preventDefault(); e.stopImmediatePropagation();
          window.removeEventListener("keydown", grab, true);
          setTimeout(() => { capturingKey = false; }, 0);
          if (combo !== "Escape") onKey(combo);
          draw();
        };
        window.addEventListener("keydown", grab, true);
      };
      return b;
    };
    const mini = (text: string, title: string, fn: () => void) => { const b = document.createElement("button"); b.className = "mini"; b.textContent = text; b.title = title; b.onclick = fn; return b; };

    if (settingsTab === "controls") {
      h("Layout");
      select("Keys and mouse", [["shredsauce", "Shredsauce layout (WASD, right-drag to look)"], ["blender", "Blender keys"], ["unity", "Unity keys"]], () => settings.keymap, (v) => {
        ($("keymap") as HTMLSelectElement).value = v; $("keymap").dispatchEvent(new Event("change"));
      });
      h("Camera");
      slider("Move speed (WASD / fly)", 5, 300, 5, () => settings.moveSpeed, (v) => { settings.moveSpeed = v; });
      slider("Look sensitivity (right-drag)", 0.2, 3, 0.1, () => settings.lookSens, (v) => { settings.lookSens = v; }, "×");
      slider("Orbit sensitivity", 0.2, 3, 0.1, () => settings.orbitSens, (v) => { settings.orbitSens = v; }, "×");
      slider("Zoom speed (wheel)", 0.2, 3, 0.1, () => settings.zoomSpeed, (v) => { settings.zoomSpeed = v; }, "×");
      check("Invert up/down when looking", () => settings.invertY, (v) => { settings.invertY = v; });
      h("Camera keys");
      const used = (c: string, except: string) => CAMERA_KEYS.find((k) => k.id !== except && settings.camKeys[k.id] === c)?.label;
      for (const k of CAMERA_KEYS) {
        const cur = settings.camKeys[k.id] ?? k.def;
        const clash = used(cur, k.id);
        row(k.label, keyButton(cur, cur !== k.def, (c) => { settings.camKeys[k.id] = c; save(); }),
          cur !== k.def ? mini("↺", "Back to " + prettyCombo(k.def), () => { settings.camKeys[k.id] = k.def; save(); draw(); }) : undefined,
          clash ? `Same key as "${clash}"` : undefined);
      }
      body.append(Object.assign(document.createElement("div"), { className: "muted", textContent: "Camera keys move the camera all the time in the Shredsauce layout, and while you hold the right mouse button in the others. Shift moves 3× faster." }));
    } else if (settingsTab === "shortcuts") {
      body.append(Object.assign(document.createElement("div"), { className: "muted", textContent: `Shortcuts for the ${({ shredsauce: "Shredsauce layout", blender: "Blender keys", unity: "Unity keys" })[settings.keymap]}. Click a key to change it. A changed key replaces the old one.` }));
      const keyOf = (a: KeyAction) => (a.id in settings.keys ? settings.keys[a.id]! : defaultsFor(a, settings.keymap)[0] ?? "");
      for (const group of ["General", "Objects", "Shape editing"] as const) {
        h(group);
        for (const a of ACTIONS.filter((x) => x.group === group)) {
          const cur = keyOf(a);
          const changed = a.id in settings.keys;
          const clash = cur ? ACTIONS.find((o) => o !== a && (o.ctx === a.ctx || o.ctx === "always" || a.ctx === "always") && keyOf(o) === cur) : undefined;
          const camClash = cur && settings.keymap === "shredsauce" && a.ctx !== "always" && Object.values(settings.camKeys).includes(cur) ? "a camera key" : "";
          const tools = document.createElement("span");
          if (changed) tools.append(mini("↺", "Back to the built-in key", () => { delete settings.keys[a.id]; save(); draw(); }));
          if (cur) tools.append(mini("×", "No key for this", () => { settings.keys[a.id] = ""; save(); draw(); }));
          row(a.label, keyButton(cur, changed, (c) => { settings.keys[a.id] = c; save(); }), tools,
            clash ? `Same key as "${clash.label}"` : camClash ? `Same key as ${camClash} (this shortcut wins)` : undefined);
        }
      }
    } else if (settingsTab === "interface") {
      h("Look");
      select("Interface size", [["1", "100%"], ["1.15", "115%"], ["1.3", "130%"], ["1.5", "150%"]], () => String(settings.uiScale || 1), (v) => { settings.uiScale = parseFloat(v); });
      check("Outline objects under the mouse", () => settings.hoverOutline, (v) => { settings.hoverOutline = v; });
      check("Buttons under the viewport (action bar)", () => settings.showActionBar, (v) => { settings.showActionBar = v; }, "Everything on it is also in the right-click menu.");
      check("Mouse hints in the status bar", () => settings.showMouseHint, (v) => { settings.showMouseHint = v; });
      h("Moving things");
      select("Arrows follow", [["local", "The object's own axes (like the game)"], ["global", "World axes"]], () => settings.orientation, (v) => { settings.orientation = v as "local" | "global"; });
    } else {
      h("Snapping steps");
      number("Move step", 0.01, 0.001, () => settings.snap.move, (v) => { settings.snap.move = v; });
      number("Rotate step (degrees)", 1, 0.1, () => settings.snap.rotate, (v) => { settings.snap.rotate = v; });
      number("Scale step", 0.01, 0.001, () => settings.snap.scale, (v) => { settings.snap.scale = v; });
      h("Edit shape");
      number("Precision (how far blocks may stick out at sharp corners)", 0.01, 0.005, () => settings.precision, (v) => { settings.precision = v; });
      select("Start by clicking", [["face", "Faces"], ["edge", "Edges"]], () => settings.selMode, (v) => { settings.selMode = v as "edge" | "face"; });
      h("Testing");
      select("Test button starts", [["start", "From the start"], ["here", "From here (middle of the view)"], ["feature", "Before the selected feature"]], () => settings.testFrom, (v) => { settings.testFrom = v as "start" | "here" | "feature"; syncTestButton(); });
      number("Run-up before a feature", 1, 1, () => settings.runUp, (v) => { settings.runUp = v; });
    }
    const foot = document.createElement("footer");
    const resetKeys = mini("Reset shortcuts", "Back to the built-in keys (camera keys too)", () => {
      if (!confirm("Put every shortcut and camera key back to the built-in ones?")) return;
      settings.keys = {}; settings.camKeys = { ...DEFAULT_SETTINGS().camKeys }; save(); draw();
    });
    const resetAll = mini("Reset all settings", "Everything on every tab back to how it started", () => {
      if (!confirm("Put all settings back to how they started? (Your levels and saved parts aren't touched.)")) return;
      Object.assign(settings, DEFAULT_SETTINGS()); save(); ($("keymap") as HTMLSelectElement).value = settings.keymap; draw();
    });
    const left = document.createElement("span"); left.append(resetKeys, resetAll);
    foot.append(left, Object.assign(document.createElement("span"), { className: "muted", textContent: "Changes save straight away." }));
    box.append(head, tabs, body, foot);
  };
  draw();
  document.body.append(ov);
}
$("btnSettings").onclick = openSettings;

// ---------- wire up ----------
$("btnOpen").onclick = doOpen;
$("btnSave").onclick = () => doSave(false);
$("btnSaveAs").onclick = () => doSave(true);
$("btnUndo").onclick = () => undo(false);
$("btnRedo").onclick = () => undo(true);
$("btnTest").onclick = () => doTest();
$("btnTestMenu").onclick = (e) => { const r = (e.currentTarget as HTMLElement).getBoundingClientRect(); testMenu(r.left, r.bottom + 4); };
syncTestButton();
window.addEventListener("beforeunload", (e) => { if (dirty) { e.preventDefault(); e.returnValue = ""; } });

applyInterfaceSettings();
syncToolbar();
renderKeys();
refreshActions();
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
  get edit() { return edit; },
  pivotDots: () => pivotPick?.map((v) => v.toArray()) ?? [],
  customPivot: () => customPivot?.toArray() ?? null,
  knobs: () => knobInfo.map((k) => ({ axis: k.axis, pos: k.pos.toArray(), n: k.n.toArray() })),
  unityEuler, saveAsPart,
  readBack: (b: Uint8Array) => readLevel(b),
  threePosOf: (u: [number, number, number]) => toThreePos(u).toArray(),
  testStart: (f: TestFrom) => { const r = testStart(f); return r && { pos: fromThreePos(r.pos), dir: r.dir.toArray() }; },
  insert: (objs: LevelObject[]) => { if (level) { history.push("Add", level.objects); insertObjects(objs); markDirty(); } },
  terrainHeight,
  validate: () => (level ? validateLevel(level) : []),
  enterEdit, exitEdit, mirrorSelection, subtractSelection, selectLinked, selectSameColor, setSelMode,
  actions: () => currentActions().filter((a) => a !== "-").map((a) => (a as Action).label),
  corners: (i: number) => (level ? view.corners(level, i).map((p) => fromThreePos(p)) : null),
};
