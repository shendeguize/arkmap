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

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const WXML = fs.readFileSync(path.join(ROOT, 'miniprogram/pages/trips/trips.wxml'), 'utf8');
const WXSS = fs.readFileSync(path.join(ROOT, 'miniprogram/pages/trips/trips.wxss'), 'utf8');
const floorOrder = loadMiniModule('utils/floor-order.js');

const GZ_ROUTE = ['store-gz-016', 'store-gz-024', 'store-gz-014'];

function previewMock(storage = {}) {
  const mock = createWxMock({ storage });
  mock.wx.getDeviceInfo = () => ({ platform: 'devtools' });
  return mock;
}

function tripsStorage(route, favorites) {
  return {
    'arkmap:trips.v1': JSON.stringify({
      version: 1,
      cities: {
        guangzhou: { favorites: favorites || [], route: route },
      },
    }),
  };
}

async function openTrips(query, storage, appCity, options = {}) {
  const mock = previewMock(storage || {});
  let writes = 0;
  const originalSet = mock.wx.setStorageSync;
  mock.wx.setStorageSync = function setStorageSync(key, value) {
    writes += 1;
    return originalSet(key, value);
  };
  if (options.modalHandler) mock.wx.showModal = options.modalHandler;
  const loaded = loadPage('pages/trips/trips.js', {
    wxMock: mock,
    config: { dataBaseUrl: '' },
    appData: { city: appCity || 'guangzhou' },
  });
  await loaded.page.onLoad(query || {});
  await flush(2);
  return { ...loaded, mock, getWrites: () => writes };
}

function snapshotStorage(mock) {
  return [...mock.storage.entries()]
    .map(([k, v]) => [k, String(v)])
    .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
}

function floorOverviewHandler() {
  const start = WXML.indexOf('class="floor-overview"');
  assert.ok(start >= 0, '模板缺少按楼层查看区域');
  const block = WXML.slice(start, WXML.indexOf('wx:for="{{route}}"', start));
  const match = block.match(/bindtap="([^"]+)"/);
  assert.ok(match, '按楼层查看区域缺少展开/收起交互');
  const handlers = [...block.matchAll(/bindtap="([^"]+)"/g)].map((m) => m[1]);
  assert.equal(handlers.length, 1, '按楼层查看只保留一个紧凑展开/收起入口');
  return match[1];
}

test('模板与样式：楼层概览紧凑可展开/收起、只读提示明确且无重复路线卡片', () => {
  assert.match(WXML, /仅供查看，路线顺序不变/);
  assert.match(WXML, /按楼层查看/);
  assert.match(WXML, /floorOverviewOpen \? '收起' : '展开'/);
  assert.match(WXML, /wx:if="\{\{showFloorOverview\}\}" class="floor-overview"/);
  assert.match(WXML, /wx:if="\{\{floorOverviewOpen\}\}" class="floor-overview-body"/);
  assert.match(WXML, /wx:for="\{\{routeGroups\}\}" wx:key="mall"/);
  assert.match(WXML, /wx:for="\{\{item\.floors\}\}" wx:for-item="floorItem" wx:key="floor"/);
  assert.match(WXML, /wx:for="\{\{floorItem\.stops\}\}" wx:for-item="stop" wx:key="order"/);
  assert.equal((WXML.match(/class="floor-overview"/g) || []).length, 1, '楼层概览不得拆成重复长卡片');
  assert.equal((WXML.match(/class="item-card/g) || []).length, 2, '收藏与路线列表卡片数量保持不变');
  assert.match(WXSS, /\.floor-overview\s*\{[^}]*background:\s*#ffffff;/);
  assert.match(WXSS, /\.floor-overview-body\s*\{[^}]*border-top:/);
  assert.ok(!/https?:\/\/|@import|url\(/.test(WXSS));
  assert.ok(!/\?\.|\?\?/.test(WXML), '模板不使用可选链/空值合并');
  const handler = floorOverviewHandler();
  const JS = fs.readFileSync(path.join(ROOT, 'miniprogram/pages/trips/trips.js'), 'utf8');
  assert.match(JS, new RegExp('\\b' + handler + '\\s*\\('), '缺少模板交互处理函数 ' + handler);
});

test('广州真实路线页：同商场三店按楼层从 B2 到 B1 整理，默认收起且只送必要字段', async () => {
  const { page, mock } = await openTrips(
    { city: 'guangzhou', tab: 'route' },
    tripsStorage(GZ_ROUTE),
    'guangzhou'
  );
  assert.equal(page.data.city, 'guangzhou');
  assert.deepEqual(page.data.route.map((x) => x.id), GZ_ROUTE, '默认手工路线顺序不得改变');
  assert.equal(page.data.showFloorOverview, true);
  assert.equal(page.data.floorOverviewOpen, false, '默认收起');
  assert.equal(page.data.routeGroups.length, 1);
  const group = page.data.routeGroups[0];
  assert.equal(group.mall, '动漫星城');
  assert.equal(group.count, 3);
  const ranks = group.floors.map((f) => floorOrder.floorRank(f.floor));
  assert.deepEqual(ranks, [-2, -2, -1], '地下楼层从 B2 到 B1，不得倒序');
  assert.match(group.floors[2].floor, /负一层/);
  assert.deepEqual(group.floors.map((f) => f.floor), [
    '东区负二楼',
    '东区B2F（E2048-2049、2053）',
    '东区负一层（E1107A-A1、ED001-002号商铺）',
  ]);
  const stops = group.floors.reduce((acc, f) => acc.concat(f.stops), []);
  assert.deepEqual(group.floors.map((f) => f.stops.map((s) => s.order)), [[1], [3], [2]]);
  assert.deepEqual(stops.map((s) => s.order).sort(), [1, 2, 3]);
  const routeById = {};
  page.data.route.forEach((r) => { routeById[r.id] = r; });
  for (const floorGroup of group.floors) {
    floorGroup.ids.forEach((id, i) => {
      assert.equal(floorGroup.stops[i].name, routeById[id].name);
    });
  }
  for (const stop of stops) {
    assert.deepEqual(Object.keys(stop).sort(), ['name', 'order'], '只送必要字段，不重复传整条路线数据');
  }
  for (const floorGroup of group.floors) {
    for (const key of ['address', 'latitude', 'longitude', 'store']) {
      assert.equal(key in floorGroup, false);
    }
  }
  const stored = JSON.parse(mock.storage.get('arkmap:trips.v1'));
  assert.deepEqual(stored.cities.guangzhou.route, GZ_ROUTE);
});

test('模板交互：展开/收起不写入存储，不改路线顺序、摘要与已有编辑入口', async () => {
  const { page, mock, getWrites } = await openTrips(
    { city: 'guangzhou', tab: 'route' },
    tripsStorage(GZ_ROUTE),
    'guangzhou'
  );
  const handler = floorOverviewHandler();
  const beforeStorage = snapshotStorage(mock);
  const beforeRoute = page.data.route.map((x) => x.id);
  const beforeSummary = page.data.routeSummary;
  const writesBefore = getWrites();
  assert.equal(typeof page[handler], 'function', '真实 Page 应实现模板绑定的事件');
  page[handler]({ currentTarget: { dataset: {} } });
  assert.equal(page.data.floorOverviewOpen, true);
  assert.equal(page.data.route[0].isFirst, true);
  assert.equal(page.data.route[2].isLast, true);
  page[handler]({ currentTarget: { dataset: {} } });
  assert.equal(page.data.floorOverviewOpen, false);
  assert.deepEqual(page.data.route.map((x) => x.id), beforeRoute, '展开/收起不得改变手工路线');
  assert.equal(page.data.routeSummary, beforeSummary);
  assert.equal(getWrites(), writesBefore, '展开/收起不得写本地存储');
  assert.deepEqual(snapshotStorage(mock), beforeStorage, '展开/收起不得改动存储内容');
  assert.deepEqual(mock.calls.request, []);
  assert.deepEqual(mock.calls.cloud, []);
  // 原有上移/下移编辑仍按手工路线顺序生效，楼层概览随之刷新但不替代编辑
  page.moveStop({ currentTarget: { dataset: { id: 'store-gz-014', delta: '-1' } } });
  assert.deepEqual(page.data.route.map((x) => x.id), ['store-gz-016', 'store-gz-014', 'store-gz-024']);
  const stops = page.data.routeGroups[0].floors.reduce((acc, f) => acc.concat(f.stops), []);
  const byName = {};
  stops.forEach((s) => {
    byName[s.name] = s.order;
  });
  for (const item of page.data.route) {
    assert.equal(byName[item.name], item.order, '楼层概览站点序号跟手工路线一致');
  }
});

test('删除刷新：展开后移除站点即时更新概览，路线不足多站或有意义条件时自动收起隐藏', async () => {
  const { page, mock } = await openTrips(
    { city: 'guangzhou', tab: 'route' },
    tripsStorage(GZ_ROUTE),
    'guangzhou'
  );
  const handler = floorOverviewHandler();
  page[handler]({});
  assert.equal(page.data.floorOverviewOpen, true);
  page.removeStop({ currentTarget: { dataset: { id: 'store-gz-024' } } });
  assert.deepEqual(page.data.route.map((x) => x.id), ['store-gz-016', 'store-gz-014']);
  const idsAfterFirst = page.data.routeGroups.reduce((acc, g) => acc.concat(g.floors.reduce((a, f) => a.concat(f.ids), [])), []);
  assert.deepEqual(idsAfterFirst.sort(), ['store-gz-014', 'store-gz-016'], '删除后概览不得残留已删站点');
  page.removeStop({ currentTarget: { dataset: { id: 'store-gz-016' } } });
  assert.deepEqual(page.data.route.map((x) => x.id), ['store-gz-014']);
  assert.equal(page.data.showFloorOverview, false, '单站路线不显示楼层概览');
  assert.equal(page.data.floorOverviewOpen, false, '路线缩短后自动收起');
  const stored = JSON.parse(mock.storage.get('arkmap:trips.v1'));
  assert.deepEqual(stored.cities.guangzhou.route, ['store-gz-014']);
  // 单站时调用展开入口不会打开
  page[handler]({});
  assert.equal(page.data.floorOverviewOpen, false);
});

test('跨城与清空：切城后收起且不串广州数据，清除路线与无意义分组不显示概览', async () => {
  const storage = {
    'arkmap:trips.v1': JSON.stringify({
      version: 1,
      cities: {
        guangzhou: { favorites: [], route: GZ_ROUTE },
        shanghai: { favorites: [], route: ['store-sh-001', 'store-sh-004'] },
        beijing: { favorites: [], route: ['store-bj-001'] },
      },
    }),
  };
  let modal = null;
  const { page, mock } = await openTrips(
    { city: 'guangzhou', tab: 'route' },
    storage,
    'guangzhou',
    {
      modalHandler(opts) {
        modal = opts;
      },
    }
  );
  const handler = floorOverviewHandler();
  page[handler]({});
  assert.equal(page.data.floorOverviewOpen, true);
  page.selectCity({ currentTarget: { dataset: { city: 'shanghai' } } });
  await flush(3);
  assert.equal(page.data.city, 'shanghai');
  assert.equal(page.data.floorOverviewOpen, false, '切城后必须收起');
  assert.equal(page.data.showFloorOverview, true);
  const shIds = page.data.routeGroups.reduce((acc, g) => acc.concat(g.floors.reduce((a, f) => a.concat(f.ids), [])), []);
  assert.deepEqual(shIds.sort(), ['store-sh-001', 'store-sh-004'], '切城后概览只含当前城市路线');
  assert.ok(shIds.every((id) => id.indexOf('store-sh-') === 0), '不得串入广州门店');
  assert.equal(JSON.parse(mock.storage.get('arkmap:trips.v1')).cities.guangzhou.route.length, 3);
  // 北京单站：不显示楼层概览
  page.selectCity({ currentTarget: { dataset: { city: 'beijing' } } });
  await flush(3);
  assert.equal(page.data.showFloorOverview, false);
  assert.equal(page.data.floorOverviewOpen, false);
  // 切回广州后恢复手工路线，但保持收起；清除路线后隐藏且清空
  page.selectCity({ currentTarget: { dataset: { city: 'guangzhou' } } });
  await flush(3);
  assert.deepEqual(page.data.route.map((x) => x.id), GZ_ROUTE);
  assert.equal(page.data.showFloorOverview, true);
  assert.equal(page.data.floorOverviewOpen, false);
  page[handler]({});
  assert.equal(page.data.floorOverviewOpen, true);
  page.clearRoute();
  assert.ok(modal, '应有清除确认弹窗');
  modal.success({ confirm: true, cancel: false });
  assert.equal(page.data.routeCount, 0);
  assert.deepEqual(page.data.routeGroups, []);
  assert.equal(page.data.showFloorOverview, false);
  assert.equal(page.data.floorOverviewOpen, false);
});

test('无意义分组：同商场同楼层多站不显示楼层概览', async () => {
  const storage = {
    'arkmap:trips.v1': JSON.stringify({
      version: 1,
      cities: { shanghai: { favorites: [], route: ['store-sh-001', 'store-sh-006'] } },
    }),
  };
  const { page } = await openTrips({ city: 'shanghai', tab: 'route' }, storage, 'shanghai');
  assert.equal(page.data.city, 'shanghai');
  assert.deepEqual(page.data.route.map((x) => x.id), ['store-sh-001', 'store-sh-006']);
  assert.equal(page.data.routeGroups.length, 1);
  assert.equal(page.data.routeGroups[0].floors.length, 1);
  assert.equal(page.data.showFloorOverview, false, '仅一个楼层分组时无查看意义，不显示');
});
