import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  createWxMock,
  flush,
  loadMiniModule,
  loadPage,
} from './helpers/miniprogram-harness.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const MINI = path.join(ROOT, 'miniprogram');
const PAGE_DIR = path.join(MINI, 'pages/trips');
const WXML = fs.readFileSync(path.join(PAGE_DIR, 'trips.wxml'), 'utf8');
const WXSS = fs.readFileSync(path.join(PAGE_DIR, 'trips.wxss'), 'utf8');
const AREA_HINT = '位置为大致区域，到附近后请按地址查找';

function event(dataset, value) {
  const out = { currentTarget: { dataset: dataset || {} } };
  if (value !== undefined) out.detail = { value };
  return out;
}

async function openTrips(options = {}) {
  const mock = options.wxMock || createWxMock({ storage: options.storage || {} });
  const loaded = loadPage('pages/trips/trips.js', {
    wxMock: mock,
    config: options.config || { dataBaseUrl: '' },
    appData: { city: options.appCity || 'beijing' },
  });
  await loaded.page.onLoad(options.query || {});
  await flush(2);
  return { ...loaded, mock };
}

test('WXML：三个直接导航入口旁均带大致区域提示绑定，样式沿用现有色板且不遮挡', () => {
  const navButtons = WXML.match(/bindtap="openLocation"/g) || [];
  assert.equal(navButtons.length, 3, '应有收藏、路线、目录三个导航入口');
  const hintMatches = WXML.split(AREA_HINT).length - 1;
  assert.equal(hintMatches, 3, '三个导航入口旁各显示一次精简提示');
  assert.equal((WXML.match(/wx:if="\{\{item\.isAreaLocation\}\}"/g) || []).length, 3);
  assert.ok(!/item\.coordinate_precision\s*===/.test(WXML), '模板只按页面计算的布尔值展示');
  assert.match(WXSS, /\.area-hint\s*\{/);
  assert.match(WXSS, /\.area-hint\s*\{[^}]*color:\s*#984309/);
});

test('实测新店 store-bj-018（area）：路线、收藏、目录均提示，其他精度阴性，导航参数不变', async () => {
  const national = loadMiniModule('utils/national.js');
  const areaStore = national.store('store-bj-018');
  assert.equal(areaStore.coordinate_precision, 'area');
  const cityStores = national.city('beijing').cityPkg.stores;
  const storePrecision = cityStores.find((s) => s.coordinate_precision === 'store');
  const mallPrecision = cityStores.find((s) => s.coordinate_precision === 'mall');
  assert.ok(storePrecision && mallPrecision, '应存在其他精度门店用于阴性对照');

  const storage = {
    'arkmap:currentCity': 'beijing',
    'arkmap:trips.v1': JSON.stringify({
      version: 1,
      cities: {
        beijing: {
          favorites: [areaStore.id, storePrecision.id],
          route: [areaStore.id, storePrecision.id, mallPrecision.id],
        },
      },
    }),
  };
  const { page, calls, storage: store } = await openTrips({
    query: { city: 'beijing', tab: 'route' },
    storage,
  });

  // 旧路线恢复且顺序不变
  assert.deepEqual(page.data.route.map((x) => x.id), [areaStore.id, storePrecision.id, mallPrecision.id]);
  const routeById = Object.fromEntries(page.data.route.map((x) => [x.id, x]));
  assert.equal(routeById[areaStore.id].isAreaLocation, true);
  assert.equal(routeById[storePrecision.id].isAreaLocation, false);
  assert.equal(routeById[mallPrecision.id].isAreaLocation, false);

  // 收藏列表
  const favById = Object.fromEntries(page.data.favorites.map((x) => [x.id, x]));
  assert.equal(favById[areaStore.id].isAreaLocation, true);
  assert.equal(favById[storePrecision.id].isAreaLocation, false);

  // 目录列表
  const dirById = Object.fromEntries(page.data.directory.map((x) => [x.id, x]));
  assert.equal(dirById[areaStore.id].isAreaLocation, true);
  assert.equal(dirById[storePrecision.id].isAreaLocation, false);
  assert.equal(dirById[mallPrecision.id].isAreaLocation, false);

  // 直接导航行为不变：坐标/名称/地址/缩放原样，不触发定位
  page.openLocation(event({ id: areaStore.id }));
  assert.equal(calls.openLocation.length, 1);
  assert.equal(calls.openLocation[0].latitude, Number(areaStore.latitude));
  assert.equal(calls.openLocation[0].longitude, Number(areaStore.longitude));
  assert.equal(calls.openLocation[0].name, areaStore.name);
  assert.equal(calls.openLocation[0].address, areaStore.address);
  assert.equal(calls.openLocation[0].scale, 16);
  assert.equal(calls.getLocation.length, 0);

  // 不写存储协议：仍只存门店 ID，不含精度字段
  const saved = store.get('arkmap:trips.v1');
  assert.equal(typeof saved, 'string');
  assert.ok(!/coordinate_precision|coordinatePrecision|isAreaLocation/.test(saved));
  assert.deepEqual(JSON.parse(saved).cities.beijing.route, [areaStore.id, storePrecision.id, mallPrecision.id]);

  // 切换其他城市不串用提示
  page.selectCity(event({ city: 'shanghai' }));
  await flush(2);
  assert.equal(page.data.city, 'shanghai');
  assert.equal(page.data.route.some((x) => x.isAreaLocation), false);
});

test('精度透传：utils/trips.js 内存门店保留 coordinate_precision，旧数据缺省不报错', () => {
  const trips = loadMiniModule('utils/trips.js');
  const storage = trips.createMemoryStorage();
  const instance = trips.create({ storage });
  instance.update('beijing', [
    {
      id: 'store-bj-018',
      name: '测试区域店',
      latitude: 39.94,
      longitude: 116.43,
      coordinate_precision: 'area',
    },
    {
      id: 'store-bj-001',
      name: '测试精确店',
      latitude: 39.9,
      longitude: 116.4,
      coordinate_precision: 'store',
    },
    {
      id: 'store-bj-099',
      name: '旧数据缺省店',
      latitude: 39.91,
      longitude: 116.41,
    },
  ]);
  instance.toggleStop('store-bj-018');
  instance.toggleStop('store-bj-001');
  instance.toggleStop('store-bj-099');
  const state = instance.getState();
  assert.deepEqual(state.route, ['store-bj-018', 'store-bj-001', 'store-bj-099']);
  assert.equal(instance.storePrecision ? instance.storePrecision('store-bj-018') : undefined, 'area');
  assert.equal(instance.storePrecision ? instance.storePrecision('store-bj-001') : undefined, 'store');
  assert.equal(instance.storePrecision ? instance.storePrecision('store-bj-099') : undefined, '');
  // 存储仍为纯 ID 列表
  const raw = JSON.parse(storage.getItem(trips.STORAGE_KEY));
  assert.deepEqual(raw, {
    version: 1,
    cities: { beijing: { favorites: [], route: ['store-bj-018', 'store-bj-001', 'store-bj-099'] } },
  });
});

test('迁址旧址即使标注 area 也不显示提示且不提供导航', async () => {
  const oldStore = {
    id: 'store-sh-049',
    name: 'Animate（大学路店）',
    city: 'shanghai',
    city_name: '上海',
    mall: '大学路',
    floor: '待确认',
    address: '上海市杨浦区大学路288号',
    latitude: 31.3,
    longitude: 121.5,
    coordinate_precision: 'area',
    status: 'open',
    last_verified_at: '2026-12-26',
  };
  const mock = createWxMock({
    storage: {
      'arkmap:currentCity': 'shanghai',
      'arkmap:trips.v1': JSON.stringify({
        version: 1,
        cities: { shanghai: { favorites: [], route: [oldStore.id] } },
      }),
    },
  });
  mock.wx.getDeviceInfo = () => ({ platform: 'devtools' });
  const loaded = loadPage('pages/trips/trips.js', {
    wxMock: mock,
    config: { dataBaseUrl: '' },
    appData: { city: 'shanghai' },
  });
  const national = loadMiniModule('utils/national.js');
  const original = national.city;
  national.city = (city) => {
    const result = original(city);
    result.cityPkg.stores = result.cityPkg.stores.map((store) =>
      store.id === oldStore.id ? oldStore : store
    );
    return result;
  };
  try {
    await loaded.page.onLoad({ city: 'shanghai', tab: 'route' });
    await flush(2);
    const item = loaded.page.data.route[0];
    assert.equal(item.id, oldStore.id);
    assert.equal(item.stale, true);
    assert.equal(item.hasCoords, false);
    assert.equal(item.isAreaLocation, false);
    assert.equal(loaded.page.data.directory.some((x) => x.id === oldStore.id), false);
  } finally {
    national.city = original;
  }
});
