import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { createWxMock, flush, loadPage } from './helpers/miniprogram-harness.mjs';
import {
  ensureEmptyCity,
  expectedBoxes,
  expectedBoxHits,
  expectedCityCount,
  expectedStoreHits,
  cityNameOf,
  loadSource,
} from './helpers/mini-city-expectations.mjs';

const require = createRequire(import.meta.url);
const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const MINI = path.join(ROOT, 'miniprogram');
const WXML = fs.readFileSync(path.join(MINI, 'pages/search/search.wxml'), 'utf8');
const national = require('../miniprogram/utils/national.js');
const SHENZHEN_COUNT = expectedCityCount('shenzhen');
const BEIJING_COUNT = expectedCityCount('beijing');
const SOURCE = loadSource();
const BOXES = expectedBoxes();
const BOX_WITH_RECORDS =
  BOXES.find((box) => box.box_no === '54.0' && expectedBoxHits(box.box_no).length > 0) ||
  BOXES.find((box) => expectedBoxHits(box.box_no).length > 0);
const BOX_WITHOUT_RECORDS =
  BOXES.find((box) => box.box_no === '52.0' && expectedBoxHits(box.box_no).length === 0) ||
  BOXES.find((box) => expectedBoxHits(box.box_no).length === 0);
const UNKNOWN_BOX_NO = (() => {
  const nums = BOXES.map((box) => Number(String(box.box_no).replace(/\.0$/, ''))).filter((n) => Number.isFinite(n));
  return String(Math.max(0, ...nums) + 1) + '.0';
})();
const BOX_WITH_RECORDS_HITS = BOX_WITH_RECORDS ? expectedBoxHits(BOX_WITH_RECORDS.box_no) : [];
const BOX_SERIES_KEYWORD = (() => {
  if (!BOX_WITH_RECORDS) return '';
  const match = /（(.+?)系列）/.exec(BOX_WITH_RECORDS.name || '');
  return match ? match[1] : (BOX_WITH_RECORDS.series || '');
})();
const KEYWORD = (() => {
  const preferred = '三月兽';
  if (expectedStoreHits(null, preferred).length > 0) return preferred;
  const sample = national.allStores()[0];
  return sample ? sample.name : preferred;
})();
const SHANGHAI_STORE = national.city('shanghai').cityPkg.stores[0];
const NATIONAL_HITS = expectedStoreHits(null, KEYWORD);
function nationalHitsFor(empty) {
  return empty && empty.isFixture ? expectedStoreHits(null, KEYWORD, { excludeCity: empty.id }) : NATIONAL_HITS;
}

function previewWxMock(extra = {}) {
  const mock = createWxMock(extra);
  mock.wx.getDeviceInfo = () => ({ platform: 'devtools' });
  return mock;
}

async function loadSearch({ city = 'shanghai', storage = {}, preview = true } = {}) {
  const mock = preview ? previewWxMock({ storage }) : createWxMock({ storage });
  const loaded = loadPage('pages/search/search.js', {
    wxMock: mock,
    appData: { city },
    config: { dataBaseUrl: '' },
  });
  loaded.page.onLoad();
  await flush(3);
  return loaded;
}

function setInput(page, value) {
  page.onInput({ detail: { value } });
}

function storeIds(page) {
  return page.data.stores.map((s) => s.id);
}

test('搜索页范围与本地预览：DevTools/develop 离线读全国快照，不发起云函数或 HTTP 请求', async () => {
  const { page, calls, storage } = await loadSearch({ city: 'beijing', preview: true });
  assert.equal(page.data.loading, false);
  assert.equal(page.data.error, '');
  assert.equal(page.data.city, 'beijing');
  assert.equal(page.data.cityName, '北京');
  assert.equal(page.data.allStores.length, BEIJING_COUNT);
  assert.equal(page.data.stores.length, BEIJING_COUNT);
  assert.equal(calls.request.length, 0, '预览模式不得发起 HTTP 请求');
  assert.equal(calls.cloud.length, 0, '预览模式不得调用云函数');
  assert.equal(storage.has('arkmap:currentCity'), false);

  page.switchScope({ currentTarget: { dataset: { scope: 'national' } } });
  assert.equal(page.data.scope, 'national');
  assert.equal(page.data.stores.length, national.allStores().length);
  assert.equal(page.data.storesTitle, national.allStores().length + ' 家门店 · 全国');
  assert.equal(calls.request.length, 0);
  assert.equal(calls.cloud.length, 0);

  // develop 环境同样离线
  const developMock = createWxMock({});
  developMock.wx.getAccountInfoSync = () => ({ miniProgram: { envVersion: 'develop' } });
  const loaded = loadPage('pages/search/search.js', {
    wxMock: developMock,
    appData: { city: 'shenzhen' },
    config: { dataBaseUrl: '' },
  });
  loaded.page.onLoad();
  await flush(3);
  assert.equal(loaded.page.data.error, '');
  assert.equal(loaded.page.data.stores.length, SHENZHEN_COUNT);
  assert.equal(loaded.calls.request.length, 0);
  assert.equal(loaded.calls.cloud.length, 0);
});

test('搜索页全国范围：结果标注城市，点开按原 id 进入详情且不改全局城市与城市存储', async (t) => {
  const empty = ensureEmptyCity(t);
  const { page, calls, storage, app } = await loadSearch({ city: empty.id, preview: true });
  assert.equal(page.data.stores.length, 0);
  setInput(page, KEYWORD);
  assert.equal(page.data.stores.length, 0, '本城空城查询不跨城误命中');
  assert.notEqual(page.data.storeEmpty.kind, 'box-unknown');
  page.switchScope({ currentTarget: { dataset: { scope: 'national' } } });
  setInput(page, KEYWORD);
  const hits = page.data.stores;
  const expectedNational = nationalHitsFor(empty);
  assert.ok(expectedNational.length > 0, '关键词应至少命中一家公开门店');
  assert.deepEqual(hits.map((s) => s.id).sort(), expectedNational, '全国命中应与源数据一致');
  assert.ok(hits.some((s) => s.city !== empty.id), '全国结果不应只来自空城');
  assert.ok(hits.every((s) => s.cityText && s.cityText === cityNameOf(s.city)), '全国结果城市标签应与源数据一致');
  assert.equal(page.data.storesTitle, hits.length + ' 家门店 · 全国');

  const bj = hits.find((s) => s.city === 'beijing') || hits[0];
  page.openStore({ currentTarget: { dataset: { id: bj.id } } });
  assert.equal(calls.navigateTo[0].url, '/pages/store/store?id=' + bj.id);
  assert.equal(app.globalData.city, empty.id, '进入详情不改全局城市');
  assert.equal(storage.has('arkmap:currentCity'), false, '进入详情不写城市存储');
});

test('搜索页盒号意图与空查询：空查询可浏览完整目录，无分店盒号/未收录/组合条件/年份/迁址按规格命中', async () => {
  assert.ok(BOX_WITH_RECORDS, '公开目录应存在有分店记录的盒号');
  assert.ok(BOX_WITHOUT_RECORDS, '公开目录应存在无分店记录的盒号');
  const { page } = await loadSearch({ city: 'shanghai', preview: true });
  page.switchMode({ currentTarget: { dataset: { mode: 'box' } } });
  assert.equal(page.data.boxes.length, national.boxes().length, '空查询浏览完整盒号目录');
  assert.equal(page.data.boxesTitle, national.boxes().length + ' 个盒号');
  assert.match(page.data.boxScopeNotice, /本城全部门店/);
  assert.match(page.data.boxScopeNotice, /记录不代表实时库存/);

  page.switchScope({ currentTarget: { dataset: { scope: 'national' } } });
  assert.equal(page.data.boxes.length, national.boxes().length);
  assert.match(page.data.boxScopeNotice, /全国门店/);

  setInput(page, BOX_WITHOUT_RECORDS.box_no);
  assert.deepEqual(page.data.boxes.map((b) => b.id), [BOX_WITHOUT_RECORDS.id]);
  page.selectBox({ currentTarget: { dataset: { id: BOX_WITHOUT_RECORDS.id } } });
  assert.deepEqual(page.data.boxStores, [], '无分店记录盒号不伪造门店');
  assert.match(page.data.selectedBoxEmptyNote, /记录不代表实时库存/);

  const comboQuery = BOX_SERIES_KEYWORD ? BOX_WITH_RECORDS.box_no + ' ' + BOX_SERIES_KEYWORD : BOX_WITH_RECORDS.box_no;
  setInput(page, comboQuery);
  assert.deepEqual(page.data.boxes.map((b) => b.id), [BOX_WITH_RECORDS.id]);
  page.selectBox({ currentTarget: { dataset: { id: BOX_WITH_RECORDS.id } } });
  assert.deepEqual(page.data.boxStores.map((s) => s.id).sort(), BOX_WITH_RECORDS_HITS);

  setInput(page, UNKNOWN_BOX_NO);
  assert.deepEqual(page.data.boxes, [], '未收录盒号应为空');
  assert.equal(page.data.boxEmpty.kind, 'box-unknown');
  assert.match(page.data.boxEmpty.title, /盒号目录暂无此号/);

  // 门店模式：已收录盒号暂无分店记录、组合条件、未收录、2026年不当作盒号、迁址店按现址命中
  page.switchMode({ currentTarget: { dataset: { mode: 'store' } } });
  page.switchScope({ currentTarget: { dataset: { scope: 'city' } } });
  setInput(page, BOX_WITHOUT_RECORDS.box_no);
  assert.deepEqual(page.data.stores, []);
  assert.equal(page.data.storeEmpty.kind, 'box-no-record');
  assert.match(page.data.storeEmpty.title, /已收录该盒号，暂无分店记录/);

  setInput(page, comboQuery);
  assert.deepEqual(storeIds(page).sort(), BOX_WITH_RECORDS_HITS);

  setInput(page, BOX_WITHOUT_RECORDS.box_no + ' 不存在系列');
  assert.deepEqual(page.data.stores, []);
  assert.equal(page.data.storeEmpty.kind, 'box-combo-empty');
  assert.match(page.data.storeEmpty.title, /未找到同时满足这些条件的已收录盒号/);

  setInput(page, UNKNOWN_BOX_NO);
  assert.equal(page.data.storeEmpty.kind, 'box-unknown');
  assert.match(page.data.storeEmpty.title, /盒号目录暂无此号/);

  setInput(page, '2026年');
  assert.notEqual(page.data.storeEmpty.kind, 'box-unknown', '2026年不能误判为盒号');
  assert.notEqual(page.data.storeEmpty.kind, 'box-combo-empty');

  setInput(page, '大学路');
  assert.deepEqual(storeIds(page), expectedStoreHits('shanghai', '大学路'));
});

test('搜索页路由带入盒号、清除、最近输入与投稿入口', async () => {
  const withBoxNo = BOX_WITH_RECORDS.box_no;
  const withoutBoxNo = BOX_WITHOUT_RECORDS.box_no;
  const mock = previewWxMock({
    storage: { 'arkmap:searchQuery': withBoxNo, 'arkmap:recentSearches': ['百联ZX', withoutBoxNo] },
  });
  const { page, storage, calls } = loadPage('pages/search/search.js', {
    wxMock: mock,
    appData: { city: 'shanghai' },
    config: { dataBaseUrl: '' },
  });
  page.onLoad();
  await flush(3);
  page.onShow();
  assert.equal(page.data.query, withBoxNo);
  assert.deepEqual(page.data.boxes.map((b) => b.id), [BOX_WITH_RECORDS.id]);
  assert.deepEqual(page.data.recentSearches, ['百联ZX', withoutBoxNo]);

  // 路由 onLoad options 带入盒号
  const second = loadPage('pages/search/search.js', {
    wxMock: previewWxMock({}),
    appData: { city: 'shanghai' },
    config: { dataBaseUrl: '' },
  });
  second.page.onLoad({ box: withoutBoxNo });
  await flush(3);
  assert.equal(second.page.data.mode, 'box');
  assert.equal(second.page.data.query, withoutBoxNo);
  assert.deepEqual(second.page.data.boxes.map((b) => b.id), [BOX_WITHOUT_RECORDS.id]);

  page.clearQuery();
  assert.equal(page.data.query, '');
  assert.equal(page.data.boxes.length, national.boxes().length);
  page.useRecent({ currentTarget: { dataset: { query: '百联ZX' } } });
  assert.equal(page.data.query, '百联ZX');
  page.onConfirm({ detail: { value: '百联ZX' } });
  assert.equal(storage.get('arkmap:recentSearches')[0], '百联ZX');

  // 带当前门店去目击投稿
  const shStore = SHANGHAI_STORE;
  assert.ok(shStore, '上海应有公开门店');
  page.openStore({ currentTarget: { dataset: { id: shStore.id } } });
  page.submitObservation({
    currentTarget: { dataset: { id: shStore.id, name: shStore.name } },
  });
  const navCalls = second.calls;
  const obsUrl = navCalls.navigateTo[navCalls.navigateTo.length - 1].url;
  assert.match(obsUrl, new RegExp('^/pages/submit/submit\\?type=observation&storeId=' + shStore.id));
  assert.match(obsUrl, /storeName=/);
  assert.equal(storage.has('arkmap:searchQuery'), false, '无路由残留搜索词');

  // 搜索页跳转收藏/路线页，沿用原城市参数约定
  page.openTrips({ currentTarget: { dataset: { tab: 'favorites' } } });
  assert.equal(
    navCalls.navigateTo[navCalls.navigateTo.length - 1].url,
    '/pages/trips/trips?city=shanghai&tab=favorites'
  );
  page.openTrips({ currentTarget: { dataset: {} } });
  assert.equal(
    navCalls.navigateTo[navCalls.navigateTo.length - 1].url,
    '/pages/trips/trips?city=shanghai&tab=route'
  );
});

test('搜索页盒号展开：品牌公告与旧址不增加分店目击，空城全国盒号可查且投稿入口可用', async (t) => {
  const empty = ensureEmptyCity(t);
  const { page, calls } = await loadSearch({ city: 'shanghai', preview: true });
  page.switchMode({ currentTarget: { dataset: { mode: 'box' } } });
  setInput(page, BOX_WITH_RECORDS.box_no);
  page.selectBox({ currentTarget: { dataset: { id: BOX_WITH_RECORDS.id } } });
  assert.ok(page.data.boxStores.length > 0);
  for (const store of page.data.boxStores) {
    if (store.branchMetaText) {
      assert.match(store.branchMetaText, /不计入分店目击/);
    }
  }
  assert.ok(page.data.boxStores.every((s) => !/品牌公告/.test(s.branchMetaText || '') || /不计入分店目击/.test(s.branchMetaText)));

  const firstBoxStore = page.data.boxStores[0];
  page.submitObservation({
    currentTarget: { dataset: { id: firstBoxStore.id, name: firstBoxStore.name } },
  });
  assert.match(
    calls.navigateTo[calls.navigateTo.length - 1].url,
    new RegExp('type=observation&storeId=' + firstBoxStore.id)
  );

  // 空城全国查盒号
  const emptyLoaded = await loadSearch({ city: empty.id, preview: true });
  emptyLoaded.page.switchScope({ currentTarget: { dataset: { scope: 'national' } } });
  emptyLoaded.page.switchMode({ currentTarget: { dataset: { mode: 'box' } } });
  setInput(emptyLoaded.page, BOX_WITH_RECORDS.box_no);
  assert.deepEqual(emptyLoaded.page.data.boxes.map((b) => b.id), [BOX_WITH_RECORDS.id]);
  emptyLoaded.page.selectBox({ currentTarget: { dataset: { id: BOX_WITH_RECORDS.id } } });
  assert.deepEqual(emptyLoaded.page.data.boxStores.map((s) => s.id).sort(), BOX_WITH_RECORDS_HITS);
});

test('搜索页界面契约：单输入、单列卡片、范围/盒号入口、无 emoji/新依赖/可选链', () => {
  const js = fs.readFileSync(path.join(MINI, 'pages/search/search.js'), 'utf8');
  const wxml = WXML;
  const wxss = fs.readFileSync(path.join(MINI, 'pages/search/search.wxss'), 'utf8');
  assert.equal((wxml.match(/<input\b/g) || []).length, 1, '只保留一个搜索输入框');
  assert.match(wxml, /data-scope="city"[\s\S]{0,40}bindtap="switchScope"/);
  assert.match(wxml, /data-scope="national"[\s\S]{0,40}bindtap="switchScope"/);
  assert.match(wxml, /搜门店/);
  assert.match(wxml, /搜盒号/);
  assert.match(wxml, /bindtap="clearQuery"/);
  assert.match(wxml, /catchtap="submitObservation"/);
  assert.match(js, /记录不代表实时库存/);
  assert.match(wxml, /data-tab="route" bindtap="openTrips"/);
  assert.doesNotMatch(js, /\?\.|\.\?\./, '不得使用可选链');
  assert.doesNotMatch(js, /\?\?/, '不得使用空值合并');
  assert.doesNotMatch(wxml, /[\u{1F300}-\u{1FAFF}]/u, '不得使用 emoji 图标');
  assert.match(wxss, /#F8F7F2/);
  assert.match(wxss, /#142C34/);
  assert.match(wxss, /#096D66/);
  assert.match(wxss, /#984309/);
  assert.match(wxss, /PingFang SC/);
  assert.match(wxss, /Noto Sans CJK SC/);
  assert.match(wxss, /overflow-wrap:\s*anywhere/);
  assert.match(wxml, /safe-bottom/);
});
