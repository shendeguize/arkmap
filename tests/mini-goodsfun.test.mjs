import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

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

function miniCityIds(city, query) {
  const pkg = national.city(city).cityPkg;
  return sortedIds(scope.searchStores(pkg.stores, BOXES, pkg.observations || [], query));
}

test('重复商场名误中：名称尾与 mall 拼接不再命中新增门店', () => {
  for (const query of [
    '广州动漫星城动漫星城',
    '动漫星城动漫星城',
    '方圆LIVE方圆LIVE',
    '静安大悦城静安大悦城',
  ]) {
    assert.deepEqual(searchIds(query), [], query);
  }
  assert.deepEqual(miniCityIds('guangzhou', '动漫星城动漫星城'), []);
  assert.deepEqual(miniCityIds('chongqing', '方圆LIVE方圆LIVE'), []);
  assert.deepEqual(miniCityIds('shanghai', '静安大悦城静安大悦城'), []);
});

test('真实全名与独立商场词保留', () => {
  const fullNames = [
    ['GOODSFUN森罗万象品牌旗舰店（成都天府红购物中心）', 'store-cd-016'],
    ['GOODSFUN森罗万象品牌旗舰店（广州动漫星城）', 'store-gz-025'],
    ['GOODSFUN森罗万象品牌旗舰店（上海静安大悦城）', 'store-sh-074'],
    ['GOODSFUN森罗万象品牌旗舰店（重庆方圆LIVE）', 'store-cq-008'],
    ['GOODSFUN森罗万象（杭州工联CC次元站店）', 'store-hz-018'],
    ['GOODSFUN森罗万象（天津南开大悦城店）', 'store-tj-003'],
    ['GOODSFUN森罗万象（郑州大上海城店）', 'store-zz-003'],
  ];
  for (const [query, id] of fullNames) {
    assert.deepEqual(searchIds(query), [id], query);
  }
  assert.deepEqual(searchIds('广州动漫星城'), [
    'store-gz-014', 'store-gz-015', 'store-gz-016', 'store-gz-024', 'store-gz-025',
  ]);
  assert.deepEqual(searchIds('方圆LIVE'), ['store-cq-006', 'store-cq-007', 'store-cq-008']);
  assert.deepEqual(searchIds('天府红'), ['store-cd-014', 'store-cd-015', 'store-cd-016']);
  assert.deepEqual(searchIds('静安大悦城'), [
    'store-sh-021', 'store-sh-022', 'store-sh-023', 'store-sh-024', 'store-sh-025',
    'store-sh-028', 'store-sh-030', 'store-sh-058', 'store-sh-063', 'store-sh-074',
  ]);
  assert.deepEqual(searchIds('广州动漫星城安利美特'), ['store-gz-014', 'store-gz-024']);
  assert.deepEqual(searchIds('重庆方圆LIVE三月兽'), ['store-cq-007']);
});

test('GOODSFUN 森罗万象全国七店', () => {
  const expected = [
    'store-cd-016', 'store-cq-008', 'store-gz-025', 'store-hz-018',
    'store-sh-074', 'store-tj-003', 'store-zz-003',
  ];
  assert.deepEqual(searchIds('森罗万象'), expected);
  assert.deepEqual(searchIds('GOODSFUN'), expected);
  assert.deepEqual(searchIds('GOODSFUN森罗万象'), expected);
});

test('明确商场楼层等价与简写：天府红 4楼/成都天府红4F/天府红4F', () => {
  for (const query of ['天府红 4楼', '天府红4楼', '天府红 4F', '天府红4F', '成都天府红4F', '成都天府红 4楼']) {
    assert.deepEqual(searchIds(query), ['store-cd-016'], query);
    assert.deepEqual(miniCityIds('chengdu', query), ['store-cd-016'], '本城 ' + query);
  }
  assert.deepEqual(searchIds('天府红 5楼'), ['store-cd-015']);
  assert.deepEqual(searchIds('天府红 B1'), ['store-cd-014']);
  assert.deepEqual(searchIds('天府红 4F店'), []);
});

test('静安大悦城 4F 与南/北座简写等价且不混淆', () => {
  const south4f = ['store-sh-063', 'store-sh-074'];
  assert.deepEqual(searchIds('静安大悦城 4F'), south4f);
  assert.deepEqual(searchIds('静安大悦城 4楼'), south4f);
  assert.deepEqual(miniCityIds('shanghai', '静安大悦城 4F'), south4f);

  const south = ['store-sh-025', 'store-sh-028', 'store-sh-063', 'store-sh-074'];
  const north = ['store-sh-021', 'store-sh-022', 'store-sh-023', 'store-sh-024', 'store-sh-030', 'store-sh-058'];
  for (const query of ['上海静安南座', '静安南座', '静安大悦城南座', '静安大悦城南座 4楼']) {
    const expected = query.indexOf('4楼') !== -1 ? south4f : south;
    assert.deepEqual(searchIds(query), expected, query);
    assert.deepEqual(miniCityIds('shanghai', query), expected, '本城 ' + query);
  }
  for (const query of ['上海静安北座', '静安北座', '静安大悦城北座']) {
    assert.deepEqual(searchIds(query), north, query);
    assert.deepEqual(miniCityIds('shanghai', query), north, '本城 ' + query);
  }
  assert.deepEqual(searchIds('静安大悦城南座 3F'), ['store-sh-025']);
  assert.deepEqual(searchIds('静安大悦城北座 3F'), ['store-sh-021']);
  assert.deepEqual(searchIds('静安大悦城南座 3F'), searchIds('上海静安南座 3F'));
  assert.deepEqual(searchIds('静安大悦城北座 3F'), searchIds('上海静安北座 3F'));
  assert.deepEqual(searchIds('静安南座 三丽鸥'), []);
  assert.deepEqual(searchIds('静安北座 三月兽'), []);
  assert.deepEqual(searchIds('上海静安北座 4楼'), []);
});

test('静安大悦城无空格连写楼层：真实楼层精确匹配且普通搜索仍含两座10店', () => {
  const south4f = ['store-sh-063', 'store-sh-074'];
  for (const query of [
    '上海静安南座4F',
    '上海静安南座4楼',
    '上海静安南座 4F',
    '上海静安南座 4楼',
    '静安南座4F',
    '静安大悦城南座4F',
    '静安大悦城4F',
  ]) {
    assert.deepEqual(searchIds(query), south4f, query);
    assert.deepEqual(miniCityIds('shanghai', query), south4f, '本城 ' + query);
  }
  const floorCases = [
    ['上海静安南座3F', ['store-sh-025']],
    ['上海静安南座B1', ['store-sh-028']],
    ['上海静安北座3F', ['store-sh-021']],
    ['上海静安北座8F', ['store-sh-024', 'store-sh-030']],
  ];
  for (const [query, expected] of floorCases) {
    assert.deepEqual(searchIds(query), expected, query);
    assert.deepEqual(miniCityIds('shanghai', query), expected, '本城 ' + query);
  }
  for (const query of ['上海静安北座4F', '静安北座4F', '静安大悦城北座4F']) {
    assert.deepEqual(searchIds(query), [], query);
    assert.deepEqual(miniCityIds('shanghai', query), [], '本城 ' + query);
  }
  const allTen = [
    'store-sh-021', 'store-sh-022', 'store-sh-023', 'store-sh-024', 'store-sh-025',
    'store-sh-028', 'store-sh-030', 'store-sh-058', 'store-sh-063', 'store-sh-074',
  ];
  assert.deepEqual(searchIds('静安大悦城'), allTen);
  assert.deepEqual(miniCityIds('shanghai', '静安大悦城'), allTen);
});

test('方圆LIVELGGOODSFUN 命中 cq-008，animate 广州2店与旧负例保留', () => {
  for (const query of [
    '方圆LIVELGGOODSFUN',
    '重庆方圆LIVELGGOODSFUN',
    '方圆LIVE LG GOODSFUN',
    '方圆LIVELG层GOODSFUN',
  ]) {
    assert.deepEqual(searchIds(query), ['store-cq-008'], query);
    assert.deepEqual(miniCityIds('chongqing', query), ['store-cq-008'], '本城 ' + query);
  }
  assert.deepEqual(searchIds('方圆LIVELG'), ['store-cq-006', 'store-cq-007', 'store-cq-008']);
  for (const query of ['animate广州', 'animate 广州', '广州动漫星城animate']) {
    assert.deepEqual(searchIds(query), ['store-gz-014', 'store-gz-024'], query);
    assert.deepEqual(miniCityIds('guangzhou', query), ['store-gz-014', 'store-gz-024'], '本城 ' + query);
  }
  assert.deepEqual(searchIds('广州动漫星城安利美特'), ['store-gz-014', 'store-gz-024']);
  assert.deepEqual(searchIds('广州动漫星城'), [
    'store-gz-014', 'store-gz-015', 'store-gz-016', 'store-gz-024', 'store-gz-025',
  ]);
  for (const query of [
    '广州方圆LIVE三月兽',
    '长沙国金中心LG1',
    '王府井喜悦购物中心LG1',
    '武汉潮流盒子3楼',
    '深圳大中华国际交易广场B区',
    '北京荟聚中心3楼',
    '苏州中心星悦汇3楼',
    '长沙国金街3楼',
    'shanghai 广州动漫星城animate',
  ]) {
    assert.deepEqual(searchIds(query), [], query);
  }
});
