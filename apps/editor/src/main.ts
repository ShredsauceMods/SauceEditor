import * as THREE from "three";
import {
  readLevel, writeLevel, validateLevel, newObjectId, CONCRETE_TYPES,
  type Level, type LevelObject, type Vec3,
} from "@sauce/format";
import { CameraRig } from "./camera";
import { buildTerrain } from "./terrain";
import { LevelView } from "./levelView";
import { edgeLines, loadManifest, getManifest, getModel, displayName, iconUrl, isConcrete } from "./models";
import { toThreePos, fromThreePos, toThreeQuat, fromThreeQuat, unityEuler, unityQuatFromEuler, threeAxis } from "./coords";
import { History, clone, type TerrainSnap } from "./history";
import { heightBrush, paintBrush, slopeTerrain, refreshTerrainMesh, falloff, type BrushShape, type HeightMode } from "./terrainTools";
import { layerColor } from "./terrain";
import { openDialog, saveBytes, sendToTestSlot, fromBytes, type OpenedFile, fileHandle, rememberHandle } from "./io";
import { settings, saveSettings, DEFAULT_SETTINGS, type Tool } from "./settings";
import { saveRecovery, dropRecovery, listRecoveries, type Recovery } from "./recovery";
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
import { PointSnapper, snapPointsOfBox, topEdgePoints, stepSnap } from "./snapping";
import { Outliner, CATEGORIES } from "./outliner";
import { ViewWidget } from "./viewWidget";
import { EditSession, type EditCtx } from "./editMode";
import { EditMesh } from "./geom/editMesh";
import { compareShape } from "./geom/verify";
import { objectBox, boxToObject, buildEditMesh, commitMesh, planCommit, planJobs, boxesTouch, boxCorners8, type CommitCtx } from "./geom/shapeIO";
import { convexHull, clipPoints } from "./geom/hull";
import type { BoxOut } from "./geom/decompose";
import { packBox, solveAhead, stopSolving } from "./geom/jobs";
import { shapeMemory, type ShapeMem } from "./geom/shapeMemory";
import { meshOf, Solids, type Pose, type ShapeCell, type Solid } from "./solids";
import { generate, profile, GEN_DEFAULTS, type GenKind, type GenParams } from "./geom/generators";
import { ToolPanel, type Param, type ToolSpec, type Result, type Vals } from "./toolPanel";
import { makeBuildTools, type CutResult } from "./buildTools";
import { Groups, type Group } from "./groups";
import { findOrigin, remember, type Origin } from "./origin";
import { MAX_TREES, Trees } from "./trees";
import { keepCamera, keepOpen, lastCamera, lastOpen } from "./session";
import { MAX_OBJECTS, cleanObject, cleanPart, codeToPart, looksLikeCode, partToCode, partsFile, readPartsFile, type Part } from "./partsCodec";
import { dbAll, dbDelete, dbGet, dbSet } from "./store";
import { icon, type IconName } from "./icons";
import { renderActionBar, openMenu, openSearch, closeSearch, searchOpen, flatten, menuBar, tip, togglePopover, closePopover, type Action, type Items } from "./ui";
import { btn, checkField, fgroup, frow, numField, panel, pressing, scrubbing, selectField, textField, type NumField, type NumOpts } from "./fields";
import { AdjustPanel, paramRow } from "./adjust";
import { TERRAIN_HALF } from "./coords";

// ---------- DOM ----------
const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const canvas = $<HTMLCanvasElement>("canvas");
const viewportEl = $("viewport");
const adjust = new AdjustPanel(viewportEl);
const modeHint = $("modeHint");
const statusText = $("statusText");
const toastEl = $("toast");

let toastTimer = 0;

/**
 * In-app yes/no question, with Cancel as the default.
 * with one that returns a promise, which always counts as "yes". Cancel has the focus, so a stray
 * Enter never throws work away.
 */
let askOpen: ((v: boolean) => void) | null = null;
function ask(message: string, yes: string): Promise<boolean> {
  askOpen?.(false);
  return new Promise((resolve) => {
    const ov = document.createElement("div"); ov.id = "askOverlay";
    const box = document.createElement("div"); box.className = "askbox"; box.setAttribute("role", "alertdialog"); box.setAttribute("aria-modal", "true");
    const p = document.createElement("p"); p.id = "askText"; p.textContent = message; box.setAttribute("aria-labelledby", p.id);
    const row = document.createElement("div"); row.className = "askrow";
    const bNo = document.createElement("button"); bNo.textContent = "Cancel";
    const bYes = document.createElement("button"); bYes.textContent = yes; bYes.className = "primary";
    const done = (v: boolean) => { ov.remove(); askOpen = null; resolve(v); };
    bNo.onclick = () => done(false); bYes.onclick = () => done(true);
    ov.addEventListener("pointerdown", (e) => { if (e.target === ov) done(false); });
    row.append(bNo, bYes); box.append(p, row); ov.append(box); document.body.append(ov);
    askOpen = done;
    bNo.focus();
  });
}
/** A box to type in. Gives the text, or null when cancelled. */
function askText(o: { title: string; value?: string; yes?: string; lines?: number; placeholder?: string; readOnly?: boolean }): Promise<string | null> {
  askOpen?.(false);
  return new Promise((resolve) => {
    const ov = document.createElement("div"); ov.id = "askOverlay"; ov.dataset.typing = "1";
    const box = document.createElement("div"); box.className = "askbox"; box.setAttribute("role", "dialog"); box.setAttribute("aria-modal", "true");
    const p = document.createElement("p"); p.id = "askText"; p.textContent = o.title; box.setAttribute("aria-labelledby", p.id);
    const inp = document.createElement(o.lines ? "textarea" : "input") as HTMLInputElement | HTMLTextAreaElement;
    inp.className = "askinput"; inp.value = o.value ?? ""; inp.placeholder = o.placeholder ?? ""; inp.spellcheck = false; inp.setAttribute("aria-labelledby", p.id);
    if (inp instanceof HTMLTextAreaElement) inp.rows = o.lines!; else inp.maxLength = 60;
    inp.readOnly = !!o.readOnly;
    const row = document.createElement("div"); row.className = "askrow";
    const no = document.createElement("button"); no.textContent = o.readOnly ? "Close" : "Cancel";
    const yes = document.createElement("button"); yes.textContent = o.yes ?? "OK"; yes.className = "primary";
    const done = (v: boolean) => { ov.remove(); askOpen = null; resolve(v ? inp.value.trim() : null); };
    no.onclick = () => done(false); yes.onclick = () => done(true);
    ov.addEventListener("pointerdown", (e) => { if (e.target === ov) done(false); });
    row.append(no, yes); box.append(p, inp, row); ov.append(box); document.body.append(ov);
    askOpen = done; inp.focus(); inp.select();
  });
}
// Registered first, so no key reaches the level (or a dialog) behind the question.
window.addEventListener("keydown", (e) => {
  if (!askOpen) return;
  e.stopImmediatePropagation();
  if (e.key === "Escape") { e.preventDefault(); askOpen(false); return; }
  if (document.getElementById("askOverlay")?.dataset.typing) {
    if (e.key === "Enter" && !(e.target as HTMLElement).matches("textarea, button")) { e.preventDefault(); askOpen(true); }
    return;
  }
  if (e.key === "Tab" || e.key.startsWith("Arrow")) {
    e.preventDefault();
    const [no, yes] = document.querySelectorAll<HTMLButtonElement>(".askrow button");
    (document.activeElement === no ? yes : no)?.focus();
    return;
  }
  // Enter and Space press the focused button by themselves; everything else does nothing
  if (e.key !== "Enter" && e.key !== " ") e.preventDefault();
}, true);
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
scene.add(sun, sun.target);
const SUN_DIR = sun.position.clone().normalize();
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFShadowMap;
renderer.shadowMap.autoUpdate = false;
sun.shadow.mapSize.set(2048, 2048);
sun.shadow.radius = 2;
let shadowKey = "";
/** Keep the shadow area around what you're looking at; redraw it only when something moved. */
function updateShadows(): void {
  const on = settings.shadows && settings.viewMode === "color";
  if (sun.castShadow !== on) { sun.castShadow = on; shadowKey = ""; }
  if (!on) return;
  const dist = camera.position.distanceTo(rig.target);
  const half = 40 * 2 ** Math.ceil(Math.log2(Math.min(8, Math.max(1, dist / 45)))), cell = half / 4;
  const c = rig.target.clone().divideScalar(cell).round().multiplyScalar(cell);
  const key = `${c.x},${c.y},${c.z},${half},${view.version},${toolPanel.version},${groundVersion}`;
  if (key === shadowKey) return;
  shadowKey = key;
  sun.target.position.copy(c); sun.position.copy(c).addScaledVector(SUN_DIR, 900);
  const cam = sun.shadow.camera;
  cam.left = cam.bottom = -half * 1.5; cam.right = cam.top = half * 1.5; cam.near = 100; cam.far = 1700; cam.updateProjectionMatrix();
  sun.shadow.normalBias = half / 700; sun.shadow.bias = -0.0002;
  renderer.shadowMap.needsUpdate = true;
}
/** Goes up when the ground changes shape. */
let groundVersion = 0;
edgeLines.value = settings.edgeLines ? 1 : 0;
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

let edit: EditSession | null = null;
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
/** Draw only while something is going on: for a second after any input, and whenever the camera or the level changed. */
let awakeUntil = Infinity, seen = "";
const wake = () => { awakeUntil = Math.max(awakeUntil === Infinity ? 0 : awakeUntil, performance.now() + 1000); };
for (const t of ["pointermove", "pointerdown", "pointerup", "wheel", "keydown", "keyup", "resize", "focus", "change", "input", "paste"]) window.addEventListener(t, wake, { capture: true, passive: true });
new ResizeObserver(wake).observe(viewportEl);
renderer.setAnimationLoop((t) => {
  const dt = Math.min(0.1, (t - lastT) / 1000);
  lastT = t;
  rig.tick(dt);
  const now = `${[...camera.position.toArray(), ...camera.quaternion.toArray()].map((v) => v.toFixed(4)).join()},${view.version},${toolPanel.version},${groundVersion},${scene.children.length}`;
  if (now !== seen) { seen = now; wake(); }
  if (performance.now() > awakeUntil) return;
  if (stroke) terrainTick(dt);
  if (snapMarker.visible) snapMarker.scale.setScalar(camera.position.distanceTo(snapMarker.position) * 0.006);
  for (const k of knobs.children) k.scale.setScalar(camera.position.distanceTo(k.position) * 0.012);
  if (pivotMarker.visible) pivotMarker.scale.setScalar(camera.position.distanceTo(pivotMarker.position) * 0.008);
  toolPanel.place();
  updateShadows();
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
let clipIds: number[] = []; // where they came from, so pasted groups stay groups

const activeIndex = () => { let a = -1; for (const i of selected) a = i; return a; };
const title = () => (file?.meta?.title as string | undefined) || file?.name?.replace(/\.(zip|bin)$/i, "") || "level";

function markDirty(): void { dirty = true; refreshTop(); adjust.check(); scheduleLevelPanel(); scheduleRecovery(); }

const trees = new Trees(); scene.add(trees.group);
const groups = new Groups(() => level?.objects ?? []);
/** The group you double-clicked into: clicks pick its single objects until you click elsewhere. */
let insideGroup: string | null = null;
let origin: Origin = { mine: false, urlid: "" };
/** Every object id seen since the level was opened. New ids are never reused, so a new object can't
 *  inherit a deleted one's hidden, locked or group state. */
const usedIds = new Set<number>();
function newId(): number { const id = newObjectId(level!, usedIds); usedIds.add(id); return id; }
history.extra = () => { if (toolPanel.active) toolPanel.cancel(); return ({ selection: level ? selectedIds() : [], groups: groups.snapshot(), loose: [...view.solids.loose] }); };

// ---------- unsaved-work copies ----------
let recoveryKey = "", recoveryTimer = 0, recoveryWarned = false;
function scheduleRecovery(): void {
  if (recoveryTimer) return; // at most one copy every few seconds, even during nonstop editing
  recoveryTimer = window.setTimeout(async () => {
    recoveryTimer = 0;
    if (!level || !dirty) return;
    if (modal || gizmo.dragging || stroke || edit?.modal || settling) { scheduleRecovery(); return; }
    let bytes: Uint8Array;
    try { bytes = writeLevel(level); } catch { return; }
    keepTab(bytes);
    const ok = await saveRecovery({ key: recoveryKey, name: file?.name ?? "level.bin", title: title(), path: savedPath, meta: file?.meta ?? null, bytes, time: Date.now(), objects: level.objects.length, origin, groups: groups.snapshot() });
    if (!dirty) void dropRecovery(recoveryKey); // saved while this was being written
    else if (!ok && !recoveryWarned) { recoveryWarned = true; toast("Backups are off: browser storage is full or blocked. Save often.", 8000); }
  }, 4000);
}
/** Keep a copy for this tab, so a reload brings the level back. */
function keepTab(bytes: Uint8Array): void {
  if (level && file) void keepOpen({ file: { ...file, bytes: new Uint8Array() }, bytes, dirty, savedPath, handle: fileHandle(savedPath), recoveryKey, origin, groups: groups.snapshot() });
}
/** After a reload: the same level, with its unsaved changes and the same view. */
async function reopenTab(): Promise<boolean> {
  const l = await lastOpen();
  if (!l || level) return false;
  const cam = lastCamera();
  if (!(await openFile({ ...l.file, bytes: l.bytes }))) return false;
  savedPath = l.savedPath; rememberHandle(savedPath, l.handle);
  if (l.dirty) { if (l.origin) origin = l.origin; recoveryKey = l.recoveryKey; groups.restore(l.groups); markDirty(); }
  if (cam) rig.pose = cam;
  afterSelection();
  status(l.dirty ? "Back where you were. Not saved yet." : "Back where you were");
  return true;
}
window.addEventListener("pagehide", () => { if (level) keepCamera(rig.pose); });
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState !== "hidden" || !level) return;
  settle();
  keepCamera(rig.pose);
  if (dirty && !modal && !gizmo.dragging && !stroke && !unitDrag) try { keepTab(writeLevel(level)); } catch { /* the next copy will do */ }
});
function clearRecovery(): void { clearTimeout(recoveryTimer); recoveryTimer = 0; if (recoveryKey) void dropRecovery(recoveryKey); }
async function offerRecovery(): Promise<void> {
  const list = await listRecoveries();
  recoverable = list.length;
  document.getElementById("recoverBox")?.remove();
  const line = document.getElementById("btnRecover");
  if (line) { line.style.display = list.length ? "" : "none"; line.querySelector(".r")!.textContent = String(list.length); }
  if (!list.length || level || !showRecover) return;
  const box = document.createElement("div"); box.id = "recoverBox";
  for (const r of list) {
    const line = document.createElement("div"); line.className = "recrow";
    line.append(Object.assign(document.createElement("span"), { textContent: `${r.title} · ${r.objects.toLocaleString()} objects · ${new Date(r.time).toLocaleString()}` }));
    const open = document.createElement("button"); open.textContent = "Recover"; open.className = "b accent";
    open.onclick = () => recover(r);
    const drop = document.createElement("button"); drop.textContent = "Delete"; drop.className = "b";
    drop.onclick = async () => { if (await ask(`Delete unsaved "${r.title}"?`, "Delete")) { await dropRecovery(r.key); void offerRecovery(); } };
    line.append(open, drop); box.append(line);
  }
  document.querySelector("#dropHint .splash")?.append(box);
}
let recoverable = 0, showRecover = false;
async function recover(r: Recovery): Promise<void> {
  if (!(await openFile({ name: r.name, path: r.path, bytes: r.bytes, meta: r.meta }))) return;
  if (r.origin) origin = r.origin;
  if (r.groups) { groups.restore(r.groups); afterSelection(); }
  void dropRecovery(r.key);
  markDirty();
  toast("Recovered. Save to keep it.");
}

// ---------- open / save / test ----------
async function openFile(f: OpenedFile): Promise<boolean> {
  try {
    const lvl = readLevel(f.bytes);
    toolPanel.cancel(); groups.flush(); dropSettling();
    clearTimeout(recoveryTimer); recoveryTimer = 0;
    if (level && dirty) clearRecovery(); // you chose to open this one without saving
    recoveryKey = `r${Date.now()}`;
    level = lvl; file = f; savedPath = f.path; dirty = false;
    usedIds.clear(); for (const o of lvl.objects) usedIds.add(o.id);
    customPivot = null; dupRefs.clear(); insideGroup = null; clipIds = clipIds.map(() => 0);
    origin = { mine: false, urlid: "" };
    groups.list = [];
    void findOrigin(lvl, f.meta).then(async (o) => {
      if (level !== lvl) return;
      origin = o;
      groups.use([o.urlid && `u:${o.urlid}`, `f:${f.path ?? f.name}`]);
      if (!groups.list.length) await groups.load(); else groups.save();
      outliner.refresh(level, view, selected);
    });
    document.getElementById("recoverBox")?.remove();
    selected.clear(); history.clear(); view.hidden.clear(); view.locked.clear();
    $("dropHint").style.display = "none";
    syncToolbar(); renderProps(); refreshTop(); refreshActions();
    status("Loading…");
    if (terrain) { scene.remove(terrain); terrain.geometry.dispose(); }
    terrain = buildTerrain(lvl); groundVersion++;
    trees.load(lvl);
    paintTerrain();
    scene.add(terrain);
    await view.rebuild(lvl);
    view.setMode(settings.viewMode); view.setSolid(settings.solidShapes);
    const start = lvl.objects.find((o) => o.prefab === "Objects/PlayerStartPosition");
    const at = start ? toThreePos(start.position) : new THREE.Vector3(0, 400, -1000);
    rig.frame(at.clone().add(new THREE.Vector3(0, -10, 60)), 45);
    rig.orbitTo(1.12, Math.PI);
    afterSelection();
    syncToolbar();
    keepTab(f.bytes);
    status(`Opened ${f.name}`);
    return true;
  } catch (e) {
    toast(`Couldn't open ${f.name}: ${(e as Error).message}`, 6000);
    status("Open failed");
    return false;
  }
}

async function doOpen(): Promise<void> {
  if (dirty && !(await ask("Discard unsaved changes?", "Discard"))) return;
  const f = await openDialog();
  if (f) await openFile(f);
}

async function practiceBytes(): Promise<Uint8Array> {
  const r = await fetch("./practice.dat");
  if (!r.ok || !r.body) throw new Error("not found");
  return new Uint8Array(await new Response(r.body.pipeThrough(new DecompressionStream("gzip"))).arrayBuffer());
}
/** An empty slope to try the editor on, without the helper or a level of your own. */
async function openPractice(check = false): Promise<void> {
  if (check && dirty && !(await ask("Discard unsaved changes?", "Discard"))) return;
  try {
    await openFile({ name: "Practice", path: null, bytes: await practiceBytes(), meta: { title: "Practice", practice: true } });
  } catch { toast("Couldn't load the practice level. Try again."); }
}

const safeName = (s: string) => s.replace(/[^\p{L}\p{N} ._-]+/gu, "").trim() || "level";

async function doSave(askForPath: boolean): Promise<void> {
  settle();
  if (!level) return;
  if (edit) exitEdit(true);
  const fixed = checkShapes(), name = `${safeName(title())}.levelData.bin`;
  try {
    const bytes = writeLevel(level);
    const p = await saveBytes(bytes, name, savedPath, askForPath);
    if (p) savedPath = p;
    if (p) { dirty = false; clearRecovery(); keepTab(bytes); refreshTop(); groups.addKey(`f:${p}`); if (origin.mine) void remember(level, origin.urlid, origin.urlid || `f:${p}`); toast(`Saved ${p}${fixed}`); status("Saved"); }
  } catch (e) {
    toast(`Save failed: ${(e as Error).message}`, 6000);
  }
}

/** The website build puts the helper next to the editor. */
const HELPER_ZIP = "./SauceEditor-extension.zip";
type TestFrom = "start" | "here" | "feature";
const TEST_LABEL: Record<TestFrom, string> = { start: "Test in Game", here: "Test from Here", feature: "Test Selection" };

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
  settle();
  if (!level) return;
  if (edit) exitEdit(true);
  const fixed = checkShapes();
  if (from === "feature" && !selected.size) { toast("Select a feature first."); return; }
  const errors = validateLevel(level).filter((i) => i.severity === "error");
  if (errors.length && !(await ask(`This level has ${errors.length} problem(s), e.g. "${errors[0]!.message}". Test anyway?`, "Test anyway"))) return;
  let send: Level = level;
  const st = testStart(from);
  if (st) {
    const si = level.objects.findIndex((o) => o.prefab === "Objects/PlayerStartPosition");
    if (si < 0) { toast("No player start to move: testing from the start."); }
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
  if (r.needsHelper) {
    status(r.message);
    if (await ask(`${r.message} (Chrome or Edge). Unzip it, then at chrome://extensions turn on Developer mode and Load unpacked. Save and reload this page after.`, "Download helper")) window.open(HELPER_ZIP, "_blank", "noopener");
    return;
  }
  toast(r.message + fixed, 7000);
  status(r.ok ? "Sent to game" : r.message);
}
function testItems(): Items {
  const pick = (f: TestFrom) => () => { settings.testFrom = f; saveSettings(); syncTestButton(); void doTest(f); };
  return [
    { label: "From the Start", keys: shownKey("test"), run: pick("start"), words: "test play" },
    { label: "From Here", keys: shownKey("testHere"), run: pick("here"), title: "Middle of your view", words: "test play" },
    { label: `Before the Selection (${settings.runUp} m)`, run: pick("feature"), words: "test play feature" },
    "-",
    { label: "Run-Up Length…", run: async () => { const v = parseFloat((await askText({ title: "Run-up (meters)", value: String(settings.runUp) })) ?? ""); if (v > 0) { settings.runUp = v; saveSettings(); } } },
  ];
}
function syncTestButton(): void {
  $("btnTest").querySelector("span")!.textContent = TEST_LABEL[settings.testFrom];
  tip($("btnTest"), "", shownKey(settings.testFrom === "here" ? "testHere" : "test"));
}

// ---------- drags ----------
// The browser's own drag (of text, links or pictures) would cut one of ours off halfway.
window.addEventListener("dragstart", (e) => e.preventDefault(), true);
/** The mouse button being held, or -1, and what it was pressed on. */
let held = -1, heldOn: EventTarget = canvas;
/** Finish a drag whose release never reached the page. */
function letGo(e: PointerEvent): void {
  const button = held; held = -1;
  if (button >= 0) heldOn.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, cancelable: true, pointerId: e.pointerId, pointerType: e.pointerType, isPrimary: true, button, buttons: 0, clientX: lastMouse.x, clientY: lastMouse.y }));
}
window.addEventListener("pointerdown", (e) => { if (held < 0) { held = e.button; heldOn = e.target ?? canvas; } }, true);
window.addEventListener("pointerup", (e) => { if (!e.buttons) held = -1; }, true);
window.addEventListener("pointercancel", letGo, true);
window.addEventListener("pointermove", (e) => { if (held >= 0 && e.pointerType === "mouse" && !e.buttons) letGo(e); }, true);

const withFiles = (e: DragEvent) => !!e.dataTransfer?.types.includes("Files");
viewportEl.addEventListener("dragover", (e) => { if (!withFiles(e)) return; e.preventDefault(); $("dropHint").classList.add("drag"); $("dropHint").classList.toggle("over", !!level); $("dropHint").style.display = "grid"; });
const hideDrop = () => { $("dropHint").classList.remove("drag"); if (level) $("dropHint").style.display = "none"; };
viewportEl.addEventListener("dragleave", (e) => { if (!viewportEl.contains(e.relatedTarget as Node | null)) hideDrop(); });
// a file let go next to the view must not replace the page (and your level) with that file
for (const t of ["dragover", "drop"] as const) window.addEventListener(t, (e) => { if (!viewportEl.contains(e.target as Node)) { e.preventDefault(); if (e.dataTransfer) e.dataTransfer.dropEffect = "none"; } });
viewportEl.addEventListener("drop", async (e) => {
  e.preventDefault();
  hideDrop();
  const f = e.dataTransfer?.files?.[0];
  if (!f) return;
  const all = [...e.dataTransfer!.files]; if (all.some((x) => MODEL_FILES.test(x.name))) { await importModel(all); return; }
  if (/\.(saucepart|json)$/i.test(f.name)) { await importParts(await f.text()); return; }
  if (dirty && !(await ask("Discard unsaved changes?", "Discard"))) return;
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
function surfaceAt(e: { clientX: number; clientY: number }, exclude?: Set<number>): { point: THREE.Vector3; normal: THREE.Vector3; index?: number } | null {
  if (!level) return null;
  const r = rayFrom(e);
  const obj = view.pick(r, level, { exclude, includeLocked: true });
  let ter: { point: THREE.Vector3; normal: THREE.Vector3 } | null = null;
  if (terrain) {
    const h = r.intersectObject(terrain, false)[0];
    if (h) ter = { point: h.point, normal: h.face ? h.face.normal.clone().transformDirection(terrain.matrixWorld) : new THREE.Vector3(0, 1, 0) };
  }
  if (obj && (!ter || obj.point.distanceTo(r.ray.origin) < ter.point.distanceTo(r.ray.origin))) return { point: obj.point, normal: obj.normal ?? new THREE.Vector3(0, 1, 0), index: obj.index };
  return ter;
}
rig.pickPoint = (x, y) => surfaceAt({ clientX: x, clientY: y })?.point ?? null;
rig.shiftTaken = (c) => (edit ? c === "KeyS" || c === "KeyE" : c === "KeyD");
rig.keysBlocked = () => !!askOpen || !!modal || !!edit?.modal || gizmo.dragging;

const lastMouse = new THREE.Vector2();
window.addEventListener("pointermove", (e) => lastMouse.set(e.clientX, e.clientY), { capture: true });
const keysDown = new Set<string>();
window.addEventListener("keyup", (e) => { keysDown.delete(e.code); if (e.key === "Control") { applyGizmoSnap(); if (modal) updateModal(); } });
window.addEventListener("blur", () => keysDown.clear());
const ctrlHeld = () => keysDown.has("ControlLeft") || keysDown.has("ControlRight");
/** Snapping is on when the toggle is on, or flipped by holding Ctrl. */
const snapping = () => settings.snap.enabled !== ctrlHeld();

// ---------- shapes made of many blocks count as one object ----------
/** One thing you can select: an object, or a shape with all its blocks. */
interface Unit { idx: number[]; solid: Solid | null }
/** Adds the rest of each shape's blocks, right after the first one. */
function wholeShapes(idx: Iterable<number>): number[] {
  const out = new Set<number>();
  for (const i of idx) { const s = level && view.solidAt(level, i); if (!s) { out.delete(i); out.add(i); } else for (const m of view.solids.members(s)) { out.delete(m); out.add(m); } }
  return [...out];
}
function unitsOf(idx: Iterable<number>): Unit[] {
  const by = new Map<Solid, Unit>(), out: Unit[] = [];
  for (const i of idx) {
    const s = level && view.solidAt(level, i);
    if (!s) { out.push({ idx: [i], solid: null }); continue; }
    const u = by.get(s);
    if (u) u.idx.push(i); else { const n = { idx: [i], solid: s }; by.set(s, n); out.push(n); }
  }
  return out;
}
const unitCount = () => (view.solids.on && view.solids.list.length ? unitsOf(selected).length : selected.size);
/** Middle, turn and size of a unit. An object's middle is its position. */
function poseOfUnit(u: Unit): Pose {
  if (u.solid) return u.solid.pose();
  const o = level!.objects[u.idx[0]!]!;
  return { center: toThreePos(o.position), q: toThreeQuat(o.rotation).normalize(), size: view.localBox(o.prefab)?.getSize(new THREE.Vector3()).multiply(new THREE.Vector3(...o.scale)) ?? new THREE.Vector3() };
}
const pointsOf = (u: Unit): THREE.Vector3[] => (u.solid ? u.solid.points() : view.corners(level!, u.idx[0]!));
/** The turn of the last selected thing: arrows and scaling follow it. */
function activeTurn(): THREE.Quaternion {
  const a = activeIndex();
  if (!level || a < 0) return new THREE.Quaternion();
  return view.solidAt(level, a)?.pose().q ?? toThreeQuat(level.objects[a]!.rotation).normalize();
}
/** A resized shape whose blocks are being worked out in the background. Until then it's drawn stretched. */
let settling: { finish: () => void; units: Unit[] } | null = null;
/** Finish it now: something is about to use the level. */
function settle(): void { const s = settling; if (!s) return; settling = null; stopSolving(); s.finish(); }
function dropSettling(): void { if (!settling) return; stopSolving(); for (const u of settling.units) if (u.solid) u.solid.stretch = null; settling = null; }
function settleSoon(units: Unit[], finish: () => void): void {
  const jobs: ReturnType<typeof planJobs> = [];
  for (const u of units) {
    const s = u.solid;
    if (!s?.stretch) continue;
    const mesh = meshOf(s.cells(), u.idx, styleIn(s));
    editStatics = staticsNear(mesh.verts, new Set(u.idx));
    jobs.push(...planJobs(planCommit(mesh, u.idx, commitCtx())));
    editStatics = [];
  }
  const me = (settling = { units, finish });
  const go = () => { if (settling === me) settle(); };
  solveAhead(jobs, go, Math.max(300, 900 / Math.max(1, jobs.length)));
  setTimeout(go, 5000);
}
for (const t of ["pointerdown", "keydown", "wheel"] as const) window.addEventListener(t, (e) => { if (settling && !(e instanceof WheelEvent && e.target === canvas) && !(e instanceof KeyboardEvent && (["Shift", "Control", "Alt", "Meta"].includes(e.key) || Object.values(settings.camKeys).includes(e.code)))) settle(); }, true);
/** The look of a shape's parts, taken from its blocks. */
const styleIn = (solid: Solid) => (st: number) => { const o = level!.objects.find((x) => x.id === solid.ids[Math.max(0, solid.mem.styles.indexOf(st))])!; return { prefab: o.prefab, color: o.color, concreteType: o.concreteType }; };
/** Turn a changed shape into blocks and take over from the old ones. Returns the new objects. */
function solveShape(cells: ShapeCell[], idx: number[], solid: Solid, frame: THREE.Quaternion, limit = 450, seed = 0): LevelObject[] {
  const styleOf = styleIn(solid);
  const mesh = meshOf(cells, idx, styleOf);
  editStatics = staticsNear(mesh.verts, new Set(idx));
  const r = commitMesh(mesh, idx, { ...commitCtx(), refRotation: () => frame, limit, seed });
  editStatics = [];
  const added = r.add.map((a) => boxToObject(a.box, a.style, view.localBox(a.style.prefab) ?? unitBox, newId()));
  r.remember(added.map((o) => objectBox(o, view.localBox(o.prefab) ?? unitBox)));
  return added;
}
const checked = new WeakMap<Solid, { key: string; bad: boolean }>();
/** Do the blocks of a shape look like the shape? The editor draws the shape, but the game gets the blocks. */
function offShape(s: Solid, idx = view.solids.members(s)): boolean {
  if (!level || s.stretch) return false;
  const key = s.place.elements.map((v) => v.toFixed(3)).join(), had = checked.get(s);
  if (had?.key === key) return had.bad;
  const mesh = meshOf(s.cells(), idx, styleIn(s)), m = compareShape(mesh, idx.map((i) => objectBox(level!.objects[i]!, view.localBox(level!.objects[i]!.prefab) ?? unitBox)), terrainHeight);
  const bad = m.out > Math.max(0.05, settings.precision, s.mem.eps ?? 0) * 1.3 + 0.005 || m.hole > 0.02 || m.lip > 0.004;
  checked.set(s, { key, bad });
  return bad;
}
/** Before a level leaves the editor: redo shapes whose blocks came out different. Returns a note for the message. */
function checkShapes(): string {
  if (!level) return "";
  settle();
  const off = view.solids.list.filter((s) => offShape(s));
  if (!off.length) return "";
  const open = (list: Solid[]): Unit[] => list.map((s) => ({ idx: view.solids.members(s), solid: s })).filter((u) => !u.idx.some((i) => view.isLocked(level!, i)));
  const units = open(off);
  if (units.length) {
    history.push("Fix blocks", level.objects);
    // still not right? another starting point gives another answer
    for (let go = 0, list = units; go < 4 && list.length; go++, list = open(view.solids.list.filter((s) => offShape(s)))) {
      for (const u of list) u.solid!.stretch = new THREE.Matrix4();
      rebuildStretched(list, true, go);
    }
    markDirty();
  }
  const left = view.solids.list.filter((s) => offShape(s)).length;
  if (left) toast(`${left} shape${left > 1 ? "s" : ""} may look different in the game. Shift+Z shows the real blocks.`, 9000);
  return units.length > left ? ` · fixed the blocks of ${units.length - left} shape${units.length - left > 1 ? "s" : ""}` : "";
}
/** Did moving this shape uncover something: a block that used to stick out under the snow, or a side that was never built there? */
function uncovered(u: Unit & { q: THREE.Quaternion; center: THREE.Vector3 }): boolean {
  const s = u.solid!, now = s.pose(), h = (p: THREE.Vector3) => p.y - (terrainHeight(p.x, p.z) ?? -Infinity);
  const back = (p: THREE.Vector3) => p.clone().sub(now.center).applyQuaternion(now.q.clone().invert()).applyQuaternion(u.q).add(u.center);
  return s.points().some((p) => h(back(p)) < -0.01 && h(p) > 0.01) || offShape(s, u.idx);
}
/** Resized shapes get new blocks, so slopes stay smooth. Selects the result. */
function rebuildStretched(units: Unit[], quiet = false, seed = 0): void {
  if (!level) return;
  const gone = new Set<number>(), fresh: LevelObject[] = [], keep = new Set(selectedIds());
  for (const u of units) {
    const s = u.solid;
    if (!s?.stretch) continue;
    const picked = !quiet || u.idx.some((i) => selected.has(i)), frame = s.pose().q, added = solveShape(s.cells(), u.idx, s, frame, 450, seed);
    s.stretch = null;
    if (!added.length) continue;
    s.ids.forEach((id) => { gone.add(id); keep.delete(id); });
    groups.replaced(s.ids, added.map((o) => o.id));
    fresh.push(...added); if (picked) added.forEach((o) => keep.add(o.id));
  }
  level.objects = [...fresh, ...level.objects.filter((o) => !gone.has(o.id))];
  selected.clear();
  level.objects.forEach((o, i) => { if (keep.has(o.id)) selected.add(i); });
  view.solids.sync(level);
  view.rebuild(level).then(afterSelection);
}
/** Work out the blocks of the selected shapes again (or of all shapes), for ones made by an older version. */
function rebuildBlocks(): void {
  if (!level) return;
  settle();
  const picked = unitsOf(selected).filter((u) => u.solid), units = picked.length ? picked : unitsOf(view.solids.list.flatMap((s) => view.solids.members(s))).filter((u) => !u.idx.some((i) => view.isLocked(level!, i)));
  if (!units.length) { toast("No reshaped blocks here."); return; }
  history.push("Rebuild blocks", level.objects);
  const was = units.reduce((n, u) => n + u.idx.length, 0), n0 = level.objects.length;
  for (const u of units) u.solid!.stretch = new THREE.Matrix4();
  status(`Rebuilding ${units.length}…`);
  settleSoon(units, () => { rebuildStretched(units); markDirty(); refreshActions(); status(`Rebuilt ${units.length}: ${was} blocks became ${was + level!.objects.length - n0}`); });
}
/** Many blocks become one shape. The blocks stay as they are. */
function joinShape(): void {
  if (!level) return;
  const units = unitsOf(selected).filter((u) => u.solid || (isBox(level!.objects[u.idx[0]!]!.prefab) && view.localBox(level!.objects[u.idx[0]!]!.prefab)));
  if (units.length < 2) { toast("Select 2 or more blocks."); return; }
  if (units.reduce((n, u) => n + u.idx.length, 0) > 400) { toast("That's too many blocks for one shape. Group them instead."); return; }
  const frame = activeTurn(), looks: string[] = [], boxes: { box: BoxOut; style: number }[] = [], cells: ShapeMem["cells"] = [];
  const look = (o: LevelObject) => { const k = JSON.stringify([o.prefab, o.color, o.concreteType]); let i = looks.indexOf(k); if (i < 0) i = looks.push(k) - 1; return i; };
  history.push("Join shapes", level.objects);
  for (const u of units) {
    const objs = u.idx.map((i) => level!.objects[i]!), bx = objs.map((o) => objectBox(o, view.localBox(o.prefab)!));
    objs.forEach((o, k) => { view.solids.loose.delete(Solids.looseKey(o)); boxes.push({ box: bx[k]!, style: look(o) }); });
    const list = u.solid ? u.solid.cells().map((c) => ({ ...c, style: look(level!.objects.find((o) => o.id === u.solid!.ids[Math.max(0, u.solid!.mem.styles.indexOf(c.style))])!) }))
      : (() => { const m = new EditMesh(), o = objs[0]!; m.addCell(boxCorners8(bx[0]!), [0], { prefab: o.prefab, color: null, concreteType: 0 }); m.rebuild(); return [{ pts: m.cells[0]!.v.map((i) => m.verts[i]!), loops: m.cells[0]!.loops!.map((l) => l.map((i) => m.cells[0]!.v.indexOf(i))), style: look(o) }]; })();
    for (const c of list) cells.push({ v: c.pts.flatMap((p) => p.toArray()), loops: c.loops, style: c.style });
  }
  boxes.sort((a, b) => b.box.size.x * b.box.size.y * b.box.size.z - a.box.size.x * a.box.size.y * a.box.size.z);
  shapeMemory.add({ boxes: boxes.map((b) => packBox(b.box)), styles: boxes.map((b) => b.style), cells, frame: frame.toArray() });
  saveLoose();
  redoShapes(); markDirty();
  status(`Joined ${units.length} into one shape`);
}
function splitShape(): void {
  if (!level) return;
  const us = unitsOf(selected).filter((u) => u.solid);
  if (!us.length) { toast("Select a reshaped block first."); return; }
  history.push("Split shape", level.objects);
  for (const u of us) for (const i of u.idx) view.solids.loose.add(Solids.looseKey(level.objects[i]!));
  saveLoose();
  redoShapes(); markDirty();
  status(`Split into ${us.reduce((n, u) => n + u.idx.length, 0)} blocks`);
}
/** Which blocks form shapes changed: look again. */
function redoShapes(): void { if (!level) return; view.solids.list.splice(0).forEach((s) => view.solids.forget(s)); view.rebuild(level).then(afterSelection); }
const saveLoose = () => void dbSet("groups", "loose", [...view.solids.loose].slice(-5000));
void dbGet<string[]>("groups", "loose").then((l) => { if (Array.isArray(l)) l.forEach((k) => view.solids.loose.add(k)); });

// ---------- groups ----------
/** Add the rest of each object's group (what was clicked stays last, so it's the active one). */
function withGroups(idx: number[]): number[] {
  if (!level) return idx;
  idx = wholeShapes(idx);
  const hitGroups = new Set(idx.map((i) => groups.of(level!.objects[i]!.id)).filter((g): g is Group => !!g));
  if (insideGroup) { if ([...hitGroups].some((g) => g.id === insideGroup) && hitGroups.size === 1) return idx; insideGroup = null; }
  if (!hitGroups.size) return idx;
  const ids = new Set([...hitGroups].flatMap((g) => g.members)), given = new Set(idx);
  return [...level.objects.map((_, i) => i).filter((i) => !given.has(i) && ids.has(level!.objects[i]!.id) && selectable(i)), ...idx];
}
const selectedGroups = () => (level ? [...new Set(selectedIds().map((id) => groups.of(id)).filter((g): g is Group => !!g))] : []);
async function groupSelection(): Promise<void> {
  if (!level || unitCount() < 2) { toast("Select 2 or more objects."); return; }
  const n = unitCount();
  history.push("Group", level.objects);
  const g = groups.make(selectedIds());
  refreshTop(); afterSelection();
  status(`Grouped ${n}. Double-click picks one object.`);
}
function ungroupSelection(gs = selectedGroups()): void {
  if (!level) return;
  if (!gs.length) { toast("No group selected."); return; }
  history.push("Ungroup", level.objects);
  groups.remove(gs); insideGroup = null;
  refreshTop(); afterSelection();
  status("Ungrouped");
}
async function renameGroup(g: Group): Promise<void> {
  const name = await askText({ title: "Group name", value: g.name });
  if (!name || !level || !groups.list.some((x) => x.id === g.id)) return;
  const now = groups.list.find((x) => x.id === g.id)!;
  groups.rename(now, name); afterSelection();
}
function groupMenu(g: Group, x: number, y: number): void {
  const ids = groups.live(g), pick = () => setSelection(level!.objects.map((_, i) => i).filter((i) => ids.includes(level!.objects[i]!.id)));
  const hid = ids.every((id) => view.hidden.has(id)), lock = ids.every((id) => view.locked.has(id));
  openMenu(x, y, [
    { icon: "choose" as const, label: "Select", run: pick }, { icon: "rename" as const, label: "Rename…", run: () => void renameGroup(g) },
    { icon: hid ? "show" as const : "hide" as const, label: hid ? "Show" : "Hide", run: () => setHidden(ids, !hid) }, { icon: lock ? "unlock" as const : "lock" as const, label: lock ? "Unlock" : "Lock", run: () => setLocked(ids, !lock) },
    "-", { icon: "part" as const, label: "Save to My Parts…", run: () => { pick(); void saveAsPart(g.name); } }, { icon: "ungroup" as const, label: "Ungroup", run: () => ungroupSelection([g]) },
  ]);
}

// ---------- selection ----------
type SelMode = "set" | "add" | "toggle" | "remove";
function setSelection(indices: Iterable<number>, mode: SelMode = "set"): void {
  if (settling) { const ids = [...indices].map((i) => level?.objects[i]?.id); settle(); indices = level ? ids.map((id) => level!.objects.findIndex((o) => o.id === id)).filter((i) => i >= 0) : []; }
  toolPanel.cancel(); adjust.hide();
  if (edit) exitEdit(true);
  if (mode === "set") selected.clear();
  if (mode === "toggle") { const all = [...indices]; indices = all.length && all.every((i) => !selected.has(i)) ? wholeShapes(all) : all; }
  else indices = wholeShapes(indices);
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
  adjust.check();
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
  if (toolPanel.active) { setHover(null); if (e.target === canvas && !rig.busy) toolPanel.pointerMove(e); return; }
  if (edit) { if (e.target === canvas || edit.modal) edit.pointerMove(e); return; }
  if (armedPrefab) { setHover(null); drawPlaceGhost(e.target === canvas ? e : null); return; }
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
    if (!hit) { insideGroup = null; if (mode === "set") setSelection([]); return; }
    const whole = withGroups([hit.index]);
    if (mode === "toggle" && selected.has(hit.index)) setSelection(whole, "remove"); else setSelection(whole, mode === "toggle" ? "add" : mode);
    pickedForTool();
    return;
  }
  const x0 = Math.min(start.x, e.clientX), x1 = Math.max(start.x, e.clientX);
  const y0 = Math.min(start.y, e.clientY), y1 = Math.max(start.y, e.clientY);
  const inside: number[] = [];
  const camDir = new THREE.Vector3(); camera.getWorldDirection(camDir);
  level.objects.forEach((o, i) => {
    if (view.isHidden(level!, i) || view.isLocked(level!, i)) return;
    const c = view.corners(level!, i);
    const pts = (c.length ? c : [toThreePos(o.position)]).filter((p) => p.clone().sub(camera.position).dot(camDir) > 0.1);
    if (!pts.length) return;
    // selected when the box holds its middle, or a good part of what you can see of it
    if (pts.length === (c.length || 1)) {
      const m = toScreen(view.center(level!, i));
      if (m.x >= x0 && m.x <= x1 && m.y >= y0 && m.y <= y1) { inside.push(i); return; }
    }
    const sc = pts.map(toScreen);
    const ax = Math.min(...sc.map((q) => q.x)), bx = Math.max(...sc.map((q) => q.x)), ay = Math.min(...sc.map((q) => q.y)), by = Math.max(...sc.map((q) => q.y));
    const ox = Math.min(bx, x1) - Math.max(ax, x0), oy = Math.min(by, y1) - Math.max(ay, y0);
    if (ox > 0 && oy > 0 && (ox * oy) / Math.max(1, (bx - ax) * (by - ay)) >= 0.3) inside.push(i);
  });
  setSelection(withGroups(inside), mode);
  pickedForTool();
});
canvas.addEventListener("dblclick", (e) => {
  if (!level || edit || modal || toolPanel.active || armedPrefab || rtab === "terrain" || e.altKey) return;
  const hit = view.pick(rayFrom(e), level), g = hit && groups.of(level.objects[hit.index]!.id);
  if (!hit || !g || groups.live(g).length < 2) return;
  insideGroup = g.id;
  setSelection([hit.index]);
  status(`Inside "${g.name}"`);
});

// ---------- placing new objects ----------
function armPrefab(prefab: string | null): void {
  if (prefab) { toolPanel.cancel(); waitForPick(null); }
  armedPrefab = prefab;
  document.querySelectorAll(".pitem").forEach((el) => el.classList.toggle("armed", (el as HTMLElement).dataset.prefab === prefab));
  canvas.style.cursor = prefab ? "crosshair" : "";
  const what = !prefab ? "" : prefab.startsWith("gen:") ? GEN_NAMES[prefab.slice(4) as GenKind] : prefab.startsWith("part:") ? parts.find((p) => p.key === prefab.slice(5))?.name ?? "part" : displayName(prefab);
  status(prefab ? `Click to place ${what} · Esc to stop` : "");
  if (prefab && !prefab.includes(":")) void getModel(prefab);
  placeHint();
  if (!prefab) drawPlaceGhost(null);
  placeGizmo(); // the arrows step aside while placing, so they can't swallow a click
  if (!prefab || !prefab.startsWith("gen:")) document.querySelector(".genpanel")?.remove();
}

/** Where a new object goes for a point under the cursor: resting on the surface, not sunk into it. */
function placePose(prefab: string, e: { clientX: number; clientY: number }): { position: THREE.Vector3; q: THREE.Quaternion; scale: Vec3 } | null {
  const hit = surfaceAt(e);
  if (!hit || !level) return null;
  const point = hit.point.clone();
  if (snapping() && settings.snap.mode === "grid") { point.x = stepSnap(point.x, settings.snap.move); point.z = stepSnap(point.z, settings.snap.move); }
  const scale = [...(getManifest()?.prefabs[prefab]?.defaultScale ?? [1, 1, 1])] as Vec3;
  const up = new THREE.Vector3(0, 1, 0);
  const on = hit.index === undefined ? null : level.objects[hit.index]!;
  const onBlock = !!on && isBox(on.prefab);
  const n = isBox(prefab) || hit.normal.y > 0.2 ? hit.normal.clone().normalize() : up;
  let q = new THREE.Quaternion();
  if (settings.placeUpright) { if (onBlock) { const f = new THREE.Vector3(0, 0, 1).applyQuaternion(toThreeQuat(on!.rotation)); f.y = 0; if (f.lengthSq() > 1e-4) q.setFromUnitVectors(new THREE.Vector3(0, 0, 1), f.normalize()); } }
  else if (onBlock) q = toThreeQuat(on!.rotation).normalize(); // line up with the block it goes on
  else q.setFromUnitVectors(up, hit.normal.y > 0.2 ? hit.normal : up);
  const lb = view.localBox(prefab);
  if (isBox(prefab) && lb) {
    const s = new THREE.Vector3(...scale), half = lb.getSize(new THREE.Vector3()).multiply(s).multiplyScalar(0.5);
    const reach = [0, 1, 2].reduce((a, k) => a + Math.abs(new THREE.Vector3().setComponent(k, 1).applyQuaternion(q).dot(n)) * half.getComponent(k), 0);
    const center = point.addScaledVector(n, reach);
    return { position: center.sub(lb.getCenter(new THREE.Vector3()).multiply(s).applyQuaternion(q)), q, scale };
  }
  return { position: point, q, scale };
}
function placeHint(): void {
  if (armedPrefab && !armedPrefab.includes(":")) hint(`Click to place · U: ${settings.placeUpright ? "upright" : "tilted"} · Esc to stop`);
  else if (!modal && !edit) hint(null);
}
const placeGhost = new THREE.LineSegments(new THREE.EdgesGeometry(new THREE.BoxGeometry(1, 1, 1)), new THREE.LineBasicMaterial({ color: 0x7ee787, depthTest: false, transparent: true }));
placeGhost.renderOrder = 1000; placeGhost.visible = false; scene.add(placeGhost);
/** Outline showing exactly where a click would put the object. */
function drawPlaceGhost(e: { clientX: number; clientY: number } | null): void {
  placeGhost.visible = false;
  if (!e || !armedPrefab || armedPrefab.includes(":")) return;
  const lb = view.localBox(armedPrefab), p = lb && placePose(armedPrefab, e);
  if (!lb || !p) return;
  const b = objectBox({ position: fromThreePos(p.position), rotation: fromThreeQuat(p.q), scale: p.scale } as LevelObject, lb);
  placeGhost.position.copy(b.center); placeGhost.quaternion.copy(b.q); placeGhost.scale.copy(b.size);
  placeGhost.visible = true;
}

/** While dragging an object in from the shelf: show where it would land. */
function previewDrop(prefab: string | null, e: { clientX: number; clientY: number }): void {
  const was = armedPrefab;
  if (prefab && !prefab.includes(":")) void getModel(prefab);
  armedPrefab = prefab;
  try { drawPlaceGhost(prefab && level && document.elementFromPoint(e.clientX, e.clientY) === canvas ? e : null); } finally { armedPrefab = was; }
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
  if (!view.localBox(armedPrefab)) { // its size isn't known yet: place it once the model has loaded
    const p = armedPrefab, at = { clientX: e.clientX, clientY: e.clientY };
    void getModel(p).then(() => { if (view.localBox(p)) placeAt(at, p); });
    return;
  }
  const pose = placePose(armedPrefab, e);
  if (!pose) return;
  const obj: LevelObject = {
    id: newId(),
    prefab: armedPrefab,
    position: fromThreePos(pose.position),
    rotation: fromThreeQuat(pose.q),
    scale: pose.scale,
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
const START = "Objects/PlayerStartPosition";
function insertObjects(objs: LevelObject[]): void {
  if (!level) return;
  if (level.objects.some((o) => o.prefab === START)) objs = objs.filter((o) => o.prefab !== START); // a level has one start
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
  units: (Unit & Pose)[];
  /** The last scale factors, and whether shapes were resized (they get new blocks at the end). */
  f: THREE.Vector3; stretched: boolean;
}
const snapper = new PointSnapper();

function beginXform(): Xform | null {
  if (!level || !selected.size) return null;
  const originals = new Map<number, LevelObject>();
  const pivot = new THREE.Vector3();
  for (const i of selected) originals.set(i, clone([level.objects[i]!])[0]!);
  const units = unitsOf(selected).map((u) => ({ ...u, ...poseOfUnit(u) }));
  for (const u of units) pivot.add(u.center);
  pivot.multiplyScalar(1 / units.length);
  if (pivotOn()) pivot.copy(customPivot!);
  const basis = activeTurn();
  const snapPts: THREE.Vector3[] = [];
  let minY = Infinity;
  const all = [...selected];
  for (const u of units) {
    const c = pointsOf(u);
    for (const p of c) minY = Math.min(minY, p.y);
    if (units.length <= 40) { if (u.solid) snapPts.push(...c, ...u.solid.segments().map(([a, b]) => a.clone().lerp(b, 0.5))); else snapPointsOfBox(c, snapPts); }
  }
  if (settings.snap.mode === "edges") {
    snapPts.length = 0;
    for (const u of units) if (u.solid) snapPts.push(...pointsOf(u));
    for (const i of all.slice(0, 200)) { if (view.solidAt(level, i)) continue; const o = level.objects[i]!, lb = view.localBox(o.prefab); if (lb && isBox(o.prefab)) topEdgePoints(objectBox(o, lb), snapPts); }
  }
  if (units.length > 40 && settings.snap.mode !== "edges") { // big selection: just its overall box
    const box = new THREE.Box3();
    for (const i of all) for (const p of view.corners(level, i)) box.expandByPoint(p);
    const c: THREE.Vector3[] = [];
    for (const x of [box.min.x, box.max.x]) for (const y of [box.min.y, box.max.y]) for (const z of [box.min.z, box.max.z]) c.push(new THREE.Vector3(x, y, z));
    snapPointsOfBox(c, snapPts);
  }
  // Snap targets: points of nearby visible objects that aren't being moved.
  const targets: THREE.Vector3[] = [];
  if (settings.snap.mode === "points" || settings.snap.mode === "edges") {
    const radius = 400;
    level.objects.forEach((o, i) => {
      if (selected.has(i) || view.isHidden(level!, i)) return;
      if (toThreePos(o.position).distanceTo(pivot) > radius || view.solidAt(level!, i)) return;
      if (settings.snap.mode === "edges") { const lb = view.localBox(o.prefab); if (lb && isBox(o.prefab)) topEdgePoints(objectBox(o, lb), targets); }
      else snapPointsOfBox(view.corners(level!, i), targets);
    });
  }
  if (settings.snap.mode === "points" || settings.snap.mode === "edges") for (const s of view.solids.on ? view.solids.list : []) {
    const at = view.solids.members(s);
    if (at.some((i) => selected.has(i) || view.isHidden(level!, i))) continue;
    targets.push(...s.points(), ...(settings.snap.mode === "points" ? s.segments().map(([a, b]) => a.lerp(b, 0.5)) : []));
  }
  snapper.setTargets(targets);
  return { units, f: new THREE.Vector3(1, 1, 1), stretched: false, before: clone(level.objects), originals, pivot, basis: basis.clone(), basis0: basis, snapPts, bottom: (isFinite(minY) ? minY : pivot.y) - pivot.y };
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
  if (mode === "points" || mode === "edges") {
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
const pivotMoves = (x: Xform) => (settings.pivot !== "individual" && x.units.length > 1) || pivotOn();

function applyTranslate(x: Xform, delta: THREE.Vector3): void {
  if (!level) return;
  for (const [i, o] of x.originals) level.objects[i]!.position = fromThreePos(toThreePos(o.position).add(delta));
}
function applyRotate(x: Xform, dq: THREE.Quaternion): void {
  if (!level) return;
  for (const u of x.units) turnUnit(x, u, dq, pivotMoves(x) ? x.pivot : u.solid ? u.center : null);
}
function turnUnit(x: Xform, u: Unit, dq: THREE.Quaternion, around: THREE.Vector3 | null): void {
  for (const i of u.idx) {
    const obj = level!.objects[i]!, o = x.originals.get(i)!;
    if (around) obj.position = fromThreePos(toThreePos(o.position).sub(around).applyQuaternion(dq).add(around));
    obj.rotation = fromThreeQuat(dq.clone().multiply(toThreeQuat(o.rotation)));
  }
}
/** Resize a shape along these axes. Its blocks are remade when the change is done. */
function stretchUnit(x: Xform, u: Unit, f: THREE.Vector3, basis: THREE.Quaternion, around: THREE.Vector3): void {
  const one = new THREE.Vector3(1, 1, 1), at = (p: THREE.Vector3, q: THREE.Quaternion, v: THREE.Vector3) => new THREE.Matrix4().compose(p, q, v);
  const g = new THREE.Vector3(...f.toArray().map((v) => (Math.abs(v) < 1e-3 ? 1e-3 : v)) as [number, number, number]);
  u.solid!.stretch = at(around, basis, g).multiply(at(around, basis, one).invert());
  x.stretched = g.distanceToSquared(one) > 1e-12;
}
/** Scale by factors along the axes of `x.basis` (the active object's own axes). */
function applyScale(x: Xform, f: THREE.Vector3): void {
  if (!level) return;
  const inv = x.basis.clone().invert();
  x.f.copy(f);
  for (const u of x.units) {
    if (u.solid) { const own = !pivotMoves(x); stretchUnit(x, u, f, own && x.units.length > 1 ? u.q : x.basis, own ? u.center : x.pivot); continue; }
    const i = u.idx[0]!, o = x.originals.get(i)!;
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
/** For a fresh copy: what it was copied from, so Repeat uses the whole offset however many steps it took. */
const dupRefs = new Map<number, LevelObject>();
function rememberXform(originals: Map<number, LevelObject>): void {
  if (!level) return;
  const a = activeIndex();
  const after = level.objects[a];
  const before = (after && dupRefs.get(after.id)) ?? originals.get(a);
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
  if (!lastXform) { status("Nothing to repeat. Duplicate something and move it first."); return; }
  const L = lastXform;
  history.push(`Repeat ×${n}`, level.objects);
  const ids = new Set(level.objects.map((o) => o.id));
  let cur = [...selected].sort((a, b) => a - b).map((i) => level!.objects[i]!);
  const all: LevelObject[] = [];
  for (let k = 0; k < n; k++) {
    cur = cur.map((o) => {
      const c = clone([o])[0]!;
      c.id = newId();
      if (pivotIds.has(o.id)) pivotIds.add(c.id);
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
  status(`Added ${all.length}`);
}

function endXform(x: Xform, label: string, record = true, offer = true): void {
  snapMarker.visible = false;
  if (!x.stretched && record && x.units.length <= 30) for (const u of x.units) if (u.solid && uncovered(u)) { u.solid.stretch = new THREE.Matrix4(); x.stretched = true; }
  if (x.stretched) lastXform = null; else rememberXform(x.originals);
  if (record) history.push(label, x.before);
  if (x.stretched) {
    dirty = true;
    const ask = record && offer && !adjust.busy;
    settleSoon(x.units, () => { rebuildStretched(x.units); markDirty(); refreshActions(); if (ask) adjustXform(x, label); });
    refreshActions();
    return;
  }
  for (const u of x.units) if (u.solid) u.solid.stretch = null;
  markDirty();
  placeGizmo();
  renderProps();
  refreshActions();
  if (record && offer && !adjust.busy) adjustXform(x, label);
}
/** Offer the move, turn or resize just made as numbers. */
function adjustXform(x: Xform, label: string): void {
  if (!level) return;
  const a = [...x.originals.keys()].pop()!, was = x.originals.get(a), now = level.objects[a];
  if (!was || !now) return;
  const op = { stamp: () => history.stamp, title: label };
  const again = (apply: (y: Xform) => void) => {
    undoQuietly();
    const y = beginXform();
    if (!y) return false;
    y.pivot.copy(x.pivot); y.basis.copy(x.basis);
    apply(y); previewXform(y); endXform(y, label); view.showSelection(level!, selected);
    return true;
  };
  const n3 = (keys: [string, string, number][], o: Partial<Param>): Param[] => keys.map(([key, l]) => ({ key, label: l, kind: "num", ...o }));
  const r3 = (v: number) => Math.round(v * 1000) / 1000;
  if (label === "Move") {
    const d = now.position.map((v, k) => r3(v - was.position[k]!));
    adjust.show({ ...op, params: n3([["x", "Move X", 0], ["y", "Y", 0], ["z", "Z", 0]], { step: 0.5, unit: "m" }), values: { x: d[0]!, y: d[1]!, z: d[2]! },
      redo: (v) => again((y) => applyTranslate(y, toThreePos([v.x, v.y, v.z] as Vec3))) });
  } else if (label === "Rotate") {
    const dq = toThreeQuat(now.rotation).normalize().multiply(toThreeQuat(was.rotation).normalize().invert());
    if (dq.w < 0) dq.set(-dq.x, -dq.y, -dq.z, -dq.w);
    const ang = THREE.MathUtils.radToDeg(2 * Math.acos(Math.min(1, dq.w))), axis = new THREE.Vector3(dq.x, dq.y, dq.z);
    if (axis.lengthSq() < 1e-10) return;
    axis.normalize();
    adjust.show({ ...op, params: [{ key: "angle", label: "Angle", kind: "num", step: 1, unit: "°", min: -360, max: 360 }], values: { angle: r3(ang) },
      redo: (v) => again((y) => applyRotate(y, new THREE.Quaternion().setFromAxisAngle(axis, THREE.MathUtils.degToRad(v.angle as number)))) });
  } else if (label === "Scale") {
    const own = Math.abs(x.basis.dot(x.basis0)) > 1 - 1e-6;
    const f = own ? x.f.toArray().map(r3) : null;
    if (!f) return; // sized along the world's axes: the numbers on the right say it better
    adjust.show({ ...op, params: n3([["x", "Scale X", 1], ["y", "Y", 1], ["z", "Z", 1]], { step: 0.1 }), values: { x: f[0]!, y: f[1]!, z: f[2]! },
      redo: (v) => again((y) => applyScale(y, new THREE.Vector3(v.x as number, v.y as number, v.z as number))) });
  }
}
function cancelXform(x: Xform): void {
  if (!level) return;
  snapMarker.visible = false;
  for (const [i, o] of x.originals) level.objects[i] = o;
  for (const u of x.units) if (u.solid) u.solid.stretch = null;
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
  if (!level || !selected.size || modal || armedPrefab || toolPanel.active) { gizmo.place(null, new THREE.Quaternion()); return; }
  const pivot = new THREE.Vector3(), units = unitsOf(selected);
  for (const u of units) pivot.add(poseOfUnit(u).center);
  pivot.multiplyScalar(1 / units.length);
  if (pivotOn()) pivot.copy(customPivot!);
  const q = settings.orientation === "local" || settings.tool === "scale" ? activeTurn() : new THREE.Quaternion();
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
  const changed = gx.stretched || [...gx.originals].some(([i, o]) => JSON.stringify(level!.objects[i]) !== JSON.stringify(o));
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
  toolPanel.cancel();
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
  for (const u of x.units) if (u.solid) u.solid.stretch = null;
  x.stretched = false;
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
    const axis = m.axis !== null ? modalAxisDir(m) : camera.getWorldDirection(new THREE.Vector3()).negate();
    const sign = m.axis !== null ? -1 : 1;
    // turn the way the mouse turns, whichever side of the axis you look from
    const follow = axis.dot(camera.position.clone().sub(x.pivot)) * sign < 0 ? -1 : 1;
    let deg = typed !== null ? typed : THREE.MathUtils.radToDeg(a0 - a1) * follow;
    if (typed === null && snapping()) deg = stepSnap(deg, settings.snap.rotate);
    // // X is mirrored on screen; flip so typed degrees match the game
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
  hint(`${label}${m.typed ? `   [${m.typed}]` : ""}${snapNote}   ·   X/Y/Z locks · type a value · Esc cancels`);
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
  if ([...selected].every((i) => level!.objects[i]!.prefab === START)) { toast("Only one player start per level."); return; }
  const count = unitCount();
  history.push("Duplicate", level.objects);
  const ids = new Set(level.objects.map((o) => o.id));
  dupRefs.clear();
  const copies = [...selected].sort((a, b) => a - b).filter((i) => level!.objects[i]!.prefab !== START).map((i) => {
    const c = clone([level!.objects[i]!])[0]!;
    c.id = newId();
    dupRefs.set(c.id, clone([level!.objects[i]!])[0]!);
    if (pivotIds.has(level!.objects[i]!.id)) pivotIds.add(c.id);
    return c;
  });
  groups.copied([...dupRefs].map(([now, o]) => [o.id, now]));
  level.objects.unshift(...copies);
  selected.clear();
  copies.forEach((_, i) => selected.add(i));
  const n = count;
  view.rebuild(level).then(() => { afterSelection(); if (thenGrab) startModal("grab", true); });
  markDirty();
  status(`Duplicated ${n}`);
}

function deleteSelection(): void {
  if (!level || !selected.size) return;
  const n = unitCount();
  history.push(`Delete ${n}`, level.objects);
  level.objects = level.objects.filter((_, i) => !selected.has(i));
  selected.clear();
  view.rebuild(level).then(afterSelection);
  markDirty();
  status(`Deleted ${n}`);
}

function copySelection(): void {
  if (!level || !selected.size) return;
  clipboard = clone([...selected].sort((a, b) => a - b).map((i) => level!.objects[i]!));
  clipIds = clipboard.map((o) => o.id);
  void navigator.clipboard?.writeText(`Sauce Editor: ${clipboard.length} object${clipboard.length === 1 ? "" : "s"}`).catch(() => {}); // so Ctrl+V doesn't bring back an older part code
  status(`Copied ${unitCount()}`);
}
function paste(atCursor = false): void {
  if (!level || !clipboard.length) return;
  history.push("Paste", level.objects);
  const ids = new Set(level.objects.map((o) => o.id));
  const copies = clone(clipboard).map((c) => { c.id = newId(); ids.add(c.id); return c; });
  const hit = atCursor ? surfaceAt({ clientX: lastMouse.x, clientY: lastMouse.y }) : null;
  if (hit) moveOnto(copies, hit.point);
  groups.copied(copies.map((c, i) => [clipIds[i] ?? 0, c.id]));
  insertObjects(copies);
  markDirty();
  if (hit) { status(`Pasted ${copies.length}`); return; }
  status(`Pasted ${copies.length} in place`);
}

/** Shift objects so the middle of their underside is at `at`. */
function moveOnto(objs: LevelObject[], at: THREE.Vector3): void {
  const box = new THREE.Box3();
  for (const o of objs) for (const c of boxCorners8(objectBox(o, view.localBox(o.prefab) ?? unitBox))) box.expandByPoint(c);
  const d = at.clone().sub(new THREE.Vector3((box.min.x + box.max.x) / 2, box.min.y, (box.min.z + box.max.z) / 2));
  for (const o of objs) o.position = fromThreePos(toThreePos(o.position).add(d));
}

function undo(redo = false): void {
  if (!level || modal || gizmo.dragging) return;
  if (edit) {
    if (edit.modal) return;
    if (!edit.undo(redo)) status(redo ? "Nothing to redo" : "Nothing to undo");
    placeGizmo();
    return;
  }
  const lv = level;
  const curTerrain = (t: TerrainSnap): TerrainSnap => ({
    heights: t.heights ? new Float32Array(lv.heightmap.heights) : undefined,
    weights: t.weights ? new Float32Array(lv.paint.weights) : undefined,
    trees: t.trees && [...lv.trees],
  });
  const s = redo ? history.redo(level.objects, curTerrain) : history.undo(level.objects, curTerrain);
  if (!s) return;
  const keep = new Set(s.extra?.selection ?? selectedIds());
  level.objects = s.objects;
  if (s.extra) { groups.restore(s.extra.groups); view.solids.setLoose(s.extra.loose); }
  selected.clear();
  level.objects.forEach((o, i) => { if (keep.has(o.id)) selected.add(i); });
  if (s.terrain && terrain) {
    if (s.terrain.heights) level.heightmap.heights.set(s.terrain.heights);
    if (s.terrain.weights) level.paint.weights.set(s.terrain.weights);
    if (s.terrain.trees) { level.trees = s.terrain.trees; trees.load(level); }
    groundVersion++;
    if (s.terrain.heights || s.terrain.weights) refreshTerrainMesh(terrain, level, null, !!s.terrain.weights);
    if (ptab === "tool") renderProps();
  }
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
function hideSelected(): void { if (level && selected.size) { const n = unitCount(); setHidden(selectedIds(), true); status(`Hid ${n}. Alt+H shows all.`); } }
function unhideAll(): void { if (level) { setHidden([...view.hidden], false); status("All shown"); } }
function isolate(): void {
  if (!level || !selected.size) return;
  setHidden(level.objects.filter((_, i) => !selected.has(i)).map((o) => o.id), true);
  status("Others hidden. Alt+H shows all.");
}
function lockSelected(): void { if (level && selected.size) { const n = unitCount(); setLocked(selectedIds(), true); status(`Locked ${n}. Unlock in the In level tab.`); } }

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
  const x = beginXform()!;
  for (const u of x.units) if (u.solid) turnUnit(x, u, u.q.clone().invert(), u.center);
  for (const u of x.units) {
    if (u.solid) continue;
    const i = u.idx[0]!, o = level.objects[i]!;
    const before = view.center(level, i);
    o.rotation = [0, 0, 0, 1];
    view.update(level, [i]);
    const after = view.center(level, i);
    o.position = fromThreePos(toThreePos(o.position).add(before.sub(after)));
  }
  view.update(level, selected);
  afterSelection();
  markDirty();
  status("Rotation reset");
}

/** Drop each selected object straight down onto whatever is below it. */
function dropToGround(): void {
  if (!level || !selected.size) return;
  history.push("Drop to ground", level.objects);
  const rc = new THREE.Raycaster();
  const ex = new Set(selected);
  let moved = 0;
  const units = unitsOf(selected);
  for (const u of units) {
    const c = pointsOf(u);
    if (!c.length) continue;
    const box = new THREE.Box3().setFromPoints(c);
    const center = box.getCenter(new THREE.Vector3());
    let best = Infinity;
    // the ground is tested under the middle (so features can sit into a slope) ...
    if (terrain) { rc.set(new THREE.Vector3(center.x, box.min.y + 0.05, center.z), new THREE.Vector3(0, -1, 0)); const h = rc.intersectObject(terrain, false)[0]; if (h) best = h.distance; }
    // ... and other objects under the whole footprint, so it rests on whatever it touches first
    const parts = u.idx.map((i) => { const lb = view.localBox(level!.objects[i]!.prefab), ob = lb && objectBox(level!.objects[i]!, lb), half = ob && ob.size.clone().multiplyScalar(0.5); return ob && { ob, inv: ob.q.clone().invert(), local: new THREE.Box3(half!.clone().negate(), half!.clone()) }; }).filter((x) => !!x);
    const n = units.length > 40 ? 1 : units.length > 8 ? 3 : u.solid ? 7 : 5;
    for (let gx = 0; gx < n; gx++) for (let gz = 0; gz < n; gz++) {
      const f = (k: number) => (n === 1 ? 0.5 : 0.02 + (0.96 * k) / (n - 1));
      const x = box.min.x + (box.max.x - box.min.x) * f(gx), z = box.min.z + (box.max.z - box.min.z) * f(gz);
      let y = parts.length ? Infinity : box.min.y;
      for (const { ob, inv, local } of parts) { // the underside of the (possibly tilted) box at this spot
        const o = new THREE.Vector3(x, box.min.y - 1, z);
        const hit = new THREE.Ray(o.clone().sub(ob.center).applyQuaternion(inv), new THREE.Vector3(0, 1, 0).applyQuaternion(inv)).intersectBox(local, new THREE.Vector3());
        if (hit) y = Math.min(y, hit.applyQuaternion(ob.q).add(ob.center).y);
      }
      if (!isFinite(y)) continue;
      rc.set(new THREE.Vector3(x, y + 0.05, z), new THREE.Vector3(0, -1, 0));
      const oh = view.pick(rc, level, { exclude: ex, includeLocked: true });
      if (oh) best = Math.min(best, oh.point.distanceTo(rc.ray.origin));
    }
    if (!isFinite(best)) continue;
    for (const i of u.idx) level.objects[i]!.position[1] -= best - 0.05;
    moved++;
  }
  view.update(level, selected);
  afterSelection();
  markDirty();
  status(`Dropped ${moved}`);
}

/** Align selected objects' boxes along a game axis (0 X, 1 Y, 2 Z). */
function align(axis: number, where: "min" | "center" | "max"): void {
  if (!level || unitCount() < 2) return;
  history.push(`Align ${"XYZ"[axis]} ${where}`, level.objects);
  const info = unitsOf(selected).map((u) => {
    const pts = pointsOf(u).map((p) => fromThreePos(p)[axis]!);
    const lo = Math.min(...pts), hi = Math.max(...pts);
    return { u, lo, hi, c: (lo + hi) / 2 };
  });
  const lo = Math.min(...info.map((d) => d.lo)), hi = Math.max(...info.map((d) => d.hi));
  for (const d of info) {
    const shift = where === "min" ? lo - d.lo : where === "max" ? hi - d.hi : (lo + hi) / 2 - d.c;
    for (const i of d.u.idx) level.objects[i]!.position[axis] += shift;
  }
  view.update(level, selected);
  afterSelection();
  markDirty();
}
function distribute(axis: number): void {
  if (!level || unitCount() < 3) return;
  history.push(`Distribute ${"XYZ"[axis]}`, level.objects);
  const info = unitsOf(selected).map((u) => {
    const pts = pointsOf(u).map((p) => fromThreePos(p)[axis]!);
    return { u, c: (Math.min(...pts) + Math.max(...pts)) / 2 };
  }).sort((a, b) => a.c - b.c);
  const first = info[0]!.c, last = info[info.length - 1]!.c, step = (last - first) / (info.length - 1);
  info.forEach((d, k) => { for (const i of d.u.idx) level!.objects[i]!.position[axis] += first + step * k - d.c; });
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
let lookBefore: typeof settings.viewMode = "color";
function toggleWire(): void {
  if (settings.viewMode !== "wire") { lookBefore = settings.viewMode; setViewMode("wire"); } else setViewMode(lookBefore);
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
  // a browser keeps Ctrl+T for itself, so Ctrl+Enter does the same
  if (ctrl && (k === "KeyT" || k === "Enter")) { e.preventDefault(); doTest(e.shiftKey ? "here" : "start"); return; }
  if (ctrl && k === "KeyZ") { e.preventDefault(); undo(e.shiftKey); return; }
  if (ctrl && k === "KeyY") { e.preventDefault(); undo(true); return; }
  if (e.shiftKey && k === "Space" && !modal && !edit?.modal && !("full" in settings.keys)) { e.preventDefault(); toggleFull(); return; }
  if (k === "F3" && !modal && !edit?.modal && !("search" in settings.keys)) { e.preventDefault(); findCommand(); return; }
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
    if (k === "Digit1") return go(() => status("Use edges (2) or faces (3)."));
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
  if (ctrl && k === "KeyM") { e.preventDefault(); return openMenu(lastMouse.x, lastMouse.y, mirrorItems(), { title: "Mirror" }); }

  if (ctrl && k === "KeyC") { e.preventDefault(); return copySelection(); }
  if (armedPrefab && k === "KeyU" && !ctrl) { settings.placeUpright = !settings.placeUpright; saveSettings(); placeHint(); drawPlaceGhost({ clientX: lastMouse.x, clientY: lastMouse.y }); return; }
  if (ctrl && k === "KeyV") { // the paste event comes right after this: a part code in it wins over copied objects
    clearTimeout(pastePending); const at = e.shiftKey; pastePending = window.setTimeout(() => { pastePending = 0; paste(at); }, 25); return;
  }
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
  if (k === "KeyG" && ctrl) { e.preventDefault(); return e.shiftKey ? ungroupSelection() : void groupSelection(); }
  if (k === "KeyG" && e.shiftKey) return openMenu(lastMouse.x, lastMouse.y, selectItems(), { title: "Select" });
  if (k === "KeyZ" && e.shiftKey) return toggleWire();
  if (k === "KeyF" || k === "NumpadDecimal") return frameSelection();
  if (k === "Numpad1") return rig.view(ctrl ? "back" : "front");
  if (k === "Numpad3") return rig.view(ctrl ? "left" : "right");
  if (k === "Numpad7") return rig.view(ctrl ? "bottom" : "top");

  if (k === "KeyR" && e.shiftKey) { e.preventDefault(); return repeatLast(1); }
  const newer = ACTIONS.find((a) => a.plain && !(a.id in settings.keys) && defaultsFor(a, settings.keymap).includes(comboOf(e) ?? ""));
  if (newer) { e.preventDefault(); return runAction(newer.id); }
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

/** A number box for the selected objects: type, use the arrow keys, or drag it sideways. */
function numInput(value: number | null, o: Partial<NumOpts> & { edit: string; fn: (x: LevelObject, f: (old: number) => number) => void }): HTMLElement {
  return numField({ value, ...o, set: (f) => editSelected(o.edit, (x) => o.fn(x, f)), scrub: (f) => scrubSelected(o.edit, (x) => o.fn(x, f)), scrubEnd: endScrub, left: scheduleProps });
}
function editSelected(label: string, fn: (o: LevelObject) => void): void {
  if (!level) return;
  history.push(label, level.objects);
  const was = new Map([...selected].map((i) => [i, clone([level!.objects[i]!])[0]!] as const));
  for (const i of selected) fn(level.objects[i]!);
  if (TRANSFORMS.has(label)) rememberXform(was);
  view.update(level, selected);
  view.showSelection(level, selected);
  markDirty();
  placeGizmo();
  renderProps();
  refreshActions();
}
const TRANSFORMS = new Set(["Move", "Rotate", "Scale", "Size"]);
let scrub: { label: string; was: Map<number, LevelObject> } | null = null;
/** Dragging a number box: one undo step for the whole drag, always counted from where it began. */
function scrubSelected(label: string, fn: (o: LevelObject) => void): void {
  if (!level) return;
  if (!scrub) { history.push(label, level.objects); scrub = { label, was: new Map([...selected].map((i) => [i, clone([level!.objects[i]!])[0]!] as const)) }; }
  for (const [i, o] of scrub.was) { const c = clone([o])[0]!; fn(c); level.objects[i] = c; }
  view.update(level, selected); view.showSelection(level, selected); placeGizmo();
}
function endScrub(): void {
  if (!scrub) return;
  const st = scrub; scrub = null;
  if (TRANSFORMS.has(st.label)) rememberXform(st.was);
  markDirty(); afterSelection();
}
/** Position, rotation and size of shapes (and anything selected with them). */
type UnitEdit = "Move" | "Rotate" | "Size";
let unitDrag: { x: Xform; kind: UnitEdit } | null = null;
function editUnits(kind: UnitEdit, k: number, f: (old: number) => number, live: boolean): void {
  if (!level) return;
  const x = unitDrag?.x ?? beginXform();
  if (!x) return;
  for (const [i, o] of x.originals) level.objects[i] = clone([o])[0]!;
  x.stretched = false;
  for (const u of x.units) {
    if (u.solid) u.solid.stretch = null;
    const o = level.objects[u.idx[0]!]!;
    if (kind === "Move") { const c = fromThreePos(u.center), d = f(c[k]!) - c[k]!; for (const i of u.idx) level.objects[i]!.position[k] += d; }
    else if (kind === "Rotate") { const e = unityEuler(fromThreeQuat(u.q)); e[k] = f(e[k]!); const q = toThreeQuat(unityQuatFromEuler(e)); if (u.solid) turnUnit(x, u, q.multiply(u.q.clone().invert()), u.center); else o.rotation = fromThreeQuat(q); }
    else {
      const was = Math.abs(u.size.getComponent(k)), n = f(was) / was;
      if (!(n > 0) || !isFinite(n)) continue;
      if (u.solid) stretchUnit(x, u, new THREE.Vector3(1, 1, 1).setComponent(k, n), u.q, u.center); else o.scale[k] = o.scale[k]! * n;
    }
  }
  x.stretched = x.units.some((u) => !!u.solid?.stretch);
  view.update(level, x.originals.keys()); view.showSelection(level, selected);
  if (live) { unitDrag = { x, kind }; placeGizmo(); return; }
  endXform(x, kind, true, false);
}
function endUnits(): void { if (!unitDrag) return; const d = unitDrag; unitDrag = null; endXform(d.x, d.kind, true, false); afterSelection(); }
const toHex = (c: [number, number, number]) => "#" + c.map((v) => Math.round(Math.max(0, Math.min(1, v)) * 255).toString(16).padStart(2, "0")).join("");
const fromHex = (h: string): [number, number, number] => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16) / 255) as [number, number, number];
const same = (vals: number[]) => (vals.every((v) => Math.abs(v - vals[0]!) < 1e-4) ? vals[0]! : null);

function paintSelection(c: [number, number, number] | null): void {
  editSelected("Color", (x) => { x.color = c ? [...c] as [number, number, number] : null; });
  if (c) { const h = toHex(c), old = JSON.parse(localStorage.getItem("sauce-colors") ?? "[]") as string[]; try { localStorage.setItem("sauce-colors", JSON.stringify([h, ...old.filter((x) => x !== h)].slice(0, 8))); } catch {} }
  (document.activeElement as HTMLElement | null)?.blur?.();
  renderProps();
}
const panelName = (ic: IconName, name: string, sub = "", hover = ""): HTMLElement => {
  const d = document.createElement("div"); d.className = "pname"; d.innerHTML = `${icon(ic, 14)}<b></b><span></span>`;
  d.querySelector("b")!.textContent = name; d.querySelector("span")!.textContent = sub; if (hover) d.title = hover;
  return d;
};
const nothing = (text: string) => Object.assign(document.createElement("div"), { className: "none", textContent: text });
function renderProps(): void {
  const body = $("propsBody"), at = document.activeElement;
  if (scrubbing || pressing || (at && body.contains(at) && at.matches("input:not([type=checkbox]), select, textarea"))) return; // don't fight the user's typing (a clicked button is fine)
  const scroll = body.scrollTop;
  body.textContent = "";
  if (!level) body.append(nothing("Nothing selected"));
  else if (ptab === "level") renderLevelPanel(body);
  else if (ptab === "tool") { if (terrainActive()) renderTerrainPanel(body); else renderToolProps(body); }
  else if (edit) renderEditProps(body);
  else if (!selected.size) body.append(nothing("Nothing selected"));
  else renderObjectProps(body);
  body.scrollTop = scroll;
}
function renderObjectProps(body: HTMLElement): void {
  if (!level) return;
  const idx = [...selected], objs = idx.map((i) => level!.objects[i]!), first = level.objects[activeIndex()]!;
  const types = new Set(objs.map((o) => o.prefab)), gs = selectedGroups();
  const units = unitsOf(selected), solid = units.some((u) => u.solid), shape = units.length === 1 ? units[0]!.solid : null;
  const name = gs.length === 1 ? gs[0]!.name : first.prefab === START ? "Player Start" : types.size === 1 ? displayName(first.prefab) : "Mixed";
  body.append(panelName(gs.length === 1 ? "category" : "box", name, shape ? `${idx.length} blocks` : units.length > 1 ? `${units.length.toLocaleString()} selected` : "", idx.length === 1 ? `${first.prefab} · id ${first.id}` : ""));
  if (idx.length === 1 && view.isPlaceholder(first.prefab)) body.append(Object.assign(document.createElement("div"), { className: "warn", textContent: "No model yet: shown as a box." }));

  const xyz = (label: string, make: (k: number) => HTMLElement) => fgroup(...[0, 1, 2].map((k) => frow(k ? "XYZ"[k]! : `${label} X`, make(k))));
  const euls = objs.map((o) => unityEuler(o.rotation));
  const local = objs.map((o) => view.localBox(o.prefab)?.getSize(new THREE.Vector3()));
  const sized = local.every((s) => s && s.x > 1e-6 && s.y > 1e-6 && s.z > 1e-6), sizeOf = new Map(objs.map((o, i) => [o.prefab, local[i]!] as const));
  if (solid) {
    const poses = units.map(poseOfUnit), turn = poses.map((p) => unityEuler(fromThreeQuat(p.q))), mid = poses.map((p) => fromThreePos(p.center));
    const field = (kind: UnitEdit, vals: number[], k: number, o: Partial<NumOpts>) => numField({ value: same(vals), key: `${kind}-${k}`, ...o, set: (f) => editUnits(kind, k, f, false), scrub: (f) => editUnits(kind, k, f, true), scrubEnd: endUnits, left: scheduleProps });
    body.append(panel("transform", "Transform", true,
      xyz("Position", (k) => field("Move", mid.map((m) => m[k]!), k, { unit: "m", drag: 0.05 })),
      xyz("Rotation", (k) => field("Rotate", turn.map((t) => t[k]!), k, { unit: "°", drag: 0.5 })),
      xyz("Size", (k) => field("Size", poses.map((p) => Math.abs(p.size.getComponent(k))), k, { unit: "m", drag: 0.05, min: 0.01 })),
    ));
  } else body.append(panel("transform", "Transform", true,
    xyz("Position", (k) => numInput(same(objs.map((o) => o.position[k]!)), { key: `pos-${k}`, unit: "m", drag: 0.05, edit: "Move", fn: (x, f) => { x.position[k] = f(x.position[k]!); } })),
    xyz("Rotation", (k) => numInput(same(euls.map((e) => e[k]!)), { key: `rot-${k}`, unit: "°", drag: 0.5, edit: "Rotate", fn: (x, f) => { const e = unityEuler(x.rotation); e[k] = f(e[k]!); x.rotation = unityQuatFromEuler(e); } })),
    xyz("Scale", (k) => numInput(same(objs.map((o) => o.scale[k]!)), { key: `scale-${k}`, step: 0.1, drag: 0.005, edit: "Scale", fn: (x, f) => { x.scale[k] = f(x.scale[k]!); } })),
    sized ? xyz("Size", (k) => numInput(same(objs.map((o, i) => Math.abs(o.scale[k]!) * local[i]!.getComponent(k))), { key: `size-${k}`, unit: "m", drag: 0.05, edit: "Size", fn: (x, f) => { const s = sizeOf.get(x.prefab)!.getComponent(k), n = f(Math.abs(x.scale[k]!) * s); if (n > 0) x.scale[k] = (Math.sign(x.scale[k]!) || 1) * n / s; } })) : null,
  ));

  const colorIn = document.createElement("input");
  colorIn.type = "color"; colorIn.ariaLabel = "Color";
  colorIn.value = first.color ? toHex(first.color) : "#ffffff";
  colorIn.addEventListener("change", () => paintSelection(fromHex(colorIn.value)));
  const sw = document.createElement("div"); sw.className = "swatches";
  const none = btn("None", () => paintSelection(null)); none.className = "txt"; none.classList.toggle("on", !first.color); sw.append(none);
  const count = new Map<string, number>();
  for (const o of level.objects) if (o.color) { const h = toHex(o.color); count.set(h, (count.get(h) ?? 0) + 1); }
  const recent = JSON.parse(localStorage.getItem("sauce-colors") ?? "[]") as string[];
  for (const h of [...new Set([...recent.slice(0, 5), ...[...count.entries()].sort((a, b) => b[1] - a[1]).map((c) => c[0])])].slice(0, 13)) {
    const b = document.createElement("button"); b.style.background = h; b.title = h; b.classList.toggle("on", !!first.color && toHex(first.color) === h);
    b.onclick = () => paintSelection(fromHex(h)); sw.append(b);
  }
  const pick = btn("Pick", () => { armPrefab(null); const t = build.eyedropper((o) => { toolPanel.cancel(); paintSelection(o.color); }); if (t) toolPanel.start(t); }); pick.className = "txt"; pick.innerHTML = `${icon("pick", 13)}Pick`; tip(pick, "Copy another object's color");
  sw.append(pick);
  const mat = document.createElement("div"); mat.className = "fcol"; mat.append(frow("Color", colorIn));
  if (objs.every((o) => isConcrete(o.prefab))) mat.append(frow("Type", selectField(TYPES, String(first.concreteType || 1), (v) => editSelected("Type", (x) => { x.concreteType = Number(v); }), "type")));
  body.append(panel("material", "Material", true, mat, sw));

  if (units.length >= 2) body.append(panel("align", "Align", false, ...[0, 1, 2].map((a) => {
    const r = document.createElement("div"); r.className = "alignrow";
    r.append(Object.assign(document.createElement("span"), { textContent: "XYZ"[a]! }), btn("Min", () => align(a, "min")), btn("Center", () => align(a, "center")), btn("Max", () => align(a, "max")));
    if (units.length >= 3) r.append(btn("Spread", () => distribute(a), "Space evenly"));
    return r;
  })));
}
const TYPES = Object.entries(CONCRETE_TYPES).filter(([v]) => v !== "0").map(([v, n]) => [v, n[0]!.toUpperCase() + n.slice(1)] as [string, string]);

/** Shape: color and type of the parts you have selected (or all parts when nothing is). */
function renderEditProps(body: HTMLElement): void {
  if (!edit) return;
  const ed = edit, cells = new Set<number>();
  if (ed.selMode === "face") for (const k of ed.selFaces) { const f = ed.mesh.face(k); if (f) cells.add(f.cell); }
  else for (const k of ed.selEdges) { const e = ed.mesh.edge(k); if (e) ed.mesh.cellsWith([e.a, e.b]).forEach((c) => cells.add(c)); }
  const target = cells.size ? [...cells] : ed.mesh.cells.map((_, i) => i), first = ed.mesh.cells[target[0]!]!.style, n = ed.mesh.cells.length;
  body.append(panelName("box", displayName(first.prefab), "Editing"));
  const kv = document.createElement("div"); kv.className = "kv";
  for (const [k, v] of [["Parts", String(n)], ["Blocks", !ed.changedSinceEnter ? String(ed.src.length) : ed.piecesCount > 0 ? String(ed.piecesCount) : "…"]]) kv.append(Object.assign(document.createElement("span"), { textContent: k }), Object.assign(document.createElement("span"), { textContent: v }));
  body.append(panel("shape", "Shape", true, frow("Precision", numField({ value: settings.precision, unit: "m", step: 0.01, min: 0.005, max: 1, key: "precision", set: (_f, v) => { if (v !== null) { settings.precision = v; saveSettings(); ed.recount(); } } }), "Smaller: sharper corners, more blocks"), kv));
  const restyle = (fn: (st: typeof first) => void) => {
    for (const ci of target) { const c = ed.mesh.cells[ci]!; c.style = { ...c.style }; fn(c.style); c.dirty = true; }
    ed.changedSinceEnter = true; ed.redraw(); renderProps();
  };
  const colorIn = document.createElement("input"); colorIn.type = "color"; colorIn.ariaLabel = "Color";
  colorIn.value = first.color ? toHex(first.color) : "#ffffff";
  colorIn.addEventListener("change", () => { colorIn.blur(); restyle((st) => { st.color = fromHex(colorIn.value); }); });
  const mat = document.createElement("div"); mat.className = "fcol"; mat.append(frow("Color", colorIn));
  if (isConcrete(first.prefab)) mat.append(frow("Type", selectField(TYPES, String(first.concreteType || 1), (v) => restyle((st) => { st.concreteType = Number(v); }), "type")));
  if (cells.size && n > 1) mat.append(frow("", Object.assign(document.createElement("span"), { className: "muted", textContent: `${cells.size} selected part${cells.size > 1 ? "s" : ""}` })));
  const foot = document.createElement("div"); foot.className = "two";
  foot.append(btn("Cancel", () => exitEdit(false)), btn("Done", () => exitEdit(true), "Tab", "accent"));
  body.append(panel("material", "Material", true, mat), foot);
}

/** Tool page while building: how moving, snapping and placing work. */
function renderToolProps(body: HTMLElement): void {
  const names: Record<string, [string, IconName]> = { select: ["Select", "select"], move: ["Move", "move"], rotate: ["Rotate", "rotate"], scale: ["Scale", "scale"] };
  const [n, ic] = names[activeTool()] ?? ["Move", "move"];
  body.append(panelName(ic, n, "Tool"));
  const col = (...k: HTMLElement[]) => { const d = document.createElement("div"); d.className = "fcol"; d.append(...k); return d; };
  body.append(
    panel("tool", "Move and Turn", true, col(
      frow("Arrows", selectField([["local", "Follow Object"], ["global", "Follow World"]], settings.orientation, (v) => setAxes(v as "local" | "global"))),
      frow("Turn", selectField(PIVOTS, settings.pivot, (v) => setPivot(v as typeof settings.pivot))))),
    panel("snap", "Snap", true, col(frow("", checkField("On", settings.snap.enabled, () => toggleSnap())), frow("To", selectField(SNAPS, settings.snap.mode, (v) => setSnapMode(v as typeof settings.snap.mode)))), snapSteps(), frow("", checkField("Tilt to Surface", settings.snap.alignToSurface, (v) => { settings.snap.alignToSurface = v; saveSettings(); }))),
    panel("placing", "Adding", true, col(frow("", checkField("Place Upright", settings.placeUpright, (v) => { settings.placeUpright = v; saveSettings(); })), frow("", checkField("Group Parts", settings.groupParts, (v) => { settings.groupParts = v; saveSettings(); })))),
  );
}
function setAxes(v: "local" | "global"): void { settings.orientation = v; saveSettings(); syncToolbar(); placeGizmo(); if (ptab === "tool") renderProps(); }

// ---------- level panel / top bar ----------
let levelPanelTimer = 0;
function scheduleLevelPanel(): void { clearTimeout(levelPanelTimer); levelPanelTimer = window.setTimeout(() => { if (ptab === "level") renderProps(); }, 300); }
function renderLevelPanel(body: HTMLElement): void {
  if (!level) return;
  const issues = validateLevel(level).filter((i) => i.severity === "error"), bytes = writeLevel(level).length;
  const missing = [...new Set(level.objects.map((o) => o.prefab).filter((p) => view.isPlaceholder(p)))];
  body.append(panelName("mountain", title(), "Level"));
  const kv = document.createElement("div"); kv.className = "kv";
  const add = (k: string, v: string, cls = "") => kv.append(Object.assign(document.createElement("span"), { textContent: k }), Object.assign(document.createElement("span"), { textContent: v, className: cls }));
  add("Objects", level.objects.length.toLocaleString()); if (trees.count) add("Trees", trees.count.toLocaleString()); add("File size", `${(bytes / 1048576).toFixed(2)} MB`);
  if (groups.shown().length) add("Groups", String(groups.shown().length));
  if (view.hidden.size) add("Hidden", String(view.hidden.size));
  if (view.locked.size) add("Locked", String(view.locked.size));
  if (issues.length) add("Problems", `${issues.length}: ${issues[0]!.message}`, "warn");
  if (missing.length) add("No model", missing.map(displayName).join(", "));
  body.append(panel("level", "Info", true, kv));
}

function refreshTop(): void {
  $("fileName").textContent = level ? `${title()}${dirty ? " •" : ""}` : "";
  const n = level?.objects.length ?? 0, sel = edit ? edit.selectionCount : unitCount();
  const what = edit ? (edit.selMode === "face" ? "face" : "edge") : "";
  $("stats").textContent = !level ? "No level open" : edit ? (sel ? `${sel} ${what}${sel === 1 ? "" : "s"} selected` : "Nothing selected") : rtab === "terrain" ? "Terrain" : `${sel ? `${sel.toLocaleString()} selected | ` : ""}${n.toLocaleString()} object${n === 1 ? "" : "s"}`;
  for (const id of ["btnTest", "btnTestMenu"]) ($(id) as HTMLButtonElement).disabled = !level;
  document.title = level ? `${title()}${dirty ? " •" : ""} – Sauce Editor` : "Sauce Editor";
}

// ---------- layout: tabs, header, toolbar ----------
type Workspace = "terrain" | "features" | "level";
let rtab: Workspace = "features";
/** Which page the right side shows: the tool, the level or the selected object. */
let ptab: "tool" | "level" | "object" = "object";
const workspace = (): Workspace | "shape" => (edit ? "shape" : rtab);

function applyUiScale(): void {
  const z = String(settings.uiScale || 1);
  document.body.style.setProperty("--z", z);
  for (const id of ["topbar", "vphead", "toolbar", "actionbar", "shelf", "outliner", "props", "status"]) ($(id).style as CSSStyleDeclaration & { zoom: string }).zoom = z;
}
function syncToolbar(): void {
  const w = workspace();
  document.body.classList.toggle("editing", !!edit);
  for (const t of ["terrain", "features", "level"]) document.body.classList.toggle(`ws-${t}`, rtab === t);
  document.body.classList.toggle("no-shelf", !settings.showShelf);
  document.querySelectorAll<HTMLButtonElement>("#rtabs button").forEach((b) => b.classList.toggle("on", b.dataset.rtab === w));
  document.querySelectorAll<HTMLButtonElement>("#ptabs button").forEach((b) => b.classList.toggle("on", b.dataset.ptab === ptab));
  renderToolbar();
  renderHeader();
}
document.querySelectorAll<HTMLElement>("[data-icon]").forEach((el) => { el.innerHTML = icon(el.dataset.icon as IconName, 14); });

/** Terrain | Features | Level (as in the game's editor). Shape is the same as pressing Tab. */
function setRightTab(t: Workspace): void {
  if (edit) exitEdit(true);
  if (t === rtab) { syncToolbar(); return; }
  if (toolPanel.active) toolPanel.cancel();
  armPrefab(null);
  rtab = t;
  ptab = t === "terrain" ? "tool" : t === "level" ? "level" : "object";
  onRightTab(t);
  syncToolbar(); renderProps(); refreshTop();
}
document.querySelectorAll<HTMLButtonElement>("#rtabs button").forEach((b) => b.addEventListener("click", () => {
  if (b.dataset.rtab !== "shape") { setRightTab(b.dataset.rtab as Workspace); return; }
  if (edit) return;
  if (!level) { toast("Open a level first."); return; }
  if (rtab !== "features") setRightTab("features");
  enterEdit();
}));
document.querySelectorAll<HTMLButtonElement>("#ptabs button").forEach((b) => b.addEventListener("click", () => { ptab = b.dataset.ptab as typeof ptab; syncToolbar(); renderProps(); }));
/** Hook for the terrain tools (turns brushes on/off). */
let onRightTab: (t: Workspace) => void = () => {};

const PIVOTS: [typeof settings.pivot, string][] = [["median", "Together"], ["individual", "Each on Its Own"], ["point", "Around a Point"]];
const SNAPS: [typeof settings.snap.mode, string][] = [["grid", "Steps"], ["points", "Corners"], ["edges", "Top Edges"], ["surface", "Surface"]];
function setPivot(v: typeof settings.pivot): void {
  settings.pivot = v; saveSettings();
  if (v === "point" && !pivotOn()) startPivotPick(); else placeGizmo();
  drawPivotMarker(); syncToolbar();
}
function setSnapMode(v: typeof settings.snap.mode): void { settings.snap.mode = v; settings.snap.enabled = true; saveSettings(); syncToolbar(); applyGizmoSnap(); }
const snapSteps = (): HTMLElement => fgroup(
  ...([["Move", "move", "m", 0.1], ["Rotate", "rotate", "°", 1], ["Scale", "scale", "", 0.05]] as const).map(([l, k, unit, step]) =>
    frow(l, numField({ value: settings.snap[k], unit, step, min: 0, key: `snap-${k}`, set: (_f, v) => { if (v === null) return; settings.snap[k] = v; saveSettings(); applyGizmoSnap(); } }))));

/** The strip above the level: menus on the left, what you're working with in the middle, how it looks on the right. */
let headKey = "";
const headSync: (() => void)[] = [];
function renderHeader(): void {
  const el = $("vphead"), w = workspace();
  const key = [w, level ? 1 : 0, settings.pivot, settings.snap.enabled, settings.snap.mode, settings.viewMode, edit?.selMode, tset.tool, tset.lower, tset.shape, tset.layer, w === "terrain" ? level?.paint.layerIds.length : 0].join();
  if (key === headKey) { headSync.forEach((f) => f()); return; }
  headKey = key; headSync.length = 0;
  closePopover();
  el.textContent = "";
  const gap = () => Object.assign(document.createElement("span"), { className: "grow" });
  const wbtn = (html: string, name: string, run: (b: HTMLButtonElement) => void, on = false) => { const b = document.createElement("button"); b.className = `w${on ? " on" : ""}`; b.innerHTML = html; tip(b, name); b.setAttribute("aria-label", name); b.onclick = () => run(b); return b; };
  const seg = (...bs: HTMLElement[]) => { const g = document.createElement("span"); g.className = "seg"; g.append(...bs); return g; };
  const menus = (list: [string, string, () => Items][]) => {
    const g = document.createElement("span"); g.className = "mbs";
    const bs = list.map(([id, name, items]) => { const b = document.createElement("button"); b.id = id; b.className = "mb"; b.textContent = name; b.disabled = !level; g.append(b); return [b, items] as [HTMLElement, () => Items]; });
    menuBar(bs); return g;
  };
  if (w === "terrain") {
    const bar = (label: string, min: number, max: number, step: number, k: "size" | "amount") => {
      const f = numField({ value: tset[k], min, max, step, bar: true, set: (_f, v) => { if (v !== null) { tset[k] = v; saveT(); drawBrush(); syncBrush(); } } });
      headSync.push(() => f.sync(tset[k]));
      el.append(Object.assign(document.createElement("span"), { className: "lab", textContent: label }), f);
    };
    bar("Size", 2, 200, 1, "size"); if (tset.tool !== "trees") bar("Amount", 0.02, 1, 0.02, "amount");
    if (tset.tool === "raise") el.append(seg(...([["plus", "Raise", false], ["minus", "Lower", true]] as const).map(([ic, n, low]) => wbtn(icon(ic, 14), n, () => { tset.lower = low; saveT(); syncToolbar(); }, tset.lower === low))));
    el.append(selectField(BRUSHES, tset.shape, (v) => { tset.shape = v as BrushShape; saveT(); drawBrush(); syncToolbar(); renderProps(); }));
  } else if (edit) {
    el.append(seg(...([["edge", "Edges", "2"], ["face", "Faces", "3"]] as const).map(([m, n, k]) => { const b = wbtn(`${icon(m, 14)}${n}`, "", () => setSelMode(m), edit!.selMode === m); tip(b, `Select ${n.toLowerCase()}`, k); b.dataset.sel = m; return b; })),
      menus([["btnSelect", "Select", shapeSelectItems], ["btnEdit", "Edit", shapeItems], ["btnView", "View", viewItems]]));
  } else {
    el.append(menus([["btnSelect", "Select", selectItems], ["btnAdd", "Add", addItems], ["btnEdit", "Edit", editItems], ["btnBuild", "Tools", buildItems], ["btnView", "View", viewItems]]));
  }
  el.append(gap());
  if (w !== "terrain") {
    if (!edit) el.append(wbtn(`${icon(settings.pivot === "point" ? "point" : settings.pivot === "individual" ? "layers" : "pivot", 14)}${icon("down", 13)}`, "Turn and scale", (b) => { const r = b.getBoundingClientRect(); openMenu(r.left, r.bottom + 4, PIVOTS.map(([v, n]) => ({ label: n, on: settings.pivot === v, run: () => setPivot(v) })), { title: "Turn and Scale", owner: b }); }));
    const mag = wbtn(icon("snap", 14), "Snap", () => toggleSnap(), settings.snap.enabled); mag.id = "snapBtn"; tip(mag, "Snap", "Ctrl", "Hold while moving to flip");
    const mode = wbtn(`${SNAPS.find((x) => x[0] === settings.snap.mode)![1]}${icon("down", 13)}`, "Snap to", (b) => togglePopover(b, (pop) => {
      pop.append(Object.assign(document.createElement("div"), { className: "mtitle", textContent: "Snap To" }));
      const opts = document.createElement("div"); opts.className = "opts";
      for (const [v, n] of SNAPS) { const o = document.createElement("button"); o.className = `w${settings.snap.mode === v ? " on" : ""}`; o.textContent = n; o.onclick = () => { closePopover(); setSnapMode(v); }; opts.append(o); }
      pop.append(opts, snapSteps(), checkField("Tilt to Surface", settings.snap.alignToSurface, (v) => { settings.snap.alignToSurface = v; saveSettings(); }));
    }));
    mode.id = "snapMode";
    el.append(seg(mag, mode), gap());
  }
  el.append(wbtn(`${icon("layers", 14)}${icon("down", 13)}`, "Show", (b) => togglePopover(b, (pop) => {
    pop.append(Object.assign(document.createElement("div"), { className: "mtitle", textContent: "Show" }));
    const flag = (label: string, k: "shadows" | "edgeLines" | "hoverOutline" | "showActionBar" | "showMouseHint" | "showShelf") => pop.append(checkField(label, settings[k], (v) => { settings[k] = v; saveSettings(); applyInterfaceSettings(); syncToolbar(); }));
    flag("Shadows", "shadows"); flag("Block Edges", "edgeLines"); pop.append(checkField("Shapes as One Piece", settings.solidShapes, (v) => setSolidShapes(v)));
    flag("Highlight Under Mouse", "hoverOutline"); flag("Button Row", "showActionBar"); flag("Object Shelf", "showShelf"); flag("Mouse Hints", "showMouseHint");
  })), seg(...VIEW_MODES.map(([v, n, ic]) => { const b = wbtn(icon(ic, 14), n, () => setViewMode(v), settings.viewMode === v); b.dataset.view = v; if (v === "wire") tip(b, n, "Shift+Z"); return b; })));
}
const VIEW_MODES: [typeof settings.viewMode, string, IconName][] = [["wire", "Wireframe", "world"], ["gray", "Gray", "solid"], ["color", "Game Colors", "colors"]];
function setViewMode(v: typeof settings.viewMode): void {
  settings.viewMode = v; settings.wireframe = v === "wire"; saveSettings();
  const was = view.solids.on;
  view.setMode(v);
  paintTerrain();
  syncToolbar();
  if (was !== view.solids.on && !edit) setSelection([...selected]);
}
/** Only the level: no list, properties or shelf. */
function toggleFull(): void { document.body.classList.toggle("full"); resize(); }
function setSolidShapes(on: boolean): void {
  settings.solidShapes = on; saveSettings();
  view.setSolid(on);
  setSelection([...selected]);
}
/** Give the ground the look of the view mode. */
function paintTerrain(): void {
  trees.look(settings.viewMode);
  if (!terrain) return;
  const m = terrain.material as THREE.MeshStandardMaterial, gray = settings.viewMode === "gray";
  m.wireframe = settings.viewMode === "wire";
  if (m.vertexColors === gray) { m.vertexColors = !gray; m.color.set(gray ? 0x8f8f8f : 0xffffff); m.needsUpdate = true; }
}

function setKeymap(v: typeof settings.keymap): void {
  settings.keymap = v;
  if (v === "shredsauce") settings.orientation = "local"; // the game's editor moves along the object's own axes
  saveSettings(); syncToolbar(); placeGizmo(); refreshActions();
}

// ---------- menus ----------
const some = (a: Action): Action[] => (selected.size ? [a] : []);
function editItems(): Items {
  const need = (a: Action): Action => ({ ...a, disabled: !selected.size });
  return [
    need({ icon: "copy", label: "Copy", keys: "Ctrl+C", run: copySelection }), { icon: "paste", label: "Paste", keys: "Ctrl+V", run: () => paste() }, { icon: "paste", label: "Paste at Mouse", keys: "Ctrl+Shift+V", run: () => paste(true) },
    need({ icon: "duplicate", label: "Duplicate", keys: keyFor("dup"), run: () => duplicate(false) }), need({ icon: "delete", label: "Delete", keys: keyFor("del"), run: deleteSelection }), "-",
    need({ icon: "shape", label: "Reshape", keys: "Tab", run: enterEdit, words: "shape edit faces edges vertices" }), need({ icon: "reset", label: "Reset Rotation", run: resetRotation }),
    { icon: "repeat", label: "Repeat Last Move", keys: "Shift+R", disabled: !lastXform || !selected.size, sub: [1, 5, 10, 20].map((n) => ({ label: `×${n}`, run: () => repeatLast(n), words: "repeat copy" })) },
    { icon: "mirror", label: "Mirror", disabled: !selected.size, sub: mirrorItems() }, need({ icon: "drop", label: "Drop to Ground", keys: "End", run: dropToGround }), need({ icon: "point", label: "Turn Around a Point…", run: startPivotPick, words: "pivot" }), "-",
    { icon: "group", label: "Group", keys: shownKey("group"), disabled: unitCount() < 2, run: () => void groupSelection() }, { icon: "ungroup", label: "Ungroup", keys: shownKey("ungroup"), disabled: !selectedGroups().length, run: () => ungroupSelection() },
    { icon: "join", label: "Join into One Shape", disabled: unitCount() < 2 || ![...selected].some((i) => isBox(level!.objects[i]!.prefab)), run: joinShape, words: "merge combine blocks" }, { icon: "cut", label: "Split into Blocks", disabled: ![...selected].some((i) => view.solidAt(level!, i)), run: splitShape, words: "separate boxes shape" }, { icon: "tool", label: "Rebuild Blocks", disabled: !view.solids.on || !view.solids.list.length, run: rebuildBlocks, words: "fix gaps holes shape" },
    need({ icon: "part", label: "Save to My Parts…", run: () => void saveAsPart() }), "-",
    need({ icon: "hide", label: "Hide", keys: "H", run: hideSelected }), need({ icon: "hide", label: "Hide Others", keys: "Shift+H", run: isolate }), need({ icon: "lock", label: "Lock", run: lockSelected }),
    { icon: "show", label: "Show All", keys: "Alt+H", disabled: !view.hidden.size, run: unhideAll },
  ];
}
const viewItems = (): Items => [
  { icon: "focus", label: "Focus", keys: "F", run: edit ? frameEdit : frameSelection, words: "frame zoom find" }, ...(edit ? [] : some({ icon: "category", label: "Show in List", run: () => outliner.reveal() })), "-",
  ...([["Front", "front", "Num 1"], ["Back", "back", "Ctrl+Num 1"], ["Right", "right", "Num 3"], ["Left", "left", "Ctrl+Num 3"], ["Top", "top", "Num 7"], ["Bottom", "bottom", "Ctrl+Num 7"]] as const).map(([label, v, keys]) => ({ label, keys, run: () => rig.view(v), words: "view look" })), "-",
  ...VIEW_MODES.map(([v, label]) => ({ label, on: settings.viewMode === v, keys: v === "wire" ? "Shift+Z" : "", run: () => setViewMode(v), words: "view mode shading" })), "-",
  { label: "Shapes as One Piece", on: settings.solidShapes, run: () => setSolidShapes(!settings.solidShapes), words: "blocks reshaped" },
  { label: "Hide Panels", on: document.body.classList.contains("full"), keys: shownKey("full"), run: toggleFull, words: "full screen maximize" },
  { label: "Object Shelf", on: settings.showShelf, run: () => { settings.showShelf = !settings.showShelf; saveSettings(); syncToolbar(); } },
];
const fileItems = (): Items => [
  { icon: "open", label: "Open…", keys: "Ctrl+O", run: () => void doOpen() }, { icon: "mountain", label: "Practice Level", run: () => void openPractice(true) }, "-",
  { icon: "save", label: "Save", keys: "Ctrl+S", disabled: !level, run: () => void doSave(false) }, { icon: "saveAs", label: "Save As…", keys: "Ctrl+Shift+S", disabled: !level, run: () => void doSave(true) }, "-",
  { icon: "play", label: "Test in Game", disabled: !level, sub: testItems() },
];
const appItems = (): Items => [
  { icon: "undo", label: "Undo", keys: "Ctrl+Z", disabled: edit ? !edit.canUndo : !history.canUndo, run: () => undo(false) }, { icon: "redo", label: "Redo", keys: "Ctrl+Shift+Z", disabled: edit ? !edit.canRedo : !history.canRedo, run: () => undo(true) },
  { icon: "history", label: "Undo History", disabled: !!edit || !history.canUndo, sub: edit ? [] : history.labels.slice(0, 20).map((label, i) => ({ label, run: () => { for (let k = 0; k <= i; k++) undo(false); } })) }, "-",
  { icon: "search", label: "Search…", keys: shownKey("search"), run: () => setTimeout(findCommand) }, "-",
  { icon: "settings", label: "Settings…", run: () => openSettings(), words: "preferences options keys camera speed" },
];
const helpItems = (): Items => [
  { icon: "help", label: "Shortcuts", run: () => { settingsTab = "shortcuts"; openSettings(); }, words: "keys controls keyboard" }, { icon: "download", label: "Get the Helper", run: () => window.open(HELPER_ZIP, "_blank", "noopener"), words: "extension" },
];
menuBar([[$("btnFile"), fileItems], [$("btnApp"), appItems], [$("btnHelp"), helpItems]]);

/** Everything you can add, by kind. */
function addItems(): Items {
  const arm = (key: string, label: string, words = ""): Action => ({ label, words: `add ${words}`, run: () => { if (rtab !== "features" || edit) setRightTab("features"); shelfItem(key)?.arm(); } });
  return [...shelfTabs().map((t): Action => ({ label: t.name, icon: t.icon, sub: t.sections.flatMap((s, i) => [...(i ? ["-" as const] : []), ...s.items.map((it) => arm(it.key, it.label, WORDS[it.key]))]) })), "-", { icon: "import", label: "3D Model…", run: pickModel, words: "import mesh glb gltf obj stl blender sketchfab" }];
}
const addMenu = () => openMenu(lastMouse.x, lastMouse.y, addItems(), { title: "Add", typeToFind: true });
/** F3: find any command by name. */
function findCommand(): void {
  const groups: Action[] = edit
    ? [{ label: "Shape", sub: shapeItems() }, { label: "Select", sub: shapeSelectItems() }]
    : [...(level ? [{ label: "Tools", sub: buildItems() }, { label: "Edit", sub: editItems() }, { label: "Select", sub: selectItems() }, { label: "Add", sub: addItems() }] : [])];
  const w = 340, r = viewportEl.getBoundingClientRect(), inside = lastMouse.x > r.left && lastMouse.x < r.right && lastMouse.y > r.top && lastMouse.y < r.bottom;
  openSearch(flatten([...groups, ...(level ? [{ label: "View", sub: viewItems() }] : []), { label: "File", sub: fileItems() }, { label: "Edit", sub: appItems().filter((x) => x === "-" || (x.label !== "Search…" && x.label !== "Undo History")) }, { label: "Help", sub: helpItems() },
    { label: "Tab", sub: (["terrain", "features", "level"] as const).map((t) => ({ label: t[0]!.toUpperCase() + t.slice(1), run: () => setRightTab(t) })) }]), inside ? { x: lastMouse.x - w / 2, y: lastMouse.y - 20 } : { x: r.left + r.width / 2 - w / 2, y: r.top + 60 });
}

// ---------- outliner ----------
const outliner = new Outliner($("outlinerList"), $<HTMLInputElement>("outlinerFilter"), {
  select: (idx, mode) => setSelection(idx, mode),
  setHidden: (ids, h) => setHidden(ids, h),
  setLocked: (ids, l) => setLocked(ids, l),
  frame: (idx) => frameIndices(idx),
  groups: () => groups.shown(), groupMenu, renameGroup: (g) => void renameGroup(g),
  title: () => title(), menu: (x, y) => openMenu(x, y, contextActions()),
  shape: (i) => { const s = level && view.solidAt(level, i); return s ? view.solids.members(s) : null; },
});

// ---------- object shelf ----------
interface PaletteItem {
  key: string; label: string; title: string; icon?: string | null; glyph?: string;
  arm: () => void; drop: (e: PointerEvent) => void; extra?: () => HTMLElement; menu?: (x: number, y: number) => void;
}
interface ShelfSection { name?: string; items: PaletteItem[]; header?: () => HTMLElement }
interface ShelfTab { name: string; icon: IconName; sections: ShelfSection[] }
/** Filled in further down: ready-made shapes, and your own parts. */
let readyMade: () => PaletteItem[] = () => [];
let partSections: () => ShelfSection[] = () => [];
/** Other words people search for. */
const WORDS: Record<string, string> = { "Objects/Primitives/10x10x10 cube": "snow slab block landing box", "Objects/Primitives/1x1x1 concrete block": "wall wood building box cube color rail", "gen:kicker": "jump ramp lip", "gen:quarter": "pipe wall", "gen:hill": "roller bump landing" };
let redrawPalette: () => void = () => {};
let shelfTab = localStorage.getItem("sauce-shelf") ?? "Rails";

const prefabItem = (p: string): PaletteItem => ({
  key: p, label: displayName(p), icon: iconUrl(p), title: "",
  arm: () => armPrefab(armedPrefab === p ? null : p), drop: (e) => placeAt(e, p),
});
/** The shelf's tabs, in the same order as the game's own editor. */
function shelfTabs(): ShelfTab[] {
  const m = getManifest();
  if (!m) return [];
  const by = (...gs: string[]) => gs.flatMap((g) => Object.entries(m.prefabs).filter(([p, i]) => i.group === g && p !== "Objects/PlayerStartPosition").map(([p]) => prefabItem(p)));
  return [
    { name: "Rails", icon: "wire", sections: [{ items: by("Rails") }] },
    { name: "Jumps", icon: "jumps", sections: [{ items: by("Jumps") }, { name: "Ready-Made", items: readyMade() }] },
    { name: "Landings", icon: "mountain", sections: [{ items: by("Landings") }] },
    { name: "Pipe", icon: "smooth", sections: [{ items: by("Pipe") }] },
    { name: "Primitives", icon: "cube", sections: [{ items: by("Primitives") }] },
    { name: "Decoration", icon: "deco", sections: [{ items: by("Decoration") }, { items: by("Features", "Other") }].filter((x) => x.items.length) },
    { name: "My Parts", icon: "star", sections: partSections() },
  ];
}
const shelfItem = (key: string) => shelfTabs().flatMap((t) => t.sections.flatMap((x) => x.items)).find((i) => i.key === key);

function shelfCard(p: PaletteItem): HTMLElement {
  const it = document.createElement("div");
  it.className = "pitem" + (p.key === armedPrefab ? " armed" : "");
  it.dataset.prefab = p.key;
  tip(it, p.title || p.label);
  if (p.icon) { const img = document.createElement("img"); img.src = p.icon; img.alt = ""; img.draggable = false; it.append(img); }
  else { const d = document.createElement("div"); d.className = "noimg"; d.innerHTML = p.glyph ?? icon("part", 28); it.append(d); }
  it.append(Object.assign(document.createElement("span"), { className: "pl", textContent: p.label }));
  if (p.extra) it.append(p.extra());
  let dragged = false;
  it.addEventListener("pointerdown", (e) => {
    if (e.button !== 0) return;
    dragged = false;
    const sx = e.clientX, sy = e.clientY;
    let ghost: HTMLDivElement | null = null;
    const move = (m: PointerEvent) => {
      if (!dragged && Math.hypot(m.clientX - sx, m.clientY - sy) < 6) return;
      if (!dragged && armedPrefab) armPrefab(null);
      previewDrop(p.key, m);
      dragged = true;
      if (!ghost) { ghost = document.createElement("div"); ghost.className = "dragghost"; ghost.textContent = p.label; document.body.append(ghost); }
      ghost.style.left = `${m.clientX}px`; ghost.style.top = `${m.clientY}px`;
    };
    const up = (u: PointerEvent) => {
      window.removeEventListener("pointermove", move); window.removeEventListener("pointerup", up);
      ghost?.remove(); previewDrop(null, u);
      if (dragged && document.elementFromPoint(u.clientX, u.clientY) === canvas) p.drop(u);
    };
    window.addEventListener("pointermove", move); window.addEventListener("pointerup", up);
  });
  it.onclick = () => { if (!dragged) p.arm(); };
  if (p.menu) it.oncontextmenu = (e) => { e.preventDefault(); p.menu!(e.clientX, e.clientY); };
  return it;
}
async function buildPalette(): Promise<void> {
  const m = await loadManifest();
  for (const [p, i] of Object.entries(m.prefabs)) if (i.group === "Primitives") void getModel(p); // so their real sizes are known from the start
  const list = $("paletteList"), tabs = $("shelfTabs"), filter = $<HTMLInputElement>("paletteFilter");
  let was = "";
  const draw = () => {
    const q = filter.value.trim().toLowerCase().replace(/×/g, "x"), all = shelfTabs();
    if (!all.some((t) => t.name === shelfTab)) shelfTab = "Rails";
    tabs.textContent = "";
    for (const t of all) {
      const b = document.createElement("button"); b.textContent = t.name; b.dataset.shelf = t.name; b.classList.toggle("on", !q && t.name === shelfTab);
      b.onclick = () => { shelfTab = t.name; filter.value = ""; try { localStorage.setItem("sauce-shelf", shelfTab); } catch {} draw(); };
      tabs.append(b);
    }
    const scroll = was === shelfTab + q ? list.scrollLeft : 0; was = shelfTab + q;
    list.textContent = "";
    const label = (sec: ShelfSection) => { if (!sec.name && !sec.header) return; const f = document.createElement("div"); f.className = "pfolder"; if (sec.name) f.append(Object.assign(document.createElement("span"), { textContent: sec.name })); if (sec.header) f.append(sec.header()); list.append(f); };
    if (q) {
      const hits = all.flatMap((t) => t.sections.flatMap((x) => x.items)).filter((it) => `${it.label.toLowerCase().replace(/×/g, "x")} ${it.key.toLowerCase()} ${WORDS[it.key] ?? ""}`.includes(q));
      hits.forEach((it) => list.append(shelfCard(it)));
      if (!hits.length) list.append(Object.assign(document.createElement("div"), { className: "muted pad", textContent: "Nothing found" }));
    } else for (const sec of all.find((t) => t.name === shelfTab)!.sections) { label(sec); sec.items.forEach((it) => list.append(shelfCard(it))); }
    list.scrollLeft = scroll;
  };
  redrawPalette = draw;
  filter.addEventListener("input", draw);
  filter.addEventListener("keydown", (e) => { if (e.key === "Escape") { filter.value = ""; draw(); filter.blur(); } else if (e.key === "Enter") { list.querySelector<HTMLElement>(".pitem")?.click(); filter.blur(); } });
  list.addEventListener("wheel", (e) => { if (!e.deltaX && list.scrollWidth > list.clientWidth) { list.scrollLeft += e.deltaY; e.preventDefault(); } }, { passive: false });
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
void dbGet("groups", "shapes").then((l) => { shapeMemory.load(l); shapeMemory.onChange = (list) => void dbSet("groups", "shapes", list); });
function commitCtx(): CommitCtx {
  return {
    eps: settings.precision, groundAt: terrainHeight, statics: editStatics, localBox: (p) => view.localBox(p),
    refRotation: (i) => (level?.objects[i] ? view.solidAt(level, i)?.pose().q ?? toThreeQuat(level.objects[i]!.rotation).normalize() : null),
    srcBox: (i) => { const o = level?.objects[i], lb = o && view.localBox(o.prefab); return o && lb ? objectBox(o, lb) : null; },
  };
}
const editCtx: EditCtx = {
  scene, camera, canvas, rayFrom, toScreen, hint, status, snapping,
  snapStep: () => settings.snap.move, rotateStep: () => settings.snap.rotate,
  localAxes: () => settings.orientation === "local",
  lastMouse,
  changed: () => { placeGizmo(); refreshActions(); syncToolbar(); renderProps(); adjust.check(); },
  done: (op) => { const ed = edit; if (ed) adjust.show({ title: op.title, params: op.params, values: op.values, stamp: () => (edit === ed ? ed.stamp : NaN), redo: (v) => { ed.redoOp(v); return true; } }); },
  pieces: (mesh: EditMesh, ready) => {
    const snap = mesh.snapshot();
    let plan;
    try { plan = planCommit(mesh, edit?.src ?? [], commitCtx()); } finally { mesh.restore(snap); }
    const plain = plan.chunks.reduce((n, c) => n + (c.job ? 0 : c.cells.length), 0);
    solveAhead(planJobs(plan), (n) => ready(n + plain));
  },
};

function enterEdit(): void {
  if (!level || edit) return;
  toolPanel.cancel();
  if (modal) confirmModal();
  const idx = [...selected].filter((i) => isBox(level!.objects[i]!.prefab) && view.localBox(level!.objects[i]!.prefab));
  if (!idx.length) {
    toast("Select a cube or concrete block first.", 5000);
    return;
  }
  armPrefab(null);
  const srcs = idx.map((i) => ({ loose: view.solids.loose.has(Solids.looseKey(level!.objects[i]!)), index: i, obj: level!.objects[i]!, box: objectBox(level!.objects[i]!, view.localBox(level!.objects[i]!.prefab)!) }));
  const mesh = buildEditMesh(srcs, (o) => ({ prefab: o.prefab, color: o.color ? [...o.color] as [number, number, number] : null, concreteType: o.concreteType }));
  editStatics = staticsNear(mesh.verts, new Set(idx));
  for (const i of idx) view.suppressed.add(level.objects[i]!.id);
  view.update(level, idx);
  view.showSelection(level, new Set());
  setHover(null);
  ptab = "object"; adjust.hide();
  edit = new EditSession(mesh, idx, editCtx);
  edit.selMode = settings.selMode;
  const r = canvas.getBoundingClientRect(); edit.resize(r.width, r.height);
  const skipped = selected.size - idx.length;
  status(skipped ? `${skipped} object${skipped > 1 ? "s" : ""} left out: only blocks can be reshaped` : "Click or drag a face or edge");
  syncToolbar(); placeGizmo(); refreshActions(); renderProps();
}

/** Leave edit mode. apply = turn the shape into blocks; otherwise throw the changes away. */
function exitEdit(apply = true): void {
  if (!edit || !level) return;
  const s = edit;
  if (s.modal) s.confirmModal();
  adjust.hide();
  edit = null;
  s.dispose();
  for (const i of s.src) view.suppressed.delete(level.objects[i]!.id);
  hint(null);
  let msg = "No changes";
  if (apply && s.changedSinceEnter) {
    const r = commitMesh(s.mesh, s.src, commitCtx());
    stopSolving();
    history.push("Edit shape", level.objects);
    const ids = new Set(level.objects.map((o) => o.id));
    const added = r.add.map((a) => {
      const o = boxToObject(a.box, a.style, view.localBox(a.style.prefab) ?? unitBox, newId());
      ids.add(o.id);
      return o;
    });
    r.remember(added.map((o) => objectBox(o, view.localBox(o.prefab) ?? unitBox)));
    groups.replaced(s.src.map((i) => level!.objects[i]!.id), added.map((o) => o.id));
    const keptIds = new Set(s.src.filter((i) => !r.remove.has(i)).map((i) => level!.objects[i]!.id));
    level.objects = level.objects.filter((_, i) => !r.remove.has(i));
    level.objects.unshift(...added);
    selected.clear();
    level.objects.forEach((o, i) => { if (i < added.length || keptIds.has(o.id)) selected.add(i); });
    msg = `Shape done: ${r.remove.size} block${r.remove.size === 1 ? "" : "s"} became ${added.length}.`;
    view.rebuild(level).then(() => { afterSelection(); });
    markDirty();
  } else {
    stopSolving();
    if (!apply && s.changedSinceEnter) msg = "Edit cancelled: changes thrown away";
    view.update(level, s.src);
    afterSelection();
  }
  editStatics = [];
  status(msg);
  syncToolbar(); placeGizmo(); refreshActions();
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
  const c = pivotOn() ? customPivot!.dot(a3) : copy ? hi : (lo + hi) / 2; // a picked pivot is the mirror line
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
    const m = boxToObject(nb, { prefab: o.prefab, color: o.color, concreteType: o.concreteType }, lb, copy ? newId() : o.id);
    ids.add(m.id);
    return { ...o, position: m.position, rotation: m.rotation, scale: [Math.sign(o.scale[0]) * Math.abs(m.scale[0]), Math.sign(o.scale[1]) * Math.abs(m.scale[1]), Math.sign(o.scale[2]) * Math.abs(m.scale[2])] as LevelObject["scale"], id: m.id, color: o.color ? [...o.color] as [number, number, number] : null };
  });
  // the mirror image of a shape is a new shape
  for (const u of unitsOf(idx)) {
    if (!u.solid) continue;
    const so = u.solid, now = so.ids.map((id) => out[idx.findIndex((i) => level!.objects[i]!.id === id)]!), f = so.pose().q, ax = (k: number) => refl(new THREE.Vector3().setComponent(k, 1).applyQuaternion(f), false);
    const boxes = now.map((o) => objectBox(o, view.localBox(o.prefab) ?? unitBox)), order = boxes.map((_, i) => i).sort((a, b) => boxes[b]!.size.x * boxes[b]!.size.y * boxes[b]!.size.z - boxes[a]!.size.x * boxes[a]!.size.y * boxes[a]!.size.z);
    shapeMemory.add({
      boxes: order.map((i) => packBox(boxes[i]!)), styles: order.map((i) => so.mem.styles[i]!),
      cells: so.cells().map((c) => ({ v: c.pts.flatMap((p) => refl(p, true).toArray()), loops: c.loops.map((l) => [...l].reverse()), style: c.style })),
      frame: new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(ax(0).negate(), ax(1), ax(2))).toArray(),
    });
  }
  const odd = idx.some((i) => !isBox(level!.objects[i]!.prefab));
  if (copy) groups.copied(out.map((o, k) => [level!.objects[idx[k]!]!.id, o.id]));
  if (copy) insertObjects(out);
  else { idx.forEach((i, k) => { level!.objects[i] = out[k]!; }); view.rebuild(level).then(afterSelection); }
  markDirty();
  status(`${copy ? "Mirrored copies" : "Flipped"} across ${"XYZ"[axis]}${odd ? " (uneven models are turned, not mirrored)" : ""}`);
}

/** What the blocks `ids` become when the cutter is cut out of them (or why it can't be). New blocks have id 0. */
function cutOut(cutterId: number, ids: number[]): CutResult | string {
  if (!level) return "No level open";
  const want = new Set(ids);
  const cutterI = level.objects.findIndex((o) => o.id === cutterId);
  const hulls = (i: number): { pts: THREE.Vector3[]; style: number }[] => {
    const so = view.solidAt(level!, i), o = level!.objects[i]!;
    return so ? so.cells() : [{ pts: boxCorners8(objectBox(o, view.localBox(o.prefab) ?? unitBox)), style: 0 }];
  };
  const cutters = hulls(cutterI).map((c) => ({ pts: c.pts, faces: convexHull(c.pts) })), cutIds = new Set(view.solidAt(level, cutterI)?.ids ?? [cutterId]);
  const meets = (pts: THREE.Vector3[], c: { faces: { n: THREE.Vector3; d: number }[] }): boolean => { let rest: THREE.Vector3[] | null = pts; for (const f of c.faces) { rest = rest && clipPoints(rest, convexHull(rest), f.n, f.d - 1e-4); if (!rest) return false; } return true; };
  const cand = unitsOf(level.objects.map((_, i) => i).filter((i) => want.has(level!.objects[i]!.id) && !cutIds.has(level!.objects[i]!.id) && isBox(level!.objects[i]!.prefab)));
  const units = cand.filter((u) => hulls(u.idx[0]!).some((h) => cutters.some((c) => meets(h.pts, c)))), targets = units.flatMap((u) => u.idx);
  if (!targets.length) return "The red block doesn't touch any of the others";
  const mesh = new EditMesh();
  for (const u of units) {
    const styleOf = (st: number) => { const o = u.solid ? level!.objects.find((x) => x.id === u.solid!.ids[Math.max(0, u.solid!.mem.styles.indexOf(st))])! : level!.objects[u.idx[0]!]!; return { prefab: o.prefab, color: o.color, concreteType: o.concreteType }; };
    let parts = hulls(u.idx[0]!);
    for (const c of cutters) parts = parts.flatMap((part) => {
      if (!meets(part.pts, c)) return [part];
      const out: typeof parts = [];
      let rest: THREE.Vector3[] | null = part.pts;
      for (const pl of c.faces) {
        if (!rest) break;
        const off = clipPoints(rest, convexHull(rest), pl.n.clone().negate(), -pl.d);
        if (off) out.push({ pts: off, style: part.style });
        rest = clipPoints(rest, convexHull(rest), pl.n, pl.d);
      }
      return out;
    });
    for (const q of parts) mesh.addCell(q.pts, u.idx, styleOf(q.style));
  }
  mesh.rebuild();
  editStatics = staticsNear(mesh.verts, new Set([...targets, ...level.objects.map((_, i) => i).filter((i) => cutIds.has(level!.objects[i]!.id))]));
  const r = commitMesh(mesh, targets, { ...commitCtx(), limit: 300 });
  editStatics = [];
  const added = r.add.map((a) => boxToObject(a.box, a.style, view.localBox(a.style.prefab) ?? unitBox, 0));
  return { added, targets: targets.map((i) => level!.objects[i]!.id), cutter: [...cutIds], keep: () => r.remember(added.map((o) => objectBox(o, view.localBox(o.prefab) ?? unitBox))) };
}

// ---------- building tools with a live preview ----------
const toolPanel: ToolPanel = new ToolPanel({
  scene, viewport: viewportEl, level: () => level, toScreen, camera,
  suppress: (ids, on) => {
    if (!level) return;
    const set = new Set(ids);
    for (const id of set) if (on) view.suppressed.add(id); else view.suppressed.delete(id);
    if (set.size) view.update(level, level.objects.map((_, i) => i).filter((i) => set.has(level!.objects[i]!.id)));
  },
  commit: commitTool,
  changed: () => {
    if (level) view.showSelection(level, toolPanel.active ? new Set() : selected);
    canvas.style.cursor = toolPanel.current?.onClick ? "crosshair" : "";
    placeGizmo(); refreshActions();
    hint(toolPanel.active && toolPanel.current!.onClick ? toolPanel.current!.help.split(" · ")[0]! : null);
  },
});
/** Put a tool's result into the level: replaced objects go, new ones come in selected, all as one undo step. */
function commitTool(spec: ToolSpec, r: Result, values: Vals): void {
  if (!level) return;
  placeResult(spec, r);
  status(spec.done?.(r.objects.length) ?? `Added ${r.objects.length}`);
  if (spec.params.length && !spec.once) adjust.show({
    title: spec.title, params: spec.params, values, stamp: () => history.stamp,
    redo: (v) => {
      undoQuietly();
      let next: Result | null = null;
      try { next = spec.compute(v); } catch (e) { console.error(e); }
      if (!next || (!next.objects.length && !next.replace)) return false;
      placeResult(spec, next);
      return true;
    },
  });
}
function placeResult(spec: ToolSpec, r: Result): void {
  if (!level) return;
  history.push(spec.label, level.objects);
  r.keep?.();
  const gone = new Set(r.replace ?? []);
  const fresh = r.objects.map((o) => ({ ...o, id: o.id && gone.has(o.id) ? o.id : newId() }));
  if (gone.size) groups.replaced(gone, fresh.map((o) => o.id));
  const from = r.copiesOf;
  if (from && from.length > 1) for (let i = 0; i + from.length <= fresh.length; i += from.length) groups.copied(from.map((id, k) => [id, fresh[i + k]!.id]));
  level.objects = level.objects.filter((o) => !gone.has(o.id));
  insertObjects(fresh);
  if (r.group) { groups.make(fresh.map((o) => o.id), r.group); refreshTop(); afterSelection(); }
  markDirty();
}
/** Step back without a message or a redraw, right before doing the same thing again with other values. */
function undoQuietly(): void {
  dropSettling();
  const s = level && history.undo(level.objects);
  if (!s || !level) return;
  const keep = new Set(s.extra?.selection ?? []);
  level.objects = s.objects;
  if (s.extra) { groups.restore(s.extra.groups); view.solids.setLoose(s.extra.loose); }
  selected.clear();
  view.solids.sync(level);
  selectIds(keep);
}
/** Select these ids, keeping the order they were picked in. */
function selectIds(ids: Iterable<number>): void {
  const at = new Map(level!.objects.map((o, i) => [o.id, i]));
  selected.clear();
  for (const id of ids) { const i = at.get(id); if (i !== undefined) selected.add(i); }
}
const build = makeBuildTools({
  objects: () => level?.objects ?? [], selection: () => [...selected],
  box: (o) => { const lb = view.localBox(o.prefab); return lb && objectBox(o, lb); },
  localBox: (p) => view.localBox(p), isBlock: (p) => isBox(p), unit: (o) => view.solids.of(o.id)?.ids ?? [o.id], segments: (o) => view.solids.of(o.id)?.segments() ?? null, camera, toScreen, groundAt: (x, z) => terrainHeight(x, z), toast, ray: (e) => rayFrom(e).ray.clone(),
  surface: (e, ids) => surfaceAt(e, ids && level ? new Set(level.objects.map((_, i) => i).filter((i) => ids.has(level!.objects[i]!.id))) : undefined),
});
const MODEL_FILES = /\.(glb|gltf|obj|stl)$/i;
/** Rebuild a 3D model out of blocks. */
async function importModel(files: File[]): Promise<void> {
  if (!level) { toast("Open a level first."); return; }
  const main = files.find((f) => MODEL_FILES.test(f.name)); if (!main) return;
  if (edit) exitEdit(true); if (modal) confirmModal(); armPrefab(null); adjust.hide(); waitForPick(null); if (rtab !== "features") setRightTab("features");
  status(`Reading ${main.name}…`);
  try {
    const { readModel } = await import("./modelFile"), { modelTool } = await import("./modelTool"), soup = await readModel(files); if (!level) return;
    const r = canvas.getBoundingClientRect(), hit = surfaceAt({ clientX: r.left + r.width * 0.55, clientY: r.top + r.height * 0.55 }), at = hit?.point ?? camera.position.clone().add(camera.getWorldDirection(new THREE.Vector3()).multiplyScalar(20));
    selected.clear(); afterSelection();
    toolPanel.start(modelTool(main.name.replace(/\.[^.]+$/, "").slice(0, 40), soup, { at, surface: (e) => surfaceAt(e), localBox: (p) => view.localBox(p), refresh: () => toolPanel.refresh() }));
    status(""); if (soup.missing.length) toast(`Colors missing: ${soup.missing.slice(0, 3).join(", ")}. Pick those files together with the model.`, 8000);
  } catch (e) { status(""); toast(String((e as Error)?.message ?? e), 8000); }
}
function pickModel(): void {
  const f = document.createElement("input"); f.type = "file"; f.multiple = true; f.accept = ".glb,.gltf,.obj,.stl,.bin,.mtl,.png,.jpg,.jpeg";
  f.onchange = () => { if (f.files?.length) void importModel([...f.files]); }; f.click();
}
type BuildName = keyof typeof build;
function startTool(name: BuildName, over = {}): void {
  if (!level) { toast("Open a level first."); return; }
  if (edit) exitEdit(true);
  if (modal) confirmModal();
  armPrefab(null);
  if (rtab !== "features") setRightTab("features");
  adjust.hide(); waitForPick(null);
  if (!selected.size && PICK[name]) { waitForPick(name); return; }
  const spec = name === "subtract" ? build.subtract(cutOut) : name === "eyedropper" ? null : build[name]();
  if (spec) toolPanel.start(spec, over);
}
/** Tools started with nothing selected ask for a click first. */
const PICK: Partial<Record<BuildName, string>> = { fan: "Click a slab", chain: "Click the slab to extend", join: "Click the slab to move", hinge: "Click a block", array: "Click what to copy", path: "Click what to repeat", chunks: "Click a block" };
let waitingTool: BuildName | null = null;
function waitForPick(name: BuildName | null): void {
  if (!name && !waitingTool) return;
  waitingTool = name;
  hint(name ? `${PICK[name]} · Esc cancels` : null);
  canvas.style.cursor = name ? "crosshair" : "";
}
/** After a click selected something: start the tool that was waiting for it. */
function pickedForTool(): void { const t = waitingTool; if (t && selected.size) { waitForPick(null); startTool(t); } }
window.addEventListener("keydown", (e) => { if (waitingTool && e.key === "Escape") { e.stopImmediatePropagation(); waitForPick(null); } }, true);
const TOOL_ICON: Partial<Record<BuildName, IconName>> = { chain: "extend", fan: "fan", join: "join", hinge: "hinge", even: "smooth", joints: "joints", array: "row", path: "path", wire: "wire", chunks: "chunks", subtract: "hole", measure: "measure" };
const buildItems = (): (Action | "-")[] => {
  const t = (name: BuildName, label: string, title: string, key = ""): Action => ({ icon: TOOL_ICON[name], label, title, words: title.toLowerCase(), keys: key && shownKey(key), run: () => startTool(name) });
  return [
    t("chain", "Extend Slab", "Landings, lips, banked turns", "chain"),
    t("fan", "Fan Slab", "Knuckles, rollers, round pipes", "fan"),
    t("join", "Join Slab Edges", "Line up two slabs", "join"),
    t("hinge", "Hinge", "Turn a block around its edge"),
    t("even", "Smooth Slabs", "Even out a run of slabs"),
    t("joints", "Check Slab Joints", "Find bumps and gaps", "joints"),
    "-",
    t("array", "Row or Circle", "Stairs, fences, wheels", "array"),
    t("path", "Along a Path", "Posts, curbs, planks", "path"),
    t("wire", "Wire, Rail or Pipe", "Click from point to point", "wireTool"),
    t("chunks", "Snow Chunks", "Loose snow along edges", "chunks"),
    "-",
    t("subtract", "Cut a Hole", "Doors, windows"),
    t("measure", "Measure", "Distance, height, slope", "measure"),
  ];
};
for (const t of ["keydown", "keyup"] as const) window.addEventListener(t, (e) => { if (toolPanel.active && !e.repeat && (e.key === "Control" || e.key === "Meta")) toolPanel.modifier(t === "keydown"); }, true);
window.addEventListener("keydown", (e) => {
  if (!toolPanel.active || askOpen || capturingKey || document.getElementById("settingsOverlay")) return;
  if (toolPanel.key(e)) { e.preventDefault(); e.stopImmediatePropagation(); return; }
  const typing = (e.target as HTMLElement)?.matches?.("input, select, textarea");
  // camera keys still move the camera; everything else waits until the tool is finished
  if (!typing && !rig.busy && !rig.walkKey(e) && e.key !== "Shift") { e.stopImmediatePropagation(); if (e.key === "Tab" || e.ctrlKey) e.preventDefault(); }
}, true);
canvas.addEventListener("pointerdown", (e) => {
  if (!toolPanel.active || e.button !== 0 || e.altKey) return;
  e.stopImmediatePropagation(); e.preventDefault();
  (document.activeElement as HTMLElement | null)?.blur?.();
  toolPanel.pointerDown(e);
}, true);
canvas.addEventListener("wheel", (e) => { if (!rig.busy && toolPanel.wheel(e)) { e.preventDefault(); e.stopImmediatePropagation(); } }, { capture: true, passive: false });
/** Cut right away with the last selected object as the cutter (used by automated checks). */
function subtractSelection(): void { startTool("subtract", { keep: false }); toolPanel.apply(); }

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
  status(`Selected ${seen.size}`);
}
function selectSameColor(): void {
  if (!level || !selected.size) return;
  const ref = level.objects[activeIndex()]!.color;
  const same = (c: [number, number, number] | null) => (!c || !ref ? c === ref : c.every((v, k) => Math.abs(v - ref[k]!) < 0.003));
  const idx = level.objects.map((_, i) => i).filter((i) => selectable(i) && same(level!.objects[i]!.color));
  setSelection(idx);
  status(ref ? `Selected ${idx.length}` : `Selected ${idx.length}`);
}
const selectItems = (): (Action | "-")[] => [
  { label: "All", keys: keyFor("all"), run: selectAll, words: "select" }, { label: "None", keys: "Esc", run: () => setSelection([]), words: "select deselect" }, { label: "Invert", keys: "Ctrl+I", run: invertSelection, words: "select" }, "-",
  { label: "Same Type", keys: "Shift+G", disabled: !selected.size, run: selectSimilar, words: "select similar" }, { label: "Same Color", disabled: !selected.size, run: selectSameColor, words: "select" }, { label: "Touching", keys: "Ctrl+L", disabled: !selected.size, run: selectLinked, words: "select linked" },
];
const mirrorItems = (): (Action | "-")[] => [
  ...[0, 1, 2].map((a) => ({ label: `Mirrored Copy, ${"XYZ"[a]}`, run: () => mirrorSelection(a, true) })),
  "-",
  ...[0, 1, 2].map((a) => ({ label: `Flip ${"XYZ"[a]}`, run: () => mirrorSelection(a, false) })),
];

// ---------- hover highlight ----------
let hoverIndex = -1, hoverPending = 0, hoverEvent: { clientX: number; clientY: number } | null = null;
function setHover(i: number | null): void {
  const idx = i ?? -1;
  if (idx === hoverIndex) return;
  hoverIndex = idx;
  const g = hoverLines.geometry;
  if (idx < 0 || !level || selected.has(idx)) { hoverLines.visible = false; return; }
  const so = view.solidAt(level, idx);
  if (so) {
    g.setAttribute("position", new THREE.Float32BufferAttribute(so.segments().flatMap(([a, b]) => [...a.toArray(), ...b.toArray()]), 3));
    g.computeBoundingSphere(); hoverLines.visible = true; return;
  }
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
let barKey = "";
function renderToolbar(): void {
  const el = $("toolbar"), w = workspace(), ed = edit;
  const key = [w, activeTool(), settings.orientation, ed?.tool, tset.tool, settings.keymap, JSON.stringify(settings.keys), !!level].join();
  if (key === barKey) return;
  barKey = key;
  el.textContent = "";
  const group = (...list: [IconName, string, string, boolean, () => void, string?][]) => {
    const g = document.createElement("div"); g.className = "tg";
    for (const [ic, name, keys, on, run, note] of list) { const b = document.createElement("button"); b.innerHTML = icon(ic, 19); b.ariaLabel = name; tip(b, name, keys, note); b.classList.toggle("on", on); b.onclick = run; g.append(b); }
    el.append(g);
  };
  if (!level) return;
  if (w === "terrain") { group(...TTOOLS.map(([t, name, ic]) => [ic, name, "", tset.tool === t, () => { tset.tool = t; saveT(); syncToolbar(); renderProps(); }] as [IconName, string, string, boolean, () => void])); return; }
  const cutting = !!ed && ed.tool === "cut", k = (id: string) => shownKey(id);
  const tools: [Exclude<Tool, "cut">, string, string][] = [["select", "Select", "toolSelect"], ["move", "Move", "grab"], ["rotate", "Rotate", "rotate"], ["scale", "Scale", "scale"]];
  const basic = tools.map(([t, name, id]) => [t, name, k(id), activeTool() === t && !cutting, () => setTool(t)] as [IconName, string, string, boolean, () => void]);
  if (ed) {
    group(...basic);
    group(["extrude", "Extrude", keyFor("extrude"), false, () => ed.startModal("extrude")], ["inset", "Inset", "I", false, () => ed.startModal("inset")], ["bevel", "Bevel", "Ctrl+B", false, () => ed.startModal("bevel")], ["cut", "Loop Cut", "Ctrl+R", cutting, () => setTool("cut")], ["bridge", "Bridge", "F", false, () => ed.bridge()]);
    return;
  }
  // 5th tool, like the game's editor: move along the object's own axes or the world's
  const loc = settings.orientation === "local";
  group(...basic, [loc ? "local" : "world", loc ? "Arrows follow the object" : "Arrows follow the world", "", false, () => setAxes(loc ? "global" : "local")]);
  const t = (name: BuildName, label: string, id = "") => [TOOL_ICON[name]!, label, id && k(id), false, () => startTool(name)] as [IconName, string, string, boolean, () => void];
  group(t("chain", "Extend Slab", "chain"), t("fan", "Fan Slab", "fan"), t("join", "Join Slab Edges", "join"), t("path", "Along a Path", "path"), t("wire", "Wire, Rail or Pipe", "wireTool"));
  group(t("measure", "Measure", "measure"));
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

/** The game editor's four buttons. */
function currentActions(): Action[] {
  if (!level || toolPanel.active || edit || !selected.size) return [];
  return [
    { label: "Focus", keys: "F", run: frameSelection },
    { label: "Duplicate", keys: keyFor("dup"), run: () => duplicate(settings.keymap === "blender") },
    { label: "Reset Rotation", run: resetRotation },
    { label: "Delete", keys: keyFor("del"), run: deleteSelection },
  ];
}
function shapeItems(): Items {
  const ed = edit;
  if (!ed) return [];
  const f = ed.selMode === "face" ? ed.selFaces.size : 0, e = ed.selMode === "edge" ? ed.selEdges.size : 0;
  return [
    { icon: "extrude", label: "Extrude", keys: keyFor("extrude"), disabled: !f, run: () => ed.startModal("extrude"), title: "Pull out a new part" },
    { icon: "inset", label: "Inset", keys: "I", disabled: f !== 1, run: () => ed.startModal("inset"), title: "Smaller face inside this one" },
    { icon: "move", label: f ? "Push or Pull" : "Move", keys: "G", disabled: !f && !e, run: () => ed.startModal("move", { alongNormal: !!f }), title: "Or drag it" },
    { icon: "rotate", label: "Rotate", keys: settings.keymap === "unity" ? "" : "R", disabled: !f && !e, run: () => ed.startModal("rotate") },
    { icon: "scale", label: f ? "Taper" : "Scale", keys: keyFor("taper"), disabled: !f && !e, run: () => ed.startModal("scale") },
    { icon: "bridge", label: "Bridge", keys: "F", disabled: f !== 2, run: () => ed.bridge(), title: "Join two faces" }, "-",
    { icon: "bevel", label: "Bevel", keys: "Ctrl+B", disabled: !e, run: () => ed.startModal("bevel"), title: "Wheel: rounder" },
    { icon: "stepMove", label: "Slide", keys: "G G", disabled: !e, run: () => ed.startModal("slide"), title: "Slide along the shape" },
    { icon: "cut", label: "Loop Cut", keys: "Ctrl+R", run: () => setTool("cut"), title: "Wheel: more cuts" }, "-",
    { icon: "delete", label: "Delete Part", keys: "X", disabled: !f && !e, run: () => ed.deleteParts() }, "-",
    { label: "Done", keys: "Tab", run: () => exitEdit(true) }, { label: "Cancel", run: () => exitEdit(false) },
  ];
}
function shapeSelectItems(): Items {
  const ed = edit;
  if (!ed) return [];
  return [
    { label: "All", keys: "Ctrl+A", run: () => ed.selectAll(true) }, { label: "None", keys: "Esc", run: () => ed.selectAll(false) }, "-",
    { label: "Edge Loop", keys: "Alt+Click", disabled: ed.selMode !== "edge" || !ed.selEdges.size, run: () => ed.selectLoop() }, "-",
    { label: "Edges", keys: "2", on: ed.selMode === "edge", run: () => setSelMode("edge") }, { label: "Faces", keys: "3", on: ed.selMode === "face", run: () => setSelMode("face") },
  ];
}
function refreshActions(): void {
  renderActionBar($("actionbar"), rtab === "terrain" ? [] : currentActions());
  refreshTop();
  const mh = $("mouseHint"), fly = settings.keymap === "shredsauce" ? ["WASD: Move", "Right-Drag: Look"] : settings.keymap === "unity" ? ["Alt+Drag: Orbit", "Right-Drag+WASD: Fly"] : ["Middle-Drag: Orbit", "Right-Drag+WASD: Fly"];
  const list = !level ? [] : modal || edit?.modal ? ["Click: Confirm", "X / Y / Z: Axis", "0-9: Type a Value", "Right-Click: Cancel"]
    : edit ? [...fly, edit.tool === "cut" ? "Hover an Edge, Click: Cut" : edit.selMode === "face" ? "Drag: Push or Pull" : "Drag: Move Edge", "Tab: Done"]
    : rtab === "terrain" ? [...fly, tset.tool === "raise" ? `Drag: ${tset.lower ? "Lower" : "Raise"}` : tset.tool === "trees" ? "Drag: Plant" : tset.tool === "paint" ? "Drag: Paint" : tset.tool === "flatten" ? "Drag: Flatten" : "Drag: Smooth", ...(tset.tool === "raise" ? [`Shift+Drag: ${tset.lower ? "Raise" : "Lower"}`] : tset.tool === "trees" ? ["Shift+Drag: Remove"] : []), "[ ]: Size"]
    : toolPanel.active ? [...fly, "Enter: Finish", "Esc: Cancel"]
    : armedPrefab ? [...fly, "Click: Place", "Esc: Stop"]
    : [fly[0]!, ...(settings.keymap === "shredsauce" ? ["Q / E: Down / Up"] : []), fly[1]!, "Click: Select", "Right-Click: Menu", ...(shownKey("add") ? [`${shownKey("add")}: Add`] : [])];
  mh.textContent = ""; for (const t of list) mh.append(Object.assign(document.createElement("span"), { textContent: t }));
}

function contextActions(): Items {
  if (!level) return [];
  if (edit) return [...shapeItems().filter((a) => a === "-" || !a.disabled), "-", { icon: "choose", label: "Select", sub: shapeSelectItems() }, { icon: "undo", label: "Undo", keys: "Ctrl+Z", run: () => undo(false) }, { icon: "focus", label: "Focus", keys: "Num .", run: frameEdit }];
  const test: Items = [{ icon: "play", label: "Test from Here", keys: shownKey("testHere"), run: () => void doTest("here") }, ...some({ icon: "play", label: "Test Selection", run: () => void doTest("feature") })];
  if (!selected.size) return [
    { icon: "plus", label: "Add", sub: addItems() }, { icon: "tools", label: "Tools", sub: buildItems() }, { icon: "choose", label: "Select", sub: selectItems() }, "-",
    { icon: "paste", label: "Paste Here", keys: "Ctrl+Shift+V", disabled: !clipboard.length, run: () => paste(true) }, ...(view.hidden.size ? [{ icon: "show" as const, label: "Show All", keys: "Alt+H", run: unhideAll }] : []), "-", ...test,
  ];
  const boxes = [...selected].some((i) => isBox(level!.objects[i]!.prefab));
  return [
    { icon: "focus", label: "Focus", keys: "F", run: frameSelection }, { icon: "tools", label: "Tools", sub: buildItems() }, { icon: "choose", label: "Select", sub: selectItems() }, "-",
    ...editItems().filter((a) => a === "-" || (!a.disabled && (a.label !== "Reshape" || boxes))), "-", ...test,
  ];
}
let rmbDown: { x: number; y: number; t: number } | null = null;
canvas.addEventListener("pointerdown", (e) => { if (e.button === 2) rmbDown = { x: e.clientX, y: e.clientY, t: e.timeStamp }; });
window.addEventListener("pointerup", (e) => {
  if (e.button !== 2 || !rmbDown) return;
  const quick = Math.hypot(e.clientX - rmbDown.x, e.clientY - rmbDown.y) < 5 && e.timeStamp - rmbDown.t < 450;
  rmbDown = null;
  if (!quick || modal || edit?.modal || !level || toolPanel.active) return;
  if (!edit && !selected.size) {
    const hit = view.pick(rayFrom(e), level);
    if (hit) setSelection(withGroups([hit.index]));
  }
  if (rtab === "terrain") return;
  const items = contextActions();
  if (items.length) openMenu(e.clientX, e.clientY, items, { title: edit ? "Shape" : selected.size ? "Object" : "Level" });
});
// Windows sends this when the button comes up, so it lands on whatever is under the mouse by then: our own
// menu, or a panel at the end of a camera drag. The browser's menu is only useful in text boxes and on links.
window.addEventListener("contextmenu", (e) => { if (!(e.target as HTMLElement | null)?.closest?.("input:not([type=checkbox]):not([type=color]), textarea, a[href]")) e.preventDefault(); }, true);

// ---------- Build: ready-made kickers, quarters, hills (made of slabs, like by hand) ----------
const GEN_NAMES: Record<GenKind, string> = { kicker: "Kicker", quarter: "Quarter Pipe", hill: "Hill" };
const GEN_FIELDS: Record<GenKind, (keyof GenParams)[]> = {
  kicker: ["height", "angle", "width", "slabs", "thickness", "deck", "fill"],
  quarter: ["height", "angle", "width", "slabs", "thickness", "deck", "fill"],
  hill: ["height", "length", "width", "slabs", "thickness", "fill"],
};
const FIELD_LABEL: Record<keyof GenParams, string> = { height: "Height", angle: "Lip Angle", length: "Length", width: "Width", slabs: "Slabs", thickness: "Thickness", deck: "Deck", fill: "Solid" };
function genParams(kind: GenKind): GenParams {
  try { return { ...GEN_DEFAULTS[kind], ...(JSON.parse(localStorage.getItem(`sauce-gen-${kind}`) ?? "{}") as Partial<GenParams>) }; } catch { return { ...GEN_DEFAULTS[kind] }; }
}
let genMaterial: "cube" | "concrete" = (localStorage.getItem("sauce-gen-material") as "cube" | "concrete") ?? "cube";
function genFields(kind: GenKind): Param[] {
  return [
    ...GEN_FIELDS[kind].map((f): Param => (f === "fill" ? { key: f, label: FIELD_LABEL[f], kind: "bool" } : { key: f, label: FIELD_LABEL[f], kind: "num", step: f === "slabs" ? 1 : f === "thickness" ? 0.1 : 0.5, min: f === "deck" ? 0 : f === "slabs" ? 1 : 0.05, max: f === "slabs" ? 200 : f === "angle" ? 90 : undefined, unit: f === "angle" ? "°" : f === "slabs" ? "" : "m" })),
    { key: "material", label: "Made Of", kind: "sel", options: [["cube", "Snow"], ["concrete", "Concrete"]] },
  ];
}
function saveGen(kind: GenKind, v: Vals): GenParams {
  const { material, ...p } = v;
  genMaterial = material as typeof genMaterial;
  try { localStorage.setItem("sauce-gen-material", genMaterial); localStorage.setItem(`sauce-gen-${kind}`, JSON.stringify(p)); } catch {}
  return p as unknown as GenParams;
}
function showGenPanel(kind: GenKind): void {
  document.querySelector(".oppanel")?.remove(); adjust.hide();
  const v: Vals = { ...(genParams(kind) as unknown as Vals), material: genMaterial };
  const el = document.createElement("div"); el.className = "oppanel genpanel";
  el.innerHTML = `<div class="phead">${icon("down", 13)}<span>${GEN_NAMES[kind]}</span></div>`;
  const count = Object.assign(document.createElement("span"), { className: "tinfo" });
  const show = () => { count.textContent = `${generate(kind, genParams(kind)).length} blocks`; };
  for (const p of genFields(kind)) el.append(paramRow(p, v[p.key]!, (x) => { v[p.key] = x; saveGen(kind, v); show(); }));
  const foot = document.createElement("div"); foot.className = "opfoot";
  foot.append(count, btn("Close", () => armPrefab(null), "Esc"));
  el.append(foot); show();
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
  if (hit) buildGenerated(kind, hit.point);
}
function buildGenerated(kind: GenKind, at: THREE.Vector3, fwd = camera.getWorldDirection(new THREE.Vector3())): void {
  if (!level) return;
  fwd = fwd.clone(); fwd.y = 0;
  if (fwd.lengthSq() < 1e-6) fwd.set(0, 0, 1);
  fwd.normalize();
  const side = new THREE.Vector3().crossVectors(new THREE.Vector3(0, 1, 0), fwd).normalize();
  const frame = new THREE.Matrix4().makeBasis(side, new THREE.Vector3(0, 1, 0), fwd).setPosition(at);
  const fq = new THREE.Quaternion().setFromRotationMatrix(frame);
  const prefab = genMaterial === "cube" ? "Objects/Primitives/10x10x10 cube" : "Objects/Primitives/1x1x1 concrete block";
  const lb = view.localBox(prefab) ?? unitBox;
  const style = { prefab, color: genMaterial === "cube" ? null : [0.92, 0.94, 0.97] as [number, number, number], concreteType: genMaterial === "cube" ? 0 : 1 };
  const ids = new Set(level.objects.map((o) => o.id));
  const objs = generate(kind, genParams(kind)).map((b) => {
    const wb: BoxOut = { center: b.center.clone().applyMatrix4(frame), q: fq.clone().multiply(b.q), size: b.size };
    const o = boxToObject(wb, style, lb, newId()); ids.add(o.id); return o;
  });
  history.push(`Add ${GEN_NAMES[kind]}`, level.objects);
  insertObjects(objs.reverse());
  markDirty();
  status(`Added ${objs.length} blocks`);
  if (!adjust.busy) adjust.show({
    title: GEN_NAMES[kind], params: genFields(kind), values: { ...(genParams(kind) as unknown as Vals), material: genMaterial }, stamp: () => history.stamp,
    redo: (v) => { saveGen(kind, v); undoQuietly(); buildGenerated(kind, at, fwd); return true; },
  });
}
readyMade = () => (Object.keys(GEN_NAMES) as GenKind[]).map((k) => ({
  key: `gen:${k}`, label: GEN_NAMES[k], icon: genIcon(k), title: "",
  arm: () => { if (armedPrefab === `gen:${k}`) armPrefab(null); else { armPrefab(`gen:${k}`); showGenPanel(k); } },
  drop: (e: PointerEvent) => placeGenerated(k, e),
}));

// ---------- My parts: save a selection, place it again in any level, share it ----------
const OLD_PARTS = "sauce-parts-v1";
let parts: Part[] = [];
let pastePending = 0;
const knownPrefab = (p: string) => !!getManifest()?.prefabs[p];
const newKey = () => `p${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
async function storePart(p: Part): Promise<boolean> {
  const ok = await dbSet("parts", p.key, p);
  if (!ok) toast(`Couldn't save "${p.name}": browser storage is full or blocked.`, 7000);
  return ok;
}
async function loadParts(): Promise<void> {
  await loadManifest();
  let old: unknown[] = [];
  try { old = JSON.parse(localStorage.getItem(OLD_PARTS) ?? "[]") as unknown[]; } catch {}
  if (old.length && !localStorage.getItem(`${OLD_PARTS}-moved`)) { // parts from earlier versions (the old copy is left alone)
    let all = true;
    for (const [i, raw] of old.entries()) { const c = cleanPart(raw, knownPrefab); const key = `old${i}`; /* same key every time: closing the page halfway can't double them */ if (c) all = (await dbSet("parts", key, { name: c.name, author: c.author, folder: c.folder, objects: c.objects, key, created: Number((raw as Part).created) || Date.now(), share: "yes" })) && all; }
    if (all) try { localStorage.setItem(`${OLD_PARTS}-moved`, "1"); } catch {}
  }
  const seen = new Set<string>();
  parts = (await dbAll<Part>("parts")).filter((p) => p?.key && Array.isArray(p.objects) && !seen.has(p.key) && !!seen.add(p.key)).sort((x, y) => x.created - y.created);
  redrawPalette();
  for (const p of parts) if (!p.thumb) await makeThumb(p);
}
/** Draws a part by itself, for its picture in the panel. */
async function makeThumb(p: Part): Promise<void> {
  try {
    const lv = new LevelView(), os = clone(p.objects).map((o, i) => ({ ...o, id: i + 1 })), l = { ...(level ?? {}), objects: os } as Level;
    await lv.rebuild(l);
    const s = new THREE.Scene(); s.background = new THREE.Color(0x3a3d46);
    s.add(lv.group, new THREE.HemisphereLight(0xffffff, 0x555a66, 1.4));
    const d = new THREE.DirectionalLight(0xffffff, 2); d.position.set(-2, 4, -3); s.add(d);
    const box = new THREE.Box3(); os.forEach((_, i) => { for (const c of lv.corners(l, i)) box.expandByPoint(c); });
    const sp = box.getBoundingSphere(new THREE.Sphere()), cam = new THREE.PerspectiveCamera(30, 1, 0.05, 1e5);
    cam.position.copy(sp.center).addScaledVector(new THREE.Vector3(-0.75, 0.6, -1).normalize(), Math.max(0.5, sp.radius) * 4); cam.lookAt(sp.center);
    // borrow a corner of the main picture for a moment; the next frame draws over it
    const px = 120, ratio = renderer.getPixelRatio();
    renderer.setViewport(0, 0, px, px); renderer.setScissor(0, 0, px, px); renderer.setScissorTest(true);
    renderer.render(s, cam);
    const cv = document.createElement("canvas"); cv.width = cv.height = 96;
    const n = px * ratio;
    cv.getContext("2d")!.drawImage(canvas, 0, canvas.height - n, n, n, 0, 0, 96, 96);
    renderer.setScissorTest(false); renderer.setViewport(0, 0, viewportEl.clientWidth, viewportEl.clientHeight);
    renderer.render(scene, camera);
    for (const c of lv.group.children) (c as THREE.InstancedMesh).dispose();
    p.thumb = cv.toDataURL("image/png");
    if (parts.includes(p)) await dbSet("parts", p.key, p);
    redrawPalette();
  } catch (e) { console.warn("No picture for part", e); }
}
async function addPart(c: { name: string; author: string; folder: string; objects: LevelObject[] }, share: Part["share"]): Promise<Part | null> {
  const p: Part = { key: newKey(), name: c.name, author: c.author, folder: c.folder, objects: c.objects, created: Date.now() + parts.length / 1000, share };
  if (!(await storePart(p))) return null;
  parts.push(p); redrawPalette();
  void makeThumb(p);
  return p;
}
async function saveAsPart(suggest?: string): Promise<void> {
  if (!level || !selected.size) return;
  if (edit) exitEdit(true);
  checkShapes();
  if (selected.size > MAX_OBJECTS) { toast(`Parts hold up to ${MAX_OBJECTS} objects.`, 6000); return; }
  const idx = [...selected].sort((a, b) => a - b).filter((i) => level!.objects[i]!.prefab !== "Objects/PlayerStartPosition");
  if (!idx.length) { toast("The player start can't be a part."); return; }
  const box = new THREE.Box3();
  for (const i of idx) for (const c of view.corners(level, i)) box.expandByPoint(c);
  const anchor = fromThreePos(new THREE.Vector3((box.min.x + box.max.x) / 2, box.min.y, (box.min.z + box.max.z) / 2));
  const objects = clone(idx.map((i) => level!.objects[i]!)).map((o) => ({ ...o, id: 0, position: [o.position[0] - anchor[0], o.position[1] - anchor[1], o.position[2] - anchor[2]] as LevelObject["position"] }));
  const g = selectedGroups(), share = origin.mine ? "yes" : "no";
  const name = await askText({ title: "Part name", value: suggest ?? (g.length === 1 ? g[0]!.name : `Part ${parts.length + 1}`), yes: "Save" });
  if (name === null) return;
  const p = await addPart({ name: name || `Part ${parts.length + 1}`, author: settings.author, folder: "", objects }, share);
  if (p) status(`Saved to My parts${share === "no" ? " (can't be shared: not confirmed as your level)" : ""}`);
}
function placePart(key: string, e: { clientX: number; clientY: number }): void {
  if (!level) return;
  const part = parts.find((p) => p.key === key);
  const hit = surfaceAt(e);
  if (!part || !hit) return;
  const at = fromThreePos(hit.point);
  const objs = part.objects.map((o) => cleanObject(o, knownPrefab)).filter((o): o is LevelObject => !!o)
    .map((o) => ({ ...o, position: [o.position[0] + at[0], o.position[1] + at[1], o.position[2] + at[2]] as LevelObject["position"], id: newId() }));
  if (!objs.length) return;
  history.push(`Add ${part.name}`, level.objects);
  if (settings.groupParts && objs.length > 1) groups.make(objs.map((o) => o.id), part.name);
  insertObjects(objs);
  markDirty();
  status(`Placed ${part.name}`);
}
async function importParts(text: string): Promise<void> {
  try {
    await loadManifest();
    const got = looksLikeCode(text) ? [await codeToPart(text, knownPrefab)] : readPartsFile(text, knownPrefab);
    let n = 0, dropped = 0, last: Part | null = null;
    for (const c of got) { const p = await addPart(c, "yes"); if (p) { n++; dropped += c.dropped; last = p; } }
    if (!n) return;
    toast(`Added ${n === 1 ? `"${last!.name}"${last!.author ? ` by ${last!.author}` : ""}` : `${n} parts`} to My parts.${dropped ? ` ${dropped} object${dropped > 1 ? "s" : ""} skipped.` : ""}`, 6000);
    if (n === 1 && level) armPrefab(`part:${last!.key}`);
  } catch (e) { toast((e as Error).message, 7000); }
}
const PART_FILE = { name: "Sauce part", extensions: ["saucepart"] };
const NOT_YOURS = "Can't share: this part isn't from a level confirmed as yours. If it is, open that level from the helper and save the part again.";
/** Your name goes on parts you share (asked once). */
async function sharable(p: Part): Promise<Part | null> {
  if (p.share !== "yes") { toast(NOT_YOURS, 9000); return null; }
  if (!settings.author && !p.author) { const n = await askText({ title: "Your name (optional, shown on shared parts)", value: "", yes: "Continue" }); if (n === null) return null; settings.author = n; saveSettings(); }
  if (!p.author && settings.author) { p.author = settings.author; await storePart(p); }
  return p;
}
async function sharePartCode(p: Part): Promise<void> {
  if (!(await sharable(p))) return;
  const code = await partToCode(p);
  let copied = false;
  try { await navigator.clipboard.writeText(code); copied = true; } catch {}
  const long = code.length > 1900 ? " Too long for one Discord message: use a file." : "";
  if (copied && !long) { toast("Code copied. Others paste it into the editor with Ctrl+V.", 6000); return; }
  if ((await askText({ title: `${copied ? "Copied." : "Copy this code."}${long}`, value: code, lines: 6, readOnly: true, yes: long ? "Save file" : "Done" })) !== null && long) await sharePartFile([p]);
}
async function sharePartFile(ps: Part[]): Promise<void> {
  const ok: Part[] = [];
  if (ps.length === 1) { const p = await sharable(ps[0]!); if (p) ok.push(p); } else ok.push(...ps.filter((p) => p.share === "yes"));
  if (!ok.length) { if (ps.length > 1) toast(NOT_YOURS, 9000); return; }
  try {
    const path = await saveBytes(new TextEncoder().encode(partsFile(ok)), `${ps.length === 1 ? safeName(ok[0]!.name) : "my-parts"}.saucepart`, null, true, PART_FILE);
    if (path) toast(`Saved ${ok.length} part${ok.length > 1 ? "s" : ""}.${ok.length < ps.length ? ` ${ps.length - ok.length} skipped: not confirmed as yours.` : ""}`, 6000);
  } catch (err) { toast(`Export failed: ${(err as Error).message}`, 6000); }
}
async function deletePart(p: Part): Promise<void> {
  if (!(await ask(`Delete "${p.name}"? Copies in levels stay.`, "Delete"))) return;
  await dbDelete("parts", p.key); parts = parts.filter((x) => x !== p);
  if (armedPrefab === `part:${p.key}`) armPrefab(null);
  redrawPalette();
}
async function renamePart(p: Part): Promise<void> { const n = await askText({ title: "Part name", value: p.name }); if (n) { p.name = n; await storePart(p); redrawPalette(); } }
function partMenu(p: Part, x: number, y: number): void {
  const move = async (f: string | null) => { if (f === null) return; p.folder = f.slice(0, 40); await storePart(p); redrawPalette(); };
  const folders = [...new Set(parts.map((q) => q.folder).filter(Boolean))].sort();
  openMenu(x, y, [
    { icon: "point" as const, label: "Place", run: () => armPrefab(`part:${p.key}`) }, { icon: "rename" as const, label: "Rename…", run: () => void renamePart(p) },
    { icon: "folder" as const, label: "Folder", sub: [...folders.filter((f) => f !== p.folder).map((f) => ({ label: f, run: () => void move(f) })), ...(p.folder ? [{ label: "No Folder", run: () => void move("") }] : []), { label: "New Folder…", run: async () => move(await askText({ title: "Folder name" })) }] },
    "-", { icon: "share" as const, label: "Copy Code", run: () => void sharePartCode(p), title: "Paste it in a chat" }, { icon: "file" as const, label: "Save as File…", run: () => void sharePartFile([p]) },
    "-", { icon: "delete" as const, label: "Delete…", run: () => void deletePart(p) },
  ]);
}
window.addEventListener("paste", (e) => {
  if (askOpen || (e.target as HTMLElement)?.matches?.("input, textarea")) return;
  const t = e.clipboardData?.getData("text/plain") ?? "";
  if (looksLikeCode(t)) { clearTimeout(pastePending); pastePending = 0; e.preventDefault(); void importParts(t); }
});
partSections = () => {
  const item = (pt: Part): PaletteItem => ({
    key: `part:${pt.key}`, label: pt.name, glyph: icon("star", 28), icon: pt.thumb ?? null,
    title: `${pt.name}${pt.author ? ` by ${pt.author}` : ""} · ${pt.objects.length} object${pt.objects.length === 1 ? "" : "s"}`,
    arm: () => armPrefab(armedPrefab === `part:${pt.key}` ? null : `part:${pt.key}`),
    drop: (e: PointerEvent) => placePart(pt.key, e),
    menu: (x, y) => partMenu(pt, x, y),
    extra: () => {
      const w = document.createElement("span"); w.className = "pbtns";
      const m = document.createElement("button"); m.className = "pmore"; m.innerHTML = icon("more", 14); m.ariaLabel = "Share, rename, move"; tip(m, "Share, rename, move");
      m.onclick = (ev) => { ev.stopPropagation(); const r = m.getBoundingClientRect(); partMenu(pt, r.left, r.bottom + 2); };
      const x = document.createElement("button"); x.className = "pdel"; x.innerHTML = icon("close", 14); x.ariaLabel = "Delete"; tip(x, "Delete");
      x.onclick = (ev) => { ev.stopPropagation(); void deletePart(pt); };
      m.ondblclick = x.ondblclick = (ev) => ev.stopPropagation();
      w.append(m, x); return w;
    },
  });
  const header = () => {
    const h = document.createElement("div"); h.className = "fcol partsbar";
    h.append(
      btn("Import…", () => {
        const f = document.createElement("input"); f.type = "file"; f.accept = ".saucepart,.json,application/json";
        f.onchange = async () => { const file = f.files?.[0]; if (file) await importParts(await file.text()); };
        f.click();
      }),
      btn("Paste Code…", async () => { const t = await askText({ title: "Paste a part code", lines: 5, placeholder: "SAUCE1:…", yes: "Add part" }); if (t) await importParts(t); }),
    );
    if (parts.length) h.append(btn("Export All…", () => void sharePartFile(parts)));
    else h.append(Object.assign(document.createElement("div"), { textContent: "Edit › Save to My Parts" }));
    return h;
  };
  const folders = [...new Set(parts.map((p) => p.folder).filter(Boolean))].sort();
  return [{ header, items: parts.filter((p) => !p.folder).map(item) }, ...folders.map((f) => ({ name: f, items: parts.filter((p) => p.folder === f).map(item) }))];
};
$("paletteList").addEventListener("dblclick", (e) => {
  const key = (e.target as HTMLElement).closest<HTMLElement>(".pitem")?.dataset.prefab, p = parts.find((x) => `part:${x.key}` === key);
  if (p) { armPrefab(null); void renamePart(p); }
});
void loadParts();

// ---------- Terrain tab: brushes like the game's editor ----------
type TTool = "raise" | "flatten" | "smooth" | "paint" | "trees";
const tset = (() => {
  const d = { tool: "raise" as TTool, size: 24, amount: 0.35, lower: false, shape: "soft" as BrushShape, layer: 0, slopeStep: 10, moveObjects: true, treeGap: 8, treeSize: 1, treeVary: 0.25 };
  try { return { ...d, ...(JSON.parse(localStorage.getItem("sauce-terrain-v1") ?? "{}") as Partial<typeof d>) }; } catch { return d; }
})();
const saveT = () => { try { localStorage.setItem("sauce-terrain-v1", JSON.stringify(tset)); } catch {} };
const brushRing = new THREE.LineLoop(new THREE.BufferGeometry(), new THREE.LineBasicMaterial({ color: 0xffffff, depthTest: false, transparent: true, opacity: 0.9 }));
const brushInner = new THREE.LineLoop(new THREE.BufferGeometry(), new THREE.LineBasicMaterial({ color: 0xffffff, depthTest: false, transparent: true, opacity: 0.45 }));
brushRing.renderOrder = brushInner.renderOrder = 1005; brushRing.visible = brushInner.visible = false;
scene.add(brushRing, brushInner);
let brushAt: THREE.Vector3 | null = null;
let stroke: { mode: HeightMode | "paint" | "plant" | "cutdown"; flatTo: number; n: number; trees: Uint8Array[]; before: Float32Array | null } | null = null;
const terrainActive = () => rtab === "terrain" && !edit && !!level && !!terrain;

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
  if (stroke.mode === "plant" || stroke.mode === "cutdown") {
    const first = !stroke.n && stroke.flatTo === 0;
    stroke.flatTo = 1;
    const n = stroke.mode === "plant" ? trees.plant(level, brushAt, { ...b, gap: tset.treeGap, size: tset.treeSize, vary: tset.treeVary, tries: Math.max(1, Math.ceil(dt * 300)), first }, terrainHeight) : trees.remove(level, brushAt, tset.size, tset.shape);
    stroke.n += n;
    if (n) { groundVersion++; if (trees.count >= MAX_TREES) status(`${MAX_TREES.toLocaleString()} trees is the most`); }
    return;
  }
  const reg = stroke.mode === "paint" ? paintBrush(level, brushAt.x, brushAt.z, b, tset.layer, dt) : heightBrush(level, brushAt.x, brushAt.z, b, stroke.mode, dt, stroke.flatTo);
  if (reg) { groundVersion++, refreshTerrainMesh(terrain, level, reg, stroke.mode === "paint"); drawBrush(); }
}
canvas.addEventListener("pointerdown", (e) => {
  if (!terrainActive() || e.button !== 0 || e.altKey) return;
  e.stopImmediatePropagation(); e.preventDefault();
  const hit = groundHit(rayFrom(e));
  if (!hit || !level) return;
  brushAt = hit;
  const mode: NonNullable<typeof stroke>["mode"] = tset.tool === "trees" ? (e.shiftKey ? "cutdown" : "plant") : tset.tool === "paint" ? "paint" : tset.tool === "raise" ? ((tset.lower !== e.shiftKey) ? "lower" : "raise") : tset.tool;
  if (mode === "paint" && !level.paint.layerIds.length) { toast("No paint layers in this level."); return; }
  const tree = mode === "plant" || mode === "cutdown";
  if (!tree) history.push(`Terrain: ${mode}`, level.objects, mode === "paint" ? { weights: level.paint.weights } : { heights: level.heightmap.heights, trees: level.trees });
  stroke = { mode, flatTo: tree ? 0 : hit.y, n: 0, trees: level.trees, before: tree || mode === "paint" ? null : new Float32Array(level.heightmap.heights) };
  if (tree) terrainTick(1 / 60);
  canvas.setPointerCapture(e.pointerId);
}, true);
canvas.addEventListener("pointermove", (e) => {
  if (!terrainActive()) { if (brushRing.visible) drawBrush(); return; }
  brushAt = groundHit(rayFrom(e));
  drawBrush();
});
window.addEventListener("pointerup", () => {
  if (!stroke || !level) return;
  const st = stroke; stroke = null;
  if (st.before) treesFollow(st.before);
  if (st.mode === "plant" || st.mode === "cutdown") {
    renderProps();
    if (!st.n) { status(st.mode === "plant" ? "No room for more trees here" : "No trees here"); return; }
    history.push(st.mode === "plant" ? "Plant trees" : "Remove trees", level.objects, { trees: st.trees });
    markDirty(); status(`${st.mode === "plant" ? "Planted" : "Removed"} ${st.n}`); return;
  }
  markDirty();
  status("Terrain changed");
});
window.addEventListener("keydown", (e) => {
  if (!terrainActive() || (e.target as HTMLElement)?.tagName === "INPUT") return;
  if (e.key === "[" || e.key === "]") { tset.size = Math.max(2, Math.min(200, Math.round(tset.size * (e.key === "]" ? 1.2 : 1 / 1.2)))); saveT(); syncBrush(); drawBrush(); }
});

/** Trees stay on the ground when it changes. */
function treesFollow(before: Float32Array): void {
  if (!level || !trees.count) return;
  const now = level.heightmap.heights, was = (x: number, z: number) => { level!.heightmap.heights = before; const h = terrainHeight(x, z); level!.heightmap.heights = now; return h; };
  trees.follow(level, was, terrainHeight);
}
function slopeBy(dir: 1 | -1): void {
  if (!level || !terrain) return;
  const before = new Float32Array(level.heightmap.heights);
  history.push(dir > 0 ? "Slope up" : "Slope down", level.objects, { heights: level.heightmap.heights, trees: level.trees });
  const start = level.objects.find((o) => o.prefab === "Objects/PlayerStartPosition");
  const startLow = start ? toThreePos(start.position).z < 0 : true;
  const r = slopeTerrain(level, dir * tset.slopeStep, startLow);
  treesFollow(before);
  if (tset.moveObjects) {
    for (const o of level.objects) { const p = toThreePos(o.position); p.y += r.rowShift(p.z); o.position = fromThreePos(p); }
    view.update(level, level.objects.map((_, i) => i));
  }
  groundVersion++, refreshTerrainMesh(terrain, level, null);
  afterSelection();
  markDirty();
  status(`${dir > 0 ? "Steeper" : "Flatter"}${r.clipped ? ". Some ground hit the height limit." : ""}`);
}

const TTOOLS: [TTool, string, IconName][] = [["raise", "Raise or Lower", "raise"], ["flatten", "Flatten", "flatten"], ["smooth", "Smooth", "wave"], ["paint", "Paint", "brush"], ["trees", "Trees", "tree"]];
const BRUSHES: [string, string][] = [["soft", "Soft"], ["hard", "Hard"], ["square", "Square"]];
let brushFields: Partial<Record<"size" | "amount", NumField>> = {};
/** Keep the brush numbers the same in the header and on the right. */
function syncBrush(): void { headSync.forEach((f) => f()); brushFields.size?.sync(tset.size); brushFields.amount?.sync(tset.amount); }
function renderTerrainPanel(body: HTMLElement): void {
  if (!level) return;
  const [, name, ic] = TTOOLS.find((x) => x[0] === tset.tool)!;
  body.append(panelName(ic, name, "Brush"));
  const bar = (k: "size" | "amount", min: number, max: number, step: number) => (brushFields[k] = numField({ value: tset[k], min, max, step, bar: true, key: `brush-${k}`, set: (_f, v) => { if (v !== null) { tset[k] = v; saveT(); drawBrush(); syncBrush(); } } }));
  const col = (...k: HTMLElement[]) => { const d = document.createElement("div"); d.className = "fcol"; d.append(...k); return d; };
  const tnum = (k: "treeGap" | "treeSize" | "treeVary", o: Partial<NumOpts>) => numField({ value: tset[k], key: k, ...o, set: (_f, v) => { if (v !== null) { tset[k] = v; saveT(); } } });
  const rows = [frow("Size", bar("size", 2, 200, 1)), ...(tset.tool === "trees" ? [] : [frow("Amount", bar("amount", 0.02, 1, 0.02))]), frow("Shape", selectField(BRUSHES, tset.shape, (v) => { tset.shape = v as BrushShape; saveT(); syncToolbar(); drawBrush(); }, "brush-shape"))];
  if (tset.tool === "raise") rows.push(frow("Direction", selectField([["up", "Raise"], ["down", "Lower"]], tset.lower ? "down" : "up", (v) => { tset.lower = v === "down"; saveT(); syncToolbar(); refreshActions(); }, "brush-dir")));
  body.append(panel("brush", "Brush", true, col(...rows)));
  if (tset.tool === "trees") {
    const all = btn("Remove All", () => { if (!level || !trees.count) return; history.push("Remove trees", level.objects, { trees: level.trees }); trees.clear(level); groundVersion++; markDirty(); renderProps(); });
    (all as HTMLButtonElement).disabled = !trees.count;
    body.append(panel("trees", `Trees (${trees.count.toLocaleString()})`, true, col(frow("Spacing", tnum("treeGap", { unit: "m", min: 1, max: 100, step: 1 })), frow("Scale", tnum("treeSize", { min: 0.1, max: 5, step: 0.1 })), frow("Variation", tnum("treeVary", { min: 0, max: 0.9, step: 0.05, bar: true })), frow("", all))));
  }
  const lay = document.createElement("div"); lay.className = "tlayers";
  level.paint.layerIds.forEach((id, k) => {
    const [r, g, b] = layerColor(id), x = btn("", () => { tset.layer = k; tset.tool = "paint"; saveT(); syncToolbar(); renderProps(); }, `Texture ${id}`);
    x.innerHTML = `<i style="background:rgb(${r * 255},${g * 255},${b * 255})"></i>Layer ${k + 1}`; x.classList.toggle("on", tset.tool === "paint" && tset.layer === k); lay.append(x);
  });
  if (!level.paint.layerIds.length) lay.append(Object.assign(document.createElement("span"), { className: "muted", textContent: "None in this level" }));
  const slope = panel("slope", "Slope", true, col(
    frow("Step", numField({ value: tset.slopeStep, unit: "m", step: 1, min: 1, key: "slope-step", set: (_f, v) => { if (v !== null && v > 0) { tset.slopeStep = v; saveT(); } } })),
    frow("", checkField("Move Objects", tset.moveObjects, (v) => { tset.moveObjects = v; saveT(); }, "slope-move"))));
  const two = document.createElement("div"); two.className = "two"; two.append(btn("Slope Down", () => slopeBy(-1), "Whole hill flatter"), btn("Slope Up", () => slopeBy(1), "Whole hill steeper"));
  slope.querySelector(".pbody")!.append(two);
  body.append(...(tset.tool === "paint" ? [panel("layers-on", "Paint Layers", true, lay), slope] : [slope, panel("layers", "Paint Layers", false, lay)]));
}
onRightTab = (t) => {
  adjust.hide(); refreshActions();
  if (t === "terrain") { gizmo.place(null, new THREE.Quaternion()); setHover(null); }
  else { brushAt = null; drawBrush(); placeGizmo(); }
  status("");
};

// ---------- picked pivot point ----------
let customPivot: THREE.Vector3 | null = null;
/** Ids the picked pivot belongs to (and copies made from them). Other selections use their own middle. */
let pivotIds = new Set<number>();
function pivotOn(): boolean { return settings.pivot === "point" && !!customPivot && !!level && [...selected].some((i) => pivotIds.has(level!.objects[i]?.id ?? NaN)); }
let pivotPick: THREE.Vector3[] | null = null;
const pivotDots = new THREE.Points(new THREE.BufferGeometry(), new THREE.PointsMaterial({ color: 0xffe066, size: 9, sizeAttenuation: false, depthTest: false }));
pivotDots.renderOrder = 1002; pivotDots.visible = false; scene.add(pivotDots);
const pivotMarker = new THREE.Mesh(new THREE.OctahedronGeometry(1), new THREE.MeshBasicMaterial({ color: 0xff8c00, depthTest: false }));
pivotMarker.renderOrder = 1003; pivotMarker.visible = false; scene.add(pivotMarker);
function drawPivotMarker(): void {
  pivotMarker.visible = pivotOn() && !edit;
  if (customPivot) pivotMarker.position.copy(customPivot);
}
/** Show the selection's corners, edge middles and face middles; the next click picks one as the pivot. */
function startPivotPick(): void {
  if (!level || !selected.size) { toast("Select something first."); return; }
  const pts: THREE.Vector3[] = [];
  for (const u of unitsOf(selected).slice(0, 60)) if (u.solid) pts.push(...u.solid.points(), ...u.solid.segments().map(([a, b]) => a.lerp(b, 0.5)), u.solid.pose().center); else snapPointsOfBox(pointsOf(u), pts);
  pivotPick = pts;
  pivotDots.geometry.setFromPoints(pts);
  pivotDots.visible = true;
  hint("Click a yellow dot · Esc cancels");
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
  pivotIds = new Set(selectedIds());
  settings.pivot = "point"; saveSettings();
  endPivotPick(); syncToolbar(); placeGizmo(); drawPivotMarker(); refreshActions();
  status("Turning around that point");
}, true);
window.addEventListener("keydown", (e) => { if (pivotPick && e.key === "Escape") { e.stopImmediatePropagation(); endPivotPick(); } }, true);

// ---------- one-sided stretch (Scale tool, one block: drag a face knob) ----------
const knobGeo = new THREE.BoxGeometry(1, 1, 1);
const knobs = new THREE.Group(); scene.add(knobs);
let knobInfo: { axis: number; sign: 1 | -1; pos: THREE.Vector3; n: THREE.Vector3 }[] = [];
function drawKnobs(): void {
  knobs.clear(); knobInfo = [];
  if (!level || edit || modal || toolPanel.active || activeTool() !== "scale" || !selected.size || (selected.size > 1 && unitCount() !== 1)) return;
  const i = activeIndex(), o = level.objects[i]!, so = view.solidAt(level, i);
  const lb = view.localBox(o.prefab);
  if (!lb || !isBox(o.prefab)) return;
  const b = so ? so.pose() : objectBox(o, lb);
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
let stretch: { x: Xform; i: number; before: LevelObject[]; o0: LevelObject; axis: number; sign: 1 | -1; n: THREE.Vector3; start: THREE.Vector2; at: THREE.Vector3 } | null = null;
canvas.addEventListener("pointerdown", (e) => {
  if (e.button !== 0 || !knobInfo.length || !level || pivotPick) return;
  const m = new THREE.Vector2(e.clientX, e.clientY);
  const hit = knobInfo.find((k) => toScreen(k.pos).distanceTo(m) < 11);
  if (!hit) return;
  e.stopImmediatePropagation(); e.preventDefault();
  const i = activeIndex();
  stretch = { x: beginXform()!, i, before: clone(level.objects), o0: clone([level.objects[i]!])[0]!, axis: hit.axis, sign: hit.sign, n: hit.n, start: m, at: hit.pos.clone() };
}, true);
window.addEventListener("pointermove", (e) => {
  if (!stretch || !level) return;
  const st = stretch;
  const sdir = toScreen(st.at.clone().add(st.n)).sub(toScreen(st.at));
  let d = sdir.lengthSq() > 1e-6 ? new THREE.Vector2(e.clientX, e.clientY).sub(st.start).dot(sdir) / sdir.lengthSq() : 0;
  if (snapping()) d = stepSnap(d, settings.snap.move);
  const u = st.x.units[0]!;
  if (u.solid) {
    const L = u.size.getComponent(st.axis), f = new THREE.Vector3(1, 1, 1).setComponent(st.axis, Math.max(0.01, L + d) / L);
    stretchUnit(st.x, u, f, u.q, st.at.clone().addScaledVector(st.n, -L)); // the other side stays put
    view.update(level, u.idx); view.showSelection(level, selected);
    hint(`Stretch ${fmt(L * f.getComponent(st.axis) - L)} · length ${fmt(L * f.getComponent(st.axis))}`);
    return;
  }
  const lb = view.localBox(st.o0.prefab)!;
  const b = objectBox(st.o0, lb);
  const L0 = b.size.getComponent(st.axis);
  d = Math.max(d, 0.01 - L0);
  b.size.setComponent(st.axis, L0 + d);
  b.center.addScaledVector(st.n, d / 2);
  const m = boxToObject(b, { prefab: st.o0.prefab, color: st.o0.color, concreteType: st.o0.concreteType }, lb, st.o0.id);
  level.objects[st.i] = { ...st.o0, position: m.position, scale: st.o0.scale.map((v, k) => (k === st.axis ? Math.sign(v || 1) * Math.abs(m.scale[k]!) : v)) as LevelObject["scale"] };
  view.update(level, [st.i]); view.showSelection(level, selected); drawKnobs(); scheduleProps();
  hint(`Stretch ${fmt(d)} · length ${fmt(L0 + d)}`);
});
window.addEventListener("pointerup", () => {
  if (!stretch || !level) return;
  const st = stretch; stretch = null; hint(null);
  if (st.x.units[0]!.solid) { if (st.x.stretched) endXform(st.x, "Stretch"); else afterSelection(); return; }
  if (JSON.stringify(level.objects[st.i]) !== JSON.stringify(st.o0)) { history.push("Stretch", st.before); markDirty(); }
  afterSelection();
});

// ---------- your own shortcuts (Settings) ----------
function runAction(id: string): void {
  const ed = edit;
  const R: Record<string, () => unknown> = {
    search: findCommand, add: addMenu, full: toggleFull, open: doOpen, save: () => doSave(false), saveAs: () => doSave(true), test: () => doTest("start"), testHere: () => doTest("here"),
    undo: () => undo(false), redo: () => undo(true),
    grab: () => startModal("grab"), rotate: () => startModal("rotate"), scale: () => startModal("scale"),
    toolSelect: () => setTool("select"), toolMove: () => setTool("move"), toolRotate: () => setTool("rotate"), toolScale: () => setTool("scale"),
    duplicate: () => duplicate(false), dupGrab: () => duplicate(true), repeat: () => repeatLast(1), delete: deleteSelection,
    copy: copySelection, paste: () => paste(), pasteHere: () => paste(true), cut: () => { copySelection(); deleteSelection(); },
    selectAll, selectNone: () => { if (armedPrefab) armPrefab(null); else setSelection([]); }, invert: invertSelection,
    selectMenu: () => openMenu(lastMouse.x, lastMouse.y, selectItems()), selectLinked, focus: frameSelection, drop: dropToGround,
    hide: hideSelected, isolate, unhide: unhideAll, mirror: () => openMenu(lastMouse.x, lastMouse.y, mirrorItems()), wire: toggleWire, editShape: enterEdit,
    editDone: () => exitEdit(true), edges: () => setSelMode("edge"), faces: () => setSelMode("face"),
    eMove: () => ed?.startModal("move"), eRotate: () => ed?.startModal("rotate"), eScale: () => ed?.startModal("scale"),
    extrude: () => ed?.startModal("extrude"), inset: () => ed?.startModal("inset"), bevel: () => ed?.startModal("bevel"),
    loopCut: () => setTool("cut"), group: () => void groupSelection(), ungroup: () => ungroupSelection(), fan: () => startTool("fan"), chain: () => startTool("chain"), join: () => startTool("join"), joints: () => startTool("joints"), array: () => startTool("array"), path: () => startTool("path"), wireTool: () => startTool("wire"), chunks: () => startTool("chunks"), measure: () => startTool("measure"), bridge: () => ed?.bridge(), selectLoop: () => ed?.selectLoop(), deletePart: () => ed?.deleteParts(),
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
  edgeLines.value = settings.edgeLines ? 1 : 0;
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
  const close = () => { ov.remove(); window.removeEventListener("keydown", escClose, true); syncToolbar(); refreshActions(); placeGizmo(); };
  const escClose = (e: KeyboardEvent) => { if (e.key === "Escape" && !capturingKey) { e.stopImmediatePropagation(); close(); } };
  window.addEventListener("keydown", escClose, true);
  const save = () => { saveSettings(); applyInterfaceSettings(); };

  const draw = () => {
    box.textContent = "";
    const head = document.createElement("header");
    head.innerHTML = "<h2>Settings</h2>";
    const x = document.createElement("button"); x.innerHTML = icon("close", 14); x.ariaLabel = "Close"; x.onclick = close; head.append(x);
    const tabs = document.createElement("div"); tabs.className = "stabs";
    for (const [id, name] of [["controls", "Controls"], ["shortcuts", "Shortcuts"], ["interface", "Display"], ["editing", "Editing"]] as const) {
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
      row(label, numField({ value: get(), min, max, step, unit: unit === "×" ? "" : unit, bar: true, set: (_f, v) => { if (v !== null) { set(v); save(); } } }));
    };
    const check = (label: string, get: () => boolean, set: (v: boolean) => void, note?: string) => {
      const c = document.createElement("input"); c.type = "checkbox"; c.checked = get();
      c.onchange = () => { set(c.checked); save(); };
      row(label, c, undefined, note);
    };
    const select = (label: string, opts: [string, string][], get: () => string, set: (v: string) => void) => {
      const s = document.createElement("select"); s.className = "w";
      for (const [v, n] of opts) s.add(new Option(n, v));
      s.value = get();
      s.onchange = () => { set(s.value); save(); draw(); };
      row(label, s);
    };
    const number = (label: string, step: number, min: number, get: () => number, set: (v: number) => void) => {
      row(label, numField({ value: get(), min, step, set: (_f, v) => { if (v !== null) { set(v); save(); } } }));
    };
    /** A button that waits for the next key press. */
    const keyButton = (current: string, changed: boolean, onKey: (combo: string) => void) => {
      const b = document.createElement("button"); b.className = "keybtn" + (changed ? " changed" : "");
      b.textContent = prettyCombo(current);
      b.title = "Click to change";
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
    const mini = (text: string, title: string, fn: () => void, ic?: IconName) => { const b = document.createElement("button"); b.className = "mini"; b.textContent = text; if (ic) b.innerHTML = icon(ic, 14); b.title = title; b.onclick = fn; return b; };

    if (settingsTab === "controls") {
      select("Layout", [["shredsauce", "Shredsauce"], ["blender", "Blender"], ["unity", "Unity"]], () => settings.keymap, (v) => {
        setKeymap(v as typeof settings.keymap);
      });
      h("Camera");
      slider("Move speed", 5, 300, 5, () => settings.moveSpeed, (v) => { settings.moveSpeed = v; });
      slider("Look sensitivity", 0.2, 3, 0.1, () => settings.lookSens, (v) => { settings.lookSens = v; }, "×");
      slider("Orbit sensitivity", 0.2, 3, 0.1, () => settings.orbitSens, (v) => { settings.orbitSens = v; }, "×");
      slider("Zoom speed", 0.2, 3, 0.1, () => settings.zoomSpeed, (v) => { settings.zoomSpeed = v; }, "×");
      check("Invert look up/down", () => settings.invertY, (v) => { settings.invertY = v; });
      h("Camera keys");
      const used = (c: string, except: string) => CAMERA_KEYS.find((k) => k.id !== except && settings.camKeys[k.id] === c)?.label;
      for (const k of CAMERA_KEYS) {
        const cur = settings.camKeys[k.id] ?? k.def;
        const clash = used(cur, k.id);
        row(k.label, keyButton(cur, cur !== k.def, (c) => { settings.camKeys[k.id] = c; save(); }),
          cur !== k.def ? mini("", "Reset", () => { settings.camKeys[k.id] = k.def; save(); draw(); }, "reset") : undefined,
          clash ? `Same key as "${clash}"` : undefined);
      }
      body.append(Object.assign(document.createElement("div"), { className: "muted", textContent: settings.keymap === "shredsauce" ? "Shift: 3× faster" : "Hold right mouse to fly. Shift: 3× faster" }));
    } else if (settingsTab === "shortcuts") {
      h("Mouse");
      const g = document.createElement("div"); g.className = "gestures";
      for (const [k, v] of [["Shift+click", "add to selection"], ["Drag", "box select"], ["Right-click", "menu"], ["Double-click", "one object in a group"], ["Ctrl while moving", "flip snap"], ["X / Y / Z while moving", "lock an axis (twice: object's own)"], ["Alt+click an edge", "whole edge loop"], ["Wheel in a tool", "main number"]]) g.append(Object.assign(document.createElement("b"), { textContent: k }), Object.assign(document.createElement("span"), { textContent: v }));
      body.append(g);
      const keyOf = (a: KeyAction) => (a.id in settings.keys ? settings.keys[a.id]! : defaultsFor(a, settings.keymap)[0] ?? "");
      for (const group of ["General", "Objects", "Shape editing"] as const) {
        h(group);
        for (const a of ACTIONS.filter((x) => x.group === group)) {
          const cur = keyOf(a);
          const changed = a.id in settings.keys;
          const clash = cur ? ACTIONS.find((o) => o !== a && (o.ctx === a.ctx || o.ctx === "always" || a.ctx === "always") && keyOf(o) === cur) : undefined;
          const camClash = cur && settings.keymap === "shredsauce" && a.ctx !== "always" && Object.values(settings.camKeys).includes(cur) ? "a camera key" : "";
          const tools = document.createElement("span");
          if (changed) tools.append(mini("", "Reset", () => { delete settings.keys[a.id]; save(); draw(); }, "reset"));
          if (cur) tools.append(mini("", "Clear", () => { settings.keys[a.id] = ""; save(); draw(); }, "close"));
          row(a.label, keyButton(cur, changed, (c) => { settings.keys[a.id] = c; save(); }), tools,
            clash ? `Same key as "${clash.label}"` : camClash ? `Same key as ${camClash}` : undefined);
        }
      }
    } else if (settingsTab === "interface") {
      select("Interface size", [["1", "100%"], ["1.15", "115%"], ["1.3", "130%"], ["1.5", "150%"]], () => String(settings.uiScale || 1), (v) => { settings.uiScale = parseFloat(v); });
      check("Shadows", () => settings.shadows, (v) => { settings.shadows = v; });
      check("Block edge lines", () => settings.edgeLines, (v) => { settings.edgeLines = v; edgeLines.value = v ? 1 : 0; });
      check("Highlight under mouse", () => settings.hoverOutline, (v) => { settings.hoverOutline = v; });
      check("Button row", () => settings.showActionBar, (v) => { settings.showActionBar = v; });
      check("Mouse hints", () => settings.showMouseHint, (v) => { settings.showMouseHint = v; });
      check("Object shelf", () => settings.showShelf, (v) => { settings.showShelf = v; syncToolbar(); });
      select("Look", VIEW_MODES.map(([v, n]) => [v, n] as [string, string]), () => settings.viewMode, (v) => setViewMode(v as typeof settings.viewMode));
    } else {
      h("Objects");
      select("Arrows follow", [["local", "Object"], ["global", "World"]], () => settings.orientation, (v) => { settings.orientation = v as "local" | "global"; });
      check("Place upright", () => settings.placeUpright, (v) => { settings.placeUpright = v; });
      check("Group placed parts", () => settings.groupParts, (v) => { settings.groupParts = v; });
      row("Your name on shared parts", textField(settings.author, (v) => { settings.author = v.trim().slice(0, 40); save(); }));
      h("Snap steps");
      number("Move (m)", 0.01, 0.001, () => settings.snap.move, (v) => { settings.snap.move = v; });
      number("Rotate (°)", 1, 0.1, () => settings.snap.rotate, (v) => { settings.snap.rotate = v; });
      number("Scale", 0.01, 0.001, () => settings.snap.scale, (v) => { settings.snap.scale = v; });
      h("Shape");
      number("Precision", 0.01, 0.005, () => settings.precision, (v) => { settings.precision = v; });
      select("Start with", [["face", "Faces"], ["edge", "Edges"]], () => settings.selMode, (v) => { settings.selMode = v as "edge" | "face"; });
      h("Testing");
      select("Start", [["start", "From the start"], ["here", "From here"], ["feature", "Before the selection"]], () => settings.testFrom, (v) => { settings.testFrom = v as "start" | "here" | "feature"; syncTestButton(); });
      number("Run-up (m)", 1, 1, () => settings.runUp, (v) => { settings.runUp = v; });
    }
    const foot = document.createElement("footer");
    const resetKeys = mini("Reset shortcuts", "", async () => {
      if (!(await ask("Reset all shortcuts and camera keys?", "Reset shortcuts"))) return;
      settings.keys = {}; settings.camKeys = { ...DEFAULT_SETTINGS().camKeys }; save(); draw();
    });
    const resetAll = mini("Reset all settings", "", async () => {
      if (!(await ask("Reset all settings? Levels and parts stay.", "Reset all"))) return;
      Object.assign(settings, DEFAULT_SETTINGS()); save(); setKeymap(settings.keymap); draw();
    });
    const left = document.createElement("span"); left.append(resetKeys, resetAll);
    foot.append(left);
    box.append(head, tabs, body, foot);
  };
  draw();
  document.body.append(ov);
}
// ---------- start screen ----------
function buildStart(): void {
  const el = $("dropHint");
  el.innerHTML = `<div class="splash"><div class="pic" style="background-image:url(./splash.webp)"><h1>Sauce Editor</h1></div><div class="cols"><div>
    <div class="st">New</div><button class="sl" id="btnPractice">${icon("mountain", 14)}<span>Practice Level</span></button>
    <div class="st">Open</div><button class="sl" id="btnOpen2">${icon("open", 14)}<span>Open Level…</span><span class="r">Ctrl+O</span></button>
    <button class="sl" id="btnRecover" style="display:none">${icon("history", 14)}<span>Recover Unsaved</span><span class="r"></span></button></div><div>
    <div class="st">Edit Your Own Level</div><a class="sl" href="${HELPER_ZIP}">${icon("download", 14)}<span>Get the Helper</span></a>
    <div class="st">Controls</div><div class="keys"></div></div></div></div>`;
  const keys = settings.keymap === "shredsauce" ? [["WASD", "Move"], ["Q / E", "Down / Up"], ["Right-Drag", "Look"]] : settings.keymap === "unity" ? [["Alt+Drag", "Orbit"], ["Right-Drag", "Look"], ["Wheel", "Zoom"]] : [["Middle-Drag", "Orbit"], ["Shift+Middle", "Pan"], ["Wheel", "Zoom"]];
  for (const t of keys.flat()) el.querySelector(".keys")!.append(Object.assign(document.createElement("span"), { textContent: t }));
  $("btnPractice").onclick = () => void openPractice();
  $("btnOpen2").onclick = () => void doOpen();
  $("btnRecover").onclick = () => { showRecover = !showRecover; void offerRecovery(); };
}
/** Something to look at behind the start screen: the empty practice slope. */
async function showSlope(): Promise<void> {
  try {
    const l = readLevel(await practiceBytes());
    if (level || terrain) return;
    terrain = buildTerrain(l); groundVersion++; paintTerrain(); scene.add(terrain);
    const st = l.objects.find((o) => o.prefab === START), at = st ? toThreePos(st.position) : new THREE.Vector3(0, 400, -1000);
    rig.frame(at.clone().add(new THREE.Vector3(0, -10, 60)), 45); rig.orbitTo(1.12, Math.PI);
  } catch { /* just the sky then */ }
}
// ---------- panel sizes ----------
function dragSplit(id: string, start: () => number, set: (v: number) => void, axis: "x" | "y", flip: number): void {
  $(id).addEventListener("pointerdown", (e) => {
    e.preventDefault();
    const p0 = axis === "x" ? e.clientX : e.clientY, v0 = start(), z = settings.uiScale || 1;
    const move = (m: PointerEvent) => set(v0 + (flip * ((axis === "x" ? m.clientX : m.clientY) - p0)) / z);
    const up = () => { window.removeEventListener("pointermove", move); window.removeEventListener("pointerup", up); try { localStorage.setItem("sauce-split", JSON.stringify(split)); } catch {} };
    window.addEventListener("pointermove", move); window.addEventListener("pointerup", up);
  });
}
const split = (() => { try { return { side: 300, out: 246, ...(JSON.parse(localStorage.getItem("sauce-split") ?? "{}") as object) }; } catch { return { side: 300, out: 246 }; } })();
const setSide = (v: number) => { split.side = Math.max(230, Math.min(window.innerWidth * 0.5, v)); document.body.style.setProperty("--side", `${split.side}px`); };
const setOut = (v: number) => { split.out = Math.max(60, Math.min(window.innerHeight * 0.7, v)); document.body.style.setProperty("--out", `${split.out}px`); };
setSide(split.side); setOut(split.out);
dragSplit("splitRight", () => split.side, setSide, "x", -1); dragSplit("splitSide", () => split.out, setOut, "y", 1);

// ---------- wire up ----------
// A clicked button shouldn't keep the keyboard (Space would press it again); Tab users keep their place.
document.addEventListener("click", (e) => { const b = (e.target as HTMLElement).closest?.("button"); if (b && e.detail > 0 && !b.closest("#askOverlay, #settingsOverlay")) b.blur(); });
$("btnTest").onclick = () => doTest();
$("btnTestMenu").onclick = (e) => { const r = (e.currentTarget as HTMLElement).getBoundingClientRect(); openMenu(r.left, r.bottom + 4, testItems(), { owner: $("btnTestMenu") }); };
syncTestButton();
void navigator.storage?.persist?.().catch(() => false); // ask the browser not to clear parts and backups
window.addEventListener("beforeunload", (e) => { if (dirty) { e.preventDefault(); e.returnValue = ""; } });

applyInterfaceSettings();
syncToolbar();
refreshActions();
buildPalette();
buildStart();
void reopenTab().then((back) => { if (back) return; void showSlope(); void offerRecovery(); });
afterSelection();

// Test hooks (used by automated checks; harmless in normal use).
const hooks = {
  openBytes: (name: string, bytes: Uint8Array) => fromBytes(name, null, bytes).then(openFile),
  get level() { return level; },
  get selected() { return [...selected]; },
  select: (i: number[]) => setSelection(i),
  settling: () => !!settling, write: () => (settle(), level ? writeLevel(level) : null),
  settings, setKeymap, setTool, gizmo, camera, rig, toScreen: (v: number[]) => toScreen(new THREE.Vector3(v[0], v[1], v[2])).toArray(),
  threePos: (i: number) => (level ? toThreePos(level.objects[i]!.position).toArray() : null),
  align, distribute, dropToGround, copySelection, paste: () => paste(), isolate, unhideAll, selectSimilar,
  view: (v: "front" | "top") => rig.view(v),
  hidden: () => [...view.hidden],
  get edit() { return edit; },
  pivotDots: () => pivotPick?.map((v) => v.toArray()) ?? [],
  customPivot: () => customPivot?.toArray() ?? null,
  knobs: () => knobInfo.map((k) => ({ axis: k.axis, pos: k.pos.toArray(), n: k.n.toArray() })),
  unityEuler, saveAsPart, groups, parts: () => parts, origin: () => origin, importParts,
  readBack: (b: Uint8Array) => readLevel(b), checkShapes, offShapes: () => (settle(), view.solids.list.filter((s) => offShape(s)).length), offDetail: () => { settle(); return view.solids.list.filter((s) => offShape(s)).map((s) => { const idx = view.solids.members(s), boxes = idx.map((i) => objectBox(level!.objects[i]!, view.localBox(level!.objects[i]!.prefab) ?? unitBox)); return { m: compareShape(meshOf(s.cells(), idx, styleIn(s)), boxes, terrainHeight), eps: s.mem.eps, cells: s.cells().map((c) => ({ pts: c.pts.map((p) => p.toArray()), loops: c.loops, style: c.style })), boxes: boxes.map((b) => [b.center.toArray(), b.q.toArray(), b.size.toArray()]), ground: terrainHeight(boxes[0]!.center.x, boxes[0]!.center.z) }; }); }, solidCount: () => view.solids.list.length, membersAt: (i: number) => { const s = level && view.solidAt(level, i); return s ? view.solids.members(s) : null; },
  threePosOf: (u: [number, number, number]) => toThreePos(u).toArray(),
  testStart: (f: TestFrom) => { const r = testStart(f); return r && { pos: fromThreePos(r.pos), dir: r.dir.toArray() }; },
  insert: (objs: LevelObject[]) => { if (level) { history.push("Add", level.objects); insertObjects(objs); markDirty(); } },
  terrainHeight,
  validate: () => (level ? validateLevel(level) : []),
  trees: () => trees.count, tset, rebuildBlocks, joinShape, splitShape, setSolidShapes, units: () => (settle(), unitsOf(selected)).map((u) => ({ n: u.idx.length, solid: !!u.solid, pose: u.solid && { center: fromThreePos(u.solid.pose().center), size: u.solid.pose().size.toArray(), rot: unityEuler(fromThreeQuat(u.solid.pose().q)) } })), solids: () => view.solids.list.length,
  enterEdit, exitEdit, mirrorSelection, subtractSelection, selectLinked, selectSameColor, setSelMode,
  adjust, addItems, editItems, viewItems, fileItems, appItems, helpItems, shapeItems, shapeSelectItems, buildItems, selectItems, contextActions, setRightTab, setViewMode, findCommand,
  tool: () => ({ id: toolPanel.current?.id ?? null, values: { ...toolPanel.values }, objects: toolPanel.preview }),
  actions: () => currentActions().map((a) => a.label),
  corners: (i: number) => (level ? view.corners(level, i).map((p) => fromThreePos(p)) : null),
};
Object.defineProperty(window, "sauce", { get: () => { wake(); return hooks; } });
