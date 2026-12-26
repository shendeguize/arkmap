import test from 'node:test';
import assert from 'node:assert/strict';
import { loadData, readJson } from '../scripts/lib/io.mjs';
import { validateData, validateManifest } from '../scripts/lib/validate.mjs';
import { PATHS } from '../scripts/lib/constants.mjs';

test('首版上海数据通过 Schema 与自定义校验', () => {
  const data = loadData();
  const result = validateData(data, { now: new Date('2026-12-26T12:00:00Z') });
  assert.deepEqual(result.errors, []);
  assert.equal(result.stats.stores, 50);
  assert.equal(result.stats.visible_stores, 30);
  assert.equal(result.stats.community_reported, 20);
  assert.equal(result.stats.observations, 16);
  assert.equal(result.stats.boxes, 7);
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
  assert.equal(manifest.counts.stores, 50);
  assert.equal(manifest.cities.shanghai.store_count, 30);
  assert.equal(manifest.catalog.box_count, 7);
});

test('拒绝明显越界或错误坐标', () => {
  const data = loadData();
  const broken = structuredClone(data);
  broken.stores[0].latitude = 39.9;
  broken.stores[0].longitude = 116.4;
  const result = validateData(broken, { now: new Date('2026-12-26T12:00:00Z') });
  assert.ok(result.errors.some((e) => e.includes('不在 上海 范围内')));
});
