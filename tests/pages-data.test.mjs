import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import {
  DATA_DIR,
  HUB_FILES,
  dataBaseUrlFor,
  writeStagedSite,
  verifyStagedSite,
  buildStagedSite,
} from '../scripts/pages-data.mjs';
import { createWxMock, flush, loadMiniModule, clearMiniCache } from './helpers/miniprogram-harness.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SNAPSHOT = path.join(ROOT, 'miniprogram/data');
const HUB_SOURCE = path.join(ROOT, 'review');
const SOURCE_DATA = path.join(ROOT, 'data');
const VISIBLE_VERIFICATIONS = new Set(['corroborated', 'reviewed', 'published', 'dormant']);
const SITE_URL = 'https://shendeguize.github.io/arkmap';

function sha256(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function makeFixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'arkmap-pages-data-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const source = path.join(dir, 'dist');
  const hub = path.join(dir, 'review');
  const out = path.join(dir, 'site');
  fs.mkdirSync(path.join(source, 'catalog'), { recursive: true });
  fs.mkdirSync(path.join(source, 'cities'), { recursive: true });
  fs.mkdirSync(path.join(source, 'stores'), { recursive: true });
  fs.copyFileSync(path.join(SNAPSHOT, 'manifest.json'), path.join(source, 'manifest.json'));
  fs.copyFileSync(path.join(SNAPSHOT, 'catalog/boxes.json'), path.join(source, 'catalog/boxes.json'));
  fs.copyFileSync(path.join(SNAPSHOT, 'cities/shanghai.json'), path.join(source, 'cities/shanghai.json'));
  for (const name of fs.readdirSync(path.join(SNAPSHOT, 'stores'))) {
    if (name.endsWith('.json')) {
      fs.copyFileSync(path.join(SNAPSHOT, 'stores', name), path.join(source, 'stores', name));
    }
  }
  // 模拟数据源中的未公开/临时文件。
  fs.writeFileSync(path.join(source, '.env'), 'GITHUB_TOKEN=ghp_should_never_be_published_000000\n');
  fs.writeFileSync(path.join(source, 'notes.txt'), 'private notes\n');
  fs.writeFileSync(
    path.join(source, 'stores', 'store-sh-007.json'),
    JSON.stringify({ id: 'store-sh-007', verification: 'community-reported', status: 'open', city: 'shanghai', name: '待核实门店' }) + '\n'
  );

  fs.mkdirSync(path.join(hub, 'data'), { recursive: true });
  copyHubFiles(hub);
  // 协作台目录中的非白名单/敏感文件不得进入站点。
  fs.writeFileSync(path.join(hub, '.env'), 'SECRET=1\n');
  fs.writeFileSync(path.join(hub, 'secret.json'), '{"token":"x"}\n');
  fs.writeFileSync(path.join(hub, 'data', 'pending-extra.json'), '{"secret":true}\n');
  return { dir, source, hub, out };
}

// 仅把工作树 review/ 的真实白名单文件复制到测试临时目录；任一缺失即失败，不生成占位资源。
function copyHubFiles(hub) {
  for (const rel of HUB_FILES) {
    const src = path.join(HUB_SOURCE, rel);
    const dest = path.join(hub, rel);
    assert.ok(fs.existsSync(src) && fs.statSync(src).isFile(), `缺少真实协作台资源: review/${rel}`);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.copyFileSync(src, dest);
  }
}

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function fixtureVersion() {
  const manifest = readJson(path.join(SNAPSHOT, 'manifest.json'));
  assert.match(manifest.version, /^\d{4}\.\d{2}\.\d{2}-[a-f0-9]{8}$/);
  return manifest.version;
}

// 独立锚点：从 data/ 源数据推导期望数量，不读取打包产物/manifest 自证。
function readJsonDir(dir) {
  return fs
    .readdirSync(dir)
    .filter((name) => name.endsWith('.json'))
    .sort()
    .map((name) => readJson(path.join(dir, name)));
}

function sourceData() {
  const stores = readJsonDir(path.join(SOURCE_DATA, 'stores'));
  const observations = readJsonDir(path.join(SOURCE_DATA, 'observations'));
  const allBoxes = readJsonDir(path.join(SOURCE_DATA, 'catalog/boxes'));
  // 默认 Go build 保持上海兼容：只统计上海源门店与这些门店的目击。
  const shanghaiStores = stores.filter((s) => s.city === 'shanghai');
  const shanghaiIds = new Set(shanghaiStores.map((s) => s.id));
  const shanghaiObservations = observations.filter((o) => shanghaiIds.has(o.store_id));
  const visibleStores = shanghaiStores.filter(
    (s) => VISIBLE_VERIFICATIONS.has(s.verification) && s.status !== 'closed'
  );
  const visibleIds = new Set(visibleStores.map((s) => s.id));
  const visibleObservations = shanghaiObservations.filter((o) => visibleIds.has(o.store_id));
  // 上海视角盒号：未被其它城市门店目击独占引用的盒号（未引用或上海有引用均保留），
  // 与 Go filterLegacyShanghaiData 规则一致，不能假设源库盒号总数就是上海数。
  const storeCity = new Map(stores.map((s) => [s.id, s.city]));
  const shBoxes = new Set();
  const nonShBoxes = new Set();
  for (const obs of observations) {
    const ids = Array.isArray(obs.box_ids) ? obs.box_ids : [];
    if (storeCity.get(obs.store_id) === 'shanghai') {
      for (const id of ids) shBoxes.add(id);
    } else {
      for (const id of ids) nonShBoxes.add(id);
    }
  }
  const boxes = allBoxes.filter((b) => !(nonShBoxes.has(b.id) && !shBoxes.has(b.id)));
  return {
    stores,
    observations,
    allBoxes,
    boxes,
    shanghaiStores,
    shanghaiObservations,
    visibleStores,
    visibleObservations,
  };
}

function fixtureCounts() {
  const { stores, observations, shanghaiStores, shanghaiObservations, visibleStores, visibleObservations } = sourceData();
  return {
    stores: shanghaiStores.length,
    allStores: stores.length,
    visibleStores: visibleStores.length,
    observations: shanghaiObservations.length,
    allObservations: observations.length,
    cityStores: visibleStores.length,
    cityObservations: visibleObservations.length,
    catalogBoxes: sourceData().boxes.length,
    boxes: sourceData().boxes.length,
  };
}

const SOURCE_COUNTS = fixtureCounts();
const SNAPSHOT_STORES = SOURCE_COUNTS.visibleStores;
const SNAPSHOT_BOXES = SOURCE_COUNTS.catalogBoxes;
const SNAPSHOT_OBSERVATIONS = SOURCE_COUNTS.cityObservations;

function listFiles(dir, base = dir) {
  const out = [];
  for (const name of fs.readdirSync(dir)) {
    const full = path.join(dir, name);
    if (fs.statSync(full).isDirectory()) out.push(...listFiles(full, base));
    else out.push(path.relative(base, full).replaceAll(path.sep, '/'));
  }
  return out.sort();
}

test('pages 数据锚点：期望计数由 data/ 源数据推导，与快照及盒号关联一致', () => {
  const counts = fixtureCounts();
  const { stores, observations, boxes, shanghaiStores, shanghaiObservations, visibleStores, visibleObservations } = sourceData();
  const manifest = readJson(path.join(SNAPSHOT, 'manifest.json'));
  const city = readJson(path.join(SNAPSHOT, 'cities/shanghai.json'));
  const catalog = readJson(path.join(SNAPSHOT, 'catalog/boxes.json'));

  // 源数据自洽：可见门店由 verification/status 推导，观测只含可见门店。
  // 默认 Go build 保持上海兼容且只统计公开可见记录：manifest 计数不含待核/闭店记录。
  assert.equal(counts.stores, shanghaiStores.length);
  assert.equal(counts.visibleStores, visibleStores.length);
  assert.equal(counts.observations, shanghaiObservations.length);
  assert.equal(counts.cityObservations, visibleObservations.length);
  assert.equal(counts.catalogBoxes, boxes.length);
  assert.ok(counts.visibleStores <= counts.stores);
  assert.ok(counts.cityObservations <= counts.observations);
  assert.ok(shanghaiStores.some((s) => !VISIBLE_VERIFICATIONS.has(s.verification)), '应存在待核门店用于区分可见性');
  assert.ok(
    shanghaiObservations.some((o) => !visibleObservations.includes(o)),
    '应存在关联待核门店的目击用于区分可见性'
  );

  // 快照与源数据一致，而不是快照 manifest 自证。
  assert.equal(manifest.counts.stores, counts.visibleStores);
  assert.equal(manifest.counts.visible_stores, counts.visibleStores);
  assert.equal(manifest.counts.observations, counts.cityObservations);
  assert.equal(manifest.counts.boxes, counts.catalogBoxes);
  assert.equal(city.stores.length, counts.cityStores);
  assert.equal(city.observations.length, counts.cityObservations);
  assert.equal(catalog.boxes.length, counts.catalogBoxes);
  assert.deepEqual(
    city.stores.map((s) => s.id).sort(),
    visibleStores.map((s) => s.id).sort()
  );
  assert.deepEqual(
    city.observations.map((o) => o.id).sort(),
    visibleObservations.map((o) => o.id).sort()
  );
  assert.deepEqual(catalog.boxes.map((b) => b.id).sort(), boxes.map((b) => b.id).sort());

  // 具体数据锚点：store-sh-051 关联 54.0；52.0 为品牌公告，无分店级证据，当前无可见门店关联。
  const visibleIds = new Set(visibleStores.map((s) => s.id));
  const boxByNo = new Map(boxes.map((b) => [b.box_no, b]));
  const obsWithBox = (boxId) => observations.filter((o) => (o.box_ids || []).includes(boxId));
  const box54 = boxByNo.get('54.0');
  assert.ok(box54, '54.0 盒号应存在');
  const obs54 = obsWithBox(box54.id);
  assert.ok(obs54.length > 0);
  assert.ok(obs54.every((o) => visibleIds.has(o.store_id)));
  assert.ok(obs54.some((o) => o.store_id === 'store-sh-051'));
  const store51 = stores.find((s) => s.id === 'store-sh-051');
  assert.ok(store51 && visibleIds.has(store51.id));
  assert.ok(city.stores.find((s) => s.id === 'store-sh-051').box_ids.includes(box54.id));
  const detail51 = readJson(path.join(SNAPSHOT, 'stores/store-sh-051.json'));
  assert.ok(detail51.boxes.some((b) => b.box_no === '54.0'));

  const box52 = boxByNo.get('52.0');
  assert.ok(box52, '52.0 盒号应存在');
  const visibleStores52 = [...new Set(obsWithBox(box52.id).map((o) => o.store_id))].filter((id) => visibleIds.has(id)).sort();
  assert.deepEqual(visibleStores52, [], '52.0 仅品牌公告、无分店级证据，不再关联可见门店');
  const obs52 = obsWithBox(box52.id);
  assert.equal(obs52.length, 0, '52.0 不应保留任何分店目击关联');
  // 品牌公告记录仍保留真实日期、来源与历史备注，仅解除盒号关联。
  const rawObs52 = ['obs-sh-013', 'obs-sh-014', 'obs-sh-015', 'obs-sh-016'].map((id) =>
    readJson(path.join(SOURCE_DATA, 'observations', `${id}.json`))
  );
  for (const obs of rawObs52) {
    assert.deepEqual(obs.box_ids, [], `${obs.id} 应解除 box-pass-52 关联`);
    assert.equal(obs.observed_at, '2026-08-29', `${obs.id} 保留真实日期`);
    assert.equal(obs.source_url, 'https://www.sina.cn/news/detail/5337193763833605.html', `${obs.id} 保留公告来源`);
    assert.match(obs.notes, /未证实本分店/, `${obs.id} 备注写明品牌公告`);
    assert.match(obs.notes, /52\.0/, `${obs.id} 备注保留盒号`);
  }
});

test('pages 数据打包：临时目录生成站点、manifest/城市/详情可用且只含白名单文件', (t) => {
  const { source, hub, out } = makeFixture(t);
  const result = writeStagedSite({ source, hub, out });
  const expectedVersion = fixtureVersion();
  assert.equal(result.version, expectedVersion);
  assert.deepEqual(result.cities, ['shanghai']);
  assert.equal(result.stores, SNAPSHOT_STORES);
  assert.equal(result.boxes, SNAPSHOT_BOXES);

  const files = listFiles(out);
  for (const rel of HUB_FILES) assert.ok(files.includes(rel), `协作台文件应存在: ${rel}`);
  assert.ok(!files.includes('.env'));
  assert.ok(!files.includes('secret.json'));
  assert.ok(!files.includes('data/pending-extra.json'));
  assert.ok(!files.some((f) => f.includes('store-sh-007')));
  assert.ok(!files.some((f) => f.startsWith('dist/')));

  const manifest = readJson(path.join(out, DATA_DIR, 'manifest.json'));
  assert.equal(manifest.version, expectedVersion);
  assert.deepEqual(Object.keys(manifest).sort(), ['catalog', 'cities', 'counts', 'generated_at', 'version']);
  assert.equal(manifest.counts.visible_stores, SNAPSHOT_STORES);
  assert.equal(manifest.counts.cities, 1);
  assert.equal(manifest.cities.shanghai.store_count, SNAPSHOT_STORES);
  assert.equal(manifest.cities.shanghai.file, 'cities/shanghai.json');
  const cityBuf = fs.readFileSync(path.join(out, DATA_DIR, 'cities/shanghai.json'));
  assert.equal(sha256(cityBuf), manifest.cities.shanghai.sha256);
  assert.equal(cityBuf.length, manifest.cities.shanghai.size);
  const city = JSON.parse(cityBuf.toString('utf8'));
  assert.equal(city.version, expectedVersion);
  assert.equal(city.stores.length, SNAPSHOT_STORES);
  assert.ok(city.stores.every((s) => ['corroborated', 'reviewed', 'published', 'dormant'].includes(s.verification)));
  assert.ok(city.stores.every((s) => s.status !== 'closed'));
  const catalogBuf = fs.readFileSync(path.join(out, DATA_DIR, 'catalog/boxes.json'));
  assert.equal(sha256(catalogBuf), manifest.catalog.sha256);
  const catalog = readJson(path.join(out, DATA_DIR, 'catalog/boxes.json'));
  assert.equal(catalog.version, expectedVersion);
  assert.equal(catalog.boxes.length, SNAPSHOT_BOXES);

  const detail = readJson(path.join(out, DATA_DIR, 'stores/store-sh-001.json'));
  assert.equal(detail.id, 'store-sh-001');
  assert.ok(Array.isArray(detail.sources) && detail.sources.length >= 2);
  assert.ok(Array.isArray(detail.observations) && detail.observations.length >= 1);
  assert.ok(Array.isArray(detail.boxes));
  assert.equal(detail.review, undefined);
  for (const rel of files.filter((f) => f.endsWith('.json'))) {
    const text = fs.readFileSync(path.join(out, rel), 'utf8');
    assert.ok(!/ghp_|github_pat_|SECRET=|"review"\s*:|"reviewed_by"|"source_issue"/.test(text), `${rel} 不得含敏感字段/密钥`);
  }
  assert.deepEqual(verifyStagedSite(out), {
    version: result.version,
    cities: ['shanghai'],
    stores: SNAPSHOT_STORES,
    boxes: SNAPSHOT_BOXES,
    files: files.length,
  });
});

test('pages 数据打包：重复打包仅逐文件完全相同时只读幂等返回，差异/多余文件拒绝且保留哨兵', (t) => {
  const { source, hub, out } = makeFixture(t);
  const first = writeStagedSite({ source, hub, out });
  const snapshot = Object.fromEntries(listFiles(out).map((rel) => [rel, sha256(fs.readFileSync(path.join(out, rel)))]));

  // 相同输入重复打包：逐文件完全相同，只读幂等返回，不清空、不重写。
  fs.writeFileSync(path.join(source, 'stores', 'store-sh-007.json'), '{"id":"store-sh-007"}\n');
  const second = writeStagedSite({ source, hub, out });
  assert.deepEqual(second, first);
  const after = Object.fromEntries(listFiles(out).map((rel) => [rel, sha256(fs.readFileSync(path.join(out, rel)))]));
  assert.deepEqual(after, snapshot);

  // 既存非空目录含额外哨兵：必须拒绝，哨兵与既有文件原样保留。
  const sentinelExtra = path.join(out, 'stale.txt');
  fs.writeFileSync(sentinelExtra, 'old\n');
  assert.throws(() => writeStagedSite({ source, hub, out }), /拒绝覆盖/);
  assert.equal(fs.readFileSync(sentinelExtra, 'utf8'), 'old\n');
  assert.deepEqual(
    Object.fromEntries(listFiles(out).filter((rel) => rel !== 'stale.txt').map((rel) => [rel, sha256(fs.readFileSync(path.join(out, rel)))])),
    snapshot
  );
  fs.rmSync(sentinelExtra);

  // 既有文件内容变化（源更新）：必须拒绝，不覆盖旧内容。
  const cityFile = path.join(source, 'cities/shanghai.json');
  const changed = readJson(cityFile);
  changed.stores[0].name = `${changed.stores[0].name}·新版`;
  const changedBuf = Buffer.from(JSON.stringify(changed, null, 2) + '\n');
  fs.writeFileSync(cityFile, changedBuf);
  const manifest = readJson(path.join(source, 'manifest.json'));
  manifest.cities.shanghai.sha256 = sha256(changedBuf);
  manifest.cities.shanghai.size = changedBuf.length;
  fs.writeFileSync(path.join(source, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
  const outCityBefore = fs.readFileSync(path.join(out, DATA_DIR, 'cities/shanghai.json'));
  assert.throws(() => writeStagedSite({ source, hub, out }), /拒绝覆盖/);
  assert.ok(fs.readFileSync(path.join(out, DATA_DIR, 'cities/shanghai.json')).equals(outCityBefore));
});

function makeFixtureInto(root) {
  const source = path.join(root, 'dist');
  const hub = path.join(root, 'review');
  const out = path.join(root, 'site');
  fs.mkdirSync(path.join(source, 'catalog'), { recursive: true });
  fs.mkdirSync(path.join(source, 'cities'), { recursive: true });
  fs.mkdirSync(path.join(source, 'stores'), { recursive: true });
  fs.copyFileSync(path.join(SNAPSHOT, 'manifest.json'), path.join(source, 'manifest.json'));
  fs.copyFileSync(path.join(SNAPSHOT, 'catalog/boxes.json'), path.join(source, 'catalog/boxes.json'));
  fs.copyFileSync(path.join(SNAPSHOT, 'cities/shanghai.json'), path.join(source, 'cities/shanghai.json'));
  for (const name of fs.readdirSync(path.join(SNAPSHOT, 'stores'))) {
    if (name.endsWith('.json')) fs.copyFileSync(path.join(SNAPSHOT, 'stores', name), path.join(source, 'stores', name));
  }
  copyHubFiles(hub);
  return { source, hub, out };
}

function makeSandbox(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'arkmap-pages-sandbox-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return { root, ...makeFixtureInto(root) };
}

test('pages 数据打包：负面回归 - 非空目录/.git/cwd/祖先/根/软链/非法参数全部拒绝且哨兵保留', (t) => {
  const { root, source, hub, out } = makeSandbox(t);
  const sentinel = path.join(root, 'sentinel.txt');
  fs.writeFileSync(sentinel, 'keep-me\n');
  const expectReject = (fn, re, label) => {
    assert.throws(fn, re, label);
    assert.equal(fs.readFileSync(sentinel, 'utf8'), 'keep-me\n', `${label}: 哨兵必须保留`);
    assert.ok(fs.existsSync(sentinel), `${label}: 哨兵文件必须存在`);
  };

  // 非空输出目录（含哨兵）→ 拒绝且内容不变。
  const nonEmpty = path.join(root, 'nonempty');
  fs.mkdirSync(nonEmpty);
  fs.writeFileSync(path.join(nonEmpty, 'keep.txt'), 'keep-me\n');
  expectReject(
    () => writeStagedSite({ source, hub, out: nonEmpty }),
    /拒绝覆盖/,
    '非空目录'
  );
  assert.equal(fs.readFileSync(path.join(nonEmpty, 'keep.txt'), 'utf8'), 'keep-me\n');

  // 含 .git 的路径 → 拒绝。
  expectReject(() => writeStagedSite({ source, hub, out: path.join(root, '.git') }), /\.git/, '.git 目录');
  expectReject(() => writeStagedSite({ source, hub, out: path.join(root, '.git', 'nested') }), /\.git/, '.git 子路径');
  assert.ok(!fs.existsSync(path.join(root, '.git')), '.git 路径不得被创建');

  // 当前目录、仓库源目录、文件系统根 → 拒绝；cwd 祖先用 CLI 在沙盒内验证（见下）。
  expectReject(() => writeStagedSite({ source, hub, out: process.cwd() }), /当前目录或其祖先|仓库源目录/, 'cwd 自身');
  expectReject(() => writeStagedSite({ source, hub, out: path.parse(root).root }), /不安全/, '根目录');
  const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  expectReject(() => writeStagedSite({ source, hub, out: repoRoot }), /仓库源目录|当前目录/, '仓库源目录');

  // 输出与源/协作台重叠（含子/父路径）→ 拒绝，源与协作台内容不变。
  expectReject(() => writeStagedSite({ source, hub, out: source }), /重叠/, 'out=source');
  expectReject(() => writeStagedSite({ source, hub, out: path.join(source, 'nested') }), /重叠/, 'out 在 source 内');
  expectReject(() => writeStagedSite({ source, hub, out: path.dirname(source) }), /重叠/, 'out 是 source 祖先');
  expectReject(() => writeStagedSite({ source, hub, out: hub }), /重叠/, 'out=hub');
  assert.ok(fs.existsSync(path.join(source, 'manifest.json')));
  assert.ok(fs.existsSync(path.join(hub, 'index.html')));

  // 符号链接（直接指向空目录 / 父目录为软链）→ 拒绝，不跟随、不删除链接目标。
  const realEmpty = path.join(root, 'real-empty');
  fs.mkdirSync(realEmpty);
  const linkOut = path.join(root, 'link-out');
  fs.symlinkSync(realEmpty, linkOut);
  expectReject(() => writeStagedSite({ source, hub, out: linkOut }), /符号链接/, '输出软链');
  assert.ok(fs.lstatSync(linkOut).isSymbolicLink(), '软链本身必须保留');
  assert.equal(fs.readdirSync(realEmpty).length, 0, '软链目标不得被写入或删除');
  const realParent = path.join(root, 'real-parent');
  fs.mkdirSync(realParent);
  const linkParent = path.join(root, 'link-parent');
  fs.symlinkSync(realParent, linkParent);
  expectReject(
    () => writeStagedSite({ source, hub, out: path.join(linkParent, 'site') }),
    /符号链接/,
    '父目录软链'
  );
  assert.equal(fs.readdirSync(realParent).length, 0);

  // 空值/缺失参数 → 拒绝。
  expectReject(() => writeStagedSite({ source, hub, out: '' }), /不能为空/, '空 out');
  expectReject(() => writeStagedSite({ source, hub, out: '   ' }), /不能为空/, '空白 out');
  expectReject(() => writeStagedSite({ source, hub, out: undefined }), /不能为空/, '缺失 out');
  expectReject(() => writeStagedSite({ source: '', hub, out }), /不能为空/, '空 source');
  expectReject(() => writeStagedSite({ source, hub: '', out }), /不能为空/, '空 hub');

  // 打包失败（数据损坏）→ 不留部分输出、不删哨兵、无残留临时目录。
  const broken = makeFixtureInto(path.join(root, 'broken'));
  fs.appendFileSync(path.join(broken.source, 'cities/shanghai.json'), ' ');
  expectReject(
    () => writeStagedSite({ source: broken.source, hub: broken.hub, out: broken.out }),
    /sha256 不一致/,
    '打包失败'
  );
  assert.ok(!fs.existsSync(broken.out), '失败时不得产出半成品输出目录');
  assert.ok(!fs.readdirSync(root).some((n) => n.startsWith('.pages-data-tmp-')), '不得残留临时目录');

  // 合法空目录输出成功，且既有哨兵仍在。
  const okDir = path.join(root, 'empty-ok');
  fs.mkdirSync(okDir);
  const result = writeStagedSite({ source, hub, out: okDir });
  assert.equal(result.out, okDir);
  assert.ok(fs.existsSync(path.join(okDir, 'index.html')));
  assert.equal(fs.readFileSync(sentinel, 'utf8'), 'keep-me\n');
});

test('pages 数据 CLI：缺值/空串/不明参数直接失败且不创建输出', async (t) => {
  const { execFile } = await import('node:child_process');
  const { promisify } = await import('node:util');
  const script = path.join(ROOT, 'scripts/pages-data.mjs');
  const { root, source, hub, out } = makeSandbox(t);
  const sentinel = path.join(root, 'cli-sentinel.txt');
  fs.writeFileSync(sentinel, 'keep-me\n');
  const run = (args) => promisify(execFile)(process.execPath, [script, ...args], { cwd: root }).then(
    () => ({ ok: true }),
    (err) => ({ ok: false, code: err.code, stderr: String(err.stderr || '') })
  );
  for (const [args, re, label] of [
    [['--out'], /缺少有效取值/, '缺值 --out'],
    [['--source'], /缺少有效取值/, '缺值 --source'],
    [['--hub'], /缺少有效取值/, '缺值 --hub'],
    [['--verify'], /缺少有效取值/, '缺值 --verify'],
    [['--out', ''], /缺少有效取值/, '空串 --out'],
    [['--out', '   '], /缺少有效取值/, '空白 --out'],
    [['--out', '--hub', hub], /缺少有效取值/, '--out 吞掉下一参数'],
    [['--unknown'], /未知参数/, '未知参数'],
    [['positional'], /未知参数/, '位置参数'],
  ]) {
    const res = await run(args);
    assert.equal(res.ok, false, `${label} 必须失败`);
    assert.equal(res.code, 1, `${label} 退出码`);
    assert.match(res.stderr, re, `${label} 错误信息`);
    assert.equal(fs.readFileSync(sentinel, 'utf8'), 'keep-me\n', `${label} 哨兵保留`);
    assert.ok(!fs.existsSync(out), `${label} 不得创建输出`);
    assert.ok(!fs.readdirSync(root).some((n) => n.startsWith('.pages-data-tmp-')), `${label} 无临时残留`);
  }
  const okRun = await run(['--source', source, '--hub', hub, '--out', out]);
  assert.equal(okRun.ok, true);
  assert.ok(fs.existsSync(path.join(out, 'index.html')));
  assert.equal(fs.readFileSync(sentinel, 'utf8'), 'keep-me\n');

  // cwd 自身与 cwd 祖先：在自造沙盒内以沙盒为 cwd 运行，绝不指向真实项目父目录。
  for (const [target, re, label] of [
    ['.', /当前目录或其祖先/, 'cwd 自身'],
    ['..', /当前目录或其祖先/, 'cwd 祖先'],
    [root, /当前目录或其祖先/, 'cwd 绝对路径'],
  ]) {
    const res = await run(['--source', source, '--hub', hub, '--out', target]);
    assert.equal(res.ok, false, `${label} 必须失败`);
    assert.match(res.stderr, re, `${label} 错误信息`);
    assert.equal(fs.readFileSync(sentinel, 'utf8'), 'keep-me\n', `${label} 哨兵保留`);
    assert.ok(!fs.existsSync(path.join(root, 'index.html')), `${label} 不得写入 sandbox 根`);
    assert.ok(!fs.readdirSync(root).some((n) => n.startsWith('.pages-data-tmp-')), `${label} 无临时残留`);
  }
});

test('pages 数据打包：拒绝未公开状态、校验和不一致、路径穿越、隐私与密钥', (t) => {
  {
    const { source, hub, out } = makeFixture(t);
    const cityFile = path.join(source, 'cities/shanghai.json');
    const city = readJson(cityFile);
    city.stores[0].verification = 'community-reported';
    fs.writeFileSync(cityFile, JSON.stringify(city, null, 2) + '\n');
    const manifest = readJson(path.join(source, 'manifest.json'));
    manifest.cities.shanghai.sha256 = sha256(fs.readFileSync(cityFile));
    manifest.cities.shanghai.size = fs.statSync(cityFile).size;
    fs.writeFileSync(path.join(source, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
    assert.throws(() => writeStagedSite({ source, hub, out }), /不是正式地图可见状态/);
  }
  {
    const { source, hub, out } = makeFixture(t);
    fs.appendFileSync(path.join(source, 'cities/shanghai.json'), ' ');
    assert.throws(() => writeStagedSite({ source, hub, out }), /sha256 不一致/);
  }
  {
    const { source, hub, out } = makeFixture(t);
    const manifest = readJson(path.join(source, 'manifest.json'));
    manifest.cities.shanghai.file = '../.env';
    fs.writeFileSync(path.join(source, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
    assert.throws(() => writeStagedSite({ source, hub, out }), /file 必须为/);
  }
  {
    const { source, hub, out } = makeFixture(t);
    const detailFile = path.join(source, 'stores/store-sh-001.json');
    const detail = readJson(detailFile);
    detail.notes = '联系人电话 13800138000';
    fs.writeFileSync(detailFile, JSON.stringify(detail, null, 2) + '\n');
    assert.throws(() => writeStagedSite({ source, hub, out }), /疑似包含隐私内容/);
  }
  {
    const { source, hub, out } = makeFixture(t);
    const detailFile = path.join(source, 'stores/store-sh-001.json');
    const detail = readJson(detailFile);
    detail.sources[0].author = 'wxid_secret_user';
    fs.writeFileSync(detailFile, JSON.stringify(detail, null, 2) + '\n');
    assert.throws(() => writeStagedSite({ source, hub, out }), /疑似包含隐私内容/);
  }
  {
    const { source, hub, out } = makeFixture(t);
    fs.appendFileSync(path.join(hub, 'config.js'), '\nconst t = "ghp_' + 'a'.repeat(30) + '";\n');
    assert.throws(() => writeStagedSite({ source, hub, out }), /疑似包含密钥/);
  }
  {
    const { source, hub, out } = makeFixture(t);
    const manifest = readJson(path.join(source, 'manifest.json'));
    manifest.cities.shanghai.store_count = 1;
    fs.writeFileSync(path.join(source, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
    assert.throws(() => writeStagedSite({ source, hub, out }), /store_count 与城市包门店数量不一致/);
  }
  {
    const { source, hub, out } = makeFixture(t);
    const detailFile = path.join(source, 'stores/store-sh-001.json');
    const detail = readJson(detailFile);
    detail.status = 'closed';
    fs.writeFileSync(detailFile, JSON.stringify(detail, null, 2) + '\n');
    assert.throws(() => writeStagedSite({ source, hub, out }), /已闭店/);
  }
});

test('pages 数据校验：--verify 拒绝额外文件或被篡改的数据', (t) => {
  const { source, hub, out } = makeFixture(t);
  writeStagedSite({ source, hub, out });
  fs.writeFileSync(path.join(out, 'map-data/stores/store-sh-007.json'), '{"id":"store-sh-007"}\n');
  assert.throws(() => verifyStagedSite(out), /白名单外文件/);
});

test('pages 数据校验：篡改详情内容会被隐私/可见性扫描拦截', (t) => {
  const { source, hub, out } = makeFixture(t);
  writeStagedSite({ source, hub, out });
  const detailFile = path.join(out, 'map-data/stores/store-sh-001.json');
  const detail = readJson(detailFile);
  detail.verification = 'community-reported';
  fs.writeFileSync(detailFile, JSON.stringify(detail, null, 2) + '\n');
  assert.throws(() => verifyStagedSite(out), /不是正式地图可见状态/);
});

test('pages 白名单：根查店页与旧协作台并存，新增静态资源按白名单打包且拒绝未白名单资源', (t) => {
  // 白名单合同：根 index.html 保留，hub.html 与查店静态资源纳入。
  for (const rel of ['index.html', 'hub.html', 'guide.css', 'guide-map.css', 'guide-data.js', 'guide-map.js', 'guide.js']) {
    assert.ok(HUB_FILES.includes(rel), `HUB_FILES 应包含 ${rel}`);
  }
  assert.ok(!HUB_FILES.includes('hub-extra.js'));
  assert.ok(!HUB_FILES.some((rel) => rel.startsWith('../') || rel.includes('.git')));

  const { source, hub, out } = makeFixture(t);
  // 协作台中的其它静态资源/临时文件（包括并行开发中的 review/index.html 同目录文件）不得进入站点。
  fs.writeFileSync(path.join(hub, 'guide-extra.js'), 'console.log("extra");\n');
  fs.writeFileSync(path.join(hub, 'hub-old.html'), '<html></html>\n');
  fs.mkdirSync(path.join(hub, 'map-data'), { recursive: true });
  fs.writeFileSync(path.join(hub, 'map-data', 'manifest.json'), '{}\n');

  const result = writeStagedSite({ source, hub, out });
  const files = listFiles(out);
  for (const rel of HUB_FILES) {
    assert.ok(files.includes(rel), `应打包白名单文件 ${rel}`);
    assert.ok(fs.readFileSync(path.join(out, rel)).equals(fs.readFileSync(path.join(hub, rel))), `${rel} 内容应与源一致`);
  }
  for (const rel of ['guide-extra.js', 'hub-old.html']) {
    assert.ok(!files.includes(rel), `不得打包未白名单文件 ${rel}`);
  }
  assert.deepEqual(readJson(path.join(out, 'map-data/manifest.json')), readJson(path.join(SNAPSHOT, 'manifest.json')));
  assert.equal(result.stores, SNAPSHOT_STORES);

  // hub.html 保留只读声明、相对资源与返回查店入口。
  const hubHtml = fs.readFileSync(path.join(out, 'hub.html'), 'utf8');
  assert.match(hubHtml, /本页为只读协作台/);
  assert.match(hubHtml, /不存放任何凭据/);
  assert.match(hubHtml, /href="\.\/index\.html"/);
  assert.match(hubHtml, /href="\.\/style\.css"/);
  assert.match(hubHtml, /src="\.\/app\.js"/);
  assert.match(hubHtml, /href="privacy\.html"/);
  assert.match(hubHtml, /href="terms\.html"/);

  // 隐私页/协议页的协作台与首页链接指向真实页面。
  for (const rel of ['privacy.html', 'terms.html']) {
    const text = fs.readFileSync(path.join(out, rel), 'utf8');
    assert.match(text, /href="\.\/hub\.html#/, `${rel} 应使用 ./hub.html 锚点`);
    assert.match(text, /href="\.\/index\.html"/, `${rel} 应返回查店首页`);
    assert.match(text, /href="\.\/hub\.html">返回协作台/, `${rel} 旧“返回协作台”应指向 hub.html`);
    assert.match(text, /href="\.\/index\.html">返回查店/, `${rel} 查店链接应指向 index.html`);
    assert.doesNotMatch(text, /href="index\.html"/, `${rel} 不得保留旧首页相对链接`);
  }

  // verify 拒绝站点中的白名单外静态资源。
  fs.writeFileSync(path.join(out, 'guide-extra.js'), 'x\n');
  assert.throws(() => verifyStagedSite(out), /白名单外文件/);
});

test('pages 数据校验：hub-only 模式不读取 dist、不复制协作台目录额外文件', (t) => {
  const { hub, out } = makeFixture(t);
  const result = writeStagedSite({ source: path.join(hub, 'does-not-exist'), hub, out, includeData: false });
  assert.equal(result.stores, 0);
  assert.deepEqual(listFiles(out), [...HUB_FILES].sort());
  assert.throws(
    () => buildStagedSite({ source: path.join(hub, 'does-not-exist'), hub, includeData: true }),
    /数据源目录不存在/
  );
});

test('pages base URL 计算与小程序 data.js 远程契约一致（不改前端）', async (t) => {
  assert.equal(dataBaseUrlFor(`${SITE_URL}/`), `${SITE_URL}/map-data`);
  assert.throws(() => dataBaseUrlFor(''), /不能为空/);

  const { source, hub, out } = makeFixture(t);
  writeStagedSite({ source, hub, out });
  const baseUrl = dataBaseUrlFor(SITE_URL);
  assert.equal(baseUrl, 'https://shendeguize.github.io/arkmap/map-data');

  const requested = [];
  const mock = createWxMock({
    request(opts) {
      requested.push(opts.url);
      if (!opts.url.startsWith(baseUrl + '/')) {
        opts.fail({ errMsg: 'request:fail 404' });
        return;
      }
      const rel = opts.url.slice(baseUrl.length + 1).split('?')[0];
      const file = path.join(out, DATA_DIR, ...rel.split('/'));
      if (!fs.existsSync(file) || !fs.statSync(file).isFile()) {
        opts.fail({ errMsg: 'request:fail 404' });
        return;
      }
      opts.success({ statusCode: 200, data: readJson(file) });
    },
  });
  globalThis.wx = mock.wx;
  clearMiniCache();
  const config = loadMiniModule('config.js');
  const data = loadMiniModule('utils/data.js');
  const previous = config.dataBaseUrl;
  config.dataBaseUrl = baseUrl;
  try {
    const expectedVersion = fixtureVersion();
    const manifestResult = await data.getManifest();
    assert.equal(manifestResult.source, 'remote');
    assert.equal(manifestResult.stale, false);
    assert.equal(manifestResult.manifest.version, expectedVersion);
    assert.equal(manifestResult.manifest.cities.shanghai.version, expectedVersion);

    const cityResult = await data.loadCityData('shanghai');
    assert.equal(cityResult.source, 'remote');
    assert.equal(cityResult.cityPkg.version, expectedVersion);
    assert.equal(cityResult.catalog.version, expectedVersion);
    assert.equal(cityResult.cityPkg.stores.length, SNAPSHOT_STORES);
    assert.equal(cityResult.cityPkg.observations.length, SNAPSHOT_OBSERVATIONS);
    assert.equal(cityResult.catalog.boxes.length, SNAPSHOT_BOXES);

    const detailResult = await data.getStoreDetail('store-sh-001');
    assert.equal(detailResult.source, 'remote');
    assert.equal(detailResult.detail.name, '三月兽（百联ZX创趣场店）');
    assert.ok(detailResult.detail.sources.length >= 2);

    const pendingResult = await data.getStoreDetail('store-sh-007');
    assert.equal(pendingResult, null, '待核实门店不得从公开站点获取');

    assert.ok(requested.every((url) => url.startsWith(baseUrl + '/')));
    assert.ok(!requested.some((url) => url.includes('/dist/') || url.includes('/review/') || url.includes('pending.json')));
  } finally {
    config.dataBaseUrl = previous;
    clearMiniCache();
    await flush(1);
  }
});
