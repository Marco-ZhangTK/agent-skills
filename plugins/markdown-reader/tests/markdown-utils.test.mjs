import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  parseFrontmatter,
  extractHeadings,
  resolveLocalImages,
  listDirectory,
  resolveMarkdownLink,
  getQuickRoots,
  StateStore,
} from '../src/markdown-utils.mjs';

async function makeTempDir(prefix = 'md-reader-test-') {
  return fs.mkdtemp(path.join(os.tmpdir(), prefix));
}

describe('parseFrontmatter', () => {
  test('解析标准 YAML frontmatter 键值与列表', () => {
    const raw = `---
title: 测试文档
status: active
tags:
  - markdown
  - reader
aliases: [别名A, "别名B"]
---
# 正文标题
内容`;
    const res = parseFrontmatter(raw);
    assert.equal(res.attributes.title, '测试文档');
    assert.equal(res.attributes.status, 'active');
    assert.deepEqual(res.attributes.tags, ['markdown', 'reader']);
    assert.deepEqual(res.attributes.aliases, ['别名A', '别名B']);
    assert.equal(res.body.trim(), '# 正文标题\n内容');
    assert.ok(res.rawFrontmatter.includes('title: 测试文档'));
  });

  test('无 frontmatter 时原样返回正文', () => {
    const raw = '# 普通标题\n\n---\n分隔线';
    const res = parseFrontmatter(raw);
    assert.deepEqual(res.attributes, {});
    assert.equal(res.rawFrontmatter, '');
    assert.equal(res.body, raw);
  });

  test('支持 CRLF 换行', () => {
    const raw = '---\r\ntitle: CRLF\r\n---\r\n# Hello';
    const res = parseFrontmatter(raw);
    assert.equal(res.attributes.title, 'CRLF');
    assert.equal(res.body, '# Hello');
  });
});

describe('extractHeadings', () => {
  test('提取标题并跳过代码块内 # 注释', () => {
    const md = `# 一级标题
## 二级 标题
\`\`\`bash
# 这不是标题
echo hi
\`\`\`
### 三级标题
~~~md
# 也不是标题
~~~
## 二级 标题`;
    const headings = extractHeadings(md);
    assert.equal(headings.length, 4);
    assert.equal(headings[0].level, 1);
    assert.equal(headings[0].text, '一级标题');
    assert.equal(headings[1].level, 2);
    assert.equal(headings[2].level, 3);
    // 重复标题应生成唯一 slug
    assert.notEqual(headings[1].slug, headings[3].slug);
  });
});

describe('resolveLocalImages', () => {
  test('将本地相对图片转为 data URI 并忽略外链和非法扩展名', async () => {
    const dir = await makeTempDir();
    try {
      const mdPath = path.join(dir, 'doc.md');
      const pngBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
      await fs.writeFile(path.join(dir, 'pic.png'), pngBytes);
      await fs.writeFile(path.join(dir, 'secret.txt'), 'not an image');
      const md = `
![ok](./pic.png)
![web](https://example.com/a.png)
![data](data:image/png;base64,AAAA)
![bad](./secret.txt)
<img src="pic.png" alt="html">
`;
      const map = await resolveLocalImages(md, mdPath);
      assert.ok(map['./pic.png']?.startsWith('data:image/png;base64,'));
      assert.ok(map['pic.png']?.startsWith('data:image/png;base64,'));
      assert.equal(map['https://example.com/a.png'], undefined);
      assert.equal(map['./secret.txt'], undefined);
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });
});

describe('listDirectory', () => {
  test('过滤忽略目录，目录优先且仅列出文档文件', async () => {
    const dir = await makeTempDir();
    try {
      await fs.mkdir(path.join(dir, 'node_modules'));
      await fs.mkdir(path.join(dir, '.git'));
      await fs.mkdir(path.join(dir, 'docs'));
      await fs.writeFile(path.join(dir, 'b.md'), '# b');
      await fs.writeFile(path.join(dir, 'a.txt'), 'a');
      await fs.writeFile(path.join(dir, 'ignore.exe'), 'bin');

      const res = await listDirectory(dir);
      const names = res.entries.map((e) => e.name);
      assert.deepEqual(names, ['docs', 'a.txt', 'b.md']);
      assert.equal(res.entries[0].type, 'dir');
      assert.equal(res.entries[1].type, 'file');
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });
});

describe('resolveMarkdownLink', () => {
  test('支持相对路径与 Obsidian wikilink（含锚点与别名）', async () => {
    const dir = await makeTempDir();
    try {
      await fs.mkdir(path.join(dir, '00-Index'), { recursive: true });
      await fs.mkdir(path.join(dir, 'notes'), { recursive: true });
      const fromFile = path.join(dir, '00-Index', 'Home.md');
      const targetFile = path.join(dir, 'notes', 'Guide.md');
      await fs.writeFile(fromFile, '# Home');
      await fs.writeFile(targetFile, '# Guide\n## Install');

      const rel = await resolveMarkdownLink(fromFile, '../notes/Guide.md#install');
      assert.equal(path.resolve(rel.path), path.resolve(targetFile));
      assert.equal(rel.heading, 'install');

      const wiki = await resolveMarkdownLink(fromFile, '[[Guide#Install|安装说明]]');
      assert.equal(path.resolve(wiki.path), path.resolve(targetFile));
      assert.equal(wiki.heading, 'Install');
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });
});

describe('getQuickRoots', () => {
  test('仅返回真实存在的快捷目录', async () => {
    const roots = await getQuickRoots();
    assert.ok(Array.isArray(roots));
    for (const r of roots) {
      const st = await fs.stat(r.path);
      assert.ok(st.isDirectory());
    }
  });
});

describe('StateStore', () => {
  test('原子持久化最近阅读列表与偏好设置，并限制条数上限', async () => {
    const dir = await makeTempDir();
    try {
      const store = new StateStore(dir);
      for (let i = 0; i < 25; i++) {
        await store.recordRecent(`C:\\docs\\file-${i}.md`, `文档 ${i}`);
      }
      await store.savePreferences({ theme: 'cyberpunk', pattern: 'circuit', fontSize: 18 });

      const reloaded = new StateStore(dir);
      const state = await reloaded.load();
      assert.equal(state.recentFiles.length, 20);
      assert.equal(state.recentFiles[0].title, '文档 24');
      assert.equal(state.preferences.theme, 'cyberpunk');
      assert.equal(state.preferences.pattern, 'circuit');
      assert.equal(state.preferences.fontSize, 18);
      assert.equal(state.preferences.contentWidth, 'comfort');

      // 非法风格/底纹值应被忽略
      await store.savePreferences({ theme: 'invalid-style', pattern: 'invalid-pattern' });
      const afterInvalid = await store.load();
      assert.equal(afterInvalid.preferences.theme, 'cyberpunk');
      assert.equal(afterInvalid.preferences.pattern, 'circuit');
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });
});
