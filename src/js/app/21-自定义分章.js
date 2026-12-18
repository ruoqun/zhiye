/* ---------- 自定义分章（TXT） ----------
   章节边界只决定「从哪切到哪」，正文一个字都不动，所以绝对偏移是恒定的：
   书签 / 书摘 / 高亮 / 阅读位置都能按绝对偏移搬到新章节里，不会漂。 */
const TOC_PRESETS = [
  { name: '中文网文', pat: '^[ \\t\\u3000]{0,4}第[0-9零一二三四五六七八九十百千万两〇○]{1,9}[章回节][^\\n]{0,30}$' },
  { name: '卷 + 章', pat: '^[ \\t\\u3000]{0,4}第[0-9零一二三四五六七八九十百千万两〇○]{1,9}(?:[卷部篇]|章|回)[^\\n]{0,30}$' },
  { name: '日轻', pat: '^[ \\t\\u3000]{0,4}(?:第[0-9０-９一二三四五六七八九十百]{1,9}[話话章]|Chapter[ \\t]+\\d+|プロローグ|エピローグ)[^\\n]{0,40}$' },
  { name: '数字编号', pat: '^[ \\t\\u3000]{0,4}[0-9０-９]{1,4}[.、．)）][^\\n]{1,40}$' },
];
/* 只用前 300 KB 试跑：几 MB 的 txt 全量跑一遍会卡住输入，预览必须快 */
async function tocProbe(book, pat) {
  let re = null;
  try { re = new RegExp(pat, 'gm'); } catch (e) { return { ok: false, err: (e && e.message) || '正则写错了' }; }
  const f = await Lib.getFile(book);
  const slice = f.slice(0, 300 * 1024);
  let text = '';
  try { ({ text } = await Lib.decode(slice)); } catch (e) { return { ok: false, err: '这段文本读不出来' }; }
  const t0 = performance.now(); const rows = []; let total = 0, ln = 1, seen = 0;
  while (true) {
    const m = re.exec(text); if (!m) break;
    const t = m[0].trim();
    if (t.length && t.length <= 48) {
      total++;
      if (rows.length < 20) {
        ln += (text.slice(seen, m.index).match(/\n/g) || []).length;   // 行号单独算，别和位移混在一起
        rows.push({ title: t, line: ln });
        seen = m.index;
      }
    }
    if (m.index === re.lastIndex) re.lastIndex++;
  }
  const ms = Math.round(performance.now() - t0);
  return { ok: true, total, rows, ms, bytes: slice.size, truncated: f.size > slice.size };
}
async function applyTocRule(book, pat) {
  const cfg = bookCfg(book.id);
  let d0 = null;
  try { d0 = await Lib.getContent(book); } catch (e) { Toast.show('读不到原文件，先确认这本书还在', { icon: 'info' }); return null; }
  const oldChs = d0.chapters;
  /* 正在读这本书的话，先记住「眼前这一段」的绝对位置。进度里的 c/o 只在上次翻页时写过，
     用可见段落当锚点更贴实际，改完分章能停在原地继续读。 */
  let anchor = null;
  if (typeof Reader !== 'undefined' && Reader.isOpen && Reader.book && Reader.book.id === book.id && Reader.paras && Reader.paras.length) {
    /* 用 Reader.offset，不用 getBoundingClientRect：弹窗盖上来的时候版面被挪过，
       量出来的段落位置全是视口外，反而会把落点算回开头。offset 是翻页时记的，一直是准的。 */
    anchor = (oldChs[Reader.ci] ? oldChs[Reader.ci].start : 0) + (Reader.offset || 0);
  }
  cfg.toc = pat ? { pat } : null;
  Lib.cache.delete(book.id);                       // 只换切分，正文本身没变，重读一次文件最省心
  let d1 = null;
  try { d1 = await Lib.getContent(book); } catch (e) { Toast.show('重新分章失败，已保留原样', { icon: 'info' }); cfg.toc = null; Lib.cache.delete(book.id); return null; }
  const chs = d1.chapters;
  const locate = (a) => {
    let lo = 0, hi = chs.length - 1, at = 0;
    while (lo <= hi) { const mid = (lo + hi) >> 1; if (chs[mid].start <= a) { at = mid; lo = mid + 1; } else hi = mid - 1; }
    const ch = chs[at]; return { c: at, o: clamp(a - ch.start, 0, Math.max(0, ch.end - ch.start)), ch };
  };
  let moved = 0;
  const move = (arr) => {
    for (const m of (arr || [])) {
      const a = (oldChs[m.c] ? oldChs[m.c].start : 0) + (m.o || 0);
      const p = locate(a);
      if (p.c !== m.c || p.o !== m.o) moved++;
      m.c = p.c; m.o = p.o;
      if (m.len) m.len = Math.max(1, Math.min(m.len, p.ch.end - p.ch.start - m.o));   // 高亮被新边界截断时收一下
    }
  };
  move(cfg.bookmarks); move(cfg.excerpts); move(cfg.hls);
  if (cfg.progress) {
    const a = (oldChs[cfg.progress.c] ? oldChs[cfg.progress.c].start : 0) + (cfg.progress.o || 0);
    const p = locate(a);
    cfg.progress.c = p.c; cfg.progress.o = p.o; cfg.progress.title = p.ch.title;
  }
  if (cfg.meta) cfg.meta.chapters = chs.length;
  Store.schedule();
  /* 跳转交给调用方：必须等弹窗关掉、版面恢复之后再 loadChapter，
     否则 layout 量到的是被弹窗改过的尺寸，页数会算错、落点会掉回第一页。 */
  const go = (typeof Reader !== 'undefined' && Reader.isOpen && Reader.book && Reader.book.id === book.id)
    ? (anchor != null ? locate(anchor)
      : locate((oldChs[(cfg.progress || {}).c] ? oldChs[cfg.progress.c].start : 0) + ((cfg.progress || {}).o || 0)))
    : null;
  renderShelf();
  return { before: oldChs.length, after: chs.length, moved, go: go ? { c: go.c, o: go.o } : null };
}
function openTocRule(book) {
  const cfg = bookCfg(book.id);
  const cur = (cfg.toc && cfg.toc.pat) || '';
  const paint = (note) => {
    Modal.show({
      title: '分章规则 · ' + dispTitle(book.title),
      small: true,
      rd: (typeof Reader !== 'undefined' && Reader.isOpen) ? $('#reader').dataset.theme : null,
      body: `<div class="panel-tip" style="padding:0;border:0;margin:0 0 12px;line-height:1.7">只改章节怎么切，正文一个字都不动。书签、书摘、高亮和读到哪儿，都会按绝对位置搬到新的章节里，不会漂。</div>
        <div class="set-row"><label>正则</label><input class="field" id="toc-pat" spellcheck="false" autocomplete="off" placeholder="留空 = 用内置规则（第X章 / Chapter N …）" value="${esc(cur)}"></div>
        <div class="toc-presets">${TOC_PRESETS.map((p, i) => `<button class="btn btn--sm" data-pre="${i}">${esc(p.name)}</button>`).join('')}</div>
        <div class="rule-note">按行匹配，已自动带 <code>gm</code> 标志；标题行不超过 48 字。一条都匹配不到时自动退回内置规则。</div>
        <div id="toc-prev" class="toc-prev"><div class="rule-empty" style="padding:12px">输入一条规则，点「预览」看看能切出哪些章。</div></div>`,
      foot: `<button class="btn btn--accent" data-apply>应用</button><button class="btn" data-pv>${ic('eye')} 预览</button><button class="btn btn--ghost" data-act="close">关闭</button>`,
    });
    const box = $('#toc-prev'), input = $('#toc-pat');
    let lastPat = null, busy = false;
    const show = async () => {
      const pat = input.value.trim();
      if (!pat) { lastPat = null; box.innerHTML = `<div class="rule-empty" style="padding:12px">留空就是用内置规则（第X章 / Chapter N …）。</div>`; return; }
      if (busy) return;
      if (pat === lastPat) return;                  // 同一份规则已经跑过，别再来一遍
      box.innerHTML = `<div class="rule-empty" style="padding:12px">正在读前面几页…</div>`;
      lastPat = pat; busy = true;
      let r;
      try { r = await tocProbe(book, pat); } catch (e) { r = { ok: false, err: '读文件失败' }; }
      busy = false;
      if (!r.ok) { box.innerHTML = `<div class="rule-empty" style="padding:12px">${esc(r.err)}</div>`; return; }
      if (!r.total) { box.innerHTML = `<div class="rule-empty" style="padding:12px">前 300 KB 里一条都没匹配到，这样应用后会退回内置规则。</div>`; return; }
      box.innerHTML = `<div class="tp-row" style="color:var(--muted);font-size:12px"><span class="tp-n"></span><span class="tp-t">前 300 KB 匹配到 ${r.total} 条${r.truncated ? '（只看到了一部分）' : ''} · 用时 ${r.ms}ms</span></div>`
        + r.rows.map((x, i) => `<div class="tp-row"><span class="tp-n">${i + 1}</span><span class="tp-t">${esc(x.title)}</span><span class="tp-l">第 ${x.line} 行</span></div>`).join('');
      if (r.ms > 80) box.insertAdjacentHTML('afterbegin', `<div class="tp-row" style="color:oklch(0.55 0.16 60);font-size:12px"><span class="tp-n"></span><span class="tp-t">规则有点慢（${r.ms}ms / 300 KB），全书可能要等几秒</span></div>`);
    };
    input.addEventListener('input', () => { clearTimeout(paint._t); lastPat = null; paint._t = setTimeout(show, 500); });
    $$('[data-pre]', $('#modal-body')).forEach((b) => (b.onclick = () => { input.value = TOC_PRESETS[+b.dataset.pre].pat; show(); }));
    $('[data-pv]', $('#modal-foot')).onclick = show;
    $('[data-act="close"]', $('#modal-foot')).onclick = () => Modal.close();
    $('[data-apply]', $('#modal-foot')).onclick = async () => {
      const t = $('#modal-title'); const old = t.textContent; t.textContent = '正在重新分章…';
      const r = await applyTocRule(book, input.value.trim());
      t.textContent = old;
      if (!r) return;
      const go = r.go;
      Modal.close();
      if (go) setTimeout(() => { try { Reader.loadChapter(go.c, go.o, { instant: true }); } catch (e) { /* 已经在阅读器外就跳过 */ } }, 220);
      Toast.show(`已重新分章：${r.before} → ${r.after} 章，${r.moved} 条标记换了位置`, { icon: 'toc' });
    };
  };
  (async () => {
    let isEpub = false;
    try { const d = await Lib.getContent(book); isEpub = !!d.epub; } catch (e) { isEpub = false; }
    if (isEpub) {
      Modal.show({
        title: '分章规则',
        small: true,
        rd: (typeof Reader !== 'undefined' && Reader.isOpen) ? $('#reader').dataset.theme : null,
        body: `<div class="rule-empty" style="padding:2px 0">这本书是 EPUB，章节来自书里自带的目录（nav / NCX），切法改不了。<br><br>自定义分章只对 txt 这类没有目录的纯文本有效。</div>`,
        foot: `<button class="btn btn--accent" data-act="close">知道了</button>`,
      });
      $('[data-act="close"]', $('#modal-foot')).onclick = () => Modal.close();
      return;
    }
    paint();
  })();
}
function bookmarkEntries() {
  const q = S.query.trim().toLowerCase();
  const out = [];
  for (const b of S.books.values()) {
    if (b.broken || !stateOk(b)) continue;
    const c = S.cfg.books[b.id] || {}, bms = c.bookmarks || [];
    if (!bms.length) continue;
    const bookHay = (b.title + ' ' + ((c.meta && c.meta.author) || '')).toLowerCase();
    const bookHit = !q || bookHay.includes(q);
    for (const m of bms) {
      if (!bookHit && !((m.title || '') + ' ' + (m.excerpt || '')).toLowerCase().includes(q)) continue;
      out.push({ b, m });
    }
  }
  return out.sort((x, y) => (y.m.at || 0) - (x.m.at || 0));
}
function bookmarkViewHTML() {
  const list = bookmarkEntries();
  if (!list.length) {
    return S.query.trim()
      ? emptyHTML('书签里没有符合条件的内容', '搜的是书名、章节名和书签摘到的文字，换个词试试。')
      : emptyHTML('还没有书签', '阅读时点顶部的书签图标，或选中文字后选「书签」，就会收到这里。');
  }
  const totals = new Map();   // 每本书的书签总数（分页后组头仍显示全书数，而不是本页数）
  for (const e of list) totals.set(e.b.id, (totals.get(e.b.id) || 0) + 1);
  const groups = new Map();
  for (const e of pageSlice(list)) { const g = groups.get(e.b.id); if (g) g.items.push(e.m); else groups.set(e.b.id, { b: e.b, items: [e.m] }); }
  /* 以前是反过来做的：把标题自带的「第9章」删掉，只留后面的文字，前面再拼一个段号。
     结果书里真正的章号被抹掉、段号顶上来，"第 8 章 · 第5章"这类矛盾就是这么来的。
     现在标题原样留着，段号只在标题为空时才出面 */
  const chName = (m) => esc(chLabelOf(m.c, m.title));
  /* 左侧色块上的数字也是段号：标题自带章号时就不显示，免得同一行出现两个编号 */
  const chRib = (m) => (CH_NUM_RE.test(String(m.title || '').trim()) ? '' : String(m.c + 1));
  const html = [...groups.values()].map(({ b, items }) => {
    const cIdx = hashIdx(b.title, 8);
    const bms = (S.cfg.books[b.id] || {}).bookmarks || [];
    const rows = items.map((m, i) => {
      const ix = bms.indexOf(m);
      return `<div class="bmk" data-bmk="${esc(b.id)}" data-c="${m.c}" data-o="${m.o}" data-ix="${ix}" role="button" tabindex="0" style="--i:${Math.min(i, 12)}" aria-label="${esc(dispTitle(b.title))} ${chName(m)}">
        <div class="bmk-rib" aria-hidden="true" style="--c:var(--c${cIdx})">${chRib(m)}</div>
        <div class="bmk-main"><div class="bmk-h"><span class="bmk-ch">${chName(m)}</span><span class="bmk-at">${fmt.rel(m.at)}</span><button class="bmk-del" aria-label="删除这条书签">${ic('x')}</button></div><div class="bmk-t">${esc(m.excerpt || m.title || '（这处没有摘到文字）')}</div></div>
      </div>`;
    }).join('');
    const bt = dispTitle(b.title);
    return `<div class="bmk-group"><div class="bmk-book"><div class="bmk-book-cover" aria-hidden="true" style="--c:var(--c${cIdx})">${esc(bt[0] || '书')}</div><div class="bmk-book-title" title="${esc(bt)}">${esc(bt)}</div><div class="bmk-book-n">${totals.get(b.id)} 个书签</div></div>${rows}</div>`;
  }).join('');
  return `<div class="bmk-list">${html}</div>` + pagerHTML(list.length);
}
function resumeHTML(b) {
  const c = S.cfg.books[b.id] || {}, pct = bookPct(b);
  const chName = c.progress && c.meta && c.meta.chapters ? esc(chLabelOf(c.progress.c, c.progress.title, c.progress.partNo)) : (c.lastChapterTitle ? esc(c.lastChapterTitle) : '从头开始');
  return `<div class="resume" data-id="${esc(b.id)}" role="button" tabindex="0">
    <div class="book-cover t-tilt" style="aspect-ratio:3/4;width:72px;margin:0;flex:none"><div class="t-tilt-card">${coverHTML(b)}<div class="t-tilt-glare"></div></div></div>
    <div class="resume-info"><div class="resume-eyebrow">${ic('bookmark', 'ic--s')} 上次读到</div><h2 class="resume-title">${esc(dispTitle(b.title))}</h2><div class="resume-ch">${chName}</div>
      <div class="resume-progress"><div class="bar"><i style="width:${(pct * 100).toFixed(1)}%"></i></div><span>${(pct * 100).toFixed(1)}%</span></div></div>
    <div class="resume-act"><button class="btn btn--ink resume-go">${ic('book')} 继续阅读</button><span class="resume-time">${fmt.rel(c.lastRead)}${c.readTime ? ' · 已读 ' + fmt.dur(c.readTime) : ''}</span></div>
    <div class="resume-ghost" aria-hidden="true">${esc((dispTitle(b.title)[0]) || '续')}</div>
  </div>`;
}
/* 统计块要两份书单，口径不同：
   · 默认（不传参）：视图范围的全量 —— 来源 / 文件夹 / 合集 / 页签 / 搜索，但不叠状态筛选。
     那四格（本藏书 / 在读 / 未读 / 读完）是给筛选当入口用的，自己被筛掉就没入口了。
   · { withState: true }：再叠一层状态筛选 —— 字数与阅读时长跟这一份走，
     点了「本读完」之后，上面写的就是「这些读完的书一共多少字、读了多久」。
   合集详情里的列表仍按状态筛（那是列表），这里取合集命中的全部书。 */
function statsBooks(opts) {
  const withState = !!(opts && opts.withState);
  const mode = S.cfg.shelf.mode || 'book';
  const all = filteredBooks(withState ? undefined : { noState: true });
  if (mode === 'folder') { const cwd = S.cwd || ''; return all.filter((b) => relOf(b).startsWith(cwd)); }
  if (mode === 'collection' && S.colId) {
    const c = (S.cfg.collections || []).find((x) => x.id === S.colId);
    if (!c) return [];
    const r = colResult(c); if (!r.sig) return [];
    return [...S.books.values()].filter((b) => r.ids.has(b.id) && (!withState || stateOk(b)));
  }
  if (mode === 'tag') return S.tag ? all.filter((b) => bookTags(b.id).includes(S.tag)) : all.filter((b) => bookTags(b.id).length);
  if (mode === 'fav') return all.filter((b) => (S.cfg.books[b.id] || {}).favorite);
  if (mode === 'bookmark') return all.filter((b) => ((S.cfg.books[b.id] || {}).bookmarks || []).length);
  return all;
}
/* list 管四格（全量），scope 管字数与时长（可能已经筛过） */
function statsData(list, scope) {
  const shown = scope || list;
  const sum = (arr) => {
    let words = 0, known = 0, time = 0;
    for (const b of arr) {
      const c = S.cfg.books[b.id] || {};
      time += c.readTime || 0;
      if (c.meta && c.meta.length) { words += c.meta.length; known++; }
    }
    return { words, known, time };
  };
  let done = 0, reading = 0, unread = 0;
  for (const b of list) { const st = bookState(b); if (st === 'done') done++; else if (st === 'reading') reading++; else unread++; }
  const { words, time } = sum(shown);
  const full = sum(list);   // 只用来决定「字数」这一格出不出现：筛到空的时候格子不该整块消失
  const num = (v) => fmt.num(Math.round(v));
  const out = [{ key: 'books', v: list.length, unit: '本藏书', filter: 'all', title: '看全部藏书', render: num }];
  if (full.known) {
    const wan = words >= 1e4;
    out.push({ key: 'words', v: words, unit: wan ? '万字' : '字', filter: null, render: (v) => (wan ? (v / 1e4).toFixed(1) : fmt.num(Math.round(v))) });
  }
  // 阅读时长常驻：没读过也显示 0 分钟，跟其他格子一样稳定占位
  const useH = time >= 3600;
  out.push({ key: 'time', v: useH ? time / 3600 : Math.round(time / 60), unit: useH ? '小时阅读' : '分钟阅读', filter: null, render: (v) => (useH ? v.toFixed(1) : fmt.num(Math.round(v))) });
  out.push({ key: 'reading', v: reading, unit: '本在读', filter: 'reading', title: '只看在读', render: num });
  out.push({ key: 'unread', v: unread, unit: '本未读', filter: 'unread', title: '只看未读', render: num });
  out.push({ key: 'done', v: done, unit: '本读完', filter: 'done', title: '只看读完', render: num });
  return out;
}
const statSeen = new Map();
function animateNum(el, from, to, render) {
  const dur = reduceMotion.matches ? 0 : 900;
  if (el._raf) cancelAnimationFrame(el._raf);
  const t0 = performance.now();
  const ease = (t) => 1 - Math.pow(1 - t, 3);
  if (dur) { el.style.transform = 'translateY(-0.44em)'; el.style.opacity = '.5'; }
  const step = (now) => {
    const p = dur ? Math.min(1, (now - t0) / dur) : 1;
    const e = ease(p); const v = from + (to - from) * e;
    el.textContent = render(v);
    el.style.transform = dur ? `translateY(${(-0.44 * (1 - e)).toFixed(3)}em)` : '';
    el.style.opacity = dur ? (0.5 + 0.5 * e).toFixed(3) : '';
    if (p < 1) el._raf = requestAnimationFrame(step);
    else { el._raf = 0; el.textContent = render(to); el.style.transform = ''; el.style.opacity = ''; }
  };
  el._raf = requestAnimationFrame(step);
}
/* 差分渲染：结构不变就只让变动的数字滚一次 */
function renderStats() {
  const host = $('#stats'); const row = $('#statrow'); if (!host || !row) return;
  const data = S.books.size ? statsData(statsBooks(), statsBooks({ withState: true })) : [];
  row.hidden = !data.length;
  if (!data.length) { host.innerHTML = ''; host.dataset.sig = ''; statSeen.clear(); return; }
  const sig = data.map((d) => d.key + ':' + d.unit).join('|');
  if (host.dataset.sig !== sig) {
    host.dataset.sig = sig; statSeen.clear();
    host.innerHTML = data.map((d) => `<div class="stat${d.filter ? ' stat--filter' : ''}" data-k="${d.key}"${d.filter ? ` data-filter="${d.filter}" role="button" tabindex="0" title="${d.title || ''}"` : ''}><span class="stat-v"><span class="stat-num">${d.render(d.v)}</span></span><span class="stat-k">${d.unit}</span></div>`).join('');
    // 先按终值量一次宽度并锁定，再从 0 起滚——否则位数从 1 变到 5 会让整行左右跳
    for (const d of data) {
      const el = $(`.stat[data-k="${d.key}"] .stat-num`, host); if (!el) continue;
      el.parentElement.style.minWidth = Math.ceil(el.getBoundingClientRect().width) + 'px';
      el.textContent = d.render(0);
    }
  }
  // 当前筛选落在哪个格子上
  const cur = S.cfg.shelf.filter;
  host.querySelectorAll('.stat--filter').forEach((el) => {
    const on = el.dataset.filter === cur;
    el.classList.toggle('is-on', on);
    el.setAttribute('aria-pressed', on ? 'true' : 'false');
  });
  for (const d of data) {
    const el = $(`.stat[data-k="${d.key}"] .stat-num`, host); if (!el) continue;
    // 索引过程中只安静地刷新数字，等全部索引完再统一滚一次
    if (S.indexing) { el.textContent = d.render(d.v); statSeen.set(d.key, d.v); continue; }
    const prev = statSeen.get(d.key);
    const same = prev !== undefined && Math.abs(prev - d.v) < (Math.abs(d.v) >= 100 ? 0.5 : 1e-6);
    if (same) { el.textContent = d.render(d.v); continue; }
    statSeen.set(d.key, d.v);
    // 首次出现：从 0 滚上来；后续变化：从上一个值滚到新值
    const from = prev === undefined ? 0 : prev;
    animateNum(el, from, d.v, d.render);
  }
}
function heroHTML() {
  return `<div class="hero"><div class="hero-inner">
    <div class="hero-books" aria-hidden="true"><div class="hero-book">湖</div><div class="hero-book">纸</div><div class="hero-book">书</div></div>
    <div class="t-stagger" id="hero-text">
      <h1 class="t-stagger-line t-stagger-line--1">把散落的小说，<br>收进一间安静的书房</h1>
      <p class="t-stagger-line t-stagger-line--2">${NEEDS_FILES
        ? `选中的 txt / epub 会自动分章，点开就能读。可以分几次导入，书会并到同一张书架上；进度、书签和排版设置保存在这台设备的浏览器里，换设备可以从设置里导出带走。`
        : `选择存放小说的文件夹，${esc(identName())}会扫描其中的全部 txt 与 epub 并自动分章。想在别处加书，再点一次「添加文件夹」即可，多个文件夹的书会并到同一张书架上。`}</p>
      <div class="hero-actions t-stagger-line t-stagger-line--3"><button class="btn btn--accent" data-act="${NEEDS_FILES ? 'pick-files' : 'pick'}">${ic(NEEDS_FILES ? 'upload' : 'folder')} ${NEEDS_FILES ? '选择 txt 文件' : '选择小说文件夹'}</button>${NEEDS_FILES ? '' : `<button class="btn" data-act="pick-files">${ic('upload')} 导入 txt / epub 文件</button>`}</div>
      <p class="hero-note t-stagger-line t-stagger-line--4">${NEEDS_FILES
        ? `支持一次多选，也可以直接选整个文件夹。<span class="note-b">文件只在本机读取，不会上传。</span>`
        : `推荐使用 Chrome / Edge。文件夹默认只读打开，进度暂存在浏览器里；<span class="note-b">想让进度跟着书库走，在设置的来源行点「允许写入」，就会读写<span style="white-space:nowrap">「${DATA_DIR}/${CONFIG_NAME}」</span>。</span>`}</p>
    </div>
    <div class="hero-steps"><div class="hero-step">${ic('folder')} ${NEEDS_FILES ? '选择文件' : '选择文件夹'}</div><div class="hero-step">${ic('toc')} 自动扫描分章</div><div class="hero-step">${ic('book')} 点击即读</div></div>
  </div></div>`;
}
function emptyHTML(h, p, acts = '') { return `<div class="empty">${ic('book')}<h3>${esc(h)}</h3><p>${esc(p)}</p>${acts ? `<div class="empty-acts">${acts}</div>` : ''}</div>`; }
const skeletonHTML = `<div class="scan-line"><svg class="ic" aria-hidden="true"><use href="#i-refresh"/></svg><span class="t-shimmer" data-text="正在翻找书页…">正在翻找书页…</span></div><div class="skel-grid">${Array.from({ length: 12 }, () => '<div><div class="skel-cover skel-pulse"></div><div class="skel-line skel-pulse"></div><div class="skel-line w60 skel-pulse"></div><div class="skel-line w40 skel-pulse"></div></div>').join('')}</div>`;
/* 书架模式：单本（平铺）/ 文件夹（按目录归堆）/ 合集（按条件归集）/ 收藏 / 书签 */
