/* ---------- 返回键：阅读中按手机的返回键，先回书架，而不是直接关掉页面 ---------- */
const Hist = {
  armed: false,
  arm() { if (this.armed) return; try { history.pushState({ zj: 'reader' }, ''); this.armed = true; } catch (e) { /* 个别内置浏览器不支持，忽略 */ } },
  disarm() { const a = this.armed; this.armed = false; return a; },
  back() { if (!this.armed) return false; this.armed = false; history.back(); return true; },
};
window.addEventListener('popstate', () => {
  if (!Hist.disarm()) return;           // 不是我们压进去的那一条（比如界面按钮触发的 back）
  if (!Reader.isOpen) return;
  // 面板开着时，先收面板；再按一次才退出阅读
  if (Reader.panel) { Reader.closePanels(); Hist.arm(); return; }
  Reader.close({ fromHist: true });
});

