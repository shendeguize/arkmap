import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const GUIDE_SOURCE = fs.readFileSync(path.join(ROOT, 'review/guide-data.js'), 'utf8');
const require = createRequire(import.meta.url);
const national = require('../miniprogram/utils/national.js');

function makeStorage() {
  const map = new Map();
  return { getItem: (k) => (map.has(k) ? map.get(k) : null), setItem: (k, v) => map.set(k, String(v)), removeItem: (k) => map.delete(k) };
}

function loadGuide() {
  const storage = makeStorage();
  const fetchImpl = () => Promise.reject(new Error('offline'));
  const window = {
    document: { baseURI: 'https://example.test/arkmap/review/' },
    localStorage: storage,
    ARKMAP_GUIDE_TIMEOUT_MS: 120,
    ARKMAP_GUIDE_OPTIONAL_GRACE_MS: 15,
  };
  const run = new Function(
    'window', 'document', 'localStorage', 'fetch', 'URL', 'AbortController', 'setTimeout', 'clearTimeout',
    GUIDE_SOURCE
  );
  run(window, window.document, storage, fetchImpl, URL, AbortController, setTimeout, clearTimeout);
  return window.ArkData;
}

function allData() {
  const stores = national.allStores();
  const boxes = national.boxes();
  const observations = [];
  for (const city of national.listCities()) {
    const pkg = national.city(city.id).cityPkg;
    if (Array.isArray(pkg.observations)) observations.push(...pkg.observations);
  }
  return { version: national.version(), stores, boxes, observations };
}

const ArkData = loadGuide();
const DATA = allData();
const storeHits = (q) => ArkData.search(DATA, q);
const storeIds = (q) => storeHits(q).map((s) => s.id);
const boxIds = (q) => ArkData.searchBoxes(DATA.boxes, q).map((b) => b.id);
const countByCity = (cityId) => DATA.stores.filter((s) => s.city === cityId).length;

test('方舟词仅命中 22 家明确方舟证据门店，不命中 unknown', () => {
  const expected = DATA.stores
    .filter((s) => ['main', 'many', 'some', 'formerly'].includes(s.arknights_level))
    .map((s) => s.id)
    .sort();
  assert.equal(expected.length, 22, '全国快照明确方舟证据门店应为 22 家');
  for (const q of ['明日方舟', '方舟', 'Arknights', 'arknights', 'ark', 'mrfz', '舟游', '明日方舟 谷子']) {
    const hits = storeHits(q);
    assert.deepEqual(hits.map((s) => s.id).sort(), expected, q + ' 仅命中 22 家明确方舟证据门店');
    assert.ok(hits.every((s) => s.arknights_level !== 'unknown'), q + ' 不得命中待核实门店');
  }
});

test('完整独立城市词严格匹配：南京 7、北京 17、南京 明日方舟 0，街道名保留', () => {
  for (const q of ['南京', ' 南京 ', '南京市']) {
    const hits = storeIds(q);
    assert.equal(hits.length, countByCity('nanjing'), q + ' 应仅命中南京门店');
    assert.ok(hits.every((id) => DATA.stores.find((s) => s.id === id).city === 'nanjing'));
  }
  assert.equal(storeIds('北京').length, countByCity('beijing'));
  assert.equal(storeIds('北京市').length, countByCity('beijing'));
  assert.equal(storeIds('上海').length, countByCity('shanghai'));
  assert.equal(storeIds('上海 方舟').length, 22, '上海 方舟按城市+明确证据命中');
  assert.equal(storeIds('南京 明日方舟').length, 0, '南京无明确方舟相关度门店');
  assert.equal(storeIds('上海 南京').length, 0, '互斥城市词不跨城拼接');
  assert.ok(storeIds('南京东路').some((id) => id === 'store-sh-001'), '完整街道南京东路保留');
  assert.ok(!storeIds('南京东路').some((id) => id.startsWith('store-nj')), '南京东路不得串到南京门店');
  assert.deepEqual(storeIds('北京路'), ['store-gz-011'], '广州北京路保留且不串北京门店');
  assert.deepEqual(storeIds('陈翔公路'), ['store-sh-067'], '完整街道路名保留');
});

test('干员/角色词仅命中盒号目录 44.0，门店为 0；盒号组合与分店口径保持', () => {
  for (const q of ['陈', 'chen', '陈sir', '塔露拉', '塔姐', '拉普兰德', '拉狗']) {
    assert.deepEqual(boxIds(q), ['box-pass-44'], q + ' 命中 44.0 盒号');
    assert.deepEqual(storeIds(q), [], q + ' 门店为 0');
  }
  assert.deepEqual(boxIds('52.0'), ['box-pass-52']);
  assert.deepEqual(storeIds('52.0'), [], '52.0 目录有结果但门店 0');
  assert.deepEqual(boxIds('54.0 怪奇'), ['box-pass-54']);
  assert.deepEqual(storeIds('54.0 怪奇').sort(), ['store-sh-051', 'store-sh-054']);
  assert.deepEqual(storeIds('明日方舟 54.0').sort(), ['store-sh-051', 'store-sh-054'], '方舟词+盒号仍只命中真实分店');
  assert.deepEqual(storeIds('陈 翔公路'), ['store-sh-067'], '带空格的完整路名仍可命中');
});

test('拼音连续搜索不退化：全拼与首字母仍可命中', () => {
  assert.ok(storeIds('sanyueshou').includes('store-sh-001'), '三月兽全拼');
  assert.ok(storeIds('sys').includes('store-sh-001'), '三月兽首字母');
  assert.ok(storeIds('bailian').includes('store-sh-001'), '百联全拼');
  assert.ok(storeIds('五角场').length > 0, '中文商圈词仍可命中');
  assert.ok(storeIds('百联ZX').some((id) => id === 'store-sh-001'), '中英混合词仍可命中');
  assert.ok(storeIds('三月兽 百联').length > 0, '多词组合仍可命中');
  assert.equal(storeIds('').length, DATA.stores.length, '空查询返回全部');
  assert.equal(storeIds('无结果xxyyzz').length, 0, '无关查询为空');
});

test('数据层静态约束：无可选链、无空值合并、未引入外部地址', () => {
  assert.doesNotMatch(GUIDE_SOURCE, /\?\.|\.\?\./, '不得使用可选链');
  assert.doesNotMatch(GUIDE_SOURCE, /\?\?/, '不得使用空值合并');
  assert.ok(!/https?:\/\//.test(GUIDE_SOURCE), '数据层不得引入外部地址');
});

test('方舟子串与泛词保护：park 仅字面店、方舟子 0，不误派生盒号或全部门店', () => {
  assert.deepEqual(storeIds('park').sort(), ['store-sh-065', 'store-xa-004'], 'park 仅命中字面店 sh-065 与 xa-004');
  assert.deepEqual(boxIds('park'), [], 'park 不因 ark 子串误派生盒号');
  assert.deepEqual(storeIds('方舟子'), [], '方舟子不按方舟子串命中门店');
  assert.deepEqual(boxIds('方舟子'), [], '方舟子不因方舟子串误派生盒号');
  for (const q of ['干员', '角色']) {
    assert.deepEqual(storeIds(q), [], q + ' 泛词命中全部盒号时不派生门店');
    assert.equal(boxIds(q).length, DATA.boxes.length, q + ' 仍保留盒号目录 8 盒');
  }
  assert.deepEqual(boxIds('方舟').length, DATA.boxes.length, '方舟别名仍命中盒号目录 8 盒');
  assert.equal(storeIds('方舟').length, 22, '方舟别名仍命中 22 家门店');
  assert.deepEqual(storeIds('陈'), [], '陈 门店 0');
  assert.deepEqual(boxIds('陈'), ['box-pass-44'], '陈 仍命中 1 盒');
  assert.deepEqual(storeIds('54.0 怪奇').sort(), ['store-sh-051', 'store-sh-054'], '54.0 怪奇 仍命中 051/054');
  for (const q of ['mark', 'dark', 'spark', 'lark', 'market', 'bark', 'parking', 'arkfan', '方舟乐园', '每日方舟']) {
    assert.deepEqual(storeIds(q), [], q + ' 门店 0');
    assert.deepEqual(boxIds(q), [], q + ' 盒号 0');
  }
});
