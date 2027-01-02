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

const GZ_DMX_B1 = ['store-gz-015', 'store-gz-024'];
const GZ_DMX_B2 = ['store-gz-014', 'store-gz-015', 'store-gz-016', 'store-gz-025'];
const GZ_DMX_ANIMATE = ['store-gz-014', 'store-gz-024'];
const SH_XSJC_4F = [
  'store-sh-010', 'store-sh-012', 'store-sh-013', 'store-sh-014', 'store-sh-015',
  'store-sh-016', 'store-sh-017', 'store-sh-018', 'store-sh-019', 'store-sh-020', 'store-sh-057',
];

test('B1：标准写法与连写均只命中对应楼层', () => {
  assert.deepEqual(miniCityIds('shanghai', '美罗城 B1'), ['store-sh-042']);
  assert.deepEqual(miniCityIds('shanghai', '美罗城B1'), ['store-sh-042']);
  assert.deepEqual(miniNationalIds('美罗城 B1'), ['store-sh-042']);
});

test('负一层：负一层/负一楼与连写同集', () => {
  assert.deepEqual(miniCityIds('guangzhou', '动漫星城 负一层'), GZ_DMX_B1);
  assert.deepEqual(miniCityIds('guangzhou', '动漫星城负一层'), GZ_DMX_B1);
  assert.deepEqual(miniCityIds('guangzhou', '动漫星城负一楼'), GZ_DMX_B1);
  assert.deepEqual(miniNationalIds('动漫星城负一层'), GZ_DMX_B1);
});

test('连写：城市+商场+楼层连写命中同商场楼层', () => {
  assert.deepEqual(miniCityIds('shanghai', '上海新世界城4F'), SH_XSJC_4F);
  assert.deepEqual(miniCityIds('shanghai', '上海新世界城 4F'), SH_XSJC_4F);
  assert.deepEqual(miniNationalIds('上海新世界城4F'), SH_XSJC_4F);
});

test('连写：动漫星城B1 与空格写法结果一致', () => {
  assert.deepEqual(miniCityIds('guangzhou', '动漫星城B1'), GZ_DMX_B1);
  assert.deepEqual(miniCityIds('guangzhou', '动漫星城 B1'), GZ_DMX_B1);
});

test('保留 animate 广州两店语义', () => {
  assert.deepEqual(miniCityIds('guangzhou', '广州动漫星城animate'), GZ_DMX_ANIMATE);
  assert.deepEqual(miniNationalIds('广州动漫星城animate'), GZ_DMX_ANIMATE);
  assert.deepEqual(miniCityIds('shanghai', '广州动漫星城animate'), []);
});

test('多层：同一门店多楼层分别可检索', () => {
  assert.deepEqual(miniCityIds('guangzhou', '动漫星城 B2'), GZ_DMX_B2);
  assert.deepEqual(miniCityIds('guangzhou', '动漫星城 负二层'), GZ_DMX_B2);
  assert.deepEqual(miniNationalIds('动漫星城 B2'), GZ_DMX_B2);
  assert.deepEqual(miniCityIds('hangzhou', '湖滨银泰in77 B区 2F'), ['store-hz-006']);
  assert.deepEqual(miniCityIds('hangzhou', '湖滨银泰in77 B区 1F'), ['store-hz-006']);
  assert.deepEqual(miniNationalIds('湖滨银泰in77 B区 2F'), ['store-hz-006']);
});

test('错城：错误城市前缀与本城范围均不跨城命中', () => {
  assert.deepEqual(miniCityIds('shanghai', '上海动漫星城B1'), []);
  assert.deepEqual(miniNationalIds('上海动漫星城B1'), []);
  assert.deepEqual(miniCityIds('shanghai', '北京美罗城 B1'), []);
  assert.deepEqual(miniNationalIds('北京美罗城 B1'), []);
  assert.deepEqual(miniCityIds('shanghai', '广州动漫星城B1'), []);
});

test('铺位：待确认楼层与地址铺位号不当作 B1/B2', () => {
  assert.deepEqual(miniCityIds('nanjing', '景枫中心 B1'), ['store-nj-003']);
  assert.deepEqual(miniNationalIds('景枫中心 B1'), ['store-nj-003']);
  assert.deepEqual(miniCityIds('qingdao', '青岛万象城 B2'), []);
  assert.deepEqual(miniNationalIds('青岛万象城 B2'), []);
  assert.deepEqual(miniCityIds('shanghai', '世博天地 B1'), []);
});

test('全名：含上标与括号的门店全名精确命中', () => {
  assert.deepEqual(miniCityIds('shanghai', '漫魂（迪美M³店）'), ['store-sh-050']);
  assert.deepEqual(miniCityIds('shanghai', '漫魂(迪美M3店)'), ['store-sh-050']);
  assert.deepEqual(miniNationalIds('漫魂（迪美M³店）'), ['store-sh-050']);
  assert.deepEqual(miniCityIds('shanghai', '三月兽（美罗城店）'), ['store-sh-042']);
});

test('全名：泛词别名不扩散到全城门店', () => {
  assert.deepEqual(miniCityIds('shanghai', '潮玩星球（新世界城周边店）'), ['store-sh-010']);
  assert.deepEqual(miniCityIds('shanghai', '魔伊岛潮玩'), ['store-sh-018']);
});

test('楼层与品牌组合：楼层限定不丢失同层品牌门店', () => {
  assert.deepEqual(miniCityIds('shanghai', '美罗城 B1 三月兽'), ['store-sh-042']);
  assert.deepEqual(miniCityIds('guangzhou', '动漫星城 东区负一层'), GZ_DMX_B1);
});

test('既有别名连写楼层负例不泛化', () => {
  const negatives = [
    ['changsha', '长沙国金中心LG1'],
    ['beijing', '王府井喜悦购物中心LG1'],
    ['wuhan', '武汉潮流盒子3楼'],
    ['shenzhen', '深圳大中华国际交易广场B区'],
    ['beijing', '北京荟聚中心3楼'],
    ['suzhou', '苏州中心星悦汇3楼'],
    ['changsha', '长沙国金街3楼'],
  ];
  for (const [city, query] of negatives) {
    assert.deepEqual(miniCityIds(city, query), [], '本城 ' + city + ' ' + query);
    assert.deepEqual(miniNationalIds(query), [], '全国 ' + query);
  }
});

const GZ_ANIMATE_BOTH = ['store-gz-014', 'store-gz-024'];
const XA_XZYT_BOTH = ['store-xa-006', 'store-xa-007'];
const XA_ALIASES = ['IDS创世岛', '创世岛', '小寨银泰', '小寨银泰城', '小寨银泰百货'];

test('animate 广州：空格与连写均命中 gz014/gz024', () => {
  const failures = [];
  for (const query of ['animate 广州', 'animate广州']) {
    const cityIds = miniCityIds('guangzhou', query);
    if (JSON.stringify(cityIds) !== JSON.stringify(GZ_ANIMATE_BOTH)) failures.push(`本城 ${query} -> ${cityIds.join(',') || '[]'}`);
    const nationalIds = miniNationalIds(query);
    if (JSON.stringify(nationalIds) !== JSON.stringify(GZ_ANIMATE_BOTH)) failures.push(`全国 ${query} -> ${nationalIds.join(',') || '[]'}`);
  }
  assert.deepEqual(failures, [], 'animate 广州两店应同集：' + failures.join(' | '));
  assert.deepEqual(miniCityIds('shanghai', 'animate 广州'), []);
  assert.deepEqual(miniCityIds('shanghai', 'animate广州'), []);
});

test('括号附注：原始商场+楼层精确命中对应门店', () => {
  const exact = [
    ['beijing', '王府井喜悦购物中心 B2（P50/51）', ['store-bj-017']],
    ['beijing', '王府井喜悦购物中心B2（P50/51）', ['store-bj-017']],
    ['beijing', '王府井喜悦购物中心 B2(P50/51)', ['store-bj-017']],
    ['shanghai', '上海龙之梦购物中心（龙之梦城市生活中心）3F（三楼红中庭）', ['store-sh-066']],
    ['shanghai', '上海龙之梦购物中心（龙之梦城市生活中心） 3F（三楼红中庭）', ['store-sh-066']],
    ['shanghai', '上海龙之梦购物中心（龙之梦城市生活中心）3F(三楼红中庭)', ['store-sh-066']],
  ];
  const failures = [];
  for (const [city, query, expected] of exact) {
    const cityIds = miniCityIds(city, query);
    if (JSON.stringify(cityIds) !== JSON.stringify(expected)) failures.push(`本城 ${query} -> ${cityIds.join(',') || '[]'}`);
    const nationalIds = miniNationalIds(query);
    if (JSON.stringify(nationalIds) !== JSON.stringify(expected)) failures.push(`全国 ${query} -> ${nationalIds.join(',') || '[]'}`);
  }
  assert.deepEqual(failures, [], '括号附注精确命中失败：' + failures.join(' | '));
});

test('括号附注：错误附注不误命中', () => {
  const negatives = [
    ['beijing', '王府井喜悦购物中心 B2（P50/52）'],
    ['beijing', '王府井喜悦购物中心 B2（错）'],
    ['shanghai', '上海龙之梦购物中心（龙之梦城市生活中心）3F（四楼红中庭）'],
    ['shanghai', '上海龙之梦购物中心（龙之梦城市生活中心）3F（二楼红中庭）'],
  ];
  for (const [city, query] of negatives) {
    assert.deepEqual(miniCityIds(city, query), [], '本城 ' + query);
    assert.deepEqual(miniNationalIds(query), [], '全国 ' + query);
  }
});

test('括号附注：单字“店”“万”不误命中', () => {
  const failures = [];
  const negatives = [
    ['beijing', '王府井喜悦购物中心 B2店'],
    ['beijing', '王府井喜悦购物中心 B2万'],
    ['beijing', '王府井喜悦购物中心 B2（P50/51）店'],
    ['beijing', '王府井喜悦购物中心 B2（P50/51）万'],
    ['shanghai', '上海龙之梦购物中心（龙之梦城市生活中心）3F店'],
    ['shanghai', '上海龙之梦购物中心（龙之梦城市生活中心）3F万'],
    ['shanghai', '上海龙之梦购物中心（龙之梦城市生活中心）3F（三楼红中庭）店'],
    ['shanghai', '上海龙之梦购物中心（龙之梦城市生活中心）3F（三楼红中庭）万'],
  ];
  for (const [city, query] of negatives) {
    const cityIds = miniCityIds(city, query);
    if (cityIds.length) failures.push(`本城 ${query} -> ${cityIds.join(',')}`);
    const nationalIds = miniNationalIds(query);
    if (nationalIds.length) failures.push(`全国 ${query} -> ${nationalIds.join(',')}`);
  }
  assert.deepEqual(failures, [], '单字不应造成误命中：' + failures.join(' | '));
});

test('地址号：括号附注与楼层搜索不误中待确认楼层门店', () => {
  const negatives = [
    ['nanjing', '景枫中心 B1（B104）'],
    ['shanghai', '世博天地 B1（B134）'],
    ['shanghai', '美罗城 B1（B-15）'],
    ['qingdao', '青岛万象城 B2（B-243/245）'],
  ];
  for (const [city, query] of negatives) {
    assert.deepEqual(miniCityIds(city, query), [], '本城 ' + query);
    assert.deepEqual(miniNationalIds(query), [], '全国 ' + query);
  }
  assert.deepEqual(miniCityIds('nanjing', '景枫中心 B1'), ['store-nj-003']);
  assert.deepEqual(miniCityIds('shanghai', '美罗城 B1'), ['store-sh-042']);
});

test('西安小寨银泰：同组商场别名命中两店，阅文好物仅007', () => {
  const failures = [];
  for (const query of XA_ALIASES) {
    const cityIds = miniCityIds('xian', query);
    if (JSON.stringify(cityIds) !== JSON.stringify(XA_XZYT_BOTH)) failures.push(`本城 ${query} -> ${cityIds.join(',') || '[]'}`);
    const nationalIds = miniNationalIds(query);
    if (JSON.stringify(nationalIds) !== JSON.stringify(XA_XZYT_BOTH)) failures.push(`全国 ${query} -> ${nationalIds.join(',') || '[]'}`);
  }
  assert.deepEqual(failures, [], '同组别名应命中两店：' + failures.join(' | '));
  for (const query of ['IDS创世岛阅文好物', '西安IDS创世岛阅文好物']) {
    assert.deepEqual(miniCityIds('xian', query), ['store-xa-007'], '本城 ' + query);
    assert.deepEqual(miniNationalIds(query), ['store-xa-007'], '全国 ' + query);
  }
});

test('西安小寨银泰：西安前缀与商场楼层写法命中两店', () => {
  const combos = [
    '西安IDS创世岛',
    'IDS创世岛1楼',
    'IDS创世岛 1F',
    '创世岛1楼',
    '创世岛 1F',
    '小寨银泰1楼',
    '小寨银泰 1F',
    '小寨银泰城1楼',
    '小寨银泰城 1F',
    '小寨银泰百货1楼',
    '小寨银泰百货 1F',
    '小寨银泰百货（银泰城）1楼',
    '小寨银泰百货（银泰城） 1F',
  ];
  const failures = [];
  for (const query of combos) {
    const cityIds = miniCityIds('xian', query);
    if (JSON.stringify(cityIds) !== JSON.stringify(XA_XZYT_BOTH)) failures.push(`本城 ${query} -> ${cityIds.join(',') || '[]'}`);
    const nationalIds = miniNationalIds(query);
    if (JSON.stringify(nationalIds) !== JSON.stringify(XA_XZYT_BOTH)) failures.push(`全国 ${query} -> ${nationalIds.join(',') || '[]'}`);
  }
  assert.deepEqual(failures, [], '商场别名+1楼/1F 应命中两店：' + failures.join(' | '));
});

test('西安小寨银泰：曲江银泰与跨城别名不扩散', () => {
  const negatives = [
    ['xian', '曲江银泰'],
    ['xian', '西安曲江银泰'],
    ['xian', '曲江银泰 1楼'],
    ['shanghai', 'IDS创世岛'],
    ['shanghai', '创世岛'],
    ['hangzhou', '小寨银泰'],
    ['hangzhou', '小寨银泰城'],
    ['beijing', '小寨银泰百货'],
    ['beijing', '创世岛'],
  ];
  for (const [city, query] of negatives) {
    assert.deepEqual(miniCityIds(city, query), [], '本城 ' + city + ' ' + query);
  }
  for (const query of ['曲江银泰', '上海IDS创世岛', '杭州小寨银泰', '杭州小寨银泰城', '北京创世岛', '南京小寨银泰百货']) {
    assert.deepEqual(miniNationalIds(query), [], '全国 ' + query);
  }
});

const MINI_FULLNAME_STORE = [
  ['潮玩星球（新世界城周边店）', 'store-sh-010'],
  ['魔伊岛潮玩', 'store-sh-018'],
  ['墟弥Goods（新世界城店）', 'store-sh-012'],
  ['GOODSLOVE谷乐屋（新世界城店）', 'store-sh-013'],
  ['潮玩星球（静安大悦城店）', 'store-sh-021'],
  ['Goodslove（静安大悦城店）', 'store-sh-023'],
  ['谷GO（TPY中心店）', 'store-sh-046'],
  ['树枝谷岛（华盛小亭店）', 'store-sh-054'],
  ['玉见星间模玩谷铺（华盛街店）', 'store-sh-055'],
];

test('按城泛词：全名查询只命中原店，不跨城扩散', () => {
  const failures = [];
  for (const [query, storeId] of MINI_FULLNAME_STORE) {
    for (const city of national.listCities()) {
      const ids = miniCityIds(city.id, query);
      const expected = city.id === 'shanghai' ? [storeId] : [];
      if (JSON.stringify(ids) !== JSON.stringify(expected)) {
        failures.push(`本城 ${city.id} ${query} -> ${ids.join(',') || '[]'}（期望 ${expected.join(',') || '[]'}）`);
      }
    }
    const nationalIds = miniNationalIds(query);
    if (JSON.stringify(nationalIds) !== JSON.stringify([storeId])) {
      failures.push(`全国 ${query} -> ${nationalIds.join(',') || '[]'}`);
    }
  }
  assert.deepEqual(failures, [], '全名查询不得触发泛词匹配：' + failures.join(' | '));
});

test('按城泛词：非本城北京全名查询 0 条，独立泛词功能保留', () => {
  const beijingNegatives = [
    '潮玩星球（新世界城周边店）',
    '魔伊岛潮玩',
    '墟弥Goods（新世界城店）',
    'GOODSLOVE谷乐屋（新世界城店）',
    '潮玩星球（静安大悦城店）',
    'Goodslove（静安大悦城店）',
    '谷GO（TPY中心店）',
    '树枝谷岛（华盛小亭店）',
    '玉见星间模玩谷铺（华盛街店）',
  ];
  for (const query of beijingNegatives) {
    assert.deepEqual(miniCityIds('beijing', query), [], '北京 ' + query);
  }
  const genericQueries = ['潮玩', '潮玩店', '周边店', '动漫店', '模型店', '手办店', '谷子', '谷店', '周边'];
  const counts = {};
  for (const query of genericQueries) {
    const bj = miniCityIds('beijing', query).length;
    const sh = miniCityIds('shanghai', query).length;
    const nat = miniNationalIds(query).length;
    if (bj === 0 || sh === 0 || nat < Math.max(bj, sh)) {
      assert.fail(`独立泛词 ${query} 结果异常：bj=${bj} sh=${sh} nat=${nat}`);
    }
    counts[query] = [bj, sh, nat];
  }
  assert.deepEqual(counts['潮玩'], counts['潮玩店']);
  assert.deepEqual(counts['谷子'], counts['周边']);
});

test('单字尾词：结构化楼层余词拒绝任意单汉字，且不全局封字', () => {
  const negatives = [
    ['shanghai', '上海龙之梦购物中心（龙之梦城市生活中心）3F店'],
    ['shanghai', '上海龙之梦购物中心（龙之梦城市生活中心）3F万'],
    ['shanghai', '美罗城 B1店'],
    ['shanghai', '美罗城 B1万'],
    ['beijing', '王府井喜悦购物中心 B2店'],
    ['beijing', '王府井喜悦购物中心 B2万'],
    ['beijing', '王府井喜悦购物中心 B2（P50/51）店'],
    ['beijing', '王府井喜悦购物中心 B2（P50/51）万'],
  ];
  const failures = [];
  for (const [city, query] of negatives) {
    const cityIds = miniCityIds(city, query);
    if (cityIds.length) failures.push(`本城 ${city} ${query} -> ${cityIds.join(',')}`);
    const nationalIds = miniNationalIds(query);
    if (nationalIds.length) failures.push(`全国 ${query} -> ${nationalIds.join(',')}`);
  }
  assert.deepEqual(failures, [], '单字余词不应命中：' + failures.join(' | '));
  for (const query of ['店', '万', 'B2']) {
    assert.ok(miniNationalIds(query).length > 0, '独立单字/盒号仍应可查：' + query);
  }
});

const PRODUCT_LABELS = {
  pass: '通行证/通行认证',
  official_goods: '官方周边',
  blind_box: '盲抽/盲盒',
  second_hand: '中古',
  other: '其他',
};
const LEVEL_LABELS = {
  main: '主营方舟谷',
  many: '方舟谷较多',
  some: '有方舟谷',
  formerly: '曾经有售',
  none: '目前无方舟谷',
  unknown: '方舟相关度待核实',
};
const ARK_EVIDENCE_LEVELS = new Set(['main', 'many', 'some', 'formerly']);
const ARK_TERMS = '明日方舟 方舟 舟游 arknights ark mrfz 明日方舟周边 明日方舟 谷子 明日方舟谷子';
const GENERIC_TERMS = [
  '谷子', '谷', '谷店', '谷子店', '周边', '动漫周边', '二次元周边', '官方周边', '官谷', 'goods', '商品',
  '周边店', '动漫店', '二次元店', '模型店', '手办店', '潮玩', '潮玩店',
];
function hasArknightsEvidence(store) {
  if (ARK_EVIDENCE_LEVELS.has(store.arknights_level)) return true;
  return ALL_OBSERVATIONS.some(
    (obs) => obs && obs.store_id === store.id && Array.isArray(obs.box_ids) && obs.box_ids.length > 0
  );
}
function searchableStoreText(store) {
  const types = Array.isArray(store.product_types) ? store.product_types : [];
  const parts = [store.name, store.mall, store.floor, store.address, ...types.map((t) => PRODUCT_LABELS[t] || t)];
  if (ARK_EVIDENCE_LEVELS.has(store.arknights_level)) parts.push(LEVEL_LABELS[store.arknights_level] || '');
  if (hasArknightsEvidence(store)) parts.push(ARK_TERMS);
  return parts.filter(Boolean).join(' ').toLowerCase();
}
function expectedNationalIds(query) {
  if (query === '明日方舟') return STORES.filter(hasArknightsEvidence).map((s) => s.id).sort();
  return STORES.filter((store) => {
    const text = searchableStoreText(store);
    if (text.includes(query)) return true;
    if (query === '店') return GENERIC_TERMS.some((term) => text.includes(term));
    return false;
  })
    .map((store) => store.id)
    .sort();
}
function expectedCityIds(city, query) {
  const nationalIds = new Set(expectedNationalIds(query));
  return STORES.filter((store) => store.city === city && nationalIds.has(store.id))
    .map((store) => store.id)
    .sort();
}

test('单字查询：小程序独立查询店/万/猫与动态期望一致且本城可查', () => {
  for (const query of ['店', '万', '猫']) {
    const expected = expectedNationalIds(query);
    assert.ok(expected.length > 0, '动态期望应有命中: ' + query);
    assert.deepEqual(miniNationalIds(query), expected, '小程序全国 ' + query);
    assert.deepEqual(miniCityIds('shanghai', query), expectedCityIds('shanghai', query), '上海本城 ' + query);
  }
  assert.deepEqual(miniCityIds('beijing', '猫'), expectedCityIds('beijing', '猫'), '北京猫查询与动态期望一致');
  assert.deepEqual(expectedCityIds('beijing', '猫'), [], '北京无猫相关门店');
});
