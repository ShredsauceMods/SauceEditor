import * as THREE from "three";
import { settings } from "./settings";

/**
 * Viewport navigation, following the chosen keymap:
 *  Blender: middle drag orbit · Shift+middle pan · Ctrl+middle zoom · Alt+left orbit (no middle button)
 *  Unity:   Alt+left orbit · middle drag pan · Alt+right zoom
 *  Shredsauce (like the game's own editor): WASD always moves (W toward where you look, A/S/D relative
 *           to it), Q/E down/up, right-drag turns the view, middle drag pans, Alt+left orbits
 *  All:     wheel zooms toward the cursor · right-drag + WASD/QE flies · numpad views
 */
const moveKeys = () => new Set(Object.values(settings.camKeys));
export class CameraRig {
  target = new THREE.Vector3(0, 380, -900);
  private spherical = new THREE.Spherical(160, 1.05, Math.PI);
  private dragging: "orbit" | "pan" | "zoom" | "fly" | null = null;
  /** Point under the cursor, for zooming toward it. Set by the editor. */
  pickPoint: ((clientX: number, clientY: number) => THREE.Vector3 | null) | null = null;
  private last = new THREE.Vector2();
  private keys = new Set<string>();
  private flyYaw = 0;
  private flyPitch = 0;
  flySpeed = settings.moveSpeed || 60;
  /** Called when the wheel changes the fly speed (so it can be saved). */
  speedChanged: ((v: number) => void) | null = null;
  /** Called after the camera moved by keys. */
  moved: (() => void) | null = null;
  /** Set by the editor: true while keys belong to something else (an operation being typed). */
  keysBlocked: () => boolean = () => false;
  /** Set by the editor: does Shift + this key do something else (Shift+D duplicates)? */
  shiftTaken: (code: string) => boolean = () => false;

  constructor(readonly camera: THREE.PerspectiveCamera, private dom: HTMLElement) {
    dom.addEventListener("pointerdown", this.onDown);
    window.addEventListener("pointermove", this.onMove);
    window.addEventListener("pointerup", this.onUp);
    dom.addEventListener("wheel", this.onWheel, { passive: false });
    dom.addEventListener("contextmenu", (e) => e.preventDefault());
    window.addEventListener("keydown", (e) => {
      if (this.dragging === "fly") { this.keys.add(e.code); e.preventDefault(); return; }
      if (this.walkKey(e)) { this.keys.add(e.code); e.preventDefault(); }
      else if (e.code === "ShiftLeft" || e.code === "ShiftRight") this.keys.add(e.code); // hold Shift while moving: faster
    });
    window.addEventListener("keyup", (e) => {
      this.keys.delete(e.code);
      // macOS sends no key-up for keys let go while Cmd is held, so a camera key could stay "down"
      if (e.key === "Meta") this.keys.clear();
    });
    window.addEventListener("keydown", (e) => { if (e.key === "Meta") this.keys.clear(); });
    window.addEventListener("blur", () => this.keys.clear());
    this.apply();
  }

  get busy(): boolean { return this.dragging !== null; }
  /** Where the camera is, as plain numbers. */
  get pose(): number[] { const s = this.spherical; return [...this.target.toArray(), s.radius, s.phi, s.theta]; }
  set pose(v: number[]) { this.target.fromArray(v); this.spherical.set(v[3]!, v[4]!, v[5]!); this.apply(); }

  /** Shredsauce layout: is this a camera key right now (plain W/A/S/D/Q/E, not typing in a box)? */
  walkKey(e: KeyboardEvent): boolean {
    if (settings.keymap !== "shredsauce" || !moveKeys().has(e.code)) return false;
    if (e.ctrlKey || e.metaKey || e.altKey) return false;
    // Shift = faster. Already moving, Shift + any camera key keeps moving; standing still, a key with its own Shift shortcut does that instead.
    if (e.shiftKey && this.shiftTaken(e.code) && !Object.values(settings.camKeys).some((k) => k !== e.code && this.keys.has(k)) && !this.keys.has(e.code)) return false;
    const t = e.target as HTMLElement | null;
    if (t && (t.tagName === "INPUT" || t.tagName === "SELECT" || t.tagName === "TEXTAREA")) return false;
    return !this.keysBlocked();
  }

  private onDown = (e: PointerEvent) => {
    const unity = settings.keymap === "unity" || settings.keymap === "shredsauce";
    if (e.button === 0 && e.altKey) {
      this.dragging = "orbit";
    } else if (e.button === 1) {
      this.dragging = unity ? "pan" : e.shiftKey ? "pan" : e.ctrlKey || e.metaKey ? "zoom" : "orbit";
    } else if (e.button === 2 && e.altKey) {
      this.dragging = "zoom";
    } else if (e.button === 2) {
      this.dragging = "fly";
      const dir = new THREE.Vector3();
      this.camera.getWorldDirection(dir);
      this.flyYaw = Math.atan2(dir.x, dir.z);
      this.flyPitch = Math.asin(THREE.MathUtils.clamp(dir.y, -1, 1));
    } else return;
    this.last.set(e.clientX, e.clientY);
    this.dom.setPointerCapture(e.pointerId);
    e.preventDefault();
  };

  private onMove = (e: PointerEvent) => {
    if (!this.dragging) return;
    const dx = e.clientX - this.last.x, dy = e.clientY - this.last.y;
    this.last.set(e.clientX, e.clientY);
    if (this.dragging === "orbit") {
      const os = 0.005 * settings.orbitSens, oy = settings.invertY ? -1 : 1;
      this.spherical.theta -= dx * os;
      this.spherical.phi = THREE.MathUtils.clamp(this.spherical.phi - dy * os * oy, 0.02, Math.PI - 0.02);
      this.apply();
    } else if (this.dragging === "pan") {
      const scale = (this.spherical.radius * Math.tan(THREE.MathUtils.degToRad(this.camera.fov / 2)) * 2) / this.dom.clientHeight;
      const right = new THREE.Vector3().setFromMatrixColumn(this.camera.matrix, 0);
      const up = new THREE.Vector3().setFromMatrixColumn(this.camera.matrix, 1);
      this.target.addScaledVector(right, -dx * scale).addScaledVector(up, dy * scale);
      this.apply();
    } else if (this.dragging === "zoom") {
      this.spherical.radius = THREE.MathUtils.clamp(this.spherical.radius * Math.exp((dy - dx) * 0.005), 1, 6000);
      this.apply();
    } else if (this.dragging === "fly") {
      const ls = 0.003 * settings.lookSens, ly = settings.invertY ? -1 : 1;
      this.flyYaw -= dx * ls;
      this.flyPitch = THREE.MathUtils.clamp(this.flyPitch - dy * ls * ly, -1.5, 1.5);
      const dir = new THREE.Vector3(Math.sin(this.flyYaw) * Math.cos(this.flyPitch), Math.sin(this.flyPitch), Math.cos(this.flyYaw) * Math.cos(this.flyPitch));
      this.target.copy(this.camera.position).addScaledVector(dir, this.spherical.radius);
      this.spherical.setFromVector3(this.camera.position.clone().sub(this.target));
      this.apply();
    }
  };

  private onUp = (e: PointerEvent) => {
    if (!this.dragging) return;
    this.dragging = null;
    if (settings.keymap !== "shredsauce") this.keys.clear();
    try { this.dom.releasePointerCapture(e.pointerId); } catch {}
  };

  private onWheel = (e: WheelEvent) => {
    e.preventDefault();
    if (this.dragging === "fly") {
      this.flySpeed = THREE.MathUtils.clamp(this.flySpeed * (e.deltaY < 0 ? 1.2 : 1 / 1.2), 5, 1000);
      settings.moveSpeed = Math.round(this.flySpeed);
      this.speedChanged?.(this.flySpeed);
      return;
    }
    const zoomIn = e.deltaY < 0;
    const step = Math.pow(0.85, Math.max(0.1, settings.zoomSpeed));
    const f = zoomIn ? step : 1 / step;
    if (zoomIn && this.pickPoint) {
      const p = this.pickPoint(e.clientX, e.clientY);
      if (p) this.target.lerp(p, 1 - f); // zoom toward what's under the cursor
    }
    this.spherical.radius = THREE.MathUtils.clamp(this.spherical.radius * f, 1, 6000);
    this.apply();
  };

  /** Call every frame with seconds elapsed; moves the camera while flying. */
  tick(dt: number): void {
    if (!this.keys.size || (this.dragging !== "fly" && settings.keymap !== "shredsauce")) return;
    const fwd = new THREE.Vector3(); this.camera.getWorldDirection(fwd);
    const right = new THREE.Vector3().crossVectors(fwd, this.camera.up).normalize();
    const move = new THREE.Vector3();
    if (this.keys.has(settings.camKeys.forward!)) move.add(fwd);
    if (this.keys.has(settings.camKeys.back!)) move.sub(fwd);
    if (this.keys.has(settings.camKeys.right!)) move.add(right);
    if (this.keys.has(settings.camKeys.left!)) move.sub(right);
    if (this.keys.has(settings.camKeys.up!)) move.y += 1;
    if (this.keys.has(settings.camKeys.down!)) move.y -= 1;
    if (!move.lengthSq()) return;
    const speed = this.flySpeed * (this.keys.has("ShiftLeft") || this.keys.has("ShiftRight") ? 3 : 1);
    move.normalize().multiplyScalar(speed * dt);
    this.camera.position.add(move);
    this.target.add(move);
    this.moved?.();
  }

  /** Blender numpad views: 1 front, 3 side, 7 top; Ctrl for the opposite side. */
  view(which: "front" | "back" | "right" | "left" | "top" | "bottom"): void {
    const map = { front: [Math.PI / 2, Math.PI], back: [Math.PI / 2, 0], right: [Math.PI / 2, -Math.PI / 2], left: [Math.PI / 2, Math.PI / 2], top: [0.001, Math.PI], bottom: [Math.PI - 0.001, Math.PI] } as const;
    const [phi, theta] = map[which];
    this.spherical.phi = phi; this.spherical.theta = theta;
    this.apply();
  }

  /** Look at the target from the side `dir` points to (three.js space). */
  viewFromDir(dir: THREE.Vector3): void {
    const s = new THREE.Spherical().setFromVector3(dir.clone().normalize());
    this.spherical.phi = THREE.MathUtils.clamp(s.phi, 0.001, Math.PI - 0.001);
    this.spherical.theta = s.theta;
    this.apply();
  }

  orbitTo(phi: number, theta: number): void {
    this.spherical.phi = phi; this.spherical.theta = theta;
    this.apply();
  }

  frame(center: THREE.Vector3, radius: number): void {
    this.target.copy(center);
    this.spherical.radius = Math.max(4, radius * 2.6);
    this.apply();
  }

  private apply(): void {
    if (this.dragging === "fly") {
      this.camera.lookAt(this.target);
      return;
    }
    this.camera.position.setFromSpherical(this.spherical).add(this.target);
    this.camera.lookAt(this.target);
  }
}
