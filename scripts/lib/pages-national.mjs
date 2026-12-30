/**
 * 网页全国（web-map-data）索引与协作台覆盖汇总（data/coverage.json）辅助模块。
 * 只生成公开聚合/索引数据，不读取门店隐私明细；所有读取校验失败即抛出。
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CITIES } from './cities.mjs';
import { analyzeCoverage, buildPublicMetrics } from './store-coverage.mjs';

export const WEB_DATA_DIR = 'web-map-data';
export const COVERAGE_FILE = 'data/coverage.json';
export const INDEX_FILE = 'index.json';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

const INDEX_KEYS = ['version', 'cities'];
const INDEX_CITY_KEYS = ['id', 'name', 'prefix', 'bounds', 'target', 'count'];
const COVERAGE_KEYS = ['cities', 'totalEligible', 'totalTarget'];
const COVERAGE_CITY_KEYS = ['id', 'name', 'target', 'visible', 'eligible', 'pending', 'stale', 'duplicates', 'arknights'];

function fail(message) {
  throw new Error(message);
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function sameKeys(obj, keys, where) {
  if (!isPlainObject(obj)) fail(`${where} 不是对象`);
  const actual = Object.keys(obj).sort();
  const expected = [...keys].sort();
  if (actual.join(',') !== expected.join(',')) {
    fail(`${where} 字段必须恰为 ${keys.join('/')}`);
  }
}

function sameBounds(a, b) {
  return Array.isArray(a) && a.length === 4 && a.every((n, i) => n === b[i]);
}

/**
 * 由城市契约（data/cities.json）与全国 manifest 推导 web-map-data/index.json。
 * 按契约全部城市顺序输出，count 为可见门店数（0 保留），version 与全国 manifest 一致。
 */
export function buildCityIndex({ version, manifest, cities = CITIES }) {
  if (typeof version !== 'string' || !version) fail('索引 version 缺失');
  if (!isPlainObject(manifest) || !isPlainObject(manifest.cities)) fail('全国 manifest.cities 缺失');
  const counts = new Map();
  for (const [id, info] of Object.entries(manifest.cities)) {
    if (!cities.some((c) => c.id === id)) fail(`索引包含未知城市: ${id}`);
    if (!isPlainObject(info) || !Number.isInteger(info.store_count) || info.store_count < 0) {
      fail(`全国 manifest 城市 ${id} store_count 不合法`);
    }
    counts.set(id, info.store_count);
  }
  return {
    version,
    cities: cities.map((city) => ({
      id: city.id,
      name: city.name,
      prefix: city.prefix,
      bounds: [...city.bounds],
      target: city.target,
      count: counts.get(city.id) || 0,
    })),
  };
}

export function validateCityIndex(index, { version, manifest, cities = CITIES } = {}) {
  sameKeys(index, INDEX_KEYS, '网页索引');
  if (typeof index.version !== 'string' || !index.version) fail('网页索引 version 缺失');
  if (version !== undefined && index.version !== version) fail('网页索引 version 与全国 manifest 不一致');
  if (!Array.isArray(index.cities)) fail('网页索引 cities 必须是数组');
  if (index.cities.length !== cities.length) {
    fail(`网页索引城市数量不匹配: 期望 ${cities.length}，实际 ${index.cities.length}`);
  }
  const counts = new Map();
  if (manifest && isPlainObject(manifest.cities)) {
    for (const [id, info] of Object.entries(manifest.cities)) {
      if (isPlainObject(info) && Number.isInteger(info.store_count)) counts.set(id, info.store_count);
    }
  }
  const seen = new Set();
  index.cities.forEach((item, i) => {
    const where = `网页索引.cities[${i}]`;
    sameKeys(item, INDEX_CITY_KEYS, where);
    const city = cities[i];
    if (item.id !== city.id) fail(`${where}.id 顺序或值不匹配: ${item.id}`);
    if (seen.has(item.id)) fail(`${where}.id 重复: ${item.id}`);
    seen.add(item.id);
    if (item.name !== city.name) fail(`${where}.name 与城市契约不一致`);
    if (item.prefix !== city.prefix) fail(`${where}.prefix 与城市契约不一致`);
    if (!Array.isArray(item.bounds) || !sameBounds(item.bounds, city.bounds)) {
      fail(`${where}.bounds 与城市契约不一致`);
    }
    if (item.target !== city.target) fail(`${where}.target 与城市契约不一致`);
    if (!Number.isInteger(item.count) || item.count < 0) fail(`${where}.count 必须是非负整数`);
    if (manifest) {
      const expected = counts.get(city.id) || 0;
      if (item.count !== expected) {
        fail(`网页索引 ${city.id} count 与全国 manifest 数量不匹配: ${item.count} != ${expected}`);
      }
    }
  });
  return index;
}

export function validateCoverage(coverage, { cities = CITIES } = {}) {
  sameKeys(coverage, COVERAGE_KEYS, '覆盖汇总');
  if (!Array.isArray(coverage.cities)) fail('覆盖汇总 cities 必须是数组');
  if (coverage.cities.length !== cities.length) {
    fail(`覆盖汇总城市数量不匹配: 期望 ${cities.length}，实际 ${coverage.cities.length}`);
  }
  let eligibleSum = 0;
  let targetSum = 0;
  coverage.cities.forEach((item, i) => {
    const where = `覆盖汇总.cities[${i}]`;
    sameKeys(item, COVERAGE_CITY_KEYS, where);
    const city = cities[i];
    if (item.id !== city.id) fail(`${where}.id 顺序或值不匹配: ${item.id}`);
    if (item.name !== city.name) fail(`${where}.name 与城市契约不一致`);
    if (item.target !== city.target) fail(`${where}.target 与城市契约不一致`);
    for (const key of ['visible', 'eligible', 'pending', 'stale', 'duplicates', 'arknights']) {
      if (!Number.isInteger(item[key]) || item[key] < 0) fail(`${where}.${key} 必须是非负整数`);
    }
    eligibleSum += item.eligible;
    targetSum += item.target;
  });
  if (!Number.isInteger(coverage.totalEligible) || coverage.totalEligible < 0) {
    fail('覆盖汇总.totalEligible 必须是非负整数');
  }
  if (!Number.isInteger(coverage.totalTarget) || coverage.totalTarget < 0) {
    fail('覆盖汇总.totalTarget 必须是非负整数');
  }
  if (coverage.totalEligible !== eligibleSum) fail('覆盖汇总.totalEligible 与各城合计不一致');
  if (coverage.totalTarget !== targetSum) fail('覆盖汇总.totalTarget 与各城目标合计不一致');
  return coverage;
}

/**
 * 调用已验收的覆盖统计模块（scripts/lib/store-coverage.mjs）生成公开汇总。
 * 仅输出聚合数，不含任何门店明细；不写 data/ 源文件。
 */
export function buildCoverage({ root = REPO_ROOT, now = new Date(), cities } = {}) {
  const report = analyzeCoverage({ root, now, ...(cities ? { cities } : {}) });
  const metrics = buildPublicMetrics(report);
  return validateCoverage(metrics, cities ? { cities } : undefined);
}
