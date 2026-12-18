/* ===================== 多个标签页共用同一份配置 =====================
   同一个 html 开两个标签页时，两页各持一整份配置，谁后写完谁把对面盖掉：
   这页刚加的书签、那页刚翻到的进度，都会在对方下一次落盘时消失。
   做法三步，配置文件格式一个字不改：
     1. 落盘前先看「版本信标」。信标比自己记的版本大，说明别处写过，
        这时候才读全文，用三方合并把两边改动并起来
     2. 合并按条目算：书签书摘按 at、标签按名字、合集与规则按 id。
        一边删一边留，以删为准，不会被对面「复活」
     3. 听 storage 事件：另一页写完立刻并进内存，书架页顺手重绘
   硬约束：S.cfg 与 books[id] 一律原地改写，绝不换引用——阅读器里
   大量闭包直接抓着这些对象，换掉就断了 */
const REV_KEY = 'zhijian.rev.v1';
const TAB_ID = Math.random().toString(36).slice(2, 8);
const isPlainObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
function docKey(x) {
  if (x === null || x === undefined) return 'n:' + String(x);
  if (typeof x !== 'object') return 'v:' + x;
  if (x.id !== undefined && x.id !== null) return 'id:' + x.id;
  if (x.at !== undefined) return 'at:' + (x.c === undefined ? '' : x.c + ':') + x.at;
  if (x.name !== undefined) return 'nm:' + x.name;
  try { return 'j:' + JSON.stringify(x); } catch (e) { return 'x:' + Math.random(); }
}
/* 三方合并数组，键是 docKey（有 id 用 id，没有就用内容摘要，见下）。
   逐项判「基准 / 我 / 对面」三个来源，只有四种结局，缺一条就会丢数据：
     都在 → 往下递归合并（同一本书的进度和书签是两个字段，各改一半要都留下）
     只我有 → 基准里没有（我新增）留下；基准里有（对面删了）跟着删——「以删为准」
     只对面有 → 基准里没有（对面新增）收下；有则说明是我删的，不收
   顺序按 Map 迭代序，即「我」的原有顺序在前，对面新增的追加在后，重排不会打乱书架 */
function mergeArr(bArr, mArr, tArr) {
  const index = (a) => { const m = new Map(); (Array.isArray(a) ? a : []).forEach((x) => { const k = docKey(x); if (!m.has(k)) m.set(k, x); }); return m; };
  const kb = index(bArr), km = index(mArr), kt = index(tArr);
  const out = [];
  for (const k of new Set([...km.keys(), ...kt.keys()])) {
    const iM = km.has(k), iT = kt.has(k), iB = kb.has(k);
    if (iM && iT) { out.push(mergeDoc(iB ? kb.get(k) : undefined, km.get(k), kt.get(k))); continue; }
    if (iM) { if (!iB) out.push(km.get(k)); continue; }   // base 里有、对面删了 → 跟着删
    if (!iT) continue;
    if (!iB) out.push(kt.get(k));                         // 对面新增
  }
  return out;
}
function mergeDoc(base, mine, theirs) {
  if (isPlainObj(mine) && isPlainObj(theirs)) {
    const b = isPlainObj(base) ? base : {};
    const out = {};
    for (const k of new Set([...Object.keys(mine), ...Object.keys(theirs)])) {
      const iM = k in mine, iT = k in theirs, iB = k in b;
      if (iM && iT) { out[k] = mergeDoc(b[k], mine[k], theirs[k]); continue; }
      if (iM) { if (!iB || JSON.stringify(mine[k]) !== JSON.stringify(b[k])) out[k] = mine[k]; continue; }
      if (!iB) out[k] = theirs[k];                        // 对面新增，我没碰过
    }
    return out;
  }
  if (Array.isArray(mine) && Array.isArray(theirs)) return mergeArr(Array.isArray(base) ? base : [], mine, theirs);
  if (base !== undefined && JSON.stringify(mine) === JSON.stringify(base)) return theirs;   // 我没改，听对面的
  return mine;
}
/* 原地写回：对象往下钻，数组/标量直接换。根对象与 books[id] 的引用保持不动 */
function mergeInto(dst, src) {
  for (const k of Object.keys(dst)) if (!(k in src)) delete dst[k];
  for (const k of Object.keys(src)) {
    const sv = src[k], dv = dst[k];
    if (isPlainObj(sv) && isPlainObj(dv)) mergeInto(dv, sv); else dst[k] = sv;
  }
}
/* 合并之后：阅读中一律不打断（数据已在内存，翻页时自然落盘），书架页重绘一次 */
function refreshAfterMerge() {
  if (!S.cfgReady) return;
  const rd = document.getElementById('reader');
  if (rd && !rd.hidden) return;
  try { applySettings(); applyShelfTheme(); renderShelf(); } catch (e) { /* 还没初始化完就算了 */ }
}

/* 配置的读与写。三条纪律：
     ① 写只走 schedule()（700ms 防抖）；必须在刷新后保持的状态用 saveNow()，
        因为 beforeunload 里的异步写会被卸载掐断
     ② 写入串行化：防抖 flush 与 saveNow 可能同时进来，两个 createWritable 交错会写坏文件
     ③ base 保存「上一次读到的原文」，它是三方合并的基准，写成功后必须立刻更新，
        否则下一轮合并会把别人刚改的东西当成「我没动过」而丢弃 */
const Store = {
  timer: 0, dirty: false, q: null, backupAt: 0, rev: 0, base: '',
  async load() {
    try {
      if (S.dir && S.source === 'fs') {
        // 新布局：<书库>/zhiye/阅读器配置.json
        try { const d = await S.dir.getDirectoryHandle(DATA_DIR); const f = await (await d.getFileHandle(CONFIG_NAME)).getFile(); const t = await f.text(); this.base = t; return JSON.parse(t); }
        catch (e) { if (e instanceof SyntaxError) return null; }
        // 旧布局：配置原来直接躺在书库根下。读到就抄一份进 zhiye/，旧文件原样留着不动
        try {
          const f = await (await S.dir.getFileHandle(CONFIG_NAME)).getFile();
          const txt = await f.text(); const obj = JSON.parse(txt); this.base = txt;
          if (S.writable) {
            try {
              const d = await S.dir.getDirectoryHandle(DATA_DIR, { create: true });
              const w = await (await d.getFileHandle(CONFIG_NAME, { create: true })).createWritable();
              await w.write(txt); await w.close();
            } catch (e2) { /* 只读或没权限：下次打开再迁 */ }
          }
          return obj;
        } catch (e) { if (e instanceof SyntaxError) return null; }
      }
      const t = localStorage.getItem(LS_KEY); this.base = t || ''; return t ? JSON.parse(t) : null;
    } catch (e) { return null; }
  },
  schedule() { this.dirty = true; clearTimeout(this.timer); this.timer = setTimeout(() => this.flush(), 700); },
  // 切换标签/视图这类「刷新后必须保持」的状态：不走 700ms 防抖，立刻落盘。
  // 防抖窗口里刷新页面时，beforeunload 的异步写文件会被卸载掐断，状态就丢了。
  saveNow() { this.dirty = true; clearTimeout(this.timer); return this.flush(); },
  // 写入串行化：防抖的 flush 与 saveNow 可能同时进来，两个 createWritable 交错会把文件写坏
  flush() { const run = () => this.write(); this.q = (this.q || Promise.resolve()).then(run, run); return this.q; },
  revRead() { try { const r = JSON.parse(localStorage.getItem(REV_KEY) || 'null'); return r && Number.isFinite(r.rev) ? r : null; } catch (e) { return null; } },
  revWrite(rev) { try { localStorage.setItem(REV_KEY, JSON.stringify({ rev, tab: TAB_ID, at: Date.now() })); } catch (e) { /* 信标写不进就退化成全文比对 */ } },
  async readRemote() {
    if (S.dir && S.source === 'fs') {
      try { const d = await S.dir.getDirectoryHandle(DATA_DIR); return await (await (await d.getFileHandle(CONFIG_NAME)).getFile()).text(); } catch (e) { /* 没文件或读不到 */ }
    }
    try { return localStorage.getItem(LS_KEY) || ''; } catch (e) { return ''; }
  },
  /* 把别处写的内容并进内存；返回是否真的并过 */
  absorb(txt) {
    let theirs = null;
    try { theirs = JSON.parse(txt); } catch (e) { return false; }
    if (!isPlainObj(theirs)) return false;
    let baseObj = {};
    try { baseObj = this.base ? JSON.parse(this.base) : {}; } catch (e) { baseObj = {}; }
    mergeInto(S.cfg, mergeCfg(mergeDoc(baseObj, S.cfg, theirs)));
    this.base = txt;
    const b = this.revRead(); if (b) this.rev = b.rev;
    return true;
  },
  /* 落盘：先看别处写过没有 → 需要就合并 → 再写。整段由 Web Locks 排队，
     两个标签页不会同时抓着同一个写句柄 */
  async write() {
    if (!this.dirty) return;
    const run = () => this.sync();
    if (navigator.locks && navigator.locks.request) {
      try { return await navigator.locks.request('zhijian-config', run); } catch (e) { /* 不支持就直写 */ }
    }
    return run();
  },
  async sync() {
    this.dirty = false;                       // 承接这一刻的快照；写的过程中再 dirty 就等下一轮
    const beacon = this.revRead();
    // 只在「可能有别处写过」时读全文：每次落盘都读一遍几百 KB 的配置太贵
    const suspect = !this.base || (beacon && beacon.tab !== TAB_ID && beacon.rev !== this.rev);
    const remote = suspect ? await this.readRemote() : '';
    if (remote && this.base && remote !== this.base) { if (this.absorb(remote)) refreshAfterMerge(); }
    /* 不缩进：这份 JSON 每次翻页（700 ms 防抖后）都要整份落盘，缩进占了近一半体积，
       而它从不需要人读——要看得懂就用「导出配置」，那条路径仍然是带缩进的。
       实测：一年使用量（12 本书、3600 条高亮）带缩进 967 KB，不缩进 525 KB */
    const txt = JSON.stringify(S.cfg);
    try { localStorage.setItem(LS_KEY, txt); } catch (e) { Toast.show('浏览器存储空间不足', { icon: 'info' }); }
    if (S.dir && S.source === 'fs' && S.writable) {
      try {
        const d = await S.dir.getDirectoryHandle(DATA_DIR, { create: true });
        const fh = await d.getFileHandle(CONFIG_NAME, { create: true });
        const now = Date.now();
        if (now - this.backupAt > 60000) {          // 翻一页写一次太浪费，一分钟轮换一版就够
          this.backupAt = now;
          try {
            const old = remote || await (await fh.getFile()).text();
            if (old && old !== txt) {
              const bd = await d.getDirectoryHandle(BACKUP_DIR, { create: true });
              const bw = await (await bd.getFileHandle('上一次.json', { create: true })).createWritable();
              await bw.write(old); await bw.close();
            }
          } catch (e) { /* 第一次写还没有旧文件 */ }
        }
        /* 先写同名临时文件、再 move 顶上去：FSA 没有 rename，但 Chrome 111+ 的
           FileSystemFileHandle.move 就是原子替换，写一半断电也不会把好配置截断成半截。
           不支持（或 move 被拒绝）就退回直接覆盖，「备份/上一次.json」还留着一版可回滚 */
        const tmpName = CONFIG_NAME + '.w';
        const th = await d.getFileHandle(tmpName, { create: true });
        const tw = await th.createWritable(); await tw.write(txt); await tw.close();
        let swapped = false;
        if (typeof th.move === 'function') { try { await th.move(d, CONFIG_NAME); swapped = true; } catch (e) { swapped = false; } }
        if (!swapped) {
          const w = await fh.createWritable(); await w.write(txt); await w.close();
          try { await d.removeEntry(tmpName); } catch (e) { /* 没留下临时文件就算了 */ }
        }
      } catch (e) {
        console.warn('写入配置失败', e); Toast.show('配置写入文件夹失败，已暂存到浏览器', { icon: 'info' });
      }
    }
    this.base = txt;
    const b2 = this.revRead();
    this.rev = Math.max(this.rev, b2 ? b2.rev : 0) + 1;
    this.revWrite(this.rev);
  },
};
/* 另一页写完 → 立刻并进内存。这里故意不回写：一旦回写，
   两页就会你写我、我写你，来回触发 storage 事件 */
window.addEventListener('storage', (e) => {
  if (e.key !== LS_KEY || !e.newValue) return;
  try { if (Store.absorb(e.newValue)) refreshAfterMerge(); } catch (err) { /* 坏数据就当没收到 */ }
});
function mergeCfg(saved) {
  const c = saved && typeof saved === 'object' ? saved : {};
  let identity = { ...IDENTITY_DEFAULTS, ...(c.identity || {}) };
  // 旧版默认名是「纸间」：若四项都还是旧默认值，说明从未自定义过，直接升级为新默认「纸页」
  if (c.identity && Object.entries(LEGACY_IDENTITY).every(([k, v]) => String(c.identity[k] || '').trim() === v)) identity = { ...IDENTITY_DEFAULTS };
  const shelf = { ...DEFAULTS.shelf, ...(c.shelf || {}) };
  // 收藏从筛选项升级成独立模式：老配置里存着 filter:'fav' 的直接搬过去
  if (shelf.filter === 'fav') { shelf.filter = 'all'; shelf.mode = 'fav'; }
  const settings = { ...DEFAULTS.settings, ...(c.settings || {}) };
  // 行线偏移从「0 起往上」改成「0 贴行底、正数往下」：老存档的数值取反，线看上去还是原来的位置
  if (settings.ruleOffVer !== 2) {
    if (c.settings && typeof c.settings.ruleOff === 'number') settings.ruleOff = -c.settings.ruleOff;
    settings.ruleOffVer = 2;
  }
  return { ...DEFAULTS, ...c, app: DEFAULTS.app, identity, settings, shelf, customThemes: Array.isArray(c.customThemes) ? c.customThemes : [], stats: (c.stats && typeof c.stats === 'object') ? c.stats : { ms: 0, chars: 0, days: {}, books: {} }, books: c.books || {}, collections: Array.isArray(c.collections) ? c.collections : [], tags: Array.isArray(c.tags) ? c.tags.filter((t) => typeof t === 'string' && t) : [], rules: Array.isArray(c.rules) ? c.rules.filter((r) => r && typeof r.pat === 'string' && r.pat) : [], ruleOn: (c.ruleOn && typeof c.ruleOn === 'object' && !Array.isArray(c.ruleOn)) ? c.ruleOn : {}, hidden: Array.isArray(c.hidden) ? c.hidden : [], dupIgnore: Array.isArray(c.dupIgnore) ? c.dupIgnore.filter((x) => typeof x === 'string') : [] };
}
async function loadConfig() { S.cfg = mergeCfg(await Store.load()); S.cfgReady = true; const b = Store.revRead(); Store.rev = b ? b.rev : 0; applyBrand(); }
/* 取一本书的配置，没有就地建一个空壳。全文件所有「按书」数据（进度、书签、书摘、
   高亮、折叠态、过滤规则开关、是否读完）都挂在这个对象上，键名见 DEFAULTS 附近说明。
   用 ||= 就地改写、绝不整体替换 S.cfg.books[id]——阅读器里的闭包直接抓着这个对象 */
const bookCfg = (id) => (S.cfg.books[id] ||= { addedAt: Date.now() });

