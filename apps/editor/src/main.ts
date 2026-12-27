import * as THREE from "three";
import {
  readLevel, writeLevel, validateLevel, newObjectId, CONCRETE_TYPES,
  type Level, type LevelObject, type Vec3,
} from "@sauce/format";
import { CameraRig } from "./camera";
import { buildTerrain, layerColor, shadeTerrain } from "./terrain";
import { LevelView } from "./levelView";
import { loadManifest, getManifest, displayName, iconUrl, isConcrete } from "./models";
import { toThreePos, fromThreePos, toThreeQuat, fromThreeQuat, unityEuler, unityQuatFromEuler, threeAxis } from "./coords";
import { History, clone, type TerrainSnap } from "./history";
import { heightBrush, paintBrush, slopeTerrain, refreshTerrainMesh, type BrushShape, type HeightMode } from "./terrainTools";
import { openDialog, saveBytes, sendToTestSlot, fromBytes, isTauri, type OpenedFile } from "./io";
import { settings, type Shade, saveSettings, DEFAULT_SETTINGS, type Tool } from "./settings";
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
import { ViewWidget, dragView } from "./viewWidget";
import { EditSession, type EditCtx } from "./editMode";
import { EditMesh } from "./geom/editMesh";
import { objectBox, boxToObject, buildEditMesh, commitMesh, boxesTouch, boxCorners8, objectStyleKey, type Commit, type CommitCtx } from "./geom/shapeIO";
import { ShapeMemory } from "./geom/shapeMemory";
import { convexHull, clipPoints } from "./geom/hull";
import type { BoxOut } from "./geom/decompose";
import { generate, profile, GEN_DEFAULTS, type GenKind, type GenParams } from "./geom/generators";
import { icon, type IconName } from "./icons";
import { renderActionBar, openMenu, openMenuFor, openPopover, closeMenu, closePopover, type Action, type Items } from "./ui";
import { layout, saveLayout, setFull, type PropsTab } from "./layout";
import { button, buttonRow, checkbox, dropdown, isDraggingNumber, line, note, numberField, section, stack, type NumberOptions } from "./fields";
import { openFind, type Findable } from "./find";
import { recall, remember, type Saved } from "./recover";
import { FEATURES } from "./features";
import { fetchLevel, levelId, levelPage } from "./levelLink";
import { openHelperSetup } from "./helper";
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
/** "1 part", "2 parts" */
const count = (n: number, what: string) => `${n.toLocaleString()} ${what}${n === 1 ? "" : "s"}`;
const LAYOUTS: [string, string][] = [["shredsauce", "Shredsauce"], ["blender", "Blender"], ["unity", "Unity"]];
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
const sky1 = new THREE.HemisphereLight(0xdfefff, 0x5b5f68, 1.1);
scene.add(sky1);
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
const widget = new ViewWidget($("viewWidget"), (dir) => rig.viewFromDir(dir), (dx, dy) => rig.orbitBy(dx, dy));
dragView($("viewZoom"), (dx, dy) => rig.zoomBy(dx, dy));
dragView($("viewPan"), (dx, dy) => rig.panBy(dx, dy));

let edit: EditSession | null = null; // (up here because resize() runs right away)
function resize(): void {
  const w = viewportEl.clientWidth, h = viewportEl.clientHeight;
  renderer.setSize(w, h, false);
  camera.aspect = w / Math.max(1, h);
  camera.updateProjectionMatrix();
  edit?.resize(w, h);
  renderer.render(scene, camera); // resizing clears the picture, so draw it again before it shows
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

const activeIndex = () => { let a = -1; for (const i of selected) a = i; return a; };
const title = () => (file?.meta?.title as string | undefined) || file?.name?.replace(/\.(zip|bin)$/i, "") || "level";

function markDirty(): void { dirty = true; keepCopySoon(); regroupSoon(); refreshTop(); if (layout.tab === "level") scheduleProps(); }

// ---------- shapes made of many boxes, handled as one piece ----------
let regroupPending = 0;
function regroupSoon(): void { cancelAnimationFrame(regroupPending); regroupPending = requestAnimationFrame(regroup); }
/** Finds which boxes belong together as a shape. Runs after every change; only looks closely at boxes that are new or moved. */
function regroup(): void {
  if (!level || edit || modal || gizmo.dragging || isDraggingNumber()) return;
  const lv = level;
  const changed = view.solids.refresh(lv, (o, i) => {
    const lb = isBox(o.prefab) ? view.localBox(o.prefab) : null;
    return lb ? { index: i, obj: o, box: objectBox(o, lb) } : null;
  }, (srcs) => shapes.recall(srcs), view.solidMaterial);
  if (!changed) return;
  view.update(lv, lv.objects.keys());
  // a shape is selected whole
  for (const i of [...selected]) for (const m of view.solids.members(lv, i) ?? []) selected.add(m);
  afterSelection();
}
/** The selected objects as units: single objects, and shapes with all their boxes. */
function units(of: Iterable<number> = selected): number[][] {
  const done = new Set<number>(), out: number[][] = [];
  for (const i of of) {
    if (done.has(i)) continue;
    const u = view.solids.members(level!, i) ?? [i];
    for (const m of u) done.add(m);
    out.push(u);
  }
  return out;
}
const isShape = (unit: number[]) => unit.length > 1;
/** The middle of a shape, or an object's own position. */
function unitCenter(unit: number[]): THREE.Vector3 {
  const pts = isShape(unit) ? view.solids.points(level!, unit[0]!) : null;
  return pts ? new THREE.Box3().setFromPoints(pts).getCenter(new THREE.Vector3()) : toThreePos(level!.objects[unit[0]!]!.position);
}
function selectionCenter(): THREE.Vector3 {
  const all = units(), c = new THREE.Vector3();
  for (const u of all) c.add(unitCenter(u));
  return c.multiplyScalar(1 / all.length);
}

// ---------- keep the open level through a reload ----------
let copyTimer = 0;
function keepCopy(): void {
  clearTimeout(copyTimer); copyTimer = 0;
  if (level && file) void remember({ file: { ...file, bytes: writeLevel(level) }, dirty, savedPath, camera: rig.pose, at: Date.now() });
}
function keepCopySoon(): void { clearTimeout(copyTimer); copyTimer = window.setTimeout(keepCopy, 1500); }
document.addEventListener("visibilitychange", () => { if (document.hidden) keepCopy(); });
async function putBack(s: Saved): Promise<void> {
  await openFile(s.file);
  if (!level) return;
  dirty = s.dirty; savedPath = s.savedPath; rig.pose = s.camera;
  refreshTop(); keepCopy();
  status(`Back to ${title()}`);
}
/** After a reload, the level comes straight back. In a new tab, the start screen offers it. */
async function offerLast(): Promise<void> {
  const last = await recall();
  if (!last || level) return;
  if (last.sameTab) { await putBack(last.saved); return; }
  const name = (last.saved.file.meta?.title as string | undefined) || last.saved.file.name.replace(/\.(zip|bin)$/i, "");
  const b = button(`Continue with ${name}${last.saved.dirty ? " (unsaved changes)" : ""}`, () => void putBack(last.saved));
  b.className = "wide";
  $("btnBrowse").after(b);
}

// ---------- open / save / test ----------
async function openFile(f: OpenedFile): Promise<void> {
  try {
    const lvl = readLevel(f.bytes);
    level = lvl; file = f; savedPath = f.path; dirty = false;
    selected.clear(); history.clear(); view.hidden.clear(); view.locked.clear();
    $("welcome").hidden = true;
    status("Loading models…");
    if (terrain) { scene.remove(terrain); terrain.geometry.dispose(); }
    terrain = buildTerrain(lvl);
    scene.add(terrain);
    applyShade();
    await view.rebuild(lvl);
    regroup();
    document.body.classList.remove("empty");
    const start = lvl.objects.find((o) => o.prefab === "Objects/PlayerStartPosition");
    const at = start ? toThreePos(start.position) : new THREE.Vector3(0, 400, -1000);
    rig.frame(at.clone().add(new THREE.Vector3(0, -10, 60)), 45);
    rig.orbitTo(1.12, Math.PI);
    afterSelection();
    renderProps(); renderTerrainBar();
    status(`Opened ${f.name}: ${count(lvl.objects.length, "object")}`);
    keepCopySoon();
  } catch (e) {
    toast(`Couldn't open ${f.name}: ${(e as Error).message}`, 6000);
    status("Open failed");
  }
}

const okToDiscard = () => !dirty || confirm("Discard unsaved changes?");
async function doOpen(): Promise<void> {
  if (!okToDiscard()) return;
  const f = await openDialog();
  if (f) await openFile(f);
}
/** Runs a link form: on the start screen and in the Open from link dialog. */
function linkForm(form: HTMLFormElement, onOpen: () => void = () => {}): void {
  const input = form.querySelector<HTMLInputElement>("input")!, go = form.querySelector<HTMLButtonElement>("button[type=submit]")!, error = form.querySelector<HTMLElement>(".warn")!;
  const fail = (msg: string) => { error.textContent = msg; error.hidden = !msg; };
  input.oninput = () => fail("");
  form.onsubmit = async (e) => {
    e.preventDefault();
    if (go.disabled) return;
    const id = levelId(input.value);
    if (!id) { fail("Paste a link like shredsauce.com/level/S7zAss/rock-a-rail"); return; }
    if (!okToDiscard()) return;
    fail(""); go.disabled = true; go.innerHTML = `<span class="spin">${icon("spinner")}</span>`; status("Downloading level…");
    try {
      const f = await fetchLevel(id);
      if (!form.isConnected) return; // closed while it was downloading
      await openFile(f);
      input.value = ""; onOpen();
    } catch (err) { fail((err as Error).message); status("Ready"); } finally { go.disabled = false; go.textContent = "Open"; }
  };
}
function openLinkDialog(): void {
  const box = document.createElement("div"); box.className = "dialog small";
  box.innerHTML = `<form class="card"><h2>Open from link</h2><div class="field"><input placeholder="Paste a shredsauce.com level link" aria-label="Level link" spellcheck="false" autocomplete="off"><button class="accent" type="submit">Open</button></div><p class="warn" hidden></p></form>`;
  const close = showDialog(box);
  linkForm(box.querySelector("form")!, close);
  box.querySelector("input")!.focus();
}
/** Shows a dialog over the editor. Escape or a click outside closes it. */
function showDialog(box: HTMLElement, onClose: () => void = () => {}, canClose: () => boolean = () => true): () => void {
  const scrim = document.createElement("div"); scrim.className = "scrim"; scrim.append(box);
  box.setAttribute("role", "dialog");
  const close = () => { if (!scrim.isConnected) return; scrim.remove(); window.removeEventListener("keydown", onKey, true); onClose(); };
  const onKey = (e: KeyboardEvent) => { if (e.key === "Escape" && canClose()) { e.stopImmediatePropagation(); close(); } };
  scrim.addEventListener("pointerdown", (e) => { if (e.target === scrim) close(); });
  window.addEventListener("keydown", onKey, true);
  document.body.append(scrim);
  return close;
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
    if (p || !isTauri) { dirty = false; keepCopySoon(); refreshTop(); toast(p ? `Saved ${p}` : `Downloaded ${name}`); }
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
  if (from === "feature" && !selected.size) { toast("Select a feature first."); return; }
  const errors = validateLevel(level).filter((i) => i.severity === "error");
  if (errors.length && !confirm(`${count(errors.length, "problem")} in this level: ${errors[0]!.message}. Test anyway?`)) return;
  let send: Level = level;
  const st = testStart(from);
  if (st) {
    const si = level.objects.findIndex((o) => o.prefab === "Objects/PlayerStartPosition");
    if (si < 0) { toast("This level has no start position. Starting from its default."); }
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
  const where = from === "here" ? " Starts from your view." : from === "feature" ? ` Starts ${settings.runUp} before the selected feature.` : "";
  if (!r.ok && r.help) { testHelp(r.help); return; }
  const said = r.ok ? r.message + where : r.message;
  toast(said, 7000);
  status(said);
}
/** What to do when Test in game can't work yet (in a browser). */
function testHelp(missing: "install" | "slot"): void {
  const box = document.createElement("div"); box.className = "dialog small card";
  if (missing === "install") {
    box.innerHTML = `<h2>Set up Test in game</h2>
      <p>Testing uses a small extension for Chrome, Edge or Brave.</p>
      <ol><li><a href="./SauceEditor-extension.zip" download>Download the extension</a> and unzip it.</li>
      <li>Open <b>chrome://extensions</b> and turn on <b>Developer mode</b>.</li>
      <li>Click <b>Load unpacked</b> and pick the unzipped folder.</li>
      <li>${dirty ? "Save your level, then reload" : "Reload"} this page.</li></ol>`;
  } else {
    box.innerHTML = `<h2>Choose a test level</h2><p>Pick one of your levels to test in. A throwaway one is best. Only you see the test version.</p>`;
  }
  const row = document.createElement("div"); row.className = "btnrow";
  const close = showDialog(box);
  if (missing === "slot") { const go = button("Choose a level", () => { void openHelperSetup(); close(); }); go.className = "accent"; row.append(go); }
  row.append(button("Close", close));
  box.append(row);
}
function testMenu(button: HTMLElement): void {
  const from = (f: TestFrom, label: string, keys = ""): Action => ({ label, keys, on: settings.testFrom === f, run: () => { settings.testFrom = f; saveSettings(); syncTestButton(); doTest(f); } });
  openMenuFor(button, [from("start", "From the start", "Ctrl+T"), from("here", "From here", "Ctrl+Shift+T"), from("feature", "Before the selected feature")]);
}
function syncTestButton(): void {
  $("btnTest").innerHTML = icon("play", 12);
  $("btnTest").append(TEST_LABEL[settings.testFrom]);
}

viewportEl.addEventListener("dragover", (e) => { e.preventDefault(); $("dropHint").hidden = false; });
viewportEl.addEventListener("dragleave", (e) => { if (!viewportEl.contains(e.relatedTarget as Node | null)) $("dropHint").hidden = true; });
viewportEl.addEventListener("drop", async (e) => {
  e.preventDefault();
  $("dropHint").hidden = true;
  const f = e.dataTransfer?.files?.[0];
  if (!f || !okToDiscard()) return;
  try { await openFile(await fromBytes(f.name, null, new Uint8Array(await f.arrayBuffer()))); } catch (err) { toast((err as Error).message, 6000); }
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
  if (level) for (const unit of units([...indices].filter((i) => level!.objects[i]))) {
    const off = mode === "remove" || (mode === "toggle" && selected.has(unit[0]!));
    for (const i of unit) { selected.delete(i); if (!off) selected.add(i); }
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

// Shape editing: Alt+drag orbits as always, but Alt+click without moving picks the whole edge loop.
let altClick: PointerEvent | null = null;
canvas.addEventListener("pointerdown", (e) => { altClick = e.altKey && e.button === 0 && edit?.selMode === "edge" && edit.tool === "select" && !edit.modal ? e : null; });
window.addEventListener("pointerup", (e) => {
  const down = altClick;
  altClick = null;
  if (down && edit && Math.hypot(e.clientX - down.clientX, e.clientY - down.clientY) < 4) edit.pointerDown(down);
});

let boxStart: THREE.Vector2 | null = null;
const boxEl = document.createElement("div");
boxEl.style.cssText = "position:fixed;border:1px dashed #ffb347;background:rgba(255,179,71,.08);pointer-events:none;display:none;z-index:5";
document.body.appendChild(boxEl);

canvas.addEventListener("pointerdown", (e) => {
  if (!level || e.button !== 0 || rig.busy) return;
  if (e.altKey) return; // Alt+left orbits
  if (modal) { confirmModal(); return; }
  if (gizmo.busy) return;
  if (edit) { edit.pointerDown(e); return; }
  if (armedPrefab) { placeAt(e); return; }
  boxStart = new THREE.Vector2(e.clientX, e.clientY);
});
window.addEventListener("pointermove", (e) => {
  if (modal) { updateModal(e); return; }
  if (edit) { if (e.target === canvas || edit.modal) edit.pointerMove(e); return; }
  if (!boxStart) { if (e.target === canvas && !terrainMode) scheduleHover(e); else setHover(null); return; }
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
  if (prefab) leaveTerrain();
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
    data: null,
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
  /** For boxes of a shape: the shape's middle, which they turn around together. */
  own: Map<number, THREE.Vector3>;
  shapes: { unit: number[]; cells: THREE.Vector3[][] }[];
  factor: THREE.Vector3 | null; // the last scale applied
}
const snapper = new PointSnapper();

function beginXform(): Xform | null {
  if (!level || !selected.size) return null;
  const originals = new Map<number, LevelObject>();
  for (const i of selected) originals.set(i, clone([level.objects[i]!])[0]!);
  const pivot = selectionCenter();
  const own = new Map<number, THREE.Vector3>(), whole = units().filter(isShape);
  for (const u of whole) { const c = unitCenter(u); for (const i of u) own.set(i, c); }
  if (settings.pivot === "point" && customPivot) pivot.copy(customPivot);
  const a = activeIndex();
  const basis = a >= 0 ? toThreeQuat(level.objects[a]!.rotation).normalize() : new THREE.Quaternion();
  const snapPts: THREE.Vector3[] = [];
  let minY = Infinity;
  const all = units().map((u) => u[0]!);
  for (const i of all) {
    const c = view.points(level, i);
    for (const p of c) minY = Math.min(minY, p.y);
    if (all.length <= 40) snapPointsOfBox(c, snapPts);
  }
  if (all.length > 40) { // big selection: just its overall box
    const box = new THREE.Box3();
    for (const i of all) for (const p of view.points(level, i)) box.expandByPoint(p);
    const c: THREE.Vector3[] = [];
    for (const x of [box.min.x, box.max.x]) for (const y of [box.min.y, box.max.y]) for (const z of [box.min.z, box.max.z]) c.push(new THREE.Vector3(x, y, z));
    snapPointsOfBox(c, snapPts);
  }
  // Snap targets: points of nearby visible objects that aren't being moved.
  const targets: THREE.Vector3[] = [];
  if (settings.snap.mode === "points") {
    const radius = 400;
    for (const [i] of units(level.objects.keys())) {
      if (selected.has(i!) || view.isHidden(level, i!)) continue;
      if (toThreePos(level.objects[i!]!.position).distanceTo(pivot) > radius) continue;
      snapPointsOfBox(view.points(level, i!), targets);
    }
  }
  snapper.setTargets(targets);
  return { before: clone(level.objects), originals, pivot, basis: basis.clone(), basis0: basis, snapPts, bottom: (isFinite(minY) ? minY : pivot.y) - pivot.y,
    own, shapes: whole.map((unit) => ({ unit, cells: view.solids.cells(level!, unit[0]!)! })), factor: null };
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
/** What object i turns or scales around, or null when that's its own position. */
const aroundOf = (x: Xform, i: number) => (pivotMoves(x) ? x.pivot : x.own.get(i) ?? null);

function applyTranslate(x: Xform, delta: THREE.Vector3): void {
  if (!level) return;
  for (const [i, o] of x.originals) level.objects[i]!.position = fromThreePos(toThreePos(o.position).add(delta));
}
function applyRotate(x: Xform, dq: THREE.Quaternion): void {
  if (!level) return;
  for (const [i, o] of x.originals) {
    const obj = level.objects[i]!;
    const c = aroundOf(x, i);
    if (c) obj.position = fromThreePos(toThreePos(o.position).sub(c).applyQuaternion(dq).add(c));
    obj.rotation = fromThreeQuat(dq.clone().multiply(toThreeQuat(o.rotation)));
  }
}
/** Scale by factors along the axes of `x.basis` (the active object's own axes). */
function applyScale(x: Xform, f: THREE.Vector3): void {
  if (!level) return;
  const inv = x.basis.clone().invert();
  x.factor = f.clone();
  for (const [i, o] of x.originals) {
    const obj = level.objects[i]!;
    obj.scale = [o.scale[0] * f.x, o.scale[1] * f.y, o.scale[2] * f.z];
    const c = aroundOf(x, i);
    if (c) {
      const off = toThreePos(o.position).sub(c).applyQuaternion(inv).multiply(f).applyQuaternion(x.basis);
      obj.position = fromThreePos(off.add(c));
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
/** Copies the selection n times, each moved (and turned, and scaled) like the last change. */
function repeatLast(n = 1, L = lastXform): void {
  if (!level || !selected.size) return;
  if (!L) { status("Duplicate something and move the copy first."); return; }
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
  status(`Added ${count(all.length, "object")}`);
}

function endXform(x: Xform, label: string, record = true): void {
  snapMarker.visible = false;
  rememberXform(x);
  if (record) history.push(label, x.before);
  reshapeStretched(x);
  markDirty();
  placeGizmo();
  renderProps();
}
/**
 * Stretching a shape in one direction can't be done by stretching its tilted boxes. So the real shape
 * is stretched, and new boxes are made for it.
 */
function reshapeStretched(x: Xform): void {
  const f = x.factor;
  if (!level || !f || !x.shapes.length || (Math.abs(f.x - f.y) < 1e-6 && Math.abs(f.y - f.z) < 1e-6)) return;
  const inv = x.basis.clone().invert(), keep = new Set([...selected].map((i) => level!.objects[i]!.id)), gone = new Set<number>();
  const added: LevelObject[] = [];
  for (const { unit, cells } of x.shapes) {
    const c = aroundOf(x, unit[0]!)!, first = x.originals.get(unit[0]!)!, mesh = new EditMesh();
    for (const pts of cells) mesh.addCell(pts.map((p) => p.clone().sub(c).applyQuaternion(inv).multiply(f).applyQuaternion(x.basis).add(c)), unit, { prefab: first.prefab, color: first.color, concreteType: first.concreteType });
    editStatics = staticsNear(mesh.verts, new Set(unit));
    added.push(...shapeObjects(commitMesh(mesh, unit, commitCtx())));
    for (const i of unit) gone.add(level.objects[i]!.id);
  }
  editStatics = [];
  level.objects = [...added, ...level.objects.filter((o) => !gone.has(o.id))];
  for (const o of added) keep.add(o.id);
  selected.clear();
  level.objects.forEach((o, i) => { if (keep.has(o.id)) selected.add(i); });
  view.rebuild(level).then(() => { regroup(); afterSelection(); });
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
  if (!level || !selected.size || modal || terrainMode) { gizmo.place(null, new THREE.Quaternion()); return; }
  const pivot = selectionCenter();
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
  hint(`${label}${m.typed ? `   [${m.typed}]` : ""}${snapNote}   X/Y/Z: axis · Number: exact value · Ctrl: snap · Enter: confirm · Esc: cancel`);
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
  status(`Pasted ${copies.length} in place`);
}

function undo(redo = false): void {
  if (!level || modal || gizmo.dragging) return;
  if (edit) {
    if (edit.modal) return;
    if (!edit.undo(redo)) status(redo ? "Nothing to redo in edit mode" : "Nothing to undo in edit mode");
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
function hideSelected(): void { if (level && selected.size) { const n = selected.size; setHidden(selectedIds(), true); status(`Hid ${n}. Alt+H shows all.`); } }
function unhideAll(): void { if (level) { setHidden([...view.hidden], false); status("Showing all"); } }
function isolate(): void {
  if (!level || !selected.size) return;
  setHidden(level.objects.filter((_, i) => !selected.has(i)).map((o) => o.id), true);
  status("Showing only the selection. Alt+H shows all.");
}
function lockSelected(): void { if (level && selected.size) { const n = selected.size; setLocked(selectedIds(), true); status(`Locked ${n}. Unlock in the Outliner.`); } }

const selectable = (i: number) => !!level && !view.isHidden(level, i) && !view.isLocked(level, i);
function selectAll(): void { if (level) setSelection(level.objects.map((_, i) => i).filter(selectable)); }
function invertSelection(): void { if (level) setSelection(level.objects.map((_, i) => i).filter((i) => selectable(i) && !selected.has(i))); }
function selectSimilar(): void {
  if (!level || !selected.size) return;
  const types = new Set([...selected].map((i) => level!.objects[i]!.prefab));
  setSelection(level.objects.map((_, i) => i).filter((i) => selectable(i) && types.has(level!.objects[i]!.prefab)));
  status(`Selected all ${[...types].map(displayName).join(", ")}`);
}

/** Rotation back to upright for each selected object, keeping its middle where it was. */
function resetRotation(): void {
  if (!level || !selected.size) return;
  history.push("Reset rotation", level.objects);
  for (const unit of units()) {
    const i = unit.at(-1)!, o = level.objects[i]!;
    if (isShape(unit)) { // turn it back as a whole, by as much as its main box is turned
      const c = unitCenter(unit), back = toThreeQuat(o.rotation).normalize().invert();
      for (const k of unit) {
        const b = level.objects[k]!;
        b.position = fromThreePos(toThreePos(b.position).sub(c).applyQuaternion(back).add(c));
        b.rotation = fromThreeQuat(back.clone().multiply(toThreeQuat(b.rotation)));
      }
      continue;
    }
    const before = view.center(level, i);
    o.rotation = [0, 0, 0, 1];
    view.update(level, [i]);
    const after = view.center(level, i);
    o.position = fromThreePos(toThreePos(o.position).add(before.sub(after)));
  }
  view.update(level, selected);
  afterSelection();
  markDirty();
  status(`Reset rotation of ${count(selected.size, "object")}`);
}

/** Drop each selected object straight down onto whatever is below it. */
function dropToGround(): void {
  if (!level || !selected.size) return;
  history.push("Drop to ground", level.objects);
  const rc = new THREE.Raycaster();
  const ex = new Set(selected);
  let moved = 0;
  for (const unit of units()) {
    const c = view.points(level, unit[0]!);
    if (!c.length) continue;
    const box = new THREE.Box3().setFromPoints(c);
    const center = box.getCenter(new THREE.Vector3());
    rc.set(new THREE.Vector3(center.x, box.min.y + 0.05, center.z), new THREE.Vector3(0, -1, 0));
    let best = Infinity;
    if (terrain) { const h = rc.intersectObject(terrain, false)[0]; if (h) best = h.distance; }
    const oh = view.pick(rc, level, { exclude: ex, includeLocked: true });
    if (oh) best = Math.min(best, oh.point.distanceTo(rc.ray.origin));
    if (!isFinite(best)) continue;
    for (const i of unit) {
      const p = toThreePos(level.objects[i]!.position);
      p.y -= best - 0.05;
      level.objects[i]!.position = fromThreePos(p);
    }
    moved++;
  }
  view.update(level, selected);
  afterSelection();
  markDirty();
  status(`Dropped ${moved} to the ground`);
}

/** Align selected objects' boxes along a game axis (0 X, 1 Y, 2 Z). */
function align(axis: number, where: "min" | "center" | "max"): void {
  if (!level || units().length < 2) return;
  history.push(`Align ${"XYZ"[axis]} ${where}`, level.objects);
  const info = units().map((unit) => {
    const pts = view.points(level!, unit[0]!).map((p) => fromThreePos(p)[axis]!);
    const lo = Math.min(...pts), hi = Math.max(...pts);
    return { unit, lo, hi, c: (lo + hi) / 2 };
  });
  const lo = Math.min(...info.map((d) => d.lo)), hi = Math.max(...info.map((d) => d.hi));
  for (const d of info) {
    const shift = where === "min" ? lo - d.lo : where === "max" ? hi - d.hi : (lo + hi) / 2 - d.c;
    for (const i of d.unit) level.objects[i]!.position[axis] += shift;
  }
  view.update(level, selected);
  afterSelection();
  markDirty();
}
function distribute(axis: number): void {
  if (!level || units().length < 3) return;
  history.push(`Distribute ${"XYZ"[axis]}`, level.objects);
  const info = units().map((unit) => {
    const pts = view.points(level!, unit[0]!).map((p) => fromThreePos(p)[axis]!);
    return { unit, c: (Math.min(...pts) + Math.max(...pts)) / 2 };
  }).sort((a, b) => a.c - b.c);
  const first = info[0]!.c, last = info[info.length - 1]!.c, step = (last - first) / (info.length - 1);
  info.forEach((d, k) => { for (const i of d.unit) level!.objects[i]!.position[axis] += first + step * k - d.c; });
  view.update(level, selected);
  afterSelection();
  markDirty();
}

function frameIndices(idx: number[]): void {
  if (!level || !idx.length) return;
  const box = new THREE.Box3();
  for (const [i] of units(idx).slice(0, 5000)) for (const c of view.points(level, i!)) box.expandByPoint(c);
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
function setShade(shade: Shade): void {
  if (shade !== "wire") plainShade = shade;
  settings.shade = shade; saveSettings();
  applyShade(); syncToolbar();
  if (level) afterSelection();
}
let plainShade: Shade = settings.shade === "wire" ? "game" : settings.shade;
function toggleWire(): void { setShade(settings.shade === "wire" ? plainShade : "wire"); }
/** Colors and lights for the chosen view style. */
function applyShade(): void {
  const game = settings.shade === "game", sky = game ? 0xa9c6e8 : 0x3d3d3d;
  (scene.background as THREE.Color).set(sky);
  const fog = scene.fog as THREE.Fog;
  fog.color.set(sky); fog.near = game ? 900 : 500; fog.far = game ? 3200 : 2600;
  sky1.color.set(game ? 0xdfefff : 0xffffff); sky1.groundColor.set(game ? 0x5b5f68 : 0x9c9c9c); sky1.intensity = game ? 1.1 : 2.1;
  sun.color.set(game ? 0xfff4e6 : 0xffffff); sun.intensity = game ? 2.6 : 1.5;
  view.setShade(settings.shade, settings.solidShapes && settings.shade !== "wire", level);
  if (level) { regroup(); view.showSelection(level, selected); }
  if (terrain) shadeTerrain(terrain, settings.shade);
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
  if (k === "F3") { e.preventDefault(); findAnything(); return; }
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
  if (k === "Space" && e.shiftKey && !edit?.modal) { e.preventDefault(); toggleFull(); return; }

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
    if (k === "Digit1") return go(() => status("Use Edges (2) or Faces (3)."));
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
  if (k === "Escape") { if (terrainMode) setMode("object"); else if (armedPrefab) armPrefab(null); else setSelection([]); return; }
  if (k === "Delete") return deleteSelection();
  if (k === "KeyA" && e.shiftKey) { e.preventDefault(); return openMenu(lastMouse.x, lastMouse.y, menus.add!()); }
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

// ---------- properties ----------
let propsPending = 0;
function scheduleProps(): void { cancelAnimationFrame(propsPending); propsPending = requestAnimationFrame(renderProps); }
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

const TABS: [PropsTab, string, IconName][] = [["tool", "Tool", "tool"], ["level", "Level", "level"], ["object", "Object", "object"], ["arrange", "Arrange", "arrange"], ["surface", "Surface", "surface"]];
function setTab(t: PropsTab): void { layout.tab = t; saveLayout(); renderProps(); $("propsBody").scrollTop = 0; }
for (const [id, name, ic] of TABS) {
  const b = document.createElement("button");
  b.type = "button"; b.innerHTML = icon(ic, 15); b.title = name; b.dataset.tab = id;
  b.setAttribute("role", "tab"); b.setAttribute("aria-label", name);
  b.onclick = () => setTab(id);
  $("ptabs").append(b);
}
$("propsBody").addEventListener("focusout", scheduleProps);

/** "1x1x1 concrete block", or "8 objects". */
function selectionName(): string {
  if (!level || !selected.size) return "";
  const all = units(), n = all.filter(isShape).length;
  if (all.length > 1) return n === all.length ? count(n, "shape") : count(all.length, "object");
  if (n) return "Shape";
  return displayName(level.objects[activeIndex()]!.prefab);
}

function renderProps(): void {
  const body = $("propsBody"), focus = document.activeElement;
  if (isDraggingNumber() || (focus instanceof HTMLInputElement && body.contains(focus) && focus.type === "text")) return; // don't fight the user's typing
  for (const b of $("ptabs").querySelectorAll<HTMLElement>("button")) { const on = b.dataset.tab === layout.tab; b.classList.toggle("on", on); b.setAttribute("aria-selected", String(on)); }
  const tab = layout.tab, top = body.scrollTop;
  const needsSelection = tab === "object" || tab === "arrange" || tab === "surface";
  $("propsTitle").textContent = tab === "tool" ? (terrainMode ? "Terrain" : edit ? "Shape editing" : "Tool") : tab === "level" ? (level ? title() : "Level") : edit ? `Editing ${count(edit.mesh.cells.length, "part")}` : selectionName() || TABS.find((t) => t[0] === tab)![1];
  body.replaceChildren(...(!level && tab !== "tool" ? [note("No level open")]
    : tab === "tool" ? toolPanels() : tab === "level" ? levelPanels()
    : needsSelection && !edit && !selected.size ? [note("Select an object to change it here.")]
    : edit ? editPanels(tab) : tab === "object" ? objectPanels() : tab === "arrange" ? arrangePanels() : surfacePanels()));
  body.scrollTop = top;
}

/** The settings of a number that changes the selected objects: one undo step per drag, starting from where they were. */
function forSelection(label: string, fn: (o: LevelObject, v: number) => void): Pick<NumberOptions, "set" | "begin" | "drag" | "end"> {
  let before: [number, LevelObject][] = [];
  return {
    set: (v) => editSelected(label, (o) => fn(o, v)),
    begin: () => { if (!level) return; history.push(label, level.objects); before = [...selected].map((i) => [i, clone([level!.objects[i]!])[0]!]); },
    drag: (v) => {
      if (!level) return;
      for (const [i, o] of before) { const c = clone([o])[0]!; fn(c, v); level.objects[i] = c; }
      view.update(level, selected); view.showSelection(level, selected); placeGizmo();
    },
    end: () => { markDirty(); renderProps(); },
  };
}
const AXES = ["X", "Y", "Z"];
/** One undo step per drag for numbers that move, turn or stretch the selection as the tools do. */
function byTool(label: string, change: (x: Xform, v: number) => void): Pick<NumberOptions, "set" | "begin" | "drag" | "end"> {
  let x: Xform | null = null;
  const drag = (v: number) => { if (x) { change(x, v); previewXform(x); } };
  return { begin: () => { x = beginXform(); }, drag, end: () => { if (x) endXform(x, label); x = null; }, set: (v) => { x = beginXform(); drag(v); if (x) endXform(x, label); x = null; } };
}
/** Position, rotation and size of one shape, as if it were a single object. */
function shapeTransform(unit: number[]): HTMLElement[] {
  const main = level!.objects[unit.at(-1)!]!, q = toThreeQuat(main.rotation).normalize(), back = q.clone().invert();
  const center = fromThreePos(unitCenter(unit)), turn = unityEuler(main.rotation);
  const size = new THREE.Box3().setFromPoints(view.solids.points(level!, unit[0]!)!.map((p) => p.applyQuaternion(back))).getSize(new THREE.Vector3()).toArray();
  const axes = (name: string, step: number, get: number[], opts: (k: number) => Partial<NumberOptions> & Pick<NumberOptions, "set">) => {
    const g = document.createElement("div"); g.className = "axes";
    AXES.forEach((a, k) => g.append(line(k ? a : `${name} ${a}`, numberField({ name: `${name} ${a}`, value: get[k]!, step, ...opts(k) }))));
    return g;
  };
  return [
    axes("Position", 0.05, center, (k) => byTool("Move", (x, v) => { const to = [...center] as [number, number, number]; to[k] = v; applyTranslate(x, toThreePos(to).sub(toThreePos(center))); })),
    axes("Rotation", 0.5, turn, (k) => byTool("Rotate", (x, v) => { const e = [...turn] as [number, number, number]; e[k] = v; applyRotate(x, toThreeQuat(unityQuatFromEuler(e)).multiply(back)); })),
    axes("Size", 0.02, size, (k) => ({ min: 0.05, ...byTool("Scale", (x, v) => { x.basis.copy(q); applyScale(x, new THREE.Vector3().setScalar(1).setComponent(k, v / size[k]!)); }) })),
  ];
}
function objectPanels(): HTMLElement[] {
  const all = units(), shape = all.length === 1 && isShape(all[0]!) ? all[0]! : null;
  const objs = [...selected].map((i) => level!.objects[i]!), first = level!.objects[activeIndex()]!;
  const euls = objs.map((o) => unityEuler(o.rotation));
  /** Three rows, X to Z. With several objects, a typed value applies to all and blanks mean "mixed". */
  const axes = (name: string, label: string, step: number, get: (n: number) => number | null, put: (o: LevelObject, k: number, v: number) => void) => {
    const g = document.createElement("div"); g.className = "axes";
    AXES.forEach((a, k) => g.append(line(k ? a : `${name} ${a}`, numberField({ name: `${name} ${a}`, value: get(k), step, ...forSelection(label, (o, v) => put(o, k, v)) }))));
    return g;
  };
  return [
    ...(selected.size === 1 && view.isPlaceholder(first.prefab) ? [note("No model for this yet. Shown as a box.", "warn")] : []),
    ...(shape ? [section("Transform", ...shapeTransform(shape)), section("Shape", line("Made of", count(shape.length, "box").replace("boxs", "boxes")), note("Shown as one piece. Wireframe shows the boxes."), buttonRow(button("Split into boxes", splitSelection)))]
      : all.some(isShape) ? [note("Move, turn and scale these together with the tools.")] : [section("Transform",
      axes("Position", "Move", 0.05, (k) => same(objs.map((o) => o.position[k]!)), (o, k, v) => { o.position[k] = v; }),
      axes("Rotation", "Rotate", 0.5, (k) => same(euls.map((e) => e[k]!)), (o, k, v) => { const e = unityEuler(o.rotation); e[k] = v; o.rotation = unityQuatFromEuler(e); }),
      axes("Scale", "Scale", 0.01, (k) => same(objs.map((o) => o.scale[k]!)), (o, k, v) => { o.scale[k] = v; }))]),
    section("Quick actions",
      buttonRow(button("Duplicate", () => duplicate(false), keyFor("dup")), button("Delete", deleteSelection, keyFor("del"))),
      buttonRow(button("Drop to ground", dropToGround, "End"), button("Reset rotation", resetRotation)),
      buttonRow(button("Set pivot", startPivotPick, "Pick a point to rotate and scale around"), ...(all.length >= 2 ? [button("Subtract", subtractSelection, "Cut the last selected object out of the others")] : [])),
      ...(objs.some((o) => isBox(o.prefab)) ? [buttonRow(button("Edit shape", enterEdit, "Tab"))] : [])),
    section("Visibility",
      buttonRow(button("Hide", hideSelected, "H"), button("Lock", lockSelected, "Unlock it in the list above")),
      buttonRow(button("Show only this", isolate, "Shift+H"), button("Show all", unhideAll, "Alt+H"))),
  ];
}
const repeat = { count: 5, offset: [2, 0, 0] };
function arrangePanels(): HTMLElement[] {
  const three = (row: (axis: number) => HTMLElement) => [0, 1, 2].map(row);
  const go = (L = lastXform) => repeatLast(repeat.count, L);
  return [
    section("Repeat",
      line("Copies", numberField({ name: "Copies", value: repeat.count, min: 1, max: 500, step: 0.1, set: (v) => { repeat.count = Math.round(v); } })),
      line("Offset", stack(...three((k) => numberField({ label: AXES[k]!, name: `Offset ${AXES[k]}`, value: repeat.offset[k]!, set: (v) => { repeat.offset[k] = v; } })))),
      buttonRow(button("Repeat", () => go({ T: new THREE.Matrix4().setPosition(toThreePos(repeat.offset as [number, number, number])), ratio: new THREE.Vector3(1, 1, 1) }), "Copies in a row, each moved by the offset"),
        ...(lastXform ? [button("Repeat last change", () => go(), "Each copy moves and turns like your last change (Shift+R)")] : []))),
    section("Mirror",
      line("Copy across", buttonRow(...three((k) => button(AXES[k]!, () => mirrorSelection(k, true), `A mirrored copy on the +${AXES[k]} side`)))),
      line("Flip", buttonRow(...three((k) => button(AXES[k]!, () => mirrorSelection(k, false)))))),
    section("Align", ...(units().length < 2 ? [note("Select two or more objects.")] : three((k) => line(AXES[k]!, buttonRow(
      button("Min", () => align(k, "min")), button("Mid", () => align(k, "center")), button("Max", () => align(k, "max")),
      ...(units().length >= 3 ? [button("Spread", () => distribute(k), `Space evenly along ${AXES[k]}`)] : [])))))),
  ];
}
function colorInput(color: [number, number, number] | null, set: (c: [number, number, number]) => void): HTMLInputElement {
  const c = document.createElement("input");
  c.type = "color"; c.value = color ? toHex(color) : "#ffffff"; c.setAttribute("aria-label", "Color");
  c.addEventListener("change", () => set(fromHex(c.value)));
  return c;
}
const concreteTypes = Object.entries(CONCRETE_TYPES).filter(([v]) => v !== "0");
function surfacePanels(): HTMLElement[] {
  const objs = [...selected].map((i) => level!.objects[i]!), first = level!.objects[activeIndex()]!;
  return [
    section("Color",
      line("Color", colorInput(first.color, (c) => editSelected("Color", (o) => { o.color = c; }))),
      line("", checkbox("Tint the material", !!first.color, (on) => editSelected("Color", (o) => { o.color = on ? (o.color ?? [1, 1, 1]) : null; })))),
    ...(objs.every((o) => isConcrete(o.prefab)) ? [section("Ride surface",
      line("Type", dropdown(concreteTypes, String(first.concreteType || 1), (v) => editSelected("Concrete type", (o) => { o.concreteType = Number(v); }), "Type")))] : []),
    section("Part", buttonRow(button("Save as part", saveAsPart, "Reuse it in any level"))),
  ];
}

/** Shape editing: color and type of the parts you have selected (or all parts when nothing is). */
function editPanels(tab: PropsTab): HTMLElement[] {
  const ed = edit!;
  const cells = new Set<number>();
  if (ed.selMode === "face") for (const k of ed.selFaces) { const f = ed.mesh.face(k); if (f) cells.add(f.cell); }
  else for (const k of ed.selEdges) { const e = ed.mesh.edge(k); if (e) ed.mesh.cellsWith([e.a, e.b]).forEach((c) => cells.add(c)); }
  if (tab !== "surface") return [
    note(cells.size ? `${count(cells.size, "part")} selected` : "Nothing selected"),
    section("Boxes",
      line("Makes", ed.changedSinceEnter ? (ed.piecesCount > 0 ? count(ed.piecesCount, "box").replace("boxs", "boxes") : "Counting…") : "No changes yet"),
      line("Precision", numberField({ name: "Precision", value: settings.precision, min: 0.02, max: 0.3, step: 0.01, bar: true, set: (v) => { settings.precision = v; saveSettings(); ed.countPieces(); }, drag: (v) => { settings.precision = v; }, end: () => { saveSettings(); ed.countPieces(); } })),
      note("The game only has boxes, so slanted sides take several. Higher uses fewer, lower is sharper.")),
    section("Finish", buttonRow(button("Cancel", () => exitEdit(false), "Discard changes"), button("Done", () => exitEdit(true), "Tab"))),
  ];
  const target = cells.size ? [...cells] : ed.mesh.cells.map((_, i) => i);
  const first = ed.mesh.cells[target[0]!]!.style;
  const restyle = (fn: (st: typeof first) => void) => {
    for (const ci of target) { const c = ed.mesh.cells[ci]!; c.style = { ...c.style }; fn(c.style); c.dirty = true; }
    ed.changedSinceEnter = true;
    ed.redraw();
    renderProps();
  };
  return [
    note(cells.size ? `${count(cells.size, "part")} selected` : "Changes apply to all parts"),
    section("Color", line("Color", colorInput(first.color, (c) => restyle((st) => { st.color = c; })))),
    ...(isConcrete(first.prefab) ? [section("Ride surface", line("Type", dropdown(concreteTypes, String(first.concreteType || 1), (v) => restyle((st) => { st.concreteType = Number(v); }), "Type")))] : []),
  ];
}

function snapFields(): HTMLElement[] {
  const sn = settings.snap, done = () => { saveSettings(); applyGizmoSnap(); syncToolbar(); };
  const step = (label: string, get: number, max: number, set: (v: number) => void) => numberField({ label, name: `${label} step`, value: get, min: 0, max, step: label === "Rotate" ? 0.5 : 0.01, set: (v) => { set(v); done(); } });
  return [
    checkbox("Snap while moving", sn.enabled, (v) => { if (v !== sn.enabled) toggleSnap(); }),
    line("Snap to", dropdown(SNAP_MODES, sn.mode, (v) => { sn.mode = v as typeof sn.mode; done(); scheduleProps(); }, "Snap to")),
    line("Steps", stack(step("Move", sn.move, 1000, (v) => { sn.move = v; }), step("Rotate", sn.rotate, 180, (v) => { sn.rotate = v; }), step("Scale", sn.scale, 100, (v) => { sn.scale = v; }))),
    checkbox("Tilt to the surface", sn.alignToSurface, (v) => { sn.alignToSurface = v; saveSettings(); }),
  ];
}
function toolPanels(): HTMLElement[] {
  if (terrainMode) return [...terrainPanels(), section("Keys", keysList())];
  return [
    section("Snapping", ...snapFields()),
    section("Axes and pivot",
      line("Axes", dropdown([["local", "Object"], ["global", "World"]], settings.orientation, (v) => setAxes(v as typeof settings.orientation), "Axes")),
      line("Pivot", dropdown(PIVOTS, settings.pivot, (v) => setPivot(v as typeof settings.pivot), "Pivot"))),
    section("Shape editing",
      line("Precision", numberField({ name: "Precision", value: settings.precision, min: 0.005, max: 10, step: 0.005, set: (v) => { settings.precision = v; saveSettings(); } })),
      line("Starts with", dropdown([["face", "Faces"], ["edge", "Edges"]], settings.selMode, (v) => { if (edit) setSelMode(v as "edge" | "face"); else { settings.selMode = v as "edge" | "face"; saveSettings(); } }, "Starts with")),
      note("Slanted parts use several blocks. Raise Precision for fewer blocks, lower it for sharper corners.")),
    section("Keys", keysList()),
  ];
}

// ---------- level details / top bar ----------
function levelPanels(): HTMLElement[] {
  const lv = level!, issues = validateLevel(lv).filter((i) => i.severity === "error");
  const missing = new Set(lv.objects.map((o) => o.prefab).filter((p) => view.isPlaceholder(p)));
  const by = file?.meta?.createdBy as string | undefined, id = file?.meta?.urlid as string | undefined;
  const link = document.createElement("a");
  // (the desktop window can't open web pages, so it shows the address instead)
  if (id && levelId(id)) { if (isTauri) link.textContent = `shredsauce.com/level/${id}`; else Object.assign(link, { href: levelPage(id), target: "_blank", rel: "noopener", textContent: "shredsauce.com" }); }
  return [
    section("Details",
      by ? line("Made by", by) : null, link.textContent ? line("Page", link) : null,
      line("Objects", lv.objects.length.toLocaleString()), view.hidden.size ? line("Hidden", String(view.hidden.size)) : null,
      line("Size", `${(writeLevel(lv).length / 1048576).toFixed(1)} MB`), line("Terrain", `${lv.heightmap.width} × ${lv.heightmap.height}`), line("Paint layers", String(lv.paint.layerIds.length)),
      line("Problems", issues.length ? String(issues.length) : "None found"),
      issues.length ? note(issues[0]!.message, "warn") : null,
      missing.size ? note(`Shown as boxes, no model yet: ${[...new Set([...missing].map(displayName))].join(", ")}`) : null,
      buttonRow(button("Save", () => doSave(false), "Ctrl+S"), button("Save as", () => doSave(true), "Ctrl+Shift+S"))),
    section("Test in game",
      line("Start from", dropdown([["start", "Level start"], ["here", "Middle of the view"], ["feature", "Before the selection"]], settings.testFrom, (v) => { settings.testFrom = v as TestFrom; saveSettings(); syncTestButton(); }, "Start from")),
      line("Run-up", numberField({ name: "Run-up", value: settings.runUp, min: 1, max: 1000, step: 0.25, set: (v) => { settings.runUp = v; saveSettings(); } })),
      note("Choose a test level in the helper extension once. After Test in game, open that level in the game again.")),
  ];
}
const escapeHtml = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

/** What you're working on, in the corner of the view. */
function refreshLabel(): void {
  $("viewLabel").textContent = !level ? "" : terrainMode ? "Terrain" : edit ? `Editing ${count(edit.mesh.cells.length, "part")}` : selectionName();
}
function refreshTop(): void {
  refreshLabel();
  $("fileName").textContent = level ? `${title()}${dirty ? "*" : ""}` : "No level open";
  $("stats").textContent = level ? (selected.size ? `${selected.size.toLocaleString()} of ${count(level.objects.length, "object")} selected` : count(level.objects.length, "object")) : "";
  for (const id of ["btnTest", "btnTestMenu"]) ($(id) as HTMLButtonElement).disabled = !level;
  ($("btnUndo") as HTMLButtonElement).disabled = !history.canUndo;
  ($("btnRedo") as HTMLButtonElement).disabled = !history.canRedo;
  document.title = level ? `${title()}${dirty ? "*" : ""} - Sauce Editor` : "Sauce Editor";
}

// ---------- keys help ----------
/** The mouse and keyboard basics for the chosen layout, for the Tool tab. */
function keysList(): HTMLElement {
  const k = (keys: string) => keys.split(" ").map((c) => c.split("+").map((p) => `<kbd>${p}</kbd>`).join("+")).join(" ");
  type Line = [what: string, keys: string];
  const layouts: Record<string, Line[]> = {
    shredsauce: [
      ["Move camera", k("W A S D")], ["Camera down / up", k("Q E")], ["Look", "Right-drag"], ["Pan", "Middle-drag"], ["Focus", k("F")],
      ["Move / rotate / scale", k("G R T")], ["Lock axis", k("X Y Z")], ["Duplicate", k("Ctrl+D")], ["Repeat", k("Shift+R")], ["Delete", k("Del")], ["Edit shape", k("Tab")],
    ],
    unity: [
      ["Fly", `Right-drag + ${k("W A S D")}`], ["Orbit", "Alt+left-drag"], ["Pan", "Middle-drag"], ["Focus", k("F")],
      ["Select / move / rotate / scale", k("Q W E R")], ["Duplicate", k("Ctrl+D")], ["Delete", k("Del")], ["Hide / show all", k("H Alt+H")], ["Drop to ground", k("End")], ["Edit shape", k("Tab")],
    ],
    blender: [
      ["Orbit", "Middle-drag"], ["Pan", "Shift+middle-drag"], ["Fly", `Right-drag + ${k("W A S D")}`], ["Focus", k("F")],
      ["Move / rotate / scale", k("G R S")], ["Lock axis", k("X Y Z")], ["Duplicate", k("Shift+D")], ["Delete", k("X")], ["Hide / show all", k("H Alt+H")], ["Drop to ground", k("End")], ["Edit shape", k("Tab")],
    ],
  };
  const editLines: Line[] = [
    ["Edges / faces", k("2 3")], ["Add to selection", "Shift+click"], ["Edge loop", "Alt+click"], ["Move", k("G")], ["Slide edge", k("G G")],
    ["Extrude", k(keyFor("extrude"))], ["Taper", k(keyFor("taper"))], ["Inset", k("I")], ["Bevel", k("Ctrl+B")], ["Bridge 2 faces", k("F")], ["Loop cut", k("Ctrl+R")], ["Delete part", k("X")], ["Done", k("Tab")],
  ];
  const el = document.createElement("div"); el.className = "keys";
  const custom = Object.keys(settings.keys).length;
  el.innerHTML = (custom ? `<div>${count(custom, "shortcut")} changed in Preferences</div>` : "") + (edit ? editLines : layouts[settings.keymap]!).map(([what, keys]) => `<div>${what}<span>${keys}</span></div>`).join("");
  return el;
}
function renderKeys(): void { if (layout.tab === "tool") scheduleProps(); }

// ---------- modes, view bar ----------
type Mode = "object" | "edit" | "terrain";
const MODES: [Mode, string][] = [["object", "Object mode"], ["edit", "Edit shape"], ["terrain", "Terrain"]];
const SNAP_MODES = [["grid", "Grid"], ["points", "Corners"], ["surface", "Surface"]] as const;
const PIVOTS = [["median", "Middle"], ["individual", "Each object"], ["point", "Picked point"]] as const;
/** Drags shape the ground instead of selecting objects. */
let terrainMode = false;
const mode = (): Mode => (edit ? "edit" : terrainMode ? "terrain" : "object");
let tabBefore: PropsTab | null = null; // the tab to go back to after Terrain
function leaveTerrain(): void {
  if (!terrainMode) return;
  terrainMode = false;
  brushAt = null; drawBrush();
  if (tabBefore && layout.tab === "tool") layout.tab = tabBefore;
  tabBefore = null;
  syncToolbar(); placeGizmo(); refreshActions(); refreshTop(); renderProps();
}
function setMode(m: Mode): void {
  if (m === mode()) return;
  if (m === "edit") { enterEdit(); return; }
  if (edit) exitEdit(true);
  if (m === "object") { leaveTerrain(); return; }
  if (!level) { toast("Open a level first."); return; }
  armPrefab(null);
  terrainMode = true;
  tabBefore = layout.tab; layout.tab = "tool";
  setHover(null); placeGizmo(); renderTerrainBar();
  syncToolbar(); refreshActions(); refreshTop(); renderProps();
  status("Drag on the ground to shape it");
}
for (const b of document.querySelectorAll<HTMLElement>("#workspaces button")) b.onclick = () => setMode(b.dataset.mode as Mode);
$("modeBtn").onclick = (e) => openMenuFor(e.currentTarget as HTMLElement, MODES.map(([m, label]) => ({ label, keys: m === "edit" ? shownKey("editShape") : "", on: mode() === m, run: () => setMode(m) })));

function applyUiScale(): void {
  const z = String(settings.uiScale || 1);
  document.documentElement.style.setProperty("--ui", z);
  for (const id of ["topbar", "vpbar", "toolbar", "actionbar", "shelf", "assets", "levelPane", "props", "status"]) ($(id).style as CSSStyleDeclaration & { zoom: string }).zoom = z;
}
function syncToolbar(): void {
  renderToolbar();
  const m = mode();
  document.body.classList.toggle("editing", m === "edit");
  document.body.classList.toggle("terrain", m === "terrain");
  document.querySelectorAll<HTMLElement>("#workspaces button").forEach((b) => b.classList.toggle("on", b.dataset.mode === m));
  $("modeBtn").firstElementChild!.textContent = MODES.find((x) => x[0] === m)![1];
  document.querySelectorAll<HTMLElement>("#selSeg button").forEach((b) => b.classList.toggle("on", !!edit && b.dataset.sel === edit.selMode));
  document.querySelectorAll<HTMLElement>("#shadeSeg button").forEach((b) => b.classList.toggle("on", b.dataset.shade === settings.shade));
  $<HTMLSelectElement>("orientSel").value = settings.orientation;
  $<HTMLSelectElement>("pivotSel").value = settings.pivot;
  $("snapBtn").classList.toggle("on", settings.snap.enabled);
  $("snapMenuBtn").firstElementChild!.textContent = SNAP_MODES.find((x) => x[0] === settings.snap.mode)![1];
  $("btnFull").classList.toggle("on", layout.full);
  refreshLabel();
}
document.querySelectorAll<HTMLElement>("#selSeg button").forEach((b) => b.addEventListener("click", () => setSelMode(b.dataset.sel as "edge" | "face")));
document.querySelectorAll<HTMLElement>("#shadeSeg button").forEach((b) => b.addEventListener("click", () => setShade(b.dataset.shade as Shade)));
document.querySelectorAll<HTMLElement>("[data-icon]").forEach((el) => { el.innerHTML = icon(el.dataset.icon as IconName, Number(el.dataset.size) || 16); });

function setAxes(v: typeof settings.orientation): void { settings.orientation = v; saveSettings(); syncToolbar(); placeGizmo(); }
function setPivot(v: typeof settings.pivot): void {
  settings.pivot = v; saveSettings(); syncToolbar();
  if (v === "point" && !customPivot) startPivotPick(); else placeGizmo();
  drawPivotMarker();
}
function setKeymap(v: typeof settings.keymap): void {
  settings.keymap = v;
  if (v === "shredsauce") settings.orientation = "local"; // the game's editor moves along the object's own axes
  saveSettings(); renderKeys(); syncToolbar(); placeGizmo(); refreshActions();
}
function toggleFull(): void {
  if (!level) return;
  setFull(!layout.full);
  syncToolbar(); refreshActions();
}
const picked = (e: Event) => (e.target as HTMLSelectElement).value;
$("orientSel").addEventListener("change", (e) => { setAxes(picked(e) as typeof settings.orientation); scheduleProps(); });
$("pivotSel").addEventListener("change", (e) => { setPivot(picked(e) as typeof settings.pivot); scheduleProps(); });
$("snapBtn").addEventListener("click", () => { toggleSnap(); scheduleProps(); });
$("snapMenuBtn").addEventListener("click", (e) => { $("snapPanel").replaceChildren(...snapFields()); openPopover(e.currentTarget as HTMLElement, $("snapPanel")); });
$("btnFull").addEventListener("click", toggleFull);

// ---------- menus ----------
const visibilityItems = (): Items => [
  { label: "Hide", keys: "H", run: hideSelected }, { label: "Show only this", keys: "Shift+H", run: isolate }, { label: "Show all", keys: "Alt+H", run: unhideAll }, "-", { label: "Lock", run: lockSelected },
];
const loopItems = (): Items => {
  const ed = edit!;
  return [
    { label: "Everything", keys: keyFor("all"), run: () => ed.selectAll(true) }, { label: "Nothing", keys: "Esc", run: () => ed.selectAll(false) }, "-",
    { label: "Edge loop", keys: "Alt+click", run: () => { if (ed.selMode === "edge" && ed.selEdges.size) ed.selectLoop(); else { setSelMode("edge"); toast("Click an edge first, or Alt+click it to pick its whole loop."); } } },
  ];
};
/** What each menu holds. Opened from the bars, and searched by Find anything. */
const menus: Record<string, () => Items> = {
  file: () => [
    ...(FEATURES.openFromLink ? [{ label: "Open from link", run: openLinkDialog }] : []), { label: "Open", keys: "Ctrl+O", run: doOpen },
    ...(level ? [{ label: "Save", keys: "Ctrl+S", run: () => doSave(false) }, { label: "Save as", keys: "Ctrl+Shift+S", run: () => doSave(true) }] : []), "-",
    { label: "Import parts", run: importParts }, { label: "Export parts", run: exportParts },
    ...(level ? ["-", { label: "Level details", run: () => { if (layout.full) toggleFull(); setTab("level"); } }] as Items : []),
  ],
  edit: () => [
    { label: "Undo", keys: "Ctrl+Z", run: () => undo(false) }, { label: "Redo", keys: "Ctrl+Shift+Z", run: () => undo(true) },
    ...(history.canUndo && !edit ? [{ label: "History", sub: history.labels.slice(0, 25).map((label, i) => ({ label: `Undo to before ${label.toLowerCase()}`, run: () => { for (let n = 0; n <= i; n++) undo(false); } })) }] : []), "-",
    { label: "Copy", keys: "Ctrl+C", run: copySelection }, { label: "Paste", keys: "Ctrl+V", run: paste }, { label: "Duplicate", keys: keyFor("dup"), run: () => duplicate(false) }, { label: "Delete", keys: keyFor("del"), run: deleteSelection }, "-",
    { label: "Find anything", keys: shownKey("find"), run: findAnything }, { label: "Preferences", run: openSettings },
  ],
  window: () => [
    { label: "Full screen", keys: shownKey("full"), on: layout.full, run: toggleFull }, "-",
    { label: "Shapes as one piece", on: settings.solidShapes, run: () => { settings.solidShapes = !settings.solidShapes; saveSettings(); applyShade(); afterSelection(); } },
    { label: "Object buttons over the level", on: settings.objectBar, run: () => { settings.objectBar = !settings.objectBar; saveSettings(); refreshActions(); } },
    { label: "Mouse hints", on: settings.showMouseHint, run: () => { settings.showMouseHint = !settings.showMouseHint; saveSettings(); applyInterfaceSettings(); } },
    { label: "Outline on hover", on: settings.hoverOutline, run: () => { settings.hoverOutline = !settings.hoverOutline; saveSettings(); applyInterfaceSettings(); } },
  ],
  help: () => [
    { label: "Shortcuts", run: () => { settingsTab = "shortcuts"; openSettings(); } }, { label: "Mouse and keyboard basics", run: () => { if (layout.full) toggleFull(); layout.shut = layout.shut.filter((t) => t !== "Keys"); setTab("tool"); $("propsBody").scrollTop = 1e5; } },
  ],
  view: () => [
    { label: "Focus", keys: "F", run: () => (edit ? frameEdit() : frameSelection()) }, "-",
    { label: "Front", keys: "Num 1", run: () => rig.view("front") }, { label: "Back", keys: "Ctrl+Num 1", run: () => rig.view("back") }, { label: "Side", keys: "Num 3", run: () => rig.view("right") }, { label: "Other side", keys: "Ctrl+Num 3", run: () => rig.view("left") }, { label: "Top", keys: "Num 7", run: () => rig.view("top") }, "-",
    { label: "Game colors", on: settings.shade === "game", run: () => setShade("game") }, { label: "Plain gray", on: settings.shade === "solid", run: () => setShade("solid") }, { label: "Wireframe", keys: "Shift+Z", on: settings.shade === "wire", run: () => setShade("wire") }, "-",
    { label: "Show all", keys: "Alt+H", run: unhideAll }, { label: "Full screen", keys: shownKey("full"), on: layout.full, run: toggleFull },
  ],
  select: () => (edit ? loopItems() : [{ label: "Nothing", keys: "Esc", run: () => setSelection([]) }, "-", ...selectItems()]),
  add: () => browserGroups().map((g) => ({ label: g.name, sub: g.items.length ? g.items.map((it) => ({ label: it.label, run: it.arm })) : [{ label: "Import parts", run: importParts }] })),
  object: () => [
    { label: "Edit shape", keys: "Tab", run: enterEdit }, "-",
    { label: "Duplicate", keys: keyFor("dup"), run: () => duplicate(false) }, { label: "Repeat", keys: "Shift+R", sub: [1, 5, 10, 20].map((n) => ({ label: `Repeat ×${n}`, run: () => repeatLast(n) })) }, { label: "Mirror", keys: "Ctrl+M", sub: mirrorItems() }, "-",
    { label: "Reset rotation", run: resetRotation }, { label: "Drop to ground", keys: "End", run: dropToGround }, { label: "Set pivot", run: startPivotPick }, { label: "Subtract", run: subtractSelection }, { label: "Join into one shape", run: joinSelection }, { label: "Split into boxes", run: splitSelection }, { label: "Save as part", run: saveAsPart }, "-",
    { label: "Show or hide", sub: visibilityItems() }, { label: "Test this feature", run: () => doTest("feature") }, { label: "Delete", keys: keyFor("del"), run: deleteSelection },
  ],
  shape: () => shapeItems(),
};
for (const b of document.querySelectorAll<HTMLElement>("[data-menu]")) b.addEventListener("click", () => openMenuFor(b, menus[b.dataset.menu!]!()));

function findAnything(): void {
  const all = new Map<string, Findable>();
  const add = (items: Items, prefix = "") => {
    for (const it of items) {
      if (it === "-") continue;
      if (it.sub) { if (it.label !== "History") add(it.sub, prefix); }
      else if (!all.has(it.label)) all.set(it.label, { label: it.label, note: prefix || it.keys, run: () => { it.run?.(); placeGizmo(); refreshActions(); } });
    }
  };
  for (const m of level ? (edit ? ["shape", "select", "view", "edit", "file"] : ["object", "select", "view", "edit", "file", "window", "help"]) : ["file", "help"]) add(menus[m]!());
  if (level) {
    if (!terrainMode && !edit) all.set("Terrain", { label: "Terrain", run: () => setMode("terrain") });
    all.set("Test in game", { label: "Test in game", note: "Ctrl+T", run: () => doTest() });
    add(menus.add!(), "Add");
  }
  openFind([...all.values()].filter((f) => f.label !== "Find anything"));
}

// ---------- outliner ----------
const outliner = new Outliner($("outlinerList"), $<HTMLInputElement>("outlinerFilter"), {
  select: (idx, mode) => setSelection(idx, mode),
  setHidden: (ids, h) => setHidden(ids, h),
  setLocked: (ids, l) => setLocked(ids, l),
  frame: (idx) => frameIndices(idx),
  shapeOf: (i) => (level ? view.solids.members(level, i) : null),
  menu: (e, idx) => { if (!idx.every((i) => selected.has(i))) setSelection(idx); openMenu(e.clientX, e.clientY, contextActions()); },
});

// ---------- object browser (and the shelf in full screen) ----------
interface PaletteItem {
  key: string; label: string; title: string; icon?: string | null; glyph?: IconName;
  arm: () => void; drop: (e: PointerEvent) => void; extra?: () => HTMLElement;
}
interface PaletteGroup { name: string; items: PaletteItem[] }
/** Groups that other features add: saved parts, shape generators. */
const extraGroups: (() => PaletteGroup)[] = [];
let modelGroups: PaletteGroup[] = [];
// The game's own order.
const GROUP_ORDER = ["Rails", "Jumps", "Landings", "Pipe", "Blocks", "Decoration", "Features", "Other", "Build", "My parts"];
const browserGroups = (): PaletteGroup[] => [...modelGroups, ...extraGroups.map((f) => f())].sort((a, b) => GROUP_ORDER.indexOf(a.name) - GROUP_ORDER.indexOf(b.name));
let redrawPalette: () => void = () => {};

function paletteTile(p: PaletteItem): HTMLElement {
  const it = document.createElement("button");
  it.type = "button";
  it.className = "pitem" + (p.key === armedPrefab ? " armed" : "");
  it.dataset.prefab = p.key;
  it.title = p.title;
  if (p.icon) { const img = document.createElement("img"); img.src = p.icon; img.alt = ""; img.draggable = false; it.append(img); }
  else { const d = document.createElement("div"); d.className = "noimg"; d.innerHTML = icon(p.glyph ?? "object", 26); it.append(d); }
  if (p.extra) it.append(p.extra());
  it.append(Object.assign(document.createElement("span"), { textContent: p.label }));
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
      if (dragged && document.elementFromPoint(u.clientX, u.clientY) === canvas) { leaveTerrain(); p.drop(u); }
    };
    window.addEventListener("pointermove", move); window.addEventListener("pointerup", up);
  });
  it.onclick = () => { if (!dragged) p.arm(); };
  return it;
}

async function buildPalette(): Promise<void> {
  const m = await loadManifest();
  const byGroup = new Map<string, string[]>();
  for (const [prefab, info] of Object.entries(m.prefabs)) {
    if (prefab === "Objects/PlayerStartPosition") continue;
    const name = info.group === "Primitives" ? "Blocks" : info.group;
    (byGroup.get(name) ?? byGroup.set(name, []).get(name)!).push(prefab);
  }
  modelGroups = [...byGroup].map(([name, prefabs]) => ({ name, items: prefabs.map((p) => ({
    key: p, label: displayName(p), icon: iconUrl(p), title: `${displayName(p)}. Click then place, or drag into the level.`,
    arm: () => armPrefab(armedPrefab === p ? null : p), drop: (e: PointerEvent) => placeAt(e, p),
  })) }));

  const filter = $<HTMLInputElement>("paletteFilter");
  const show = (name: string) => { layout.category = name; saveLayout(); filter.value = ""; draw(); $("paletteList").scrollTop = $("shelfList").scrollLeft = 0; };
  const draw = () => {
    const q = filter.value.trim().toLowerCase(), groups = browserGroups();
    const now = groups.find((g) => g.name === layout.category) ?? groups[0];
    const items = q ? groups.flatMap((g) => g.items).filter((it) => it.label.toLowerCase().includes(q)) : now?.items ?? [];
    const tabs = (counts: boolean) => groups.map((g) => {
      const b = button(g.name, () => show(g.name));
      b.classList.toggle("on", !q && g === now);
      if (counts) b.append(Object.assign(document.createElement("span"), { textContent: g.items.length ? String(g.items.length) : "" }));
      return b;
    });
    $("catList").replaceChildren(...tabs(true));
    $("shelfTabs").replaceChildren(...tabs(false));
    const empty = note(q ? "Nothing called that" : "No saved parts yet. Select objects, then Object > Save as part.");
    $("paletteList").replaceChildren(...(items.length ? items.map(paletteTile) : [empty]));
    $("shelfList").replaceChildren(...((now?.items.length ?? 0) ? now!.items.map(paletteTile) : [note("No saved parts yet")]));
  };
  redrawPalette = draw;
  filter.addEventListener("input", draw);
  draw();
}
$("shelfList").addEventListener("wheel", (e) => { if (!e.deltaX) $("shelfList").scrollLeft += e.deltaY; }, { passive: true });
$("partsBar").append(...[button("Import parts", () => importParts(), "Add parts from a file"), button("Export parts", () => exportParts(), "Save all parts to a file")].map((b) => { b.className = "quiet"; return b; }));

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
const shapes = new ShapeMemory(localStorage);
/** New level objects for the boxes of an edited shape. Remembers the shape, for editing it again later. */
function shapeObjects(r: Commit): LevelObject[] {
  const ids = new Set(level!.objects.map((o) => o.id));
  const lbOf = (prefab: string) => view.localBox(prefab) ?? unitBox;
  const objs = r.add.map((a) => {
    const o = boxToObject(a.box, a.style, lbOf(a.style.prefab), newObjectId(level!, ids));
    ids.add(o.id);
    return o;
  });
  view.solids.lookAgain();
  // Parts that touch were made as one thing, so they stay one piece: remember them together.
  const parts = r.parts.map((cells, k) => {
    const mine = objs.filter((_, i) => r.add[i]!.part === k);
    return { cells, ids: mine.map((o) => o.id), boxes: mine.map((o) => objectBox(o, lbOf(o.prefab))), look: mine[0] ? objectStyleKey(mine[0]) : "" };
  });
  const whole: typeof parts = [];
  for (const p of parts) {
    const near = whole.filter((w) => w.look === p.look && w.boxes.some((a) => p.boxes.some((b) => boxesTouch(a, b))));
    for (const w of near) whole.splice(whole.indexOf(w), 1);
    const all = [...near, p];
    whole.push({ cells: all.flatMap((w) => w.cells), ids: all.flatMap((w) => w.ids), boxes: all.flatMap((w) => w.boxes), look: p.look });
  }
  shapes.remember(whole);
  return objs;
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
  leaveTerrain();
  if (modal) confirmModal();
  const idx = [...selected].filter((i) => isBox(level!.objects[i]!.prefab) && view.localBox(level!.objects[i]!.prefab));
  if (!idx.length) {
    toast(selected.size ? "Only cubes and concrete blocks can be edited." : "Select a cube or concrete block first.", 5000);
    return;
  }
  armPrefab(null);
  const srcs = idx.map((i) => ({ index: i, obj: level!.objects[i]!, box: objectBox(level!.objects[i]!, view.localBox(level!.objects[i]!.prefab)!) }));
  const mesh = buildEditMesh(srcs, (o) => ({ prefab: o.prefab, color: o.color ? [...o.color] as [number, number, number] : null, concreteType: o.concreteType }), shapes.recall(srcs));
  editStatics = staticsNear(mesh.verts, new Set(idx));
  for (const i of idx) view.suppressed.add(level.objects[i]!.id);
  view.update(level, idx);
  view.showSelection(level, new Set());
  setHover(null);
  edit = new EditSession(mesh, idx, editCtx);
  edit.selMode = settings.selMode;
  const r = canvas.getBoundingClientRect(); edit.resize(r.width, r.height);
  const skipped = selected.size - idx.length;
  status(`Edit mode: ${mesh.cells.length} part${mesh.cells.length > 1 ? "s" : ""}.${skipped ? ` (${skipped} non-block object${skipped > 1 ? "s" : ""} left out.)` : ""} Drag a face or edge. Tab when done.`);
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
  let msg = "No changes";
  if (apply && s.changedSinceEnter) {
    const r = commitMesh(s.mesh, s.src, commitCtx());
    history.push("Edit shape", level.objects);
    const added = shapeObjects(r);
    const keptIds = new Set(s.src.filter((i) => !r.remove.has(i)).map((i) => level!.objects[i]!.id));
    level.objects = level.objects.filter((_, i) => !r.remove.has(i));
    level.objects.unshift(...added);
    selected.clear();
    level.objects.forEach((o, i) => { if (i < added.length || keptIds.has(o.id)) selected.add(i); });
    msg = `Shape saved as ${count(added.length, "block")}`;
    view.rebuild(level).then(() => { afterSelection(); });
    markDirty();
  } else {
    if (!apply && s.changedSinceEnter) msg = "Edit cancelled";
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
  for (const i of idx) for (const p of view.points(level, i)) { const d = p.dot(a3); lo = Math.min(lo, d); hi = Math.max(hi, d); }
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
  status(`${copy ? "Mirrored copies" : "Flipped"} across ${"XYZ"[axis]}${odd ? " (uneven models are turned, not mirrored)" : ""}`);
}

/** Cut the active (last clicked) object out of the other selected blocks: doors, windows, holes. */
function subtractSelection(): void {
  const all = units();
  if (!level || all.length < 2) { toast("Select what to cut, then Shift+click the cutter."); return; }
  const lv = level;
  const blocks = (u: number[]) => u.filter((i) => isBox(lv.objects[i]!.prefab)).map((i) => objectBox(lv.objects[i]!, view.localBox(lv.objects[i]!.prefab)!));
  /** The convex pieces of a shape, or of a single block. */
  const cellsOf = (u: number[]) => view.solids.cells(lv, u[0]!) ?? [boxCorners8(objectBox(lv.objects[u[0]!]!, view.localBox(lv.objects[u[0]!]!.prefab) ?? unitBox))];
  const last = activeIndex(), cutter = all.find((u) => u.includes(last))!;
  const cutBoxes = isShape(cutter) ? blocks(cutter) : [objectBox(lv.objects[last]!, view.localBox(lv.objects[last]!.prefab) ?? unitBox)];
  const targets = all.filter((u) => u !== cutter && blocks(u).some((a) => cutBoxes.some((b) => boxesTouch(a, b, -1e-4))));
  if (!targets.length) { toast("The cutter (selected last) doesn't overlap a block."); return; }
  const cutters = cellsOf(cutter).map((pts) => convexHull(pts));
  const mesh = new EditMesh();
  for (const u of targets) {
    const o = lv.objects[u[0]!]!;
    let pieces = cellsOf(u);
    for (const planes of cutters) pieces = pieces.flatMap((pts) => {
      const left: THREE.Vector3[][] = [];
      let rest: THREE.Vector3[] | null = pts;
      for (const pl of planes) {
        if (!rest) break;
        const out = clipPoints(rest, convexHull(rest), pl.n.clone().negate(), -pl.d);
        if (out && convexHull(out).length > 3) left.push(out);
        rest = clipPoints(rest, convexHull(rest), pl.n, pl.d);
        if (rest && convexHull(rest).length < 4) rest = null;
      }
      return rest ? left : [pts]; // (nothing inside the cutter: leave this piece whole)
    });
    for (const p of pieces) mesh.addCell(p, u, { prefab: o.prefab, color: o.color, concreteType: o.concreteType });
  }
  mesh.rebuild();
  const src = targets.flat(), remove = new Set([...src, ...cutter]);
  editStatics = staticsNear(mesh.verts, remove);
  const r = commitMesh(mesh, src, commitCtx());
  editStatics = [];
  history.push("Subtract", level.objects);
  const added = shapeObjects(r);
  level.objects = level.objects.filter((_, i) => !remove.has(i));
  insertObjects(added);
  markDirty();
  status(`Cut ${count(targets.length, "piece")}. The cutter was removed.`);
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
  status(`Selected ${count(seen.size, "connected object")}`);
}
function selectSameColor(): void {
  if (!level || !selected.size) return;
  const ref = level.objects[activeIndex()]!.color;
  const same = (c: [number, number, number] | null) => (!c || !ref ? c === ref : c.every((v, k) => Math.abs(v - ref[k]!) < 0.003));
  const idx = level.objects.map((_, i) => i).filter((i) => selectable(i) && same(level!.objects[i]!.color));
  setSelection(idx);
  status(ref ? `Selected ${count(idx.length, "object")} with this color` : `Selected ${count(idx.length, "untinted object")}`);
}
const selectItems = (): Items => [
  { label: "Same type", keys: "Shift+G", run: selectSimilar },
  { label: "Same color", run: selectSameColor },
  { label: "Linked (touching)", keys: "Ctrl+L", run: selectLinked },
  "-",
  { label: "All", keys: keyFor("all"), run: selectAll },
  { label: "Invert", keys: "Ctrl+I", run: invertSelection },
];
const mirrorItems = (): Items => [
  ...[0, 1, 2].map((a) => ({ label: `Mirror copy across ${"XYZ"[a]}`, run: () => mirrorSelection(a, true), title: `Placed on the +${"XYZ"[a]} side` })),
  "-",
  ...[0, 1, 2].map((a) => ({ label: `Flip in place on ${"XYZ"[a]}`, run: () => mirrorSelection(a, false) })),
];

const boxesOf = (idx: number[]) => idx.filter((i) => isBox(level!.objects[i]!.prefab) && view.localBox(level!.objects[i]!.prefab)).map((i) => ({ index: i, obj: level!.objects[i]!, box: objectBox(level!.objects[i]!, view.localBox(level!.objects[i]!.prefab)!) }));
/** Treats the selected blocks as one piece from now on. The level itself doesn't change. */
function joinSelection(): void {
  if (!level) return;
  const srcs = boxesOf([...selected]);
  if (srcs.length < 2) { toast("Select two or more blocks first."); return; }
  if (new Set(srcs.map((s) => objectStyleKey(s.obj))).size > 1) { toast("Only blocks of the same kind and color can be one shape."); return; }
  const mesh = buildEditMesh(srcs, (o) => ({ prefab: o.prefab, color: o.color, concreteType: o.concreteType }), shapes.recall(srcs));
  shapes.forget(srcs);
  shapes.remember([{ cells: mesh.cells.map((c) => c.v.map((i) => mesh.verts[i]!.clone())), ids: srcs.map((s) => s.obj.id), boxes: srcs.map((s) => s.box) }]);
  view.solids.drop(srcs.map((s) => s.obj.id));
  regroup();
  status(`Joined ${srcs.length} blocks into one shape`);
}
function splitSelection(): void {
  if (!level) return;
  const srcs = boxesOf([...selected]);
  if (!units().some(isShape)) { toast("Select a shape first."); return; }
  shapes.forget(srcs);
  view.solids.drop(srcs.map((s) => s.obj.id));
  view.update(level, level.objects.keys());
  regroup(); afterSelection();
  status(`Split into ${srcs.length} blocks`);
}

// ---------- hover highlight ----------
let hoverIndex = -1, hoverPending = 0, hoverEvent: { clientX: number; clientY: number } | null = null;
function setHover(i: number | null): void {
  const idx = i ?? -1;
  if (idx === hoverIndex) return;
  hoverIndex = idx;
  const g = hoverLines.geometry;
  if (idx < 0 || !level || selected.has(idx)) { hoverLines.visible = false; return; }
  const c = view.outline(level, idx);
  if (!c.length) { hoverLines.visible = false; return; }
  g.setAttribute("position", new THREE.Float32BufferAttribute(c.flatMap((p) => p.toArray()), 3));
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
interface ToolButton { icon: IconName; title: string; on?: boolean; off?: boolean; run: () => void }
let toolMark: HTMLElement | null = null;
function renderToolbar(): void {
  const el = $("toolbar");
  const cutting = !!edit && edit.tool === "cut";
  const TOOLS: [Tool & IconName, string][] = [["select", "Select"], ["move", "Move"], ["rotate", "Rotate"], ["scale", "Scale"]];
  let tools: (ToolButton | "-")[] = TOOLS.map(([t, title]) => ({ icon: t, title, on: activeTool() === t && !cutting, run: () => setTool(t) }));
  if (terrainMode) {
    const brush = (icon: IconName, title: string, tool: TTool, lower = false): ToolButton => ({
      icon, title, on: tset.tool === tool && (tool !== "raise" || tset.lower === lower),
      run: () => { tset.tool = tool; tset.lower = lower; saveT(); renderToolbar(); renderTerrainBar(); if (layout.tab === "tool") renderProps(); },
    });
    tools = [brush("raiseOnly", "Raise", "raise"), brush("lowerOnly", "Lower", "raise", true), brush("flatten", "Flatten", "flatten"), brush("smooth", "Smooth", "smooth"), brush("paint", "Paint", "paint"),
      { icon: "trees", title: "Trees aren't supported yet", off: true, run: () => {} }];
  } else if (edit) {
    const ed = edit, faces = ed.selMode === "face" ? ed.selFaces.size : 0, edges = ed.selMode === "edge" ? ed.selEdges.size : 0;
    const start = (icon: IconName, title: string, can: boolean, need: string, run: () => void): ToolButton => ({ icon, title: can ? title : `${title}: ${need}`, off: !can, run: () => { run(); placeGizmo(); refreshActions(); } });
    tools.push("-",
      { icon: "cut", title: `Loop cut (${shownKey("loopCut")})`, on: cutting, run: () => setTool("cut") },
      start("extrude", `Extrude (${keyFor("extrude")})`, !!faces, "pick a face", () => ed.startModal("extrude")),
      start("inset", "Inset (I)", !!faces, "pick a face", () => ed.startModal("inset")),
      start("push", "Push or pull (G)", !!faces, "pick a face", () => ed.startModal("move", { alongNormal: true })),
      start("taper", `Taper (${keyFor("taper")})`, !!faces, "pick a face", () => ed.startModal("scale")),
      start("bridge", "Bridge (F)", faces === 2, "pick two faces", () => ed.bridge()),
      start("bevel", "Bevel (Ctrl+B)", !!edges, "pick an edge", () => ed.startModal("bevel")),
      start("slide", "Slide (G G)", !!edges, "pick an edge", () => ed.startModal("slide")));
  }
  // The blue square stays the same element, so it slides to the tool you pick.
  toolMark ??= Object.assign(document.createElement("span"), { className: "mark" });
  let on: HTMLElement | null = null;
  const parts = tools.map((t) => {
    if (t === "-") return document.createElement("hr");
    const b = document.createElement("button");
    b.type = "button"; b.innerHTML = icon(t.icon, 17); b.title = t.title; b.setAttribute("aria-label", t.title); b.disabled = !!t.off; b.onclick = t.run;
    if (t.on) { b.classList.add("on"); on = b; }
    return b;
  });
  if (toolMark.parentElement !== el) el.append(toolMark);
  while (el.lastChild !== toolMark) el.lastChild!.remove();
  while (el.firstChild !== toolMark) el.firstChild!.remove();
  el.append(...parts);
  toolMark.style.opacity = on ? "1" : "0";
  if (on) toolMark.style.transform = `translateY(${(on as HTMLElement).offsetTop - 2}px)`;
}
/** Everything you can do to the picked faces or edges. */
function shapeItems(): Items {
  if (!edit) return [];
  return [
    ...currentActions().filter((a) => a === "-" || !(a as Action).primary), "-",
    { label: edit.selMode === "face" ? "Switch to edges" : "Switch to faces", keys: edit.selMode === "face" ? "2" : "3", run: () => setSelMode(edit!.selMode === "face" ? "edge" : "face") },
    { label: "Done", keys: "Tab", run: () => exitEdit(true) },
  ];
}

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

function currentActions(): Items {
  if (!level) return [];
  if (edit) {
    const ed = edit;
    const out: Items = [];
    if (ed.selMode === "face" && ed.selFaces.size) {
      out.push(
        { label: "Extrude", keys: keyFor("extrude"), run: () => ed.startModal("extrude"), title: "Pull a new part out of the face" },
        { label: "Inset", keys: "I", run: () => ed.startModal("inset"), title: "Make a smaller face inside this one" },
        { label: "Push/pull", keys: "G", run: () => ed.startModal("move", { alongNormal: true }), title: "Move the face in or out" },
        { label: "Taper", keys: keyFor("taper"), run: () => ed.startModal("scale"), title: "Shrink or grow the face" },
      );
      if (ed.selFaces.size === 2) out.push({ label: "Bridge", keys: "F", run: () => ed.bridge(), title: "Fill between the two faces" });
      out.push({ label: "Delete part", keys: "X", run: () => ed.deleteParts() }, "-");
    } else if (ed.selMode === "edge" && ed.selEdges.size) {
      out.push(
        { label: "Move", keys: "G", run: () => ed.startModal("move") },
        { label: "Bevel", keys: "Ctrl+B", run: () => ed.startModal("bevel"), title: "Cut the corner. Scroll to round it." },
        { label: "Slide", keys: "G G", run: () => ed.startModal("slide"), title: "Slide along the shape" },
        { label: "Delete part", keys: "X", run: () => ed.deleteParts() }, "-",
      );
    }
    out.push(
      { label: "Loop cut", keys: "Ctrl+R", on: ed.tool === "cut", run: () => setTool("cut"), title: "Split the shape. Scroll for more cuts." },
      { label: "Cancel", run: () => exitEdit(false), title: "Discard changes" },
      { label: "Done", keys: "Tab", primary: true, run: () => exitEdit(true) },
    );
    return out;
  }
  if (!selected.size) return [];
  const idx = [...selected];
  const boxes = idx.some((i) => isBox(level!.objects[i]!.prefab));
  // First the same four buttons as the game's editor, then the extras.
  const out: Items = [
    { label: "Focus", keys: "F", run: frameSelection },
    { label: "Duplicate", keys: keyFor("dup"), run: () => duplicate(settings.keymap === "blender") },
    { label: "Reset rotation", run: resetRotation },
    { label: "Delete", keys: keyFor("del"), run: deleteSelection },
    "-",
  ];
  if (lastXform) out.push({ label: "Repeat", keys: "Shift+R", sub: [1, 5, 10, 20].map((n) => ({ label: `Repeat ×${n}`, run: () => repeatLast(n) })), title: "Duplicate with the same move and rotation" });
  if (boxes) out.push({ label: "Edit shape", keys: "Tab", primary: true, run: enterEdit });
  const more: Items = [
    { label: "Set pivot", run: startPivotPick, title: "Pick a point to rotate and scale around" },
    { label: "Select", keys: "Shift+G", sub: selectItems() },
    { label: "Mirror", sub: mirrorItems(), keys: "Ctrl+M" },
    ...(idx.length >= 2 ? [{ label: "Subtract", run: subtractSelection, title: "Cut the last selected object out of the others" }] : []),
    { label: "Drop to ground", keys: "End", run: dropToGround },
    { label: "Save as part", run: saveAsPart, title: "Reuse it in any level" },
  ];
  out.push({ label: "More", sub: more });
  return out;
}
function refreshActions(): void {
  renderToolbar();
  // object buttons over the level are for full screen, or when you turn them on; shape editing always needs Done
  const acts = terrainMode || !(edit || layout.full || settings.objectBar) ? [] : currentActions();
  let note = "";
  if (edit) {
    const n = edit.piecesCount;
    note = edit.selectionCount ? count(edit.selectionCount, edit.selMode) : (edit.tool === "cut" ? "Hover an edge" : `Click ${edit.selMode === "face" ? "a face" : "an edge"}`);
    if (edit.changedSinceEnter && n > 0) note += ` · ${count(n, "block")}`;
  }
  renderActionBar($("actionbar"), acts, note);
  const mh = $("mouseHint");
  const confirming = edit ? edit.modal : modal;
  const hints: [string, string][] = !level ? [] : confirming ? [["Click", "confirm"], ["Right-click", "cancel"]]
    : terrainMode ? [["Drag", "shape the ground"], ["Shift", "swap raise and lower"], ["[ ]", "size"]]
    : armedPrefab ? [["Click", "place"], ["Esc", "stop"]]
    : [["Click", "select"], ["Drag", !edit ? "box select" : edit.selMode === "face" ? "push or pull" : "move edge"], ["Right-click", "menu"]];
  mh.innerHTML = hints.map(([a, b]) => `<span><b>${a}</b>${b}</span>`).join("");
}

function contextActions(): Items {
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
      { label: "Focus", keys: "Num .", run: frameEdit },
      { label: "Done", keys: "Tab", run: () => exitEdit(true) },
    ];
  }
  const out: Items = currentActions();
  if (out.length) out.push("-");
  if (selected.size) out.push(
    { label: "Copy", keys: "Ctrl+C", run: copySelection },
    { label: "Hide", keys: "H", run: hideSelected },
    { label: "Show only these", keys: "Shift+H", run: isolate },
  );
  if (clipboard.length) out.push({ label: "Paste", keys: "Ctrl+V", run: paste });
  out.push("-", { label: "Test from here", keys: "Ctrl+Shift+T", run: () => doTest("here") });
  if (selected.size) out.push({ label: "Test this feature", run: () => doTest("feature") });
  if (view.hidden.size) out.push({ label: "Show all", keys: "Alt+H", run: unhideAll });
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
const FIELD_LABEL: Record<keyof GenParams, string> = { height: "Height", angle: "Lip angle (°)", length: "Length", width: "Width", slabs: "Slabs", thickness: "Slab thickness", deck: "Deck length", fill: "Solid underneath" };
function genParams(kind: GenKind): GenParams {
  try { return { ...GEN_DEFAULTS[kind], ...(JSON.parse(localStorage.getItem(`sauce-gen-${kind}`) ?? "{}") as Partial<GenParams>) }; } catch { return { ...GEN_DEFAULTS[kind] }; }
}
let genMaterial: "cube" | "concrete" = (localStorage.getItem("sauce-gen-material") as "cube" | "concrete") ?? "cube";
function showGenPanel(kind: GenKind): void {
  document.querySelector(".genpanel")?.remove();
  const p = genParams(kind);
  const el = document.createElement("section");
  el.className = "genpanel";
  const head = document.createElement("h3"), body = document.createElement("div"), made = note("");
  body.className = "sbody2";
  head.append(GEN_NAMES[kind]);
  const close = button("", () => { el.remove(); if (armedPrefab?.startsWith("gen:")) armPrefab(null); }, "Close");
  close.className = "quiet square"; close.innerHTML = icon("close", 14); close.setAttribute("aria-label", "Close");
  head.append(close);
  const changed = () => {
    try { localStorage.setItem(`sauce-gen-${kind}`, JSON.stringify(p)); } catch {}
    made.textContent = `Makes ${generate(kind, p).length} blocks`;
  };
  const put = (f: keyof GenParams, v: number | boolean) => { (p as unknown as Record<string, number | boolean>)[f] = v; changed(); };
  const numbers = GEN_FIELDS[kind].filter((f) => f !== "fill");
  body.append(
    stack(...numbers.map((f) => numberField({
      label: FIELD_LABEL[f], name: FIELD_LABEL[f], value: p[f] as number, min: f === "deck" ? 0 : f === "slabs" ? 1 : 0.01, max: f === "slabs" ? 200 : f === "angle" ? 180 : 1000,
      step: f === "slabs" ? 0.1 : f === "angle" ? 0.25 : 0.05, set: (v) => put(f, f === "slabs" ? Math.round(v) : v),
    }))),
    line("Material", dropdown([["cube", "Snow cube"], ["concrete", "Concrete"]], genMaterial, (v) => { genMaterial = v as "cube" | "concrete"; try { localStorage.setItem("sauce-gen-material", genMaterial); } catch {} }, "Material")),
    checkbox(FIELD_LABEL.fill, p.fill, (v) => put("fill", v)), made,
  );
  changed();
  el.append(head, body);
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
  const ticks = P.map(([x, y]) => `<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="1.8" fill="#4772b3"/>`).join("");
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><path d="${fill}" fill="#e9eef5"/><path d="${surf}" fill="none" stroke="#9fb3c8" stroke-width="2"/>${ticks}</svg>`;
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
  status(`Added ${GEN_NAMES[kind].toLowerCase()} (${count(objs.length, "block")}). Esc to stop placing.`);
}
extraGroups.push(() => ({
  name: "Build",
  items: (Object.keys(GEN_NAMES) as GenKind[]).map((k) => ({
    key: `gen:${k}`, label: GEN_NAMES[k], icon: genIcon(k),
    title: "Click to set up, then place",
    arm: () => { if (armedPrefab === `gen:${k}`) { armPrefab(null); document.querySelector(".genpanel")?.remove(); } else { armPrefab(`gen:${k}`); showGenPanel(k); } },
    drop: (e: PointerEvent) => placeGenerated(k, e),
  })),
}));

// ---------- My parts: save a selection, place it again in any level ----------
interface SavedPart { name: string; objects: LevelObject[]; created: number }
const PARTS_KEY = "sauce-parts-v1";
function loadParts(): SavedPart[] { try { return JSON.parse(localStorage.getItem(PARTS_KEY) ?? "[]") as SavedPart[]; } catch { return []; } }
function storeParts(parts: SavedPart[]): void {
  try { localStorage.setItem(PARTS_KEY, JSON.stringify(parts)); } catch { toast("Couldn't save parts. Storage may be full."); }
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
  const name = `Part ${parts.length + 1} (${count(objects.length, "object")})`;
  parts.push({ name, objects, created: Date.now() });
  storeParts(parts);
  status(`Saved "${name}" to My parts`);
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
async function exportParts(): Promise<void> {
  if (!loadParts().length) { toast("No saved parts yet."); return; }
  const bytes = new TextEncoder().encode(JSON.stringify({ sauceParts: 1, parts: loadParts() }, null, 1));
  try { await saveBytes(bytes, "my-parts.sauceparts.json", null, true); } catch (err) { toast(`Export failed: ${(err as Error).message}`); }
}
function importParts(): void {
  const f = document.createElement("input"); f.type = "file"; f.accept = ".json,application/json";
  f.onchange = async () => {
    const file = f.files?.[0]; if (!file) return;
    try {
      const data = JSON.parse(await file.text()) as { parts?: SavedPart[] };
      const ok = (data.parts ?? []).filter((p) => p && typeof p.name === "string" && Array.isArray(p.objects) && p.objects.every((o) => typeof o.prefab === "string" && o.position?.length === 3 && o.rotation?.length === 4 && o.scale?.length === 3));
      storeParts([...loadParts(), ...ok]);
      toast(`Imported ${count(ok.length, "part")}`);
    } catch { toast("Not a parts file."); }
  };
  f.click();
}
extraGroups.push(() => {
  const parts = loadParts();
  return {
    name: "My parts",
    items: parts.map((pt, i) => ({
      key: `part:${i}`, label: pt.name, glyph: "part",
      title: "Click then place, or drag into the level. Double-click to rename.",
      arm: () => armPrefab(armedPrefab === `part:${i}` ? null : `part:${i}`),
      drop: (e: PointerEvent) => placePart(String(i), e),
      extra: () => {
        const x = document.createElement("span"); x.className = "pdel"; x.innerHTML = icon("close", 12); x.title = "Delete";
        x.onclick = (ev) => { ev.stopPropagation(); if (confirm(`Delete "${pt.name}"?`)) { const ps = loadParts(); ps.splice(i, 1); storeParts(ps); } };
        x.ondblclick = (ev) => ev.stopPropagation();
        return x;
      },
    })),
  };
});
for (const id of ["paletteList", "shelfList"]) $(id).addEventListener("dblclick", (e) => {
  const it = (e.target as HTMLElement).closest<HTMLElement>(".pitem");
  const key = it?.dataset.prefab;
  if (!key?.startsWith("part:")) return;
  const i = Number(key.slice(5));
  const parts = loadParts();
  const name = (window.prompt?.("Part name", parts[i]?.name ?? "") ?? "").trim();
  if (name && parts[i]) { parts[i]!.name = name; storeParts(parts); }
});

// ---------- Terrain: brushes like the game's editor ----------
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
const terrainActive = () => terrainMode && !!level && !!terrain;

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
  if (mode === "paint" && !level.paint.layerIds.length) { toast("This level has no paint layers."); return; }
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
  status("Terrain changed");
});
window.addEventListener("keydown", (e) => {
  if (!terrainActive() || (e.target as HTMLElement)?.tagName === "INPUT") return;
  if (e.key === "[" || e.key === "]") { tset.size = Math.max(2, Math.min(200, Math.round(tset.size * (e.key === "]" ? 1.2 : 1 / 1.2)))); saveT(); renderTerrainBar(); if (layout.tab === "tool") scheduleProps(); drawBrush(); }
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
  status(`Slope ${dir > 0 ? "steeper" : "flatter"} by ${tset.slopeStep}${r.clipped ? ". Some ground hit the height limit." : ""}`);
}

const brushSize = () => numberField({ label: "Size", name: "Brush size", value: tset.size, min: 2, max: 200, step: 1, bar: true, set: (v) => { tset.size = v; saveT(); drawBrush(); } });
const brushAmount = () => numberField({ label: "Strength", name: "Brush strength", value: tset.amount, min: 0.02, max: 1, step: 0.02, bar: true, set: (v) => { tset.amount = v; saveT(); } });
const brushShape = () => dropdown([["soft", "Soft round"], ["hard", "Hard round"], ["square", "Soft square"]], tset.shape, (v) => { tset.shape = v as BrushShape; saveT(); drawBrush(); renderTerrainBar(); if (layout.tab === "tool") scheduleProps(); }, "Brush shape");
/** The brush settings in the bar above the level. */
function renderTerrainBar(): void {
  const again = () => { if (layout.tab === "tool") scheduleProps(); };
  const size = brushSize(), amount = brushAmount();
  for (const el of [size, amount]) el.addEventListener("pointerup", again);
  $("terrainBar").replaceChildren(size, amount, brushShape());
}
function terrainPanels(): HTMLElement[] {
  if (!level) return [note("No level open")];
  const layers = document.createElement("div"); layers.className = "layers";
  level.paint.layerIds.forEach((id, k) => {
    const [r, g, b] = layerColor(id);
    const el = button("", () => { tset.layer = k; tset.tool = "paint"; saveT(); renderToolbar(); renderProps(); }, `Texture ${id}`);
    el.innerHTML = `<i style="background:rgb(${r * 255},${g * 255},${b * 255})"></i>Layer ${k + 1}`;
    el.classList.toggle("on", tset.layer === k);
    layers.append(el);
  });
  const again = (el: HTMLElement) => { el.addEventListener("pointerup", renderTerrainBar); return el; };
  return [
    section("Brush", stack(again(brushSize()), again(brushAmount())), line("Shape", brushShape()), note("Shift swaps raise and lower. [ and ] change the size.")),
    section("Paint", level.paint.layerIds.length ? layers : note("This level has no paint layers.")),
    section("Whole slope",
      line("Step", numberField({ name: "Slope step", value: tset.slopeStep, min: 1, max: 500, step: 0.1, set: (v) => { tset.slopeStep = Math.max(1, Math.round(v)); saveT(); } })),
      checkbox("Move objects too", tset.moveObjects, (v) => { tset.moveObjects = v; saveT(); }),
      buttonRow(button("Steeper", () => slopeBy(1)), button("Flatter", () => slopeBy(-1)))),
  ];
}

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
  if (!level || !selected.size) { toast("Select something first."); return; }
  const pts: THREE.Vector3[] = [];
  for (const [i] of units().slice(0, 60)) snapPointsOfBox(view.points(level, i!), pts);
  pivotPick = pts;
  pivotDots.geometry.setFromPoints(pts);
  pivotDots.visible = true;
  hint("Click a yellow dot to set the pivot · Esc: cancel");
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
  status("Pivot set. Choose Median to go back.");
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
  hint(`Stretch ${fmt(d)} · length ${fmt(L0 + d)}${snapping() ? " · snap" : ""}`);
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
    hide: hideSelected, isolate, unhide: unhideAll, mirror: () => openMenu(lastMouse.x, lastMouse.y, mirrorItems()), wire: toggleWire, editShape: enterEdit, find: findAnything, full: toggleFull, addMenu: () => openMenu(lastMouse.x, lastMouse.y, menus.add!()),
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
  if (document.querySelector(".scrim")) {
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
  document.body.classList.toggle("no-mousehint", !settings.showMouseHint);
  rig.flySpeed = settings.moveSpeed;
  applyUiScale();
  if (!settings.hoverOutline) setHover(null);
}
rig.speedChanged = () => saveSettings();
function openSettings(): void {
  document.querySelector(".scrim")?.remove();
  const box = document.createElement("div"); box.className = "dialog settings";
  const save = () => { saveSettings(); applyInterfaceSettings(); };
  const close = showDialog(box, () => { renderKeys(); syncToolbar(); refreshActions(); placeGizmo(); }, () => !capturingKey);

  const PAGES = [["controls", "Controls", "controls"], ["shortcuts", "Shortcuts", "keyboard"], ["interface", "Interface", "interface"], ["editing", "Editing", "editing"]] as const;
  const draw = (keepScroll = true) => {
    const top = keepScroll ? box.querySelector(".sbody")?.scrollTop ?? 0 : 0;
    box.textContent = "";
    const nav = document.createElement("nav"); nav.innerHTML = "<h2>Preferences</h2>";
    for (const [id, name, ic] of PAGES) {
      const b = document.createElement("button"); b.innerHTML = icon(ic, 14); b.append(name); b.classList.toggle("on", settingsTab === id);
      b.onclick = () => { settingsTab = id; draw(false); };
      nav.append(b);
    }
    nav.append(Object.assign(document.createElement("span"), { className: "grow" }), button("Reset all settings", () => {
      if (!confirm("Reset all settings? Levels and parts are kept.")) return;
      Object.assign(settings, DEFAULT_SETTINGS()); save(); applyShade(); draw();
    }));
    const page = document.createElement("div"); page.className = "page";
    const head = document.createElement("header"); head.innerHTML = `<h3>${PAGES.find((p) => p[0] === settingsTab)![1]}</h3>`;
    const x = document.createElement("button"); x.className = "quiet square"; x.innerHTML = icon("close", 18); x.title = "Close"; x.setAttribute("aria-label", "Close"); x.onclick = close; head.append(x);
    const body = document.createElement("div"); body.className = "sbody";
    page.append(head, body); box.append(nav, page);

    const h = (t: string) => body.append(Object.assign(document.createElement("h4"), { textContent: t }));
    /** One setting: name, control, and (for keys) small reset and clear buttons. */
    const row = (label: string, input: HTMLElement, { tools, help, note }: { tools?: HTMLElement[]; help?: string; note?: string } = {}) => {
      const r = document.createElement("div"); r.className = tools ? "srow" : "srow plain";
      const name = Object.assign(document.createElement("span"), { textContent: label });
      if (help) name.append(Object.assign(document.createElement("small"), { textContent: help }));
      r.append(name, input);
      if (tools) { const t = document.createElement("span"); t.className = "tools"; t.append(...tools); r.append(t); }
      if (note) r.append(Object.assign(document.createElement("div"), { className: "note", textContent: note }));
      body.append(r);
    };
    const slider = (label: string, min: number, max: number, step: number, get: () => number, set: (v: number) => void, unit = "") => {
      const wrap = document.createElement("div"); wrap.className = "range";
      const inp = document.createElement("input"); inp.type = "range"; inp.min = String(min); inp.max = String(max); inp.step = String(step); inp.value = String(get());
      const out = Object.assign(document.createElement("span"), { textContent: `${get()}${unit}` });
      inp.oninput = () => { set(parseFloat(inp.value)); out.textContent = `${inp.value}${unit}`; save(); };
      wrap.append(inp, out);
      row(label, wrap);
    };
    const check = (label: string, get: () => boolean, set: (v: boolean) => void) => {
      const c = document.createElement("input"); c.type = "checkbox"; c.checked = get();
      c.onchange = () => { set(c.checked); save(); };
      row(label, c);
    };
    const select = (label: string, opts: [string, string][], get: () => string, set: (v: string) => void) => {
      const el = document.createElement("select");
      for (const [v, n] of opts) el.add(new Option(n, v));
      el.value = get();
      el.onchange = () => { set(el.value); save(); draw(); };
      row(label, el);
    };
    const number = (label: string, step: number, min: number, get: () => number, set: (v: number) => void, help?: string) => {
      const i = document.createElement("input"); i.type = "number"; i.step = String(step); i.min = String(min); i.value = String(get());
      i.onchange = () => { const v = parseFloat(i.value); if (Number.isFinite(v) && v >= min) { set(v); save(); } else i.value = String(get()); };
      row(label, i, { help });
    };
    /** A button that waits for the next key press. */
    const keyButton = (current: string, changed: boolean, onKey: (combo: string) => void) => {
      const b = document.createElement("button"); b.className = "keybtn" + (changed ? " changed" : "") + (current ? "" : " none");
      b.textContent = prettyCombo(current);
      b.onclick = () => {
        capturingKey = true;
        b.classList.add("wait"); b.textContent = "Press a key";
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
    const tool = (ic: IconName, title: string, fn: () => void) => { const b = document.createElement("button"); b.innerHTML = icon(ic, 14); b.title = title; b.setAttribute("aria-label", title); b.onclick = () => { fn(); save(); draw(); }; return b; };

    if (settingsTab === "controls") {
      select("Works like", LAYOUTS, () => settings.keymap, (v) => setKeymap(v as typeof settings.keymap));
      h("Camera");
      slider("Move speed", 5, 300, 5, () => settings.moveSpeed, (v) => { settings.moveSpeed = v; });
      slider("Look sensitivity", 0.2, 3, 0.1, () => settings.lookSens, (v) => { settings.lookSens = v; }, "×");
      slider("Orbit sensitivity", 0.2, 3, 0.1, () => settings.orbitSens, (v) => { settings.orbitSens = v; }, "×");
      slider("Zoom speed", 0.2, 3, 0.1, () => settings.zoomSpeed, (v) => { settings.zoomSpeed = v; }, "×");
      check("Invert look up/down", () => settings.invertY, (v) => { settings.invertY = v; });
      h(settings.keymap === "shredsauce" ? "Camera keys" : "Camera keys (hold right mouse)");
      for (const k of CAMERA_KEYS) {
        const cur = settings.camKeys[k.id] ?? k.def;
        const clash = CAMERA_KEYS.find((o) => o.id !== k.id && settings.camKeys[o.id] === cur)?.label;
        row(k.label, keyButton(cur, cur !== k.def, (c) => { settings.camKeys[k.id] = c; save(); }), {
          tools: cur !== k.def ? [tool("reset", "Reset to " + prettyCombo(k.def), () => { settings.camKeys[k.id] = k.def; })] : [],
          note: clash && `Same key as "${clash}"`,
        });
      }
    } else if (settingsTab === "shortcuts") {
      const keyOf = (a: KeyAction) => (a.id in settings.keys ? settings.keys[a.id]! : defaultsFor(a, settings.keymap)[0] ?? "");
      for (const group of ["General", "Objects", "Shape editing"] as const) {
        h(group);
        for (const a of ACTIONS.filter((x) => x.group === group)) {
          const cur = keyOf(a);
          const changed = a.id in settings.keys;
          const clash = cur ? ACTIONS.find((o) => o !== a && (o.ctx === a.ctx || o.ctx === "always" || a.ctx === "always") && keyOf(o) === cur) : undefined;
          const camClash = !!cur && settings.keymap === "shredsauce" && a.ctx !== "always" && Object.values(settings.camKeys).includes(cur);
          row(a.label, keyButton(cur, changed, (c) => { settings.keys[a.id] = c; save(); }), {
            tools: [...(changed ? [tool("reset", "Reset", () => { delete settings.keys[a.id]; })] : []), ...(cur ? [tool("close", "Clear", () => { settings.keys[a.id] = ""; })] : [])],
            note: clash ? `Same key as "${clash.label}"` : camClash ? "Overrides a camera key" : undefined,
          });
        }
      }
      const r = document.createElement("div"); r.className = "btnrow";
      r.append(button("Reset all shortcuts", () => {
        if (!confirm("Reset all shortcuts and camera keys?")) return;
        settings.keys = {}; settings.camKeys = { ...DEFAULT_SETTINGS().camKeys }; save(); draw();
      }));
      body.append(r);
    } else if (settingsTab === "interface") {
      select("Interface size", [["1", "100%"], ["1.15", "115%"], ["1.3", "130%"], ["1.5", "150%"]], () => String(settings.uiScale || 1), (v) => { settings.uiScale = parseFloat(v); });
      check("Outline on hover", () => settings.hoverOutline, (v) => { settings.hoverOutline = v; });
      check("Object buttons over the level", () => settings.objectBar, (v) => { settings.objectBar = v; });
      check("Mouse hints", () => settings.showMouseHint, (v) => { settings.showMouseHint = v; });
    } else {
      select("Axes", [["local", "Object"], ["global", "World"]], () => settings.orientation, (v) => { settings.orientation = v as "local" | "global"; });
      h("Snapping");
      number("Move step", 0.01, 0.001, () => settings.snap.move, (v) => { settings.snap.move = v; });
      number("Rotate step (°)", 1, 0.1, () => settings.snap.rotate, (v) => { settings.snap.rotate = v; });
      number("Scale step", 0.01, 0.001, () => settings.snap.scale, (v) => { settings.snap.scale = v; });
      h("Shape editing");
      number("Precision", 0.01, 0.005, () => settings.precision, (v) => { settings.precision = v; }, "Lower is sharper but uses more blocks");
      select("Start with", [["face", "Faces"], ["edge", "Edges"]], () => settings.selMode, (v) => { settings.selMode = v as "edge" | "face"; });
      h("Test in game");
      select("Start from", [["start", "Level start"], ["here", "Middle of the view"], ["feature", "Before the selected feature"]], () => settings.testFrom, (v) => { settings.testFrom = v as TestFrom; syncTestButton(); });
      number("Run-up length", 1, 1, () => settings.runUp, (v) => { settings.runUp = v; }, "When starting before a feature");
    }
    body.scrollTop = top;
  };
  draw();
}

// ---------- wire up ----------
$("btnUndo").onclick = () => undo(false);
$("btnRedo").onclick = () => undo(true);
$("btnTest").onclick = () => doTest();
$("btnTestMenu").onclick = (e) => testMenu(e.currentTarget as HTMLElement);
$("btnBrowse").onclick = doOpen;
document.body.classList.add("empty");
$("linkOpen").hidden = !FEATURES.openFromLink;
$("btnBrowse").classList.toggle("accent", !FEATURES.openFromLink); // the main way in when there's no link box
if (FEATURES.openFromLink) linkForm($<HTMLFormElement>("linkForm"));
else $("linkForm").onsubmit = (e) => e.preventDefault();
syncTestButton();
window.addEventListener("beforeunload", (e) => { if (dirty) { e.preventDefault(); e.returnValue = ""; } });

applyInterfaceSettings();
applyShade();
syncToolbar();
refreshActions();
buildPalette();
afterSelection();
void offerLast();

// Hooks for automated checks.
(window as unknown as { sauce: unknown }).sauce = {
  units, regroup, joinSelection, splitSelection, solids: view.solids,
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
