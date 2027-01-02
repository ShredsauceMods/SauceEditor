import * as THREE from "three";
import type { Soup } from "./geom/modelFit";

export const MODEL_FILES = /\.(glb|gltf|obj|stl)$/i;
type Rgb = [number, number, number];

/** Read a 3D model into triangles with colors. Files that came with it (.bin, .mtl, pictures) are found by name. */
export async function readModel(files: File[]): Promise<Soup & { missing: string[] }> {
  const main = files.find((f) => MODEL_FILES.test(f.name)); if (!main) throw new Error("No 3D model in there.");
  const ext = main.name.toLowerCase().split(".").pop(), extra = new Map(files.map((f) => [f.name.toLowerCase(), f])), urls: string[] = [], missing: string[] = [];
  const man = new THREE.LoadingManager(), waiting = new Promise<void>((done) => { man.onLoad = done; setTimeout(done, 8000); });
  man.setURLModifier((u) => {
    if (/^(blob|data):/.test(u)) return u; const name = decodeURIComponent(u).replace(/^.*[\\/]/, "").toLowerCase(), f = extra.get(name);
    if (!f) { missing.push(name); return "data:,"; } const x = URL.createObjectURL(f); urls.push(x); return x;
  });
  let root: THREE.Object3D;
  try {
    if (ext === "stl") { const { STLLoader } = await import("three/examples/jsm/loaders/STLLoader.js"); root = new THREE.Mesh(new STLLoader().parse(await main.arrayBuffer()), new THREE.MeshStandardMaterial({ color: 0xb0b4ba })); root.rotation.x = -Math.PI / 2; }
    else if (ext === "obj") {
      const { OBJLoader } = await import("three/examples/jsm/loaders/OBJLoader.js"), l = new OBJLoader(man), mtl = files.find((f) => /\.mtl$/i.test(f.name));
      if (mtl) { const { MTLLoader } = await import("three/examples/jsm/loaders/MTLLoader.js"), m = new MTLLoader(man).parse(await mtl.text(), ""); m.preload(); l.setMaterials(m); if (/^\s*map_Kd/m.test(await mtl.text())) await waiting; }
      root = l.parse(await main.text());
    } else {
      const { GLTFLoader } = await import("three/examples/jsm/loaders/GLTFLoader.js");
      root = (await new GLTFLoader(man).parseAsync(ext === "gltf" ? await main.text() : await main.arrayBuffer(), "")).scene;
    }
  } catch (e) {
    const m = String((e as Error)?.message ?? e);
    if (/draco|meshopt|ktx/i.test(m)) throw new Error("This model is compressed. Export it again without compression.");
    if (missing.length) throw new Error(`Missing: ${[...new Set(missing)].slice(0, 3).join(", ")}. Drop those files in together with the model.`);
    throw new Error("Couldn't read this model.");
  } finally { setTimeout(() => urls.forEach((u) => URL.revokeObjectURL(u)), 10000); }
  const s = soupOf(root); if (!s.pos.length) throw new Error("This model is empty."); return Object.assign(s, { missing: [...new Set(missing)] });
}

/** All triangles of a model. */
export function soupOf(root: THREE.Object3D): Soup {
  root.updateMatrixWorld(true);
  const pos: number[] = [], uvs: number[] = [], tint: number[] = [], mat: number[] = [], mats: Soup["mats"] = [], v = new THREE.Vector3(), t2 = new THREE.Vector2(); let anyUv = false, anyTint = false;
  const pics = new Map<unknown, Soup["mats"][number]["pic"]>(), pixels = (t: THREE.Texture | null) => {
    const img = t?.image as (CanvasImageSource & { width: number; height: number }) | undefined; if (!img?.width) return null; if (pics.has(img)) return pics.get(img)!;
    let d: Soup["mats"][number]["pic"] = null;
    try { const k = Math.min(1, 512 / Math.max(img.width, img.height)), c = document.createElement("canvas"); c.width = Math.max(1, Math.round(img.width * k)); c.height = Math.max(1, Math.round(img.height * k)); const x = c.getContext("2d", { willReadFrequently: true })!; x.drawImage(img, 0, 0, c.width, c.height); d = { w: c.width, h: c.height, data: x.getImageData(0, 0, c.width, c.height).data }; } catch { /* unreadable picture: plain color */ }
    pics.set(img, d); return d;
  };
  root.traverse((o) => {
    const m = o as THREE.SkinnedMesh; if (!m.isMesh || !m.visible) return; const g = m.geometry, p = g.getAttribute("position"); if (!p) return;
    const ix = g.index, count = ix ? ix.count : p.count, uv = g.getAttribute("uv"), vc = g.getAttribute("color"), list = Array.isArray(m.material) ? m.material : [m.material], groups = g.groups.length && Array.isArray(m.material) ? g.groups : [{ start: 0, count, materialIndex: 0 }];
    for (const gr of groups) {
      const mt = list[gr.materialIndex ?? 0] as THREE.MeshStandardMaterial | undefined; if (!mt || mt.visible === false || (mt.transparent && mt.opacity < 0.15)) continue;
      const base = mt.color ?? new THREE.Color(0.7, 0.7, 0.7), map = mt.map ?? null, pic = pixels(map); map?.updateMatrix(); const id = mats.push({ color: [base.r, base.g, base.b] as Rgb, pic }) - 1;
      for (let i = gr.start; i + 2 < Math.min(count, gr.start + gr.count); i += 3) {
        mat.push(id);
        for (const q of [0, 1, 2]) {
          const k = ix ? ix.getX(i + q) : i + q; if (m.isSkinnedMesh) m.getVertexPosition(k, v); else v.fromBufferAttribute(p, k); v.applyMatrix4(m.matrixWorld); pos.push(v.x, v.y, v.z);
          if (pic && uv) { t2.fromBufferAttribute(uv as THREE.BufferAttribute, k).applyMatrix3(map!.matrix); uvs.push(t2.x, map!.flipY ? 1 - t2.y : t2.y); anyUv = true; } else uvs.push(0, 0);
          if (vc && mt.vertexColors) { tint.push(vc.getX(k), vc.getY(k), vc.getZ(k)); anyTint = true; } else tint.push(1, 1, 1);
        }
      }
    }
  });
  return { pos: new Float32Array(pos), uv: anyUv ? new Float32Array(uvs) : null, tint: anyTint ? new Float32Array(tint) : null, mat: new Uint16Array(mat), mats };
}
