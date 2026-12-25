---
name: md-reader
description: >-
  使用 Markdown Reader 护眼阅读与编辑插件打开本地 Markdown（.md / .markdown / .mdx / .txt）文档或目录，隐藏 `#`、`**` 等原始语法符号，支持 10 套渲染风格（基础护眼 + 工业风 / 热漫风 / 赛博朋克 / 中式古风 / 欧美西式 / 科幻星际）、6 种可混搭隐形底纹、同风格组件、目录导航、代码高亮、公式，以及一键切换编辑/分屏实时预览/原子保存。用户说“帮我阅读/查看/预览/打开/编辑某个 md 文件”“用赛博朋克风/中式古风/工业风/热漫风/欧美西式/科幻风打开”“导出护眼 HTML”“看文档太累眼”“open/read/preview/edit markdown”时使用。
---

# Markdown Reader Skill

该 Skill 属于开源插件 `markdown-reader`（仓库：`https://github.com/Marco-ZhangTK/agent-skills`），提供**双模式**护眼阅读与**一键编辑/保存**能力。

## 可用风格与隐形图

- **基础护眼（默认关闭隐形图）**：`auto`（跟随宿主）、`sepia`（护眼暖纸）、`soft-dark`（柔光暗色）、`light`（纯白简洁）
- **主题艺术风格（自带专属隐形底纹与全套同风格组件）**：
  - `industrial`（工业风，默认 `blueprint` 工程蓝图底纹）
  - `manga`（热漫风，默认 `halftone` 漫画网点底纹）
  - `cyberpunk`（赛博朋克，默认 `circuit` 赛博电路底纹）
  - `chinese`（中式古风，默认 `ink` 水墨云山底纹）
  - `western`（欧美西式，默认 `editorial` 古典书页底纹）
  - `scifi`（科幻星际，默认 `hexgrid` 星图蜂巢底纹）
- **隐形图参数 (`pattern`)**：`style`（随风格）、`none`（关闭），以及上述 6 种可跨风格混搭的纯离线 inline SVG 底纹。

## 模式 1（默认）：Antigravity 内置侧栏阅读与编辑器（MCP App）

1. **确定目标路径与风格**
   - 用户给出绝对路径或目录路径时直接使用；若用户想体验全部风格与组件，打开插件内的 `assets/style-showcase.md`。
   - 用户只给文件名或关键词时，先在当前工作区或常用文档目录中定位匹配文件。
   - 若用户指定了风格或隐形图（如“用赛博朋克风打开”“用中式古风不带底纹打开”），映射为对应的 `style` 与 `pattern` 参数。

2. **调用渲染工具**
   - 调用 MCP 工具 `open_markdown`（参数：`path`、`heading`、`style`、`pattern` 均可选）。
   - 打开后可在视图内一键操作：
     - **阅读 / 编辑切换**：点击顶栏 **`✎ 编辑` / `👁 阅读`**（快捷键 `Ctrl+E`）
     - **分屏实时预览**：编辑态点击 **`分屏` / `纯编辑`**，边改边按当前风格与隐形图预览
     - **原子保存与冲突保护**：点击 **`保存`**（快捷键 `Ctrl+S`），含未保存切换提示与外部修改冲突检测

## 模式 2（轻量秒开 / 导出独立 HTML / MCP 未就绪兜底）

当用户明确要求**“在浏览器里打开”**、**“导出 HTML”**，或当前环境未加载 `open_markdown` 工具时，运行插件自带的跨平台脚本（相对于本 `SKILL.md` 目录的 `../../scripts/preview-in-browser.mjs`，或已安装插件根目录下的 `scripts/preview-in-browser.mjs`）：

```bash
node "<插件根目录>/scripts/preview-in-browser.mjs" "<md文件路径>" --theme=<风格ID> --pattern=<隐形图ID>
```

常用参数：
- `--theme=sepia|soft-dark|light|industrial|manga|cyberpunk|chinese|western|scifi`
- `--pattern=style|none|blueprint|halftone|circuit|ink|editorial|hexgrid`
- `--out=<输出HTML路径>`（不指定则输出到系统临时目录）
- `--no-open`（仅生成文件，不自动弹出浏览器）

生成的 HTML 内置全部风格/隐形图切换、字号调节，以及**离线编辑 / 复制源码 / 下载 `.md`** 功能，零外部 CDN。

## 回复要求

- 打开后仅用 1–2 句话告知用户已打开哪份文档/目录及当前风格（含可点击的文件链接）。
- **除非用户明确要求总结或解释内容，否则不要把大段原始 Markdown 源码贴到对话中**。
- 若需启用/刷新插件内置阅读器，指引用户打开 [Markdown Reader](customization://markdown-reader)。
