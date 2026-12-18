/* ---------- 字体诊断：这些族名在这台机器上到底解析成了什么 ---------- */
function famSplit(str) {
  return String(str || '').split(',').map((x) => x.trim().replace(/^["']|["']$/g, '').trim()).filter(Boolean);
}
/* 同一句话渲染后的黑色像素占比，等价于"看起来有多粗" */
function famInk(family) {
  try {
    const c = document.createElement('canvas'); c.width = 420; c.height = 64;
    const g = c.getContext('2d');
    g.fillStyle = '#fff'; g.fillRect(0, 0, 420, 64);
    g.fillStyle = '#000'; g.textBaseline = 'middle'; g.font = '400 36px ' + family;
    g.fillText('永和九年岁在癸丑', 6, 32);
    const d = g.getImageData(0, 0, 420, 64).data;
    let n = 0;
    for (let i = 0; i < d.length; i += 4) if (d[i] < 128) n++;
    return n / 26880 * 100;
  } catch (e) { return -1; }
}
/* 字宽指纹：两个名字排出来宽度完全一致 → 落到同一个物理字体 */
function famPrint(family) {
  try {
    const cv = document.createElement('canvas').getContext('2d');
    const T = 'mmmmmmmmmmlliMMMMWWWW中文测试永和九年';
    const w = (f, fb) => { cv.font = '72px ' + f + ', ' + fb; return Math.round(cv.measureText(T).width * 10) / 10; };
    return w(family, 'serif') + '|' + w(family, 'monospace');
  } catch (e) { return ''; }
}
function fontDiagData() {
  const curKey = String(S.cfg.settings.font || '');
  const base = famSplit((FONTS[curKey] || FONTS.serif).family);
  const curFam = curKey.startsWith('fam:') ? curKey.slice(4) : (customFont(curKey) ? customFont(curKey).family : '');
  const chain = (curFam && base.indexOf(curFam) < 0) ? [curFam].concat(base) : base;
  /* 真实生效的那个：按当前实际写入 --rd-font 的链顺序取第一个能用的 */
  const realChain = famSplit(fontFamilyOf(S.cfg.settings.font));
  const empty = famPrint('"__zhiye_absent__", serif');
  const rows = chain.map((name) => {
    const q = '"' + name.replace(/"/g, '') + '", serif';
    const pr = famPrint(q);
    return { name, ink: famInk(q), pr, real: pr !== empty };
  });
  const cnt = {};
  rows.forEach((r) => { if (r.real) cnt[r.pr] = (cnt[r.pr] || 0) + 1; });
  rows.forEach((r) => { r.dup = !!r.real && cnt[r.pr] > 1; });
  const byName = {};
  rows.forEach((r) => { byName[r.name] = r; });
  const live = realChain.filter((n) => byName[n] && byName[n].real)[0] || realChain[0] || '';
  return { rows, uniq: new Set(rows.filter((r) => r.real).map((r) => r.pr)).size, live };
}
function openFontDiag() {
  const d = fontDiagData();
  const key = S.cfg.settings.font;
  const cur = FONTS[key] || customFont(key);
  const curName = cur ? cur.name : (String(key).startsWith('fam:') ? String(key).slice(4) : String(key));
  const realN = d.rows.filter((r) => r.real).length;
  const maxInk = Math.max.apply(null, d.rows.map((r) => r.ink).concat([0.01]));
  const thin = d.rows.filter((r) => r.real).sort((a, b) => a.ink - b.ink)[0];
  /* 浏览器按书写顺序取第一个能用的，所以链里第一个「本机有」的就是实际生效的那款 */
  const body = `
    <div class="fdiag-sum">当前生效的是 <b>${esc(d.live || curName)}</b>。下面这 <b>${d.rows.length}</b> 个名字里，能真正落到字体的 <b>${realN}</b> 个，互不相同的只有 <b>${d.uniq}</b> 款。${d.uniq > 1 && thin ? `笔画最轻的是 <b>${esc(thin.name)}</b>（${thin.ink.toFixed(2)}%），嫌粗就换它。` : ''}</div>
    <div class="fdiag">${d.rows.map((r, i) => {
      const hit = r.name === d.live;
      const btn = hit
        ? '<button class="btn btn--sm" disabled style="opacity:.5;cursor:default">正在用</button>'
        : (r.real ? `<button class="btn btn--sm" data-ff="${esc(r.name)}">用这个</button>`
          : '<button class="btn btn--sm" disabled style="opacity:.35;cursor:default">用这个</button>');
      return `
      <div class="fdiag-row${r.real ? '' : ' fdiag-off'}${hit ? ' fdiag-hit' : ''}">
        <div class="fdiag-name"><span>${esc(r.name)}</span><small>${hit ? '正在用' : (r.real ? '本机有' : '本机没有，跳过')}</small></div>
        <div class="fdiag-ink"><i style="width:${Math.max(3, Math.min(100, r.ink / maxInk * 100))}%"></i></div>
        <div class="fdiag-num">${r.ink < 0 ? '—' : r.ink.toFixed(2) + '%'}</div>
        <div class="fdiag-act">${r.dup && !hit ? '<em>同款</em>' : ''}${btn}</div>
      </div>`; }).join('')}</div>
    <div class="panel-tip">「%」是同一句「永和九年岁在癸丑」以 36px 渲染后黑色像素的占比，数值越大笔画越重。判「同一款」看的是字宽指纹 —— 两个名字排出来的宽度分毫不差，说明浏览器把它们都指到同一个物理字体，换名字不会有任何变化${d.uniq <= 1 && d.rows.length > 1 ? '。你现在这一串名字就是同一款，所以怎么切都是同一个粗细' : ''}。</div>`;
  Modal.show({
    title: '字体诊断',
    body,
    foot: `<button class="btn btn--ghost" id="fd-reset">恢复默认</button><button class="btn btn--ghost" id="fd-copy">复制结果</button><button class="btn btn--accent" data-close>知道了</button>`,
  });
  $$('[data-ff]', $('#modal-body')).forEach((b) => {
    b.onclick = () => {
      const name = b.dataset.ff;
      const row = d.rows.find((r) => r.name === name);
      S.cfg.settings.font = 'fam:' + name;
      applySettings(); Store.schedule(); Modal.close();
      Toast.show(row && row.dup ? `已切到「${name}」，它和原来那款是同一个字体，笔画不会变` : `已切到「${name}」`);
      if (Reader.panel === 'right') Reader.renderSettings();
    };
  });
  const rst = $('#fd-reset');
  if (rst) rst.onclick = () => {
    S.cfg.settings.font = 'serif';
    applySettings(); Store.schedule(); Modal.close();
    Toast.show('已恢复默认字体链');
    if (Reader.panel === 'right') Reader.renderSettings();
  };
  const cp = $('#fd-copy');
  if (cp) cp.onclick = () => {
    const txt = '纸页 · 字体诊断\n字体键：' + key + '\n\n' + d.rows.map((r) => [r.name, r.ink < 0 ? '-' : r.ink.toFixed(2) + '%', r.pr, r.dup ? '同一款' : ''].join('\t')).join('\n');
    if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(txt).then(() => Toast.show('已复制')).catch(() => Toast.show('这台浏览器不让复制'));
    else Toast.show('这台浏览器不让复制');
  };
}
