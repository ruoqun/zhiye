/* ---------- 文件夹模式：按目录归堆 ---------- */
/* 文件来源的书 id 是「file:路径」，目录来源是纯路径；统一按去掉前缀的路径分组 */
const relOf = (b) => String(b.id).replace(/^file:/, '');
const booksUnder = (path) => [...S.books.values()].filter((b) => relOf(b).startsWith(path));
const sumLen = (list) => list.reduce((n, b) => n + (((S.cfg.books[b.id] || {}).meta || {}).length || 0), 0);
function crumbsHTML() {
  const segs = (S.cwd || '').split('/').filter(Boolean);
  if (!segs.length) return '';
  let acc = ''; const parts = [`<a data-crumb="">书架</a>`];
  segs.forEach((s, i) => { acc += s + '/'; parts.push(i === segs.length - 1 ? `<b>${esc(s)}</b>` : `<a data-crumb="${esc(acc)}">${esc(s)}</a>`); });
  return `<div class="crumbs">${parts.join('<span class="sep">›</span>')}</div>`;
}
/* 文件夹进度：读完 / 在读 / 未读 三段，主题色按灰度分档 */
function folderBarHTML(done, read, total) {
  if (!total) return '';
  const p = (n) => ((n / total) * 100).toFixed(2) + '%';
  return `<div class="book-bar book-bar--tier" role="img" aria-label="读完 ${done} 本，在读 ${read} 本，共 ${total} 本" title="读完 ${done} · 在读 ${read} · 共 ${total}"><i class="t-done" style="width:${p(done)}"></i><i class="t-read" style="width:${p(read)}"></i></div>`;
}
function folderCardHTML(name, path, i) {
  const all = booksUnder(path), len = sumLen(all);
  const done = all.filter((b) => bookState(b) === 'done').length;
  const read = all.filter((b) => bookState(b) === 'reading').length;
  return `<article class="book" data-folder="${esc(path)}" tabindex="0" role="button" aria-label="${esc(name)}" style="--i:${Math.min(i, 14)}">
    <div class="book-cover t-tilt"><div class="t-tilt-card">
      <div class="cover cover--folder" style="--c:var(--c${hashIdx(name, 8)});--ang:${[150, 165, 180, 195][hashIdx(name + 'f', 4) - 1]}deg" aria-hidden="true">
        <span class="cover-ghost">${esc(name[0] || '夹')}</span>
        <span class="cover-tag">文件夹</span>
        <span class="cover-title">${esc(name)}</span>
        <span class="cover-count">${all.length} 本</span>
      </div><div class="t-tilt-glare"></div>
    </div></div>
    <h3 class="book-title">${esc(name)}</h3>
    <div class="book-meta">${all.length} 本 · ${fmt.wan(len)}</div>
    ${folderBarHTML(done, read, all.length)}
  </article>`;
}
function folderRowHTML(name, path, i) {
  const all = booksUnder(path), len = sumLen(all);
  const done = all.filter((b) => bookState(b) === 'done').length;
  const read = all.filter((b) => bookState(b) === 'reading').length;
  return `<div class="row" data-folder="${esc(path)}" tabindex="0" role="button" style="--i:${Math.min(i, 20)}">
      <div class="row-cover" style="--c:var(--c${hashIdx(name, 8)})">${ic('folder')}</div>
      <div style="min-width:0"><div class="row-title">${esc(name)}</div><div class="row-sub">${all.length} 本 · ${fmt.wan(len)}</div></div>
      <div class="row-prog">${folderBarHTML(done, read, all.length) || '<div class="bar"></div>'}<span>${done}/${all.length}</span></div>
      <div class="row-time"></div><div class="row-size">${fmt.wan(len)}</div><div class="row-fav"></div>
    </div>`;
}
function folderViewHTML(list) {
  const cwd = S.cwd || '';
  const folders = new Map(); const files = [];
  for (const b of list) {
    const rel = relOf(b);
    if (!rel.startsWith(cwd)) continue;
    const rest = rel.slice(cwd.length);
    const i = rest.indexOf('/');
    if (i < 0) { files.push(b); continue; }
    const name = rest.slice(0, i);
    if (!folders.has(name)) folders.set(name, cwd + name + '/');
  }
  const fArr = [...folders.entries()].sort((a, b) => a[0].localeCompare(b[0], 'zh'));
  let html = crumbsHTML();
  if (!fArr.length && !files.length) {
    return html + emptyHTML('这里没有符合条件的书', '换个筛选条件，或者回到上一层看看。');
  }
  // 文件夹和散书合成一条序列按项分页：文件夹在前、散书在后，翻页按整条序列切
  const items = [...fArr.map(([name, path]) => ({ kind: 'f', name, path })), ...files.map((b) => ({ kind: 'b', b }))];
  const paged = pageSlice(items);
  if (S.cfg.shelf.view === 'grid') {
    html += `<div class="grid">${paged.map((it, i) => it.kind === 'f' ? folderCardHTML(it.name, it.path, i) : cardHTML(it.b, i)).join('')}</div>`;
  } else {
    const rows = paged.map((it, i) => it.kind === 'f' ? folderRowHTML(it.name, it.path, i) : rowHTML(it.b, i)).join('');
    html += `<div class="row-head"><span></span><span>名称</span><span>进度</span><span>最近阅读</span><span>大小</span><span></span></div><div class="list">${rows}</div>`;
  }
  if (items.length) html += pagerHTML(items.length);
  return html;
}

