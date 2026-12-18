/* ---------- 行线：按行高生成一张能横向拼、纵向重复的 SVG 贴图 ---------- */
let _ruleCv = null;
function ruleInk(alpha) {
  // SVG 是独立文档，拿不到 CSS 变量，所以把 --rd-fg 先丢进 canvas 转成 rgb
  const fg = getComputedStyle($('#reader')).getPropertyValue('--rd-fg').trim();
  try {
    _ruleCv = _ruleCv || document.createElement('canvas').getContext('2d');
    const c = _ruleCv; c.clearRect(0, 0, 1, 1);
    c.fillStyle = 'rgba(128,128,128,1)';           // 兜底：颜色解析失败也不会画成一团黑
    if (fg) c.fillStyle = fg;
    c.fillRect(0, 0, 1, 1);
    const d = c.getImageData(0, 0, 1, 1).data;
    return `rgba(${d[0]},${d[1]},${d[2]},${+alpha.toFixed(3)})`;
  } catch (e) { return `rgba(128,128,128,${alpha})`; }
}
/* 偏移读数：正数往下、负数往上，0 是贴着行底 */
const ruleOffLabel = (v) => { const n = Math.round(+v || 0); return n > 0 ? '下 ' + n + 'px' : n < 0 ? '上 ' + (-n) + 'px' : '贴行底'; };
function applyRule() {
  const s = S.cfg.settings, r = $('#reader');
  // 竖排时不画行线：那套贴图是按「行高」平铺的横线，竖排里「行」变成竖列，
  // 横线会横穿每一列的文字。面板里也把开关置灰说明，不做竖线版
  const vtext = !!s.vtext && s.mode !== 'scroll';
  r.dataset.rule = (s.rule && !vtext) ? '1' : '0';
  if (!s.rule || vtext) return;
  // 行高用和 line-height 同一个乘式：浏览器逐行推进也是 size×lh，几十行下来不会累积偏差
  const step = s.size * s.lh;
  const w = clamp(s.ruleW, 1, 4);
  const off = clamp(s.ruleOff, -24, 24);           // 正 = 从行底往下挪，负 = 往上挪
  const dashed = s.ruleStyle === 'dash';
  const dash = dashed ? clamp(s.ruleDash, 2, 24) : 0;
  const gap = dashed ? clamp(s.ruleGap, 2, 24) : 0;
  const pw = dashed ? dash + gap : 2;              // 实线用 2px 小条横向无缝拼满
  const ink = ruleInk(s.ruleAlpha);
  /* 贴图的平铺周期就是行高，线只能活在这一格画布里。往下挪会越过行底、被画布裁掉，
     所以按周期取模——平铺之后，偏移一个整周期和不偏移看到的是同一根线。
     线正好压在格子边界上时再补一段到对面，跨边界的那截才不会缺 */
  const y = (((step - w + off) % step) + step) % step;   // 线顶 = 行底 + 偏移 - 线宽
  const bar = (yy) => `<rect x='0' y='${yy.toFixed(2)}' width='${dashed ? dash : pw}' height='${w}' fill='${ink}'/>`;
  const bars = bar(y) + (y + w > step + 1e-6 ? bar(y - step) : '');
  const svg = `<svg xmlns='http://www.w3.org/2000/svg' width='${pw}' height='${step.toFixed(2)}'>${bars}</svg>`;
  r.style.setProperty('--rd-rule-img', `url("data:image/svg+xml,${encodeURIComponent(svg)}")`);
  r.style.setProperty('--rd-rule-pw', pw + 'px');
  r.style.setProperty('--rd-rule-step', step.toFixed(2) + 'px');
}

