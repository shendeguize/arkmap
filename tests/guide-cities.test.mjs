import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const GUIDE_SOURCE = fs.readFileSync(path.join(ROOT, 'review/guide-data.js'), 'utf8');
const require = createRequire(import.meta.url);
const miniSearch = require('../miniprogram/utils/search.js');

const BASE = 'https://example.test/arkmap/review/';
const LEGACY_BASE = 'https://example.test/arkmap/review/map-data/';
const NATIONAL_BASE = 'https://example.test/arkmap/review/web-map-data/';
const VERSION = '2026.12.30-a1b2c3d4';
const REAL_CITY = JSON.parse(fs.readFileSync(path.join(ROOT, 'miniprogram/data/cities/shanghai.json'), 'utf8'));
const REAL_CATALOG = JSON.parse(fs.readFileSync(path.join(ROOT, 'miniprogram/data/catalog/boxes.json'), 'utf8'));
const REAL_MANIFEST = JSON.parse(fs.readFileSync(path.join(ROOT, 'miniprogram/data/manifest.json'), 'utf8'));

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

function makeStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    map,
    getItem(key) {
      return map.has(key) ? map.get(key) : null;
    },
    setItem(key, value) {
      map.set(key, String(value));
    },
    removeItem(key) {
      map.delete(key);
    },
  };
}

function response(value, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    async json() {
      return clone(value);
    },
  };
}

function routePromise(route) {
  if (route === 'hang') return new Promise(() => {});
  if (route === undefined) return Promise.reject(new Error('offline'));
  if (route && typeof route === 'object' && route.status && Object.keys(route).length === 1) {
    return Promise.resolve({ ok: false, status: route.status, json: async () => ({}) });
  }
  if (route && typeof route === 'object' && route.delay) {
    return new Promise((resolve) => {
      setTimeout(() => resolve(response(route.value)), route.delay);
    });
  }
  return Promise.resolve(response(route));
}

/**
 * routes: { legacy: {rel: route}, national: {rel: route} }；rel 为相对各自数据根的路径。
 */
function loadGuide({ legacy = {}, national = {}, storage = makeStorage(), timeout = 120, grace = 15 } = {}) {
  const requests = [];
  const active = { national: 0, maxNational: 0, city: 0, maxCity: 0 };
  const fetchImpl = (url) => {
    let channel = null;
    let rel = url;
    if (url.startsWith(NATIONAL_BASE)) {
      channel = 'national';
      rel = url.slice(NATIONAL_BASE.length);
    } else if (url.startsWith(LEGACY_BASE)) {
      channel = 'legacy';
      rel = url.slice(LEGACY_BASE.length);
    }
    requests.push(channel + ':' + rel);
    var isCity = false;
    if (rel.startsWith('cities/')) {
      isCity = true;
      active.city += 1;
      if (active.city > active.maxCity) active.maxCity = active.city;
    }
    if (channel === 'national') {
      active.national += 1;
      if (active.national > active.maxNational) active.maxNational = active.national;
    }
    const routes = channel === 'national' ? national : channel === 'legacy' ? legacy : {};
    const route = Object.prototype.hasOwnProperty.call(routes, rel) ? routes[rel] : undefined;
    const result = routePromise(route);
    if (channel === 'national') {
      const done = () => {
        active.national -= 1;
        if (isCity) active.city -= 1;
      };
      result.then(done, done);
    }
    return result;
  };
  const window = {
    document: { baseURI: BASE },
    localStorage: storage,
    ARKMAP_GUIDE_TIMEOUT_MS: timeout,
    ARKMAP_GUIDE_OPTIONAL_GRACE_MS: grace,
  };
  const run = new Function(
    'window',
    'document',
    'localStorage',
    'fetch',
    'URL',
    'AbortController',
    'setTimeout',
    'clearTimeout',
    GUIDE_SOURCE
  );
  run(window, window.document, storage, fetchImpl, URL, AbortController, setTimeout, clearTimeout);
  return { ArkData: window.ArkData, requests, storage, active };
}

function store(id, city, cityName, extra = {}) {
  return {
    id,
    name: `${cityName}门店${id.slice(-3)}`,
    city,
    city_name: cityName,
    mall: `${cityName}商场`,
    floor: '1F',
    address: `${cityName}某路1号`,
    latitude: 31.23,
    longitude: 121.48,
    coordinate_precision: 'mall',
    status: 'open',
    arknights_level: 'some',
    product_types: ['pass', 'official_goods'],
    verification: 'corroborated',
    last_verified_at: '2026-12-28',
    updated_at: '2026-12-28T00:00:00Z',
    source_count: 1,
    observation_count: 1,
    box_ids: ['box-pass-52'],
    ...extra,
  };
}

function cityPackage(cityId, cityName, stores, observations, version = VERSION) {
  return {
    city: cityId,
    city_name: cityName,
    version,
    generated_at: '2026-12-30T00:00:00Z',
    updated_at: '2026-12-29T06:00:00Z',
    store_count: stores.length,
    observation_count: observations.length,
    stores,
    observations,
  };
}

function catalogFor(version = VERSION) {
  const catalog = clone(REAL_CATALOG);
  catalog.version = version;
  return catalog;
}

const CITIES = [
  { id: 'shanghai', name: '上海', prefix: 'sh', bounds: [120.8, 30.6, 122.2, 31.9], target: 100, count: 2 },
  { id: 'beijing', name: '北京', prefix: 'bj', bounds: [115.4, 39.4, 117.5, 41.1], target: 50, count: 1 },
  { id: 'hangzhou', name: '杭州', prefix: 'hz', bounds: [118.3, 29.1, 120.8, 30.6], target: 20, count: 0 },
];

const SH_STORES = [
  store('store-sh-001', 'shanghai', '上海', { name: '三月兽（百联ZX创趣场店）', mall: '百联ZX创趣场' }),
  store('store-sh-002', 'shanghai', '上海', { name: '模玩熊（百联ZX创趣场店）', mall: '百联ZX创趣场', latitude: 31.2371 }),
];
const SH_OBS = [{ id: 'obs-sh-001', store_id: 'store-sh-001', box_ids: ['box-pass-52'], observed_at: '2026-12-28' }];
const BJ_STORES = [
  store('store-bj-001', 'beijing', '北京', { name: '北京三月兽店', latitude: 39.9, longitude: 116.4 }),
];
const BJ_OBS = [{ id: 'obs-bj-001', store_id: 'store-bj-001', box_ids: [], observed_at: '2026-12-27' }];

function nationalRoutes(overrides = {}) {
  const manifest = {
    version: VERSION,
    generated_at: '2026-12-30T00:00:00Z',
    counts: { stores: 3, visible_stores: 3, observations: 2, boxes: 8, cities: 2 },
    cities: {
      shanghai: { name: '上海', file: 'cities/shanghai.json', version: VERSION, store_count: 2 },
      beijing: { name: '北京', file: 'cities/beijing.json', version: VERSION, store_count: 1 },
    },
    catalog: { file: 'catalog/boxes.json', box_count: 8 },
  };
  const routes = {
    'index.json': { version: VERSION, cities: clone(CITIES) },
    'manifest.json': manifest,
    'catalog/boxes.json': catalogFor(),
    'cities/shanghai.json': cityPackage('shanghai', '上海', SH_STORES, SH_OBS),
    'cities/beijing.json': cityPackage('beijing', '北京', BJ_STORES, BJ_OBS),
    ...overrides,
  };
  return routes;
}

function legacyRoutes() {
  return {
    'manifest.json': { ...REAL_MANIFEST, version: REAL_CITY.version },
    'cities/shanghai.json': REAL_CITY,
    'catalog/boxes.json': REAL_CATALOG,
  };
}

function detailFor(cityId, sourceStore) {
  const observations = (cityId === 'shanghai' ? SH_OBS : BJ_OBS).filter((o) => o.store_id === sourceStore.id);
  return {
    ...sourceStore,
    coordinate_system: 'GCJ-02',
    sources: [{ type: 'web_note', title: '公开来源', url: 'https://example.test/source' }],
    notes: '',
    observations,
    boxes: [],
  };
}

test('guide-data：保留旧 load() 签名与旧上海 map-data 兼容，并附城市信息', async () => {
  const { ArkData, requests } = loadGuide({ legacy: legacyRoutes() });
  const data = await ArkData.load();
  assert.deepEqual(Object.keys(data).sort(), ['boxes', 'cached', 'observations', 'stores', 'updatedAt', 'version']);
  assert.equal(data.cityId, 'shanghai');
  assert.equal(data.cityName, '上海');
  assert.equal(data.cityMeta.id, 'shanghai');
  assert.equal(data.stores.length, REAL_CITY.stores.length);
  assert.ok(requests.every((r) => r.startsWith('legacy:')));
  assert.equal(typeof ArkData.cities, 'function');
  assert.equal(typeof ArkData.national, 'function');
});

test('guide-data：全国 index 与 load({city}) 默认上海，按城市返回 cityId/cityName/cityMeta', async () => {
  const { ArkData, requests } = loadGuide({ national: nationalRoutes() });
  const index = await ArkData.cities();
  assert.equal(index.version, VERSION);
  assert.deepEqual(index.cities.map((c) => c.id), ['shanghai', 'beijing', 'hangzhou']);
  assert.equal(index.cities[2].count, 0);

  const sh = await ArkData.load({ city: 'shanghai' });
  assert.equal(sh.cityId, 'shanghai');
  assert.equal(sh.cityName, '上海');
  assert.deepEqual(sh.cityMeta, CITIES[0]);
  assert.equal(sh.stores.length, 2);
  assert.equal(sh.version, VERSION);
  assert.equal(sh.cached, false);

  const dflt = await ArkData.load({});
  assert.equal(dflt.cityId, 'shanghai');
  assert.equal(dflt.stores.length, 2);

  const bj = await ArkData.load({ city: 'beijing' });
  assert.equal(bj.cityId, 'beijing');
  assert.equal(bj.cityName, '北京');
  assert.deepEqual(bj.cityMeta, CITIES[1]);
  assert.equal(bj.stores.length, 1);
  assert.equal(bj.stores[0].id, 'store-bj-001');
  assert.ok(requests.some((r) => r === 'national:cities/beijing.json'));
});

test('guide-data：全国索引不可用时仅上海回退旧 map-data，其他城市拒绝', async () => {
  const { ArkData, requests } = loadGuide({ national: {}, legacy: legacyRoutes() });
  const sh = await ArkData.load({ city: 'shanghai' });
  assert.equal(sh.cityId, 'shanghai');
  assert.equal(sh.stores.length, REAL_CITY.stores.length);
  assert.ok(requests.some((r) => r.startsWith('legacy:cities/shanghai.json')));
  await assert.rejects(ArkData.load({ city: 'beijing' }));

  // 全国索引存在但上海城市版本错配时不得回退旧渠道
  const mismatch = loadGuide({
    national: nationalRoutes({ 'cities/shanghai.json': cityPackage('shanghai', '上海', SH_STORES, SH_OBS, '2026.01.01-deadbeef') }),
    legacy: legacyRoutes(),
  });
  await assert.rejects(mismatch.ArkData.load({ city: 'shanghai' }), /不匹配|不一致/);
  assert.ok(!mismatch.requests.some((r) => r.startsWith('legacy:')));
});

test('guide-data：城市/版本错配与恶意城市 ID 均被阻止', async () => {
  for (const bad of ['../pending', 'Shanghai', 'shanghai/../x', '', 123, 'a', 'shanghai.json', 'x'.repeat(40)]) {
    const { ArkData } = loadGuide({ national: nationalRoutes() });
    await assert.rejects(ArkData.load({ city: bad }), /城市 id 无效/);
  }

  const wrongCity = loadGuide({
    national: nationalRoutes({
      'cities/beijing.json': cityPackage('shanghai', '上海', SH_STORES, SH_OBS),
    }),
  });
  await assert.rejects(wrongCity.ArkData.load({ city: 'beijing' }), /不匹配|不一致/);

  const wrongVersion = loadGuide({
    national: nationalRoutes({
      'cities/beijing.json': cityPackage('beijing', '北京', BJ_STORES, BJ_OBS, '2026.01.01-deadbeef'),
    }),
  });
  await assert.rejects(wrongVersion.ArkData.load({ city: 'beijing' }), /不匹配|不一致/);

  const wrongManifest = loadGuide({
    national: nationalRoutes({
      'manifest.json': { ...nationalRoutes()['manifest.json'], version: '2026.01.01-deadbeef' },
    }),
  });
  await assert.rejects(wrongManifest.ArkData.load({ city: 'beijing' }), /不一致/);

  const unknown = await loadGuide({ national: nationalRoutes() }).ArkData.load({ city: 'shenzhen' }).then(
    () => 'resolved',
    (e) => e.message
  );
  assert.match(unknown, /不在全国索引/);
});

test('guide-data：分城缓存与请求 inflight 不串城，并发加载同一城市去重', async () => {
  const storage = makeStorage();
  const { ArkData, requests } = loadGuide({ national: nationalRoutes(), storage });
  const [a, b] = await Promise.all([ArkData.load({ city: 'shanghai' }), ArkData.load({ city: 'shanghai' })]);
  assert.equal(a.stores[0].id, 'store-sh-001');
  assert.equal(b.stores[0].id, 'store-sh-001');
  assert.equal(requests.filter((r) => r === 'national:cities/shanghai.json').length, 1, '并发同城应复用请求');

  const bj = await ArkData.load({ city: 'beijing' });
  assert.equal(bj.stores[0].id, 'store-bj-001');
  const shAgain = await ArkData.load({ city: 'shanghai' });
  assert.equal(shAgain.stores[0].id, 'store-sh-001');
  assert.ok(!shAgain.stores.some((s) => s.city !== 'shanghai'));
  const bjAgain = await ArkData.load({ city: 'beijing' });
  assert.ok(!bjAgain.stores.some((s) => s.city !== 'beijing'));

  // 新实例离线：只读分城缓存，不混用另一个城市
  const offline = loadGuide({ national: { 'index.json': nationalRoutes()['index.json'] }, storage });
  const shOffline = await offline.ArkData.load({ city: 'shanghai' });
  assert.equal(shOffline.cached, true);
  assert.equal(shOffline.cityId, 'shanghai');
  assert.equal(shOffline.stores[0].id, 'store-sh-001');
  const bjOffline = await offline.ArkData.load({ city: 'beijing' });
  assert.equal(bjOffline.cached, true);
  assert.equal(bjOffline.stores[0].id, 'store-bj-001');
});

test('guide-data：无可见门店城市返回空门店 0 也保留，不请求城市包且 national 不崩', async () => {
  const { ArkData, requests, active } = loadGuide({ national: nationalRoutes() });
  const hz = await ArkData.load({ city: 'hangzhou' });
  assert.equal(hz.cityId, 'hangzhou');
  assert.equal(hz.cityName, '杭州');
  assert.equal(hz.stores.length, 0);
  assert.deepEqual(hz.observations, []);
  assert.equal(hz.cityMeta.count, 0);
  assert.equal(hz.version, VERSION);
  assert.equal(hz.cached, false);
  assert.ok(!requests.some((r) => r.includes('cities/hangzhou.json')), '空城索引不应请求不存在的城市包');
  assert.ok(!requests.some((r) => r.includes('manifest.json') || r.includes('catalog/')), '空城不应额外请求 manifest/目录');

  const res = await ArkData.national('');
  assert.equal(res.failed.length, 0);
  assert.ok(res.results.some((r) => r.cityId === 'hangzhou' && r.store === undefined) === false);
  assert.deepEqual(res.failed, []);
  assert.ok(!requests.some((r) => r.includes('cities/hangzhou.json')), '全国搜索不应请求空城城市包');
  assert.ok(active.maxCity <= 3, `分城请求并发应受控，实际峰值 ${active.maxCity}`);

  // 全国搜索不得为空城发出任何不存在的城市包请求
  const searchOnly = loadGuide({
    national: nationalRoutes({ 'index.json': { version: VERSION, cities: clone(CITIES) } }),
  });
  const res2 = await searchOnly.ArkData.national('三月兽');
  assert.deepEqual(res2.failed, []);
  assert.ok(!searchOnly.requests.some((r) => r.includes('cities/hangzhou.json')));
  assert.ok(searchOnly.requests.filter((r) => r.startsWith('national:cities/')).length === 2);
});

test('guide-data：全国搜索按需低并发、结果带城市、部分城市失败隔离', async () => {
  const routes = nationalRoutes({
    'cities/beijing.json': { status: 500 },
  });
  const { ArkData, active, requests } = loadGuide({ national: routes });
  const res = await ArkData.national('三月兽');
  assert.deepEqual(res.failed, ['beijing']);
  assert.ok(res.results.length > 0);
  assert.ok(res.results.every((r) => r.cityId === 'shanghai' && r.cityName === '上海'));
  assert.ok(res.results.every((r) => r.store && r.store.id === 'store-sh-001'));
  assert.ok(active.maxCity <= 3, `分城请求并发应受控，实际峰值 ${active.maxCity}`);
  assert.ok(requests.some((r) => r === 'national:cities/beijing.json'));

  // 搜索规则与 search 保持一致
  const sh = await ArkData.load({ city: 'shanghai' });
  const direct = ArkData.search(sh, '盒号 52').map((s) => s.id);
  const via = await ArkData.national('盒号 52');
  assert.deepEqual(via.results.filter((r) => r.cityId === 'shanghai').map((r) => r.store.id), direct);
});

test('guide-data：搜索与详情复用盒号规则，跨城详情与版本错配被拒绝', async () => {
  const routes = nationalRoutes({
    'stores/store-sh-001.json': detailFor('shanghai', SH_STORES[0]),
    'stores/store-bj-001.json': detailFor('beijing', BJ_STORES[0]),
  });
  const { ArkData } = loadGuide({ national: routes });
  const sh = await ArkData.load({ city: 'shanghai' });
  const queries = ['', '百联', '52.0', '三月兽', '不存在xx'];
  for (const q of queries) {
    const expected = miniSearch.searchStores(sh.stores, q).map((s) => s.id);
    const actual = ArkData.search(sh, q).map((s) => s.id);
    assert.deepEqual(actual, expected, `查询“${q}”应与小程序检索一致`);
  }
  assert.deepEqual(
    ArkData.search(sh, '盒号52').map((s) => s.id),
    ArkData.search(sh, '52.0').map((s) => s.id)
  );
  const detail = await ArkData.detail(SH_STORES[0], sh);
  assert.equal(detail.id, 'store-sh-001');
  assert.equal(detail.observations.length, 1);

  const bj = await ArkData.load({ city: 'beijing' });
  // 用上海门店/数据请求北京详情应拒绝
  await assert.rejects(ArkData.detail(SH_STORES[0], bj), /不属于当前城市|不匹配/);
  await assert.rejects(ArkData.detail({ id: '../pending' }, sh));
  await assert.rejects(ArkData.detail({ id: 'store-sh-999' }, sh));

  // 旧数据版本详情被拒绝
  await assert.rejects(ArkData.detail(BJ_STORES[0], sh), /不属于当前城市|已更新|不匹配/);
});

test('guide-data：加载错误后恢复，离线可回退缓存并保持城市隔离', async () => {
  const storage = makeStorage();
  const failRoutes = nationalRoutes();
  failRoutes['cities/beijing.json'] = { status: 503 };
  const failing = loadGuide({ national: failRoutes, storage });
  await assert.rejects(failing.ArkData.load({ city: 'beijing' }));
  await assert.rejects(failing.ArkData.load({ city: 'beijing' }), '失败后再次加载应可重试并返回错误');
  const recovered = await failing.ArkData.load({ city: 'shanghai' });
  assert.equal(recovered.stores.length, 2);

  // 恢复后同一存储新实例可读
  const ok = loadGuide({ national: nationalRoutes(), storage });
  const bj = await ok.ArkData.load({ city: 'beijing' });
  assert.equal(bj.cityId, 'beijing');
  assert.equal(bj.stores.length, 1);

  // 全离线：索引和城市都失败，但有缓存时仍可返回对应城市
  const offline = loadGuide({ national: {}, storage });
  const cached = await offline.ArkData.load({ city: 'beijing' });
  assert.equal(cached.cached, true);
  assert.equal(cached.cityId, 'beijing');
  assert.equal(cached.stores[0].id, 'store-bj-001');
});

test('guide-data：无全国 index 时 cities() 与 national() 明确失败，不返回伪造数据', async () => {
  const { ArkData } = loadGuide({ national: {}, legacy: legacyRoutes() });
  await assert.rejects(ArkData.cities());
  await assert.rejects(ArkData.national(''));
  // 旧上海仍可用
  const sh = await ArkData.load({ city: 'shanghai' });
  assert.equal(sh.stores.length, REAL_CITY.stores.length);
});

// ---- 经核定迁址元数据（store-sh-049：大学路旧店 → 五角场）----
const RELOCATED_049 = store('store-sh-049', 'shanghai', '上海', {
  name: 'Animate 上海五角场（百联ZX造趣场店）',
  mall: '百联ZX造趣场',
  floor: '1F',
  address: '上海市杨浦区四平路2500号百联ZX造趣场1F',
  latitude: 31.298377,
  longitude: 121.516038,
  status: 'open',
  last_verified_at: '2026-12-30',
});
const UNMOVED = store('store-sh-048', 'shanghai', '上海', {
  name: '五角场万达广场某店',
  mall: '五角场万达广场',
  address: '上海市杨浦区邯郸路600号',
});
const OLD_ADDRESS_ONLY = store('store-sh-098', 'shanghai', '上海', {
  name: '大学路某其他店',
  mall: '大学路',
  address: '上海市杨浦区大学路100号',
});

test('guide-data：迁址旧名搜索命中现店，且仅限匹配 ID+新址商场/楼层/地址+日期', () => {
  const { ArkData } = loadGuide({ national: nationalRoutes() });
  const data = { stores: [RELOCATED_049, UNMOVED, OLD_ADDRESS_ONLY], observations: [] };
  assert.deepEqual(ArkData.search(data, '大学路旧店').map((s) => s.id), ['store-sh-049']);
  assert.ok(ArkData.search(data, '大学路').some((s) => s.id === 'store-sh-049'), '旧路名可达现店');
  for (const q of ['大学路旧店', '大学路店', 'Animate（大学路店）', '大学路288号', '百联ZX造趣场']) {
    assert.deepEqual(
      ArkData.search(data, q).map((s) => s.id),
      ['store-sh-049'],
      '旧名/现址查询 ' + q
    );
  }
  // 未迁址记录不触发迁址元数据；同路名但无核定规则的记录不被当作迁址旧名命中。
  assert.equal(ArkData.relocation(UNMOVED), null);
  assert.equal(ArkData.relocation(OLD_ADDRESS_ONLY), null);
  assert.deepEqual(ArkData.search({ stores: [UNMOVED, OLD_ADDRESS_ONLY] }, '大学路旧店'), []);
  assert.deepEqual(ArkData.search({ stores: [UNMOVED, OLD_ADDRESS_ONLY] }, '旧店'), []);
  assert.deepEqual(ArkData.search({ stores: [UNMOVED] }, '五角场万达').map((s) => s.id), ['store-sh-048']);

  const rel = ArkData.relocation(RELOCATED_049);
  assert.ok(rel, '迁址记录应返回核定元数据');
  assert.equal(rel.movedOn, '2025-05-01');
  assert.equal(rel.sourceUrl, undefined, '不在脚本内组装/硬编码外链，来源由公开来源列表展示');
  assert.match(rel.notice, /2025-05-01 迁至五角场/);
  assert.match(rel.notice, /历史目击仅限旧址/);
  assert.match(rel.notice, /来源见下方公开来源/);

  // ID 或新址信息不匹配时完全不生效（不回退到名称猜测）。
  const mismatches = [
    { ...RELOCATED_049, id: 'store-sh-047' },
    { ...RELOCATED_049, mall: '其他商场' },
    { ...RELOCATED_049, floor: '2F' },
    { ...RELOCATED_049, address: '上海市杨浦区四平路2500号' },
    { ...RELOCATED_049, city: 'beijing' },
    { ...RELOCATED_049, status: 'moved' },
    { ...RELOCATED_049, last_verified_at: '2025-04-30' },
    { ...RELOCATED_049, last_verified_at: '2025-02-30' },
    { ...RELOCATED_049, last_verified_at: '' },
  ];
  for (const bad of mismatches) {
    assert.equal(ArkData.relocation(bad), null, '不匹配记录不得触发迁址：' + JSON.stringify([bad.id, bad.mall, bad.floor, bad.status, bad.last_verified_at]));
    assert.deepEqual(ArkData.search({ stores: [bad] }, '大学路旧店'), [], '不匹配记录不得被旧名命中');
  }

  // 日期边界：moved_on 当日及之后生效，前一日不生效。
  assert.ok(ArkData.relocation({ ...RELOCATED_049, last_verified_at: '2025-05-01' }));
  assert.equal(ArkData.relocation({ ...RELOCATED_049, last_verified_at: '2025-04-30' }), null);

  // 旧目击边界：moved_on 之前的目击为旧址历史目击，当日及之后不是。
  const legacyObs = { id: 'obs-sh-010', store_id: 'store-sh-049', observed_at: '2024-09-12', box_ids: [] };
  assert.equal(ArkData.isLegacyObservation(RELOCATED_049, legacyObs), true);
  assert.equal(ArkData.isLegacyObservation(RELOCATED_049, { ...legacyObs, observed_at: '2025-04-30' }), true);
  assert.equal(ArkData.isLegacyObservation(RELOCATED_049, { ...legacyObs, observed_at: '2025-05-01' }), false);
  assert.equal(ArkData.isLegacyObservation(UNMOVED, { ...legacyObs, store_id: 'store-sh-048' }), false);
  assert.equal(ArkData.isLegacyObservation({ ...RELOCATED_049, mall: '其他商场' }, legacyObs), false);
  assert.equal(ArkData.isLegacyObservation(RELOCATED_049, { ...legacyObs, store_id: 'store-sh-048' }), false);
});

// ---- 迁址店离线旧缓存：同ID+旧址特征匹配才屏蔽；不误杀现址/其他店 ----
const OLD_049_8209254 = {
  id: 'store-sh-049',
  name: 'Animate（大学路店）',
  city: 'shanghai',
  city_name: '上海',
  mall: '大学路',
  floor: '待确认',
  address: '上海市杨浦区大学路（具体门牌待确认）',
  latitude: 31.3022415,
  longitude: 121.5065611,
  coordinate_precision: 'area',
  status: 'open',
  arknights_level: 'some',
  product_types: ['pass', 'official_goods', 'blind_box'],
  verification: 'corroborated',
  last_verified_at: '2026-12-26',
  updated_at: '2026-12-27T18:22:09Z',
  source_count: 2,
  observation_count: 1,
  box_ids: [],
};
const OLD_OBS_049 = {
  id: 'obs-sh-010',
  store_id: 'store-sh-049',
  box_ids: [],
  product_types: ['official_goods', 'pass'],
  observed_at: '2024-09-12',
  freshness: 'historical',
};

function oldSnapshotFor(national, extraStores = []) {
  const stores = [OLD_049_8209254, ...extraStores];
  return {
    version: VERSION,
    updatedAt: '2026-12-29',
    cityId: 'shanghai',
    cityName: '上海',
    cityMeta: CITIES[0],
    stores,
    observations: [OLD_OBS_049],
    boxes: [],
  };
}

test('guide-data：离线旧缓存中的失效迁址店被单店屏蔽，其他店保留并提示计数', async () => {
  const snap = oldSnapshotFor(true, SH_STORES);
  const storage = makeStorage({ 'arkmap.guide.snapshot.v2.shanghai': JSON.stringify(snap) });
  const { ArkData } = loadGuide({ national: { 'index.json': { version: VERSION, cities: clone(CITIES) } }, storage });
  const data = await ArkData.load({ city: 'shanghai' });
  assert.equal(data.cached, true);
  assert.ok(!data.stores.some((s) => s.id === 'store-sh-049'), '失效旧址不得出现在离线列表/地图数据');
  assert.ok(data.stores.some((s) => s.id === 'store-sh-001'), '其他店离线仍可用');
  assert.deepEqual(data.staleRelocationIds, ['store-sh-049']);
  assert.equal(data.staleRelocationCount, 1);
  assert.ok(!data.observations.some((o) => o.store_id === 'store-sh-049'));
  assert.ok(Array.isArray(data.boxes) === true);
  assert.equal(ArkData.isStaleRelocationStore(OLD_049_8209254), true);
  // 详情请求/缓存边界也不得泄露旧址导航
  await assert.rejects(ArkData.detail(OLD_049_8209254, data), /已迁址/);
});

test('guide-data：旧版兼容缓存同样屏蔽失效迁址店且不误杀新址/未来新店', async () => {
  const legacySnap = {
    version: VERSION,
    updatedAt: '2026-12-29',
    stores: [OLD_049_8209254, SH_STORES[0]],
    observations: [OLD_OBS_049],
    boxes: [],
  };
  const storage = makeStorage({ 'arkmap.guide.snapshot.v1': JSON.stringify(legacySnap) });
  const { ArkData } = loadGuide({ legacy: {}, national: {}, storage });
  const data = await ArkData.load();
  assert.equal(data.cached, true);
  assert.deepEqual(data.stores.map((s) => s.id), ['store-sh-001']);
  assert.deepEqual(data.staleRelocationIds, ['store-sh-049']);

  // 正例：正确新址不判失效
  assert.equal(ArkData.isStaleRelocationStore(RELOCATED_049), false);
  // 反例：同ID但已是新址、或同ID不同商场/地址/名字的未来新店，均不应被误杀
  assert.equal(ArkData.isStaleRelocationStore({ ...OLD_049_8209254, mall: '百联ZX造趣场', address: '上海市杨浦区四平路2500号百联ZX造趣场1F', name: 'Animate 上海五角场（百联ZX造趣场店）', status: 'closed' }), false);
  assert.equal(ArkData.isStaleRelocationStore({ ...OLD_049_8209254, id: 'store-sh-050' }), false);
  assert.equal(ArkData.isStaleRelocationStore({ ...OLD_049_8209254, name: '某新店', mall: '其他商场', address: '上海市杨浦区某路1号' }), false);
  assert.equal(ArkData.isStaleRelocationStore({ ...OLD_049_8209254, city: 'beijing' }), false);
  // 匹配任一旧址特征（旧名/旧商场/旧路地址）均识别
  assert.equal(ArkData.isStaleRelocationStore({ ...OLD_049_8209254, mall: '其他', address: '其他' }), true);
  assert.equal(ArkData.isStaleRelocationStore({ ...OLD_049_8209254, name: '其他店', address: '其他' }), true);
  assert.equal(ArkData.isStaleRelocationStore({ ...OLD_049_8209254, name: '其他店', mall: '其他' }), true);
});

test('guide-data：历史详情缓存与全国搜索不泄露旧址，在线新址与联网刷新正常', async () => {
  // 历史详情缓存（legacy 与全国分键）均应拒读失效旧址
  const detailCache = {
    'store-sh-049': { version: VERSION, detail: { ...OLD_049_8209254, coordinate_system: 'GCJ-02', sources: [], notes: '', observations: [], boxes: [] } },
    'store-sh-001': { version: VERSION, detail: { ...SH_STORES[0], coordinate_system: 'GCJ-02', sources: [], notes: '', observations: [], boxes: [] } },
  };
  const storage = makeStorage({
    'arkmap.guide.details.v1': JSON.stringify(detailCache),
    'arkmap.guide.details.v2.shanghai': JSON.stringify(detailCache),
    'arkmap.guide.snapshot.v2.shanghai': JSON.stringify(oldSnapshotFor(true, SH_STORES)),
  });
  // 全国索引离线但缓存可读：全国搜索结果不含旧址
  const offline = loadGuide({ national: { 'index.json': { version: VERSION, cities: clone(CITIES) } }, storage });
  const nationalRes = await offline.ArkData.national('大学路');
  assert.ok(!nationalRes.results.some((r) => r.store.id === 'store-sh-049'));

  // 离线详情：旧店被拒绝，其他店历史详情缓存仍可用
  const sh = await offline.ArkData.load({ city: 'shanghai' });
  await assert.rejects(offline.ArkData.detail(OLD_049_8209254, sh), /已迁址/);
  const other = await offline.ArkData.detail(SH_STORES[0], sh);
  assert.equal(other.id, 'store-sh-001');
  // 全国缓存详情也不泄露
  const offlineNational = loadGuide({
    national: { 'index.json': { version: VERSION, cities: clone(CITIES) } },
    storage: makeStorage({
      'arkmap.guide.snapshot.v2.shanghai': JSON.stringify({ ...oldSnapshotFor(true, SH_STORES), cached: true }),
      'arkmap.guide.details.v2.shanghai': JSON.stringify(detailCache),
    }),
  });
  const shN = await offlineNational.ArkData.load({ city: 'shanghai' });
  await assert.rejects(offlineNational.ArkData.detail(OLD_049_8209254, shN), /已迁址|不属于当前城市/);

  // 联网刷新：新址正常显示且不标失效
  const freshRoutes = nationalRoutes({
    'cities/shanghai.json': cityPackage('shanghai', '上海', [...SH_STORES, RELOCATED_049], SH_OBS),
  });
  const online = loadGuide({ national: freshRoutes, storage: makeStorage({ 'arkmap.guide.snapshot.v2.shanghai': JSON.stringify(oldSnapshotFor(true, SH_STORES)) }) });
  const fresh = await online.ArkData.load({ city: 'shanghai' });
  assert.equal(fresh.cached, false);
  assert.ok(fresh.stores.some((s) => s.id === 'store-sh-049'));
  assert.deepEqual(fresh.staleRelocationIds || [], []);
  assert.ok(online.ArkData.relocation(fresh.stores.find((s) => s.id === 'store-sh-049')));
});

// ---- 公开门店深链解析：仅按公开索引/城市包解析城市，不接受原始路径 ----
test('guide-data：resolveStore 由公开索引与城市包按前缀解析城市并校验门店公开存在', async () => {
  const base = nationalRoutes();
  const routes = {
    ...base,
    'index.json': {
      version: VERSION,
      cities: base['index.json'].cities.map((c) => (c.id === 'hangzhou' ? { ...c, count: 1 } : c)),
    },
    'cities/hangzhou.json': cityPackage('hangzhou', '杭州', [
      store('store-hz-005', 'hangzhou', '杭州', { name: '杭州测试店' }),
    ], []),
    'manifest.json': {
      ...base['manifest.json'],
      cities: { ...base['manifest.json'].cities, hangzhou: { name: '杭州', file: 'cities/hangzhou.json', version: VERSION, store_count: 1 } },
    },
  };
  const { ArkData, requests } = loadGuide({ national: routes });

  const resolved = await ArkData.resolveStore('store-hz-005');
  assert.deepEqual(resolved, {
    ok: true,
    cityId: 'hangzhou',
    cityName: '杭州',
    cityMeta: { id: 'hangzhou', name: '杭州', prefix: 'hz', bounds: [118.3, 29.1, 120.8, 30.6], target: 20, count: 1 },
    storeId: 'store-hz-005',
  });
  assert.ok(requests.includes('national:cities/hangzhou.json'));
  assert.ok(!requests.some((r) => r.startsWith('legacy:')), '全国索引可用时不得探测旧渠道');

  // 冲突 city 参数由页面层丢弃；数据层只依据公开索引和城市包。
  assert.deepEqual(await ArkData.resolveStore('store-xx-001'), { ok: false, reason: 'not-found' }, '格式合法但前缀不在公开索引：不探测路径');
  const missing = await ArkData.resolveStore('store-hz-999');
  assert.deepEqual(missing, { ok: false, reason: 'not-found' });
  assert.ok(!requests.some((r) => /store-hz-999/.test(r)), '不得按调用方 ID 拼路径探测不存在门店');

  // 私有/路径/格式非法/非受控 ID 直接拒绝且不发起任何请求。
  for (const bad of [
    '../pending',
    '../../pending/store-hz-005',
    'store-hz-005/../secret',
    'store-hz-005.json',
    'store-pending-999',
    'STORE-HZ-005',
    '<img src=x onerror=alert(1)>',
    '',
    123,
    null,
  ]) {
    const before = requests.length;
    const res = await ArkData.resolveStore(bad);
    assert.deepEqual(res, { ok: false, reason: 'invalid' }, `非法 ID 应直接拒绝: ${JSON.stringify(bad)}`);
    assert.equal(requests.length, before, '非法 ID 不得发起请求');
  }

  // 前缀无法唯一对应公开城市时拒绝，不猜测。
  const ambiguousRoutes = {
    ...routes,
    'index.json': {
      version: VERSION,
      cities: routes['index.json'].cities.concat([
        { id: 'hangzhou2', name: '杭州二', prefix: 'hz', bounds: [118.3, 29.1, 120.8, 30.6], target: 20, count: 0 },
      ]),
    },
  };
  const ambiguous = loadGuide({ national: ambiguousRoutes });
  assert.deepEqual(await ambiguous.ArkData.resolveStore('store-hz-005'), { ok: false, reason: 'not-found' });
});

test('guide-data：resolveStore 在索引不可用时仅上海可回退旧渠道，并识别迁址失效标记', async () => {
  const legacy = loadGuide({ legacy: legacyRoutes() });
  const sh = await legacy.ArkData.resolveStore('store-sh-001');
  assert.equal(sh.ok, true);
  assert.equal(sh.cityId, 'shanghai');
  assert.equal(sh.storeId, 'store-sh-001');
  const nonSh = await legacy.ArkData.resolveStore('store-hz-005');
  assert.deepEqual(nonSh, { ok: false, reason: 'unavailable' });
  assert.ok(!legacy.requests.some((r) => /pending|hz-005/.test(r)), '索引不可用时不得探测其他城市路径');

  // 离线缓存中失效迁址店：返回 stale 而非打开旧址。
  const snap = oldSnapshotFor(true, SH_STORES);
  const stale = loadGuide({
    national: { 'index.json': { version: VERSION, cities: clone(CITIES) } },
    storage: makeStorage({ 'arkmap.guide.snapshot.v2.shanghai': JSON.stringify(snap) }),
  });
  const res = await stale.ArkData.resolveStore('store-sh-049');
  assert.equal(res.ok, false);
  assert.equal(res.reason, 'stale');
  assert.equal(res.cityId, 'shanghai');
});
