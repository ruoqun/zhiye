/* 纸页 · 构建脚本
 *
 *   node build/build.mjs            → 纸页-本地阅读器.html（与源顺序拼接，字节级可复现）
 *   node build/build.mjs --min      → 纸页-本地阅读器.min.html（esbuild 压缩版，供分发）
 *   node build/build.mjs --check    → 只校验：语法 + 版本号一致 + 产物与源同步（CI 用）
 *
 * 设计取舍：源树是「按分节切开的同一段代码」，构建时按文件名顺序原样拼回，
 * 不做模块包裹、不做作用域隔离——主程序本来就运行在同一个 IIFE 里，876 个函数共享
 * R / S / 闭包状态。强行 ESM 化会改变语义，风险远大于收益；文件级分节已经把
 * 「grep 全文件 + 字符串替换」换成了「改一个文件」。
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import * as esbuild from 'esbuild';

const ROOT = path.resolve(import.meta.dirname, '..');
const DIST = path.join(ROOT, '纸页-本地阅读器.html');
/* min 产物放 dist/：根目录多一份 html 会干扰 tests/common.py 的「取体积最大」回退 */
const DIST_MIN = path.join(ROOT, 'dist', '纸页-本地阅读器.min.html');
const MIN = process.argv.includes('--min');
const CHECK = process.argv.includes('--check');

const PH = { css: '/* @@CSS@@ */', boot: '/* @@JS_BOOT@@ */', app: '/* @@JS_APP@@ */' };

const read = (rel) => fs.readFile(path.join(ROOT, rel), 'utf8');
const listOrdered = async (rel, ext) =>
  (await fs.readdir(path.join(ROOT, rel))).filter((f) => f.endsWith(ext)).sort();

async function collect() {
  const cssFiles = await listOrdered('src/css', '.css');
  const appFiles = await listOrdered('src/js/app', '.js');
  if (!cssFiles.length || !appFiles.length) throw new Error('src/ 下没有找到源文件');

  const css = (await Promise.all(cssFiles.map((f) => read('src/css/' + f)))).join('');
  const app = (await Promise.all(appFiles.map((f) => read('src/js/app/' + f)))).join('');
  const boot = await read('src/js/boot.js');
  return { css, app, boot, cssFiles, appFiles };
}

/* 语法门禁：esbuild 只用来解析，输出丢弃（不改变交付字节） */
async function lint(css, app, boot) {
  await esbuild.transform(boot, { loader: 'js', target: 'esnext' });
  await esbuild.transform(app, { loader: 'js', target: 'esnext' });
  await esbuild.transform(css, { loader: 'css' });
}

function assemble(tpl, css, boot, app) {
  for (const ph of Object.values(PH)) {
    if (tpl.split(ph).length !== 2) throw new Error('模板里占位符必须恰好出现一次：' + ph);
  }
  /* 必须用 split/join：String.replace 会把替换串里的 $$ 当成字面 $（源里真有 $$ 简写） */
  return tpl
    .split(PH.css).join(css)
    .split(PH.boot).join(boot)
    .split(PH.app).join(app);
}

function versionOf(app) {
  const m = app.match(/const APP_VER = '([^']+)'/);
  if (!m) throw new Error('源里找不到 APP_VER');
  return m[1];
}

const { css, app, boot, cssFiles, appFiles } = await collect();
await lint(css, app, boot);

const tpl = await read('src/index.html');
const html = assemble(tpl, css, boot, app);
const ver = versionOf(app);
const pkg = JSON.parse(await read('package.json'));

if (pkg.version !== ver) {
  console.error(`版本号不一致：package.json ${pkg.version} ≠ APP_VER ${ver}`);
  if (CHECK) process.exit(1);
}

if (CHECK) {
  const cur = await fs.readFile(DIST, 'utf8').catch(() => null);
  if (cur === null) { console.error('产物不存在，先跑 npm run build'); process.exit(1); }
  if (cur !== html) {
    const i = [...html].findIndex((ch, k) => ch !== cur[k]);
    console.error('产物与 src/ 不同步：从第 ' + (i + 1) + ' 个字符开始不一致');
    console.error('  预期: ' + JSON.stringify(html.slice(Math.max(0, i - 40), i + 40)));
    console.error('  实际: ' + JSON.stringify(cur.slice(Math.max(0, i - 40), i + 40)));
    process.exit(1);
  }
  console.log(`OK  ${path.basename(DIST)} 与 src/ 同步（${Buffer.byteLength(html)} 字节，v${ver}）`);
  process.exit(0);
}

if (MIN) {
  const [c, j, b] = await Promise.all([
    esbuild.transform(css, { loader: 'css', minify: true }),
    esbuild.transform(app, { loader: 'js', minify: true, target: ['chrome111', 'safari16.2', 'firefox113'], legalComments: 'none' }),
    esbuild.transform(boot, { loader: 'js', minify: true, target: ['chrome111', 'safari16.2', 'firefox113'] }),
  ]);
  const minHtml = assemble(tpl, c.code, b.code, j.code);
  await fs.mkdir(path.dirname(DIST_MIN), { recursive: true });
  await fs.writeFile(DIST_MIN, minHtml, 'utf8');
  console.log(`min  ${path.basename(DIST_MIN)}  ${Buffer.byteLength(minHtml)} 字节（原 ${Buffer.byteLength(html)}）`);
  process.exit(0);
}

await fs.writeFile(DIST, html, 'utf8');
console.log(`build  ${path.basename(DIST)}  v${ver}  ${Buffer.byteLength(html)} 字节`);
console.log(`       css ${cssFiles.length} 块 · js ${appFiles.length} 块 + boot`);
