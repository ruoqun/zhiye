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
  ['2.32.4', '卡住不动的地方都改成了会说话', '慢存储启动书架不再凭空变空、Worker 不回话检索不再无限转圈、开书与排版出错不再停在「正在翻开…」而是写明原因并给一条回书架的路'],
  ['2.32.3', '手机上导入不再卡住', '写 IndexedDB 的事务被 abort 时（配额、切后台）导入会静默卡死、书架没书；现在失败着返回，书照样上架并提示下次重新导入；重新导入同名书不再被移出记录吞掉'],
  ['2.32.2', '图片书自己改用滚动', '长图在左右分页里会被一屏裁断，图片书这次直接用上下滚动并提示一句；设置不动，换回普通书还是分页'],
  ['2.32.1', '漫画的图能放大了', '图片书与长条图以前被 58vh 按高度卡住，800×12000 的一页缩成几十像素宽的一条，现在按版心宽铺满、高度不设上限；普通插图仍守 58vh'],
  ['2.32.0', '图片书（漫画）能看了', '整本都是整页图的 epub 以前并成一章、最后当场崩，现在每页一章、按页翻，目录也能跳；spine 只写一节的文字书按目录补齐'],
  ['2.31.0', '能看懂这本书是怎么解析的', '详情页多了「解析诊断」：条目数、补扫结果、spine 长度、丢了几节，一屏说清；顺带修掉大小写在数据后面的包（流式写入）读出来是空的'],
  ['2.30.5', '目录齐、正文却只有开头', '压缩包自带的条目清单残缺时，正文只认得开头几节、字数也少一大截；现在不拿清单上的条目数当边界，中间坏一条也只丢那一条'],
  ['2.30.4', '导入的书移出前也问一句', '导入的 txt 或 epub 移出书架会把进度、书签、标签一起删，也没有「放回」；现在先说清再动。目录来源那条只记一笔、设置里能放回，不拦'],
  ['2.30.3', '移除来源前先问一句', '设置 → 书架来源里那个「移除」以前一点就连带整批书消失，现在先说清会没几本；点错了取消，还留在来源列表里'],
  ['2.30.2', '两个入口各写一遍，写歪了', '清除进度之后从详情点收藏，按钮变成「已收藏」但其实没存；详情页清进度也没把「接着读」指的那本一起清掉'],
  ['2.30.1', '详情页的从头读漏清了一个标记', '一本标过「已读完」的书从详情点「从头读」，卡片上还挂着读完的勾、进度条停在 100%；现在两个入口共用同一步，三样一起清'],
  ['2.30.0', '从头读会先问一句', '书架、详情、阅读器三个入口点「从头读」都先确认一次；第一次可以勾「以后直接开始，不再问」，想改回来在排版设置 → 更多'],
  ['2.29.6', '自检认得出大写的 eval 白名单', '查安全策略里有没有开 eval 时改成不分大小写：浏览器按 ASCII 不区分大小写认关键字，「UNSAFE-EVAL」一样生效'],
  ['2.29.5', '分块的旧代码清掉了', 'Worker 里那套早就不用的分块装载分支连注释一起删掉；自检多两条，专门盯安全策略是不是真挂在页面头上、blob 通道有没有被改窄'],
  ['2.29.4', '更新日志不再是一篇长文', '版本弹窗默认只列最近 10 条、每条一句话，其余点「更早的 76 个」展开；说明里不再堆函数名、断言数与像素值'],
  ['2.29.3', '收藏的心会填满', '收藏后心形从空心变实心，不再只靠底色深浅区分'],
  ['2.29.2', '不联网这回是真生效了', '内容安全策略之前没真正装进页面，这次装上了：发不出任何外部请求，插图另存照旧可用'],
  ['2.29.1', '分栏和滚动不再各说各的', '在上下滚动里点双栏会自动切到左右分页；反过来切滚动，分栏一起回单栏，菜单和页码同步'],
  ['2.29.0', '翻页有了四种过法', '翻页动画从开/关变成「无 / 平移 / 淡变 / 翻影」四选一'],
  ['2.28.9', '「双栏」真的会排两栏了', '修掉系统缩放 125%/150% 时标着双栏、实际通栏的问题；真排不出就退回单栏并说一句'],
  ['2.28.8', '双栏中缝有了那条线', '两页之间一条 1px 淡竖线，落在版心中线、两端淡出；单栏与滚动不画'],
  ['2.28.7', '双栏摆到明面上', '分栏挪到排版面板第一屏；双栏页码写成「5–6 / 18 页」；修掉页码慢一两页'],
  ['2.28.6', '没有目录也能自己切', '书里没目录时按标题标签自己切章，「楔子 / 番外 / Chapter N」也认'],
  ['2.28.5', '目录找得回来了', '修好只有 toc.ncx 的老书目录全空、nav 缺声明、目录项没有锚点这几件'],
  ['2.28.4', '字数与阅读时长跟着筛选走了', '顶部字数与时长跟着「读完」等筛选走；四格统计仍是全量，筛空时显示 0'],
  ['2.28.3', '点统计格子不会再把自己的数字清零', '点状态格子不再把其他统计一起清零，筛选只管下面的列表'],
  ['2.28.2', '关于里能点到自己的仓库了', '设置 → 关于里能打开纸页自己的仓库，点了先确认；离线时直接拦下'],
  ['2.28.1', '零联网从自觉变成机制', '新增内容安全策略，书里漏掉的标签也发不出请求；清掉访问计数残留；设置里多了「浏览器能力」一行'],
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

/* 弹窗默认只给最近 10 条、每条压两行：86 个版本连说明一起铺开是四千多字，
   打开就要一直滚。全文在仓库的「纸页-更新日志.md」里，这里只负责「最近改了什么」。 */
const CL_RECENT = 10;
function showChangelog(expand) {
  const list = expand ? CHANGELOG : CHANGELOG.slice(0, CL_RECENT);
  const rows = list.map(([v, t, d], i) => {
    const tag = /^\d/.test(v) ? 'v' + v : v;
    return `<li class="cl-row${i === 0 && !expand ? ' is-new' : ''}"><b>${esc(tag)}</b><em>${esc(t)}</em><span>${esc(d)}</span></li>`;
  }).join('');
  const rest = CHANGELOG.length - CL_RECENT;
  const more = (!expand && rest > 0)
    ? `<button class="btn btn--ghost" data-act="more">更早的 ${rest} 个</button>` : '';
  Modal.show({
    title: '更新日志', small: true,
    body: `<div class="cl-lead">共 ${CHANGELOG.length} 个版本 · 当前 ${esc(verText())}</div><ol class="cl${expand ? ' is-full' : ''}">${rows}</ol>`,
    foot: more + `<button class="btn" data-act="close">关闭</button>`,
  });
  const cb = $('[data-act="close"]', $('#modal'));
  if (cb) cb.onclick = () => Modal.close();
  const mb = $('[data-act="more"]', $('#modal'));
  if (mb) mb.onclick = () => {
    showChangelog(true);
    const body = $('#modal-body');
    const row = body && body.querySelectorAll('.cl-row')[CL_RECENT - 1];
    if (row) body.scrollTop = Math.max(0, row.offsetTop - 12);   // 展开后停在原来断的地方，不用再找
  };
  const box = $('#modal-body'); if (box && !expand) box.scrollTop = 0;   /* 弹窗复用，别停在上次滚到的位置 */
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

