/* ---------- 自检：?selftest 或控制台 Zhijian.selftest() ----------
   存在的理由很具体：段落模型、字符偏移、过滤规则、编码嗅探是全书的地基，
   它们出错不会抛异常——只会让书签跳歪、高亮圈错、进度慢慢漂，而且要到很久以后才发觉。
   所以每次改动之后，用一条命令把这四处地基重新验一遍。
   三条自律：不读写 Store、不碰 S.cfg、不建文件；只造内存里的 File 与假 data；
   失败只报告，不阻断任何流程。 */
const SelfTest = {
  list: [],
  ok(name, pass, detail) {
    this.list.push({ name, pass: !!pass, note: pass ? '' : String(detail == null ? '' : detail) });
  },
  async run() {
    const T = this; T.list = [];
    const F = (arr, name) => new File([new Uint8Array(arr)], name || 't.txt');
    const U = (str) => Array.from(new TextEncoder().encode(str));

    /* ① 编码：中文阅读器一半的「乱码」问题出在这一层。
       四条用例都是真实会遇到的字节序列：无 BOM UTF-8、带 BOM UTF-8、GBK、UTF-16LE。 */
    try {
      T.ok('嗅探 ZIP', Lib.sniff(new Uint8Array([0x50, 0x4B, 0x03, 0x04, 0, 0, 0, 0])) === 'zip');
      T.ok('嗅探 PDF', Lib.sniff(new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2D])) === 'pdf');
      T.ok('嗅探 HTML', Lib.sniff(new Uint8Array(U('<!DOCTYPE html><html><body>正文'))) === 'html');
      T.ok('嗅探纯文本', Lib.sniff(new Uint8Array(U('这是一段没有任何标记的中文正文。'))) === 'text');
      const d1 = await Lib.decode(F(U('中文测试')));
      T.ok('解码 UTF-8', d1.text === '中文测试' && d1.enc === 'utf-8', d1.enc + ' → ' + d1.text);
      const d2 = await Lib.decode(F([0xEF, 0xBB, 0xBF].concat(U('中文'))));
      T.ok('解码 UTF-8 BOM', d2.text === '中文', JSON.stringify(d2.text));
      /* 「中文测试」的 GBK 字节，16 进制写死，免得测试本身依赖运行时的编码表 */
      const d3 = await Lib.decode(F([0xD6, 0xD0, 0xCE, 0xC4, 0xB2, 0xE2, 0xCA, 0xD4]));
      T.ok('解码 GBK', d3.text === '中文测试', d3.enc + ' → ' + d3.text);
      const d4 = await Lib.decode(F([0xFF, 0xFE, 0x2D, 0x4E, 0x87, 0x65]));
      T.ok('解码 UTF-16LE', d4.text === '中文', JSON.stringify(d4.text));
    } catch (e) { T.ok('编码嗅探与解码', false, e.message); }

    /* ② 过滤规则：编译失败必须是 null（不能让一条写歪的正则把整本书变成空白），
       line 类整段丢，其余按正则删。 */
    try {
      const frag = ruleCompile({ id: 't-frag', kind: 'frag', pat: '【广告】', rep: '' });
      T.ok('规则编译', !!frag && frag._rg instanceof RegExp);
      T.ok('规则编译：坏正则返回 null', ruleCompile({ id: 't-bad', kind: 'frag', pat: '([' }) === null);
      T.ok('文本过滤：定点删除', filterText('这里有一句【广告】测试', [frag]) === '这里有一句测试', filterText('这里有一句【广告】测试', [frag]));
      const rep = ruleCompile({ id: 't-rep', kind: 'frag', pat: '\\[\\d+\\]', rep: '' });
      T.ok('文本过滤：正则批量', filterText('a[12]b[3]c', [rep]) === 'abc', filterText('a[12]b[3]c', [rep]));
      /* line 类不认位置，写规则的人自己用 ^$ 锚定；这里就按锚定写法验「不误伤」那一半 */
      const line = ruleCompile({ id: 't-line', kind: 'line', pat: '^\\s*本章由.{0,8}整理\\s*$', rep: '' });
      T.ok('整段规则：整行命中即丢', filterText('本章由某某网站整理', [line]) === '');
      T.ok('整段规则：不误伤正文', filterText('他说本章由自己整理', [line]) === '他说本章由自己整理', filterText('他说本章由自己整理', [line]));
    } catch (e) { T.ok('过滤规则', false, e.message); }

    /* ③ 段落模型：整本书的位置算术都建在 paras 上。
       三条不变量——start 单调递增、start 指向原文、len 等于该段正文长度。
       第二条最容易破：过滤规则一旦改了字数，start 若跟着 len 一起缩，后面每一段都会往前塌。 */
    try {
      const text = '第一章 起点\n\n第一行正文。\n    缩进的一行【删我】\n\n第二段：这里有一句【广告】测试。\n第二章 终点\n\n结束的一行。\n';
      const c2 = text.indexOf('第二章 终点');
      const data = { text, chapters: [
        { title: '第一章 起点', start: 0, end: c2 },
        { title: '第二章 终点', start: c2, end: text.length }] };
      const fakeR = { mode: () => 'page' };   /* genSeg 只用到 mode()，不碰 DOM 也能跑 */
      const body = text.slice(0, c2);
      const seg = await Reader.genSeg.call(fakeR, 0, data, []);
      const P = seg.paras;
      T.ok('段落模型：段数', P.length === 3, '得到 ' + P.length);
      T.ok('段落模型：空行不占段', P.every((p) => p.text.trim().length > 0));
      T.ok('段落模型：start 单调递增', P.every((p, i) => i === 0 || p.start > P[i - 1].start));
      T.ok('段落模型：start 指向原文', P.every((p) => body.slice(p.start, p.start + p.len) === p.text), '切片与 text 不一致');
      T.ok('段落模型：len 等于字数', P.every((p) => p.len === p.text.length && p.domLen === p.len));
      T.ok('段落模型：缩进行的 start 越过了前导空白', P[1] && P[1].start === body.indexOf('缩进的一行'), P[1] && P[1].start);
      /* 整行删除：段数减少，剩下的段 start 一个字都不许动 */
      const seg2 = await Reader.genSeg.call(fakeR, 0, data, [ruleCompile({ id: 't2', kind: 'line', pat: '删我', rep: '' })]);
      T.ok('过滤后：整行删除生效', seg2.paras.length === 2, '得到 ' + seg2.paras.length);
      T.ok('过滤后：剩余段 start 不塌', seg2.paras[1] && seg2.paras[1].start === P[2].start, (seg2.paras[1] || {}).start + ' vs ' + P[2].start);
      /* 行内删除：段数与 start 不动，只有 len 变短 —— 这是书签不漂的前提 */
      const seg3 = await Reader.genSeg.call(fakeR, 0, data, [ruleCompile({ id: 't3', kind: 'frag', pat: '【广告】', rep: '' })]);
      const p3 = seg3.paras[2];
      T.ok('过滤后：行内删除只缩 len', p3 && p3.start === P[2].start && p3.len === P[2].len - 4, p3 && p3.len + ' vs ' + P[2].len);

      /* ④ 偏移查找：书签存的是字符偏移，读回来必须落回同一段。
         首字、末字、中点各验一次；越界也不能返回 undefined。 */
      const R2 = { paras: P };
      const back = P.every((p) => Reader.findPara.call(R2, p.start) === p
        && Reader.findPara.call(R2, p.start + p.len - 1) === p
        && Reader.findPara.call(R2, p.start + (p.len >> 1)) === p);
      T.ok('偏移查找：段首/段中/段末都同一段', back);
      T.ok('偏移查找：越界有兜底', !!Reader.findPara.call(R2, text.length + 500));
      T.ok('段落形状：TXT 段与 EPUB 段同形', P.every((p) => p.el && typeof p.text === 'string' && p.node && p.segs && p.segs.length));
    } catch (e) { T.ok('段落模型', false, e.message); }

    /* ⑤ 章名：目录、书签、书架卡片三处共用，空标题必须退化成「第 N 段」而不是留白 */
    try {
      T.ok('章名：空标题回退', chLabel({ title: '' }, 4) === '第 5 段', chLabel({ title: '' }, 4));
      T.ok('章名：保留原文并 trim', chLabel({ title: ' 第十二章 起点 ' }, 0) === '第十二章 起点');
      T.ok('章名：重名加序号', chLabelOf(0, '插图', 2) === '插图（2）', chLabelOf(0, '插图', 2));
      T.ok('章名：不重名不加', chLabelOf(0, '插图', 1) === '插图');
    } catch (e) { T.ok('章名', false, e.message); }

    /* ⑥ TXT 标签：没有 opf，全靠这三处推，推错会把标签页弄脏 */
    try {
      const t1 = txtInfo({ id: '玄幻/【悬疑】旧书店.txt', name: '【悬疑】旧书店.txt' }, '分类：推理、本格\n系列：街区故事\n正文');
      T.ok('TXT 标签：文件夹+方括号+头部', ['玄幻', '悬疑', '推理', '本格'].every((k) => t1.subjects.includes(k)), t1.subjects.join('/'));
      T.ok('TXT 标签：系列只认明写的', t1.series === '街区故事', t1.series);
      T.ok('TXT 标签：裸词对表', txtInfo({ id: '雪中悍刀行 玄幻.txt', name: '雪中悍刀行 玄幻.txt' }, '').subjects.includes('玄幻'));
      T.ok('TXT 标签：版本词与噪声目录被拒', txtInfo({ id: '小说/【精校版】雪中悍刀行.txt', name: '【精校版】雪中悍刀行.txt' }, '').subjects.length === 0);
      T.ok('TXT 标签：人名不当标签', txtInfo({ id: '某某（张三）.txt', name: '某某（张三）.txt' }, '').subjects.length === 0);
    } catch (e) { T.ok('TXT 标签', false, e.message); }

    /* ⑦ 检索定位：结果里的 {ci, off} 要能直接喂给 Reader.open，
       所以章号二分的边界、上下文切片不跨章，这两条必须钉死 */
    try {
      const text = '第一章 甲\n\n甲甲的正文。\n关键字在中间。\n结尾有关键字\n第二章 乙\n\n关键字开头。\n乙的正文。';
      const c2 = text.indexOf('第二章 乙');
      const d = { text, chapters: [
        { title: '第一章 甲', start: 0, end: c2 },
        { title: '第二章 乙', start: c2, end: text.length }] };
      const r = fsScanBook({ id: 'zz-fs', title: '测试' }, d, '关键字');
      T.ok('检索：命中总数', r.count === 3, '得到 ' + r.count);
      const it0 = r.items[0];
      T.ok('检索：章号与章内偏移对得上', it0.ci === 0 && text.slice(d.chapters[0].start + it0.off, d.chapters[0].start + it0.off + 3) === '关键字', JSON.stringify({ ci: it0.ci, off: it0.off }));
      const last = r.items[r.items.length - 1];
      T.ok('检索：跨章命中落到第二章', last.ci === 1 && d.chapters[1].start + last.off === text.lastIndexOf('关键字'), JSON.stringify({ ci: last.ci, off: last.off }));
      T.ok('检索：上下文各自不超过 34 字', r.items.every((it) => it.pre.length <= 34 && it.post.length <= 34));
      T.ok('检索：命中片段即原文', r.items.every((it) => it.hit === '关键字'));
      /* 文本缓存：命中的时候绝不能再走一遍解析 */
      Lib.cacheText('zz-cache', '正文内容', [{ title: '一', start: 0, end: 4 }]);
      const bt = await Lib.bookText({ id: 'zz-cache' });
      T.ok('检索文本缓存：命中不回解析', bt.text === '正文内容' && bt.chapters.length === 1);
      Lib.textCache.delete('zz-cache');
    } catch (e) { T.ok('检索定位', false, e.message); }

    /* ⑧ 搜索范围：选「书名」时不认作者，选「作者」时不认书名，'text' 一律放行给正文面板 */
    try {
      const bk = { id: 'zz-scope', title: '雪中悍刀行', name: '雪中悍刀行.txt' };
      const meta = { author: '烽火戏诸侯' };
      T.ok('范围：全部能搜到书名', matchBook(bk, '雪中', 'all', meta));
      T.ok('范围：全部能搜到作者', matchBook(bk, '烽火', 'all', meta));
      T.ok('范围：只搜书名时不认作者', matchBook(bk, '烽火', 'title', meta) === false);
      T.ok('范围：只搜作者时不认书名', matchBook(bk, '雪中', 'author', meta) === false);
      T.ok('范围：只搜作者能搜到作者', matchBook(bk, '烽火', 'author', meta));
      T.ok('范围：只搜正文时不筛书', matchBook(bk, '任意词', 'text', meta));
      T.ok('范围：空关键词全放行', matchBook(bk, '  ', 'title', meta));
    } catch (e) { T.ok('搜索范围', false, e.message); }

    /* ⑨ 路径归一：EPUB 里的 href 全是相对路径，`..` 处理错就整章图裂 */
    try {
      T.ok('路径归一', zipResolve('OEBPS/text/', '../images/a.png') === 'OEBPS/images/a.png', zipResolve('OEBPS/text/', '../images/a.png'));
      T.ok('路径归一：绝对路径从根算', zipResolve('OEBPS/text/', '/OEBPS/b.png') === 'OEBPS/b.png', zipResolve('OEBPS/text/', '/OEBPS/b.png'));
      T.ok('路径归一：绝对路径不跨出根', zipResolve('OEBPS/text/', '/../x.png') === 'x.png', zipResolve('OEBPS/text/', '/../x.png'));
    } catch (e) { T.ok('路径归一', false, e.message); }

    /* ⑩ 缓存预算与统计折叠：这两条都改过「按本数 / 无限增长」的老规矩，
       回归时最容易悄悄退回旧行为，所以直接量结果 */
    try {
      const keep = new Map(Lib.cache);
      Lib.cache.clear();
      let revoked = 0;
      const big = (mb) => ({ text: 'a'.repeat(1000), chapters: [], epub: { box: { u8: { byteLength: mb * 1024 * 1024 }, revoke() { revoked++; } } } });
      for (let i = 0; i < 6; i++) { Lib.cache.set('zz-' + i, big(60)); Lib.trimCache(); }
      T.ok('缓存：按字节淘汰', Lib.cacheBytes() <= LIB_CACHE_BYTES + 80 * 1024 * 1024, (Lib.cacheBytes() / 1048576).toFixed(0) + ' MB / ' + Lib.cache.size + ' 本');
      T.ok('缓存：淘汰时释放 blob', revoked > 0, 'revoked ' + revoked);
      Lib.cache.clear(); Lib.cache.set('zz-huge', big(400)); Lib.trimCache();
      T.ok('缓存：超上限的单本仍然留着', Lib.cache.size === 1);
      Lib.cache.clear();
      for (let i = 0; i < 40; i++) { Lib.cache.set('zz-s' + i, { text: 'q', chapters: [] }); Lib.trimCache(); }
      T.ok('缓存：本数上限兜底', Lib.cache.size === LIB_CACHE_BOOKS, '得到 ' + Lib.cache.size);
      Lib.cache.clear(); for (const [k, v] of keep) Lib.cache.set(k, v);

      /* 统计：只动「一个临时对象」上的 days，不碰 S.cfg.stats，测完原样丢掉 */
      const fake = { days: {}, months: {} };
      const day = new Date(2026, 11, 17);
      for (let i = 0; i < 900; i++) {
        const t = new Date(day.getTime() - i * 86400000);
        fake.days[Stats.key(t)] = { ms: 1000, chars: 100 };
      }
      const total0 = Object.values(fake.days).reduce((n, v) => n + v.ms, 0);
      const saved = S.cfg.stats; S.cfg.stats = fake;
      Stats.prune();
      const after = Object.keys(fake.days).length;
      const folded = Object.values(fake.months).reduce((n, v) => n + v.ms, 0);
      const kept = Object.values(fake.days).reduce((n, v) => n + v.ms, 0);
      Stats.prune();
      T.ok('统计：按天只留两年', after >= 730 && after <= 760 && Object.keys(fake.days).length === after, '得到 ' + after);
      T.ok('统计：折叠不丢时长', kept + folded === total0, kept + '+' + folded + ' vs ' + total0);
      S.cfg.stats = saved;
    } catch (e) { T.ok('缓存预算与统计折叠', false, e.message); }

    /* ⑪ 多选与判重：纯读的一层（指纹、来源判定、重复分堆），不碰 S.cfg */
    try {
      const same = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
      const f1 = await fpOf(F(same.concat(new Array(3060).fill(65)), 'a.txt'));
      const f2 = await fpOf(F(same.concat(new Array(3060).fill(65)), 'a.txt'));
      const f3 = await fpOf(F(same.concat(new Array(3060).fill(66)), 'a.txt'));
      T.ok('判重：同内容同指纹', f1 === f2, f1 + ' vs ' + f2);
      T.ok('判重：改一个字节就不同', f1 !== f3, f1 + ' vs ' + f3);

      const srcs0 = S.srcs;
      S.srcs = [{ id: 's1', kind: 'dir', name: 'A', prefix: '', enabled: true },
        { id: 's2', kind: 'dir', name: 'B', prefix: 'B/', enabled: true },
        { id: 's3', kind: 'files', name: '导入', prefix: '', files: [], enabled: true }];
      T.ok('来源：空前缀归主来源', (srcOfId('子目录/书.txt') || {}).id === 's1', (srcOfId('子目录/书.txt') || {}).id);
      T.ok('来源：带前缀归自己那份', (srcOfId('B/书.txt') || {}).id === 's2', (srcOfId('B/书.txt') || {}).id);
      T.ok('来源：file: 归导入组', (srcOfId('file:书.txt') || {}).id === 's3', (srcOfId('file:书.txt') || {}).id);
      S.srcs = srcs0;

      /* 分堆：同名同大小才进候选，堆里靠指纹确认；这里直接喂 detectDups 的入参结构 */
      const body = U('这是一段用于判重的正文，长度超过四 KB 的头部采样区。'.repeat(200));
      const fileA = F(body, '同名.txt');
      const mkB = (id, file) => ({ id, name: '同名.txt', size: file.size, file, broken: false });
      const dupMap = new Map([['x', mkB('x', fileA)], ['y', mkB('y', fileA)], ['z', mkB('z', F(U('完全不同的开头'.repeat(400)), '同名.txt'))]]);
      const dupKeep = S.dups, ignKeep = (S.cfg.dupIgnore || []).slice();
      S.cfg.dupIgnore = [];
      await detectDups(dupMap);
      const groups = S.dups.length;
      T.ok('判重：同指纹归一组', groups === 1 && S.dups[0].ids.length === 2, '组数 ' + groups);
      S.dups = dupKeep; S.cfg.dupIgnore = ignKeep;
    } catch (e) { T.ok('多选与判重', false, e.message); }

    /* ⑫ EPUB 表格（v2.27.0 修的第一条 P0）：以前 table 不在分块白名单里，
       每个 td 会被摊成独立段落，行列信息全丢、读出来是一串「甲乙丙丁」。
       现在整表当一个块，靠四件事立住：整表单块、行列尚存、文本流有分隔、样式被清过。 */
    try {
      const ex = { box: { has: () => true }, notes: new Set() };
      const html = '<h2>表格试验</h2><p>表前一段。</p>'
        + '<table class="tb"><caption>方案</caption>'
        + '<thead><tr><th>甲</th><th>乙</th></tr></thead>'
        + '<tbody><tr><td colspan="2" style="width:600px;font-size:9px">合并单元格</td></tr></tbody></table>'
        + '<p>表后一段。</p>';
      const bs = Epub.blocksOf(html, 'ch/', ex);
      const tbs = bs.filter((b) => b.tag === 'table');
      T.ok('表格：整表单块', tbs.length === 1, '表块数 ' + tbs.length + ' / 块总数 ' + bs.length);
      const tb = tbs[0] || { html: '', text: '', k: '' };
      T.ok('表格：块类型 tbl', tb.k === 'tbl', String(tb.k));
      /* 分隔符是检索、朗读、字符偏移共用的：没它就是「甲乙合并」一串 */
      T.ok('表格：单元格有分隔', /甲\s+乙/.test(tb.text) && tb.text.indexOf('合并单元格') >= 0, JSON.stringify(tb.text));
      T.ok('表格：保留 colspan', /colspan="2"/.test(tb.html), tb.html.slice(0, 120));
      T.ok('表格：清掉单元格样式', !/font-size/.test(tb.html) && !/width:600/.test(tb.html), tb.html.slice(0, 120));
      T.ok('表格：行列没被摊平', /<table/i.test(tb.html) && (tb.html.match(/<t[hd]/gi) || []).length >= 3, tb.html.slice(0, 120));
      const iT = bs.findIndex((b) => b.tag === 'table');
      T.ok('表格：前后段落都在', iT > 0 && iT < bs.length - 1, '表在第 ' + (iT + 1) + ' / ' + bs.length + ' 块');
    } catch (e) { T.ok('EPUB 表格分块', false, e.message); }

    /* ⑬ 书内 CSS 作用域化：EPUB 自带的 <style> 必须被压进 #r-flow 里面，
       否则一句 body{margin:0} 就能把书架挤歪。它会把选择器顶到 id 级，
       所以外边盖它的表格样式也得带 #r-flow（v2.27.0 实测踩到的坑）。 */
    try {
      const ex = { box: { has: () => true }, notes: new Set() };
      const out = await scopeBookCss('@import url(x.css); html{font-family:"X";margin:0} body{margin:0} td{font-size:9px} .c>p{color:red}', 'ch/', ex);
      T.ok('书内 CSS：删掉 @import', out.indexOf('@import') < 0, out.slice(0, 80));
      T.ok('书内 CSS：选择器带上 #r-flow', /#r-flow td\{font-size:9px\}/.test(out), out);
      T.ok('书内 CSS：根规则只留字体', /#r-flow\{font-family/.test(out) && out.indexOf('margin:0') < 0, out);
      T.ok('书内 CSS：子选择器原样保留', /#r-flow \.c>p\{color:red\}/.test(out), out);
    } catch (e) { T.ok('书内 CSS 作用域化', false, e.message); }

    /* ⑭ 格式标注：只看扩展名，不解包。它出错不会弄坏书，
       但会让人对一本书的来历判断错位，所以算进地基。 */
    try {
      T.ok('格式标注：.epub', bookFmt({ id: 'file:书.epub' }) === 'EPUB');
      T.ok('格式标注：大写扩展名', bookFmt({ name: '书.EPUB' }) === 'EPUB');
      T.ok('格式标注：无扩展名归 TXT', bookFmt({ id: 'file:无扩展名' }) === 'TXT' && bookFmt({ id: 'file:书.txt' }) === 'TXT');
      /* 常量与更新日志首条必须同号：页脚那处由 applyVersion() 用常量回填，漏改会被自动纠正，
         而 CHANGELOG 首条是手写的，漏改就会出现「设置里显示 2.27.0，日志打开是 2.26.4」 */
      T.ok('版本号：常量与日志首条同号', APP_VER === CHANGELOG[0][0], APP_VER + ' / ' + CHANGELOG[0][0]);
      const vnum = (v) => String(v).split('.').map((x) => parseInt(x, 10) || 0);
      const vs = CHANGELOG.map((x) => x[0]);
      let mono = true;
      for (let i = 1; i < vs.length; i++) {
        const a = vnum(vs[i - 1]), b = vnum(vs[i]);
        const d = (a[0] - b[0]) || (a[1] - b[1]) || (a[2] - b[2]);
        if (d <= 0) { mono = false; break; }          /* 相等或上升都算错：插错位置就是这里丢的 */
      }
      T.ok('版本号：更新日志严格递减', mono && new Set(vs).size === vs.length, vs.slice(0, 4).join(' > ') + ' … 共 ' + vs.length + ' 条');
    } catch (e) { T.ok('格式标注', false, e.message); }

    /* ⑮ SVG（v2.28.0）：以前整块丢弃，现在洗一遍后保留。洗哪些、为什么洗，在 svgClean 上面写着。 */
    try {
      const ex = { box: { has: () => false }, notes: new Set() };
      const host = document.createElement('div');
      host.innerHTML = '<svg xmlns="http://www.w3.org/2000/svg" width="200" height="100" style="width:600px" onload="x">'
        + '<symbol id="t"><path d="M0 0 L1 1"/></symbol><g id="g1"><use xlink:href="#t"/><path id="p1" d="M0 0 L2 2"/></g>'
        + '<script>alert(1)<\/script><foreignObject><div>h</div></foreignObject></svg>';
      const svg = host.querySelector('svg');
      T.ok('SVG：保留并清洗', svgClean(svg, 'ch/', ex) === true && !svg.querySelector('script') && !svg.querySelector('foreignObject'));
      T.ok('SVG：清掉 on* 与 style', !svg.hasAttribute('onload') && !svg.hasAttribute('style'), svg.getAttribute('style') || '');
      T.ok('SVG：补上 viewBox', svg.getAttribute('viewBox') === '0 0 200 100', svg.getAttribute('viewBox'));
      T.ok('SVG：id 全改名', [...svg.querySelectorAll('[id]')].every((e) => /^rds\d+$/.test(e.id)), [...svg.querySelectorAll('[id]')].map((e) => e.id).join(','));
      const us = svg.querySelector('use');
      T.ok('SVG：use 跟着改名', !!us && /^#rds\d+$/.test(us.getAttribute('href') || ''), us && (us.getAttribute('href') || '(空)'));
      const empty = document.createElement('div');
      empty.innerHTML = '<svg xmlns="http://www.w3.org/2000/svg"><defs><linearGradient id="x"><stop offset="0"/></linearGradient></defs></svg>';
      T.ok('SVG：空壳丢弃', svgClean(empty.querySelector('svg'), 'ch/', ex) === false);
    } catch (e) { T.ok('SVG 清洗', false, e.message); }

    /* ⑯ 规则开关的小控件：拆函数时它从闭包里搬到了外面，
       万一搬成了「返回一个函数」而不是「返回一段 HTML」，面板会直接白掉（v2.28.0 真踩过） */
    try {
      const on = ruleSwitchHTML('data-bon="x"', true), off = ruleSwitchHTML('data-ron="y"', false);
      T.ok('规则开关：返回字符串', typeof on === 'string' && on.indexOf('<button') === 0, typeof on);
      T.ok('规则开关：开关状态写对', /aria-pressed="true"/.test(on) && /aria-pressed="false"/.test(off));
      T.ok('规则开关：属性原样带入', on.indexOf('data-bon="x"') > 0 && off.indexOf('data-ron="y"') > 0);
    } catch (e) { T.ok('规则开关小控件', false, e.message); }

    /* ⑰ 版本与能力的「只有一个来源」
       以前版本号能从 localStorage 缓存、从 GitHub API、从内置常量三处来得，
       界面显示什么取决于历史；现在只剩常量一处。这里把它钉住，
       顺带钉住「版本号不挂外链」—— verHref 这种东西一旦回来，就是又指向别人仓库了 */
    try {
      T.ok('版本：verText 就是内置常量', verText() === 'v' + APP_VER, verText());
      T.ok('版本：没有 verHref 这个函数', typeof verHref === 'undefined', typeof verHref);
      /* 影响对话流畅度的默认值：缺失时会退回「一直问」是安全的，退回「一直不问」就不是了 */
      T.ok('设置：从头读确认默认开着', DEFAULTS.settings.askRestart === true);
      T.ok('能力：CAP 形状正确', typeof CAP.ok === 'boolean' && Array.isArray(CAP.miss));
      T.ok('能力：ok 与 miss 自洽', CAP.ok === (CAP.miss.length === 0), CAP.miss.join('/'));
      T.ok('仓库：是纸页自己的，不是上游', REPO === 'ruoqun/zhiye' && /^https:\/\/github\.com\/ruoqun\/zhiye$/.test(REPO_URL), REPO);
    } catch (e) { T.ok('版本与能力', false, e.message); }

    /* ⑱ 安全策略的形状：这里不验「拦不拦得住」——离线或 file:// 下 fetch 本来就失败，
       那样测出来是假绿；真正的运行时拦截交给 tests/test_guard.py 跑真浏览器。
       这两种只钉「容易悄悄失效」的形状：
       ① 标签必须真的只有一份、且挂在 head 上。曾经整段 meta 被误粘进 JS 块注释，
          文件里搜得到那串字符串，浏览器却根本没读，谁都没发觉。
       ② 指令必须逐条相等，不做子串匹配。抄来一份「更严」的策略（connect-src 'none'）
          会打死插图另存为——它走 fetch(blob:)；而 connect-src blob: https://x 这种
          「前缀看着对、实际放宽了」也必须判失败，所以按 ; 拆开后比名字。 */
    try {
      const metas = document.querySelectorAll('meta[http-equiv="Content-Security-Policy"]');
      T.ok('CSP：只有一份且挂在 head 上',
        metas.length === 1 && !!metas[0].closest('head'),
        '找到 ' + metas.length + ' 份' + (metas[0] && !metas[0].closest('head') ? '，但不在 head 里' : ''));
      if (metas.length !== 1) {
        T.ok('CSP：blob 通道完整且没放 eval', false, '标签数量不是 1，无从校验指令');
      } else {
        const src = metas[0].getAttribute('content') || '';
        const dir = Object.create(null);
        src.split(';').forEach((s) => {
          const t = s.trim(); if (!t) return;
          const i = t.indexOf(' ');
          if (i < 0) dir[t.toLowerCase()] = '';       /* 'none' 这类只有名字的指令，值为空串 */
          else dir[t.slice(0, i).toLowerCase()] = t.slice(i + 1).trim();
        });
        /* eval 这一项扫的是整串而不是某条指令：它是值不是指令名，可能挂在 script-src 或
           default-src 上。字形一律转小写再找——CSP 的关键字匹配按 ASCII 不区分大小写，
           'UNSAFE-EVAL' 在浏览器里照样生效，区分大小写地找就等于放过它。
           dir['unsafe-eval'] 那条只在把关键字误写成独立指令（无值）时才命中，
           正常语法里它恒为空，留着是给这种拼歪的情况兜底。 */
        const low = src.toLowerCase();
        T.ok('CSP：blob 通道完整且没放 eval',
          dir['connect-src'] === 'blob:' && dir['worker-src'] === 'blob:'
          && !dir['unsafe-eval'] && low.indexOf('unsafe-eval') < 0,
          'connect-src=' + JSON.stringify(dir['connect-src']) + ' worker-src=' + JSON.stringify(dir['worker-src'])
          + (low.indexOf('unsafe-eval') >= 0 ? ' · 但出现了 unsafe-eval' : ''));
      }
    } catch (e) { T.ok('CSP 策略形状', false, e.message); }

    return { total: T.list.length, fail: T.list.filter((x) => !x.pass), list: T.list };
  },
  /* 结果条：只在 ?selftest 或手动调用时出现，正常阅读永远看不到它 */
  report(res) {
    try { console.table(res.list.map((x) => ({ 项目: x.name, 结果: x.pass ? '通过' : '失败', 备注: x.note }))); } catch (e) { /* 老浏览器没有 table */ }
    const old = document.getElementById('selftest-bar'); if (old) old.remove();
    const bad = res.fail.length;
    const bar = document.createElement('div');
    bar.id = 'selftest-bar';
    bar.style.cssText = 'position:fixed;left:10px;right:10px;bottom:10px;z-index:2147483000;'
      + 'background:var(--panel,#fffdf8);color:var(--text,#2b2b2b);border:1px solid ' + (bad ? '#c0392b' : 'var(--line,#ddd)')
      + ';border-left:4px solid ' + (bad ? '#c0392b' : '#2e8b57') + ';border-radius:10px;padding:10px 12px;'
      + 'font:12px/1.7 system-ui,sans-serif;box-shadow:0 10px 30px rgb(0 0 0 / .18);max-height:52vh;overflow:auto';
    const head = document.createElement('div');
    head.style.cssText = 'display:flex;gap:8px;align-items:center;cursor:pointer';
    head.innerHTML = '<b>' + (bad ? '自检未通过 ' + bad + ' 项' : '自检全部通过') + '</b><span style="color:var(--muted,#888)">'
      + (res.total - bad) + ' / ' + res.total + ' · 点这儿看明细</span>';
    const box = document.createElement('div');
    box.style.cssText = 'display:none;margin-top:8px;border-top:1px dashed var(--line,#ddd);padding-top:6px';
    box.innerHTML = res.list.map((x) => '<div style="display:flex;gap:8px;padding:2px 0">'
      + '<span style="flex:0 0 3.2em;color:' + (x.pass ? '#2e8b57' : '#c0392b') + '">' + (x.pass ? '通过' : '失败') + '</span>'
      + '<span style="flex:1">' + esc(x.name) + (x.note ? '<span style="color:var(--muted,#888)"> — ' + esc(x.note) + '</span>' : '') + '</span></div>').join('');
    head.onclick = () => { box.style.display = box.style.display === 'none' ? 'block' : 'none'; };
    bar.appendChild(head); bar.appendChild(box); document.body.appendChild(bar);
    return res;
  },
};

  /* 调试/自动化入口：window.Zhijian（给控制台和自动化脚本用，不参与任何界面逻辑） */
  window.Zhijian = { S, Lib, Reader, Store, Stats, Sel, scan, renderShelf, indexAll, CAP, applySettings, applyBgImage, codeOf, readCode, useFilesSource, openDirectory, addDirSource, addFilesSource, saveSrcs, syncPrimary, applyShelfTheme, SrWorker, idb, restoreSources, reset: resetApp,
    /* 自检入口：?selftest 自动跑一遍，或者在控制台 Zhijian.selftest() 随手跑 */
    selftest: () => SelfTest.run().then((r) => SelfTest.report(r)) };
  if (/[?&]selftest(=|&|$)/.test(location.search)) SelfTest.run().then((r) => SelfTest.report(r));
 } catch (e) {
  if (booted) { console.warn('[纸页]', e); Toast.show('启动未完成：' + (e.message || e.name || '未知错误'), { icon: 'info' }); }
  else bootFail(e);
 }
})();
})();