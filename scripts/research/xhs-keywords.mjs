#!/usr/bin/env node
/**
 * 上海明日方舟谷店：小红书人工检索词与线索分流（离线、只读、可重复）。
 *
 * - 只读取本目录 xhs-keywords.json 与 data/stores 公开名称；不联网、不抓取、不写文件；
 * - 与官网情报中心自动发现流程隔离：不导入、不调用、不改变其关键词或审核门禁；
 * - 不复制笔记原文、URL 或用户标识；输出只含命中的词、门店/机构名、盒号与理由代码；
 * - 不把线索转为地图数据或 Issue，不暗示有库存；所有候选仍需人工核查。
 *
 * 运行：
 *   node scripts/research/xhs-keywords.mjs plan --district 人广 --max 12
 *   node scripts/research/xhs-keywords.mjs plan --store "AKIBA GO（百联ZX创趣场B1店）" --box 54.0
 *   node scripts/research/xhs-keywords.mjs analyze --samples
 *   node scripts/research/xhs-keywords.mjs analyze --input /tmp/leads.json --kind player
 *   node scripts/research/xhs-keywords.mjs queue --now 2026-12-29
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_ROOT = path.resolve(HERE, '../..');
const DEFAULT_CONFIG = path.join(HERE, 'xhs-keywords.json');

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
function leadSourceKey(lead) {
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
  const config = options.config || loadKeywordConfig();
  const stores = options.stores || [];
  const max = Math.max(1, Number(options.max) || 20);
  const plan = [];
  const push = (item) => plan.push(item);

  const requestedDistrict = options.district || null;
  const requestedStore = options.store || null;
  const requestedBox = options.box || null;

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
          query: `${anchor} 明日方舟 ${word}`,
          dimension: 'store',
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
  }

  if (requestedDistrict) {
    const place = findPlaceForAlias(config, requestedDistrict);
    const aliases = place ? aliasesOfPlace(place).slice(0, 2) : [requestedDistrict];
    const canonical = place?.canonical || requestedDistrict;
    for (const alias of aliases) {
      push({
        query: `${alias} 明日方舟 通行证 线下 哪家`,
        dimension: 'district',
        place_id: place?.id || null,
        anchor: alias,
        reason: `商圈「${canonical}」+ 实搜句式「线下 哪家」`,
      });
    }
    const primary = aliases[0];
    for (const word of ['到货', '上新', '补货', '余量', '盲抽 实抽', '战果']) {
      push({
        query: `${primary} 明日方舟 通行认证 ${word}`,
        dimension: 'district',
        place_id: place?.id || null,
        anchor: primary,
        reason: `商圈「${canonical}」+ 商品/讨论词「${word}」`,
      });
    }
    for (const series of GENERIC_SERIES) {
      push({
        query: `${primary} 明日方舟 ${series}`,
        dimension: 'district',
        place_id: place?.id || null,
        anchor: primary,
        reason: `商圈「${canonical}」+ 系列/角色词「${series}」`,
      });
    }
    for (const extra of config.boxes?.extra || []) {
      push({
        query: `${primary} 明日方舟 通行证 ${extra}`,
        dimension: 'district',
        place_id: place?.id || null,
        anchor: primary,
        reason: `商圈「${canonical}」+ 届次词「${extra}」`,
      });
    }
    for (const mall of (place?.malls || []).filter((m) => !['人民广场', '五角场'].includes(m))) {
      for (const word of ['明日方舟 通行认证 到货', '明日方舟 通行认证 上新', '明日方舟 怪奇梦魇']) {
        push({
          query: `${mall} ${word}`,
          dimension: 'mall',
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
          query: `${short} ${word}`,
          dimension: 'store',
          store_id: store.id,
          anchor: short,
          reason: `商圈「${canonical}」下门店「${short}」+ 方舟商品词`,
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
          query: `明日方舟 通行认证 ${variant}${word ? ' ' + word : ''} 上海`.replace(/\s+/g, ' '),
          dimension: 'box',
          box_no: variant,
          in_catalog: inCatalog,
          ...(extraOnly ? { extra_candidate: true } : {}),
          reason: inCatalog
            ? `公开目录盒号「${variant}」+ 上海 / 讨论词「${word || '基础'}」`
            : extraOnly
              ? `届次词「${variant}」不在当前公开目录，仅作人工检索线索，需核查是否真实在售`
              : `届次词「${variant}」不在当前目录，作为人工检索线索`,
        });
      }
    }
  }

  if (!requestedStore && !requestedDistrict && !requestedBox) {
    for (const place of config.places || []) {
      if (place.type !== 'district') continue;
      const primary = aliasesOfPlace(place)[0];
      push({
        query: `${primary} 明日方舟 通行证 线下 哪家`,
        dimension: 'district',
        place_id: place.id,
        anchor: primary,
        reason: `默认商圈「${place.canonical}」+ 实搜句式`,
      });
      for (const word of ['通行认证 到货', '通行认证 上新', '通行认证 补货', '通行认证 余量']) {
        push({
          query: `${primary} 明日方舟 ${word}`,
          dimension: 'district',
          place_id: place.id,
          anchor: primary,
          reason: `默认商圈「${place.canonical}」+ 商品词「${word}」`,
        });
      }
    }
    for (const box of (config.boxes?.nos || []).slice(0, 3)) {
      for (const word of ['到货', '上新']) {
        push({
          query: `明日方舟 通行认证 ${box} ${word} 上海`,
          dimension: 'box',
          box_no: box,
          in_catalog: true,
          reason: `默认目录盒号「${box}」+「${word}」`,
        });
      }
    }
  }

  const deduped = dedupeQueries(plan).slice(0, max).map((item, index) => ({
    order: index + 1,
    ...item,
  }));
  return {
    scope: config.scope,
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
    if (text.includes(extra)) add(extra, 'extra');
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
  const config = options.config || loadKeywordConfig();
  const stores = options.stores || [];
  const published = options.publishedObservations || [];
  const storeReferenced = options.storeReferencedSources || [];
  const publishedMatch = findPublishedMatch(lead, published);
  const storeReferencedMatch = findStoreReferencedMatch(lead, storeReferenced);
  const { text: cleaned, risks } = sanitizeText(lead?.text || '');
  const kind = lead?.kind || 'player';
  const reasons = [];
  const verifyReasons = [];
  const excludeReasons = [];

  const ctx = config.context || {};
  const arkTerms = containsAny(cleaned, ctx.arknights);
  const otherTerms = containsAny(cleaned, ctx.otherIp);
  const nonMerch = containsAny(cleaned, ctx.nonMerch);
  const storeResolution = resolveStoresDetailed(cleaned, stores, config);
  const storeMatches = storeResolution.stores;
  const unresolvedBrands = storeResolution.unresolved;
  const exactStoreMatches = stores.filter((st) => cleaned.includes(st.name));
  const multiBrandStores = exactStoreMatches.length === 0 && new Set(storeMatches.map((st) => storeShortName(st.name))).size < storeMatches.length;
  const placeHits = resolvePlace(config, cleaned);
  const stallHints = findStallHints(config, cleaned);
  const typoHints = findTypoHints(config, cleaned);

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
      for (const b of detectBoxNumbers(config, segment)) keptBoxes.push(b);
      for (const s of extractSeriesTerms(config, segment)) keptSeries.push(s);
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
  const hasPlaceAnchor = storeMatches.length > 0 || placeHits.length > 0 || stallHints.length > 0;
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
    storePlaceIds(store, config.places || []).includes('huasheng')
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
  // 南京东路/南京西路是上海路名，不按其他城市「南京」处理。
  const cityText = cleaned.replace(/南京东路|南京西路/g, ' ');
  const crossCity = containsAny(cityText, [...(config.intents?.crossCity || []), ...EXTRA_CROSS_CITY]);
  if (crossCity.length > 0 && !cleaned.includes('上海')) excludeReasons.push('cross_city');
  else if (crossCity.length > 0) verifyReasons.push('cross_city_mention');
  if (storeMatches.length === 0 && placeNames.length === 0 && stallHints.length === 0) {
    verifyReasons.push('no_store_or_place');
  }
  if (storeMatches.length > 1 && placeNames.length === 0) verifyReasons.push('store_ambiguous');
  if (storeMatches.length > 1) verifyReasons.push('store_multiple_mentions');
  if (multiBrandStores) verifyReasons.push('brand_multiple_stores');
  if (unresolvedBrands.length > 0) verifyReasons.push('store_branch_unresolved');
  // 同帖提到「隔壁/旁边/对面」等相邻店时，不能默认归为其中一家门店的目击。
  if (storeMatches.length > 0 && /隔壁|旁边|对面|邻店/.test(cleaned)) verifyReasons.push('neighbor_store_mention');
  const negative = containsAny(arkScopedText, config.intents?.negative || []);
  const ask = containsAny(arkScopedText, config.intents?.ask || []);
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
  const allReasons = [...new Set([...excludeReasons, ...verifyReasons])];
  let decision = 'candidate';
  if (excludeReasons.length > 0) decision = 'exclude';
  else if (verifyReasons.length > 0) decision = 'verify';

  const matchedTerms = uniqueBy(
    [
      ...arkTerms,
      ...containsAny(arkScopedText, config.terms?.flatMap((g) => (g.id === 'product' || g.id === 'player' ? g.terms : [])) || []),
      ...series,
    ],
    (x) => x
  );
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

  const nextStep = alreadyRecorded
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
    synthetic: Boolean(lead?.synthetic),
    summary: summaryParts.join('；') + '；下一步：' + nextStep,
    next_step: nextStep,
    reasons: allReasons,
    already_recorded: alreadyRecorded,
    store_source_referenced: storeSourceReferenced,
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
    },
  };
}

export function analyzeBatch(leads, options = {}) {
  const config = options.config || loadKeywordConfig();
  const stores = options.stores || [];
  const publishedObservations = options.publishedObservations || [];
  const storeReferencedSources = options.storeReferencedSources || [];
  const results = [];
  const seenSourceFacts = new Map();
  for (const lead of leads || []) {
    const result = analyzeLead(lead, { config, stores, publishedObservations, storeReferencedSources });
    // 同来源（统一无参标准化 source_key）+ 同门店/盒号/日期事实的后续条目降级为核查。
    const sourceKey = normalizeSourceKey(lead?.source_key);
    if (sourceKey) {
      const factKey = `${sourceKey}|${result.evidence.stores.map((s) => s.id).join(',')}|${result.evidence.box_nos.join(',')}|${lead?.observed_at || ''}`;
      if (seenSourceFacts.has(factKey)) {
        result.decision = 'verify';
        result.reasons = [...new Set([...result.reasons, 'same_source_duplicate'])];
        result.next_step = '同来源重复线索：仅人工核查，不重复计数，不作为独立印证。';
        result.summary = result.summary.replace(/^[^；]+/, '需核查') + '；理由=same_source_duplicate；下一步：同来源重复线索，不重复计数。';
      } else {
        seenSourceFacts.set(factKey, true);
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
  };
  return { mode: 'offline', synthetic: (leads || []).every((l) => l?.synthetic === true), counts, results };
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
  const config = options.config || loadKeywordConfig();
  const now = options.now ? new Date(options.now) : new Date();
  const state = options.state !== undefined ? normalizeRecheckState(config, options.state) : null;
  const lastChecked = options.lastChecked || {};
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
    return {
      id: item.id,
      label: item.label,
      kind: item.kind,
      interval_days: item.interval_days,
      priority: item.priority,
      status: pending ? 'pending' : last ? 'checked' : 'unchecked',
      last_checked_at: last ? last.toISOString().slice(0, 10) : null,
      next_due_at: pending ? null : (dueDate || now).toISOString().slice(0, 10),
      due: overdue,
      action: item.action,
    };
  });
  return { scope: config.scope, lane: config.lane, synthetic_only_examples: true, queue };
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
      '用法: xhs-keywords.mjs plan [--district 人广] [--store "店名"] [--box 54.0] [--max 20]\n' +
        '      xhs-keywords.mjs analyze (--input leads.json | --samples) [--kind player]\n' +
        '      xhs-keywords.mjs queue [--now 2026-12-29] [--state state.json]'
    );
    process.exit(args.help ? 0 : 1);
  }
  const command = args._[0];
  const config = loadKeywordConfig();
  const stores = loadStores(DEFAULT_ROOT);
  let report;
  if (command === 'plan') {
    report = buildPlan({
      config,
      stores,
      district: args.district || null,
      store: args.store || null,
      box: args.box || null,
      max: args.max ? Number(args.max) : 20,
    });
    console.error(`xhs-keywords plan: queries=${report.count} max=${report.max} (offline, manual search only)`);
  } else if (command === 'analyze') {
    const leads = args.samples
      ? (config.samples || []).map((l) => ({ ...l, synthetic: true }))
      : readLeads(args.input, args.kind);
    report = analyzeBatch(leads, {
      config,
      stores,
      publishedObservations: loadPublishedSources(DEFAULT_ROOT),
      storeReferencedSources: loadStoreReferencedSources(DEFAULT_ROOT),
    });
    console.error(
      `xhs-keywords analyze: total=${report.counts.total} candidate=${report.counts.candidate} verify=${report.counts.verify} exclude=${report.counts.exclude}`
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
    report = buildRecheckQueue({ config, now: args.now || undefined, state });
    console.error(`xhs-keywords queue: items=${report.queue.length}`);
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
