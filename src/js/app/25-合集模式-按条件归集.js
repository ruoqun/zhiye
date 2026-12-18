/* ---------- 合集模式：按条件归集 ---------- */
const colWords = (s) => String(s || '').split(/[,，]/).map((x) => x.trim()).filter(Boolean);
const colRanges = (s) => colWords(s).map((w) => {
  const m = w.match(/^(\d+)\s*[-~—－到至]\s*(\d+)$/);
  if (m) return [+m[1], +m[2]];
  const n = parseInt(w, 10);
  return isNaN(n) ? null : [n, n];
}).filter(Boolean);
/* 书库指纹：书本数 + 总大小。书多时每次渲染都全库求和太浪费，缓存起来；
   只在 S.books 换了引用（扫描/刷新）或数量变了（移出书架）时重算。 */
let colLibMemo = { key: null, size: -1, str: '' };
function libSig() {
  if (colLibMemo.key === S.books && colLibMemo.size === S.books.size) return colLibMemo.str;
  let sum = 0; for (const b of S.books.values()) sum += b.size;
  colLibMemo = { key: S.books, size: S.books.size, str: S.books.size + '|' + sum };
  return colLibMemo.str;
}
const colSig = (c) => JSON.stringify([c.title, c.author, c.chapters, c.content, c.match]) + '|' + libSig();
const colCache = new Map();
function colResult(c) {
  const hit = colCache.get(c.id), sig = colSig(c);
  if (hit && hit.sig === sig) return hit;
  if (!hit || hit.busy !== sig) { colCache.set(c.id, { sig: '', busy: sig, ids: new Set(), len: 0, total: 0 }); runCollection(c, sig); }
  return colCache.get(c.id);
}
/* 合集匹配进度只改那行文字，不重绘本页——书多时整页重绘会让所有卡片重播动画，一直闪 */
function updateColProgress(c) {
  const r = colCache.get(c.id); if (!r) return;
  const txt = r.sig ? `${r.ids.size} 本 · ${fmt.wan(r.len)}` : (r.total ? `正在匹配 ${r.done || 0}/${r.total}` : '正在匹配…');
  for (const el of document.querySelectorAll(`[data-col-progress="${CSS.escape(c.id)}"]`)) { if (el.textContent !== txt) el.textContent = txt; }
}
async function runCollection(c, sig) {
  const words = { title: colWords(c.title), author: colWords(c.author), content: colWords(c.content) };
  const ranges = colRanges(c.chapters);
  const all = c.match !== 'any';
  const list = [...S.books.values()].filter((b) => !b.broken);
  const ids = new Set(); let len = 0, done = 0;
  const paint = () => { const cur = colCache.get(c.id); if (cur && cur.busy === sig) { cur.done = done; cur.total = list.length; cur.ids = new Set(ids); cur.len = len; } };
  paint();
  let sliceAt = performance.now(), progAt = 0;
  for (const b of list) {
    if (colCache.get(c.id)?.busy !== sig) return;   // 条件改了，这一轮作废
    const meta = (S.cfg.books[b.id] || {}).meta || {};
    const checks = [];
    if (words.title.length) { const hay = (b.title + ' ' + b.name).toLowerCase(); checks.push(words.title.some((w) => hay.includes(w.toLowerCase()))); }
    if (words.author.length) { const au = String(meta.author || '').toLowerCase(); checks.push(!!au && words.author.some((w) => au.includes(w.toLowerCase()))); }
    if (ranges.length) {
      // 索引还没跑完时 meta 是空的，按章节数筛会全部落空，这里补一次真实值
      let n = meta.chapters || 0;
      if (!n) { try { n = (await Lib.getContent(b)).chapters.length; } catch (e) { n = 0; } sliceAt = performance.now(); }
      checks.push(ranges.some(([a, z]) => n >= a && n <= z));
    }
    let pass = all ? checks.every(Boolean) : checks.some(Boolean);
    // 内容条件是全文检索，放最后：all 模式前面都过了才查，any 模式前面都没中才查
    if (words.content.length && (all ? pass : !pass)) {
      const text = await bookText(b); sliceAt = performance.now();
      const hay = text.toLowerCase();
      const hitC = words.content.some((w) => hay.includes(w.toLowerCase()));
      pass = all ? (pass && hitC) : (pass || hitC);
    }
    if (pass) { ids.add(b.id); len += meta.length || 0; }
    done++;
    if (done % 5 === 0 || done === list.length) { paint(); }
    // 进度按时间更新，不再按本数：书多时每 20 本一次太密，书少时又太粗
    const now = performance.now();
    if (now - progAt >= 100) { updateColProgress(c); progAt = now; }
    // 时间片：同步判断攒满 16ms 才让出一次事件循环，纯书名/作者匹配能一口气跑完
    if (now - sliceAt >= 16 && done < list.length) {
      await new Promise((r) => setTimeout(r, 0));
      sliceAt = performance.now();
    }
  }
  colCache.set(c.id, { sig, ids, len, total: list.length, done: list.length });
  renderShelf();
}
/* 正文只用来判断「包不包含」，读完即弃，别把几百本的全文攒在内存里 */
async function bookText(b) {
  try { const d = await Lib.getContent(b); return d.text || ''; } catch (e) { return ''; }
}
function newCollectionHTML(i) {
  return `<article class="book book--new" data-new-collection tabindex="0" role="button" aria-label="创建合集" style="--i:${i}">
    <div class="book-cover t-tilt"><div class="t-tilt-card">
      <div class="cover" aria-hidden="true"><span class="cover-plus">+</span></div><div class="t-tilt-glare"></div>
    </div></div>
    <h3 class="book-title">创建合集</h3>
    <div class="book-meta">按条件自动归集</div>
  </article>`;
}
function collectionCardHTML(c, i) {
  const r = colResult(c);
  const busy = !r.sig;
  const meta = busy ? (r.total ? `正在匹配 ${r.done || 0}/${r.total}` : '正在匹配…') : `${r.ids.size} 本 · ${fmt.wan(r.len)}`;
  return `<article class="book" data-col="${esc(c.id)}" tabindex="0" role="button" aria-label="${esc(c.name)}" style="--i:${Math.min(i, 14)}">
    <div class="book-cover t-tilt"><div class="t-tilt-card">
      <div class="cover cover--folder" style="--c:var(--c${hashIdx(c.name || '集', 8)});--ang:${[150, 165, 180, 195][hashIdx(c.name + 'c', 4) - 1]}deg" aria-hidden="true">
        <span class="cover-ghost">${esc((c.name || '集')[0])}</span>
        <span class="cover-tag">合集</span>
        <span class="cover-title">${esc(c.name)}</span>
        <span class="cover-count">${busy ? '…' : r.ids.size + ' 本'}</span>
      </div><div class="t-tilt-glare"></div>
    </div></div>
    <h3 class="book-title">${esc(c.name)}</h3>
    <div class="book-meta" data-col-progress="${esc(c.id)}">${meta}</div>
  </article>`;
}
function collectionViewHTML(list) {
  if (S.colId) return collectionDetailHTML(list);
  const cols = S.cfg.collections || [];
  let html = '';
  if (!cols.length) html += `<p class="col-lead">把散落的书按条件自动归到一起：书名、作者、章节数、正文关键词，随便组合。</p>`;
  // 「创建合集」也当一个项，跟着分页走：每页都能看到创建入口，不会翻到后面就没了
  const items = [{ kind: 'new' }, ...cols.map((c) => ({ kind: 'col', c }))];
  const paged = pageSlice(items);
  if (S.cfg.shelf.view === 'grid') {
    html += `<div class="grid">${paged.map((it, i) => it.kind === 'new' ? newCollectionHTML(i) : collectionCardHTML(it.c, i)).join('')}</div>`;
  } else {
    const rows = paged.map((it, i) => {
      if (it.kind === 'new') return `<div class="row" data-new-collection tabindex="0" role="button" style="--i:${Math.min(i, 20)}"><div class="row-cover">${ic('plus')}</div><div style="min-width:0"><div class="row-title">创建合集</div><div class="row-sub">按条件自动归集</div></div><div class="row-prog"></div><div class="row-time"></div><div class="row-size"></div><div class="row-fav"></div></div>`;
      const c = it.c, r = colResult(c);
      return `<div class="row" data-col="${esc(c.id)}" tabindex="0" role="button" style="--i:${Math.min(i, 20)}"><div class="row-cover" style="--c:var(--c${hashIdx(c.name || '集', 8)})">${esc((c.name || '集')[0])}</div><div style="min-width:0"><div class="row-title">${esc(c.name)}</div><div class="row-sub" data-col-progress="${esc(c.id)}">${r.sig ? r.ids.size + ' 本 · ' + fmt.wan(r.len) : '正在匹配…'}</div></div><div class="row-prog"></div><div class="row-time"></div><div class="row-size">${r.sig ? fmt.wan(r.len) : ''}</div><div class="row-fav"></div></div>`;
    }).join('');
    html += `<div class="row-head"><span></span><span>合集</span><span></span><span></span><span>字数</span><span></span></div><div class="list">${rows}</div>`;
  }
  html += pagerHTML(items.length);
  return html;
}
function tagCardHTML(name, books, i) {
  const cnt = books.length;
  const words = books.reduce((n, b) => n + ((((S.cfg.books[b.id] || {}).meta) || {}).length || 0), 0);
  return `<article class="book" data-tag="${esc(name)}" tabindex="0" role="button" aria-label="标签 ${esc(name)}" style="--i:${Math.min(i, 14)}">
    <div class="book-cover t-tilt"><div class="t-tilt-card">
      <div class="cover cover--folder" style="--c:var(--c${hashIdx(name, 8)});--ang:${[150, 165, 180, 195][hashIdx(name + 't', 4) - 1]}deg" aria-hidden="true">
        <span class="cover-ghost">${esc((name || '标')[0])}</span>
        <span class="cover-tag">标签</span>
        <span class="cover-title">${esc(name)}</span>
        <span class="cover-count">${cnt} 本</span>
      </div><div class="t-tilt-glare"></div>
    </div></div>
    <h3 class="book-title">${esc(name)}</h3>
    <div class="book-meta">${cnt} 本${words ? ' · ' + fmt.wan(words) : ''}</div>
  </article>`;
}
function tagViewHTML(list) {
  if (!S.tag) {
    let names = allTagNames();
    const qq = String(S.query || '').trim().toLowerCase();
    if (qq) names = names.filter((n) => n.toLowerCase().includes(qq));
    if (!names.length) {
      if (allTagNames().length) return emptyHTML('没有匹配的标签', '换个词试试，清空搜索框就都回来了。');
      return emptyHTML('还没有标签', '右键一本书（或点书封右下角的 ⋯）选「标签」，输一个词，这里就会自动长出一个标签合集。');
    }
    const items = names.map((n) => ({ n, books: tagBooks(n) }));
    const paged = pageSlice(items);
    if (S.cfg.shelf.view === 'grid') return `<div class="grid">${paged.map((it, i) => tagCardHTML(it.n, it.books, i)).join('')}</div>` + pagerHTML(items.length);
    const rows = paged.map((it, i) => {
      const w = it.books.reduce((n, b) => n + ((((S.cfg.books[b.id] || {}).meta) || {}).length || 0), 0);
      return `<div class="row" data-tag="${esc(it.n)}" tabindex="0" role="button" style="--i:${Math.min(i, 20)}"><div class="row-cover" style="--c:var(--c${hashIdx(it.n, 8)})">${esc((it.n || '标')[0])}</div><div style="min-width:0"><div class="row-title">${esc(it.n)}</div><div class="row-sub">${it.books.length} 本</div></div><div class="row-prog"></div><div class="row-time"></div><div class="row-size">${w ? fmt.wan(w) : ''}</div><div class="row-fav"></div></div>`;
    }).join('');
    return `<div class="row-head"><span></span><span>标签</span><span></span><span></span><span>字数</span><span></span></div><div class="list">${rows}</div>` + pagerHTML(items.length);
  }
  const name = S.tag;
  if (!allTagNames().includes(name)) { S.tag = null; return tagViewHTML(list); }
  const hit = list;
  let html = `<div class="crumbs"><a data-tag-back>标签</a><span class="sep">›</span><b>${esc(name)}</b></div>`;
  html += `<div class="banner">${ic('tag')}<span><b>${esc(name)}</b> · ${hit.length} 本</span><div class="spacer"></div><button class="btn btn--sm btn--ghost btn--danger" data-tag-del="${esc(name)}">${ic('trash')} 删除标签</button></div>`;
  if (hit.length) {
    const paged = pageSlice(hit);
    html += S.cfg.shelf.view === 'grid' ? `<div class="grid">${paged.map(cardHTML).join('')}</div>` : listHTML(paged);
    html += pagerHTML(hit.length);
  } else html += emptyHTML('这个标签下没有书', '把书加进这个标签，或者删掉它。');
  return html;
}
function collectionDetailHTML() {
  const c = (S.cfg.collections || []).find((x) => x.id === S.colId);
  if (!c) { S.colId = null; return collectionViewHTML(); }
  const r = colResult(c);
  const hit = [...S.books.values()].filter((b) => r.ids.has(b.id) && stateOk(b));
  const conds = [colWords(c.title).length && `书名含「${esc(colWords(c.title).join('、'))}」`, colWords(c.author).length && `作者含「${esc(colWords(c.author).join('、'))}」`, colWords(c.chapters).length && `章节 ${esc(c.chapters)}`, colWords(c.content).length && `正文含「${esc(colWords(c.content).join('、'))}」`].filter(Boolean).join(c.match === 'any' ? ' 或 ' : ' 且 ');
  let html = `<div class="crumbs"><a data-col-back>合集</a><span class="sep">›</span><b>${esc(c.name)}</b></div>`;
  html += `<div class="banner">${ic('book')}<span><b>${esc(c.name)}</b> · <span data-col-progress="${esc(c.id)}">${r.sig ? `${r.ids.size} 本 · ${fmt.wan(r.len)}` : '正在匹配…'}</span>${conds ? `<br><span style="opacity:.72">${conds}</span>` : ''}</span><div class="spacer"></div><button class="btn btn--sm btn--ghost" data-col-edit="${esc(c.id)}">${ic('settings')} 编辑</button><button class="btn btn--sm btn--ghost btn--danger" data-col-del="${esc(c.id)}">${ic('trash')} 删除</button></div>`;
  if (!r.sig) return html + `<p class="col-lead">正在翻正文，书多的时候要等一会儿…</p>`;
  if (!hit.length) return html + emptyHTML('没有符合条件的书', '改改筛选条件，或者换个筛选。');
  const paged = pageSlice(hit);
  html += S.cfg.shelf.view === 'grid' ? `<div class="grid">${paged.map(cardHTML).join('')}</div>` : listHTML(paged);
  if (hit.length) html += pagerHTML(hit.length);
  return html;
}
/* 创建 / 编辑合集的弹窗 */
function openCollectionDialog(id) {
  const cur = id ? (S.cfg.collections || []).find((c) => c.id === id) : null;
  const c = cur || { name: '', title: '', author: '', chapters: '', content: '', match: 'all' };
  Modal.show({
    title: cur ? '编辑合集' : '创建智能合集',
    body: `<div class="col-form">
      <div class="set-row"><label>合集名称</label><input class="field" id="col-name" value="${esc(c.name)}" placeholder="例如：金庸武侠"></div>
      <div class="set-row"><label>书名包含</label><input class="field" id="col-title" value="${esc(c.title)}" placeholder="多个用英文逗号隔开"></div>
      <div class="set-row"><label>作者包含</label><input class="field" id="col-author" value="${esc(c.author)}" placeholder="多个用英文逗号隔开"></div>
      <div class="set-row"><label>章节区间</label><input class="field" id="col-chap" value="${esc(c.chapters)}" placeholder="如 10-50，多个用逗号隔开"></div>
      <div class="set-row"><label>内容包含</label><input class="field" id="col-content" value="${esc(c.content)}" placeholder="跨书全文检索，较慢"></div>
      <div class="set-row"><label>筛选方式</label><div class="col-seg" id="col-match">
        <button data-v="all" aria-pressed="${c.match !== 'any'}">必须全部满足</button>
        <button data-v="any" aria-pressed="${c.match === 'any'}">任一条件满足</button>
      </div></div>
      <p class="hint">每个填空里可以写多个词，用英文逗号隔开，命中任意一个就算。合集名称留空会按条件自动起名。</p>
    </div>`,
    foot: `<button class="btn btn--ghost" data-act="col-cancel">取消</button><button class="btn btn--accent" id="col-ok">${cur ? '保存' : '创建'}</button>`,
  });
  let match = c.match === 'any' ? 'any' : 'all';
  $$('#col-match button').forEach((b) => (b.onclick = () => { match = b.dataset.v; $$('#col-match button').forEach((x) => x.setAttribute('aria-pressed', String(x === b))); }));
  $('[data-act="col-cancel"]', $('#modal')).onclick = () => Modal.close();
  $('#col-ok').onclick = () => {
    const val = (sel) => $('#' + sel).value.trim();
    const nc = { name: val('col-name'), title: val('col-title'), author: val('col-author'), chapters: val('col-chap'), content: val('col-content'), match };
    if (!colWords(nc.title).length && !colWords(nc.author).length && !colWords(nc.chapters).length && !colWords(nc.content).length) { Toast.show('至少填一个筛选条件', { icon: 'info' }); return; }
    if (!nc.name) nc.name = autoColName(nc);
    if (cur) { Object.assign(cur, nc); colCache.delete(cur.id); }
    else { nc.id = 'c' + Date.now().toString(36) + Math.random().toString(36).slice(2, 4); nc.at = Date.now(); (S.cfg.collections ||= []).push(nc); }
    Modal.close(); S.cfg.shelf.mode = 'collection'; S.colId = null;
    modeTabs && modeTabs.set('collection', false);
    Store.saveNow();
    renderShelf();
    Toast.show(cur ? '合集已更新' : `已创建合集「${nc.name}」`);
  };
}
function autoColName(c) {
  const t = colWords(c.title), a = colWords(c.author), ch = colWords(c.chapters), ct = colWords(c.content);
  if (t.length) return t.slice(0, 2).join('、');
  if (a.length) return a.slice(0, 2).join('、') + ' 的书';
  if (ch.length) return '章节 ' + ch[0];
  if (ct.length) return '含「' + ct[0] + '」';
  return '未命名合集';
}

