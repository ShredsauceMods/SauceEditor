/** Remembers the open level, so a reload (or the browser dropping an idle tab) doesn't lose it. */
import type { OpenedFile } from "./io";

export interface Saved { file: OpenedFile; dirty: boolean; savedPath: string | null; camera: number[]; at: number }
const STORE = "open", KEY = "level";
const TAB = "sauce-open-level"; // set while this tab has a level open; a reload keeps it, a new tab doesn't have it

function run<T>(mode: IDBTransactionMode, work: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return new Promise((done, fail) => {
    const open = indexedDB.open("sauce-editor", 1);
    open.onupgradeneeded = () => open.result.createObjectStore(STORE);
    open.onerror = () => fail(open.error);
    open.onsuccess = () => {
      const tx = open.result.transaction(STORE, mode), r = work(tx.objectStore(STORE));
      tx.oncomplete = () => { open.result.close(); done(r.result); };
      tx.onerror = tx.onabort = () => { open.result.close(); fail(tx.error); };
    };
  });
}
export async function remember(s: Saved): Promise<void> {
  try { sessionStorage.setItem(TAB, "1"); await run("readwrite", (st) => st.put(s, KEY)); } catch (e) { console.warn("Couldn't keep a copy of the open level.", e); }
}
export async function recall(): Promise<{ saved: Saved; sameTab: boolean } | null> {
  try {
    const saved = await run<Saved | undefined>("readonly", (st) => st.get(KEY));
    return saved ? { saved, sameTab: sessionStorage.getItem(TAB) === "1" } : null;
  } catch { return null; }
}
