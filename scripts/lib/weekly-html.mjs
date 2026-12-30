/**
 * 每周门店证据复核：受限 HTML 解析（仅做字符串匹配，不执行任何页面内容）。
 *
 * - 只提取目录页中的白名单分店链接、分店标题/名称与闭店/搬迁类关键词命中的词本身；
 * - 不保存页面原文、不输出正文；所有字段在输出前做长度截断与控制字符清理。
 */

export const CLOSURE_KEYWORDS = Object.freeze([
  // 日文（Animate 官方公告常用）
  '閉店',
  '閉業',
  '休業',
  '営業終了',
  '営業休止',
  '移転',
  '移転のお知らせ',
  '閉店のお知らせ',
  // 中文
  '闭店',
  '撤店',
  '撤柜',
  '搬迁',
  '迁址',
  '迁至',
  '新址',
  '移店',
  '停业',
  '停止营业',
  '暂停营业',
  '歇业',
  '关门',
  '倒闭',
  // 英文
  'permanently closed',
  'temporarily closed',
  'store closed',
  'relocation',
  'relocated',
  'closure',
]);

const MAX_BRANCH_LINKS = 40;
// 目录页导航/功能页不是具体分店页：避免误抓 404 页面或浪费请求预算。
// 实测 Animate 门店目录页含 /shop/search/ 链接，需排除。
export const NON_BRANCH_SLUGS = Object.freeze(new Set([
  'search',
  'index',
  'list',
  'top',
  'news',
  'guide',
  'faq',
  'access',
  'sitemap',
]));

function decodeHtmlEntities(value) {
  return String(value)
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&nbsp;/g, ' ')
    .replace(/&#(\d{1,5});/g, (_, code) => {
      const n = Number(code);
      return n >= 32 && n <= 0x10ffff ? String.fromCodePoint(n) : ' ';
    });
}

/** 去除标签取纯文本；不保留任何脚本/样式内容。 */
export function htmlToText(html) {
  let text = String(html || '');
  text = text.replace(/<!--[\s\S]*?-->/g, ' ');
  text = text.replace(/<(script|style|noscript|template)\b[\s\S]*?<\/\1>/gi, ' ');
  text = text.replace(/<[^>]+>/g, ' ');
  return decodeHtmlEntities(text).replace(/\s+/g, ' ').trim();
}

/** 输出安全字符串：去控制字符、压缩空白、截断。 */
export function sanitizeInline(value, maxLength = 120) {
  return String(value || '')
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLength);
}

/** Markdown 安全：转义表格分隔符与反引号/尖括号等，避免破坏报告结构。 */
export function escapeMarkdownCell(value, maxLength = 120) {
  return sanitizeInline(value, maxLength)
    .replace(/\\/g, '\\')
    .replace(/\|/g, '\\|')
    .replace(/[`<>]/g, ' ')
    .trim();
}

function stripUrlNoise(raw) {
  if (typeof raw !== 'string') return null;
  let value = raw.trim().replace(/&amp;/g, '&');
  if (!value || value.length > 400) return null;
  if (/[\s\u0000-\u001f\u007f]/.test(value)) return null;
  return value;
}

/**
 * 从目录页 HTML 中提取分店链接（仅 /shop/<slug>/ 形态；相对或绝对均可）。
 * 返回去重后的绝对 URL 列表（不做白名单判断，由抓取层校验）。
 */
export function extractBranchLinks(html, directoryUrl = 'https://www.animate.co.jp/zh-sc/shop/') {
  const source = String(html || '');
  const dirUrl = new URL(directoryUrl);
  const zhScScope = dirUrl.pathname.startsWith('/zh-sc/shop/');
  const hrefs = [];
  const re = /href\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'<>]+))/gi;
  let m;
  while ((m = re.exec(source)) !== null) {
    const raw = stripUrlNoise(m[1] || m[2] || m[3] || '');
    if (raw) hrefs.push(raw);
  }
  const out = [];
  const seen = new Set();
  for (const href of hrefs) {
    if (href.startsWith('#') || href.toLowerCase().startsWith('javascript:') || href.toLowerCase().startsWith('data:')) continue;
    let resolved;
    try {
      resolved = new URL(href, directoryUrl);
    } catch {
      continue;
    }
    if (resolved.hostname.toLowerCase() !== dirUrl.hostname.toLowerCase()) continue;
    const path = resolved.pathname;
    // 只提取与目录页同一语言范围的分店链接，避免从简体中文目录误抓日本本土分店。
    if (zhScScope) {
      if (!/^\/zh-sc\/shop\/[a-z0-9][a-z0-9_-]*\/$/.test(path)) continue;
    } else if (!/^\/shop\/[a-z0-9][a-z0-9_-]*\/$/.test(path)) continue;
    if (path === '/shop/' || path === '/zh-sc/shop/') continue;
    const slug = path.replace(/^\/(?:zh-sc\/)?shop\//, '').replace(/\/$/, '').toLowerCase();
    if (NON_BRANCH_SLUGS.has(slug)) continue;
    const canonical = `https://${resolved.hostname.toLowerCase()}${path}`;
    if (seen.has(canonical)) continue;
    seen.add(canonical);
    out.push(canonical);
    if (out.length >= MAX_BRANCH_LINKS) break;
  }
  return out;
}

/** 提取页面标题（<title> 或首个 <h1>），返回安全截断字符串或 null。 */
export function extractPageTitle(html) {
  const source = String(html || '');
  const h1 = source.match(/<h1\b[^>]*>([\s\S]*?)<\/h1>/i);
  if (h1) {
    const text = sanitizeInline(htmlToText(h1[1]), 120);
    if (text) return text;
  }
  const title = source.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i);
  if (title) {
    const text = sanitizeInline(htmlToText(title[1]), 120);
    if (text) return text;
  }
  return null;
}

/**
 * 在页面可见文本中查找闭店/搬迁类关键词；只返回命中的关键词与计数，不返回上下文原文。
 * 采用包含匹配（不区分大小写）；同一页面同一关键词只记一次。
 */
export function findClosureKeywords(html, keywords = CLOSURE_KEYWORDS) {
  const text = htmlToText(html).toLowerCase();
  const hits = [];
  for (const kw of keywords) {
    const needle = String(kw).toLowerCase();
    if (!needle) continue;
    if (text.includes(needle)) hits.push(kw);
  }
  return hits;
}

/** 仅用于测试与离线 PII 预检：判断页面可见文本里是否出现明显个人信息模式。 */
export function containsPrivacyPattern(text) {
  const s = String(text || '');
  return (
    /(?<!\d)0\d{1,4}-\d{1,4}-\d{3,4}(?!\d)/.test(s) ||
    /(?<!\d)1[3-9]\d(?:[ -]?\d{4}){2}(?!\d)/.test(s) ||
    /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i.test(s)
  );
}
