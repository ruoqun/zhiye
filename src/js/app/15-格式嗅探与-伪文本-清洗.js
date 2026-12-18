/* ---------- 格式嗅探与「伪文本」清洗 ---------- */
/* 国内资源里「改个后缀就发」很常见：epub 存成 .txt、网页另存成 .txt、rtf 改 .txt。
   所以打开书时先看前几 KB 的字节，再决定用哪个解析器。 */
const KIND_LABEL = {
  pdf: 'PDF 文件', mobi: 'Kindle 电子书（MOBI / AZW3）', chm: 'CHM 帮助文档',
  lit: '微软 Reader 文件（LIT）', djvu: 'DjVu 扫描件', fb2: 'FB2 电子书',
  xml: 'XML 数据文件', binary: '二进制文件',
};

/* HTML / XHTML / FB2 一律走这里：剥标签、块级元素补换行 */
function htmlToText(src) {
  try {
    const doc = new DOMParser().parseFromString(src, 'text/html');
    doc.querySelectorAll('script,style,noscript,head,svg,binary,audio,video').forEach((e) => e.remove());
    doc.querySelectorAll('p,div,br,h1,h2,h3,h4,h5,h6,li,tr,section,article,blockquote,title,pre').forEach((e) => e.append('\n'));
    const t = (doc.body || doc.documentElement).textContent || '';
    return t.replace(/\u00a0/g, ' ').replace(/[ \t]+/g, ' ').replace(/ *\n */g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  } catch (e) {
    return src.replace(/<[^>]+>/g, ' ').replace(/[ \t]+/g, ' ');
  }
}

/* RTF：删掉字体表 / 样式表 / 图片这些不产生正文的组 */
function stripRtfGroups(src) {
  let out = '', i = 0;
  const kill = /^\{\\(fonttbl|colortbl|stylesheet|info|pict|header|footer|object|themedata|datastore|latentstyles)/i;
  while (i < src.length) {
    if (src[i] === '{') {
      const m = kill.exec(src.slice(i, i + 32));
      if (m) { let d = 0, j = i; for (; j < src.length; j++) { if (src[j] === '{') d++; else if (src[j] === '}') { d--; if (d === 0) { j++; break; } } } i = j; continue; }
    }
    out += src[i++];
  }
  return out;
}

/* RTF：\\par / \\'hh / \\uNNNN 逐条落地。中文 RTF 的 \\'hh 是 GBK 双字节，要成对收集再解码 */
function rtfToText(src) {
  src = stripRtfGroups(src);
  const dec = new TextDecoder('gb18030');
  let out = '', i = 0;
  while (i < src.length) {
    const ch = src[i];
    if (ch === '{' || ch === '}' || ch === '\r' || ch === '\n') { i++; continue; }
    if (ch !== '\\') { out += ch; i++; continue; }
    const nx = src[i + 1];
    if (nx === '\\' || nx === '{' || nx === '}') { out += nx; i += 2; continue; }
    if (nx === '*') {                                  /* {\*\...} 目标组，整组跳过 */
      let d = 1; i += 2;
      while (i < src.length && d > 0) { if (src[i] === '{') d++; else if (src[i] === '}') d--; i++; }
      continue;
    }
    if (nx === "'") {                                  /* 连续 \'hh 拼成字节，按 GBK 解 */
      const bytes = [];
      while (src[i] === '\\' && src[i + 1] === "'") { const v = parseInt(src.substr(i + 2, 2), 16); if (isNaN(v)) break; bytes.push(v); i += 4; }
      if (bytes.length) { try { out += dec.decode(new Uint8Array(bytes)); } catch (e) { out += '?'; } }
      continue;
    }
    if (nx === 'u') {
      const m = /^\\u(-?\d{1,6})/.exec(src.slice(i, i + 12));
      if (m) { let code = +m[1]; if (code < 0) code += 65536; out += String.fromCharCode(code); i += m[0].length; if (src[i] === '?') i++; continue; }
    }
    const m = /^\\([a-zA-Z]+)(-?\d{1,6})? ?/.exec(src.slice(i, i + 34));
    if (m) {
      const w = m[1].toLowerCase();
      if (w === 'par' || w === 'line' || w === 'sect' || w === 'page') out += '\n';
      else if (w === 'tab') out += '\t';
      i += m[0].length; continue;
    }
    i += 2;
  }
  return out.replace(/\u00a0/g, ' ').replace(/[ \t]+/g, ' ').replace(/ *\n */g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}

/* FB2 是 XML：交给 HTML 解析器会被 <title> 带偏，单独走 XML */
function xmlToText(src) {
  try {
    const doc = new DOMParser().parseFromString(src, 'text/xml');
    if (doc.querySelector('parsererror')) return htmlToText(src);
    doc.querySelectorAll('binary,stylesheet,script').forEach((e) => e.remove());
    const body = doc.querySelector('body') || doc.documentElement;
    body.querySelectorAll('p,subtitle,empty-line,text-author,cite,poem,stanza,v,epigraph,annotation,title').forEach((e) => e.append('\n'));
    const t = body.textContent || '';
    return t.replace(/\u00a0/g, ' ').replace(/[ \t]+/g, ' ').replace(/ *\n */g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  } catch (e) { return htmlToText(src); }
}

const HEAD_RE = /^[ \t\u3000]{0,4}【?(?:第[ \t]*[0-9０-９零一二三四五六七八九十百千万两〇○]+[ \t]*[章回卷集部篇节话]|Chapter[ \t]+\d+|CHAPTER[ \t]+[IVXLC\d]+|Vol(?:ume)?\.?[ \t]+\d+|序章|序言|楔子|前言|引子|尾声|后记|终章|番外篇?|附录|编外)[^\n]{0,40}】?$/gm;
const AUTHOR_RE = /(?:作\s*者|著\s*者|原\s*著|作者名)\s*[:：\]】\[【(（]?\s*([^\s，。、:：<>《》\]\[【】)（,;；/\\]{1,20})/;
/* 快照里恢复出来的书没有文件句柄：按 id 里的相对路径，从来源目录现走一次。
   顺带处理「刷新后目录权限变成待确认」的情况——点击本身就是用户手势，可以当场要权限。 */
async function resolveBookHandle(b) {
  let best = null;
  for (const s of S.srcs) {
    if (s.kind !== 'dir' || !s.handle) continue;
    const p = s.prefix || '';
    if (!b.id.startsWith(p)) continue;
    if (!best || p.length > (best.prefix || '').length) best = s;
  }
  if (!best) return null;
  if (best.needsAuth) {
    let p = 'denied';
    try { p = await best.handle.requestPermission({ mode: 'read' }); } catch (e) { return null; }
    if (p !== 'granted') return null;
    best.needsAuth = false; S.pendingDir = null; syncPrimary(); saveSrcs();
    renderShelf();
  }
  const segs = b.id.slice((best.prefix || '').length).split('/').filter(Boolean);
  if (!segs.length) return null;
  try {
    let dir = best.handle;
    for (let i = 0; i < segs.length - 1; i++) dir = await dir.getDirectoryHandle(segs[i]);
    b.handle = await dir.getFileHandle(segs[segs.length - 1]);
    return b.handle;
  } catch (e) { return null; }
}
