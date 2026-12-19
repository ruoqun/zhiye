/* ===================== 阅读统计 =====================
   只存三样：总计、按天、按书。连续天数不单独存，从 days 的键现推——
   存下来就会遇到「改过系统时间之后怎么都对不上」。
   时长由阅读器的 15 秒心跳累加，两分钟没操作过的那一跳不算（挂机不计）。 */
const Stats = {
  data() {
    const d = (S.cfg.stats && typeof S.cfg.stats === 'object') ? S.cfg.stats : (S.cfg.stats = {});
    d.ms = +d.ms || 0; d.chars = +d.chars || 0;
    if (!d.days || typeof d.days !== 'object') d.days = {};
    if (!d.books || typeof d.books !== 'object') d.books = {};
    return d;
  },
  key(ts = Date.now()) {
    const t = new Date(ts);
    return t.getFullYear() + '-' + String(t.getMonth() + 1).padStart(2, '0') + '-' + String(t.getDate()).padStart(2, '0');
  },
  /* 按天记录只留最近两年，再往前的按月折成一条：总计不丢、十年后的体积也不会涨到 260 KB
     （它每次翻页都跟着整份配置写盘）。streak 最多数到两年，够用。
     两年 + 30 天的缓冲，避免每天进来都排序一遍 */
  prune(keep = 730) {
    const d = this.data(); const ks = Object.keys(d.days);
    if (ks.length <= keep + 30) return;
    ks.sort();
    if (!d.months || typeof d.months !== 'object') d.months = {};
    for (let i = 0, cut = ks.length - keep; i < cut; i++) {
      const k = ks[i]; const v = d.days[k] || {}; const m = k.slice(0, 7);
      const t = d.months[m] || (d.months[m] = { ms: 0, chars: 0 });
      t.ms += +v.ms || 0; t.chars += +v.chars || 0;
      delete d.days[k];
    }
  },
  /* 记一笔。时长与字数分开记：只翻页不读（扫一眼就跳章）时长会虚高，所以才靠下面的挂机过滤；
     字数则是从「绝对位置差」来的，读得快慢不影响准确度。
     chars 允许为负（往回翻时位置变小），但调用方已经把单次跳变超过两万字的丢弃了 */
  add(bookId, ms, chars) {
    if (!(ms > 0)) return;
    const d = this.data(); const k = this.key();
    const day = d.days[k] || (d.days[k] = { ms: 0, chars: 0 });
    day.ms += ms; d.ms += ms;
    if (chars > 0) { day.chars += chars; d.chars += chars; }
    if (bookId) {
      const b = d.books[bookId] || (d.books[bookId] = { ms: 0, chars: 0, opens: 0, last: 0 });
      b.ms += ms; if (chars > 0) b.chars += chars; b.last = Date.now();
    }
    this.prune();
    Store.schedule();
  },
  open(bookId) {
    const d = this.data();
    const b = d.books[bookId] || (d.books[bookId] = { ms: 0, chars: 0, opens: 0, last: 0 });
    b.opens = (b.opens || 0) + 1; b.last = Date.now(); Store.schedule();
  },
  today() { const d = this.data(); return d.days[this.key()] || { ms: 0, chars: 0 }; },
  recent(n = 7) {
    const d = this.data(); const out = []; const t = new Date();
    const wd = ['日', '一', '二', '三', '四', '五', '六'];
    for (let i = n - 1; i >= 0; i--) {
      const x = new Date(t.getFullYear(), t.getMonth(), t.getDate() - i);
      const k = this.key(x); const v = d.days[k];
      out.push({ k, ms: v ? v.ms : 0, w: wd[x.getDay()], today: i === 0 });
    }
    return out;
  },
  streak() {
    const d = this.data(); let n = 0; const t = new Date();
    // 今天还没读不算断：从昨天开始往回数
    const tk = this.key(t);
    if (!(d.days[tk] && d.days[tk].ms > 0)) t.setDate(t.getDate() - 1);
    for (let i = 0; i < 3650; i++) {
      const v = d.days[this.key(t)];
      if (!v || !(v.ms > 0)) break;
      n++; t.setDate(t.getDate() - 1);
    }
    return n;
  },
  speed() { const d = this.data(); return d.ms > 60000 ? Math.round(d.chars / (d.ms / 60000)) : 0; },
  topBooks(n = 3) {
    const d = this.data();
    return Object.keys(d.books).map((id) => ({ id, ...d.books[id] })).filter((x) => (x.ms || 0) > 30000).sort((a, b) => b.ms - a.ms).slice(0, n);
  },
};
/* 更新日志：设置里点版本号弹这一段。发新版时在最前面加一条就行 */
const CHANGELOG = [
  ['2.29.3', '收藏的心会填满了', '收藏后图标从描边变实心，不只换个底色：.rbtn.is-on .ic { fill: currentColor }，复用 .ic--fill 那条既有路径，没有新增 JS'],
  ['2.29.2', '不联网这回是真生效了', 'Content-Security-Policy 之前被粘进了 EPUB 解析的注释里、页面头其实没有，等于没装；移回 <head> 并放行 blob:（插图另存要 fetch 原图，写 none 会把它拦死）。另修：包内绝对路径 /OEBPS/x 曾被解成 OEBPS/text/OEBPS/x，一条永远通过的假断言去掉并补了严格值，书内 CSS 扫描跳过引号里的花括号'],
  ['2.29.1', '分栏和滚动不再各说各的', '在上下滚动里点双栏，自动切回左右分页再排两栏；反过来切到上下滚动，分栏一起回到单栏。菜单、底栏页码、设置里的按压态都跟着变，不会出现「写着双栏、实际单栏」'],
  ['2.29.0', '翻页有了四种过法', '「翻页过渡动画」这个开关换成「无 / 平移 / 淡变 / 翻影」四选一：淡变是墨色先淡下去再亮起来，翻影是一条柔边暗带扫过版心、页在它最浓时换掉。三种都只动自己这一层，不重排。配置码跟着升到 V4（老码照旧能读）'],
  ['2.28.9', '「双栏」真的会排两栏了', '有的浏览器（系统缩放 125%/150% 时最容易）把「可用宽 ÷ 列宽」算成 1，界面标着双栏、排版却是通栏，中缝那条线正好从一行字中间穿过。现在栏数直接写死成 2，不再让浏览器推算；万一它还是不照办，量一眼段落宽度就退回单栏并说一句，不会留下一条压在字上的线'],
  ['2.28.8', '双栏中缝有了那条线', '两页之间一条 1px 的淡竖线，落在版心中线上（自定义左右边距不对称也跟着走），上下两端各淡出一截、不碰到页边；单栏、上下滚动、竖排都不画。灰度是前景色的 22%，浅纸深纸都看得见'],
  ['2.28.7', '双栏摆到明面上', '「分栏 · 单栏/双栏」挪到排版面板里横排竖排下面，一眼能看到；双栏时底栏页码写成「5–6 / 18 页」；顺带修了页码比实际慢一到两页的老毛病；双栏里的图不再顶满整栏'],
  ['2.28.6', '没有目录也能自己切', '书里没写目录（或写了是空的）时，按 <h1>/<h2> 这类标题标签自己切章；「楔子 / 尾声 / 番外 / Chapter N」这些以前不认的标题也开始认。整本塞进一个 xhtml 的书，目录不再只有一行'],
  ['2.28.5', '目录找得回来了', 'EPUB2 老书（只有 toc.ncx）目录整本空白已修；nav 没写 properties 的书也能认出目录；目录里的分节项带锚点，点了落在那一段而不是章首；文字为空的目录项用章名补上'],
  ['2.28.4', '字数与阅读时长跟着筛选走了', '点上方的「本读完」，上面写的就是这些读完的书一共多少字、读了多久；「本藏书 / 在读 / 未读 / 读完」四格仍是全量（它们是筛选入口，被自己筛掉就点不回去了）。筛到空时字数显示 0，格子不消失'],
  ['2.28.3', '点统计格子不会再把自己的数字清零', '顶上几格（本藏书 / 在读 / 未读 / 读完）以前共用同一份「已经筛过」的书单：点「本在读 0」，本藏书也跟着变成 0，看着像书全丢了。现在状态筛选只管下面的列表，统计照当前视图的全量算；筛选状态存下来重开也对'],
  ['2.28.2', '关于里能点到自己的仓库了', '上一版把指向上游的版本链接整个删掉，这一版换成纸页自己的仓库地址：设置 → 关于 → 项目仓库，点了先问一句再离开，离线时直接说「离线阅读，外部链接不打开」。顺带把更新日志里断了顺序的那三十几节排回一条线'],
  ['2.28.1', '把「零联网」从自觉变成机制，顺手清掉两段早就该死掉的代码', '新增内容安全策略：书里万一漏掉一个标签，页面上仍发不出任何网络请求、起不了插件框架、改不了相对路径 —— 三样放行的都是本机内存里的 blob（插图、自定义字体、检索线程）。删掉访问计数与版本联网检查的残留：每次打开都会白跑一个 10 秒定时器；启动看门狗从「置个标记等它空跑」改成真的 clearTimeout。设置里多一行「浏览器能力」，旧内核不再只是默默变素，而是告诉你缺哪几项。版本号不再挂到上游仓库的链接上。回归脚本收进 tests/，一条命令跑完'],
  ['2.28.0', 'SVG 插图、键盘焦点和英文书，三处各自补上该有的那一层', 'SVG 不再整块丢弃：清洗后保留，教材里的电路图与矢量插图终于能看见；弹窗有了焦点管理，Tab 不再摸到背后的书卡、关掉回到原来那颗按钮；开书时把 dc:language 挂到正文上，西文按词典断词、朗读自动换同语种音色；顺手把书架、设置、过滤规则三个上百行的函数拆成了按输入分工的小函数'],
  ['2.27.0', 'EPUB 里的表格终于是表格了，自检加到 76 条', '以前 table 不掉进分块分支，每个单元格被摊成一段，读出来是「甲乙丙丁」一串、行列全丢。现在整表当一个块：行列保留、表头带底色、colspan/rowspan 生效、书里写的 width:600px 和 td{font-size:9px} 一律清掉；手机上表格不横向溢出，滚动模式才允许横滚（分页模式加滚动容器会被裁在半页）。顺带把这块纳入 ?selftest：新增 15 条断言，覆盖表格分块、书内 CSS 作用域化、格式标注，以及更新日志的版本号有没有插错位置'],
  ['2.26.4', '格式标注再深一档，并堵住三处可能让它消失的继承', '颜色改用 --ink-2，显式写 -webkit-text-fill-color: currentColor、opacity: 1、flex: none：万一父级带着透明填充或淡出，也不会连累这两行字'],
  ['2.26.3', '格式标注和正文同级了', '前两版把它压成 10px、11px 再兑两成透明，等于没写；现在 12px、与 meta 同色。顺带给两行标题留足高度，同一行的进度条终于齐了'],
  ['2.26.2', '全选之后按钮就叫「取消全选」，格式标注看得见了', '同一颗按钮两种含义看不出来；判定改成「集合里含了列表的每一本」。格式标注从 10px 的兑水灰提到 11px 的 --ink-2'],
  ['2.26.1', '退出选择态不再闪一下，书卡下面标出格式', '选区标记随退出一起清掉；入场动画挪到卡片自己身上，摘掉 body 类时整架不再重播；书架与列表新增 EPUB / TXT 标注'],
  ['2.26.0', '书架能成批动手了，同一本书也不再进两遍', '长按或 Ctrl/⌘+ 点击进入选择态：底部动作条一次给多本打标签、换来源、删书；导入重复文件时先认指纹，再问你要不要合并进度与标注'],
  ['2.25.4', '内存按字节算，配置不再带缩进', '结构缓存从「6 本」改成 300 MB 预算：80 MB 画册不再和 2 MB 小说抢同一个名额；配置去掉缩进、按天统计两年封顶、写盘改用临时文件原子替换'],
  ['2.25.3', '大章不再一次排完', '一章按 6 万字切成单元，一次只喂一个给多列排版：打开与换字号从 160ms 降到 80ms，书签与页码照旧'],
  ['2.25.2', '下拉列表也归队了', '原生 <select> 的弹出层是系统画的，白底直角加一块系统蓝，CSS 碰不到；换成自绘菜单，纸色圆角、勾选中项'],
  ['2.25.1', '搜索范围跟上了整体风格', '原生下拉换成 --tabs-bar-bg 底色的小胶囊，箭头按 currentColor 重画，深浅主题都跟得上'],
  ['2.25.0', '搜索范围可选', '搜索框里多了「全部 / 书名 / 作者 / 正文」：只搜书名作者时不再翻正文，选正文时书架不按书名藏书'],
  ['2.24.1', '全库检索不再重读', '纯文本单独缓存：大书第二次检索从 6 秒降到 0.4 秒；跳过哪本、为什么也写出来了'],
  ['2.24.0', '自检', '地址栏加 ?selftest 跑 37 条断言：编码、规则、段落模型、偏移、章名、标签；顺带补齐 TXT 段缺的 el/text/segs'],
  ['2.23.2', '没方括号的标签也认得', '文件名里的裸短词先对分类词表，命中才当标签；圆括号只认分类词，不把人名当标签'],
  ['2.23.1', 'TXT 也能自动打标签', '没有 opf 就从文件夹名、文件名方括号、正文开头的「分类/系列」行里取'],
  ['2.23.0', '读懂书里的书目信息与公式', '详情页显示系列/出版/ISBN/语言/简介；可按主题词与系列自动打标签；nav 的 landmarks 变成目录页快捷跳转；MathML 公式交给浏览器原生排版，不再退化成并排字符'],
  ['2.22.6', '异步链统一了代际号', '章节切换与全文检索共用一套 Task 工具，不再各写一套手写号码'],
  ['2.22.5', '解析能中途取消了', '关书、换书后不再等大书解析跑完；索引与阅读器同时要一本书时只解析一次'],
  ['2.22.4', '章名不再自我矛盾', '状态栏、检索、书签、书架统一只显示书里的真章名；同文件内同名标题才补序号；书架的「N 章」改称「N 节」'],
  ['2.22.3', '检索搬到后台线程', '全文检索放进 Worker，翻页动画不再被搜索打断；开书后自动预热，Worker 不可用时静默降级'],
  ['2.22.2', 'Esc 只关一层', '注脚浮层、选字浮条打开时按 Esc 先收掉它们，不再顺手把整本书退回书架'],
  ['2.22.1', '外链先问一句', '有网时弹确认框、点了才在浏览器打开；没网仍只提示一句，页面永远不自己往外走'],
  ['2.22.0', '书内锚点与脚注', '书里的 #锚点、跨章链接真能跳了；脚注注号点开是弹层'],
  ['2.21.0', '落点自愈', '原文与渲染长度分开记账，不再覆盖文本快照；书签/高亮按文字重锚，对不上的只标记不删除'],
  ['2.20.3', '注释补完', '再补 8 处高密度代码：排版码位布局、玻璃两个魔数、三方合并、EPUB 引用链、令牌分层、代号约定'],
  ['2.20.2', '源码注释', '文件地图、CSS 分区索引、段落模型与位置算术、Store/Modal/高亮等 16 处注释；代码逻辑未改'],
  ['2.20.1', '更新日志入口', '设置里版本号可点，弹出内置的版本清单；顺手修了弹窗滚位残留'],
  ['2.20.0', '阅读统计', '今日/累计/连续天数、近七天柱状、读过字数与速度、最久的书；挂机不计时'],
  ['2.19.8', '进度条连续', '滚动模式下进度条按像素走，不再一格一格跳（原来的单位是「页」）'],
  ['2.19.7', '划词松手', '松开左键不再清选区，划选浮条留在原地不再一闪就没'],
  ['2.19.6', '撤回', '删掉中键锚点，鼠标控制回到「滚轮 + 到边继续滚就翻章」，左键专职划词'],
  ['2.19.5', '中键锚点', '中键点出锚点、鼠标上下移匀速滚（当日撤回：中键就是滚轮，滚轮本来就滚得动）'],
  ['2.19.4', '左键拖拽', '按住左键拖动内容滚动（当天就被 2.19.5 撤掉，左键要留给划词）'],
  ['2.19.3', '桌面入口', '提示条上给可点箭头 + 方向键/PageDown 到边即翻 + 触控板回弹保护'],
  ['2.19.2', '边界提示', '到底/到顶就出提示，拉动时变进度，松手不消失，压不到底栏'],
  ['2.19.1', '边界翻章', '撤掉「下一章预排」，到边先停住，多拉一截才换章，惯性不再带跑新章'],
  ['2.19.0', '无极滚动', '上下滚动不再靠章末按钮：往下自己接下一章，往上退回上一章'],
  ['2.18.4', '占位页与分卷折叠', '目录里点「插图」真能到那一页了；分卷能收支起来，状态会记住'],
  ['2.18.3', 'SVG 封面与插图页', 'EPUB3 的 <svg><image> 封面、opf 里声明的封面图、纯图页都能看见了'],
  ['2.18.2', '封面回来', '封面图不再被当杂质丢掉，目录也不再灰'],
  ['2.18.1', '预览不再闪', '预览区固定高度，同一份规则不重跑'],
  ['2.18.0', 'TXT 自定义分章', '正则自己切章，书签高亮按绝对偏移搬家'],
  ['2.17.0', '插图菜单', '长按图片给看图动作：放大、另存、复制、原大'],
  ['2.16.2', '划选条避让', '触摸屏上和系统文字工具条各站各的位置'],
  ['2.16.1', '手机长按解冲突', '书架里一律拦住系统右键菜单，长按自己补一份'],
  ['2.16.0', '高亮与批注', '划选上五色高亮，可写批注；不改 DOM，随字号与规则自动跟随'],
  ['2.15.0', '插图放大', '点正文插图进浮层，可切原大、滚轮缩放、拖动平移'],
  ['2.14.0', '目录层级', '多级 nav / NCX 还原成树，卷名当分组、章缩进显示'],
  ['2.13.1', '图标补齐', '过滤规则的图标一直是空的；图标名写错不再静默留白'],
  ['2.13.0', '笔记导出', '书签与书摘导成 Markdown / 纯文本，按章节顺序排'],
  ['2.12.0', '多页共存', '两三个标签页同时开着，改动互相合并而不是互相覆盖'],
  ['2.11.1', '落点修复', '书签/书摘/进度被规则吃掉后自动挪到下一段'],
  ['2.11.0', '过滤规则', '清乱码/广告行，可写正则，全局或单本生效'],
  ['2.10.0', '标签', '手动多对多分类，标签页自动长出合集'],
  ['2.9.11', '默认只读', '开文件夹不再先要写权限，写入按需授权'],
  ['2.9.10', '入口合并', '删掉重复的只读入口，直接改成「导入文件」'],
  ['2.9.9', '只读入口', '空态「只读打开」补上按格式选文件'],
  ['2.9.8', '右键菜单', '点空白处应立即关闭'],
  ['2.9.7', '退回宋体', '宋体档回到真宋体，思源全面撤出'],
  ['2.9.6', '思源上位', '宋体档改成思源宋体（后被否决）'],
  ['2.9.5', '诊断口径', '候选列表恒基于内置字体链，并标出正在用的那款'],
  ['2.9.4', '诊断修错', '修「弹三个提示」与「点了不生效」'],
  ['2.9.3', '字体诊断', '逐款字体测墨量与字宽指纹，能判断本机到底有没有'],
  ['2.9.2', '字重三档', '细/常规/中粗 + 「压过书内字重」开关'],
  ['2.9.1', '编辑器改版', '预览提到顶部，打开就看到改动效果'],
  ['2.9.0', '自定义纸色', '主题变成可编辑数据，配套 JSON 导入导出'],
  ['2.8.0', '魔数判定', '不看后缀看首 4 KB 字节，改后缀的书照样能开'],
  ['2.7.0', '数据目录', '配置移进 zhiye/，带备份轮换与写入串行化'],
  ['2.6.0', '注音脚注剔除', '假名不再计入字符偏移，脚注容器不进正文流'],
  ['2.5.0', '引擎改造', '段落模型扩成「块 + 段内文本节点」，插图/CSS/注音/脚注回来'],
  ['2.4.0', '接管纸湖', '换成纸湖源码做底座，改品牌、去联网、接入 EPUB'],
  ['原型', '自研内核', '81 KB，自己解 ZIP、自己做 EPUB，验证"零外链可读"可行'],
];

function showChangelog() {
  const rows = CHANGELOG.map(([v, t, d], i) => {
    const tag = /^\d/.test(v) ? 'v' + v : v;
    return `<li class="cl-row${i === 0 ? ' is-new' : ''}"><b>${esc(tag)}</b><em>${esc(t)}</em><span>${esc(d)}</span></li>`;
  }).join('');
  Modal.show({
    title: '更新日志', small: true,
    body: `<div class="cl-lead">${CHANGELOG.length} 个版本 · 最新 ${esc(verText())}</div><ol class="cl">${rows}</ol>`,
    foot: `<button class="btn" data-act="close">关闭</button>`,
  });
  const cb = $('[data-act="close"]', $('#modal'));
  if (cb) cb.onclick = () => Modal.close();
  const mb = $('#modal-body'); if (mb) mb.scrollTop = 0;   /* 弹窗复用，别停在上次滚到的位置 */
}
function showStats() {
  const d = Stats.data(); const rows = Stats.recent(7); const today = Stats.today();
  const max = Math.max.apply(null, rows.map((r) => r.ms).concat([60000]));
  const st = Stats.streak(); const sp = Stats.speed();
  const bar = rows.map((r) => {
    const h = Math.max(3, Math.round(r.ms / max * 100));
    return `<div class="st-col${r.ms ? '' : ' is-empty'}${r.today ? ' is-today' : ''}" title="${r.k} · ${r.ms ? fmt.dur(r.ms / 1000) : '没读'}"><i style="height:${h}%"></i><b>${r.today ? '今' : r.w}</b></div>`;
  }).join('');
  const tops = Stats.topBooks(3).map((b) => {
    const bk = S.books.get(b.id); const name = bk ? (dispTitle(bk.title) || bk.name) : '（已不在书架）';
    return `<li><em>${esc(name)}</em><span>${fmt.dur((b.ms || 0) / 1000)}</span></li>`;
  }).join('');
  const body = `<div class="st-cards">
      <div class="st-card"><b>${fmt.dur(today.ms / 1000)}</b><span>今日</span></div>
      <div class="st-card"><b>${fmt.dur(d.ms / 1000)}</b><span>累计</span></div>
      <div class="st-card"><b>${st ? st + ' 天' : '—'}</b><span>连续阅读</span></div>
    </div>
    <div class="st-h">最近 7 天</div>
    <div class="st-chart">${bar}</div>
    <div class="st-line">
      <span>读过 <b>${d.chars ? fmt.wan(d.chars) : '0 字'}</b></span>
      <span>平均 <b>${sp ? fmt.num(sp) + ' 字/分' : '—'}</b></span>
      <span>今日 <b>${today.chars ? fmt.wan(today.chars) : '0 字'}</b></span>
    </div>
    <div class="st-h">读得最久的书</div>
    ${tops ? `<ul class="st-tops">${tops}</ul>` : '<div class="st-empty">还没有记录。读上几分钟，这里就会长出来。</div>'}`;
  Modal.show({
    title: '阅读统计', small: true, body,
    foot: `<button class="btn btn--ghost btn--danger" data-act="st-clear">${ic('trash')} 清空统计</button><div class="spacer"></div><button class="btn" data-act="close">关闭</button>`,
  });
  const cb = $('[data-act="close"]', $('#modal'));
  if (cb) cb.onclick = () => Modal.close();
  const mb0 = $('#modal-body'); if (mb0) mb0.scrollTop = 0;
  const b = $('[data-act="st-clear"]', $('#modal'));
  if (b) b.onclick = () => {
    S.cfg.stats = { ms: 0, chars: 0, days: {}, books: {} };
    Store.schedule(); Toast.show('统计已清空');
    showStats();
  };
}
function bookPct(b) { const c = S.cfg.books[b.id]; return c ? (c.finished ? 1 : c.percent || 0) : 0; }
function bookState(b) { const c = S.cfg.books[b.id]; if (!c || (!c.progress && !c.percent && !c.finished)) return 'unread'; return bookPct(b) >= 0.98 ? 'done' : 'reading'; }
const hashIdx = (str, n) => { let h = 2166136261; for (let i = 0; i < str.length; i++) h = (h ^ str.charCodeAt(i)) * 16777619 >>> 0; return (h % n) + 1; };

