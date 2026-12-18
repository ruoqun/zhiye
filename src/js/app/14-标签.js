/* ===================== 标签 =====================
   一本书可以有多个标签；标签本身不另建对象，用一份池子记「曾经用过哪些」。
   打第一个标签时自动登记，标签页因此自己长出对应的分组合集，不用手工创建。 */
const TAG_MAX = 8;      // 单本最多几个
const TAG_LEN = 12;     // 单个标签最长几个字
const bookTags = (id) => (((S.cfg.books[id] || {}).tags) || []).filter(Boolean);
function tagPool() { if (!Array.isArray(S.cfg.tags)) S.cfg.tags = []; return S.cfg.tags; }
function normTag(v) { return String(v == null ? '' : v).replace(/[,，、;；]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, TAG_LEN); }
function ensureTag(v) {
  const n = normTag(v); if (!n) return '';
  const p = tagPool();
  if (!p.includes(n)) { p.push(n); Store.schedule(); }
  return n;
}
function allTagNames() {
  const p = tagPool(); const set = new Set(p);
  for (const b of S.books.values()) for (const t of bookTags(b.id)) set.add(t);
  let dirty = false;
  for (const t of set) if (!p.includes(t)) { p.push(t); dirty = true; }
  if (dirty) Store.schedule();
  return [...set].sort((a, b) => a.localeCompare(b, 'zh'));
}
const tagBooks = (name) => [...S.books.values()].filter((b) => bookTags(b.id).includes(name));
function setBookTags(id, arr) {
  const c = bookCfg(id); const clean = [];
  for (const t of arr) { const n = ensureTag(t); if (n && !clean.includes(n)) clean.push(n); if (clean.length >= TAG_MAX) break; }
  c.tags = clean; Store.schedule();
  return clean;
}
/* 把书里自带的主题词与系列名变成标签。
   setBookTags 内部会 ensureTag 把新标签登记进池子，标签页因此自己长出合集，不用手工建。
   默认关（S.cfg.autoTag）——一导入几十本书就冒出一堆分类词，未必是用户想要的。 */
function autoTagFromInfo(b, info) {
  if (!b || !info) return 0;
  const want = [];
  if (info.series) want.push(info.series);
  for (const t of (info.subjects || [])) want.push(t);
  const cur = bookTags(b.id); const add = [];
  for (const t of want) { const n = normTag(t); if (n && !cur.includes(n) && !add.includes(n)) add.push(n); }
  if (!add.length) return 0;
  setBookTags(b.id, [...cur, ...add]);
  return add.length;
}
/* 开关刚打开时，把已经索引过的书补一遍（不然要等它们被重新导入） */
function autoTagAll() {
  let n = 0;
  for (const b of S.books.values()) {
    const c = S.cfg.books[b.id]; const info = c && c.meta && c.meta.info;
    if (!info) continue;
    if (autoTagFromInfo(b, info)) n++;
  }
  return n;
}
// 「精校/完结」这类尾巴只清末尾那一截，不能从中间一直删到行尾——
// 否则「【精校版】雪中悍刀行」会被砍成「【」。
const cleanTitle = (name) => name.replace(/\.(?:txt|epub)$/i, '').replace(/[（(]\s*\d+\s*[)）]$/, '').replace(/[_\-—\s]*(?:最新章节|未删减|精校版?|精排版|全文|完结|完整版|TXT?)(?:[_\-—\s][^\n]*)?$/i, '').trim() || '未命名';
/* 书名显示过滤：把设置里填的字符从书名中去掉（默认去掉【】「」《》这层框）。
   只影响显示，不动存下来的书名——搜索、合集匹配、去重仍按原名走。 */
function dispTitle(title) {
  const s = title == null ? '' : String(title);
  const chars = (S.cfg && S.cfg.shelf && S.cfg.shelf.titleStrip) || '';
  if (!chars) return s;
  let out = '';
  for (const ch of s) if (!chars.includes(ch)) out += ch;
  out = out.replace(/\s{2,}/g, ' ').trim();
  return out || s;
}

/* ===================== 书库：解码 / 分章 ===================== */
