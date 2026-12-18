/* ---------- 分页：一页装不下才翻页 ---------- */
function perPageOf() {
  const n = parseInt(S.cfg.shelf.perPage, 10);
  return Math.min(2000, Math.max(10, Number.isFinite(n) && n > 0 ? n : 200));
}
function pageSlice(list) {
  const per = perPageOf();
  const pages = Math.max(1, Math.ceil(list.length / per));
  S.page = Math.min(Math.max(1, S.page || 1), pages);
  return list.slice((S.page - 1) * per, S.page * per);
}
function pagerHTML(total) {
  const per = perPageOf(); if (total <= per) return '';
  const pages = Math.ceil(total / per), cur = Math.min(Math.max(1, S.page || 1), pages);
  const btn = (p, label, icon, dis) => `<button class="pg-btn" data-act="page" data-p="${p}"${dis ? ' disabled' : ''}>${ic(icon)}<span>${label}</span></button>`;
  return `<div class="pager">${btn(cur - 1, '上一页', 'arrow-left', cur <= 1)}<span class="pg-info"><b>${cur}</b> / ${pages}<span class="pg-sub">· 共 ${fmt.num(total)} 项</span></span>${btn(cur + 1, '下一页', 'arrow-right', cur >= pages)}</div>`;
}
function gotoPage(p) {
  S.page = p; renderShelf();
  const c = $('#content'); if (c) c.scrollTo({ top: 0, behavior: reduceMotion.matches ? 'auto' : 'smooth' });
}
/* 书是什么格式：id 就是相对路径（或 file:文件名），看扩展名即可，不必解包 */
function bookFmt(b) {
  const n = String((b && (b.name || b.id)) || '');
  return /\.epub$/i.test(n) ? 'EPUB' : 'TXT';
}
function bookMetaText(b) {
  const c = S.cfg.books[b.id] || {}, m = c.meta;
  if (b.broken) return '原始文件已丢失';
  /* 这个数字是 chapters.length，也就是「按标题切出来的节数」——一本 281 章的书会切出 425 节。
     叫「章」会和书里真正的「第5章」打架，所以这里说「节」 */
  if (m && m.length) return `${fmt.num(m.chapters)} 节 · ${fmt.wan(m.length)}`;
  if (c.indexing) return `<span class="t-shimmer" data-text="正在索引…">正在索引…</span>`;
  return fmt.bytes(b.size);
}
function coverHTML(b, cls = '') {
  const st = bookState(b), pct = bookPct(b), c = S.cfg.books[b.id] || {};
  const tag = b.broken ? '<span class="cover-tag cover-tag--warn">待重导</span>' : st === 'done' ? '<span class="cover-tag cover-tag--done">读完</span>' : st === 'reading' ? `<span class="cover-tag">${Math.round(pct * 100)}%</span>` : '';
  const author = c.meta && c.meta.author ? esc(c.meta.author) : '';
  const t = dispTitle(b.title);
  return `<div class="cover ${cls}" style="--c:var(--c${hashIdx(b.title, 8)});--ang:${[150, 165, 180, 195][hashIdx(b.title + 'x', 4) - 1]}deg" aria-hidden="true"><span class="cover-ghost">${esc(t[0] || '书')}</span><span class="cover-title">${esc(t)}</span>${author ? `<span class="cover-author">${author}</span>` : ''}${tag}</div>`;
}
function cardHTML(b, i) {
  const pct = bookPct(b), c = S.cfg.books[b.id] || {};
  return `<article class="book${b.broken ? ' is-broken' : ''}" data-id="${esc(b.id)}" tabindex="0" role="button" aria-label="${esc(dispTitle(b.title))}" style="--i:${Math.min(i, 14)};animation:book-in var(--duration-very-slow) var(--ease-smooth-out) both;animation-delay:calc(var(--i, 0) * var(--duration-stagger))">
    <div class="book-cover t-tilt"><div class="t-tilt-card">${coverHTML(b)}<div class="t-tilt-glare"></div>
      <button class="book-fav t-like" data-liked="${!!c.favorite}" aria-label="收藏"><span class="t-like-icon"><svg class="ic t-like-heart" aria-hidden="true"><use href="#i-heart"/></svg></span><span class="t-like-particles"></span></button>
      <button class="book-more" aria-label="更多操作"><svg class="ic" aria-hidden="true"><use href="#i-more"/></svg></button>
    </div></div>
    <h3 class="book-title">${esc(dispTitle(b.title))}</h3>
    <div class="book-meta">${bookMetaText(b)}</div>
    <div class="book-bar" aria-hidden="true"><i style="width:${(pct * 100).toFixed(1)}%"></i></div>
    <div class="book-fmt"><span class="fmt-chip">${bookFmt(b)}</span></div>
  </article>`;
}
function rowHTML(b, i) {
  const pct = bookPct(b), st = bookState(b), c = S.cfg.books[b.id] || {};
  return `<div class="row${b.broken ? ' is-broken' : ''}" data-id="${esc(b.id)}" tabindex="0" role="button" style="--i:${Math.min(i, 20)};animation:book-in var(--duration-slow) var(--ease-smooth-out) both;animation-delay:calc(var(--i, 0) * var(--duration-stagger))">
      <div class="row-cover" style="--c:var(--c${hashIdx(b.title, 8)})">${esc((dispTitle(b.title)[0]) || '书')}</div>
      <div style="min-width:0"><div class="row-title">${esc(dispTitle(b.title))}</div><div class="row-sub"><span class="fmt-chip fmt-chip--inline">${bookFmt(b)}</span>${c.meta && c.meta.author ? esc(c.meta.author) + ' · ' : ''}${bookMetaText(b)}</div></div>
      <div class="row-prog"><div class="bar"><i style="width:${(pct * 100).toFixed(1)}%"></i></div><span>${st === 'unread' ? '未读' : st === 'done' ? '读完' : Math.round(pct * 100) + '%'}</span></div>
      <div class="row-time">${fmt.rel(c.lastRead) || (c.addedAt ? fmt.rel(c.addedAt) + '加入' : '')}</div>
      <div class="row-size">${fmt.bytes(b.size)}</div>
      <div class="row-fav" data-liked="${!!c.favorite}" role="button" aria-label="收藏">${ic('heart')}</div>
    </div>`;
}
function listHTML(list) {
  const rows = list.map(rowHTML).join('');
  return `<div class="row-head"><span></span><span>书名</span><span>进度</span><span>最近阅读</span><span>大小</span><span></span></div><div class="list">${rows}</div>`;
}
/* ---------- 书签模式：所有书的书签按书归堆，新的在前 ---------- */
