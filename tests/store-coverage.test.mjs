import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  NEAR_DUPLICATE_KM,
  STALE_STORE_DAYS,
  analyzeCoverage,
  analyzeStore,
  buildDetailsPayload,
  buildPublicMetrics,
  canonicalSourceUrl,
  dedupeBatches,
  findDuplicateAlerts,
  haversineKm,
  inCityBounds,
  isStoreIdForPrefix,
  loadCityConfig,
  privacyFindings,
  projectStoreForReview,
  redactPrivacyText,
  strongOfficialSourceUrls,
  validateCityConfig,
} from '../scripts/lib/store-coverage.mjs';
import { parseArgs, runCoverage } from '../scripts/store-coverage.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CLI = path.join(ROOT, 'scripts/store-coverage.mjs');
const CITIES = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/cities.json'), 'utf8'));
const SHANGHAI = CITIES.find((c) => c.id === 'shanghai');
const BEIJING = CITIES.find((c) => c.id === 'beijing');

function store(overrides = {}) {
  return {
    id: 'store-sh-901',
    name: '示例谷店',
    city: 'shanghai',
    city_name: '上海',
    mall: '示例商场',
    floor: 'B1',
    address: '示例路 1 号',
    latitude: 31.233,
    longitude: 121.474,
    coordinate_precision: 'mall',
    status: 'open',
    arknights_level: 'some',
    product_types: ['pass'],
    verification: 'corroborated',
    last_verified_at: '2026-12-20',
    updated_at: '2026-12-20T00:00:00Z',
    sources: [
      { type: 'web_note', title: '示例来源一', url: 'https://example.invalid/source-1', accessed_at: '2026-12-20' },
      { type: 'news_article', title: '示例来源二', url: 'https://example.invalid/source-2', accessed_at: '2026-12-20' },
    ],
    notes: '',
    reviewed_by: 'fixture-reviewer',
    approved_payload_hash: 'fixture-hash',
    ...overrides,
  };
}

function writeCoverageFixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'store-coverage-fixture-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(path.join(root, 'data/stores'), { recursive: true });
  fs.copyFileSync(path.join(ROOT, 'data/cities.json'), path.join(root, 'data/cities.json'));
  const groups = [
    ['corroborated', 'some', 18],
    ['corroborated', 'many', 2],
    ['corroborated', 'unknown', 13],
    ['reviewed', 'some', 5],
    ['community-reported', 'some', 3],
    ['community-reported', 'unknown', 15],
  ];
  let index = 0;
  for (const [verification, arknightsLevel, count] of groups) {
    for (let j = 0; j < count; j++) {
      index += 1;
      const id = `store-sh-${String(index).padStart(3, '0')}`;
      const col = (index - 1) % 8;
      const row = Math.floor((index - 1) / 8);
      const sources =
        verification === 'corroborated'
          ? [1, 2].map((k) => ({
              type: 'web_note',
              title: `固定来源${index}-${k}`,
              url: `https://example.invalid/fixture/${index}-${k}`,
              accessed_at: '2026-12-20',
            }))
          : [
              {
                type: 'web_note',
                title: `固定来源${index}`,
                url: `https://example.invalid/fixture/${index}`,
                accessed_at: '2026-12-20',
              },
            ];
      const record = store({
        id,
        name: `固定样本店${index}`,
        mall: `固定样本商场${index}`,
        address: `示例路 ${index} 号`,
        latitude: 30.8 + row * 0.08,
        longitude: 120.9 + col * 0.08,
        verification,
        arknights_level: arknightsLevel,
        sources,
      });
      fs.writeFileSync(path.join(root, 'data/stores', `${id}.json`), JSON.stringify(record, null, 2) + '\n');
    }
  }
  return root;
}

function runCli(args) {
  return execFileSync(process.execPath, [CLI, ...args], { cwd: ROOT, encoding: 'utf8' });
}

test('城市契约：data/cities.json 为 20 城、前缀唯一、目标合计 540', () => {
  assert.equal(CITIES.length, 20);
  const check = validateCityConfig(CITIES);
  assert.equal(check.valid, true, check.errors.join('; '));
  assert.equal(new Set(CITIES.map((c) => c.id)).size, 20);
  assert.equal(new Set(CITIES.map((c) => c.prefix)).size, 20);
  assert.equal(CITIES.reduce((sum, c) => sum + c.target, 0), 540);
  assert.equal(SHANGHAI.target, 100);
  assert.equal(BEIJING.target, 50);
  assert.equal(CITIES.find((c) => c.id === 'shenzhen').target, 50);
  assert.deepEqual(loadCityConfig(ROOT), CITIES);
  assert.equal(validateCityConfig([{ ...SHANGHAI, name: '上海市' }]).valid, false);
  assert.equal(validateCityConfig([SHANGHAI, SHANGHAI]).valid, false);
  assert.equal(validateCityConfig([{ ...SHANGHAI, prefix: 'shaa' }]).valid, false);
  assert.equal(validateCityConfig([{ ...SHANGHAI, target: 0 }]).valid, false);
  assert.equal(validateCityConfig([{ ...SHANGHAI, bounds: [122, 31, 121, 32] }]).valid, false);
  assert.equal(inCityBounds(31.2, 121.5, SHANGHAI.bounds), true);
  assert.equal(inCityBounds(39.9, 116.4, SHANGHAI.bounds), false);
  assert.equal(isStoreIdForPrefix('store-sh-001', 'sh'), true);
  assert.equal(isStoreIdForPrefix('store-bj-001', 'sh'), false);
});

test('可见与合格分开：单来源、dormant、闭店/搬迁、未知方舟均不误计', () => {
  const now = '2026-12-30';
  const base = store();
  const eligible = analyzeStore(base, { city: SHANGHAI, now });
  assert.equal(eligible.visible, true);
  assert.equal(eligible.eligible, true);
  assert.equal(eligible.arknights_confirmed, true);

  // 单来源 community-reported：不可见也不合格。
  const single = analyzeStore(
    store({ verification: 'community-reported', sources: [base.sources[0]] }),
    { city: SHANGHAI, now }
  );
  assert.equal(single.visible, false);
  assert.equal(single.eligible, false);
  assert.ok(single.reasons.includes('verification_community-reported'));

  // dormant 仍需可见（历史信息），但绝不计入合格。
  const dormant = analyzeStore(
    store({ verification: 'dormant', last_verified_at: '2026-09-01' }),
    { city: SHANGHAI, now }
  );
  assert.equal(dormant.visible, true);
  assert.equal(dormant.eligible, false);
  assert.ok(dormant.reasons.includes('dormant'));

  // 闭店：不可见、不合格；搬迁沿用地图口径可见（地图仅隐藏 closed），但绝不达标。
  const closedStore = analyzeStore(store({ status: 'closed' }), { city: SHANGHAI, now });
  assert.equal(closedStore.visible, false);
  assert.equal(closedStore.eligible, false);
  assert.equal(closedStore.closed, true);
  const movedStore = analyzeStore(store({ status: 'moved' }), { city: SHANGHAI, now });
  assert.equal(movedStore.visible, true);
  assert.equal(movedStore.eligible, false);
  assert.equal(movedStore.closed, true);
  // status=unknown 不能当当前营业。
  const unknownStatus = analyzeStore(store({ status: 'unknown' }), { city: SHANGHAI, now });
  assert.equal(unknownStatus.eligible, false);

  // 过期（超过 90 天）不可计；恰好 90 天仍可计。
  assert.equal(STALE_STORE_DAYS, 90);
  const stale = analyzeStore(store({ last_verified_at: '2026-09-30' }), { city: SHANGHAI, now });
  assert.equal(stale.stale, true);
  assert.equal(stale.eligible, false);
  const boundary = analyzeStore(store({ last_verified_at: '2026-10-01' }), { city: SHANGHAI, now });
  assert.equal(boundary.eligible, true);
  // 未来日期非法。
  const future = analyzeStore(store({ last_verified_at: '2026-12-31' }), { city: SHANGHAI, now });
  assert.equal(future.date_invalid, true);
  assert.equal(future.eligible, false);

  // 方舟相关度仅作独立信息：unknown/formerly/none 不导致不合格或 pending。
  for (const level of ['unknown', 'formerly', 'none', undefined, 'bogus']) {
    const result = analyzeStore(store({ arknights_level: level }), { city: SHANGHAI, now });
    assert.equal(result.eligible, true, String(level));
    assert.equal(result.category, 'trusted', String(level));
    assert.equal(result.arknights_confirmed, false, String(level));
    assert.ok(!result.reasons.some((r) => r.startsWith('arknights_')), String(level));
  }
  for (const level of ['main', 'many', 'some']) {
    const result = analyzeStore(store({ arknights_level: level }), { city: SHANGHAI, now });
    assert.equal(result.eligible, true, level);
    assert.equal(result.arknights_confirmed, true, level);
  }

  // 缺 URL / corroborated 仅一条来源 / 越界 / 城市前缀错配 / 隐私 / 重复 均不合格。
  const noUrl = analyzeStore(store({ sources: [] }), { city: SHANGHAI, now });
  assert.ok(noUrl.reasons.includes('no_valid_source'));
  assert.equal(noUrl.eligible, false);
  const oneSource = analyzeStore(store({ sources: [base.sources[0]] }), { city: SHANGHAI, now });
  assert.ok(oneSource.reasons.includes('corroborated_requires_two_sources'));
  assert.equal(oneSource.eligible, false);
  const outBounds = analyzeStore(store({ latitude: 39.9, longitude: 116.4 }), { city: SHANGHAI, now });
  assert.ok(outBounds.reasons.includes('out_of_bounds'));
  assert.equal(outBounds.eligible, false);
  const wrongPrefix = analyzeStore(store({ id: 'store-bj-001' }), { city: SHANGHAI, now });
  assert.ok(wrongPrefix.reasons.includes('id_prefix_mismatch'));
  assert.equal(wrongPrefix.eligible, false);
  const wrongCity = analyzeStore(store({ city: 'beijing', city_name: '北京' }), { city: SHANGHAI, now });
  assert.ok(wrongCity.reasons.includes('city_mismatch'));
  assert.equal(wrongCity.eligible, false);
  const privacy = analyzeStore(store({ notes: '联系 13800138000' }), { city: SHANGHAI, now });
  assert.equal(privacy.privacy_risk, true);
  assert.equal(privacy.eligible, false);
  const dup = analyzeStore(base, { city: SHANGHAI, now, duplicate: true });
  assert.equal(dup.eligible, false);

  // 业态范围待核（如仅主题餐厅、非周边专门零售）：用 disputed 保留营业事实、来源与 ID，但不进地图、不计达标。
  const nonRetail = analyzeStore(
    store({ verification: 'disputed', product_types: ['other'] }),
    { city: SHANGHAI, now }
  );
  assert.equal(nonRetail.visible, false);
  assert.equal(nonRetail.eligible, false);
  assert.equal(nonRetail.closed, false);
  assert.equal(nonRetail.stale, false);
  assert.equal(nonRetail.currently_open, true);
  assert.equal(nonRetail.missing_evidence, false);
  assert.equal(nonRetail.arknights_confirmed, true);
  assert.ok(nonRetail.reasons.includes('verification_disputed'));
  assert.equal(nonRetail.category, 'questionable');
});

test('单官方强证据：官方账号/官网公开链接可单来源计入，Issue 链接和普通来源不可', () => {
  const now = '2026-12-30';
  const official = store({
    verification: 'corroborated',
    sources: [{ type: 'official_account', title: '店方公告', url: 'https://weibo.com/u/123456', accessed_at: '2026-12-20' }],
  });
  assert.deepEqual(strongOfficialSourceUrls(official.sources), ['https://weibo.com/u/123456']);
  assert.equal(analyzeStore(official, { city: SHANGHAI, now }).eligible, true);

  const officialSite = store({
    verification: 'published',
    sources: [{ type: 'official_site', title: '官网', url: 'https://shop.example.invalid/store', accessed_at: '2026-12-20' }],
  });
  assert.equal(strongOfficialSourceUrls(officialSite.sources).length, 1);
  assert.equal(analyzeStore(officialSite, { city: SHANGHAI, now }).eligible, true);

  // GitHub Issue 表单链接是投稿载体，即使类型写成 official_account 也不算强证据。
  const issueOnly = store({
    verification: 'corroborated',
    sources: [{ type: 'official_account', title: 'Issue 投稿', url: 'https://github.com/example/repo/issues/3', accessed_at: '2026-12-20' }],
  });
  assert.equal(strongOfficialSourceUrls(issueOnly.sources).length, 0);
  const issueResult = analyzeStore(issueOnly, { city: SHANGHAI, now });
  assert.ok(issueResult.reasons.includes('corroborated_requires_two_sources'));
  assert.equal(issueResult.eligible, false);

  // 普通 web_note / player_report 单来源仍不足。
  const webOnly = store({
    verification: 'corroborated',
    sources: [{ type: 'web_note', title: '笔记', url: 'https://example.invalid/note', accessed_at: '2026-12-20' }],
  });
  assert.equal(strongOfficialSourceUrls(webOnly.sources).length, 0);
  assert.equal(analyzeStore(webOnly, { city: SHANGHAI, now }).eligible, false);
  // 但 reviewed 单普通来源按原审核资格可计（不是靠强证据）。
  const reviewed = store({
    verification: 'reviewed',
    sources: [{ type: 'web_note', title: '笔记', url: 'https://example.invalid/note', accessed_at: '2026-12-20' }],
  });
  assert.equal(analyzeStore(reviewed, { city: SHANGHAI, now }).eligible, true);
});

test('80m 近名冲突：同城近距相似名/同商场同名报警，不自动合并', () => {
  assert.equal(NEAR_DUPLICATE_KM, 0.08);
  const a = store({
    id: 'store-sh-901',
    name: '示例谷店',
    mall: '示例商场',
    latitude: 31.233,
    longitude: 121.474,
  });
  const b = store({
    id: 'store-sh-902',
    name: '示例谷店（分店）',
    mall: '示例商场',
    latitude: 31.2332,
    longitude: 121.4742,
  });
  assert.ok(haversineKm(a.latitude, a.longitude, b.latitude, b.longitude) < 0.08);
  const result = dedupeBatches({ existingStores: [a], batches: [{ batch_id: 'fixture-1', items: [b] }] });
  assert.equal(result.batch_item_count, 1);
  assert.equal(result.duplicate_batch_item_count, 1);
  assert.equal(result.unique_batch_item_count, 0);
  assert.ok(result.alerts.some((al) => al.reasons.includes('near_80m_similar_name')));
  assert.equal(result.items[0].duplicate, true);

  const far = store({ id: 'store-sh-903', name: '示例谷店', mall: '另一个商场', latitude: 31.25, longitude: 121.50 });
  const noAlert = findDuplicateAlerts([
    { origin: 'data', key: 'a', store: a },
    { origin: 'data', key: 'b', store: far },
  ]);
  assert.equal(noAlert.length, 0);

  // 同城同商场同名即使距离更远也报警；跨城不报警。
  const sameMallFar = store({ id: 'store-sh-904', name: '示例谷店', mall: '示例商场', latitude: 31.24, longitude: 121.48 });
  const sameMall = findDuplicateAlerts([
    { origin: 'data', key: 'a', store: a },
    { origin: 'data', key: 'c', store: sameMallFar },
  ]);
  assert.ok(sameMall.some((al) => al.reasons.includes('same_mall_same_name')));
  const crossCity = store({ id: 'store-bj-001', city: 'beijing', name: '示例谷店', mall: '示例商场', latitude: 39.9, longitude: 116.4 });
  const cross = findDuplicateAlerts([
    { origin: 'data', key: 'a', store: a },
    { origin: 'data', key: 'd', store: crossCity },
  ]);
  assert.equal(cross.length, 0);
});

test('隐私：详情投影只输出脱敏文本、去除审核元数据；公开汇总只含聚合数', () => {
  const raw = store({
    name: '示例店 13800138000',
    notes: '联系人 13800138000 邮箱 someone@example.com wxid_abc123',
    sources: [{ type: 'web_note', title: '作者 @private', url: 'https://example.invalid/a', note: '手机 13900139000', accessed_at: '2026-12-20' }],
    review: { source_issue: 99, reviewed_by: 'private-reviewer' },
  });
  const projected = projectStoreForReview(raw);
  assert.ok(!JSON.stringify(projected).includes('13800138000'));
  assert.ok(!JSON.stringify(projected).includes('13900139000'));
  assert.ok(!JSON.stringify(projected).includes('someone@example.com'));
  assert.ok(!JSON.stringify(projected).includes('wxid_abc123'));
  assert.ok(!JSON.stringify(projected).includes('private-reviewer'));
  assert.equal(projected.review, undefined);
  assert.equal(projected.reviewed_by, undefined);
  assert.ok(projected.name.includes('[已隐去]'));

  // 标准公开小红书笔记链接不应被当作隐私（其 ID 可能包含数字串）。
  assert.deepEqual(privacyFindings('见 https://www.xiaohongshu.com/explore/138001380001234567890123'), []);
  assert.equal(
    redactPrivacyText('https://www.xiaohongshu.com/explore/138001380001234567890123 13800138000'),
    'https://www.xiaohongshu.com/explore/138001380001234567890123 [已隐去]'
  );
  assert.ok(privacyFindings('联系 13800138000').some((f) => f.type === '手机号'));
  assert.ok(privacyFindings('https://user:pass@example.invalid/a').some((f) => f.type === 'URL凭据'));

  const report = analyzeCoverage({
    root: ROOT,
    stores: [store({ notes: '手机 13800138000', verified: 'x' })],
    cities: CITIES,
    now: '2026-12-30',
  });
  // 本地 --details 投影的 flags 与告警/批次条目同样脱敏。
  const dirty = store({
    id: 'store-sh-931',
    name: '示例店 13800138000',
    mall: '示例商场 13900139000',
    notes: '手机 13800138000',
  });
  const dirtyReport = analyzeCoverage({
    root: ROOT,
    stores: [dirty, store({ id: 'store-sh-932', name: '示例店 13800138000（分店）', mall: '示例商场 13900139000', latitude: 31.2331, longitude: 121.4741 })],
    cities: CITIES,
    now: '2026-12-30',
    batches: [{ batch_id: 'fixture-privacy', items: [store({ id: 'store-sh-933', name: '示例店 13800138000', mall: '示例商场 13900139000' })] }],
  });
  const detailsJson = JSON.stringify(buildDetailsPayload(dirtyReport));
  assert.ok(!detailsJson.includes('13800138000'));
  assert.ok(!detailsJson.includes('13900139000'));
  const publicJson = JSON.stringify(buildPublicMetrics(report));
  assert.ok(!publicJson.includes('13800138000'));
  assert.deepEqual(Object.keys(buildPublicMetrics(report)), ['cities', 'totalEligible', 'totalTarget']);
  for (const city of buildPublicMetrics(report).cities) {
    assert.deepEqual(Object.keys(city), ['id', 'name', 'target', 'visible', 'eligible', 'pending', 'stale', 'duplicates', 'arknights']);
  }
});

test('20 城顺序与聚合：零可见城市保留，公开 CLI 输出契约兼容', () => {
  const report = analyzeCoverage({ root: ROOT, stores: [], cities: CITIES, now: '2026-12-30' });
  assert.equal(report.metrics.length, 20);
  assert.deepEqual(report.metrics.map((c) => c.id), CITIES.map((c) => c.id));
  assert.ok(report.metrics.every((c) => c.visible === 0 && c.eligible === 0));
  assert.equal(report.public_metrics.totalEligible, 0);
  assert.equal(report.public_metrics.totalTarget, 540);
  const details = buildDetailsPayload(report);
  assert.equal(details.cities.length, 20);
  assert.equal(details.visible_not_eligible.count, 0);

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'store-coverage-test-'));
  try {
    const out = path.join(tmp, 'coverage.json');
    const detailsFile = path.join(tmp, 'details.json');
    const cliText = runCli(['--out', out, '--details', detailsFile, '--now', '2026-12-30']);
    const coverage = JSON.parse(fs.readFileSync(out, 'utf8'));
    assert.equal(coverage.cities.length, 20);
    assert.deepEqual(Object.keys(coverage), ['cities', 'totalEligible', 'totalTarget']);
    assert.deepEqual(Object.keys(coverage.cities[0]), ['id', 'name', 'target', 'visible', 'eligible', 'pending', 'stale', 'duplicates', 'arknights']);
    assert.ok(!cliText.includes('13800138000'));
    const detailsJson = JSON.parse(fs.readFileSync(detailsFile, 'utf8'));
    assert.equal(detailsJson.cities.length, 20);
    assert.deepEqual(parseArgs(['--out', 'a.json', '--batches', 'x.json,y.json', '--pretty']).batches, ['x.json', 'y.json']);
    assert.throws(() => parseArgs(['--out']), /缺少参数值/);
    assert.throws(() => runCoverage(['--now', '2026-12-30']), /缺少 --out/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('固定隔离 fixture：38 可见全部达标，方舟 unknown 仅作信息不排除；arknights 只计正向依据', (t) => {
  const fixtureRoot = writeCoverageFixture(t);
  const report = analyzeCoverage({ root: fixtureRoot, now: '2026-12-30' });
  const sh = report.metrics.find((c) => c.id === 'shanghai');
  assert.equal(report.metrics.length, 20);
  assert.equal(report.metrics.reduce((s, c) => s + c.target, 0), 540);
  assert.equal(sh.visible, 38);
  assert.equal(sh.eligible, 38);
  assert.equal(sh.arknights, 25);
  assert.equal(sh.closed, 0);
  assert.equal(sh.stale, 0);
  assert.equal(sh.duplicates, 0);
  assert.equal(sh.pending, 18);
  // 旧口径 38-25=13 全部是 arknights_unknown；新口径不再排除，无可见未达标差异。
  assert.equal(report.visible_not_eligible.count, 0);
  assert.deepEqual(report.visible_not_eligible.reasons, {});
  assert.ok(report.summary.includes('原 38 家可见门店中实际达标 38 家'));
  // 其余 19 城当前无门店记录，仍需保留 0 可见的行。
  assert.ok(report.metrics.slice(1).every((c) => c.visible === 0 && c.eligible === 0));
  // 投影中不能存在被作弊计入的隐式官方强证据问题。
  const shStores = report.cities.find((c) => c.city.id === 'shanghai').stores;
  assert.ok(shStores.every((s) => !JSON.stringify(s).includes('reviewed_by')));
});

test('真实上海数据一致性：20 城聚合与逐店分类自洽，不绑定门店总数', () => {
  const report = analyzeCoverage({ root: ROOT, now: '2026-12-30' });
  assert.equal(report.metrics.length, 20);
  assert.equal(report.metrics.reduce((s, c) => s + c.target, 0), 540);
  assert.equal(report.public_metrics.totalTarget, 540);
  const totalVisible = report.metrics.reduce((s, c) => s + c.visible, 0);
  const totalEligible = report.metrics.reduce((s, c) => s + c.eligible, 0);
  assert.equal(report.public_metrics.totalEligible, totalEligible);
  assert.equal(report.visible_not_eligible.count, totalVisible - totalEligible);
  assert.equal(
    report.visible_not_eligible.count,
    Object.values(report.visible_not_eligible.reasons).reduce((sum, n) => sum + n, 0)
  );
  for (const { city, metrics, stores } of report.cities) {
    assert.equal(metrics.visible, stores.filter((s) => s.flags.visible).length, city.id);
    assert.equal(metrics.eligible, stores.filter((s) => s.flags.eligible).length, city.id);
    assert.equal(metrics.pending, stores.filter((s) => s.flags.category === 'questionable').length, city.id);
    assert.equal(metrics.closed, stores.filter((s) => s.flags.category === 'closed').length, city.id);
    assert.equal(
      metrics.stale,
      stores.filter((s) => s.flags.stale && s.flags.category !== 'closed').length,
      city.id
    );
    assert.equal(
      metrics.arknights,
      stores.filter((s) => s.flags.eligible && s.flags.arknights_confirmed).length,
      city.id
    );
    assert.ok(metrics.arknights <= metrics.eligible, city.id);
    for (const s of stores) {
      if (s.flags.eligible) {
        assert.equal(s.flags.visible, true, s.id);
        assert.equal(s.status, 'open', s.id);
        assert.equal(s.flags.missing_evidence, false, s.id);
        assert.equal(s.flags.privacy_risk, false, s.id);
      }
    }
  }
  // 汇总行按所有城市（全部可见/达标门店）合计输出，不绑定上海单城或门店总数。
  assert.ok(report.summary.includes(`原 ${totalVisible} 家可见门店中实际达标 ${totalEligible} 家`));
  for (const { city, metrics } of report.cities) {
    assert.ok(
      report.summary.includes(
        `  ${city.name}(${city.id}): visible=${metrics.visible} eligible=${metrics.eligible} pending=${metrics.pending}`
      ),
      city.id
    );
  }
  const shStores = report.cities.find((c) => c.city.id === 'shanghai').stores;
  assert.ok(shStores.every((s) => !JSON.stringify(s).includes('reviewed_by')));
});

test('方舟未知不进入 pending；缺证据/闭店才剔除，pending 与可见口径可重叠', () => {
  const stores = [
    store({ id: 'store-sh-911', name: '示例谷店甲', arknights_level: 'unknown', latitude: 31.231, longitude: 121.471 }),
    store({ id: 'store-sh-912', name: '示例谷店乙', verification: 'community-reported', sources: [store().sources[0]], latitude: 31.232, longitude: 121.472 }),
    store({ id: 'store-sh-913', name: '示例谷店丙', status: 'closed', latitude: 31.233, longitude: 121.473 }),
    store({ id: 'store-sh-914', name: '示例谷店丁', arknights_level: 'none', latitude: 31.234, longitude: 121.474 }),
  ];
  const report = analyzeCoverage({ root: ROOT, stores, cities: CITIES, now: '2026-12-30' });
  const sh = report.metrics.find((c) => c.id === 'shanghai');
  assert.equal(sh.visible, 2);
  assert.equal(sh.eligible, 2);
  assert.equal(sh.arknights, 0);
  assert.equal(sh.pending, 1);
  assert.equal(sh.closed, 1);
  assert.equal(report.visible_not_eligible.count, 0);
  // 未匹配城市契约的门店不计入任何城市。
  const unassigned = analyzeCoverage({
    root: ROOT,
    stores: [store({ city: 'unknown-city', city_name: '未知' })],
    cities: CITIES,
    now: '2026-12-30',
  });
  assert.equal(unassigned.unassigned_stores.length, 1);
  assert.equal(unassigned.metrics.reduce((s, c) => s + c.visible, 0), 0);
  // 数据重复对在合并批次告警时不重复计数。
  const dupA = store({ id: 'store-sh-921' });
  const dupB = store({ id: 'store-sh-922', name: '示例谷店（X）', latitude: 31.2331, longitude: 121.4741 });
  const dupReport = analyzeCoverage({ root: ROOT, stores: [dupA, dupB], cities: CITIES, now: '2026-12-30', batches: [] });
  assert.equal(dupReport.data_duplicate_alerts.length, 1);
  assert.equal(dupReport.duplicate_alerts.length, 1);
  assert.equal(dupReport.metrics.find((c) => c.id === 'shanghai').duplicates, 1);
});

test('非零售业态范围待核（disputed）：保留营业/来源/ID，不计达标与地图，计入 pending', () => {
  const now = '2026-12-30';
  const restaurant = store({
    id: 'store-sh-941',
    name: '示例主题餐厅',
    product_types: ['other'],
    verification: 'disputed',
    status: 'open',
    notes: '独立主题餐厅，非常设动漫/游戏 IP 周边专门零售；营业事实、来源与 ID 保留。',
  });
  const retail = store({ id: 'store-sh-942', name: '示例周边专门店', latitude: 31.234, longitude: 121.475 });
  const report = analyzeCoverage({ root: ROOT, stores: [restaurant, retail], cities: CITIES, now });
  const sh = report.metrics.find((c) => c.id === 'shanghai');
  assert.equal(sh.visible, 1);
  assert.equal(sh.eligible, 1);
  assert.equal(sh.pending, 1);
  assert.equal(sh.closed, 0);
  const analyzed = report.cities.find((c) => c.city.id === 'shanghai').stores.find((s) => s.id === 'store-sh-941');
  assert.equal(analyzed.status, 'open');
  assert.equal(analyzed.verification, 'disputed');
  assert.equal(analyzed.product_types.includes('other'), true);
  assert.equal(analyzed.flags.eligible, false);
  assert.equal(analyzed.flags.visible, false);
  assert.equal(analyzed.flags.closed, false);
  assert.equal(analyzed.flags.missing_evidence, false);
  assert.equal(analyzed.sources.length, 2);
  assert.ok(analyzed.flags.reasons.includes('verification_disputed'));
});

test('新三城合成样例：格式与 data/cities.json 一致，20 城保留零值，unknown/none 不排除', () => {
  const beijing = CITIES.find((c) => c.id === 'beijing');
  const shenzhen = CITIES.find((c) => c.id === 'shenzhen');
  const guangzhou = CITIES.find((c) => c.id === 'guangzhou');
  const bjStore = store({
    id: 'store-bj-001',
    name: '示例谷店（王府井店）',
    city: 'beijing',
    city_name: '北京',
    mall: '王府井百货',
    latitude: 39.9149,
    longitude: 116.4106,
    arknights_level: 'unknown',
  });
  const szStore = store({
    id: 'store-sz-001',
    name: '示例模玩（东门店）',
    city: 'shenzhen',
    city_name: '深圳',
    mall: '东门町动漫城',
    latitude: 22.5462,
    longitude: 114.1194,
    arknights_level: 'none',
    verification: 'reviewed',
    sources: [{ type: 'official_site', title: '品牌门店目录', url: 'https://shop.example.invalid/sz', accessed_at: '2026-12-20' }],
  });
  const gzStore = store({
    id: 'store-gz-001',
    name: '示例潮玩（天河店）',
    city: 'guangzhou',
    city_name: '广州',
    mall: '天河城',
    latitude: 23.1326,
    longitude: 113.3214,
    arknights_level: 'many',
  });
  const gzClosed = store({
    id: 'store-gz-002',
    name: '示例潮玩（天河城二店）',
    city: 'guangzhou',
    city_name: '广州',
    mall: '天河城',
    latitude: 23.1327,
    longitude: 113.3215,
    status: 'closed',
  });
  const report = analyzeCoverage({ root: ROOT, stores: [bjStore, szStore, gzStore, gzClosed], cities: CITIES, now: '2026-12-30' });
  assert.equal(report.metrics.length, 20);
  assert.deepEqual(report.metrics.map((c) => c.id), CITIES.map((c) => c.id));
  const bj = report.metrics.find((c) => c.id === 'beijing');
  const sz = report.metrics.find((c) => c.id === 'shenzhen');
  const gz = report.metrics.find((c) => c.id === 'guangzhou');
  assert.equal(bj.visible, 1);
  assert.equal(bj.eligible, 1);
  assert.equal(bj.pending, 0);
  assert.equal(bj.arknights, 0);
  assert.equal(sz.visible, 1);
  assert.equal(sz.eligible, 1);
  assert.equal(sz.arknights, 0);
  assert.equal(gz.visible, 1);
  assert.equal(gz.eligible, 1);
  assert.equal(gz.arknights, 1);
  assert.equal(gz.closed, 1);
  assert.equal(report.visible_not_eligible.count, 0);
  // 其余 17 城零值保留；总目标与合格按契约聚合。
  assert.equal(report.public_metrics.totalTarget, 540);
  assert.equal(report.public_metrics.totalEligible, 3);
  // 同址不同店不判重（名称不同、距离很近）。
  const sameAddrDiffStore = store({
    id: 'store-sh-941',
    name: '另一家完全不同的店名',
    mall: '示例商场',
    latitude: 31.2332,
    longitude: 121.4742,
  });
  const noDup = analyzeCoverage({
    root: ROOT,
    stores: [store(), sameAddrDiffStore],
    cities: CITIES,
    now: '2026-12-30',
  });
  assert.equal(noDup.data_duplicate_alerts.length, 0);
  assert.equal(noDup.metrics.find((c) => c.id === 'shanghai').duplicates, 0);
});

test('来源规范化：去除参数/片段，拒绝凭据和非法协议', () => {
  assert.equal(canonicalSourceUrl('https://example.com/a/?x=1#h'), 'https://example.com/a?x=1');
  assert.equal(canonicalSourceUrl('http://example.com/a'), 'http://example.com/a');
  assert.equal(canonicalSourceUrl('https://user:pw@example.com/a'), null);
  assert.equal(canonicalSourceUrl('ftp://example.com/a'), null);
  assert.equal(canonicalSourceUrl('not a url'), null);
});

test('CLI 入口判定：含中文/空格的脚本路径与普通路径都能生成 coverage.json，import 不执行 main', (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'store-coverage-path-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const base = path.join(tmp, 'arkmap copy 中文 目录');
  const scriptDir = path.join(base, 'scripts');
  const libDir = path.join(scriptDir, 'lib');
  fs.mkdirSync(libDir, { recursive: true });
  fs.copyFileSync(CLI, path.join(scriptDir, 'store-coverage.mjs'));
  fs.copyFileSync(path.join(ROOT, 'scripts/lib/store-coverage.mjs'), path.join(libDir, 'store-coverage.mjs'));

  for (const [label, dir] of [
    ['普通路径', base],
    ['中文与空格路径', path.join(tmp, '中文 目录', '门店 覆盖')],
  ]) {
    const root = path.join(dir, 'repo');
    const scripts = path.join(root, 'scripts');
    fs.mkdirSync(path.join(scripts, 'lib'), { recursive: true });
    fs.copyFileSync(path.join(scriptDir, 'store-coverage.mjs'), path.join(scripts, 'store-coverage.mjs'));
    fs.copyFileSync(path.join(libDir, 'store-coverage.mjs'), path.join(scripts, 'lib/store-coverage.mjs'));
    fs.mkdirSync(path.join(root, 'data/stores'), { recursive: true });
    fs.copyFileSync(path.join(ROOT, 'data/cities.json'), path.join(root, 'data/cities.json'));
    const out = path.join(root, 'out coverage.json');
    const text = execFileSync(process.execPath, [path.join(scripts, 'store-coverage.mjs'), '--out', out, '--now', '2026-12-30'], {
      cwd: root,
      encoding: 'utf8',
    });
    assert.match(text, /已写入公开汇总/, label);
    const coverage = JSON.parse(fs.readFileSync(out, 'utf8'));
    assert.equal(coverage.cities.length, 20, label);
    assert.deepEqual(Object.keys(coverage), ['cities', 'totalEligible', 'totalTarget'], label);
    assert.equal(coverage.totalTarget, 540, label);
    assert.equal(fs.existsSync(path.join(root, 'data/coverage.json')), false, label);

    // import 该模块不应触发 main（否则无 --out 会报错退出）。
    const modUrl = pathToFileURL(path.join(scripts, 'store-coverage.mjs')).href;
    const imported = execFileSync(
      process.execPath,
      ['--input-type=module', '-e', `const m = await import(${JSON.stringify(modUrl)}); if (typeof m.runCoverage !== 'function') process.exit(2);`],
      { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }
    );
    assert.equal(imported, '', label);
  }
});
