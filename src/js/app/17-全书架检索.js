/* ===================== 全书架检索 =====================
   F.seq 故意没并进 Task：它同时是「代际号」和「有没有搜索在进行」的标志
   （书架空态要靠它决定要不要 reset），合并会把这两个语义搅在一起。
   链内自洽、不跨模块，留着比改更稳。 */
const FS_MIN = 2, FS_MAX_BYTES = 12 * 1024 * 1024, FS_MAX_HITS = 4000, FS_MAX_ITEMS = 12;
let fsDebounce = 0, fsPaintTimer = 0;

function fsReset(q) {
  const F = S.fs;
  F.seq++; F.q = (q || '').trim(); F.status = 'idle'; F.running = false;
  F.done = 0; F.total = 0; F.hits = 0; F.skipped = 0; F.skips = [];
  F.books = new Map(); F.expanded = new Set();
  clearTimeout(fsDebounce); clearTimeout(fsPaintTimer); fsPaintTimer = 0;
  fsRender();
}
function fsQueue() {
  /* 选了「书名 / 作者」就别去翻正文。注意复位参数要给空串而不是 S.query：
     fsReset 会把 q 写进 F.q，而面板的渲染条件是「F.q 够长」，给了 S.query 就会出现
     一个空转的「全书架检索 · 正在检索…」挂在那儿，什么也不会发生 */
  const useText = scopeHasText();
  fsReset(useText ? S.query : '');
  if (!useText || S.fs.q.length < FS_MIN || !S.books.size) return;
  fsDebounce = setTimeout(() => fsRun(S.fs.q), 260);
}
function fsCanRun(q) { return q.trim().length >= FS_MIN; }

/* 在整本书里找关键词：记录总数，再均匀抽 12 条上下文 */
function fsScanBook(book, d, q) {
  const text = d.text, chs = d.chapters;
  const collect = (hay, needle) => {
    const pos = []; let i = hay.indexOf(needle);
    while (i >= 0 && pos.length < FS_MAX_HITS) { pos.push(i); i = hay.indexOf(needle, i + needle.length); }
    return pos;
  };
  /* 先按原样找一遍。中文检索占绝大多数，这一步省掉一次整本的 toLowerCase——
     3.5 MB 的书就是省一个 3.5 MB 的临时字符串，一百本书来回搜时峰值差别很大。
     原样找不到、且关键词里有拉丁字母时才折叠大小写再试；
     折叠后长度若变了（个别语言会，如 'İ'），位置就不再对应原文，那宁可放弃折叠也不给错偏移。 */
  let pos = collect(text, q);
  if (!pos.length && /[A-Za-z]/.test(q)) {
    const lt = text.toLowerCase(), lq = q.toLowerCase();
    if (lt.length === text.length) pos = collect(lt, lq);
  }
  const items = [];
  const n = Math.min(FS_MAX_ITEMS, pos.length);
  for (let k = 0; k < n; k++) {
    const p = pos[Math.floor(k * pos.length / n)];
    let ci = 0, lo = 0, hi = chs.length - 1;
    while (lo <= hi) { const m = (lo + hi) >> 1; if (chs[m].start <= p) { ci = m; lo = m + 1; } else hi = m - 1; }
    const ch = chs[ci];
    items.push({
      ci, off: Math.max(0, p - ch.start), chtitle: ch.title,
      pre: text.slice(Math.max(ch.start, p - 34), p).replace(/\s+/g, ' '),
      hit: text.slice(p, p + q.length),
      post: text.slice(p + q.length, Math.min(ch.end, p + q.length + 34)).replace(/\s+/g, ' '),
    });
  }
  return { id: book.id, title: book.title, count: pos.length, items, capped: pos.length >= FS_MAX_HITS };
}
async function fsRun(q) {
  q = (q || '').trim();
  if (!fsCanRun(q) || !S.books.size) return;
  const F = S.fs; const seq = ++F.seq;
  F.q = q; F.status = 'running'; F.running = true; F.done = 0; F.hits = 0; F.skipped = 0;
  F.books = new Map(); F.expanded = new Set();
  const all = [...S.books.values()];
  F.total = all.length;
  fsPaintNow();
  for (let i = 0; i < all.length; i++) {
    if (seq !== F.seq) return;
    const b = all[i];
    try {
      if (b.broken) F.skips.push({ title: b.title, why: '读不了' });
      else if (b.size > FS_MAX_BYTES) F.skips.push({ title: b.title, why: '超过 ' + Math.round(FS_MAX_BYTES / 1048576) + ' MB' });
      else {
        /* 走纯文本缓存：同一本书第二次检索不再解压、不再解析 DOM。
           实测 8 本 EPUB（含一本 3.5 MB / 425 节）第二次检索由 6.0 秒降到 0.3 秒上下 */
        const d = await Lib.bookText(b);
        if (seq !== F.seq) return;
        const r = fsScanBook(b, d, q);
        if (r.count) { F.books.set(b.id, r); F.hits += r.count; }
      }
    } catch (e) {
      if (e && e.name === 'AbortError') return;
      F.skips.push({ title: b.title, why: (e && e.message ? String(e.message) : '解析失败').slice(0, 40) });
    }
    F.skipped = F.skips.length;
    F.done = i + 1;
    if (F.books.size || i % 6 === 0) fsPaint(120);
    await new Promise((r) => setTimeout(r, 0));
  }
  if (seq !== F.seq) return;
  F.status = 'done'; F.running = false; fsPaintNow();
}
function fsPaint(delay) {
  if (fsPaintTimer) return;
  fsPaintTimer = setTimeout(() => { fsPaintTimer = 0; fsRender(); }, delay || 0);
}
function fsPaintNow() { clearTimeout(fsPaintTimer); fsPaintTimer = 0; fsRender(); }

function fsHTML(after) { return S.fs.q.length >= FS_MIN ? `<div class="fs${after ? ' fs--after' : ''}" id="fs-panel">${fsInner()}</div>` : ''; }
function fsInner() {
  const F = S.fs, q = F.q;
  if (!q || q.length < FS_MIN) return '';
  const books = [...F.books.values()].sort((a, b) => b.count - a.count);
  const capped = books.some((b) => b.capped);
  const head = `<div class="fs-head">
      <span class="fs-eyebrow">${ic('search')} 全书架检索</span>
      <b class="fs-count">${fmt.num(F.hits)}${capped ? '+' : ''}</b>
      <span class="fs-unit">处命中 · ${books.length} 本${F.skips.length ? ` · 跳过 ${F.skips.length} 本` : ''}</span>
      ${F.skips.length ? `<span class="fs-skip" title="${esc(F.skips.map((s) => `《${s.title}》${s.why}`).join('；'))}">${esc(F.skips.map((s) => s.why).slice(0, 2).join('、'))}${F.skips.length > 2 ? '…' : ''}</span>` : ''}
      ${F.running ? `<span class="fs-prog"><span class="t-shimmer" data-text="检索中 ${F.done}/${F.total}">检索中 ${F.done}/${F.total}</span></span>` : ''}
      <span class="fs-spacer"></span>
      <button class="btn btn--sm btn--ghost" data-fs-close>${ic('x')} 清除</button>
    </div>`;
  let body;
  if (!books.length) {
    const lq = q.toLowerCase();
    const nameHit = [...S.books.values()].some((b) => (b.title + ' ' + b.name + ' ' + (((S.cfg.books[b.id] || {}).meta || {}).author || '')).toLowerCase().includes(lq));
    body = `<div class="fs-none">${F.status === 'running' || F.status === 'idle'
      ? `<span class="t-shimmer" data-text="正在检索…">正在检索…</span>`
      : `${ic('search')}全文里没有「${esc(q)}」${nameHit ? '<span style="color:var(--muted)">，上方是按书名 / 作者匹配的书</span>' : ''}`}</div>`;
  } else {
    body = `<div class="fs-list">${books.map((bk) => fsBookInner(bk)).join('')}</div><div class="fs-foot">点任意一条直接跳到原文，关键词会留在正文里高亮</div>`;
  }
  return head + body;
}
function fsBookInner(bk) {
  const open = S.fs.expanded.has(bk.id);
  const items = open ? bk.items : bk.items.slice(0, 3);
  return `<div class="fs-book">
      <div class="fs-bh"><span class="fs-bt">${esc(bk.title)}</span><span class="fs-bc">${fmt.num(bk.count)}${bk.capped ? '+' : ''} 处</span>
        ${bk.items.length > 3 ? `<button class="fs-more" data-fs-exp="${esc(bk.id)}">${open ? '收起' : `展开 ${bk.items.length} 条`}</button>` : ''}</div>
      <ul class="fs-hits">${items.map((it, i) => `<li><button data-fs-hit="${esc(bk.id)}" data-ci="${it.ci}" data-off="${it.off}"><span class="fs-ch">${esc(chLabelOf(it.ci, it.chtitle, it.partNo))}</span><span class="fs-ctx">…${esc(it.pre)}<mark>${esc(it.hit)}</mark>${esc(it.post)}…</span></button></li>`).join('')}</ul>
    </div>`;
}
function fsRender() { const host = $('#fs-panel'); if (host) host.innerHTML = fsInner(); }
async function fsGoto(id, ci, off) {
  const b = S.books.get(id); if (!b) return;
  const len = (S.fs.q || '').length;
  await Reader.open(b, { c: ci, o: off });
  if (len) Reader.flashHit(off, len);
}
function clearShelfQuery() {
  S.query = '';
  const inp = $('#search-input'); if (inp) inp.value = '';
  $('#search')?.classList.remove('has-value');
  fsReset(''); renderShelf();
  if (inp) inp.focus();
}

