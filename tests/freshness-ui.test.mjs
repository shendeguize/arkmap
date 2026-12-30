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
const ROOT = path.resolve(HERE, '..');
const MINI = path.join(ROOT, 'miniprogram');

const bundled = loadBundled();
const BASE = 'https://cdn.example.test/arkmap';
const EXPECTED_VERIFY_DATES = Object.fromEntries(
  bundled.cities.shanghai.stores.map((s) => [s.id, (s.last_verified_at || '').slice(0, 10)])
);
const EXPECTED_CITY_UPDATED = bundled.cities.shanghai.updated_at.slice(0, 10);
const S50 = bundled.stores['store-sh-050'];

function readWxml(rel) {
  return fs.readFileSync(path.join(MINI, rel), 'utf8');
}

// 远程模式请求桩：允许按需替换城市包门店或门店详情样本
function makeRemoteRequest({ stores = [], detailOverrides = {}, offline = false, delay = 0 } = {}) {
  const manifest = structuredClone(bundled.manifest);
  const catalog = structuredClone(bundled.catalog);
  const city = structuredClone(bundled.cities.shanghai);
  const byId = new Map(stores.map((s) => [s.id, s]));
  city.stores = city.stores.map((s) => (byId.has(s.id) ? { ...s, ...byId.get(s.id) } : s));
  city.store_count = city.stores.length;
  function handler(opts) {
    const respond = () => {
      if (offline) {
        if (opts.fail) opts.fail({ errMsg: 'request:fail offline' });
        return;
      }
      let data;
      if (opts.url.endsWith('/manifest.json')) data = manifest;
      else if (opts.url.endsWith('/cities/shanghai.json')) data = city;
      else if (opts.url.endsWith('/catalog/boxes.json')) data = catalog;
      else if (opts.url.includes('/stores/')) {
        const id = decodeURIComponent(opts.url.split('/stores/')[1].replace('.json', ''));
        data = detailOverrides[id] || structuredClone(bundled.stores[id]);
      }
      if (data === undefined) {
        if (opts.fail) opts.fail({ errMsg: 'request:fail 404' });
        return;
      }
      if (opts.success) opts.success({ statusCode: 200, data });
    };
    if (delay) setTimeout(respond, delay);
    else Promise.resolve().then(respond);
  }
  return handler;
}

test('时效展示：附近页每条门店展示核验日期，缺日期诚实标未知', async () => {
  const mock = createWxMock({});
  const { page } = loadPage('pages/nearby/nearby.js', {
    wxMock: mock,
    config: { dataBaseUrl: '' },
  });
  page.onLoad();
  await flush(3);
  assert.equal(page.data.updatedAt, bundled.manifest.cities.shanghai.updated_at.slice(0, 10));
  assert.ok(page.data.stores.length > 0);
  assert.ok(page.data.stores.every((s) => s.verifyDateText === EXPECTED_VERIFY_DATES[s.id]));

  // 样本：新日期、旧日期、缺失日期
  const remoteMock = createWxMock({
    request: makeRemoteRequest({
      stores: [
        { id: 'store-sh-001', last_verified_at: '2027-01-05' },
        { id: 'store-sh-002', last_verified_at: '2024-09-12' },
        { id: 'store-sh-003', last_verified_at: '' },
      ],
    }),
  });
  const remote = loadPage('pages/nearby/nearby.js', {
    wxMock: remoteMock,
    config: { dataBaseUrl: BASE },
  });
  remote.page.onLoad();
  await flush(5);
  const byId = Object.fromEntries(remote.page.data.stores.map((s) => [s.id, s]));
  assert.equal(byId['store-sh-001'].verifyDateText, '2027-01-05', '新样本日期明确展示');
  assert.equal(byId['store-sh-002'].verifyDateText, '2024-09-12', '旧样本日期原样展示');
  assert.equal(byId['store-sh-003'].verifyDateText, '未知', '缺失日期标未知');
  assert.equal(remote.page.data.source, 'remote');
  assert.equal(remote.page.data.stale, false);
});

test('时效展示：附近页断网回退内置时标记可能过期，历史目击不宣称实时库存', async () => {
  const mock = createWxMock({ request: makeRemoteRequest({ offline: true }) });
  const { page } = loadPage('pages/nearby/nearby.js', {
    wxMock: mock,
    config: { dataBaseUrl: BASE },
  });
  page.onLoad();
  await flush(5);
  assert.equal(page.data.source, 'bundled');
  assert.equal(page.data.stale, true);
  assert.ok(page.data.stores.every((s) => s.verifyDateText));

  const wxml = readWxml('pages/nearby/nearby.wxml');
  assert.match(wxml, /非实时库存/);
  assert.match(wxml, /到店前请先确认/);
  assert.doesNotMatch(wxml, /核验日期|verifyDateText/, '附近列表不再展示核验日期');
  assert.match(wxml, /可能过期/);
  assert.doesNotMatch(wxml, /全部.*历史/);

  const storeWxml = readWxml('pages/store/store.wxml');
  assert.match(storeWxml, /最近核对 \{\{verifyDateText\}\}/, '核验日期在详情展示');
  assert.match(storeWxml, /核验日期 \{\{item\.accessedText\}\}/, '来源核验日期保留在详情');
});

test('时效展示：附近页/搜索页更新时间只展示日期，门店卡不把 8～30 天目击误标为历史', async (t) => {
  // 固定参考时间，避免随真实日期推移使 2026-11-29 / 2026-12-08 目击超过 30 天
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-12-27T12:00:00Z') });
  const mock = createWxMock({});
  const nearby = loadPage('pages/nearby/nearby.js', {
    wxMock: mock,
    config: { dataBaseUrl: '' },
  });
  nearby.page.onLoad();
  await flush(3);
  assert.equal(nearby.page.data.updatedAt, EXPECTED_CITY_UPDATED, '更新时间截取日期，不展示 ISO 时间');
  assert.ok(!/T\d{2}:/.test(nearby.page.data.updatedAt));

  const detail = loadPage('pages/store/store.js', {
    wxMock: createWxMock({}),
    config: { dataBaseUrl: '' },
  });
  detail.page.onLoad({ id: 'store-sh-050' });
  await flush(4);
  // 2026-11-29 与 2026-12-08 在 2026-12-27 仍属“建议先确认”，不应被卡片统一标成历史
  assert.ok(detail.page.data.observations.length > 0);
  assert.ok(
    detail.page.data.observations.every((o) => o.freshnessLabel === '8～30 天，建议先确认'),
    '当前 8～30 天目击不标历史'
  );
  const hist = loadPage('pages/store/store.js', {
    wxMock: createWxMock({}),
    config: { dataBaseUrl: '' },
  });
  hist.page.onLoad({ id: 'store-sh-001' });
  await flush(4);
  assert.ok(
    hist.page.data.observations.filter((o) => o.observedText === '2026-08-29').every((o) =>
      o.freshnessLabel === '超过 30 天，历史信息'
    )
  );

  const search = loadPage('pages/search/search.js', {
    wxMock: mock,
    config: { dataBaseUrl: '' },
  });
  search.page.onLoad();
  await flush(3);
  assert.equal(search.page.data.updatedAt, EXPECTED_CITY_UPDATED);
});

test('时效展示：门店详情区分发布日期/核验日期/最近核对，未知与历史状态如实展示', async () => {
  const mock = createWxMock({});
  const { page } = loadPage('pages/store/store.js', {
    wxMock: mock,
    config: { dataBaseUrl: '' },
  });
  page.onLoad({ id: 'store-sh-050' });
  await flush(4);
  assert.equal(page.data.loading, false);
  assert.equal(page.data.verifyDateText, S50.last_verified_at.slice(0, 10));
  assert.equal(page.data.updatedText, S50.updated_at.slice(0, 10));
  assert.ok(page.data.sources.length > 0);
  for (const src of page.data.sources) {
    assert.match(src.accessedText, /^\d{4}-\d{2}-\d{2}$/, '核验日期明确展示');
    if (src.published_at) assert.equal(src.publishedText, src.published_at.slice(0, 10));
  }
  // 已知样本：store-sh-050 有一条来源缺 published_at，应标未知而非编造
  assert.ok(page.data.sources.some((s) => s.publishedText === '未知'));
  // 8～30 天目击保持“建议先确认”
  assert.ok(page.data.observations.some((o) => o.freshnessLabel === '8～30 天，建议先确认'));
  assert.ok(page.data.observations.every((o) => o.observedText));

  // 历史目击（2024-09-12）保持历史信息
  const hist = loadPage('pages/store/store.js', {
    wxMock: createWxMock({}),
    config: { dataBaseUrl: '' },
  });
  hist.page.onLoad({ id: 'store-sh-001' });
  await flush(4);
  assert.ok(hist.page.data.observations.some((o) => o.observedText === '2024-09-12'));
  assert.ok(
    hist.page.data.observations
      .filter((o) => o.observedText === '2024-09-12')
      .every((o) => o.freshnessLabel === '超过 30 天，历史信息')
  );

  const wxml = readWxml('pages/store/store.wxml');
  assert.match(wxml, /发布日期 \{\{item\.publishedText\}\} · 核验日期 \{\{item\.accessedText\}\}/);
  assert.match(wxml, /最近核对 \{\{verifyDateText\}\}/);
  assert.match(wxml, /目击日期 \{\{item\.observedText\}\}/);
  assert.doesNotMatch(wxml, /\{\{item\.published_at \|\| '日期未知'\}\}/);
});

test('时效展示：门店详情样本覆盖新日期、缺失核验日期与缺失目击日期', async () => {
  const nowDetail = structuredClone(bundled.stores['store-sh-001']);
  nowDetail.last_verified_at = '2027-01-03';
  nowDetail.updated_at = '2027-01-03T08:00:00Z';
  nowDetail.sources = [
    { type: 'player_report', title: '新样本', url: 'https://example.com/new', published_at: '2027-01-02', accessed_at: '2027-01-03' },
    { type: 'web_note', title: '旧样本', url: 'https://example.com/old', published_at: '2024-01-01', accessed_at: '2026-12-26' },
    { type: 'other', title: '缺日期样本', url: 'https://example.com/unknown' },
  ];
  nowDetail.observations = [
    { ...nowDetail.observations[0], id: 'obs-new', observed_at: '2027-01-03', freshness: 'recent' },
    { ...nowDetail.observations[0], id: 'obs-old', observed_at: '2024-01-01', source_url: 'https://example.com/old', source_title: '旧样本' },
    { ...nowDetail.observations[0], id: 'obs-unknown', observed_at: '', source_url: 'https://example.com/today', source_title: '今天?' },
  ];
  const mock = createWxMock({
    request: makeRemoteRequest({ detailOverrides: { 'store-sh-001': nowDetail } }),
  });
  const { page } = loadPage('pages/store/store.js', {
    wxMock: mock,
    config: { dataBaseUrl: BASE },
  });
  page.onLoad({ id: 'store-sh-001' });
  await flush(5);
  assert.equal(page.data.verifyDateText, '2027-01-03');
  assert.equal(page.data.updatedText, '2027-01-03');
  const srcs = Object.fromEntries(page.data.sources.map((s) => [s.title, s]));
  assert.equal(srcs['新样本'].publishedText, '2027-01-02');
  assert.equal(srcs['新样本'].accessedText, '2027-01-03');
  assert.equal(srcs['旧样本'].publishedText, '2024-01-01');
  assert.equal(srcs['缺日期样本'].publishedText, '未知');
  assert.equal(srcs['缺日期样本'].accessedText, '未知');

  const obs = Object.fromEntries(page.data.observations.map((o) => [o.id, o]));
  assert.equal(obs['obs-new'].observedText, '2027-01-03');
  assert.equal(obs['obs-new'].freshnessTone, 'good');
  assert.equal(obs['obs-old'].observedText, '2024-01-01');
  assert.equal(obs['obs-old'].freshnessLabel, '超过 30 天，历史信息');
  assert.equal(obs['obs-old'].freshnessTone, 'warn');
  assert.equal(obs['obs-unknown'].observedText, '未知');
  assert.equal(obs['obs-unknown'].freshnessLabel, '历史信息');
  assert.equal(obs['obs-unknown'].freshnessTone, 'warn');

  // 缺失门店核验日期：标未知，不显示 undefined/null
  const missingDetail = structuredClone(bundled.stores['store-sh-001']);
  missingDetail.last_verified_at = '';
  const mock2 = createWxMock({
    request: makeRemoteRequest({ detailOverrides: { 'store-sh-001': missingDetail } }),
  });
  const p2 = loadPage('pages/store/store.js', { wxMock: mock2, config: { dataBaseUrl: BASE } });
  p2.page.onLoad({ id: 'store-sh-001' });
  await flush(5);
  assert.equal(p2.page.data.verifyDateText, '未知');
  assert.ok(p2.page.data.updatedText);
});

test('时效展示：搜索页与盒号关联门店保留核验日期数据，缓存降级标可能过期，日期仅在详情展示', async () => {
  const mock = createWxMock({});
  const { page } = loadPage('pages/search/search.js', {
    wxMock: mock,
    config: { dataBaseUrl: '' },
  });
  page.onLoad();
  await flush(4);
  assert.equal(page.data.stale, false);
  assert.ok(page.data.stores.every((s) => s.verifyDateText === EXPECTED_VERIFY_DATES[s.id]));
  page.switchMode({ currentTarget: { dataset: { mode: 'box' } } });
  page.onInput({ detail: { value: '54.0' } });
  page.selectBox({ currentTarget: { dataset: { id: 'box-pass-54' } } });
  assert.ok(page.data.boxStores.length > 0);
  assert.ok(page.data.boxStores.every((s) => s.verifyDateText === EXPECTED_VERIFY_DATES[s.id]));

  const remoteMock = createWxMock({
    request: makeRemoteRequest({
      stores: [
        { id: 'store-sh-001', last_verified_at: '2024-01-02' },
        { id: 'store-sh-002', last_verified_at: '' },
      ],
      offline: true,
    }),
  });
  const remote = loadPage('pages/search/search.js', {
    wxMock: remoteMock,
    config: { dataBaseUrl: BASE },
  });
  remote.page.onLoad();
  await flush(5);
  assert.equal(remote.page.data.stale, true, '断网回退应标记 stale');
  const rById = Object.fromEntries(remote.page.data.stores.map((s) => [s.id, s]));
  assert.equal(rById['store-sh-001'].verifyDateText, EXPECTED_VERIFY_DATES['store-sh-001'], '回退内置数据仍显示内置核验日期');

  const remoteOk = createWxMock({
    request: makeRemoteRequest({
      stores: [
        { id: 'store-sh-001', last_verified_at: '2024-01-02T00:00:00Z' },
        { id: 'store-sh-002', last_verified_at: '' },
      ],
    }),
  });
  const ok = loadPage('pages/search/search.js', {
    wxMock: remoteOk,
    config: { dataBaseUrl: BASE },
  });
  ok.page.onLoad();
  await flush(5);
  const oById = Object.fromEntries(ok.page.data.stores.map((s) => [s.id, s]));
  assert.equal(oById['store-sh-001'].verifyDateText, '2024-01-02', '旧样本日期展示');
  assert.equal(oById['store-sh-002'].verifyDateText, '未知', '缺日期标未知');

  const wxml = readWxml('pages/search/search.wxml');
  assert.doesNotMatch(wxml, /核验日期|verifyDateText/, '搜索列表不再展示核验日期');
  assert.match(wxml, /store-meta">\{\{item\.observationText\}\}/, '门店卡仍展示记录数量');
  assert.match(wxml, /\{\{item\.locationText\}\} · \{\{item\.observationText\}\}/, '盒号关联门店仍展示记录数量');
  assert.match(wxml, /可能过期/);
  assert.ok(page.data.stores.every((s) => /条记录|暂无记录/.test(s.observationText)));
  assert.ok(page.data.boxStores.every((s) => /条记录|暂无记录/.test(s.observationText)));
  const storeWxml = readWxml('pages/store/store.wxml');
  assert.match(storeWxml, /最近核对 \{\{verifyDateText\}\}/, '核验日期移至详情');
});
