import { readZip } from "./zip";

// Opening and saving files. Chrome and Edge have real file windows, so Save writes back to the file
// you opened. Other browsers get a file picker and downloads.

interface FileHandle { name: string; getFile(): Promise<File>; createWritable(): Promise<{ write(b: Uint8Array): Promise<void>; close(): Promise<void> }> }
type PickType = { description: string; accept: Record<string, string[]> };
interface Pickers {
  showOpenFilePicker?: (o: { types: PickType[] }) => Promise<FileHandle[]>;
  showSaveFilePicker?: (o: { suggestedName: string; types: PickType[] }) => Promise<FileHandle>;
}
const pickers = (): Pickers => window as unknown as Pickers;
const types = (f: { name: string; extensions: string[] }): PickType[] => [{ description: f.name, accept: { "application/octet-stream": f.extensions.map((e) => `.${e}`) } }];
const cancelled = (e: unknown) => (e as DOMException)?.name === "AbortError";
/** Files opened or saved on the website, by name, so Save can write to them again. */
const handles = new Map<string, FileHandle>();
/** The open file, so Save can write to it again after a reload. */
export const fileHandle = (path: string | null): unknown => (path && handles.get(path)) || null;
export function rememberHandle(path: string | null, h: unknown): void { if (path && typeof (h as FileHandle | null)?.createWritable === "function") handles.set(path, h as FileHandle); }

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
  if (pickers().showOpenFilePicker) {
    try {
      const [h] = await pickers().showOpenFilePicker!({ types: types({ name: "Shredsauce level", extensions: ["zip", "bin"] }) });
      const f = await h!.getFile(), o = await fromBytes(f.name, f.name, new Uint8Array(await f.arrayBuffer()));
      if (o.path) handles.set(o.path, h!);
      return o;
    } catch (e) { if (cancelled(e)) return null; if ((e as DOMException)?.name !== "SecurityError") throw e; }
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

/** Saves bytes; returns the path or file name written, or null when cancelled. */
export async function saveBytes(bytes: Uint8Array, suggested: string, path: string | null, askForPath: boolean, filter = { name: "Shredsauce level", extensions: ["bin"] }): Promise<string | null> {
  if (pickers().showSaveFilePicker) {
    try {
      let h = path && !askForPath ? handles.get(path) : undefined;
      h ??= await pickers().showSaveFilePicker!({ suggestedName: path && !askForPath ? path : suggested, types: types(filter) });
      const w = await h.createWritable();
      await w.write(bytes); await w.close();
      handles.set(h.name, h);
      return h.name;
    } catch (e) { if (cancelled(e)) return null; if ((e as DOMException)?.name !== "SecurityError") throw e; }
  }
  const url = URL.createObjectURL(new Blob([bytes as Uint8Array<ArrayBuffer>], { type: "application/octet-stream" }));
  const a = document.createElement("a");
  a.href = url; a.download = suggested; a.click();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
  return suggested;
}

export interface TestResult { ok: boolean; message: string; /** The helper extension isn't there (or is too old). */ needsHelper?: boolean }

/** Asks the helper extension something. Null when it doesn't answer. */
function askHelper(msg: Record<string, unknown>, timeout: number): Promise<Record<string, unknown> | null> {
  const id = Math.random().toString(36).slice(2);
  return new Promise((resolve) => {
    const done = (r: Record<string, unknown> | null) => { clearTimeout(t); removeEventListener("message", on); resolve(r); };
    const on = (e: MessageEvent) => { if (e.source === window && e.data?.to === "sauce-editor" && e.data.id === id) done(e.data as Record<string, unknown>); };
    const t = setTimeout(() => done(null), timeout);
    addEventListener("message", on);
    postMessage({ to: "sauce-helper", id, ...msg }, location.origin);
  });
}

/** Hands the level to the helper extension, which plays it in the test slot. */
export async function sendToTestSlot(bytes: Uint8Array, title: string): Promise<TestResult> {
  const hi = await askHelper({ type: "hello" }, 1500);
  if (hi?.stale) return { ok: false, message: "The helper was updated. Save, then reload this page." };
  if (!hi?.ok) return { ok: false, needsHelper: true, message: "Test in game needs the helper extension" };
  const r = await askHelper({ type: "test", title, level: bytes.slice().buffer }, 20000);
  if (!r?.ok) return { ok: false, message: String(r?.message ?? "The helper didn't answer. Try again.") };
  if (!r.slot) return { ok: true, message: "Sent. Now click the helper's icon and pick a test slot." };
  return { ok: true, message: r.opened ? "Sent. Opening your test level." : r.gameOpen ? "Sent. Reopen your test level from the game's level list." : "Sent. Open Shredsauce and your test level." };
}
