"""一键跑全部：顺序执行 tests/test_*.py，汇总退出码。

顺序是刻意的：先纯函数自检（最快、最能定性），再端到端，再各专项，
最后守门层（CSP 与定时器这类「不该发生」的检查）。
"""

import os
import subprocess
import sys
import time

HERE = os.path.dirname(os.path.abspath(__file__))
ORDER = ['test_selftest.py', 'test_render.py', 'test_table.py',
         'test_svg.py', 'test_toc.py', 'test_cols.py', 'test_anim.py', 'test_focus.py', 'test_shelf.py',
         'test_restart.py', 'test_zipdamage.py', 'test_comic.py', 'test_import.py', 'test_hidden.py', 'test_guard.py']

# 缺了哪个就算哪个失败，不静默跳过
missing = [n for n in ORDER if not os.path.exists(os.path.join(HERE, n))]
if missing:
    raise SystemExit('缺少测试文件：' + '、'.join(missing))

only = sys.argv[1:]
names = [n for n in ORDER if not only or any(o in n for o in only)]

rows = []
t0 = time.time()
for n in names:
    print('\n' + '=' * 60 + f'\n{n}\n' + '=' * 60)
    t = time.time()
    r = subprocess.run([sys.executable, os.path.join(HERE, n)], cwd=HERE)
    rows.append((n, r.returncode, round(time.time() - t, 1)))

print('\n' + '=' * 60)
for n, code, sec in rows:
    print(f'{"PASS" if code == 0 else "FAIL"}  {n:20s} {sec:>5.1f}s')
bad = [n for n, code, _ in rows if code]
print(f'\n{len(rows) - len(bad)}/{len(rows)} 个文件通过，总计 {time.time() - t0:.1f}s')
sys.exit(0 if not bad else 1)
