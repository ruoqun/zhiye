"""「从头读」的二次确认：首次要问、记住后不问、还能改回来。

这条链路有四件事容易一起坏：弹窗没出来（等于白加）、取消却已经动了进度、
勾了「不再问」没存进配置、存进去之后没有回头路。四件都测。
"""

import sys

from common import Checks, browser, load_books, open_shelf, page, server
from playwright.sync_api import sync_playwright

BOOK = 'file:big.epub'

MODAL_UP = ("()=>{const m=document.querySelector('#modal');"
            "return !!m && !m.hidden && document.querySelector('#modal-title').textContent.trim()}")

OPEN_DETAIL_START = """()=>{document.querySelector('.book-more').click();
    setTimeout(()=>{const it=[...document.querySelectorAll('.menu-item')]
        .find(x=>x.textContent.includes('查看详情')); it&&it.click();
        setTimeout(()=>{const s=document.querySelector('[data-act="start"]'); s&&s.click()},250)},60)}"""

OPEN_MENU_START = """()=>{document.querySelector('.book-more').click();
    setTimeout(()=>{const it=[...document.querySelectorAll('.menu-item')]
        .find(x=>x.textContent.includes('从头开始读')); it&&it.click()},60)}"""


def main():
    c = Checks('从头读确认')
    with server() as u, sync_playwright() as pw, browser(pw) as b, page(b) as pg:
        open_shelf(pg, u, wait=900)
        load_books(pg, 'big.epub', wait=3000)
        c.eq('一本书上架', pg.evaluate("()=>document.querySelectorAll('.book').length"), 1)

        # 造一个「已经读到第 2 章」的状态，等下用它验证取消没动进度
        # 进度 + 读完标记一起造：详情入口最容易漏清 finished
        pg.evaluate("()=>{const c=window.Zhijian.S.cfg.books['%s'];c.progress={c:1,o:5};c.percent=1;c.finished=true}" % BOOK)

        # ① 默认要问
        pg.evaluate(OPEN_MENU_START)
        pg.wait_for_timeout(500)
        c.eq('点从头读先弹确认', pg.evaluate(MODAL_UP), '从头读')
        c('弹窗里有「不再问」勾选框', pg.evaluate("()=>!!document.querySelector('#restart-skip')"))
        c('说明里点明了进度会被覆盖',
          '进度' in pg.evaluate("()=>document.querySelector('#modal-body').textContent"))

        # ② 取消：进度原样，阅读器没开
        pg.evaluate("()=>document.querySelector('[data-act=\"restart-cancel\"]').click()")
        pg.wait_for_timeout(400)
        c.eq('取消后进度没动',
             pg.evaluate("()=>{const p=window.Zhijian.S.cfg.books['%s'].progress;return p&&p.c===1&&p.o===5}" % BOOK),
             True)
        c.eq('取消后没进阅读器', pg.evaluate("()=>!!window.Zhijian.Reader.isOpen"), False)
        c.eq('取消后读完标记也还在',
             pg.evaluate("()=>window.Zhijian.S.cfg.books['%s'].finished" % BOOK), True)
        c.eq('取消后被记住的偏好仍是「要问」',
             pg.evaluate("()=>window.Zhijian.S.cfg.settings.askRestart"), True)

        # ③ 走详情页入口，勾「不再问」并确认：偏好落盘、书开了、读完标记被清
        pg.evaluate(OPEN_DETAIL_START)
        pg.wait_for_timeout(600)
        c.eq('详情入口也先弹确认', pg.evaluate(MODAL_UP), '从头读')
        pg.evaluate("()=>{document.querySelector('#restart-skip').checked=true}")
        pg.evaluate("()=>document.querySelector('[data-act=\"restart-ok\"]').click()")
        pg.wait_for_timeout(1200)
        c.eq('确认后进了阅读器', pg.evaluate("()=>!!window.Zhijian.Reader.isOpen"), True)
        c.eq('勾过之后偏好变成「不再问」',
             pg.evaluate("()=>window.Zhijian.S.cfg.settings.askRestart"), False)
        c.eq('详情入口把读完标记清掉了',
             pg.evaluate("()=>window.Zhijian.S.cfg.books['%s'].finished" % BOOK), False)
        c.eq('百分比也回到 0',
             pg.evaluate("()=>window.Zhijian.S.cfg.books['%s'].percent" % BOOK), 0)

        # ④ 再来一次：不弹窗，直接开
        pg.evaluate("()=>window.Zhijian.Reader.close()")
        pg.wait_for_timeout(700)
        pg.evaluate(OPEN_MENU_START)
        pg.wait_for_timeout(900)
        c.eq('记住后不再弹窗', pg.evaluate("()=>{const m=document.querySelector('#modal');return !!m && !m.hidden}"), False)
        c.eq('记住后直接开书', pg.evaluate("()=>!!window.Zhijian.Reader.isOpen"), True)

        # ⑤ 回头路：排版设置里那个开关能把询问打开回来
        pg.evaluate("()=>window.Zhijian.Reader.renderSettings()")
        pg.wait_for_timeout(400)
        c('设置里能找到「从头读前确认」开关', pg.evaluate("()=>!!document.querySelector('#ask-restart')"))
        c.eq('开关此刻是关的', pg.evaluate("()=>document.querySelector('#ask-restart').dataset.on"), 'false')
        pg.evaluate("()=>document.querySelector('#ask-restart').click()")
        pg.wait_for_timeout(400)
        c.eq('打开开关后偏好回来了',
             pg.evaluate("()=>window.Zhijian.S.cfg.settings.askRestart"), True)

        # ⑥ 打开后又该问了（阅读器内的「从头重读」走的是 all 分支）
        pg.evaluate("()=>window.Zhijian.Reader.moreMenu()")
        pg.wait_for_timeout(400)
        pg.evaluate("""()=>{const it=[...document.querySelectorAll('.menu-item')]
            .find(x=>x.textContent.includes('从头重读')); it&&it.click()}""")
        pg.wait_for_timeout(600)
        c.eq('恢复后又开始问', pg.evaluate(MODAL_UP), '从头重读')
        c('all 分支的文案点名了书签和标签',
          all(k in pg.evaluate("()=>document.querySelector('#modal-body').textContent")
              for k in ('书签', '标签', '收藏')))

    sys.exit(c.finish())


if __name__ == '__main__':
    main()
