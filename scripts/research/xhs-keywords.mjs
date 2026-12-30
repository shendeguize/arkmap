#!/usr/bin/env node
/**
 * 多城明日方舟谷店：小红书人工取证工具（离线、只读、可重复）。
 *
 * - 只读取本目录 xhs-keywords.json / xhs-city-lexicon.json、data/cities.json 契约与 data/stores 公开名称；
 *   不联网、不抓取、不写任何数据文件（含 data/、Issue、源库）；
 * - 与官网情报中心自动发现流程隔离：不导入、不调用、不改变其关键词或审核门禁；
 * - 不复制笔记原文、URL 参数或用户标识；输出只含命中的词、门店/机构名、盒号、规范化 source_key 与理由代码；
 * - 不把线索转为地图数据或 Issue，不暗示有库存；所有候选仍需人工核查。
 *
 * 运行：
 *   node scripts/research/xhs-keywords.mjs plan --city shanghai --district 人广 --max 12
 *   node scripts/research/xhs-keywords.mjs plan --city beijing --brand 三月兽 --max 12
 *   node scripts/research/xhs-keywords.mjs plan --city shenzhen --box 54.0
 *   node scripts/research/xhs-keywords.mjs analyze --samples --city shanghai
 *   node scripts/research/xhs-keywords.mjs analyze --input /tmp/leads.json --city beijing
 *   node scripts/research/xhs-keywords.mjs queue --city shenzhen --now 2026-12-29
 *   node scripts/research/xhs-keywords.mjs coverage --input /tmp/leads.json --city shanghai
 *   （不传 --city 等价 --city shanghai，保持旧命令兼容）
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  DEFAULT_PREFIXES,
  SHANGHAI_LOCAL_ROAD_PATTERN,
  SHANGHAI_ROAD_PATTERN,
  detectCityMentions,
  loadCityContract,
  resolveCity,
  storesForCity,
  validateStoreCityContract,
} from './xhs-cities.mjs';
import {
  analyzeRepostWording,
  classifySourceAuthority,
  contentFingerprint,
  extractCandidateTerms,
  validateManualLead,
} from './xhs-intake.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_ROOT = path.resolve(HERE, '../..');
const DEFAULT_CONFIG = path.join(HERE, 'xhs-keywords.json');
const DEFAULT_CITY_LEXICON = path.join(HERE, 'xhs-city-lexicon.json');

const STOCK_TERMS = ['上新', '铺货', '补货', '到货', '新盒', '现货', '余量'];
const BOX_WORDS = ['到货', '上新', '补货', '余量', '盲抽', '实抽', '战果', '开盒'];
const GENERIC_SERIES = ['怪奇梦魇', '黑流树海', '酒神', '蒂比', '音律'];
const URL_PATTERN = /https?:\/\/[^\s<>"'）)】]+/gi;
const HANDLE_PATTERN = /@[A-Za-z0-9_一-鿿-]{2,}/g;
const PHONE_PATTERN = /(?<!\d)1[3-9]\d(?:[ -]?\d{4}){2}(?!\d)/g;
// 小红书「猜你想搜」是页面推荐页脚，不是笔记正文；不能据推荐词把异地笔记当上海店。
const FOOTER_RECOMMEND_PATTERN = /猜你想搜[\s:：]*[^。；;！!？?\n]*/g;
// 配置未列但真实核验会出现的外地城市；不放入上海路名易混淆的城市名。
const EXTRA_CROSS_CITY = ['乌鲁木齐', '新疆'];

export function loadKeywordConfig(file = DEFAULT_CONFIG) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

export function loadCityLexicon(file = DEFAULT_CITY_LEXICON) {
  if (!fs.existsSync(file)) return { cities: {} };
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

// 目标城市与词表上下文：不传 city 时默认上海（兼容旧命令）。
export function resolveCityContext(options = {}) {
  const contract = options.contract || loadCityContract({ root: options.root || DEFAULT_ROOT, cities: options.cities });
  const city = resolveCity(contract, options.city || 'shanghai');
  if (!city) throw new Error(`未知城市: ${options.city}（可用：${contract.cities.map((c) => `${c.id}/${c.name}`).join('、')}）`);
  const lexicon = options.cityLexicon || loadCityLexicon();
  const mergedConfig = cityScopedConfig(options.config || loadKeywordConfig(), city, lexicon);
  return { contract, city, lexicon, config: mergedConfig };
}

// 按城市生成配置视图：上海保留原词表/商圈；北京/深圳追加精细商圈；其余城市基础词表。
export function cityScopedConfig(baseConfig, city, lexicon) {
  const cityLex = lexicon?.cities?.[city.id] || {};
  const scoped = {
    ...baseConfig,
    scope: city.name,
    city_id: city.id,
    city_prefix: city.prefix,
  };
  if (city.id === 'shanghai') {
    scoped.places = baseConfig.places || [];
    scoped.fine = true;
  } else {
    scoped.stallHints = { synthetic: true, examples: [] };
    scoped.typoHints = [];
    if (cityLex.fine && Array.isArray(cityLex.districts)) {
      const places = [];
      for (const d of cityLex.districts) {
        places.push({
          id: d.id,
          type: 'district',
          canonical: d.canonical,
          aliases: d.aliases || [],
          malls: d.malls || [],
          city: city.id,
        });
      }
      scoped.places = places;
      scoped.fine = true;
    } else {
      scoped.places = [];
      scoped.fine = false;
      scoped.baseTerms = true;
    }
  }
  return scoped;
}

function assertCityScopedEvents(config, city, text) {
  // 取得事件/攻略词组，按城市生成查询；旧上海调用不传 --city 时仍走原逻辑。
  return config;
}

function cityBrandStores(stores, city) {
  return storesForCity(stores, city);
}

function brandMatches(stores, brand) {
  const q = normalizeQuery(brand);
  if (!q) return [];
  return stores.filter((s) => normalizeQuery(storeShortName(s.name)).includes(q) || normalizeQuery(s.name).includes(q));
}

// 商品/别名/盒号/探店/开闭店/搬迁/攻略词组（多城共用）。
const CITY_EVENT_GROUPS = [
  { id: 'visit', label: '盒号探店', terms: ['探店', '实探', '到店实拍', '开盒现场'] },
  { id: 'open-close', label: '开闭店/搬迁', terms: ['开业', '新店', '闭店', '撤店', '搬迁', '搬家', '迁址', '暂停营业'] },
  { id: 'guide', label: '攻略', terms: ['吃谷攻略', '线下攻略', '谷店攻略', '避坑', '清单'] },
];
const PRODUCT_GROUP = ['盲盒', '亚克力', '挂件', '通行认证', '通行证', '怪奇梦魇', '黑流树海', '现货', '到货', '上新', '补货', '余量'];
const BASE_CITY_WORDS = ['明日方舟 通行认证 到货', '明日方舟 通行认证 上新', '明日方舟 通行证 线下', '明日方舟 谷店 攻略', '明日方舟 通行证 盲抽 战果'];

export function loadStores(root = DEFAULT_ROOT) {
  const dir = path.join(root, 'data/stores');
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir)
    .filter((n) => n.endsWith('.json'))
    .sort()
    .map((n) => JSON.parse(fs.readFileSync(path.join(dir, n), 'utf8')));
}

// 已发布目击来源：只读 data/observations 的公开 source_url，用于识别重复投稿；输出不泄露 URL。
export function loadPublishedSources(root = DEFAULT_ROOT) {
  const dir = path.join(root, 'data/observations');
  if (!fs.existsSync(dir)) return [];
  const out = [];
  for (const name of fs.readdirSync(dir).filter((n) => n.endsWith('.json')).sort()) {
    const obs = JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8'));
    if (!obs || !obs.source_url) continue;
    // 只对标准无查询参数链接做精确比对，带参/非标准链接不进入比对集合。
    const rawUrl = String(obs.source_url);
    if (rawUrl.includes('?')) continue;
    out.push({
      id: obs.id || null,
      store_id: obs.store_id || null,
      observed_at: obs.observed_at || null,
      source_url: rawUrl,
    });
  }
  return out;
}

export function normalizeSourceUrl(value) {
  const raw = String(value || '').trim();
  if (!raw) return null;
  try {
    const u = new URL(raw);
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
    u.hash = '';
    u.search = '';
    u.hostname = u.hostname.toLowerCase();
    let pathname = u.pathname.replace(/\/+$/, '');
    return `${u.protocol}//${u.hostname}${pathname}`;
  } catch {
    return null;
  }
}

function findPublishedMatch(lead, published) {
  const rawUrl = lead?.note_url || lead?.url;
  if (!rawUrl) return null;
  const normalized = normalizeSourceUrl(rawUrl);
  if (!normalized) return null;
  // 只接受无查询参数的精确标准链接匹配，避免把不同笔记或带追踪参数的分享链接混为一谈。
  const rawStr = String(rawUrl);
  if (rawStr.includes('?')) return null;
  const matched = (published || []).filter((p) => normalizeSourceUrl(p.source_url) === normalized);
  return matched.length > 0 ? matched : null;
}

// 标准无参小红书笔记链接 → 统一 source_key（xhs:<24位小写十六进制>）；带参/短链/非标准链接返回 null。
// 与 source-follow 的人工核验链接口径一致，但本脚本保持隔离、不导入该模块。
function canonicalXhsSourceKey(value) {
  const raw = String(value || '').trim();
  if (!raw || raw.includes('?') || raw.includes('#')) return null;
  try {
    const u = new URL(raw);
    if (u.protocol !== 'https:') return null;
    if (u.username || u.password) return null;
    if (u.hostname.toLowerCase() !== 'www.xiaohongshu.com') return null;
    const m = u.pathname.replace(/\/+$/, '').match(/^\/explore\/([0-9a-fA-F]{24})$/);
    return m ? `xhs:${m[1].toLowerCase()}` : null;
  } catch {
    return null;
  }
}

// 无参标准化 source_key：`xhs:<24位十六进制>`（大写/空白归一）；其他自定义来源键原样返回，不吞并未知格式。
export function normalizeSourceKey(value) {
  const raw = String(value || '').trim();
  if (!raw) return null;
  const m = raw.match(/^xhs:([0-9a-fA-F]{24})$/i);
  if (m) return `xhs:${m[1].toLowerCase()}`;
  return raw;
}

// 线索的统一来源键：若给出 note_url/url，必须以无参标准小红书链接为准（其他域名/带参/短链不匹配）；
// 未给链接时才回退到显式 source_key，并统一做无参标准化。
export function leadSourceKey(lead) {
  const rawUrl = lead?.note_url || lead?.url;
  if (rawUrl) return canonicalXhsSourceKey(rawUrl);
  return normalizeSourceKey(lead?.source_key);
}

// 门店资料中已引用的小红书笔记：读取 data/stores 的 sources[].url（受控结构）与 notes 中的标准无参链接。
// 仅用于提示「同店已引用」，不视为已收观测，也不涉及网页/正文内容。
export function loadStoreReferencedSources(root = DEFAULT_ROOT) {
  const stores = loadStores(root);
  const out = [];
  const urlsInNotes = (text) =>
    (String(text || '').match(/https?:\/\/[^\s<>"'）)】]+/gi) || []).map((u) => u.replace(/[。，；;,.!?！？、]+$/, ''));
  for (const store of stores) {
    const seen = new Set();
    const add = (raw) => {
      const key = canonicalXhsSourceKey(raw);
      if (!key || seen.has(key)) return;
      seen.add(key);
      out.push({ store_id: store.id || null, source_key: key });
    };
    for (const src of store.sources || []) {
      if (typeof src?.url === 'string') add(src.url);
    }
    for (const raw of urlsInNotes(store.notes)) add(raw);
  }
  return out;
}

function findStoreReferencedMatch(lead, storeReferenced) {
  const key = leadSourceKey(lead);
  if (!key) return [];
  return (storeReferenced || []).filter((s) => normalizeSourceKey(s.source_key) === key);
}

// ---- 归一与脱敏 ----
export function normalizeQuery(value) {
  return String(value || '')
    .replace(/[！-～]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xfee0))
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

export function dedupeQueries(list) {
  const seen = new Set();
  const out = [];
  for (const item of list) {
    const key = normalizeQuery(item.query);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(item);
  }
  return out;
}

// 先去除 URL、@标识与手机号，只返回可匹配的脱敏文本和链接风险代码；绝不回显原文。
const TRACKING_PARAM_PATTERN = /(?:^|[\s?&#])(?:xsec_token|xsec_source|share_id|share_from_user_hidden|share_from_user|share_source|appuid|apptime|author_share|xhsshare|utm_[a-z]+)=/i;

function sanitizeText(raw) {
  const text = String(raw || '');
  const risks = [];
  // 先剔除「猜你想搜」推荐页脚，避免推荐里的上海/门店词污染正文判断。
  let cleaned = text.replace(FOOTER_RECOMMEND_PATTERN, ' ');
  for (const url of text.match(URL_PATTERN) || []) {
    if (url.includes('?') || /xhslink\.com/i.test(url) || /xiaohongshu\.com/i.test(url)) {
      risks.push('url_or_params_not_accepted');
    }
    cleaned = cleaned.replace(url, ' ');
  }
  if (TRACKING_PARAM_PATTERN.test(text)) risks.push('tracking_params_not_accepted');
  if (HANDLE_PATTERN.test(text)) {
    risks.push('user_handle_redacted');
    cleaned = cleaned.replace(HANDLE_PATTERN, ' ');
  }
  HANDLE_PATTERN.lastIndex = 0;
  if (PHONE_PATTERN.test(text)) {
    risks.push('phone_redacted');
    cleaned = cleaned.replace(PHONE_PATTERN, ' ');
  }
  PHONE_PATTERN.lastIndex = 0;
  return { text: cleaned, risks: [...new Set(risks)] };
}

function splitSegments(text) {
  return String(text || '')
    .split(/(?<=[。；;！!？?\n])/)
    .map((s) => s.trim())
    .filter(Boolean);
}

function containsAny(haystack, terms) {
  const lower = String(haystack || '').toLowerCase();
  return (terms || []).filter((t) => t && lower.includes(String(t).toLowerCase()));
}

function uniqueBy(list, keyFn) {
  const seen = new Set();
  const out = [];
  for (const item of list) {
    const k = keyFn(item);
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(item);
  }
  return out;
}

// ---- 店铺/地点解析 ----
function storeShortName(name) {
  return String(name || '')
    .replace(/（.*?）/g, '')
    .replace(/\(.*?\)/g, '')
    .trim();
}

// 拉丁店名去空白比较（如「AKIBA GO」与「AKIBAGO」），仅用于含空白的短名，避免误配短中文名。
function compactLatinName(value) {
  return String(value || '').toLowerCase().replace(/\s+/g, '');
}

function findPlaceForAlias(config, districtQuery) {
  const q = normalizeQuery(districtQuery);
  if (!q) return null;
  const exact = (config.places || []).find(
    (p) => normalizeQuery(p.canonical) === q || (p.aliases || []).some((a) => normalizeQuery(a) === q)
  );
  if (exact) return exact;
  return (
    (config.places || []).find(
      (p) =>
        normalizeQuery(p.canonical).includes(q) ||
        q.includes(normalizeQuery(p.canonical)) ||
        (p.aliases || []).some((a) => normalizeQuery(a).includes(q) || q.includes(normalizeQuery(a)))
    ) || null
  );
}

function aliasesOfPlace(place) {
  return uniqueBy([...(place.aliases || [])], (x) => x);
}

export function resolvePlace(config, text) {
  const hay = String(text || '');
  const rawMatches = [];
  for (const place of config.places || []) {
    for (const alias of uniqueBy([...aliasesOfPlace(place), place.canonical], (x) => x)) {
      if (alias && hay.includes(alias)) rawMatches.push({ place, alias });
    }
  }
  // 短别名被另一地点的更长别名完整包含时（如“百联ZX”在“百联ZX造趣场”中），不按短别名记到旧地点。
  const effective = rawMatches.filter((m) => {
    const covered = rawMatches.some(
      (other) => other.place.id !== m.place.id && other.alias.length > m.alias.length && other.alias.includes(m.alias)
    );
    return !covered;
  });
  const hits = [];
  for (const place of config.places || []) {
    const matched = uniqueBy(
      effective.filter((m) => m.place.id === place.id).map((m) => m.alias),
      (x) => x
    );
    if (matched.length > 0) hits.push({ place, matched });
  }
  // 迪美M³ 命中时不再把“迪美”当成人民广场迪美购物中心。
  const dimeiM3 = hits.find((h) => h.place.id === 'dimei-m3');
  const filtered = hits.filter((h) => {
    if (dimeiM3 && h.place.id === 'dimei') return false;
    return true;
  });
  return filtered;
}

function storePlaceIds(store, places) {
  const mall = String(store?.mall || '');
  const ids = new Set();
  for (const place of places || []) {
    if ((place.stores || []).includes(store?.id)) ids.add(place.id);
    if (!mall) continue;
    if (place.canonical === mall || (place.aliases || []).includes(mall) || (place.malls || []).includes(mall)) {
      ids.add(place.id);
    }
  }
  return [...ids];
}

// 店名短名命中时，按文本中明确的商场/商圈进一步消歧：
// - 直接写全名 -> 只用全名匹配；
// - 只有短名 + 文本地点命中该店所属商场/商圈 -> 取对应分店；
// - 只有短名但文本给出其他商场/商圈且对不上 -> 不猜、返回未匹配并保留歧义标记；
// - 同名多店且没有地点线索 -> 保留全部分店由调用方标歧义。
function resolveStoresDetailed(text, stores, config) {
  const hay = String(text || '');
  const compactHay = compactLatinName(hay);
  const direct = stores.filter((s) => hay.includes(s.name));
  if (direct.length > 0) return { stores: direct, unresolved: [] };
  const byShort = new Map();
  for (const store of stores) {
    const short = storeShortName(store.name);
    if (!short) continue;
    const compactShort = compactLatinName(short);
    const spacedLatin = /\s/.test(short) && /[A-Za-z]/.test(short);
    const matched =
      hay.toLowerCase().includes(short.toLowerCase()) ||
      (spacedLatin && compactShort.length >= 4 && compactHay.includes(compactShort));
    if (!matched) continue;
    if (!byShort.has(short)) byShort.set(short, []);
    byShort.get(short).push(store);
  }
  const hits = [...byShort.values()].flat();
  if (hits.length === 0) return { stores: [], unresolved: [] };
  const places = config?.places || [];
  const placeHits = resolvePlace(config, hay).map((h) => h.place);
  const resolvedPlaceIds = new Set(placeHits.map((p) => p.id));
  const locatable = hits.filter((s) => storePlaceIds(s, places).some((id) => resolvedPlaceIds.has(id)));
  if (locatable.length > 0) return { stores: uniqueBy(locatable, (s) => s.id), unresolved: [] };
  const hasSpecificPlace = placeHits.some((p) => p.type === 'mall' || p.type === 'district');
  if (hasSpecificPlace) {
    return { stores: [], unresolved: uniqueBy(hits.map((s) => storeShortName(s.name)), (x) => x) };
  }
  return { stores: hits, unresolved: [] };
}

function resolveStores(text, stores, config) {
  return resolveStoresDetailed(text, stores, config).stores;
}

function findStallHints(config, text) {
  const hay = String(text || '');
  const out = [];
  for (const hint of config.stallHints?.examples || []) {
    if (hint.aliases.some((a) => hay.includes(a))) out.push(hint.code);
  }
  return out;
}

function findTypoHints(config, text) {
  const hay = String(text || '');
  return (config.typoHints || [])
    .filter((h) => hay.includes(h.wrong))
    .map((h) => ({ type: 'typo_hint', wrong: h.wrong, suggest: h.suggest }));
}

// ---- 查询计划 ----
const PLACE_PATTERNS = [
  (alias, term) => `${alias} 明日方舟 通行证 线下 ${term}`,
  (alias, term) => `${alias} 明日方舟 通行认证 ${term}`,
  (alias, term) => `${alias} 明日方舟 亚克力 盲盒 ${term}`,
];

export function buildPlan(options = {}) {
  const cityCtx = options.cityCtx || resolveCityContext({
    city: options.city || 'shanghai',
    config: options.config || loadKeywordConfig(),
    cities: options.cities,
    root: options.root,
    cityLexicon: options.cityLexicon,
  });
  const config = cityCtx.config;
  const city = cityCtx.city;
  const cityName = city.name;
  const scopedStores = storesForCity(options.stores || [], city);
  const stores = scopedStores;
  const max = Math.max(1, Number(options.max) || 20);
  const plan = [];
  const push = (item) => plan.push(item);

  const requestedDistrict = options.district || null;
  const requestedStore = options.store || null;
  const requestedBox = options.box || null;
  const requestedBrand = options.brand || null;
  const requestedMall = options.mall || null;

  if (requestedStore) {
    const matched = stores.filter(
      (s) => s.id === requestedStore || normalizeQuery(s.name) === normalizeQuery(requestedStore) || normalizeQuery(storeShortName(s.name)) === normalizeQuery(requestedStore)
    );
    const store = matched[0] || null;
    const storeName = store ? store.name : requestedStore;
    const short = store ? storeShortName(store.name) : requestedStore;
    const mall = store?.mall || '';
    const anchors = uniqueBy([short, mall].filter(Boolean), (x) => x);
    for (const anchor of anchors) {
      for (const word of ['通行认证', '通行证 到货', '通行认证 上新', '通行认证 补货', '通行认证 余量', '怪奇梦魇']) {
        push({
          query: `${anchor} 明日方舟 ${word} ${cityName}`.replace(/\s+/g, ' '),
          dimension: 'store',
          city: city.id,
          store_id: store?.id || null,
          anchor,
          reason: `门店/商场锚点「${anchor}」+ 方舟商品词「${word}」`,
          ...(matched.length > 1
            ? {
                store_ambiguous: true,
                candidate_stores: matched.map((s) => ({ id: s.id, name: s.name, mall: s.mall || '' })),
                note: `匹配到 ${matched.length} 家同名/同短名门店，需补 --store 全名或加商场名；未指定分店时不推断库存`,
              }
            : {}),
        });
      }
    }
    for (const group of CITY_EVENT_GROUPS) {
      for (const word of group.terms.slice(0, 2)) {
        push({
          query: `${short} 明日方舟 ${word} ${cityName}`.replace(/\s+/g, ' '),
          dimension: 'store',
          city: city.id,
          store_id: store?.id || null,
          anchor: short,
          event_group: group.id,
          reason: `门店锚点「${short}」+ ${group.label}词「${word}」`,
        });
      }
    }
  }

  if (requestedBrand) {
    const matched = brandMatches(stores, requestedBrand);
    const branchShorts = uniqueBy(matched.map((s) => storeShortName(s.name)), (x) => x);
    const anchors = uniqueBy([...branchShorts, requestedBrand], (x) => x);
    for (const anchor of anchors) {
      for (const word of PRODUCT_GROUP.slice(0, 6)) {
        push({
          query: `${anchor} 明日方舟 ${word} ${cityName}`.replace(/\s+/g, ' '),
          dimension: 'brand',
          city: city.id,
          brand: requestedBrand,
          anchor,
          reason: `品牌「${requestedBrand}」+ 方舟商品词「${word}」`,
          ...(matched.length > 1
            ? {
                branch_ambiguous: true,
                candidate_stores: matched.map((s) => ({ id: s.id, name: s.name, mall: s.mall || '' })),
                note: `品牌「${requestedBrand}」在${cityName}有 ${matched.length} 家分店，需加商圈/商场名再检索；不推断单店库存`,
              }
            : {}),
        });
      }
    }
    for (const group of CITY_EVENT_GROUPS) {
      for (const word of group.terms) {
        push({
          query: `${requestedBrand} 明日方舟 ${word} ${cityName}`.replace(/\s+/g, ' '),
          dimension: 'brand',
          city: city.id,
          brand: requestedBrand,
          anchor: requestedBrand,
          event_group: group.id,
          reason: `品牌「${requestedBrand}」+ ${group.label}词「${word}」`,
        });
      }
    }
  }

  if (requestedMall) {
    const place = findPlaceForAlias(config, requestedMall);
    const anchor = place?.canonical || requestedMall;
    for (const word of PRODUCT_GROUP.slice(0, 5)) {
      push({
        query: `${anchor} 明日方舟 ${word} ${cityName}`.replace(/\s+/g, ' '),
        dimension: 'mall',
        city: city.id,
        place_id: place?.id || null,
        anchor,
        reason: `商场/商圈「${anchor}」+ 方舟商品词「${word}」`,
      });
    }
    for (const group of CITY_EVENT_GROUPS) {
      for (const word of group.terms.slice(0, 2)) {
        push({
          query: `${anchor} 明日方舟 ${word} ${cityName}`.replace(/\s+/g, ' '),
          dimension: 'mall',
          city: city.id,
          place_id: place?.id || null,
          anchor,
          event_group: group.id,
          reason: `商场/商圈「${anchor}」+ ${group.label}词「${word}」`,
        });
      }
    }
  }

  if (requestedDistrict) {
    const place = findPlaceForAlias(config, requestedDistrict);
    const aliases = place ? aliasesOfPlace(place).slice(0, 2) : [requestedDistrict];
    const canonical = place?.canonical || requestedDistrict;
    for (const alias of aliases) {
      push({
        query: `${alias} 明日方舟 通行证 线下 哪家 ${cityName}`.replace(/\s+/g, ' '),
        dimension: 'district',
        city: city.id,
        place_id: place?.id || null,
        anchor: alias,
        reason: `商圈「${canonical}」+ 实搜句式「线下 哪家」`,
      });
    }
    const primary = aliases[0];
    for (const word of ['到货', '上新', '补货', '余量', '盲抽 实抽', '战果']) {
      push({
        query: `${primary} 明日方舟 通行认证 ${word} ${cityName}`.replace(/\s+/g, ' '),
        dimension: 'district',
        city: city.id,
        place_id: place?.id || null,
        anchor: primary,
        reason: `商圈「${canonical}」+ 商品/讨论词「${word}」`,
      });
    }
    for (const series of GENERIC_SERIES) {
      push({
        query: `${primary} 明日方舟 ${series} ${cityName}`.replace(/\s+/g, ' '),
        dimension: 'district',
        city: city.id,
        place_id: place?.id || null,
        anchor: primary,
        reason: `商圈「${canonical}」+ 系列/角色词「${series}」`,
      });
    }
    for (const extra of config.boxes?.extra || []) {
      push({
        query: `${primary} 明日方舟 通行证 ${extra} ${cityName}`.replace(/\s+/g, ' '),
        dimension: 'district',
        city: city.id,
        place_id: place?.id || null,
        anchor: primary,
        reason: `商圈「${canonical}」+ 届次词「${extra}」`,
      });
    }
    for (const mall of (place?.malls || []).filter((m) => !['人民广场', '五角场'].includes(m))) {
      for (const word of ['明日方舟 通行认证 到货', '明日方舟 通行认证 上新', '明日方舟 怪奇梦魇']) {
        push({
          query: `${mall} ${word} ${cityName}`.replace(/\s+/g, ' '),
          dimension: 'mall',
          city: city.id,
          place_id: place?.id || null,
          anchor: mall,
          reason: `商圈「${canonical}」下商场/店名「${mall}」+ 方舟商品词`,
        });
      }
    }
    for (const storeId of place?.stores || []) {
      const store = stores.find((s) => s.id === storeId);
      if (!store) continue;
      const short = storeShortName(store.name);
      for (const word of ['明日方舟 通行认证 到货', '明日方舟 通行认证 上新', '明日方舟 怪奇梦魇']) {
        push({
          query: `${short} ${word} ${cityName}`.replace(/\s+/g, ' '),
          dimension: 'store',
          city: city.id,
          store_id: store.id,
          anchor: short,
          reason: `商圈「${canonical}」下门店「${short}」+ 方舟商品词`,
        });
      }
    }
    for (const group of CITY_EVENT_GROUPS) {
      for (const word of group.terms.slice(0, 2)) {
        push({
          query: `${primary} 明日方舟 ${word} ${cityName}`.replace(/\s+/g, ' '),
          dimension: 'district',
          city: city.id,
          place_id: place?.id || null,
          anchor: primary,
          event_group: group.id,
          reason: `商圈「${canonical}」+ ${group.label}词「${word}」`,
        });
      }
    }
  }

  if (requestedBox) {
    const raw = String(requestedBox).replace(/\s+/g, '');
    const numeric = raw.match(/^(\d{1,3})(?:\.0)?(?:期|弹|盒)?$/);
    const key = numeric ? `${numeric[1]}.0` : raw;
    const variants = uniqueBy([raw, key, ...(config.boxes?.extra || [])].filter(Boolean), (x) => x);
    const catalogNos = config.boxes?.nos || [];
    const extraNos = config.boxes?.extra || [];
    for (const variant of variants) {
      const vNum = variant.match(/^(\d{1,3})(?:\.0)?(?:期|弹|盒)?$/);
      const vKey = vNum ? `${vNum[1]}.0` : variant;
      const inCatalog = catalogNos.includes(vKey);
      const extraOnly = !inCatalog && extraNos.includes(variant);
      for (const word of ['', ...BOX_WORDS]) {
        push({
          query: `明日方舟 通行认证 ${variant}${word ? ' ' + word : ''} ${cityName}`.replace(/\s+/g, ' '),
          dimension: 'box',
          city: city.id,
          box_no: variant,
          in_catalog: inCatalog,
          ...(extraOnly ? { extra_candidate: true } : {}),
          reason: inCatalog
            ? `公开目录盒号「${variant}」+ ${cityName} / 讨论词「${word || '基础'}」`
            : extraOnly
              ? `届次词「${variant}」不在当前公开目录，仅作人工检索线索，需核查是否真实在售`
              : `届次词「${variant}」不在当前目录，作为人工检索线索`,
        });
      }
    }
    for (const group of CITY_EVENT_GROUPS) {
      for (const word of group.terms.slice(0, 2)) {
        push({
          query: `${cityName} 明日方舟 ${key} ${word}`.replace(/\s+/g, ' '),
          dimension: 'box',
          city: city.id,
          box_no: key,
          in_catalog: catalogNos.includes(key),
          event_group: group.id,
          reason: `盒号「${key}」+ ${cityName} + ${group.label}词「${word}」`,
        });
      }
    }
  }

  if (!requestedStore && !requestedDistrict && !requestedBox && !requestedBrand && !requestedMall) {
    if (config.fine && (config.places || []).length > 0) {
      for (const place of config.places || []) {
        if (place.type !== 'district') continue;
        const primary = aliasesOfPlace(place)[0] || place.canonical;
        push({
          query: `${primary} 明日方舟 通行证 线下 哪家`,
          dimension: 'district',
          city: city.id,
          place_id: place.id,
          anchor: primary,
          reason: `默认商圈「${place.canonical}」+ 实搜句式`,
        });
        for (const word of ['通行认证 到货', '通行认证 上新', '通行认证 补货', '通行认证 余量']) {
          push({
            query: `${primary} 明日方舟 ${word}`,
            dimension: 'district',
            city: city.id,
            place_id: place.id,
            anchor: primary,
            reason: `默认商圈「${place.canonical}」+ 商品词「${word}」`,
          });
        }
        for (const group of CITY_EVENT_GROUPS) {
          for (const word of group.terms.slice(0, 2)) {
            push({
              query: `${primary} 明日方舟 ${word} ${cityName}`.replace(/\s+/g, ' '),
              dimension: 'district',
              city: city.id,
              place_id: place.id,
              anchor: primary,
              event_group: group.id,
              reason: `默认商圈「${place.canonical}」+ ${group.label}词「${word}」`,
            });
          }
        }
      }
      for (const box of (config.boxes?.nos || []).slice(0, 3)) {
        for (const word of ['到货', '上新']) {
          push({
            query: `明日方舟 通行认证 ${box} ${word} ${cityName}`.replace(/\s+/g, ' '),
            dimension: 'box',
            city: city.id,
            box_no: box,
            in_catalog: true,
            reason: `默认目录盒号「${box}」+「${word}」`,
          });
        }
      }
      for (const group of CITY_EVENT_GROUPS) {
        push({
          query: `${cityName} 明日方舟 ${group.label} ${group.terms[0]}`.replace(/\s+/g, ' '),
          dimension: 'city_overview',
          city: city.id,
          event_group: group.id,
          anchor: cityName,
          reason: `${cityName}城市概览 + ${group.label}词「${group.terms[0]}」`,
        });
      }
    } else {
      // 非精细城市（其余 17 城）：基础词表 + 城市名 + 盒号/商品/攻略/开闭店关键词。
      for (const word of BASE_CITY_WORDS) {
        push({
          query: `${cityName} ${word}`.replace(/\s+/g, ' '),
          dimension: 'city_base',
          city: city.id,
          anchor: cityName,
          reason: `${cityName}基础词表「${word}」`,
        });
      }
      for (const group of CITY_EVENT_GROUPS) {
        for (const word of group.terms) {
          push({
            query: `${cityName} 明日方舟 ${word}`.replace(/\s+/g, ' '),
            dimension: 'city_base',
            city: city.id,
            event_group: group.id,
            anchor: cityName,
            reason: `${cityName}基础词表 + ${group.label}词「${word}」`,
          });
        }
      }
      for (const box of (config.boxes?.nos || []).slice(0, 3)) {
        for (const word of ['到货', '上新']) {
          push({
            query: `明日方舟 通行认证 ${box} ${word} ${cityName}`.replace(/\s+/g, ' '),
            dimension: 'box',
            city: city.id,
            box_no: box,
            in_catalog: true,
            reason: `目录盒号「${box}」+ ${cityName} +「${word}」`,
          });
        }
      }
    }
  }

  const deduped = dedupeQueries(plan).slice(0, max).map((item, index) => ({
    order: index + 1,
    ...item,
  }));
  return {
    city: city.id,
    city_name: city.name,
    city_prefix: city.prefix,
    scope: config.scope,
    contract_source: cityCtx.contract.source,
    lane: config.lane,
    synthetic: false,
    max,
    count: deduped.length,
    queries: deduped,
  };
}

// ---- 线索分析 ----
const HARD_EXCLUDE = [
  { terms: ['代购', '换卡', '换谷', '置换'], code: 'reseller_or_swap' },
  { terms: ['纯线上', '线上买', '仅线上', '网店'], code: 'online_only' },
  { terms: ['拼团', '团购', '开团'], code: 'group_buy' },
  { terms: ['私人摊位', '个人摊位', '私摊'], code: 'private_stall', verify: true },
];
const VERIFY_SIGNAL = [
  { terms: ['快闪', '快闪店'], code: 'popup_event' },
  { terms: ['预告', '即将上架', '预计上架'], code: 'preorder_or_preview' },
  { terms: ['二手', '中古', '转卖', '出物'], code: 'second_hand_or_resale' },
  { terms: ['放生', '灭火器旁', '消防栓旁'], code: 'unusual_place' },
  { terms: ['日期未知', '日期不详', '不知道日期'], code: 'date_unknown' },
  { terms: ['不确定', '待确认', '好像', '听说', '可能', '疑似'], code: 'uncertain_wording' },
];
// 搬迁/开闭店信号：涉及门店状态变化，绝不当作单纯到货候选。
const RELOCATION_TERMS = ['搬迁', '搬家', '迁址', '搬到', '新址', '旧址', '闭店', '撤店', '关店', '停业', '暂停营业', '转让', '搬走', '迁走'];

function detectBoxNumbers(config, text) {
  const found = [];
  const seen = new Set();
  const add = (no, source) => {
    const key = normalizeQuery(no);
    if (seen.has(key)) return;
    seen.add(key);
    found.push({
      box_no: no,
      in_catalog: (config.boxes?.nos || []).includes(no),
      source,
    });
  };
  for (const no of config.boxes?.nos || []) {
    const re = new RegExp(`(^|[^\\d.])${no.replace('.', '\\.')}(?![\\d.])`);
    if (re.test(text)) add(no, 'catalog');
  }
  for (const extra of config.boxes?.extra || []) {
    // 目录外届次词同样要求数字边界，避免「149期」误命中「49期」、「149.0」误命中「49.0」。
    const re = new RegExp(`(^|[^\\d.])${String(extra).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\d.])`);
    if (re.test(text)) add(extra, 'extra');
  }
  return found;
}

function extractSeriesTerms(config, text) {
  const terms = [];
  for (const group of config.terms || []) {
    for (const t of group.terms || []) {
      if (GENERIC_SERIES.includes(t) && text.includes(t)) terms.push(t);
    }
  }
  return uniqueBy(terms, (x) => x);
}

export function analyzeLead(lead, options = {}) {
  const baseConfig = options.baseConfig || options.config || loadKeywordConfig();
  const config = options.cityCtx ? (options.config || options.cityCtx.config) : (options.config || baseConfig);
  // 城市上下文：默认上海，与配置/词表解耦，支持多城门店按城市过滤。
  // 显式传入 options.config 时同时作为城市词表的基础，避免自定义地点/词库被默认配置覆盖。
  const cityCtx = options.cityCtx
    ? options.cityCtx
    : resolveCityContext({
        city: options.city || 'shanghai',
        config,
        root: options.root,
        cities: options.cities,
        cityLexicon: options.cityLexicon,
      });
  const targetCity = cityCtx.city;
  const effectiveConfig = options.cityCtx ? config : cityCtx.config;
  const allStores = options.stores || [];
  const stores = storesForCity(allStores, targetCity);
  const published = options.publishedObservations || [];
  const storeReferenced = options.storeReferencedSources || [];
  const publishedMatch = findPublishedMatch(lead, published);
  const storeReferencedMatch = findStoreReferencedMatch(lead, storeReferenced);
  const { text: cleaned, risks } = sanitizeText(lead?.text || '');
  const kind = lead?.kind || 'player';
  const reasons = [];
  const verifyReasons = [];
  const excludeReasons = [];

  const ctx = effectiveConfig.context || {};
  const arkTerms = containsAny(cleaned, ctx.arknights);
  const otherTerms = containsAny(cleaned, ctx.otherIp);
  const nonMerch = containsAny(cleaned, ctx.nonMerch);
  const storeResolution = resolveStoresDetailed(cleaned, stores, effectiveConfig);
  const storeMatches = storeResolution.stores;
  const unresolvedBrands = storeResolution.unresolved;
  const exactStoreMatches = stores.filter((st) => cleaned.includes(st.name));
  const multiBrandStores = exactStoreMatches.length === 0 && new Set(storeMatches.map((st) => storeShortName(st.name))).size < storeMatches.length;
  const placeHits = resolvePlace(effectiveConfig, cleaned);
  // 人工录入校验：仅在显式 manual/携带 URL/store_evidence 时启用，保持旧调用兼容。
  const manualCheck = validateManualLead(lead, { today: options.today });
  const stallHints = findStallHints(effectiveConfig, cleaned);
  const typoHints = findTypoHints(effectiveConfig, cleaned);

  // 多 IP 公告分段：只保留明确方舟语境段的盒号与系列词，其他 IP 数字一律不关联。
  const segments = splitSegments(cleaned);
  const keptBoxes = [];
  const keptSeries = [];
  const ignoredOtherIp = [];
  let mixedIpSegment = false;
  for (const segment of segments) {
    const segArk = containsAny(segment, ctx.arknights);
    const segOther = containsAny(segment, ctx.otherIp);
    if (segOther.length > 0 && segArk.length === 0) {
      const nums = segment.match(/\d{1,3}(?:\.\d)?/g) || [];
      if (nums.length > 0) ignoredOtherIp.push({ box_like: nums, reason: 'other_ip_segment_ignored' });
      continue;
    }
    if (segArk.length > 0 && segOther.length > 0) mixedIpSegment = true;
    if (segArk.length > 0 || !segOther.length) {
      for (const b of detectBoxNumbers(effectiveConfig, segment)) keptBoxes.push(b);
      for (const s of extractSeriesTerms(effectiveConfig, segment)) keptSeries.push(s);
    }
  }
  // 方舟段内的排除/负向/询问词才参与判定：其他 IP 段不参与。
  const arkScopedText = segments
    .filter((segment) => containsAny(segment, ctx.arknights).length > 0 || containsAny(segment, ctx.otherIp).length === 0)
    .join(' ');
  const boxes = uniqueBy(keptBoxes, (b) => b.box_no);
  const series = uniqueBy(keptSeries, (s) => s);

  // 同义词/单字“舟”需关联语境：须伴随上海/门店/商圈/盒号或明确的方舟长词才算方舟语境。
  const seriesBootstraps = series.length > 0;
  const weakTerms = containsAny(cleaned, ctx.weakTerms || ['舟', '舟游', '舟谷', '舟通行证', '通行认证', '通行证']);
  const weakAlias = !arkTerms.length && !seriesBootstraps && weakTerms.length > 0;
  const hasPlaceAnchor = storeMatches.length > 0 || placeHits.length > 0 || stallHints.length > 0 || Boolean(lead?.store_evidence);
  const arkContext = arkTerms.length > 0 || seriesBootstraps || (weakAlias && (hasPlaceAnchor || boxes.some((b) => b.in_catalog)));
  if (weakAlias && !arkContext) verifyReasons.push('alias_requires_context');
  const hasAnchor = arkContext || boxes.length > 0 || hasPlaceAnchor;
  const weakOnly = !arkContext && boxes.length === 0 && series.length === 0;
  if (weakOnly && otherTerms.length > 0) {
    excludeReasons.push('other_ip_only');
  }

  // 地点冲突/歧义/人工提示。
  const placeNames = placeHits.map((h) => h.place);
  const hasBailian = placeNames.some((p) => p.id === 'bailian-zx') || /百联ZX(?!造趣场)/.test(cleaned);
  const hasZaoqu = placeNames.some((p) => p.id === 'wujiaochang-zaoqu') || cleaned.includes('造趣场');
  if (hasBailian && hasZaoqu) verifyReasons.push('place_conflict_bailianzx_vs_zaoqu');
  if (placeNames.some((p) => p.id === 'dimei')) verifyReasons.push('place_ambiguous_dimei');
  // 华盛小亭/华盛街仅当文本未命中所属已入库华盛门店（如 store-sh-052/054/055）时才按“纯地标”提示；
  // 明确写出已入库门店时按真实门店解析，不误判为纯地标。异写/仅地标/未入库仍保留 landmark_not_store。
  const matchedHuashengStore = storeMatches.some((store) =>
    storePlaceIds(store, effectiveConfig.places || []).includes('huasheng')
  );
  if (placeNames.some((p) => p.id === 'huasheng') && !matchedHuashengStore) {
    verifyReasons.push('landmark_not_store');
  }
  if (stallHints.length > 0) verifyReasons.push('stall_clue_needs_manual');
  if (typoHints.length > 0) verifyReasons.push('typo_hint_manual_only');
  if (boxes.some((b) => !b.in_catalog)) verifyReasons.push('box_not_in_catalog');
  if (mixedIpSegment) verifyReasons.push('multi_ip_mixed_segment');

  // 新候选必须同时具备明确目录内盒号与补货/到货等库存信号；缺任一保持待核。
  // 只按方舟语境段判断，避免把其他 IP 段或楼层/门牌/日期/时间里的数字当作盒号或到货信号。
  if (!boxes.some((b) => b.in_catalog)) verifyReasons.push('no_catalog_box');
  const stockSignals = containsAny(arkScopedText, STOCK_TERMS);
  if (stockSignals.length === 0) verifyReasons.push('no_stock_signal');

  // 跨城 / 无门店或地点 / 无货与询问 / 排除词。
  // 城市契约：默认上海（兼容旧调用）；可选 options.city 切换目标城市，跨城他城严格区分不误判。
  const otherPlaceIds = new Set(targetCity.id === 'shanghai' ? [] : []);
  const cityMentions = detectCityMentions(cleaned, cityCtx.contract, { targetCityId: targetCity.id, lexicon: cityCtx.lexicon });
  const targetMention = cityMentions.some((m) => m.city_id === targetCity.id);
  const otherCityMentions = cityMentions.filter((m) => m.city_id !== targetCity.id);
  // 词表之外的已知外地城市（如舟山/宁波）仍按跨城提示处理，但不能误伤本城商圈或上海路名。
  const targetAliases = [targetCity.name, ...((cityCtx.lexicon?.cities?.[targetCity.id]?.aliases) || [])];
  let extraOtherCities = (effectiveConfig.intents?.crossCity || []).filter(
    (name) => !targetAliases.some((a) => a.includes(name) || name.includes(a))
  );
  const roadMask = new RegExp(
    (targetCity.id === 'shanghai' ? SHANGHAI_LOCAL_ROAD_PATTERN : SHANGHAI_ROAD_PATTERN).source,
    'g'
  );
  const extraCross = containsAny(
    cleaned.replace(roadMask, ' '),
    [...extraOtherCities, ...EXTRA_CROSS_CITY]
  );
  const otherCityNames = otherCityMentions.map((m) => m.name);
  // 旧上海口径：只有“外地城市名且未提上海”才排除；提到上海则转跨城提示。
  if (extraCross.length > 0 && !targetMention && !cleaned.includes(targetCity.name)) excludeReasons.push('cross_city');
  else if (extraCross.length > 0) verifyReasons.push('cross_city_mention');
  // 多城口径：提到其他契约城市即视为跨城（即使同时提目标城市也转待核，不当作本城）。
  // 目标城市为上海时同样覆盖全部 20 城契约（如昆明/天津），不再只依赖旧 crossCity 列表。
  if (otherCityNames.length > 0) {
    const mentionsTarget = targetMention || cleaned.includes(targetCity.name);
    if (!mentionsTarget) {
      excludeReasons.push('cross_city');
    } else {
      verifyReasons.push('cross_city_mention');
    }
    if (targetCity.id !== 'shanghai') verifyReasons.push('other_city_mentioned');
  }
  // 人工同分店证据可在文本未写店名时补足门店锚点（仅标记待人工确认，不自动归并）。
  const textResolvedStoreIds = uniqueBy(storeMatches.map((s) => s.id), (x) => x);
  let evidenceStoreMatches = [];
  if (manualCheck.manual && manualCheck.evidence) {
    const ev = manualCheck.evidence;
    if (ev.store_id) evidenceStoreMatches = stores.filter((s) => s.id === ev.store_id);
    if (evidenceStoreMatches.length === 0 && ev.store_name) {
      evidenceStoreMatches = stores.filter((s) => {
        const q = normalizeQuery(ev.store_name);
        return normalizeQuery(s.name).includes(q) || normalizeQuery(storeShortName(s.name)).includes(q);
      });
    }
    if (evidenceStoreMatches.length > 0 && storeMatches.length === 0) {
      storeMatches.push(...evidenceStoreMatches);
    }
  }
  if (storeMatches.length === 0 && placeNames.length === 0 && stallHints.length === 0 && !(manualCheck.manual && manualCheck.evidence)) {
    verifyReasons.push('no_store_or_place');
  }
  // 门店的跨城校验：门店数据必须属于目标城市，绝不应把其他城市同名门店归入本城。
  const mismatchedCityStores = storeMatches.filter((s) => s.city && s.city !== targetCity.id);
  if (mismatchedCityStores.length > 0) {
    verifyReasons.push('cross_city_store_mismatch');
    excludeReasons.push('cross_city');
  }
  if (storeMatches.length > 1 && placeNames.length === 0) verifyReasons.push('store_ambiguous');
  if (storeMatches.length > 1) verifyReasons.push('store_multiple_mentions');
  if (multiBrandStores) verifyReasons.push('brand_multiple_stores');
  if (unresolvedBrands.length > 0) verifyReasons.push('store_branch_unresolved');
  // 同帖提到「隔壁/旁边/对面」等相邻店时，不能默认归为其中一家门店的目击。
  if (storeMatches.length > 0 && /隔壁|旁边|对面|邻店/.test(cleaned)) verifyReasons.push('neighbor_store_mention');
  // 搬迁/开闭店线索：涉及门店状态变化，保持待核且不当作到货候选。
  const relocation = containsAny(arkScopedText, RELOCATION_TERMS);
  if (relocation.length > 0) verifyReasons.push('relocation_or_closure_mention');
  const negative = containsAny(arkScopedText, effectiveConfig.intents?.negative || []);
  const ask = containsAny(arkScopedText, effectiveConfig.intents?.ask || []);
  const questionMark = /[?？]/.test(arkScopedText);
  let observedValid = false;
  if (typeof lead?.observed_at === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(lead.observed_at)) {
    const d = new Date(`${lead.observed_at}T00:00:00Z`);
    observedValid = !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === lead.observed_at;
  }
  const dateText = arkScopedText
    .replace(/概率\s*\d+\s*\/\s*\d+|每款[^，。；]*\d+\s*\/\s*\d+/g, ' ')
    .replace(/\d{1,2}\s*\/\s*\d{1,2}\s*(?:号?(?:出)?口|号线)/g, ' ')
    .replace(/(?:地铁|出入口)\s*\d{1,2}\s*\/\s*\d{1,2}/g, ' ');
  const hasDate = Boolean(
    observedValid ||
      /20\d{2}[-/年]\d{1,2}[-/月]\d{1,2}|\d{1,2}月\d{1,2}日|\d{1,2}\/\d{1,2}(?!\d|\s*月)|今天|昨天|今日|刚刚/.test(dateText)
  );
  if (!hasDate) verifyReasons.push('date_unknown');
  if (negative.length > 0) verifyReasons.push('no_stock_or_sold_out_mention');
  if (ask.length > 0 || questionMark) verifyReasons.push('question_or_asking');
  for (const rule of HARD_EXCLUDE) {
    if (containsAny(arkScopedText, rule.terms).length > 0) {
      if (rule.verify) verifyReasons.push(rule.code);
      else excludeReasons.push(rule.code);
    }
  }
  for (const rule of VERIFY_SIGNAL) {
    if (containsAny(arkScopedText, rule.terms).length > 0) verifyReasons.push(rule.code);
  }
  if (risks.length > 0) verifyReasons.push(...risks);
  if (nonMerch.length > 0 && !arkContext) verifyReasons.push('non_merch_context');
  if (!hasAnchor && verifyReasons.length === 0) verifyReasons.push('no_arknights_anchor');

  // 去重原因编码：已收观测（精确历史目击）优先，其次区分「同店已引用但尚未成观测」。
  // 跨分店引用、多店同帖均不归并吞掉，仍保留原核查理由与人工复核入口。
  if (publishedMatch) verifyReasons.push('already_recorded');
  let storeSourceReferenced = false;
  let storeReferenceOtherBranch = false;
  let storeReferenceMultiStore = false;
  let storeReferencedStoreIds = [];
  if (!publishedMatch && storeReferencedMatch.length > 0) {
    storeReferencedStoreIds = [...new Set(storeReferencedMatch.map((s) => s.store_id).filter(Boolean))];
    const resolvedIds = uniqueBy(storeMatches.map((s) => s.id), (x) => x);
    const referencedHere = storeReferencedStoreIds.some((id) => resolvedIds.includes(id));
    if (resolvedIds.length === 1 && referencedHere) {
      storeSourceReferenced = true;
      verifyReasons.push('store_source_referenced');
    } else if (resolvedIds.length > 1 && referencedHere) {
      storeReferenceMultiStore = true;
      verifyReasons.push('store_reference_multiple_stores');
    } else {
      storeReferenceOtherBranch = true;
      verifyReasons.push('store_reference_other_store');
    }
  }
  const matchedTerms = uniqueBy(
    [
      ...arkTerms,
      ...containsAny(arkScopedText, effectiveConfig.terms?.flatMap((g) => (g.id === 'product' || g.id === 'player' ? g.terms : [])) || []),
      ...series,
    ],
    (x) => x
  );

  // 人工录入校验（已在函数开头计算）。
  if (manualCheck.manual && manualCheck.reasons.length > 0) {
    verifyReasons.push(...manualCheck.reasons);
    if (lead?.manual === true && manualCheck.reasons.some((r) => r.startsWith('manual_'))) {
      // 显式人工录入硬性字段不合格时不得成为候选；旧调用只转待核。
      excludeReasons.push('manual_entry_invalid');
    }
  }
  const authority = classifySourceAuthority(lead, { repostWording: analyzeRepostWording(cleaned) });
  const repostWording = analyzeRepostWording(cleaned);
  if (manualCheck.manual) {
    // 同分店证据：人工选择的 store_evidence 必须与文本/已解析门店一致，跨城不误判，冲突则待核。
    if (manualCheck.evidence) {
      const ev = manualCheck.evidence;
      const evCity = ev.city ? resolveCity(cityCtx.contract, ev.city) : null;
      if (ev.city && evCity && evCity.id !== targetCity.id) {
        verifyReasons.push('store_evidence_city_mismatch');
      }
      if (ev.store_id && !stores.some((s) => s.id === ev.store_id)) {
        verifyReasons.push('store_evidence_store_not_in_city');
      }
      if (ev.store_name && !stores.some((s) => normalizeQuery(s.name).includes(normalizeQuery(ev.store_name)) || normalizeQuery(storeShortName(s.name)).includes(normalizeQuery(ev.store_name)))) {
        verifyReasons.push('store_evidence_store_not_in_city');
      }
      const evidenceStoreIds = [ev.store_id, ...stores.filter((s) => ev.store_name && (normalizeQuery(s.name).includes(normalizeQuery(ev.store_name)) || normalizeQuery(storeShortName(s.name)).includes(normalizeQuery(ev.store_name)))).map((s) => s.id)].filter(Boolean);
      const resolvedIds = uniqueBy(storeMatches.map((s) => s.id), (x) => x);
      if (evidenceStoreIds.length > 0 && resolvedIds.length > 0 && !evidenceStoreIds.some((id) => resolvedIds.includes(id))) {
        verifyReasons.push('store_evidence_mismatch');
      } else if (evidenceStoreIds.length > 0 && textResolvedStoreIds.length === 0) {
        // 文本未给出门店名时，同分店证据补足门店锚点并标注（仍待人工确认，不自动归并）。
        verifyReasons.push('store_evidence_only_manual_confirm');
      }
    }
  }
  if (repostWording.repost) verifyReasons.push('repost_wording_needs_manual');
  // 搬迁/闭店涉及门店状态，不作为可候选的到货线索；明确排除需求的搬迁类已由迁址词标注为待人工核查。
  const isRelocation = relocation.length > 0;
  const allReasons = [...new Set([...excludeReasons, ...verifyReasons])];
  let decision = 'candidate';
  if (excludeReasons.length > 0) decision = 'exclude';
  else if (verifyReasons.length > 0) decision = 'verify';
  const nextStepByDecision = {
    candidate: '人工复核来源与门店公告/到店事实；仅记录结构化线索，不代表有库存，不转地图或 Issue。',
    verify: '人工补证或排除：核对门店/商场/日期与来源独立性；不作为有货依据，不转地图或 Issue。',
    exclude: '排除，不进入核查队列；不记录原文、URL 参数或用户标识。',
  };
  const alreadyRecorded = Boolean(publishedMatch);
  const summaryParts = [
    alreadyRecorded
      ? '已收录（待复核，不重复投稿）'
      : storeSourceReferenced
        ? '门店资料已引用（待复核，未成观测，不按全新线索）'
        : storeReferenceMultiStore
          ? '门店资料已引用且多店提及（待复核，不按全新线索）'
          : decision === 'candidate'
        ? '候选（待人工核查）'
        : decision === 'verify'
          ? '需核查'
          : '排除',
    `类型=${kind}`,
    matchedTerms.length ? `命中词=${matchedTerms.join('/')}` : '命中词=无',
    boxes.length ? `盒号=${boxes.map((b) => `${b.box_no}${b.in_catalog ? '' : '(目录外)'}`).join('/')}` : '盒号=无',
    placeNames.length ? `地点=${uniqueBy(placeNames, (p) => p.id).map((p) => p.canonical).join('/')}` : '地点=无',
    storeMatches.length ? `门店=${uniqueBy(storeMatches, (s) => s.id).map((s) => s.name).join('/')}` : '门店=无',
    allReasons.length ? `理由=${allReasons.join('/')}` : '理由=方舟语境+明确门店/地点',
  ];

  const nextStep = isRelocation
    ? '疑似搬迁/开闭店线索：人工核对旧店状态、新址与原公告日期；不作为到货库存依据，不转地图或 Issue，核实后走现有撤店/新增流程。'
    : alreadyRecorded
      ? '已发布于公开数据来源：不重复投稿，仅在新日期/新盒号时人工复核并另立线索。'
      : storeSourceReferenced
        ? '同一门店资料已引用该笔记，但未收为公开观测：不作为全新线索，不重复投稿；仅在新观测事实时人工复核。'
        : storeReferenceMultiStore
          ? '该笔记已见于其中一家门店资料，但同帖涉及多店：不归并为单店已用，需人工核对归属与独立性。'
          : storeReferenceOtherBranch
            ? '该笔记已见于其他门店资料：不与当前分店混同，需人工核对是否另店引用或跨店误写。'
            : nextStepByDecision[decision];
  return {
    decision,
    inventory_claim: 'none',
    kind,
    city: targetCity.id,
    city_name: targetCity.name,
    source_authority: authority,
    synthetic: Boolean(lead?.synthetic),
    manual_entry: manualCheck.manual,
    summary: summaryParts.join('；') + `；来源=${authority}` + '；下一步：' + nextStep,
    next_step: nextStep,
    reasons: allReasons,
    already_recorded: alreadyRecorded,
    store_source_referenced: storeSourceReferenced,
    relocation_suspected: isRelocation,
    evidence: {
      published_observation_ids: alreadyRecorded ? publishedMatch.map((p) => p.id).filter(Boolean) : [],
      published_store_ids: alreadyRecorded ? [...new Set(publishedMatch.map((p) => p.store_id).filter(Boolean))] : [],
      store_referenced_store_ids:
        storeSourceReferenced || storeReferenceOtherBranch || storeReferenceMultiStore ? storeReferencedStoreIds : [],
      matched_terms: matchedTerms,
      box_nos: boxes.map((b) => b.box_no),
      boxes_in_catalog: boxes.filter((b) => b.in_catalog).map((b) => b.box_no),
      boxes_out_of_catalog: boxes.filter((b) => !b.in_catalog).map((b) => b.box_no),
      series_terms: series,
      places: uniqueBy(placeNames, (p) => p.id).map((p) => p.canonical),
      stores: uniqueBy(storeMatches, (s) => s.id).map((s) => ({ id: s.id, name: s.name })),
      stall_hints: stallHints,
      typo_hints: typoHints,
      ignored_other_ip_segments: ignoredOtherIp.length,
      ...(manualCheck.manual
        ? {
            manual_source_key: manualCheck.source_key,
            store_evidence: manualCheck.evidence ? { ...manualCheck.evidence } : null,
          }
        : {}),
      ...(relocation.length > 0 ? { relocation_terms: relocation } : {}),
      repost_wording: repostWording.repost,
      copied_official_wording: repostWording.copied_official,
    },
  };
}

export function analyzeBatch(leads, options = {}) {
  const cityCtx = options.cityCtx || resolveCityContext({
    city: options.city || 'shanghai',
    config: options.config || loadKeywordConfig(),
    root: options.root,
    cities: options.cities,
    cityLexicon: options.cityLexicon,
  });
  const config = cityCtx.config;
  const stores = options.stores || [];
  const publishedObservations = options.publishedObservations || [];
  const storeReferencedSources = options.storeReferencedSources || [];
  const results = [];
  const seenSourceFacts = new Map();
  const seenContentFacts = new Map();
  const seenAuthorityFacts = new Map();
  for (let index = 0; index < (leads || []).length; index++) {
    const lead = leads[index];
    const result = analyzeLead(lead, {
      cityCtx,
      config,
      baseConfig: options.config,
      stores,
      publishedObservations,
      storeReferencedSources,
      today: options.today,
    });
    // 同来源（统一无参标准化 source_key）+ 同门店/盒号/日期事实的后续条目降级为核查。
    const sourceKey = normalizeSourceKey(result.evidence.manual_source_key || leadSourceKey(lead));
    const factKey = sourceKey
      ? `${sourceKey}|${result.evidence.stores.map((s) => s.id).join(',')}|${result.evidence.box_nos.join(',')}|${lead?.observed_at || ''}`
      : null;
    let duplicateReason = null;
    if (factKey) {
      if (seenSourceFacts.has(factKey)) duplicateReason = 'same_source_duplicate';
      else seenSourceFacts.set(factKey, true);
    }
    // 跨 URL 转载去重：同城市 + 同门店/盒号/日期 + 文本指纹 + 同来源权威（官方/社区各算一类）。
    const authority = result.source_authority || 'community';
    const fp = contentFingerprint(lead?.text || '');
    const contentKey = fp
      ? `${cityCtx.city.id}|${authority}|${fp}|${result.evidence.stores.map((s) => s.id).join(',')}|${result.evidence.box_nos.join(',')}|${lead?.observed_at || ''}`
      : null;
    if (!duplicateReason && contentKey) {
      if (seenContentFacts.has(contentKey)) duplicateReason = 'duplicate_repost_content';
      else seenContentFacts.set(contentKey, true);
    }
    if (duplicateReason) {
      result.decision = 'verify';
      result.reasons = [...new Set([...result.reasons, duplicateReason])];
      result.next_step = duplicateReason === 'duplicate_repost_content'
        ? '疑似重复转载：同一内容多链接出现，不重复计数，不作为独立印证；仅人工核查原始出处。'
        : '同来源重复线索：仅人工核查，不重复计数，不作为独立印证。';
      result.summary = result.summary.replace(/^[^；]+/, '需核查') + `；理由=${duplicateReason}；下一步：${result.next_step}`;
    }
    // 独立性：同门店 + 同日期/盒号下，仅计首个官方来源与首个社区来源为独立印证。
    if (!duplicateReason) {
      const factPrefix = `${cityCtx.city.id}|${authority}|${result.evidence.stores.map((s) => s.id).join(',')}|${result.evidence.box_nos.join(',')}|${lead?.observed_at || ''}`;
      if (result.decision === 'candidate' || result.decision === 'verify') {
        if (!seenAuthorityFacts.has(factPrefix)) seenAuthorityFacts.set(factPrefix, index);
        result.independent_evidence = { authority, first_index: seenAuthorityFacts.get(factPrefix), independent_for_fact: seenAuthorityFacts.get(factPrefix) === index };
      }
    }
    results.push({
      decision: result.decision,
      reasons: result.reasons,
      summary: result.summary,
      next_step: result.next_step,
      inventory_claim: result.inventory_claim,
      already_recorded: result.already_recorded,
      store_source_referenced: result.store_source_referenced,
      source_authority: result.source_authority,
      relocation_suspected: Boolean(result.relocation_suspected),
      independent_evidence: result.independent_evidence || null,
      evidence: result.evidence,
    });
  }
  const counts = {
    total: results.length,
    candidate: results.filter((r) => r.decision === 'candidate').length,
    new_candidate: results.filter((r) => r.decision === 'candidate' && !r.already_recorded && !r.store_source_referenced).length,
    verify: results.filter((r) => r.decision === 'verify').length,
    exclude: results.filter((r) => r.decision === 'exclude').length,
    already_recorded: results.filter((r) => r.already_recorded).length,
    store_source_referenced: results.filter((r) => r.store_source_referenced).length,
    duplicate_repost_content: results.filter((r) => r.reasons.includes('duplicate_repost_content')).length,
    relocation_suspected: results.filter((r) => r.relocation_suspected).length,
    official: results.filter((r) => r.source_authority === 'official').length,
    community: results.filter((r) => r.source_authority === 'community').length,
  };
  return {
    mode: 'offline',
    city: cityCtx.city.id,
    city_name: cityCtx.city.name,
    contract_source: cityCtx.contract.source,
    synthetic: (leads || []).every((l) => l?.synthetic === true),
    counts,
    results,
  };
}

// ---- 持续复查队列 ----
function parseStateDate(value, label) {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    throw new Error(`状态文件日期非法（${label}）: 需为 YYYY-MM-DD`);
  }
  const d = new Date(`${value}T00:00:00Z`);
  if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== value) {
    throw new Error(`状态文件日期非法（${label}）: ${value}`);
  }
  return d;
}

// 仅接受本地只读状态对象：键为队列 id 或来源类别 kind，值为 YYYY-MM-DD 或 null/空串（未核查）。
export function normalizeRecheckState(config, rawState) {
  if (rawState === undefined || rawState === null) return { provided: false, byId: {} };
  if (typeof rawState !== 'object' || Array.isArray(rawState)) {
    throw new Error('状态文件需为 JSON 对象，例如 {"store-announcement":"2026-12-29"}');
  }
  const items = config.recheckQueue || [];
  const byId = {};
  const keys = Object.keys(rawState);
  for (const key of keys) {
    const item = items.find((it) => it.id === key) || items.find((it) => it.kind === key);
    if (!item) throw new Error(`状态文件含未知类别: ${key}`);
    if (byId[item.id] !== undefined) throw new Error(`状态文件类别重复: ${key}`);
    byId[item.id] = parseStateDate(rawState[key], key);
  }
  return { provided: true, byId };
}

export function buildRecheckQueue(options = {}) {
  const cityCtx = options.cityCtx || resolveCityContext({
    city: options.city || 'shanghai',
    config: options.config || loadKeywordConfig(),
    root: options.root,
    cities: options.cities,
    cityLexicon: options.cityLexicon,
  });
  const config = cityCtx.config;
  const now = options.now ? new Date(options.now) : new Date();
  const state = options.state !== undefined ? normalizeRecheckState(config, options.state) : null;
  const lastChecked = options.lastChecked || {};
  const priorityRank = { high: 0, medium: 1, low: 2 };
  const priorityLabel = (p) => (typeof p === 'number' ? p : priorityRank[p] ?? 9);
  const queue = (config.recheckQueue || []).map((item) => {
    let last = null;
    let pending = false;
    if (state && state.provided) {
      last = Object.prototype.hasOwnProperty.call(state.byId, item.id) ? state.byId[item.id] : null;
      pending = !last;
    } else {
      if (lastChecked[item.id]) {
        const parsed = new Date(lastChecked[item.id]);
        if (Number.isNaN(parsed.getTime())) throw new Error(`状态日期非法（${item.id}）: ${lastChecked[item.id]}`);
        last = parsed;
      }
    }
    const dueDate = last ? new Date(last.getTime() + item.interval_days * 86400000) : null;
    const overdue = pending ? null : dueDate ? dueDate.getTime() <= now.getTime() : true;
    const overdueDays = last && dueDate ? Math.max(0, Math.floor((now.getTime() - dueDate.getTime()) / 86400000)) : null;
    return {
      id: item.id,
      label: item.label,
      kind: item.kind,
      city: cityCtx.city.id,
      city_name: cityCtx.city.name,
      targets: item.targets || null,
      interval_days: item.interval_days,
      priority: item.priority,
      priority_rank: priorityLabel(item.priority),
      status: pending ? 'pending' : last ? 'checked' : 'unchecked',
      last_checked_at: last ? last.toISOString().slice(0, 10) : null,
      next_due_at: pending ? null : (dueDate || now).toISOString().slice(0, 10),
      due: overdue,
      overdue_days: overdueDays,
      action: item.action,
    };
  });
  // 按时效与优先级排序：待查/到期且逾期久、优先级高在前；未到期按到期日升序。
  const sorted = [...queue].sort((a, b) => {
    const aDue = a.due === true ? 0 : a.due === null ? 1 : 2;
    const bDue = b.due === true ? 0 : b.due === null ? 1 : 2;
    if (aDue !== bDue) return aDue - bDue;
    if (aDue === 0) {
      const d = (b.overdue_days || 0) - (a.overdue_days || 0);
      if (d !== 0 && a.overdue_days !== null && b.overdue_days !== null) return d;
      return (a.priority_rank - b.priority_rank) || ((a.next_due_at || '').localeCompare(b.next_due_at || ''));
    }
    if (aDue === 1) return (a.priority_rank - b.priority_rank) || a.id.localeCompare(b.id);
    return (a.next_due_at || '').localeCompare(b.next_due_at || '') || (a.priority_rank - b.priority_rank);
  });
  return {
    city: cityCtx.city.id,
    city_name: cityCtx.city.name,
    scope: config.scope,
    lane: config.lane,
    synthetic_only_examples: true,
    queue: sorted,
    queue_by_id: queue,
  };
}

// ---- 按城市复查清单与覆盖摘要 ----
// 输入为本批人工整理的线索（已脱敏/合成），结合城市目标、门店与复查队列计算缺口和时效排序。
export function buildCityCoverage(leads, options = {}) {
  const cityCtx = options.cityCtx || resolveCityContext({
    city: options.city || 'shanghai',
    config: options.config || loadKeywordConfig(),
    root: options.root,
    cities: options.cities,
    cityLexicon: options.cityLexicon,
  });
  const analysisConfig = options.config || loadKeywordConfig();
  const city = cityCtx.city;
  const now = options.now ? new Date(options.now) : new Date();
  const nowMs = now.getTime();
  const stores = storesForCity(options.stores || [], city);
  const batch = options.batch || analyzeBatch(leads || [], {
    cityCtx,
    config: analysisConfig,
    baseConfig: analysisConfig,
    stores: options.stores || [],
    publishedObservations: options.publishedObservations || [],
    storeReferencedSources: options.storeReferencedSources || [],
    today: options.today,
  });
  // 覆盖摘要
  const coveredStores = new Set();
  const recentStores = new Set();
  const storeLastSeen = new Map();
  const boxCovered = new Set();
  const uncatalogBoxes = new Set();
  const queueGaps = new Map();
  batch.results.forEach((r, index) => {
    const lead = (leads || [])[index] || {};
    const seenAt = lead.observed_at || null;
    for (const st of r.evidence.stores || []) {
      coveredStores.add(st.id);
      if (seenAt) {
        const prev = storeLastSeen.get(st.id);
        if (!prev || seenAt > prev) storeLastSeen.set(st.id, seenAt);
        const days = Math.floor((nowMs - new Date(`${seenAt}T00:00:00Z`).getTime()) / 86400000);
        if (days >= 0 && days <= 30) recentStores.add(st.id);
      }
    }
    for (const b of r.evidence.boxes_in_catalog || []) boxCovered.add(b);
    for (const b of r.evidence.boxes_out_of_catalog || []) uncatalogBoxes.add(b);
    if (r.decision === 'verify') for (const reason of r.reasons) queueGaps.set(reason, (queueGaps.get(reason) || 0) + 1);
  });
  const missingRecentStores = stores.filter((s) => !recentStores.has(s.id)).map((s) => ({ id: s.id, name: s.name }));
  const neverCoveredStores = stores.filter((s) => !coveredStores.has(s.id)).map((s) => ({ id: s.id, name: s.name }));
  const catalogBoxes = (cityCtx.config.boxes?.nos || []);
  const missingBoxes = catalogBoxes.filter((b) => !boxCovered.has(b));
  const gapItems = [];
  for (const [reason, count] of queueGaps.entries()) {
    gapItems.push({ type: 'lead_verify_reason', code: reason, count });
  }
  if (stores.length > 0 && missingRecentStores.length > 0) {
    gapItems.push({ type: 'store_no_recent_lead', count: missingRecentStores.length, stores: missingRecentStores.map((s) => s.id) });
  }
  if (stores.length > 0 && neverCoveredStores.length > 0) {
    gapItems.push({ type: 'store_never_covered', count: neverCoveredStores.length, stores: neverCoveredStores.map((s) => s.id) });
  }
  if (missingBoxes.length > 0) gapItems.push({ type: 'catalog_box_uncovered', count: missingBoxes.length, boxes: missingBoxes });
  gapItems.sort((a, b) => b.count - a.count || a.type.localeCompare(b.type));
  const targetGap = Math.max(0, Number(city.target || 0) - stores.length);
  if (targetGap > 0) gapItems.unshift({ type: 'store_target_gap', count: targetGap, target: city.target, current: stores.length });
  const recheck = buildRecheckQueue({ cityCtx, config: options.config, now, state: options.state, lastChecked: options.lastChecked });
  const dueQueue = recheck.queue.filter((q) => q.due === true || q.due === null);
  const summary = {
    city: city.id,
    city_name: city.name,
    city_prefix: city.prefix,
    contract_source: cityCtx.contract.source,
    target: city.target,
    stores_in_data: stores.length,
    target_gap: targetGap,
    fine_districts: Boolean(cityCtx.config.fine),
    lead_counts: batch.counts,
    stores_covered: coveredStores.size,
    stores_recent_30d: recentStores.size,
    stores_missing_recent: missingRecentStores.length,
    boxes_covered: boxCovered.size,
    boxes_missing: missingBoxes,
    uncatalog_boxes_seen: [...uncatalogBoxes].sort(),
    independent_official_community: {
      official: batch.counts.official,
      community: batch.counts.community,
      note: '官方公告与社区独立笔记分别计数；同来源重复与同内容转载不重复计数。',
    },
  };
  return {
    generated_at: now.toISOString(),
    mode: 'offline',
    summary,
    gaps: gapItems,
    recheck_queue: dueQueue,
    recheck_overdue: recheck.queue.filter((q) => q.due === true),
    next_actions: [
      targetGap > 0 ? `门店缺口 ${targetGap} 家：按探查词表人工检索并走现有新增门店投稿/审核流程` : null,
      missingBoxes.length > 0 ? `盒号未覆盖：${missingBoxes.join('/')}，按盒号词人工检索` : null,
      missingRecentStores.length > 0 ? `近 30 天无新线索门店 ${missingRecentStores.length} 家：优先人工复查` : null,
      dueQueue.length > 0 ? `复查队列待办 ${dueQueue.length} 项（按逾期与优先级排序）` : null,
    ].filter(Boolean),
  };
}

// ---- CLI ----
function parseArgs(argv) {
  const args = { _: [] };
  for (let i = 2; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--samples') args.samples = true;
    else if (a === '--help' || a === '-h') args.help = true;
    else if (a.startsWith('--')) {
      const key = a.slice(2);
      const next = argv[i + 1];
      if (next === undefined || next.startsWith('--')) throw new Error(`缺少参数值: ${a}`);
      args[key] = next;
      i++;
    } else args._.push(a);
  }
  return args;
}

function readLeads(inputPath, kind) {
  if (!inputPath) throw new Error('缺少 --input 或 --samples');
  const parsed = JSON.parse(fs.readFileSync(path.resolve(inputPath), 'utf8'));
  const list = Array.isArray(parsed) ? parsed : Array.isArray(parsed.leads) ? parsed.leads : [parsed];
  return list.map((lead) => ({ ...lead, kind: lead.kind || kind || 'player' }));
}

function main() {
  const args = parseArgs(process.argv);
  if (args.help || args._.length === 0) {
    console.error(
      '用法: xhs-keywords.mjs plan [--city shanghai] [--district 人广] [--store "店名"] [--brand "品牌"] [--mall "商场"] [--box 54.0] [--max 20]\n' +
        '      xhs-keywords.mjs analyze (--input leads.json | --samples) [--city shanghai] [--kind player] [--now YYYY-MM-DD]\n' +
        '      xhs-keywords.mjs queue [--city shanghai] [--now 2026-12-29] [--state state.json]\n' +
        '      xhs-keywords.mjs coverage [--input leads.json] [--city shanghai] [--now YYYY-MM-DD] [--state state.json]\n' +
        '      不传 --city 等价 --city shanghai（兼容旧命令）；不联网、不写 data/、不自动入库。'
    );
    process.exit(args.help ? 0 : 1);
  }
  const command = args._[0];
  const config = loadKeywordConfig();
  const stores = loadStores(DEFAULT_ROOT);
  const citiesPath = args.cities || null;
  const cityInput = { city: args.city || 'shanghai', cities: citiesPath || undefined, root: DEFAULT_ROOT, cityLexicon: loadCityLexicon() };
  const cityCtx = resolveCityContext({ ...cityInput, config });
  const today = args.now && /^\d{4}-\d{2}-\d{2}$/.test(args.now) ? args.now : undefined;
  let report;
  if (command === 'plan') {
    report = buildPlan({
      cityCtx,
      config,
      stores,
      district: args.district || null,
      store: args.store || null,
      brand: args.brand || null,
      mall: args.mall || null,
      box: args.box || null,
      max: args.max ? Number(args.max) : 20,
    });
    console.error(`xhs-keywords plan: city=${report.city} queries=${report.count} max=${report.max} (offline, manual search only)`);
  } else if (command === 'analyze') {
    const leads = args.samples
      ? (cityCtx.city.id === 'shanghai' ? (config.samples || []).map((l) => ({ ...l, synthetic: true })) : [])
      : readLeads(args.input, args.kind);
    report = analyzeBatch(leads, {
      cityCtx,
      config,
      baseConfig: config,
      stores,
      publishedObservations: loadPublishedSources(DEFAULT_ROOT),
      storeReferencedSources: loadStoreReferencedSources(DEFAULT_ROOT),
      today,
    });
    console.error(
      `xhs-keywords analyze: city=${report.city} total=${report.counts.total} candidate=${report.counts.candidate} verify=${report.counts.verify} exclude=${report.counts.exclude}`
    );
  } else if (command === 'queue') {
    let state;
    if (args.state) {
      const raw = fs.readFileSync(path.resolve(args.state), 'utf8');
      try {
        state = JSON.parse(raw);
      } catch {
        throw new Error('状态文件不是合法 JSON');
      }
    }
    report = buildRecheckQueue({ cityCtx, config, now: args.now || undefined, state });
    console.error(`xhs-keywords queue: city=${report.city} items=${report.queue.length}`);
  } else if (command === 'coverage') {
    let state;
    if (args.state) {
      const raw = fs.readFileSync(path.resolve(args.state), 'utf8');
      try {
        state = JSON.parse(raw);
      } catch {
        throw new Error('状态文件不是合法 JSON');
      }
    }
    const leads = args.input ? readLeads(args.input, args.kind) : [];
    const baseBatch = analyzeBatch(leads, {
      cityCtx,
      config,
      baseConfig: config,
      stores,
      publishedObservations: loadPublishedSources(DEFAULT_ROOT),
      storeReferencedSources: loadStoreReferencedSources(DEFAULT_ROOT),
      today,
    });
    report = buildCityCoverage(leads, {
      cityCtx,
      config,
      baseConfig: config,
      stores,
      batch: baseBatch,
      now: args.now || undefined,
      state,
      today,
    });
    console.error(`xhs-keywords coverage: city=${report.summary.city} leads=${baseBatch.counts.total} gaps=${report.gaps.length}`);
  } else {
    throw new Error(`未知子命令: ${command}`);
  }
  console.log(JSON.stringify(report, null, 2));
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main();
  } catch (err) {
    console.error(String(err && err.message ? err.message : err));
    process.exit(1);
  }
}
