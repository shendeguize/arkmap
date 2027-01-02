import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  clearMiniCache,
  createWxMock,
  flush,
  loadMiniModule,
  loadPage,
  makeBundledRequest,
} from './helpers/miniprogram-harness.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const MINI = path.join(ROOT, 'miniprogram');
const BASE = 'https://cdn.example.test/arkmap';

function previewMock(storage = {}) {
  const mock = createWxMock({ storage });
  mock.wx.getDeviceInfo = () => ({ platform: 'devtools' });
  return mock;
}

function read(rel) {
  return fs.readFileSync(path.join(MINI, rel), 'utf8');
}

function loadSharedPage(mock, app, pagePath, options = {}) {
  globalThis.wx = mock.wx;
  globalThis.getApp = () => app;
  clearMiniCache();
  const config = loadMiniModule('config.js');
  if (options.config) Object.assign(config, options.config);
  let captured = null;
  globalThis.Page = (definition) => {
    captured = definition;
  };
  loadMiniModule(pagePath);
  assert.ok(captured, 'Page() should be called by ' + pagePath);
  const page = Object.create(captured);
  page.data = structuredClone(captured.data || {});
  page.setData = function setData(patch, callback) {
    for (const [key, value] of Object.entries(patch)) {
      const parts = key.split('.');
      let target = this.data;
      for (let i = 0; i < parts.length - 1; i++) {
        if (target[parts[i]] === undefined || target[parts[i]] === null) target[parts[i]] = {};
        target = target[parts[i]];
      }
      target[parts[parts.length - 1]] = value;
    }
    if (typeof callback === 'function') callback();
  };
  return { page, app, mock, storage: mock.storage, calls: mock.calls, config };
}

function loadAppDefinition(mock) {
  clearMiniCache();
  globalThis.wx = mock.wx;
  let appDef = null;
  globalThis.App = (definition) => {
    appDef = definition;
  };
  loadMiniModule('app.js');
  assert.ok(appDef, 'App() should be called by app.js');
  return appDef;
}

async function openGuide(options) {
  const mock = options.mock || previewMock(options.storage || {});
  const song = loadSharedPage(mock, options.app || { globalData: { city: options.appCity || 'shanghai' } }, 'pages/nearby/nearby.js', {
    config: { dataBaseUrl: BASE, cloudEnv: 'dev-env' },
  });
  await song.page.onLoad(options.query || {});
  await flush(3);
  return song;
}

function floorsForMall(page, mall) {
  const group = (page.data.floorGuide || []).find((item) => item.mall === mall);
  return group || null;
}

async function chooseCityInCities(mock, app, city) {
  const loaded = loadSharedPage(mock, app, 'pages/cities/cities.js', {
    config: { dataBaseUrl: BASE, cloudEnv: 'dev-env' },
  });
  loaded.page.onLoad();
  await flush(2);
  loaded.page.chooseCity({ currentTarget: { dataset: { city: city } } });
  await flush(1);
}

test('导览直达：北京荟聚别名打开即进入北京该商场楼层导览，创建临时覆盖不改默认城市', async () => {
  const storage = { 'arkmap:currentCity': 'shanghai' };
  const mock = previewMock(storage);
  const app = { globalData: { city: 'shanghai' } };
  const aliases = ['北京荟聚中心', '荟聚购物中心', '荟聚中心', '北京荟聚购物中心'];
  for (const alias of aliases) {
    const { page } = await openGuide({
      mock,
      app,
      appCity: 'shanghai',
      query: {
        view: 'guide',
        city: 'beijing',
        mall: encodeURIComponent(alias),
      },
    });
    assert.equal(page.data.guideActive, true, alias);
    assert.equal(page.data.guideMode, true, alias);
    assert.equal(page.data.city, 'beijing', alias);
    assert.equal(page.data.cityName, '北京', alias);
    assert.equal(page.data.mallFilter, '北京荟聚购物中心', alias);
    assert.equal(page.data.guideNotice, '', alias);
    assert.ok(page.data.floorGuide.length >= 1, alias);
    const group = floorsForMall(page, '北京荟聚购物中心');
    assert.ok(group, alias + ' 应展示统一商场分组');
    assert.equal(group.count, 3, alias);
    assert.ok(group.floors.some((floorGroup) => floorGroup.floor === '2F'), alias);
    assert.equal(app.globalData.city, 'shanghai', alias + ' 不应修改全局默认城市');
    assert.equal(storage['arkmap:currentCity'], 'shanghai', alias + ' 不应修改存储默认城市');
  }
});

test('导览直达：西安与上海五角场万达别名直达对应商场楼层导览', async () => {
  const xian = await openGuide({
    appCity: 'beijing',
    query: { view: 'guide', city: 'xian', mall: encodeURIComponent('小寨银泰') },
  });
  assert.equal(xian.page.data.city, 'xian');
  assert.equal(xian.page.data.cityName, '西安');
  assert.equal(xian.page.data.mallFilter, '小寨银泰百货（银泰城）');
  const xianGroup = floorsForMall(xian.page, '小寨银泰百货（银泰城）');
  assert.ok(xianGroup);
  assert.equal(xianGroup.count, 2);
  assert.equal(xian.page.data.guideActive, true);
  assert.equal(xian.page.data.guideMode, true);
  assert.equal(xian.app.globalData.city, 'beijing');

  const xianAlias = await openGuide({
    appCity: 'shanghai',
    query: { view: 'guide', city: 'xian', mall: encodeURIComponent('创世岛') },
  });
  assert.equal(xianAlias.page.data.mallFilter, '小寨银泰百货（银泰城）');

  const shanghai = await openGuide({
    appCity: 'beijing',
    query: {
      view: 'guide',
      city: 'shanghai',
      mall: encodeURIComponent('五角场万达广场'),
    },
  });
  assert.equal(shanghai.page.data.city, 'shanghai');
  assert.equal(shanghai.page.data.cityName, '上海');
  assert.equal(shanghai.page.data.mallFilter, '五角场万达广场');
  const wgc = floorsForMall(shanghai.page, '五角场万达广场');
  assert.ok(wgc);
  assert.ok(wgc.count > 0);
  assert.equal(shanghai.page.data.guideActive, true);
  assert.equal(shanghai.page.data.guideMode, true);
  assert.equal(shanghai.app.globalData.city, 'beijing');
});

test('安全回落：未知城市与不存在商场回落当前城市导览且不改变默认城市', async () => {
  const unknownCity = await openGuide({
    appCity: 'shanghai',
    storage: { 'arkmap:currentCity': 'shanghai' },
    query: { view: 'guide', city: 'atlantis', mall: encodeURIComponent('北京荟聚中心') },
  });
  assert.equal(unknownCity.page.data.guideActive, true);
  assert.equal(unknownCity.page.data.guideMode, true);
  assert.equal(unknownCity.page.data.city, 'shanghai');
  assert.equal(unknownCity.page.data.cityName, '上海');
  assert.equal(unknownCity.page.data.mallFilter, 'all');
  assert.equal(unknownCity.page.data.guideNotice, '导览链接中的城市无效，已显示当前城市导览');
  assert.equal(unknownCity.app.globalData.city, 'shanghai');
  assert.equal(unknownCity.storage.get('arkmap:currentCity'), 'shanghai');

  const missingMall = await openGuide({
    appCity: 'shanghai',
    query: { view: 'guide', city: 'beijing', mall: encodeURIComponent('不存在的商场') },
  });
  assert.equal(missingMall.page.data.city, 'beijing');
  assert.equal(missingMall.page.data.guideActive, true);
  assert.equal(missingMall.page.data.guideMode, true);
  assert.equal(missingMall.page.data.mallFilter, 'all');
  assert.equal(missingMall.page.data.guideNotice, '未找到该商场，已显示本城导览');
  assert.equal(missingMall.app.globalData.city, 'shanghai');
  assert.equal(missingMall.storage.has('arkmap:currentCity'), false);

  const malformed = await openGuide({
    appCity: 'shanghai',
    query: { view: 'guide', city: '../etc', mall: encodeURIComponent('北京荟聚中心') },
  });
  assert.equal(malformed.page.data.city, 'shanghai');
  assert.equal(malformed.page.data.mallFilter, 'all');
  assert.equal(malformed.page.data.guideNotice, '导览链接中的城市无效，已显示当前城市导览');
  assert.equal(malformed.app.globalData.city, 'shanghai');
});

test('编码与注入：mall 仅一次标准编码，拒绝控制字符、路径穿越、重复编码与超长输入', async () => {
  const guideLink = loadMiniModule('utils/guide-link.js');
  const canonical = '北京荟聚购物中心';
  const share = guideLink.buildGuideShare('beijing', '北京', '北京荟聚中心');
  assert.equal(share.ok, true);
  assert.equal(share.mall, canonical);
  assert.equal(
    share.path,
    '/pages/nearby/nearby?view=guide&city=beijing&mall=' + encodeURIComponent(canonical)
  );
  assert.equal(share.path.split('?')[1].split('&').length, 3, '分享链接只含 view/city/mall');
  assert.equal(share.path.indexOf('route='), -1);
  assert.equal(share.path.indexOf('fav'), -1);
  assert.equal(share.path.indexOf('location'), -1);

  // 原始查询串只解码一次：一次编码可识别，二次编码安全回落
  const fromPath = guideLink.parseGuideRoute(share.path, 'shanghai');
  assert.equal(fromPath.mall, canonical);
  const doubleEncodedPath =
    '/pages/nearby/nearby?view=guide&city=beijing&mall=' +
    encodeURIComponent(encodeURIComponent(canonical));
  const doubleRoute = guideLink.parseGuideRoute(doubleEncodedPath, 'shanghai');
  assert.equal(doubleRoute.mall, '');
  assert.equal(doubleRoute.mallFallback, 'invalid');

  // 直接传已解码名称与传一次编码名称都解析为统一商场
  const rawQuery = guideLink.parseGuideRoute({ view: 'guide', city: 'beijing', mall: canonical }, 'shanghai');
  assert.equal(rawQuery.mall, canonical);
  const encodedQuery = guideLink.parseGuideRoute(
    { view: 'guide', city: 'beijing', mall: encodeURIComponent(canonical) },
    'shanghai'
  );
  assert.equal(encodedQuery.mall, canonical);

  // 二次编码、路径穿越、控制字符、非法百分比编码与超长输入均安全回落
  const badMalls = [
    encodeURIComponent(encodeURIComponent(canonical)),
    '../../' + canonical,
    canonical + '\u0000',
    '%E0%A4%A',
    'A'.repeat(600),
    encodeURIComponent('A'.repeat(90)),
  ];
  for (const bad of badMalls) {
    const route = guideLink.parseGuideRoute({ view: 'guide', city: 'beijing', mall: bad }, 'shanghai');
    assert.equal(route.mall, '', bad);
    assert.equal(route.mallFallback, 'invalid', bad);
    assert.equal(route.notice, '未找到该商场，已显示本城导览', bad);
  }

  // 恶意城市参数不会进入解析或请求
  for (const badCity of ['../beijing', 'beijing?x=1', 'BEIJING', 'x'.repeat(40), '北京']) {
    const route = guideLink.parseGuideRoute({ view: 'guide', city: badCity }, 'shanghai');
    assert.equal(route.city, 'shanghai', badCity);
    assert.equal(route.cityFallback, 'invalid', badCity);
  }
  const { page } = await openGuide({
    appCity: 'shanghai',
    query: { view: 'guide', city: 'beijing', mall: '../../' + canonical },
  });
  assert.equal(page.data.city, 'beijing');
  assert.equal(page.data.mallFilter, 'all');
  assert.equal(page.data.guideNotice, '未找到该商场，已显示本城导览');
  assert.equal(page.data.guideMode, true);
});

test('隐私边界：导览与分享不调用定位、不自动分享、不携带个人筛选/路线/收藏/查询词', async () => {
  const mock = previewMock();
  const { page, calls } = await openGuide({
    mock,
    appCity: 'shanghai',
    query: { view: 'guide', city: 'beijing', mall: encodeURIComponent('北京荟聚中心') },
  });
  assert.equal(calls.getLocation.length, 0);
  assert.equal(calls.chooseLocation.length, 0);
  assert.equal(calls.setClipboardData.length, 0);
  assert.equal(calls.navigateTo.length, 0);
  assert.equal(calls.switchTab.length, 0, '导览打开不应自动切换页面/分享');

  // 切换本城导览（无商场）时分享范围收缩为本城
  page.clearFilters();
  const cityShare = page.onShareAppMessage();
  assert.equal(cityShare.path, '/pages/nearby/nearby?view=guide&city=beijing');
  assert.match(cityShare.title, /北京/);
  assert.doesNotMatch(cityShare.path, /mall=|route=|fav|q=|location|lat=|lng=/);

  // 选中商场后分享此商场导览，参数只有 view/city/mall
  page.setMallFilter({ currentTarget: { dataset: { value: '北京荟聚购物中心' } } });
  const mallShare = page.onShareAppMessage();
  assert.equal(
    mallShare.path,
    '/pages/nearby/nearby?view=guide&city=beijing&mall=' +
      encodeURIComponent('北京荟聚购物中心')
  );
  assert.match(mallShare.title, /北京荟聚购物中心/);
  assert.doesNotMatch(mallShare.path, /route=|favorites|location|lat=|lng=|q=/);
  assert.equal(calls.getLocation.length, 0);
  assert.equal(calls.chooseLocation.length, 0);
  assert.equal(calls.setClipboardData.length, 0);

  const wxml = read('pages/nearby/nearby.wxml');
  const js = read('pages/nearby/nearby.js');
  assert.match(wxml, /open-type="share"/);
  assert.match(wxml, /\{\{guideShareLabel\}\}/);
  assert.match(wxml, /导览分享/);
  assert.match(js, /'分享此商场导览'/);
  assert.match(js, /'分享本城导览'/);
  assert.doesNotMatch(wxml, /wx\.getLocation|wx\.chooseLocation|show-location/);
});

test('退出导览恢复原城市与筛选偏好，且恢复后分享回到旧入口', async () => {
  const mock = previewMock({ 'arkmap:currentCity': 'shanghai' });
  const app = { globalData: { city: 'shanghai' } };
  const opened = loadSharedPage(mock, app, 'pages/nearby/nearby.js', {
    config: { dataBaseUrl: BASE, cloudEnv: 'dev-env' },
  });
  await opened.page.onLoad();
  await flush(3);
  const mall = opened.page.data.mallFilters[1].value;
  opened.page.setMallFilter({ currentTarget: { dataset: { value: mall } } });
  opened.page.setLevelFilter({ currentTarget: { dataset: { value: 'some-plus' } } });
  const savedStores = opened.page.data.stores.length;
  assert.ok(savedStores > 0);

  // 同一页面实例收到已启动再进入的 tabBar 参数：进入导览覆盖
  await opened.page.onShow({
    view: 'guide',
    city: 'beijing',
    mall: encodeURIComponent('北京荟聚中心'),
  });
  await flush(3);
  assert.equal(opened.page.data.city, 'beijing');
  assert.equal(opened.page.data.guideActive, true);
  assert.equal(opened.page.data.guideMode, true);
  assert.equal(opened.page.data.mallFilter, '北京荟聚购物中心');
  assert.equal(app.globalData.city, 'shanghai');
  assert.equal(mock.storage.get('arkmap:currentCity'), 'shanghai');

  await opened.page.exitGuide();
  await flush(3);
  assert.equal(opened.page.data.city, 'shanghai');
  assert.equal(opened.page.data.cityName, '上海');
  assert.equal(opened.page.data.guideActive, false);
  assert.equal(opened.page.data.guideNotice, '');
  assert.equal(opened.page.data.guideMode, false);
  assert.equal(opened.page.data.mallFilter, mall);
  assert.equal(opened.page.data.levelFilter, 'some-plus');
  assert.equal(opened.page.data.stores.length, savedStores);
  assert.equal(app.globalData.city, 'shanghai');
  assert.equal(mock.storage.get('arkmap:currentCity'), 'shanghai');
  assert.equal(opened.page.onShareAppMessage().path, '/pages/nearby/nearby');
});

test('旧链接与未知 view 保持原行为，不进入导览', async () => {
  for (const query of [{}, { city: 'beijing' }, { view: 'map', city: 'beijing' }, { mall: encodeURIComponent('北京荟聚中心') }, { view: 'guide' }]) {
    if (query.view === 'guide') continue;
    const { page } = await openGuide({ appCity: 'shanghai', query });
    assert.equal(page.data.guideActive, false, JSON.stringify(query));
    assert.equal(page.data.guideMode, false, JSON.stringify(query));
    assert.equal(page.data.city, 'shanghai', JSON.stringify(query));
    assert.equal(page.data.mallFilter, 'all', JSON.stringify(query));
    assert.equal(page.data.guideNotice, '', JSON.stringify(query));
    assert.equal(page.onShareAppMessage().path, '/pages/nearby/nearby', JSON.stringify(query));
  }

  // view=guide 但无 city 时在当前城市导览并提示，仍不改默认城市
  const missingCity = await openGuide({
    appCity: 'shenzhen',
    storage: { 'arkmap:currentCity': 'shenzhen' },
    query: { view: 'guide', mall: encodeURIComponent('五角场万达广场') },
  });
  assert.equal(missingCity.page.data.guideActive, true);
  assert.equal(missingCity.page.data.guideMode, true);
  assert.equal(missingCity.page.data.city, 'shenzhen');
  assert.equal(missingCity.page.data.mallFilter, 'all');
  assert.equal(missingCity.page.data.guideNotice, '导览链接缺少城市，已显示当前城市导览');
  assert.equal(missingCity.app.globalData.city, 'shenzhen');
});

test('tabBar 冷启动与已启动再进入都能消费 app 捕获的导览参数；外部切城释放临时覆盖', async () => {
  const mock = previewMock({ 'arkmap:currentCity': 'shanghai' });
  const app = loadAppDefinition(mock);
  app.onLaunch({ query: { view: 'guide', city: 'xian', mall: encodeURIComponent('小寨银泰') } });
  assert.equal(app.globalData.city, 'shanghai', '冷启动默认城市不被导览参数覆盖');
  assert.ok(app.globalData.pendingGuideRoute, 'app 应暂存导览参数供 tabBar 页消费');
  assert.equal(mock.calls.request.length, 0);
  assert.equal(mock.calls.cloud.length, 0);

  const nearby = loadSharedPage(mock, app, 'pages/nearby/nearby.js', {
    config: { dataBaseUrl: BASE, cloudEnv: 'dev-env' },
  });
  await nearby.page.onLoad({});
  await flush(3);
  assert.equal(nearby.page.data.city, 'xian');
  assert.equal(nearby.page.data.cityName, '西安');
  assert.equal(nearby.page.data.guideActive, true);
  assert.equal(nearby.page.data.guideMode, true);
  assert.equal(nearby.page.data.mallFilter, '小寨银泰百货（银泰城）');
  assert.equal(app.globalData.city, 'shanghai');
  assert.equal(mock.storage.get('arkmap:currentCity'), 'shanghai');

  // 退出恢复默认上海
  await nearby.page.exitGuide();
  await flush(3);
  assert.equal(nearby.page.data.city, 'shanghai');
  assert.equal(nearby.page.data.guideActive, false);
  assert.equal(nearby.page.data.guideMode, false);

  // 已启动状态再进入：app.onShow 捕获新参数，tabBar 页 onShow 消费并临时显示
  app.onShow({ query: { view: 'guide', city: 'beijing', mall: encodeURIComponent('荟聚中心') } });
  await nearby.page.onShow({});
  await flush(3);
  assert.equal(nearby.page.data.city, 'beijing');
  assert.equal(nearby.page.data.cityName, '北京');
  assert.equal(nearby.page.data.guideActive, true);
  assert.equal(nearby.page.data.guideMode, true);
  assert.equal(nearby.page.data.mallFilter, '北京荟聚购物中心');
  assert.equal(app.globalData.city, 'shanghai');
  assert.equal(mock.storage.get('arkmap:currentCity'), 'shanghai');

  // 再次进入相同导览参数不重复叠加覆盖，仍为临时查看
  await nearby.page.onShow({});
  await flush(2);
  assert.equal(nearby.page.data.city, 'beijing');
  assert.equal(nearby.page.data.guideActive, true);
  assert.equal(app.globalData.city, 'shanghai');

  // 外部从城市页切到深圳：释放临时覆盖，跟随新全局城市
  await chooseCityInCities(mock, app, 'shenzhen');
  assert.equal(app.globalData.city, 'shenzhen');
  assert.equal(mock.storage.get('arkmap:currentCity'), 'shenzhen');
  await nearby.page.onShow({});
  await flush(3);
  assert.equal(nearby.page.data.city, 'shenzhen');
  assert.equal(nearby.page.data.cityName, '深圳');
  assert.equal(nearby.page.data.guideActive, false);
  assert.equal(nearby.page.data.guideMode, false);
  assert.equal(nearby.page.data.guideNotice, '');
  assert.equal(nearby.page.data.guideRestoreCityName, '');
});

test('导览界面静态约束：无定位文案、无危险语法，保留原导航与旧分享路径', async () => {
  const wxml = read('pages/nearby/nearby.wxml');
  const js = read('pages/nearby/nearby.js');
  const appJs = read('app.js');
  assert.doesNotMatch(wxml, /\?\.|\?\?/);
  assert.doesNotMatch(js, /\?\.|\?\?/);
  assert.doesNotMatch(appJs, /lastLocation|getLocation|chooseLocation|userLocation/);
  assert.doesNotMatch(wxml, /使用我的位置|重新定位|取消定位|locate-hint|locate-row|radius|距离/);
  assert.match(wxml, /bindtap="exitGuide"/);
  assert.match(js, /\bexitGuide\s*\(/);
  assert.match(js, /\bonShareAppMessage\s*\(/);
  assert.match(wxml, /bindtap="goCities"/);
  assert.match(wxml, /bindtap="goSearch"/);
  assert.match(wxml, /bindtap="goRoute"/);
  assert.match(wxml, /bindtap="goFavorites"/);
  assert.match(wxml, /bindtap="toggleGuideMode"/);
  assert.match(wxml, /open-type="share"/);
});

test('退出后回前台不重开旧启动导览 query；新的真实转发入口可再开同一商场（冷/热启动）', async () => {
  for (const mode of ['encoded', 'decoded']) {
    const queryFromShare = (share) => {
      const raw = share.path.slice(share.path.indexOf('?') + 1);
      const out = {};
      for (const part of raw.split('&')) {
        const eq = part.indexOf('=');
        const key = decodeURIComponent(part.slice(0, eq));
        const value = part.slice(eq + 1);
        out[key] = mode === 'decoded' ? decodeURIComponent(value) : value;
      }
      return out;
    };
    const entryOptions = (query, marker) => ({
      path: '/pages/nearby/nearby',
      query,
      scene: 1007,
      shareTicket: 'ticket-' + marker,
      referrerInfo: { appId: 'wx-app-' + marker, extraData: { from: marker } },
    });

    // 冷启动直达导览 → 退出 → 回前台沿用启动参数 → 新转发入口再开相同商场
    {
      const mock = previewMock({ 'arkmap:currentCity': 'shanghai' });
      const app = loadAppDefinition(mock);
      const guideLink = loadMiniModule('utils/guide-link.js');
      const share = guideLink.buildGuideShare('beijing', '北京', '北京荟聚中心');
      const query = queryFromShare(share);
      const launch = entryOptions(query, 'cold-1');
      app.onLaunch(launch);
      app.onShow(launch);
      const nearby = loadSharedPage(mock, app, 'pages/nearby/nearby.js', {
        config: { dataBaseUrl: BASE, cloudEnv: 'dev-env' },
      });
      await nearby.page.onLoad(query);
      await nearby.page.onShow();
      await flush(3);
      assert.equal(nearby.page.data.guideActive, true, mode + ' cold open');
      assert.equal(nearby.page.data.city, 'beijing', mode + ' cold city');
      assert.equal(nearby.page.data.mallFilter, '北京荟聚购物中心', mode + ' cold mall');

      await nearby.page.exitGuide();
      await flush(3);
      assert.equal(nearby.page.data.guideActive, false, mode + ' after exit');
      assert.equal(nearby.page.data.city, 'shanghai', mode + ' after exit base city');

      app.onShow(launch);
      await nearby.page.onShow(launch);
      await flush(3);
      assert.equal(nearby.page.data.guideActive, false, mode + ' foreground replay');
      assert.equal(nearby.page.data.guideMode, false, mode + ' foreground guideMode');
      assert.equal(nearby.page.data.city, 'shanghai', mode + ' foreground base city');
      assert.equal(nearby.page.data.mallFilter, 'all', mode + ' foreground base filters');

      const fresh = entryOptions(query, 'cold-2');
      app.onShow(fresh);
      await nearby.page.onShow(fresh);
      await flush(3);
      assert.equal(nearby.page.data.guideActive, true, mode + ' fresh entry reopen');
      assert.equal(nearby.page.data.city, 'beijing', mode + ' fresh entry city');
      assert.equal(nearby.page.data.mallFilter, '北京荟聚购物中心', mode + ' fresh entry mall');

      // 页面 onShow 直接拿到的新 query（无 App 标记）也可再开同一商场
      await nearby.page.exitGuide();
      await flush(3);
      await nearby.page.onShow(query);
      await flush(3);
      assert.equal(nearby.page.data.guideActive, true, mode + ' direct query reopen');
      assert.equal(nearby.page.data.mallFilter, '北京荟聚购物中心', mode + ' direct query mall');
      await nearby.page.exitGuide();
      await flush(3);
    }

    // 热启动（普通页启动）后通过导览入口打开 → 退出 → 回前台不重开 → 新入口可再开
    {
      const mock = previewMock({ 'arkmap:currentCity': 'shanghai' });
      const app = loadAppDefinition(mock);
      const guideLink = loadMiniModule('utils/guide-link.js');
      const plain = { path: '/pages/nearby/nearby', query: {}, scene: 1001 };
      app.onLaunch(plain);
      app.onShow(plain);
      const nearby = loadSharedPage(mock, app, 'pages/nearby/nearby.js', {
        config: { dataBaseUrl: BASE, cloudEnv: 'dev-env' },
      });
      await nearby.page.onLoad({});
      await nearby.page.onShow();
      await flush(3);

      const share = guideLink.buildGuideShare('xian', '西安', '小寨银泰');
      const query = queryFromShare(share);
      const oldEntry = entryOptions(query, 'hot-1');
      app.onShow(oldEntry);
      await nearby.page.onShow(oldEntry);
      await flush(3);
      assert.equal(nearby.page.data.guideActive, true, mode + ' hot open');
      assert.equal(nearby.page.data.city, 'xian', mode + ' hot city');
      assert.equal(nearby.page.data.mallFilter, '小寨银泰百货（银泰城）', mode + ' hot mall');

      await nearby.page.exitGuide();
      await flush(3);
      assert.equal(nearby.page.data.guideActive, false, mode + ' hot after exit');
      app.onShow(oldEntry);
      await nearby.page.onShow(oldEntry);
      await flush(3);
      assert.equal(nearby.page.data.guideActive, false, mode + ' hot foreground replay');
      assert.equal(nearby.page.data.city, 'shanghai', mode + ' hot foreground base city');

      const fresh = entryOptions(query, 'hot-2');
      app.onShow(fresh);
      await nearby.page.onShow(fresh);
      await flush(3);
      assert.equal(nearby.page.data.guideActive, true, mode + ' hot fresh reopen');
      assert.equal(nearby.page.data.city, 'xian', mode + ' hot fresh city');
      assert.equal(nearby.page.data.mallFilter, '小寨银泰百货（银泰城）', mode + ' hot fresh mall');

      await nearby.page.exitGuide();
      await flush(3);
      await nearby.page.onShow(query);
      await flush(3);
      assert.equal(nearby.page.data.guideActive, true, mode + ' hot direct query reopen');
      assert.equal(nearby.page.data.mallFilter, '小寨银泰百货（银泰城）', mode + ' hot direct query mall');
      await nearby.page.exitGuide();
      await flush(3);
    }
  }
});

test('单聊同卡片无 ticket：普通后台恢复仅 App.onShow 不误开，真正 Page 入口重开可再次进入', async () => {
  const mock = previewMock({ 'arkmap:currentCity': 'shanghai' });
  const app = loadAppDefinition(mock);
  const guideLink = loadMiniModule('utils/guide-link.js');
  const share = guideLink.buildGuideShare('beijing', '北京', '北京荟聚中心');
  const raw = share.path.slice(share.path.indexOf('?') + 1);
  const query = {};
  for (const part of raw.split('&')) {
    const eq = part.indexOf('=');
    query[decodeURIComponent(part.slice(0, eq))] = decodeURIComponent(part.slice(eq + 1));
  }
  const card = {
    path: '/pages/nearby/nearby',
    query,
    scene: 1007,
    referrerInfo: { appId: 'wx-single-chat-app', extraData: { from: 'same-card' } },
  };
  const plain = { path: '/pages/nearby/nearby', query: {}, scene: 1001 };
  app.onLaunch(plain);
  app.onShow(plain);
  const nearby = loadSharedPage(mock, app, 'pages/nearby/nearby.js', {
    config: { dataBaseUrl: BASE, cloudEnv: 'dev-env' },
  });
  await nearby.page.onLoad({});
  await nearby.page.onShow();
  await flush(3);

  // 首次从单聊同卡片（无 shareTicket）进入：正常打开导览
  app.onShow(card);
  await nearby.page.onShow(card);
  await flush(3);
  assert.equal(nearby.page.data.guideActive, true, 'first single-chat card open');
  assert.equal(nearby.page.data.city, 'beijing');
  assert.equal(nearby.page.data.mallFilter, '北京荟聚购物中心');

  await nearby.page.exitGuide();
  await flush(3);
  assert.equal(nearby.page.data.guideActive, false);
  assert.equal(nearby.page.data.city, 'shanghai');

  // 普通后台切回：仅 App.onShow 重复相同入口参数，Page 未作为入口重新进入
  app.onShow(card);
  await nearby.page.onShow({});
  await flush(3);
  assert.equal(nearby.page.data.guideActive, false, 'ordinary resume must not reopen guide');
  assert.equal(nearby.page.data.guideMode, false, 'ordinary resume keeps guideMode off');
  assert.equal(nearby.page.data.city, 'shanghai');
  assert.equal(nearby.page.data.mallFilter, 'all');

  // 不把原始 shareTicket/referrerInfo 写入 globalData 或页面状态
  const globalDump = JSON.stringify(app.globalData);
  const pageDump = JSON.stringify(nearby.page.data);
  assert.equal(globalDump.indexOf('wx-single-chat-app'), -1);
  assert.equal(globalDump.indexOf('same-card'), -1);
  assert.equal(globalDump.indexOf('shareTicket'), -1);
  assert.equal(globalDump.indexOf('referrerInfo'), -1);
  assert.equal(pageDump.indexOf('wx-single-chat-app'), -1);
  assert.equal(pageDump.indexOf('same-card'), -1);

  // 再次真正点击同一单聊卡片（仍无 ticket）：Page 收到入口 query 确认新进入，可再次打开
  app.onShow(card);
  await nearby.page.onShow(card);
  await flush(3);
  assert.equal(nearby.page.data.guideActive, true, 'fresh page entry reopens same card');
  assert.equal(nearby.page.data.guideMode, true);
  assert.equal(nearby.page.data.city, 'beijing');
  assert.equal(nearby.page.data.mallFilter, '北京荟聚购物中心');
  assert.equal(app.globalData.city, 'shanghai');
  assert.equal(mock.storage.get('arkmap:currentCity'), 'shanghai');

  // 重开后普通切回再次不误开
  await nearby.page.exitGuide();
  await flush(3);
  app.onShow(card);
  await nearby.page.onShow({});
  await flush(3);
  assert.equal(nearby.page.data.guideActive, false, 'second ordinary resume must not reopen');
  assert.equal(nearby.page.data.city, 'shanghai');
});

test('导览解析：歧义名称回本城导览，显式南北座精确匹配', async () => {
  const guideLink = loadMiniModule('utils/guide-link.js');

  for (const ambiguous of ['静安大悦城', '上海静安大悦城', '上海市静安大悦城']) {
    const route = guideLink.parseGuideRoute(
      { view: 'guide', city: 'shanghai', mall: encodeURIComponent(ambiguous) },
      'beijing'
    );
    assert.equal(route.city, 'shanghai', ambiguous);
    assert.equal(route.mall, '', ambiguous);
    assert.equal(route.mallFallback, 'ambiguous', ambiguous);
    assert.equal(route.notice, '该商场名称存在歧义，已显示本城导览', ambiguous);
  }

  const south = '静安大悦城（南座）';
  for (const alias of ['上海静安南座', '静安南座', '静安大悦城南座', '静安大悦城（南座）']) {
    const route = guideLink.parseGuideRoute(
      { view: 'guide', city: 'shanghai', mall: encodeURIComponent(alias) },
      'beijing'
    );
    assert.equal(route.mall, south, alias);
    assert.equal(route.mallFallback, '', alias);
    assert.equal(route.notice, '', alias);
  }
  const north = '静安大悦城（北座）';
  for (const alias of ['上海静安北座', '静安北座', '静安大悦城北座', '静安大悦城（北座）']) {
    const route = guideLink.parseGuideRoute(
      { view: 'guide', city: 'shanghai', mall: encodeURIComponent(alias) },
      'beijing'
    );
    assert.equal(route.mall, north, alias);
    assert.equal(route.mallFallback, '', alias);
    assert.equal(route.notice, '', alias);
  }

  // 歧义名称不写入分享路径与 mall 字段
  const share = guideLink.buildGuideShare('shanghai', '上海', '静安大悦城');
  assert.equal(share.ok, true);
  assert.equal(share.mall, '');
  assert.equal(share.path, '/pages/nearby/nearby?view=guide&city=shanghai');
  assert.equal(guideLink.buildGuidePath('shanghai', '静安大悦城'), '/pages/nearby/nearby?view=guide&city=shanghai');
  assert.equal(
    guideLink.buildGuidePath('shanghai', '上海静安南座'),
    '/pages/nearby/nearby?view=guide&city=shanghai&mall=' + encodeURIComponent(south)
  );
});

test('导览解析：本市中文前缀+唯一商场别名规范化，跨城拒绝', () => {
  const guideLink = loadMiniModule('utils/guide-link.js');
  const cases = [
    ['chengdu', '成都天府红', '天府红购物中心'],
    ['chengdu', '天府红', '天府红购物中心'],
    ['chengdu', '天府红购物中心', '天府红购物中心'],
    ['guangzhou', '广州动漫星城', '动漫星城'],
    ['guangzhou', '动漫星城', '动漫星城'],
    ['chongqing', '重庆方圆LIVE', '方圆LIVE'],
    ['chongqing', '方圆LIVE', '方圆LIVE'],
  ];
  for (const [city, input, expected] of cases) {
    const route = guideLink.parseGuideRoute(
      { view: 'guide', city: city, mall: encodeURIComponent(input) },
      'beijing'
    );
    assert.equal(route.isGuide, true, input);
    assert.equal(route.mall, expected, input);
    assert.equal(route.mallFallback, '', input);
    assert.equal(route.notice, '', input);
    assert.equal(guideLink.resolveMallForCity(city, input), expected, input);
  }
  const crossCity = [
    ['shanghai', '广州动漫星城'],
    ['chongqing', '广州动漫星城'],
    ['chengdu', '广州动漫星城'],
    ['shanghai', '成都天府红'],
    ['shanghai', '重庆方圆LIVE'],
    ['guangzhou', '成都天府红'],
    ['chengdu', '静安大悦城'],
  ];
  for (const [city, input] of crossCity) {
    const route = guideLink.parseGuideRoute(
      { view: 'guide', city: city, mall: encodeURIComponent(input) },
      'beijing'
    );
    assert.equal(route.mall, '', city + ' ' + input);
    assert.equal(route.mallFallback, 'unknown', city + ' ' + input);
    assert.equal(route.notice, '未找到该商场，已显示本城导览', city + ' ' + input);
    assert.equal(guideLink.resolveMallForCity(city, input), '', city + ' ' + input);
  }
});

test('导览页面：歧义名称回落本城导览并提示，显式座与本市别名直达正确商场', async () => {
  const ambiguous = await openGuide({
    appCity: 'shanghai',
    query: { view: 'guide', city: 'shanghai', mall: encodeURIComponent('静安大悦城') },
  });
  assert.equal(ambiguous.page.data.city, 'shanghai');
  assert.equal(ambiguous.page.data.guideActive, true);
  assert.equal(ambiguous.page.data.guideMode, true);
  assert.equal(ambiguous.page.data.mallFilter, 'all');
  assert.equal(ambiguous.page.data.guideNotice, '该商场名称存在歧义，已显示本城导览');

  const south = await openGuide({
    appCity: 'beijing',
    query: { view: 'guide', city: 'shanghai', mall: encodeURIComponent('上海静安南座') },
  });
  assert.equal(south.page.data.mallFilter, '静安大悦城（南座）');
  assert.equal(south.page.data.guideNotice, '');
  assert.ok(floorsForMall(south.page, '静安大悦城（南座）'));

  const north = await openGuide({
    appCity: 'beijing',
    query: { view: 'guide', city: 'shanghai', mall: encodeURIComponent('上海静安北座') },
  });
  assert.equal(north.page.data.mallFilter, '静安大悦城（北座）');
  assert.equal(north.page.data.guideNotice, '');
  assert.ok(floorsForMall(north.page, '静安大悦城（北座）'));

  const chengdu = await openGuide({
    appCity: 'beijing',
    query: { view: 'guide', city: 'chengdu', mall: encodeURIComponent('成都天府红') },
  });
  assert.equal(chengdu.page.data.city, 'chengdu');
  assert.equal(chengdu.page.data.mallFilter, '天府红购物中心');
  assert.equal(chengdu.page.data.guideNotice, '');

  const guangzhou = await openGuide({
    appCity: 'beijing',
    query: { view: 'guide', city: 'guangzhou', mall: encodeURIComponent('广州动漫星城') },
  });
  assert.equal(guangzhou.page.data.city, 'guangzhou');
  assert.equal(guangzhou.page.data.mallFilter, '动漫星城');
  assert.equal(guangzhou.page.data.guideNotice, '');

  const crossCity = await openGuide({
    appCity: 'shanghai',
    query: { view: 'guide', city: 'shanghai', mall: encodeURIComponent('广州动漫星城') },
  });
  assert.equal(crossCity.page.data.city, 'shanghai');
  assert.equal(crossCity.page.data.mallFilter, 'all');
  assert.equal(crossCity.page.data.guideNotice, '未找到该商场，已显示本城导览');
});

test('导览慢加载中手动切换商场筛选，不保留旧加载并保留原城市筛选能力', async () => {
  for (const queryMode of ['encoded', 'decoded']) {
    const delay = 60;
    clearMiniCache();
    const mock = createWxMock({
      storage: { 'arkmap:currentCity': 'shanghai' },
      request: makeBundledRequest({ delay }),
    });
    mock.wx.getDeviceInfo = () => ({ platform: 'ios' });
    mock.wx.getSystemInfoSync = () => ({ platform: 'ios', windowWidth: 375, windowHeight: 667, pixelRatio: 2 });
    mock.wx.getAccountInfoSync = () => ({ miniProgram: { envVersion: 'release' } });
    globalThis.wx = mock.wx;
    const app = loadAppDefinition(mock);
    const guideLink = loadMiniModule('utils/guide-link.js');
    const share = guideLink.buildGuideShare('shanghai', '上海', '五角场万达广场');
    const raw = share.path.slice(share.path.indexOf('?') + 1);
    const query = {};
    for (const part of raw.split('&')) {
      const eq = part.indexOf('=');
      const key = decodeURIComponent(part.slice(0, eq));
      const value = part.slice(eq + 1);
      query[key] = queryMode === 'decoded' ? decodeURIComponent(value) : value;
    }
    const opts = { path: '/pages/nearby/nearby', query, scene: 1007 };
    app.onLaunch(opts);
    app.onShow(opts);
    const nearby = loadSharedPage(mock, app, 'pages/nearby/nearby.js', {
      config: { dataBaseUrl: BASE, cloudEnv: 'dev-env' },
    });
    const loadP = nearby.page.onLoad(query);
    const showP = nearby.page.onShow();
    await flush(1);
    assert.equal(nearby.page.data.loading, true, queryMode + ' slow load pending');
    assert.equal(nearby.page.data.guideActive, true, queryMode + ' guide opening');
    nearby.page.setMallFilter({ currentTarget: { dataset: { value: '美罗城' } } });
    await Promise.allSettled([loadP, showP]);
    await new Promise((resolve) => setTimeout(resolve, 220));
    await flush(4);
    assert.equal(nearby.page.data.loading, false, queryMode + ' loading finished');
    assert.equal(nearby.page.data.city, 'shanghai', queryMode + ' city');
    assert.equal(nearby.page.data.guideActive, true, queryMode + ' guide remains');
    assert.equal(nearby.page.data.mallFilter, '美罗城', queryMode + ' manual mall kept');
    await nearby.page.exitGuide();
    await new Promise((resolve) => setTimeout(resolve, 220));
    await flush(4);
    assert.equal(nearby.page.data.guideActive, false, queryMode + ' exit guide');
    assert.equal(nearby.page.data.city, 'shanghai', queryMode + ' restore city');
  }
});
