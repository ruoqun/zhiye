"""键盘焦点：弹窗打开后焦点进面板、Tab 在面板内循环、关闭后还给触发者。

只在文件层面测（Playwright 的 Tab 与真实浏览器一致），不测读屏器语序。
"""

import sys

from common import Checks, browser, open_shelf, page, server
from playwright.sync_api import sync_playwright


def main():
    c = Checks('键盘焦点')
    with server() as u, sync_playwright() as pw, browser(pw) as b, page(b) as pg:
        open_shelf(pg, u, wait=900)
        pg.click('#btn-settings')
        pg.wait_for_timeout(700)

        c('开窗后焦点在面板内',
          pg.evaluate("()=>document.getElementById('modal').contains(document.activeElement)"))
        inside = []
        for _ in range(14):
            pg.keyboard.press('Tab')
            inside.append(pg.evaluate(
                "()=>document.getElementById('modal').contains(document.activeElement)"))
        c('Tab 连按 14 次都没跑出弹窗', all(inside))

        pg.evaluate("""()=>{const m=document.getElementById('modal');
            const f=[...m.querySelectorAll('button:not([disabled]),a[href],input:not([disabled])')]
                .filter(e=>e.offsetParent!==null); f[0].focus()}""")
        pg.keyboard.press('Shift+Tab')
        c('Shift+Tab 从首个回绕到末个', pg.evaluate("""()=>{const m=document.getElementById('modal');
            const f=[...m.querySelectorAll('button:not([disabled]),a[href],input:not([disabled])')]
                .filter(e=>e.offsetParent!==null); return document.activeElement===f[f.length-1]}"""))

        pg.keyboard.press('Escape')
        pg.wait_for_timeout(600)
        c.eq('关窗后焦点还给触发按钮',
             pg.evaluate("()=>document.activeElement.id"), 'btn-settings')

        # 弹窗内容被替换（设置 → 更新日志）后，焦点仍应留在面板内
        pg.click('#btn-settings')
        pg.wait_for_timeout(500)
        pg.click('#modal [data-act="changelog"]')
        pg.wait_for_timeout(500)
        # 内容替换后焦点由焦点管理器补回面板：给它最多 1.5s，别和渲染抢先后
        inside = False
        for _ in range(15):
            inside = pg.evaluate("()=>document.getElementById('modal').contains(document.activeElement)")
            if inside: break
            pg.wait_for_timeout(100)
        c('换内容后焦点仍在面板内', inside)
        pg.keyboard.press('Escape')
        pg.wait_for_timeout(500)
        c('二次关闭后焦点仍能回来',
          pg.evaluate("()=>document.activeElement.id") in ('btn-settings', 'modal'))
        c.eq('pageerror 为 0', pg.errs, [])
    return c.finish()


if __name__ == '__main__':
    sys.exit(main())
