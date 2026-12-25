/**
 * Markdown Reader 共享风格与隐形图（Watermark）注册表。
 * 同时被 MCP Server、内置阅读器 UI 与独立浏览器导出脚本复用。
 */

export const STYLE_PRESETS = [
  // 基础护眼（4 套）
  {
    id: 'auto',
    label: '跟随宿主',
    group: 'basic',
    defaultPattern: 'none',
    description: '自动同步 Antigravity 深浅色主题',
  },
  {
    id: 'sepia',
    label: '护眼暖纸',
    group: 'basic',
    defaultPattern: 'none',
    description: '柔和暖黄纸面，降低蓝光刺激',
  },
  {
    id: 'soft-dark',
    label: '柔光暗色',
    group: 'basic',
    defaultPattern: 'none',
    description: '低对比度灰黑底，适合夜间阅读',
  },
  {
    id: 'light',
    label: '纯白简洁',
    group: 'basic',
    defaultPattern: 'none',
    description: '清爽高对比白底排版',
  },
  // 主题艺术风格（6 套）
  {
    id: 'industrial',
    label: '工业风',
    group: 'art',
    defaultPattern: 'blueprint',
    description: '磨砂钢灰 + 警示橙 + 工程蓝图底纹与铆钉铭牌组件',
  },
  {
    id: 'manga',
    label: '热漫风',
    group: 'art',
    defaultPattern: 'halftone',
    description: '漫画纸白 + 浓墨黑框 + 热血朱红与网点气泡组件',
  },
  {
    id: 'cyberpunk',
    label: '赛博朋克',
    group: 'art',
    defaultPattern: 'circuit',
    description: '深空蓝黑 + 赛博青/霓虹粉 + 电路底纹与切角终端组件',
  },
  {
    id: 'chinese',
    label: '中式古风',
    group: 'art',
    defaultPattern: 'ink',
    description: '宣纸米白 + 朱砂印章 + 徽墨青黛与水墨云山底纹',
  },
  {
    id: 'western',
    label: '欧美西式',
    group: 'art',
    defaultPattern: 'editorial',
    description: '象牙书页 + 勃艮第红/鎏金 + 杂志双线与花饰组件',
  },
  {
    id: 'scifi',
    label: '科幻星际',
    group: 'art',
    defaultPattern: 'hexgrid',
    description: '星舰深蓝 + 冰蓝/量子紫 + 蜂巢星图与玻璃舱组件',
  },
];

export const PATTERN_PRESETS = [
  { id: 'style', label: '隐形图：随风格' },
  { id: 'none', label: '隐形图：关闭' },
  { id: 'blueprint', label: '底纹：工程蓝图' },
  { id: 'halftone', label: '底纹：漫画网点' },
  { id: 'circuit', label: '底纹：赛博电路' },
  { id: 'ink', label: '底纹：水墨云山' },
  { id: 'editorial', label: '底纹：古典书页' },
  { id: 'hexgrid', label: '底纹：星图蜂巢' },
];

export const VALID_THEMES = STYLE_PRESETS.map((s) => s.id);
export const VALID_PATTERNS = PATTERN_PRESETS.map((p) => p.id);

const STYLE_MAP = new Map(STYLE_PRESETS.map((s) => [s.id, s]));

/**
 * 根据当前主题与用户选择的隐形图模式，计算实际应生效的隐形底纹 ID。
 */
export function resolveEffectivePattern(theme, pattern) {
  if (!pattern || pattern === 'style') {
    return STYLE_MAP.get(theme)?.defaultPattern || 'none';
  }
  return VALID_PATTERNS.includes(pattern) ? pattern : 'none';
}
