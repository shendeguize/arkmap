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
import {
  canonicalizeUrl,
  isManualOnlyHost,
  validatePublicSourceUrl,
} from './source-follow.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_ROOT = path.resolve(HERE, '../..');

// 需要上下文约束的关键词：避免交通通行证、其他 IP 周边/盲盒等泛匹配。
const CONTEXT_ARKNIGHTS_TERMS = [
  '明日方舟',
  '舟游',
  'arknights',
  'mrfz',
  '通行认证',
  '干员',
  '罗德岛',
  '朝陇山',
  '怪奇梦魇',
  '鹰角',
  'hypergryph',
];
const CONTEXT_OTHER_IP_TERMS = [
  '原神',
  '崩坏',
  '星穹铁道',
  '星铁',
  '绝区零',
  '鸣潮',
  '王者荣耀',
  '和平精英',
  '第五人格',
  '英雄联盟',
  '初音未来',
  '初音',
  '宝可梦',
  '名侦探柯南',
  '柯南',
  '排球少年',
  'chiikawa',
  '吉伊卡哇',
  '三丽鸥',
  '迪士尼',
  '奥特曼',
  '龙珠',
  '火影忍者',
  '海贼王',
  '航海王',
  '咒术回战',
  '鬼灭之刃',
  '蛋仔派对',
  '光与夜之恋',
  '恋与深空',
  '未定事件簿',
  '无限暖暖',
  '赛马娘',
  'fate',
  'fgo',
  'hololive',
  '线条小狗',
  '蜡笔小新',
  '哆啦a梦',
  'jojo',
  '世界计划',
  'pjsk',
  '偶像梦幻祭',
  '间谍过家家',
  '孤独摇滚',
  '迷宫饭',
  '蓝色监狱',
  '药屋少女',
  '米哈游',
  'mihoyo',
  '叠纸',
  '库洛',
  '终末地',
  '泡姆',
  '来自星尘',
  '其他ip',
  'other ip',
  '某ip',
  '别的ip',
];
const CONTEXT_NON_MERCH_TERMS = [
  '交通',
  '电子',
  '出入境',
  '驾驶',
  '护照',
  '签证',
  '边境',
  '海关',
  '高速',
  'etc',
  '通行费',
  '办理',
  '申请',
  '换发',
  '补办',
  '年检',
  '违章',
  '考试',
  '题库',
  '科目',
];
const CONTEXT_MERCH_TERMS = [
  '再贩',
  '再版',
  '现货',
  '上架',
  '开售',
  '发售',
  '到货',
  '到店',
  '上市',
  '上线',
  '预告',
  '周边',
  '盲盒',
  '亚克力',
  '挂件',
  '谷子',
  '新品',
  '补货',
  '复刻',
];

function escapeRegExp(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function alternation(terms) {
  return terms.map(escapeRegExp).join('|');
}

const ARKNIGHTS_CONTEXT = alternation(CONTEXT_ARKNIGHTS_TERMS);
const OTHER_IP_CONTEXT = alternation(CONTEXT_OTHER_IP_TERMS);
const NON_MERCH_CONTEXT = alternation(CONTEXT_NON_MERCH_TERMS);
const MERCH_CONTEXT = alternation(CONTEXT_MERCH_TERMS);
// 盒号如 44.0 / 54.0（也兼容不带 .0 的写法），拒绝 44.5 这类小数误命中。
const PASS_BOX = '(?:\\d{1,3}\\.0(?!\\d)|\\d{1,3}(?![\\d.]))';
const PASS_WITH_BOX = `通行证\\s*${PASS_BOX}`;
const NO_OTHER_IP = `(?![\\s\\S]*(?:${OTHER_IP_CONTEXT}))`;
const NO_OTHER_IP_OR_NON_MERCH = `(?![\\s\\S]*(?:${OTHER_IP_CONTEXT}|${NON_MERCH_CONTEXT}))`;
const GENERIC_RESELL_CONTEXT = `${PASS_WITH_BOX}|通行认证|周边|盲盒|亚克力|谷子|模型|手办|figur|挂件|新品|补货`;

function buildPassPattern() {
  return new RegExp(
    `(?:${ARKNIGHTS_CONTEXT})[^。；;\\n]{0,20}${PASS_WITH_BOX}` +
      `|${PASS_WITH_BOX}[^。；;\\n]{0,20}(?:${ARKNIGHTS_CONTEXT})` +
      `|^${NO_OTHER_IP_OR_NON_MERCH}[^。；;\\n]*${PASS_WITH_BOX}[^。；;\\n]{0,20}(?:${MERCH_CONTEXT})` +
      `|^${NO_OTHER_IP_OR_NON_MERCH}[^。；;\\n]{0,20}(?:${MERCH_CONTEXT})[^。；;\\n]{0,20}${PASS_WITH_BOX}` +
      `|^${NO_OTHER_IP_OR_NON_MERCH}[\\s\\S]*${PASS_WITH_BOX}`
  );
}

function buildResellPattern(term) {
  return new RegExp(
    `(?:${ARKNIGHTS_CONTEXT})[^。；;\\n]{0,20}${term}` +
      `|${term}[^。；;\\n]{0,20}(?:${ARKNIGHTS_CONTEXT})` +
      `|^${NO_OTHER_IP}[^。；;\\n]{0,20}(?:${GENERIC_RESELL_CONTEXT})[^。；;\\n]{0,20}${term}` +
      `|^${NO_OTHER_IP}${term}[^。；;\\n]{0,20}(?:${GENERIC_RESELL_CONTEXT})`
  );
}

function buildGenericMerchPattern(term) {
  return new RegExp(
    `(?:${ARKNIGHTS_CONTEXT})[^。；;\\n]{0,20}${term}` +
      `|${term}[^。；;\\n]{0,20}(?:${ARKNIGHTS_CONTEXT})` +
      `|^${NO_OTHER_IP}[\\s\\S]*${term}`
  );
}

// 官网情报中心同时发布游戏内活动/卡池复刻（含虚拟商店补货）与线下商品复刻。
// 仅凭“复刻”会误收纯游戏活动，因此结合标题/brief 上下文：出现游戏内活动语境
// 且没有明确实体商品/线下语境时不命中；混合公告若含线下/周边等实体线索则保留。
const OFFICIAL_GAME_ACTIVITY_CONTEXT = alternation([
  '制作组通讯',
  '活动预告',
  '活动即将开启',
  '活动开启',
  '复刻活动',
  '活动复刻',
  '限时活动',
  '限时寻访',
  '寻访',
  '卡池',
  '抽卡',
  '主线',
  '剧情',
  '关卡',
  '作战',
  '登录活动',
  '签到',
  '危机合约',
  '集成战略',
  '肉鸽',
  '矢量突破',
  '游戏内',
  '游戏商店',
  '虚拟商店',
  '礼包',
  '时装',
  '皮肤',
  '家具',
  '模组',
  'sidestory',
  'side story',
]);
const OFFICIAL_PHYSICAL_MERCH_CONTEXT = alternation([
  '周边',
  '实体',
  '线下',
  '门店',
  '快闪',
  '到店',
  '开售',
  '发售',
  '预售',
  '再贩',
  '再版',
  '现货',
  '到货',
  '亚克力',
  '挂件',
  '盲盒',
  '谷子',
  '手办',
  '模型',
  '立牌',
  '徽章',
  '吧唧',
  '毛绒',
  '朝陇山',
  '旗舰店',
  '官方商城',
  '通行认证',
  '通行证',
]);

function buildRerunPattern() {
  // 游戏内活动语境且没有实体商品/线下语境时拒绝；实体复刻与混合公告保留。
  const notPureGameActivity = `^${NO_OTHER_IP}(?!(?=[\\s\\S]*(?:${OFFICIAL_GAME_ACTIVITY_CONTEXT}))(?![\\s\\S]*(?:${OFFICIAL_PHYSICAL_MERCH_CONTEXT})))`;
  return new RegExp(`${notPureGameActivity}[\\s\\S]*复刻`);
}

// 仅硬编码可信端点；CLI 不接受任意 URL。
export const OFFICIAL_ENDPOINTS = [
  {
    id: 'arknights-official-news',
    url: 'https://ak.hypergryph.com/news',
    host: 'ak.hypergryph.com',
    maxBytes: 1024 * 1024,
    timeoutMs: 8000,
    keywords: ['通行认证'],
    // 需要上下文约束的关键词：通行证(避免交通证件)、再贩/再版(避免无关图书再版)、
    // 复刻(区分游戏内活动复刻与线下商品复刻)、周边/盲盒等商品与活动词仅在无其他 IP
    // 或带明日方舟上下文时命中。
    contextualKeywords: [
      { keyword: '线下', pattern: buildGenericMerchPattern('线下') },
      { keyword: '周边', pattern: buildGenericMerchPattern('周边') },
      { keyword: '快闪', pattern: buildGenericMerchPattern('快闪') },
      { keyword: '联动', pattern: buildGenericMerchPattern('联动') },
      { keyword: '门店', pattern: buildGenericMerchPattern('门店') },
      { keyword: '预售', pattern: buildGenericMerchPattern('预售') },
      { keyword: '复刻', pattern: buildRerunPattern() },
      { keyword: '谷子', pattern: buildGenericMerchPattern('谷子') },
      { keyword: '谷店', pattern: buildGenericMerchPattern('谷店') },
      { keyword: '盲盒', pattern: buildGenericMerchPattern('盲盒') },
      { keyword: '亚克力', pattern: buildGenericMerchPattern('亚克力') },
      { keyword: '通行证', pattern: buildPassPattern() },
      { keyword: '再贩', pattern: buildResellPattern('再贩') },
      { keyword: '再版', pattern: buildResellPattern('再版') },
    ],
  },
];

export const DEFAULTS = {
  timeoutMs: 8000,
  maxBytes: 1024 * 1024,
  minIntervalMs: 1500,
  maxStoreUrls: 20,
  minIntervalHours: 6,
  minIntervalToleranceMinutes: 60,
};

export function matchKeywords(text, keywords, contextualKeywords = []) {
  const haystack = String(text || '').toLowerCase();
  if (!haystack) return [];
  const matched = keywords.filter((kw) => haystack.includes(String(kw).toLowerCase()));
  for (const entry of contextualKeywords || []) {
    if (!entry || !entry.keyword || !(entry.pattern instanceof RegExp)) continue;
    if (entry.pattern.test(haystack) && !matched.includes(entry.keyword)) matched.push(entry.keyword);
  }
  return matched;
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
  let parsedUrl = null;
  try {
    parsedUrl = new URL(url);
  } catch {
    return { ok: false, reason: '非法 URL' };
  }
  if (isManualOnlyHost(parsedUrl.hostname)) {
    return { ok: false, reason: 'manual_only_platform' };
  }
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

const DEFAULT_MANIFEST = path.join('scripts/research/follow-sources.json');

function loadFollowManifest(root, manifestPath) {
  const file = manifestPath ? path.resolve(manifestPath) : path.join(root, DEFAULT_MANIFEST);
  if (!fs.existsSync(file)) return { version: 1, sources: [] };
  const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('跟进清单格式非法');
  }
  const sources = Array.isArray(parsed.sources) ? parsed.sources : [];
  return { ...parsed, sources };
}

function gateManifestEntry(entry) {
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return 'invalid_entry';
  if (entry.restricted === true || entry.status === 'restricted') return 'restricted_account';
  if (entry.status !== 'verified') return 'unverified_account';
  if (entry.auto_fetch !== true) return 'manual_only';
  if (!entry.reviewed_at || !entry.reviewer || !entry.evidence_url) return 'missing_review';
  return null;
}

function manifestCoverage(sources) {
  const counts = { total: sources.length, verified: 0, unverified: 0, restricted: 0 };
  for (const entry of sources) {
    if (!entry || typeof entry !== 'object') continue;
    if (entry.restricted === true || entry.status === 'restricted') counts.restricted += 1;
    else if (entry.status === 'verified') counts.verified += 1;
    else counts.unverified += 1;
  }
  return counts;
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
      let parsed = null;
      try {
        parsed = new URL(source.url);
      } catch {
        continue;
      }
      if (isManualOnlyHost(parsed.hostname)) continue;
      const check = validatePublicSourceUrl(source.url);
      if (check.ok) urls.add(check.url);
    }
  }
  return [...urls].sort();
}

// 仅人工复核平台（不自动抓取）：单独统计，供摘要展示人工渠道范围。
function collectManualOnlyStoreUrls(data) {
  const urls = new Set();
  for (const store of data.stores) {
    for (const source of store.sources || []) {
      let parsed = null;
      try {
        parsed = new URL(source.url);
      } catch {
        continue;
      }
      if (!isManualOnlyHost(parsed.hostname)) continue;
      urls.add(canonicalizeUrl(source.url) || source.url);
    }
  }
  return [...urls].sort();
}

/**
 * 是否处于最小检查间隔内。toleranceMinutes 为定时任务相邻运行的延迟容差
 * （例如 6h cron 因调度延迟导致两次运行仅间隔 5h20m，不应跳过），
 * 容差最多为间隔的一半，避免把间隔缩短到失控。
 */
export function withinInterval(lastCheckedAt, now, minIntervalHours, toleranceMinutes = 0) {
  if (!minIntervalHours || minIntervalHours <= 0 || !lastCheckedAt) return false;
  const last = Date.parse(lastCheckedAt);
  if (!Number.isFinite(last)) return false;
  const minMs = minIntervalHours * 3600 * 1000;
  const tolRaw = Number(toleranceMinutes);
  const tolMs = Math.min(Number.isFinite(tolRaw) && tolRaw > 0 ? tolRaw * 60 * 1000 : 0, minMs / 2);
  return now.getTime() - last < minMs - tolMs;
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
  const minIntervalToleranceMinutes =
    options.minIntervalToleranceMinutes === undefined
      ? DEFAULTS.minIntervalToleranceMinutes
      : Number(options.minIntervalToleranceMinutes);
  const intervalTolerance = Number.isFinite(minIntervalToleranceMinutes)
    ? Math.max(0, minIntervalToleranceMinutes)
    : DEFAULTS.minIntervalToleranceMinutes;
  const timeoutMs = options.timeoutMs || DEFAULTS.timeoutMs;
  const maxBytes = options.maxBytes || DEFAULTS.maxBytes;
  const includeOfficial = options.includeOfficial !== false;
  const includeStoreUrls = options.includeStoreUrls !== false;
  const baseEndpoints = Array.isArray(options.endpoints) ? options.endpoints : OFFICIAL_ENDPOINTS;
  const manifest = loadFollowManifest(root, options.manifestPath);
  const manifestById = new Map(
    manifest.sources
      .filter((entry) => entry && typeof entry === 'object' && typeof entry.id === 'string')
      .map((entry) => [entry.id, entry])
  );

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
    restricted: [],
    coverage: null,
    manual_channels: null,
    config: {
      min_interval_hours: minIntervalHours,
      min_interval_tolerance_minutes: intervalTolerance,
    },
  };
  const manifestSkips = [];
  const endpoints = [];
  const seenEndpointIds = new Set();
  for (const endpoint of baseEndpoints) {
    let endpointHost = '';
    try {
      endpointHost = new URL(endpoint.url).hostname;
    } catch {
      endpointHost = '';
    }
    if (isManualOnlyHost(endpointHost)) {
      manifestSkips.push({ source: `manifest:${endpoint.id}`, reason: 'manual_only_platform' });
      continue;
    }
    const entry = manifestById.get(endpoint.id);
    if (entry) {
      const gate = gateManifestEntry(entry);
      if (gate) {
        manifestSkips.push({ source: `manifest:${endpoint.id}`, reason: gate });
        continue;
      }
      if (entry.url && canonicalizeUrl(entry.url) !== canonicalizeUrl(endpoint.url)) {
        manifestSkips.push({ source: `manifest:${endpoint.id}`, reason: 'manifest_url_mismatch' });
        continue;
      }
    }
    endpoints.push(endpoint);
    seenEndpointIds.add(endpoint.id);
  }
  for (const entry of manifest.sources) {
    if (!entry || typeof entry !== 'object' || typeof entry.id !== 'string') continue;
    if (seenEndpointIds.has(entry.id)) continue;
    const gate = gateManifestEntry(entry);
    if (gate) {
      manifestSkips.push({ source: `manifest:${entry.id}`, reason: gate });
      continue;
    }
    const check = validatePublicSourceUrl(entry.url);
    if (!check.ok) {
      manifestSkips.push({ source: `manifest:${entry.id}`, reason: 'untrusted_host' });
      continue;
    }
    if (isManualOnlyHost(new URL(check.url).hostname)) {
      manifestSkips.push({ source: `manifest:${entry.id}`, reason: 'manual_only_platform' });
      continue;
    }
    if (endpoints.some((endpoint) => canonicalizeUrl(endpoint.url) === check.url)) {
      manifestSkips.push({ source: `manifest:${entry.id}`, reason: 'duplicate_url' });
      continue;
    }
    endpoints.push({
      id: entry.id,
      url: check.url,
      host: new URL(check.url).hostname,
      maxBytes: DEFAULTS.maxBytes,
      timeoutMs: DEFAULTS.timeoutMs,
      keywords:
        Array.isArray(entry.keywords) && entry.keywords.length > 0
          ? entry.keywords
          : OFFICIAL_ENDPOINTS[0].keywords,
      contextualKeywords: OFFICIAL_ENDPOINTS[0].contextualKeywords,
    });
    seenEndpointIds.add(entry.id);
  }
  for (const skip of manifestSkips) report.skipped.push(skip);
  let officialOk = 0;
  let officialError = 0;
  let officialSkipped = manifestSkips.filter((s) => s.source.startsWith('manifest:')).length;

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
      if (withinInterval(prev.last_checked_at, now, minIntervalHours, intervalTolerance)) {
        report.skipped.push({ source: endpoint.id, reason: 'min_interval_hours' });
        officialSkipped += 1;
        continue;
      }
      const result = await throttledFetch(endpoint.url, {});
      if (!result.ok) {
        officialError += 1;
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
        const matched = matchKeywords(
          `${item.title} ${item.brief}`,
          endpoint.keywords || [],
          endpoint.contextualKeywords || []
        );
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
      officialOk += 1;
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

  const allStoreUrls = collectStoreSourceUrls(data);
  const storeFetchedThisRun = new Set();
  if (includeStoreUrls && maxStoreUrls > 0) {
    // 先最久未查：last_checked_at 升序（未查过为空串排最前）；受限来源不参与轮转、不自动重试。
    const ordered = allStoreUrls
      .filter((url) => !cursor.sources[`store:${url}`]?.restricted)
      .sort((a, b) => {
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
      if (prev.restricted) {
        report.skipped.push({ source: key, reason: 'restricted' });
        continue;
      }
      if (withinInterval(prev.last_checked_at, now, minIntervalHours, intervalTolerance)) {
        report.skipped.push({ source: key, reason: 'min_interval_hours' });
        continue;
      }
      processed += 1;
      storeFetchedThisRun.add(url);
      const result = await throttledFetch(url, {});
      if (!result.ok) {
        if (/^HTTP 403\b/.test(result.reason)) {
          report.restricted.push({
            source: key,
            url,
            reason: result.reason,
            restricted_at: now.toISOString(),
          });
          cursor.sources[key] = {
            url,
            last_checked_at: now.toISOString(),
            last_status: 'restricted',
            restricted: true,
            restricted_reason: result.reason,
            ...(prev.content_hash ? { content_hash: prev.content_hash } : {}),
          };
          continue;
        }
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
        // baseline=true 仅表示首次内容哈希建档，不是“来源出现新消息”。
        baseline: !prev.content_hash,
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
  for (const url of allStoreUrls) {
    if (cursor.sources[`store:${url}`]?.restricted && !storeFetchedThisRun.has(url)) {
      // 已标记受限的来源不发起请求，保持跳过记录便于统计。
      if (!report.skipped.some((s) => s.source === `store:${url}` && s.reason === 'restricted')) {
        report.skipped.push({ source: `store:${url}`, reason: 'restricted' });
      }
    }
  }
  const restrictedStoreUrls = allStoreUrls.filter((url) => cursor.sources[`store:${url}`]?.restricted);
  const remainingStoreUrls = allStoreUrls.filter(
    (url) => !storeFetchedThisRun.has(url) && !cursor.sources[`store:${url}`]?.restricted
  );
  const neverCheckedStoreUrls = allStoreUrls.filter(
    (url) => !cursor.sources[`store:${url}`]?.last_checked_at
  );
  const manifestStats = manifestCoverage(manifest.sources);
  const manualOnlyStoreUrls = collectManualOnlyStoreUrls(data);
  report.manual_channels = {
    platforms: ['www.xiaohongshu.com', 'mp.weixin.qq.com'],
    auto_fetch: false,
    store_urls_manual_only: manualOnlyStoreUrls.length,
    manifest_manual_only_skipped: manifestSkips.filter(
      (s) => s.reason === 'manual_only_platform'
    ).length,
  };
  report.coverage = {
    store_urls_total: allStoreUrls.length,
    store_urls_fetched: storeFetchedThisRun.size,
    store_urls_restricted: restrictedStoreUrls.length,
    store_urls_remaining: remainingStoreUrls.length,
    store_urls_never_checked: neverCheckedStoreUrls.length,
    official_endpoints_total: endpoints.length,
    official_endpoints_ok: officialOk,
    official_endpoints_error: officialError,
    official_endpoints_skipped: officialSkipped,
    manifest_sources_total: manifestStats.total,
    manifest_verified: manifestStats.verified,
    manifest_unverified: manifestStats.unverified,
    manifest_restricted: manifestStats.restricted,
  };

  cursor.updated_at = now.toISOString();
  if (cursorPath) {
    fs.mkdirSync(path.dirname(cursorPath), { recursive: true });
    writeJson(cursorPath, cursor);
  }
  if (outputPath) {
    fs.mkdirSync(path.dirname(outputPath), { recursive: true });
    writeJson(outputPath, {
      generated_at: report.generated_at,
      requests: report.requests,
      candidates: report.candidates,
      changes: report.changes,
      errors: report.errors,
      restricted: report.restricted,
      skipped: report.skipped,
      coverage: report.coverage,
      manual_channels: report.manual_channels,
      config: report.config,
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
    minIntervalToleranceMinutes: DEFAULTS.minIntervalToleranceMinutes,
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
    else if (arg === '--min-interval-tolerance-minutes') args.minIntervalToleranceMinutes = num(arg, argv[++i]);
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
    minIntervalToleranceMinutes: args.minIntervalToleranceMinutes,
    minIntervalMs: args.minIntervalMs,
    maxStoreUrls: args.maxStoreUrls,
    includeOfficial: args.includeOfficial,
    includeStoreUrls: args.includeStoreUrls,
    now: args.now ? new Date(args.now) : new Date(),
  });
  const cov = report.coverage || {};
  console.error(
    `follow discover: requests=${report.requests} candidates=${report.candidates.length} changes=${report.changes.length} skipped=${report.skipped.length} restricted=${report.restricted.length} errors=${report.errors.length} coverage=store ${cov.store_urls_fetched}/${cov.store_urls_total} restricted=${cov.store_urls_restricted} remaining=${cov.store_urls_remaining}`
  );
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((err) => {
    console.error(String(err && err.message ? err.message : err));
    process.exit(1);
  });
}
