import * as THREE from "three";
import { TransformControls } from "three/examples/jsm/controls/TransformControls.js";

export type GizmoMode = "translate" | "rotate" | "scale";

/**
 * Move / rotate / scale gizmo (three.js TransformControls) driving a proxy object at the
 * selection's pivot. The editor turns the proxy's change into changes on the real objects.
 *
 * The level is shown with X mirrored (Shredsauce is left-handed), so the gizmo's X handles are
 * mirrored too: the red arrow points toward the game's +X.
 */
export class Gizmo {
  readonly tc: TransformControls;
  readonly proxy = new THREE.Object3D();
  private active = false;

  startPosition = new THREE.Vector3();
  startQuaternion = new THREE.Quaternion();

  onBegin: () => void = () => {};
  onChange: () => void = () => {};
  onEnd: () => void = () => {};

  constructor(camera: THREE.Camera, dom: HTMLElement, scene: THREE.Scene) {
    this.tc = new TransformControls(camera, dom);
    this.tc.size = 0.9;
    scene.add(this.proxy);
    scene.add(this.tc.getHelper());
    this.tc.attach(this.proxy);
    mirrorXHandles(this.tc);
    this.tc.addEventListener("dragging-changed", (e) => {
      if ((e as unknown as { value: boolean }).value) {
        this.startPosition.copy(this.proxy.position);
        this.startQuaternion.copy(this.proxy.quaternion);
        this.proxy.scale.set(1, 1, 1);
        this.onBegin();
      } else {
        this.onEnd();
        this.proxy.scale.set(1, 1, 1);
      }
    });
    this.tc.addEventListener("objectChange", () => { if (this.tc.dragging) this.onChange(); });
    this.setVisible(false);
  }

  /** True while the pointer is over a handle or dragging one (so clicks don't select through it). */
  get busy(): boolean { return this.active && this.hasTarget && (this.tc.dragging || this.tc.axis !== null); }
  get dragging(): boolean { return this.tc.dragging; }

  setMode(mode: GizmoMode | null): void {
    if (mode) this.tc.setMode(mode);
    this.active = mode !== null;
    this.setVisible(this.active && this.hasTarget);
  }

  private hasTarget = false;
  /** Put the gizmo at a pivot with an orientation (identity for global axes). */
  place(pivot: THREE.Vector3 | null, quaternion: THREE.Quaternion): void {
    this.hasTarget = !!pivot;
    if (!pivot && !this.tc.dragging) this.tc.axis = null; // forget a handle hovered before it was hidden
    if (pivot && !this.tc.dragging) {
      this.proxy.position.copy(pivot);
      this.proxy.quaternion.copy(quaternion);
      this.proxy.scale.set(1, 1, 1);
    }
    this.setVisible(this.active && this.hasTarget);
  }

  setSpace(space: "world" | "local"): void { this.tc.setSpace(space); }

  setSnap(move: number | null, rotateDeg: number | null, scale: number | null): void {
    this.tc.setTranslationSnap(move);
    this.tc.setRotationSnap(rotateDeg === null ? null : THREE.MathUtils.degToRad(rotateDeg));
    this.tc.setScaleSnap(scale);
  }

  private setVisible(v: boolean): void {
    this.tc.enabled = v;
    this.tc.getHelper().visible = v;
  }
}

function mirrorXHandles(tc: TransformControls): void {
  const gizmo = (tc as unknown as { _gizmo: { gizmo: Record<string, THREE.Object3D>; picker: Record<string, THREE.Object3D> } })._gizmo;
  const flip = new THREE.Matrix4().makeScale(-1, 1, 1);
  for (const group of [gizmo.gizmo, gizmo.picker]) {
    for (const mode of ["translate", "scale"]) {
      for (const handle of group[mode]?.children ?? []) {
        if (!handle.name.includes("X")) continue;
        const m = handle as THREE.Mesh;
        if (!m.geometry) continue;
        m.geometry.applyMatrix4(flip);
        const mats = Array.isArray(m.material) ? m.material : [m.material];
        for (const mat of mats) if (mat) (mat as THREE.Material).side = THREE.DoubleSide;
      }
    }
  }
}
