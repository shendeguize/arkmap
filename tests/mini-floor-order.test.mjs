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

const BASE = 'https://cdn.example.test/arkmap';

function previewMock(options = {}) {
  const mock = createWxMock(options);
  mock.wx.getDeviceInfo = () => ({ platform: 'devtools' });
  return mock;
}

function event(dataset) {
  return { currentTarget: { dataset: dataset || {} } };
}

function saveWxMock(storage = {}) {
  const mock = createWxMock({ storage });
  mock.wx.getDeviceInfo = () => ({ platform: 'devtools' });
  return mock;
}

async function openNearby(city) {
  const mock = previewMock({});
  const { page, calls } = loadPage('pages/nearby/nearby.js', {
    wxMock: mock,
    config: { dataBaseUrl: BASE, cloudEnv: 'dev-env' },
    appData: { city: city || 'shanghai' },
  });
  page.onLoad();
  await flush(3);
  return { page, calls };
}

async function openTrips(query, storage = {}, appCity = 'guangzhou') {
  const mock = saveWxMock(storage);
  const loaded = loadPage('pages/trips/trips.js', {
    wxMock: mock,
    config: { dataBaseUrl: '' },
    appData: { city: appCity },
  });
  await loaded.page.onLoad(query || {});
  await flush(2);
  return { ...loaded, mock };
}

test('楼层解析：中文负层、前置区域、中文数字与原文保留', () => {
  const cases = [
    ['东区B2F（E2048-2049、2053）', -2],
    ['东区负一层（E1107A-A1、ED001-002号商铺）', -1],
    ['东区负二楼', -2],
    ['西区负二层', -2],
    ['三楼', 3],
    ['L3', 3],
    ['3F', 3],
    ['1层', 1],
    ['十层', 10],
    ['十一层', 11],
    ['二十层', 20],
    ['负十层', -10],
    ['地下十一层', -11],
    ['B1', -1],
    ['B1F', -1],
    ['B1层', -1],
    ['B2', -2],
    ['B2F', -2],
    ['B2层', -2],
    ['一层（L166）', 1],
    ['L1', 1],
    ['L2层（2F11T号商铺）', 2],
    ['地下2层（221、222号铺位）', -2],
    ['1F', 1],
    ['1楼', 1],
    ['2F', 2],
    ['5F', 5],
  ];
  for (const [text, rank] of cases) {
    assert.equal(floorOrder.floorRank(text), rank, text);
    assert.equal(floorOrder.parseFloor(text).raw, text, '应保留原文：' + text);
    assert.equal(floorOrder.parseFloor(text).known, true, text);
  }
  // 目标门店与同类中文/前置区域格式的完整楼层原文不得被改写
  const gzStores = national.city('guangzhou').cityPkg.stores;
  const byId = Object.fromEntries(gzStores.map((s) => [s.id, s]));
  assert.equal(byId['store-gz-014'].floor, '东区B2F（E2048-2049、2053）');
  assert.equal(byId['store-gz-015'].floor, '东区负一层（E1167-1169、E1159-1163）；西区负二层（W247）');
  assert.equal(byId['store-gz-016'].floor, '东区负二楼');
  assert.equal(byId['store-gz-024'].floor, '东区负一层（E1107A-A1、ED001-002号商铺）');
  for (const id of ['store-gz-014', 'store-gz-015', 'store-gz-016', 'store-gz-024']) {
    assert.equal(byId[id].mall, '动漫星城', '四店应同属动漫星城商场：' + id);
  }
});

test('楼层解析：忽略铺号/非楼层数字，多楼层取首个明确楼层，未知/夹层不乱改', () => {
  // 铺号里的数字/字母不能当作楼层
  assert.equal(floorOrder.floorRank('待确认（铺位B-243/245）'), floorOrder.UNKNOWN_RANK);
  assert.equal(floorOrder.floorRank('待确认（B馆112/212）'), floorOrder.UNKNOWN_RANK);
  assert.equal(floorOrder.floorRank('东区B2F（E2048-2049、2053）'), -2);
  assert.equal(floorOrder.floorRank('4F（红中庭 4006-4012 铺位）'), 4);
  assert.equal(floorOrder.floorRank('1F（01层08号）'), 1);
  assert.equal(floorOrder.floorRank('B1（G135）'), -1);
  assert.equal(floorOrder.floorRank('B1（中一街负一楼）'), -1);
  assert.equal(floorOrder.floorRank('L2（L2-34B）'), 2);
  assert.equal(floorOrder.floorRank('L2层（2F11T号商铺）'), 2);

  // 多楼层按首个明确楼层
  assert.equal(
    floorOrder.floorRank('东区负一层（E1167-1169、E1159-1163）；西区负二层（W247）'),
    -1
  );
  assert.equal(floorOrder.floorRank('1F、2F'), 1);
  assert.equal(floorOrder.floorRank('1F、2F（L1023、L2023）'), 1);

  // 夹层/未明示层/商场层/待确认保持未知，不被猜测成楼层
  for (const text of ['夹层', '待确认', '待确认（B馆112/212）', 'A层（A033-39）', 'BF（LB25）', 'B层（145铺）', 'GF', 'G层', 'LG', 'LG1（LG153）', 'LG2', 'LG层', 'UG层', '', null, undefined]) {
    assert.equal(floorOrder.floorRank(text), floorOrder.UNKNOWN_RANK, String(text));
  }
  assert.equal(floorOrder.parseFloor('夹层').known, false);
  assert.equal(floorOrder.parseFloor('夹层').raw, '夹层');
  assert.equal(floorOrder.parseFloor('').rank, floorOrder.UNKNOWN_RANK);

  // 排序：地下从深到浅 → 地上递增 → 未知末尾，原文保留
  const floorList = [
    '待确认',
    '5F',
    'L3',
    '东区B2F（E2048-2049、2053）',
    '3楼',
    '东区负一层（E1107A-A1、ED001-002号商铺）',
    '夹层',
    '1层',
    '东区负二楼',
    '西区负二层',
  ];
  const sorted = [...floorList].sort(floorOrder.compareFloor);
  const ranks = sorted.map((x) => floorOrder.floorRank(x));
  assert.deepEqual(ranks, [...ranks].sort((a, b) => a - b));
  assert.deepEqual(sorted.slice(0, 4).map((x) => floorOrder.floorRank(x)), [-2, -2, -2, -1]);
  assert.ok(sorted.indexOf('1层') < sorted.indexOf('L3'));
  assert.ok(sorted.indexOf('L3') < sorted.indexOf('5F'));
  assert.ok(sorted.indexOf('东区B2F（E2048-2049、2053）') < sorted.indexOf('东区负一层（E1107A-A1、ED001-002号商铺）'));
  assert.ok(sorted.indexOf('东区负一层（E1107A-A1、ED001-002号商铺）') < sorted.indexOf('1层'));
  assert.deepEqual(sorted.slice(-2).map((x) => floorOrder.floorRank(x)), [floorOrder.UNKNOWN_RANK, floorOrder.UNKNOWN_RANK]);
  assert.equal(new Set(sorted).size, floorList.length, '排序不得丢失或改写原文');
  assert.ok(floorOrder.compareFloor('夹层', '1F') > 0);
  assert.ok(floorOrder.compareFloor('待确认', '5F') > 0);
  assert.ok(floorOrder.compareFloor('B2F', 'B1F') < 0);
  assert.ok(floorOrder.compareFloor('B1', '1F') < 0);
  assert.ok(floorOrder.compareFloor('1F', '2F') < 0);
  assert.ok(floorOrder.compareFloor('10F', '11F') < 0);
});

test('商场楼层整理：商场分组、B2在B1前、地上递增、未知末尾、原文与组内顺序保留', () => {
  const stores = [
    { id: 's-unknown', mall: 'M商场', floor: '待确认' },
    { id: 's-b2', mall: 'M商场', floor: '东区B2F（E2048-2049、2053）' },
    { id: 's-5', mall: 'M商场', floor: '5F' },
    { id: 's-b1', mall: 'M商场', floor: '东区负一层（E1107A-A1、ED001-002号商铺）' },
    { id: 's-3', mall: 'M商场', floor: '三楼' },
    { id: 's-mezz', mall: 'M商场', floor: '夹层' },
    { id: 's-1', mall: 'M商场', floor: '1层' },
    { id: 's-other', mall: 'A商场', floor: 'B1层' },
    { id: 's-b2-2', mall: 'M商场', floor: '西区负二层' },
  ];
  const groups = trips.groupByMallFloor(
    stores.map((s) => s.id),
    stores
  );
  assert.deepEqual(groups.map((g) => g.mall), ['A商场', 'M商场']);
  assert.equal(groups[1].count, 8);
  assert.deepEqual(
    groups[1].floors.map((f) => f.floor),
    [
      '东区B2F（E2048-2049、2053）',
      '西区负二层',
      '东区负一层（E1107A-A1、ED001-002号商铺）',
      '1层',
      '三楼',
      '5F',
      '夹层',
      '楼层待确认',
    ]
  );
  assert.deepEqual(groups[1].floors[0].ids, ['s-b2']);
  assert.deepEqual(groups[1].floors[1].ids, ['s-b2-2']);
  assert.deepEqual(groups[1].floors[2].ids, ['s-b1']);
  assert.deepEqual(groups[1].floors[6].ids, ['s-mezz']);
  assert.deepEqual(groups[1].floors[7].ids, ['s-unknown']);
  // 同商场同楼层（真实广州门店）按传入 ID 顺序保留；四店同属动漫星城组
  const gz = national.city('guangzhou').cityPkg.stores;
  const gzById = Object.fromEntries(gz.map((s) => [s.id, s]));
  const gzGroups = trips.groupByMallFloor(['store-gz-015', 'store-gz-014', 'store-gz-016', 'store-gz-024'], gzById);
  assert.equal(gzGroups.length, 1);
  const dmxc = gzGroups.find((g) => g.mall === '动漫星城');
  assert.ok(dmxc);
  assert.equal(dmxc.count, 4);
  assert.deepEqual(dmxc.floors.map((f) => f.floor), [
    '东区负二楼',
    '东区B2F（E2048-2049、2053）',
    '东区负一层（E1107A-A1、ED001-002号商铺）',
    '东区负一层（E1167-1169、E1159-1163）；西区负二层（W247）',
  ]);
  assert.deepEqual(dmxc.floors.map((f) => floorOrder.floorRank(f.floor)), [-2, -2, -1, -1]);
  assert.deepEqual(dmxc.floors[0].ids, ['store-gz-016']);
  assert.deepEqual(dmxc.floors[1].ids, ['store-gz-014']);
  assert.deepEqual(dmxc.floors[2].ids, ['store-gz-024']);
  assert.deepEqual(dmxc.floors[3].ids, ['store-gz-015']);
  const toIds = (floors) => floors.reduce((acc, f) => acc.concat(f.ids), []).sort();
  assert.deepEqual(toIds(dmxc.floors), ['store-gz-014', 'store-gz-015', 'store-gz-016', 'store-gz-024']);
});

test('真实附近页导览：广州目标门店按楼层正确排序，B2在B1前、地上递增、未知末尾且保留原文', async () => {
  const { page } = await openNearby('guangzhou');
  assert.equal(page.data.city, 'guangzhou');
  page.toggleGuideMode();
  assert.equal(page.data.guideMode, true);
  const guide = page.data.floorGuide;
  assert.ok(guide.length > 0);
  const total = guide.reduce((sum, g) => sum + g.count, 0);
  assert.equal(total, page.data.stores.length, '导览不应丢失门店');
  const dmxc = guide.find((g) => g.mall === '动漫星城');
  assert.ok(dmxc, '应包含动漫星城');
  assert.equal(dmxc.count, 5);
  const dmxcFloors = dmxc.floors.map((f) => f.floor);
  assert.deepEqual(dmxcFloors, [
    '东区负二层',
    '东区负二楼',
    '东区B2F（E2048-2049、2053）',
    '东区负一层（E1107A-A1、ED001-002号商铺）',
    '东区负一层（E1167-1169、E1159-1163）；西区负二层（W247）',
  ]);
  assert.deepEqual(dmxc.floors.map((f) => floorOrder.floorRank(f.floor)), [-2, -2, -2, -1, -1]);
  assert.equal(dmxc.floors[0].stores[0].id, 'store-gz-025');
  assert.equal(dmxc.floors[0].stores[0].floor, '东区负二层');
  assert.equal(dmxc.floors[1].stores[0].id, 'store-gz-016');
  assert.equal(dmxc.floors[1].stores[0].floor, '东区负二楼');
  assert.equal(dmxc.floors[2].stores[0].id, 'store-gz-014');
  assert.equal(dmxc.floors[2].stores[0].floor, '东区B2F（E2048-2049、2053）');
  assert.equal(dmxc.floors[3].stores[0].id, 'store-gz-024');
  assert.equal(dmxc.floors[3].stores[0].floor, '东区负一层（E1107A-A1、ED001-002号商铺）');
  assert.equal(dmxc.floors[4].stores[0].id, 'store-gz-015');
  assert.equal(dmxc.floors[4].stores[0].floor, '东区负一层（E1167-1169、E1159-1163）；西区负二层（W247）');
  // 旧分组「动漫星城（东区）」已并入同一动漫星城组，不再存在
  assert.equal(guide.find((g) => g.mall === '动漫星城（东区）'), undefined);
  const guideIds = guide.reduce(
    (acc, g) => acc.concat(g.floors.reduce((a, f) => a.concat(f.stores.map((s) => s.id)), []), []),
    []
  );
  for (const id of ['store-gz-014', 'store-gz-015', 'store-gz-016', 'store-gz-024', 'store-gz-025']) {
    assert.ok(guideIds.includes(id), '导览应可达 ' + id);
  }
  // 窗外商场：正佳广场 2F 在 5F 前，样式/状态仍用原文
  const zhengjia = guide.find((g) => g.mall === '正佳广场');
  assert.ok(zhengjia);
  assert.deepEqual(zhengjia.floors.map((f) => f.floor), ['2F', '5F（501铺 5052、5053、5054号商铺）']);
  // 未知楼层在已知楼层之后（永庆坊待确认不排在已知层前）
  const yongqing = guide.find((g) => g.mall === '永庆坊');
  assert.ok(yongqing);
  assert.deepEqual(yongqing.floors.map((f) => f.floor), ['楼层待确认']);
  assert.equal(yongqing.floors[0].stores[0].floor, '待确认');

  // 上海美罗城：B1、1F 在未知楼层前，未知末尾且原文保留在 store 上
  const sh = await openNearby('shanghai');
  sh.page.toggleGuideMode();
  const meiluo = sh.page.data.floorGuide.find((g) => g.mall === '美罗城');
  assert.ok(meiluo);
  const meiluoFloors = meiluo.floors.map((f) => f.floor);
  assert.deepEqual(meiluoFloors, ['B1', '1F', '楼层待确认']);
  assert.equal(meiluo.floors[2].stores[0].floor, '待确认');
});

test('真实路线页整理：routeGroups 按商场楼层整理，手工路线/存储/导出/分享顺序不变', async () => {
  const gzStores = national.city('guangzhou').cityPkg.stores;
  const ids = ['store-gz-015', 'store-gz-016', 'store-gz-014', 'store-gz-013', 'store-gz-012', 'store-gz-011'];
  const storage = {
    'arkmap:trips.v1': JSON.stringify({
      version: 1,
      cities: { guangzhou: { favorites: [], route: ids } },
    }),
  };
  const { page, storage: store } = await openTrips({ city: 'guangzhou', tab: 'route' }, storage, 'guangzhou');
  assert.equal(page.data.city, 'guangzhou');
  assert.deepEqual(page.data.route.map((item) => item.id), ids, '页面路线必须保持用户手工顺序');
  assert.equal(page.data.routeCount, ids.length);
  // 只读整理：按商场分组，同商场按楼层排序，组内保留路线原顺序
  const groups = page.data.routeGroups;
  assert.ok(Array.isArray(groups));
  const allIds = groups.reduce((acc, g) => acc.concat(g.floors.reduce((a, f) => a.concat(f.ids), [])), []);
  assert.equal(allIds.length, ids.length);
  const dmxc = groups.find((g) => g.mall === '动漫星城');
  assert.ok(dmxc);
  assert.equal(dmxc.count, 3);
  assert.deepEqual(dmxc.floors.map((f) => f.floor), [
    '东区负二楼',
    '东区B2F（E2048-2049、2053）',
    '东区负一层（E1167-1169、E1159-1163）；西区负二层（W247）',
  ]);
  assert.deepEqual(dmxc.floors.map((f) => floorOrder.floorRank(f.floor)), [-2, -2, -1]);
  assert.deepEqual(dmxc.floors[0].ids, ['store-gz-016']);
  assert.deepEqual(dmxc.floors[1].ids, ['store-gz-014']);
  assert.deepEqual(dmxc.floors[2].ids, ['store-gz-015']);
  assert.equal(groups.find((g) => g.mall === '动漫星城（东区）'), undefined);
  // 同商场 2F 在 5F 前
  const zhengjia = groups.find((g) => g.mall === '正佳广场');
  assert.ok(zhengjia);
  assert.deepEqual(zhengjia.floors.map((f) => f.floor), ['2F', '5F（501铺 5052、5053、5054号商铺）']);
  assert.deepEqual(zhengjia.floors[0].ids, ['store-gz-012']);
  assert.deepEqual(zhengjia.floors[1].ids, ['store-gz-013']);
  // 原文保留在 route 项中
  const routeById = Object.fromEntries(page.data.route.map((item) => [item.id, item]));
  assert.equal(routeById['store-gz-014'].floor, '东区B2F（E2048-2049、2053）');
  assert.equal(routeById['store-gz-015'].floor, '东区负一层（E1167-1169、E1159-1163）；西区负二层（W247）');
  assert.equal(routeById['store-gz-016'].floor, '东区负二楼');
  // 路线内站点全部进入整理结果，且 014/015/016 同属动漫星城组
  const groupedIds = groups.reduce(
    (acc, g) => acc.concat(g.floors.reduce((a, f) => a.concat(f.ids), []), []),
    []
  );
  assert.deepEqual(groupedIds.slice().sort(), ['store-gz-011', 'store-gz-012', 'store-gz-013', 'store-gz-014', 'store-gz-015', 'store-gz-016']);

  // 手工上移下移仍由原路线顺序决定
  page.moveStop(event({ id: 'store-gz-016', delta: '-1' }));
  const movedOrder = ['store-gz-016', 'store-gz-015', 'store-gz-014', 'store-gz-013', 'store-gz-012', 'store-gz-011'];
  assert.deepEqual(page.data.route.map((item) => item.id), movedOrder);
  const stored = JSON.parse(store.get('arkmap:trips.v1')).cities.guangzhou.route;
  assert.deepEqual(stored, movedOrder);
  // 导出、分享顺序严格保持手工顺序
  page.toggleExport();
  const exported = JSON.parse(page.data.exportText);
  assert.deepEqual(exported.route, movedOrder);
  const share = page.buildSharePath();
  assert.equal(share.ok, true);
  assert.ok(page.data.sharePath.indexOf('route=' + movedOrder.join(',')) !== -1);
  // 手工顺序改变后，routeGroups 组内顺序跟着原始顺序，但楼层仍按排序
  const moved = page.data.routeGroups.find((g) => g.mall === '动漫星城');
  assert.deepEqual(moved.floors.map((f) => f.floor), [
    '东区负二楼',
    '东区B2F（E2048-2049、2053）',
    '东区负一层（E1167-1169、E1159-1163）；西区负二层（W247）',
  ]);
  assert.deepEqual(moved.floors[0].ids, ['store-gz-016']);
  assert.deepEqual(moved.floors[1].ids, ['store-gz-014']);
  assert.deepEqual(moved.floors[2].ids, ['store-gz-015']);
});

test('真实路线页整理：同商场同楼层组内保留路线原顺序，未知楼层末尾', async () => {
  const ids = ['store-sh-004', 'store-sh-001', 'store-sh-006', 'store-sh-042', 'store-sh-043', 'store-sh-059', 'store-sh-044'];
  const storage = {
    'arkmap:trips.v1': JSON.stringify({
      version: 1,
      cities: { shanghai: { favorites: ['store-sh-001', 'store-sh-044'], route: ids } },
    }),
  };
  const { page } = await openTrips({ city: 'shanghai', tab: 'route' }, storage, 'shanghai');
  assert.deepEqual(page.data.route.map((item) => item.id), ids, '页面路线必须保持手工顺序');
  const groups = page.data.routeGroups;
  const zx = groups.find((g) => g.mall === '百联ZX创趣场');
  assert.ok(zx);
  assert.deepEqual(zx.floors.map((f) => f.floor), ['1F', '4F']);
  assert.deepEqual(zx.floors[0].ids, ['store-sh-001', 'store-sh-006']);
  assert.deepEqual(zx.floors[1].ids, ['store-sh-004']);
  const meiluo = groups.find((g) => g.mall === '美罗城');
  assert.ok(meiluo);
  assert.deepEqual(meiluo.floors.map((f) => f.floor), ['B1', '1F', '楼层待确认']);
  assert.deepEqual(meiluo.floors[2].ids, ['store-sh-059']);
  const tpy = groups.find((g) => g.mall === 'TPY中心');
  assert.ok(tpy);
  assert.deepEqual(tpy.floors.map((f) => f.floor), ['B2']);
  assert.deepEqual(tpy.floors[0].ids, ['store-sh-044']);
});

test('路线整理：旧址/缺失门店不会使整理报错，且不改动路线原条目', async () => {
  const storage = {
    'arkmap:trips.v1': JSON.stringify({
      version: 1,
      cities: {
        guangzhou: {
          favorites: [],
          route: ['store-gz-015', 'store-gz-999', 'store-gz-014'],
        },
      },
    }),
  };
  const { page } = await openTrips({ city: 'guangzhou', tab: 'route' }, storage, 'guangzhou');
  // 缺失门店更新时按原逻辑清理，不导致整理报错
  assert.deepEqual(page.data.route.map((item) => item.id), ['store-gz-015', 'store-gz-014']);
  assert.ok(Array.isArray(page.data.routeGroups));
  const groupIds = page.data.routeGroups.reduce(
    (acc, g) => acc.concat(g.floors.reduce((a, f) => a.concat(f.ids), [])),
    []
  );
  assert.deepEqual(groupIds.sort(), ['store-gz-014', 'store-gz-015']);

  // 旧址条目（staleIds）保留在路线原顺序中，整理时跳过详情但仍不报错
  const memory = trips.createMemoryStorage();
  const gzStores = national.city('guangzhou').cityPkg.stores;
  memory.setItem(
    trips.STORAGE_KEY,
    JSON.stringify({
      version: 1,
      cities: { guangzhou: { favorites: [], route: ['store-gz-015', 'store-gz-999', 'store-gz-014'] } },
    })
  );
  const staleInstance = trips.create({ storage: memory });
  staleInstance.update('guangzhou', gzStores, { staleIds: ['store-gz-999'] });
  assert.deepEqual(staleInstance.getRoute(), ['store-gz-015', 'store-gz-999', 'store-gz-014']);
  const staleGroups = staleInstance.getRouteGroups();
  const staleIds = staleGroups.reduce(
    (acc, g) => acc.concat(g.floors.reduce((a, f) => a.concat(f.ids), [])),
    []
  );
  assert.deepEqual(staleIds.sort(), ['store-gz-014', 'store-gz-015']);
  // 收藏分组接口可用且不影响原顺序
  assert.deepEqual(staleInstance.getFavoriteGroups(), []);
});
