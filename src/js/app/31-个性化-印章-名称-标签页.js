/* ===================== 个性化：印章 / 名称 / 标签页 ===================== */
const IDENT_LIMITS = { seal: 2, name: 12, sub: 24, title: 40 };
function identName() { const n = (S.cfg.identity.name || '').trim(); return n || IDENTITY_DEFAULTS.name; }
function identSub() { return (S.cfg.identity.sub || '').trim(); }
/* 没存过 show 就当作全开，老配置读进来不会缺东西 */
function identShow(id) {
  const s = (id && id.show) || {}; const o = {};
  for (const k in IDENT_SHOW) o[k] = s[k] !== false;
  return o;
}
function applyBrand() {
  const id = S.cfg.identity || IDENTITY_DEFAULTS;
  const show = identShow(id);
  const name = identName(); const sub = identSub();
  const sealTxt = ((id.seal || '').trim() || name).slice(0, IDENT_LIMITS.seal);
  const root = document.documentElement;
  root.classList.toggle('no-seal', !show.seal);
  root.classList.toggle('no-text', !show.text);
  root.classList.toggle('no-stats', !show.stats);
  root.classList.toggle('no-foot', !show.foot);
  const seal = $('#brand-seal');
  if (seal) { seal.textContent = sealTxt; seal.classList.toggle('seal--two', sealTxt.length > 1); }
  const nameEl = $('#brand-name'); if (nameEl) nameEl.textContent = name;
  const subEl = $('#brand-sub'); if (subEl) { subEl.textContent = sub; subEl.hidden = !sub; }
  const brand = $('#brand'); if (brand) brand.title = name;
  const custom = (id.title || '').trim();
  document.title = custom || (sub ? `${name} · ${sub}` : name);
  applyFavicon(sealTxt);
}
function applyFavicon(ch) {
  const txt = (ch || '纸').slice(0, 2);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" rx="14" fill="#a8402c"/><text x="32" y="${txt.length > 1 ? 43 : 45}" text-anchor="middle" font-family="Songti SC, serif" font-size="${txt.length > 1 ? 26 : 36}" font-weight="600" fill="#f8f3ea">${esc(txt)}</text></svg>`;
  let link = $('#brand-favicon');
  if (!link) { link = document.createElement('link'); link.id = 'brand-favicon'; link.rel = 'icon'; link.type = 'image/svg+xml'; document.head.appendChild(link); }
  link.href = 'data:image/svg+xml,' + encodeURIComponent(svg);
}
function identityHTML() {
  const id = S.cfg.identity || IDENTITY_DEFAULTS;
  const show = identShow(id);
  return `<div class="ident-grid">
      <label><span>印章字</span><input class="field" data-ident="seal" maxlength="${IDENT_LIMITS.seal}" value="${esc(id.seal)}" placeholder="纸" aria-label="印章字"></label>
      <label><span>名称</span><input class="field" data-ident="name" maxlength="${IDENT_LIMITS.name}" value="${esc(id.name)}" placeholder="纸页" aria-label="名称"></label>
      <label class="ident-wide"><span>副标题</span><input class="field" data-ident="sub" maxlength="${IDENT_LIMITS.sub}" value="${esc(id.sub)}" placeholder="本地 EPUB 阅读器" aria-label="副标题"></label>
      <label class="ident-wide"><span>浏览器标签页标题</span><input class="field" data-ident="title" maxlength="${IDENT_LIMITS.title}" value="${esc(id.title)}" placeholder="${esc(identName() + (identSub() ? ' · ' + identSub() : ''))}" aria-label="浏览器标签页标题"></label>
    </div>
    <div class="ident-show"><span class="ident-show-k">显示项</span>${Object.entries(IDENT_SHOW).map(([k, label]) => `<label class="ident-sw"><input type="checkbox" data-ident-ck="${k}"${show[k] ? ' checked' : ''}> ${label}</label>`).join('')}</div>
    <div class="ident-foot"><button class="btn btn--sm btn--ghost" data-ident-reset>${ic('refresh')} 恢复默认</button></div>`;
}
function bindIdentity(root, redraw) {
  if (!root) return;
  const titleInp = $('[data-ident="title"]', root);
  const syncPh = () => { if (titleInp) titleInp.placeholder = identName() + (identSub() ? ' · ' + identSub() : ''); };
  $$('[data-ident]', root).forEach((inp) => inp.addEventListener('input', () => {
    S.cfg.identity[inp.dataset.ident] = inp.value; applyBrand(); Store.schedule(); syncPh();
  }));
  $$('[data-ident-ck]', root).forEach((ck) => ck.addEventListener('change', () => {
    S.cfg.identity.show = { ...identShow(S.cfg.identity), [ck.dataset.identCk]: ck.checked };
    applyBrand(); Store.schedule();
  }));
  const reset = $('[data-ident-reset]', root);
  if (reset) reset.addEventListener('click', () => {
    S.cfg.identity = { ...IDENTITY_DEFAULTS }; applyBrand(); Store.schedule(); syncPh();
    if (redraw) redraw();
    else {
      $$('[data-ident]', root).forEach((i) => (i.value = S.cfg.identity[i.dataset.ident] || ''));
      const show = identShow(S.cfg.identity);
      $$('[data-ident-ck]', root).forEach((c) => (c.checked = show[c.dataset.identCk] !== false));
    }
  });
}
function sortMenu() {
  const sh = S.cfg.shelf;
  showMenu($('#btn-sort'), [
    { heading: '排序方式' },
    { label: '最近阅读', v: 'recent', checked: sh.sort === 'recent' }, { label: '书名', v: 'title', checked: sh.sort === 'title' }, { label: '阅读进度', v: 'progress', checked: sh.sort === 'progress' }, { label: '文件大小', v: 'size', checked: sh.sort === 'size' }, { label: '加入时间', v: 'added', checked: sh.sort === 'added' },
  ].map((it) => ({ ...it, onClick: () => { sh.sort = it.v; Store.saveNow(); renderShelf(); } })));
}

/* 书架这一整面墙原来塞在一个 276 行的 bindShelf 里，改一处得先数清自己在哪一段。
   现在按「哪种输入」拆开：手指长按、鼠标/手指点击、键盘、右键、鼠标跟随倾斜、
   顶栏控件、页签与滚动、拖放。bindShelf 只剩一张调用清单，加一条新交互不用再往下翻。
   共用状态只有一份：LP（长按时间戳）要同时给 click 与 contextmenu 用来吞掉紧接着那一下。 */
function shelfLongPress(wrap) {
  const LP = { t: 0, timer: null, x: 0, y: 0, el: null };
  const lpStop = () => { clearTimeout(LP.timer); LP.timer = null; LP.el = null; };
  wrap.addEventListener('pointerdown', (e) => {
    if (e.pointerType === 'mouse' || e.button !== 0) return;
    const el = e.target.closest('[data-id]'); if (!el) return;
    lpStop(); LP.x = e.clientX; LP.y = e.clientY; LP.el = el;
    LP.timer = setTimeout(() => {
      LP.timer = null; const th = LP.el; if (!th) return;
      const b = S.books.get(th.dataset.id); if (!b) return;
      LP.t = Date.now();
      if (navigator.vibrate) { try { navigator.vibrate(10); } catch (err) { /* 有些浏览器不支持，忽略 */ } }
      /* 长按改成起手多选：批量打标签 / 换来源 / 删书都得先有这一步。
         单本菜单没丢——卡片右下角三点、桌面右键都在，菜单里也有「选择多本」 */
      Sel.enter(b.id);
    }, 460);
  });
  wrap.addEventListener('pointermove', (e) => {
    if (!LP.timer) return;
    if (Math.abs(e.clientX - LP.x) + Math.abs(e.clientY - LP.y) > 10) lpStop();   // 手指一滑就是滚动，不是长按
  });
  wrap.addEventListener('pointerup', lpStop);
  wrap.addEventListener('pointercancel', lpStop);
  return LP;
}

/* 点一下会发生什么：合集/标签/书签/收藏/更多操作先各自认领，认不下再落到「打开这本书」 */
function shelfClick(wrap, LP) {
  wrap.addEventListener('click', (e) => {
    if (LP.t && Date.now() - LP.t < 800) { LP.t = 0; e.preventDefault(); e.stopPropagation(); return; }
    /* 选择态里卡片上的任何点击都是勾选：连收藏、三点也一起接管，
       不然批量操作时手指落偏一点就变成「收藏」，还不容易发现 */
    if (Sel.on) {
      const inCard = e.target.closest('[data-id]');
      if (inCard) { e.preventDefault(); e.stopPropagation(); Sel.toggle(inCard.dataset.id); return; }
    }
    const act = e.target.closest('[data-act]'); if (act) { const a = act.dataset.act; try { if (a === 'pick') pickFolder(); else if (a === 'pick-files') pickFiles(); else if (a === 'rescan') scan(); else if (a === 'index-now') indexAll(); else if (a === 'page') gotoPage(+act.dataset.p); else if (a === 'reauth') reauth(); else if (a === 'dups') openDupDialog(); else if (a === 'dup-hide') ignoreDups(); } catch (err) { Toast.show('操作失败：' + (err.message || err.name), { icon: 'info' }); } return; }
    const folder = e.target.closest('[data-folder]'); if (folder) { S.cwd = folder.dataset.folder; renderShelf(); return; }
    const crumb = e.target.closest('[data-crumb]'); if (crumb) { S.cwd = crumb.dataset.crumb || ''; renderShelf(); return; }
    if (e.target.closest('[data-new-collection]')) { openCollectionDialog(null); return; }
    const cedit = e.target.closest('[data-col-edit]'); if (cedit) { openCollectionDialog(cedit.dataset.colEdit); return; }
    const cdel = e.target.closest('[data-col-del]');
    if (cdel) {
      const id = cdel.dataset.colDel, col = (S.cfg.collections || []).find((x) => x.id === id);
      Modal.show({ title: '删除合集？', small: true, body: `<p>「${esc(col ? col.name : '这个合集')}」只是筛选出来的结果，删掉不会动书本身。</p>`, foot: `<button class="btn btn--danger" data-act="yes">${ic('trash')} 删除</button><button class="btn" data-act="no">取消</button>` });
      $$('[data-act]', $('#modal-foot')).forEach((x) => (x.onclick = () => {
        if (x.dataset.act === 'yes') { S.cfg.collections = (S.cfg.collections || []).filter((y) => y.id !== id); colCache.delete(id); S.colId = null; Store.schedule(); renderShelf(); Toast.show('合集已删除'); }
        Modal.close();
      }));
      return;
    }
    const tb = e.target.closest('[data-tag-back]'); if (tb) { S.tag = null; renderShelf(); return; }
    const td = e.target.closest('[data-tag-del]');
    if (td) {
      const name = td.dataset.tagDel;
      Modal.show({ title: '删除标签？', small: true, body: `<p>「${esc(name)}」会从所有书身上摘掉，书本身不受影响。</p>`, foot: `<button class="btn btn--danger" data-act="yes">${ic('trash')} 删除</button><button class="btn" data-act="no">取消</button>` });
      $$('[data-act]', $('#modal-foot')).forEach((x) => (x.onclick = () => {
        if (x.dataset.act === 'yes') {
          S.cfg.tags = tagPool().filter((t) => t !== name);
          for (const b of S.books.values()) { const c = S.cfg.books[b.id]; if (c && Array.isArray(c.tags)) c.tags = c.tags.filter((t) => t !== name); }
          S.tag = null; Store.schedule(); renderShelf(); Toast.show('标签已删除');
        }
        Modal.close();
      }));
      return;
    }
    const tagEl = e.target.closest('[data-tag]'); if (tagEl) { S.tag = tagEl.dataset.tag; S.pageKey = ''; renderShelf(); return; }
    const cback = e.target.closest('[data-col-back]'); if (cback) { S.colId = null; renderShelf(); return; }
    const colEl = e.target.closest('[data-col]'); if (colEl) { S.colId = colEl.dataset.col; renderShelf(); return; }
    const bdel = e.target.closest('.bmk-del');
    if (bdel) {
      e.preventDefault(); e.stopPropagation();
      const row = bdel.closest('.bmk'), b = row && S.books.get(row.dataset.bmk);
      if (b) {
        const c = bookCfg(b.id), ix = +row.dataset.ix;
        if (c.bookmarks && c.bookmarks[ix]) { c.bookmarks.splice(ix, 1); Store.schedule(); renderShelf(); Toast.show('已删除书签', { icon: 'bookmark' }); }
      }
      return;
    }
    const bmk = e.target.closest('.bmk');
    if (bmk) {
      const b = S.books.get(bmk.dataset.bmk);
      if (b) Reader.open(b, { c: +bmk.dataset.c, o: +bmk.dataset.o });
      return;
    }
    const fav = e.target.closest('.book-fav'); if (fav) { const b = S.books.get(fav.closest('[data-id]').dataset.id); e.stopPropagation(); toggleFav(b, fav); return; }
    const rfav = e.target.closest('.row-fav'); if (rfav) { const b = S.books.get(rfav.closest('[data-id]').dataset.id); e.stopPropagation(); const c = bookCfg(b.id); c.favorite = !c.favorite; Store.schedule(); renderShelf(); return; }
    const more = e.target.closest('.book-more'); if (more) { e.stopPropagation(); bookMenu(S.books.get(more.closest('[data-id]').dataset.id), more); return; }
    const el = e.target.closest('[data-id]'); if (!el) return;
    const b = S.books.get(el.dataset.id); if (!b) return;
    if (e.metaKey || e.ctrlKey || e.shiftKey) { e.preventDefault(); Sel.enter(b.id); return; }   // 桌面上进多选
    if (b.broken) { Toast.show('这本书的原始文件找不到了，重新导入同名 txt 就能接着上次读', { icon: 'info' }); pickFiles(); return; }
    const c = S.cfg.books[b.id];
    Reader.open(b, (c && c.progress) || { c: 0, o: 0 });
  });
}

function shelfKeys(wrap) {
  wrap.addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.target.matches('[data-id],[data-folder],[data-col],[data-new-collection],[data-bmk],[data-tag]')) { e.preventDefault(); e.target.click(); } });
  const sbar = $('#selbar');
  if (sbar) sbar.addEventListener('click', (e) => { const t = e.target.closest('[data-sel]'); if (t) { e.preventDefault(); selDo(t.dataset.sel); } });
  /* Esc 退出选择态。菜单与弹窗的 Esc 都抓在捕获阶段，轮到这儿说明它们都没开 */
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && Sel.on) { e.preventDefault(); Sel.exit(); } });
}

/* 三处右键：阅读器里的插图、触摸设备上的正文、书架里的书卡。
   三者的规则不一样（插图要给菜单、正文只挡系统菜单、书架整块接管），所以放在一起看更清楚 */
function shelfContextMenus(wrap, LP) {
  /* 阅读器正文：触摸设备上长按会同时弹系统菜单（拷贝/全选/查询）和纸页的划选条。
     正文里系统那套没有额外能力（复制我们自己的条里有），直接让它让路。
     鼠标右键不动 —— 桌面上另存插图、检查元素还得靠系统菜单。 */
  document.addEventListener('contextmenu', (e) => {
    const t = e.target;
    if (!t || !t.closest || !t.closest('#reader')) return;
    const im = t.closest('.rd-flow img, #r-imgzoom img');
    if (im) {                                   // 图片：桌面鼠标右键也给纸页的菜单，另存/复制都在这儿
      e.preventDefault();
      if (IMGTAP.t && Date.now() - IMGTAP.t < 800) { IMGTAP.t = 0; return; }
      imgMenu(im, { getBoundingClientRect: () => ({ left: e.clientX, right: e.clientX, top: e.clientY, bottom: e.clientY, width: 0, height: 0 }) });
      return;
    }
    if (!matchMedia('(pointer: coarse)').matches) return;
    e.preventDefault();
  }, true);

  /* 正文里长按也一样：纸页有自己的划选条，系统再叠一个「拷贝 / 查询 / 存图」上来就打架。
     只拦触摸设备——桌面上右键「复制」「检查」还是系统那套更好用。 */
  const coarsePt = matchMedia('(pointer: coarse)');
  $('#reader').addEventListener('contextmenu', (e) => {
    if (!coarsePt.matches) return;
    if (e.target.closest('.sel-pop, .rd-panel, .rd-bar, #r-hl-card, input, textarea')) return;
    e.preventDefault();
  });

  /* 书架里一律不给系统右键菜单留位置：以前是先判「点到书卡没有」再 preventDefault，
     手机上长按会先弹出系统菜单、再把纸页的菜单叠上来，两个一起挂在那儿。
     长按刚弹过的话（LP.t 还在时间窗内）只挡系统菜单，不要重复弹一次。 */
  wrap.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    if (LP.t && Date.now() - LP.t < 800) { LP.t = 0; return; }
    if (Sel.on) return;                     // 选择态里右键别叠一层单本菜单
    const el = e.target.closest('[data-id]');
    if (!el) { closeMenu(); return; }
    const b = S.books.get(el.dataset.id); if (!b) return;
    bookMenu(b, { getBoundingClientRect: () => ({ left: e.clientX, right: e.clientX, top: e.clientY, bottom: e.clientY, width: 0, height: 0 }) });
  });
}

/* 书卡的 3D 倾斜：鼠标跟着走，触摸设备与「减弱动效」直接不装 */
function shelfTilt(wrap) {
  // 书卡 3D 倾斜
  const MAX = 9;
  let cur = null;
  wrap.addEventListener('pointermove', (e) => {
    if (e.pointerType !== 'mouse' || reduceMotion.matches) return;
    const t = e.target.closest('.t-tilt');
    if (cur && cur !== t) resetTilt(cur);
    if (!t) return;
    const card = $('.t-tilt-card', t); const r = t.getBoundingClientRect();
    const px = clamp((e.clientX - r.left) / r.width, 0, 1), py = clamp((e.clientY - r.top) / r.height, 0, 1);
    t.classList.add('is-hover'); card.classList.add('is-tilting'); cur = t;
    card.style.setProperty('--tilt-ry', ((px - 0.5) * MAX).toFixed(2) + 'deg');
    card.style.setProperty('--tilt-rx', ((0.5 - py) * MAX).toFixed(2) + 'deg');
    card.style.setProperty('--tilt-gx', (px * 100).toFixed(1) + '%');
    card.style.setProperty('--tilt-gy', (py * 100).toFixed(1) + '%');
  });
  wrap.addEventListener('pointerleave', () => { if (cur) resetTilt(cur); });
  const resetTilt = (t) => { t.classList.remove('is-hover'); const card = $('.t-tilt-card', t); if (card) card.classList.remove('is-tilting'); if (cur === t) cur = null; };
}

/* 搜索范围选择器 */
function shelfScopePicker() {
  /* 范围切换：点开的是自绘菜单，不是原生 <select>。
     原生下拉的列表是操作系统画的——白底、直角、选中项一块系统蓝，CSS 只能改到 option 的字色，
     圆角、阴影、高亮一概碰不到。既然顶栏其它地方（长按书籍、右键、工具栏）都走 showMenu 这套，
     这里就没理由留一个系统味的洞。 */
  (function bindScope() {
    const btn = $('#search-scope');
    const SCOPE_LABEL = { all: '全部', title: '书名', author: '作者', text: '正文' };
    const HINT = { all: '搜索书名、作者，或全文…', title: '搜索书名…', author: '搜索作者…', text: '在全部书的正文里搜…' };
    const sync = () => {
      const sc = searchScope();
      const lbl = $('.sc-lbl', btn);
      if (lbl && lbl.textContent !== SCOPE_LABEL[sc]) lbl.textContent = SCOPE_LABEL[sc];
      const inp = $('#search-input');
      if (inp.placeholder !== HINT[sc]) inp.placeholder = HINT[sc];
      inp.setAttribute('aria-label', HINT[sc].replace('…', ''));
    };
    const setScope = (v) => {
      if (searchScope() === v) return;
      S.cfg.shelf.scope = v;
      Store.schedule();
      sync();
      if (!scopeHasText()) fsReset('');
      renderShelf();
      if (scopeHasText() && S.query.trim().length >= FS_MIN) fsQueue();
    };
    sync();
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const cur = searchScope();
      showMenu(btn, ['all', 'title', 'author', 'text'].map((k) => ({
        label: SCOPE_LABEL[k], checked: cur === k, onClick: () => setScope(k),
      })), { align: 'right', minWidth: '132px' });
    });
    /* 配置从别处（另一个标签页、导入备份）换过之后，下次画书架时对一次 */
    window.__syncScope = sync;
  })();
}

/* 顶栏按钮与搜索框 */
function shelfSearchAndToolbar() {
  $('#search-input').addEventListener('input', (e) => { S.query = e.target.value; $('#search').classList.toggle('has-value', !!S.query); if (window.__syncScope) window.__syncScope(); fsQueue(); renderShelf(); });
  $('#search-input').addEventListener('keydown', (e) => { if (e.key === 'Escape' && (S.query || S.fs.q)) { e.preventDefault(); clearShelfQuery(); } });
  $('#search-clear').addEventListener('click', clearShelfQuery);
  $('#wrap').addEventListener('click', (e) => {
    const hit = e.target.closest('[data-fs-hit]');
    if (hit) { fsGoto(hit.dataset.fsHit, +hit.dataset.ci, +hit.dataset.off); return; }
    const exp = e.target.closest('[data-fs-exp]');
    if (exp) {
      const id = exp.dataset.fsExp;
      if (S.fs.expanded.has(id)) S.fs.expanded.delete(id); else S.fs.expanded.add(id);
      fsRender(); return;
    }
    if (e.target.closest('[data-fs-close]')) clearShelfQuery();
  });
  $('#btn-pick').addEventListener('click', () => (NEEDS_FILES ? pickFiles() : pickFolder()));
  $('#src-chip').addEventListener('click', showSettings);
  $('#btn-stats').addEventListener('click', () => showStats());
  $('#btn-settings').addEventListener('click', showSettings);
  $('#btn-sort').addEventListener('click', sortMenu);
  $('#btn-theme').addEventListener('click', cycleShelfTheme);
}

/* 四种文件选择框：整个文件夹、零散文件、配置、字体、背景图 */
function shelfFilePickers() {
  $('#file-pick').addEventListener('change', async (e) => {
    const list = [...e.target.files].filter((f) => /\.(?:txt|text|md|epub)$/i.test(f.name))
      .map((f) => ({ base: f.name, rel: f.webkitRelativePath || f.name, file: f }));
    /* 书名只取文件名，不再带「我的书/子目录/」这层前缀；同批重名才退回相对路径保证 id 唯一 */
    const seen = new Set();
    const files = list.map((r) => {
      let n = r.base;
      if (seen.has(n)) n = r.rel;
      seen.add(n);
      return { name: n, file: r.file };
    });
    e.target.value = '';
    if (!files.length) { Toast.show('这个文件夹里没有 txt / epub 文件', { icon: 'info' }); return; }
    S.dirName = (files[0].name.split('/')[0]) || '只读文件夹';
    try { await useFilesSource(files); } catch (err) { Toast.show('导入失败：' + (err.message || err.name), { icon: 'info' }); }
  });
  $('#file-import').addEventListener('change', (e) => { const f = e.target.files[0]; e.target.value = ''; if (f) importConfig(f); });
  $('#font-pick').addEventListener('change', (e) => { const files = [...e.target.files]; e.target.value = ''; importFontFiles(files); });
  $('#bg-pick').addEventListener('change', (e) => { const f = e.target.files && e.target.files[0]; e.target.value = ''; importBgImage(f); });
  $('#file-pick-files').addEventListener('change', async (e) => {
    const files = [...e.target.files].filter((f) => /\.(txt|text|md|epub)$/i.test(f.name)).map((f) => ({ name: f.name, file: f }));
    e.target.value = '';
    if (!files.length) { Toast.show('没有选到 txt / epub 文件', { icon: 'info' }); return; }
    try { await useFilesSource(files); } catch (err) { Toast.show('导入失败：' + (err.message || err.name), { icon: 'info' }); }
  });
}

/* 页签、统计块筛选、视图切换，以及「滚下去把统计块收起来」 */
function shelfTabsAndScroll() {
  const sh0 = S.cfg.shelf;
  $('#mode-tabs').innerHTML = `<span class="t-tabs-pill" aria-hidden="true"></span>` + MODES.map(([k, n]) => `<button class="t-tab" role="tab" data-val="${k}" aria-selected="${k === (sh0.mode || 'book')}">${n}${k === 'fav' || k === 'bookmark' ? '<span class="cnt"></span>' : ''}</button>`).join('');
  modeTabs = initTabs($('#mode-tabs'), (v) => { S.cfg.shelf.mode = v; S.cwd = ''; S.colId = null; S.tag = null; S.pageKey = ''; Store.saveNow(); renderShelf(); });
  // 筛选改成点统计块：本藏书=全部，在读/未读/读完/收藏各一格
  $('#stats').addEventListener('click', (e) => {
    const el = e.target.closest('.stat[data-filter]'); if (!el) return;
    S.cfg.shelf.filter = el.dataset.filter; Store.saveNow(); renderShelf();
  });
  $('#stats').addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    const el = e.target.closest('.stat[data-filter]'); if (!el) return;
    e.preventDefault(); el.click();
  });
  viewTabs = initTabs($('#view-tabs'), (v) => { S.cfg.shelf.view = v; Store.saveNow(); renderShelf(); });
  viewTabs.set(S.cfg.shelf.view, false, false);
  systemDark.addEventListener('change', () => { if (S.cfg.shelf.theme === 'auto') applyShelfTheme(); });
  window.addEventListener('resize', () => { viewTabs && viewTabs.snap(); });
  // 统计块随滚动收放：向下翻收起，向上翻恢复
  $('#content').addEventListener('scroll', () => {
    const el = $('#content'), y = el.scrollTop, d = y - statLastTop;
    statLastTop = y;
    if (y <= 6) { setStatTucked(false); return; }
    if (performance.now() < statLockUntil) return;
    if (Math.abs(d) < 14) return;
    // 收起会把可视区加高：要是加高之后就没得滚了，等于把用户顶回顶部，宁可不收
    if (d > 0) { const row = $('#statrow'); if (row && el.scrollHeight - el.clientHeight <= row.offsetHeight + 8) return; }
    setStatTucked(d > 0);
  }, { passive: true });
}

/* 拖文件进来 + 一个 / 键快捷聚焦搜索 */
function shelfDropAndHotkey() {
  // 拖放
  const drop = $('#drop'); let depth = 0;
  const hasFiles = (e) => [...(e.dataTransfer?.types || [])].includes('Files');
  window.addEventListener('dragenter', (e) => { if (!hasFiles(e)) return; e.preventDefault(); depth++; drop.classList.add('is-over'); });
  window.addEventListener('dragover', (e) => { if (hasFiles(e)) e.preventDefault(); });
  window.addEventListener('dragleave', (e) => { if (!hasFiles(e)) return; if (--depth <= 0) { depth = 0; drop.classList.remove('is-over'); } });
  window.addEventListener('drop', (e) => { if (!hasFiles(e)) return; e.preventDefault(); depth = 0; drop.classList.remove('is-over'); handleDrop(e.dataTransfer); });
  window.addEventListener('keydown', (e) => { if (e.key === '/' && !Reader.isOpen && document.activeElement.tagName !== 'INPUT' && document.activeElement.tagName !== 'TEXTAREA') { e.preventDefault(); $('#search-input').focus(); } });
}

function bindShelf() {
  const wrap = $('#wrap');
  const LP = shelfLongPress(wrap);      // 长按 = 进多选；LP 也给点击与右键用
  shelfClick(wrap, LP);
  shelfKeys(wrap);
  shelfContextMenus(wrap, LP);
  shelfTilt(wrap);
  shelfScopePicker();
  shelfSearchAndToolbar();
  shelfFilePickers();
  shelfTabsAndScroll();
  shelfDropAndHotkey();
}

