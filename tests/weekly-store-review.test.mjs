import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  loadCityContract,
  parseStoreId,
  resolveStoreCity,
  totalCityTarget,
  validateCityContract,
} from '../scripts/lib/weekly-cities.mjs';
import { collectBaseline } from '../scripts/lib/weekly-review.mjs';
import { analyzeCoverage } from '../scripts/lib/store-coverage.mjs';
import { buildReport, renderMarkdown } from '../scripts/lib/weekly-report.mjs';
import {
  CLI_DEFAULTS,
  parseArgs,
  runWeeklyReview,
} from '../scripts/weekly-store-review.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CLI = path.join(ROOT, 'scripts/weekly-store-review.mjs');

function tmpDir(t, prefix = 'arkmap-weekly-test-') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function copyStores(t) {
  const root = tmpDir(t);
  fs.cpSync(path.join(ROOT, 'data/stores'), path.join(root, 'data/stores'), { recursive: true });
  return root;
}

function writeStore(root, store) {
  fs.mkdirSync(path.join(root, 'data/stores'), { recursive: true });
  fs.writeFileSync(path.join(root, 'data/stores', `${store.id}.json`), JSON.stringify(store, null, 2) + '\n');
}

function shiftDay(day, delta) {
  return new Date(Date.parse(`${day}T00:00:00Z`) + delta * 86400000).toISOString().slice(0, 10);
}

/** 从独立源数据（data/stores 原始 JSON）派生最晚核对日期，避免测试写死会过期的固定基准日。 */
function latestVerifiedDate(root) {
  let latest = null;
  const dir = path.join(root, 'data/stores');
  for (const file of fs.readdirSync(dir).filter((f) => f.endsWith('.json'))) {
    let store;
    try {
      store = JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8'));
    } catch {
      continue;
    }
    if (!store || typeof store !== 'object' || Array.isArray(store)) continue;
    const day = store.last_verified_at;
    if (typeof day === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(day) && (latest === null || day > latest)) latest = day;
  }
  return latest;
}

const ROOT_TODAY = latestVerifiedDate(ROOT);

/** 从原始 data/stores 读取，不经过业务模块，用于独立口径对照。 */
function rawStoreRecords(root) {
  const dir = path.join(root, 'data/stores');
  return fs
    .readdirSync(dir)
    .filter((name) => name.endsWith('.json'))
    .sort()
    .map((name) => {
      try {
        const value = JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8'));
        return value && typeof value === 'object' && !Array.isArray(value) ? value : null;
      } catch {
        return null;
      }
    })
    .filter(Boolean);
}

function validDayMs(day) {
  if (typeof day !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(day)) return null;
  const ms = Date.parse(`${day}T00:00:00Z`);
  if (Number.isNaN(ms) || new Date(ms).toISOString().slice(0, 10) !== day) return null;
  return ms;
}

function independentCoverage(root, day) {
  const cities = JSON.parse(fs.readFileSync(path.join(root, 'data/cities.json'), 'utf8'));
  const stores = rawStoreRecords(root);
  const VISIBLE = new Set(['corroborated', 'reviewed', 'published', 'dormant']);
  const ELIGIBLE = new Set(['corroborated', 'reviewed', 'published']);
  const OFFICIAL = new Set(['official_account', 'official_site']);
  const ISSUE_URL = /^https?:\/\/github\.com\/[^/]+\/[^/]+\/issues\/\d+(?:[/?#]|$)/i;
  const PRIVACY = [
    /(?<!\d)1[3-9][0-9](?:[ -]?[0-9]{4}){2}(?!\d)/g,
    /(?<!\d)[0-9]{17}[0-9Xx](?!\d)/g,
    /(wxid[_-]|(?<![A-Za-z0-9])openid(?:[\s:=：_-]+[A-Za-z0-9_-]{6,}|(?![A-Za-z0-9_-]))|(?<![A-Za-z0-9])o[A-Za-z0-9_-]{27,})/gi,
    /https?:\/\/[^/\s@]+@[^/\s]+/gi,
    /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi,
  ];
  const canonicalUrl = (raw) => {
    if (typeof raw !== 'string' || !raw.trim()) return null;
    try {
      const u = new URL(raw.trim());
      if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
      if (u.username || u.password) return null;
      u.hash = '';
      u.hostname = u.hostname.toLowerCase();
      if (u.pathname.length > 1) u.pathname = u.pathname.replace(/\/+$/, '');
      return u.href;
    } catch {
      return null;
    }
  };
  const normalize = (v) => String(v ?? '')
    .toLowerCase()
    .replace(/[\s\-_—–·•,，.。()（）【】\[\]「」『』/\\|:：;；'"“”‘’]/g, '');
  const rad = (d) => (d * Math.PI) / 180;
  const distanceKm = (a, b) => {
    if (![a.latitude, a.longitude, b.latitude, b.longitude].every((n) => typeof n === 'number' && Number.isFinite(n))) return null;
    const dLat = rad(b.latitude - a.latitude);
    const dLng = rad(b.longitude - a.longitude);
    const h = Math.sin(dLat / 2) ** 2
      + Math.cos(rad(a.latitude)) * Math.cos(rad(b.latitude)) * Math.sin(dLng / 2) ** 2;
    return 2 * 6371.0088 * Math.asin(Math.sqrt(h));
  };
  const privacyRisk = (value) => {
    if (typeof value === 'string') {
      const masked = value.replace(/https:\/\/www\.xiaohongshu\.com\/explore\/[0-9a-f]{24}/g, (m) => ' '.repeat(m.length));
      return PRIVACY.some((re) => {
        re.lastIndex = 0;
        return re.test(masked);
      });
    }
    if (Array.isArray(value)) return value.some(privacyRisk);
    if (value && typeof value === 'object') return Object.values(value).some(privacyRisk);
    return false;
  };
  const duplicateIds = new Set();
  for (let i = 0; i < stores.length; i++) {
    for (let j = i + 1; j < stores.length; j++) {
      const a = stores[i];
      const b = stores[j];
      let duplicate = Boolean(a.id && b.id && a.id === b.id);
      if (!duplicate && a.city && a.city === b.city) {
        const dist = distanceKm(a, b);
        const na = normalize(a.name);
        const nb = normalize(b.name);
        if (dist != null && dist <= 0.08 && na && nb && (na === nb || na.includes(nb) || nb.includes(na))) duplicate = true;
        const ma = normalize(a.mall);
        const mb = normalize(b.mall);
        if (ma && ma === mb && na && na === nb) duplicate = true;
      }
      if (duplicate) {
        duplicateIds.add(a.id);
        duplicateIds.add(b.id);
      }
    }
  }
  const dayMs = validDayMs(day);
  const totals = { visible: 0, eligible: 0, pending: 0, stale: 0 };
  const byCity = new Map(cities.map((c) => [c.id, { total: 0, visible: 0, eligible: 0, pending: 0, stale: 0 }]));
  const flags = new Map();
  for (const store of stores) {
    const city = cities.find((c) => c.id === store.city) || null;
    const bucket = city ? byCity.get(city.id) : null;
    const status = typeof store.status === 'string' ? store.status : 'unknown';
    const verification = typeof store.verification === 'string' ? store.verification : 'community-reported';
    const visible = VISIBLE.has(verification) && status !== 'closed';
    const sources = Array.isArray(store.sources) ? store.sources.filter((s) => s && typeof s === 'object') : [];
    const urls = [...new Set(sources.map((s) => canonicalUrl(s.url)).filter(Boolean))];
    const officialUrls = [...new Set(
      sources
        .filter((s) => OFFICIAL.has(s.type))
        .map((s) => canonicalUrl(s.url))
        .filter((u) => u && !ISSUE_URL.test(u))
    )];
    const evidenceOk = urls.length > 0 && !(verification === 'corroborated' && urls.length < 2 && officialUrls.length === 0);
    const verifiedMs = validDayMs(store.last_verified_at);
    const days = verifiedMs != null && dayMs != null ? Math.floor((dayMs - verifiedMs) / 86400000) : null;
    const dateInvalid = days == null || days < 0;
    const stale = verification === 'dormant' || (days != null && days > 90);
    const boundsOk = Boolean(city)
      && typeof store.latitude === 'number'
      && typeof store.longitude === 'number'
      && Number.isFinite(store.latitude)
      && Number.isFinite(store.longitude)
      && store.longitude >= city.bounds[0]
      && store.longitude <= city.bounds[2]
      && store.latitude >= city.bounds[1]
      && store.latitude <= city.bounds[3];
    const prefixOk = Boolean(city) && new RegExp(`^store-${city.prefix}-[0-9]{3}$`).test(String(store.id || ''));
    const cityMatches = Boolean(city) && store.city === city.id;
    const closed = status === 'closed' || status === 'moved';
    const eligible = cityMatches
      && boundsOk
      && prefixOk
      && ELIGIBLE.has(verification)
      && status === 'open'
      && !stale
      && !dateInvalid
      && evidenceOk
      && !privacyRisk(store)
      && !duplicateIds.has(store.id);
    const category = closed ? 'closed' : eligible ? 'trusted' : 'questionable';
    if (bucket) {
      bucket.total += 1;
      if (visible) bucket.visible += 1;
      if (eligible) bucket.eligible += 1;
      if (category === 'questionable') bucket.pending += 1;
      if (stale && category !== 'closed') bucket.stale += 1;
    }
    if (visible) totals.visible += 1;
    if (eligible) totals.eligible += 1;
    if (category === 'questionable') totals.pending += 1;
    if (stale && category !== 'closed') totals.stale += 1;
    flags.set(String(store.id), { visible, eligible, pending: category === 'questionable', dateInvalid, stale, category, status });
  }
  return { stores, totals, byCity, flags };
}

function writeWeeklyFixture(t) {
  const root = tmpDir(t, 'arkmap-weekly-fixture-');
  fs.mkdirSync(path.join(root, 'data/stores'), { recursive: true });
  fs.copyFileSync(path.join(ROOT, 'data/cities.json'), path.join(root, 'data/cities.json'));
  const shBase = { city: 'shanghai', city_name: '上海', latitude: 31.23, longitude: 121.47 };
  writeStore(root, baseStore({ id: 'store-sh-001', ...shBase, name: '测试门店甲' }));
  writeStore(root, baseStore({
    id: 'store-sh-002',
    ...shBase,
    name: '测试门店乙',
    latitude: 31.231,
    longitude: 121.471,
    sources: [
      { type: 'web_note', title: '公开笔记一', url: 'https://example.invalid/a', published_at: '2026-12-01' },
      { type: 'web_note', title: '公开笔记二', url: 'https://example.invalid/b', published_at: '2026-12-02' },
    ],
  }));
  writeStore(root, baseStore({ id: 'store-sh-003', ...shBase, name: '测试门店丙', latitude: 31.232, longitude: 121.472, last_verified_at: '2026-01-01' }));
  writeStore(root, baseStore({ id: 'store-sh-004', ...shBase, name: '测试门店丁', latitude: 31.233, longitude: 121.473, status: 'closed' }));
  writeStore(root, baseStore({ id: 'store-bj-001', name: '北京测试门店' }));
  return root;
}

function baseStore(overrides = {}) {
  return {
    id: 'store-bj-001',
    name: '测试门店',
    city: 'beijing',
    city_name: '北京',
    mall: '测试商场',
    address: '北京市测试路 1 号',
    latitude: 39.9042,
    longitude: 116.4074,
    coordinate_system: 'GCJ-02',
    coordinate_precision: 'mall',
    status: 'open',
    arknights_level: 'some',
    product_types: ['official_goods'],
    verification: 'corroborated',
    last_verified_at: '2026-12-20',
    updated_at: '2026-12-20T00:00:00Z',
    sources: [
      {
        type: 'official_site',
        title: '官方门店页',
        url: 'https://www.animate.co.jp/shop/test/',
        published_at: '2026-12-01',
      },
    ],
    ...overrides,
  };
}

test('城市契约：唯一来源 data/cities.json，20 城顺序、前缀、目标、上海/北京/深圳保留，深圳与苏州前缀区分', () => {
  const loaded = loadCityContract(ROOT);
  assert.equal(loaded.source, 'data/cities.json');
  assert.equal(loaded.errors.length, 0);
  const cities = loaded.cities;
  const ids = cities.map((c) => c.id);
  assert.deepEqual(ids.slice(0, 3), ['shanghai', 'beijing', 'shenzhen']);
  assert.equal(ids.length, 20);
  assert.deepEqual(ids.slice(3), [
    'guangzhou', 'chengdu', 'hangzhou', 'nanjing', 'wuhan', 'chongqing', 'xian', 'suzhou',
    'tianjin', 'changsha', 'zhengzhou', 'qingdao', 'jinan', 'shenyang', 'xiamen', 'fuzhou', 'kunming',
  ]);
  const byId = new Map(cities.map((c) => [c.id, c]));
  assert.equal(byId.get('shanghai').prefix, 'sh');
  assert.equal(byId.get('shanghai').target, 100);
  assert.equal(byId.get('beijing').prefix, 'bj');
  assert.equal(byId.get('beijing').target, 50);
  assert.equal(byId.get('shenzhen').prefix, 'sz');
  assert.equal(byId.get('shenzhen').target, 50);
  assert.equal(byId.get('suzhou').prefix, 'su');
  assert.notEqual(byId.get('shenzhen').prefix, byId.get('suzhou').prefix);
  for (const city of cities.slice(3)) assert.equal(city.target, 20);
  assert.equal(totalCityTarget(cities), 540);
  assert.equal(new Set(cities.map((c) => c.prefix)).size, 20);
  assert.ok(cities.every((c) => /^[a-z]+$/.test(c.id)));
  assert.ok(cities.every((c) => !c.name.endsWith('市')));
  assert.ok(cities.every((c) => c.bounds.length === 4 && c.bounds[0] < c.bounds[2] && c.bounds[1] < c.bounds[3]));
  for (const city of cities) {
    const item = { id: city.id, name: city.name, prefix: city.prefix, bounds: [...city.bounds], target: city.target };
    assert.equal(validateCityContract([item]).ok, true);
  }
});

test('城市契约：校验拒绝重复前缀/非法 bounds/带“市”名称/字段不符/非数组', () => {
  const ok = { id: 'beijing', name: '北京', prefix: 'bj', bounds: [115.4, 39.4, 117.5, 41.1], target: 50 };
  const badPrefixDup = validateCityContract([ok, { ...ok, id: 'shenzhen', name: '深圳' }]);
  assert.equal(badPrefixDup.ok, false);
  assert.ok(badPrefixDup.errors.some((e) => e.includes('prefix 重复')));
  assert.equal(validateCityContract([{ ...ok, bounds: [117.5, 41.1, 115.4, 39.4] }]).ok, false);
  assert.equal(validateCityContract([{ ...ok, name: '北京市' }]).ok, false);
  assert.equal(validateCityContract([{ ...ok, extra: 1 }]).ok, false);
  assert.equal(validateCityContract([{ ...ok, id: 'BeiJing' }]).ok, false);
  assert.equal(validateCityContract([{ ...ok, target: 0 }]).ok, false);
  assert.equal(validateCityContract({ cities: [] }).ok, false);
  assert.equal(validateCityContract('[]').ok, false);
});

test('城市契约：运行时 data/cities.json 有效则采用，缺失/损坏/非法时不回退第二套配置并记录安全告警', (t) => {
  const root = copyStores(t);
  const file = path.join(root, 'data/cities.json');
  const custom = [
    { id: 'shanghai', name: '上海', prefix: 'sh', bounds: [120.8, 30.6, 122.2, 31.9], target: 120 },
    { id: 'shenzhen', name: '深圳', prefix: 'sz', bounds: [113.7, 22.4, 114.65, 22.9], target: 50 },
    { id: 'suzhou', name: '苏州', prefix: 'su', bounds: [120.1, 30.75, 121.35, 31.6], target: 20 },
  ];
  fs.writeFileSync(file, JSON.stringify(custom));
  const loaded = loadCityContract(root);
  assert.equal(loaded.source, 'data/cities.json');
  assert.equal(loaded.cities.length, 3);
  assert.equal(loaded.cities[0].target, 120);
  assert.equal(loaded.errors.length, 0);

  const loadedDefault = loadCityContract(ROOT);
  assert.equal(loadedDefault.cities.length, 20);

  fs.writeFileSync(file, '{ broken json');
  const broken = loadCityContract(root);
  assert.equal(broken.source, 'invalid');
  assert.equal(broken.cities.length, 0);
  assert.ok(broken.errors.length > 0);
  assert.ok(!broken.errors.join(' ').includes('{ broken'));

  fs.writeFileSync(file, JSON.stringify([{ id: 'x', name: '北京市', prefix: 'x', bounds: [1, 2, 3], target: 1 }]));
  const invalid = loadCityContract(root);
  assert.equal(invalid.source, 'invalid');
  assert.equal(invalid.cities.length, 0);
  assert.ok(invalid.errors.length > 0);

  fs.rmSync(file);
  const missing = loadCityContract(root);
  assert.equal(missing.source, 'missing');
  assert.equal(missing.cities.length, 0);
  assert.ok(missing.errors[0].includes('data/cities.json'));
});

test('门店 ID 前缀：旧 store-sh-NNN 与新增 store-前缀-NNN 均可解析，深圳 sz 与苏州 su 不混用', () => {
  assert.deepEqual(parseStoreId('store-sh-001'), { valid: true, prefix: 'sh', number: 1 });
  assert.deepEqual(parseStoreId('store-bj-050'), { valid: true, prefix: 'bj', number: 50 });
  assert.deepEqual(parseStoreId('store-sz-012'), { valid: true, prefix: 'sz', number: 12 });
  assert.deepEqual(parseStoreId('store-su-012'), { valid: true, prefix: 'su', number: 12 });
  assert.equal(parseStoreId('store-su-012').prefix === parseStoreId('store-sz-012').prefix, false);
  assert.equal(parseStoreId('store-shanghai-1').valid, false);
  assert.equal(parseStoreId('bad-id').valid, false);

  const cities = loadCityContract(ROOT).cities;
  const shenzhenStore = baseStore({ id: 'store-sz-001', city: 'shenzhen', city_name: '深圳', latitude: 22.54, longitude: 114.06 });
  const resolved = resolveStoreCity(shenzhenStore, cities);
  assert.equal(resolved.city_id, 'shenzhen');
  assert.equal(resolved.issues.includes('CITY_PREFIX_MISMATCH'), false);

  const mismatch = baseStore({ id: 'store-sz-002', city: 'suzhou', city_name: '苏州', latitude: 31.3, longitude: 120.6 });
  const mismatchInfo = resolveStoreCity(mismatch, cities);
  assert.equal(mismatchInfo.city_id, 'suzhou');
  assert.ok(mismatchInfo.issues.includes('CITY_PREFIX_MISMATCH'));
});

test('固定隔离 fixture 离线扫描：5 家门店、目标缺口、分类计数，且门店对象不被修改', (t) => {
  const root = writeWeeklyFixture(t);
  const targetFile = path.join(root, 'data/stores/store-sh-001.json');
  const before = fs.readFileSync(targetFile, 'utf8');
  const baseline = collectBaseline(root, { today: '2026-12-30' });
  assert.equal(baseline.totals.stores_total, 5);
  assert.equal(baseline.totals.stores_in_contract, 5);
  assert.equal(baseline.totals.unknown_city_stores, 0);
  assert.equal(baseline.totals.invalid_files, 0);
  assert.equal(baseline.totals.city_target_total, 540);
  assert.equal(baseline.totals.coverage_source, 'store-coverage');
  // 源库 5 家：可见 4（含待核 1 家已过期），合格 3；目标缺口只按合格门店核算。
  assert.equal(baseline.totals.visible_stores, 4);
  assert.equal(baseline.totals.eligible_stores, 3);
  assert.equal(baseline.totals.pending_stores, 1);
  assert.equal(baseline.totals.target_gap_total, 537);
  const sh = baseline.by_city.find((c) => c.city_id === 'shanghai');
  assert.equal(sh.total, 4);
  assert.equal(sh.visible, 3);
  assert.equal(sh.eligible, 2);
  assert.equal(sh.pending, 1);
  assert.equal(sh.target, 100);
  assert.equal(sh.target_gap, 98);
  assert.equal(sh.stale, 1);
  assert.ok(sh.evidence_gap > 0);
  assert.ok(sh.manual_check > 0);
  assert.deepEqual(sh.status_counts, { open: 3, closed: 1 });
  const bj = baseline.by_city.find((c) => c.city_id === 'beijing');
  assert.equal(bj.total, 1);
  assert.equal(bj.visible, 1);
  assert.equal(bj.eligible, 1);
  assert.equal(bj.target_gap, 49);
  assert.equal(baseline.totals.stores_total, baseline.stores.length);
  assert.equal(fs.readFileSync(targetFile, 'utf8'), before);
});

test('真实仓库数据一致性：门店数与文件数一致、目标缺口与契约自洽，且不改写文件', () => {
  const before = fs.readFileSync(path.join(ROOT, 'data/stores/store-sh-001.json'), 'utf8');
  const files = fs.readdirSync(path.join(ROOT, 'data/stores')).filter((f) => f.endsWith('.json'));
  const baseline = collectBaseline(ROOT, { today: ROOT_TODAY });
  assert.equal(baseline.totals.stores_total, baseline.stores.length);
  assert.equal(baseline.totals.stores_in_contract, baseline.stores.length - baseline.totals.unknown_city_stores);
  assert.equal(baseline.totals.city_target_total, baseline.by_city.reduce((sum, c) => sum + c.target, 0));
  assert.equal(
    baseline.totals.target_gap_total,
    baseline.by_city.reduce((sum, c) => sum + c.target_gap, 0)
  );
  // 真实数据：源库数不等于达标数；可见与合格必须分开计数，目标缺口只按合格核算。
  // 不写死门店数量（扩店后仍稳定），改为与同一份 coverage 统计口径逐项一致。
  assert.equal(baseline.totals.coverage_source, 'store-coverage');
  assert.equal(
    baseline.totals.visible_stores,
    baseline.by_city.reduce((sum, c) => sum + c.visible, 0)
  );
  assert.equal(
    baseline.totals.eligible_stores,
    baseline.by_city.reduce((sum, c) => sum + c.eligible, 0)
  );
  assert.equal(
    baseline.totals.pending_stores,
    baseline.by_city.reduce((sum, c) => sum + c.pending, 0)
  );
  const coverage = analyzeCoverage({ root: ROOT, now: ROOT_TODAY });
  for (const entry of coverage.metrics) {
    const bucket = baseline.by_city.find((c) => c.city_id === entry.id);
    assert.ok(bucket, `周报缺少城市 ${entry.id}`);
    assert.equal(bucket.visible, entry.visible, entry.id);
    assert.equal(bucket.eligible, entry.eligible, entry.id);
    assert.equal(bucket.pending, entry.pending, entry.id);
  }
  assert.equal(baseline.totals.visible_stores, coverage.totals.visible);
  assert.equal(baseline.totals.eligible_stores, coverage.totals.eligible);
  assert.equal(baseline.totals.pending_stores, coverage.totals.pending);
  assert.ok(baseline.totals.eligible_stores <= baseline.totals.visible_stores);
  assert.ok(baseline.totals.visible_stores <= baseline.totals.stores_in_contract);
  for (const bucket of baseline.by_city) {
    assert.equal(bucket.target_gap, Math.max(0, bucket.target - bucket.eligible), bucket.city_id);
    assert.equal(bucket.meets_target, bucket.eligible >= bucket.target, bucket.city_id);
  }
  const validFiles = baseline.stores.length;
  assert.ok(files.length >= validFiles, '文件数应不小于成功解析的门店数');
  assert.equal(validFiles + baseline.totals.invalid_files, files.length);
  // 独立口径：直接从原始 JSON 重新计算（不复用业务实现），交叉校验周报与 coverage。
  const independent = independentCoverage(ROOT, ROOT_TODAY);
  assert.equal(baseline.totals.stores_total, independent.stores.length);
  assert.equal(baseline.totals.visible_stores, independent.totals.visible);
  assert.equal(baseline.totals.eligible_stores, independent.totals.eligible);
  assert.equal(baseline.totals.pending_stores, independent.totals.pending);
  for (const metric of coverage.metrics) {
    const expected = independent.byCity.get(metric.id);
    assert.equal(metric.visible, expected.visible, metric.id);
    assert.equal(metric.eligible, expected.eligible, metric.id);
    assert.equal(metric.pending, expected.pending, metric.id);
    assert.equal(metric.stale, expected.stale, metric.id);
  }
  for (const bucket of baseline.by_city) {
    const expected = independent.byCity.get(bucket.city_id);
    assert.equal(bucket.total, expected.total, bucket.city_id);
    assert.equal(bucket.visible, expected.visible, bucket.city_id);
    assert.equal(bucket.eligible, expected.eligible, bucket.city_id);
    assert.equal(bucket.pending, expected.pending, bucket.city_id);
  }
  for (const store of baseline.stores) {
    const expected = independent.flags.get(store.id);
    assert.ok(expected, `独立口径缺少门店 ${store.id}`);
    assert.equal(store.stale, expected.stale, store.id);
  }
  for (const bucket of baseline.by_city) {
    assert.equal(bucket.total, bucket.store_ids.length, bucket.city_id);
    assert.ok(bucket.target_gap >= 0, bucket.city_id);
    const statusTotal = Object.values(bucket.status_counts).reduce((s, n) => s + n, 0);
    assert.equal(statusTotal, bucket.total, bucket.city_id);
  }
  assert.equal(fs.readFileSync(path.join(ROOT, 'data/stores/store-sh-001.json'), 'utf8'), before);
});

test('分类与过期/闭店搬迁/证据缺失/恶意输入：合成门店与页面字符串注入均产出安全报告', (t) => {
  const root = tmpDir(t);
  fs.mkdirSync(path.join(root, 'data'), { recursive: true });
  fs.copyFileSync(path.join(ROOT, 'data/cities.json'), path.join(root, 'data/cities.json'));
  writeStore(root, baseStore({ id: 'store-bj-001' }));
  writeStore(root, baseStore({
    id: 'store-bj-002',
    name: '测试<script>alert(1)</script>|店`\u0007',
    last_verified_at: '2026-01-01',
    status: 'closed',
    arknights_level: 'unknown',
    verification: 'community-reported',
    sources: [{ type: 'official_account', title: '公告', url: 'https://x.com/?utm=1', published_at: '2025-01-01' }],
    notes: '已闭店，搬迁至新址待确认',
  }));
  writeStore(root, baseStore({
    id: 'store-bj-003',
    city: 'beijing',
    city_name: '北京',
    latitude: 10,
    longitude: 10,
    sources: [{ type: 'web_note', title: 'n', url: 'https://www.xiaohongshu.com/explore/aaaaaaaaaaaaaaaaaaaaaaaa', published_at: '2026-12-01' }],
  }));
  writeStore(root, baseStore({ id: 'store-sz-001', city: 'shenzhen', city_name: '深圳', latitude: 22.54, longitude: 114.06 }));
  writeStore(root, baseStore({ id: 'store-sz-002', city: 'suzhou', city_name: '苏州', latitude: 31.3, longitude: 120.6 }));
  fs.writeFileSync(path.join(root, 'data/stores/store-bad.json'), '{not-json');

  const baseline = collectBaseline(root, { today: '2026-12-30' });
  assert.equal(baseline.totals.stores_total, 5);
  assert.equal(baseline.totals.invalid_files, 1);
  const bj = baseline.by_city.find((c) => c.city_id === 'beijing');
  assert.equal(bj.total, 3);
  assert.equal(bj.stale, 1);
  assert.equal(bj.status_counts.closed, 1);
  assert.equal(bj.closure_keyword_hits, 1);
  assert.ok(bj.closure_store_ids.includes('store-bj-002'));
  assert.ok(bj.closure_store_ids.includes('store-bj-003') === false);
  const sz = baseline.by_city.find((c) => c.city_id === 'shenzhen');
  const su = baseline.by_city.find((c) => c.city_id === 'suzhou');
  assert.equal(sz.total, 1);
  assert.equal(su.total, 1);

  const store003 = baseline.stores.find((s) => s.id === 'store-bj-003');
  assert.ok(store003.gaps.includes('COORDINATES_OUT_OF_CITY_BOUNDS'));
  assert.ok(store003.manual_checks.includes('MANUAL_ONLY_PLATFORM'));
  const store002 = baseline.stores.find((s) => s.id === 'store-bj-002');
  assert.ok(store002.gaps.includes('STATUS_CLOSED'));
  assert.ok(store002.gaps.includes('EVIDENCE_MISSING') === false);
  assert.ok(store002.manual_checks.includes('CLOSURE_KEYWORD_IN_STORE_TEXT'));
  assert.ok(store002.manual_checks.includes('ARKNIGHTS_LEVEL_UNKNOWN'));
  assert.ok(store002.gaps.includes('EVIDENCE_DATE_MISSING') === false);
  assert.ok(store002.manual_checks.includes('MANUAL_ONLY_PLATFORM') === false);

  const report = buildReport(baseline, { now: new Date('2026-12-30T01:00:00Z'), online: false });
  const md = renderMarkdown(report);
  assert.ok(!md.includes('<script>'));
  assert.ok(!md.includes('|店`'));
  assert.ok(md.includes('闭店、搬迁') || md.includes('闭店'));
  assert.ok(!md.includes('utm=1'));
  assert.ok(!md.includes('https://x.com/?utm=1'));
  assert.ok(md.includes('疑似闭店/搬迁关键词'));
  const names = Object.keys(report.cities.reduce((acc, c) => ({ ...acc, [c.city_name]: 1 }), {}));
  assert.ok(names.includes('深圳') && names.includes('苏州'));
  assert.ok(!JSON.stringify(report).includes('<script'));
});

test('离线模式不触网：fetchImpl 若被调用将抛错，离线运行仍成功；数据文件保持不变', async (t) => {
  const beforeFiles = fs.readdirSync(path.join(ROOT, 'data/stores')).map((f) => {
    const p = path.join(ROOT, 'data/stores', f);
    return [f, fs.statSync(p).size, fs.statSync(p).mtimeMs];
  });
  let fetchCalled = 0;
  const result = await runWeeklyReview({
    root: ROOT,
    online: false,
    now: `${ROOT_TODAY}T01:00:00Z`,
    today: ROOT_TODAY,
    fetchImpl: () => {
      fetchCalled += 1;
      throw new Error('offline must not fetch');
    },
  });
  assert.equal(fetchCalled, 0);
  assert.equal(result.report.mode, 'offline');
  assert.equal(result.report.online, null);
  assert.equal(result.report.read_only, true);
  assert.ok(result.markdown.includes('未执行'));
  const afterFiles = fs.readdirSync(path.join(ROOT, 'data/stores')).map((f) => {
    const p = path.join(ROOT, 'data/stores', f);
    return [f, fs.statSync(p).size, fs.statSync(p).mtimeMs];
  });
  assert.deepEqual(afterFiles, beforeFiles);
});

test('CLI 参数解析：拒绝未知参数/任意 URL/控制字符/越界数字/写只读目录/重复参数', () => {
  assert.throws(() => parseArgs(['node', 'x', '--url', 'https://evil.example'], ROOT), /未知参数/);
  assert.throws(() => parseArgs(['node', 'x', '--online=1'], ROOT), /未知参数/);
  assert.throws(() => parseArgs(['node', 'x', '--max-requests', '999999'], ROOT), /超出范围/);
  assert.throws(() => parseArgs(['node', 'x', '--max-requests', '-1'], ROOT), /非负整数/);
  assert.throws(() => parseArgs(['node', 'x', '--timeout-ms', '0'], ROOT), /超出范围/);
  assert.throws(() => parseArgs(['node', 'x', '--today', '2026-13-99'], ROOT), /非法/);
  assert.throws(() => parseArgs(['node', 'x', '--now', 'not-a-date'], ROOT), /非法/);
  assert.throws(() => parseArgs(['node', 'x', '--output', 'x\ny'], ROOT), /控制字符/);
  assert.throws(() => parseArgs(['node', 'x', '--output', 'a'.repeat(500)], ROOT), /参数值非法/);
  assert.throws(() => parseArgs(['node', 'x', '--online', '--online'], ROOT), /重复参数/);
  const parsed = parseArgs(['node', 'x', '--online', '--json', '--max-branch-pages', '2', '--today', '2026-12-30'], ROOT);
  assert.equal(parsed.online, true);
  assert.equal(parsed.json, true);
  assert.equal(parsed.maxBranchPages, 2);
  assert.equal(parsed.today, '2026-12-30');
  assert.equal(CLI_DEFAULTS.online, false);

  // 只读目录保护：--output 指向 data/ 或 .git 被拒绝。
  const res = spawnSync(process.execPath, [CLI, '--output', path.join(ROOT, 'data/weekly-report.json')], { encoding: 'utf8' });
  assert.equal(res.status, 2);
  assert.ok(res.stderr.includes('拒绝写入只读目录'));
  assert.equal(fs.existsSync(path.join(ROOT, 'data/weekly-report.json')), false);
});

test('CLI 离线固定 fixture：stdout Markdown、JSON 与摘要文件写到临时目录，清理后无仓库写入', (t) => {
  const fixtureRoot = writeWeeklyFixture(t);
  const outDir = tmpDir(t);
  const reportFile = path.join(outDir, 'report.json');
  const summaryFile = path.join(outDir, 'summary.md');
  const res = spawnSync(
    process.execPath,
    [CLI, '--root', fixtureRoot, '--today', '2026-12-30', '--json', '--output', reportFile, '--summary-output', summaryFile],
    { encoding: 'utf8' }
  );
  assert.equal(res.status, 0, res.stderr);
  const report = JSON.parse(fs.readFileSync(reportFile, 'utf8'));
  assert.equal(report.mode, 'offline');
  assert.equal(report.city_contract.source, 'data/cities.json');
  assert.equal(report.city_contract.cities_total, 20);
  assert.equal(report.totals.stores_in_contract, 5);
  assert.equal(report.totals.city_target_total, 540);
  assert.equal(report.totals.visible_stores, 4);
  assert.equal(report.totals.eligible_stores, 3);
  assert.equal(report.totals.pending_stores, 1);
  assert.equal(report.totals.target_gap_total, 537);
  assert.equal(report.cities.length, 20);
  assert.ok(report.cities.every((c) => ['city_id', 'target', 'total', 'visible', 'eligible', 'pending', 'target_gap', 'stale', 'evidence_gap', 'manual_check', 'status_counts', 'closure_keyword_hits'].every((k) => k in c)));
  const md = fs.readFileSync(summaryFile, 'utf8');
  for (const heading of ['## 总览', '## 按城市分类', '## 过期门店', '## 疑似闭店/搬迁关键词', '## 证据缺失 / 需人工核实', '## 在线核对']) {
    assert.ok(md.includes(heading), `missing ${heading}`);
  }
  assert.ok(md.includes('源库 5 家，可见 4 家，合格 3 家，待核 1 家'));
  assert.ok(md.includes('目标合计 / 目标缺口（按合格门店核算） | 540 / 537'));
  assert.ok(md.includes('| 上海 | sh | 4 | 3 | 2 | 100 | 98 |'));
  assert.ok(res.stdout.includes('"generator": "arkmap-weekly-store-review"'));
  assert.ok(res.stderr.includes('mode=offline'));
  assert.ok(res.stderr.includes('stores=5 visible=4 eligible=3/540 pending=1 target_gap=537'));
});

test('CLI 离线真实基线：stdout JSON 与仓库实际文件数、城市契约和 coverage 统计自洽且无仓库写入', (t) => {
  const outDir = tmpDir(t);
  const reportFile = path.join(outDir, 'report.json');
  const storeFiles = fs.readdirSync(path.join(ROOT, 'data/stores')).filter((f) => f.endsWith('.json'));
  const res = spawnSync(
    process.execPath,
    [CLI, '--today', ROOT_TODAY, '--json', '--output', reportFile],
    { encoding: 'utf8' }
  );
  assert.equal(res.status, 0, res.stderr);
  const report = JSON.parse(fs.readFileSync(reportFile, 'utf8'));
  assert.equal(report.mode, 'offline');
  assert.equal(report.city_contract.source, 'data/cities.json');
  assert.equal(report.city_contract.cities_total, 20);
  assert.equal(report.totals.city_target_total, 540);
  assert.equal(report.totals.stores_in_contract, report.totals.stores_total - report.totals.unknown_city_stores);
  assert.equal(report.totals.stores_total + report.totals.invalid_files, storeFiles.length);
  assert.equal(report.cities.length, 20);
  assert.equal(report.cities.reduce((s, c) => s + c.total, 0), report.totals.stores_in_contract);
  assert.equal(report.totals.coverage_source, 'store-coverage');
  // 不绑定固定门店数量：与唯一 coverage 统计（真实数据）逐项一致，扩店后仍稳定。
  const coverage = analyzeCoverage({ root: ROOT, now: ROOT_TODAY });
  assert.equal(report.totals.visible_stores, coverage.totals.visible);
  assert.equal(report.totals.eligible_stores, coverage.totals.eligible);
  assert.equal(report.totals.pending_stores, coverage.totals.pending);
  for (const metric of coverage.metrics) {
    const city = report.cities.find((c) => c.city_id === metric.id);
    assert.ok(city, metric.id);
    assert.equal(city.visible, metric.visible, metric.id);
    assert.equal(city.eligible, metric.eligible, metric.id);
    assert.equal(city.pending, metric.pending, metric.id);
    assert.equal(city.target_gap, Math.max(0, city.target - city.eligible), metric.id);
  }
  assert.equal(report.cities.reduce((s, c) => s + c.visible, 0), report.totals.visible_stores);
  assert.equal(report.cities.reduce((s, c) => s + c.eligible, 0), report.totals.eligible_stores);
  assert.equal(report.cities.reduce((s, c) => s + c.target_gap, 0), report.totals.target_gap_total);
  assert.ok(report.totals.stores_in_contract > 0);
  assert.ok(report.totals.eligible_stores <= report.totals.visible_stores);
  const expectedLine = `stores=${report.totals.stores_in_contract} visible=${report.totals.visible_stores} eligible=${report.totals.eligible_stores}/540 pending=${report.totals.pending_stores} target_gap=${report.totals.target_gap_total}`;
  assert.ok(res.stderr.includes(expectedLine));
  assert.doesNotMatch(res.stderr, /stores=\d+\/540/);
  assert.equal(fs.existsSync(path.join(ROOT, 'data/weekly-report.json')), false);
});

test('固定合成等价 fixture：56 源库 / 38 可见 / 38 合格 / 18 待核 / 540 目标 / 缺口 502 强断言', (t) => {
  const root = tmpDir(t, 'arkmap-weekly-56-');
  fs.mkdirSync(path.join(root, 'data/stores'), { recursive: true });
  fs.copyFileSync(path.join(ROOT, 'data/cities.json'), path.join(root, 'data/cities.json'));
  const shBase = { city: 'shanghai', city_name: '上海' };
  for (let i = 0; i < 38; i++) {
    const seq = String(i + 1).padStart(3, '0');
    writeStore(root, baseStore({
      id: `store-sh-${seq}`,
      ...shBase,
      name: `上海合格门店${seq}`,
      mall: `商场${seq}`,
      latitude: 31.0 + i * 0.01,
      longitude: 121.0 + i * 0.01,
      arknights_level: i < 25 ? 'some' : 'unknown',
      last_verified_at: '2026-12-20',
      sources: [
        { type: 'web_note', title: '公开笔记一', url: `https://example.invalid/n1-${seq}`, published_at: '2026-12-01' },
        { type: 'web_note', title: '公开笔记二', url: `https://example.invalid/n2-${seq}`, published_at: '2026-12-02' },
      ],
    }));
  }
  for (let i = 0; i < 18; i++) {
    const seq = String(i + 39).padStart(3, '0');
    writeStore(root, baseStore({
      id: `store-sh-${seq}`,
      ...shBase,
      name: `上海待核门店${seq}`,
      mall: `待核商场${seq}`,
      latitude: 31.5 + i * 0.01,
      longitude: 121.5 + i * 0.01,
      verification: 'community-reported',
      arknights_level: 'unknown',
      last_verified_at: '2026-12-20',
      sources: [
        { type: 'web_note', title: '社区反馈', url: `https://example.invalid/p-${seq}`, published_at: '2026-12-01' },
      ],
    }));
  }

  const baseline = collectBaseline(root, { today: '2026-12-30' });
  assert.equal(baseline.totals.stores_total, 56);
  assert.equal(baseline.totals.stores_in_contract, 56);
  assert.equal(baseline.totals.city_target_total, 540);
  assert.equal(baseline.totals.coverage_source, 'store-coverage');
  assert.equal(baseline.totals.visible_stores, 38);
  assert.equal(baseline.totals.eligible_stores, 38);
  assert.equal(baseline.totals.pending_stores, 18);
  assert.equal(baseline.totals.target_gap_total, 502);
  const sh = baseline.by_city.find((c) => c.city_id === 'shanghai');
  assert.equal(sh.total, 56);
  assert.equal(sh.visible, 38);
  assert.equal(sh.eligible, 38);
  assert.equal(sh.pending, 18);
  assert.equal(sh.target, 100);
  assert.equal(sh.target_gap, 62);
  const bj = baseline.by_city.find((c) => c.city_id === 'beijing');
  assert.equal(bj.total, 0);
  assert.equal(bj.target_gap, 50);

  const outDir = tmpDir(t);
  const reportFile = path.join(outDir, 'report.json');
  const summaryFile = path.join(outDir, 'summary.md');
  const res = spawnSync(
    process.execPath,
    [CLI, '--root', root, '--today', '2026-12-30', '--json', '--output', reportFile, '--summary-output', summaryFile],
    { encoding: 'utf8' }
  );
  assert.equal(res.status, 0, res.stderr);
  const report = JSON.parse(fs.readFileSync(reportFile, 'utf8'));
  assert.equal(report.totals.stores_in_contract, 56);
  assert.equal(report.totals.visible_stores, 38);
  assert.equal(report.totals.eligible_stores, 38);
  assert.equal(report.totals.pending_stores, 18);
  assert.equal(report.totals.target_gap_total, 502);
  const md = fs.readFileSync(summaryFile, 'utf8');
  assert.ok(md.includes('源库 56 家，可见 38 家，合格 38 家，待核 18 家'));
  assert.ok(md.includes('目标合计 / 目标缺口（按合格门店核算） | 540 / 502'));
  assert.ok(md.includes('| 上海 | sh | 56 | 38 | 38 | 100 | 62 |'));
  assert.ok(res.stderr.includes('stores=56 visible=38 eligible=38/540 pending=18 target_gap=502'));
  assert.ok(!res.stderr.includes('stores=56/540'));
});

test('扩店稳定性：真实数据临时副本 +3 家合格门店，周报与 coverage 同步 +3 且套件仍通过', (t) => {
  const root = tmpDir(t, 'arkmap-weekly-grow-');
  fs.mkdirSync(path.join(root, 'data/stores'), { recursive: true });
  fs.cpSync(path.join(ROOT, 'data/stores'), path.join(root, 'data/stores'), { recursive: true });
  fs.copyFileSync(path.join(ROOT, 'data/cities.json'), path.join(root, 'data/cities.json'));
  const shBase = { city: 'shanghai', city_name: '上海' };
  for (let i = 0; i < 3; i++) {
    writeStore(root, baseStore({
      id: `store-sh-${String(901 + i).padStart(3, '0')}`,
      ...shBase,
      name: `扩店测试门店${901 + i}`,
      mall: `扩店商场${901 + i}`,
      latitude: 31.8 + i * 0.01,
      longitude: 121.1 + i * 0.01,
      last_verified_at: '2026-12-20',
      sources: [
        { type: 'web_note', title: '公开笔记一', url: `https://example.invalid/grow-${i}-a`, published_at: '2026-12-01' },
        { type: 'web_note', title: '公开笔记二', url: `https://example.invalid/grow-${i}-b`, published_at: '2026-12-02' },
      ],
    }));
  }
  const real = analyzeCoverage({ root: ROOT, now: ROOT_TODAY });
  const grown = analyzeCoverage({ root, now: ROOT_TODAY });
  const baseline = collectBaseline(root, { today: ROOT_TODAY });
  assert.equal(grown.totals.visible, real.totals.visible + 3);
  assert.equal(grown.totals.eligible, real.totals.eligible + 3);
  assert.equal(grown.totals.pending, real.totals.pending);
  assert.equal(baseline.totals.stores_total, real.totals.visible + real.totals.pending + 3);
  assert.equal(baseline.totals.visible_stores, grown.totals.visible);
  assert.equal(baseline.totals.eligible_stores, grown.totals.eligible);
  assert.equal(baseline.totals.pending_stores, grown.totals.pending);
  assert.equal(baseline.totals.target_gap_total, 540 - grown.totals.eligible);
  assert.equal(baseline.totals.stores_in_contract - grown.totals.eligible - grown.totals.pending, 0, '临时源库 = 可见 + 待核（当前无闭店/契约外）');
  const outDir = tmpDir(t);
  const reportFile = path.join(outDir, 'report.json');
  const res = spawnSync(
    process.execPath,
    [CLI, '--root', root, '--today', ROOT_TODAY, '--json', '--output', reportFile],
    { encoding: 'utf8' }
  );
  assert.equal(res.status, 0, res.stderr);
  const report = JSON.parse(fs.readFileSync(reportFile, 'utf8'));
  assert.equal(report.totals.stores_in_contract, baseline.totals.stores_in_contract);
  assert.equal(report.totals.visible_stores, grown.totals.visible);
  assert.equal(report.totals.eligible_stores, grown.totals.eligible);
  assert.equal(report.totals.pending_stores, grown.totals.pending);
  assert.equal(report.totals.target_gap_total, 540 - grown.totals.eligible);
  assert.ok(!res.stderr.includes(`stores=${report.totals.stores_in_contract}/540`));
  // 真实仓库文件不被修改（临时副本扩展不影响源数据）。
  const realBaseline = collectBaseline(ROOT, { today: ROOT_TODAY });
  assert.equal(realBaseline.totals.stores_in_contract, real.totals.visible + real.totals.pending);
});

test('未来日期剔除（真实数据日期派生）：基准日前一天复核时，晚于基准日的真实门店不计合格、进入待核并产出日期无效标记', () => {
  const previousDay = shiftDay(ROOT_TODAY, -1);
  const stores = rawStoreRecords(ROOT);
  const futureStores = stores.filter((s) => typeof s.last_verified_at === 'string' && s.last_verified_at > previousDay);
  // 基准日取自真实数据的最晚核对日期，基准日前一天必然存在晚于基准日的真实门店。
  assert.ok(futureStores.length > 0, '真实数据应至少有一家晚于前一日的门店');
  assert.ok(futureStores.every((s) => s.last_verified_at === ROOT_TODAY));

  const latestBaseline = collectBaseline(ROOT, { today: ROOT_TODAY });
  const previousBaseline = collectBaseline(ROOT, { today: previousDay });
  const latestCoverage = analyzeCoverage({ root: ROOT, now: ROOT_TODAY });
  const previousCoverage = analyzeCoverage({ root: ROOT, now: previousDay });
  const expected = independentCoverage(ROOT, previousDay);
  const futureIds = new Set(futureStores.map((s) => s.id));

  // 以最新派生基准日为准的强断言。
  assert.equal(latestBaseline.totals.stores_total, stores.length);
  assert.equal(latestBaseline.totals.stores_in_contract, stores.length);
  assert.equal(latestBaseline.totals.visible_stores, latestCoverage.totals.visible);
  assert.equal(latestBaseline.totals.eligible_stores, latestCoverage.totals.eligible);
  assert.equal(latestBaseline.totals.pending_stores, latestCoverage.totals.pending);
  assert.equal(latestBaseline.totals.eligible_stores, latestCoverage.totals.visible, '基准日取最晚核对日期，可见即合格');
  assert.equal(latestCoverage.now_day, ROOT_TODAY);
  assert.equal(latestBaseline.totals.stale_stores, 0);

  // 真实数据里晚于基准日的门店：基准日=今日仍合格；基准日前一天则剔除合格、标 date_invalid、转待核。
  const latestFlags = latestCoverage.cities.flatMap((city) => city.stores).map((s) => s.flags);
  const previousFlags = previousCoverage.cities.flatMap((city) => city.stores).map((s) => [s.id, s.flags]);
  const previousFlagMap = new Map(previousFlags);
  let futureEligible = 0;
  for (const store of futureStores) {
    const latestFlag = latestFlags.find((f) => f.id === store.id);
    const previousFlag = previousFlagMap.get(store.id);
    assert.ok(latestFlag && previousFlag, store.id);
    assert.equal(latestFlag.eligible, true, `${store.id} 在基准日应合格`);
    assert.equal(latestFlag.date_invalid, false, store.id);
    assert.equal(previousFlag.eligible, false, `${store.id} 在基准日前一天不得计合格`);
    assert.equal(previousFlag.date_invalid, true, `${store.id} 应标记未来日期无效`);
    assert.equal(previousFlag.category, 'questionable', `${store.id} 应进入待核`);
    assert.equal(previousFlag.visible, true, `${store.id} 可见口径不受日期影响`);
    futureEligible += 1;
  }
  assert.equal(futureEligible, futureStores.length);
  assert.equal(previousCoverage.totals.visible, latestCoverage.totals.visible, '未来日期只影响合格/待核，不减少可见');
  assert.equal(
    previousBaseline.totals.eligible_stores,
    latestBaseline.totals.eligible_stores - futureStores.length,
    '晚于基准日的门店应全部从合格中剔除'
  );
  assert.equal(
    previousBaseline.totals.pending_stores,
    latestBaseline.totals.pending_stores + futureStores.length,
    '晚于基准日的门店应全部转入待核'
  );
  assert.equal(previousBaseline.totals.visible_stores, latestBaseline.totals.visible_stores);

  // 独立口径交叉校验（不复用业务实现）。
  assert.equal(previousBaseline.totals.eligible_stores, expected.totals.eligible);
  assert.equal(previousBaseline.totals.pending_stores, expected.totals.pending);
  assert.equal(previousBaseline.totals.visible_stores, expected.totals.visible);
  for (const bucket of previousBaseline.by_city) {
    const exp = expected.byCity.get(bucket.city_id);
    assert.equal(bucket.eligible, exp.eligible, bucket.city_id);
    assert.equal(bucket.pending, exp.pending, bucket.city_id);
    assert.equal(bucket.visible, exp.visible, bucket.city_id);
  }
  for (const store of futureStores) {
    const exp = expected.flags.get(store.id);
    assert.equal(exp.eligible, false, store.id);
    assert.equal(exp.dateInvalid, true, store.id);
    assert.equal(exp.pending, true, store.id);
    const review = previousBaseline.stores.find((s) => s.id === store.id);
    assert.ok(review, store.id);
    assert.equal(review.age_days, -1, `${store.id} 相对前一日应显示 -1 天`);
    assert.equal(review.stale, false, `${store.id} 未来日期不应被误判为过期`);
  }
  // 基准日自洽：独立推导出最晚核对日期即 ROOT_TODAY。
  const expectedLatest = stores
    .map((s) => s.last_verified_at)
    .filter((d) => typeof d === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d))
    .sort()
    .at(-1);
  assert.equal(ROOT_TODAY, expectedLatest);
});

test('报告排序与分页统计契约（真实数据 + 合成 fixture）：过期门店按最久未核对降序、关键词门店按输入序、超出行数给出其余计数', (t) => {
  // 1) 真实数据：最新基准日无过期门店，关键词门店按 ID 排序；分页只影响渲染，不影响 JSON 统计。
  const realBaseline = collectBaseline(ROOT, { today: ROOT_TODAY });
  const realReport = buildReport(realBaseline, { now: new Date(`${ROOT_TODAY}T01:00:00Z`), online: false });
  assert.equal(realReport.totals.stale_stores, 0);
  const closureStores = realReport.stores.filter((s) => s.closure_hits.length > 0);
  assert.ok(closureStores.length > 0, '真实数据应有关键词命中门店');
  const closureIds = closureStores.map((s) => s.id);
  assert.deepEqual(closureIds, [...new Set(closureIds)].sort(), '关键词门店应按门店 ID 升序');
  assert.equal(realReport.totals.closure_keyword_stores, closureStores.length);
  const realMd = renderMarkdown(realReport, { maxRows: 3 });
  assert.ok(realMd.includes('## 过期门店（按最久未核对排序）'));
  assert.ok(realMd.includes('- 无过期门店。'));
  const rowIds = realMd
    .split('\n')
    .filter((line) => line.startsWith('| store-'))
    .map((line) => line.split('|')[1].trim());
  const shownClosure = closureIds.slice(0, 3);
  for (const id of shownClosure) assert.ok(rowIds.includes(id), `分页后应包含 ${id}`);
  assert.ok(realMd.includes(`| ... 其余 ${closureStores.length - 3} 家见 JSON 报告 | - | - | - |`));
  assert.equal(realMd.split('\n').filter((line) => line.startsWith('| store-')).length, 3, '分页行数应等于 maxRows');
  // JSON 统计不受渲染分页影响（全量门店仍在报告里）。
  assert.equal(realReport.stores.length, realBaseline.stores.length);
  assert.equal(realReport.totals.closure_keyword_stores, closureStores.length);

  // 2) 合成 fixture：3 家过期 + 关键词命中，验证降序排序与分页/其余统计。
  const root = tmpDir(t, 'arkmap-weekly-sort-');
  fs.mkdirSync(path.join(root, 'data/stores'), { recursive: true });
  fs.copyFileSync(path.join(ROOT, 'data/cities.json'), path.join(root, 'data/cities.json'));
  const shBase = { city: 'shanghai', city_name: '上海', verification: 'reviewed' };
  writeStore(root, baseStore({ id: 'store-sh-101', ...shBase, latitude: 31.1, longitude: 121.1, last_verified_at: '2026-02-01' }));
  writeStore(root, baseStore({ id: 'store-sh-102', ...shBase, latitude: 31.2, longitude: 121.2, last_verified_at: '2026-01-01', notes: '已闭店，搬迁' }));
  writeStore(root, baseStore({ id: 'store-sh-103', ...shBase, latitude: 31.3, longitude: 121.3, last_verified_at: '2026-01-10', notes: '停业整顿中' }));

  const baseline = collectBaseline(root, { today: '2026-12-30' });
  assert.equal(baseline.totals.stores_total, 3);
  assert.equal(baseline.totals.stale_stores, 3);
  const sorted = baseline.stores
    .filter((s) => s.stale)
    .slice()
    .sort((a, b) => (b.age_days == null ? 9999 : b.age_days) - (a.age_days == null ? 9999 : a.age_days));
  assert.deepEqual(sorted.map((s) => s.id), ['store-sh-102', 'store-sh-103', 'store-sh-101']);
  const report = buildReport(baseline, { now: new Date('2026-12-30T01:00:00Z'), online: false });
  assert.equal(report.totals.closure_keyword_stores, 2);
  assert.deepEqual(
    report.stores.filter((s) => s.closure_hits.length > 0).map((s) => s.id),
    ['store-sh-102', 'store-sh-103']
  );
  const md = renderMarkdown(report, { maxRows: 2 });
  const staleSection = md.slice(md.indexOf('## 过期门店'), md.indexOf('## 疑似闭店/搬迁关键词'));
  const staleRows = staleSection.split('\n').filter((line) => line.startsWith('| store-')).map((line) => line.split('|')[1].trim());
  assert.deepEqual(staleRows, ['store-sh-102', 'store-sh-103'], '过期门店应按最久未核对降序展示前 2 家');
  assert.ok(staleSection.includes('| ... 其余 1 家见 JSON 报告 | - | - | - | - | - | - | - |'));
  const closureSection = md.slice(md.indexOf('## 疑似闭店/搬迁关键词'), md.indexOf('## 证据缺失'));
  const closureRows = closureSection.split('\n').filter((line) => line.startsWith('| store-')).map((line) => line.split('|')[1].trim());
  assert.deepEqual(closureRows, ['store-sh-102', 'store-sh-103']);
  assert.equal(report.stores.length, 3, '分页只影响 Markdown 行，不影响 JSON 全量门店');
});

test('工作流护栏：cron 周一 01:00 UTC、workflow_dispatch、最小只读权限、无写操作/无秘密/无任意 URL', () => {
  const text = fs.readFileSync(path.join(ROOT, '.github/workflows/weekly-store-review.yml'), 'utf8');
  assert.match(text, /^on:\n  schedule:\n    # .*\n    - cron: "0 1 \* \* 1"\n  workflow_dispatch:/m);
  const onBlock = text.slice(text.indexOf('on:'), text.indexOf('permissions:'));
  assert.doesNotMatch(onBlock, /pull_request/);
  assert.doesNotMatch(onBlock, /issues:/);
  assert.doesNotMatch(onBlock, /push:/);
  assert.match(text, /^permissions:\n  contents: read$/m);
  const jobsBlock = text.slice(text.indexOf('jobs:'));
  assert.match(jobsBlock, /permissions:\n      contents: read/);
  assert.doesNotMatch(text, /contents:\s*write/);
  assert.doesNotMatch(text, /issues:\s*write/);
  assert.doesNotMatch(text, /pages:\s*write/);
  assert.doesNotMatch(text, /actions:\s*write/);
  assert.doesNotMatch(text, /secrets\./);
  assert.doesNotMatch(text, /GITHUB_TOKEN/);
  assert.doesNotMatch(text, /git\s+(commit|push)/);
  assert.doesNotMatch(text, /\bgh\s+/);
  assert.doesNotMatch(text, /issue.*create|comment/i);
  assert.doesNotMatch(text, /upload-pages|deploy-pages|pages\.yml|build-deploy-data/);
  assert.match(text, /persist-credentials: false/);
  assert.match(text, /timeout-minutes: 10/);
  assert.match(text, /cancel-in-progress: false/);
  assert.match(text, /GITHUB_STEP_SUMMARY/);
  assert.match(text, /actions\/upload-artifact@v4/);
  assert.match(text, /node scripts\/weekly-store-review\.mjs/);
  assert.doesNotMatch(text, /node scripts\/weekly-store-review\.mjs[^\n]*https?:\/\//);
  assert.doesNotMatch(text, /--url\b/);
  assert.match(text, /REVIEW_MODE" = "online"/);
  assert.match(text, /--online --json/);
  // 手动输入的 mode 只能解析为固定枚举，不能拼入命令。
  const runBlocks = [...text.matchAll(/^        run: \|\n((?:          .*\n)+)/gm)].map((m) => m[1]);
  assert.ok(runBlocks.length >= 3);
  for (const body of runBlocks) {
    assert.doesNotMatch(body, /\$\{\{\s*inputs\./);
    assert.doesNotMatch(body, /\beval\b/);
  }
});
