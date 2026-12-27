import test from 'node:test';
import assert from 'node:assert/strict';
import { check, buildLinkReport, isManualReviewUrl } from '../scripts/check-links.mjs';

const XHS_URL = 'https://www.xiaohongshu.com/explore/65a1b2c3d4e5f6a7b8c9d0e1';
const WX_URL = 'https://mp.weixin.qq.com/s/AbCdEfGh1234567890';
const NORMAL_URL = 'https://www.thepaper.cn/newsDetail_forward_1';

test('link check 人工复核域名判定：小红书/公众号及子域/短链命中，其他公开链接不命中', () => {
  for (const url of [
    XHS_URL,
    'https://xiaohongshu.com/explore/65a1b2c3d4e5f6a7b8c9d0e1',
    'https://xhslink.com/a/abc',
    WX_URL,
    'https://mp.weixin.qq.com/s?__biz=MzA',
    'https://weixin.qq.com/x',
  ]) {
    assert.equal(isManualReviewUrl(url), true, url);
  }
  for (const url of [NORMAL_URL, 'https://www.xiaohongshu.com.evil.example/a', 'https://example.com/weixin.qq.com', 'not a url']) {
    assert.equal(isManualReviewUrl(url), false, url);
  }
});

test('link check 受限来源零网络请求并标记 manual_review，普通公开链接仍发起检查', async () => {
  const calls = [];
  const fetchImpl = async (url) => {
    calls.push(url);
    return { ok: true, status: 200 };
  };
  const xhs = await check(XHS_URL, 1000, fetchImpl);
  const wx = await check(WX_URL, 1000, fetchImpl);
  const normal = await check(NORMAL_URL, 1000, fetchImpl);
  assert.deepEqual(calls, [NORMAL_URL]);
  assert.equal(xhs.manual_review, true);
  assert.equal(xhs.ok, false);
  assert.equal(xhs.blocked, false);
  assert.equal(xhs.status, null);
  assert.equal(wx.manual_review, true);
  assert.equal(wx.ok, false);
  assert.equal(wx.blocked, false);
  assert.equal(normal.ok, true);
  assert.equal(normal.manual_review, false);
  assert.equal(normal.status, 200);
});

test('link check 报告：manual_review 单独归类，不混入 ok/blocked/unreachable', () => {
  const report = buildLinkReport(
    [
      { url: XHS_URL, ok: false, blocked: false, manual_review: true, status: null, error: 'manual_review_required', ms: 0 },
      { url: WX_URL, ok: false, blocked: false, manual_review: true, status: null, error: 'manual_review_required', ms: 0 },
      { url: NORMAL_URL, ok: true, blocked: false, manual_review: false, status: 200, ms: 10 },
      { url: 'https://baike.baidu.com/x', ok: false, blocked: true, manual_review: false, status: 403, ms: 10 },
      { url: 'https://down.example/x', ok: false, blocked: false, manual_review: false, status: null, error: 'timeout', ms: 10 },
    ],
    '2026-12-28T00:00:00.000Z'
  );
  assert.equal(report.total, 5);
  assert.equal(report.ok, 1);
  assert.deepEqual(report.manual_review.map((r) => r.url), [WX_URL, XHS_URL]);
  assert.deepEqual(report.blocked.map((r) => r.url), ['https://baike.baidu.com/x']);
  assert.deepEqual(report.unreachable.map((r) => r.url), ['https://down.example/x']);
});
