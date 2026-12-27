#!/usr/bin/env node
/**
 * 公开来源自动发现（只读、只输出公开候选供人工审）。
 *
 * - 仅访问硬编码的可信公开端点（明日方舟官网情报中心公开页面；未发现可用 RSS）；
 * - 以及现有 data/stores 中已收录、通过受信域名白名单校验的来源 URL（按内容哈希跟踪变化）；
 * - 禁止任意 URL 参数、禁止重定向、短超时、串行限速、单次请求数量上限；
 * - 不读取 scripts/research/follow-inbox 私人收件箱 JSON，不向日志输出正文/收件箱内容；
 * - 游标文件（Actions cache）记录已见链接、内容哈希与最近检查时间，默认 6 小时增量；
 * - 不写仓库数据、不提交、不发布、不建 Issue/PR。
 *
 * 运行：
 *   node scripts/research/follow.mjs --cursor .follow-cursor/state.json \
 *     --output "$RUNNER_TEMP/source-follow-candidates.json" --min-interval-hours 6 --max-store-urls 5
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadData, writeJson, sha256, scanObjectForPrivacy } from '../lib/io.mjs';
import { canonicalizeUrl, validatePublicSourceUrl } from './source-follow.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_ROOT = path.resolve(HERE, '../..');

// 仅硬编码可信端点；CLI 不接受任意 URL。
export const OFFICIAL_ENDPOINTS = [
  {
    id: 'arknights-official-news',
    url: 'https://ak.hypergryph.com/news',
    host: 'ak.hypergryph.com',
    maxBytes: 1024 * 1024,
    timeoutMs: 8000,
    keywords: [
      '通行认证',
      '线下',
      '周边',
      '快闪',
      '联动',
      '门店',
      '预售',
      '复刻',
      '谷子',
      '谷店',
      '盲盒',
      '亚克力',
    ],
  },
];

export const DEFAULTS = {
  timeoutMs: 8000,
  maxBytes: 1024 * 1024,
  minIntervalMs: 1500,
  maxStoreUrls: 5,
  minIntervalHours: 6,
};

export function matchKeywords(text, keywords) {
  const haystack = String(text || '').toLowerCase();
  if (!haystack) return [];
  return keywords.filter((kw) => haystack.includes(String(kw).toLowerCase()));
}

function decodeHtmlEntities(value) {
  return String(value)
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'");
}

/**
 * 解析官网情报中心页面内嵌的 LATEST.list（无 RSS，robots.txt 404）。
 * 返回 [{ id, title, url, published_at, brief }]；解析失败返回 []。
 */
export function parseOfficialNews(html) {
  const text = String(html || '').replace(/\\"/g, '"');
  const marker = '"LATEST":{"list":[';
  const markerIndex = text.indexOf(marker);
  if (markerIndex < 0) return [];
  const start = text.indexOf('[', markerIndex);
  if (start < 0) return [];
  let depth = 0;
  let inString = false;
  let escaped = false;
  let end = -1;
  for (let i = start; i < text.length; i++) {
    const ch = text[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
    } else if (ch === '"') {
      inString = true;
    } else if (ch === '[') {
      depth++;
    } else if (ch === ']') {
      depth--;
      if (depth === 0) {
        end = i;
        break;
      }
    }
  }
  if (end < 0) return [];
  let list;
  try {
    list = JSON.parse(text.slice(start, end + 1));
  } catch {
    return [];
  }
  if (!Array.isArray(list)) return [];
  const out = [];
  const seen = new Set();
  for (const item of list) {
    if (!item || typeof item.cid !== 'string' || !/^\d+$/.test(item.cid)) continue;
    if (typeof item.title !== 'string' || !item.title.trim()) continue;
    const url = `https://ak.hypergryph.com/news/${item.cid}`;
    if (seen.has(url)) continue;
    seen.add(url);
    const ts = Number(item.displayTime);
    const published_at =
      Number.isFinite(ts) && ts > 0 ? new Date(ts * 1000).toISOString().slice(0, 10) : null;
    out.push({
      id: item.cid,
      title: decodeHtmlEntities(item.title.trim()).slice(0, 200),
      url,
      published_at,
      brief: typeof item.brief === 'string' ? decodeHtmlEntities(item.brief).slice(0, 1000) : '',
    });
  }
  return out;
}

async function readLimited(res, maxBytes) {
  if (!res.body || typeof res.body.getReader !== 'function') {
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length > maxBytes) throw new Error('响应超过大小上限');
    return buf;
  }
  const reader = res.body.getReader();
  const chunks = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > maxBytes) {
      await reader.cancel().catch(() => {});
      throw new Error('响应超过大小上限');
    }
    chunks.push(Buffer.from(value));
  }
  return Buffer.concat(chunks);
}

/**
 * 只读抓取：禁止重定向、仅 200、短超时、限制响应大小。
 * 返回 { ok, body, hash } 或 { ok:false, reason }；reason 不包含正文。
 */
export async function fetchPublicPage(url, options = {}) {
  const fetchImpl = options.fetchImpl || globalThis.fetch;
  const timeoutMs = options.timeoutMs || DEFAULTS.timeoutMs;
  const maxBytes = options.maxBytes || DEFAULTS.maxBytes;
  if (typeof fetchImpl !== 'function') return { ok: false, reason: 'fetch 不可用' };
  try {
    const res = await fetchImpl(url, {
      method: 'GET',
      redirect: 'manual',
      signal: AbortSignal.timeout(timeoutMs),
      headers: {
        'User-Agent': 'arkmap-source-follow/0.1 (+https://github.com/shendeguize/arkmap)',
        Accept: 'text/html,application/xhtml+xml,application/json;q=0.9,*/*;q=0.5',
      },
    });
    if (res.status >= 300 && res.status < 400) {
      return { ok: false, reason: `redirect rejected (${res.status})` };
    }
    if (res.status !== 200) return { ok: false, reason: `HTTP ${res.status}` };
    const body = await readLimited(res, maxBytes);
    return { ok: true, body, hash: sha256(body) };
  } catch (err) {
    const name = err && err.name ? err.name : '';
    if (name === 'TimeoutError' || name === 'AbortError') {
      return { ok: false, reason: `timeout after ${timeoutMs}ms` };
    }
    const message = String((err && err.message) || err || '');
    if (message.includes('超过大小上限')) return { ok: false, reason: '响应超过大小上限' };
    return { ok: false, reason: '网络请求失败' };
  }
}

function loadCursor(cursorPath) {
  if (!cursorPath || !fs.existsSync(cursorPath)) {
    return { version: 1, updated_at: null, sources: {} };
  }
  const parsed = JSON.parse(fs.readFileSync(cursorPath, 'utf8'));
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('游标文件格式非法');
  }
  return {
    version: 1,
    updated_at: parsed.updated_at || null,
    sources: parsed.sources && typeof parsed.sources === 'object' && !Array.isArray(parsed.sources)
      ? parsed.sources
      : {},
  };
}

function collectExistingUrls(data) {
  const urls = new Set();
  const add = (raw) => {
    if (!raw) return;
    const canonical = canonicalizeUrl(raw);
    if (canonical) urls.add(canonical);
  };
  for (const store of data.stores) for (const s of store.sources || []) add(s.url);
  for (const box of data.boxes) for (const s of box.sources || []) add(s.url);
  for (const obs of data.observations) add(obs.source_url);
  return urls;
}

function collectStoreSourceUrls(data) {
  const urls = new Set();
  for (const store of data.stores) {
    for (const source of store.sources || []) {
      const check = validatePublicSourceUrl(source.url);
      if (check.ok) urls.add(check.url);
    }
  }
  return [...urls].sort();
}

function withinInterval(lastCheckedAt, now, minIntervalHours) {
  if (!minIntervalHours || minIntervalHours <= 0 || !lastCheckedAt) return false;
  const last = Date.parse(lastCheckedAt);
  if (!Number.isFinite(last)) return false;
  return now.getTime() - last < minIntervalHours * 3600 * 1000;
}

/**
 * 运行一次发现。默认仅使用硬编码端点；fetchImpl/endpoints 仅用于离线测试注入。
 */
export async function runDiscovery(options = {}) {
  const root = path.resolve(options.root || DEFAULT_ROOT);
  const now = options.now instanceof Date ? options.now : new Date(options.now || Date.now());
  const cursorPath = options.cursorPath ? path.resolve(options.cursorPath) : null;
  const outputPath = options.outputPath ? path.resolve(options.outputPath) : null;
  const fetchImpl = options.fetchImpl || globalThis.fetch;
  const minIntervalMs =
    options.minIntervalMs === undefined ? DEFAULTS.minIntervalMs : Number(options.minIntervalMs);
  const maxStoreUrls =
    options.maxStoreUrls === undefined ? DEFAULTS.maxStoreUrls : Number(options.maxStoreUrls);
  const minIntervalHours =
    options.minIntervalHours === undefined
      ? DEFAULTS.minIntervalHours
      : Number(options.minIntervalHours);
  const timeoutMs = options.timeoutMs || DEFAULTS.timeoutMs;
  const maxBytes = options.maxBytes || DEFAULTS.maxBytes;
  const includeOfficial = options.includeOfficial !== false;
  const includeStoreUrls = options.includeStoreUrls !== false;
  const endpoints = Array.isArray(options.endpoints) ? options.endpoints : OFFICIAL_ENDPOINTS;

  const data = loadData(root);
  const existingUrls = collectExistingUrls(data);
  const cursor = loadCursor(cursorPath);
  const report = {
    generated_at: now.toISOString(),
    mode: 'discover',
    requests: 0,
    candidates: [],
    changes: [],
    skipped: [],
    errors: [],
  };

  let lastRequestAt = 0;
  async function throttledFetch(url, extra) {
    if (lastRequestAt && minIntervalMs > 0) {
      const wait = minIntervalMs - (Date.now() - lastRequestAt);
      if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
    }
    lastRequestAt = Date.now();
    report.requests += 1;
    return fetchPublicPage(url, { fetchImpl, timeoutMs, maxBytes, ...extra });
  }

  if (includeOfficial) {
    for (const endpoint of endpoints) {
      const prev = cursor.sources[endpoint.id] || {};
      if (withinInterval(prev.last_checked_at, now, minIntervalHours)) {
        report.skipped.push({ source: endpoint.id, reason: 'min_interval_hours' });
        continue;
      }
      const result = await throttledFetch(endpoint.url, {});
      if (!result.ok) {
        report.errors.push({ source: endpoint.id, url: endpoint.url, reason: result.reason });
        cursor.sources[endpoint.id] = {
          ...prev,
          url: endpoint.url,
          last_checked_at: now.toISOString(),
          last_status: 'error',
        };
        continue;
      }
      const items = parseOfficialNews(result.body.toString('utf8'));
      const seenItems = { ...(prev.items || {}) };
      const changedContent = Boolean(prev.content_hash && prev.content_hash !== result.hash);
      for (const item of items) {
        const matched = matchKeywords(`${item.title} ${item.brief}`, endpoint.keywords || []);
        if (matched.length === 0) continue;
        const canonical = canonicalizeUrl(item.url);
        if (!canonical) continue;
        if (existingUrls.has(canonical)) continue;
        const titleHash = sha256(item.title);
        const previousTitleHash = seenItems[canonical];
        if (previousTitleHash && previousTitleHash === titleHash) continue;
        const candidate = {
          source: endpoint.id,
          url: canonical,
          title: item.title,
          published_at: item.published_at,
          matched_keywords: matched,
          change: previousTitleHash ? 'title_changed' : 'new',
          first_seen: !previousTitleHash,
        };
        if (scanObjectForPrivacy({ title: candidate.title }).length > 0) continue;
        report.candidates.push(candidate);
        seenItems[canonical] = titleHash;
      }
      cursor.sources[endpoint.id] = {
        url: endpoint.url,
        last_checked_at: now.toISOString(),
        last_status: 'ok',
        content_hash: result.hash,
        content_changed: changedContent,
        items: seenItems,
      };
    }
  }

  if (includeStoreUrls && maxStoreUrls > 0) {
    const allUrls = collectStoreSourceUrls(data);
    const ordered = allUrls.sort((a, b) => {
      const ta = cursor.sources[`store:${a}`]?.last_checked_at || '';
      const tb = cursor.sources[`store:${b}`]?.last_checked_at || '';
      if (ta !== tb) return ta < tb ? -1 : 1;
      return a.localeCompare(b);
    });
    let processed = 0;
    for (const url of ordered) {
      if (processed >= maxStoreUrls) break;
      const key = `store:${url}`;
      const prev = cursor.sources[key] || {};
      if (withinInterval(prev.last_checked_at, now, minIntervalHours)) {
        report.skipped.push({ source: key, reason: 'min_interval_hours' });
        continue;
      }
      processed += 1;
      const result = await throttledFetch(url, {});
      if (!result.ok) {
        report.errors.push({ source: key, url, reason: result.reason });
        cursor.sources[key] = {
          url,
          last_checked_at: now.toISOString(),
          last_status: 'error',
          ...(prev.content_hash ? { content_hash: prev.content_hash } : {}),
        };
        continue;
      }
      const status = !prev.content_hash
        ? 'new'
        : prev.content_hash === result.hash
          ? 'unchanged'
          : 'changed';
      report.changes.push({
        url,
        status,
        content_hash: result.hash.slice(0, 12),
        previous_hash: prev.content_hash ? prev.content_hash.slice(0, 12) : null,
        checked_at: now.toISOString(),
      });
      cursor.sources[key] = {
        url,
        last_checked_at: now.toISOString(),
        last_status: 'ok',
        content_hash: result.hash,
      };
    }
  }

  cursor.updated_at = now.toISOString();
  if (cursorPath) {
    fs.mkdirSync(path.dirname(cursorPath), { recursive: true });
    writeJson(cursorPath, cursor);
  }
  if (outputPath) {
    fs.mkdirSync(path.dirname(outputPath), { recursive: true });
    writeJson(outputPath, {
      generated_at: report.generated_at,
      candidates: report.candidates,
      changes: report.changes,
      errors: report.errors,
      skipped: report.skipped,
    });
  }
  return report;
}

function parseArgs(argv) {
  const args = {
    root: DEFAULT_ROOT,
    cursor: null,
    output: null,
    minIntervalHours: DEFAULTS.minIntervalHours,
    minIntervalMs: DEFAULTS.minIntervalMs,
    maxStoreUrls: DEFAULTS.maxStoreUrls,
    includeOfficial: true,
    includeStoreUrls: true,
    now: null,
  };
  const num = (name, value) => {
    const n = Number(value);
    if (!Number.isFinite(n) || n < 0) throw new Error(`${name} 必须是非负数字`);
    return n;
  };
  for (let i = 2; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--root') args.root = argv[++i];
    else if (arg === '--cursor') args.cursor = argv[++i];
    else if (arg === '--output') args.output = argv[++i];
    else if (arg === '--min-interval-hours') args.minIntervalHours = num(arg, argv[++i]);
    else if (arg === '--min-interval-ms') args.minIntervalMs = num(arg, argv[++i]);
    else if (arg === '--max-store-urls') args.maxStoreUrls = num(arg, argv[++i]);
    else if (arg === '--no-store-urls') args.includeStoreUrls = false;
    else if (arg === '--no-official') args.includeOfficial = false;
    else if (arg === '--now') args.now = argv[++i];
    else throw new Error(`未知参数: ${arg}`);
  }
  return args;
}

async function main() {
  const args = parseArgs(process.argv);
  const root = path.resolve(args.root);
  const cursorPath = args.cursor ? path.resolve(args.cursor) : path.join(root, '.follow-cursor/state.json');
  const outputPath = args.output ? path.resolve(args.output) : null;
  const report = await runDiscovery({
    root,
    cursorPath,
    outputPath,
    minIntervalHours: args.minIntervalHours,
    minIntervalMs: args.minIntervalMs,
    maxStoreUrls: args.maxStoreUrls,
    includeOfficial: args.includeOfficial,
    includeStoreUrls: args.includeStoreUrls,
    now: args.now ? new Date(args.now) : new Date(),
  });
  console.error(
    `follow discover: requests=${report.requests} candidates=${report.candidates.length} changes=${report.changes.length} skipped=${report.skipped.length} errors=${report.errors.length}`
  );
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((err) => {
    console.error(String(err && err.message ? err.message : err));
    process.exit(1);
  });
}
