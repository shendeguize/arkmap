import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { createWxMock, flush, loadPage } from './helpers/miniprogram-harness.mjs';
import { expectedBrandStoreIds, baselineBrandStoreIds } from './helpers/brand-store-fixtures.mjs';

const require = createRequire(import.meta.url);
const national = require('../miniprogram/utils/national.js');
const scope = require('../miniprogram/utils/record-scope.js');

function previewMock() {
  const mock = createWxMock({});
  mock.wx.getDeviceInfo = () => ({ platform: 'devtools' });
  return mock;
}

async function loadSearch(city, scopeName, query, mode = 'store') {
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

function ids(page) {
  return page.data.stores.map((s) => s.id);
}

function sortedIds(page) {
  return ids(page).sort();
}

test('品牌别名全国同集：Sanrio/三丽鸥、Pokémon/宝可梦、animate/安利美特', async () => {
  const sanrioExpected = expectedBrandStoreIds('sanrio');
  for (const id of baselineBrandStoreIds('sanrio')) assert.ok(sanrioExpected.includes(id), '既有三丽鸥基准门店保留: ' + id);
  const sanrio = await loadSearch('shanghai', 'national', '三丽鸥');
  assert.deepEqual(sortedIds(sanrio.page), sanrioExpected);
  for (const q of ['Sanrio', 'ＳＡＮＲＩＯ', 'sanrio']) {
    const loaded = await loadSearch('shanghai', 'national', q);
    assert.deepEqual(sortedIds(loaded.page), sortedIds(sanrio.page), q + ' 与 三丽鸥 同集');
    assert.deepEqual(sortedIds(loaded.page), sanrioExpected, q + ' 与独立期望集一致');
  }
  assert.ok(sanrio.page.data.stores.every((s) => /三丽鸥|sanrio/i.test(s.name)), '只命中明确三丽鸥店名');

  const pokemonExpected = expectedBrandStoreIds('pokemon');
  for (const id of baselineBrandStoreIds('pokemon')) assert.ok(pokemonExpected.includes(id), '既有宝可梦基准门店保留: ' + id);
  const pokemon = await loadSearch('shanghai', 'national', '宝可梦');
  assert.deepEqual(sortedIds(pokemon.page), pokemonExpected);
  for (const q of ['Pokémon', 'Pokemon', 'ＰＯＫＥＭＯＮ', 'pokemon']) {
    const loaded = await loadSearch('shanghai', 'national', q);
    assert.deepEqual(sortedIds(loaded.page), sortedIds(pokemon.page), q + ' 与 宝可梦 同集');
    assert.deepEqual(sortedIds(loaded.page), pokemonExpected, q + ' 与独立期望集一致');
  }
  assert.ok(pokemon.page.data.stores.every((s) => /宝可梦/.test(s.name)), '只命中明确宝可梦店名');

  const animateExpected = expectedBrandStoreIds('animate');
  for (const id of baselineBrandStoreIds('animate')) assert.ok(animateExpected.includes(id), '既有 animate 基准门店保留: ' + id);
  const animate = await loadSearch('shanghai', 'national', 'animate');
  assert.deepEqual(sortedIds(animate.page), animateExpected);
  for (const q of ['Animate', 'ＡＮＩＭＡＴＥ', '安利美特']) {
    const loaded = await loadSearch('shanghai', 'national', q);
    assert.deepEqual(sortedIds(loaded.page), sortedIds(animate.page), q + ' 与 animate 同集');
    assert.deepEqual(sortedIds(loaded.page), animateExpected, q + ' 与独立期望集一致');
  }
  assert.ok(animate.page.data.stores.every((s) => /animate/i.test(s.name)), '只命中明确 animate 店名');
});

test('全角盒号与 AKIBA GO 保持，540 不误匹配 54.0', async () => {
  const base = await loadSearch('shanghai', 'national', '54.0 怪奇');
  assert.deepEqual(sortedIds(base.page), ['store-sh-051', 'store-sh-054']);
  const full = await loadSearch('shanghai', 'national', '５４．０　怪奇');
  assert.deepEqual(sortedIds(full.page), sortedIds(base.page));
  const no540 = await loadSearch('shanghai', 'national', '540');
  assert.deepEqual(no540.page.data.stores, [], '540 不误匹配 54.0');
  const no540Combo = await loadSearch('shanghai', 'national', '540 怪奇');
  assert.deepEqual(no540Combo.page.data.stores, []);

  const akibaExpected = expectedBrandStoreIds('akiba');
  for (const id of baselineBrandStoreIds('akiba')) assert.ok(akibaExpected.includes(id), '既有 AKIBA GO 基准门店保留: ' + id);
  const akiba = await loadSearch('shanghai', 'national', 'AKIBA GO');
  assert.deepEqual(sortedIds(akiba.page), akibaExpected);
  for (const q of ['ＡＫＩＢＡ　ＧＯ', 'akibago']) {
    const loaded = await loadSearch('shanghai', 'national', q);
    assert.deepEqual(sortedIds(loaded.page), sortedIds(akiba.page), q + ' 同集');
  }
});

test('本城与全国范围尊重原城市，北京 Sanrio/三丽鸥 组合同集', async () => {
  const shExpected = expectedBrandStoreIds('sanrio', { city: 'shanghai' });
  const shCity = await loadSearch('shanghai', 'city', 'Sanrio');
  assert.deepEqual(sortedIds(shCity.page), shExpected, '上海本城 Sanrio 与独立期望集一致');
  assert.ok(ids(shCity.page).every((id) => id.startsWith('store-sh-')));
  const bjExpected = expectedBrandStoreIds('sanrio', { city: 'beijing' });
  const bjBaseline = baselineBrandStoreIds('sanrio', { city: 'beijing' });
  for (const id of bjBaseline) assert.ok(bjExpected.includes(id), '既有北京三丽鸥基准门店保留: ' + id);
  const bjCity = await loadSearch('beijing', 'city', 'Sanrio');
  assert.deepEqual(sortedIds(bjCity.page), bjExpected, '北京本城 Sanrio 与独立期望集一致');
  assert.ok(ids(bjCity.page).every((id) => id.startsWith('store-bj-')));
  const bjOther = await loadSearch('beijing', 'city', '三丽鸥');
  assert.deepEqual(sortedIds(bjOther.page), sortedIds(bjCity.page));

  const bjNational = await loadSearch('shanghai', 'national', 'Sanrio 北京');
  assert.deepEqual(sortedIds(bjNational.page), bjExpected, '全国 Sanrio 北京 与独立期望集一致');
  const bjNationalCn = await loadSearch('shanghai', 'national', '北京 三丽鸥');
  assert.deepEqual(sortedIds(bjNationalCn.page), bjExpected, '全国 北京 三丽鸥 与独立期望集一致');
  assert.deepEqual(sortedIds(bjNational.page), sortedIds(bjNationalCn.page));
  assert.ok(ids(bjNational.page).every((id) => id.startsWith('store-bj-')));

  const gzExpected = expectedBrandStoreIds('sanrio', { city: 'guangzhou' });
  const emptyCity = await loadSearch('guangzhou', 'city', 'Sanrio');
  assert.deepEqual(sortedIds(emptyCity.page), gzExpected, '广州本城 Sanrio 与独立期望集一致（不跨城）');
  assert.ok(ids(emptyCity.page).every((id) => id.startsWith('store-gz-')));
});

test('品牌别名不误匹配地点、目击正文与其他品牌', () => {
  const stores = [
    {
      id: 'store-sh-901',
      name: '普通动漫店',
      mall: '三丽鸥广场',
      address: '上海市三丽鸥路1号',
      city: 'shanghai',
      product_types: [],
      box_ids: [],
    },
    {
      id: 'store-sh-902',
      name: 'Sanrio 咖啡店',
      mall: '测试商场',
      address: '上海市测试路2号',
      city: 'shanghai',
      product_types: [],
      box_ids: [],
    },
    {
      id: 'store-sh-903',
      name: '宝可梦卡牌店',
      mall: '测试商场',
      address: '上海市测试路3号',
      city: 'shanghai',
      product_types: [],
      box_ids: [],
    },
  ];
  const observations = [
    {
      id: 'obs-sh-901',
      store_id: 'store-sh-903',
      observed_at: '2026-12-01',
      source_type: 'official_account',
      text: 'Sanrio 三丽鸥 安利美特 animate 联名',
      box_ids: [],
    },
  ];
  assert.deepEqual(
    scope.searchStores(stores, [], observations, 'Sanrio').map((s) => s.id),
    ['store-sh-902'],
    'Sanrio 只命中明确店名，不按地址里的三丽鸥或目击正文里的 Sanrio 派生'
  );
  assert.deepEqual(
    scope.searchStores(stores, [], observations, '安利美特').map((s) => s.id),
    [],
    '安利美特 不因目击正文命中其他品牌门店'
  );
  assert.deepEqual(
    scope.searchStores(stores, [], observations, 'Pokémon').map((s) => s.id),
    ['store-sh-903'],
    'Pokémon 只命中宝可梦店名，不命中三丽鸥店'
  );
  const realStores = national.allStores();
  const sanrioHits = scope.searchStores(realStores, [], [], 'Sanrio');
  assert.ok(!sanrioHits.some((s) => /宝可梦|animate/i.test(s.name)), 'Sanrio 不串其他品牌');
  const pokemonHits = scope.searchStores(realStores, [], [], 'Pokemon');
  assert.ok(!pokemonHits.some((s) => /三丽鸥|sanrio|animate/i.test(s.name)), 'Pokemon 不串其他品牌');
  const animateHits = scope.searchStores(realStores, [], [], '安利美特');
  assert.ok(!animateHits.some((s) => /三丽鸥|sanrio|宝可梦/i.test(s.name)), '安利美特 不串其他品牌');
});

test('真实数量与无空格城市品牌组合等同分词且不改原 query', async () => {
  const realStores = national.allStores();
  const boxes = national.boxes();
  const search = (q) => scope.searchStores(realStores, boxes, [], q);
  const sorted = (rows) => rows.map((s) => s.id).sort();

  const sanrioExpected = expectedBrandStoreIds('sanrio');
  const sanrio = search('三丽鸥');
  assert.deepEqual(sorted(sanrio), sanrioExpected, '三丽鸥全国与独立期望集一致');
  const bjSanrioExpected = expectedBrandStoreIds('sanrio', { city: 'beijing' });
  const sanrioSpaced = search('Sanrio 北京');
  assert.deepEqual(sorted(sanrioSpaced), bjSanrioExpected, 'Sanrio 北京 与独立期望集一致');
  for (const q of ['北京Sanrio', 'Sanrio北京', '北京三丽鸥', '北京市Sanrio', '三丽鸥北京市']) {
    const rows = search(q);
    assert.deepEqual(sorted(rows), bjSanrioExpected, q + ' 北京 与独立期望集一致');
    assert.deepEqual(sorted(rows), sorted(sanrioSpaced), q + ' 与 Sanrio 北京 同集');
    assert.ok(rows.every((s) => s.city === 'beijing'), q + ' 仅北京门店');
    assert.deepEqual(scope.queryCityIds(q), ['beijing'], q + ' 城市识别为北京');
  }

  const pokemonExpected = expectedBrandStoreIds('pokemon');
  const pokemon = search('宝可梦');
  assert.deepEqual(sorted(pokemon), pokemonExpected, '宝可梦全国与独立期望集一致');
  const shPokemonExpected = expectedBrandStoreIds('pokemon', { city: 'shanghai' });
  const pokemonSpaced = search('宝可梦 上海');
  assert.deepEqual(sorted(pokemonSpaced), shPokemonExpected, '宝可梦 上海 与独立期望集一致');
  for (const q of ['宝可梦上海', '上海宝可梦', 'Pokémon上海', 'Pokemon上海', '上海Pokémon']) {
    const rows = search(q);
    assert.deepEqual(sorted(rows), shPokemonExpected, q + ' 上海 与独立期望集一致');
    assert.deepEqual(sorted(rows), sorted(pokemonSpaced), q + ' 与 宝可梦 上海 同集');
    assert.ok(rows.every((s) => s.city === 'shanghai'), q + ' 仅上海门店');
    assert.deepEqual(scope.queryCityIds(q), ['shanghai'], q + ' 城市识别为上海');
  }

  const animateExpected = expectedBrandStoreIds('animate');
  const animate = search('安利美特');
  assert.deepEqual(sorted(animate), animateExpected, '安利美特全国与独立期望集一致');
  const gzAnimateExpected = expectedBrandStoreIds('animate', { city: 'guangzhou' });
  assert.ok(gzAnimateExpected.includes('store-gz-014'), '广州 animate 基准门店保留');
  const animateSpaced = search('安利美特 广州');
  assert.deepEqual(sorted(animateSpaced), gzAnimateExpected, '安利美特 广州 与独立期望集一致');
  for (const q of ['安利美特广州', '广州安利美特', 'animate广州', '广州animate']) {
    const rows = search(q);
    assert.deepEqual(sorted(rows), gzAnimateExpected, q + ' 广州 与独立期望集一致');
    assert.deepEqual(sorted(rows), sorted(animateSpaced), q + ' 与 安利美特 广州 同集');
    assert.equal(rows[0].city, 'guangzhou', q + ' 仅广州门店');
    assert.deepEqual(scope.queryCityIds(q), ['guangzhou'], q + ' 城市识别为广州');
  }

  const akibaExpected = expectedBrandStoreIds('akiba');
  const akiba = search('AKIBA GO');
  assert.deepEqual(sorted(akiba), akibaExpected, 'AKIBA GO 全国与独立期望集一致');
  const shAkibaExpected = expectedBrandStoreIds('akiba', { city: 'shanghai' });
  const akibaSpaced = search('上海 AKIBA GO');
  assert.deepEqual(sorted(akibaSpaced), shAkibaExpected, '上海 AKIBA GO 与独立期望集一致');
  for (const q of ['上海AKIBA GO', 'AKIBA GO上海', '上海AKIBAGO', 'AKIBA GO 上海']) {
    const rows = search(q);
    assert.deepEqual(sorted(rows), shAkibaExpected, q + ' 上海 与独立期望集一致');
    assert.deepEqual(sorted(rows), sorted(akibaSpaced), q + ' 与 上海 AKIBA GO 同集');
    assert.ok(rows.every((s) => s.city === 'shanghai'), q + ' 仅上海门店');
    assert.deepEqual(scope.queryCityIds(q), ['shanghai'], q + ' 城市识别为上海');
  }

  const expected = await loadSearch('shanghai', 'national', '北京Sanrio');
  assert.equal(expected.page.data.query, '北京Sanrio', '页面保留原始无空格查询串');
  assert.deepEqual(sortedIds(expected.page), bjSanrioExpected);
  assert.ok(ids(expected.page).every((id) => id.startsWith('store-bj-')));

  const cityOut = await loadSearch('shanghai', 'city', '北京Sanrio');
  assert.equal(cityOut.page.data.stores.length, 0, '本城范围不被无空格城市词绕过');
  const cityIn = await loadSearch('beijing', 'city', '北京Sanrio');
  assert.deepEqual(sortedIds(cityIn.page), bjSanrioExpected, '北京本城可命中北京Sanrio 与独立期望集一致');
  assert.ok(ids(cityIn.page).every((id) => id.startsWith('store-bj-')));
});

test('品牌字母数字边界、店名限定与 AKIBA GO 多词品牌', () => {
  const stores = [
    {
      id: 'store-sh-911',
      name: '普通动漫店',
      mall: '三丽鸥广场 AKIBA GO 专门店',
      address: '上海市三丽鸥路1号 AKIBA GO 2F',
      city: 'shanghai',
      city_name: '上海',
      product_types: [],
      box_ids: [],
    },
    {
      id: 'store-sh-912',
      name: 'Animated 动漫店',
      mall: '测试商场',
      address: '上海市测试路12号',
      city: 'shanghai',
      city_name: '上海',
      product_types: [],
      box_ids: [],
    },
    {
      id: 'store-sh-913',
      name: 'Sanrio2号店',
      mall: '测试商场',
      address: '上海市测试路13号',
      city: 'shanghai',
      city_name: '上海',
      product_types: [],
      box_ids: [],
    },
    {
      id: 'store-sh-914',
      name: 'xSanrio 店',
      mall: '测试商场',
      address: '上海市测试路14号',
      city: 'shanghai',
      city_name: '上海',
      product_types: [],
      box_ids: [],
    },
    {
      id: 'store-sh-915',
      name: '三丽鸥 咖啡店',
      mall: '测试商场',
      address: '上海市测试路15号',
      city: 'shanghai',
      city_name: '上海',
      product_types: [],
      box_ids: [],
    },
    {
      id: 'store-sh-916',
      name: 'AKIBA GO 五角场店',
      mall: '测试商场',
      address: '上海市测试路16号',
      city: 'shanghai',
      city_name: '上海',
      product_types: [],
      box_ids: [],
    },
    {
      id: 'store-sh-917',
      name: 'AKIBA 商店',
      mall: '测试商场',
      address: '上海市测试路17号',
      city: 'shanghai',
      city_name: '上海',
      product_types: [],
      box_ids: [],
    },
    {
      id: 'store-gz-918',
      name: 'animate 广州店',
      mall: '测试商场',
      address: '广州市测试路18号',
      city: 'guangzhou',
      city_name: '广州',
      product_types: [],
      box_ids: [],
    },
  ];
  const observations = [
    {
      id: 'obs-sh-911',
      store_id: 'store-sh-911',
      observed_at: '2026-12-01',
      source_type: 'official_account',
      text: 'Sanrio 三丽鸥 Pokémon 宝可梦 animate 安利美特 AKIBA GO akibago',
      box_ids: [],
    },
    {
      id: 'obs-sh-912',
      store_id: 'store-sh-912',
      observed_at: '2026-12-01',
      source_type: 'official_account',
      text: 'Pokémon 宝可梦 三丽鸥 Sanrio animate 安利美特 AKIBA GO',
      box_ids: [],
    },
  ];
  const search = (q) => scope.searchStores(stores, [], observations, q).map((s) => s.id);

  assert.deepEqual(search('Sanrio'), ['store-sh-915'], 'Sanrio 仅整词命中店名，排除普通店与数字/字母粘连店名');
  assert.deepEqual(search('三丽鸥'), ['store-sh-915']);
  assert.deepEqual(search('Pokémon'), [], 'Pokémon 不按商场/地址/目击正文命中普通店');
  assert.deepEqual(search('宝可梦'), []);
  assert.deepEqual(search('animate'), ['store-gz-918'], 'animate 不匹配 Animated，也不按目击正文命中普通店');
  assert.deepEqual(search('Animate'), ['store-gz-918']);
  assert.deepEqual(search('安利美特'), ['store-gz-918']);
  assert.deepEqual(search('AKIBA GO'), ['store-sh-916'], 'AKIBA GO 多词品牌整体匹配，命中完整品牌店');
  assert.deepEqual(search('akibago'), ['store-sh-916']);
  assert.deepEqual(search('AKIBA GO 上海'), ['store-sh-916']);
  assert.deepEqual(search('上海AKIBA GO'), ['store-sh-916']);
  assert.deepEqual(
    search('Animated'),
    ['store-sh-912'],
    '字面普通词 Animated 仍按原普通检索命中，不被品牌别名扩大或阻断'
  );
});

test('品牌重音折叠仅在品牌范围内生效，不污染其他搜索词', () => {
  const stores = [
    {
      id: 'store-sh-921',
      name: 'Pokémon 上海店',
      city: 'shanghai',
      city_name: '上海',
      product_types: [],
      box_ids: [],
    },
    {
      id: 'store-sh-922',
      name: 'Pokèmon 上海店',
      city: 'shanghai',
      city_name: '上海',
      product_types: [],
      box_ids: [],
    },
    {
      id: 'store-sh-923',
      name: 'Pokêmon 上海店',
      city: 'shanghai',
      city_name: '上海',
      product_types: [],
      box_ids: [],
    },
    {
      id: 'store-sh-924',
      name: 'Pokëmon 上海店',
      city: 'shanghai',
      city_name: '上海',
      product_types: [],
      box_ids: [],
    },
    {
      id: 'store-bj-925',
      name: 'Pokémon 北京店',
      city: 'beijing',
      city_name: '北京',
      product_types: [],
      box_ids: [],
    },
    {
      id: 'store-sh-926',
      name: 'Élan 店',
      city: 'shanghai',
      city_name: '上海',
      product_types: [],
      box_ids: [],
    },
    {
      id: 'store-sh-927',
      name: 'Elan 店',
      city: 'shanghai',
      city_name: '上海',
      product_types: [],
      box_ids: [],
    },
  ];
  const search = (q) => scope.searchStores(stores, [], [], q).map((s) => s.id).sort();

  assert.deepEqual(
    search('Pokémon'),
    ['store-bj-925', 'store-sh-921', 'store-sh-922', 'store-sh-923', 'store-sh-924'],
    '品牌范围折叠 éèêë 含大小写'
  );
  assert.deepEqual(
    search('POKÈMON'),
    ['store-bj-925', 'store-sh-921', 'store-sh-922', 'store-sh-923', 'store-sh-924'],
    '大写重音同样折叠'
  );
  assert.deepEqual(
    search('Pokémon上海'),
    ['store-sh-921', 'store-sh-922', 'store-sh-923', 'store-sh-924'],
    '无空格城市+brand 组合同时折叠重音并过滤城市'
  );
  assert.deepEqual(search('ÉLAN'), ['store-sh-926'], '非品牌词 ÉLAN 不折叠为 ELAN');
  assert.deepEqual(search('élan'), ['store-sh-926'], '非品牌词小写重音不折叠匹配普通 Elan');
  assert.deepEqual(search('elan'), ['store-sh-927'], '普通 ASCII 词只命中普通 Elan 店');
  assert.deepEqual(search('elan 店').includes('store-sh-926'), false, '普通词不因重音折叠串到 Élan 店');
});

test('保留盒号、街道地址普通查询与城市显示名组合', async () => {
  const realStores = national.allStores();
  const boxes = national.boxes();
  const idsOf = (rows) => rows.map((s) => s.id).sort();

  const boxHits = scope.searchStores(realStores, boxes, [], '54.0 怪奇');
  assert.deepEqual(idsOf(boxHits), ['store-sh-051', 'store-sh-054']);
  const fullBoxHits = scope.searchStores(realStores, boxes, [], '５４．０　怪奇');
  assert.deepEqual(idsOf(fullBoxHits), idsOf(boxHits));
  assert.equal(scope.searchStores(realStores, boxes, [], '540').length, 0, '540 不误匹配 54.0');

  const nanjingRoad = scope.searchStores(realStores, boxes, [], '南京东路');
  assert.ok(nanjingRoad.length > 0, '南京东路仍为街道地址查询');
  assert.ok(nanjingRoad.some((s) => s.id === 'store-sh-001'));
  assert.deepEqual(scope.queryCityIds('南京东路'), [], '完整街道名不被拆成城市词');
  assert.deepEqual(idsOf(scope.searchStores(realStores, boxes, [], '北京路')), ['store-gz-011'], '北京路仍按街道查询而非城市过滤');
  assert.deepEqual(scope.queryCityIds('北京路'), [], '北京路不识别为城市北京');

  assert.deepEqual(scope.searchBoxes(boxes, '54.0').map((b) => b.id), ['box-pass-54']);
  assert.deepEqual(scope.searchBoxes(boxes, '54.0 怪奇').map((b) => b.id), ['box-pass-54']);
  assert.equal(scope.singleBoxForQuery(boxes, '上海 54.0')?.id || null, 'box-pass-54');
  assert.equal(scope.singleBoxForQuery(boxes, '52.0')?.id || null, 'box-pass-52');

  const customShops = [
    {
      id: 'store-xc-931',
      name: 'Sanrio 星城店',
      city: 'xingcheng',
      city_name: '星城',
      product_types: [],
      box_ids: [],
    },
    {
      id: 'store-xc-932',
      name: 'Sanrio 其他城店',
      city: 'othercity',
      city_name: '其他城',
      product_types: [],
      box_ids: [],
    },
  ];
  for (const q of ['星城Sanrio', 'Sanrio星城', '星城市Sanrio']) {
    const rows = scope.searchStores(customShops, [], [], q);
    assert.deepEqual(rows.map((s) => s.id), ['store-xc-931'], q + ' 使用记录城市显示名而非硬编码城市表');
  }

  const gzCity = await loadSearch('guangzhou', 'city', '安利美特广州');
  assert.deepEqual(sortedIds(gzCity.page), expectedBrandStoreIds('animate', { city: 'guangzhou' }), '广州本城 安利美特广州 与独立期望集一致');
  assert.ok(ids(gzCity.page).every((id) => id.startsWith('store-gz-')));
  const gzOut = await loadSearch('shanghai', 'city', '安利美特广州');
  assert.equal(gzOut.page.data.stores.length, 0, '上海本城不返回广州组合结果');
});

test('真实搜索页：旧址拼音不误命中 Animated，Animate 与普通拼音保持', async () => {
  for (const q of ['Animated', 'animated', 'ANIMATED', 'Animated 上海', '上海 Animated']) {
    const loaded = await loadSearch('shanghai', 'national', q);
    assert.deepEqual(loaded.page.data.stores, [], q + ' 不应命中 store-sh-049 旧址拼音');
  }
  const animate = await loadSearch('shanghai', 'national', 'Animate');
  assert.deepEqual(sortedIds(animate.page), expectedBrandStoreIds('animate'), 'Animate 仍命中全部 animate 门店');
  assert.ok(ids(animate.page).includes('store-sh-049'), 'Animate 命中 store-sh-049');
  const lowerAnimate = await loadSearch('shanghai', 'national', 'animate');
  assert.deepEqual(sortedIds(lowerAnimate.page), sortedIds(animate.page), 'animate 与 Animate 同集');

  const daxuelu = await loadSearch('shanghai', 'national', 'daxuelu');
  assert.deepEqual(sortedIds(daxuelu.page), ['store-sh-049'], '普通拼音 daxuelu 仍命中旧址门店');
  const cnRoad = await loadSearch('shanghai', 'national', '大学路');
  assert.deepEqual(sortedIds(cnRoad.page), ['store-sh-049'], '中文 大学路 仍命中旧址门店');
});
