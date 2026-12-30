/**
 * 多城城市契约（data/cities.json）读取、校验与门店归属判定。
 *
 * 契约（由上游另行维护，本模块只读）：
 *   [{ "id": "shanghai", "name": "上海", "prefix": "sh",
 *      "bounds": [west, south, east, north], "target": 100 }, ...]
 * - id 为小写拼音；name 为中文且不带“市”；prefix 全局唯一；
 * - bounds 为 GCJ-02 宽行政范围 [west, south, east, north]；
 * - 门店编号沿用 store-<prefix>-NNN（上海旧编号 store-sh-NNN 即 store-<prefix>-NNN）。
 *
 * 文件缺失时回退到与契约一致的内置 20 城默认表，保证工具在 data/cities.json 落地前可用；
 * 不写入、不创建 data/cities.json。
 */
import fs from 'node:fs';

// GCJ-02 宽行政范围；仅用于城市归属与明显错配提示，不做精确边界判定。
export const DEFAULT_CITIES = [
  { id: 'shanghai', name: '上海', prefix: 'sh', bounds: [120.8, 30.6, 122.2, 31.9], target: 100 },
  { id: 'beijing', name: '北京', prefix: 'bj', bounds: [115.4, 39.4, 117.5, 41.1], target: 50 },
  { id: 'shenzhen', name: '深圳', prefix: 'sz', bounds: [113.7, 22.4, 114.7, 22.9], target: 50 },
  { id: 'guangzhou', name: '广州', prefix: 'gz', bounds: [112.9, 22.5, 114.1, 23.95], target: 20 },
  { id: 'chengdu', name: '成都', prefix: 'cd', bounds: [102.9, 30.0, 104.9, 31.5], target: 20 },
  { id: 'hangzhou', name: '杭州', prefix: 'hz', bounds: [118.3, 29.1, 120.8, 30.6], target: 20 },
  { id: 'nanjing', name: '南京', prefix: 'nj', bounds: [118.3, 31.2, 119.4, 32.6], target: 20 },
  { id: 'wuhan', name: '武汉', prefix: 'wh', bounds: [113.7, 29.9, 115.2, 31.4], target: 20 },
  { id: 'chongqing', name: '重庆', prefix: 'cq', bounds: [105.3, 28.1, 110.2, 32.2], target: 20 },
  { id: 'xian', name: '西安', prefix: 'xa', bounds: [107.7, 33.7, 109.8, 34.8], target: 20 },
  { id: 'suzhou', name: '苏州', prefix: 'su', bounds: [119.9, 30.75, 121.6, 32.1], target: 20 },
  { id: 'tianjin', name: '天津', prefix: 'tj', bounds: [116.7, 38.5, 118.1, 40.3], target: 20 },
  { id: 'changsha', name: '长沙', prefix: 'cs', bounds: [111.9, 27.8, 114.3, 28.7], target: 20 },
  { id: 'zhengzhou', name: '郑州', prefix: 'zz', bounds: [112.7, 34.2, 114.2, 35.0], target: 20 },
  { id: 'qingdao', name: '青岛', prefix: 'qd', bounds: [119.9, 35.6, 121.0, 37.2], target: 20 },
  { id: 'jinan', name: '济南', prefix: 'jn', bounds: [116.2, 36.0, 117.9, 37.4], target: 20 },
  { id: 'shenyang', name: '沈阳', prefix: 'sy', bounds: [122.2, 41.1, 123.8, 43.0], target: 20 },
  { id: 'xiamen', name: '厦门', prefix: 'xm', bounds: [117.9, 24.4, 118.5, 24.9], target: 20 },
  { id: 'fuzhou', name: '福州', prefix: 'fz', bounds: [118.3, 25.5, 120.5, 26.7], target: 20 },
  { id: 'kunming', name: '昆明', prefix: 'km', bounds: [102.2, 24.4, 103.6, 26.6], target: 20 },
];

export const DEFAULT_PREFIXES = Object.fromEntries(DEFAULT_CITIES.map((c) => [c.id, c.prefix]));

export function validateCities(list) {
  if (!Array.isArray(list) || list.length === 0) throw new Error('城市契约需为非空数组');
  const ids = new Set();
  const prefixes = new Set();
  for (const city of list) {
    if (!city || typeof city !== 'object' || Array.isArray(city)) throw new Error('城市条目需为对象');
    if (typeof city.id !== 'string' || !/^[a-z]+$/.test(city.id)) {
      throw new Error(`城市 id 需为小写拼音: ${city?.id}`);
    }
    if (typeof city.name !== 'string' || !city.name.trim() || city.name.endsWith('市')) {
      throw new Error(`城市 name 需为不带“市”的中文名: ${city?.name}`);
    }
    if (typeof city.prefix !== 'string' || !/^[a-z]{2,3}$/.test(city.prefix)) {
      throw new Error(`城市 prefix 需为 2-3 位小写字母: ${city?.prefix}`);
    }
    if (ids.has(city.id)) throw new Error(`城市 id 重复: ${city.id}`);
    if (prefixes.has(city.prefix)) throw new Error(`城市 prefix 重复: ${city.prefix}`);
    ids.add(city.id);
    prefixes.add(city.prefix);
    const b = city.bounds;
    if (!Array.isArray(b) || b.length !== 4 || b.some((n) => typeof n !== 'number' || !Number.isFinite(n))) {
      throw new Error(`城市 bounds 需为 [west,south,east,north]: ${city.id}`);
    }
    if (!(b[0] < b[2] && b[1] < b[3])) throw new Error(`城市 bounds 顺序非法: ${city.id}`);
    if (!Number.isInteger(city.target) || city.target <= 0) {
      throw new Error(`城市 target 需为正整数: ${city.id}`);
    }
  }
  return list;
}

// 读取城市契约：显式 paths.cities / paths.citiesPath 优先；否则读取 root/data/cities.json；不存在则用内置默认表。
export function loadCityContract(options = {}) {
  let raw = null;
  let source = 'default';
  const explicit = options.cities || options.citiesPath || null;
  const file = explicit
    ? (typeof explicit === 'string' ? explicit : null)
    : options.root
      ? `${options.root}/data/cities.json`
      : null;
  if (Array.isArray(explicit)) {
    raw = explicit;
    source = 'provided';
  } else if (explicit && typeof explicit === 'object' && Array.isArray(explicit.cities)) {
    raw = explicit.cities;
    source = 'provided';
  } else if (explicit) {
    if (!file) throw new Error('城市契约格式非法: 需为数组、{cities:[...]} 或文件路径');
    if (!fs.existsSync(file)) throw new Error('显式指定的城市契约文件不存在');
    try {
      raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch {
      throw new Error('城市契约不是合法 JSON: data/cities.json');
    }
    source = 'file';
  } else if (file && fs.existsSync(file)) {
    try {
      raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch {
      throw new Error('城市契约不是合法 JSON: data/cities.json');
    }
    source = 'file';
  }
  const cities = raw ? validateCities(raw) : validateCities(DEFAULT_CITIES.map((c) => ({ ...c })));
  return {
    source,
    cities,
    byId: new Map(cities.map((c) => [c.id, c])),
    byPrefix: new Map(cities.map((c) => [c.prefix, c])),
  };
}

// 解析 --city：接受 id（beijing）或中文名（北京/北京市）。
export function resolveCity(contract, value) {
  if (!value) return null;
  const raw = String(value).trim();
  const compact = raw.replace(/市$/, '').toLowerCase();
  const cities = Array.isArray(contract) ? contract : contract?.cities || [];
  return (
    cities.find((c) => c.id === compact) ||
    cities.find((c) => c.name === raw.replace(/市$/, '')) ||
    null
  );
}

export function cityStorePrefix(city) {
  return `store-${city.prefix}-`;
}

// 门店编号契约校验：store-<prefix>-NNN。
export function parseStoreId(id) {
  const m = String(id || '').match(/^store-([a-z]{2,3})-(\d{3})$/);
  return m ? { prefix: m[1], number: m[2] } : null;
}

// 门店归属城市：优先 store.city；缺失时按编号前缀；两者冲突时按 store.city（并由 validateStoreCityContract 提示）。
export function cityIdOfStore(store, contract) {
  const cities = Array.isArray(contract) ? contract : contract?.cities || [];
  if (store?.city) {
    const byId = cities.find((c) => c.id === store.city);
    if (byId) return byId.id;
  }
  const parsed = parseStoreId(store?.id);
  if (parsed) {
    const byPrefix = cities.find((c) => c.prefix === parsed.prefix);
    if (byPrefix) return byPrefix.id;
  }
  return null;
}

export function storesForCity(stores, city) {
  if (!city) return stores;
  return (stores || []).filter((s) => {
    if (s.city) return s.city === city.id;
    const parsed = parseStoreId(s.id);
    if (parsed) return parsed.prefix === city.prefix;
    // 旧 fixture：无 city 且编号不符合 store-<prefix>-NNN 的，仅在上海默认口径下保留兼容。
    return city.id === 'shanghai';
  });
}

export function validateStoreCityContract(stores, contract) {
  const warnings = [];
  for (const store of stores || []) {
    const parsed = parseStoreId(store?.id);
    if (!parsed) {
      warnings.push({ store_id: store?.id || null, reason: 'store_id_format_invalid' });
      continue;
    }
    const city = contract.byPrefix.get(parsed.prefix);
    if (!city) {
      warnings.push({ store_id: store.id, reason: 'unknown_store_prefix' });
    } else if (store.city && store.city !== city.id) {
      warnings.push({ store_id: store.id, reason: 'store_city_prefix_mismatch', store_city: store.city, prefix_city: city.id });
    }
  }
  return warnings;
}

export function cityInBounds(city, latitude, longitude) {
  const [west, south, east, north] = city.bounds;
  return longitude >= west && longitude <= east && latitude >= south && latitude <= north;
}

export function findCityByPoint(contract, latitude, longitude) {
  const cities = Array.isArray(contract) ? contract : contract?.cities || [];
  return cities.find((c) => cityInBounds(c, latitude, longitude)) || null;
}

export function cityAliases(city, lexicon) {
  const extra = lexicon?.cities?.[city.id]?.aliases || [];
  return [...new Set([city.name, ...extra])].filter(Boolean);
}

// 上海道路名易与契约城市名冲突；只按上海路名处理，不当作异地城市提及。
// 跨目标城市通用的是最明确指向上海的「南京东路/南京西路/苏州河」；
// 仅在上海目标下额外屏蔽福州路/北京东路等上海路名，避免误伤广州北京路等本地路名。
export const SHANGHAI_ROAD_PATTERN = /南京东路|南京西路|苏州河/g;
export const SHANGHAI_LOCAL_ROAD_PATTERN = /南京东路|南京西路|苏州河|北京东路|北京西路|福州路|厦门路|昆明路|天津路|重庆北路|重庆南路|成都北路|成都南路|济南路|青岛路/g;

// 检测文本中提到的城市；南京东路/南京西路/苏州河等上海路名不按异地城市误判。
export function detectCityMentions(text, contract, options = {}) {
  let hay = String(text || '');
  const targetId = options.targetCityId || null;
  const shanghaiRoadPattern = new RegExp(SHANGHAI_ROAD_PATTERN.source, 'g');
  if (targetId === 'shanghai') {
    hay = hay.replace(new RegExp(SHANGHAI_LOCAL_ROAD_PATTERN.source, 'g'), ' ');
  } else if (targetId && hasShanghaiRoad(hay)) {
    // 对非上海目标，上海路名本身就指向上海，归一成上海以便跨城判定。
    hay = hay.replace(shanghaiRoadPattern, '上海');
  }
  const cities = Array.isArray(contract) ? contract : contract?.cities || [];
  const hits = [];
  for (const city of cities) {
    const aliases = cityAliases(city, options.lexicon);
    const alias = aliases.find((a) => a && hay.includes(a));
    if (alias) hits.push({ city_id: city.id, name: city.name, matched: alias });
  }
  return hits;
}

function hasShanghaiRoad(text) {
  return new RegExp(SHANGHAI_ROAD_PATTERN.source).test(text);
}

export function otherCityNames(cities, targetCityId, lexicon) {
  const names = [];
  for (const city of cities || []) {
    if (city.id === targetCityId) continue;
    for (const alias of cityAliases(city, lexicon)) names.push(alias);
  }
  return names;
}
