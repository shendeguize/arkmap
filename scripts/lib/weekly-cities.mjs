/**
 * 城市契约（只读，唯一来源 data/cities.json）：
 * - 本模块不内置任何第二套城市列表；唯一来源是 root/data/cities.json；
 * - 元素格式 { id, name, prefix, bounds: [west, south, east, north], target }；
 * - id 为小写拼音，name 为不带“市”的中文名，prefix 全局唯一；
 * - bounds 为 GCJ-02 宽行政范围，用于拦截明显错城市/错坐标系的记录；
 * - 文件缺失或校验失败时返回空城市列表与安全错误代码，由报告显式提示人工修复，
 *   不回退到任何内置/第二套城市配置。
 *
 * 本模块不写任何文件，也不发起网络请求。
 */
import fs from 'node:fs';
import path from 'node:path';

export const CITY_CONTRACT_RELATIVE_PATH = 'data/cities.json';

export const CITY_CONTRACT_KEYS = Object.freeze(['bounds', 'id', 'name', 'prefix', 'target']);
const CITY_ID_RE = /^[a-z]+$/;
const PREFIX_RE = /^[a-z]{2,4}$/;
const STORE_ID_RE = /^store-([a-z]{2,})-([0-9]{3})$/;
const CONTROL_OR_SPACE_RE = /[\s\u0000-\u001f\u007f]/;

function cloneCities(cities) {
  return cities.map((city) => ({
    id: city.id,
    name: city.name,
    prefix: city.prefix,
    bounds: [...city.bounds],
    target: city.target,
  }));
}

/**
 * 校验城市契约数组；返回错误代码列表（不包含外部原文，便于安全输出）。
 */
export function validateCityContract(value) {
  const errors = [];
  if (!Array.isArray(value)) return { ok: false, errors: ['不是数组'], cities: [] };
  if (value.length === 0) return { ok: false, errors: ['数组为空'], cities: [] };

  const ids = new Set();
  const prefixes = new Set();
  const names = new Set();
  const cities = [];

  value.forEach((item, index) => {
    const label = `第${index + 1}项`;
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      errors.push(`${label}不是对象`);
      return;
    }
    const keys = Object.keys(item).sort();
    if (keys.join(',') !== CITY_CONTRACT_KEYS.join(',')) {
      errors.push(`${label}字段不符合契约`);
      return;
    }
    const { id, name, prefix, bounds, target } = item;
    if (typeof id !== 'string' || !CITY_ID_RE.test(id)) {
      errors.push(`${label} id 须为小写拼音`);
      return;
    }
    if (typeof name !== 'string' || !name.trim() || name.length > 10) {
      errors.push(`${label} name 非法`);
      return;
    }
    if (CONTROL_OR_SPACE_RE.test(name) || name.includes('市')) {
      errors.push(`${label} name 须为不带“市”的中文名`);
      return;
    }
    if (typeof prefix !== 'string' || !PREFIX_RE.test(prefix)) {
      errors.push(`${label} prefix 须为 2-4 位小写字母`);
      return;
    }
    if (ids.has(id)) {
      errors.push(`${label} id 重复`);
      return;
    }
    if (prefixes.has(prefix)) {
      errors.push(`${label} prefix 重复`);
      return;
    }
    if (names.has(name)) {
      errors.push(`${label} name 重复`);
      return;
    }
    if (!Array.isArray(bounds) || bounds.length !== 4 || bounds.some((n) => typeof n !== 'number' || !Number.isFinite(n))) {
      errors.push(`${label} bounds 须为 4 个有限数字`);
      return;
    }
    const [west, south, east, north] = bounds;
    if (west >= east || south >= north) {
      errors.push(`${label} bounds 顺序须为 west,south,east,north`);
      return;
    }
    if (west < -180 || east > 180 || south < -90 || north > 90) {
      errors.push(`${label} bounds 超出经纬度范围`);
      return;
    }
    if (!Number.isInteger(target) || target < 1 || target > 10000) {
      errors.push(`${label} target 须为 1-10000 的整数`);
      return;
    }
    ids.add(id);
    prefixes.add(prefix);
    names.add(name);
    cities.push({ id, name, prefix, bounds: [west, south, east, north], target });
  });

  if (errors.length > 0) return { ok: false, errors, cities: [] };
  return { ok: true, errors: [], cities };
}

/**
 * 读取 root/data/cities.json（唯一城市契约来源）。
 * 永不抛出：缺失/解析/校验错误作为 errors 返回，cities 为空数组。
 * source: 'data/cities.json' | 'missing' | 'invalid'。
 */
export function loadCityContract(root) {
  const file = path.join(root, CITY_CONTRACT_RELATIVE_PATH);
  if (!fs.existsSync(file)) {
    return {
      source: 'missing',
      path: CITY_CONTRACT_RELATIVE_PATH,
      cities: [],
      errors: ['缺少唯一城市契约 data/cities.json（不回退第二套城市配置）'],
      warnings: [],
    };
  }
  let parsed;
  try {
    parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return {
      source: 'invalid',
      path: CITY_CONTRACT_RELATIVE_PATH,
      cities: [],
      errors: ['data/cities.json 解析失败（不回退第二套城市配置）'],
      warnings: [],
    };
  }
  const result = validateCityContract(parsed);
  if (!result.ok) {
    return {
      source: 'invalid',
      path: CITY_CONTRACT_RELATIVE_PATH,
      cities: [],
      errors: result.errors.map((e) => `data/cities.json 无效（${e}）；不回退第二套城市配置`),
      warnings: [],
    };
  }
  return {
    source: 'data/cities.json',
    path: CITY_CONTRACT_RELATIVE_PATH,
    cities: cloneCities(result.cities),
    errors: [],
    warnings: [],
  };
}

export function parseStoreId(id) {
  if (typeof id !== 'string') return { valid: false, prefix: null, number: null };
  const m = id.match(STORE_ID_RE);
  if (!m) return { valid: false, prefix: null, number: null };
  return { valid: true, prefix: m[1], number: Number(m[2]) };
}

export function isInCityBounds(lat, lng, bounds) {
  if (!Array.isArray(bounds) || bounds.length !== 4) return false;
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return false;
  const [west, south, east, north] = bounds;
  return lat >= south && lat <= north && lng >= west && lng <= east;
}

/**
 * 解析门店所属城市并返回结构性问题（不修改门店数据）：
 * - 优先 store.city 精确匹配契约 id；
 * - 其次 store.city_name 匹配中文名；
 * - 再次按 store-<prefix>-NNN 前缀匹配（旧上海 store-sh-NNN 与新增 store-前缀-NNN 均适用）。
 */
export function resolveStoreCity(store, cities) {
  const issues = [];
  const idInfo = parseStoreId(store && store.id);
  if (!idInfo.valid) issues.push('STORE_ID_FORMAT_INVALID');

  let city = null;
  let via = null;
  if (store && typeof store.city === 'string') {
    city = cities.find((c) => c.id === store.city) || null;
    if (city) via = 'city';
  }
  if (!city && store && typeof store.city_name === 'string') {
    city = cities.find((c) => c.name === store.city_name) || null;
    if (city) via = 'city_name';
  }
  if (!city && idInfo.valid) {
    city = cities.find((c) => c.prefix === idInfo.prefix) || null;
    if (city) via = 'id_prefix';
  }
  if (!city) {
    issues.push('CITY_UNKNOWN');
    return { city: null, city_id: null, city_name: null, via: null, prefix: idInfo.prefix, idInfo, issues };
  }
  if (via !== 'city' && store && typeof store.city === 'string' && store.city) {
    issues.push('CITY_FIELD_MISMATCH');
  }
  if (idInfo.valid && idInfo.prefix !== city.prefix) {
    issues.push('CITY_PREFIX_MISMATCH');
  }
  return {
    city,
    city_id: city.id,
    city_name: city.name,
    via,
    prefix: city.prefix,
    idInfo,
    issues,
  };
}

export function totalCityTarget(cities) {
  return (cities || []).reduce((sum, city) => sum + (Number.isInteger(city.target) ? city.target : 0), 0);
}
