/* ---------- 扫描 / 索引 ---------- */
/* 索引进度：只记「还剩几本没拆章」，不参与持久化 */
const idxStat = { done: 0, total: 0, title: '' };
function idxBarHTML() {
  if (!S.indexing || !idxStat.total) return '';
  const pct = Math.round((idxStat.done / idxStat.total) * 100);
  return `<div class="idx-bar" id="idx-bar">${ic('refresh')}<div class="idx-txt">正在建立索引 <b>${idxStat.done}</b> / ${idxStat.total}</div><div class="idx-track"><i style="width:${pct}%"></i></div><div class="idx-now">${esc(idxStat.title || '')}</div></div>`;
}
function paintIdxBar() {
  const bar = $('#idx-bar'); if (!bar) return;
  const n = $('.idx-txt b', bar); if (n) n.textContent = idxStat.done;
  const fill = $('.idx-track i', bar);
  if (fill) fill.style.width = (idxStat.total ? Math.round((idxStat.done / idxStat.total) * 100) : 0) + '%';
  const now = $('.idx-now', bar); if (now) now.textContent = idxStat.title;
}
