import test from 'node:test';
import assert from 'node:assert/strict';
import { todayString, shanghaiDayOf } from '../scripts/lib/validate.mjs';
import { applySubmissionToData, countPublishedOnDay } from '../scripts/lib/apply.mjs';

function reviewData(publishedAtList) {
  return {
    stores: publishedAtList.map((published_at, i) => ({
      id: `store-test-${i}`,
      review: { published_at },
    })),
    observations: [],
    boxes: [],
  };
}

test('发布额度按上海自然日统计，时间戳保持绝对时间', () => {
  // 2026-12-27T15:59:59Z = 上海 2026-12-27 23:59:59
  // 2026-12-27T16:00:00Z = 上海 2026-12-28 00:00:00
  // 2026-12-28T00:00:00Z = 上海 2026-12-28 08:00:00（UTC 午夜不切日）
  assert.equal(todayString(new Date('2026-12-27T15:59:59Z')), '2026-12-27');
  assert.equal(todayString(new Date('2026-12-27T16:00:00Z')), '2026-12-28');
  assert.equal(todayString(new Date('2026-12-28T00:00:00Z')), '2026-12-28');
  assert.equal(shanghaiDayOf('2026-12-27T15:59:59Z'), '2026-12-27');
  assert.equal(shanghaiDayOf('2026-12-27T16:00:00Z'), '2026-12-28');
  assert.equal(shanghaiDayOf('2026-12-28T00:00:00Z'), '2026-12-28');
  assert.equal(shanghaiDayOf('2026-12-28'), '2026-12-28');
  assert.equal(shanghaiDayOf(undefined), '');

  const data = reviewData([
    '2026-12-27T15:59:59Z',
    '2026-12-27T16:00:00Z',
    '2026-12-28T00:00:00Z',
    '2026-12-27',
  ]);
  assert.equal(countPublishedOnDay(data, '2026-12-27'), 2);
  assert.equal(countPublishedOnDay(data, '2026-12-28'), 2);
  assert.equal(countPublishedOnDay(reviewData([]), '2026-12-28'), 0);
});

test('applySubmissionToData 写入的审核时间戳保持绝对时间且可按上海自然日计数', () => {
  const now = new Date('2026-12-27T16:30:00Z'); // 上海 2026-12-28 00:30，UTC 仍为 12-27
  const data = {
    stores: [],
    observations: [],
    boxes: [],
    catalog: { boxes: [] },
  };
  const applied = applySubmissionToData(
    {
      type: 'new-store',
      city: 'shanghai',
      name: '测试上海自然日谷店',
      mall: '测试商场',
      floor: '2F',
      address: '上海市黄浦区测试路 1 号',
      latitude: 31.2385,
      longitude: 121.484,
      coordinate_precision: 'mall',
      arknights_level: 'some',
      product_types: ['official_goods'],
      visited_at: '2026-12-20',
      source_url: 'https://example.com/note',
      source_type: 'web_note',
      privacy_ack: true,
    },
    data,
    {
      issue: {
        number: 901,
        title: '测试',
        html_url: 'https://github.com/example/example/issues/901',
        user: { login: 'tester' },
        created_at: '2026-12-27T15:30:00Z',
      },
      reviewer: 'tester',
      today: todayString(now),
      now: now.toISOString(),
    }
  );
  assert.equal(applied.ok, true);
  const store = applied.changes.find((c) => c.path.startsWith('data/stores/')).content;
  assert.equal(store.last_verified_at, '2026-12-28');
  // 审核时间戳保持绝对 UTC ISO，不被改成上海本地日期。
  assert.equal(store.review.published_at, '2026-12-27T16:30:00.000Z');
  assert.equal(countPublishedOnDay({ stores: [store], observations: [] }, '2026-12-28'), 1);
  assert.equal(countPublishedOnDay({ stores: [store], observations: [] }, '2026-12-27'), 0);
});
