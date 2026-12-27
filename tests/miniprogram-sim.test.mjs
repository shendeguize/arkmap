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

test('小程序模拟：附近页定位说明保留仅本机用途与不上传', () => {
  const wxml = fs.readFileSync(
    path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../miniprogram/pages/nearby/nearby.wxml'),
    'utf8'
  );
  assert.match(wxml, /仅用于在本机/);
  assert.match(wxml, /显示位置/);
  assert.match(wxml, /计算距离/);
  assert.match(wxml, /不上传/);
  assert.doesNotMatch(wxml, /位置只在本地用于距离计算/);
  assert.doesNotMatch(wxml, /；/);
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

test('小程序模拟：定位平台拒绝/不可用时提示定位暂不可用并可手动选城市', async () => {
  const mock = createWxMock({});
  mock.wx.getLocation = (opts) => {
    if (opts.fail) opts.fail({ errMsg: 'getLocation:fail api scope is not declared in the privacy agreement' });
  };
  const { page, calls } = loadPage('pages/nearby/nearby.js', { wxMock: mock });
  page.onLoad();
  await flush(3);
  page.locate();
  await flush(2);
  assert.equal(page.data.hasLocation, false);
  assert.equal(page.data.locationState, 'unavailable');
  assert.match(page.data.locationText, /定位暂不可用/);
  assert.match(page.data.locationText, /手动选城市/);
  assert.ok(calls.showToast.some((t) => String(t.title).includes('定位暂不可用')));
  assert.ok(!calls.showToast.some((t) => String(t.title).includes('未授权定位')));
  assert.equal(page.data.stores.length, EXPECTED_STORES);
  page.goCities();
  assert.equal(calls.navigateTo[0].url, '/pages/cities/cities');
});

test('小程序模拟：系统定位失败也按定位暂不可用处理', async () => {
  const mock = createWxMock({});
  mock.wx.getLocation = (opts) => {
    if (opts.fail) opts.fail({ errMsg: 'getLocation:fail:ERROR_NOCELL&WIFI_LOCATIONSWITCHOFF' });
  };
  const { page, calls } = loadPage('pages/nearby/nearby.js', { wxMock: mock });
  page.onLoad();
  await flush(3);
  page.locate();
  await flush(2);
  assert.equal(page.data.locationState, 'unavailable');
  assert.ok(calls.showToast.some((t) => String(t.title).includes('定位暂不可用')));
  assert.ok(!calls.showToast.some((t) => String(t.title).includes('未授权定位')));
});

test('小程序模拟：明确用户拒绝定位时才提示未授权', async () => {
  const mock = createWxMock({});
  mock.wx.getLocation = (opts) => {
    if (opts.fail) opts.fail({ errMsg: 'getLocation:fail auth deny' });
  };
  const { page, calls } = loadPage('pages/nearby/nearby.js', { wxMock: mock });
  page.onLoad();
  await flush(3);
  page.locate();
  await flush(2);
  assert.equal(page.data.hasLocation, false);
  assert.equal(page.data.locationState, 'denied');
  assert.match(page.data.locationText, /未授权定位/);
  assert.ok(calls.showToast.some((t) => String(t.title).includes('未授权定位')));
});

test('小程序模拟：重定位失败清除旧坐标距离筛选，回页不残留旧定位', async () => {
  const mock = createWxMock({ location: { latitude: 31.2371, longitude: 121.4833 } });
  const { page, app } = loadPage('pages/nearby/nearby.js', { wxMock: mock });
  page.onLoad();
  await flush(3);
  page.locate();
  await flush(2);
  assert.equal(page.data.hasLocation, true);
  assert.ok(app.globalData.lastLocation);
  page.setRadiusFilter({ currentTarget: { dataset: { value: 3 } } });
  assert.ok(page.data.stores.length > 0);
  assert.ok(page.data.stores.every((s) => s.distance <= 3));

  mock.wx.getLocation = (opts) => {
    if (opts.fail) opts.fail({ errMsg: 'getLocation:fail api scope is not declared in the privacy agreement' });
  };
  page.locate();
  await flush(2);
  assert.equal(page.data.hasLocation, false);
  assert.equal(page.data.locationState, 'unavailable');
  assert.equal(page.data.radiusFilter, 0);
  assert.equal(app.globalData.lastLocation, null);
  assert.equal(page.data.stores.length, EXPECTED_STORES);
  assert.ok(page.data.stores.every((s) => s.distance == null && s.distanceText === ''));
  assert.deepEqual(page.data.mapCenter, page.cityCenter(page.allStores));
  assert.notEqual(page.data.mapCenter.lat, 31.2371);
  assert.equal(page.data.mapScale, 12);

  page.onShow();
  await flush(3);
  assert.equal(page.data.hasLocation, false);
  assert.equal(page.data.radiusFilter, 0);
  assert.equal(page.data.stores.length, EXPECTED_STORES);
  assert.ok(page.data.stores.every((s) => s.distance == null && s.distanceText === ''));
});

test('小程序模拟：定位超时按暂不可用降级并忽略迟到回调', async (t) => {
  const mock = createWxMock({});
  const pending = [];
  mock.wx.getLocation = (opts) => {
    pending.push(opts);
  };
  const { page, calls, app } = loadPage('pages/nearby/nearby.js', {
    wxMock: mock,
    config: { dataBaseUrl: '', cloudEnv: '' },
  });
  page.onLoad();
  await flush(3);
  t.mock.timers.enable({ apis: ['setTimeout'] });

  page.locate();
  page.locate();
  assert.equal(pending.length, 1, '定位中重复点击不应重复调用');
  assert.equal(page.data.locationState, 'loading');

  t.mock.timers.tick(14999);
  assert.equal(page.data.locationState, 'loading');
  assert.equal(calls.showToast.length, 0);

  t.mock.timers.tick(1);
  assert.equal(page.data.locationState, 'unavailable');
  assert.equal(page.data.hasLocation, false);
  assert.equal(page.data.locationText, '定位暂不可用，可手动选城市');
  assert.ok(calls.showToast.some((s) => String(s.title).includes('定位暂不可用')));
  assert.ok(!calls.showToast.some((s) => String(s.title).includes('未授权定位')));
  assert.equal(app.globalData.lastLocation, null);
  assert.equal(page.data.stores.length, EXPECTED_STORES);

  // 超时后迟到的成功/失败回调都不应污染状态
  pending[0].success({ latitude: 31.2371, longitude: 121.4833 });
  pending[0].fail({ errMsg: 'getLocation:fail timeout' });
  assert.equal(page.data.locationState, 'unavailable');
  assert.equal(page.data.hasLocation, false);
  assert.equal(app.globalData.lastLocation, null);
  assert.equal(calls.showToast.length, 1);
});

test('小程序模拟：定位成功清除超时定时器且不再触发超时提示', async (t) => {
  const mock = createWxMock({});
  let pending = null;
  mock.wx.getLocation = (opts) => {
    pending = opts;
  };
  const { page, calls, app } = loadPage('pages/nearby/nearby.js', {
    wxMock: mock,
    config: { dataBaseUrl: '', cloudEnv: '' },
  });
  page.onLoad();
  await flush(3);
  t.mock.timers.enable({ apis: ['setTimeout'] });

  page.locate();
  assert.equal(page.data.locationState, 'loading');
  pending.success({ latitude: 31.2371, longitude: 121.4833 });
  assert.equal(page.data.locationState, 'granted');
  assert.equal(page.data.hasLocation, true);
  assert.deepEqual(app.globalData.lastLocation, { latitude: 31.2371, longitude: 121.4833 });
  assert.ok(calls.showToast.some((s) => String(s.title).includes('已按距离排序')));

  t.mock.timers.tick(20000);
  assert.equal(page.data.locationState, 'granted');
  assert.equal(page.data.hasLocation, true);
  assert.ok(!calls.showToast.some((s) => String(s.title).includes('定位暂不可用')));
});

test('小程序模拟：取消定位或卸载后忽略迟到回调并清理定时器', async (t) => {
  const mock = createWxMock({});
  const pending = [];
  mock.wx.getLocation = (opts) => {
    pending.push(opts);
  };
  const { page, calls, app } = loadPage('pages/nearby/nearby.js', {
    wxMock: mock,
    config: { dataBaseUrl: '', cloudEnv: '' },
  });
  page.onLoad();
  await flush(3);
  t.mock.timers.enable({ apis: ['setTimeout'] });

  page.locate();
  const first = pending[0];
  page.clearLocation();
  assert.equal(page.data.locationState, 'idle');
  first.success({ latitude: 31.2371, longitude: 121.4833 });
  assert.equal(page.data.hasLocation, false);
  assert.equal(app.globalData.lastLocation, null);
  t.mock.timers.tick(20000);
  assert.equal(calls.showToast.length, 0);

  page.locate();
  const second = pending[1];
  page.onUnload();
  second.success({ latitude: 31.2371, longitude: 121.4833 });
  assert.equal(page.data.hasLocation, false);
  assert.equal(app.globalData.lastLocation, null);
  t.mock.timers.tick(20000);
  assert.equal(calls.showToast.length, 0);
  assert.notEqual(page.data.locationState, 'granted');
  assert.equal(page.data.hasLocation, false);
  assert.equal(app.globalData.lastLocation, null);
});

test('小程序模拟：切换城市后迟到的定位结果不污染新城市页面', async (t) => {
  const mock = createWxMock({});
  const pending = [];
  mock.wx.getLocation = (opts) => {
    pending.push(opts);
  };
  const { page, calls, app } = loadPage('pages/nearby/nearby.js', {
    wxMock: mock,
    config: { dataBaseUrl: '', cloudEnv: '' },
  });
  page.onLoad();
  await flush(3);
  t.mock.timers.enable({ apis: ['setTimeout'] });

  page.locate();
  // 模拟城市页 chooseCity：改全局城市并清空定位
  app.globalData.city = 'beijing';
  app.globalData.lastLocation = null;
  pending[0].success({ latitude: 31.2371, longitude: 121.4833 });
  assert.equal(page.data.hasLocation, false);
  assert.equal(page.data.locationState, 'idle');
  assert.equal(app.globalData.lastLocation, null);
  assert.ok(!calls.showToast.some((s) => String(s.title).includes('已按距离排序')));
  t.mock.timers.tick(20000);
  assert.ok(!calls.showToast.some((s) => String(s.title).includes('定位暂不可用')));

  // 切城后重新定位，旧请求回调（含明确拒绝）也应被忽略
  app.globalData.city = 'shanghai';
  page.locate();
  const second = pending[1];
  app.globalData.city = 'beijing';
  app.globalData.lastLocation = null;
  second.fail({ errMsg: 'getLocation:fail auth deny' });
  assert.equal(page.data.hasLocation, false);
  assert.equal(page.data.locationState, 'idle');
  assert.ok(!calls.showToast.some((s) => String(s.title).includes('未授权定位')));
});

test('小程序模拟：定位超时后仍可再次点击定位（不残留并发锁）', async (t) => {
  const mock = createWxMock({});
  const pending = [];
  mock.wx.getLocation = (opts) => {
    pending.push(opts);
  };
  const { page, calls, app } = loadPage('pages/nearby/nearby.js', {
    wxMock: mock,
    config: { dataBaseUrl: '', cloudEnv: '' },
  });
  page.onLoad();
  await flush(3);
  t.mock.timers.enable({ apis: ['setTimeout'] });

  page.locate();
  t.mock.timers.tick(15000);
  assert.equal(page.data.locationState, 'unavailable');
  assert.equal(pending.length, 1);

  page.locate();
  assert.equal(pending.length, 2);
  pending[1].success({ latitude: 31.2371, longitude: 121.4833 });
  assert.equal(page.data.locationState, 'granted');
  assert.equal(page.data.hasLocation, true);
  assert.deepEqual(app.globalData.lastLocation, { latitude: 31.2371, longitude: 121.4833 });
  assert.ok(calls.showToast.some((s) => String(s.title).includes('已按距离排序')));

  // 超时前第一次请求的迟到失败回调不应覆盖成功状态
  pending[0].fail({ errMsg: 'getLocation:fail timeout' });
  assert.equal(page.data.locationState, 'granted');
  assert.equal(page.data.hasLocation, true);
});

test('小程序模拟：附近页等级/距离筛选与清除筛选', async () => {
  const mock = createWxMock({ location: { latitude: 31.2371, longitude: 121.4833 } });
  const { page, calls } = loadPage('pages/nearby/nearby.js', { wxMock: mock });
  page.onLoad();
  await flush(3);

  // 未定位时按距离筛选应提示先定位
  page.setRadiusFilter({ currentTarget: { dataset: { value: 3 } } });
  assert.ok(calls.showToast.some((t) => /先定位/.test(String(t.title)) && /距离筛选/.test(String(t.title))));
  assert.equal(page.data.radiusFilter, 0);

  page.setLevelFilter({ currentTarget: { dataset: { value: 'main-many' } } });
  assert.ok(page.data.stores.length > 0);
  assert.ok(page.data.stores.every((s) => ['main', 'many'].includes(s.arknights_level)));
  page.toggleVerifyFilter();
  assert.equal(page.data.verifyFilter, 'verified');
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
  assert.equal(page.data.verifyFilter, 'all');
  assert.equal(page.data.radiusFilter, 0);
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
