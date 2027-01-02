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
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: (k) => map.delete(k),
  };
}

const NATIONAL_BASE = 'https://example.test/arkmap/review/web-map-data/';

function realNationalRoutes() {
  const routes = {
    'index.json': { version: national.version(), cities: national.listCities() },
    'manifest.json': national.manifest(),
    'catalog/boxes.json': national.catalog(),
  };
  for (const city of national.listCities()) {
    routes[`cities/${city.id}.json`] = national.city(city.id).cityPkg;
  }
  return routes;
}

function loadGuide(routes = null) {
  const storage = makeStorage();
  const fetchImpl = routes
    ? (url) => {
        if (!url.startsWith(NATIONAL_BASE)) return Promise.reject(new Error('offline'));
        const rel = decodeURIComponent(url.slice(NATIONAL_BASE.length));
        if (!Object.prototype.hasOwnProperty.call(routes, rel)) {
          return Promise.reject(new Error('missing ' + rel));
        }
        return Promise.resolve({
          ok: true,
          status: 200,
          async json() {
            return JSON.parse(JSON.stringify(routes[rel]));
          },
        });
      }
    : () => Promise.reject(new Error('offline'));
  const window = {
    document: { baseURI: 'https://example.test/arkmap/review/' },
    localStorage: storage,
    ARKMAP_GUIDE_TIMEOUT_MS: routes ? 500 : 120,
    ARKMAP_GUIDE_OPTIONAL_GRACE_MS: routes ? 20 : 15,
  };
  const run = new Function(
    'window', 'document', 'localStorage', 'fetch', 'URL', 'AbortController', 'setTimeout', 'clearTimeout',
    GUIDE_SOURCE
  );
  run(window, window.document, storage, fetchImpl, URL, AbortController, setTimeout, clearTimeout);
  return window.ArkData;
}

const liveArk = loadGuide(realNationalRoutes());
const liveCityData = new Map();
async function webIds(city, query) {
  if (!liveCityData.has(city)) liveCityData.set(city, await liveArk.load({ city }));
  return liveArk.search(liveCityData.get(city), query).map((s) => s.id).sort();
}
async function webNationalIds(query) {
  const res = await liveArk.national(query);
  assert.deepEqual(res.failed, [], '全国搜索城市加载失败: ' + query);
  return res.results.map((r) => r.store.id).sort();
}

const GZ_DMX_B1 = ['store-gz-015', 'store-gz-024'];
const GZ_DMX_B2 = ['store-gz-014', 'store-gz-015', 'store-gz-016', 'store-gz-025'];
const GZ_DMX_ANIMATE = ['store-gz-014', 'store-gz-024'];
const SH_XSJC_4F = [
  'store-sh-010', 'store-sh-012', 'store-sh-013', 'store-sh-014', 'store-sh-015',
  'store-sh-016', 'store-sh-017', 'store-sh-018', 'store-sh-019', 'store-sh-020', 'store-sh-057',
];

test('B1：标准写法与连写均只命中对应楼层', async () => {
  assert.deepEqual(await webIds('shanghai', '美罗城 B1'), ['store-sh-042']);
  assert.deepEqual(await webIds('shanghai', '美罗城B1'), ['store-sh-042']);
  assert.deepEqual(await webNationalIds('美罗城 B1'), ['store-sh-042']);
});

test('负一层：负一层/负一楼与连写同集', async () => {
  assert.deepEqual(await webIds('guangzhou', '动漫星城 负一层'), GZ_DMX_B1);
  assert.deepEqual(await webIds('guangzhou', '动漫星城负一层'), GZ_DMX_B1);
  assert.deepEqual(await webIds('guangzhou', '动漫星城负一楼'), GZ_DMX_B1);
  assert.deepEqual(await webNationalIds('动漫星城负一层'), GZ_DMX_B1);
});

test('连写：城市+商场+楼层连写命中同商场楼层', async () => {
  assert.deepEqual(await webIds('shanghai', '上海新世界城4F'), SH_XSJC_4F);
  assert.deepEqual(await webIds('shanghai', '上海新世界城 4F'), SH_XSJC_4F);
  assert.deepEqual(await webNationalIds('上海新世界城4F'), SH_XSJC_4F);
});

test('连写：动漫星城B1 与空格写法结果一致', async () => {
  assert.deepEqual(await webIds('guangzhou', '动漫星城B1'), GZ_DMX_B1);
  assert.deepEqual(await webIds('guangzhou', '动漫星城 B1'), GZ_DMX_B1);
});

test('保留 animate 广州两店语义', async () => {
  assert.deepEqual(await webIds('guangzhou', '广州动漫星城animate'), GZ_DMX_ANIMATE);
  assert.deepEqual(await webNationalIds('广州动漫星城animate'), GZ_DMX_ANIMATE);
  assert.deepEqual(await webIds('shanghai', '广州动漫星城animate'), []);
});

test('多层：同一门店多楼层分别可检索', async () => {
  assert.deepEqual(await webIds('guangzhou', '动漫星城 B2'), GZ_DMX_B2);
  assert.deepEqual(await webIds('guangzhou', '动漫星城 负二层'), GZ_DMX_B2);
  assert.deepEqual(await webNationalIds('动漫星城 B2'), GZ_DMX_B2);
  assert.deepEqual(await webIds('hangzhou', '湖滨银泰in77 B区 2F'), ['store-hz-006']);
  assert.deepEqual(await webIds('hangzhou', '湖滨银泰in77 B区 1F'), ['store-hz-006']);
  assert.deepEqual(await webNationalIds('湖滨银泰in77 B区 2F'), ['store-hz-006']);
});

test('错城：错误城市前缀与本城范围均不跨城命中', async () => {
  assert.deepEqual(await webIds('shanghai', '上海动漫星城B1'), []);
  assert.deepEqual(await webNationalIds('上海动漫星城B1'), []);
  assert.deepEqual(await webIds('shanghai', '北京美罗城 B1'), []);
  assert.deepEqual(await webNationalIds('北京美罗城 B1'), []);
  assert.deepEqual(await webIds('shanghai', '广州动漫星城B1'), []);
});

test('铺位：待确认楼层与地址铺位号不当作 B1/B2', async () => {
  assert.deepEqual(await webIds('nanjing', '景枫中心 B1'), ['store-nj-003']);
  assert.deepEqual(await webNationalIds('景枫中心 B1'), ['store-nj-003']);
  assert.deepEqual(await webIds('qingdao', '青岛万象城 B2'), []);
  assert.deepEqual(await webNationalIds('青岛万象城 B2'), []);
  assert.deepEqual(await webIds('shanghai', '世博天地 B1'), []);
});

test('全名：含上标与括号的门店全名精确命中', async () => {
  assert.deepEqual(await webIds('shanghai', '漫魂（迪美M³店）'), ['store-sh-050']);
  assert.deepEqual(await webIds('shanghai', '漫魂(迪美M3店)'), ['store-sh-050']);
  assert.deepEqual(await webNationalIds('漫魂（迪美M³店）'), ['store-sh-050']);
  assert.deepEqual(await webIds('shanghai', '三月兽（美罗城店）'), ['store-sh-042']);
});

test('全名：泛词别名不扩散到全城门店', async () => {
  assert.deepEqual(await webIds('shanghai', '潮玩星球（新世界城周边店）'), ['store-sh-010']);
  assert.deepEqual(await webIds('shanghai', '魔伊岛潮玩'), ['store-sh-018']);
});

test('楼层与品牌组合：楼层限定不丢失同层品牌门店', async () => {
  assert.deepEqual(await webIds('shanghai', '美罗城 B1 三月兽'), ['store-sh-042']);
  assert.deepEqual(await webIds('guangzhou', '动漫星城 东区负一层'), GZ_DMX_B1);
});

test('既有别名连写楼层负例不泛化', async () => {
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
    assert.deepEqual(await webIds(city, query), [], '本城 ' + city + ' ' + query);
    assert.deepEqual(await webNationalIds(query), [], '全国 ' + query);
  }
});

const GZ_ANIMATE_BOTH = ['store-gz-014', 'store-gz-024'];
const XA_XZYT_BOTH = ['store-xa-006', 'store-xa-007'];
const XA_ALIASES = ['IDS创世岛', '创世岛', '小寨银泰', '小寨银泰城', '小寨银泰百货'];

test('animate 广州：空格与连写均命中 gz014/gz024', async () => {
  const failures = [];
  for (const query of ['animate 广州', 'animate广州']) {
    const cityIds = await webIds('guangzhou', query);
    if (JSON.stringify(cityIds) !== JSON.stringify(GZ_ANIMATE_BOTH)) failures.push(`本城 ${query} -> ${cityIds.join(',') || '[]'}`);
    const nationalIds = await webNationalIds(query);
    if (JSON.stringify(nationalIds) !== JSON.stringify(GZ_ANIMATE_BOTH)) failures.push(`全国 ${query} -> ${nationalIds.join(',') || '[]'}`);
  }
  assert.deepEqual(failures, [], 'animate 广州两店应同集：' + failures.join(' | '));
  assert.deepEqual(await webIds('shanghai', 'animate 广州'), []);
  assert.deepEqual(await webIds('shanghai', 'animate广州'), []);
});

test('括号附注：原始商场+楼层精确命中对应门店', async () => {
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
    const cityIds = await webIds(city, query);
    if (JSON.stringify(cityIds) !== JSON.stringify(expected)) failures.push(`本城 ${query} -> ${cityIds.join(',') || '[]'}`);
    const nationalIds = await webNationalIds(query);
    if (JSON.stringify(nationalIds) !== JSON.stringify(expected)) failures.push(`全国 ${query} -> ${nationalIds.join(',') || '[]'}`);
  }
  assert.deepEqual(failures, [], '括号附注精确命中失败：' + failures.join(' | '));
});

test('括号附注：错误附注不误命中', async () => {
  const negatives = [
    ['beijing', '王府井喜悦购物中心 B2（P50/52）'],
    ['beijing', '王府井喜悦购物中心 B2（错）'],
    ['shanghai', '上海龙之梦购物中心（龙之梦城市生活中心）3F（四楼红中庭）'],
    ['shanghai', '上海龙之梦购物中心（龙之梦城市生活中心）3F（二楼红中庭）'],
  ];
  for (const [city, query] of negatives) {
    assert.deepEqual(await webIds(city, query), [], '本城 ' + query);
    assert.deepEqual(await webNationalIds(query), [], '全国 ' + query);
  }
});

test('括号附注：单字“店”“万”不误命中', async () => {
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
    const cityIds = await webIds(city, query);
    if (cityIds.length) failures.push(`本城 ${query} -> ${cityIds.join(',')}`);
    const nationalIds = await webNationalIds(query);
    if (nationalIds.length) failures.push(`全国 ${query} -> ${nationalIds.join(',')}`);
  }
  assert.deepEqual(failures, [], '单字不应造成误命中：' + failures.join(' | '));
});

test('地址号：括号附注与楼层搜索不误中待确认楼层门店', async () => {
  const negatives = [
    ['nanjing', '景枫中心 B1（B104）'],
    ['shanghai', '世博天地 B1（B134）'],
    ['shanghai', '美罗城 B1（B-15）'],
    ['qingdao', '青岛万象城 B2（B-243/245）'],
  ];
  for (const [city, query] of negatives) {
    assert.deepEqual(await webIds(city, query), [], '本城 ' + query);
    assert.deepEqual(await webNationalIds(query), [], '全国 ' + query);
  }
  assert.deepEqual(await webIds('nanjing', '景枫中心 B1'), ['store-nj-003']);
  assert.deepEqual(await webIds('shanghai', '美罗城 B1'), ['store-sh-042']);
});

test('西安小寨银泰：同组商场别名命中两店，阅文好物仅007', async () => {
  const failures = [];
  for (const query of XA_ALIASES) {
    const cityIds = await webIds('xian', query);
    if (JSON.stringify(cityIds) !== JSON.stringify(XA_XZYT_BOTH)) failures.push(`本城 ${query} -> ${cityIds.join(',') || '[]'}`);
    const nationalIds = await webNationalIds(query);
    if (JSON.stringify(nationalIds) !== JSON.stringify(XA_XZYT_BOTH)) failures.push(`全国 ${query} -> ${nationalIds.join(',') || '[]'}`);
  }
  assert.deepEqual(failures, [], '同组别名应命中两店：' + failures.join(' | '));
  for (const query of ['IDS创世岛阅文好物', '西安IDS创世岛阅文好物']) {
    assert.deepEqual(await webIds('xian', query), ['store-xa-007'], '本城 ' + query);
    assert.deepEqual(await webNationalIds(query), ['store-xa-007'], '全国 ' + query);
  }
});

test('西安小寨银泰：西安前缀与商场楼层写法命中两店', async () => {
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
    const cityIds = await webIds('xian', query);
    if (JSON.stringify(cityIds) !== JSON.stringify(XA_XZYT_BOTH)) failures.push(`本城 ${query} -> ${cityIds.join(',') || '[]'}`);
    const nationalIds = await webNationalIds(query);
    if (JSON.stringify(nationalIds) !== JSON.stringify(XA_XZYT_BOTH)) failures.push(`全国 ${query} -> ${nationalIds.join(',') || '[]'}`);
  }
  assert.deepEqual(failures, [], '商场别名+1楼/1F 应命中两店：' + failures.join(' | '));
});

test('西安小寨银泰：曲江银泰与跨城别名不扩散', async () => {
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
    assert.deepEqual(await webIds(city, query), [], '本城 ' + city + ' ' + query);
  }
  for (const query of ['曲江银泰', '上海IDS创世岛', '杭州小寨银泰', '杭州小寨银泰城', '北京创世岛', '南京小寨银泰百货']) {
    assert.deepEqual(await webNationalIds(query), [], '全国 ' + query);
  }
});

const CROSS_CITY_FULL_NAMES = [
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

test('跨城全名：按城搜索非本城为 0，本城与全国仅原店', async () => {
  const failures = [];
  for (const [query, expected] of CROSS_CITY_FULL_NAMES) {
    const shCity = await webIds('shanghai', query);
    if (JSON.stringify(shCity) !== JSON.stringify([expected])) failures.push(`本城上海 ${query} -> ${shCity.join(',') || '[]'}`);
    const national = await webNationalIds(query);
    if (JSON.stringify(national) !== JSON.stringify([expected])) failures.push(`全国 ${query} -> ${national.join(',') || '[]'}`);
    for (const city of ['beijing', 'guangzhou', 'hangzhou', 'nanjing', 'xian']) {
      const ids = await webIds(city, query);
      if (ids.length) failures.push(`本城 ${city} ${query} -> ${ids.join(',')}`);
    }
  }
  assert.deepEqual(failures, [], '跨城全名误命中：' + failures.join(' | '));
});

const ALL_OBSERVATIONS = [];
for (const city of national.listCities()) {
  const pkg = national.city(city.id).cityPkg;
  if (Array.isArray(pkg.observations)) ALL_OBSERVATIONS.push(...pkg.observations);
}
const ALL_DATA = {
  version: national.version(),
  stores: national.allStores(),
  boxes: national.boxes(),
  observations: ALL_OBSERVATIONS,
};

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
  if (query === '明日方舟') return ALL_DATA.stores.filter(hasArknightsEvidence).map((s) => s.id).sort();
  return ALL_DATA.stores
    .filter((store) => {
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
  return ALL_DATA.stores
    .filter((store) => store.city === city && nationalIds.has(store.id))
    .map((store) => store.id)
    .sort();
}
function boxSearchText(box) {
  const parts = [box.box_no, box.name, box.series, box.id, box.product_type, PRODUCT_LABELS[box.product_type] || ''];
  if (Array.isArray(box.operators)) parts.push(...box.operators);
  return parts.filter(Boolean).join(' ').toLowerCase();
}

test('泛词保留：独立品类词仍匹配对应门店而不受全名修复影响', async () => {
  for (const query of ['谷子', '谷店', '周边', '潮玩', '官方周边', '谷']) {
    const sh = await webIds('shanghai', query);
    assert.ok(sh.length > 0, query + ' 本城应仍有泛词命中');
    assert.ok(sh.includes('store-sh-010') && sh.includes('store-sh-018'), query + ' 应包含品类门店');
    const national = await webNationalIds(query);
    assert.ok(national.length >= sh.length, query + ' 全国应不少于本城');
  }
  assert.deepEqual(await webIds('beijing', '明日方舟'), []);
  const expectedArk = expectedNationalIds('明日方舟');
  assert.deepEqual(await webNationalIds('明日方舟'), expectedArk, '方舟词仍只命中全部明确证据门店');
  assert.deepEqual(liveArk.search(ALL_DATA, '明日方舟').map((s) => s.id).sort(), expectedArk, '网页数据层方舟词与全国一致');
  assert.ok((await webIds('shanghai', '通行证')).includes('store-sh-003'), '通行证泛词保留');
});

test('单字查询：独立查询店/万/猫不全局拦截且双端一致', async () => {
  for (const query of ['店', '万', '猫']) {
    const expected = expectedNationalIds(query);
    assert.ok(expected.length > 0, '动态期望应有命中: ' + query);
    const nationalIds = await webNationalIds(query);
    assert.deepEqual(nationalIds, expected, '网页全国 ' + query);
    assert.deepEqual(liveArk.search(ALL_DATA, query).map((s) => s.id).sort(), expected, '网页数据层 ' + query);
    assert.deepEqual(await webIds('shanghai', query), expectedCityIds('shanghai', query), '上海本城 ' + query);
  }
  assert.match(GUIDE_SOURCE, /function structRemainderMatches/, '结构化楼层余词匹配保留');
  assert.ok(!/genericSingleCjkToken/.test(GUIDE_SOURCE), '网页不得保留全局单字拦截');
  assert.deepEqual(await webIds('beijing', '猫'), expectedCityIds('beijing', '猫'), '北京猫查询与动态期望一致');
  assert.deepEqual(expectedCityIds('beijing', '猫'), [], '北京无猫相关门店');
});

test('盒号语义：网页盒号目录保持 HEAD 原有别名扩展', async () => {
  const boxIds = (q) => liveArk.searchBoxes(ALL_DATA.boxes, q).map((b) => b.id).sort();
  assert.deepEqual(boxIds('54.0 怪奇'), ['box-pass-54']);
  assert.deepEqual(boxIds('５４．０　怪奇'), ['box-pass-54']);
  assert.deepEqual(boxIds('540'), []);
  for (const query of ['通行证', '方舟', '盒']) {
    const expected = ALL_DATA.boxes.filter((box) => boxSearchText(box).includes(query)).map((box) => box.id).sort();
    assert.ok(expected.length > 0, '盒号动态期望应有命中: ' + query);
    assert.deepEqual(boxIds(query), expected, '网页盒号目录 ' + query);
  }
});
