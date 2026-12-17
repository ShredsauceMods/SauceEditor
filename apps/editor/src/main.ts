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

// Axis guide shown while a transform is locked to an axis.
const axisLine = new THREE.Line(
  new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(-5000, 0, 0), new THREE.Vector3(5000, 0, 0)]),
  new THREE.LineBasicMaterial({ color: 0xffffff, depthTest: false, transparent: true }),
);
axisLine.renderOrder = 1000;
axisLine.visible = false;
scene.add(axisLine);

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
  renderer.render(scene, camera);
});

// ---------- state ----------
let level: Level | null = null;
let file: OpenedFile | null = null;
let savedPath: string | null = null;
let dirty = false;
const selected = new Set<number>();
const history = new History();
let armedPrefab: string | null = null;

function title(): string {
  const t = (file?.meta?.title as string | undefined) || file?.name?.replace(/\.(zip|bin)$/i, "") || "level";
  return t;
}

function markDirty(): void {
  dirty = true;
  refreshTop();
  scheduleLevelPanel();
}

// ---------- open / save ----------
async function openFile(f: OpenedFile): Promise<void> {
  try {
    const lvl = readLevel(f.bytes);
    level = lvl;
    file = f;
    savedPath = f.path;
    dirty = false;
    selected.clear();
    history.clear();
    $("dropHint").style.display = "none";
    status("Loading models…");
    if (terrain) { scene.remove(terrain); terrain.geometry.dispose(); }
    terrain = buildTerrain(lvl);
    scene.add(terrain);
    await view.rebuild(lvl);
    view.showSelection(lvl, selected);
    const start = lvl.objects.find((o) => o.prefab === "Objects/PlayerStartPosition");
    // Start above and behind the player start, looking downhill (+Z).
    const at = start ? toThreePos(start.position) : new THREE.Vector3(0, 400, -1000);
    rig.frame(at.clone().add(new THREE.Vector3(0, -10, 60)), 45);
    rig.orbitTo(1.12, Math.PI);
    refreshAll();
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

const safeName = (s: string) => s.replace(/[^\p{L}\p{N} ._-]+/gu, "").trim() || "level";

// Drag and drop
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

// ---------- selection ----------
function setSelection(indices: Iterable<number>, add = false): void {
  if (!add) selected.clear();
  for (const i of indices) selected.add(i);
  afterSelection();
}
function afterSelection(): void {
  if (level) view.showSelection(level, selected);
  renderProps();
  refreshTop();
}

let boxStart: THREE.Vector2 | null = null;
const boxEl = document.createElement("div");
boxEl.style.cssText = "position:fixed;border:1px dashed #ffb347;background:rgba(255,179,71,.08);pointer-events:none;display:none;z-index:5";
document.body.appendChild(boxEl);

canvas.addEventListener("pointerdown", (e) => {
  if (!level || e.button !== 0 || e.altKey || rig.busy) return;
  if (modal) { confirmModal(); return; }
  if (armedPrefab) { placeAt(e); return; }
  boxStart = new THREE.Vector2(e.clientX, e.clientY);
});
window.addEventListener("pointermove", (e) => {
  if (modal) { updateModal(e); return; }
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
  if (!dragged) {
    const hit = view.pick(rayFrom(e));
    if (!hit) { if (!e.shiftKey) setSelection([]); return; }
    if (e.shiftKey && selected.has(hit.index)) { selected.delete(hit.index); afterSelection(); }
    else setSelection([hit.index], e.shiftKey);
    return;
  }
  const x0 = Math.min(start.x, e.clientX), x1 = Math.max(start.x, e.clientX);
  const y0 = Math.min(start.y, e.clientY), y1 = Math.max(start.y, e.clientY);
  const inside: number[] = [];
  const camDir = new THREE.Vector3(); camera.getWorldDirection(camDir);
  level.objects.forEach((o, i) => {
    const p = toThreePos(o.position);
    if (p.clone().sub(camera.position).dot(camDir) <= 0) return; // behind the camera
    const s = toScreen(p);
    if (s.x >= x0 && s.x <= x1 && s.y >= y0 && s.y <= y1) inside.push(i);
  });
  setSelection(inside, e.shiftKey);
});

// ---------- placing objects ----------
function armPrefab(prefab: string | null): void {
  armedPrefab = prefab;
  document.querySelectorAll(".pitem").forEach((el) => el.classList.toggle("armed", (el as HTMLElement).dataset.prefab === prefab));
  canvas.style.cursor = prefab ? "crosshair" : "";
  status(prefab ? `Click to place ${displayName(prefab)}. Esc to stop.` : "Ready");
}

function placeAt(e: PointerEvent): void {
  if (!level || !armedPrefab || !terrain) return;
  const r = rayFrom(e);
  const hits = r.intersectObjects([terrain, ...view.group.children], false);
  if (!hits.length) return;
  const h = hits[0]!;
  const normal = h.face ? h.face.normal.clone().transformDirection(h.object.matrixWorld) : new THREE.Vector3(0, 1, 0);
  // Like the game: stand objects on the slope.
  const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), normal.y > 0.2 ? normal : new THREE.Vector3(0, 1, 0));
  const info = getManifest()?.prefabs[armedPrefab];
  const obj: LevelObject = {
    id: newObjectId(level),
    prefab: armedPrefab,
    position: fromThreePos(h.point),
    rotation: fromThreeQuat(q),
    scale: (info?.defaultScale ?? [1, 1, 1]) as Vec3,
    flag: 1,
    color: isConcrete(armedPrefab) ? [0.7294118, 0.7294118, 0.7294118] : null,
    concreteType: isConcrete(armedPrefab) ? 1 : 0,
    unknownByte: 0,
  };
  history.push(`Add ${displayName(armedPrefab)}`, level.objects);
  level.objects.unshift(obj); // the game keeps the newest object first
  shiftSelectionForInsert(1);
  setSelection([0]);
  view.rebuild(level).then(() => view.showSelection(level!, selected));
  markDirty();
}

function shiftSelectionForInsert(n: number): void {
  const moved = [...selected].map((i) => i + n);
  selected.clear();
  moved.forEach((i) => selected.add(i));
}

// ---------- duplicate / delete / undo ----------
function duplicateSelection(): void {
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
  view.rebuild(level).then(() => { afterSelection(); startModal("grab", true); });
  markDirty();
}

function deleteSelection(): void {
  if (!level || !selected.size) return;
  history.push(`Delete ${selected.size}`, level.objects);
  level.objects = level.objects.filter((_, i) => !selected.has(i));
  selected.clear();
  view.rebuild(level).then(afterSelection);
  markDirty();
}

function undo(redo = false): void {
  if (!level || modal) return;
  const s = redo ? history.redo(level.objects) : history.undo(level.objects);
  if (!s) return;
  level.objects = s.objects;
  for (const i of [...selected]) if (i >= level.objects.length) selected.delete(i);
  view.rebuild(level).then(afterSelection);
  markDirty();
  status(`${redo ? "Redid" : "Undid"}: ${s.label}`);
}

// ---------- G / R / S ----------
type ModalKind = "grab" | "rotate" | "scale";
interface Modal {
  kind: ModalKind;
  axis: number | null; // Unity axis 0/1/2
  typed: string;
  pivot: THREE.Vector3;
  pivotScreen: THREE.Vector2;
  startMouse: THREE.Vector2;
  mouse: THREE.Vector2;
  before: LevelObject[]; // full snapshot for undo
  originals: Map<number, LevelObject>;
  fromDuplicate: boolean;
}
let modal: Modal | null = null;
let lastMouse = new THREE.Vector2();
window.addEventListener("pointermove", (e) => lastMouse.set(e.clientX, e.clientY), { capture: true });

function startModal(kind: ModalKind, fromDuplicate = false): void {
  if (!level || !selected.size) return;
  const pivot = new THREE.Vector3();
  for (const i of selected) pivot.add(toThreePos(level.objects[i]!.position));
  pivot.multiplyScalar(1 / selected.size);
  const originals = new Map<number, LevelObject>();
  for (const i of selected) originals.set(i, clone([level.objects[i]!])[0]!);
  modal = {
    kind, axis: null, typed: "", pivot, pivotScreen: toScreen(pivot),
    startMouse: lastMouse.clone(), mouse: lastMouse.clone(),
    before: clone(level.objects), originals, fromDuplicate,
  };
  updateModal();
}

function updateModal(e?: PointerEvent): void {
  if (!modal || !level) return;
  if (e) modal.mouse.set(e.clientX, e.clientY);
  const m = modal;
  const snap = !!(e?.ctrlKey || keysDown.has("ControlLeft") || keysDown.has("ControlRight"));
  const typed = m.typed !== "" && m.typed !== "-" && m.typed !== "." ? parseFloat(m.typed) : null;

  let label = "";
  if (m.kind === "grab") {
    let delta = new THREE.Vector3();
    if (m.axis !== null) {
      const a = threeAxis(m.axis);
      let amount: number;
      if (typed !== null) amount = typed;
      else {
        const s = toScreen(m.pivot.clone().add(a)).sub(m.pivotScreen);
        const md = m.mouse.clone().sub(m.startMouse);
        amount = s.lengthSq() > 1e-6 ? md.dot(s) / s.lengthSq() : 0;
      }
      if (snap && typed === null) amount = Math.round(amount);
      delta = a.multiplyScalar(amount);
      label = `Move ${"XYZ"[m.axis]} ${fmt(amount)}`;
    } else {
      const dist = camera.position.distanceTo(m.pivot);
      const perPx = (2 * dist * Math.tan(THREE.MathUtils.degToRad(camera.fov / 2))) / canvas.clientHeight;
      const right = new THREE.Vector3().setFromMatrixColumn(camera.matrixWorld, 0);
      const up = new THREE.Vector3().setFromMatrixColumn(camera.matrixWorld, 1);
      const md = m.mouse.clone().sub(m.startMouse);
      delta.addScaledVector(right, md.x * perPx).addScaledVector(up, -md.y * perPx);
      if (typed !== null) delta = threeAxis(0).multiplyScalar(typed);
      if (snap) delta.set(Math.round(delta.x), Math.round(delta.y), Math.round(delta.z));
      const u = fromThreePos(delta);
      label = `Move ${fmt(u[0])}, ${fmt(u[1])}, ${fmt(u[2])}`;
    }
    for (const [i, o] of m.originals) {
      level.objects[i]!.position = fromThreePos(toThreePos(o.position).add(delta));
    }
  } else if (m.kind === "rotate") {
    const a0 = Math.atan2(m.startMouse.y - m.pivotScreen.y, m.startMouse.x - m.pivotScreen.x);
    const a1 = Math.atan2(m.mouse.y - m.pivotScreen.y, m.mouse.x - m.pivotScreen.x);
    let deg = typed !== null ? typed : THREE.MathUtils.radToDeg(a0 - a1);
    if (snap && typed === null) deg = Math.round(deg / 15) * 15;
    const axis = m.axis !== null ? threeAxis(m.axis) : camera.getWorldDirection(new THREE.Vector3()).negate();
    // The X mirror reverses the sense of rotation; flip it so typed degrees match the game.
    const sign = m.axis !== null ? -1 : 1;
    const rq = new THREE.Quaternion().setFromAxisAngle(axis, THREE.MathUtils.degToRad(deg) * sign);
    for (const [i, o] of m.originals) {
      const p = toThreePos(o.position).sub(m.pivot).applyQuaternion(rq).add(m.pivot);
      const q = rq.clone().multiply(toThreeQuat(o.rotation));
      level.objects[i]!.position = fromThreePos(p);
      level.objects[i]!.rotation = fromThreeQuat(q);
    }
    label = `Rotate ${m.axis !== null ? "XYZ"[m.axis] + " " : ""}${fmt(deg)}°`;
  } else {
    const d0 = m.startMouse.distanceTo(m.pivotScreen), d1 = m.mouse.distanceTo(m.pivotScreen);
    let f = typed !== null ? typed : d0 > 1 ? d1 / d0 : 1;
    if (snap && typed === null) f = Math.max(0.1, Math.round(f * 10) / 10);
    for (const [i, o] of m.originals) {
      const s: Vec3 = [...o.scale];
      if (m.axis !== null) s[m.axis] = o.scale[m.axis] * f;
      else { s[0] *= f; s[1] *= f; s[2] *= f; }
      level.objects[i]!.scale = s;
      if (m.originals.size > 1) {
        const off = toThreePos(o.position).sub(m.pivot);
        if (m.axis !== null) { const a = threeAxis(m.axis); off.addScaledVector(a, off.dot(a) * (f - 1)); }
        else off.multiplyScalar(f);
        level.objects[i]!.position = fromThreePos(off.add(m.pivot));
      }
    }
    label = `Scale ${m.axis !== null ? "local " + "XYZ"[m.axis] + " " : ""}×${fmt(f)}`;
  }

  if (m.axis !== null) {
    axisLine.visible = true;
    axisLine.position.copy(m.pivot);
    const dir = threeAxis(m.axis); dir.x = Math.abs(dir.x);
    axisLine.quaternion.setFromUnitVectors(new THREE.Vector3(1, 0, 0), dir);
    (axisLine.material as THREE.LineBasicMaterial).color.set(["#e5484d", "#46a758", "#3e7bfa"][m.axis]!);
  } else axisLine.visible = false;

  view.update(level, m.originals.keys());
  view.showSelection(level, selected);
  modeHint.style.display = "block";
  modeHint.textContent = `${label}${m.typed ? `   [${m.typed}]` : ""}   ·   X/Y/Z lock · type a value · Ctrl snap · Enter/click confirm · Esc/right-click cancel`;
}

function confirmModal(): void {
  if (!modal || !level) return;
  // A duplicate's undo entry was already recorded when the copies were made.
  if (!modal.fromDuplicate) history.push(({ grab: "Move", rotate: "Rotate", scale: "Scale" } as const)[modal.kind], modal.before);
  modal = null;
  axisLine.visible = false;
  modeHint.style.display = "none";
  markDirty();
  renderProps();
}

function cancelModal(): void {
  if (!modal || !level) return;
  for (const [i, o] of modal.originals) level.objects[i] = o;
  view.update(level, modal.originals.keys());
  view.showSelection(level, selected);
  const dup = modal.fromDuplicate;
  modal = null;
  axisLine.visible = false;
  modeHint.style.display = "none";
  if (dup) undo(); // cancelling right after Shift+D removes the copies
}
canvas.addEventListener("contextmenu", (e) => { if (modal) { e.preventDefault(); cancelModal(); } });
canvas.addEventListener("pointerdown", (e) => { if (modal && e.button === 2) { e.stopImmediatePropagation(); cancelModal(); } }, true);

const fmt = (v: number) => (Math.round(v * 1000) / 1000).toString();

// ---------- keyboard ----------
const keysDown = new Set<string>();
window.addEventListener("keyup", (e) => keysDown.delete(e.code));
window.addEventListener("keydown", (e) => {
  keysDown.add(e.code);
  const t = e.target as HTMLElement;
  if (t && (t.tagName === "INPUT" || t.tagName === "SELECT" || t.tagName === "TEXTAREA")) return;
  if (rig.busy) return;
  const ctrl = e.ctrlKey || e.metaKey;

  if (ctrl && e.code === "KeyO") { e.preventDefault(); doOpen(); return; }
  if (ctrl && e.code === "KeyS") { e.preventDefault(); doSave(e.shiftKey); return; }
  if (ctrl && e.code === "KeyT") { e.preventDefault(); doTest(); return; }
  if (ctrl && e.code === "KeyZ") { e.preventDefault(); undo(e.shiftKey); return; }
  if (ctrl && e.code === "KeyY") { e.preventDefault(); undo(true); return; }
  if (!level) return;

  if (modal) {
    e.preventDefault();
    if (e.code === "Escape") cancelModal();
    else if (e.code === "Enter" || e.code === "NumpadEnter" || e.code === "Space") confirmModal();
    else if (e.code === "KeyX" || e.code === "KeyY" || e.code === "KeyZ") {
      const a = { KeyX: 0, KeyY: 1, KeyZ: 2 }[e.code]!;
      modal.axis = modal.axis === a ? null : a;
      updateModal();
    } else if (e.code === "KeyG" || e.code === "KeyR" || e.code === "KeyS") {
      modal.kind = ({ KeyG: "grab", KeyR: "rotate", KeyS: "scale" } as const)[e.code];
      updateModal();
    } else if (e.code === "Backspace") { modal.typed = modal.typed.slice(0, -1); updateModal(); }
    else if (/^[0-9]$/.test(e.key) || e.key === "." || (e.key === "-" && modal.typed === "")) { modal.typed += e.key; updateModal(); }
    else if (e.key === "-") { modal.typed = modal.typed.startsWith("-") ? modal.typed.slice(1) : "-" + modal.typed; updateModal(); }
    return;
  }

  if (e.code === "Escape") { if (armedPrefab) armPrefab(null); else setSelection([]); return; }
  if (e.code === "KeyG" && !ctrl) return startModal("grab");
  if (e.code === "KeyR" && !ctrl) return startModal("rotate");
  if (e.code === "KeyS" && !ctrl) return startModal("scale");
  if (e.code === "KeyD" && e.shiftKey) { e.preventDefault(); return duplicateSelection(); }
  if (e.code === "Delete" || (e.code === "KeyX" && !ctrl)) return deleteSelection();
  if (e.code === "KeyA" && e.altKey) { e.preventDefault(); return setSelection([]); }
  if (e.code === "KeyA" && !ctrl) { return setSelection(level.objects.map((_, i) => i)); }
  if (e.code === "KeyF" || e.code === "NumpadDecimal") return frameSelection();
  if (e.code === "Numpad1") return rig.view(ctrl ? "back" : "front");
  if (e.code === "Numpad3") return rig.view(ctrl ? "left" : "right");
  if (e.code === "Numpad7") return rig.view(ctrl ? "bottom" : "top");
});

function frameSelection(): void {
  if (!level) return;
  const idx = selected.size ? [...selected] : level.objects.map((_, i) => i);
  const box = new THREE.Box3();
  for (const i of idx.slice(0, 5000)) for (const c of view.corners(level, i)) box.expandByPoint(c);
  if (box.isEmpty()) return;
  const sphere = box.getBoundingSphere(new THREE.Sphere());
  rig.frame(sphere.center, sphere.radius);
}

// ---------- properties panel ----------
function numInput(value: number, cls: string, onChange: (v: number) => void, step = "any"): HTMLInputElement {
  const el = document.createElement("input");
  el.type = "number"; el.step = step; el.className = cls;
  el.value = String(Math.round(value * 1000) / 1000);
  el.addEventListener("change", () => { const v = parseFloat(el.value); if (Number.isFinite(v)) onChange(v); });
  return el;
}
function row(label: string, ...inputs: HTMLElement[]): HTMLDivElement {
  const r = document.createElement("div");
  r.className = inputs.length === 1 ? "row two" : "row";
  const l = document.createElement("label"); l.textContent = label;
  r.append(l, ...inputs);
  return r;
}
function editSelected(label: string, fn: (o: LevelObject) => void): void {
  if (!level) return;
  history.push(label, level.objects);
  for (const i of selected) fn(level.objects[i]!);
  view.update(level, selected);
  view.showSelection(level, selected);
  markDirty();
  renderProps();
}
const toHex = (c: [number, number, number]) => "#" + c.map((v) => Math.round(Math.max(0, Math.min(1, v)) * 255).toString(16).padStart(2, "0")).join("");
const fromHex = (h: string): [number, number, number] => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16) / 255) as [number, number, number];

function renderProps(): void {
  const body = $("propsBody");
  body.textContent = "";
  body.classList.toggle("muted", !selected.size);
  if (!level || !selected.size) { body.textContent = "Nothing selected"; return; }
  const idx = [...selected];
  const first = level.objects[idx[0]!]!;

  const name = document.createElement("div");
  name.className = "pname";
  name.textContent = idx.length === 1 ? displayName(first.prefab) : `${idx.length} objects`;
  body.append(name);

  if (idx.length === 1) {
    const o = first;
    const id = document.createElement("div"); id.className = "muted"; id.textContent = `${o.prefab} · id ${o.id}`;
    body.append(id);
    if (view.isPlaceholder(o.prefab)) {
      const w = document.createElement("div"); w.className = "warn"; w.textContent = "No model for this object yet: shown as a box.";
      body.append(w);
    }
    const axes = ["ax-x", "ax-y", "ax-z"];
    body.append(row("Position", ...[0, 1, 2].map((k) => numInput(o.position[k]!, axes[k]!, (v) => editSelected("Move", (x) => { x.position[k] = v; })))));
    const eul = unityEuler(o.rotation);
    body.append(row("Rotation", ...[0, 1, 2].map((k) => numInput(eul[k]!, axes[k]!, (v) => editSelected("Rotate", (x) => {
      const e2 = unityEuler(x.rotation); e2[k] = v; x.rotation = unityQuatFromEuler(e2);
    })))));
    body.append(row("Scale", ...[0, 1, 2].map((k) => numInput(o.scale[k]!, axes[k]!, (v) => editSelected("Scale", (x) => { x.scale[k] = v; })))));
  }

  // Color (any selection)
  const colorIn = document.createElement("input");
  colorIn.type = "color";
  colorIn.value = first.color ? toHex(first.color) : "#ffffff";
  colorIn.addEventListener("change", () => editSelected("Color", (x) => { x.color = fromHex(colorIn.value); }));
  const tint = document.createElement("select");
  tint.innerHTML = `<option value="on">Tinted</option><option value="off">No tint</option>`;
  tint.value = first.color ? "on" : "off";
  tint.addEventListener("change", () => editSelected("Color", (x) => { x.color = tint.value === "on" ? (x.color ?? [1, 1, 1]) : null; }));
  body.append(row("Color", colorIn), row("", tint));

  if (idx.every((i) => isConcrete(level!.objects[i]!.prefab))) {
    const sel = document.createElement("select");
    for (const [v, n] of Object.entries(CONCRETE_TYPES)) if (v !== "0") sel.add(new Option(n, v));
    sel.value = String(first.concreteType || 1);
    sel.addEventListener("change", () => editSelected("Concrete type", (x) => { x.concreteType = Number(sel.value); }));
    body.append(row("Type", sel));
  }

  const btns = document.createElement("div");
  btns.style.cssText = "display:flex;gap:6px;margin-top:8px";
  const dup = document.createElement("button"); dup.textContent = "Duplicate"; dup.onclick = duplicateSelection;
  const del = document.createElement("button"); del.textContent = "Delete"; del.onclick = deleteSelection;
  btns.append(dup, del);
  body.append(btns);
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
  const add = (html: string, cls = "") => { const d = document.createElement("div"); d.innerHTML = html; if (cls) d.className = cls; body.append(d); return d; };
  add(`<b>${escapeHtml(title())}</b>`);
  add(`${level.objects.length.toLocaleString()} objects · ${(bytes / 1048576).toFixed(2)} MB`);
  add(`Terrain ${level.heightmap.width}×${level.heightmap.height}, ${level.paint.layerIds.length} paint layer(s)`, "muted");
  add(errs ? `${errs} problem(s): ${escapeHtml(issues.find((i) => i.severity === "error")!.message)}` : `${issues.length} note(s), no problems`, errs ? "warn" : "muted");
  if (missing.size) add(`Shown as boxes (no model yet): ${[...missing].map((p) => escapeHtml(displayName(p))).join(", ")}`, "muted");
  add(isTauri ? "Test in game: pick your test-slot level in the Shredsauce extension, click Test, then open that level in Shredsauce." : "Test in game needs the desktop app.", "muted");
}
const escapeHtml = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

function refreshTop(): void {
  $("fileName").textContent = level ? `${title()}${dirty ? " •" : ""}` : "";
  $("stats").textContent = level ? `${selected.size ? `${selected.size} selected · ` : ""}${level.objects.length.toLocaleString()} objects` : "";
  ($("btnSave") as HTMLButtonElement).disabled = !level;
  ($("btnSaveAs") as HTMLButtonElement).disabled = !level;
  ($("btnTest") as HTMLButtonElement).disabled = !level;
  ($("btnUndo") as HTMLButtonElement).disabled = !history.canUndo;
  ($("btnRedo") as HTMLButtonElement).disabled = !history.canRedo;
  document.title = level ? `${title()}${dirty ? " •" : ""} – Sauce Editor` : "Sauce Editor";
}
function refreshAll(): void { refreshTop(); renderProps(); renderLevelPanel(); }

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

buildPalette();
refreshAll();

// Test hooks (used by automated checks; harmless in normal use).
(window as unknown as { sauce: unknown }).sauce = {
  openBytes: (name: string, bytes: Uint8Array) => fromBytes(name, null, bytes).then(openFile),
  get level() { return level; },
  get selected() { return [...selected]; },
  select: (i: number[]) => setSelection(i),
  startModal, confirmModal, cancelModal, duplicateSelection, deleteSelection, undo,
  write: () => (level ? writeLevel(level) : null),
  debug: () => ({
    terrain: terrain ? { box: terrain.geometry.boundingBox, visible: terrain.visible, normalMidY: (terrain.geometry.getAttribute("normal") as THREE.BufferAttribute).getY(33000) } : null,
    camera: camera.position.toArray(), target: rig.target.toArray(),
    children: scene.children.map((c) => c.name || c.type),
  }),
  view: (v: "front" | "top") => rig.view(v),
};
