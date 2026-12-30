import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  createWxMock,
  flush,
  loadMiniModule,
  loadPage,
} from './helpers/miniprogram-harness.mjs';
import {
  ensureEmptyCity,
  expectedCityCount,
  expectedStoreHits,
  loadSource,
} from './helpers/mini-city-expectations.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const MINI = path.join(ROOT, 'miniprogram');
const PAGE_DIR = path.join(MINI, 'pages/trips');
const WXML = fs.readFileSync(path.join(PAGE_DIR, 'trips.wxml'), 'utf8');
const WXSS = fs.readFileSync(path.join(PAGE_DIR, 'trips.wxss'), 'utf8');
const JS = fs.readFileSync(path.join(PAGE_DIR, 'trips.js'), 'utf8');
const ABOUT_WXML = fs.readFileSync(path.join(MINI, 'pages/about/about.wxml'), 'utf8');

const SHANGHAI_COUNT = expectedCityCount('shanghai');
const BEIJING_COUNT = expectedCityCount('beijing');

function event(dataset, value) {
  const out = { currentTarget: { dataset: dataset || {} } };
  if (value !== undefined) out.detail = { value };
  return out;
}

async function openTrips(options = {}) {
  const mock = options.wxMock || createWxMock({ storage: options.storage || {} });
  if (options.devtools) mock.wx.getDeviceInfo = () => ({ platform: 'devtools' });
  if (options.develop) mock.wx.getAccountInfoSync = () => ({ miniProgram: { envVersion: 'develop' } });
  const loaded = loadPage('pages/trips/trips.js', {
    wxMock: mock,
    config: options.config || { dataBaseUrl: '' },
    appData: { city: options.appCity || 'shanghai' },
  });
  if (options.beforeLoad) options.beforeLoad(loaded);
  await loaded.page.onLoad(options.query || {});
  await flush(2);
  return { ...loaded, mock };
}

function modalCapture(mock, calls) {
  let current = null;
  mock.wx.showModal = (opts) => {
    calls.showModal.push(opts);
    current = opts;
  };
  return {
    last: () => current,
    confirm: () => {
      assert.ok(current, '应有确认弹窗');
      current.success({ confirm: true, cancel: false });
    },
    cancel: () => {
      assert.ok(current, '应有确认弹窗');
      current.success({ confirm: false, cancel: true });
    },
  };
}

test('静态约束：原生四件套、无禁用语法/外部资源/emoji，使用指定色板与安全区', () => {
  for (const file of ['trips.js', 'trips.json', 'trips.wxml', 'trips.wxss']) {
    assert.equal(fs.existsSync(path.join(PAGE_DIR, file)), true, '缺少 ' + file);
  }
  JSON.parse(fs.readFileSync(path.join(PAGE_DIR, 'trips.json'), 'utf8'));
  assert.ok(!/\?\.|\?\?/.test(JS), 'JS 不使用可选链/空值合并');
  assert.ok(!/\?\.|\?\?/.test(WXML), 'WXML 不使用可选链/空值合并');
  assert.ok(!/https?:\/\/|@import|url\(/.test(WXSS), 'WXSS 不引用外部资源');
  assert.ok(!/<web-view|innerHTML|eval\s*\(|new Function/.test(WXML + JS));
  assert.doesNotMatch(WXML, /[\u{1F300}-\u{1FAFF}]/u, '不含 emoji');
  for (const color of ['#f8f7f2', '#142c34', '#096d66', '#984309']) {
    assert.ok(WXSS.toLowerCase().includes(color), '应沿用色板 ' + color);
  }
  assert.match(WXSS, /PingFang SC/);
  assert.match(WXSS, /Noto Sans CJK SC/);
  assert.match(WXSS, /env\(safe-area-inset-bottom\)/);
  assert.match(WXSS, /@media \(max-width: 320px\)/);
  assert.match(WXML, /class="page safe-bottom trips-page"/);
  // 事件处理函数均存在
  const handlers = [...WXML.matchAll(/bind(?:tap|input|confirm)="([^"]+)"/g)].map((m) => m[1]);
  assert.ok(handlers.length > 0);
  for (const handler of new Set(handlers)) {
    assert.match(JS, new RegExp('\\b' + handler + '\\s*\\('), '缺少处理函数 ' + handler);
  }
  // 不自动读取剪贴板、不定位、不分享到外部
  assert.ok(!/getClipboardData/.test(JS));
  assert.ok(!/wx\.(getLocation|chooseLocation)/.test(JS));
  assert.ok(!/wx\.(request|cloud)/.test(JS));
});

test('关于页入口与清理：可达路线页，清理覆盖 trips 存储且保留隐私披露', async () => {
  assert.match(ABOUT_WXML, /<navigator[^>]*url="\/pages\/trips\/trips"/);
  assert.match(ABOUT_WXML, /收藏与逛店路线/);
  assert.match(ABOUT_WXML, /收藏与路线/);
  const storage = {
    'arkmap:currentCity': 'shanghai',
    'arkmap:trips.v1': JSON.stringify({
      version: 1,
      cities: { shanghai: { favorites: ['store-sh-001'], route: ['store-sh-002'] } },
    }),
    'keep:other': '1',
  };
  const mock = createWxMock({ storage });
  const { page, calls, app, storage: store } = loadPage('pages/about/about.js', {
    wxMock: mock,
    config: { dataBaseUrl: '' },
    appData: { city: 'shanghai' },
  });
  const modal = modalCapture(mock, calls);
  page.clearLocalData();
  modal.cancel();
  assert.ok(store.get('arkmap:trips.v1'));
  page.clearLocalData();
  modal.confirm();
  assert.equal(store.has('arkmap:trips.v1'), false);
  assert.equal(store.has('arkmap:currentCity'), false);
  assert.equal(store.get('keep:other'), '1');
  assert.equal(app.globalData.city, 'shanghai');
  assert.ok(calls.showToast.some((t) => t.title === '已清理本机数据'));
});

test('城市与离线链路：非上海/DevTools/develop 走 national 且无云调用；旧模拟上海保留旧接口', async () => {
  let legacyCalls = 0;
  const beijing = await openTrips({
    query: { city: 'beijing', tab: 'route' },
    beforeLoad(loaded) {
      const data = loadMiniModule('utils/data.js');
      const original = data.loadCityData;
      data.loadCityData = async (city) => {
        legacyCalls += 1;
        return original(city);
      };
    },
  });
  assert.equal(beijing.page.data.city, 'beijing');
  assert.equal(beijing.page.data.cityName, '北京');
  assert.equal(beijing.page.data.tab, 'route');
  assert.equal(beijing.page.data.totalStoreCount, BEIJING_COUNT);
  assert.equal(legacyCalls, 0);
  assert.equal(beijing.calls.request.length, 0);
  assert.equal(beijing.calls.cloud.length, 0);

  const dev = await openTrips({
    query: { city: 'shanghai' },
    devtools: true,
    config: { dataBaseUrl: 'https://cdn.example.test/arkmap' },
    beforeLoad(loaded) {
      const data = loadMiniModule('utils/data.js');
      const original = data.loadCityData;
      data.loadCityData = async (city) => {
        legacyCalls += 1;
        return original(city);
      };
    },
  });
  assert.equal(dev.page.data.cityName, '上海');
  assert.equal(dev.page.data.totalStoreCount, SHANGHAI_COUNT);
  assert.equal(legacyCalls, 0);
  assert.equal(dev.calls.request.length, 0);
  assert.equal(dev.calls.cloud.length, 0);

  const develop = await openTrips({
    query: { city: 'shanghai' },
    develop: true,
    config: { dataBaseUrl: 'https://cdn.example.test/arkmap' },
  });
  assert.equal(develop.page.data.totalStoreCount, SHANGHAI_COUNT);
  assert.equal(develop.calls.request.length, 0);
  assert.equal(develop.calls.cloud.length, 0);

  // 无设备信息的原 Node 模拟：上海仍走旧 data.loadCityData
  const legacy = await openTrips({
    query: { city: 'shanghai' },
    beforeLoad(loaded) {
      const data = loadMiniModule('utils/data.js');
      const original = data.loadCityData;
      data.loadCityData = async (city) => {
        legacyCalls += 1;
        return original(city);
      };
    },
  });
  assert.equal(legacy.page.data.totalStoreCount, SHANGHAI_COUNT);
  assert.equal(legacyCalls, 1);
  assert.equal(legacy.calls.request.length, 0);
});

test('空城真实展示：不串上海数据，目录与收藏路线为空且有明确空态', async (t) => {
  const empty = ensureEmptyCity(t);
  const { page, calls } = await openTrips({ query: { city: empty.id, tab: 'route' } });
  assert.equal(page.data.city, empty.id);
  assert.equal(page.data.cityName, empty.name);
  assert.equal(page.data.totalStoreCount, 0);
  assert.equal(page.data.directory.length, 0);
  assert.equal(page.data.favorites.length, 0);
  assert.equal(page.data.route.length, 0);
  assert.equal(page.data.error, '');
  assert.equal(calls.request.length, 0);
  assert.equal(calls.cloud.length, 0);
  assert.match(WXML, /当前城市暂未收录门店/);
  assert.match(WXML, /当前城市路线还没有站点/);
  assert.match(WXML, /当前城市还没有收藏门店/);
});

test('分城交互：北京增删改序、收藏取消、详情导航、上移下移与清除确认，切城隔离', async () => {
  const { page, calls, mock, storage } = await openTrips({ query: { city: 'beijing', tab: 'route' } });
  const modal = modalCapture(mock, calls);
  const stores = page.currentStores;
  const id1 = stores[0].id;
  const id2 = stores[1].id;
  const id3 = stores[2].id;

  page.toggleStop(event({ id: id1 }));
  page.toggleStop(event({ id: id2 }));
  page.toggleStop(event({ id: id3 }));
  assert.deepEqual(page.data.route.map((x) => x.id), [id1, id2, id3]);
  assert.match(page.data.routeSummary, /1\. .* → 2\. .* → 3\. /);
  assert.equal(page.data.route[0].isFirst, true);
  assert.equal(page.data.route[2].isLast, true);

  // 下移/上移
  page.moveStop(event({ id: id1, delta: '1' }));
  assert.deepEqual(page.data.route.map((x) => x.id), [id2, id1, id3]);
  page.moveStop(event({ id: id3, delta: '-1' }));
  assert.deepEqual(page.data.route.map((x) => x.id), [id2, id3, id1]);
  // 边界移动不变
  page.moveStop(event({ id: id2, delta: '-1' }));
  assert.deepEqual(page.data.route.map((x) => x.id), [id2, id3, id1]);

  // 删除单站
  page.removeStop(event({ id: id3 }));
  assert.deepEqual(page.data.route.map((x) => x.id), [id2, id1]);

  // 收藏与取消
  page.toggleFavorite(event({ id: id1 }));
  assert.equal(page.data.favoriteCount, 1);
  page.toggleFavorite(event({ id: id1 }));
  assert.equal(page.data.favoriteCount, 0);

  // 看详情与导航
  page.openStore(event({ id: id2 }));
  assert.match(calls.navigateTo[0].url, /^\/pages\/store\/store\?id=/);
  assert.ok(calls.navigateTo[0].url.includes(id2));
  page.openLocation(event({ id: id2 }));
  assert.equal(calls.openLocation.length, 1);
  assert.equal(calls.openLocation[0].latitude, Number(page.storeById[id2].latitude));
  assert.equal(calls.openLocation[0].longitude, Number(page.storeById[id2].longitude));
  assert.equal(calls.getLocation.length, 0);
  assert.equal(calls.chooseLocation.length, 0);

  // 清除需确认：取消保留，确认清空
  page.clearRoute();
  modal.cancel();
  assert.deepEqual(page.data.route.map((x) => x.id), [id2, id1]);
  page.clearRoute();
  modal.confirm();
  assert.equal(page.data.route.length, 0);
  assert.equal(JSON.parse(storage.get('arkmap:trips.v1')).cities.beijing, undefined);

  // 切到上海：无北京收藏/路线；切回北京仍保留（此处已清空路线）
  page.toggleStop(event({ id: id1 }));
  page.selectCity(event({ city: 'shanghai' }));
  await flush(2);
  assert.equal(page.data.city, 'shanghai');
  assert.equal(page.data.cityName, '上海');
  assert.equal(page.data.totalStoreCount, SHANGHAI_COUNT);
  assert.equal(page.data.route.length, 0);
  assert.equal(storage.get('arkmap:currentCity'), 'shanghai');
  page.selectCity(event({ city: 'beijing' }));
  await flush(2);
  assert.equal(page.data.city, 'beijing');
  assert.deepEqual(page.data.route.map((x) => x.id), [id1]);
});

test('目录搜索与路线切换：可搜索盒号/商品并收藏加入，收藏页可移出路线', async () => {
  const { page } = await openTrips({ query: { city: 'shanghai', tab: 'favorites' } });
  assert.equal(page.data.directoryCount, SHANGHAI_COUNT);
  const boxWithHits = loadSource().boxes.find((box) => expectedStoreHits('shanghai', box.box_no).length > 0);
  if (boxWithHits) {
    page.onDirectoryInput(event({}, boxWithHits.box_no));
    assert.ok(page.data.directory.length >= 1);
  }
  assert.ok(page.data.directory.every((item) => item.id.startsWith('store-sh-')));
  page.clearDirectoryQuery();
  assert.equal(page.data.directoryCount, SHANGHAI_COUNT);
  page.onDirectoryInput(event({}, '不存在的关键词xyz'));
  assert.equal(page.data.directory.length, 0);
  page.clearDirectoryQuery();

  const target = page.data.directory[0];
  page.toggleFavorite(event({ id: target.id }));
  page.toggleStop(event({ id: target.id }));
  page.switchTab(event({ tab: 'favorites' }));
  assert.equal(page.data.tab, 'favorites');
  assert.equal(page.data.favorites[0].id, target.id);
  assert.equal(page.data.favorites[0].isStop, true);
  page.toggleStop(event({ id: target.id }));
  assert.equal(page.data.routeCount, 0);
  assert.equal(page.data.favorites[0].isStop, false);
});

test('旧址禁导航/详情：迁址旧址保留条目但按钮与操作均拒绝', async () => {
  const oldStore = {
    id: 'store-sh-049',
    name: 'Animate（大学路店）',
    city: 'shanghai',
    city_name: '上海',
    mall: '大学路',
    floor: '待确认',
    address: '上海市杨浦区大学路288号',
    latitude: 31.3,
    longitude: 121.5,
    status: 'open',
    last_verified_at: '2026-12-26',
  };
  const loaded = await openTrips({
    query: { city: 'shanghai' },
    devtools: true,
    beforeLoad(loadedPage) {
      const national = loadMiniModule('utils/national.js');
      const original = national.city;
      national.city = (city) => {
        const result = original(city);
        result.cityPkg.stores = result.cityPkg.stores.map((store) =>
          store.id === oldStore.id ? oldStore : store
        );
        return result;
      };
      loadedPage._restoreNational = () => {
        national.city = original;
      };
    },
  });
  try {
    const { page, calls } = loaded;
    assert.equal(page.data.totalStoreCount, SHANGHAI_COUNT);
    // 目录过滤掉旧址
    assert.equal(page.data.directory.some((item) => item.id === 'store-sh-049'), false);
    // 通过存储预置旧址条目，确认保留但禁导航/详情
    const mockStorage = createWxMock({
      storage: {
        'arkmap:trips.v1': JSON.stringify({
          version: 1,
          cities: { shanghai: { favorites: ['store-sh-049'], route: ['store-sh-049'] } },
        }),
      },
    });
    mockStorage.wx.getDeviceInfo = () => ({ platform: 'devtools' });
    const second = loadPage('pages/trips/trips.js', {
      wxMock: mockStorage,
      config: { dataBaseUrl: '' },
      appData: { city: 'shanghai' },
    });
    const national = loadMiniModule('utils/national.js');
    const original = national.city;
    national.city = (city) => {
      const result = original(city);
      result.cityPkg.stores = result.cityPkg.stores.map((store) =>
        store.id === oldStore.id ? oldStore : store
      );
      return result;
    };
    try {
      await second.page.onLoad({ city: 'shanghai', tab: 'route' });
      await flush(2);
      assert.equal(second.page.data.favorites.length, 1);
      assert.equal(second.page.data.favorites[0].stale, true);
      assert.equal(second.page.data.favorites[0].hasCoords, false);
      assert.equal(second.page.data.route[0].stale, true);
      second.page.openLocation(event({ id: 'store-sh-049' }));
      second.page.openStore(event({ id: 'store-sh-049' }));
      assert.equal(second.calls.openLocation.length, 0);
      assert.equal(second.calls.navigateTo.length, 0);
      assert.match(second.page.data.notice, /不提供/);
      second.page.removeStop(event({ id: 'store-sh-049' }));
      assert.equal(second.page.data.route.length, 0);
    } finally {
      national.city = original;
    }
    assert.equal(calls.request.length, 0);
  } finally {
    if (loaded._restoreNational) loaded._restoreNational();
  }
});

test('导入导出：用户主动输入、先预览再二次确认，覆盖取消不写入，网页 JSON 兼容', async () => {
  const { page, calls, mock, storage } = await openTrips({ query: { city: 'shanghai', tab: 'route' } });
  const modal = modalCapture(mock, calls);
  const id1 = page.currentStores[0].id;
  const id2 = page.currentStores[1].id;
  page.toggleStop(event({ id: id1 }));

  page.toggleImport();
  assert.equal(page.data.importOpen, true);
  // 不自动读剪贴板
  assert.equal(calls.setClipboardData.length, 0);
  const payload = JSON.stringify({ version: 1, city: 'shanghai', route: [id2, id1, id2] });
  page.onImportInput(event({}, payload));
  page.previewImport();
  assert.ok(page.data.importPreview);
  assert.deepEqual(page.data.importPreview.ids, [id2, id1]);
  assert.equal(page.data.importPreview.ignored, 0);
  assert.equal(page.data.importPreview.replaces, true);
  // 预览不改路线与存储
  assert.deepEqual(page.data.route.map((x) => x.id), [id1]);
  assert.equal(JSON.parse(storage.get('arkmap:trips.v1')).cities.shanghai.route[0], id1);

  // 确认弹窗取消：不写入
  page.confirmImport();
  modal.cancel();
  assert.deepEqual(page.data.route.map((x) => x.id), [id1]);
  assert.ok(page.data.importPreview);

  // 确认弹窗确认：覆盖
  page.confirmImport();
  modal.confirm();
  assert.deepEqual(page.data.route.map((x) => x.id), [id2, id1]);
  assert.equal(page.data.importOpen, false);
  assert.equal(page.data.tab, 'route');

  // 错误输入：跨城、损坏、超长
  page.toggleImport();
  page.onImportInput(event({}, '{"city":"beijing","route":["store-bj-001"]}'));
  page.previewImport();
  assert.match(page.data.importError, /其他城市/);
  assert.equal(page.data.importPreview, null);
  page.onImportInput(event({}, '{bad'));
  page.previewImport();
  assert.match(page.data.importError, /JSON 格式无效/);
  page.onImportInput(event({}, 'x'.repeat(20001)));
  page.previewImport();
  assert.match(page.data.importError, /过长/);
  page.closeImport();

  // 导出：用户主动复制
  page.toggleExport();
  const exported = JSON.parse(page.data.exportText);
  assert.deepEqual(exported, { version: 1, city: 'shanghai', route: [id2, id1] });
  assert.equal(calls.setClipboardData.length, 0);
  page.copyExport();
  assert.equal(calls.setClipboardData.length, 1);
  assert.equal(JSON.parse(calls.setClipboardData[0].data).route.length, 2);
});

test('分享：只生成安全路径，收到分享先预览，未知/跨城/过长/写入失败诚实提示', async () => {
  const { page, calls, mock } = await openTrips({ query: { city: 'beijing', tab: 'route' } });
  const modal = modalCapture(mock, calls);
  const id1 = page.currentStores[0].id;
  const id2 = page.currentStores[1].id;
  page.toggleStop(event({ id: id1 }));
  page.toggleStop(event({ id: id2 }));
  const built = page.buildSharePath();
  assert.equal(built.ok, true);
  assert.equal(built.path, '/pages/trips/trips?city=beijing&route=' + id1 + ',' + id2);
  assert.equal(page.data.sharePath, built.path);
  assert.equal(built.path.includes('三月兽'), false);
  assert.equal(built.path.includes('北京'), false);
  const share = page.onShareAppMessage();
  assert.equal(share.path, built.path);
  page.copySharePath();
  assert.equal(calls.setClipboardData.length, 1);
  assert.equal(calls.setClipboardData[0].data, built.path);

  // 收到分享：预览不写入
  const received = await openTrips({
    query: { city: 'beijing', route: id2 + ',store-sh-001,store-bj-999,' + id2 },
  });
  const rModal = modalCapture(received.mock, received.calls);
  assert.ok(received.page.data.sharePreview);
  assert.deepEqual(received.page.data.sharePreview.ids, [id2]);
  assert.equal(received.page.data.sharePreview.ignored, 2);
  assert.equal(received.page.data.route.length, 0);
  received.page.confirmShare();
  rModal.cancel();
  assert.equal(received.page.data.route.length, 0);
  received.page.confirmShare();
  rModal.confirm();
  assert.deepEqual(received.page.data.route.map((x) => x.id), [id2]);

  // 外城 ID 收到分享时只忽略，不写入
  const cross = await openTrips({
    query: { city: 'beijing', route: 'store-sh-001' },
  });
  assert.ok(cross.page.data.sharePreview);
  assert.equal(cross.page.data.sharePreview.empty, true);
  assert.equal(cross.page.data.sharePreview.ignored, 1);
  assert.equal(cross.page.data.route.length, 0);
  // 未知/过长分享提示
  const unknown = await openTrips({
    query: { city: 'beijing', route: 'store-bj-999,bad' },
  });
  assert.ok(unknown.page.data.sharePreview);
  assert.equal(unknown.page.data.sharePreview.empty, true);
  const long = await openTrips({
    query: { city: 'beijing', route: 'x'.repeat(9000) },
  });
  assert.match(long.page.data.shareError, /过长|无法识别/);

  // 写入失败：诚实提示，路线不丢
  const failure = await openTrips({ query: { city: 'beijing', tab: 'route' } });
  const first = failure.page.currentStores[0].id;
  failure.page.toggleStop(event({ id: first }));
  failure.mock.wx.setStorageSync = () => {
    throw new Error('quota');
  };
  failure.page.toggleFavorite(event({ id: failure.page.currentStores[1].id }));
  assert.match(failure.page.data.notice, /写入失败/);
  assert.equal(failure.page.data.favoriteCount, 0);
  assert.equal(failure.page.data.storageOk, false);
});

test('onShow 重新读取：关于页清理后返回路线页，收藏与路线为空', async () => {
  const mock = createWxMock({ storage: {} });
  const tripsLoaded = loadPage('pages/trips/trips.js', {
    wxMock: mock,
    config: { dataBaseUrl: '' },
    appData: { city: 'shanghai' },
  });
  await tripsLoaded.page.onLoad({ city: 'shanghai' });
  await flush(2);
  const id = tripsLoaded.page.currentStores[0].id;
  tripsLoaded.page.toggleFavorite(event({ id }));
  tripsLoaded.page.toggleStop(event({ id }));
  assert.equal(tripsLoaded.page.data.favoriteCount, 1);
  assert.ok(mock.storage.has('arkmap:trips.v1'));

  const about = loadPage('pages/about/about.js', {
    wxMock: mock,
    config: { dataBaseUrl: '' },
    appData: { city: 'shanghai' },
  });
  about.page.confirmClearLocalData();
  assert.equal(mock.storage.has('arkmap:trips.v1'), false);

  await tripsLoaded.page.onShow();
  await flush(2);
  assert.equal(tripsLoaded.page.data.favoriteCount, 0);
  assert.equal(tripsLoaded.page.data.routeCount, 0);
  assert.equal(tripsLoaded.page.data.totalStoreCount, SHANGHAI_COUNT);
});
