// 课堂记录存在这台 iPad 的浏览器里（IndexedDB），不上传。

const DB = 'class-interpreter';
let dbp = null;

function open() {
  if (dbp) return dbp;
  dbp = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('sessions')) db.createObjectStore('sessions', { keyPath: 'id' });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbp;
}

async function tx(mode, fn) {
  const db = await open();
  return new Promise((resolve, reject) => {
    const t = db.transaction('sessions', mode);
    const store = t.objectStore('sessions');
    let out;
    Promise.resolve(fn(store)).then((v) => { out = v; });
    t.oncomplete = () => resolve(out);
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error);
  });
}

const wrap = (req) => new Promise((resolve, reject) => { req.onsuccess = () => resolve(req.result); req.onerror = () => reject(req.error); });

export const saveSession = (s) => tx('readwrite', (st) => { st.put(s); });
export const deleteSession = (id) => tx('readwrite', (st) => { st.delete(id); });
export async function getSession(id) {
  const db = await open();
  return wrap(db.transaction('sessions').objectStore('sessions').get(id));
}
export async function listSessions() {
  const db = await open();
  const all = await wrap(db.transaction('sessions').objectStore('sessions').getAll());
  return all.sort((a, b) => b.startedAt - a.startedAt);
}

/** 请浏览器别自动清掉这些数据（Safari 会在长时间不用时清理网站数据）。 */
export async function askPersist() {
  try {
    if (navigator.storage?.persisted && (await navigator.storage.persisted())) return true;
    return (await navigator.storage?.persist?.()) || false;
  } catch {
    return false;
  }
}

export async function usage() {
  try { return await navigator.storage.estimate(); } catch { return null; }
}
