# Markdown Reader (`markdown-reader`)

Antigravity 专属本地 Markdown 护眼阅读与编辑插件，包含 **MCP App 交互式阅读/编辑视图**、**跨平台浏览器秒开脚本** 与配套 **Agent Skill (`md-reader`)**。

## 核心特性

- **去符号沉浸阅读**：隐藏 `#`、`**`、`> ` 等原始语法符号，支持 YAML Frontmatter 折叠栏、GFM 表格、任务清单、GitHub Alerts、KaTeX 公式、`highlight.js` 代码高亮与一键复制、本地图片 `data:` 内联预览、Obsidian `[[wikilink]]` 跳转。
- **一键编辑 / 分屏实时预览 / 原子保存**：
  - 点击 **`✎ 编辑` / `👁 阅读`**（`Ctrl+E`）无缝切换，保留完整 YAML Frontmatter；
  - 编辑态支持 **`分屏` / `纯编辑`** 实时渲染与快捷格式栏（H2、粗体、斜体、代码、代码块、引用、清单、表格）；
  - 点击 **`保存`**（`Ctrl+S`）执行临时文件 + 原子重命名写入，内置未保存提示与外部修改并发冲突检测（无 `window.confirm` 弹窗阻断）。
- **10 套风格 + 6 种可混搭离线隐形底纹**：
  - 基础护眼（4 套）：跟随宿主 / 护眼暖纸 / 柔光暗色 / 纯白简洁
  - 主题艺术风格（6 套，均带专属同风格组件）：工业风 (`industrial`)、热漫风 (`manga`)、赛博朋克 (`cyberpunk`)、中式古风 (`chinese`)、欧美西式 (`western`)、科幻星际 (`scifi`)
  - 隐形图 (`pattern`)：随风格 / 关闭 / `blueprint` / `halftone` / `circuit` / `ink` / `editorial` / `hexgrid`
- **零外部 CDN**：所有 JS、CSS、KaTeX 字体与隐形 SVG 底纹均离线内联。
- **自动打开规则（`rules/AGENTS.md`）**：Agent 生成面向用户的 `.md` 文档后自动在侧边栏拉起护眼阅读器（防打扰、仅打开主文档），禁用插件即可一并关闭。

## 安装方式

### Windows (PowerShell)
```powershell
git clone -b markdown-reader https://github.com/Marco-ZhangTK/agent-skills.git
cd agent-skills/plugins/markdown-reader
./install.ps1
```

### macOS / Linux
```bash
git clone -b markdown-reader https://github.com/Marco-ZhangTK/agent-skills.git
cd agent-skills/plugins/markdown-reader
chmod +x install.sh && ./install.sh
```

## 四种打开方式

1. **对话中触发 Skill**：说“打开风格与组件演示”或“用赛博朋克风阅读 `README.md`”。
2. **右侧边栏 `+` 菜单**：选择 **Markdown Reader**。
3. **左侧边栏全局视图**：点击 **Markdown Reader** 全屏宽幅浏览与编辑。
4. **轻量浏览器秒开 / 导出独立 HTML**：
   ```bash
   node scripts/preview-in-browser.mjs path/to/doc.md --theme=cyberpunk --pattern=style
   ```
   支持 `--theme=...`、`--pattern=...`、`--out=<输出HTML>`、`--no-open`。导出的 HTML 也自带离线风格切换、`✎ 编辑`、`复制源码` 与 `下载 .md`。

## 环境变量

- `MD_READER_ROOTS`：自定义首页快捷目录列表（Windows 用 `;` 分隔，macOS/Linux 用 `:` 分隔）。

## 开发与测试

```bash
npm install
npm run build
npm test
```

## License

MIT © 2026 Marco-ZhangTK
