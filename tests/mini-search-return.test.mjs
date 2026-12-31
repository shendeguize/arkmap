import test from 'node:test';
import assert from 'node:assert/strict';
import { createWxMock, flush, loadBundled, loadMiniModule, loadPage } from './helpers/miniprogram-harness.mjs';

function previewMock(extra = {}) {
  const mock = createWxMock(extra);
  mock.wx.getDeviceInfo = () => ({ platform: 'devtools' });
  return mock;
}

async function loadPreviewSearch(options = {}) {
  const mock = previewMock({ storage: options.storage || {} });
  const loaded = loadPage('pages/search/search.js', {
    wxMock: mock,
    appData: { city: options.city || 'shanghai' },
    config: { dataBaseUrl: '' },
  });
  loaded.page.onLoad(options.onLoadOptions);
  await flush(3);
  return loaded;
}

function boxStoreIds(page) {
  return page.data.boxStores.map((store) => store.id);
}

function boxDateById(page) {
  const map = {};
  for (const store of page.data.boxStores) map[store.id] = store.boxDateText || '';
  return map;
}

function selectBox54(page) {
  page.switchMode({ currentTarget: { dataset: { mode: 'box' } } });
  page.onInput({ detail: { value: '54.0' } });
  assert.equal(page.data.boxes.length, 1, '54.0 应只命中 1 个盒号');
  page.selectBox({ currentTarget: { dataset: { id: 'box-pass-54' } } });
  assert.equal(page.data.selectedBox && page.data.selectedBox.id, 'box-pass-54');
}

function spyWrites(mock) {
  const writes = [];
  const originalSet = mock.wx.setStorageSync;
  const originalRemove = mock.wx.removeStorageSync;
  mock.wx.setStorageSync = function setStorageSync(key, value) {
    writes.push({ op: 'set', key });
    return originalSet.call(mock.wx, key, value);
  };
  mock.wx.removeStorageSync = function removeStorageSync(key) {
    writes.push({ op: 'remove', key });
    return originalRemove.call(mock.wx, key);
  };
  return writes;
}

test('返回门店详情：本城展开 54.0 后 onShow 保留选中盒号、两家门店与盒号日期，不发请求不改城市与历史', async () => {
  const { page, calls, storage, app, wx } = await loadPreviewSearch({ city: 'shanghai' });
  selectBox54(page);
  assert.deepEqual(boxStoreIds(page), ['store-sh-051', 'store-sh-054']);
  const datesBefore = boxDateById(page);
  assert.equal(datesBefore['store-sh-051'], '盒号 54.0 · 分店记录 2026-12-14（非实时库存）');
  assert.equal(datesBefore['store-sh-054'], '盒号 54.0 · 分店记录 2026-11-08（非实时库存）');

  page.openStore({ currentTarget: { dataset: { id: 'store-sh-051' } } });
  assert.match(calls.navigateTo[0].url, /store-sh-051/);
  const recentBefore = JSON.stringify(storage.get('arkmap:recentSearches'));
  const requestBefore = calls.request.length;
  const cloudBefore = calls.cloud.length;
  const writes = spyWrites({ wx });
  const before = JSON.stringify({
    query: page.data.query,
    mode: page.data.mode,
    scope: page.data.scope,
    selectedBox: page.data.selectedBox && page.data.selectedBox.id,
    boxStores: page.data.boxStores,
    boxes: page.data.boxes.map((b) => b.id),
  });

  page.onShow();
  await flush(3);

  assert.equal(page.data.query, '54.0');
  assert.equal(page.data.mode, 'box');
  assert.equal(page.data.scope, 'city');
  assert.equal(page.data.selectedBox && page.data.selectedBox.id, 'box-pass-54', '返回后仍保留选中盒号');
  assert.deepEqual(page.data.boxes.map((b) => b.id), ['box-pass-54'], '结果仍保留 54.0 一个盒号');
  assert.deepEqual(boxStoreIds(page), ['store-sh-051', 'store-sh-054'], '仍保留两家门店');
  assert.deepEqual(boxDateById(page), datesBefore, '盒号日期保持原样');
  assert.equal(page.data.selectedBoxEmptyNote, '');
  assert.equal(
    JSON.stringify({
      query: page.data.query,
      mode: page.data.mode,
      scope: page.data.scope,
      selectedBox: page.data.selectedBox && page.data.selectedBox.id,
      boxStores: page.data.boxStores,
      boxes: page.data.boxes.map((b) => b.id),
    }),
    before,
    '返回后界面数据与进入详情前一致'
  );
  assert.equal(calls.request.length, requestBefore, '返回不重新发起 HTTP 请求');
  assert.equal(calls.cloud.length, cloudBefore, '返回不调用云函数');
  assert.equal(calls.navigateTo.length, 1, '返回不再跳转');
  assert.equal(JSON.stringify(storage.get('arkmap:recentSearches')), recentBefore, '返回不重复写最近搜索');
  assert.deepEqual(writes, [], '返回不写/删任何存储键');
  assert.equal(storage.has('arkmap:currentCity'), false, '不写当前城市存储');
  assert.equal(app.globalData.city, 'shanghai', '不改全局城市');
  assert.equal(page.data.loading, false);
});

test('返回门店详情：全国范围展开 54.0 后 onShow 保留全国范围、选中盒号、两家门店与盒号日期', async () => {
  const { page, calls, storage, app } = await loadPreviewSearch({ city: 'shanghai' });
  page.switchScope({ currentTarget: { dataset: { scope: 'national' } } });
  selectBox54(page);
  const idsBefore = boxStoreIds(page);
  assert.ok(idsBefore.includes('store-sh-051') && idsBefore.includes('store-sh-054'));
  const datesBefore = boxDateById(page);
  assert.equal(datesBefore['store-sh-051'], '盒号 54.0 · 分店记录 2026-12-14（非实时库存）');
  assert.equal(datesBefore['store-sh-054'], '盒号 54.0 · 分店记录 2026-11-08（非实时库存）');

  page.openStore({ currentTarget: { dataset: { id: 'store-sh-054' } } });
  assert.match(calls.navigateTo[0].url, /store-sh-054/);
  const requestBefore = calls.request.length;
  const cloudBefore = calls.cloud.length;
  page.onShow();
  await flush(3);

  assert.equal(page.data.scope, 'national', '全国范围保持不变');
  assert.equal(page.data.query, '54.0');
  assert.equal(page.data.mode, 'box');
  assert.equal(page.data.selectedBox && page.data.selectedBox.id, 'box-pass-54');
  assert.deepEqual(boxStoreIds(page), idsBefore, '全国两家门店保持一致');
  assert.deepEqual(boxDateById(page), datesBefore, '盒号日期保持一致');
  assert.equal(calls.request.length, requestBefore, '不重复发请求');
  assert.equal(calls.cloud.length, cloudBefore, '不调用云函数');
  assert.equal(app.globalData.city, 'shanghai');
  assert.equal(storage.has('arkmap:currentCity'), false);
});

test('返回门店详情：52.0 空态保持空态且不残留 54.0 门店，切换新搜索正常刷新', async () => {
  for (const scopeName of ['city', 'national']) {
    const { page, calls } = await loadPreviewSearch({ city: 'shanghai' });
    if (scopeName === 'national') {
      page.switchScope({ currentTarget: { dataset: { scope: 'national' } } });
    }
    selectBox54(page);
    assert.ok(page.data.boxStores.length >= 2, scopeName + ' 先展开 54.0 有门店');

    page.onInput({ detail: { value: '52.0' } });
    assert.equal(page.data.selectedBox, null, '新关键词清除旧展开');
    page.selectBox({ currentTarget: { dataset: { id: 'box-pass-52' } } });
    assert.equal(page.data.selectedBox && page.data.selectedBox.id, 'box-pass-52');
    assert.deepEqual(page.data.boxStores, []);
    const note = page.data.selectedBoxEmptyNote;
    assert.match(note, /暂无该盒号的分店记录/);

    page.onShow();
    await flush(3);
    assert.equal(page.data.selectedBox && page.data.selectedBox.id, 'box-pass-52', scopeName + ' 保留 52.0 空态选中');
    assert.equal(page.data.selectedBoxEmptyNote, note, '空态提示保持一致');
    assert.deepEqual(page.data.boxStores, [], '不残留 54.0 门店');
    assert.deepEqual(page.data.boxes.map((b) => b.id), ['box-pass-52']);
    assert.equal(calls.request.length, 0);
    assert.equal(calls.cloud.length, 0);
  }
});

test('生命周期：首次进入不残留旧数据，切换城市/回传新关键词/范围提示均正常刷新', async () => {
  // 首次进入：没有任何存储、空查询，onShow 不破坏首屏
  const first = await loadPreviewSearch({ city: 'shanghai' });
  first.page.onShow();
  await flush(2);
  assert.equal(first.page.data.city, 'shanghai');
  assert.equal(first.page.data.stores.length, first.page.data.allStores.length);
  assert.equal(first.page.data.error, '');

  // 切换城市（显式改全局城市后返回）→ 重新加载新城市并清掉旧城展开
  selectBox54(first.page);
  first.app.globalData.city = 'beijing';
  first.page.onShow();
  await flush(4);
  assert.equal(first.page.data.city, 'beijing');
  assert.equal(first.page.data.cityName, '北京');
  assert.equal(first.page.data.selectedBox, null, '切换城市清掉旧城展开');
  assert.deepEqual(first.page.data.boxStores, []);
  assert.ok(
    first.page.data.allStores.length > 0 && first.page.data.allStores.every((s) => s.city === 'beijing'),
    '城市数据切换为北京'
  );
  first.page.switchMode({ currentTarget: { dataset: { mode: 'store' } } });
  first.page.clearQuery();
  assert.ok(first.page.data.stores.every((s) => s.city === 'beijing'), '结果刷新为北京');

  // 回到上海后新搜索/切换模式正常刷新
  first.app.globalData.city = 'shanghai';
  first.page.onShow();
  await flush(3);
  assert.equal(first.page.data.city, 'shanghai');
  assert.equal(first.page.data.query, '');
  assert.equal(first.page.data.mode, 'store');
  first.page.switchMode({ currentTarget: { dataset: { mode: 'box' } } });
  assert.equal(first.page.data.mode, 'box');
  selectBox54(first.page);

  // 门店详情回传新关键词：替换当前查询与展开，不保留旧 54.0
  first.storage.set('arkmap:searchQuery', '52.0');
  first.page.onShow();
  assert.equal(first.page.data.mode, 'box');
  assert.equal(first.page.data.query, '52.0');
  assert.equal(first.page.data.selectedBox, null);
  assert.deepEqual(first.page.data.boxStores, []);
  assert.deepEqual(first.page.data.boxes.map((b) => b.id), ['box-pass-52']);
  assert.equal(first.storage.has('arkmap:searchQuery'), false, '回传关键词消费后移除');

  // 附近页范围提示：切换范围并重算，清掉旧展开
  selectBox54(first.page);
  first.page.setData({ query: '54.0' });
  first.page.runSearch();
  first.page.selectBox({ currentTarget: { dataset: { id: 'box-pass-54' } } });
  first.storage.set('arkmap:searchScope', 'national');
  first.page.onShow();
  assert.equal(first.page.data.scope, 'national');
  assert.equal(first.page.data.selectedBox, null);
  assert.deepEqual(first.page.data.boxStores, []);
  assert.match(first.page.data.boxScopeNotice, /全国门店|全国/);
});

test('兼容旧版本与缺失存储：存储不可用/缺键时 onShow 不抛错且保留展开', async () => {
  const { page, wx } = await loadPreviewSearch({ city: 'shanghai' });
  selectBox54(page);
  const selected = page.data.selectedBox.id;
  const ids = boxStoreIds(page);
  wx.getStorageSync = () => {
    throw new Error('storage unavailable');
  };
  assert.doesNotThrow(() => page.onShow());
  await flush(2);
  assert.equal(page.data.selectedBox.id, selected);
  assert.deepEqual(boxStoreIds(page), ids);
});

test('异步 load 不串：迟到的旧城加载结果不回写页面，同城加载中 onShow 不重复发请求', async () => {
  const bundled = loadBundled();
  let holdShanghaiCity = true;
  const held = [];
  const requested = [];
  function respond(opts) {
    let data;
    if (opts.url.endsWith('/manifest.json')) data = bundled.manifest;
    else if (opts.url.endsWith('/cities/shanghai.json')) data = bundled.cities.shanghai;
    else if (opts.url.endsWith('/catalog/boxes.json')) data = bundled.catalog;
    if (data === undefined) {
      if (opts.fail) opts.fail({ errMsg: 'request:fail 404' });
      return;
    }
    if (opts.success) opts.success({ statusCode: 200, data });
  }
  function handler(opts) {
    requested.push(opts.url);
    if (opts.url.endsWith('/cities/shanghai.json') && holdShanghaiCity) {
      held.push(opts);
      return;
    }
    setImmediate(() => respond(opts));
  }

  const mock = createWxMock({ request: handler });
  const loaded = loadPage('pages/search/search.js', {
    wxMock: mock,
    appData: { city: 'shanghai' },
    config: { dataBaseUrl: 'https://cdn.example.test/arkmap', cloudEnv: '' },
  });
  const { page, app, calls } = loaded;
  page.onLoad();
  await flush(6);
  assert.equal(page.data.loading, true, '上海异步加载仍持有城市响应');
  assert.equal(held.length, 1);

  // 同城加载中 onShow：不应再次发起加载或重复请求
  const requestedBefore = requested.length;
  page.onShow();
  await flush(4);
  assert.equal(held.length, 1, '同城加载中不重复请求');
  assert.equal(requested.filter((u) => u.endsWith('/manifest.json')).length, 1, '不重复加载 manifest');
  assert.equal(requested.length, requestedBefore);
  assert.equal(calls.cloud.length, 0);

  // 加载中切换城市：新城市先落定，迟到的旧城响应不得覆盖
  app.globalData.city = 'beijing';
  page.onShow();
  await flush(4);
  assert.equal(page.data.city, 'beijing');
  assert.equal(page.data.cityName, '北京');
  assert.equal(page.data.loading, false);
  assert.ok(page.data.allStores.length > 0 && page.data.allStores.every((s) => s.city === 'beijing'));
  assert.ok(page.data.stores.every((s) => s.city === 'beijing'));

  holdShanghaiCity = false;
  for (const opts of held.splice(0)) respond(opts);
  await flush(6);
  assert.equal(page.data.city, 'beijing', '迟到旧城结果不回写城市');
  assert.equal(page.data.cityName, '北京');
  assert.equal(page.data.loading, false, '迟到结果不改变加载态');
  assert.equal(page.data.error, '');
  assert.ok(page.data.allStores.every((s) => s.city === 'beijing'), '迟到旧城数据不覆盖北京门店');
  assert.ok(page.data.stores.every((s) => s.city === 'beijing'));

  // 已加载北京后：清内存缓存后切回上海加载中再切北京，旧上海响应同样不得串入
  loadMiniModule('utils/data.js').clearCache();
  holdShanghaiCity = true;
  app.globalData.city = 'shanghai';
  page.onShow();
  await flush(6);
  assert.equal(page.data.city, 'beijing', '上海未完成时仍显示已加载的北京');
  assert.equal(held.length, 1);
  app.globalData.city = 'beijing';
  page.onShow();
  await flush(4);
  assert.equal(page.data.city, 'beijing');
  for (const opts of held.splice(0)) respond(opts);
  await flush(6);
  assert.equal(page.data.city, 'beijing');
  assert.equal(page.data.cityName, '北京');
  assert.ok(page.data.allStores.every((s) => s.city === 'beijing'));
});

test('异步 load 异常与首屏加载期间切城：失败可重试恢复，迟到旧城结果不覆盖新城', async () => {
  const nat = loadMiniModule('utils/national.js');
  const mock = createWxMock({});
  const { page, app } = loadPage('pages/search/search.js', {
    wxMock: mock,
    appData: { city: 'shanghai' },
    config: { dataBaseUrl: 'https://cdn.example.test/arkmap', cloudEnv: '' },
  });
  const data = loadMiniModule('utils/data.js');
  const original = data.loadCityData;
  try {
    // 首次加载期间切城：首次上海结果迟到，不得覆盖北京
    const pending = [];
    data.loadCityData = (city) =>
      new Promise((resolve) => {
        pending.push({ city, resolve });
      });
    page.onLoad();
    assert.equal(pending.length, 1);
    assert.equal(pending[0].city, 'shanghai');
    assert.equal(page.data.loading, true);

    // 首屏上海加载中切到北京：北京走离线全国快照立即完成
    app.globalData.city = 'beijing';
    page.onShow();
    await flush(3);
    assert.equal(page.data.city, 'beijing');
    assert.equal(page.data.cityName, '北京');
    assert.equal(page.data.loading, false);
    assert.ok(page.data.allStores.length > 0 && page.data.allStores.every((s) => s.city === 'beijing'));

    // 上海迟到返回：丢弃
    pending[0].resolve(nat.city('shanghai'));
    await flush(4);
    assert.equal(page.data.city, 'beijing', '迟到的首屏旧城结果不覆盖北京');
    assert.equal(page.data.loading, false);
    assert.ok(page.data.allStores.every((s) => s.city === 'beijing'));

    // 加载失败：显示错误、可重试恢复，且不会被同城 onShow 死循环触发
    let fail = true;
    let calls = 0;
    data.loadCityData = async (city) => {
      calls += 1;
      if (fail) throw new Error('boom');
      return nat.city(city);
    };
    app.globalData.city = 'shanghai';
    page.onShow();
    await flush(3);
    assert.equal(page.data.error, '搜索信息暂时无法加载，请检查网络后重试');
    assert.equal(page.data.loading, false);
    assert.equal(page.data.city, 'beijing', '失败不污染已加载城市');
    const callsAfterFail = calls;
    fail = false;
    await page.load();
    await flush(3);
    assert.equal(calls, callsAfterFail + 1, '重试加载一次');
    assert.equal(page.data.error, '');
    assert.equal(page.data.loading, false);
    assert.equal(page.data.city, 'shanghai');
    assert.ok(page.data.allStores.every((s) => s.city === 'shanghai'));
    page.onShow();
    await flush(3);
    assert.equal(calls, callsAfterFail + 1, '同城 onShow 不重复加载');
  } finally {
    data.loadCityData = original;
  }
});

test('已加载北京切上海加载中重复 onShow 只发一次请求，切回北京 loading 恢复且迟到上海响应不覆盖', async () => {
  const nat = loadMiniModule('utils/national.js');
  const mock = createWxMock({});
  mock.wx.getDeviceInfo = () => ({ platform: 'ios' });
  const { page, app } = loadPage('pages/search/search.js', {
    wxMock: mock,
    appData: { city: 'shanghai' },
    config: { dataBaseUrl: 'https://cdn.example.test/arkmap', cloudEnv: '' },
  });
  const data = loadMiniModule('utils/data.js');
  const original = data.loadCityData;
  try {
    data.loadCityData = async (city) => nat.city(city);
    page.onLoad();
    await flush(4);
    app.globalData.city = 'beijing';
    page.onShow();
    await flush(4);
    assert.equal(page.data.city, 'beijing');
    assert.equal(page.data.loading, false);

    let calls = 0;
    const pending = [];
    data.loadCityData = (city) => {
      calls += 1;
      return new Promise((resolve) => pending.push({ city, resolve }));
    };
    app.globalData.city = 'shanghai';
    page.onShow();
    page.onShow();
    page.onShow();
    await flush(2);
    assert.equal(calls, 1, '同一城市加载中重复 onShow 只发起一次加载');
    assert.equal(pending.length, 1);

    app.globalData.city = 'beijing';
    page.onShow();
    await flush(2);
    assert.equal(page.data.city, 'beijing');
    assert.equal(page.data.cityName, '北京');
    assert.equal(page.data.loading, false, '切回已加载城市后 loading 恢复 false');
    assert.ok(page.data.allStores.every((s) => s.city === 'beijing'));

    pending[0].resolve(nat.city('shanghai'));
    await flush(5);
    assert.equal(page.data.city, 'beijing', '迟到旧城响应不覆盖');
    assert.equal(page.data.cityName, '北京');
    assert.equal(page.data.loading, false);
    assert.equal(page.data.error, '');
    assert.ok(page.data.allStores.every((s) => s.city === 'beijing'));
    assert.ok(page.data.stores.every((s) => s.city === 'beijing'));
  } finally {
    data.loadCityData = original;
  }
});

test('已加载城市切城失败后可重试恢复，且保持展开与回传关键词行为', async () => {
  const nat = loadMiniModule('utils/national.js');
  const mock = createWxMock({});
  mock.wx.getDeviceInfo = () => ({ platform: 'ios' });
  const { page, app, storage } = loadPage('pages/search/search.js', {
    wxMock: mock,
    appData: { city: 'beijing' },
    config: { dataBaseUrl: 'https://cdn.example.test/arkmap', cloudEnv: '' },
  });
  const data = loadMiniModule('utils/data.js');
  const original = data.loadCityData;
  try {
    data.loadCityData = async (city) => nat.city(city);
    page.onLoad();
    await flush(4);
    assert.equal(page.data.city, 'beijing');

    let fail = true;
    let calls = 0;
    const flakyLoad = async (city) => {
      calls += 1;
      if (fail) throw new Error('offline');
      return nat.city(city);
    };
    data.loadCityData = flakyLoad;
    app.globalData.city = 'shanghai';
    page.onShow();
    await flush(4);
    assert.equal(calls, 1);
    assert.equal(page.data.loading, false);
    assert.equal(page.data.error, '搜索信息暂时无法加载，请检查网络后重试');
    assert.equal(page.data.city, 'beijing', '失败不污染已加载城市');

    fail = false;
    await page.load();
    await flush(4);
    assert.equal(calls, 2, '失败后重试重新发起一次');
    assert.equal(page.data.error, '');
    assert.equal(page.data.city, 'shanghai');
    assert.equal(page.data.loading, false);

    selectBox54(page);
    storage.set('arkmap:searchQuery', '52.0');
    page.onShow();
    await flush(2);
    assert.equal(page.data.mode, 'box');
    assert.equal(page.data.query, '52.0');
    assert.equal(page.data.selectedBox, null);
    assert.deepEqual(page.data.boxes.map((b) => b.id), ['box-pass-52']);
    assert.equal(storage.has('arkmap:searchQuery'), false);
  } finally {
    data.loadCityData = original;
  }
});
