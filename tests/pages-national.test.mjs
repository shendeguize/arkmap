import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import {
  DATA_DIR,
  WEB_DATA_DIR,
  COVERAGE_FILE,
  HUB_FILES,
  buildStagedSite,
  writeStagedSite,
  verifyStagedSite,
} from '../scripts/pages-data.mjs';
import { CITIES } from '../scripts/lib/cities.mjs';

const execFileAsync = promisify(execFile);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SNAPSHOT = path.join(ROOT, 'miniprogram/data');
const HUB_SOURCE = path.join(ROOT, 'review');
const SCRIPT = path.join(ROOT, 'scripts/pages-data.mjs');
const NOW = '2026-12-30';
const LEGACY_VERSION = '2026.12.30-42724663';
const WEB_VERSION = '2026.12.30-c9e22190';

function sha256(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(value, null, 2) + '\n');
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

function copyReview(dest) {
  for (const rel of HUB_FILES) {
    fs.mkdirSync(path.dirname(path.join(dest, rel)), { recursive: true });
    fs.copyFileSync(path.join(HUB_SOURCE, rel), path.join(dest, rel));
  }
}

// 真实 Go 形状的合成公开数据：上海 1 家 + 北京 1 家 + 深圳 1 家（reviewed/open），
// 但基础上海数据直接来自 miniprogram/data 快照（与真实 Go build 的上海公开内容一致）。
function syntheticSummary(id, city, cityName, name, latitude, longitude) {
  return {
    id,
    name,
    city,
    city_name: cityName,
    mall: `${cityName}测试商场`,
    floor: '2F',
    address: `${cityName}示例路 1 号`,
    latitude,
    longitude,
    coordinate_precision: 'mall',
    status: 'open',
    arknights_level: 'some',
    product_types: ['pass'],
    verification: 'reviewed',
    last_verified_at: '2026-12-29',
    updated_at: '2026-12-29T00:00:00Z',
    source_count: 2,
    observation_count: 0,
    box_ids: [],
  };
}

function syntheticDetail(summary) {
  return {
    id: summary.id,
    name: summary.name,
    city: summary.city,
    city_name: summary.city_name,
    mall: summary.mall,
    floor: summary.floor,
    address: summary.address,
    latitude: summary.latitude,
    longitude: summary.longitude,
    coordinate_system: 'GCJ-02',
    coordinate_precision: summary.coordinate_precision,
    status: 'open',
    arknights_level: 'some',
    product_types: summary.product_types,
    verification: 'reviewed',
    last_verified_at: summary.last_verified_at,
    updated_at: summary.updated_at,
    sources: [
      { type: 'web_note', title: '公开来源一', url: 'https://example.test/src-1', accessed_at: '2026-12-20' },
      { type: 'web_note', title: '公开来源二', url: 'https://example.test/src-2', accessed_at: '2026-12-20' },
    ],
    notes: '',
    observations: [],
    boxes: [],
  };
}

const SYNTHETIC_SH = 'store-sh-990';
const SYNTHETIC_BJ = 'store-bj-990';
const SYNTHETIC_SZ = 'store-sz-990';
const SYNTHETIC_IDS = new Set([SYNTHETIC_SH, SYNTHETIC_BJ, SYNTHETIC_SZ]);
const SYNTHETIC_BOX = 'box-pass-990';
const SYNTHETIC_OBS = 'obs-bj-990';

function copyBaseDataStores(root) {
  fs.mkdirSync(path.join(root, 'data/stores'), { recursive: true });
  fs.copyFileSync(path.join(ROOT, 'data/cities.json'), path.join(root, 'data/cities.json'));
  // 完全隔离的 fixture：只复制上海公开快照门店，不引用真实其它城市数据，避免未来真实 ID/数量干扰。
  const snapshotCity = readJson(path.join(SNAPSHOT, 'cities/shanghai.json'));
  for (const store of snapshotCity.stores) {
    if (SYNTHETIC_IDS.has(store.id)) continue;
    const src = path.join(SNAPSHOT, 'stores', `${store.id}.json`);
    assert.ok(fs.existsSync(src), `fixture 缺少快照门店详情: ${store.id}`);
    fs.copyFileSync(src, path.join(root, 'data/stores', `${store.id}.json`));
  }
}

// 构造独立的 data 根（用于覆盖统计）与 dist/dist-web 双路产物。
function buildFixtureData(root) {
  copyBaseDataStores(root);
  const synthetic = [
    syntheticSummary(SYNTHETIC_SH, 'shanghai', '上海', '上海合成测试店', 31.24, 121.48),
    syntheticSummary(SYNTHETIC_BJ, 'beijing', '北京', '北京合成测试店', 39.9, 116.4),
    syntheticSummary(SYNTHETIC_SZ, 'shenzhen', '深圳', '深圳合成测试店', 22.54, 114.05),
  ];
  for (const summary of synthetic) {
    writeJson(path.join(root, 'data/stores', `${summary.id}.json`), {
      ...syntheticDetail(summary),
      review: {
        source_issue: 100,
        reviewed_by: 'fixture-reviewer',
        approved_payload_hash: 'fixture-hash',
        published_version: null,
        published_at: '2026-12-29T00:00:00Z',
      },
    });
  }
  return synthetic;
}

const SYNTHETIC_BY_CITY = () => ({
  shanghai: syntheticSummary(SYNTHETIC_SH, 'shanghai', '上海', '上海合成测试店', 31.24, 121.48),
  beijing: syntheticSummary(SYNTHETIC_BJ, 'beijing', '北京', '北京合成测试店', 39.9, 116.4),
  shenzhen: syntheticSummary(SYNTHETIC_SZ, 'shenzhen', '深圳', '深圳合成测试店', 22.54, 114.05),
});

function makeChannel(source, cityIds, version, { synthetic, extraWebBox = false }) {
  // 清理后按 Go build 形状生成：manifest.json、catalog/boxes.json、cities/<id>.json、stores/<id>.json。
  fs.rmSync(source, { recursive: true, force: true });
  fs.mkdirSync(path.join(source, 'cities'), { recursive: true });
  fs.mkdirSync(path.join(source, 'stores'), { recursive: true });
  fs.mkdirSync(path.join(source, 'catalog'), { recursive: true });
  const baseManifest = readJson(path.join(SNAPSHOT, 'manifest.json'));
  const baseCity = readJson(path.join(SNAPSHOT, 'cities/shanghai.json'));
  const baseCatalog = readJson(path.join(SNAPSHOT, 'catalog/boxes.json'));
  const syntheticByCity = SYNTHETIC_BY_CITY();
  const extraBox = {
    id: SYNTHETIC_BOX,
    series: '合成系列',
    box_no: '90.0',
    name: '合成北京临时商品',
    product_type: 'pass',
    status: 'on_sale',
    updated_at: '2026-12-20T00:00:00Z',
    notes: '北京临时商品目录记录。',
    sources: [
      {
        type: 'web_note',
        title: '合成盒号来源',
        url: `https://example.com/synthetic/${SYNTHETIC_BOX}`,
        author: 'synthetic-tester',
        accessed_at: '2026-12-20',
        note: '仅用于隔离审核。',
      },
    ],
  };
  const extraObs = {
    id: SYNTHETIC_OBS,
    store_id: SYNTHETIC_BJ,
    box_ids: [SYNTHETIC_BOX],
    product_types: ['pass'],
    observed_at: '2026-12-20',
    source_type: 'web_note',
    source_title: '合成目击来源',
    source_url: `https://example.com/synthetic/${SYNTHETIC_OBS}`,
    source_author: 'synthetic-tester',
    verification: 'reviewed',
    freshness: 'historical',
    updated_at: '2026-12-20T00:00:00Z',
    notes: '北京临时盒号目击，仅用于隔离测试。',
  };
  const boxes = baseCatalog.boxes.map((b) => ({ ...b }));
  const cities = {};
  let totalStores = 0;
  let totalObs = 0;
  for (const cityId of cityIds) {
    const meta = CITIES.find((c) => c.id === cityId);
    let stores = [];
    let observations = [];
    if (cityId === 'shanghai') {
      stores = baseCity.stores.filter((s) => !SYNTHETIC_IDS.has(s.id)).map((s) => ({ ...s }));
      const keptIds = new Set(stores.map((s) => s.id));
      observations = baseCity.observations
        .filter((o) => keptIds.has(o.store_id))
        .map((o) => ({ ...o }));
      if (synthetic && !stores.some((s) => s.id === syntheticByCity.shanghai.id)) {
        stores = [...stores, syntheticByCity.shanghai];
      }
    } else if (synthetic) {
      stores = [syntheticByCity[cityId]];
      if (extraWebBox && cityId === 'beijing') observations = [extraObs];
    }
    const pkg = {
      city: cityId,
      city_name: meta.name,
      version,
      generated_at: baseManifest.generated_at,
      updated_at: baseCity.updated_at,
      store_count: stores.length,
      observation_count: observations.length,
      stores,
      observations,
    };
    const buf = Buffer.from(JSON.stringify(pkg, null, 2) + '\n');
    fs.writeFileSync(path.join(source, 'cities', `${cityId}.json`), buf);
    cities[cityId] = {
      name: meta.name,
      file: `cities/${cityId}.json`,
      sha256: sha256(buf),
      size: buf.length,
      store_count: stores.length,
      updated_at: baseCity.updated_at,
      version,
    };
    for (const store of stores) {
      if (store.id.startsWith('store-sh-') && !SYNTHETIC_IDS.has(store.id)) {
        const detail = readJson(path.join(SNAPSHOT, 'stores', `${store.id}.json`));
        writeJson(path.join(source, 'stores', `${store.id}.json`), detail);
      } else {
        writeJson(path.join(source, 'stores', `${store.id}.json`), syntheticDetail(store));
      }
    }
    totalStores += stores.length;
    totalObs += observations.length;
  }
  const catalog = { version, generated_at: baseManifest.generated_at, boxes };
  if (extraWebBox && cityIds.length > 1 && !boxes.some((b) => b.id === extraBox.id)) boxes.push(extraBox);
  const catalogBuf = Buffer.from(JSON.stringify(catalog, null, 2) + '\n');
  fs.writeFileSync(path.join(source, 'catalog/boxes.json'), catalogBuf);
  const manifest = {
    version,
    generated_at: baseManifest.generated_at,
    counts: {
      stores: totalStores,
      visible_stores: totalStores,
      observations: totalObs,
      boxes: catalog.boxes.length,
      cities: cityIds.length,
    },
    cities,
    catalog: { file: 'catalog/boxes.json', sha256: sha256(catalogBuf), box_count: catalog.boxes.length },
  };
  writeJson(path.join(source, 'manifest.json'), manifest);
  return manifest;
}

function makeDualFixture(t, { synthetic = true, legacyVersion = LEGACY_VERSION, webVersion = WEB_VERSION, extraWebBox = false } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'arkmap-pages-national-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const source = path.join(dir, 'dist');
  const webSource = path.join(dir, 'dist-web');
  const dataRoot = path.join(dir, 'root');
  if (synthetic) buildFixtureData(dataRoot);
  else copyBaseDataStores(dataRoot);
  makeChannel(source, ['shanghai'], legacyVersion, { synthetic });
  makeChannel(webSource, synthetic ? ['shanghai', 'beijing', 'shenzhen'] : ['shanghai'], webVersion, { synthetic, extraWebBox });
  const hub = path.join(dir, 'review');
  copyReview(hub);
  return { dir, source, webSource, hub, out: path.join(dir, 'site'), dataRoot };
}

function mutateAndVerify(t, mutate, re, label) {
  const f = makeDualFixture(t);
  writeStagedSite({ source: f.source, hub: f.hub, webSource: f.webSource, out: f.out, coverageRoot: f.dataRoot, now: NOW });
  mutate(f);
  assert.throws(() => verifyStagedSite(f.out), re, label);
  assert.throws(
    () => writeStagedSite({ source: f.source, hub: f.hub, webSource: f.webSource, out: f.out, coverageRoot: f.dataRoot, now: NOW }),
    /拒绝覆盖/,
    `${label} 幂等重打包拒绝`
  );
}

test('真实 Go 语义：双路版本可不同，内部各自一致、同一上海公开内容逐项一致、20 城 index 与覆盖吻合', (t) => {
  const { source, webSource, hub, out, dataRoot } = makeDualFixture(t);
  const result = writeStagedSite({ source, hub, webSource, out, coverageRoot: dataRoot, now: NOW });
  assert.ok(result.web, '双路结果应包含 web 摘要');
  assert.equal(result.version, LEGACY_VERSION);
  assert.equal(result.web.version, WEB_VERSION);
  assert.equal(result.web.indexVersion, WEB_VERSION);
  assert.deepEqual(result.web.cities, ['beijing', 'shanghai', 'shenzhen']);
  const mapSrcManifest = readJson(path.join(source, 'manifest.json'));
  const webSrcManifest = readJson(path.join(webSource, 'manifest.json'));
  assert.equal(result.stores, mapSrcManifest.counts.visible_stores);
  assert.equal(result.web.stores, webSrcManifest.counts.visible_stores);
  assert.equal(result.boxes, 8);
  assert.equal(result.web.boxes, 8);

  const mapManifest = readJson(path.join(out, DATA_DIR, 'manifest.json'));
  assert.equal(mapManifest.version, LEGACY_VERSION);
  const mapCity = readJson(path.join(out, DATA_DIR, 'cities/shanghai.json'));
  assert.equal(mapCity.version, LEGACY_VERSION);
  const mapCatalog = readJson(path.join(out, DATA_DIR, 'catalog/boxes.json'));
  assert.equal(mapCatalog.version, LEGACY_VERSION);
  assert.deepEqual(Object.keys(mapManifest.cities), ['shanghai']);

  const webManifest = readJson(path.join(out, WEB_DATA_DIR, 'manifest.json'));
  assert.equal(webManifest.version, WEB_VERSION);
  assert.deepEqual(Object.keys(webManifest.cities).sort(), ['beijing', 'shanghai', 'shenzhen']);
  const webCity = readJson(path.join(out, WEB_DATA_DIR, 'cities/shanghai.json'));
  assert.equal(webCity.version, WEB_VERSION);
  const webCatalog = readJson(path.join(out, WEB_DATA_DIR, 'catalog/boxes.json'));
  assert.equal(webCatalog.version, WEB_VERSION);

  // 同一上海公开内容逐项一致（忽略版本元字段）。
  assert.deepEqual(mapping(mapCity, ['version']), mapping(webCity, ['version']));
  assert.deepEqual(mapCatalog.boxes, webCatalog.boxes);
  for (const store of mapCity.stores) {
    assert.ok(fs.readFileSync(path.join(out, DATA_DIR, 'stores', `${store.id}.json`))
      .equals(fs.readFileSync(path.join(out, WEB_DATA_DIR, 'stores', `${store.id}.json`))));
  }
  // web-manifest 城市包摘要与磁盘一致。
  const webCityBuf = fs.readFileSync(path.join(out, WEB_DATA_DIR, 'cities/shanghai.json'));
  assert.equal(webManifest.cities.shanghai.sha256, sha256(webCityBuf));

  const index = readJson(path.join(out, WEB_DATA_DIR, 'index.json'));
  assert.deepEqual(Object.keys(index).sort(), ['cities', 'version']);
  assert.equal(index.version, WEB_VERSION);
  assert.equal(index.cities.length, 20);
  assert.deepEqual(index.cities.map((c) => c.id), CITIES.map((c) => c.id));
  index.cities.forEach((item, i) => {
    assert.deepEqual(Object.keys(item).sort(), ['bounds', 'count', 'id', 'name', 'prefix', 'target']);
    assert.deepEqual(item.bounds, CITIES[i].bounds);
    assert.equal(item.target, CITIES[i].target);
    assert.equal(item.prefix, CITIES[i].prefix);
  });
  const countOf = (id) => index.cities.find((c) => c.id === id).count;
  assert.equal(countOf('shanghai'), webManifest.cities.shanghai.store_count);
  assert.equal(countOf('beijing'), 1);
  assert.equal(countOf('shenzhen'), 1);
  assert.ok(index.cities.filter((c) => !['shanghai', 'beijing', 'shenzhen'].includes(c.id)).every((c) => c.count === 0));

  const coverage = readJson(path.join(out, COVERAGE_FILE));
  assert.deepEqual(Object.keys(coverage).sort(), ['cities', 'totalEligible', 'totalTarget']);
  assert.equal(coverage.cities.length, 20);
  assert.deepEqual(coverage.cities.map((c) => c.id), CITIES.map((c) => c.id));
  assert.equal(coverage.totalTarget, 540);
  for (const row of coverage.cities) {
    assert.equal(row.visible, countOf(row.id), `coverage visible 与 index count 应一致: ${row.id}`);
    assert.deepEqual(Object.keys(row).sort(), ['arknights', 'duplicates', 'eligible', 'id', 'name', 'pending', 'stale', 'target', 'visible']);
    assert.ok(!JSON.stringify(row).includes('store-'));
  }
  assert.equal(coverage.cities.find((c) => c.id === 'shanghai').visible, countOf('shanghai'));

  const verified = verifyStagedSite(out);
  assert.equal(verified.version, result.version);
  assert.equal(verified.stores, result.stores);
  assert.deepEqual(verified.web, result.web);
  assert.equal(verified.files, result.files);
});

function mapping(obj, dropKeys) {
  const out = {};
  for (const [k, v] of Object.entries(obj)) if (!dropKeys.includes(k)) out[k] = v;
  return out;
}

test('整站白名单：新增 guide-trips/contribute 静态资源，协作台未白名单文件不打包、站点额外文件被拒绝', (t) => {
  for (const rel of ['guide-trips.js', 'guide-trips.css', 'contribute.html', 'contribute.js', 'contribute.css']) {
    assert.ok(HUB_FILES.includes(rel), `HUB_FILES 应包含 ${rel}`);
  }
  const { source, webSource, hub, out, dataRoot } = makeDualFixture(t);
  fs.writeFileSync(path.join(hub, 'extra.js'), 'x\n');
  const result = writeStagedSite({ source, hub, webSource, out, coverageRoot: dataRoot, now: NOW });
  assert.ok(!listFiles(out).includes('extra.js'), '协作台白名单外文件不得进入站点');
  assert.ok(listFiles(out).includes('contribute.html'));
  assert.ok(listFiles(out).includes('guide-trips.js'));
  assert.equal(result.web.stores, readJson(path.join(webSource, 'manifest.json')).counts.visible_stores);

  fs.writeFileSync(path.join(out, 'extra.js'), 'x\n');
  assert.throws(() => verifyStagedSite(out), /白名单外文件/);
});

test('--verify 校验双路：篡改索引/覆盖/双路内容/额外文件均拒绝', (t) => {
  const cases = [
    ['extra web file', (f) => fs.writeFileSync(path.join(f.out, WEB_DATA_DIR, 'stores/store-bj-999.json'), '{}\n'), /白名单外文件/],
    ['extra map file', (f) => fs.writeFileSync(path.join(f.out, DATA_DIR, 'stores/store-sh-007.json'), '{}\n'), /白名单外文件/],
    ['index count tamper', (f) => {
      const file = path.join(f.out, WEB_DATA_DIR, 'index.json');
      const index = readJson(file);
      index.cities[0].count += 1;
      writeJson(file, index);
    }, /count 与全国 manifest 数量不匹配/],
    ['index order tamper', (f) => {
      const file = path.join(f.out, WEB_DATA_DIR, 'index.json');
      const index = readJson(file);
      [index.cities[0], index.cities[1]] = [index.cities[1], index.cities[0]];
      writeJson(file, index);
    }, /顺序或值不匹配/],
    ['index version tamper', (f) => {
      const file = path.join(f.out, WEB_DATA_DIR, 'index.json');
      const index = readJson(file);
      index.version = '1999.01.01-deadbeef';
      writeJson(file, index);
    }, /version 与全国 manifest 不一致/],
    ['index extra key', (f) => {
      const file = path.join(f.out, WEB_DATA_DIR, 'index.json');
      const index = readJson(file);
      index.cities[0].extra = 'x';
      writeJson(file, index);
    }, /字段必须恰为/],
    ['index privacy', (f) => {
      const file = path.join(f.out, WEB_DATA_DIR, 'index.json');
      const index = readJson(file);
      index.cities[0].name = '上海 13800138000';
      writeJson(file, index);
    }, /疑似包含隐私内容/],
    ['index missing', (f) => fs.rmSync(path.join(f.out, WEB_DATA_DIR, 'index.json')), /缺少 web-map-data\/index\.json/],
    ['coverage sum tamper', (f) => {
      const file = path.join(f.out, COVERAGE_FILE);
      const coverage = readJson(file);
      coverage.totalEligible += 1;
      writeJson(file, coverage);
    }, /totalEligible 与各城合计不一致/],
    ['coverage visible vs index', (f) => {
      const file = path.join(f.out, COVERAGE_FILE);
      const coverage = readJson(file);
      coverage.cities[0].visible += 1;
      writeJson(file, coverage);
    }, /visible 与全国索引 count 不一致/],
    ['coverage privacy', (f) => {
      const file = path.join(f.out, COVERAGE_FILE);
      const coverage = readJson(file);
      coverage.cities[0].name = '联系方式 someone@example.test';
      writeJson(file, coverage);
    }, /疑似包含隐私内容/],
    ['coverage extra key', (f) => {
      const file = path.join(f.out, COVERAGE_FILE);
      const coverage = readJson(file);
      coverage.cities[0].extra = 'x';
      writeJson(file, coverage);
    }, /字段必须恰为/],
    ['coverage missing', (f) => fs.rmSync(path.join(f.out, COVERAGE_FILE)), /缺少 data\/coverage\.json/],
    ['web city content tamper', (f) => {
      const file = path.join(f.out, WEB_DATA_DIR, 'cities/beijing.json');
      const city = readJson(file);
      city.stores[0].name = '篡改';
      writeJson(file, city);
    }, /城市包校验和不匹配/],
    ['web detail privacy tamper', (f) => {
      const file = path.join(f.out, WEB_DATA_DIR, `stores/${SYNTHETIC_BJ}.json`);
      const detail = readJson(file);
      detail.notes = '电话 13800138000';
      writeJson(file, detail);
    }, /疑似包含隐私内容/],
    ['web manifest count tamper', (f) => {
      const file = path.join(f.out, WEB_DATA_DIR, 'manifest.json');
      const manifest = readJson(file);
      manifest.counts.visible_stores = 1;
      writeJson(file, manifest);
    }, /visible_stores 与门店总数不一致/],
  ];
  for (const [label, mutate, re] of cases) mutateAndVerify(t, mutate, re, label);
});

test('双路内容校验：上海公开门店/目击/详情/盒号不一致与数量不一致均拒绝；版本可不同', (t) => {
  // 1) 版本不同本身允许（真实 Go 双路）——由主测试覆盖；此处验证内容不同被拒绝。
  // 2) 共同城市数量不一致（旧通道少一家上海店；全国索引/覆盖仍一致）
  {
    const { source, webSource, hub, out, dataRoot } = makeDualFixture(t);
    const manifestFile = path.join(source, 'manifest.json');
    const manifest = readJson(manifestFile);
    const cityFile = path.join(source, 'cities/shanghai.json');
    const city = readJson(cityFile);
    const removed = city.stores.pop();
    city.store_count = city.stores.length;
    const cityBuf = Buffer.from(JSON.stringify(city, null, 2) + '\n');
    fs.writeFileSync(cityFile, cityBuf);
    manifest.cities.shanghai.store_count = city.stores.length;
    manifest.cities.shanghai.sha256 = sha256(cityBuf);
    manifest.cities.shanghai.size = cityBuf.length;
    manifest.counts.visible_stores = city.stores.length;
    manifest.counts.stores = city.stores.length;
    writeJson(manifestFile, manifest);
    fs.rmSync(path.join(source, 'stores', `${removed.id}.json`));
    assert.throws(
      () => writeStagedSite({ source, hub, webSource, out, coverageRoot: dataRoot, now: NOW }),
      /双路城市 shanghai 可见门店数量不一致/
    );
  }
  // 3) 共同城市门店内容不一致（数量相同但字段不同）
  {
    const { source, webSource, hub, out, dataRoot } = makeDualFixture(t);
    const cityFile = path.join(webSource, 'cities/shanghai.json');
    const city = readJson(cityFile);
    city.stores[0].name = `${city.stores[0].name}·测试`;
    const cityBuf = Buffer.from(JSON.stringify(city, null, 2) + '\n');
    fs.writeFileSync(cityFile, cityBuf);
    const manifestFile = path.join(webSource, 'manifest.json');
    const manifest = readJson(manifestFile);
    manifest.cities.shanghai.sha256 = sha256(cityBuf);
    manifest.cities.shanghai.size = cityBuf.length;
    writeJson(manifestFile, manifest);
    assert.throws(
      () => writeStagedSite({ source, hub, webSource, out, coverageRoot: dataRoot, now: NOW }),
      /双路城市 shanghai 公开门店数据不一致/
    );
  }
  // 4) 目击内容不一致
  {
    const { source, webSource, hub, out, dataRoot } = makeDualFixture(t);
    const cityFile = path.join(webSource, 'cities/shanghai.json');
    const city = readJson(cityFile);
    city.observations[0].notes = '不同目击说明';
    const cityBuf = Buffer.from(JSON.stringify(city, null, 2) + '\n');
    fs.writeFileSync(cityFile, cityBuf);
    const manifestFile = path.join(webSource, 'manifest.json');
    const manifest = readJson(manifestFile);
    manifest.cities.shanghai.sha256 = sha256(cityBuf);
    manifest.cities.shanghai.size = cityBuf.length;
    writeJson(manifestFile, manifest);
    assert.throws(
      () => writeStagedSite({ source, hub, webSource, out, coverageRoot: dataRoot, now: NOW }),
      /双路城市 shanghai 公开目击数据不一致/
    );
  }
  // 5) 门店详情不一致
  {
    const { source, webSource, hub, out, dataRoot } = makeDualFixture(t);
    const detailFile = path.join(webSource, 'stores/store-sh-001.json');
    const detail = readJson(detailFile);
    detail.notes = '不同的详情说明';
    writeJson(detailFile, detail);
    assert.throws(
      () => writeStagedSite({ source, hub, webSource, out, coverageRoot: dataRoot, now: NOW }),
      /双路门店详情 store-sh-001 不一致/
    );
  }
  // 6) 共同盒号内容不一致
  {
    const { source, webSource, hub, out, dataRoot } = makeDualFixture(t);
    const catalogFile = path.join(webSource, 'catalog/boxes.json');
    const catalog = readJson(catalogFile);
    catalog.boxes[0].notes = '不同盒号说明';
    const buf = Buffer.from(JSON.stringify(catalog, null, 2) + '\n');
    fs.writeFileSync(catalogFile, buf);
    const manifestFile = path.join(webSource, 'manifest.json');
    const manifest = readJson(manifestFile);
    manifest.catalog.sha256 = sha256(buf);
    writeJson(manifestFile, manifest);
    assert.throws(
      () => writeStagedSite({ source, hub, webSource, out, coverageRoot: dataRoot, now: NOW }),
      /双路盒号 box-pass-24 内容不一致/
    );
  }
  // 7) 越权门店详情忽略；未公开门店不进入 web-map-data
  {
    const { source, webSource, hub, out, dataRoot } = makeDualFixture(t);
    fs.writeFileSync(path.join(webSource, 'stores/store-bj-999.json'), '{"id":"store-bj-999"}\n');
    const result = writeStagedSite({ source, hub, webSource, out, coverageRoot: dataRoot, now: NOW });
    assert.ok(!listFiles(out).some((rel) => rel.endsWith('store-bj-999.json')));
    assert.equal(result.web.stores, readJson(path.join(webSource, 'manifest.json')).counts.visible_stores);
  }
  // 8) 路径穿越
  {
    const { source, webSource, hub, out, dataRoot } = makeDualFixture(t);
    const manifestFile = path.join(webSource, 'manifest.json');
    const manifest = readJson(manifestFile);
    manifest.cities.beijing.file = '../.env';
    writeJson(manifestFile, manifest);
    assert.throws(() => writeStagedSite({ source, hub, webSource, out, coverageRoot: dataRoot, now: NOW }), /file 必须为/);
  }
  // 9) 网页通道隐私与可见性
  {
    const { source, webSource, hub, out, dataRoot } = makeDualFixture(t);
    const detailFile = path.join(webSource, `stores/${SYNTHETIC_BJ}.json`);
    const detail = readJson(detailFile);
    detail.notes = '联系电话 13800138000';
    writeJson(detailFile, detail);
    assert.throws(() => writeStagedSite({ source, hub, webSource, out, coverageRoot: dataRoot, now: NOW }), /疑似包含隐私内容/);
    assert.ok(!fs.existsSync(out));
  }
  {
    const { source, webSource, hub, out, dataRoot } = makeDualFixture(t);
    const detailFile = path.join(webSource, `stores/${SYNTHETIC_BJ}.json`);
    const detail = readJson(detailFile);
    detail.verification = 'community-reported';
    writeJson(detailFile, detail);
    assert.throws(() => writeStagedSite({ source, hub, webSource, out, coverageRoot: dataRoot, now: NOW }), /不是正式地图可见状态/);
  }
  // 10) 源目录非白名单文件不进入站点
  {
    const { source, webSource, hub, out, dataRoot } = makeDualFixture(t);
    fs.writeFileSync(path.join(webSource, '.env'), 'SECRET=1\n');
    writeStagedSite({ source, hub, webSource, out, coverageRoot: dataRoot, now: NOW });
    assert.ok(!listFiles(out).some((rel) => rel.endsWith('.env')));
  }
  // 11) 覆盖汇总 visible 与全国索引 count 不一致时拒绝（data 根缺合成北京店）
  {
    const { source, webSource, hub, out, dataRoot } = makeDualFixture(t);
    fs.rmSync(path.join(dataRoot, `data/stores/${SYNTHETIC_BJ}.json`));
    assert.throws(
      () => writeStagedSite({ source, hub, webSource, out, coverageRoot: dataRoot, now: NOW }),
      /覆盖汇总 beijing visible 与全国索引 count 不一致/
    );
    assert.ok(!fs.existsSync(out));
  }
});

test('源目录自带 index.json（Go 权威语义）：合法采用，非法拒绝', (t) => {
  const goodIndex = (webSource) => {
    const manifest = readJson(path.join(webSource, 'manifest.json'));
    return {
      version: manifest.version,
      cities: CITIES.map((city) => ({
        ...city,
        count: manifest.cities[city.id] ? manifest.cities[city.id].store_count : 0,
      })),
    };
  };
  {
    const { source, webSource, hub, out, dataRoot } = makeDualFixture(t);
    const good = goodIndex(webSource);
    writeJson(path.join(webSource, 'index.json'), good);
    const ok = writeStagedSite({ source, hub, webSource, out, coverageRoot: dataRoot, now: NOW });
    assert.equal(ok.web.indexVersion, readJson(path.join(webSource, 'manifest.json')).version);
    assert.deepEqual(readJson(path.join(out, WEB_DATA_DIR, 'index.json')), good);
  }
  const base = () => {
    const f = makeDualFixture(t);
    return { f, good: goodIndex(f.webSource) };
  };
  for (const mutate of [
    (v) => { v.cities[0].count = 0; },
    (v) => { v.cities.pop(); },
    (v) => { v.version = '1999.01.01-deadbeef'; },
    (v) => { v.cities[0].extra = true; },
  ]) {
    const { f, good } = base();
    const bad = JSON.parse(JSON.stringify(good));
    mutate(bad);
    writeJson(path.join(f.webSource, 'index.json'), bad);
    assert.throws(() => writeStagedSite({
      source: f.source, hub: f.hub, webSource: f.webSource, out: f.out, coverageRoot: f.dataRoot, now: NOW,
    }));
    assert.ok(!fs.existsSync(f.out));
  }
});

test('CLI：--web-source 双路打包、--verify <dir> 与 --verify --out <dir>，旧版 --hub-only 兼容', async (t) => {
  const { source, webSource, hub, out, dataRoot } = makeDualFixture(t);
  const run = (args, cwd = ROOT) => execFileAsync(process.execPath, [SCRIPT, ...args], { cwd, encoding: 'utf8' });
  const packaged = await run([
    '--source', source, '--web-source', webSource, '--hub', hub,
    '--out', out, '--coverage-root', dataRoot, '--now', NOW,
  ]);
  assert.match(packaged.stdout, /packaged .*version=2026\.12\.30-42724663/);
  assert.match(packaged.stdout, /web_version=2026\.12\.30-c9e22190/);
  assert.ok(fs.existsSync(path.join(out, WEB_DATA_DIR, 'index.json')));
  assert.ok(fs.existsSync(path.join(out, COVERAGE_FILE)));
  const verified = await run(['--verify', out]);
  assert.match(verified.stdout, /verified .*web_version=/);
  const verifiedOut = await run(['--verify', '--out', out]);
  assert.match(verifiedOut.stdout, /verified .*web_version=/);

  // 旧 CLI 不传 --web-source 仍只生成 map-data（旧版回归）
  const legacyOut = path.join(path.dirname(out), 'legacy-site');
  const legacy = await run(['--source', source, '--hub', hub, '--out', legacyOut]);
  assert.doesNotMatch(legacy.stdout, /web_version=/);
  assert.ok(!fs.existsSync(path.join(legacyOut, WEB_DATA_DIR)));
  assert.ok(fs.existsSync(path.join(legacyOut, DATA_DIR, 'manifest.json')));
  await run(['--verify', legacyOut]);

  // hub-only 兼容：不读取 dist，也不产出 web-map-data
  const hubOut = path.join(path.dirname(out), 'hub-site');
  await run(['--web-source', webSource, '--hub', hub, '--out', hubOut, '--hub-only']);
  assert.deepEqual(listFiles(hubOut), [...HUB_FILES].sort());
  await run(['--verify', hubOut, '--hub-only']);

  // 参数校验
  await assert.rejects(run(['--web-source']), (err) => err.code === 1 && /缺少有效取值/.test(err.stderr));
  await assert.rejects(run(['--unknown']), (err) => err.code === 1 && /未知参数/.test(err.stderr));
  await assert.rejects(run(['--verify']), (err) => err.code === 1 && /缺少有效取值/.test(err.stderr));
});

test('buildStagedSite：无 webSource 时行为与旧版一致；输出与 web-source 重叠拒绝', (t) => {
  const { source, webSource, hub, dataRoot } = makeDualFixture(t);
  const built = buildStagedSite({ source, hub, coverageRoot: dataRoot });
  assert.equal(built.summary.web, undefined);
  assert.ok(built.files.has(`${DATA_DIR}/manifest.json`));
  assert.ok(![...built.files.keys()].some((rel) => rel.startsWith(`${WEB_DATA_DIR}/`)));
  assert.ok(!built.files.has(COVERAGE_FILE));

  assert.throws(
    () => writeStagedSite({ source, hub, webSource, out: webSource, coverageRoot: dataRoot }),
    /与网页数据源目录重叠/
  );
  assert.throws(
    () => writeStagedSite({ source, hub, webSource: '', out: path.join(path.dirname(source), 'x') }),
    /网页数据源目录不能为空/
  );
  assert.ok(fs.existsSync(path.join(webSource, 'manifest.json')));
});

test('单城旧版回归：不传 --web-source 时不生成 index/coverage/web-map-data', (t) => {
  const { source, hub, out, dataRoot } = makeDualFixture(t, { synthetic: false });
  const result = writeStagedSite({ source, hub, out, coverageRoot: dataRoot });
  assert.equal(result.web, undefined);
  const files = listFiles(out);
  assert.ok(files.every((rel) => !rel.startsWith(`${WEB_DATA_DIR}/`)));
  assert.ok(!files.includes(COVERAGE_FILE));
  assert.equal(result.version, LEGACY_VERSION);
  assert.equal(result.stores, readJson(path.join(source, 'manifest.json')).counts.visible_stores);
});

test('盒号隔离回归：上海 8 盒 + 全国 9 盒（全国多北京独有盒号）允许，旧通道不泄漏北京盒号', (t) => {
  const { source, webSource, hub, out, dataRoot } = makeDualFixture(t, { extraWebBox: true });
  const mapSrc = readJson(path.join(source, 'catalog/boxes.json'));
  const webSrc = readJson(path.join(webSource, 'catalog/boxes.json'));
  assert.equal(mapSrc.boxes.length, 8);
  assert.equal(webSrc.boxes.length, 9);
  assert.ok(!mapSrc.boxes.some((b) => b.id === SYNTHETIC_BOX), '旧通道源不得含北京独有盒号');
  assert.ok(webSrc.boxes.some((b) => b.id === SYNTHETIC_BOX));

  const result = writeStagedSite({ source, hub, webSource, out, coverageRoot: dataRoot, now: NOW });
  assert.equal(result.boxes, 8);
  assert.equal(result.web.boxes, 9);
  const mapCatalog = readJson(path.join(out, DATA_DIR, 'catalog/boxes.json'));
  const webCatalog = readJson(path.join(out, WEB_DATA_DIR, 'catalog/boxes.json'));
  assert.equal(mapCatalog.boxes.length, 8);
  assert.equal(webCatalog.boxes.length, 9);
  assert.ok(!mapCatalog.boxes.some((b) => b.id === SYNTHETIC_BOX), 'map-data 不得泄漏北京独有盒号');
  assert.ok(webCatalog.boxes.some((b) => b.id === SYNTHETIC_BOX));
  const webById = new Map(webCatalog.boxes.map((b) => [b.id, b]));
  for (const box of mapCatalog.boxes) assert.deepEqual(box, webById.get(box.id), `上海盒号 ${box.id} 须与全国对应项一致`);
  assert.deepEqual(verifyStagedSite(out).web, result.web);

  // 旧通道目录中所有盒号都必须对应全国目录中的同内容条目。
  assert.doesNotThrow(() => verifyStagedSite(out));

  // 全国丢失上海盒号：拒绝
  {
    const f = makeDualFixture(t, { extraWebBox: true });
    const webCatalogFile = path.join(f.webSource, 'catalog/boxes.json');
    const catalog = readJson(webCatalogFile);
    catalog.boxes = catalog.boxes.filter((b) => b.id !== 'box-pass-24');
    const buf = Buffer.from(JSON.stringify(catalog, null, 2) + '\n');
    fs.writeFileSync(webCatalogFile, buf);
    const manifestFile = path.join(f.webSource, 'manifest.json');
    const manifest = readJson(manifestFile);
    manifest.catalog.sha256 = sha256(buf);
    manifest.catalog.box_count = catalog.boxes.length;
    manifest.counts.boxes = catalog.boxes.length;
    writeJson(manifestFile, manifest);
    assert.throws(
      () => writeStagedSite({ source: f.source, hub: f.hub, webSource: f.webSource, out: f.out, coverageRoot: f.dataRoot, now: NOW }),
      /全国盒号目录缺少旧通道盒号: box-pass-24/
    );
    assert.ok(!fs.existsSync(f.out));
  }

  // 旧通道与全国同 id 盒号内容不同：拒绝（逐包完整性与内容一致性）
  {
    const f = makeDualFixture(t, { extraWebBox: true });
    const mapCatalogFile = path.join(f.source, 'catalog/boxes.json');
    const catalog = readJson(mapCatalogFile);
    const target = catalog.boxes.find((b) => b.id === 'box-pass-54');
    target.notes = '上海侧不同说明';
    const buf = Buffer.from(JSON.stringify(catalog, null, 2) + '\n');
    fs.writeFileSync(mapCatalogFile, buf);
    const manifestFile = path.join(f.source, 'manifest.json');
    const manifest = readJson(manifestFile);
    manifest.catalog.sha256 = sha256(buf);
    writeJson(manifestFile, manifest);
    assert.throws(
      () => writeStagedSite({ source: f.source, hub: f.hub, webSource: f.webSource, out: f.out, coverageRoot: f.dataRoot, now: NOW }),
      /双路盒号 box-pass-54 内容不一致/
    );
  }
});

test('真实工作区产物联调：dist 与 dist-web 均存在时，按真实 Go 语义打包并通过 verify', (t) => {
  const realDist = path.join(ROOT, 'dist');
  const realWeb = path.join(ROOT, 'dist-web');
  if (!fs.existsSync(path.join(realDist, 'manifest.json')) || !fs.existsSync(path.join(realWeb, 'manifest.json'))) {
    t.skip('未找到真实 Go 构建产物 dist/ 或 dist-web/；先运行 go run ./cmd/arkmap build 与 build --web');
    return;
  }
  const distManifest = readJson(path.join(realDist, 'manifest.json'));
  const webManifest = readJson(path.join(realWeb, 'manifest.json'));
  assert.notEqual(distManifest.version, webManifest.version, '真实 Go 双路版本按内容不同');
  assert.deepEqual(Object.keys(distManifest.cities), ['shanghai']);
  assert.ok(Object.keys(webManifest.cities).every((id) => CITIES.some((c) => c.id === id)));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'arkmap-pages-real-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const hub = path.join(dir, 'review');
  copyReview(hub);
  const out = path.join(dir, 'site');
  const result = writeStagedSite({ source: realDist, hub, webSource: realWeb, out, coverageRoot: ROOT, now: NOW });
  assert.equal(result.version, distManifest.version);
  assert.equal(result.web.version, webManifest.version);
  assert.equal(result.web.indexVersion, webManifest.version);
  const verified = verifyStagedSite(out);
  assert.deepEqual(verified.web, result.web);
  const index = readJson(path.join(out, WEB_DATA_DIR, 'index.json'));
  assert.equal(index.version, webManifest.version);
  assert.deepEqual(index.cities.map((c) => c.id), CITIES.map((c) => c.id));
  const coverage = readJson(path.join(out, COVERAGE_FILE));
  for (const row of coverage.cities) {
    assert.equal(row.visible, index.cities.find((c) => c.id === row.id).count);
  }
  // 源 dist-web/index.json 被采用（版本、20 城顺序、count 与 Go 权威一致）。
  assert.deepEqual(index, readJson(path.join(realWeb, 'index.json')));
  // 上海公开门店逐项与 dist 一致。
  const mapCity = readJson(path.join(out, DATA_DIR, 'cities/shanghai.json'));
  const webCity = readJson(path.join(out, WEB_DATA_DIR, 'cities/shanghai.json'));
  assert.deepEqual(mapCity.stores, webCity.stores);
  assert.deepEqual(mapCity.observations, webCity.observations);
});
