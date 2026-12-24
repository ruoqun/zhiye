/* ===================== 全文检索 Worker =====================
   检索是纯字符串活（比 indexOf、切上下文），不需要 DOM，所以能整段搬出主线程。
   实测 347 万字的书在一次检索里会压出 136ms 的长任务，足够让翻页动画卡一下。

   为什么「解析」没搬进来：EPUB 解析整条链都站在 DOMParser 上，Worker 里没有这个 API。
   要搬就得把 sanitize / 分块 / 标题切分全部改用纯字符串解析重写，那是几千行的第二次实现，
   而实测解析期间主线程的长任务峰值只有 102ms（6 秒里绝大部分在等 DecompressionStream 解压，
   那本来就是浏览器自己的线程）。所以解析留主线程，检索搬走。

   单文件交付 -> Worker 只能从 Blob 造。file:// 下 new Worker(blob:) 在 Chromium 里可用，
   但别的引擎不一定，所以第一次用之前先 try 一次，失败就永久降级回主线程分片实现。 */
const SrWorker = {
  w: null, url: null, bookId: null, seq: 0, dead: false, loading: null, pending: null, timeout: 20000,
  /* Worker 里跑的源码。协议只有两条：load（整本一次塞进来）与 search。
     曾经还有 begin/text/end 一套分块装载协议，后来实测不如一次性发（对比写在 load 里），
     发送方早已全删，只剩 Worker 侧这几条分支空转，注释还在说「切成 512k 一批能喘口气」，
     跟 load 里的结论正好相反。既然没人发，就一并删掉，别留两套互相矛盾的说明。 */
  code() {
    return [
      'let books = {};',
      'self.onmessage = (e) => {',
      '  const m = e.data || {};',
      '  if (m.t === "load") { books[m.id] = { text: m.text, chs: m.chs };',
      '    self.postMessage({ t: "loaded", id: m.id, n: m.seq }); return; }',
      '  if (m.t === "search") {',
      '    const b = books[m.id];',
      '    if (!b) { self.postMessage({ t: "error", n: m.seq, msg: "no book" }); return; }',
      '    const q = m.q, lq = q.toLowerCase(), MAX = m.maxHits | 0, PER = m.perCh | 0, hits = [];',
      '    const total = b.chs.length;',
      '    for (let i = 0; i < total; i++) {',
      '      const ch = b.chs[i]; const text = b.text.slice(ch.start, ch.end); const lt = text.toLowerCase();',
      '      let idx = lt.indexOf(lq), n = 0;',
      '      while (idx >= 0 && n < PER && hits.length < MAX) {',
      '        hits.push({ ci: i, off: idx, ctx: text.slice(Math.max(0, idx - 30), idx + q.length + 30) });',
      '        n++; idx = lt.indexOf(lq, idx + q.length);',
      '      }',
      '      if (hits.length >= MAX) break;',
      '      if (i % 12 === 11) self.postMessage({ t: "progress", n: m.seq, pct: Math.round((i + 1) / total * 100), hits: hits.length });',
      '    }',
      '    self.postMessage({ t: "done", n: m.seq, hits: hits, truncated: hits.length >= MAX });',
      '    return;',
      '  }',
      '};',
    ].join('\n');
  },
  /* 能不能用：真造一个试，失败就记下来，后面不再试 */
  ok() {
    if (this.dead) return false;
    if (this.w) return true;
    if (typeof Worker !== 'function' || typeof Blob !== 'function' || typeof URL === 'undefined' || !URL.createObjectURL) { this.dead = true; return false; }
    try {
      this.url = URL.createObjectURL(new Blob([this.code()], { type: 'text/javascript' }));
      this.w = new Worker(this.url);
      this.w.onerror = (ev) => {
        this.dead = true;
        /* Worker 崩了就没人回话了：正在等的检索必须当场判失败，
           否则检索面板永远停在「正在查找…」（load 有 15 秒超时，search 以前一条都没有） */
        this.failPending(new Error('worker 崩了' + (ev && ev.message ? '：' + ev.message : '')));
        try { this.w.terminate(); } catch (e) { /* ignore */ }
        this.w = null;
      };
      return true;
    } catch (e) { this.dead = true; return false; }
  },
  /* 把书交给它。同一本只传一次；换书时覆盖上一本，别让两本几 MB 的文本一起占着内存。
     整本一次发：结构化克隆按次结算，分块反而切出更多长任务（下面 load 里有实测对比） */
  /* 正在等的那次检索的「判失败」出口。Worker 崩掉、被 terminate 时由 onerror 调它 */
  failPending(err) {
    const p = this.pending; this.pending = null;
    if (p) { try { p(err); } catch (e) { /* 已经有结论了，重复判失败无事发生 */ } }
  },
  load(bookId, text, chapters) {
    if (!this.ok()) return Promise.reject(new Error('no worker'));
    if (this.bookId === bookId) return Promise.resolve();
    if (this.loading && this.loading.id === bookId) return this.loading.p;   /* 已经在传了，别再传一遍 */
    const seq = (this.seq += 1);
    const p = (async () => {
      const w = this.w;
      const done = new Promise((resolve, reject) => {
        const timer = setTimeout(() => { w.removeEventListener('message', on); reject(new Error('load timeout')); }, 15000);
        const on = (ev) => {
          const m = ev.data || {};
          if (m.t === 'loaded' && m.id === bookId) { clearTimeout(timer); w.removeEventListener('message', on); resolve(); }
        };
        w.addEventListener('message', on);
      });
      /* 一次性发，不分块。试过分块（每块 512k 字符 + 让出一帧），结果是反而更差：
         结构化克隆的成本按块结算，7 块变出 5 个 50~120ms 的长任务，而一次性只有一次 ~120ms。
         传 UTF-8 字节再 transfer 也试过：编码本身 160ms，比直接克隆还贵。
         反正它在开书后 1.2 秒的空闲里做，用户看不到这一下 */
      w.postMessage({ t: 'load', id: bookId, text, chs: chapters.map((c) => ({ start: c.start, end: c.end })), seq });
      await done;
      this.bookId = bookId;
    })();
    this.loading = { id: bookId, p };
    p.then(() => { if (this.loading && this.loading.p === p) this.loading = null; },
      () => { if (this.loading && this.loading.p === p) this.loading = null; });
    return p;
  },
  search(bookId, q, opts, onProgress) {
    const { maxHits, perCh } = opts;
    const seq = (this.seq += 1);
    const w = this.w;
    if (!w) return Promise.reject(new Error('no worker'));
    return new Promise((resolve, reject) => {
      /* 20 秒没收到任何回话就当这次检索废了：Worker 被杀、卡在巨大的字符串里、
         或者消息根本没落地，都走这条 —— 面板会退回主线程那条路继续找，不是一直转圈 */
      let timer = 0, done = false;
      const off = () => {
        done = true; clearTimeout(timer);
        try { w.removeEventListener('message', on); } catch (e) { /* 已经没了 */ }
        if (SrWorker.pending === fail) SrWorker.pending = null;
      };
      const fail = (err) => { if (done) return; off(); reject(err); };
      const bump = () => { clearTimeout(timer); timer = setTimeout(() => fail(new Error('search timeout')), SrWorker.timeout || 20000); };
      const on = (ev) => {
        const m = ev.data || {};
        if (m.n !== seq) return;                    /* 已经换关键词了，旧结果丢掉 */
        if (m.t === 'progress') { bump(); onProgress && onProgress(m.pct, m.hits); return; }
        if (m.t === 'done') { if (done) return; off(); resolve({ hits: m.hits || [], truncated: !!m.truncated, seq }); return; }
        if (m.t === 'error') fail(new Error(m.msg || 'worker error'));
      };
      SrWorker.pending = fail;
      w.addEventListener('message', on);
      bump();
      try { w.postMessage({ t: 'search', id: bookId, q, maxHits, perCh, seq }); }
      catch (e) { fail(e); }
    });
  },
  get seqNow() { return this.seq; },
};

/* 弹窗的焦点账：aria-modal="true" 只是告诉朗读软件「后面那些别管」，
   真正要人来做的是三件事——开的时候把焦点搬进来、Tab 别跑出去、关的时候送回原处。
   以前一件都没做：键盘用户按开设置，焦点还在书架那颗按钮上，Tab 走出去能摸到背景里的书卡。
   prevFocus 只在「从关到开」那一次记，弹窗换内容（设置→更新日志）不重记，否则会记成弹窗内的元素。 */
const Modal = {
  el: null, timer: 0, onClose: null, prevFocus: null, trapped: false,
  /* 可聚焦元素：要能真的落到它身上——hidden、display:none、visibility:hidden 都不算 */
  focusables() {
    const layer = this.el; if (!layer) return [];
    const sel = 'a[href],button:not([disabled]),input:not([disabled]):not([type="hidden"]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])';
    return [...layer.querySelectorAll(sel)].filter((el) => el.offsetParent !== null && !el.closest('[hidden]'));
  },
  /* 焦点送回打开它的那个元素；它可能已经被删（比如刚删完一本书），那就退到 body，别抛错 */
  restore() {
    const p = this.prevFocus; this.prevFocus = null;
    if (p && p.isConnected && typeof p.focus === 'function') { try { p.focus({ preventScroll: true }); return; } catch (e) { /* 元素不可聚焦就往下走 */ } }
    try { document.body.focus({ preventScroll: true }); } catch (e) { /* 忽略 */ }
  },
  show({ title, body, foot, small = false, rd = null, onClose, cls = '' }) {
    const layer = this.el || (this.el = $('#modal')); const box = $('.modal', layer);
    clearTimeout(this.timer);
    box.classList.toggle('modal--sm', small); box.classList.remove('is-closing');
    box.classList.toggle('rd-skin', !!rd); if (rd) box.setAttribute('data-theme', rd); else box.removeAttribute('data-theme');
    $('#modal-title', layer).textContent = title || '';
    $('#modal-body', layer).innerHTML = body || '';
    const f = $('#modal-foot', layer); f.hidden = !foot; if (foot) f.innerHTML = foot;
    if (layer.hidden) this.prevFocus = document.activeElement;      // 只在真正「从关到开」时记
    layer.hidden = false; this.onClose = onClose || null;
    if (!box.hasAttribute('tabindex')) box.setAttribute('tabindex', '-1');   // 面板自己能接焦点，才能当兜底落点
    if (!this.trapped) {                                            // Tab 循环只绑一次，反复开关不叠监听
      this.trapped = true;
      layer.addEventListener('keydown', (e) => {
        if (e.key !== 'Tab' || layer.hidden) return;
        const items = this.focusables();
        if (!items.length) { e.preventDefault(); return; }
        const first = items[0], last = items[items.length - 1], cur = document.activeElement;
        if (!layer.contains(cur)) { e.preventDefault(); first.focus(); return; }
        if (e.shiftKey && (cur === first || cur === box)) { e.preventDefault(); last.focus(); }
        else if (!e.shiftKey && cur === last) { e.preventDefault(); first.focus(); }
      });
    }
    requestAnimationFrame(() => requestAnimationFrame(() => {
      layer.classList.add('is-open'); box.classList.add('is-open');
      /* 焦点落在面板本身：朗读软件会先念 aria-labelledby 指的标题，按一次 Tab 才进控件。
         直接怼到「关闭」按钮上，回车就把窗关了，比不聚焦更糟 */
      if (!layer.hidden) { try { box.focus({ preventScroll: true }); } catch (err) { /* 忽略 */ } }
    }));
  },
  close() {
    const layer = this.el; if (!layer || layer.hidden) return;
    const box = $('.modal', layer);
    layer.classList.remove('is-open'); box.classList.remove('is-open'); box.classList.add('is-closing');
    const cb = this.onClose; this.onClose = null; cb && cb();
    clearTimeout(this.timer);
    this.timer = setTimeout(() => { layer.hidden = true; box.classList.remove('is-closing'); this.restore(); }, ms('--modal-close-dur', 150) + 20);
  },
};

function initTabs(bar, onChange) {
  const pill = $('.t-tabs-pill', bar); const tabs = $$('.t-tab', bar);
  const moveTo = (tab, animate) => {
    if (!tab || !tab.offsetWidth) return;
    if (!animate) { const prev = pill.style.transition; pill.style.transition = 'none'; pill.style.transform = `translateX(${tab.offsetLeft}px)`; pill.style.width = `${tab.offsetWidth}px`; void pill.offsetWidth; pill.style.transition = prev; }
    else { pill.style.transform = `translateX(${tab.offsetLeft}px)`; pill.style.width = `${tab.offsetWidth}px`; }
  };
  const api = {
    set(val, fire = true, animate = true) {
      // val 传 null 表示「一个都不选」（筛选回到全部时用，pill 收起）
      const tab = val == null ? null : (tabs.find((t) => t.dataset.val === String(val)) || tabs[0]);
      tabs.forEach((t) => t.setAttribute('aria-selected', t === tab ? 'true' : 'false'));
      if (tab) moveTo(tab, animate); else pill.style.width = '0px';
      if (fire) onChange && onChange(tab ? tab.dataset.val : null);
    },
    snap() { moveTo(tabs.find((t) => t.getAttribute('aria-selected') === 'true'), false); },
    bar, tabs,
  };
  tabs.forEach((tab) => tab.addEventListener('click', () => api.set(tab.dataset.val)));
  requestAnimationFrame(() => api.set(tabs.find((t) => t.getAttribute('aria-selected') === 'true')?.dataset.val, false, false));
  return api;
}

function initTooltips() {
  $$('.t-tt-group').forEach((group) => {
    let tip = $('.t-tt', group);
    if (!tip) { tip = document.createElement('span'); tip.className = 't-tt'; tip.setAttribute('role', 'tooltip'); tip.setAttribute('data-show', 'false'); tip.innerHTML = '<span class="t-tt-text"></span>'; group.appendChild(tip); }
    const text = $('.t-tt-text', tip);
    const hide = () => tip.setAttribute('data-show', 'false');
    const place = (trig) => {
      const showing = tip.getAttribute('data-show') === 'true';
      text.textContent = trig.getAttribute('data-tooltip') || '';
      const cs = getComputedStyle(tip);
      const width = Math.ceil(text.scrollWidth + parseFloat(cs.paddingLeft) + parseFloat(cs.paddingRight));
      const g = group.getBoundingClientRect(); const r = trig.getBoundingClientRect();
      let x = r.left - g.left + r.width / 2 - width / 2;
      const absLeft = g.left + x; if (absLeft < 8) x += 8 - absLeft; if (absLeft + width > innerWidth - 8) x -= absLeft + width - (innerWidth - 8);
      if (!showing) { tip.style.transition = 'none'; tip.style.width = width + 'px'; tip.style.setProperty('--tt-x', x + 'px'); void tip.offsetWidth; tip.style.transition = ''; }
      else { tip.style.width = width + 'px'; tip.style.setProperty('--tt-x', x + 'px'); }
      tip.setAttribute('data-show', 'true');
    };
    $$('[data-tooltip]', group).forEach((t) => { t.addEventListener('pointerenter', () => place(t)); t.addEventListener('focus', () => place(t)); t.addEventListener('blur', hide); });
    group.addEventListener('pointerleave', hide);
    group.addEventListener('pointerdown', hide);
  });
}

function likeBurst(btn) {
  const ps = $('.t-like-particles', btn); if (!ps || reduceMotion.matches) return;
  ps.innerHTML = Array.from({ length: 8 }, () => '<i></i>').join('');
  $$('i', ps).forEach((d, i) => {
    const a = (i / 8) * Math.PI * 2 + Math.random() * 0.6, dist = 14 + Math.random() * 16;
    d.style.setProperty('--px', (Math.cos(a) * dist).toFixed(1) + 'px'); d.style.setProperty('--py', (Math.sin(a) * dist).toFixed(1) + 'px');
    d.style.setProperty('--pdur', (480 + Math.random() * 240) + 'ms'); d.style.setProperty('--pdelay', (Math.random() * 60) + 'ms'); d.style.setProperty('--psize', (0.6 + Math.random() * 0.8).toFixed(2));
  });
  btn.classList.remove('is-bursting'); void btn.offsetWidth; btn.classList.add('is-bursting');
}

