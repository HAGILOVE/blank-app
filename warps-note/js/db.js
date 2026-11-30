// IndexedDB persistence: notes + key/value (settings, profile, folders, tombstones, sync meta)
const DB_NAME = 'warps-note', VER = 1;
let dbp;
function open() {
  if (!dbp) dbp = new Promise((res, rej) => {
    const r = indexedDB.open(DB_NAME, VER);
    r.onupgradeneeded = () => {
      const db = r.result;
      if (!db.objectStoreNames.contains('notes')) db.createObjectStore('notes', { keyPath: 'id' });
      if (!db.objectStoreNames.contains('kv')) db.createObjectStore('kv');
    };
    r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
  });
  return dbp;
}
async function tx(store, mode, fn) {
  const db = await open();
  return new Promise((res, rej) => {
    const t = db.transaction(store, mode); const s = t.objectStore(store);
    let out; Promise.resolve(fn(s)).then((v) => { out = v; });
    t.oncomplete = () => res(out instanceof IDBRequest ? out.result : out);
    t.onerror = () => rej(t.error); t.onabort = () => rej(t.error);
  });
}
export const db = {
  allNotes: () => tx('notes', 'readonly', (s) => s.getAll()),
  putNote: (n) => tx('notes', 'readwrite', (s) => { s.put(n); }),
  putNotes: (arr) => tx('notes', 'readwrite', (s) => { arr.forEach((n) => s.put(n)); }),
  deleteNote: (id) => tx('notes', 'readwrite', (s) => { s.delete(id); }),
  get: (k) => tx('kv', 'readonly', (s) => s.get(k)),
  set: (k, v) => tx('kv', 'readwrite', (s) => { s.put(v, k); }),
  async clearAll() { await tx('notes', 'readwrite', (s) => { s.clear(); }); await tx('kv', 'readwrite', (s) => { s.clear(); }); },
};
