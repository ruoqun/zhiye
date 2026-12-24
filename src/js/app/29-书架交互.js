/* ---------- 书架交互 ---------- */
/* 清除一本书的全部记录：进度、书签、标签、收藏、分章规则、阅读时长一起没。
   顺手把 lastBook 归零 —— 不归零的话「接着读」入口和启动提示还指着这本已经归零的书，
   点进去发现是从第一页开始，看着像刚才没清干净。
   书架菜单和详情页两个入口共用，别再各写一遍：以前详情那条漏了 lastBook。 */
function clearBookProgress(book) {
  delete S.cfg.books[book.id];
  if (S.cfg.lastBook === book.id) S.cfg.lastBook = null;
  Store.schedule();
  renderShelf();
}
/* 一句话确认的壳：不可撤销的动作先写清代价，按钮上写动词而不是「确定」。
   「移除来源」「清空全部阅读记录」共用它 —— 以前一个内联一段 Modal.show、一个干脆没有。
   不需要「记住选择」：这类动作低频且代价大，省那一次点击不值当。
   okText 传的是动作本身（「移除来源」），不是「确定」，点了之后不用再回想自己确认了什么。 */
function confirmDo(o) {
  Modal.show({
    title: o.title, small: true,
    body: '<p style="line-height:1.75;margin:0">' + o.html + '</p>',
    foot: '<button class="btn btn--ghost" data-act="cf-no">取消</button>'
      + '<button class="btn ' + (o.ink ? 'btn--ink' : 'btn--danger') + '" data-act="cf-yes">' + o.okText + '</button>',
  });
  const no = $('[data-act="cf-no"]', $('#modal-foot'));
  const yes = $('[data-act="cf-yes"]', $('#modal-foot'));
  /* 取消后 onCancel 一般传的是「把上一层弹窗重新打开」——
     Modal.show 开头会 clearTimeout 掉关闭定时器，所以紧接着 show 能无缝接上，不用等动画 */
  if (no) no.onclick = () => { Modal.close(); if (o.onCancel) o.onCancel(); };
  if (yes) yes.onclick = () => { Modal.close(); o.onOk(); };
}
/* 移出「导入的文件」这条，和目录来源那条不是一回事：
   目录来源只记进 hidden 清单，设置里有「全部放回」，代价小且可逆，所以不拦；
   这条要从 files 清单里摘掉，同时把这本书的配置一起删 —— 进度、书签、标签都没了，
   也没有「放回」，要重新导入这个文件才会回到书架。所以这一条要问。
   lastBook 顺手归零：scan() 里虽然有兜底，但别把正确性押在另一处代码上。 */
function dropImportedBook(b) {
  confirmDo({
    title: '把这本移出书架？',
    html: `「<b>${esc(dispTitle(b.title))}</b>」是导入的文件，移出时<b>进度、书签、标签会一起删掉</b>，`
      + '也没有「放回」，要重新导入这个文件才会回到书架。<br>硬盘上的文件一个都不动。',
    okText: '移出书架',
    onOk: () => {
      for (const s of S.srcs) if (s.kind === 'files' && s.files) {
        s.files = s.files.filter((f) => s.prefix + 'file:' + f.name !== b.id);
        s.name = (MOBILE ? '导入的 ' : '拖入的 ') + s.files.length + ' 个文件';
      }
      syncPrimary(); saveSrcs();
      delete S.cfg.books[b.id];
      if (S.cfg.lastBook === b.id) S.cfg.lastBook = null;
      Store.schedule(); scan();
    },
  });
}
function toggleFav(b, btn) {
  const c = bookCfg(b.id); c.favorite = !c.favorite; Store.schedule();
  if (c.favorite) likeBurst(btn);
  renderShelf();
}
/* 插图菜单：点图是「放大」（v2.15），长按 / 右键给一整套看图动作。
   图走 blob:，同源，所以 fetch 拿得到原图，另存和复制都能做到像素级保真。 */
const IMGTAP = { t: 0 };   // 最近一次「长按图片弹菜单」的时刻，用来吞掉随后紧跟的 contextmenu
async function imgBlob(img) {
  const src = img.currentSrc || img.src;
  if (!src) throw new Error('no src');
  const r = await fetch(src); if (!r.ok) throw new Error('fetch'); return await r.blob();
}
async function saveImg(img) {
  try {
    const blob = await imgBlob(img);
    const sub = (blob.type.split('/')[1] || 'png').toLowerCase();
    const ext = sub === 'jpeg' ? 'jpg' : sub === 'svg+xml' ? 'svg' : sub.replace('+xml', '');
    const base = (img.getAttribute('alt') || '插图').replace(/[\\/:*?"<>|\s]+/g, '').slice(0, 40) || '插图';
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob); a.download = base + '.' + ext;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
    Toast.show('已保存图片', { icon: 'download' });
  } catch (e) { Toast.show('这张图取不到原始数据，可能已失效', { icon: 'info' }); }
}
async function copyImg(img) {
  try {
    if (!navigator.clipboard || !window.ClipboardItem) throw new Error('unsupported');
    const blob = await imgBlob(img);
    let png = blob;
    if (blob.type !== 'image/png') {                    // 剪贴板只认 png，jpeg/gif 先过一遍 canvas
      const bmp = await createImageBitmap(blob);
      const cv = document.createElement('canvas'); cv.width = bmp.width; cv.height = bmp.height;
      cv.getContext('2d').drawImage(bmp, 0, 0);
      png = await new Promise((res, rej) => cv.toBlob((x) => (x ? res(x) : rej(new Error('toBlob'))), 'image/png'));
    }
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': png })]);
    Toast.show('已复制图片', { icon: 'copy' });
  } catch (e) { Toast.show('复制失败，先用「另存图片」', { icon: 'info' }); }
}
function imgMenu(img, at) {
  const z = Reader.zoom, inZoom = img && img.id === 'iz-img' && !!z;
  const w = img ? img.naturalWidth : 0, h = img ? img.naturalHeight : 0;
  const head = w && h ? `${w} × ${h} 像素` : '插图';
  const items = inZoom
    ? [
      { heading: head },
      { label: '适应窗口', icon: 'minimize', checked: z.sc <= 1.02, onClick: () => { z.sc = 1; z.x = 0; z.y = 0; Reader.zoomApply(); } },
      { label: '原始大小', icon: 'maximize', checked: z.sc > 1.02, onClick: () => { z.sc = z.raw; z.x = 0; z.y = 0; Reader.zoomApply(); } },
      '-',
      { label: '另存图片…', icon: 'download', onClick: () => saveImg(img) },
      { label: '复制图片', icon: 'copy', onClick: () => copyImg(img) },
      '-',
      { label: '关闭大图', icon: 'x', onClick: () => Reader.closeZoom() },
    ]
    : [
      { heading: head },
      { label: '查看大图', icon: 'eye', onClick: () => Reader.zoomImg(img) },
      { label: '另存图片…', icon: 'download', onClick: () => saveImg(img) },
      { label: '复制图片', icon: 'copy', onClick: () => copyImg(img) },
    ];
  showMenu(at || img, items, { rd: $('#reader').dataset.theme });
}

function bookMenu(b, anchor) {
  const c = S.cfg.books[b.id] || {};
  showMenu(anchor, [
    { heading: dispTitle(b.title) },
    { label: '查看详情', icon: 'info', onClick: () => showDetail(b) },
    { label: '选择多本…', icon: 'check', onClick: () => Sel.enter(b.id) },
    { label: bookTags(b.id).length ? '标签：' + bookTags(b.id).join('、') : '标签…', icon: 'tag', onClick: () => openTagDialog(b) },
    { label: '过滤规则…', icon: 'filter', onClick: () => openRules(b) },
    { label: '分章规则…', icon: 'toc', onClick: () => openTocRule(b) },
    { label: '导出笔记…', icon: 'note', onClick: () => exportNotes(b) },
    { label: c.favorite ? '取消收藏' : '收藏', icon: 'heart', onClick: () => { const cc = bookCfg(b.id); cc.favorite = !cc.favorite; Store.schedule(); renderShelf(); } },
    { label: bookState(b) === 'done' ? '标为未读' : '标为已读完', icon: 'check', onClick: () => { const cc = bookCfg(b.id); cc.finished = bookState(b) !== 'done'; if (cc.finished) cc.percent = 1; else { cc.percent = 0; cc.progress = null; } Store.schedule(); renderShelf(); } },
    { label: '从头开始读', icon: 'rotate', onClick: () => confirmRestart(b, 'progress', () => restartBook(b)) },
    '-',
    { label: '清除本书进度', icon: 'trash', danger: true, onClick: () => { clearBookProgress(b); Toast.show('已清除「' + b.title + '」的进度'); } },
    ...(b.file && S.srcs.some((s) => s.kind === 'files') ? [{ label: '移出书架', icon: 'x', danger: true, onClick: () => dropImportedBook(b) }] : []),
    ...(!b.file && S.srcs.some((s) => s.kind === 'dir') ? [{ label: '移出书架', icon: 'x', danger: true, onClick: () => hideBook(b.id) }] : []),
  ]);
}
/* 规则列表的 HTML：只读 S.cfg.rules 与开关表，不碰 DOM。
   以前这二十来行连同一组事件绑定挤在 paintList 里，改个文案要往下翻过绑定才敢确认没改错。 */
function ruleSwitchHTML(attr, v) { return `<button class="rule-sw" ${attr} aria-pressed="${v ? 'true' : 'false'}" title="开 / 关"><i></i></button>`; }

/* 规则编辑面的 HTML，同样只读 ST 与 bid */
function ruleEditHTML(ST, bid) {
  /* 模板里到处是 r.xxx（正在编辑的这条规则），原来是 paintEdit 里的局部变量，搬出来后得自己取 */
  const r = (ST && ST.ed) || {};
  return `
      <div class="set-row" style="gap:8px"><input class="field" id="rule-name" placeholder="名称，可留空" maxlength="20" value="${esc(r.name || '')}" style="flex:1;min-width:0"></div>
      <div class="set-row" style="margin-top:12px"><label style="width:66px">类型</label><div class="seg" id="rule-kind"><button data-v="frag" aria-pressed="${ST.kind !== 'line'}">删掉命中的字</button><button data-v="line" aria-pressed="${ST.kind === 'line'}">整段命中就删</button></div></div>
      <div class="set-row" style="margin-top:12px;align-items:flex-start"><label style="width:66px;padding-top:9px">表达式</label><textarea class="field field--area" id="rule-pat" rows="3" placeholder="正则。例如：本章未完|请记住本站&#10;或者：［\\d+］" style="flex:1;min-width:0;font-family:ui-monospace,Menlo,monospace;font-size:13px;line-height:1.55">${esc(r.pat || '')}</textarea></div>
      ${ST.kind === 'line' ? '' : `<div class="set-row" style="margin-top:10px"><label style="width:66px">替换为</label><input class="field" id="rule-rep" placeholder="留空就是直接删掉" value="${esc(r.rep || '')}" style="flex:1;min-width:0"></div>`}
      ${bid ? `<div class="set-row" style="margin-top:12px"><label style="width:66px">范围</label><div class="seg" id="rule-scope"><button data-v="book" aria-pressed="${ST.scope === 'book'}">只对这本书</button><button data-v="all" aria-pressed="${ST.scope === 'all'}">所有书</button></div></div>` : ''}
      <div class="set-group" style="margin-top:16px"><h4 style="margin:0 0 6px">试一段</h4>
        <textarea class="field field--area" id="rule-try" rows="2" style="min-height:54px;width:100%;font-size:13px" placeholder="粘一段正文进来，看看会不会误伤">${esc(ST.sample || '')}</textarea>
        <div class="rule-prev" id="rule-prev"></div></div>`;
}

function rulesListHTML(bid, on) {
  const all = S.cfg.rules || [];
  const mine = all.filter((r) => (bid ? r.bookId === bid : !r.bookId));
  const globals = bid ? all.filter((r) => !r.bookId) : [];
    let html = `<div class="panel-tip" style="padding:0;border:0;margin:0 0 12px;line-height:1.7">规则只作用于显示：解析出来的正文一个字都不动，检索、书签、进度的坐标基座不变，只是那一段变短或整段消失。改完当前章会自动重排。</div>`;
    html += `<div class="set-group"><h4 style="margin:0 0 2px">内置规则</h4>`;
    html += RULE_BUILTIN.map((b) => {
      const v = Object.prototype.hasOwnProperty.call(on, b.id) ? on[b.id] : b.on;
      return `<div class="rule-row">${ruleSwitchHTML(`data-bon="${b.id}"`, v)}<div class="rule-main"><div class="rule-name">${esc(b.name)}<span class="rule-tag">${b.kind === 'line' ? '整段' : '片段'}</span></div><div class="rule-pat">${esc(b.tip || '')}</div></div></div>`;
    }).join('');
    html += `</div>`;

    html += `<div class="set-group"><h4 style="margin:14px 0 2px">${bid ? '只对这本书' : '自定义规则'}</h4>`;
    if (!mine.length) html += `<div class="rule-empty">还没有。点下面的「＋ 新建规则」，比如把某本书里反复出现的站点名整行删掉。</div>`;
    else html += mine.map((r) => {
      const ok = (() => { try { new RegExp(r.pat); return true; } catch (e) { return false; } })();
      return `<div class="rule-row">${ruleSwitchHTML(`data-ron="${esc(r.id)}"`, r.on !== false)}<div class="rule-main"><div class="rule-name">${esc(r.name || r.pat)}<span class="rule-tag">${r.kind === 'line' ? '整段' : '片段'}</span>${ok ? '' : '<span class="rule-tag is-bad">表达式有误</span>'}</div><div class="rule-pat">${esc(r.pat)}${r.kind !== 'line' && r.rep ? ' → ' + esc(r.rep) : ''}</div></div><button class="btn btn--sm" data-redit="${esc(r.id)}">改</button><button class="btn btn--sm btn--danger" data-rdel="${esc(r.id)}">删</button></div>`;
    }).join('');
    html += `</div>`;

    if (globals.length) {
      html += `<div class="set-group"><h4 style="margin:14px 0 2px">全局自定义规则</h4><div class="rule-note">这些对所有书生效，到书架设置里改。</div>`;
      html += globals.map((r) => `<div class="rule-row is-ro">${ruleSwitchHTML(`data-gon="${esc(r.id)}"`, r.on !== false)}<div class="rule-main"><div class="rule-name">${esc(r.name || r.pat)}<span class="rule-tag is-book">全局</span></div><div class="rule-pat">${esc(r.pat)}</div></div><button class="btn btn--sm" data-redit="${esc(r.id)}">改</button><button class="btn btn--sm btn--danger" data-rdel="${esc(r.id)}">删</button></div>`).join('');
      html += `</div>`;
    }

  return html;
}

function openRules(book) {
  const bid = book ? book.id : null;
  const bname = book ? dispTitle(book.title) : '';
  const ST = { mode: 'list', ed: null, kind: 'frag', scope: bid ? 'book' : 'all', isNew: false, sample: '' };

  const reloadIfOpen = () => {
    Store.schedule();
    const rd = (typeof Reader !== 'undefined') ? Reader : null;
    if (rd && rd.isOpen && (!bid || (rd.book && rd.book.id === bid))) rd.loadChapter(rd.ci, rd.offset || 0, { instant: true });
  };


  const paintList = () => {
    ST.mode = 'list';
    $('#modal-title').textContent = bid ? '过滤规则 · ' + bname : '过滤规则';
    $('#modal-body').innerHTML = rulesListHTML(bid, ruleOnMap());
    $('#modal-foot').innerHTML = `<button class="btn btn--accent" data-new>${ic('plus')} 新建规则</button><button class="btn btn--ghost" data-act="close">关闭</button>`;
    $('[data-act="close"]', $('#modal-foot')).onclick = () => Modal.close();
    $('[data-new]', $('#modal-foot')).onclick = () => newRule();

    $$('[data-bon]', $('#modal-body')).forEach((b) => (b.onclick = () => {
      const k = b.dataset.bon, onm = ruleOnMap();
      const cur = Object.prototype.hasOwnProperty.call(onm, k) ? onm[k] : RULE_BUILTIN.find((x) => x.id === k).on;
      onm[k] = !cur;
      reloadIfOpen(); paintList();
    }));
    $$('[data-ron], [data-gon]', $('#modal-body')).forEach((b) => (b.onclick = () => {
      const id = b.dataset.ron || b.dataset.gon;
      const r = (S.cfg.rules || []).find((x) => x.id === id); if (!r) return;
      r.on = r.on === false; reloadIfOpen(); paintList();
    }));
    $$('[data-redit]', $('#modal-body')).forEach((b) => (b.onclick = () => {
      const r = (S.cfg.rules || []).find((x) => x.id === b.dataset.redit); if (!r) return;
      ST.mode = 'edit'; ST.isNew = false; ST.kind = r.kind === 'line' ? 'line' : 'frag';
      ST.scope = r.bookId ? 'book' : 'all'; ST.sample = ''; ST.ed = JSON.parse(JSON.stringify(r));
      paintEdit();
    }));
    $$('[data-rdel]', $('#modal-body')).forEach((b) => (b.onclick = () => {
      S.cfg.rules = (S.cfg.rules || []).filter((x) => x.id !== b.dataset.rdel);
      reloadIfOpen(); paintList(); Toast.show('规则已删除');
    }));
  };

  const newRule = () => {
    if ((S.cfg.rules || []).length >= RULE_MAX) { Toast.show(`最多 ${RULE_MAX} 条自定义规则`, { icon: 'info' }); return; }
    ST.mode = 'edit'; ST.isNew = true; ST.kind = 'frag'; ST.scope = bid ? 'book' : 'all'; ST.sample = '';
    ST.ed = { id: 'r' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5), pat: '', rep: '', kind: 'frag', on: true, bookId: bid || null };
    paintEdit();
  };

  const paintEdit = () => {
    ST.mode = 'edit';
    const r = ST.ed;
    $('#modal-title').textContent = ST.isNew ? '新建过滤规则' : '改过滤规则';
    $('#modal-body').innerHTML = ruleEditHTML(ST, bid);
    $('#modal-foot').innerHTML = `<button class="btn btn--accent" data-act="save">${ic('check')} 保存</button><button class="btn btn--ghost" data-act="back">返回</button>`;

    const updatePrev = () => {
      const box = $('#rule-prev'); if (!box) return;
      const pat = $('#rule-pat').value, sample = $('#rule-try').value;
      if (!pat.trim()) { box.textContent = '先写表达式'; box.className = 'rule-prev'; return; }
      if (!sample) { box.textContent = '上面粘一段就能看效果'; box.className = 'rule-prev'; return; }
      try {
        const re = new RegExp(pat, ST.kind === 'line' ? 'i' : 'g');
        if (ST.kind === 'line') { box.textContent = re.test(sample) ? '整段会被删掉' : '不会命中这段'; box.className = 'rule-prev' + (re.test(sample) ? ' is-hit' : ''); }
        else { const out = sample.replace(re, ($('#rule-rep') || {}).value || ''); box.textContent = out ? out : '（清空）'; box.className = 'rule-prev' + (out !== sample ? ' is-hit' : ''); }
      } catch (e) { box.textContent = '正则写错了：' + e.message; box.className = 'rule-prev is-bad'; }
    };
    const syncEd = () => {
      const pe = $('#rule-pat'); if (pe) ST.ed.pat = pe.value;
      const ne = $('#rule-name'); if (ne) ST.ed.name = ne.value;
      const re2 = $('#rule-rep'); if (re2) ST.ed.rep = re2.value;
      const te = $('#rule-try'); if (te) ST.sample = te.value;
    };
    $$('#rule-kind button').forEach((b) => (b.onclick = () => { syncEd(); ST.kind = b.dataset.v; paintEdit(); }));
    const sc = $('#rule-scope');
    if (sc) $$('button', sc).forEach((b) => (b.onclick = () => { syncEd(); ST.scope = b.dataset.v; paintEdit(); }));
    ['#rule-pat', '#rule-try', '#rule-rep'].forEach((sel) => { const el = $(sel); if (el) el.addEventListener('input', () => { ST.sample = $('#rule-try').value; updatePrev(); }); });
    updatePrev();
    const patEl = $('#rule-pat'); if (patEl) setTimeout(() => patEl.focus(), 30);

    $('[data-act="back"]', $('#modal-foot')).onclick = () => { paintList(); };
    $('[data-act="save"]', $('#modal-foot')).onclick = () => {
      const pat = $('#rule-pat').value.trim();
      if (!pat) { Toast.show('表达式不能为空', { icon: 'info' }); return; }
      try { new RegExp(pat); } catch (e) { Toast.show('正则写错了：' + e.message, { icon: 'info' }); return; }
      const nameEl = $('#rule-name'), repEl = $('#rule-rep');
      const out = { id: ST.ed.id, name: (nameEl.value || '').trim().slice(0, 20), pat, kind: ST.kind, on: ST.ed.on !== false, rep: repEl ? repEl.value : '' };
      const bookId = bid && ST.scope === 'book' ? bid : null;
      if (bookId) out.bookId = bookId;
      if (ST.isNew) { S.cfg.rules = [...(S.cfg.rules || []), out]; }
      else { S.cfg.rules = (S.cfg.rules || []).map((x) => (x.id === out.id ? { ...x, ...out } : x)); }
      reloadIfOpen(); paintList(); Toast.show(ST.isNew ? '规则已添加' : '规则已更新');
    };
  };

  Modal.show({ title: bid ? '过滤规则 · ' + bname : '过滤规则', body: '<div></div>', foot: '<button class="btn btn--ghost" data-act="close">关闭</button>', cls: 'modal--rules' });
  paintList();
}

function openTagDialog(b) {
  const paint = () => {
    const cur = bookTags(b.id);
    const pool = allTagNames().filter((t) => !cur.includes(t));
    const now = cur.length
      ? cur.map((t) => `<button class="tag-chip" data-rm="${esc(t)}" title="点一下摘掉">${esc(t)}<span>×</span></button>`).join('')
      : '<span class="tag-empty">还没打标签</span>';
    $('#modal-body').innerHTML = `
      <div class="tag-pick" id="tag-now">${now}</div>
      <div class="set-row" style="margin-top:10px;gap:8px"><input class="field" id="tag-in" placeholder="输一个词，回车加上" maxlength="${TAG_LEN}" style="flex:1;min-width:0"><button class="btn btn--sm btn--accent" id="tag-add">${ic('plus')} 加上</button></div>
      ${pool.length ? `<div class="tag-pool"><div class="tag-pool-h">已经用过的标签，点一下就加</div>${pool.map((t) => `<button class="tag-pool-i" data-pick="${esc(t)}">${esc(t)}</button>`).join('')}</div>` : ''}
      <div class="panel-tip" style="padding:0;border:0;margin-top:10px">一个标签最多 ${TAG_LEN} 个字，一本书最多 ${TAG_MAX} 个。标签会自己出现在书架的「标签」页里，不用另外建合集。</div>`;
    const add = (v) => {
      if (bookTags(b.id).length >= TAG_MAX) { Toast.show(`一本书最多 ${TAG_MAX} 个标签`, { icon: 'info' }); return; }
      const n = normTag(v); if (!n) return;
      if (bookTags(b.id).includes(n)) { Toast.show('这个标签已经有了', { icon: 'info' }); return; }
      setBookTags(b.id, [...bookTags(b.id), n]); paint(); renderShelf();
    };
    $('#tag-add').onclick = () => add($('#tag-in').value);
    const tin = $('#tag-in'); if (tin) { tin.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); add(tin.value); } }); tin.focus(); }
    $$('[data-rm]', $('#modal-body')).forEach((x) => (x.onclick = () => {
      setBookTags(b.id, bookTags(b.id).filter((t) => t !== x.dataset.rm)); paint(); renderShelf();
    }));
    $$('[data-pick]', $('#modal-body')).forEach((x) => (x.onclick = () => add(x.dataset.pick)));
  };
  Modal.show({
    title: '标签 · ' + dispTitle(b.title),
    body: '<div class="tag-pick"></div>',
    foot: `<button class="btn btn--ghost" data-act="close">关闭</button>`,
  });
  paint();
  const cl = $('[data-act="close"]', $('#modal-foot')); if (cl) cl.onclick = () => Modal.close();
}
function showDetail(b) {
  const c = S.cfg.books[b.id] || {}, m = c.meta || {};
  const mi = m.info || {};      /* OPF 里的书目信息：系列 / 出版 / ISBN / 语言 / 简介 */
  Modal.show({
    title: '书籍详情', small: false,
    body: `<div class="detail">${coverHTML(b)}<div><h3>${esc(dispTitle(b.title))}</h3>
      <dl class="kv"><dt>文件</dt><dd>${esc(b.name)}</dd>${m.author ? `<dt>作者</dt><dd>${esc(m.author)}</dd>` : ''}${mi.series ? `<dt>系列</dt><dd>${esc(mi.series)}${mi.seriesIndex ? ` · 第 ${mi.seriesIndex} 卷` : ''}</dd>` : ''}${mi.publisher || mi.date ? `<dt>出版</dt><dd>${esc([mi.publisher, mi.date].filter(Boolean).join(' · '))}</dd>` : ''}${mi.isbn ? `<dt>ISBN</dt><dd>${esc(mi.isbn)}</dd>` : ''}${mi.lang ? `<dt>语言</dt><dd>${esc(mi.lang)}</dd>` : ''}<dt>节数</dt><dd>${m.chapters ? fmt.num(m.chapters) + ' 节' : '未索引'}</dd><dt>字数</dt><dd>${m.length ? fmt.wan(m.length) : '—'}</dd><dt>大小</dt><dd>${fmt.bytes(b.size)}</dd>${m.encoding ? `<dt>编码</dt><dd>${esc(m.encoding.toUpperCase())}</dd>` : ''}<dt>进度</dt><dd>${(bookPct(b) * 100).toFixed(1)}%</dd><dt>累计阅读</dt><dd>${fmt.dur(c.readTime || 0)}</dd><dt>最近阅读</dt><dd>${c.lastRead ? fmt.rel(c.lastRead) : '从未'}</dd><dt>高亮 / 书签 / 书摘</dt><dd>${(c.hls || []).length} / ${(c.bookmarks || []).length} / ${(c.excerpts || []).length}</dd><dt>标签</dt><dd>${bookTags(b.id).length ? bookTags(b.id).map((t) => `<span class="tag-inline">${esc(t)}</span>`).join('') : '—'}</dd></dl>
      ${mi.fixed ? `<p class="detail-warn">${ic('info')} 这本是固定版式（pre-paginated），纸页按流式重排，图文位置可能对不上。</p>` : ''}
      ${mi.desc ? `<p class="detail-desc">${esc(mi.desc)}</p>` : ''}
      <div class="detail-acts"><button class="btn btn--ink" data-act="read">${ic('book')} ${c.progress ? '继续阅读' : '开始阅读'}</button><button class="btn" data-act="start">${ic('rotate')} 从头读</button><button class="btn ${c.favorite ? 'btn--accent' : ''}" data-act="fav">${ic('heart')} ${c.favorite ? '已收藏' : '收藏'}</button><button class="btn" data-act="tag">${ic('tag')} 标签</button><button class="btn" data-act="diag">${ic('info')} 解析诊断</button></div></div></div>`,
    foot: `<button class="btn btn--ghost btn--danger" data-act="clear">${ic('trash')} 清除进度</button><div class="spacer"></div><button class="btn" data-act="close">关闭</button>`,
  });
  const body = $('#modal-body'), foot = $('#modal-foot');
  const act = (name, fn) => $$(`[data-act="${name}"]`, $('#modal')).forEach((x) => (x.onclick = () => fn(x)));
  act('read', () => { Modal.close(); Reader.open(b, c.progress || { c: 0, o: 0 }); });
  /* 点「从头读」先问一句：取消就退回详情，别让人以为窗是自己关的 */
  act('start', () => confirmRestart(b, 'progress', () => { Modal.close(); restartBook(b); }, null, () => showDetail(b)));
  /* 写入一定要走 bookCfg：上面的 c 是渲染快照，配置被删过（比如刚点过「清除进度」）时
     它只是个临时空对象，改它等于什么都没存 —— 按钮会显示「已收藏」，卡片上却还是空心 */
  act('fav', (x) => { const cc = bookCfg(b.id); cc.favorite = !cc.favorite; Store.schedule(); x.className = 'btn ' + (cc.favorite ? 'btn--accent' : ''); x.innerHTML = `${ic('heart')} ${cc.favorite ? '已收藏' : '收藏'}`; renderShelf(); });
  act('clear', () => { clearBookProgress(b); Modal.close(); Toast.show('已清除进度'); });
  act('tag', () => { Modal.close(); openTagDialog(b); });
  /* 解析诊断：书能打开、正文却不对时，这一屏能看出到底是条目缺失、大小写成 0，
     还是 spine 本身只有一节。没有它，只能对着目录猜 */
  act('diag', async () => {
    let cc = Lib.cache.get(b.id);
    if (!cc) {
      Modal.show({ title: '解析诊断', small: false, body: '<p class="diag-wait">正在解析这本书，大文件要等一会儿…</p>', foot: `<button class="btn" data-act="close">关闭</button>` });
      $('[data-act="close"]', $('#modal-foot')).onclick = () => Modal.close();
      try { cc = await Lib.getContent(b); }
      catch (e) { showDiagText(`「${b.name}」解析失败\n\n${(e && e.message) || e}`); return; }
    }
    showDiagText(diagText(b, cc));
  });
  act('close', () => Modal.close());
}
/* 一屏说清这本书是怎么解析出来的。字段全是解析时顺手记下的，
   不额外读盘：有缓存就看缓存，没有才解析一次 */
function diagText(b, c) {
  const d = (c && c.epub && c.epub.diag) || null;
  const chs = (c && c.chapters) || [];
  if (!d) {
    return [`纸页 ${APP_VER} · 解析诊断`, '', `文件  ${b.name}  ${fmt.bytes(b.size)}`,
      '', '这本不是 EPUB，没有压缩包结构可看。',
      `章节  ${chs.length} 节 · 字数  ${((c && c.text) || '').length}`].join('\n');
  }
  const L = [`纸页 ${APP_VER} · 解析诊断`, '', `文件  ${b.name}  ${fmt.bytes(d.bytes)}`];
  L.push(`条目  ${d.entries} 条（清单声明 ${d.n} · 实际走 ${d.walked} · 跳过坏记录 ${d.gaps}${d.zip64 ? ' · Zip64' : ''}）`);
  L.push(`零长度  ${d.zeroSize || 0} 条（大小写在数据后面）`);
  L.push(`补扫  本地头 ${d.local ? d.local.heads : 0} 个 · 新增 ${d.fromLocal || 0} · 改正 ${d.fixed || 0} · 流式 ${d.dd || 0}`);
  L.push(`spine  ${d.spine} 项${d.spineFilled ? `（按目录补了 ${d.spineFilled} 项）` : ''} · 章节 ${chs.length} 节 · 丢节 ${d.lost}`);
  if (d.samples && d.samples.length) L.push(`丢的节  ${d.samples.map((x) => `${x.path}（${x.why}）`).join('；')}`);
  if (d.spineHead && d.spineHead.length) L.push(`spine 前几项  ${d.spineHead.join('  ')}`);
  L.push(`正文  ${((c.text) || '').length} 字 · 目录 ${((c.toc) || []).length} 项`);
  L.push('', '条目数对不上、或零长度全是正文时，这本书的压缩包有问题；',
    'spine 只有 1 项而目录很长时，书本身是一个大文件靠锚点分节，纸页按一节处理。');
  return L.join('\n');
}
function showDiagText(text) {
  Modal.show({
    title: '解析诊断', small: false,
    body: `<pre style="margin:0;max-height:56vh;overflow:auto;white-space:pre-wrap;word-break:break-all;font-size:12px;line-height:1.8;user-select:text">${esc(text)}</pre>`,
    foot: `<button class="btn btn--ink" data-act="copy">${ic('copy')} 复制</button><div class="spacer"></div><button class="btn" data-act="close">关闭</button>`,
  });
  const pre = $('#modal-body pre');
  $('[data-act="copy"]', $('#modal-foot')).onclick = async () => {
    try { await navigator.clipboard.writeText(text); Toast.show('诊断信息已复制，发给作者即可'); }
    catch (e) {
      const r = document.createRange(); r.selectNodeContents(pre);
      const sel = window.getSelection(); sel.removeAllRanges(); sel.addRange(r);
      Toast.show('已选中，按 Ctrl/⌘ + C 复制');
    }
  };
  $('[data-act="close"]', $('#modal-foot')).onclick = () => Modal.close();
}
function srcRowHTML(s) {
  const desc = s.kind === 'dir'
    ? (s.prefix === '' ? (s.writable ? '进度保存在这里的「' + DATA_DIR + '/' + CONFIG_NAME + '」' : '只读，进度暂存在浏览器') : (s.writable ? '可写文件夹' : '只读文件夹'))
    : (s.files ? s.files.slice(0, 2).map((f) => f.name.replace(/\.(?:txt|epub)$/i, '')).join('、') + (s.files.length > 2 ? ` 等 ${s.files.length} 本` : '') + ' · 进度暂存浏览器' : '需要重新导入文件');
  return `<div class="set-item src-row${s.enabled ? '' : ' is-off'}">
    <input type="checkbox" class="src-ck" data-src-on="${s.id}"${s.enabled ? ' checked' : ''} aria-label="启用 ${esc(s.name)}">
    <div class="set-item-text"><b>${esc(s.name)}${s.prefix === '' && s.kind === 'dir' ? ' <span class="src-badge">主</span>' : ''}</b><span>${desc}${s.needsAuth ? ' · 需要重新授权' : ''}</span></div>
    ${s.needsAuth && s.handle ? `<button class="btn btn--sm" data-src-auth="${s.id}">授权</button>`
      : (s.kind === 'dir' && s.handle && !s.writable ? `<button class="btn btn--sm btn--ghost" data-src-auth="${s.id}" title="授权后，进度和书签会写进这个文件夹的 ${DATA_DIR}/${CONFIG_NAME}">允许写入</button>` : '')}
    <button class="btn btn--sm btn--ghost" data-src-rm="${s.id}">移除</button>
  </div>`;
}
/* 设置面板：一段 HTML、一段绑定。以前两段搅在一个 146 行的函数里，
   改个文案要往下翻过四十行绑定代码才确认自己没改错地方。 */
function settingsBodyHTML(sh) {
  const rows = [
    { k: 'recent', n: '最近阅读' }, { k: 'title', n: '书名' }, { k: 'progress', n: '阅读进度' }, { k: 'size', n: '文件大小' }, { k: 'added', n: '加入时间' },
  ];
  return `
    <h4>书架来源</h4>
    <div class="set-list">${S.srcs.length ? '' : `<div class="set-item"><div class="set-item-text"><b>还没有来源</b><span>添加一个放着书的文件夹，或直接导入文件</span></div></div>`}${S.srcs.map(srcRowHTML).join('')}</div>
    <div class="src-acts">
      ${CAN_DIR ? `<button class="btn btn--sm" data-act="pick">${ic('folder-open')} 添加文件夹</button>` : ''}
      <button class="btn btn--sm ${CAN_DIR ? 'btn--ghost' : ''}" data-act="pick-files">${ic('upload')} 添加文件</button>
      <button class="btn btn--sm btn--ghost" data-act="rescan">${ic('refresh')} 重新扫描</button>
    </div>
    <p class="src-hint">勾选的来源才会出现在书架上；取消勾选只是暂时不看，不会动硬盘里的文件。</p>
    ${S.cfg.hidden.length ? `<div class="src-acts"><span class="src-hint" style="margin:0">已移出书架 ${S.cfg.hidden.length} 本（文件还在原处，只是不显示）</span><button class="btn btn--sm btn--ghost" data-act="unhide">${ic('rotate')} 全部放回</button></div>` : ''}
    ${S.srcs.some((s) => s.kind === 'dir') ? `<p class="src-hint">上次扫描：${S.snapAt ? fmt.rel(S.snapAt) : '还没扫过'} · ${[...S.books.values()].filter((b) => !b.file).length} 本。刷新页面不重扫文件夹，新放进去的 txt 点一次「重新扫描」。</p>` : ''}
    <h4>外观与排序</h4>
    <div class="set-list">
      <div class="set-item set-item--seg">${ic('monitor')}<div class="set-item-text"><b>界面风格</b><span>阅读器里的纸色不受影响</span></div>
        <div class="segbar" id="set-skin" role="group" aria-label="界面风格">${SKINS.map((s) => `<button data-v="${s.v}" aria-pressed="${s.v === (sh.skin || 'paper')}">${s.n}</button>`).join('')}</div></div>
      <div class="set-item">${ic('sun')}<div class="set-item-text"><b>书架外观</b><span>阅读器内的背景在阅读时单独设置</span></div>
        <select class="field" id="set-theme" style="width:130px;height:34px"><option value="auto">跟随系统</option><option value="light">浅色</option><option value="dark">深色</option></select></div>
      <div class="set-item">${ic('sort')}<div class="set-item-text"><b>默认排序</b></div>
        <select class="field" id="set-sort" style="width:130px;height:34px">${rows.map((r) => `<option value="${r.k}">${r.n}</option>`).join('')}</select></div>
      <div class="set-item">${ic('book')}<div class="set-item-text"><b>书架单页项数</b><span>各标签通用，超过这个数才分页，默认 200</span></div>
        <input class="field" id="set-per" type="number" min="10" max="2000" step="10" inputmode="numeric" value="${perPageOf()}" style="width:96px;height:34px;text-align:center"></div>
      <div class="set-item">${ic('eye')}<div class="set-item-text"><b>书名显示过滤</b><span>书名里出现的这些字符不显示，留空则原样显示</span></div>
        <input class="field" id="set-title-strip" value="${esc(sh.titleStrip || '')}" placeholder="【】「」《》" style="width:140px;height:34px;text-align:center"></div>
      <div class="set-item">${ic('maximize')}<div class="set-item-text"><b>宫格铺满宽屏</b><span>大屏上一行放更多书；不勾选时宫格限宽居中</span></div>
        <button class="t-toggle" id="set-wide" role="switch" data-on="${!!sh.fullWidth}" aria-label="宫格铺满宽屏"><span class="t-toggle-thumb"></span></button></div>
    </div>
    <h4>正文过滤</h4>
    <div class="set-list">
      <div class="set-item">${ic('filter')}<div class="set-item-text"><b>过滤规则</b><span>清掉乱码、错误解码残留和夹带的广告行；也可以只对某一本生效</span></div><button class="btn btn--sm" id="set-rules">管理</button></div>
    </div>
    <h4>书目信息</h4>
    <div class="set-list">
      <div class="set-item">${ic('tag')}<div class="set-item-text"><b>按书里自带的信息打标签</b><span>读 EPUB 的主题词与系列名，自动加进标签；关着时一条都不加</span></div>
        <button class="t-toggle" id="set-autotag" role="switch" data-on="${!!S.cfg.autoTag}" aria-label="按书里信息自动打标签"><span class="t-toggle-thumb"></span></button></div>
    </div>
    <h4>个性化</h4>
    ${identityHTML()}
    <h4>数据</h4>
    <div class="set-list">
      <div class="set-item">${ic('note')}<div class="set-item-text"><b>导出笔记</b><span>书签与书摘导成 Markdown / 纯文本</span></div><button class="btn btn--sm" data-act="notes">导出</button></div>
      <div class="set-item">${ic('download')}<div class="set-item-text"><b>导出配置</b><span>把全部进度、书签、设置导出为 JSON</span></div><button class="btn btn--sm" data-act="export">导出</button></div>
      <div class="set-item">${ic('upload')}<div class="set-item-text"><b>导入配置</b><span>从 JSON 恢复进度与设置</span></div><button class="btn btn--sm" data-act="import">导入</button></div>
      <div class="set-item">${ic('refresh')}<div class="set-item-text"><b>校对书签与批注</b><span>换过文件或改过过滤规则后，按原文重新核对落点；对不上的只标记，不删除</span></div><button class="btn btn--sm" data-act="reanchor">校对</button></div>
      <div class="set-item">${ic('file')}<div class="set-item-text"><b>配置体积</b><span>进度、书签、设置的大小；括号内是已解析书籍占的内存</span></div><b class="set-num">${fmt.bytes(cfgBytes())} <span class="set-dim">(${fmt.bytes(Lib.cacheBytes())})</span></b></div>
      <div class="set-item">${ic('trash')}<div class="set-item-text"><b>清空全部阅读记录</b><span>不会删除任何书文件</span></div><button class="btn btn--sm btn--danger" data-act="wipe">清空</button></div>
    </div>
    <h4>键盘</h4>
    <div class="keys"><span><span class="kbd">/</span></span><div>聚焦搜索框</div><span><span class="kbd">Esc</span></span><div>清空搜索 / 关闭弹窗</div><span><span class="kbd">←</span> <span class="kbd">→</span></span><div>阅读时翻页（更多快捷键见阅读器「更多 → 快捷键」）</div></div>
    <h4>关于</h4>
    <div class="set-list">
      <div class="set-item">${ic('eye')}<div class="set-item-text"><b>数据存在哪</b><span>书架、进度、排版设置都只在这台设备上；${S.persist === 'granted' ? '浏览器已承诺不因空间紧张清理本站数据' : '浏览器可能在本机空间紧张时清掉它们，把这个页面加到主屏幕会更稳'}</span></div><b class="set-num">${S.persist === 'granted' ? '本机 · 受保护' : (S.persist === 'unknown' ? '本机' : '本机 · 可能被清理')}</b></div>
      <div class="set-item">${ic('monitor')}<div class="set-item-text"><b>浏览器能力</b><span>${CAP.ok ? '配色与划词高亮需要的三项特性都在' : '缺 ' + esc(CAP.miss.join('、')) + '；升级浏览器即可恢复'}</span></div><b class="set-num">${CAP.ok ? '完整' : '降级'}</b></div>
      <div class="set-item">${ic('info')}<div class="set-item-text"><b>版本与许可</b><span>AGPL-3.0 开源，由「纸湖」改造</span></div><button class="set-ver" type="button" data-act="changelog" data-ver title="查看更新日志">${esc(verText())}</button></div>
      <div class="set-item">${ic('folder')}<div class="set-item-text"><b>项目仓库</b><span>源码、更新日志与 tests/ 回归脚本</span></div><button class="set-ver" type="button" data-act="repo" title="在浏览器里打开">${esc(REPO)}</button></div>
    </div>
    <p class="set-foot">${esc(identName())} · 单文件、离线运行。书、进度、设置只存在本机，页面不会发出任何网络请求。<br>支持 EPUB 与 TXT；EPUB 的解析为内置实现，不依赖任何在线服务。</p>`;
}

function bindSettingsPanel(sh) {
  $('#set-theme').value = sh.theme; $('#set-sort').value = sh.sort;
  const srb = $('#set-rules'); if (srb) srb.onclick = () => openRules(null);
  const verBtn = $('.set-ver[data-act="changelog"]', $('#modal'));
  if (verBtn) verBtn.onclick = () => showChangelog();
  /* 仓库地址走 Reader.openExt：它先看 navigator.onLine，再问一句，离线时连问都不问 */
  const repoBtn = $('.set-ver[data-act="repo"]', $('#modal'));
  if (repoBtn) repoBtn.onclick = () => Reader.openExt(REPO_URL);
  bindIdentity($('#modal'));
  $$('#set-skin button').forEach((b) => (b.onclick = () => {
    sh.skin = b.dataset.v;
    $$('#set-skin button').forEach((x) => x.setAttribute('aria-pressed', String(x.dataset.v === sh.skin)));
    applyShelfTheme({ skinPicked: true }); Store.schedule();
  }));
  $('#set-theme').onchange = (e) => { sh.theme = e.target.value; Store.schedule(); applyShelfTheme(); };
  $('#set-sort').onchange = (e) => { sh.sort = e.target.value; Store.saveNow(); renderShelf(); };
  $('#set-per').onchange = (e) => {
    const n = parseInt(e.target.value, 10);
    sh.perPage = Math.min(2000, Math.max(10, Number.isFinite(n) && n > 0 ? n : 200));
    e.target.value = sh.perPage; Store.saveNow(); S.pageKey = ''; renderShelf();
  };
  $('#set-title-strip').onchange = (e) => { sh.titleStrip = e.target.value.trim(); e.target.value = sh.titleStrip; Store.saveNow(); renderShelf(); };
  const atg = $('#set-autotag');
  if (atg) atg.onclick = (e) => {
    const el = e.currentTarget;
    S.cfg.autoTag = el.dataset.on !== 'true';
    el.classList.add('is-init'); el.dataset.on = S.cfg.autoTag; Store.saveNow();
    if (!S.cfg.autoTag) return;
    const n = autoTagAll();
    if (n) { renderShelf(); Toast.show(`已给 ${n} 本补上标签`, { icon: 'tag' }); }
  };
  $('#set-wide').onclick = (e) => {
    const b = e.currentTarget;
    sh.fullWidth = b.dataset.on !== 'true';
    b.classList.add('is-init'); b.dataset.on = sh.fullWidth;
    applyShelfWidth(); Store.saveNow(); renderShelf();
  };
  const act = (name, fn) => $$(`[data-act="${name}"]`, $('#modal')).forEach((x) => (x.onclick = fn));
  act('pick', () => { Modal.close(); pickFolder(); });
  act('pick-files', () => { Modal.close(); pickFiles(); });
  act('rescan', () => { Modal.close(); scan(); });
  act('unhide', async () => { S.cfg.hidden = []; Store.schedule(); Modal.close(); Toast.show('已放回书架'); await scan(); });
  $$('[data-src-on]', $('#modal')).forEach((el) => (el.onchange = async () => {
    const s = srcById(el.dataset.srcOn); if (!s) return;
    s.enabled = el.checked;
    el.closest('.src-row').classList.toggle('is-off', !s.enabled);
    syncPrimary(); await saveSrcs(); await loadConfig(); await scan();
  }));
  /* 移除来源：一句话点掉整批书，以前连问都不问。代价写清、按钮写「移除来源」，
     取消回来源列表 —— 只是手滑点错的话，不该连设置面板一起关掉 */
  $$('[data-src-rm]', $('#modal')).forEach((el) => (el.onclick = () => {
    const s = srcById(el.dataset.srcRm); if (!s) return;
    const n = [...S.books.values()].filter((b) => srcOfId(b.id) === s).length;
    confirmDo({
      title: '移除这个来源？',
      html: `「<b>${esc(s.name)}</b>」下的 <b>${n} 本</b>会从书架消失，`
        + (s.kind === 'dir'
          ? '再把它们加回来要重新选一次这个文件夹、重新授权。'
          : '要重新导入这几个文件才会回来。')
        + '<br>进度、书签、标签都还留着，硬盘上的文件一个都不动。'
        + (s.prefix === '' && s.writable ? '<br>进度原本写在这个文件夹里，移除后改存浏览器。' : ''),
      okText: '移除来源',
      onCancel: showSettings,
      onOk: async () => {
        S.srcs = S.srcs.filter((x) => x !== s);
        syncPrimary(); await saveSrcs(); await loadConfig(); await scan();
        Toast.show(`已移出来源「${s.name}」，书上的进度记录还留着`, { icon: 'info' });
        showSettings();
      },
    });
  }));
  $$('[data-src-auth]', $('#modal')).forEach((el) => (el.onclick = async () => {
    const s = srcById(el.dataset.srcAuth); if (!s || !s.handle) return;
    try {
      let p = await s.handle.requestPermission({ mode: 'readwrite' });
      const rw = p === 'granted';
      if (!rw) p = await s.handle.requestPermission({ mode: 'read' });
      if (p !== 'granted') { Toast.show('未获得授权', { icon: 'info' }); return; }
      s.writable = rw;
      s.needsAuth = false; syncPrimary(); await saveSrcs(); await loadConfig(); await scan(); showSettings();
    } catch (e) { Toast.show('授权失败：' + (e.message || e.name), { icon: 'info' }); }
  }));
  act('export', exportConfig);
  act('import', () => $('#file-import').click());
  act('wipe', () => {
    confirmDo({
      title: '清空全部阅读记录？',
      html: `将删除所有书籍的进度、书签、书摘与收藏，并把「${CONFIG_NAME}」里的书籍记录清空。书文件本身不受影响。`,
      okText: '清空',
      onCancel: showSettings,
      onOk: () => { S.cfg.books = {}; S.cfg.lastBook = null; Store.schedule(); renderShelf(); Toast.show('已清空全部阅读记录'); },
    });
  });
  act('notes', () => { Modal.close(); exportNotes(null); });
  act('reanchor', async (x) => {
    const old = x.innerHTML; x.disabled = true; x.innerHTML = '校对中…';
    let r = null;
    try { r = await reanchorAll(null); } catch (e) { r = null; }
    x.disabled = false; x.innerHTML = old;
    if (!r) { Toast.show('校对失败：可能有书读不到，先确认文件还在', { icon: 'info' }); return; }
    if (!r.items) { Toast.show('没有需要校对的书签或批注'); return; }
    Toast.show(r.moved || r.stale
      ? `校对 ${r.books} 本：修正 ${r.moved} 条，${r.stale} 条对不上（已标记）`
      : `校对 ${r.books} 本共 ${r.items} 条，落点都还对得上`);
    if (Reader.isOpen) { reanchorMarks(Reader); Reader.paintHls(); Reader.renderMarks(); }
  });
  act('close', () => Modal.close());
}

function showSettings() {
  const sh = S.cfg.shelf;
  Modal.show({
    title: '设置',
    body: settingsBodyHTML(sh),
    foot: `<button class="btn" data-act="close">完成</button>`,
  });
  bindSettingsPanel(sh);
}
