import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { writeStagedSite, verifyStagedSite, DATA_DIR } from '../scripts/pages-data.mjs';
import {
  checkMapEndpoint,
  resolveDataBaseUrl,
  normalizeSiteUrl,
  createHttpRequestHandler,
  loadMiniDataModule,
} from '../scripts/check-map-endpoint.mjs';
import {
  clearMiniCache,
  createWxMock,
  loadBundled,
  loadMiniModule,
} from './helpers/miniprogram-harness.mjs';

const execFileAsync = promisify(execFile);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SNAPSHOT = path.join(ROOT, 'miniprogram/data');
const HUB = path.join(ROOT, 'review');
const SCRIPT = path.join(ROOT, 'scripts/check-map-endpoint.mjs');
const PREPUBLISH_SITE = 'https://prepublish.example.test/arkmap';
const bundled = loadBundled();

function sha256(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function fixtureVersion() {
  const manifest = readJson(path.join(SNAPSHOT, 'manifest.json'));
  assert.match(manifest.version, /^\d{4}\.\d{2}\.\d{2}-[a-f0-9]{8}$/);
  return manifest.version;
}

function fixtureCounts() {
  const manifest = readJson(path.join(SNAPSHOT, 'manifest.json'));
  const city = readJson(path.join(SNAPSHOT, 'cities/shanghai.json'));
  const catalog = readJson(path.join(SNAPSHOT, 'catalog/boxes.json'));
  return {
    visibleStores: manifest.counts.visible_stores,
    boxes: manifest.counts.boxes,
    cityStores: city.stores.length,
    cityObservations: city.observations.length,
    catalogBoxes: catalog.boxes.length,
  };
}

function distinctVersion(base, suffix) {
  const date = base.split('-')[0];
  const candidate = `${date}-${suffix}`;
  assert.notEqual(candidate, base, '测试版本必须与 fixture 版本不同');
  return candidate;
}

function makeEmptyConfigFixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'arkmap-empty-config-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const mini = path.join(dir, 'miniprogram');
  fs.mkdirSync(path.join(mini, 'utils'), { recursive: true });
  fs.mkdirSync(path.join(mini, 'data'), { recursive: true });
  fs.writeFileSync(
    path.join(mini, 'config.js'),
    "module.exports = {\n  dataBaseUrl: '',\n  defaultCity: 'shanghai',\n};\n"
  );
  fs.copyFileSync(path.join(ROOT, 'miniprogram/utils/data.js'), path.join(mini, 'utils/data.js'));
  fs.copyFileSync(path.join(ROOT, 'miniprogram/data/bundled.js'), path.join(mini, 'data/bundled.js'));
  return { dir, mini };
}

function makeDataFixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'arkmap-map-endpoint-dist-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const source = path.join(dir, 'dist');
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
  return source;
}

function makeRealSite(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'arkmap-map-endpoint-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const site = path.join(dir, 'site');
  const result = writeStagedSite({ source: makeDataFixture(t), hub: HUB, out: site });
  return { site, result };
}

function startStaticServer(rootDir) {
  const requests = [];
  const server = http.createServer((req, res) => {
    requests.push(req.url);
    const clean = decodeURIComponent(String(req.url || '/').split('?')[0]);
    const parts = clean.split('/').filter(Boolean);
    if (parts.some((p) => p === '..' || p === '.')) {
      res.writeHead(400).end('bad path');
      return;
    }
    const file = path.join(rootDir, ...parts);
    if (!file.startsWith(path.resolve(rootDir)) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
      res.writeHead(404, { 'content-type': 'text/plain' }).end('not found');
      return;
    }
    res.writeHead(200, { 'content-type': 'application/json' }).end(fs.readFileSync(file));
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve({ server, requests, baseUrl: `http://127.0.0.1:${port}` });
    });
  });
}

function writeVersionFiles(site, version, nameSuffix) {
  const dataRoot = path.join(site, DATA_DIR);
  const manifestPath = path.join(dataRoot, 'manifest.json');
  const catalogPath = path.join(dataRoot, 'catalog/boxes.json');
  const cityPath = path.join(dataRoot, 'cities/shanghai.json');
  const manifest = readJson(manifestPath);
  const catalog = readJson(catalogPath);
  const city = readJson(cityPath);
  manifest.version = version;
  manifest.cities.shanghai.version = version;
  catalog.version = version;
  city.version = version;
  city.stores = city.stores.map((s) => ({ ...s, name: `${s.name}${nameSuffix}` }));
  const cityBuf = Buffer.from(JSON.stringify(city, null, 2) + '\n');
  const catalogBuf = Buffer.from(JSON.stringify(catalog, null, 2) + '\n');
  manifest.cities.shanghai.sha256 = sha256(cityBuf);
  manifest.cities.shanghai.size = cityBuf.length;
  manifest.catalog.sha256 = sha256(catalogBuf);
  fs.writeFileSync(cityPath, cityBuf);
  fs.writeFileSync(catalogPath, catalogBuf);
  fs.writeFileSync(manifestPath, Buffer.from(JSON.stringify(manifest, null, 2) + '\n'));
  const storesDir = path.join(dataRoot, 'stores');
  const storeFiles = fs.readdirSync(storesDir).filter((name) => name.endsWith('.json'));
  assert.equal(storeFiles.length, city.stores.length);
  for (const name of storeFiles) {
    const file = path.join(storesDir, name);
    const detail = readJson(file);
    detail.name = `${detail.name}${nameSuffix}`;
    fs.writeFileSync(file, JSON.stringify(detail, null, 2) + '\n');
  }
  return manifest;
}

function promptClient(dataBaseUrl, { storage = {}, isOnline = () => true } = {}) {
  const calls = [];
  const mock = createWxMock({
    storage,
    request: createHttpRequestHandler({ calls, isOnline }),
  });
  globalThis.wx = mock.wx;
  const { data } = loadMiniDataModule(dataBaseUrl, { fresh: true });
  return { data, mock, calls };
}

function snapshotStorage(storage) {
  const out = {};
  for (const [k, v] of storage.entries()) out[k] = structuredClone(v);
  return out;
}

test('真实 Pages 打包数据 + 本地 HTTP：check-map-endpoint 走远程且不命中内置兜底', async (t) => {
  const { site, result } = makeRealSite(t);
  const expectedVersion = fixtureVersion();
  const counts = fixtureCounts();
  assert.equal(result.version, expectedVersion);
  const { server, requests, baseUrl } = await startStaticServer(site);
  t.after(() => server.close());

  const report = await checkMapEndpoint({ baseUrl });
  assert.equal(report.ok, true, JSON.stringify(report.errors));
  assert.equal(report.dataBaseUrl, `${baseUrl}/map-data`);
  assert.equal(report.version, result.version);
  assert.equal(report.counts.visible_stores, counts.visibleStores);
  assert.equal(report.counts.boxes, counts.boxes);
  assert.equal(report.catalog.source, 'remote');
  assert.equal(report.catalog.stale, false);
  assert.equal(report.catalog.version, result.version);
  assert.equal(report.catalog.boxes, counts.catalogBoxes);
  assert.deepEqual(report.cities, [
    { city: 'shanghai', source: 'remote', stale: false, version: result.version, stores: counts.cityStores, observations: counts.cityObservations },
  ]);
  assert.equal(report.details.checked, counts.visibleStores);
  assert.equal(report.details.failed, 0);
  assert.ok(report.checks.every((c) => c.ok));

  // 打开 data.js 的真实远程路径：城市/目录/详情全部 source=remote，而非 bundled/cache。
  const { data, mock, calls } = promptClient(`${baseUrl}/map-data`);
  const city = await data.loadCityData('shanghai');
  assert.equal(city.source, 'remote');
  assert.equal(city.stale, false);
  assert.equal(city.manifest.version, result.version);
  assert.equal(city.cityPkg.version, result.version);
  assert.equal(city.catalog.version, result.version);
  assert.equal(city.cityPkg.stores.length, counts.cityStores);
  assert.equal(city.cityPkg.observations.length, counts.cityObservations);
  const detail = await data.getStoreDetail('store-sh-001');
  assert.equal(detail.source, 'remote');
  assert.equal(detail.stale, false);
  assert.equal(detail.detail.name, '三月兽（百联ZX创趣场店）');
  assert.ok(detail.detail.sources.length >= 2);
  assert.deepEqual(calls, [
    `${baseUrl}/map-data/manifest.json`,
    `${baseUrl}/map-data/catalog/boxes.json`,
    `${baseUrl}/map-data/cities/shanghai.json`,
    `${baseUrl}/map-data/stores/store-sh-001.json`,
  ]);
  assert.equal(mock.storage.get('arkmap:manifest').data.version, result.version);

  // 本地 HTTP 服务确实收到 manifest/目录/城市/全部门店详情请求，且都在 /map-data/ 下。
  const dataRequests = requests.filter((u) => u.startsWith('/map-data/'));
  assert.ok(dataRequests.includes('/map-data/manifest.json'));
  assert.ok(dataRequests.includes('/map-data/catalog/boxes.json'));
  assert.ok(dataRequests.includes('/map-data/cities/shanghai.json'));
  for (const id of city.cityPkg.stores.map((s) => s.id)) {
    assert.ok(dataRequests.includes(`/map-data/stores/${id}.json`), `应请求真实门店详情 ${id}`);
  }
});

test('独立空配置夹具：dataBaseUrl 为空走内置；仓库配置不硬编码默认域名并兼容未来真实 URL', async (t) => {
  const pkg = readJson(path.join(ROOT, 'package.json'));
  assert.equal(pkg.scripts?.['check:map-endpoint'], undefined);

  // 仓库实际配置允许当前为空（内置兜底），也兼容未来配置真实 HTTPS 地址；不得出现测试占位域名或非 HTTPS。
  const configPath = path.join(ROOT, 'miniprogram/config.js');
  const repoReq = createRequire(configPath);
  delete repoReq.cache[configPath];
  const repoConfig = repoReq(configPath);
  const repoDataBaseUrl = String(repoConfig.dataBaseUrl || '');
  if (repoDataBaseUrl) {
    assert.match(repoDataBaseUrl, /^https:\/\//);
    assert.ok(!repoDataBaseUrl.includes('prepublish.example.test'));
    assert.equal(normalizeSiteUrl(repoDataBaseUrl), repoDataBaseUrl.replace(/\/+$/, ''));
  }

  // 独立空配置夹具：不依赖仓库 config.js 当前值，验证空 dataBaseUrl 只读内置数据、不发起请求。
  const { mini } = makeEmptyConfigFixture(t);
  const fixtureConfigPath = path.join(mini, 'config.js');
  const fixtureReq = createRequire(fixtureConfigPath);
  const fixtureConfig = fixtureReq(fixtureConfigPath);
  assert.equal(fixtureConfig.dataBaseUrl, '');
  const mock = createWxMock({});
  globalThis.wx = mock.wx;
  const fixtureData = fixtureReq(path.join(mini, 'utils/data.js'));
  const fixtureCity = await fixtureData.loadCityData('shanghai');
  assert.equal(fixtureCity.source, 'bundled');
  assert.equal(fixtureCity.stale, false);
  assert.equal(fixtureCity.cityPkg.version, fixtureVersion());
  assert.equal(mock.calls.request.length, 0);

  assert.equal(resolveDataBaseUrl({ baseUrl: `${PREPUBLISH_SITE}/` }), `${PREPUBLISH_SITE}/map-data`);
  assert.equal(resolveDataBaseUrl({ dataUrl: 'https://cdn.example.test/custom-data/' }), 'https://cdn.example.test/custom-data');
  assert.throws(() => resolveDataBaseUrl({ baseUrl: PREPUBLISH_SITE, dataUrl: 'https://cdn.example.test/x' }), /只能指定一个/);
  assert.throws(() => resolveDataBaseUrl({}), /不内置默认域名/);
  assert.throws(() => normalizeSiteUrl('http://example.com/arkmap'), /必须为 HTTPS/);
  assert.throws(() => normalizeSiteUrl('https://user:pass@example.com/arkmap'), /认证信息/);
  assert.throws(() => normalizeSiteUrl('https://example.com/arkmap?x=1'), /查询参数或锚点/);
  assert.equal(normalizeSiteUrl('http://127.0.0.1:8080/arkmap'), 'http://127.0.0.1:8080/arkmap');
  assert.equal(normalizeSiteUrl('http://localhost:8080/'), 'http://localhost:8080');
});

test('未发布域名/缺参数/404：就绪检查失败且不误报', async (t) => {
  const { site, result } = makeRealSite(t);
  assert.equal(result.version, fixtureVersion());
  const { server, baseUrl } = await startStaticServer(site);
  t.after(() => server.close());

  // 站点存在协作台但 map-data 未发布（如当前线上 Pages 的状态）。
  const hubOnlyRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'arkmap-hub-only-'));
  t.after(() => fs.rmSync(hubOnlyRoot, { recursive: true, force: true }));
  const hubOnly = path.join(hubOnlyRoot, 'site');
  writeStagedSite({ source: path.join(hubOnlyRoot, 'does-not-exist'), hub: HUB, out: hubOnly, includeData: false });
  const hub = await startStaticServer(hubOnly);
  t.after(() => hub.server.close());

  const report = await checkMapEndpoint({ baseUrl: hub.baseUrl });
  assert.equal(report.ok, false);
  assert.equal(report.dataBaseUrl, `${hub.baseUrl}/map-data`);
  assert.equal(report.version, null);
  assert.ok(report.errors.some((e) => /manifest 未就绪/.test(e)));
  assert.ok(report.errors.some((e) => /source=bundled/.test(e)));

  // 未被服务过的外部域名前缀：只允许 https，且不回退到内置数据就绪。
  const missing = await checkMapEndpoint({ dataUrl: `${baseUrl}/not-published` });
  assert.equal(missing.ok, false);
  assert.ok(missing.errors.some((e) => /source=bundled/.test(e)));

  // CLI 不传地址必须报错退出（无隐式生产域名）；传本地地址则通过。
  await assert.rejects(
    execFileAsync(process.execPath, [SCRIPT], {
      env: { ...process.env, ARKMAP_CHECK_BASE_URL: '', ARKMAP_CHECK_DATA_URL: '' },
    }),
    (err) => err.code === 1 && /不内置默认域名/.test(err.stderr)
  );
  const okRun = await execFileAsync(
    process.execPath,
    [SCRIPT, '--base-url', baseUrl, '--json'],
    { env: { ...process.env, ARKMAP_CHECK_BASE_URL: '', ARKMAP_CHECK_DATA_URL: '' } }
  );
  const parsed = JSON.parse(okRun.stdout);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.dataBaseUrl, `${baseUrl}/map-data`);
  assert.equal(parsed.version, result.version);
});

test('就绪检查：损坏/不一致的已发布数据判为未就绪并给出复现路径', async (t) => {
  const { site } = makeRealSite(t);
  const { server, baseUrl } = await startStaticServer(site);
  t.after(() => server.close());

  const manifestPath = path.join(site, DATA_DIR, 'manifest.json');
  const original = fs.readFileSync(manifestPath);
  const manifest = JSON.parse(original.toString('utf8'));
  const corruptVersion = distinctVersion(fixtureVersion(), 'ffffffff');
  manifest.version = corruptVersion;
  manifest.cities.shanghai.version = corruptVersion;
  fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n');

  const report = await checkMapEndpoint({ baseUrl });
  assert.equal(report.ok, false);
  assert.ok(report.errors.some((e) => /城市 shanghai 未就绪/.test(e)));
  assert.ok(report.errors.some((e) => /source=bundled/.test(e)));
});

test('断网缓存、版本更新与恢复：真实 HTTP → 缓存 → 新版本 → 断网 → 恢复', async (t) => {
  const { site } = makeRealSite(t);
  const { server, baseUrl } = await startStaticServer(site);
  t.after(() => server.close());
  const dataBaseUrl = `${baseUrl}/map-data`;

  // 1) 联网加载 v1，写入本地存储缓存。
  const v1 = promptClient(dataBaseUrl);
  const onlineV1 = await v1.data.loadCityData('shanghai');
  assert.equal(onlineV1.source, 'remote');
  assert.equal(onlineV1.stale, false);
  const detailV1 = await v1.data.getStoreDetail('store-sh-001');
  assert.equal(detailV1.source, 'remote');
  assert.equal(detailV1.stale, false);
  const cachedStorage = snapshotStorage(v1.mock.storage);
  assert.ok(cachedStorage['arkmap:manifest']);
  assert.equal(cachedStorage['arkmap:city:shanghai'].version, onlineV1.cityPkg.version);

  // 2) 断网重启：命中本地缓存，标记 stale，不白屏。
  const offline = promptClient(dataBaseUrl, { storage: cachedStorage, isOnline: () => false });
  const cachedCity = await offline.data.loadCityData('shanghai');
  assert.equal(cachedCity.source, 'cache');
  assert.equal(cachedCity.stale, true);
  assert.equal(cachedCity.manifest.version, onlineV1.manifest.version);
  assert.equal(cachedCity.cityPkg.version, onlineV1.cityPkg.version);
  assert.equal(cachedCity.catalog.version, onlineV1.catalog.version);
  assert.equal(cachedCity.cityPkg.stores.length, fixtureCounts().cityStores);
  const cachedDetail = await offline.data.getStoreDetail('store-sh-001');
  assert.equal(cachedDetail.source, 'cache');
  assert.equal(cachedDetail.stale, true);
  assert.equal(cachedDetail.detail.id, 'store-sh-001');
  assert.equal(offline.calls.length, 0);

  // 3) 在线发布 v2：重启后切换到新版本，不混用旧缓存。
  const v1Version = fixtureVersion();
  const v2Version = distinctVersion(v1Version, '12345678');
  assert.equal(onlineV1.manifest.version, v1Version);
  assert.equal(onlineV1.cityPkg.version, v1Version);
  assert.equal(onlineV1.catalog.version, v1Version);
  const manifestV2 = writeVersionFiles(site, v2Version, '·v2');
  assert.equal(manifestV2.cities.shanghai.version, v2Version);
  const updated = promptClient(dataBaseUrl, { storage: cachedStorage });
  const onlineV2 = await updated.data.loadCityData('shanghai');
  assert.equal(onlineV2.source, 'remote');
  assert.equal(onlineV2.stale, false);
  assert.equal(onlineV2.manifest.version, v2Version);
  assert.equal(onlineV2.cityPkg.version, v2Version);
  assert.equal(onlineV2.catalog.version, v2Version);
  assert.ok(onlineV2.cityPkg.stores.every((s) => s.name.endsWith('·v2')));
  assert.equal(updated.mock.storage.get('arkmap:city:shanghai').version, v2Version);
  const detailV2 = await updated.data.getStoreDetail('store-sh-001');
  assert.equal(detailV2.source, 'remote');
  assert.equal(detailV2.stale, false);
  assert.ok(detailV2.detail.name.endsWith('·v2'));
  const storageV2 = snapshotStorage(updated.mock.storage);

  // 4) v2 断网：使用 v2 缓存（而不是旧 v1 或内置数据）。
  const offlineV2 = promptClient(dataBaseUrl, { storage: storageV2, isOnline: () => false });
  const cachedV2City = await offlineV2.data.loadCityData('shanghai');
  assert.equal(cachedV2City.source, 'cache');
  assert.equal(cachedV2City.stale, true);
  assert.equal(cachedV2City.cityPkg.version, v2Version);
  assert.ok(cachedV2City.cityPkg.stores.every((s) => s.name.endsWith('·v2')));
  const cachedV2Detail = await offlineV2.data.getStoreDetail('store-sh-001');
  assert.equal(cachedV2Detail.source, 'cache');
  assert.equal(cachedV2Detail.stale, true);
  assert.ok(cachedV2Detail.detail.name.endsWith('·v2'));

  // 5) 无缓存断网 → 内置兜底；网络恢复 → 重新命中远程（不被降级结果钉住）。
  const coldOffline = promptClient(dataBaseUrl, { isOnline: () => false });
  const bundledCity = await coldOffline.data.loadCityData('shanghai');
  assert.equal(bundledCity.source, 'bundled');
  assert.equal(bundledCity.stale, true);
  assert.equal(bundledCity.cityPkg.version, bundled.cities.shanghai.version);
  assert.ok(bundledCity.error);
  const bundledDetail = await coldOffline.data.getStoreDetail('store-sh-001');
  assert.equal(bundledDetail.source, 'bundled');
  assert.equal(bundledDetail.stale, true);

  let online = true;
  const recoverCalls = [];
  const recoverMock = createWxMock({
    request: createHttpRequestHandler({ calls: recoverCalls, isOnline: () => online }),
  });
  globalThis.wx = recoverMock.wx;
  const recovered = loadMiniDataModule(dataBaseUrl, { fresh: true }).data;
  online = false;
  const before = await recovered.loadCityData('shanghai');
  assert.equal(before.source, 'bundled');
  assert.equal(before.stale, true);
  online = true;
  const after = await recovered.loadCityData('shanghai');
  assert.equal(after.source, 'remote');
  assert.equal(after.stale, false);
  assert.equal(after.cityPkg.version, v2Version);
  const afterDetail = await recovered.getStoreDetail('store-sh-001');
  assert.equal(afterDetail.source, 'remote');
  assert.equal(afterDetail.stale, false);
  assert.ok(recoverCalls.includes(`${dataBaseUrl}/manifest.json`));
});

test('小程序 data.js 默认（dataBaseUrl 为空）仍走内置数据，不发起请求', async () => {
  clearMiniCache();
  const mock = createWxMock({});
  globalThis.wx = mock.wx;
  const { data } = loadMiniDataModule('', { fresh: true });
  const result = await data.loadCityData('shanghai');
  assert.equal(result.source, 'bundled');
  assert.equal(result.stale, false);
  const detail = await data.getStoreDetail('store-sh-001');
  assert.equal(detail.source, 'bundled');
  assert.equal(detail.stale, false);
  assert.equal(mock.calls.request.length, 0);
});

test('就绪检查：未污染的临时站点 verifyStagedSite 仍通过', (t) => {
  const { site, result } = makeRealSite(t);
  const { out, ...expected } = result;
  assert.equal(out, site);
  assert.deepEqual(verifyStagedSite(site), expected);
});
