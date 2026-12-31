#!/usr/bin/env node
/**
 * 生成微信小程序本地验证用的全国公开数据快照（单份紧凑 CommonJS）。
 *
 * 数据源只有一个：现有 Go 全国构建 `go run ./cmd/arkmap build --web` 产出的
 * dist-web/（index.json、manifest.json、catalog/boxes.json、cities/、stores/）。
 * 本脚本不扫描 data/ 源库、不复制城市清单、不联网、不改 miniprogram/data。
 *
 * 用法：
 *   node scripts/build-mini-national.mjs           # 以当前仓重建快照
 *   node scripts/build-mini-national.mjs --check   # 检查已提交快照是否滞后（不写文件）
 *   node scripts/build-mini-national.mjs --source dist-web [--now RFC3339]
 *
 * 默认会调用 Go web 构建；为避免污染工作树，Go 构建在临时目录（data/schemas 只读符号链接）
 * 中执行。时间默认取最近一次数据提交时间，保证同仓可重复字节；--now 可显式指定同一版时间。
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { privacyFindings } from './lib/io.mjs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const snapshotCodec = require('../miniprogram/utils/snapshot-codec.js');

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const OUTPUT_REL = 'miniprogram/snapshots/national.js';
export const OUTPUT = path.join(ROOT, OUTPUT_REL);
export const SCHEMA = 1;

const VISIBLE_VERIFICATIONS = new Set(['corroborated', 'reviewed', 'published', 'dormant']);
const SAFE_CITY_ID_RE = /^[a-z0-9][a-z0-9-]{1,31}$/;
const SAFE_STORE_ID_RE = /^[a-z0-9][a-z0-9-]{2,80}$/;
const SHA256_RE = /^[a-f0-9]{64}$/;
const SAFE_CITY_FILE_RE = /^cities\/[a-z0-9-]{2,32}\.json$/;
const SAFE_CATALOG_FILE_RE = /^catalog\/[a-z0-9_-]+\.json$/;

const STORE_SUMMARY_KEYS = [
  'id', 'name', 'city', 'city_name', 'mall', 'floor', 'address', 'latitude', 'longitude',
  'coordinate_precision', 'status', 'arknights_level', 'product_types', 'verification',
  'last_verified_at', 'updated_at', 'source_count', 'observation_count', 'box_ids',
];
const STORE_DETAIL_KEYS = [
  'id', 'name', 'city', 'city_name', 'mall', 'floor', 'address', 'latitude', 'longitude',
  'coordinate_system', 'coordinate_precision', 'status', 'arknights_level', 'product_types',
  'verification', 'last_verified_at', 'updated_at', 'sources', 'notes', 'observations', 'boxes',
];
const OBSERVATION_KEYS = [
  'id', 'store_id', 'box_ids', 'product_types', 'observed_at', 'source_type', 'source_title',
  'source_url', 'source_author', 'verification', 'freshness', 'updated_at', 'notes',
];
const BOX_KEYS = [
  'id', 'series', 'box_no', 'name', 'product_type', 'status', 'release_date', 'operators',
  'operators_note', 'designs_per_box', 'operators_per_series', 'probability', 'box_spec',
  'updated_at', 'notes', 'sources',
];
const SOURCE_KEYS = ['type', 'title', 'url', 'author', 'published_at', 'accessed_at', 'note'];
const PACKAGE_KEYS = [
  'city', 'city_name', 'version', 'generated_at', 'updated_at', 'store_count',
  'observation_count', 'stores', 'observations',
];
const MANIFEST_CITY_KEYS = ['name', 'file', 'sha256', 'size', 'store_count', 'updated_at', 'version'];
const CATALOG_KEYS = ['version', 'generated_at', 'boxes'];
const CATALOG_META_KEYS = ['file', 'sha256', 'box_count'];
const FORBIDDEN_KEYS = new Set([
  'review', 'reviewed_by', 'source_issue', 'approved_payload_hash', 'published_version',
  'openid', 'token', 'secret', 'password', 'phone', 'email',
]);
const SECRET_TEXT_RE = /(ghp_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|sk-[A-Za-z0-9]{20,}|-----BEGIN [A-Z ]*PRIVATE KEY-----)/;

export class SnapshotError extends Error {}

function fail(message) {
  throw new SnapshotError(message);
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function isNonEmptyString(value) {
  return typeof value === 'string' && value.length > 0;
}

function isNonNegInt(value) {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0;
}

function isFiniteNumber(value) {
  return typeof value === 'number' && Number.isFinite(value);
}

function sha256(content) {
  return crypto.createHash('sha256').update(content).digest('hex');
}

function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (isPlainObject(value)) {
    const out = {};
    for (const key of Object.keys(value).sort()) {
      if (value[key] !== undefined) out[key] = canonical(value[key]);
    }
    return out;
  }
  return value;
}

export function stableStringify(value) {
  return JSON.stringify(canonical(value));
}

function pick(obj, keys, where) {
  if (!isPlainObject(obj)) fail(`${where} 不是对象`);
  const out = {};
  for (const key of keys) {
    if (Object.prototype.hasOwnProperty.call(obj, key) && obj[key] !== undefined) {
      out[key] = obj[key];
    }
  }
  return out;
}

function readJsonFile(dir, rel, where) {
  if (!isNonEmptyString(rel) || rel.includes('\\') || rel.startsWith('/')) {
    fail(`${where} 路径不合法: ${String(rel)}`);
  }
  const parts = rel.split('/');
  if (parts.some((p) => !p || p === '.' || p === '..')) fail(`${where} 路径不合法: ${rel}`);
  const full = path.resolve(dir, ...parts);
  const root = path.resolve(dir);
  if (full !== root && !full.startsWith(root + path.sep)) fail(`${where} 路径越界: ${rel}`);
  let stat;
  try {
    stat = fs.lstatSync(full);
  } catch (err) {
    fail(`${where} 文件不存在: ${rel}`);
  }
  if (!stat.isFile()) fail(`${where} 必须是普通文件: ${rel}`);
  const buf = fs.readFileSync(full);
  let value;
  try {
    value = JSON.parse(buf.toString('utf8'));
  } catch (err) {
    fail(`${where} 不是合法 JSON: ${rel}`);
  }
  return { buf, value };
}

function assertNoForbiddenKeys(value, where) {
  if (Array.isArray(value)) {
    value.forEach((item, i) => assertNoForbiddenKeys(item, `${where}[${i}]`));
    return;
  }
  if (!isPlainObject(value)) return;
  for (const [key, child] of Object.entries(value)) {
    if (FORBIDDEN_KEYS.has(key)) fail(`${where} 含不允许公开的字段: ${key}`);
    assertNoForbiddenKeys(child, `${where}.${key}`);
  }
}

function assertNoSecrets(value, where) {
  if (typeof value === 'string') {
    if (SECRET_TEXT_RE.test(value)) fail(`${where} 疑似包含密钥`);
    return;
  }
  if (Array.isArray(value)) {
    value.forEach((item, i) => assertNoSecrets(item, `${where}[${i}]`));
    return;
  }
  if (isPlainObject(value)) {
    for (const [key, child] of Object.entries(value)) assertNoSecrets(child, `${where}.${key}`);
  }
}

function safeStoreId(id) {
  return typeof id === 'string' && SAFE_STORE_ID_RE.test(id);
}

function projectSource(source, where) {
  assertNoForbiddenKeys(source, where);
  return pick(source, SOURCE_KEYS, where);
}

function projectObservation(obs, where) {
  assertNoForbiddenKeys(obs, where);
  return pick(obs, OBSERVATION_KEYS, where);
}

function projectBox(box, where) {
  assertNoForbiddenKeys(box, where);
  const out = pick(box, BOX_KEYS, where);
  if (Array.isArray(out.sources)) out.sources = out.sources.map((s, i) => projectSource(s, `${where}.sources[${i}]`));
  return out;
}

function visibleStore(store, cityId, where) {
  if (!isPlainObject(store)) fail(`${where} 不是对象`);
  if (!safeStoreId(store.id)) fail(`${where} 门店 id 不合法: ${String(store.id)}`);
  if (!VISIBLE_VERIFICATIONS.has(store.verification) || store.status === 'closed') return false;
  if (store.city !== cityId) fail(`${where} 城市不匹配: ${String(store.city)}`);
  return true;
}

function projectStoreSummary(store, where) {
  assertNoForbiddenKeys(store, where);
  const out = pick(store, STORE_SUMMARY_KEYS, where);
  if (!isNonEmptyString(out.name) || !isFiniteNumber(out.latitude) || !isFiniteNumber(out.longitude)) {
    fail(`${where} 缺少必要公开字段`);
  }
  return out;
}

function projectStoreDetail(detail, id, cityId, where) {
  assertNoForbiddenKeys(detail, where);
  if (!isPlainObject(detail) || detail.id !== id) fail(`${where} 门店详情 id 不匹配`);
  if (detail.city !== cityId) fail(`${where} 门店详情城市不匹配`);
  if (!VISIBLE_VERIFICATIONS.has(detail.verification) || detail.status === 'closed') {
    fail(`${where} 门店详情不是可见状态`);
  }
  const out = pick(detail, STORE_DETAIL_KEYS, where);
  if (!isNonEmptyString(out.name) || !isFiniteNumber(out.latitude) || !isFiniteNumber(out.longitude)) {
    fail(`${where} 缺少必要公开字段`);
  }
  if (!Array.isArray(out.sources)) fail(`${where} sources 必须是数组`);
  if (!Array.isArray(out.observations)) fail(`${where} observations 必须是数组`);
  if (!Array.isArray(out.boxes)) fail(`${where} boxes 必须是数组`);
  out.sources = out.sources.map((s, i) => projectSource(s, `${where}.sources[${i}]`));
  out.observations = out.observations.map((o, i) => projectObservation(o, `${where}.observations[${i}]`));
  out.boxes = out.boxes.map((b, i) => projectBox(b, `${where}.boxes[${i}]`));
  return out;
}

function validateManifest(manifest, index) {
  if (!isPlainObject(manifest)) fail('manifest 不是对象');
  if (!isNonEmptyString(manifest.version)) fail('manifest.version 缺失');
  if (!isNonEmptyString(manifest.generated_at)) fail('manifest.generated_at 缺失');
  if (manifest.version !== index.version) fail('index.version 与 manifest.version 不一致');
  if (!isPlainObject(manifest.cities)) fail('manifest.cities 缺失');
  for (const [cityId, info] of Object.entries(manifest.cities)) {
    if (!SAFE_CITY_ID_RE.test(cityId)) fail(`manifest.cities 城市 id 不合法: ${cityId}`);
    if (!isPlainObject(info)) fail(`manifest.cities.${cityId} 不是对象`);
    if (info.version !== manifest.version) fail(`manifest.cities.${cityId}.version 不一致`);
    if (!SAFE_CITY_FILE_RE.test(info.file || '')) fail(`manifest.cities.${cityId}.file 不合法`);
    if (!SHA256_RE.test(info.sha256 || '')) fail(`manifest.cities.${cityId}.sha256 不合法`);
    if (!isNonNegInt(info.size) || !isNonNegInt(info.store_count)) fail(`manifest.cities.${cityId} 计数不合法`);
    if (!isNonEmptyString(info.updated_at)) fail(`manifest.cities.${cityId}.updated_at 缺失`);
  }
  if (!isPlainObject(manifest.catalog)) fail('manifest.catalog 缺失');
  if (!SAFE_CATALOG_FILE_RE.test(manifest.catalog.file || '')) fail('manifest.catalog.file 不合法');
  if (!SHA256_RE.test(manifest.catalog.sha256 || '')) fail('manifest.catalog.sha256 不合法');
  if (!isNonNegInt(manifest.catalog.box_count)) fail('manifest.catalog.box_count 不合法');
}

function validateIndex(index) {
  if (!isPlainObject(index)) fail('index.json 不是对象');
  if (!isNonEmptyString(index.version)) fail('index.version 缺失');
  if (!Array.isArray(index.cities) || index.cities.length === 0) fail('index.cities 必须是非空数组');
  const seen = new Set();
  for (const [i, city] of index.cities.entries()) {
    const where = `index.cities[${i}]`;
    if (!isPlainObject(city)) fail(`${where} 不是对象`);
    if (!SAFE_CITY_ID_RE.test(city.id || '')) fail(`${where}.id 不合法`);
    if (seen.has(city.id)) fail(`${where}.id 重复: ${city.id}`);
    seen.add(city.id);
    if (!isNonEmptyString(city.name)) fail(`${where}.name 缺失`);
    if (!isNonEmptyString(city.prefix)) fail(`${where}.prefix 缺失`);
    if (!Array.isArray(city.bounds) || city.bounds.length !== 4 || !city.bounds.every(isFiniteNumber)) {
      fail(`${where}.bounds 不合法`);
    }
    if (!isNonNegInt(city.target)) fail(`${where}.target 不合法`);
    if (!isNonNegInt(city.count)) fail(`${where}.count 不合法`);
  }
}

function emptyCityPackage(city, version, generatedAt) {
  return {
    city: city.id,
    city_name: city.name,
    version,
    generated_at: generatedAt,
    updated_at: generatedAt,
    store_count: 0,
    observation_count: 0,
    stores: [],
    observations: [],
  };
}

const URL_KEYS = new Set(['url', 'source_url']);

function assertNoPrivacy(value, where, key = '') {
  if (typeof value === 'string') {
    // 仅跳过确定是公开来源链接/摘要的字段；其余字符串（含编码后还原的
    // packages/门店详情）全部检查，防止隐私内容经压缩负载绕过。
    if (URL_KEYS.has(key) || key === 'sha256') return;
    const found = privacyFindings(value);
    if (found.length > 0) {
      fail(`${where} 疑似包含隐私内容（${found.map((f) => f.type).join('、')}）`);
    }
    return;
  }
  if (Array.isArray(value)) {
    value.forEach((item, i) => assertNoPrivacy(item, `${where}[${i}]`, key));
    return;
  }
  if (isPlainObject(value)) {
    for (const [childKey, child] of Object.entries(value)) {
      assertNoPrivacy(child, `${where}.${childKey}`, childKey);
    }
  }
}

function listInputFiles(dir) {
  const out = [];
  const walk = (rel) => {
    const full = rel ? path.join(dir, rel) : dir;
    for (const entry of fs.readdirSync(full, { withFileTypes: true })) {
      if (entry.name.startsWith('.')) continue;
      const childRel = rel ? `${rel}/${entry.name}` : entry.name;
      if (entry.isDirectory()) walk(childRel);
      else if (entry.isFile()) out.push(childRel);
    }
  };
  walk('');
  return out.sort();
}

/**
 * 从显式 web 构建目录（dist-web 同构）生成快照对象；不写文件。
 */
export function buildSnapshotFromWebDir(webDir) {
  const dir = path.resolve(webDir);
  const allowedInputFiles = new Set(['index.json', 'manifest.json']);
  const indexResult = readJsonFile(dir, 'index.json', 'index.json');
  const manifestResult = readJsonFile(dir, 'manifest.json', 'manifest.json');
  const index = indexResult.value;
  const inputManifest = manifestResult.value;
  validateIndex(index);
  validateManifest(inputManifest, index);

  allowedInputFiles.add(inputManifest.catalog.file);
  const catalogResult = readJsonFile(dir, inputManifest.catalog.file, 'catalog');
  if (sha256(catalogResult.buf) !== inputManifest.catalog.sha256) fail('catalog sha256 与 manifest 不一致');
  if (!isPlainObject(catalogResult.value) || !Array.isArray(catalogResult.value.boxes)) {
    fail('catalog 结构不合法');
  }
  if (catalogResult.value.version !== inputManifest.version) fail('catalog.version 与 manifest.version 不一致');
  if (catalogResult.value.boxes.length !== inputManifest.catalog.box_count) {
    fail('catalog.box_count 与 manifest 不一致');
  }
  assertNoForbiddenKeys(catalogResult.value, 'catalog');
  assertNoSecrets(catalogResult.value, 'catalog');
  const catalog = {
    version: catalogResult.value.version,
    generated_at: catalogResult.value.generated_at,
    boxes: catalogResult.value.boxes
      .map((box, i) => projectBox(box, `catalog.boxes[${i}]`))
      .sort((a, b) => String(a.id).localeCompare(String(b.id))),
  };

  const packages = {};
  const stores = {};
  const outputCities = [];
  let totalObservations = 0;

  for (const city of index.cities) {
    const cityId = city.id;
    const where = `城市 ${cityId}`;
    const manifestCity = inputManifest.cities[cityId];
    let pkg;
    if (manifestCity) {
      allowedInputFiles.add(manifestCity.file);
      const cityResult = readJsonFile(dir, manifestCity.file, `${where} 城市包`);
      if (sha256(cityResult.buf) !== manifestCity.sha256) fail(`${where} 城市包 sha256 与 manifest 不一致`);
      pkg = cityResult.value;
      if (!isPlainObject(pkg)) fail(`${where} 城市包不是对象`);
      if (pkg.city !== cityId) fail(`${where} 城市包 city 不匹配`);
      if (pkg.version !== inputManifest.version) fail(`${where} 城市包 version 与 manifest 不一致`);
      if (pkg.city_name !== city.name) fail(`${where} 城市包 city_name 与 index 不一致`);
      if (!Array.isArray(pkg.stores) || !Array.isArray(pkg.observations)) fail(`${where} 城市包数组缺失`);
    } else {
      pkg = emptyCityPackage(city, inputManifest.version, inputManifest.generated_at);
    }

    assertNoForbiddenKeys(pkg, where);
    const summaries = [];
    const visibleIds = new Set();
    for (const [i, rawStore] of (pkg.stores || []).entries()) {
      const sw = `${where}.stores[${i}]`;
      if (!visibleStore(rawStore, cityId, sw)) continue;
      if (visibleIds.has(rawStore.id)) fail(`${where} 门店 id 重复: ${rawStore.id}`);
      visibleIds.add(rawStore.id);
      summaries.push(projectStoreSummary(rawStore, sw));
    }
    summaries.sort((a, b) => String(a.id).localeCompare(String(b.id)));

    const observations = [];
    if (visibleIds.size === 0 && (pkg.observations || []).length > 0) {
      fail(`${where} 空城包含目击记录`);
    }
    for (const [i, rawObs] of (pkg.observations || []).entries()) {
      const ow = `${where}.observations[${i}]`;
      if (!isPlainObject(rawObs) || !isNonEmptyString(rawObs.id)) fail(`${ow} 结构不合法`);
      if (!visibleIds.has(rawObs.store_id)) fail(`${ow} 引用了不可见门店: ${String(rawObs.store_id)}`);
      observations.push(projectObservation(rawObs, ow));
    }
    observations.sort((a, b) => String(a.id).localeCompare(String(b.id)));

    for (const summary of summaries) {
      const rel = `stores/${summary.id}.json`;
      allowedInputFiles.add(rel);
      const detailResult = readJsonFile(dir, rel, `${where} 门店详情 ${summary.id}`);
      const detail = projectStoreDetail(detailResult.value, summary.id, cityId, `${where} 门店详情 ${summary.id}`);
      if (!VISIBLE_VERIFICATIONS.has(detail.verification) || detail.status === 'closed') {
        fail(`${where} 门店详情不是可见状态: ${summary.id}`);
      }
      stores[summary.id] = detail;
    }

    const projectPkg = {
      city: cityId,
      city_name: city.name,
      version: inputManifest.version,
      generated_at: inputManifest.generated_at,
      updated_at: isNonEmptyString(pkg.updated_at) ? pkg.updated_at : inputManifest.generated_at,
      store_count: summaries.length,
      observation_count: observations.length,
      stores: summaries,
      observations,
    };
    // 仅保留白名单字段，防止未来输入夹带未声明字段。
    packages[cityId] = pick(projectPkg, PACKAGE_KEYS, `${where} 城市包`);
    totalObservations += observations.length;
    outputCities.push({
      id: city.id,
      name: city.name,
      prefix: city.prefix,
      bounds: [...city.bounds],
      target: city.target,
      count: summaries.length,
    });
  }

  const totalStores = Object.keys(stores).length;
  if (totalStores !== outputCities.reduce((sum, c) => sum + c.count, 0)) {
    fail('门店详情数量与城市包数量不一致');
  }
  if (Object.keys(stores).length > 0) {
    // 确保不存在未出现在城市包中的详情文件不会被纳入（只从城市包可见店读取）。
  }

  const unexpected = listInputFiles(dir).filter((rel) => !allowedInputFiles.has(rel));
  if (unexpected.length > 0) fail(`web 数据源含未声明的公开文件: ${unexpected.join(', ')}`);

  // 保留 web 构建原 manifest 协议（只列有公开城市包的城市，sha/size 指向 web 城市文件）；
  // 全目录（含空城）由顶层 cities 与 packages 表达。
  const manifest = pick(inputManifest, ['version', 'generated_at', 'counts', 'cities', 'catalog'], 'manifest');
  if (manifest.counts.visible_stores !== totalStores || manifest.counts.stores !== totalStores) {
    fail('manifest.counts 与可见门店数量不一致');
  }
  if (manifest.counts.boxes !== catalog.boxes.length) fail('manifest.counts.boxes 与目录不一致');
  if (manifest.counts.observations !== totalObservations) fail('manifest.counts.observations 与目击数量不一致');
  assertNoForbiddenKeys(manifest, 'manifest');
  assertNoSecrets({ manifest, catalog, packages, stores }, 'snapshot');
  assertNoPrivacy({ catalog, packages, stores }, 'snapshot');

  const snapshot = {
    schema: SCHEMA,
    version: manifest.version,
    generated_at: manifest.generated_at,
    cities: outputCities,
    manifest,
    catalog,
    packages,
    stores,
  };
  return snapshot;
}

export function renderSnapshot(snapshot) {
  // 头部字段保持原契约；体积敏感的 packages/门店详情经确定性压缩编码，
  // 解码后与旧快照逐字段一致（见 miniprogram/utils/snapshot-codec.js）。
  // 隐私/禁用字段校验针对解码后的全量对象执行（Base64 原文可能随机命中
  // 隐私正则，不能按编码后文本判定）。
  const encoded = snapshotCodec.encodeSnapshot(snapshot);
  const content = `module.exports = ${stableStringify(encoded)};\n`;
  let decoded;
  try {
    decoded = snapshotCodec.decodeSnapshot(JSON.parse(content.slice('module.exports = '.length, -2)));
  } catch (err) {
    fail(`快照编码往返解码失败: ${err.message}`);
  }
  if (stableStringify(decoded) !== stableStringify(snapshot)) {
    fail('快照编码往返数据不一致');
  }
  assertNoForbiddenKeys(decoded, 'snapshot');
  assertNoSecrets(decoded, 'snapshot');
  assertNoPrivacy(decoded, 'snapshot');
  return content;
}

function gitOut(root, args) {
  return execFileSync('git', args, { cwd: root, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] });
}

function isShallowRepo(root) {
  try {
    return gitOut(root, ['rev-parse', '--is-shallow-repository']).trim() === 'true';
  } catch (err) {
    return false;
  }
}

function hasDirtyData(root) {
  try {
    return gitOut(root, ['status', '--porcelain', '--', 'data']).trim().length > 0;
  } catch (err) {
    return true;
  }
}

function normalizeUtcTime(value, label) {
  const ms = Date.parse(value);
  if (Number.isNaN(ms)) fail(`${label} 时间不合法: ${String(value)}`);
  return new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z');
}

function currentUtcSecond() {
  const ms = Math.floor(Date.now() / 1000) * 1000;
  return new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z');
}

function laterThan(time, previousIso) {
  const baseMs = previousIso ? Date.parse(previousIso) : NaN;
  let ms = Date.parse(time);
  if (!Number.isNaN(baseMs) && ms <= baseMs) ms = baseMs + 1000;
  return new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z');
}

/**
 * 从 Git 推导“数据提交时间”。浅克隆（--depth=1 等）中 `git log -- data`
 * 可能落到与数据无关的浅层提交，拿不到真实数据提交时间，因此显式拒绝并
 * 由调用方回退到快照内 generated_at（校验）或当前时间（写入）。
 */
function deriveNow(root, diagnostics = []) {
  if (isShallowRepo(root)) {
    diagnostics.push('Git 历史为浅克隆，忽略 git log -- data（可能误取非数据提交时间），改用快照 generated_at 或当前 UTC 时间');
    return null;
  }
  if (hasDirtyData(root)) {
    diagnostics.push('data/ 工作树含未提交改动，不采用 Git 数据提交时间，改用当前 UTC 时间');
    return null;
  }
  for (const args of [
    ['log', '-1', '--format=%cI', '--', 'data'],
    ['log', '-1', '--format=%cI', 'HEAD'],
  ]) {
    try {
      const out = gitOut(root, args).trim();
      if (out) return out;
    } catch (err) {
      // 尝试下一个来源
    }
  }
  diagnostics.push('无法从 Git 推导数据提交时间，改用当前 UTC 时间');
  return null;
}

/**
 * 只按文本解析快照（绝不 require/eval 快照代码），用于读取 generated_at
 * 作为重建校验时间；内容是否真实一致仍由全量重建后逐字节比较决定。
 */
function parseSnapshotText(text, where = 'snapshot') {
  const prefix = 'module.exports = ';
  if (typeof text !== 'string' || !text.startsWith(prefix) || !text.endsWith(';\n')) {
    fail(`${where} 格式不合法（应为单份 CommonJS：module.exports = {...};）`);
  }
  const body = text.slice(prefix.length, -2);
  let value;
  try {
    value = JSON.parse(body);
  } catch (err) {
    fail(`${where} 不是合法 JSON（不会执行快照代码）`);
  }
  if (!isPlainObject(value)) fail(`${where} 顶层必须是对象`);
  let decoded;
  try {
    decoded = snapshotCodec.decodeSnapshot(value);
  } catch (err) {
    fail(`${where} 压缩负载不可解析: ${err.message}`);
  }
  if (!isNonEmptyString(decoded.generated_at) || Number.isNaN(Date.parse(decoded.generated_at))) {
    fail(`${where} generated_at 缺失或不是合法时间`);
  }
  // 隐私与禁用字段按解码后的全量对象校验（不检查 Base64 原文）。
  assertNoForbiddenKeys(decoded, 'snapshot');
  assertNoSecrets(decoded, 'snapshot');
  assertNoPrivacy(decoded, 'snapshot');
  return decoded;
}

function buildAtTime(root, effectiveNow) {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'arkmap-mini-national-'));
  try {
    for (const rel of ['data', 'schemas']) {
      const src = path.join(root, rel);
      if (!fs.existsSync(src)) fail(`缺少构建输入目录: ${rel}`);
      fs.symlinkSync(src, path.join(tempRoot, rel), 'dir');
    }
    const env = { ...process.env, ARKMAP_ROOT: tempRoot, ARKMAP_NOW: effectiveNow };
    execFileSync('go', ['run', './cmd/arkmap', 'build', '--web'], {
      cwd: root,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
      encoding: 'utf8',
    });
    const snapshot = buildSnapshotFromWebDir(path.join(tempRoot, 'dist-web'));
    return { snapshot, content: renderSnapshot(snapshot), now: snapshot.generated_at };
  } catch (err) {
    if (err instanceof SnapshotError) throw err;
    const detail = err && err.stderr ? String(err.stderr).trim() : (err && err.message) || String(err);
    fail(`Go web 构建失败: ${detail}`);
  } finally {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
}

function firstDifference(a, b) {
  const limit = Math.min(a.length, b.length);
  let i = 0;
  while (i < limit && a.charCodeAt(i) === b.charCodeAt(i)) i += 1;
  const snippet = (text) => JSON.stringify(text.slice(i, i + 120));
  return { offset: i, existing: snippet(a), rebuilt: snippet(b) };
}

export function generate({ root = ROOT, source = null, now = null } = {}) {
  if (source) {
    const webDir = path.resolve(root, source);
    if (!fs.existsSync(webDir)) fail(`数据源目录不存在: ${source}`);
    const snapshot = buildSnapshotFromWebDir(webDir);
    return { snapshot, content: renderSnapshot(snapshot), now: snapshot.generated_at };
  }
  const diagnostics = [];
  const effectiveNow = now || deriveNow(root, diagnostics) || currentUtcSecond();
  const built = buildAtTime(root, effectiveNow);
  return { ...built, now: effectiveNow, diagnostics };
}

/**
 * 默认 sync：
 * 1. 若 out 已有合法快照，先按快照 generated_at 全量重建；字节一致即幂等返回（同源重跑稳定）。
 * 2. 否则选择新时间：显式 --now > 干净非浅克隆仓库的数据提交时间（且晚于旧快照）
 *    > 当前 UTC 时间（严格晚于旧快照 generated_at）。
 */
function readCommittedSnapshot(root, diagnostics) {
  const defaultPath = path.join(root, OUTPUT_REL);
  if (!fs.existsSync(defaultPath)) return null;
  const text = fs.readFileSync(defaultPath, 'utf8');
  try {
    const parsed = parseSnapshotText(text, `已提交快照 ${OUTPUT_REL}`);
    return { parsed, text };
  } catch (err) {
    diagnostics.push(`已提交快照不可复用：${err.message}`);
    return null;
  }
}

function buildForSync({ root, outPath, now }) {
  const diagnostics = [];
  if (now) {
    const built = buildAtTime(root, now);
    return {
      snapshot: built.snapshot,
      content: built.content,
      now: built.snapshot.generated_at,
      timeSource: 'explicit --now',
      unchanged: false,
      diagnostics,
    };
  }
  let previous = null;
  let previousText = null;
  if (fs.existsSync(outPath)) {
    previousText = fs.readFileSync(outPath, 'utf8');
    try {
      previous = parseSnapshotText(previousText, `已有快照 ${path.relative(root, outPath)}`);
    } catch (err) {
      diagnostics.push(`已有快照不可复用：${err.message}`);
    }
  }
  if (previous) {
    try {
      const built = buildAtTime(root, previous.generated_at);
      if (built.content === previousText) {
        return {
          snapshot: built.snapshot,
          content: built.content,
          now: built.snapshot.generated_at,
          timeSource: 'snapshot.generated_at（同源重建一致，幂等）',
          unchanged: true,
          diagnostics,
        };
      }
      diagnostics.push(
        `按已有快照 generated_at=${previous.generated_at} 重建与当前公开数据不一致（已有 version=${previous.version || '-'}，重建 version=${built.snapshot.version}），写入新时间`
      );
    } catch (err) {
      diagnostics.push(`按已有快照 generated_at=${previous.generated_at} 重建失败（${err.message}），写入新时间`);
    }
  }
  let chosen = null;
  let timeSource = '';
  // 优先确认默认已提交快照按自身 generated_at 与当前真实源全量重建后逐字节一致；
  // 一致时无论 --out 指向默认路径还是任意新路径，都复用该时间，避免仅因
  // Git 数据提交时间晚于快照时间或缺少历史（浅克隆/工作树脏）写出不同时间戳。
  // 不一致（源已变更或文件被篡改/错误来源）时仍回退到下列时间选择逻辑。
  if (outPath !== OUTPUT) {
    const committed = readCommittedSnapshot(root, diagnostics);
    if (committed) {
      try {
        const built = buildAtTime(root, committed.parsed.generated_at);
        if (built.content === committed.text) {
          return {
            snapshot: built.snapshot,
            content: built.content,
            now: built.snapshot.generated_at,
            timeSource: '已提交快照 generated_at（同源重建一致）',
            unchanged: false,
            diagnostics,
          };
        }
        diagnostics.push(`按已提交快照 generated_at=${committed.parsed.generated_at} 重建与当前公开数据不一致，写入新时间`);
      } catch (err) {
        diagnostics.push(`按已提交快照 generated_at=${committed.parsed.generated_at} 重建失败（${err.message}），写入新时间`);
      }
    }
  }
  const gitTime = deriveNow(root, diagnostics);
  if (gitTime) {
    const normalized = normalizeUtcTime(gitTime, 'Git 数据提交时间');
    if (!previous || Date.parse(normalized) > Date.parse(previous.generated_at)) {
      chosen = normalized;
      timeSource = 'git data commit';
    }
  }
  if (!chosen) {
    chosen = laterThan(currentUtcSecond(), previous ? previous.generated_at : null);
    timeSource = 'current UTC time';
  }
  const built = buildAtTime(root, chosen);
  return {
    snapshot: built.snapshot,
    content: built.content,
    now: built.snapshot.generated_at,
    timeSource,
    unchanged: false,
    diagnostics,
  };
}

function parseArgs(argv) {
  const opts = { check: false, source: null, now: null, out: null };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--check') opts.check = true;
    else if (arg === '--source' || arg === '--now' || arg === '--out') {
      const value = argv[i + 1];
      i += 1;
      if (!value || value.startsWith('--')) fail(`${arg} 需要参数`);
      opts[arg.slice(2)] = value;
    } else if (arg === '--help' || arg === '-h') {
      opts.help = true;
    } else {
      fail(`未知参数: ${arg}`);
    }
  }
  return opts;
}

function reportCheckFailure(rel, message, detailLines = []) {
  console.error(`snapshot stale: ${rel} (${message})`);
  for (const line of detailLines) console.error(`diagnostic: ${line}`);
  process.exitCode = 1;
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    console.log('usage: node scripts/build-mini-national.mjs [--check] [--source dist-web] [--now RFC3339] [--out path]');
    console.log('  --check 用快照内 generated_at 作为重建时间全量重建并逐字节比对（不执行快照代码、不写文件）');
    console.log('  sync 默认同源重跑幂等；数据变化时写入新 UTC 时间；--now 显式指定时间');
    return;
  }
  if (opts.now) {
    const d = new Date(opts.now);
    if (Number.isNaN(d.getTime())) fail(`--now 时间不合法: ${opts.now}`);
  }
  const outPath = opts.out ? path.resolve(ROOT, opts.out) : OUTPUT;
  const rel = path.relative(ROOT, outPath) || outPath;

  if (opts.check) {
    if (!fs.existsSync(outPath)) {
      console.error(`snapshot missing: ${rel}`);
      process.exitCode = 1;
      return;
    }
    const existing = fs.readFileSync(outPath, 'utf8');
    if (opts.source) {
      // 校验目标快照可解析（含解码后隐私/禁用字段）后再与显式源重建结果比对。
      try {
        parseSnapshotText(existing, `快照 ${rel}`);
      } catch (err) {
        reportCheckFailure(rel, `快照不可解析/被篡改：${err.message}`, ['未执行快照代码；校验失败即拒绝']);
        return;
      }
      const { snapshot, content } = generate({ root: ROOT, source: opts.source });
      if (existing !== content) {
        const diff = firstDifference(existing, content);
        reportCheckFailure(rel, '与显式数据源全量重建不一致', [
          `existing bytes=${Buffer.byteLength(existing)} rebuilt version=${snapshot.version} generated_at=${snapshot.generated_at}`,
          `first_diff_offset=${diff.offset} existing_snippet=${diff.existing} rebuilt_snippet=${diff.rebuilt}`,
        ]);
        return;
      }
      console.log(`snapshot OK: version=${snapshot.version} generated_at=${snapshot.generated_at} time_source=explicit --source cities=${snapshot.cities.length} stores=${Object.keys(snapshot.stores).length} boxes=${snapshot.catalog.boxes.length} bytes=${Buffer.byteLength(content)}`);
      return;
    }
    let previous;
    try {
      previous = parseSnapshotText(existing, `快照 ${rel}`);
    } catch (err) {
      reportCheckFailure(rel, `快照不可解析/被篡改：${err.message}`, ['未执行快照代码；校验失败即拒绝']);
      return;
    }
    let built;
    try {
      built = buildAtTime(ROOT, previous.generated_at);
    } catch (err) {
      reportCheckFailure(rel, `按快照 generated_at=${previous.generated_at} 重建失败：${err.message}`, [
        `existing version=${previous.version || '-'} generated_at=${previous.generated_at}`,
      ]);
      return;
    }
    if (existing !== built.content) {
      const diff = firstDifference(existing, built.content);
      reportCheckFailure(rel, '与按快照 generated_at 全量重建的字节不一致', [
        `existing version=${previous.version || '-'} generated_at=${previous.generated_at}`,
        `rebuilt version=${built.snapshot.version} generated_at=${built.snapshot.generated_at} time_source=snapshot.generated_at`,
        `first_diff_offset=${diff.offset} existing_snippet=${diff.existing} rebuilt_snippet=${diff.rebuilt}`,
      ]);
      return;
    }
    console.log(`snapshot OK: version=${built.snapshot.version} generated_at=${built.snapshot.generated_at} time_source=snapshot.generated_at cities=${built.snapshot.cities.length} stores=${Object.keys(built.snapshot.stores).length} boxes=${built.snapshot.catalog.boxes.length} bytes=${Buffer.byteLength(built.content)}`);
    return;
  }

  let result;
  if (opts.source) {
    const { snapshot, content } = generate({ root: ROOT, source: opts.source, now: opts.now });
    result = {
      snapshot,
      content,
      timeSource: 'explicit --source',
      unchanged: false,
      diagnostics: [],
    };
  } else {
    result = buildForSync({ root: ROOT, outPath, now: opts.now });
  }
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  if (!result.unchanged) fs.writeFileSync(outPath, result.content);
  for (const line of result.diagnostics || []) console.error(`diagnostic: ${line}`);
  console.log(`snapshot written: ${rel} version=${result.snapshot.version} generated_at=${result.snapshot.generated_at} time_source=${result.timeSource} unchanged=${result.unchanged} cities=${result.snapshot.cities.length} stores=${Object.keys(result.snapshot.stores).length} boxes=${result.snapshot.catalog.boxes.length} bytes=${Buffer.byteLength(result.content)}`);
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  try {
    main();
  } catch (err) {
    console.error(err && err.message ? err.message : String(err));
    process.exitCode = 1;
  }
}
