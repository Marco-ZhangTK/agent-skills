import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { renderStandaloneHtml } from '../scripts/preview-in-browser.mjs';

const execFileAsync = promisify(execFile);
const SCRIPT_PATH = path.resolve(import.meta.dirname, '..', 'scripts', 'preview-in-browser.mjs');

describe('preview-in-browser 独立护眼 HTML 渲染', () => {
  test('渲染 frontmatter、目录 TOC、代码高亮、公式、本地图片并转义恶意 script', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'md-reader-preview-test-'));
    try {
      const mdPath = path.join(tmpDir, 'demo.md');
      const pngBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
      await fs.writeFile(path.join(tmpDir, 'cover.png'), pngBytes);

      const content = `---
title: 护眼阅读测试
tags: [阅读器, 离线]
---

# 主标题

正文包含公式 $E=mc^2$ 与块级公式：

$$
a^2 + b^2 = c^2
$$

> [!TIP]
> 这是一个提示框。

## 代码示例

\`\`\`js
console.log("hello");
\`\`\`

![封面](./cover.png)

<script>alert("xss")</script>

[危险链接](javascript:alert(1))
`;
      await fs.writeFile(mdPath, content, 'utf8');

      const html = await renderStandaloneHtml(mdPath, { theme: 'sepia' });
      assert.ok(html.includes('护眼阅读测试'), '应包含文档标题');
      assert.ok(html.includes('data-theme="sepia"'), '应应用指定主题');
      assert.ok(html.includes('href="#主标题"'), '应包含 TOC 链接');
      assert.ok(html.includes('href="#代码示例"'), '应包含二级标题 TOC');
      assert.ok(html.includes('hljs'), '应包含代码高亮 class');
      assert.ok(html.includes('<math'), '应包含 KaTeX MathML 公式');
      assert.ok(html.includes('data:image/png;base64,'), '应内联本地图片 data URI');
      assert.ok(!html.includes('<script>alert("xss")</script>'), '必须转义恶意 script 标签');
      assert.ok(!html.includes('href="javascript:'), '必须拦截 javascript: 链接');
      assert.ok(!/<script[^>]+src=["']https?:/i.test(html), '禁止外部 CDN script');
      assert.ok(!/<link[^>]+href=["']https?:/i.test(html), '禁止外部 CDN stylesheet');
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });

  test('CLI 支持 --no-open、--theme、--pattern 与 --out 参数并包含全部风格样式', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'md-reader-cli-test-'));
    try {
      const mdPath = path.join(tmpDir, 'note.md');
      const outPath = path.join(tmpDir, 'out.html');
      await fs.writeFile(mdPath, '# CLI 标题\n\n你好世界。', 'utf8');

      const { stdout } = await execFileAsync(process.execPath, [
        SCRIPT_PATH,
        mdPath,
        '--theme=cyberpunk',
        '--pattern=style',
        `--out=${outPath}`,
        '--no-open',
      ]);
      assert.ok(stdout.includes(outPath), 'stdout 应打印输出 HTML 路径');
      const written = await fs.readFile(outPath, 'utf8');
      assert.ok(written.includes('data-theme="cyberpunk"'));
      assert.ok(written.includes('data-pattern="circuit"'));
      assert.ok(written.includes('CLI 标题'));
      assert.ok(written.includes('id="mr-editor-area"'), '应包含离线编辑区');
      assert.ok(written.includes('id="mr-raw-source"'), '应嵌入原始 Markdown 源码');
      assert.ok(written.includes('id="btn-download-md"'), '应包含下载 .md 按钮');
      for (const s of ['industrial', 'manga', 'cyberpunk', 'chinese', 'western', 'scifi']) {
        assert.ok(written.includes(`value="${s}"`), `下拉框应包含风格 ${s}`);
      }
      assert.ok(!/<script[^>]+src=["']https?:/i.test(written), '禁止外部 CDN script');
      assert.ok(!/<link[^>]+href=["']https?:/i.test(written), '禁止外部 CDN stylesheet');
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });

  test('风格演示文档渲染无报错且 inline SVG 不含未编码 # 字符', async () => {
    const showcase = path.resolve(import.meta.dirname, '..', 'assets', 'style-showcase.md');
    const html = await renderStandaloneHtml(showcase, { theme: 'industrial', pattern: 'style' });
    assert.ok(html.includes('data-theme="industrial"'));
    assert.ok(html.includes('data-pattern="blueprint"'));
    assert.ok(html.includes('mr-callout-tip'));
    const svgUrls = [...html.matchAll(/data:image\/svg\+xml,([^"')]+)/g)].map((m) => m[1]);
    assert.ok(svgUrls.length >= 6, '应内联至少 6 种隐形底纹/装饰 SVG');
    for (const u of svgUrls) {
      assert.ok(!u.includes('#'), `data:image/svg+xml 中不得含未编码 #：${u.slice(0, 60)}`);
    }
  });
});
