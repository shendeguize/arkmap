/**
 * 城市配置单一来源：读取仓库 data/cities.json（{id,name,prefix,bounds,target}）。
 * 本模块只读，不写文件、不联网；所有 JS 模块通过这里消费城市契约。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const DEFAULT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const CITY_KEYS = ['bounds', 'id', 'name', 'prefix', 'target'];
const SHANGHAI_CENTER = { lat: 31.2304, lng: 121.4737 };

export function validateCityConfig(cities) {
  const errors = [];
  if (!Array.isArray(cities) || cities.length === 0) {
    return { valid: false, errors: ['data/cities.json 必须为非空数组'], cities: [] };
  }
  const ids = new Set();
  const prefixes = new Set();
  const names = new Set();
  const out = [];
  cities.forEach((city, i) => {
    const where = `cities[${i}]`;
    if (!city || typeof city !== 'object' || Array.isArray(city)) {
      errors.push(`${where} 必须是对象`);
      return;
    }
    const keys = Object.keys(city).sort();
    if (keys.join(',') !== CITY_KEYS.join(',')) {
      errors.push(`${where} 字段须恰为 ${CITY_KEYS.join('/')}`);
      return;
    }
    const { id, name, prefix, bounds, target } = city;
    if (typeof id !== 'string' || !/^[a-z]+$/.test(id)) {
      errors.push(`${where}.id 必须为小写拼音`);
      return;
    }
    if (typeof name !== 'string' || !/^[\u4e00-\u9fff]+$/.test(name) || name.endsWith('市')) {
      errors.push(`${where}.name 必须为不带“市”的中文名`);
      return;
    }
    if (typeof prefix !== 'string' || !/^[a-z]{2}$/.test(prefix)) {
      errors.push(`${where}.prefix 必须为 2 位小写字母`);
      return;
    }
    if (
      !Array.isArray(bounds) ||
      bounds.length !== 4 ||
      !bounds.every((n) => typeof n === 'number' && Number.isFinite(n)) ||
      !(bounds[0] < bounds[2] && bounds[1] < bounds[3])
    ) {
      errors.push(`${where}.bounds 必须为 [west,south,east,north] 合法范围`);
      return;
    }
    if (!Number.isInteger(target) || target <= 0) {
      errors.push(`${where}.target 必须为正整数`);
      return;
    }
    if (ids.has(id)) {
      errors.push(`${where}.id 重复: ${id}`);
      return;
    }
    if (prefixes.has(prefix)) {
      errors.push(`${where}.prefix 全局重复: ${prefix}`);
      return;
    }
    if (names.has(name)) {
      errors.push(`${where}.name 重复: ${name}`);
      return;
    }
    ids.add(id);
    prefixes.add(prefix);
    names.add(name);
    out.push({ id, name, prefix, bounds: [...bounds], target });
  });
  if (errors.length > 0) return { valid: false, errors, cities: [] };
  return { valid: true, errors: [], cities: out };
}

export function loadCityContract(root = DEFAULT_ROOT) {
  const file = path.join(root, 'data/cities.json');
  let raw;
  if (!fs.existsSync(file)) {
    throw new Error(`缺少权威城市配置 data/cities.json: ${file}`);
  }
  try {
    raw = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (err) {
    throw new Error(`无法读取城市契约 data/cities.json: ${err.message}`);
  }
  const checked = validateCityConfig(raw);
  if (!checked.valid) {
    throw new Error(`城市契约 data/cities.json 非法: ${checked.errors.join('; ')}`);
  }
  return checked.cities;
}

export const CITIES = Object.freeze(
  loadCityContract().map((city) =>
    Object.freeze({ ...city, bounds: Object.freeze([...city.bounds]) })
  )
);

export const CITY_NAMES = Object.freeze(
  Object.fromEntries(CITIES.map((c) => [c.id, c.name]))
);

export const CITY_PREFIX = Object.freeze(
  Object.fromEntries(CITIES.map((c) => [c.id, c.prefix]))
);

// bounds 统一转换为 validate/geo 使用的 minLat/maxLat/minLng/maxLng 结构。
export const CITY_BOUNDS = Object.freeze(
  Object.fromEntries(
    CITIES.map((c) => {
      const [west, south, east, north] = c.bounds;
      return [c.id, Object.freeze({ minLat: south, maxLat: north, minLng: west, maxLng: east })];
    })
  )
);

// data/cities.json 不存中心点：上海沿用历史中心，其余取宽行政范围中点。
export const CITY_CENTERS = Object.freeze(
  Object.fromEntries(
    CITIES.map((c) => {
      if (c.id === 'shanghai') return [c.id, Object.freeze({ ...SHANGHAI_CENTER })];
      const [west, south, east, north] = c.bounds;
      return [c.id, Object.freeze({ lat: (south + north) / 2, lng: (west + east) / 2 })];
    })
  )
);

const CITY_LOOKUP = (() => {
  const map = new Map();
  for (const city of CITIES) {
    map.set(city.id, city.id);
    map.set(city.prefix, city.id);
    map.set(city.name, city.id);
    map.set(`${city.name}市`, city.id);
  }
  return map;
})();

/**
 * 归一化城市输入：支持中文名、中文名带“市”、小写拼音 id、大写/混合大小写、
 * 双字母前缀（sh/sz/su 等）。空白或未知返回空字符串，绝不回退到上海。
 */
export function normalizeCity(value) {
  const raw = String(value ?? '').trim();
  if (!raw) return '';
  const key = raw
    .replace(/[！-～]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xfee0))
    .replace(/[\s'’]/g, '')
    .toLowerCase();
  return CITY_LOOKUP.get(key) || '';
}

export function isKnownCity(city) {
  return Object.prototype.hasOwnProperty.call(CITY_NAMES, city);
}

// Issue 标签只使用仓库已存在的 city/shanghai 与 city/other，避免未同步新标签导致 422。
export function cityLabelFor(city) {
  return city === 'shanghai' ? 'city/shanghai' : 'city/other';
}
