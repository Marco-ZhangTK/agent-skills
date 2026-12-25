import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { VALID_THEMES, VALID_PATTERNS } from './style-presets.mjs';

const IGNORED_DIRS = new Set([
  '.git',
  'node_modules',
  'dist',
  'build',
  'bin',
  'obj',
  '.agent',
  '.agents',
  '.agentMemory',
  'tmp',
]);

export const DOC_EXTENSIONS = new Set(['.md', '.markdown', '.mdx', '.txt']);

const IMAGE_MIME = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
};

const DEFAULT_PREFERENCES = {
  theme: 'auto',
  pattern: 'style',
  fontSize: 16,
  contentWidth: 'comfort',
  showToc: true,
  showSidebar: true,
};

const MAX_RECENT_FILES = 20;
const MAX_IMAGE_BYTES = 2 * 1024 * 1024;
const MAX_IMAGES = 20;
const MAX_VAULT_SCAN = 500;

function stripQuotes(value) {
  const trimmed = value.trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

/**
 * 解析文档开头的轻量 YAML frontmatter（支持标量键值与单行/多行数组）。
 */
export function parseFrontmatter(raw) {
  const text = String(raw ?? '');
  const match = text.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/);
  if (!match) {
    return { attributes: {}, body: text, rawFrontmatter: '' };
  }

  const rawFrontmatter = match[1];
  const body = text.slice(match[0].length);
  const attributes = {};
  const lines = rawFrontmatter.split(/\r?\n/);
  let currentListKey = null;

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;

    if (currentListKey && /^\s*-\s+/.test(line)) {
      const item = stripQuotes(line.replace(/^\s*-\s+/, ''));
      attributes[currentListKey].push(item);
      continue;
    }

    const kv = line.match(/^([A-Za-z0-9_.-]+)\s*:\s*(.*)$/);
    if (!kv) {
      currentListKey = null;
      continue;
    }

    const key = kv[1];
    const value = kv[2].trim();

    if (!value) {
      attributes[key] = [];
      currentListKey = key;
    } else if (value.startsWith('[') && value.endsWith(']')) {
      const inner = value.slice(1, -1).trim();
      attributes[key] = inner
        ? inner.split(',').map((part) => stripQuotes(part)).filter(Boolean)
        : [];
      currentListKey = null;
    } else {
      attributes[key] = stripQuotes(value);
      currentListKey = null;
    }
  }

  return { attributes, body, rawFrontmatter };
}

/**
 * 生成与前端一致的标题锚点 slug。
 */
export function slugifyHeading(text) {
  return (
    String(text ?? '')
      .trim()
      .toLowerCase()
      .replace(/[`*_~[\]()]/g, '')
      .replace(/[^\p{L}\p{N}\s-]/gu, '')
      .replace(/\s+/g, '-')
      .replace(/-+/g, '-')
      .replace(/^-|-$/g, '') || 'section'
  );
}

/**
 * 提取 Markdown 标题（自动跳过 fenced code block 内部的 `#` 行）。
 */
export function extractHeadings(markdown) {
  const lines = String(markdown ?? '').split(/\r?\n/);
  const headings = [];
  const slugCounts = new Map();
  let fenceMarker = null;

  for (const line of lines) {
    const fence = line.match(/^\s*(`{3,}|~{3,})/);
    if (fence) {
      const ch = fence[1][0];
      if (!fenceMarker) {
        fenceMarker = { ch, len: fence[1].length };
      } else if (fenceMarker.ch === ch && fence[1].length >= fenceMarker.len) {
        fenceMarker = null;
      }
      continue;
    }
    if (fenceMarker) continue;

    const match = line.match(/^(#{1,6})\s+(.+?)\s*#*$/);
    if (!match) continue;

    const level = match[1].length;
    const text = match[2].trim();
    const base = slugifyHeading(text);
    const count = slugCounts.get(base) ?? 0;
    slugCounts.set(base, count + 1);
    const slug = count === 0 ? base : `${base}-${count}`;

    headings.push({ level, text, slug });
  }

  return headings;
}

function isRemoteOrDataUri(src) {
  return /^(?:https?:|data:|blob:|mailto:|#)/i.test(src.trim());
}

/**
 * 扫描 Markdown 与 HTML `<img>` 中的本地图片引用，转为 data URI 映射表。
 */
export async function resolveLocalImages(markdown, filePath, options = {}) {
  const maxBytes = options.maxBytes ?? MAX_IMAGE_BYTES;
  const maxImages = options.maxImages ?? MAX_IMAGES;
  const baseDir = path.dirname(filePath);
  const sources = new Set();
  const text = String(markdown ?? '');

  // Markdown 图片 syntax: ![alt](src "title") 或 ![alt](<src with spaces>)
  const mdImgRegex = /!\[[^\]]*\]\(\s*(?:<([^>]+)>|([^\s)]+))(?:\s+["'][^"']*["'])?\s*\)/g;
  let m;
  while ((m = mdImgRegex.exec(text)) !== null) {
    const src = (m[1] || m[2] || '').trim();
    if (src && !isRemoteOrDataUri(src)) sources.add(src);
  }

  // HTML <img src="...">
  const htmlImgRegex = /<img\b[^>]*\bsrc\s*=\s*["']([^"']+)["'][^>]*>/gi;
  while ((m = htmlImgRegex.exec(text)) !== null) {
    const src = (m[1] || '').trim();
    if (src && !isRemoteOrDataUri(src)) sources.add(src);
  }

  const result = {};
  let loaded = 0;

  for (const src of sources) {
    if (loaded >= maxImages) break;
    const cleanSrc = src.split('#')[0].split('?')[0];
    let decodedSrc = cleanSrc;
    try {
      decodedSrc = decodeURIComponent(cleanSrc);
    } catch {
      // 保留原始路径
    }
    const ext = path.extname(decodedSrc).toLowerCase();
    const mime = IMAGE_MIME[ext];
    if (!mime) continue;

    const absPath = path.isAbsolute(decodedSrc)
      ? decodedSrc
      : path.resolve(baseDir, decodedSrc);
    try {
      const st = await fs.stat(absPath);
      if (!st.isFile() || st.size > maxBytes) continue;
      const buf = await fs.readFile(absPath);
      result[src] = `data:${mime};base64,${buf.toString('base64')}`;
      loaded += 1;
    } catch {
      // 图片不存在或无权限时静默跳过
    }
  }

  return result;
}

/**
 * 列出目录中的子目录与受支持的文档文件，目录优先且按名称排序。
 */
export async function listDirectory(dirPath) {
  const resolved = path.resolve(dirPath);
  const dirents = await fs.readdir(resolved, { withFileTypes: true });
  const entries = [];

  for (const d of dirents) {
    if (d.isDirectory()) {
      if (IGNORED_DIRS.has(d.name)) continue;
      entries.push({
        name: d.name,
        path: path.join(resolved, d.name),
        type: 'dir',
      });
    } else if (d.isFile()) {
      const ext = path.extname(d.name).toLowerCase();
      if (!DOC_EXTENSIONS.has(ext)) continue;
      const fullPath = path.join(resolved, d.name);
      let size = 0;
      let mtimeMs = 0;
      try {
        const st = await fs.stat(fullPath);
        size = st.size;
        mtimeMs = st.mtimeMs;
      } catch {
        continue;
      }
      entries.push({
        name: d.name,
        path: fullPath,
        type: 'file',
        ext,
        size,
        mtimeMs,
      });
    }
  }

  entries.sort((a, b) => {
    if (a.type !== b.type) return a.type === 'dir' ? -1 : 1;
    return a.name.localeCompare(b.name, 'zh-CN', { numeric: true, sensitivity: 'base' });
  });

  const parent = path.dirname(resolved);
  return {
    dirPath: resolved,
    parentDir: parent !== resolved ? parent : null,
    entries,
  };
}

async function existsAsFile(p) {
  try {
    const st = await fs.stat(p);
    return st.isFile();
  } catch {
    return false;
  }
}

async function existsAsDir(p) {
  try {
    const st = await fs.stat(p);
    return st.isDirectory();
  } catch {
    return false;
  }
}

async function findVaultRoot(startDir) {
  let current = path.resolve(startDir);
  for (let i = 0; i < 6; i++) {
    if (
      (await existsAsDir(path.join(current, '00-Index'))) ||
      (await existsAsDir(path.join(current, '.obsidian')))
    ) {
      return current;
    }
    const parent = path.dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return path.resolve(startDir);
}

async function findMarkdownByName(rootDir, targetBase, maxFiles = MAX_VAULT_SCAN) {
  const lower = targetBase.toLowerCase();
  const candidates = [lower.endsWith('.md') ? lower : `${lower}.md`, lower];
  const stack = [rootDir];
  let visited = 0;

  while (stack.length > 0 && visited < maxFiles) {
    const dir = stack.pop();
    let dirents;
    try {
      dirents = await fs.readdir(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const d of dirents) {
      if (visited >= maxFiles) break;
      const full = path.join(dir, d.name);
      if (d.isDirectory()) {
        if (!IGNORED_DIRS.has(d.name)) stack.push(full);
      } else if (d.isFile()) {
        visited += 1;
        const nameLower = d.name.toLowerCase();
        if (candidates.includes(nameLower)) return full;
      }
    }
  }
  return null;
}

/**
 * 解析相对路径 Markdown 链接与 Obsidian `[[wikilink]]`。
 */
export async function resolveMarkdownLink(fromFile, target) {
  const raw = String(target ?? '').trim();
  if (!raw) return null;

  const fromDir = fromFile ? path.dirname(path.resolve(fromFile)) : process.cwd();

  // Obsidian [[path#heading|alias]] 形式
  const wikiMatch = raw.match(/^\[\[([\s\S]+?)\]\]$/);
  if (wikiMatch) {
    const withoutAlias = wikiMatch[1].split('|')[0].trim();
    const [rawPath, heading] = withoutAlias.split('#');
    const cleanPath = (rawPath || '').trim();

    if (!cleanPath && heading && fromFile) {
      return { path: path.resolve(fromFile), heading: heading.trim() };
    }

    const directCandidates = [
      path.resolve(fromDir, cleanPath),
      path.resolve(fromDir, `${cleanPath}.md`),
    ];
    for (const cand of directCandidates) {
      if (await existsAsFile(cand)) {
        return { path: cand, heading: heading?.trim() || undefined };
      }
    }

    const vaultRoot = await findVaultRoot(fromDir);
    const rootCandidates = [
      path.resolve(vaultRoot, cleanPath),
      path.resolve(vaultRoot, `${cleanPath}.md`),
    ];
    for (const cand of rootCandidates) {
      if (await existsAsFile(cand)) {
        return { path: cand, heading: heading?.trim() || undefined };
      }
    }

    const baseName = path.basename(cleanPath);
    const found = await findMarkdownByName(vaultRoot, baseName);
    if (found) {
      return { path: found, heading: heading?.trim() || undefined };
    }
    return null;
  }

  // 普通相对/绝对路径（支持 #heading）
  const [rawPath, heading] = raw.split('#');
  let decodedPath = rawPath.trim();
  try {
    decodedPath = decodeURIComponent(decodedPath);
  } catch {
    // 保留原文
  }

  if (!decodedPath && heading && fromFile) {
    return { path: path.resolve(fromFile), heading: heading.trim() };
  }

  const resolved = path.isAbsolute(decodedPath)
    ? decodedPath
    : path.resolve(fromDir, decodedPath);

  if (await existsAsFile(resolved)) {
    return { path: resolved, heading: heading?.trim() || undefined };
  }
  if (!path.extname(resolved) && (await existsAsFile(`${resolved}.md`))) {
    return { path: `${resolved}.md`, heading: heading?.trim() || undefined };
  }
  return null;
}

/**
 * 动态返回本机真实存在的常用快捷目录。
 * 可通过环境变量 MD_READER_ROOTS（Windows 用 ; 分隔，Unix 用 : 分隔）自定义额外目录。
 */
export async function getQuickRoots() {
  const home = os.homedir();
  const candidates = [];
  const envRoots = process.env.MD_READER_ROOTS || '';
  if (envRoots.trim()) {
    for (const raw of envRoots.split(path.delimiter)) {
      const cleaned = raw.trim();
      if (cleaned) {
        candidates.push({
          label: path.basename(cleaned) || cleaned,
          path: path.resolve(cleaned),
        });
      }
    }
  }
  candidates.push(
    { label: '文档', path: path.join(home, 'Documents') },
    { label: '桌面', path: path.join(home, 'Desktop') },
    { label: '当前目录', path: process.cwd() }
  );

  const seen = new Set();
  const roots = [];
  for (const item of candidates) {
    const key = path.resolve(item.path).toLowerCase();
    if (seen.has(key)) continue;
    if (await existsAsDir(item.path)) {
      seen.add(key);
      roots.push({ label: item.label, path: path.resolve(item.path) });
    }
  }
  return roots;
}

/**
 * 持久化阅读器偏好与最近阅读列表（原子写入 state.json）。
 */
export class StateStore {
  constructor(dataDir) {
    this.dataDir = dataDir || path.join(os.homedir(), '.gemini', 'config', 'plugins', 'markdown-reader', 'data');
    this.statePath = path.join(this.dataDir, 'state.json');
  }

  async load() {
    try {
      const raw = await fs.readFile(this.statePath, 'utf8');
      const parsed = JSON.parse(raw);
      return {
        recentFiles: Array.isArray(parsed.recentFiles) ? parsed.recentFiles.slice(0, MAX_RECENT_FILES) : [],
        preferences: { ...DEFAULT_PREFERENCES, ...(parsed.preferences || {}) },
      };
    } catch {
      return {
        recentFiles: [],
        preferences: { ...DEFAULT_PREFERENCES },
      };
    }
  }

  async save(state) {
    await fs.mkdir(this.dataDir, { recursive: true });
    const tmpPath = `${this.statePath}.${process.pid}.${Date.now()}.tmp`;
    await fs.writeFile(tmpPath, JSON.stringify(state, null, 2), 'utf8');
    // Windows 下杀毒/索引器偶发短暂占用目标文件，做轻量退避重试
    let lastErr;
    for (let attempt = 0; attempt < 4; attempt++) {
      try {
        await fs.rename(tmpPath, this.statePath);
        return;
      } catch (err) {
        lastErr = err;
        if (err.code !== 'EPERM' && err.code !== 'EBUSY' && err.code !== 'EACCES') break;
        await new Promise((r) => setTimeout(r, 20 * (attempt + 1)));
      }
    }
    await fs.rm(tmpPath, { force: true }).catch(() => {});
    throw lastErr;
  }

  async recordRecent(filePath, title) {
    const resolved = path.resolve(filePath);
    const state = await this.load();
    const filtered = state.recentFiles.filter(
      (item) => item.path.toLowerCase() !== resolved.toLowerCase()
    );
    filtered.unshift({
      path: resolved,
      title: title || path.basename(resolved),
      openedAt: new Date().toISOString(),
    });
    state.recentFiles = filtered.slice(0, MAX_RECENT_FILES);
    await this.save(state);
    return state;
  }

  async savePreferences(partial) {
    const state = await this.load();
    const next = { ...state.preferences };
    if (VALID_THEMES.includes(partial.theme)) {
      next.theme = partial.theme;
    }
    if (VALID_PATTERNS.includes(partial.pattern)) {
      next.pattern = partial.pattern;
    }
    if (typeof partial.fontSize === 'number' && Number.isFinite(partial.fontSize)) {
      next.fontSize = Math.min(22, Math.max(13, Math.round(partial.fontSize)));
    }
    if (['comfort', 'wide'].includes(partial.contentWidth)) {
      next.contentWidth = partial.contentWidth;
    }
    if (typeof partial.showToc === 'boolean') next.showToc = partial.showToc;
    if (typeof partial.showSidebar === 'boolean') next.showSidebar = partial.showSidebar;
    state.preferences = next;
    await this.save(state);
    return state;
  }
}
