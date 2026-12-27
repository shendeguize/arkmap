import test from 'node:test';
import assert from 'node:assert/strict';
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

test('小程序模拟：附近页加载门店、定位排序、标记点击跳转详情', async () => {
  const mock = createWxMock({
    location: { latitude: 31.2371, longitude: 121.4833 },
  });
  const { page, calls } = loadPage('pages/nearby/nearby.js', { wxMock: mock });
  page.onLoad();
  await flush(3);
  assert.equal(page.data.loading, false);
  assert.equal(page.data.cityName, '上海');
  assert.equal(page.data.stores.length, EXPECTED_STORES);
  assert.equal(page.data.markers.length, EXPECTED_STORES);
  assert.equal(page.data.visibleCount, EXPECTED_STORES);

  page.locate();
  await flush(2);
  assert.equal(page.data.hasLocation, true);
  assert.ok(page.data.stores[0].distance <= 0.5, '最近门店应在 500 米内');
  assert.ok(page.data.stores[0].distance <= page.data.stores[1].distance);

  page.onMarkerTap({ markerId: 0 });
  assert.ok(calls.navigateTo.length === 1);
  assert.match(calls.navigateTo[0].url, /^\/pages\/store\/store\?id=store-sh-/);

  page.openStore({ currentTarget: { dataset: { id: 'store-sh-002' } } });
  assert.match(calls.navigateTo[1].url, /store-sh-002/);
  page.goCities();
  assert.equal(calls.navigateTo[2].url, '/pages/cities/cities');
  page.goSearch();
  assert.equal(calls.switchTab[0].url, '/pages/search/search');
});

test('小程序模拟：未授权定位时降级为手动城市列表', async () => {
  const mock = createWxMock({});
  const { page, calls } = loadPage('pages/nearby/nearby.js', { wxMock: mock });
  page.onLoad();
  await flush(3);
  page.locate();
  await flush(2);
  assert.equal(page.data.hasLocation, false);
  assert.equal(page.data.locationState, 'denied');
  assert.ok(calls.showToast.some((t) => String(t.title).includes('未授权定位')));
  assert.equal(page.data.stores.length, EXPECTED_STORES);
});

test('小程序模拟：附近页等级/距离筛选与清除筛选', async () => {
  const mock = createWxMock({ location: { latitude: 31.2371, longitude: 121.4833 } });
  const { page, calls } = loadPage('pages/nearby/nearby.js', { wxMock: mock });
  page.onLoad();
  await flush(3);

  // 未定位时按距离筛选应提示先定位
  page.setRadiusFilter({ currentTarget: { dataset: { value: 3 } } });
  assert.ok(calls.showToast.some((t) => String(t.title).includes('先使用我的位置')));
  assert.equal(page.data.radiusFilter, 0);

  page.setLevelFilter({ currentTarget: { dataset: { value: 'main-many' } } });
  assert.ok(page.data.stores.length > 0);
  assert.ok(page.data.stores.every((s) => ['main', 'many'].includes(s.arknights_level)));
  page.clearFilters();
  assert.equal(page.data.stores.length, EXPECTED_STORES);

  page.locate();
  await flush(2);
  page.setRadiusFilter({ currentTarget: { dataset: { value: 3 } } });
  assert.ok(page.data.stores.length > 0);
  assert.ok(page.data.stores.every((s) => s.distance <= 3));
  page.clearFilters();
  assert.equal(page.data.stores.length, EXPECTED_STORES);
  assert.equal(page.data.levelFilter, 'all');
  assert.equal(page.data.radiusFilter, 0);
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
  assert.equal(page.data.boxes.length, 1);
  assert.equal(page.data.boxes[0].box_no, '52.0');

  page.openLocation();
  assert.equal(calls.openLocation.length, 1);
  assert.equal(calls.openLocation[0].latitude, page.data.store.latitude);
  assert.equal(calls.openLocation[0].longitude, page.data.store.longitude);

  page.copyAddress();
  assert.equal(calls.setClipboardData[0].data, page.data.store.address);

  page.openBox({ currentTarget: { dataset: { boxno: '52.0' } } });
  assert.equal(storage.get('arkmap:searchQuery'), '52.0');
  assert.equal(calls.switchTab[0].url, '/pages/search/search');

  page.submitObservation();
  assert.match(calls.navigateTo[0].url, /type=observation/);
  page.submitCorrection();
  assert.match(calls.navigateTo[1].url, /type=update/);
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
  page.onInput({ detail: { value: '52.0' } });
  assert.equal(page.data.boxes.length, 1);
  page.selectBox({ currentTarget: { dataset: { id: 'box-pass-52' } } });
  assert.equal(page.data.selectedBox.id, 'box-pass-52');
  assert.ok(page.data.boxStores.some((s) => s.id === 'store-sh-001'));

  page.openStore({ currentTarget: { dataset: { id: 'store-sh-001' } } });
  assert.match(calls.navigateTo[0].url, /store-sh-001/);
  const recent = mock.storage.get('arkmap:recentSearches');
  assert.ok(Array.isArray(recent) && recent.includes('52.0'));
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

test('小程序模拟：投稿页本地校验、位置选择与未配置云环境时保留表单并提示稍后重试', async () => {
  const mock = createWxMock({
    chooseLocation: {
      address: '上海市黄浦区模拟路 1 号',
      latitude: 31.2385,
      longitude: 121.484,
    },
  });
  const { page, calls } = loadPage('pages/submit/submit.js', {
    wxMock: mock,
    config: { cloudEnv: '' },
  });
  page.onLoad({ type: 'new-store' });
  await flush(2);
  assert.equal(page.data.cloudConfigured, false);

  // 空表单校验失败
  const errors = page.validate();
  assert.ok(errors.length > 0);
  await page.submit();
  assert.ok(calls.showModal.some((m) => m.title === '还需要补充'));
  assert.ok(page.data.errors.length > 0);

  page.onFieldInput({ currentTarget: { dataset: { field: 'name' } }, detail: { value: '模拟谷店' } });
  assert.deepEqual(page.data.errors, []);
  page.onFieldInput({ currentTarget: { dataset: { field: 'mall' } }, detail: { value: '模拟商场' } });
  page.onFieldInput({ currentTarget: { dataset: { field: 'floor' } }, detail: { value: '2F' } });
  page.chooseLocation();
  page.onProductsChange({ detail: { value: ['official_goods', 'pass'] } });
  page.onFieldInput({
    currentTarget: { dataset: { field: 'source_url' } },
    detail: { value: 'https://example.com/mini-sim' },
  });
  page.onPrivacyChange({ detail: { value: ['ack'] } });
  assert.deepEqual(page.validate(), []);

  await page.submit();
  await flush(2);
  const fallbackModal = calls.showModal.find((m) => m.title === '投稿服务暂不可用');
  assert.ok(fallbackModal);
  assert.match(fallbackModal.content, /稍后重试/);
  assert.equal(calls.setClipboardData.length, 0);
  assert.equal(page.data.form.name, '模拟谷店');
  assert.equal(page.data.form.source_url, 'https://example.com/mini-sim');
  assert.equal(page.data.form.privacy_ack, true);
  assert.equal(page.data.submitting, false);
});

test('小程序模拟：配置云环境后投稿调用 submitStoreIssue 云函数', async () => {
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
  page.onFieldInput({ currentTarget: { dataset: { field: 'address' } }, detail: { value: '上海市黄浦区模拟路 2 号' } });
  page.onFieldInput({ currentTarget: { dataset: { field: 'latitude' } }, detail: { value: '31.2385' } });
  page.onFieldInput({ currentTarget: { dataset: { field: 'longitude' } }, detail: { value: '121.484' } });
  page.onFieldInput({ currentTarget: { dataset: { field: 'source_url' } }, detail: { value: 'https://example.com/mini-cloud' } });
  page.onPrivacyChange({ detail: { value: ['ack'] } });
  await page.submit();
  await flush(3);
  const init = calls.cloud.find((c) => c.type === 'init');
  const call = calls.cloud.find((c) => c.type === 'callFunction');
  assert.ok(init && init.opts.env === 'test-env');
  assert.equal(call.opts.name, 'submitStoreIssue');
  assert.equal(call.opts.data.name, '云函数模拟谷店');
  assert.equal(call.opts.data.privacy_ack, true);
  assert.equal(page.data.submitting, false);
  assert.equal(page.data.form.name, '');
  const okModal = calls.showModal.find((m) => m.title === '提交成功');
  assert.ok(okModal);
  assert.equal(okModal.content, '投稿编号：#77');
});

test('小程序模拟：来源页统计正确，关于页读取版本', async () => {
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

  const about = loadPage('pages/about/about.js');
  await about.page.onLoad();
  await flush(2);
  assert.equal(about.page.data.version, bundled.manifest.version);
  assert.equal(about.page.data.privacyUrl, 'https://shendeguize.github.io/arkmap/privacy.html');
  assert.equal(about.page.data.termsUrl, 'https://shendeguize.github.io/arkmap/terms.html');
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
