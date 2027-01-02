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
const searchIds = (q) => ArkData.search(DATA, q).map((s) => s.id).sort();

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

const GOODSFUN_IDS = [
  'store-cd-016', 'store-cq-008', 'store-gz-025', 'store-hz-018',
  'store-sh-074', 'store-tj-003', 'store-zz-003',
];

test('新增 GOODSFUN 森罗万象全国 7 店：品牌词与完整店名精确命中', () => {
  for (const query of ['森罗万象', 'GOODSFUN', 'GOODSFUN森罗万象']) {
    assert.deepEqual(searchIds(query), GOODSFUN_IDS, query);
  }
  const fullNames = [
    ['GOODSFUN森罗万象品牌旗舰店（广州动漫星城）', 'store-gz-025'],
    ['GOODSFUN森罗万象品牌旗舰店（重庆方圆LIVE）', 'store-cq-008'],
    ['GOODSFUN森罗万象品牌旗舰店（上海静安大悦城）', 'store-sh-074'],
    ['GOODSFUN森罗万象品牌旗舰店（成都天府红购物中心）', 'store-cd-016'],
    ['GOODSFUN森罗万象（杭州工联CC次元站店）', 'store-hz-018'],
    ['GOODSFUN森罗万象（天津南开大悦城店）', 'store-tj-003'],
    ['GOODSFUN森罗万象（郑州大上海城店）', 'store-zz-003'],
  ];
  for (const [query, id] of fullNames) {
    assert.deepEqual(searchIds(query), [id], query);
  }
});

test('名称尾与 mall 拼接重复商场名不误中，保留独立商场词与真实全名', () => {
  const duplicated = [
    '广州动漫星城动漫星城',
    '动漫星城动漫星城',
    '方圆LIVE方圆LIVE',
    '静安大悦城静安大悦城',
    '天府红购物中心天府红购物中心',
  ];
  for (const query of duplicated) {
    assert.deepEqual(searchIds(query), [], '全国 ' + query);
  }
  assert.deepEqual(searchIds('动漫星城'), ['store-gz-014', 'store-gz-015', 'store-gz-016', 'store-gz-024', 'store-gz-025']);
  assert.deepEqual(searchIds('方圆LIVE'), ['store-cq-006', 'store-cq-007', 'store-cq-008']);
  assert.deepEqual(searchIds('静安大悦城'), [
    'store-sh-021', 'store-sh-022', 'store-sh-023', 'store-sh-024', 'store-sh-025',
    'store-sh-028', 'store-sh-030', 'store-sh-058', 'store-sh-063', 'store-sh-074',
  ]);
  assert.deepEqual(searchIds('天府红'), ['store-cd-014', 'store-cd-015', 'store-cd-016']);
  assert.deepEqual(searchIds('阅文好物（广州动漫星城店）'), ['store-gz-016']);
  assert.deepEqual(searchIds('三月兽（静安大悦城店）'), ['store-sh-028']);
  assert.deepEqual(searchIds('永庆坊永庆坊'), ['store-gz-020']);
});

test('本城与全国：重复拼接不误中，真实全名仅原店', async () => {
  const failures = [];
  const cityCases = [
    ['guangzhou', '广州动漫星城动漫星城', []],
    ['guangzhou', '动漫星城动漫星城', []],
    ['chongqing', '方圆LIVE方圆LIVE', []],
    ['shanghai', '静安大悦城静安大悦城', []],
    ['guangzhou', 'GOODSFUN森罗万象品牌旗舰店（广州动漫星城）', ['store-gz-025']],
    ['chongqing', 'GOODSFUN森罗万象品牌旗舰店（重庆方圆LIVE）', ['store-cq-008']],
    ['shanghai', 'GOODSFUN森罗万象品牌旗舰店（上海静安大悦城）', ['store-sh-074']],
    ['hangzhou', 'GOODSFUN森罗万象（杭州工联CC次元站店）', ['store-hz-018']],
    ['tianjin', 'GOODSFUN森罗万象（天津南开大悦城店）', ['store-tj-003']],
    ['zhengzhou', 'GOODSFUN森罗万象（郑州大上海城店）', ['store-zz-003']],
  ];
  for (const [city, query, expected] of cityCases) {
    const cityIds = await webIds(city, query);
    if (JSON.stringify(cityIds) !== JSON.stringify(expected)) failures.push(`本城 ${city} ${query} -> ${cityIds.join(',') || '[]'}`);
    const nationalIds = await webNationalIds(query);
    if (JSON.stringify(nationalIds) !== JSON.stringify(expected)) failures.push(`全国 ${query} -> ${nationalIds.join(',') || '[]'}`);
  }
  assert.deepEqual(failures, [], '本城/全国重复拼接或全名失败：' + failures.join(' | '));
  assert.deepEqual(await webNationalIds('森罗万象'), GOODSFUN_IDS);
});

test('天府红明确商场楼层等价：天府红 4楼 / 成都天府红4F / 天府红4F 仅成都店', async () => {
  const queries = ['天府红 4楼', '成都天府红4F', '天府红4F', '成都天府红 4楼', '天府红购物中心 4F'];
  for (const query of queries) {
    assert.deepEqual(searchIds(query), ['store-cd-016'], '全国 ' + query);
    assert.deepEqual(await webIds('chengdu', query), ['store-cd-016'], '本城成都 ' + query);
    assert.deepEqual(await webNationalIds(query), ['store-cd-016'], '全国加载 ' + query);
  }
  assert.deepEqual(searchIds('天府红 5楼'), ['store-cd-015']);
  assert.deepEqual(searchIds('天府红 B1'), ['store-cd-014']);
});

test('静安大悦城南北座：明确楼层与南座简写不混淆北座', async () => {
  const cases = [
    ['shanghai', '静安大悦城 4F', ['store-sh-063', 'store-sh-074']],
    ['shanghai', '静安大悦城 4楼', ['store-sh-063', 'store-sh-074']],
    ['shanghai', '静安大悦城南座 4楼', ['store-sh-063', 'store-sh-074']],
    ['shanghai', '静安大悦城南座 4F', ['store-sh-063', 'store-sh-074']],
    ['shanghai', '上海静安南座', ['store-sh-025', 'store-sh-028', 'store-sh-063', 'store-sh-074']],
    ['shanghai', '静安南座', ['store-sh-025', 'store-sh-028', 'store-sh-063', 'store-sh-074']],
    ['shanghai', '上海静安南座 4F', ['store-sh-063', 'store-sh-074']],
    ['shanghai', '上海静安南座 4楼', ['store-sh-063', 'store-sh-074']],
    ['shanghai', '上海静安南座 3F', ['store-sh-025']],
    ['shanghai', '上海静安北座 3F', ['store-sh-021']],
    ['shanghai', '静安北座 3F', ['store-sh-021']],
  ];
  const failures = [];
  for (const [city, query, expected] of cases) {
    const cityIds = await webIds(city, query);
    if (JSON.stringify(cityIds) !== JSON.stringify(expected)) failures.push(`本城 ${query} -> ${cityIds.join(',') || '[]'}`);
    const nationalIds = await webNationalIds(query);
    if (JSON.stringify(nationalIds) !== JSON.stringify(expected)) failures.push(`全国 ${query} -> ${nationalIds.join(',') || '[]'}`);
  }
  assert.deepEqual(failures, [], '静安南北座楼层等价失败：' + failures.join(' | '));
});

test('静安大悦城南北座隔离：错座楼层与跨城简写不命中', async () => {
  const negatives = [
    ['shanghai', '上海静安北座 4F'],
    ['shanghai', '静安北座 4F'],
    ['shanghai', '上海静安北座 B1'],
    ['shanghai', '上海静安南座 8F'],
    ['shanghai', '北京静安南座'],
  ];
  for (const [city, query] of negatives) {
    assert.deepEqual(await webIds(city, query), [], '本城 ' + query);
    assert.deepEqual(await webNationalIds(query), [], '全国 ' + query);
  }
  assert.deepEqual(await webIds('shanghai', '上海静安南座 B1'), ['store-sh-028']);
  assert.deepEqual(await webIds('shanghai', '上海静安北座 8F'), ['store-sh-024', 'store-sh-030']);
});

test('静安大悦城无空格连写楼层：真实楼层精确匹配且普通搜索仍含两座10店', async () => {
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
    assert.deepEqual(await webIds('shanghai', query), south4f, '本城 ' + query);
    assert.deepEqual(await webNationalIds(query), south4f, '全国 ' + query);
  }
  const floorCases = [
    ['上海静安南座3F', ['store-sh-025']],
    ['上海静安南座B1', ['store-sh-028']],
    ['上海静安北座3F', ['store-sh-021']],
    ['上海静安北座8F', ['store-sh-024', 'store-sh-030']],
  ];
  for (const [query, expected] of floorCases) {
    assert.deepEqual(searchIds(query), expected, query);
    assert.deepEqual(await webIds('shanghai', query), expected, '本城 ' + query);
  }
  for (const query of ['上海静安北座4F', '静安北座4F', '静安大悦城北座4F']) {
    assert.deepEqual(searchIds(query), [], query);
    assert.deepEqual(await webIds('shanghai', query), [], '本城 ' + query);
    assert.deepEqual(await webNationalIds(query), [], '全国 ' + query);
  }
  const allTen = [
    'store-sh-021', 'store-sh-022', 'store-sh-023', 'store-sh-024', 'store-sh-025',
    'store-sh-028', 'store-sh-030', 'store-sh-058', 'store-sh-063', 'store-sh-074',
  ];
  assert.deepEqual(searchIds('静安大悦城'), allTen);
  assert.deepEqual(await webIds('shanghai', '静安大悦城'), allTen);
  assert.deepEqual(await webNationalIds('静安大悦城'), allTen);
});

test('方圆LIVELGGOODSFUN 命中 cq-008，animate 广州2店与旧负例保留', async () => {
  for (const query of [
    '方圆LIVELGGOODSFUN',
    '重庆方圆LIVELGGOODSFUN',
    '方圆LIVE LG GOODSFUN',
    '方圆LIVELG层GOODSFUN',
  ]) {
    assert.deepEqual(searchIds(query), ['store-cq-008'], query);
    assert.deepEqual(await webIds('chongqing', query), ['store-cq-008'], '本城 ' + query);
    assert.deepEqual(await webNationalIds(query), ['store-cq-008'], '全国 ' + query);
  }
  assert.deepEqual(searchIds('方圆LIVELG'), ['store-cq-006', 'store-cq-007', 'store-cq-008']);
  for (const query of ['animate广州', 'animate 广州', '广州动漫星城animate']) {
    assert.deepEqual(searchIds(query), ['store-gz-014', 'store-gz-024'], query);
    assert.deepEqual(await webIds('guangzhou', query), ['store-gz-014', 'store-gz-024'], '本城 ' + query);
    assert.deepEqual(await webNationalIds(query), ['store-gz-014', 'store-gz-024'], '全国 ' + query);
  }
  assert.deepEqual(searchIds('广州动漫星城安利美特'), ['store-gz-014', 'store-gz-024']);
  assert.deepEqual(searchIds('广州动漫星城'), [
    'store-gz-014', 'store-gz-015', 'store-gz-016', 'store-gz-024', 'store-gz-025',
  ]);
  const negatives = [
    ['chongqing', '广州方圆LIVE三月兽'],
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
  assert.deepEqual(await webIds('shanghai', '广州动漫星城animate'), []);
  assert.deepEqual(await webNationalIds('shanghai 广州动漫星城animate'), []);
});
