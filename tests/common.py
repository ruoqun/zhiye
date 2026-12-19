"""纸页回归测试的公共底座：路径、本地服务器、浏览器、断言收集。

为什么必须走 http 而不是直接双击 file://
----------------------------------------
纸页在 file:// 下会抛 OPFS SecurityError，且 fetch 不能跨 file。涉及写盘、
目录来源、配置备份的路径在 file:// 下根本走不到。测试统一起一个本地静态
服务器，与真实使用（双击打开）在渲染上等价，只是把存储路径打通。

只用标准库 + playwright。chromium 优先用系统里现成的（省几百 MB 下载），
找不到就交给 playwright 自带的那个。
"""

import contextlib
import glob
import os
import socket
import subprocess
import sys
import time
import urllib.parse

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)                      # 项目根目录（成品 html 就在这）
FIX = os.path.join(HERE, 'fixtures')
PORT = int(os.environ.get('ZHIYE_PORT', '8099'))


# ---------------------------------------------------------------- 路径

def html_path():
    """成品 html。

    项目根目录里可能还躺着早期中间产物（比如改名前的底座），所以多份时的规则是：
    先认约定文件名，再退回「体积最大的那份」—— 成品必然比任何中间产物都大。
    想指定别的，用环境变量 ZHIYE_HTML。
    """
    forced = os.environ.get('ZHIYE_HTML')
    if forced:
        return forced if os.path.isabs(forced) else os.path.join(ROOT, forced)
    cands = sorted(glob.glob(os.path.join(ROOT, '*.html')))
    if not cands:
        raise SystemExit('项目根目录下没有找到 html：' + ROOT)
    if len(cands) == 1:
        return cands[0]
    named = [p for p in cands if os.path.basename(p) == '纸页-本地阅读器.html']
    pick = named[0] if named else max(cands, key=os.path.getsize)
    print('提示：根目录有多份 html，本次测的是 ' + os.path.basename(pick)
          + '（用 ZHIYE_HTML 可指定其它）')
    return pick


def url():
    # 用相对项目根的路径，产物放在 dist/ 之类子目录里也能测（quote 默认保留 /）
    rel = os.path.relpath(os.path.abspath(html_path()), ROOT).replace(os.sep, '/')
    return f'http://localhost:{PORT}/' + urllib.parse.quote(rel)


def fixture(*names):
    """fixtures/ 下的测试素材，缺一个就直接报错（不要静默跳过）。"""
    out = []
    for n in names:
        p = os.path.join(FIX, n)
        if not os.path.exists(p):
            raise SystemExit('缺少测试素材：' + p)
        out.append(p)
    return out[0] if len(out) == 1 else out


# ---------------------------------------------------------------- 服务器

def _port_open(port):
    with socket.socket() as s:
        s.settimeout(0.3)
        return s.connect_ex(('127.0.0.1', port)) == 0


@contextlib.contextmanager
def server():
    """8099 已经有人在跑就直接用，否则临时起一个并在结束时收掉。"""
    if _port_open(PORT):
        yield url()
        return
    proc = subprocess.Popen([sys.executable, '-m', 'http.server', str(PORT)],
                            cwd=ROOT, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    try:
        for _ in range(60):
            if _port_open(PORT):
                break
            time.sleep(0.1)
        else:
            raise SystemExit(f'本地服务器没能起来（端口 {PORT}）')
        yield url()
    finally:
        proc.terminate()
        try:
            proc.wait(timeout=3)
        except subprocess.TimeoutExpired:
            proc.kill()


# ---------------------------------------------------------------- 浏览器

def _chrome():
    for p in (os.environ.get('CHROMIUM'),
              '/usr/local/bin/chromium',
              '/usr/bin/chromium',
              '/usr/bin/chromium-browser',
              '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'):
        if p and os.path.exists(p):
            return p
    return None          # 回落到 playwright 自带的 chromium


@contextlib.contextmanager
def browser(pw):
    kw = {'args': ['--no-sandbox']}
    exe = _chrome()
    if exe:
        kw['executable_path'] = exe
    b = pw.chromium.launch(**kw)
    try:
        yield b
    finally:
        b.close()


def page_url_ok(u):
    """外部请求的判定：只放行本地服务器、file:、data:、blob:。"""
    return u.startswith((u.rsplit('/', 1)[0], 'file:', 'data:', 'blob:'))


@contextlib.contextmanager
def page(b, width=1280, height=900):
    """一个干净上下文里的新页；errs / ext 会把页面错误与外部请求都记下来。"""
    ctx = b.new_context(viewport={'width': width, 'height': height},
                        accept_downloads=True)
    pg = ctx.new_page()
    pg.errs, pg.ext = [], []
    pg.on('pageerror', lambda e: pg.errs.append(str(e)))
    pg.on('request', lambda r: pg.ext.append(r.url) if not page_url_ok(r.url) else None)
    try:
        yield pg
    finally:
        ctx.close()


def open_shelf(pg, u=None, wait=800):
    pg.goto(u or url())
    pg.wait_for_timeout(wait)


def load_books(pg, *names, wait=3000):
    pg.set_input_files('#file-pick-files', fixture(*names))
    pg.wait_for_timeout(wait)


def open_book(pg, index=0, wait=2200):
    pg.evaluate("""(i)=>{const c=document.querySelectorAll('.book')[i];
        c.querySelector('.book-cover').dispatchEvent(new MouseEvent('click',{bubbles:true}))}""", index)
    pg.wait_for_timeout(wait)


# ---------------------------------------------------------------- 断言

def until(pg, expr, want, tries=60, gap=100):
    """轮询到条件成立为止。等 scan() / 重扫这类异步收尾时用它，
    别用固定 sleep 赌机器快慢 —— 全量跑时机器更忙，同一个 sleep 就不够了。"""
    for _ in range(tries):
        try:
            if pg.evaluate(expr) == want:
                return True
        except Exception:
            pass
        pg.wait_for_timeout(gap)
    return False


class Checks:
    """一行一条，跑完统一汇总；退出码给 run_all 用。"""

    def __init__(self, title=''):
        self.title = title
        self.rows = []

    def __call__(self, name, ok):
        ok = bool(ok)
        self.rows.append((name, ok))
        print(('  ok   ' if ok else '  FAIL ') + name)
        return ok

    def eq(self, name, got, want):
        ok = got == want
        return self(name if ok else f'{name}（实际 {got!r}，期望 {want!r}）', ok)

    def finish(self):
        bad = [n for n, v in self.rows if not v]
        total = len(self.rows)
        print(f'\n{self.title}：{total - len(bad)}/{total} 通过'
              + ('' if not bad else '\n失败项：\n  - ' + '\n  - '.join(bad)))
        return 0 if not bad else 1
