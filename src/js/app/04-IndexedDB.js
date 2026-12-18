/* ===================== IndexedDB（记住文件夹） ===================== */
const idb = {
  db: null,
  open() { return new Promise((res, rej) => { if (this.db) return res(this.db); const r = indexedDB.open('zhijian-reader', 1); r.onupgradeneeded = () => r.result.createObjectStore('kv'); r.onsuccess = () => { this.db = r.result; res(this.db); }; r.onerror = () => rej(r.error); }); },
  race(p) { return Promise.race([p, new Promise((res) => setTimeout(() => res(null), 1200))]); },
  async get(k) {
    try {
      const db = await this.race(this.open()); if (!db) return null;
      return await this.race(new Promise((res, rej) => { const q = db.transaction('kv').objectStore('kv').get(k); q.onsuccess = () => res(q.result); q.onerror = () => rej(q.error); }));
    } catch (e) { return null; }
  },
  async set(k, v) {
    try {
      const db = await this.race(this.open()); if (!db) return false;
      await new Promise((res, rej) => { const t = db.transaction('kv', 'readwrite'); t.objectStore('kv').put(v, k); t.oncomplete = res; t.onerror = () => rej(t.error); });
      return true;
    } catch (e) { return false; }
  },
  async del(k) {
    try {
      const db = await this.race(this.open()); if (!db) return false;
      await new Promise((res, rej) => { const t = db.transaction('kv', 'readwrite'); t.objectStore('kv').delete(k); t.oncomplete = res; t.onerror = () => rej(t.error); });
      return true;
    } catch (e) { return false; }
  },
  /* 字体文件动辄十几兆，别用 1.2 秒的 race 卡它 */
  async getBig(k) {
    try {
      const db = await this.open();
      return await new Promise((res, rej) => { const q = db.transaction('kv').objectStore('kv').get(k); q.onsuccess = () => res(q.result); q.onerror = () => rej(q.error); });
    } catch (e) { return null; }
  },
};

