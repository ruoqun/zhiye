"""压缩包结构残缺：正文不能悄悄少掉一半。

真实事故：一本 1.3 GB 的 EPUB 能打开、目录列得整整齐齐，正文却只有第一页，
字数统计显示几千字。根因不在体积 —— 同一台设备上 1.9 GB 的书读得好好的 ——
而是这本书的中央目录本身不完整：

  · EOCD 里的条目数是 uint16，超过 65535 却没写 Zip64 的包会被截断成一个假数
    （70000 条读成 4464 条），遍历到那个数就停，后面的条目全部不知道存在
  · 中央目录中间偶尔有一条坏记录，老的循环遇到签名对不上就 break，一断全丢

两个毛病在用户那边的表现完全一样：目录（nav 在前面，读得到）齐全，
正文（spine 大半排在后面）没了。

这里造三种包，钉住行为：
  A 正常包         → 30 章
  B 条目数被截断   → 仍然 30 章（不拿 EOCD 的条目数当边界）
  C 中间一条坏记录 → 仍然 30 章（跳过坏记录；缺的那条由本地文件头补回）
"""
import os
import struct
import sys
import tempfile
import zipfile

from common import Checks, browser, load_books, open_shelf, page, server
from playwright.sync_api import sync_playwright

CH = 30


def build(path):
    """30 章的小 EPUB：nav 指全 30 章，spine 按顺序排。"""
    with zipfile.ZipFile(path, 'w') as z:
        z.writestr(zipfile.ZipInfo('mimetype'), 'application/epub+zip', compress_type=zipfile.ZIP_STORED)
        z.writestr('META-INF/container.xml',
                   '<?xml version="1.0"?><container version="1.0" '
                   'xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles>'
                   '<rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>'
                   '</rootfiles></container>')
        items, spine = ['<item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>'], []
        for i in range(1, CH + 1):
            items.append(f'<item id="c{i}" href="c{i}.xhtml" media-type="application/xhtml+xml"/>')
            spine.append(f'<itemref idref="c{i}"/>')
        z.writestr('OEBPS/content.opf',
                   '<?xml version="1.0"?><package xmlns="http://www.idpf.org/2007/opf" version="3.0" '
                   'unique-identifier="bid"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/">'
                   '<dc:identifier id="bid">damage</dc:identifier><dc:title>结构残缺</dc:title>'
                   '<dc:language>zh-CN</dc:language></metadata><manifest>' + ''.join(items)
                   + '</manifest><spine>' + ''.join(spine) + '</spine></package>')
        nav = ['<?xml version="1.0"?><html xmlns="http://www.w3.org/1999/xhtml" '
               'xmlns:epub="http://www.idpf.org/2007/ops"><head><title>目录</title></head><body>'
               '<nav epub:type="toc"><ol>']
        for i in range(1, CH + 1):
            nav.append(f'<li><a href="c{i}.xhtml">第 {i} 章</a></li>')
        nav.append('</ol></nav></body></html>')
        z.writestr('OEBPS/nav.xhtml', ''.join(nav))
        for i in range(1, CH + 1):
            body = ('这一段是第 %d 章的正文。' % i) * 60
            z.writestr(f'OEBPS/c{i}.xhtml',
                       f'<?xml version="1.0"?><html xmlns="http://www.w3.org/1999/xhtml"><head>'
                       f'<title>第 {i} 章</title></head><body><h1>第 {i} 章</h1><p>{body}</p>'
                       f'</body></html>')


def cd_entries(data, cd_off, count):
    """中央目录每条记录的起始偏移。"""
    out, p = [], cd_off
    for _ in range(count):
        out.append(p)
        nl, el, cl = struct.unpack_from('<HHH', data, p + 28)
        p += 46 + nl + el + cl
    return out


def damage(path, cut_entries=None, break_at=None):
    """cut_entries：把 EOCD 的条目数改小；break_at：把第 N 条中央目录记录的签名改坏。"""
    data = bytearray(open(path, 'rb').read())
    eocd = data.rfind(b'PK\x05\x06')
    n = struct.unpack_from('<H', data, eocd + 10)[0]
    cd_off = struct.unpack_from('<I', data, eocd + 16)[0]
    if cut_entries is not None:
        struct.pack_into('<H', data, eocd + 10, cut_entries)
    if break_at is not None:
        offs = cd_entries(data, cd_off, n)
        at = offs[break_at]
        data[at:at + 4] = b'\x00\x00\x00\x00'
    open(path, 'wb').write(data)


JS = """async () => {
  const Z = window.Zhijian;
  const out = { books: [] };
  for (const id of Z.S.books.keys()) {
    const b = Z.S.books.get(id);
    try {
      const c = await Z.Lib.getContent(b);
      out.books.push({ name: b.name, ok: true, ch: c.chapters.length, chars: c.text.length,
                       toc: c.toc ? c.toc.length : 0, diag: c.epub && c.epub.diag || null });
    } catch (e) {
      out.books.push({ name: b.name, ok: false, err: (e && e.message) || String(e) });
    }
  }
  return out;
}"""


def main():
    c = Checks('压缩包结构残缺')
    tmp = tempfile.mkdtemp(prefix='zhiye-zip-')
    good, cut, broken = (os.path.join(tmp, n) for n in ('good.epub', 'cut.epub', 'broken.epub'))
    build(good)
    for src, dst in ((good, cut), (good, broken)):
        with open(src, 'rb') as f, open(dst, 'wb') as g:
            g.write(f.read())
    damage(cut, cut_entries=2)        # 70000 → 4464 那种截断，这里缩到 2
    damage(broken, break_at=5)        # 中央目录第 6 条记录签名被打坏

    with server() as u, sync_playwright() as pw, browser(pw) as b, page(b) as pg:
        open_shelf(pg, u, wait=900)
        load_books(pg, good, cut, broken, wait=4000)
        c.eq('三个包都上了书架', pg.evaluate("()=>window.Zhijian.S.books.size"), 3)
        res = pg.evaluate(JS)
        by = {x['name']: x for x in res['books']}

        g = by.get('good.epub', {})
        c.eq('正常包解析出全部章节', g.get('ch'), CH)
        c.eq('正常包没有丢节', (g.get('diag') or {}).get('lost'), 0)

        # 条目数被截断：老代码只认识前 2 条，正文全在中央目录之外
        cu = by.get('cut.epub', {})
        c.eq('条目数被截断也能解析出全部章节', cu.get('ch'), CH)
        c.eq('截断包的目录仍然完整', cu.get('toc'), CH)
        c.eq('截断包没有丢节', (cu.get('diag') or {}).get('lost'), 0)
        c.eq('截断包记下了 EOCD 里那个假条目数', (cu.get('diag') or {}).get('n'), 2)

        # 中央目录中间一条坏记录：老代码在这里 break，后面全丢
        bk = by.get('broken.epub', {})
        c.eq('中央目录有坏记录也能解析出全部章节', bk.get('ch'), CH)
        c.eq('坏记录被跳过并计数', (bk.get('diag') or {}).get('gaps', 0) >= 1, True)
        c.eq('缺的那一条由本地文件头补回', (bk.get('diag') or {}).get('fromLocal', 0) >= 1, True)
        c.eq('坏记录包里没丢节', (bk.get('diag') or {}).get('lost'), 0)

        c.eq('pageerror 为 0', pg.errs, [])
    return c.finish()


if __name__ == '__main__':
    sys.exit(main())
