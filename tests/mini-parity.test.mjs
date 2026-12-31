import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import {
  clearMiniCache,
  createWxMock,
  flush,
  loadMiniModule,
  loadPage,
} from './helpers/miniprogram-harness.mjs';
import {
  ensureEmptyCity,
  expectedStoreHits as sourceStoreHits,
  loadNationalFresh,
} from './helpers/mini-city-expectations.mjs';

const require = createRequire(import.meta.url);
const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const MINI = path.join(ROOT, 'miniprogram');
const national = require('../miniprogram/utils/national.js');
const recordScope = require('../miniprogram/utils/record-scope.js');
const snapshotCodec = require('../miniprogram/utils/snapshot-codec.js');
const snapshot = snapshotCodec.decodeSnapshot(require('../miniprogram/snapshots/national.js'));

// 本文件的跨页回归用同一份存储、同一份 app 对象在页间切换，模拟真实模拟器会话；
// 只验证本机 devtools/develop 离线链路，不发真实请求，不降低任何断言。
// 期望值均从 national 快照与 data/ 源数据动态推导，避免后续扩店导致固定计数/固定城市/固定版本过期。

const VISIBLE_VERIFICATIONS = new Set(['corroborated', 'reviewed', 'published', 'dormant']);

function readJsonDir(rel) {
  const dir = path.join(ROOT, rel);
  return fs
    .readdirSync(dir)
    .filter((name) => name.endsWith('.json'))
    .map((name) => JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8')));
}

function loadSource() {
  const cities = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/cities.json'), 'utf8'));
  const stores = readJsonDir('data/stores');
  const observations = readJsonDir('data/observations');
  const boxes = readJsonDir('data/catalog/boxes');
  const visibleStores = stores.filter(
    (store) => VISIBLE_VERIFICATIONS.has(store.verification) && store.status !== 'closed'
  );
  const visibleByCity = {};
  for (const city of cities) visibleByCity[city.id] = 0;
  for (const store of visibleStores) {
    visibleByCity[store.city] = (visibleByCity[store.city] || 0) + 1;
  }
  return { cities, stores, visibleStores, observations, boxes, visibleByCity };
}

const SOURCE = loadSource();

function expectedStoreHits(cityId, query, options = {}) {
  return sourceStoreHits(cityId, query, options);
}

function cityNameOf(cityId) {
  const meta = national.listCities().find((city) => city.id === cityId);
  return meta ? meta.name : '';
}

function withinBounds(center, bounds) {
  return (
    center.lat >= bounds[1] &&
    center.lat <= bounds[3] &&
    center.lng >= bounds[0] &&
    center.lng <= bounds[2]
  );
}

function pickKeyword() {
  const preferred = '三月兽';
  if (expectedStoreHits(null, preferred).length > 0) return preferred;
  const sample = national.allStores()[0];
  return sample ? sample.name : preferred;
}

const KEYWORD = pickKeyword();

function devtoolsMock(storage = {}) {
  const mock = createWxMock({ storage });
  mock.wx.getDeviceInfo = () => ({ platform: 'devtools' });
  return mock;
}

function developMock(storage = {}) {
  const mock = createWxMock({ storage });
  mock.wx.getAccountInfoSync = () => ({ miniProgram: { envVersion: 'develop' } });
  return mock;
}

function createSession(storage = {}, env = 'devtools') {
  const mock = env === 'develop' ? developMock({ ...storage }) : devtoolsMock({ ...storage });
  const app = { globalData: { city: national.defaultCity() } };
  globalThis.getApp = () => app;
  globalThis.wx = mock.wx;
  return {
    mock,
    app,
    storage: mock.storage,
    calls: mock.calls,
    open(pagePath, options = {}) {
      // 每个页面都重新加载，但共享同一个 mock wx（同一份存储与调用计数）和同一 app 对象。
      // loadPage 会重置 globalThis.getApp，这里恢复为跨页共享的 app 实例。
      const loaded = loadPage(pagePath, {
        wxMock: mock,
        appData: options.appData || { city: app.globalData.city },
        config: { dataBaseUrl: 'https://cdn.invalid.example/arkmap', cloudEnv: 'prod-env', ...(options.config || {}) },
      });
      globalThis.getApp = () => app;
      globalThis.wx = mock.wx;
      return loaded;
    },
  };
}

function event(dataset, value) {
  const out = { currentTarget: { dataset: dataset || {} } };
  if (value !== undefined) out.detail = { value };
  return out;
}

function assertOffline(calls) {
  assert.equal(calls.request.length, 0, '开发/模拟器态不得发起 HTTP 请求');
  assert.equal(calls.cloud.length, 0, '开发/模拟器态不得调用云函数');
}

test('app onLaunch：devtools 首次打开读取快照城市且不发云请求', async () => {
  const cities = national.listCities();
  const saved = cities.find((city) => city.id !== national.defaultCity()) || cities[0];
  const session = createSession({ 'arkmap:currentCity': saved.id });
  clearMiniCache();
  let appDef = null;
  globalThis.App = (definition) => {
    appDef = definition;
  };
  loadMiniModule('app.js');
  appDef.onLaunch.call(appDef);
  assert.equal(appDef.globalData.city, saved.id);
  assert.equal(session.calls.cloud.length, 0);
  assert.equal(session.calls.request.length, 0);
});

test('跨页实测：同一存储下 默认城→城市页切城→附近页刷新→空城→全国搜索→盒号', async (t) => {
  const emptyFixture = ensureEmptyCity(t);
  const nat = emptyFixture.national;
  const cities = nat.listCities();
  const defaultCity = nat.defaultCity();
  const defaultMeta = cities.find((city) => city.id === defaultCity);
  const defaultCount = nat.city(defaultCity).cityPkg.stores.length;
  const session = createSession();
  // 1. 附近页首屏：默认城市按快照计数，离线
  const nearby = session.open('pages/nearby/nearby.js');
  nearby.page.onLoad();
  await flush(3);
  assert.equal(nearby.page.data.city, defaultCity);
  assert.equal(nearby.page.data.cityName, defaultMeta.name);
  assert.equal(nearby.page.data.stores.length, defaultCount);
  assert.equal(nearby.page.data.totalCount, defaultCount);
  assert.equal(nearby.page.data.isEmptyCity, defaultCount === 0);
  assertOffline(session.calls);

  // 2. 进城市页：城市总数/空城数/各城门店数均与 national 快照一致；切一个非默认有店城市
  nearby.page.goCities();
  assert.equal(session.calls.navigateTo[0].url, '/pages/cities/cities');
  const cityPage = session.open('pages/cities/cities.js');
  cityPage.page.onLoad();
  await flush(3);
  assert.equal(cityPage.page.data.cities.length, cities.length);
  assert.equal(
    cityPage.page.data.cities.filter((c) => c.storeCount === 0).length,
    cities.filter((c) => c.count === 0).length
  );
  for (const city of cities) {
    const row = cityPage.page.data.cities.find((c) => c.key === city.id);
    assert.ok(row, `城市页应包含 ${city.id}`);
    assert.equal(row.storeCount, city.count, `城市页门店数应与快照一致: ${city.id}`);
  }
  const targetCity =
    cities.find((city) => city.id !== defaultCity && city.count > 0) ||
    cities.find((city) => city.count > 0) ||
    cities[0];
  assert.ok(targetCity, '快照应至少包含一个城市');
  cityPage.page.chooseCity(event({ city: targetCity.id }));
  assert.equal(session.storage.get('arkmap:currentCity'), targetCity.id);
  assert.equal(session.app.globalData.city, targetCity.id);
  assert.equal(session.calls.switchTab[0].url, '/pages/nearby/nearby');

  // 3. 返回同一附近页实例：onShow 刷新为目标城市，地图中心落在该城范围
  nearby.page.onShow();
  await flush(3);
  assert.equal(nearby.page.data.city, targetCity.id);
  assert.equal(nearby.page.data.cityName, targetCity.name);
  assert.equal(nearby.page.data.stores.length, targetCity.count);
  assert.equal(nearby.page.data.isEmptyCity, targetCity.count === 0);
  assert.ok(withinBounds(nearby.page.data.mapCenter, targetCity.bounds), '地图中心应在目标城市范围内');
  assertOffline(session.calls);

  // 4. 若存在空城：切空城后 0 家、空城提示、无标记、地图中心在空城范围
  const emptyCity = cities.find((city) => city.count === 0);
  assert.ok(emptyCity, '至少应有一个空城（真实空城或隔离 fixture）');
  {
    const cityPage2 = session.open('pages/cities/cities.js');
    cityPage2.page.onLoad();
    await flush(2);
    cityPage2.page.chooseCity(event({ city: emptyCity.id }));
    nearby.page.onShow();
    await flush(3);
    assert.equal(nearby.page.data.city, emptyCity.id);
    assert.equal(nearby.page.data.cityName, emptyCity.name);
    assert.equal(nearby.page.data.stores.length, 0);
    assert.equal(nearby.page.data.totalCount, 0);
    assert.equal(nearby.page.data.isEmptyCity, true);
    assert.equal(nearby.page.data.markers.length, 0);
    assert.ok(withinBounds(nearby.page.data.mapCenter, emptyCity.bounds), '空城地图中心应按城市边界');
  }
  const currentCity = emptyCity;
  const isFixtureEmpty = Boolean(emptyFixture.isFixture && currentCity.id === emptyFixture.id);

  // 5. 从附近页搜索入口进入搜索页：写入范围提示 national，搜索页自动全国
  nearby.page.goSearch();
  assert.equal(session.storage.get('arkmap:searchScope'), 'national');
  assert.equal(session.calls.switchTab.at(-1).url, '/pages/search/search');
  const search = session.open('pages/search/search.js');
  search.page.onLoad();
  await flush(2);
  search.page.onShow();
  await flush(3);
  assert.equal(search.page.data.city, currentCity.id);
  assert.equal(search.page.data.cityName, currentCity.name);
  assert.equal(search.page.data.scope, 'national');
  const nationalTotal = nat.allStores().length;
  assert.equal(search.page.data.stores.length, nationalTotal, '全国范围展示快照全部公开门店');
  assert.equal(search.page.data.storesTitle, nationalTotal + ' 家门店 · 全国');

  // 6. 本城搜索：空城不跨城误命中；切回全国按源数据动态命中并标注城市
  search.page.switchScope(event({ scope: 'city' }));
  assert.equal(search.page.data.scope, 'city');
  const cityExpected = isFixtureEmpty ? [] : expectedStoreHits(currentCity.id, KEYWORD);
  if (currentCity.count === 0) {
    assert.equal(search.page.data.stores.length, 0);
    assert.equal(search.page.data.storeEmpty.kind, 'city-empty');
    search.page.onInput({ detail: { value: KEYWORD } });
    assert.equal(search.page.data.stores.length, 0, '空城本城搜索不得跨城命中');
    assert.notEqual(search.page.data.storeEmpty.kind, 'box-unknown');
  } else {
    search.page.onInput({ detail: { value: KEYWORD } });
    assert.deepEqual(
      search.page.data.stores.map((s) => s.id).sort(),
      cityExpected,
      '本城命中应与源数据一致'
    );
  }
  search.page.switchScope(event({ scope: 'national' }));
  search.page.onInput({ detail: { value: KEYWORD } });
  const nationalHits = search.page.data.stores;
  const expectedNational = expectedStoreHits(null, KEYWORD, { excludeCity: emptyFixture.isFixture ? emptyFixture.id : '' });
  assert.ok(expectedNational.length > 0, '关键词应至少命中一家公开门店');
  assert.deepEqual(
    nationalHits.map((s) => s.id).sort(),
    expectedNational,
    '全国命中应与源数据一致'
  );
  const names = new Set(cities.map((city) => city.name));
  assert.ok(nationalHits.every((s) => s.cityText && names.has(s.cityText)), '全国结果应标注合法城市名');
  assert.equal(search.page.data.storesTitle, expectedNational.length + ' 家门店 · 全国');

  // 7. 盒号：有分店记录的盒号全国精准命中；无分店记录的盒号提示已收录无分店记录
  const boxes = nat.boxes();
  const boxOptions = { excludeCity: emptyFixture.isFixture ? emptyFixture.id : '' };
  const boxWithRecords = boxes.find((box) => expectedStoreHits(null, box.box_no, boxOptions).length > 0);
  const boxWithoutRecords = boxes.find((box) => expectedStoreHits(null, box.box_no, boxOptions).length === 0);
  if (boxWithRecords) {
    search.page.onInput({ detail: { value: boxWithRecords.box_no } });
    const boxHits = expectedStoreHits(null, boxWithRecords.box_no, boxOptions);
    assert.deepEqual(
      search.page.data.stores.map((s) => s.id).sort(),
      boxHits,
      '有分店记录的盒号全国命中应与源数据一致'
    );
    assert.ok(search.page.data.stores.every((s) => s.cityText === cityNameOf(s.city)));
    const cityWithoutBox = cities.find((city) => expectedStoreHits(city.id, boxWithRecords.box_no).length === 0);
    if (cityWithoutBox) {
      search.page.switchScope(event({ scope: 'city' }));
      search.page.onInput({ detail: { value: boxWithRecords.box_no } });
      assert.equal(search.page.data.stores.length, 0, '无该盒号分店记录的城市不得误命中');
      assert.equal(search.page.data.storeEmpty.kind, 'box-no-record');
      assert.match(search.page.data.storeEmpty.title, /已收录该盒号，暂无分店记录/);
    }
  }
  if (boxWithoutRecords) {
    search.page.switchScope(event({ scope: 'national' }));
    search.page.onInput({ detail: { value: boxWithoutRecords.box_no } });
    assert.equal(search.page.data.stores.length, 0, '无分店记录的盒号不得伪造门店');
    assert.equal(search.page.data.storeEmpty.kind, 'box-no-record');
    assert.match(search.page.data.storeEmpty.title, /已收录该盒号，暂无分店记录/);
    assert.doesNotMatch(search.page.data.storeEmpty.title, /盒号目录暂无此号/);
  }

  // 8. 点全国结果进详情，不改当前城市与存储
  search.page.switchScope(event({ scope: 'national' }));
  search.page.onInput({ detail: { value: KEYWORD } });
  const detailId = search.page.data.stores[0].id;
  search.page.openStore(event({ id: detailId }));
  const detailUrl = session.calls.navigateTo.at(-1).url;
  assert.equal(detailUrl, '/pages/store/store?id=' + encodeURIComponent(detailId));
  assert.equal(session.app.globalData.city, currentCity.id, '详情跳转不得改写当前城市');
  assert.equal(session.storage.get('arkmap:currentCity'), currentCity.id);

  assertOffline(session.calls);
});

test('跨页实测：城市搜索本城/全国动态命中；跨城详情收藏路线与路线页 onShow 刷新', async () => {
  const cities = national.listCities();
  const nonEmptyCities = cities.filter((city) => city.count > 0);
  const defaultCity = national.defaultCity();
  const targetCity =
    nonEmptyCities.find((city) => city.id !== defaultCity) || nonEmptyCities[0] || cities[0];
  const targetPkg = national.city(targetCity.id).cityPkg;
  const session = createSession({ 'arkmap:currentCity': targetCity.id }, 'develop');
  session.app.globalData.city = targetCity.id;

  // 1. 搜索页：本城按快照计数；关键词本城/全国按源数据动态命中
  const search = session.open('pages/search/search.js');
  search.page.onLoad();
  await flush(2);
  search.page.onShow();
  await flush(3);
  assert.equal(search.page.data.city, targetCity.id);
  assert.equal(search.page.data.cityName, targetCity.name);
  assert.equal(search.page.data.scope, 'city');
  assert.equal(search.page.data.stores.length, targetPkg.stores.length);
  const cityHits = expectedStoreHits(targetCity.id, KEYWORD);
  search.page.onInput({ detail: { value: KEYWORD } });
  assert.deepEqual(search.page.data.stores.map((s) => s.id).sort(), cityHits);
  assert.equal(search.page.data.storesTitle, cityHits.length + ' 家门店 · ' + targetCity.name);
  search.page.switchScope(event({ scope: 'national' }));
  const nationalHits = expectedStoreHits(null, KEYWORD);
  assert.deepEqual(search.page.data.stores.map((s) => s.id).sort(), nationalHits);
  const hitCities = new Set(search.page.data.stores.map((s) => s.city));
  if (hitCities.size > 1) {
    assert.ok(search.page.data.stores.some((s) => s.city !== targetCity.id), '全国命中应包含跨城结果');
  }

  // 2. 盒号模式：本城选盒号按源数据返回分店或空提示；无记录盒号不伪造门店
  const boxes = national.boxes();
  search.page.switchScope(event({ scope: 'city' }));
  search.page.switchMode(event({ mode: 'box' }));
  const boxCityEmpty = boxes.find((box) => expectedStoreHits(targetCity.id, box.box_no).length === 0);
  if (boxCityEmpty) {
    search.page.onInput({ detail: { value: boxCityEmpty.box_no } });
    assert.ok(
      search.page.data.boxes.some((b) => b.id === boxCityEmpty.id),
      '盒号模式应按盒号检索到目录条目'
    );
    search.page.selectBox(event({ id: boxCityEmpty.id }));
    assert.equal(search.page.data.boxStores.length, 0, '本城无该盒号分店记录');
    assert.match(search.page.data.selectedBoxEmptyNote, /当前城市暂无该盒号的分店记录/);
  }
  const boxWithoutRecords = boxes.find((box) => expectedStoreHits(null, box.box_no).length === 0);
  if (boxWithoutRecords && (!boxCityEmpty || boxWithoutRecords.id !== boxCityEmpty.id)) {
    search.page.onInput({ detail: { value: boxWithoutRecords.box_no } });
    assert.ok(search.page.data.boxes.some((b) => b.id === boxWithoutRecords.id));
    search.page.selectBox(event({ id: boxWithoutRecords.id }));
    assert.equal(search.page.data.boxStores.length, 0);
    assert.match(search.page.data.selectedBoxEmptyNote, /记录不代表实时库存/);
  }

  // 3. 跨城/本城详情：按实际 id 离线加载，收藏/路线写入所属城市
  const detailStore =
    targetPkg.stores.find((store) => !recordScope.isStaleRelocationStore(store)) || targetPkg.stores[0];
  assert.ok(detailStore, '目标城市应有公开门店用于详情验证');
  const store = session.open('pages/store/store.js');
  store.page.onLoad({ id: detailStore.id });
  await flush(4);
  assert.equal(store.page.data.loading, false);
  assert.equal(store.page.data.error, '');
  assert.equal(store.page.data.store.id, detailStore.id);
  assert.equal(store.page.data.store.city, targetCity.id);
  assert.equal(store.page.data.cityId, targetCity.id);
  assert.equal(store.page.data.cityName, targetCity.name);
  assert.equal(store.page.data.source, 'bundled');
  store.page.toggleFavorite();
  store.page.toggleRoute();
  assert.equal(store.page.data.isFavorite, true);
  assert.equal(store.page.data.isRoute, true);
  const saved = JSON.parse(session.storage.get('arkmap:trips.v1'));
  assert.deepEqual(saved.cities[targetCity.id].favorites, [detailStore.id]);
  assert.deepEqual(saved.cities[targetCity.id].route, [detailStore.id]);

  // 4. 进路线页（同一存储），移出路线；返回详情 onShow 自动刷新为未加入路线、收藏保留
  store.page.openRoute();
  assert.equal(
    session.calls.navigateTo.at(-1).url,
    '/pages/trips/trips?city=' + targetCity.id + '&tab=route'
  );
  const trips = session.open('pages/trips/trips.js');
  await trips.page.onLoad({ city: targetCity.id, tab: 'route' });
  await flush(3);
  assert.equal(trips.page.data.city, targetCity.id);
  assert.equal(trips.page.data.cityName, targetCity.name);
  assert.equal(trips.page.data.routeCount, 1);
  assert.equal(trips.page.data.favoriteCount, 1);
  assert.equal(trips.page.data.routeSummary, '1. ' + detailStore.name);
  assert.equal(trips.page.data.cities.length, cities.length);
  trips.page.removeStop(event({ id: detailStore.id }));
  await flush(1);
  assert.equal(trips.page.data.routeCount, 0);
  store.page.onShow();
  assert.equal(store.page.data.isRoute, false, '路线页移除后详情 onShow 应刷新');
  assert.equal(store.page.data.isFavorite, true, '收藏不受路线移除影响');
  assert.deepEqual(JSON.parse(session.storage.get('arkmap:trips.v1')).cities[targetCity.id].route, []);

  // 5. 再通过路线页加回路线，详情 onShow 刷新为已加入
  trips.page.toggleStop(event({ id: detailStore.id }));
  await flush(1);
  assert.equal(trips.page.data.routeCount, 1);
  store.page.onShow();
  assert.equal(store.page.data.isRoute, true, '路线页加入后详情 onShow 应刷新');

  assertOffline(session.calls);
});

test('开发环境投稿只本地：填写全新店字段后只显示摘要，不写存储、不发云请求、不生成回执', async (t) => {
  const emptyFixture = ensureEmptyCity(t);
  const nat = emptyFixture.national;
  const cities = nat.listCities();
  const emptyCity = cities.find((city) => city.count === 0);
  assert.ok(emptyCity, '至少应有一个空城（真实空城或隔离 fixture）');
  const city = emptyCity;
  const cityCount = nat.city(city.id).cityPkg.stores.length;
  const session = createSession({}, 'develop');
  session.app.globalData.city = city.id;
  const submit = session.open('pages/submit/submit.js');
  submit.page.onLoad({ type: 'new-store', city: city.id });
  await flush(2);
  assert.equal(submit.page.data.isLocalPreview, true);
  assert.equal(submit.page.data.previewNotice, '本地验证，不会公开提交');
  assert.equal(submit.page.data.cityName, city.name);
  assert.equal(submit.page.data.cityStoreCount, cityCount);
  assert.equal(submit.page.data.emptyCity, cityCount === 0);
  assert.equal(submit.page.data.showWebFallback, false, '本地验证不弹网页投稿回退');
  assert.equal(submit.page.data.form.city, city.id);

  const keysBefore = [...session.storage.keys()].sort();
  const setField = (field, value) =>
    submit.page.onFieldInput({ currentTarget: { dataset: { field } }, detail: { value } });
  setField('name', city.name + '本地验证测试店');
  setField('address', city.name + '市测试区测试路 1 号');
  setField('source_url', 'https://example.com/mini-preview');
  submit.page.onProductsChange({ detail: { value: ['pass'] } });
  submit.page.onPrivacyChange({ detail: { value: ['ack'] } });
  assert.deepEqual(submit.page.validate(), []);

  await submit.page.submit();
  await flush(3);
  assert.equal(submit.page.data.previewValidated, true);
  assert.equal(submit.page.data.errors.length, 0);
  assert.ok(submit.page.data.previewSummary.some((line) => line.includes(city.name)));
  assert.ok(submit.page.data.previewSummary.some((line) => line.includes(city.name + '本地验证测试店')));
  assert.equal(submit.page.data.pendingSubmission, null);
  assert.equal(submit.page.data.sessionLocked, false);
  assert.equal(session.calls.showModal.some((m) => m.title === '提交成功'), false);
  assert.deepEqual([...session.storage.keys()].sort(), keysBefore, '不得新增投稿会话/待发送存储');
  assertOffline(session.calls);

  // 本地验证的 retryPending 只提示，不发送
  await submit.page.retryPending();
  assert.equal(session.calls.cloud.length, 0);
  assert.ok(session.calls.showModal.some((m) => m.title === '本地验证模式'));

  // 无 id 的空城详情提示，不伪造门店
  const store = session.open('pages/store/store.js');
  store.page.onLoad({ city: city.id });
  await flush(2);
  if (cityCount === 0) {
    assert.equal(store.page.data.emptyCity, true);
    assert.equal(store.page.data.store, null);
    assert.equal(store.page.data.error, '该城市暂未收录门店，可切换其他城市查看');
  } else {
    assert.equal(store.page.data.store, null);
    assert.match(store.page.data.error, /缺少门店信息/);
  }
});

test('快照契约：版本/时间/城市/门店/盒号均与 national 及源数据动态一致', () => {
  assert.equal(snapshot.version, national.version());
  assert.match(snapshot.version, /^\d{4}\.\d{2}\.\d{2}-[a-f0-9]{8}$/);
  assert.equal(snapshot.manifest.version, snapshot.version);
  assert.equal(snapshot.catalog.version, snapshot.version);
  assert.equal(snapshot.generated_at, snapshot.manifest.generated_at);
  assert.match(snapshot.generated_at, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/);
  assert.ok(!Number.isNaN(Date.parse(snapshot.generated_at)), '统计时间应为合法时间');

  const stores = national.allStores();
  assert.equal(stores.length, SOURCE.visibleStores.length);
  assert.deepEqual(
    stores.map((store) => store.id).sort(),
    SOURCE.visibleStores.map((store) => store.id).sort(),
    '快照公开门店应与源数据可见门店一致'
  );
  assert.deepEqual(
    Object.keys(snapshot.stores).sort(),
    SOURCE.visibleStores.map((store) => store.id).sort()
  );
  // 解码后完整门店详情与 national.detail / city 数据逐字段一致。
  for (const store of SOURCE.visibleStores) {
    const detail = national.detail(store.id);
    assert.equal(detail.source, 'bundled');
    assert.equal(detail.stale, false);
    assert.deepEqual(detail.detail, snapshot.stores[store.id], `门店详情应与快照解码一致: ${store.id}`);
    assert.equal(snapshot.stores[store.id].id, store.id);
    assert.equal(snapshot.stores[store.id].city, store.city);
    assert.equal(snapshot.packages[store.city].stores.some((s) => s.id === store.id), true, `城市包应包含门店: ${store.id}`);
  }
  for (const city of snapshot.cities) {
    const pkg = national.city(city.id).cityPkg;
    assert.deepEqual(pkg, snapshot.packages[city.id], `城市包应与快照解码一致: ${city.id}`);
  }
  const cities = national.listCities();
  assert.equal(cities.length, SOURCE.cities.length);
  for (const city of cities) {
    const expected = SOURCE.visibleByCity[city.id] || 0;
    assert.equal(city.count, expected, `城市计数应与源数据一致: ${city.id}`);
    const pkg = national.city(city.id).cityPkg;
    assert.equal(pkg.store_count, expected);
    assert.equal(pkg.stores.length, expected);
    if (expected === 0) {
      assert.deepEqual(pkg.stores, [], '空城绝不回退其他城市');
      assert.deepEqual(pkg.observations, [], '空城不应包含目击记录');
    }
  }
  assert.equal(snapshot.manifest.counts.visible_stores, SOURCE.visibleStores.length);
  assert.equal(snapshot.manifest.counts.stores, SOURCE.visibleStores.length);

  const boxes = national.boxes();
  assert.equal(boxes.length, SOURCE.boxes.length);
  assert.deepEqual(boxes.map((b) => b.id).sort(), SOURCE.boxes.map((b) => b.id).sort());
  assert.equal(snapshot.manifest.counts.boxes, boxes.length);
  assert.ok(boxes.every((box) => typeof box.box_no === 'string' && box.box_no.length > 0));
});
