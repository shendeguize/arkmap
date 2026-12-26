import test from 'node:test';
import assert from 'node:assert/strict';
import { loadData, readJson } from '../scripts/lib/io.mjs';
import { validateData, validateManifest } from '../scripts/lib/validate.mjs';
import { PATHS } from '../scripts/lib/constants.mjs';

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

test('manifest 符合 Schema', () => {
  const manifest = readJson(PATHS.manifest);
  const result = validateManifest(manifest);
  assert.deepEqual(result.errors, []);
  const data = loadData();
  const visibleShanghai = data.stores.filter(
    (s) =>
      s.city === 'shanghai' &&
      ['corroborated', 'reviewed', 'published', 'dormant'].includes(s.verification) &&
      s.status !== 'closed'
  ).length;
  assert.equal(manifest.counts.stores, data.stores.length);
  assert.equal(manifest.counts.observations, data.observations.length);
  assert.equal(manifest.cities.shanghai.store_count, visibleShanghai);
  assert.equal(manifest.catalog.box_count, data.boxes.length);
});

test('拒绝明显越界或错误坐标', () => {
  const data = loadData();
  const broken = structuredClone(data);
  broken.stores[0].latitude = 39.9;
  broken.stores[0].longitude = 116.4;
  const result = validateData(broken, { now: new Date('2026-12-26T12:00:00Z') });
  assert.ok(result.errors.some((e) => e.includes('不在 上海 范围内')));
});
