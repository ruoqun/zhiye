/* 启动看门狗：独立于主脚本，只用最基础的 API。
   主脚本若因浏览器太旧（不支持 ||= / ?. 等新语法）整段解析失败，这里仍能给出可操作的提示，
   而不是留一个白屏——那才是用户最没法自救的故障。 */
window.__zjReady = false;
window.__zjReset = function () {
  if (!confirm('清空本机的书架来源、阅读进度和排版设置？书文件本身不会被删除。')) return;
  try { localStorage.clear(); } catch (e) { /* ignore */ }
  try { indexedDB.deleteDatabase('zhijian-reader'); } catch (e) { /* ignore */ }
  location.reload();
};
window.__zjBootFail = function (msg) {
  var w = document.getElementById('wrap'); if (w) { w.innerHTML = ''; w.hidden = true; }
  var f = document.getElementById('boot-fallback'); if (!f) return;
  var c = document.getElementById('boot-err'); if (c) c.textContent = msg || '未知错误';
  f.hidden = false;
};
/* 看门狗：10 秒后主程序还没 ready 才提示。启动成功要主动 clearTimeout ——
   只把 __zjReady 置真、让定时器空跑到点，等于每次都留一个 10 秒的定时器在表里。 */
window.__zjTimer = setTimeout(function () { if (!window.__zjReady) window.__zjBootFail('主程序没能启动，可能是浏览器版本太旧'); }, 10000);