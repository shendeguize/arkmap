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
const STORE_ID = 'store-sh-001';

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
  const stores = {};
  for (const [id, detail] of Object.entries(bundled.stores)) {
    const copy = structuredClone(detail);
    copy.name = copy.name + '·' + version;
    stores[id] = copy;
  }
  return { manifest, city, catalog, stores };
}

function makeServer(initial) {
  const server = {
    current: initial,
    calls: [],
    mismatchAllStores: false,
  };
  server.use = (v) => {
    server.current = v;
  };
  server.dataFor = (path) => {
    const v = server.current;
    if (path === 'manifest.json') return v.manifest;
    if (path === 'cities/shanghai.json') return v.city;
    if (path === 'catalog/boxes.json') return v.catalog;
    if (path === 'stores/' + STORE_ID + '.json') return v.stores[STORE_ID];
    return undefined;
  };
  server.cloudHandler = (opts) => {
    assert.equal(opts.name, 'getMapData');
    const path = opts.data && opts.data.path;
    const version = opts.data && opts.data.version;
    server.calls.push({ path, version });
    if (path.startsWith('stores/') && server.onStoreRequest) server.onStoreRequest();
    if (path.startsWith('stores/') && server.storeGate) {
      const gate = server.storeGate;
      server.storeGate = null;
      const snapshot = structuredClone(gate.snapshot);
      return gate.promise.then(() => ({ result: { ok: true, data: snapshot } }));
    }
    if (path.startsWith('stores/') && (server.mismatchAllStores || version !== server.current.manifest.version)) {
      return { result: { ok: false, code: 'VERSION_MISMATCH' } };
    }
    const data = server.dataFor(path);
    if (data === undefined) return { result: { ok: false, code: 'INVALID_PATH' } };
    return { result: { ok: true, data: structuredClone(data) } };
  };
  server.request = (opts) => {
    Promise.resolve().then(() => {
      if (opts.fail) opts.fail({ errMsg: 'request:fail offline' });
    });
  };
  return server;
}

function setup(server) {
  clearMiniCache();
  const mock = createWxMock({
    request: server.request,
    cloudHandler: server.cloudHandler,
  });
  globalThis.wx = mock.wx;
  const config = loadMiniModule('config.js');
  config.dataBaseUrl = BASE;
  config.cloudEnv = 'test-env';
  config.dataCloudFunction = 'getMapData';
  const data = loadMiniModule('utils/data.js');
  return { data, mock };
}

test('客户端换版：远程详情 v1 后刷新 manifest v2，同 id 返回 v2 且请求带 version', async () => {
  const v1 = makeVersion('2026.12.27-11111111');
  const v2 = makeVersion('2026.12.28-22222222');
  const server = makeServer(v1);
  const { data, mock } = setup(server);

  const first = await data.getStoreDetail(STORE_ID);
  assert.equal(first.source, 'remote');
  assert.equal(first.transport, 'cloud');
  assert.equal(first.stale, false);
  assert.equal(first.detail.id, STORE_ID);
  assert.ok(first.detail.name.endsWith(v1.manifest.version), '首次详情应为 v1');

  // 远端切到 v2，客户端强制刷新 manifest。
  server.use(v2);
  const manifest = await data.getManifest({ force: true });
  assert.equal(manifest.manifest.version, v2.manifest.version);
  assert.equal(manifest.source, 'remote');
  assert.equal(manifest.transport, 'cloud');

  // 同 id 再次读取详情必须返回 v2，不能复用 v1 内存/存储缓存。
  const second = await data.getStoreDetail(STORE_ID);
  assert.equal(second.source, 'remote');
  assert.equal(second.transport, 'cloud');
  assert.equal(second.stale, false);
  assert.equal(second.detail.id, STORE_ID);
  assert.ok(second.detail.name.endsWith(v2.manifest.version), '刷新后详情应为 v2');
  assert.equal(second.detail.name, v2.stores[STORE_ID].name);

  const storeCalls = server.calls.filter((c) => c.path === 'stores/' + STORE_ID + '.json');
  assert.equal(storeCalls.length, 2);
  assert.deepEqual(
    storeCalls.map((c) => c.version),
    [v1.manifest.version, v2.manifest.version],
    '每次详情请求都必须携带当前 manifest 版本'
  );
  const manifestCalls = server.calls.filter((c) => c.path === 'manifest.json');
  assert.equal(manifestCalls.length, 2);
  assert.equal(manifestCalls[0].version, undefined, 'manifest 请求不带 version');
  assert.equal(mock.storage.get('arkmap:store:' + STORE_ID).version, v2.manifest.version);
  assert.equal(mock.calls.request.length, 0, '云端成功时不发起 HTTP 请求');
  await flush(1);
});

test('VERSION_MISMATCH 至多重试一次：刷新 manifest 后仍不符则回退内置且不再重试', async () => {
  const v1 = makeVersion('2026.12.27-33333333');
  const v2 = makeVersion('2026.12.28-44444444');
  const server = makeServer(v1);
  server.mismatchAllStores = true;
  // 首次详情请求发出时远端已切到 v2：该请求返回 VERSION_MISMATCH，
  // 客户端强制刷新 manifest 得到 v2，重试一次仍返回 VERSION_MISMATCH。
  let switched = false;
  server.onStoreRequest = () => {
    if (!switched) {
      switched = true;
      server.use(v2);
    }
  };
  const { data, mock } = setup(server);

  const result = await data.getStoreDetail(STORE_ID);

  assert.equal(result.source, 'bundled');
  assert.equal(result.stale, true);
  assert.equal(result.detail.id, STORE_ID);
  assert.match(String(result.error), /VERSION_MISMATCH/);

  const storeCalls = server.calls.filter((c) => c.path === 'stores/' + STORE_ID + '.json');
  assert.deepEqual(
    storeCalls.map((c) => c.version),
    [v1.manifest.version, v2.manifest.version],
    '详情请求只允许初次与一次重试'
  );
  const manifestCalls = server.calls.filter((c) => c.path === 'manifest.json');
  assert.equal(manifestCalls.length, 2, '仅初次 manifest 与一次强制刷新');
  assert.equal(mock.calls.request.length, 0, '云函数返回业务码时不应触发 HTTP 回退');
  await flush(1);
});

test('换版后重试成功：详情遇 VERSION_MISMATCH 刷新 manifest 到 v2 并重试返回 v2', async () => {
  const v1 = makeVersion('2026.12.27-55555555');
  const v2 = makeVersion('2026.12.28-66666666');
  const server = makeServer(v1);
  const { data, mock } = setup(server);

  // 启动时预加载 manifest v1。
  const initial = await data.getManifest();
  assert.equal(initial.manifest.version, v1.manifest.version);

  // 远端切到 v2，但客户端 manifest 仍是内存中的 v1：详情携带 v1 会收到 VERSION_MISMATCH。
  server.use(v2);
  const second = await data.getStoreDetail(STORE_ID);
  assert.equal(second.source, 'remote');
  assert.equal(second.transport, 'cloud');
  assert.equal(second.stale, false);
  assert.equal(second.detail.id, STORE_ID);
  assert.ok(second.detail.name.endsWith(v2.manifest.version), '重试后应返回 v2 详情');
  assert.equal(second.detail.name, v2.stores[STORE_ID].name);

  const storeCalls = server.calls.filter((c) => c.path === 'stores/' + STORE_ID + '.json');
  assert.deepEqual(
    storeCalls.map((c) => c.version),
    [v1.manifest.version, v2.manifest.version],
    '第二次请求为刷新 manifest 后的一次重试'
  );
  const manifestCalls = server.calls.filter((c) => c.path === 'manifest.json');
  assert.equal(manifestCalls.length, 2, '初次 manifest 与一次强制刷新');
  assert.equal(mock.storage.get('arkmap:store:' + STORE_ID).version, v2.manifest.version);
  assert.equal(mock.calls.request.length, 0, '版本冲突不应直连 HTTP 回退');
  await flush(1);
});

test('迟到请求不回填：换版前发出的 v1 详情在 manifest 切到 v2 后才返回，不写入缓存', async () => {
  const v1 = makeVersion('2026.12.27-77777777');
  const v2 = makeVersion('2026.12.28-88888888');
  const server = makeServer(v1);
  let release;
  const gatePromise = new Promise((resolve) => {
    release = resolve;
  });
  server.storeGate = { promise: gatePromise, snapshot: v1.stores[STORE_ID] };
  const { data, mock } = setup(server);

  const pending = data.getStoreDetail(STORE_ID);
  await flush(4);
  assert.equal(server.calls.filter((c) => c.path === 'stores/' + STORE_ID + '.json').length, 1);

  // 旧请求仍在途时远端切到 v2 并强制刷新 manifest。
  server.use(v2);
  const manifest = await data.getManifest({ force: true });
  assert.equal(manifest.manifest.version, v2.manifest.version);

  // 旧 v1 响应迟到返回，不得回填到存储或内存。
  release();
  const late = await pending;
  assert.equal(late.detail.id, STORE_ID);
  assert.equal(late.detail.name, v1.stores[STORE_ID].name);
  assert.equal(mock.storage.get('arkmap:store:' + STORE_ID), undefined, '迟到 v1 响应不得写入缓存');

  // 后续读取走 v2 并正常缓存。
  const fresh = await data.getStoreDetail(STORE_ID);
  assert.equal(fresh.source, 'remote');
  assert.equal(fresh.transport, 'cloud');
  assert.equal(fresh.stale, false);
  assert.equal(fresh.detail.name, v2.stores[STORE_ID].name);
  assert.equal(mock.storage.get('arkmap:store:' + STORE_ID).version, v2.manifest.version);
  assert.equal(mock.calls.request.length, 0);
  await flush(1);
});
