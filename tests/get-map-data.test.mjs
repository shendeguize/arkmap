import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { EventEmitter } from 'node:events';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const CF_ROOT = path.join(ROOT, 'cloudfunctions', 'getMapData');
const req = createRequire(import.meta.url);
const lib = req(path.join(CF_ROOT, 'lib.js'));

const MANIFEST = {
  version: '2026.12.27-test',
  generated_at: '2026-12-27T00:00:00Z',
  counts: { stores: 50, visible_stores: 30, observations: 16, boxes: 7, cities: 1 },
  cities: {
    shanghai: {
      name: '上海',
      file: 'cities/shanghai.json',
      sha256: 'a'.repeat(64),
      size: 100,
      store_count: 1,
      updated_at: '2026-12-26T00:00:00Z',
      version: '2026.12.27-test',
    },
  },
  catalog: { file: 'catalog/boxes.json', sha256: 'b'.repeat(64), box_count: 1 },
};

const CATALOG = { version: '2026.12.27-test', boxes: [{ id: 'box-pass-24' }] };

const CITY = {
  city: 'shanghai',
  version: '2026.12.27-test',
  store_count: 1,
  observation_count: 1,
  stores: [{ id: 'store-sh-001', name: '测试店', latitude: 31.2, longitude: 121.4 }],
  observations: [{ id: 'obs-1', store_id: 'store-sh-001' }],
};

const STORE = {
  id: 'store-sh-001',
  name: '测试店',
  latitude: 31.2,
  longitude: 121.4,
  observations: [],
  boxes: [],
  sources: [],
};

function fixtureFor(pathname) {
  if (pathname === 'manifest.json') return MANIFEST;
  if (pathname === 'catalog/boxes.json') return CATALOG;
  if (pathname === 'cities/shanghai.json') return CITY;
  if (pathname === 'stores/store-sh-001.json') return STORE;
  return null;
}

function makeFakeRequest(overrides = {}) {
  const calls = [];
  const request = async (url) => {
    calls.push(url.toString());
    assert.equal(url.origin, 'https://shendeguize.github.io');
    assert.ok(url.pathname.startsWith('/arkmap/map-data/'));
    const rel = url.pathname.slice('/arkmap/map-data/'.length);
    if (overrides[rel]) return overrides[rel](url);
    const data = fixtureFor(rel);
    if (!data) throw new lib.FetchError('UPSTREAM_HTTP');
    return JSON.stringify(data);
  };
  return { request, calls };
}

test('package.json 无依赖，不依赖 wx-server-sdk', () => {
  const pkg = req(path.join(CF_ROOT, 'package.json'));
  assert.equal(pkg.main, 'index.js');
  assert.deepEqual(pkg.dependencies || {}, {});
  const src = execFileSync('cat', [path.join(CF_ROOT, 'index.js'), path.join(CF_ROOT, 'lib.js')], {
    encoding: 'utf8',
  });
  assert.ok(!/wx-server-sdk/.test(src));
});

test('正常路径返回四类公开数据', async () => {
  const { request, calls } = makeFakeRequest();
  const handler = lib.createHandler({ request, now: () => 1000 });
  const cases = [
    ['manifest.json', MANIFEST],
    ['catalog/boxes.json', CATALOG],
    ['cities/shanghai.json', CITY],
    ['stores/store-sh-001.json', STORE],
  ];
  for (const [p, expected] of cases) {
    const res = await handler.main({ path: p });
    assert.deepEqual(res, { ok: true, data: expected });
  }
  assert.equal(calls.length, 4);
  assert.ok(calls.every((u) => u.startsWith('https://shendeguize.github.io/arkmap/map-data/')));
});

test('非法路径一律拒绝且不发起请求', async () => {
  const { request, calls } = makeFakeRequest();
  const handler = lib.createHandler({ request });
  const bad = [
    undefined,
    null,
    '',
    {},
    { path: 123 },
    { path: '../manifest.json' },
    { path: '/manifest.json' },
    { path: 'https://evil.example/manifest.json' },
    { path: 'manifest.json?x=1' },
    { path: 'manifest.json#x' },
    { path: 'stores/../manifest.json' },
    { path: 'stores/store-sh-0001.json' },
    { path: 'stores/store-sh-abc.json' },
    { path: 'stores/store-sh-001.json/extra' },
    { path: 'stores\\store-sh-001.json' },
    { path: 'cities/beijing.json' },
    { path: 'other.json' },
    { path: 'stores/store-sh-001.json\n' },
  ];
  for (const event of bad) {
    const res = await handler.main(event);
    assert.deepEqual(res, { ok: false, code: 'INVALID_PATH' }, JSON.stringify(event));
  }
  assert.equal(calls.length, 0);
});

test('超时返回 UPSTREAM_TIMEOUT', async () => {
  const { request } = makeFakeRequest({
    'manifest.json': () => {
      throw new lib.FetchError('UPSTREAM_TIMEOUT');
    },
  });
  const handler = lib.createHandler({ request });
  const res = await handler.main({ path: 'manifest.json' });
  assert.deepEqual(res, { ok: false, code: 'UPSTREAM_TIMEOUT' });
});

test('httpsGetJson 真实超时会中止请求并返回 UPSTREAM_TIMEOUT', async () => {
  const fakeHttps = {
    request(options, onResponse) {
      const req = new EventEmitter();
      req.destroy = () => {};
      req.end = () => {};
      req.options = options;
      return req;
    },
  };
  const started = Date.now();
  await assert.rejects(
    lib.httpsGetJson(new URL('https://shendeguize.github.io/arkmap/map-data/manifest.json'), {
      timeoutMs: 30,
      maxBytes: 1024,
    }, fakeHttps),
    (err) => err instanceof lib.FetchError && err.code === 'UPSTREAM_TIMEOUT'
  );
  assert.ok(Date.now() - started < 2000);
});

test('httpsGetJson 拒绝重定向与超限响应', async () => {
  const makeFakeHttps = (status, headers = {}, chunks = []) => ({
    request(options, onResponse) {
      const req = new EventEmitter();
      req.destroy = () => {};
      req.end = () => {
        const res = new EventEmitter();
        res.statusCode = status;
        res.headers = headers;
        res.resume = () => {};
        res.destroy = () => {};
        onResponse(res);
        for (const c of chunks) res.emit('data', Buffer.from(c));
        if (status === 200) res.emit('end');
      };
      return req;
    },
  });
  const url = new URL('https://shendeguize.github.io/arkmap/map-data/manifest.json');
  await assert.rejects(
    lib.httpsGetJson(url, { timeoutMs: 1000, maxBytes: 1024 }, makeFakeHttps(302, { location: 'https://evil.example/x' })),
    (err) => err instanceof lib.FetchError && err.code === 'UPSTREAM_REDIRECT'
  );
  await assert.rejects(
    lib.httpsGetJson(url, { timeoutMs: 1000, maxBytes: 10 }, makeFakeHttps(200, {}, ['{"a":1,"b":2}'])),
    (err) => err instanceof lib.FetchError && err.code === 'RESPONSE_TOO_LARGE'
  );
  await assert.rejects(
    lib.httpsGetJson(url, { timeoutMs: 1000, maxBytes: 1024 }, makeFakeHttps(200, { 'content-length': '99999' })),
    (err) => err instanceof lib.FetchError && err.code === 'RESPONSE_TOO_LARGE'
  );
});

test('无效 JSON 返回 INVALID_JSON', async () => {
  const { request } = makeFakeRequest({ 'manifest.json': () => '{not json' });
  const handler = lib.createHandler({ request });
  assert.deepEqual(await handler.main({ path: 'manifest.json' }), {
    ok: false,
    code: 'INVALID_JSON',
  });
});

test('结构校验失败返回 INVALID_DATA', async () => {
  const { request } = makeFakeRequest({
    'manifest.json': () => JSON.stringify({ version: 1 }),
    'catalog/boxes.json': () => JSON.stringify({ version: 'x', boxes: 'nope' }),
    'cities/shanghai.json': () => JSON.stringify({ ...CITY, city: 'beijing' }),
    'stores/store-sh-001.json': () => JSON.stringify({ ...STORE, id: 'store-sh-002' }),
  });
  const handler = lib.createHandler({ request });
  for (const p of ['manifest.json', 'catalog/boxes.json', 'cities/shanghai.json', 'stores/store-sh-001.json']) {
    assert.deepEqual(await handler.main({ path: p }), { ok: false, code: 'INVALID_DATA' }, p);
  }
});

test('短时缓存命中且过期后重新拉取；失败不缓存', async () => {
  let clock = 1000;
  let fail = false;
  const { request, calls } = makeFakeRequest({
    'manifest.json': () => {
      if (fail) throw new lib.FetchError('UPSTREAM_ERROR');
      return JSON.stringify(MANIFEST);
    },
  });
  const handler = lib.createHandler({ request, now: () => clock, cacheTtlMs: 1000 });
  const first = await handler.main({ path: 'manifest.json' });
  assert.equal(first.ok, true);
  const second = await handler.main({ path: 'manifest.json' });
  assert.deepEqual(second, first);
  assert.equal(calls.length, 1);

  // 返回副本，调用方修改不会污染缓存。
  second.data.version = 'mutated';
  const third = await handler.main({ path: 'manifest.json' });
  assert.equal(third.data.version, MANIFEST.version);
  assert.equal(calls.length, 1);

  clock += 1001;
  await handler.main({ path: 'manifest.json' });
  assert.equal(calls.length, 2);

  // 过期后上游失败不写入缓存，恢复后可立即成功。
  clock += 1001;
  fail = true;
  assert.deepEqual(await handler.main({ path: 'manifest.json' }), {
    ok: false,
    code: 'UPSTREAM_ERROR',
  });
  fail = false;
  const recovered = await handler.main({ path: 'manifest.json' });
  assert.equal(recovered.ok, true);
  assert.equal(calls.length, 4);
});

test('缓存条目数有上限', async () => {
  const { request, calls } = makeFakeRequest();
  const handler = lib.createHandler({ request, now: () => 1000, cacheTtlMs: 60000, cacheMaxEntries: 2 });
  await handler.main({ path: 'manifest.json' });
  await handler.main({ path: 'catalog/boxes.json' });
  await handler.main({ path: 'cities/shanghai.json' });
  assert.equal(calls.length, 3);
  await handler.main({ path: 'catalog/boxes.json' });
  await handler.main({ path: 'cities/shanghai.json' });
  assert.equal(calls.length, 3);
  await handler.main({ path: 'manifest.json' });
  assert.equal(calls.length, 4);
});

test('httpsGetJson 正常读取 JSON 响应（受控夹具）', async () => {
  const body = JSON.stringify(MANIFEST);
  const fakeHttps = {
    request(options, onResponse) {
      const req = new EventEmitter();
      req.destroy = () => {};
      req.end = () => {
        const res = new EventEmitter();
        res.statusCode = 200;
        res.headers = { 'content-length': String(Buffer.byteLength(body)) };
        res.resume = () => {};
        res.destroy = () => {};
        onResponse(res);
        res.emit('data', Buffer.from(body));
        res.emit('end');
      };
      return req;
    },
  };
  const text = await lib.httpsGetJson(
    new URL('https://shendeguize.github.io/arkmap/map-data/manifest.json'),
    { timeoutMs: 1000, maxBytes: 4096 },
    fakeHttps
  );
  assert.deepEqual(JSON.parse(text), MANIFEST);
});

test('真实调用已发布源读取四类文件及版本', {
  skip: process.env.ARKMAP_RUN_ONLINE_TESTS === '1'
    ? false
    : '默认跳过：公网稳定性不计入 CI，需设置 ARKMAP_RUN_ONLINE_TESTS=1 单独验证',
}, async () => {
  const handler = lib.createHandler({ timeoutMs: 15000 });
  const manifest = await handler.main({ path: 'manifest.json' });
  assert.equal(manifest.ok, true, JSON.stringify(manifest));
  assert.ok(/^\d{4}\.\d{2}\.\d{2}-[a-f0-9]+$/.test(manifest.data.version));
  assert.ok(manifest.data.counts.visible_stores >= 1);

  const catalog = await handler.main({ path: 'catalog/boxes.json' });
  assert.equal(catalog.ok, true, JSON.stringify(catalog));
  assert.equal(catalog.data.version, manifest.data.version);

  const city = await handler.main({ path: 'cities/shanghai.json' });
  assert.equal(city.ok, true, JSON.stringify(city));
  assert.equal(city.data.version, manifest.data.version);
  assert.ok(city.data.stores.length >= 1);

  const storeId = city.data.stores[0].id;
  assert.match(storeId, /^store-sh-\d{3}$/);
  const store = await handler.main({ path: 'stores/' + storeId + '.json' });
  assert.equal(store.ok, true, JSON.stringify(store));
  assert.equal(store.data.id, storeId);
  assert.ok(store.data.name);

  // 非法路径在真实环境下同样被拒，不触网。
  assert.deepEqual(await handler.main({ path: 'https://example.com/' }), {
    ok: false,
    code: 'INVALID_PATH',
  });
});

test('投稿函数文件未被改动', () => {
  const out = execFileSync('git', ['status', '--porcelain', '--', 'cloudfunctions/submitStoreIssue'], {
    cwd: ROOT,
    encoding: 'utf8',
  });
  assert.equal(out.trim(), '');
});
