#!/usr/bin/env python3
"""更新日志的表维护与校验。

`纸页-更新日志.md` 里有两处按版本排列的内容，方向相反：

  · 「一、版本总表」——倒序（最新在上），给读者查
  · 「二、逐版记录」——升序（按时间演进），给维护者读

手工往总表插行非常容易插错位置：v2.23.0 到 v2.29.1 就是这么被逐次插到
2.22.6 后面、越堆越倒的，最后表变成「一段升序 + 一段降序」。顺序不该靠
人盯，所以：

  python3 build/tools/changelog.py --sort    # 把总表按版本号降序重排（幂等）
  python3 build/tools/changelog.py --check   # 只校验，顺序不对就非零退出（CI 用）

注意：这个脚本只动总表的数据行顺序，表头、说明、表格后的分隔线一律原样保留。
"""
import pathlib
import re
import sys

ROOT = pathlib.Path(__file__).resolve().parents[2]
DOC = ROOT / '纸页-更新日志.md'
HEAD_TABLE = '## 一、版本总表'
HEAD_LOG = '## 二、'
HEAD_LOG_FULL = '## 二、逐版记录'


def vkey(v):
    """版本号排序键：'2.29.1' → (2, 29, 1)；'原型' 这类无编号行排最后。"""
    return tuple(int(x) for x in v.split('.')) if re.match(r'^\d', v.strip()) else (0,)


def locate(lines):
    s = next(i for i, l in enumerate(lines) if l.startswith(HEAD_TABLE))
    e = next(i for i, l in enumerate(lines) if l.startswith(HEAD_LOG))
    seg = lines[s:e]
    ti = [i for i, l in enumerate(seg) if l.startswith('|')]
    if len(ti) < 3:
        raise SystemExit('总表里没有找到表格')
    return s, e, seg, ti


def split_table(seg, ti):
    """拆成 (表前文字, 表头两行, 数据行, 表后文字)，四段拼回去必须等于原 seg。"""
    t0, t1 = ti[0], ti[-1]
    return seg[:t0], seg[t0:t0 + 2], seg[t0 + 2:t1 + 1], seg[t1 + 1:]


def version_of(row):
    return row.split('|')[1].strip()


def sort_rows(rows):
    return sorted(rows, key=lambda r: vkey(version_of(r)), reverse=True)


def log_versions(lines):
    text = '\n'.join(lines)
    sec = text.split(HEAD_LOG_FULL)[1].split('## 三、')[0]
    return re.findall(r'^### v?([\d.]+)', sec, re.M)


def main():
    mode = '--check'
    for a in sys.argv[1:]:
        if a in ('--sort', '--check'):
            mode = a
    lines = DOC.read_text(encoding='utf-8').split('\n')
    s, e, seg, ti = locate(lines)
    pre, head, rows, tail = split_table(seg, ti)

    vers = [version_of(r) for r in rows]
    dup = sorted({v for v in vers if vers.count(v) > 1})
    ordered = sort_rows(rows)
    ok_order = vers == [version_of(r) for r in ordered]

    logs = log_versions(lines)
    missing_log = [v for v in vers if re.match(r'^\d', v) and v not in logs]
    dup_log = sorted({v for v in logs if logs.count(v) > 1})
    ok_log_order = all(vkey(logs[i]) <= vkey(logs[i + 1]) for i in range(len(logs) - 1))

    if mode == '--sort':
        if ok_order and not dup:
            print('总表已是降序，无需改动')
            return 0
        new_lines = lines[:s] + pre + head + ordered + tail + lines[e:]
        DOC.write_text('\n'.join(new_lines), encoding='utf-8')
        print(f'总表已重排：{len(rows)} 行，{vers[0]} → {vers[-1]}')
        return 0

    problems = []
    if not ok_order:
        first = next(i for i in range(len(vers) - 1) if vkey(vers[i]) < vkey(vers[i + 1]))
        problems.append(f'总表不是严格降序：第 {first + 3} 行 {vers[first]} 后面跟着 {vers[first + 1]}')
    if dup:
        problems.append('总表有重复版本：' + '、'.join(dup))
    if not ok_log_order:
        problems.append('逐版记录不是升序')
    if dup_log:
        problems.append('逐版记录有重复章节：' + '、'.join(dup_log))

    if problems:
        print('更新日志有问题：')
        for p in problems:
            print('  - ' + p)
        print('\n跑 `python3 build/tools/changelog.py --sort` 可以自动修正总表顺序。')
        return 1

    note = ''
    if missing_log:
        note = f'（{len(missing_log)} 个版本只有总表行、没有逐版小节：{"、".join(missing_log)}）'
    print(f'OK  总表 {len(rows)} 行降序 · 逐版 {len(logs)} 节升序{note}')
    return 0


if __name__ == '__main__':
    sys.exit(main())
