import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createWxMock,
  flush,
  loadMiniModule,
  loadPage,
} from './helpers/miniprogram-harness.mjs';

const floorOrder = loadMiniModule('utils/floor-order.js');
const trips = loadMiniModule('utils/trips.js');
const national = loadMiniModule('utils/national.js');
const mallGroup = loadMiniModule('utils/mall-group.js');

const BASE = 'https://cdn.example.test/arkmap';

function previewMock() {
  const mock = createWxMock({});
  mock.wx.getDeviceInfo = () => ({ platform: 'devtools' });
  return mock;
}

async function openNearby(city) {
  const mock = previewMock();
  const { page } = loadPage('pages/nearby/nearby.js', {
    wxMock: mock,
    config: { dataBaseUrl: BASE, cloudEnv: 'dev-env' },
    appData: { city: city || 'shanghai' },
  });
  page.onLoad();
  await flush(3);
  return page;
}

async function openTrips(city, route, favorites) {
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
    appData: { city },
  });
  await loaded.page.onLoad({ city, tab: 'route' });
  await flush(2);
  return loaded.page;
}

function guideGroup(guide, mall) {
  return (guide || []).find((group) => group.mall === mall);
}

function groupFloors(group) {
  return group.floors.map((floor) => ({
    floor: floor.floor,
    ids: (floor.stores || floor.ids || []).map((item) => (typeof item === 'string' ? item : item.id)),
  }));
}

function rawStores(city) {
  return national.city(city).cityPkg.stores || [];
}

test('等价单层识别：仅纯单层写法可合并，区域/括号附注/多层/未知/GF/LG/UG/夹层逐字保留', () => {
  const mergeable = [
    ['1F', '1F'],
    ['F1', '1F'],
    ['1楼', '1F'],
    ['1层', '1F'],
    ['一楼', '1F'],
    ['第1F', '1F'],
    ['第1层', '1F'],
    ['一F', '1F'],
    ['第一F', '1F'],
    ['第一层', '1F'],
    ['L1', '1F'],
    ['L1F', '1F'],
    ['L1层', '1F'],
    ['L1楼', '1F'],
    ['2F', '2F'],
    ['2楼', '2F'],
    ['2层', '2F'],
    ['B1', 'B1'],
    ['B1F', 'B1'],
    ['B1层', 'B1'],
    ['地下1层', 'B1'],
    ['地下一层', 'B1'],
    ['B一层', 'B1'],
    ['负一楼', 'B1'],
    ['负一层', 'B1'],
    ['B2层', 'B2'],
    ['B2F', 'B2'],
    ['地下2层', 'B2'],
    ['地下二层', 'B2'],
    ['负二楼', 'B2'],
    ['负二层', 'B2'],
  ];
  for (const [raw, canonical] of mergeable) {
    const info = floorOrder.floorGroupInfo(raw);
    assert.equal(info.mergeable, true, raw);
    assert.equal(info.label, canonical, raw);
    assert.equal(info.key, canonical, raw);
  }

  const preserved = [
    '1F（L103）',
    '1F（1011）',
    '1F（L124-125）',
    'B2（P50/51）',
    '东区B2F（E2048-2049、2053）',
    '东区负二楼',
    '东区负一层（E1107A-A1、ED001-002号商铺）',
    '西区负二层',
    '东区负一层（E1167-1169、E1159-1163）；西区负二层（W247）',
    '1F、2F',
    '1F、2F（L1023、L2023）',
    '夹层',
    '待确认',
    '待确认（铺位B-243/245）',
    '楼层待确认',
    'GF',
    'GF（120号商铺）',
    'G层',
    'LG',
    'LG层',
    'LG1（LG153）',
    'LG2',
    'UG层',
    'BF（LB25）',
    'A层（A033-39）',
    'B层（145铺）',
    '南区B1',
    '地下商业街',
    '',
    null,
    undefined,
  ];
  for (const raw of preserved) {
    const info = floorOrder.floorGroupInfo(raw);
    assert.equal(info.mergeable, false, String(raw));
    const expectedLabel =
      raw === null || raw === undefined || raw === '' || raw === '待确认'
        ? '楼层待确认'
        : raw;
    assert.equal(info.label, expectedLabel, String(raw));
    assert.equal(info.key.indexOf('raw:'), 0, String(raw));
  }
});

test('真实门店：存在多种等价纯楼层写法的商场合并，卡片保留原楼层文本', async () => {
  const xian = await openNearby('xian');
  xian.toggleGuideMode();
  const xa = guideGroup(xian.data.floorGuide, '小寨银泰百货（银泰城）');
  assert.ok(xa);
  assert.equal(xa.count, 2);
  assert.deepEqual(groupFloors(xa), [{ floor: '1F', ids: ['store-xa-007', 'store-xa-006'] }]);
  assert.deepEqual(xa.floors[0].stores.map((s) => s.floor), ['1楼', '1F']);
  assert.deepEqual(xa.floors[0].stores.map((s) => s.displayFloor), ['1楼', '1F']);

  const beijing = await openNearby('beijing');
  beijing.toggleGuideMode();
  const bj = guideGroup(beijing.data.floorGuide, '北京荟聚购物中心');
  assert.ok(bj);
  assert.equal(bj.count, 3);
  assert.deepEqual(groupFloors(bj), [
    { floor: '2F', ids: ['store-bj-005', 'store-bj-010', 'store-bj-011'] },
  ]);
  assert.deepEqual(bj.floors[0].stores.map((s) => s.floor), ['2F', '2楼', '2层']);
  assert.deepEqual(bj.floors[0].stores.map((s) => s.displayFloor), ['2F', '2楼', '2层']);

  const suzhou = await openNearby('suzhou');
  suzhou.toggleGuideMode();
  const su = guideGroup(suzhou.data.floorGuide, '苏州中心星悦汇');
  assert.ok(su);
  assert.equal(su.count, 3);
  assert.deepEqual(groupFloors(su), [
    { floor: '1F', ids: ['store-su-002', 'store-su-003'] },
    { floor: '1F（L124-125）', ids: ['store-su-001'] },
  ]);
  assert.deepEqual(su.floors.map((f) => f.stores.map((s) => s.floor)), [
    ['1F', '1楼'],
    ['1F（L124-125）'],
  ]);
  assert.deepEqual(su.floors.map((f) => f.stores.map((s) => s.displayFloor)), [
    ['1F', '1楼'],
    ['1F（L124-125）'],
  ]);

  const shenzhen = await openNearby('shenzhen');
  shenzhen.toggleGuideMode();
  const qh = guideGroup(shenzhen.data.floorGuide, '深圳前海壹方城');
  assert.ok(qh);
  assert.equal(qh.count, 4);
  assert.deepEqual(groupFloors(qh), [
    { floor: 'B2', ids: ['store-sz-001', 'store-sz-004', 'store-sz-008', 'store-sz-011'] },
  ]);
  assert.deepEqual(qh.floors[0].stores.map((s) => s.floor), ['B2', 'B2', 'B2层', 'B2']);
  assert.deepEqual(qh.floors[0].stores.map((s) => s.displayFloor), ['B2', 'B2', 'B2层', 'B2']);

  const hangzhou = await openNearby('hangzhou');
  hangzhou.toggleGuideMode();
  const hz = guideGroup(hangzhou.data.floorGuide, '杭州大悦城');
  assert.ok(hz);
  assert.equal(hz.count, 2);
  assert.deepEqual(groupFloors(hz), [
    { floor: 'B1', ids: ['store-hz-005', 'store-hz-015'] },
  ]);
  assert.deepEqual(hz.floors[0].stores.map((s) => s.floor), ['B1F', 'B1']);
  assert.deepEqual(hz.floors[0].stores.map((s) => s.displayFloor), ['B1F', 'B1']);

  const shanghai = await openNearby('shanghai');
  shanghai.toggleGuideMode();
  const wgc = guideGroup(shanghai.data.floorGuide, '五角场万达广场');
  assert.ok(wgc);
  assert.equal(wgc.count, 2);
  assert.deepEqual(groupFloors(wgc), [
    { floor: 'B1', ids: ['store-sh-072', 'store-sh-048'] },
  ]);
  assert.deepEqual(wgc.floors[0].stores.map((s) => s.floor), ['B1层', 'B1']);
  assert.deepEqual(wgc.floors[0].stores.map((s) => s.displayFloor), ['B1层', 'B1']);
});

test('保护分组：独立单一写法、区域、括号附注、GF/LG/多层逐字保留分开，门店原文不丢', async () => {
  const beijing = await openNearby('beijing');
  beijing.toggleGuideMode();
  const wb = guideGroup(beijing.data.floorGuide, '微博IN跨次元引力场（微博IN钻石中心）');
  assert.ok(wb);
  assert.equal(wb.count, 2);
  assert.deepEqual(groupFloors(wb), [
    { floor: '1F（1011）', ids: ['store-bj-015'] },
    { floor: '1F（1013，塑唐玩具内）', ids: ['store-bj-016'] },
  ]);
  assert.deepEqual(wb.floors.map((f) => f.stores[0].floor), [
    '1F（1011）',
    '1F（1013，塑唐玩具内）',
  ]);

  const wfj = guideGroup(beijing.data.floorGuide, '王府井喜悦购物中心');
  assert.ok(wfj);
  assert.equal(wfj.count, 2);
  assert.deepEqual(groupFloors(wfj), [
    { floor: 'B2（P50/51）', ids: ['store-bj-017'] },
    { floor: 'B2F', ids: ['store-bj-003'] },
  ]);

  const wuhan = await openNearby('wuhan');
  wuhan.toggleGuideMode();
  const wh = guideGroup(wuhan.data.floorGuide, '武汉X118（潮流盒子）');
  assert.ok(wh);
  assert.equal(wh.count, 3);
  assert.deepEqual(groupFloors(wh), [
    { floor: '1F（L103）', ids: ['store-wh-007'] },
    { floor: '1F（L105）', ids: ['store-wh-005'] },
    { floor: '3楼', ids: ['store-wh-006'] },
  ]);

  const guangzhou = await openNearby('guangzhou');
  guangzhou.toggleGuideMode();
  const dmxc = guideGroup(guangzhou.data.floorGuide, '动漫星城');
  assert.ok(dmxc);
  assert.equal(dmxc.count, 5);
  assert.deepEqual(groupFloors(dmxc), [
    { floor: '东区负二层', ids: ['store-gz-025'] },
    { floor: '东区负二楼', ids: ['store-gz-016'] },
    { floor: '东区B2F（E2048-2049、2053）', ids: ['store-gz-014'] },
    { floor: '东区负一层（E1107A-A1、ED001-002号商铺）', ids: ['store-gz-024'] },
    {
      floor: '东区负一层（E1167-1169、E1159-1163）；西区负二层（W247）',
      ids: ['store-gz-015'],
    },
  ]);

  const shenzhen = await openNearby('shenzhen');
  shenzhen.toggleGuideMode();
  const dzh = guideGroup(shenzhen.data.floorGuide, '大中华国际交易广场');
  assert.ok(dzh);
  assert.equal(dzh.count, 3);
  assert.deepEqual(groupFloors(dzh), [
    { floor: '负一楼', ids: ['store-sz-007'] },
    { floor: 'GF', ids: ['store-sz-002'] },
    { floor: 'GF（120号商铺）', ids: ['store-sz-012'] },
  ]);
  assert.equal(guideGroup(shenzhen.data.floorGuide, '壹方天地A区').floors[0].floor, '楼层待确认');
  assert.equal(guideGroup(shenzhen.data.floorGuide, '壹方天地C区').floors[0].floor, 'LG');

  const hangzhou = await openNearby('hangzhou');
  hangzhou.toggleGuideMode();
  const in77b = guideGroup(hangzhou.data.floorGuide, '湖滨银泰in77 B区');
  assert.ok(in77b);
  assert.deepEqual(groupFloors(in77b), [
    { floor: '1F、2F（L1023、L2023）', ids: ['store-hz-006'] },
  ]);
  const gonglian = guideGroup(hangzhou.data.floorGuide, '杭州工联CC次元站');
  assert.ok(gonglian);
  assert.equal(gonglian.count, 5);
  assert.deepEqual(groupFloors(gonglian), [
    { floor: '地下2层（221、222号铺位）', ids: ['store-hz-007'] },
    { floor: 'B2', ids: ['store-hz-018'] },
    { floor: 'B2（次元站）', ids: ['store-hz-014'] },
    { floor: 'B1层', ids: ['store-hz-004', 'store-hz-011'] },
  ]);

  const changsha = await openNearby('changsha');
  changsha.toggleGuideMode();
  const csIfs = guideGroup(changsha.data.floorGuide, '长沙IFS（国金中心）');
  assert.ok(csIfs);
  assert.deepEqual(groupFloors(csIfs), [
    { floor: 'LG1（LG153）', ids: ['store-cs-004'] },
    { floor: 'LG1（LG154）', ids: ['store-cs-002'] },
  ]);

  const tianjin = await openNearby('tianjin');
  tianjin.toggleGuideMode();
  const tj = guideGroup(tianjin.data.floorGuide, '天津天河城购物中心');
  assert.ok(tj);
  assert.deepEqual(groupFloors(tj), [
    { floor: '1F、2F', ids: ['store-tj-001'] },
  ]);
});

test('路线与收藏：合并仅作用于多写法纯楼层，手工顺序与存储不变', async () => {
  const routeIds = ['store-bj-005', 'store-bj-011', 'store-bj-010'];
  const routePage = await openTrips('beijing', routeIds);
  assert.deepEqual(routePage.data.route.map((x) => x.id), routeIds);
  const routeGroup = routePage.data.routeGroups.find((g) => g.mall === '北京荟聚购物中心');
  assert.ok(routeGroup);
  assert.deepEqual(groupFloors(routeGroup), [
    { floor: '2F', ids: ['store-bj-005', 'store-bj-011', 'store-bj-010'] },
  ]);

  const suzhouRoute = ['store-su-003', 'store-su-001', 'store-su-002'];
  const suzhouPage = await openTrips('suzhou', suzhouRoute);
  const suzhouGroup = suzhouPage.data.routeGroups.find((g) => g.mall === '苏州中心星悦汇');
  assert.ok(suzhouGroup);
  assert.deepEqual(groupFloors(suzhouGroup), [
    { floor: '1F', ids: ['store-su-003', 'store-su-002'] },
    { floor: '1F（L124-125）', ids: ['store-su-001'] },
  ]);

  const wuhanRoute = ['store-wh-006', 'store-wh-007', 'store-wh-005'];
  const wuhanPage = await openTrips('wuhan', wuhanRoute);
  const wuhanGroup = wuhanPage.data.routeGroups.find((g) => g.mall === '武汉X118（潮流盒子）');
  assert.ok(wuhanGroup);
  assert.deepEqual(groupFloors(wuhanGroup), [
    { floor: '1F（L103）', ids: ['store-wh-007'] },
    { floor: '1F（L105）', ids: ['store-wh-005'] },
    { floor: '3楼', ids: ['store-wh-006'] },
  ]);

  const memory = trips.createMemoryStorage();
  memory.setItem(
    trips.STORAGE_KEY,
    JSON.stringify({
      version: 1,
      cities: { suzhou: { favorites: ['store-su-001', 'store-su-003', 'store-su-002'], route: [] } },
    })
  );
  const instance = trips.create({ storage: memory });
  instance.update('suzhou', rawStores('suzhou'));
  const favGroups = instance.getFavoriteGroups();
  assert.equal(favGroups.length, 1);
  assert.deepEqual(groupFloors(favGroups[0]), [
    { floor: '1F', ids: ['store-su-003', 'store-su-002'] },
    { floor: '1F（L124-125）', ids: ['store-su-001'] },
  ]);
  assert.deepEqual(instance.getFavorites(), ['store-su-001', 'store-su-003', 'store-su-002']);
});

test('全量真实门店：仅多写法纯楼层商场变化，门店不丢不重、原文与分组顺序保持', async () => {
  const cities = national.listCities().map((item) => item.id);
  const newGroups = [];
  const oldGroups = [];
  const inputByMall = {};
  const rawById = {};
  for (const city of cities) {
    const raw = rawStores(city);
    for (const store of raw) rawById[store.id] = store;
    const page = await openNearby(city);
    page.toggleGuideMode();
    for (const group of page.data.floorGuide) {
      newGroups.push({
        mall: group.mall,
        count: group.count,
        floors: group.floors.map((f) => ({
          floor: f.floor,
          ids: f.stores.map((s) => s.id),
          rawFloors: f.stores.map((s) => s.floor),
        })),
      });
    }
    const oldMalls = [];
    const oldByMall = Object.create(null);
    for (const store of page.data.stores) {
      const groupMall = mallGroup.groupMallName(store.mall, city);
      let group = oldByMall[groupMall];
      if (!group) {
        group = { mall: groupMall, floors: [], byFloor: Object.create(null) };
        oldByMall[groupMall] = group;
        oldMalls.push(group);
        inputByMall[groupMall] = [];
      }
      inputByMall[groupMall].push(store.id);
      const floor = floorOrder.floorText(store);
      let floorGroup = group.byFloor[floor];
      if (!floorGroup) {
        floorGroup = { floor, ids: [] };
        group.byFloor[floor] = floorGroup;
        group.floors.push(floorGroup);
      }
      floorGroup.ids.push(store.id);
    }
    oldMalls.sort((a, b) => floorOrder.compareText(a.mall, b.mall));
    oldMalls.forEach((group) =>
      group.floors.sort((a, b) => floorOrder.compareFloor(a.floor, b.floor))
    );
    for (const group of oldMalls) {
      oldGroups.push({
        mall: group.mall,
        count: group.floors.reduce((sum, f) => sum + f.ids.length, 0),
        floors: group.floors.map((f) => ({ floor: f.floor, ids: f.ids.slice() })),
      });
    }
  }
  newGroups.sort((a, b) => floorOrder.compareText(a.mall, b.mall));
  oldGroups.sort((a, b) => floorOrder.compareText(a.mall, b.mall));

  const totalStores = Object.keys(rawById).length;
  assert.ok(totalStores > 0);
  assert.equal(oldGroups.length, newGroups.length, '商场分组数量不变');
  const oldFlat = oldGroups.flatMap((g) => g.floors.flatMap((f) => f.ids));
  const newFlat = newGroups.flatMap((g) => g.floors.flatMap((f) => f.ids));
  assert.equal(oldFlat.length, totalStores);
  assert.equal(newFlat.length, totalStores);
  assert.equal(new Set(newFlat).size, totalStores, '全量门店无重复');
  assert.deepEqual(newFlat.slice().sort(), oldFlat.slice().sort(), '全量门店无遗漏');

  const changedMalls = [];
  for (let i = 0; i < oldGroups.length; i++) {
    const oldGroup = oldGroups[i];
    const newGroup = newGroups[i];
    assert.equal(newGroup.mall, oldGroup.mall);
    assert.equal(newGroup.count, oldGroup.count);
    // 每个楼层组内保持 sortStores 后的原始输入顺序（逐组验证，不再按旧文本展平）。
    const mallInput = inputByMall[newGroup.mall];
    assert.equal(mallInput.length, newGroup.count);
    for (const floorGroup of newGroup.floors) {
      const expectedIds = mallInput.filter((id) => {
        const rawFloor = floorOrder.floorText({ floor: rawById[id].floor });
        if (floorGroup.floor === '楼层待确认') return rawFloor === '楼层待确认';
        const info = floorOrder.floorGroupInfo(rawFloor);
        if (info.mergeable && info.label === floorGroup.floor) return true;
        return rawFloor === floorGroup.floor;
      });
      assert.deepEqual(
        floorGroup.ids,
        expectedIds,
        '组内保持原始输入顺序：' + newGroup.mall + '/' + floorGroup.floor
      );
    }
    assert.deepEqual(
      newGroup.floors.flatMap((f) => f.ids).slice().sort(),
      mallInput.slice().sort(),
      '商场内门店无丢失或重复：' + newGroup.mall
    );
    const ranks = newGroup.floors.map((f) => floorOrder.floorRank(f.floor));
    assert.deepEqual(ranks, ranks.slice().sort((a, b) => a - b), '楼层排序保持递增：' + oldGroup.mall);
    for (const floorGroup of newGroup.floors) {
      for (let j = 0; j < floorGroup.ids.length; j++) {
        const id = floorGroup.ids[j];
        assert.equal(
          floorGroup.rawFloors[j],
          rawById[id].floor,
          '卡片原楼层文本保留：' + id
        );
      }
    }
    if (newGroup.floors.length !== oldGroup.floors.length) {
      changedMalls.push(newGroup.mall);
      // 变化只发生在多种等价纯单层写法之间：合并后的标题为规范纯楼层
      for (const floorGroup of newGroup.floors) {
        if (!oldGroup.floors.some((f) => f.floor === floorGroup.floor)) {
          assert.equal(floorGroup.floor, floorOrder.floorGroupInfo(floorGroup.floor).label);
          assert.equal(floorOrder.floorGroupInfo(floorGroup.floor).mergeable, true);
          const rawFloors = new Set(floorGroup.rawFloors);
          assert.ok(rawFloors.size >= 2, '合并组应包含至少两种原始写法：' + newGroup.mall);
          for (const rawFloor of rawFloors) {
            assert.equal(
              floorOrder.floorGroupInfo(rawFloor).label,
              floorGroup.floor,
              '合并组内写法应等价：' + newGroup.mall + ' ' + rawFloor
            );
          }
        }
      }
    } else {
      // 未变化商场：楼层标题必须与旧分组逐字一致，禁止无伙伴归一化
      assert.deepEqual(
        newGroup.floors.map((f) => f.floor),
        oldGroup.floors.map((f) => f.floor),
        '未发生多写法合并的商场不得归一化标题：' + newGroup.mall
      );
    }
  }
  assert.deepEqual(
    changedMalls.slice().sort(),
    [
      '五角场万达广场',
      '北京荟聚购物中心',
      '小寨银泰百货（银泰城）',
      '杭州大悦城',
      '深圳前海壹方城',
      '苏州中心星悦汇',
    ].sort(),
    '仅存在多种等价纯楼层写法的 6 个商场发生变化'
  );

  const byMall = Object.fromEntries(newGroups.map((g) => [g.mall, g]));
  assert.deepEqual(
    byMall['小寨银泰百货（银泰城）'].floors.map((f) => [f.floor, f.ids]),
    [['1F', ['store-xa-007', 'store-xa-006']]]
  );
  assert.deepEqual(
    byMall['北京荟聚购物中心'].floors.map((f) => [f.floor, f.ids]),
    [['2F', ['store-bj-005', 'store-bj-010', 'store-bj-011']]]
  );
  assert.deepEqual(
    byMall['深圳前海壹方城'].floors.map((f) => [f.floor, f.ids]),
    [['B2', ['store-sz-001', 'store-sz-004', 'store-sz-008', 'store-sz-011']]]
  );
  assert.deepEqual(
    byMall['杭州大悦城'].floors.map((f) => [f.floor, f.ids]),
    [['B1', ['store-hz-005', 'store-hz-015']]]
  );
  assert.deepEqual(
    byMall['五角场万达广场'].floors.map((f) => [f.floor, f.ids]),
    [['B1', ['store-sh-072', 'store-sh-048']]]
  );
  assert.deepEqual(
    byMall['苏州中心星悦汇'].floors.map((f) => [f.floor, f.ids]),
    [
      ['1F', ['store-su-002', 'store-su-003']],
      ['1F（L124-125）', ['store-su-001']],
    ]
  );
  // 保护商场：标题逐字保留，分区不丢
  assert.deepEqual(
    byMall['王府井喜悦购物中心'].floors.map((f) => [f.floor, f.ids]),
    [['B2（P50/51）', ['store-bj-017']], ['B2F', ['store-bj-003']]]
  );
  assert.deepEqual(
    byMall['微博IN跨次元引力场（微博IN钻石中心）'].floors.map((f) => f.floor),
    ['1F（1011）', '1F（1013，塑唐玩具内）']
  );
  assert.deepEqual(
    byMall['武汉X118（潮流盒子）'].floors.map((f) => f.floor),
    ['1F（L103）', '1F（L105）', '3楼']
  );
  assert.deepEqual(
    byMall['动漫星城'].floors.map((f) => f.floor),
    [
      '东区负二层',
      '东区负二楼',
      '东区B2F（E2048-2049、2053）',
      '东区负一层（E1107A-A1、ED001-002号商铺）',
      '东区负一层（E1167-1169、E1159-1163）；西区负二层（W247）',
    ]
  );
  assert.deepEqual(
    byMall['大中华国际交易广场'].floors.map((f) => f.floor),
    ['负一楼', 'GF', 'GF（120号商铺）']
  );
  assert.ok(byMall['静安大悦城（北座）']);
  assert.ok(byMall['静安大悦城（南座）']);
  assert.ok(byMall['湖滨银泰in77 B区']);
  assert.ok(byMall['湖滨银泰in77 C1区']);
  assert.ok(byMall['湖滨银泰in77 C2区']);
  assert.deepEqual(
    byMall['怀德万象汇'].floors.map((f) => [f.floor, f.ids]),
    [['待确认（铺位B2008、AB249）', ['store-sz-013']]]
  );
  assert.deepEqual(
    byMall['杭州工联CC次元站'].floors.map((f) => [f.floor, f.ids]),
    [
      ['地下2层（221、222号铺位）', ['store-hz-007']],
      ['B2', ['store-hz-018']],
      ['B2（次元站）', ['store-hz-014']],
      ['B1层', ['store-hz-004', 'store-hz-011']],
    ]
  );
  assert.ok(byMall['壹方天地A区']);
  assert.ok(byMall['壹方天地C区']);
  assert.ok(byMall['厦门万象城']);
  assert.ok(byMall['厦门万象城（二期）']);
  assert.ok(byMall['美罗城']);
  assert.ok(byMall['TPY中心']);
  assert.ok(byMall['国金街']);
  assert.ok(byMall['长沙IFS（国金中心）']);
});
