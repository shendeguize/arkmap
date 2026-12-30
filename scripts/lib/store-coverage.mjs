/**
 * Store coverage: offline target accounting, cross-batch duplicate hints and
 * review projection for the 20-city rollout.
 *
 * Reads the city contract from data/cities.json at runtime (no second list).
 * This module is read-only with respect to data/: it never adds, removes or
 * edits store records and never auto-deduplicates.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const STALE_STORE_DAYS = 90;
export const NEAR_DUPLICATE_KM = 0.08; // 80m

export const CITY_KEYS = ['id', 'name', 'prefix', 'bounds', 'target'];

export const VISIBLE_VERIFICATIONS = new Set(['corroborated', 'reviewed', 'published', 'dormant']);
// Review eligibility is deliberately narrower than map visibility: dormant
// records are visible on the map for history but must not count toward a city
// target.
export const REVIEW_ELIGIBLE_VERIFICATIONS = new Set(['corroborated', 'reviewed', 'published']);
export const CONFIRMED_ARKNIGHTS_LEVELS = new Set(['main', 'many', 'some']);
export const ARKNIGHTS_LEVELS = new Set(['main', 'many', 'some', 'formerly', 'none', 'unknown']);
export const STORE_STATUSES = new Set(['open', 'closed', 'moved', 'unknown']);

const EARTH_RADIUS_KM = 6371.0088;

const XHS_URL_RE = /https:\/\/www\.xiaohongshu\.com\/explore\/[0-9a-f]{24}/g;
const PRIVACY_PATTERNS = [
  { type: '手机号', re: /(?<!\d)1[3-9][0-9](?:[ -]?[0-9]{4}){2}(?!\d)/g },
  { type: '身份证号', re: /(?<!\d)[0-9]{17}[0-9Xx](?!\d)/g },
  {
    type: 'OpenID/wxid',
    re: /(wxid[_-]|(?<![A-Za-z0-9])openid(?:[\s:=：_-]+[A-Za-z0-9_-]{6,}|(?![A-Za-z0-9_-]))|(?<![A-Za-z0-9])o[A-Za-z0-9_-]{27,})/gi,
  },
  { type: 'URL凭据', re: /https?:\/\/[^/\s@]+@[^/\s]+/gi },
  { type: '邮箱', re: /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi },
];

export function defaultRoot() {
  return path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
}

export function readJsonFile(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

export function writeJsonFile(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(value, null, 2) + '\n');
}

export function toRad(deg) {
  return (deg * Math.PI) / 180;
}

export function haversineKm(lat1, lng1, lat2, lng2) {
  if (![lat1, lng1, lat2, lng2].every((n) => typeof n === 'number' && Number.isFinite(n))) return null;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_RADIUS_KM * Math.asin(Math.sqrt(a));
}

// ---- city contract -------------------------------------------------------

export function validateCityConfig(cities) {
  const errors = [];
  if (!Array.isArray(cities)) return { valid: false, errors: ['data/cities.json 必须是数组'] };
  if (cities.length === 0) errors.push('城市数组不能为空');
  const ids = new Set();
  const prefixes = new Set();
  const names = new Set();
  cities.forEach((city, i) => {
    const where = `cities[${i}]`;
    if (!city || typeof city !== 'object' || Array.isArray(city)) {
      errors.push(`${where} 必须是对象`);
      return;
    }
    const keys = Object.keys(city).sort();
    if (keys.join(',') !== [...CITY_KEYS].sort().join(',')) {
      errors.push(`${where} 字段必须恰为 ${CITY_KEYS.join('/')}`);
    }
    if (typeof city.id !== 'string' || !/^[a-z]+$/.test(city.id)) {
      errors.push(`${where}.id 必须为小写拼音`);
    } else if (ids.has(city.id)) {
      errors.push(`${where}.id 重复: ${city.id}`);
    } else {
      ids.add(city.id);
    }
    if (typeof city.name !== 'string' || !city.name.trim() || /市$/.test(city.name.trim())) {
      errors.push(`${where}.name 必须为不带“市”的中文名`);
    } else if (names.has(city.name)) {
      errors.push(`${where}.name 重复: ${city.name}`);
    } else {
      names.add(city.name);
    }
    if (typeof city.prefix !== 'string' || !/^[a-z]{2,3}$/.test(city.prefix)) {
      errors.push(`${where}.prefix 必须为2-3位小写字母`);
    } else if (prefixes.has(city.prefix)) {
      errors.push(`${where}.prefix 全局重复: ${city.prefix}`);
    } else {
      prefixes.add(city.prefix);
    }
    const b = city.bounds;
    if (
      !Array.isArray(b) ||
      b.length !== 4 ||
      !b.every((n) => typeof n === 'number' && Number.isFinite(n))
    ) {
      errors.push(`${where}.bounds 必须为 [west,south,east,north] 数值数组`);
    } else {
      const [west, south, east, north] = b;
      if (!(west >= -180 && east <= 180 && west < east)) errors.push(`${where}.bounds 经度范围非法`);
      if (!(south >= -90 && north <= 90 && south < north)) errors.push(`${where}.bounds 纬度范围非法`);
    }
    if (!Number.isInteger(city.target) || city.target <= 0) {
      errors.push(`${where}.target 必须为正整数`);
    }
  });
  return { valid: errors.length === 0, errors };
}

export function loadCityConfig(root = defaultRoot()) {
  const file = path.join(root, 'data/cities.json');
  if (!fs.existsSync(file)) throw new Error(`缺少城市契约文件: ${file}`);
  const cities = readJsonFile(file);
  const check = validateCityConfig(cities);
  if (!check.valid) throw new Error(`城市契约无效: ${check.errors.join('; ')}`);
  return cities;
}

export function inCityBounds(lat, lng, bounds) {
  if (!Array.isArray(bounds) || bounds.length !== 4) return false;
  const [west, south, east, north] = bounds;
  return (
    typeof lat === 'number' &&
    typeof lng === 'number' &&
    Number.isFinite(lat) &&
    Number.isFinite(lng) &&
    lng >= west &&
    lng <= east &&
    lat >= south &&
    lat <= north
  );
}

export function isStoreIdForPrefix(id, prefix) {
  return typeof id === 'string' && new RegExp(`^store-${prefix}-[0-9]{3}$`).test(id);
}

// ---- text / date helpers -------------------------------------------------

export function nowDay(now = new Date()) {
  if (typeof now === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(now)) return now;
  const base = now instanceof Date ? now : new Date(now);
  if (Number.isNaN(base.getTime())) throw new Error('无效的当前时间');
  const shifted = new Date(base.getTime() + 8 * 3600000);
  return shifted.toISOString().slice(0, 10);
}

export function parseDateOnly(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const date = new Date(value + 'T00:00:00Z');
  return Number.isNaN(date.getTime()) ? null : date;
}

export function daysBetween(from, to) {
  const a = from instanceof Date ? from : parseDateOnly(from);
  const b = to instanceof Date ? to : parseDateOnly(to);
  if (!a || !b) return null;
  return Math.floor((b.getTime() - a.getTime()) / 86400000);
}

export function normalizeText(value) {
  return String(value ?? '')
    .toLowerCase()
    .replace(/[\s\-_—–·•,，.。()（）【】\[\]「」『』/\\|:：;；'"“”‘’]/g, '');
}

export function isNameSimilar(a, b) {
  const na = normalizeText(a);
  const nb = normalizeText(b);
  if (!na || !nb) return false;
  if (na === nb) return true;
  return na.includes(nb) || nb.includes(na);
}

// ---- privacy projection --------------------------------------------------

function maskTrustedXhsUrls(text) {
  return String(text).replace(XHS_URL_RE, (m) => ' '.repeat(m.length));
}

export function privacyFindings(value) {
  if (typeof value !== 'string' || !value) return [];
  const findings = [];
  // Mask canonical public Xiaohongshu note URLs before privacy pattern scans so
  // note ids are not mistaken for user identifiers; all patterns use masked text.
  const scanText = maskTrustedXhsUrls(value);
  for (const { type, re } of PRIVACY_PATTERNS) {
    re.lastIndex = 0;
    if (re.test(scanText)) findings.push({ type });
    re.lastIndex = 0;
  }
  return findings;
}

export function scanPrivacyDeep(obj) {
  const findings = [];
  const seen = new Set();
  const walk = (value, parts) => {
    if (typeof value === 'string') {
      for (const f of privacyFindings(value)) {
        const key = `${f.type}@${parts.join('.')}`;
        if (!seen.has(key)) {
          seen.add(key);
          findings.push({ type: f.type, path: parts.join('.') });
        }
      }
    } else if (Array.isArray(value)) {
      value.forEach((v, i) => walk(v, [...parts, String(i)]));
    } else if (value && typeof value === 'object') {
      for (const [k, v] of Object.entries(value)) walk(v, [...parts, k]);
    }
  };
  walk(obj, []);
  return findings;
}

export function redactPrivacyText(raw) {
  if (typeof raw !== 'string' || !raw) return raw;
  // Canonical public note URLs are protected while redacting so a note id
  // containing a digit run that looks like a phone number is not corrupted.
  const placeholders = [];
  let out = raw.replace(XHS_URL_RE, (m) => {
    const token = `\uE000${placeholders.length}\uE001`;
    placeholders.push(m);
    return token;
  });
  for (const { re } of PRIVACY_PATTERNS) {
    re.lastIndex = 0;
    out = out.replace(re, '[已隐去]');
    re.lastIndex = 0;
  }
  placeholders.forEach((url, i) => {
    out = out.split(`\uE000${i}\uE001`).join(url);
  });
  return out;
}

export function redactPrivacyDeep(value) {
  if (typeof value === 'string') return redactPrivacyText(value);
  if (Array.isArray(value)) return value.map(redactPrivacyDeep);
  if (value && typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) out[k] = redactPrivacyDeep(v);
    return out;
  }
  return value;
}

function redactUrl(raw) {
  if (typeof raw !== 'string') return raw;
  if (privacyFindings(raw).length > 0) {
    return redactPrivacyText(raw);
  }
  return raw;
}

export function projectStoreForReview(store) {
  if (!store || typeof store !== 'object') return null;
  const out = {
    id: store.id,
    name: redactPrivacyText(store.name),
    city: store.city,
    city_name: store.city_name,
    mall: redactPrivacyText(store.mall),
    floor: redactPrivacyText(store.floor),
    address: redactPrivacyText(store.address),
    latitude: store.latitude,
    longitude: store.longitude,
    coordinate_precision: store.coordinate_precision,
    status: store.status,
    arknights_level: store.arknights_level,
    product_types: Array.isArray(store.product_types) ? [...store.product_types] : [],
    verification: store.verification,
    last_verified_at: store.last_verified_at,
    updated_at: store.updated_at,
    notes: redactPrivacyText(store.notes || ''),
    sources: (Array.isArray(store.sources) ? store.sources : []).map((s) => ({
      type: s.type,
      title: redactPrivacyText(s.title),
      url: redactUrl(s.url),
      author: s.author == null ? undefined : redactPrivacyText(s.author),
      published_at: s.published_at,
      accessed_at: s.accessed_at,
      note: s.note == null ? undefined : redactPrivacyText(s.note),
    })),
  };
  // Never copy review trail metadata (reviewed_by, payload hash, etc.).
  return out;
}

// ---- evidence ------------------------------------------------------------

export function canonicalSourceUrl(raw) {
  if (typeof raw !== 'string' || !raw.trim()) return null;
  let url;
  try {
    url = new URL(raw.trim());
  } catch {
    return null;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
  if (url.username || url.password) return null;
  url.hash = '';
  url.hostname = url.hostname.toLowerCase();
  if (url.pathname.length > 1) url.pathname = url.pathname.replace(/\/+$/, '');
  return url.href;
}

export function validSourceUrls(sources) {
  const urls = new Set();
  for (const source of Array.isArray(sources) ? sources : []) {
    const url = canonicalSourceUrl(source && source.url);
    if (url) urls.add(url);
  }
  return [...urls];
}

export const STRONG_OFFICIAL_SOURCE_TYPES = new Set(['official_account', 'official_site']);
const ISSUE_FORM_URL_RE = /^https?:\/\/github\.com\/[^/]+\/[^/]+\/issues\/\d+(?:[/?#]|$)/i;

// 单官方强证据：官方账号/官方网站的公开链接可单独支撑 corroborated 记录的来源要求。
// GitHub Issue 表单链接只是投稿载体，即使来源类型填成 official_account 也不算官方强证据。
export function strongOfficialSourceUrls(sources) {
  const urls = new Set();
  for (const source of Array.isArray(sources) ? sources : []) {
    if (!source || !STRONG_OFFICIAL_SOURCE_TYPES.has(source.type)) continue;
    const url = canonicalSourceUrl(source.url);
    if (!url || ISSUE_FORM_URL_RE.test(url)) continue;
    urls.add(url);
  }
  return [...urls];
}

// ---- duplicate hints -----------------------------------------------------

function recordName(r) {
  return r && r.store ? r.store.name : '';
}

function recordMall(r) {
  return r && r.store ? r.store.mall : '';
}

function recordCity(r) {
  return r && r.store ? r.store.city : '';
}

function recordId(r) {
  return r && r.store ? r.store.id : '';
}

/**
 * Compare records pairwise. Each record is { origin:'data'|'batch', batch_id,
 * batch_index, item_index, key, store }. Input order is canonical order: data
 * first, then batches in argument order.
 */
export function findDuplicateAlerts(records) {
  const alerts = [];
  for (let i = 0; i < records.length; i++) {
    for (let j = i + 1; j < records.length; j++) {
      const a = records[i];
      const b = records[j];
      const aId = recordId(a);
      const bId = recordId(b);
      const reasons = [];
      if (aId && bId && aId === bId) reasons.push('same_id');
      const aCity = recordCity(a);
      const bCity = recordCity(b);
      const sameCity = Boolean(aCity && bCity && aCity === bCity);
      if (sameCity) {
        const aLat = a.store.latitude;
        const aLng = a.store.longitude;
        const bLat = b.store.latitude;
        const bLng = b.store.longitude;
        const distanceKm = haversineKm(aLat, aLng, bLat, bLng);
        const nameA = recordName(a);
        const nameB = recordName(b);
        if (distanceKm != null && distanceKm <= NEAR_DUPLICATE_KM && isNameSimilar(nameA, nameB)) {
          reasons.push('near_80m_similar_name');
        }
        const mallKeyA = normalizeText(recordMall(a));
        const mallKeyB = normalizeText(recordMall(b));
        const nameKeyA = normalizeText(nameA);
        const nameKeyB = normalizeText(nameB);
        if (mallKeyA && mallKeyA === mallKeyB && nameKeyA && nameKeyA === nameKeyB) {
          reasons.push('same_mall_same_name');
        }
      }
      if (reasons.length > 0) {
        const distanceKm = haversineKm(a.store.latitude, a.store.longitude, b.store.latitude, b.store.longitude);
        const sameMall =
          Boolean(normalizeText(recordMall(a))) && normalizeText(recordMall(a)) === normalizeText(recordMall(b));
        alerts.push({
          a: describeRecord(a),
          b: describeRecord(b),
          reasons,
          reason: reasons[0],
          distance_m: distanceKm == null ? null : Math.round(distanceKm * 1000),
          same_mall: sameMall,
        });
      }
    }
  }
  return alerts;
}

function describeRecord(r) {
  const store = r.store || {};
  return {
    origin: r.origin,
    batch_id: r.batch_id,
    batch_index: r.batch_index,
    item_index: r.item_index,
    key: r.key,
    id: store.id || null,
    name: store.name || '',
    city: store.city || null,
    mall: store.mall || '',
  };
}

export function dedupeBatches({ existingStores = [], batches = [] } = {}) {
  const records = [];
  existingStores.forEach((store, i) => {
    records.push({
      origin: 'data',
      key: `data:${store.id || i}:${i}`,
      store,
    });
  });
  const normalizedBatches = [];
  batches.forEach((batch, bi) => {
    const wrapper = Array.isArray(batch) ? { batch_id: `batch-${bi + 1}`, items: batch } : batch || {};
    const batchId = wrapper.batch_id || wrapper.id || `batch-${bi + 1}`;
    const items = Array.isArray(wrapper)
      ? wrapper
      : Array.isArray(wrapper.items)
        ? wrapper.items
        : Array.isArray(wrapper.stores)
          ? wrapper.stores
          : Array.isArray(wrapper.candidates)
            ? wrapper.candidates
            : [];
    normalizedBatches.push({ batch_id: batchId, item_count: items.length });
    items.forEach((store, ii) => {
      records.push({
        origin: 'batch',
        batch_id: batchId,
        batch_index: bi,
        item_index: ii,
        key: `batch:${bi}:${ii}`,
        store,
      });
    });
  });
  const alerts = findDuplicateAlerts(records);
  // In canonical order, the later record of each alert is treated as the
  // duplicate hint; earlier records remain canonical. This only annotates
  // output and never mutates or drops caller data.
  const duplicateLaterKeys = new Set();
  for (const alert of alerts) {
    if (alert.b.origin === 'batch' && alert.b.key !== alert.a.key) duplicateLaterKeys.add(alert.b.key);
  }
  const batchItems = records
    .filter((r) => r.origin === 'batch')
    .map((r) => ({
      batch_id: r.batch_id,
      batch_index: r.batch_index,
      item_index: r.item_index,
      id: r.store.id || null,
      name: r.store.name || '',
      city: r.store.city || null,
      duplicate: duplicateLaterKeys.has(r.key),
    }));
  const batchItemCount = batchItems.length;
  const duplicateItemCount = batchItems.filter((i) => i.duplicate).length;
  return {
    batches: normalizedBatches,
    batch_item_count: batchItemCount,
    unique_batch_item_count: batchItemCount - duplicateItemCount,
    duplicate_batch_item_count: duplicateItemCount,
    alerts,
    items: batchItems,
  };
}

// ---- store analysis ------------------------------------------------------

function isClosedStatus(status) {
  return status === 'closed' || status === 'moved';
}

export function analyzeStore(store, { city, now = new Date(), duplicate = false } = {}) {
  const day = nowDay(now);
  const verification = store.verification || 'community-reported';
  const status = store.status || 'unknown';
  const cityId = store.city || null;
  const cityMatches = Boolean(city && cityId === city.id);
  const boundsOk = city ? inCityBounds(store.latitude, store.longitude, city.bounds) : false;
  const idPrefixOk = city ? isStoreIdForPrefix(store.id, city.prefix) : true;

  const reviewEligible = REVIEW_ELIGIBLE_VERIFICATIONS.has(verification);
  const visibleByVerification = VISIBLE_VERIFICATIONS.has(verification);
  const visible = visibleByVerification && status !== 'closed';
  const currentlyOpen = status === 'open';
  const closed = isClosedStatus(status);

  const days = daysBetween(store.last_verified_at, day);
  const dateInvalid = days == null || days < 0;
  const stale = verification === 'dormant' || (days != null && days > STALE_STORE_DAYS);

  const urls = validSourceUrls(store.sources);
  const strongOfficialUrls = strongOfficialSourceUrls(store.sources);
  const evidenceReasons = [];
  if (urls.length === 0) evidenceReasons.push('no_valid_source');
  if (verification === 'corroborated' && urls.length < 2 && strongOfficialUrls.length === 0) {
    evidenceReasons.push('corroborated_requires_two_sources');
  }
  const missingEvidence = evidenceReasons.length > 0;

  const privacy = scanPrivacyDeep(store);
  const privacyRisk = privacy.length > 0;

  const rawLevel = store.arknights_level;
  const arknightsEffective = ARKNIGHTS_LEVELS.has(rawLevel) ? rawLevel : 'unknown';
  const arknightsConfirmed = CONFIRMED_ARKNIGHTS_LEVELS.has(arknightsEffective);

  const reasons = [];
  if (!cityMatches) reasons.push('city_mismatch');
  if (!boundsOk) reasons.push('out_of_bounds');
  if (!idPrefixOk) reasons.push('id_prefix_mismatch');
  if (!reviewEligible) reasons.push(`verification_${verification}`);
  if (!currentlyOpen) reasons.push(closed ? `status_${status}` : `status_${status}`);
  if (stale) reasons.push(verification === 'dormant' ? 'dormant' : 'stale_verified_date');
  if (dateInvalid) reasons.push('invalid_verified_date');
  if (missingEvidence) reasons.push(...evidenceReasons);
  if (privacyRisk) reasons.push('privacy_risk');
  if (duplicate) reasons.push('duplicate_alert');
  // 方舟相关度只作独立信息统计，不参与目标口径（目标为已核实营业的常设动漫游戏周边实体店总数）。
  // unknown/none/formerly 不导致 eligible=false 或 pending=true。

  const eligible =
    cityMatches &&
    boundsOk &&
    idPrefixOk &&
    reviewEligible &&
    currentlyOpen &&
    !stale &&
    !dateInvalid &&
    !missingEvidence &&
    !privacyRisk &&
    !duplicate;

  const category = closed ? 'closed' : eligible ? 'trusted' : 'questionable';

  return {
    id: store.id,
    name: store.name,
    city: cityId,
    city_id: city ? city.id : null,
    city_name: store.city_name,
    mall: store.mall,
    status,
    verification,
    arknights_level: rawLevel,
    arknights_effective: arknightsEffective,
    arknights_confirmed: arknightsConfirmed,
    last_verified_at: store.last_verified_at,
    updated_at: store.updated_at,
    source_urls: urls.length,
    strong_official_sources: strongOfficialUrls.length,
    review_eligible: reviewEligible,
    visible,
    currently_open: currentlyOpen,
    closed,
    stale,
    date_invalid: dateInvalid,
    missing_evidence: missingEvidence,
    evidence_reasons: evidenceReasons,
    privacy_risk: privacyRisk,
    privacy_types: [...new Set(privacy.map((f) => f.type))],
    out_of_bounds: !boundsOk,
    id_prefix_mismatch: !idPrefixOk,
    city_mismatch: !cityMatches,
    duplicate,
    category,
    eligible,
    reasons,
  };
}

// ---- report + public metrics --------------------------------------------

export function loadStores(root = defaultRoot()) {
  const dir = path.join(root, 'data/stores');
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir)
    .filter((name) => name.endsWith('.json'))
    .map((name) => readJsonFile(path.join(dir, name)))
    .sort((a, b) => String(a.id).localeCompare(String(b.id)));
}

function citySummaryFromAnalysis(city, analyses, dataDataAlerts) {
  const visible = analyses.filter((a) => a.visible).length;
  const eligible = analyses.filter((a) => a.eligible).length;
  const pending = analyses.filter((a) => a.category === 'questionable').length;
  const closed = analyses.filter((a) => a.category === 'closed').length;
  const stale = analyses.filter((a) => a.stale && a.category !== 'closed').length;
  const arknights = analyses.filter((a) => a.eligible && a.arknights_confirmed).length;
  const duplicates = dataDataAlerts.filter((alert) => {
    const cities = [alert.a.city, alert.b.city];
    return cities.includes(city.id);
  }).length;
  return {
    id: city.id,
    name: city.name,
    target: city.target,
    visible,
    eligible,
    pending,
    stale,
    duplicates,
    arknights,
    closed,
  };
}

export function analyzeCoverage({
  root = defaultRoot(),
  cities = null,
  stores = null,
  now = new Date(),
  batches = [],
} = {}) {
  const cityConfig = cities ?? loadCityConfig(root);
  const cityCheck = validateCityConfig(cityConfig);
  if (!cityCheck.valid) throw new Error(`城市契约无效: ${cityCheck.errors.join('; ')}`);
  const storeList = stores ?? loadStores(root);
  const cityById = new Map(cityConfig.map((c) => [c.id, c]));
  const day = nowDay(now);

  const dataRecords = storeList.map((store, i) => ({
    origin: 'data',
    key: `data:${store.id || i}:${i}`,
    store,
  }));
  // Cross-batch duplicate hints include data/ + optional batches.
  const batchResult = dedupeBatches({ existingStores: storeList, batches });
  const allAlerts = findDuplicateAlerts(dataRecords);
  const dataDataAlerts = allAlerts;
  // dedupeBatches compares existing stores both with each other and with batches;
  // keep data-vs-data alerts once and append only alerts involving a batch item.
  const batchOnlyAlerts = batchResult.alerts.filter((alert) => alert.a.origin === 'batch' || alert.b.origin === 'batch');
  const combinedAlerts = [...dataDataAlerts, ...batchOnlyAlerts];

  const dataDuplicateKeys = new Set();
  for (const alert of dataDataAlerts) {
    if (alert.a.origin === 'data') dataDuplicateKeys.add(alert.a.key);
    if (alert.b.origin === 'data') dataDuplicateKeys.add(alert.b.key);
  }

  const analyses = dataRecords.map((record) => {
    const city = cityById.get(record.store.city) || null;
    const analysis = analyzeStore(record.store, {
      city,
      now,
      duplicate: dataDuplicateKeys.has(record.key),
    });
    analysis.source_store = record.store;
    return analysis;
  });

  const assignedCities = [];
  const unassigned = [];
  for (const city of cityConfig) {
    const cityAnalyses = analyses.filter((a) => a.city === city.id);
    const summary = citySummaryFromAnalysis(city, cityAnalyses, dataDataAlerts);
    assignedCities.push({
      city,
      metrics: summary,
      stores: cityAnalyses.map((a) => {
        const projected = projectStoreForReview(a.source_store);
        const { source_store, ...flags } = a;
        return {
          ...projected,
          flags: {
            ...flags,
            name: redactPrivacyText(flags.name),
            mall: redactPrivacyText(flags.mall),
            city_name: redactPrivacyText(flags.city_name),
          },
        };
      }),
    });
  }
  for (const a of analyses) {
    if (!cityById.has(a.city)) unassigned.push(a);
  }

  const cityMetrics = assignedCities.map((c) => c.metrics);
  const totalEligible = cityMetrics.reduce((sum, c) => sum + c.eligible, 0);
  const totalTarget = cityConfig.reduce((sum, c) => sum + c.target, 0);
  const publicMetrics = {
    cities: cityMetrics.map(({ id, name, target, visible, eligible, pending, stale, duplicates, arknights }) => ({
      id,
      name,
      target,
      visible,
      eligible,
      pending,
      stale,
      duplicates,
      arknights,
    })),
    totalEligible,
    totalTarget,
  };

  const totals = cityMetrics.reduce(
    (acc, c) => ({
      visible: acc.visible + c.visible,
      eligible: acc.eligible + c.eligible,
      pending: acc.pending + c.pending,
      stale: acc.stale + c.stale,
      duplicates: acc.duplicates + c.duplicates,
      arknights: acc.arknights + c.arknights,
      closed: acc.closed + c.closed,
    }),
    { visible: 0, eligible: 0, pending: 0, stale: 0, duplicates: 0, arknights: 0, closed: 0 }
  );

  const visibleNotEligibleReasons = {};
  for (const a of analyses) {
    if (!cityById.has(a.city) || !a.visible || a.eligible) continue;
    const reason = a.reasons[0] || 'other';
    visibleNotEligibleReasons[reason] = (visibleNotEligibleReasons[reason] || 0) + 1;
  }
  const visibleGap = {
    count: Object.values(visibleNotEligibleReasons).reduce((sum, n) => sum + n, 0),
    reasons: visibleNotEligibleReasons,
  };

  const summary = formatSummary({
    publicMetrics,
    totals,
    day,
    unassignedCount: unassigned.length,
    batches: batchResult,
    visibleGap,
  });

  return {
    generated_at: new Date().toISOString(),
    now_day: day,
    cities: assignedCities,
    metrics: cityMetrics,
    public_metrics: publicMetrics,
    duplicate_alerts: combinedAlerts,
    data_duplicate_alerts: dataDataAlerts,
    batch_summary: {
      batches: batchResult.batches,
      batch_item_count: batchResult.batch_item_count,
      unique_batch_item_count: batchResult.unique_batch_item_count,
      duplicate_batch_item_count: batchResult.duplicate_batch_item_count,
      alerts: batchResult.alerts,
      items: batchResult.items,
    },
    unassigned_stores: unassigned.map(projectStoreForReview),
    visible_not_eligible: visibleGap,
    totals,
    summary,
  };
}

export function buildPublicMetrics(report) {
  const cities = report.cities.map(({ city, metrics }) => ({
    id: city.id,
    name: city.name,
    target: metrics.target,
    visible: metrics.visible,
    eligible: metrics.eligible,
    pending: metrics.pending,
    stale: metrics.stale,
    duplicates: metrics.duplicates,
    arknights: metrics.arknights,
  }));
  return {
    cities,
    totalEligible: cities.reduce((s, c) => s + c.eligible, 0),
    totalTarget: cities.reduce((s, c) => s + c.target, 0),
  };
}

export function formatSummary({ publicMetrics, totals, day, unassignedCount, batches, visibleGap }) {
  const lines = [];
  lines.push(
    `store-coverage ${day}: ${publicMetrics.cities.length} 城，目标合计 ${publicMetrics.totalTarget}，达标合计 ${publicMetrics.totalEligible}`
  );
  for (const c of publicMetrics.cities) {
    lines.push(
      `  ${c.name}(${c.id}): visible=${c.visible} eligible=${c.eligible} pending=${c.pending} stale=${c.stale} duplicates=${c.duplicates} arknights=${c.arknights} / target=${c.target}`
    );
  }
  lines.push(
    `原 ${totals.visible} 家可见门店中实际达标 ${totals.eligible} 家；待核/存疑 pending=${totals.pending}，歇业/搬迁 closed=${totals.closed}，过期 stale=${totals.stale}，疑似重复对 duplicates=${totals.duplicates}，达标且方舟有分店正向依据 arknights=${totals.arknights}（独立信息，不等同当前库存，不参与目标口径）。`
  );
  if (visibleGap && visibleGap.count > 0) {
    const parts = Object.entries(visibleGap.reasons)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([reason, count]) => `${reason}=${count}`)
      .join('，');
    lines.push(
      `可见与达标差异 ${totals.visible} - ${totals.eligible} = ${visibleGap.count} 家（可见但未达标原因：${parts}）；pending 为存疑口径，可能与可见记录重叠，不直接相加。`
    );
  }
  lines.push(
    '边界：目标为已核实营业的常设动漫游戏周边实体店总数。visible 沿用地图可见口径（含 dormant 休眠记录，避免把休眠当达标）；eligible 仅计审核资格（corroborated/reviewed/published）、当前营业（open）、未过期（≤90天且非 dormant）、来源证据充分（reviewed 单条现行官方/品牌目录即可，corroborated 需两条或单官方强证据）、无隐私风险、无重复告警、坐标/前缀合规的记录；歇业/搬迁、存疑、缺证、过期、隐私风险与疑似重复均不计入。arknights_level 的 unknown/none/formerly 仅作信息标记，不导致不合格或 pending；arknights 只统计有分店正向依据（main/many/some）的达标门店，不等同当前库存。'
  );
  if (unassignedCount > 0) lines.push(`未匹配城市契约的门店: ${unassignedCount}（未计入任何城市）`);
  if (batches && batches.batch_item_count > 0) {
    lines.push(
      `批任务去重提示: 批次 ${batches.batches.length} 个，条目 ${batches.batch_item_count}，唯一 ${batches.unique_batch_item_count}，重复提示 ${batches.duplicate_batch_item_count}（仅标注不合并、不自动导入）。`
    );
  }
  lines.push('仅输出汇总数；风险详情仅在本地 --details 输出，不自动去重、不修改任何 data/ 条目。');
  return lines.join('\n');
}

export function buildDetailsPayload(report) {
  return {
    generated_at: report.generated_at,
    now_day: report.now_day,
    summary: report.summary,
    totals: report.totals,
    visible_not_eligible: report.visible_not_eligible,
    cities: report.cities.map(({ city, metrics, stores }) => ({
      id: city.id,
      name: city.name,
      prefix: city.prefix,
      bounds: city.bounds,
      target: city.target,
      metrics,
      stores,
    })),
    duplicate_alerts: report.duplicate_alerts.map(sanitizeAlert),
    batch_summary: {
      ...report.batch_summary,
      alerts: report.batch_summary.alerts.map(sanitizeAlert),
      items: report.batch_summary.items.map((item) => ({
        ...item,
        name: redactPrivacyText(item.name),
      })),
    },
    unassigned_stores: report.unassigned_stores,
  };
}

function sanitizeAlert(alert) {
  return {
    ...alert,
    a: { ...alert.a, name: redactPrivacyText(alert.a.name), mall: redactPrivacyText(alert.a.mall) },
    b: { ...alert.b, name: redactPrivacyText(alert.b.name), mall: redactPrivacyText(alert.b.mall) },
  };
}
