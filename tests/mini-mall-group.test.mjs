import test from 'node:test';
import assert from 'node:assert/strict';
import { createWxMock, flush, loadMiniModule, loadPage } from './helpers/miniprogram-harness.mjs';

const floorOrder = loadMiniModule('utils/floor-order.js');
const trips = loadMiniModule('utils/trips.js');
const national = loadMiniModule('utils/national.js');
const mallGroup = loadMiniModule('utils/mall-group.js');

const BASE = 'https://cdn.example.test/arkmap';

function event(dataset) {
  return { currentTarget: { dataset: dataset || {} } };
}

function sortedIds(stores) {
  return stores.map((s) => s.id).sort();
}

function rawStores(city) {
  return national.city(city).cityPkg.stores;
}

async function openNearby(city) {
  const mock = createWxMock({});
  mock.wx.getDeviceInfo = () => ({ platform: 'devtools' });
  const loaded = loadPage('pages/nearby/nearby.js', {
    wxMock: mock,
    config: { dataBaseUrl: BASE, cloudEnv: 'dev-env' },
    appData: { city: city },
  });
  loaded.page.onLoad();
  await flush(3);
  return loaded;
}

async function openTrips(city, route, favorites, tab) {
  const mock = createWxMock({
    storage: {
      'arkmap:trips.v1': JSON.stringify({
        version: 1,
        cities: { [city]: { favorites: favorites || [], route: route || [] } },
      }),
    },
  });
  mock.wx.getDeviceInfo = () => ({ platform: 'devtools' });
  const loaded = loadPage('pages/trips/trips.js', {
    wxMock: mock,
    config: { dataBaseUrl: '' },
    appData: { city: city },
  });
  await loaded.page.onLoad({ city: city, tab: tab || 'route' });
  await flush(2);
  return { ...loaded, mock };
}

function guideGroup(guide, mall) {
  return guide.find((g) => g.mall === mall);
}

function guideIds(guide) {
  return guide.reduce(
    (acc, g) => acc.concat(g.floors.reduce((a, f) => a.concat(f.stores.map((s) => s.id)), [])),
    []
  );
}

function routeGroupIds(group) {
  return group.floors.reduce((acc, f) => acc.concat(f.ids), []);
}

test('白名单边界：仅按城市+完整商场名映射，不做模糊、距离或跨城合并', () => {
  assert.equal(mallGroup.groupMallName('武汉X118（潮流盒子）', 'wuhan'), '武汉X118（潮流盒子）');
  assert.equal(mallGroup.groupMallName('潮流盒子武汉X118', 'wuhan'), '武汉X118（潮流盒子）');
  assert.equal(mallGroup.groupMallName('大中华国际交易广场', 'shenzhen'), '大中华国际交易广场');
  assert.equal(
    mallGroup.groupMallName('BitCity次元小镇（大中华国际交易广场）', 'shenzhen'),
    '大中华国际交易广场'
  );
  assert.equal(
    mallGroup.groupMallName('大中华国际交易广场 BitCity 次元小镇', 'shenzhen'),
    '大中华国际交易广场'
  );
  assert.equal(mallGroup.groupMallName('长沙IFS（国金中心）', 'changsha'), '长沙IFS（国金中心）');
  assert.equal(mallGroup.groupMallName('长沙IFS国金中心', 'changsha'), '长沙IFS（国金中心）');

  // 城市不匹配或只有片段/不同写法时不映射
  assert.equal(mallGroup.groupMallName('潮流盒子武汉X118', 'changsha'), '潮流盒子武汉X118');
  assert.equal(mallGroup.groupMallName('武汉X118（潮流盒子）', ''), '武汉X118（潮流盒子）');
  assert.equal(mallGroup.groupMallName('武汉X118', 'wuhan'), '武汉X118');
  assert.equal(mallGroup.groupMallName('大中华国际交易广场BitCity', 'shenzhen'), '大中华国际交易广场BitCity');
  assert.equal(mallGroup.groupMallName('长沙IFS', 'changsha'), '长沙IFS');
  assert.equal(mallGroup.groupMallName('国金街', 'changsha'), '国金街');

  // 受保护的不同商场/不同座/不同区保持原样
  assert.equal(mallGroup.groupMallName('静安大悦城（北座）', 'shanghai'), '静安大悦城（北座）');
  assert.equal(mallGroup.groupMallName('静安大悦城（南座）', 'shanghai'), '静安大悦城（南座）');
  assert.equal(mallGroup.groupMallName('湖滨银泰in77 B区', 'hangzhou'), '湖滨银泰in77 B区');
  assert.equal(mallGroup.groupMallName('湖滨银泰in77 C1区', 'hangzhou'), '湖滨银泰in77 C1区');
  assert.equal(mallGroup.groupMallName('湖滨银泰in77 C2区', 'hangzhou'), '湖滨银泰in77 C2区');
  assert.equal(mallGroup.groupMallName('深圳前海壹方城', 'shenzhen'), '深圳前海壹方城');
  assert.equal(mallGroup.groupMallName('前海壹方城', 'shenzhen'), '深圳前海壹方城');
  assert.equal(mallGroup.groupMallName('深圳壹方城', 'shenzhen'), '深圳前海壹方城');
  assert.equal(mallGroup.groupMallName('壹方天地A区', 'shenzhen'), '壹方天地A区');
  assert.equal(mallGroup.groupMallName('壹方天地C区', 'shenzhen'), '壹方天地C区');
  assert.equal(mallGroup.groupMallName('前海壹方城', 'beijing'), '前海壹方城');
  assert.equal(mallGroup.groupMallName('前海壹方城', ''), '前海壹方城');
  assert.equal(mallGroup.groupMallName('深圳前海壹方城店', 'shenzhen'), '深圳前海壹方城店');

  assert.equal(mallGroup.groupMallName('王府井喜悦', 'beijing'), '王府井喜悦购物中心');
  assert.equal(mallGroup.groupMallName('王府井喜悦购物中心', 'beijing'), '王府井喜悦购物中心');
  assert.equal(mallGroup.groupMallName('北京荟聚购物中心', 'beijing'), '北京荟聚购物中心');
  assert.equal(mallGroup.groupMallName('北京荟聚中心', 'beijing'), '北京荟聚购物中心');
  assert.equal(mallGroup.groupMallName('王府井喜悦', 'shanghai'), '王府井喜悦');
  assert.equal(mallGroup.groupMallName('王府井喜悦购物', 'beijing'), '王府井喜悦购物');
  assert.equal(mallGroup.groupMallName('北京apm', 'beijing'), '北京apm');
  assert.equal(mallGroup.groupMallName('长沙荟聚（荟聚商业中心一、二期）', 'changsha'), '长沙荟聚（荟聚商业中心一、二期）');

  assert.equal(
    mallGroup.groupMallName('上海龙之梦购物中心（龙之梦城市生活中心）', 'shanghai'),
    '上海龙之梦购物中心（龙之梦城市生活中心）'
  );
  assert.equal(
    mallGroup.groupMallName('龙之梦城市生活中心（上海龙之梦购物中心）', 'shanghai'),
    '上海龙之梦购物中心（龙之梦城市生活中心）'
  );
  assert.equal(mallGroup.groupMallName('龙之梦城市生活中心', 'shanghai'), '龙之梦城市生活中心');
  assert.equal(mallGroup.groupMallName('龙之梦城市生活中心（上海龙之梦购物中心）', 'beijing'), '龙之梦城市生活中心（上海龙之梦购物中心）');

  assert.equal(mallGroup.groupMallName('苏州中心星悦汇', 'suzhou'), '苏州中心星悦汇');
  assert.equal(mallGroup.groupMallName('星悦汇', 'suzhou'), '苏州中心星悦汇');
  assert.equal(mallGroup.groupMallName('星悦汇购物中心', 'suzhou'), '苏州中心星悦汇');
  assert.equal(mallGroup.groupMallName('星悦汇', 'shanghai'), '星悦汇');
  assert.equal(mallGroup.groupMallName('苏州星悦汇', 'suzhou'), '苏州星悦汇');
  assert.equal(mallGroup.groupMallName('星悦汇', ''), '星悦汇');

  // 受保护：美罗城与TPY、厦门万象城不同期、静安南北座、杭州in77各区、长沙国金街保持原样
  assert.equal(mallGroup.groupMallName('美罗城', 'shanghai'), '美罗城');
  assert.equal(mallGroup.groupMallName('TPY中心', 'shanghai'), 'TPY中心');
  assert.equal(mallGroup.groupMallName('厦门万象城', 'xiamen'), '厦门万象城');
  assert.equal(mallGroup.groupMallName('厦门万象城（二期）', 'xiamen'), '厦门万象城（二期）');
});

test('武汉真实样本：本城筛选/旧名兼容/导览分组与楼层顺序，卡片保留原细分名', async () => {
  const raw = rawStores('wuhan');
  const rawById = Object.fromEntries(raw.map((s) => [s.id, s]));
  const { page } = await openNearby('wuhan');
  assert.equal(page.data.city, 'wuhan');
  const unified = '武汉X118（潮流盒子）';

  // 筛选选项使用统一名且去重；门店原始 mall/address 未改写
  const mallValues = page.data.mallFilters.slice(1).map((item) => item.value);
  assert.equal(mallValues.filter((v) => v === unified).length, 1);
  assert.equal(mallValues.includes('潮流盒子武汉X118'), false);
  for (const store of page.data.stores) {
    assert.equal(store.mall, rawById[store.id].mall, '原始商场名不得改写：' + store.id);
    assert.equal(store.address, rawById[store.id].address, '原始地址不得改写：' + store.id);
  }

  // 新名称筛选
  page.setMallFilter(event({ value: unified }));
  assert.deepEqual(sortedIds(page.data.stores), ['store-wh-005', 'store-wh-006', 'store-wh-007']);
  assert.equal(page.data.visibleCount, 3);
  assert.equal(page.data.stores.every((s) => s.mall === rawById[s.id].mall), true);
  assert.equal(page.data.filterSummaryText, unified);
  assert.equal(page.data.markerGroups.length, 1, '同坐标三家聚合为一个标记');
  assert.equal(page.data.markerGroups[0].count, 3);
  assert.equal(page.data.markerGroups[0].title, unified, '聚合标题使用统一展示名');
  assert.equal(page.data.markers[0].callout.content.indexOf(unified + ' · 3家门店') !== -1, true);

  // 旧名称筛选兼容并归一显示
  page.setMallFilter(event({ value: 'all' }));
  page.setMallFilter(event({ value: '潮流盒子武汉X118' }));
  assert.equal(page.data.mallFilter, unified, '旧名称筛选归一为统一分组显示名');
  assert.deepEqual(sortedIds(page.data.stores), ['store-wh-005', 'store-wh-006', 'store-wh-007']);
  page.setMallFilter(event({ value: 'all' }));

  // 导览分组及顺序
  page.toggleGuideMode();
  const guide = page.data.floorGuide;
  const total = guide.reduce((sum, g) => sum + g.count, 0);
  assert.equal(total, page.data.stores.length);
  const group = guideGroup(guide, unified);
  assert.ok(group, '应包含统一分组 ' + unified);
  assert.equal(group.count, 3);
  assert.equal(guideGroup(guide, '潮流盒子武汉X118'), undefined);
  assert.deepEqual(
    group.floors.map((f) => f.floor),
    ['1F（L103）', '1F（L105）', '3楼']
  );
  assert.deepEqual(
    group.floors.map((f) => f.stores.map((s) => s.id)),
    [['store-wh-007'], ['store-wh-005'], ['store-wh-006']]
  );
  assert.equal(group.floors[0].stores[0].mall, '潮流盒子武汉X118');
  assert.equal(group.floors[1].stores[0].mall, '武汉X118（潮流盒子）');
  assert.equal(group.floors[2].stores[0].mall, '潮流盒子武汉X118');
  const expectedMallOrder = [
    ...new Set(
      raw.map((s) => mallGroup.groupMallName(s.mall, s.city))
    ),
  ].sort(floorOrder.compareText);
  assert.deepEqual(guide.map((g) => g.mall), expectedMallOrder);
  const allGuideIds = guideIds(guide).sort();
  assert.deepEqual(allGuideIds, raw.map((s) => s.id).sort(), '导览不得丢失或重复门店');
});

test('深圳真实样本：大中华统一分组、卡片保留细分名、BitCity 仅含 007/012', async () => {
  const raw = rawStores('shenzhen');
  const rawById = Object.fromEntries(raw.map((s) => [s.id, s]));
  const { page } = await openNearby('shenzhen');
  const unified = '大中华国际交易广场';

  const mallValues = page.data.mallFilters.slice(1).map((item) => item.value);
  assert.equal(mallValues.filter((v) => v === unified).length, 1);
  assert.equal(mallValues.includes('BitCity次元小镇（大中华国际交易广场）'), false);
  assert.equal(mallValues.includes('大中华国际交易广场 BitCity 次元小镇'), false);
  // 前海壹方城三种写法统一为一个分组，且不吞并壹方天地
  assert.equal(mallValues.filter((v) => v === '深圳前海壹方城').length, 1);
  assert.equal(mallValues.includes('深圳壹方城'), false);
  assert.equal(mallValues.includes('前海壹方城'), false);
  assert.ok(mallValues.includes('壹方天地A区'));
  assert.ok(mallValues.includes('壹方天地C区'));

  page.setMallFilter(event({ value: unified }));
  assert.deepEqual(sortedIds(page.data.stores), ['store-sz-002', 'store-sz-007', 'store-sz-012']);
  for (const id of ['store-sz-002', 'store-sz-007', 'store-sz-012']) {
    const item = page.data.stores.find((s) => s.id === id);
    assert.equal(item.mall, rawById[id].mall, '卡片保留原细分名：' + id);
  }
  // 007 与 012 同坐标聚合（标题统一）；002 坐标略异保持独立
  const bitCityGroup = page.data.markerGroups.find((g) => g.count === 2);
  assert.ok(bitCityGroup);
  assert.deepEqual(sortedIds(bitCityGroup.stores), ['store-sz-007', 'store-sz-012']);
  assert.equal(bitCityGroup.title, unified);
  const sz002Group = page.data.markerGroups.find(
    (g) => g.count === 1 && g.stores[0].id === 'store-sz-002'
  );
  assert.ok(sz002Group);
  assert.equal(sz002Group.title, rawById['store-sz-002'].name, '单店标题保留店名');
  page.setMallFilter(event({ value: 'all' }));
  page.setMallFilter(event({ value: 'BitCity次元小镇（大中华国际交易广场）' }));
  assert.equal(page.data.mallFilter, unified, '旧名称筛选归一为统一分组显示名');
  assert.deepEqual(sortedIds(page.data.stores), ['store-sz-002', 'store-sz-007', 'store-sz-012']);
  page.setMallFilter(event({ value: 'all' }));

  page.toggleGuideMode();
  const guide = page.data.floorGuide;
  const group = guideGroup(guide, unified);
  assert.ok(group);
  assert.equal(group.count, 3);
  assert.equal(guideGroup(guide, 'BitCity次元小镇（大中华国际交易广场）'), undefined);
  assert.equal(guideGroup(guide, '大中华国际交易广场 BitCity 次元小镇'), undefined);
  assert.deepEqual(group.floors.map((f) => f.floor), ['负一楼', 'GF', 'GF（120号商铺）']);
  assert.deepEqual(
    group.floors.map((f) => f.stores.map((s) => s.id)),
    [['store-sz-007'], ['store-sz-002'], ['store-sz-012']]
  );
  assert.equal(
    group.floors[0].stores[0].mall,
    'BitCity次元小镇（大中华国际交易广场）'
  );
  // 前海壹方城三种写法合并为一个导览分组，壹方天地A/C区仍各自独立
  const qianhai = guideGroup(guide, '深圳前海壹方城');
  assert.ok(qianhai);
  assert.equal(qianhai.count, 4);
  assert.equal(guideGroup(guide, '深圳壹方城'), undefined);
  assert.equal(guideGroup(guide, '前海壹方城'), undefined);
  assert.ok(guideGroup(guide, '壹方天地A区'));
  assert.ok(guideGroup(guide, '壹方天地C区'));
});

test('长沙真实样本：长沙IFS 统一显示且不与国金街混同', async () => {
  const raw = rawStores('changsha');
  const { page } = await openNearby('changsha');
  const unified = '长沙IFS（国金中心）';

  const mallValues = page.data.mallFilters.slice(1).map((item) => item.value);
  assert.ok(mallValues.includes(unified));
  assert.ok(mallValues.includes('国金街'));
  assert.equal(mallValues.includes('长沙IFS国金中心'), false);
  assert.equal(mallValues.filter((v) => v === unified).length, 1);

  page.setMallFilter(event({ value: unified }));
  assert.deepEqual(sortedIds(page.data.stores), ['store-cs-002', 'store-cs-004']);
  assert.equal(page.data.markerGroups.length, 1, '长沙IFS 同坐标聚合');
  assert.equal(page.data.markerGroups[0].title, unified);
  page.setMallFilter(event({ value: '长沙IFS国金中心' }));
  assert.equal(page.data.mallFilter, unified);
  assert.deepEqual(sortedIds(page.data.stores), ['store-cs-002', 'store-cs-004']);
  page.setMallFilter(event({ value: '国金街' }));
  assert.deepEqual(sortedIds(page.data.stores), ['store-cs-001', 'store-cs-003']);
  assert.equal(page.data.markerGroups.length, 1);
  assert.equal(page.data.markerGroups[0].title, '国金街', '国金街独立聚合，不与长沙IFS混同');
  page.setMallFilter(event({ value: 'all' }));

  page.toggleGuideMode();
  const guide = page.data.floorGuide;
  const group = guideGroup(guide, unified);
  assert.ok(group);
  assert.equal(group.count, 2);
  assert.equal(guideGroup(guide, '长沙IFS国金中心'), undefined);
  assert.deepEqual(group.floors.map((f) => f.floor), ['LG1（LG153）', 'LG1（LG154）']);
  assert.deepEqual(
    group.floors.map((f) => f.stores.map((s) => s.id)),
    [['store-cs-004'], ['store-cs-002']]
  );
  const guojin = guideGroup(guide, '国金街');
  assert.ok(guojin);
  assert.equal(guojin.count, 2);
  assert.deepEqual(sortedIds(guojin.floors[0].stores.concat(guojin.floors[1] ? guojin.floors[1].stores : [])), ['store-cs-001', 'store-cs-003']);
  const expectedMallOrder = [...new Set(raw.map((s) => mallGroup.groupMallName(s.mall, s.city)))].sort(
    floorOrder.compareText
  );
  assert.deepEqual(guide.map((g) => g.mall), expectedMallOrder);
});

test('受保护城市：上海不同座、杭州in77各区、长沙国金街保持独立分组和筛选', async () => {
  const sh = await openNearby('shanghai');
  const shValues = sh.page.data.mallFilters.slice(1).map((item) => item.value);
  assert.ok(shValues.includes('静安大悦城（北座）'));
  assert.ok(shValues.includes('静安大悦城（南座）'));
  assert.equal(shValues.includes('静安大悦城'), false);
  sh.page.setMallFilter(event({ value: '静安大悦城（北座）' }));
  assert.ok(sh.page.data.stores.length > 0);
  assert.ok(sh.page.data.stores.every((s) => s.mall === '静安大悦城（北座）'));
  sh.page.setMallFilter(event({ value: 'all' }));
  sh.page.toggleGuideMode();
  const shGuide = sh.page.data.floorGuide;
  assert.ok(guideGroup(shGuide, '静安大悦城（北座）'));
  assert.ok(guideGroup(shGuide, '静安大悦城（南座）'));

  const hz = await openNearby('hangzhou');
  const hzValues = hz.page.data.mallFilters.slice(1).map((item) => item.value);
  assert.ok(hzValues.includes('湖滨银泰in77 B区'));
  assert.ok(hzValues.includes('湖滨银泰in77 C1区'));
  assert.ok(hzValues.includes('湖滨银泰in77 C2区'));
  assert.deepEqual(
    hzValues.filter((v) => v.indexOf('in77') !== -1).sort(),
    ['湖滨银泰in77 B区', '湖滨银泰in77 C1区', '湖滨银泰in77 C2区']
  );
  hz.page.setMallFilter(event({ value: '湖滨银泰in77 B区' }));
  assert.deepEqual(sortedIds(hz.page.data.stores), ['store-hz-006']);
  hz.page.setMallFilter(event({ value: '湖滨银泰in77 C1区' }));
  assert.deepEqual(sortedIds(hz.page.data.stores), ['store-hz-008']);
  hz.page.setMallFilter(event({ value: '湖滨银泰in77 C2区' }));
  assert.deepEqual(sortedIds(hz.page.data.stores), ['store-hz-019']);
  hz.page.setMallFilter(event({ value: 'all' }));
  hz.page.toggleGuideMode();
  const hzGuide = hz.page.data.floorGuide;
  assert.ok(guideGroup(hzGuide, '湖滨银泰in77 B区'));
  assert.ok(guideGroup(hzGuide, '湖滨银泰in77 C1区'));
  assert.ok(guideGroup(hzGuide, '湖滨银泰in77 C2区'));
});

test('真实路线：武汉/深圳/长沙同商场多种名称在路线楼层概览合并，手工顺序与存储不变', async () => {
  const wuhanRoute = ['store-wh-006', 'store-wh-007', 'store-wh-005'];
  const wuhan = await openTrips('wuhan', wuhanRoute, [], 'route');
  assert.deepEqual(wuhan.page.data.route.map((x) => x.id), wuhanRoute, '手工路线顺序不得改变');
  assert.equal(wuhan.page.data.routeGroups.length, 1);
  const whGroup = wuhan.page.data.routeGroups[0];
  assert.equal(whGroup.mall, '武汉X118（潮流盒子）');
  assert.equal(whGroup.count, 3);
  assert.deepEqual(whGroup.floors.map((f) => f.floor), ['1F（L103）', '1F（L105）', '3楼']);
  assert.deepEqual(whGroup.floors.map((f) => f.ids), [['store-wh-007'], ['store-wh-005'], ['store-wh-006']]);
  assert.deepEqual(whGroup.floors.map((f) => f.stops.map((s) => s.order)), [[2], [3], [1]]);
  const whById = Object.fromEntries(wuhan.page.data.route.map((x) => [x.id, x]));
  assert.equal(whById['store-wh-006'].mall, '潮流盒子武汉X118', '路线卡片保留原细分名');
  assert.equal(whById['store-wh-005'].mall, '武汉X118（潮流盒子）');
  assert.deepEqual(
    JSON.parse(wuhan.mock.storage.get('arkmap:trips.v1')).cities.wuhan.route,
    wuhanRoute
  );

  const szRoute = ['store-sz-012', 'store-sz-007', 'store-sz-002'];
  const sz = await openTrips('shenzhen', szRoute, [], 'route');
  assert.deepEqual(sz.page.data.route.map((x) => x.id), szRoute);
  assert.equal(sz.page.data.routeGroups.length, 1);
  const szGroup = sz.page.data.routeGroups[0];
  assert.equal(szGroup.mall, '大中华国际交易广场');
  assert.equal(szGroup.count, 3);
  assert.deepEqual(szGroup.floors.map((f) => f.floor), ['负一楼', 'GF', 'GF（120号商铺）']);
  assert.deepEqual(szGroup.floors.map((f) => f.ids), [['store-sz-007'], ['store-sz-002'], ['store-sz-012']]);
  assert.deepEqual(szGroup.floors.map((f) => f.stops.map((s) => s.order)), [[2], [3], [1]]);

  const csRoute = ['store-cs-001', 'store-cs-002', 'store-cs-004'];
  const cs = await openTrips('changsha', csRoute, [], 'route');
  assert.deepEqual(cs.page.data.route.map((x) => x.id), csRoute);
  assert.equal(cs.page.data.routeGroups.length, 2);
  const csIfs = cs.page.data.routeGroups.find((g) => g.mall === '长沙IFS（国金中心）');
  assert.ok(csIfs);
  assert.equal(csIfs.count, 2);
  assert.deepEqual(csIfs.floors.map((f) => f.floor), ['LG1（LG153）', 'LG1（LG154）']);
  assert.deepEqual(csIfs.floors.map((f) => f.ids), [['store-cs-004'], ['store-cs-002']]);
  const csGuojin = cs.page.data.routeGroups.find((g) => g.mall === '国金街');
  assert.ok(csGuojin);
  assert.equal(csGuojin.count, 1);
  assert.deepEqual(routeGroupIds(csGuojin), ['store-cs-001']);
  assert.deepEqual(
    JSON.parse(cs.mock.storage.get('arkmap:trips.v1')).cities.changsha.route,
    csRoute
  );
});

test('真实路线：受保护的不同座/区在路线分组中仍独立，收藏分组同样统一', async () => {
  const shRoute = ['store-sh-021', 'store-sh-025', 'store-sh-028'];
  const sh = await openTrips('shanghai', shRoute, [], 'route');
  assert.deepEqual(sh.page.data.route.map((x) => x.id), shRoute);
  const shNorth = sh.page.data.routeGroups.find((g) => g.mall === '静安大悦城（北座）');
  const shSouth = sh.page.data.routeGroups.find((g) => g.mall === '静安大悦城（南座）');
  assert.ok(shNorth);
  assert.ok(shSouth);
  assert.deepEqual(routeGroupIds(shNorth).sort(), ['store-sh-021']);
  assert.deepEqual(routeGroupIds(shSouth).sort(), ['store-sh-025', 'store-sh-028']);

  const hzRoute = ['store-hz-006', 'store-hz-008'];
  const hz = await openTrips('hangzhou', hzRoute, [], 'route');
  assert.equal(hz.page.data.routeGroups.length, 2);
  assert.ok(hz.page.data.routeGroups.find((g) => g.mall === '湖滨银泰in77 B区'));
  assert.ok(hz.page.data.routeGroups.find((g) => g.mall === '湖滨银泰in77 C1区'));

  // utils 层收藏分组同样按白名单统一，手工顺序不变
  const memory = trips.createMemoryStorage();
  memory.setItem(
    trips.STORAGE_KEY,
    JSON.stringify({
      version: 1,
      cities: {
        shenzhen: {
          favorites: ['store-sz-012', 'store-sz-002', 'store-sz-007'],
          route: [],
        },
      },
    })
  );
  const instance = trips.create({ storage: memory });
  instance.update('shenzhen', rawStores('shenzhen'));
  assert.deepEqual(instance.getFavorites(), ['store-sz-012', 'store-sz-002', 'store-sz-007']);
  const favGroups = instance.getFavoriteGroups();
  assert.equal(favGroups.length, 1);
  assert.equal(favGroups[0].mall, '大中华国际交易广场');
  assert.equal(favGroups[0].count, 3);
  assert.deepEqual(
    favGroups[0].floors.map((f) => f.floor),
    ['负一楼', 'GF', 'GF（120号商铺）']
  );
  assert.deepEqual(
    favGroups[0].floors.map((f) => f.ids),
    [['store-sz-007'], ['store-sz-002'], ['store-sz-012']]
  );
  assert.deepEqual(
    JSON.parse(memory.getItem(trips.STORAGE_KEY)).cities.shenzhen.favorites,
    ['store-sz-012', 'store-sz-002', 'store-sz-007']
  );
});

test('新增5组真实样本：地址核对、旧名筛选归一与导览统一，无其他店受影响', async () => {
  const cases = [
    {
      city: 'shenzhen',
      address: '新湖路99号',
      unified: '深圳前海壹方城',
      legacy: ['深圳壹方城', '前海壹方城'],
      ids: ['store-sz-001', 'store-sz-004', 'store-sz-008', 'store-sz-011'],
      floorOrderIds: ['store-sz-001', 'store-sz-004', 'store-sz-008', 'store-sz-011'],
      markerCounts: [1, 3],
    },
    {
      city: 'beijing',
      address: '王府井大街301号',
      unified: '王府井喜悦购物中心',
      legacy: ['王府井喜悦'],
      ids: ['store-bj-003', 'store-bj-017'],
      floorOrderIds: ['store-bj-017', 'store-bj-003'],
      markerCounts: [2],
    },
    {
      city: 'beijing',
      address: '欣宁街15号',
      unified: '北京荟聚购物中心',
      legacy: ['北京荟聚中心'],
      ids: ['store-bj-005', 'store-bj-010', 'store-bj-011'],
      floorOrderIds: ['store-bj-005', 'store-bj-010', 'store-bj-011'],
      markerCounts: [3],
    },
    {
      city: 'shanghai',
      address: '长宁路1018号',
      unified: '上海龙之梦购物中心（龙之梦城市生活中心）',
      legacy: ['龙之梦城市生活中心（上海龙之梦购物中心）'],
      ids: ['store-sh-066', 'store-sh-070'],
      floorOrderIds: ['store-sh-066', 'store-sh-070'],
      markerCounts: [2],
    },
    {
      city: 'suzhou',
      address: '星悦汇',
      unified: '苏州中心星悦汇',
      legacy: ['星悦汇', '星悦汇购物中心'],
      ids: ['store-su-001', 'store-su-002', 'store-su-003'],
      floorOrderIds: ['store-su-002', 'store-su-003', 'store-su-001'],
      markerCounts: [3],
    },
  ];

  for (const c of cases) {
    const raw = rawStores(c.city);
    const rawById = Object.fromEntries(raw.map((s) => [s.id, s]));
    for (const id of c.ids) {
      assert.ok(rawById[id].address.includes(c.address), `地址应包含 ${c.address}：${id}`);
    }
    const { page } = await openNearby(c.city);
    const mallValues = page.data.mallFilters.slice(1).map((item) => item.value);
    assert.equal(mallValues.filter((v) => v === c.unified).length, 1, c.unified + ' 选项去重');
    for (const old of c.legacy) {
      assert.equal(mallValues.includes(old), false, c.unified + ' 不应残留旧名 ' + old);
    }
    for (const store of page.data.stores) {
      assert.equal(store.mall, rawById[store.id].mall, '原始商场名不得改写：' + store.id);
      assert.equal(store.address, rawById[store.id].address, '原始地址不得改写：' + store.id);
    }

    page.setMallFilter(event({ value: c.unified }));
    assert.deepEqual(sortedIds(page.data.stores), c.ids.slice().sort(), c.unified + ' 筛选');
    assert.equal(page.data.visibleCount, c.ids.length);
    assert.equal(page.data.filterSummaryText, c.unified);
    assert.deepEqual(
      page.data.markerGroups.map((g) => g.count).sort((a, b) => a - b),
      c.markerCounts.slice().sort((a, b) => a - b),
      c.unified + ' 标记按实际坐标聚合'
    );
    for (const g of page.data.markerGroups) {
      if (g.count > 1) assert.equal(g.title, c.unified);
      else assert.equal(g.title, rawById[g.stores[0].id].name, '单店标记标题保留店名');
    }

    for (const old of c.legacy) {
      page.setMallFilter(event({ value: 'all' }));
      page.setMallFilter(event({ value: old }));
      assert.equal(page.data.mallFilter, c.unified, old + ' 旧名筛选归一');
      assert.deepEqual(sortedIds(page.data.stores), c.ids.slice().sort(), old + ' 筛选结果');
    }
    page.setMallFilter(event({ value: 'all' }));

    page.toggleGuideMode();
    const guide = page.data.floorGuide;
    const group = guideGroup(guide, c.unified);
    assert.ok(group, '导览应包含统一分组 ' + c.unified);
    assert.equal(group.count, c.ids.length);
    for (const old of c.legacy) assert.equal(guideGroup(guide, old), undefined);
    assert.deepEqual(
      group.floors.reduce((acc, f) => acc.concat(f.stores.map((s) => s.id)), []),
      c.floorOrderIds,
      c.unified + ' 导览楼层顺序'
    );
    // 同层合并后仍保持同一门店 ID 集合、卡片原文楼层与组内原始输入顺序。
    const guideOrderedIds = group.floors.reduce((acc, f) => acc.concat(f.stores.map((s) => s.id)), []);
    assert.equal(new Set(guideOrderedIds).size, guideOrderedIds.length, c.unified + ' 导览门店不重复');
    assert.deepEqual(guideOrderedIds.slice().sort(), c.ids.slice().sort(), c.unified + ' 导览门店 ID 集合不变');
    assert.deepEqual(group.floors.map((f) => f.count), group.floors.map((f) => f.stores.length), c.unified + ' 楼层分组计数与门店一致');
    const inputOrder = page.data.stores.map((s) => s.id).filter((id) => c.ids.includes(id));
    for (const floorGroup of group.floors) {
      const ids = floorGroup.stores.map((s) => s.id);
      assert.deepEqual(
        ids,
        inputOrder.filter((id) => ids.includes(id)),
        c.unified + ' 组内保持原始输入顺序'
      );
      for (const s of floorGroup.stores) {
        assert.equal(s.floor, rawById[s.id].floor, c.unified + ' 保留原始楼层原文：' + s.id);
      }
    }
    assert.deepEqual(
      guideIds(guide).sort(),
      raw.map((s) => s.id).sort(),
      '导览不得丢失或重复门店：' + c.city
    );
    // 导览覆盖全城门店；其他店均保留各自（原样或原3组/另5组）分组
    const allIds = new Set(cases.flatMap((item) => item.ids));
    const mappedNames = new Set(cases.map((item) => item.unified));
    for (const store of raw) {
      const mapped = mallGroup.groupMallName(store.mall, c.city);
      if (!allIds.has(store.id)) {
        assert.ok(
          mapped === store.mall ||
            mappedNames.has(mapped) ||
            ['大中华国际交易广场', '武汉X118（潮流盒子）', '长沙IFS（国金中心）'].includes(mapped),
          '非目标店不得被新增映射改写：' + store.id + ' ' + store.mall + ' -> ' + mapped
        );
      }
      assert.ok(guideGroup(guide, mapped), '其他店分组不应受影响：' + store.id);
    }
  }
});

test('全国范围：仅目标门店与原有3组被映射，其余门店商场名保持原样', () => {
  const targetIds = new Set([
    'store-sz-001', 'store-sz-004', 'store-sz-008', 'store-sz-011',
    'store-bj-003', 'store-bj-017', 'store-bj-005', 'store-bj-010', 'store-bj-011',
    'store-sh-066', 'store-sh-070',
    'store-su-001', 'store-su-002', 'store-su-003',
    'store-wh-005', 'store-wh-006', 'store-wh-007',
    'store-sz-002', 'store-sz-007', 'store-sz-012',
    'store-cs-002', 'store-cs-004',
  ]);
  const changed = [];
  for (const cityMeta of national.listCities()) {
    const stores = national.city(cityMeta.id).cityPkg.stores || [];
    for (const store of stores) {
      const mapped = mallGroup.groupMallName(store.mall, store.city || cityMeta.id);
      if (mapped !== store.mall) {
        assert.ok(targetIds.has(store.id), '非白名单门店被意外映射：' + store.id);
        changed.push(store.id);
      }
    }
  }
  assert.deepEqual(
    changed.sort(),
    [
      'store-bj-003', 'store-bj-011', 'store-cs-004', 'store-sh-070',
      'store-su-002', 'store-su-003', 'store-sz-004', 'store-sz-007',
      'store-sz-008', 'store-sz-012', 'store-wh-006', 'store-wh-007',
    ]
  );
});

test('受保护商场：静安南北座/美罗城与TPY/厦门万象城/深圳壹方天地/杭州in77/长沙国金街保持独立', () => {
  assert.equal(mallGroup.groupMallName('美罗城', 'shanghai'), '美罗城');
  assert.equal(mallGroup.groupMallName('TPY中心', 'shanghai'), 'TPY中心');
  assert.equal(mallGroup.groupMallName('壹方天地A区', 'shenzhen'), '壹方天地A区');
  assert.equal(mallGroup.groupMallName('壹方天地C区', 'shenzhen'), '壹方天地C区');
  assert.equal(mallGroup.groupMallName('国金街', 'changsha'), '国金街');
  assert.equal(mallGroup.groupMallName('湖滨银泰in77 C2区', 'hangzhou'), '湖滨银泰in77 C2区');
  const xm = rawStores('xiamen') || [];
  const xmMalls = [...new Set(xm.map((s) => s.mall))];
  for (const mall of xmMalls) {
    assert.equal(mallGroup.groupMallName(mall, 'xiamen'), mall, '厦门万象城不同期保持原样');
  }
});

test('新增5组真实路线：路线与收藏分组统一，手工顺序与存储不变', async () => {
  const routeCases = [
    { city: 'shenzhen', route: ['store-sz-011', 'store-sz-004', 'store-sz-008', 'store-sz-001'], mall: '深圳前海壹方城' },
    { city: 'beijing', route: ['store-bj-017', 'store-bj-003'], mall: '王府井喜悦购物中心' },
    { city: 'beijing', route: ['store-bj-011', 'store-bj-005', 'store-bj-010'], mall: '北京荟聚购物中心' },
    { city: 'shanghai', route: ['store-sh-070', 'store-sh-066'], mall: '上海龙之梦购物中心（龙之梦城市生活中心）' },
    { city: 'suzhou', route: ['store-su-003', 'store-su-001', 'store-su-002'], mall: '苏州中心星悦汇' },
  ];
  for (const c of routeCases) {
    const { page, mock } = await openTrips(c.city, c.route, [], 'route');
    assert.deepEqual(page.data.route.map((x) => x.id), c.route, '手工路线顺序不得改变');
    const group = page.data.routeGroups.find((g) => g.mall === c.mall);
    assert.ok(group, '路线分组应统一为 ' + c.mall);
    assert.equal(group.count, c.route.length);
    assert.deepEqual(
      JSON.parse(mock.storage.get('arkmap:trips.v1')).cities[c.city].route,
      c.route
    );
  }

  const memory = trips.createMemoryStorage();
  memory.setItem(
    trips.STORAGE_KEY,
    JSON.stringify({
      version: 1,
      cities: {
        suzhou: {
          favorites: ['store-su-003', 'store-su-001', 'store-su-002'],
          route: [],
        },
      },
    })
  );
  const instance = trips.create({ storage: memory });
  instance.update('suzhou', rawStores('suzhou'));
  assert.deepEqual(instance.getFavorites(), ['store-su-003', 'store-su-001', 'store-su-002']);
  const favGroups = instance.getFavoriteGroups();
  assert.equal(favGroups.length, 1);
  assert.equal(favGroups[0].mall, '苏州中心星悦汇');
  assert.equal(favGroups[0].count, 3);
  assert.deepEqual(
    JSON.parse(memory.getItem(trips.STORAGE_KEY)).cities.suzhou.favorites,
    ['store-su-003', 'store-su-001', 'store-su-002']
  );
});
