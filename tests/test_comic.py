"""图片书（漫画）：每页一个 xhtml、只有一张整页图。

真实事故：一本 1.39 GB 的图片 EPUB 能打开，目录列得整整齐齐，正文只剩「1 节 · 3146 字」，
紧接着整本解析还会崩在 `Cannot read properties of undefined (reading 'blocks')`。

两处原因，都在「纯图章并到相邻章」那段：
  · 最后一章是纯图时写 `chunks[i - 1].blocks`，整本都是图时 i 会走到 0，取到 chunks[-1] 当场崩
  · 就算不崩，三百页纯图会被一路并成一章 —— 目录三百项全指向同一节，翻页也失去分页

所以先认「是不是图片书」：章数 ≥ 5 且一半以上的章只有图、没有可读文字。
是图片书就保留每页一章；普通文字书里夹一张插图页，仍按老规矩并到相邻章。
"""
import base64
import os
import sys
import tempfile
import zipfile

from common import Checks, browser, load_books, open_book, open_shelf, page, server
from playwright.sync_api import sync_playwright

# 1×1 白 JPEG：测试只关心 img 节点与 blob 地址，不关心像素
JPEG = base64.b64decode(
    '/9j/4AAQSkZJRgABAQEAYABgAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRof'
    'Hh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAFAAB'
    'AAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AKp//2Q==')

PAGES = 30
TEXT_CH = 5


def build_comic(path, pages=PAGES):
    with zipfile.ZipFile(path, 'w') as z:
        z.writestr(zipfile.ZipInfo('mimetype'), 'application/epub+zip', compress_type=zipfile.ZIP_STORED)
        z.writestr('META-INF/container.xml',
                   '<?xml version="1.0"?><container version="1.0" '
                   'xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles>'
                   '<rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>'
                   '</rootfiles></container>')
        man = ['<item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>']
        spine = []
        for i in range(1, pages + 1):
            man.append(f'<item id="p{i}" href="text/p{i:03d}.xhtml" media-type="application/xhtml+xml"/>')
            man.append(f'<item id="i{i}" href="images/p{i:03d}.jpg" media-type="image/jpeg"/>')
            spine.append(f'<itemref idref="p{i}"/>')
        z.writestr('OEBPS/content.opf',
                   '<?xml version="1.0"?><package xmlns="http://www.idpf.org/2007/opf" version="3.0" '
                   'unique-identifier="bid"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/">'
                   '<dc:identifier id="bid">comic</dc:identifier><dc:title>富家女姐姐</dc:title>'
                   '<dc:language>zh-CN</dc:language>'
                   '<meta property="rendition:layout">pre-paginated</meta></metadata><manifest>'
                   + ''.join(man) + '</manifest><spine>' + ''.join(spine) + '</spine></package>')
        nav = ['<?xml version="1.0"?><html xmlns="http://www.w3.org/1999/xhtml" '
               'xmlns:epub="http://www.idpf.org/2007/ops"><head><title>目录</title></head><body>'
               '<nav epub:type="toc"><ol>']
        for i in range(1, pages + 1):
            nav.append(f'<li><a href="text/p{i:03d}.xhtml">第 {i} 页</a></li>')
        nav.append('</ol></nav></body></html>')
        z.writestr('OEBPS/nav.xhtml', ''.join(nav))
        for i in range(1, pages + 1):
            z.writestr(f'OEBPS/text/p{i:03d}.xhtml',
                       '<?xml version="1.0" encoding="utf-8"?><html xmlns="http://www.w3.org/1999/xhtml">'
                       f'<head><title>第 {i} 页</title></head><body>'
                       f'<img src="../images/p{i:03d}.jpg" alt="第 {i} 页"/></body></html>')
            z.writestr(f'OEBPS/images/p{i:03d}.jpg', JPEG)


def build_mixed(path):
    """文字书里夹一张整页插图：这张图不该单独成章，也不该让整本书被当成图片书。"""
    with zipfile.ZipFile(path, 'w') as z:
        z.writestr(zipfile.ZipInfo('mimetype'), 'application/epub+zip', compress_type=zipfile.ZIP_STORED)
        z.writestr('META-INF/container.xml',
                   '<?xml version="1.0"?><container version="1.0" '
                   'xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles>'
                   '<rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>'
                   '</rootfiles></container>')
        man = ['<item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>',
               '<item id="plate" href="text/plate.xhtml" media-type="application/xhtml+xml"/>',
               '<item id="plateimg" href="images/plate.jpg" media-type="image/jpeg"/>']
        spine = []
        for i in range(1, TEXT_CH + 1):
            man.append(f'<item id="c{i}" href="text/c{i}.xhtml" media-type="application/xhtml+xml"/>')
        # 插图页插在第 2 章后面
        spine = ['<itemref idref="c1"/>', '<itemref idref="c2"/>', '<itemref idref="plate"/>']
        spine += [f'<itemref idref="c{i}"/>' for i in range(3, TEXT_CH + 1)]
        z.writestr('OEBPS/content.opf',
                   '<?xml version="1.0"?><package xmlns="http://www.idpf.org/2007/opf" version="3.0" '
                   'unique-identifier="bid"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/">'
                   '<dc:identifier id="bid">mixed</dc:identifier><dc:title>夹插图的文字书</dc:title>'
                   '<dc:language>zh-CN</dc:language></metadata><manifest>' + ''.join(man)
                   + '</manifest><spine>' + ''.join(spine) + '</spine></package>')
        nav = ['<?xml version="1.0"?><html xmlns="http://www.w3.org/1999/xhtml" '
               'xmlns:epub="http://www.idpf.org/2007/ops"><head><title>目录</title></head><body>'
               '<nav epub:type="toc"><ol>']
        for i in range(1, TEXT_CH + 1):
            nav.append(f'<li><a href="text/c{i}.xhtml">第 {i} 章</a></li>')
        nav.append('</ol></nav></body></html>')
        z.writestr('OEBPS/nav.xhtml', ''.join(nav))
        for i in range(1, TEXT_CH + 1):
            z.writestr(f'OEBPS/text/c{i}.xhtml',
                       '<?xml version="1.0" encoding="utf-8"?><html xmlns="http://www.w3.org/1999/xhtml">'
                       f'<head><title>第 {i} 章</title></head><body><h1>第 {i} 章</h1>'
                       f'<p>{"这一段是第 %d 章的正文。" % i * 40}</p></body></html>')
        z.writestr('OEBPS/text/plate.xhtml',
                   '<?xml version="1.0" encoding="utf-8"?><html xmlns="http://www.w3.org/1999/xhtml">'
                   '<head><title>插图</title></head><body><img src="../images/plate.jpg" alt="插图"/></body></html>')
        z.writestr('OEBPS/images/plate.jpg', JPEG)


JS = """async () => {
  const Z = window.Zhijian;
  const out = [];
  for (const id of Z.S.books.keys()) {
    const b = Z.S.books.get(id);
    try {
      const c = await Z.Lib.getContent(b);
      out.push({
        name: b.name, ok: true, ch: c.chapters.length,
        fig: c.chapters.map((x) => x.blocks.filter((y) => y.k === 'fig').length),
        chars: c.text.length, toc: (c.toc || []).length,
        firstHtml: (c.chapters[0].blocks[0] || {}).html || '',
        diag: c.epub && c.epub.diag || null,
      });
    } catch (e) {
      out.push({ name: b.name, ok: false, err: (e && e.message) || String(e) });
    }
  }
  return out;
}"""


def main():
    c = Checks('图片书')
    tmp = tempfile.mkdtemp(prefix='zhiye-comic-')
    comic = os.path.join(tmp, 'comic.epub')
    mixed = os.path.join(tmp, 'mixed.epub')
    build_comic(comic)
    build_mixed(mixed)

    with server() as u, sync_playwright() as pw, browser(pw) as b, page(b) as pg:
        open_shelf(pg, u, wait=900)
        load_books(pg, comic, mixed, wait=5000)
        c.eq('两本都上了书架', pg.evaluate("()=>window.Zhijian.S.books.size"), 2)
        by = {x['name']: x for x in pg.evaluate(JS)}

        cm = by.get('comic.epub', {})
        c.eq('漫画能解析（不再崩在 chunks[-1]）', cm.get('ok'), True)
        c.eq('漫画每一页都是一章', cm.get('ch'), PAGES)
        c.eq('目录仍然是每一页', cm.get('toc'), PAGES)
        c.eq('每章都带着那张整页图', all(n >= 1 for n in (cm.get('fig') or [])), True)
        c.eq('认出了这是图片书', (cm.get('diag') or {}).get('imageBook'), True)
        c.eq('诊断里记下了纯图页数', (cm.get('diag') or {}).get('figPages'), PAGES)
        c.eq('图块 html 指向包内那张图', 'data-src="OEBPS/images/p001.jpg"' in (cm.get('firstHtml') or ''), True)

        mx = by.get('mixed.epub', {})
        c.eq('文字书里的插图页没有单独成章', mx.get('ch'), TEXT_CH)
        c.eq('文字书不被当成图片书', (mx.get('diag') or {}).get('imageBook'), False)
        c.eq('插图仍然并进了正文', sum(mx.get('fig') or []) >= 1, True)

        # 先把设置固定在「左右分页」：图片书该临时改用上下滚动，而且要改得回不去
        pg.evaluate("""() => { const Z = window.Zhijian;
          Z.S.cfg.settings.mode = 'page'; document.querySelector('#reader').dataset.mode = 'page'; }""")

        # 打开漫画第 1 页：图要真的渲染成 img，地址是 blob:
        card = pg.evaluate("""() => {
          const el = [...document.querySelectorAll('.book')].find((x) => (x.dataset.id || '').includes('comic'));
          if (!el) return false;
          el.click(); return true;
        }""")
        c.eq('漫画能从书架打开', card, True)
        pg.wait_for_timeout(2200)
        shot = pg.evaluate("""() => {
          const im = [...document.querySelectorAll('.rd-bFig img')];
          return { n: im.length, blob: im.filter((x) => (x.getAttribute('src') || '').startsWith('blob:')).length };
        }""")
        c.eq('整页图真的上了屏（以前整章没字，第一块就 break）', shot['n'] >= 1, True)
        c.eq('图片走 blob 地址（本地、不联网）', shot['blob'] >= 1, True)

        # 图片在版面里占多大：以前 800×12000 的整页图被 max-height:58vh 卡成几十像素宽的一条，
        # 两侧全是纸面空白。图片书与长条图要按版心宽铺满，高度不设上限
        size = pg.evaluate("""() => {
          const im = document.querySelector('.rd-bFig img');
          const fig = im.closest('.rd-bFig');
          return { imgbook: document.querySelector('#reader').dataset.imgbook,
            w: im.clientWidth, figW: fig.clientWidth, maxH: getComputedStyle(im).maxHeight };
        }""")
        c.eq('阅读器认出了图片书并挂了标记', size['imgbook'], '1')
        c.eq('整页图按版心宽铺满，不是窄条', abs(size['w'] - size['figW']) <= 2, True)
        c.eq('整页图不再被 58vh 卡高度', size['maxH'], 'none')

        # 图片书在分页设置下自动改用滚动：设置本身不能被动过，下次开普通书还要回分页
        auto = pg.evaluate("""() => {
          const Z = window.Zhijian;
          return { dom: document.querySelector('#reader').dataset.mode, now: Z.Reader.mode(),
            cfg: Z.S.cfg.settings.mode, fix: Z.Reader.modeFix || '' };
        }""")
        c.eq('图片书在分页设置下改用上下滚动', auto['now'], 'scroll')
        c.eq('#reader 的 CSS 模式也跟着改', auto['dom'], 'scroll')
        c.eq('用户设置一动没动（仍是左右分页）', auto['cfg'], 'page')
        c.eq('覆盖只记在 Reader 里', auto['fix'], 'scroll')

        # 滚动模式下列宽就是一屏，这时也得铺满
        size2 = pg.evaluate("""() => {
          const im = document.querySelector('.rd-bFig img');
          return { w: im.clientWidth, figW: im.closest('.rd-bFig').clientWidth };
        }""")
        c.eq('滚动模式下整页图同样铺满', abs(size2['w'] - size2['figW']) <= 2 and size2['w'] >= 600, True)

        # 反向：普通文字书里的插图不能被这条规则牵连，仍守着 58vh
        pg.evaluate("()=>{document.querySelector('#r-back').click();}")
        pg.wait_for_timeout(700)
        opened = pg.evaluate("""() => {
          const el = [...document.querySelectorAll('.book')].find((x) => (x.dataset.id || '').includes('mixed'));
          if (!el) return false;
          el.querySelector('.book-cover').dispatchEvent(new MouseEvent('click', { bubbles: true }));
          return true;
        }""")
        c.eq('夹插图的文字书也能打开', opened, True)
        pg.wait_for_timeout(2200)
        # 插图排在第 2 章后面，分页模式不会先渲染，所以临时塞一个同结构的 fig 进去量样式
        normal = pg.evaluate("""() => {
          const rd = document.querySelector('#reader');
          const flow = document.querySelector('#r-flow');
          const blk = document.createElement('div'); blk.className = 'rd-b';
          const fig = document.createElement('div'); fig.className = 'rd-bFig';
          const im = document.createElement('img');
          im.src = 'data:image/gif;base64,R0lGODlhAQABAAAAACw=';
          fig.appendChild(im); blk.appendChild(fig); flow.appendChild(blk);
          const maxH = getComputedStyle(im).maxHeight;
          blk.remove();
          return { imgbook: rd.dataset.imgbook || '', maxH, vh: Math.round(innerHeight * 0.58) };
        }""")
        c.eq('文字书没有图片书标记', normal['imgbook'], '')
        back = pg.evaluate("""() => {
          const Z = window.Zhijian;
          return { dom: document.querySelector('#reader').dataset.mode, now: Z.Reader.mode(), fix: Z.Reader.modeFix || '' };
        }""")
        c.eq('换到文字书就回到左右分页（覆盖不跟着走）', [back['now'], back['dom'], back['fix']], ['page', 'page', ''])
        c.eq('文字书里的插图仍然受 58vh 限制', normal['maxH'], f"{normal['vh']}px")
        c.eq('pageerror 为 0', pg.errs, [])
    return c.finish()


if __name__ == '__main__':
    sys.exit(main())
