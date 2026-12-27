import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  createWxMock,
  flush,
  loadBundled,
  loadPage,
} from './helpers/miniprogram-harness.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const MINI = path.resolve(HERE, '../miniprogram');
const bundled = loadBundled();
const EXPECTED_STORES = bundled.cities.shanghai.store_count;
const ZX_COORD = { latitude: 31.2370814, longitude: 121.4832523 };
const ZX_STORES = bundled.cities.shanghai.stores.filter(
  (s) => s.latitude === ZX_COORD.latitude && s.longitude === ZX_COORD.longitude
);
const ZX_COUNT = ZX_STORES.length;

function read(rel) {
  return fs.readFileSync(path.join(MINI, rel), 'utf8');
}

test('同坐标聚合：真实数据百联ZX 同坐标门店聚合为一个标记并展示数量', async () => {
  const { page, calls } = loadPage('pages/nearby/nearby.js', {
    wxMock: createWxMock({}),
    config: { dataBaseUrl: '' },
  });
  page.onLoad();
  await flush(3);
  assert.equal(page.data.stores.length, EXPECTED_STORES);
  const groups = page.data.markerGroups;
  const zx = groups.find(
    (g) => g.latitude === ZX_COORD.latitude && g.longitude === ZX_COORD.longitude
  );
  assert.ok(zx, '百联ZX 坐标应存在聚合组');
  assert.equal(zx.count, ZX_COUNT, '百联ZX 同坐标门店应聚合同一位置');
  assert.deepEqual(
    zx.stores.map((s) => s.id).sort(),
    ZX_STORES.map((s) => s.id).sort()
  );
  for (const id of ['store-sh-001', 'store-sh-002', 'store-sh-003', 'store-sh-004', 'store-sh-005', 'store-sh-006', 'store-sh-008', 'store-sh-051']) {
    assert.ok(zx.stores.some((s) => s.id === id), '百联ZX 聚合应包含 ' + id);
  }
  assert.ok(zx.stores.every((s) => s.mall === '百联ZX创趣场'));
  assert.ok(zx.stores.every((s) => s.floor), '聚合门店应带楼层');
  assert.equal(zx.title, '百联ZX创趣场');
  const marker = page.data.markers.find((m) => m.id === zx.id);
  assert.equal(marker.latitude, ZX_COORD.latitude, '标记坐标不偏移');
  assert.equal(marker.longitude, ZX_COORD.longitude, '标记坐标不偏移');
  assert.equal(marker.label.content, String(ZX_COUNT), '标记直观展示门店数量');
  assert.ok(marker.callout.content.includes(`${ZX_COUNT}家门店`));

  // 多店标记点击：不直接进入某一家，而是在地图下展示可收起门店选择
  page.onMarkerTap({ markerId: zx.id });
  assert.equal(calls.navigateTo.length, 0, '多店标记不应直接进店');
  assert.equal(page.data.groupPanelOpen, true);
  assert.equal(page.data.selectedGroupKey, zx.key);
  assert.equal(page.data.selectedGroup.stores.length, ZX_COUNT);
  const wxml = read('pages/nearby/nearby.wxml');
  assert.match(wxml, /bindmarkertap="onMarkerTap"/);
  assert.match(wxml, /bindcallouttap="onCalloutTap"/);
  assert.match(wxml, /selectedGroup\.stores/);
  assert.match(wxml, /item\.floor/);
  assert.match(wxml, /bindtap="toggleGroupPanel"/);
  // 支持微信事件 detail.markerId 形式
  page.toggleGroupPanel();
  assert.equal(page.data.groupPanelOpen, false, '门店选择可收起');
  page.onCalloutTap({ detail: { markerId: zx.id } });
  assert.equal(page.data.groupPanelOpen, true, '点气泡也可展开');
  assert.equal(page.data.selectedGroup.count, ZX_COUNT);

  // 聚合内每家门店均可访问
  for (const store of zx.stores) {
    page.openStore({ currentTarget: { dataset: { id: store.id } } });
  }
  assert.equal(calls.navigateTo.length, ZX_COUNT);
  assert.deepEqual(
    calls.navigateTo.map((c) => c.url),
    zx.stores.map((s) => '/pages/store/store?id=' + encodeURIComponent(s.id))
  );

  // 聚合不重复展示：列表仍是全部门店各一次
  assert.equal(new Set(page.data.stores.map((s) => s.id)).size, EXPECTED_STORES);
  assert.equal(page.data.stores.length, EXPECTED_STORES);
  assert.equal(page.data.visibleCount, EXPECTED_STORES);
});

test('同坐标聚合：单店标记点击直达门店详情', async () => {
  const { page, calls } = loadPage('pages/nearby/nearby.js', {
    wxMock: createWxMock({}),
    config: { dataBaseUrl: '' },
  });
  page.onLoad();
  await flush(3);
  const single = page.data.markerGroups.find((g) => g.count === 1);
  assert.ok(single, '真实数据应存在单店位置');
  assert.equal(single.title, single.stores[0].name);
  const marker = page.data.markers.find((m) => m.id === single.id);
  assert.equal(marker.label, undefined, '单店标记不显示数量角标');
  assert.equal(marker.latitude, single.stores[0].latitude);
  assert.equal(marker.longitude, single.stores[0].longitude);
  page.onMarkerTap({ markerId: single.id });
  assert.equal(calls.navigateTo.length, 1);
  assert.equal(calls.navigateTo[0].url, '/pages/store/store?id=' + encodeURIComponent(single.stores[0].id));
  assert.equal(page.data.groupPanelOpen, false, '单店不展开门店选择');
});

test('同坐标聚合：筛选后按剩余门店重新聚合，切换筛选关闭门店选择且不改变筛选语义', async () => {
  const { page } = loadPage('pages/nearby/nearby.js', {
    wxMock: createWxMock({}),
    config: { dataBaseUrl: '' },
  });
  page.onLoad();
  await flush(3);
  const zx = page.data.markerGroups.find((g) => g.latitude === ZX_COORD.latitude && g.longitude === ZX_COORD.longitude);
  page.onMarkerTap({ markerId: zx.id });
  assert.equal(page.data.groupPanelOpen, true);

  // 商圈筛选
  page.setMallFilter({ currentTarget: { dataset: { value: '百联ZX创趣场' } } });
  assert.equal(page.data.groupPanelOpen, false, '切换筛选应关闭门店选择');
  assert.equal(page.data.selectedGroup, null);
  assert.equal(page.data.markerGroups.length, 1);
  assert.equal(page.data.markerGroups[0].count, ZX_COUNT);

  // 等级筛选语义保持不变
  page.setLevelFilter({ currentTarget: { dataset: { value: 'some-plus' } } });
  assert.ok(page.data.stores.every((s) => ['some', 'many', 'main'].includes(s.arknights_level)));
  assert.ok(page.data.stores.length < EXPECTED_STORES);
  page.setLevelFilter({ currentTarget: { dataset: { value: 'main-many' } } });
  assert.ok(page.data.stores.every((s) => ['main', 'many'].includes(s.arknights_level)));
  page.setLevelFilter({ currentTarget: { dataset: { value: 'all' } } });
  page.clearFilters();
  assert.equal(page.data.stores.length, EXPECTED_STORES);
  assert.equal(page.data.markerGroups.find((g) => g.key === zx.key).count, ZX_COUNT);
});

test('同坐标聚合：50 上限按位置计，超过 50 个位置时截断到 50 个且映射正确', async () => {
  const { page, calls } = loadPage('pages/nearby/nearby.js', {
    wxMock: createWxMock({}),
    config: { dataBaseUrl: '' },
  });
  page.onLoad();
  await flush(3);
  const sample = page.allStores[0];
  const many = [];
  // 60 个位置：前 3 个位置各有 2 家，其余每位置 1 家
  for (let i = 0; i < 57; i++) {
    const latitude = 31 + i * 0.01;
    const longitude = 121 + i * 0.01;
    many.push({
      ...sample,
      id: 'loc-' + String(i).padStart(2, '0') + '-a',
      name: '测试店 ' + i + 'A',
      mall: '测试商圈',
      latitude,
      longitude,
      arknights_level: i < 10 ? 'main' : 'many',
      verification: 'corroborated',
      trusted: true,
      last_verified_at: '2026-12-26',
    });
    if (i < 3) {
      many.push({
        ...sample,
        id: 'loc-' + String(i).padStart(2, '0') + '-b',
        name: '测试店 ' + i + 'B',
        mall: '测试商圈',
        latitude,
        longitude,
        arknights_level: 'many',
        verification: 'corroborated',
        trusted: true,
        last_verified_at: '2026-12-26',
      });
    }
  }
  page.allStores = many;
  page.setData({ mallFilter: 'all', levelFilter: 'all', verifyFilter: 'all' }, () => page.applyFilters());
  assert.equal(page.data.stores.length, 60);
  assert.equal(page.data.markerGroups.length, 50, '50 上限按位置计');
  assert.equal(page.data.markers.length, 50);
  assert.equal(page.data.markerStores.length, 50);
  assert.equal(page.data.markerGroups[0].count, 2);
  assert.equal(page.data.markerGroups[1].count, 2);
  assert.equal(page.data.markerGroups[2].count, 2);
  assert.equal(page.data.markers[0].label.content, '2');
  page.onMarkerTap({ markerId: 0 });
  assert.equal(page.data.groupPanelOpen, true);
  assert.equal(page.data.selectedGroup.stores.length, 2);
  assert.equal(calls.navigateTo.length, 0);
  // 第 50 个位置为单店，点击直达
  page.onMarkerTap({ markerId: 49 });
  assert.equal(calls.navigateTo.length, 1);
  assert.ok(calls.navigateTo[0].url.includes('loc-49-a'));
});

test('同坐标聚合：返回页面保留筛选且重新加载后标记映射仍正确，标签更易懂', async () => {
  const { page, calls } = loadPage('pages/nearby/nearby.js', {
    wxMock: createWxMock({}),
    config: { dataBaseUrl: '' },
  });
  page.onLoad();
  await flush(3);
  page.setMallFilter({ currentTarget: { dataset: { value: '百联ZX创趣场' } } });
  page.onMarkerTap({ markerId: 0 });
  assert.equal(page.data.groupPanelOpen, true);
  page.onShow();
  await flush(3);
  assert.equal(page.data.mallFilter, '百联ZX创趣场');
  assert.equal(page.data.markerGroups.length, 1);
  assert.equal(page.data.markerGroups[0].count, ZX_COUNT);
  assert.equal(page.data.groupPanelOpen, false, '返回页面重新应用筛选后关闭旧门店选择');
  page.onMarkerTap({ markerId: 0 });
  assert.ok(page.data.selectedGroup.stores.some((s) => s.id === 'store-sh-006'));
  page.openStore({ currentTarget: { dataset: { id: 'store-sh-006' } } });
  assert.ok(calls.navigateTo[0].url.includes('store-sh-006'));

  // 标签优化但不改变筛选语义
  const labels = Object.fromEntries(page.data.levelFilters.map((f) => [f.value, f.label]));
  assert.equal(labels.all, '全部');
  assert.ok(!/[+＋]/.test(labels['some-plus']), '避免“+”难懂标签');
  assert.ok(labels['some-plus'].includes('有方舟谷'));
  assert.ok(!labels['main-many'].includes('/'), '避免斜杠缩写标签');
  assert.ok(labels['main-many'].includes('主营') && labels['main-many'].includes('较多'));
  page.setLevelFilter({ currentTarget: { dataset: { value: 'some-plus' } } });
  assert.ok(page.data.stores.every((s) => ['some', 'many', 'main'].includes(s.arknights_level)));
  page.setLevelFilter({ currentTarget: { dataset: { value: 'main-many' } } });
  assert.ok(page.data.stores.every((s) => ['main', 'many'].includes(s.arknights_level)));
});
