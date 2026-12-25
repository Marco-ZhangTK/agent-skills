import fs from 'node:fs/promises';
import path from 'node:path';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import {
  parseFrontmatter,
  extractHeadings,
  resolveLocalImages,
  listDirectory,
  resolveMarkdownLink,
  getQuickRoots,
  StateStore,
  DOC_EXTENSIONS,
} from './markdown-utils.mjs';
import { VALID_THEMES, VALID_PATTERNS } from './style-presets.mjs';

const PLUGIN_ROOT = path.resolve(import.meta.dirname, '..');
const DEFAULT_HTML_PATH = path.join(PLUGIN_ROOT, 'dist', 'app.html');
const SHOWCASE_PATH = path.join(PLUGIN_ROOT, 'assets', 'style-showcase.md');
const APP_URI = 'ui://markdown-reader/app.html';
const MAX_INLINE_FILE_BYTES = 100 * 1024;
const MAX_READ_FILE_BYTES = 5 * 1024 * 1024;

function parseDataDir(argv) {
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg.startsWith('--data-dir=')) {
      return arg.slice('--data-dir='.length);
    }
    if (arg === '--data-dir' && argv[i + 1]) {
      return argv[i + 1];
    }
  }
  return null;
}

const dataDir = parseDataDir(process.argv.slice(2));
const stateStore = new StateStore(dataDir);
const htmlPath = process.env.MD_READER_HTML || DEFAULT_HTML_PATH;

function countWords(text) {
  const cjk = (text.match(/[\u4e00-\u9fff]/g) || []).length;
  const latin = (text.replace(/[\u4e00-\u9fff]/g, ' ').match(/[A-Za-z0-9_]+/g) || []).length;
  return cjk + latin;
}

function deriveTitle(filePath, attributes, headings) {
  if (typeof attributes?.title === 'string' && attributes.title.trim()) {
    return attributes.title.trim();
  }
  const h1 = headings.find((h) => h.level === 1);
  if (h1?.text) return h1.text;
  return path.basename(filePath, path.extname(filePath));
}

async function loadFileData(filePath, options = {}) {
  const includeImages = options.includeImages ?? true;
  const includeRaw = options.includeRaw ?? false;
  const resolved = path.resolve(filePath);
  const st = await fs.stat(resolved);
  if (st.isDirectory()) {
    const err = new Error('目标是一个目录，请按目录方式打开。');
    err.code = 'IS_DIRECTORY';
    throw err;
  }
  if (!st.isFile()) {
    throw new Error('目标不是普通文件。');
  }
  if (st.size > MAX_READ_FILE_BYTES) {
    throw new Error(`文件过大（${(st.size / 1024 / 1024).toFixed(1)} MB），超过 5 MB 上限。`);
  }

  const raw = await fs.readFile(resolved, 'utf8');
  const { attributes, body } = parseFrontmatter(raw);
  const headings = extractHeadings(body);
  const title = deriveTitle(resolved, attributes, headings);
  const wordCount = countWords(body);
  const localImages = includeImages
    ? await resolveLocalImages(body, resolved, options.imageOptions)
    : {};

  let siblings = [];
  const dirPath = path.dirname(resolved);
  const parent = path.dirname(dirPath);
  try {
    const dirInfo = await listDirectory(dirPath);
    siblings = dirInfo.entries;
  } catch {
    siblings = [];
  }

  const data = {
    path: resolved,
    dirPath,
    parentDir: parent !== dirPath ? parent : null,
    title,
    body,
    attributes,
    headings,
    localImages,
    siblings,
    wordCount,
    size: st.size,
    mtimeMs: st.mtimeMs,
  };
  if (includeRaw) data.rawContent = raw;
  return data;
}

const server = new McpServer({
  name: 'markdown-reader',
  version: '1.0.0',
});

// UI Resource：每次打开动态读取磁盘，便于热更新
server.registerResource(
  'markdown-reader-app',
  APP_URI,
  {
    title: 'Markdown Reader App',
    description: '离线自包含的 Markdown 护眼阅读器 UI',
    mimeType: 'text/html;profile=mcp-app',
    _meta: {
      ui: {
        prefersBorder: false,
      },
    },
  },
  async () => {
    let text;
    try {
      text = await fs.readFile(htmlPath, 'utf8');
    } catch {
      text =
        '<!DOCTYPE html><html lang="zh-CN"><head><meta charset="UTF-8"><title>Markdown Reader</title></head><body style="font-family:system-ui;padding:24px;"><h2>尚未构建前端界面</h2><p>请在插件目录执行 <code>npm run build</code> 后重新打开。</p></body></html>';
    }
    return {
      contents: [
        {
          uri: APP_URI,
          mimeType: 'text/html;profile=mcp-app',
          text,
        },
      ],
    };
  }
);

// 模型可见 + Entrypoint 工具
server.registerTool(
  'open_markdown',
  {
    title: 'Markdown Reader',
    description:
      '在 Antigravity 侧边栏或全局视图中用护眼排版打开本地 Markdown 文档或目录（隐藏原始语法符号，支持目录、公式、代码高亮与双链跳转）。不传参数时打开首页。',
    inputSchema: {
      path: z.string().optional().describe('本地 .md 文件或目录的绝对路径；留空打开首页'),
      heading: z.string().optional().describe('可选，打开后自动滚动到指定标题'),
      style: z
        .enum(VALID_THEMES)
        .optional()
        .describe('可选，直接切换阅读器主题风格（如 industrial / manga / cyberpunk / chinese / western / scifi）'),
      pattern: z
        .enum(VALID_PATTERNS)
        .optional()
        .describe('可选，切换隐形底纹（style 随风格 / none 关闭 / blueprint / halftone / circuit / ink / editorial / hexgrid）'),
    },
    _meta: {
      ui: {
        resourceUri: APP_URI,
      },
      'com.google.antigravity/ui': {
        entrypoints: [
          { type: 'aux_pane', title: 'Markdown Reader', hideFloatingComposer: true },
          { type: 'global', title: 'Markdown Reader' },
        ],
      },
    },
  },
  async ({ path: targetPath, heading, style, pattern }) => {
    let state = await stateStore.load();
    if (style || pattern) {
      const partial = {};
      if (style) partial.theme = style;
      if (pattern) partial.pattern = pattern;
      state = await stateStore.savePreferences(partial);
    }
    const quickRoots = await getQuickRoots();

    if (!targetPath || !targetPath.trim()) {
      return {
        content: [{ type: 'text', text: '已打开 Markdown Reader 首页。' }],
        structuredContent: {
          mode: 'home',
          recentFiles: state.recentFiles,
          quickRoots,
          showcasePath: SHOWCASE_PATH,
          preferences: state.preferences,
        },
      };
    }

    const cleaned = targetPath.trim().replace(/^["']|["']$/g, '');
    try {
      const st = await fs.stat(cleaned);
      if (st.isDirectory()) {
        const dirInfo = await listDirectory(cleaned);
        return {
          content: [
            {
              type: 'text',
              text: `已在 Markdown Reader 中打开目录：${dirInfo.dirPath}（${dirInfo.entries.length} 项）`,
            },
          ],
          structuredContent: {
            mode: 'directory',
            ...dirInfo,
            recentFiles: state.recentFiles,
            quickRoots,
            showcasePath: SHOWCASE_PATH,
            preferences: state.preferences,
          },
        };
      }

      if (st.size <= MAX_INLINE_FILE_BYTES) {
        const fileData = await loadFileData(cleaned, {
          includeImages: true,
          imageOptions: { maxBytes: 60 * 1024, maxImages: 4 },
        });
        const nextState = await stateStore.recordRecent(fileData.path, fileData.title);
        return {
          content: [
            {
              type: 'text',
              text: `已在 Markdown Reader 中打开：${fileData.title}（${fileData.path}，约 ${fileData.wordCount} 字，${fileData.headings.length} 个标题）`,
            },
          ],
          structuredContent: {
            mode: 'file',
            fileData,
            heading,
            recentFiles: nextState.recentFiles,
            quickRoots,
            showcasePath: SHOWCASE_PATH,
            preferences: nextState.preferences,
          },
        };
      }

      // 大文件不在 trajectory result 中内联，交由前端通过 app_read_file 拉取
      const resolved = path.resolve(cleaned);
      const nextState = await stateStore.recordRecent(resolved, path.basename(resolved));
      return {
        content: [
          {
            type: 'text',
            text: `已在 Markdown Reader 中打开大文件：${resolved}（${(st.size / 1024).toFixed(1)} KB）`,
          },
        ],
        structuredContent: {
          mode: 'file',
          needsFetch: true,
          targetPath: resolved,
          heading,
          recentFiles: nextState.recentFiles,
          quickRoots,
          showcasePath: SHOWCASE_PATH,
          preferences: nextState.preferences,
        },
      };
    } catch (err) {
      return {
        content: [{ type: 'text', text: `无法打开路径 ${cleaned}：${err.message}` }],
        structuredContent: {
          mode: 'error',
          message: `无法打开：${err.message}`,
          recentFiles: state.recentFiles,
          quickRoots,
          showcasePath: SHOWCASE_PATH,
          preferences: state.preferences,
        },
        isError: true,
      };
    }
  }
);

// App-only 工具集
const APP_ONLY = { ui: { visibility: ['app'] } };

server.registerTool(
  'app_read_file',
  {
    title: 'Read Markdown File',
    description: '读取完整 Markdown 文件内容及本地图片 data URI（仅限 UI 调用）',
    inputSchema: {
      path: z.string(),
    },
    _meta: APP_ONLY,
  },
  async ({ path: filePath }) => {
    try {
      const cleaned = filePath.trim().replace(/^["']|["']$/g, '');
      const fileData = await loadFileData(cleaned, { includeImages: true, includeRaw: true });
      const nextState = await stateStore.recordRecent(fileData.path, fileData.title);
      return {
        content: [{ type: 'text', text: fileData.title }],
        structuredContent: {
          ...fileData,
          recentFiles: nextState.recentFiles,
        },
      };
    } catch (err) {
      return {
        content: [{ type: 'text', text: err.message }],
        structuredContent: {
          error: err.message,
          code: err.code || 'READ_ERROR',
        },
        isError: true,
      };
    }
  }
);

server.registerTool(
  'app_save_file',
  {
    title: 'Save Markdown File',
    description: '原子保存本地 Markdown 文档，含扩展名白名单与并发冲突保护（仅限 UI 调用）',
    inputSchema: {
      path: z.string(),
      content: z.string(),
      expectedMtimeMs: z.number().optional(),
      force: z.boolean().optional(),
    },
    _meta: APP_ONLY,
  },
  async ({ path: filePath, content, expectedMtimeMs, force }) => {
    let tmpPath = '';
    try {
      const cleaned = filePath.trim().replace(/^["']|["']$/g, '');
      const resolved = path.resolve(cleaned);
      const ext = path.extname(resolved).toLowerCase();
      if (!DOC_EXTENSIONS.has(ext)) {
        return {
          content: [{ type: 'text', text: `不允许保存该文件类型：${ext || '(无扩展名)'}` }],
          structuredContent: {
            code: 'INVALID_EXT',
            error: `仅允许保存 ${[...DOC_EXTENSIONS].join(' / ')} 文档文件。`,
          },
          isError: true,
        };
      }
      if (Buffer.byteLength(content, 'utf8') > MAX_READ_FILE_BYTES) {
        return {
          content: [{ type: 'text', text: '内容超过 5 MB 上限。' }],
          structuredContent: {
            code: 'TOO_LARGE',
            error: '内容超过 5 MB 上限，无法保存。',
          },
          isError: true,
        };
      }

      const st = await fs.stat(resolved);
      if (!st.isFile()) {
        return {
          content: [{ type: 'text', text: '目标不是已存在的普通文件。' }],
          structuredContent: {
            code: 'NOT_FILE',
            error: '仅允许编辑保存已存在的普通文档文件。',
          },
          isError: true,
        };
      }

      if (!force && typeof expectedMtimeMs === 'number' && Math.abs(st.mtimeMs - expectedMtimeMs) > 1000) {
        return {
          content: [{ type: 'text', text: '文件已在外部被修改。' }],
          structuredContent: {
            code: 'CONFLICT',
            error: '文件已在外部被修改，请先刷新或选择强制覆盖保存。',
            currentMtimeMs: st.mtimeMs,
          },
          isError: true,
        };
      }

      tmpPath = `${resolved}.${process.pid}.${Date.now()}.tmp`;
      await fs.writeFile(tmpPath, content, 'utf8');
      await fs.rename(tmpPath, resolved);
      tmpPath = '';

      const fileData = await loadFileData(resolved, { includeImages: true, includeRaw: true });
      const nextState = await stateStore.recordRecent(fileData.path, fileData.title);
      return {
        content: [{ type: 'text', text: `已保存：${fileData.path}` }],
        structuredContent: {
          ...fileData,
          recentFiles: nextState.recentFiles,
          saved: true,
        },
      };
    } catch (err) {
      if (tmpPath) {
        await fs.rm(tmpPath, { force: true }).catch(() => {});
      }
      return {
        content: [{ type: 'text', text: `保存失败：${err.message}` }],
        structuredContent: {
          error: err.message,
          code: err.code || 'SAVE_ERROR',
        },
        isError: true,
      };
    }
  }
);

server.registerTool(
  'app_list_dir',
  {
    title: 'List Directory',
    description: '列出本地目录中的子目录与 Markdown 文档（仅限 UI 调用）',
    inputSchema: {
      path: z.string(),
    },
    _meta: APP_ONLY,
  },
  async ({ path: dirPath }) => {
    try {
      const info = await listDirectory(dirPath.trim().replace(/^["']|["']$/g, ''));
      return {
        content: [{ type: 'text', text: info.dirPath }],
        structuredContent: info,
      };
    } catch (err) {
      return {
        content: [{ type: 'text', text: err.message }],
        structuredContent: { error: err.message },
        isError: true,
      };
    }
  }
);

server.registerTool(
  'app_resolve_link',
  {
    title: 'Resolve Markdown Link',
    description: '解析相对 Markdown 链接与 Obsidian wikilink（仅限 UI 调用）',
    inputSchema: {
      fromFile: z.string().optional(),
      target: z.string(),
    },
    _meta: APP_ONLY,
  },
  async ({ fromFile, target }) => {
    try {
      const resolved = await resolveMarkdownLink(fromFile || '', target);
      return {
        content: [{ type: 'text', text: resolved?.path || '' }],
        structuredContent: resolved || { path: null },
      };
    } catch (err) {
      return {
        content: [{ type: 'text', text: err.message }],
        structuredContent: { path: null, error: err.message },
        isError: true,
      };
    }
  }
);

server.registerTool(
  'app_save_preferences',
  {
    title: 'Save Reader Preferences',
    description: '保存阅读器主题风格、隐形图、字号、栏宽等偏好（仅限 UI 调用）',
    inputSchema: {
      theme: z.enum(VALID_THEMES).optional(),
      pattern: z.enum(VALID_PATTERNS).optional(),
      fontSize: z.number().optional(),
      contentWidth: z.enum(['comfort', 'wide']).optional(),
      showToc: z.boolean().optional(),
      showSidebar: z.boolean().optional(),
    },
    _meta: APP_ONLY,
  },
  async (partial) => {
    const nextState = await stateStore.savePreferences(partial);
    return {
      content: [{ type: 'text', text: 'ok' }],
      structuredContent: { preferences: nextState.preferences },
    };
  }
);

server.registerTool(
  'app_get_home',
  {
    title: 'Get Reader Home Data',
    description: '获取首页快捷目录、最近阅读与偏好（仅限 UI 调用）',
    inputSchema: {},
    _meta: APP_ONLY,
  },
  async () => {
    const [state, quickRoots] = await Promise.all([stateStore.load(), getQuickRoots()]);
    return {
      content: [{ type: 'text', text: 'ok' }],
      structuredContent: {
        mode: 'home',
        recentFiles: state.recentFiles,
        quickRoots,
        showcasePath: SHOWCASE_PATH,
        preferences: state.preferences,
      },
    };
  }
);

async function main() {
  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error('[markdown-reader] MCP server ready on stdio');
}

main().catch((err) => {
  console.error('[markdown-reader] fatal error:', err);
  process.exit(1);
});
