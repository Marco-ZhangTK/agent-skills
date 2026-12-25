import fs from 'node:fs/promises';
import path from 'node:path';
import esbuild from 'esbuild';

const PLUGIN_ROOT = path.resolve(import.meta.dirname, '..');
const UI_DIR = path.join(PLUGIN_ROOT, 'src', 'ui');
const DIST_DIR = path.join(PLUGIN_ROOT, 'dist');
const NM_DIR = path.join(PLUGIN_ROOT, 'node_modules');

async function buildKatexCss() {
  const katexDir = path.join(NM_DIR, 'katex', 'dist');
  const fontsDir = path.join(katexDir, 'fonts');
  let css = await fs.readFile(path.join(katexDir, 'katex.min.css'), 'utf8');

  // 仅内联 woff2 字体，移除多余的 woff/ttf 回退源以显著控制单文件体积
  css = css.replace(/src:\s*([^;]+);/g, (_match, srcList) => {
    const woff2Part = srcList
      .split(',')
      .map((s) => s.trim())
      .find((s) => s.includes('.woff2'));
    return woff2Part ? `src:${woff2Part};` : _match;
  });

  // 将 fonts/xxx.woff2 转为 data URI 内联
  const urlMatches = [...new Set([...css.matchAll(/url\((fonts\/[^)'"]+\.woff2)\)/g)].map((m) => m[1]))];
  for (const relPath of urlMatches) {
    const absPath = path.join(katexDir, relPath);
    const buf = await fs.readFile(absPath);
    const dataUri = `data:font/woff2;base64,${buf.toString('base64')}`;
    css = css.replaceAll(`url(${relPath})`, `url(${dataUri})`);
  }

  return css;
}

async function main() {
  await fs.mkdir(DIST_DIR, { recursive: true });

  const jsResult = await esbuild.build({
    entryPoints: [path.join(UI_DIR, 'app.ts')],
    bundle: true,
    write: false,
    format: 'iife',
    platform: 'browser',
    target: 'es2020',
    minify: true,
  });

  const bundledJs = jsResult.outputFiles[0].text.replace(/<\/script/gi, '<\\/script');

  const [template, appCss, themesCss, hljsCss, katexCss] = await Promise.all([
    fs.readFile(path.join(UI_DIR, 'template.html'), 'utf8'),
    fs.readFile(path.join(UI_DIR, 'styles.css'), 'utf8'),
    fs.readFile(path.join(UI_DIR, 'themes.css'), 'utf8'),
    fs.readFile(path.join(NM_DIR, 'highlight.js', 'styles', 'github-dark.min.css'), 'utf8'),
    buildKatexCss(),
  ]);

  const combinedCss = `${appCss}\n${themesCss}\n${hljsCss}\n${katexCss}`.replace(/<\/style/gi, '<\\/style');
  const html = template
    .replace('/*__INLINE_CSS__*/', () => combinedCss)
    .replace('/*__INLINE_JS__*/', () => bundledJs);

  // 安全自检：禁止任何外部 HTTP 脚本/样式引用
  if (/<script[^>]+src=["']https?:/i.test(html) || /<link[^>]+href=["']https?:/i.test(html)) {
    throw new Error('构建产物检测到外部 CDN 引用，已中止');
  }

  const outPath = path.join(DIST_DIR, 'app.html');
  await fs.writeFile(outPath, html, 'utf8');
  const sizeKb = (Buffer.byteLength(html, 'utf8') / 1024).toFixed(1);
  console.log(`Built ${outPath} (${sizeKb} KiB)`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
