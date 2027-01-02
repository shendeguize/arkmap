import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const VISIBLE_VERIFICATIONS = new Set(['corroborated', 'reviewed', 'published', 'dormant']);

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function readJsonDir(dir) {
  return fs
    .readdirSync(dir)
    .filter((name) => name.endsWith('.json'))
    .sort()
    .map((name) => readJson(path.join(dir, name)));
}

function listFiles(dir, base = dir) {
  const out = [];
  for (const name of fs.readdirSync(dir)) {
    const full = path.join(dir, name);
    if (fs.statSync(full).isDirectory()) out.push(...listFiles(full, base));
    else out.push(path.relative(base, full).replaceAll(path.sep, '/'));
  }
  return out.sort();
}

// 独立从源数据推导上海公开集合，不读取构建产物自证。
function sourceSnapshot(root) {
  const stores = readJsonDir(path.join(root, 'data/stores'));
  const observations = readJsonDir(path.join(root, 'data/observations'));
  const allBoxes = readJsonDir(path.join(root, 'data/catalog/boxes'));
  const shanghaiStores = stores.filter((s) => s.city === 'shanghai');
  const shanghaiIds = new Set(shanghaiStores.map((s) => s.id));
  const shanghaiObservations = observations.filter((o) => shanghaiIds.has(o.store_id));
  const visibleStores = shanghaiStores.filter(
    (s) => VISIBLE_VERIFICATIONS.has(s.verification) && s.status !== 'closed'
  );
  const visibleIds = new Set(visibleStores.map((s) => s.id));
  const visibleObservations = shanghaiObservations.filter((o) => visibleIds.has(o.store_id));
  const hiddenStores = shanghaiStores.filter((s) => !visibleIds.has(s.id));
  const hiddenObservations = shanghaiObservations.filter((o) => !visibleIds.has(o.store_id));
  const storeCity = new Map(stores.map((s) => [s.id, s.city]));
  const shanghaiBoxes = new Set();
  const otherBoxes = new Set();
  for (const obs of observations) {
    const ids = Array.isArray(obs.box_ids) ? obs.box_ids : [];
    if (storeCity.get(obs.store_id) === 'shanghai') {
      for (const id of ids) shanghaiBoxes.add(id);
    } else {
      for (const id of ids) otherBoxes.add(id);
    }
  }
  const boxes = allBoxes.filter((b) => !(otherBoxes.has(b.id) && !shanghaiBoxes.has(b.id)));
  return {
    stores,
    visibleStores,
    visibleObservations,
    hiddenStores,
    hiddenObservations,
    boxes,
    nonShanghaiStores: stores.filter((s) => s.city !== 'shanghai'),
  };
}

function makeTempRepo(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'arkmap-legacy-build-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  for (const rel of ['scripts', 'data', 'schemas']) {
    fs.cpSync(path.join(ROOT, rel), path.join(dir, rel), { recursive: true });
  }
  fs.copyFileSync(path.join(ROOT, 'package.json'), path.join(dir, 'package.json'));
  const nodeModules = path.join(ROOT, 'node_modules');
  if (fs.existsSync(nodeModules)) fs.symlinkSync(nodeModules, path.join(dir, 'node_modules'), 'dir');
  return dir;
}

function runBuild(dir) {
  execFileSync(process.execPath, ['scripts/build-datasets.mjs'], {
    cwd: dir,
    env: { ...process.env },
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  return readJson(path.join(dir, 'data/manifest/manifest.json'));
}

function bumpRecord(file, marker) {
  const record = readJson(file);
  record.notes = `${record.notes || ''}${marker}`;
  fs.writeFileSync(file, JSON.stringify(record, null, 2) + '\n');
}

function versionHash(version) {
  assert.match(version, /^\d{4}\.\d{2}\.\d{2}-[a-f0-9]{8}$/);
  return version.split('-')[1];
}

test('旧版 JS 构建：上海公开计数与 Go 一致，版本哈希排除待核记录', (t) => {
  const dir = makeTempRepo(t);
  const snapshot = sourceSnapshot(dir);
  assert.ok(snapshot.hiddenStores.length > 0, '源数据应保留待核门店用于验证公开计数');
  assert.ok(snapshot.hiddenObservations.length > 0, '源数据应保留关联隐藏门店的目击用于验证公开计数');
  assert.ok(snapshot.nonShanghaiStores.length > 0, '源数据应包含其他城市门店用于验证兼容范围');

  const manifest = runBuild(dir);
  assert.equal(manifest.counts.stores, snapshot.visibleStores.length);
  assert.equal(manifest.counts.visible_stores, snapshot.visibleStores.length);
  assert.equal(manifest.counts.observations, snapshot.visibleObservations.length);
  assert.equal(manifest.counts.boxes, snapshot.boxes.length);
  assert.equal(manifest.counts.cities, 1);
  assert.deepEqual(Object.keys(manifest.cities), ['shanghai']);
  assert.equal(manifest.cities.shanghai.store_count, snapshot.visibleStores.length);

  const city = readJson(path.join(dir, 'miniprogram/data/cities/shanghai.json'));
  assert.equal(city.store_count, snapshot.visibleStores.length);
  assert.equal(city.observation_count, snapshot.visibleObservations.length);
  assert.deepEqual(
    city.stores.map((s) => s.id).sort(),
    snapshot.visibleStores.map((s) => s.id).sort()
  );
  assert.deepEqual(
    city.observations.map((o) => o.id).sort(),
    snapshot.visibleObservations.map((o) => o.id).sort()
  );

  const expectedDetailFiles = snapshot.visibleStores.map((s) => `${s.id}.json`).sort();
  assert.deepEqual(listFiles(path.join(dir, 'miniprogram/data/stores')), expectedDetailFiles);
  assert.deepEqual(listFiles(path.join(dir, 'dist/stores')), expectedDetailFiles);
  for (const store of snapshot.nonShanghaiStores) {
    assert.ok(!expectedDetailFiles.includes(`${store.id}.json`), `不应输出其他城市门店 ${store.id}`);
  }
  for (const store of snapshot.hiddenStores) {
    assert.ok(!expectedDetailFiles.includes(`${store.id}.json`), `不应输出待核门店 ${store.id}`);
  }

  const pending = readJson(path.join(dir, 'review/data/pending.json'));
  assert.deepEqual(
    pending.stores.map((s) => s.id).sort(),
    snapshot.hiddenStores.map((s) => s.id).sort()
  );
  assert.deepEqual(
    pending.observations.map((o) => o.id).sort(),
    snapshot.hiddenObservations.map((o) => o.id).sort()
  );
  const overview = readJson(path.join(dir, 'review/data/overview.json'));
  assert.deepEqual(overview.counts, manifest.counts);
  assert.equal(overview.pending_store_count, snapshot.hiddenStores.length);

  const hash = versionHash(manifest.version);
  const hiddenStore = snapshot.hiddenStores[0];
  const hiddenObs = snapshot.hiddenObservations[0];
  bumpRecord(path.join(dir, 'data/stores', `${hiddenStore.id}.json`), '（隐藏门店变更）');
  bumpRecord(path.join(dir, 'data/observations', `${hiddenObs.id}.json`), '（隐藏目击变更）');
  const afterHidden = runBuild(dir);
  assert.equal(
    versionHash(afterHidden.version),
    hash,
    '待核门店/目击变化不应改变公开版本哈希'
  );
  assert.equal(afterHidden.counts.stores, snapshot.visibleStores.length);
  assert.equal(afterHidden.counts.observations, snapshot.visibleObservations.length);

  const visibleStore = snapshot.visibleStores[0];
  bumpRecord(path.join(dir, 'data/stores', `${visibleStore.id}.json`), '（公开门店变更）');
  const afterVisible = runBuild(dir);
  assert.notEqual(
    versionHash(afterVisible.version),
    hash,
    '公开门店变化应改变公开版本哈希'
  );
});
