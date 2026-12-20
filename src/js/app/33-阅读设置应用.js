/* ===================== 阅读设置应用 ===================== */
/* 屏幕方向只认 0 / 90 / 180 / 270 */
function normRot(v) { const n = Math.round((+v || 0) / 90) * 90 % 360; return n < 0 ? n + 360 : n; }

const BOOK_CSS = (() => { const el = document.createElement('style'); el.id = 'r-book-css'; document.head.appendChild(el); return el; })();
/* 选区文字：去掉注音（rt），书摘里只留真正读到的正文 */
function selText() {
  const sel = getSelection(); if (!sel || !sel.rangeCount) return '';
  try {
    const d = document.createElement('div'); d.appendChild(sel.getRangeAt(0).cloneContents());
    d.querySelectorAll('[data-rd-rt]').forEach((e) => e.remove());
    return (d.textContent || '').replace(/\s+/g, ' ').trim();
  } catch (e) { return sel.toString().trim(); }
}
/* 书内排版：把 EPUB 自带样式挂在 #r-flow 上；关掉时立刻清空，回到纸页的排版 */
function applyBookCss() {
  const on = S.cfg.settings.bookCss !== false;
  let d = null;
  try { d = Reader.book ? Lib.cache.get(Reader.book.id) : null; } catch (e) { d = null; }
  BOOK_CSS.textContent = (on && d && d.epub && d.epub.cssText) ? d.epub.cssText : '';
}
function applySettings() {
  injectCustomThemes();
  applyWeight();
  const s = S.cfg.settings; const r = $('#reader');
  /* 实际生效的模式，未必等于设置：图片书这一次会用上下滚动（R.modeFix），
     这里若照抄 s.mode，CSS 分支与竖排判断就会跟真身对不上 */
  const modeNow = (window.Zhijian && Zhijian.Reader && Zhijian.Reader.mode) ? Zhijian.Reader.mode() : s.mode;
  r.dataset.theme = s.theme; r.dataset.mode = modeNow; r.dataset.anim = s.anim || 'slide';
  /* 换翻页类型 / 换字号时，可能正好停在「淡变暗了一半」的那 100ms 里：
     把透明度和排队中的那次换页一起作废，别让页面卡在淡出状态 */
  const fl0 = $('#r-flow'); if (fl0) fl0.style.opacity = '';
  if (window.Zhijian && Zhijian.Reader) Zhijian.Reader.turnTok = (Zhijian.Reader.turnTok || 0) + 1;
  // 竖排只在分页下成立（列是横向排的，纵向滚动读不下去），所以模式切走时竖排自动失效
  const vtext = !!s.vtext && modeNow !== 'scroll';
  r.dataset.vtext = vtext ? '1' : '0';
  /* 屏幕方向：整块阅读界面一起转（工具栏、面板都跟着转），
     所以内部布局不为旋转改一行——只是把容器的宽高在 90/270 时互换。
     局部坐标系的宽高存成变量，读数、点击区、面板宽度都按它们算 */
  const rot = normRot(s.rot);
  const swap = rot % 180 !== 0;
  const fw = swap ? innerHeight : innerWidth, fh = swap ? innerWidth : innerHeight;
  r.dataset.rot = String(rot);
  r.style.setProperty('--rd-rot', rot + 'deg');
  r.style.setProperty('--rd-frame-w', fw + 'px');
  r.style.setProperty('--rd-frame-h', fh + 'px');
  r.style.setProperty('--rd-size', s.size + 'px'); r.style.setProperty('--rd-lh', s.lh); r.style.setProperty('--rd-ls', s.ls + 'em'); r.style.setProperty('--rd-pp', s.pp + 'em');
  // 首行缩进：2em 是「两个字」的老规矩，减缩进顶格，加缩进四个字
  r.style.setProperty('--rd-indent', (s.indent == null ? 2 : s.indent) + 'em');
  r.style.setProperty('--rd-font', fontFamilyOf(s.font));
  r.dataset.textAlpha = s.textAlpha < 100 ? '1' : '0'; r.style.setProperty('--rd-text-alpha', s.textAlpha);
  // 页边距：三档随屏幕宽度换一套数值；自定义则用滑杆给的绝对像素
  const m4 = m4Now();
  const lr = s.margin === 3 ? [m4.l, m4.r] : [marginLR(s.margin), marginLR(s.margin)];
  const capLR = Math.max(24, Math.round(innerWidth * 0.4));
  r.style.setProperty('--rd-pl', Math.round(clamp(lr[0], 0, capLR)) + 'px');
  r.style.setProperty('--rd-pr', Math.round(clamp(lr[1], 0, capLR)) + 'px');
  r.style.setProperty('--rd-pt', (TOP_BAR_H + clamp(m4.t, 0, 200)) + 'px');
  syncBottomPad();
  r.style.setProperty('--rd-w', (s.w || 0) + 'px');
  r.style.textAlign = 'justify';
  applyGlass();
  applyRule();
  applyBgImage();      // 背景层的宽高要跟着屏幕方向变（转 90 度时宽高互换）
  applyBookCss();
  syncCodeField();
  /* 滚动模式的内容是分段拼起来的：改了字号/行距/页边距，整段高度都变，
     原来够用的尾部可能就不够了（也可能多出来一截），换完顺手补一次 */
  if (typeof Reader !== 'undefined' && Reader.isOpen && Reader.mode() === 'scroll') setTimeout(() => Reader.pullHide(), 80);
}

