import test, { mock } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const geo = require('../miniprogram/utils/geo.js');
const search = require('../miniprogram/utils/search.js');
const bundled = require('../miniprogram/data/bundled.js');

test('小程序内置兜底数据包含首版城市、门店、盒号', () => {
  assert.ok(bundled.manifest.counts.stores >= 50);
  assert.equal(bundled.cities.shanghai.stores.length, bundled.manifest.cities.shanghai.store_count);
  assert.equal(bundled.cities.shanghai.store_count, bundled.manifest.cities.shanghai.store_count);
  assert.ok(bundled.cities.shanghai.stores.length >= 30);
  assert.ok(bundled.catalog.boxes.length >= 7);
  assert.ok(bundled.stores['store-sh-001']);
});

test('小程序本地距离与新鲜度计算', () => {
  const d = geo.haversineKm(31.2370814, 121.4832523, 31.235026, 121.473636);
  assert.ok(d > 0.8 && d < 1.2);
  assert.match(geo.formatDistance(d), /米|公里/);
  mock.timers.enable({ apis: ['Date'], now: Date.UTC(2026, 11, 27) });
  try {
    assert.equal(geo.freshness('2026-12-26').key, 'recent');
    assert.equal(geo.freshness('2024-09-12').key, 'historical');
  } finally {
    mock.timers.reset();
  }
});

test('小程序本地搜索门店、盒号与盒号关联门店', () => {
  const stores = bundled.cities.shanghai.stores;
  const boxes = bundled.catalog.boxes;
  const hit = search.searchStores(stores, '百联ZX');
  assert.ok(hit.some((s) => s.name.includes('三月兽')));
  const boxHits = search.searchBoxes(boxes, '52.0');
  assert.equal(boxHits.length, 1);
  assert.equal(boxHits[0].id, 'box-pass-52');
  const boxStores52 = search.storesForBox(bundled.cities.shanghai, 'box-pass-52');
  assert.deepEqual(boxStores52, [], '52.0 仅为品牌公告，无分店级证据，不关联门店');
  const boxStores54 = search.storesForBox(bundled.cities.shanghai, 'box-pass-54');
  assert.ok(boxStores54.some((s) => s.id === 'store-sh-051'));
});
