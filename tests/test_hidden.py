"""隐蔽失败兜底：慢存储 / Worker 不回话 / 开书与排版异常。

这三处以前的共同症状是「界面停在某个中间态，一个字都不解释」——
书架凭空变空、检索面板永远转圈、正文停在「正在翻开…」。
它们都不是崩溃，所以没有报错框，用户只会觉得点了没反应。
"""
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from common import Checks, browser, fixture, load_books, open_shelf, page, server, until   # noqa: E402
from playwright.sync_api import sync_playwright                                              # noqa: E402

# 让 indexedDB.open 的成功回调晚 3 秒：库里本来有数据，只是这台机器读得慢
SLOW_IDB = """(() => {
  const real = indexedDB.open.bind(indexedDB);
  const d = Object.getOwnPropertyDescriptor(IDBRequest.prototype, 'onsuccess')
         || Object.getOwnPropertyDescriptor(IDBOpenDBRequest.prototype, 'onsuccess');
  indexedDB.open = function (...a) {
    const req = real(...a);
    Object.defineProperty(req, 'onsuccess', {
      configurable: true,
      set(fn) { d.set.call(req, function (ev) { setTimeout(() => fn.call(req, ev), 3000); }); },
      get() { return d.get.call(req); },
    });
    return req;
  };
})();"""

# Worker 收下 search 却不回话：等价于它在检索途中被杀
DEAF_WORKER = """(() => {
  const realPost = Worker.prototype.postMessage;
  Worker.prototype.postMessage = function (msg) {
    if ((msg || {}).t === 'search') { return; }
    return realPost.call(this, msg);
  };
})();"""

SEED = """async () => {
  const file = new File(['第一章\\n' + '正文。'.repeat(200)], '兜底测试.txt', { type: 'text/plain' });
  await Zhijian.addFilesSource([{ name: '兜底测试.txt', file }]);
}"""


def main():
    c = Checks('隐蔽失败兜底')
    with server() as u, sync_playwright() as pw, browser(pw) as b:
        # ---------- A 存储读得慢，不等于没有书 ----------
        ctx = b.new_context(viewport={'width': 390, 'height': 844})   # 存储按 context 隔离，必须同一个
        pg = ctx.new_page()
        open_shelf(pg, u)
        pg.evaluate(SEED)
        until(pg, "() => Zhijian.S.books.size", 1, tries=40)
        pg.wait_for_timeout(1500)
        ctx.add_init_script(SLOW_IDB)      # 对之后创建的页面生效
        slow = ctx.new_page()
        slow.errs = []
        slow.on('pageerror', lambda e: slow.errs.append(str(e)))
        slow.goto(u)
        slow.wait_for_timeout(6000)
        st = slow.evaluate("""() => ({
          srcs: Zhijian.S.srcs.length, books: Zhijian.S.books.size,
          cards: document.querySelectorAll('.book').length,
          text: (document.querySelector('#shelf-body, #content, body') || {}).innerText || '',
        })""")
        c.eq('A 慢存储启动后仍认得已有书库', (st['srcs'], st['books']), (1, 1))
        c('A 慢存储启动后书架有卡片而不是空', st['cards'] >= 1)
        c('A 慢存储启动后不显示「还没有书」的空态', '把散落的小说' not in st['text'])
        slow.close()
        ctx.close()

        # ---------- B Worker 不回话，检索不能永远转圈 ----------
        ctx2 = b.new_context(viewport={'width': 1280, 'height': 900})
        ctx2.add_init_script(DEAF_WORKER)
        p2 = ctx2.new_page()
        p2.errs = []
        p2.on('pageerror', lambda e: p2.errs.append(str(e)))
        p2.goto(u)
        p2.wait_for_timeout(1200)
        p2.evaluate("""async () => {
          for (const n of ['甲.txt', '乙.txt']) {
            const file = new File(['第一章\\n' + '关键词在这儿。'.repeat(300)], n, { type: 'text/plain' });
            await Zhijian.addFilesSource([{ name: n, file }]);
          }
        }""")
        p2.wait_for_timeout(2000)
        p2.evaluate("""() => {
          window.Zhijian.SrWorker.timeout = 1500;      // 测试里把 20 秒压到 1.5 秒
          const bk = [...document.querySelectorAll('.book')].find((x) => /甲|乙/.test(x.innerText));
          bk.querySelector('.book-cover').dispatchEvent(new MouseEvent('click', { bubbles: true }));
        }""")
        p2.wait_for_timeout(2200)
        has_input = p2.evaluate("""() => {
          const btn = document.querySelector('#r-search');
          if (btn) btn.click();
          const i = document.querySelector('#sr-input');
          if (!i) return false;
          i.value = '关键词'; i.dispatchEvent(new Event('input', { bubbles: true }));
          return true;
        }""")
        c('B 检索面板能打开并输入关键词', has_input)
        ok = until(p2, "() => /处/.test((document.querySelector('#sr-results')||{}).innerText||'')", True, tries=40)
        txt = p2.evaluate("() => (document.querySelector('#sr-results')||{}).innerText||''")
        c('B Worker 不回话时检索改走主线程并给出结果', ok and '处' in txt)
        c('B Worker 不回话时不留在「正在查找…」', '正在查找' not in txt)
        p2.close()
        ctx2.close()

        # ---------- C 开书抛异常，正文区要给说法与出路 ----------
        with page(b) as pg:
            open_shelf(pg, u)
            load_books(pg, os.path.basename(fixture('测试txt.txt')))
            pg.evaluate("() => { Zhijian.Reader.loadChapter = async () => { throw new Error('章节炸了（人为）'); }; }")
            pg.evaluate("""() => document.querySelector('.book').querySelector('.book-cover')
                             .dispatchEvent(new MouseEvent('click', { bubbles: true }))""")
            ok = until(pg, "() => /这本书没翻开/.test((document.querySelector('#r-flow')||{}).innerText||'')", True, tries=30)
            c('C 开书异常时正文区给出原因', ok)
            c('C 开书异常时指明具体错误', '章节炸了（人为）' in pg.evaluate("() => document.querySelector('#r-flow').innerText"))
            c('C 开书异常时不留在「正在翻开…」',
              not pg.evaluate("() => /正在翻开/.test(document.querySelector('#r-flow').innerText)"))
            c('C 开书异常卡片带「回书架」按钮', pg.evaluate("() => !!document.querySelector('#rd-back-shelf')"))
            pg.evaluate("() => document.querySelector('#rd-back-shelf').click()")
            pg.wait_for_timeout(500)
            c('C 点「回书架」真的回到书架', pg.evaluate("() => !Zhijian.Reader.isOpen"))

        # ---------- D 排版抛异常，同样不能白屏 ----------
        with page(b) as pg:
            open_shelf(pg, u)
            load_books(pg, os.path.basename(fixture('测试txt.txt')))
            pg.evaluate("() => { Zhijian.Reader.genSeg = async () => { throw new Error('渲染炸了（人为）'); }; }")
            pg.evaluate("""() => document.querySelector('.book').querySelector('.book-cover')
                             .dispatchEvent(new MouseEvent('click', { bubbles: true }))""")
            ok = until(pg, "() => /这一章没能排出来/.test((document.querySelector('#r-flow')||{}).innerText||'')", True, tries=30)
            c('D 排版异常时正文区给出原因', ok)
            c('D 排版异常时正文区真的写进了字，不是空壳',
              len(pg.evaluate("() => document.querySelector('#r-flow').innerText.trim()")) > 8)
            c('D 排版异常被就地接住，没有冒成未捕获错误', pg.errs == [])
    return c.finish()


if __name__ == '__main__':
    sys.exit(main())
