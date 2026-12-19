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
import re
import struct
import sys
import tempfile
import zipfile

from common import Checks, browser, load_books, open_shelf, page, server
from playwright.sync_api import sync_playwright

CH = 30


def build(path, spine_n=CH):
    """30 章的小 EPUB：nav 指全 30 章，spine 按顺序排。

    spine_n 用来造「spine 只写了一节」的畸形书：目录全、spine 残。
    """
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
            if i <= spine_n:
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


def build_streaming(path, cd_csize_zero=True, cut=None):
    """手写一个「边压边写」的包：本地头里大小全写 0，真值放在数据后面的 descriptor 里。

    这类包由流式写入的工具产出，很常见。有的工具连中央目录也把 csize 写成 0 ——
    条目列得出来、一读就是 0 字节，表现正是「目录齐全、正文只剩开头几节」。
    """
    import zlib

    def pack(name, text):
        raw = text.encode('utf-8')
        c = zlib.compressobj(9, zlib.DEFLATED, -15)
        body = c.compress(raw) + c.flush()
        return raw, body, zlib.crc32(raw) & 0xffffffff

    items = [('mimetype', 'application/epub+zip'),
             ('META-INF/container.xml',
              '<?xml version="1.0"?><container version="1.0" '
              'xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles>'
              '<rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>'
              '</rootfiles></container>')]
    man = ['<item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>']
    spine = []
    for i in range(1, CH + 1):
        man.append(f'<item id="c{i}" href="c{i}.xhtml" media-type="application/xhtml+xml"/>')
        spine.append(f'<itemref idref="c{i}"/>')
    items.append(('OEBPS/content.opf',
                  '<?xml version="1.0"?><package xmlns="http://www.idpf.org/2007/opf" version="3.0" '
                  'unique-identifier="bid"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/">'
                  '<dc:identifier id="bid">stream</dc:identifier><dc:title>流式写入</dc:title>'
                  '<dc:language>zh-CN</dc:language></metadata><manifest>' + ''.join(man)
                  + '</manifest><spine>' + ''.join(spine) + '</spine></package>'))
    nav = ['<?xml version="1.0"?><html xmlns="http://www.w3.org/1999/xhtml" '
           'xmlns:epub="http://www.idpf.org/2007/ops"><head><title>目录</title></head><body>'
           '<nav epub:type="toc"><ol>']
    for i in range(1, CH + 1):
        nav.append(f'<li><a href="c{i}.xhtml">第 {i} 章</a></li>')
    nav.append('</ol></nav></body></html>')
    items.append(('OEBPS/nav.xhtml', ''.join(nav)))
    for i in range(1, CH + 1):
        items.append((f'OEBPS/c{i}.xhtml',
                      f'<?xml version="1.0"?><html xmlns="http://www.w3.org/1999/xhtml"><head>'
                      f'<title>第 {i} 章</title></head><body><h1>第 {i} 章</h1>'
                      f'<p>{"这一段是第 %d 章的正文。" % i * 60}</p></body></html>'))

    out, cd = bytearray(), bytearray()
    for name, text in items:
        raw, body, crc = pack(name, text)
        nb = name.encode('utf-8')
        off = len(out)
        # 本地头：标志位 0x0008（数据后面还有 descriptor），三个长度字段全 0
        out += struct.pack('<IHHHHHIIIHH', 0x04034b50, 20, 0x0008, 8, 0, 0, 0, 0, 0, len(nb), 0)
        out += nb + body
        out += struct.pack('<IIII', 0x08074b50, crc, len(body), len(raw))
        cs = 0 if cd_csize_zero else len(body)
        cd += struct.pack('<IHHHHHHIIIHHHHHII', 0x02014b50, 20, 20, 0x0008, 8, 0, 0,
                          crc, cs, len(raw), len(nb), 0, 0, 0, 0, 0, off) + nb
    cd_off = len(out)
    out += cd
    n = len(items) if cut is None else cut
    out += struct.pack('<IHHHHIIH', 0x06054b50, 0, 0, n, n, len(cd), cd_off, 0)
    open(path, 'wb').write(out)


def main():
    c = Checks('压缩包结构残缺')
    tmp = tempfile.mkdtemp(prefix='zhiye-zip-')
    good, cut, broken, stream, scut = (
        os.path.join(tmp, n) for n in ('good.epub', 'cut.epub', 'broken.epub', 'stream.epub', 'scut.epub'))
    build(good)
    for src, dst in ((good, cut), (good, broken)):
        with open(src, 'rb') as f, open(dst, 'wb') as g:
            g.write(f.read())
    damage(cut, cut_entries=2)        # 70000 → 4464 那种截断，这里缩到 2
    damage(broken, break_at=5)        # 中央目录第 6 条记录签名被打坏
    spine1 = os.path.join(tmp, 'spine1.epub')
    build(spine1, spine_n=1)          # spine 只写了一节，目录却是全的
    build_streaming(stream)           # 大小写在数据后面，中央目录里也写成 0
    build_streaming(scut, cut=2)      # 同上，再加条目数截断

    with server() as u, sync_playwright() as pw, browser(pw) as b, page(b) as pg:
        open_shelf(pg, u, wait=900)
        load_books(pg, good, cut, broken, stream, scut, spine1, wait=6000)
        c.eq('六个包都上了书架', pg.evaluate("()=>window.Zhijian.S.books.size"), 6)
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

        # 大小写在数据后面：中央目录里 csize 是 0，这一条以前读出来就是空
        st = by.get('stream.epub', {})
        c.eq('大小写在数据后面的包也能解析出全部章节', st.get('ch'), CH)
        c.eq('这类包的字数不再接近 0', (st.get('chars') or 0) > 1000, True)
        c.eq('认出了零长度条目并做了补扫', (st.get('diag') or {}).get('zeroSize', 0) >= CH, True)
        c.eq('补扫把这些条目改正了', (st.get('diag') or {}).get('fixed', 0) >= CH, True)

        # 两样同时来：本地头 csize=0 + 中央目录只列了 2 条（用户那本书的疑似形态）
        sc = by.get('scut.epub', {})
        c.eq('流式写入 + 条目数截断也能解析出全部章节', sc.get('ch'), CH)
        c.eq('这两样同时来也没丢节', (sc.get('diag') or {}).get('lost'), 0)

        # spine 只写了一节：目录 30 项、spine 1 项，按 spine 读就只有第一节
        sp = by.get('spine1.epub', {})
        c.eq('spine 残的书按目录补齐了章节', sp.get('ch'), CH)
        c.eq('诊断里记得 spine 原本只有 1 项', (sp.get('diag') or {}).get('spine'), 1)
        c.eq('诊断里记得从目录补了几节', (sp.get('diag') or {}).get('spineFilled'), CH - 1)
        c.eq('补齐之后没有丢节', (sp.get('diag') or {}).get('lost'), 0)

        # 诊断面板：书能打开、正文不对时，用户靠这一屏把结构数据发回来
        c.eq('书卡上点开菜单', pg.evaluate("""() => {
          const card = document.querySelector('.book');
          const more = card && card.querySelector('.book-more');
          if (more) { more.click(); return true; }
          return false;
        }"""), True)
        c.eq('菜单里有查看详情', pg.evaluate("""() => {
          const it = [...document.querySelectorAll('.menu-item')].find((x) => (x.textContent || '').includes('查看详情'));
          if (it) { it.click(); return true; }
          return false;
        }"""), True)
        pg.wait_for_timeout(350)
        has = pg.evaluate("""() => !!document.querySelector('[data-act="diag"]')""")
        c.eq('详情页有解析诊断按钮', has, True)
        txt = ''
        if has:
            pg.click('[data-act="diag"]')
            pg.wait_for_timeout(700)
            txt = pg.evaluate("() => { const p = document.querySelector('#modal-body pre'); return p ? p.textContent : ''; }")
        c.eq('诊断里写清条目数与清单声明', ('条目' in txt and '清单声明' in txt), True)
        c.eq('诊断里写清补扫结果', '补扫' in txt, True)
        c.eq('诊断里写清 spine 与章节数', ('spine' in txt and '章节' in txt), True)
        c.eq('诊断里带着版本号', bool(re.search(r'纸页\s+\d+\.\d+\.\d+', txt)), True)

        c.eq('pageerror 为 0', pg.errs, [])
    return c.finish()


if __name__ == '__main__':
    sys.exit(main())
