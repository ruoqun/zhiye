/* ===================== 过滤规则 =====================
   用途：清掉正文里的乱码字符、错误解码残留、夹带的广告行。
   两种粒度：
     frag —— 删掉命中的片段（乱码字符、残留标签）
     line —— 整段命中就丢掉这一段（广告行、整行网址），正文里出现这几个字的段落会被一起删
   位置在渲染层：解析出来的 data.text 一个字都没动，所以检索、书签、进度的坐标基座不变；
   只是那一段落渲染时变短或消失，定位误差被限制在段内。 */
const RULE_BUILTIN = [
  { id: 'fffd', name: '乱码替换符（\uFFFD）', kind: 'frag', pat: '\\uFFFD', on: true, tip: '编码转换失败时最常见的那种方块问号' },
  { id: 'ctrl', name: '控制符与零宽字符', kind: 'frag', pat: '[\\u0000-\\u0008\\u000B\\u000C\\u000E-\\u001F\\u007F\\u200B-\\u200F\\u202A-\\u202E\\uFEFF]', on: true, tip: '看不见但占位置，会顶乱断行' },
  { id: 'pua', name: '私用区缺字', kind: 'frag', pat: '[\\uE000-\\uF8FF]', on: true, tip: '字体里没有这个字时的方块' },
  { id: 'moji', name: '错误解码残留（锟斤拷等）', kind: 'frag', pat: '锟斤拷|烫烫烫|屯屯屯|锘匡', on: true, tip: 'GBK 被当成别的编码解出来的典型产物' },
  { id: 'tag', name: '残留的 HTML 标签', kind: 'frag', pat: '<\\/?[a-zA-Z][^<>]{0,40}>', on: true, tip: '正文里漏出来的 <p> <br> 之类' },
  { id: 'ad', name: '广告与站点署名行', kind: 'line', pat: '本章未完|请记住本站|最新网址|手机阅读|手机用户|一秒记住|免费阅读|无弹窗|笔趣阁|顶点小说|txt下载|加入书签|投推荐票|天才一秒', on: false, tip: '整段命中就删掉整段，按需开' },
  { id: 'url', name: '整行只有网址', kind: 'line', pat: '^\\s*(?:https?:\\/\\/|www\\.)\\S+\\s*$', on: false, tip: '只在整段就是一个网址时删' },
];
const RULE_MAX = 40;
function ruleOnMap() { if (!S.cfg.ruleOn || typeof S.cfg.ruleOn !== 'object') S.cfg.ruleOn = {}; return S.cfg.ruleOn; }
function ruleCompile(r) {
  const flags = r.kind === 'line' ? 'i' : '';
  try {
    return { ...r, _rg: new RegExp(r.pat, 'g' + flags), _rt: new RegExp(r.pat, flags) };
  } catch (e) { return null; }
}
function activeRules(bookId) {
  const on = ruleOnMap(); const raw = [];
  for (const b of RULE_BUILTIN) {
    const v = Object.prototype.hasOwnProperty.call(on, b.id) ? on[b.id] : b.on;
    if (v) raw.push({ ...b, rep: '', builtin: true });
  }
  for (const r of (S.cfg.rules || [])) {
    if (r.on === false) continue;
    if (r.bookId && r.bookId !== bookId) continue;
    raw.push(r);
  }
  return raw.map(ruleCompile).filter(Boolean);
}
/* 文本级过滤：line 类规则整段命中就丢整段，其余当正则替换（rep 为空即删除）。
   解析阶段调用，进的是「正文快照」；EPUB 的富文本另走 scrubBlock（下一函数），
   因为富文本要按块丢弃、且只能洗可见文本节点，注音要保留 */
function filterText(t, rules) {
  if (!rules || !rules.length || !t) return t;
  for (const r of rules) {
    if (r.kind === 'line') { if (r._rt.test(t)) return ''; }
    else t = t.replace(r._rg, r.rep || '');
  }
  return t;
}
/* 对一个已建好的块做过滤：先判断整块是否该丢，再清洗可见文本节点（注音不动）。
   返回 false 表示整块应被丢弃。 */
function scrubBlock(el, rules) {
  if (!rules || !rules.length) return true;
  const nodes = [];
  const tw = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  for (let n = tw.nextNode(); n; n = tw.nextNode()) {
    if (n.parentNode && n.parentNode.closest && n.parentNode.closest('[data-rd-rt]')) continue;
    if (n.nodeValue) nodes.push(n);
  }
  let hasLine = false, hasFrag = false;
  for (const r of rules) { if (r.kind === 'line') hasLine = true; else hasFrag = true; }
  if (hasLine) {
    const vt = nodes.map((n) => n.nodeValue).join('');
    for (const r of rules) if (r.kind === 'line' && r._rt.test(vt)) return false;
  }
  if (hasFrag) for (const n of nodes) {
    let v = n.nodeValue;
    for (const r of rules) if (r.kind !== 'line') v = v.replace(r._rg, r.rep || '');
    if (v !== n.nodeValue) n.nodeValue = v;
  }
  return true;
}

const MODES = [['book', '单本'], ['folder', '文件夹'], ['collection', '合集'], ['tag', '标签'], ['fav', '收藏'], ['bookmark', '书签']];
let viewTabs = null, modeTabs = null;
function brokenBannerHTML() {
  if (!S.broken) return '';
  return `<div class="banner banner--warn">${ic('info')}<span>有 <b>${S.broken}</b> 本书找不到原始文件了，进度和书签都还在——重新导入同名文件就能接着读。</span><div class="spacer"></div><button class="btn btn--sm" data-act="pick-files">${ic('upload')} 重新导入</button></div>`;
}
/* 还有书没建过索引（章节数、字数还空着）：问一句再建，别在刷新时自己跑起来 */
function needIndexCount() {
  let n = 0;
  for (const b of S.books.values()) { if (b.broken) continue; const c = S.cfg.books[b.id]; if (!c || !c.meta) n++; }
  return n;
}
function indexBannerHTML() {
  if (S.indexing) return '';
  const n = needIndexCount(); if (!n) return '';
  return `<div class="banner banner--warn">${ic('info')}<span>有 <b>${n}</b> 本还没建索引，章节数和字数暂缺。</span><div class="spacer"></div><button class="btn btn--sm" data-act="index-now">${ic('refresh')} 建立索引</button></div>`;
}
let favShown = -1, bmShown = -1;
/* 收藏 / 书签胶囊上的数字：数变了才写，选中态顺便把 pill 对齐 */
function syncTabCounts() {
  const bar = $('#mode-tabs'); if (!bar) return;
  const books = [...S.books.values()];
  const fav = books.filter((b) => (S.cfg.books[b.id] || {}).favorite).length;
  const bm = books.reduce((n, b) => n + (((S.cfg.books[b.id] || {}).bookmarks || []).length), 0);
  let dirty = false;
  if (fav !== favShown) { favShown = fav; const el = $('[data-val="fav"] .cnt', bar); if (el) el.textContent = fav || ''; dirty = true; }
  if (bm !== bmShown) { bmShown = bm; const el = $('[data-val="bookmark"] .cnt', bar); if (el) el.textContent = bm || ''; dirty = true; }
  const mode = S.cfg.shelf.mode;
  if (dirty && (mode === 'fav' || mode === 'bookmark')) requestAnimationFrame(() => modeTabs && modeTabs.snap());
}
let statTucked = false, statLastTop = 0, statLockUntil = 0, statSettleTimer = 0;
function setStatTucked(v) {
  if (v === statTucked) return;
  statTucked = v;
  const row = $('#statrow'); if (row) row.classList.toggle('is-tucked', v);
  // 收放要 0.26s 才过渡完，这期间可视高度一直在变、scrollTop 会被浏览器顺手动，
  // 算出来的方向全是假的。锁到过渡结束，再把基准对齐到真实位置。
  statLockUntil = performance.now() + 320;
  clearTimeout(statSettleTimer);
  statSettleTimer = setTimeout(() => { const el = $('#content'); if (el) statLastTop = el.scrollTop; }, 340);
}
