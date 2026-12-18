/* 一次性迁移工具：把单文件成品切成 src/ 源树。
   只在「从旧单文件导入」时运行一次；之后一律改 src/ + npm run build。
   用法：node build/split-once.mjs [--dry] */
import fs from 'node:fs/promises';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
const DIST = path.join(ROOT, '纸页-本地阅读器.html');
const DRY = process.argv.includes('--dry');

const html = await fs.readFile(DIST, 'utf8');

const spans = [];
for (const re of [/<style\b[^>]*>([\s\S]*?)<\/style>/g, /<script\b[^>]*>([\s\S]*?)<\/script>/g]) {
  let m;
  while ((m = re.exec(html))) {
    const openEnd = m.index + m[0].indexOf('>') + 1;
    spans.push({ start: openEnd, end: openEnd + m[1].length, content: m[1], kind: re.source.includes('style') ? 'style' : 'script' });
  }
}
spans.sort((a, b) => a.start - b.start);
if (spans.length !== 3) throw new Error('期望 1 个 style + 2 个 script，实际 ' + spans.length);
const [cssSpan, bootSpan, appSpan] = spans;
if (cssSpan.kind !== 'style') throw new Error('第一段应是 style');

const PH = { css: '/* @@CSS@@ */', boot: '/* @@JS_BOOT@@ */', app: '/* @@JS_APP@@ */' };

// 模板：把三段内容换成占位符（保留标签内的换行）
let tpl = html;
for (const [span, ph] of [[appSpan, PH.app], [bootSpan, PH.boot], [cssSpan, PH.css]]) {
  tpl = tpl.slice(0, span.start) + '\n' + ph + '\n' + tpl.slice(span.end);
}

// 去掉首尾各一个换行，得到待切内容
const strip = (s) => s.replace(/^\n/, '').replace(/\n$/, '');
const contents = { css: strip(cssSpan.content), boot: strip(bootSpan.content), app: strip(appSpan.content) };

const BOUND = /^\/\*(?:[ \t]*=+|[ \t]*-{4,})/;

function chunk(text) {
  const lines = text.split('\n');
  const offs = [];
  let acc = 0;
  for (const l of lines) { offs.push(acc); acc += l.length + 1; }
  const cuts = [];
  lines.forEach((l, i) => { if (i > 0 && BOUND.test(l)) cuts.push(offs[i]); });
  cuts.unshift(0);
  return cuts.map((a, k) => text.slice(a, k + 1 < cuts.length ? cuts[k + 1] : text.length));
}

function titleOf(block) {
  const first = block.split('\n')[0];
  let t = first.replace(/^\/\*\s*/, '').replace(/\s*\*\/.*$/, '');
  t = t.split(/[=\-]{3,}/).map((x) => x.replace(/\*\//g, '').trim()).filter(Boolean).join('-');
  t = t.replace(/^\d+\.\s*/, '').trim();
  return t || '未命名';
}
const SLUG_FIX = [[/^多选/, '书架多选'], [/^自检/, '自检'], [/^行线/, '行线']];
function slugOf(t) {
  const fix = SLUG_FIX.find(([re]) => re.test(t));
  if (fix) return fix[1];
  let s = t.replace(/[（(][^）)]*[）)]/g, '')
    .replace(/[\/\\：:（）()【】\[\]「」·、，,。'"“”?*<>|]/g, '-')
    .replace(/\s+/g, '-')
    .replace(/-{2,}/g, '-')
    .replace(/^-|-$/g, '');
  // 超过 20 字取第一个短语，避免中文被硬截成半句
  if (s.length > 20) {
    const head = s.split('-')[0];
    s = head.length >= 3 ? head : s.slice(0, 20);
  }
  return s || 'part';
}

/* 孤块（< 8 行）并进前一块：不留只有两行的空壳文件，拼接语义不变 */
const merge = (blocks) => {
  const out = [];
  for (const b of blocks) {
    const small = b.split('\n').length < 8;
    if (small && out.length) out[out.length - 1] += b; else out.push(b);
  }
  return out;
};
const cssBlocks = merge(chunk(contents.css));
const appBlocks = merge(chunk(contents.app));

// 还原校验
if (cssBlocks.join('') !== contents.css) throw new Error('CSS 切分不可还原');
if (appBlocks.join('') !== contents.app) throw new Error('JS 切分不可还原');

const plan = [];
cssBlocks.forEach((b, i) => plan.push({ dir: 'src/css', name: (i === 0 ? '00-文件头' : String(i).padStart(2, '0') + '-' + slugOf(titleOf(b))) + '.css', body: b }));
plan.push({ dir: 'src/js', name: 'boot.js', body: contents.boot });
appBlocks.forEach((b, i) => plan.push({ dir: 'src/js/app', name: (i === 0 ? '00-入口' : String(i).padStart(2, '0') + '-' + slugOf(titleOf(b))) + '.js', body: b }));

for (const p of plan) {
  const lines = p.body.split('\n').length;
  console.log(String(lines).padStart(5), p.dir + '/' + p.name);
}

// 占位符各出现一次
for (const ph of Object.values(PH)) if (tpl.split(ph).length !== 2) throw new Error('占位符不唯一：' + ph);

if (!DRY) {
  for (const d of ['src/css', 'src/js/app']) await fs.mkdir(path.join(ROOT, d), { recursive: true });
  for (const p of plan) await fs.writeFile(path.join(ROOT, p.dir, p.name), p.body, 'utf8');
  await fs.writeFile(path.join(ROOT, 'src/index.html'), tpl, 'utf8');
}
console.log('\n块数：css %d + boot 1 + app %d = %d', cssBlocks.length, appBlocks.length, plan.length);
console.log('src/index.html 字节：', Buffer.byteLength(tpl));
