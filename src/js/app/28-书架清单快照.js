/* ---------- 书架清单快照 ---------- */
/* 刷新页面不再把目录走一遍：大书库要等几秒，看着更像「又在建索引」。
   上次扫描的结果留一份在这里，开机照单画书架；只有「重新扫描」、增删来源、
   重新授权这类动作才真的读目录。目录里的新 txt 也就不会自己冒出来——这是刻意的。 */
const SNAP_KEY = 'zhijian.shelf.snap.v1';
/* File 写进 IndexedDB 是把内容整份拷进去。手机上带一本几百兆的漫画，再导入一本就可能撞配额，
   克隆本身还要多吃一倍内存。超过门槛的不参与持久化：这一次照常能读能翻，
   只是下次打开要重新导入（S.filesSaved 变成 false，界面本来就有这句提示） */
const PERSIST_ONE = 512 * 1024 * 1024;    // 单本上限
const PERSIST_ALL = 1024 * 1024 * 1024;   // 一整批的上限
const dirSigOf = () => S.srcs.filter((s) => s.kind === 'dir').map((s) => `${s.id}|${s.prefix || ''}|${s.enabled ? 1 : 0}`).sort().join(',');
function saveSnap(books) {
  const recs = []; const skip = new Set(S.cfg.hidden || []);
  for (const b of books.values()) {
    if (b.file || skip.has(b.id)) continue;   // 文件来源的清单本来就在 FILES_KEY 里，用不着扫
    recs.push({ id: b.id, name: b.name, size: b.size || 0, mtime: b.mtime || 0, broken: b.broken ? 1 : 0 });
  }
  S.snapAt = Date.now();
  idb.set(SNAP_KEY, { v: 1, at: S.snapAt, sig: dirSigOf(), books: recs });
}
/* 文件来源：File 对象自带名字和大小，直接从来源拼书架，不用碰硬盘 */
function filesSourceBooks() {
  const books = new Map();
  for (const s of activeSrcs()) {
    if (s.kind !== 'files' || !s.files) continue;
    for (const f of s.files) {
      const id = s.prefix + 'file:' + f.name;
      books.set(id, { id, name: f.name, title: cleanTitle(f.name), size: f.file ? f.file.size : 0, mtime: f.file ? f.file.lastModified : 0, handle: null, file: f.file, src: id.includes('/') ? id.split('/')[0] : '' });
    }
  }
  return books;
}
/* 按快照还原书架；来源换过了（或从来没扫过）就返回 false，交给 scan() 真读一次 */
function restoreSnap(snap) {
  if (!snap || snap.v !== 1 || snap.sig !== dirSigOf() || !Array.isArray(snap.books)) return false;
  const books = filesSourceBooks(); const skip = new Set(S.cfg.hidden || []);
  for (const r of snap.books) {
    if (!r || !r.id || skip.has(r.id)) continue;
    books.set(r.id, { id: r.id, name: r.name, title: cleanTitle(r.name), size: r.size || 0, mtime: r.mtime || 0, handle: null, file: null, broken: !!r.broken, src: r.id.includes('/') ? r.id.split('/')[0] : '' });
  }
  if (!books.size) return false;
  S.books = books;
  S.broken = [...books.values()].filter((b) => b.broken).length;
  S.snapAt = snap.at || 0;
  return true;
}
/* 「移出书架」只记进排除清单：txt 还在硬盘上，只是这台设备不显示。
   扫描（含后台静默核对）会跳过这些 id，所以自己删掉的书不会自己冒回来。 */
function hideBook(id) {
  const b = S.books.get(id); if (!b) return;
  const hid = (S.cfg.hidden ||= []);
  if (!hid.includes(id)) hid.push(id);
  S.books.delete(id);
  if (S.cfg.lastBook === id) S.cfg.lastBook = null;
  S.broken = [...S.books.values()].filter((x) => x.broken).length;
  saveSnap(S.books);
  Store.schedule(); renderShelf();
  Toast.show(`已把「${b.title}」移出书架，可在设置里放回`, { icon: 'x', dur: 3200 });
}
function newSrcId() { return 's' + (++S.srcSeq) + '-' + Math.random().toString(36).slice(2, 5); }
/* 第一个目录来源拿到空前缀，保持旧书籍 id 不变（老进度不丢）；后来的一律用「文件夹名/」前缀避免重名冲突 */
function allocPrefix(name) {
  const used = new Set(S.srcs.map((s) => s.prefix));
  if (!used.has('')) return '';
  let p = name + '/', n = 2;
  while (used.has(p)) p = name + '#' + (n++) + '/';
  return p;
}
const srcById = (id) => S.srcs.find((s) => s.id === id);
const activeSrcs = () => S.srcs.filter((s) => s.enabled);
const primarySrc = () => S.srcs.find((s) => s.kind === 'dir' && s.prefix === '');
function syncPrimary() {
  const main = primarySrc();
  const dirOk = main && main.handle && !main.needsAuth;
  S.dir = dirOk ? main.handle : null;
  S.dirName = main ? main.name : '';
  S.writable = !!(main && main.writable && !main.needsAuth);
  const files = S.srcs.filter((s) => s.kind === 'files' && s.files);
  if (dirOk || main) { S.source = 'fs'; S.files = null; }
  else if (files.length) { S.source = 'files'; S.files = files.flatMap((s) => s.files); }
  else { S.source = null; S.files = null; }
  $('#src-chip').hidden = !S.srcs.length;
}
async function saveSrcs() {
  const plain = S.srcs.filter((s) => s.kind === 'dir').map((s) => ({ id: s.id, kind: 'dir', name: s.name, handle: s.handle, enabled: s.enabled, writable: !!s.writable, prefix: s.prefix }));
  try { await idb.set(SRC_KEY, plain); } catch (e) { /* 句柄不可持久化时不影响本次使用 */ }
  // 文件来源：把 File 对象直接交给浏览器保存（IndexedDB 走结构化克隆）。
  // 能不能在下次打开时读回来，取决于浏览器是复制内容还是只记路径——读不回的会在
  // scan() 里标成 broken，由书架横幅引导重新导入，不会静默消失。
  const files = []; let budget = PERSIST_ALL; let dropped = false;
  for (const s of S.srcs) {
    if (s.kind !== 'files' || !s.files || !s.files.length) continue;
    const keep = [];
    for (const f of s.files) {
      const size = (f.file && f.file.size) || 0;
      if (size > PERSIST_ONE || size > budget) { dropped = true; continue; }
      budget -= size; keep.push({ name: f.name, file: f.file });
    }
    if (keep.length) files.push({ id: s.id, name: s.name, enabled: s.enabled, prefix: s.prefix, files: keep });
  }
  /* 有书因为太大没被记住，就不能说「记住了」：下次打开会少它们，横幅会引导重新导入 */
  S.filesSaved = (await idb.set(FILES_KEY, files)) && !dropped;   // [] 也要写，避免删掉来源后残留
}
async function addDirSource(dir, { writable = false } = {}) {
  let same = null;
  for (const s of S.srcs) {
    if (s.kind !== 'dir' || !s.handle) continue;
    try { if (s.handle.isSameEntry && await s.handle.isSameEntry(dir)) { same = s; break; } } catch (e) { /* 旧句柄失效 */ }
  }
  if (same) { same.handle = dir; same.enabled = true; same.writable = writable || same.writable; same.needsAuth = false; }
  else S.srcs.push({ id: newSrcId(), kind: 'dir', name: dir.name || '文件夹', handle: dir, enabled: true, writable, prefix: allocPrefix(dir.name || '文件夹') });
  S.pendingDir = null;
  syncPrimary(); await saveSrcs();
  await loadConfig(); applySettings(); applyShelfTheme();
  await scan();
}
/* 兼容旧调用：现在等同于「添加一个目录来源」 */
async function openDirectory(dir, opts = {}) { return addDirSource(dir, opts); }
async function addFilesSource(files) {
  // 已有一个「文件」来源时并入它，避免每加一本书就多出一行；不同批仍可整组勾选
  const group = S.srcs.find((s) => s.kind === 'files' && s.enabled && s.files);
  if (group) {
    for (const f of files) {
      const i = group.files.findIndex((g) => g.name === f.name);
      if (i >= 0) group.files[i] = f; else group.files.push(f);
    }
    group.name = (MOBILE ? '导入的 ' : '拖入的 ') + group.files.length + ' 个文件';
  } else {
    S.srcs.push({ id: newSrcId(), kind: 'files', name: (MOBILE ? '导入的 ' : '拖入的 ') + files.length + ' 个文件', files, enabled: true, writable: false, prefix: '' });
  }
  /* 「移出书架」只往 hidden 里记一条 id；重新导入同名文件时 id 一模一样，扫描照样跳过 ——
     用户明明又选了一次这个文件，书架却没有它。重新导入就是要它回来，顺手把这几条解开 */
  {
    const g = S.srcs.find((x) => x.kind === 'files' && x.files && x.files.some((f) => files.some((n) => n.name === f.name)));
    const pre = (g && g.prefix) || '';
    const back = new Set(files.map((f) => pre + 'file:' + f.name));
    const hid = S.cfg.hidden;
    if (Array.isArray(hid) && hid.some((x) => back.has(x))) { S.cfg.hidden = hid.filter((x) => !back.has(x)); Store.schedule(); }
  }
  syncPrimary();
  await saveSrcs();
  await loadConfig(); applySettings(); applyShelfTheme();
  await scan();
}
function pickFiles() { const el = $('#file-pick-files'); if (el) el.click(); else Toast.show('这个浏览器不支持选择文件', { icon: 'info' }); }
async function pickFolder() {
  // 没有目录 API（iOS / Firefox / 部分国产浏览器），或本身是手机端：一律退回「选文件」
  if (!CAN_DIR) { pickFiles(); return; }
  let dir;
  /* 默认只要读：阅读器没有理由在开门时索要写权限。
     之前给过写权限的目录，这里查一下状态就是 granted，不会二次弹窗；没有就是只读。 */
  try { dir = await window.showDirectoryPicker({ mode: 'read', id: 'zhijian-novels', startIn: 'documents' }); }
  catch (e) {
    if (e && e.name === 'AbortError') return;
    // 某些浏览器暴露了 API 但没有可用的本地选择器（安全策略 / 不支持）：降级到选文件，别让点击石沉大海
    pickFiles();
    Toast.show('这个浏览器不能直接读文件夹，改为选择文件', { icon: 'info' });
    return;
  }
  let writable = false; try { writable = (await dir.queryPermission({ mode: 'readwrite' })) === 'granted'; } catch (e) { /* ignore */ }
  const before = S.srcs.filter((s) => s.kind === 'dir').length;
  try { await addDirSource(dir, { writable }); }
  catch (e) { Toast.show('读取文件夹失败：' + (e.message || e.name || '未知错误'), { icon: 'info' }); return; }
  Toast.show(before ? `已添加文件夹「${dir.name}」` : `书架已连上「${dir.name}」`, { icon: 'folder' });
  if (!writable) Toast.show('只读打开，进度暂存在浏览器；要让进度跟着书库走，在设置里点「允许写入」', { icon: 'info', dur: 4200 });
}
async function reauth() {
  const dir = S.pendingDir || (primarySrc() && primarySrc().handle); if (!dir) return;
  try {
    let p = await dir.requestPermission({ mode: 'readwrite' });
    if (p !== 'granted') p = (await dir.requestPermission({ mode: 'read' })) === 'granted' ? 'read' : p;
    if (p === 'granted') await addDirSource(dir, { writable: true });
    else if (p === 'read') await addDirSource(dir, { writable: false });
    else Toast.show('未获得授权', { icon: 'info' });
  } catch (e) { Toast.show('授权失败：' + (e.message || e.name), { icon: 'info' }); }
}
async function useFilesSource(files) {
  await addFilesSource(files);
  Toast.show(`已导入 ${files.length} 本书`, { icon: 'book' });
  // 文件来源只有 File 引用、没有目录句柄：先说清能不能记住，再提醒别动原文件
  if (S.source === 'files') {
    setTimeout(() => Toast.show(S.filesSaved ? '书单已记住；请勿移动或删除书原件，否则要重新导入' : '这个浏览器记不住文件列表，下次打开需要重新导入', { icon: 'info' }), 1500);
  }
}
async function handleDrop(dt) {
  const items = [...dt.items]; const files = []; const dup = new Set();
  const add = (name, f) => { if (!/\.(?:txt|epub)$/i.test(f.name) || dup.has(name + f.size)) return; dup.add(name + f.size); files.push({ name, file: f }); };
  const walk = async (entry, base) => {
    if (entry.isFile) { const f = await new Promise((res, rej) => entry.file(res, rej)); add(base + f.name, f); }
    else if (entry.isDirectory) { const reader = entry.createReader(); let batch; do { batch = await new Promise((res, rej) => reader.readEntries(res, rej)); for (const e of batch) await walk(e, base + entry.name + '/'); } while (batch.length); }
  };
  for (const it of items) {
    const entry = it.webkitGetAsEntry && it.webkitGetAsEntry();
    if (entry) { try { await walk(entry, ''); } catch (e) { /* ignore */ } }
    else { const f = it.getAsFile(); if (f) add(f.name, f); }
  }
  if (!files.length) { Toast.show('没有找到 txt / epub 文件', { icon: 'info' }); return; }
  await useFilesSource(files);
}

