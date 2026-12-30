import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { checkBundledData } from '../scripts/check-bundled-data.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const readJson = (rel) => JSON.parse(read(rel));

function git(cwd, ...args) {
  return execFileSync('git', args, { cwd, encoding: 'utf8' });
}

function makeRepo(t, { manifest, cities = {}, details = {}, readme = true } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'arkmap-bundled-data-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  git(root, 'init', '-q');
  git(root, 'config', 'user.email', 'fixture@example.invalid');
  git(root, 'config', 'user.name', 'fixture');
  const write = (rel, value) => {
    const full = path.join(root, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, `${JSON.stringify(value, null, 2)}\n`);
  };
  if (manifest !== null) write('miniprogram/data/manifest.json', manifest);
  for (const [rel, value] of Object.entries(cities)) write(`miniprogram/data/${rel}`, value);
  for (const [rel, value] of Object.entries(details)) write(`miniprogram/data/${rel}`, value);
  if (readme) fs.writeFileSync(path.join(root, 'README.md'), 'fixture\n');
  git(root, 'add', '-A');
  git(root, 'commit', '-q', '-m', 'fixture');
  return {
    root,
    write,
    commit: () => {
      git(root, 'add', '-A');
      git(root, 'commit', '-q', '-m', 'next');
    },
  };
}

function fixtureManifest(city = 'shanghai') {
  return { version: '2026.12.30-deadbeef', cities: { [city]: { file: `cities/${city}.json` } } };
}

test('check-bundled-data：HEAD 城市包引用完整时通过，不依赖工作树构建产物', (t) => {
  const { root } = makeRepo(t, {
    manifest: fixtureManifest(),
    cities: { 'cities/shanghai.json': { stores: [{ id: 'store-sh-001' }] } },
    details: { 'stores/store-sh-001.json': { id: 'store-sh-001' } },
  });
  const report = checkBundledData({ root });
  assert.equal(report.stores, 1);
  assert.deepEqual(report.cities, ['shanghai']);
});

test('check-bundled-data：城市包引用但 HEAD 未提交门店详情时失败', (t) => {
  const { root } = makeRepo(t, {
    manifest: fixtureManifest(),
    cities: { 'cities/shanghai.json': { stores: [{ id: 'store-sh-001' }, { id: 'store-sh-063' }] } },
    details: { 'stores/store-sh-001.json': { id: 'store-sh-001' } },
  });
  assert.throws(
    () => checkBundledData({ root }),
    /已提交小程序快照检查失败.*miniprogram\/data\/stores\/store-sh-063\.json/s
  );
});

test('check-bundled-data：缺失文件即使工作树后来补上也会失败，因为核对的是 HEAD', (t) => {
  const { root, write } = makeRepo(t, {
    manifest: fixtureManifest(),
    cities: { 'cities/shanghai.json': { stores: [{ id: 'store-sh-001' }, { id: 'store-sh-063' }] } },
    details: { 'stores/store-sh-001.json': { id: 'store-sh-001' } },
  });
  write('miniprogram/data/stores/store-sh-063.json', { id: 'store-sh-063' });
  assert.throws(() => checkBundledData({ root }), /store-sh-063\.json/);
});

test('check-bundled-data：补提交后再次检查通过', (t) => {
  const { root, write, commit } = makeRepo(t, {
    manifest: fixtureManifest(),
    cities: { 'cities/shanghai.json': { stores: [{ id: 'store-sh-063' }] } },
  });
  assert.throws(() => checkBundledData({ root }), /store-sh-063\.json/);
  write('miniprogram/data/stores/store-sh-063.json', { id: 'store-sh-063' });
  commit();
  assert.equal(checkBundledData({ root }).stores, 1);
});

test('check-bundled-data：缺少 manifest、城市包、非法 JSON 与详情 id 不匹配均失败', (t) => {
  const noManifest = makeRepo(t, { manifest: null });
  assert.throws(() => checkBundledData({ root: noManifest.root }), /缺少文件 miniprogram\/data\/manifest\.json/);

  const noCity = makeRepo(t, { manifest: fixtureManifest() });
  assert.throws(() => checkBundledData({ root: noCity.root }), /cities\/shanghai\.json/);

  const badDetailId = makeRepo(t, {
    manifest: fixtureManifest(),
    cities: { 'cities/shanghai.json': { stores: [{ id: 'store-sh-001' }] } },
    details: { 'stores/store-sh-001.json': { id: 'store-other' } },
  });
  assert.throws(() => checkBundledData({ root: badDetailId.root }), /门店详情 id 不匹配/);

  const badManifest = makeRepo(t, { manifest: null });
  fs.mkdirSync(path.join(badManifest.root, 'miniprogram/data'), { recursive: true });
  fs.writeFileSync(path.join(badManifest.root, 'miniprogram/data/manifest.json'), '{broken\n');
  git(badManifest.root, 'add', 'miniprogram/data/manifest.json');
  git(badManifest.root, 'commit', '-q', '-m', 'broken manifest');
  assert.throws(() => checkBundledData({ root: badManifest.root }), /manifest\.json 不是合法 JSON/);
});

test('仓库当前已提交快照完整', () => {
  const report = checkBundledData({ root: ROOT });
  assert.ok(report.stores > 0);
  assert.ok(report.cities.includes('shanghai'));
});

test('npm run check 包含已提交快照预检；CI/Pages 将在构建前运行预检且 CI 感知 miniprogram/data', () => {
  const pkg = readJson('package.json');
  assert.match(pkg.scripts.check, /npm run check:bundled/);
  assert.equal(pkg.scripts['check:bundled'], 'node scripts/check-bundled-data.mjs');

  const ci = read('.github/workflows/ci.yml');
  const pages = read('.github/workflows/pages.yml');
  const ciPaths = ci.slice(ci.indexOf('paths:' ), ci.indexOf('permissions:'));
  assert.ok(ciPaths.includes('"miniprogram/data/**"'), 'CI push paths 缺少 miniprogram/data/**');
  const ciCheck = ci.indexOf('npm run check:bundled');
  assert.ok(ciCheck >= 0);
  assert.ok(ciCheck < ci.indexOf('npm run check\n') || ciCheck < ci.indexOf('npm test\n'));
  const ciBuild = ci.indexOf('npm run build\n');
  assert.ok(ciCheck < ciBuild, 'CI 应在 build 之前检查已提交快照');

  const pagesCheck = pages.indexOf('node scripts/check-bundled-data.mjs');
  const pagesBuild = pages.indexOf('go run ./cmd/arkmap build\n');
  assert.ok(pagesCheck >= 0 && pagesBuild >= 0 && pagesCheck < pagesBuild, 'Pages 必须在开始 build 前检查已提交版本');
});
