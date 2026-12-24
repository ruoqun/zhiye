/* ===================== 启动 ===================== */
let booted = false;
/* 启动兜底：任何一步抛错都别停在白屏上——这是用户最没法自救的故障。
   真正的兜底 UI 写在 HTML 里（#boot-fallback），由上面那段看门狗脚本负责显示，
   这样连「主脚本解析失败」也能覆盖。 */
function bootFail(err) {
  console.error('[纸页] 启动失败', err);
  const msg = (err && (err.message || err.name)) || String(err || '未知错误');
  if (typeof window.__zjBootFail === 'function') window.__zjBootFail(msg);
}
const resetApp = () => { if (typeof window.__zjReset === 'function') window.__zjReset(); else location.reload(); };
window.addEventListener('error', (e) => { if (!booted && e.error) bootFail(e.error); });
/* 启动完成后的异步链上没人接的异常，以前只在控制台留一行 —— 用户看到的是「点了没反应」。
   这里给一条提示，同一句话一分钟内只提示一次，免得刷屏 */
let lastRejAt = 0, lastRejMsg = '';
window.addEventListener('unhandledrejection', (e) => {
  if (!booted) { bootFail(e.reason); return; }
  const msg = (e.reason && (e.reason.message || e.reason.name)) || String(e.reason || '未知错误');
  console.warn('[纸页] 未处理的异步错误', e.reason);
  if (msg === lastRejMsg && Date.now() - lastRejAt < 60000) return;
  lastRejAt = Date.now(); lastRejMsg = msg;
  try { Toast.show('有一步没走完：' + msg, { icon: 'info', dur: 4200 }); } catch (err) { /* 提示本身失败就算了 */ }
});

/* 读本机存储：慢设备上首次打开数据库可能超过默认的 1.2 秒，那是「还没读出来」而不是「没有」。
   读不到就再给 8 秒；仍读不到返回 null，由调用方决定提示与重试 ——
   以前这里把 null 直接当空来源，书架凭空变空，用户以为书全丢了 */
async function readStore(k) {
  const v = await idb.get(k);
  if (v !== null) return v;
  return await idb.get(k, 8000);
}
/* 存储是否受保护。'granted' 才是浏览器承诺不因空间紧张回收本站数据 */
const PERSIST_HINT_KEY = 'zhijian.persistHinted.v1';
async function askPersist() {
  try {
    if (!navigator.storage || !navigator.storage.persist) { S.persist = 'unknown'; return; }
    if (await navigator.storage.persisted()) { S.persist = 'granted'; return; }
    S.persist = (await navigator.storage.persist()) ? 'granted' : 'denied';
  } catch (e) { S.persist = 'unknown'; return; }
  if (S.persist !== 'granted') {
    /* 只提一次：这句话每次开都弹就成了噪音，反而让人以为出错了 */
    let hinted = false;
    try { hinted = !!localStorage.getItem(PERSIST_HINT_KEY); } catch (e) { hinted = true; }   // 存储写不进去就别再提示
    if (!hinted) {
      try { localStorage.setItem(PERSIST_HINT_KEY, '1'); } catch (e) { /* ignore */ }
      /* 停留控制在 3 秒内：启动完成后不该有长定时器，守门测试盯着这一条 */
      Toast.show('浏览器没把本站存储设为受保护，空间紧张时可能清掉书库；加到主屏幕会稳一些', { icon: 'info', dur: 2600 });
    }
  }
}

/* 按存储恢复书架来源。返回 false 表示「存储没读出来」，不是「确实没有来源」 */
async function restoreSources() {
  S.srcs.length = 0;
  const savedSrcs = await readStore(SRC_KEY);
  if (savedSrcs === null) return false;
  if (Array.isArray(savedSrcs)) {
    for (const s of savedSrcs) {
      S.srcs.push({ id: s.id || newSrcId(), kind: 'dir', name: s.name || '文件夹', handle: s.handle, enabled: s.enabled !== false, writable: !!s.writable, prefix: s.prefix || '' });
    }
  } else {
    const legacy = await readStore('dir');
    if (legacy === null) return false;
    if (legacy) S.srcs.push({ id: newSrcId(), kind: 'dir', name: legacy.name || '文件夹', handle: legacy, enabled: true, writable: true, prefix: '' });
  }
  for (const s of S.srcs) {
    if (!s.handle) { s.needsAuth = true; continue; }
    let p = 'prompt';
    try { p = await s.handle.queryPermission({ mode: s.writable ? 'readwrite' : 'read' }); if (p !== 'granted') p = (await s.handle.queryPermission({ mode: 'read' })) === 'granted' ? 'read' : p; } catch (e) { /* ignore */ }
    if (p === 'granted' || p === 'read') { s.needsAuth = false; s.writable = p === 'granted'; }
    else { s.needsAuth = true; if (s.prefix === '') S.pendingDir = s.handle; }
  }
  // 文件来源（手机端唯一可走的路）：把上次导入的 File 对象从 IndexedDB 读回来。
  // 读不回来的由 scan() 标成 broken，书架用横幅引导重新导入，书不会凭空消失。
  const savedFiles = await readStore(FILES_KEY);
  if (savedFiles === null) return false;
  if (Array.isArray(savedFiles)) {
    for (const s of savedFiles) {
      if (s.demo) continue;                     // 旧配置里的内置示例书来源：功能已移除
      const list = (s.files || []).filter((f) => f && f.file);
      if (!list.length) continue;
      S.srcs.push({ id: s.id || newSrcId(), kind: 'files', name: s.name || ((MOBILE ? '导入的 ' : '拖入的 ') + list.length + ' 个文件'), files: list, enabled: s.enabled !== false, writable: false, prefix: s.prefix || '' });
    }
  }
  return true;
}

(async function init() {
 try {
  $('#modal-x').addEventListener('click', () => Modal.close()); $('#modal-bg').addEventListener('click', () => Modal.close());
  window.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !$('#modal').hidden) Modal.close(); });
  /* 书架上的右键菜单也要能用 Esc 关掉：抓在捕获阶段，先关菜单，别顺手把阅读面板也关了 */
  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && openMenuState) { e.preventDefault(); e.stopPropagation(); closeMenu(); }
  }, true);
  initTooltips(); Reader.bind(); bindShelf();
  applyShelfTheme();
  // 恢复书架来源。存储没读出来（不是「没有来源」）就先按空书架画，并在后台补读一次，
  // 免得慢设备上开局那两秒把已有书库显示成「还没有来源」
  if (!(await restoreSources())) {
    Toast.show('本机存储读取较慢，书库正在重试…', { icon: 'info', dur: 3600 });
    setTimeout(async () => {
      try {
        if (await restoreSources()) { syncPrimary(); renderShelf(); scheduleReconcile(); }
        else Toast.show('书库还没读出来，可点设置里的「重新扫描」再试', { icon: 'info', dur: 5000 });
      } catch (e) { console.warn('[纸页] 补读来源失败', e); }
    }, 4000);
  }
  // 手机上很多 txt 被系统标成 application/octet-stream，accept 过滤会让文件在选择器里直接消失；改为不过滤，选完再校验扩展名
  if (MOBILE) $('#file-pick-files').removeAttribute('accept');
  syncPrimary();
  await loadConfig(); applySettings(); applyShelfTheme();   // 配置落地后重算一次：开头那次用的是内存默认值
  loadCustomFonts();   // 字体文件十几兆，不挡启动；装好后浏览器自己重排
  applyBgImage();      // 背景图同理，图片读回来之前先显示纸色
  // 模式的选中态跟着配置走，别等扫描跑完——书多的时候那几秒里高亮是错的
  modeTabs.set(S.cfg.shelf.mode || 'book', false, false);
  applyVersion();
  booted = true; window.__zjReady = true; clearTimeout(window.__zjTimer);   // 到这里界面已经可交互：关掉看门狗，之后的错误只提示、不再整页兜底
  const bootFallback = $('#boot-fallback'); if (bootFallback) bootFallback.hidden = true;
  const wrapEl = $('#wrap'); if (wrapEl) wrapEl.hidden = false;   // 看门狗若抢先显示过兜底页，这里收回
  $('#search-input').value = ''; S.query = '';
  /* 手机浏览器在存储吃紧时会直接清掉 IndexedDB：书库、进度、设置一起没。
     申请持久化不会弹窗（Chrome 按站点黏度自己决定给不给），拿到之后就不会被自动回收。
     以前这里一句都没申请，用户看到的是「用了几天的书库突然空了」 */
  askPersist();
  // 刷新时先照上次的清单画书架（不读目录、不重建索引）；只有清单对不上来源时才真扫一次
  if (!S.srcs.length) renderShelf();
  else if (restoreSnap(await idb.get(SNAP_KEY))) { renderShelf(); scheduleReconcile(); }
  else await scan();

