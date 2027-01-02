'use strict';

// 导览分享链接契约：view=guide、city=<受控城市 ID>、可选 mall=<一次 URL 编码的商场名>。
// 仅使用公开城市/门店数据解析，非法或未知参数安全回落，不写入任何用户状态。

const config = require('../config.js');
const national = require('./national.js');
const mallGroup = require('./mall-group.js');

const SAFE_CITY_RE = /^[a-z0-9][a-z0-9-]{1,31}$/;
const MAX_MALL_PARAM_CHARS = 512;
const MAX_MALL_DECODED_CHARS = 80;
const SHARE_BASE_PATH = '/pages/nearby/nearby';
const MALL_GUIDE_ENTRY_MAX_AGE_MS = 10 * 60 * 1000;
const MALL_GUIDE_TRANSFER_FIELD = 'pendingMallGuideEntry';

function isSafeCityId(value) {
  return typeof value === 'string' && SAFE_CITY_RE.test(value);
}

function cityList() {
  try {
    const list = national.listCities();
    return Array.isArray(list) ? list : [];
  } catch (err) {
    return [];
  }
}

function cityMeta(id) {
  if (!isSafeCityId(id)) return null;
  const list = cityList();
  for (let i = 0; i < list.length; i++) {
    if (list[i] && list[i].id === id) return list[i];
  }
  return null;
}

function isKnownCity(id) {
  return Boolean(cityMeta(id));
}

function defaultFallbackCity() {
  try {
    const fallback = national.defaultCity();
    if (isKnownCity(fallback)) return fallback;
  } catch (err) {
    // ignore
  }
  if (isKnownCity(config.defaultCity)) return config.defaultCity;
  const list = cityList();
  return list.length && list[0] && isSafeCityId(list[0].id) ? list[0].id : 'shanghai';
}

function resolveFallbackCity(city) {
  if (isKnownCity(city)) return city;
  return defaultFallbackCity();
}

function cityNameFor(id) {
  const meta = cityMeta(id);
  return meta && typeof meta.name === 'string' ? meta.name : id || '';
}

function decodePart(part) {
  return decodeURIComponent(String(part).replace(/\+/g, ' '));
}

function parseQueryString(text) {
  let source = String(text || '').trim();
  const hashIndex = source.indexOf('#');
  if (hashIndex !== -1) source = source.slice(0, hashIndex);
  const queryIndex = source.indexOf('?');
  if (queryIndex !== -1) source = source.slice(queryIndex + 1);
  const params = Object.create(null);
  if (!source) return params;
  const parts = source.split('&');
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i];
    if (!part) continue;
    const eq = part.indexOf('=');
    const rawKey = eq === -1 ? part : part.slice(0, eq);
    const rawValue = eq === -1 ? '' : part.slice(eq + 1);
    let key;
    let value;
    try {
      key = decodePart(rawKey);
      // mall 保留原始编码，由 parseMallParam 统一做一次标准解码，避免层层解码。
      value = key === 'mall' ? rawValue : decodePart(rawValue);
    } catch (err) {
      continue;
    }
    if (key && !Object.prototype.hasOwnProperty.call(params, key)) {
      params[key] = value;
    }
  }
  return params;
}

function extractQueryObject(input) {
  if (typeof input === 'string') return parseQueryString(input);
  if (!input || typeof input !== 'object' || Array.isArray(input)) return null;
  if (input.query !== undefined) {
    if (typeof input.query === 'string') return parseQueryString(input.query);
    if (input.query && typeof input.query === 'object' && !Array.isArray(input.query)) {
      return input.query;
    }
    return null;
  }
  if (typeof input.path === 'string' && input.path.indexOf('?') !== -1) {
    return parseQueryString(input.path);
  }
  return input;
}

function extractGuideQuery(input) {
  const query = extractQueryObject(input);
  if (!query || query.view !== 'guide') return null;
  const out = { view: 'guide' };
  if (typeof query.city === 'string') out.city = query.city;
  if (typeof query.mall === 'string') out.mall = query.mall;
  return out;
}

function guideQueryKey(input) {
  const query = extractQueryObject(input);
  if (!query || query.view !== 'guide') return '';
  const city = typeof query.city === 'string' ? query.city.trim() : '';
  const mall = typeof query.mall === 'string' ? query.mall.trim() : '';
  return JSON.stringify(['guide', city, mall]);
}

function parseMallParam(raw) {
  if (typeof raw !== 'string') return { ok: false, value: '' };
  const trimmed = raw.trim();
  if (!trimmed) return { ok: true, value: '' };
  if (trimmed.length > MAX_MALL_PARAM_CHARS) return { ok: false, value: '' };
  if (/[\u0000-\u001f\u007f]/.test(trimmed)) return { ok: false, value: '' };
  let decoded = trimmed;
  if (trimmed.indexOf('%') !== -1) {
    try {
      decoded = decodeURIComponent(trimmed);
    } catch (err) {
      return { ok: false, value: '' };
    }
  }
  decoded = decoded.trim();
  if (!decoded) return { ok: false, value: '' };
  if (decoded.length > MAX_MALL_DECODED_CHARS) return { ok: false, value: '' };
  if (decoded.indexOf('%') !== -1) return { ok: false, value: '' };
  if (/[\u0000-\u001f\u007f]/.test(decoded)) return { ok: false, value: '' };
  if (/[\/\\]/.test(decoded) || decoded.indexOf('..') !== -1) return { ok: false, value: '' };
  return { ok: true, value: decoded };
}

function cityStores(city) {
  if (!isKnownCity(city)) return [];
  try {
    const pkg = national.city(city);
    const stores = pkg && pkg.cityPkg && Array.isArray(pkg.cityPkg.stores) ? pkg.cityPkg.stores : [];
    return stores;
  } catch (err) {
    return [];
  }
}

function recordMallName(map, key, canonical) {
  if (!key || !canonical) return;
  const list = map[key] || (map[key] = []);
  if (list.indexOf(canonical) === -1) list.push(canonical);
}

function mallLookup(city) {
  const rawLookup = Object.create(null);
  const rawLowerLookup = Object.create(null);
  const aliasLookup = Object.create(null);
  const aliasLowerLookup = Object.create(null);
  const stores = cityStores(city);
  for (let i = 0; i < stores.length; i++) {
    const store = stores[i];
    const raw = typeof store.mall === 'string' ? store.mall.trim() : '';
    if (!raw) continue;
    const canonical = mallGroup.groupMallName(raw, city) || raw;
    recordMallName(rawLookup, raw, canonical);
    recordMallName(rawLowerLookup, raw.toLowerCase(), canonical);
    recordMallName(rawLookup, canonical, canonical);
    recordMallName(rawLowerLookup, canonical.toLowerCase(), canonical);
    const aliases = mallGroup.searchMallAliases(raw, city) || [];
    for (let j = 0; j < aliases.length; j++) {
      const name = typeof aliases[j] === 'string' ? aliases[j].trim() : '';
      if (!name) continue;
      recordMallName(aliasLookup, name, canonical);
      recordMallName(aliasLowerLookup, name.toLowerCase(), canonical);
    }
  }
  return {
    rawLookup: rawLookup,
    rawLowerLookup: rawLowerLookup,
    aliasLookup: aliasLookup,
    aliasLowerLookup: aliasLowerLookup,
  };
}

function matchMallName(index, candidate) {
  const raw = typeof candidate === 'string' ? candidate.trim() : '';
  if (!raw) return null;
  const canonical = mallGroup.groupMallName(raw, index.city) || raw;
  const variants = [raw];
  if (canonical && canonical !== raw) variants.push(canonical);
  for (let i = 0; i < variants.length; i++) {
    const name = variants[i];
    if (Object.prototype.hasOwnProperty.call(index.rawLookup, name)) {
      return { status: index.rawLookup[name].length === 1 ? 'ok' : 'ambiguous', mall: index.rawLookup[name][0] || '' };
    }
    const lower = name.toLowerCase();
    if (Object.prototype.hasOwnProperty.call(index.rawLowerLookup, lower)) {
      return {
        status: index.rawLowerLookup[lower].length === 1 ? 'ok' : 'ambiguous',
        mall: index.rawLowerLookup[lower][0] || '',
      };
    }
  }
  for (let j = 0; j < variants.length; j++) {
    const name2 = variants[j];
    if (Object.prototype.hasOwnProperty.call(index.aliasLookup, name2)) {
      return {
        status: index.aliasLookup[name2].length === 1 ? 'ok' : 'ambiguous',
        mall: index.aliasLookup[name2][0] || '',
      };
    }
    const lower2 = name2.toLowerCase();
    if (Object.prototype.hasOwnProperty.call(index.aliasLowerLookup, lower2)) {
      return {
        status: index.aliasLowerLookup[lower2].length === 1 ? 'ok' : 'ambiguous',
        mall: index.aliasLowerLookup[lower2][0] || '',
      };
    }
  }
  return null;
}

function cityPrefixVariants(city) {
  const name = cityNameFor(city);
  if (!name) return [];
  const list = [name + '市', name];
  if (name.slice(-1) === '市') list.unshift(name);
  return list;
}

function resolveMallDetail(city, candidate) {
  if (!isKnownCity(city) || typeof candidate !== 'string') return { status: 'unknown', mall: '' };
  const raw = candidate.trim();
  if (!raw) return { status: 'unknown', mall: '' };
  const index = mallLookup(city);
  index.city = city;
  const direct = matchMallName(index, raw);
  if (direct) return direct;
  const prefixes = cityPrefixVariants(city).sort(function (a, b) { return b.length - a.length; });
  for (let i = 0; i < prefixes.length; i++) {
    const prefix = prefixes[i];
    if (!prefix || raw.length <= prefix.length || raw.indexOf(prefix) !== 0) continue;
    const rest = raw.slice(prefix.length).trim();
    if (!rest) return { status: 'unknown', mall: '' };
    const prefixed = matchMallName(index, rest);
    return prefixed || { status: 'unknown', mall: '' };
  }
  return { status: 'unknown', mall: '' };
}

function resolveMallForCity(city, candidate) {
  const detail = resolveMallDetail(city, candidate);
  return detail.status === 'ok' ? detail.mall : '';
}

function parseGuideRoute(input, fallbackCityInput) {
  const query = extractQueryObject(input);
  if (!query || query.view !== 'guide') {
    return { isGuide: false };
  }
  const fallbackCity = resolveFallbackCity(fallbackCityInput);
  let city = fallbackCity;
  let cityFallback = '';
  if (query.city === undefined || query.city === null || query.city === '') {
    cityFallback = 'missing';
  } else if (typeof query.city !== 'string') {
    cityFallback = 'invalid';
  } else {
    const rawCity = query.city.trim();
    if (!rawCity) cityFallback = 'missing';
    else if (!isSafeCityId(rawCity)) cityFallback = 'invalid';
    else if (!isKnownCity(rawCity)) cityFallback = 'unknown';
    else city = rawCity;
  }

  let mall = '';
  let mallFallback = '';
  let requestedMall = '';
  if (!cityFallback && query.mall !== undefined && query.mall !== null && query.mall !== '') {
    if (typeof query.mall !== 'string') {
      mallFallback = 'invalid';
    } else {
      requestedMall = query.mall;
      const parsedMall = parseMallParam(query.mall);
      if (!parsedMall.ok) {
        mallFallback = 'invalid';
      } else if (!parsedMall.value) {
        mallFallback = 'invalid';
      } else {
        const detail = resolveMallDetail(city, parsedMall.value);
        if (detail.status === 'ok') mall = detail.mall;
        else mallFallback = detail.status;
      }
    }
  }

  let notice = '';
  if (cityFallback === 'missing') {
    notice = '导览链接缺少城市，已显示当前城市导览';
  } else if (cityFallback === 'invalid' || cityFallback === 'unknown') {
    notice = '导览链接中的城市无效，已显示当前城市导览';
  } else if (mallFallback === 'invalid' || mallFallback === 'unknown') {
    notice = '未找到该商场，已显示本城导览';
  } else if (mallFallback === 'ambiguous') {
    notice = '该商场名称存在歧义，已显示本城导览';
  }

  return {
    isGuide: true,
    city: city,
    cityName: cityNameFor(city),
    requestedCity: typeof query.city === 'string' ? query.city : '',
    cityFallback: cityFallback,
    mall: mall,
    requestedMall: requestedMall,
    mallFallback: mallFallback,
    notice: notice,
  };
}

function buildGuidePath(city, mall) {
  if (!isKnownCity(city)) return '';
  let query = 'view=guide&city=' + encodeURIComponent(city);
  if (typeof mall === 'string' && mall.trim()) {
    const canonical = resolveMallForCity(city, mall);
    if (canonical) query += '&mall=' + encodeURIComponent(canonical);
  }
  return SHARE_BASE_PATH + '?' + query;
}

// 门店详情的“逛同商场”入口：仅在所属城市内按规范商场名生成通向导览页的链接。
function buildMallGuidePath(city, mall) {
  if (!isKnownCity(city)) return { ok: false, city: '', mall: '', path: '' };
  const canonical = typeof mall === 'string' ? resolveMallForCity(city, mall) : '';
  if (!canonical) return { ok: false, city: '', mall: '', path: '' };
  const path = buildGuidePath(city, canonical);
  if (!path) return { ok: false, city: '', mall: '', path: '' };
  return { ok: true, city: city, mall: canonical, path: path };
}

function buildGuideShare(city, cityNameInput, mallInput) {
  if (!isKnownCity(city)) return { ok: false, error: '城市无效' };
  const cityName = cityNameFor(city) || (typeof cityNameInput === 'string' ? cityNameInput : city);
  let canonical = '';
  if (typeof mallInput === 'string' && mallInput.trim()) {
    const candidate = mallInput.trim();
    canonical = resolveMallForCity(city, candidate);
    if (!canonical) {
      const parsed = parseMallParam(candidate);
      if (parsed.ok && parsed.value) canonical = resolveMallForCity(city, parsed.value);
    }
  }
  let query = 'view=guide&city=' + encodeURIComponent(city);
  if (canonical) query += '&mall=' + encodeURIComponent(canonical);
  const title = canonical
    ? 'arkmap 商场楼层导览：' + canonical + '（' + cityName + '）'
    : 'arkmap ' + cityName + '商场楼层导览';
  return {
    ok: true,
    title: title,
    path: SHARE_BASE_PATH + '?' + query,
    city: city,
    cityName: cityName,
    mall: canonical,
  };
}

function normalizeMallGuideEntry(raw, now) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const ts = Number(raw.ts);
  const current = typeof now === 'number' && isFinite(now) ? now : Date.now();
  if (!isFinite(ts) || Math.abs(current - ts) > MALL_GUIDE_ENTRY_MAX_AGE_MS) return null;
  const city = typeof raw.city === 'string' ? raw.city.trim() : '';
  const mall = typeof raw.mall === 'string' ? raw.mall.trim() : '';
  if (!isKnownCity(city) || !mall) return null;
  const canonical = resolveMallForCity(city, mall);
  if (!canonical) return null;
  return {
    city: city,
    mall: canonical,
    id: typeof raw.id === 'string' ? raw.id : '',
    ts: ts,
    token: typeof raw.token === 'string' ? raw.token : '',
  };
}

function transferHost(app) {
  if (!app || typeof app !== 'object') return null;
  if (!app.globalData || typeof app.globalData !== 'object') app.globalData = {};
  return app.globalData;
}

function clearMallGuideTimer(app) {
  if (!app || typeof app !== 'object') return;
  const timer = app._mallGuideExpiryTimer;
  if (timer !== undefined && timer !== null) {
    try {
      clearTimeout(timer);
    } catch (err) {
      // ignore
    }
  }
  app._mallGuideExpiryTimer = null;
}

function setPendingMallGuideEntry(app, entry, now) {
  const normalized = normalizeMallGuideEntry(entry, now);
  if (!normalized) return null;
  const host = transferHost(app);
  if (!host) return null;
  clearMallGuideTimer(app);
  try {
    host[MALL_GUIDE_TRANSFER_FIELD] = normalized;
  } catch (err) {
    return null;
  }
  if (host[MALL_GUIDE_TRANSFER_FIELD] !== normalized) return null;
  if (typeof setTimeout === 'function') {
    try {
      const timer = setTimeout(function () {
        clearPendingMallGuideEntry(app, normalized.token);
      }, MALL_GUIDE_ENTRY_MAX_AGE_MS);
      if (timer && typeof timer.unref === 'function') timer.unref();
      app._mallGuideExpiryTimer = timer;
    } catch (err) {
      // ignore
    }
  }
  return normalized;
}

function clearPendingMallGuideEntry(app, token) {
  if (!app || typeof app !== 'object' || !app.globalData || typeof app.globalData !== 'object') return;
  let current;
  try {
    current = app.globalData[MALL_GUIDE_TRANSFER_FIELD];
  } catch (err) {
    return;
  }
  if (current === undefined || current === null) return;
  if (token && current && typeof current === 'object') {
    const existing = typeof current.token === 'string' ? current.token : '';
    if (existing && existing !== token) return;
  }
  try {
    delete app.globalData[MALL_GUIDE_TRANSFER_FIELD];
  } catch (err) {
    try {
      app.globalData[MALL_GUIDE_TRANSFER_FIELD] = null;
    } catch (e) {
      // ignore
    }
  }
  clearMallGuideTimer(app);
}

function consumePendingMallGuideEntry(app, now) {
  if (!app || typeof app !== 'object' || !app.globalData || typeof app.globalData !== 'object') return null;
  let raw;
  try {
    raw = app.globalData[MALL_GUIDE_TRANSFER_FIELD];
  } catch (err) {
    return null;
  }
  if (raw === undefined) return null;
  try {
    delete app.globalData[MALL_GUIDE_TRANSFER_FIELD];
  } catch (err) {
    try {
      app.globalData[MALL_GUIDE_TRANSFER_FIELD] = null;
    } catch (e) {
      // ignore
    }
  }
  clearMallGuideTimer(app);
  return normalizeMallGuideEntry(raw, now);
}

module.exports = {
  SHARE_BASE_PATH: SHARE_BASE_PATH,
  isSafeCityId: isSafeCityId,
  isKnownCity: isKnownCity,
  cityNameFor: cityNameFor,
  extractGuideQuery: extractGuideQuery,
  guideQueryKey: guideQueryKey,
  parseGuideRoute: parseGuideRoute,
  parseMallParam: parseMallParam,
  resolveMallForCity: resolveMallForCity,
  buildGuidePath: buildGuidePath,
  buildMallGuidePath: buildMallGuidePath,
  buildGuideShare: buildGuideShare,
  MALL_GUIDE_ENTRY_MAX_AGE_MS: MALL_GUIDE_ENTRY_MAX_AGE_MS,
  MALL_GUIDE_TRANSFER_FIELD: MALL_GUIDE_TRANSFER_FIELD,
  normalizeMallGuideEntry: normalizeMallGuideEntry,
  setPendingMallGuideEntry: setPendingMallGuideEntry,
  clearPendingMallGuideEntry: clearPendingMallGuideEntry,
  consumePendingMallGuideEntry: consumePendingMallGuideEntry,
};
