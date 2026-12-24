/* ===================== 排版配置码 =====================
   形状：Z<格式版本><主体 base36><校验 2 位>
   字段按「格式版本自己的表」打进位流。所以：
   - 以后加字段 → 新开一个版本号（Z3），老码继续按 Z2 的表解，没有的字段走默认值；
   - 以后调字段顺序 → 同上，老码不受影响；
   - 表一旦发布就冻结，只许在后面追加新版本，不许改老版本。
   字体和纸色存的是「冻结的序号」，不跟着 FONTS / THEMES 的书写顺序走，
   免得哪天插一个字体，所有老码整体错位。 */
const CODE_VER = 4;
const FONT_V2 = ['serif', 'sans', 'kai', 'fang', 'wenkai', 'song'];
const THEME_V2 = ['paper', 'sepia', 'jade', 'moonwhite', 'ink', 'night', 'black', 'songyan', 'chenxiang', 'apple-white', 'apple-slate', 'mono-white', 'mono-black'];
/* [名字, 位数, 转整数, 转回来] */
/* 排版分享码的表。每行 = [字段名, 位宽, 编码, 解码]：
   编码把真实值压成一个整数（先钳到合法区间，再减去下界，得到 0 起的偏移），解码反过来。
   为什么不用 JSON：码要短到能口述、能贴进评论，24 个字段全塞进去只要 20 来个字符。
   三条硬规则：
     ① 一张表一旦发出去，字段的顺序与位宽就锁死——老码靠位置解析，动一格全部错位
     ② 要加字段只能新开一版（CODE_VER +1），把旧表原样展开再在末尾追加，见下面的 PACK_V3
     ③ 位宽按「量化后的档位数」定：字号 13~32 共 20 档 → 5 位够（32 格），别按十进制位数估 */
const PACK_V2 = [
  ['rot', 2, (v) => normRot(v) / 90, (n) => n * 90],
  ['font', 3, (v) => Math.max(0, FONT_V2.indexOf(v)), (n) => FONT_V2[n] || 'serif'],
  ['size', 5, (v) => Math.round(clamp(v, 13, 32)) - 13, (n) => n + 13],
  ['lh', 5, (v) => Math.round((clamp(+v, 1.3, 2.6) - 1.3) / 0.05), (n) => +(1.3 + n * 0.05).toFixed(2)],
  ['ls', 5, (v) => Math.round(clamp(+v, 0, 0.2) / 0.01), (n) => +(n / 100).toFixed(2)],
  ['pp', 5, (v) => Math.round(clamp(+v, 0, 2) / 0.1), (n) => +(n / 10).toFixed(1)],
  ['indent', 2, (v) => (v === 0 ? 0 : v === 4 ? 2 : 1), (n) => (n === 0 ? 0 : n === 2 ? 4 : 2)],
  ['textAlpha', 5, (v) => Math.round((clamp(+v, 20, 100) - 20) / 5), (n) => 20 + n * 5],
  ['margin', 2, (v) => clamp(v | 0, 0, 3), (n) => n],
  ['mode', 1, (v) => (v === 'scroll' ? 1 : 0), (n) => (n ? 'scroll' : 'page')],
  ['twoCol', 1, (v) => (v ? 1 : 0), (n) => !!n],
  ['anim', 1, (v) => (v === 'none' ? 1 : 0), (n) => (n ? 'none' : 'slide')],
  ['glass', 1, (v) => (v ? 1 : 0), (n) => !!n],
  ['rule', 1, (v) => (v ? 1 : 0), (n) => !!n],
  ['ruleStyle', 1, (v) => (v === 'dash' ? 1 : 0), (n) => (n ? 'dash' : 'solid')],
  ['ruleW', 2, (v) => Math.round(clamp(+v, 1, 3)) - 1, (n) => n + 1],
  ['ruleOff', 6, (v) => Math.round(clamp(+v, -24, 24)) + 24, (n) => n - 24],
  ['ruleDash', 5, (v) => Math.round(clamp(+v, 2, 20)) - 2, (n) => n + 2],
  ['ruleGap', 5, (v) => Math.round(clamp(+v, 2, 20)) - 2, (n) => n + 2],
  ['ruleAlpha', 6, (v) => Math.round(clamp(Math.round(+v * 100), 5, 60)) - 5, (n) => (n + 5) / 100],
  ['theme', 4, (v) => Math.max(0, THEME_V2.indexOf(v)), (n) => THEME_V2[n] || 'paper'],
  ['bgAlpha', 5, (v) => Math.round((clamp(Math.round(+v * 100), 5, 100) - 5) / 5), (n) => (5 + n * 5) / 100],
  ['bgSat', 5, (v) => Math.round(clamp(+v, 0, 200) / 10), (n) => n * 10],
];
const M4_KEYS = ['t', 'b', 'l', 'r'];
/* Z3 = Z2 的字段原样保留（顺序、位宽一个都不动），只在末尾追加新字段。
   这样 Z2 的老码永远还能读，Z3 的码在老版本页面里会被明确拒绝（不认识第 3 版） */
const PACK_V3 = [...PACK_V2,
  ['vtext', 1, (v) => (v ? 1 : 0), (n) => (n ? 1 : 0)],
  ['bgRot', 2, (v) => normRot(v) / 90, (n) => n * 90],
  ['bgBlur', 6, (v) => Math.round(clamp(+v, 0, 60)), (n) => n],
];
/* 翻页过渡的四种。V4 只多一个 2 位的 animKind：
   老的 anim 那 1 位仍然按「有没有动画」写，V2/V3 生成的码照旧能读，
   读进 V4 时 animKind 排在 anim 之后，会把 anim 覆盖成真正的种类 */
const ANIM_KINDS = ['none', 'slide', 'fade', 'shade'];
const PACK_V4 = [...PACK_V3,
  ['animKind', 2, (v) => Math.max(0, ANIM_KINDS.indexOf(v || 'slide')), (n) => ANIM_KINDS[n] || 'slide'],
];
const PACK = { 2: { fields: PACK_V2, m4: 8 }, 3: { fields: PACK_V3, m4: 8 }, 4: { fields: PACK_V4, m4: 8 } };
/* 总位数：各字段位宽之和，自定义四边距时再加 4×8 位。
   36 进制是「0-9 + a-z」，一位能装 log2(36) ≈ 5.17 位，所以字符数 = ceil(总位数 / 5.17) */
const bitsOfPack = (ver, withM4) => PACK[ver].fields.reduce((n, f) => n + f[1], 0) + (withM4 ? M4_KEYS.length * PACK[ver].m4 : 0);
const charsFor = (bits) => Math.ceil(bits / Math.log2(36));
/* 两位校验码：按位置加权求和，只为挡住「少抄一个字符 / 抄错一个字符」。
   不追求纠错能力，改了它等于作废旧码，别动 */
function codeCheck(body) {
  let sum = 0; for (let i = 0; i < body.length; i++) sum = (sum + (parseInt(body[i], 36) + 1) * (i % 7 + 1)) % 1296;
  return sum.toString(36).toUpperCase().padStart(2, '0');
}
function codeOf(s) {
  const bits = []; const put = (v, n) => { for (let i = n - 1; i >= 0; i--) bits.push((v >> i) & 1); };
  for (const [name, n, to] of PACK[CODE_VER].fields) put(to(s[name], s), n);
  const custom = clamp(s.margin | 0, 0, 3) === 3;
  if (custom) { const m4 = m4Now(); for (const k of M4_KEYS) put(clamp(Math.round(+m4[k] || 0), 0, 200), 8); }
  let v = 0n; for (const b of bits) v = (v << 1n) | BigInt(b);
  const body = v.toString(36).toUpperCase().padStart(charsFor(bits.length), '0');
  return 'Z' + CODE_VER + body + codeCheck(body);
}
/* 解不出来就返回 { err }，绝不让半套配置生效 */
function readCode(input) {
  const raw = String(input == null ? '' : input).trim().toUpperCase().replace(/\s+/g, '');
  if (!raw) return { err: '框里还没有配置码' };
  const m = /^Z(\d)([0-9A-Z]+)$/.exec(raw);
  if (!m) return { err: '这不像配置码：应该以 Z 开头，后面只有数字和大写字母' };
  const ver = +m[1];
  if (!PACK[ver]) return { err: `不认识第 ${ver} 版配置码，可能是更新版本生成的` };
  const all = m[2];
  if (all.length < 4) return { err: '配置码太短，估计被截断了' };
  const body = all.slice(0, -2), ck = all.slice(-2);
  if (codeCheck(body) !== ck) return { err: '校验对不上，可能抄漏或改错了一个字符' };
  const base = charsFor(bitsOfPack(ver, false)), full = charsFor(bitsOfPack(ver, true));
  if (body.length !== base && body.length !== full) return { err: `位数不对（${body.length} 位，应该是 ${base} 或 ${full} 位）` };
  const total = body.length === full ? bitsOfPack(ver, true) : bitsOfPack(ver, false);
  let v = 0n; for (const ch of body) v = v * 36n + BigInt(parseInt(ch, 36));
  const bs = v.toString(2).padStart(total, '0');
  let p = 0; const take = (n) => { const x = parseInt(bs.slice(p, p + n), 2); p += n; return x; };
  const patch = {};
  for (const [name, n, , from] of PACK[ver].fields) patch[name] = from(take(n));
  let m4 = null;
  if (patch.margin === 3 && body.length === full) { m4 = {}; for (const k of M4_KEYS) m4[k] = clamp(take(PACK[ver].m4), 0, 200); }
  return { patch, m4, ver };
}
/* 设置一变码就变；正在往框里粘码的时候不要冲掉用户输入 */
function syncCodeField() {
  const el = $('#cfg-code'); if (!el || document.activeElement === el) return;
  const v = codeOf(S.cfg.settings); if (el.value !== v) el.value = v;
}

const S = {
  cfg: JSON.parse(JSON.stringify(DEFAULTS)),
  books: new Map(), dir: null, dirName: '', pendingDir: null, writable: false, source: null, files: null,
  srcs: [], srcSeq: 0, filesSaved: true, broken: 0, persist: 'unknown',
  query: '', scanning: false, indexing: false, readTimer: 0, cfgReady: false, modeSeen: null, snapAt: 0,
  cwd: '', colId: null, tag: null, page: 1, pageKey: '', dups: [],
  fs: { q: '', seq: 0, status: 'idle', running: false, done: 0, total: 0, hits: 0, skipped: 0, skips: [], books: new Map(), expanded: new Set() },
};
