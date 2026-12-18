# 参与纸页

先读 [README](README.md) 的「开发」一节。核心约束只有几条，都是为了让「双击打开、断网可用」这个交付形态不退化。

## 只改 `src/`，不改成品

`纸页-本地阅读器.html` 是 `npm run build` 的产物，入库只是为了方便下载。改它会在下一次构建时被覆盖。

```
src/index.html        骨架
src/css/NN-*.css      样式分节
src/js/app/NN-*.js    主程序分节（顺序拼接后是同一个 IIFE）
src/js/boot.js        启动看门狗
```

`build/split-once.mjs` 只用于「从旧单文件导入」，平时不要跑——它会用成品覆盖 `src/`。

## 提交前

```bash
npm run build      # 产物必须与源同步
npm run check      # 语法 + 版本号 + 同步性
npm test           # 十条回归，全绿才能提
```

第一次跑测试要装依赖：

```bash
pip install playwright && playwright install chromium
```

`npm run check` 报「产物与 src/ 不同步」时，跑一次 `npm run build` 并把产物一起提交。

## 代码约定

- **零运行时依赖**：成品里不能出现 `import` / CDN / 字体或图标外链。开发依赖只有 esbuild。
- **不发网络请求**：新增任何 `fetch` / `XMLHttpRequest` / 外链资源都要先说明理由，CI 会统计外链数量。
- **原生 JS**：不用框架，不用构建期语法糖之外的转译。`||=`、`?.` 可用（运行时下限 Chrome 111 / Safari 16.2 / Firefox 113）。
- **图标**：只能加进内联 SVG sprite，不引入图标字体、不用 emoji 当图标。
- **视觉一致性**：新元素的灰度、圆角、间距要复用现有 CSS 变量（`--c*`、`--rd-*`、`--duration-*`），不要写裸值。文字类标注（格式、字数、页脚）统一走 `book-meta` 那一层的色阶；如果它需要「能被看见」，先在浅色和深色两个主题下量一遍对比度，别只在一套主题里看。
- **降级要说话**：浏览器能力不足时不要静默跳过，用 Toast 或设置里的「浏览器能力」行写出来。

## 测试

- `tests/fixtures/` 里的素材是回归的依据，加解析分支时请同时加一个能证明它必要的 fixture（正例 + 反例）。
- 断言写到「结果」而不是「实现」：例如验目录树，验渲染出来的条目数与文字，别验内部函数名。
- 无头环境有坑：`rAF` 几乎不触发、`opacity` 过渡可能拖到几百毫秒、暂停中的 CSSTransition 会钉住属性值（测完用 `cancel()`，别用 `finish()`）。

## 版本号

规则见 README。改版本时六处同步，缺一处 `?selftest` 或 `npm run check` 会红。

## 提交信息

一句话说清「改了什么、为什么」，中文即可。涉及用户可见变化的，同步写进 `纸页-更新日志.md` 的逐版记录（那个文件是开发史，按时间升序追加在末尾）。

## 许可证

提交即表示同意以 AGPL-3.0-only 分发你的改动。上游是 [bizihucom/zihu](https://github.com/bizihucom/zihu)，改动请保留文件头的原作者声明。
