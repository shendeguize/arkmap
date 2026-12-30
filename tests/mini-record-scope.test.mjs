import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const scope = require('../miniprogram/utils/record-scope.js');

const REAL_CITY = JSON.parse(fs.readFileSync(path.join(ROOT, 'miniprogram/data/cities/shanghai.json'), 'utf8'));
const REAL_CATALOG = JSON.parse(fs.readFileSync(path.join(ROOT, 'miniprogram/data/catalog/boxes.json'), 'utf8'));
const REAL_MANIFEST = JSON.parse(fs.readFileSync(path.join(ROOT, 'miniprogram/data/manifest.json'), 'utf8'));
const GUIDE_SOURCE = fs.readFileSync(path.join(ROOT, 'review/guide-data.js'), 'utf8');

const BOXES = REAL_CATALOG.boxes;
const STORES = REAL_CITY.stores;
const OBSERVATIONS = REAL_CITY.observations;

const BASE = 'https://example.test/arkmap/review/';
const DATA_BASE = 'https://example.test/arkmap/review/map-data/';

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

function makeStorage() {
  const map = new Map();
  return {
    getItem: (key) => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => map.set(key, String(value)),
    removeItem: (key) => map.delete(key),
  };
}

function loadGuide() {
  const routes = {
    'manifest.json': REAL_MANIFEST,
    'cities/shanghai.json': REAL_CITY,
    'catalog/boxes.json': REAL_CATALOG,
  };
  const storage = makeStorage();
  const fetchImpl = (url) => {
    const rel = url.startsWith(DATA_BASE) ? url.slice(DATA_BASE.length) : url;
    const route = Object.prototype.hasOwnProperty.call(routes, rel) ? routes[rel] : undefined;
    if (route === undefined) return Promise.reject(new Error('offline'));
    return Promise.resolve({ ok: true, status: 200, json: async () => clone(route) });
  };
  const window = {
    document: { baseURI: BASE },
    localStorage: storage,
    ARKMAP_GUIDE_TIMEOUT_MS: 120,
    ARKMAP_GUIDE_OPTIONAL_GRACE_MS: 15,
  };
  const run = new Function(
    'window', 'document', 'localStorage', 'fetch', 'URL', 'AbortController', 'setTimeout', 'clearTimeout',
    GUIDE_SOURCE
  );
  run(window, window.document, storage, fetchImpl, URL, AbortController, setTimeout, clearTimeout);
  return window.ArkData;
}

const RELOCATED_049 = STORES.find((store) => store.id === 'store-sh-049');
const OLD_049_STALE = {
  id: 'store-sh-049',
  name: 'Animate（大学路店）',
  city: 'shanghai',
  city_name: '上海',
  mall: '大学路',
  floor: '待确认',
  address: '上海市杨浦区大学路（具体门牌待确认）',
  status: 'open',
  last_verified_at: '2026-12-26',
  product_types: ['official_goods'],
};

function derivedBranchBoxStoreIds(boxId) {
  const ids = new Set();
  for (const store of STORES) {
    if ((store.box_ids || []).includes(boxId)) ids.add(store.id);
    if (scope.branchObservations(store, OBSERVATIONS).some((obs) => (obs.box_ids || []).includes(boxId))) {
      ids.add(store.id);
    }
  }
  return STORES.filter((store) => ids.has(store.id)).map((store) => store.id);
}

test('模块契约：离线 require、导出纯函数且不依赖浏览器/小程序全局', () => {
  for (const name of [
    'isBrandAnnouncement',
    'relocation',
    'isLegacyObservation',
    'isStaleRelocationStore',
    'branchObservations',
    'searchStores',
    'searchBoxes',
    'isBoxQuery',
  ]) {
    assert.equal(typeof scope[name], 'function', name + ' 应为函数');
  }
  assert.equal(typeof globalThis.window, 'undefined');
  assert.equal(typeof globalThis.wx, 'undefined');
  assert.equal(typeof globalThis.fetch, 'function', 'Node 自带 fetch 不应被模块调用');
  assert.equal(scope.isBrandAnnouncement(null), false);
  assert.equal(scope.isBrandAnnouncement('obs-sh-013'), false);
  assert.equal(scope.relocation(null), null);
  assert.equal(scope.isLegacyObservation(null, null), false);
  assert.equal(scope.isStaleRelocationStore(null), false);
  assert.deepEqual(scope.branchObservations(null, OBSERVATIONS), []);
  assert.deepEqual(scope.branchObservations(STORES[0], null), []);
  assert.deepEqual(scope.searchStores(null, BOXES, OBSERVATIONS, '54.0'), []);
  assert.deepEqual(scope.searchBoxes(null, '54.0'), []);
  assert.equal(scope.isBoxQuery(''), false);
  assert.equal(scope.isBoxQuery(null), false);
});

test('品牌公告受控判定：仅 013~016 同店同日同来源同类型，篡改与真实记录不命中，与上游一致', () => {
  const ArkData = loadGuide();
  const byId = new Map(OBSERVATIONS.map((obs) => [obs.id, obs]));
  const brandIds = ['obs-sh-013', 'obs-sh-014', 'obs-sh-015', 'obs-sh-016'];
  assert.equal(brandIds.length, 4);
  for (const id of brandIds) {
    const obs = byId.get(id);
    assert.ok(obs, '真实数据应包含品牌公告样本 ' + id);
    assert.equal(scope.isBrandAnnouncement(obs), true, id);
    assert.equal(scope.isBrandAnnouncement(obs), ArkData.isBrandAnnouncement(obs), '与上游一致：' + id);
  }
  for (const id of ['obs-sh-018', 'obs-sh-020', 'obs-sh-001', 'obs-sh-010']) {
    const obs = byId.get(id);
    assert.equal(scope.isBrandAnnouncement(obs), false, id + ' 不得判为品牌公告');
    assert.equal(scope.isBrandAnnouncement(obs), ArkData.isBrandAnnouncement(obs), '与上游一致：' + id);
  }
  for (const obs of OBSERVATIONS) {
    assert.equal(scope.isBrandAnnouncement(obs), ArkData.isBrandAnnouncement(obs), '全量一致：' + obs.id);
  }
  const base = clone(byId.get('obs-sh-013'));
  const tampered = [
    { ...base, id: 'obs-sh-999' },
    { ...base, store_id: 'store-sh-028' },
    { ...base, observed_at: '2026-08-30' },
    { ...base, source_url: 'https://example.test/other' },
    { ...base, source_type: 'web_note' },
  ];
  for (const obs of tampered) {
    assert.equal(scope.isBrandAnnouncement(obs), false, JSON.stringify([obs.id, obs.store_id, obs.observed_at, obs.source_type]));
    assert.equal(scope.isBrandAnnouncement(obs), ArkData.isBrandAnnouncement(obs));
  }
});

test('迁址元数据：store-sh-049 匹配受控新址才生效，日期与字段不匹配完全失效', () => {
  const ArkData = loadGuide();
  const rel = scope.relocation(RELOCATED_049);
  assert.ok(rel);
  assert.equal(rel.storeId, 'store-sh-049');
  assert.equal(rel.movedOn, '2025-05-01');
  assert.equal(rel.fromLabel, '大学路旧店');
  assert.equal(rel.oldAddress, '上海市杨浦区大学路288号');
  assert.equal(rel.toMall, '百联ZX造趣场');
  assert.equal(rel.toFloor, '1F');
  assert.equal(rel.sourceUrl, undefined);
  assert.match(rel.notice, /2025-05-01 迁至五角场/);
  assert.match(rel.notice, /历史目击仅限旧址/);
  assert.deepEqual(rel, ArkData.relocation(RELOCATED_049), '与上游返回字段一致');

  const unmoved = STORES.find((store) => store.id === 'store-sh-048');
  assert.equal(scope.relocation(unmoved), null);
  const mismatches = [
    { ...RELOCATED_049, id: 'store-sh-047' },
    { ...RELOCATED_049, mall: '其他商场' },
    { ...RELOCATED_049, floor: '2F' },
    { ...RELOCATED_049, address: '上海市杨浦区四平路2500号' },
    { ...RELOCATED_049, city: 'beijing' },
    { ...RELOCATED_049, status: 'moved' },
    { ...RELOCATED_049, last_verified_at: '2025-04-30' },
    { ...RELOCATED_049, last_verified_at: '2025-02-30' },
    { ...RELOCATED_049, last_verified_at: '' },
  ];
  for (const bad of mismatches) {
    assert.equal(scope.relocation(bad), null, JSON.stringify([bad.id, bad.mall, bad.floor, bad.status, bad.last_verified_at]));
    assert.equal(scope.relocation(bad), ArkData.relocation(bad));
  }
  assert.ok(scope.relocation({ ...RELOCATED_049, last_verified_at: '2025-05-01' }), '迁址当日生效');
  for (const store of STORES) {
    assert.deepEqual(scope.relocation(store) ? scope.relocation(store).movedOn : null, ArkData.relocation(store) ? ArkData.relocation(store).movedOn : null, '全量一致：' + store.id);
  }
});

test('旧址目击与失效旧址缓存判定：边界严格，不误杀现址或其他店', () => {
  const ArkData = loadGuide();
  const legacyObs = { id: 'obs-sh-010', store_id: 'store-sh-049', observed_at: '2024-09-12', box_ids: [] };
  assert.equal(scope.isLegacyObservation(RELOCATED_049, legacyObs), true);
  assert.equal(scope.isLegacyObservation(RELOCATED_049, { ...legacyObs, observed_at: '2025-04-30' }), true);
  assert.equal(scope.isLegacyObservation(RELOCATED_049, { ...legacyObs, observed_at: '2025-05-01' }), false);
  assert.equal(scope.isLegacyObservation(RELOCATED_049, { ...legacyObs, store_id: 'store-sh-048' }), false);
  assert.equal(scope.isLegacyObservation({ ...RELOCATED_049, mall: '其他商场' }, legacyObs), false);
  assert.equal(scope.isLegacyObservation(RELOCATED_049, { ...legacyObs, observed_at: 'bad-date' }), false);
  const realLegacy = OBSERVATIONS.find((obs) => obs.id === 'obs-sh-010');
  assert.equal(scope.isLegacyObservation(RELOCATED_049, realLegacy), true);
  for (const store of STORES) {
    for (const obs of OBSERVATIONS) {
      assert.equal(scope.isLegacyObservation(store, obs), ArkData.isLegacyObservation(store, obs), store.id + '/' + obs.id);
    }
  }

  assert.equal(scope.isStaleRelocationStore(OLD_049_STALE), true);
  assert.equal(scope.isStaleRelocationStore(RELOCATED_049), false);
  assert.equal(scope.isStaleRelocationStore({ ...OLD_049_STALE, id: 'store-sh-050' }), false);
  assert.equal(scope.isStaleRelocationStore({ ...OLD_049_STALE, city: 'beijing' }), false);
  assert.equal(scope.isStaleRelocationStore({ ...OLD_049_STALE, name: '某新店', mall: '其他商场', address: '上海市杨浦区某路1号' }), false);
  assert.equal(scope.isStaleRelocationStore({ ...OLD_049_STALE, mall: '其他', address: '其他' }), true, '仅旧名命中');
  assert.equal(scope.isStaleRelocationStore({ ...OLD_049_STALE, name: '其他店', address: '其他' }), true, '仅旧商场命中');
  assert.equal(scope.isStaleRelocationStore({ ...OLD_049_STALE, name: '其他店', mall: '其他' }), true, '仅旧路地址命中');
  assert.equal(scope.isStaleRelocationStore({ ...OLD_049_STALE, name: 'Animate 上海五角场（百联ZX造趣场店）', mall: '百联ZX造趣场', address: '上海市杨浦区四平路2500号百联ZX造趣场1F', status: 'closed' }), false);
  for (const store of STORES) {
    assert.equal(scope.isStaleRelocationStore(store), ArkData.isStaleRelocationStore(store), '全量一致：' + store.id);
  }
  assert.equal(scope.isStaleRelocationStore(OLD_049_STALE), ArkData.isStaleRelocationStore(OLD_049_STALE));
});

test('branchObservations：仅本店真实分店级记录，排除品牌公告与仅旧址，不误排其他真实记录', () => {
  const storeById = new Map(STORES.map((store) => [store.id, store]));
  const brandIds = new Set(OBSERVATIONS.filter((obs) => scope.isBrandAnnouncement(obs)).map((obs) => obs.id));
  const expected = (store) =>
    OBSERVATIONS.filter(
      (obs) => obs.store_id === store.id && !brandIds.has(obs.id) && !scope.isLegacyObservation(store, obs)
    );

  for (const store of STORES) {
    const result = scope.branchObservations(store, OBSERVATIONS);
    assert.deepEqual(result.map((obs) => obs.id), expected(store).map((obs) => obs.id), '全量一致：' + store.id);
    assert.ok(result.every((obs) => obs.store_id === store.id), '不得跨店');
    assert.ok(result.every((obs) => !scope.isBrandAnnouncement(obs)), '不得含品牌公告');
    assert.ok(result.every((obs) => !scope.isLegacyObservation(store, obs)), '不得含仅旧址');
    assert.ok(result.every((obs, i) => obs === expected(store)[i]), '返回原记录对象并保持顺序');
  }

  // 仅品牌公告的分店：明确零条分店记录，不把品牌公告充数。
  for (const id of ['store-sh-028', 'store-sh-042']) {
    const store = storeById.get(id);
    assert.deepEqual(scope.branchObservations(store, OBSERVATIONS), [], id + ' 仅有品牌公告，应为零条分店记录');
  }
  assert.deepEqual(scope.branchObservations(storeById.get('store-sh-048'), OBSERVATIONS).map((obs) => obs.id), ['obs-sh-009'], '048 保留真实记录、排除品牌公告 015');
  assert.deepEqual(scope.branchObservations(storeById.get('store-sh-001'), OBSERVATIONS).map((obs) => obs.id), ['obs-sh-001'], '001 保留真实记录、排除品牌公告 013');
  assert.deepEqual(
    scope.branchObservations(storeById.get('store-sh-051'), OBSERVATIONS).map((obs) => obs.id),
    ['obs-sh-018', 'obs-sh-019'],
    '051 的官方账号分店上新记录不是品牌公告，不得误排'
  );
  assert.deepEqual(scope.branchObservations(storeById.get('store-sh-054'), OBSERVATIONS).map((obs) => obs.id), ['obs-sh-020']);
  assert.deepEqual(scope.branchObservations(storeById.get('store-sh-049'), OBSERVATIONS), [], '049 仅有旧址历史目击，分店真实记录为零；门店本身仍存在');
  assert.ok(RELOCATED_049, '049 现址门店存在且可被迁址元数据识别');

  // 完全无记录的门店与仅有被排除记录的门店均返回空数组（调用方据数组为空区分“零条记录”）。
  const zeroStore = STORES.find((store) => store.observation_count === 0);
  assert.ok(zeroStore, '真实数据应存在零记录门店');
  assert.deepEqual(scope.branchObservations(zeroStore, OBSERVATIONS), []);

  // 合成：品牌公告即使携带盒号也不计入；真实分店记录保留。
  const syntheticStore = { id: 'store-sh-001', city: 'shanghai', product_types: ['official_goods'] };
  const realObs = { id: 'obs-syn-real', store_id: 'store-sh-001', observed_at: '2026-12-01', box_ids: ['box-pass-52'] };
  const brandObs = {
    id: 'obs-sh-013',
    store_id: 'store-sh-001',
    observed_at: '2026-08-29',
    source_type: 'official_account',
    source_url: 'https://www.sina.cn/news/detail/5337193763833605.html',
    box_ids: ['box-pass-52'],
  };
  assert.deepEqual(scope.branchObservations(syntheticStore, [brandObs]).map((obs) => obs.id), []);
  assert.deepEqual(scope.branchObservations(syntheticStore, [realObs, brandObs]).map((obs) => obs.id), ['obs-syn-real']);
  const legacyObs = { id: 'obs-syn-legacy', store_id: 'store-sh-049', observed_at: '2024-09-12', box_ids: [] };
  assert.deepEqual(scope.branchObservations(RELOCATED_049, [legacyObs]), []);
});

test('searchStores：54.0 与商品名组合检索、52.0 不受品牌公告影响、未知/非盒号/跨店条件不误判', async () => {
  const ArkData = loadGuide();
  const data = await ArkData.load();
  const ids = (query) => scope.searchStores(STORES, BOXES, OBSERVATIONS, query).map((store) => store.id);

  assert.ok(scope.isBoxQuery('54.0'));
  const expected54 = derivedBranchBoxStoreIds('box-pass-54');
  assert.ok(expected54.length > 0, '真实数据 54.0 应有真实对应门店');
  assert.deepEqual(ids('54.0'), expected54);
  assert.deepEqual(ids('54.0 怪奇'), expected54, '盒号 + 商品名组合应回查目录并命中真实对应店');
  assert.deepEqual(ids('盒号 54 怪奇'), expected54);
  assert.deepEqual(ids('怪奇梦魇'), expected54, '仅商品名也能经目录命中对应盒号真实门店');
  assert.deepEqual(ids('54'), ids('54.0'));
  assert.deepEqual(ids('盒号：５４'), ids('54.0'));

  // 52.0：真实数据只有四条品牌公告，无分店级真实记录，不得命中任何分店。
  const expected52 = derivedBranchBoxStoreIds('box-pass-52');
  const brand52 = OBSERVATIONS.filter((obs) => scope.isBrandAnnouncement(obs));
  assert.equal(brand52.length, 4, '受控品牌公告应为四条');
  assert.deepEqual(expected52, [], '真实数据 52.0 无分店级证据');
  assert.deepEqual(ids('52.0'), []);
  assert.deepEqual(ids('盒号 52.0'), []);
  assert.deepEqual(ids('通行证 52'), []);
  assert.deepEqual(ids('52.0 怪奇'), [], '其他盒号不得被组合词误命中');

  // 合成正例：品牌公告携带盒号且门店声明同盒号，无真实分店记录时仍不命中；有真实分店记录才保留。
  const brandStore = {
    ...STORES.find((store) => store.id === 'store-sh-001'),
    box_ids: ['box-pass-52'],
  };
  const brandWithBox = {
    id: 'obs-sh-013',
    store_id: 'store-sh-001',
    observed_at: '2026-08-29',
    source_type: 'official_account',
    source_url: 'https://www.sina.cn/news/detail/5337193763833605.html',
    box_ids: ['box-pass-52'],
  };
  assert.deepEqual(scope.searchStores([brandStore], BOXES, [brandWithBox], '52.0'), []);
  assert.deepEqual(
    scope.searchStores(
      [brandStore],
      BOXES,
      [brandWithBox, { id: 'obs-syn-real', store_id: 'store-sh-001', observed_at: '2026-12-01', box_ids: ['box-pass-52'] }],
      '52.0'
    ).map((store) => store.id),
    ['store-sh-001'],
    '同店真实分店盒号记录才保留关联'
  );

  // 旧址历史目击携带盒号也不得作为现址门店的盒号证据。
  const legacyStore = { ...RELOCATED_049, box_ids: ['box-pass-54'] };
  const legacyWithBox = { id: 'obs-syn-old', store_id: 'store-sh-049', observed_at: '2024-09-12', box_ids: ['box-pass-54'] };
  assert.deepEqual(scope.searchStores([legacyStore], BOXES, [legacyWithBox], '54.0'), []);

  // 未知条件、非盒号年份、不存在店/盒号均不匹配。
  assert.deepEqual(ids('54.0 不存在系列'), []);
  assert.deepEqual(ids('99.0'), []);
  assert.deepEqual(ids('不存在xx'), []);
  assert.deepEqual(ids('2026年'), []);
  assert.equal(scope.isBoxQuery('2026年'), false);
  assert.deepEqual(ids('54.0 2026'), []);

  // 无跨店误判：不同门店词不拼接，盒号只关联所属门店。
  assert.deepEqual(ids('百联 新世界城'), []);
  assert.deepEqual(ids('萌购 新世界城'), []);
  const crossA = { id: 'store-a-001', name: '店A', mall: '商场A', floor: '1F', address: 'A路1号', product_types: ['official_goods'], box_ids: ['box-pass-54'] };
  const crossB = { id: 'store-b-001', name: '店B', mall: '商场B', floor: '2F', address: 'B路2号', product_types: ['official_goods'], box_ids: ['box-pass-52'] };
  const crossResult = scope.searchStores([crossA, crossB], BOXES, [], '商场A 店B');
  assert.deepEqual(crossResult, [], '不得跨店拼接不同门店特征');
  assert.deepEqual(scope.searchStores([crossA, crossB], BOXES, [], '54.0').map((store) => store.id), ['store-a-001']);

  // 返回原门店对象数组，保持传入顺序，不改写输入。
  const result = scope.searchStores(STORES, BOXES, OBSERVATIONS, '54.0');
  assert.ok(result.every((store, i) => store === STORES.find((s) => s.id === result[i].id)), '应返回原门店对象');
  assert.deepEqual(result.map((store) => store.id), expected54.filter((id) => STORES.some((store) => store.id === id)));
  const before = JSON.stringify(REAL_CITY);
  scope.searchStores(STORES, BOXES, OBSERVATIONS, '54.0 怪奇');
  assert.equal(JSON.stringify(REAL_CITY), before, '不得修改输入数据');

  // 与上游网页真实数据回归一致。
  for (const query of ['', '   ', '54.0', '54.0 怪奇', '盒号 54 怪奇', '52.0', '盒号 52', '怪奇梦魇', '百联 五角场', '三月兽 百联', 'bailian', 'ＡＩＫＩＢＡ', '通行证', '大学路', '不存在xx']) {
    assert.deepEqual(
      scope.searchStores(STORES, BOXES, OBSERVATIONS, query).map((store) => store.id),
      ArkData.search(data, query).map((store) => store.id),
      '与上游回归一致：' + query
    );
  }
});

test('迁址检索：大学路命中 049 现址，结果指向现址且屏蔽失效旧址缓存', () => {
  const ids = (query, stores = STORES) =>
    scope.searchStores(stores, BOXES, OBSERVATIONS, query).map((store) => store.id);
  const rel = scope.relocation(RELOCATED_049);
  assert.ok(rel);
  for (const query of ['大学路', '大学路旧店', '大学路店', 'Animate（大学路店）', '大学路288号', '百联ZX造趣场', '上海五角场']) {
    const hits = scope.searchStores(STORES, BOXES, OBSERVATIONS, query);
    assert.ok(hits.some((store) => store.id === 'store-sh-049'), query + ' 应命中迁址后现店');
    for (const store of hits) {
      const current = STORES.find((s) => s.id === store.id);
      assert.equal(store, current, '返回原门店对象');
    }
  }
  const hit = scope.searchStores(STORES, BOXES, OBSERVATIONS, '大学路').find((store) => store.id === 'store-sh-049');
  assert.equal(hit.address, RELOCATED_049.address);
  assert.notEqual(hit.address, rel.oldAddress, '结果门店对象为现址，不导航旧址');
  assert.equal(scope.isStaleRelocationStore(hit), false);
  assert.deepEqual(ids('大学路旧店'), ['store-sh-049']);

  // 同路名但无核定规则的记录不被当作迁址旧名命中。
  const oldAddressOnly = { id: 'store-sh-098', city: 'shanghai', name: '大学路某其他店', mall: '大学路', floor: '1F', address: '上海市杨浦区大学路100号', status: 'open', last_verified_at: '2026-12-30' };
  assert.equal(scope.relocation(oldAddressOnly), null);
  assert.deepEqual(ids('大学路旧店', [oldAddressOnly]), []);

  // 失效旧址缓存不得出现在结果或引导去旧址；现址仍命中。
  const mixed = scope.searchStores([OLD_049_STALE, RELOCATED_049], BOXES, OBSERVATIONS, '大学路');
  assert.deepEqual(mixed.map((store) => store.id), ['store-sh-049']);
  assert.equal(mixed[0], RELOCATED_049);
  assert.equal(mixed[0].address, RELOCATED_049.address);
  const withStaleOnly = scope.searchStores([OLD_049_STALE], BOXES, OBSERVATIONS, '大学路');
  assert.deepEqual(withStaleOnly, [], '仅失效旧址缓存时不得返回旧址');
});

test('searchBoxes 与 isBoxQuery：盒号/商品名/系列别名/干员检索及未知条件', async () => {
  const ArkData = loadGuide();
  const data = await ArkData.load();
  const boxIds = (query) => scope.searchBoxes(BOXES, query).map((box) => box.id);

  assert.deepEqual(boxIds('54.0'), ['box-pass-54']);
  assert.deepEqual(boxIds('盒号 52'), ['box-pass-52']);
  assert.deepEqual(boxIds('盒号52.0'), ['box-pass-52']);
  assert.deepEqual(boxIds('怪奇梦魇'), ['box-pass-54']);
  assert.deepEqual(boxIds('54.0 怪奇'), ['box-pass-54']);
  assert.deepEqual(boxIds('通行认证 52'), ['box-pass-52']);
  assert.deepEqual(boxIds('通行证').sort(), BOXES.map((box) => box.id).sort());
  assert.deepEqual(boxIds('拉普兰德'), ['box-pass-44'], '保留现有搜索的干员检索能力');
  assert.deepEqual(boxIds('99.0'), [], '未知盒号不得匹配或杜撰');
  assert.deepEqual(boxIds('54.0 不存在系列'), [], '未知条件不匹配');
  assert.deepEqual(boxIds('2026年'), []);
  assert.deepEqual(scope.searchBoxes([], '54.0'), []);
  const all = scope.searchBoxes(BOXES, '');
  assert.equal(all.length, BOXES.length);
  assert.ok(all.every((box, i) => box === BOXES[i]), '空查询返回原盒号数组');
  assert.ok(scope.searchBoxes(BOXES, '54.0').every((box) => box === BOXES.find((b) => b.id === box.id)));

  assert.equal(scope.isBoxQuery('54.0'), true);
  assert.equal(scope.isBoxQuery('52.0'), true);
  assert.equal(scope.isBoxQuery('盒号 52'), true);
  assert.equal(scope.isBoxQuery('第52弹'), true);
  assert.equal(scope.isBoxQuery('box-pass-52'), true);
  assert.equal(scope.isBoxQuery('2026年'), false);
  assert.equal(scope.isBoxQuery('怪奇'), false);
  assert.equal(scope.isBoxQuery('三月兽'), false);
  assert.equal(scope.isBoxQuery('   '), false);

  for (const query of ['', '54.0', '盒号 52', '怪奇梦魇', '通行认证 52', '通行证', '99.0', '2026年', '54.0 怪奇']) {
    assert.deepEqual(boxIds(query), ArkData.searchBoxes(BOXES, query).map((box) => box.id), '与上游盒号检索一致：' + query);
    assert.equal(scope.isBoxQuery(query), ArkData.isBoxQuery(query), 'isBoxQuery 与上游一致：' + query);
  }
});
