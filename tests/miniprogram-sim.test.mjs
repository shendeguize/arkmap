import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  clearMiniCache,
  createWxMock,
  flush,
  loadBundled,
  loadMiniModule,
  loadPage,
  makeBundledRequest,
} from './helpers/miniprogram-harness.mjs';

const bundled = loadBundled();
const EXPECTED_STORES = bundled.cities.shanghai.store_count;
const EXPECTED_BOXES = bundled.catalog.boxes.length;
const EXPECTED_OBSERVATIONS = bundled.cities.shanghai.observation_count;

function uniqueCoordCount(stores) {
  return new Set(stores.map((s) => `${s.latitude},${s.longitude}`)).size;
}

test('小程序模拟：附近页加载门店、按等级/核实排序、标记点击跳转详情', async () => {
  const mock = createWxMock({});
  const { page, calls } = loadPage('pages/nearby/nearby.js', { wxMock: mock });
  page.onLoad();
  await flush(3);
  assert.equal(page.data.loading, false);
  assert.equal(page.data.cityName, '上海');
  assert.equal(page.data.stores.length, EXPECTED_STORES);
  assert.equal(page.data.markers.length, uniqueCoordCount(page.data.stores));
  assert.equal(page.data.markerGroups.length, page.data.markers.length);
  assert.equal(page.data.visibleCount, EXPECTED_STORES);
  assert.equal(page.data.totalCount, EXPECTED_STORES);

  // 无定位版：页面不再提供定位/距离能力，也不调用位置接口
  assert.equal(typeof page.locate, 'undefined');
  assert.equal(typeof page.setRadiusFilter, 'undefined');
  assert.equal(page.data.hasLocation, undefined);
  assert.equal(page.data.locationState, undefined);
  assert.equal(calls.getLocation.length, 0);
  assert.equal(calls.chooseLocation.length, 0);
  assert.ok(page.data.stores.every((s) => s.distance === undefined));
  assert.ok(page.data.mallFilters.length > 1, '应按门店商圈生成手选筛选项');

  const rank = { main: 0, many: 1, some: 2, formerly: 3, unknown: 4, none: 5 };
  const weights = page.data.stores.map((s) => rank[s.arknights_level] ?? 9);
  assert.deepEqual(weights, [...weights].sort((a, b) => a - b), '门店应按方舟相关度排序');
  assert.ok(['main', 'many'].includes(page.data.stores[0].arknights_level));
  assert.ok(page.data.stores.every((s) => s.verifyDateText && typeof s.trusted === 'boolean'));

  const firstMarkerStore = page.data.markerStores[0];
  assert.equal(firstMarkerStore.id, page.data.stores[0].id);
  assert.equal(page.data.markers[0].title, page.data.markerGroups[0].title);
  const singleIndex = page.data.markerGroups.findIndex((g) => g.count === 1);
  const singleStore = page.data.markerGroups[singleIndex].stores[0];
  page.onMarkerTap({ markerId: singleIndex });
  assert.equal(calls.navigateTo.length, 1);
  assert.match(calls.navigateTo[0].url, /^\/pages\/store\/store\?id=store-sh-/);
  assert.ok(calls.navigateTo[0].url.includes(singleStore.id));

  page.openStore({ currentTarget: { dataset: { id: 'store-sh-002' } } });
  assert.match(calls.navigateTo[1].url, /store-sh-002/);
  page.goCities();
  assert.equal(calls.navigateTo[2].url, '/pages/cities/cities');
  page.goSearch();
  assert.equal(calls.switchTab[0].url, '/pages/search/search');
});

test('小程序模拟：附近页无定位入口与距离文案，保留商圈手选与时效提示', () => {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const wxml = fs.readFileSync(path.join(root, 'miniprogram/pages/nearby/nearby.wxml'), 'utf8');
  const js = fs.readFileSync(path.join(root, 'miniprogram/pages/nearby/nearby.js'), 'utf8');
  const appJson = JSON.parse(fs.readFileSync(path.join(root, 'miniprogram/app.json'), 'utf8'));
  assert.doesNotMatch(
    wxml,
    /locate-hint|locate-row|使用我的位置|重新定位|取消定位|radius|距离|show-location|仅用于在本机/
  );
  assert.doesNotMatch(
    js,
    /wx\.getLocation|wx\.chooseLocation|lastLocation|locationState|hasLocation|radiusFilter|setRadiusFilter|locate\s*\(/
  );
  assert.equal(appJson.permission, undefined);
  assert.equal(appJson.requiredPrivateInfos, undefined);
  assert.match(wxml, /mallFilters/);
  assert.match(wxml, /bindtap="setMallFilter"/);
  assert.match(wxml, /非实时库存/);
  assert.match(wxml, /到店前请先确认/);
  assert.match(wxml, /多来源或已核实/);
  assert.match(wxml, /当前城市暂无门店/);
  assert.match(wxml, /没有符合当前筛选的门店/);
  assert.match(wxml, /清除筛选/);
});

test('小程序模拟：无定位数据时仍可按商圈手选筛选并进入城市列表', async () => {
  const mock = createWxMock({});
  const { page, calls } = loadPage('pages/nearby/nearby.js', { wxMock: mock });
  page.onLoad();
  await flush(3);
  assert.equal(page.data.mallFilter, 'all');
  const mall = page.data.mallFilters[1].value;
  page.setMallFilter({ currentTarget: { dataset: { value: mall } } });
  assert.equal(page.data.mallFilter, mall);
  assert.ok(page.data.stores.length > 0 && page.data.stores.length < EXPECTED_STORES);
  assert.ok(page.data.stores.every((s) => s.mall === mall));
  assert.equal(page.data.visibleCount, page.data.stores.length);
  assert.equal(page.data.markers.length, uniqueCoordCount(page.data.stores));
  assert.equal(page.data.totalCount, EXPECTED_STORES);
  assert.equal(calls.getLocation.length, 0);
  page.goCities();
  assert.equal(calls.navigateTo[0].url, '/pages/cities/cities');
});

test('小程序模拟：商圈筛选项去重自门店数据，忽略无效/重复选择并可恢复全部', async () => {
  const { page } = loadPage('pages/nearby/nearby.js', { wxMock: createWxMock({}) });
  page.onLoad();
  await flush(3);
  assert.deepEqual(page.data.mallFilters[0], { value: 'all', label: '全部商圈' });
  const values = page.data.mallFilters.slice(1).map((item) => item.value);
  assert.equal(new Set(values).size, values.length, '商圈选项应去重');
  // 从独立 bundled 门店夹具读取原始商场顺序；仅对上海龙之梦旧写法做显式转换
  const LONGEMONT_UNIFIED = '上海龙之梦购物中心（龙之梦城市生活中心）';
  const LONGEMONT_LEGACY = '龙之梦城市生活中心（上海龙之梦购物中心）';
  const rawShanghaiMalls = bundled.cities.shanghai.stores.map((s) => s.mall).filter(Boolean);
  assert.ok(rawShanghaiMalls.includes(LONGEMONT_UNIFIED));
  assert.ok(rawShanghaiMalls.includes(LONGEMONT_LEGACY));
  const expectedMalls = [
    ...new Set(
      rawShanghaiMalls.map((mall) => (mall === LONGEMONT_LEGACY ? LONGEMONT_UNIFIED : mall))
    ),
  ];
  assert.deepEqual(values, expectedMalls);

  // 合并后龙之梦两店齐全，且原卡片保留各自原始商场名
  page.setMallFilter({ currentTarget: { dataset: { value: LONGEMONT_UNIFIED } } });
  assert.deepEqual(page.data.stores.map((s) => s.id).sort(), ['store-sh-066', 'store-sh-070']);
  assert.equal(page.data.visibleCount, 2);
  const rawById = Object.fromEntries(bundled.cities.shanghai.stores.map((s) => [s.id, s]));
  const cardsById = Object.fromEntries(page.data.stores.map((s) => [s.id, s]));
  for (const id of ['store-sh-066', 'store-sh-070']) {
    assert.equal(cardsById[id].mall, rawById[id].mall, '原卡片商场名不变：' + id);
    assert.equal(cardsById[id].address, rawById[id].address, '原卡片地址不变：' + id);
  }
  page.setMallFilter({ currentTarget: { dataset: { value: 'all' } } });
  assert.equal(page.data.mallFilter, 'all');

  const mall = values[values.length - 1];
  page.setMallFilter({ currentTarget: { dataset: { value: mall } } });
  assert.ok(page.data.stores.every((s) => s.mall === mall));
  const before = page.data.stores.length;
  page.setMallFilter({ currentTarget: { dataset: { value: mall } } });
  assert.equal(page.data.stores.length, before, '重复选择同一商圈不应改变结果');
  page.setMallFilter({ currentTarget: { dataset: {} } });
  assert.equal(page.data.mallFilter, mall, '无效商圈值应被忽略');
  page.setMallFilter({ currentTarget: { dataset: { value: 'all' } } });
  assert.equal(page.data.mallFilter, 'all');
  assert.equal(page.data.stores.length, EXPECTED_STORES);
});

test('小程序模拟：等级筛选按相关度生效并忽略无效/重复选择', async () => {
  const { page } = loadPage('pages/nearby/nearby.js', { wxMock: createWxMock({}) });
  page.onLoad();
  await flush(3);
  page.setLevelFilter({ currentTarget: { dataset: { value: 'main-many' } } });
  const mainMany = page.data.stores.length;
  assert.ok(mainMany > 0);
  assert.ok(page.data.stores.every((s) => ['main', 'many'].includes(s.arknights_level)));
  page.setLevelFilter({ currentTarget: { dataset: { value: 'some-plus' } } });
  const somePlus = page.data.stores.length;
  assert.ok(somePlus > mainMany);
  assert.ok(page.data.stores.every((s) => ['some', 'many', 'main'].includes(s.arknights_level)));
  page.setLevelFilter({ currentTarget: { dataset: { value: 'some-plus' } } });
  assert.equal(page.data.stores.length, somePlus);
  page.setLevelFilter({ currentTarget: { dataset: {} } });
  assert.equal(page.data.levelFilter, 'some-plus');
  page.setLevelFilter({ currentTarget: { dataset: { value: 'all' } } });
  assert.equal(page.data.stores.length, EXPECTED_STORES);
});

test('小程序模拟：商圈/等级/已核实组合筛选后清除筛选恢复全部', async () => {
  const { page } = loadPage('pages/nearby/nearby.js', { wxMock: createWxMock({}) });
  page.onLoad();
  await flush(3);
  const mall = page.data.mallFilters.slice(1).find((item) =>
    page.allStores.some(
      (s) => s.mall === item.value && ['some', 'many', 'main'].includes(s.arknights_level)
    )
  ).value;
  page.setMallFilter({ currentTarget: { dataset: { value: mall } } });
  page.setLevelFilter({ currentTarget: { dataset: { value: 'some-plus' } } });
  const combined = page.data.stores.length;
  assert.ok(combined > 0);
  assert.ok(
    page.data.stores.every((s) => s.mall === mall && ['some', 'many', 'main'].includes(s.arknights_level))
  );
  page.toggleVerifyFilter();
  assert.equal(page.data.verifyFilter, 'verified');
  assert.ok(page.data.stores.every((s) => s.trusted));
  assert.ok(page.data.stores.length <= combined);
  page.clearFilters();
  assert.equal(page.data.mallFilter, 'all');
  assert.equal(page.data.levelFilter, 'all');
  assert.equal(page.data.verifyFilter, 'all');
  assert.equal(page.data.stores.length, EXPECTED_STORES);
});

test('小程序模拟：同城回页与下拉刷新保留筛选，切换城市后重置并重建商圈选项', async () => {
  const { page, calls, app } = loadPage('pages/nearby/nearby.js', { wxMock: createWxMock({}) });
  page.onLoad();
  await flush(3);
  const mall = page.data.mallFilters[1].value;
  page.setMallFilter({ currentTarget: { dataset: { value: mall } } });
  page.setLevelFilter({ currentTarget: { dataset: { value: 'some-plus' } } });
  const filteredCount = page.data.stores.length;
  page.onShow();
  await flush(3);
  assert.equal(page.data.mallFilter, mall, '同城 onShow 应保留商圈筛选');
  assert.equal(page.data.levelFilter, 'some-plus');
  assert.equal(page.data.stores.length, filteredCount);
  await page.onPullDownRefresh();
  assert.equal(calls.stopPullDownRefresh, 1);
  assert.equal(page.data.mallFilter, mall, '同城下拉刷新应保留商圈筛选');
  assert.equal(page.data.levelFilter, 'some-plus');
  assert.equal(page.data.stores.length, filteredCount);

  page.city = 'beijing';
  app.globalData.city = 'shanghai';
  page.onShow();
  await flush(3);
  assert.equal(page.data.mallFilter, 'all', '切换城市后应重置商圈筛选');
  assert.equal(page.data.levelFilter, 'all');
  assert.equal(page.data.verifyFilter, 'all');
  assert.equal(page.data.stores.length, EXPECTED_STORES);
  assert.equal(page.data.mallFilters[0].value, 'all');
});

test('小程序模拟：筛选无结果时展示空态并保留地图中心回退，清除筛选恢复', async () => {
  const { page } = loadPage('pages/nearby/nearby.js', { wxMock: createWxMock({}) });
  page.onLoad();
  await flush(3);
  page.setMallFilter({ currentTarget: { dataset: { value: '不存在的商圈' } } });
  assert.equal(page.data.stores.length, 0);
  assert.equal(page.data.markers.length, 0);
  assert.equal(page.data.visibleCount, 0);
  assert.equal(page.data.totalCount, EXPECTED_STORES);
  assert.deepEqual(page.data.mapCenter, page.cityCenter(page.allStores));
  page.clearFilters();
  assert.equal(page.data.mallFilter, 'all');
  assert.equal(page.data.stores.length, EXPECTED_STORES);
  assert.equal(page.data.markers.length, Math.min(uniqueCoordCount(page.data.stores), 50));
});

test('小程序模拟：商圈筛选后地图中心与标记随结果同步', async () => {
  const { page } = loadPage('pages/nearby/nearby.js', { wxMock: createWxMock({}) });
  page.onLoad();
  await flush(3);
  const mall = page.data.mallFilters[1].value;
  page.setMallFilter({ currentTarget: { dataset: { value: mall } } });
  assert.ok(page.data.stores.length > 0);
  assert.equal(page.data.markers.length, uniqueCoordCount(page.data.stores));
  const expectedFirstIds = [];
  const seen = new Set();
  for (const store of page.data.stores) {
    const key = `${store.latitude},${store.longitude}`;
    if (!seen.has(key)) {
      seen.add(key);
      expectedFirstIds.push(store.id);
    }
  }
  assert.deepEqual(page.data.markerStores.map((s) => s.id), expectedFirstIds);
  const center = page.cityCenter(page.data.stores);
  assert.ok(Math.abs(page.data.mapCenter.lat - center.lat) < 1e-9);
  assert.ok(Math.abs(page.data.mapCenter.lng - center.lng) < 1e-9);
  page.clearFilters();
  const allCenter = page.cityCenter(page.data.stores);
  assert.ok(Math.abs(page.data.mapCenter.lat - allCenter.lat) < 1e-9);
  assert.equal(page.data.markers.length, Math.min(uniqueCoordCount(page.data.stores), 50));
});

test('小程序模拟：标记最多 50 个且按筛选排序映射到门店', async () => {
  const { page, calls } = loadPage('pages/nearby/nearby.js', { wxMock: createWxMock({}) });
  page.onLoad();
  await flush(3);
  const sample = page.allStores[0];
  const many = [];
  for (let i = 0; i < 60; i++) {
    many.push({
      ...sample,
      id: 'many-' + String(i).padStart(2, '0'),
      name: '测试店 ' + i,
      mall: i % 2 === 0 ? '甲商场' : '乙商场',
      arknights_level: i < 10 ? 'main' : i < 40 ? 'many' : 'some',
      verification: 'corroborated',
      trusted: true,
      last_verified_at: '2026-12-26',
      latitude: 31 + i * 0.01,
      longitude: 121 + i * 0.01,
    });
  }
  page.allStores = many;
  page.setData({ mallFilter: 'all', levelFilter: 'all', verifyFilter: 'all' }, () => page.applyFilters());
  assert.equal(page.data.stores.length, 60);
  assert.equal(page.data.markers.length, 50);
  assert.equal(page.data.markerStores.length, 50);
  assert.deepEqual(page.data.markers.map((m) => m.id), Array.from({ length: 50 }, (_, i) => i));
  assert.deepEqual(
    page.data.markerStores.map((s) => s.id),
    page.data.stores.slice(0, 50).map((s) => s.id)
  );
  assert.equal(page.data.markers[49].title, page.data.stores[49].name);
  page.onMarkerTap({ markerId: 49 });
  assert.ok(calls.navigateTo[0].url.includes(page.data.stores[49].id));
});

test('小程序模拟：门店按相关度、核实级别与最近核对时间稳定排序', async () => {
  const { page } = loadPage('pages/nearby/nearby.js', { wxMock: createWxMock({}) });
  page.onLoad();
  await flush(3);
  const sample = page.allStores[0];
  const make = (id, arknights_level, verification, last_verified_at) => ({
    ...sample,
    id,
    name: id,
    mall: '测试商圈',
    arknights_level,
    verification,
    trusted: ['reviewed', 'published', 'corroborated'].includes(verification),
    last_verified_at,
  });
  page.allStores = [
    make('a', 'main', 'dormant', '2026-01-01'),
    make('b', 'many', 'reviewed', '2026-01-01'),
    make('c', 'many', 'published', '2026-02-01'),
    make('d', 'some', 'reviewed', '2026-03-01'),
    make('e', 'some', 'corroborated', '2026-03-01'),
    make('f', 'some', 'corroborated', '2026-04-01'),
    make('g', 'unknown', 'reviewed', '2026-01-01'),
  ];
  page.setData({ mallFilter: 'all', levelFilter: 'all', verifyFilter: 'all' }, () => page.applyFilters());
  assert.deepEqual(page.data.stores.map((s) => s.id), ['a', 'c', 'b', 'd', 'f', 'e', 'g']);
});

test('小程序模拟：城市无门店时展示空态且商圈筛选仅保留全部', async () => {
  const { page } = loadPage('pages/nearby/nearby.js', {
    wxMock: createWxMock({}),
    config: { dataBaseUrl: '' },
  });
  const data = loadMiniModule('utils/data.js');
  const original = data.loadCityData;
  data.loadCityData = async () => ({
    cityPkg: { city_name: '测试空城', stores: [], updated_at: '2026-12-26T00:00:00Z' },
    manifest: { version: 'test-empty', generated_at: '2026-12-26T00:00:00Z' },
    source: 'bundled',
    stale: false,
  });
  try {
    page.onLoad();
    await flush(3);
    assert.equal(page.data.loading, false);
    assert.equal(page.data.error, '');
    assert.equal(page.data.cityName, '测试空城');
    assert.equal(page.data.totalCount, 0);
    assert.equal(page.data.visibleCount, 0);
    assert.equal(page.data.stores.length, 0);
    assert.equal(page.data.markers.length, 0);
    assert.deepEqual(page.data.mallFilters, [{ value: 'all', label: '全部商圈' }]);
    assert.deepEqual(page.data.mapCenter, { lat: 31.2304, lng: 121.4737 });
    assert.equal(page.data.updatedAt, '2026-12-26');
  } finally {
    data.loadCityData = original;
  }
});

test('小程序模拟：附近页“已核实”筛选只保留可信门店，再次点击或清除筛选恢复全部', async () => {
  const { page } = loadPage('pages/nearby/nearby.js', {
    wxMock: createWxMock({}),
    config: { dataBaseUrl: '' },
  });
  page.onLoad();
  await flush(3);
  const sample = page.allStores[0];
  page.allStores = [
    { ...sample, id: 'trusted-1', verification: 'corroborated', trusted: true },
    { ...sample, id: 'single-1', verification: 'community-reported', trusted: false },
  ];
  page.setData({ verifyFilter: 'all' }, () => page.applyFilters());
  page.toggleVerifyFilter();
  assert.equal(page.data.verifyFilter, 'verified');
  assert.deepEqual(page.data.stores.map((s) => s.id), ['trusted-1']);
  page.toggleVerifyFilter();
  assert.equal(page.data.verifyFilter, 'all');
  assert.equal(page.data.stores.length, 2);

  page.toggleVerifyFilter();
  page.clearFilters();
  assert.equal(page.data.verifyFilter, 'all');
  assert.equal(page.data.stores.length, 2);
});

test('小程序模拟：城市选择保存当前城市并回到附近页', async () => {
  const { page, calls, storage } = loadPage('pages/cities/cities.js');
  page.onLoad();
  await flush(3);
  assert.equal(page.data.cities.length, 1);
  assert.equal(page.data.cities[0].name, '上海');
  assert.equal(page.data.cities[0].storeCount, EXPECTED_STORES);
  page.chooseCity({ currentTarget: { dataset: { city: 'shanghai' } } });
  assert.equal(storage.get('arkmap:currentCity'), 'shanghai');
  assert.equal(calls.switchTab[0].url, '/pages/nearby/nearby');
});

test('小程序模拟：门店详情展示来源/目击/盒号，支持导航与盒号搜索', async () => {
  const mock = createWxMock({});
  const { page, calls, storage } = loadPage('pages/store/store.js', { wxMock: mock });
  page.onLoad({ id: 'store-sh-001' });
  await flush(4);
  assert.equal(page.data.loading, false);
  assert.ok(page.data.store.name.includes('三月兽'));
  assert.ok(page.data.observations.length >= 2);
  assert.ok(page.data.sources.length >= 2);
  assert.equal(page.data.boxes.length, 0, '001 已解除品牌公告 52.0 分店关联');

  page.openLocation();
  assert.equal(calls.openLocation.length, 1);
  assert.equal(calls.openLocation[0].latitude, page.data.store.latitude);
  assert.equal(calls.openLocation[0].longitude, page.data.store.longitude);

  page.copyAddress();
  assert.equal(calls.setClipboardData[0].data, page.data.store.address);

  page.submitObservation();
  assert.match(calls.navigateTo[0].url, /type=observation/);
  page.submitCorrection();
  assert.match(calls.navigateTo[1].url, /type=update/);

  // 真实商品盒号 54.0（051）：详情展示盒号并支持 openBox 跳转搜索页
  const mock54 = createWxMock({});
  const { page: page54, calls: calls54, storage: storage54 } = loadPage('pages/store/store.js', { wxMock: mock54 });
  page54.onLoad({ id: 'store-sh-051' });
  await flush(4);
  assert.equal(page54.data.boxes.length, 1);
  assert.equal(page54.data.boxes[0].box_no, '54.0');
  page54.openBox({ currentTarget: { dataset: { boxno: '54.0' } } });
  assert.equal(storage54.get('arkmap:searchQuery'), '54.0');
  assert.equal(calls54.switchTab.length, 1);
  assert.equal(calls54.switchTab[0].url, '/pages/search/search');
  // 目标搜索页读取 searchQuery 后进入盒号模式并命中 54.0
  const { page: search54 } = loadPage('pages/search/search.js', { wxMock: mock54 });
  search54.onLoad();
  await flush(4);
  search54.onShow();
  assert.equal(search54.data.mode, 'box');
  assert.equal(search54.data.query, '54.0');
  assert.equal(search54.data.boxes.length, 1);
  assert.equal(search54.data.boxes[0].id, 'box-pass-54');
});

test('小程序模拟：搜索页按门店与盒号搜索并关联门店', async () => {
  const mock = createWxMock({});
  const { page, calls } = loadPage('pages/search/search.js', { wxMock: mock });
  page.onLoad();
  await flush(4);
  assert.equal(page.data.allStores.length, EXPECTED_STORES);
  assert.equal(page.data.allBoxes.length, EXPECTED_BOXES);
  assert.equal(page.data.stores.length, EXPECTED_STORES);

  page.onInput({ detail: { value: '百联ZX' } });
  assert.ok(page.data.stores.length >= 6);
  assert.ok(page.data.stores.every((s) => s.mall.includes('百联ZX') || s.address.includes('百联')));

  page.switchMode({ currentTarget: { dataset: { mode: 'box' } } });
  page.onInput({ detail: { value: '54.0' } });
  assert.equal(page.data.boxes.length, 1);
  page.selectBox({ currentTarget: { dataset: { id: 'box-pass-54' } } });
  assert.equal(page.data.selectedBox.id, 'box-pass-54');
  assert.ok(page.data.boxStores.some((s) => s.id === 'store-sh-051'));

  page.openStore({ currentTarget: { dataset: { id: 'store-sh-051' } } });
  assert.match(calls.navigateTo[0].url, /store-sh-051/);
  const recent = mock.storage.get('arkmap:recentSearches');
  assert.ok(Array.isArray(recent) && recent.includes('54.0'));
});

test('小程序模拟：搜索页最近搜索记录与快捷复用', async () => {
  const mock = createWxMock({
    storage: { 'arkmap:recentSearches': ['百联ZX', '52.0'] },
  });
  const { page } = loadPage('pages/search/search.js', { wxMock: mock });
  page.onLoad();
  await flush(4);
  assert.deepEqual(page.data.recentSearches, ['百联ZX', '52.0']);
  page.useRecent({ currentTarget: { dataset: { query: '百联ZX' } } });
  assert.equal(page.data.query, '百联ZX');
  assert.ok(page.data.stores.length >= 6);
  page.clearRecent();
  assert.deepEqual(page.data.recentSearches, []);
});

test('小程序模拟：投稿页无选点/坐标输入，仅填地址即可校验，未配置云环境时保留表单并提示稍后重试', async () => {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const wxml = fs.readFileSync(path.join(root, 'miniprogram/pages/submit/submit.wxml'), 'utf8');
  const js = fs.readFileSync(path.join(root, 'miniprogram/pages/submit/submit.js'), 'utf8');
  assert.doesNotMatch(wxml, /chooseLocation|手动填写坐标|输入坐标|data-field="latitude"|data-field="longitude"/);
  assert.doesNotMatch(js, /wx\.chooseLocation|chooseLocation\s*\(/);
  assert.match(wxml, /data-field="name"/);
  assert.match(wxml, /data-field="address"/);
  assert.match(js, /无需填写坐标/);

  const mock = createWxMock({});
  const { page, calls } = loadPage('pages/submit/submit.js', {
    wxMock: mock,
    config: { cloudEnv: '' },
  });
  page.onLoad({ type: 'new-store' });
  await flush(2);
  assert.equal(page.data.cloudConfigured, false);
  assert.equal(page.data.form.latitude, '');
  assert.equal(page.data.form.longitude, '');
  assert.equal(typeof page.chooseLocation, 'undefined');

  const errors = page.validate();
  assert.ok(errors.includes('请填写门店名称'));
  assert.ok(errors.includes('请填写地址'));
  await page.submit();
  assert.ok(calls.showModal.some((m) => m.title === '还需要补充'));
  assert.ok(page.data.errors.length > 0);

  page.onFieldInput({ currentTarget: { dataset: { field: 'name' } }, detail: { value: '模拟谷店' } });
  assert.deepEqual(page.data.errors, []);
  page.onFieldInput({ currentTarget: { dataset: { field: 'mall' } }, detail: { value: '模拟商场' } });
  page.onFieldInput({ currentTarget: { dataset: { field: 'floor' } }, detail: { value: '2F' } });
  page.onFieldInput({
    currentTarget: { dataset: { field: 'address' } },
    detail: { value: '上海市黄浦区模拟路 1 号' },
  });
  page.onProductsChange({ detail: { value: ['official_goods', 'pass'] } });
  page.onFieldInput({
    currentTarget: { dataset: { field: 'source_url' } },
    detail: { value: 'https://example.com/mini-sim' },
  });
  page.onPrivacyChange({ detail: { value: ['ack'] } });
  assert.deepEqual(page.validate(), [], '不填写经纬度也应通过本地校验');
  assert.equal(calls.getLocation.length, 0);
  assert.equal(calls.chooseLocation.length, 0);

  await page.submit();
  await flush(2);
  const fallbackModal = calls.showModal.find((m) => m.title === '投稿服务暂不可用');
  assert.ok(fallbackModal);
  assert.match(fallbackModal.content, /稍后重试/);
  assert.equal(calls.setClipboardData.length, 0);
  assert.equal(page.data.form.name, '模拟谷店');
  assert.equal(page.data.form.address, '上海市黄浦区模拟路 1 号');
  assert.equal(page.data.form.source_url, 'https://example.com/mini-sim');
  assert.equal(page.data.form.privacy_ack, true);
  assert.equal(page.data.form.latitude, '');
  assert.equal(page.data.form.longitude, '');
  assert.equal(page.data.submitting, false);
});

test('小程序模拟：配置云环境后投稿调用 submitStoreIssue 云函数且不伪造坐标', async () => {
  const mock = createWxMock({
    cloudResult: { ok: true, issue_number: 77 },
  });
  const { page, calls } = loadPage('pages/submit/submit.js', {
    wxMock: mock,
    config: { cloudEnv: 'test-env' },
  });
  page.onLoad({ type: 'new-store' });
  await flush(2);
  assert.equal(page.data.cloudConfigured, true);
  page.onFieldInput({ currentTarget: { dataset: { field: 'name' } }, detail: { value: '云函数模拟谷店' } });
  page.onFieldInput({
    currentTarget: { dataset: { field: 'address' } },
    detail: { value: '上海市黄浦区模拟路 2 号' },
  });
  page.onFieldInput({
    currentTarget: { dataset: { field: 'source_url' } },
    detail: { value: 'https://example.com/mini-cloud' },
  });
  page.onPrivacyChange({ detail: { value: ['ack'] } });
  await page.submit();
  await flush(3);
  const init = calls.cloud.find((c) => c.type === 'init');
  const call = calls.cloud.find((c) => c.type === 'callFunction');
  assert.ok(init && init.opts.env === 'test-env');
  assert.equal(call.opts.name, 'submitStoreIssue');
  assert.equal(call.opts.data.name, '云函数模拟谷店');
  assert.equal(call.opts.data.address, '上海市黄浦区模拟路 2 号');
  assert.equal(call.opts.data.privacy_ack, true);
  assert.equal(call.opts.data.latitude, undefined, '不得伪造纬度');
  assert.equal(call.opts.data.longitude, undefined, '不得伪造经度');
  assert.equal(call.opts.data.coordinate_precision, undefined, '无坐标时不应携带精度');
  assert.equal(calls.getLocation.length, 0);
  assert.equal(calls.chooseLocation.length, 0);
  assert.equal(page.data.submitting, false);
  assert.equal(page.data.form.name, '');
  assert.equal(page.data.form.address, '');
  const okModal = calls.showModal.find((m) => m.title === '提交成功');
  assert.ok(okModal);
  assert.equal(okModal.content, '投稿编号：#77');
});

test('小程序模拟：来源页统计正确，关于页展示必要入口与说明', async () => {
  const sources = loadPage('pages/sources/sources.js');
  sources.page.onLoad();
  await flush(3);
  assert.equal(sources.page.data.storeCount, EXPECTED_STORES);
  assert.equal(sources.page.data.observationCount, EXPECTED_OBSERVATIONS);
  assert.equal(
    sources.page.data.freshness.recent +
      sources.page.data.freshness.recentIntel +
      sources.page.data.freshness.confirmBeforeVisit +
      sources.page.data.freshness.historical,
    EXPECTED_OBSERVATIONS
  );
  assert.equal(
    sources.page.data.precision.store +
      sources.page.data.precision.mall +
      sources.page.data.precision.area,
    EXPECTED_STORES
  );
  assert.equal(sources.page.data.showMore, false);
  sources.page.toggleMore();
  assert.equal(sources.page.data.showMore, true);
  assert.equal(sources.page.data.version, undefined);
  assert.equal(sources.page.data.generatedAt, undefined);
  assert.equal(sources.page.data.source, undefined);

  const aboutMock = createWxMock({});
  const about = loadPage('pages/about/about.js', { wxMock: aboutMock });
  assert.equal(typeof about.page.onLoad, 'undefined', '关于页不再加载 manifest');
  await flush(2);
  assert.equal(aboutMock.calls.request.length, 0, '关于页不发起数据请求');
  assert.equal(about.page.data.version, undefined);
  assert.equal(about.page.data.privacyUrl, 'https://shendeguize.github.io/arkmap/privacy.html');
  assert.equal(about.page.data.termsUrl, 'https://shendeguize.github.io/arkmap/terms.html');
  assert.equal(about.page.data.issuesUrl, 'https://github.com/shendeguize/arkmap/issues');
  assert.equal(about.page.data.showMore, false);
  about.page.toggleMore();
  assert.equal(about.page.data.showMore, true);
  about.page.copyLink({ currentTarget: { dataset: { url: about.page.data.privacyUrl } } });
  assert.equal(aboutMock.calls.setClipboardData[0].data, 'https://shendeguize.github.io/arkmap/privacy.html');
});

test('小程序性能模拟：远端数据内存缓存与请求去重', async () => {
  const requestHandler = makeBundledRequest();
  const mock = createWxMock({ request: requestHandler });
  globalThis.wx = mock.wx;
  clearMiniCache();
  const config = loadMiniModule('config.js');
  config.dataBaseUrl = 'https://cdn.example.test/arkmap';
  const data = loadMiniModule('utils/data.js');

  const first = await data.loadCityData('shanghai');
  assert.equal(first.source, 'remote');
  assert.equal(first.cityPkg.stores.length, EXPECTED_STORES);
  assert.equal(requestHandler.urls.length, 3);

  const second = await data.loadCityData('shanghai');
  assert.equal(second.source, 'remote');
  assert.equal(requestHandler.urls.length, 3, '第二次应命中内存缓存');

  const detail1 = await data.getStoreDetail('store-sh-001');
  assert.equal(detail1.source, 'remote');
  assert.equal(requestHandler.urls.length, 4);
  const detail2 = await data.getStoreDetail('store-sh-001');
  assert.equal(detail2.source, 'remote');
  assert.equal(requestHandler.urls.length, 4, '门店详情第二次应命中内存缓存');

  data.clearCache();
  await data.loadCityData('shanghai');
  assert.equal(requestHandler.urls.length, 7, '清除缓存后应重新请求');
});
