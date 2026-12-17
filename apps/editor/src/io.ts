import { readZip } from "./zip";

// Opening and saving files. Inside the desktop app this uses native dialogs (Tauri);
// in a plain browser (development) it falls back to a file picker and downloads.

export const isTauri = typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

export interface OpenedFile { name: string; path: string | null; bytes: Uint8Array; meta: Record<string, unknown> | null }

/** Reads a capture .zip and returns levelData.bin and meta.json. */
export async function readCaptureZip(buf: Uint8Array): Promise<{ level: Uint8Array; meta: Record<string, unknown> | null }> {
  const files = await readZip(buf);
  const levels = [...files.keys()].filter((k) => k.endsWith("levelData.bin"));
  if (levels.length === 0) throw new Error("No levelData.bin inside this zip.");
  if (levels.length > 1) throw new Error(`This zip holds ${levels.length} levels. Unzip it and open one capture's zip or levelData.bin.`);
  const metaBytes = files.get(levels[0]!.replace(/levelData\.bin$/, "meta.json"));
  let meta: Record<string, unknown> | null = null;
  if (metaBytes) try { meta = JSON.parse(new TextDecoder().decode(metaBytes)); } catch {}
  return { level: files.get(levels[0]!)!, meta };
}

export async function fromBytes(name: string, path: string | null, bytes: Uint8Array): Promise<OpenedFile> {
  if (bytes[0] === 0x50 && bytes[1] === 0x4b) {
    const { level, meta } = await readCaptureZip(bytes);
    return { name, path: null, bytes: level, meta }; // never overwrite a capture zip in place
  }
  return { name, path, bytes, meta: null };
}

export async function openDialog(): Promise<OpenedFile | null> {
  if (isTauri) {
    const { open } = await import("@tauri-apps/plugin-dialog");
    const { readFile } = await import("@tauri-apps/plugin-fs");
    const path = await open({ multiple: false, filters: [{ name: "Shredsauce level", extensions: ["zip", "bin"] }] });
    if (!path || Array.isArray(path)) return null;
    const bytes = await readFile(path);
    return fromBytes(path.split(/[\\/]/).pop() ?? path, path, bytes);
  }
  const input = document.getElementById("fileInput") as HTMLInputElement;
  return new Promise((resolve) => {
    input.value = "";
    input.onchange = async () => {
      const f = input.files?.[0];
      if (!f) return resolve(null);
      resolve(await fromBytes(f.name, null, new Uint8Array(await f.arrayBuffer())));
    };
    input.click();
  });
}

/** Saves bytes; returns the path written (desktop) or null (browser download / cancelled). */
export async function saveBytes(bytes: Uint8Array, suggested: string, path: string | null, askForPath: boolean): Promise<string | null> {
  if (isTauri) {
    const { save } = await import("@tauri-apps/plugin-dialog");
    const { writeFile } = await import("@tauri-apps/plugin-fs");
    let target = path;
    if (!target || askForPath) {
      target = await save({ defaultPath: suggested, filters: [{ name: "Shredsauce level", extensions: ["bin"] }] });
      if (!target) return null;
    }
    await writeFile(target, bytes);
    return target;
  }
  const url = URL.createObjectURL(new Blob([bytes as Uint8Array<ArrayBuffer>], { type: "application/octet-stream" }));
  const a = document.createElement("a");
  a.href = url; a.download = suggested; a.click();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
  return null;
}

/** Hands the level to the desktop app's local test-slot server. */
export async function sendToTestSlot(bytes: Uint8Array, title: string): Promise<{ ok: boolean; message: string }> {
  if (!isTauri) return { ok: false, message: "Test in game works in the desktop app (the .exe), not in a browser tab." };
  const { invoke } = await import("@tauri-apps/api/core");
  try {
    await invoke("set_test_level", bytes, { headers: { "x-level-title": encodeURIComponent(title) } });
    return { ok: true, message: "Sent. Now open or reload your test-slot level in Shredsauce." };
  } catch (e) {
    return { ok: false, message: `Couldn't hand the level over: ${String(e)}` };
  }
}
