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

// 与 getMapData 云函数一致的固定公开路径；按 path 返回对象。
function makeDataServer() {
  const server = {
    online: true,
    cloudOnline: true,
    manifest: null,
    city: null,
    catalog: null,
    stores: {},
    overrides: {},
    cloudCode: 'UPSTREAM_ERROR',
  };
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
  server.dataFor = (path) => {
    if (Object.prototype.hasOwnProperty.call(server.overrides, path)) return server.overrides[path];
    if (path === 'manifest.json') return server.manifest;
    if (path === 'cities/shanghai.json') return server.city;
    if (path === 'catalog/boxes.json') return server.catalog;
    if (path.startsWith('stores/')) {
      const id = decodeURIComponent(path.slice('stores/'.length).replace('.json', ''));
      return server.stores[id];
    }
    return undefined;
  };
  server.request = (opts) => {
    Promise.resolve().then(() => {
      if (!server.online) {
        if (opts.fail) opts.fail({ errMsg: 'request:fail offline' });
        return;
      }
      const path = opts.url.startsWith(BASE + '/') ? opts.url.slice(BASE.length + 1) : null;
      const data = path ? server.dataFor(path) : undefined;
      if (data === undefined) {
        if (opts.fail) opts.fail({ errMsg: 'request:fail 404' });
        return;
      }
      if (opts.success) opts.success({ statusCode: 200, data });
    });
  };
  server.cloudCall = (opts) => {
    if (server.cloudHook) {
      const hooked = server.cloudHook(opts);
      if (hooked !== undefined) return Promise.resolve(hooked);
    }
    return Promise.resolve().then(() => {
      assert.equal(opts.name, 'getMapData');
      const path = opts.data && opts.data.path;
      if (!server.cloudOnline) {
        return { result: { ok: false, code: server.cloudCode } };
      }
      const data = server.dataFor(path);
      if (data === undefined) return { result: { ok: false, code: 'INVALID_PATH' } };
      return { result: { ok: true, data: structuredClone(data) } };
    });
  };
  return server;
}

function setup(server, options = {}) {
  clearMiniCache();
  const mock = createWxMock({
    request: server.request,
    cloudHandler: (opts) => server.cloudCall(opts),
    storage: options.storage || {},
  });
  globalThis.wx = mock.wx;
  const config = loadMiniModule('config.js');
  config.dataBaseUrl = options.dataBaseUrl === undefined ? BASE : options.dataBaseUrl;
  config.cloudEnv = options.cloudEnv === undefined ? 'test-env' : options.cloudEnv;
  config.dataCloudFunction = options.dataCloudFunction === undefined ? 'getMapData' : options.dataCloudFunction;
  if (options.noCloudApi) delete mock.wx.cloud;
  const data = loadMiniModule('utils/data.js');
  return { data, mock };
}

function restart(server, storage, options = {}) {
  const snapshot = {};
  for (const [k, v] of storage.entries()) snapshot[k] = structuredClone(v);
  return setup(server, { ...options, storage: snapshot });
}

function cloudCalls(mock) {
  return mock.calls.cloud.filter((c) => c.type === 'callFunction');
}

function cloudPaths(mock) {
  return cloudCalls(mock).map((c) => c.opts.data.path);
}

test('云端读取：成功时全程走 getMapData 云函数且不发起 wx.request，结果标记 source=remote', async () => {
  const v1 = makeVersion('2026.12.27-11111111');
  const server = makeDataServer().use(v1);
  const { data, mock } = setup(server);

  const city = await data.loadCityData('shanghai');
  assert.equal(city.source, 'remote');
  assert.equal(city.transport, 'cloud');
  assert.equal(city.stale, false);
  assert.equal(city.manifest.version, v1.manifest.version);
  assert.equal(city.cityPkg.version, v1.city.version);
  assert.equal(city.catalog.version, v1.catalog.version);
  assert.ok(city.cityPkg.stores[0].name.endsWith(v1.city.version));
  assert.equal(mock.calls.request.length, 0, '云端成功时不应发起 wx.request');

  const detail = await data.getStoreDetail('store-sh-001');
  assert.equal(detail.source, 'remote');
  assert.equal(detail.transport, 'cloud');
  assert.equal(detail.stale, false);
  assert.equal(detail.detail.id, 'store-sh-001');
  assert.equal(mock.calls.request.length, 0);

  const manifest = await data.getManifest();
  const catalog = await data.getCatalog(manifest.manifest);
  assert.equal(manifest.transport, 'cloud');
  assert.equal(catalog.transport, 'cloud');

  assert.deepEqual(cloudPaths(mock), [
    'manifest.json',
    'catalog/boxes.json',
    'cities/shanghai.json',
    'stores/store-sh-001.json',
  ]);
  assert.equal(cloudCalls(mock)[0].opts.name, 'getMapData');
  assert.equal(cloudCalls(mock)[0].opts.data.path.startsWith('/'), false, 'path 不带前导斜杠');
  const init = mock.calls.cloud.find((c) => c.type === 'init');
  assert.ok(init, '首次调用前应 wx.cloud.init');
  assert.equal(init.opts.env, 'test-env');
  assert.equal(mock.storage.get('arkmap:manifest').data.version, v1.manifest.version);
  assert.equal(mock.storage.get('arkmap:city:shanghai').version, v1.city.version);
  assert.equal(mock.storage.get('arkmap:store:store-sh-001').data.id, 'store-sh-001');
});

test('云端失败：回退 HTTPS 并标记 transport=http；云端与 HTTP 都失败时走缓存/内置', async () => {
  const v1 = makeVersion('2026.12.27-22222222');
  const server = makeDataServer().use(v1);
  server.cloudOnline = false;

  const httpFallback = setup(server);
  const city = await httpFallback.data.loadCityData('shanghai');
  assert.equal(city.source, 'remote');
  assert.equal(city.transport, 'http');
  assert.equal(city.stale, false);
  assert.equal(city.cityPkg.version, v1.city.version);
  assert.ok(httpFallback.mock.calls.request.length > 0, '云端失败后应回退 wx.request');
  assert.ok(cloudPaths(httpFallback.mock).includes('manifest.json'));

  const detail = await httpFallback.data.getStoreDetail('store-sh-001');
  assert.equal(detail.source, 'remote');
  assert.equal(detail.transport, 'http');
  assert.equal(detail.detail.id, 'store-sh-001');
  assert.equal(detail.stale, false);

  // 云端返回 ok:false 且 HTTP 也失败 → 无缓存回退内置，stale=true，保留错误码线索。
  server.online = false;
  const offline = setup(server);
  const bundledCity = await offline.data.loadCityData('shanghai');
  assert.equal(bundledCity.source, 'bundled');
  assert.equal(bundledCity.stale, true);
  assert.equal(bundledCity.manifest.version, bundled.manifest.version);
  assert.equal(bundledCity.cityPkg.version, bundled.cities.shanghai.version);
  assert.match(String(bundledCity.error), /UPSTREAM_ERROR/);
  const bundledDetail = await offline.data.getStoreDetail('store-sh-001');
  assert.equal(bundledDetail.source, 'bundled');
  assert.equal(bundledDetail.stale, true);
  assert.ok(bundledDetail.error);

  // 云端成功但返回损坏数据 → 拒绝并回退 HTTP，不把坏数据写入缓存。
  server.online = true;
  const badCloud = setup(server);
  server.cloudHook = (opts) => {
    if (opts.data.path === 'manifest.json') {
      return { result: { ok: true, data: { version: 'bad', counts: {} } } };
    }
    return undefined;
  };
  const recovered = await badCloud.data.loadCityData('shanghai');
  assert.equal(recovered.source, 'remote');
  assert.equal(recovered.transport, 'http', '云端损坏数据被拒绝后回退 HTTP 成功');
  assert.equal(recovered.cityPkg.version, v1.city.version);
  assert.equal(badCloud.mock.storage.get('arkmap:manifest').data.version, v1.manifest.version);

  // 云端与 HTTP 都损坏 → 不采用、不写缓存，回退内置。
  server.online = false;
  const badBoth = setup(server);
  const badManifest = await badBoth.data.loadCityData('shanghai');
  assert.equal(badManifest.source, 'bundled');
  assert.equal(badManifest.stale, true);
  assert.equal(badBoth.mock.storage.get('arkmap:manifest'), undefined);
  server.cloudHook = null;
  server.online = true;
});

test('断网恢复：云端与 HTTP 都失败后回退内置，恢复后重新走云端且不被降级结果钉住', async () => {
  const v1 = makeVersion('2026.12.27-33333333');
  const server = makeDataServer().use(v1);
  server.cloudOnline = false;
  server.online = false;

  const { data, mock } = setup(server);
  const before = await data.loadCityData('shanghai');
  assert.equal(before.source, 'bundled');
  assert.equal(before.stale, true);
  const detailBefore = await data.getStoreDetail('store-sh-001');
  assert.equal(detailBefore.source, 'bundled');
  assert.equal(detailBefore.stale, true);

  // 恢复：云端恢复后优先走云端，且不发起 wx.request。
  const requestsBefore = mock.calls.request.length;
  server.cloudOnline = true;
  const recovered = await data.loadCityData('shanghai');
  assert.equal(recovered.source, 'remote');
  assert.equal(recovered.transport, 'cloud');
  assert.equal(recovered.stale, false);
  assert.equal(recovered.cityPkg.version, v1.city.version);
  assert.equal(recovered.catalog.version, v1.catalog.version);
  const detailAfter = await data.getStoreDetail('store-sh-001');
  assert.equal(detailAfter.source, 'remote');
  assert.equal(detailAfter.transport, 'cloud');
  assert.equal(detailAfter.stale, false);
  assert.equal(mock.calls.request.length, requestsBefore, '云端恢复后不应再发 HTTP 请求');

  // 恢复后再次读取命中内存缓存，不重复调用云函数。
  const callsBefore = cloudCalls(mock).length;
  const again = await data.loadCityData('shanghai');
  assert.equal(again.source, 'remote');
  assert.equal(cloudCalls(mock).length, callsBefore);
  await flush(1);
});

test('版本混用：云端升级新版本后不混用旧缓存，云端城市包版本不一致时整套回退', async () => {
  const v1 = makeVersion('2026.12.27-44444444');
  const v2 = makeVersion('2026.12.28-55555555');
  const server = makeDataServer().use(v1);

  const first = setup(server);
  const oldCity = await first.data.loadCityData('shanghai');
  assert.equal(oldCity.transport, 'cloud');
  assert.equal(oldCity.cityPkg.version, v1.city.version);

  // 重启切换到 v2：manifest 与城市包都走云端，不复用 v1 缓存。
  server.use(v2);
  const second = restart(server, first.mock.storage);
  const fresh = await second.data.loadCityData('shanghai');
  assert.equal(fresh.source, 'remote');
  assert.equal(fresh.transport, 'cloud');
  assert.equal(fresh.stale, false);
  assert.equal(fresh.manifest.version, v2.manifest.version);
  assert.equal(fresh.cityPkg.version, v2.city.version);
  assert.equal(fresh.catalog.version, v2.catalog.version);
  assert.ok(fresh.cityPkg.stores[0].name.endsWith(v2.city.version));
  assert.equal(second.mock.storage.get('arkmap:city:shanghai').version, v2.city.version);

  // 云端 manifest 为 v2，但云端/HTTP 城市包仍是 v1（本地仅有 v1 旧缓存）→ 整套回退内置并拒绝旧缓存。
  server.overrides['cities/shanghai.json'] = v1.city;
  const mixed = restart(server, first.mock.storage);
  const r = await mixed.data.loadCityData('shanghai');
  assert.equal(r.source, 'bundled');
  assert.equal(r.stale, true);
  assert.equal(r.manifest.version, bundled.manifest.version);
  assert.equal(r.cityPkg.version, bundled.cities.shanghai.version);
  assert.equal(r.catalog.version, bundled.catalog.version);
  assert.equal(mixed.mock.storage.get('arkmap:city:shanghai'), undefined);
  delete server.overrides['cities/shanghai.json'];

  // 门店详情同样按 id 校验：云端返回错 id 时回退 HTTPS，仍错误则回退内置。
  const wrongDetail = { ...server.stores['store-sh-001'], id: 'store-sh-999' };
  server.overrides['stores/store-sh-001.json'] = wrongDetail;
  const badDetail = setup(server);
  await badDetail.data.getManifest();
  const d = await badDetail.data.getStoreDetail('store-sh-001');
  assert.equal(d.source, 'bundled');
  assert.equal(d.stale, true);
  assert.equal(d.detail.id, 'store-sh-001');
  assert.equal(badDetail.mock.storage.get('arkmap:store:store-sh-001'), undefined);
  delete server.overrides['stores/store-sh-001.json'];

  // 门店详情正常走云端并带版本化名称（manifest 预加载后进入云通道）。
  const goodDetail = setup(server);
  const manifest = await goodDetail.data.getManifest();
  assert.equal(manifest.transport, 'cloud');
  const ok = await goodDetail.data.getStoreDetail('store-sh-001');
  assert.equal(ok.source, 'remote');
  assert.equal(ok.transport, 'cloud');
  assert.ok(ok.detail.name.endsWith(v2.city.version));
  assert.equal(goodDetail.mock.calls.request.length, 0);
});

test('空地址内置契约与配置缺失：dataBaseUrl 为空时即使已配置云也不调用云函数/不请求', async () => {
  const v1 = makeVersion('2026.12.27-66666666');
  const server = makeDataServer().use(v1);

  const empty = setup(server, { dataBaseUrl: '' });
  const city = await empty.data.loadCityData('shanghai');
  assert.equal(city.source, 'bundled');
  assert.equal(city.stale, false);
  assert.equal(city.cityPkg.version, bundled.cities.shanghai.version);
  const detail = await empty.data.getStoreDetail('store-sh-001');
  assert.equal(detail.source, 'bundled');
  assert.equal(detail.stale, false);
  assert.equal(cloudCalls(empty.mock).length, 0, '空地址时不得调用云函数');
  assert.equal(empty.mock.calls.request.length, 0);

  // cloudEnv 为空：即使存在 wx.cloud 也不走云函数，直接 HTTPS。
  const noEnv = setup(server, { cloudEnv: '' });
  const remote = await noEnv.data.loadCityData('shanghai');
  assert.equal(remote.source, 'remote');
  assert.equal(remote.transport, 'http');
  assert.equal(cloudCalls(noEnv.mock).length, 0);

  // dataCloudFunction 为空：同样不调用云函数。
  const noFn = setup(server, { dataCloudFunction: '' });
  const remote2 = await noFn.data.loadCityData('shanghai');
  assert.equal(remote2.source, 'remote');
  assert.equal(remote2.transport, 'http');
  assert.equal(cloudCalls(noFn.mock).length, 0);

  // 基础库无 wx.cloud：回退 HTTPS。
  const noApi = setup(server, { noCloudApi: true });
  const remote3 = await noApi.data.loadCityData('shanghai');
  assert.equal(remote3.source, 'remote');
  assert.equal(remote3.transport, 'http');
  assert.equal(noApi.mock.calls.request.length > 0, true);
});

test('云函数异常与超时：reject/抛出/非对象 result 均降级到 HTTPS', async () => {
  const v1 = makeVersion('2026.12.27-77777777');
  const server = makeDataServer().use(v1);

  const rejected = setup(server);
  server.cloudHook = () => Promise.reject({ errMsg: 'cloud.callFunction:fail timeout' });
  const r1 = await rejected.data.loadCityData('shanghai');
  assert.equal(r1.source, 'remote');
  assert.equal(r1.transport, 'http');
  assert.equal(r1.cityPkg.version, v1.city.version);

  const thrown = setup(server);
  server.cloudHook = () => {
    throw new Error('callFunction unavailable');
  };
  const r2 = await thrown.data.loadCityData('shanghai');
  assert.equal(r2.source, 'remote');
  assert.equal(r2.transport, 'http');

  const weird = setup(server);
  server.cloudHook = () => ({ result: null });
  const r3 = await weird.data.loadCityData('shanghai');
  assert.equal(r3.source, 'remote');
  assert.equal(r3.transport, 'http');
  server.cloudHook = null;
});
