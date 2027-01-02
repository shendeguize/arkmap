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

const NEW_STORES = [
  {
    id: 'store-cq-009',
    city: 'chongqing',
    fullName: '三月兽重庆时代天街店',
    mall: '龙湖时代天街（A馆）',
    floor: 'A馆B1层',
    address: '重庆市渝中区长江路二路174号龙湖时代天街A馆B1层三月兽',
  },
  {
    id: 'store-hz-018',
    city: 'hangzhou',
    fullName: 'GOODSFUN森罗万象（杭州工联CC次元站店）',
    mall: '杭州工联CC次元站',
    floor: 'B2',
    address: '浙江省杭州市上城区延安路292号杭州工联CC次元站B2层',
  },
  {
    id: 'store-hz-019',
    city: 'hangzhou',
    fullName: '三月兽杭州IN77店',
    mall: '湖滨银泰in77 C2区',
    floor: 'C2区B1层',
    address: '杭州市上城区延安路258号湖滨银泰in77 C2区B1层三月兽',
  },
  {
    id: 'store-sz-013',
    city: 'shenzhen',
    fullName: '三月兽深圳怀德万象汇店',
    mall: '怀德万象汇',
    floor: '待确认（铺位B2008、AB249）',
    address: '深圳市宝安区福永街道怀德社区广深路福永段77号怀德广场B2008铺位号AB249',
  },
  {
    id: 'store-tj-003',
    city: 'tianjin',
    fullName: 'GOODSFUN森罗万象（天津南开大悦城店）',
    mall: '天津大悦城（南开大悦城）',
    floor: '北区5F（骑鹅星球）',
    address: '天津市南开区南门外大街天津大悦城北区5F骑鹅星球',
  },
  {
    id: 'store-zz-003',
    city: 'zhengzhou',
    fullName: 'GOODSFUN森罗万象（郑州大上海城店）',
    mall: '郑州大上海城',
    floor: '1F（绮丽街区A1）',
    address: '河南省郑州市管城区大上海城一层绮丽街区A1',
  },
];

const MARCH_BEAST_IDS = [
  'store-bj-001', 'store-bj-002', 'store-cq-007', 'store-cq-009', 'store-cs-003',
  'store-fz-202', 'store-gz-017', 'store-hz-019', 'store-nj-007', 'store-sh-001',
  'store-sh-028', 'store-sh-042', 'store-sh-048', 'store-su-002', 'store-sz-001',
  'store-sz-002', 'store-sz-013', 'store-wh-007', 'store-xa-006', 'store-xm-004', 'store-zz-001',
];

const GOODSFUN_IDS = [
  'store-cd-016', 'store-cq-008', 'store-gz-025', 'store-hz-018',
  'store-sh-074', 'store-tj-003', 'store-zz-003',
];

const CITY_COUNTS = {
  shanghai: 56, beijing: 18, shenzhen: 12, guangzhou: 15, chengdu: 6,
  hangzhou: 14, nanjing: 7, wuhan: 9, chongqing: 8, xian: 7,
  suzhou: 3, tianjin: 3, changsha: 6, zhengzhou: 3, qingdao: 3,
  jinan: 1, shenyang: 3, xiamen: 4, fuzhou: 3, kunming: 2,
};

test('全国公开快照与城市计数：183 公开 / 20 城 / 19 记录 / 8 盒，无 bj019', () => {
  const manifest = national.manifest();
  assert.deepEqual(manifest.counts, {
    boxes: 8, cities: 20, observations: 19, stores: 183, visible_stores: 183,
  });
  assert.equal(national.allStores().length, 183);
  assert.equal(BOXES.length, 8);
  assert.equal(national.allStores().some((s) => s.id === 'store-bj-019'), false);
  for (const [city, count] of Object.entries(CITY_COUNTS)) {
    const listed = national.listCities().find((c) => c.id === city);
    assert.equal(listed.count, count, city + ' listCities');
    assert.equal(national.city(city).cityPkg.stores.length, count, city + ' stores');
  }
  let observations = 0;
  for (const city of national.listCities()) {
    observations += (national.city(city.id).cityPkg.observations || []).length;
  }
  assert.equal(observations, 19);
});

test('上海快照计数：56 公开、16 待核、19 记录、8 盒', () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'miniprogram/data/manifest.json'), 'utf8'));
  assert.deepEqual(manifest.counts, {
    cities: 1, boxes: 8, observations: 19, stores: 56, visible_stores: 56,
  });
  const overview = JSON.parse(fs.readFileSync(path.join(ROOT, 'review/data/overview.json'), 'utf8'));
  assert.equal(overview.counts.visible_stores, 56);
  assert.equal(overview.counts.stores, 56);
  assert.equal(overview.counts.observations, 19);
  assert.equal(overview.counts.boxes, 8);
  assert.equal(overview.pending_store_count, 16);
  assert.equal(overview.visible_stores.length, 56);
  const pending = JSON.parse(fs.readFileSync(path.join(ROOT, 'review/data/pending.json'), 'utf8'));
  assert.equal(pending.stores.length, 16);
  const sh = national.city('shanghai').cityPkg;
  assert.equal(sh.stores.length, 56);
  assert.equal((sh.observations || []).length, 19);
  assert.equal(national.boxes().length, 8);
});

test('6 家新增门店字段、城市归属与两两去重：全名精确命中半端与全国', async () => {
  for (const item of NEW_STORES) {
    const mini = STORES.find((s) => s.id === item.id);
    assert.ok(mini, item.id);
    assert.equal(mini.name, item.fullName, item.id + ' mini name');
    assert.equal(mini.city, item.city, item.id + ' mini city');
    assert.equal(mini.mall, item.mall, item.id + ' mini mall');
    assert.equal(mini.floor, item.floor, item.id + ' mini floor');
    assert.equal(mini.address, item.address, item.id + ' mini address');
    assert.equal(mini.status, 'open', item.id + ' status');

    assert.deepEqual(miniNationalIds(item.fullName), [item.id], 'mini 全国 ' + item.fullName);
    assert.deepEqual(miniCityIds(item.city, item.fullName), [item.id], 'mini 本城 ' + item.fullName);
    assert.deepEqual(await webNationalIds(item.fullName), [item.id], 'web 全国 ' + item.fullName);
    assert.deepEqual(await webCityIds(item.city, item.fullName), [item.id], 'web 本城 ' + item.fullName);
  }

  const cq005 = STORES.find((s) => s.id === 'store-cq-005');
  const cq009 = STORES.find((s) => s.id === 'store-cq-009');
  assert.notEqual(cq005.name, cq009.name);
  assert.notEqual(cq005.floor, cq009.floor);
  assert.notEqual(cq005.address, cq009.address);
  assert.equal(cq005.mall, cq009.mall);
  const dLat = (cq005.latitude - cq009.latitude) * 111320;
  const dLng = (cq005.longitude - cq009.longitude) * 111320 * Math.cos((29.538 * Math.PI) / 180);
  assert.ok(Math.hypot(dLat, dLng) > 20, 'cq005 与 cq009 应为不同实体');
  assert.deepEqual(miniNationalIds('三丽鸥 重庆龙湖时代店'), ['store-cq-005']);
  assert.deepEqual(await webNationalIds('三丽鸥 重庆龙湖时代店'), ['store-cq-005']);

  const allIds = national.listCities().flatMap((city) => national.city(city.id).cityPkg.stores.map((s) => s.id));
  assert.equal(new Set(allIds).size, allIds.length, '全国门店 ID 唯一');
  assert.equal(new Set(NEW_STORES.map((s) => s.id)).size, NEW_STORES.length);
});

test('双端品牌名单：三月兽 21 店、GOODSFUN 7 店，含 6 家新店', async () => {
  for (const query of ['三月兽', '三月兽']) {
    assert.deepEqual(miniNationalIds(query), MARCH_BEAST_IDS, 'mini ' + query);
    assert.deepEqual(await webNationalIds(query), MARCH_BEAST_IDS, 'web 全国 ' + query);
  }
  for (const query of ['GOODSFUN', '森罗万象']) {
    assert.deepEqual(miniNationalIds(query), GOODSFUN_IDS, 'mini ' + query);
    assert.deepEqual(await webNationalIds(query), GOODSFUN_IDS, 'web 全国 ' + query);
  }
  assert.equal(MARCH_BEAST_IDS.length, 21);
  assert.equal(GOODSFUN_IDS.length, 7);
  for (const item of NEW_STORES) {
    if (item.fullName.startsWith('三月兽')) assert.ok(MARCH_BEAST_IDS.includes(item.id));
    if (item.fullName.startsWith('GOODSFUN')) assert.ok(GOODSFUN_IDS.includes(item.id));
  }
});

test('新增门店本城/全国检索与商场楼层词：仅真实门店命中', async () => {
  const cases = [
    ['chongqing', '龙湖时代天街（A馆）', ['store-cq-002', 'store-cq-005', 'store-cq-009']],
    ['chongqing', '龙湖时代天街 A馆', ['store-cq-002', 'store-cq-005', 'store-cq-009']],
    ['chongqing', '龙湖时代天街 A馆 B1', ['store-cq-009']],
    ['chongqing', '重庆时代天街 B1', ['store-cq-009']],
    ['hangzhou', '杭州工联CC次元站 B2', ['store-hz-007', 'store-hz-014', 'store-hz-018']],
    ['hangzhou', '杭州工联CC B2', ['store-hz-014', 'store-hz-018']],
    ['hangzhou', '湖滨银泰in77 C2区', ['store-hz-019']],
    ['hangzhou', '湖滨银泰in77 C2区 三月兽', ['store-hz-019']],
    ['tianjin', '南开大悦城 5F', ['store-tj-003']],
    ['tianjin', '天津大悦城 5F', []],
    ['zhengzhou', '郑州大上海城 1F', ['store-zz-003']],
    ['zhengzhou', '郑州大上海城', ['store-zz-003']],
  ];
  for (const [city, query, expected] of cases) {
    assert.deepEqual(miniCityIds(city, query), expected, 'mini 本城 ' + city + ' ' + query);
    assert.deepEqual(miniNationalIds(query), expected, 'mini 全国 ' + query);
    assert.deepEqual(await webCityIds(city, query), expected, 'web 本城 ' + city + ' ' + query);
    assert.deepEqual(await webNationalIds(query), expected, 'web 全国 ' + query);
  }
});

test('楼层不确定：深圳 store-sz-013 原文保留，检索与导览双端一致且不误报 B1/B2', async () => {
  const sz = STORES.find((s) => s.id === 'store-sz-013');
  assert.equal(sz.floor, '待确认（铺位B2008、AB249）');
  assert.equal(sz.mall, '怀德万象汇');
  assert.equal(floorOrder.floorGroupInfo(sz.floor).mergeable, false);
  assert.equal(floorOrder.floorGroupInfo(sz.floor).label, '待确认（铺位B2008、AB249）');
  assert.equal(ArkData.floorGroupInfo(sz.floor).label, '待确认（铺位B2008、AB249）');
  assert.equal(ArkData.floorGroupInfo(sz.floor).key, 'raw:待确认（铺位B2008、AB249）');

  const positives = [
    '怀德万象汇',
    '怀德万象汇 待确认',
    '怀德万象汇 待确认（铺位B2008、AB249）',
    '待确认（铺位B2008、AB249）',
    '铺位B2008',
  ];
  for (const query of positives) {
    assert.deepEqual(miniNationalIds(query), ['store-sz-013'], 'mini 全国 ' + query);
    assert.deepEqual(miniCityIds('shenzhen', query), ['store-sz-013'], 'mini 本城 ' + query);
    assert.deepEqual(await webNationalIds(query), ['store-sz-013'], 'web 全国 ' + query);
    assert.deepEqual(await webCityIds('shenzhen', query), ['store-sz-013'], 'web 本城 ' + query);
  }
  const negatives = ['怀德万象汇 B1', '怀德万象汇 B2', '怀德广场 B1', '怀德万象汇 B1层', '怀德万象汇 2层'];
  for (const query of negatives) {
    assert.deepEqual(miniNationalIds(query), [], 'mini 全国 ' + query);
    assert.deepEqual(miniCityIds('shenzhen', query), [], 'mini 本城 ' + query);
    assert.deepEqual(await webNationalIds(query), [], 'web 全国 ' + query);
    assert.deepEqual(await webCityIds('shenzhen', query), [], 'web 本城 ' + query);
  }
});

test('全国双端搜索与收藏范围：新店可按城市与商场稳定返回', async () => {
  assert.deepEqual(miniCityIds('hangzhou', 'GOODSFUN森罗万象（杭州工联CC次元站店）'), ['store-hz-018']);
  assert.deepEqual(await webCityIds('hangzhou', 'GOODSFUN森罗万象（杭州工联CC次元站店）'), ['store-hz-018']);
  assert.deepEqual(miniCityIds('tianjin', 'GOODSFUN森罗万象（天津南开大悦城店）'), ['store-tj-003']);
  assert.deepEqual(await webCityIds('tianjin', 'GOODSFUN森罗万象（天津南开大悦城店）'), ['store-tj-003']);
  assert.deepEqual(miniCityIds('zhengzhou', 'GOODSFUN森罗万象（郑州大上海城店）'), ['store-zz-003']);
  assert.deepEqual(await webCityIds('zhengzhou', 'GOODSFUN森罗万象（郑州大上海城店）'), ['store-zz-003']);
  assert.deepEqual(miniCityIds('chongqing', '三月兽重庆时代天街店'), ['store-cq-009']);
  assert.deepEqual(await webCityIds('chongqing', '三月兽重庆时代天街店'), ['store-cq-009']);
  assert.deepEqual(miniCityIds('hangzhou', '三月兽杭州IN77店'), ['store-hz-019']);
  assert.deepEqual(await webCityIds('hangzhou', '三月兽杭州IN77店'), ['store-hz-019']);
  assert.deepEqual(miniCityIds('shenzhen', '三月兽深圳怀德万象汇店'), ['store-sz-013']);
  assert.deepEqual(await webCityIds('shenzhen', '三月兽深圳怀德万象汇店'), ['store-sz-013']);
});
