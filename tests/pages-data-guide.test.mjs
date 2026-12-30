import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const GUIDE_PATH = path.join(ROOT, 'review/guide-data.js');
const GUIDE_SOURCE = fs.readFileSync(GUIDE_PATH, 'utf8');
const require = createRequire(import.meta.url);
const miniSearch = require('../miniprogram/utils/search.js');

const BASE = 'https://example.test/arkmap/review/';
const DATA_BASE = 'https://example.test/arkmap/review/map-data/';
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

function jsonResponse(value, status = 200) {
  return Promise.resolve(response(value, status));
}

/**
 * 创建隔离的 guide-data 运行时；routes[key] 为 'hang'、{status} 或 JSON 值。
 */
function loadGuide({ routes = {}, storage = makeStorage(), timeout = 120, grace = 15 } = {}) {
  const requests = [];
  const fetchImpl = (url) => {
    const rel = url.startsWith(DATA_BASE) ? url.slice(DATA_BASE.length) : url;
    requests.push(rel);
    const route = routes[rel];
    if (route === 'hang') return new Promise(() => {});
    if (route === undefined) return Promise.reject(new Error('offline'));
    if (route && typeof route === 'object' && route.status && Object.keys(route).length === 1) {
      return Promise.resolve({ ok: false, status: route.status, json: async () => ({}) });
    }
    return jsonResponse(route);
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
  return { ArkData: window.ArkData, requests, storage };
}

function fullRoutes(overrides = {}) {
  return {
    'manifest.json': REAL_MANIFEST,
    'cities/shanghai.json': REAL_CITY,
    'catalog/boxes.json': REAL_CATALOG,
    ...overrides,
  };
}

function sampleDetail(id) {
  const store = REAL_CITY.stores.find((s) => s.id === id);
  return {
    ...store,
    coordinate_system: 'GCJ-02',
    sources: [{ type: 'web_note', title: '公开来源', url: 'https://example.test/source' }],
    notes: '',
    observations: REAL_CITY.observations.filter((o) => o.store_id === id),
    boxes: [],
  };
}

test('guide-data 静态约束：无 import/外部资源，仅同站 ./map-data 公开路径', () => {
  assert.ok(!/^\s*import\s/m.test(GUIDE_SOURCE));
  assert.ok(!/\brequire\s*\(/.test(GUIDE_SOURCE));
  assert.ok(!/https?:\/\//.test(GUIDE_SOURCE), '不得内置外部域名/CDN 地址');
  assert.ok(!/map-data\/(pending|data\/|admin)/.test(GUIDE_SOURCE));
  assert.match(GUIDE_SOURCE, /\.\/map-data\//);
});

test('load：城市 JSON 可独立支撑首屏，返回约定字段与原始门店/目击/盒号', async () => {
  const { ArkData, requests } = loadGuide({ routes: fullRoutes() });
  const data = await ArkData.load();
  assert.deepEqual(Object.keys(data).sort(), ['boxes', 'cached', 'observations', 'stores', 'updatedAt', 'version']);
  assert.equal(data.cached, false);
  assert.equal(data.stores.length, REAL_CITY.stores.length);
  assert.equal(data.observations.length, REAL_CITY.observations.length);
  assert.equal(data.boxes.length, REAL_CATALOG.boxes.length);
  assert.equal(data.version, REAL_CITY.version);
  assert.match(data.updatedAt, /^\d{4}-\d{2}-\d{2}$/);
  assert.deepEqual(data.stores[0], REAL_CITY.stores[0], '应保留原始门店字段');
  assert.ok(requests.every((rel) => ['manifest.json', 'cities/shanghai.json', 'catalog/boxes.json'].includes(rel)));
});

test('load：manifest 与盒号目录失败或挂起不拖累门店首屏', async () => {
  const { ArkData, requests } = loadGuide({
    routes: fullRoutes({
      'manifest.json': { status: 500 },
      'catalog/boxes.json': { status: 404 },
    }),
  });
  const data = await ArkData.load();
  assert.equal(data.stores.length, REAL_CITY.stores.length);
  assert.equal(data.cached, false);
  assert.deepEqual(data.boxes, []);

  const hanging = loadGuide({
    routes: fullRoutes({ 'manifest.json': 'hang', 'catalog/boxes.json': 'hang' }),
    timeout: 400,
    grace: 10,
  });
  const started = Date.now();
  const result = await hanging.ArkData.load();
  assert.ok(Date.now() - started < 250, '可选请求挂起时不应等待完整超时');
  assert.equal(result.stores.length, REAL_CITY.stores.length);
  assert.ok(!hanging.requests.some((rel) => rel.startsWith('stores/')));
});

test('load：城市 JSON 损坏/结构非法时拒绝，异常缓存被清理且不卡死', async () => {
  const badCity = clone(REAL_CITY);
  badCity.stores = 'broken';
  const { ArkData, storage } = loadGuide({
    routes: fullRoutes({ 'cities/shanghai.json': badCity }),
    storage: makeStorage({
      'arkmap.guide.snapshot.v1': '{not json',
      'arkmap.guide.details.v1': '[]',
    }),
  });
  await assert.rejects(ArkData.load());
  assert.equal(storage.getItem('arkmap.guide.snapshot.v1'), null, '损坏快照应被清除');

  const cachedOnly = makeStorage();
  const first = loadGuide({ routes: fullRoutes(), storage: cachedOnly });
  const good = await first.ArkData.load();
  cachedOnly.setItem('arkmap.guide.snapshot.v1', JSON.stringify({ version: good.version, stores: [{ id: 'x' }] }));
  const offline = loadGuide({ routes: {}, storage: cachedOnly });
  await assert.rejects(offline.ArkData.load(), '结构非法的缓存不得被当作可用快照');
  assert.equal(cachedOnly.getItem('arkmap.guide.snapshot.v1'), null);
});

test('load：成功缓存最后可用快照，二次离线降级且保留版本与日期', async () => {
  const storage = makeStorage();
  const online = loadGuide({ routes: fullRoutes(), storage });
  const fresh = await online.ArkData.load();
  assert.equal(fresh.cached, false);

  const offline = loadGuide({
    routes: fullRoutes({ 'cities/shanghai.json': { status: 503 } }),
    storage,
  });
  const degraded = await offline.ArkData.load();
  assert.equal(degraded.cached, true);
  assert.equal(degraded.version, fresh.version);
  assert.equal(degraded.updatedAt, fresh.updatedAt);
  assert.match(degraded.updatedAt, /^\d{4}-\d{2}-\d{2}$/);
  assert.deepEqual(degraded.stores, fresh.stores);
  assert.deepEqual(degraded.observations, fresh.observations);
  assert.deepEqual(degraded.boxes, fresh.boxes);
});

test('load：版本混用防护，目录版本不一致时不混入盒号', async () => {
  const wrongCatalog = clone(REAL_CATALOG);
  wrongCatalog.version = '1999.01.01-deadbeef';
  const { ArkData } = loadGuide({ routes: fullRoutes({ 'catalog/boxes.json': wrongCatalog }) });
  const data = await ArkData.load();
  assert.equal(data.version, REAL_CITY.version);
  assert.deepEqual(data.boxes, [], '不同版本盒号目录必须丢弃');

  const storage = makeStorage();
  const prev = clone(REAL_CITY);
  prev.version = '2026.01.01-aaaaaaaa';
  const prevCatalog = clone(REAL_CATALOG);
  prevCatalog.version = prev.version;
  const old = loadGuide({
    routes: fullRoutes({ 'cities/shanghai.json': prev, 'catalog/boxes.json': prevCatalog }),
    storage,
  });
  const oldData = await old.ArkData.load();
  assert.ok(oldData.boxes.length > 0);

  // 新版本目录失败时不得复用旧版本快照的盒号。
  const newer = clone(REAL_CITY);
  newer.version = '2026.12.31-bbbbbbbb';
  const next = loadGuide({
    routes: fullRoutes({
      'cities/shanghai.json': newer,
      'catalog/boxes.json': { status: 500 },
      'manifest.json': { status: 500 },
    }),
    storage,
  });
  const nextData = await next.ArkData.load();
  assert.equal(nextData.version, newer.version);
  assert.equal(nextData.cached, false);
  assert.deepEqual(nextData.boxes, []);
});

test('detail：按需读取、校验、版本隔离与失败 reject', async () => {
  const storage = makeStorage();
  const store = REAL_CITY.stores[0];
  const detail = sampleDetail(store.id);
  const routes = fullRoutes({
    [`stores/${store.id}.json`]: detail,
  });
  const { ArkData } = loadGuide({ routes, storage });
  const data = await ArkData.load();
  const got = await ArkData.detail(store, data);
  assert.equal(got.id, store.id);
  assert.ok(Array.isArray(got.observations));

  // 同版本弱网时可用已校验的详情缓存。
  const offline = loadGuide({ routes: fullRoutes({ [`stores/${store.id}.json`]: { status: 500 } }), storage });
  const data2 = await offline.ArkData.load();
  const cachedDetail = await offline.ArkData.detail(store, data2);
  assert.equal(cachedDetail.id, store.id);

  // 旧详情不得覆盖新版本记录；新版本会重新请求并拒绝错误 id/坏数据。
  const newer = clone(REAL_CITY);
  newer.version = '2026.12.30-cccccccc';
  const newerManifest = clone(REAL_MANIFEST);
  newerManifest.version = newer.version;
  const newerCatalog = clone(REAL_CATALOG);
  newerCatalog.version = newer.version;
  const freshDetail = sampleDetail(store.id);
  freshDetail.name = '新版本名称';
  const upgraded = loadGuide({
    routes: {
      'manifest.json': newerManifest,
      'cities/shanghai.json': newer,
      'catalog/boxes.json': newerCatalog,
      [`stores/${store.id}.json`]: freshDetail,
    },
    storage,
  });
  const newData = await upgraded.ArkData.load();
  assert.equal(newData.version, newer.version);
  await assert.rejects(upgraded.ArkData.detail(store, data), '旧数据版本的详情请求必须拒绝');
  const newDetail = await upgraded.ArkData.detail(store, newData);
  assert.equal(newDetail.name, '新版本名称');

  const badDetail = loadGuide({
    routes: fullRoutes({ [`stores/${store.id}.json`]: { id: 'other-id', name: 'x' } }),
  });
  const badData = await badDetail.ArkData.load();
  await assert.rejects(badDetail.ArkData.detail(store, badData));
  await assert.rejects(ArkData.detail({ id: '../pending' }, data));
  await assert.rejects(ArkData.detail({ id: 'store-sh-999' }, data));
});

test('search：复用小程序同义词/拼音/全半角/多词/盒号规则，空与无结果正确', async () => {
  const { ArkData } = loadGuide({ routes: fullRoutes() });
  const data = await ArkData.load();
  const queries = [
    '',
    '   ',
    '百联ZX',
    '百联 五角场',
    '三月兽 百联',
    '52.0',
    '54',
    '五角场',
    '三月兽',
    'bailian',
    'ＡＩＫＩＢＡ',
    'AKIBA GO',
    '通行证 52',
    '第52弹',
    '不存在xx',
  ];
  for (const query of queries) {
    const expected = miniSearch.searchStores(data.stores, query).map((s) => s.id);
    const actual = ArkData.search(data, query).map((s) => s.id);
    assert.deepEqual(actual, expected, `查询“${query}”应与小程序检索一致`);
  }
  assert.equal(ArkData.search(data, '').length, data.stores.length);
  assert.equal(ArkData.search(data, '无结果xxyyzz').length, 0);
  assert.ok(ArkData.search(data, '百联ZX').length > 0);
  assert.ok(ArkData.search(data, '54').length > 0);
  // 真实反例：52.0 仅为品牌公告，无分店级证据，门店搜索不再命中；合成正例保留别名能力。
  assert.equal(ArkData.search(data, '52.0').length, 0, '真实数据 52.0 不应再命中门店');
  assert.deepEqual(ArkData.search(data, '通行证 52').map((s) => s.id), [], '无分店级 52.0 关联，门店侧为空');
  assert.ok(ArkData.search(data, '通行证').some((s) => s.id === 'store-sh-028'), '028 独立 product_types=pass 仍被通行证泛词命中');
  const syntheticStores = data.stores.map((s) =>
    s.id === 'store-sh-001' ? { ...s, box_ids: ['box-pass-52'] } : s
  );
  assert.ok(miniSearch.searchStores(syntheticStores, '52.0').some((s) => s.id === 'store-sh-001'), '合成正例保留盒号关联检索');
  assert.ok(ArkData.search(data, '百联 五角场').length > 0);
  assert.ok(ArkData.search(data, '三月兽 百联').length > 0);
  assert.equal(ArkData.search(data.stores, '').length, data.stores.length, '也支持直接传入门店数组');
});

test('search：中文盒号前缀、全半角、空白冒号与小数写法应命中同一批门店', async () => {
  const { ArkData } = loadGuide({ routes: fullRoutes() });
  const data = await ArkData.load();
  const ids = (query) => ArkData.search(data, query).map((s) => s.id).sort();

  const plain54 = ids('54');
  assert.ok(plain54.length > 0, '本地数据应能命中 54，避免空结果形成假通过');
  // 真实反例：52.0 仅为品牌公告，无分店级证据，门店查询应为空（不形成假通过）。
  assert.deepEqual(ids('52.0'), [], '真实数据 52.0 不应再命中门店');
  for (const query of ['盒号54', '盒号 54.0', '盒号：５４', '盒号: 54', '盒号：54.0', '盒号 ５４']) {
    assert.deepEqual(ids(query), plain54, `查询“${query}”应与“54”命中相同门店`);
  }
  // 合成正例：保留 52.0 中文盒号前缀/全半角/小数写法命中的能力（不依赖真实分店证据）。
  const synthetic = {
    ...data,
    stores: data.stores.map((s) =>
      s.id === 'store-sh-001' ? { ...s, box_ids: [...(s.box_ids || []), 'box-pass-52'] } : s
    ),
  };
  const syntheticPlain52 = ArkData.search(synthetic, '52.0').map((s) => s.id).sort();
  assert.ok(syntheticPlain52.includes('store-sh-001'), '合成正例 52.0 应命中 001');
  for (const query of ['盒号52.0', '盒号 52.0', '盒号：５２', '盒号: 52']) {
    assert.deepEqual(
      ArkData.search(synthetic, query).map((s) => s.id).sort(),
      syntheticPlain52,
      `合成正例查询“${query}”应与“52.0”命中相同门店`
    );
  }
});
