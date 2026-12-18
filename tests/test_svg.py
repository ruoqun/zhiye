"""EPUB 内联 SVG：清洗后保留，危险的东西必须清掉。

素材里有七种情况：path+symbol+use、script、foreignObject、内嵌 image、空壳 defs、
带 on* 的元素、没有 viewBox 但有宽高。这里逐条核对清洗结果。
"""

import sys

from common import Checks, browser, load_books, open_book, open_shelf, page, server
from playwright.sync_api import sync_playwright


def main():
    c = Checks('内联 SVG')
    with server() as u, sync_playwright() as pw, browser(pw) as b, page(b, 760, 900) as pg:
        open_shelf(pg, u, wait=800)
        load_books(pg, 'svg-test.epub', wait=2600)
        open_book(pg, 0, wait=2500)

        d = pg.evaluate("""()=>{const f=document.getElementById('r-flow'), s=[...f.querySelectorAll('svg')];
            return {n:s.length,
                scripts:f.querySelectorAll('svg script').length,
                fo:f.querySelectorAll('svg foreignObject').length,
                onAttr:s.some(x=>[...x.attributes].some(a=>a.name.toLowerCase().startsWith('on'))),
                ids:[...f.querySelectorAll('svg [id]')].map(e=>e.id),
                useHref:[...f.querySelectorAll('svg use')].map(x=>x.getAttribute('href')||''),
                imgs:[...f.querySelectorAll('svg image')].map(i=>({ds:i.getAttribute('data-src')||''})),
                widths:s.map(x=>Math.round(x.getBoundingClientRect().width)),
                flowW:Math.round(f.clientWidth),
                texts:f.querySelectorAll('svg text').length,
                drift:(window.Zhijian.Reader.drift||[]).length}}""")

        c(f'SVG 保留下来了（{d["n"]} 个）', d['n'] > 0)
        c.eq('script 被清掉', d['scripts'], 0)
        c.eq('foreignObject 被清掉', d['fo'], 0)
        c.eq('on* 属性被清掉', d['onAttr'], False)
        c('内部 id 全部加了前缀', all(i.startswith('rds') for i in d['ids']))
        c('use 的 href 指向改写后的 id',
          all(h.startswith('#rds') for h in d['useHref']) if d['useHref'] else True)
        c('内嵌 image 接进了图片通道',
          all(i['ds'] for i in d['imgs']) if d['imgs'] else True)
        c(f'SVG 没撑破版心（最大 {max(d["widths"]) if d["widths"] else 0} ≤ {d["flowW"]}）',
          all(w <= d['flowW'] + 2 for w in d['widths']))
        c.eq('偏移无漂移', d['drift'], 0)
        c.eq('pageerror 为 0', pg.errs, [])
    return c.finish()


if __name__ == '__main__':
    sys.exit(main())
