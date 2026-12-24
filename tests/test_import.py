"""手机端导入：已有书时再导入、IndexedDB 写不进去、重新导入被 hidden 吞掉。

真实反馈：「手机端在有书籍时候从设置的导入文件导入，可能会导入失败」。

复现出来的根因是一条静默的路：导入要先把文件来源存进 IndexedDB（saveSrcs → idb.set），
而 idb.set 只等事务的 oncomplete 与 onerror。配额超限、页面切到后台、数据库被回收时，
事务只发 onabort —— 于是那个 Promise 永不 settle，await saveSrcs() 卡死，
后面的 scan() 永远不执行：书架没变化、也没有任何提示，用户看到的就是「导入失败」。

手机端更容易撞上这条的原因很实在：File 是整份拷进 IDB 的，书架里带一本几百兆的漫画，
再导入一本就要把整批重新写一遍，配额和内存都吃紧。
"""
import os
import sys
import tempfile

from common import Checks, browser, open_shelf, page, server
from playwright.sync_api import sync_playwright

IPHONE = ('Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 '
          '(KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1')

# 把 indexedDB.open 换成「事务只会 abort」的假实现：这正是配额超限 / 切后台时的样子
ABORT_IDB = """(() => {
  const store = { put: () => ({}), delete: () => ({}), get: () => ({}) };
  const fakeDb = {
    transaction() {
      const t = { objectStore: () => store };
      setTimeout(() => { if (t.onabort) t.onabort(); }, 20);
      return t;
    },
    close() {},
  };
  window.indexedDB.open = function () {
    const req = { result: fakeDb };
    setTimeout(() => { req.onsuccess && req.onsuccess(); }, 0);
    return req;
  };
})();"""

IMP = """async (name) => {
  const Z = window.Zhijian;
  const file = new File(['第一章 开端\\n' + '正文内容。'.repeat(400)], name, { type: 'text/plain' });
  const t0 = Date.now();
  const r = await Promise.race([
    Z.addFilesSource([{ name, file }]).then(() => 'done'),
    new Promise((res) => setTimeout(() => res('hung'), 6000)),
  ]);
  return { r, ms: Date.now() - t0, books: Z.S.books.size, srcs: Z.S.srcs.length,
    hidden: (Z.S.cfg.hidden || []).slice(), filesSaved: Z.S.filesSaved };
}"""


def mobile_ctx(b, script=None):
    ctx = b.new_context(viewport={'width': 390, 'height': 844}, is_mobile=True, has_touch=True, user_agent=IPHONE)
    if script:
        ctx.add_init_script(script)
    return ctx


def main():
    c = Checks('导入')
    with server() as u, sync_playwright() as pw, browser(pw) as b:
        # ---- 1. 真 IDB：先导入一本，再在已有书的情况下导入第二本
        ctx = mobile_ctx(b)
        pg = ctx.new_page()
        pg.errs = []
        pg.on('pageerror', lambda e: pg.errs.append(str(e)))
        open_shelf(pg, u, wait=1200)
        c.eq('手机端认出来了', pg.evaluate("() => matchMedia('(pointer: coarse)').matches && /iPhone/.test(navigator.userAgent)"), True)

        r1 = pg.evaluate(IMP, '第一本.txt')
        c.eq('第一本导入完成', r1['r'], 'done')
        c.eq('第一本上架', r1['books'], 1)
        c.eq('文件来源记住了', r1['filesSaved'], True)

        r2 = pg.evaluate(IMP, '第二本.txt')
        c.eq('已有书时再导入也能完成', r2['r'], 'done')
        c.eq('第二本上架（两本都在）', r2['books'], 2)
        c.eq('合并进同一个来源，不会每本一行', r2['srcs'], 1)
        c.eq('两本都被记住', r2['filesSaved'], True)

        # ---- 2. 重新导入被 hidden 吞掉：id 一样，扫描会跳过
        pg.evaluate("""() => { const Z = window.Zhijian;
          Z.S.cfg.hidden = ['file:第一本.txt']; Z.S.books.delete('file:第一本.txt'); Z.renderShelf(); }""")
        r3 = pg.evaluate(IMP, '第一本.txt')
        c.eq('重新导入同名文件能完成', r3['r'], 'done')
        c.eq('hidden 里那条被解开（不然书回不来）', 'file:第一本.txt' in r3['hidden'], False)
        c.eq('重新导入的书真的回到书架', pg.evaluate("() => !!window.Zhijian.S.books.get('file:第一本.txt')"), True)
        c.eq('pageerror 为 0', pg.errs, [])
        ctx.close()

        # ---- 3. 假 IDB（事务只 abort）：不能卡住，书要照样上架
        ctx2 = mobile_ctx(b, ABORT_IDB)
        pg2 = ctx2.new_page()
        pg2.errs = []
        pg2.on('pageerror', lambda e: pg2.errs.append(str(e)))
        pg2.goto(u)
        for _ in range(24):
            if pg2.evaluate("() => !!window.__zjReady"):
                break
            pg2.wait_for_timeout(500)
        r4 = pg2.evaluate(IMP, '写不进去.txt')
        c.eq('IDB 事务 abort 时导入不会挂住', r4['r'], 'done')
        c.eq('书照样上架（本次会话可用）', r4['books'], 1)
        c.eq('明确标记「记不住」，界面据此提示重新导入', r4['filesSaved'], False)
        c.eq('pageerror 为 0（假 IDB 页面）', pg2.errs, [])
        ctx2.close()

        # ---- 4. 超大文件不往 IDB 里塞
        ctx3 = mobile_ctx(b)
        pg3 = ctx3.new_page()
        open_shelf(pg3, u, wait=1200)
        big = pg3.evaluate("""async () => {
          const Z = window.Zhijian;
          // 只量存取策略，不真造 600MB：拿一个带 size 的 File 壳就够了（saveSrcs 只看 size）
          const fake = new File([new Uint8Array(8)], '巨物.epub');
          Object.defineProperty(fake, 'size', { value: 600 * 1024 * 1024 });
          Z.S.srcs.push({ id: 'sBig', kind: 'files', name: '导入的 1 个文件', files: [{ name: '巨物.epub', file: fake }], enabled: true, writable: false, prefix: '' });
          Z.syncPrimary();
          await Z.saveSrcs();
          const saved = await new Promise((res) => { const q = indexedDB.open('zhijian-reader', 1); q.onsuccess = () => { const g = q.result.transaction('kv').objectStore('kv').get('zhijian.filesrcs.v1'); g.onsuccess = () => res(g.result); }; });
          return { filesSaved: Z.S.filesSaved, saved: (saved || []).map((s) => (s.files || []).map((f) => f.name)) };
        }""")
        c.eq('超过 512MB 的单个文件不参与持久化', big['saved'], [])
        c.eq('并且如实标记「记不住」', big['filesSaved'], False)
        ctx3.close()
    return c.finish()


if __name__ == '__main__':
    sys.exit(main())
