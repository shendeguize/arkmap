import test from 'node:test';
import assert from 'node:assert/strict';
import { createWxMock, flush, loadMiniModule, loadPage } from './helpers/miniprogram-harness.mjs';
import { ensureEmptyCity } from './helpers/mini-city-expectations.mjs';

function devtoolsMock(storage) {
  const mock = createWxMock(storage ? { storage } : {});
  mock.wx.getDeviceInfo = () => ({ platform: 'devtools' });
  return mock;
}

function loadStorePage(id, options = {}) {
  const mock = options.wxMock || devtoolsMock(options.storage);
  const { page, calls, storage, app } = loadPage('pages/store/store.js', {
    wxMock: mock,
    config: { dataBaseUrl: options.dataBaseUrl === undefined ? 'https://cdn.example.test/arkmap' : options.dataBaseUrl },
    appData: options.appData || { city: 'shanghai' },
  });
  if (options.onLoadOptions !== undefined) page.onLoad(options.onLoadOptions);
  else page.onLoad({ id });
  return { page, calls, storage, app, mock };
}

test('本地预览：049 迁址店离线使用 national，展示旧址历史仅限旧址与公开来源，导航/复制仅现址', async () => {
  const { page, calls, mock } = loadStorePage('store-sh-049');
  await flush(4);
  assert.equal(page.data.loading, false);
  assert.equal(page.data.error, '');
  assert.equal(page.data.source, 'bundled');
  assert.equal(page.data.store.address, '上海市杨浦区四平路2500号百联ZX造趣场1F');
  assert.ok(page.data.relocation, '展示迁址提示');
  assert.match(page.data.relocation.notice, /历史目击仅限旧址/);
  assert.equal(page.data.relocation.fromLabel, '大学路旧店');
  assert.equal(page.data.observations.length, 0, '旧址目击不计入现址记录');
  assert.equal(page.data.legacyObservations.length, 1);
  assert.equal(page.data.legacyObservations[0].id, 'obs-sh-010');
  assert.equal(page.data.legacyObservations[0].dateLabel, '旧址目击日期');
  assert.ok(page.data.sources.length >= 5, '保留公开来源');
  assert.ok(page.data.sources.some((s) => s.url === 'https://www.animate.co.jp/zh-sc/news/23025/'));
  assert.equal(page.data.relocationRecovered, false);
  assert.equal(page.data.relocationInvalid, false);

  page.openLocation();
  assert.equal(calls.openLocation.length, 1);
  assert.equal(calls.openLocation[0].address, '上海市杨浦区四平路2500号百联ZX造趣场1F');
  assert.ok(!/大学路/.test(calls.openLocation[0].address), '不得导航到旧址');
  page.copyAddress();
  assert.equal(calls.setClipboardData[0].data, '上海市杨浦区四平路2500号百联ZX造趣场1F');
  assert.equal(calls.request.length, 0, '本地预览不发起网络请求');
  assert.equal(calls.cloud.length, 0, '本地预览不调用云函数');
  assert.equal(mock.storage.has('arkmap:searchQuery'), false);
});

test('本地预览 develop 环境判定：跨城门店按实际 id 离线解析且不误发上海远程', async () => {
  const mock = createWxMock({});
  mock.wx.getAccountInfoSync = () => ({ miniProgram: { envVersion: 'develop' } });
  const { page, calls } = loadStorePage('store-bj-001', { wxMock: mock });
  await flush(4);
  assert.equal(page.data.error, '');
  assert.equal(page.data.store.id, 'store-bj-001');
  assert.equal(page.data.store.city, 'beijing');
  assert.equal(page.data.cityId, 'beijing');
  assert.equal(page.data.cityName, '北京');
  assert.equal(calls.request.length, 0);
  assert.equal(calls.cloud.length, 0);
  assert.equal(page.data.verifyLabel, '门店已核实');
});

test('跨城非预览（无设备信息）：非上海门店同样走离线 national，上海旧链路保持兼容', async () => {
  const mock = createWxMock({});
  const { page, calls } = loadStorePage('store-bj-001', { wxMock: mock, dataBaseUrl: 'https://cdn.example.test/arkmap' });
  await flush(4);
  assert.equal(page.data.error, '');
  assert.equal(page.data.store.city, 'beijing');
  assert.equal(calls.request.length, 0, '外城不得请求上海远程数据');
  assert.equal(calls.cloud.length, 0);
});

test('旧缓存 049 指向大学路旧址：禁止旧址导航/复制，改用现址公开数据并提示', async () => {
  const bundled = loadMiniModule('data/bundled.js');
  const oldCache = {
    ...structuredClone(bundled.stores['store-sh-049']),
    name: 'Animate（大学路店）',
    mall: '大学路',
    address: '上海市杨浦区大学路288号',
  };
  const mock = createWxMock({});
  const { page, calls } = loadStorePage('store-sh-049', {
    wxMock: mock,
    dataBaseUrl: '',
    storage: {},
  });
  await flush(1);
  // 注入旧缓存详情后重新加载（模拟旧缓存/旧远程返回旧址）
  const data = loadMiniModule('utils/data.js');
  const original = data.getStoreDetail;
  data.getStoreDetail = async () => ({ detail: oldCache, source: 'cache', stale: true });
  try {
    page.setData({ id: 'store-sh-049' });
    await page.load();
    await flush(2);
  } finally {
    data.getStoreDetail = original;
  }
  assert.equal(page.data.error, '');
  assert.equal(page.data.relocationInvalid, false);
  assert.equal(page.data.relocationRecovered, true);
  assert.equal(page.data.store.address, '上海市杨浦区四平路2500号百联ZX造趣场1F');
  assert.equal(page.data.legacyObservations.length, 1, '旧址历史仅限旧址展示');
  assert.equal(page.data.observations.length, 0);
  page.openLocation();
  assert.equal(calls.openLocation.length, 1);
  assert.ok(!/大学路/.test(calls.openLocation[0].address));
  page.copyAddress();
  assert.ok(!/大学路/.test(calls.setClipboardData[0].data));
});

test('品牌公告 4 店分开展示：042 不计分店目击，门店已核实/方舟待核实含义清楚', async () => {
  for (const id of ['store-sh-001', 'store-sh-028', 'store-sh-048', 'store-sh-042']) {
    const { page } = loadStorePage(id);
    await flush(4);
    assert.equal(page.data.brandAnnouncements.length, 1, id + ' 品牌公告独立');
    const brand = page.data.brandAnnouncements[0];
    assert.match(brand.source_title, /通行认证52\.0/);
    assert.equal(brand.observedText, '2026-08-29');
    assert.equal(brand.dateLabel, '公告日期');
    assert.ok(brand.source_url.includes('sina.cn'));
    assert.ok(!page.data.observations.some((o) => o.id === brand.id), id + ' 品牌公告不计入分店目击');
  }
  const { page: p042 } = loadStorePage('store-sh-042');
  await flush(4);
  assert.equal(p042.data.observations.length, 0, '042 无分店级目击');
  assert.equal(p042.data.verifyLabel, '门店已核实');
  assert.equal(p042.data.levelLabel, '方舟待核实');
  assert.equal(p042.data.boxes.length, 0, '52.0 不关联分店盒号');
});

test('54.0 点盒号跳已有搜索：写入 searchQuery 并切到搜索页', async () => {
  const { page, calls, storage } = loadStorePage('store-sh-051');
  await flush(4);
  assert.equal(page.data.boxes.length, 1);
  assert.equal(page.data.boxes[0].box_no, '54.0');
  page.openBox({ currentTarget: { dataset: { boxno: '54.0' } } });
  assert.equal(storage.get('arkmap:searchQuery'), '54.0');
  assert.equal(calls.switchTab.length, 1);
  assert.equal(calls.switchTab[0].url, '/pages/search/search');
});

test('收藏与路线按门店所属城读写，onShow 刷新不覆盖其他页面更新', async () => {
  const initialStorage = { 'arkmap:trips.v1': JSON.stringify({ version: 1, cities: { beijing: { favorites: ['store-bj-002'], route: ['store-bj-002'] } } }) };
  const { page, calls, app, storage } = loadStorePage('store-sh-051', { wxMock: devtoolsMock(initialStorage), appData: { city: 'beijing' } });
  await flush(4);
  assert.equal(page.data.cityId, 'shanghai', '门店所属城市为上海，而不是当前选择城市');
  assert.equal(page.data.tripCity, 'shanghai');
  assert.equal(page.data.isFavorite, false);
  assert.equal(page.data.isRoute, false);

  page.toggleFavorite();
  assert.equal(page.data.isFavorite, true);
  page.toggleRoute();
  assert.equal(page.data.isRoute, true);
  const saved = JSON.parse(storage.get('arkmap:trips.v1'));
  assert.deepEqual(saved.cities.shanghai.favorites, ['store-sh-051']);
  assert.deepEqual(saved.cities.shanghai.route, ['store-sh-051']);
  assert.deepEqual(saved.cities.beijing.favorites, ['store-bj-002'], '不覆盖其他城市');

  // 模拟行程页/其他页面写入收藏更新（移除收藏），onShow 重新读取并刷新状态
  saved.cities.shanghai.favorites = [];
  storage.set('arkmap:trips.v1', JSON.stringify(saved));
  page.onShow();
  assert.equal(page.data.isFavorite, false);
  assert.equal(page.data.isRoute, true);
  assert.equal(app.globalData.city, 'beijing', '不擅自切换当前城市');

  page.openRoute();
  assert.match(calls.navigateTo[0].url, /^\/pages\/trips\/trips\?city=shanghai&tab=route$/);
  page.openFavorites();
  assert.match(calls.navigateTo[1].url, /^\/pages\/trips\/trips\?city=shanghai&tab=favorites$/);
});

test('空城真实展示：无 id 城市参数为空城时提示并引导选城，不伪造门店', async (t) => {
  const empty = ensureEmptyCity(t);
  const { page, calls } = loadStorePage('', { onLoadOptions: { city: empty.id } });
  await flush(2);
  assert.equal(page.data.loading, false);
  assert.equal(page.data.emptyCity, true);
  assert.equal(page.data.error, '该城市暂未收录门店，可切换其他城市查看');
  assert.equal(page.data.store, null);
  page.goCities();
  assert.equal(calls.navigateTo[0].url, '/pages/cities/cities');
});

test('安全展示来源：非 http(s) 链接不复制，分享保留原门店 id', async () => {
  const { page, calls } = loadStorePage('store-sh-051');
  await flush(4);
  page.copySource({ currentTarget: { dataset: { url: 'javascript:alert(1)' } } });
  assert.equal(calls.setClipboardData.length, 0);
  assert.ok(calls.showToast.some((t) => /暂无来源链接/.test(t.title)));
  page.copySource({ currentTarget: { dataset: { url: 'https://www.xiaohongshu.com/explore/6b1f6bbf000000000e000890' } } });
  assert.equal(calls.setClipboardData.length, 1);
  const share = page.onShareAppMessage();
  assert.equal(share.path, '/pages/store/store?id=store-sh-051');
  page.submitObservation();
  assert.match(calls.navigateTo[0].url, /storeId=store-sh-051/);
  page.submitCorrection();
  assert.match(calls.navigateTo[1].url, /storeId=store-sh-051/);
});
