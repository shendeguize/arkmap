import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createWxMock, flush, loadPage } from './helpers/miniprogram-harness.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const MINI = path.join(path.resolve(HERE, '..'), 'miniprogram');

function devtoolsMock(storage) {
  const mock = createWxMock(storage ? { storage } : {});
  mock.wx.getDeviceInfo = () => ({ platform: 'devtools' });
  return mock;
}

function openStore(id, options = {}) {
  const mock = options.wxMock || devtoolsMock(options.storage);
  const loaded = loadPage('pages/store/store.js', {
    wxMock: mock,
    config: { dataBaseUrl: '' },
    appData: options.appData || { city: 'shanghai' },
  });
  loaded.page.onLoad({ id });
  return { ...loaded, mock };
}

test('上海浏览北京/福州门店：详情标注所在城市与切换操作，打开不写城市、不自动跳转', async () => {
  for (const [id, expectedCity, expectedName] of [
    ['store-bj-004', 'beijing', '北京'],
    ['store-fz-202', 'fuzhou', '福州'],
  ]) {
    const { page, calls, storage, app } = openStore(id);
    await flush(4);
    assert.equal(page.data.error, '');
    assert.equal(page.data.store.id, id);
    assert.equal(page.data.cityId, expectedCity);
    assert.equal(page.data.cityName, expectedName);
    assert.equal(page.data.crossCity, true, '异城应标注所在城市');
    assert.equal(page.data.canSwitchCity, true, '异城应提供切城操作');
    assert.equal(storage.has('arkmap:currentCity'), false, '打开详情不写当前城市');
    assert.equal(app.globalData.city, 'shanghai', '打开详情不改全局城市');
    assert.equal(calls.switchTab.length, 0, '打开详情不自动跳转');
  }
});

test('明确点击“切换到福州地图”：复用现有切城方式切换并去附近页，返回/收藏/路线归属仍为门店城市', async () => {
  const { page, calls, storage, app } = openStore('store-fz-202');
  await flush(4);
  page.toggleFavorite();
  page.toggleRoute();
  assert.equal(page.data.isFavorite, true);
  assert.equal(page.data.isRoute, true);
  assert.equal(page.data.tripCity, 'fuzhou', '收藏/路线归属门店所在城市');

  page.switchCityMap();
  assert.equal(calls.switchTab.length, 1);
  assert.equal(calls.switchTab[0].url, '/pages/nearby/nearby');
  assert.equal(app.globalData.city, 'fuzhou');
  assert.equal(storage.get('arkmap:currentCity'), 'fuzhou');

  // 返回原搜索/详情仍可用：页面数据保持门店城市信息
  assert.equal(page.data.cityId, 'fuzhou');
  assert.equal(page.data.isFavorite, true);
  assert.equal(page.data.isRoute, true);
  assert.equal(page.data.tripCity, 'fuzhou', '切换城市后收藏/路线归属不变');
});

test('切城失败不错误持久化并提示，可恢复可重试', async () => {
  const { page, calls, storage, app, mock } = openStore('store-bj-004');
  await flush(4);
  const originalSwitchTab = mock.wx.switchTab;
  mock.wx.switchTab = (opts) => {
    calls.switchTab.push(opts);
    if (opts && opts.fail) opts.fail({ errMsg: 'switchTab:fail mock' });
  };
  page.switchCityMap();
  assert.equal(calls.switchTab.length, 1);
  assert.equal(storage.has('arkmap:currentCity'), false, '失败不得持久化新城市');
  assert.equal(app.globalData.city, 'shanghai', '失败恢复全局城市');
  assert.ok(calls.showToast.some((t) => /切换失败/.test(t.title)));
  assert.equal(page.data.canSwitchCity, true, '失败后可重试');

  mock.wx.switchTab = originalSwitchTab;
  page.switchCityMap();
  assert.equal(calls.switchTab.length, 2);
  assert.equal(storage.get('arkmap:currentCity'), 'beijing');
  assert.equal(app.globalData.city, 'beijing');
});

test('切城前已存有旧城市，失败时恢复旧值而非清除', async () => {
  const { page, storage, app, mock } = openStore('store-bj-004', {
    storage: { 'arkmap:currentCity': 'shanghai' },
  });
  await flush(4);
  mock.wx.switchTab = (opts) => {
    if (opts && opts.fail) opts.fail({ errMsg: 'switchTab:fail mock' });
  };
  page.switchCityMap();
  assert.equal(storage.get('arkmap:currentCity'), 'shanghai');
  assert.equal(app.globalData.city, 'shanghai');
});

test('同城门店保持简洁：不显示跨城标注与切城按钮', async () => {
  const { page, calls } = openStore('store-sh-001', { appData: { city: 'shanghai' } });
  await flush(4);
  assert.equal(page.data.cityId, 'shanghai');
  assert.equal(page.data.crossCity, false);
  assert.equal(page.data.canSwitchCity, false);
  page.switchCityMap();
  assert.equal(calls.switchTab.length, 0, '同城不提供切城跳转');
});

test('失效店安全：不显示切城操作、不跳转、不写城市', async () => {
  const { page, calls, storage } = openStore('store-zz-999');
  await flush(4);
  assert.ok(page.data.error, '失效店应显示错误');
  assert.equal(page.data.crossCity, false);
  assert.equal(page.data.canSwitchCity, false);
  page.switchCityMap();
  assert.equal(calls.switchTab.length, 0);
  assert.equal(storage.has('arkmap:currentCity'), false);
});

test('不支持城市/缺城市信息安全：不写城市不跳转', async () => {
  const { page, calls, storage } = openStore('store-sh-001', { appData: { city: '' } });
  await flush(4);
  page.setData({ crossCity: true, canSwitchCity: false, cityId: 'unknown-city', cityName: '' });
  page.switchCityMap();
  assert.equal(calls.switchTab.length, 0);
  assert.equal(storage.has('arkmap:currentCity'), false);
  page.setData({ crossCity: true, canSwitchCity: true, cityId: '', cityName: '' });
  page.switchCityMap();
  assert.equal(calls.switchTab.length, 0);
  assert.equal(storage.has('arkmap:currentCity'), false);
});

test('存储写入异常安全：失败不跳转并提示，可恢复', async () => {
  const { page, calls, storage, app, mock } = openStore('store-bj-004');
  await flush(4);
  const originalSet = mock.wx.setStorageSync;
  mock.wx.setStorageSync = () => {
    throw new Error('storage fail');
  };
  page.switchCityMap();
  assert.equal(calls.switchTab.length, 0);
  assert.equal(app.globalData.city, 'shanghai');
  assert.equal(storage.has('arkmap:currentCity'), false);
  assert.ok(calls.showToast.some((t) => /切换失败/.test(t.title)));
  mock.wx.setStorageSync = originalSet;
  page.switchCityMap();
  assert.equal(calls.switchTab.length, 1);
});

test('模板与样式：使用明确按钮且不引入可选链/空值合并', () => {
  const wxml = fs.readFileSync(path.join(MINI, 'pages/store/store.wxml'), 'utf8');
  const wxss = fs.readFileSync(path.join(MINI, 'pages/store/store.wxss'), 'utf8');
  const js = fs.readFileSync(path.join(MINI, 'pages/store/store.js'), 'utf8');
  assert.match(wxml, /切换到\{\{cityName\}\}地图/);
  assert.match(wxml, /bindtap="switchCityMap"/);
  assert.ok(!/\?\./.test(js) && !/\?\?/.test(js), '禁止可选链/空值合并');
  assert.ok(!/\?\./.test(wxml) && !/\?\?/.test(wxml));
  assert.match(wxss, /\.city-switch-btn/);
});

test('返回详情 onShow 按当前城市重算跨城状态：上海→北京不再提示，切回上海恢复，只读不跳转', async () => {
  const { page, calls, storage, app } = openStore('store-bj-004');
  await flush(4);
  assert.equal(page.data.crossCity, true);
  assert.equal(page.data.canSwitchCity, true);
  // 模拟其他页面切全局城市为北京后返回详情
  app.globalData.city = 'beijing';
  storage.set('arkmap:currentCity', 'beijing');
  const switchTabsBefore = calls.switchTab.length;
  page.onShow();
  assert.equal(page.data.crossCity, false, '当前城市变为北京后不应再提示跨城');
  assert.equal(page.data.canSwitchCity, false);
  assert.equal(calls.switchTab.length, switchTabsBefore, 'onShow 不隐式跳转');
  assert.equal(storage.get('arkmap:currentCity'), 'beijing', 'onShow 不改写当前城市');
  assert.equal(page.data.cityId, 'beijing');

  // 反向切回上海后返回详情，重新提示跨城并可切换
  app.globalData.city = 'shanghai';
  storage.set('arkmap:currentCity', 'shanghai');
  page.onShow();
  assert.equal(page.data.crossCity, true, '切回上海后应重新提示跨城');
  assert.equal(page.data.canSwitchCity, true);
  assert.equal(calls.switchTab.length, switchTabsBefore, '重算不隐式跳转');
  assert.equal(storage.get('arkmap:currentCity'), 'shanghai');
  // 重算后可正常使用切城按钮，跳转仍走现有方式
  page.switchCityMap();
  assert.equal(calls.switchTab.length, switchTabsBefore + 1);
  assert.equal(app.globalData.city, 'beijing');
  assert.equal(storage.get('arkmap:currentCity'), 'beijing');
});

test('onShow 重算失败回退：切城失败后当前城市未变仍保留跨城提示与可重试', async () => {
  const { page, calls, storage, app, mock } = openStore('store-bj-004');
  await flush(4);
  mock.wx.switchTab = (opts) => {
    calls.switchTab.push(opts);
    if (opts && opts.fail) opts.fail({ errMsg: 'switchTab:fail mock' });
  };
  page.switchCityMap();
  assert.equal(app.globalData.city, 'shanghai');
  assert.equal(storage.has('arkmap:currentCity'), false);
  page.onShow();
  assert.equal(page.data.crossCity, true, '失败后城市未变，仍应提示跨城');
  assert.equal(page.data.canSwitchCity, true, '失败后仍可重试');
  assert.equal(storage.has('arkmap:currentCity'), false, 'onShow 不写存储');
});

test('仅全局城市变更（未写存储）时 onShow 也重算；错误态 onShow 安全', async () => {
  const { page, storage, app } = openStore('store-bj-004');
  await flush(4);
  app.globalData.city = 'beijing';
  page.onShow();
  assert.equal(page.data.crossCity, false, '全局城市变北京后重算');
  assert.equal(page.data.canSwitchCity, false);
  assert.equal(storage.has('arkmap:currentCity'), false, '重算不写存储');
  app.globalData.city = 'shanghai';
  page.onShow();
  assert.equal(page.data.crossCity, true);
  assert.equal(page.data.canSwitchCity, true);

  const broken = openStore('store-zz-999');
  await flush(4);
  assert.ok(broken.page.data.error);
  broken.page.onShow();
  assert.equal(broken.page.data.crossCity, false);
  assert.equal(broken.page.data.canSwitchCity, false);
  assert.equal(storage.has('arkmap:currentCity'), false);
});
