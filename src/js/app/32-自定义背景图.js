/* ===================== 自定义背景图：图片存本机，设置里只留一个 id ===================== */
const BG_MAX_EDGE = 2560;
let _bgUrl = '', _bgId = '';
/* 透明度 / 饱和度 / 方向 / 模糊随时可调；只有换图才去 IndexedDB 读一次 */
async function applyBgImage() {
  const s = S.cfg.settings, el = $('#r-bgimg'); if (!el) return;
  const id = s.bgId || '';
  el.style.setProperty('--rd-bgimg-a', id ? s.bgAlpha : 0);
  el.style.setProperty('--rd-bgimg-s', clamp(+s.bgSat || 0, 0, 200) + '%');
  /* 背景层活在阅读器的局部坐标系里，所以先按「屏幕方向」拿到本地宽高，
     再按图片自己的方向把宽高互换——转 90 度时用一块横过来的画布去盖竖着的画面，
     直接转一个铺满的层四角会露底 */
  const rot = normRot(s.rot), swap = rot % 180 !== 0;
  const fw = swap ? innerHeight : innerWidth, fh = swap ? innerWidth : innerHeight;
  const b = normRot(s.bgRot || 0), bswap = b % 180 !== 0;
  const w = Math.max(1, bswap ? fh : fw), h = Math.max(1, bswap ? fw : fh);
  el.style.setProperty('--rd-bgimg-w', w + 'px');
  el.style.setProperty('--rd-bgimg-h', h + 'px');
  el.style.setProperty('--rd-bgimg-r', b + 'deg');
  // 模糊会让四周淡出，放大一点点把淡边推到画面外面
  const blur = clamp(+s.bgBlur || 0, 0, 60);
  el.style.setProperty('--rd-bgimg-b', blur + 'px');
  el.style.setProperty('--rd-bgimg-z', (1 + (blur * 3) / Math.min(w, h)).toFixed(4));
  if (id === _bgId) return;
  if (_bgUrl) { URL.revokeObjectURL(_bgUrl); _bgUrl = ''; }
  _bgId = id;
  if (!id) { el.style.backgroundImage = 'none'; return; }
  const blob = await idb.getBig('bgimg.' + id);
  if (!blob || _bgId !== id) return;
  _bgUrl = URL.createObjectURL(blob);
  el.style.backgroundImage = 'url("' + _bgUrl + '")';
}
function dropBgImage(id) {
  if (id) idb.del('bgimg.' + id);
  if (_bgUrl) { URL.revokeObjectURL(_bgUrl); _bgUrl = ''; }
  _bgId = '';
  const el = $('#r-bgimg'); if (el) { el.style.backgroundImage = 'none'; el.style.setProperty('--rd-bgimg-a', 0); }
}
async function importBgImage(file) {
  if (!file) return;
  if (!/^image\//.test(file.type)) { Toast.show('这不是图片文件', { icon: 'info' }); return; }
  let bmp = null;
  try {
    bmp = await createImageBitmap(file);
    // 手机随手拍的原图动辄 4000px / 8MB，先缩到最长边 2560 再存，翻页时才不卡
    const k = Math.min(1, BG_MAX_EDGE / Math.max(bmp.width, bmp.height));
    const w = Math.max(1, Math.round(bmp.width * k)), h = Math.max(1, Math.round(bmp.height * k));
    const cv = document.createElement('canvas'); cv.width = w; cv.height = h;
    cv.getContext('2d').drawImage(bmp, 0, 0, w, h);
    // 有透明通道的留成 webp，照片类用 jpeg 更小
    const keepAlpha = /png|webp|gif|avif/i.test(file.type);
    const blob = await new Promise((res) => cv.toBlob(res, keepAlpha ? 'image/webp' : 'image/jpeg', 0.86))
      || await new Promise((res) => cv.toBlob(res, 'image/jpeg', 0.86));
    if (!blob) throw new Error('encode');
    const id = 'g' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5);
    if (!(await idb.set('bgimg.' + id, blob))) throw new Error('idb');
    const old = S.cfg.settings.bgId;
    S.cfg.settings.bgId = id;
    _bgId = '';
    if (old) idb.del('bgimg.' + old);
    await applyBgImage(); Store.schedule();
    if (Reader.panel === 'right') Reader.renderSettings();
    Toast.show('背景图已导入');
  } catch (e) {
    Toast.show('这张图读不出来，换一张试试', { icon: 'info' });
  } finally { if (bmp && bmp.close) bmp.close(); }
}

