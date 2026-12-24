/* ===================== IndexedDB（记住文件夹） ===================== */
const idb = {
  db: null,
  open() { return new Promise((res, rej) => { if (this.db) return res(this.db); const r = indexedDB.open('zhijian-reader', 1); r.onupgradeneeded = () => r.result.createObjectStore('kv'); r.onsuccess = () => { this.db = r.result; res(this.db); }; r.onerror = () => rej(r.error); }); },
  race(p, t = 1200) { return Promise.race([p, new Promise((res) => setTimeout(() => res(null), t))]); },
  /* 读的返回值有三种，别混：有值 / undefined（这条记录确实不存在）/ null（没读成功）。
     以前超时和「没有」都返回 null，调用方一律当空处理 —— 慢设备上数据库还没打开完，
     书架就凭空变空了。get 只负责如实报告，要不要重试由调用方决定 */
  async get(k, wait = 1200) {
    try {
      const db = await this.race(this.open(), Math.max(wait, 1200)); if (!db) return null;
      return await this.race(new Promise((res, rej) => { const q = db.transaction('kv').objectStore('kv').get(k); q.onsuccess = () => res(q.result); q.onerror = () => rej(q.error); }), wait);
    } catch (e) { return null; }
  },
  /* 写入必须「失败着回来」。配额超限、页面切到后台、数据库被回收时，
     事务只发 onabort，oncomplete 和 onerror 都不发 —— 只等 oncomplete 就是永远等下去。
     以前就是这样：手机上一写 File 撞配额，await saveSrcs() 卡死，后面的 scan() 永不执行，
     书架没变化也没有任何提示，用户看到的就是「导入失败」。所以 onabort 一起接住，
     再配一个兜底超时（写大文件本来就慢，给足 15 秒） */
  async set(k, v, wait = 15000) {
    try {
      const db = await this.race(this.open()); if (!db) return false;
      const ok = await this.race(new Promise((res, rej) => {
        const t = db.transaction('kv', 'readwrite'); t.objectStore('kv').put(v, k);
        t.oncomplete = () => res(true);
        t.onabort = () => rej(t.error || new Error('aborted'));
        t.onerror = () => rej(t.error || new Error('error'));
      }), wait);
      return ok === true;
    } catch (e) { return false; }
  },
  async del(k) {
    try {
      const db = await this.race(this.open()); if (!db) return false;
      const ok = await this.race(new Promise((res, rej) => {
        const t = db.transaction('kv', 'readwrite'); t.objectStore('kv').delete(k);
        t.oncomplete = () => res(true);
        t.onabort = () => rej(t.error || new Error('aborted'));
        t.onerror = () => rej(t.error || new Error('error'));
      }), 6000);
      return ok === true;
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

