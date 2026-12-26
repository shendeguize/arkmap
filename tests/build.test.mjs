import test from 'node:test';
import assert from 'node:assert/strict';
import { freshnessFor } from '../scripts/build-datasets.mjs';
import { haversineKm, formatDistance, isInBounds } from '../scripts/lib/geo.mjs';
import { stableStringify, sha256, uniqueSources } from '../scripts/lib/io.mjs';

test('新鲜度按 24 小时/7 天/30 天分级', () => {
  const now = new Date('2026-12-26T12:00:00Z');
  assert.equal(freshnessFor('2026-12-26', now), 'recent');
  assert.equal(freshnessFor('2026-12-22', now), 'recent-intel');
  assert.equal(freshnessFor('2026-12-01', now), 'confirm-before-visit');
  assert.equal(freshnessFor('2024-09-12', now), 'historical');
});

test('距离计算与格式化', () => {
  const d = haversineKm(31.2370814, 121.4832523, 31.235026, 121.473636);
  assert.ok(d > 0.8 && d < 1.2);
  const far = haversineKm(31.2370814, 121.4832523, 31.300013, 121.515213);
  assert.match(formatDistance(far), /公里/);
  assert.match(formatDistance(0.2), /米/);
});

test('上海范围判断', () => {
  assert.equal(isInBounds(31.23, 121.47, { minLat: 30.6, maxLat: 31.9, minLng: 120.8, maxLng: 122.2 }), true);
  assert.equal(isInBounds(39.9, 116.4, { minLat: 30.6, maxLat: 31.9, minLng: 120.8, maxLng: 122.2 }), false);
});

test('稳定序列化与来源去重', () => {
  assert.equal(stableStringify({ b: 1, a: 2 }), '{"a":2,"b":1}');
  assert.equal(sha256('arkmap').length, 64);
  const sources = uniqueSources([
    { url: 'https://a.example/1' },
    { url: 'https://a.example/1' },
    { url: 'https://a.example/2' },
  ]);
  assert.equal(sources.length, 2);
});
