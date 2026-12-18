"""目录（table of contents）解析：四种真实写法都要出树，锚点要真落地。

- nav.xhtml 带 properties="nav"（EPUB3 教科书式）
- nav.xhtml 没写 properties（自制书常见，靠文件名兜底）
- 只有 toc.ncx（EPUB2 老书，navPoint 全在 navMap 里）
- 两者都有（nav 优先，不许被 ncx 覆盖）

外加：nav 里带 #frag 的分节项要保留片段，点了落锚点而不是章首。
"""

import sys

from common import Checks, browser, load_books, open_shelf, page, server
from playwright.sync_api import sync_playwright

# 期望的目录形状：[depth, title, 有 frag]
WANT = [
    [0, '第一章 起点', False],
    [0, '第二章 转折', False],
    [1, '第一节', True],
    [1, '第二节', True],
    [0, '卷三', False],
    [1, '第三章 终局', False],
]
# ncx 那份没写 <span> 卷分组，形状是 3 + 1
WANT_NCX = [
    [0, '第一章 起点', False],
    [0, '第二章 转折', False],
    [1, '第一节', True],
    [0, '第三章 终局', False],
]


def open_book(pg, name, tries=25):
    pg.evaluate("(n)=>document.querySelector(`.book[data-id=\"file:${n}\"]`).click()", name)
    for _ in range(tries):
        pg.wait_for_timeout(600)
        if pg.evaluate("()=>!!window.Zhijian.Reader.data()"):
            return True
    return False


def shape(pg):
    return pg.evaluate("""()=>window.Zhijian.Reader.data().toc
        .map((n)=>[n.depth, n.title, !!n.frag])""")


def close_book(pg):
    pg.evaluate("()=>{const R=window.Zhijian.Reader; if(R.close) R.close()}")
    pg.wait_for_timeout(350)


def main():
    c = Checks('目录解析')
    with server() as u, sync_playwright() as pw, browser(pw) as b, page(b) as pg:
        open_shelf(pg, u, wait=900)
        load_books(pg, 'toc-nav.epub', 'toc-noprops.epub', 'toc-ncx.epub', 'toc-both.epub', wait=4200)

        for f in ('toc-nav.epub', 'toc-noprops.epub', 'toc-both.epub'):
            c(f'能打开 {f}', open_book(pg, f))
            c.eq(f'{f}：目录层级', shape(pg), WANT)
            pg.evaluate("()=>document.querySelector('#r-toc').click()")
            pg.wait_for_timeout(700)
            c.eq(f'{f}：面板行数 = 目录项数', pg.evaluate("()=>document.querySelectorAll('#toc-list li').length"), len(WANT))
            c(f'{f}：卷三是不可点的分组',
              pg.evaluate("()=>!!document.querySelector('#toc-list li.toc-group')"))
            c(f'{f}：分节项带锚点',
              pg.evaluate(f"()=>document.querySelectorAll('#toc-list li[data-anchor]').length") == 2)
            pg.evaluate("()=>window.Zhijian.Reader.closePanels&&window.Zhijian.Reader.closePanels()")
            close_book(pg)

        # EPUB2：只有 toc.ncx —— 修之前这里目录整本是空的，navPoint 在 navMap 下面够不着
        c('能打开 toc-ncx.epub', open_book(pg, 'toc-ncx.epub'))
        c.eq('只有 ncx 的书也有目录', shape(pg), WANT_NCX)
        c('ncx 的标题来自 navLabel，不是文件名',
          pg.evaluate("()=>window.Zhijian.Reader.data().toc[0].title") == '第一章 起点')

        # 锚点：点「第二节」要落到那一段，不是章首
        pg.evaluate("()=>document.querySelector('#r-toc').click()")
        pg.wait_for_timeout(600)
        pg.evaluate("""()=>{const li=[...document.querySelectorAll('#toc-list li')]
            .find((l)=>l.textContent.includes('第三节')||l.textContent.includes('第一节'));li.querySelector('button').click()}""")
        pg.wait_for_timeout(1400)
        c('点分节项落在「第一节」这一章',
          pg.evaluate("()=>{const d=window.Zhijian.Reader.data();return d.chapters[window.Zhijian.Reader.ci].title}") == '第一节')

        c.eq('pageerror 为 0', len(pg.errs), 0)

        # 没有目录的书：不许只有「一章」，也不许只认「第N章」
        loads = ('auto-h1.epub', 'auto-ptext.epub', 'auto-num.epub')
        load_books(pg, *loads, wait=4200)
        for f, want in (
            ('auto-h1.epub', ['清晨', '正午', '深夜']),
            ('auto-ptext.epub', ['第一章 开端', '第二章 发展', '尾声']),
            ('auto-num.epub', ['1. 出发', '2. 抵达', '3. 归来']),
        ):
            c(f'能打开 {f}', open_book(pg, f))
            c.eq(f'{f}：按标题自动切章', pg.evaluate("()=>window.Zhijian.Reader.data().chapters.map((x)=>x.title)"), want)
            c.eq(f'{f}：正文没被切丢', pg.evaluate("()=>window.Zhijian.Reader.data().text.length > 200"), True)
            close_book(pg)
        c.eq('pageerror 仍为 0', len(pg.errs), 0)
        return c.finish()


if __name__ == '__main__':
    sys.exit(main())
