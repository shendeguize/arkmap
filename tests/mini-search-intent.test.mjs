import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { createWxMock, flush, loadPage } from './helpers/miniprogram-harness.mjs';

const require = createRequire(import.meta.url);
const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const MINI = path.join(ROOT, 'miniprogram');
const national = require('../miniprogram/utils/national.js');
const scope = require('../miniprogram/utils/record-scope.js');
const aliases = require('../miniprogram/utils/search-aliases.js');

function allData() {
  const stores = national.allStores();
  const boxes = national.boxes();
  const observations = [];
  for (const city of national.listCities()) {
    const pkg = national.city(city.id).cityPkg;
    if (Array.isArray(pkg.observations)) observations.push(...pkg.observations);
  }
  return { stores, boxes, observations };
}

const { stores: STORES, boxes: BOXES, observations: OBS } = allData();
const storeHits = (q) => scope.searchStores(STORES, BOXES, OBS, q);
const storeIds = (q) => storeHits(q).map((s) => s.id);
const boxIds = (q) => scope.searchBoxes(BOXES, q).map((b) => b.id);

function previewMock() {
  const mock = createWxMock({});
  mock.wx.getDeviceInfo = () => ({ platform: 'devtools' });
  return mock;
}

async function loadSearch(city, scopeName, mode, query) {
  const loaded = loadPage('pages/search/search.js', {
    wxMock: previewMock(),
    appData: { city },
    config: { dataBaseUrl: '' },
  });
  loaded.page.onLoad();
  await flush(4);
  loaded.page.setData({ scope: scopeName, mode, query }, () => loaded.page.runSearch());
  return loaded;
}

test('方舟词与别名只命中明确相关度或真实分店级证据门店，不靠品牌公告/旧址/待核实', () => {
  const expected = STORES.filter((store) => ['main', 'many', 'some', 'formerly'].includes(store.arknights_level)).map((s) => s.id);
  assert.ok(expected.length > 0, '真实数据应存在明确方舟相关度门店');
  assert.equal(expected.length, 22, '当前真实数据明确相关度门店数应与预期一致');
  for (const q of ['明日方舟', '方舟', 'Arknights', 'ark', 'mrfz', '舟游', '明日方舟 谷子']) {
    const hits = storeHits(q);
    assert.deepEqual(hits.map((s) => s.id).sort(), expected.slice().sort(), q + ' 只命中明确方舟证据门店');
    assert.ok(hits.every((s) => !['unknown', 'none'].includes(s.arknights_level) || scope.hasArknightsEvidence(s, OBS)), q + ' 不得靠待核实/品牌/旧址命中');
    assert.ok(!hits.some((s) => s.id === 'store-sh-049'), q + ' 旧址门店不因方舟词命中');
    assert.ok(hits.some((s) => s.id === 'store-sh-028'), q + ' 明确相关度门店仍可被方舟词命中');
    assert.ok(hits.every((s) => s.arknights_level !== 'unknown'), q + ' 当前数据不应命中待核实门店');
  }
  // 通用品类仍按品类匹配，不因方舟泛词额外推库存。
  const goods = STORES.filter((s) => (s.product_types || []).includes('official_goods')).map((s) => s.id).sort();
  const goodsHits = storeIds('谷子');
  assert.ok(goodsHits.length >= goods.length, '谷子保留官方周边品类门店');
  for (const id of goods) assert.ok(goodsHits.includes(id), '谷子应包含官方周边门店 ' + id);
  assert.deepEqual(storeIds('周边').sort(), goodsHits.slice().sort(), '周边与谷子同一通用品类口径');
});

test('完整独立城市词按规范 city id 匹配，保留街道名与范围选择', () => {
  const countByCity = (id) => STORES.filter((s) => s.city === id).length;
  for (const q of ['南京', ' 南京 ']) {
    const hits = storeIds(q);
    assert.equal(hits.length, countByCity('nanjing'), q + ' 应仅命中南京门店');
    assert.ok(hits.every((id) => STORES.find((s) => s.id === id).city === 'nanjing'));
  }
  assert.equal(storeIds('北京市').length, countByCity('beijing'));
  assert.equal(storeIds('北京').length, countByCity('beijing'));
  assert.equal(storeIds('上海').length, countByCity('shanghai'));
  assert.equal(storeIds('上海市').length, countByCity('shanghai'));
  assert.equal(storeIds('南京 明日方舟').length, 0, '南京范围无明确方舟相关度门店');
  assert.equal(storeIds('上海 方舟').length, 22, '上海 方舟按城市+明确证据命中');
  assert.ok(storeIds('南京东路').some((id) => id === 'store-sh-001'), '完整街道南京东路保留');
  assert.ok(!storeIds('南京东路').some((id) => id.startsWith('store-nj')), '南京东路不得串到南京门店');
  assert.deepEqual(storeIds('北京路'), ['store-gz-011'], '广州北京路保留且不串北京门店');
  assert.deepEqual(storeIds('陈翔公路'), ['store-sh-067'], '完整街道路名保留');
  assert.equal(storeIds('上海 南京').length, 0, '互斥城市词不跨城拼接');
});

test('干员/角色词命中盒号目录且门店 0；盒号组合与分店记录口径保持', () => {
  for (const q of ['陈', 'chen', '陈sir', '塔露拉', '塔姐', '拉普兰德', '拉狗']) {
    assert.deepEqual(boxIds(q), ['box-pass-44'], q + ' 命中 44.0 盒号');
    assert.deepEqual(storeIds(q), [], q + ' 门店为 0，不误中陈翔公路或拼音 cheng');
  }
  assert.deepEqual(boxIds('52.0'), ['box-pass-52']);
  assert.deepEqual(storeIds('52.0'), [], '52.0 目录有结果但门店 0');
  assert.deepEqual(boxIds('54.0 怪奇'), ['box-pass-54']);
  assert.deepEqual(storeIds('54.0 怪奇').sort(), ['store-sh-051', 'store-sh-054']);
  assert.deepEqual(storeIds('明日方舟 54.0').sort(), ['store-sh-051', 'store-sh-054'], '方舟词 + 盒号仍只命中真实分店');
  // 原有拼音连续搜索与简称保持。
  assert.ok(storeIds('sanyueshou').includes('store-sh-001'));
  assert.ok(storeIds('sys').includes('store-sh-001'));
  assert.ok(storeIds('bailian').includes('store-sh-001'));
  assert.deepEqual(boxIds('lapulande'), ['box-pass-44']);
  // 完整街道路名不被干员词拆字拦截。
  assert.deepEqual(storeIds('陈 翔公路'), ['store-sh-067']);
});

test('结果卡证据口径：分店计数只按分店，品牌公告/旧址不当本店到货，空态限于当前条件', async () => {
  assert.equal(scope.storeEvidenceText(STORES.find((s) => s.id === 'store-sh-028'), OBS).includes('品牌公告'), true);
  assert.equal(scope.storeEvidenceText(STORES.find((s) => s.id === 'store-sh-051'), OBS).includes('2 条'), true);
  assert.equal(scope.storeEvidenceText(STORES.find((s) => s.id === 'store-sh-054'), OBS).includes('1 条'), true);

  const { page } = await loadSearch('shanghai', 'city', 'store', '明日方舟');
  assert.equal(page.data.stores.length, 22);
  assert.match(page.data.storeNotice, /不代表现货|不代表实时库存/);
  const card = (id) => page.data.stores.find((s) => s.id === id);
  assert.match(card('store-sh-028').branchMetaText, /分店记录：暂无|不计入分店/);
  assert.match(card('store-sh-028').evidenceText, /品牌公告/);
  assert.match(card('store-sh-051').branchMetaText, /分店记录：2 条/);
  assert.match(card('store-sh-054').branchMetaText, /分店记录：1 条/);
  assert.ok(!card('store-sh-028').evidenceText.includes('到货'), '品牌公告不得表述为本店到货');

  const empty = await loadSearch('shanghai', 'national', 'store', '南京 明日方舟');
  assert.equal(empty.page.data.stores.length, 0);
  assert.match(empty.page.data.storeEmpty.title, /当前检索条件下/);
  assert.match(empty.page.data.storeEmpty.sub, /不代表无货/);

  const op = await loadSearch('shanghai', 'national', 'store', '陈');
  assert.equal(op.page.data.stores.length, 0);
  assert.equal(op.page.data.storeEmpty.kind, 'operator-only');
  assert.match(op.page.data.storeEmpty.sub, /44\.0/);

  const boxOp = await loadSearch('shanghai', 'national', 'box', '陈');
  assert.deepEqual(boxOp.page.data.boxes.map((b) => b.id), ['box-pass-44']);

  const cityMismatch = await loadSearch('shanghai', 'city', 'store', '南京');
  assert.equal(cityMismatch.page.data.stores.length, 0, '本城范围尊重原选择，不跨城命中');
  assert.match(cityMismatch.page.data.storeEmpty.sub, /其他城市|切换.*全国/);

  const street = await loadSearch('shanghai', 'city', 'store', '陈翔公路');
  assert.deepEqual(street.page.data.stores.map((s) => s.id), ['store-sh-067']);
  const road = await loadSearch('shanghai', 'city', 'store', '南京东路');
  assert.ok(road.page.data.stores.length > 0);
  assert.ok(road.page.data.stores.every((s) => s.city === 'shanghai'));

  const wxml = fs.readFileSync(path.join(MINI, 'pages/search/search.wxml'), 'utf8');
  assert.match(wxml, /item\.evidenceText/);
});

test('别名导出契约：城市词与干员词识别不引入新依赖或语法降级', () => {
  assert.deepEqual(aliases.matchCityToken('南京'), { cityId: 'nanjing' });
  assert.deepEqual(aliases.matchCityToken('北京市'), { cityId: 'beijing' });
  assert.equal(aliases.matchCityToken('南京东路'), null);
  assert.equal(aliases.matchCityToken('北京路'), null);
  assert.equal(aliases.isOperatorQuery('陈'), true);
  assert.equal(aliases.isOperatorQuery('chen'), true);
  assert.equal(aliases.isOperatorQuery('陈翔公路'), false);
  const js = fs.readFileSync(path.join(MINI, 'utils/search-aliases.js'), 'utf8');
  const rs = fs.readFileSync(path.join(MINI, 'utils/record-scope.js'), 'utf8');
  for (const src of [js, rs]) {
    assert.doesNotMatch(src, /\?\.|\.\?\./, '不得使用可选链');
    assert.doesNotMatch(src, /\?\?/, '不得使用空值合并');
  }
});

test('方舟子串与泛词保护：park 仅字面店、方舟子 0，不误派生盒号或全部门店', () => {
  assert.deepEqual(storeIds('park').sort(), ['store-sh-065', 'store-xa-004'], 'park 仅命中字面店 sh-065 与 xa-004');
  assert.deepEqual(boxIds('park'), [], 'park 不因 ark 子串误派生盒号');
  assert.deepEqual(storeIds('方舟子'), [], '方舟子不按方舟子串命中门店');
  assert.deepEqual(boxIds('方舟子'), [], '方舟子不因方舟子串误派生盒号');
  for (const q of ['干员', '角色']) {
    assert.deepEqual(storeIds(q), [], q + ' 泛词命中全部盒号时不派生门店');
    assert.equal(boxIds(q).length, BOXES.length, q + ' 仍保留盒号目录 8 盒');
  }
  assert.deepEqual(boxIds('方舟').length, BOXES.length, '方舟别名仍命中盒号目录 8 盒');
  assert.equal(storeIds('方舟').length, 22, '方舟别名仍命中 22 家门店');
  assert.deepEqual(storeIds('陈'), [], '陈 门店 0');
  assert.deepEqual(boxIds('陈'), ['box-pass-44'], '陈 仍命中 1 盒');
  assert.deepEqual(storeIds('54.0 怪奇').sort(), ['store-sh-051', 'store-sh-054'], '54.0 怪奇 仍命中 051/054');
  for (const q of ['mark', 'dark', 'spark', 'lark', 'market', 'bark', 'parking', 'arkfan', '方舟乐园', '每日方舟']) {
    assert.deepEqual(storeIds(q), [], q + ' 门店 0');
    assert.deepEqual(boxIds(q), [], q + ' 盒号 0');
  }
});
