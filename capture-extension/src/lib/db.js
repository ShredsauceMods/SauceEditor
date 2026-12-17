// IndexedDB storage. Metadata and the large binary parts live in separate stores so the
// captures list loads fast even with many multi-megabyte levels saved.

const DB_NAME = "ss-capture";
const DB_VERSION = 1;

function open() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains("captures")) db.createObjectStore("captures", { keyPath: "id", autoIncrement: true });
      if (!db.objectStoreNames.contains("blobs")) db.createObjectStore("blobs", { keyPath: "id" });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function tx(db, stores, mode, fn) {
  return new Promise((resolve, reject) => {
    const t = db.transaction(stores, mode);
    let result;
    Promise.resolve(fn(t)).then((r) => { result = r; });
    t.oncomplete = () => resolve(result);
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error);
  });
}

const req2p = (r) => new Promise((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });

export async function addCapture(meta, blobs) {
  const db = await open();
  return tx(db, ["captures", "blobs"], "readwrite", async (t) => {
    const id = await req2p(t.objectStore("captures").add(meta));
    t.objectStore("blobs").put({ id, ...blobs });
    return id;
  });
}

export async function listCaptures() {
  const db = await open();
  return tx(db, ["captures"], "readonly", (t) => req2p(t.objectStore("captures").getAll()));
}

export async function getBlobs(id) {
  const db = await open();
  return tx(db, ["blobs"], "readonly", (t) => req2p(t.objectStore("blobs").get(id)));
}

export async function updateCapture(id, patch) {
  const db = await open();
  return tx(db, ["captures"], "readwrite", async (t) => {
    const s = t.objectStore("captures");
    const cur = await req2p(s.get(id));
    if (cur) s.put({ ...cur, ...patch });
  });
}

export async function deleteCapture(id) {
  const db = await open();
  return tx(db, ["captures", "blobs"], "readwrite", (t) => {
    t.objectStore("captures").delete(id);
    t.objectStore("blobs").delete(id);
  });
}

export async function countCaptures() {
  const db = await open();
  return tx(db, ["captures"], "readonly", (t) => req2p(t.objectStore("captures").count()));
}
