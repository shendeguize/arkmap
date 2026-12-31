import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { ensureEmptyCity, expectedBoxes } from './helpers/mini-city-expectations.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(import.meta.url);
const SNAPSHOT = path.join(ROOT, 'miniprogram/snapshots/national.js');
const SCRIPT = path.join(ROOT, 'scripts/build-mini-national.mjs');
const VISIBLE = new Set(['corroborated', 'reviewed', 'published', 'dormant']);
const FORBIDDEN = new Set([
  'review', 'reviewed_by', 'source_issue', 'approved_payload_hash', 'published_version',
  'openid', 'token', 'secret', 'password', 'phone', 'email',
]);

function loadSourceExpectations() {
  const cities = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/cities.json'), 'utf8'));
  const visible = new Set(['corroborated', 'reviewed', 'published', 'dormant']);
  const visibleByCity = {};
  for (const city of cities) visibleByCity[city.id] = 0;
  const pendingIds = [];
  for (const file of fs.readdirSync(path.join(ROOT, 'data/stores'))) {
    const store = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/stores', file), 'utf8'));
    if (visible.has(store.verification) && store.status !== 'closed') {
      visibleByCity[store.city] = (visibleByCity[store.city] || 0) + 1;
    } else {
      pendingIds.push(store.id);
    }
  }
  const totalVisible = Object.values(visibleByCity).reduce((sum, n) => sum + n, 0);
  return { cities, visibleByCity, pendingIds, totalVisible };
}

function loadNational(fresh = true) {
  if (fresh) {
    for (const key of Object.keys(require.cache)) {
      if (key.includes(`${path.sep}miniprogram${path.sep}`)) delete require.cache[key];
    }
  }
  return require('../miniprogram/utils/national.js');
}

function loadSnapshot() {
  const raw = JSON.parse(fs.readFileSync(SNAPSHOT, 'utf8').replace(/^module\.exports = /, '').replace(/;\n$/, ''));
  // 快照体积敏感字段使用确定性压缩编码；此处解码回与旧格式一致的对象再断言。
  return require('../miniprogram/utils/snapshot-codec.js').decodeSnapshot(raw);
}

function spawnBuild(args, options = {}) {
  const res = execFileSync(process.execPath, [SCRIPT, ...args], {
    cwd: ROOT,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    ...options,
  });
  return res;
}

function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'arkmap-mini-national-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function buildWebInto(t, now) {
  const tempRoot = tempDir(t);
  for (const rel of ['data', 'schemas']) {
    fs.symlinkSync(path.join(ROOT, rel), path.join(tempRoot, rel), 'dir');
  }
  execFileSync('go', ['run', './cmd/arkmap', 'build', '--web'], {
    cwd: ROOT,
    env: { ...process.env, ARKMAP_ROOT: tempRoot, ARKMAP_NOW: now },
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  return path.join(tempRoot, 'dist-web');
}

test('全国快照：全目录城市含空城、可见门店与源契约一致、盒号与待核隔离', () => {
  const national = loadNational();
  const snapshot = loadSnapshot();
  const expected = loadSourceExpectations();
  assert.equal(national.version(), snapshot.version);
  assert.match(national.version(), /^\d{4}\.\d{2}\.\d{2}-[a-f0-9]{8}$/);
  const cities = national.listCities();
  assert.equal(cities.length, expected.cities.length);
  assert.deepEqual(cities.map((c) => c.id), expected.cities.map((c) => c.id));
  const byId = Object.fromEntries(cities.map((c) => [c.id, c]));
  for (const city of expected.cities) {
    assert.equal(byId[city.id].name, city.name);
    assert.equal(byId[city.id].count, expected.visibleByCity[city.id] || 0, `城市门店数应与源投影一致: ${city.id}`);
    assert.equal(byId[city.id].target, city.target);
    assert.deepEqual(byId[city.id].bounds, city.bounds);
  }
  assert.ok(expected.pendingIds.length > 0, '源数据应包含待核实门店以验证隔离');
  const emptyCityCount = cities.filter((c) => c.count === 0).length;
  assert.equal(emptyCityCount, expected.cities.filter((c) => (expected.visibleByCity[c.id] || 0) === 0).length, '空城数量应与源投影一致');
  const boxes = national.boxes();
  assert.ok(boxes.length > 0);
  assert.equal(new Set(boxes.map((b) => b.id)).size, boxes.length);
  assert.equal(national.allStores().length, expected.totalVisible);
  assert.equal(national.defaultCity(), 'shanghai');
  assert.equal(snapshot.schema, 1);
  assert.equal(snapshot.manifest.counts.stores, expected.totalVisible);
  assert.equal(snapshot.manifest.counts.visible_stores, expected.totalVisible);
  const totalObs = Object.values(snapshot.packages).reduce((sum, pkg) => sum + pkg.observations.length, 0);
  assert.equal(snapshot.manifest.counts.observations, totalObs);
  assert.equal(snapshot.manifest.counts.boxes, boxes.length);
  assert.equal(snapshot.cities.length, expected.cities.length);
  assert.equal(Object.keys(snapshot.packages).length, expected.cities.length);
  assert.ok(snapshot.cities.every((c) => snapshot.packages[c.id]));
  const expectedManifestCities = expected.cities.filter((c) => (expected.visibleByCity[c.id] || 0) > 0);
  assert.deepEqual(Object.keys(snapshot.manifest.cities).sort(), expectedManifestCities.map((c) => c.id).sort());
  const expectedManifestCityCount = expectedManifestCities.length;
  assert.equal(snapshot.manifest.counts.cities, expectedManifestCityCount);
  // 旧 78 店快照不得作为当前结果。
  assert.notEqual(snapshot.version, '2026.12.30-742ea255');
  assert.ok(expected.totalVisible !== 78 || snapshot.version !== '2026.12.30-f8074fd3', '不得沿用旧 78 店版本快照');
});
test('全国快照：不可见待核门店与私密字段不出现', () => {
  const snapshot = loadSnapshot();
  const snapshotIds = new Set(Object.keys(snapshot.stores));
  const expected = loadSourceExpectations();
  const pendingIds = expected.pendingIds;
  assert.ok(pendingIds.length > 0, '源数据应包含待核实门店以验证隔离');
  for (const id of pendingIds) {
    assert.equal(snapshotIds.has(id), false, `待核门店不得进入快照: ${id}`);
    assert.equal(snapshot.stores[id], undefined);
  }
  for (const [id, store] of Object.entries(snapshot.stores)) {
    assert.equal(VISIBLE.has(store.verification), true, `${id} verification`);
    assert.notEqual(store.status, 'closed', `${id} status`);
    assert.equal(store.id, id);
  }
  for (const city of snapshot.cities) {
    for (const store of snapshot.packages[city.id].stores) {
      assert.equal(VISIBLE.has(store.verification), true);
      assert.notEqual(store.status, 'closed');
      assert.equal(store.city, city.id);
    }
  }
  const detect = (value, where) => {
    if (Array.isArray(value)) {
      value.forEach((item, i) => detect(item, `${where}[${i}]`));
      return;
    }
    if (!value || typeof value !== 'object') return;
    for (const [key, child] of Object.entries(value)) {
      assert.equal(FORBIDDEN.has(key), false, `快照含禁止字段 ${key} @ ${where}`);
      detect(child, `${where}.${key}`);
    }
  };
  detect(snapshot, 'snapshot');
  const text = fs.readFileSync(SNAPSHOT, 'utf8');
  assert.doesNotMatch(text, /github_pat_|ghp_|-----BEGIN [A-Z ]*PRIVATE KEY-----/);
});

test('全国快照：单份紧凑 CommonJS、位于独立路径且大小受控', () => {
  const text = fs.readFileSync(SNAPSHOT, 'utf8');
  assert.ok(text.startsWith('module.exports = {'));
  assert.ok(text.endsWith('};\n'));
  assert.equal(text.trim().split('\n').length, 1, '快照应为单行紧凑输出');
  assert.equal(text.includes('  '), false, '不应带缩进');
  const size = Buffer.byteLength(text);
  assert.ok(size < 400 * 1024, `快照过大: ${size}`);
  assert.equal(fs.existsSync(path.join(ROOT, 'miniprogram/data/national.js')), false);
  assert.equal(path.dirname(SNAPSHOT).endsWith('miniprogram/snapshots'), true);
});

test('全国快照：与现有 Go build --web 公开产物逐店一致', (t) => {
  const snapshot = loadSnapshot();
  const webDir = buildWebInto(t, snapshot.generated_at);
  const webManifest = JSON.parse(fs.readFileSync(path.join(webDir, 'manifest.json'), 'utf8'));
  const webIndex = JSON.parse(fs.readFileSync(path.join(webDir, 'index.json'), 'utf8'));
  const webCatalog = JSON.parse(fs.readFileSync(path.join(webDir, 'catalog/boxes.json'), 'utf8'));
  assert.equal(webManifest.version, snapshot.version);
  assert.equal(webIndex.version, snapshot.version);
  assert.equal(webCatalog.version, snapshot.version);
  const expected = loadSourceExpectations();
  assert.equal(Object.keys(webManifest.cities).length, expected.cities.filter((c) => (expected.visibleByCity[c.id] || 0) > 0).length);
  assert.equal(fs.readdirSync(path.join(webDir, 'stores')).length, expected.totalVisible);
  assert.deepEqual(snapshot.manifest, webManifest);

  for (const city of webIndex.cities) {
    const national = loadNational(false).city(city.id);
    assert.equal(national.city, city.id);
    assert.equal(national.cityPkg.store_count, city.count);
    assert.equal(national.cityPkg.stores.length, city.count);
    if (city.count === 0) {
      assert.deepEqual(national.cityPkg.stores, []);
      assert.deepEqual(national.cityPkg.observations, []);
      assert.equal(webManifest.cities[city.id], undefined);
      continue;
    }
    const webPkg = JSON.parse(fs.readFileSync(path.join(webDir, webManifest.cities[city.id].file), 'utf8'));
    assert.deepEqual(national.cityPkg.stores, webPkg.stores);
    assert.deepEqual(national.cityPkg.observations, webPkg.observations);
    assert.equal(national.cityPkg.version, webPkg.version);
    assert.equal(national.cityPkg.generated_at, webPkg.generated_at);
    assert.equal(national.cityPkg.updated_at, webPkg.updated_at);
    for (const store of webPkg.stores) {
      const webDetail = JSON.parse(fs.readFileSync(path.join(webDir, 'stores', `${store.id}.json`), 'utf8'));
      const result = loadNational(false).detail(store.id);
      assert.deepEqual(result.detail, webDetail, `每店详情应与网页一致: ${store.id}`);
      assert.equal(result.source, 'bundled');
      assert.equal(result.stale, false);
      assert.equal(loadNational(false).cityOf(store.id), city.id);
      assert.deepEqual(loadNational(false).store(store.id), store);
    }
  }
  assert.deepEqual(loadNational(false).boxes(), webCatalog.boxes);
});

test('全国快照：空城不回退串城，受控 ID 与异常拒绝', (t) => {
  ensureEmptyCity(t);
  const national = loadNational();
  const emptyCities = national.listCities().filter((city) => city.count === 0);
  assert.ok(emptyCities.length > 0, '至少应有一个空城（真实空城或隔离 fixture）');
  for (const empty of emptyCities) {
    const result = national.city(empty.id);
    assert.equal(result.city, empty.id);
    assert.equal(result.cityPkg.city, empty.id);
    assert.equal(result.cityPkg.store_count, 0);
    assert.deepEqual(result.cityPkg.stores, []);
    assert.deepEqual(result.cityPkg.observations, []);
    assert.equal(result.source, 'bundled');
    assert.equal(result.stale, false);
    assert.equal(result.catalog.boxes.length, expectedBoxes().length);
  }
  assert.throws(() => national.city('nope'), /城市数据不存在/);
  assert.throws(() => national.city(''), /城市 ID 无效/);
  assert.throws(() => national.city('../shanghai'), /城市 ID 无效/);
  assert.throws(() => national.city('__proto__'), /城市 ID 无效/);
  assert.throws(() => national.city('shanghai/x'), /城市 ID 无效/);
  assert.throws(() => national.store('../store-sh-001'), /门店 ID 无效/);
  assert.throws(() => national.detail('__proto__'), /门店 ID 无效/);
  assert.throws(() => national.cityOf('store-sh-001/..'), /门店 ID 无效/);
  assert.equal(national.store('store-none-999'), null);
  assert.equal(national.detail('store-none-999'), null);
  assert.equal(national.cityOf('store-none-999'), null);
  const nonEmptyCity = national.listCities().find((city) => city.count > 0);
  assert.ok(nonEmptyCity, '至少应有一个非空城市');
  const result = national.city(nonEmptyCity.id);
  assert.deepEqual(Object.keys(result).sort(), ['catalog', 'city', 'cityPkg', 'manifest', 'source', 'stale']);
  assert.deepEqual(Object.keys(result.cityPkg).sort(), [
    'city', 'city_name', 'generated_at', 'observation_count', 'observations',
    'store_count', 'stores', 'updated_at', 'version',
  ]);
  const sampleStore = result.cityPkg.stores[0];
  const detailResult = national.detail(sampleStore.id);
  assert.deepEqual(Object.keys(detailResult).sort(), ['detail', 'source', 'stale']);
  // 返回副本，外部修改不会污染快照。
  result.cityPkg.stores[0].name = 'mutated';
  detailResult.detail.name = 'mutated';
  assert.notEqual(national.city(nonEmptyCity.id).cityPkg.stores[0].name, 'mutated');
  assert.notEqual(national.detail(sampleStore.id).detail.name, 'mutated');
});

test('全国快照：生成可重复、--check 能发现快照滞后', (t) => {
  const dir = tempDir(t);
  const outA = path.join(dir, 'a.js');
  const outB = path.join(dir, 'b.js');
  spawnBuild(['--out', outA]);
  spawnBuild(['--out', outB]);
  const a = fs.readFileSync(outA);
  const b = fs.readFileSync(outB);
  assert.ok(a.equals(b), '重复构建字节应完全一致');
  assert.ok(a.equals(fs.readFileSync(SNAPSHOT)), '仓内快照应为最新构建结果');
  const hashA = crypto.createHash('sha256').update(a).digest('hex');
  const hashB = crypto.createHash('sha256').update(b).digest('hex');
  assert.equal(hashA, hashB);

  const check = spawnBuild(['--check']);
  assert.match(check, /snapshot OK/);

  const stale = path.join(dir, 'stale.js');
  fs.writeFileSync(stale, 'module.exports = {};\n');
  let failed = null;
  try {
    spawnBuild(['--check', '--out', stale]);
  } catch (err) {
    failed = err;
  }
  assert.ok(failed, '--check 应对滞后快照返回非零');
  assert.notEqual(failed.status, 0);
  assert.match(String(failed.stderr || failed.message), /snapshot stale/);
});

test('全国快照：仅从显式 web 目录生成，不直接扫描源库且缺文件即失败', (t) => {
  const snapshot = loadSnapshot();
  const webDir = buildWebInto(t, snapshot.generated_at);
  const dir = tempDir(t);
  const out = path.join(dir, 'from-web.js');
  const res = spawnBuild(['--source', webDir, '--out', out]);
  assert.match(res, /snapshot written/);
  assert.ok(fs.readFileSync(out).equals(fs.readFileSync(SNAPSHOT)), '同源 web 产物应得到相同字节');

  const broken = path.join(dir, 'broken-web');
  fs.cpSync(webDir, broken, { recursive: true });
  const target = path.join(broken, 'stores', 'store-bj-001.json');
  fs.rmSync(target);
  let failed = null;
  try {
    spawnBuild(['--source', broken, '--out', path.join(dir, 'broken.js')]);
  } catch (err) {
    failed = err;
  }
  assert.ok(failed, '缺少门店详情应失败');
  assert.notEqual(failed.status, 0);
  assert.match(String(failed.stderr || failed.message), /文件不存在/);

  const extra = path.join(dir, 'extra-web');
  fs.cpSync(webDir, extra, { recursive: true });
  fs.writeFileSync(path.join(extra, 'stores', 'store-pending-999.json'), '{}');
  let unexpected = null;
  try {
    spawnBuild(['--source', extra, '--out', path.join(dir, 'extra.js')]);
  } catch (err) {
    unexpected = err;
  }
  assert.ok(unexpected, '未声明文件应失败');
  assert.notEqual(unexpected.status, 0);
  assert.match(String(unexpected.stderr || unexpected.message), /未声明的公开文件/);

  let missing = null;
  try {
    spawnBuild(['--source', path.join(dir, 'missing-web'), '--out', path.join(dir, 'missing.js')]);
  } catch (err) {
    missing = err;
  }
  assert.ok(missing, '不存在的数据源应失败');
  assert.notEqual(missing.status, 0);
});

test('全国快照：隐私校验针对解码后全量对象，且不因 Base64 原文误判', async (t) => {
  const { renderSnapshot, stableStringify } = await import('../scripts/build-mini-national.mjs');
  const codec = require('../miniprogram/utils/snapshot-codec.js');
  const base = {
    schema: 1,
    version: '2026.12.31-554e2d4b',
    generated_at: '2026-12-30T19:12:23Z',
    cities: [{ id: 'shanghai', name: '上海', prefix: 'sh', bounds: [0, 0, 1, 1], target: 1, count: 1 }],
    manifest: { version: '2026.12.31-554e2d4b', generated_at: '2026-12-30T19:12:23Z' },
    catalog: { version: '2026.12.31-554e2d4b', generated_at: '2026-12-30T19:12:23Z', boxes: [] },
    packages: {
      shanghai: {
        city: 'shanghai', city_name: '上海', version: '2026.12.31-554e2d4b',
        generated_at: '2026-12-30T19:12:23Z', updated_at: '2026-12-30T19:12:23Z',
        store_count: 1, observation_count: 0,
        stores: [{ id: 'store-sh-001', name: '正常门店 😀', city: 'shanghai' }],
        observations: [],
      },
    },
    stores: {
      'store-sh-001': {
        id: 'store-sh-001', name: '正常门店 😀', city: 'shanghai',
        sources: [{ type: 'official_site', url: 'https://example.invalid/a' }],
        notes: '',
      },
    },
  };
  // 解码后含隐私内容（编码负载中）必须被拒绝。
  const privateSnap = JSON.parse(JSON.stringify(base));
  privateSnap.stores['store-sh-001'].notes = '联系 13800138000';
  assert.throws(() => renderSnapshot(privateSnap), /疑似包含隐私内容/);
  const privatePkg = JSON.parse(JSON.stringify(base));
  privatePkg.packages.shanghai.observations = [{ id: 'o1', notes: 'wxid_abcdef123456' }];
  assert.throws(() => renderSnapshot(privatePkg), /疑似包含隐私内容/);
  // 合法快照正常渲染，解码后与输入逐字段一致（含 emoji）。
  const content = renderSnapshot(base);
  const parsed = JSON.parse(content.replace(/^module\.exports = /, '').replace(/;\n$/, ''));
  const decoded = codec.decodeSnapshot(parsed);
  assert.deepEqual(decoded.stores, base.stores);
  assert.deepEqual(decoded.packages, base.packages);
  assert.equal(decoded.packages.shanghai.stores[0].name, '正常门店 😀');

  // 构造一个“Base64 原文随机命中隐私正则、但解码后对象完全干净”的快照：
  // 校验应通过（隐私只按解码后对象判断，不按 Base64 原文误判）。
  function makeAtoms(count, seed) {
    let s = seed;
    const rnd = () => { s = (s * 1103515245 + 12345) & 0x7fffffff; return s; };
    const arr = [];
    for (let i = 0; i < count; i += 1) {
      arr.push(String.fromCharCode(97 + (rnd() % 26)) + String.fromCharCode(97 + (rnd() % 26)) + i);
    }
    return arr;
  }
  let benign = null;
  for (let n = 0; n < 200 && !benign; n += 1) {
    const arr = makeAtoms(157, 12345 + n);
    const candidate = JSON.parse(JSON.stringify(base));
    candidate.packages.shanghai.observations = [{ id: 'obs-1', notes: arr.join(',') }];
    const encoded = codec.encodeSnapshot(candidate);
    if (codec.decodeSnapshot(encoded).packages.shanghai.observations[0].notes !== arr.join(',')) continue;
    const { privacyFindings } = await import('../scripts/lib/io.mjs');
    if (privacyFindings(encoded.payload).length > 0) benign = candidate;
  }
  assert.ok(benign, '应能构造 Base64 原文命中隐私正则的合法快照用于回归');
  const benignContent = renderSnapshot(benign);
  const benignDecoded = codec.decodeSnapshot(
    JSON.parse(benignContent.replace(/^module\.exports = /, '').replace(/;\n$/, ''))
  );
  assert.equal(benignDecoded.packages.shanghai.observations[0].notes, benign.packages.shanghai.observations[0].notes);
  assert.equal(benignContent, `module.exports = ${stableStringify(codec.encodeSnapshot(benign))};\n`);

  // --check 对解码后含隐私的快照同样拒绝。
  const dir = tempDir(t);
  const privateOut = path.join(dir, 'private.js');
  const encodedPrivate = codec.encodeSnapshot(privateSnap);
  fs.writeFileSync(privateOut, `module.exports = ${stableStringify(encodedPrivate)};\n`);
  let checkErr = null;
  try {
    spawnBuild(['--check', '--out', privateOut]);
  } catch (err) {
    checkErr = err;
  }
  assert.ok(checkErr, '--check 应拒绝解码后含隐私内容的快照');
  assert.match(String(checkErr.stderr || checkErr.message), /疑似包含隐私内容/);
});
