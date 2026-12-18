/* ===================== 自定义纸色（主题） =====================
   内置纸色是 [data-theme] 上的 7 个 CSS 变量，自定义纸色完全同一套：
   一条数据 -> 一条 <style> 规则，不碰引擎。 */
const TH_FIELDS = [['bg', '--rd-bg'], ['fg', '--rd-fg'], ['muted', '--rd-muted'], ['line', '--rd-line'], ['panel', '--rd-panel-bg'], ['btn', '--rd-btn-bg'], ['accent', '--rd-accent']];
const TH_LABELS = { bg: '纸张', fg: '正文', muted: '次要文字', line: '分隔线', panel: '面板', btn: '按钮', accent: '强调色' };
const TH_MAX = 24;
const TH_STYLE_ID = 'th-custom-css';
/* 颜色白名单：只收 #hex / rgb() / hsl() / oklch() 这类。url() 能偷联网，var() 能改别人的变量，
   分号和花括号能逃出声明块——一律拒。 */
function thSafeColor(v) {
  const t = String(v == null ? '' : v).trim();
  if (!t || t.length > 48) return null;
  if (/^#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.test(t)) return t;
  if (/^(?:rgba?|hsla?|oklch|oklab|lab|lch)\([\s\d.,%/+\-a-z]*\)$/i.test(t)) return t.replace(/\s+/g, ' ');
  return null;
}
function thSafeName(v) { return String(v == null ? '' : v).replace(/[\u0000-\u001f<>"'`\\{}]/g, '').trim().slice(0, 16); }
function thSafeId(v) { return String(v == null ? '' : v).replace(/[^a-z0-9-]/gi, '').slice(0, 12); }
function thNorm(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const keys = ['bg', 'fg', 'muted', 'line', 'panel', 'btn', 'accent'];
  const src = raw.colors && typeof raw.colors === 'object' ? raw.colors : raw;
  const colors = {};
  for (const k of keys) { const c = thSafeColor(src[k]); if (!c) return null; colors[k] = c; }
  const d = raw.dark;
  return { name: thSafeName(raw.name || raw.n) || '自定义', dark: d === true || d === 1 || d === '1' || d === 'dark' || d === 'true', colors };
}
/* 每次读配置都过一遍净化：手改坏的 json、别人分享的文件，脏值进不了 CSS */
const customThemes = () => {
  try {
    const raw = Array.isArray(S.cfg.customThemes) ? S.cfg.customThemes : [];
    const out = [];
    for (const t of raw) {
      const n = thNorm(t); if (!n) continue;
      const id = thSafeId(t && t.id); if (!id) continue;
      out.push({ id, name: n.name, dark: n.dark, colors: n.colors });
    }
    return out;
  } catch (e) { return []; }
};
function thToHex(v) {
  try {
    const d = document.createElement('span'); d.style.color = v; d.style.display = 'none';
    document.body.appendChild(d); const c = getComputedStyle(d).color; d.remove();
    const m = c.match(/[\d.]+/g); if (!m || m.length < 3) return '#000000';
    return '#' + m.slice(0, 3).map((x) => Math.max(0, Math.min(255, Math.round(+x))).toString(16).padStart(2, '0')).join('');
  } catch (e) { return '#000000'; }
}
function isDarkTheme(id) { const c = customThemes().find((t) => t.id === id); return c ? !!c.dark : DARK_THEMES.includes(id); }
const allThemes = () => THEMES.concat(customThemes().map((t) => ({ id: t.id, name: t.name, bg: t.colors.bg, custom: true, dark: !!t.dark })));
/* 字重：书内 CSS 常把 body/p 设成 bold（转制的 epub 尤其多），这里在段落级压回去。
   有 !important 时靠 #r-flow .rd-b 的优先级压过书里的 #r-flow{...}。 */
function applyWeight() {
  const s = S.cfg.settings;
  const w = Math.max(300, Math.min(500, Math.round(+s.weight || 400)));
  const force = s.forceWeight !== false;
  let el = document.getElementById('rd-weight');
  if (!el) { el = document.createElement('style'); el.id = 'rd-weight'; }
  const css = `#r-flow .rd-b, #r-flow .rd-bQ, #r-flow .rd-bLi { font-weight: ${w}${force ? ' !important' : ''}; }`;
  if (el.textContent !== css) el.textContent = css;
  // 永远排在书内 CSS 之后：同优先级时后到的赢
  (document.head || document.documentElement).appendChild(el);
}
function injectCustomThemes() {
  const F = [['bg', '--rd-bg'], ['fg', '--rd-fg'], ['muted', '--rd-muted'], ['line', '--rd-line'], ['panel', '--rd-panel-bg'], ['btn', '--rd-btn-bg'], ['accent', '--rd-accent']];
  let el = document.getElementById(TH_STYLE_ID);
  if (!el) { el = document.createElement('style'); el.id = TH_STYLE_ID; (document.head || document.documentElement).appendChild(el); }
  const css = customThemes().map((t) => `[data-theme="${t.id}"] { ${F.map(([k, p]) => `${p}: ${t.colors[k]};`).join(' ')} color-scheme: ${t.dark ? 'dark' : 'light'}; }`).join('\n');
  if (el.textContent !== css) el.textContent = css;
}
function thSaveTheme(id, data) {
  const list = customThemes().slice();
  if (id) {
    const i = list.findIndex((t) => t.id === id);
    if (i < 0) return null;
    list[i] = { id, name: data.name, dark: data.dark, colors: data.colors };
  } else {
    if (list.length >= TH_MAX) { Toast.show(`最多 ${TH_MAX} 个自定义纸色`, { icon: 'info' }); return null; }
    let n = 0, nid = '';
    do { nid = 'c' + (++n); } while (THEMES.some((t) => t.id === nid) || list.some((t) => t.id === nid));
    list.push({ id: nid, name: data.name, dark: data.dark, colors: data.colors }); id = nid;
  }
  S.cfg.customThemes = list;
  Store.schedule(); injectCustomThemes(); applySettings();
  if (Reader.panel === 'right') Reader.renderSettings();
  return id;
}
function thDeleteTheme(id) {
  S.cfg.customThemes = customThemes().filter((t) => t.id !== id);
  if (S.cfg.settings.theme === id) {
    const sk = SKINS.some((x) => x.v === S.cfg.shelf.skin) ? S.cfg.shelf.skin : 'paper';
    S.cfg.settings.theme = SKIN_PAPER[sk][document.documentElement.dataset.mode === 'dark' ? 'dark' : 'light'] || 'paper';
  }
  Store.schedule(); injectCustomThemes(); applySettings();
  if (Reader.panel === 'right') Reader.renderSettings();
}
function thExport() {
  const list = customThemes();
  if (!list.length) { Toast.show('还没有自定义纸色', { icon: 'info' }); return; }
  const data = { app: '纸页', kind: 'themes', ver: 1, themes: list.map((t) => ({ name: t.name, dark: !!t.dark, colors: t.colors })) };
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = '纸页主题.json';
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 8000);
}
async function thImportText(text) {
  let d = null;
  try { d = JSON.parse(String(text || '').replace(/^\uFEFF/, '')); } catch (e) { Toast.show('不是有效的 JSON', { icon: 'info' }); return 0; }
  const arr = Array.isArray(d) ? d : (d && Array.isArray(d.themes) ? d.themes : [d]);
  const list = customThemes().slice(); let ok = 0;
  for (const raw of arr) {
    if (list.length >= TH_MAX) break;
    const n = thNorm(raw); if (!n) continue;
    let i = 0, nid = '';
    do { nid = 'c' + (++i) + Math.random().toString(36).slice(2, 4); } while (THEMES.some((t) => t.id === nid) || list.some((t) => t.id === nid));
    list.push({ id: nid, name: n.name, dark: n.dark, colors: n.colors }); ok++;
  }
  if (ok) { S.cfg.customThemes = list; Store.schedule(); injectCustomThemes(); if (Reader.panel === 'right') Reader.renderSettings(); }
  Toast.show(ok ? `已导入 ${ok} 个纸色` : '没有可用的纸色：颜色只能是 #hex / rgb() / hsl() / oklch()', { icon: 'info' });
  return ok;
}
function openThemeEditor(id) {
  const list = customThemes();
  const ed = id ? list.find((t) => t.id === id) : null;
  const seed = (ed && ed.colors) || { bg: '#f7f5f0', fg: '#2b2622', muted: '#8a8177', line: '#e2dcd2', panel: '#f1ede5', btn: '#e6e0d5', accent: '#b4573f' };
  const rows = TH_FIELDS.map(([k]) => `<div class="set-row" style="margin-top:4px;min-height:30px"><label>${TH_LABELS[k]}</label><input type="color" data-k="${k}" value="${thToHex(seed[k])}"><code style="font-size:11px;color:var(--rd-muted);min-width:62px;text-align:right" data-v="${k}">${esc(seed[k])}</code></div>`).join('');
  const head = list.length ? `<div class="set-group"><h4 style="margin:14px 0 2px">已有的自定义纸色</h4>${list.map((t) => `<div class="set-row" style="margin-top:4px;min-height:30px"><span style="width:20px;height:20px;border-radius:4px;border:1px solid var(--rd-line);flex:none;background:${esc(t.colors.bg)}"></span><span style="flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(t.name)}</span><button class="btn btn--sm" data-tedit="${t.id}" style="margin-left:8px">改</button><button class="btn btn--sm" data-tdel="${t.id}" style="margin-left:6px">删</button></div>`).join('')}</div>` : '';
  const body = `${head}<div class="set-group"><h4 style="margin:14px 0 4px">${ed ? '编辑 · ' + esc(ed.name) : '新建纸色'}</h4>
    <div id="th-preview" style="padding:10px 14px;border-radius:10px;border:1px solid ${esc(seed.line)};background:${esc(seed.bg)};color:${esc(seed.fg)}">
      <div style="font-size:12px;color:${esc(seed.muted)}">次要文字 · 页码 12 / 300</div>
      <div style="font-size:15px;margin-top:4px">正文长这样，读三十页不刺眼。</div>
      <div style="margin-top:8px"><span data-pv="btn" style="display:inline-block;padding:4px 12px;border-radius:8px;font-size:12px;background:${esc(seed.btn)};color:${esc(seed.fg)}">按钮</span> <span data-pv="acc" style="display:inline-block;width:10px;height:10px;border-radius:50%;background:${esc(seed.accent)}"></span></div>
    </div>
    <div class="set-row" style="margin-top:8px;gap:10px"><label>名称</label><input type="text" id="th-name" maxlength="16" value="${esc(ed ? ed.name : '我的纸色')}" style="flex:1;min-width:0;padding:6px 10px;border:1px solid var(--rd-line);border-radius:8px;background:var(--rd-btn-bg);color:var(--rd-fg);font:inherit"><span style="flex:none;font-size:12px;color:var(--rd-muted)">深色</span><button class="t-toggle" id="th-dark" role="switch" data-on="${ed ? !!ed.dark : false}" aria-label="深色纸"><span class="t-toggle-thumb"></span></button></div>
    ${rows}
  </div>`;
  Modal.show({ title: '纸色', body, foot: `<button class="btn btn--ghost" id="th-imp2">导入 JSON</button><button class="btn btn--ghost" id="th-exp">导出</button><button class="btn btn--accent" id="th-save">保存</button>` });
  const readCols = () => { const c = {}; $$('#modal [data-k]').forEach((el) => { c[el.dataset.k] = el.value; }); return c; };
  const paint = () => {
    const c = readCols(); const box = $('#th-preview');
    if (box) {
      box.style.background = c.bg; box.style.color = c.fg; box.style.borderColor = c.line;
      const sm = box.querySelector('div'); if (sm) sm.style.color = c.muted;
      const b = box.querySelector('[data-pv="btn"]'); if (b) { b.style.background = c.btn; b.style.color = c.fg; }
      const a = box.querySelector('[data-pv="acc"]'); if (a) a.style.background = c.accent;
    }
    $$('#modal [data-k]').forEach((el) => { const t = $('#modal [data-v="' + el.dataset.k + '"]'); if (t) t.textContent = el.value; });
  };
  $$('#modal [data-k]').forEach((el) => el.addEventListener('input', paint));
  const dk = $('#th-dark'); if (dk) dk.addEventListener('click', () => { dk.dataset.on = dk.dataset.on === 'true' ? 'false' : 'true'; });
  $$('#modal [data-tedit]').forEach((b) => b.addEventListener('click', () => openThemeEditor(b.dataset.tedit)));
  $$('#modal [data-tdel]').forEach((b) => b.addEventListener('click', () => { thDeleteTheme(b.dataset.tdel); openThemeEditor(); }));
  const pick = $('#th-pick');
  if (pick) pick.onchange = async () => { const f = pick.files && pick.files[0]; pick.value = ''; if (!f) return; const n = await thImportText(await f.text()); if (n) openThemeEditor(); };
  const impBtn = $('#th-imp2'); if (impBtn) impBtn.onclick = () => { if (pick) pick.click(); };
  const expBtn = $('#th-exp'); if (expBtn) expBtn.onclick = () => thExport();
  const save = $('#th-save');
  if (save) save.onclick = () => {
    const raw = { name: $('#th-name').value, dark: $('#th-dark').dataset.on === 'true', colors: readCols() };
    const n = thNorm(raw);
    if (!n) { Toast.show('有颜色不合规，已拦下', { icon: 'info' }); return; }
    const nid = thSaveTheme(ed ? ed.id : '', n);
    if (!nid) return;
    S.cfg.settings.theme = nid; S.cfg.settings.autoTheme = false; applySettings(); Store.schedule();
    Modal.close();
    Toast.show(`已切到「${n.name}」`);
  };
}

const THEMES = [
  { id: 'paper', name: '纸白', bg: '#f7f5f0' }, { id: 'sepia', name: '羊皮纸', bg: '#e8d6b0' }, { id: 'jade', name: '青玉', bg: '#cfe3d0' },
  { id: 'moonwhite', name: '月白', bg: '#eff3f6' },
  { id: 'ink', name: '水墨', bg: '#3b4049' }, { id: 'night', name: '夜读', bg: '#2b2b31' }, { id: 'black', name: '玄黑', bg: '#141414' },
  { id: 'songyan', name: '松烟', bg: '#18241c' }, { id: 'chenxiang', name: '沉香', bg: '#28201a' },
  { id: 'apple-white', name: '白纸', bg: '#ffffff', skin: 'aerial' }, { id: 'apple-slate', name: '深空灰', bg: '#1c1c1e', skin: 'aerial' },
  { id: 'mono-white', name: '纯白', bg: '#ffffff', skin: 'mono' }, { id: 'mono-black', name: '纯黑', bg: '#000000', skin: 'mono' },
];
const DARK_THEMES = ['ink', 'night', 'black', 'songyan', 'chenxiang', 'apple-slate', 'mono-black'];
/* 各皮肤的默认纸色：界面明暗切换、或从别的皮肤切过来时用这套 */
const SKIN_PAPER = {
  paper: { light: 'paper', dark: 'ink' },
  aerial: { light: 'apple-white', dark: 'apple-slate' },
  mono: { light: 'mono-white', dark: 'mono-black' },
};
const themeById = (id) => THEMES.find((t) => t.id === id) || customThemes().find((t) => t.id === id) || THEMES[0];
/* 页边距三档：按屏幕宽度换一套数值，窄屏不再一律压到同一个数（那样三档看起来完全没区别） */
const MARGIN_NAMES = ['窄', '适中', '宽'];
const MARGIN_TIERS = [[560, [16, 26, 40]], [900, [26, 48, 76]], [Infinity, [36, 72, 120]]];
const marginLR = (i) => (MARGIN_TIERS.find(([w]) => innerWidth < w) || MARGIN_TIERS[2])[1][clamp(i | 0, 0, 2)];
/* 自定义：t/b 是与上下栏之间的留白，l/r 是左右边距 */
const M4_DEFAULTS = { t: 12, b: 14, l: 72, r: 72 };
const m4Now = () => ({ ...M4_DEFAULTS, ...(S.cfg.settings.m4 || {}) });
const TOP_BAR_H = 52;

