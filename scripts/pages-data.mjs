#!/usr/bin/env node
/**
 * GitHub Pages 公开静态数据打包器（白名单）。
 *
 * 只把正式地图的公开数据（manifest、盒号目录、城市包、可见门店详情）
 * 发布到站点下的 map-data/，与协作台页面及其 data/ 目录隔离；
 * 源目录中的其它文件（待核实门店、私密/临时文件等）不会被复制。
 * 不修改小程序前端；dataBaseUrl 需另行指向 <站点根>/map-data。
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { CITY_NAMES, VISIBLE_VERIFICATIONS } from './lib/constants.mjs';
import { privacyFindings } from './lib/io.mjs';
import {
  rewriteObservationPublic,
  rewriteBoxPublic,
  rewriteStorePublic,
  rewriteSource,
} from './lib/public-projection.mjs';

export const DATA_DIR = 'map-data';

// 站点白名单：根 index.html 为静态查店页；旧协作台完整另存为 hub.html（只读，仍由 app.js 读取 data/）。
export const HUB_FILES = [
  'index.html',
  'hub.html',
  'app.js',
  'config.js',
  'style.css',
  'privacy.html',
  'terms.html',
  'data/overview.json',
  'data/pending.json',
  // 查店页静态资源（纯原生 JS，无外部依赖）。
  'guide.css',
  'guide-map.css',
  'guide-data.js',
  'guide-map.js',
  'guide.js',
];

const MANIFEST_KEYS = ['version', 'generated_at', 'counts', 'cities', 'catalog'];
const COUNTS_KEYS = ['stores', 'visible_stores', 'observations', 'boxes', 'cities'];
const MANIFEST_CITY_KEYS = ['name', 'file', 'sha256', 'size', 'store_count', 'updated_at', 'version'];
const MANIFEST_CATALOG_KEYS = ['file', 'sha256', 'box_count'];
const CITY_KEYS = ['city', 'city_name', 'version', 'generated_at', 'updated_at', 'store_count', 'observation_count', 'stores', 'observations'];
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
const CATALOG_KEYS = ['version', 'generated_at', 'boxes'];
const SOURCE_KEYS = ['type', 'title', 'url', 'author', 'published_at', 'accessed_at', 'note'];
const FORBIDDEN_KEYS = new Set([
  'review', 'reviewed_by', 'source_issue', 'approved_payload_hash', 'published_version',
  'openid', 'token', 'secret', 'password', 'phone', 'email',
]);

const SAFE_ID_RE = /^[a-z0-9][a-z0-9-]{2,80}$/;
const SAFE_CITY_RE = /^[a-z0-9-]{2,32}$/;
const SAFE_CATALOG_FILE_RE = /^catalog\/[a-z0-9_-]+\.json$/;
const SHA256_RE = /^[a-f0-9]{64}$/;
const SECRET_TEXT_RE = /(ghp_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|sk-[A-Za-z0-9]{20,}|-----BEGIN [A-Z ]*PRIVATE KEY-----)/;

export function dataBaseUrlFor(siteBaseUrl) {
  const base = String(siteBaseUrl || '').trim().replace(/\/+$/, '');
  if (!base) throw new Error('站点根地址不能为空');
  return `${base}/${DATA_DIR}`;
}

function fail(message) {
  throw new Error(message);
}

function sha256(content) {
  return crypto.createHash('sha256').update(content).digest('hex');
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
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

function readRegularFile(baseDir, relPath, where) {
  if (typeof relPath !== 'string' || !relPath || relPath.includes('\\') || relPath.startsWith('/')) {
    fail(`${where} 路径不合法: ${relPath}`);
  }
  const parts = relPath.split('/');
  if (parts.some((p) => !p || p === '.' || p === '..')) {
    fail(`${where} 路径不合法: ${relPath}`);
  }
  const full = path.resolve(baseDir, ...parts);
  const root = path.resolve(baseDir);
  if (full !== root && !full.startsWith(root + path.sep)) {
    fail(`${where} 路径越界: ${relPath}`);
  }
  let stat;
  try {
    stat = fs.lstatSync(full);
  } catch (err) {
    fail(`${where} 文件不存在: ${relPath}`);
  }
  if (!stat.isFile()) fail(`${where} 必须是普通文件: ${relPath}`);
  return fs.readFileSync(full);
}

function readJsonFile(baseDir, relPath, where) {
  const buf = readRegularFile(baseDir, relPath, where);
  try {
    return { buf, value: JSON.parse(buf.toString('utf8')) };
  } catch (err) {
    fail(`${where} 不是合法 JSON: ${relPath}`);
  }
}

function assertNoSecretsInKeys(value, where) {
  if (Array.isArray(value)) {
    value.forEach((item, i) => assertNoSecretsInKeys(item, `${where}[${i}]`));
    return;
  }
  if (!isPlainObject(value)) return;
  for (const [key, child] of Object.entries(value)) {
    if (FORBIDDEN_KEYS.has(key)) fail(`${where} 含不允许公开的字段: ${key}`);
    assertNoSecretsInKeys(child, `${where}.${key}`);
  }
}

const URL_KEYS = new Set(['url', 'source_url']);

// 仅豁免 manifest 中明确合法的 sha256 摘要字段；摘要格式必须严格为 64 位小写十六进制。
// 其他任何字段（包括形似摘要的自由文本）仍执行隐私扫描。
const MANIFEST_DIGEST_PATHS = new Set([
  'manifest.catalog.sha256',
  ...Object.keys(CITY_NAMES).map((city) => `manifest.cities.${city}.sha256`),
]);

function isExplicitDigestField(at, key, value) {
  return key === 'sha256' && MANIFEST_DIGEST_PATHS.has(at) && SHA256_RE.test(value);
}

function assertNoPrivacy(value, where) {
  const walk = (node, at, key) => {
    if (typeof node === 'string') {
      if (SECRET_TEXT_RE.test(node)) fail(`${at} 疑似包含密钥`);
      if (URL_KEYS.has(key)) return;
      if (isExplicitDigestField(at, key, node)) return;
      const found = privacyFindings(node);
      if (found.length > 0) {
        fail(`${at} 疑似包含隐私内容（${found.map((f) => f.type).join('、')}）`);
      }
      return;
    }
    if (Array.isArray(node)) {
      node.forEach((item, i) => walk(item, `${at}[${i}]`, key));
      return;
    }
    if (isPlainObject(node)) {
      for (const [childKey, child] of Object.entries(node)) walk(child, `${at}.${childKey}`, childKey);
    }
  };
  walk(value, where, '');
}

function assertVisibleStore(store, where, expectedCity) {
  if (!isPlainObject(store)) fail(`${where} 不是对象`);
  if (!VISIBLE_VERIFICATIONS.has(store.verification)) {
    fail(`${where} 不是正式地图可见状态: ${store.verification}`);
  }
  if (store.status === 'closed') fail(`${where} 为已闭店，不得进入公开地图数据`);
  if (!expectedCity || store.city === expectedCity) return;
  fail(`${where} 城市不匹配: ${store.city}`);
}

function sanitizeSources(raw, where) {
  if (raw === undefined) return undefined;
  if (!Array.isArray(raw)) fail(`${where} 必须是数组`);
  return raw.map((src, i) => rewriteSource(pick(src, SOURCE_KEYS, `${where}[${i}]`)));
}

function sanitizeObservation(raw, where) {
  const obs = rewriteObservationPublic(pick(raw, OBSERVATION_KEYS, where));
  if (obs.box_ids !== undefined && !Array.isArray(obs.box_ids)) fail(`${where}.box_ids 必须是数组`);
  if (obs.product_types !== undefined && !Array.isArray(obs.product_types)) fail(`${where}.product_types 必须是数组`);
  return obs;
}

function sanitizeBox(raw, where) {
  const box = rewriteBoxPublic(pick(raw, BOX_KEYS, where));
  if (box.operators !== undefined && !Array.isArray(box.operators)) fail(`${where}.operators 必须是数组`);
  if (box.sources !== undefined) box.sources = sanitizeSources(box.sources, `${where}.sources`);
  return box;
}

/**
 * 读取并校验 dist/ 数据源，生成只含白名单公开字段的站点文件映射。
 * 全部校验通过后才返回结果；任何异常都直接抛出，不写目标目录。
 */
export function buildStagedSite({ source, hub, includeData = true }) {
  const sourceDir = path.resolve(source);
  const hubDir = path.resolve(hub);
  if (!fs.existsSync(hubDir)) fail(`协作台目录不存在: ${hub}`);

  const files = new Map();

  // 协作台只复制固定白名单文件，目录里的其它临时/敏感文件不会进入站点。
  for (const rel of HUB_FILES) {
    const buf = readRegularFile(hubDir, rel, `协作台 ${rel}`);
    if (SECRET_TEXT_RE.test(buf.toString('utf8'))) fail(`协作台 ${rel} 疑似包含密钥`);
    files.set(rel, buf);
  }
  if (!includeData) {
    return {
      manifest: null,
      files,
      summary: { version: '', cities: [], stores: 0, boxes: 0, files: files.size },
    };
  }
  if (!fs.existsSync(sourceDir)) fail(`数据源目录不存在: ${source}`);

  const rawManifest = readJsonFile(sourceDir, 'manifest.json', 'manifest').value;
  const manifest = pick(rawManifest, MANIFEST_KEYS, 'manifest');
  if (typeof manifest.version !== 'string' || !manifest.version) fail('manifest.version 缺失');
  if (typeof manifest.generated_at !== 'string' || !manifest.generated_at) fail('manifest.generated_at 缺失');
  manifest.counts = pick(rawManifest.counts, COUNTS_KEYS, 'manifest.counts');
  for (const key of COUNTS_KEYS) {
    if (!Number.isInteger(manifest.counts[key]) || manifest.counts[key] < 0) {
      fail(`manifest.counts.${key} 必须是非负整数`);
    }
  }
  if (!isPlainObject(rawManifest.cities)) fail('manifest.cities 缺失');
  if (!isPlainObject(rawManifest.catalog)) fail('manifest.catalog 缺失');
  const rawCatalogInfo = pick(rawManifest.catalog, MANIFEST_CATALOG_KEYS, 'manifest.catalog');

  const cityKeys = Object.keys(rawManifest.cities).sort();
  if (cityKeys.length === 0) fail('manifest.cities 为空');
  let totalVisibleStores = 0;
  const visibleStoreIds = new Map();

  manifest.cities = {};
  for (const city of cityKeys) {
    if (!SAFE_CITY_RE.test(city) || !Object.prototype.hasOwnProperty.call(CITY_NAMES, city)) {
      fail(`不支持的城市: ${city}`);
    }
    const info = pick(rawManifest.cities[city], MANIFEST_CITY_KEYS, `manifest.cities.${city}`);
    const expectedFile = `cities/${city}.json`;
    if (info.file !== expectedFile) fail(`manifest.cities.${city}.file 必须为 ${expectedFile}`);
    if (typeof info.sha256 !== 'string' || !SHA256_RE.test(info.sha256)) {
      fail(`manifest.cities.${city}.sha256 不合法`);
    }
    const { buf: cityBuf, value: rawCity } = readJsonFile(sourceDir, expectedFile, `城市包 ${expectedFile}`);
    if (sha256(cityBuf) !== info.sha256) fail(`城市包 ${expectedFile} 与 manifest sha256 不一致`);
    if (Number.isInteger(info.size) && info.size !== cityBuf.length) {
      fail(`城市包 ${expectedFile} 与 manifest size 不一致`);
    }
    const cityPkg = pick(rawCity, CITY_KEYS, `城市包 ${expectedFile}`);
    if (cityPkg.city !== city) fail(`城市包 ${expectedFile} city 字段不匹配`);
    if (cityPkg.version !== manifest.version) fail(`城市包 ${expectedFile} version 与 manifest 不一致`);
    if (!Array.isArray(cityPkg.stores)) fail(`城市包 ${expectedFile} stores 必须是数组`);
    if (!Array.isArray(cityPkg.observations)) fail(`城市包 ${expectedFile} observations 必须是数组`);
    if (cityPkg.store_count !== cityPkg.stores.length) {
      fail(`城市包 ${expectedFile} store_count 与门店数量不一致`);
    }
    if (cityPkg.observation_count !== undefined && cityPkg.observation_count !== cityPkg.observations.length) {
      fail(`城市包 ${expectedFile} observation_count 与目击数量不一致`);
    }
    if (info.store_count !== cityPkg.stores.length) {
      fail(`manifest.cities.${city}.store_count 与城市包门店数量不一致`);
    }

    const cityStoreIds = new Set();
    cityPkg.stores = cityPkg.stores.map((rawStore, i) => {
      const where = `城市包 ${expectedFile}.stores[${i}]`;
      assertVisibleStore(rawStore, where, city);
      const store = pick(rawStore, STORE_SUMMARY_KEYS, where);
      if (typeof store.id !== 'string' || !SAFE_ID_RE.test(store.id)) fail(`${where}.id 不合法: ${store.id}`);
      if (cityStoreIds.has(store.id)) fail(`${where}.id 重复: ${store.id}`);
      if (visibleStoreIds.has(store.id)) fail(`${where}.id 在其他城市重复: ${store.id}`);
      cityStoreIds.add(store.id);
      if (store.box_ids !== undefined && !Array.isArray(store.box_ids)) fail(`${where}.box_ids 必须是数组`);
      if (store.product_types !== undefined && !Array.isArray(store.product_types)) fail(`${where}.product_types 必须是数组`);
      return store;
    });

    cityPkg.observations = cityPkg.observations.map((rawObs, i) => {
      const where = `城市包 ${expectedFile}.observations[${i}]`;
      if (!isPlainObject(rawObs)) fail(`${where} 不是对象`);
      if (!cityStoreIds.has(rawObs.store_id)) fail(`${where}.store_id 未关联到可见门店: ${rawObs.store_id}`);
      return sanitizeObservation(rawObs, where);
    });

    const cityContent = Buffer.from(JSON.stringify(cityPkg, null, 2) + '\n');
    files.set(`${DATA_DIR}/${expectedFile}`, cityContent);
    manifest.cities[city] = {
      ...info,
      sha256: sha256(cityContent),
      size: cityContent.length,
      store_count: cityPkg.stores.length,
    };
    totalVisibleStores += cityPkg.stores.length;

    for (const store of cityPkg.stores) {
      visibleStoreIds.set(store.id, { city, summary: store });
    }
  }

  if (manifest.counts.cities !== cityKeys.length) fail('manifest.counts.cities 与城市数量不一致');
  if (manifest.counts.visible_stores !== totalVisibleStores) {
    fail('manifest.counts.visible_stores 与可见门店总数不一致');
  }

  // 盒号目录：只复制 manifest 声明的单个目录文件并重算 sha256。
  if (typeof rawCatalogInfo.file !== 'string' || !SAFE_CATALOG_FILE_RE.test(rawCatalogInfo.file)) {
    fail(`manifest.catalog.file 不合法: ${rawCatalogInfo.file}`);
  }
  const { buf: catalogBuf, value: rawCatalog } = readJsonFile(
    sourceDir,
    rawCatalogInfo.file,
    `盒号目录 ${rawCatalogInfo.file}`
  );
  if (sha256(catalogBuf) !== rawCatalogInfo.sha256) fail('盒号目录与 manifest sha256 不一致');
  const catalog = pick(rawCatalog, CATALOG_KEYS, '盒号目录');
  if (catalog.version !== manifest.version) fail('盒号目录 version 与 manifest 不一致');
  if (!Array.isArray(catalog.boxes)) fail('盒号目录 boxes 必须是数组');
  if (rawCatalogInfo.box_count !== catalog.boxes.length) fail('manifest.catalog.box_count 与盒号数量不一致');
  if (manifest.counts.boxes !== catalog.boxes.length) fail('manifest.counts.boxes 与盒号数量不一致');
  catalog.boxes = catalog.boxes.map((rawBox, i) => {
    const where = `盒号目录.boxes[${i}]`;
    const box = sanitizeBox(rawBox, where);
    if (typeof box.id !== 'string' || !SAFE_ID_RE.test(box.id)) fail(`${where}.id 不合法: ${box.id}`);
    return box;
  });
  const catalogContent = Buffer.from(JSON.stringify(catalog, null, 2) + '\n');
  files.set(`${DATA_DIR}/${rawCatalogInfo.file}`, catalogContent);
  manifest.catalog = {
    ...rawCatalogInfo,
    sha256: sha256(catalogContent),
  };

  // 门店详情：只为城市包中出现的可见门店生成，其它门店文件（如待核实记录）忽略。
  for (const [id, info] of visibleStoreIds) {
    const rel = `stores/${id}.json`;
    const { value: rawDetail } = readJsonFile(sourceDir, rel, `门店详情 ${rel}`);
    const where = `门店详情 ${rel}`;
    const detail = pick(rawDetail, STORE_DETAIL_KEYS, where);
    if (detail.id !== id) fail(`${where} id 不匹配`);
    assertVisibleStore(detail, where, info.city);
    if (detail.observations !== undefined) {
      if (!Array.isArray(detail.observations)) fail(`${where}.observations 必须是数组`);
      detail.observations = detail.observations.map((obs, i) => {
        if (!isPlainObject(obs) || obs.store_id !== id) fail(`${where}.observations[${i}] 不属于该门店`);
        return sanitizeObservation(obs, `${where}.observations[${i}]`);
      });
    }
    if (detail.boxes !== undefined) {
      if (!Array.isArray(detail.boxes)) fail(`${where}.boxes 必须是数组`);
      detail.boxes = detail.boxes.map((box, i) => sanitizeBox(box, `${where}.boxes[${i}]`));
    }
    if (detail.sources !== undefined) detail.sources = sanitizeSources(detail.sources, `${where}.sources`);
    const sanitizedDetail = rewriteStorePublic(detail);
    const content = Buffer.from(JSON.stringify(sanitizedDetail, null, 2) + '\n');
    files.set(`${DATA_DIR}/${rel}`, content);
  }

  const manifestContent = Buffer.from(JSON.stringify(manifest, null, 2) + '\n');
  files.set(`${DATA_DIR}/manifest.json`, manifestContent);

  // 对所有输出 JSON 做隐私/禁用字段扫描（协作台文件只做密钥扫描，不改内容）。
  assertNoSecretsInKeys(manifest, 'manifest');
  assertNoPrivacy(manifest, 'manifest');
  for (const [rel, buf] of files) {
    if (!rel.startsWith(`${DATA_DIR}/`) || !rel.endsWith('.json') || rel === `${DATA_DIR}/manifest.json`) continue;
    const value = JSON.parse(buf.toString('utf8'));
    assertNoSecretsInKeys(value, rel);
    assertNoPrivacy(value, rel);
  }

  return {
    manifest,
    files,
    summary: {
      version: manifest.version,
      cities: cityKeys,
      stores: totalVisibleStores,
      boxes: catalog.boxes.length,
      files: files.size,
    },
  };
}

function listRelativeFiles(dir, base = dir) {
  const out = [];
  for (const name of fs.readdirSync(dir).sort()) {
    const full = path.join(dir, name);
    const stat = fs.lstatSync(full);
    if (stat.isDirectory()) out.push(...listRelativeFiles(full, base));
    else out.push(path.relative(base, full).replaceAll(path.sep, '/'));
  }
  return out;
}

/**
 * 校验已写入的站点目录：文件白名单、manifest 校验和、门店可见性、隐私字段。
 */
export function verifyStagedSite(stagingDir, { includeData = true } = {}) {
  const root = path.resolve(stagingDir);
  if (!fs.existsSync(root)) fail(`站点目录不存在: ${stagingDir}`);
  if (!includeData) {
    const actual = listRelativeFiles(root);
    const expectedHub = new Set(HUB_FILES);
    const extra = actual.filter((rel) => !expectedHub.has(rel));
    if (extra.length > 0) fail(`站点含白名单外文件: ${extra.join(', ')}`);
    for (const rel of expectedHub) {
      if (!actual.includes(rel)) fail(`站点缺少协作台文件: ${rel}`);
    }
    return { version: '', cities: [], stores: 0, boxes: 0, files: actual.length };
  }
  const actual = listRelativeFiles(root);
  const expectedHub = new Set(HUB_FILES);
  const dataPrefix = `${DATA_DIR}/`;
  const extra = actual.filter((rel) => !expectedHub.has(rel) && !rel.startsWith(dataPrefix));
  if (extra.length > 0) fail(`站点含白名单外文件: ${extra.join(', ')}`);
  for (const rel of expectedHub) {
    if (!actual.includes(rel)) fail(`站点缺少协作台文件: ${rel}`);
  }

  const manifestPath = path.join(root, DATA_DIR, 'manifest.json');
  if (!fs.existsSync(manifestPath)) fail('站点缺少 map-data/manifest.json');
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  assertNoSecretsInKeys(manifest, 'manifest');
  assertNoPrivacy(manifest, 'manifest');
  const reported = {
    version: manifest.version,
    cities: Object.keys(manifest.cities || {}).sort(),
    stores: 0,
    boxes: 0,
    files: actual.length,
  };

  for (const city of reported.cities) {
    const info = manifest.cities[city];
    const rel = `${DATA_DIR}/${info.file}`;
    if (!actual.includes(rel)) fail(`站点缺少城市包: ${info.file}`);
    const cityBuf = fs.readFileSync(path.join(root, rel));
    if (sha256(cityBuf) !== info.sha256) fail(`城市包校验和不匹配: ${info.file}`);
    if (info.size !== cityBuf.length) fail(`城市包大小不匹配: ${info.file}`);
    const pkg = JSON.parse(cityBuf.toString('utf8'));
    assertNoSecretsInKeys(pkg, rel);
    assertNoPrivacy(pkg, rel);
    if (!Array.isArray(pkg.stores) || pkg.stores.length !== info.store_count) fail(`城市包门店数量不匹配: ${info.file}`);
    for (const store of pkg.stores) {
      const where = `城市包 ${info.file} 门店 ${store.id}`;
      assertVisibleStore(store, where, city);
      const detailRel = `${DATA_DIR}/stores/${store.id}.json`;
      if (!actual.includes(detailRel)) fail(`站点缺少门店详情: ${store.id}`);
      const detail = JSON.parse(fs.readFileSync(path.join(root, detailRel), 'utf8'));
      if (detail.id !== store.id) fail(`门店详情 id 不匹配: ${store.id}`);
      assertVisibleStore(detail, `门店详情 ${store.id}`, city);
      assertNoSecretsInKeys(detail, `门店详情 ${store.id}`);
      assertNoPrivacy(detail, `门店详情 ${store.id}`);
      reported.stores += 1;
    }
  }

  const catalogInfo = manifest.catalog || {};
  if (!SAFE_CATALOG_FILE_RE.test(catalogInfo.file || '')) fail('manifest.catalog.file 不合法');
  const catalogRel = `${DATA_DIR}/${catalogInfo.file}`;
  if (!actual.includes(catalogRel)) fail(`站点缺少盒号目录: ${catalogInfo.file}`);
  const catalogBuf = fs.readFileSync(path.join(root, catalogRel));
  if (sha256(catalogBuf) !== catalogInfo.sha256) fail('盒号目录校验和不匹配');
  const catalog = JSON.parse(catalogBuf.toString('utf8'));
  assertNoSecretsInKeys(catalog, catalogRel);
  assertNoPrivacy(catalog, catalogRel);
  if (!Array.isArray(catalog.boxes)) fail('盒号目录 boxes 必须是数组');
  if (catalog.boxes.length !== catalogInfo.box_count) fail('盒号目录数量不匹配');
  reported.boxes = catalog.boxes.length;

  // map-data/ 下只允许 manifest、盒号目录、城市包和已列出的门店详情。
  const allowedData = new Set([`${DATA_DIR}/manifest.json`, catalogRel]);
  for (const city of reported.cities) {
    const cityRel = `${DATA_DIR}/${manifest.cities[city].file}`;
    allowedData.add(cityRel);
    for (const store of JSON.parse(fs.readFileSync(path.join(root, cityRel), 'utf8')).stores) {
      allowedData.add(`${DATA_DIR}/stores/${store.id}.json`);
    }
  }
  const extraData = actual.filter((rel) => rel.startsWith(dataPrefix) && !allowedData.has(rel));
  if (extraData.length > 0) fail(`map-data 含白名单外文件: ${extraData.join(', ')}`);
  return reported;
}

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TEMP_PREFIX = '.pages-data-tmp-';

function isSameOrInside(child, parent) {
  return child === parent || child.startsWith(parent + path.sep);
}

function assertNoDotGitSegment(target) {
  const parts = target.split(path.sep);
  if (parts.includes('.git')) fail(`输出目录不能包含 .git: ${target}`);
}

function assertNoSymlinkOnPath(target, label) {
  // 只检查目标及其直接父目录：系统临时目录本身可能含符号链接（如 macOS /var），不能误拒。
  for (const item of [target, path.dirname(target)]) {
    let stat;
    try {
      stat = fs.lstatSync(item);
    } catch (err) {
      if (err && err.code === 'ENOENT') continue;
      fail(`${label} 无法检查路径: ${target}`);
    }
    if (stat.isSymbolicLink()) fail(`${label} 不能是符号链接或其子路径: ${target}`);
  }
}

/**
 * 校验输出目录安全性。只做只读检查，失败不会改动任何既存内容。
 */
function assertSafeOutDir({ out, source, hub }) {
  if (typeof out !== 'string' || !out.trim()) fail('输出目录不能为空');
  if (typeof source !== 'string' || !source.trim()) fail('数据源目录不能为空');
  if (typeof hub !== 'string' || !hub.trim()) fail('协作台目录不能为空');
  const outDir = path.resolve(out);
  const sourceDir = path.resolve(source);
  const hubDir = path.resolve(hub);
  const cwd = fs.realpathSync(process.cwd());
  let realOut = outDir;
  try {
    const parent = path.dirname(outDir);
    realOut = fs.existsSync(outDir)
      ? fs.realpathSync(outDir)
      : path.join(fs.realpathSync(parent), path.basename(outDir));
  } catch (err) {
    realOut = outDir;
  }
  if (outDir === path.parse(outDir).root) fail(`输出目录不安全: ${out}`);
  assertNoDotGitSegment(outDir);
  assertNoDotGitSegment(realOut);
  if (isSameOrInside(cwd, outDir) || isSameOrInside(cwd, realOut)) {
    fail(`输出目录不能是当前目录或其祖先: ${out}`);
  }
  const repoReal = fs.realpathSync(REPO_ROOT);
  if (isSameOrInside(REPO_ROOT, outDir) || isSameOrInside(repoReal, realOut)) {
    fail(`输出目录不能是仓库源目录或其祖先: ${out}`);
  }
  const sourceReal = fs.existsSync(sourceDir) ? fs.realpathSync(sourceDir) : sourceDir;
  const hubReal = fs.existsSync(hubDir) ? fs.realpathSync(hubDir) : hubDir;
  if (
    isSameOrInside(outDir, sourceDir) || isSameOrInside(sourceDir, outDir) ||
    isSameOrInside(realOut, sourceReal) || isSameOrInside(sourceReal, realOut)
  ) {
    fail(`输出目录不能与数据源目录重叠: ${out}`);
  }
  if (
    isSameOrInside(outDir, hubDir) || isSameOrInside(hubDir, outDir) ||
    isSameOrInside(realOut, hubReal) || isSameOrInside(hubReal, realOut)
  ) {
    fail(`输出目录不能与协作台目录重叠: ${out}`);
  }
  assertNoSymlinkOnPath(outDir, '输出目录');
  let existing = null;
  try {
    existing = fs.lstatSync(outDir);
  } catch (err) {
    if (!err || err.code !== 'ENOENT') fail(`输出目录无法检查: ${out}`);
  }
  if (existing) {
    if (!existing.isDirectory()) fail(`输出路径不是目录: ${out}`);
    if (fs.lstatSync(outDir).isSymbolicLink()) fail(`输出目录不能是符号链接: ${out}`);
  }
  const parent = path.dirname(outDir);
  let parentStat;
  try {
    parentStat = fs.lstatSync(parent);
  } catch (err) {
    fail(`输出目录的父目录不存在: ${parent}`);
  }
  if (!parentStat.isDirectory()) fail(`输出目录的父目录不是目录: ${parent}`);
  let entries = null;
  if (existing) entries = fs.readdirSync(outDir);
  return { outDir, sourceDir, hubDir, exists: Boolean(existing), empty: existing ? entries.length === 0 : false };
}

function readPayloadHash(outDir, files) {
  const actual = listRelativeFiles(outDir);
  const expected = [...files.keys()].sort();
  if (actual.length !== expected.length) return null;
  for (let i = 0; i < expected.length; i++) {
    if (actual[i] !== expected[i]) return null;
  }
  const lines = [];
  for (const rel of expected) {
    const full = path.join(outDir, ...rel.split('/'));
    let stat;
    try {
      stat = fs.lstatSync(full);
    } catch (err) {
      return null;
    }
    if (!stat.isFile()) return null;
    const current = fs.readFileSync(full);
    if (!current.equals(files.get(rel))) return null;
    lines.push(`${rel}\0${sha256(current)}`);
  }
  return sha256(lines.join('\n'));
}

function snapshotDir(dir, base = dir) {
  const out = {};
  for (const name of fs.readdirSync(dir).sort()) {
    const full = path.join(dir, name);
    const rel = path.relative(base, full).replaceAll(path.sep, '/');
    const stat = fs.lstatSync(full);
    if (stat.isDirectory()) Object.assign(out, snapshotDir(full, base));
    else if (stat.isSymbolicLink()) out[rel] = `symlink:${fs.readlinkSync(full)}`;
    else out[rel] = stat.isFile() ? sha256(fs.readFileSync(full)) : `other:${stat.mode}`;
  }
  return out;
}

export function writeStagedSite({ source, hub, out, includeData = true }) {
  const safe = assertSafeOutDir({ out, source, hub });
  const { outDir, sourceDir, hubDir } = safe;
  const built = buildStagedSite({ source: sourceDir, hub: hubDir, includeData });
  for (const content of built.files.values()) {
    if (!Buffer.isBuffer(content)) fail('打包内容不是 Buffer');
  }

  if (safe.exists && !safe.empty) {
    // 既存非空输出目录只允许逐文件完全相同的只读幂等返回，绝不覆盖、清空或更新 mtime。
    const before = snapshotDir(outDir);
    if (readPayloadHash(outDir, built.files) === null) {
      fail(`输出目录非空且与本次打包结果不一致，拒绝覆盖: ${out}`);
    }
    const verified = verifyStagedSite(outDir, { includeData });
    const after = snapshotDir(outDir);
    if (JSON.stringify(before) !== JSON.stringify(after)) {
      fail(`输出目录在幂等校验期间发生变化，拒绝返回: ${out}`);
    }
    return { out: outDir, ...verified };
  }

  const parent = path.dirname(outDir);
  let stageDir = null;
  try {
    stageDir = fs.mkdtempSync(path.join(parent, TEMP_PREFIX));
    if (path.dirname(stageDir) !== parent || !path.basename(stageDir).startsWith(TEMP_PREFIX)) {
      fail(`临时目录创建异常: ${stageDir}`);
    }
    for (const [rel, content] of built.files) {
      const full = path.join(stageDir, ...rel.split('/'));
      fs.mkdirSync(path.dirname(full), { recursive: true });
      fs.writeFileSync(full, content);
    }
    verifyStagedSite(stageDir, { includeData });
    fs.renameSync(stageDir, outDir);
    stageDir = null;
  } finally {
    if (stageDir && path.dirname(stageDir) === parent && path.basename(stageDir).startsWith(TEMP_PREFIX)) {
      fs.rmSync(stageDir, { recursive: true, force: true });
    }
  }
  const verified = verifyStagedSite(outDir, { includeData });
  return { out: outDir, ...verified };
}

const VALUE_FLAGS = new Map([
  ['--source', 'source'],
  ['--hub', 'hub'],
  ['--out', 'out'],
  ['--verify', 'verify'],
]);

function parseArgs(argv) {
  const args = { source: 'dist', hub: 'review', out: '.pages-site', verify: null, hubOnly: false };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (VALUE_FLAGS.has(arg)) {
      const value = argv[i + 1];
      if (value === undefined || typeof value !== 'string' || !value.trim() || value.startsWith('-')) {
        fail(`参数 ${arg} 缺少有效取值`);
      }
      args[VALUE_FLAGS.get(arg)] = value;
      i += 1;
    } else if (arg === '--hub-only') args.hubOnly = true;
    else if (arg === '--help' || arg === '-h') args.help = true;
    else fail(`未知参数: ${arg}`);
  }
  return args;
}

function main() {
  try {
    const args = parseArgs(process.argv.slice(2));
    if (args.help) {
      console.log('usage: node scripts/pages-data.mjs [--source dist] [--hub review] [--out .pages-site] [--hub-only]');
      console.log('       node scripts/pages-data.mjs --verify <staging-dir> [--hub-only]');
      return;
    }
    const includeData = !args.hubOnly;
    if (args.verify) {
      const report = verifyStagedSite(args.verify, { includeData });
      console.log(`verified ${args.verify}: version=${report.version} cities=${report.cities.join(',')} stores=${report.stores} boxes=${report.boxes} files=${report.files}`);
      return;
    }
    const result = writeStagedSite({ ...args, includeData });
    console.log(`packaged ${result.out}: version=${result.version} cities=${result.cities.join(',')} stores=${result.stores} boxes=${result.boxes} files=${result.files}`);
  } catch (err) {
    console.error('error:', err.message || err);
    process.exit(1);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
