/**
 * 每周门店证据复核：本地数据只读收集与分类。
 *
 * 只读 data/stores/*.json（以及运行时可选存在的 data/cities.json）；不修改任何数据。
 * 输出只包含门店的结构化事实摘要与可操作核实项，不落库、不改审核状态、不自动上图。
 */
import fs from 'node:fs';
import path from 'node:path';
import { parseDateOnly, daysBetween } from './io.mjs';
import {
  isInCityBounds,
  loadCityContract,
  resolveStoreCity,
  totalCityTarget,
} from './weekly-cities.mjs';
import { analyzeCoverage } from './store-coverage.mjs';
import { CLOSURE_KEYWORDS, htmlToText } from './weekly-html.mjs';

export const REVIEW_DEFAULTS = Object.freeze({
  staleDays: 90,
  staleWarnDays: 60,
});

const OFFICIAL_SOURCE_TYPES = new Set(['official_site', 'official_account']);
const MANUAL_ONLY_URL_RE = /^https?:\/\/(?:[a-z0-9-]+\.)*(?:xiaohongshu\.com|xhslink\.com|weixin\.qq\.com|weibo\.com|weibo\.cn|bilibili\.com)(?:[/:?#]|$)/i;
const ISSUE_URL_RE = /^https:\/\/github\.com\/[^/]+\/[^/]+\/issues\/\d+(?:[/?#]|$)/i;
const STORE_NOTE_KEYWORDS = CLOSURE_KEYWORDS.concat([
  '撤场',
  '移店',
  '迁往',
  '停业整顿',
  '原址',
  '搬走',
  '已关店',
]);

export function listStoreFiles(root) {
  const dir = path.join(root, 'data/stores');
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir)
    .filter((name) => name.endsWith('.json'))
    .sort()
    .map((name) => path.join(dir, name));
}

function readStoreFile(file) {
  try {
    const value = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!value || typeof value !== 'object' || Array.isArray(value)) return { store: null, error: 'not_object' };
    return { store: value, error: null };
  } catch {
    return { store: null, error: 'parse_error' };
  }
}

function safeString(value, maxLength = 120) {
  return String(value == null ? '' : value)
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLength);
}

function urlHost(value) {
  try {
    return new URL(value).hostname.toLowerCase();
  } catch {
    return '';
  }
}

function isQueryFreeHttpUrl(value) {
  if (typeof value !== 'string') return false;
  try {
    const u = new URL(value);
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return false;
    if (u.search || u.hash || u.username || u.password) return false;
    return true;
  } catch {
    return false;
  }
}

/** 检查单个来源是否缺失可公开验证的必要事实（只返回布尔/代码，不回显 URL）。 */
export function sourceCompleteness(source) {
  const out = [];
  if (!source || typeof source !== 'object') return ['SOURCE_INVALID'];
  if (typeof source.url !== 'string' || !source.url.trim()) out.push('SOURCE_URL_MISSING');
  if (typeof source.title !== 'string' || !source.title.trim()) out.push('SOURCE_TITLE_MISSING');
  if (!source.published_at) out.push('SOURCE_DATE_MISSING');
  else if (!parseDateOnly(source.published_at)) out.push('SOURCE_DATE_INVALID');
  return out;
}

function collectStoreNoteText(store) {
  const parts = [];
  if (typeof store.notes === 'string') parts.push(store.notes);
  for (const source of store.sources || []) {
    if (source && typeof source.title === 'string') parts.push(source.title);
    if (source && typeof source.note === 'string') parts.push(source.note);
  }
  return parts.join('\n');
}

/** 在门店既有公开文本中查找闭店/搬迁关键词；只返回命中的关键词。 */
export function findStoreNoteKeywords(store, keywords = STORE_NOTE_KEYWORDS) {
  const text = String(collectStoreNoteText(store)).toLowerCase();
  const hits = [];
  for (const kw of keywords) {
    const needle = String(kw).toLowerCase();
    if (needle && text.includes(needle)) hits.push(kw);
  }
  return hits;
}

/**
 * 构建单店证据复核项（不修改门店对象）。
 * 返回：
 * {
 *   id, name, status, verification, arknights_level,
 *   city, city_id, city_name, city_issues: [],
 *   last_verified_at, age_days, stale,
 *   evidence: { sources_total, official_sources, official_url_present, manual_only_sources,
 *               missing_url, missing_date, single_source, query_params },
 *   gaps: [codes], manual_checks: [codes],
 *   closure_hits: [keywords],
 *   actions: [{ code, message }]
 * }
 */
export function reviewStore(store, context) {
  const { cities, today, staleDays = REVIEW_DEFAULTS.staleDays, staleWarnDays = REVIEW_DEFAULTS.staleWarnDays } = context;
  const cityInfo = resolveStoreCity(store, cities);
  const sources = Array.isArray(store.sources) ? store.sources.filter((s) => s && typeof s === 'object') : [];
  const missingUrl = [];
  const missingDate = [];
  const manualOnly = [];
  const queryParam = [];
  let officialSources = 0;
  let officialUrlPresent = false;
  const sourceGaps = new Set();

  for (const source of sources) {
    const gaps = sourceCompleteness(source);
    if (gaps.includes('SOURCE_URL_MISSING')) missingUrl.push(true);
    if (gaps.includes('SOURCE_DATE_MISSING') || gaps.includes('SOURCE_DATE_INVALID')) missingDate.push(true);
    if (gaps.includes('SOURCE_TITLE_MISSING')) sourceGaps.add('SOURCE_TITLE_MISSING');
    if (OFFICIAL_SOURCE_TYPES.has(source.type)) {
      officialSources += 1;
      if (typeof source.url === 'string' && source.url.trim() && !ISSUE_URL_RE.test(source.url)) {
        officialUrlPresent = true;
      }
    }
    const url = typeof source.url === 'string' ? source.url : '';
    if (url) {
      if (MANUAL_ONLY_URL_RE.test(url)) manualOnly.push(true);
      if (url.includes('?') || url.includes('&')) queryParam.push(true);
      else if (!isQueryFreeHttpUrl(url)) {
        // 非公开 http/https、带片段/凭据/端口等的链接也归入需人工检查的参数类问题。
        queryParam.push(true);
      }
    }
  }

  const gaps = new Set();
  const manualChecks = new Set();
  if (missingUrl.length > 0) gaps.add('EVIDENCE_URL_MISSING');
  if (missingDate.length > 0) gaps.add('EVIDENCE_DATE_MISSING');
  for (const g of sourceGaps) gaps.add(g);
  if (sources.length === 0) gaps.add('EVIDENCE_MISSING');
  if (sources.length === 1) gaps.add('SINGLE_SOURCE');
  if (store.verification === 'community-reported') manualChecks.add('VERIFICATION_COMMUNITY_REPORTED');
  if (store.arknights_level === 'unknown') manualChecks.add('ARKNIGHTS_LEVEL_UNKNOWN');
  if (officialSources === 0) manualChecks.add('NO_OFFICIAL_SOURCE');
  else if (!officialUrlPresent) manualChecks.add('OFFICIAL_SOURCE_URL_UNVERIFIED');
  if (manualOnly.length > 0) manualChecks.add('MANUAL_ONLY_PLATFORM');
  if (queryParam.length > 0) manualChecks.add('URL_PARAMS_OR_NONSTANDARD');
  if (!store.last_verified_at) gaps.add('LAST_VERIFIED_MISSING');
  if (cityInfo.issues.length > 0) gaps.add('CITY_CONTRACT_ISSUE');

  const lat = store.latitude;
  const lng = store.longitude;
  let boundsOk = null;
  if (cityInfo.city) {
    boundsOk = isInCityBounds(lat, lng, cityInfo.city.bounds);
    if (!boundsOk) gaps.add('COORDINATES_OUT_OF_CITY_BOUNDS');
  }

  const verifiedDate = store.last_verified_at ? parseDateOnly(store.last_verified_at) : null;
  const ageDays = verifiedDate && today ? daysBetween(verifiedDate, today) : null;
  const stale = ageDays == null ? true : ageDays > staleDays;
  const staleWarn = ageDays == null ? true : ageDays > staleWarnDays;

  const closureHits = findStoreNoteKeywords(store);
  const status = typeof store.status === 'string' ? store.status : 'unknown';
  if (status !== 'open') gaps.add(`STATUS_${String(status).toUpperCase()}`);
  if (closureHits.length > 0) manualChecks.add('CLOSURE_KEYWORD_IN_STORE_TEXT');

  const actions = [];
  for (const code of [...gaps].sort()) actions.push({ code, message: actionMessage(code) });
  for (const code of [...manualChecks].sort()) actions.push({ code, message: actionMessage(code) });

  return {
    id: safeString(store.id, 80),
    name: safeString(store.name, 80),
    status,
    verification: safeString(store.verification, 40),
    arknights_level: safeString(store.arknights_level, 40),
    city: safeString(store.city, 40),
    city_id: cityInfo.city_id,
    city_name: cityInfo.city_name || safeString(store.city_name, 20),
    city_issues: [...cityInfo.issues].sort(),
    city_bounds_ok: boundsOk,
    last_verified_at: safeString(store.last_verified_at, 20) || null,
    age_days: ageDays,
    stale,
    stale_warn: staleWarn,
    evidence: {
      sources_total: sources.length,
      official_sources: officialSources,
      official_url_present: officialUrlPresent,
      manual_only_sources: manualOnly.length,
      missing_url: missingUrl.length,
      missing_date: missingDate.length,
      single_source: sources.length === 1,
      url_with_params: queryParam.length,
      source_hosts: [...new Set(sources.map((s) => urlHost(s.url)).filter(Boolean))].sort(),
    },
    source_urls: [...new Set(sources.map((s) => (typeof s.url === 'string' ? s.url : '')).filter(Boolean))].sort(),
    gaps: [...gaps].sort(),
    manual_checks: [...manualChecks].sort(),
    closure_hits: closureHits,
    actions,
  };
}

export function actionMessage(code) {
  switch (code) {
    case 'EVIDENCE_MISSING':
      return '补充至少一条公开来源 URL 与发布日期';
    case 'EVIDENCE_URL_MISSING':
      return '补齐来源链接（仅官网/官方分店页/公开报道等）';
    case 'EVIDENCE_DATE_MISSING':
      return '补齐来源发布日期';
    case 'SOURCE_DATE_INVALID':
      return '核对来源日期格式（YYYY-MM-DD）';
    case 'SOURCE_TITLE_MISSING':
      return '补齐来源标题';
    case 'SINGLE_SOURCE':
      return '寻找第二独立公开来源印证';
    case 'LAST_VERIFIED_MISSING':
      return '补充最近核对日期';
    case 'CITY_CONTRACT_ISSUE':
      return '核对城市字段与门店 ID 前缀是否符合城市契约';
    case 'COORDINATES_OUT_OF_CITY_BOUNDS':
      return '坐标超出该城市 GCJ-02 宽行政范围，需人工核对地址/坐标';
    case 'STATUS_CLOSED':
    case 'STATUS_MOVED':
      return '状态非营业中，需人工核对闭店/搬迁信息';
    case 'STATUS_UNKNOWN':
      return '营业状态待确认';
    case 'VERIFICATION_COMMUNITY_REPORTED':
      return '仅单来源社区反馈，需人工核实后提升等级';
    case 'ARKNIGHTS_LEVEL_UNKNOWN':
      return '方舟商品相关度未知，需核实是否售方舟周边/通行证';
    case 'NO_OFFICIAL_SOURCE':
      return '缺少官方公开来源，需补充品牌/商场官方页或公告';
    case 'OFFICIAL_SOURCE_URL_UNVERIFIED':
      return '官方来源链接非独立页面或为 Issue 链接，需核对官方原文';
    case 'MANUAL_ONLY_PLATFORM':
      return '来源为人工核验平台（禁自动抓取），需人工打开核对';
    case 'URL_PARAMS_OR_NONSTANDARD':
      return '来源链接含参数/非标准形态，核对并保留无参数公开链接';
    case 'CLOSURE_KEYWORD_IN_STORE_TEXT':
      return '门店文本疑似含闭店/搬迁关键词，需人工确认是否撤店或迁址';
    default:
      return '人工核对';
  }
}

/**
 * 读取全部门店并分类。返回 { stores, by_city, totals, city_contract }。
 * 分类：
 *   by_city -> 城市聚合（包含过期、证据缺失、需人工、状态、闭店/搬迁关键词命中）
 *   totals -> 全局计数
 */
export function collectBaseline(root, options = {}) {
  const today = options.today instanceof Date ? options.today : parseDateOnly(options.today) || parseDateOnly(isoDay(new Date())) || new Date();
  const contract = loadCityContract(root);
  const context = {
    cities: contract.cities,
    today,
    staleDays: options.staleDays === undefined ? REVIEW_DEFAULTS.staleDays : options.staleDays,
    staleWarnDays: options.staleWarnDays === undefined ? REVIEW_DEFAULTS.staleWarnDays : options.staleWarnDays,
  };
  const files = listStoreFiles(root);
  const stores = [];
  const rawStores = [];
  const invalidFiles = [];
  for (const file of files) {
    const { store, error } = readStoreFile(file);
    if (error) {
      invalidFiles.push({ file: path.basename(file), error });
      continue;
    }
    rawStores.push(store);
    stores.push(reviewStore(store, context));
  }
  stores.sort((a, b) => String(a.id).localeCompare(String(b.id)));

  // 目标达标口径复用唯一 coverage 分析（scripts/lib/store-coverage.mjs），
  // 不在此重复实现 visible/eligible/pending 规则。
  const coverageByStore = new Map();
  let coverageAvailable = false;
  if (contract.source === 'data/cities.json' && contract.cities.length > 0) {
    try {
      const coverage = analyzeCoverage({ root, cities: contract.cities, stores: rawStores, now: today });
      for (const cityEntry of coverage.cities) {
        for (const item of cityEntry.stores || []) {
          if (item && item.flags && item.id) coverageByStore.set(String(item.id), item.flags);
        }
      }
      coverageAvailable = true;
    } catch {
      coverageAvailable = false;
    }
  }

  const cityBuckets = new Map();
  for (const city of contract.cities) {
    cityBuckets.set(city.id, {
      city_id: city.id,
      city_name: city.name,
      prefix: city.prefix,
      target: city.target,
      bounds: city.bounds,
      total: 0,
      visible: 0,
      eligible: 0,
      pending: 0,
      stale: 0,
      stale_warn: 0,
      evidence_gap: 0,
      manual_check: 0,
      status_counts: {},
      closure_keyword_hits: 0,
      verification_counts: {},
      arknights_counts: {},
      actions: [],
      store_ids: [],
      closure_store_ids: [],
    });
  }
  const unknownCity = [];
  const allActions = [];

  for (const store of stores) {
    const bucketKey = store.city_id;
    if (!bucketKey || !cityBuckets.has(bucketKey)) {
      unknownCity.push(store.id);
      continue;
    }
    const bucket = cityBuckets.get(bucketKey);
    bucket.total += 1;
    bucket.store_ids.push(store.id);
    if (store.stale) bucket.stale += 1;
    if (store.stale_warn) bucket.stale_warn += 1;
    if (store.gaps.length > 0) bucket.evidence_gap += 1;
    if (store.manual_checks.length > 0) bucket.manual_check += 1;
    bucket.status_counts[store.status] = (bucket.status_counts[store.status] || 0) + 1;
    bucket.verification_counts[store.verification] = (bucket.verification_counts[store.verification] || 0) + 1;
    bucket.arknights_counts[store.arknights_level] = (bucket.arknights_counts[store.arknights_level] || 0) + 1;
    if (store.closure_hits.length > 0) {
      bucket.closure_keyword_hits += 1;
      bucket.closure_store_ids.push(store.id);
    }
    const coverage = coverageByStore.get(String(store.id));
    if (coverage) {
      if (coverage.visible) bucket.visible += 1;
      if (coverage.eligible) bucket.eligible += 1;
      if (coverage.category === 'questionable') bucket.pending += 1;
    }
    for (const action of store.actions) {
      const entry = { store_id: store.id, city_id: store.city_id, code: action.code, message: action.message };
      allActions.push(entry);
      if (bucket.actions.length < 50) bucket.actions.push(entry);
    }
  }

  const by_city = [...cityBuckets.values()].map((b) => ({
    ...b,
    // 目标口径只计合格（eligible）门店；源库记录数 total 仅作证据复核数量展示。
    target_gap: Math.max(0, b.target - b.eligible),
    meets_target: b.eligible >= b.target,
    actions_total: allActions.filter((a) => a.city_id === b.city_id).length,
  }));

  const status_totals = {};
  for (const store of stores) status_totals[store.status] = (status_totals[store.status] || 0) + 1;

  const totals = {
    stores_total: stores.length,
    stores_in_contract: stores.length - unknownCity.length,
    unknown_city_stores: unknownCity.length,
    invalid_files: invalidFiles.length,
    stale_stores: stores.filter((s) => s.stale).length,
    stale_warn_stores: stores.filter((s) => s.stale_warn).length,
    evidence_gap_stores: stores.filter((s) => s.gaps.length > 0).length,
    manual_check_stores: stores.filter((s) => s.manual_checks.length > 0).length,
    closure_keyword_stores: stores.filter((s) => s.closure_hits.length > 0).length,
    closure_keyword_hits: stores.reduce((sum, s) => sum + s.closure_hits.length, 0),
    status_counts: status_totals,
    actions_total: allActions.length,
    city_target_total: totalCityTarget(contract.cities),
    coverage_source: coverageAvailable ? 'store-coverage' : 'unavailable',
    visible_stores: by_city.reduce((sum, b) => sum + b.visible, 0),
    eligible_stores: by_city.reduce((sum, b) => sum + b.eligible, 0),
    pending_stores: by_city.reduce((sum, b) => sum + b.pending, 0),
    target_gap_total: by_city.reduce((sum, b) => sum + b.target_gap, 0),
  };

  return {
    stores,
    by_city,
    unknown_city_stores: unknownCity,
    invalid_files: invalidFiles,
    totals,
    all_actions: allActions,
    city_contract: {
      source: contract.source,
      path: contract.path,
      errors: contract.errors,
      warnings: contract.warnings,
      cities_total: contract.cities.length,
    },
    context: {
      today: isoDay(today),
      staleDays: context.staleDays,
      staleWarnDays: context.staleWarnDays,
    },
  };
}

export function isoDay(date) {
  if (!(date instanceof Date) || Number.isNaN(date.getTime())) return null;
  return new Date(date.getTime() + 8 * 3600000).toISOString().slice(0, 10);
}

/** 仅用于把门店名转成可读文本（避免任何页面/门店字符串直接进入 HTML/Markdown 结构）。 */
export function safeDisplayName(value) {
  return htmlToText(String(value || '')).replace(/[`<>|\\]/g, ' ').trim().slice(0, 80) || '(未命名)';
}
