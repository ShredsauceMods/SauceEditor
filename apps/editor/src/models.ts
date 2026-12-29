import { readZip } from "./zip";
import * as THREE from "three";
import { drawing } from "./pictures";
import { OBJLoader } from "three/examples/jsm/loaders/OBJLoader.js";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";

export interface PrefabInfo {
  name: string;
  group: string;
  meshes: string[];
  texture: string | null;
  icon: string | null;
  confidence: string;
  defaultScale: [number, number, number] | null;
  remote: boolean;
}
export interface Manifest { prefabs: Record<string, PrefabInfo> }

export interface PrefabModel {
  geometry: THREE.BufferGeometry;
  material: THREE.Material;
  /** True when we have no model and draw a stand-in box. */
  placeholder: boolean;
}

// All models, textures and icons live in one file, public/models.zip (see public/MODELS.md).
const PACK_URL = "./models.zip";
let manifest: Manifest | null = null;
let pack: Promise<Map<string, Uint8Array>> | null = null;
const blobUrls = new Map<string, string>();

function loadPack(): Promise<Map<string, Uint8Array>> {
  if (!pack) {
    pack = fetch(PACK_URL)
      .then((r) => { if (!r.ok) throw new Error(`models.zip: HTTP ${r.status}`); return r.arrayBuffer(); })
      .then((b) => readZip(new Uint8Array(b)))
      .catch((e) => { console.warn("Model pack unavailable; every object will show as a box.", e); return new Map(); });
  }
  return pack;
}

/** A URL for a file inside the pack (textures, icons), made once and reused. */
function packUrl(files: Map<string, Uint8Array>, path: string, type: string): string | null {
  const cached = blobUrls.get(path);
  if (cached) return cached;
  const data = files.get(path);
  if (!data) return null;
  const url = URL.createObjectURL(new Blob([data as Uint8Array<ArrayBuffer>], { type }));
  blobUrls.set(path, url);
  return url;
}
let packFiles: Map<string, Uint8Array> = new Map();
const cache = new Map<string, Promise<PrefabModel>>();
const boxes = new Map<string, THREE.Box3>();
/** A loaded model's own bounding box, whether or not the level has one of these objects. */
export const boxOf = (prefab: string): THREE.Box3 | null => boxes.get(prefab) ?? null;
const texLoader = new THREE.TextureLoader();
const objLoader = new OBJLoader();

export async function loadManifest(): Promise<Manifest> {
  if (!manifest) {
    packFiles = await loadPack();
    const raw = packFiles.get("manifest.json");
    manifest = raw ? (JSON.parse(new TextDecoder().decode(raw)) as Manifest) : { prefabs: {} };
  }
  return manifest;
}
export function getManifest(): Manifest | null { return manifest; }

/** Readable names for objects the game only has code names for. */
const NAMES: Record<string, string> = { lighttower: "Light tower", bigcylinder: "Big cylinder", sbox: "S box", cbox: "C box", lightsource: "Light source", shinylightcube: "Light cube", PlayerStartPosition: "Player start" };
export function displayName(prefab: string): string {
  const letter = /\/letters\/(alp|num|sym)(.+)$/.exec(prefab);
  if (letter) return letter[1] === "alp" ? `Letter ${letter[2]!.toUpperCase()}` : letter[1] === "num" ? `Number ${letter[2]}` : `Sign ${letter[2]}`;
  const name = manifest?.prefabs[prefab]?.name ?? prefab.split("/").pop() ?? prefab;
  return NAMES[name] ?? name;
}
export function iconUrl(prefab: string): string | null {
  const i = manifest?.prefabs[prefab]?.icon;
  return i ? packUrl(packFiles, i, "image/png") : drawing(prefab);
}
export function isConcrete(prefab: string): boolean { return prefab.includes("concrete"); }

/** Letters are saved about 100 times bigger than other objects, because their models are tiny. */
function placeholder(prefab: string): PrefabModel {
  const size = prefab.includes("/letters/") ? 0.02 : 2, g = new THREE.BoxGeometry(size, size, size);
  return {
    geometry: g,
    material: new THREE.MeshStandardMaterial({ color: 0xff9f43, roughness: 0.8, transparent: true, opacity: 0.85 }),
    placeholder: true,
  };
}

async function loadObj(path: string): Promise<THREE.BufferGeometry[]> {
  const data = packFiles.get(path);
  if (!data) throw new Error(`${path} is missing from models.zip`);
  const text = new TextDecoder().decode(data);
  const group = objLoader.parse(text);
  const out: THREE.BufferGeometry[] = [];
  group.traverse((o) => {
    const m = o as THREE.Mesh;
    if (m.isMesh) {
      const g = m.geometry.clone();
      g.applyMatrix4(m.matrixWorld);
      for (const name of Object.keys(g.attributes)) if (!["position", "normal", "uv"].includes(name)) g.deleteAttribute(name);
      if (!g.getAttribute("uv")) {
        g.setAttribute("uv", new THREE.BufferAttribute(new Float32Array(g.getAttribute("position").count * 2), 2));
      }
      if (!g.getAttribute("normal")) g.computeVertexNormals();
      out.push(g);
    }
  });
  return out;
}

/** 1 = draw thin lines along the edges of blocks. Shared by every block material. */
export const edgeLines = { value: 1 };
/** Draws block edges in the shader: free for any number of blocks, and always one pixel wide. */
function addEdgeLines(m: THREE.MeshStandardMaterial, bb: THREE.Box3): void {
  const size = bb.getSize(new THREE.Vector3());
  m.onBeforeCompile = (sh) => {
    sh.uniforms.uEdge = edgeLines; sh.uniforms.uMin = { value: bb.min.clone() }; sh.uniforms.uSize = { value: size };
    sh.vertexShader = sh.vertexShader.replace("#include <common>", "#include <common>\nvarying vec3 vBoxP; uniform vec3 uMin; uniform vec3 uSize;").replace("#include <begin_vertex>", "#include <begin_vertex>\nvBoxP = (position - uMin) / uSize;");
    sh.fragmentShader = sh.fragmentShader.replace("#include <common>", "#include <common>\nvarying vec3 vBoxP; uniform float uEdge;").replace("#include <opaque_fragment>", `#include <opaque_fragment>
      if (uEdge > 0.0) {
        vec3 w = max(fwidth(vBoxP), vec3(1e-6));
        vec3 d = min(vBoxP, 1.0 - vBoxP);
        vec3 px = d / w;
        // on a face one distance is always 0; the next smallest is how many pixels away the nearest edge is
        float lo = min(px.x, min(px.y, px.z)), hi = max(px.x, max(px.y, px.z)), mid = px.x + px.y + px.z - lo - hi;
        float small = max(w.x, max(w.y, w.z)); // fade out when the whole block is only a few pixels
        gl_FragColor.rgb *= 1.0 - 0.38 * uEdge * (1.0 - smoothstep(0.6, 1.5, mid)) * (1.0 - smoothstep(0.08, 0.3, small));
      }`);
  };
  m.customProgramCacheKey = () => "block-edges";
}
async function build(prefab: string): Promise<PrefabModel> {
  await loadManifest();
  const info = manifest!.prefabs[prefab];
  if (!info || info.meshes.length === 0) return placeholder(prefab);
  try {
    const parts = (await Promise.all(info.meshes.map((m) => loadObj(m)))).flat();
    const geometry = parts.length === 1 ? parts[0]! : mergeGeometries(parts.map((p) => p.index ? p.toNonIndexed() : p), false);
    if (!geometry) return placeholder(prefab);
    geometry.computeBoundingBox();
    geometry.computeBoundingSphere();
    const material = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.85, metalness: 0.05, side: THREE.DoubleSide });
    const texUrl = info.texture ? packUrl(packFiles, info.texture, "image/png") : null;
    if (texUrl) {
      const t = await texLoader.loadAsync(texUrl);
      t.colorSpace = THREE.SRGBColorSpace;
      t.wrapS = t.wrapT = THREE.RepeatWrapping;
      t.anisotropy = 4;
      material.map = t;
    } else if (!isConcrete(prefab)) {
      material.color.set(0xd8d8d8);
    }
    if (info.group === "Primitives") addEdgeLines(material, geometry.boundingBox!);
    return { geometry, material, placeholder: false };
  } catch (e) {
    console.warn("Model failed to load for", prefab, e);
    return placeholder(prefab);
  }
}

export function getModel(prefab: string): Promise<PrefabModel> {
  let p = cache.get(prefab);
  if (!p) {
    p = build(prefab).then((m) => { if (!m.geometry.boundingBox) m.geometry.computeBoundingBox(); boxes.set(prefab, m.geometry.boundingBox!); return m; });
    cache.set(prefab, p);
  }
  return p;
}
