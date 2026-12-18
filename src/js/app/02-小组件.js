/* ===================== 小组件 ===================== */
const Toast = {
  show(msg, { icon = 'check', dur = 2400 } = {}) {
    const wrap = $('#toasts');
    const t = document.createElement('div');
    t.className = 'toast t-toast';
    t.innerHTML = ic(icon, icon === 'check' ? '' : 'ic--plain') + `<span>${esc(msg)}</span>`;
    wrap.appendChild(t);
    while (wrap.children.length > 3) wrap.firstChild.remove();
    requestAnimationFrame(() => requestAnimationFrame(() => t.classList.add('is-open')));
    setTimeout(() => { t.classList.remove('is-open'); setTimeout(() => t.remove(), 320); }, dur);
  },
};

let openMenuState = null;
function onDocPointerDown(e) {
  const m = openMenuState; if (!m) return;
  /* anchor 不一定是真元素：右键菜单传的是个只有 getBoundingClientRect 的假对象 */
  const inAnchor = m.anchor && typeof m.anchor.contains === 'function' && m.anchor.contains(e.target);
  if (!m.el.contains(e.target) && !inAnchor) closeMenu();
}
function closeMenu(immediate = false) {
  const m = openMenuState; if (!m) return; openMenuState = null;
  document.removeEventListener('pointerdown', onDocPointerDown, true);
  window.removeEventListener('resize', m.onResize); document.removeEventListener('scroll', m.onResize, true);
  if (immediate || reduceMotion.matches) { m.el.remove(); return; }
  m.el.classList.remove('is-open'); m.el.classList.add('is-closing');
  setTimeout(() => m.el.remove(), ms('--dropdown-close-dur', 150) + 20);
}
function showMenu(anchor, items, opts = {}) {
  closeMenu(true);
  const el = document.createElement('div');
  el.className = 'menu t-dropdown' + (opts.rd ? ' rd-skin' : '');
  if (opts.minWidth) el.style.minWidth = opts.minWidth;
  if (opts.rd) el.setAttribute('data-theme', opts.rd);
  const checkable = items.some((i) => i && i.checked !== undefined);
  el.innerHTML = items.map((it, idx) => {
    if (it === '-') return '<div class="menu-sep"></div>';
    if (it.heading) return `<div class="menu-label">${esc(it.heading)}</div>`;
    const ico = it.icon || (checkable && it.checked !== undefined ? 'check' : null);
    return `<button class="menu-item ${it.danger ? 'menu-item--danger' : ''}" data-i="${idx}" ${it.checked !== undefined ? `aria-checked="${!!it.checked}"` : ''} ${it.disabled ? 'disabled' : ''}>${ico ? ic(ico) : '<span style="width:16px;height:16px;flex:none"></span>'}<span>${esc(it.label)}</span>${it.key ? `<span class="mi-key">${esc(it.key)}</span>` : ''}</button>`;
  }).join('');
  document.body.appendChild(el);
  const r = anchor.getBoundingClientRect();
  const w = el.offsetWidth, h = el.offsetHeight;
  let left = opts.align === 'left' ? r.left : r.right - w;
  left = clamp(left, 8, innerWidth - w - 8);
  let top = r.bottom + 6, origin = opts.align === 'left' ? 'top-left' : 'top-right';
  if (top + h > innerHeight - 8) { top = r.top - 6 - h; origin = origin.replace('top', 'bottom'); }
  top = Math.max(8, top);
  el.style.left = left + 'px'; el.style.top = top + 'px'; el.setAttribute('data-origin', origin);
  openMenuState = { el, anchor, onResize: () => closeMenu(true) };
  el.addEventListener('click', (e) => {
    const b = e.target.closest('.menu-item'); if (!b || b.disabled) return;
    const it = items[+b.dataset.i];
    if (it.keep) { it.onClick && it.onClick(b); return; }
    closeMenu(); it.onClick && it.onClick(b);
  });
  requestAnimationFrame(() => el.classList.add('is-open'));
  setTimeout(() => { document.addEventListener('pointerdown', onDocPointerDown, true); window.addEventListener('resize', openMenuState?.onResize); document.addEventListener('scroll', openMenuState?.onResize, true); });
}

/* 全局唯一的弹窗壳，DOM 复用、调用方只给 HTML 片段。两个已知坑：
   ① #modal-body 的 scrollTop 会延续上一个弹窗的内容，想从顶部看就在打开后自己归零；
   ② 内容是异步渲染时（目录树、统计图），先设 onClose 再填 body，别反过来 */
