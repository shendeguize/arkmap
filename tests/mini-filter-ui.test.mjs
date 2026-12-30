import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  createWxMock,
  flush,
  loadPage,
} from './helpers/miniprogram-harness.mjs';
import { expectedCityCount } from './helpers/mini-city-expectations.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const MINI = path.join(ROOT, 'miniprogram');
const BASE = 'https://cdn.example.test/arkmap';
const EXPECTED_STORES = expectedCityCount('shanghai');
const BEIJING_COUNT = expectedCityCount('beijing');
const WXML = fs.readFileSync(path.join(MINI, 'pages/nearby/nearby.wxml'), 'utf8');
const WXSS = fs.readFileSync(path.join(MINI, 'pages/nearby/nearby.wxss'), 'utf8');
const JS = fs.readFileSync(path.join(MINI, 'pages/nearby/nearby.js'), 'utf8');

function previewMock() {
  const mock = createWxMock({});
  mock.wx.getDeviceInfo = () => ({ platform: 'devtools' });
  return mock;
}

async function loadNearby() {
  const mock = previewMock();
  const loaded = loadPage('pages/nearby/nearby.js', {
    wxMock: mock,
    config: { dataBaseUrl: BASE, cloudEnv: 'prod-env' },
  });
  loaded.page.onLoad();
  await flush(3);
  return loaded;
}

test('附近筛选收起：默认收起商场与区域多行筛选，保留地图、常用筛选与门店计数', async () => {
  const { page } = await loadNearby();
  assert.equal(page.data.loading, false);
  assert.equal(page.data.filterPanelOpen, false, '默认应收起商场与区域筛选');
  assert.equal(page.data.moreFilterCount, 0);
  assert.equal(page.data.filterSummaryText, '');
  assert.equal(page.data.filterToggleLabel, '展开筛选');
  assert.equal(page.data.hasAnyFilter, false);
  assert.equal(page.data.visibleCount, EXPECTED_STORES);
  assert.equal(page.data.totalCount, EXPECTED_STORES);
  assert.ok(page.data.markers.length > 0);
  assert.ok(page.data.stores.length > 0);

  assert.match(WXML, /filterPanelOpen/);
  assert.match(WXML, /wx:if="\{\{filterPanelOpen\}\}"/);
  assert.match(WXML, /bindtap="toggleFilterPanel"/);
  assert.match(WXML, /bindtap="clearMoreFilters"/);
  assert.match(WXML, /bindtap="clearFilters"/);
  assert.match(WXML, /filterSummaryText/);
  assert.match(WXML, /visibleCount/);
  assert.match(WXML, /家门店/);

  // 列表计数位于地图之前，地图与列表仍保留
  const countIdx = WXML.indexOf('list-head');
  const mapIdx = WXML.indexOf('<map');
  assert.ok(countIdx > 0 && mapIdx > 0 && countIdx < mapIdx, '门店数应在首屏地图之前');
  assert.match(WXML, /bindmarkertap="onMarkerTap"/);
  assert.match(WXML, /bindtap="toggleGuideMode"/);
  assert.match(WXML, /bindtap="toggleObsOnly"/);
});

test('附近筛选展开：可展开/收起商场与区域，选中摘要、重置与清空只影响对应范围', async () => {
  const { page } = await loadNearby();
  page.toggleFilterPanel();
  assert.equal(page.data.filterPanelOpen, true);
  assert.equal(page.data.filterToggleLabel, '收起筛选');
  page.toggleFilterPanel();
  assert.equal(page.data.filterPanelOpen, false);

  const mall = page.data.mallFilters[1].value;
  const district = page.data.districtFilters.find((d) => d.value === '黄浦区').value;
  page.setMallFilter({ currentTarget: { dataset: { value: mall } } });
  page.setDistrictFilter({ currentTarget: { dataset: { value: district } } });
  page.setLevelFilter({ currentTarget: { dataset: { value: 'some-plus' } } });
  assert.equal(page.data.moreFilterCount, 2);
  assert.equal(page.data.filterSummaryText, mall + ' · ' + district);
  assert.equal(page.data.filterToggleLabel, '筛选 · 2');
  assert.equal(page.data.moreFilterStatus, '已选 2 项');
  assert.equal(page.data.hasAnyFilter, true);
  assert.equal(page.data.filterPanelOpen, false, '选中商场/区域后保持收起，仅显示摘要');
  assert.ok(page.data.stores.every((s) => s.mall === mall && s.district === district));
  assert.equal(page.data.visibleCount, page.data.stores.length);
  assert.ok(page.data.visibleCount < page.data.totalCount);

  page.clearMoreFilters();
  assert.equal(page.data.mallFilter, 'all');
  assert.equal(page.data.districtFilter, 'all');
  assert.equal(page.data.levelFilter, 'some-plus', '清空商场与区域不应清除等级筛选');
  assert.equal(page.data.moreFilterCount, 0);
  assert.equal(page.data.filterSummaryText, '');
  assert.ok(page.data.stores.length > 0);
  assert.ok(page.data.stores.length < EXPECTED_STORES);
  assert.ok(page.data.stores.every((s) => ['some', 'many', 'main'].includes(s.arknights_level)));
  assert.equal(page.data.visibleCount, page.data.stores.length);

  page.setMallFilter({ currentTarget: { dataset: { value: mall } } });
  page.toggleVerifyFilter();
  page.clearFilters();
  assert.equal(page.data.mallFilter, 'all');
  assert.equal(page.data.levelFilter, 'all');
  assert.equal(page.data.verifyFilter, 'all');
  assert.equal(page.data.hasAnyFilter, false);
  assert.equal(page.data.visibleCount, EXPECTED_STORES);
});

test('附近筛选摘要：切换城市重置展开状态与摘要，320 宽样式规则可辨', async () => {
  const { page, app } = await loadNearby();
  page.toggleFilterPanel();
  page.setMallFilter({ currentTarget: { dataset: { value: page.data.mallFilters[1].value } } });
  assert.equal(page.data.moreFilterCount, 1);
  app.globalData.city = 'beijing';
  page.onShow();
  await flush(3);
  assert.equal(page.data.city, 'beijing');
  assert.equal(page.data.filterPanelOpen, false);
  assert.equal(page.data.moreFilterCount, 0);
  assert.equal(page.data.filterSummaryText, '');
  assert.equal(page.data.visibleCount, page.data.stores.length);
  assert.equal(page.data.totalCount, BEIJING_COUNT);

  assert.match(WXSS, /@media \(max-width: 340px\)/);
  assert.match(WXSS, /filter-btn/);
  assert.match(WXSS, /min-width: 0/);
  assert.match(WXSS, /text-overflow: ellipsis/);
  assert.match(WXSS, /PingFang SC/);
  assert.match(WXSS, /Noto Sans CJK SC/);
  assert.doesNotMatch(WXML, /\{\{[^}]*\?\./);
  assert.doesNotMatch(JS, /\?\./);
  assert.doesNotMatch(JS, /\?\?/);
  assert.doesNotMatch(WXML, /web-view|webview/i);
});
