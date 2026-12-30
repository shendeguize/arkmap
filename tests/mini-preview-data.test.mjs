import test from 'node:test';
import assert from 'node:assert/strict';
import {
  clearMiniCache,
  createWxMock,
  flush,
  loadMiniModule,
  loadPage,
} from './helpers/miniprogram-harness.mjs';
import {
  ensureEmptyCity,
  expectedCityCount,
} from './helpers/mini-city-expectations.mjs';

const VISIBLE = new Set(['corroborated', 'reviewed', 'published', 'dormant']);

function makeDevToolsWx(options = {}) {
  const mock = createWxMock(options);
  mock.wx.getDeviceInfo = () => ({ platform: 'devtools' });
  return mock;
}

function makeStorageSnapshot() {
  return {
    'arkmap:manifest': { data: { version: '2026.12.20-old', generated_at: '2026-12-20T00:00:00Z', counts: { stores: 30, visible_stores: 30, observations: 5, boxes: 7, cities: 1 }, cities: { shanghai: { name: '上海', file: 'cities/shanghai.json', sha256: 'a'.repeat(64), size: 1, store_count: 30, updated_at: '2026-12-20T00:00:00Z', version: '2026.12.20-old' } }, catalog: { file: 'catalog/boxes.json', sha256: 'b'.repeat(64), box_count: 7 } } },
    'arkmap:city:shanghai': { version: '2026.12.20-old', data: { city: 'shanghai', stores: [{ id: 'store-sh-001', name: '旧缓存门店' }], observations: [] } },
    'arkmap:catalog': { version: 'old', data: { version: 'old', boxes: [] } },
    'arkmap:currentCity': 'beijing',
  };
}

function setupPreview(options = {}) {
  clearMiniCache();
  const storage = options.storage || makeStorageSnapshot();
  const mock = makeDevToolsWx({ storage, request: options.request });
  globalThis.wx = mock.wx;
  const config = loadMiniModule('config.js');
  config.dataBaseUrl = options.dataBaseUrl === undefined ? 'https://cdn.example.test/arkmap' : options.dataBaseUrl;
  config.cloudEnv = options.cloudEnv === undefined ? 'test-env' : options.cloudEnv;
  const national = loadMiniModule('utils/national.js');
  const data = loadMiniModule('utils/data.js');
  return { mock, data, national, config, storage };
}

test('预览模式接线：DevTools 断网时 0 云初始化/云调用/网络请求，历史缓存被忽略，返回同版全国数据', async (t) => {
  const empty = ensureEmptyCity(t);
  const { mock, data, national } = setupPreview();
  const manifest = await data.getManifest();
  const catalog = await data.getCatalog(manifest.manifest);
  const shanghai = await data.loadCityData('shanghai');
  const beijing = await data.loadCityData('beijing');
  const emptyResult = await data.loadCityData(empty.id);
  const beijingStore = national.city('beijing').cityPkg.stores[0];
  const shanghaiStore = national.city('shanghai').cityPkg.stores[0];
  assert.ok(beijingStore && shanghaiStore, '北京与上海应有公开门店');
  const detail = await data.getStoreDetail(beijingStore.id);
  const shDetail = await data.getStoreDetail(shanghaiStore.id);
  assert.equal(mock.calls.cloud.length, 0, '预览模式不得 init/callFunction 云函数');
  assert.equal(mock.calls.request.length, 0, '预览模式不得发起 wx.request');
  assert.equal(manifest.manifest.version, national.version());
  assert.equal(catalog.catalog.version, national.version());
  assert.equal(manifest.source, 'bundled');
  assert.equal(manifest.stale, false);
  assert.equal(shanghai.cityPkg.version, national.version());
  assert.equal(beijing.cityPkg.version, national.version());
  assert.equal(emptyResult.cityPkg.city, empty.id);
  assert.equal(emptyResult.cityPkg.store_count, 0);
  assert.deepEqual(emptyResult.cityPkg.stores, []);
  assert.equal(emptyResult.cityPkg.city_name, empty.name);
  assert.equal(shanghai.cityPkg.stores.length, expectedCityCount('shanghai'));
  assert.ok(shanghai.cityPkg.stores.every((s) => VISIBLE.has(s.verification)));
  assert.equal(detail.detail.id, beijingStore.id);
  assert.equal(detail.detail.city, 'beijing');
  assert.equal(shDetail.detail.id, shanghaiStore.id);
  assert.equal(detail.source, 'bundled');
  assert.equal(shDetail.source, 'bundled');
  assert.deepEqual(detail.detail, national.detail(beijingStore.id).detail);
  assert.equal(data.getBundledCatalog().version, national.version());
});

test('预览模式接线：非预览真机保持旧上海 bundled 链路，不破坏原测试语义', async () => {
  clearMiniCache();
  const mock = createWxMock({ storage: makeStorageSnapshot() });
  mock.wx.getDeviceInfo = () => ({ platform: 'ios' });
  globalThis.wx = mock.wx;
  const config = loadMiniModule('config.js');
  config.dataBaseUrl = '';
  config.cloudEnv = 'test-env';
  const data = loadMiniModule('utils/data.js');
  const bundled = loadMiniModule('data/bundled.js');
  const city = await data.loadCityData('shanghai');
  assert.equal(city.source, 'bundled');
  assert.equal(city.cityPkg.version, bundled.manifest.version);
  assert.equal(city.cityPkg.stores.length, bundled.cities.shanghai.store_count);
  const detail = await data.getStoreDetail('store-sh-001');
  assert.equal(detail.source, 'bundled');
  assert.equal(mock.calls.request.length, 0);
  assert.equal(mock.calls.cloud.length, 0);
});

test('非预览非上海城市与详情只走本地全国快照，不请求旧白名单以外路径', async (t) => {
  const empty = ensureEmptyCity(t);
  clearMiniCache();
  const mock = createWxMock({ storage: {}, request: (opts) => opts.fail && opts.fail({ errMsg: 'offline' }) });
  mock.wx.getDeviceInfo = () => ({ platform: 'ios' });
  globalThis.wx = mock.wx;
  const config = loadMiniModule('config.js');
  config.dataBaseUrl = 'https://cdn.example.test/arkmap';
  config.cloudEnv = 'test-env';
  const national = loadMiniModule('utils/national.js');
  const data = loadMiniModule('utils/data.js');
  const bj = await data.loadCityData('beijing');
  const emptyResult = await data.loadCityData(empty.id);
  const beijingStore = national.city('beijing').cityPkg.stores[0];
  assert.ok(beijingStore, '北京应有公开门店');
  const detail = await data.getStoreDetail(beijingStore.id);
  assert.equal(bj.city, 'beijing');
  assert.equal(bj.cityPkg.version, national.version());
  assert.equal(bj.source, 'bundled');
  assert.equal(emptyResult.cityPkg.city, empty.id);
  assert.deepEqual(emptyResult.cityPkg.stores, []);
  assert.equal(detail.detail.id, beijingStore.id);
  assert.equal(detail.source, 'bundled');
  assert.equal(mock.calls.request.length, 0, '非上海数据不得走旧上海白名单网络路径');
  assert.equal(mock.calls.cloud.length, 0);
});

test('启动安全接线：预览模式校验历史城市，越界/空城可切换，非法回默认；非预览保持原值', async (t) => {
  const empty = ensureEmptyCity(t);
  function launchWith(saved, platform) {
    clearMiniCache();
    const mock = createWxMock({ storage: saved ? { 'arkmap:currentCity': saved } : {} });
    mock.wx.getDeviceInfo = () => ({ platform });
    globalThis.wx = mock.wx;
    let appDef = null;
    globalThis.App = (def) => { appDef = def; };
    loadMiniModule('app.js');
    assert.ok(appDef);
    appDef.onLaunch();
    const national = loadMiniModule('utils/national.js');
    return { appDef, national, mock };
  }
  const valid = launchWith('beijing', 'devtools');
  assert.equal(valid.appDef.globalData.city, 'beijing');
  const invalid = launchWith('not-a-city', 'devtools');
  assert.equal(invalid.appDef.globalData.city, invalid.national.defaultCity());
  const emptyCity = launchWith(empty.id, 'devtools');
  assert.equal(emptyCity.appDef.globalData.city, empty.id);
  const ios = launchWith('beijing', 'ios');
  assert.equal(ios.appDef.globalData.city, 'beijing');
  await flush(1);
  assert.equal(valid.mock.calls.cloud.length, 0);
  assert.equal(ios.mock.calls.cloud.length, 0);
});

test('来源页城市范围准确：北京按公开数据展示门店数、分店级记录排除品牌公告与旧址，不把品牌当分店', async () => {
  const { page, calls } = loadPage('pages/sources/sources.js', {
    wxMock: makeDevToolsWx({ storage: {} }),
    appData: { city: 'beijing' },
    config: { dataBaseUrl: 'https://cdn.example.test/arkmap', cloudEnv: 'test-env' },
  });
  page.onLoad();
  await flush(3);
  assert.equal(page.data.loading, false);
  assert.equal(page.data.cityName, '北京');
  assert.equal(page.data.storeCount, expectedCityCount('beijing'));
  assert.equal(page.data.branchObservationCount, 0);
  assert.equal(calls.cloud.length, 0);
  assert.equal(calls.request.length, 0);

  const sh = loadPage('pages/sources/sources.js', {
    wxMock: makeDevToolsWx({ storage: {} }),
    appData: { city: 'shanghai' },
    config: { dataBaseUrl: 'https://cdn.example.test/arkmap', cloudEnv: 'test-env' },
  });
  sh.page.onLoad();
  await flush(3);
  const national = loadMiniModule('utils/national.js');
  const scope = loadMiniModule('utils/record-scope.js');
  const pkg = national.city('shanghai').cityPkg;
  let branch = 0;
  for (const store of pkg.stores) branch += scope.branchObservations(store, pkg.observations).length;
  assert.equal(sh.page.data.storeCount, pkg.store_count);
  assert.equal(sh.page.data.observationCount, pkg.observations.length);
  assert.equal(sh.page.data.branchObservationCount, branch);
  assert.ok(branch < pkg.observations.length, '品牌公告/旧址记录不得计入分店级记录');
  assert.equal(sh.calls.cloud.length, 0);
  assert.equal(sh.calls.request.length, 0);
});

test('清理逻辑：预览模式清理缓存清除本机 arkmap 键且不保留历史敏感快照', () => {
  const storage = makeStorageSnapshot();
  const { mock } = setupPreview({ storage });
  const data = loadMiniModule('utils/data.js');
  data.clearCache();
  const remaining = [...mock.storage.keys()].filter((key) => key.startsWith('arkmap:'));
  assert.deepEqual(remaining, []);
});
