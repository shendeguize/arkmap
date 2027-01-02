import test from 'node:test';
import assert from 'node:assert/strict';
import { loadData, readJson } from '../scripts/lib/io.mjs';
import { validateData, validateManifest, partitionDataByCity } from '../scripts/lib/validate.mjs';
import { PATHS, CITY_BOUNDS } from '../scripts/lib/constants.mjs';

function shanghaiPointOutside(bounds) {
  const sh = CITY_BOUNDS.shanghai;
  const candidates = [
    [sh.minLat + 0.01, (sh.minLng + sh.maxLng) / 2],
    [sh.maxLat - 0.01, (sh.minLng + sh.maxLng) / 2],
    [(sh.minLat + sh.maxLat) / 2, sh.minLng + 0.01],
    [(sh.minLat + sh.maxLat) / 2, sh.maxLng - 0.01],
    [sh.minLat + 0.05, sh.maxLng - 0.05],
    [sh.maxLat - 0.05, sh.minLng + 0.05],
    [31.2304, 121.4737],
  ];
  for (const [lat, lng] of candidates) {
    const inShanghai = lat >= sh.minLat && lat <= sh.maxLat && lng >= sh.minLng && lng <= sh.maxLng;
    const inTarget = lat >= bounds.minLat && lat <= bounds.maxLat && lng >= bounds.minLng && lng <= bounds.maxLng;
    if (inShanghai && !inTarget) return [lat, lng];
  }
  return null;
}

test('首版上海数据通过 Schema 与自定义校验', () => {
  const data = loadData();
  const result = validateData(data, { now: new Date('2026-12-26T12:00:00Z') });
  assert.deepEqual(result.errors, []);
  const visible = data.stores.filter((s) =>
    ['corroborated', 'reviewed', 'published', 'dormant'].includes(s.verification)
  ).length;
  const community = data.stores.filter((s) => s.verification === 'community-reported').length;
  assert.equal(result.stats.stores, data.stores.length);
  assert.equal(result.stats.visible_stores, visible);
  assert.equal(result.stats.community_reported, community);
  assert.equal(result.stats.observations, data.observations.length);
  assert.equal(result.stats.boxes, data.boxes.length);
  assert.ok(data.stores.length >= 50);
  assert.ok(visible >= 30);
  assert.ok(data.observations.length >= 16);
  assert.ok(data.boxes.length >= 7);
});

test('多来源印证门店至少有两个独立来源', () => {
  const data = loadData();
  for (const store of data.stores) {
    if (store.verification === 'corroborated') {
      const urls = new Set(store.sources.map((s) => s.url));
      assert.ok(urls.size >= 2, `${store.id} 应有至少两个独立来源`);
    }
  }
});

test('manifest 符合 Schema 且与上海分区快照一致', () => {
  const manifest = readJson(PATHS.manifest);
  const result = validateManifest(manifest);
  assert.deepEqual(result.errors, []);
  const data = loadData();
  const shanghai = partitionDataByCity(data, 'shanghai');
  const snapshotResult = validateData(shanghai, { now: new Date('2026-12-26T12:00:00Z') });
  assert.deepEqual(snapshotResult.errors, [], '上海分区快照须通过完整分区校验');
  const visibleShanghai = shanghai.stores.filter(
    (s) =>
      ['corroborated', 'reviewed', 'published', 'dormant'].includes(s.verification) &&
      s.status !== 'closed'
  );
  const visibleShanghaiIds = new Set(visibleShanghai.map((s) => s.id));
  const visibleShanghaiObservations = shanghai.observations.filter((o) =>
    visibleShanghaiIds.has(o.store_id)
  );
  assert.ok(
    visibleShanghai.length < shanghai.stores.length,
    '上海源数据应保留待核/闭店门店用于验证公开计数'
  );
  assert.ok(
    visibleShanghaiObservations.length < shanghai.observations.length,
    '上海源数据应保留关联隐藏门店的目击用于验证公开计数'
  );
  assert.equal(manifest.counts.stores, visibleShanghai.length);
  assert.equal(manifest.counts.visible_stores, visibleShanghai.length);
  assert.equal(manifest.counts.observations, visibleShanghaiObservations.length);
  assert.equal(manifest.cities.shanghai.store_count, visibleShanghai.length);
  assert.equal(manifest.catalog.box_count, shanghai.boxes.length);
});

test('拒绝明显越界或错误坐标：显式选择上海门店，同时全国库按各自城市校验', () => {
  const data = loadData();
  const shanghaiStore = data.stores.find((s) => s.city === 'shanghai');
  assert.ok(shanghaiStore, '数据中应有上海门店');
  const broken = structuredClone(data);
  const target = broken.stores.find((s) => s.id === shanghaiStore.id);
  target.latitude = 39.9;
  target.longitude = 116.4;
  const result = validateData(broken, { now: new Date('2026-12-26T12:00:00Z') });
  assert.ok(result.errors.some((e) => e.includes('不在 上海 范围内')));

  // 分区校验同样执行边界规则，不因只取上海子集而跳过。
  const shanghai = partitionDataByCity(broken, 'shanghai');
  const snapshot = validateData(shanghai, { now: new Date('2026-12-26T12:00:00Z') });
  assert.ok(snapshot.errors.some((e) => e.includes('不在 上海 范围内')));

  // 排序变化不影响校验结论（不依赖 stores 顺序）。
  const reversed = structuredClone(broken);
  reversed.stores.reverse();
  const reversedResult = validateData(reversed, { now: new Date('2026-12-26T12:00:00Z') });
  assert.deepEqual(reversedResult.errors, result.errors);
});

test('多城数据按门店所属城市校验坐标边界', () => {
  const data = loadData();
  for (const store of data.stores) {
    if (store.city === 'shanghai') continue;
    const point = shanghaiPointOutside(CITY_BOUNDS[store.city]);
    assert.ok(point, `城市 ${store.city} 应存在上海范围内且不在本城边界的测试坐标`);
    const [lat, lng] = point;
    const broken = structuredClone(data);
    const target = broken.stores.find((s) => s.id === store.id);
    target.latitude = lat;
    target.longitude = lng;
    const result = validateData(broken, { now: new Date('2026-12-26T12:00:00Z') });
    assert.ok(
      result.errors.some((e) => e.includes(`[store ${store.id}]`) && e.includes('范围内')),
      `非上海门店 ${store.id}（${store.city}）坐标写入上海 (${lat}, ${lng}) 应被拒绝`
    );
  }
});
