import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { createWxMock, flush, loadPage } from './helpers/miniprogram-harness.mjs';

const require = createRequire(import.meta.url);
const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const MINI = path.join(ROOT, 'miniprogram');
const WXML = fs.readFileSync(path.join(MINI, 'pages/search/search.wxml'), 'utf8');
const national = require('../miniprogram/utils/national.js');
const recordScope = require('../miniprogram/utils/record-scope.js');

function allData() {
  const stores = national.allStores();
  const boxes = national.boxes();
  const observations = [];
  for (const city of national.listCities()) {
    const pkg = national.city(city.id).cityPkg;
    if (Array.isArray(pkg.observations)) observations.push(...pkg.observations);
  }
  return { stores, boxes, observations };
}

const { stores: STORES, boxes: BOXES, observations: OBS } = allData();

function expectedHits(query) {
  return recordScope.searchStores(STORES, BOXES, OBS, query);
}

function cityCounts(hits) {
  const map = {};
  for (const store of hits) map[store.city] = (map[store.city] || 0) + 1;
  return map;
}

const MULTI_KEYWORD = (() => {
  for (const q of ['三丽鸥', '三月兽', '通行认证', '谷子']) {
    const hits = expectedHits(q);
    if (Object.keys(cityCounts(hits)).length >= 2) return q;
  }
  return '';
})();

const SINGLE_KEYWORD = (() => {
  const box = BOXES.find((b) => expectedHits(b.box_no).length > 0);
  if (box) return box.box_no;
  for (const store of STORES) {
    const hits = expectedHits(store.name);
    if (hits.length > 0 && Object.keys(cityCounts(hits)).length === 1) return store.name;
  }
  return '';
})();

function previewMock(extra = {}) {
  const mock = createWxMock(extra);
  mock.wx.getDeviceInfo = () => ({ platform: 'devtools' });
  return mock;
}

async function loadSearch({ city = 'shanghai', storage = {} } = {}) {
  const mock = previewMock({ storage });
  const loaded = loadPage('pages/search/search.js', {
    wxMock: mock,
    appData: { city },
    config: { dataBaseUrl: '' },
  });
  loaded.page.onLoad();
  await flush(3);
  return loaded;
}

function spyWrites(wx) {
  const writes = [];
  const originalSet = wx.setStorageSync;
  const originalRemove = wx.removeStorageSync;
  wx.setStorageSync = function setStorageSync(key, value) {
    writes.push({ op: 'set', key });
    return originalSet.call(wx, key, value);
  };
  wx.removeStorageSync = function removeStorageSync(key) {
    writes.push({ op: 'remove', key });
    return originalRemove.call(wx, key);
  };
  return writes;
}

function selectCity(page, id) {
  const index = (page.data.storeCityOptions || []).findIndex((o) => o.id === id);
  assert.ok(index >= 0, '城市选项应包含 ' + id);
  page.onCityChange({ detail: { value: index } });
}

test('全国搜门店多城结果：原生城市选择器按全量命中城市计数，筛选不改排序且可恢复全部', async () => {
  assert.ok(MULTI_KEYWORD, '公开数据应存在多城命中关键词');
  const { page, calls, storage, app } = await loadSearch({ city: 'shanghai' });
  page.switchScope({ currentTarget: { dataset: { scope: 'national' } } });
  page.onInput({ detail: { value: MULTI_KEYWORD } });

  const hits = expectedHits(MULTI_KEYWORD);
  const counts = cityCounts(hits);
  assert.deepEqual(
    page.data.stores.map((s) => s.id),
    hits.map((s) => s.id),
    '未选城市时全国结果顺序不变'
  );
  assert.equal(page.data.storeCityShow, true, '多城命中应显示城市选择器');
  assert.equal(page.data.storeCityOptions[0].id, '');
  assert.equal(page.data.storeCityOptions[0].label, '全部城市（' + hits.length + '）');
  assert.equal(page.data.storeCityLabel, page.data.storeCityOptions[0].label);
  assert.equal(page.data.storeCityIndex, 0);
  assert.equal(page.data.storeCityId, '');
  assert.equal(page.data.storeCityOptions.length, Object.keys(counts).length + 1);
  const nameMap = {};
  for (const city of national.listCities()) nameMap[city.id] = city.name;
  for (const option of page.data.storeCityOptions.slice(1)) {
    assert.equal(option.count, counts[option.id]);
    assert.equal(option.label, nameMap[option.id] + '（' + counts[option.id] + '）');
  }
  const beforeOrder = hits.map((s) => s.id);

  const picked = page.data.storeCityOptions.find((o) => o.count > 0 && o.id);
  selectCity(page, picked.id);
  assert.equal(page.data.storeCityId, picked.id);
  assert.equal(page.data.storeCityLabel, picked.label);
  assert.equal(page.data.storeCityShow, true, '已选城市时保持显示');
  const expectedIds = beforeOrder.filter((id) => STORES.find((s) => s.id === id).city === picked.id);
  assert.deepEqual(page.data.stores.map((s) => s.id), expectedIds, '筛选后保持原相对顺序');
  assert.ok(page.data.stores.every((s) => s.city === picked.id && s.cityText === nameMap[picked.id]));
  assert.equal(page.data.storesTitle, expectedIds.length + ' 家门店 · 全国 · ' + nameMap[picked.id]);
  assert.equal(calls.request.length, 0, '筛选不发 HTTP 请求');
  assert.equal(calls.cloud.length, 0, '筛选不调用云函数');
  assert.equal(calls.getLocation.length, 0, '筛选不请求定位权限');
  assert.equal(app.globalData.city, 'shanghai', '筛选不改全局城市');
  assert.equal(storage.has('arkmap:currentCity'), false, '筛选不写当前城市存储');

  // 选择全部城市恢复完整结果
  page.onCityChange({ detail: { value: 0 } });
  assert.equal(page.data.storeCityId, '');
  assert.equal(page.data.storeCityIndex, 0);
  assert.equal(page.data.storeCityLabel, '全部城市（' + hits.length + '）');
  assert.deepEqual(page.data.stores.map((s) => s.id), beforeOrder, '恢复全部后顺序与原始一致');
  assert.equal(page.data.storesTitle, hits.length + ' 家门店 · 全国');
});

test('全国搜门店城市筛选：从详情返回保留选择，切关键词/退出全国/重置后清理', async () => {
  const { page, calls, storage, app, wx } = await loadSearch({ city: 'shanghai' });
  page.switchScope({ currentTarget: { dataset: { scope: 'national' } } });
  page.onInput({ detail: { value: MULTI_KEYWORD } });
  const picked = page.data.storeCityOptions.find((o) => o.count > 0 && o.id);
  selectCity(page, picked.id);
  const filteredIds = page.data.stores.map((s) => s.id);
  const first = page.data.stores[0];
  assert.ok(first);

  page.openStore({ currentTarget: { dataset: { id: first.id } } });
  assert.equal(calls.navigateTo[calls.navigateTo.length - 1].url, '/pages/store/store?id=' + first.id);
  const writes = spyWrites(wx);
  const requestBefore = calls.request.length;
  const cloudBefore = calls.cloud.length;
  page.onShow();
  await flush(3);
  assert.equal(page.data.scope, 'national');
  assert.equal(page.data.query, MULTI_KEYWORD);
  assert.equal(page.data.storeCityId, picked.id, '返回后保留城市筛选');
  assert.equal(page.data.storeCityLabel, picked.label);
  assert.deepEqual(page.data.stores.map((s) => s.id), filteredIds, '返回后结果保持一致');
  assert.equal(calls.request.length, requestBefore);
  assert.equal(calls.cloud.length, cloudBefore);
  assert.deepEqual(writes, [], '返回不写存储');
  assert.equal(app.globalData.city, 'shanghai');
  assert.equal(storage.has('arkmap:currentCity'), false);

  // 切关键词清理城市筛选
  page.onInput({ detail: { value: MULTI_KEYWORD + 'x' } });
  assert.equal(page.data.storeCityId, '');
  assert.equal(page.data.storeCityIndex, 0);
  page.onInput({ detail: { value: MULTI_KEYWORD } });
  selectCity(page, picked.id);
  assert.equal(page.data.storeCityId, picked.id);
  page.clearQuery();
  assert.equal(page.data.storeCityId, '', '清空关键词清理城市筛选');
  assert.equal(page.data.storeCityIndex, 0);
  assert.equal(page.data.storeCityLabel, '全部城市（' + page.data.stores.length + '）');

  // 退出全国清理
  page.onInput({ detail: { value: MULTI_KEYWORD } });
  selectCity(page, picked.id);
  page.switchScope({ currentTarget: { dataset: { scope: 'city' } } });
  assert.equal(page.data.storeCityId, '');
  assert.equal(page.data.storeCityShow, false, '本城范围不显示全国城市筛选');
  page.switchScope({ currentTarget: { dataset: { scope: 'national' } } });
  assert.equal(page.data.storeCityId, '');
  assert.equal(page.data.storeCityShow, true);

  // 最近搜索/确认换词清理
  selectCity(page, picked.id);
  page.onConfirm({ detail: { value: MULTI_KEYWORD + ' ' } });
  assert.equal(page.data.storeCityId, '');
  selectCity(page, picked.id);
  page.useRecent({ currentTarget: { dataset: { query: MULTI_KEYWORD } } });
  assert.equal(page.data.storeCityId, '');
});

test('全国搜门店单城、空态与盒号日期：单城不显示选择器，盒号结果日期与门店字段在筛选后保持正确', async () => {
  assert.ok(SINGLE_KEYWORD, '公开数据应存在单城命中关键词');
  const { page } = await loadSearch({ city: 'shanghai' });
  page.switchScope({ currentTarget: { dataset: { scope: 'national' } } });
  page.onInput({ detail: { value: SINGLE_KEYWORD } });
  assert.equal(page.data.storeCityShow, false, '单城命中不显示城市选择器');
  assert.equal(page.data.storeCityOptions.length, 2);

  page.onInput({ detail: { value: '不存在的关键词xyz' } });
  assert.equal(page.data.storeCityShow, false, '空态不显示城市选择器');
  assert.equal(page.data.storeCityOptions.length, 0);
  assert.equal(page.data.storeCityLabel, '全部城市（0）');
  assert.equal(page.data.storeCityId, '');

  // 盒号关键词带日期：筛选城市后日期字段与未筛选一致
  const boxQuery = (() => {
    for (const box of BOXES) {
      const hits = expectedHits(box.box_no);
      if (hits.length > 0) return box.box_no;
    }
    return '';
  })();
  if (boxQuery) {
    page.onInput({ detail: { value: boxQuery } });
    const allIds = page.data.stores.map((s) => s.id);
    const dated = page.data.stores.filter((s) => s.boxDateText);
    assert.ok(dated.length > 0, '盒号命中应有分店日期');
    const cityId = dated[0].city;
    if (page.data.storeCityShow) {
      selectCity(page, cityId);
      assert.deepEqual(
        page.data.stores.map((s) => s.id),
        allIds.filter((id) => STORES.find((s) => s.id === id).city === cityId)
      );
      const expected = dated.find((s) => s.city === cityId);
      const actual = page.data.stores.find((s) => s.id === expected.id);
      assert.equal(actual.boxDateText, expected.boxDateText, '筛选后盒号日期保持一致');
    }
  }

  // 界面契约：原生 picker，不引入横向滚动标签
  assert.match(WXML, /<picker[\s\S]*?range="\{\{storeCityOptions\}\}"[\s\S]*?bindchange="onCityChange"/);
  assert.match(WXML, /storeCityShow/);
  assert.doesNotMatch(WXML, /scroll-x[\s\S]{0,200}storeCity/);
});
