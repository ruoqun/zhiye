/* ===================== 工具 ===================== */
const $ = (s, r = document) => r.querySelector(s);
/* $$ 返回真数组（不是 NodeList）：下面大量用 forEach / filter / map 链式处理 */
const $$ = (s, r = document) => Array.from(r.querySelectorAll(s));
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
/* 图标名写错时不能静默留白（v2.13.1 之前 filter 就是这么空了几个月）：
   退到 info 图标，并在控制台点名，下次一眼就能发现 */
const ICON_SET = new Set([...document.querySelectorAll('symbol[id^="i-"]')].map((s) => s.id.slice(2)));
const ic = (n, cls = '') => {
  let k = n;
  if (!ICON_SET.has(k)) { console.warn('[icon] 未定义的图标:', n); k = 'info'; }
  return `<svg class="ic ${cls}" aria-hidden="true"><use href="#i-${k}"/></svg>`;
};
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)');
const systemDark = matchMedia('(prefers-color-scheme: dark)');
// 手机 / 平板：触屏 + 移动 UA。手机上浏览器不支持目录选择，只能用多个文件导入
const TOUCH = matchMedia('(pointer: coarse)').matches;
const MOBILE = TOUCH && /Android|iPhone|iPad|iPod|Mobile|HarmonyOS/i.test(navigator.userAgent);
const CAN_DIR = !MOBILE && !!window.showDirectoryPicker;   // 手机端即便有 API（Chrome 132+ Android）也不走目录：句柄跨会话不保活，SAF 遍历还会静默失败
const NEEDS_FILES = MOBILE || !CAN_DIR;                    // 只能多选文件的环境（手机 / iOS / Firefox / 无 API 浏览器）
const ms = (name, fb) => { const v = parseFloat(getComputedStyle(document.documentElement).getPropertyValue(name)); return Number.isFinite(v) ? v : fb; };
const fmt = {
  num(n) { return Number(n || 0).toLocaleString('zh-CN'); },
  bytes(n) { if (n < 1024) return n + ' B'; const u = ['KB', 'MB', 'GB']; let i = -1; do { n /= 1024; i++; } while (n >= 1024 && i < 2); return n.toFixed(n >= 100 ? 0 : 1) + ' ' + u[i]; },
  wan(n) { if (n >= 1e8) return (n / 1e8).toFixed(2) + ' 亿字'; if (n >= 1e4) return (n / 1e4).toFixed(1) + ' 万字'; return n + ' 字'; },
  rel(ts) { if (!ts) return ''; const d = Date.now() - ts; if (d < 6e4) return '刚刚'; if (d < 36e5) return Math.floor(d / 6e4) + ' 分钟前'; if (d < 864e5) return Math.floor(d / 36e5) + ' 小时前'; if (d < 7 * 864e5) return Math.floor(d / 864e5) + ' 天前'; const t = new Date(ts); return `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, '0')}-${String(t.getDate()).padStart(2, '0')}`; },
  dur(sec) { sec = Math.round(sec || 0); if (sec < 60) return sec + ' 秒'; const m = Math.floor(sec / 60); if (m < 60) return m + ' 分钟'; const h = Math.floor(m / 60); return h + ' 小时' + (m % 60 ? ' ' + (m % 60) + ' 分' : ''); },
  clock() { const d = new Date(); return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0'); },
  pct(p) { return (p * 100).toFixed(1) + '%'; },
};
function setRangeFill(input) {
  const min = +input.min || 0, max = +input.max || 100;
  const v = ((+input.value - min) / (max - min || 1) * 100).toFixed(2) + '%';
  input.style.setProperty('--v', v);
  // 药面画在兄弟节点上，自定义属性不会横向传递，所以同一个值要写到外层
  const w = input.closest('.rd-rng'); if (w) w.style.setProperty('--v', v);
}

