/**
 * Small local database (IndexedDB) for things that don't belong in the level file: unsaved-work
 * copies, saved parts, groups. Every call fails softly: if the browser refuses storage, reads give
 * nothing and writes return false, so the caller can tell the user instead of pretending.
 */
const NAME = "sauce-editor";
const STORES = ["recovery", "parts", "groups", "known"] as const;
export type StoreName = (typeof STORES)[number];

let dbP: Promise<IDBDatabase | null> | null = null;
function open(): Promise<IDBDatabase | null> {
  dbP ??= new Promise((resolve) => {
    try {
      const r = indexedDB.open(NAME, 1);
      r.onupgradeneeded = () => { for (const s of STORES) if (!r.result.objectStoreNames.contains(s)) r.result.createObjectStore(s); };
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => resolve(null);
      r.onblocked = () => resolve(null);
    } catch { resolve(null); }
  });
  return dbP;
}
function run<T>(store: StoreName, mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<{ ok: boolean; value?: T }> {
  return open().then((db) => new Promise((resolve) => {
    if (!db) return resolve({ ok: false });
    try {
      const tx = db.transaction(store, mode);
      const rq = fn(tx.objectStore(store));
      tx.oncomplete = () => resolve({ ok: true, value: rq.result });
      tx.onerror = tx.onabort = () => resolve({ ok: false });
    } catch { resolve({ ok: false }); }
  }));
}
export const dbGet = async <T>(store: StoreName, key: string): Promise<T | undefined> => (await run<T>(store, "readonly", (s) => s.get(key) as IDBRequest<T>)).value;
export const dbSet = async (store: StoreName, key: string, value: unknown): Promise<boolean> => (await run(store, "readwrite", (s) => s.put(value, key))).ok;
export const dbDelete = async (store: StoreName, key: string): Promise<boolean> => (await run(store, "readwrite", (s) => s.delete(key))).ok;
export const dbAll = async <T>(store: StoreName): Promise<T[]> => (await run<T[]>(store, "readonly", (s) => s.getAll() as IDBRequest<T[]>)).value ?? [];
