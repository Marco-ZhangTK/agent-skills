import {
  App,
  applyDocumentTheme,
  applyHostStyleVariables,
} from '@modelcontextprotocol/ext-apps/app-with-deps';
import { Marked } from 'marked';
import hljs from 'highlight.js/lib/common';
import katex from 'katex';
import DOMPurify from 'dompurify';
import { resolveEffectivePattern } from '../style-presets.mjs';

type ThemeMode =
  | 'auto'
  | 'sepia'
  | 'soft-dark'
  | 'light'
  | 'industrial'
  | 'manga'
  | 'cyberpunk'
  | 'chinese'
  | 'western'
  | 'scifi';
type PatternMode =
  | 'style'
  | 'none'
  | 'blueprint'
  | 'halftone'
  | 'circuit'
  | 'ink'
  | 'editorial'
  | 'hexgrid';
type ContentWidth = 'comfort' | 'wide';

interface Preferences {
  theme: ThemeMode;
  pattern: PatternMode;
  fontSize: number;
  contentWidth: ContentWidth;
  showToc: boolean;
  showSidebar: boolean;
}

interface RecentFile {
  path: string;
  title: string;
  openedAt: string;
}

interface QuickRoot {
  label: string;
  path: string;
}

interface DirEntry {
  name: string;
  path: string;
  type: 'dir' | 'file';
  ext?: string;
  size?: number;
  mtimeMs?: number;
}

interface HeadingItem {
  level: number;
  text: string;
  slug: string;
}

interface FileData {
  path: string;
  dirPath: string;
  parentDir: string | null;
  title: string;
  body: string;
  rawContent?: string;
  attributes: Record<string, unknown>;
  headings: HeadingItem[];
  localImages: Record<string, string>;
  siblings: DirEntry[];
  wordCount: number;
  size: number;
  mtimeMs: number;
}

interface ToolPayload {
  mode: 'home' | 'directory' | 'file' | 'error';
  message?: string;
  fileData?: FileData;
  needsFetch?: boolean;
  targetPath?: string;
  heading?: string;
  dirPath?: string;
  parentDir?: string | null;
  entries?: DirEntry[];
  recentFiles?: RecentFile[];
  quickRoots?: QuickRoot[];
  showcasePath?: string;
  preferences?: Preferences;
}

interface HistoryEntry {
  kind: 'home' | 'dir' | 'file';
  path?: string;
  heading?: string;
}

const DEFAULT_PREFS: Preferences = {
  theme: 'auto',
  pattern: 'style',
  fontSize: 16,
  contentWidth: 'comfort',
  showToc: true,
  showSidebar: true,
};

// 状态
let prefs: Preferences = { ...DEFAULT_PREFS };
let recentFiles: RecentFile[] = [];
let quickRoots: QuickRoot[] = [];
let showcasePath = '';
let currentFile: FileData | null = null;
let currentDir: { dirPath: string; parentDir: string | null; entries: DirEntry[] } | null = null;
let historyStack: HistoryEntry[] = [];
let historyIndex = -1;
let searchHits: HTMLElement[] = [];
let searchIdx = -1;
let canMessage = false;
let canUpdateContext = false;
let toastTimer: number | null = null;
let tocObserver: IntersectionObserver | null = null;
let isEditing = false;
let isSplit = true;
let isDirty = false;
let isSaving = false;
let lastSavedText = '';
let previewTimer: number | null = null;
let pendingAction: (() => void) | null = null;
let isMinimized = false;

// DOM 引用
const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const bodyEl = document.body;
const sidebarEl = $('sidebar');
const tocPaneEl = $('toc-pane');
const tocListEl = $('toc-list');
const quickRootsEl = $('quick-roots');
const dirSectionEl = $('dir-section');
const dirTitleEl = $('dir-title');
const dirEntriesEl = $('dir-entries');
const recentListEl = $('recent-list');
const homeViewEl = $('home-view');
const docViewEl = $('doc-view');
const dirViewEl = $('dir-view');
const docHeaderEl = $('doc-header');
const fmBoxEl = $('frontmatter-box') as HTMLDetailsElement;
const fmGridEl = $('frontmatter-grid');
const docContentEl = $('doc-content');
const contentWrapEl = $('content-wrap');
const editorViewEl = $('editor-view');
const editorPanesEl = $('editor-panes');
const editorTextareaEl = $('editor-textarea') as HTMLTextAreaElement;
const editorPreviewEl = $('editor-preview');
const editorStatusEl = $('editor-status');
const inlinePromptEl = $('inline-prompt');
const btnEditToggleEl = $('btn-edit-toggle') as HTMLButtonElement;
const btnSplitToggleEl = $('btn-split-toggle') as HTMLButtonElement;
const btnSaveEl = $('btn-save') as HTMLButtonElement;
const mainEl = $('main');
const bannerEl = $('status-banner');
const pathInputEl = $('path-input') as HTMLInputElement;
const themeSelectEl = $('theme-select') as HTMLSelectElement;
const patternSelectEl = $('pattern-select') as HTMLSelectElement;
const btnShowcaseEl = $('btn-showcase') as HTMLButtonElement;
const fontSizeLabelEl = $('font-size-label');
const btnWidthEl = $('btn-width') as HTMLButtonElement;
const btnBackEl = $('btn-back') as HTMLButtonElement;
const btnForwardEl = $('btn-forward') as HTMLButtonElement;
const btnAttachEl = $('btn-attach') as HTMLButtonElement;
const btnSummarizeEl = $('btn-summarize') as HTMLButtonElement;
const btnCloseDocEl = $('btn-close-doc') as HTMLButtonElement;
const btnMinimizeEl = $('btn-minimize') as HTMLButtonElement;
const appShellEl = $('app');
const minimizedViewEl = $('minimized-view');
const minimizedTitleEl = $('minimized-title');
const btnRestoreEl = $('btn-restore') as HTMLButtonElement;
const searchBarEl = $('search-bar');
const searchInputEl = $('search-input') as HTMLInputElement;
const searchCountEl = $('search-count');
const toastEl = $('toast');

function showToast(msg: string) {
  toastEl.textContent = msg;
  toastEl.hidden = false;
  if (toastTimer) window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => {
    toastEl.hidden = true;
  }, 2200);
}

function setBanner(msg: string | null, isError = false) {
  if (!msg) {
    bannerEl.hidden = true;
    bannerEl.textContent = '';
    bannerEl.classList.remove('error');
    return;
  }
  bannerEl.textContent = msg;
  bannerEl.classList.toggle('error', isError);
  bannerEl.hidden = false;
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function slugifyHeading(text: string): string {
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

function formatSize(bytes?: number): string {
  if (typeof bytes !== 'number') return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

function formatTime(iso?: string): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getMonth() + 1}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function applyPreferences() {
  bodyEl.setAttribute('data-theme', prefs.theme);
  bodyEl.setAttribute('data-pattern', resolveEffectivePattern(prefs.theme, prefs.pattern));
  document.documentElement.style.setProperty('--mr-font-size', `${prefs.fontSize}px`);
  document.documentElement.style.setProperty(
    '--mr-max-width',
    prefs.contentWidth === 'wide' ? '1080px' : '780px'
  );
  themeSelectEl.value = prefs.theme;
  patternSelectEl.value = prefs.pattern;
  btnShowcaseEl.hidden = !showcasePath;
  fontSizeLabelEl.textContent = String(prefs.fontSize);
  btnWidthEl.textContent = prefs.contentWidth === 'wide' ? '舒适' : '宽屏';
  sidebarEl.classList.toggle('collapsed', !prefs.showSidebar);
  tocPaneEl.classList.toggle('collapsed', !prefs.showToc || !currentFile || isEditing);
  contentWrapEl.classList.toggle('editing', isEditing);
  btnEditToggleEl.hidden = !currentFile;
  btnEditToggleEl.textContent = isEditing ? '👁 阅读' : '✎ 编辑';
  btnSplitToggleEl.hidden = !currentFile || !isEditing;
  btnSplitToggleEl.textContent = isSplit ? '纯编辑' : '分屏';
  btnSaveEl.hidden = !currentFile || !isEditing;
  btnSaveEl.textContent = isDirty ? '● 保存' : '保存';
  btnSaveEl.classList.toggle('dirty', isDirty);
  btnCloseDocEl.hidden = !currentFile && !currentDir;
  editorPanesEl.classList.toggle('split', isEditing && isSplit);
  editorPreviewEl.hidden = !(isEditing && isSplit);
}

function setMinimized(next: boolean) {
  isMinimized = next;
  appShellEl.hidden = next;
  minimizedViewEl.hidden = !next;
  bodyEl.classList.toggle('mr-is-minimized', next);
  if (next) {
    const label = currentFile?.title || (currentDir ? currentDir.dirPath : '主页');
    minimizedTitleEl.textContent = `Markdown Reader · ${label}（已收起）`;
    try {
      app.sendSizeChanged({ width: window.innerWidth, height: 92 });
    } catch {
      // 忽略宿主不支持或未连接
    }
  } else {
    try {
      app.sendSizeChanged({ width: window.innerWidth, height: Math.max(480, document.documentElement.scrollHeight) });
    } catch {
      // 忽略
    }
  }
}

function updateDirtyState() {
  isDirty = editorTextareaEl.value !== lastSavedText;
  editorStatusEl.textContent = isSaving ? '正在保存…' : isDirty ? '● 有未保存修改' : '已同步';
  editorStatusEl.classList.toggle('dirty', isDirty);
  btnSaveEl.textContent = isDirty ? '● 保存' : '保存';
  btnSaveEl.classList.toggle('dirty', isDirty);
}

function hideInlinePrompt() {
  inlinePromptEl.hidden = true;
  inlinePromptEl.innerHTML = '';
}

function stripFrontmatterClient(raw: string): string {
  const m = raw.match(/^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/);
  return m ? raw.slice(m[0].length) : raw;
}

function refreshEditorPreview() {
  if (!isEditing || !isSplit || !currentFile) return;
  const previewBody = stripFrontmatterClient(editorTextareaEl.value);
  editorPreviewEl.innerHTML = renderMarkdownToHtml(previewBody, currentFile.localImages || {});
}

function showUnsavedPrompt(onProceed: () => void) {
  pendingAction = onProceed;
  inlinePromptEl.hidden = false;
  inlinePromptEl.innerHTML = `
    <span>当前文档有未保存修改，如何处理？</span>
    <div class="mr-inline-prompt-actions">
      <button type="button" class="mr-btn mr-accent-btn" id="prompt-save-go">保存并继续</button>
      <button type="button" class="mr-btn mr-mini-btn" id="prompt-discard-go">放弃修改</button>
      <button type="button" class="mr-btn mr-mini-btn" id="prompt-cancel">取消</button>
    </div>
  `;
  $('prompt-save-go').onclick = () => {
    const act = pendingAction;
    pendingAction = null;
    void saveCurrentFile(false).then((ok) => {
      if (ok && act) act();
    });
  };
  $('prompt-discard-go').onclick = () => {
    const act = pendingAction;
    pendingAction = null;
    isDirty = false;
    lastSavedText = editorTextareaEl.value;
    hideInlinePrompt();
    if (act) act();
  };
  $('prompt-cancel').onclick = () => {
    pendingAction = null;
    hideInlinePrompt();
  };
}

function showConflictPrompt() {
  inlinePromptEl.hidden = false;
  inlinePromptEl.innerHTML = `
    <span>⚠️ 文件已在外部被修改，请避免覆盖他人改动：</span>
    <div class="mr-inline-prompt-actions">
      <button type="button" class="mr-btn mr-mini-btn" id="conflict-reload">重新加载磁盘版本</button>
      <button type="button" class="mr-btn mr-accent-btn" id="conflict-force">强制覆盖保存</button>
      <button type="button" class="mr-btn mr-mini-btn" id="conflict-cancel">取消</button>
    </div>
  `;
  $('conflict-reload').onclick = () => {
    hideInlinePrompt();
    if (currentFile) {
      isDirty = false;
      void openFile(currentFile.path, undefined, false).then(() => {
        if (isEditing && currentFile) {
          const text = currentFile.rawContent ?? currentFile.body;
          lastSavedText = text;
          editorTextareaEl.value = text;
          updateDirtyState();
          refreshEditorPreview();
        }
      });
    }
  };
  $('conflict-force').onclick = () => {
    hideInlinePrompt();
    void saveCurrentFile(true);
  };
  $('conflict-cancel').onclick = () => hideInlinePrompt();
}

function guardDirty(onProceed: () => void) {
  if (isEditing && isDirty) {
    showUnsavedPrompt(onProceed);
    return;
  }
  onProceed();
}

async function enterEditMode() {
  if (!currentFile) return;
  if (currentFile.rawContent === undefined) {
    setBanner('正在加载最新原文…');
    try {
      const res = await app.callServerTool({
        name: 'app_read_file',
        arguments: { path: currentFile.path },
      });
      const data = res.structuredContent as (FileData & { recentFiles?: RecentFile[]; error?: string }) | undefined;
      if (res.isError || !data || data.error) {
        setBanner(data?.error || '无法读取原文进入编辑模式。', true);
        return;
      }
      currentFile = data;
      if (Array.isArray(data.recentFiles)) recentFiles = data.recentFiles;
      setBanner(null);
    } catch (err) {
      setBanner(`加载原文失败：${String(err)}`, true);
      return;
    }
  }
  isEditing = true;
  hideInlinePrompt();
  docViewEl.hidden = true;
  homeViewEl.hidden = true;
  dirViewEl.hidden = true;
  editorViewEl.hidden = false;
  clearSearch();
  const raw = currentFile.rawContent ?? currentFile.body;
  lastSavedText = raw;
  editorTextareaEl.value = raw;
  updateDirtyState();
  applyPreferences();
  refreshEditorPreview();
  editorTextareaEl.focus();
}

function exitEditMode(skipGuard = false) {
  const doExit = () => {
    isEditing = false;
    isDirty = false;
    hideInlinePrompt();
    editorViewEl.hidden = true;
    if (currentFile) {
      docViewEl.hidden = false;
      showDocument(currentFile);
    }
    applyPreferences();
  };
  if (skipGuard) doExit();
  else guardDirty(doExit);
}

async function saveCurrentFile(force = false): Promise<boolean> {
  if (!currentFile || isSaving) return false;
  isSaving = true;
  updateDirtyState();
  try {
    const res = await app.callServerTool({
      name: 'app_save_file',
      arguments: {
        path: currentFile.path,
        content: editorTextareaEl.value,
        expectedMtimeMs: currentFile.mtimeMs,
        force,
      },
    });
    const data = res.structuredContent as (FileData & { recentFiles?: RecentFile[]; code?: string; error?: string }) | undefined;
    if (data?.code === 'CONFLICT') {
      showConflictPrompt();
      return false;
    }
    if (res.isError || !data || data.error) {
      showToast(data?.error || '保存失败');
      return false;
    }
    currentFile = data;
    if (Array.isArray(data.recentFiles)) recentFiles = data.recentFiles;
    lastSavedText = data.rawContent ?? editorTextareaEl.value;
    isDirty = false;
    hideInlinePrompt();
    docHeaderEl.innerHTML = `
      <div class="mr-doc-meta">
        <span class="mr-doc-meta-path">${escapeHtml(data.path)}</span>
        <span>约 ${data.wordCount} 字</span>
        <span>${escapeHtml(formatSize(data.size))}</span>
        <span>${data.headings.length} 个标题</span>
      </div>
    `;
    renderFrontmatter(data.attributes);
    docContentEl.innerHTML = renderMarkdownToHtml(data.body, data.localImages || {});
    renderToc(data.headings);
    renderSidebarLists();
    refreshEditorPreview();
    showToast('已保存到磁盘');
    return true;
  } catch (err) {
    showToast(`保存失败：${String(err)}`);
    return false;
  } finally {
    isSaving = false;
    updateDirtyState();
  }
}

function applyToolbarAction(action: string) {
  const ta = editorTextareaEl;
  const start = ta.selectionStart;
  const end = ta.selectionEnd;
  const sel = ta.value.slice(start, end);
  let insert = '';
  let cursorOffset = 0;

  switch (action) {
    case 'h2':
      insert = `## ${sel || '二级标题'}`;
      cursorOffset = insert.length;
      break;
    case 'bold':
      insert = `**${sel || '加粗文字'}**`;
      cursorOffset = sel ? insert.length : 2;
      break;
    case 'italic':
      insert = `*${sel || '斜体文字'}*`;
      cursorOffset = sel ? insert.length : 1;
      break;
    case 'code':
      insert = `\`${sel || 'code'}\``;
      cursorOffset = sel ? insert.length : 1;
      break;
    case 'codeblock':
      insert = `\n\`\`\`js\n${sel || '// code'}\n\`\`\`\n`;
      cursorOffset = insert.length;
      break;
    case 'quote':
      insert = `> ${sel || '引用内容'}`;
      cursorOffset = insert.length;
      break;
    case 'task':
      insert = `- [ ] ${sel || '待办事项'}`;
      cursorOffset = insert.length;
      break;
    case 'table':
      insert = `\n| 列一 | 列二 |\n| --- | --- |\n| 内容 | 内容 |\n`;
      cursorOffset = insert.length;
      break;
    default:
      return;
  }

  ta.setRangeText(insert, start, end, 'end');
  if (!sel && (action === 'bold' || action === 'italic' || action === 'code')) {
    ta.setSelectionRange(start + cursorOffset, start + insert.length - cursorOffset);
  }
  ta.focus();
  updateDirtyState();
  refreshEditorPreview();
}

function savePreferences(partial: Partial<Preferences>) {
  prefs = { ...prefs, ...partial };
  applyPreferences();
  void app
    .callServerTool({
      name: 'app_save_preferences',
      arguments: partial,
    })
    .catch(() => {
      // 偏好保存失败不阻塞阅读
    });
}

function updateHistoryButtons() {
  btnBackEl.disabled = historyIndex <= 0;
  btnForwardEl.disabled = historyIndex >= historyStack.length - 1;
}

function pushHistory(entry: HistoryEntry) {
  const current = historyStack[historyIndex];
  if (current && current.kind === entry.kind && current.path === entry.path) {
    return;
  }
  historyStack = historyStack.slice(0, historyIndex + 1);
  historyStack.push(entry);
  historyIndex = historyStack.length - 1;
  updateHistoryButtons();
}

/**
 * 构建安全 Markdown 渲染器：支持公式、GitHub Alerts、wikilink、本地图片 data URI、代码高亮。
 */
function renderMarkdownToHtml(markdown: string, localImages: Record<string, string>): string {
  const mathTokens: string[] = [];
  const stashMath = (expr: string, displayMode: boolean) => {
    let html: string;
    try {
      html = katex.renderToString(expr.trim(), {
        displayMode,
        throwOnError: false,
        strict: 'ignore',
      });
    } catch {
      html = `<code>${escapeHtml(expr)}</code>`;
    }
    const wrapped = displayMode ? `<div class="mr-math-display">${html}</div>` : html;
    const key = `@@MRMATH${mathTokens.length}@@`;
    mathTokens.push(wrapped);
    return key;
  };

  // 先保护 fenced code block 与行内代码，避免公式与 wikilink 误伤代码
  const codeTokens: string[] = [];
  let src = markdown.replace(/(```[\s\S]*?```|~~~[\s\S]*?~~~|`[^`\n]+`)/g, (m) => {
    const key = `@@MRCODE${codeTokens.length}@@`;
    codeTokens.push(m);
    return key;
  });

  // 块级公式 $$...$$
  src = src.replace(/\$\$([\s\S]+?)\$\$/g, (_m, expr) => `\n\n${stashMath(expr, true)}\n\n`);
  // 行内公式 $...$（避开货币符号如 $100）
  src = src.replace(/(?<!\\)\$(?!\s)([^$\n]+?)(?<!\s)\$/g, (_m, expr) => {
    if (/^\d+(?:[.,]\d+)?$/.test(expr.trim())) return _m;
    return stashMath(expr, false);
  });

  // Obsidian [[target|alias]] / [[target]]
  src = src.replace(/\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g, (_m, rawTarget, alias) => {
    const target = String(rawTarget).trim();
    const label = String(alias || target.split('#')[0]).trim();
    return `[${label}](mr-wiki:${encodeURIComponent(`[[${target}]]`)})`;
  });

  // 还原代码块
  src = src.replace(/@@MRCODE(\d+)@@/g, (_m, idx) => codeTokens[Number(idx)] ?? '');

  const slugCounts = new Map<string, number>();
  const marked = new Marked({ gfm: true, breaks: false });

  marked.use({
    renderer: {
      heading(token) {
        const rawText = this.parser.parseInline(token.tokens);
        const plain = token.text.replace(/<[^>]+>/g, '');
        const base = slugifyHeading(plain);
        const count = slugCounts.get(base) ?? 0;
        slugCounts.set(base, count + 1);
        const slug = count === 0 ? base : `${base}-${count}`;
        return `<h${token.depth} id="${escapeHtml(slug)}">${rawText}</h${token.depth}>\n`;
      },
      code(token) {
        const lang = (token.lang || '').trim().split(/\s+/)[0].toLowerCase();
        const highlighted =
          lang && hljs.getLanguage(lang)
            ? hljs.highlight(token.text, { language: lang }).value
            : hljs.highlightAuto(token.text).value;
        const langLabel = lang || 'text';
        return `<div class="mr-code-block"><div class="mr-code-head"><span>${escapeHtml(langLabel)}</span><button type="button" class="mr-copy-btn" data-copy-code="1">复制</button></div><pre><code class="hljs language-${escapeHtml(langLabel)}">${highlighted}</code></pre></div>\n`;
      },
      table(token) {
        let header = '';
        let cell = '';
        for (let j = 0; j < token.header.length; j++) {
          cell += this.tablecell(token.header[j]);
        }
        header += this.tablerow({ text: cell });
        let body = '';
        for (let j = 0; j < token.rows.length; j++) {
          const row = token.rows[j];
          cell = '';
          for (let k = 0; k < row.length; k++) {
            cell += this.tablecell(row[k]);
          }
          body += this.tablerow({ text: cell });
        }
        return `<div class="mr-table-wrap"><table><thead>${header}</thead>${body ? `<tbody>${body}</tbody>` : ''}</table></div>\n`;
      },
      image(token) {
        const rawHref = token.href || '';
        const resolved = localImages[rawHref] || rawHref;
        const alt = escapeHtml(token.text || '');
        const title = token.title ? ` title="${escapeHtml(token.title)}"` : '';
        return `<img src="${escapeHtml(resolved)}" alt="${alt}"${title} loading="lazy">`;
      },
      blockquote(token) {
        const inner = this.parser.parse(token.tokens);
        const calloutMatch = inner.match(
          /^<p>\s*\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\](?:<br\s*\/?>|\s*)([\s\S]*)/i
        );
        if (calloutMatch) {
          const type = calloutMatch[1].toLowerCase();
          const labels: Record<string, string> = {
            note: '说明 NOTE',
            tip: '提示 TIP',
            important: '重要 IMPORTANT',
            warning: '注意 WARNING',
            caution: '警告 CAUTION',
          };
          const rest = `<p>${calloutMatch[2]}`;
          return `<div class="mr-callout mr-callout-${type}"><div class="mr-callout-title">${labels[type] || type.toUpperCase()}</div>${rest}</div>\n`;
        }
        return `<blockquote>${inner}</blockquote>\n`;
      },
      link(token) {
        const href = token.href || '';
        const label = this.parser.parseInline(token.tokens);
        const title = token.title ? ` title="${escapeHtml(token.title)}"` : '';
        if (href.startsWith('mr-wiki:')) {
          return `<a href="${escapeHtml(href)}" class="mr-wikilink"${title}>${label}</a>`;
        }
        return `<a href="${escapeHtml(href)}"${title}>${label}</a>`;
      },
    },
  });

  let html = marked.parse(src) as string;
  html = html.replace(/@@MRMATH(\d+)@@/g, (_m, idx) => mathTokens[Number(idx)] ?? '');

  // 严防 XSS：允许 data:image 与 KaTeX 所需标签，保留 data-copy-code
  const sanitized = DOMPurify.sanitize(html, {
    ADD_TAGS: ['math', 'semantics', 'mrow', 'mi', 'mo', 'mn', 'msup', 'msub', 'mfrac', 'mover', 'munder', 'msqrt', 'mroot', 'mtable', 'mtr', 'mtd', 'mtext', 'mspace', 'annotation', 'mpadded', 'mstyle', 'menclose', 'button'],
    ADD_ATTR: ['data-copy-code', 'aria-hidden', 'target', 'loading'],
    ALLOWED_URI_REGEXP: /^(?:(?:https?|mailto|mr-wiki):|data:image\/(?:png|jpeg|jpg|webp|gif|svg\+xml);base64,|#|(?![a-z][a-z0-9+.-]*:)[\s\S]+$)/i,
  });

  return sanitized;
}

function renderSidebarLists() {
  // 快捷目录
  quickRootsEl.innerHTML = '';
  if (quickRoots.length === 0) {
    quickRootsEl.innerHTML = '<div class="mr-empty">未检测到预设目录</div>';
  } else {
    for (const root of quickRoots) {
      const btn = document.createElement('button');
      btn.className = 'mr-list-item';
      if (currentDir?.dirPath.toLowerCase() === root.path.toLowerCase()) {
        btn.classList.add('active');
      }
      btn.innerHTML = `<span>📁</span><span class="mr-list-item-name">${escapeHtml(root.label)}</span>`;
      btn.title = root.path;
      btn.onclick = () => void openDirectory(root.path);
      quickRootsEl.appendChild(btn);
    }
  }

  // 当前目录文件
  const dirInfo = currentDir || (currentFile ? {
    dirPath: currentFile.dirPath,
    parentDir: currentFile.parentDir,
    entries: currentFile.siblings,
  } : null);

  if (!dirInfo) {
    dirSectionEl.hidden = true;
  } else {
    dirSectionEl.hidden = false;
    const baseName = dirInfo.dirPath.split(/[\\/]/).filter(Boolean).pop() || dirInfo.dirPath;
    dirTitleEl.textContent = baseName;
    dirTitleEl.title = dirInfo.dirPath;
    const parentBtn = $('btn-parent-dir') as HTMLButtonElement;
    parentBtn.disabled = !dirInfo.parentDir;
    parentBtn.onclick = () => {
      if (dirInfo.parentDir) void openDirectory(dirInfo.parentDir);
    };

    dirEntriesEl.innerHTML = '';
    if (dirInfo.entries.length === 0) {
      dirEntriesEl.innerHTML = '<div class="mr-empty">此目录下无 Markdown 文档</div>';
    } else {
      for (const entry of dirInfo.entries) {
        const btn = document.createElement('button');
        btn.className = 'mr-list-item';
        if (currentFile && entry.path.toLowerCase() === currentFile.path.toLowerCase()) {
          btn.classList.add('active');
        }
        const icon = entry.type === 'dir' ? '📁' : '📄';
        btn.innerHTML = `<span>${icon}</span><span class="mr-list-item-name">${escapeHtml(entry.name)}</span>`;
        btn.title = entry.path;
        btn.onclick = () => {
          if (entry.type === 'dir') void openDirectory(entry.path);
          else void openFile(entry.path);
        };
        dirEntriesEl.appendChild(btn);
      }
    }
  }

  // 最近阅读
  recentListEl.innerHTML = '';
  if (recentFiles.length === 0) {
    recentListEl.innerHTML = '<div class="mr-empty">暂无最近阅读</div>';
  } else {
    for (const item of recentFiles.slice(0, 10)) {
      const btn = document.createElement('button');
      btn.className = 'mr-list-item';
      if (currentFile && item.path.toLowerCase() === currentFile.path.toLowerCase()) {
        btn.classList.add('active');
      }
      btn.innerHTML = `<span>🕒</span><span class="mr-list-item-name">${escapeHtml(item.title)}</span>`;
      btn.title = item.path;
      btn.onclick = () => void openFile(item.path);
      recentListEl.appendChild(btn);
    }
  }
}

function renderToc(headings: HeadingItem[]) {
  if (tocObserver) {
    tocObserver.disconnect();
    tocObserver = null;
  }
  tocListEl.innerHTML = '';
  if (!headings || headings.length === 0) {
    tocListEl.innerHTML = '<div class="mr-empty">无标题大纲</div>';
    return;
  }
  const links = new Map<string, HTMLAnchorElement>();
  for (const h of headings) {
    const a = document.createElement('a');
    a.className = 'mr-toc-link';
    a.dataset.level = String(h.level);
    a.href = `#${h.slug}`;
    a.textContent = h.text;
    a.title = h.text;
    a.onclick = (e) => {
      e.preventDefault();
      scrollToHeading(h.slug);
    };
    tocListEl.appendChild(a);
    links.set(h.slug, a);
  }

  const headingEls = Array.from(docContentEl.querySelectorAll('h1, h2, h3, h4, h5, h6'));
  if (headingEls.length > 0 && 'IntersectionObserver' in window) {
    tocObserver = new IntersectionObserver(
      (entries) => {
        const visible = entries.find((entry) => entry.isIntersecting);
        if (!visible) return;
        const id = visible.target.id;
        links.forEach((link, slug) => link.classList.toggle('active', slug === id));
      },
      { root: mainEl, rootMargin: '0px 0px -75% 0px', threshold: 0.1 }
    );
    headingEls.forEach((el) => tocObserver?.observe(el));
  }
}

function scrollToHeading(target?: string) {
  if (!target) return;
  const normalized = slugifyHeading(target);
  const el =
    document.getElementById(target) ||
    document.getElementById(normalized) ||
    Array.from(docContentEl.querySelectorAll('h1, h2, h3, h4, h5, h6')).find(
      (h) => h.textContent?.trim().toLowerCase() === target.trim().toLowerCase()
    );
  if (el) {
    el.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }
}

function renderFrontmatter(attrs: Record<string, unknown>) {
  const keys = Object.keys(attrs || {});
  if (keys.length === 0) {
    fmBoxEl.hidden = true;
    fmGridEl.innerHTML = '';
    return;
  }
  fmBoxEl.hidden = false;
  fmGridEl.innerHTML = '';
  for (const key of keys) {
    const val = attrs[key];
    const kEl = document.createElement('div');
    kEl.className = 'mr-fm-key';
    kEl.textContent = key;
    const vEl = document.createElement('div');
    if (Array.isArray(val)) {
      vEl.className = 'mr-fm-tags';
      for (const item of val) {
        const tag = document.createElement('span');
        tag.className = 'mr-tag';
        tag.textContent = String(item);
        vEl.appendChild(tag);
      }
    } else {
      vEl.textContent = String(val ?? '');
    }
    fmGridEl.appendChild(kEl);
    fmGridEl.appendChild(vEl);
  }
}

function showHome() {
  currentFile = null;
  currentDir = null;
  isEditing = false;
  isDirty = false;
  hideInlinePrompt();
  setBanner(null);
  clearSearch();
  homeViewEl.hidden = false;
  docViewEl.hidden = true;
  editorViewEl.hidden = true;
  dirViewEl.hidden = true;
  pathInputEl.value = '';
  btnAttachEl.hidden = true;
  btnSummarizeEl.hidden = true;
  applyPreferences();

  const rootsHtml = quickRoots.length
    ? quickRoots
        .map(
          (r) =>
            `<button class="mr-card" data-open-dir="${escapeHtml(r.path)}"><span class="mr-card-title">📁 ${escapeHtml(r.label)}</span><span class="mr-card-path">${escapeHtml(r.path)}</span></button>`
        )
        .join('')
    : '<div class="mr-empty">在上方路径栏粘贴任意本地目录或 .md 文件路径即可开始阅读。</div>';

  const recentHtml = recentFiles.length
    ? recentFiles
        .map(
          (r) =>
            `<button class="mr-recent-row" data-open-file="${escapeHtml(r.path)}"><div class="mr-recent-main"><div class="mr-recent-title">📄 ${escapeHtml(r.title)}</div><div class="mr-recent-path">${escapeHtml(r.path)}</div></div><span class="mr-recent-time">${escapeHtml(formatTime(r.openedAt))}</span></button>`
        )
        .join('')
    : '<div class="mr-empty">打开过文档后，这里会自动记录最近阅读。</div>';

  const showcaseCardHtml = showcasePath
    ? `<button class="mr-card" id="home-showcase-card"><span class="mr-card-title">🎨 风格与组件全景演示</span><span class="mr-card-path">一键体验工业风 / 热漫风 / 赛博朋克 / 中式古风 / 欧美西式 / 科幻星际与隐形底纹</span></button>`
    : '';

  homeViewEl.innerHTML = `
    <div class="mr-home-hero">
      <h1>Markdown 护眼阅读器</h1>
      <p>隐藏原始语法符号，支持 10 套渲染风格与 6 种低干扰隐形底纹、目录大纲、代码高亮、数学公式与 Obsidian 双链跳转。</p>
    </div>
    <h2 class="mr-section-heading">快捷目录</h2>
    <div class="mr-card-grid">${showcaseCardHtml}${rootsHtml}</div>
    <h2 class="mr-section-heading">最近阅读</h2>
    <div class="mr-recent-table">${recentHtml}</div>
  `;

  const showcaseBtn = document.getElementById('home-showcase-card');
  if (showcaseBtn && showcasePath) {
    showcaseBtn.onclick = () => void openFile(showcasePath);
  }

  homeViewEl.querySelectorAll<HTMLButtonElement>('[data-open-dir]').forEach((btn) => {
    btn.onclick = () => void openDirectory(btn.dataset.openDir!);
  });
  homeViewEl.querySelectorAll<HTMLButtonElement>('[data-open-file]').forEach((btn) => {
    btn.onclick = () => void openFile(btn.dataset.openFile!);
  });

  renderSidebarLists();
}

function showDirectory(dirPath: string, parentDir: string | null, entries: DirEntry[]) {
  currentFile = null;
  currentDir = { dirPath, parentDir, entries };
  isEditing = false;
  isDirty = false;
  hideInlinePrompt();
  setBanner(null);
  clearSearch();
  homeViewEl.hidden = true;
  docViewEl.hidden = true;
  editorViewEl.hidden = true;
  dirViewEl.hidden = false;
  pathInputEl.value = dirPath;
  btnAttachEl.hidden = true;
  btnSummarizeEl.hidden = true;
  applyPreferences();

  const headerBtn = parentDir
    ? `<button class="mr-btn mr-mini-btn" id="dir-view-up">↑ 上一级</button>`
    : '';
  const listHtml = entries.length
    ? entries
        .map((e) => {
          const icon = e.type === 'dir' ? '📁' : '📄';
          const meta = e.type === 'file' ? formatSize(e.size) : '文件夹';
          return `<button class="mr-recent-row" data-entry-type="${e.type}" data-entry-path="${escapeHtml(e.path)}"><div class="mr-recent-main"><div class="mr-recent-title">${icon} ${escapeHtml(e.name)}</div></div><span class="mr-recent-time">${escapeHtml(meta)}</span></button>`;
        })
        .join('')
    : '<div class="mr-empty">此目录下暂无可阅读的 Markdown 文档或子目录。</div>';

  dirViewEl.innerHTML = `
    <div class="mr-home-hero" style="display:flex;align-items:center;justify-content:space-between;gap:12px;">
      <div>
        <h1 style="font-size:20px;">${escapeHtml(dirPath.split(/[\\/]/).filter(Boolean).pop() || dirPath)}</h1>
        <p style="font-family:var(--mr-font-mono);font-size:12px;">${escapeHtml(dirPath)}</p>
      </div>
      ${headerBtn}
    </div>
    <div class="mr-recent-table">${listHtml}</div>
  `;

  const upBtn = document.getElementById('dir-view-up');
  if (upBtn && parentDir) {
    upBtn.onclick = () => void openDirectory(parentDir);
  }
  dirViewEl.querySelectorAll<HTMLButtonElement>('[data-entry-path]').forEach((btn) => {
    btn.onclick = () => {
      if (btn.dataset.entryType === 'dir') void openDirectory(btn.dataset.entryPath!);
      else void openFile(btn.dataset.entryPath!);
    };
  });

  renderSidebarLists();
}

function showDocument(file: FileData, heading?: string) {
  currentFile = file;
  currentDir = null;
  isEditing = false;
  isDirty = false;
  hideInlinePrompt();
  setBanner(null);
  clearSearch();
  homeViewEl.hidden = true;
  dirViewEl.hidden = true;
  editorViewEl.hidden = true;
  docViewEl.hidden = false;
  pathInputEl.value = file.path;
  btnAttachEl.hidden = !canUpdateContext;
  btnSummarizeEl.hidden = !canMessage;
  applyPreferences();

  docHeaderEl.innerHTML = `
    <div class="mr-doc-meta">
      <span class="mr-doc-meta-path">${escapeHtml(file.path)}</span>
      <span>约 ${file.wordCount} 字</span>
      <span>${escapeHtml(formatSize(file.size))}</span>
      <span>${file.headings.length} 个标题</span>
    </div>
  `;

  renderFrontmatter(file.attributes);
  docContentEl.innerHTML = renderMarkdownToHtml(file.body, file.localImages || {});
  renderToc(file.headings);
  renderSidebarLists();

  // 更新滚动位置
  if (heading) {
    requestAnimationFrame(() => scrollToHeading(heading));
  } else {
    mainEl.scrollTop = 0;
  }

  // 若文内搜索框已打开则重新高亮
  if (!searchBarEl.hidden && searchInputEl.value.trim()) {
    performSearch(searchInputEl.value);
  }
}

async function openFile(filePath: string, heading?: string, recordHistory = true) {
  if (isEditing && isDirty) {
    showUnsavedPrompt(() => {
      isDirty = false;
      void openFile(filePath, heading, recordHistory);
    });
    return;
  }
  setBanner('正在加载文档…');
  try {
    const res = await app.callServerTool({
      name: 'app_read_file',
      arguments: { path: filePath },
    });
    const data = res.structuredContent as (FileData & { recentFiles?: RecentFile[]; error?: string }) | undefined;
    if (res.isError || !data || data.error) {
      setBanner(data?.error || '无法读取文件，请检查路径是否正确。', true);
      return;
    }
    if (Array.isArray(data.recentFiles)) recentFiles = data.recentFiles;
    if (recordHistory) pushHistory({ kind: 'file', path: data.path, heading });
    showDocument(data, heading);
  } catch (err) {
    setBanner(`读取失败：${String(err)}`, true);
  }
}

async function openDirectory(dirPath: string, recordHistory = true) {
  setBanner('正在加载目录…');
  try {
    const res = await app.callServerTool({
      name: 'app_list_dir',
      arguments: { path: dirPath },
    });
    const data = res.structuredContent as { dirPath?: string; parentDir?: string | null; entries?: DirEntry[]; error?: string } | undefined;
    if (res.isError || !data || data.error || !data.dirPath) {
      setBanner(data?.error || '无法打开目录，请检查路径。', true);
      return;
    }
    if (recordHistory) pushHistory({ kind: 'dir', path: data.dirPath });
    showDirectory(data.dirPath, data.parentDir ?? null, data.entries || []);
  } catch (err) {
    setBanner(`打开目录失败：${String(err)}`, true);
  }
}

async function openHome(recordHistory = true) {
  setBanner('正在刷新首页…');
  try {
    const res = await app.callServerTool({ name: 'app_get_home', arguments: {} });
    const data = res.structuredContent as ToolPayload | undefined;
    if (data?.recentFiles) recentFiles = data.recentFiles;
    if (data?.quickRoots) quickRoots = data.quickRoots;
    if (data?.showcasePath) showcasePath = data.showcasePath;
    if (data?.preferences) prefs = { ...DEFAULT_PREFS, ...data.preferences };
  } catch {
    // 忽略并用本地缓存渲染
  }
  if (recordHistory) pushHistory({ kind: 'home' });
  showHome();
}

async function openAnyPath(rawPath: string) {
  const target = rawPath.trim().replace(/^["']|["']$/g, '');
  if (!target) {
    void openHome();
    return;
  }
  // 优先尝试按文件读取，若服务端返回 IS_DIRECTORY 则自动切目录视图
  setBanner('正在打开…');
  try {
    const res = await app.callServerTool({
      name: 'app_read_file',
      arguments: { path: target },
    });
    const data = res.structuredContent as (FileData & { recentFiles?: RecentFile[]; code?: string; error?: string }) | undefined;
    if (data?.code === 'IS_DIRECTORY') {
      await openDirectory(target);
      return;
    }
    if (res.isError || !data || data.error) {
      setBanner(data?.error || '路径不存在或无法打开。', true);
      return;
    }
    if (Array.isArray(data.recentFiles)) recentFiles = data.recentFiles;
    pushHistory({ kind: 'file', path: data.path });
    showDocument(data);
  } catch (err) {
    setBanner(`打开失败：${String(err)}`, true);
  }
}

// 文内搜索高亮（基于文本节点遍历，不破坏 HTML）
function clearSearch() {
  const marks = docContentEl.querySelectorAll('mark.mr-hit');
  marks.forEach((mark) => {
    const parent = mark.parentNode;
    if (!parent) return;
    parent.replaceChild(document.createTextNode(mark.textContent || ''), mark);
    parent.normalize();
  });
  searchHits = [];
  searchIdx = -1;
  searchCountEl.textContent = '0 / 0';
}

function performSearch(query: string) {
  clearSearch();
  const q = query.trim();
  if (!q || !currentFile) return;

  const qLower = q.toLowerCase();
  const walker = document.createTreeWalker(docContentEl, NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      const parent = node.parentElement;
      if (!parent) return NodeFilter.FILTER_REJECT;
      if (['SCRIPT', 'STYLE', 'BUTTON'].includes(parent.tagName)) return NodeFilter.FILTER_REJECT;
      return node.nodeValue && node.nodeValue.toLowerCase().includes(qLower)
        ? NodeFilter.FILTER_ACCEPT
        : NodeFilter.FILTER_REJECT;
    },
  });

  const nodes: Text[] = [];
  let n: Node | null;
  while ((n = walker.nextNode())) nodes.push(n as Text);

  for (const textNode of nodes) {
    const text = textNode.nodeValue || '';
    const lower = text.toLowerCase();
    const frag = document.createDocumentFragment();
    let lastIndex = 0;
    let idx = lower.indexOf(qLower, lastIndex);
    while (idx !== -1 && searchHits.length < 300) {
      if (idx > lastIndex) frag.appendChild(document.createTextNode(text.slice(lastIndex, idx)));
      const mark = document.createElement('mark');
      mark.className = 'mr-hit';
      mark.textContent = text.slice(idx, idx + q.length);
      frag.appendChild(mark);
      searchHits.push(mark);
      lastIndex = idx + q.length;
      idx = lower.indexOf(qLower, lastIndex);
    }
    if (lastIndex < text.length) frag.appendChild(document.createTextNode(text.slice(lastIndex)));
    textNode.parentNode?.replaceChild(frag, textNode);
  }

  if (searchHits.length > 0) {
    searchIdx = 0;
    focusSearchHit();
  } else {
    searchCountEl.textContent = '0 / 0';
  }
}

function focusSearchHit() {
  if (searchHits.length === 0) return;
  searchHits.forEach((m, i) => m.classList.toggle('active', i === searchIdx));
  const active = searchHits[searchIdx];
  active.scrollIntoView({ behavior: 'smooth', block: 'center' });
  searchCountEl.textContent = `${searchIdx + 1} / ${searchHits.length}`;
}

function handlePayload(payload: ToolPayload | undefined) {
  if (!payload) return;
  if (isMinimized) setMinimized(false);
  if (Array.isArray(payload.recentFiles)) recentFiles = payload.recentFiles;
  if (Array.isArray(payload.quickRoots)) quickRoots = payload.quickRoots;
  if (payload.showcasePath) showcasePath = payload.showcasePath;
  if (payload.preferences) prefs = { ...DEFAULT_PREFS, ...payload.preferences };
  applyPreferences();

  if (payload.mode === 'error') {
    showHome();
    setBanner(payload.message || '打开失败', true);
    return;
  }
  if (payload.mode === 'home') {
    pushHistory({ kind: 'home' });
    showHome();
    return;
  }
  if (payload.mode === 'directory' && payload.dirPath) {
    pushHistory({ kind: 'dir', path: payload.dirPath });
    showDirectory(payload.dirPath, payload.parentDir ?? null, payload.entries || []);
    return;
  }
  if (payload.mode === 'file') {
    if (payload.fileData) {
      pushHistory({ kind: 'file', path: payload.fileData.path, heading: payload.heading });
      showDocument(payload.fileData, payload.heading);
    } else if (payload.targetPath) {
      void openFile(payload.targetPath, payload.heading);
    }
  }
}

// 事件绑定
docContentEl.addEventListener('click', (e) => {
  const target = e.target as HTMLElement;

  // 代码复制按钮
  const copyBtn = target.closest<HTMLButtonElement>('[data-copy-code]');
  if (copyBtn) {
    const codeText = copyBtn.closest('.mr-code-block')?.querySelector('pre code')?.textContent || '';
    void navigator.clipboard?.writeText(codeText).then(() => {
      copyBtn.textContent = '已复制';
      window.setTimeout(() => {
        copyBtn.textContent = '复制';
      }, 1500);
    });
    return;
  }

  // 链接拦截：外链用 openLink，锚点页内跳转，相对/双链站内打开
  const link = target.closest<HTMLAnchorElement>('a');
  if (!link) return;
  const href = link.getAttribute('href') || '';
  if (!href) return;

  if (href.startsWith('#')) {
    e.preventDefault();
    scrollToHeading(href.slice(1));
    return;
  }
  if (/^https?:\/\//i.test(href)) {
    e.preventDefault();
    void app.openLink({ url: href });
    return;
  }

  e.preventDefault();
  let resolveTarget = href;
  if (href.startsWith('mr-wiki:')) {
    resolveTarget = decodeURIComponent(href.slice('mr-wiki:'.length));
  }
  void (async () => {
    const res = await app.callServerTool({
      name: 'app_resolve_link',
      arguments: { fromFile: currentFile?.path || '', target: resolveTarget },
    });
    const resolved = res.structuredContent as { path?: string; heading?: string } | undefined;
    if (resolved?.path) {
      await openFile(resolved.path, resolved.heading);
    } else {
      showToast(`未找到链接目标：${resolveTarget}`);
    }
  })();
});

$('btn-sidebar').onclick = () => savePreferences({ showSidebar: !prefs.showSidebar });
$('btn-toc').onclick = () => savePreferences({ showToc: !prefs.showToc });
$('btn-home').onclick = () => guardDirty(() => void openHome());
btnCloseDocEl.onclick = () => guardDirty(() => void openHome());
btnMinimizeEl.onclick = () => guardDirty(() => setMinimized(true));
btnRestoreEl.onclick = () => setMinimized(false);
$('btn-refresh').onclick = () => guardDirty(() => {
  if (currentFile) void openFile(currentFile.path, undefined, false);
  else if (currentDir) void openDirectory(currentDir.dirPath, false);
  else void openHome(false);
});
btnEditToggleEl.onclick = () => {
  if (!currentFile) return;
  if (isEditing) exitEditMode();
  else void enterEditMode();
};
btnSplitToggleEl.onclick = () => {
  isSplit = !isSplit;
  applyPreferences();
  if (isSplit) refreshEditorPreview();
};
btnSaveEl.onclick = () => void saveCurrentFile(false);
editorTextareaEl.addEventListener('input', () => {
  updateDirtyState();
  if (previewTimer) window.clearTimeout(previewTimer);
  previewTimer = window.setTimeout(refreshEditorPreview, 180);
});
editorTextareaEl.addEventListener('keydown', (e) => {
  if (e.key === 'Tab') {
    e.preventDefault();
    editorTextareaEl.setRangeText('  ', editorTextareaEl.selectionStart, editorTextareaEl.selectionEnd, 'end');
    updateDirtyState();
  }
});
document.querySelectorAll<HTMLButtonElement>('[data-md-action]').forEach((btn) => {
  btn.onclick = () => applyToolbarAction(btn.dataset.mdAction || '');
});
btnBackEl.onclick = () => {
  if (historyIndex <= 0) return;
  historyIndex -= 1;
  updateHistoryButtons();
  const entry = historyStack[historyIndex];
  if (entry.kind === 'home') void openHome(false);
  else if (entry.kind === 'dir' && entry.path) void openDirectory(entry.path, false);
  else if (entry.kind === 'file' && entry.path) void openFile(entry.path, entry.heading, false);
};
btnForwardEl.onclick = () => {
  if (historyIndex >= historyStack.length - 1) return;
  historyIndex += 1;
  updateHistoryButtons();
  const entry = historyStack[historyIndex];
  if (entry.kind === 'home') void openHome(false);
  else if (entry.kind === 'dir' && entry.path) void openDirectory(entry.path, false);
  else if (entry.kind === 'file' && entry.path) void openFile(entry.path, entry.heading, false);
};

$('path-form').onsubmit = (e) => {
  e.preventDefault();
  void openAnyPath(pathInputEl.value);
};

themeSelectEl.onchange = () => {
  savePreferences({ theme: themeSelectEl.value as ThemeMode });
  if (isEditing && isSplit) refreshEditorPreview();
};
patternSelectEl.onchange = () => {
  savePreferences({ pattern: patternSelectEl.value as PatternMode });
};
btnShowcaseEl.onclick = () => {
  if (showcasePath) guardDirty(() => void openFile(showcasePath));
};
$('btn-font-dec').onclick = () => savePreferences({ fontSize: Math.max(13, prefs.fontSize - 1) });
$('btn-font-inc').onclick = () => savePreferences({ fontSize: Math.min(22, prefs.fontSize + 1) });
btnWidthEl.onclick = () =>
  savePreferences({ contentWidth: prefs.contentWidth === 'wide' ? 'comfort' : 'wide' });

$('btn-search-toggle').onclick = () => {
  searchBarEl.hidden = !searchBarEl.hidden;
  if (!searchBarEl.hidden) {
    searchInputEl.focus();
    searchInputEl.select();
  } else {
    clearSearch();
  }
};
$('btn-search-close').onclick = () => {
  searchBarEl.hidden = true;
  clearSearch();
};
searchInputEl.oninput = () => performSearch(searchInputEl.value);
searchInputEl.onkeydown = (e) => {
  if (e.key === 'Escape') {
    searchBarEl.hidden = true;
    clearSearch();
  } else if (e.key === 'Enter') {
    e.preventDefault();
    if (searchHits.length === 0) return;
    searchIdx = e.shiftKey
      ? (searchIdx - 1 + searchHits.length) % searchHits.length
      : (searchIdx + 1) % searchHits.length;
    focusSearchHit();
  }
};
$('btn-search-prev').onclick = () => {
  if (searchHits.length === 0) return;
  searchIdx = (searchIdx - 1 + searchHits.length) % searchHits.length;
  focusSearchHit();
};
$('btn-search-next').onclick = () => {
  if (searchHits.length === 0) return;
  searchIdx = (searchIdx + 1) % searchHits.length;
  focusSearchHit();
};

window.addEventListener('keydown', (e) => {
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's' && isEditing) {
    e.preventDefault();
    void saveCurrentFile(false);
  } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'e' && currentFile) {
    e.preventDefault();
    if (isEditing) exitEditMode();
    else void enterEditMode();
  } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f' && !isEditing) {
    e.preventDefault();
    searchBarEl.hidden = false;
    searchInputEl.focus();
    searchInputEl.select();
  } else if (e.altKey && e.key.toLowerCase() === 'b') {
    e.preventDefault();
    savePreferences({ showSidebar: !prefs.showSidebar });
  }
});

btnAttachEl.onclick = async () => {
  if (!currentFile || !canUpdateContext) return;
  try {
    await app.updateModelContext({
      content: [
        {
          type: 'text',
          text: `当前正在阅读文档：${currentFile.path}\n标题：${currentFile.title}\n\n${currentFile.body.slice(0, 12000)}`,
          _meta: {
            'com.google.antigravity/ui': {
              label: `MD: ${currentFile.title}`,
              description: currentFile.path,
            },
          },
        },
      ],
    });
    showToast('已将当前文档附加到对话上下文');
  } catch (err) {
    showToast(`附加失败：${String(err)}`);
  }
};

btnSummarizeEl.onclick = async () => {
  if (!currentFile || !canMessage) return;
  try {
    await app.sendMessage({
      role: 'user',
      content: [
        {
          type: 'text',
          text: `请用简洁中文帮我总结这份文档的核心要点：${currentFile.path}`,
        },
      ],
    });
    showToast('已发送总结请求');
  } catch (err) {
    showToast(`发送失败：${String(err)}`);
  }
};

// 初始化 MCP App 客户端（务必在 connect() 前注册全部回调）
const app = new App({ name: 'Markdown Reader', version: '1.0.0' }, {});

function syncHostContext(ctx: ReturnType<typeof app.getHostContext>) {
  if (!ctx) return;
  if (ctx.theme) {
    applyDocumentTheme(ctx.theme);
    bodyEl.setAttribute('data-host-theme', ctx.theme);
  }
  if (ctx.styles?.variables) {
    applyHostStyleVariables(ctx.styles.variables);
  }
}

app.ontoolinput = ({ arguments: args }) => {
  const target = typeof args?.path === 'string' ? args.path : '';
  if (target) setBanner(`正在打开：${target}`);
};

app.ontoolresult = (result) => {
  handlePayload(result.structuredContent as ToolPayload | undefined);
};

app.onhostcontextchanged = (ctx) => {
  syncHostContext(ctx);
};

async function boot() {
  await app.connect();
  syncHostContext(app.getHostContext());

  const caps = app.getHostCapabilities();
  canMessage = Boolean(caps?.message);
  canUpdateContext = Boolean(caps?.updateModelContext);

  // 窄屏（如侧边栏）默认收起左侧目录树避免遮挡正文
  if (window.innerWidth < 760) {
    prefs.showSidebar = false;
  }
  applyPreferences();

  // 如果启动后未收到工具结果（例如手动打开入口），加载首页兜底
  window.setTimeout(() => {
    if (!currentFile && !currentDir && homeViewEl.innerHTML === '') {
      void openHome(false);
    }
  }, 450);
}

void boot();
