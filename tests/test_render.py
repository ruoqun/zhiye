"""六本书 × 双视口：能不能都打开、有没有偏移漂移、外部请求是否为 0。

这是最像「端到端」的一条：真上架、真点开每一本、真渲染。它不检查具体长什么样
（那要靠截图人眼看），只保证不许出现的东西：页面错误、外部请求、偏移漂移。
"""

import sys

from common import Checks, browser, load_books, open_book, open_shelf, page, server
from playwright.sync_api import sync_playwright

BOOKS = ('table-test.epub', 'svg-test.epub', 'hyphen-en.epub',
         'rich.epub', 'big.epub', '测试txt.txt')


def run_view(b, u, w, h, tag, c):
    with page(b, w, h) as pg:
        open_shelf(pg, u, wait=900)
        load_books(pg, *BOOKS, wait=4500)
        n = pg.evaluate("()=>document.querySelectorAll('.book').length")
        c.eq(f'{tag} 六本书全部上架', n, len(BOOKS))
        for i in range(min(n, len(BOOKS))):
            open_book(pg, i, wait=2000)
            info = pg.evaluate("""()=>{const R=window.Zhijian.Reader, f=document.getElementById('r-flow');
                return {open:!!R.isOpen, drift:(R.drift||[]).length,
                        text:f.innerText.trim().length,
                        blocks:f.querySelectorAll('.rd-b').length,
                        len:R.bodyLen||0, lang:f.getAttribute('lang')}}""")
            # TXT 的前言章只有书名与作者两段（12 个字），块类也不是 .rd-b，
            # 所以这里的判据是「屏幕上真的有字」，而不是某个特定的类名。
            c(f'{tag} 第 {i + 1} 本打开且有字', info['open'] and info['text'] > 0)
            c.eq(f'{tag} 第 {i + 1} 本偏移无漂移', info['drift'], 0)
            c(f'{tag} 第 {i + 1} 本有正文字符', info['len'] > 0)
            pg.keyboard.press('Escape')
            pg.wait_for_timeout(700)
        c.eq(f'{tag} pageerror 为 0', pg.errs, [])
        c.eq(f'{tag} 外部请求为 0', pg.ext, [])


def main():
    c = Checks('端到端回归')
    with server() as u, sync_playwright() as pw, browser(pw) as b:
        run_view(b, u, 1440, 900, '桌面', c)
        run_view(b, u, 414, 896, '手机', c)
    return c.finish()


if __name__ == '__main__':
    sys.exit(main())
