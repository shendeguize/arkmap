import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const GUIDE_SOURCE = fs.readFileSync(path.join(ROOT, 'review/guide-data.js'), 'utf8');
const require = createRequire(import.meta.url);
const national = require('../miniprogram/utils/national.js');
const scope = require('../miniprogram/utils/record-scope.js');

function makeStorage() {
  const map = new Map();
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: (k) => map.delete(k),
  };
}

const BASE = 'https://example.test/arkmap/review/web-map-data/';

function routes() {
  const out = {
    'index.json': { version: national.version(), cities: national.listCities() },
    'manifest.json': national.manifest(),
    'catalog/boxes.json': national.catalog(),
  };
  for (const city of national.listCities()) {
    out[`cities/${city.id}.json`] = national.city(city.id).cityPkg;
  }
  return out;
}

function loadGuide(routeMap) {
  const storage = makeStorage();
  const fetchImpl = (url) => {
    if (!url.startsWith(BASE)) return Promise.reject(new Error('offline'));
    const rel = decodeURIComponent(url.slice(BASE.length));
    if (!Object.prototype.hasOwnProperty.call(routeMap, rel)) {
      return Promise.reject(new Error('missing ' + rel));
    }
    return Promise.resolve({
      ok: true,
      status: 200,
      async json() { return JSON.parse(JSON.stringify(routeMap[rel])); },
    });
  };
  const window = {
    document: { baseURI: 'https://example.test/arkmap/review/' },
    localStorage: storage,
    ARKMAP_GUIDE_TIMEOUT_MS: 500,
    ARKMAP_GUIDE_OPTIONAL_GRACE_MS: 20,
  };
  const run = new Function(
    'window', 'document', 'localStorage', 'fetch', 'URL', 'AbortController', 'setTimeout', 'clearTimeout',
    GUIDE_SOURCE
  );
  run(window, window.document, storage, fetchImpl, URL, AbortController, setTimeout, clearTimeout);
  return window.ArkData;
}

const ArkData = loadGuide(routes());
const STORES = national.allStores();
const BOXES = national.boxes();
const PENDING_IDS = STORES
  .filter((s) => /^待确认/.test(String(s.floor || '').trim()))
  .map((s) => s.id)
  .sort();

function sorted(rows) {
  return rows.map((s) => s.id).sort();
}

function miniNationalIds(query) {
  return sorted(scope.searchStores(STORES, BOXES, [], query));
}

function miniCityIds(city, query) {
  const pkg = national.city(city).cityPkg;
  return sorted(scope.searchStores(pkg.stores, BOXES, pkg.observations || [], query));
}

const webCityData = new Map();
async function webCityIds(city, query) {
  if (!webCityData.has(city)) webCityData.set(city, await ArkData.load({ city }));
  return sorted(ArkData.search(webCityData.get(city), query));
}

async function webNationalIds(query) {
  const res = await ArkData.national(query);
  assert.deepEqual(res.failed, [], '全国搜索加载失败: ' + query);
  return sorted(res.results.map((r) => r.store));
}

test('待确认楼层门店不因地址铺位号被纯 B+单数字楼层词命中', async () => {
  assert.ok(PENDING_IDS.includes('store-sz-013'));
  assert.ok(PENDING_IDS.includes('store-sh-060'));
  assert.ok(PENDING_IDS.includes('store-nj-001'));

  const cases = [
    ['store-sz-013', ['B2', '怀德广场 B2', '怀德广场B2', '怀德广场 b2', '怀德广场 Ｂ２', '怀德万象汇 B2', '怀德万象汇 B2层']],
    ['store-sh-060', ['B1', 'B1层', '世博天地 B1', '世博天地B1']],
    ['store-nj-001', ['B1', '景枫中心 B1']],
    ['store-sh-059', ['B1', '美罗城 B1']],
    ['store-xm-002', ['B1']],
  ];
  for (const [target, queries] of cases) {
    for (const query of queries) {
      assert.ok(!miniNationalIds(query).includes(target), 'mini 全国 ' + query + ' 不应含 ' + target);
      assert.ok(!miniCityIds(STORES.find((s) => s.id === target).city, query).includes(target), 'mini 本城 ' + query + ' 不应含 ' + target);
      assert.ok(!(await webNationalIds(query)).includes(target), 'web 全国 ' + query + ' 不应含 ' + target);
      assert.ok(!(await webCityIds(STORES.find((s) => s.id === target).city, query)).includes(target), 'web 本城 ' + query + ' 不应含 ' + target);
    }
  }

  for (const query of ['B1', 'B2', 'B1层', 'B2层']) {
    const mini = miniNationalIds(query);
    const web = await webNationalIds(query);
    assert.deepEqual(mini, web, '双端一致 ' + query);
    for (const id of PENDING_IDS) assert.ok(!mini.includes(id), query + ' 不应含待确认门店 ' + id);
  }
});

test('待确认楼层的完整铺位号与原文检索保持命中', async () => {
  const positives = [
    ['B2008', 'store-sz-013'],
    ['AB249', 'store-sz-013'],
    ['ab249', 'store-sz-013'],
    ['怀德广场 B2008', 'store-sz-013'],
    ['怀德广场 AB249', 'store-sz-013'],
    ['铺位B2008', 'store-sz-013'],
    ['怀德万象汇 待确认（铺位B2008、AB249）', 'store-sz-013'],
    ['待确认（铺位B2008、AB249）', 'store-sz-013'],
    ['B-243', 'store-qd-002'],
    ['B-243/245', 'store-qd-002'],
    ['青岛万象城 B-243', 'store-qd-002'],
    ['B-15', 'store-sh-059'],
    ['美罗城 B-15', 'store-sh-059'],
    ['B134', 'store-sh-060'],
    ['世博天地 B134', 'store-sh-060'],
    ['NB120', 'store-xm-002'],
    ['铺位NB120', 'store-xm-002'],
    ['B104', 'store-nj-001'],
    ['景枫中心 B104', 'store-nj-001'],
  ];
  for (const [query, expected] of positives) {
    assert.deepEqual(miniNationalIds(query), [expected], 'mini 全国 ' + query);
    assert.deepEqual(miniCityIds(STORES.find((s) => s.id === expected).city, query), [expected], 'mini 本城 ' + query);
    assert.deepEqual(await webNationalIds(query), [expected], 'web 全国 ' + query);
    assert.deepEqual(await webCityIds(STORES.find((s) => s.id === expected).city, query), [expected], 'web 本城 ' + query);
  }
});

test('纯楼层词边界不影响正常门店与其他搜索', async () => {
  const b1 = miniNationalIds('B1');
  const b2 = miniNationalIds('B2');
  assert.ok(b1.includes('store-hz-008'));
  assert.ok(b1.includes('store-hz-019'));
  assert.ok(b2.includes('store-sh-044'));
  assert.ok(b2.includes('store-hz-018'));
  assert.ok(!b2.includes('store-sz-013'));
  assert.deepEqual(b1, await webNationalIds('B1'));
  assert.deepEqual(b2, await webNationalIds('B2'));
  assert.deepEqual(miniNationalIds('B0'), ['store-zz-001']);
  assert.deepEqual(miniNationalIds('B3'), []);
  assert.deepEqual(miniNationalIds('B9'), []);
  assert.deepEqual(await webNationalIds('B3'), []);
  assert.deepEqual(await webNationalIds('B9'), []);
  assert.deepEqual(miniNationalIds('B2层'), ['store-hz-018', 'store-qd-001', 'store-sz-004', 'store-sz-008', 'store-sz-011', 'store-xm-001']);
  assert.deepEqual(await webNationalIds('B2层'), miniNationalIds('B2层'));
});
