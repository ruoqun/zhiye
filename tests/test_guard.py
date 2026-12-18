"""守门层：CSP 是否真的在拦、浏览器能力探测、启动是否还有空转。

这几条不测「书渲染得对不对」，测的是「不该发生的事有没有发生」：
页面发不发得出网络请求、旧内核会不会被如实告知、启动过程有没有白跑的定时器、
被删掉的那两个函数有没有偷偷回来。
"""

import sys

from common import Checks, browser, load_books, open_book, open_shelf, page, server
from playwright.sync_api import sync_playwright


def main():
    c = Checks('守门层')
    with server() as u, sync_playwright() as pw, browser(pw) as b, page(b) as pg:
        open_shelf(pg, u)
        load_books(pg, 'rich.epub', 'table-test.epub', 'svg-test.epub', wait=3600)

        # 1 死代码不复存在
        gone = pg.evaluate("""()=>({
            pv: typeof window.fetchVisits,
            sv: typeof window.syncVersion,
            visits: 'visits' in window.Zhijian.S,
            verLink: !!document.querySelector('[data-ver][href]'),
            ver: (document.querySelector('.sf-ver')||{}).textContent||''
        })""")
        c.eq('fetchVisits 已删除', gone['pv'], 'undefined')
        c.eq('syncVersion 已删除', gone['sv'], 'undefined')
        c.eq('state 里不再有 visits 字段', gone['visits'], False)
        c.eq('版本号不再挂外链', gone['verLink'], False)

        # 2 CSP 负向验证：拦得住 fetch / WebSocket / 外链脚本 / 外链图片
        r = pg.evaluate("""async()=>{
            const out={};
            try { await fetch('https://example.com/x.json'); out.fetch='通过'; }
            catch(e){ out.fetch='拦'; }
            out.ws = await new Promise((res)=>{
                try { const w=new WebSocket('wss://example.com/s');
                      w.onerror=()=>res('拦'); w.onopen=()=>res('通过');
                      setTimeout(()=>res('无反应'), 1500); }
                catch(e){ res('拦'); }
            });
            out.script = await new Promise((res)=>{
                const s=document.createElement('script'); s.src='https://example.com/x.js';
                s.onerror=()=>res('拦'); s.onload=()=>res('通过');
                document.head.appendChild(s); setTimeout(()=>res('无反应'), 1500);
            });
            out.img = await new Promise((res)=>{
                const i=new Image(); i.onerror=()=>res('拦'); i.onload=()=>res('通过');
                i.src='https://example.com/a.png'; setTimeout(()=>res('无反应'), 1500);
            });
            return out}""")
        for k in ('fetch', 'ws', 'script', 'img'):
            c.eq(f'CSP 挡住外链 {k}', r[k], '拦')

        # 3 放行的部分没被误伤：blob 插图 / Worker / 真实检索
        open_book(pg, 0, wait=2600)
        img = pg.evaluate("""()=>{const im=[...document.querySelectorAll('#r-flow img')];
            return {n:im.length, ok:im.filter(i=>i.complete&&i.naturalWidth>0).length}}""")
        c('CSP 没拦住 blob 插图', img['n'] > 0 and img['ok'] == img['n'])
        c('CSP 放行 blob Worker（检索线程的前提）', pg.evaluate("""()=>{
            try { const w=new Worker(URL.createObjectURL(new Blob(['self.close()'],{type:'text/javascript'})));
                  w.terminate(); return true } catch(e){ return false }}"""))
        pg.keyboard.press('Escape')
        pg.wait_for_timeout(700)
        pg.evaluate("()=>{window.Zhijian.S.cfg.shelf.scope='text'}")
        pg.fill('#search-input', '插图')          # 两个字的词：FS_MIN=2，单字会被直接忽略
        pg.wait_for_timeout(3000)
        c('CSP 没拦住全文检索', pg.evaluate("()=>!!document.querySelector('[data-fs-hit]')"))
        pg.fill('#search-input', '')
        pg.wait_for_timeout(400)

        # 4 能力探测存在且与真实支持情况一致
        cap = pg.evaluate("()=>window.Zhijian.CAP") if pg.evaluate("()=>!!window.Zhijian.CAP") else None
        c('CAP 可读', cap is not None)
        if cap:
            real = pg.evaluate("""()=>({mix:CSS.supports('color','color-mix(in oklch, red, blue)'),
                h:!!(window.Highlight&&CSS.highlights)})""")
            c.eq('CAP.colorMix 与内核一致', cap['colorMix'], real['mix'])
            c.eq('CAP.highlight 与内核一致', cap['highlight'], real['h'])
            c.eq('CAP.ok 与 miss 自洽', cap['ok'], len(cap['miss']) == 0)

        # 5 设置里如实写出来
        pg.click('#btn-settings')
        pg.wait_for_timeout(700)
        row = pg.evaluate("""()=>{const it=[...document.querySelectorAll('.set-item')]
            .find(d=>/浏览器能力/.test(d.textContent));
            return it?{num:it.querySelector('.set-num').textContent,
                       span:it.querySelector('.set-item-text span').textContent}:null}""")
        c('设置里有「浏览器能力」一行', row is not None)
        if row:
            c.eq('能力行结论与 CAP 一致', row['num'], '完整' if cap and cap['ok'] else '降级')
        pg.keyboard.press('Escape')
        pg.wait_for_timeout(400)

        # 6 全程没有页面错误、没有外部请求
        c.eq('pageerror 为 0', pg.errs, [])
        c.eq('外部请求为 0', pg.ext, [])

    # 7 独立起一页测存活定时器
    #   只盯 d>=3000 的：Promise.race 那种 1200ms 超时是正常设计（到点自己结束），
    #   真正要防的是「10 秒轮询」这类每次都白挂的常驻定时器。
    #   判据挂在「启动完成」上而不是固定秒数：机器慢的时候 2.5 秒还没 ready，
    #   看门狗本来就该还活着，那不是缺陷，是测试时机不对。
    with server() as u, sync_playwright() as pw, browser(pw) as b, page(b) as pg:
        pg.add_init_script("""(()=>{const st=window.setTimeout,ct=window.clearTimeout;
            window.__live=new Map();
            window.setTimeout=function(f,d,...a){const id=st.call(window,f,d,...a);
                if(d>=3000)window.__live.set(id,d);return id};
            window.clearTimeout=function(id){window.__live.delete(id);return ct.call(window,id)}})()""")
        open_shelf(pg, u, wait=800)
        try:
            pg.wait_for_function("()=>!!window.__zjReady", timeout=10000)
            ready = True
        except Exception:
            ready = False
        c('启动完成（10 秒内 ready）', ready)
        left = pg.evaluate("()=>[...window.__live.values()]")
        c.eq('启动完成后没有残留的长定时器（≥3s）', left, [])

    return c.finish()


if __name__ == '__main__':
    sys.exit(main())
