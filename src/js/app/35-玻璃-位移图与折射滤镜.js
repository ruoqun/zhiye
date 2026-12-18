/* ---------- 玻璃：位移图与折射滤镜 ---------- */
const GLASS = {
  /* url() 能不能进 backdrop-filter：说得支持但渲染不出来的浏览器会整条丢掉声明，所以只当增强 */
  ok: (() => { try { return CSS.supports('backdrop-filter', 'url(#x)') || CSS.supports('-webkit-backdrop-filter', 'url(#x)'); } catch (e) { return false; } })(),
  cache: new Map(),
  /* 圆角矩形的有向距离场 → 位移图：中间不动，边框一圈把背景往外推，越靠边推得越狠。
     R 通道存 x 位移、G 通道存 y 位移，128 = 不动，这是 feDisplacementMap 的约定 */
  map(w, h, r) {
    const key = w + 'x' + h + 'r' + r;
    const hit = this.cache.get(key); if (hit) return hit;
    const band = glassBand(w, h);
    const cv = document.createElement('canvas'); cv.width = w; cv.height = h;
    const ctx = cv.getContext('2d');
    const img = ctx.createImageData(w, h); const px = img.data;
    const cx = w / 2, cy = h / 2;
    for (let y = 0; y < h; y++) {
      const dy = y + 0.5 - cy, ay = Math.abs(dy) - (cy - r);
      for (let x = 0; x < w; x++) {
        const dx = x + 0.5 - cx, ax = Math.abs(dx) - (cx - r);
        let nx = 0, ny = 0, d;
        if (ax > 0 && ay > 0) { const l = Math.hypot(ax, ay) || 1; nx = Math.sign(dx) * ax / l; ny = Math.sign(dy) * ay / l; d = l - r; }
        else if (ax > ay) { nx = Math.sign(dx); d = ax - r; }
        else { ny = Math.sign(dy); d = ay - r; }
        const u = d < 0 ? Math.max(0, 1 + d / band) : 0;
        const k = u * u;
        const o = (y * w + x) * 4;
        px[o] = 128 + 127 * nx * k; px[o + 1] = 128 + 127 * ny * k; px[o + 2] = 128; px[o + 3] = 255;
      }
    }
    ctx.putImageData(img, 0, 0);
    const url = cv.toDataURL('image/png');
    if (this.cache.size > 16) this.cache.delete(this.cache.keys().next().value);
    this.cache.set(key, url);
    return url;
  },
  paint(id, w, h, r) {
    const f = document.getElementById(id); if (!f) return;
    const amp = glassAmp(w, h);
    f.innerHTML = `<feImage x="0" y="0" width="${w}" height="${h}" preserveAspectRatio="none" href="${this.map(w, h, r)}" result="m"/>`
      + `<feDisplacementMap in="SourceGraphic" in2="m" scale="${(amp * 2).toFixed(1)}" xChannelSelector="R" yChannelSelector="G"/>`;
  },
  sync() {
    if (!document.documentElement.classList.contains('glass-refract')) return;
    const rd = $('#reader'); if (!rd) return;
    for (const [id, sel] of [['lg-top', '.rd-bar--top'], ['lg-bot', '.rd-bar--bottom']]) {
      const el = $(sel, rd); if (!el) continue;
      // 用 offsetWidth/Height（不受 transform 影响），旋转后外接框的宽高是反的
      const w = Math.round(el.offsetWidth), h = Math.round(el.offsetHeight);
      if (w < 2 || h < 2) continue;
      const r = parseFloat(getComputedStyle(el).borderTopLeftRadius) || 0;
      this.paint(id, w, h, Math.min(r, h / 2));
    }
  },
};
/* 两个魔数是手调出来的，改之前先看它们各自控制什么：
   band 边缘带宽度（位移从 0 涨到最大的过渡距离）：宽了像水波纹，窄了像塑料膜；
        按短边的 28% 取、钳在 9~18px，因为它得跟着栏高走，固定值在高栏上会显得只推了一条缝
   amp  位移幅度（feDisplacementMap 的 scale 取它的 2 倍，因为像素位移是 ±amp）：
        按短边 22% 取、钳 5~12px；再大背景就会「错位」而不是「弯折」 */
const glassBand = (w, h) => Math.max(9, Math.min(18, Math.round(Math.min(w, h) * 0.28)));
const glassAmp = (w, h) => Math.max(5, Math.min(12, Math.round(Math.min(w, h) * 0.22)));
function applyGlass() {
  const on = !!S.cfg.settings.glass && GLASS.ok;
  document.documentElement.classList.toggle('glass-refract', on);
  if (on) requestAnimationFrame(() => GLASS.sync());
}
/* 滚动边缘：渐隐深度与栏底分离线都按「离两端还有多远」算，到顶 / 到底归零 */
let edgeRaf = 0;
function paintScrollEdges() {
  edgeRaf = 0;
  const rd = $('#reader'); if (!rd) return;
  const vp = $('.rd-viewport', rd); if (!vp) return;
  if (rd.dataset.mode !== 'scroll') return;
  const max = Math.max(0, vp.scrollHeight - vp.clientHeight);
  const t = clamp(vp.scrollTop, 0, 40) / 40, b = clamp(max - vp.scrollTop, 0, 40) / 40;
  const barT = $('.rd-bar--top', rd), barB = $('.rd-bar--bottom', rd);
  vp.style.setProperty('--rd-fade-t', (t * ((barT ? barT.offsetHeight : 52) + 22)).toFixed(1) + 'px');
  vp.style.setProperty('--rd-fade-b', (b * ((barB ? barB.offsetHeight : 96) + 14)).toFixed(1) + 'px');
  if (barT) barT.style.setProperty('--rd-spec', (t * 0.26).toFixed(3));
  if (barB) barB.style.setProperty('--rd-spec', (b * 0.26).toFixed(3));
}
const queueEdges = () => { if (!edgeRaf) edgeRaf = requestAnimationFrame(paintScrollEdges); };
window.addEventListener('resize', () => {
  queueEdges(); if (GLASS.ok) GLASS.sync();
  // 旋转时容器宽高是 JS 按视口算出来的固定像素，视口一变就得重算一次
  // （ResizeObserver 盯的是容器自身，容器不会因为窗口变化而自己动）
  if (Reader.isOpen && Reader.rot()) { applySettings(); Reader.resize(); }
});
/* 下边距要跟着底栏实际高度走，手机上底栏更高也不会压住最后一行；b 是底栏以上的留白 */
function syncBottomPad() {
  const el = $('#reader'); if (!el) return;
  const bbh = Reader.chromeOff ? 0 : ($('#r-bottom')?.offsetHeight || 96);
  const b = clamp(m4Now().b, 0, 200);
  el.style.setProperty('--rd-bbh', bbh + 'px');
  const pb = (bbh ? bbh + b : b + 16) + 'px';
  if (el.style.getPropertyValue('--rd-pb') !== pb) el.style.setProperty('--rd-pb', pb);
}

