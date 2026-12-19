"""书架交互：倾斜、收藏、搜索与范围、页签、多选、开书返回、弹窗焦点、排序菜单。

这一条最容易在改 UI 时被碰坏，跑一遍十几秒，比手点快。
"""

import sys

from common import Checks, browser, load_books, open_shelf, page, server, until
from playwright.sync_api import sync_playwright


def main():
    c = Checks('书架交互')
    with server() as u, sync_playwright() as pw, browser(pw) as b, page(b) as pg:
        open_shelf(pg, u, wait=900)
        load_books(pg, 'table-test.epub', '测试txt.txt', 'svg-test.epub', wait=3200)
        c.eq('三本书上架', pg.evaluate("()=>document.querySelectorAll('.book').length"), 3)

        bb = pg.query_selector('.book .book-cover').bounding_box()
        pg.mouse.move(bb['x'] + bb['width'] * 0.3, bb['y'] + bb['height'] * 0.3)
        pg.wait_for_timeout(140)
        pg.mouse.move(bb['x'] + bb['width'] * 0.7, bb['y'] + bb['height'] * 0.6)
        pg.wait_for_timeout(240)
        c('鼠标倾斜生效', pg.evaluate(
            "()=>{const k=document.querySelector('.t-tilt-card');"
            "return !!k&&k.style.getPropertyValue('--tilt-ry')!==''}"))

        pg.evaluate("()=>document.querySelector('.book .book-fav').click()")
        pg.wait_for_timeout(600)
        c('收藏可切换', pg.evaluate(
            "()=>{const id=document.querySelector('.book').dataset.id;"
            "return !!window.Zhijian.S.cfg.books[id].favorite}"))

        pg.fill('#search-input', 'table')
        pg.wait_for_timeout(700)
        c.eq('搜索过滤', pg.evaluate("()=>document.querySelectorAll('.book').length"), 1)
        pg.fill('#search-input', '')
        pg.wait_for_timeout(500)

        pg.click('#search-scope')
        pg.wait_for_timeout(500)
        c('搜索范围菜单弹出', pg.evaluate("()=>!!document.querySelector('.menu, .t-menu, [role=menu]')"))
        pg.keyboard.press('Escape')
        pg.wait_for_timeout(350)

        pg.evaluate("""()=>{const t=[...document.querySelectorAll('#mode-tabs .t-tab')]
            .find(x=>x.textContent.includes('标签')); if(t)t.click()}""")
        pg.wait_for_timeout(600)
        c.eq('页签切到标签', pg.evaluate("()=>window.Zhijian.S.cfg.shelf.mode"), 'tag')
        pg.evaluate("()=>document.querySelectorAll('#mode-tabs .t-tab')[0].click()")
        pg.wait_for_timeout(450)

        pg.evaluate("""()=>{const k=document.querySelector('.book');
            k.dispatchEvent(new MouseEvent('click',{bubbles:true,ctrlKey:true}))}""")
        pg.wait_for_timeout(500)
        c('Ctrl 点击进多选', pg.evaluate("()=>!!(window.Zhijian.Sel&&window.Zhijian.Sel.on)"))
        pg.keyboard.press('Escape')
        pg.wait_for_timeout(450)
        c('Esc 退出多选', pg.evaluate("()=>!(window.Zhijian.Sel&&window.Zhijian.Sel.on)"))

        pg.evaluate("""()=>document.querySelector('.book .book-cover')
            .dispatchEvent(new MouseEvent('click',{bubbles:true}))""")
        pg.wait_for_timeout(2200)
        c('能从书架打开书', pg.evaluate("()=>!!window.Zhijian.Reader.isOpen"))
        pg.keyboard.press('Escape')
        pg.wait_for_timeout(800)

        pg.click('#btn-settings')
        pg.wait_for_timeout(650)
        c('设置打开且焦点在内', pg.evaluate(
            "()=>{const m=document.getElementById('modal');"
            "return !m.hidden&&m.contains(document.activeElement)}"))
        pg.keyboard.press('Escape')
        pg.wait_for_timeout(550)
        c.eq('关设置把焦点还给按钮', pg.evaluate("()=>document.activeElement.id"), 'btn-settings')

        pg.click('#btn-sort')
        pg.wait_for_timeout(450)
        c('排序菜单弹出', pg.evaluate("()=>!!document.querySelector('.menu')"))
        pg.keyboard.press('Escape')
        pg.wait_for_timeout(300)

        # 统计块的两套口径：
        #   四格（本藏书 / 在读 / 未读 / 读完）永远是视图范围的全量 —— 它们是筛选入口，
        #   被自己筛掉就点不回去了（v2.28.3 修的 bug：点「本在读 0」整排变 0）。
        #   字数与阅读时长跟着筛选走 —— 点「本读完」就该是「这些读完的书一共多少字、读了多久」。
        pg.evaluate("""()=>{const Z=window.Zhijian,S=Z.S;const ids=[...S.books.keys()];
            S.cfg.books[ids[0]].finished=true;S.cfg.books[ids[0]].percent=1;
            S.cfg.books[ids[1]].percent=0;Z.Store.schedule();Z.renderShelf()}""")
        pg.wait_for_timeout(1300)

        KEYS = ('books', 'reading', 'unread', 'done')

        def nums():
            return pg.evaluate("""()=>{const g={};document.querySelectorAll('#stats .stat')
                .forEach((d)=>{g[d.dataset.k]=+d.querySelector('.stat-num').textContent});return g}""")

        def four(v):
            return {k: v.get(k) for k in KEYS}

        before = nums()
        c.eq('三本书的统计：本藏书 3', before.get('books'), 3)
        c.eq('一本读完、其余未读', (before.get('done'), before.get('reading')), (1, 0))
        c('全部视图下有字数', before.get('words', 0) > 0)

        pg.evaluate("""()=>document.querySelector('#stats .stat[data-filter="reading"]').click()""")
        pg.wait_for_timeout(1300)
        after = nums()
        c.eq('点「本在读 0」后四格不跟着归零', four(after), four(before))
        c.eq('点「本在读 0」后字数归零', after.get('words'), 0)
        c.eq('点「本在读 0」后列表为空', pg.evaluate("()=>document.querySelectorAll('.book').length"), 0)

        pg.evaluate("""()=>document.querySelector('#stats .stat[data-filter="done"]').click()""")
        pg.wait_for_timeout(1300)
        done = nums()
        c.eq('点「本读完」后本藏书仍是 3', done.get('books'), 3)
        c.eq('点「本读完」后四格仍是全量', four(done), four(before))
        c(f'点「本读完」后字数只剩那一本（{done.get("words")} < {before.get("words")}）',
          0 < done.get('words', 0) < before.get('words', 0))
        c.eq('点「本读完」后列表只剩 1 本', pg.evaluate("()=>document.querySelectorAll('.book').length"), 1)
        c.eq('当前高亮落在「本读完」',
             pg.evaluate("()=>[...document.querySelectorAll('.stat.is-on')].map((x)=>x.dataset.k)"), ['done'])

        pg.evaluate("""()=>document.querySelector('#stats .stat[data-filter="all"]').click()""")
        pg.wait_for_timeout(1300)
        back = nums()
        c.eq('点回「本藏书」后列出全部 3 本', pg.evaluate("()=>document.querySelectorAll('.book').length"), 3)
        c.eq('点回「本藏书」后字数恢复全量', back.get('words'), before.get('words'))

        # 同一个动作写了两遍最容易漂：清除进度、收藏、从头读都各有两三个入口。
        # 这里钉住两条真漂过的：配置被删之后从详情收藏不能只是「按钮变个样」；
        # 详情页清除进度也得把 lastBook 带走，否则「接着读」还指着这本已经归零的书。
        # 坑：清掉 cfg 会连 addedAt 一起没，recent 排序把这本书甩到最后，
        # 所以下面一律用记下来的 id 去找元素，不依赖「DOM 第一本」。
        pg.evaluate("""()=>{const Z=window.Zhijian,S=Z.S,id=document.querySelector('.book').dataset.id;
            window.__tid=id;const c=S.cfg.books[id]||(S.cfg.books[id]={});
            c.progress={c:1,o:2};c.percent=.2;S.cfg.lastBook=id;Z.Store.schedule();Z.renderShelf()}""")
        pg.wait_for_timeout(800)
        pg.evaluate("()=>document.querySelector('.book[data-id=\"'+window.__tid+'\"] .book-more').click()")
        pg.wait_for_timeout(340)
        pg.evaluate("""()=>{const it=[...document.querySelectorAll('.menu-item')]
            .find(x=>x.textContent.includes('清除本书进度'));it&&it.click()}""")
        pg.wait_for_timeout(700)
        c.eq('清除进度后配置真的没了',
             pg.evaluate("()=>typeof window.Zhijian.S.cfg.books[window.__tid]"), 'undefined')
        c.eq('清除进度也把 lastBook 带走',
             pg.evaluate("()=>String(window.Zhijian.S.cfg.lastBook)"), 'null')

        pg.evaluate("()=>document.querySelector('.book[data-id=\"'+window.__tid+'\"] .book-more').click()")
        pg.wait_for_timeout(340)
        pg.evaluate("""()=>{const it=[...document.querySelectorAll('.menu-item')]
            .find(x=>x.textContent.includes('查看详情'));it&&it.click()}""")
        pg.wait_for_timeout(700)
        pg.evaluate("()=>document.querySelector('[data-act=\"fav\"]').click()")
        pg.wait_for_timeout(700)
        c.eq('配置被删后从详情收藏仍然存得住',
             pg.evaluate("()=>{const c=window.Zhijian.S.cfg.books[window.__tid];return !!c&&c.favorite===true}"), True)
        c.eq('卡片上的心也跟着变成已收藏',
             pg.evaluate("()=>{const f=document.querySelector('.book[data-id=\"'+window.__tid+'\"] .book-fav');return f&&f.dataset.liked}"), 'true')
        pg.evaluate("()=>document.querySelector('[data-act=\"close\"]').click()")
        pg.wait_for_timeout(500)

        # 详情页那条「清除进度」也要清 lastBook（书架菜单那条一直是清的）
        pg.evaluate("""()=>{const Z=window.Zhijian,S=Z.S,id=document.querySelector('.book').dataset.id;
            window.__tid2=id;const c=S.cfg.books[id]||(S.cfg.books[id]={});
            c.progress={c:1,o:2};c.percent=.2;S.cfg.lastBook=id;Z.Store.schedule()}""")
        pg.evaluate("()=>document.querySelector('.book[data-id=\"'+window.__tid2+'\"] .book-more').click()")
        pg.wait_for_timeout(340)
        pg.evaluate("""()=>{const it=[...document.querySelectorAll('.menu-item')]
            .find(x=>x.textContent.includes('查看详情'));it&&it.click()}""")
        pg.wait_for_timeout(700)
        pg.evaluate("()=>document.querySelector('[data-act=\"clear\"]').click()")
        pg.wait_for_timeout(700)
        c.eq('详情页清除进度也把 lastBook 带走',
             pg.evaluate("()=>String(window.Zhijian.S.cfg.lastBook)"), 'null')

        # 「移出书架」在导入文件这条上是硬删：配置一起没、没有「放回」。
        # 目录来源那条只记 hidden（设置里能放回），所以只有这一条拦。
        pg.evaluate("""()=>{const Z=window.Zhijian,S=Z.S,id=document.querySelector('.book').dataset.id;
            window.__rid=id;const c=S.cfg.books[id]||(S.cfg.books[id]={});c.progress={c:1,o:3};Z.Store.schedule()}""")
        n_before = pg.evaluate("()=>document.querySelectorAll('.book').length")
        pg.evaluate("()=>document.querySelector('.book[data-id=\"'+window.__rid+'\"] .book-more')?.click()")
        pg.wait_for_timeout(340)
        pg.evaluate("""()=>{const it=[...document.querySelectorAll('.menu-item')]
            .find(x=>x.textContent.includes('移出书架'));it&&it.click()}""")
        pg.wait_for_timeout(500)
        c.eq('导入的书移出前先弹确认',
             pg.evaluate("()=>document.querySelector('#modal-title').textContent.trim()"), '把这本移出书架？')
        c.eq('确认框说清配置一起删',
             pg.evaluate("()=>document.querySelector('#modal-body').innerHTML.includes('进度、书签、标签会一起删掉')"), True)
        c.eq('确认框说清没有放回',
             pg.evaluate("()=>document.querySelector('#modal-body').innerHTML.includes('没有「放回」')"), True)
        pg.evaluate("()=>document.querySelector('[data-act=\"cf-no\"]')?.click()")
        pg.wait_for_timeout(500)
        c.eq('取消后这本书还在', pg.evaluate("()=>document.querySelectorAll('.book').length"), n_before)
        c.eq('取消后配置也还在',
             pg.evaluate("()=>!!window.Zhijian.S.cfg.books[window.__rid]"), True)
        # 再点一次，这回真移出
        pg.evaluate("()=>document.querySelector('.book[data-id=\"'+window.__rid+'\"] .book-more')?.click()")
        pg.wait_for_timeout(340)
        pg.evaluate("""()=>{const it=[...document.querySelectorAll('.menu-item')]
            .find(x=>x.textContent.includes('移出书架'));it&&it.click()}""")
        pg.wait_for_timeout(500)
        pg.evaluate("()=>document.querySelector('[data-act=\"cf-yes\"]')?.click()")
        pg.wait_for_timeout(1600)
        c.eq('确认后这本书没了',
             until(pg, "()=>document.querySelectorAll('.book').length", n_before - 1), True)
        c.eq('确认后配置也没了',
             until(pg, "()=>typeof window.Zhijian.S.cfg.books[window.__rid]", 'undefined'), True)

        # 移除整个来源（一个文件夹 / 一批导入的文件）以前一句话都不问，一点就连带整批书消失。
        # 现在先弹一句：说清会没几本、按钮写「移除来源」、取消能回到来源列表。
        pg.evaluate("()=>document.querySelector('#btn-settings').click()")
        pg.wait_for_timeout(600)
        n_src = pg.evaluate("()=>window.Zhijian.S.srcs.length")
        c.eq('设置面板里列出来源', n_src >= 1, True)
        pg.evaluate("()=>document.querySelector('[data-src-rm]')?.click()")
        pg.wait_for_timeout(500)
        c.eq('移除来源先弹确认',
             pg.evaluate("()=>document.querySelector('#modal-title').textContent.trim()"), '移除这个来源？')
        c.eq('确认框说清会消失几本',
             pg.evaluate("()=>/本<\\/b>会从书架消失/.test(document.querySelector('#modal-body').innerHTML)"), True)
        c.eq('确认框说清进度还留着',
             pg.evaluate("()=>document.querySelector('#modal-body').innerHTML.includes('进度、书签、标签都还留着')"), True)
        c.eq('按钮上写的是动作本身',
             pg.evaluate("()=>{const b=document.querySelector('[data-act=\"cf-yes\"]');return b?b.textContent.trim():'(没弹确认框)'}"),
             '移除来源')
        pg.evaluate("()=>document.querySelector('[data-act=\"cf-no\"]')?.click()")
        pg.wait_for_timeout(600)
        c.eq('取消后来源一个都没少', pg.evaluate("()=>window.Zhijian.S.srcs.length"), n_src)
        c.eq('取消后回到来源列表',
             pg.evaluate("()=>document.querySelector('#modal-title').textContent.trim()"), '设置')
        # 再点一次，这回真移除
        pg.evaluate("()=>document.querySelector('[data-src-rm]')?.click()")
        pg.wait_for_timeout(500)
        pg.evaluate("()=>document.querySelector('[data-act=\"cf-yes\"]')?.click()")
        pg.wait_for_timeout(1600)
        c.eq('确认之后来源真的没了',
             until(pg, "()=>window.Zhijian.S.srcs.length", n_src - 1), True)

        c.eq('pageerror 为 0', pg.errs, [])
    return c.finish()


if __name__ == '__main__':
    sys.exit(main())
