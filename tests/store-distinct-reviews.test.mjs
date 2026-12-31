import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  analyzeCoverage,
  buildDetailsPayload,
  buildPublicMetrics,
  loadCityConfig,
} from '../scripts/lib/store-coverage.mjs';
import {
  DISTINCT_REVIEWS_RELATIVE_PATH,
  FINGERPRINT_KEYS,
  evaluateDistinctReviews,
  loadDistinctReviewTable,
  storeFingerprint,
} from '../scripts/lib/store-distinct-reviews.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CLI = path.join(ROOT, 'scripts/store-coverage.mjs');
const CITIES = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/cities.json'), 'utf8'));
const NOW = '2027-01-01';

function gzStore(overrides = {}) {
  return {
    id: 'store-gz-014',
    name: 'animate广州',
    city: 'guangzhou',
    city_name: '广州',
    mall: '动漫星城',
    floor: '东区B2F（E2048-2049、2053）',
    address: '广东省广州市越秀区「动漫星城」东区B2F E2048-2049、2053',
    latitude: 23.1258316,
    longitude: 113.2648636,
    coordinate_precision: 'mall',
    status: 'open',
    arknights_level: 'unknown',
    product_types: ['official_goods'],
    verification: 'reviewed',
    last_verified_at: '2026-12-31',
    updated_at: '2026-12-31T00:00:00Z',
    sources: [
      {
        type: 'official_site',
        title: 'animate广州',
        url: 'https://www.animate.co.jp/zh-sc/shop/guangzhou/',
        accessed_at: '2026-12-31',
      },
      {
        type: 'official_site',
        title: '广州的店铺信息',
        url: 'https://www.animate.co.jp/zh-sc/shop/search/area:266/',
        accessed_at: '2026-12-31',
      },
    ],
    notes: '',
    ...overrides,
  };
}

function gzStoreB(overrides = {}) {
  return gzStore({
    id: 'store-gz-024',
    name: 'animate 广州 Gratte 馆',
    floor: '东区负一层（E1107A-A1、ED001-002号商铺）',
    address: '广东省广州市越秀区吉祥路1号动漫星城东区负一层E1107A-A1、ED001-002号商铺',
    sources: [
      {
        type: 'official_site',
        title: 'animate 广州 Gratte 馆',
        url: 'https://www.animate.co.jp/zh-sc/shop/guangzhou02/',
        accessed_at: '2027-01-01',
      },
      {
        type: 'official_site',
        title: '广州的店铺信息',
        url: 'https://www.animate.co.jp/zh-sc/shop/search/area:266/',
        accessed_at: '2027-01-01',
      },
    ],
    last_verified_at: '2027-01-01',
    updated_at: '2027-01-01T00:00:00Z',
    ...overrides,
  });
}

function reviewEntry(a, b, overrides = {}) {
  return {
    id: 'review-gz-animate-014-024',
    city: 'guangzhou',
    mall: '动漫星城',
    stores: [
      { id: a.id, floor: a.floor, address: a.address, fingerprint: storeFingerprint(a) },
      { id: b.id, floor: b.floor, address: b.address, fingerprint: storeFingerprint(b) },
    ],
    evidence: {
      a_detail_url: 'https://www.animate.co.jp/zh-sc/shop/guangzhou/',
      b_detail_url: 'https://www.animate.co.jp/zh-sc/shop/guangzhou02/',
      branch_directory_urls: ['https://www.animate.co.jp/zh-sc/shop/search/area:266/'],
      verified_at: '2027-01-01',
    },
    note: '官方分店目录分列两店，楼层铺位不同，两张官方详情页独立。',
    reviewed_at: '2027-01-01',
    ...overrides,
  };
}

function run(stores, reviews) {
  return analyzeCoverage({
    root: ROOT,
    cities: CITIES,
    stores,
    now: NOW,
    distinctReviewTable: { source: 'inline', reviews, errors: [] },
  });
}

test('空复核表与无复核表结果完全一致：普通同名风险仍报警且不合格', () => {
  const stores = [gzStore(), gzStoreB()];
  // 明确隔离的空表/缺表夹具，避免真实复核表影响结果。
  const emptyRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'distinct-empty-'));
  const missingRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'distinct-missing-'));
  try {
    fs.mkdirSync(path.join(emptyRoot, 'data/reviews'), { recursive: true });
    fs.copyFileSync(path.join(ROOT, 'data/cities.json'), path.join(emptyRoot, 'data/cities.json'));
    fs.writeFileSync(
      path.join(emptyRoot, DISTINCT_REVIEWS_RELATIVE_PATH),
      JSON.stringify({ reviews: [] }, null, 2) + '\n'
    );

    const without = analyzeCoverage({ root: missingRoot, cities: CITIES, stores, now: NOW });
    const withEmpty = run(stores, []);
    assert.equal(without.metrics.find((c) => c.id === 'guangzhou').duplicates, 1);
    assert.equal(without.metrics.find((c) => c.id === 'guangzhou').eligible, 0);
    assert.equal(without.data_duplicate_alerts.length, 1);
    assert.deepEqual(withEmpty.metrics, without.metrics);
    assert.deepEqual(withEmpty.public_metrics, without.public_metrics);
    assert.deepEqual(withEmpty.totals, without.totals);
    assert.deepEqual(withEmpty.data_duplicate_alerts, without.data_duplicate_alerts);
    assert.equal(withEmpty.distinct_reviews.entries.length, 0);

    const table = loadDistinctReviewTable(emptyRoot);
    assert.equal(table.source, DISTINCT_REVIEWS_RELATIVE_PATH);
    assert.deepEqual(table.reviews, []);
    const report = analyzeCoverage({ root: emptyRoot, cities: CITIES, stores, now: NOW });
    const gz = report.metrics.find((c) => c.id === 'guangzhou');
    assert.equal(gz.eligible, 0);
    assert.equal(gz.resolved_duplicate_pairs, 0);
    assert.equal(gz.unresolved_duplicate_pairs, 1);

    const missingTable = loadDistinctReviewTable(missingRoot);
    assert.equal(missingTable.source, 'missing');
    assert.deepEqual(missingTable.reviews, []);
    const missingReport = analyzeCoverage({ root: missingRoot, cities: CITIES, stores, now: NOW });
    assert.equal(missingReport.metrics.find((c) => c.id === 'guangzhou').eligible, 0);
  } finally {
    fs.rmSync(emptyRoot, { recursive: true, force: true });
    fs.rmSync(missingRoot, { recursive: true, force: true });
  }

  // 真实复核表命名了广州 animate 两分店（不写死全库达标总数）。
  const realTable = loadDistinctReviewTable(ROOT);
  assert.equal(realTable.source, DISTINCT_REVIEWS_RELATIVE_PATH);
  assert.ok(realTable.reviews.length >= 1);
  const gzReview = realTable.reviews.find((r) =>
    Array.isArray(r.stores) &&
    r.stores.some((s) => s.id === 'store-gz-014') &&
    r.stores.some((s) => s.id === 'store-gz-024')
  );
  assert.ok(gzReview, '真实复核表应包含 store-gz-014 与 store-gz-024');
  assert.equal(gzReview.city, 'guangzhou');
  for (const ref of gzReview.stores) {
    const store = JSON.parse(fs.readFileSync(path.join(ROOT, `data/stores/${ref.id}.json`), 'utf8'));
    assert.equal(ref.fingerprint, storeFingerprint(store), ref.id);
  }
});

test('已核实同名不同分店：原始告警保留、公开统计可区分、仅这两店解除重复阻碍', () => {
  const stores = [gzStore(), gzStoreB()];
  const reviews = [reviewEntry(stores[0], stores[1])];
  const report = run(stores, reviews);
  const gz = report.metrics.find((c) => c.id === 'guangzhou');
  assert.equal(gz.duplicates, 1);
  assert.equal(gz.resolved_duplicate_pairs, 1);
  assert.equal(gz.unresolved_duplicate_pairs, 0);
  assert.equal(gz.eligible, 2);
  assert.equal(report.totals.resolved_duplicate_pairs, 1);
  assert.equal(report.totals.unresolved_duplicate_pairs, 0);
  assert.equal(report.distinct_reviews.entries[0].status, 'applied');
  assert.equal(report.distinct_reviews.resolved_pairs.length, 1);

  // 原始告警绝不消失：仍保留近名原因，并附带复核审计附注。
  const alert = report.data_duplicate_alerts[0];
  assert.ok(alert.reasons.includes('near_80m_similar_name'));
  assert.equal(report.duplicate_alerts.length, 1);
  assert.equal(report.duplicate_alerts[0].distinct_review.status, 'resolved_distinct');
  assert.equal(report.duplicate_alerts[0].distinct_review.review_id, 'review-gz-animate-014-024');

  const gzStores = report.cities.find((c) => c.city.id === 'guangzhou').stores;
  for (const s of gzStores) {
    assert.equal(s.flags.duplicate, true);
    assert.equal(s.flags.distinct_review, true);
    assert.equal(s.flags.eligible, true);
    assert.equal(s.flags.category, 'trusted');
    assert.ok(!s.flags.reasons.includes('duplicate_alert'));
  }
  // 公开 JSON 契约保持不变（旧 9 字段），摘要文本能看出核实对数。
  const publicMetrics = buildPublicMetrics(report);
  assert.deepEqual(Object.keys(publicMetrics), ['cities', 'totalEligible', 'totalTarget']);
  assert.deepEqual(Object.keys(publicMetrics.cities[0]), [
    'id', 'name', 'target', 'visible', 'eligible', 'pending', 'stale', 'duplicates', 'arknights',
  ]);
  assert.ok(report.summary.includes('resolved_duplicate_pairs=1'));
  assert.ok(report.summary.includes('已查明同名不同分店 resolved=1'));
  assert.equal(buildDetailsPayload(report).distinct_reviews.entries[0].status, 'applied');
});

test('严格失效：门店资料变化（过期指纹）立即回退原逻辑', () => {
  const original = [gzStore(), gzStoreB()];
  const reviews = [reviewEntry(original[0], original[1])];
  const changed = gzStoreB({ last_verified_at: '2026-12-30' });
  assert.notEqual(storeFingerprint(changed), storeFingerprint(original[1]));
  const report = run([original[0], changed], reviews);
  const gz = report.metrics.find((c) => c.id === 'guangzhou');
  assert.equal(gz.resolved_duplicate_pairs, 0);
  assert.equal(gz.unresolved_duplicate_pairs, 1);
  assert.equal(gz.eligible, 0);
  const entry = report.distinct_reviews.entries[0];
  assert.equal(entry.status, 'rejected');
  assert.ok(entry.reasons.includes('store_changed'));
  // 门店不再满足 reviewed/open 同样失效。
  const notReviewed = gzStoreB({ verification: 'community-reported' });
  const report2 = run([original[0], notReviewed], [reviewEntry(original[0], notReviewed)]);
  assert.ok(report2.distinct_reviews.entries[0].reasons.includes('not_reviewed'));
  assert.equal(report2.metrics.find((c) => c.id === 'guangzhou').eligible, 0);
  // 同层同铺（仅改楼层文字使指纹不匹配）也拒绝。
  const sameFloor = gzStoreB({ floor: original[0].floor, address: original[0].address });
  const report3 = run([original[0], sameFloor], [reviewEntry(original[0], sameFloor)]);
  const reasons3 = report3.distinct_reviews.entries[0].reasons;
  assert.ok(reasons3.includes('same_floor'));
  assert.ok(reasons3.includes('same_address'));
  assert.equal(report3.metrics.find((c) => c.id === 'guangzhou').eligible, 0);
});

test('第三店、同店、缺证据与非官方链接均拒绝且不误伤其他告警', () => {
  const a = gzStore();
  const b = gzStoreB();
  const third = gzStoreB({
    id: 'store-gz-025',
    name: 'animate 广州 Gratte 馆 二店',
    sources: [
      { type: 'official_site', title: '同左', url: 'https://www.animate.co.jp/zh-sc/shop/guangzhou02/', accessed_at: '2027-01-01' },
    ],
  });
  const thirdReport = run([a, b, third], [reviewEntry(a, b)]);
  const thirdEntry = thirdReport.distinct_reviews.entries[0];
  assert.equal(thirdEntry.status, 'rejected');
  assert.ok(thirdEntry.reasons.includes('third_store_same_place'));
  assert.equal(thirdReport.metrics.find((c) => c.id === 'guangzhou').resolved_duplicate_pairs, 0);

  // 同一 ID 两次：同店风险。
  const sameReport = run([a, gzStore()], [reviewEntry(a, a)]);
  assert.ok(sameReport.distinct_reviews.entries[0].reasons.includes('same_store_id'));

  // 证据不全：缺详情链接/目录链接/复核说明/日期。
  const missingEvidence = reviewEntry(a, b, {
    evidence: { a_detail_url: '', b_detail_url: '', branch_directory_urls: [], verified_at: 'bad' },
    note: '',
    reviewed_at: 'bad',
  });
  const missingReport = run([a, b], [missingEvidence]);
  const missingReasons = missingReport.distinct_reviews.entries[0].reasons;
  for (const reason of [
    'missing_a_detail_url',
    'missing_b_detail_url',
    'missing_branch_directory_url',
    'invalid_verified_at',
    'missing_note',
    'invalid_reviewed_at',
  ]) {
    assert.ok(missingReasons.includes(reason), reason);
  }
  assert.equal(missingReport.metrics.find((c) => c.id === 'guangzhou').eligible, 0);

  // 详情链接不在该店官方来源中 / 双方共用同一详情链接 / 目录链接非双方共有。
  const notOfficial = reviewEntry(a, b, {
    evidence: {
      a_detail_url: 'https://example.invalid/a',
      b_detail_url: 'https://example.invalid/b',
      branch_directory_urls: ['https://www.animate.co.jp/zh-sc/shop/search/area:266/'],
      verified_at: '2027-01-01',
    },
  });
  const notOfficialReasons = run([a, b], [notOfficial]).distinct_reviews.entries[0].reasons;
  assert.ok(notOfficialReasons.includes('a_detail_url_not_official'));
  assert.ok(notOfficialReasons.includes('b_detail_url_not_official'));
  const sharedDetail = reviewEntry(a, b, {
    evidence: {
      a_detail_url: 'https://www.animate.co.jp/zh-sc/shop/guangzhou/',
      b_detail_url: 'https://www.animate.co.jp/zh-sc/shop/guangzhou/',
      branch_directory_urls: ['https://www.animate.co.jp/zh-sc/shop/search/area:266/'],
      verified_at: '2027-01-01',
    },
  });
  assert.ok(run([a, b], [sharedDetail]).distinct_reviews.entries[0].reasons.includes('detail_urls_not_distinct'));
  const bWithCatalogToo = gzStoreB({
    sources: [
      ...b.sources,
      { type: 'official_site', title: '复用详情页', url: 'https://www.animate.co.jp/zh-sc/shop/guangzhou/', accessed_at: '2027-01-01' },
    ],
  });
  const noCatalog = reviewEntry(a, bWithCatalogToo, {
    evidence: {
      a_detail_url: 'https://www.animate.co.jp/zh-sc/shop/guangzhou/',
      b_detail_url: 'https://www.animate.co.jp/zh-sc/shop/guangzhou02/',
      branch_directory_urls: ['https://www.animate.co.jp/zh-sc/shop/guangzhou/'],
      verified_at: '2027-01-01',
    },
  });
  const noCatalogReasons = run([a, bWithCatalogToo], [noCatalog]).distinct_reviews.entries[0].reasons;
  assert.ok(noCatalogReasons.includes('branch_directory_url_not_independent'));

  // 单次生效不影响其他普通近名告警：第三家同名风险另成对，仍计未解重复。
  const nearbyOther = gzStore({
    id: 'store-gz-026',
    name: 'animate广州',
    mall: '动漫星城',
    floor: '三楼（另一铺位）',
    address: '广东省广州市越秀区动漫星城三楼其他铺位',
  });
  const mixed = run([a, b, nearbyOther], [reviewEntry(a, b)]);
  const gz = mixed.metrics.find((c) => c.id === 'guangzhou');
  assert.equal(gz.resolved_duplicate_pairs, 1);
  assert.ok(gz.unresolved_duplicate_pairs >= 1);
  const otherStore = mixed.cities.find((c) => c.city.id === 'guangzhou').stores.find((s) => s.id === 'store-gz-026');
  assert.equal(otherStore.flags.eligible, false);
  assert.equal(otherStore.flags.distinct_review, false);
});

test('A/B 已解但 A/C 未解：A 仍保留告警并不达标，C 也不误豁免', () => {
  const a = gzStore();
  const b = gzStoreB();
  const c = gzStore({
    id: 'store-gz-027',
    name: 'animate广州',
    mall: '动漫星城',
    floor: '西区负二层（另一铺位）',
    address: '广东省广州市越秀区动漫星城西区负二层其他铺位',
    sources: [
      { type: 'official_site', title: 'animate广州', url: 'https://www.animate.co.jp/zh-sc/shop/guangzhou/', accessed_at: '2027-01-01' },
      { type: 'official_site', title: '广州的店铺信息', url: 'https://www.animate.co.jp/zh-sc/shop/search/area:266/', accessed_at: '2027-01-01' },
    ],
  });
  const report = run([a, b, c], [reviewEntry(a, b)]);
  const gz = report.metrics.find((city) => city.id === 'guangzhou');
  assert.equal(gz.duplicates, 3);
  assert.equal(gz.resolved_duplicate_pairs, 1);
  assert.equal(gz.unresolved_duplicate_pairs, 2);
  assert.equal(gz.eligible, 0);
  const stores = report.cities.find((city) => city.city.id === 'guangzhou').stores;
  for (const id of ['store-gz-014', 'store-gz-024', 'store-gz-027']) {
    const store = stores.find((s) => s.id === id);
    assert.equal(store.flags.eligible, false, id);
    assert.ok(store.flags.reasons.includes('duplicate_alert'), id);
    assert.equal(store.flags.distinct_review, false, id);
  }
  assert.equal(report.data_duplicate_alerts.length, 3);
  const review = report.distinct_reviews.entries[0];
  assert.equal(review.status, 'applied');
});

test('指纹覆盖全部原始字段：notes、coordinate_system 与未知字段变化均令复核失效', () => {
  const a = gzStore();
  const b = gzStoreB();
  assert.ok(FINGERPRINT_KEYS.includes('notes'));
  assert.ok(FINGERPRINT_KEYS.includes('coordinate_system'));
  const base = storeFingerprint(b);
  assert.equal(storeFingerprint({ ...b }), base);
  // 字段顺序无关
  const reordered = Object.fromEntries(Object.entries(b).reverse());
  assert.equal(storeFingerprint(reordered), base);
  // notes 修改
  const notesChanged = gzStoreB({ notes: '仅调整备注文字' });
  assert.notEqual(storeFingerprint(notesChanged), base);
  // coordinate_system 修改
  const coordChanged = gzStoreB({ coordinate_system: 'WGS-84' });
  assert.notEqual(storeFingerprint(coordChanged), base);
  // 未知新增字段
  const extraField = gzStoreB({ extra_new_field: { z: 1, a: [2, 3] } });
  assert.notEqual(storeFingerprint(extraField), base);
  // 真实复核表绑定的门店，改动 notes 后复核立即拒绝回退原逻辑
  const review = reviewEntry(a, b);
  const report = run([a, notesChanged], [review]);
  const gz = report.metrics.find((c) => c.id === 'guangzhou');
  assert.equal(gz.resolved_duplicate_pairs, 0);
  assert.equal(gz.unresolved_duplicate_pairs, 1);
  assert.equal(gz.eligible, 0);
  const reportUnknown = run([a, extraField], [review]);
  assert.ok(reportUnknown.distinct_reviews.entries[0].reasons.includes('store_changed'));
  assert.equal(reportUnknown.metrics.find((c) => c.id === 'guangzhou').eligible, 0);
});

test('评估函数只读：不修改传入门店与复核条目；冲突记录拒绝', () => {
  const a = gzStore();
  const b = gzStoreB();
  const before = JSON.stringify([a, b]);
  const entry = reviewEntry(a, b);
  const snapshot = JSON.stringify(entry);
  const result = evaluateDistinctReviews({
    reviews: [entry],
    stores: [a, b],
    cityById: new Map([['guangzhou', CITIES.find((c) => c.id === 'guangzhou')]]),
    alertPairs: new Set(['store-gz-014|store-gz-024']),
    day: NOW,
  });
  assert.equal(result.activePairs.length, 1);
  assert.equal(JSON.stringify([a, b]), before);
  assert.equal(JSON.stringify(entry), snapshot);
  // 同一门店出现在两条复核记录中 → 冲突拒绝。
  const conflict = evaluateDistinctReviews({
    reviews: [entry, reviewEntry(a, b, { id: 'review-dup' })],
    stores: [a, b],
    cityById: new Map([['guangzhou', CITIES.find((c) => c.id === 'guangzhou')]]),
    alertPairs: new Set(['store-gz-014|store-gz-024']),
    day: NOW,
  });
  assert.equal(conflict.activePairs.length, 0);
  assert.ok(conflict.audit.every((e) => e.reasons.includes('conflicting_review_for_store')));
});

test('CLI 指纹工具只读输出；城市行取内部指标且不写死全库总数', () => {
  const out = execFileSync(
    process.execPath,
    [CLI, '--fingerprint', path.join(ROOT, 'data/stores/store-gz-014.json')],
    { cwd: ROOT, encoding: 'utf8' }
  );
  const rows = JSON.parse(out);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].id, 'store-gz-014');
  assert.match(rows[0].fingerprint, /^[0-9a-f]{64}$/);
  assert.equal(rows[0].fingerprint, storeFingerprint(JSON.parse(fs.readFileSync(path.join(ROOT, 'data/stores/store-gz-014.json'), 'utf8'))));

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'store-coverage-distinct-'));
  try {
    const coverageFile = path.join(tmp, 'coverage.json');
    const text = execFileSync(
      process.execPath,
      [CLI, '--out', coverageFile],
      { cwd: ROOT, encoding: 'utf8' }
    );
    const coverage = JSON.parse(fs.readFileSync(coverageFile, 'utf8'));
    assert.deepEqual(Object.keys(coverage), ['cities', 'totalEligible', 'totalTarget']);
    assert.deepEqual(Object.keys(coverage.cities[0]), [
      'id', 'name', 'target', 'visible', 'eligible', 'pending', 'stale', 'duplicates', 'arknights',
    ]);
    // 摘要与公开汇总一致，但不写死全库达标总数；广州行应取内部已查明/未解对数。
    const totalEligible = coverage.totalEligible;
    assert.match(text, new RegExp(`达标合计 ${totalEligible}`));
    const gzMetrics = coverage.cities.find((c) => c.id === 'guangzhou');
    assert.ok(gzMetrics, 'coverage 应包含广州行');
    assert.equal(coverage.cities.length, 20);
    const gzInternal = analyzeCoverage({ root: ROOT, now: NOW }).metrics.find((c) => c.id === 'guangzhou');
    const gzLine = text.split('\n').find((line) => line.includes('广州(guangzhou):'));
    assert.ok(gzLine, '摘要应包含广州城市行');
    assert.match(gzLine, /visible=14\b/);
    assert.match(gzLine, /eligible=14\b/);
    assert.match(gzLine, /duplicates=1\b/);
    assert.match(gzLine, new RegExp(`resolved_duplicate_pairs=${gzInternal.resolved_duplicate_pairs}\\b`));
    assert.match(gzLine, new RegExp(`unresolved_duplicate_pairs=${gzInternal.unresolved_duplicate_pairs}\\b`));
    assert.equal(gzInternal.resolved_duplicate_pairs, 1);
    assert.equal(gzInternal.unresolved_duplicate_pairs, 0);
    assert.equal(gzInternal.duplicates, 1);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
