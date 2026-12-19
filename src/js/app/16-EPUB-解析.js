/* ===================== EPUB 解析（富文本版） =====================
   与纯文本版的区别：正文不再只抽文字，而是把每个段落连同它的行内标记一起保留下来
   （加粗 / 斜体 / ruby 注音 / 行内图 / 插图块 / 书内 CSS / 脚注），再由阅读内核用
   「块 + 块内字符偏移」的方式分页。字符偏移仍与纯文本一一对应，所以进度、检索、
   朗读、书签这些依赖偏移的功能不用改。 */
const CRC_T = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; }
  return t;
})();
function crc32(u8) { let crc = 0xffffffff; for (let i = 0; i < u8.length; i++) crc = CRC_T[(crc ^ u8[i]) & 0xff] ^ (crc >>> 8); return (crc ^ 0xffffffff) >>> 0; }

/* EPUB 就是 zip：这里手写最小解压，不引 JSZip——
   零联网的约束下不许从 CDN 拿库，引本地库又违反单文件。只用浏览器原生的 DecompressionStream('deflate-raw')，
   所以 method 8 之外（比如 bzip2 / 加密）会直接给出可读的错误，而不是半个空书架。
   只读「目录区 + 按需解压条目」：一本 300 章的书不会在打开时把整包解进内存 */
class ZipBox {
  constructor(buf) {
    this.u8 = new Uint8Array(buf); this.dv = new DataView(buf); this.ents = new Map(); this.urls = [];
    /* 结构诊断：条目数、实际走到的条数、跳过几处坏记录、补扫本地头补上几条。
       平时没人看，出问题时它就是「为什么这本书只有目录」的答案 */
    this.diag = { bytes: buf.byteLength, n: 0, walked: 0, gaps: 0, zip64: false, localScan: 0, cdOff: 0, zeroSize: 0, empty: 0, fixed: 0, dd: 0 };
    this.localScan = null;
    this.scan();
  }
  /* 在 [from,to) 里找首个签名为 sig 的位置。逐字节 getUint32 在 GB 级包上太慢，
     先用 TypedArray.indexOf 跳到首字节可能出现的地方，再验完整 4 字节 */
  findSig(sig, from, to) {
    const u8 = this.u8, dv = this.dv, b0 = sig & 0xff;
    let i = from < 0 ? 0 : from;
    const end = Math.min(to, u8.length);
    while (i + 4 <= end) {
      i = u8.indexOf(b0, i);
      if (i < 0 || i + 4 > end) return -1;
      if (dv.getUint32(i, true) === sig) return i;
      i++;
    }
    return -1;
  }
  scan() {
    const u8 = this.u8, dv = this.dv, len = u8.length, d = this.diag;
    let eocd = -1;
    for (let i = len - 22; i >= Math.max(0, len - 66000); i--) { if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; } }
    if (eocd < 0) throw new Error('不是有效的 EPUB（压缩包结构损坏）');
    let n = dv.getUint16(eocd + 10, true), cdSize = dv.getUint32(eocd + 12, true), cdOff = dv.getUint32(eocd + 16, true);
    if (cdOff === 0xffffffff || cdSize === 0xffffffff || n === 0xffff) {
      /* Zip64 EOCD 就贴在 EOCD 前面，规范给的搜索窗口是 65557 字节。
         以前这里从 eocd-20 一路退到文件开头：一个 1.3 GB、条目数恰好 65535 却没用 Zip64 的包，
         会在这儿逐字节扫十几亿次，界面直接卡死几十秒。窗口封死，扫不到就当没有 */
      for (let i = eocd - 20; i >= Math.max(0, eocd - 65557); i--) {
        if (dv.getUint32(i, true) === 0x07064b50) {
          const z = Number(dv.getBigUint64(i + 8, true));
          if (dv.getUint32(z, true) === 0x06064b50) {
            n = Number(dv.getBigUint64(z + 32, true));
            cdSize = Number(dv.getBigUint64(z + 40, true));
            cdOff = Number(dv.getBigUint64(z + 48, true));
            d.zip64 = true;
          }
          break;
        }
      }
    }
    d.n = n;
    /* 中央目录的边界：有 cdSize 就以它封口，没有就退到整包。
       遍历途中签名对不上时不收手 —— 中央目录里偶尔有一条坏记录（扩展字段长度写错），
       一 break 后面全部丢失，表现正是「目录读得到、正文大半读不到」。
       这里向后找下一个中央目录头，跳过去接着走，跳了几次记进 diag.gaps */
    const hardEnd = cdSize > 0 && cdSize < 0xffffffff ? Math.min(len, cdOff + cdSize + 8) : len;
    let p = cdOff;
    let guard = 0;
    while (p + 46 <= hardEnd && guard++ < 1000000) {
      if (dv.getUint32(p, true) !== 0x02014b50) {
        const next = this.findSig(0x02014b50, p + 1, hardEnd);
        if (next < 0) break;
        d.gaps++;
        p = next;
        continue;
      }
      const method = dv.getUint16(p + 10, true);
      let csize = dv.getUint32(p + 20, true), usize = dv.getUint32(p + 24, true);
      const nl = dv.getUint16(p + 28, true), el = dv.getUint16(p + 30, true), cl = dv.getUint16(p + 32, true);
      let lo = dv.getUint32(p + 42, true);
      const raw = new TextDecoder('utf-8').decode(u8.subarray(p + 46, p + 46 + nl));
      if (usize === 0xffffffff || csize === 0xffffffff || lo === 0xffffffff) {
        let q = p + 46 + nl; const end = q + el;
        while (q + 4 <= end) {
          const id = dv.getUint16(q, true), sz = dv.getUint16(q + 2, true); q += 4;
          if (id === 0x0001) {
            let r = q;
            if (usize === 0xffffffff) { usize = Number(dv.getBigUint64(r, true)); r += 8; }
            if (csize === 0xffffffff) { csize = Number(dv.getBigUint64(r, true)); r += 8; }
            if (lo === 0xffffffff) lo = Number(dv.getBigUint64(r, true));
          }
          q += sz;
        }
      }
      this.ents.set(raw.replace(/^\/+/, '').toLowerCase(), { name: raw, method, csize, usize, lo });
      p += 46 + nl + el + cl;
    }
    d.walked = this.ents.size;
    d.cdOff = cdOff;
    if (!this.ents.size) throw new Error('压缩包里没有文件');
    /* 大小写在数据后面（流式写入）的条目，中央目录里偶尔也写成 0：
       这种条目「能列出来、读出来是 0 字节」，正是一本书只剩开头几节的样子。
       数量不为 0 就先扫一遍本地文件头，用相邻头之间的实际距离把它们补成真值 */
    for (const e of this.ents.values()) { if (!e.csize) { if (e.usize) d.zeroSize++; else d.empty++; } }
    if (d.zeroSize) this.rebuildFromLocal();
  }
  /* 中央目录靠不住时的兜底，顺带把「大小写在数据后面」的条目补成真值。
     中央目录可能缺条目（条目数是 uint16，超过 65535 又没写 Zip64 就截断成假数；
     中间坏一条以前会 break 掉后面全部），本地文件头却是逐条写下来的。
     所以这里从头扫一遍，按「下一个本地头」的距离算每条的数据长度：
       · 中央目录没有的，补进来（added）
       · 中央目录有、但把大小写成 0 或写错的，改正过来（fixed）
     1.3 GB 顺序扫一遍几百毫秒，只做一次 */
  rebuildFromLocal() {
    if (this.localScan) return this.localScan;
    const u8 = this.u8, dv = this.dv, len = u8.length, d = this.diag;
    const heads = [];
    for (let i = 0; i + 30 <= len;) {
      i = u8.indexOf(0x50, i);
      if (i < 0 || i + 30 > len) break;
      if (dv.getUint32(i, true) === 0x04034b50) heads.push(i);
      i++;
    }
    let added = 0, fixed = 0, dd = 0, skipped = 0;
    const dec = new TextDecoder('utf-8');
    for (let k = 0; k < heads.length; k++) {
      const h = heads[k];
      const method = dv.getUint16(h + 8, true);
      const rawCsize = dv.getUint32(h + 18, true), usize = dv.getUint32(h + 22, true);
      const nl = dv.getUint16(h + 26, true), el = dv.getUint16(h + 28, true);
      const nameEnd = h + 30 + nl;
      if (nameEnd > len) { skipped++; continue; }
      const raw = dec.decode(u8.subarray(h + 30, nameEnd));
      const key = raw.replace(/^\/+/, '').toLowerCase();
      if (!key) { skipped++; continue; }
      const s = nameEnd + el;
      /* 数据到哪儿为止：下一个本地头是；没有下一个，就退到中央目录起点或包尾。
         descriptor 那 12/16 字节会落在上界里，读的时候按流尾停，多出来的不管 */
      let upper = (k + 1 < heads.length ? heads[k + 1] : (d.cdOff > s ? d.cdOff : len)) - s;
      if (upper < 0) upper = 0;
      let csize = rawCsize;
      if (!csize) { csize = upper; dd++; }
      else if (csize > upper) csize = upper;
      const old = this.ents.get(key);
      if (old) {
        if (old.csize !== csize || old.lo !== h || old.method !== method) {
          old.lo = h; old.csize = csize; old.method = method;
          if (!rawCsize) old.dd = true;
          fixed++;
        }
      } else {
        this.ents.set(key, { name: raw, method, csize, usize, lo: h, fromLocal: true, dd: !rawCsize });
        added++;
      }
    }
    this.localScan = { added, fixed, dd, skipped, heads: heads.length };
    d.localScan = added; d.fixed = fixed; d.dd = dd;
    return this.localScan;
  }
  has(name) { return this.ents.has(String(name).replace(/^\/+/, '').toLowerCase()); }
  async read(name) {
    const e = this.ents.get(String(name).replace(/^\/+/, '').toLowerCase());
    if (!e) return null;
    const { dv, u8 } = this;
    if (e.lo + 30 > u8.length || dv.getUint32(e.lo, true) !== 0x04034b50) throw new Error('压缩包条目损坏：' + e.name);
    const nl = dv.getUint16(e.lo + 26, true), el = dv.getUint16(e.lo + 28, true);
    const s = e.lo + 30 + nl + el;
    /* 越界要明说：subarray 会自动截断，截短的数据解压出来是半个文件或者直接失败，
       但错误发生在几百行之外，看着像「这本书就是没内容」 */
    const room = u8.length - s;
    if (room <= 0) throw new Error('条目越界（压缩包可能被截断）：' + e.name);
    /* 大小写在数据后面的条目，csize 是个上界（含 descriptor 尾巴），按剩余空间封顶 */
    const cap = e.dd ? Math.min(e.csize, room) : e.csize;
    if (s + cap > u8.length) throw new Error('条目越界（压缩包可能被截断）：' + e.name);
    if (e.method === 0) return u8.slice(s, s + (e.dd && !e.usize ? cap : Math.min(e.usize || cap, cap)));
    if (e.method !== 8) throw new Error('不支持的压缩方式：' + e.name);
    if (typeof DecompressionStream !== 'function') throw new Error('这个浏览器不支持解压 EPUB，请换成新版 Chrome / Edge / Safari');
    const data = u8.subarray(s, s + cap);
    const st = new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
    if (!e.dd) return new Uint8Array(await new Response(st).arrayBuffer());
    /* 一次读完会把上界里那点 descriptor 尾巴判成「流结束后还有数据」而整条失败，
       改成边读边收：收到流尾就停，尾巴上的报错在已有内容时不算数 */
    const rd = st.getReader();
    const parts = []; let total = 0;
    try {
      for (;;) {
        const r = await rd.read();
        if (r.done) break;
        parts.push(r.value); total += r.value.length;
      }
    } catch (err) {
      if (!total) throw err;
      try { await rd.cancel(); } catch (e2) { /* ignore */ }
    }
    const all = new Uint8Array(total);
    let o = 0;
    for (const p of parts) { all.set(p, o); o += p.length; }
    return all;
  }
  async text(name) {
    const b = await this.read(name);
    if (!b) return '';
    try { return new TextDecoder('utf-8', { fatal: true }).decode(b); }
    catch (e) { try { return new TextDecoder('gb18030').decode(b); } catch (e2) { return new TextDecoder('utf-8').decode(b); } }
  }
  blob(name) {
    const e = this.ents.get(String(name).replace(/^\/+/, '').toLowerCase());
    return new Promise((res) => {
      this.read(name).then((b) => {
        if (!b) return res('');
        const url = URL.createObjectURL(new Blob([b], { type: Epub.mime(e ? e.name : name) }));
        this.urls.push(url); res(url);
      }).catch(() => res(''));
    });
  }
  revoke() { for (const u of this.urls) { try { URL.revokeObjectURL(u); } catch (e) { /* ignore */ } } this.urls = []; }
}

/* 章标题怎么显示：一个 xhtml 被标题切成多段后，段号（R.ci+1）和目录章名（「第5章」）是两套编号，
   拼在一起就成了「第 8 章 · 第5章」这种自相矛盾的东西。这里统一规则：
     ① 标题本身带「第 N 章/节/回/卷/篇」就只显示标题，不再补任何序号；
     ② 同一文件被切成多段时，第二段起补「（续 2）」，不然几段长得一模一样；
     ③ 只有连标题都没有的章，才退回去用段号说话。 */
const CH_NUM_RE = /^第\s*[0-9０-９零一二三四五六七八九十百千万两〇]{1,8}\s*[章节回卷篇]/;
function chLabel(ch, ci) {
  const t = String((ch && ch.title) || '').trim();
  const n = ch && ch.dupNo > 1 ? `（${ch.dupNo}）` : '';
  if (!t) return `第 ${(ci | 0) + 1} 段`;
  return t + n;
}
/* 手里只有「章号 + 标题字符串」时的版本（书签、书架卡片这些地方不持有 chapters 对象） */
function chLabelOf(ci, title, dupNo) {
  const t = String(title || '').trim();
  const n = dupNo > 1 ? `（${dupNo}）` : '';
  if (!t) return `第 ${(ci | 0) + 1} 段`;
  return t + n;
}

function zipResolve(base, href) {
  let h = String(href || '').split('#')[0];
  if (!h) return '';
  try { h = decodeURIComponent(h); } catch (e) { /* 原样保留 */ }
  /* 以单个 / 开头是「包内绝对路径」，相对 OCF 根（含 mimetype 的那一层）算，不能拼在 base 后面。
     // 开头是协议相对 URL，不属于这一类，照旧走拼接后会被 sanitize 拦掉。 */
  if (h.charCodeAt(0) === 47 && h.charCodeAt(1) !== 47) base = '';
  const seg = (base + h).split('/'); const out = [];
  for (const s of seg) { if (!s || s === '.') continue; if (s === '..') out.pop(); else out.push(s); }
  return out.join('/');
}

/* SVG 从这张名单里出来了：教材的电路图、几何图、旧式 EPUB 的封面都是 SVG，
   整块丢弃等于「这页有图，你看到的是一片空白」。改成整棵清洗后保留，见 svgClean */
const EPUB_DROP = new Set(['SCRIPT', 'STYLE', 'HEAD', 'TITLE', 'NOSCRIPT', 'TEMPLATE', 'IFRAME', 'OBJECT', 'EMBED', 'VIDEO', 'AUDIO', 'CANVAS', 'FORM', 'INPUT', 'BUTTON', 'SELECT', 'TEXTAREA', 'LINK', 'META', 'BASE']);
/* 表格结构元素：这些必须原样留下（属性只留合并单元格与对齐），
   否则 sanitizeTree 会把 <td> 当成不认识的标签拆壳，单元格内容直接连成一行 */
const EPUB_TABLE = new Set(['TABLE', 'THEAD', 'TBODY', 'TFOOT', 'TR', 'TD', 'TH', 'CAPTION', 'COLGROUP', 'COL']);
const EPUB_INLINE = new Set(['A', 'ABBR', 'B', 'BDI', 'BDO', 'BIG', 'BR', 'CITE', 'CODE', 'DEL', 'DFN', 'EM', 'FONT', 'I', 'IMG', 'INS', 'KBD', 'MARK', 'Q', 'RB', 'RP', 'RT', 'RTC', 'RUBY', 'S', 'SAMP', 'SMALL', 'SPAN', 'STRONG', 'SUB', 'SUP', 'TIME', 'TT', 'U', 'VAR', 'WBR']);
const EPUB_BLK = new Set(['P', 'DIV', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'LI', 'BLOCKQUOTE', 'PRE', 'TD', 'TH', 'TR', 'SECTION', 'ARTICLE', 'HEADER', 'FOOTER', 'FIGURE', 'FIGCAPTION', 'UL', 'OL', 'DL', 'DT', 'DD', 'TABLE', 'TBODY', 'THEAD', 'TFOOT', 'CAPTION', 'ASIDE', 'NAV', 'MAIN', 'BODY', 'ADDRESS', 'CENTER', 'FIELDSET', 'LEGEND', 'HGROUP', 'DETAILS', 'SUMMARY']);
/* 高亮用 CSS Custom Highlight（Chrome 105+ / Safari 17.2+）：
   直接在 Range 上着色，不动 DOM，所以段落模型、字符偏移、以及过滤规则的重定位全都不受影响 */
const HL_OK = typeof CSS !== 'undefined' && !!CSS.highlights && typeof Highlight === 'function';
const HL_COLORS = ['y', 'g', 'b', 'p', 'v'];
const HL_NAMES = { y: '黄', g: '绿', b: '蓝', p: '粉', v: '紫' };

const EPUB_RENDER_TAG = new Set(['p', 'div', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'li', 'blockquote', 'pre', 'figure', 'figcaption', 'dd', 'dt', 'table']);

/* SVG 的清洗：删危险件、摘 on* 与 style、把 <image> 接进 data-src 通道、给没有 viewBox 的补一个、
   最后把 svg 内部的 id 全改名并同步 <use> 引用。
   最后那步不是洁癖：书里写 <use href="#x">，页面自己的图标也全是 `#i-*` 这套 id，
   不改名迟早引到我们的图标上去（那画面上就是一个莫名其妙的心形或齿轮）。
   返回 false 表示这棵 svg 里没有任何可见图形（只有 defs/style 的空壳），调用方直接扔掉。 */
function svgClean(svg, base, ex) {
  svg.querySelectorAll('script,foreignObject,iframe,embed,object,animate,animateTransform,animateMotion,set,discard')
    .forEach((x) => x.remove());
  for (const e of [svg, ...svg.querySelectorAll('*')]) {
    for (const a of [...e.attributes]) {
      const n = a.name.toLowerCase();
      if (n.startsWith('on')) e.removeAttribute(a.name);          // onload / onclick，离线页面也不给它们机会
      else if (n === 'style') e.removeAttribute(a.name);          // 书里的 width:600px 会把版心撑破
    }
  }
  for (const im of [...svg.querySelectorAll('image')]) {
    const raw = im.getAttribute('href') || im.getAttribute('xlink:href')
      || (im.getAttributeNS ? im.getAttributeNS('http://www.w3.org/1999/xlink', 'href') : '') || '';
    if (!raw) { im.remove(); continue; }
    if (/^data:/i.test(raw)) continue;
    const p = zipResolve(base, raw);
    if (p && ex.box.has(p)) { im.removeAttribute('xlink:href'); im.setAttribute('href', ''); im.setAttribute('data-src', p); }
    else im.remove();
  }
  const ART = 'path,rect,circle,ellipse,polygon,polyline,line,text,image,use';
  if (!svg.querySelector(ART)) return false;
  if (!svg.getAttribute('viewBox')) {
    /* 只有 width="800" 没有 viewBox 的图，缩宽会把内容裁掉一半：补一个与原始像素等大的框 */
    const w = parseFloat(svg.getAttribute('width')), h = parseFloat(svg.getAttribute('height'));
    if (w > 0 && h > 0) svg.setAttribute('viewBox', '0 0 ' + w + ' ' + h);
  }
  const idMap = new Map();
  let k = 0;
  for (const e of [svg, ...svg.querySelectorAll('*')]) {
    const id = e.getAttribute('id');
    if (!id) continue;
    const nid = 'rds' + (k++);
    idMap.set(id, nid);
    e.setAttribute('id', nid);
  }
  for (const u of [...svg.querySelectorAll('use')]) {
    const h = u.getAttribute('href') || u.getAttribute('xlink:href') || '';
    const nid = h.startsWith('#') ? idMap.get(h.slice(1)) : '';
    if (!nid) { u.remove(); continue; }        // 引不到的符号删掉，别让它去套页面自己的图标
    u.removeAttribute('xlink:href');
    u.setAttribute('href', '#' + nid);
  }
  return true;
}

function sanitizeTree(root, base, ex) {
  const all = [...root.querySelectorAll('*')];
  for (const el of all) {
    if (!el.parentNode) continue;
    const tag = el.tagName.toUpperCase();
    if (EPUB_DROP.has(tag)) { el.remove(); continue; }
    /* MathML：整棵子树交给浏览器排（Chrome 109+ / Safari 原生支持 MathML Core）。
       以前 math 不在白名单，会被当成不认识的标签剥壳：<msup><mi>x</mi><mn>2</mn></msup>
       于是退化成「x2」并排，分数变成两个数字挤在一行——这就是公式看起来像乱码的原因。
       这里只做两件必须的清理：摘掉 <annotation> 里的 TeX 副本（否则公式显示两遍），
       再把 math 里的 id 改名存起来（防和页面元素撞车，锚点照样能定位）。 */
    if (tag === 'MATH') {
      el.querySelectorAll('annotation, annotation-xml').forEach((x) => x.remove());
      for (const c of [el, ...el.querySelectorAll('*')]) {
        const cid = c.getAttribute && c.getAttribute('id');
        if (!cid) continue;
        c.removeAttribute('id');
        if (c === el) c.setAttribute('data-rd-id', cid.slice(0, 80));
      }
      continue;
    }
    if (el.closest && el.closest('math')) continue;   // math 的后代不再逐层剥壳
    /* SVG 整棵处理：里面的 path / g / use 都不在 EPUB_INLINE 里，
       逐层走会把它们全拆成 span，图形当场变成空气 */
    if (tag === 'SVG') { if (!svgClean(el, base, ex)) el.remove(); continue; }
    if (el.closest && el.closest('svg')) continue;
    if (EPUB_TABLE.has(tag)) {
      /* 合并单元格、表头范围、对齐是表格语义的一部分，留下；其余（style/class 之外的一切）清掉。
         style 也清：书里的 td{width:600px} 在手机版心里会把表撑破，宽度交给 CSS 自适应 */
      for (const a of [...el.attributes]) {
        const n = a.name.toLowerCase();
        if (n === 'colspan' || n === 'rowspan') { if (!/^\d{1,3}$/.test(a.value)) el.removeAttribute(a.name); continue; }
        if (n === 'scope' || n === 'align' || n === 'id') {
          if (n === 'id') { el.setAttribute('data-rd-id', a.value.slice(0, 80)); el.removeAttribute('id'); }
          continue;
        }
        if (n === 'class') { if (a.value.length > 160) el.setAttribute('class', a.value.slice(0, 160)); continue; }
        el.removeAttribute(a.name);
      }
      continue;
    }
    if (!EPUB_INLINE.has(tag)) {           // 不认识的标签：拆掉外壳，内容留下
      const sp = root.ownerDocument.createElement('span');
      /* 外壳拆了，它身上的 id 得搬走：`<h2 id="sec2">`、`<section id="c3">` 这类
         恰恰是最常见的跳转目标，丢了就等于全书的锚点都断线 */
      const idv = el.getAttribute('id');
      if (idv) sp.setAttribute('data-rd-id', idv.slice(0, 80));
      while (el.firstChild) sp.appendChild(el.firstChild);
      el.replaceWith(sp);
      continue;
    }
    for (const a of [...el.attributes]) {
      const n = a.name.toLowerCase();
      if (n === 'class') { if (a.value.length > 160) el.setAttribute('class', a.value.slice(0, 160)); continue; }
      /* id 必须留下，但改个名字存：书里到处是 a[href="#id"] 与 <p id="id">，
         整套锚点跳转都靠它。直接留 id 会跟页面自己的元素（#reader、#modal…）撞车。 */
      if (n === 'id' && a.value) { el.setAttribute('data-rd-id', a.value.slice(0, 80)); el.removeAttribute('id'); continue; }
      if (tag === 'IMG' && (n === 'src' || n === 'alt' || n === 'width' || n === 'height')) continue;
      if (tag === 'A' && n === 'href') continue;
      el.removeAttribute(a.name);
    }
    if (tag === 'IMG') {
      const src = el.getAttribute('src') || '';
      if (!src) { el.remove(); continue; }
      if (!/^data:/i.test(src)) {
        const p = zipResolve(base, src);
        if (p && ex.box.has(p)) { el.setAttribute('data-src', p); el.removeAttribute('src'); }
        else { el.remove(); continue; }
      }
      el.removeAttribute('width'); el.removeAttribute('height');
      continue;
    }
    if (tag === 'A') {
      const href = el.getAttribute('href') || '';
      el.removeAttribute('href');
      if (href) {
        if (/^(https?:|mailto:|tel:)/i.test(href)) {
          /* 外链一律不打开：离线页面跳出去会把阅读状态留在另一个页面，回来就得重开书。
             留个标记，点了给一句说明，比点了毫无反应好。 */
          el.setAttribute('data-ext', href.slice(0, 300));
        } else {
          const id = href.includes('#') ? href.slice(href.indexOf('#') + 1) : '';
          const key = href.startsWith('#') ? (base + id) : zipResolve(base, href);
          const hit = ex.notes.has(key) ? key : (id && ex.notes.has(id) ? id : '');
          if (hit) { el.setAttribute('data-note', hit); el.classList.add('rd-nref'); }
          /* 普通锚点要连路径一起存：href 可能是 ../Text/ch2.xhtml#sec3，
             只留 id 就丢了「在哪个文件里」，跨章跳转无从下手 */
          else if (id) {
            const tgt = href.startsWith('#') ? '' : (zipResolve(base, href.split('#')[0]) || '');
            el.setAttribute('data-anchor', tgt + '#' + id);
          }
        }
      }
    }
  }
}

/* 这一块里「算字」的文本：跳过注音（rt/rp）——它们只是画在字上方的小字，
   既不该进字符偏移，也不该被朗读和检索当成正文 */
/* 表格克隆：给每个单元格尾部补一个空格。
   渲染上没有任何影响（单元格末尾的空白会被折叠），但整表的文本流因此不会变成
   「甲乙丙丁」——检索、朗读、以及按字符定位的高亮都需要这个分隔 */
function tableClone(tb) {
  const c = tb.cloneNode(true);
  c.removeAttribute('style');
  c.querySelectorAll('td, th').forEach((cell) => {
    cell.appendChild(c.ownerDocument.createTextNode(' '));
    cell.removeAttribute('style');
  });
  return c;
}
function visibleText(root) {
  let out = '';
  const tw = root.ownerDocument.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let n = tw.nextNode(); n; n = tw.nextNode()) {
    if (n.parentNode && n.parentNode.closest && n.parentNode.closest('[data-rd-rt]')) continue;
    out += n.nodeValue;
  }
  return out;
}
/* 脚注容器：epub:type 里点明是 note 的，或 id 正好被某个 noteref 引用的 */
function isNoteContainer(el, ex) {
  const ty = (el.getAttribute('epub:type') || el.getAttribute('role') || '').toLowerCase();
  if (ty && /(^|[\s-])(foot|end|rear)?notes?($|[\s-])/.test(ty)) return true;
  const idv = el.getAttribute('id');
  if (idv && ex && ex.notes && ex.notes.has(idv)) return true;
  return false;
}
function normalizeTextNodes(root) {
  const tw = root.ownerDocument.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const nodes = []; for (let n = tw.nextNode(); n; n = tw.nextNode()) nodes.push(n);
  for (const n of nodes) n.nodeValue = n.nodeValue.replace(/[\s\u00a0\u3000]+/g, ' ');
  /* 首尾空格的修剪只作用在看得见的部分：不然文字层被裁了、节点里还留着空格，偏移会差一位 */
  const vis = nodes.filter((n) => !(n.parentNode && n.parentNode.closest && n.parentNode.closest('rt, rp')));
  if (vis.length) {
    vis[0].nodeValue = vis[0].nodeValue.replace(/^ /, '');
    const last = vis[vis.length - 1]; last.nodeValue = last.nodeValue.replace(/ $/, '');
  }
}

/* 书内 CSS：去掉 @import / 危险声明，把 url() 换成 blob，再把选择器限定在 #r-flow 里 */
async function scopeBookCss(css, base, ex) {
  css = css.replace(/\/\*[\s\S]*?\*\//g, '').replace(/@import[^;]+;/gi, '');
  const urls = [...css.matchAll(/url\(\s*['"]?([^'")]+)['"]?\s*\)/gi)];
  for (const m of urls) {
    const raw = m[1];
    if (/^(data:|https?:|blob:|#)/i.test(raw)) continue;
    const p = zipResolve(base, raw);
    if (!p || !ex.box.has(p)) { continue; }
    const u = await ex.box.blob(p);
    if (u) css = css.split(m[0]).join('url("' + u + '")');
  }
  const ROOT = '#r-flow';
  const ROOT_OK = /^(font|line-height|letter-spacing|word-spacing|color$|text-align|writing-mode|text-indent|font-variant|font-feature)/i;
  /* 扫花括号时跳过引号字符串：书内 CSS 里 content:"{"、font-family:"a}b" 这类写法不算罕见，
     不跳过就会把规则体截断在字符串中间，后面整段样式错位。 */
  const skipStr = (text, i) => {
    const quote = text[i];
    let q = i + 1;
    while (q < text.length) {
      if (text[q] === '\\') { q += 2; continue; }
      if (text[q] === quote) return q + 1;
      q++;
    }
    return text.length;
  };
  const openBrace = (text, from) => {
    let i = from;
    while (i < text.length) {
      const ch = text[i];
      if (ch === '"' || ch === "'") { i = skipStr(text, i); continue; }
      if (ch === '{') return i;
      i++;
    }
    return -1;
  };
  const parse = (text) => {
    let res = '', p = 0;
    let guard = 0;
    while (p < text.length) {
      if (++guard > 20000) break;             // 防呆：任何情况下都不许在这里死循环
      const brace = openBrace(text, p);
      if (brace < 0) break;
      const sel = text.slice(p, brace).trim();
      let depth = 1, q = brace + 1;
      while (q < text.length && depth) {
        const ch = text[q];
        if (ch === '"' || ch === "'") { q = skipStr(text, q); continue; }
        if (ch === '{') depth++; else if (ch === '}') depth--;
        q++;
      }
      if (q <= p) break;
      const nextP = q;                         // 每轮都从 q 往后走，continue 也不能漏掉这一步
      const body = text.slice(brace + 1, q - 1);
      if (/^@(media|supports|layer|container|document)/i.test(sel)) res += sel + '{' + parse(body) + '}';
      else if (/^@font-face/i.test(sel)) res += sel + '{' + body + '}';
      else if (sel.startsWith('@')) { /* @page 之类丢掉 */ }
      else {
        const sels = sel.split(',').map((s) => s.trim()).filter(Boolean).map((s) => {
          s = s.replace(/::?(before|after|first-line|first-letter|selection|marker)\b/gi, '').trim();
          s = s.replace(/^html\b\s*/i, '').replace(/^body\b\s*/i, '').trim();
          if (!s || s === ':root' || s === '*' || s === ROOT) return ROOT;
          if (s.startsWith(ROOT)) return s;
          return ROOT + ' ' + s;
        });
        if (!sels.length) { p = nextP; continue; }
        let out = body;
        if (sels.length === 1 && sels[0] === ROOT) {      // 落在根上：只留字体类声明，别改版心尺寸
          out = body.split(';').filter((d) => ROOT_OK.test(d.trim())).join(';');
          if (!out.trim()) { p = nextP; continue; }
        }
        res += sels.join(',') + '{' + out + '}';
      }
      p = nextP;
    }
    return res;
  };
  return parse(css);
}

/* 取消用的异常：故意和 fetch 的取消同名，上层只看 e.name === 'AbortError' 就能静默收兵 */
const abortError = () => { const e = new Error('解析已取消'); e.name = 'AbortError'; return e; };

/* 异步任务的代际：同一个 key 起了新任务，旧任务的结果就作废。
   两件事要分清——
     · AbortController 管「活干到哪停」（解析大书要真的停手，见 Epub.parse 的 sig）
     · 这里的 Task 管「结果还算不算数」（章节已经读回来了，只是用户又要了别的章）
   以前每条异步链各写一套 loadSeq / srSeq，新加一条链就得再学一遍规矩；
   现在只有两步：开工 Task.start(key)，每个 await 之后 if (!tk.alive()) return。 */
const Task = {
  gen: new Map(),
  /* 领一个号：同 key 的旧任务立刻变「不算数」 */
  start(key) {
    const n = (this.gen.get(key) || 0) + 1;
    this.gen.set(key, n);
    return { key, n, alive: () => this.gen.get(key) === n };
  },
  /* 只作废、不新领（关书、清空这类「不需要后继任务」的场合） */
  cancel(key) { this.gen.set(key, (this.gen.get(key) || 0) + 1); },
};

const Epub = {
  mime(name) {
    const e = (/\.([a-z0-9]+)$/i.exec(String(name)) || [])[1] || '';
    const k = e.toLowerCase();
    if (k === 'png') return 'image/png';
    if (k === 'jpg' || k === 'jpeg') return 'image/jpeg';
    if (k === 'gif') return 'image/gif';
    if (k === 'webp') return 'image/webp';
    if (k === 'svg') return 'image/svg+xml';
    if (k === 'css') return 'text/css';
    if (k === 'woff') return 'font/woff';
    if (k === 'woff2') return 'font/woff2';
    if (k === 'ttf') return 'font/ttf';
    if (k === 'otf') return 'font/otf';
    if (k === 'xhtml' || k === 'html' || k === 'htm') return 'application/xhtml+xml';
    return 'application/octet-stream';
  },

  /* 一个 xhtml → 一组块（每块：tag/cls/html/text） */
  blocksOf(html, base, ex) {
    const doc = new DOMParser().parseFromString(html, 'text/html');
    const body = doc.body || doc.documentElement;
    if (!body) return [];
    /* EPUB3 的封面常写成 <svg viewBox><image xlink:href="cover.jpg"/></svg>：
       SVG 在清洗时是整块丢弃的，结果封面图凭空消失。先把 svg 里那张图挑出来换成 img，
       剩下的（装饰线、纯矢量字）照旧交给清洗去删。 */
    for (const svg of [...doc.querySelectorAll('svg')]) {
      const im = svg.querySelector('image');
      const href = im && (im.getAttribute('xlink:href') || im.getAttribute('href')
        || (im.getAttributeNS ? im.getAttributeNS('http://www.w3.org/1999/xlink', 'href') : ''));
      if (!href) continue;
      const img = doc.createElement('img');
      img.setAttribute('src', href);
      const alt = (im.getAttribute('alt') || svg.getAttribute('aria-label') || '').slice(0, 80);
      if (alt) img.setAttribute('alt', alt);
      svg.replaceWith(img);
    }
    const raw = [];
    const flush = (arr, tag, cls) => {
      if (!arr.length) return;
      raw.push({ tag: tag || 'p', cls: cls || '', nodes: arr.splice(0, arr.length) });
    };
    const walk = (parent, tag, cls) => {
      const arr = [];
      for (const c of [...parent.childNodes]) {
        if (c.nodeType === 3) { if (c.nodeValue.trim()) arr.push(c.cloneNode(true)); continue; }
        if (c.nodeType !== 1) continue;
        const t = c.tagName.toUpperCase();
        if (EPUB_DROP.has(t)) continue;
        if (t === 'BR') { arr.push(c.cloneNode(true)); continue; }
        /* 章末脚注 / 尾注：不进正文流。留在流里的话它会占版面、被朗读念、被全文检索命中，
           而它的文字本来就在 ex.notes 里，点角标弹层照样看得到 */
        if (EPUB_BLK.has(t) && isNoteContainer(c, ex)) continue;
        if (!EPUB_BLK.has(t)) { arr.push(c.cloneNode(true)); continue; }
        /* 表格整块走：交给 walk 递归会把每个 td 摊成独立段落，
           行列信息全丢，读起来是「甲乙丙丁」一串 */
        if (t === 'TABLE') {
          flush(arr, tag, cls);
          /* 这里在 myCls 声明之前，类名就地算，别引用它 */
          const tcls = ((cls || '') + ' ' + (c.getAttribute('class') || '')).trim().slice(0, 160);
          raw.push({ tag: 'table', cls: tcls, nodes: [tableClone(c)] });
          continue;
        }
        flush(arr, tag, cls);
        if (t === 'HR') { raw.push({ tag: 'div', cls: '', nodes: [], hr: true }); continue; }
        const myCls = ((cls || '') + ' ' + (c.getAttribute('class') || '')).trim().slice(0, 160);
        const hasBlk = [...c.children].some((x) => EPUB_BLK.has(x.tagName.toUpperCase()));
        if (!hasBlk) {
          const lt = t.toLowerCase();
          raw.push({ tag: EPUB_RENDER_TAG.has(lt) ? lt : 'p', cls: myCls, nodes: [c.cloneNode(true)], whole: true });
        } else {
          // 容器型元素（blockquote / section / li 里再套 p）：把容器语义带成 class，内层段落照样逐块排
          const extra = t === 'BLOCKQUOTE' ? 'rd-bQ' : (t === 'LI' ? 'rd-bLi' : '');
          const nt = t === 'LI' ? 'li' : (t === 'PRE' ? 'pre' : 'p');
          walk(c, nt, (myCls + ' ' + extra).trim());
        }
      }
      flush(arr, tag, cls);
    };
    walk(body, 'p', '');

    const out = [];
    for (const r of raw) {
      if (r.hr) { out.push({ tag: 'div', k: 'hr', cls: 'rd-bHr', html: '', text: '' }); continue; }
      const box = document.createElement('div');
      const src = r.whole ? r.nodes[0] : null;
      /* whole 块只搬子节点，源元素自己（及其 id）会被扔掉。`<h2 id="sec2">`、`<p id="fn">` 正是
         全书最常见的跳转目标，先把 id 抄下来，清洗完再补到首个子元素上 */
      const srcId = src && src.getAttribute ? (src.getAttribute('id') || '') : '';
      if (src) { while (src.firstChild) box.appendChild(src.firstChild); }
      else for (const n of r.nodes) box.appendChild(n);
      sanitizeTree(box, base, ex);
      if (srcId) {
        const f = box.firstChild;
        if (f && f.nodeType === 1) f.setAttribute('data-rd-id', srcId.slice(0, 80));
        else {
          const sp = document.createElement('span');
          sp.setAttribute('data-rd-id', srcId.slice(0, 80));
          while (box.firstChild) sp.appendChild(box.firstChild);
          box.appendChild(sp);
        }
      }
      normalizeTextNodes(box);
      /* 给注音打标：DOM 里留着渲染，算字和取字符矩形时按标记跳过 */
      box.querySelectorAll('rt, rp').forEach((e) => e.setAttribute('data-rd-rt', '1'));
      const text = visibleText(box);
      const hasImg = !!box.querySelector('img, svg');
      if (!text && !hasImg) continue;
      const tag = EPUB_RENDER_TAG.has(r.tag) ? r.tag : 'p';
      out.push({ tag, k: tag === 'table' ? 'tbl' : (/^h[1-6]$/.test(tag) ? 'h' : (hasImg && !text ? 'fig' : 'p')), cls: r.cls || '', html: box.innerHTML.trim(), text });
    }
    return out;
  },

  /* 整本：返回 { title, author, text, chapters, epub:{box, notes, css} } */
  /* 解析一本书，顺序就是 EPUB 规范本身的引用链，跳一步就会拿不到东西：
       META-INF/container.xml → 找到 .opf 清单 → 清单里的 manifest / spine / metadata
       → 目录（先 nav 后 ncx，两者都可能没有或都是假的）→ 逐章读 xhtml → 拆块
     三条兜底：container 里没写 rootfile 就全包搜 .opf；manifest 里没有 nav 就退回 ncx；
     spine 顺序才是阅读顺序，manifest 只是清单，别拿它排章。 */
  /* sig：可选的取消信号。解析大书要几秒，用户中途关书/换书时不该继续白烧 CPU */
  async parse(file, fallbackTitle, sig) {
    const box = new ZipBox(await file.arrayBuffer());
    const cont = box.has('META-INF/container.xml') ? await box.text('META-INF/container.xml') : '';
    let opfPath = '';
    if (cont) {
      const m = /<rootfile[^>]*full-path\s*=\s*"([^"]+)"/i.exec(cont) || /<rootfile[^>]*full-path\s*=\s*'([^']+)'/i.exec(cont);
      if (m) opfPath = m[1];
    }
    if (!opfPath) opfPath = [...box.ents.keys()].find((k) => k.endsWith('.opf')) || '';
    if (!opfPath) throw new Error('EPUB 里找不到 .opf 清单文件');
    opfPath = zipResolve('', opfPath);
    const opfSrc = await box.text(opfPath);
    if (!opfSrc) throw new Error('EPUB 清单读不出来');
    const opf = new DOMParser().parseFromString(opfSrc, 'application/xml');
    const base = opfPath.includes('/') ? opfPath.slice(0, opfPath.lastIndexOf('/') + 1) : '';
    const dc = (tag) => {
      const el = opf.getElementsByTagName('dc:' + tag)[0] || opf.getElementsByTagName(tag)[0];
      return el && el.textContent ? el.textContent.replace(/\s+/g, ' ').trim() : '';
    };
    const title = dc('title') || fallbackTitle || '';
    const author = (dc('creator') || dc('contributor') || '').replace(/\s*[（(].*?[）)]\s*$/, '');

    /* 书目信息。以前只取 title / creator，其余全白丢：
       · 语言、出版日期、出版社、ISBN、简介、主题词（dc:subject）
       · 系列：EPUB3 的 belongs-to-collection + group-position，老书用 calibre:series
       · rendition:layout=pre-paginated 是固定版式（画册/绘本），现在按流式排会错位，先标出来 */
    const metaText = (v, n) => String(v || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, n || 200);
    const info = {
      lang: metaText(dc('language'), 20),
      date: metaText(dc('date'), 10),
      publisher: metaText(dc('publisher'), 60),
      isbn: '',                                    /* 见下面：dc:identifier 可能是 UUID，只有像 ISBN 才认 */
      desc: metaText(dc('description'), 400),
      subjects: [],                                 /* dc:subject：可以当标签用的分类词 */
      series: '',
      seriesIndex: 0,
      fixed: false,
    };
    {
      const idv = metaText(dc('identifier'), 60);
      if (/isbn/i.test(idv)) info.isbn = idv.replace(/^urn:isbn:/i, '').replace(/[^0-9Xx-]/g, '').slice(0, 17);
      for (const el of opf.getElementsByTagName('dc:subject')) {
        const t = metaText(el.textContent, 40);
        if (t && !info.subjects.includes(t) && info.subjects.length < 6) info.subjects.push(t);
      }
      for (const el of opf.getElementsByTagName('meta')) {
        const prop = (el.getAttribute('property') || '').toLowerCase();
        const name = (el.getAttribute('name') || '').toLowerCase();
        const val = (el.getAttribute('content') || el.textContent || '').trim();
        if (!val) continue;
        /* 一个 collection 可能不是「系列」（比如套装），这里不做区分：
           第一个声明当系列名，对同人/轻小说这类书够用 */
        if (!info.series && (prop === 'belongs-to-collection' || name === 'calibre:series')) info.series = metaText(val, 40);
        if (!info.seriesIndex && (prop === 'group-position' || name === 'calibre:series_index')) info.seriesIndex = parseFloat(val) || 0;
        if (prop === 'rendition:layout' && /pre-?paginated/i.test(val)) info.fixed = true;
      }
    }

    const items = new Map();
    const xhtmlItems = [];          // 只为「nav 没标 properties」的书留个探测名单
    let navPath = '', ncxPath = '', coverImg = '';
    for (const it of opf.getElementsByTagName('item')) {
      const id = it.getAttribute('id'), href = it.getAttribute('href'), mt = (it.getAttribute('media-type') || '').toLowerCase(), pr = it.getAttribute('properties') || '';
      if (!href) continue;
      const p = zipResolve(base, href);
      items.set(id, { path: p, type: mt });
      if (/x?html/i.test(mt)) xhtmlItems.push({ id: id || '', path: p });
      if (/\bnav\b/.test(pr)) navPath = p;
      if (/\bcover-image\b/.test(pr)) coverImg = p;
      if (mt === 'application/x-dtbncx+xml') ncxPath = p;
      if (mt === 'text/css') { /* 只作兜底，正文里引用到再收 */ }
    }
    /* EPUB3 的 nav 靠 manifest 里的 properties="nav" 找。可自制书里这一格经常是空的
       （国内工具链尤其常见），于是整本书的目录直接消失、只剩按 h1 猜出来的章名。
       兜底：清单里 xhtml 的文件名或 id 叫 nav / toc / contents / 目录，就按 nav 读一次。
       真读错了也不致命——里面没有 <nav> 就退回它的 <ol>，正好是「书自带目录页」那种写法。 */
    if (!navPath && xhtmlItems.length) {
      const byName = xhtmlItems.find((it) => /(^|\/)(nav|toc|contents|toc[-_]?[a-z0-9]*|目录|目次)\.x?html?$/i.test(it.path));
      const byId = xhtmlItems.find((it) => /^(nav|toc|ncx|contents)$/i.test(it.id));
      const pick = byName || byId;
      if (pick) navPath = pick.path;
    }
    /* 老式写法：<meta name="cover" content="item-id"> 或 <guide><reference type="cover"> */
    if (!coverImg) {
      const mt = [...opf.getElementsByTagName('meta')].find((m) => (m.getAttribute('name') || '').toLowerCase() === 'cover');
      const cid = mt && (mt.getAttribute('content') || '').trim();
      if (cid && items.get(cid)) coverImg = items.get(cid).path;
    }
    if (!coverImg) {
      const rf = [...opf.getElementsByTagName('reference')].find((r) => /\bcover\b/i.test(r.getAttribute('type') || ''));
      const h = rf && rf.getAttribute('href');
      if (h) { const p = zipResolve(base, h); if (p && /\.(jpe?g|png|gif|webp|avif|bmp|svg)$/i.test(p)) coverImg = p; }
    }
    const spineEl = opf.getElementsByTagName('spine')[0];
    if (!spineEl) throw new Error('EPUB 缺少 spine（阅读顺序）');
    if (spineEl.getAttribute('toc')) { const it = items.get(spineEl.getAttribute('toc')); if (it) ncxPath = it.path; }
    const seq = [];
    for (const ir of spineEl.getElementsByTagName('itemref')) {
      const it = items.get(ir.getAttribute('idref'));
      if (!it || !it.path) continue;
      if (!/\.x?html?$/i.test(it.path)) continue;
      seq.push(it.path);
    }
    /* 空 spine 先不判死：有的书 spine 一项都没有，目录却是全的，
       下面按目录补齐之后再判（见 tocTree 之后那段） */

    const toc = new Map(); const tocList = new Map();
    const addToc = (p, t) => {
      if (!p || !t) return;
      if (!toc.has(p)) toc.set(p, t);
      const arr = tocList.get(p) || []; if (!arr.includes(t)) arr.push(t); tocList.set(p, arr);
    };
    /* 目录树：depth 决定缩进；path 为空的是「卷」这类纯分组标题，不是章。
       老做法是把所有 <a> 平铺成一张表，层级就丢了——分卷的书目录会变成一长串。 */
    const tocTree = [];
    const landmarks = [];      /* 书自己声明的「封面 / 正文 / 注释 / 版权页」，见下面的 landmarks nav */
    const navTitle = (el) => (el.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 60);
    const navOwnText = (li) => {
      const cp = li.cloneNode(true);
      cp.querySelectorAll('ol,ul').forEach((x) => x.remove());
      return navTitle(cp);
    };
    if (navPath) {
      const s = await box.text(navPath);
      if (s) {
        const d = new DOMParser().parseFromString(s, 'text/html');
        const navs = [...d.querySelectorAll('nav')];
        const root = navs.find((n) => /toc/i.test(n.getAttribute('epub:type') || n.getAttribute('type') || '')) || navs[0] || d.body;
        const walkNav = (ol, depth) => {
          for (const li of [...ol.children]) {
            if (li.tagName !== 'LI') continue;
            const a = [...li.children].find((x) => x.tagName === 'A' && x.hasAttribute('href'));
            const sub = [...li.children].find((x) => x.tagName === 'OL' || x.tagName === 'UL');
            if (a) {
              /* #frag 不能丢：分节细的书一章挂三项（第1节/第2节/第3节），
                 剁掉就是三个一模一样的「跳章首」，点了半天还在原地 */
              const raw = a.getAttribute('href') || '';
              const frag = raw.indexOf('#') > 0 ? raw.slice(raw.indexOf('#') + 1) : '';
              const p = (zipResolve(base, raw) || '').split('#')[0];
              const t = navTitle(a);
              if (p && t) { addToc(p, t); tocTree.push({ title: t, path: p, frag, depth }); }
            } else {
              const t = navOwnText(li);
              if (t) tocTree.push({ title: t, path: null, depth });
            }
            if (sub) walkNav(sub, depth + 1);
          }
        };
        /* landmarks：省掉「拿文件名猜哪一页是封面」这种碰运气，也给目录面板一排快捷跳转。
           这里保留 href 里的 #id，跳转交给 goAnchor 处理 */
        const lm = navs.find((n) => /landmarks/i.test(n.getAttribute('epub:type') || ''));
        if (lm) for (const a of lm.querySelectorAll('a[href]')) {
          /* zipResolve 会把 #frag 剁掉（它只认路径），这里自己接回来：
             封面这一条常常只指到章首，注释那一条要靠 #id 才落得准 */
          const href = a.getAttribute('href') || '';
          const frag = href.includes('#') ? href.slice(href.indexOf('#')) : '';
          const raw = (zipResolve(base, href) || '') + frag;
          const t = navTitle(a);
          if (raw && t && landmarks.length < 12) landmarks.push({ title: t, path: raw, type: (a.getAttribute('epub:type') || '').split(/\s+/)[0] || '' });
        }
        const firstList = root && root.querySelector('ol,ul');
        if (firstList) walkNav(firstList, 0);
        if (!tocTree.length && root) {   // 个别书的 nav 不带 li，退回平铺
          for (const a of root.querySelectorAll('a[href]')) {
            const raw = a.getAttribute('href') || '';
            const frag = raw.indexOf('#') > 0 ? raw.slice(raw.indexOf('#') + 1) : '';
            const p = (zipResolve(base, raw) || '').split('#')[0];
            const t = navTitle(a);
            if (p && t) { addToc(p, t); tocTree.push({ title: t, path: p, frag, depth: 0 }); }
          }
        }
      }
    }
    if (!toc.size && ncxPath) {
      const s = await box.text(ncxPath);
      if (s) {
        const d = new DOMParser().parseFromString(s, 'application/xml');
        const walkNcx = (el, depth) => {
          for (const np of [...el.children]) {
            if (np.nodeName !== 'navPoint') continue;
            const ce = [...np.children].find((x) => x.nodeName === 'content');
            const ne = [...np.children].find((x) => x.nodeName === 'navLabel');
            const src = ce ? (ce.getAttribute('src') || '') : '';
            const frag = src.indexOf('#') > 0 ? src.slice(src.indexOf('#') + 1) : '';
            const p = src ? (zipResolve(base, src) || '').split('#')[0] : '';
            const t = ((ne && ne.textContent) || '').replace(/\s+/g, ' ').trim().slice(0, 60);
            if (p && t) { addToc(p, t); tocTree.push({ title: t, path: p, frag, depth }); }
            else if (t) tocTree.push({ title: t, path: null, frag: '', depth });
            walkNcx(np, depth + 1);       // 子 navPoint 就是下一层
          }
        };
        /* 起点必须是 navMap：navPoint 全在它下面，从 <ncx> 直接往下走一个也碰不到，
           EPUB2 的书（没有 nav.xhtml，只有 toc.ncx）目录会整个空掉 */
        walkNcx(d.getElementsByTagName('navMap')[0] || d.documentElement, 0);
      }
    }

    /* spine 残缺的书：有的转换工具只往 spine 里塞一节，其余几百节全靠目录指过去。
       只按 spine 读就成了「目录齐、正文只有开头」—— 目录里列得出来、点进去也读不到。
       所以把目录指到、manifest 里确实存在的正文文件，按目录顺序补在 spine 后面。
       只在漏掉的比 spine 里有的还多时才补（1 项 spine 配 300 项目录），
       普通的「漏个封面 / 版权页」不在此列 */
    let spineFilled = 0;
    {
      const byPath = new Map();
      for (const it of items.values()) if (it.path) byPath.set(it.path.toLowerCase(), it.path);
      const seen = new Set(seq.map((p) => p.toLowerCase()));
      const extra = [];
      for (const n of tocTree) {
        const p = n && n.path;
        if (!p) continue;
        const k = p.toLowerCase();
        if (seen.has(k) || !byPath.has(k)) continue;
        seen.add(k); extra.push(byPath.get(k));
      }
      if (extra.length >= Math.max(2, seq.length)) { seq.push(...extra); spineFilled = extra.length; }
    }
    if (!seq.length) throw new Error('这本书里没有可读的正文');

    const ex = { box, notes: new Map(), css: [], seenCss: new Set(), map: new Map(), cssText: null };
    for (const id of items.keys()) {
      const it = items.get(id);
      if (it.type === 'text/css' && it.path) ex.css.push({ path: it.path, base: it.path.slice(0, it.path.lastIndexOf('/') + 1) });
    }
    // 脚注文本：先把每节 note 元素的文字收起来，供 noteref 弹层用
    const noteDocs = new Map();
    for (const path of seq) {
      if (sig && sig.aborted) throw abortError();
      const s = await box.text(path).catch(() => '');
      if (!s) continue;
      const d = new DOMParser().parseFromString(s, 'text/html');
      const secBase = path.slice(0, path.lastIndexOf('/') + 1);
      let any = false;
      for (const el of d.querySelectorAll('[epub\\:type], [role]')) {
        const ty = (el.getAttribute('epub:type') || el.getAttribute('role') || '');
        if (!/note|footnote|endnote|rearnote|doc-endnote/i.test(ty)) continue;
        const idv = el.getAttribute('id');
        if (!idv) continue;
        const t = (el.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 800);
        if (!t) continue;
        ex.notes.set(idv, t); ex.notes.set(secBase + idv, t); any = true;
      }
      if (any) noteDocs.set(path, d);
    }

    const chunks = [];
    const coverBlocks = [];   // 封面/扉页那种整节只有一张图的页：不单独成章，图要留住（存 path 备查）
    /* 读不出来的节：以前这里 `catch (e) { continue; }`，一整本书丢了半本也毫无声息，
       用户看到的只是「能打开、只有目录、字数偏少」。现在逐条记下来，最后一次性报出去 */
    const lost = [];
    let localTried = false;
    for (let i = 0; i < seq.length; i++) {
      /* 取消检查点：关书/换书后在这里掉头，不必等整本解析完 */
      if (sig && sig.aborted) throw abortError();
      const path = seq[i];
      /* 中央目录里没有这一条：条目数被 uint16 截断、或中间有坏记录被跳过，都会这样。
         兜一次底 —— 扫本地文件头重建索引，整个解析只做一次，正常书走不到 */
      if (!box.has(path) && !localTried) {
        localTried = true;
        try { box.rebuildFromLocal(); } catch (e) { /* 扫不动就按缺失处理 */ }
      }
      let html = '';
      try { html = await box.text(path); } catch (e) { lost.push({ path, why: (e && e.message) || String(e) }); continue; }
      if (!html) { if (!box.has(path)) lost.push({ path, why: '压缩包里没有这个文件' }); continue; }
      const secBase = path.slice(0, path.lastIndexOf('/') + 1);
      // 本节引用的样式表
      const d = noteDocs.get(path) || new DOMParser().parseFromString(html, 'text/html');
      for (const ln of d.querySelectorAll('link[rel~="stylesheet"][href], link[type="text/css"][href]')) {
        const p = zipResolve(secBase, ln.getAttribute('href'));
        if (p && box.has(p) && !ex.seenCss.has(p)) { ex.seenCss.add(p); ex.css.push({ path: p, base: p.slice(0, p.lastIndexOf('/') + 1) }); }
      }
      for (const st of d.querySelectorAll('style')) {
        const key = 'inline:' + path + ':' + ex.css.length;
        ex.css.push({ inline: st.textContent || '', base: secBase, key });
      }
      let blocks = this.blocksOf(html, secBase, ex);
      if (!blocks.length) continue;
      // 封面页 / 扉页：整节只有一张图，且目录或文件名摆明了是封面，就不占一章
      if (blocks.length === 1 && blocks[0].k === 'fig' && /封面|cover|书架|扉页|titlepage/i.test((toc.get(path) || '') + ' ' + path)) { coverBlocks.push({ path, blk: blocks[0] }); continue; }
      const defTitle = toc.get(path) || this.head(html) || `第 ${i + 1} 节`;
      /* 目录标题按「一次一个」消耗：同一页里正文常有一行字和目录项同名（整页只有一句「插图」的
         插图占位页就是典型），否则那一行也会被当成标题切走，切出两个空块、整章被丢掉 */
      const heads = new Set(tocList.get(path) || []);
      /* 没有目录的书（nav 与 ncx 都没有、或都空）目录面板只有「第 1 节、第 2 节」那几行，
         因为一章就是一个 xhtml。可有一类书整本塞进一个 xhtml，标题只写成 <h1>/<h2>——
         那样连章都只有一章。这里在无目录时按标题标签自己切：
         取全书第一个「出现两次以上」的标题层级（只出现一次的多半是书名，切了会切出空章）。 */
      let autoTag = '';
      if (!tocTree.length) {
        for (const lv of ['h1', 'h2', 'h3']) {
          if (blocks.filter((b) => b.tag === lv && b.text && b.text.length <= 60).length >= 2) { autoTag = lv; break; }
        }
      }
      const RE_TOCHEAD = /^第[0-9０-９零一二三四五六七八九十百千万两〇]{1,8}[章节回卷篇话部集幕折](\s|$)/;
      /* 无目录时放宽一点：楔子 / 尾声 / 番外 / Chapter 1 这些以前不认，整本会被并成一章 */
      const RE_AUTOHEAD = /^(楔子|序章|序言|引子|前言|尾声|终章|终曲|后记|番外|附录|Chapter\s+\d+|Part\s+\d+)/i;
      const isHead = (b) => {
        if (!b.text || b.text.length > 60) return false;
        if (heads.has(b.text)) { heads.delete(b.text); return true; }
        if (autoTag && b.tag === autoTag) return true;
        if (RE_TOCHEAD.test(b.text) && b.text.length <= 34) return true;
        if (!tocTree.length && b.text.length <= 24 && RE_AUTOHEAD.test(b.text)) return true;
        return false;
      };
      /* 标题块被吃掉、只留成章名，它身上的 id 就跟着消失——于是 a[href="#sec2"] 无处可落。
         所以切分时把每个标题块的 data-rd-id 记在 chunk 上：锚点找不到元素时，
         只要落在这块里，就说明「目标就是这个标题」，跳到章首即可。 */
      const idsOf = (b) => {
        const m = /data-rd-id="([^"]{1,80})"/g; const out = []; let r;
        while ((r = m.exec(b.html || ''))) out.push(r[1]);
        return out;
      };
      let cur = { title: '', blocks: [], ids: [] };
      const parts = [];
      for (const b of blocks) {
        if (isHead(b)) { if (cur.title || cur.blocks.length) parts.push(cur); cur = { title: b.text.replace(/\s+/g, ' ').trim().slice(0, 60), blocks: [], ids: idsOf(b) }; }
        else cur.blocks.push(b);
      }
      if (cur.title || cur.blocks.length) parts.push(cur);
      for (const part of parts) {
        const t = (part.title || defTitle).slice(0, 60);
        const bl = part.blocks.slice();
        /* 首块文字和章名一模一样时去掉它，免得「插图」再重复一行。
           但只剩这一块时必须留着：删完这章就空了，目录里点那一项会被 ciOf 回退到下一章，
           点了像没反应。留着并打 dupT，渲染时跳过章标题行，正文里那行字还在。 */
        if (bl.length > 1 && bl[0] && bl[0].text === t) bl.shift();
        else if (bl.length === 1 && bl[0] && bl[0].text === t) bl[0] = { ...bl[0], dupT: true };
        if (!bl.length) continue;
        chunks.push({ title: t, blocks: bl, src: path, ids: part.ids || [] });
      }
    }
    /* 封面图不单独占一章，直接并到第一章最前面：打开书第一页就是封面，翻一下进正文。
       这样章节区间不出现 start===end 的零宽章，书签/高亮/进度的绝对偏移体系不受影响。 */
    if (coverBlocks.length && chunks.length) chunks[0].blocks = coverBlocks.map((c) => ({ ...c.blk, cover: true })).concat(chunks[0].blocks);
    else if (coverBlocks.length) chunks.push({ title: '封面', blocks: coverBlocks.map((c) => ({ ...c.blk, cover: true })), src: coverBlocks[0].path });
    else if (coverImg && chunks.length) {
      /* 封面页本身没被认成「纯图页」（带书名/出版社文字、或被清洗掉），但 opf 明说了封面是哪张图：
         只要全书任何一块都还没用上这张图，就把它补到第一章最前，和图页并章的观感一致 */
      const used = chunks.some((c) => c.blocks.some((b) => b.html && b.html.includes(coverImg)));
      if (!used) chunks[0].blocks = [{ tag: 'div', k: 'fig', cls: 'rd-bFig', html: '<img data-src="' + coverImg.replace(/&/g, '&amp;').replace(/"/g, '&quot;') + '" alt="封面">', text: '', cover: true }].concat(chunks[0].blocks);
    }
    /* 纯图章（整节只有插图，没有可读文字）通常不单独占一章：并到下一章开头，最后一章才并回上一章。
       否则它是个 start===end 的零宽章 —— 目录里点进去一片空白，翻页时也容易被当成空块跳过。
       但图片书（漫画）正好相反：每一页就是一张整页图，并完只剩一章，目录几百项全指向同一节，
       翻页也没了分页。所以先判是不是图片书：章数 ≥ 5 且一半以上的章「只有图、没有可读文字」。 */
    const figOnly = chunks.filter((c) => c.blocks.length && c.blocks.some((b) => b.k === 'fig')
      && !c.blocks.some((b) => b.text && b.text.trim())).length;
    const imageBook = chunks.length >= 5 && figOnly >= chunks.length * 0.5;
    if (chunks.length > 1 && !imageBook) {
      for (let i = chunks.length - 1; i >= 0; i--) {
        const ch = chunks[i];
        if (!ch) continue;
        if (!ch.blocks.length) { chunks.splice(i, 1); continue; }
        if (!ch.blocks.some((b) => b.k === 'fig')) continue;
        if (ch.blocks.some((b) => b.text && b.text.trim())) continue;
        if (i + 1 < chunks.length) { chunks[i + 1].blocks = ch.blocks.concat(chunks[i + 1].blocks); chunks.splice(i, 1); }
        /* i === 0 且只剩这一章：唯一的章是纯图，删了书就空了 —— 留着。
           以前这里直接写 chunks[i-1].blocks，整本书都是图时会取到 chunks[-1] 当场崩掉 */
        else if (i > 0) { chunks[i - 1].blocks = chunks[i - 1].blocks.concat(ch.blocks); chunks.splice(i, 1); }
      }
    }
    if (!chunks.length) throw new Error('这本书里没有可读的正文'
      + (lost.length ? '：' + lost.length + ' 节的正文一个都没读出来（' + lost[0].why + '）' : ''));
    /* 一个 xhtml 被 h1/h2 切成多段是常事，但那几段往往是**不同的节**（第二节、第三节），
       标题本身已经清楚，不该补「续」。真正需要区分的只有一种：同一个文件里标题一模一样地
       出现好几次（占位页、同名小节）。所以记的是「同名标题的第几次」，不是「第几段」。 */
    const titleSeq = new Map();
    for (const c of chunks) {
      const k = (c.src || '') + '\u0000' + (c.title || '');
      const n = (titleSeq.get(k) || 0) + 1; titleSeq.set(k, n); c.dupNo = n;
    }

    let text = ''; const chapters = [];
    for (const ch of chunks) {
      let body = ''; const blocks = [];
      for (const b of ch.blocks) {
        const off = body.length;
        blocks.push({ off, tag: b.tag, k: b.k, cls: b.cls, html: b.html, text: b.text, cover: b.cover, dupT: b.dupT });
        if (b.text) { body += b.text; body += '\n'; }
      }
      if (body.endsWith('\n')) body = body.slice(0, -1);
      const start = text.length;
      text += body;
      chapters.push({ title: ch.title, start, end: start + body.length, blocks, src: ch.src, ids: ch.ids || [], dupNo: ch.dupNo || 1 });
      text += '\n';
    }
    /* 目录项按 path 找回章号：同一节被拆成多段时取第一段。
       nav 指向的节有可能压根没成章（封面页并进了第一章、或那节只有页眉页脚），
       这时沿 spine 顺序落到它后面最近的一章，而不是丢成灰字 —— 点不动比点偏更难受。 */
    const bySrc = new Map();
    chapters.forEach((c, i) => { if (c.src && !bySrc.has(c.src)) bySrc.set(c.src, i); });
    const ciOf = (p) => {
      if (!p) return -1;
      if (bySrc.has(p)) return bySrc.get(p);
      const at = seq.indexOf(p); if (at < 0) return -1;
      for (let i = at + 1; i < seq.length; i++) if (bySrc.has(seq[i])) return bySrc.get(seq[i]);
      for (let i = at - 1; i >= 0; i--) if (bySrc.has(seq[i])) return bySrc.get(seq[i]);
      return -1;
    };
    const seenToc = new Set();
    const tree = [];
    for (const n of tocTree) {
      const ci = ciOf(n.path);
      /* 目录项文字为空的书不少见（<a href="c1.xhtml"></a>，靠图或样式撑版面）：
         这种条目以前直接丢，目录里就是「凭空少几章」。既然已经知道它指向哪一章，
         就拿那一章自己的标题补上，补不出来才丢 */
      const t = n.title || (ci >= 0 ? chapters[ci].title : '');
      if (!t) continue;
      const k = t + '\u0000' + (n.path || '') + '\u0000' + (n.frag || '');
      if (seenToc.has(k)) continue;
      seenToc.add(k);
      tree.push({ ...n, title: t, ci });
    }
    /* 结构诊断挂在 ex 上：阅读器据此告诉用户「有 N 章读不出来」，
       而不是让人对着一本只有目录的书猜自己是不是打开方式错了 */
    ex.diag = {
      bytes: box.diag.bytes, entries: box.ents.size, n: box.diag.n, walked: box.diag.walked,
      gaps: box.diag.gaps, zip64: box.diag.zip64, fromLocal: box.diag.localScan,
      zeroSize: box.diag.zeroSize, empty: box.diag.empty, fixed: box.diag.fixed, dd: box.diag.dd,
      local: box.localScan || null, cdOff: box.diag.cdOff,
      spine: seq.length - spineFilled, spineFilled, imageBook, figPages: figOnly,
      lost: lost.length, samples: lost.slice(0, 5), spineHead: seq.slice(0, 5),
    };
    return { title, author, text, chapters, epub: ex, toc: tree, info, landmarks };
  },

  head(html) {
    const doc = new DOMParser().parseFromString(html, 'text/html');
    for (const sel of ['h1', 'h2', 'h3', 'title']) {
      const el = doc.querySelector(sel);
      const t = el && el.textContent ? el.textContent.replace(/\s+/g, ' ').trim() : '';
      if (t) return t.slice(0, 60);
    }
    return '';
  },

  /* 第一次打开时把书内 CSS 处理成可注入的文本（图片/字体的 blob 也在这里建） */
  async prepare(ex) {
    if (ex.cssText != null) return ex.cssText;
    const parts = [];
    for (const item of ex.css) {
      let src = item.inline != null ? item.inline : await ex.box.text(item.path);
      if (!src) continue;
      parts.push(await scopeBookCss(src, item.base, ex));
    }
    ex.cssText = parts.join('\n');
    return ex.cssText;
  },

  /* 把块里 <img data-src> 换成 blob url */
  async hydrate(root, ex) {
    const imgs = [...root.querySelectorAll('img[data-src], image[data-src]')];
    for (const im of imgs) {
      const p = im.getAttribute('data-src');
      let u = ex.map && ex.map.get(p);
      if (!u) { u = await ex.box.blob(p); if (u) ex.map.set(p, u); }
      /* SVG 的内嵌图属性叫 href，被清过的外部引用还留着 href="" 占位，删除时整个 <image> 一起走 */
      if (u) {
        if (im.tagName.toLowerCase() === 'image') im.setAttribute('href', u);
        else {
          im.setAttribute('src', u);
          /* 长条图（高宽比 > 2.5，网页长漫与整页竖图都是）：按高度卡会把整张图缩成一根线，
             打个标让 CSS 改成按宽度铺、高度放开 */
          const mark = () => {
            const nh = im.naturalHeight || 0, nw = im.naturalWidth || 0;
            /* 宽度门槛挡掉分隔线之类的小长条：它们拉满版心只会更难看 */
            if (nw >= 400 && nh && nh / nw > 2.5) im.classList.add('rd-long');
          };
          /* 刚设 src 时尺寸还是 0，得等 load */
          if (im.complete && im.naturalWidth) mark();
          else im.addEventListener('load', mark, { once: true });
        }
        im.removeAttribute('data-src');
      } else im.remove();
    }
  },
};



/* TXT 没有 .opf，能推的只有三处：所在文件夹、文件名里的方括号、正文开头那几行「分类：」。
   不猜系列——「刀剑神域 01.txt / 02.txt」这种要靠跨书聚类（比较前缀 + 递增编号），
   猜错的概率比猜对高，一旦猜错用户还得手工删标签，不如不做。 */
const TXT_TAG_NOISE = /^(?:小说|书籍|图书|电子书|下载|文档|新建文件夹|未命名|reading|read|books?|book|txt|epub|downloads?|documents?|calibre|kindle)$/i;
const TXT_TAG_VERNOISE = /精校|完结|全本|合集|校对|排版|无删|未删|典藏|首发|转载/;
/* 没有方括号的裸词，名字本身说明不了任何事——「刀剑神域 01」里哪一段是分类，只有词表知道。
   所以裸词一律先对表，整段相等才算命中；表里是常见的小说与出版物分类，够用即可，不追求全。 */
const TXT_TAG_WORDS = new Set(('玄幻 奇幻 武侠 仙侠 修真 修仙 都市 历史 军事 科幻 游戏 竞技 体育 灵异 惊悚 悬疑 推理 侦探 恐怖 言情 爱情 纯爱 耽美 百合 青春 校园 职场 官场 商战 军旅 谍战 宫斗 宅斗 种田 系统 穿越 重生 末世 废土 无限流 同人 综漫 轻小说 二次元 男频 女频 网游 电竞 热血 日常 治愈 文学 名著 古典 当代 散文 随笔 诗歌 诗词 戏剧 传记 自传 回忆录 纪实 科普 哲学 宗教 心理 社会 经济 金融 管理 营销 投资 理财 地理 政治 法律 医学 养生 编程 计算机 算法 数学 物理 化学 生物 工程 设计 艺术 音乐 电影 摄影 旅行 美食 烹饪 育儿 教材 教辅 考试 外语 英语 词典 工具书 漫画 绘本 童话 寓言 神话 志怪 民间 戏曲 评书 口述 异能 克苏鲁 赛博 盗墓 星际 太空 末日 丧尸 求生 解谜 探案 异世界 转生 爽文 无敌流 灾变 未来').split(' '));
function txtWordTag(v) {
  const w = String(v || '').trim();
  if (!w || w.length > 8) return '';
  if (TXT_TAG_WORDS.has(w)) return w;
  /* 「玄幻小说」「悬疑合集」这类：削掉尾巴再对一次表 */
  const core = w.replace(/(?:小说集|小说|合集|全集|文集|作品集|系列)$/, '');
  return core !== w && TXT_TAG_WORDS.has(core) ? core : '';
}
function txtInfo(b, text) {
  const info = { lang: '', date: '', publisher: '', isbn: '', desc: '', subjects: [], series: '', seriesIndex: 0, fixed: false };
  const push = (v) => {
    const t = String(v || '').replace(/\s+/g, ' ').trim();
    if (!t || t.length > 12) return;                    /* 太长的一定是句子，不是分类 */
    if (TXT_TAG_VERNOISE.test(t)) return;               /* 「精校/全本」是版本描述，不该变标签 */
    if (!info.subjects.includes(t) && info.subjects.length < 6) info.subjects.push(t);
  };
  /* ① 所在文件夹：书 id 里除文件名外的最后一层（多来源时更外层的来源名不要） */
  const seg = String(b.id || '').split('/').filter(Boolean);
  if (seg.length > 1) {
    const dir = seg[seg.length - 2];
    if (dir && !TXT_TAG_NOISE.test(dir)) push(dir);
  }
  const stem = String(b.name || '').replace(/\.[^.]+$/, '');   /* 去掉扩展名再切，否则 .txt 会变成一段 */
  /* ② 方括号：【玄幻】书名.txt、[悬疑] 书名.txt——用户用方括号就是当分类用，除版本词外全收 */
  for (const m of stem.matchAll(/[【\[]([^】\]]{1,10})[】\]]/g)) push(m[1]);
  /* 圆括号最常见的是作者、译者、编者，只认词表里的分类词，避免把「（张三）」变成标签 */
  for (const m of stem.matchAll(/[（(]([^）)]{1,10})[）)]/g)) {
    const w = txtWordTag(m[1]);
    if (w) push(w);
  }
  /* 裸词：按空格、下划线、短横、点、顿号、竖线切开，逐段对分类词表；
     「雪中悍刀行 玄幻.txt」收「玄幻」，「刀剑神域 01.txt」什么都不收 */
  for (const tok of stem.split(/[\s\-_·・、+.,，。|/]+/)) {
    const w = txtWordTag(tok);
    if (w) push(w);
  }
  /* ③ 正文开头写着的那几行：分类：悬疑、推理 / 系列：xxx */
  const head = String(text || '').slice(0, 1500);
  const one = (re) => { const m = re.exec(head); return m ? m[1].trim() : ''; };
  const tagLine = one(/^[ \t]*(?:分类|标签|类型|题材)[：:][ \t]*(.{1,40})$/m);
  if (tagLine) for (const t of tagLine.split(/[、,，;；\s]+/)) push(t);
  const series = one(/^[ \t]*(?:系列|丛书|所属系列)[：:][ \t]*(.{1,30})$/m);
  if (series && series.length <= 12 && !TXT_TAG_VERNOISE.test(series)) info.series = series;
  return info;
}

/* 书库：把文件变成「章数组 + 正文」，按书 id 缓存在内存里。
   两条路：TXT 走编码嗅探 + 分章，EPUB 走 zip → 章节 → 段落模型（下一区块）。
   缓存只活在这一页的内存里、不落盘：重开页面就重新扫，省掉和磁盘上被改过的书对不上的麻烦 */
/* 结构缓存的内存预算。早先按「6 本」封顶，但一本 80 MB 的画册 EPUB 和一本 2 MB 的小说
   占同一个名额：六本大书能到数百 MB，手机浏览器会直接把标签页回收掉。
   改成按字节算——300 MB 上限、至少留 1 本（否则刚打开的书会把自己清掉），
   再压一个 24 本的本数上限，免得几百本微型 txt 把 Map 堆成一本账 */
const LIB_CACHE_BYTES = 300 * 1024 * 1024;
const LIB_CACHE_BOOKS = 24;
const Lib = {
  cache: new Map(),
  inflight: new Map(),      // 书 id → 正在解析的那一份 { sig, p }，见 getContent
  /* 一条缓存记录吃多少内存。正文是 UTF-16，一字符两字节；EPUB 还要算上整包字节，
     块快照 / 原始标记 / segs 这些派生结构约为正文的 0.8 倍，按经验系数折进去。
     只求量级对，不求精确——这个数唯一的用途是决定该不该淘汰 */
  costOf(c) {
    if (!c) return 0;
    const t = c.text ? c.text.length * 2 : 0;   /* 正文：UTF-16，一字符两字节 */
    let n = t;
    const box = c.epub && c.epub.box;
    if (box && box.u8) n += box.u8.byteLength;  /* 整包 ArrayBuffer，通常是大头 */
    if (c.epub) n += t * 0.8;                   /* 派生结构按正文算，不跟着压缩包走 */
    return Math.round(n);
  },
  cacheBytes() { let n = 0; for (const c of this.cache.values()) n += this.costOf(c); return n; },
  /* 从最旧（Map 插入序）开始淘汰，直到字节与本数都回到预算内。
     刚放进来的那条永远在末尾，所以不会被自己挤掉；size === 1 时收手，
     一本自己就超上限的巨型画册仍然留着——宁可占内存，也不能让人打不开书 */
  trimCache() {
    const total = () => { let n = 0; for (const c of this.cache.values()) n += this.costOf(c); return n; };
    while (this.cache.size > 1 && (this.cache.size > LIB_CACHE_BOOKS || total() > LIB_CACHE_BYTES)) {
      const k = this.cache.keys().next().value; const old = this.cache.get(k);
      if (old && old.epub && old.epub.box) { try { old.epub.box.revoke(); } catch (e) { /* ignore */ } }
      this.cache.delete(k);
    }
  },
  async scanDir(dir, base = '') {
    const out = [];
    for await (const [name, h] of dir.entries()) {
      if (name.startsWith('.')) continue;
      if (name === DATA_DIR) continue;            // zhiye/ 是本阅读器的数据目录，不当书源
      if (h.kind === 'file') { if (/\.(?:txt|epub)$/i.test(name)) out.push({ id: base + name, name, handle: h }); }
      else if (h.kind === 'directory' && base.split('/').length < 4) { try { out.push(...await this.scanDir(h, base + name + '/')); } catch (e) { /* 无权限的子目录 */ } }
    }
    return out;
  },
  /* 只看前几 KB 就够判断：魔数在最前面，UTF-16 的交错零字节也藏不住 */
  sniff(bytes) {
    const n = bytes.length;
    const at = (i, str) => { if (i + str.length > n) return false; for (let k = 0; k < str.length; k++) if (bytes[i + k] !== str.charCodeAt(k)) return false; return true; };
    if (at(0, '\xff\xfe') || at(0, '\xfe\xff')) return 'text';
    if (at(0, 'PK\x03\x04') || at(0, 'PK\x05\x06') || at(0, 'PK\x07\x08')) return 'zip';
    if (at(0, '%PDF')) return 'pdf';
    if (at(0, '{\\rtf')) return 'rtf';
    if (at(0, 'ITSF')) return 'chm';
    if (at(0, 'ITOLITLS')) return 'lit';
    if (at(0, 'AT&TFORM') || at(4, 'DJVU') || at(4, 'DJVM')) return 'djvu';
    if (at(0, 'BOOKMOBI') || at(60, 'BOOKMOBI') || at(60, 'TEXtREAd')) return 'mobi';
    /* 无 BOM 的 UTF-16：奇数位或偶数位成片为 0 */
    let pair = 0, evenZero = 0, oddZero = 0;
    for (let i = 0; i + 1 < Math.min(n, 512); i += 2) { pair++; if (!bytes[i]) evenZero++; if (!bytes[i + 1]) oddZero++; }
    if (pair > 4) {
      const oz = oddZero / pair, ez = evenZero / pair;
      if (oz > 0.55 || ez > 0.55) return 'text';
      if (Math.max(oz, ez) > 0.2 && Math.min(oz, ez) < 0.05) return 'text';   /* 零字节只集中在单侧：UTF-16 */
    }
    let ctrl = 0; const total = Math.min(n, 512);
    for (let i = 0; i < total; i++) { const c = bytes[i]; if (c === 0) { ctrl += 2; continue; } if (c < 9 || (c > 13 && c < 32)) ctrl++; }
    const head = new TextDecoder('utf-8').decode(bytes.slice(0, Math.min(n, 4096))).replace(/^\uFEFF/, '').replace(/^\s+/, '');
    const low = head.toLowerCase();
    if (/^<(!doctype\s+html|html[\s>]|head[\s>]|body[\s>]|meta[\s>]|div[\s>]|p[\s>]|table[\s>])/.test(low)) return 'html';
    if (/^<\?xml/.test(low)) {
      if (/<fictionbook/i.test(head)) return 'fb2';
      if (/<html|xhtml/i.test(head)) return 'html';
      return 'xml';
    }
    if (ctrl > total * 0.06) return 'binary';
    return 'text';
  },
  async decode(file) {
    const bytes = new Uint8Array(await file.arrayBuffer());
    let enc = 'utf-8', text;
    if (bytes[0] === 0xff && bytes[1] === 0xfe) enc = 'utf-16le';
    else if (bytes[0] === 0xfe && bytes[1] === 0xff) { enc = 'utf-16be'; for (let i = 0; i + 1 < bytes.length; i += 2) { const t = bytes[i]; bytes[i] = bytes[i + 1]; bytes[i + 1] = t; } enc = 'utf-16le'; }
    else {
      /* 无 BOM 的 UTF-16：一方字节几乎全零 */
      let pair = 0, evenZero = 0, oddZero = 0;
      for (let i = 0; i + 1 < Math.min(bytes.length, 2048); i += 2) { pair++; if (!bytes[i]) evenZero++; if (!bytes[i + 1]) oddZero++; }
      const oz = pair ? oddZero / pair : 0, ez = pair ? evenZero / pair : 0;
      if (pair > 8 && (oz > 0.55 || (oz > 0.2 && ez < 0.05))) enc = 'utf-16le';
      else if (pair > 8 && (ez > 0.55 || (ez > 0.2 && oz < 0.05))) enc = 'utf-16be';
    }
    if (enc === 'utf-8') { try { text = new TextDecoder('utf-8', { fatal: true }).decode(bytes); } catch (e) { enc = 'gb18030'; } }
    if (!text && enc !== 'utf-16le' && enc !== 'utf-16be') {
      /* GB18030 几乎能「解读」任何字节对，光看 U+FFFD 分不出 GBK 和 Big5：
         改看解出来像不像人话——汉字与全角标点的密度，乱码字符扣分 */
      const score = (t) => {
        const q = t.slice(0, 4000);
        const cjk = (q.match(/[\u4e00-\u9fff]/g) || []).length;
        const punct = (q.match(/[，。！？；：、“”‘’（）《》]/g) || []).length;
        const junk = (q.match(/\uFFFD|[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g) || []).length;
        return (cjk + punct * 2.5) / Math.max(1, q.length) - junk * 0.3;
      };
      let best = null, bestS = -1e9;
      for (const e of ['gb18030', 'big5', 'utf-8']) {
        let t = null; try { t = new TextDecoder(e).decode(bytes); } catch (x) { continue; }
        const sc = score(t);
        if (sc > bestS) { bestS = sc; best = { t, e }; }
      }
      if (best) { text = best.t; enc = best.e; }
    }
    if (!text) {
      try { text = new TextDecoder(enc).decode(bytes); } catch (e) { text = new TextDecoder('utf-8').decode(bytes); enc = 'utf-8'; }
    }
    return { text: text.replace(/\r\n?/g, '\n').replace(/\uFEFF/g, ''), enc };
  },
  chapters(text, fallbackTitle, rule) {
    const heads = [];
    /* 自定义分章：先按用户的正则捞标题行。一条都没捞到就整个退回内置规则 —— 宁可回到默认，
       也不能因为正则写歪把整本书切成一大块。 */
    if (rule && rule.pat) {
      let re = null;
      try { re = new RegExp(rule.pat, 'gm'); } catch (e) { re = null; }
      while (re) {
        const m = re.exec(text); if (!m) break;
        const t = m[0].trim();
        if (t.length && t.length <= 48) heads.push({ title: t, start: m.index });
        if (m.index === re.lastIndex) re.lastIndex++;
      }
    }
    if (!heads.length) {
      HEAD_RE.lastIndex = 0; let m;
      while ((m = HEAD_RE.exec(text))) { const t = m[0].trim(); if (t.length <= 48) heads.push({ title: t, start: m.index }); }
    }
    if (!heads.length) heads.push({ title: fallbackTitle || '正文', start: 0 });
    else if (heads[0].start > 0) { if (text.slice(0, heads[0].start).trim()) heads.unshift({ title: '前言', start: 0 }); else heads[0].start = 0; }
    const chs = [];
    const MAX = 150000;
    for (let i = 0; i < heads.length; i++) {
      const end = i + 1 < heads.length ? heads[i + 1].start : text.length;
      if (end - heads[i].start <= MAX) { chs.push({ title: heads[i].title, start: heads[i].start, end }); continue; }
      let s = heads[i].start, n = 1;
      while (s < end) {
        let e = Math.min(s + MAX, end);
        if (e < end) { const nl = text.lastIndexOf('\n', e); if (nl > s + MAX * 0.6) e = nl; }
        chs.push({ title: heads[i].title + (n > 1 ? `（${n}）` : ''), start: s, end: e }); s = e; n++;
      }
    }
    return chs;
  },
  async getFile(b) {
    if (b.handle) return b.handle.getFile();
    if (b.file) return b.file;
    const h = await resolveBookHandle(b);
    if (!h) throw new Error('找不到文件');
    return h.getFile();
  },
  /* 同一本书同一时刻只解析一次：索引进度条和阅读器常常几乎同时伸手要它，
     各解析一遍就是白烧两次（大书一次六秒）。后来的请求直接共用同一份 promise。 */
  /* ---- 纯文本缓存（检索用）---- */
  textCache: new Map(),
  cacheText(id, text, chapters) {
    if (!id || !text) return;
    const tc = this.textCache;
    tc.delete(id); tc.set(id, { text, chapters, ch: text.length });      /* 重插一次 = 标记最近使用 */
    let sum = 0; for (const v of tc.values()) sum += v.ch;
    while (sum > TEXT_CACHE_CHARS && tc.size > 1) {
      const [k, v] = tc.entries().next().value;
      tc.delete(k); sum -= v.ch;
    }
  },
  async bookText(b) {
    const hit = this.textCache.get(b.id);
    if (hit) { this.textCache.delete(b.id); this.textCache.set(b.id, hit); return hit; }
    const d = await this.getContent(b);      /* 解析出来的正文会顺手进 textCache */
    return { text: d.text, chapters: d.chapters };
  },
  async getContent(b, sig) {
    let c = this.cache.get(b.id); if (c) { this.cache.delete(b.id); this.cache.set(b.id, c); return c; }
    const inf = this.inflight.get(b.id);
    if (inf) {
      /* 发起者可能中途取消（关书、换书），那不该连累只是来等结果的别人：
         这时自己重跑一次，这次不带信号 */
      try { return await inf.p; }
      catch (e) { if (e && e.name === 'AbortError' && inf.sig !== sig) return this.readContent(b); throw e; }
    }
    const rec = { sig, p: null };
    rec.p = this.readContent(b, sig).finally(() => { if (this.inflight.get(b.id) === rec) this.inflight.delete(b.id); });
    this.inflight.set(b.id, rec);
    return await rec.p;
  },
  async readContent(b, sig) {
    let c;                                  /* 下面按文件类型分别装配这本书的解析结果 */
    const file = await this.getFile(b);
    const name = b.name || '这本书';
    let kind = 'text';
    try { kind = this.sniff(new Uint8Array(await file.slice(0, 4096).arrayBuffer())); } catch (e) { kind = 'text'; }
    if (kind === 'zip') {
      /* 不管后缀叫什么，ZIP 一律先当 EPUB 试：改名的 epub、epub 存成 txt 都能读 */
      let r;
      try { r = await Epub.parse(file, b.title, sig); }
      catch (e) {
        if (e && e.name === 'AbortError') throw e;      /* 用户不要了，不是这本书有问题 */
        const why = (e && e.message) || '';
        throw new Error(`「${name}」是个 ZIP 包，但里面没有 EPUB 的容器结构${why ? '（' + why + '）' : ''}。可能是漫画 CBZ、Word 文档，或者下载不完整；用 Calibre 转成 EPUB 再读。`);
      }
      c = { text: r.text, enc: 'utf-8', chapters: r.chapters, length: r.text.length, author: r.author || '', epub: r.epub, toc: r.toc || null, info: r.info || null, marks: r.landmarks || null };
    } else if (kind === 'text' || kind === 'html' || kind === 'rtf' || kind === 'fb2') {
      let { text, enc } = await this.decode(file);
      if (kind === 'html') { text = htmlToText(text); enc = enc + ' · HTML'; }
      else if (kind === 'rtf') { text = rtfToText(text); enc = enc + ' · RTF'; }
      else if (kind === 'fb2') { text = xmlToText(text); enc = enc + ' · FB2'; }
      const chapters = this.chapters(text, b.title, bookCfg(b.id).toc);
      const head = text.slice(0, 1500), am = AUTHOR_RE.exec(head);
      c = { text, enc, chapters, length: text.length, author: am ? am[1].trim() : '', info: txtInfo(b, text) };
    } else {
      throw new Error(`「${name}」其实是${KIND_LABEL[kind] || '非文本格式'}，不是 txt。改后缀变不出正文，先转成 EPUB 或 txt 再放进来。`);
    }
    this.cacheText(b.id, c.text, c.chapters);
    this.cache.set(b.id, c);
    this.trimCache();
    return c;
  },
};

/* 检索专用文本缓存。与 Lib.cache 分开的两条理由：
   ① 结构缓存按 300 MB / 24 本封顶，而一次全库检索要挨本过一遍——书一多就开始互相挤，
      大书每被挤掉一次就要重新解压 + DOM 解析一遍（实测一本 3.5 MB 的 425 节 EPUB 约 4 秒）。
   ② 检索只要「正文 + 章表」，不需要段落、DOM、EPUB 包。同一本书，纯文本约 1~2 MB，
      结构要几十 MB。留着便宜的、丢掉贵的，才能在内存不炸的前提下命中缓存。
   上限按字符数算：JS 字符串是 UTF-16，1 字符 2 字节，16M 字符约 32 MB。 */
const TEXT_CACHE_CHARS = 16e6;

