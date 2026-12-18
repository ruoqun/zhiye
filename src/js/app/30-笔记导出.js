/* ===================== 笔记导出 =====================
   书签和书摘原先只能在界面里看，攒到几十条就带不走。
   这里把它们拼成 Markdown / 纯文本，按「书 → 章节 → 章内位置」排，
   不是按时间倒序——导入笔记软件后，顺序和读的顺序一致。
   交付走 Blob 下载，file:// 下也能触发，不联网。
   章节名优先用书签里存的那份，没缓存过的书也能导出得像个样子。 */
function noteTime(ts) {
  const d = new Date(ts || Date.now()); const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}
function noteStamp() { const d = new Date(); const p = (n) => String(n).padStart(2, '0'); return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}`; }
const noteSafeName = (v) => String(v || '').replace(/[\\/:*?"<>|]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 40) || '未命名';
/* kinds: both / bm / ex / hl */
function collectNotes(scopeId, kinds) {
  const kd = kinds || 'both';
  const wantBm = kd === 'both' || kd === 'bm', wantEx = kd === 'both' || kd === 'ex', wantHl = kd === 'both' || kd === 'hl';
  const out = [];
  const ids = scopeId ? [scopeId] : Object.keys(S.cfg.books);
  for (const id of ids) {
    const c = S.cfg.books[id]; if (!c) continue;
    const items = [];
    if (wantBm) for (const m of (c.bookmarks || [])) items.push({ kind: 'bm', ci: m.c || 0, o: m.o || 0, at: m.at || 0, title: m.title || '', text: m.excerpt || '' });
    if (wantEx) for (const m of (c.excerpts || [])) items.push({ kind: 'ex', ci: m.c || 0, o: m.o || 0, at: m.at || 0, title: m.title || '', text: m.text || '' });
    if (wantHl) for (const m of (c.hls || [])) items.push({ kind: 'hl', ci: m.c || 0, o: m.o || 0, len: m.len || 0, at: m.at || 0, title: '', text: m.quote || '', note: m.note || '', color: m.color || 'y' });
    if (!items.length) continue;
    const cache = Lib.cache.get(id);
    const chs = (cache && cache.chapters) || [];
    const b = S.books.get(id);
    const bTitle = (b && dispTitle(b.title)) || String(c.title || id).replace(/^.*file:/, '').replace(/\.(txt|epub)$/i, '');
    for (const it of items) {
      const ch = chs[it.ci];
      if (it.kind === 'hl' && !it.text && cache && ch && it.len) it.text = cache.text.slice(ch.start + it.o, ch.start + it.o + it.len);
      it.chTitle = (it.title || (ch && ch.title) || '').trim();
      it.partNo = ch ? (ch.dupNo || 1) : 1;
      // 单章 txt 的章名就是文件名，跟书名一模一样，写出来等于重复一次
      if (it.chTitle === bTitle) it.chTitle = '正文';
      if (ch && ch.end > ch.start) it.pct = Math.max(0, Math.min(1, (it.o - ch.start) / (ch.end - ch.start)));
    }
    items.sort((a, b2) => (a.ci - b2.ci) || (a.o - b2.o));
    out.push({ id, items, title: bTitle, pct: c.finished ? 1 : (c.percent || 0) });
  }
  out.sort((a, b) => a.title.localeCompare(b.title, 'zh'));
  return out;
}
function notesText(list, fmt) {
  const total = list.reduce((n, b) => n + b.items.length, 0);
  const when = noteTime(Date.now());
  const bmOf = (b) => b.items.filter((x) => x.kind === 'bm').length;
  const exOf = (b) => b.items.filter((x) => x.kind === 'ex').length;
  const hlOf = (b) => b.items.filter((x) => x.kind === 'hl').length;
  const noteOf = (b) => b.items.filter((x) => x.kind === 'hl' && x.note).length;
  const KIND = { bm: '书签', ex: '书摘', hl: '高亮' };
  const one = (it) => String(it.text || '（没有存原文）').replace(/\s*\n+\s*/g, ' ').trim();
  const noteLine = (it) => (it.note ? String(it.note).replace(/\s*\n+\s*/g, ' ').trim() : '');
  if (fmt === 'md') {
    const L = ['# 纸页 · 笔记', '', `> 导出于 ${when} · ${list.length} 本 · ${total} 条`, '', '---', ''];
    for (const b of list) {
      L.push(`## ${b.title}`, '', `阅读进度 ${Math.round(b.pct * 100)}% · 高亮 ${hlOf(b)}（批注 ${noteOf(b)}）· 书签 ${bmOf(b)} · 书摘 ${exOf(b)}`, '');
      let last = null;
      for (const it of b.items) {
        if (it.chTitle !== last) { L.push(`### ${it.chTitle}`, ''); last = it.chTitle; }
        const pos = it.pct != null ? ` · 章内 ${Math.round(it.pct * 100)}%` : '';
        L.push(`- **${KIND[it.kind] || '笔记'}** · ${noteTime(it.at)}${pos}`, `  > ${one(it)}`);
        if (noteLine(it)) L.push(`  >`, `  > **批注**：${noteLine(it)}`);
        L.push('');
      }
      L.push('---', '');
    }
    return L.join('\n');
  }
  const T = ['纸页 · 笔记', `导出于 ${when} · ${list.length} 本 · ${total} 条`, '='.repeat(48), ''];
  for (const b of list) {
    T.push(`■ ${b.title}（进度 ${Math.round(b.pct * 100)}%，高亮 ${hlOf(b)}（批注 ${noteOf(b)}），书签 ${bmOf(b)}，书摘 ${exOf(b)}）`, '');
    let last = null;
    for (const it of b.items) {
      if (it.chTitle !== last) { T.push(`  [${it.chTitle}]`); last = it.chTitle; }
      const pos = it.pct != null ? `  章内 ${Math.round(it.pct * 100)}%` : '';
      T.push(`  · ${KIND[it.kind] || '笔记'}  ${noteTime(it.at)}${pos}`, `      ${one(it)}`);
      if (noteLine(it)) T.push(`      批注：${noteLine(it)}`);
    }
    T.push('');
  }
  return T.join('\n');
}
function downloadNote(text, name) {
  const blob = new Blob([text], { type: 'text/plain;charset=utf-8' });
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
/* book 为空 = 导全部 */
function exportNotes(book) {
  const bid = book ? book.id : null;
  const ST = { kinds: 'both', fmt: 'md' };
  const list = () => collectNotes(bid, ST.kinds);
  const total = () => list().reduce((n, b) => n + b.items.length, 0);
  const first = total();
  if (!first) { Toast.show(bid ? '这本还没有高亮、批注或书摘' : '还没有任何高亮、批注或书摘'); return; }
  Modal.show({
    title: bid ? '导出这本的笔记' : '导出全部笔记',
    small: true,
    body: `
      <div class="set-list" style="margin-top:0">
        <div class="set-item">${ic('bookmark')}<div class="set-item-text"><b>内容</b><span>高亮带批注，书签记位置</span></div>
          <select class="field" id="nx-kind" style="width:132px;height:34px"><option value="both">全部</option><option value="hl">只有高亮与批注</option><option value="bm">只有书签</option><option value="ex">只有书摘</option></select></div>
        <div class="set-item">${ic('download')}<div class="set-item-text"><b>格式</b><span>Markdown 给 Obsidian / Notion</span></div>
          <select class="field" id="nx-fmt" style="width:132px;height:34px"><option value="md">Markdown</option><option value="txt">纯文本</option></select></div>
        <div class="set-item">${ic('note')}<div class="set-item-text"><b>将要导出</b><span id="nx-what">书签与书摘</span></div><b class="set-num" id="nx-num">${first} 条</b></div>
      </div>`,
    foot: `<button class="btn" data-act="go">${ic('download')} 导出</button><button class="btn" data-act="no">取消</button>`,
  });
  const sync = () => {
    $('#nx-num').textContent = total() + ' 条';
    $('#nx-what').textContent = ST.kinds === 'bm' ? '只有书签' : ST.kinds === 'ex' ? '只有书摘' : ST.kinds === 'hl' ? '只有高亮与批注' : '高亮、书签与书摘';
  };
  $('#nx-kind').onchange = (e) => { ST.kinds = e.target.value; sync(); };
  $('#nx-fmt').onchange = (e) => { ST.fmt = e.target.value; };
  $$('#modal-foot [data-act]').forEach((x) => (x.onclick = () => {
    if (x.dataset.act !== 'go') { Modal.close(); return; }
    const rows = list(); const n = rows.reduce((k, b) => k + b.items.length, 0);
    if (!n) { Toast.show('这个组合下没有条目'); return; }
    downloadNote(notesText(rows, ST.fmt), `纸页笔记-${bid ? noteSafeName(book.title) : '全部'}-${noteStamp()}.${ST.fmt}`);
    Modal.close(); Toast.show(`已导出 ${n} 条`);
  }));
}

function exportConfig() {
  const blob = new Blob([JSON.stringify(S.cfg, null, 2)], { type: 'application/json' });
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = CONFIG_NAME.replace('.json', '-备份.json'); a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  Toast.show('配置已导出');
}
async function importConfig(file) {
  try {
    const data = JSON.parse(await file.text());
    if (!data || typeof data !== 'object' || !data.books) throw new Error('格式不正确');
    S.cfg = mergeCfg(data); applySettings(); applyShelfTheme(); applyBrand(); Store.schedule(); renderShelf();
    Toast.show('配置已导入');
  } catch (e) { Toast.show('导入失败：' + e.message, { icon: 'info' }); }
}
/* 界面风格（皮肤）：paper = 原有的宣纸墨印；aerial = 仿 tvOS 的玻璃与系统色。
   皮肤只换界面这层壳，阅读器正文配色仍由 settings.theme 单独控制。 */
const SKINS = [{ v: 'paper', n: '纸感' }, { v: 'aerial', n: '苹果' }, { v: 'mono', n: '黑白' }];
/* 宫格是否铺满宽屏：只在设置了 shelf.fullWidth 时放开 .wrap，文字块仍限宽居中 */
function applyShelfWidth() {
  const root = document.documentElement;
  if (S.cfg.shelf && S.cfg.shelf.fullWidth) root.dataset.wide = '1';
  else delete root.dataset.wide;
}
function applyShelfTheme(opts) {
  const sh = S.cfg.shelf, st = S.cfg.settings;
  applyShelfWidth();
  const mode = sh.theme === 'auto' ? (systemDark.matches ? 'dark' : 'light') : sh.theme;
  const root = document.documentElement;
  const skin = SKINS.some((s) => s.v === sh.skin) ? sh.skin : 'paper';
  const prevSkin = root.dataset.skin;
  const swapPaper = (id) => {
    if (st.theme === id) return;
    st.theme = id;
    applySettings();
    if (S.cfgReady) Store.schedule();
    if (Reader.isOpen && Reader.layout) Reader.layout();
  };

  // 1) 皮肤专属纸色：换了皮肤，旧主题就不适用了，回到新皮肤的默认纸色。
  //    用户在设置里主动点皮肤时，「纸白」这种出厂值也跟着换（不然切到苹果还是米黄纸）；
  //    只是启动时读配置则不插手，免得把你在某皮肤下手选的纸色改掉。
  const cur = themeById(st.theme);
  const picked = !!(opts && opts.skinPicked);
  if (prevSkin && prevSkin !== skin && (cur.skin || (picked && st.theme === 'paper'))) swapPaper(SKIN_PAPER[skin][mode]);

  // 2) 界面明暗联动：只在明暗真的变了才动（启动那次不动，免得改掉你挑好的纸色）。
  //    手动选过背景之后 autoTheme 为 false，这里就不再插手，直到你点「跟随界面」。
  if (S.modeSeen && S.modeSeen !== mode && st.autoTheme !== false) swapPaper(SKIN_PAPER[skin][mode]);
  S.modeSeen = mode;

  root.dataset.mode = mode;
  root.dataset.skin = skin;
  $('#theme-swap').dataset.state = mode === 'dark' ? 'b' : 'a';
}
function cycleShelfTheme() {
  S.cfg.shelf.theme = document.documentElement.dataset.mode === 'dark' ? 'light' : 'dark'; Store.schedule(); applyShelfTheme();
}

