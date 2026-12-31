import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const CODEC_REL = 'miniprogram/utils/snapshot-codec.js';
const codec = require(path.join(ROOT, CODEC_REL));

function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object') {
    const out = {};
    for (const key of Object.keys(value).sort()) {
      if (value[key] !== undefined) out[key] = canonical(value[key]);
    }
    return out;
  }
  return value;
}

function sampleSnapshot() {
  return {
    schema: 1,
    version: '2026.12.31-554e2d4b',
    generated_at: '2026-12-30T19:12:23Z',
    cities: [
      { id: 'shanghai', name: '上海', prefix: 'sh', bounds: [120.8, 30.6, 122.2, 31.9], target: 100, count: 1 },
      { id: 'guangzhou', name: '广州', prefix: 'gz', bounds: [112.9, 22.5, 114.1, 23.9], target: 20, count: 0 },
    ],
    manifest: {
      version: '2026.12.31-554e2d4b',
      generated_at: '2026-12-30T19:12:23Z',
      counts: { cities: 1, stores: 1, visible_stores: 1, observations: 1, boxes: 1 },
      cities: { shanghai: { name: '上海', file: 'cities/shanghai.json', sha256: 'a'.repeat(64), size: 10, store_count: 1, updated_at: '2026-12-30T00:00:00Z', version: '2026.12.31-554e2d4b' } },
      catalog: { file: 'catalog/boxes.json', sha256: 'b'.repeat(64), box_count: 1 },
    },
    catalog: {
      version: '2026.12.31-554e2d4b',
      generated_at: '2026-12-30T19:12:23Z',
      boxes: [{ id: 'box-pass-24', box_no: '24.0', name: '盲盒 🎁 通行认证', notes: '', designs_per_box: 14, probability: '1/14' }],
    },
    packages: {
      shanghai: {
        city: 'shanghai',
        city_name: '上海',
        version: '2026.12.31-554e2d4b',
        generated_at: '2026-12-30T19:12:23Z',
        updated_at: '2026-12-30T19:12:23Z',
        store_count: 1,
        observation_count: 1,
        stores: [{ id: 'store-sh-001', name: '三月兽（上海店）', city: 'shanghai', city_name: '上海', latitude: 31.23, longitude: 121.47 }],
        observations: [{ id: 'obs-sh-001', store_id: 'store-sh-001', box_ids: ['box-pass-24'], notes: '记录 😀 含代理对' }],
      },
      guangzhou: {
        city: 'guangzhou',
        city_name: '广州',
        version: '2026.12.31-554e2d4b',
        generated_at: '2026-12-30T19:12:23Z',
        updated_at: '2026-12-30T19:12:23Z',
        store_count: 0,
        observation_count: 0,
        stores: [],
        observations: [],
      },
    },
    stores: {
      'store-sh-001': {
        id: 'store-sh-001',
        name: '三月兽（上海店）',
        city: 'shanghai',
        city_name: '上海',
        latitude: 31.23,
        longitude: 121.47,
        coordinate_system: 'GCJ-02',
        sources: [{ type: 'official_site', title: '来源', url: 'https://example.invalid/a', note: '含引号"与\\反斜杠' }],
        observations: [{ id: 'obs-sh-001', store_id: 'store-sh-001', box_ids: ['box-pass-24'], notes: '记录 😀 含代理对' }],
        boxes: [],
        notes: 'notes\n第二行',
      },
    },
  };
}

test('快照编解码：与旧格式逐字段深比较一致且重编码幂等', () => {
  const snapshot = sampleSnapshot();
  const encoded = codec.encodeSnapshot(snapshot);
  assert.equal(encoded.format, codec.FORMAT);
  assert.deepEqual(Object.keys(encoded.stores), ['store-sh-001']);
  assert.equal(encoded.stores['store-sh-001'], 1, '头部仅保留门店 ID 占位，不含详情');
  assert.equal(typeof encoded.payload, 'string');
  assert.match(encoded.payload, /^[A-Za-z0-9+/]+={0,2}$/);
  const text = `module.exports = ${JSON.stringify(canonical(encoded))};\n`;
  assert.equal(text.includes('\n'), true);
  assert.equal(text.trim().split('\n').length, 1, '单行紧凑');
  const parsed = JSON.parse(text.replace(/^module\.exports = /, '').replace(/;\n$/, ''));
  const decoded = codec.decodeSnapshot(parsed);
  assert.deepEqual(canonical(decoded), canonical(snapshot));
  const again = codec.encodeSnapshot(decoded);
  assert.equal(JSON.stringify(canonical(again)), JSON.stringify(canonical(encoded)), '重复编码字节一致');
  assert.doesNotMatch(text, /store-sh-001\.json|"store-sh-001":\{/);
});

test('快照编解码：兼容旧未压缩快照对象', () => {
  const legacy = sampleSnapshot();
  assert.equal(codec.decodeSnapshot(legacy), legacy);
  assert.throws(() => codec.decodeSnapshot({}), /缺少 manifest\/packages/);
  assert.throws(() => codec.decodeSnapshot(null), /格式无效/);
});

test('快照编解码：边界值、空容器、特殊键与顺序稳定', () => {
  const value = {
    packages: {
      z: { n: null, t: true, f: false, zero: 0, neg: -3.5, big: 1e21, small: 1e-7, empty: '', arr: [null, true, 3, 'x', [], {}], unicode: '𠮷野家🥳' },
      a: { nested: { z: 1, a: 2 } },
    },
    stores: {},
  };
  const encoded = codec.encodePayload(value);
  const decoded = codec.decodePayload(encoded);
  assert.deepEqual(canonical(decoded), canonical(value));
  assert.deepEqual(Object.keys(decoded.packages), ['a', 'z'], '解码保留编码时排序后的键序');
  assert.equal(codec.encodePayload(value), encoded, '编码确定性');
});

test('快照编解码：拒绝孤立 UTF-16 代理项，保留合法 emoji/代理对', () => {
  for (const bad of ['\ud800', '\udc00', 'a\ud800b', 'x\udc00y', '\ud83d']) {
    assert.throws(() => codec.encodePayload({ a: bad }), /孤立 UTF-16 代理项/, `应拒绝 ${JSON.stringify(bad)}`);
    assert.throws(
      () => codec.encodeSnapshot({ ...sampleSnapshot(), packages: { x: { a: bad } } }),
      /孤立 UTF-16 代理项/
    );
  }
  assert.throws(
    () => codec.encodeSnapshot({ ...sampleSnapshot(), version: 'v\ud800' }),
    /孤立 UTF-16 代理项/
  );
  for (const good of ['😀', '𠮷野家🥳', 'x😀y', '🎁']) {
    const value = { packages: { x: { a: good } }, stores: {} };
    const decoded = codec.decodePayload(codec.encodePayload(value));
    assert.equal(decoded.packages.x.a, good, `应保留 ${JSON.stringify(good)}`);
  }
  // 解码侧：含孤立代理项的头部、旧格式未压缩快照、CESU-8 编码的代理项字节均应拒绝。
  const headerBad = { ...codec.encodeSnapshot(sampleSnapshot()), version: 'v\ud800' };
  assert.throws(() => codec.decodeSnapshot(headerBad), /孤立 UTF-16 代理项/);
  const legacyBad = sampleSnapshot();
  legacyBad.stores['store-sh-001'].notes = 'bad \udc00';
  assert.throws(() => codec.decodeSnapshot(legacyBad), /孤立 UTF-16 代理项/);
  assert.throws(() => codec.utf8Decode([0xed, 0xa0, 0x80]), /UTF-8 代理项/);
  assert.throws(() => codec.utf8Decode([0xed, 0xb0, 0x80]), /UTF-8 代理项/);
  assert.equal(codec.utf8Decode([0xf0, 0x9f, 0x98, 0x80]), '😀');
  // 合法 emoji 经完整快照编码/JSON 往返后保持一致。
  const emojiSnap = sampleSnapshot();
  emojiSnap.packages.shanghai.stores[0].name = 'emoji 😀🎁 门店';
  const emojiEncoded = codec.encodeSnapshot(emojiSnap);
  assert.equal(
    codec.decodeSnapshot(JSON.parse(JSON.stringify(emojiEncoded))).packages.shanghai.stores[0].name,
    'emoji 😀🎁 门店'
  );
});

test('快照编解码：非法/篡改负载拒绝而不是静默降级', () => {
  const encoded = codec.encodeSnapshot(sampleSnapshot());
  const payload = encoded.payload;
  const bad = [
    ['', /payload 结构无效|展开|截断|非法/],
    ['%%%%', /Base64/],
    ['abc', /Base64/],
    ['AAAA', /非法|截断/],
    [payload.slice(0, -4), /非法|截断/],
    [`${payload.slice(0, 20)}AAAA${payload.slice(24)}`, /非法|截断|越界|结构|UTF-8/],
    ['A'.repeat(payload.length), /非法|截断|越界|UTF-8|结构/],
  ];
  for (const [text, pattern] of bad) {
    assert.throws(() => codec.decodePayload(text), pattern, `应拒绝: ${text.slice(0, 12)}`);
  }
  assert.throws(() => codec.decodeSnapshot({ format: codec.FORMAT, stores: {}, manifest: {}, cities: [], payload: 'AAAA' }), /非法|截断|越界|结构/);
  assert.throws(() => codec.decodeSnapshot({ format: 'other', payload }), /格式不匹配/);
});

test('快照编解码：纯 JS 实现约束（无 Buffer/require/eval/浏览器 API/网络）', () => {
  const source = fs.readFileSync(path.join(ROOT, CODEC_REL), 'utf8');
  for (const forbidden of [
    /\bBuffer\b/,
    /\bprocess\b/,
    /\brequire\s*\(/,
    /\beval\s*\(/,
    /\bFunction\s*\(/,
    /\bwindow\b/,
    /\bdocument\b/,
    /\bfetch\s*\(/,
    /\bXMLHttpRequest\b/,
    /\bwx\./,
    /\bTextEncoder\b/,
    /\bTextDecoder\b/,
    /\bstructuredClone\b/,
  ]) {
    assert.doesNotMatch(source, forbidden, `codec 不应依赖: ${forbidden}`);
  }
});

test('真实快照：加载、解码性能与原生 API 兼容', () => {
  const snapshotPath = path.join(ROOT, 'miniprogram/snapshots/national.js');
  if (!fs.existsSync(snapshotPath)) return;
  const rawText = fs.readFileSync(snapshotPath, 'utf8');
  if (!rawText.startsWith('module.exports = {')) return;
  const parsed = JSON.parse(rawText.replace(/^module\.exports = /, '').replace(/;\n$/, ''));
  if (parsed.format !== codec.FORMAT) return;
  const started = Date.now();
  const decoded = codec.decodeSnapshot(parsed);
  const elapsed = Date.now() - started;
  assert.ok(elapsed < 2000, `解码耗时过长: ${elapsed}ms`);
  assert.ok(Array.isArray(decoded.cities) && decoded.cities.length > 0);
  assert.ok(Object.keys(decoded.stores).length === Object.keys(parsed.stores).length);
  for (const city of decoded.cities) {
    assert.ok(decoded.packages[city.id], `城市包缺失: ${city.id}`);
  }
  const national = require(path.join(ROOT, 'miniprogram/utils/national.js'));
  assert.equal(national.version(), decoded.version);
  assert.equal(national.allStores().length, Object.keys(decoded.stores).length);
  const firstStoreId = Object.keys(decoded.stores)[0];
  assert.deepEqual(national.detail(firstStoreId).detail, decoded.stores[firstStoreId]);
});
