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
} from './helpers/miniprogram-harness.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const MINI = path.join(ROOT, 'miniprogram');

const national = loadMiniModule('utils/national.js');
const mallGroup = loadMiniModule('utils/mall-group.js');
const guideLink = loadMiniModule('utils/guide-link.js');

const LEGACY_MALL_GUIDE_KEY = 'arkmap:mallGuideEntry';
const MALL_GUIDE_FIELD = guideLink.MALL_GUIDE_TRANSFER_FIELD;
const BASE = 'https://cdn.invalid.example/arkmap';

function pendingEntryOf(app) {
  return app && app.globalData ? app.globalData[MALL_GUIDE_FIELD] : undefined;
}

function storageKeysOf(storage) {
  return [...storage.keys()].sort();
}

function watchStorageKey(wxApi, key) {
  const seen = [];
  for (const method of ['getStorageSync', 'setStorageSync', 'removeStorageSync']) {
    if (typeof wxApi[method] !== 'function') continue;
    const original = wxApi[method];
    wxApi[method] = function (k, v) {
      if (k === key) seen.push(method);
      return original.call(this, k, v);
    };
  }
  return seen;
}

function previewMock(storage = {}) {
  const mock = createWxMock({ storage });
  mock.wx.getDeviceInfo = () => ({ platform: 'devtools' });
  mock.legacyKeyAccess = watchStorageKey(mock.wx, LEGACY_MALL_GUIDE_KEY);
  return mock;
}

function read(rel) {
  return fs.readFileSync(path.join(MINI, rel), 'utf8');
}

function event(dataset, value) {
  const out = { currentTarget: { dataset: dataset || {} } };
  if (value !== undefined) out.detail = { value };
  return out;
}

async function settle(times = 4) {
  await flush(times);
  await new Promise((resolve) => setImmediate(resolve));
  await flush(times);
}

function loadPageOnShared(mock, app, pagePath, options = {}) {
  globalThis.wx = mock.wx;
  globalThis.getApp = () => app;
  clearMiniCache();
  const config = loadMiniModule('config.js');
  Object.assign(config, {
    dataBaseUrl: BASE,
    cloudEnv: 'dev-env',
    ...(options.config || {}),
  });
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
      if (!key.includes('.')) {
        this.data[key] = value;
        continue;
      }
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
  return { page, app, mock, storage: mock.storage, calls: mock.calls, config, def: captured };
}

// 动态从公开快照推导样本与期望；不硬编码门店 ID、计数或版本。
function canonicalMallOf(store) {
  return mallGroup.canonicalMallName(store.mall, store.city);
}

function findMallSample(predicate, options = {}) {
  const cityFilter = options.city || '';
  for (const meta of national.listCities()) {
    if (!meta || meta.count === 0) continue;
    if (cityFilter && meta.id !== cityFilter) continue;
    const stores = national.city(meta.id).cityPkg.stores;
    const byMall = new Map();
    for (const store of stores) {
      const canonical = canonicalMallOf(store);
      if (!canonical) continue;
      if (!byMall.has(canonical)) byMall.set(canonical, []);
      byMall.get(canonical).push(store);
    }
    for (const [mall, list] of byMall) {
      if (predicate(mall, list, meta.id)) {
        return { city: meta.id, cityName: meta.name, mall, stores: list, allStores: stores };
      }
    }
  }
  return null;
}

function visibleCompanionsOf(store, stores) {
  return stores.filter(
    (candidate) =>
      candidate.id !== store.id &&
      candidate.status !== 'closed' &&
      canonicalMallOf(candidate) === canonicalMallOf(store)
  );
}

async function openStoreFresh(id, options = {}) {
  const mock = previewMock(options.storage || {});
  const app = options.app || { globalData: { city: options.appCity || 'shanghai' } };
  globalThis.wx = mock.wx;
  globalThis.getApp = () => app;
  const loaded = loadPageOnShared(mock, app, 'pages/store/store.js', options);
  globalThis.getApp = () => app;
  globalThis.wx = mock.wx;
  if (typeof loaded.def.onLoad === 'function') loaded.def.onLoad.call(loaded.page, { id: id });
  await settle(4);
  return { ...loaded, mock };
}

// 独立读数器：直接按快照原始字段（city + 精确 mall 字符串）分区，不调用 mall-group/guide-link，
// 用于第三方核对得数；与生产代码的“城市 + 规范商场名”口径逐店比对，任何差异都要显式暴露。
function rawMallPartition() {
  const groups = new Map();
  for (const meta of national.listCities()) {
    if (!meta || meta.count === 0) continue;
    const stores = national.city(meta.id).cityPkg.stores;
    for (const store of stores) {
      const key = meta.id + '|' + String(store.mall || '').trim();
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(store);
    }
  }
  return groups;
}

function canonicalPartition() {
  const groups = new Map();
  const owner = new Map();
  for (const meta of national.listCities()) {
    if (!meta || meta.count === 0) continue;
    const stores = national.city(meta.id).cityPkg.stores;
    for (const store of stores) {
      const key = meta.id + '|' + canonicalMallOf(store);
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(store);
      owner.set(store.id, key);
    }
  }
  return { groups, owner };
}

test('验收计数：北京荟聚 3 店另 2 家、杭州工联 5 店另 4 家、in77 C2 单店隐藏、静安北/南分座（动态快照推导）', async () => {
  // 北京荟聚：原始商场名存在“北京荟聚中心/北京荟聚购物中心”别名，计数需按规范名合并
  const beijingHuiJu = findMallSample(
    (mall, list) => /荟聚/.test(mall) && list.length >= 2,
    { city: 'beijing' }
  );
  assert.ok(beijingHuiJu, '快照应含北京荟聚多店样本');
  for (const store of beijingHuiJu.stores) {
    const expected = visibleCompanionsOf(store, beijingHuiJu.allStores);
    const { page, calls, storage, app } = await openStoreFresh(store.id, {
      appCity: 'shanghai',
      storage: { 'arkmap:currentCity': 'shanghai' },
    });
    assert.equal(page.data.error, '', store.id);
    assert.ok(page.data.sameMall, store.id + ' 应显示逛同商场入口');
    assert.equal(page.data.sameMall.city, 'beijing');
    assert.equal(page.data.sameMall.cityName, '北京');
    assert.equal(page.data.sameMall.mall, beijingHuiJu.mall);
    assert.equal(page.data.sameMall.others, expected.length);
    assert.equal(page.data.sameMall.total, expected.length + 1);
    assert.ok(
      page.data.sameMall.otherStores.every((item) => item.id !== store.id),
      '不得把自身算作同伴'
    );
    assert.deepEqual(
      page.data.sameMall.otherStores.map((item) => item.id).sort(),
      expected.map((item) => item.id).sort()
    );
    assert.equal(page.data.sameMall.path, guideLink.buildGuidePath('beijing', beijingHuiJu.mall));
    assert.equal(calls.request.length, 0);
    assert.equal(calls.cloud.length, 0);
    assert.equal(calls.switchTab.length, 0, '打开详情不自动跳转');
    assert.equal(storage.get('arkmap:currentCity'), 'shanghai', '打开跨城详情不写当前城市');
    assert.equal(app.globalData.city, 'shanghai', '打开跨城详情不改全局城市');
  }
  // 原始名不同的门店仍归为同一规范商场
  const rawMalls = new Set(beijingHuiJu.stores.map((s) => s.mall));
  assert.ok(rawMalls.size >= 2, '北京荟聚样本应覆盖至少两种原始写法');

  // 杭州工联：多店显示另 N 家（当前快照为 5 店另 4 家，仍按快照动态断言）
  const hangzhouGonglian = findMallSample(
    (mall, list) => /工联/.test(mall) && list.length >= 2,
    { city: 'hangzhou' }
  );
  assert.ok(hangzhouGonglian, '快照应含杭州工联多店样本');
  const gonglianStore = hangzhouGonglian.stores[0];
  {
    const expected = visibleCompanionsOf(gonglianStore, hangzhouGonglian.allStores);
    const { page } = await openStoreFresh(gonglianStore.id, {
      appCity: 'shanghai',
      storage: { 'arkmap:currentCity': 'shanghai' },
    });
    assert.ok(page.data.sameMall);
    assert.equal(page.data.sameMall.city, 'hangzhou');
    assert.equal(page.data.sameMall.cityName, '杭州');
    assert.equal(page.data.sameMall.mall, hangzhouGonglian.mall);
    assert.equal(page.data.sameMall.others, expected.length);
    assert.equal(page.data.sameMall.total, hangzhouGonglian.stores.length);
    assert.equal(page.data.crossCity, true);
  }

  // in77 C2 单店：不显示入口，也不允许绕过跳转
  const in77C2 = findMallSample(
    (mall, list) => /in77/.test(mall) && /C2/.test(mall) && list.length === 1,
    { city: 'hangzhou' }
  );
  assert.ok(in77C2, '快照应含 in77 C2 单店样本');
  {
    const { page, calls } = await openStoreFresh(in77C2.stores[0].id, {
      appCity: 'hangzhou',
      storage: { 'arkmap:currentCity': 'hangzhou' },
    });
    assert.equal(page.data.error, '');
    assert.equal(page.data.cityId, 'hangzhou');
    assert.equal(page.data.sameMall, null, '单店商场必须隐藏');
    page.openMallGuide();
    assert.equal(calls.switchTab.length, 0, '隐藏状态下点击不得跳转');
  }

  // in77 B/C1/C2 同属 in77 但规范名不同：不得互相合并
  const in77Samples = [];
  for (const meta of national.listCities()) {
    if (!meta || meta.count === 0) continue;
    const stores = national.city(meta.id).cityPkg.stores;
    const byMall = new Map();
    for (const store of stores) {
      const key = canonicalMallOf(store);
      if (!/in77/.test(key)) continue;
      if (!byMall.has(key)) byMall.set(key, []);
      byMall.get(key).push(store);
    }
    for (const [mall, list] of byMall) in77Samples.push({ city: meta.id, mall, list });
  }
  assert.ok(in77Samples.length >= 2, 'in77 应包含多个分区');
  for (const sample of in77Samples) {
    const expected = visibleCompanionsOf(sample.list[0], national.city(sample.city).cityPkg.stores);
    const { page } = await openStoreFresh(sample.list[0].id, {
      appCity: 'shanghai',
      storage: { 'arkmap:currentCity': 'shanghai' },
    });
    if (expected.length === 0) {
      assert.equal(page.data.sameMall, null, sample.mall + ' 单店不合并其他分区');
    } else {
      assert.equal(page.data.sameMall.others, expected.length, sample.mall);
      assert.ok(page.data.sameMall.otherStores.every((item) => item.mall !== ''));
    }
  }

  // 静安大悦城北座/南座：同坐标，但必须是两个独立导览
  const north = findMallSample((mall) => /静安大悦城（北座）/.test(mall), { city: 'shanghai' });
  const south = findMallSample((mall) => /静安大悦城（南座）/.test(mall), { city: 'shanghai' });
  assert.ok(north && south, '快照应含静安北/南座');
  assert.notEqual(north.mall, south.mall);
  {
    const nStore = north.stores[0];
    const sStore = south.stores[0];
    assert.equal(nStore.latitude, sStore.latitude, '静安北/南样本应同坐标，验证不能按坐标合并');
    assert.equal(nStore.longitude, sStore.longitude);
    const northExpected = visibleCompanionsOf(nStore, north.allStores);
    const southExpected = visibleCompanionsOf(sStore, south.allStores);
    const northLoaded = await openStoreFresh(nStore.id, {
      appCity: 'shanghai',
      storage: { 'arkmap:currentCity': 'shanghai' },
    });
    const southLoaded = await openStoreFresh(sStore.id, {
      appCity: 'shanghai',
      storage: { 'arkmap:currentCity': 'shanghai' },
    });
    assert.equal(northLoaded.page.data.sameMall.mall, north.mall);
    assert.equal(northLoaded.page.data.sameMall.others, northExpected.length);
    assert.equal(southLoaded.page.data.sameMall.mall, south.mall);
    assert.equal(southLoaded.page.data.sameMall.others, southExpected.length);
    assert.notEqual(northLoaded.page.data.sameMall.path, southLoaded.page.data.sameMall.path);
    const northIds = new Set(northExpected.map((s) => s.id));
    const southIds = new Set(southExpected.map((s) => s.id));
    assert.ok(
      northLoaded.page.data.sameMall.otherStores.every((item) => northIds.has(item.id)),
      '北座入口不得混入南座门店'
    );
    assert.ok(
      southLoaded.page.data.sameMall.otherStores.every((item) => southIds.has(item.id)),
      '南座入口不得混入北座门店'
    );
    assert.equal(
      northLoaded.page.data.sameMall.total + southLoaded.page.data.sameMall.total,
      north.stores.length + south.stores.length,
      '两座计数之和等于各自全部门店数，不重复不漏'
    );
  }
});

test('同店名跨城市/同坐标异商场绝不串城合并：全快照动态校验', () => {
  for (const meta of national.listCities()) {
    if (!meta || meta.count === 0) continue;
    const stores = national.city(meta.id).cityPkg.stores;
    for (const store of stores) {
      const companions = mallGroup.sameMallCompanions(store, stores, meta.id);
      const expected = visibleCompanionsOf(store, stores);
      assert.deepEqual(
        companions.map((item) => item.id).sort(),
        expected.map((item) => item.id).sort(),
        meta.id + ':' + store.id
      );
      assert.ok(companions.every((item) => item.city === meta.id || !item.city));
      assert.ok(companions.every((item) => item.status !== 'closed'));
      assert.ok(companions.every((item) => item.id !== store.id));
    }
  }
  // 同一商场名出现在不同城市：仅按当前城市过滤
  const crossCityStores = [
    { id: 'a1', city: 'beijing', mall: '北京荟聚购物中心' },
    { id: 'a2', city: 'beijing', mall: '北京荟聚中心' },
    { id: 'x1', city: 'shanghai', mall: '北京荟聚购物中心' },
  ];
  assert.deepEqual(
    mallGroup.sameMallCompanions(crossCityStores[0], crossCityStores, 'beijing').map((s) => s.id),
    ['a2']
  );
  assert.deepEqual(
    mallGroup.sameMallCompanions({ id: 'x1', city: 'shanghai', mall: '北京荟聚购物中心' }, crossCityStores, 'shanghai'),
    []
  );
  // 关闭门店排除
  assert.deepEqual(
    mallGroup.sameMallCompanions(
      { id: 'a1', city: 'beijing', mall: '北京荟聚购物中心' },
      [
        { id: 'a2', city: 'beijing', mall: '北京荟聚购物中心' },
        { id: 'a3', city: 'beijing', mall: '北京荟聚购物中心', status: 'closed' },
        { id: 'x1', city: 'shanghai', mall: '北京荟聚购物中心' },
      ],
      'beijing'
    ).map((s) => s.id),
    ['a2']
  );
});

test('合成 storage 全量 186 店：逐店页面计数与规范商场分区独立核对，不丢不重、不写磁盘', async () => {
  const allStores = national.allStores();
  assert.equal(allStores.length, 186, '当前公开快照应含 186 家门店');
  const cities = national.listCities().filter((meta) => meta && meta.count > 0);
  assert.equal(cities.length, 20, '当前快照 20 城均有公开门店');
  const citySum = cities.reduce((sum, meta) => sum + national.city(meta.id).cityPkg.stores.length, 0);
  assert.equal(citySum, allStores.length, '各城城市包门店数之和等于全国门店总数');
  assert.equal(new Set(allStores.map((s) => s.id)).size, allStores.length, '全国门店 ID 不重复');

  // 独立读数器（原始商场名精确分区）作为对照
  const raw = rawMallPartition();
  const rawTotal = [...raw.values()].reduce((sum, list) => sum + list.length, 0);
  assert.equal(rawTotal, allStores.length, '原始分区覆盖全部门店');
  const { groups: canon, owner } = canonicalPartition();
  const canonTotal = [...canon.values()].reduce((sum, list) => sum + list.length, 0);
  assert.equal(canonTotal, allStores.length, '规范分区覆盖全部门店，无丢失无重复');
  assert.ok(canon.size <= raw.size, '规范分区只合并别名，不拆分原始分区');

  // 原始分区内容必须恰好来自唯一规范分区（别名合并不会含糊地跨商场合并）
  for (const [rawKey, rawStores] of raw) {
    const keys = new Set(rawStores.map((s) => owner.get(s.id)));
    assert.equal(keys.size, 1, `原始商场分区 ${rawKey} 只能对应一个规范商场`);
    for (const store of rawStores) {
      assert.ok(canon.get([...keys][0]).some((item) => item.id === store.id), `${rawKey}:${store.id} 不得在合并中丢失`);
    }
  }
  // 别名合并样例：仅当原始写法不同才发生合并，合并后不得再丢店
  const aliasGroups = [];
  for (const [key, list] of canon) {
    const raws = new Set(list.map((s) => String(s.mall || '').trim()));
    if (raws.size > 1) aliasGroups.push({ key, list, raws });
  }
  assert.ok(aliasGroups.length >= 6, '快照应包含别名合并商场样本');
  for (const group of aliasGroups) {
    const rawCount = [...group.raws].reduce((sum, mall) => {
      const city = group.key.split('|')[0];
      return sum + (raw.get(city + '|' + mall) || []).length;
    }, 0);
    assert.equal(rawCount, group.list.length, `${group.key} 合并前后门店数一致`);
  }

  const multiGroups = [...canon.entries()].filter(([, list]) => list.length > 1);
  const singleGroups = [...canon.entries()].filter(([, list]) => list.length === 1);
  assert.ok(multiGroups.length > 0 && singleGroups.length > 0, '快照应同时含多店与单店商场');

  // 合成同一份本地存储（含旧磁盘键），逐城打开全部 186 家门店详情
  const sharedStorage = {
    'arkmap:currentCity': 'shanghai',
    'arkmap:trips.v1': JSON.stringify({ version: 1, cities: {} }),
    [LEGACY_MALL_GUIDE_KEY]: JSON.stringify({ city: 'old', mall: 'old', ts: 1, token: 'legacy' }),
  };
  const seen = new Map();
  let multiSeen = 0;
  let singleHidden = 0;
  for (const meta of cities) {
    for (const store of national.city(meta.id).cityPkg.stores) {
      let info = null;
      const mock = previewMock(sharedStorage);
      const app = { globalData: { city: 'shanghai' } };
      globalThis.wx = mock.wx;
      globalThis.getApp = () => app;
      const loaded = loadPageOnShared(mock, app, 'pages/store/store.js', { config: { dataBaseUrl: BASE } });
      globalThis.getApp = () => app;
      globalThis.wx = mock.wx;
      loaded.def.onLoad.call(loaded.page, { id: store.id });
      await settle(4);
      const page = loaded.page;
      assert.equal(page.data.error, '', store.id + ' 详情应正常加载');
      assert.equal(page.data.cityId, meta.id, store.id + ' 城市归属');
      const groupKey = meta.id + '|' + canonicalMallOf(store);
      const group = canon.get(groupKey);
      assert.ok(group && group.length >= 1, store.id + ' 应落入唯一规范商场分区');
      assert.equal(owner.get(store.id), groupKey);
      const companions = group.filter((item) => item.id !== store.id && item.status !== 'closed');
      assert.equal(companions.length, group.length - 1, store.id + ' 同伴数 = 规范分区总数 - 1');
      if (companions.length === 0) {
        assert.equal(page.data.sameMall, null, store.id + ' 单店商场必须隐藏入口');
        assert.equal(group.length, 1, store.id + ' 单店分区只能有一家');
        loaded.def.onShow.call(page);
        assert.equal(page.data.sameMall, null, store.id + ' onShow 后仍隐藏');
        page.openMallGuide();
        assert.equal(mock.calls.switchTab.length, 0, store.id + ' 隐藏入口不得跳转');
        singleHidden++;
      } else {
        info = page.data.sameMall;
        assert.ok(info, store.id + ' 多店商场应展示入口');
        assert.equal(info.mall, canonicalMallOf(store), store.id + ' 规范商场名');
        assert.equal(info.city, meta.id);
        assert.equal(info.cityName, meta.name);
        assert.equal(info.others, companions.length, store.id + ' 另 N 家计数');
        assert.equal(info.total, group.length, store.id + ' 合计 = 分区全部门店数');
        assert.equal(info.others + 1, info.total, store.id + ' 自店 + 另 N 家 = 合计');
        const otherIds = info.otherStores.map((item) => item.id);
        assert.equal(new Set(otherIds).size, otherIds.length, store.id + ' 同伴不重复');
        assert.deepEqual(
          otherIds.slice().sort(),
          companions.map((item) => item.id).sort(),
          store.id + ' 同伴集合与独立分区一致'
        );
        assert.ok(otherIds.every((oid) => oid !== store.id), store.id + ' 同伴不含自身');
        assert.ok(
          info.otherStores.every((item) => item.mall && item.id && item.name),
          store.id + ' 同伴项字段齐全'
        );
        assert.equal(
          info.path,
          guideLink.buildGuidePath(meta.id, info.mall),
          store.id + ' 导览链接对应规范商场'
        );
        assert.equal(
          info.path.split('?')[1].split('&').length,
          3,
          store.id + ' 导览链接只含 view/city/mall'
        );
        const entry = guideLink.setPendingMallGuideEntry(app, {
          city: info.city,
          mall: info.mall,
          id: store.id,
          ts: Date.now(),
          token: 'tok-' + store.id,
        });
        assert.ok(entry, store.id + ' 内存一次性交接应接受合法入口');
        assert.equal(entry.mall, info.mall);
        guideLink.clearPendingMallGuideEntry(app, entry.token);
        assert.equal(pendingEntryOf(app), undefined, store.id + ' 清理后无残留');
        multiSeen++;
      }
      assert.equal(mock.calls.request.length, 0, store.id + ' 不得发网络请求');
      assert.equal(mock.calls.cloud.length, 0, store.id + ' 不得调用云函数');
      assert.equal(mock.calls.switchTab.length, 0, store.id + ' 加载详情不得跳转');
      assert.equal(mock.legacyKeyAccess.length, 0, store.id + ' 不得访问旧磁盘键');
      assert.deepEqual(storageKeysOf(mock.storage), Object.keys(sharedStorage).sort(), store.id + ' 不得写本地存储');
      assert.equal(app.globalData.city, 'shanghai', store.id + ' 不改全局城市');
      seen.set(store.id, info ? info.others : null);
    }
  }
  assert.equal(seen.size, 186, '应逐店覆盖全部 186 家门店');
  assert.equal(multiSeen + singleHidden, 186, '多店与单店样本合计覆盖全部门店');
  assert.equal(multiSeen, multiGroups.reduce((sum, [, list]) => sum + list.length, 0), '多店计数值覆盖多店分区全部门店');
  assert.equal(singleHidden, singleGroups.length, '单店隐藏数等于单店分区数');
  assert.ok(aliasGroups.length >= 6, '别名商场样本仍然存在');
  // 全量核算：每个分区内每店看到的“另 N 家”之和 = n*(n-1)，全域合计 = 2 * 该分区店对数
  for (const [key, list] of canon) {
    if (list.length < 2) continue;
    for (const store of list) {
      assert.equal(seen.get(store.id), list.length - 1, `${key}:${store.id} 另 N 家`);
    }
    const sumOthers = list.reduce((sum, store) => sum + seen.get(store.id), 0);
    assert.equal(sumOthers, list.length * (list.length - 1), `${key} 分区内另 N 家之和自洽`);
  }
  // 禁止把单店分区误合并（对照原始分区，规范合并不增加任何单店分区的成员）
  for (const [, list] of singleGroups) {
    assert.equal(list.length, 1);
    assert.equal(seen.get(list[0].id), null, list[0].id + ' 单店分区不得给出同伴');
  }
});

// 真实 tabBar 跨页会话：共享 mock wx/存储/app；switchTab 只接受 pagePath，故意拒绝带 query 的地址。
function createTabSession(options = {}) {
  const mock = previewMock(options.storage || {});
  const app = {
    globalData: { city: options.appCity || national.defaultCity() },
    _tabPages: Object.create(null),
    pendingGuideRoute: null,
  };
  app.switchTabRaw = (opts) => {
    mock.calls.switchTab.push(opts);
    const url = String((opts && opts.url) || '');
    if (url.indexOf('?') !== -1) {
      if (opts && opts.fail) opts.fail({ errMsg: 'switchTab:fail 不支持 query' });
      return;
    }
    const entry = app._tabPages[url];
    if (!entry) {
      if (opts && opts.fail) opts.fail({ errMsg: 'switchTab:fail 未注册 tab 页 ' + url });
      return;
    }
    if (opts && opts.success) opts.success();
  };
  app.navigateBackRaw = (opts) => {
    mock.calls.navigateBack.push(opts);
    if (opts && opts.success) opts.success();
  };
  mock.wx.switchTab = (opts) => app.switchTabRaw(opts);
  mock.wx.navigateBack = (opts) => app.navigateBackRaw(opts);

  function mountPage(pagePath) {
    const loaded = loadPageOnShared(mock, app, pagePath);
    globalThis.getApp = () => app;
    return loaded;
  }

  return {
    mock,
    app,
    storage: mock.storage,
    calls: mock.calls,
    legacyKeyAccess: mock.legacyKeyAccess,
    mountPage,
    openStoreDetail(id) {
      const loaded = mountPage('pages/store/store.js');
      if (typeof loaded.def.onLoad === 'function') loaded.def.onLoad.call(loaded.page, { id: id });
      return loaded;
    },
    openNearby() {
      const loaded = mountPage('pages/nearby/nearby.js');
      app._tabPages['/pages/nearby/nearby'] = {
        page: loaded.page,
        def: loaded.def,
      };
      return loaded;
    },
  };
}

test('tabBar 跨页：入口仅存 App 内存一次性交接、不写本地存储、消费一次后清空，返回详情与退出均恢复', async () => {
  const sample = findMallSample((mall, list) => list.length >= 2 && list.length <= 6);
  assert.ok(sample, '需要多店商场');
  const store = sample.stores[0];
  const storeCity = sample.city;
  const baseCity = storeCity === 'shanghai' ? 'beijing' : 'shanghai';
  const baseCityName = guideLink.cityNameFor(baseCity);
  const session = createTabSession({
    appCity: baseCity,
    storage: {
      'arkmap:currentCity': baseCity,
      'arkmap:trips.v1': JSON.stringify({ version: 1, cities: {} }),
      [LEGACY_MALL_GUIDE_KEY]: JSON.stringify({ city: 'old', mall: 'old', ts: 1, token: 'legacy' }),
    },
  });

  // 1) 先在附近 tab 页建立用户原有筛选偏好与城市
  const nearby = session.openNearby();
  await nearby.page.onLoad({});
  await settle(4);
  assert.equal(nearby.page.data.city, baseCity);
  assert.equal(nearby.page.data.cityName, baseCityName);
  assert.equal(session.legacyKeyAccess.length, 0, '附近页入口不得访问或清理旧磁盘键');
  assert.equal(session.storage.has(LEGACY_MALL_GUIDE_KEY), true, '旧磁盘键保持原样（从未发布，不主动清理）');
  const preferredMall =
    nearby.page.data.mallFilters.length > 1 ? nearby.page.data.mallFilters[1].value : 'all';
  nearby.page.setMallFilter(event({ value: preferredMall }));
  nearby.page.setLevelFilter(event({ value: 'some-plus' }));
  const preferredDistrict =
    nearby.page.data.districtFilters.length > 1 ? nearby.page.data.districtFilters[1].value : 'all';
  nearby.page.setDistrictFilter(event({ value: preferredDistrict }));
  const initialPrefs = {
    city: nearby.page.data.city,
    mallFilter: nearby.page.data.mallFilter,
    levelFilter: nearby.page.data.levelFilter,
    districtFilter: nearby.page.data.districtFilter,
    verifyFilter: nearby.page.data.verifyFilter,
    obsOnly: nearby.page.data.obsOnly,
    filterPanelOpen: nearby.page.data.filterPanelOpen,
  };
  assert.equal(initialPrefs.levelFilter, 'some-plus');
  const storageSnapshotBeforeNavigate = new Map(session.storage.entries());
  const keysBeforeNavigate = storageKeysOf(session.storage);

  // 2) 跨城门店详情（真实栈底保存附近页）
  const storeLoaded = session.openStoreDetail(store.id);
  const storePage = storeLoaded.page;
  await settle(4);
  assert.equal(storePage.data.error, '');
  assert.equal(storePage.data.cityId, storeCity);
  assert.equal(storePage.data.crossCity, true, '当前浏览城市与门店城市不同');
  assert.ok(storePage.data.sameMall);
  assert.equal(storePage.data.sameMall.mall, sample.mall);
  assert.equal(storePage.data.sameMall.others, visibleCompanionsOf(store, sample.allStores).length);
  assert.equal(storePage.data.sameMall.city, storeCity);
  assert.equal(storePage.data.sameMall.cityName, sample.cityName);
  assert.equal(session.app.globalData.city, baseCity, '查看详情不改全局城市');
  assert.equal(session.storage.get('arkmap:currentCity'), baseCity, '查看详情不改存储城市');
  assert.equal(session.calls.switchTab.length, 0, '查看详情不自动跳转');
  assert.equal(pendingEntryOf(session.app), undefined, '查看详情不产生临时入口');

  // 3) 点击逛同商场：只调用 tabBar switchTab（不能带 query），入口写入 App 内存
  const shareBefore = storePage.onShareAppMessage();
  assert.equal(shareBefore.path, '/pages/store/store?id=' + encodeURIComponent(store.id));
  session.legacyKeyAccess.length = 0;
  storePage.openMallGuide();
  assert.equal(session.calls.switchTab.length, 1);
  const switchOpts = session.calls.switchTab[0];
  assert.equal(switchOpts.url, '/pages/nearby/nearby', 'tabBar 跳转只带页面路径');
  assert.equal(switchOpts.url.indexOf('?'), -1, '不得尝试拼接 query');
  assert.equal(session.legacyKeyAccess.length, 0, '点击入口不得访问或清理旧磁盘键');
  assert.equal(session.storage.has(LEGACY_MALL_GUIDE_KEY), true, '旧磁盘键保持原样（从未发布，不主动清理）');
  assert.deepEqual(storageKeysOf(session.storage), keysBeforeNavigate, '不得新增或改动本地存储键');
  const entry = pendingEntryOf(session.app);
  assert.ok(entry && typeof entry === 'object', '一次性入口应保存在 App 内存');
  assert.equal(entry.city, storeCity);
  assert.equal(entry.mall, sample.mall);
  assert.equal(entry.id, store.id);
  assert.ok(Number.isFinite(entry.ts));
  assert.ok(Math.abs(Date.now() - entry.ts) < 60 * 1000);
  assert.ok(typeof entry.token === 'string' && entry.token);
  assert.equal(session.app.globalData.city, baseCity, '入口跳转不改全局城市');
  assert.equal(session.storage.get('arkmap:currentCity'), baseCity, '入口跳转不改存储城市');

  // 4) 真实 tabBar 展示：首次 onLoad({})，下游页 onShow({})；两者都只消费一次
  await nearby.page.onLoad({});
  await nearby.page.onShow({});
  await settle(4);
  assert.equal(pendingEntryOf(session.app), undefined, '入口消费后立即清空');
  assert.equal(nearby.page.data.guideActive, true, '临时进入导览覆盖');
  assert.equal(nearby.page.data.guideMode, true);
  assert.equal(nearby.page.data.guideCity, storeCity);
  assert.equal(nearby.page.data.city, storeCity);
  assert.equal(nearby.page.data.cityName, sample.cityName);
  assert.equal(nearby.page.data.mallFilter, sample.mall, '打开的是该商场楼层导览');
  assert.equal(nearby.page.data.guideNotice, '', '有效入口不应产生回落提示');
  const group = (nearby.page.data.floorGuide || []).find((item) => item.mall === sample.mall);
  assert.ok(group, '按规范商场分组');
  assert.equal(group.count, sample.stores.length, '完整楼层导览含同商场全部门店');
  const guideIds = group.floors.reduce(
    (all, floorGroup) => all.concat(floorGroup.stores.map((item) => item.id)),
    []
  );
  assert.deepEqual(
    guideIds.slice().sort(),
    sample.stores.map((item) => item.id).sort(),
    '不能漏掉任何同商场门店'
  );
  assert.equal(
    (nearby.page.data.floorGuide || []).every((item) => item.mall === sample.mall),
    true,
    '临时商场筛选只显示该商场完整楼层导览'
  );
  // 偏好与全局状态：退出前不写入；分享指向该商场导览
  assert.equal(session.app.globalData.city, baseCity, '临时导览不改全局城市');
  assert.equal(session.storage.get('arkmap:currentCity'), baseCity, '临时导览不改当前城市存储');
  assert.equal(session.storage.get('arkmap:trips.v1'), storageSnapshotBeforeNavigate.get('arkmap:trips.v1'));
  assert.deepEqual(storageKeysOf(session.storage), keysBeforeNavigate, '导览全程不新增本地存储键');
  const guideShare = nearby.page.onShareAppMessage();
  assert.equal(guideShare.path, guideLink.buildGuidePath(storeCity, sample.mall));
  assert.equal(guideShare.path.split('?')[1].split('&').length, 3);

  // 5) 后台恢复/重复 onShow 不重放：入口已被移除，退出后不再自动进入
  await nearby.page.exitGuide();
  await settle(4);
  assert.equal(nearby.page.data.guideActive, false);
  assert.equal(nearby.page.data.guideMode, false);
  assert.equal(nearby.page.data.city, baseCity, '退出恢复原城市');
  assert.equal(nearby.page.data.cityName, baseCityName);
  assert.equal(nearby.page.data.mallFilter, initialPrefs.mallFilter, '恢复原商场筛选');
  assert.equal(nearby.page.data.levelFilter, initialPrefs.levelFilter, '恢复原筛选偏好');
  assert.equal(nearby.page.data.districtFilter, initialPrefs.districtFilter);
  assert.equal(nearby.page.data.verifyFilter, initialPrefs.verifyFilter);
  assert.equal(nearby.page.data.obsOnly, initialPrefs.obsOnly);
  assert.equal(nearby.page.data.filterPanelOpen, initialPrefs.filterPanelOpen);
  assert.equal(session.app.globalData.city, baseCity);
  assert.equal(session.storage.get('arkmap:currentCity'), baseCity);
  assert.equal(session.storage.get('arkmap:trips.v1'), storageSnapshotBeforeNavigate.get('arkmap:trips.v1'));
  assert.equal(nearby.page.onShareAppMessage().path, '/pages/nearby/nearby', '退出后分享回到本城入口');
  const replayCallsBefore = session.calls.switchTab.length;
  await nearby.page.onShow({});
  await nearby.page.onShow();
  await settle(3);
  assert.equal(nearby.page.data.guideActive, false, '后台/再次 onShow 不得重放临时入口');
  assert.equal(nearby.page.data.city, baseCity);
  assert.equal(nearby.page.data.mallFilter, initialPrefs.mallFilter);
  assert.equal(session.calls.switchTab.length, replayCallsBefore, '后台恢复不额外跳转');

  // 6) 返回门店详情：详情页状态/分享保持；附近页仍保持原城市
  session.app.navigateBackRaw({});
  assert.equal(storePage.data.store.id, store.id);
  assert.equal(storePage.data.cityId, storeCity);
  assert.equal(storePage.data.sameMall.mall, sample.mall);
  assert.equal(storePage.data.sameMall.others, visibleCompanionsOf(store, sample.allStores).length);
  assert.equal(storePage.onShareAppMessage().path, shareBefore.path, '返回详情分享参数不变');
  assert.equal(session.app.globalData.city, baseCity);
  assert.equal(session.storage.get('arkmap:currentCity'), baseCity);
  assert.equal(pendingEntryOf(session.app), undefined);
  assert.equal(session.storage.has(LEGACY_MALL_GUIDE_KEY), true, '旧磁盘键保持原样（从未发布，不主动清理）');
  assert.equal(session.legacyKeyAccess.length, 0, '整个跨页流程不得访问旧磁盘键');
});

test('跨城详情入口：当前城市不同也展示门店所在城市的同商场入口，点击可直达该城市该商场导览', async () => {
  const sample = findMallSample((mall, list) => list.length >= 2);
  assert.ok(sample);
  const store = sample.stores[0];
  const otherCity = sample.city === 'shanghai' ? 'beijing' : 'shanghai';
  const session = createTabSession({
    appCity: otherCity,
    storage: { 'arkmap:currentCity': otherCity },
  });
  const nearby = session.openNearby();
  await nearby.page.onLoad({});
  await settle(4);
  const homeCity = nearby.page.data.city;
  const homeCityName = nearby.page.data.cityName;
  const homeMallCount = nearby.page.data.floorGuide.length;
  const keysBefore = storageKeysOf(session.storage);

  const storeLoaded = session.openStoreDetail(store.id);
  await settle(4);
  const page = storeLoaded.page;
  assert.equal(page.data.cityId, sample.city);
  assert.equal(page.data.crossCity, true);
  assert.ok(page.data.sameMall);
  assert.equal(page.data.sameMall.city, sample.city);

  page.openMallGuide();
  const opts = session.calls.switchTab[session.calls.switchTab.length - 1];
  assert.equal(opts.url, '/pages/nearby/nearby');
  assert.ok(pendingEntryOf(session.app));
  await nearby.page.onShow({});
  await settle(4);
  assert.equal(pendingEntryOf(session.app), undefined, '跨城入口消费后清空');
  assert.equal(nearby.page.data.guideActive, true);
  assert.equal(nearby.page.data.city, sample.city);
  assert.equal(nearby.page.data.mallFilter, sample.mall);
  assert.equal(session.app.globalData.city, otherCity);
  assert.equal(session.storage.get('arkmap:currentCity'), otherCity);
  const group = nearby.page.data.floorGuide.find((item) => item.mall === sample.mall);
  assert.ok(group);
  assert.equal(group.count, sample.stores.length);

  await nearby.page.exitGuide();
  await settle(4);
  assert.equal(nearby.page.data.city, homeCity);
  assert.equal(nearby.page.data.cityName, homeCityName);
  assert.equal(nearby.page.data.mallFilter, 'all');
  assert.equal((nearby.page.data.floorGuide || []).length, homeMallCount);
  assert.equal(nearby.page.data.guideActive, false);
  assert.equal(pendingEntryOf(session.app), undefined);
  assert.deepEqual(storageKeysOf(session.storage), keysBefore, '跨城导览不写本地存储');
});

test('重复进入与失败恢复：同商场可再次进入；新入口覆盖旧入口；switchTab 失败/抛错清空入口并提示，可重试且不改城市', async () => {
  const sample = findMallSample((mall, list) => list.length >= 2);
  assert.ok(sample);
  const store = sample.stores[0];
  const city = sample.city;
  const baseCity = city === 'shanghai' ? 'beijing' : 'shanghai';
  const session = createTabSession({ appCity: baseCity, storage: { 'arkmap:currentCity': baseCity } });
  const nearby = session.openNearby();
  await nearby.page.onLoad({});
  await settle(4);
  const storeLoaded = session.openStoreDetail(store.id);
  await settle(4);
  const page = storeLoaded.page;
  const keysBefore = storageKeysOf(session.storage);

  // 首次进入并退出
  page.openMallGuide();
  await nearby.page.onShow({});
  await settle(4);
  assert.equal(nearby.page.data.guideActive, true);
  assert.equal(nearby.page.data.mallFilter, sample.mall);
  assert.equal(pendingEntryOf(session.app), undefined);
  await nearby.page.exitGuide();
  await settle(4);
  assert.equal(nearby.page.data.guideActive, false);
  assert.equal(nearby.page.data.city, baseCity);

  // 二次重新进入同一商场导览
  page.openMallGuide();
  await nearby.page.onShow({});
  await settle(4);
  assert.equal(nearby.page.data.guideActive, true);
  assert.equal(nearby.page.data.city, city);
  assert.equal(nearby.page.data.mallFilter, sample.mall);
  assert.equal(pendingEntryOf(session.app), undefined);
  await nearby.page.exitGuide();
  await settle(4);

  // 已有旧入口内容：新入口覆盖旧入口，消费的是新入口且不残留
  session.app.globalData[MALL_GUIDE_FIELD] = {
    city: 'old',
    mall: 'old',
    id: 'old',
    ts: Date.now(),
    token: 'old',
  };
  page.openMallGuide();
  const written = pendingEntryOf(session.app);
  assert.ok(written);
  assert.equal(written.city, city);
  assert.equal(written.mall, sample.mall);
  assert.notEqual(written.token, 'old');
  await nearby.page.onShow({});
  await settle(4);
  assert.equal(nearby.page.data.guideActive, true, '新入口覆盖旧入口后正常消费');
  assert.equal(pendingEntryOf(session.app), undefined);
  assert.equal(session.storage.has(LEGACY_MALL_GUIDE_KEY), false, '不会写入旧磁盘键');
  assert.equal(session.legacyKeyAccess.length, 0, '不访问旧磁盘键');
  await nearby.page.exitGuide();
  await settle(4);

  // switchTab 失败：清空本次入口、不残留旧值、提示可重试，不跳转不改城市
  session.app.globalData[MALL_GUIDE_FIELD] = {
    city: 'sentinel',
    mall: 'sentinel',
    id: 'sentinel',
    ts: Date.now(),
    token: 'sentinel',
  };
  const originalSwitch = session.mock.wx.switchTab;
  session.mock.wx.switchTab = (opts) => {
    session.calls.switchTab.push(opts);
    if (opts && opts.fail) opts.fail({ errMsg: 'switchTab:fail mock' });
  };
  page.openMallGuide();
  assert.equal(pendingEntryOf(session.app), undefined, '失败后不残留入口或旧值');
  assert.equal(session.app.globalData.city, baseCity);
  assert.equal(session.storage.get('arkmap:currentCity'), baseCity);
  assert.ok(session.calls.showToast.some((item) => /暂时无法打开商场导览/.test(item.title)));
  assert.ok(page.data.sameMall && page.data.sameMall.mall === sample.mall, '入口数据保持可重试');
  // 失败后可重试成功
  session.mock.wx.switchTab = originalSwitch;
  const switchBeforeRetry = session.calls.switchTab.length;
  page.openMallGuide();
  assert.equal(session.calls.switchTab.length, switchBeforeRetry + 1, '失败后可重试');
  await nearby.page.onShow({});
  await settle(4);
  assert.equal(nearby.page.data.guideActive, true);
  await nearby.page.exitGuide();
  await settle(4);
  assert.equal(pendingEntryOf(session.app), undefined);

  // switchTab 同步抛错：同样清空入口并提示，可重试
  session.mock.wx.switchTab = () => {
    session.calls.switchTab.push({ url: '/pages/nearby/nearby', thrown: true });
    throw new Error('switchTab throw');
  };
  const switchBeforeThrow = session.calls.switchTab.length;
  page.openMallGuide();
  assert.equal(session.calls.switchTab.length, switchBeforeThrow + 1);
  assert.equal(pendingEntryOf(session.app), undefined, '异常后不残留入口');
  assert.ok(session.calls.showToast.some((item) => /暂时无法打开商场导览/.test(item.title)));
  session.mock.wx.switchTab = originalSwitch;
  const switchBeforeRetryAfterThrow = session.calls.switchTab.length;
  page.openMallGuide();
  assert.equal(session.calls.switchTab.length, switchBeforeRetryAfterThrow + 1);
  await nearby.page.onShow({});
  await settle(4);
  assert.equal(nearby.page.data.guideActive, true);
  await nearby.page.exitGuide();
  await settle(4);
  assert.equal(pendingEntryOf(session.app), undefined);

  // 内存交接不可用（app 缺失）：不跳转、不抛错、提示且不写本地存储
  const originalGetApp = globalThis.getApp;
  globalThis.getApp = () => null;
  const switchBeforeNoApp = session.calls.switchTab.length;
  assert.doesNotThrow(() => page.openMallGuide());
  assert.equal(session.calls.switchTab.length, switchBeforeNoApp, '无 App 时不跳转');
  assert.ok(session.calls.showToast.some((item) => /暂时无法打开商场导览/.test(item.title)));
  globalThis.getApp = originalGetApp;
  assert.deepEqual(storageKeysOf(session.storage), keysBefore, '失败路径不新增本地存储键');
  assert.equal(session.storage.get('arkmap:currentCity'), baseCity);
  assert.equal(session.app.globalData.city, baseCity);
});

test('覆盖与双击：双击只跳一次；旧入口失败回调不误清新入口；新入口消费后清空', async () => {
  const sample = findMallSample((mall, list) => list.length >= 2);
  assert.ok(sample);
  const store = sample.stores[0];
  const city = sample.city;
  const baseCity = city === 'shanghai' ? 'beijing' : 'shanghai';
  const session = createTabSession({ appCity: baseCity, storage: { 'arkmap:currentCity': baseCity } });
  const nearby = session.openNearby();
  await nearby.page.onLoad({});
  await settle(4);
  const storeLoaded = session.openStoreDetail(store.id);
  await settle(4);
  const page = storeLoaded.page;
  const keysBefore = storageKeysOf(session.storage);

  // 双击：switchTab 延迟回调，期间第二次点击被吞掉
  const originalSwitch = session.mock.wx.switchTab;
  const deferred = [];
  session.mock.wx.switchTab = (opts) => {
    session.calls.switchTab.push(opts);
    deferred.push(opts);
  };
  const callsBefore = session.calls.switchTab.length;
  page.openMallGuide();
  page.openMallGuide();
  assert.equal(session.calls.switchTab.length, callsBefore + 1, '双击只触发一次 switchTab');
  assert.equal(deferred.length, 1);
  const firstEntry = pendingEntryOf(session.app);
  assert.ok(firstEntry);

  // 模拟另一新入口覆盖（不同 token），随后旧 switchTab 才失败
  const newer = guideLink.setPendingMallGuideEntry(session.app, {
    city: city,
    mall: sample.mall,
    id: store.id,
    ts: Date.now(),
    token: 'newer-token',
  });
  assert.ok(newer);
  deferred[0].fail({ errMsg: 'switchTab:fail late' });
  const stillNewer = pendingEntryOf(session.app);
  assert.ok(stillNewer && stillNewer.token === 'newer-token', '旧的失败回调不得清掉新入口');
  assert.ok(session.calls.showToast.some((item) => /暂时无法打开商场导览/.test(item.title)));
  session.mock.wx.switchTab = originalSwitch;

  // 新入口被附近页消费一次后清空
  await nearby.page.onShow({});
  await settle(4);
  assert.equal(pendingEntryOf(session.app), undefined, '新入口消费后清空');
  assert.equal(nearby.page.data.guideActive, true);
  assert.equal(nearby.page.data.city, city);
  assert.equal(nearby.page.data.mallFilter, sample.mall);
  await nearby.page.exitGuide();
  await settle(4);
  assert.deepEqual(storageKeysOf(session.storage), keysBefore, '双击/覆盖全程不写本地存储');
});

test('合成入口：陈旧、超龄、缺时间、坏时间、非对象、非法城市、不存在/路径商场入口被安全清理且不进入导览', async () => {
  const sample = findMallSample((mall, list) => list.length >= 2);
  assert.ok(sample);
  const baseCity = sample.city === 'shanghai' ? 'beijing' : 'shanghai';
  const staleTs = Date.now() - 11 * 60 * 1000;
  const now = Date.now();
  const badEntries = [
    { label: '过期', value: { city: sample.city, mall: sample.mall, ts: staleTs, token: 'a' } },
    { label: '未来超龄', value: { city: sample.city, mall: sample.mall, ts: now + 11 * 60 * 1000, token: 'b' } },
    { label: '缺时间', value: { city: sample.city, mall: sample.mall, token: 'c' } },
    { label: '坏时间', value: { city: sample.city, mall: sample.mall, ts: 'not-a-time', token: 'd' } },
    { label: '字符串坏值', value: '{broken' },
    { label: '数组', value: [sample.city, sample.mall] },
    { label: '空值', value: '' },
    { label: '未知城市', value: { city: 'atlantis', mall: sample.mall, ts: now, token: 'e' } },
    { label: '城市穿越', value: { city: '../etc', mall: sample.mall, ts: now, token: 'f' } },
    { label: '未知商场', value: { city: sample.city, mall: '不存在的商场', ts: now, token: 'g' } },
    { label: '路径商场', value: { city: sample.city, mall: '../../etc/passwd', ts: now, token: 'h' } },
    { label: '空商场', value: { city: sample.city, mall: '', ts: now, token: 'i' } },
    { label: '未规范化名称', value: { city: sample.city, mall: '../' + sample.mall, ts: now, token: 'k' } },
  ];
  if (sample.city !== 'beijing') {
    badEntries.push({
      label: '错城市商场',
      value: { city: 'beijing', mall: sample.mall, ts: now, token: 'j' },
    });
  }
  for (const item of badEntries) {
    const session = createTabSession({
      appCity: baseCity,
      storage: { 'arkmap:currentCity': baseCity },
    });
    const nearby = session.openNearby();
    await nearby.page.onLoad({});
    await settle(3);
    assert.equal(nearby.page.data.city, baseCity, item.label);
    const mallFilterBefore = nearby.page.data.mallFilter;
    const keysBefore = storageKeysOf(session.storage);
    session.app.globalData[MALL_GUIDE_FIELD] = item.value;
    await nearby.page.onShow({});
    await settle(3);
    assert.equal(nearby.page.data.guideActive, false, item.label + ' 不应进入导览');
    assert.equal(nearby.page.data.guideMode, false, item.label);
    assert.equal(nearby.page.data.city, baseCity, item.label + ' 不得修改城市');
    assert.equal(nearby.page.data.mallFilter, mallFilterBefore, item.label);
    assert.equal(pendingEntryOf(session.app), undefined, item.label + ' 应清理入口');
    assert.deepEqual(storageKeysOf(session.storage), keysBefore, item.label + ' 不写存储');
    assert.equal(session.storage.get('arkmap:currentCity'), baseCity, item.label);
    assert.equal(session.app.globalData.city, baseCity, item.label);
  }

  // 旧磁盘临时入口（即使内容合法）重启后不得生效，且全程不访问该键
  {
    const legacyEntry = JSON.stringify({
      city: sample.city,
      mall: sample.mall,
      id: sample.stores[0].id,
      ts: now,
      token: 'legacy-legal',
    });
    const session = createTabSession({
      appCity: baseCity,
      storage: { 'arkmap:currentCity': baseCity, [LEGACY_MALL_GUIDE_KEY]: legacyEntry },
    });
    const nearby = session.openNearby();
    await nearby.page.onLoad({});
    await settle(4);
    assert.equal(session.legacyKeyAccess.length, 0, '旧磁盘键不得被读取、写入或清理');
    assert.equal(session.storage.has(LEGACY_MALL_GUIDE_KEY), true, '旧磁盘入口保持原样');
    assert.equal(nearby.page.data.guideActive, false, '旧磁盘入口不得重新打开导览');
    assert.equal(nearby.page.data.city, baseCity);
    assert.equal(session.app.globalData.city, baseCity);
    assert.equal(session.storage.get('arkmap:currentCity'), baseCity);
  }

  // 合成合法内存入口：不经过详情页点击，nearby onLoad 直接消费也能进入对应城市/商场导览
  const legalEntry = {
    city: sample.city,
    mall: sample.mall,
    id: sample.stores[0].id,
    ts: now,
    token: 'legal',
  };
  {
    const session = createTabSession({
      appCity: baseCity,
      storage: { 'arkmap:currentCity': baseCity },
    });
    const nearby = session.openNearby();
    await nearby.page.onLoad({});
    await settle(4);
    session.app.globalData[MALL_GUIDE_FIELD] = legalEntry;
    await nearby.page.onShow({});
    await settle(4);
    assert.equal(pendingEntryOf(session.app), undefined);
    assert.equal(nearby.page.data.guideActive, true);
    assert.equal(nearby.page.data.city, sample.city);
    assert.equal(nearby.page.data.mallFilter, sample.mall);
    assert.equal(session.app.globalData.city, baseCity);
    assert.equal(session.storage.get('arkmap:currentCity'), baseCity);
  }
  {
    // 冷启动 onLoad 直接消费
    const session = createTabSession({
      appCity: baseCity,
      storage: { 'arkmap:currentCity': baseCity },
    });
    session.app.globalData[MALL_GUIDE_FIELD] = { ...legalEntry, token: 'legal-load' };
    const nearby = session.openNearby();
    await nearby.page.onLoad({});
    await settle(4);
    assert.equal(pendingEntryOf(session.app), undefined);
    assert.equal(nearby.page.data.guideActive, true);
    assert.equal(nearby.page.data.city, sample.city);
    assert.equal(nearby.page.data.mallFilter, sample.mall);
  }
});

test('超时与重启：超过 10 分钟的入口不生效且清空；重启/新 App 实例后不残留', async () => {
  const sample = findMallSample((mall, list) => list.length >= 2);
  assert.ok(sample);
  const baseCity = sample.city === 'shanghai' ? 'beijing' : 'shanghai';

  // 直接向内存放入陈旧入口（模拟写入后超过 10 分钟），消费时被清理且不进入导览
  {
    const session = createTabSession({
      appCity: baseCity,
      storage: { 'arkmap:currentCity': baseCity },
    });
    const nearby = session.openNearby();
    await nearby.page.onLoad({});
    await settle(4);
    session.app.globalData[MALL_GUIDE_FIELD] = {
      city: sample.city,
      mall: sample.mall,
      id: sample.stores[0].id,
      ts: Date.now() - guideLink.MALL_GUIDE_ENTRY_MAX_AGE_MS - 1000,
      token: 'timed-out',
    };
    await nearby.page.onShow({});
    await settle(4);
    assert.equal(pendingEntryOf(session.app), undefined, '超时入口应被清理');
    assert.equal(nearby.page.data.guideActive, false);
    assert.equal(nearby.page.data.city, baseCity);
  }

  // 写入接口本身拒绝超龄入口
  {
    const app = { globalData: { city: baseCity } };
    const rejected = guideLink.setPendingMallGuideEntry(app, {
      city: sample.city,
      mall: sample.mall,
      ts: Date.now() - guideLink.MALL_GUIDE_ENTRY_MAX_AGE_MS - 1000,
      token: 'old',
    });
    assert.equal(rejected, null);
    assert.equal(pendingEntryOf(app), undefined);
  }

  // 模拟重启：写入内存入口后丢弃 App 与新页面栈，仅保留同一本地存储，新附近页不误开
  {
    const sharedStorage = { 'arkmap:currentCity': baseCity };
    const session1 = createTabSession({ appCity: baseCity, storage: sharedStorage });
    const nearby1 = session1.openNearby();
    await nearby1.page.onLoad({});
    await settle(4);
    const storeLoaded = session1.openStoreDetail(sample.stores[0].id);
    await settle(4);
    const originalSwitch = session1.mock.wx.switchTab;
    session1.mock.wx.switchTab = (opts) => {
      session1.calls.switchTab.push(opts);
      // 模拟 switchTab 后、附近页展示前进程崩溃/被杀
    };
    storeLoaded.page.openMallGuide();
    assert.ok(pendingEntryOf(session1.app), '重启前内存中曾有入口');
    session1.mock.wx.switchTab = originalSwitch;

    // 重启：新 App 实例（globalData 全新）+ 新 mock wx + 同一存储
    const session2 = createTabSession({
      appCity: baseCity,
      storage: Object.fromEntries(session1.storage.entries()),
    });
    assert.equal(pendingEntryOf(session2.app), undefined, '重启后新 App 无内存入口');
    const nearby2 = session2.openNearby();
    await nearby2.page.onLoad({});
    await nearby2.page.onShow({});
    await settle(4);
    assert.equal(nearby2.page.data.guideActive, false, '重启后不得误开导览');
    assert.equal(nearby2.page.data.guideMode, false);
    assert.equal(nearby2.page.data.city, baseCity);
    assert.equal(session2.storage.get('arkmap:currentCity'), baseCity);
    assert.equal(session2.storage.has(LEGACY_MALL_GUIDE_KEY), false, '重启前后均不落盘临时入口');
    assert.equal(session2.legacyKeyAccess.length, 0, '重启流程不得访问旧磁盘键');
  }
});

test('原有分享导览入口冲突：显式分享参数优先，临时内存入口被消费丢弃且不残留；退出后后台恢复不误开', async () => {
  const sample = findMallSample((mall, list) => list.length >= 2);
  assert.ok(sample);
  const store = sample.stores[0];
  const baseCity = sample.city === 'shanghai' ? 'beijing' : 'shanghai';
  const shareQuery = {
    view: 'guide',
    city: sample.city,
    mall: encodeURIComponent(sample.mall),
  };

  for (const routeVia of ['onLoad-query', 'app-pending-onShow']) {
    const session = createTabSession({
      appCity: baseCity,
      storage: { 'arkmap:currentCity': baseCity },
    });
    const nearby = session.openNearby();
    await nearby.page.onLoad({});
    await settle(4);
    const storeLoaded = session.openStoreDetail(store.id);
    await settle(4);
    const originalSwitch = session.mock.wx.switchTab;
    session.mock.wx.switchTab = (opts) => {
      session.calls.switchTab.push(opts);
    };
    storeLoaded.page.openMallGuide();
    assert.ok(pendingEntryOf(session.app), routeVia + ' 应存在临时内存入口');
    session.mock.wx.switchTab = originalSwitch;

    if (routeVia === 'onLoad-query') {
      await nearby.page.onLoad(shareQuery);
      await settle(4);
    } else {
      session.app.globalData.pendingGuideRoute = { query: shareQuery, token: 7 };
      await nearby.page.onShow({});
      await settle(4);
    }
    assert.equal(pendingEntryOf(session.app), undefined, routeVia + ' 临时入口应被消费丢弃');
    assert.equal(nearby.page.data.guideActive, true, routeVia + ' 显式分享导览仍生效');
    assert.equal(nearby.page.data.city, sample.city, routeVia);
    assert.equal(nearby.page.data.mallFilter, sample.mall, routeVia);
    assert.equal(nearby.page.data.guideNotice, '', routeVia);
    assert.equal(nearby.page.data.guideShareLabel, '分享此商场导览', routeVia);
    const share = nearby.page.onShareAppMessage();
    assert.equal(share.path, guideLink.buildGuidePath(sample.city, sample.mall), routeVia + ' 分享链接不被临时入口影响');
    assert.equal(session.app.globalData.city, baseCity, routeVia);

    // 退出后普通回前台不因残留的临时入口重新打开
    await nearby.page.exitGuide();
    await settle(4);
    assert.equal(nearby.page.data.guideActive, false, routeVia + ' 退出后不重开');
    assert.equal(nearby.page.data.city, baseCity, routeVia);
    await nearby.page.onShow({});
    await nearby.page.onShow();
    await settle(4);
    assert.equal(nearby.page.data.guideActive, false, routeVia + ' 后台恢复不重开');
    assert.equal(nearby.page.data.city, baseCity, routeVia);
    assert.equal(pendingEntryOf(session.app), undefined, routeVia);
  }
});

test('存储不可用/偏好保护：不写任何本地存储键；旧偏好保留；读存储抛错安全；详情 onShow 清除残留；资料缺失隐藏入口', async () => {
  const sample = findMallSample((mall, list) => list.length >= 2);
  assert.ok(sample);
  const store = sample.stores[0];
  const mock = previewMock({
    'arkmap:currentCity': 'shanghai',
    'arkmap:searchScope': 'city',
    'arkmap:searchQuery': 'keep-me',
    'arkmap:trips.v1': JSON.stringify({ version: 1, cities: {} }),
  });
  const app = { globalData: { city: 'shanghai' } };
  const loaded = loadPageOnShared(mock, app, 'pages/store/store.js', { config: { dataBaseUrl: BASE } });
  globalThis.getApp = () => app;
  loaded.page.onLoad({ id: store.id });
  await settle(4);
  const before = new Map(mock.storage.entries());
  const keysBefore = storageKeysOf(mock.storage);
  assert.ok(loaded.page.data.sameMall || visibleCompanionsOf(store, sample.allStores).length === 0);
  loaded.page.openMallGuide();
  // 除 App 内存一次性交接外，不改任何既有键/偏好，也不新增键
  for (const [key, value] of before.entries()) {
    assert.equal(mock.storage.get(key), value, '不得改动既有存储键 ' + key);
  }
  assert.deepEqual(storageKeysOf(mock.storage), keysBefore, '不得新增本地存储键');
  assert.ok(pendingEntryOf(app), '入口暂存在 App 内存');
  assert.equal(app.globalData.city, 'shanghai');
  // 详情页再次展示会清除尚未消费的临时入口
  loaded.page.onShow();
  assert.equal(pendingEntryOf(app), undefined, '详情 onShow 应清除残留入口');
  assert.equal(loaded.page.data.sameMall.mall, sample.mall, '详情入口数据保持可重试');

  // 本地存储读/写抛错：不影响内存交接、不抛错
  const session = createTabSession({ appCity: 'shanghai', storage: { 'arkmap:currentCity': 'shanghai' } });
  const nearby = session.openNearby();
  await nearby.page.onLoad({});
  await settle(3);
  const originalGet = session.mock.wx.getStorageSync;
  const originalSet = session.mock.wx.setStorageSync;
  session.mock.wx.getStorageSync = () => {
    throw new Error('read fail');
  };
  session.mock.wx.setStorageSync = () => {
    throw new Error('write fail');
  };
  await nearby.page.onShow({});
  await settle(3);
  assert.equal(nearby.page.data.guideActive, false);
  assert.equal(nearby.page.data.city, 'shanghai');
  session.mock.wx.getStorageSync = originalGet;
  session.mock.wx.setStorageSync = originalSet;

  // 未知门店/失效详情：不渲染入口、不跳转、不残留入口
  const badStore = await openStoreFresh('store-zz-999', { appCity: 'shanghai' });
  assert.ok(badStore.page.data.error);
  assert.equal(badStore.page.data.sameMall, null);
  badStore.page.openMallGuide();
  assert.equal(badStore.calls.switchTab.length, 0);
  assert.equal(pendingEntryOf(badStore.app), undefined);

  // 工具函数边界：同商场判定与导览路径解析
  assert.deepEqual(mallGroup.sameMallCompanions(null, [], 'shanghai'), []);
  assert.deepEqual(mallGroup.sameMallCompanions({ id: 'a', city: 'shanghai', mall: '美罗城' }, null, 'shanghai'), []);
  assert.equal(mallGroup.canonicalMallName('', 'shanghai'), '');
  assert.equal(guideLink.buildMallGuidePath('beijing', '不存在的商场').ok, false);
  assert.equal(guideLink.buildMallGuidePath('atlantis', '北京荟聚中心').ok, false);
  assert.equal(guideLink.buildMallGuidePath('beijing', '').ok, false);
  const valid = guideLink.buildMallGuidePath('beijing', '北京荟聚中心');
  assert.equal(valid.ok, true);
  assert.equal(valid.mall, '北京荟聚购物中心');
  assert.equal(valid.path.split('?')[1].split('&').length, 3);
  assert.doesNotMatch(valid.path, /route=|fav|q=|location|lat=|lng=/);
});

test('回调未返回：按钮锁在成功但不回调/只回调 complete/异常后都能恢复，详情 onShow 重入仅一次性', async () => {
  const sample = findMallSample((mall, list) => list.length >= 2);
  assert.ok(sample);
  const store = sample.stores[0];
  const city = sample.city;
  const baseCity = city === 'shanghai' ? 'beijing' : 'shanghai';

  // 1) switchTab 成功但 success/complete 都不回调（模拟平台回调未返回）：按钮锁必须恢复，可再次跳转
  {
    const session = createTabSession({ appCity: baseCity, storage: { 'arkmap:currentCity': baseCity } });
    const loaded = session.openStoreDetail(store.id);
    await settle(4);
    const page = loaded.page;
    const originalSwitch = session.mock.wx.switchTab;
    session.mock.wx.switchTab = (opts) => {
      session.calls.switchTab.push(opts);
      // 不调用 success / fail / complete
    };
    page.openMallGuide();
    assert.equal(session.calls.switchTab.length, 1);
    assert.equal(page._openingMallGuide, true, '回调未返回时短暂持锁');
    assert.equal(page._pendingMallGuideLock, true, '回调未返回时短暂持锁');
    page.openMallGuide();
    assert.equal(session.calls.switchTab.length, 1, '回调未返回期间重复点击被锁吞掉');
    // 平台最终只回调 complete（不回 success/fail）也必须解锁
    session.calls.switchTab[0].complete && session.calls.switchTab[0].complete();
    assert.equal(page._openingMallGuide, false, 'complete 后按钮锁恢复');
    assert.equal(page._pendingMallGuideLock, false, 'complete 后重入锁恢复');
    page.openMallGuide();
    assert.equal(session.calls.switchTab.length, 2, 'complete 恢复后可以再次点击跳转');
    assert.ok(pendingEntryOf(session.app), '第二次点击写入新入口');
    assert.equal(session.legacyKeyAccess.length, 0, '锁恢复过程不访问旧磁盘键');
    assert.equal(session.storage.has(LEGACY_MALL_GUIDE_KEY), false);

    // 详情页 onShow 重入：清掉未消费入口，且即使处于持锁状态也恢复，不影响再次点击
    await settle(2);
    page.onShow();
    assert.equal(pendingEntryOf(session.app), undefined, '详情 onShow 清除未消费入口');
    assert.equal(page._openingMallGuide, false, '详情 onShow 恢复按钮锁');
    assert.equal(page._pendingMallGuideLock, false, '详情 onShow 恢复重入锁');
    session.mock.wx.switchTab = originalSwitch;
  }

  // 2) switchTab 只回调 complete 不带 success/fail：入口保留到附近页消费前，锁恢复但入口仍在；失败也可重试
  {
    const session = createTabSession({ appCity: baseCity, storage: { 'arkmap:currentCity': baseCity } });
    const nearby = session.openNearby();
    await nearby.page.onLoad({});
    await settle(4);
    const loaded = session.openStoreDetail(store.id);
    await settle(4);
    const page = loaded.page;
    const originalSwitch = session.mock.wx.switchTab;
    session.mock.wx.switchTab = (opts) => {
      session.calls.switchTab.push(opts);
      if (opts && opts.complete) opts.complete();
    };
    page.openMallGuide();
    assert.equal(session.calls.switchTab.length, 1);
    assert.equal(page._openingMallGuide, false, '仅 complete 也恢复按钮锁');
    assert.equal(page._pendingMallGuideLock, false);
    assert.ok(pendingEntryOf(session.app), '成功进入附近页前入口仍在内存');
    // 进入附近页：一次性消费
    await nearby.page.onShow({});
    await settle(4);
    assert.equal(pendingEntryOf(session.app), undefined, '附近页消费后清空');
    assert.equal(nearby.page.data.guideActive, true);
    assert.equal(nearby.page.data.city, city);
    assert.equal(nearby.page.data.mallFilter, sample.mall);
    // 详情页 onShow 重入（再展示）不得重放进导览：入口已被消费，onShow 也没有残留
    await nearby.page.exitGuide();
    await settle(4);
    assert.equal(nearby.page.data.guideActive, false);
    page.onShow();
    await settle(2);
    assert.equal(nearby.page.data.guideActive, false, '详情 onShow 不会重放已消费入口');
    assert.equal(pendingEntryOf(session.app), undefined);
    // 详情页再次点击入口写入新入口，然后再次 onShow 立即清空（一次性）
    page.openMallGuide();
    assert.ok(pendingEntryOf(session.app), '再次点击写入入口');
    page.onShow();
    assert.equal(pendingEntryOf(session.app), undefined, '重入 onShow 立即清空');
    page.onShow();
    assert.equal(pendingEntryOf(session.app), undefined, '重复 onShow 不会恢复入口');
    session.mock.wx.switchTab = originalSwitch;
    assert.deepEqual(storageKeysOf(session.storage), ['arkmap:currentCity'], '全程不写本地存储');
  }

  // 3) 页面实例重建（onLoad 重入）同样清掉未消费入口并复位锁
  {
    const session = createTabSession({ appCity: baseCity, storage: { 'arkmap:currentCity': baseCity } });
    const loaded = session.openStoreDetail(store.id);
    await settle(4);
    const page = loaded.page;
    const originalSwitch = session.mock.wx.switchTab;
    session.mock.wx.switchTab = (opts) => {
      session.calls.switchTab.push(opts);
    };
    page.openMallGuide();
    assert.ok(pendingEntryOf(session.app));
    assert.equal(page._pendingMallGuideLock, true);
    loaded.def.onLoad.call(page, { id: store.id });
    await settle(4);
    assert.equal(pendingEntryOf(session.app), undefined, '详情 onLoad 重入清掉残留入口');
    assert.equal(page._pendingMallGuideLock, false, '详情 onLoad 复位重入锁');
    assert.equal(page._openingMallGuide, false, '详情 onLoad 复位按钮锁');
    session.mock.wx.switchTab = originalSwitch;
  }
});

test('真实运行时序：switchTab success/complete 早于或晚于 nearby.onShow 均只消费一次并进入同商场导览', async () => {
  const sample = findMallSample((mall, list) => list.length >= 2);
  assert.ok(sample);
  const store = sample.stores[0];
  const storeCity = sample.city;
  const baseCity = storeCity === 'shanghai' ? 'beijing' : 'shanghai';

  const cases = [
    { label: 'success/complete 早于 nearby.onShow', callbackTiming: 'before', callbacks: ['success', 'complete'] },
    { label: 'complete/success 早于 nearby.onShow', callbackTiming: 'before', callbacks: ['complete', 'success'] },
    { label: 'success/complete 晚于 nearby.onShow', callbackTiming: 'after', callbacks: ['success', 'complete'] },
    { label: 'complete/success 晚于 nearby.onShow', callbackTiming: 'after', callbacks: ['complete', 'success'] },
  ];

  for (const item of cases) {
    const session = createTabSession({
      appCity: baseCity,
      storage: { 'arkmap:currentCity': baseCity },
    });
    const nearby = session.openNearby();
    await nearby.page.onLoad({});
    await settle(4);
    const initialCity = nearby.page.data.city;
    const initialMallFilter = nearby.page.data.mallFilter;
    const keysBefore = storageKeysOf(session.storage);

    // 按钮可点：从多店商场门店详情加载出 sameMall 与可点击入口
    const storeLoaded = session.openStoreDetail(store.id);
    await settle(4);
    const page = storeLoaded.page;
    assert.equal(page.data.error, '', item.label);
    assert.ok(page.data.sameMall, item.label + ' 应显示同商场入口');
    assert.equal(page.data.sameMall.mall, sample.mall, item.label);

    const originalSwitch = session.mock.wx.switchTab;
    let deferred = null;
    const order = [];
    session.mock.wx.switchTab = (opts) => {
      session.calls.switchTab.push(opts);
      assert.equal(opts.url, '/pages/nearby/nearby', item.label);
      deferred = opts;
      if (item.callbackTiming === 'before') {
        for (const name of item.callbacks) {
          if (typeof opts[name] === 'function') {
            order.push(name);
            opts[name]();
          }
        }
      }
    };

    page.openMallGuide();
    assert.equal(session.calls.switchTab.length, 1, item.label + ' 点击按钮应触发 switchTab');
    assert.ok(deferred, item.label + ' switchTab options');
    assert.ok(pendingEntryOf(session.app), item.label + ' 点击后入口写入 App 内存');

    if (item.callbackTiming === 'before') {
      assert.deepEqual(order, item.callbacks, item.label + ' 回调顺序');
      assert.equal(page._pendingMallGuideLock, false, item.label + ' 回调后重入锁释放');
      assert.equal(page._openingMallGuide, false, item.label + ' 回调后按钮锁释放');
      assert.ok(pendingEntryOf(session.app), item.label + ' success/complete 不得清除待消费入口');
      // 回调早于附近页展示：附近页 onShow 仍能消费并进入该商场导览
      await nearby.page.onShow({});
      await settle(4);
    } else {
      // 回调晚于附近页展示：附近页先消费并进入导览，随后回调只释放详情页锁
      assert.equal(page._pendingMallGuideLock, true, item.label + ' 回调前短暂持锁');
      await nearby.page.onShow({});
      await settle(4);
      assert.equal(pendingEntryOf(session.app), undefined, item.label + ' 附近页先消费后清空');
      assert.equal(nearby.page.data.guideActive, true, item.label + ' 附近页先进入导览');
      for (const name of item.callbacks) {
        if (typeof deferred[name] === 'function') {
          order.push(name);
          deferred[name]();
        }
      }
      assert.deepEqual(order, item.callbacks, item.label + ' 回调顺序');
      assert.equal(page._pendingMallGuideLock, false, item.label + ' 晚到回调释放重入锁');
      assert.equal(page._openingMallGuide, false, item.label + ' 晚到回调释放按钮锁');
      // 晚到回调不得清掉已进入的导览状态或重放入口
      assert.equal(nearby.page.data.guideActive, true, item.label + ' 晚到回调后仍在导览');
    }

    assert.equal(pendingEntryOf(session.app), undefined, item.label + ' 最终入口清空');
    assert.equal(nearby.page.data.guideActive, true, item.label + ' 进入导览');
    assert.equal(nearby.page.data.guideMode, true, item.label);
    assert.equal(nearby.page.data.city, storeCity, item.label);
    assert.equal(nearby.page.data.mallFilter, sample.mall, item.label);
    assert.ok(
      (nearby.page.data.floorGuide || []).some((group) => group.mall === sample.mall),
      item.label + ' 目标商场导览分组'
    );
    assert.equal(session.app.globalData.city, baseCity, item.label + ' 不改全局城市');
    assert.equal(session.storage.get('arkmap:currentCity'), baseCity, item.label);
    assert.deepEqual(storageKeysOf(session.storage), keysBefore, item.label + ' 不写本地存储');
    assert.equal(session.calls.switchTab.length, 1, item.label + ' 只跳一次');
    assert.equal(session.legacyKeyAccess.length, 0, item.label + ' 不访问旧磁盘键');

    // 退出导览后仍恢复原城市与筛选，随后重复 onShow 不因晚到回调重放
    await nearby.page.exitGuide();
    await settle(4);
    assert.equal(nearby.page.data.guideActive, false, item.label + ' 退出恢复');
    assert.equal(nearby.page.data.city, initialCity, item.label);
    assert.equal(nearby.page.data.mallFilter, initialMallFilter, item.label);
    await nearby.page.onShow({});
    await settle(3);
    assert.equal(nearby.page.data.guideActive, false, item.label + ' 退出后不重放');
    assert.equal(pendingEntryOf(session.app), undefined, item.label);
    session.mock.wx.switchTab = originalSwitch;
  }
});

test('模板与语法契约：入口绑定、计数文案、“逛同商场”按钮、内存交接、无危险语法与无 query tabBar 直链', () => {
  const wxml = read('pages/store/store.wxml');
  const wxss = read('pages/store/store.wxss');
  const storeJs = read('pages/store/store.js');
  const nearbyJs = read('pages/nearby/nearby.js');
  const nearbyWxml = read('pages/nearby/nearby.wxml');
  assert.match(wxml, /wx:if="\{\{sameMall\}\}"/);
  assert.match(wxml, /bindtap="openMallGuide"/);
  assert.match(wxml, /逛同商场/);
  assert.match(wxml, /sameMall\.others/);
  assert.match(wxml, /另\{\{sameMall\.others\}\}家/);
  assert.match(wxml, /sameMall\.mall/);
  assert.match(wxss, /\.mall-guide-row/);
  assert.match(wxss, /\.mall-guide-btn/);
  assert.match(storeJs, /\bopenMallGuide\s*\(/);
  assert.match(storeJs, /\bbuildSameMallInfo\s*\(/);
  assert.match(nearbyJs, /\bconsumeMallGuideEntry\s*\(/);
  assert.match(nearbyJs, /\bapplyMallGuideEntry\s*\(/);
  // 内存一次性交接：门店详情与附近页不得通过本地存储读写临时入口
  assert.doesNotMatch(storeJs, /setStorageSync\([^)]*mallGuideEntry/i);
  assert.doesNotMatch(storeJs, /getStorageSync\([^)]*mallGuideEntry/i);
  assert.doesNotMatch(nearbyJs, /setStorageSync\([^)]*mallGuideEntry/i);
  assert.doesNotMatch(nearbyJs, /getStorageSync\([^)]*mallGuideEntry/i);
  assert.match(storeJs, /setPendingMallGuideEntry/);
  assert.match(storeJs, /clearPendingMallGuideEntry/);
  assert.match(nearbyJs, /consumePendingMallGuideEntry/);
  // 除原有 currentCity/searchQuery 外，store/nearby 不得新增其它存储键写入；
  // 旧磁盘键 arkmap:mallGuideEntry 从未在真实版本发布，源码与模板都不得访问或清理。
  const storeStorageWrites = (storeJs.match(/wx\.setStorageSync\(([^)]*)\)/g) || []).join('\n');
  assert.doesNotMatch(storeStorageWrites, /mallGuide/i);
  assert.doesNotMatch(storeJs, /arkmap:mallGuideEntry/i, 'store.js 不得引用旧磁盘键');
  assert.doesNotMatch(nearbyJs, /arkmap:mallGuideEntry/i, 'nearby.js 不得引用旧磁盘键');
  const guideLinkJs = read('utils/guide-link.js');
  assert.doesNotMatch(guideLinkJs, /arkmap:mallGuideEntry/i, 'guide-link.js 不得引用旧磁盘键');
  assert.doesNotMatch(guideLinkJs, /clearLegacyMallGuideStorage|MALL_GUIDE_LEGACY_STORAGE_KEY/);
  assert.doesNotMatch(storeJs, /clearLegacyMallGuideStorage/);
  assert.doesNotMatch(nearbyJs, /clearLegacyMallGuideStorage/);
  const nearbyStorageWrites = (nearbyJs.match(/wx\.setStorageSync\(([^)]*)\)/g) || []).join('\n');
  assert.doesNotMatch(nearbyStorageWrites, /mallGuide/i);
  // 禁用可选链/空值合并（小程序基础库兼容）
  for (const [name, text] of [
    ['store.wxml', wxml],
    ['store.js', storeJs],
    ['nearby.js', nearbyJs],
    ['nearby.wxml', nearbyWxml],
  ]) {
    assert.ok(!/\?\./.test(text) && !/\?\?/.test(text), name + ' 禁止可选链/空值合并');
  }
  // 入口跳转不得拼接 query（switchTab 不支持 query）
  const switchLines = storeJs.match(/wx\.switchTab\(\{[\s\S]*?\}\);/g) || [];
  for (const block of switchLines) {
    assert.doesNotMatch(block, /\?view=|&\w+=|route=/, 'switchTab 不允许拼接 query');
  }
  // 导览链接仅包含 view/city/mall
  const guide = guideLink.buildMallGuidePath('beijing', '北京荟聚中心');
  assert.equal(guide.ok, true);
  const query = guide.path.split('?')[1].split('&').map((part) => part.split('=')[0]);
  assert.deepEqual(query.slice().sort(), ['city', 'mall', 'view']);
  // 页面源码不硬编码具体门店 ID（测试均按快照动态推导）
  assert.doesNotMatch(storeJs, /store-[a-z]{2}-\d+/);
  assert.doesNotMatch(nearbyJs, /store-[a-z]{2}-\d+/);
});
