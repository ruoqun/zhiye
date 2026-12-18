"""双栏（一屏两页）：栏数、跨页页码、翻页步进、窄窗口与竖排的降级。

双栏是纯排版层的东西，但它跟页码、进度条、翻页步进是连着的，改任一处都可能把它弄坏。
"""

import re
import sys

from common import Checks, browser, load_books, open_shelf, page, server
from playwright.sync_api import sync_playwright

RANGE = re.compile(r'^\d+–\d+ / \d+ 页$')


def open_book(pg, name='big.epub', tries=25):
    pg.evaluate("(n)=>document.querySelector(`.book[data-id=\"file:${n}\"]`).click()", name)
    for _ in range(tries):
        pg.wait_for_timeout(600)
        if pg.evaluate("()=>!!window.Zhijian.Reader.data()"):
            return True
    return False


def state(pg):
    return pg.evaluate("""()=>{const R=window.Zhijian.Reader;
        return {cols:R.cols, page:R.page, pages:R.pages, pw:R.pw, step:R.step, gap:R.gap,
                two:!!window.Zhijian.S.cfg.settings.twoCol,
                no:(document.querySelector('#r-pageno')||{}).textContent||''}}""")


def main():
    c = Checks('双栏')
    with server() as u, sync_playwright() as pw, browser(pw) as b, page(b, 1600, 1000) as pg:
        open_shelf(pg, u, wait=900)
        load_books(pg, 'big.epub', wait=4800)
        c('能打开样本', open_book(pg))

        pg.evaluate("()=>document.querySelector('#r-settings').click()")
        pg.wait_for_timeout(700)
        c('排版面板里有「分栏」一格', pg.evaluate("()=>!!document.querySelector('#cols button[data-v=\"2\"]')"))

        pg.evaluate("()=>document.querySelector('#cols button[data-v=\"2\"]').click()")
        pg.wait_for_timeout(1600)
        s1 = state(pg)
        c.eq('切到双栏：data-cols=2', s1['cols'], 2)
        c('切到双栏：设置落盘', s1['two'])
        c.eq(f'双栏页码是区间（{s1["no"]}）', bool(RANGE.match(s1['no'])), True)
        c.eq('一屏位移 = 版心 + 中缝', round(s1['step'] - s1['pw'] - s1['gap'], 3), 0)
        c(f'中缝在 40–88px（{s1["gap"]}）', 40 <= s1['gap'] <= 88)

        pg.evaluate("()=>window.Zhijian.Reader.next()")
        pg.wait_for_timeout(900)
        s2 = state(pg)
        c.eq('翻一屏 = 前进一屏', s2['page'] - s1['page'], 1)
        first = int(re.match(r'^(\d+)', s1['no']).group(1))
        second = int(re.match(r'^(\d+)', s2['no']).group(1))
        c.eq('翻一屏页码 +2', second - first, 2)
        c.eq('总页数是屏数的两倍', s2['no'].split('/')[-1].strip().split()[0], str(s2['pages'] * 2))

        # 窄窗口：每栏不足 240px，自己退回单栏
        pg.set_viewport_size({'width': 560, 'height': 900})
        pg.wait_for_timeout(1400)
        s3 = state(pg)
        c.eq('窄窗口自动回单栏', s3['cols'], 1)
        c.eq('窄窗口页码回到单页', bool(RANGE.match(s3['no'])), False)

        pg.set_viewport_size({'width': 1600, 'height': 1000})
        pg.wait_for_timeout(1400)
        c.eq('拉宽后回到双栏', state(pg)['cols'], 2)

        # 竖排：一屏就是一列，双栏不成立
        pg.evaluate("()=>document.querySelector('#vtext button[data-v=\"1\"]').click()")
        pg.wait_for_timeout(1400)
        c.eq('竖排时强制单栏', state(pg)['cols'], 1)
        pg.evaluate("()=>document.querySelector('#cols button[data-v=\"2\"]').click()")
        pg.wait_for_timeout(900)
        c.eq('竖排下点双栏不会生效', state(pg)['cols'], 1)
        c.eq('竖排下设置也没被改', state(pg)['two'] and pg.evaluate("()=>window.Zhijian.S.cfg.settings.vtext"), 1)

        pg.evaluate("()=>document.querySelector('#vtext button[data-v=\"0\"]').click()")
        pg.wait_for_timeout(1400)
        c.eq('切回横排，双栏回来', state(pg)['cols'], 2)

        # 模式与分栏互相牵动：两边的设置与菜单都得跟着走
        def panel(pg):
            return pg.evaluate("""()=>{
              const seg=(id)=>[...document.querySelectorAll('#'+id+' button')]
                .filter(b=>b.getAttribute('aria-pressed')==='true').map(b=>b.dataset.v).join('') || '';
              const c=window.Zhijian.S.cfg.settings;
              return {modeSeg:seg('mode'), colsSeg:seg('cols'), mode:c.mode, two:!!c.twoCol,
                      dataMode:document.querySelector('#reader').dataset.mode,
                      dataCols:document.querySelector('#reader').dataset.cols};
            }""")

        pg.evaluate("()=>document.querySelector('#mode button[data-v=\"scroll\"]').click()")
        pg.wait_for_timeout(1500)
        st = panel(pg)
        c.eq('切到上下滚动：设置里的双栏一起关掉', st['two'], False)
        c.eq('切到上下滚动：菜单显示单栏', st['colsSeg'], '1')
        c.eq('切到上下滚动：确实是滚动', [st['modeSeg'], st['dataMode']], ['scroll', 'scroll'])

        pg.evaluate("()=>document.querySelector('#cols button[data-v=\"2\"]').click()")
        pg.wait_for_timeout(1800)
        st = panel(pg)
        c.eq('滚动里点双栏：自动切到分页', [st['mode'], st['dataMode']], ['page', 'page'])
        c.eq('滚动里点双栏：菜单跳到「左右分页」', st['modeSeg'], 'page')
        c.eq('滚动里点双栏：菜单显示双栏', st['colsSeg'], '2')
        c.eq('滚动里点双栏：真排成两栏', st['dataCols'], '2')
        c.eq('滚动里点双栏：说明不是「窗口太窄」', '不足 240px' in pg.evaluate(
            "()=>(document.querySelector('#cols-tip')||{}).textContent||''"), False)
        c.eq('滚动里点双栏：有提示', pg.evaluate(
            "()=>!!document.querySelector('.t-toast') && /分页/.test(document.querySelector('.t-toast').textContent)"), True)

        # 内核不认两栏时的兜底：说好两栏却排成通栏 → 退回单栏，中缝不再画
        pg.evaluate("()=>{const st=document.createElement('style'); st.id='force1col'; st.textContent='#r-flow{column-count:1 !important}'; document.head.appendChild(st); window.Zhijian.Reader.resize();}")
        pg.wait_for_timeout(900)
        fb = state(pg)
        c.eq('浏览器不肯排两栏时退回单栏', fb['cols'], 1)
        c.eq('退回单栏后中缝消失', pg.evaluate("()=>getComputedStyle(document.querySelector('#r-viewport'),'::after').content"), 'none')
        c.eq('退回单栏后页码不再是区间', bool(RANGE.match(fb['no'])), False)
        pg.evaluate("()=>{document.querySelector('#force1col').remove(); window.Zhijian.Reader.resize();}")
        pg.wait_for_timeout(900)
        c.eq('撤掉阻力后回到两栏', state(pg)['cols'], 2)

        # 中缝竖线：双栏时在版心中线上有一条淡线，单栏时不存在
        seam = pg.evaluate("""() => {
          const vp = document.querySelector('#r-viewport');
          const cs = getComputedStyle(vp, '::after');
          const pl = parseFloat(getComputedStyle(vp).getPropertyValue('--rd-pl')) || 0;
          const pr = parseFloat(getComputedStyle(vp).getPropertyValue('--rd-pr')) || 0;
          const want = pl + (vp.clientWidth - pl - pr) / 2;
          return { has: cs.content !== 'none' && cs.content !== '', x: parseFloat(cs.left),
                   w: parseFloat(cs.width), op: parseFloat(cs.opacity), want };
        }""")
        c.eq('双栏有中缝竖线', seam['has'], True)
        c.eq('中缝落在版心中线', round(seam['x'] - seam['want'], 1), 0)
        c.eq('中缝是 1px', seam['w'], 1)
        c('中缝足够淡但不隐形', 0.08 <= seam['op'] <= 0.35)

        pg.evaluate("()=>document.querySelector('#cols button[data-v=\"1\"]').click()")
        pg.wait_for_timeout(1200)
        c.eq('单栏没有中缝', pg.evaluate("()=>getComputedStyle(document.querySelector('#r-viewport'),'::after').content"), 'none')

        c.eq('pageerror 为 0', len(pg.errs), 0)
        return c.finish()


if __name__ == '__main__':
    sys.exit(main())
