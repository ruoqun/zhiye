/* ===================== 书架多选 =====================
   长按书卡进选择态（手机）；桌面用 Ctrl/⌘ 点卡片，或右键菜单里的「选择多本」。
   选择态里点卡片 = 勾选，不再翻书。底部浮一条动作栏：打标签 / 换来源 / 删除。
   单本菜单没被挤掉——卡片右下角的三点和桌面右键，还是原来那一套。 */
const Sel = {
  ids: null,                                   // null = 普通态；否则是 Set
  get on() { return !!this.ids; },
  get size() { return this.ids ? this.ids.size : 0; },
  has(id) { return !!this.ids && this.ids.has(id); },
  enter(id) { this.ids = this.ids || new Set(); if (id) this.ids.add(id); this.paint(); },
  exit() { if (!this.ids) return; this.ids = null; this.paint(); this.mark(); },
  toggle(id) {
    if (!this.ids) return;
    if (this.ids.has(id)) this.ids.delete(id); else this.ids.add(id);
    if (!this.ids.size) { this.ids = null; this.paint(); this.mark(); return; }
    this.paint(); this.mark();
  },
  all() { this.ids = new Set(filteredBooks().map((b) => b.id)); this.paint(); this.mark(); },
  none() { this.ids = new Set(); this.paint(); this.mark(); },
  books() { return [...(this.ids || [])].map((id) => S.books.get(id)).filter(Boolean); },
  allOn() {
    if (!this.ids || !this.ids.size) return false;
    const list = filteredBooks();
    return list.length > 0 && list.every((b) => this.ids.has(b.id));
  },
  /* 勾选只切类，不整页重绘：重绘会让整架书重播入场动画，看着像又扫了一遍 */
  mark() {
    const set = this.ids || new Set();
    $$('[data-id]', $('#wrap')).forEach((el) => {
      const on = set.has(el.dataset.id);
      el.classList.toggle('is-sel', on);
      const tick = $('.sel-tick', el);
      const want = on && el.classList.contains('book');
      if (want && !tick) { const sp = document.createElement('span'); sp.className = 'sel-tick'; sp.innerHTML = ic('check'); el.appendChild(sp); }
      else if (!want && tick) tick.remove();
    });
  },
  paint() {
    const bar = $('#selbar'); const on = !!this.ids;
    document.body.classList.toggle('is-selecting', on);
    if (!bar) return;
    bar.hidden = !on;
    if (!on) { bar.innerHTML = ''; return; }
    const allOn = this.allOn();
    bar.innerHTML = `<div class="selbar-n">已选 <b>${this.size}</b> 本</div>
      <button class="selbtn" data-sel="tag">${ic('tag')}<span>打标签</span></button>
      <button class="selbtn" data-sel="src">${ic('folder-open')}<span>来源</span></button>
      <button class="selbtn selbtn--danger" data-sel="del">${ic('trash')}<span>删除</span></button>
      <button class="selbtn" data-sel="all">${ic(allOn ? 'minus' : 'check')}<span>${allOn ? '取消全选' : '全选'}</span></button>
      <button class="selbtn" data-sel="exit">${ic('x')}<span>取消</span></button>`;
    this.mark();
  },
};
function selDo(a) {
  if (!a) return;
  if (a === 'exit') return Sel.exit();
  if (a === 'all') { if (Sel.allOn()) Sel.exit(); else Sel.all(); return; }
  const list = Sel.books();
  if (!list.length) { Sel.exit(); return; }
  if (a === 'tag') return openTagDialogMulti(list);
  if (a === 'src') return openSrcDialog(list);
  if (a === 'del') return confirmRemove(list);
}
/* 一本书属于哪个来源：文件来源的 id 是 `file:名字`（prefix 恒为空），
   目录来源是「prefix + 相对路径」；空前缀那份是主来源，兜底给它 */
function srcOfId(id) {
  const s = String(id || '');
  if (s.startsWith('file:') || s.includes('/file:')) {
    return S.srcs.find((x) => x.kind === 'files' && x.files) || null;
  }
  let best = null;
  for (const x of S.srcs) {
    if (x.kind !== 'dir' || !x.prefix) continue;
    if (s.startsWith(x.prefix) && (!best || x.prefix.length > best.prefix.length)) best = x;
  }
  return best || S.srcs.find((x) => x.kind === 'dir' && x.prefix === '') || null;
}
/* 批量移出书架：只写一次盘、重绘一次（逐本调 hideBook 会连弹 N 个 Toast、重绘 N 次）。
   dropCfg 为真时连进度与标注一起清掉（合并重复时数据已经搬走了） */
function hideMany(ids, { dropCfg = false, quiet = true } = {}) {
  const hid = (S.cfg.hidden ||= []);
  let n = 0;
  for (const id of ids) {
    const b = S.books.get(id); if (!b) continue;
    if (!hid.includes(id)) hid.push(id);
    S.books.delete(id);
    if (S.cfg.lastBook === id) S.cfg.lastBook = null;
    if (dropCfg) delete S.cfg.books[id];
    n++;
  }
  S.broken = [...S.books.values()].filter((x) => x.broken).length;
  saveSnap(S.books); Store.schedule();
  return n;
}
function confirmRemove(list) {
  const n = list.length;
  const hasFile = list.some((b) => b.file);
  Modal.show({
    title: `移出 ${n} 本书？`, small: true,
    body: `<p>进度、书签、标签会一起清掉，<b>书文件本身不会被删</b>。${hasFile ? '<br>单独导入的那几本会同时从「导入的文件」里去掉。' : ''}</p>`,
    foot: `<button class="btn btn--danger" data-act="yes">${ic('trash')} 移出 ${n} 本</button><button class="btn" data-act="no">取消</button>`,
  });
  $$('[data-act]', $('#modal-foot')).forEach((x) => (x.onclick = async () => {
    if (x.dataset.act !== 'yes') { Modal.close(); return; }
    const fileIds = new Set(list.filter((b) => b.file).map((b) => b.id));
    hideMany(list.map((b) => b.id), { dropCfg: true });
    Sel.exit();
    if (fileIds.size) {
      for (const s of [...S.srcs]) {
        if (s.kind !== 'files' || !s.files) continue;
        s.files = s.files.filter((f) => !fileIds.has((s.prefix || '') + 'file:' + f.name));
        s.name = (MOBILE ? '导入的 ' : '拖入的 ') + s.files.length + ' 个文件';
        if (!s.files.length) S.srcs = S.srcs.filter((x2) => x2 !== s);
      }
      syncPrimary(); await saveSrcs(); await scan();
    } else renderShelf();
    Toast.show(`已移出 ${n} 本`);
    Modal.close();
  }));
}
/* 把一本书的标注并进另一本。规则是「谁有数据听谁的」：
   进度取更靠后的那一份，标签取并集，书签/书摘/高亮按位置去重后拼接 */
function mergeBookData(fromId, toId) {
  const a = S.cfg.books[fromId]; if (!a || fromId === toId) return 0;
  const b = bookCfg(toId);
  let n = 0;
  const posOf = (p) => (p ? (p.c || 0) * 1e7 + (p.o || 0) : -1);
  if (posOf(a.progress) > posOf(b.progress)) { b.progress = a.progress || null; n++; }
  if ((a.percent || 0) > (b.percent || 0)) b.percent = a.percent || 0;
  if (a.finished && !b.finished && !b.progress) { b.finished = true; b.percent = 1; }
  const tags = [...new Set([...(b.tags || []), ...(a.tags || [])])].slice(0, TAG_MAX);
  for (const t of tags) ensureTag(t);
  b.tags = tags;
  const sig = (m) => [m.c || 0, m.o || 0, m.len || 0, String(m.quote || m.excerpt || m.text || '').slice(0, 12)].join('|');
  for (const k of ['hls', 'bookmarks', 'excerpts']) {
    const src = a[k]; if (!Array.isArray(src) || !src.length) continue;
    const dst = (b[k] ||= []); const seen = new Set(dst.map(sig));
    for (const m of src) { const g = sig(m); if (seen.has(g)) continue; dst.push(m); seen.add(g); n++; }
  }
  b.readTime = (b.readTime || 0) + (a.readTime || 0);
  if (a.favorite) b.favorite = true;
  if (a.addedAt && (!b.addedAt || a.addedAt < b.addedAt)) b.addedAt = a.addedAt;
  if ((a.lastRead || 0) > (b.lastRead || 0)) b.lastRead = a.lastRead;
  Store.schedule();
  return n;
}
/* 批量打标签：标签的「几本里有」用 k/n 标出来，免得摘掉时不知道会动到谁 */
function openTagDialogMulti(list) {
  const n = list.length;
  const paint = () => {
    const cnt = new Map();
    for (const b of list) for (const t of bookTags(b.id)) cnt.set(t, (cnt.get(t) || 0) + 1);
    const pool = allTagNames().filter((t) => !cnt.has(t));
    $('#modal-body').innerHTML = `
      <div class="panel-tip" style="padding:0;border:0;margin:0 0 10px;line-height:1.7">给选中的 <b>${n}</b> 本书加标签；点已有标签上的 × 会从<b>所有选中的书</b>里摘掉它。</div>
      <div class="tag-pick" id="tag-now">${cnt.size ? [...cnt].map(([t, k]) => `<button class="tag-chip" data-rm="${esc(t)}" title="从选中的 ${k} 本里摘掉">${esc(t)}${k < n ? `<span class="tag-n">${k}/${n}</span>` : ''}<span>×</span></button>`).join('') : '<span class="tag-empty">这些书还没有标签</span>'}</div>
      <div class="set-row" style="margin-top:10px;gap:8px"><input class="field" id="tag-in" placeholder="输一个词，回车加到这 ${n} 本" maxlength="${TAG_LEN}" style="flex:1;min-width:0"><button class="btn btn--sm btn--accent" id="tag-add">${ic('plus')} 加上</button></div>
      ${pool.length ? `<div class="tag-pool"><div class="tag-pool-h">用过的标签，点一下加给这 ${n} 本</div>${pool.map((t) => `<button class="tag-pool-i" data-pick="${esc(t)}">${esc(t)}</button>`).join('')}</div>` : ''}`;
    const add = (v) => {
      const t = normTag(v); if (!t) return;
      let hit = 0;
      for (const b of list) {
        const cur = bookTags(b.id);
        if (cur.includes(t) || cur.length >= TAG_MAX) continue;
        setBookTags(b.id, [...cur, t]); hit++;
      }
      Toast.show(hit ? `已给 ${hit} 本加上「${t}」` : '这些书都已经有它了', { icon: hit ? 'tag' : 'info' });
      paint();
    };
    const addBtn = $('#tag-add'); if (addBtn) addBtn.onclick = () => add($('#tag-in').value);
    const tin = $('#tag-in');
    if (tin) { tin.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); add(tin.value); } }); tin.focus(); }
    $$('[data-rm]', $('#modal-body')).forEach((x) => (x.onclick = () => {
      const t = x.dataset.rm;
      for (const b of list) { const cur = bookTags(b.id); if (cur.includes(t)) setBookTags(b.id, cur.filter((y) => y !== t)); }
      paint();
    }));
    $$('[data-pick]', $('#modal-body')).forEach((x) => (x.onclick = () => add(x.dataset.pick)));
  };
  Modal.show({ title: `标签 · 已选 ${n} 本`, body: '<div class="tag-pick"></div>', foot: `<button class="btn btn--ghost" data-act="close">完成</button>` });
  paint();
  const cl = $('[data-act="close"]', $('#modal-foot')); if (cl) cl.onclick = () => { Modal.close(); renderShelf(); };
}
/* 换来源：本地阅读器只读文件，搬不动硬盘上的东西，能做的是「以目标来源里那份为准」——
   同名的书把标注并过去、这一条移出书架；目标来源里没有对应文件的，原地不动 */
function openSrcDialog(list) {
  const srcs = S.srcs.filter((x) => x.enabled);
  if (srcs.length < 2) { Toast.show('只有一个来源，没得换', { icon: 'info' }); return; }
  const countOf = (s) => [...S.books.values()].filter((b) => srcOfId(b.id) === s).length;
  const rows = srcs.map((x, i) => {
    const own = list.filter((b) => srcOfId(b.id) === x).length;
    return `<button class="src-pick" data-src="${i}"><span class="src-pick-main"><b>${esc(x.name)}</b><i>${x.kind === 'dir' ? '文件夹' : '导入的文件'} · ${countOf(x)} 本${x.prefix ? ' · 前缀 ' + esc(x.prefix) : ''}</i></span><span class="src-pick-tag">${own === list.length ? '当前' : own ? own + '/' + list.length : ''}</span></button>`;
  }).join('');
  Modal.show({
    title: '换到哪个来源', body: `<div class="panel-tip" style="padding:0;border:0;margin:0 0 10px;line-height:1.7">选中的 ${list.length} 本，会在目标来源里按「同名 + 同字节数」找对应文件：找到就把进度、书签、标签并过去，这一条移出书架；找不到的原地不动。</div><div class="src-list">${rows}</div>`,
    foot: `<button class="btn btn--ghost" data-act="close">取消</button>`,
  });
  $$('[data-src]', $('#modal-body')).forEach((btn) => (btn.onclick = () => {
    const target = srcs[+btn.dataset.src]; if (!target) return;
    let moved = 0, miss = 0, same = 0;
    for (const b of list) {
      if (srcOfId(b.id) === target) { same++; continue; }
      const twin = [...S.books.values()].find((x) => x.id !== b.id && x.name === b.name && x.size === b.size && srcOfId(x.id) === target);
      if (!twin) { miss++; continue; }
      mergeBookData(b.id, twin.id); hideMany([b.id], { dropCfg: true }); moved++;
    }
    Modal.close(); Sel.exit(); renderShelf(); Store.schedule();
    Toast.show(moved ? `并入「${target.name}」${moved} 本${miss ? `，${miss} 本在那边没有对应文件` : ''}${same ? `，${same} 本本来就在` : ''}` : (miss ? `目标来源里没有这 ${miss} 本的对应文件` : '这些书已经都在这个来源里'), { icon: moved ? 'folder-open' : 'info', dur: 3600 });
  }));
  const cl = $('[data-act="close"]', $('#modal-foot')); if (cl) cl.onclick = () => Modal.close();
}

function renderShelf() {
  const wrap = $('#wrap'); const sh = S.cfg.shelf;
  renderStats();
  syncTabCounts();
  $('#src-chip').hidden = !S.srcs.length;
  if (S.srcs.length) {
    const n = S.srcs.filter((s) => s.enabled).length;
    $('#src-chip .name').textContent = S.srcs.length === 1 ? (S.srcs[0].name || '来源') : `${S.srcs.length} 个来源`;
    $('#src-chip .ro').textContent = S.writable ? '可保存进度' : '进度存浏览器';
    $('#src-chip .ro').style.color = S.writable ? 'var(--accent)' : '';
    $('#src-chip').title = `书架来源：${S.srcs.map((s) => (s.enabled ? '' : '（已隐藏）') + s.name).join('、')}`;
  }
  $('#btn-pick-text').textContent = NEEDS_FILES ? '导入' : (S.srcs.length ? '添加文件夹' : '选择文件夹');

  if (S.scanning) { wrap.innerHTML = skeletonHTML; return; }
  if (!S.books.size) {
    if (S.fs.seq || S.fs.books.size) fsReset('');
    // 来源全被「隐藏」时不算空目录：直接回到首屏，省得看见一句「这里没有 txt」
    const hasSrc = S.srcs.some((s) => s.enabled);
    // 全被自己移出书架的那次，别再说「这里没有 txt」——文件明明还在
    const hidAll = (S.cfg.hidden || []).length > 0;
    wrap.innerHTML = (hasSrc
      ? (hidAll
        ? emptyHTML('书架空了', `这本文件夹里还有 ${S.cfg.hidden.length} 本被你移出了书架，可以在设置里「全部放回」。`, `<button class="btn" data-act="pick">${ic('folder')} 添加文件夹</button><button class="btn btn--ghost" data-act="rescan">${ic('refresh')} 重新扫描</button>`)
        : emptyHTML('这个位置里没有 txt / epub 文件', NEEDS_FILES ? '换一批文件，或点上面的按钮重新选择。' : '再添加一个文件夹，或者直接把 txt / epub 拖进来。', `${NEEDS_FILES ? '' : `<button class="btn" data-act="pick">${ic('folder')} 添加文件夹</button>`}<button class="btn ${NEEDS_FILES ? '' : 'btn--ghost'}" data-act="pick-files">${ic('upload')} 添加文件</button><button class="btn btn--ghost" data-act="rescan">${ic('refresh')} 重新扫描</button>`))
      : heroHTML())
      + (S.pendingDir ? `<div class="banner">${ic('info')}<span>上次打开的「<b>${esc(S.pendingDir.name)}</b>」需要重新授权才能访问。</span><div class="spacer"></div><button class="btn btn--sm" data-act="reauth">${ic('folder-open')} 继续使用</button><button class="btn btn--sm btn--ghost" data-act="pick">换个位置</button></div>` : '')
      + brokenBannerHTML()
      + dupBannerHTML();
    requestAnimationFrame(() => requestAnimationFrame(() => $('#hero-text')?.classList.add('is-shown')));
    return;
  }
  const list = filteredBooks();
  const mode = sh.mode || 'book';
  // 换模式 / 换排序 / 改关键词 / 改每页本数：回到第一页
  const pgKey = [mode, sh.view, sh.sort, S.query.trim(), perPageOf(), S.cwd || '', S.colId || '', S.tag || ''].join('|');
  if (S.pageKey !== pgKey) { S.pageKey = pgKey; S.page = 1; }
  const last = S.cfg.lastBook && S.books.get(S.cfg.lastBook);
  let html = '';
  html += idxBarHTML();
  if (mode === 'book' && S.pendingDir) html += `<div class="banner">${ic('info')}<span>上次打开的「<b>${esc(S.pendingDir.name)}</b>」需要重新授权才能访问。</span><div class="spacer"></div><button class="btn btn--sm" data-act="reauth">${ic('folder-open')} 继续使用</button></div>`;
  html += brokenBannerHTML();
  html += dupBannerHTML();
  html += indexBannerHTML();
  if (last && !last.broken) html += resumeHTML(last);   // 常驻：不分模式、筛选与搜索
  if (mode === 'folder') html += folderViewHTML(list);
  else if (mode === 'collection') html += collectionViewHTML(list);
  else if (mode === 'tag') html += tagViewHTML(S.tag ? list.filter((b) => bookTags(b.id).includes(S.tag)) : list);
  else if (mode === 'fav') {
    const favList = list.filter((b) => (S.cfg.books[b.id] || {}).favorite);
    if (favList.length) html += sh.view === 'grid' ? `<div class="grid">${pageSlice(favList).map(cardHTML).join('')}</div>` : listHTML(pageSlice(favList));
    if (favList.length) html += pagerHTML(favList.length);
    else html += emptyHTML(S.query.trim() ? '收藏里没有符合条件的书' : '还没有收藏的书', '在书架上点书封右上角的爱心，书就会收到这里。');
  }
  else if (mode === 'bookmark') html += bookmarkViewHTML(); else {
    const fsHtml = fsHTML(true);
    const paged = pageSlice(list);
    // 先给「书名 / 作者」命中的书，全文检索结果排在其后
    if (paged.length) html += sh.view === 'grid' ? `<div class="grid">${paged.map(cardHTML).join('')}</div>` : listHTML(paged);
    if (list.length) html += pagerHTML(list.length);
    if (fsHtml) html += fsHtml;
    if (!list.length && !fsHtml) html += emptyHTML('没有找到符合条件的书', S.query.trim().length === 1 ? '书名和作者里没有这个字；全文检索请至少输入两个字。' : '换个关键词，或切换筛选条件。');
  }
  wrap.innerHTML = html;
  if (sh.view === 'grid') $$('.t-stagger', wrap).forEach((b) => b.classList.add('is-shown'));
  // 扫描完成或换了文件夹后，关键词还在就补一次全文检索
  const want = S.query.trim();
  if (mode === 'book' && scopeHasText() && want.length >= FS_MIN && S.fs.q !== want && !S.fs.running) fsQueue();
  // 列表回到顶部（换模式、清搜索）时统计块重新露面
  const ce = $('#content');
  if (ce && ce.scrollTop <= 6) { statLastTop = 0; setStatTucked(false); }
  if (Sel.on) Sel.mark();      // 整页重绘（打标签、换排序）之后把勾留住
}

