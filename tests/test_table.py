"""EPUB 表格：整表当一块渲染，保留行列，不被拆成连排文字。

回归的是 v2.27.0 修的那个 P0：EPUB_RENDER_TAG 少了 'table'，每个 td 各自成段。
"""

import sys

from common import Checks, browser, load_books, open_book, open_shelf, page, server
from playwright.sync_api import sync_playwright


def main():
    c = Checks('表格渲染')
    with server() as u, sync_playwright() as pw, browser(pw) as b, page(b, 1200, 900) as pg:
        open_shelf(pg, u, wait=700)
        load_books(pg, 'table-test.epub', wait=2600)
        c.eq('table-test 上架', pg.evaluate("()=>document.querySelectorAll('.book').length"), 1)
        open_book(pg, 0, wait=2500)

        info = pg.evaluate("""()=>{const t=document.querySelector('#r-flow table');
            if(!t) return {no:true, spreads:[...document.querySelectorAll('#r-flow .rd-b')]
                .map(e=>e.textContent.slice(0,30))};
            const cs=getComputedStyle(t), td=getComputedStyle(t.querySelector('td'));
            const r=t.getBoundingClientRect();
            return {rows:t.rows.length, cells:t.querySelectorAll('td,th').length,
                    display:cs.display, border:td.borderTopWidth,
                    w:Math.round(r.width), flowW:Math.round(document.getElementById('r-flow').clientWidth),
                    text:t.textContent.replace(/\\s+/g,' ').slice(0,60)}}""")
        c('表格被渲染成 <table>', not info.get('no'))
        if not info.get('no'):
            c.eq('表格 display 是 table', info['display'], 'table')
            c(f'行数与素材一致（{info["rows"]} 行）', info['rows'] == 4)
            c(f'单元格数正确（{info["cells"]} 个）', info['cells'] >= 6)
            c('单元格有边框', info['border'] not in ('0px', ''))
            c(f'表格没撑破版心（{info["w"]} ≤ {info["flowW"]}）', info['w'] <= info['flowW'] + 2)
            c('单元格文字带分隔（可检索）', len(info['text']) > 10)
        c.eq('偏移无漂移', pg.evaluate("()=>(window.Zhijian.Reader.drift||[]).length"), 0)
        c.eq('pageerror 为 0', pg.errs, [])
    return c.finish()


if __name__ == '__main__':
    sys.exit(main())
