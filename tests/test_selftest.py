"""纯函数层自检：走 ?selftest，读结果条，要求全绿。

这一层不碰 DOM 排版，只测「文本模型」自己：分块、字符偏移、检索范围、
判重、CSS 作用域、表格确认、SVG 清洗规则。改动解析器后先跑这个，几十秒。
"""

import re
import sys

from common import Checks, browser, page, server
from playwright.sync_api import sync_playwright


def main():
    c = Checks('纯函数自检')
    with server() as u, sync_playwright() as pw, browser(pw) as b, page(b) as pg:
        pg.goto(u + '?selftest')
        # 等结果条出现而不是固定睡 5s：机器冷启动时 92 条要跑几秒，固定等待会偶发假红
        try:
            pg.wait_for_selector('#selftest-bar', timeout=20000)
        except Exception:
            pass
        bar = pg.evaluate("""()=>{const b=document.getElementById('selftest-bar');
            return b?{text:b.innerText, cls:b.className}:null}""")
        c('结果条存在', bar is not None)
        if bar:
            text = bar['text']
            m = re.search(r'(\d+)\s*/\s*(\d+)', text)
            c('结果条有通过数', m is not None)
            if m:
                ok, total = int(m.group(1)), int(m.group(2))
                c.eq(f'全部通过（{ok}/{total}）', ok, total)
                c(f"断言条数不少于 92（当前 {total}）", total >= 92)
            c('没有失败标红', 'fail' not in bar['cls'].lower())
        c.eq('pageerror 为 0', pg.errs, [])
    return c.finish()


if __name__ == '__main__':
    sys.exit(main())
