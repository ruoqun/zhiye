/* ===================== 自定义字体：文件存本机，不写进配置 ===================== */
const FONT_META = 'font.meta';
const FONT_MAX = 48 * 1024 * 1024;
let CUSTOM_FONTS = [];   // [{ id, name, family, size }]
const customFont = (id) => CUSTOM_FONTS.find((f) => f.id === id) || null;
/* 字体键 → CSS font-family；自定义字体后面永远跟着衬线兜底，缺字有得替 */
function fontFamilyOf(k) {
  /* fam: 是「只用这一款」：前面不再挂整条宋体链，否则点在链里已有的名字等于没切 */
  if (typeof k === 'string' && k.startsWith('fam:')) return `"${k.slice(4).replace(/"/g, '')}", serif`;
  const c = customFont(k);
  if (c) return `"${c.family}", ${FONTS.serif.family}`;
  return (FONTS[k] || FONTS.serif).family;
}
function saveFontMeta() {
  return idb.set(FONT_META, CUSTOM_FONTS.map(({ id, name, family, size }) => ({ id, name, family, size })));
}
/* 启动时把上次导入的字体装回去：先按记录把 font-family 指过去，字体解析完浏览器自己重排 */
async function loadCustomFonts() {
  const meta = await idb.get(FONT_META);
  if (!Array.isArray(meta) || !meta.length) return;
  CUSTOM_FONTS = meta.filter((f) => f && f.id && f.family);
  applySettings();
  for (const f of CUSTOM_FONTS) {
    const blob = await idb.getBig('font.' + f.id);
    if (!blob) continue;
    try { const face = new FontFace(f.family, await blob.arrayBuffer()); await face.load(); document.fonts.add(face); } catch (e) { /* 文件坏了就落回兜底字体 */ }
  }
}
async function importFontFiles(files) {
  const list = [...files].filter(Boolean);
  if (!list.length) return;
  let added = 0, last = null;
  for (const file of list) {
    if (!/\.(ttf|otf|woff2?|ttc)$/i.test(file.name)) { Toast.show(`「${file.name}」不是字体文件`, { icon: 'info' }); continue; }
    if (file.size > FONT_MAX) { Toast.show(`「${file.name}」超过 48MB，先精简字形再导入`, { icon: 'info' }); continue; }
    try {
      const id = 'f' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5);
      const family = 'zjf-' + id;
      const face = new FontFace(family, await file.arrayBuffer());
      await face.load();
      document.fonts.add(face);
      const rec = { id, name: (file.name.replace(/\.[^.]+$/, '').trim().slice(0, 24) || '自定义'), family, size: file.size };
      await idb.set('font.' + id, file);
      CUSTOM_FONTS.push(rec); added++; last = rec;
    } catch (e) { Toast.show(`「${file.name}」解析失败，可能不是有效的字体文件`, { icon: 'info' }); }
  }
  if (added) {
    await saveFontMeta();
    S.cfg.settings.font = last.id; applySettings(); Store.schedule();
    Toast.show(added > 1 ? `已导入 ${added} 个字体，先用「${last.name}」` : `已切换到「${last.name}」`);
  }
  if (Reader.panel === 'right') Reader.renderSettings();
}
async function deleteCustomFont(id) {
  const rec = customFont(id); if (!rec) return;
  CUSTOM_FONTS = CUSTOM_FONTS.filter((f) => f.id !== id);
  await saveFontMeta(); idb.del('font.' + id);
  const kill = []; document.fonts.forEach((f) => { if (String(f.family).replace(/^["']|["']$/g, '') === rec.family) kill.push(f); });
  kill.forEach((f) => document.fonts.delete(f));
  if (S.cfg.settings.font === id) { S.cfg.settings.font = 'serif'; applySettings(); Store.schedule(); }
  if (Reader.panel === 'right') Reader.renderSettings();
  Toast.show(`已删除「${rec.name}」`);
}
