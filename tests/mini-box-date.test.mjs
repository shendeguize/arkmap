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
const national = require('../miniprogram/utils/national.js');
const scope = require('../miniprogram/utils/record-scope.js');
const JS = fs.readFileSync(path.join(MINI, 'pages/search/search.js'), 'utf8');
const WXML = fs.readFileSync(path.join(MINI, 'pages/search/search.wxml'), 'utf8');
const WXSS = fs.readFileSync(path.join(MINI, 'pages/search/search.wxss'), 'utf8');
const WXML_ACTIVE = WXML.replace(/<!--[\s\S]*?-->/g, '');

function allData() {
  const stores = national.allStores();
  const boxes = national.boxes();
  const observations = [];
  for (const city of national.listCities()) {
    const pkg = national.city(city.id).cityPkg;
    if (pkg && Array.isArray(pkg.observations)) observations.push(...pkg.observations);
  }
  return { stores, boxes, observations };
}

const DATA = allData();

function boxByNo(boxNo) {
  const box = DATA.boxes.find((b) => b.box_no === boxNo);
  assert.ok(box, '当前目录应包含盒号 ' + boxNo);
  return box;
}

function previewMock() {
  const mock = createWxMock({});
  mock.wx.getDeviceInfo = () => ({ platform: 'devtools' });
  return mock;
}

async function loadSearch(city, scopeName, mode, query) {
  const loaded = loadPage('pages/search/search.js', {
    wxMock: previewMock(),
    appData: { city },
    config: { dataBaseUrl: '' },
  });
  loaded.page.onLoad();
  await flush(4);
  loaded.page.setData({ scope: scopeName, mode, query }, () => loaded.page.runSearch());
  return loaded;
}

function latestDateInSource(storeId, boxId) {
  // 独立从原始公开数据（含 data/observations 与城市包）取本店该盒号最新有效日期，不依赖被测函数。
  const entries = [];
  const obsDir = path.join(ROOT, 'data/observations');
  for (const name of fs.readdirSync(obsDir)) {
    if (!name.endsWith('.json')) continue;
    const obs = JSON.parse(fs.readFileSync(path.join(obsDir, name), 'utf8'));
    if (obs.store_id === storeId && Array.isArray(obs.box_ids) && obs.box_ids.includes(boxId)) {
      entries.push(obs);
    }
  }
  const store = DATA.stores.find((s) => s.id === storeId);
  const branch = scope.branchObservations(store, entries);
  let latest = '';
  for (const obs of branch) {
    const date = String(obs.observed_at || '').slice(0, 10);
    if (/^\d{4}-\d{2}-\d{2}$/.test(date) && date <= '2999-12-31' && date > latest) latest = date;
  }
  return latest;
}

test('acceptance: 四个明确单盒查询均显示 sh-051 2026-12-14 与 sh-054 2026-11-08 本店该盒号日期', async () => {
  const box = boxByNo('54.0');
  const expected051 = latestDateInSource('store-sh-051', box.id);
  const expected054 = latestDateInSource('store-sh-054', box.id);
  assert.equal(expected051, '2026-12-14', '源数据 sh-051 的 54.0 最新日期应为 2026-12-14');
  assert.equal(expected054, '2026-11-08', '源数据 sh-054 的 54.0 最新日期应为 2026-11-08');

  for (const scopeName of ['city', 'national']) {
    for (const q of ['54.0 怪奇', '怪奇', '54.0', '明日方舟 54.0']) {
      const { page } = await loadSearch('shanghai', scopeName, 'store', q);
      const byId = Object.fromEntries(page.data.stores.map((s) => [s.id, s]));
      assert.deepEqual(Object.keys(byId).sort(), ['store-sh-051', 'store-sh-054'], scopeName + ' ' + q + ' 命中门店');
      assert.equal(
        byId['store-sh-051'].boxDateText,
        '盒号 54.0 · 分店记录 2026-12-14（非实时库存）',
        scopeName + ' ' + q + ' sh-051 日期文案'
      );
      assert.equal(
        byId['store-sh-054'].boxDateText,
        '盒号 54.0 · 分店记录 2026-11-08（非实时库存）',
        scopeName + ' ' + q + ' sh-054 日期文案'
      );
      for (const store of page.data.stores) {
        assert.doesNotMatch(store.boxDateText, /到货/, '不得使用到货口径');
        assert.equal(store.boxDateText.split('盒号 54.0').length - 1, 1, '单行只出现一次盒号');
        assert.match(store.boxDateText, /非实时库存/, '保留非实时库存提醒');
      }
    }
  }
});

test('acceptance: 52.0、陈、大学路与方舟泛词不误加日期，空态无误导', async () => {
  const noDateQueries = ['56.0', '陈', '大学路', '明日方舟', '方舟', '通行认证', '谷子'];
  for (const q of noDateQueries) {
    const { page } = await loadSearch('shanghai', 'national', 'store', q);
    for (const store of page.data.stores) {
      assert.equal(store.boxDateText || '', '', q + ' 的 ' + store.id + ' 不应带盒号日期');
    }
  }

  // 52.0 门店 0，空态不伪造日期；陈 命中干员空态；泛词不展示日期。
  const empty52 = await loadSearch('shanghai', 'national', 'store', '52.0');
  assert.equal(empty52.page.data.stores.length, 0, '52.0 门店 0');
  assert.equal(empty52.page.data.storeEmpty.kind, 'box-no-record');
  const op = await loadSearch('shanghai', 'national', 'store', '陈');
  assert.equal(op.page.data.stores.length, 0);
  assert.equal(op.page.data.storeEmpty.kind, 'operator-only');
  const univ = await loadSearch('shanghai', 'national', 'store', '大学路');
  assert.deepEqual(univ.page.data.stores.map((s) => s.id), ['store-sh-049']);
  assert.equal(univ.page.data.stores[0].boxDateText, '', '大学路普通店名不添加日期');
});

test('acceptance: 盒号展开分店项显示本店该盒号最新日期，空态无日期', async () => {
  const box = boxByNo('54.0');
  const { page } = await loadSearch('shanghai', 'city', 'box', '54.0');
  assert.equal(page.data.boxes.length, 1);
  page.selectBox({ currentTarget: { dataset: { id: box.id } } });
  const byId = Object.fromEntries(page.data.boxStores.map((s) => [s.id, s]));
  assert.equal(byId['store-sh-051'].boxDateText, '盒号 54.0 · 分店记录 2026-12-14（非实时库存）');
  assert.equal(byId['store-sh-054'].boxDateText, '盒号 54.0 · 分店记录 2026-11-08（非实时库存）');
  for (const store of page.data.boxStores) {
    assert.doesNotMatch(store.boxDateText, /到货/);
    assert.match(store.boxDateText, /非实时库存/);
  }

  const box52 = boxByNo('52.0');
  page.onInput({ detail: { value: '52.0' } });
  page.selectBox({ currentTarget: { dataset: { id: box52.id } } });
  assert.equal(page.data.boxStores.length, 0);
  assert.ok(page.data.selectedBoxEmptyNote.length > 0, '空态仍提示暂无分店记录');
  assert.doesNotMatch(page.data.selectedBoxEmptyNote, /到货/);
});

test('fixture: 同店另盒/无盒更新更晚、品牌公告/旧址/他店/非法与未来日期均不能替代目标盒日期，多条取最新', () => {
  const targetStore = { id: 'store-fx-051', name: '夹具门店', city: 'shanghai', status: 'open' };
  const otherStore = { id: 'store-fx-054', name: '夹具他店', city: 'shanghai', status: 'open' };
  const targetBox = 'box-pass-71';
  const otherBox = 'box-pass-72';
  const obs = [
    // 同店本盒目标记录（多条，取最新）
    { id: 'fx-1', store_id: 'store-fx-051', box_ids: [targetBox], observed_at: '2026-10-01' },
    { id: 'fx-2', store_id: 'store-fx-051', box_ids: [targetBox], observed_at: '2026-11-20' },
    // 同店另盒更新更晚
    { id: 'fx-3', store_id: 'store-fx-051', box_ids: [otherBox], observed_at: '2026-12-25' },
    // 同店无盒号记录更新更晚
    { id: 'fx-4', store_id: 'store-fx-051', box_ids: [], observed_at: '2026-12-28' },
    // 他店同盒更新更晚
    { id: 'fx-5', store_id: 'store-fx-054', box_ids: [targetBox], observed_at: '2026-12-30' },
    // 非法日期与未来日期
    { id: 'fx-6', store_id: 'store-fx-051', box_ids: [targetBox], observed_at: '2026-02-30' },
    { id: 'fx-7', store_id: 'store-fx-051', box_ids: [targetBox], observed_at: 'bad-date' },
    { id: 'fx-8', store_id: 'store-fx-051', box_ids: [targetBox], observed_at: '2999-01-01' },
    // 缺失日期
    { id: 'fx-9', store_id: 'store-fx-051', box_ids: [targetBox] },
    // 品牌公告引用本盒（受控元数据：obs-sh-013，仅 store-sh-001 / 2026-08-29 / 指定来源受控命中）
    {
      id: 'obs-sh-013',
      store_id: 'store-fx-051',
      box_ids: [targetBox],
      observed_at: '2026-08-29',
      source_type: 'official_account',
      source_url: 'https://www.sina.cn/news/detail/5337193763833605.html',
    },
  ];
  // 品牌公告判定要求 store_id 为 store-sh-001，因此用真实受控店 ID 再测一次。
  const brandObs = obs[obs.length - 1];
  brandObs.store_id = 'store-sh-001';
  const brandStore = DATA.stores.find((s) => s.id === 'store-sh-001');
  assert.ok(brandStore, '真实数据应包含 store-sh-001');

  assert.equal(scope.isBrandAnnouncement(brandObs), true, '夹具品牌公告受控命中');
  assert.equal(scope.latestBoxObservedAt(brandStore, targetBox, [brandObs]), '', '品牌公告不替代目标盒日期');
  // 同店真实记录与品牌公告并存时，只取真实记录日期。
  const realWithBrand = [
    brandObs,
    { id: 'fx-real', store_id: 'store-sh-001', box_ids: [targetBox], observed_at: '2026-09-05' },
  ];
  assert.equal(
    scope.latestBoxObservedAt(brandStore, targetBox, realWithBrand),
    '2026-09-05',
    '品牌公告更新字段不参与，仍取真实分店记录'
  );

  assert.equal(
    scope.latestBoxObservedAt(targetStore, targetBox, obs),
    '2026-11-20',
    '只取本店该盒号有效记录中的最新，排除另盒/无盒/他店/非法/未来/缺日期'
  );

  // 旧址历史记录（store-sh-049 受控迁址新址）：2025-05-01 前记录不得计入。
  const relocated = DATA.stores.find((s) => s.id === 'store-sh-049');
  assert.ok(relocated, '真实数据应包含受控迁址门店');
  const legacyObs = {
    id: 'fx-legacy',
    store_id: 'store-sh-049',
    box_ids: [targetBox],
    observed_at: '2025-04-30',
  };
  const currentObs = {
    id: 'fx-current',
    store_id: 'store-sh-049',
    box_ids: [targetBox],
    observed_at: '2025-06-10',
  };
  assert.equal(scope.isLegacyObservation(relocated, legacyObs), true);
  assert.equal(scope.latestBoxObservedAt(relocated, targetBox, [legacyObs]), '', '旧址历史不替代目标盒日期');
  assert.equal(scope.latestBoxObservedAt(relocated, targetBox, [legacyObs, currentObs]), '2025-06-10');

  // 无证据返回空串，不编造；带时间的 ISO 合法值截断为日期。
  assert.equal(scope.latestBoxObservedAt(targetStore, targetBox, []), '');
  assert.equal(scope.latestBoxObservedAt(targetStore, '', [obs[1]]), '');
  assert.equal(
    scope.latestBoxObservedAt(targetStore, targetBox, [
      { id: 'fx-iso', store_id: 'store-fx-051', box_ids: [targetBox], observed_at: '2026-09-09T08:00:00Z' },
    ]),
    '2026-09-09'
  );
  // 本店无该盒记录时返回空串，不借用他店日期，也不回退到同店无盒/另盒记录。
  const noRecordStore = { id: 'store-fx-099', name: '夹具无记录门店', city: 'shanghai', status: 'open' };
  assert.equal(scope.latestBoxObservedAt(noRecordStore, targetBox, obs), '', '本店无该盒记录时不借用他店或无关记录日期');
  assert.equal(scope.latestBoxObservedAt(otherStore, targetBox, [obs[4]]), '2026-12-30', '他店自己的盒号日期仅归属他店');
});

test('模板与样式：两类卡片各渲染一次盒号日期，样式兼容 320px 且无新语法/新依赖', () => {
  assert.equal(
    (WXML_ACTIVE.match(/wx:if="\{\{item\.boxDateText\}\}" class="small box-date">\{\{item\.boxDateText\}\}/g) || []).length,
    2,
    '门店检索卡与盒号展开分店项各展示一次盒号日期'
  );
  assert.doesNotMatch(WXML_ACTIVE, /到货/);
  assert.match(WXSS, /\.box-date\s*\{[^}]*margin-top:\s*4rpx;/);
  assert.match(WXSS, /\.box-date\s*\{[^}]*overflow-wrap:\s*anywhere;/);
  assert.match(WXSS, /\.box-date\s*\{[^}]*word-break:\s*break-word;/);
  for (const src of [JS, fs.readFileSync(path.join(MINI, 'utils/record-scope.js'), 'utf8')]) {
    assert.doesNotMatch(src, /\?\.|\.\?\./, '不得使用可选链');
    assert.doesNotMatch(src, /\?\?/, '不得使用空值合并');
  }
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.deepEqual(Object.keys(pkg.dependencies).sort(), ['ajv', 'ajv-formats'], '不得新增依赖');
});

test('可见性：命中盒号日期时全店计数行与盒号日期行在两处卡片均互斥', async () => {
  // 普通搜索：54.0 命中盒号日期，原 evidenceText（全店计数 2 条/1 条）保留但模板隐藏。
  for (const scopeName of ['city', 'national']) {
    const { page } = await loadSearch('shanghai', scopeName, 'store', '54.0');
    const byId = Object.fromEntries(page.data.stores.map((s) => [s.id, s]));
    assert.match(byId['store-sh-051'].evidenceText, /分店记录：2 条/, '全店计数数据字段保留');
    assert.match(byId['store-sh-051'].boxDateText, /盒号 54\.0 · 分店记录 2026-12-14（非实时库存）/);
    assert.doesNotMatch(byId['store-sh-051'].boxDateText, /分店记录：2 条；|分店记录：2 条（/, '盒号日期行不出现全店计数');
    assert.equal(byId['store-sh-051'].relocationText, '', '非迁址门店无迁址提示');
    for (const store of page.data.stores) {
      assert.ok(store.boxDateText);
      assert.ok(store.evidenceText);
      // 可见行互斥：箱号行出现时计数行隐藏，仅日期行可见。
      if (store.boxDateText) {
        assert.ok(!store.relocationText || /迁至/.test(store.relocationText));
      }
    }
  }

  // 盒号展开：两处模板使用同一互斥规则。
  const box = boxByNo('54.0');
  const { page } = await loadSearch('shanghai', 'city', 'box', '54.0');
  page.selectBox({ currentTarget: { dataset: { id: box.id } } });
  const byId = Object.fromEntries(page.data.boxStores.map((s) => [s.id, s]));
  assert.match(byId['store-sh-051'].boxDateText, /盒号 54\.0 · 分店记录 2026-12-14（非实时库存）/);
  assert.match(byId['store-sh-051'].evidenceText, /分店记录：2 条/);
  assert.match(byId['store-sh-054'].evidenceText, /分店记录：1 条/);

  // 普通搜索未命中盒号日期：原计数与迁址提示保留（大学路 = 迁址门店 sh-049）。
  const plain = await loadSearch('shanghai', 'city', 'store', '大学路');
  assert.deepEqual(plain.page.data.stores.map((s) => s.id), ['store-sh-049']);
  const sh049 = plain.page.data.stores[0];
  assert.equal(sh049.boxDateText, '');
  assert.match(sh049.evidenceText, /分店记录：暂无/);
  assert.match(sh049.evidenceText, /迁至/);
  assert.match(sh049.evidenceText, /旧址历史不计入/);
});

test('迁址门店同时命中盒号日期时，盒号日期行保留迁址独立提示', async () => {
  const { page } = await loadSearch('shanghai', 'city', 'store', '54.0');
  page.cityObservations = (page.cityObservations || []).concat([
    { id: 'fx-reloc-box', store_id: 'store-sh-049', box_ids: ['box-pass-54'], observed_at: '2026-12-20' },
  ]);
  page.runSearch();
  const byId = Object.fromEntries(page.data.stores.map((s) => [s.id, s]));
  const sh049 = byId['store-sh-049'];
  assert.ok(sh049, '迁址门店 54.0 应命中');
  assert.equal(sh049.boxDateText, '盒号 54.0 · 分店记录 2026-12-20（非实时库存）');
  assert.match(sh049.relocationText, /旧址已由.*迁至.*旧址历史不计入/);
  assert.match(sh049.relocationText, /非实时库存/);
  assert.doesNotMatch(sh049.relocationText, /分店记录：暂?无?\s*条?/, '迁址提示不携带全店计数');
  assert.match(sh049.evidenceText, /分店记录：/, '原证据字段保留');
});

test('模板：命中 boxDateText 时隐藏证据行，并保留迁址独立提示行（两处卡片）', () => {
  const storeStart = WXML_ACTIVE.indexOf('class="card store-card');
  const boxStart = WXML_ACTIVE.indexOf('class="box-store"');
  assert.ok(storeStart > 0 && boxStart > storeStart, '两处卡片模板应存在');
  const storeCard = WXML_ACTIVE.slice(storeStart, WXML_ACTIVE.indexOf('<block wx:else>', storeStart));
  const boxCard = WXML_ACTIVE.slice(boxStart);
  for (const [name, card] of [['门店卡', storeCard], ['盒号展开卡', boxCard]]) {
    assert.match(card, /wx:if="\{\{item\.boxDateText\}\}" class="small box-date">\{\{item\.boxDateText\}\}/, name + ' 保留盒号日期行');
    assert.match(card, /hidden="\{\{item\.boxDateText\}\}"\s+wx:if="\{\{item\.evidenceText\}\}" class="small store-evidence">\{\{item\.evidenceText\}\}/, name + ' 计数行在命中日期时隐藏');
    assert.match(card, /wx:if="\{\{item\.boxDateText && item\.relocationText\}\}"\s+class="small store-relocation">\{\{item\.relocationText\}\}/, name + ' 保留迁址独立提示');
  }
});

test('时区与格式：按北京时间（UTC+8）计日，严格校验完整日期或标准 ISO 时间戳', () => {
  const store = { id: 'store-fx-tz', name: '时区夹具店', city: 'shanghai', status: 'open' };
  const boxId = 'box-pass-71';
  function one(value, now) {
    return scope.latestBoxObservedAt(store, boxId, [
      { id: 'tz-1', store_id: 'store-fx-tz', box_ids: [boxId], observed_at: value },
    ], now);
  }

  // 2026-12-31T16:30Z 即北京时间 2027-01-01 00:30；当天（now=16:30Z）日期可见。
  assert.equal(one('2026-12-31T16:30:00Z', '2026-12-31T16:30:00Z'), '2027-01-01');
  assert.equal(one('2026-12-31T16:30:00Z', new Date('2026-12-31T16:30:00Z')), '2027-01-01');
  assert.equal(one('2026-12-31T16:30:00Z', Date.parse('2026-12-31T16:30:00Z')), '2027-01-01');
  // 未来日期按北京时间判断：15:59:59Z 仍为北京 2026-12-31 23:59:59，2027-01-01 不可见。
  assert.equal(one('2026-12-31T16:30:00Z', '2026-12-31T15:59:59Z'), '');
  // 北京已过零点，UTC 仍在旧日：now=16:30Z 时北京“今天”为 2027-01-01，2027-01-01 可见、2027-01-02 不可见。
  assert.equal(one('2027-01-01', '2026-12-31T16:30:00Z'), '2027-01-01');
  assert.equal(one('2027-01-02', '2026-12-31T16:30:00Z'), '');
  // 带偏移的标准 ISO 时间戳按绝对时刻换算为北京时间自然日。
  assert.equal(one('2026-12-31T23:30:00-01:00', '2027-01-01T12:00:00Z'), '2027-01-01');
  assert.equal(one('2027-01-01T00:30:00+08:00', '2027-01-01T12:00:00Z'), '2027-01-01');
  assert.equal(one('2026-12-31T15:59:59.999Z', '2027-01-01T12:00:00Z'), '2026-12-31');
  assert.equal(one('2026-12-31T16:00:00.000Z', '2027-01-01T12:00:00Z'), '2027-01-01');
  assert.equal(one('2027-01-01T00:00:00+08:00', '2027-01-01T12:00:00Z'), '2027-01-01');

  // 非法后缀/截断/非标准格式一律拒绝。
  for (const bad of [
    '2026-12-14abc',
    '2026-12-14 10:00:00',
    '2026-12-14T',
    '2026-12-14T10:00:00',
    '2026-12-14T10:00:00+0800',
    '2026-12-14T10:00:00+08',
    '2026-12-14T25:00:00Z',
    '2026-12-14T10:60:00Z',
    '2026-12-14T10:00:60Z',
    '2026-12-14T10:00:00+15:00',
    '2026-02-30',
    '2026-13-01',
    '2026-00-10',
    '2026-1-1',
    '20261214',
    ' 2026-12-14T10:00:00Z extra',
  ]) {
    assert.equal(one(bad, '2027-01-01T12:00:00Z'), '', '应拒绝非法日期格式: ' + bad);
  }
});
