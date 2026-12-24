/* 「从头读」会盖掉当前进度，所以要点两下才动。四个入口的代价不一样，文案分开写：
   how='progress' 只把进度归零，书签、标签、笔记都还在；
   how='all'      连整本书的配置一起删（书签、标签、收藏、分章规则全没）。
   勾了「以后直接开始，不再问」就把 settings.askRestart 置 false，恢复开关在 排版设置 → 更多。
   老配置里没有这个字段，一律当「要问」（askRestart !== false），不能因为缺字段就静默放行。
   onCancel 只在「没做决定就关掉」时触发（取消按钮、Esc、点遮罩），
   确认后自己调 Modal.close() 也会走到 onClose，用 decided 挡一下，别把取消回调也放出来。 */
function confirmRestart(book, how, onOk, rd, onCancel) {
  const s = S.cfg.settings;
  if (s.askRestart === false) { onOk(); return; }
  const all = how === 'all';
  let decided = false;
  Modal.show({
    title: all ? '从头重读' : '从头读', small: true, rd: rd || null,
    body: '<p class="hint" style="line-height:1.7">'
      + (all
        ? '这本书的<b>进度、书签、标签、收藏、分章规则</b>会一起清掉，回到第一页。清完没法撤回。'
        : '会回到第一页重新开始，<b>当前进度会被覆盖</b>；书签、标签和笔记都还在。')
      + '</p>'
      + '<label class="rk-ask"><input type="checkbox" id="restart-skip"><span>以后直接开始，不再问</span></label>'
      + '<p class="hint" style="margin:8px 0 0;font-size:12px">想恢复询问：排版设置 → 更多 → 从头读前确认</p>',
    foot: '<button class="btn btn--ghost" data-act="restart-cancel">取消</button>'
      + '<button class="btn ' + (all ? 'btn--danger' : 'btn--ink') + '" data-act="restart-ok">'
      + (all ? '清掉，从头开始' : '从头读') + '</button>',
    onClose: () => { if (!decided && onCancel) { decided = true; onCancel(); } },
  });
  const skip = $('#restart-skip', $('#modal-body'));
  const cancel = $('[data-act="restart-cancel"]', $('#modal-foot'));
  const ok = $('[data-act="restart-ok"]', $('#modal-foot'));
  if (cancel) cancel.onclick = () => { decided = true; Modal.close(); if (onCancel) onCancel(); };
  if (ok) ok.onclick = () => {
    decided = true;
    if (skip && skip.checked && s.askRestart !== false) { s.askRestart = false; Store.schedule(); }
    Modal.close(); onOk();
  };
}

/* 「从头读」真正落地的那一步：进度、百分比、读完标记一起清，再回到第一页。
   两个入口共用它 —— 以前 showDetail 那条只 Reader.open 不清 finished，
   一本标过「已读完」的书从详情点「从头读」，卡片上还挂着读完的勾、进度条停在 100%，
   要等重新读到最后才会自己变回来。open() 本身不碰 finished，所以必须在这儿清。 */
function restartBook(book) {
  const cc = bookCfg(book.id);
  cc.progress = null; cc.percent = 0; cc.finished = false;
  Store.schedule();
  Reader.open(book, { c: 0, o: 0 });
}

/* ===================== 阅读器 ===================== */
/* _range 是全文件复用的同一个 Range：造 Range 很贵，而滚动回调里每秒可能要用几十次 */
const _range = document.createRange();
/* Reader 挂着整本书的运行态。字段按用途分六组，加新字段前先认一下自己属于哪组：
     位置：offset 章内字符偏移（唯一权威，其余都是它的派生）
           page / pages 分页模式的页号与总页数——由 offset 算出来，别反着写回 offset
           ci 当前章号；bodyLen 本章正文字数；pin 朗读/跳转时钉住的段
     滚动：pull 到边后继续滚累积的距离（够了才换章），stepBusy 换章中，挡住重复触发
     手势：drag 划选会话；wheelAcc 滚轮累积（只用于识别回弹）；lastTurn 上次翻页时间
     检索：srQuery 词 / srHits 命中 / srActive 第几条（防串号交给 Task.start('search')，不再自备号码）
     朗读：tts.chunks 切好的句子 + qi 当前句 + resume 中断点
     DOM：el 缓存常用节点；频繁回调里一律读缓存，别再 querySelector */
const Reader = {
  isOpen: false, book: null, ci: 0, page: 0, pages: 1, offset: 0, paras: [], body: '', bodyLen: 0, tocFold: null, pull: 0, pin: null, stepBusy: false,
  chapterTitle: '', pw: 0, step: 0, gap: 0, flowW: 0, tx: 0, chromeOff: false, panel: null, leftTab: 'toc',
  drag: null, wheelAcc: 0, lastTurn: 0, autoTimer: null, sleepTimer: null, readTimer: null, selTimer: 0,
  srQuery: '', srHits: null, srActive: -1, srTimer: 0,
  parseAC: null,        // 当前这本书的解析取消信号，见 open / close / loadChapter
  tts: { active: false, chunks: [], qi: 0, resume: null, utt: null },
  el: {},
  /* 这一次阅读用的模式。平时就是设置里的值；图片书打开时会临时覆盖成上下滚动
     （modeFix），关书或用户在面板里自己点一下模式就清掉，回到设置 */
  mode() { return this.modeFix || S.cfg.settings.mode; },
  /* 图片书：左右分页的每一列只有一屏高，超长的一页图会被列裁断；
     这一次阅读改用上下滚动，用户设置一动不动（设置面板里仍是分页，下次开普通书照旧） */
  applyImgMode(dg) {
    const R = this;
    const want = !!(dg && dg.imageBook) && S.cfg.settings.mode !== 'scroll';
    const rd = $('#reader');
    if (rd) rd.dataset.imgbook = (dg && dg.imageBook) ? '1' : '';
    if (R.modeFix === (want ? 'scroll' : '')) return;
    R.modeFix = want ? 'scroll' : '';
    if (rd) rd.dataset.mode = R.mode();
    if (want) Toast.show('这是图片书，本次用上下滚动打开（长图在分页里会被一屏裁断）', { icon: 'info', dur: 4200 });
  },
  data() { return Lib.cache.get(this.book.id) || { text: '', enc: '', chapters: [{ title: '', start: 0, end: 0 }], length: 0 }; },

  async open(book, pos) {
    try { return await this.openInner(book, pos); }
    catch (e) { this.failOpen(book, e); }
  },
  /* 开书失败的落脚点。以前异常直接冒到点击事件的 Promise 里，没人接：
     booted 之后 unhandledrejection 只是 console 里一行，正文永远停在「正在翻开…」 */
  failOpen(book, e) {
    const R = this;
    console.error('[纸页] 开书失败', e);
    const why = (e && (e.message || e.name)) || '未知错误';
    const flow = $('#r-flow');
    if (flow) flow.innerHTML = `<div class="rd-loading"><div style="text-align:center;max-width:30em;line-height:1.85">这本书没翻开：${esc(why)}<div style="margin-top:16px"><button class="btn btn--sm" id="rd-back-shelf">${ic('arrow-left')} 回书架</button></div></div></div>`;
    const bb = $('#rd-back-shelf'); if (bb) bb.onclick = () => R.close();
    Toast.show('开书失败：' + why, { icon: 'info', dur: 4200 });
  },
  async openInner(book, pos) {
    const R = this; R.book = book; R.isOpen = true;
    /* 上一本还没解析完就换书：先掐掉旧的，别让两个解析并排跑。
       解析本身与「读到哪一章」无关，所以同一本书内部换章不掐，只掐换书/关书 */
    if (R.parseAC) R.parseAC.abort();
    R.parseAC = new AbortController();
    R.tocFold = new Set(((S.cfg.books[book.id] || {}).tocFold) || []);
    Hist.arm();
    S.cfg.lastBook = book.id;
    R.stopTTS(); R.stopAuto(); R.stopSleep(); $('#r-curtain').classList.remove('is-on');
    R.chromeOff = false; R.closePanels(); R.hideSel();
    const rd = $('#reader'); rd.classList.remove('chrome-off', 'is-leaving'); rd.hidden = false;
    $('#toasts').style.bottom = '132px';
    $('#r-book').textContent = dispTitle(book.title); $('#r-flow').innerHTML = `<div class="rd-loading"><div>${ic('book', 'ic--l')}<div>正在翻开…</div></div></div>`;
    /* 断词要认语言：hyphens:auto 看的是 lang 属性，没有它就等于没写。
       EPUB 的 dc:language（en / en-US / zh / zh-CN 这类）直接用，TXT 没有元数据就给 zh-Hans。
       值要先过一遍形状检查——这个字符串会被塞进 HTML 属性，不能让它把引号带进去 */
    {
      const mInfo = ((S.cfg.books[book.id] || {}).meta || {}).info || {};
      const mLang = mInfo.lang || '';      /* 语言在 meta.info.lang（和 isbn/series 同一个对象），不是 meta.lang */
      const flowLang = /^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$/i.test(mLang) ? mLang : 'zh-Hans';
      const fEl = $('#r-flow');
      if (fEl.getAttribute('lang') !== flowLang) fEl.setAttribute('lang', flowLang);
    }
    R.updateFav(); applySettings();
    clearInterval(R.readTimer); R.readTimer = setInterval(() => R.tick(), 15000);
    R.statOff = null; R.lastAct = Date.now(); Stats.open(book.id);
    await R.loadChapter(pos && Number.isFinite(pos.c) ? pos.c : 0, pos && pos.o || 0, { instant: true });
    Store.schedule();
    /* 压缩包里丢了节：不再让人对着一本只有目录的书猜。
       说清缺了几节、为什么，比「打不开」和「看着像空的」都更有用 */
    {
      const dd = R.data();
      const dg = dd && dd.epub && dd.epub.diag;
      /* 图片书：整页图按版心宽铺满，不再被 58vh 卡成一条线（见 10-阅读器-布局.css） */
      const rd = $('#reader');
      if (rd) rd.dataset.imgbook = (dg && dg.imageBook) ? '1' : '';
      if (dg && dg.lost) {
        Toast.show(`「${dispTitle(book.title)}」有 ${dg.lost} 节正文读不出来（压缩包结构问题），目录里仍会列出`, { icon: 'info', dur: 5600 });
      } else if (dg && dg.spineFilled) {
        /* spine 只列了一节、正文全靠目录指过来的书：补上了就说一声，
           免得以后又怀疑「怎么少了半本」 */
        Toast.show(`这本书的正文清单只列了 ${dg.spine} 节，已按目录补上 ${dg.spineFilled} 节`, { icon: 'info', dur: 4800 });
      }
    }
    /* 闲着也是闲着：把正文悄悄递给检索 Worker，等真的按 Ctrl+F 时它已经准备好了。
       放在 1.2 秒后，先让开章、排版、首屏渲染这些更急的事做完；
       失败就当没这回事，检索时会自己降级回主线程 */
    clearTimeout(R.warmT);
    R.warmT = setTimeout(() => {
      const d = R.data();
      if (!R.isOpen || R.book !== book || !d) return;
      SrWorker.load(book.id, d.text, d.chapters).catch(() => { /* 降级：检索时会走主线程 */ });
    }, 1200);
  },
  async close({ fromHist = false } = {}) {
    const R = this; if (!R.isOpen) return; R.isOpen = false;
    R.modeFix = '';   /* 图片书的「本次滚动」只活在这一本书里 */
    /* 关书时解析可能还在跑（大书要几秒）：立刻放开它，不必等跑完 */
    if (R.parseAC) { R.parseAC.abort(); R.parseAC = null; }
    // 由界面按钮 / Esc 关闭时，把刚才那条历史记录弹掉，返回键才不会多按一次
    if (!fromHist) Hist.back();
     R.closePanels(); R.hideSel(); R.hideNote(); R.clearHit(); clearInterval(R.readTimer);
    Task.cancel('chapter'); Store.schedule();
    const rd = $('#reader'); rd.classList.add('is-leaving');
    await new Promise((r) => setTimeout(r, reduceMotion.matches ? 0 : ms('--modal-close-dur', 150)));
    rd.hidden = true; rd.classList.remove('is-leaving'); $('#toasts').style.bottom = '';
    renderShelf();
  },

  /* ---------- 章节装载 ---------- */
  /* 一章渲染成一个 <section class="rd-seg">。分页模式下页面上只有它一个；
     滚动模式下会往下续接两三个，靠 section 把「这段属于哪一章」和字符偏移隔开 ——
     paras 里的 start 仍是章内偏移，每章一套，互不干扰

     【超长章分单元】一章不总是一次上屏。multicolumn 的排版成本跟「同时参与排版的段数」
     成超线性关系（实测 1160 段 43ms、2320 段 80ms、4640 段 303ms），而它又发生在绘制前那一帧里，
     躲不掉。所以超过 UNIT_CHARS 的章按章内字符切成若干「单元」，一次只喂一个单元给 flow：
     打开、换字号、改行距都变成常数级，跟这一章有多长无关。
     单元只是渲染概念 —— 段落 start 仍是章内绝对偏移，书签（o）、进度（offset/bodyLen）、
     筛选规则、朗读全都不动；翻到单元末才取下一个单元，读者看到的是连续的正文。 */
  /* 单元尺寸（章内字符）。60000 ≈ 900 段 ≈ 130 页 ≈ 80ms 一次排版；
     实测 30000 只再省 7ms，单元数却翻倍，页号估算误差也跟着变多，所以取 60000 */
  UNIT_CHARS() { return 60000; },
  /* 章内偏移 → 该偏移所在的单元区间。off 用 Infinity 表示「章末」 */
  unitOf(off) {
    const R = this; const L = R.bodyLen || 0; const U = R.UNIT_CHARS();
    if (L <= U) return { s: 0, e: L };
    const k = Math.floor(clamp(Number.isFinite(off) ? off : L - 1, 0, L - 1) / U);
    const s = k * U;
    return { s, e: Math.min(L, s + U) };
  },
  async genSeg(ci, data, rules, unit) {
    const R = this;
    const ch = data.chapters[ci]; const body = data.text.slice(ch.start, ch.end);
    const us = unit ? unit.s : 0, ue = unit ? unit.e : body.length;
    /* 整章一个字都没有（漫画的一页就是这样，正文全在图上）：ue === us，
       下面「块起点已超出本章」那条会把第一块就 break 掉，整页图一个字也上不了屏 */
    const noText = ue <= us;
    const firstUnit = us <= 0, lastUnit = ue >= body.length;
    const sec = document.createElement('section');
    sec.className = 'rd-seg'; sec.dataset.ci = String(ci);
    /* 段落模型是全文件的地基，后面所有位置算术都建在它上面。每一项：
         start 这一段第一个字在「本章正文」里的偏移（章内独立坐标系，不是全书）
         len   字数；text 纯文本快照（检索、书摘、过滤都用它）
         el    段落元素；segs [{node, start, len}] 段内每个文本节点及其段内起点；
         node  只有一个文本节点时的快捷方式，省掉 segs 的二分
       三条必须成立的不变量：
         ① sum(segs.len) === len，不等就拿 DOM 里的节点重算（见下面的兜底）
         ② start 单调递增、互不重叠；所以过滤规则一旦改了字数，只能整章重建，不能局部改
         ③ 注音 rt 不计入 len，否则 charRect 会圈到小字上，页号与书签全偏
       另有 domLen：DOM 里真正渲染出来的字数。过滤规则会从可见文本里删字，
       所以 domLen 可能小于 len —— 两个数都留着，len 对齐 R.body（书签的坐标系），
       domLen 对齐屏幕（定位与页号的上界）。drift 收的就是二者不等的段，供自检与诊断。 */
    const paras = []; const drift = [];
    /* 第一章顶部挂的是封面图时不再叠一个章标题：图本身就是这一页，章名在顶栏有 */
    const coverHead = !!(ch.blocks && ch.blocks[0] && (ch.blocks[0].cover || ch.blocks[0].dupT));
    /* 章标题只挂在第一个单元上 */
    if (!coverHead && firstUnit) { const h = document.createElement('h2'); h.className = 'rd-title'; h.textContent = ch.title; sec.appendChild(h); }
    if (ch.blocks && data.epub) {
      /* EPUB：每块带着自己的行内标记（加粗 / ruby / 图 / 注号），
         块内按文本节点记 segs，字符偏移仍与 text 一一对应 */
      await Epub.prepare(data.epub);
      for (const b of ch.blocks) {
        /* 块自带章内偏移；缺失偏移的块（极少数解不出来源位置的）一律渲染，
           退化成整章上屏也比整块丢掉强 */
        if (b.off == null) { if (us > 0) continue; }   /* 没记偏移的块只挂在第一个单元，否则每个单元都渲染一遍 */
        else if (b.off < us) continue;
        else if (!noText && b.off >= ue) break;
        const tag = EPUB_RENDER_TAG.has(b.tag) ? b.tag : 'p';
        const el = document.createElement(tag);
        el.className = ['rd-b', b.cls || '', b.k === 'h' ? 'rd-bH' : '', b.k === 'fig' ? 'rd-bFig' : '', b.k === 'hr' ? 'rd-bHr' : '', b.k === 'tbl' ? 'rd-bTable' : ''].filter(Boolean).join(' ');
        if (b.html) el.innerHTML = b.html;
        if (rules.length && !scrubBlock(el, rules)) continue;   // 整块命中「整段删除」的规则
        sec.appendChild(el);
        if (!b.text) continue;
        const segs = []; let acc = 0;
        const tw = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
        for (let n = tw.nextNode(); n; n = tw.nextNode()) {
          const len = n.nodeValue.length; if (!len) continue;
          if (n.parentNode && n.parentNode.closest && n.parentNode.closest('[data-rd-rt]')) continue;  // 注音不算字
          segs.push({ node: n, start: acc, len }); acc += len;
        }
        /* 一致性：DOM 里拼出来的字数（acc）与解析期记的字数（b.text.length）必须相等。
           以前不等就「以 DOM 为准覆盖 b.text」——但那把本块的原文快照改短了，而 b.off 是按
           原文累加的，于是本章之后每一段的 start 都相对 R.body 悄悄错开，书签与高亮跟着漂，
           而且不报错。现在原文快照一个字都不动，把渲染长度单独记成 domLen，差值记进 drift。
           定位时用 domLen 收口：多出来的那几个字，宁可定位到段末，也不让整章偏移漂移。 */
        const domLen = acc;
        if (domLen !== b.text.length) drift.push({ ci, start: b.off, want: b.text.length, got: domLen });
        if (!acc) { el.remove(); continue; }   // 过滤后一个字都不剩，就别留一个空段占位置
        paras.push({ el, ci, start: b.off, len: b.text.length, domLen, text: b.text, segs, node: segs.length === 1 ? segs[0].node : null });
      }
      await Epub.hydrate(sec, data.epub);
    } else {
      let idx = 0;
      const firstNl = body.indexOf('\n'); const first = firstNl < 0 ? body : body.slice(0, firstNl);
      /* 「首行重复章名就跳掉」只对第一个单元成立：后面的单元首行是正文 */
      if (firstUnit && first.trim() === ch.title) idx = firstNl + 1;
      for (const line of body.slice(idx).split('\n')) {
        const s0 = idx; idx += line.length + 1;
        /* 一行归哪个单元只看它的起点：起点落在本区间就渲染。
           早先按「结束位置 <= us 才跳过」，结果跨边界那一行会被前后两个单元
           各渲染一次，单元接缝上就重出一段 */
        if (s0 >= ue) break;
        if (s0 < us) continue;
        const lead = line.length - line.trimStart().length;
        const t = filterText(line.trim(), rules);
        if (!t) continue;
        const p = document.createElement('p'); const tn = document.createTextNode(t);
        p.appendChild(tn); sec.appendChild(p);
        /* TXT 的段是单一文本节点：len 与 domLen 都取过滤后的长度。
           注意 start 用的是原文行偏移（s0 + 前导空白），所以「整行被规则删掉」时下一段
           start 会有正常缝隙——这正是 R.body 的坐标系，不是 bug；行内替换才会让 len 变短 */
        /* 形状必须和 EPUB 段一模一样：el / text / segs / node 四样都在。
           以前 TXT 段只有 node 和 len，别的代码一碰 p.text 或 p.el 就是 undefined ——
           不会当场报错，只会在某个远期功能里静默走偏，所以在这里就补齐 */
        paras.push({ el: p, ci, start: s0 + lead, len: t.length, domLen: t.length, text: t,
          segs: [{ node: tn, start: 0, len: t.length }], node: tn });
      }
    }
    const total = data.chapters.length;
    /* 滚动模式下「本章完」是废话：下一章自己就接在下面，两行字反倒把接缝搞得很显眼；
       只有读完最后一章才留一句「全书完」。
       分单元之后这条尾巴只挂在章的最后那个单元上，中途的单元不许出现接缝 */
    if (lastUnit && (R.mode() !== 'scroll' || ci >= total - 1)) {
      const end = document.createElement('div'); end.className = 'rd-end';
      end.textContent = ci < total - 1 ? '本章完' : (total > 1 ? '全书完' : '完');
      sec.appendChild(end);
    }
    /* 「下一章」按钮只留给分页模式：滚动模式往下滑自己会接上，不需要点 */
    if (lastUnit && ci < total - 1 && R.mode() !== 'scroll') {
      const nx = document.createElement('button'); nx.className = 'rd-next';
      const nt = data.chapters[ci + 1].title;
      nx.textContent = '下一章：' + (nt.length > 16 ? nt.slice(0, 16) + '…' : nt);
      nx.addEventListener('click', (e) => { e.stopPropagation(); R.loadChapter(ci + 1, 0); });
      sec.appendChild(nx);
    }
    return { sec, paras, drift };
  },

  /* ---------- 滚动模式：到边先停住，多拉一截才换章 ----------
     早前是「下一章提前排在下面、视口一越过就切」，桌面看着是连着的，手机上不成：
     章末最后几行、章首第一行都被甩出屏幕，而且那一下惯性直接灌进下一章，
     切过去人已经看不到开头了。现在改成「边界 + 明确的一次拉动」：
     滚到底/顶就停在那儿，内容完整留在屏幕上；要朝同一方向再多拉一段
     （滚轮累计或手指拖动 18% 屏高）才翻章，翻过去必定落在新章第一行 */
  edgeAt() {
    const R = this; const vp = $('#r-viewport'); if (!vp) return '';
    const max = vp.scrollHeight - vp.clientHeight;
    if (max <= 2) return 'both';          /* 一章还没一屏高，两头同时成立 */
    if (vp.scrollTop <= 1) return 'top';
    if (vp.scrollTop >= max - 1) return 'bottom';
    return '';
  },
  pullNeed() { const vp = $('#r-viewport'); return Math.max(60, Math.round((vp ? vp.clientHeight : 700) * 0.18)); },
  /* d > 0 表示想往下读（内容往上走），d < 0 表示想往上读 */
  pullBy(d) {
    const R = this; if (!d || R.stepBusy) return;
    /* 触控板/Overscroll 到边会回弹一小段反方向的 deltaY，那是物理惯性不是用户意图，
       不挡住的话「攒到一半被回弹清零」，大屏上就表现为"怎么滚都没反应" */
    if ((R.pull || 0) !== 0 && Math.sign(d) !== Math.sign(R.pull) && Math.abs(d) < 40) return;
    const e = R.edgeAt();
    if (!e) { R.pull = 0; R.pullHint(0); return; }
    if (e === 'bottom' || e === 'both') { if (d > 0) R.pull = Math.max(0, (R.pull || 0) + d); else if (e === 'bottom') R.pull = 0; }
    if (e === 'top' || e === 'both') { if (d < 0) R.pull = Math.min(0, (R.pull || 0) + d); else if (e === 'top') R.pull = 0; }
    const need = R.pullNeed();
    if (R.pull >= need) { R.pull = 0; R.pullHint(0); R.stepChapter(1); return; }
    if (R.pull <= -need) { R.pull = 0; R.pullHint(0); R.stepChapter(-1); return; }
    R.pullHint(R.pull);
  },
  /* 拉的时候在底部浮一条提示，带个进度条，免得人以为卡住了 */
  /* 到边就有提示，不用先拉出来；拉的时候变成进度条。松手不立刻收，
     停手 2.4 秒才自己淡出 —— 手机上手指一抬就没了的提示等于没有 */
  pullHint(p) {
    const R = this; const el = $('#rd-pull'); if (!el) return;
    const e = R.mode() === 'scroll' ? R.edgeAt() : '';
    if (!e) { R.pullHide(); return; }
    const d = R.data(); const chs = d && d.chapters; if (!chs) return;
    const dir = p > 0 ? 1 : (p < 0 ? -1 : (e === 'top' ? -1 : 1));
    /* 还有下一个单元时，提示不能写「下一章 XXX」——章没换，写出来就是骗人 */
    const unitNext = dir > 0 ? (R.unitEnd != null && R.unitEnd < R.bodyLen) : ((R.unitStart || 0) > 0);
    const t = chs[R.ci + dir];
    if (!unitNext && !t) { R.pullHide(); return; }
    const r = Math.min(1, Math.abs(p || 0) / R.pullNeed());
    const title = t && t.title.length > 12 ? t.title.slice(0, 12) + '…' : (t ? t.title : '');
    $('.rd-pull-t', el).textContent = unitNext
      ? (r > 0.02 ? (dir > 0 ? '继续往下 · 本章未完' : '继续往上 · 本章未完')
        : (dir > 0 ? '到底了 · 本章未完' : '到顶了 · 本章未完'))
      : (r > 0.02 ? (dir > 0 ? '继续往下 · 下一章 ' : '继续往上 · 上一章 ')
        : (dir > 0 ? '到底了 · 下一章 ' : '到顶了 · 上一章 ')) + title;
    /* 箭头按钮：鼠标用户不用猜"怎么拉"，直接点 */
    const go = $('#rd-pull-go');
    if (go) { go.dataset.dir = String(dir); go.setAttribute('aria-label', dir > 0 ? '翻到下一章' : '翻到上一章'); }
    el.style.setProperty('--p', r.toFixed(3));
    /* 摆在底栏上沿之上，别压底栏：底栏高度随屏宽变，现算 */
    const fb = $('#r-bottom'); const fh = fb ? fb.getBoundingClientRect().height : 0;
    el.style.bottom = Math.round(fh + 16) + 'px';
    el.classList.add('on');
    clearTimeout(R.hintT);
    R.hintT = setTimeout(() => { if (R.isOpen && R.mode() === 'scroll') R.pullHide(); }, 2400);
  },
  pullHide() { const R = this; const el = $('#rd-pull'); if (el) el.classList.remove('on'); clearTimeout(R.hintT); },
  pullReset() { const R = this; R.pull = 0; R.pullHint(0); },
  async stepChapter(dir) {
    const R = this; if (R.stepBusy) return;
    const d = R.data(); const chs = d && d.chapters; if (!chs) return;
    /* 超长章在滚动模式里同样分单元：到边先取本章下一个单元，读到章末才跨章。
       单元边界上不出现任何接缝，读者只是继续往下 */
    const hasUnit = dir > 0 ? (R.unitEnd != null && R.unitEnd < R.bodyLen) : ((R.unitStart || 0) > 0);
    const ci = R.ci + dir; if (!hasUnit && (ci < 0 || ci >= chs.length)) return;
    R.stepBusy = true;
    try {
      if (hasUnit) await R.loadChapter(R.ci, dir > 0 ? R.unitEnd : R.unitStart - 1, { instant: true });
      else await R.loadChapter(ci, dir > 0 ? 0 : Infinity, { instant: true });
      /* 翻过去之后把位置钉一小会儿：手机那一下惯性还在，不钉住新章会被直接带离开头 */
      R.pin = { dir, until: Date.now() + 420 };
      const vp = $('#r-viewport');
      vp.scrollTop = dir > 0 ? 0 : Math.max(0, vp.scrollHeight - vp.clientHeight);
    } finally { R.stepBusy = false; }
  },

  /* 换章的唯一入口。四件事按序做，顺序不能换：
       ① Task.start('chapter') 领号——章节是 async 读的，用户连点两下会并发两次装载，
          回来时 !tk.alive() 就把整段丢弃（否则后到的旧结果会把新章盖掉）
       ② 先把旧的选中、批注框、朗读、检索高亮全收掉（它们都绑着上一章的 Range）
       ③ 读正文、生成 section、量出 paras（位置算术的底座）
       ④ 按 offset 落位；instant 用在恢复进度与跳转，跳过动画避免闪
     滚动模式会额外续接后两章（见 genSeg 上方的说明），分页模式只留一章 */
  async loadChapter(ci, offset = 0, { instant = false, hit = null } = {}) {
    const R = this; const tk = Task.start('chapter'); const flow = $('#r-flow');
    const resumeTTS = R.tts.active;
    R.hideSel(); R.hideNote(); R.stopTTS(); R.clearHit(); R.page = 0; R.offset = 0; R.colsWarned = false;
    let data;
    const ac = R.parseAC || (R.parseAC = new AbortController());
    try { data = await Lib.getContent(R.book, ac.signal); } catch (e) {
      /* 解析被取消（关书、换书、被新请求顶掉）：静默收兵，
         别把「已取消」当成读不出来画到正文上 */
      if (e && e.name === 'AbortError') return;
      // 刷新后不再自动扫目录，所以「文件被挪走 / 改了名」会在这里才露出来：给一条出路
      const why = (e && e.message) ? e.message : '读取失败：文件可能已被移动或删除';
      const hd = $('#r-chapter'); if (hd) hd.textContent = '';          /* 别把上一本的章节名留在页头 */
      const pn = $('#r-pageno'); if (pn) pn.textContent = '—';
      flow.innerHTML = `<div class="rd-loading"><div style="text-align:center;max-width:30em;line-height:1.85">${esc(why)}<div style="margin-top:16px"><button class="btn btn--sm" id="rd-rescan">${ic('refresh')} 重新扫描书架</button></div></div></div>`;
      const btn = $('#rd-rescan'); if (btn) btn.onclick = () => { R.close(); setTimeout(() => scan(), 180); };
      return;
    }
    if (!tk.alive()) return;
    R.applyImgMode(data.epub && data.epub.diag);   /* 布局之前定下来，免得按分页排完再重排一次 */
    const chs = data.chapters; ci = clamp(ci, 0, chs.length - 1);
    const ch = chs[ci]; const body = data.text.slice(ch.start, ch.end);
    R.ci = ci; R.chapterTitle = ch.title; R.body = body; R.bodyLen = body.length;
    /* 落点决定这一次上屏哪个单元：书签存的是章内偏移，恢复进度、跳检索结果、
       点目录都从「那个字属于哪个单元」反推，不需要另存单元号 */
    const unit = R.unitOf(offset);
    R.unitStart = unit.s; R.unitEnd = unit.e; R.unitLen = unit.e - unit.s;
    const rules = activeRules(R.book.id);
    let seg;
    try { seg = await R.genSeg(ci, data, rules, unit); }
    catch (e) {
      /* 排版这一步炸了：以前异常一路冒到 open 外面，正文停在「正在翻开…」，
         界面上一个字都没有。现在把原因写进正文区，并给一条回书架的出路 */
      console.error('[纸页] 这一章排版失败', e);
      if (!tk.alive()) return;
      const why = (e && (e.message || e.name)) || '未知错误';
      flow.innerHTML = `<div class="rd-loading"><div style="text-align:center;max-width:30em;line-height:1.85">这一章没能排出来：${esc(why)}<div style="margin-top:16px"><button class="btn btn--sm" id="rd-back-shelf">${ic('arrow-left')} 回书架</button></div></div></div>`;
      const bb = $('#rd-back-shelf'); if (bb) bb.onclick = () => R.close();
      Toast.show('这一章排版失败，已停在章节头', { icon: 'info', dur: 4200 });
      return;
    }
    if (!tk.alive()) return;
    const frag = document.createDocumentFragment();
    const mk = document.createElement('i'); mk.className = 'rd-mk'; frag.appendChild(mk);
    const mkr = document.createElement('i'); mkr.className = 'rd-mk rd-mk-r'; frag.appendChild(mkr);
    frag.appendChild(seg.sec);
    flow.replaceChildren(frag); R.setTx(0); applyBookCss();
    R.parasByCi = new Map([[ci, seg.paras]]);
    R.segs = [ci];
    R.paras = seg.paras;
    R.drift = seg.drift || [];
    if (R.drift.length) console.debug('[纸页] 本章 %d 段存在原文/渲染长度差：%o', R.drift.length, R.drift.slice(0, 8));
    reanchorMarks(R);
    R.paintHls();          // 高亮按 Range 走，重排/换字号都自动跟随
    const c = bookCfg(R.book.id); c.lastChapterTitle = ch.title;
    await new Promise((r) => requestAnimationFrame(r));
    if (!tk.alive()) return;
    R.layout();
    /* 过滤规则可能把落点所在的那一段藏掉了：这时不要再退回上一段末尾，
       而是往前跨到下一处真正显示的文字，读起来才像「接着读」 */
    const normOff = (o) => {
      if (!R.paras.length) return 0;
      const p = R.findPara(o);
      if (p && o >= p.start && o < p.start + p.len) return o;
      const next = R.paras.find((x) => x.start > o);
      return next ? next.start : (p ? p.start : 0);
    };
    R.jump(normOff(offset), { instant: true });
    if (hit) R.flashHit(normOff(hit.off), hit.len);
    if (R.mode() === 'scroll') { R.pull = 0; R.pullHide(); }
    /* 首帧若字体度量还没定（document.fonts 仍在 loading），排出来的页数会比实际少一两页。
       字体一就绪静默重排一次，把页数与落点校正过来；只挂一次 */
    if (!R.fontFix && document.fonts && document.fonts.status !== 'loaded') {
      R.fontFix = true;
      document.fonts.ready.then(() => { if (R.isOpen && R.paras.length) R.resize(); }).catch(() => { /* 字体加载失败就按现有度量走 */ });
    }
    if (resumeTTS) R.startTTS();
  },
  /* 分栏那一行的说明：面板渲染时用它，重排完也用它就地刷新 ——
     刚点完「双栏」时章节还在异步装载，那一刻 R.cols 还是上一次的值，
     直接用会写出「窗口太窄」这种和眼前画面相反的说明 */
  colsTip() {
    const R = this, s = S.cfg.settings;
    if (s.vtext) return '竖排时只有单栏：一屏就是一列，列本身就是从右往左排的。';
    if (s.twoCol && R.cols === 1) return '窗口太窄，每栏不足 240px，已按单栏排；拉宽窗口或减小页边距就会变两栏。';
    return '双栏 = 一屏两页，像摊开的书；底栏页码会写成「5–6 / 18 页」。在上下滚动里点双栏，会自动切回左右分页；反过来切到上下滚动，分栏会一起回到单栏。';
  },
  layout() {
    const R = this; const flow = $('#r-flow'); const vp = $('#r-viewport'); const s = S.cfg.settings;
    R.turnTok = (R.turnTok || 0) + 1;
    if (flow) flow.style.opacity = '';
    /* 双栏：一屏排两列，列宽 =（版心宽 - 中缝）/2，中缝由 column-gap 决定。
       中缝不能沿用单栏那个 gap（那是「页边距×2+24」，给翻页留的，宽得能塞下五个字），
       否则两栏之间空得能跑马；按比例收窄到 40–88px，像书的中缝。
       两列加缝正好铺满版心，翻页位移仍是一屏 = 版心 + 缝，step / pageOf 都不用改。
       列宽不足 240px 时（窄屏、大边距）自动退回单栏，不硬挤 */
    /* 竖排时 flow 是 max-content（整章所有列加起来那么宽），不能拿它当版心，
       改从 viewport 的内容盒量。横排照旧用 flow 的 clientWidth */
    const vtext = R.vtext();
    R.pw = vtext
      ? vp.clientWidth - parseFloat(getComputedStyle(vp).paddingLeft) - parseFloat(getComputedStyle(vp).paddingRight)
      : flow.clientWidth;
    flow.style.columnGap = '';                       // 先清掉上次写的中缝，量回 CSS 里那个基准 gap
    const baseGap = parseFloat(getComputedStyle(flow).columnGap) || 0;
    const seam = Math.round(clamp(baseGap * 0.32, 40, 88));
    // 竖排没有双栏：列本身就是从右往左排的，「两列并排」在这里没有意义
    let two = !vtext && R.mode() !== 'scroll' && s.twoCol && (R.pw - seam) / 2 >= 240;
    if (two) flow.style.columnGap = seam + 'px';
    /* 栏数直接写死，不让浏览器从 column-width 反推：反推是「可用宽 ÷（列宽+缝）」再取整，
       系统缩放 125% / 150%、小数设备像素下这一步会算成 1 —— 界面标着双栏、排版却是通栏，
       中缝那条线照样画，正好压在一行字的中间。写死 column-count 之后它只能排两栏 */
    flow.style.columnCount = two ? '2' : '';
    R.gap = parseFloat(getComputedStyle(flow).columnGap) || 0;
    R.step = R.pw + R.gap;
    R.cols = two ? 2 : 1;
    // 竖排算页号时的容差：半个行距（行盒比字宽，列首的字内缩了这么多）
    R.tol = Math.max(2, s.size * s.lh * 0.5);
    $('#reader').dataset.cols = String(R.cols);
    const tipEl = document.getElementById('cols-tip');
    if (tipEl) { const t = R.colsTip(); if (tipEl.textContent !== t) tipEl.textContent = t; }
    flow.style.setProperty('--rd-pw', (two ? (R.pw - R.gap) / 2 : R.pw) + 'px');
    /* 说好两栏，量一眼段落实际多宽。铺满版心就是浏览器没照办（有的内核在「宽度靠自己算」
       的容器里会放弃分栏），这时老老实实退回单栏：页码、裁切、中缝都跟着变单栏，
       免得出现「一行字被一条线从中间劈开」这种看着像坏了的样子 */
    if (R.cols === 2) {
      const p0 = flow.querySelector('p');
      const w0 = p0 ? p0.getBoundingClientRect().width : 0;
      if (w0 > R.pw * 0.75) {
        two = false;
        flow.style.columnCount = ''; flow.style.columnGap = '';
        R.gap = parseFloat(getComputedStyle(flow).columnGap) || 0;
        R.step = R.pw + R.gap; R.cols = 1;
        $('#reader').dataset.cols = '1';
        flow.style.setProperty('--rd-pw', R.pw + 'px');
        /* 只在开书后第一次撞上时说一句，别跟着每次缩放再喊一遍 */
        if (!R.colsWarned) { R.colsWarned = true; try { Toast.show('这个浏览器没能排成两栏，暂时按单栏显示'); } catch (e) { } }
      }
    }
    if (R.mode() === 'scroll') {
      flow.style.width = '';
      const sh = flow.scrollHeight + parseFloat(getComputedStyle(vp).paddingTop) + parseFloat(getComputedStyle(vp).paddingBottom);
      R.pages = Math.max(1, Math.ceil((sh - vp.clientHeight + 1) / Math.max(1, vp.clientHeight * 0.9)) + 1);
      requestAnimationFrame(() => { queueEdges(); GLASS.sync(); }); return;
    }
    if (vtext) {
      /* 竖排的列是沿横向生成的，容器宽度必须给够——不够时浏览器不再生成新列，
         而是把剩下的字直接往列底下溢出，那就不是分页了。
         做法：先缩到「一列宽」量出内容总长（此时超出的部分往下溢出，scrollHeight 就是总长），
         再按需要的列数把宽度精确写死。两趟布局换来的是列宽、页号都可控 */
      flow.style.width = R.pw + 'px';
      const need = flow.scrollHeight;
      const chh = Math.max(1, flow.clientHeight);
      const cols = Math.max(1, Math.ceil(need / chh - 1e-3));
      R.flowW = cols * R.step - R.gap;
      flow.style.width = R.flowW + 'px';
      // 页数以「最后一个字落在第几列」为准：按总长估出来的列数偶尔会多出一列，
      // 那一列是全空的，别让读者在上面点到发愣
      R.pages = Math.max(1, R.offsetPage((R.unitEnd == null ? R.bodyLen : R.unitEnd) - 1) + 1);
      R.pageMath();
      /* TODO（竖排后优化）：浏览器实际用的列宽和 column-width 会差几像素，
         累积到后面几页就变成「正文整体左移」。现在靠 .rd-viewport 裁到版心兜住，
         看起来是干净的一列；要彻底准，得在 layout 之后量一次真实列距再回填 step */
    } else {
      flow.style.width = '';
      R.flowW = flow.scrollWidth;
      let pages = Math.round((flow.scrollWidth + R.gap) / R.step);
      /* 按「最后一个字落在第几页」收一下：round 出来的经常多一页，
         那一页什么都没有，翻过去只看到「全书完」，读者会以为丢字了 */
      const byLast = Math.max(1, R.offsetPage((R.unitEnd == null ? R.bodyLen : R.unitEnd) - 1) + 1);
      R.pages = Math.max(1, Math.min(pages, byLast));
      R.pageMath();
    }
    requestAnimationFrame(() => { queueEdges(); GLASS.sync(); });
  },
  /* 单元页数换回「整章页数」。底栏写「第 x / y 页」里的 y 得是整章的：
     拿本单元的页数当 y，翻过单元边界 y 就变小，像进度丢了。
     只估一次，估完锁住 —— 见下面的说明 */
  pageMath() {
    const R = this; const L = Math.max(1, R.bodyLen || 1);
    if (L <= R.UNIT_CHARS()) { R.pagesAll = R.pages; return; }
    /* 整章页数只估一次，估完就锁住。它一改，同一处正文的页号跟着改 ——
       翻过一个单元再退回来就会看到「133 → 134」这种前后对不上的页码。
       锁住之后同一个字永远报同一个页号，代价是总数可能与真实页差一两页 */
    if (R.pagesAll > 0) return;
    R.pagesAll = Math.max(R.pages, Math.round(R.pages / Math.max(1, R.unitLen || L) * L));
  },
  /* 对外报的页号（底栏、滑块）不直接用排版页号，而是按字符偏移折算到整章页数上。
     原因：同一个单元两次排版可能差一两页（首帧样式/字体度量、multicol 取整），
     排版页号一抖，单元边界上就会出现「翻过去 134、退回来 135」这种倒退。
     按偏移折算之后，同一个字永远报同一个页号，翻页只会单调前进。
     R.page / R.pages 仍是真实排版页，只服务于翻页与落位 */
  pageIndex() {
    const R = this; const L = Math.max(1, R.bodyLen || 1);
    const all = Math.max(1, R.pagesAll || R.pages || 1);
    if (all <= 1) return { i: 0, all: 1 };
    /* 整章能一次排进 flow（不超过 UNIT_CHARS）时，R.page 就是真实排版页 —— 直接报它。
       下面那套「按字符偏移折算」本来是为了长章分单元时报得单调不倒退，代价是
       报出来的页号常比眼前这一页少一到两页（翻过一页，底栏还停在上一页）。
       能报真的就报真的，报不了才折算 */
    if (!R.pagesAll || L <= R.UNIT_CHARS()) {
      const i = clamp(R.page || 0, 0, all - 1);
      return { i, all };
    }
    /* 用「一个字算在哪一页」而不是按 (all-1) 归一化取整：
       单元边界的落点与上一单元末页可能只差几十个字符，按比例四舍五入会把
       翻过去的那一页算回原地，页码就停着不动了 */
    const pageLen = L / all;
    const i = clamp(Math.floor((R.offset || 0) / pageLen), 0, all - 1);
    return { i, all };
  },
  resize() {
    const R = this; if (!R.isOpen || !R.paras.length) return;
    /* 版心、字号、字体、行距一变，整章页数就得重新估（pageMath 会按新密度锁一个新值） */
    R.pagesAll = 0;
    const anchor = R.offset; R.layout(); R.jump(anchor, { instant: true });
  },

  /* ---------- 局部坐标系 ----------
     旋转 90/180/270 后，getBoundingClientRect 给的是「转完之后的外接框」，
     不能直接拿 left/top 相减。所以凡是比较位置的地方都换算回局部坐标：
     原点在阅读器左上角（转之前那个左上角），x 向右、y 向下，单位仍是 CSS 像素。
     旋转是绕视口中心做的，所以反变换也以视口中心为原点。 */
  rot() { return normRot(S.cfg.settings.rot); },
  /* 竖排只在分页下成立：列是横向排的，纵向滚动没地方滚 */
  vtext() { return !!S.cfg.settings.vtext && this.mode() !== 'scroll'; },
  frame() { const rot = this.rot(); const swap = rot % 180 !== 0; return { rot, swap, w: swap ? innerHeight : innerWidth, h: swap ? innerWidth : innerHeight }; },
  // 屏幕向量 → 局部向量（方向键、滚轮、拖拽都走这里）
  rotVec(dx, dy) {
    const rot = this.rot(); if (!rot) return [dx, dy];
    const t = rot * Math.PI / 180, c = Math.round(Math.cos(t)), s = Math.round(Math.sin(t));
    return [dx * c + dy * s, -dx * s + dy * c];
  },
  // 屏幕点 → 局部点
  toLocal(px, py) {
    const f = this.frame(); if (!f.rot) return { x: px, y: py };
    const t = f.rot * Math.PI / 180, c = Math.round(Math.cos(t)), s = Math.round(Math.sin(t));
    const dx = px - innerWidth / 2, dy = py - innerHeight / 2;
    return { x: dx * c + dy * s + f.w / 2, y: -dx * s + dy * c + f.h / 2 };
  },
  // 元素的外接框 → 局部矩形（90 的整数倍旋转，外接框的角就是原框的角，投影后是准确的）
  // 既接元素也接 DOMRect（charRect 返回的是后者）
  rectLocal(el) {
    const b = el.getBoundingClientRect ? el.getBoundingClientRect() : el;
    if (!this.rot()) return { left: b.left, top: b.top, right: b.right, bottom: b.bottom };
    const a = this.toLocal(b.left, b.top), c = this.toLocal(b.right, b.bottom);
    return { left: Math.min(a.x, c.x), top: Math.min(a.y, c.y), right: Math.max(a.x, c.x), bottom: Math.max(a.y, c.y) };
  },
  /* ---------- 位置换算 ---------- */
  /* 段落内第 k 个字符落在哪个文本节点上：纯文本段落只有一个节点，
     富文本块（EPUB）里可能横跨好几个节点，靠 segs 二分 */
  segAt(p, k) {
    const dl = p.domLen == null ? p.len : p.domLen;
    if (!p.segs) return [p.node, clamp(k, 0, Math.max(0, dl - 1))];
    const S = p.segs; let lo = 0, hi = S.length - 1, ans = 0;
    while (lo <= hi) { const m = (lo + hi) >> 1; if (S[m].start <= k) { ans = m; lo = m + 1; } else hi = m - 1; }
    const s = S[ans]; return [s.node, clamp(k - s.start, 0, Math.max(0, s.len - 1))];
  },
  charRect(p, k) {
    /* 上界用 domLen 而不是 len：过滤删字之后，原文偏移可能落在「屏幕上没有的那个字」上，
       直接拿它去 setEnd 会被浏览器静默截断，页号就可能差一页 */
    const dl = p.domLen == null ? p.len : p.domLen;
    k = k >= dl ? dl - 1 : k; if (k < 0) k = 0;
    /* 只在「这个字自己那个文本节点」里取区间。跨节点取会把中间的注音（rt）一起圈进来，
       getClientRects()[0] 可能拿到注音那一行的小字矩形，页号和「读到哪」就会偏 */
    const a = this.segAt(p, k);
    let so = a[1], eo = Math.min(a[1] + 1, a[0].nodeValue.length);
    if (eo <= so) { so = Math.max(0, a[0].nodeValue.length - 1); eo = a[0].nodeValue.length; }
    _range.setStart(a[0], so); _range.setEnd(a[0], eo);
    const rects = _range.getClientRects(); return rects.length ? rects[0] : _range.getBoundingClientRect();
  },
  pageOf(p, k) {
    const R = this; const r = R.charRect(p, k);
    /* 竖排：列从右往左排，页号按「版心右边缘 - 这个字的右边」算。
       每列第一行的字并不贴着列的右边界，而是内缩了半个行距（行盒比字宽），
       直接 floor 会把它算进上一页，所以加半个行距的容差；容差远小于列缝，不会串页 */
    if (R.vtext()) {
      const mk = $('#r-flow .rd-mk-r');
      const right = mk ? R.rectLocal(mk).right : R.rectLocal(r).right;
      return Math.max(0, Math.floor((right - R.rectLocal(r).right + (R.tol || 0)) / R.step + 1e-3));
    }
    if (!R.rot()) { const f = $('#r-flow').getBoundingClientRect(); return Math.max(0, Math.floor((r.left - f.left) / R.step + 1e-3)); }
    // 转过之后：用 flow 里的零点标记当版心左边缘。为什么不直接用 flow 的 rect——
    // 旋转后它是整个容器的大外接框；也不能用「翻页位移 + 页边距」——翻页动画进行中
    // 字符还在滑动，用目标位移会和正在动的位置对不上。标记和字符一起被 translate，
    // 相减就把位移和动画相位都抵消掉了
    const mk = $('#r-flow .rd-mk');
    const left = mk ? R.rectLocal(mk).left : (parseFloat(getComputedStyle($('#r-viewport')).paddingLeft) || 0) + (R.tx || 0);
    return Math.max(0, Math.floor((R.rectLocal(r).left - left) / R.step + 1e-3));
  },
  findPara(off) { const P = this.paras; let lo = 0, hi = P.length - 1, ans = P[0]; while (lo <= hi) { const mid = (lo + hi) >> 1; if (P[mid].start <= off) { ans = P[mid]; lo = mid + 1; } else hi = mid - 1; } return ans; },
  offsetPage(off) {
    const R = this; if (!R.paras.length) return 0;
    /* 上界是单元末而不是章末：paras 里只有当前单元的段，越界的偏移会被 findPara 落到末段 */
    const p = R.findPara(clamp(off, R.unitStart || 0, R.unitEnd == null ? R.bodyLen : R.unitEnd));
    return R.pageOf(p, clamp(off - p.start, 0, (p.domLen == null ? p.len : p.domLen) - 1));
  },
  /* 第 page 页的第一个字，在全书里是第几个字。
     页号是 charRect 算出来的单调不减函数，所以能二分：先定位到「末字所在页够到 page」的那一段，
     再在段内二分找第一个落在这页的字。排版取整会切出空白页，空白页这里返回正文长度，
     翻页函数据此跳过空页（见 next()） */
  pageStart(page) {
    const R = this; const us = R.unitStart || 0; const ue = R.unitEnd == null ? R.bodyLen : R.unitEnd;
    if (!R.paras.length || page <= 0) return us;
    let lo = 0, hi = R.paras.length - 1, ans = -1;
    while (lo <= hi) { const mid = (lo + hi) >>1; const pp = R.paras[mid]; if (R.pageOf(pp, pp.len - 1) >= page) { ans = mid; hi = mid - 1; } else lo = mid + 1; }
    if (ans < 0) return ue; const pp = R.paras[ans];
    let a = 0, b = pp.len - 1; while (a < b) { const mid = (a + b) >> 1; if (R.pageOf(pp, mid) >= page) b = mid; else a = mid + 1; }
    return pp.start + a;
  },
  scrollTopFor(off) {
    const R = this; const vp = $('#r-viewport'); if (!R.paras.length) return 0;
    const p = R.findPara(clamp(off, R.unitStart || 0, R.unitEnd == null ? R.bodyLen : R.unitEnd)); const r = R.charRect(p, clamp(off - p.start, 0, p.len - 1));
    // 滚动沿的是局部 y 轴：转过之后屏幕上往下 = 局部往左，先换回局部坐标再算
    const top = R.rot() ? R.rectLocal(r).top : r.top - vp.getBoundingClientRect().top;
    return Math.max(0, top + vp.scrollTop - parseFloat(getComputedStyle(vp).paddingTop) - 2);
  },
  offsetAtTop() {
    const R = this; const vp = $('#r-viewport'); if (!R.paras.length) return 0;
    const rot = R.rot();
    // 转过之后「顶部」不再是屏幕顶部，改用局部坐标里的顶边（阅读器局部原点）
    const th = (rot ? 0 : vp.getBoundingClientRect().top) + parseFloat(getComputedStyle(vp).paddingTop) + 8;
    /* charRect 给的是 DOMRect / 客户端矩形，不是元素：只有元素才有 getBoundingClientRect。
       滚动模式下 jump 会走 offsetAtTop，原来的写法在这里会抛 TypeError，跳转整个失效 */
    const topOf = (x) => (rot || !x || !x.getBoundingClientRect ? R.rectLocal(x).top : x.getBoundingClientRect().top);
    const P = R.paras; let lo = 0, hi = P.length - 1, ans = -1;
    while (lo <= hi) { const mid = (lo + hi) >> 1; if (topOf(R.charRect(P[mid], 0)) < th) { ans = mid; lo = mid + 1; } else hi = mid - 1; }
    if (ans < 0) return 0; const p = P[ans];
    let a = 0, b = p.len - 1; while (a < b) { const mid = (a + b) >> 1; if (topOf(R.charRect(p, mid)) < th) a = mid + 1; else b = mid; }
    return p.start + a;
  },
  jump(off, { instant = false } = {}) {
    const R = this; const vp = $('#r-viewport');
    /* 落点不在当前单元里（目录、书签、检索结果都可能跳很远）：
       重新装载那一章，让 unitOf 去挑单元，避免对着不存在的段落算位置 */
    if (R.paras.length && (off < (R.unitStart || 0) || off >= (R.unitEnd == null ? Infinity : R.unitEnd))) {
      return R.loadChapter(R.ci, off, { instant: true });
    }
    if (R.mode() === 'scroll') { vp.scrollTo({ top: off <= 0 ? 0 : Math.max(0, R.scrollTopFor(off)), behavior: 'instant' }); R.offset = R.offsetAtTop(); }
    else { R.page = clamp(R.offsetPage(off), 0, R.pages - 1); R.offset = R.pageStart(R.page); R.applyPage(instant); }
    R.updateUI(); R.savePos();
  },
  /* 直接写 inline transform：改 --rd-tx 会让整棵 flow 子树（几千个节点）重算样式，
     长章节拖动时每次 pointermove 都卡一下 */
  setTx(px) { const f = $('#r-flow'); this.tx = px; if (f) f.style.transform = 'translateX(' + px + 'px)'; },
  /* 翻页位移的基准：横排第 0 页在 0，往后每页往左推一屏；
     竖排的列是从右往左排的，整块比一屏宽得多，所以先把整块的右边缘对齐到版心右边
     （负得很多），再往右推才是一页页往前走 */
  baseTx(page = this.page) { return this.vtext() ? (this.pw - this.flowW) + page * this.step : -page * this.step; },
  /* 拖拽时的位移：adv 是「朝下一页拖了多少」，横排往左拖是前进，竖排往右拖是前进 */
  txFor(adv) { return this.baseTx() + (this.vtext() ? adv : -adv); },
  /* 分页模式真正把视口挪到当前页：位移是 transform，不是 scrollTop，
     所以翻页只改一个 tx，不触发重排。instant=true 时先关动画，用于跳转与恢复进度 */
  applyPage(instant) {
    const R = this; const flow = $('#r-flow'); const tx = R.baseTx();
    const kind = reduceMotion.matches ? 'none' : (S.cfg.settings.anim || 'slide');
    if (instant || kind === 'none') { flow.classList.add('no-anim'); R.setTx(tx); void flow.offsetWidth; flow.classList.remove('no-anim'); }
    else if (kind === 'fade') R.fadeTurn(tx);
    else if (kind === 'shade') R.shadeTurn(tx);
    else R.setTx(tx);
    R.updateUI();
  },
  /* 淡变：先让这一页的墨淡下去，在黑掉的那一瞬把位移换成下一页，再淡回来。
     真做两页交叉淡入要两份 DOM（几千个节点、双份内存），这里用「暗下去 → 换 → 亮起来」替代。
     turnTok 挡住连点：第二次翻页会让第一次的定时器作废，不会把位移写回旧值 */
  fadeTurn(tx) {
    const R = this, flow = $('#r-flow');
    const tok = R.turnTok = (R.turnTok || 0) + 1;
    flow.style.opacity = '0';
    setTimeout(() => {
      if (R.turnTok !== tok || !R.isOpen) return;
      flow.classList.add('no-anim'); R.setTx(tx); void flow.offsetWidth; flow.classList.remove('no-anim');
      flow.style.opacity = '1';
    }, 100);
  },
  /* 翻影：一条柔边暗带扫过版心，页面在它压到最浓的时候换掉。
     暗带是叠在视口上的一层，碰不到字（pointer-events:none），也不参与排版 */
  shadeTurn(tx) {
    const R = this, flow = $('#r-flow'), vp = $('#r-viewport');
    const tok = R.turnTok = (R.turnTok || 0) + 1;
    let sh = vp.querySelector('.rd-turn-shade');
    if (!sh) { sh = document.createElement('i'); sh.className = 'rd-turn-shade'; vp.appendChild(sh); }
    sh.dataset.dir = (typeof R.tx === 'number' && tx < R.tx) ? 'fwd' : 'back';
    sh.style.animation = 'none'; void sh.offsetWidth; sh.style.animation = '';
    setTimeout(() => {
      if (R.turnTok !== tok || !R.isOpen) return;
      flow.classList.add('no-anim'); R.setTx(tx); void flow.offsetWidth; flow.classList.remove('no-anim');
    }, 150);
  },

  /* ---------- 翻页 ---------- */
  next(auto = false) {
    const R = this; const vp = $('#r-viewport'); R.lastTurn = Date.now();
    if (!auto) R.stopTTS();
    if (R.mode() === 'scroll') {
      // 滚到底了就该翻到下一章，别停在那里不动
      if (vp.scrollTop + vp.clientHeight < vp.scrollHeight - 4) { vp.scrollBy({ top: vp.clientHeight * 0.9, behavior: reduceMotion.matches ? 'instant' : 'smooth' }); return; }
      if (R.unitEnd != null && R.unitEnd < R.bodyLen) { R.loadChapter(R.ci, R.unitEnd); return; }
      if (R.ci < R.data().chapters.length - 1) { R.loadChapter(R.ci + 1, 0); return; }
      R.stopAuto(); if (!auto) Toast.show('已经是最后一章了');
      // 只有真的读到末尾才算读完：排版取整偶尔多切一页空白，翻到那页不等于读完了
      if (R.offset >= R.bodyLen - 200) R.markFinished(); return;
    }
    // 排版取整偶尔会多切出一页空白：别让读者在一个空页上点到发愣，直接翻章
    if (R.page < R.pages - 1 && R.pageStart(R.page + 1) < (R.unitEnd == null ? R.bodyLen : R.unitEnd)) { R.page++; R.offset = R.pageStart(R.page); R.applyPage(); R.afterTurn(); }
    /* 本章这一个单元读完了：还有下一个单元就先续章内，读者眼里就是一页接一页；
       章末才真的翻章。跳过去落在新单元第一段，与上一屏最后一行直接接上 */
    else if (R.unitEnd != null && R.unitEnd < R.bodyLen) { R.loadChapter(R.ci, R.unitEnd); }
    else if (R.ci < R.data().chapters.length - 1) R.loadChapter(R.ci + 1, 0);
    else { R.stopAuto(); if (!auto) Toast.show('已经是最后一页了'); if (R.offset >= R.bodyLen - 200) R.markFinished(); }
  },
  prev() {
    const R = this; const vp = $('#r-viewport'); R.lastTurn = Date.now(); R.stopTTS();
    if (R.mode() === 'scroll') {
      if (vp.scrollTop > 2) { vp.scrollBy({ top: -vp.clientHeight * 0.9, behavior: reduceMotion.matches ? 'instant' : 'smooth' }); return; }
      if ((R.unitStart || 0) > 0) { R.loadChapter(R.ci, R.unitStart - 1); return; }
      if (R.ci > 0) { R.loadChapter(R.ci - 1, Infinity); return; }
      Toast.show('已经是第一页了'); return;
    }
    if (R.page > 0) { R.page--; R.offset = R.pageStart(R.page); R.applyPage(); R.afterTurn(); }
    /* 单元开头的上一页是「上一个单元最末一页」：传 unitStart-1 让 unitOf 选中上一个单元，
       再落在它的末字上 */
    else if (R.unitStart > 0) R.loadChapter(R.ci, R.unitStart - 1);
    else if (R.ci > 0) R.loadChapter(R.ci - 1, Infinity);
    else Toast.show('已经是第一页了');
  },
  afterTurn() { this.hideSel(); this.savePos(); },
  /* 章内进度 0..1。滚动模式按像素走（天然连续），分页模式按页 */
  chProg() {
    const R = this;
    if (R.mode() === 'scroll') {
      const vp = $('#r-viewport'); if (!vp) return 0;
      const L = Math.max(1, R.bodyLen || 1);
      const us = R.unitStart || 0, ue = R.unitEnd == null ? L : R.unitEnd;
      const max = vp.scrollHeight - vp.clientHeight;
      if (max > 2) return clamp((us + vp.scrollTop / max * (ue - us)) / L, 0, 1);
      return clamp(R.offset / L, 0, 1);
    }
    /* 分页模式按字数算而不是按页：单元边界上页号会归 0，
       按页算会让细进度条每次跨单元都往回跳一截 */
    return R.bodyLen > 1 ? clamp(R.offset / (R.bodyLen - 1), 0, 1) : 1;
  },
  /* 全书进度：前面各章的字数累加 + 本章偏移，除以全书字数。
     按字数算而不是按章数，短章长章才不会被同等对待；跨章比较只在这一处做 */
  percent() {
    const R = this; const d = R.data(); if (!d || !d.length) return 0;
    const ch = d.chapters[R.ci] || { start: 0 }; let pre = 0; for (const c of d.chapters) { if (c === ch) break; pre += c.end - c.start; }
    return clamp((pre + R.offset) / d.length, 0, 1);
  },
  markFinished() { const c = bookCfg(this.book.id); c.finished = true; c.percent = 1; },
  savePos() {
    const R = this; if (!R.isOpen || !R.book || !R.paras.length) return;
    const ch0 = (R.data() || {}).chapters && R.data().chapters[R.ci];
    const c = bookCfg(R.book.id);
    c.progress = { c: R.ci, o: R.offset, title: R.chapterTitle, partNo: (ch0 && ch0.dupNo) || 1 };
    c.lastRead = Date.now(); c.percent = R.percent();
    const lastUnit = (R.unitEnd == null) || R.unitEnd >= R.bodyLen;
    if (R.ci === R.data().chapters.length - 1 && R.mode() === 'page' && lastUnit && R.page >= R.pages - 1 && R.offset >= R.bodyLen - 200) c.finished = true;
    Store.schedule();
  },
  /* 15 秒一跳：记时长、记这一跳读过去的字数。两分钟没任何操作就当人不在，
     这一跳只把字数基准对齐、不累时长，免得挂着过夜刷出一堆时长 */
  tick() {
    const R = this; if (!R.isOpen || document.hidden || $('#r-curtain').classList.contains('is-on')) return;
    const off = R.absOff(); const now = Date.now();
    if (R.lastAct && now - R.lastAct > 120000) { R.statOff = off; return; }
    const c = bookCfg(R.book.id); c.readTime = (c.readTime || 0) + 15;
    let chars = 0;
    if (R.statOff != null && off > R.statOff && off - R.statOff < 20000) chars = off - R.statOff;
    R.statOff = off;
    Stats.add(R.book.id, 15000, chars);
    $('#r-st-r').textContent = fmt.pct(R.percent()) + ' · ' + fmt.clock();
  },
  /* 当前读到的全书字符位置（章节累计 + 章内偏移），统计字数用 */
  absOff() {
    const R = this; const d = R.data(); if (!d || !d.chapters) return 0;
    const ch = d.chapters[R.ci]; let pre = 0;
    for (const c of d.chapters) { if (c === ch) break; pre += c.end - c.start; }
    return pre + (R.offset || 0);
  },
  updateFav() { const c = S.cfg.books[this.book.id] || {}; const b = $('#r-fav'); b.classList.toggle('is-on', !!c.favorite); b.dataset.tooltip = c.favorite ? '取消收藏' : '收藏'; $('use', b).setAttribute('href', '#i-heart'); b.setAttribute('aria-pressed', c.favorite ? 'true' : 'false'); },
  /* 顶栏与底栏的数字、开关的唯一刷新口：章名、总进度、章内进度、书签态、朗读态。
     它会被滚动回调节流调用，所以只写文本与属性，绝不重建 DOM */
  updateUI() {
    const R = this; const d = R.book && R.data(); if (!d || !R.isOpen) return;
    const c = S.cfg.books[R.book.id] || {};
    $('#r-chapter').textContent = R.chapterTitle;
    const pct = R.percent(); $('#r-pct').textContent = fmt.pct(pct);
    const chProg = R.chProg();
    const rg = $('#r-range');
    if (R.mode() === 'scroll') { rg.max = 1000; rg.value = Math.round(chProg * 1000); rg.disabled = false; }
    const pi = R.mode() === 'page' ? R.pageIndex() : null;
    if (pi) { rg.max = Math.max(0, pi.all - 1); rg.value = pi.i; rg.disabled = pi.all <= 1; }
    setRangeFill(rg);
    /* 双栏一屏是两页：报「12–13 / 176 页」，只报「6 / 88」会让人以为一屏就是一页，
       翻过去页码跳 2 会以为漏了一页 */
    const spread = R.mode() === 'page' && R.cols === 2 && pi && pi.all > 1;
    $('#r-pageno').textContent = R.mode() === 'scroll'
      ? `${R.ci + 1} / ${d.chapters.length} 节`
      : spread ? `${pi.i * 2 + 1}–${pi.i * 2 + 2} / ${pi.all * 2} 页`
      : (pi && pi.all > 1 ? `${pi.i + 1} / ${pi.all} 页` : '单页');
    $('#r-st-l').textContent = chLabel(R.data().chapters[R.ci], R.ci);
    $('#r-st-r').textContent = fmt.pct(pct) + ' · ' + fmt.clock();
    $('#r-hair').style.setProperty('--p', chProg.toFixed(4));
    $('#r-prevch').disabled = R.ci <= 0; $('#r-nextch').disabled = R.ci >= d.chapters.length - 1;
    const bm = $('#r-bm'); const has = (c.bookmarks || []).some((b) => b.c === R.ci && Math.abs(b.o - R.offset) < 400);
    bm.classList.toggle('is-on', has); bm.dataset.tooltip = has ? '移除书签' : '添加书签';
    $('#r-auto').classList.toggle('is-on', !!R.autoTimer); $('#r-tts').classList.toggle('is-on', R.tts.active);
    $('#fs-swap').dataset.state = document.fullscreenElement ? 'b' : 'a';
    // 正文下边距跟着底栏实际高度走，手机上底栏更高也不会压住最后一行
    syncBottomPad();
    if (R.panel === 'left' && R.leftTab === 'toc') R.highlightToc();
  },
  setChrome(off) { const R = this; R.chromeOff = off; $('#reader').classList.toggle('chrome-off', off); R.updateUI(); },

  /* ---------- 侧面板 ---------- */
  openPanel(name, tab) {
    const R = this;
    if (name === 'left' && tab) { R.leftTab = tab; R.leftTabs && R.leftTabs.set(tab, false); }
    const same = R.panel === name;
    R.closePanels();
    if (same) return;
    if (R.chromeOff) R.setChrome(false);
    R.panel = name; R.hideSel();
    // 先开门再渲染：即便面板内容渲染出错，也不会出现「按钮点了没反应、状态却已算作打开」的死锁
    if (name === 'left') { $('#r-panel-left').dataset.open = 'true'; R.renderLeft(); }
    else { $('#r-panel-right').dataset.open = 'true'; R.renderSettings(); }
  },
  closePanels() { const R = this; if (!R.panel) { $('#r-panel-left').dataset.open = 'false'; $('#r-panel-right').dataset.open = 'false'; return; }
    $('#r-panel-left').dataset.open = 'false'; $('#r-panel-right').dataset.open = 'false'; R.panel = null; },
  renderLeft() {
    const R = this; const body = $('#r-left-body'); const c = S.cfg.books[R.book.id] || {};
    if (R.leftTab === 'toc') {
      body.innerHTML = `<input class="field" id="toc-filter" placeholder="筛选章节" style="margin:10px 12px 6px;width:calc(100% - 24px);height:34px;border-radius:999px" value="${esc(R.tocFilter || '')}"><div class="toc-marks" id="toc-marks"></div><ol class="toc" id="toc-list"></ol>`;
      R.renderTocMarks();
      R.renderToc();
      $('#toc-filter').addEventListener('input', (e) => { R.tocFilter = e.target.value; R.renderToc(); });
      $('#r-left-foot').textContent = `${fmt.num(R.data().chapters.length)} 节`;
    } else if (R.leftTab === 'marks') {
      R.renderMarks(); $('#r-left-foot').textContent = `高亮 ${(c.hls || []).length} · 书签 ${(c.bookmarks || []).length} · 书摘 ${(c.excerpts || []).length}`;
    } else {
      body.innerHTML = `<input class="field" id="sr-input" type="search" placeholder="全文搜索，回车跳转" autocomplete="off" spellcheck="false" style="margin:10px 12px 6px;width:calc(100% - 24px);height:34px;border-radius:999px" value="${esc(R.srQuery || '')}"><div id="sr-results"></div>`;
      const inp = $('#sr-input');
      inp.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') { e.preventDefault(); if (R.srHits && R.srHits.length) R.nextHit(e.shiftKey ? -1 : 1); else R.runSearch(inp.value); }
        else if (e.key === 'Escape') { e.preventDefault(); R.closePanels(); }
      });
      inp.addEventListener('input', () => { clearTimeout(R.srTimer); R.srTimer = setTimeout(() => R.runSearch(inp.value), 350); });
      if (R.srQuery) R.runSearch(R.srQuery); else { R.srHits = null; R.srActive = -1; $('#sr-results').innerHTML = `<div class="panel-empty">${ic('search')}输入关键词，在这本书里全文搜索<p>回车跳到第一条结果</p></div>`; $('#r-left-foot').textContent = ''; }
    }
  },
  /* 书里 landmarks 声明的「封面 / 正文 / 注释 / 版权」：一排快捷 chips。
     没有 landmarks 的书（大多数 TXT 与简陋 epub）这里直接不占位置 */
  renderTocMarks() {
    const R = this; const box = $('#toc-marks'); if (!box) return;
    const lms = (R.data() && R.data().marks) || [];
    if (!lms.length) { box.innerHTML = ''; box.style.display = 'none'; return; }
    box.style.display = '';
    box.innerHTML = lms.map((m, i) => `<button class="toc-mark" data-mark="${i}" title="${esc(m.path)}">${esc(String(m.title || '').slice(0, 8))}</button>`).join('');
    $$('.toc-mark', box).forEach((b) => (b.onclick = () => R.gotoLandmark(lms[+b.dataset.mark])));
  },
  /* landmarks 常常只指到「哪一章」而没有章内锚点：带 #id 的交给 goAnchor，
     不带的自己按 src 找那一章 */
  gotoLandmark(m) {
    const R = this; const raw = String((m && m.path) || ''); if (!raw) return;
    if (raw.indexOf('#') > 0) return R.goAnchor(raw);
    const chs = (R.data() && R.data().chapters) || [];
    const ci = chs.findIndex((c) => c.src === raw);
    if (ci < 0) { Toast.show('这个位置不在本书里', { icon: 'info' }); return; }
    R.jumpChapter(ci);
  },
  renderToc() {
    const R = this; const list = $('#toc-list'); if (!list) return;
    const q = (R.tocFilter || '').trim().toLowerCase(); const d = R.data(); const chs = d.chapters;
    /* 有真层级才用目录树：扁平目录继续走章节列表，标题更准（nav 里常混着封面、版权页） */
    const tree = Array.isArray(d.toc) ? d.toc : null;
    const deep = !!tree && tree.some((n) => (n.depth || 0) > 0 || !(n.ci >= 0));
    let rows;
    if (deep) rows = tree.map((n, i) => ({ ki: i, ci: n.ci >= 0 ? n.ci : -1, title: n.title, depth: Math.min(n.depth || 0, 3),
      /* 带 #frag 的目录项（一章拆成第1节/第2节）要落到锚点，不是只落到章首 */
      anchor: n.frag && n.path ? n.path + '#' + n.frag : '' }));
    else rows = chs.map((ch, i) => ({ ki: i, ci: i, title: ch.title, depth: 0 }));
    if (q) rows = rows.filter((r) => r.title.toLowerCase().includes(q));
    /* 卷能收起来：紧跟着的行比自己深，就是「有下级」。折叠状态按树里的原始下标存，
       筛过以后也不会串到别的卷上；筛选时一律展开，否则匹配到的章会被收在卷里看不见 */
    const fold = R.tocFold || (R.tocFold = new Set());
    rows.forEach((r, i) => {
      const nx = rows[i + 1];
      r.kids = !!(nx && nx.depth > r.depth);
      r.folded = !q && r.kids && fold.has(r.ki);
    });
    const shown = []; let hide = -1;
    for (const r of rows) {
      if (hide >= 0 && r.depth > hide) continue;
      hide = r.folded ? r.depth : -1;
      shown.push(r);
    }
    /* 同一章可能被 nav 挂了两项（封面页并进第一章后，「封面」和「第一章」都指 ci=0），
       只给第一项打当前章，不然目录里两个高亮 */
    const curRow = shown.findIndex((r) => r.ci === R.ci);
    const fl = (r) => r.kids
      ? `<span class="flz" data-fold="${r.ki}"><span class="fl"></span></span>`
      : '<span class="flz is-empty"></span>';
    const cx = (r) => (r.kids ? ' has-kids' : '') + (r.folded ? ' is-folded' : '');
    list.innerHTML = shown.map((r, ri) => r.ci < 0
      ? `<li class="toc-group${cx(r)}" style="--d:${r.depth}"><div class="tx">${fl(r)}<span>${esc(r.title)}</span></div></li>`
      : `<li data-ci="${r.ci}"${r.anchor ? ` data-anchor="${esc(r.anchor)}"` : ''} class="${ri === curRow ? 'is-current' : ''}${cx(r)}" style="--d:${r.depth}"><button data-ci="${r.ci}">${fl(r)}${r.ci < R.ci ? '<span class="dot"></span>' : '<span style="width:5px;flex:none"></span>'}<span class="tx">${esc(r.title)}</span><span class="idx">${r.ci + 1}</span></button></li>`
    ).join('') || '<div class="panel-empty">没有匹配的章节</div>';
    R.highlightToc();
  },
  highlightToc() { const cur = $('#toc-list li.is-current'); if (cur) { cur.classList.remove('is-current'); }
    const li = $(`#toc-list li[data-ci="${this.ci}"]`); if (!li) return; li.classList.add('is-current');
    const body = $('#r-left-body'); const top = li.offsetTop - body.clientHeight / 2; if (Math.abs(body.scrollTop - top) > body.clientHeight) body.scrollTop = Math.max(0, top); },
  jumpChapter(ci) { const R = this; if (ci === R.ci) { R.jump(0); return; } R.loadChapter(ci, 0); },

  /* ---------- 插图放大 ----------
     图在正文里被限成 max-height:58vh，小的地图、谱表、图表基本看不清。
     点图进浮层：默认按窗口装下，再点一下切到「原大」（自然像素，最多 4 倍），
     滚轮/加减按钮连续缩放，拖动平移，Esc 或点空白退出。图走的是 blob:，同源，直接复用。 */
  zoomImg(img) {
    const R = this; const box = $('#r-imgzoom'); const big = $('#iz-img');
    if (!box || !big || !img) return;
    big.style.setProperty('--zs', '1'); big.style.setProperty('--zx', '0px'); big.style.setProperty('--zy', '0px');
    big.src = img.currentSrc || img.src; big.alt = img.getAttribute('alt') || '';
    R.zoom = { sc: 1, x: 0, y: 0, raw: 1, drag: null };
    box.classList.add('is-on'); box.setAttribute('aria-hidden', 'false'); $('#reader').classList.add('zoom-on');
    const calc = () => {
      if (!R.zoom) return;
      const w = big.getBoundingClientRect().width;             // 已按 92%/88% 装下的宽度
      R.zoom.raw = w > 0 ? clamp(big.naturalWidth / w, 1.6, 4) : 1.6;   // 小于 1.6 倍的图（小图标一类）也给一档放大，否则按钮点了没反应
      R.zoomTip();
    };
    if (big.complete && big.naturalWidth) calc(); else big.addEventListener('load', calc, { once: true });
    R.zoomTip();
  },
  zoomApply() {
    const R = this; const z = R.zoom; const big = $('#iz-img'); if (!z || !big) return;
    const box = $('#r-imgzoom'); if (!box) return;
    const w = big.offsetWidth * z.sc; const h = big.offsetHeight * z.sc;   // offsetWidth 不受 transform 影响
    const mx = Math.max(0, (w - box.clientWidth) / 2); const my = Math.max(0, (h - box.clientHeight) / 2);
    z.x = clamp(z.x, -mx, mx); z.y = clamp(z.y, -my, my);
    big.style.setProperty('--zs', z.sc.toFixed(3));
    big.style.setProperty('--zx', z.x.toFixed(1) + 'px');
    big.style.setProperty('--zy', z.y.toFixed(1) + 'px');
    R.zoomTip();
  },
  zoomTip() {
    const z = this.zoom; const tip = $('#iz-tip'); if (!z || !tip) return;
    tip.innerHTML = z.sc > 1.02
      ? `放大 <b>${Math.round(z.sc * 100)}%</b> · 拖动平移 · Esc 关闭`
      : '滚轮或按钮缩放 · 拖动平移 · Esc 关闭';
  },
  zoomStep(k) {
    const R = this; const z = R.zoom; if (!z) return;
    z.sc = clamp(+(z.sc * k).toFixed(3), 1, 6);
    if (z.sc <= 1.001) { z.sc = 1; z.x = 0; z.y = 0; }
    R.zoomApply();
  },
  zoomFit() {
    const R = this; const z = R.zoom; if (!z) return;
    if (z.sc > 1.02) { z.sc = 1; z.x = 0; z.y = 0; } else { z.sc = z.raw; z.x = 0; z.y = 0; }
    R.zoomApply();
  },
  closeZoom() {
    const R = this; const box = $('#r-imgzoom'); const big = $('#iz-img');
    if (!box || !box.classList.contains('is-on')) return false;
    box.classList.remove('is-on', 'is-drag'); box.setAttribute('aria-hidden', 'true'); $('#reader').classList.remove('zoom-on');
    R.zoom = null; if (big) big.removeAttribute('src');
    return true;
  },
  /* 检索的调度：能在 Worker 里跑就在 Worker 里跑，跑不了就走下面的主线程分片版 */
  async runSearch(q) {
    const R = this; R.srQuery = q; const out = $('#sr-results'); if (!out) return;
    q = (q || '').trim(); R.clearHit();
    if (!q) { R.srHits = null; R.srActive = -1; out.innerHTML = `<div class="panel-empty">${ic('search')}输入关键词，在这本书里全文搜索<p>回车跳到第一条结果</p></div>`; $('#r-left-foot').textContent = ''; return; }
    const d = R.data(); if (!d) return;
    const MAXHITS = 800, PERCH = 60;
    const tk = Task.start('search');
    out.innerHTML = `<div class="sr-progress"><span class="t-shimmer" data-text="正在查找…">正在查找…</span></div>`;
    if (SrWorker.ok()) {
      const say = (txt) => { const sp = $('.sr-progress span', out); if (sp) sp.textContent = sp.dataset.text = txt; };
      try {
        await SrWorker.load(R.book.id, d.text, d.chapters);
        if (!tk.alive()) return;
        const r = await SrWorker.search(R.book.id, q, { maxHits: MAXHITS, perCh: PERCH }, (pct, n) => {
          if (tk.alive()) say(`查找中 ${pct}% · 已命中 ${n}`);
        });
        if (!tk.alive()) return;                     /* 期间用户换了词，这批结果作废 */
        return R.paintSearch(q, r.hits, r.truncated);
      } catch (e) {
        /* Worker 半路出事（加载超时、浏览器拒绝 blob worker）：静默退回主线程，别让用户看到空白面板 */
        SrWorker.dead = true;
      }
    }
    return R.runSearchMain(q, tk);
  },
  /* Worker 不可用时的兜底：原来那条「逐章找 + 每 20 章让出一次」的路子 */
  async runSearchMain(q, tkIn) {
    const R = this; const out = $('#sr-results'); if (!out) return;
    const d = R.data(); if (!d) return;
    /* 兜底路径可能由 Worker 路径转手过来：那条链已经领过号了，接着用同一个号，别自己作废自己 */
    const tk = tkIn || Task.start('search'); const lq = q.toLowerCase(); const hits = [];
    const MAXHITS = 800, PERCH = 60; const total = d.chapters.length;
    out.innerHTML = `<div class="sr-progress"><span class="t-shimmer" data-text="正在逐章查找…">正在逐章查找…</span></div>`;
    for (let i = 0; i < total; i++) {
      const ch = d.chapters[i]; const text = d.text.slice(ch.start, ch.end); const lt = text.toLowerCase();
      let idx = lt.indexOf(lq); let n = 0;
      while (idx >= 0 && n < PERCH && hits.length < MAXHITS) { hits.push({ ci: i, off: idx, ctx: text.slice(Math.max(0, idx - 30), idx + q.length + 30) }); n++; idx = lt.indexOf(lq, idx + q.length); }
      if (hits.length >= MAXHITS) break;
      if (i % 20 === 19 || i === total - 1) {
        const sp = $('.sr-progress span', out);
        if (sp) { const t = `查找中 ${Math.round((i + 1) / total * 100)}% · 已命中 ${hits.length}`; sp.textContent = sp.dataset.text = t; }
        await new Promise((r) => setTimeout(r, 0));
        if (!tk.alive()) return;
      }
    }
    if (!tk.alive()) return;
    return R.paintSearch(q, hits, hits.length >= MAXHITS);
  },
  /* 结果落盘成面板内容。两条检索路径（Worker / 主线程）共用这一段，免得渲染各写一份、日后改一处漏一处 */
  paintSearch(q, hits, truncated0) {
    const R = this; const out = $('#sr-results'); if (!out) return;
    const d = R.data(); if (!d) return;   /* 列表里要拿章名，别指望调用方替我们握着 d */
    const lq = q.toLowerCase();
    R.srHits = hits; R.srActive = -1;
    const inp2 = $('#sr-input'); if (inp2 && inp2.value !== q) inp2.value = q;
    if (!hits.length) {
      out.innerHTML = `<div class="panel-empty">${ic('search')}没有找到「${esc(q)}」<p>换个关键词试试，或确认没有错别字</p></div>`;
      $('#r-left-foot').textContent = '0 条';
      return;
    }
    const truncated = !!truncated0;
    const hl = (s) => { const i = s.toLowerCase().indexOf(lq); if (i < 0) return esc(s); return esc(s.slice(0, i)) + '<mark>' + esc(s.slice(i, i + q.length)) + '</mark>' + esc(s.slice(i + q.length)); };
    out.innerHTML = `<div class="sr-sum"><span>共 <b>${fmt.num(hits.length)}</b> 处${truncated ? `（命中太多，仅列前 ${fmt.num(hits.length)} 处）` : ''}</span>
      <span class="sr-nav"><span class="sr-pos" id="sr-pos">— / ${fmt.num(hits.length)}</span><button id="sr-prev" aria-label="上一处" title="上一处（Shift+回车）">${ic('chevron-left')}</button><button id="sr-next" aria-label="下一处" title="下一处（回车）">${ic('chevron-right')}</button></span></div>
      <ul class="srl">${hits.map((r, i) => `<li><button data-i="${i}" class="${i === R.srActive ? 'is-active' : ''}"><div class="sr-h"><span>${esc(chLabel(d.chapters[r.ci], r.ci))}</span><span>${r.ci === R.ci ? '当前章' : ''}</span></div><div class="sr-t">…${hl(r.ctx)}…</div></button></li>`).join('')}</ul>`;
    $$('.srl button[data-i]', out).forEach((b) => b.addEventListener('click', () => R.gotoHit(+b.dataset.i)));
    $('#sr-prev').addEventListener('click', () => R.nextHit(-1));
    $('#sr-next').addEventListener('click', () => R.nextHit(1));
    $('#r-left-foot').textContent = `共 ${fmt.num(hits.length)} 处`;
  },
  updateSrPos() {
    const R = this; const el = $('#sr-pos'); if (!el) return; const n = (R.srHits || []).length;
    el.textContent = R.srActive >= 0 ? `${R.srActive + 1} / ${n}` : `— / ${n}`;
  },
  markActiveHit() {
    const R = this; const body = $('#r-left-body');
    $$('.srl button[data-i]').forEach((b) => b.classList.toggle('is-active', +b.dataset.i === R.srActive));
    R.updateSrPos();
    const cur = $('.srl button.is-active'); if (!cur || !body) return;
    // 面板里这块也会跟着旋转，比较上下必须用局部坐标
    const r = R.rectLocal(cur), br = R.rectLocal(body);
    if (r.top < br.top || r.bottom > br.bottom) body.scrollTop += r.top - br.top - 48;
  },
  nextHit(dir) {
    const R = this; const n = (R.srHits || []).length; if (!n) return;
    const i = R.srActive < 0 ? (dir > 0 ? 0 : n - 1) : (R.srActive + dir + n) % n;
    R.gotoHit(i);
  },
  async gotoHit(i) {
    const R = this; const h = R.srHits && R.srHits[i]; if (!h) return;
    const len = Math.max(1, (R.srQuery || '').trim().length);
    R.srActive = i; R.markActiveHit();
    const us = R.unitStart || 0, ue = R.unitEnd == null ? Infinity : R.unitEnd;
    if (h.ci === R.ci && h.off >= us && h.off < ue) { R.jump(h.off); R.flashHit(h.off, len); }
    else await R.loadChapter(h.ci, h.off, { hit: { off: h.off, len } });
  },
  clearHit() { try { if (window.CSS && CSS.highlights) CSS.highlights.delete('zj-find'); } catch (e) { /* ignore */ } },
  flashHit(off, len) {
    const R = this; R.clearHit();
    if (!window.CSS || !CSS.highlights || typeof Highlight === 'undefined' || !R.paras.length) return;
    const start = clamp(off, 0, Math.max(0, R.bodyLen - 1));
    const p1 = R.findPara(start); if (!p1) return; const k1 = start - p1.start;
    if (k1 < 0 || k1 >= p1.len) return;
    const end = clamp(off + len - 1, start, Math.max(start, R.bodyLen - 1));
    const p2 = R.findPara(end); const k2 = end - p2.start;
    const r = document.createRange();
    const a = R.segAt(p1, k1), b = R.segAt(p2, clamp(k2, 0, Math.max(0, p2.len - 1)));
    try { r.setStart(a[0], a[1]); r.setEnd(b[0], Math.min(b[1] + 1, b[0].nodeValue.length)); } catch (e) { return; }
    try { CSS.highlights.set('zj-find', new Highlight(r)); } catch (e) { /* ignore */ }
  },
  /* 把检索面板叫出来。真正的检索是「整本建索引 + 分片回填」，这里只管开面板和聚焦输入框 */
  openSearch() {
    const R = this;
    if (R.chromeOff) R.setChrome(false);
    if (R.panel === 'left') {
      if (R.leftTab !== 'search') { R.leftTab = 'search'; R.leftTabs && R.leftTabs.set('search', false); R.renderLeft(); }
    } else R.openPanel('left', 'search');
    const inp = $('#sr-input'); if (inp) { inp.focus(); inp.select(); }
  },
  renderMarks() {
    const R = this; const body = $('#r-left-body'); const c = S.cfg.books[R.book.id] || {}; const chs = R.data().chapters;
    /* m.stale 由一致性自愈打上：原文里已找不到这段文字（换过文件、改过解析），
       位置可能不准。只标记不删除——用户的东西，由用户决定 */
    const li = (kind, m, i) => `<li><button data-kind="${kind}" data-i="${i}"><div class="bm-h">${ic(kind === 'bm' ? 'bookmark' : 'quote')} ${esc(chLabel(chs[m.c] || { title: m.title }, m.c))}${m.stale ? `<span class="bm-stale" title="原文里找不到这段文字，落点可能不准">落点失准</span>` : ''}<span style="margin-left:auto">${fmt.rel(m.at)}</span></div><div class="bm-t">${esc(m.text || m.excerpt || '')}</div></button><button class="bm-del" data-del="${kind}:${i}" aria-label="删除">${ic('x')}</button></li>`;
    const bms = c.bookmarks || [], exs = c.excerpts || [], hls = (c.hls || []).filter((h) => h.len > 0);
    const liHl = (h, i) => `<li><span class="bm-hl" data-c="${h.color || 'y'}"></span><button data-kind="hl" data-i="${i}"><div class="bm-h">${ic('note')} ${esc(chLabel(chs[h.c], h.c))}${h.stale ? `<span class="bm-stale" title="原文里找不到这段文字，位置可能不准">落点失准</span>` : ''}<span style="margin-left:auto">${fmt.rel(h.at)}</span></div><div class="bm-t">${esc(h.quote || '')}</div>${h.note ? `<div class="bm-t bm-note">${esc(h.note)}</div>` : ''}</button><button class="bm-del" data-del="hl:${i}" aria-label="删除">${ic('x')}</button></li>`;
    const listHTML = (hls.length ? `<div class="bm-group">高亮与批注</div><ul class="bm">${hls.map((h, i) => liHl(h, i)).join('')}</ul>` : '')
      + (bms.length ? `<div class="bm-group">书签</div><ul class="bm">${bms.map((m, i) => li('bm', m, i)).join('')}</ul>` : '')
      + (exs.length ? `<div class="bm-group">书摘</div><ul class="bm">${exs.map((m, i) => li('ex', m, i)).join('')}</ul>` : '');
    body.innerHTML = (listHTML ? listHTML + `<div class="bm-tools"><button class="btn" data-nx>${ic('note')} 导出这本的笔记</button></div>` : '') || `<div class="panel-empty">${ic('bookmark')}还没有高亮、批注或书摘<p>阅读时划选文字：点色点加高亮，点「批注」写想法</p></div>`;
    const nxBtn = $('[data-nx]', body); if (nxBtn) nxBtn.onclick = () => exportNotes(R.book);
    $$('button[data-kind]', body).forEach((b) => b.addEventListener('click', () => {
      const m = (b.dataset.kind === 'bm' ? bms : b.dataset.kind === 'ex' ? exs : hls)[+b.dataset.i]; if (!m) return;
      if (m.c === R.ci) R.jump(m.o); else R.loadChapter(m.c, m.o);
      // 窄屏下面板占 92vw，整屏都被它盖住：不关掉的话跳转发生在背后，看起来就是「点了没反应」。
      // 目录那边早就有这一步（MOBILE 才关），书签这边漏了。
      if (MOBILE || innerWidth <= 700) R.closePanels();
    }));
    $$('[data-del]', body).forEach((b) => b.addEventListener('click', () => { const [k, i] = b.dataset.del.split(':'); if (k === 'bm') bms.splice(+i, 1); else if (k === 'ex') exs.splice(+i, 1); else { (c.hls || []).splice((c.hls || []).indexOf(hls[+i]), 1); R.paintHls(); } Store.schedule(); R.renderMarks(); R.updateUI(); }));
  },

  /* ---------- 书签 / 书摘 ---------- */
  toggleBookmark() {
    const R = this; const c = bookCfg(R.book.id); const bms = (c.bookmarks ||= []);
    const idx = bms.findIndex((b) => b.c === R.ci && Math.abs(b.o - R.offset) < 400);
    if (idx >= 0) { bms.splice(idx, 1); Toast.show('已移除书签'); }
    else { bms.push({ c: R.ci, o: R.offset, title: R.chapterTitle, excerpt: R.body.slice(R.offset, R.offset + 40).replace(/\s+/g, ' '), at: Date.now() }); Toast.show('已添加书签', { icon: 'bookmark' }); }
    Store.schedule(); R.updateUI(); if (R.panel === 'left' && R.leftTab === 'marks') R.renderMarks();
  },
  addExcerpt(text, off) {
    const R = this; const c = bookCfg(R.book.id); (c.excerpts ||= []).push({ c: R.ci, o: off, title: R.chapterTitle, text, at: Date.now() });
    Store.schedule(); Toast.show('已存为书摘', { icon: 'quote' }); if (R.panel === 'left' && R.leftTab === 'marks') R.renderMarks();
  },
  /* 某个文本节点里的第 off 个字符，对应本章正文的第几个字（绝对偏移）。
     富文本块里选区可能落在任意一个文本节点上，所以要靠 segs 累加，注音不在其中。 */
  /* DOM 文本节点 + 节点内偏移 → 全书字符偏移（书签存的就是这个数）。
     落在正文之外的节点返回 null：页眉、插图占位、注音 rt 都可能被选到，调用方据此忽略 */
  offsetOf(node, off) {
    const R = this;
    if (!node) return null;
    if (node.nodeType !== 3) {
      const ch = node.childNodes[off];
      if (!ch) { if (node.nodeType === 1 && node.parentNode === R.parasEl) return null; return null; }
      node = ch.nodeType === 3 ? ch : (ch.firstChild && ch.firstChild.nodeType === 3 ? ch.firstChild : null);
      if (!node) return null; off = 0;
    }
    let p = R.paras.find((x) => x.node === node);
    if (p) return p.start + Math.min(off, node.nodeValue.length);
    p = R.paras.find((x) => x.el && x.el.contains(node));
    if (!p) return null;
    const pre = document.createRange();
    try { pre.selectNodeContents(p.el); pre.setEnd(node, off); } catch (e) { return null; }
    let acc = 0;
    for (const g of (p.segs || [])) {
      if (g.node === node) { acc += Math.min(off, g.len); break; }
      let c = 0; try { c = pre.comparePoint(g.node, 0); } catch (e) { c = -1; }
      if (c > 0) break;                 // 这个节点整个在落点之后
      acc += g.len;
    }
    return p.start + acc;
  },
  selOffset() {
    const R = this; const sel = getSelection(); if (!sel || sel.isCollapsed || !sel.rangeCount) return null;
    const range = sel.getRangeAt(0);
    const off = R.offsetOf(range.startContainer, range.startOffset);
    if (off == null) return null;
    const text = sel.toString().trim(); if (!text) return null;
    return { off, text: text.slice(0, 300) };
  },
  /* 划选的整段范围：起点取小、终点取大（从后往前划也一样） */
  selSpan() {
    const R = this; const sel = getSelection(); if (!sel || sel.isCollapsed || !sel.rangeCount) return null;
    const range = sel.getRangeAt(0);
    const a = R.offsetOf(range.startContainer, range.startOffset);
    const b = R.offsetOf(range.endContainer, range.endOffset);
    if (a == null || b == null) return null;
    const o = Math.min(a, b), e = Math.max(a, b);
    if (e - o < 1) return null;
    return { o, len: e - o, text: selText() };
  },
  /* 章内偏移 → 文本节点 + 节点内下标；offset 恰好落在段落末尾时取该段最后一个字之后 */
  nodeAt(off) {
    const R = this; if (!R.paras || !R.paras.length) return null;
    const p = R.paras.find((x) => off >= x.start && off <= x.start + x.len);
    if (!p) return null;
    const k = off - p.start;
    if (k <= 0) { const a = R.segAt(p, 0); return [a[0], 0]; }
    if (k >= p.len) { const S = p.segs || [{ node: p.node, len: p.len }]; const last = S[S.length - 1]; return [last.node, last.node.nodeValue.length]; }
    return R.segAt(p, k);
  },
  /* 一条高亮 → 每段一个 Range。不直接用跨块的 Range：Chromium 绘制跨块 highlight 时会丢掉
     background 的透明度（浅蓝变成实心蓝），按段拆开就一致了，也顺手把段间距排除在外 */
  rangesFor(o, len) {
    const R = this; const out = []; const s = o, e = o + len;
    for (const p of (R.paras || [])) {
      const a = Math.max(s, p.start), b = Math.min(e, p.start + p.len);
      if (b <= a) continue;
      const na = R.nodeAt(a), nb = R.nodeAt(b);
      if (!na || !nb) continue;
      const rg = document.createRange();
      try { rg.setStart(na[0], na[1]); rg.setEnd(nb[0], nb[1]); } catch (err) { continue; }
      out.push(rg);
    }
    return out;
  },

  /* ---------- 高亮与批注 ---------- */
  /* 高亮一条长这样：{ c 章号, o 章内起点字符偏移, len 字符数, color 五色之一, note 批注文字, quote 原文快照, at 时间 }
     落点与书签、进度共用同一套坐标系，所以改过滤规则后会一起漂——重定位逻辑见「书签落点修复」区块 */
  hls() { const c = this.book && bookCfg(this.book.id); return (c && c.hls) || []; },
  /* 把本章的高亮铺到 Range 上：每种颜色一个 Highlight 对象，批注另叠一层下划线 */
  /* 高亮不改 DOM，只往 CSS.highlights 里塞 Range：改 DOM 会打乱段落模型（偏移全变），
     也会和正在划选的 Range 打架。代价是拿不到点击事件——命中判定只能自己按字符矩形算，见 hitHl */
  paintHls() {
    const R = this;
    if (!HL_OK || !R.book) return;
    CSS.highlights.clear(); R.hlRects = [];
    const list = R.hls().filter((h) => h.c === R.ci && h.len > 0);
    if (!list.length) return;
    const byColor = new Map(); const notes = [];
    for (const h of list) {
      const rgs = R.rangesFor(h.o, h.len); if (!rgs.length) continue;
      const k = HL_COLORS.includes(h.color) ? h.color : 'y';
      if (!byColor.has(k)) byColor.set(k, []);
      for (const rg of rgs) byColor.get(k).push(rg);
      R.hlRects.push({ h, rgs });
      if (h.note) for (const rg of rgs) notes.push(rg);
    }
    for (const [k, ranges] of byColor) {
      const hl = new Highlight(); for (const rg of ranges) hl.add(rg);
      CSS.highlights.set('hl-' + k, hl);
    }
    if (notes.length) { const hl = new Highlight(); for (const rg of notes) hl.add(rg); CSS.highlights.set('hl-note', hl); }
  },
  /* 点到哪条高亮上：拿 Range 的屏幕矩形做命中测试，旋转、缩放都不影响 */
  hitHl(x, y) {
    const R = this; if (!R.hlRects || !R.hlRects.length) return null;
    let near = null, nearD = 1e9;
    for (let i = R.hlRects.length - 1; i >= 0; i--) {
      const { h, rgs } = R.hlRects[i];
      for (const rg of rgs) {
        const rects = rg.getClientRects();
        let box = null;
        for (let j = 0; j < rects.length; j++) {
          const r = rects[j];
          if (x >= r.left - 2 && x <= r.right + 2 && y >= r.top - 2 && y <= r.bottom + 2) return h;
          box = box ? { l: Math.min(box.l, r.left), t: Math.min(box.t, r.top), r: Math.max(box.r, r.right), b: Math.max(box.b, r.bottom) }
                    : { l: r.left, t: r.top, r: r.right, b: r.bottom };
        }
        /* 行与行之间有段距和行距，点在缝里也算点到这条高亮——阈值压得很小，不会误吃旁边的段落 */
        if (box && x >= box.l - 4 && x <= box.r + 4) {
          const d = y < box.t ? box.t - y : y > box.b ? y - box.b : 0;
          if (d < nearD) { nearD = d; near = h; }
        }
      }
    }
    return nearD <= 10 ? near : null;
  },
  addHl(span, color) {
    const R = this; const c = bookCfg(R.book.id);
    const h = { id: 'h' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
      c: R.ci, o: span.o, len: span.len, color: color || 'y', note: '', quote: (span.text || '').replace(/\s+/g, ' ').trim().slice(0, 120), at: Date.now() };
    (c.hls ||= []).push(h);
    Store.schedule(); R.paintHls();
    if (R.panel === 'left' && R.leftTab === 'marks') R.renderMarks();
    return h;
  },
  delHl(id) {
    const R = this; const c = bookCfg(R.book.id); const a = (c.hls ||= []);
    const i = a.findIndex((h) => h.id === id); if (i < 0) return;
    a.splice(i, 1); Store.schedule(); R.paintHls();
    if (R.panel === 'left' && R.leftTab === 'marks') R.renderMarks();
  },
  /* 批注 / 改色卡片：点高亮，或划选后点「批注」 */
  openHlCard(h, focus) {
    const R = this; if (!h) return;
    R.closeHlCard();
    const d = R.data(); const ch = d && d.chapters[R.ci];
    const quote = h.quote || (ch ? d.text.slice(ch.start + h.o, ch.start + h.o + h.len) : '');
    const box = document.createElement('div'); box.className = 'hl-card'; box.id = 'r-hl-card';
    box.innerHTML = `<div class="hc-top"><div class="hc-cols">${HL_COLORS.map((k) => `<button class="hc-c" data-c="${k}" data-tooltip="${HL_NAMES[k]}" aria-label="${HL_NAMES[k]}"></button>`).join('')}</div><div class="spacer"></div><button class="rbtn hc-btn" data-a="x" aria-label="关闭">${ic('x')}</button></div>
      <div class="hc-q"></div>
      <textarea class="hc-note" rows="3" placeholder="写点批注…（可以留空，只留高亮）"></textarea>
      <div class="hc-foot"><button class="btn btn--sm hc-del" data-a="del">删除</button><div class="spacer"></div><button class="btn btn--sm hc-btn" data-a="save">保存</button></div>`;
    $('.hc-q', box).textContent = quote;
    const ta = $('.hc-note', box); ta.value = h.note || '';
    const paint = () => $$('.hc-c', box).forEach((b) => b.classList.toggle('is-on', b.dataset.c === (h.color || 'y')));
    paint();
    $('#reader').appendChild(box);
    requestAnimationFrame(() => box.classList.add('is-on'));
    $$('.hc-c', box).forEach((b) => b.addEventListener('click', () => {
      h.color = b.dataset.c; Store.schedule(); R.paintHls(); paint();
    }));
    box.addEventListener('click', (e) => {
      const a = e.target.closest('[data-a]'); if (!a) return;
      const k = a.dataset.a;
      if (k === 'x') R.closeHlCard();
      else if (k === 'del') { R.delHl(h.id); R.closeHlCard(); Toast.show('已删除这条标注'); }
      else if (k === 'save') {
        h.note = ta.value.trim().slice(0, 2000); Store.schedule(); R.paintHls(); R.closeHlCard();
        Toast.show(h.note ? '批注已保存' : '已保存', { icon: 'note' });
        if (R.panel === 'left' && R.leftTab === 'marks') R.renderMarks();
      }
    });
    if (focus) setTimeout(() => ta.focus(), 60);
  },
  closeHlCard() {
    const R = this; const box = $('#r-hl-card'); if (!box) return false;
    box.remove(); return true;
  },
  showSel() {
    const R = this; const info = R.selOffset(); if (!info) { R.hideSel(); return; }
    const sel = getSelection(); const rects = sel.getRangeAt(0).getClientRects(); if (!rects.length) { R.hideSel(); return; }
    const rd = $('#reader');
    let pop = $('.sel-pop', rd); if (!pop) {
      pop = document.createElement('div'); pop.className = 'sel-pop t-dropdown';
      pop.innerHTML = (HL_OK ? `<div class="sel-row sel-colors">${HL_COLORS.map((k) => `<button class="sel-c" data-c="${k}" aria-label="${HL_NAMES[k]}色高亮"></button>`).join('')}</div>` : '')
        + `<div class="sel-row"><button data-a="bm">${ic('bookmark')}书签</button><button data-a="ex">${ic('quote')}书摘</button><button data-a="note">${ic('note')}批注</button><button data-a="copy">${ic('copy')}复制</button><button data-a="speak">${ic('headphones')}朗读</button></div>`;
      pop.addEventListener('mousedown', (e) => e.preventDefault());
      pop.addEventListener('click', (e) => {
        const b = e.target.closest('button'); if (!b) return;
        const color = b.dataset.c; const a = b.dataset.a;
        if (color) {                                   // 色点：直接用划选范围建一条高亮
          const span = R.selSpan();
          getSelection().removeAllRanges(); R.hideSel();   // 先撤选区再上色，避免同一帧里两者抢绘制
          if (span) { R.addHl(span, color); Toast.show('已加高亮', { icon: 'note' }); }
          else Toast.show('这段没法定位，换个位置再划一次', { icon: 'info' });
          return;
        }
        const text = selText();
        if (a === 'bm') { const c = bookCfg(R.book.id); (c.bookmarks ||= []).push({ c: R.ci, o: info.off, title: R.chapterTitle, excerpt: text.slice(0, 60), at: Date.now() }); Store.schedule(); Toast.show('已添加书签', { icon: 'bookmark' }); R.updateUI(); }
        else if (a === 'ex') R.addExcerpt(text, info.off);
        else if (a === 'note') {                       // 批注：先落一条黄高亮，再开卡片写注释
          const span = R.selSpan();
          if (!span) Toast.show('这段没法定位，换个位置再划一次', { icon: 'info' });
          else { const h = R.addHl(span, 'y'); R.openHlCard(h, true); }
        }
        else if (a === 'copy') navigator.clipboard?.writeText(text).then(() => Toast.show('已复制')).catch(() => Toast.show('复制失败', { icon: 'info' }));
        else if (a === 'speak') R.speakText(text);
        getSelection().removeAllRanges(); R.hideSel();
      });
      rd.appendChild(pop);
    }
    const first = rects[0], last = rects[rects.length - 1];
    /* 弹层挂在 .reader 里，所以坐标必须用局部系：旋转后 rr 是外接框，宽高和 left/top 都不能直接用 */
    const f = R.frame();
    const f1 = R.toLocal(first.left, first.top), f1b = R.toLocal(first.right, first.bottom);
    const l1 = R.toLocal(last.left, last.top), l1b = R.toLocal(last.right, last.bottom);
    const selTop = Math.min(f1.y, f1b.y), selBottom = Math.max(l1.y, l1b.y);
    const cx = (Math.max(f1.x, f1b.x, 0) + Math.min(l1.x, l1b.x, f.w)) / 2;
    pop.style.left = '0px'; pop.style.top = '0px'; pop.style.visibility = 'hidden'; pop.classList.add('is-open'); pop.setAttribute('data-origin', 'bottom-center');
    const w = pop.offsetWidth, h = pop.offsetHeight;
    /* 触摸屏上系统的文字工具条贴着选区弹（高约 40–48px），我们贴 12px 就正好被它压住，
       手指够不着自己的按钮。所以触摸设备把间距拉到 58px，上下躲开；哪边空间不够就换另一侧。 */
    const touchish = matchMedia('(pointer: coarse)').matches || innerWidth <= 760;
    const GAP = touchish ? 58 : 12;
    let x = clamp(cx - w / 2, 8, f.w - w - 8); let y = selTop - h - GAP; let origin = 'bottom-center';
    if (y < (touchish ? 74 : 60)) { y = selBottom + GAP; origin = 'top-center'; }
    y = clamp(y, 8, f.h - h - 8);
    pop.style.left = x + 'px'; pop.style.top = y + 'px'; pop.style.visibility = ''; pop.setAttribute('data-origin', origin);
    pop.style.setProperty('--ax', clamp(cx - x, 14, w - 14) + 'px');
  },
  hideSel() { const pop = $('.sel-pop', $('#reader')); if (pop) pop.remove(); },
  /* 正文里的注号：点开在底部浮一张注释卡片，不跳页、不离开当前阅读位置 */
  showNote(key) {
    const R = this; const d = R.data(); const notes = d && d.epub && d.epub.notes;
    const txt = notes && notes.get(key);
    if (!txt) { Toast.show('这条注释没有内容', { icon: 'info' }); return; }
    R.hideNote();
    const pop = document.createElement('div'); pop.className = 'rd-note'; pop.id = 'r-note';
    pop.innerHTML = `<div class="rd-note-h">注释</div><div class="rd-note-b"></div><button class="rd-note-x" aria-label="关闭">${ic('x')}</button>`;
    $('.rd-note-b', pop).textContent = txt;
    $('#reader').appendChild(pop);
    pop.addEventListener('click', (e) => { if (e.target.closest('.rd-note-x') || e.target === pop) R.hideNote(); });
    requestAnimationFrame(() => pop.classList.add('is-on'));
    /* 这一监听挂在捕获阶段，比阅读器自己的 Esc 先跑。不把按键截住的话，
       「关掉注脚」和「退出阅读」会同时发生——退到书架就再也看不到刚才那页 */
    const onEsc = (ev) => { if (ev.key !== 'Escape') return; ev.preventDefault(); ev.stopPropagation(); R.hideNote(); document.removeEventListener('keydown', onEsc, true); };
    document.addEventListener('keydown', onEsc, true);
  },
  hideNote() { const p = $('#r-note'); if (p) p.remove(); },

  /* ---------- 书内锚点 ---------- */
  /* 把 href 指向的元素换算成字符偏移。元素自己有文字就交给 offsetOf；
     空锚点（<a id="fn1"></a>）、图片、分隔线没有文字，就取文档顺序在它之后的
     第一个文本节点 —— 这也是 EPUB 里「锚点插在段首」的常见写法 */
  anchorOffset(el) {
    const R = this;
    const direct = R.offsetOf(el, 0);
    if (direct != null) return direct;
    const tw = document.createTreeWalker($('#r-flow'), NodeFilter.SHOW_TEXT);
    for (let n = tw.nextNode(); n; n = tw.nextNode()) {
      if (n.parentNode && n.parentNode.closest && n.parentNode.closest('[data-rd-rt]')) continue;
      if (el.contains(n)) return R.offsetOf(n, 0);
      let after = false;
      try { after = !!(el.compareDocumentPosition(n) & Node.DOCUMENT_POSITION_FOLLOWING); } catch (e) { after = false; }
      if (after) return R.offsetOf(n, 0);
    }
    return null;
  },
  scrollToAnchor(id) {
    const R = this;
    if (!id) return false;
    let el = null;
    try {
      const safe = (window.CSS && CSS.escape) ? CSS.escape(id) : String(id).replace(/["\\]/g, '\\$&');
      el = $('#r-flow [data-rd-id="' + safe + '"]');
    } catch (e) { el = null; }
    if (!el) return false;
    const off = R.anchorOffset(el);
    if (off == null) { R.jump(0); return true; }
    R.jump(off);
    /* 跳过去还得让人看见落在哪：闪一下底色再淡掉，比只挪视口清楚 */
    el.classList.add('rd-anchor-flash');
    setTimeout(() => { el.classList.remove('rd-anchor-flash'); }, 1200);
    return true;
  },
  /* href 存的是「路径#id」：路径为空表示本章；有路径且不是当前章，就先换章再定位。
     路径用 chapter.src 对回章号——spine 顺序才是阅读顺序，不能用 manifest 猜 */
  async goAnchor(spec) {
    const R = this; const raw = String(spec || '');
    const cut = raw.lastIndexOf('#');
    const path = cut > 0 ? raw.slice(0, cut) : '';
    const id = cut >= 0 ? raw.slice(cut + 1) : raw;
    if (!id) return;
    if (path) {
      const chs = (R.data().chapters) || [];
      /* 一个 xhtml 常被标题切分切成好几章（同一 src 出现多次），
         所以要在一堆同 src 的候选里挑「blocks 里真有这个 id」的那一章，
         不能 findIndex 撞第一个就走 */
      const cand = [];
      for (let i = 0; i < chs.length; i++) if (chs[i].src === path) cand.push(i);
      if (!cand.length) { Toast.show('这条链接指向的内容不在本书里', { icon: 'info' }); return; }
      let ci = cand[0];
      if (cand.length > 1) {
        const needle = 'data-rd-id="' + id + '"';
        const hit = cand.find((i) => (chs[i].blocks || []).some((b) => b.html && b.html.indexOf(needle) >= 0))
          ?? cand.find((i) => (chs[i].ids || []).indexOf(id) >= 0);
        if (hit != null) ci = hit;
      }
      if (ci !== R.ci) await R.loadChapter(ci, 0, { instant: true });
      if (R.scrollToAnchor(id)) return;
      /* 元素不在，但这块章名本来就是那个标题（标题块被吃掉了）：章首就是目标 */
      if ((chs[ci].ids || []).indexOf(id) >= 0) { R.jump(0); return; }
      Toast.show('这个位置在当前章节里没找到', { icon: 'info' });
      return;
    }
    if (!R.scrollToAnchor(id)) Toast.show('这个位置在当前章节里没找到', { icon: 'info' });
  },

  /* 外链：先看有没有网，再问一句。没网时连问都不问——问完点了也只会得到浏览器
     的「找不到服务器」，不如直接说清楚。判断只用 navigator.onLine，它不需要发请求；
     真去做一次连通性探测，就等于每本书打开时都偷偷往外面发东西，那是这版最不能破的线 */
  openExt(raw) {
    const R = this; const u = String(raw || '').trim();
    if (!u) return;
    if (!/^(https?:|mailto:|tel:)/i.test(u)) return;
    if (!navigator.onLine) { Toast.show('离线阅读，外部链接不打开', { icon: 'info' }); return; }
    let host = u;
    try { if (/^https?:/i.test(u)) host = new URL(u).host || u; } catch (e) { /* 地址不规范就照原样显示 */ }
    const mail = /^mailto:/i.test(u); const tel = /^tel:/i.test(u);
    const what = mail ? '给这个地址写邮件' : tel ? '拨打这个号码' : '离开纸页，在浏览器里打开它';
    const tip = mail ? '会交给系统的邮件程序。' : tel ? '会交给系统的拨号程序。' : '新标签页打开，纸页留在原处；读到的位置已经记住了。';
    Modal.show({
      title: '要离开阅读吗', small: true,
      /* 沿用阅读器当前的纸色主题，别在书页中间糊一块白板 */
      rd: $('#reader').dataset.theme || null,
      body: `<p class="ext-q">${esc(what)}？</p><div class="ext-url">${esc(host)}</div><p class="ext-hint">当前设备有网络连接。${esc(tip)}</p>`,
      foot: `<button class="btn btn--ghost" id="ext-stay">继续读</button><button class="btn btn--accent" id="ext-go">${mail ? '写邮件' : tel ? '拨打' : '打开'}</button>`,
    });
    const stay = $('#ext-stay'); if (stay) stay.onclick = () => Modal.close();
    const go = $('#ext-go');
    if (go) go.onclick = () => {
      Modal.close();
      try {
        if (/^https?:/i.test(u)) {
          /* 用隐藏的 <a target="_blank"> 而不是 window.open：带 noopener 的 window.open
             按规范返回 null，拿它判「被拦住了」会误判，然后一路把纸页自己导航走——那才是真丢读位。
             走 <a> 既拿不到 opener，也不会替换当前页面 */
          const a = document.createElement('a');
          a.href = u; a.target = '_blank'; a.rel = 'noopener noreferrer';
          a.style.display = 'none';
          document.body.appendChild(a); a.click(); a.remove();
        } else location.href = u;
      } catch (e) { Toast.show('浏览器拦住了这个链接', { icon: 'info' }); }
    };
  },

  /* ---------- 朗读 ---------- */
  /* 语音合成的失败要说人话。这些码是规范里的 error 值，直接甩给用户全是英文 */
  ttsWhy(code) {
    const M = {
      'not-allowed': '浏览器不让这次朗读出声，先点一下正文、再点朗读',
      'audio-busy': '有一个页面正占着声音输出',
      'audio-hardware': '这台设备没有可用的声音输出',
      network: '语音合成需要联网，这个页面是离线的',
      'synthesis-unavailable': '这台设备没有可用的语音合成引擎',
      'synthesis-failed': '语音合成失败了',
      'language-unavailable': '没有这本书语言的语音包',
      'voice-unavailable': '选定的音色不在这台设备上',
      'text-too-long': '这一段太长，语音合成读不了',
    };
    return M[code] || ('语音合成报错：' + (code || '未知原因'));
  },
  /* 起播看门狗：speak() 只是把话交给浏览器。没装语音包、系统 TTS 服务被杀、
     不在用户手势里调用时，它既不触发 onstart 也不触发 onerror ——
     界面已经切成「正在朗读」，用户只看到图标亮着，一点声音都没有，而且永远不会停。
     4 秒还没起播就认定它哑了，说清原因并把图标收回去 */
  watchQuiet(u, what) {
    const T = this.tts; clearTimeout(T.mute);
    T.mute = setTimeout(() => {
      if (T.utt !== u) return;                    // 已经换成下一段了，不是这一段的锅
      let speaking = false;
      try { speaking = speechSynthesis.speaking; } catch (e) { speaking = false; }
      if (speaking) return;                       // 真在念，只是 onstart 来得晚
      this.stopTTS();
      Toast.show(`朗读没有出声：${what}，可以在设置里换一个音色再试`, { icon: 'info', dur: 5200 });
    }, 4000);
  },
  startTTS() {
    const R = this; const T = R.tts;
    if (!('speechSynthesis' in window)) { Toast.show('当前浏览器不支持语音朗读', { icon: 'info' }); return; }
    const synth = speechSynthesis; synth.cancel();
    const chunks = []; R.paras.forEach((p, i) => { const t = p.text || p.node.textContent; for (let j = 0; j < t.length; j += 110) chunks.push({ pi: i, text: t.slice(j, j + 110) }); });
    let si = 0; while (si < chunks.length && R.paras[chunks[si].pi].start < R.offset) si++;
    T.chunks = chunks; T.qi = si; T.active = true; R.ttsUserMoved = false;
    clearInterval(T.resume); T.resume = setInterval(() => { if (synth.speaking && !synth.paused) { synth.pause(); synth.resume(); } }, 10000);
    /* 音色也认书语言：以前一律先挑 zh-CN，英文书就变成「用中文音色念英文」。
       顺序是 —— 用户亲手选的 > 与正文语言同语种的 > 中文的 > 不用指定（直接落到 u.lang） */
    const voices = synth.getVoices();
    const bookLang = (($('#r-flow') && $('#r-flow').getAttribute('lang')) || 'zh-CN').toLowerCase();
    const base = bookLang.split('-')[0];
    const sameLang = (v) => { const l = String(v.lang || '').toLowerCase(); return l === base || l.startsWith(base + '-'); };
    T.voice = voices.find((v) => v.name === S.cfg.settings.ttsVoice)
      || voices.find(sameLang)
      || voices.find((v) => /^zh([-_]CN|$)/i.test(v.lang)) || voices.find((v) => /^zh/i.test(v.lang)) || null;
    const speakNext = () => {
      if (!T.active) return;
      if (T.qi >= T.chunks.length) {
        const d = R.data();
        /* chunks 只由当前单元的段落拼成，读到单元末尾要接着读下一个单元，
           否则一章被切成几个单元之后，朗读每个单元都会「读完就结束」 */
        if (R.unitEnd != null && R.unitEnd < R.bodyLen) { R.loadChapter(R.ci, R.unitEnd); return; }
        if (R.ci < d.chapters.length - 1) { R.loadChapter(R.ci + 1, 0); return; }
        R.stopTTS(); Toast.show('朗读结束'); return;
      }
      const ch = T.chunks[T.qi++];
      /* 段落表在换章、过滤、重新排版时会被换掉，而 chunks 记的是旧下标。
         以前这里会拿一个 undefined 去读 .el，异常冒出 speakNext，朗读就此静默停住 */
      if (!R.paras[ch.pi]) { R.stopTTS(); Toast.show('朗读停在一处找不到的段落，已回到正文开头', { icon: 'info' }); return; }
      const u = new SpeechSynthesisUtterance(ch.text); T.utt = u;
      R.watchQuiet(u, T.voice ? '这台设备的语音合成没有响应' : '没找到可用音色');
      /* 没指定音色时跟随正文语言：一本英文书用 zh-CN 音色念出来是逐字母念的中式怪调。
         lang 取自开书时挂在 #r-flow 上的值（EPUB 的 dc:language，TXT 兜底 zh-Hans） */
      const flowLang = ($('#r-flow') && $('#r-flow').getAttribute('lang')) || 'zh-CN';
      u.lang = T.voice ? T.voice.lang : flowLang; if (T.voice) u.voice = T.voice; u.rate = S.cfg.settings.ttsRate;
      u.onstart = () => { clearTimeout(T.mute); if (!T.active) return; const p = R.paras[ch.pi]; if (!p) return; $$('#r-flow p.is-speaking').forEach((x) => x.classList.remove('is-speaking')); (p.el || p.node.parentNode).classList.add('is-speaking');
        if (R.mode() === 'page') { const pg = R.pageOf(p, 0); if (pg !== R.page && !R.ttsUserMoved) { R.page = pg; R.offset = R.pageStart(pg); R.applyPage(); R.savePos(); } } };
      u.onend = () => { clearTimeout(T.mute); if (T.active) speakNext(); };
      u.onerror = (e) => {
        clearTimeout(T.mute);
        if (T.active && e.error !== 'interrupted' && e.error !== 'canceled') { R.stopTTS(); Toast.show('朗读中断：' + R.ttsWhy(e.error), { icon: 'info' }); }
      };
      synth.speak(u);
    };
    T.speakNext = speakNext; speakNext();
    $('#tts-swap').dataset.state = 'b'; R.updateUI();
  },
  stopTTS() {
    const R = this; const T = R.tts; if (!T.active) { $('#tts-swap').dataset.state = 'a'; return; }
    T.active = false; clearInterval(T.resume); clearTimeout(T.mute); try { speechSynthesis.cancel(); } catch (e) { /* ignore */ }
    $$('#r-flow p.is-speaking').forEach((x) => x.classList.remove('is-speaking'));
    $('#tts-swap').dataset.state = 'a'; R.updateUI();
  },
  speakText(text) {
    if (!('speechSynthesis' in window)) { Toast.show('当前浏览器不支持语音朗读', { icon: 'info' }); return; }
    this.stopTTS(); const u = new SpeechSynthesisUtterance(text);
    u.lang = (($('#r-flow') && $('#r-flow').getAttribute('lang')) || 'zh-CN');   // 同上：单段朗读也认正文语言
    u.rate = S.cfg.settings.ttsRate;
    this.tts.utt = u; this.watchQuiet(u, '这台设备的语音合成没有响应');
    u.onstart = () => { clearTimeout(this.tts.mute); };
    u.onend = () => { clearTimeout(this.tts.mute); };
    speechSynthesis.cancel(); speechSynthesis.speak(u);
  },

  /* ---------- 自动翻页 / 定时 ---------- */
  startAuto() { const R = this; R.stopAuto(); const sec = S.cfg.settings.autoSec; R.autoTimer = setInterval(() => { if (document.hidden || $('#r-curtain').classList.contains('is-on')) return; R.next(true); }, sec * 1000); R.updateUI(); Toast.show(`自动翻页：每 ${sec} 秒一页`); },
  stopAuto() { clearInterval(this.autoTimer); this.autoTimer = null; if (this.isOpen) this.updateUI(); },
  setSleep(min) {
    const R = this; clearTimeout(R.sleepTimer); R.sleepTimer = null;
    if (!min) { Toast.show('已关闭定时'); return; }
    R.sleepTimer = setTimeout(() => { R.sleepTimer = null; R.stopAuto(); R.stopTTS(); $('#curtain-title').textContent = '时间到了'; $('#curtain-text').textContent = `已在「${R.book.title}」停留 ${min} 分钟，休息一下吧，眼睛和脖子都会感谢你。`; $('#r-curtain').classList.add('is-on'); R.updateUI(); }, min * 60000);
    Toast.show(`${min} 分钟后自动暂停`, { icon: 'timer' }); R.updateUI();
  },
  stopSleep() { clearTimeout(this.sleepTimer); this.sleepTimer = null; },

  /* ---------- 设置面板 ---------- */
  renderSettings() {
    const R = this; const s = S.cfg.settings; const body = $('#r-right-body'); const m4 = m4Now();
    const skinNow = SKINS.some((x) => x.v === S.cfg.shelf.skin) ? S.cfg.shelf.skin : 'paper';
    const themes = allThemes().filter((t) => t.custom || !t.skin || t.skin === skinNow);
    const slider = (id, label, min, max, step, val, fmtFn, unit) => `<div class="set-row"><label>${label}</label><input type="range" class="rng" id="${id}" min="${min}" max="${max}" step="${step}" value="${val}"><span class="val" id="${id}-v">${fmtFn(val)}${unit}</span></div>`;
    const seg = (id, opts, cur) => `<div class="set-row"><div class="seg" id="${id}">${opts.map((o) => `<button data-v="${o.v}" aria-pressed="${o.v === cur}">${o.n}</button>`).join('')}</div></div>`;
    const toggle = (id, label, on, desc) => `<div class="set-row"><div style="flex:1;min-width:0"><div>${label}</div>${desc ? `<div style="font-size:12px;color:var(--rd-muted)">${desc}</div>` : ''}</div><button class="t-toggle" id="${id}" role="switch" data-on="${!!on}" aria-label="${label}"><span class="t-toggle-thumb"></span></button></div>`;
    body.innerHTML = `
      <div class="set-group"><h4>${ic('sun')} 背景${s.autoTheme === false ? `<button class="linkbtn" id="follow-mode" title="界面切到深色时，纸张也一起变深">跟随界面</button>` : ''}</h4><div class="sws">${themes.map((t) => `<button class="sw" data-th="${t.id}" aria-pressed="${t.id === s.theme}" title="${t.name}" data-custom="${t.custom ? 1 : 0}" style="--sw:${t.bg};--sw-fg:${isDarkTheme(t.id) ? '#eee' : '#333'}"><i></i></button>`).join('')}</div>
        <div class="set-row" style="margin-top:10px;gap:8px"><button class="btn btn--sm" id="th-add">${ic('plus')} 自定义纸色</button><button class="btn btn--sm" id="th-imp">导入 JSON</button></div>
        <div class="set-row" style="margin-top:10px;gap:8px"><button class="btn btn--sm" id="bg-add">${ic('plus')} 导入背景图</button>${s.bgId ? `<button class="btn btn--sm" id="bg-del">移除</button>` : ''}</div>
        ${s.bgId ? slider('bgAlpha', '图片透明度', 5, 100, 5, Math.round((s.bgAlpha || 0) * 100), (v) => v, '%') + slider('bgSat', '饱和度', 0, 200, 10, s.bgSat, (v) => v, '%')
          + `<div class="set-row"><label>方向</label><div class="seg" id="bgRot">${[0, 90, 180, 270].map((d) => `<button data-v="${d}" aria-pressed="${normRot(s.bgRot || 0) === d}">${d}°</button>`).join('')}</div></div>`
          + slider('bgBlur', '高斯模糊', 0, 40, 1, s.bgBlur, (v) => v, 'px')
          + '<div class="panel-tip">图片垫在纸色之上、文字之下。透明度低时纸色透出来当蒙版，深色纸配亮图建议压到 30% 以下；模糊会把线条和明暗揉开，相当于给文字铺一层磨砂底。</div>' : ''}</div>
      <div class="set-group"><h4>${ic('type')} 字体</h4><div class="set-row"><div class="fonts">${Object.entries(FONTS).filter(([, f]) => !f.hide).map(([k, f]) => `<button class="fchip" data-f="${k}" aria-pressed="${k === s.font}" style="font-family:${esc(f.family)}" title="切换为${f.name}">${f.name}</button>`).join('')}${CUSTOM_FONTS.map((f) => `<button class="fchip fchip--custom" data-f="${f.id}" aria-pressed="${f.id === s.font}" style="font-family:${esc(fontFamilyOf(f.id))}" title="${esc(f.name)}（本机导入）"><span class="fname">${esc(f.name)}</span><span class="fchip-x" data-fdel="${f.id}" role="button" aria-label="删除这个字体">×</span></button>`).join('')}<button class="fchip fchip--add" id="font-add" title="导入本机的 ttf / otf / woff 字体">＋ 自定义</button>${canLocalFonts() ? `<button class="fchip" id="font-sys" title="从这台电脑已安装的字体里选">系统字体</button>` : ''}${String(s.font).startsWith('fam:') ? `<button class="fchip fchip--custom" data-f="${esc(s.font)}" aria-pressed="true" style="font-family:${esc(fontFamilyOf(s.font))}" title="手动指定的字体族"><span class="fname">${esc(String(s.font).slice(4))}</span></button>` : ''}<button class="fchip fchip--add" id="font-diag" title="看看这些字体名字在你电脑上到底落到了哪款字体">诊断</button></div></div>
        ${seg('wt', [{ v: 300, n: '细' }, { v: 400, n: '常规' }, { v: 500, n: '中粗' }], Math.round(+s.weight || 400))}
        ${toggle('wt-force', '压过书内字重', s.forceWeight !== false, '书里自带的样式把正文设粗时，也按上面的字重显示')}
        <div class="set-row" style="margin-top:10px"><button class="stepbtn" id="sz-minus">${ic('minus')}</button>${slider('sz', '字号', 13, 32, 1, s.size, (v) => v, 'px')}<button class="stepbtn" id="sz-plus">${ic('plus')}</button></div>
        ${slider('lh', '行距', 1.3, 2.6, 0.05, s.lh, (v) => (+v).toFixed(2), '')}
        ${slider('pp', '段距', 0, 2, 0.1, s.pp, (v) => (+v).toFixed(1), 'em')}
        ${slider('ls', '字距', 0, 0.2, 0.01, s.ls, (v) => Math.round(v * 100), '')}
        ${slider('textAlpha', '文字透明度', 20, 100, 5, s.textAlpha, (v) => v + '%', '')}</div>
      <div class="set-group"><h4>${ic('align')} 行线美化</h4>
        ${(s.vtext && s.mode !== 'scroll') ? '<div class="panel-tip">竖排时不画行线：稿纸线是按行高平铺的横线，竖排里「行」变成竖列，横线会横穿每一列的字。切回横排就恢复。</div>' : ''}
        ${(s.vtext && s.mode !== 'scroll') ? '' : toggle('rule', '每行文字下画线', s.rule, '段与段之间留白不画，线始终贴着文字行，像稿纸')}
        ${s.rule ? `<div class="set-row"><label>线型</label><div class="seg" id="ruleStyle">${[{ v: 'solid', n: '实线' }, { v: 'dash', n: '虚线' }].map((o) => `<button data-v="${o.v}" aria-pressed="${o.v === (s.ruleStyle || 'solid')}">${o.n}</button>`).join('')}</div></div>
        ${slider('ruleW', '粗细', 1, 3, 1, s.ruleW, (v) => v, 'px')}
        ${slider('ruleOff', '上下偏移', -24, 24, 1, s.ruleOff, ruleOffLabel, '')}
        <div class="panel-tip">0 是贴着行底；往左是往字那边靠，往右是朝下一行走。行距窄时，数值调大就会贴到下一行的字上。</div>
        ${slider('ruleAlpha', '透明度', 5, 60, 1, Math.round(s.ruleAlpha * 100), (v) => v, '%')}
        ${s.ruleStyle === 'dash' ? slider('ruleDash', '虚线段长', 2, 20, 1, s.ruleDash, (v) => v, 'px') + slider('ruleGap', '间隔长度', 2, 20, 1, s.ruleGap, (v) => v, 'px') : ''}` : ''}</div>
      <div class="set-group"><h4>${ic('move-h')} 版心与翻页</h4><div class="set-row"><label>页边距</label><div class="seg" id="margin">${[...MARGIN_NAMES, '自定义'].map((n, i) => `<button data-v="${i}" aria-pressed="${i === s.margin}">${n}</button>`).join('')}</div></div>
        ${s.margin === 3 ? `<div class="m4">${slider('m-t', '上', 0, 120, 2, m4.t, (v) => v, 'px')}${slider('m-b', '下', 0, 120, 2, m4.b, (v) => v, 'px')}${slider('m-l', '左', 0, 200, 2, m4.l, (v) => v, 'px')}${slider('m-r', '右', 0, 200, 2, m4.r, (v) => v, 'px')}</div>` : ''}
        ${seg('mode', [{ v: 'page', n: '左右分页' }, { v: 'scroll', n: '上下滚动' }], R.mode())}
        ${seg('vtext', [{ v: 0, n: '横排' }, { v: 1, n: '竖排' }], s.vtext ? 1 : 0)}
        <div class="panel-tip">竖排是文字从上往下、行从右往左，一屏一列，← 和 ↓ 都是下一页。竖排只用在「左右分页」，切到上下滚动会自动回到横排。</div>
        <div class="set-row"><label>分栏</label><div class="seg" id="cols">${[[1, '单栏'], [2, '双栏']].map(([v, n]) => `<button data-v="${v}" aria-pressed="${((s.twoCol && !s.vtext && s.mode !== 'scroll') ? 2 : 1) === v}">${n}</button>`).join('')}</div></div>
        <div class="panel-tip" id="cols-tip">${R.colsTip()}</div>
        <div class="set-row"><label>首行缩进</label><div class="seg" id="indent">${[[2, '不变'], [0, '减缩进'], [4, '加缩进']].map(([v, n]) => `<button data-v="${v}" aria-pressed="${(s.indent == null ? 2 : s.indent) === v}">${n}</button>`).join('')}</div></div>
        <div class="panel-tip">不变 = 首行空两个字（默认）；减缩进 = 顶格；加缩进 = 空四个字。只动每段第一行，后面各行不跟着变。</div>
        <div class="set-row"><label>翻页</label><div class="seg" id="anim">${[['none', '无'], ['slide', '平移'], ['fade', '淡变'], ['shade', '翻影']].map(([v, n]) => `<button data-v="${v}" aria-pressed="${v === (s.anim || 'slide')}">${n}</button>`).join('')}</div></div>
        <div class="panel-tip">无 = 直接换页；平移 = 整幅左右滑过去（默认）；淡变 = 墨色先淡下去、换过页再亮起来，字不动；翻影 = 一条柔边暗带扫过版心，页在它最浓的那一瞬换掉。三种都只动自己这一层，不重排，几十万字的章也不掉帧。</div>
        ${toggle('glass', '玻璃折射', s.glass && GLASS.ok, GLASS.ok ? '栏边把掠过的一行字弯一下，仅上下滚动时看得到' : '这台浏览器不支持，开了也不会生效')}
        ${toggle('bookCss', '沿用书内排版', s.bookCss !== false, 'EPUB 自带的字体、字号、行距、居中与缩进会盖过这里的设置；关掉就全部按纸页的排版来')}
        ${MOBILE ? '' : toggle('wheel', '鼠标滚轮翻页', s.wheel)}${toggle('tap', '点击两侧翻页', s.tapZone, '中间区域显示/隐藏工具栏')}</div>
      <div class="set-group"><h4>${ic('rotate')} 屏幕方向</h4>
        ${seg('rot', [{ v: 0, n: '0°' }, { v: 90, n: '90°' }, { v: 180, n: '180°' }, { v: 270, n: '270°' }], normRot(s.rot))}
        <div class="panel-tip">整个界面一起转，方便把手机或平板横过来、或者躺着看。转 90 / 270 度时左页边就是屏幕下边，方向键和滚轮会跟着屏幕走。</div></div>
      <div class="set-group"><h4>${ic('headphones')} 朗读</h4>${slider('rate', '语速', 0.5, 2, 0.1, s.ttsRate, (v) => (+v).toFixed(1), '×')}
        <div class="set-row"><label>音色</label><select class="field" id="voice" style="height:32px;font-size:12px"></select></div>
        <div class="set-row"><button class="btn btn--sm" id="tts-now">${ic('play')} 从当前位置朗读</button></div></div>
      <div class="set-group"><h4>${ic('ff')} 自动翻页</h4>${slider('auto', '间隔', 2, 60, 1, s.autoSec, (v) => v, ' 秒')}<div class="set-row"><button class="btn btn--sm" id="auto-now">${ic('play')} 开始自动翻页</button></div></div>
      <div class="set-group"><h4>${ic('timer')} 定时暂停</h4>${seg('sleep', [0, 10, 20, 30, 45, 60].map((m) => ({ v: m, n: m ? m + ' 分钟' : '关闭' })), R.sleepTimer ? -1 : 0)}${R.sleepTimer ? '<div class="panel-tip">定时已开启，到点会自动停下。</div>' : ''}</div>
      <div class="set-group"><h4>更多</h4><div class="set-row" style="flex-wrap:wrap;gap:8px"><button class="btn btn--sm" data-m="fs">${ic('maximize')} 全屏</button><button class="btn btn--sm" data-m="keys">${ic('keyboard')} 快捷键</button><button class="btn btn--sm" data-m="rules">${ic('filter')} 过滤规则</button><button class="btn btn--sm" data-m="detail">${ic('info')} 详情</button><button class="btn btn--sm" data-m="done">${ic('check')} 标为读完</button><button class="btn btn--sm" data-m="reset">${ic('refresh')} 恢复默认排版</button><button class="btn btn--sm btn--danger" data-m="clear">${ic('rotate')} 从头读</button></div>${toggle('ask-restart', '从头读前确认', s.askRestart !== false, '关掉后点「从头读」直接开始，不再弹窗；弹窗里勾过「不再问」也会把它关掉')}</div>
      <div class="set-group"><h4>${ic('copy')} 配置码</h4>
        <div class="set-row" style="gap:8px"><input class="field" id="cfg-code" spellcheck="false" autocomplete="off" autocapitalize="off" value="${codeOf(s)}" aria-label="当前排版配置码" style="flex:1;min-width:0;height:32px;font-family:ui-monospace,Consolas,'Courier New',monospace;font-size:12px;letter-spacing:.06em;text-align:center"><button class="btn btn--sm" id="cfg-copy">${ic('copy')} 复制</button><button class="btn btn--sm" id="cfg-apply">${ic('check')} 覆盖</button></div>
        <div class="panel-tip">这串码记着当前排版，纸色和背景图透明度 / 饱和度也在里面（图本身带不走）。粘到别处点「覆盖」就套用；改任何设置，码会自己变。</div></div>`;
    const upd = () => R.applySettingChange(true);
    const bindSlider = (id, fn) => { const el = $('#' + id); if (!el) return; setRangeFill(el); el.addEventListener('input', () => { setRangeFill(el); $('#' + id + '-v').textContent = (id === 'lh' ? (+el.value).toFixed(2) : id === 'pp' ? (+el.value).toFixed(1) + 'em' : id === 'ls' ? Math.round(el.value * 100) : id === 'rate' ? (+el.value).toFixed(1) + '×' : id === 'ruleAlpha' ? el.value + '%' : id === 'ruleOff' ? ruleOffLabel(el.value) : id === 'textAlpha' ? el.value + '%' : id === 'bgAlpha' || id === 'bgSat' ? el.value + '%' : el.value + (id === 'auto' ? ' 秒' : 'px')); fn(+el.value); }); };
    bindSlider('sz', (v) => { s.size = v; upd(); }); bindSlider('lh', (v) => { s.lh = v; upd(); }); bindSlider('pp', (v) => { s.pp = v; upd(); }); bindSlider('ls', (v) => { s.ls = v; upd(); }); bindSlider('textAlpha', (v) => { s.textAlpha = v; upd(); }); bindSlider('bgAlpha', (v) => { s.bgAlpha = v / 100; applyBgImage(); Store.schedule(); }); bindSlider('bgSat', (v) => { s.bgSat = v; applyBgImage(); Store.schedule(); }); bindSlider('rate', (v) => { s.ttsRate = v; Store.schedule(); if (R.tts.active) R.startTTS(); }); bindSlider('auto', (v) => { s.autoSec = v; Store.schedule(); if (R.autoTimer) R.startAuto(); });
    $('#sz-minus').onclick = () => { s.size = clamp(s.size - 1, 13, 32); R.renderSettings(); upd(); }; $('#sz-plus').onclick = () => { s.size = clamp(s.size + 1, 13, 32); R.renderSettings(); upd(); };
    $$('.sw', body).forEach((b) => b.addEventListener('click', () => { s.theme = b.dataset.th; s.autoTheme = false; applySettings(); Store.schedule(); R.renderSettings(); }));
    const follow = $('#follow-mode'); if (follow) follow.onclick = () => {
      s.autoTheme = true;
      s.theme = SKIN_PAPER[skinNow][document.documentElement.dataset.mode === 'dark' ? 'dark' : 'light'];
      applySettings(); Store.schedule(); R.renderSettings(); R.layout();
    };
    $$('.fchip[data-f]', body).forEach((b) => b.addEventListener('click', () => { s.font = b.dataset.f; R.applySettingChange(true); R.renderSettings(); }));
    $$('[data-fdel]', body).forEach((b) => b.addEventListener('click', (e) => { e.stopPropagation(); deleteCustomFont(b.dataset.fdel); }));
    const fontAdd = $('#font-add', body); if (fontAdd) fontAdd.addEventListener('click', () => $('#font-pick').click());
    const fDiag = $('#font-diag', body); if (fDiag) fDiag.addEventListener('click', () => openFontDiag());
    const bgAdd = $('#bg-add', body); if (bgAdd) bgAdd.addEventListener('click', () => $('#bg-pick').click());
    const thAdd = $('#th-add', body); if (thAdd) thAdd.addEventListener('click', () => openThemeEditor());
    const thImp = $('#th-imp', body); if (thImp) thImp.addEventListener('click', () => { const p = $('#th-pick'); if (p) p.click(); });
    const bgDel = $('#bg-del', body); if (bgDel) bgDel.addEventListener('click', () => { dropBgImage(S.cfg.settings.bgId); S.cfg.settings.bgId = ''; Store.schedule(); R.renderSettings(); Toast.show('背景图已移除'); });
    const fontSys = $('#font-sys', body); if (fontSys) fontSys.addEventListener('click', () => openSystemFonts());
    const codeInp = $('#cfg-code', body);
    const codeCopy = $('#cfg-copy', body);
    if (codeCopy) codeCopy.addEventListener('click', () => {
      const v = (codeInp.value || '').trim();
      if (!v) { Toast.show('框里还没有配置码', { icon: 'info' }); return; }
      // 剪贴板要用户手势，失败时退化成「帮你选中」，Ctrl+C 就行
      const fallback = () => { codeInp.focus(); codeInp.select(); Toast.show('复制失败，已帮你选中，按 Ctrl+C', { icon: 'info' }); };
      if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(v).then(() => Toast.show('配置码已复制')).catch(fallback);
      else fallback();
    });
    const codeApply = $('#cfg-apply', body);
    if (codeApply) codeApply.addEventListener('click', () => R.applyCode(codeInp.value));
    const bindSeg = (id, fn) => $$('#' + id + ' button').forEach((b) => b.addEventListener('click', () => { $$('#' + id + ' button').forEach((x) => x.setAttribute('aria-pressed', 'false')); b.setAttribute('aria-pressed', 'true'); fn(b.dataset.v); }));
    bindSeg('margin', (v) => {
      const nv = +v;
      // 首次切到自定义：以当前实际生效的边距为起点，免得一点就跳一大格
      if (nv === 3 && !s.m4) { const cur = s.margin === 3 ? null : marginLR(s.margin); s.m4 = { ...m4Now(), ...(cur == null ? {} : { l: cur, r: cur }) }; }
      s.margin = nv; upd(); R.renderSettings();
    });
    ['m-t', 'm-b', 'm-l', 'm-r'].forEach((id) => bindSlider(id, (v) => { s.m4 = s.m4 || m4Now(); s.m4[id.slice(2)] = v; upd(); }));
    bindSeg('mode', (v) => {
      const was = R.mode(); s.mode = v;
      R.modeFix = '';      /* 用户自己选了模式，图片书的那次临时覆盖让位 */
      // 竖排只在分页下成立，切到上下滚动就自动回到横排（不然会得到一列读不下去的竖字）
      const notes = [];
      if (v === 'scroll' && s.vtext) { s.vtext = 0; notes.push('竖排只在左右分页下有效，已切回横排'); }
      /* 双栏同理：一屏两页在上下滚动里没有对应物。以前只有排版悄悄回单栏、
         菜单还写着「双栏」，下次切回分页又莫名其妙变成两栏。现在设置一起改掉 */
      if (v === 'scroll' && s.twoCol) { s.twoCol = false; notes.push('上下滚动没有分栏，已切回单栏'); }
      if (notes.length) Toast.show(notes.join('；'));
      applySettings(); Store.schedule();
      // 两种模式的章节结构不同：分页下章末挂「下一章」按钮，滚动下靠预排的下一章接上。
      // 就地重排会留着旧结构（滚动里冒出个按钮 / 分页里没有按钮），所以整章重渲染一次
      if (was !== v && R.isOpen && R.book && R.paras.length) R.loadChapter(R.ci, R.offset, { instant: true });
      R.renderSettings();
    });
    bindSeg('vtext', (v) => {
      s.vtext = +v ? 1 : 0;
      if (s.vtext && s.mode === 'scroll') { s.mode = 'page'; Toast.show('竖排要用左右分页，已切回分页'); }
      upd(); R.renderSettings();
    });
    bindSeg('bgRot', (v) => { s.bgRot = normRot(v); applyBgImage(); Store.schedule(); });
    bindSlider('bgBlur', (v) => { s.bgBlur = v; applyBgImage(); Store.schedule(); });
    bindSeg('indent', (v) => { s.indent = +v; upd(); }); bindSeg('wt', (v) => { s.weight = +v; upd(); }); bindSeg('sleep', (v) => { R.setSleep(+v); R.renderSettings(); });
    // 旋转改的是容器宽高，必须重排：先 applySettings（写 dataset/尺寸），再 layout + jump 回到原处
    bindSeg('rot', (v) => { s.rot = normRot(v); R.applySettingChange(true); R.renderSettings(); });
    const bindToggle = (id, fn) => { const b = $('#' + id); if (!b) return; b.addEventListener('click', () => { b.classList.add('is-init'); const on = b.dataset.on !== 'true'; b.dataset.on = on; fn(on); }); };
    bindSeg('anim', (v) => { s.anim = v; applySettings(); Store.schedule(); }); bindToggle('wt-force', (on) => { s.forceWeight = on; applySettings(); Store.schedule(); }); bindToggle('wheel', (on) => { s.wheel = on; Store.schedule(); }); bindToggle('tap', (on) => { s.tapZone = on; Store.schedule(); });
    bindToggle('glass', (on) => { s.glass = on; applyGlass(); Store.schedule(); });
    bindToggle('twoCol', (on) => { s.twoCol = on; R.applySettingChange(true); });
    bindSeg('cols', (v) => {
      const two = +v === 2;
      if (two && s.vtext) { Toast.show('竖排只有单栏：一屏就是一列', { icon: 'info' }); R.renderSettings(); return; }
      if (two && s.mode === 'scroll') {
        /* 双栏要「一屏两页」，上下滚动里没有这个概念，干脆把分页替用户切好。
           模式一换章节结构也不同（分页章末挂「下一章」按钮、滚动靠预排下一章接上），
           所以整章重渲染一次，而不是只改个开关 */
        s.mode = 'page'; s.twoCol = true; Store.schedule();
        applySettings();
        if (R.isOpen && R.book && R.paras && R.paras.length) R.loadChapter(R.ci, R.offset, { instant: true });
        R.renderSettings();
        Toast.show('双栏要左右分页，已替你切到分页');
        return;
      }
      s.twoCol = two; Store.schedule();
      R.applySettingChange(true); R.renderSettings();
    });
    bindToggle('bookCss', (on) => { s.bookCss = on; applyBookCss(); R.applySettingChange(true); });
    bindToggle('ask-restart', (on) => { s.askRestart = on; Store.schedule(); });
    bindToggle('rule', (on) => { s.rule = on; applyRule(); R.renderSettings(); Store.schedule(); });
    bindSeg('ruleStyle', (v) => { s.ruleStyle = v; applyRule(); R.renderSettings(); Store.schedule(); });
    bindSlider('ruleW', (v) => { s.ruleW = v; applyRule(); Store.schedule(); });
    bindSlider('ruleOff', (v) => { s.ruleOff = v; applyRule(); Store.schedule(); });
    bindSlider('ruleAlpha', (v) => { s.ruleAlpha = v / 100; applyRule(); Store.schedule(); });
    bindSlider('ruleDash', (v) => { s.ruleDash = v; applyRule(); Store.schedule(); });
    bindSlider('ruleGap', (v) => { s.ruleGap = v; applyRule(); Store.schedule(); });
    const voices = ('speechSynthesis' in window) ? speechSynthesis.getVoices() : [];
    const sel = $('#voice'); sel.innerHTML = `<option value="">自动（中文）</option>` + voices.map((v) => `<option value="${esc(v.name)}" ${v.name === s.ttsVoice ? 'selected' : ''}>${esc(v.name.replace(/Microsoft |Google /, ''))} · ${esc(v.lang)}</option>`).join('');
    sel.addEventListener('change', () => { s.ttsVoice = sel.value; Store.schedule(); if (R.tts.active) R.startTTS(); });
    $('#tts-now').onclick = () => { if (R.tts.active) R.stopTTS(); else R.startTTS(); };
    $('#auto-now').onclick = () => { if (R.autoTimer) R.stopAuto(); else R.startAuto(); };
    $$('[data-m]', body).forEach((b) => b.addEventListener('click', () => { const m = b.dataset.m; if (m === 'fs') R.toggleFs(); else if (m === 'keys') R.showKeys(); else if (m === 'rules') { openRules(R.book); } else if (m === 'detail') showDetail(R.book); else if (m === 'done') { R.markFinished(); Store.schedule(); R.updateUI(); Toast.show('已标为读完'); } else if (m === 'reset') { R.confirmResetLayout(); } else if (m === 'clear') { confirmRestart(R.book, 'all', () => { delete S.cfg.books[R.book.id]; R.loadChapter(0, 0); Toast.show('已从头开始'); }, $('#reader').dataset.theme); } }));
  },
  applySettingChange(relayout) {
    applySettings(); Store.schedule();
    if (!relayout || !this.paras.length) return;
    const anchor = this.offset; this.layout(); this.jump(anchor, { instant: true });
  },
  /* 覆盖配置码：只认码里有的字段，解不出来就一句错，绝不半套生效 */
  applyCode(txt) {
    const R = this; const r = readCode(txt);
    if (r.err) { Toast.show(r.err, { icon: 'info' }); return false; }
    const s = S.cfg.settings;
    const patch = { ...r.patch };
    // 码里的纸色可能不属于当前皮肤（比如导出了「松烟」但现在是纯白皮肤），
    // 硬套会得到一套没有定义的配色，所以回落到这个皮肤的默认色并说一声
    const skin = SKINS.some((x) => x.v === S.cfg.shelf.skin) ? S.cfg.shelf.skin : 'paper';
    const allowed = THEMES.filter((t) => !t.skin || t.skin === skin).map((t) => t.id);
    let note = '';
    if (!allowed.includes(patch.theme)) {
      patch.theme = SKIN_PAPER[skin][document.documentElement.dataset.mode === 'dark' ? 'dark' : 'light'];
      note = '，纸色不属于当前皮肤，已换成本皮肤的默认色';
    }
    Object.assign(s, patch);
    if (r.m4) s.m4 = { ...r.m4 };
    s.autoTheme = false;                       // 码里带了纸色，就别再被界面明暗改掉
    const anchor = R.offset;
    applySettings(); applyBgImage(); Store.schedule();
    if (R.paras.length) { R.layout(); R.jump(anchor, { instant: true }); }
    if (R.panel === 'right') R.renderSettings();
    Toast.show('已套用配置码' + note);
    return true;
  },
  /* 恢复默认排版：settings 整体换回默认，背景图连文件一起清掉。
     书架的皮肤、阅读进度、书签都不动 */
  confirmResetLayout() {
    const R = this;
    Modal.show({
      title: '恢复默认排版', small: true, rd: $('#reader').dataset.theme,
      body: '<p class="hint" style="line-height:1.7">字体、字号、行距、段距、字距、文字透明度、行线、页边距、双栏、翻页模式、纸色、背景图、朗读与自动翻页参数都会回到默认。<br>阅读进度和书签不受影响。</p>',
      foot: `<button class="btn btn--ghost" data-act="reset-cancel">取消</button><button class="btn btn--accent" data-act="reset-ok">恢复默认</button>`,
    });
    const cancel = $('[data-act="reset-cancel"]', $('#modal-foot')); if (cancel) cancel.onclick = () => Modal.close();
    const ok = $('[data-act="reset-ok"]', $('#modal-foot')); if (ok) ok.onclick = () => { Modal.close(); R.resetLayout(); };
  },
  resetLayout() {
    const R = this;
    dropBgImage(S.cfg.settings.bgId);
    S.cfg.settings = { ...DEFAULTS.settings };
    // 皮肤是书架那一层的设置，不跟着回 paper，只把纸色换回这个皮肤自己的默认色
    const skin = SKIN_PAPER[S.cfg.shelf.skin] ? S.cfg.shelf.skin : 'paper';
    S.cfg.settings.theme = SKIN_PAPER[skin][document.documentElement.dataset.mode === 'dark' ? 'dark' : 'light'];
    const anchor = R.offset;
    applySettings(); Store.schedule();
    if (R.autoTimer) R.startAuto();
    if (R.paras.length) { R.layout(); R.jump(anchor, { instant: true }); }
    if (R.panel === 'right') R.renderSettings();
    Toast.show('已恢复默认排版');
  },
  moreMenu() {
    const R = this; const s = S.cfg.settings; const rd = $('#reader').dataset.theme;
    showMenu($('#r-more'), [
      { heading: '朗读与自动' },
      { label: R.tts.active ? '停止朗读' : '开始朗读', icon: 'headphones', key: 'R', onClick: () => (R.tts.active ? R.stopTTS() : R.startTTS()) },
      { label: R.autoTimer ? '停止自动翻页' : `自动翻页（每 ${s.autoSec} 秒）`, icon: 'ff', key: 'A', onClick: () => (R.autoTimer ? R.stopAuto() : R.startAuto()) },
      { label: R.sleepTimer ? '取消定时暂停' : '定时暂停…', icon: 'timer', onClick: () => { if (R.sleepTimer) { R.setSleep(0); return; } showMenu($('#r-more'), [{ heading: '多久之后暂停' }, ...[10, 20, 30, 45, 60].map((m) => ({ label: m + ' 分钟', onClick: () => R.setSleep(m) }))], { rd }); } },
      '-',
      { label: document.fullscreenElement ? '退出全屏' : '全屏', icon: 'maximize', key: 'F', onClick: () => R.toggleFs() },
      { label: '快捷键说明', icon: 'keyboard', key: '?', onClick: () => R.showKeys() },
      { label: '全文搜索', icon: 'search', key: 'Ctrl F', onClick: () => R.openSearch() },
      { label: '分章规则…', icon: 'toc', onClick: () => openTocRule(R.book) },
      { label: '阅读统计', icon: 'chart', onClick: () => showStats() },
      { label: '书籍详情', icon: 'info', onClick: () => showDetail(R.book) },
      '-',
      { label: '标记为读完', icon: 'check', onClick: () => { R.markFinished(); Store.schedule(); R.updateUI(); Toast.show('已标为读完'); } },
      { label: '从头重读', icon: 'rotate', onClick: () => confirmRestart(R.book, 'all', () => { delete S.cfg.books[R.book.id]; R.loadChapter(0, 0); }, rd) },
      { label: '返回书架', icon: 'arrow-left', key: 'Esc', onClick: () => R.close() },
    ], { rd });
  },
  toggleFs() { if (document.fullscreenElement) document.exitFullscreen().catch(() => {}); else document.documentElement.requestFullscreen().catch(() => Toast.show('浏览器拒绝了全屏请求', { icon: 'info' })); },
  showKeys() {
    const rows = [['← / PageUp', '上一页'], ['→ / PageDown / 空格', '下一页'], ['↑ / ↓', '上一页 / 下一页（滚动模式下逐屏）'], ['T', '目录'], ['Ctrl+F', '全文搜索（回车看下一处）'], ['B', '添加 / 移除书签'], ['M', '书签与书摘'], ['S', '排版设置'], ['R', '朗读开关'], ['A', '自动翻页'], ['F', '全屏'], ['+ / −', '放大 / 缩小字号'], ['Esc', '关闭面板；再按返回书架']];
    Modal.show({ title: '快捷键', small: true, rd: $('#reader').dataset.theme, body: `<div class="keys">${rows.map((r) => `<span>${r[0].split(' / ').map((k) => `<span class="kbd">${esc(k)}</span>`).join(' ')}</span><div>${esc(r[1])}</div>`).join('')}</div>`, foot: `<button class="btn" data-act="close">知道了</button>` });
    $$('[data-act="close"]', $('#modal-foot')).forEach((b) => (b.onclick = () => Modal.close()));
  },

  /* ---------- 事件绑定 ---------- */
  /* 阅读器的所有监听集中挂在这里，HTML 里没有一个 onclick——
     排查「点了没反应 / 点了两次」先来这一块，别去模板里找 */
  bind() {
    const R = this; const rd = $('#reader'); const vp = $('#r-viewport'); const flow = $('#r-flow');
    $('#r-back').addEventListener('click', () => R.close());
    $('#r-edge-l').addEventListener('click', () => (R.vtext() ? R.next() : R.prev())); $('#r-edge-r').addEventListener('click', () => (R.vtext() ? R.prev() : R.next()));
    $('#r-prevch').addEventListener('click', () => { R.ci > 0 ? R.loadChapter(R.ci - 1, 0) : Toast.show('已经是第一章了'); });
    $('#r-nextch').addEventListener('click', () => { R.ci < R.data().chapters.length - 1 ? R.loadChapter(R.ci + 1, 0) : Toast.show('已经是最后一章了'); });
    $('#r-range').addEventListener('input', (e) => { setRangeFill(e.target); const p = +e.target.value; R.stopTTS();
      if (R.mode() === 'scroll') {
        const L = Math.max(1, R.bodyLen || 1); const us = R.unitStart || 0;
        const ue = R.unitEnd == null ? L : R.unitEnd; const target = p / 1000 * L;
        if (target >= us && target < ue) {
          /* 滑块是整章尺度，单元内按字符占比折算成像素，落点再用 offsetAtTop 校正 */
          const max = Math.max(0, vp.scrollHeight - vp.clientHeight);
          const frac = (target - us) / Math.max(1, ue - us);
          vp.scrollTo({ top: frac * max, behavior: 'instant' });
          R.offset = R.offsetAtTop(); R.updateUI(); R.savePos();
        } else R.loadChapter(R.ci, Math.round(target));
      }
      else {
        /* 页号 → 字符偏移 → jump：与 pageIndex 同一口径，拖到哪页就是哪页，
           跨单元由 jump 的守卫接手重装。这样滑块、页号、正文三者永远不会互相打架 */
        const all = Math.max(1, R.pagesAll || R.pages);
        R.stopTTS();
        R.jump(Math.round(p / Math.max(1, all - 1) * R.bodyLen));
        R.afterTurn();
      } });
    $('#r-search').addEventListener('click', () => R.openSearch());
    $('#r-toc').addEventListener('click', () => R.openPanel('left', 'toc'));
    $('#r-marks').addEventListener('click', () => R.openPanel('left', 'marks'));
    $('#r-settings').addEventListener('click', () => R.openPanel('right'));
    $('#r-bm').addEventListener('click', () => R.toggleBookmark());
    $('#r-fav').addEventListener('click', () => { const c = bookCfg(R.book.id); c.favorite = !c.favorite; Store.schedule(); R.updateFav(); Toast.show(c.favorite ? '已收藏' : '已取消收藏'); });
    $('#r-fs').addEventListener('click', () => R.toggleFs());
    $('#r-tts').addEventListener('click', () => (R.tts.active ? R.stopTTS() : R.startTTS()));
    $('#r-auto').addEventListener('click', () => (R.autoTimer ? R.stopAuto() : R.startAuto()));
    $('#r-more').addEventListener('click', () => R.moreMenu());
    $('#r-left-close').addEventListener('click', () => R.closePanels()); $('#r-right-close').addEventListener('click', () => R.closePanels());
    $('#curtain-btn').addEventListener('click', () => { $('#r-curtain').classList.remove('is-on'); });
    $('#r-curtain').addEventListener('click', (e) => { if (e.target.id === 'r-curtain') $('#r-curtain').classList.remove('is-on'); });
    document.addEventListener('fullscreenchange', () => R.updateUI());
    R.leftTabs = initTabs($('#r-left-tabs'), (v) => { R.leftTab = v; R.renderLeft(); });
    R.leftTabs.set('toc', false, false);
    // 插图放大层
    {
      const box = $('#r-imgzoom'); const big = $('#iz-img');
      $('#iz-close').addEventListener('click', () => R.closeZoom());
      $('#iz-fit').addEventListener('click', () => R.zoomFit());
      $('#iz-in').addEventListener('click', () => R.zoomStep(1.25));
      $('#iz-out').addEventListener('click', () => R.zoomStep(0.8));
      $('#iz-more').addEventListener('click', () => imgMenu(big, $('#iz-more')));
      box.addEventListener('click', (e) => { if (e.target === box) R.closeZoom(); });
      big.addEventListener('click', () => {
        const z = R.zoom; if (!z) return;
        if (z.dragged) { z.dragged = false; return; }   // 拖完松手也会派发 click，不能当点击
        R.zoomFit();
      });
      box.addEventListener('wheel', (e) => {
        if (!R.zoom) return; e.preventDefault();
        R.zoomStep(e.deltaY < 0 ? 1.12 : 1 / 1.12);
      }, { passive: false });
      box.addEventListener('pointerdown', (e) => {
        const z = R.zoom; if (!z) return;
        z.drag = { x: e.clientX, y: e.clientY, ox: z.x, oy: z.y };
        z.dragged = false;
      });
      box.addEventListener('pointermove', (e) => {
        const z = R.zoom; const d = z && z.drag; if (!d) return;
        if (!z.dragged && Math.abs(e.clientX - d.x) + Math.abs(e.clientY - d.y) > 4) { z.dragged = true; box.classList.add('is-drag'); }
        if (!z.dragged) return;
        z.x = d.ox + (e.clientX - d.x); z.y = d.oy + (e.clientY - d.y);
        R.zoomApply();
      });
      const upDrag = () => { const z = R.zoom; if (z && z.drag) { z.drag = null; box.classList.remove('is-drag'); } };
      box.addEventListener('pointerup', upDrag); box.addEventListener('pointercancel', upDrag);
    }

    // 目录点击跳转（面板内容会被重绘，所以用委托挂在容器上）
    $('#r-left-body').addEventListener('click', (e) => {
      /* 卷行首的三角只管收/展，不跳转；点卷名本身仍跳到那一卷的第一章 */
      const fz = e.target.closest('#toc-list [data-fold]');
      if (fz) {
        const k = Number(fz.dataset.fold);
        if (Number.isFinite(k)) {
          const st = R.tocFold || (R.tocFold = new Set());
          if (st.has(k)) st.delete(k); else st.add(k);
          const c = S.cfg.books[R.book.id]; if (c) { c.tocFold = [...st]; Store.schedule(); }
          R.renderToc();
        }
        return;
      }
      const li = e.target.closest('#toc-list li[data-ci]'); if (!li) return;
      const ci = Number(li.dataset.ci); if (!Number.isFinite(ci)) return;
      /* 目录项带了 #id 就先落锚点：一章里挂着「第1节/第2节」的书，只跳章首等于没跳 */
      const anc = li.dataset.anchor;
      if (anc) R.goAnchor(anc); else R.jumpChapter(ci);
      if (MOBILE) R.closePanels();
    });

    /* 触摸屏长按图片：系统的长按菜单（存储图像/分享）已被 contextmenu 挡掉，
       而「点图=放大」又抢不到长按，所以自己计时 450ms；手指一滑即取消。 */
    {
      let t0 = null, ax = 0, ay = 0;
      const stop = () => { clearTimeout(t0); t0 = null; };
      vp.addEventListener('pointerdown', (e) => {
        const im = e.target.closest && e.target.closest('.rd-flow img'); if (!im) return;
        stop(); ax = e.clientX; ay = e.clientY;
        t0 = setTimeout(() => {
          t0 = null; IMGTAP.t = Date.now(); R.drag = null;         // 清掉拖拽态，松手就不会再开浮层
          if (navigator.vibrate) { try { navigator.vibrate(10); } catch (err) { /* ignore */ } }
          imgMenu(im, { getBoundingClientRect: () => ({ left: ax, right: ax, top: ay, bottom: ay, width: 0, height: 0 }) });
        }, 450);
      }, { capture: true });
      vp.addEventListener('pointermove', (e) => { if (t0 && Math.abs(e.clientX - ax) + Math.abs(e.clientY - ay) > 10) stop(); }, { capture: true });
      vp.addEventListener('pointerup', stop, { capture: true });
      vp.addEventListener('pointercancel', stop, { capture: true });
    }

    // 指针：拖拽翻页 + 点击区域
    vp.addEventListener('pointerdown', (e) => {
      R.lastAct = Date.now();
      if (e.button !== 0 || e.target.closest('button')) return;
      const sel = getSelection(); const inFlow = sel && !sel.isCollapsed && sel.rangeCount && vp.contains(sel.getRangeAt(0).commonAncestorContainer);
      const draggable = e.pointerType !== 'mouse' || e.target === vp;
      R.drag = { x: e.clientX, y: e.clientY, t: Date.now(), moved: false, hadSel: !!inFlow, draggable, id: e.pointerType, note: (e.target.closest && e.target.closest('a[data-note]')) || null,
        anchor: (e.target.closest && e.target.closest('a[data-anchor]')) || null,
        ext: (e.target.closest && e.target.closest('a[data-ext]')) || null,
        img: (e.target.closest && e.target.closest('.rd-flow img')) || null };
      try { vp.setPointerCapture(e.pointerId); } catch (err) { /* ignore */ }
    });
    vp.addEventListener('pointermove', (e) => {
      const d = R.drag; if (!d) return;
      // 旋转后屏幕上的横拖可能是局部竖拖，方向先换算：d.ax/ay 存屏幕原始位移，dx/dy 是局部位移
      const [dx, dy] = R.rotVec(e.clientX - d.x, e.clientY - d.y);
      // 换算成「朝下一页拖了多少」：横排往左拖是前进，竖排（列从右往左排）往右拖是前进
      const adv = R.vtext() ? dx : -dx;
      /* 滚动模式下左键不接管：桌面上下拉交给中键锚点，左键专职划词 */
      if (R.mode() !== 'page' || !d.draggable) return;
      if (!d.moved && Math.abs(dx) > 8 && Math.abs(dx) > Math.abs(dy) * 1.2) { d.moved = true; flow.classList.add('no-anim'); getSelection().removeAllRanges(); R.hideSel(); }
      if (d.moved) { const lim = R.step * 0.6; const off = (R.page === 0 && adv < 0) || (R.page >= R.pages - 1 && adv > 0) ? adv * 0.25 : adv; R.setTx(R.txFor(clamp(off, -lim, lim))); }
    });
    const endDrag = (e) => {
      const d = R.drag; if (!d) return; R.drag = null;
      if (d.moved) { flow.classList.remove('no-anim'); const ldx = R.rotVec(e.clientX - d.x, e.clientY - d.y)[0]; const adv = R.vtext() ? ldx : -ldx; const v = adv / Math.max(1, Date.now() - d.t);
        if (adv > R.step * 0.12 || v > 0.5) R.next(); else if (adv < -R.step * 0.12 || v < -0.5) R.prev(); else R.applyPage(); return; }
      if (e.type !== 'pointerup') return;
      if (d.img) { R.zoomImg(d.img); return; }
      if (d.note) { R.showNote(d.note.getAttribute('data-note')); return; }
      if (d.anchor) { R.goAnchor(d.anchor.getAttribute('data-anchor')); return; }
      if (d.ext) { R.openExt(d.ext.getAttribute('data-ext')); return; }
      { const hl = R.hitHl(e.clientX, e.clientY); if (hl) { R.openHlCard(hl); return; } }
      if ($('#r-note')) R.hideNote();
      /* 刚划完词松手：选区和浮条都留着。以前这里直接 removeAllRanges()，
         浮条是 selectionchange 之后 220ms 才算出来的，松手先清掉等于「菜单一松手就没了」 */
      const sel2 = getSelection();
      const hasSel = !!(sel2 && !sel2.isCollapsed && sel2.rangeCount && vp.contains(sel2.getRangeAt(0).commonAncestorContainer));
      if (hasSel) return;
      if ($('.sel-pop', rd)) { R.hideSel(); return; }
      if (d.hadSel) { getSelection().removeAllRanges(); return; }
      if (!S.cfg.settings.tapZone) { R.setChrome(!R.chromeOff); return; }
      // 点击区按「局部左右」判定：旋转 90 度后屏幕左边是版的底边，不能拿 clientX 直接比
      // 竖排是往左推进的，所以左边是下一页、右边是上一页
      const pt = R.toLocal(e.clientX, e.clientY); const f = R.frame(); const fx = pt.x / f.w;
      const v = R.vtext();
      if (v ? fx > 0.7 : fx < 0.3) R.prev(); else if (v ? fx < 0.3 : fx > 0.7) R.next(); else R.setChrome(!R.chromeOff);
    };
    vp.addEventListener('pointerup', endDrag); vp.addEventListener('pointercancel', endDrag);
    vp.addEventListener('wheel', (e) => {
      if (R.mode() !== 'page' || !S.cfg.settings.wheel || e.ctrlKey) return;
      e.preventDefault(); const now = Date.now();
      if (now - R.lastTurn < 450) { R.wheelAcc = 0; return; }
      // 滚轮不做旋转换算：用户的直觉永远是「往下滚 = 往下读」，屏幕方向变了这条也不变
      R.wheelAcc += (Math.abs(e.deltaY) >= Math.abs(e.deltaX) ? e.deltaY : -e.deltaX) * (e.deltaMode === 1 ? 24 : 1);
      if (Math.abs(R.wheelAcc) >= 60) { R.wheelAcc > 0 ? R.next() : R.prev(); R.wheelAcc = 0; }
    }, { passive: false });
    let scrollT = 0;
    vp.addEventListener('scroll', () => {
      R.lastAct = Date.now();
      if (R.mode() !== 'scroll' || !R.paras.length) return;
      /* 翻章后的短钉：惯性还没散，位置先别动，不然人会落在新章中间 */
      if (R.pin && Date.now() < R.pin.until) {
        if (R.pin.dir > 0) { if (vp.scrollTop > 0) vp.scrollTop = 0; }
        else { const mx = vp.scrollHeight - vp.clientHeight; if (vp.scrollTop < mx - 1) vp.scrollTop = mx; }
        return;
      }
      clearTimeout(scrollT);
      scrollT = setTimeout(() => {
        if (!R.isOpen) return;
        const max = vp.scrollHeight - vp.clientHeight;
        R.page = max > 0 ? clamp(Math.round(vp.scrollTop / max * (Math.max(1, R.pages) - 1)), 0, Math.max(0, R.pages - 1)) : 0;
        R.offset = R.offsetAtTop(); R.updateUI(); R.savePos();
        const eg = R.edgeAt();
        if (!eg) R.pullReset();               /* 离开边界，攒的拉力作废、提示收掉 */
        else { R.pull = 0; R.pullHint(0); }   /* 刚到边界：先给静态提示 */
      }, 120);
    });
    /* 提示条上那个箭头：鼠标用户点它比猜"怎么滚"直接 */
    const pullGo = $('#rd-pull-go');
    if (pullGo) pullGo.addEventListener('click', (e) => {
      e.stopPropagation(); e.preventDefault();
      const d = +(pullGo.dataset.dir || 1); R.pull = 0; R.pullHide(); R.stepChapter(d);
    });
    /* 到底/到顶之后还想接着读：滚轮和手指都要能表达「再多拉一点」 */
    vp.addEventListener('wheel', (e) => {
      if (R.mode() !== 'scroll' || e.ctrlKey) return;
      const d = (Math.abs(e.deltaY) >= Math.abs(e.deltaX) ? e.deltaY : -e.deltaX) * (e.deltaMode === 1 ? 24 : 1);
      R.pullBy(d);
    }, { passive: true });
    let touchY = null;
    vp.addEventListener('touchstart', (e) => {

      touchY = e.touches.length === 1 ? e.touches[0].clientY : null;
      if (touchY != null) R.pull = 0;
    }, { passive: true });
    vp.addEventListener('touchmove', (e) => {
      if (R.mode() !== 'scroll' || touchY == null || e.touches.length !== 1) return;
      const sel = getSelection();
      if (sel && !sel.isCollapsed && String(sel).trim()) { touchY = null; R.pullReset(); return; }   /* 在划选，别当翻章 */
      const y = e.touches[0].clientY; const d = touchY - y;
      touchY = y;
      R.pullBy(d);
    }, { passive: true });
    const touchEnd = () => { touchY = null; R.pull = 0; R.pullHint(0); };
    vp.addEventListener('touchend', touchEnd, { passive: true });
    vp.addEventListener('touchcancel', touchEnd, { passive: true });
    vp.addEventListener('scroll', queueEdges, { passive: true });
    // 划选
    document.addEventListener('selectionchange', () => { if (!R.isOpen || R.panel) return; clearTimeout(R.selTimer); R.selTimer = setTimeout(() => { if (R.drag && R.drag.moved) return; const sel = getSelection(); if (!sel || sel.isCollapsed || !sel.rangeCount || !vp.contains(sel.getRangeAt(0).commonAncestorContainer)) { R.hideSel(); return; } R.showSel(); }, 220); });
    // 键盘
    window.addEventListener('keydown', (e) => {
      if (!R.isOpen || !$('#modal').hidden) return;
      R.lastAct = Date.now();
      if ((e.ctrlKey || e.metaKey) && !e.altKey && (e.key === 'f' || e.key === 'F')) { e.preventDefault(); R.openSearch(); return; }
      const tag = document.activeElement && document.activeElement.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || document.activeElement?.isContentEditable) { if (e.key === 'Escape') document.activeElement.blur(); return; }
      const k = e.key; const s = S.cfg.settings;
      // 方向键先换算到局部方向：屏幕往下按，在旋转 90 度时就该往版的右边走
      const dir = { ArrowRight: [1, 0], ArrowLeft: [-1, 0], ArrowDown: [0, 1], ArrowUp: [0, -1] }[k];
      if (dir) {
        e.preventDefault();
        const [lx, ly] = R.rotVec(dir[0], dir[1]);
        // 竖排的阅读顺序是「往下，再往左」，所以 ← 和 ↓ 都是下一页
        const fwd = R.vtext() ? (ly - lx) : (lx + ly);
        if (R.mode() === 'scroll' && ly) {
          /* 到边了还按同一个方向：这是明确的"接着读"，直接翻，不用像滚轮那样攒距离 */
          const eg = R.edgeAt();
          if (ly > 0 && (eg === 'bottom' || eg === 'both')) R.stepChapter(1);
          else if (ly < 0 && (eg === 'top' || eg === 'both')) R.stepChapter(-1);
          else vp.scrollBy({ top: ly * 60, behavior: 'smooth' });
        }
        else if (fwd > 0) R.next(); else R.prev();
      }
      else if (k === 'PageDown' || k === ' ') { e.preventDefault(); R.next(); }
      else if (k === 'PageUp') { e.preventDefault(); R.prev(); }
      else if (k === 'Escape') {
        /* 浮条、注脚这类「临时冒出来的东西」都该先收掉，Esc 的最后一步才是退出阅读 */
        const selPop = $('.sel-pop', $('#reader'));
        if (selPop) { R.hideSel(); return; }
        if (R.closeZoom()) return; if (R.closeHlCard()) return; if (openMenuState) closeMenu(); else if ($('#r-curtain').classList.contains('is-on')) $('#r-curtain').classList.remove('is-on'); else if (R.panel) R.closePanels(); else if (R.chromeOff) R.setChrome(false); else R.close(); }
      else if (k === 'Home' && e.ctrlKey) { R.jumpChapter(0); }
      else if (k === '+' || k === '=') { s.size = clamp(s.size + 1, 13, 32); R.applySettingChange(true); if (R.panel === 'right') R.renderSettings(); }
      else if (k === '-' || k === '_') { s.size = clamp(s.size - 1, 13, 32); R.applySettingChange(true); if (R.panel === 'right') R.renderSettings(); }
      else if (k === 't' || k === 'T') R.openPanel('left', 'toc');
      else if (k === '/') { e.preventDefault(); R.openSearch(); }
      else if (k === 'b' || k === 'B') R.toggleBookmark();
      else if (k === 'm' || k === 'M') R.openPanel('left', 'marks');
      else if (k === 's' || k === 'S') R.openPanel('right');
      else if (k === 'r' || k === 'R') (R.tts.active ? R.stopTTS() : R.startTTS());
      else if (k === 'a' || k === 'A') (R.autoTimer ? R.stopAuto() : R.startAuto());
      else if (k === 'f' || k === 'F') R.toggleFs();
      else if (k === '?') R.showKeys();
    });
    // 窗口尺寸
    let rzT = 0; const ro = new ResizeObserver(() => { if (!R.isOpen || R.drag) return; clearTimeout(rzT); rzT = setTimeout(() => { applySettings(); R.resize(); }, 120); });
    ro.observe(vp);
    document.addEventListener('visibilitychange', () => { if (document.hidden) { R.savePos(); Store.flush(); } });
    window.addEventListener('beforeunload', () => { R.savePos(); Store.flush(); });
    if ('speechSynthesis' in window) speechSynthesis.addEventListener?.('voiceschanged', () => { if (R.panel === 'right') R.renderSettings(); });
  },
};

