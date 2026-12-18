/* ===================== 书架 ===================== */
/* 状态筛选（在读 / 未读 / 读完 / 收藏）：文件夹模式和合集详情里也要用，抽出来 */
function stateOk(b) {
  const f = S.cfg.shelf.filter; if (f === 'all') return true;
  const st = bookState(b), c = S.cfg.books[b.id];
  if (f === 'reading') return st === 'reading';
  if (f === 'unread') return st === 'unread';
  if (f === 'done') return st === 'done';
  if (f === 'fav') return !!(c && c.favorite);
  return true;
}
/* 搜索范围。'all' 三者都搜并跑全库正文；'title'/'author' 只筛那一项、不碰正文（书库大时省下一整趟解析）；
   'text' 反过来：书架列表不按书名筛（那会把「正文里有但书名没有」的书藏起来），只看正文面板。
   meta 这个参数只为自检留的：测试不该为了验一行匹配去改 S.cfg。 */
function searchScope() {
  const v = S.cfg.shelf.scope;
  return v === 'title' || v === 'author' || v === 'text' ? v : 'all';
}
function scopeHasText() { const v = searchScope(); return v === 'all' || v === 'text'; }
function matchBook(b, q, scope, meta) {
  const needle = String(q || '').trim().toLowerCase();
  if (!needle) return true;
  const sc = scope || searchScope();
  if (sc === 'text') return true;
  const title = String(b.title || '').toLowerCase();
  const name = String(b.name || '').toLowerCase();
  const author = String((meta || ((S.cfg.books[b.id] || {}).meta || {})).author || '').toLowerCase();
  if (sc === 'title') return title.includes(needle);
  if (sc === 'author') return author.includes(needle);
  return (title + ' ' + author + ' ' + name).includes(needle);
}
/* noState: true 表示「不要按簿状态筛选」—— 统计块用它。
   点「本未读」时下面的列表该收窄，但顶上四格数字必须还是全量：
   否则点「本读完 0」会让本藏书也变成 0，看着像书全没了 */
function filteredBooks(opts) {
  const noState = !!(opts && opts.noState);
  const sh = S.cfg.shelf; const q = S.query.trim().toLowerCase();
  const list = [...S.books.values()].filter((b) => {
    if (!noState && !stateOk(b)) return false;
    if (!matchBook(b, q)) return false;
    return true;
  });
  const c = (id) => S.cfg.books[id] || {};
  const sorters = {
    recent: (a, b) => (c(b.id).lastRead || c(b.id).addedAt || 0) - (c(a.id).lastRead || c(a.id).addedAt || 0),
    title: (a, b) => a.title.localeCompare(b.title, 'zh'),
    progress: (a, b) => bookPct(b) - bookPct(a),
    size: (a, b) => b.size - a.size,
    added: (a, b) => (c(b.id).addedAt || 0) - (c(a.id).addedAt || 0),
  };
  return list.sort(sorters[sh.sort] || sorters.recent);
}

