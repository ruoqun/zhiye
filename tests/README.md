# 纸页 · 回归测试

十条检查，覆盖「文本模型」「真渲染」「专项交互」「不该发生的事」四层。全部无头运行，一条命令跑完约两分半。

## 跑之前

```bash
pip install playwright          # 只需要这一个第三方包
```

浏览器优先用系统里现成的（`/usr/local/bin/chromium`、`chromium`、Chrome）。找不到才用 `playwright install chromium`。想指定别的：`CHROMIUM=/path/to/chrome python3 tests/run_all.py`。

## 怎么跑

```bash
python3 tests/run_all.py                 # 全部
python3 tests/run_all.py table svg       # 只跑名字里含这些字的
python3 tests/test_table.py              # 单跑一条，看详细输出
```

退出码 0 = 全过，非 0 = 有失败。每条会用 `ok / FAIL` 逐行打印，失败项末尾汇总。

## 十条各管什么

| 文件 | 层 | 管什么 |
|---|---|---|
| `test_selftest.py` | 纯函数 | 跳 `?selftest` 跑内置 96 条断言，要求全绿。改解析器后先跑这个，7 秒 |
| `test_render.py` | 端到端 | 六本书 × 双视口逐本打开：有字、偏移不漂、无页面错误、无外部请求 |
| `test_table.py` | 专项 | EPUB 表格整表单块：行列保留、有边框、不撑破版心、单元格文字可检索 |
| `test_svg.py` | 专项 | 内联 SVG 清洗后保留：script / foreignObject / on* 清掉，id 改名、use 跟随 |
| `test_toc.py` | 专项 | 目录四种真实写法（nav 带/缺 properties、只有 toc.ncx、两者都有）+ 三本无目录书按标题自动切章；分节项的 #frag 要落锚点 |
| `test_cols.py` | 专项 | 双栏：栏数、跨页页码、一屏步进、窄窗与竖排的自动降级 |
| `test_anim.py` | 专项 | 翻页过渡四种（无/平移/淡变/翻影）：面板选项、状态与设置一致、淡变中途真变淡且收尾回到 1、连点不卡在半透明、暗带方向与用完不走、瞬时跳转不放动画、换类型清中间态 |
| `test_focus.py` | 专项 | 弹窗焦点：开窗进面板、Tab 循环、关闭还给触发者、换内容不丢 |
| `test_shelf.py` | 专项 | 书架交互：倾斜、收藏、搜索与范围、页签、多选、开书返回、排序菜单 |
| `test_restart.py` | 专项 | 「从头读」二次确认：首次必问、取消不动进度、勾过不再问、设置里能改回来 |
| `test_guard.py` | 守门 | CSP 真拦得住外链、blob 没被误伤、能力探测与内核一致、启动不留长定时器、死代码没回来 |

## 为什么必须起服务器

测试统一走 `http://localhost:8099`，由 `common.py` 自动起停（已有人在跑就直接用）。

`file://` 下 OPFS 抛 `SecurityError`、`fetch` 不能跨 file，涉及写盘与目录来源的路径在测试里走不到。http 下与双击打开在渲染上等价，只是把存储路径打通了。

## 素材

`fixtures/` 里十四个，都是几十 KB 的小文件，专门为触发某条路径做的：

- `table-test.epub` —— 带 caption、thead、colspan，还塞了恶意的 `td{width:600px;font-size:9px}`
- `svg-test.epub` —— 七种 SVG 情况：path+symbol+use、script、foreignObject、内嵌 image、空壳 defs、on* 属性、缺 viewBox
- `hyphen-en.epub` / `hyphen-zh.epub` —— `dc:language` 分别是 en 与 zh-CN，验断词开关
- `rich.epub` —— 带插图的常规书，兼做 blob 图片通道
- `big.epub` —— 稍大一点，验内存与打开速度
- `toc-nav.epub` —— 三层 nav：卷分组 + 章 + 带 #frag 的分节
- `toc-noprops.epub` —— 同样内容，但 manifest 里 nav 那一格没写 `properties="nav"`
- `toc-ncx.epub` —— EPUB2，只有 `toc.ncx`（navPoint 全在 navMap 下面）
- `toc-both.epub` —— nav 与 ncx 都在，验 nav 优先
- `auto-h1.epub` —— 整本一个 xhtml，三节只靠 `<h1>` 分隔，无 nav 无 ncx
- `auto-ptext.epub` —— 同上，但标题是普通段落里的「第一章 / 尾声」
- `auto-num.epub` —— 同上，标题是「1. 2. 3.」这种编号
- `测试txt.txt` —— TXT 分章、前言章、段落模型

## 三个已知的测不出来的地方

1. **断词效果看不见**：无头 chromium 不带 hyphenation 词典，`hyphens:auto` 与 `manual` 的段高完全一致。测试只能验 CSSOM 声明与 `lang` 落位，真实断词要用带词典的 Chrome / Safari 人眼看。
2. **交点判定靠类名**：书架卡片、段落块都靠 `.book`、`.rd-b` 这类类名找，改类名要同步改测试。
3. **不测视觉**：颜色、间距、层级一律不测。那些靠截图人眼，改动后请自己看一遍深浅两套主题。

## 多份 html 的情况

项目根目录里如果还躺着早期中间产物，`common.py` 会优先选约定文件名 `纸页-本地阅读器.html`，否则选体积最大的那份，并在输出里说明测的是哪个。要指定别的：

```bash
ZHIYE_HTML=另一个.html python3 tests/run_all.py
```
