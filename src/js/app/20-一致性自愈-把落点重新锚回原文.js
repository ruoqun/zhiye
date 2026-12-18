/* ---------- 一致性自愈：把落点重新锚回原文 ----------
   三种标注（书签 / 书摘 / 高亮）都只存「章号 + 章内偏移 + 一小段原文」。
   那一小段原文是唯一的凭证，所以校验不是比偏移，而是比文字：
     · 书签的 excerpt 来自 R.body（原文快照），高亮与书摘的 quote/text 来自 DOM 选区（过滤后的字）
     · 所以两路搜：先在 R.body 里找最近的同文，再在 DOM 可见文本里找
     · 找到了但不是原位 → 文字挪了位（换书、改解析、规则改过），直接改过去
     · 两路都找不到 → 不删、不改，只打 stale 标记交给用户；数据比整洁重要
   为什么不用「找不到就挪到下一段」的老办法：那等于猜，猜错就把一个好好的书签挪到
   毫不相干的段落，而且用户完全看不出来。                                   */

/* 去掉空白后的文本 + 每个字在原文里的下标（找文本用，偏移仍要落回原文） */
function wsFlat(str) {
  const map = []; let t = '';
  for (let i = 0; i < str.length; i++) {
    const ch = str[i];
    if (ch === ' ' || ch === '\n' || ch === '\r' || ch === '\t' || ch === '\u3000' || ch === '\u00a0') continue;
    t += ch; map.push(i);
  }
  return { t, map };
}
/* 取凭证：去空白、截前 12 字；短于 3 字的不算凭证（「他说」这种到处都有，找也找不准） */
function fragKey(frag) {
  const k = String(frag || '').replace(/[\s\u3000\u00a0]+/g, '').slice(0, 12);
  return k.length >= 3 ? k : '';
}
/* 段的可见文本：跳过注音（与 segs 的收集顺序一致，索引才能直接当段内偏移用） */
function domText(el) {
  if (!el) return '';
  let out = '';
  const tw = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  for (let n = tw.nextNode(); n; n = tw.nextNode()) {
    if (n.parentNode && n.parentNode.closest && n.parentNode.closest('[data-rd-rt]')) continue;
    out += n.nodeValue;
  }
  return out;
}
/* 在正文里找所有同文出现处，取离 near 最近的一个；上限 200 次防止「的」这种字把整章扫穿 */
function locateNearest(body, frag, near) {
  const key = fragKey(frag); if (!key) return -1;
  const { t, map } = wsFlat(body);
  let from = 0, best = -1, bestD = Infinity, n = 0;
  for (;;) {
    const k = t.indexOf(key, from); if (k < 0) break;
    const at = map[k]; const d = Math.abs(at - near);
    if (d < bestD) { bestD = d; best = at; }
    if (++n >= 200) break;
    from = k + 1;
  }
  return best;
}
/* 在已渲染的段落里找：返回一个可以直接当偏移用的位置（近似到段内字符序，够用） */
function locateInParas(R, frag) {
  const key = fragKey(frag); if (!key) return -1;
  for (const p of R.paras) {
    const t = wsFlat(domText(p.el)).t;
    const k = t.indexOf(key);
    if (k >= 0) return p.start + Math.min(k, (p.domLen == null ? p.len : p.domLen) - 1);
  }
  return -1;
}
/* 单条：ok 原位可用 / moved 已重锚 / stale 找不到（保留原值并标记） */
function verifyMark(R, m, frag) {
  const dl = (p) => (p.domLen == null ? p.len : p.domLen);
  const key = fragKey(frag);
  if (!key) {
    const p = R.findPara(m.o);
    const vis = !!(p && m.o >= p.start && m.o < p.start + dl(p));
    if (vis) { delete m.stale; return 'ok'; }
    return (m.stale = 1, 'stale');
  }
  const frag6 = key.slice(0, Math.min(8, key.length));
  const here = wsFlat(String(R.body).slice(m.o, m.o + key.length + 8)).t;
  if (here.startsWith(frag6)) { delete m.stale; return 'ok'; }
  const hit = locateNearest(R.body, frag, m.o);
  if (hit >= 0 && hit !== m.o) { m.o = hit; delete m.stale; return 'moved'; }
  const dh = locateInParas(R, frag);
  if (dh >= 0 && dh !== m.o) { m.o = dh; delete m.stale; return 'moved'; }
  m.stale = 1; return 'stale';
}
/* 本章级：每次开章跑一次，只碰本章的条目。
   顺手把上一版 repairMarks 的调用点接了过来（函数名保留，形成兼容入口） */
function reanchorMarks(R) {
  const c = R.book && S.cfg.books[R.book.id];
  const st = { ok: 0, moved: 0, stale: 0 };
  if (!c || !R.paras || !R.paras.length) return st;
  const touch = (m, frag) => {
    if (!m || m.c !== R.ci) return;
    st[verifyMark(R, m, frag)]++;
  };
  for (const m of (c.bookmarks || [])) touch(m, m.excerpt);
  for (const m of (c.excerpts || [])) touch(m, m.text);
  for (const m of (c.hls || [])) if (m.len > 0) touch(m, m.quote);
  R.anchorStat = st;
  if (st.moved || st.stale) Store.schedule();
  return st;
}
function repairMarks(R) { return reanchorMarks(R).moved; }

/* 全书级（手动入口用）：不打开章节也能跑，纯文本操作，一本书通常几毫秒。
   读不到文件的书返回 null，跳过而不是报错——它可能只是被挪走了 */
async function reanchorBook(book) {
  const c = book && S.cfg.books[book.id]; if (!c) return null;
  let d; try { d = await Lib.getContent(book); } catch (e) { return null; }
  const st = { items: 0, moved: 0, stale: 0 };
  const walk = (list, fragOf) => {
    for (const m of (list || [])) {
      st.items++;
      const ch = d.chapters[m.c]; if (!ch) continue;
      const body = d.text.slice(ch.start, ch.end);
      const key = fragKey(fragOf(m)); if (!key) continue;
      const here = wsFlat(body.slice(m.o, m.o + key.length + 8)).t;
      if (here.startsWith(key.slice(0, Math.min(8, key.length)))) { delete m.stale; continue; }
      const hit = locateNearest(body, fragOf(m), m.o);
      if (hit >= 0) { m.o = hit; delete m.stale; st.moved++; }
      else { m.stale = 1; st.stale++; }
    }
  };
  walk(c.bookmarks, (m) => m.excerpt);
  walk(c.excerpts, (m) => m.text);
  walk(c.hls, (m) => m.quote);
  return st;
}
/* 对「有标注的书」逐本跑；指定 book 时只跑一本 */
async function reanchorAll(only) {
  const list = only ? [only] : [...S.books.values()].filter((b) => {
    const c = S.cfg.books[b.id];
    return !!c && ((c.bookmarks || []).length + (c.excerpts || []).length + (c.hls || []).length > 0);
  });
  const sum = { books: 0, items: 0, moved: 0, stale: 0 };
  for (const b of list) {
    const r = await reanchorBook(b); if (!r) continue;
    sum.books++; sum.items += r.items; sum.moved += r.moved; sum.stale += r.stale;
  }
  Store.schedule();
  return sum;
}

