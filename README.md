# Agent Skills & Antigravity Plugins

开源 Agent Skills 与 Google Antigravity 插件集合，遵循标准 `skills/<name>/SKILL.md` 生态发现规范。

## 收录清单

| 名称 | 类型 | 分支 | 简介 |
| --- | --- | --- | --- |
| [`markdown-reader`](./plugins/markdown-reader) / [`md-reader`](./skills/md-reader/SKILL.md) | Antigravity 插件（MCP App） + Agent Skill + 独立浏览器脚本 | `markdown-reader` | 本地 Markdown 护眼阅读与编辑工具：10 套渲染风格（含工业风 / 热漫风 / 赛博朋克 / 中式古风 / 欧美西式 / 科幻星际）、6 种离线隐形底纹、全套同风格组件、一键编辑/分屏实时预览/原子保存 |

## 快速安装

### 1. 通过 `skills` 生态仅安装 Skill
```bash
npx skills add https://github.com/Marco-ZhangTK/agent-skills/tree/markdown-reader --skill md-reader
```

### 2. 安装完整 Antigravity 插件（含内置 MCP App 阅读/编辑器与浏览器脚本）

Windows (PowerShell)：
```powershell
git clone -b markdown-reader https://github.com/Marco-ZhangTK/agent-skills.git
cd agent-skills/plugins/markdown-reader
./install.ps1
```

macOS / Linux：
```bash
git clone -b markdown-reader https://github.com/Marco-ZhangTK/agent-skills.git
cd agent-skills/plugins/markdown-reader
chmod +x install.sh && ./install.sh
```

## License

MIT © 2026 Marco-ZhangTK
