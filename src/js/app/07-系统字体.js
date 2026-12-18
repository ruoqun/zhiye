/* ---------- 系统字体：Chrome / Edge 的 Local Font Access ---------- */
const canLocalFonts = () => 'queryLocalFonts' in window;
/* 接口给的是字体内部的英文族名，中文系统里也照样返回 SimSun 这种，列出来认不出，补一份中文名 */
const FONT_ALIAS = {
  SimSun: '宋体', NSimSun: '新宋体', SimHei: '黑体', KaiTi: '楷体', FangSong: '仿宋', STKaiti: '华文楷体', STSong: '华文宋体',
  'Microsoft YaHei': '微软雅黑', 'Microsoft YaHei UI': '微软雅黑 UI', DengXian: '等线', 'Microsoft JhengHei': '微软正黑体', 'Microsoft JhengHei UI': '微软正黑体 UI',
  'Noto Sans SC': '思源黑体', 'Noto Serif SC': '思源宋体', 'Source Han Sans SC': '思源黑体', 'Source Han Serif SC': '思源宋体',
  'PingFang SC': '苹方', 'Hiragino Sans GB': '冬青黑体', 'MS Gothic': 'MS 哥特', 'Yu Gothic': '游黑体', 'Malgun Gothic': '韩文黑体',
};
const sysFontLabel = (family) => (FONT_ALIAS[family] ? FONT_ALIAS[family] + ' ' + family : family);
async function openSystemFonts() {
  if (!canLocalFonts()) { Toast.show('这个浏览器不支持读取系统字体，用「＋ 自定义」选字体文件吧', { icon: 'info' }); return; }
  let fonts = [];
  try { fonts = await window.queryLocalFonts(); }
  catch (e) { Toast.show(e && e.name === 'NotAllowedError' ? '没有获得读取本机字体的权限' : ('读不到系统字体：' + ((e && (e.message || e.name)) || '未知错误')), { icon: 'info' }); return; }
  // 同一个字族往往有好几个字重，只留一条
  const seen = new Map();
  for (const f of fonts) if (f && f.family && !seen.has(f.family)) seen.set(f.family, f);
  const list = [...seen.values()].sort((a, b) => sysFontLabel(a.family).localeCompare(sysFontLabel(b.family), 'zh-Hans-CN'));
  if (!list.length) { Toast.show('系统里没有读到字体', { icon: 'info' }); return; }
  const row = (f, i) => `<button class="sys-item" data-si="${i}">${esc(sysFontLabel(f.family))}</button>`;
  Modal.show({
    title: '系统字体',
    body: `<div class="sys-fonts">
      <input class="field" id="sys-q" placeholder="搜索字体名，共 ${list.length} 个">
      <div class="sys-list" id="sys-list">${list.map(row).join('')}</div>
      <p class="hint">列表来自这台电脑已安装的字体。选中后会把字体复制一份存到本机，下次打开直接用，不再需要授权。</p>
    </div>`,
    foot: `<button class="btn btn--ghost" data-act="sys-cancel">取消</button>`,
  });
  const box = $('#sys-list'); const q = $('#sys-q');
  const paint = () => {
    const k = q.value.trim().toLowerCase();
    const hit = list.map((f, i) => [f, i]).filter(([f]) => !k || sysFontLabel(f.family).toLowerCase().includes(k));
    box.innerHTML = hit.length ? hit.map(([f, i]) => row(f, i)).join('') : `<div class="sys-empty">没有匹配的字体</div>`;
  };
  q.addEventListener('input', paint);
  box.addEventListener('click', (e) => { const b = e.target.closest('[data-si]'); if (b) addSystemFont(list[+b.dataset.si]); });
  $('[data-act="sys-cancel"]', $('#modal')).onclick = () => Modal.close();
}
async function addSystemFont(fd) {
  const dup = CUSTOM_FONTS.find((f) => f.sys === fd.family);
  if (dup) { S.cfg.settings.font = dup.id; applySettings(); Store.schedule(); Modal.close(); Toast.show(`已切换到「${dup.name}」`); if (Reader.panel === 'right') Reader.renderSettings(); return; }
  try {
    const blob = await fd.blob();
    const id = 'f' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5);
    const family = 'zjf-' + id;
    const face = new FontFace(family, await blob.arrayBuffer());
    await face.load();
    document.fonts.add(face);
    const rec = { id, name: FONT_ALIAS[fd.family] || fd.family, family, size: blob.size, sys: fd.family };
    await idb.set('font.' + id, blob);
    CUSTOM_FONTS.push(rec); await saveFontMeta();
    S.cfg.settings.font = id; applySettings(); Store.schedule();
    Modal.close();
    Toast.show(`已切换到「${rec.name}」`);
    if (Reader.panel === 'right') Reader.renderSettings();
  } catch (e) { Toast.show('这个字体读不出来，换一个试试', { icon: 'info' }); }
}

