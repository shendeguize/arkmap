import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { createWxMock, flush, loadPage } from './helpers/miniprogram-harness.mjs';

const require = createRequire(import.meta.url);
const national = require('../miniprogram/utils/national.js');
const scope = require('../miniprogram/utils/record-scope.js');

const STORES = national.allStores();
const BOXES = national.boxes();

function sortedIds(rows) {
  return rows.map((s) => s.id).sort();
}

function searchIds(query) {
  return sortedIds(scope.searchStores(STORES, BOXES, [], query));
}

function previewMock() {
  const mock = createWxMock({});
  mock.wx.getDeviceInfo = () => ({ platform: 'devtools' });
  return mock;
}

async function loadSearch(city, scopeName, query) {
  const loaded = loadPage('pages/search/search.js', {
    wxMock: previewMock(),
    appData: { city },
    config: { dataBaseUrl: '' },
  });
  loaded.page.onLoad();
  await flush(4);
  loaded.page.setData({ scope: scopeName, query }, () => loaded.page.runSearch());
  return loaded;
}

test('无空格跨字段连写：城市/商场/品牌/店名具体词可任意顺序命中', () => {
  const cases = [
    ['重庆方圆LIVE三月兽', ['store-cq-007']],
    ['方圆LIVE重庆', ['store-cq-006', 'store-cq-007']],
    ['三月兽方圆LIVE', ['store-cq-007']],
    ['广州动漫星城安利美特', ['store-gz-014', 'store-gz-024']],
    ['广州安利美特Gratte', ['store-gz-024']],
    ['广州动漫星城animate', ['store-gz-014', 'store-gz-024']],
    ['广州动漫星城', ['store-gz-014', 'store-gz-015', 'store-gz-016', 'store-gz-024']],
    ['重庆方圆LIVE阅文好物', ['store-cq-006']],
    ['阅文好物重庆方圆LIVE', ['store-cq-006']],
    ['三月兽重庆方圆LIVE', ['store-cq-007']],
    ['广州三月兽', ['store-gz-017']],
    ['三月兽广州', ['store-gz-017']],
    ['上海万象城', ['store-sh-073']],
    ['万象城上海', ['store-sh-073']],
    ['广州GUNDAM BASE', ['store-gz-013']],
    ['上海JUMP SHOP', ['store-sh-043']],
  ];
  for (const [query, expected] of cases) {
    assert.deepEqual(searchIds(query), expected, query);
  }
});

test('全角、大小写与反序输入与半角同集', () => {
  const cases = [
    ['重庆方圆ＬＩＶＥ三月兽', ['store-cq-007']],
    ['广州动漫星城ＡＮＩＭＡＴＥ', ['store-gz-014', 'store-gz-024']],
    ['安利美特广州Gratte', ['store-gz-024']],
    ['Gratte广州安利美特', ['store-gz-024']],
    ['广州Gratte安利美特', ['store-gz-024']],
    ['广州动漫星城gratte', ['store-gz-024']],
    ['广州动漫星城Gratte', ['store-gz-024']],
    ['广州Gratte', ['store-gz-024']],
    ['安利美特Gratte', ['store-gz-024']],
    ['广州动漫星城万代魂', ['store-gz-015']],
    ['广州动漫星城阅文好物', ['store-gz-016']],
  ];
  for (const [query, expected] of cases) {
    assert.deepEqual(searchIds(query), expected, query);
  }
});

test('严格兜底：未知后缀、重复实体、不相关单字与错误城市均不命中', () => {
  for (const query of [
    '广州方圆LIVE三月兽',
    '广州动漫星城动漫星城',
    '广州安利美特广州',
    '三月兽三月兽重庆',
    '上海上海万象城',
    '深圳深圳前海壹方城',
    '上海百联ZX创趣场百联ZX',
    '苏州星悦汇购物中心星悦汇',
    '广州guangzhou',
    '广州base',
    '上海shop',
    '广州安利美特不存在',
    '广州动漫星城不存在',
    '广州动漫星城安利美特不存在',
    '广州动漫星城三月兽',
    '广州三月兽动漫星城',
    '广州动漫星城万代',
    '广州动漫星城阅文',
    '重庆方圆LIVE三月',
    '广州万代',
    '广州不相关',
  ]) {
    assert.deepEqual(searchIds(query), [], query);
  }
});

test('旧通道地址既有命中保留，重复实体兜底不新增误命中', () => {
  assert.deepEqual(searchIds('广州永庆坊永庆坊'), ['store-gz-020']);
  assert.deepEqual(searchIds('永庆坊永庆坊'), ['store-gz-020']);
});

test('原有单词、街道、盒号、小数与带空格查询保持不变', () => {
  const sameSets = [
    ['animate', '安利美特'],
    ['三丽鸥', 'Sanrio'],
    ['广州动漫星城', '广州 动漫星城'],
    ['重庆方圆LIVE三月兽', '重庆 方圆LIVE 三月兽'],
    ['广州动漫星城安利美特', '广州 动漫星城 安利美特'],
    ['方圆LIVE重庆', '方圆 LIVE 重庆'],
    ['广州安利美特Gratte', '安利美特 广州 Gratte'],
    ['54.0 怪奇', '５４．０　怪奇'],
  ];
  for (const [a, b] of sameSets) {
    assert.deepEqual(searchIds(a), searchIds(b), a + ' 与 ' + b + ' 同集');
  }
  assert.deepEqual(searchIds('北京路'), ['store-gz-011']);
  assert.ok(searchIds('南京东路').length > 0);
  assert.deepEqual(searchIds('广州北京路'), []);
  assert.deepEqual(searchIds('540'), []);
  assert.deepEqual(searchIds('54.0 怪奇'), ['store-sh-051', 'store-sh-054']);
  assert.deepEqual(searchIds('广州 三月兽 方圆LIVE'), []);
  assert.deepEqual(searchIds('广州动漫星城'), searchIds('广州 动漫星城'));
});

test('真实搜索页：全国范围无空格跨字段命中且保留原查询', async () => {
  const nationalHit = await loadSearch('shanghai', 'national', '广州动漫星城安利美特');
  assert.equal(nationalHit.page.data.query, '广州动漫星城安利美特');
  assert.deepEqual(sortedIds(nationalHit.page.data.stores), ['store-gz-014', 'store-gz-024']);

  const cityHit = await loadSearch('chongqing', 'city', '重庆方圆LIVE三月兽');
  assert.deepEqual(sortedIds(cityHit.page.data.stores), ['store-cq-007']);

  const wrongCity = await loadSearch('guangzhou', 'city', '重庆方圆LIVE三月兽');
  assert.equal(wrongCity.page.data.stores.length, 0, '本城范围不跨城命中');

  const empty = await loadSearch('shanghai', 'national', '广州方圆LIVE三月兽');
  assert.equal(empty.page.data.stores.length, 0, '错误城市+商场+品牌不伪造命中');
});

test('商场括号别名与原名、含数字商场去“购物中心”后缀可连写命中且不泛化', () => {
  for (const query of [
    '杭州湖滨88阅文好物',
    '杭州湖滨in88',
    '杭州湖滨in88阅文好物',
    '杭州利星名品广场',
    '杭州利星名品广场阅文好物',
    '杭州湖滨88购物中心阅文好物',
    '湖滨88阅文好物',
    '利星名品广场',
  ]) {
    assert.deepEqual(searchIds(query), ['store-hz-017'], query);
  }
  for (const query of [
    '上海利星名品广场',
    '上海湖滨88',
    '杭州湖滨88湖滨88',
    '杭州湖滨88利星名品广场',
    '杭州利星名品广场利星名品广场',
    '杭州湖滨88不存在',
    '杭州3楼',
    '杭州商场',
    '杭州广场',
    '杭州购物中心',
    '杭州杭州湖滨88',
    '杭州阅文好物阅文好物',
  ]) {
    assert.deepEqual(searchIds(query), [], query);
  }
});

test('真实搜索页：杭州本城范围可按商场别名连写命中且不跨城', async () => {
  const hit = await loadSearch('hangzhou', 'city', '杭州湖滨88阅文好物');
  assert.equal(hit.page.data.query, '杭州湖滨88阅文好物');
  assert.deepEqual(sortedIds(hit.page.data.stores), ['store-hz-017']);

  const wrongCity = await loadSearch('shanghai', 'city', '杭州利星名品广场阅文好物');
  assert.equal(wrongCity.page.data.stores.length, 0, '本城范围不跨城命中');
});

test('商场名分段拆分：三组目标连写补齐同商场门店且不误伤邻场、弱词与重复别名', () => {
  const pairs = [
    ['武汉潮流盒子', '武汉 潮流盒子', ['store-wh-005', 'store-wh-006', 'store-wh-007']],
    ['武汉潮流盒子三月兽', '武汉 潮流盒子 三月兽', ['store-wh-007']],
    ['深圳大中华国际交易广场', '深圳 大中华国际交易广场', ['store-sz-002', 'store-sz-007', 'store-sz-012']],
    ['深圳BitCity', '深圳 BitCity', ['store-sz-007', 'store-sz-012']],
    ['深圳次元小镇', '深圳 次元小镇', ['store-sz-007', 'store-sz-012']],
    ['长沙国金中心', '长沙 国金中心', ['store-cs-002', 'store-cs-004']],
    ['长沙国金中心三丽鸥', '长沙 国金中心 三丽鸥', ['store-cs-004']],
    ['三丽鸥长沙国金中心', '三丽鸥 长沙国金中心', ['store-cs-004']],
    ['长沙国金街', '长沙 国金街', ['store-cs-001', 'store-cs-003']],
  ];
  for (const [compact, spaced, expected] of pairs) {
    assert.deepEqual(searchIds(compact), expected, compact);
    assert.deepEqual(searchIds(spaced), expected, spaced);
    assert.deepEqual(searchIds(compact), searchIds(spaced), compact + ' 与 ' + spaced + ' 同集');
  }
  for (const query of [
    '武汉潮流盒子潮流盒子',
    '深圳BitCityBitCity',
    '长沙国金中心国金中心',
    '武汉潮流盒子3楼',
    '深圳大中华国际交易广场B区',
    '长沙国金中心LG1',
    '上海mall',
    '重庆live',
    '深圳凯德',
    '杭州商场',
  ]) {
    assert.deepEqual(searchIds(query), [], query);
  }
});

test('真实搜索页：三组目标城市范围可按商场分段连写命中且不跨城', async () => {
  const wuhan = await loadSearch('wuhan', 'city', '武汉潮流盒子');
  assert.equal(wuhan.page.data.query, '武汉潮流盒子');
  assert.deepEqual(sortedIds(wuhan.page.data.stores), ['store-wh-005', 'store-wh-006', 'store-wh-007']);
  const wuhanWrong = await loadSearch('shanghai', 'city', '武汉潮流盒子三月兽');
  assert.equal(wuhanWrong.page.data.stores.length, 0, '本城范围不跨城命中');

  const shenzhen = await loadSearch('shenzhen', 'city', '深圳大中华国际交易广场');
  assert.deepEqual(sortedIds(shenzhen.page.data.stores), ['store-sz-002', 'store-sz-007', 'store-sz-012']);
  const shenzhenAlias = await loadSearch('shenzhen', 'city', '深圳次元小镇');
  assert.deepEqual(sortedIds(shenzhenAlias.page.data.stores), ['store-sz-007', 'store-sz-012']);

  const changsha = await loadSearch('changsha', 'city', '长沙国金中心三丽鸥');
  assert.deepEqual(sortedIds(changsha.page.data.stores), ['store-cs-004']);
  const changshaStreet = await loadSearch('changsha', 'city', '长沙国金街');
  assert.deepEqual(sortedIds(changshaStreet.page.data.stores), ['store-cs-001', 'store-cs-003']);
});
