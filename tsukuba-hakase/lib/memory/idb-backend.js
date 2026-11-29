// 記憶の置き場(スマホだけで動かすとき): ブラウザの IndexedDB に保存する。
// キーは fs-backend.js と同じ('people/p_xxx.json' など)。値は JSON にできるもの(.md は文字列)。
export function idbBackend(dbName = 'tsukuba-hakase') {
  let opening = null;
  const db = () => (opening ??= new Promise((resolve, reject) => {
    const req = indexedDB.open(dbName, 1);
    req.onupgradeneeded = () => req.result.createObjectStore('files');
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  }));
  async function run(mode, fn) {
    const d = await db();
    return new Promise((resolve, reject) => {
      const tx = d.transaction('files', mode);
      const req = fn(tx.objectStore('files'));
      tx.oncomplete = () => resolve(req?.result);
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
  }
  return {
    get: async (key) => (await run('readonly', (s) => s.get(key))) ?? null,
    put: (key, value) => run('readwrite', (s) => s.put(structuredClone(value), key)).then(() => {}),
    list: (prefix) => run('readonly', (s) => s.getAllKeys(IDBKeyRange.bound(prefix, `${prefix}￿`))),
    del: (key) => run('readwrite', (s) => s.delete(key)).then(() => {}),
  };
}
