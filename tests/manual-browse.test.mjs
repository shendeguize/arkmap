import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  createWxMock,
  flush,
  loadBundled,
  loadMiniModule,
  loadPage,
  makeBundledRequest,
} from './helpers/miniprogram-harness.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const MINI = path.resolve(HERE, '../miniprogram');
const bundled = loadBundled();
const EXPECTED_STORES = bundled.cities.shanghai.store_count;
const EXPECTED_BOXES = bundled.catalog.boxes.length;
const PAGES = ['nearby/nearby', 'cities/cities', 'search/search', 'sources/sources'];

function uniqueCoordCount(stores) {
  return new Set(stores.map((s) => `${s.latitude},${s.longitude}`)).size;
}

function read(rel) {
  return fs.readFileSync(path.join(MINI, rel), 'utf8');
}

function assertBindingsExist(page) {
  const wxml = read(`pages/${page}.wxml`);
  const js = read(`pages/${page}.js`);
  const handlers = [...wxml.matchAll(/bind(?:tap|input|confirm|markertap)="([^"]+)"/g)].map((m) => m[1]);
  assert.ok(handlers.length > 0, `${page} 应有交互绑定`);
  for (const handler of new Set(handlers)) {
    assert.match(js, new RegExp(`\\b${handler}\\s*\\(`), `${page} 缺少事件处理函数 ${handler}`);
  }
}

test('无定位版本：app.json 与 app.js 无位置权限与残留，标题不暗示定位', () => {
  const app = JSON.parse(read('app.json'));
  assert.equal(app.requiredPrivateInfos, undefined, '不应再声明 requiredPrivateInfos');
  assert.equal(app.permission, undefined, '不应再声明位置权限说明');
  const appJs = read('app.js');
  assert.doesNotMatch(appJs, /lastLocation|getLocation|chooseLocation|userLocation/);
  for (const page of PAGES) {
    const js = read(`pages/${page}.js`);
    assert.doesNotMatch(js, /wx\.getLocation/, `${page} 不应调用 getLocation`);
    assert.doesNotMatch(js, /wx\.chooseLocation/, `${page} 不应调用 chooseLocation`);
    const wxml = read(`pages/${page}.wxml`);
    assert.doesNotMatch(wxml, /使用我的位置|重新定位|取消定位|定位中|拒绝定位|show-location/);
  }
  const submitJs = read('pages/submit/submit.js');
  assert.doesNotMatch(submitJs, /wx\.chooseLocation|wx\.getLocation/);
  // 首页与 tab 标题不暗示定位
  assert.doesNotMatch(app.window.navigationBarTitleText, /附近|定位|我的位置/);
  for (const tab of app.tabBar.list) {
    assert.doesNotMatch(tab.text, /附近|定位|我的位置/);
  }
  const nearbyJson = JSON.parse(read('pages/nearby/nearby.json'));
  assert.doesNotMatch(nearbyJson.navigationBarTitleText, /附近|定位|我的位置/);
  assert.match(nearbyJson.navigationBarTitleText, /谷店/);
});

test('无定位版本：四个页面事件绑定均存在有效处理函数', () => {
  for (const page of PAGES) assertBindingsExist(page);
});

test('手动浏览：附近页地图/列表/筛选/商圈/图鉴入口联动', async () => {
  const mock = createWxMock({});
  const { page, calls, app } = loadPage('pages/nearby/nearby.js', {
    wxMock: mock,
    config: { dataBaseUrl: '' },
  });
  page.onLoad();
  await flush(3);
  assert.equal(page.data.loading, false);
  assert.equal(page.data.error, '');
  assert.equal(page.data.cityName, '上海');
  assert.equal(page.data.stores.length, EXPECTED_STORES);
  assert.equal(page.data.visibleCount, EXPECTED_STORES);
  assert.equal(page.data.markers.length, Math.min(uniqueCoordCount(page.data.stores), 50));
  assert.equal(typeof page.locate, 'undefined');
  assert.equal(typeof page.setRadiusFilter, 'undefined');
  assert.ok(!('hasLocation' in page.data));
  assert.ok(!('locationState' in page.data));
  assert.ok(page.data.stores.every((s) => s.distance === undefined));
  assert.ok(page.data.mallFilters.length > 1, '应提供商圈筛选');
  assert.equal(page.data.mallFilters[0].value, 'all');

  // 商圈筛选
  const mall = page.data.mallFilters[1].value;
  page.setMallFilter({ currentTarget: { dataset: { value: mall } } });
  assert.equal(page.data.mallFilter, mall);
  assert.ok(page.data.stores.length > 0 && page.data.stores.length < EXPECTED_STORES);
  assert.ok(page.data.stores.every((s) => s.mall === mall));
  // 地图标记与筛选同步：同坐标聚合后按位置计
  assert.equal(page.data.markers.length, uniqueCoordCount(page.data.stores));
  assert.equal(page.data.markerGroups.length, page.data.markers.length);

  // 叠加等级/核实筛选后清空
  page.setLevelFilter({ currentTarget: { dataset: { value: 'some-plus' } } });
  assert.ok(page.data.stores.every((s) => ['some', 'many', 'main'].includes(s.arknights_level)));
  page.toggleVerifyFilter();
  assert.equal(page.data.verifyFilter, 'verified');
  assert.ok(page.data.stores.every((s) => s.trusted));
  page.clearFilters();
  assert.equal(page.data.mallFilter, 'all');
  assert.equal(page.data.levelFilter, 'all');
  assert.equal(page.data.verifyFilter, 'all');
  assert.equal(page.data.stores.length, EXPECTED_STORES);

  // 空态：筛选到 0 时仍可清除
  page.setMallFilter({ currentTarget: { dataset: { value: '不存在的商圈' } } });
  assert.equal(page.data.stores.length, 0);
  assert.equal(page.data.markers.length, 0);
  page.clearFilters();
  assert.equal(page.data.stores.length, EXPECTED_STORES);
  assert.equal(page.data.mallFilter, 'all');

  // 多店标记点击展开门店选择，不直接进入单店；单店标记点击直达
  const multiIndex = page.data.markerGroups.findIndex((g) => g.count > 1);
  assert.ok(multiIndex >= 0, '真实数据应存在多店聚合位置');
  page.onMarkerTap({ markerId: multiIndex });
  assert.equal(calls.navigateTo.length, 0, '多店聚合标记不应直接跳转门店');
  assert.equal(page.data.groupPanelOpen, true);
  assert.equal(page.data.selectedGroup.count, page.data.markerGroups[multiIndex].count);
  const singleIndex = page.data.markerGroups.findIndex((g) => g.count === 1);
  page.onMarkerTap({ markerId: singleIndex });
  assert.match(calls.navigateTo[0].url, /^\/pages\/store\/store\?id=/);
  page.openStore({ currentTarget: { dataset: { id: 'store-sh-002' } } });
  page.goCities();
  page.goSearch();
  assert.match(calls.navigateTo[1].url, /store-sh-002/);
  assert.equal(calls.navigateTo[2].url, '/pages/cities/cities');
  assert.equal(calls.switchTab[0].url, '/pages/search/search');

  // 分享入口
  const share = page.onShareAppMessage();
  assert.equal(share.path, '/pages/nearby/nearby');

  // 返回附近页（onShow）不重置商圈与等级筛选
  page.setMallFilter({ currentTarget: { dataset: { value: mall } } });
  page.setLevelFilter({ currentTarget: { dataset: { value: 'some-plus' } } });
  const filteredCount = page.data.stores.length;
  page.onShow();
  await flush(3);
  assert.equal(page.data.loading, false);
  assert.equal(page.data.mallFilter, mall, '返回页面应保留商圈筛选');
  assert.equal(page.data.levelFilter, 'some-plus');
  assert.equal(page.data.stores.length, filteredCount);

  // 下拉刷新同城也保留筛选，不重置
  await page.onPullDownRefresh();
  assert.equal(page.data.loading, false);
  assert.equal(calls.stopPullDownRefresh, 1);
  assert.equal(page.data.mallFilter, mall);
  assert.equal(page.data.levelFilter, 'some-plus');

  // 切城后清空筛选并重建商圈列表
  page.city = 'beijing';
  app.globalData.city = 'shanghai';
  page.onShow();
  await flush(3);
  assert.equal(page.data.loading, false);
  assert.equal(page.data.mallFilter, 'all');
  assert.equal(page.data.levelFilter, 'all');
  assert.equal(page.data.verifyFilter, 'all');
  assert.equal(page.data.stores.length, EXPECTED_STORES);
});

test('手动浏览：筛选与地图联动，地图中心随筛选结果更新', async () => {
  const { page } = loadPage('pages/nearby/nearby.js', {
    wxMock: createWxMock({}),
    config: { dataBaseUrl: '' },
  });
  page.onLoad();
  await flush(3);
  const mall = page.data.mallFilters[1].value;
  page.setMallFilter({ currentTarget: { dataset: { value: mall } } });
  assert.ok(page.data.markers.length > 0);
  assert.equal(page.data.markers.length, uniqueCoordCount(page.data.stores));
  const center = page.cityCenter(page.data.stores);
  assert.ok(Math.abs(page.data.mapCenter.lat - center.lat) < 1e-9);
  assert.ok(Math.abs(page.data.mapCenter.lng - center.lng) < 1e-9);
  // 标记点击映射到筛选后的门店
  const first = page.data.stores[0];
  page.onMarkerTap({ markerId: 0 });
  assert.equal(page.data.markerStores[0].id, first.id);

  // 清空筛选后地图回到全部门店中心
  page.clearFilters();
  const allCenter = page.cityCenter(page.data.stores);
  assert.ok(Math.abs(page.data.mapCenter.lat - allCenter.lat) < 1e-9);
  assert.equal(page.data.markers.length, Math.min(uniqueCoordCount(page.data.stores), 50));
});

test('手动浏览：关于页清理本机数据后回到附近页重新加载生效', async () => {
  const requestHandler = makeBundledRequest();
  const mock = createWxMock({ request: requestHandler });
  const { page, app, storage } = loadPage('pages/nearby/nearby.js', {
    wxMock: mock,
    config: { dataBaseUrl: 'https://cdn.example.test/arkmap' },
  });
  storage.set('arkmap:currentCity', 'shanghai');
  app.globalData.city = 'shanghai';
  page.onLoad();
  await flush(5);
  assert.equal(page.data.loading, false);
  assert.equal(page.data.stores.length, EXPECTED_STORES);
  const firstRequests = requestHandler.urls.length;
  assert.ok(firstRequests >= 3);

  // 模拟关于页 confirmClearLocalData：清理缓存、重置默认城市
  const dataModule = loadMiniModule('utils/data.js');
  dataModule.clearCache();
  app.globalData.city = 'shanghai';
  page.onShow();
  await flush(5);
  assert.equal(page.data.loading, false);
  assert.equal(page.data.stores.length, EXPECTED_STORES);
  assert.ok(requestHandler.urls.length > firstRequests, '清理后回页应重新请求数据');
  assert.equal(storage.has('arkmap:currentCity'), false);
});

test('手动浏览：附近页加载失败与过期提示可重试', async () => {
  const mock = createWxMock({});
  const { page, calls } = loadPage('pages/nearby/nearby.js', {
    wxMock: mock,
    config: { dataBaseUrl: '' },
  });
  page.setData({ loading: false, error: '门店信息加载失败' });
  assert.match(read('pages/nearby/nearby.wxml'), /bindtap="load"/);
  await page.load();
  assert.equal(page.data.error, '');
  assert.equal(page.data.loading, false);
  assert.equal(calls.navigateTo.length, 0);
});

test('手动浏览：城市页选择、刷新、错误重试与空态', async () => {
  const mock = createWxMock({});
  const { page, calls, storage, app } = loadPage('pages/cities/cities.js', {
    wxMock: mock,
    config: { dataBaseUrl: '' },
  });
  page.onLoad();
  await flush(3);
  assert.equal(page.data.loading, false);
  assert.equal(page.data.cities.length, 1);
  assert.equal(page.data.cities[0].isCurrent, true);
  assert.equal(page.data.cities[0].storeCount, EXPECTED_STORES);
  page.chooseCity({ currentTarget: { dataset: { city: 'shanghai' } } });
  assert.equal(storage.get('arkmap:currentCity'), 'shanghai');
  assert.equal(app.globalData.city, 'shanghai');
  assert.equal(calls.switchTab[0].url, '/pages/nearby/nearby');
  // 缺少 city 时忽略
  page.chooseCity({ currentTarget: { dataset: {} } });
  assert.equal(calls.switchTab.length, 1);

  page.clearCache();
  assert.ok(calls.showToast.some((t) => /最新数据/.test(String(t.title))));
  await flush(3);
  assert.equal(page.data.loading, false);

  const wxml = read('pages/cities/cities.wxml');
  assert.match(wxml, /暂无可选城市/);
  assert.match(wxml, /bindtap="load"/);
  page.setData({ cities: [], loading: false });
  assert.equal(page.data.cities.length, 0);
});

test('手动浏览：搜索页门店/盒号/空态建议/最近搜索/清除与错误重试', async () => {
  const mock = createWxMock({});
  const { page, calls, storage } = loadPage('pages/search/search.js', {
    wxMock: mock,
    config: { dataBaseUrl: '' },
  });
  page.onLoad();
  await flush(4);
  assert.equal(page.data.loading, false);
  assert.equal(page.data.allStores.length, EXPECTED_STORES);
  assert.equal(page.data.allBoxes.length, EXPECTED_BOXES);
  assert.equal(page.data.stores.length, EXPECTED_STORES);

  // 门店搜索与清除
  page.onInput({ detail: { value: '百联ZX' } });
  assert.ok(page.data.stores.length >= 6);
  page.onConfirm({ detail: { value: '百联ZX' } });
  assert.ok(page.data.recentSearches.includes('百联ZX'));
  page.clearQuery();
  assert.equal(page.data.query, '');
  assert.equal(page.data.stores.length, EXPECTED_STORES);

  // 空态建议可点击
  page.onInput({ detail: { value: '不存在的门店xyz' } });
  assert.equal(page.data.stores.length, 0);
  const wxml = read('pages/search/search.wxml');
  assert.match(wxml, /data-query="百联ZX" bindtap="useRecent"/);
  page.useRecent({ currentTarget: { dataset: { query: '百联ZX' } } });
  assert.ok(page.data.stores.length >= 6);

  // 盒号模式、图鉴联动与收起
  page.switchMode({ currentTarget: { dataset: { mode: 'box' } } });
  page.onInput({ detail: { value: '52.0' } });
  assert.equal(page.data.boxes.length, 1);
  assert.equal(page.data.boxes[0].statusLabel, '已发售', '盒号在售状态不暗示门店有货');
  assert.ok(page.data.allBoxes.every((b) => b.statusLabel !== '在售/已上架'));
  assert.doesNotMatch(wxml, /在售\/已上架/);
  page.selectBox({ currentTarget: { dataset: { id: 'box-pass-52' } } });
  assert.equal(page.data.selectedBox.id, 'box-pass-52');
  assert.deepEqual(page.data.boxStores, [], '52.0 仅为品牌公告，不关联分店');
  // 盒号空态建议
  page.onInput({ detail: { value: '不存在盒号xyz' } });
  assert.equal(page.data.boxes.length, 0);
  assert.equal(page.data.selectedBox, null);
  assert.match(wxml, /data-query="52.0" bindtap="useRecent"/);
  page.useRecent({ currentTarget: { dataset: { query: '52.0' } } });
  page.selectBox({ currentTarget: { dataset: { id: 'box-pass-52' } } });
  page.clearSelectedBox();
  assert.equal(page.data.selectedBox, null);
  assert.equal(page.data.boxStores.length, 0);

  // 门店详情跳转与最近搜索（使用有分店级 54.0 证据的 051）
  page.onInput({ detail: { value: '54.0' } });
  page.selectBox({ currentTarget: { dataset: { id: 'box-pass-54' } } });
  page.openStore({ currentTarget: { dataset: { id: 'store-sh-051' } } });
  assert.match(calls.navigateTo[0].url, /store-sh-051/);
  assert.ok(storage.get('arkmap:recentSearches').includes('52.0'));
  page.clearRecent();
  assert.deepEqual(page.data.recentSearches, []);

  // 从门店详情跳转盒号：onShow 读取 searchQuery 并自动搜索
  storage.set('arkmap:searchQuery', '52.0');
  page.onShow();
  assert.equal(page.data.mode, 'box');
  assert.equal(page.data.query, '52.0');
  assert.equal(page.data.boxes.length, 1);

  // 切换城市后回页自动重载
  const app = globalThis.getApp();
  app.globalData.city = 'shanghai';
  await page.load();
  assert.equal(page.data.loading, false);
});

test('手动浏览：来源页统计/展开收起/复制链接与错误重试', async () => {
  const { page, calls } = loadPage('pages/sources/sources.js', {
    wxMock: createWxMock({}),
    config: { dataBaseUrl: '' },
  });
  page.onLoad();
  await flush(3);
  assert.equal(page.data.loading, false);
  assert.equal(page.data.storeCount, EXPECTED_STORES);
  assert.equal(page.data.showMore, false);
  page.toggleMore();
  assert.equal(page.data.showMore, true);
  page.copyLink({ currentTarget: { dataset: { url: page.data.issuesUrl } } });
  assert.equal(calls.setClipboardData[0].data, page.data.issuesUrl);
  page.copyLink({ currentTarget: { dataset: {} } });
  assert.equal(calls.setClipboardData.length, 1);
  page.toggleMore();
  assert.equal(page.data.showMore, false);

  const wxml = read('pages/sources/sources.wxml');
  assert.match(wxml, /bindtap="load"/);
  assert.match(wxml, /门店位置用于地图标记和导航/);
  assert.doesNotMatch(wxml, /版权与来源|复制数据说明链接|不承诺实时库存/);
  const visible = wxml
    .replace(/<block wx:if="\{\{loading\}\}">[\s\S]*?<\/block>/, '')
    .replace(/<view wx:elif="\{\{error\}\}"[\s\S]*?<\/view>\s*<\/view>/, '')
    .replace(/<[^>]+>/g, '')
    .replace(/\{\{[^}]+\}\}/g, 'X')
    .replace(/\s+/g, '');
  assert.ok(visible.length <= 250, `来源页文案应精简，当前 ${visible.length} 字`);
  assert.doesNotMatch(wxml, /到店前请先确认。<\/view>\s*<\/view>\s*<view class="divider">/);
  page.setData({ loading: false, error: '来源说明暂时无法加载' });
  assert.equal(page.data.error, '来源说明暂时无法加载');
});
