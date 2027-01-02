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
const floorOrder = require('../miniprogram/utils/floor-order.js');
const mallGroup = require('../miniprogram/utils/mall-group.js');
const guideLink = require('../miniprogram/utils/guide-link.js');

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

async function assertDual(query, expected, label) {
  assert.deepEqual(miniNationalIds(query), expected, 'mini 全国 ' + label);
  assert.deepEqual(miniCityIds('hangzhou', query), expected, 'mini 本城 ' + label);
  assert.deepEqual(await webNationalIds(query), expected, 'web 全国 ' + label);
  assert.deepEqual(await webCityIds('hangzhou', query), expected, 'web 本城 ' + label);
}

test('mall-group：C2 别名组独立于 B/C1，且不泛化连写楼层', () => {
  const c2 = mallGroup.searchMallAliasGroups('湖滨银泰in77 C2区', 'hangzhou');
  assert.deepEqual(c2, [[
    'in77C2区', '湖滨银泰in77C2区', 'in77 C2', 'in77 C2区', 'in77C2',
  ]]);
  assert.deepEqual(mallGroup.searchMallCompactAliases('湖滨银泰in77 C2区', 'hangzhou'), []);
  assert.deepEqual(mallGroup.searchMallAliasGroups('湖滨银泰in77 B区', 'hangzhou'), [[
    'in77B区', '湖滨银泰in77B区',
  ]]);
  assert.deepEqual(mallGroup.searchMallAliasGroups('湖滨银泰in77 C1区', 'hangzhou'), [[
    'in77C1区', '湖滨银泰in77C1区',
  ]]);
  assert.deepEqual(mallGroup.searchMallAliases('in77', 'hangzhou'), []);
});

test('in77 C2 别名与楼层搜索：双端命中 store-hz-019', async () => {
  const positives = [
    'in77C2区B1',
    'in77C2区 B1',
    'in77C2区 B1层',
    'in77C2区',
    'in77C2',
    'in77 C2',
    'in77 C2区',
    'in77 C2 三月兽',
    'in77 C2区 三月兽',
    'in77C2区三月兽',
    'in77 c2',
    'IN77 C2',
    'ｉｎ７７　Ｃ２区',
    'ｉｎ７７Ｃ２区',
    '杭州in77C2',
    '杭州in77C2区',
    '杭州in77C2区 B1',
    '杭州 in77 C2',
    '杭州in77 C2',
    '杭州in77C2区三月兽',
    '湖滨银泰in77 C2区',
    '湖滨银泰in77C2区',
    '湖滨银泰in77 C2区 B1',
    '湖滨银泰in77 C2区B1',
    '湖滨银泰in77 C2区B1层',
    '湖滨银泰in77C2区B1',
    '湖滨银泰in77 C2区 三月兽',
  ];
  for (const query of positives) {
    await assertDual(query, ['store-hz-019'], query);
  }
});

test('in77 分区隔离：C2 别名不串 B/C1，也不反向串区', async () => {
  const negatives = [
    'in77 C1区 高达',
    '湖滨银泰in77 C1区 高达',
    'in77 C2区 三丽鸥',
    '湖滨银泰in77 C2区 三丽鸥',
    '杭州in77 C2区 高达',
    '杭州in77C2区 三丽鸥',
    'in77C2区高达',
    'in77 B区 B1',
  ];
  for (const query of negatives) {
    await assertDual(query, [], query);
  }
  for (const [query, expected] of [
    ['in77 B区 1F', ['store-hz-006']],
    ['in77 B区 2F', ['store-hz-006']],
    ['湖滨银泰in77 B区 2F', ['store-hz-006']],
    ['in77 C1区 B1', ['store-hz-008']],
    ['in77C1区B1', ['store-hz-008']],
    ['湖滨银泰in77 C1区 B1', ['store-hz-008']],
  ]) {
    await assertDual(query, expected, query);
  }
});

test('in77 未指定分区时不默认 C2，返回 B/C1/C2 三家', async () => {
  const three = ['store-hz-006', 'store-hz-008', 'store-hz-019'];
  for (const query of ['in77', '湖滨银泰in77', '杭州 in77']) {
    await assertDual(query, three, query);
  }
});

test('C2 分区楼层保留完整原文，不与其他楼层合并', async () => {
  const hz19 = STORES.find((s) => s.id === 'store-hz-019');
  assert.equal(hz19.floor, 'C2区B1层');
  assert.deepEqual(floorOrder.floorGroupInfo(hz19.floor), {
    raw: 'C2区B1层',
    key: 'raw:C2区B1层',
    label: 'C2区B1层',
    mergeable: false,
  });
  assert.deepEqual(ArkData.floorGroupInfo('C2区B1层', [hz19.floor, 'B1层', 'C1区B1']), {
    key: 'raw:C2区B1层',
    label: 'C2区B1层',
  });
  assert.equal(ArkData.floorGroupInfo('C2区B1层').key, 'raw:C2区B1层');
});

test('导览别名 in77 C2 规范化到完整商场名，且不跨区', () => {
  const canonical = '湖滨银泰in77 C2区';
  for (const input of [
    'in77 C2',
    'in77 C2区',
    'in77C2区',
    'in77C2',
    '湖滨银泰in77 C2区',
    '湖滨银泰in77C2区',
    '杭州in77 C2',
    '杭州in77C2区',
  ]) {
    assert.equal(guideLink.resolveMallForCity('hangzhou', input), canonical, input);
    assert.equal(ArkData.canonicalGuideMall(input, STORES, 'hangzhou'), canonical, input);
    assert.equal(ArkData.canonicalGuideMallStatus(input, STORES, 'hangzhou'), 'ok', input);
  }
  for (const input of ['in77 C1区', 'in77 B区', 'in77']) {
    assert.equal(guideLink.resolveMallForCity('hangzhou', input), '', input);
    assert.equal(ArkData.canonicalGuideMall(input, STORES, 'hangzhou'), '', input);
  }
  assert.equal(guideLink.resolveMallForCity('hangzhou', 'in77C1区'), '湖滨银泰in77 C1区');
  assert.equal(guideLink.resolveMallForCity('hangzhou', '湖滨银泰in77 B区'), '湖滨银泰in77 B区');

  const share = guideLink.buildGuideShare('hangzhou', '杭州', 'in77 C2');
  assert.equal(share.ok, true);
  assert.equal(share.mall, canonical);
  assert.equal(share.title, 'arkmap 商场楼层导览：湖滨银泰in77 C2区（杭州）');
  assert.equal(
    share.path,
    '/pages/nearby/nearby?view=guide&city=hangzhou&mall=' + encodeURIComponent(canonical)
  );

  const route = guideLink.parseGuideRoute(share.path.replace(/^.*\?/, '?'));
  assert.equal(route.isGuide, true);
  assert.equal(route.city, 'hangzhou');
  assert.equal(route.mall, canonical);
  assert.equal(route.mallFallback, '');

  const built = guideLink.buildGuidePath('hangzhou', 'in77 C2');
  assert.ok(built.endsWith('mall=' + encodeURIComponent(canonical)));
});
