import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Marked } from 'marked';
import hljs from 'highlight.js/lib/common';
import katex from 'katex';
import {
  parseFrontmatter,
  extractHeadings,
  resolveLocalImages,
  slugifyHeading,
} from '../src/markdown-utils.mjs';
import {
  STYLE_PRESETS,
  PATTERN_PRESETS,
  VALID_PATTERNS,
  resolveEffectivePattern,
} from '../src/style-presets.mjs';

const PLUGIN_ROOT = path.resolve(import.meta.dirname, '..');
const HLJS_CSS_PATH = path.join(PLUGIN_ROOT, 'node_modules', 'highlight.js', 'styles', 'github-dark.min.css');
const THEMES_CSS_PATH = path.join(PLUGIN_ROOT, 'src', 'ui', 'themes.css');
const MAX_READ_BYTES = 5 * 1024 * 1024;
const STANDALONE_STYLES = STYLE_PRESETS.filter((s) => s.id !== 'auto');
const VALID_STANDALONE_THEMES = new Set(STANDALONE_STYLES.map((s) => s.id));
const DEFAULT_PATTERN_MAP = Object.fromEntries(
  STANDALONE_STYLES.map((s) => [s.id, s.defaultPattern])
);

function escapeHtml(text) {
  return String(text ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function isSafeLinkHref(href) {
  const trimmed = String(href ?? '').trim();
  if (!trimmed) return false;
  if (trimmed.startsWith('#')) return true;
  if (/^(?:https?:|mailto:)/i.test(trimmed)) return true;
  // 拒绝其他带协议的链接（如 javascript: / vbscript: / data:）
  return !/^[a-z][a-z0-9+.-]*:/i.test(trimmed);
}

function isSafeImageSrc(src) {
  const trimmed = String(src ?? '').trim();
  if (!trimmed) return false;
  if (/^data:image\/(?:png|jpeg|jpg|webp|gif|svg\+xml);base64,/i.test(trimmed)) return true;
  if (/^https?:/i.test(trimmed)) return true;
  return !/^[a-z][a-z0-9+.-]*:/i.test(trimmed);
}

function renderFrontmatterHtml(attributes) {
  const entries = Object.entries(attributes || {});
  if (entries.length === 0) return '';
  const rows = entries
    .map(([key, val]) => {
      const valueHtml = Array.isArray(val)
        ? `<div class="mr-fm-tags">${val.map((item) => `<span class="mr-tag">${escapeHtml(item)}</span>`).join('')}</div>`
        : `<div>${escapeHtml(val)}</div>`;
      return `<div class="mr-fm-key">${escapeHtml(key)}</div>${valueHtml}`;
    })
    .join('');
  return `<details class="mr-frontmatter"><summary>文档属性</summary><div class="mr-fm-grid">${rows}</div></details>`;
}

function renderTocHtml(headings) {
  if (!headings || headings.length === 0) {
    return '<div class="toc-empty">无标题大纲</div>';
  }
  return headings
    .map(
      (h) =>
        `<a class="toc-link" data-level="${h.level}" href="#${escapeHtml(h.slug)}" title="${escapeHtml(h.text)}">${escapeHtml(h.text)}</a>`
    )
    .join('\n');
}

function buildThemeOptionsHtml(selected) {
  const basic = STANDALONE_STYLES.filter((s) => s.group === 'basic')
    .map((s) => `<option value="${s.id}"${s.id === selected ? ' selected' : ''}>${escapeHtml(s.label)}</option>`)
    .join('');
  const art = STANDALONE_STYLES.filter((s) => s.group === 'art')
    .map((s) => `<option value="${s.id}"${s.id === selected ? ' selected' : ''}>${escapeHtml(s.label)}</option>`)
    .join('');
  return `<optgroup label="基础护眼">${basic}</optgroup><optgroup label="主题风格">${art}</optgroup>`;
}

function buildPatternOptionsHtml(selected) {
  return PATTERN_PRESETS.map(
    (p) => `<option value="${p.id}"${p.id === selected ? ' selected' : ''}>${escapeHtml(p.label)}</option>`
  ).join('');
}

function renderMarkdownBody(markdown, localImages) {
  const mathTokens = [];
  const stashMath = (expr, displayMode) => {
    let rendered;
    try {
      rendered = katex.renderToString(expr.trim(), {
        displayMode,
        output: 'mathml',
        throwOnError: false,
        strict: 'ignore',
      });
    } catch {
      rendered = `<code>${escapeHtml(expr)}</code>`;
    }
    const wrapped = displayMode ? `<div class="mr-math-display">${rendered}</div>` : rendered;
    const token = `@@MRMATH${mathTokens.length}@@`;
    mathTokens.push(wrapped);
    return token;
  };

  // 先保护代码块，防止公式语法误伤代码内容
  const codeTokens = [];
  let src = String(markdown ?? '').replace(/(```[\s\S]*?```|~~~[\s\S]*?~~~|`[^`\n]+`)/g, (m) => {
    const token = `@@MRCODE${codeTokens.length}@@`;
    codeTokens.push(m);
    return token;
  });

  src = src.replace(/\$\$([\s\S]+?)\$\$/g, (_m, expr) => `\n\n${stashMath(expr, true)}\n\n`);
  src = src.replace(/(?<!\\)\$(?!\s)([^$\n]+?)(?<!\s)\$/g, (m, expr) => {
    if (/^\d+(?:[.,]\d+)?$/.test(expr.trim())) return m;
    return stashMath(expr, false);
  });

  src = src.replace(/@@MRCODE(\d+)@@/g, (_m, idx) => codeTokens[Number(idx)] ?? '');

  const slugCounts = new Map();
  const marked = new Marked({ gfm: true, breaks: false });
  marked.use({
    renderer: {
      // 转义所有原始 HTML 块，避免恶意 .md 在本地浏览器中执行脚本
      html(token) {
        return escapeHtml(token.text);
      },
      heading(token) {
        const inner = this.parser.parseInline(token.tokens);
        const plain = token.text.replace(/<[^>]+>/g, '');
        const base = slugifyHeading(plain);
        const count = slugCounts.get(base) ?? 0;
        slugCounts.set(base, count + 1);
        const slug = count === 0 ? base : `${base}-${count}`;
        return `<h${token.depth} id="${escapeHtml(slug)}">${inner}</h${token.depth}>\n`;
      },
      code(token) {
        const lang = (token.lang || '').trim().split(/\s+/)[0].toLowerCase();
        const highlighted =
          lang && hljs.getLanguage(lang)
            ? hljs.highlight(token.text, { language: lang }).value
            : hljs.highlightAuto(token.text).value;
        const langLabel = lang || 'text';
        return `<div class="mr-code-block"><div class="mr-code-head"><span>${escapeHtml(langLabel)}</span><button type="button" class="mr-copy-btn">复制</button></div><pre><code class="hljs language-${escapeHtml(langLabel)}">${highlighted}</code></pre></div>\n`;
      },
      table(token) {
        let headerCells = '';
        for (const h of token.header) headerCells += this.tablecell(h);
        const head = this.tablerow({ text: headerCells });
        let body = '';
        for (const row of token.rows) {
          let rowCells = '';
          for (const cell of row) rowCells += this.tablecell(cell);
          body += this.tablerow({ text: rowCells });
        }
        return `<div class="mr-table-wrap"><table><thead>${head}</thead>${body ? `<tbody>${body}</tbody>` : ''}</table></div>\n`;
      },
      image(token) {
        const rawHref = token.href || '';
        const resolved = localImages[rawHref] || rawHref;
        const alt = escapeHtml(token.text || '');
        if (!isSafeImageSrc(resolved)) return `<span>${alt || '[图片]'}</span>`;
        const title = token.title ? ` title="${escapeHtml(token.title)}"` : '';
        return `<img src="${escapeHtml(resolved)}" alt="${alt}"${title} loading="lazy">`;
      },
      blockquote(token) {
        const inner = this.parser.parse(token.tokens);
        const m = inner.match(
          /^<p>\s*\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\](?:<br\s*\/?>|\s*)([\s\S]*)/i
        );
        if (m) {
          const type = m[1].toLowerCase();
          const labels = {
            note: '说明 NOTE',
            tip: '提示 TIP',
            important: '重要 IMPORTANT',
            warning: '注意 WARNING',
            caution: '警告 CAUTION',
          };
          return `<div class="mr-callout mr-callout-${type}"><div class="mr-callout-title">${labels[type] || type.toUpperCase()}</div><p>${m[2]}</div>\n`;
        }
        return `<blockquote>${inner}</blockquote>\n`;
      },
      link(token) {
        const href = token.href || '';
        const label = this.parser.parseInline(token.tokens);
        if (!isSafeLinkHref(href)) return `<span>${label}</span>`;
        const isExternal = /^https?:/i.test(href);
        const extra = isExternal ? ' target="_blank" rel="noopener noreferrer"' : '';
        const title = token.title ? ` title="${escapeHtml(token.title)}"` : '';
        return `<a href="${escapeHtml(href)}"${title}${extra}>${label}</a>`;
      },
    },
  });

  let html = marked.parse(src);
  html = html.replace(/@@MRMATH(\d+)@@/g, (_m, idx) => mathTokens[Number(idx)] ?? '');
  return html;
}

/**
 * 将本地 Markdown 文档渲染为轻量、零外链、支持 9 套风格与 6 种隐形底纹的独立 HTML。
 */
export async function renderStandaloneHtml(filePath, options = {}) {
  const theme = VALID_STANDALONE_THEMES.has(options.theme) ? options.theme : 'sepia';
  const patternMode = VALID_PATTERNS.includes(options.pattern) ? options.pattern : 'style';
  const effectivePattern = resolveEffectivePattern(theme, patternMode);
  const resolved = path.resolve(filePath);
  const st = await fs.stat(resolved);
  if (!st.isFile()) throw new Error('目标不是普通文件');
  if (st.size > MAX_READ_BYTES) {
    throw new Error(`文件过大（${(st.size / 1024 / 1024).toFixed(1)} MB），超过 5 MB 上限`);
  }

  const [raw, hljsCss, themesCss] = await Promise.all([
    fs.readFile(resolved, 'utf8'),
    fs.readFile(HLJS_CSS_PATH, 'utf8'),
    fs.readFile(THEMES_CSS_PATH, 'utf8'),
  ]);
  const { attributes, body } = parseFrontmatter(raw);
  const headings = extractHeadings(body);
  const localImages = await resolveLocalImages(body, resolved);
  const h1 = headings.find((h) => h.level === 1);
  const title =
    (typeof attributes.title === 'string' && attributes.title.trim()) ||
    h1?.text ||
    path.basename(resolved, path.extname(resolved));

  const safeHljsCss = hljsCss.replace(/<\/style/gi, '<\\/style');
  const safeThemesCss = themesCss.replace(/<\/style/gi, '<\\/style');
  const safeRawSource = raw.replace(/<\/script/gi, '<\\/script');
  const downloadName = path.basename(resolved);
  const articleHtml = renderMarkdownBody(body, localImages);
  const frontmatterHtml = renderFrontmatterHtml(attributes);
  const tocHtml = renderTocHtml(headings);

  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>${escapeHtml(title)} - Markdown Reader</title>
<style>
:root{--mr-bg:#f4ecd8;--mr-surface:#ece2c9;--mr-surface-hover:#e2d5b7;--mr-text:#3b3126;--mr-muted:#70604c;--mr-border:rgba(84,62,34,.16);--mr-accent:#8c5319;--mr-accent-soft:rgba(140,83,25,.12);--mr-code-bg:rgba(84,62,34,.08);--mr-pre-bg:#2e2820;--mr-pre-text:#efe5d5;--mr-quote-bg:rgba(140,83,25,.07);--mr-font-size:16px;--mr-font-sans:"PingFang SC","Hiragino Sans GB","Microsoft YaHei","Segoe UI",system-ui,sans-serif;--mr-font-mono:"JetBrains Mono","Cascadia Code","Consolas",ui-monospace,monospace}
body[data-theme="sepia"]{--mr-bg:#f4ecd8;--mr-surface:#ece2c9;--mr-surface-hover:#e2d5b7;--mr-text:#3b3126;--mr-muted:#70604c;--mr-border:rgba(84,62,34,.16);--mr-accent:#8c5319;--mr-accent-soft:rgba(140,83,25,.12);--mr-code-bg:rgba(84,62,34,.08);--mr-pre-bg:#2e2820;--mr-pre-text:#efe5d5;--mr-quote-bg:rgba(140,83,25,.07)}
body[data-theme="soft-dark"]{--mr-bg:#1e2124;--mr-surface:#25292e;--mr-surface-hover:#2f343b;--mr-text:#d6dae0;--mr-muted:#939aa5;--mr-border:rgba(255,255,255,.1);--mr-accent:#68b8a4;--mr-accent-soft:rgba(104,184,164,.16);--mr-code-bg:rgba(255,255,255,.08);--mr-pre-bg:#16191d;--mr-pre-text:#d6dae0;--mr-quote-bg:rgba(104,184,164,.08)}
body[data-theme="light"]{--mr-bg:#fff;--mr-surface:#f7f8fa;--mr-surface-hover:#edf0f4;--mr-text:#1f2329;--mr-muted:#646a73;--mr-border:rgba(31,35,41,.1);--mr-accent:#2563eb;--mr-accent-soft:rgba(37,99,235,.1);--mr-code-bg:rgba(31,35,41,.06);--mr-pre-bg:#1e2227;--mr-pre-text:#e6e8ec;--mr-quote-bg:rgba(37,99,235,.05)}
*{box-sizing:border-box}[hidden]{display:none!important}html,body{margin:0;padding:0;min-height:100%;background:var(--mr-bg);color:var(--mr-text);font-family:var(--mr-font-sans);-webkit-font-smoothing:antialiased}
.mr-topbar{position:sticky;top:0;z-index:10;display:flex;align-items:center;justify-content:space-between;gap:12px;padding:10px 20px;background:var(--mr-surface);border-bottom:1px solid var(--mr-border);flex-wrap:wrap}
.doc-path{font-family:var(--mr-font-mono);font-size:12px;color:var(--mr-muted);word-break:break-all;flex:1;min-width:160px}
.tools{display:flex;align-items:center;gap:6px;flex-shrink:0;flex-wrap:wrap}
.btn,.sel{border:1px solid var(--mr-border);background:var(--mr-bg);color:var(--mr-text);border-radius:7px;padding:5px 8px;font-size:12px;cursor:pointer;font-family:inherit}
.btn:hover{background:var(--mr-surface-hover)}
.mr-main{min-height:calc(100vh - 50px);background:var(--mr-bg)}
.layout{display:flex;max-width:1240px;margin:0 auto;padding:24px 20px 80px;gap:28px;align-items:flex-start}
.toc{position:sticky;top:68px;width:230px;flex-shrink:0;max-height:calc(100vh - 96px);overflow-y:auto;padding-right:10px;border-right:1px solid var(--mr-border)}
.toc-title{font-size:11px;font-weight:700;letter-spacing:.05em;color:var(--mr-muted);margin-bottom:8px;padding-left:6px}
.toc-link{display:block;padding:4px 8px;border-radius:6px;color:var(--mr-muted);text-decoration:none;font-size:12.5px;line-height:1.45;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.toc-link:hover{background:var(--mr-surface);color:var(--mr-text)}.toc-link[data-level="2"]{padding-left:16px}.toc-link[data-level="3"]{padding-left:26px;font-size:12px}.toc-link[data-level="4"],.toc-link[data-level="5"],.toc-link[data-level="6"]{padding-left:36px;font-size:11.5px}
.toc-empty{font-size:12px;color:var(--mr-muted);padding:4px 8px}
.mr-prose{flex:1;min-width:0;max-width:780px;margin:0 auto;font-size:var(--mr-font-size);line-height:1.82;word-wrap:break-word}
.mr-prose h1,.mr-prose h2,.mr-prose h3,.mr-prose h4{line-height:1.35;margin:1.6em 0 .65em;scroll-margin-top:76px}
.mr-prose h1{font-size:1.85em;padding-bottom:.3em;border-bottom:1px solid var(--mr-border);margin-top:.2em}
.mr-prose h2{font-size:1.42em;padding-bottom:.22em;border-bottom:1px solid var(--mr-border)}
.mr-prose a{color:var(--mr-accent);text-decoration:none;border-bottom:1px solid var(--mr-accent-soft)}.mr-prose a:hover{border-bottom-color:var(--mr-accent)}
.mr-prose p{margin:.85em 0}.mr-prose ul,.mr-prose ol{margin:.7em 0;padding-left:1.65em}.mr-prose li{margin:.28em 0}
.mr-prose blockquote{margin:1em 0;padding:10px 16px;border-left:4px solid var(--mr-accent);background:var(--mr-quote-bg);border-radius:0 8px 8px 0}
.mr-prose blockquote>:first-child{margin-top:0}.mr-prose blockquote>:last-child{margin-bottom:0}
.mr-callout{margin:1.1em 0;padding:12px 16px;border-radius:8px;border-left:4px solid var(--mr-accent);background:var(--mr-quote-bg)}.mr-callout-title{font-weight:700;font-size:.9em;margin-bottom:4px}
.mr-callout-note{border-left-color:#3b82f6;background:rgba(59,130,246,.08)}.mr-callout-note .mr-callout-title{color:#2563eb}
.mr-callout-tip{border-left-color:#10b981;background:rgba(16,185,129,.08)}.mr-callout-tip .mr-callout-title{color:#059669}
.mr-callout-important{border-left-color:#8b5cf6;background:rgba(139,92,246,.08)}.mr-callout-important .mr-callout-title{color:#7c3aed}
.mr-callout-warning{border-left-color:#f59e0b;background:rgba(245,158,11,.1)}.mr-callout-warning .mr-callout-title{color:#d97706}
.mr-callout-caution{border-left-color:#ef4444;background:rgba(239,68,68,.08)}.mr-callout-caution .mr-callout-title{color:#dc2626}
.mr-prose code{font-family:var(--mr-font-mono);font-size:.88em;padding:2px 5px;border-radius:5px;background:var(--mr-code-bg)}
.mr-code-block{margin:1.15em 0;border-radius:10px;overflow:hidden;background:var(--mr-pre-bg);color:var(--mr-pre-text)}
.mr-code-head{display:flex;justify-content:space-between;align-items:center;padding:6px 12px;background:rgba(255,255,255,.06);font-size:11.5px;font-family:var(--mr-font-mono);color:rgba(230,232,236,.76)}
.mr-copy-btn{border:1px solid rgba(255,255,255,.22);background:transparent;color:#fff;border-radius:5px;padding:2px 8px;font-size:11px;cursor:pointer}.mr-copy-btn:hover{background:rgba(255,255,255,.14)}
.mr-code-block pre{margin:0;padding:14px 16px;overflow-x:auto;font-size:.86em;line-height:1.6;background:transparent}.mr-code-block pre code{padding:0;background:transparent;color:inherit}
.mr-table-wrap{margin:1.1em 0;overflow-x:auto;border:1px solid var(--mr-border);border-radius:8px}
.mr-prose table{width:100%;border-collapse:collapse;font-size:.92em}.mr-prose th,.mr-prose td{padding:9px 13px;border-bottom:1px solid var(--mr-border);text-align:left}.mr-prose tr:last-child td{border-bottom:none}.mr-prose th{background:var(--mr-surface);font-weight:600}
.mr-prose img{max-width:100%;height:auto;border-radius:8px;margin:.6em 0}.mr-prose hr{border:none;border-top:1px solid var(--mr-border);margin:2em 0}
.mr-math-display{margin:1em 0;overflow-x:auto;text-align:center;padding:6px 0}
.mr-frontmatter{margin-bottom:20px;padding:10px 14px;border:1px solid var(--mr-border);border-radius:9px;background:var(--mr-surface);font-size:13px}.mr-frontmatter summary{cursor:pointer;font-weight:600;color:var(--mr-muted)}
.mr-fm-grid{display:grid;grid-template-columns:max-content 1fr;gap:6px 14px;margin-top:10px}.mr-fm-key{color:var(--mr-muted);font-weight:500}.mr-fm-tags{display:flex;flex-wrap:wrap;gap:5px}.mr-tag{padding:1px 8px;border-radius:999px;background:var(--mr-accent-soft);color:var(--mr-accent);font-size:11.5px}
.mr-editor-wrap{max-width:1100px;margin:0 auto;padding:20px}.mr-editor-area{width:100%;min-height:calc(100vh - 120px);padding:16px 18px;border-radius:9px;border:1px solid var(--mr-border);background:var(--mr-surface);color:var(--mr-text);font-family:var(--mr-font-mono);font-size:13.5px;line-height:1.7;outline:none;resize:vertical}
.btn.accent{background:var(--mr-accent);color:#fff;border-color:var(--mr-accent)}
@media(max-width:860px){.toc{display:none}.layout{padding:18px 16px 64px}}
${safeThemesCss}
${safeHljsCss}
</style>
</head>
<body data-theme="${escapeHtml(theme)}" data-pattern="${escapeHtml(effectivePattern)}">
  <header class="mr-topbar">
    <div class="doc-path">${escapeHtml(resolved)}</div>
    <div class="tools">
      <select id="theme-sel" class="sel" aria-label="切换渲染风格">${buildThemeOptionsHtml(theme)}</select>
      <select id="pattern-sel" class="sel" aria-label="切换隐形底纹">${buildPatternOptionsHtml(patternMode)}</select>
      <button class="btn" id="fs-dec">A-</button>
      <button class="btn" id="fs-inc">A+</button>
      <button class="btn" id="btn-edit">✎ 编辑</button>
      <button class="btn" id="btn-copy-raw" hidden>复制源码</button>
      <button class="btn accent" id="btn-download-md" hidden>下载 .md</button>
    </div>
  </header>
  <div class="mr-main">
    <div id="read-layout" class="layout">
      <aside class="toc"><div class="toc-title">目录大纲</div>${tocHtml}</aside>
      <article class="mr-prose">${frontmatterHtml}${articleHtml}</article>
    </div>
    <div id="edit-layout" class="mr-editor-wrap" hidden>
      <textarea id="mr-editor-area" class="mr-editor-area" spellcheck="false"></textarea>
    </div>
  </div>
<script type="text/plain" id="mr-raw-source">${safeRawSource}</script>
<script>
(function(){
  var body=document.body,fs=16,defaults=${JSON.stringify(DEFAULT_PATTERN_MAP)},fname=${JSON.stringify(downloadName)};
  var ts=document.getElementById('theme-sel'),ps=document.getElementById('pattern-sel');
  var readL=document.getElementById('read-layout'),editL=document.getElementById('edit-layout');
  var ta=document.getElementById('mr-editor-area'),rawEl=document.getElementById('mr-raw-source');
  var btnEdit=document.getElementById('btn-edit'),btnCopy=document.getElementById('btn-copy-raw'),btnDl=document.getElementById('btn-download-md');
  ta.value=rawEl.textContent||'';
  var editing=false;
  function sync(){
    var t=ts.value,p=ps.value;
    body.setAttribute('data-theme',t);
    body.setAttribute('data-pattern',p==='style'?(defaults[t]||'none'):p);
  }
  ts.onchange=sync;ps.onchange=sync;
  btnEdit.onclick=function(){
    editing=!editing;
    readL.hidden=editing;editL.hidden=!editing;
    btnCopy.hidden=!editing;btnDl.hidden=!editing;
    btnEdit.textContent=editing?'👁 阅读':'✎ 编辑';
    if(editing)ta.focus();
  };
  btnCopy.onclick=function(){
    navigator.clipboard&&navigator.clipboard.writeText(ta.value).then(function(){btnCopy.textContent='已复制';setTimeout(function(){btnCopy.textContent='复制源码';},1500);});
  };
  btnDl.onclick=function(){
    var blob=new Blob([ta.value],{type:'text/markdown;charset=utf-8'});
    var a=document.createElement('a');a.href=URL.createObjectURL(blob);a.download=fname;a.click();
    setTimeout(function(){URL.revokeObjectURL(a.href);},1000);
  };
  document.getElementById('fs-dec').onclick=function(){fs=Math.max(13,fs-1);document.documentElement.style.setProperty('--mr-font-size',fs+'px');};
  document.getElementById('fs-inc').onclick=function(){fs=Math.min(22,fs+1);document.documentElement.style.setProperty('--mr-font-size',fs+'px');};
  document.querySelectorAll('.mr-copy-btn').forEach(function(btn){btn.onclick=function(){var code=btn.closest('.mr-code-block').querySelector('pre code').textContent||'';navigator.clipboard&&navigator.clipboard.writeText(code).then(function(){btn.textContent='已复制';setTimeout(function(){btn.textContent='复制';},1500);});};});
})();
</script>
</body>
</html>`;
}

function parseArgs(argv) {
  let filePath = '';
  let theme = 'sepia';
  let pattern = 'style';
  let outPath = '';
  let open = true;
  for (const arg of argv) {
    if (arg === '--no-open') open = false;
    else if (arg.startsWith('--theme=')) theme = arg.slice('--theme='.length);
    else if (arg.startsWith('--pattern=')) pattern = arg.slice('--pattern='.length);
    else if (arg.startsWith('--out=')) outPath = arg.slice('--out='.length);
    else if (!filePath) filePath = arg;
  }
  return { filePath, theme, pattern, outPath, open };
}

function openInDefaultBrowser(targetPath) {
  if (process.platform === 'win32') {
    spawn('cmd', ['/c', 'start', '', targetPath], { detached: true, stdio: 'ignore' }).unref();
  } else if (process.platform === 'darwin') {
    spawn('open', [targetPath], { detached: true, stdio: 'ignore' }).unref();
  } else {
    spawn('xdg-open', [targetPath], { detached: true, stdio: 'ignore' }).unref();
  }
}

async function runCli() {
  const { filePath, theme, pattern, outPath, open } = parseArgs(process.argv.slice(2));
  if (!filePath) {
    console.error(
      '用法：node scripts/preview-in-browser.mjs <md文件路径> [--theme=sepia|soft-dark|light|industrial|manga|cyberpunk|chinese|western|scifi] [--pattern=style|none|blueprint|halftone|circuit|ink|editorial|hexgrid] [--out=<输出HTML>] [--no-open]'
    );
    process.exit(1);
  }
  const html = await renderStandaloneHtml(filePath, { theme, pattern });
  const baseName = path.basename(filePath, path.extname(filePath)).replace(/[<>:"/\\|?*]/g, '_');
  const finalOut = outPath
    ? path.resolve(outPath)
    : path.join(os.tmpdir(), 'markdown-reader-preview', `${baseName}.html`);
  await fs.mkdir(path.dirname(finalOut), { recursive: true });
  await fs.writeFile(finalOut, html, 'utf8');
  console.log(finalOut);
  if (open) openInDefaultBrowser(finalOut);
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  runCli().catch((err) => {
    console.error(err.message || err);
    process.exit(1);
  });
}
