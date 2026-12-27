import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const CF_ROOT = path.join(ROOT, 'cloudfunctions', 'getMapData');
const req = createRequire(import.meta.url);
const lib = req(path.join(CF_ROOT, 'lib.js'));

function manifestOf(version) {
  return {
    version,
    generated_at: '2026-12-28T00:00:00Z',
    counts: { stores: 50, visible_stores: 30, observations: 16, boxes: 7, cities: 1 },
    cities: {
      shanghai: {
        name: '上海',
        file: 'cities/shanghai.json',
        sha256: 'a'.repeat(64),
        size: 100,
        store_count: 1,
        updated_at: '2026-12-27T00:00:00Z',
        version,
      },
    },
    catalog: { file: 'catalog/boxes.json', sha256: 'b'.repeat(64), box_count: 1 },
  };
}

function catalogOf(version) {
  return { version, boxes: [{ id: 'box-pass-24' }] };
}

function cityOf(version) {
  return {
    city: 'shanghai',
    version,
    store_count: 1,
    observation_count: 1,
    stores: [{ id: 'store-sh-001', name: '测试店·' + version, latitude: 31.2, longitude: 121.4 }],
    observations: [{ id: 'obs-1', store_id: 'store-sh-001' }],
  };
}

// 真实格式：门店详情无内嵌 version，绑定 manifest 版本。
function storeOf(version) {
  return {
    id: 'store-sh-001',
    name: '测试店·' + version,
    latitude: 31.2,
    longitude: 121.4,
    observations: [],
    boxes: [],
    sources: [],
  };
}

function makeServer(initialVersion) {
  const server = { version: initialVersion, calls: [], gates: {}, fail: {} };
  server.setVersion = (v) => {
    server.version = v;
  };
  server.dataFor = (rel) => {
    const v = server.version;
    if (rel === 'manifest.json') return manifestOf(v);
    if (rel === 'catalog/boxes.json') return catalogOf(v);
    if (rel === 'cities/shanghai.json') return cityOf(v);
    if (rel === 'stores/store-sh-001.json') return storeOf(v);
    return null;
  };
  server.request = async (url) => {
    const rel = url.pathname.slice('/arkmap/map-data/'.length);
    server.calls.push({ rel, url: url.toString(), version: server.version });
    assert.equal(url.origin, 'https://shendeguize.github.io');
    assert.ok(url.pathname.startsWith('/arkmap/map-data/'));
    if (server.gates[rel]) {
      const gate = server.gates[rel];
      server.gates[rel] = null;
      const vAtStart = server.version;
      await gate.promise;
      if (server.fail[rel]) throw new lib.FetchError(server.fail[rel]);
      const snap = gate.snapshot || server.dataFor(rel);
      void vAtStart;
      return JSON.stringify(snap);
    }
    if (server.fail[rel]) throw new lib.FetchError(server.fail[rel]);
    const data = server.dataFor(rel);
    if (!data) throw new lib.FetchError('UPSTREAM_HTTP');
    return JSON.stringify(data);
  };
  return server;
}

function gate() {
  let release;
  const promise = new Promise((resolve) => {
    release = resolve;
  });
  return { promise, release };
}

const V1 = '2026.12.27-11111111';
const V2 = '2026.12.28-22222222';

test('换版时旧资源缓存失效，新 manifest 与旧资源不混用', async () => {
  let clock = 1000;
  const server = makeServer(V1);
  const handler = lib.createHandler({ request: server.request, now: () => clock, cacheTtlMs: 60000 });

  assert.equal((await handler.main({ path: 'manifest.json' })).data.version, V1);
  assert.equal((await handler.main({ path: 'cities/shanghai.json' })).data.version, V1);
  assert.equal((await handler.main({ path: 'stores/store-sh-001.json' })).data.name.endsWith(V1), true);

  // 上游换版，manifest 过期后重新拉取。
  server.setVersion(V2);
  clock += 60001;
  const m2 = await handler.main({ path: 'manifest.json' });
  assert.equal(m2.data.version, V2);

  // 旧城市缓存已失效，返回 V2 而不是缓存 V1。
  const city = await handler.main({ path: 'cities/shanghai.json' });
  assert.equal(city.data.version, V2);
  const store = await handler.main({ path: 'stores/store-sh-001.json' });
  assert.ok(store.data.name.endsWith(V2), store.data.name);
  // 版本未参与 URL 构造。
  assert.ok(server.calls.every((c) => !c.url.includes(V1) && !c.url.includes(V2)));
});

test('并发旧请求不会回填换版后的缓存', async () => {
  let clock = 1000;
  const server = makeServer(V1);
  const handler = lib.createHandler({ request: server.request, now: () => clock, cacheTtlMs: 60000 });

  assert.equal((await handler.main({ path: 'manifest.json' })).data.version, V1);
  clock += 60001;

  // 旧版本 city 请求挂起。
  const oldGate = gate();
  oldGate.snapshot = cityOf(V1);
  server.gates['cities/shanghai.json'] = oldGate;
  const oldCityPromise = handler.main({ path: 'cities/shanghai.json' });

  // 新 manifest 完成换版。
  server.setVersion(V2);
  assert.equal((await handler.main({ path: 'manifest.json' })).data.version, V2);

  oldGate.release();
  const oldCity = await oldCityPromise;
  // 旧版本资源不得伪装成功，也不得污染缓存。
  assert.deepEqual(oldCity, { ok: false, code: 'VERSION_MISMATCH' });

  const city = await handler.main({ path: 'cities/shanghai.json' });
  assert.equal(city.ok, true);
  assert.equal(city.data.version, V2);
});

test('并发 manifest 请求单飞，旧响应不会回退后续版本', async () => {
  let clock = 1000;
  const server = makeServer(V1);
  const handler = lib.createHandler({ request: server.request, now: () => clock, cacheTtlMs: 60000 });

  // 冷启动并发：多次 manifest 请求共享同一次上游拉取。
  const gate1 = gate();
  gate1.snapshot = manifestOf(V1);
  server.gates['manifest.json'] = gate1;
  const p1 = handler.main({ path: 'manifest.json' });
  const p2 = handler.main({ path: 'manifest.json' });
  await new Promise((r) => setImmediate(r));
  gate1.release();
  const [r1, r2] = await Promise.all([p1, p2]);
  assert.equal(r1.data.version, V1);
  assert.deepEqual(r2, r1);
  assert.equal(server.calls.filter((c) => c.rel === 'manifest.json').length, 1);

  // 过期后上游换版，旧版本响应晚到也不会覆盖已经建立的缓存；
  // 下一次过期请求取到 V2 并失效旧资源缓存。
  clock += 60001;
  const gate2 = gate();
  gate2.snapshot = manifestOf(V1);
  server.gates['manifest.json'] = gate2;
  const stale = handler.main({ path: 'manifest.json' });
  server.setVersion(V2);
  gate2.release();
  assert.equal((await stale).data.version, V1);
  clock += 60001;
  const fresh = await handler.main({ path: 'manifest.json' });
  assert.equal(fresh.data.version, V2);
  const city = await handler.main({ path: 'cities/shanghai.json' });
  assert.equal(city.data.version, V2);
});

test('无版本旧客户端保持兼容，资源按最新实际版本返回', async () => {
  const server = makeServer(V1);
  const handler = lib.createHandler({ request: server.request, now: () => 1000 });
  // 不带 version 的旧调用。
  const m = await handler.main({ path: 'manifest.json' });
  assert.equal(m.ok, true);
  assert.equal(m.data.version, V1);
  const city = await handler.main({ path: 'cities/shanghai.json' });
  assert.equal(city.ok, true);
  assert.equal(city.data.version, V1);
  const store = await handler.main({ path: 'stores/store-sh-001.json' });
  assert.equal(store.ok, true);
  assert.ok(store.data.name.endsWith(V1));
});

test('event.version 按实际资源版本校验，不符返回 VERSION_MISMATCH 且不缓存', async () => {
  let clock = 1000;
  const server = makeServer(V1);
  const handler = lib.createHandler({ request: server.request, now: () => clock, cacheTtlMs: 60000 });
  assert.equal((await handler.main({ path: 'manifest.json' })).data.version, V1);
  assert.equal((await handler.main({ path: 'cities/shanghai.json', version: V1 })).data.version, V1);

  // 本地缓存版本与期望版本不符：跳过缓存取最新，不得伪装命中。
  const before = server.calls.length;
  const res = await handler.main({ path: 'cities/shanghai.json', version: V2 });
  assert.deepEqual(res, { ok: false, code: 'VERSION_MISMATCH' });
  assert.equal(server.calls.length, before + 1);

  // 非法版本类型被拒绝且不发起请求。
  const badBefore = server.calls.length;
  for (const version of ['', 123, {}, 'x'.repeat(129)]) {
    const r = await handler.main({ path: 'manifest.json', version });
    assert.deepEqual(r, { ok: false, code: 'INVALID_VERSION' });
  }
  assert.equal(server.calls.length, badBefore);
});

test('显式期望版本命中缓存并校验；门店按 manifest 实际版本校验', async () => {
  const server = makeServer(V1);
  const handler = lib.createHandler({ request: server.request, now: () => 1000, cacheTtlMs: 60000 });
  await handler.main({ path: 'manifest.json' });
  const c1 = await handler.main({ path: 'cities/shanghai.json', version: V1 });
  assert.equal(c1.ok, true);
  const calls = server.calls.length;
  const c2 = await handler.main({ path: 'cities/shanghai.json', version: V1 });
  assert.equal(c2.ok, true);
  assert.equal(server.calls.length, calls);

  // 门店详情无内嵌 version：期望版本与 manifest 不符则拒绝。
  const badStore = await handler.main({ path: 'stores/store-sh-001.json', version: V2 });
  assert.deepEqual(badStore, { ok: false, code: 'VERSION_MISMATCH' });
  const goodStore = await handler.main({ path: 'stores/store-sh-001.json', version: V1 });
  assert.equal(goodStore.ok, true);
  assert.ok(goodStore.data.name.endsWith(V1));
});

test('上游资源内嵌版本与 manifest 不符时拒绝且不写入缓存', async () => {
  const server = makeServer(V1);
  const original = server.request;
  const request = async (url) => {
    const rel = url.pathname.slice('/arkmap/map-data/'.length);
    if (rel === 'cities/shanghai.json') {
      server.calls.push({ rel, url: url.toString(), version: 'mismatch' });
      return JSON.stringify(cityOf('2026.12.20-00000000'));
    }
    return original(url);
  };
  const handler = lib.createHandler({ request, now: () => 1000, cacheTtlMs: 60000 });
  await handler.main({ path: 'manifest.json' });

  // 上游城市资源仍为旧版本：不得与当前 manifest 混用。
  const res = await handler.main({ path: 'cities/shanghai.json' });
  assert.deepEqual(res, { ok: false, code: 'VERSION_MISMATCH' });
  assert.equal(handler._cache.has('cities/shanghai.json'), false);
});

test('失败不缓存：上游失败后恢复可立即成功，且版本仍正确', async () => {
  const server = makeServer(V1);
  server.fail['cities/shanghai.json'] = 'UPSTREAM_ERROR';
  const handler = lib.createHandler({ request: server.request, now: () => 1000, cacheTtlMs: 60000 });
  assert.equal((await handler.main({ path: 'manifest.json' })).data.version, V1);
  assert.deepEqual(await handler.main({ path: 'cities/shanghai.json' }), {
    ok: false,
    code: 'UPSTREAM_ERROR',
  });
  assert.equal(handler._cache.has('cities/shanghai.json'), false);
  delete server.fail['cities/shanghai.json'];
  const res = await handler.main({ path: 'cities/shanghai.json' });
  assert.equal(res.ok, true);
  assert.equal(res.data.version, V1);
});

test('真实构建产物格式（dist）可被校验并正确绑定版本', async () => {
  const dist = path.join(ROOT, 'dist');
  if (!fs.existsSync(path.join(dist, 'manifest.json'))) {
    // 不虚构数据：无构建产物时跳过。
    return;
  }
  const read = (rel) => fs.readFileSync(path.join(dist, rel), 'utf8');
  const handler = lib.createHandler({
    request: async (url) => {
      const rel = url.pathname.slice('/arkmap/map-data/'.length);
      if (rel === 'cities/shanghai.json') return read('cities/shanghai.json');
      if (rel === 'catalog/boxes.json') return read('catalog/boxes.json');
      if (rel === 'manifest.json') return read('manifest.json');
      if (/^stores\/store-sh-\d{3}\.json$/.test(rel)) return read(rel);
      throw new lib.FetchError('UPSTREAM_HTTP');
    },
    now: () => 1000,
    cacheTtlMs: 60000,
  });
  const m = await handler.main({ path: 'manifest.json' });
  assert.equal(m.ok, true, JSON.stringify(m));
  const city = await handler.main({ path: 'cities/shanghai.json' });
  assert.equal(city.ok, true, JSON.stringify(city));
  assert.equal(city.data.version, m.data.version);
  const catalog = await handler.main({ path: 'catalog/boxes.json' });
  assert.equal(catalog.ok, true);
  assert.equal(catalog.data.version, m.data.version);
  const storeId = city.data.stores[0].id;
  const store = await handler.main({ path: 'stores/' + storeId + '.json', version: m.data.version });
  assert.equal(store.ok, true, JSON.stringify(store));
  assert.equal(store.data.id, storeId);
  // 错误期望版本被拒绝。
  const wrong = await handler.main({ path: 'cities/shanghai.json', version: '1999.01.01-deadbeef' });
  assert.deepEqual(wrong, { ok: false, code: 'VERSION_MISMATCH' });
});

test('独立冷实例：带版本门店仅拉一次 manifest，无版本旧客户端不额外预取', async () => {
  const server = makeServer(V1);
  const withVersion = lib.createHandler({ request: server.request, now: () => 1000 });
  const r1 = await withVersion.main({ path: 'stores/store-sh-001.json', version: V1 });
  assert.equal(r1.ok, true);
  assert.deepEqual(
    server.calls.map((c) => c.rel),
    ['manifest.json', 'stores/store-sh-001.json']
  );

  const server2 = makeServer(V1);
  const noVersion = lib.createHandler({ request: server2.request, now: () => 1000 });
  const r2 = await noVersion.main({ path: 'stores/store-sh-001.json' });
  assert.equal(r2.ok, true);
  assert.ok(r2.data.name.endsWith(V1));
  assert.deepEqual(
    server2.calls.map((c) => c.rel),
    ['stores/store-sh-001.json']
  );
});

test('冷实例带版本门店与 manifest 并行获取，且不污染缓存', async () => {
  const server = makeServer(V1);
  const started = [];
  const original = server.request;
  const manifestGate = gate();
  server.gates['manifest.json'] = manifestGate;
  const request = async (url) => {
    const rel = url.pathname.slice('/arkmap/map-data/'.length);
    started.push(rel);
    return original(url);
  };
  const handler = lib.createHandler({ request, now: () => 1000, cacheTtlMs: 60000 });
  const pending = handler.main({ path: 'stores/store-sh-001.json', version: V1 });
  await new Promise((r) => setImmediate(r));
  // manifest 尚未返回时门店详情请求已发起，证明两者并行而非串行。
  assert.deepEqual(started, ['manifest.json', 'stores/store-sh-001.json']);
  manifestGate.release();
  const res = await pending;
  assert.equal(res.ok, true);
  assert.equal(res.data.name.endsWith(V1), true);
  assert.deepEqual(server.calls.map((c) => c.rel), ['manifest.json', 'stores/store-sh-001.json']);

  // 显式版本与上游 manifest 不符时，并行门店详情不得写入缓存。
  const server2 = makeServer(V1);
  const handler2 = lib.createHandler({ request: server2.request, now: () => 1000 });
  const bad = await handler2.main({ path: 'stores/store-sh-001.json', version: V2 });
  assert.deepEqual(bad, { ok: false, code: 'VERSION_MISMATCH' });
  assert.equal(handler2._cache.has('stores/store-sh-001.json'), false);
  assert.equal(handler2._cache.get('manifest.json').version, V1);
});

test('manifest 过期后旧客户端不再持续 VERSION_MISMATCH，并刷新到新版本', async () => {
  let clock = 1000;
  const server = makeServer(V1);
  const handler = lib.createHandler({ request: server.request, now: () => clock, cacheTtlMs: 60000 });
  await handler.main({ path: 'manifest.json' });
  await handler.main({ path: 'cities/shanghai.json' });
  await handler.main({ path: 'stores/store-sh-001.json' });

  server.setVersion(V2);
  clock += 60001;
  const before = server.calls.length;
  const city = await handler.main({ path: 'cities/shanghai.json' });
  assert.equal(city.ok, true);
  assert.equal(city.data.version, V2);
  const store = await handler.main({ path: 'stores/store-sh-001.json' });
  assert.equal(store.ok, true);
  assert.ok(store.data.name.endsWith(V2));
  const manifest = await handler.main({ path: 'manifest.json' });
  assert.equal(manifest.data.version, V2);
  // 城市触发一次 manifest 确认后即缓存，后续门店与 manifest 复用缓存，不重复上游请求。
  assert.deepEqual(server.calls.slice(before).map((c) => c.rel), [
    'cities/shanghai.json',
    'manifest.json',
    'stores/store-sh-001.json',
  ]);
});

test('任意显式版本不能回退或污染缓存', async () => {
  let clock = 1000;
  const server = makeServer(V1);
  const handler = lib.createHandler({ request: server.request, now: () => clock, cacheTtlMs: 60000 });
  await handler.main({ path: 'manifest.json' });
  server.setVersion(V2);
  clock += 60001;
  assert.equal((await handler.main({ path: 'manifest.json' })).data.version, V2);

  // 上游回滚出 V1 资源，显式 V1 请求不得把全局版本拉回 V1 或写入缓存。
  server.setVersion(V1);
  const rollback = await handler.main({ path: 'cities/shanghai.json', version: V1 });
  assert.deepEqual(rollback, { ok: false, code: 'VERSION_MISMATCH' });
  assert.equal(handler._cache.has('cities/shanghai.json'), false);
  // manifest 缓存仍为 V2，无版本旧客户端不会拿到 V1 资源。
  server.setVersion(V2);
  const old = await handler.main({ path: 'cities/shanghai.json' });
  assert.equal(old.ok, true);
  assert.equal(old.data.version, V2);
});
