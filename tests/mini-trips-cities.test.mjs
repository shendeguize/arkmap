import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createWxMock,
  flush,
  loadMiniModule,
  loadPage,
} from './helpers/miniprogram-harness.mjs';

const STORAGE_KEY = 'arkmap:trips.v1';

function event(dataset) {
  return { currentTarget: { dataset: dataset || {} } };
}

function tripsStorage(cities) {
  return JSON.stringify({ version: 1, cities: cities });
}

async function openTrips(options = {}) {
  const mock = options.wxMock || createWxMock({ storage: options.storage || {} });
  const loaded = loadPage('pages/trips/trips.js', {
    wxMock: mock,
    config: { dataBaseUrl: '' },
    appData: { city: options.appCity || 'shanghai' },
  });
  await loaded.page.onLoad(options.query || {});
  await flush(2);
  return { ...loaded, mock };
}

function beijingStoreId() {
  loadMiniModule('utils/national.js');
  const national = loadMiniModule('utils/national.js');
  return national.city('beijing').cityPkg.stores[0].id;
}

function shenzhenStoreId() {
  const national = loadMiniModule('utils/national.js');
  return national.city('shenzhen').cityPkg.stores[0].id;
}

async function chooseGlobalCity(shared, city) {
  const citiesLoaded = loadPage('pages/cities/cities.js', {
    wxMock: shared.mock,
    config: { dataBaseUrl: '' },
    appData: { city: shared.app.globalData.city },
  });
  citiesLoaded.page.onLoad();
  await flush(2);
  globalThis.getApp = () => shared.app;
  citiesLoaded.page.chooseCity(event({ city }));
  await flush(1);
  return citiesLoaded;
}

test('其它城市入口：上海无收藏时从收藏页进入北京、查看并返回，不改全局城市', async () => {
  const bjId = beijingStoreId();
  const storage = {
    [STORAGE_KEY]: tripsStorage({ beijing: { favorites: [bjId], route: [] } }),
    'arkmap:currentCity': 'shanghai',
  };
  const { page, storage: store, app, calls } = await openTrips({
    storage,
    query: { city: 'shanghai', tab: 'favorites' },
    appCity: 'shanghai',
  });
  assert.equal(page.data.city, 'shanghai');
  assert.equal(page.data.favoriteCount, 0);
  assert.equal(page.data.otherCities.length, 1, '仅展示有记录的其他城市');
  assert.equal(page.data.otherCities[0].id, 'beijing');
  assert.equal(page.data.otherCities[0].name, '北京');
  assert.equal(page.data.otherCities[0].favorites, 1);
  assert.equal(page.data.otherCities[0].route, 0);
  assert.match(page.data.otherCities[0].favoritesText, /1 收藏/);
  assert.equal(page.data.otherCities.some((c) => c.id === 'shanghai'), false);

  page.selectViewCity(event({ city: 'beijing' }));
  await flush(2);
  assert.equal(page.data.city, 'beijing');
  assert.equal(page.data.cityName, '北京');
  assert.equal(page.data.favoriteCount, 1);
  assert.equal(page.data.favorites[0].id, bjId);
  assert.equal(page.data.isViewingOther, true);
  assert.equal(page.data.originCityName, '上海');
  assert.equal(store.get('arkmap:currentCity'), 'shanghai', '查看切换不写全局城市');
  assert.equal(app.globalData.city, 'shanghai', '查看切换不改全局城市');
  assert.equal(JSON.parse(store.get(STORAGE_KEY)).cities.beijing.favorites[0], bjId);
  assert.equal(JSON.parse(store.get(STORAGE_KEY)).cities.shanghai, undefined);

  // 打开详情返回后仍保持查看城市
  page.openStore(event({ id: bjId }));
  assert.match(calls.navigateTo[0].url, /^\/pages\/store\/store\?id=/);
  await page.onShow();
  await flush(2);
  assert.equal(page.data.city, 'beijing');
  assert.equal(page.data.favoriteCount, 1);

  // 返回上海
  page.selectViewCity(event({ city: 'shanghai' }));
  await flush(2);
  assert.equal(page.data.city, 'shanghai');
  assert.equal(page.data.cityName, '上海');
  assert.equal(page.data.favoriteCount, 0);
  assert.equal(page.data.isViewingOther, false);
  assert.equal(page.data.otherCities.length, 1);
  assert.equal(page.data.otherCities[0].id, 'beijing');
  assert.equal(store.get('arkmap:currentCity'), 'shanghai');
  assert.equal(app.globalData.city, 'shanghai');
});

test('路线标签同样可见：上海路线页展示北京路线并进入查看、单删/清空仅作用当前查看城', async () => {
  const bjId = beijingStoreId();
  const storage = {
    [STORAGE_KEY]: tripsStorage({ beijing: { favorites: [], route: [bjId] } }),
    'arkmap:currentCity': 'shanghai',
  };
  const { page, storage: store, mock } = await openTrips({
    storage,
    query: { city: 'shanghai', tab: 'route' },
  });
  assert.equal(page.data.routeCount, 0);
  assert.equal(page.data.otherCities.length, 1);
  assert.equal(page.data.otherCities[0].routeText, '1 路线');

  page.selectViewCity(event({ city: 'beijing' }));
  await flush(2);
  assert.equal(page.data.city, 'beijing');
  assert.equal(page.data.routeCount, 1);
  assert.equal(page.data.route[0].id, bjId);

  page.removeStop(event({ id: bjId }));
  assert.equal(page.data.routeCount, 0);
  assert.equal(JSON.parse(store.get(STORAGE_KEY)).cities.beijing, undefined, '删除最后一项后不残留空城市');
  assert.equal(page.data.otherCities.length, 0, '无记录城市不堆按钮');
  assert.equal(page.data.city, 'beijing', '仍停留在当前查看城');

  // 清空收藏只影响当前查看城，不影响其他城
  const shId = page.currentStores[0].id;
  page.toggleFavorite(event({ id: shId }));
  assert.equal(page.data.favoriteCount, 1);
  let pending = null;
  mock.wx.showModal = (opts) => {
    pending = opts;
  };
  page.clearFavorites();
  assert.ok(pending);
  pending.success({ confirm: true, cancel: false });
  assert.equal(page.data.favoriteCount, 0);
  page.selectViewCity(event({ city: 'shanghai' }));
  await flush(2);
  assert.equal(page.data.city, 'shanghai');
  assert.equal(page.data.otherCities.length, 0);
});

test('缺省/单城/错误ID/缺失存储兼容：不显示多余入口，非法切换不生效', async () => {
  // 无存储
  const empty = await openTrips({ storage: {} });
  assert.equal(empty.page.data.otherCities.length, 0);
  assert.equal(empty.page.data.city, 'shanghai');

  // 仅当前城有记录
  const shId = empty.page.currentStores[0].id;
  const single = await openTrips({
    storage: {
      [STORAGE_KEY]: tripsStorage({ shanghai: { favorites: [shId], route: [] } }),
    },
    query: { city: 'shanghai', tab: 'favorites' },
  });
  assert.equal(single.page.data.favoriteCount, 1);
  assert.equal(single.page.data.otherCities.length, 0);

  // 错误 ID 不应切换，也不应写存储
  const before = single.storage.get(STORAGE_KEY);
  single.page.selectViewCity(event({ city: 'bad city!' }));
  assert.equal(single.page.data.city, 'shanghai');
  assert.match(single.page.data.notice, /无效/);
  single.page.selectViewCity(event({}));
  assert.equal(single.page.data.city, 'shanghai');
  assert.equal(single.storage.get(STORAGE_KEY), before);
  assert.equal(single.storage.get('arkmap:currentCity'), undefined, '切换不写全局城市');

  // 有记录的城市加载失败时提示错误而不污染数据
  single.page.selectViewCity(event({ city: 'beijing' }));
  await flush(2);
  assert.equal(single.page.data.city, 'beijing');
  assert.equal(single.storage.get(STORAGE_KEY), before);
});

test('跨城隔离：查看北京时不合并路线，切回上海后操作仅作用上海', async () => {
  const bjId = beijingStoreId();
  const storage = {
    [STORAGE_KEY]: tripsStorage({
      beijing: { favorites: [bjId], route: [] },
    }),
    'arkmap:currentCity': 'shanghai',
  };
  const { page, storage: store } = await openTrips({
    storage,
    query: { city: 'shanghai', tab: 'route' },
  });
  page.selectViewCity(event({ city: 'beijing' }));
  await flush(2);
  const shId = (await (async () => {
    page.selectViewCity(event({ city: 'shanghai' }));
    await flush(2);
    return page.currentStores[0].id;
  })());
  page.toggleStop(event({ id: shId }));
  assert.equal(page.data.routeCount, 1);
  const saved = JSON.parse(store.get(STORAGE_KEY));
  assert.deepEqual(saved.cities.shanghai.route, [shId]);
  assert.deepEqual(saved.cities.beijing.favorites, [bjId]);
  assert.deepEqual(saved.cities.beijing.route, []);
});

test('跨城加载失败后返回原城：恢复原城内容、清除错误并同步内部城市，重试与分享不串城', async () => {
  const bjId = beijingStoreId();
  const shId = 'store-sh-001';
  const storage = {
    'arkmap:currentCity': 'shanghai',
    [STORAGE_KEY]: tripsStorage({
      beijing: { favorites: [bjId], route: [] },
      shanghai: { favorites: [shId], route: [] },
    }),
  };
  const { page, storage: store } = await openTrips({
    storage,
    query: { city: 'shanghai', tab: 'favorites' },
  });
  assert.equal(page.data.city, 'shanghai');
  assert.equal(page.data.favoriteCount, 1);

  page.fetchCity = async () => { throw new Error('offline'); };
  page.selectViewCity(event({ city: 'beijing' }));
  await flush(2);
  assert.notEqual(page.data.error, '');
  assert.equal(page.city, 'beijing');

  page.selectViewCity(event({ city: 'shanghai' }));
  await flush(2);
  assert.equal(page.data.city, 'shanghai');
  assert.equal(page.data.cityName, '上海');
  assert.equal(page.data.error, '', '失败错误态应清除');
  assert.equal(page.data.loading, false);
  assert.equal(page.city, 'shanghai', 'this.city 应同步回原城');
  assert.equal(page.data.favoriteCount, 1);
  assert.equal(page.data.favorites[0].id, shId);
  assert.equal(page._loaded, true);
  assert.equal(page._loadedCity, 'shanghai');
  assert.equal(page.data.sharePreview, null);
  assert.equal(store.get('arkmap:currentCity'), 'shanghai');

  // 重试路径：真正失败的场景下重试仍按当前查看城加载
  let calls = [];
  page.fetchCity = async (city) => { calls.push(city); throw new Error('offline'); };
  page._loaded = false;
  await page.load();
  assert.deepEqual(calls, ['shanghai']);
  assert.notEqual(page.data.error, '');
  page.fetchCity = async (city) => { calls.push(city); return (await loadMiniModule('utils/national.js')).city(city); };
  await page.load();
  assert.equal(calls.at(-1), 'shanghai');
  assert.equal(page.data.error, '');
  assert.equal(page.city, 'shanghai');
  assert.equal(page.data.favoriteCount, 1);
});

test('加载中 onShow 去重且迟到旧城响应被丢弃', async () => {
  const storage = {
    'arkmap:currentCity': 'shanghai',
    [STORAGE_KEY]: tripsStorage({ beijing: { favorites: [beijingStoreId()], route: [] } }),
  };
  const { page } = await openTrips({ storage, query: { city: 'shanghai', tab: 'favorites' } });
  const nat = loadMiniModule('utils/national.js');
  const calls = [];
  const pend = [];
  page.fetchCity = (city) => {
    calls.push(city);
    return new Promise((resolve, reject) => pend.push({ city, resolve, reject }));
  };
  page.selectViewCity(event({ city: 'beijing' }));
  const c1 = calls.length;
  const shown1 = page.onShow();
  const shown2 = page.onShow();
  await flush(2);
  assert.equal(calls.length, c1, '加载中重复 onShow 不应重复请求');
  assert.equal(shown1, shown2, '重复 onShow 复用同一加载 Promise');

  // 切到另一城后，旧城迟到响应不能覆盖
  page.selectViewCity(event({ city: 'shanghai' }));
  const staleBj = pend.find((p) => p.city === 'beijing');
  staleBj.resolve(nat.city('beijing'));
  await flush(3);
  assert.equal(page.data.city, 'shanghai');
  assert.equal(page.data.cityName, '上海');
  assert.equal(page.data.loading, false);
  assert.equal(page.data.error, '');

  // 旧城失败也不应污染当前城
  page.selectViewCity(event({ city: 'beijing' }));
  page.selectViewCity(event({ city: 'fuzhou' }));
  const bjP = pend.find((p) => p.city === 'beijing');
  const fzP = pend.find((p) => p.city === 'fuzhou');
  fzP.resolve(nat.city('fuzhou'));
  await flush(3);
  bjP.reject(new Error('stale fail'));
  await flush(3);
  assert.equal(page.data.city, 'fuzhou');
  assert.equal(page.data.cityName, '福州');
  assert.equal(page.data.error, '');
  assert.equal(page.data.loading, false);
  assert.equal(page.city, 'fuzhou');
});

test('外部切换全局城市后释放查看覆盖：onShow 跟随新全局城市并清空旧查看状态', async () => {
  const bjId = beijingStoreId();
  const szId = shenzhenStoreId();
  const storage = {
    'arkmap:currentCity': 'shanghai',
    [STORAGE_KEY]: tripsStorage({ beijing: { favorites: [bjId], route: [] } }),
  };
  const shared = await openTrips({
    storage,
    appCity: 'shanghai',
  });
  const { page, storage: store, app } = shared;
  assert.equal(page.data.city, 'shanghai');

  page.selectViewCity(event({ city: 'beijing' }));
  await flush(2);
  assert.equal(page.data.city, 'beijing');
  assert.equal(page.data.favoriteCount, 1);
  assert.equal(page.data.isViewingOther, true);
  assert.equal(app.globalData.city, 'shanghai', '查看切换不改全局城市');
  assert.equal(store.get('arkmap:currentCity'), 'shanghai');

  const cities = await chooseGlobalCity(shared, 'shenzhen');
  assert.equal(app.globalData.city, 'shenzhen');
  assert.equal(store.get('arkmap:currentCity'), 'shenzhen');
  assert.match(cities.calls.switchTab[0].url, /\/pages\/nearby\/nearby$/);

  await page.onShow();
  await flush(2);
  assert.equal(page._viewCityOverride, '', '应释放旧查看覆盖');
  assert.equal(page._viewCityBaseGlobal, '', '应清空旧全局基线');
  assert.equal(page.data.city, 'shenzhen');
  assert.equal(page.data.cityName, '深圳');
  assert.equal(page.data.isViewingOther, false);
  assert.equal(page.data.sharePreview, null);
  assert.equal(page.data.notice, '');
  assert.equal(page.city, 'shenzhen');
  assert.equal(store.get('arkmap:currentCity'), 'shenzhen');
  assert.equal(JSON.parse(store.get(STORAGE_KEY)).cities.beijing.favorites[0], bjId);
  assert.equal(JSON.parse(store.get(STORAGE_KEY)).cities.shenzhen, undefined);
  assert.equal(JSON.parse(store.get(STORAGE_KEY)).cities.beijing.favorites.includes(szId), false);
});

test('查看别城收藏不改默认城且从详情返回保持查看城', async () => {
  const szId = shenzhenStoreId();
  const storage = {
    'arkmap:currentCity': 'shanghai',
    [STORAGE_KEY]: tripsStorage({ shenzhen: { favorites: [szId], route: [] } }),
  };
  const { page, storage: store, app, calls } = await openTrips({
    storage,
    query: { city: 'shanghai', tab: 'favorites' },
    appCity: 'shanghai',
  });
  page.selectViewCity(event({ city: 'shenzhen' }));
  await flush(2);
  assert.equal(page.data.city, 'shenzhen');
  assert.equal(page.data.cityName, '深圳');
  assert.equal(page.data.favoriteCount, 1);
  assert.equal(page.data.isViewingOther, true);
  assert.equal(app.globalData.city, 'shanghai');
  assert.equal(store.get('arkmap:currentCity'), 'shanghai');

  page.openStore(event({ id: szId }));
  assert.match(calls.navigateTo[0].url, /^\/pages\/store\/store\?id=store-sz-001$/);
  await page.onShow();
  await flush(2);
  assert.equal(page.data.city, 'shenzhen', '从详情返回保持查看城');
  assert.equal(page._viewCityOverride, 'shenzhen');
  assert.equal(app.globalData.city, 'shanghai', '返回后仍不改默认城');
  assert.equal(store.get('arkmap:currentCity'), 'shanghai');
  assert.equal(page.data.favoriteCount, 1);
});

async function openTripsFromSearch(tab, options = {}) {
  const mock = options.wxMock || createWxMock({ storage: options.storage || {} });
  mock.wx.getDeviceInfo = () => ({ platform: 'devtools' });
  const searchLoaded = loadPage('pages/search/search.js', {
    wxMock: mock,
    config: { dataBaseUrl: '' },
    appData: { city: options.appCity || 'shanghai' },
  });
  searchLoaded.page.onLoad();
  await flush(3);
  searchLoaded.page.openTrips(event({ tab }));
  const url = searchLoaded.calls.navigateTo[searchLoaded.calls.navigateTo.length - 1].url;
  const query = {};
  url.split('?')[1].split('&').forEach((pair) => {
    const idx = pair.indexOf('=');
    query[decodeURIComponent(pair.slice(0, idx))] = decodeURIComponent(pair.slice(idx + 1));
  });
  const tripsLoaded = loadPage('pages/trips/trips.js', {
    wxMock: mock,
    config: { dataBaseUrl: '' },
    appData: { city: options.appCity || 'shanghai' },
  });
  await tripsLoaded.page.onLoad(query);
  await flush(2);
  return { ...tripsLoaded, mock, url, query };
}

test('真实搜索入口携带 city=shanghai&tab=favorites：临时看北京后返回保持北京，外部切全局城后跟随新城市', async () => {
  const bjId = beijingStoreId();
  const storage = {
    'arkmap:currentCity': 'shanghai',
    [STORAGE_KEY]: tripsStorage({ beijing: { favorites: [bjId], route: [] } }),
  };
  const { page, storage: store, app, mock, url } = await openTripsFromSearch('favorites', {
    storage,
    appCity: 'shanghai',
  });
  assert.equal(url, '/pages/trips/trips?city=shanghai&tab=favorites');
  assert.equal(page.data.city, 'shanghai');
  assert.equal(page._routeCityPinned, false, '普通入口 city 不应锁死后续全局切城');
  assert.equal(page.data.otherCities[0].id, 'beijing');

  page.selectViewCity(event({ city: 'beijing' }));
  await flush(2);
  assert.equal(page.data.city, 'beijing');
  assert.equal(page.data.favoriteCount, 1);
  assert.equal(page._viewCityOverride, 'beijing');
  assert.equal(page._viewCityBaseGlobal, 'shanghai');
  assert.equal(app.globalData.city, 'shanghai', '临时查看不改全局城市');
  assert.equal(store.get('arkmap:currentCity'), 'shanghai');

  page.openStore(event({ id: bjId }));
  await page.onShow();
  await flush(2);
  assert.equal(page.data.city, 'beijing', '从详情返回保持临时查看城');
  assert.equal(page._viewCityOverride, 'beijing');
  assert.equal(app.globalData.city, 'shanghai', '返回后仍不改默认城');
  assert.equal(store.get('arkmap:currentCity'), 'shanghai');

  // 通过真实城市页切换全局城市到深圳
  const citiesLoaded = loadPage('pages/cities/cities.js', {
    wxMock: mock,
    config: { dataBaseUrl: '' },
    appData: { city: 'shanghai' },
  });
  citiesLoaded.page.onLoad();
  await flush(2);
  globalThis.getApp = () => app;
  citiesLoaded.page.chooseCity(event({ city: 'shenzhen' }));
  await flush(1);
  assert.equal(app.globalData.city, 'shenzhen');
  assert.equal(store.get('arkmap:currentCity'), 'shenzhen');

  await page.onShow();
  await flush(2);
  assert.equal(page._viewCityOverride, '', '外部改全局城市后应退出临时查看');
  assert.equal(page._viewCityBaseGlobal, '', '应清空旧全局基线');
  assert.equal(page.data.city, 'shenzhen', '应跟随新全局城市');
  assert.equal(page.data.cityName, '深圳');
  assert.equal(page.data.isViewingOther, false);
  assert.equal(page.city, 'shenzhen');
  assert.equal(page.data.sharePreview, null);
  assert.equal(store.get('arkmap:currentCity'), 'shenzhen');
  assert.equal(JSON.parse(store.get(STORAGE_KEY)).cities.beijing.favorites[0], bjId);
  assert.equal(JSON.parse(store.get(STORAGE_KEY)).cities.shenzhen, undefined);
});

test('真实搜索入口首屏 onShow 与详情返回不覆盖入口城市，未切全局城时保持 shanghai', async () => {
  const storage = {
    'arkmap:currentCity': 'shanghai',
    [STORAGE_KEY]: tripsStorage({ beijing: { favorites: [beijingStoreId()], route: [] } }),
  };
  const { page, storage: store, app, mock } = await openTrips({
    storage,
    query: { city: 'shanghai', tab: 'favorites' },
    appCity: 'shenzhen',
  });
  assert.equal(page.data.city, 'shanghai', '入口 city 参数优先于不同的全局城市');
  await page.onShow();
  await flush(2);
  assert.equal(page.data.city, 'shanghai', '未切全局城时首屏/详情返回保持入口城市');
  assert.equal(app.globalData.city, 'shenzhen');
  assert.equal(store.get('arkmap:currentCity'), 'shanghai');

  await chooseGlobalCity({ mock, storage: store, app }, 'beijing');
  await page.onShow();
  await flush(2);
  assert.equal(page.data.city, 'beijing', '全局城市变化后跟随新全局城市');
});

test('带分享路线参数仍固定入口城市：外部切全局城后 onShow 不脱离指定城市', async () => {
  const bjId = beijingStoreId();
  const storage = {
    'arkmap:currentCity': 'shanghai',
    [STORAGE_KEY]: tripsStorage({ beijing: { favorites: [], route: [] } }),
  };
  const { page, storage: store, app, mock } = await openTrips({
    storage,
    query: { city: 'beijing', route: bjId },
    appCity: 'shanghai',
  });
  assert.equal(page.data.city, 'beijing');
  assert.equal(page._routeCityPinned, true);
  assert.ok(page.data.sharePreview);
  assert.deepEqual(page.data.sharePreview.ids, [bjId]);

  const citiesLoaded = await chooseGlobalCity({ mock, storage: store, app }, 'shenzhen');
  assert.equal(app.globalData.city, 'shenzhen');
  assert.equal(store.get('arkmap:currentCity'), 'shenzhen');
  assert.match(citiesLoaded.calls.switchTab[0].url, /\/pages\/nearby\/nearby$/);

  await page.onShow();
  await flush(2);
  assert.equal(page.data.city, 'beijing', '分享路线参数应保持指定城市隔离');
  assert.equal(page.data.cityName, '北京');
  assert.equal(page._routeCityPinned, true);
  assert.ok(page.data.sharePreview, '分享预览不应被全局切城清掉');
  assert.deepEqual(page.data.sharePreview.ids, [bjId]);
  assert.equal(JSON.parse(store.get(STORAGE_KEY)).cities.shenzhen, undefined);
});
