import test from 'node:test';
import assert from 'node:assert/strict';
import {
  clearMiniCache,
  createWxMock,
  flush,
  loadBundled,
  loadMiniModule,
} from './helpers/miniprogram-harness.mjs';

const BASE = 'https://cdn.example.test/arkmap';
const bundled = loadBundled();

function makeVersion(version) {
  const manifest = structuredClone(bundled.manifest);
  const city = structuredClone(bundled.cities.shanghai);
  const catalog = structuredClone(bundled.catalog);
  manifest.version = version;
  manifest.cities.shanghai.version = version;
  manifest.cities.shanghai.sha256 = version.replace(/[^a-f0-9]/g, '0').padEnd(64, '0').slice(0, 64);
  manifest.catalog.sha256 = version.replace(/[^a-f0-9]/g, '1').padEnd(64, '1').slice(0, 64);
  city.version = version;
  city.stores = city.stores.map((s) => ({ ...s, name: s.name + '·' + version }));
  catalog.version = version;
  return { manifest, city, catalog };
}

function makeServer() {
  const server = { online: true, manifest: null, city: null, catalog: null, stores: {}, override: {} };
  server.use = (v) => {
    server.manifest = v.manifest;
    server.city = v.city;
    server.catalog = v.catalog;
    const stores = {};
    for (const [id, detail] of Object.entries(bundled.stores)) {
      const copy = structuredClone(detail);
      copy.name = copy.name + '·' + v.city.version;
      stores[id] = copy;
    }
    server.stores = stores;
    return server;
  };
  server.request = (opts) => {
    const done = () => {
      if (!server.online) {
        opts.fail && opts.fail({ errMsg: 'request:fail offline' });
        return;
      }
      const path = opts.url.startsWith(BASE + '/') ? opts.url.slice(BASE.length + 1) : null;
      if (server.override[path]) {
        const r = server.override[path];
        if (opts.success) opts.success({ statusCode: r.statusCode || 200, data: r.data });
        return;
      }
      let data;
      if (path === 'manifest.json') data = server.manifest;
      else if (path === 'cities/shanghai.json') data = server.city;
      else if (path === 'catalog/boxes.json') data = server.catalog;
      else if (path && path.startsWith('stores/')) {
        data = server.stores[decodeURIComponent(path.slice('stores/'.length).replace('.json', ''))];
      }
      if (data === undefined) {
        opts.fail && opts.fail({ errMsg: 'request:fail 404' });
        return;
      }
      if (opts.success) opts.success({ statusCode: 200, data });
    };
    Promise.resolve().then(done);
  };
  return server;
}

function setup(server, options = {}) {
  clearMiniCache();
  const mock = createWxMock({ request: server.request, storage: options.storage || {} });
  globalThis.wx = mock.wx;
  const config = loadMiniModule('config.js');
  config.dataBaseUrl = BASE;
  const data = loadMiniModule('utils/data.js');
  return { data, mock };
}

// 模拟小程序重启：内存清空，本地存储保留。
function restart(server, storage) {
  const snapshot = {};
  for (const [k, v] of storage.entries()) snapshot[k] = structuredClone(v);
  return setup(server, { storage: snapshot });
}

test('远程数据：启动命中远程版本，重启后切换到新版本且不混用旧缓存', async () => {
  const v1 = makeVersion('2026.12.26-aaaaaaaa');
  const v2 = makeVersion('2026.12.27-bbbbbbbb');
  const server = makeServer().use(v1);

  const first = setup(server);
  const oldCity = await first.data.loadCityData('shanghai');
  assert.equal(oldCity.source, 'remote');
  assert.equal(oldCity.manifest.version, v1.manifest.version);
  assert.equal(oldCity.cityPkg.version, v1.city.version);
  assert.equal(oldCity.catalog.version, v1.catalog.version);
  assert.equal(oldCity.cityPkg.stores[0].name.endsWith(v1.city.version), true);

  server.use(v2);
  const second = restart(server, first.mock.storage);
  const fresh = await second.data.loadCityData('shanghai');
  assert.equal(fresh.source, 'remote');
  assert.equal(fresh.stale, false);
  assert.equal(fresh.manifest.version, v2.manifest.version);
  assert.equal(fresh.cityPkg.version, v2.city.version);
  assert.equal(fresh.catalog.version, v2.catalog.version);
  assert.equal(fresh.cityPkg.stores[0].name.endsWith(v2.city.version), true);
  assert.equal(second.mock.storage.get('arkmap:city:shanghai').version, v2.manifest.cities.shanghai.version);

  const manifest = await second.data.getManifest();
  assert.equal(manifest.source, 'remote');
  assert.equal(manifest.manifest.version, v2.manifest.version);
  const catalog = await second.data.getCatalog(manifest.manifest);
  assert.equal(catalog.source, 'remote');
  assert.equal(catalog.catalog.version, v2.catalog.version);
});

test('远程数据：断网时先用缓存，无缓存回退内置并标记 stale', async () => {
  const v1 = makeVersion('2026.12.26-cccccccc');
  const server = makeServer().use(v1);

  const offlineNoCache = setup(server);
  server.online = false;
  const bundledResult = await offlineNoCache.data.loadCityData('shanghai');
  assert.equal(bundledResult.source, 'bundled');
  assert.equal(bundledResult.stale, true);
  assert.equal(bundledResult.manifest.version, bundled.manifest.version);
  assert.equal(bundledResult.catalog.version, bundled.catalog.version);
  assert.ok(bundledResult.error);
  const detail = await offlineNoCache.data.getStoreDetail('store-sh-001');
  assert.equal(detail.source, 'bundled');
  assert.equal(detail.stale, true);

  server.online = true;
  const warm = setup(server);
  const online = await warm.data.loadCityData('shanghai');
  assert.equal(online.source, 'remote');
  await warm.data.getStoreDetail('store-sh-001');

  server.online = false;
  const cachedRun = restart(server, warm.mock.storage);
  const cachedCity = await cachedRun.data.loadCityData('shanghai');
  assert.equal(cachedCity.source, 'cache');
  assert.equal(cachedCity.stale, true);
  assert.equal(cachedCity.cityPkg.version, v1.city.version);
  assert.equal(cachedCity.catalog.version, v1.catalog.version);
  const cachedDetail = await cachedRun.data.getStoreDetail('store-sh-001');
  assert.equal(cachedDetail.source, 'cache');
  assert.equal(cachedDetail.stale, true);
  assert.equal(cachedDetail.detail.id, 'store-sh-001');
});

test('远程数据：损坏或版本不一致的响应不会写入缓存或与内置数据混用', async () => {
  const v1 = makeVersion('2026.12.26-dddddddd');
  const v2 = makeVersion('2026.12.27-eeeeeeee');
  const server = makeServer().use(v2);

  // 1) manifest 损坏（缺少 cities）→ 回退内置
  const badManifest = setup(server);
  server.override['manifest.json'] = { data: { version: v2.manifest.version, counts: {} }, statusCode: 200 };
  const r1 = await badManifest.data.loadCityData('shanghai');
  assert.equal(r1.source, 'bundled');
  assert.equal(r1.stale, true);
  assert.equal(badManifest.mock.storage.get('arkmap:manifest'), undefined);
  delete server.override['manifest.json'];

  // 2) manifest 正常但城市包版本陈旧 → 整套回退内置，且拒绝旧缓存
  server.use(v1);
  const staleCache = setup(server);
  await staleCache.data.loadCityData('shanghai');
  server.use(v2);
  const mixed = restart(server, staleCache.mock.storage);
  server.override['cities/shanghai.json'] = { data: v1.city, statusCode: 200 };
  const r2 = await mixed.data.loadCityData('shanghai');
  assert.equal(r2.source, 'bundled');
  assert.equal(r2.stale, true);
  assert.equal(r2.cityPkg.version, bundled.cities.shanghai.version);
  assert.equal(r2.catalog.version, bundled.catalog.version);
  assert.equal(r2.manifest.version, bundled.manifest.version);
  assert.equal(mixed.mock.storage.get('arkmap:city:shanghai'), undefined);
  delete server.override['cities/shanghai.json'];

  // 3) 盒号目录版本/数量不一致 → 回退内置
  const badCatalog = setup(server);
  server.override['catalog/boxes.json'] = { data: v1.catalog, statusCode: 200 };
  const r3 = await badCatalog.data.loadCityData('shanghai');
  assert.equal(r3.source, 'bundled');
  assert.equal(r3.stale, true);
  assert.equal(r3.catalog.version, bundled.catalog.version);
  assert.equal(badCatalog.mock.storage.get('arkmap:catalog'), undefined);
  server.override['catalog/boxes.json'] = { data: { version: v2.catalog.version, boxes: [] }, statusCode: 200 };
  const r3b = await (async () => {
    const run = setup(server);
    return run.data.loadCityData('shanghai');
  })();
  assert.equal(r3b.source, 'bundled');
  assert.equal(r3b.stale, true);
  delete server.override['catalog/boxes.json'];

  // 4) HTTP 200 但空响应 / 门店详情 id 不匹配 → 不白屏，回退内置
  const badStore = setup(server);
  server.override['stores/store-sh-001.json'] = {
    data: { ...bundled.stores['store-sh-001'], id: 'store-sh-999' },
    statusCode: 200,
  };
  const d1 = await badStore.data.getStoreDetail('store-sh-001');
  assert.equal(d1.source, 'bundled');
  assert.equal(d1.stale, true);
  assert.equal(d1.detail.id, 'store-sh-001');
  assert.equal(badStore.mock.storage.get('arkmap:store:store-sh-001'), undefined);
  server.override['stores/store-sh-001.json'] = { data: null, statusCode: 200 };
  const d2 = await badStore.data.getStoreDetail('store-sh-001');
  assert.equal(d2.source, 'bundled');
  assert.equal(d2.stale, true);
  delete server.override['stores/store-sh-001.json'];

  // 5) 本地已有损坏缓存且远程失败 → 丢弃损坏缓存，回退内置
  const broken = setup(server);
  broken.mock.storage.set('arkmap:manifest', { data: { version: 'x' }, fetchedAt: 1 });
  broken.mock.storage.set('arkmap:city:shanghai', {
    version: v2.city.version,
    data: { city: 'shanghai', version: v2.city.version },
    fetchedAt: 1,
  });
  server.online = false;
  const r5 = await broken.data.loadCityData('shanghai');
  assert.equal(r5.source, 'bundled');
  assert.equal(r5.stale, true);
  assert.equal(r5.cityPkg.version, bundled.cities.shanghai.version);
  assert.equal(broken.mock.storage.get('arkmap:manifest'), undefined);
  // 损坏的城市缓存不会被读取：远程恢复且版本不一致时会被丢弃
  server.online = true;
  const r6 = await broken.data.loadCityData('shanghai');
  assert.equal(r6.source, 'remote');
  assert.equal(r6.cityPkg.version, v2.city.version);
  assert.equal(broken.mock.storage.get('arkmap:city:shanghai').version, v2.city.version);
});

test('远程数据：断网恢复后重新拉取远程数据，不被降级结果钉住', async () => {
  const v1 = makeVersion('2026.12.26-ffffffff');
  const server = makeServer().use(v1);
  server.online = false;

  const { data } = setup(server);
  const before = await data.loadCityData('shanghai');
  assert.equal(before.source, 'bundled');
  assert.equal(before.stale, true);
  const detailBefore = await data.getStoreDetail('store-sh-001');
  assert.equal(detailBefore.source, 'bundled');
  assert.equal(detailBefore.stale, true);

  server.online = true;
  const recovered = await data.loadCityData('shanghai');
  assert.equal(recovered.source, 'remote');
  assert.equal(recovered.stale, false);
  assert.equal(recovered.cityPkg.version, v1.city.version);
  assert.equal(recovered.catalog.version, v1.catalog.version);
  const detailAfter = await data.getStoreDetail('store-sh-001');
  assert.equal(detailAfter.source, 'remote');
  assert.equal(detailAfter.stale, false);

  // 恢复后再次读取命中内存缓存，不重复请求
  const again = await data.loadCityData('shanghai');
  assert.equal(again.source, 'remote');
  await flush(1);
});

test('远程数据：dataBaseUrl 为空时只读内置数据，不发起请求', async () => {
  clearMiniCache();
  const mock = createWxMock({});
  globalThis.wx = mock.wx;
  const config = loadMiniModule('config.js');
  config.dataBaseUrl = '';
  const data = loadMiniModule('utils/data.js');
  const result = await data.loadCityData('shanghai');
  assert.equal(result.source, 'bundled');
  assert.equal(result.stale, false);
  const detail = await data.getStoreDetail('store-sh-001');
  assert.equal(detail.source, 'bundled');
  assert.equal(detail.stale, false);
  assert.equal(mock.calls.request.length, 0);
});
