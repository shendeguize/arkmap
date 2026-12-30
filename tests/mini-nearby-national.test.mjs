import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  createWxMock,
  flush,
  loadBundled,
  loadMiniModule,
  loadPage,
} from './helpers/miniprogram-harness.mjs';
import {
  ensureEmptyCity,
  expectedCityCount,
  loadSource,
  sourceCityNames,
} from './helpers/mini-city-expectations.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const MINI = path.join(ROOT, 'miniprogram');
const BASE = 'https://cdn.example.test/arkmap';
const bundled = loadBundled();

function nationalStoreCount(cityId) {
  return loadMiniModule('utils/national.js').city(cityId).cityPkg.stores.length;
}
const SHANGHAI_COUNT = nationalStoreCount('shanghai');
const SHENZHEN_COUNT = nationalStoreCount('shenzhen');
const BEIJING_COUNT = nationalStoreCount('beijing');
const CITY_COUNT = loadSource().cities.length;

function previewMock(options = {}) {
  const mock = createWxMock(options);
  mock.wx.getDeviceInfo = () => ({ platform: 'devtools' });
  return mock;
}

function deviceMock(platform, options = {}) {
  const mock = createWxMock(options);
  mock.wx.getDeviceInfo = () => ({ platform });
  return mock;
}

function readWxml(rel) {
  return fs.readFileSync(path.join(MINI, rel), 'utf8');
}

function readWxss(rel) {
  return fs.readFileSync(path.join(MINI, rel), 'utf8');
}

function makeShanghaiRequest() {
  const urls = [];
  const manifest = structuredClone(bundled.manifest);
  const catalog = structuredClone(bundled.catalog);
  const city = structuredClone(bundled.cities.shanghai);
  function handler(opts) {
    urls.push(opts.url);
    let data;
    if (opts.url.endsWith('/manifest.json')) data = manifest;
    else if (opts.url.endsWith('/cities/shanghai.json')) data = city;
    else if (opts.url.endsWith('/catalog/boxes.json')) data = catalog;
    if (data === undefined) {
      if (opts.fail) opts.fail({ errMsg: 'request:fail 404' });
      return;
    }
    Promise.resolve().then(() => {
      if (opts.success) opts.success({ statusCode: 200, data });
    });
  }
  handler.urls = urls;
  return handler;
}

test('全国附近页：预览模式下首屏离线加载上海，不发任何请求，首屏提供切城/全国搜索/路线/收藏入口', async () => {
  const mock = previewMock({});
  const { page, calls } = loadPage('pages/nearby/nearby.js', {
    wxMock: mock,
    config: { dataBaseUrl: BASE, cloudEnv: 'prod-env' },
  });
  page.onLoad();
  await flush(3);
  assert.equal(page.data.loading, false);
  assert.equal(page.data.error, '');
  assert.equal(page.data.city, 'shanghai');
  assert.equal(page.data.cityName, '上海');
  assert.equal(page.data.stores.length, bundled.cities.shanghai.store_count);
  assert.equal(page.data.source, 'bundled');
  assert.equal(page.data.totalCount, bundled.cities.shanghai.store_count);
  assert.equal(mock.calls.request.length, 0, '预览模式不应发起 HTTP 请求');
  assert.equal(mock.calls.cloud.length, 0, '预览模式不应调用云函数');

  page.goCities();
  assert.equal(calls.navigateTo[0].url, '/pages/cities/cities');
  page.goSearch();
  assert.equal(calls.switchTab[0].url, '/pages/search/search');
  page.goRoute();
  assert.equal(calls.navigateTo[1].url, '/pages/trips/trips?city=shanghai&tab=route');
  page.goFavorites();
  assert.equal(calls.navigateTo[2].url, '/pages/trips/trips?city=shanghai&tab=favorites');
  page.openStore({ currentTarget: { dataset: { id: 'store-sh-001' } } });
  assert.match(calls.navigateTo[3].url, /^\/pages\/store\/store\?id=store-sh-001$/);
  assert.equal(calls.getLocation.length, 0);
  assert.equal(calls.chooseLocation.length, 0);
});

test('全国附近页：DevTools 预览与 develop 版非上海城市均离线使用 national 快照', async () => {
  const devMock = previewMock({});
  devMock.wx.getAccountInfoSync = () => ({ miniProgram: { envVersion: 'develop' } });
  const dev = loadPage('pages/nearby/nearby.js', {
    wxMock: devMock,
    config: { dataBaseUrl: BASE, cloudEnv: 'prod-env' },
  });
  dev.page.onLoad();
  await flush(3);
  assert.equal(dev.page.data.source, 'bundled');
  assert.equal(devMock.calls.request.length, 0);
  assert.equal(devMock.calls.cloud.length, 0);

  const ios = deviceMock('ios');
  const nonSh = loadPage('pages/nearby/nearby.js', {
    wxMock: ios,
    config: { dataBaseUrl: BASE, cloudEnv: 'prod-env' },
    appData: { city: 'beijing' },
  });
  nonSh.page.onLoad();
  await flush(3);
  assert.equal(nonSh.page.data.city, 'beijing');
  assert.equal(nonSh.page.data.cityName, '北京');
  assert.equal(nonSh.page.data.stores.length, BEIJING_COUNT);
  assert.equal(ios.calls.request.length, 0);
  assert.equal(ios.calls.cloud.length, 0);
});

test('全国附近页：无设备信息的旧 Node 模拟且上海保留原远程数据链路', async () => {
  const request = makeShanghaiRequest();
  const mock = createWxMock({ request });
  const { page } = loadPage('pages/nearby/nearby.js', {
    wxMock: mock,
    config: { dataBaseUrl: BASE, cloudEnv: '' },
  });
  page.onLoad();
  await flush(5);
  assert.equal(page.data.source, 'remote');
  assert.ok(request.urls.some((url) => url.endsWith('/manifest.json')));
  assert.equal(page.data.stores.length, bundled.cities.shanghai.store_count);
});

test('全国城市页：预览模式展示全部真实城市（含空城明确提示），切城写入原存储键并回附近页', async (t) => {
  const empty = ensureEmptyCity(t);
  const mock = previewMock({});
  const { page, calls, app, storage } = loadPage('pages/cities/cities.js', {
    wxMock: mock,
    config: { dataBaseUrl: BASE, cloudEnv: 'prod-env' },
  });
  page.onLoad();
  await flush(3);
  assert.equal(page.data.loading, false);
  assert.equal(mock.calls.request.length, 0);
  assert.equal(mock.calls.cloud.length, 0);
  assert.equal(page.data.cities.length, CITY_COUNT);
  assert.deepEqual(page.data.cities.map((c) => c.name), sourceCityNames());
  const byKey = Object.fromEntries(page.data.cities.map((c) => [c.key, c]));
  assert.equal(byKey.shanghai.storeCount, SHANGHAI_COUNT);
  assert.equal(byKey.beijing.storeCount, BEIJING_COUNT);
  assert.equal(byKey.shenzhen.storeCount, SHENZHEN_COUNT);
  assert.equal(byKey[empty.id].storeCount, 0);
  assert.match(byKey.shanghai.updatedAt, /^\d{4}-\d{2}-\d{2}$/);
  assert.equal(byKey.shanghai.isCurrent, true);

  const wxml = readWxml('pages/cities/cities.wxml');
  assert.match(wxml, /暂无已收录门店/);
  assert.match(wxml, /bindtap="chooseCity"/);

  page.chooseCity({ currentTarget: { dataset: { city: 'beijing' } } });
  assert.equal(app.globalData.city, 'beijing');
  assert.equal(storage.get('arkmap:currentCity'), 'beijing');
  assert.equal(calls.switchTab[0].url, '/pages/nearby/nearby');

  page.chooseCity({ currentTarget: { dataset: { city: empty.id } } });
  assert.equal(app.globalData.city, empty.id);
  assert.equal(storage.get('arkmap:currentCity'), empty.id);
  assert.equal(calls.switchTab[1].url, '/pages/nearby/nearby');
});

test('全国附近页：选择城市后回附近刷新不串城；北京/深圳地图中心不跑上海；空城真实展示', async (t) => {
  const empty = ensureEmptyCity(t);
  const mock = previewMock({});
  const { page, app } = loadPage('pages/nearby/nearby.js', {
    wxMock: mock,
    config: { dataBaseUrl: BASE, cloudEnv: 'prod-env' },
  });
  page.onLoad();
  await flush(3);
  const shCenter = page.data.mapCenter;
  assert.ok(Math.abs(shCenter.lat - 31.2) < 0.5 && Math.abs(shCenter.lng - 121.4) < 0.5);

  const shMall = page.data.mallFilters[1].value;
  page.setMallFilter({ currentTarget: { dataset: { value: shMall } } });
  page.setLevelFilter({ currentTarget: { dataset: { value: 'some-plus' } } });
  page.toggleObsOnly();
  assert.equal(page.data.obsOnly, true);

  app.globalData.city = 'beijing';
  page.onShow();
  await flush(3);
  assert.equal(page.data.city, 'beijing');
  assert.equal(page.data.cityName, '北京');
  assert.equal(page.data.stores.length, BEIJING_COUNT);
  assert.ok(page.data.stores.every((s) => s.city === 'beijing' && s.id.startsWith('store-bj-')));
  assert.equal(page.data.mallFilter, 'all', '切城应重置筛选');
  assert.equal(page.data.levelFilter, 'all');
  assert.equal(page.data.obsOnly, false);
  const bjCenter = page.data.mapCenter;
  assert.ok(bjCenter.lat > 39.5 && bjCenter.lat < 40.5, '北京纬度');
  assert.ok(bjCenter.lng > 115.5 && bjCenter.lng < 117.0, '北京经度');
  assert.ok(Math.abs(bjCenter.lat - shCenter.lat) > 5, '北京地图中心不能沿用上海');

  app.globalData.city = 'shenzhen';
  page.onShow();
  await flush(3);
  assert.equal(page.data.city, 'shenzhen');
  assert.equal(page.data.stores.length, SHENZHEN_COUNT);
  assert.ok(page.data.stores.every((s) => s.id.startsWith('store-sz-')));
  const szCenter = page.data.mapCenter;
  assert.ok(szCenter.lat > 22.3 && szCenter.lat < 23.0, '深圳纬度');
  assert.ok(szCenter.lng > 113.7 && szCenter.lng < 114.7, '深圳经度');

  app.globalData.city = empty.id;
  page.onShow();
  await flush(3);
  assert.equal(page.data.city, empty.id);
  assert.equal(page.data.cityName, empty.name);
  assert.equal(page.data.totalCount, 0);
  assert.equal(page.data.stores.length, 0);
  assert.equal(page.data.markers.length, 0);
  assert.equal(page.data.isEmptyCity, true);
  assert.deepEqual(page.data.mallFilters, [{ value: 'all', label: '全部商圈' }]);
  assert.ok(
    !(Math.abs(page.data.mapCenter.lat - 31.2304) < 0.01 && Math.abs(page.data.mapCenter.lng - 121.4737) < 0.01),
    '空城地图中心按城市边界而非上海默认点'
  );
  assert.ok(page.data.mapCenter.lat >= empty.bounds[1] && page.data.mapCenter.lat <= empty.bounds[3]);
  assert.ok(page.data.mapCenter.lng >= empty.bounds[0] && page.data.mapCenter.lng <= empty.bounds[2]);
  const wxml = readWxml('pages/nearby/nearby.wxml');
  assert.match(wxml, /当前城市暂无门店/);
  assert.match(wxml, /\{\{cityName\}\}暂无已收录门店/);
  assert.match(wxml, /bindtap="goCities"/);

  app.globalData.city = 'shanghai';
  page.onShow();
  await flush(3);
  assert.equal(page.data.cityName, '上海');
  assert.equal(page.data.stores.length, bundled.cities.shanghai.store_count);
  assert.equal(page.data.isEmptyCity, false);
});

test('全国附近页：北京同坐标标注聚合，聚合标记点开同商场门店列表，单选与列表定位同步地图和选店', async () => {
  const mock = previewMock({});
  const { page, calls } = loadPage('pages/nearby/nearby.js', {
    wxMock: mock,
    config: { dataBaseUrl: BASE, cloudEnv: 'prod-env' },
    appData: { city: 'beijing' },
  });
  page.onLoad();
  await flush(3);
  const multi = page.data.markerGroups.find((g) => g.count > 1);
  assert.ok(multi, '北京应有同坐标聚合');
  const marker = page.data.markers.find((m) => m.id === multi.id);
  assert.ok(marker && marker.label && marker.label.content === String(multi.count));
  assert.equal(page.data.markers.length, page.data.markerGroups.length);
  page.onMarkerTap({ markerId: multi.id });
  assert.equal(page.data.groupPanelOpen, true);
  assert.equal(page.data.selectedGroupKey, multi.key);
  assert.equal(page.data.selectedGroup.stores.length, multi.count);
  assert.ok(page.data.selectedGroup.stores.every((s) => `${s.latitude},${s.longitude}` === multi.key));
  assert.ok(Math.abs(page.data.mapCenter.lat - multi.latitude) < 1e-9);
  page.toggleGroupPanel();
  assert.equal(page.data.groupPanelOpen, false);

  const singleIndex = page.data.markerGroups.findIndex((g) => g.count === 1);
  const single = page.data.markerGroups[singleIndex].stores[0];
  const before = calls.navigateTo.length;
  page.onMarkerTap({ markerId: singleIndex });
  assert.equal(page.data.activeStoreId, single.id);
  assert.equal(page.data.activeStoreName, single.name);
  assert.equal(calls.navigateTo.length, before + 1);
  assert.equal(calls.navigateTo[before].url, '/pages/store/store?id=' + single.id);
  page.clearActiveStore();
  assert.equal(page.data.activeStoreId, '');

  const target = multi.stores[1];
  page.focusStoreOnMap({ currentTarget: { dataset: { id: target.id } } });
  assert.equal(page.data.activeStoreId, target.id);
  assert.equal(page.data.activeStoreName, target.name);
  assert.equal(page.data.selectedGroupKey, multi.key);
  assert.equal(page.data.groupPanelOpen, true);
  assert.ok(Math.abs(page.data.mapCenter.lat - target.latitude) < 1e-9);
  assert.ok(Math.abs(page.data.mapCenter.lng - target.longitude) < 1e-9);
  assert.equal(calls.navigateTo.length, before + 1, '列表定位不直接跳转详情');
});

test('全国附近页：区域/商场/等级/已核实/仅分店目击筛选保留，迁址与品牌公告不算分店证据', async () => {
  const mock = previewMock({});
  const { page } = loadPage('pages/nearby/nearby.js', {
    wxMock: mock,
    config: { dataBaseUrl: BASE, cloudEnv: 'dev-env' },
  });
  page.onLoad();
  await flush(3);
  assert.ok(page.data.districtFilters.length > 1, '应按地址生成区域筛选');
  const district = page.data.districtFilters.find((d) => d.value === '黄浦区');
  assert.ok(district, '上海应有黄浦区');
  page.setDistrictFilter({ currentTarget: { dataset: { value: '黄浦区' } } });
  assert.ok(page.data.stores.length > 0);
  assert.ok(page.data.stores.every((s) => s.district === '黄浦区'));
  page.setDistrictFilter({ currentTarget: { dataset: { value: 'all' } } });

  const byId = Object.fromEntries(page.allStores.map((s) => [s.id, s]));
  assert.equal(byId['store-sh-028'].branchCount, 0, '品牌公告不计分店目击');
  assert.equal(byId['store-sh-028'].recordText, '暂无记录');
  assert.equal(byId['store-sh-042'].branchCount, 0);
  assert.equal(byId['store-sh-049'].branchCount, 0, '迁址前旧址目击不计分店目击');
  assert.equal(byId['store-sh-049'].isRelocated, true);
  assert.match(byId['store-sh-049'].relocationNotice, /旧址/);
  assert.equal(byId['store-sh-001'].branchCount, 1);
  assert.equal(byId['store-sh-048'].branchCount, 1);

  page.toggleObsOnly();
  assert.equal(page.data.obsOnly, true);
  assert.ok(page.data.stores.length > 0);
  assert.ok(page.data.stores.every((s) => s.hasBranchObservation));
  assert.ok(!page.data.stores.some((s) => ['store-sh-028', 'store-sh-042', 'store-sh-049'].includes(s.id)));
  assert.ok(page.data.stores.some((s) => s.id === 'store-sh-001'));
  page.toggleVerifyFilter();
  assert.equal(page.data.verifyFilter, 'verified');
  page.setLevelFilter({ currentTarget: { dataset: { value: 'main-many' } } });
  page.setMallFilter({ currentTarget: { dataset: { value: '百联ZX创趣场' } } });
  assert.ok(page.data.stores.every((s) => s.trusted && ['main', 'many'].includes(s.arknights_level)));
  page.clearFilters();
  assert.equal(page.data.obsOnly, false);
  assert.equal(page.data.districtFilter, 'all');
  assert.equal(page.data.stores.length, bundled.cities.shanghai.store_count);
});

test('全国附近页：商场楼层导览按商场分组、楼层排序，状态用文字标签', async () => {
  const mock = previewMock({});
  const { page } = loadPage('pages/nearby/nearby.js', {
    wxMock: mock,
    config: { dataBaseUrl: BASE, cloudEnv: 'dev-env' },
  });
  page.onLoad();
  await flush(3);
  assert.equal(page.data.guideMode, false);
  page.toggleGuideMode();
  assert.equal(page.data.guideMode, true);
  const guide = page.data.floorGuide;
  assert.ok(guide.length > 0);
  const total = guide.reduce((sum, g) => sum + g.count, 0);
  assert.equal(total, page.data.stores.length);
  const zx = guide.find((g) => g.mall === '百联ZX创趣场');
  assert.ok(zx, '应包含百联ZX创趣场');
  assert.ok(zx.floors.length > 1);
  const floors = zx.floors.map((f) => f.floor);
  assert.equal(floors[0], 'B1', '地下楼层应排在最前');
  assert.ok(floors.indexOf('1F') < floors.indexOf('5F'), '楼层从低到高');
  const rank = (text) => {
    const b = /^B\s*(\d+)/i.exec(text);
    if (b) return -Number(b[1]);
    const m = /^L?(\d+)/i.exec(text);
    return m ? Number(m[1]) : 900;
  };
  const ranks = floors.map(rank);
  assert.deepEqual(ranks, [...ranks].sort((a, b) => a - b));
  for (const group of zx.floors) {
    assert.ok(group.stores.every((s) => s.mall === '百联ZX创趣场'));
  }
  const wxml = readWxml('pages/nearby/nearby.wxml');
  assert.match(wxml, /商场楼层导览/);
  assert.match(wxml, /floorGuide/);
  assert.match(wxml, /tag tag-good/);
  assert.match(wxml, /statusLabel/);
  assert.doesNotMatch(wxml, /optional|新 await|!== undefined &&/);
});

test('全国附近页：窄屏结构与样式规则（无可选链/空值合并/emoji，保留筛选与权限边界）', () => {
  const wxml = readWxml('pages/nearby/nearby.wxml');
  const js = fs.readFileSync(path.join(MINI, 'pages/nearby/nearby.js'), 'utf8');
  const css = readWxss('pages/nearby/nearby.wxss');
  const citiesWxml = readWxml('pages/cities/cities.wxml');
  const citiesJs = fs.readFileSync(path.join(MINI, 'pages/cities/cities.js'), 'utf8');
  for (const src of [wxml, citiesWxml]) {
    assert.doesNotMatch(src, /\?\./);
    assert.doesNotMatch(src, /\?\?/);
  }
  for (const src of [js, citiesJs]) {
    assert.doesNotMatch(src, /\?\./);
    assert.doesNotMatch(src, /\?\?/);
  }
  assert.doesNotMatch(wxml, /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u, '不使用 emoji 图标');
  assert.doesNotMatch(wxml, /web-view|webview/i);
  assert.match(wxml, /bindtap="goCities"/);
  assert.match(wxml, /bindtap="goSearch"/);
  assert.match(wxml, /bindtap="goRoute"/);
  assert.match(wxml, /bindtap="goFavorites"/);
  assert.match(wxml, /bindtap="setDistrictFilter"/);
  assert.match(wxml, /bindtap="toggleObsOnly"/);
  assert.match(wxml, /bindtap="toggleGuideMode"/);
  assert.match(wxml, /catchtap="focusStoreOnMap"/);
  assert.match(wxml, /当前城市暂无门店/);
  assert.match(wxml, /非实时库存/);
  assert.match(wxml, /到店前请先确认/);
  assert.match(wxml, /多来源或已核实/);
  assert.match(wxml, /没有符合当前筛选的门店/);
  assert.match(wxml, /clearFilters/);
  assert.match(css, /@media \(max-width: 340px\)/);
  assert.match(css, /min-width: 0/);
  assert.match(css, /text-overflow: ellipsis/);
  assert.match(css, /#142C34/);
  assert.match(css, /#096D66/);
  assert.match(css, /#984309/);
  assert.doesNotMatch(js, /wx\.getLocation|wx\.chooseLocation|showLocation|show-location/);
  assert.doesNotMatch(wxml, /wx\.getLocation|wx\.chooseLocation|show-location/);
  const appJson = JSON.parse(fs.readFileSync(path.join(MINI, 'app.json'), 'utf8'));
  assert.equal(appJson.permission, undefined);
  assert.equal(appJson.requiredPrivateInfos, undefined);
});

test('全国附近页：城市页与附近页在非预览、非上海时也能离线加载 national 且不发起请求', async () => {
  const mock = deviceMock('android', {});
  const cities = loadPage('pages/cities/cities.js', {
    wxMock: mock,
    config: { dataBaseUrl: BASE, cloudEnv: 'prod-env' },
    appData: { city: 'shenzhen' },
  });
  cities.page.onLoad();
  await flush(3);
  assert.equal(cities.page.data.cities.length, CITY_COUNT);
  assert.equal(cities.page.data.currentCity, 'shenzhen');
  assert.equal(cities.page.data.cities.find((c) => c.key === 'shenzhen').isCurrent, true);
  assert.equal(mock.calls.request.length, 0);
  assert.equal(mock.calls.cloud.length, 0);
});
