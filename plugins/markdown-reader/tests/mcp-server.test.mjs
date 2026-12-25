import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';

const PLUGIN_ROOT = path.resolve(import.meta.dirname, '..');
const SERVER_PATH = path.join(PLUGIN_ROOT, 'src', 'server.mjs');

class McpTestClient {
  constructor(proc) {
    this.proc = proc;
    this.nextId = 1;
    this.pending = new Map();
    this.rl = readline.createInterface({ input: proc.stdout });
    this.rl.on('line', (line) => {
      const trimmed = line.trim();
      if (!trimmed) return;
      const msg = JSON.parse(trimmed);
      if (msg.id != null && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(JSON.stringify(msg.error)));
        else resolve(msg.result);
      }
    });
  }

  request(method, params = {}) {
    const id = this.nextId++;
    const payload = JSON.stringify({ jsonrpc: '2.0', id, method, params });
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.proc.stdin.write(`${payload}\n`);
      setTimeout(() => {
        if (this.pending.has(id)) {
          this.pending.delete(id);
          reject(new Error(`Timeout waiting for ${method}`));
        }
      }, 5000).unref();
    });
  }

  notify(method, params = {}) {
    const payload = JSON.stringify({ jsonrpc: '2.0', method, params });
    this.proc.stdin.write(`${payload}\n`);
  }

  async close() {
    this.rl.close();
    this.proc.stdin.end();
    await new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.proc.kill();
        resolve();
      }, 1500);
      timer.unref();
      this.proc.once('exit', () => {
        clearTimeout(timer);
        resolve();
      });
    });
  }
}

describe('markdown-reader MCP Server stdio 集成测试', () => {
  test('完整协议握手、工具/资源元数据与读写调用', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'md-reader-mcp-'));
    const dataDir = path.join(tmpDir, 'data');
    const sampleMd = path.join(tmpDir, 'hello.md');
    const linkedMd = path.join(tmpDir, 'linked.md');
    await fs.writeFile(
      sampleMd,
      `---\ntitle: 示例文档\ntags: [demo]\n---\n\n# 你好世界\n\n查看 [关联文档](./linked.md)。\n\n## 第二节\n\n正文内容。`,
      'utf8'
    );
    await fs.writeFile(linkedMd, '# 关联文档\n\n内容。', 'utf8');

    const stderrChunks = [];
    const proc = spawn(process.execPath, [SERVER_PATH, `--data-dir=${dataDir}`], {
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    proc.stderr.on('data', (chunk) => stderrChunks.push(chunk.toString()));
    const client = new McpTestClient(proc);

    try {
      // 1. 握手
      const init = await client.request('initialize', {
        protocolVersion: '2024-11-05',
        capabilities: {},
        clientInfo: { name: 'test-client', version: '1.0.0' },
      });
      assert.ok(init.capabilities?.resources, '应声明 resources capability');
      assert.ok(init.capabilities?.tools, '应声明 tools capability');
      client.notify('notifications/initialized');

      // 2. 工具列表与 _meta 检查
      const toolsRes = await client.request('tools/list');
      const toolsByName = new Map(toolsRes.tools.map((t) => [t.name, t]));
      const openTool = toolsByName.get('open_markdown');
      assert.ok(openTool, '应注册 open_markdown 工具');
      assert.equal(openTool._meta?.ui?.resourceUri, 'ui://markdown-reader/app.html');
      const entrypoints = openTool._meta?.['com.google.antigravity/ui']?.entrypoints || [];
      const auxEntry = entrypoints.find((e) => e.type === 'aux_pane');
      assert.ok(auxEntry, '应声明 aux_pane entrypoint');
      assert.notEqual(auxEntry.hideFloatingComposer, true, '不应隐藏宿主底部对话输入框');
      assert.ok(entrypoints.some((e) => e.type === 'global'));

      for (const appToolName of [
        'app_read_file',
        'app_save_file',
        'app_list_dir',
        'app_resolve_link',
        'app_save_preferences',
        'app_get_home',
      ]) {
        const t = toolsByName.get(appToolName);
        assert.ok(t, `应注册 ${appToolName}`);
        assert.deepEqual(t._meta?.ui?.visibility, ['app']);
      }

      // 3. UI 资源检查（若 dist/app.html 已构建则进一步验证零外链）
      const resourcesRes = await client.request('resources/list');
      assert.ok(resourcesRes.resources.some((r) => r.uri === 'ui://markdown-reader/app.html'));
      const readRes = await client.request('resources/read', {
        uri: 'ui://markdown-reader/app.html',
      });
      const item = readRes.contents[0];
      assert.equal(item.mimeType, 'text/html;profile=mcp-app');
      assert.ok(item.text.length > 0);
      assert.ok(!/<script[^>]+src=["']https?:/i.test(item.text), '禁止外部 CDN script');
      assert.ok(!/<link[^>]+href=["']https?:/i.test(item.text), '禁止外部 CDN stylesheet');
      assert.ok(item.text.includes('[hidden]{display:none!important}') || item.text.includes('[hidden]'), '必须包含 [hidden] 强制隐藏规则');
      assert.ok(item.text.includes('id="btn-minimize"'), '应包含收起按钮');
      assert.ok(item.text.includes('id="btn-close-doc"'), '应包含关闭文档按钮');

      // 4. 调用 open_markdown({})
      const homeCall = await client.request('tools/call', {
        name: 'open_markdown',
        arguments: {},
      });
      assert.equal(homeCall.structuredContent?.mode, 'home');
      assert.ok(Array.isArray(homeCall.structuredContent?.quickRoots));
      assert.ok(homeCall.structuredContent?.showcasePath?.endsWith('style-showcase.md'));

      // 5. 调用 open_markdown({ path, style, pattern }) 打开文件并切换风格
      const openCall = await client.request('tools/call', {
        name: 'open_markdown',
        arguments: { path: sampleMd, style: 'chinese', pattern: 'ink' },
      });
      assert.equal(openCall.structuredContent?.mode, 'file');
      assert.equal(openCall.structuredContent?.fileData?.title, '示例文档');
      assert.equal(openCall.structuredContent?.preferences?.theme, 'chinese');
      assert.equal(openCall.structuredContent?.preferences?.pattern, 'ink');
      assert.ok(openCall.content[0].text.includes('示例文档') || openCall.content[0].text.includes('hello.md'));

      // 6. 调用 app_read_file（应含 rawContent 与 mtimeMs）
      const readFileCall = await client.request('tools/call', {
        name: 'app_read_file',
        arguments: { path: sampleMd },
      });
      assert.equal(readFileCall.structuredContent?.title, '示例文档');
      assert.equal(readFileCall.structuredContent?.headings?.length, 2);
      assert.ok(readFileCall.structuredContent?.rawContent?.includes('title: 示例文档'));
      const origMtime = readFileCall.structuredContent?.mtimeMs;
      assert.equal(typeof origMtime, 'number');

      // 6b. 调用 app_save_file 正常保存
      const updatedRaw = `---\ntitle: 已更新文档\n---\n\n# 更新后标题\n\n## 新二节\n\n### 新三节\n`;
      const saveOk = await client.request('tools/call', {
        name: 'app_save_file',
        arguments: { path: sampleMd, content: updatedRaw, expectedMtimeMs: origMtime },
      });
      assert.equal(saveOk.structuredContent?.saved, true);
      assert.equal(saveOk.structuredContent?.title, '已更新文档');
      assert.equal(saveOk.structuredContent?.headings?.length, 3);
      assert.equal(await fs.readFile(sampleMd, 'utf8'), updatedRaw);

      // 6c. 并发冲突保护与 force 覆盖
      const staleMtime = saveOk.structuredContent.mtimeMs - 5000;
      const conflictRes = await client.request('tools/call', {
        name: 'app_save_file',
        arguments: { path: sampleMd, content: '# 冲突覆盖', expectedMtimeMs: staleMtime },
      });
      assert.equal(conflictRes.isError, true);
      assert.equal(conflictRes.structuredContent?.code, 'CONFLICT');

      const forceRes = await client.request('tools/call', {
        name: 'app_save_file',
        arguments: { path: sampleMd, content: '# 强制覆盖成功\n', expectedMtimeMs: staleMtime, force: true },
      });
      assert.equal(forceRes.structuredContent?.saved, true);
      assert.equal(await fs.readFile(sampleMd, 'utf8'), '# 强制覆盖成功\n');

      // 6d. 拒绝非法扩展名
      const badExtPath = path.join(tmpDir, 'evil.js');
      await fs.writeFile(badExtPath, 'console.log(1)', 'utf8');
      const badExtRes = await client.request('tools/call', {
        name: 'app_save_file',
        arguments: { path: badExtPath, content: 'x' },
      });
      assert.equal(badExtRes.isError, true);
      assert.equal(badExtRes.structuredContent?.code, 'INVALID_EXT');

      // 7. 调用 app_list_dir
      const listCall = await client.request('tools/call', {
        name: 'app_list_dir',
        arguments: { path: tmpDir },
      });
      assert.ok(listCall.structuredContent?.entries?.some((e) => e.name === 'hello.md'));

      // 8. 调用 app_resolve_link
      const linkCall = await client.request('tools/call', {
        name: 'app_resolve_link',
        arguments: { fromFile: sampleMd, target: './linked.md' },
      });
      assert.equal(path.resolve(linkCall.structuredContent?.path), path.resolve(linkedMd));

      // 9. 调用 app_save_preferences 并确认艺术风格与隐形图持久化
      const prefCall = await client.request('tools/call', {
        name: 'app_save_preferences',
        arguments: { theme: 'scifi', pattern: 'hexgrid', fontSize: 18, contentWidth: 'wide' },
      });
      assert.equal(prefCall.structuredContent?.preferences?.theme, 'scifi');
      assert.equal(prefCall.structuredContent?.preferences?.pattern, 'hexgrid');
      assert.equal(prefCall.structuredContent?.preferences?.fontSize, 18);
      assert.equal(prefCall.structuredContent?.preferences?.contentWidth, 'wide');
    } finally {
      await client.close();
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });
});
