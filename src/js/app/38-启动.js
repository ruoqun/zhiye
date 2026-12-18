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
window.addEventListener('unhandledrejection', (e) => { if (!booted) bootFail(e.reason); });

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
  // 恢复书架来源：优先读新结构（可多个），没有则迁移旧的单目录记录
  const savedSrcs = await idb.get(SRC_KEY);
  if (Array.isArray(savedSrcs)) {
    for (const s of savedSrcs) {
      S.srcs.push({ id: s.id || newSrcId(), kind: 'dir', name: s.name || '文件夹', handle: s.handle, enabled: s.enabled !== false, writable: !!s.writable, prefix: s.prefix || '' });
    }
  } else {
    const legacy = await idb.get('dir');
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
  const savedFiles = await idb.get(FILES_KEY);
  if (Array.isArray(savedFiles)) {
    for (const s of savedFiles) {
      if (s.demo) continue;                     // 旧配置里的内置示例书来源：功能已移除
      const list = (s.files || []).filter((f) => f && f.file);
      if (!list.length) continue;
      S.srcs.push({ id: s.id || newSrcId(), kind: 'files', name: s.name || ((MOBILE ? '导入的 ' : '拖入的 ') + list.length + ' 个文件'), files: list, enabled: s.enabled !== false, writable: false, prefix: s.prefix || '' });
    }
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
  // 刷新时先照上次的清单画书架（不读目录、不重建索引）；只有清单对不上来源时才真扫一次
  if (!S.srcs.length) renderShelf();
  else if (restoreSnap(await idb.get(SNAP_KEY))) { renderShelf(); scheduleReconcile(); }
  else await scan();

