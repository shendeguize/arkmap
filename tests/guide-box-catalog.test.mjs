import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const GUIDE_DATA = fs.readFileSync(path.join(ROOT, 'review/guide-data.js'), 'utf8');
const GUIDE_JS = fs.readFileSync(path.join(ROOT, 'review/guide.js'), 'utf8');
const HTML = fs.readFileSync(path.join(ROOT, 'review/index.html'), 'utf8');
const CSS = fs.readFileSync(path.join(ROOT, 'review/guide.css'), 'utf8');
const REAL_CITY = JSON.parse(fs.readFileSync(path.join(ROOT, 'miniprogram/data/cities/shanghai.json'), 'utf8'));
const REAL_CATALOG = JSON.parse(fs.readFileSync(path.join(ROOT, 'miniprogram/data/catalog/boxes.json'), 'utf8'));
const REAL_MANIFEST = JSON.parse(fs.readFileSync(path.join(ROOT, 'miniprogram/data/manifest.json'), 'utf8'));

const BASE = 'https://example.test/arkmap/review/';
const LEGACY_BASE = 'https://example.test/arkmap/review/map-data/';
const NATIONAL_BASE = 'https://example.test/arkmap/review/web-map-data/';
const VERSION = '2026.12.30-a1b2c3d4';

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

function makeStorage() {
  const map = new Map();
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: (k) => map.delete(k),
  };
}

function response(value) {
  return { ok: true, status: 200, async json() { return clone(value); } };
}

function loadGuide({ legacy = {}, national = {}, storage = makeStorage(), timeout = 120, grace = 15 } = {}) {
  const requests = [];
  const fetchImpl = (url) => {
    let channel = 'other';
    let rel = url;
    if (url.startsWith(NATIONAL_BASE)) {
      channel = 'national';
      rel = url.slice(NATIONAL_BASE.length);
    } else if (url.startsWith(LEGACY_BASE)) {
      channel = 'legacy';
      rel = url.slice(LEGACY_BASE.length);
    }
    requests.push(channel + ':' + rel);
    const routes = channel === 'national' ? national : channel === 'legacy' ? legacy : {};
    const route = Object.prototype.hasOwnProperty.call(routes, rel) ? routes[rel] : undefined;
    if (route === undefined) return Promise.reject(new Error('offline'));
    if (route && typeof route === 'object' && route.status) {
      return Promise.resolve({ ok: false, status: route.status, json: async () => ({}) });
    }
    return Promise.resolve(response(route));
  };
  const window = {
    document: { baseURI: BASE },
    localStorage: storage,
    ARKMAP_GUIDE_TIMEOUT_MS: timeout,
    ARKMAP_GUIDE_OPTIONAL_GRACE_MS: grace,
  };
  const run = new Function(
    'window', 'document', 'localStorage', 'fetch', 'URL', 'AbortController', 'setTimeout', 'clearTimeout',
    GUIDE_DATA
  );
  run(window, window.document, storage, fetchImpl, URL, AbortController, setTimeout, clearTimeout);
  return { ArkData: window.ArkData, requests, storage };
}

function cityPackage(version = VERSION, stores = [], observations = []) {
  return {
    city: 'shanghai',
    city_name: '上海',
    version,
    generated_at: '2026-12-30T00:00:00Z',
    updated_at: '2026-12-29T06:00:00Z',
    store_count: stores.length,
    observation_count: observations.length,
    stores,
    observations,
  };
}

function catalogFor(version = VERSION, boxes = REAL_CATALOG.boxes) {
  return { version, generated_at: '2026-12-30T00:00:00Z', boxes: clone(boxes) };
}

const SAMPLE_BOXES = [
  { id: 'box-pass-52', box_no: '52.0', name: '明日方舟 盲盒亚克力挂件-通行认证52.0', series: '通行认证', product_type: 'pass', status: 'on_sale' },
  { id: 'box-pass-54', box_no: '54.0', name: '明日方舟 盲盒亚克力挂件-通行认证54.0（怪奇梦魇系列）', series: '通行认证', product_type: 'pass', status: 'on_sale' },
];

test('盒号目录数据层：严格同源版本校验，通过 ArkData.catalog 读取受控目录', async () => {
  const { ArkData, requests } = loadGuide({
    national: {
      'index.json': { version: VERSION, cities: [{ id: 'shanghai', name: '上海', prefix: 'sh', bounds: [120.8, 30.6, 122.2, 31.9], target: 100, count: 0 }] },
      'catalog/boxes.json': catalogFor(VERSION, SAMPLE_BOXES),
    },
  });
  const data = await ArkData.load({ city: 'shanghai' });
  assert.deepEqual(data.boxes, [], '空城首屏不预取目录');
  const boxes = await ArkData.catalog(data);
  assert.deepEqual(boxes.map((b) => b.box_no), ['52.0', '54.0']);
  assert.ok(requests.includes('national:catalog/boxes.json'));
  assert.ok(requests.every((r) => r.startsWith('national:')), '目录只走同源相对路径');
  assert.ok(!requests.some((r) => r.includes('cities/shanghai.json')), '目录展示不预取其他城市包');
});

test('盒号目录数据层：已随城市返回的目录不重复请求，旧版本目录拒绝混用', async () => {
  const storage = makeStorage();
  const version = REAL_CITY.version;
  const online = loadGuide({
    national: {
      'index.json': { version, cities: [{ id: 'shanghai', name: '上海', prefix: 'sh', bounds: [120.8, 30.6, 122.2, 31.9], target: 100, count: 0 }] },
      'catalog/boxes.json': catalogFor(version, SAMPLE_BOXES),
    },
  });
  const data = await online.ArkData.load({ city: 'shanghai' });
  const before = online.requests.filter((r) => r === 'national:catalog/boxes.json').length;
  const first = await online.ArkData.catalog(data);
  assert.equal(first.length, 2);
  const afterFirst = online.requests.filter((r) => r === 'national:catalog/boxes.json').length;
  assert.equal(afterFirst, before + 1);
  const second = await online.ArkData.catalog(data);
  assert.equal(second.length, 2);
  assert.equal(online.requests.filter((r) => r === 'national:catalog/boxes.json').length, afterFirst, '同版本已读取应命中内存缓存');

  const wrong = loadGuide({
    national: {
      'index.json': { version: VERSION, cities: [{ id: 'shanghai', name: '上海', prefix: 'sh', bounds: [120.8, 30.6, 122.2, 31.9], target: 100, count: 0 }] },
      'catalog/boxes.json': catalogFor('1999.01.01-deadbeef', SAMPLE_BOXES),
    },
  });
  const d2 = await wrong.ArkData.load({ city: 'shanghai' });
  await assert.rejects(wrong.ArkData.catalog(d2), /版本/);
  assert.ok(storage, 'storage unused ok');
});

test('盒号目录数据层：上海旧渠道回退目录，断网时拒绝且不伪造盒号', async () => {
  const legacy = loadGuide({
    legacy: {
      'cities/shanghai.json': REAL_CITY,
      'catalog/boxes.json': { ...REAL_CATALOG, version: REAL_CITY.version },
    },
  });
  const data = await legacy.ArkData.load();
  assert.equal(data.boxes.length, REAL_CATALOG.boxes.length);
  const boxes = await legacy.ArkData.catalog(data);
  assert.equal(boxes.length, REAL_CATALOG.boxes.length);

  const offline = loadGuide({});
  const noData = { version: VERSION, boxes: [] };
  await assert.rejects(offline.ArkData.catalog(noData));
});

test('盒号检索：按名称、盒号、系列别名匹配，未知盒号返回空，不硬编码真实盒号', async () => {
  const { ArkData } = loadGuide({});
  const boxes = clone(SAMPLE_BOXES);
  assert.deepEqual(ArkData.searchBoxes(boxes, '54.0').map((b) => b.id), ['box-pass-54']);
  assert.deepEqual(ArkData.searchBoxes(boxes, '盒号 52').map((b) => b.id), ['box-pass-52']);
  assert.deepEqual(ArkData.searchBoxes(boxes, '怪奇梦魇').map((b) => b.id), ['box-pass-54']);
  assert.deepEqual(ArkData.searchBoxes(boxes, '通行证').map((b) => b.id), ['box-pass-52', 'box-pass-54']);
  assert.deepEqual(ArkData.searchBoxes(boxes, '通行认证 52').map((b) => b.id), ['box-pass-52']);
  assert.deepEqual(ArkData.searchBoxes(boxes, '99.0'), [], '未知盒号不得匹配或杜撰');
  assert.deepEqual(ArkData.searchBoxes(boxes, '').length, 2);
  assert.deepEqual(ArkData.searchBoxes([], '54.0'), []);
  assert.equal(ArkData.isBoxQuery('54.0'), true);
  assert.equal(ArkData.isBoxQuery('盒号 52'), true);
  assert.equal(ArkData.isBoxQuery('三月兽'), false);

  // 真实盒号不得复制进 JS 源码，必须来自受控同源目录。
  for (const box of REAL_CATALOG.boxes) {
    assert.ok(!GUIDE_DATA.includes(box.box_no), `guide-data.js 不应硬编码盒号 ${box.box_no}`);
    assert.ok(!GUIDE_JS.includes(box.box_no), `guide.js 不应硬编码盒号 ${box.box_no}`);
    assert.ok(!HTML.includes(box.box_no), `index.html 不应硬编码盒号 ${box.box_no}`);
  }
  assert.ok(!/fetch\(/.test(GUIDE_JS), '页面脚本不得绕过数据层直接请求');
  assert.ok(!/sessionStorage/.test(GUIDE_JS), '目录页不新增本机持久化');
});

test('盒号组合查询：门店搜索在目录商品名命中时回查盒号记录，未知组合不杜撰', async () => {
  const { ArkData } = loadGuide({});
  const stores = [
    { id: 'store-sh-001', name: '测试店A', city: 'shanghai', mall: '测试商场', floor: '1F', address: '上海市某区某路1号', latitude: 31.23, longitude: 121.48, box_ids: ['box-pass-54'] },
    { id: 'store-sh-002', name: '测试店B', city: 'shanghai', mall: '测试商场', floor: '1F', address: '上海市某区某路2号', latitude: 31.24, longitude: 121.49, box_ids: ['box-pass-52'] },
  ];
  const data = { version: VERSION, stores, observations: [], boxes: clone(SAMPLE_BOXES) };
  assert.deepEqual(ArkData.search(data, '54.0 怪奇').map((s) => s.id), ['store-sh-001']);
  assert.deepEqual(ArkData.search(data, '盒号 54 怪奇').map((s) => s.id), ['store-sh-001']);
  assert.deepEqual(ArkData.search(data, '54.0 不存在系列'), []);
  assert.deepEqual(ArkData.search(data, '52.0 怪奇'), [], '其他盒号不得被组合词误命中');
});

test('盒号目录 UI 契约：单步入口、返回/清空、无分店说明与投稿/切换范围入口', () => {
  for (const id of [
    'box-catalog-toggle',
    'box-catalog-panel',
    'box-catalog-scope',
    'box-catalog-q',
    'box-catalog-clear',
    'box-catalog-back',
    'box-catalog-status',
    'box-catalog-empty',
    'box-catalog-empty-title',
    'box-catalog-empty-sub',
    'box-catalog-clear-empty',
    'box-catalog-contribute',
    'box-catalog-list',
  ]) {
    assert.match(HTML, new RegExp(`id="${id}"`), `缺少控件 ${id}`);
  }
  assert.match(HTML, /id="box-catalog-panel"[^>]*hidden/);
  assert.match(HTML, /id="box-catalog-toggle"[\s\S]*?aria-expanded="false"[\s\S]*?aria-controls="box-catalog-panel"/);
  assert.match(GUIDE_JS, /已收录该盒号，暂无/);
  assert.match(GUIDE_JS, /盒号目录暂无此号/);
  assert.match(GUIDE_JS, /全部门店 · 记录不代表实时库存/);
  assert.match(GUIDE_JS, /家有记录/);
  assert.ok(!/有据门店/.test(GUIDE_JS), '不得使用“有据门店”');
  assert.ok(!/有据门店/.test(HTML), '不得使用“有据门店”');
  assert.ok(!/box-catalog-title/.test(HTML), '目录不应重复标题');
  assert.match(GUIDE_JS, /state\.filtered\.length \+ ' \/ ' \+ total \+ ' 家'/);
  assert.match(GUIDE_JS, /aria-label/);
  assert.match(GUIDE_JS, /appEl\.classList\.toggle\('catalog-open'/);
  assert.match(CSS, /\.app\.catalog-open \.search-row/);
  assert.match(GUIDE_JS, /empty-box-catalog/);
  assert.match(GUIDE_JS, /isExactBoxQuery/);
  assert.ok(!/versionText/.test(GUIDE_JS), '范围说明不显示版本 hash');
  assert.ok(!/盒号目录<\/h2>/.test(HTML), '目录不应重复标题');
  assert.match(GUIDE_JS, /contributeUrl\(totalStores === 0 \? 'new-store' : 'observation'/);
  assert.match(GUIDE_JS, /box-catalog-switch-city/);
  assert.match(GUIDE_JS, /closeBoxCatalog\(true\)/, 'Esc/返回应恢复焦点');
  assert.match(GUIDE_JS, /event\.key !== 'Escape'[\s\S]*?state\.boxCatalog\.open/);
  assert.ok(!/innerHTML|outerHTML|insertAdjacentHTML|document\.write/.test(GUIDE_JS), '不得拼接 HTML');
  assert.ok(!/innerHTML|outerHTML|insertAdjacentHTML|document\.write/.test(GUIDE_DATA), '数据层不得拼接 HTML');
  assert.ok(!/https?:\/\//.test(GUIDE_DATA), '数据层不得引入外部地址');
  assert.ok(!/https?:\/\/|@import|url\(/.test(CSS), '样式不得引用外部资源');
  assert.match(CSS, /\.box-catalog-panel[\s\S]*?min-width:\s*0/);
  assert.match(CSS, /\.box-catalog-item:focus-visible/);
  assert.match(CSS, /overflow-wrap:\s*anywhere/);
  // 入口位于现有列表头，不新增常驻高度；主列表计数不省略。
  assert.match(HTML, /id="box-catalog-toggle"[\s\S]*?id="reset-filters"/);
  assert.ok(!/\.result-count\s*\{[^}]*text-overflow:\s*ellipsis/.test(CSS), '主列表计数不得省略');
  assert.match(GUIDE_JS, /setCatalogMode\(false\)/);
});

test('盒号目录回归：旧通道回退加载的数据按真实来源读取旧通道目录，不与全国版本混用', async () => {
  const WEB_VERSION = '2026.12.30-web00001';
  const LEGACY_VERSION = '2026.12.30-legacy01';
  const legacyCity = cityPackage(LEGACY_VERSION, [], []);
  const { ArkData, requests } = loadGuide({
    national: { 'catalog/boxes.json': catalogFor(WEB_VERSION, SAMPLE_BOXES) },
    legacy: {
      'cities/shanghai.json': legacyCity,
      'catalog/boxes.json': catalogFor(LEGACY_VERSION, SAMPLE_BOXES),
    },
  });
  const data = await ArkData.load({ city: 'shanghai' });
  assert.equal(data.version, LEGACY_VERSION);
  // 首屏目录被阻断（离线/失败）后重开：走真实加载来源的旧通道目录，且版本必须一致。
  assert.equal(data.channel, 'legacy');
  const boxes = await ArkData.catalog({ version: data.version, boxes: [], cityId: data.cityId, channel: data.channel });
  assert.deepEqual(boxes.map((b) => b.box_no), ['52.0', '54.0']);
  assert.ok(requests.includes('legacy:catalog/boxes.json'));
  assert.ok(!requests.some((r) => r === 'national:catalog/boxes.json'), '旧通道数据不得请求全国目录');

  const wrong = loadGuide({
    national: { 'catalog/boxes.json': catalogFor(WEB_VERSION, SAMPLE_BOXES) },
    legacy: { 'cities/shanghai.json': legacyCity, 'catalog/boxes.json': catalogFor(WEB_VERSION, SAMPLE_BOXES) },
  });
  const data2 = await wrong.ArkData.load({ city: 'shanghai' });
  await assert.rejects(wrong.ArkData.catalog({ version: data2.version, boxes: [], cityId: data2.cityId, channel: data2.channel }), /版本/);
});

test('盒号目录回归：缓存按版本与通道隔离，并发请求去重，失败后可重试', async () => {
  const national = {
    'index.json': { version: VERSION, cities: [{ id: 'beijing', name: '北京', prefix: 'bj', bounds: [115, 39, 117, 41], target: 100, count: 0 }] },
    'catalog/boxes.json': { status: 503 },
  };
  const { ArkData, requests } = loadGuide({ national });
  const data = await ArkData.load({ city: 'beijing' });
  await assert.rejects(ArkData.catalog(data));
  national['catalog/boxes.json'] = catalogFor(VERSION, SAMPLE_BOXES);
  const [a, b] = await Promise.all([ArkData.catalog(data), ArkData.catalog(data)]);
  assert.equal(a.length, 2);
  assert.equal(b.length, 2);
  assert.equal(requests.filter((r) => r === 'national:catalog/boxes.json').length, 2, '失败一次 + 并发两次合并为一次');
  await ArkData.catalog(data);
  assert.equal(requests.filter((r) => r === 'national:catalog/boxes.json').length, 2, '同版本同通道命中缓存');

  // 缓存按通道隔离：同版本不同通道不得复用缓存
  const mixed = loadGuide({
    national: { 'catalog/boxes.json': { status: 503 } },
    legacy: { 'catalog/boxes.json': catalogFor(VERSION, [SAMPLE_BOXES[0]]) },
  });
  const dN = { version: VERSION, boxes: [], cityId: 'beijing', channel: 'national' };
  const dL = { version: VERSION, boxes: [], cityId: 'shanghai', channel: 'legacy' };
  await assert.rejects(mixed.ArkData.catalog(dN));
  const legacyBoxes = await mixed.ArkData.catalog(dL);
  assert.deepEqual(legacyBoxes.map((x) => x.id), ['box-pass-52']);
  assert.ok(mixed.requests.includes('legacy:catalog/boxes.json'));
  const badVer = loadGuide({ legacy: { 'catalog/boxes.json': catalogFor('2026.12.31-other000', SAMPLE_BOXES) } });
  await assert.rejects(badVer.ArkData.catalog(dL), /版本/);
});

test('全国搜索空结果：盒号目录提示控件与列表入口存在，且先生成通用空态', () => {
  for (const id of ['national-empty', 'national-empty-title', 'national-empty-sub', 'national-empty-box-catalog']) {
    assert.match(HTML, new RegExp(`id="${id}"`), `缺少全国空结果控件 ${id}`);
  }
  assert.match(HTML, /id="national-empty"[^>]*hidden/);
  assert.match(GUIDE_JS, /renderNationalEmptyBox/);
  assert.match(GUIDE_JS, /当前已查城市暂无关联门店/);
  assert.match(GUIDE_JS, /盒号目录暂无此号/);
  assert.match(GUIDE_JS, /未找到同时满足这些条件的已收录盒号/);
  assert.match(GUIDE_JS, /data-catalog-query/);
  assert.match(GUIDE_JS, /ns\.failed\.length \? '已成功读取的城市' : '各城市'/);
  assert.ok(!/innerHTML|outerHTML|insertAdjacentHTML|document\.write/.test(GUIDE_JS));
  // 目录打开不再关闭全国搜索，关闭后可恢复全国结果
  var openBlock = GUIDE_JS.split('function openBoxCatalog')[1].split('function isCatalogLikeQuery')[0];
  assert.ok(!/setNationalActive\(false\)/.test(openBlock), '打开目录不应清掉全国查询');
  assert.match(GUIDE_JS, /bc\.opener/, '记录打开来源用于焦点恢复');
});

test('全国搜索：同版本目录商品名检索可命中，组合条件未满足与未收录区分', async () => {
  const { ArkData, requests } = loadGuide({
    national: { 'catalog/boxes.json': catalogFor(VERSION, SAMPLE_BOXES) },
  });
  const data = { version: VERSION, stores: [], observations: [], boxes: clone(SAMPLE_BOXES), cityId: 'shanghai', channel: 'national' };
  assert.deepEqual(ArkData.searchBoxes(data.boxes, '54.0 怪奇').map((b) => b.id), ['box-pass-54']);
  assert.deepEqual(ArkData.searchBoxes(data.boxes, '52.0').map((b) => b.id), ['box-pass-52']);
  assert.deepEqual(ArkData.searchBoxes(data.boxes, '99.0'), []);
  assert.deepEqual(ArkData.searchBoxes(data.boxes, '52.0 怪奇'), []);
  assert.equal(ArkData.isBoxQuery('2026年'), false);
  assert.equal(ArkData.isBoxQuery('99.0'), true);
  assert.deepEqual(requests, [], '目录已随数据提供时不应额外请求');
});

test('盒号目录回归：非盒号数字查询不提示“暂无此号”，目录打开隐藏旧计数且筛选/导览不覆盖', async () => {
  const { ArkData } = loadGuide({});
  assert.equal(ArkData.isBoxQuery('2026年'), false);
  assert.equal(ArkData.isBoxQuery('99.0'), true);
  assert.equal(ArkData.isBoxQuery('盒号 52'), true);
  assert.equal(ArkData.isBoxQuery('怪奇'), false);
  assert.match(GUIDE_JS, /catalogHiddenNodes\(\)\.forEach/, '打开目录需隐藏旧计数/操作');
  assert.match(GUIDE_JS, /if \(state\.boxCatalog\.open\) return;/, '目录打开时导览等操作不得覆盖');
  assert.match(GUIDE_JS, /emptyBoxCatalog\.getAttribute\('data-catalog-query'\)/, '空结果入口应带入检索词');
});
