# 今日词汇 · dsh-go 原生版

`dsh-vocab-study` 的 dsh-go 原生适配版本。把原插件（Cordis / Harness Web UI 版）的核心学习算法搬到手机原生界面：输入框上方的状态条 + 两个原生面板，进度存在本机。

## 界面

- **状态条**：输入框上方显示「今日词汇 · 0/20」。
- **今日面板**：词卡 + 三档评分（认识 / 模糊 / 忘记了）。点完评分，释义、英文例句、中文翻译直接显示在单词下方；背面变成「下一词 / 记错了」。
- **进度面板**：等级、连续天数、近 30 天热力、顽固词。

版式参考「不背单词」：大字单词 + `/音标/`，释义按词性分行，底部三档一行排开。

## 安装

```sh
dsh plugin --profile web add /path/to/dsh-vocab-study
```

或从 dsh-go App 的插件页导入本仓库。安装后在「引擎」页重启一次引擎（改过 `lib/` 必须重启才生效）。

## 数据

- 词库：内置 CET-4 共 4,491 词。六级 / 考研 / 托福 / GRE / 雅思词表没有内置，切换时如实提示「本机未内置」。
- 进度：`~/.dsh/dsh-go/data/local-vocab-study/state.json`（`$DSH_HOME` 默认 `~/.dsh`），先写临时文件再 rename，避免写坏。
- 学习算法：SM-2 变体，含新词上限、间隔重复、辨词重测、遗忘曲线；核心逻辑在 `lib/vocab/`，从原插件原样复用。

## 与原插件的关系

原版 `dsh-vocab-study` 用 `window.__ModuleLoader__` + React 注册 `conversation.input.right` 和 `sidebar.right.pane.tab` 两个插槽，只在 Harness Web UI 里绘制，Flutter 原生 App 看不到。本仓库改用 dsh-go 原生面板体系（`dshGo.contributes`），因此能在手机上原生显示。核心算法与词库同源，界面层重写。

## 许可

MIT。核心学习算法与词库数据来自 [wutong2005/dsh-vocab-study](https://gitee.com/wutong2005/dsh-vocab-study)。
