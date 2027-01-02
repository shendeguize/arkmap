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
    ['方圆LIVE重庆', ['store-cq-006', 'store-cq-007', 'store-cq-008']],
    ['三月兽方圆LIVE', ['store-cq-007']],
    ['广州动漫星城安利美特', ['store-gz-014', 'store-gz-024']],
    ['广州安利美特Gratte', ['store-gz-024']],
    ['广州动漫星城animate', ['store-gz-014', 'store-gz-024']],
    ['广州动漫星城', ['store-gz-014', 'store-gz-015', 'store-gz-016', 'store-gz-024', 'store-gz-025']],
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

test('全角字母数字与 U+3000 空格等价半角（Ａ-Ｚ、ａ-ｚ、０-９）', () => {
  const sameSets = [
    ['BitCity', 'ＢｉｔＣｉｔｙ'],
    ['in77B区', 'ｉｎ７７Ｂ区'],
    ['X118', 'Ｘ１１８'],
    ['GUNDAM BASE', 'ＧＵＮＤＡＭ　ＢＡＳＥ'],
    ['长沙IFS', '长沙ＩＦＳ'],
    ['in77C1区', 'in７７Ｃ１区'],
    ['壹方天地A', '壹方天地Ａ'],
    ['in77 C1区', 'ｉｎ７７　Ｃ１区'],
  ];
  for (const [half, full] of sameSets) {
    assert.deepEqual(searchIds(full), searchIds(half), full + ' 与 ' + half + ' 同集');
  }
  assert.deepEqual(searchIds('ＢｉｔＣｉｔｙ'), ['store-sz-007', 'store-sz-012']);
  assert.deepEqual(searchIds('ｉｎ７７Ｂ区'), ['store-hz-006']);
  assert.deepEqual(searchIds('Ｘ１１８'), ['store-wh-005', 'store-wh-006', 'store-wh-007']);
  assert.equal(searchIds('ＧＵＮＤＡＭ　ＢＡＳＥ').length, 18);
  assert.deepEqual(searchIds('长沙ＩＦＳ'), ['store-cs-002', 'store-cs-004']);
  assert.deepEqual(searchIds('in７７Ｃ１区'), ['store-hz-008']);
  assert.deepEqual(searchIds('壹方天地Ａ'), ['store-sz-009']);
  for (const query of [
    '上海ＢｉｔＣｉｔｙ',
    '北京ｉｎ７７　Ｂ区',
    '北京ｉｎ７７Ｂ区',
    '长沙ＩＦＳ长沙ＩＦＳ',
    'Ｘ１１８Ｘ１１８',
    'ｉｎ７７ｂｑｕｉｎ７７ｂｑｕ',
  ]) {
    assert.deepEqual(searchIds(query), [], query);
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

const CITY_PACKAGES = new Map();
const ALL_OBSERVATIONS = [];
for (const city of national.listCities()) {
  const pkg = national.city(city.id).cityPkg;
  CITY_PACKAGES.set(city.id, pkg);
  if (Array.isArray(pkg.observations)) ALL_OBSERVATIONS.push(...pkg.observations);
}
function miniCityIds(city, query) {
  const pkg = CITY_PACKAGES.get(city);
  return sortedIds(scope.searchStores(pkg.stores, BOXES, pkg.observations || [], query));
}
function miniNationalIds(query) {
  return sortedIds(scope.searchStores(STORES, BOXES, ALL_OBSERVATIONS, query));
}

const SZ_YFC = ['store-sz-001', 'store-sz-004', 'store-sz-008', 'store-sz-011'];
const SZ_DZH = ['store-sz-002', 'store-sz-007', 'store-sz-012'];
const SZ_BIT = ['store-sz-007', 'store-sz-012'];
const BJ_WFJ = ['store-bj-003', 'store-bj-017'];
const BJ_HJ = ['store-bj-005', 'store-bj-010', 'store-bj-011'];
const SU_XYH = ['store-su-001', 'store-su-002', 'store-su-003'];
const WH_CLHZ = ['store-wh-005', 'store-wh-006', 'store-wh-007'];
const CS_GJZX = ['store-cs-002', 'store-cs-004'];
const CS_GJJ = ['store-cs-001', 'store-cs-003'];
const SH_LZM = ['store-sh-066', 'store-sh-070'];
const SH_JA_N = ['store-sh-021', 'store-sh-022', 'store-sh-023', 'store-sh-024', 'store-sh-030', 'store-sh-058'];
const SH_JA_S = ['store-sh-025', 'store-sh-028', 'store-sh-063', 'store-sh-074'];

const MALL_ALIAS_CASES = [
  ['shenzhen', ['前海壹方城', '深圳壹方城', '深圳前海壹方城', '前海 壹方城', '深圳 前海 壹方城', '深圳 壹方城'], SZ_YFC],
  ['shenzhen', ['深圳大中华国际交易广场', '深圳 大中华国际交易广场', '大中华国际交易广场'], SZ_DZH],
  ['shenzhen', ['BitCity', '深圳BitCity', '深圳 BitCity', 'BitCity次元小镇', '次元小镇', '深圳次元小镇', '深圳 次元小镇'], SZ_BIT],
  ['shenzhen', ['壹方天地A', '壹方天地A区', '深圳壹方天地A区'], ['store-sz-009']],
  ['shenzhen', ['壹方天地C', '壹方天地C区', '深圳壹方天地C区'], ['store-sz-006']],
  ['shenzhen', ['深圳壹方天地'], ['store-sz-006', 'store-sz-009']],
  ['beijing', ['王府井喜悦购物中心', '北京王府井喜悦购物中心', '北京 王府井喜悦购物中心'], BJ_WFJ],
  ['beijing', ['北京荟聚中心', '北京荟聚购物中心', '北京 荟聚中心', '北京 荟聚购物中心'], BJ_HJ],
  ['suzhou', ['苏州中心星悦汇', '星悦汇购物中心', '星悦汇', '苏州 苏州中心星悦汇', '苏州 星悦汇购物中心', '苏州星悦汇购物中心'], SU_XYH],
  ['wuhan', ['武汉潮流盒子', '武汉 潮流盒子'], WH_CLHZ],
  ['changsha', ['长沙国金中心', '长沙 国金中心', '长沙IFS'], CS_GJZX],
  ['changsha', ['长沙国金街', '长沙 国金街'], CS_GJJ],
  ['shanghai', ['上海龙之梦购物中心', '上海 龙之梦购物中心', '龙之梦城市生活中心'], SH_LZM],
  ['shanghai', ['静安大悦城北座', '静安大悦城 北座'], SH_JA_N],
  ['shanghai', ['静安大悦城南座', '静安大悦城 南座'], SH_JA_S],
  ['hangzhou', ['湖滨银泰in77 B区', '杭州 in77 B区', '杭州in77 B区', '杭州in77B区'], ['store-hz-006']],
  ['hangzhou', ['湖滨银泰in77 C1区', '杭州 in77 C1区', '杭州in77 C1区', '杭州in77C1区'], ['store-hz-008']],
];

const BRAND_COMPACT_CASES = [
  ['shenzhen', ['前海壹方城三丽鸥', '前海壹方城 三丽鸥', '深圳前海壹方城三丽鸥', '深圳 壹方城 三丽鸥', '深圳壹方城三丽鸥'], ['store-sz-004']],
  ['shenzhen', ['深圳前海壹方城三月兽', '深圳 壹方城 三月兽', '深圳壹方城三月兽'], ['store-sz-001']],
  ['shenzhen', ['深圳前海壹方城宝可梦', '深圳 壹方城 宝可梦'], ['store-sz-008']],
  ['shenzhen', ['深圳前海壹方城高达', '深圳 壹方城 高达'], ['store-sz-011']],
  ['shenzhen', ['深圳大中华国际交易广场三月兽', '深圳 大中华国际交易广场 三月兽'], ['store-sz-002']],
  ['shenzhen', ['深圳大中华国际交易广场BitCity', '大中华国际交易广场BitCity', '深圳 大中华国际交易广场 BitCity', '深圳BitCity次元小镇'], SZ_BIT],
  ['shenzhen', ['深圳壹方天地C区三丽鸥', '深圳 壹方天地 C区 三丽鸥', '壹方天地C区三丽鸥', '深圳壹方天地三丽鸥'], ['store-sz-006']],
  ['shenzhen', ['深圳壹方天地宝可梦', '深圳壹方天地A区宝可梦'], ['store-sz-009']],
  ['beijing', ['王府井喜悦购物中心animate', '王府井喜悦购物中心 animate', '北京王府井喜悦购物中心animate', '王府井喜悦购物中心安利美特', '王府井喜悦购物中心 安利美特'], ['store-bj-003']],
  ['beijing', ['北京荟聚中心三丽鸥', '北京荟聚中心 三丽鸥', '北京荟聚购物中心三丽鸥'], ['store-bj-005']],
  ['beijing', ['北京荟聚中心阅文好物', '北京荟聚购物中心阅文好物', '北京荟聚购物中心 阅文好物'], ['store-bj-010']],
  ['beijing', ['北京荟聚中心宝可梦', '北京荟聚中心 宝可梦'], ['store-bj-011']],
  ['suzhou', ['苏州中心星悦汇阅文好物', '苏州中心星悦汇 阅文好物', '星悦汇购物中心阅文好物'], ['store-su-003']],
  ['suzhou', ['苏州中心星悦汇三月兽', '苏州中心星悦汇 三月兽', '星悦汇购物中心三月兽'], ['store-su-002']],
  ['suzhou', ['苏州中心星悦汇高达', '苏州中心星悦汇 高达'], ['store-su-001']],
  ['wuhan', ['武汉潮流盒子三月兽', '武汉 潮流盒子 三月兽', '武汉潮流盒子 三月兽'], ['store-wh-007']],
  ['wuhan', ['武汉潮流盒子三丽鸥', '武汉 潮流盒子 三丽鸥'], ['store-wh-005']],
  ['changsha', ['长沙国金中心三丽鸥', '长沙 国金中心 三丽鸥', '三丽鸥长沙国金中心', '长沙IFS三丽鸥'], ['store-cs-004']],
  ['changsha', ['长沙国金街三月兽', '长沙 国金街 三月兽'], ['store-cs-003']],
  ['shanghai', ['上海龙之梦购物中心宝可梦', '上海龙之梦购物中心 宝可梦', '龙之梦城市生活中心宝可梦', '龙之梦城市生活中心 宝可梦'], ['store-sh-066']],
  ['shanghai', ['静安大悦城北座 三丽鸥', '静安大悦城北座三丽鸥', '静安大悦城 北座 三丽鸥'], ['store-sh-058']],
  ['shanghai', ['静安大悦城南座 三月兽', '静安大悦城南座三月兽', '静安大悦城 南座 三月兽'], ['store-sh-028']],
  ['hangzhou', ['湖滨银泰in77 B区 高达', '杭州 in77 B区 高达'], ['store-hz-006']],
  ['hangzhou', ['湖滨银泰in77 C1区 三丽鸥', '杭州 in77 C1区 三丽鸥'], ['store-hz-008']],
];

const NEGATIVE_CASES = [
  ['changsha', ['长沙国金街IFS', '长沙 国金街 IFS', '长沙IFS国金街', '长沙国金街三丽鸥', '长沙IFS三月兽']],
  ['shenzhen', ['深圳壹方天地A区三丽鸥', '壹方天地A区三丽鸥', '深圳壹方天地C区宝可梦']],
  ['shanghai', ['静安大悦城南座 三丽鸥', '静安大悦城北座 三月兽', '静安大悦城南座三丽鸥', '静安大悦城北座三月兽']],
  ['hangzhou', ['湖滨银泰in77 C1区 高达', '湖滨银泰in77 B区 三丽鸥', '杭州in77B区三丽鸥', '杭州in77C1区高达', '湖滨银泰in77 D区', '杭州in77 B区 B区']],
  ['shenzhen', ['上海前海壹方城', '上海 前海壹方城', '上海前海壹方城三丽鸥', '上海大中华国际交易广场', '上海BitCity', '北京次元小镇']],
  ['beijing', ['广州北京荟聚中心', '深圳王府井喜悦购物中心', '上海北京荟聚中心', '广州荟聚中心', '北京王府井喜悦购物中心宝可梦']],
  ['suzhou', ['北京苏州中心星悦汇', '杭州星悦汇购物中心', '上海苏州中心星悦汇', '苏州北京荟聚购物中心']],
  ['changsha', ['武汉长沙国金中心', '上海国金街', '上海国金街宝可梦', '武汉IFS', '北京国金中心']],
  ['shanghai', ['北京上海龙之梦购物中心', '长沙龙之梦购物中心', '上海潮流盒子', '北京潮流盒子', '广州静安大悦城北座三丽鸥']],
  ['hangzhou', ['北京in77 B区', '杭州王府井喜悦购物中心', '杭州星悦汇']],
  ['shenzhen', ['深圳深圳前海壹方城', '前海壹方城前海壹方城', '深圳大中华国际交易广场大中华', '深圳BitCityBitCity', '前海壹方城三丽鸥三丽鸥']],
  ['beijing', ['北京北京荟聚中心', '北京荟聚中心荟聚中心', '王府井喜悦购物中心王府井喜悦', '北京荟聚中心荟聚']],
  ['suzhou', ['苏州中心星悦汇苏州中心星悦汇', '星悦汇购物中心星悦汇']],
  ['shanghai', ['上海龙之梦购物中心上海龙之梦购物中心', '静安大悦城北座三丽鸥三丽鸥']],
  ['changsha', ['长沙国金中心国金中心', '长沙国金中心三丽鸥三丽鸥']],
  ['wuhan', ['武汉潮流盒子潮流盒子']],
  ['shenzhen', ['前海壹方城3楼', '深圳前海壹方城不存在', '深圳大中华国际交易广场B区', '壹方天地C区3楼']],
  ['beijing', ['北京荟聚中心3楼', '北京荟聚中心三月兽', '王府井喜悦购物中心LG1']],
  ['suzhou', ['苏州中心星悦汇不存在', '星悦汇购物中心3楼']],
  ['wuhan', ['武汉潮流盒子3楼']],
  ['changsha', ['长沙国金中心LG1', '长沙国金街3楼']],
  ['shanghai', ['上海龙之梦购物中心3楼']],
];

test('本城与全国：商场别名连写补齐同商场门店且不误伤邻场', () => {
  for (const [city, queries, expected] of MALL_ALIAS_CASES) {
    for (const query of queries) {
      const exp = expected.slice().sort();
      assert.deepEqual(miniCityIds(city, query), exp, '本城 ' + city + ' ' + query);
      assert.deepEqual(miniNationalIds(query), exp, '全国 ' + query);
    }
  }
});

test('本城与全国：空格与连写城市+商场+品牌命中对应门店', () => {
  for (const [city, queries, expected] of BRAND_COMPACT_CASES) {
    for (const query of queries) {
      const exp = expected.slice().sort();
      assert.deepEqual(miniCityIds(city, query), exp, '本城 ' + city + ' ' + query);
      assert.deepEqual(miniNationalIds(query), exp, '全国 ' + query);
    }
  }
});

test('本城与全国：错误城市、重复实体、无关尾词与分区隔离不新增命中', () => {
  for (const [city, queries] of NEGATIVE_CASES) {
    for (const query of queries) {
      assert.deepEqual(miniCityIds(city, query), [], '本城 ' + city + ' ' + query);
      assert.deepEqual(miniNationalIds(query), [], '全国 ' + query);
    }
  }
});

test('真实搜索页：本城与全国范围对验收商场别名与品牌组合同集', async () => {
  const pageCases = [
    ['shenzhen', 'city', '前海壹方城', SZ_YFC],
    ['shenzhen', 'city', '深圳前海壹方城', SZ_YFC],
    ['shenzhen', 'national', '前海壹方城三丽鸥', ['store-sz-004']],
    ['beijing', 'city', '王府井喜悦购物中心', BJ_WFJ],
    ['beijing', 'city', '北京荟聚中心', BJ_HJ],
    ['beijing', 'national', '北京荟聚购物中心', BJ_HJ],
    ['suzhou', 'city', '苏州中心星悦汇', SU_XYH],
    ['suzhou', 'national', '星悦汇购物中心', SU_XYH],
    ['wuhan', 'city', '武汉潮流盒子', WH_CLHZ],
    ['changsha', 'national', '长沙国金中心', CS_GJZX],
    ['shanghai', 'city', '上海龙之梦购物中心', SH_LZM],
    ['shenzhen', 'national', '深圳大中华国际交易广场', SZ_DZH],
    ['shenzhen', 'city', 'BitCity', SZ_BIT],
    ['shenzhen', 'city', '次元小镇', SZ_BIT],
    ['hangzhou', 'city', '杭州in77 B区', ['store-hz-006']],
    ['hangzhou', 'national', '杭州in77C1区', ['store-hz-008']],
    ['shanghai', 'city', '静安大悦城北座三丽鸥', ['store-sh-058']],
    ['shanghai', 'national', '静安大悦城南座三月兽', ['store-sh-028']],
  ];
  for (const [city, scopeName, query, expected] of pageCases) {
    const loaded = await loadSearch(city, scopeName, query);
    assert.equal(loaded.page.data.query, query);
    assert.deepEqual(sortedIds(loaded.page.data.stores), expected.slice().sort(), scopeName + ' ' + city + ' ' + query);
  }
  const wrongCity = await loadSearch('shanghai', 'city', '前海壹方城');
  assert.equal(wrongCity.page.data.stores.length, 0, '本城范围不跨城命中');
  const isolated = await loadSearch('changsha', 'national', '长沙国金街IFS');
  assert.equal(isolated.page.data.stores.length, 0, '国金街与 IFS 分区隔离');
});

test('跨别名重复组合：双端本城与全国均无命中', () => {
  const negativeQueries = [
    ['beijing', '北京荟聚中心荟聚购物中心'],
    ['shenzhen', '前海壹方城深圳壹方城'],
    ['suzhou', '苏州中心星悦汇星悦汇购物中心'],
    ['changsha', '国金中心长沙IFS'],
    ['wuhan', 'X118X118'],
    ['hangzhou', 'in77bquin77bqu'],
  ];
  const failures = [];
  for (const [city, query] of negativeQueries) {
    const cityIds = miniCityIds(city, query);
    if (cityIds.length) failures.push(`本城 ${city} ${query} -> ${cityIds.join(',')}`);
    const nationalIds = miniNationalIds(query);
    if (nationalIds.length) failures.push(`全国 ${query} -> ${nationalIds.join(',')}`);
  }
  assert.deepEqual(failures, [], '跨别名重复组合不应命中：' + failures.join(' | '));
});

test('控制字符查询：双端本城与全国均无命中', () => {
  const failures = [];
  for (const query of ['\u0001']) {
    for (const city of ['shanghai', 'wuhan', 'hangzhou', 'beijing']) {
      const cityIds = miniCityIds(city, query);
      if (cityIds.length) failures.push(`本城 ${city} ${JSON.stringify(query)} -> ${cityIds.join(',')}`);
    }
    const nationalIds = miniNationalIds(query);
    if (nationalIds.length) failures.push(`全国 ${JSON.stringify(query)} -> ${nationalIds.join(',')}`);
  }
  assert.deepEqual(failures, [], '控制字符不应命中任何门店：' + failures.join(' | '));
});

test('品牌重复查询：gundam base 高达与 gundam base gundam base 双端全国均 18 家', () => {
  const nationalAll = STORES.map((s) => s.id).sort();
  const gundamExpected = nationalAll.filter((id) => {
    const store = STORES.find((s) => s.id === id);
    return /gundam|高达/i.test(String(store && store.name));
  });
  assert.equal(gundamExpected.length, 18, '全国店名含 gundam/高达 的门店应为 18 家');
  const failures = [];
  for (const query of ['gundam base 高达', 'gundam base gundam base']) {
    const nationalIds = miniNationalIds(query);
    if (JSON.stringify(nationalIds) !== JSON.stringify(gundamExpected)) {
      failures.push(`全国 ${query} -> ${nationalIds.join(',')} (期望 ${gundamExpected.join(',')})`);
    }
    const cityIds = miniCityIds('shanghai', query);
    const cityExpected = gundamExpected.filter((id) => id.startsWith('store-sh-'));
    if (JSON.stringify(cityIds) !== JSON.stringify(cityExpected)) {
      failures.push(`本城 shanghai ${query} -> ${cityIds.join(',')} (期望 ${cityExpected.join(',')})`);
    }
  }
  assert.deepEqual(failures, [], '品牌重复查询应覆盖全部 18 家高达门店：' + failures.join(' | '));
});
