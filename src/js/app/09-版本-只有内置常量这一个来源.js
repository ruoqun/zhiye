/* ---------- 版本：只有内置常量这一个来源 ---------- */
const REPO = 'ruoqun/zhiye';                     // 纸页自己的仓库（fork 自纸湖，但这里是它的家）
const REPO_URL = 'https://github.com/' + REPO;
const APP_VER = '2.32.3';   // 唯一来源：改版本号只改这里 + 页脚文本 + CHANGELOG 首条
const verText = () => 'v' + APP_VER;
/* 界面上的 [data-ver] 全是纯文本（页脚一个 span、设置里一个按钮），不指向任何外部地址。
   以前这里会把版本号链到上游仓库的 releases —— 纸页是本地 fork，点下去却在别人的项目里，
   身份是错位的；上游署名放在文件头的 AGPL 标注里，不放在这个按钮上。 */
function applyVersion() {
  document.querySelectorAll('[data-ver]').forEach((el) => { el.textContent = verText(); });
}
/* 浏览器能力：纸页的配色和划词高亮靠三样较新的 CSS 特性，最低 Chrome 111 / Safari 16.2 / Firefox 113。
   （整站可运行的下限还要看解压：EPUB 依赖 DecompressionStream，Safari 要到 16.4，见 README 兼容性表。）
   旧一点的内核不会报错，只会「悄悄变素」—— 强调色回落成灰、高亮整块不显示，
   用户容易以为是软件本身素。这里只做检测并把结果写进设置，一条渲染路径都不改。 */
const CAP = (() => {
  const ok = (prop, val) => { try { return CSS.supports(prop, val); } catch (e) { return false; } };
  const colorMix = ok('color', 'color-mix(in oklch, red, blue)');
  const oklch = ok('color', 'oklch(0.5 0.1 200)');
  const highlight = !!(window.Highlight && CSS.highlights);
  const miss = [];
  if (!colorMix) miss.push('color-mix');
  if (!oklch) miss.push('oklch');
  if (!highlight) miss.push('CSS 高亮');
  return { colorMix, oklch, highlight, miss, ok: !miss.length };
})();
const LEGACY_IDENTITY = { seal: '纸', name: '纸间', sub: '本地 EPUB 阅读器', title: '' };
/* 默认阅读模式：窄屏和触屏默认上下滚动（在手机上左右分页一页没几个字），桌面保留左右分页。
   只在没有历史存档时生效，用过的人上次选的模式会把它盖掉 */
const DEFAULT_MODE = (() => {
  try { return matchMedia('(max-width: 760px), (pointer: coarse) and (max-width: 1100px)').matches ? 'scroll' : 'page'; }
  catch (e) { return 'page'; }
})();
/* 配置的根：S.cfg 就是这个形状，落盘成 zhiye/阅读器配置.json。
   改动守则：新增字段必须在这里给默认值，否则老配置读进来是 undefined，
   下游某个 +1 之类的地方就会变成 NaN 并一路写回文件。
     identity 印章/名称/副标题        settings 排版（字号、行距、字体、模式、皮肤…）
     shelf    书架视图与排序          collections 合集规则
     tags     标签（同时生成同名合集）  rules 过滤规则 + ruleOn 规则开关（按书 id）
     lastBook 上次读的书（启动时问一句要不要接着读）
     stats    阅读统计（总计 / 按天 / 按书）        books 按书的数据（进度、书签、书摘、高亮、折叠态）
     hidden   用户移出书架的书（文件还在原处，只是不显示） */
const DEFAULTS = {
  version: 1, app: '纸页', identity: { ...IDENTITY_DEFAULTS },
  settings: { bookCss: true, theme: 'paper', font: 'serif', size: 18, lh: 1.9, ls: 0, pp: 0.9, margin: 2, mode: DEFAULT_MODE, anim: 'slide', ttsRate: 1, autoSec: 8, wheel: true, tapZone: true, autoTheme: true, glass: false, twoCol: false, rule: false, ruleStyle: 'solid', ruleW: 1, ruleDash: 6, ruleGap: 6, ruleAlpha: 0.18, ruleOff: -6, ruleOffVer: 2, textAlpha: 100, bgId: '', bgAlpha: 0.35, bgSat: 100, bgRot: 0, bgBlur: 0, rot: 0, indent: 2, vtext: 0, weight: 400, forceWeight: true, askRestart: true },
  shelf: { view: 'grid', sort: 'recent', filter: 'all', scope: 'all', theme: 'auto', skin: 'paper', mode: 'book', perPage: 200, titleStrip: '【】「」《》', fullWidth: false },
  collections: [],
  tags: [],
  rules: [],
  ruleOn: {},
  lastBook: null,
  stats: { ms: 0, chars: 0, days: {}, books: {} },   // 阅读统计：总计 / 按天 / 按书
  dupIgnore: [],                                     // 用户选过「都留着」的重复组指纹，不再提示
  books: {},
  hidden: [],   // 用户主动「移出书架」的书（文件还在原处，只是不显示）
};
const FONTS = {
  serif: { name: '宋体', family: '"Songti SC","STSong","SimSun","NSimSun","宋体",serif' },
  /* v2.9.6 曾把宋体档改名思源宋体、另立 song 档；现已退回，song 保留成隐藏别名，
     老配置里存的 font:'song' 和旧排版码的第 6 号仍然落在这里，不会变成没选中 */
  song: { name: '宋体', hide: true, family: '"Songti SC","STSong","SimSun","NSimSun","宋体",serif' },
  sans: { name: '黑体', family: '"PingFang SC","HarmonyOS Sans SC","MiSans","Microsoft YaHei","Noto Sans CJK SC","Source Han Sans SC",sans-serif' },
  kai: { name: '楷体', family: '"Kaiti SC","STKaiti","KaiTi","楷体",serif' },
  fang: { name: '仿宋', family: '"FangSong","STFangsong","FangSong_GB2312",仿宋,serif' },
  wenkai: { name: '文楷', family: '"LXGW WenKai","LXGW WenKai Screen","LXGW WenKai GB","Kaiti SC","KaiTi",serif' },
};
/* skin 字段表示「只在对应皮肤下出现」：皮肤换了之后这类主题没有意义，会回落到该皮肤默认 */

