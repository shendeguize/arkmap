import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  loadCityContract,
  parseStoreId,
  resolveStoreCity,
  totalCityTarget,
  validateCityContract,
} from '../scripts/lib/weekly-cities.mjs';
import { collectBaseline } from '../scripts/lib/weekly-review.mjs';
import { analyzeCoverage } from '../scripts/lib/store-coverage.mjs';
import { buildReport, renderMarkdown } from '../scripts/lib/weekly-report.mjs';
import {
  CLI_DEFAULTS,
  parseArgs,
  runWeeklyReview,
} from '../scripts/weekly-store-review.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CLI = path.join(ROOT, 'scripts/weekly-store-review.mjs');

function tmpDir(t, prefix = 'arkmap-weekly-test-') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function copyStores(t) {
  const root = tmpDir(t);
  fs.cpSync(path.join(ROOT, 'data/stores'), path.join(root, 'data/stores'), { recursive: true });
  return root;
}

function writeStore(root, store) {
  fs.mkdirSync(path.join(root, 'data/stores'), { recursive: true });
  fs.writeFileSync(path.join(root, 'data/stores', `${store.id}.json`), JSON.stringify(store, null, 2) + '\n');
}

function writeWeeklyFixture(t) {
  const root = tmpDir(t, 'arkmap-weekly-fixture-');
  fs.mkdirSync(path.join(root, 'data/stores'), { recursive: true });
  fs.copyFileSync(path.join(ROOT, 'data/cities.json'), path.join(root, 'data/cities.json'));
  const shBase = { city: 'shanghai', city_name: '上海', latitude: 31.23, longitude: 121.47 };
  writeStore(root, baseStore({ id: 'store-sh-001', ...shBase, name: '测试门店甲' }));
  writeStore(root, baseStore({
    id: 'store-sh-002',
    ...shBase,
    name: '测试门店乙',
    latitude: 31.231,
    longitude: 121.471,
    sources: [
      { type: 'web_note', title: '公开笔记一', url: 'https://example.invalid/a', published_at: '2026-12-01' },
      { type: 'web_note', title: '公开笔记二', url: 'https://example.invalid/b', published_at: '2026-12-02' },
    ],
  }));
  writeStore(root, baseStore({ id: 'store-sh-003', ...shBase, name: '测试门店丙', latitude: 31.232, longitude: 121.472, last_verified_at: '2026-01-01' }));
  writeStore(root, baseStore({ id: 'store-sh-004', ...shBase, name: '测试门店丁', latitude: 31.233, longitude: 121.473, status: 'closed' }));
  writeStore(root, baseStore({ id: 'store-bj-001', name: '北京测试门店' }));
  return root;
}

function baseStore(overrides = {}) {
  return {
    id: 'store-bj-001',
    name: '测试门店',
    city: 'beijing',
    city_name: '北京',
    mall: '测试商场',
    address: '北京市测试路 1 号',
    latitude: 39.9042,
    longitude: 116.4074,
    coordinate_system: 'GCJ-02',
    coordinate_precision: 'mall',
    status: 'open',
    arknights_level: 'some',
    product_types: ['official_goods'],
    verification: 'corroborated',
    last_verified_at: '2026-12-20',
    updated_at: '2026-12-20T00:00:00Z',
    sources: [
      {
        type: 'official_site',
        title: '官方门店页',
        url: 'https://www.animate.co.jp/shop/test/',
        published_at: '2026-12-01',
      },
    ],
    ...overrides,
  };
}

test('城市契约：唯一来源 data/cities.json，20 城顺序、前缀、目标、上海/北京/深圳保留，深圳与苏州前缀区分', () => {
  const loaded = loadCityContract(ROOT);
  assert.equal(loaded.source, 'data/cities.json');
  assert.equal(loaded.errors.length, 0);
  const cities = loaded.cities;
  const ids = cities.map((c) => c.id);
  assert.deepEqual(ids.slice(0, 3), ['shanghai', 'beijing', 'shenzhen']);
  assert.equal(ids.length, 20);
  assert.deepEqual(ids.slice(3), [
    'guangzhou', 'chengdu', 'hangzhou', 'nanjing', 'wuhan', 'chongqing', 'xian', 'suzhou',
    'tianjin', 'changsha', 'zhengzhou', 'qingdao', 'jinan', 'shenyang', 'xiamen', 'fuzhou', 'kunming',
  ]);
  const byId = new Map(cities.map((c) => [c.id, c]));
  assert.equal(byId.get('shanghai').prefix, 'sh');
  assert.equal(byId.get('shanghai').target, 100);
  assert.equal(byId.get('beijing').prefix, 'bj');
  assert.equal(byId.get('beijing').target, 50);
  assert.equal(byId.get('shenzhen').prefix, 'sz');
  assert.equal(byId.get('shenzhen').target, 50);
  assert.equal(byId.get('suzhou').prefix, 'su');
  assert.notEqual(byId.get('shenzhen').prefix, byId.get('suzhou').prefix);
  for (const city of cities.slice(3)) assert.equal(city.target, 20);
  assert.equal(totalCityTarget(cities), 540);
  assert.equal(new Set(cities.map((c) => c.prefix)).size, 20);
  assert.ok(cities.every((c) => /^[a-z]+$/.test(c.id)));
  assert.ok(cities.every((c) => !c.name.endsWith('市')));
  assert.ok(cities.every((c) => c.bounds.length === 4 && c.bounds[0] < c.bounds[2] && c.bounds[1] < c.bounds[3]));
  for (const city of cities) {
    const item = { id: city.id, name: city.name, prefix: city.prefix, bounds: [...city.bounds], target: city.target };
    assert.equal(validateCityContract([item]).ok, true);
  }
});

test('城市契约：校验拒绝重复前缀/非法 bounds/带“市”名称/字段不符/非数组', () => {
  const ok = { id: 'beijing', name: '北京', prefix: 'bj', bounds: [115.4, 39.4, 117.5, 41.1], target: 50 };
  const badPrefixDup = validateCityContract([ok, { ...ok, id: 'shenzhen', name: '深圳' }]);
  assert.equal(badPrefixDup.ok, false);
  assert.ok(badPrefixDup.errors.some((e) => e.includes('prefix 重复')));
  assert.equal(validateCityContract([{ ...ok, bounds: [117.5, 41.1, 115.4, 39.4] }]).ok, false);
  assert.equal(validateCityContract([{ ...ok, name: '北京市' }]).ok, false);
  assert.equal(validateCityContract([{ ...ok, extra: 1 }]).ok, false);
  assert.equal(validateCityContract([{ ...ok, id: 'BeiJing' }]).ok, false);
  assert.equal(validateCityContract([{ ...ok, target: 0 }]).ok, false);
  assert.equal(validateCityContract({ cities: [] }).ok, false);
  assert.equal(validateCityContract('[]').ok, false);
});

test('城市契约：运行时 data/cities.json 有效则采用，缺失/损坏/非法时不回退第二套配置并记录安全告警', (t) => {
  const root = copyStores(t);
  const file = path.join(root, 'data/cities.json');
  const custom = [
    { id: 'shanghai', name: '上海', prefix: 'sh', bounds: [120.8, 30.6, 122.2, 31.9], target: 120 },
    { id: 'shenzhen', name: '深圳', prefix: 'sz', bounds: [113.7, 22.4, 114.65, 22.9], target: 50 },
    { id: 'suzhou', name: '苏州', prefix: 'su', bounds: [120.1, 30.75, 121.35, 31.6], target: 20 },
  ];
  fs.writeFileSync(file, JSON.stringify(custom));
  const loaded = loadCityContract(root);
  assert.equal(loaded.source, 'data/cities.json');
  assert.equal(loaded.cities.length, 3);
  assert.equal(loaded.cities[0].target, 120);
  assert.equal(loaded.errors.length, 0);

  const loadedDefault = loadCityContract(ROOT);
  assert.equal(loadedDefault.cities.length, 20);

  fs.writeFileSync(file, '{ broken json');
  const broken = loadCityContract(root);
  assert.equal(broken.source, 'invalid');
  assert.equal(broken.cities.length, 0);
  assert.ok(broken.errors.length > 0);
  assert.ok(!broken.errors.join(' ').includes('{ broken'));

  fs.writeFileSync(file, JSON.stringify([{ id: 'x', name: '北京市', prefix: 'x', bounds: [1, 2, 3], target: 1 }]));
  const invalid = loadCityContract(root);
  assert.equal(invalid.source, 'invalid');
  assert.equal(invalid.cities.length, 0);
  assert.ok(invalid.errors.length > 0);

  fs.rmSync(file);
  const missing = loadCityContract(root);
  assert.equal(missing.source, 'missing');
  assert.equal(missing.cities.length, 0);
  assert.ok(missing.errors[0].includes('data/cities.json'));
});

test('门店 ID 前缀：旧 store-sh-NNN 与新增 store-前缀-NNN 均可解析，深圳 sz 与苏州 su 不混用', () => {
  assert.deepEqual(parseStoreId('store-sh-001'), { valid: true, prefix: 'sh', number: 1 });
  assert.deepEqual(parseStoreId('store-bj-050'), { valid: true, prefix: 'bj', number: 50 });
  assert.deepEqual(parseStoreId('store-sz-012'), { valid: true, prefix: 'sz', number: 12 });
  assert.deepEqual(parseStoreId('store-su-012'), { valid: true, prefix: 'su', number: 12 });
  assert.equal(parseStoreId('store-su-012').prefix === parseStoreId('store-sz-012').prefix, false);
  assert.equal(parseStoreId('store-shanghai-1').valid, false);
  assert.equal(parseStoreId('bad-id').valid, false);

  const cities = loadCityContract(ROOT).cities;
  const shenzhenStore = baseStore({ id: 'store-sz-001', city: 'shenzhen', city_name: '深圳', latitude: 22.54, longitude: 114.06 });
  const resolved = resolveStoreCity(shenzhenStore, cities);
  assert.equal(resolved.city_id, 'shenzhen');
  assert.equal(resolved.issues.includes('CITY_PREFIX_MISMATCH'), false);

  const mismatch = baseStore({ id: 'store-sz-002', city: 'suzhou', city_name: '苏州', latitude: 31.3, longitude: 120.6 });
  const mismatchInfo = resolveStoreCity(mismatch, cities);
  assert.equal(mismatchInfo.city_id, 'suzhou');
  assert.ok(mismatchInfo.issues.includes('CITY_PREFIX_MISMATCH'));
});

test('固定隔离 fixture 离线扫描：5 家门店、目标缺口、分类计数，且门店对象不被修改', (t) => {
  const root = writeWeeklyFixture(t);
  const targetFile = path.join(root, 'data/stores/store-sh-001.json');
  const before = fs.readFileSync(targetFile, 'utf8');
  const baseline = collectBaseline(root, { today: '2026-12-30' });
  assert.equal(baseline.totals.stores_total, 5);
  assert.equal(baseline.totals.stores_in_contract, 5);
  assert.equal(baseline.totals.unknown_city_stores, 0);
  assert.equal(baseline.totals.invalid_files, 0);
  assert.equal(baseline.totals.city_target_total, 540);
  assert.equal(baseline.totals.coverage_source, 'store-coverage');
  // 源库 5 家：可见 4（含待核 1 家已过期），合格 3；目标缺口只按合格门店核算。
  assert.equal(baseline.totals.visible_stores, 4);
  assert.equal(baseline.totals.eligible_stores, 3);
  assert.equal(baseline.totals.pending_stores, 1);
  assert.equal(baseline.totals.target_gap_total, 537);
  const sh = baseline.by_city.find((c) => c.city_id === 'shanghai');
  assert.equal(sh.total, 4);
  assert.equal(sh.visible, 3);
  assert.equal(sh.eligible, 2);
  assert.equal(sh.pending, 1);
  assert.equal(sh.target, 100);
  assert.equal(sh.target_gap, 98);
  assert.equal(sh.stale, 1);
  assert.ok(sh.evidence_gap > 0);
  assert.ok(sh.manual_check > 0);
  assert.deepEqual(sh.status_counts, { open: 3, closed: 1 });
  const bj = baseline.by_city.find((c) => c.city_id === 'beijing');
  assert.equal(bj.total, 1);
  assert.equal(bj.visible, 1);
  assert.equal(bj.eligible, 1);
  assert.equal(bj.target_gap, 49);
  assert.equal(baseline.totals.stores_total, baseline.stores.length);
  assert.equal(fs.readFileSync(targetFile, 'utf8'), before);
});

test('真实仓库数据一致性：门店数与文件数一致、目标缺口与契约自洽，且不改写文件', () => {
  const before = fs.readFileSync(path.join(ROOT, 'data/stores/store-sh-001.json'), 'utf8');
  const files = fs.readdirSync(path.join(ROOT, 'data/stores')).filter((f) => f.endsWith('.json'));
  const baseline = collectBaseline(ROOT, { today: '2026-12-30' });
  assert.equal(baseline.totals.stores_total, baseline.stores.length);
  assert.equal(baseline.totals.stores_in_contract, baseline.stores.length - baseline.totals.unknown_city_stores);
  assert.equal(baseline.totals.city_target_total, baseline.by_city.reduce((sum, c) => sum + c.target, 0));
  assert.equal(
    baseline.totals.target_gap_total,
    baseline.by_city.reduce((sum, c) => sum + c.target_gap, 0)
  );
  // 真实数据：源库数不等于达标数；可见与合格必须分开计数，目标缺口只按合格核算。
  // 不写死门店数量（扩店后仍稳定），改为与同一份 coverage 统计口径逐项一致。
  assert.equal(baseline.totals.coverage_source, 'store-coverage');
  assert.equal(
    baseline.totals.visible_stores,
    baseline.by_city.reduce((sum, c) => sum + c.visible, 0)
  );
  assert.equal(
    baseline.totals.eligible_stores,
    baseline.by_city.reduce((sum, c) => sum + c.eligible, 0)
  );
  assert.equal(
    baseline.totals.pending_stores,
    baseline.by_city.reduce((sum, c) => sum + c.pending, 0)
  );
  const coverage = analyzeCoverage({ root: ROOT, now: '2026-12-30' });
  for (const entry of coverage.metrics) {
    const bucket = baseline.by_city.find((c) => c.city_id === entry.id);
    assert.ok(bucket, `周报缺少城市 ${entry.id}`);
    assert.equal(bucket.visible, entry.visible, entry.id);
    assert.equal(bucket.eligible, entry.eligible, entry.id);
    assert.equal(bucket.pending, entry.pending, entry.id);
  }
  assert.equal(baseline.totals.visible_stores, coverage.totals.visible);
  assert.equal(baseline.totals.eligible_stores, coverage.totals.eligible);
  assert.equal(baseline.totals.pending_stores, coverage.totals.pending);
  assert.ok(baseline.totals.eligible_stores <= baseline.totals.visible_stores);
  assert.ok(baseline.totals.visible_stores <= baseline.totals.stores_in_contract);
  for (const bucket of baseline.by_city) {
    assert.equal(bucket.target_gap, Math.max(0, bucket.target - bucket.eligible), bucket.city_id);
    assert.equal(bucket.meets_target, bucket.eligible >= bucket.target, bucket.city_id);
  }
  const validFiles = baseline.stores.length;
  assert.ok(files.length >= validFiles, '文件数应不小于成功解析的门店数');
  assert.equal(validFiles + baseline.totals.invalid_files, files.length);
  for (const bucket of baseline.by_city) {
    assert.equal(bucket.total, bucket.store_ids.length, bucket.city_id);
    assert.ok(bucket.target_gap >= 0, bucket.city_id);
    const statusTotal = Object.values(bucket.status_counts).reduce((s, n) => s + n, 0);
    assert.equal(statusTotal, bucket.total, bucket.city_id);
  }
  assert.equal(fs.readFileSync(path.join(ROOT, 'data/stores/store-sh-001.json'), 'utf8'), before);
});

test('分类与过期/闭店搬迁/证据缺失/恶意输入：合成门店与页面字符串注入均产出安全报告', (t) => {
  const root = tmpDir(t);
  fs.mkdirSync(path.join(root, 'data'), { recursive: true });
  fs.copyFileSync(path.join(ROOT, 'data/cities.json'), path.join(root, 'data/cities.json'));
  writeStore(root, baseStore({ id: 'store-bj-001' }));
  writeStore(root, baseStore({
    id: 'store-bj-002',
    name: '测试<script>alert(1)</script>|店`\u0007',
    last_verified_at: '2026-01-01',
    status: 'closed',
    arknights_level: 'unknown',
    verification: 'community-reported',
    sources: [{ type: 'official_account', title: '公告', url: 'https://x.com/?utm=1', published_at: '2025-01-01' }],
    notes: '已闭店，搬迁至新址待确认',
  }));
  writeStore(root, baseStore({
    id: 'store-bj-003',
    city: 'beijing',
    city_name: '北京',
    latitude: 10,
    longitude: 10,
    sources: [{ type: 'web_note', title: 'n', url: 'https://www.xiaohongshu.com/explore/aaaaaaaaaaaaaaaaaaaaaaaa', published_at: '2026-12-01' }],
  }));
  writeStore(root, baseStore({ id: 'store-sz-001', city: 'shenzhen', city_name: '深圳', latitude: 22.54, longitude: 114.06 }));
  writeStore(root, baseStore({ id: 'store-sz-002', city: 'suzhou', city_name: '苏州', latitude: 31.3, longitude: 120.6 }));
  fs.writeFileSync(path.join(root, 'data/stores/store-bad.json'), '{not-json');

  const baseline = collectBaseline(root, { today: '2026-12-30' });
  assert.equal(baseline.totals.stores_total, 5);
  assert.equal(baseline.totals.invalid_files, 1);
  const bj = baseline.by_city.find((c) => c.city_id === 'beijing');
  assert.equal(bj.total, 3);
  assert.equal(bj.stale, 1);
  assert.equal(bj.status_counts.closed, 1);
  assert.equal(bj.closure_keyword_hits, 1);
  assert.ok(bj.closure_store_ids.includes('store-bj-002'));
  assert.ok(bj.closure_store_ids.includes('store-bj-003') === false);
  const sz = baseline.by_city.find((c) => c.city_id === 'shenzhen');
  const su = baseline.by_city.find((c) => c.city_id === 'suzhou');
  assert.equal(sz.total, 1);
  assert.equal(su.total, 1);

  const store003 = baseline.stores.find((s) => s.id === 'store-bj-003');
  assert.ok(store003.gaps.includes('COORDINATES_OUT_OF_CITY_BOUNDS'));
  assert.ok(store003.manual_checks.includes('MANUAL_ONLY_PLATFORM'));
  const store002 = baseline.stores.find((s) => s.id === 'store-bj-002');
  assert.ok(store002.gaps.includes('STATUS_CLOSED'));
  assert.ok(store002.gaps.includes('EVIDENCE_MISSING') === false);
  assert.ok(store002.manual_checks.includes('CLOSURE_KEYWORD_IN_STORE_TEXT'));
  assert.ok(store002.manual_checks.includes('ARKNIGHTS_LEVEL_UNKNOWN'));
  assert.ok(store002.gaps.includes('EVIDENCE_DATE_MISSING') === false);
  assert.ok(store002.manual_checks.includes('MANUAL_ONLY_PLATFORM') === false);

  const report = buildReport(baseline, { now: new Date('2026-12-30T01:00:00Z'), online: false });
  const md = renderMarkdown(report);
  assert.ok(!md.includes('<script>'));
  assert.ok(!md.includes('|店`'));
  assert.ok(md.includes('闭店、搬迁') || md.includes('闭店'));
  assert.ok(!md.includes('utm=1'));
  assert.ok(!md.includes('https://x.com/?utm=1'));
  assert.ok(md.includes('疑似闭店/搬迁关键词'));
  const names = Object.keys(report.cities.reduce((acc, c) => ({ ...acc, [c.city_name]: 1 }), {}));
  assert.ok(names.includes('深圳') && names.includes('苏州'));
  assert.ok(!JSON.stringify(report).includes('<script'));
});

test('离线模式不触网：fetchImpl 若被调用将抛错，离线运行仍成功；数据文件保持不变', async (t) => {
  const beforeFiles = fs.readdirSync(path.join(ROOT, 'data/stores')).map((f) => {
    const p = path.join(ROOT, 'data/stores', f);
    return [f, fs.statSync(p).size, fs.statSync(p).mtimeMs];
  });
  let fetchCalled = 0;
  const result = await runWeeklyReview({
    root: ROOT,
    online: false,
    now: '2026-12-30T01:00:00Z',
    today: '2026-12-30',
    fetchImpl: () => {
      fetchCalled += 1;
      throw new Error('offline must not fetch');
    },
  });
  assert.equal(fetchCalled, 0);
  assert.equal(result.report.mode, 'offline');
  assert.equal(result.report.online, null);
  assert.equal(result.report.read_only, true);
  assert.ok(result.markdown.includes('未执行'));
  const afterFiles = fs.readdirSync(path.join(ROOT, 'data/stores')).map((f) => {
    const p = path.join(ROOT, 'data/stores', f);
    return [f, fs.statSync(p).size, fs.statSync(p).mtimeMs];
  });
  assert.deepEqual(afterFiles, beforeFiles);
});

test('CLI 参数解析：拒绝未知参数/任意 URL/控制字符/越界数字/写只读目录/重复参数', () => {
  assert.throws(() => parseArgs(['node', 'x', '--url', 'https://evil.example'], ROOT), /未知参数/);
  assert.throws(() => parseArgs(['node', 'x', '--online=1'], ROOT), /未知参数/);
  assert.throws(() => parseArgs(['node', 'x', '--max-requests', '999999'], ROOT), /超出范围/);
  assert.throws(() => parseArgs(['node', 'x', '--max-requests', '-1'], ROOT), /非负整数/);
  assert.throws(() => parseArgs(['node', 'x', '--timeout-ms', '0'], ROOT), /超出范围/);
  assert.throws(() => parseArgs(['node', 'x', '--today', '2026-13-99'], ROOT), /非法/);
  assert.throws(() => parseArgs(['node', 'x', '--now', 'not-a-date'], ROOT), /非法/);
  assert.throws(() => parseArgs(['node', 'x', '--output', 'x\ny'], ROOT), /控制字符/);
  assert.throws(() => parseArgs(['node', 'x', '--output', 'a'.repeat(500)], ROOT), /参数值非法/);
  assert.throws(() => parseArgs(['node', 'x', '--online', '--online'], ROOT), /重复参数/);
  const parsed = parseArgs(['node', 'x', '--online', '--json', '--max-branch-pages', '2', '--today', '2026-12-30'], ROOT);
  assert.equal(parsed.online, true);
  assert.equal(parsed.json, true);
  assert.equal(parsed.maxBranchPages, 2);
  assert.equal(parsed.today, '2026-12-30');
  assert.equal(CLI_DEFAULTS.online, false);

  // 只读目录保护：--output 指向 data/ 或 .git 被拒绝。
  const res = spawnSync(process.execPath, [CLI, '--output', path.join(ROOT, 'data/weekly-report.json')], { encoding: 'utf8' });
  assert.equal(res.status, 2);
  assert.ok(res.stderr.includes('拒绝写入只读目录'));
  assert.equal(fs.existsSync(path.join(ROOT, 'data/weekly-report.json')), false);
});

test('CLI 离线固定 fixture：stdout Markdown、JSON 与摘要文件写到临时目录，清理后无仓库写入', (t) => {
  const fixtureRoot = writeWeeklyFixture(t);
  const outDir = tmpDir(t);
  const reportFile = path.join(outDir, 'report.json');
  const summaryFile = path.join(outDir, 'summary.md');
  const res = spawnSync(
    process.execPath,
    [CLI, '--root', fixtureRoot, '--today', '2026-12-30', '--json', '--output', reportFile, '--summary-output', summaryFile],
    { encoding: 'utf8' }
  );
  assert.equal(res.status, 0, res.stderr);
  const report = JSON.parse(fs.readFileSync(reportFile, 'utf8'));
  assert.equal(report.mode, 'offline');
  assert.equal(report.city_contract.source, 'data/cities.json');
  assert.equal(report.city_contract.cities_total, 20);
  assert.equal(report.totals.stores_in_contract, 5);
  assert.equal(report.totals.city_target_total, 540);
  assert.equal(report.totals.visible_stores, 4);
  assert.equal(report.totals.eligible_stores, 3);
  assert.equal(report.totals.pending_stores, 1);
  assert.equal(report.totals.target_gap_total, 537);
  assert.equal(report.cities.length, 20);
  assert.ok(report.cities.every((c) => ['city_id', 'target', 'total', 'visible', 'eligible', 'pending', 'target_gap', 'stale', 'evidence_gap', 'manual_check', 'status_counts', 'closure_keyword_hits'].every((k) => k in c)));
  const md = fs.readFileSync(summaryFile, 'utf8');
  for (const heading of ['## 总览', '## 按城市分类', '## 过期门店', '## 疑似闭店/搬迁关键词', '## 证据缺失 / 需人工核实', '## 在线核对']) {
    assert.ok(md.includes(heading), `missing ${heading}`);
  }
  assert.ok(md.includes('源库 5 家，可见 4 家，合格 3 家，待核 1 家'));
  assert.ok(md.includes('目标合计 / 目标缺口（按合格门店核算） | 540 / 537'));
  assert.ok(md.includes('| 上海 | sh | 4 | 3 | 2 | 100 | 98 |'));
  assert.ok(res.stdout.includes('"generator": "arkmap-weekly-store-review"'));
  assert.ok(res.stderr.includes('mode=offline'));
  assert.ok(res.stderr.includes('stores=5 visible=4 eligible=3/540 pending=1 target_gap=537'));
});

test('CLI 离线真实基线：stdout JSON 与仓库实际文件数、城市契约和 coverage 统计自洽且无仓库写入', (t) => {
  const outDir = tmpDir(t);
  const reportFile = path.join(outDir, 'report.json');
  const storeFiles = fs.readdirSync(path.join(ROOT, 'data/stores')).filter((f) => f.endsWith('.json'));
  const res = spawnSync(
    process.execPath,
    [CLI, '--today', '2026-12-30', '--json', '--output', reportFile],
    { encoding: 'utf8' }
  );
  assert.equal(res.status, 0, res.stderr);
  const report = JSON.parse(fs.readFileSync(reportFile, 'utf8'));
  assert.equal(report.mode, 'offline');
  assert.equal(report.city_contract.source, 'data/cities.json');
  assert.equal(report.city_contract.cities_total, 20);
  assert.equal(report.totals.city_target_total, 540);
  assert.equal(report.totals.stores_in_contract, report.totals.stores_total - report.totals.unknown_city_stores);
  assert.equal(report.totals.stores_total + report.totals.invalid_files, storeFiles.length);
  assert.equal(report.cities.length, 20);
  assert.equal(report.cities.reduce((s, c) => s + c.total, 0), report.totals.stores_in_contract);
  assert.equal(report.totals.coverage_source, 'store-coverage');
  // 不绑定固定门店数量：与唯一 coverage 统计（真实数据）逐项一致，扩店后仍稳定。
  const coverage = analyzeCoverage({ root: ROOT, now: '2026-12-30' });
  assert.equal(report.totals.visible_stores, coverage.totals.visible);
  assert.equal(report.totals.eligible_stores, coverage.totals.eligible);
  assert.equal(report.totals.pending_stores, coverage.totals.pending);
  for (const metric of coverage.metrics) {
    const city = report.cities.find((c) => c.city_id === metric.id);
    assert.ok(city, metric.id);
    assert.equal(city.visible, metric.visible, metric.id);
    assert.equal(city.eligible, metric.eligible, metric.id);
    assert.equal(city.pending, metric.pending, metric.id);
    assert.equal(city.target_gap, Math.max(0, city.target - city.eligible), metric.id);
  }
  assert.equal(report.cities.reduce((s, c) => s + c.visible, 0), report.totals.visible_stores);
  assert.equal(report.cities.reduce((s, c) => s + c.eligible, 0), report.totals.eligible_stores);
  assert.equal(report.cities.reduce((s, c) => s + c.target_gap, 0), report.totals.target_gap_total);
  assert.ok(report.totals.stores_in_contract > 0);
  assert.ok(report.totals.eligible_stores <= report.totals.visible_stores);
  const expectedLine = `stores=${report.totals.stores_in_contract} visible=${report.totals.visible_stores} eligible=${report.totals.eligible_stores}/540 pending=${report.totals.pending_stores} target_gap=${report.totals.target_gap_total}`;
  assert.ok(res.stderr.includes(expectedLine));
  assert.doesNotMatch(res.stderr, /stores=\d+\/540/);
  assert.equal(fs.existsSync(path.join(ROOT, 'data/weekly-report.json')), false);
});

test('固定合成等价 fixture：56 源库 / 38 可见 / 38 合格 / 18 待核 / 540 目标 / 缺口 502 强断言', (t) => {
  const root = tmpDir(t, 'arkmap-weekly-56-');
  fs.mkdirSync(path.join(root, 'data/stores'), { recursive: true });
  fs.copyFileSync(path.join(ROOT, 'data/cities.json'), path.join(root, 'data/cities.json'));
  const shBase = { city: 'shanghai', city_name: '上海' };
  for (let i = 0; i < 38; i++) {
    const seq = String(i + 1).padStart(3, '0');
    writeStore(root, baseStore({
      id: `store-sh-${seq}`,
      ...shBase,
      name: `上海合格门店${seq}`,
      mall: `商场${seq}`,
      latitude: 31.0 + i * 0.01,
      longitude: 121.0 + i * 0.01,
      arknights_level: i < 25 ? 'some' : 'unknown',
      last_verified_at: '2026-12-20',
      sources: [
        { type: 'web_note', title: '公开笔记一', url: `https://example.invalid/n1-${seq}`, published_at: '2026-12-01' },
        { type: 'web_note', title: '公开笔记二', url: `https://example.invalid/n2-${seq}`, published_at: '2026-12-02' },
      ],
    }));
  }
  for (let i = 0; i < 18; i++) {
    const seq = String(i + 39).padStart(3, '0');
    writeStore(root, baseStore({
      id: `store-sh-${seq}`,
      ...shBase,
      name: `上海待核门店${seq}`,
      mall: `待核商场${seq}`,
      latitude: 31.5 + i * 0.01,
      longitude: 121.5 + i * 0.01,
      verification: 'community-reported',
      arknights_level: 'unknown',
      last_verified_at: '2026-12-20',
      sources: [
        { type: 'web_note', title: '社区反馈', url: `https://example.invalid/p-${seq}`, published_at: '2026-12-01' },
      ],
    }));
  }

  const baseline = collectBaseline(root, { today: '2026-12-30' });
  assert.equal(baseline.totals.stores_total, 56);
  assert.equal(baseline.totals.stores_in_contract, 56);
  assert.equal(baseline.totals.city_target_total, 540);
  assert.equal(baseline.totals.coverage_source, 'store-coverage');
  assert.equal(baseline.totals.visible_stores, 38);
  assert.equal(baseline.totals.eligible_stores, 38);
  assert.equal(baseline.totals.pending_stores, 18);
  assert.equal(baseline.totals.target_gap_total, 502);
  const sh = baseline.by_city.find((c) => c.city_id === 'shanghai');
  assert.equal(sh.total, 56);
  assert.equal(sh.visible, 38);
  assert.equal(sh.eligible, 38);
  assert.equal(sh.pending, 18);
  assert.equal(sh.target, 100);
  assert.equal(sh.target_gap, 62);
  const bj = baseline.by_city.find((c) => c.city_id === 'beijing');
  assert.equal(bj.total, 0);
  assert.equal(bj.target_gap, 50);

  const outDir = tmpDir(t);
  const reportFile = path.join(outDir, 'report.json');
  const summaryFile = path.join(outDir, 'summary.md');
  const res = spawnSync(
    process.execPath,
    [CLI, '--root', root, '--today', '2026-12-30', '--json', '--output', reportFile, '--summary-output', summaryFile],
    { encoding: 'utf8' }
  );
  assert.equal(res.status, 0, res.stderr);
  const report = JSON.parse(fs.readFileSync(reportFile, 'utf8'));
  assert.equal(report.totals.stores_in_contract, 56);
  assert.equal(report.totals.visible_stores, 38);
  assert.equal(report.totals.eligible_stores, 38);
  assert.equal(report.totals.pending_stores, 18);
  assert.equal(report.totals.target_gap_total, 502);
  const md = fs.readFileSync(summaryFile, 'utf8');
  assert.ok(md.includes('源库 56 家，可见 38 家，合格 38 家，待核 18 家'));
  assert.ok(md.includes('目标合计 / 目标缺口（按合格门店核算） | 540 / 502'));
  assert.ok(md.includes('| 上海 | sh | 56 | 38 | 38 | 100 | 62 |'));
  assert.ok(res.stderr.includes('stores=56 visible=38 eligible=38/540 pending=18 target_gap=502'));
  assert.ok(!res.stderr.includes('stores=56/540'));
});

test('扩店稳定性：真实数据临时副本 +3 家合格门店，周报与 coverage 同步 +3 且套件仍通过', (t) => {
  const root = tmpDir(t, 'arkmap-weekly-grow-');
  fs.mkdirSync(path.join(root, 'data/stores'), { recursive: true });
  fs.cpSync(path.join(ROOT, 'data/stores'), path.join(root, 'data/stores'), { recursive: true });
  fs.copyFileSync(path.join(ROOT, 'data/cities.json'), path.join(root, 'data/cities.json'));
  const shBase = { city: 'shanghai', city_name: '上海' };
  for (let i = 0; i < 3; i++) {
    writeStore(root, baseStore({
      id: `store-sh-${String(901 + i).padStart(3, '0')}`,
      ...shBase,
      name: `扩店测试门店${901 + i}`,
      mall: `扩店商场${901 + i}`,
      latitude: 31.8 + i * 0.01,
      longitude: 121.1 + i * 0.01,
      last_verified_at: '2026-12-20',
      sources: [
        { type: 'web_note', title: '公开笔记一', url: `https://example.invalid/grow-${i}-a`, published_at: '2026-12-01' },
        { type: 'web_note', title: '公开笔记二', url: `https://example.invalid/grow-${i}-b`, published_at: '2026-12-02' },
      ],
    }));
  }
  const real = analyzeCoverage({ root: ROOT, now: '2026-12-30' });
  const grown = analyzeCoverage({ root, now: '2026-12-30' });
  const baseline = collectBaseline(root, { today: '2026-12-30' });
  assert.equal(grown.totals.visible, real.totals.visible + 3);
  assert.equal(grown.totals.eligible, real.totals.eligible + 3);
  assert.equal(grown.totals.pending, real.totals.pending);
  assert.equal(baseline.totals.stores_total, real.totals.visible + real.totals.pending + 3);
  assert.equal(baseline.totals.visible_stores, grown.totals.visible);
  assert.equal(baseline.totals.eligible_stores, grown.totals.eligible);
  assert.equal(baseline.totals.pending_stores, grown.totals.pending);
  assert.equal(baseline.totals.target_gap_total, 540 - grown.totals.eligible);
  assert.equal(baseline.totals.stores_in_contract - grown.totals.eligible - grown.totals.pending, 0, '临时源库 = 可见 + 待核（当前无闭店/契约外）');
  const outDir = tmpDir(t);
  const reportFile = path.join(outDir, 'report.json');
  const res = spawnSync(
    process.execPath,
    [CLI, '--root', root, '--today', '2026-12-30', '--json', '--output', reportFile],
    { encoding: 'utf8' }
  );
  assert.equal(res.status, 0, res.stderr);
  const report = JSON.parse(fs.readFileSync(reportFile, 'utf8'));
  assert.equal(report.totals.stores_in_contract, baseline.totals.stores_in_contract);
  assert.equal(report.totals.visible_stores, grown.totals.visible);
  assert.equal(report.totals.eligible_stores, grown.totals.eligible);
  assert.equal(report.totals.pending_stores, grown.totals.pending);
  assert.equal(report.totals.target_gap_total, 540 - grown.totals.eligible);
  assert.ok(!res.stderr.includes(`stores=${report.totals.stores_in_contract}/540`));
  // 真实仓库文件不被修改（临时副本扩展不影响源数据）。
  const realBaseline = collectBaseline(ROOT, { today: '2026-12-30' });
  assert.equal(realBaseline.totals.stores_in_contract, real.totals.visible + real.totals.pending);
});

test('工作流护栏：cron 周一 01:00 UTC、workflow_dispatch、最小只读权限、无写操作/无秘密/无任意 URL', () => {
  const text = fs.readFileSync(path.join(ROOT, '.github/workflows/weekly-store-review.yml'), 'utf8');
  assert.match(text, /^on:\n  schedule:\n    # .*\n    - cron: "0 1 \* \* 1"\n  workflow_dispatch:/m);
  const onBlock = text.slice(text.indexOf('on:'), text.indexOf('permissions:'));
  assert.doesNotMatch(onBlock, /pull_request/);
  assert.doesNotMatch(onBlock, /issues:/);
  assert.doesNotMatch(onBlock, /push:/);
  assert.match(text, /^permissions:\n  contents: read$/m);
  const jobsBlock = text.slice(text.indexOf('jobs:'));
  assert.match(jobsBlock, /permissions:\n      contents: read/);
  assert.doesNotMatch(text, /contents:\s*write/);
  assert.doesNotMatch(text, /issues:\s*write/);
  assert.doesNotMatch(text, /pages:\s*write/);
  assert.doesNotMatch(text, /actions:\s*write/);
  assert.doesNotMatch(text, /secrets\./);
  assert.doesNotMatch(text, /GITHUB_TOKEN/);
  assert.doesNotMatch(text, /git\s+(commit|push)/);
  assert.doesNotMatch(text, /\bgh\s+/);
  assert.doesNotMatch(text, /issue.*create|comment/i);
  assert.doesNotMatch(text, /upload-pages|deploy-pages|pages\.yml|build-deploy-data/);
  assert.match(text, /persist-credentials: false/);
  assert.match(text, /timeout-minutes: 10/);
  assert.match(text, /cancel-in-progress: false/);
  assert.match(text, /GITHUB_STEP_SUMMARY/);
  assert.match(text, /actions\/upload-artifact@v4/);
  assert.match(text, /node scripts\/weekly-store-review\.mjs/);
  assert.doesNotMatch(text, /node scripts\/weekly-store-review\.mjs[^\n]*https?:\/\//);
  assert.doesNotMatch(text, /--url\b/);
  assert.match(text, /REVIEW_MODE" = "online"/);
  assert.match(text, /--online --json/);
  // 手动输入的 mode 只能解析为固定枚举，不能拼入命令。
  const runBlocks = [...text.matchAll(/^        run: \|\n((?:          .*\n)+)/gm)].map((m) => m[1]);
  assert.ok(runBlocks.length >= 3);
  for (const body of runBlocks) {
    assert.doesNotMatch(body, /\$\{\{\s*inputs\./);
    assert.doesNotMatch(body, /\beval\b/);
  }
});
