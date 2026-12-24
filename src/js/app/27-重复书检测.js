/* ===================== 重复书检测 =====================
   同一个文件进来两次（先单独导入、后把所在文件夹加进来；或两个文件夹互相包含），
   书架就有两条记录，进度、标签、书签从此各走各的。
   判重不能只看文件名（异书同名很常见），也不该把每本书都读一遍（太贵）：
   先按「文件名 + 字节数」分堆，只有堆里不止一本时才去读首 4 KB 算指纹。
   常规书架（没有重复）因此一次多余的 IO 都不花。 */
async function fpOf(file) {
  const u = new Uint8Array(await file.slice(0, 4096).arrayBuffer());
  let h = 2166136261;                       // FNV-1a，32 位，够区分同尺寸不同书
  for (let i = 0; i < u.length; i++) { h ^= u[i]; h = Math.imul(h, 16777619); }
  return (h >>> 0).toString(36);
}
async function detectDups(books) {
  const pile = new Map();
  for (const b of books.values()) {
    if (b.broken) continue;
    const k = b.name + '|' + b.size;
    if (!pile.has(k)) pile.set(k, [b]); else pile.get(k).push(b);
  }
  const groups = [];
  for (const [k, arr] of pile) {
    if (arr.length < 2) continue;
    const byFp = new Map();
    for (const b of arr) {
      let fp;
      try { const f = b.handle ? await b.handle.getFile() : b.file; if (!f) continue; fp = await fpOf(f); }
      catch (e) { continue; }
      if (!byFp.has(fp)) byFp.set(fp, []);
      byFp.get(fp).push(b);
    }
    for (const [fp, same] of byFp) if (same.length > 1) groups.push({ key: k + '|' + fp, ids: same.map((b) => b.id) });
  }
  const ign = new Set(S.cfg.dupIgnore || []);
  S.dups = groups.filter((g) => !ign.has(g.key));
  return S.dups;
}
function dupBannerHTML() {
  const n = (S.dups || []).length; if (!n) return '';
  const b0 = S.books.get(S.dups[0].ids[0]);
  return `<div class="banner">${ic('copy')}<span>有 <b>${n}</b> 组同一文件的多条记录${b0 ? `（如「${esc(dispTitle(b0.title))}」）` : ''}，进度和标签是分开的。</span><div class="spacer"></div><button class="btn btn--sm" data-act="dups">看看，合并</button><button class="btn btn--sm btn--ghost" data-act="dup-hide">都留着</button></div>`;
}
function openDupDialog() {
  const groups = (S.dups || []).filter((g) => g.ids.filter((id) => S.books.has(id)).length > 1);
  if (!groups.length) { Toast.show('已经处理完了', { icon: 'info' }); return; }
  const rows = groups.map((g, gi) => {
    const items = g.ids.map((id) => {
      const b = S.books.get(id); if (!b) return '';
      const src = srcOfId(id);
      return `<label class="dup-item"><input type="radio" name="dup-${gi}" value="${esc(id)}"${g.ids[0] === id ? ' checked' : ''}>
        <span class="dup-main"><b>${esc(src ? src.name : '来源未知')}</b><i>${esc(id)}</i></span>
        <span class="dup-prog">${Math.round(bookPct(b) * 100)}%</span></label>`;
    }).join('');
    const b0 = S.books.get(g.ids[0]);
    const head = [b0 ? dispTitle(b0.title) : '', groups.length > 1 ? '第 ' + (gi + 1) + ' 组' : ''].filter(Boolean).join(' · ');
    return `<div class="dup-group"><div class="dup-head">${esc(head)}</div>${items}</div>`;
  }).join('');
  Modal.show({
    title: `合并 ${groups.length} 组重复`,
    body: `<div class="panel-tip" style="padding:0;border:0;margin:0 0 6px;line-height:1.7">每一组选一本留下，其余的进度、书签、标签会并进去，然后移出书架。<b>硬盘上的文件一个都不动。</b></div>${rows}`,
    foot: `<button class="btn btn--accent" data-act="yes">${ic('check')} 合并</button><button class="btn" data-act="no">取消</button>`,
  });
  $$('[data-act]', $('#modal-foot')).forEach((x) => (x.onclick = () => {
    if (x.dataset.act !== 'yes') { Modal.close(); return; }
    let merged = 0;
    groups.forEach((g, gi) => {
      const pick = $(`input[name="dup-${gi}"]:checked`);
      const keep = pick && pick.value; if (!keep || !S.books.has(keep)) return;
      const drop = g.ids.filter((id) => id !== keep && S.books.has(id));
      for (const id of drop) mergeBookData(id, keep);
      hideMany(drop, { dropCfg: true }); merged += drop.length;
    });
    S.dups = []; Modal.close(); renderShelf(); Store.schedule();
    Toast.show(merged ? `已合并 ${merged} 本重复记录` : '没有可合并的', { icon: 'copy' });
  }));
  const cl = $('[data-act="no"]', $('#modal-foot')); if (cl) cl.onclick = () => Modal.close();
}
function ignoreDups() {
  S.cfg.dupIgnore = [...new Set([...(S.cfg.dupIgnore || []), ...(S.dups || []).map((g) => g.key)])];
  S.dups = []; Store.schedule(); renderShelf();
  Toast.show('这些不再提示了，可在「清空阅读记录」后重新发现', { icon: 'info', dur: 3200 });
}
async function scan({ quiet = false } = {}) {
  const prevBooks = S.books;
  if (!quiet) { S.scanning = true; reconcileSeq++; renderShelf(); }   // 手动扫了，后台那次核对就不必了
  const entries = [];
  const srcs = activeSrcs();
  let abort = false;
  /* 这一次没能读到的来源（权限掉了、句柄丢了）。它们原有的书不能算「被删掉」——
     以前手点一次「重新扫描」，书架就凭空少一批，还以为文件被删了 */
  const noPerm = [];
  for (const s of srcs) {
    try {
      if (s.kind === 'dir' && s.handle) {
        let perm = 'granted';
        try { perm = await s.handle.queryPermission({ mode: s.writable ? 'readwrite' : 'read' }); } catch (e) { perm = 'granted'; }
        if (perm === 'prompt' && s.writable) { try { perm = await s.handle.queryPermission({ mode: 'read' }); } catch (e) { /* ignore */ } }
        // 静默核对时权限掉了就整轮作废：不然会把整个书架当成「文件都没了」
        if (perm !== 'granted') { if (quiet) { abort = true; break; } s.needsAuth = true; noPerm.push(s); continue; }
        s.needsAuth = false;
        const list = await Lib.scanDir(s.handle, s.prefix || '');
        for (const e of list) entries.push({ srcId: s.id, ...e });
      } else if (s.kind === 'dir' && !s.handle) {
        /* 句柄没能从存储里恢复（换了浏览器、清了站点数据）：书还在书架上，只是这次读不到 */
        s.needsAuth = true; noPerm.push(s);
      } else if (s.kind === 'files' && s.files) {
        for (const f of s.files) entries.push({ id: s.prefix + 'file:' + f.name, name: f.name, file: f.file, srcId: s.id });
      }
    } catch (e) { if (quiet) { abort = true; break; } Toast.show('扫描失败：' + (e.message || e.name), { icon: 'info' }); }
  }
  if (abort) return;
  syncPrimary();
  const books = new Map(); const seen = new Set();
  const skipped = new Set(S.cfg.hidden || []);   // 用户主动移出书架的书：目录里还有，但不算进来
  for (let i = 0; i < entries.length; i += 40) {
    const batch = entries.slice(i, i + 40);
    const infos = await Promise.all(batch.map(async (e) => {
      try {
        const f = e.handle ? await e.handle.getFile() : e.file;
        // 文件来源可能只剩一条失效引用（原文件被移动 / 删除 / 临时副本被回收）：
        // 真读 1 个字节，只有抛错才判为坏书，避免误伤正常文件。
        if (!e.handle) await f.slice(0, 1).arrayBuffer();
        return { e, size: f.size, mtime: f.lastModified };
      } catch (err) { return { e, broken: true }; }
    }));
    for (const it of infos) {
      const key = it.e.id; if (seen.has(key) || skipped.has(key)) continue; seen.add(key);
      const srcName = key.includes('/') ? key.split('/')[0] : '';
      if (it.broken) {
        const prev = S.cfg.books[key] || {};
        books.set(key, { id: key, name: it.e.name, title: cleanTitle(it.e.name), size: prev.size || 0, mtime: 0, handle: it.e.handle, file: it.e.file, broken: true, src: srcName, srcId: it.e.srcId });
        continue;
      }
      books.set(key, { id: key, name: it.e.name, title: cleanTitle(it.e.name), size: it.size, mtime: it.mtime, handle: it.e.handle, file: it.e.file, src: srcName, srcId: it.e.srcId });
    }
    if (i % 200 === 0) { const s = $('.scan-line span'); if (s) { s.textContent = s.dataset.text = `正在翻找书页… 已找到 ${books.size} 本`; } }
  }
  let metaLost = 0;
  for (const b of books.values()) { const c = bookCfg(b.id); if (b.broken) continue; if (c.size && c.size !== b.size) { c.indexing = true; delete c.meta; metaLost++; } c.size = b.size; }
  /* 没读到的来源：把它原有的书原样留在书架上（标成需要授权）。
     旧快照里的书没有 srcId，就退回按来源前缀认 —— 宁可多留，也别误删 */
  if (noPerm.length) {
    const holdIds = new Set(noPerm.map((s) => s.id));
    const holdPrefix = noPerm.map((s) => s.prefix || '');
    for (const [id, b] of prevBooks) {
      if (books.has(id)) continue;
      const hit = b.srcId ? holdIds.has(b.srcId) : holdPrefix.some((p) => id.startsWith(p));
      if (!hit) continue;
      books.set(id, { ...b, srcId: b.srcId || '' });
    }
  }
  const diff = diffBooks(prevBooks, books);
  // 静默核对时拿到空清单，多半是权限掉了一角或读盘抖了一下：宁可不动，也别把书架清空
  if (quiet && !books.size && prevBooks.size) return;
  S.books = books; S.scanning = false;
  S.broken = [...books.values()].filter((b) => b.broken).length;
  await detectDups(books);      // 常规情况一次 IO 都不多花，见上方说明
  if (S.cfg.lastBook && !books.has(S.cfg.lastBook)) S.cfg.lastBook = null;
  if (quiet) {
    // 后台核对：一样就安静收工，有增减才换书架并说一句
    if (!diff.add && !diff.del && !diff.chg) return;
    saveSnap(books); renderShelf(); Store.schedule();
    const bits = [];
    if (diff.add) bits.push(`新增 ${diff.add} 本`);
    if (diff.del) bits.push(`少了 ${diff.del} 本`);
    if (diff.chg) bits.push(`${diff.chg} 本有变动`);
    Toast.show('书架更新了：' + bits.join('、'), { icon: 'refresh', dur: 3200 });
    if (metaLost) indexAll();   // 内容变过的书，旧的字数和章节已经不准了，只能重算
    return;
  }
  saveSnap(books);
  renderShelf(); Store.schedule();
  if (noPerm.length) Toast.show(`${noPerm.length} 个文件夹这次没读到（多半是权限过期），里面的书先留在书架上；到设置里点「授权」就能继续读`, { icon: 'info', dur: 5200 });
  indexAll();
}
/* 前后两份书单的差别：新增 / 少了 / 大小变了（含从好变坏） */
function diffBooks(prev, next) {
  let add = 0, del = 0, chg = 0;
  for (const [id, b] of next) {
    const p = prev.get(id);
    if (!p) add++;
    else if (!!p.broken !== !!b.broken) chg++;
    else if (!b.broken && p.size && b.size && p.size !== b.size) chg++;
  }
  for (const id of prev.keys()) if (!next.has(id)) del++;
  return { add, del, chg };
}
/* 书架先画出来，过一会儿再悄悄对一次文件夹：只更新书单，不重建索引。
   用户中途自己点了「重新扫描」就把这次作废（reconcileSeq 加一）。 */
let reconcileSeq = 0;
function scheduleReconcile(delay = 1500) {
  if (!S.srcs.some((s) => s.kind === 'dir' && s.enabled && !s.needsAuth)) return;
  const token = ++reconcileSeq;
  const run = () => {
    if (token !== reconcileSeq || S.scanning || S.indexing) return;
    scan({ quiet: true });
  };
  setTimeout(() => { if ('requestIdleCallback' in window) requestIdleCallback(run, { timeout: 2500 }); else run(); }, delay);
}
async function indexAll() {
  if (S.indexing) return; S.indexing = true;
  try {
    // 先把要拆章的挑出来：有了总数，进度条才有意义（也避免循环里再判断一次）
    const todo = [];
    for (const b of S.books.values()) {
      if (b.broken) continue;   // 读不到的书不要动它的元信息，重新导入后再索引
      const c = S.cfg.books[b.id];
      if (c && c.meta && c.meta.length && !c.indexing) continue;
      todo.push(b);
    }
    idxStat.done = 0; idxStat.total = todo.length; idxStat.title = '';
    if (todo.length) {
      // 扫描结束时书架已经画好了，这里补一条进度条；之后的重绘由 renderShelf 一并带上
      const w = $('#wrap'); if (w && !$('#idx-bar')) w.insertAdjacentHTML('afterbegin', idxBarHTML());
    }
    for (const b of todo) {
      if (!S.books.has(b.id)) { idxStat.done++; paintIdxBar(); continue; }
      const c = bookCfg(b.id);
      c.indexing = true;
      idxStat.title = dispTitle(b.title); paintIdxBar();
      const card = $(`.book[data-id="${CSS.escape(b.id)}"] .book-meta, .row[data-id="${CSS.escape(b.id)}"] .row-sub`);
      try {
        const data = await Lib.getContent(b);
        c.meta = { chapters: data.chapters.length, length: data.length, encoding: data.enc, author: data.author, info: data.info || null };
        /* 开关关着时一条标签都不加；打开后「立即补打」会走 autoTagAll，不必重扫书库 */
        if (S.cfg.autoTag) autoTagFromInfo(b, data.info);
      } catch (e) { c.meta = { chapters: 0, length: 0, encoding: '', author: '' }; }
      c.indexing = false; Store.schedule();
      if (card) { const inRow = card.classList.contains('row-sub'); card.innerHTML = inRow ? `${c.meta.author ? esc(c.meta.author) + ' · ' : ''}${fmt.num(c.meta.chapters)} 节 · ${fmt.wan(c.meta.length)}` : bookMetaText(b); }
      idxStat.done++; paintIdxBar();
      renderStats();
      await new Promise((r) => setTimeout(r, 0));
    }
  } finally {
    S.indexing = false; idxStat.total = 0;
    const bar = $('#idx-bar'); if (bar) bar.remove();
    statSeen.clear(); renderStats();
    // 索引条旁边那条「有 N 本还没建索引」：建完了就撤掉，没建完就改数字（不整页重绘，免得书架跳一下）
    const ib = $('[data-act="index-now"]');
    if (ib) {
      const n = needIndexCount();
      if (!n) ib.closest('.banner').remove();
      else { const b = $('b', ib.closest('.banner')); if (b) b.textContent = n; }
    }
  }
}
/* ---------- 书架来源：可添加多个，勾选决定是否启用 ---------- */
const SRC_KEY = 'zhijian.srcs.v1';
const FILES_KEY = 'zhijian.filesrcs.v1';   // 文件来源（File 对象）单独存一份
