import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { loadData } from '../scripts/lib/io.mjs';
import { validateSubmission } from '../scripts/lib/validate.mjs';
import { issueToSubmission } from '../scripts/lib/issue.mjs';

const require = createRequire(import.meta.url);
const lib = require('../cloudfunctions/submitStoreIssue/lib.js');
const { createHandler } = require('../cloudfunctions/submitStoreIssue/handler.js');
const data = loadData();
const NOW = new Date('2026-12-26T12:00:00Z');

function makeDb() {
  const collections = new Map();
  return {
    collection(name) {
      if (!collections.has(name)) collections.set(name, new Map());
      const map = collections.get(name);
      return {
        doc(id) {
          return {
            async get() {
              if (!map.has(id)) throw new Error('not found');
              return { data: map.get(id) };
            },
            async set({ data: value }) {
              map.set(id, value);
            },
          };
        },
      };
    },
    _collections: collections,
  };
}

function makeHarness(options = {}) {
  const db = makeDb();
  const calls = [];
  let githubStatus = options.githubStatus || 201;
  const cloud = {
    getWXContext: () => ({ OPENID: options.openid || 'test-openid' }),
    openapi: {
      security: {
        msgSecCheck: async () =>
          options.securityResponse || { errCode: 0, result: { suggest: 'pass' } },
      },
    },
  };
  const httpsRequest = async (method, url, headers, body) => {
    calls.push({ method, url, headers, body });
    if (options.failFirstGithub && calls.length === 1) {
      return { status: 500, body: '{}' };
    }
    return {
      status: githubStatus,
      body: JSON.stringify({ number: 42, html_url: 'https://github.com/shendeguize/arkmap/issues/42' }),
    };
  };
  const handler = createHandler({
    cloud,
    db,
    httpsRequest,
    env: {
      GITHUB_ISSUE_TOKEN: 'test-token',
      GITHUB_REPO: 'shendeguize/arkmap',
      OPENID_HASH_SALT: 'test-salt',
      ARKMAP_SILENT_ERRORS: '1',
      ...(options.env || {}),
    },
    now: () => NOW,
    sleep: async () => {},
  });
  return { handler, db, calls };
}

function baseEvent(overrides = {}) {
  return {
    type: 'new-store',
    city: 'shanghai',
    name: '云函数测试谷店',
    mall: '测试商场',
    floor: '2F',
    address: '上海市黄浦区测试路 1 号',
    latitude: 31.2385,
    longitude: 121.484,
    coordinate_precision: 'mall',
    arknights_level: 'some',
    product_types: ['pass', 'official_goods'],
    box_nos: ['52.0'],
    visited_at: '2026-12-20',
    source_url: 'https://example.com/cloud-e2e',
    source_type: 'web_note',
    notes: '云函数模拟测试',
    privacy_ack: true,
    requestId: 'req-12345678',
    ...overrides,
  };
}

function payloadToIssue(call, number = 42) {
  const payload = JSON.parse(call.body);
  return {
    number,
    title: payload.title,
    body: payload.body,
    labels: payload.labels.map((name) => ({ name })),
    html_url: `https://github.com/shendeguize/arkmap/issues/${number}`,
    user: { login: 'shendeguize' },
    created_at: '2026-12-26T10:00:00Z',
  };
}

test('云函数：合法投稿创建 GitHub Issue，且 Issue 正文可被 intake 解析并校验', async () => {
  const { handler, calls } = makeHarness();
  const result = await handler.main(baseEvent());
  assert.equal(result.ok, true);
  assert.equal(result.issue_number, 42);
  assert.equal(calls.length, 1);
  const payload = JSON.parse(calls[0].body);
  assert.ok(payload.labels.includes('type/new-store'));
  assert.ok(payload.labels.includes('source/miniprogram'));
  assert.ok(payload.labels.includes('status/community-reported'));
  assert.ok(payload.labels.includes('city/shanghai'));
  assert.ok(payload.body.includes('### 门店名称'));
  assert.ok(payload.body.includes('### 隐私确认'));

  const issue = payloadToIssue(calls[0]);
  const { submission } = issueToSubmission(issue);
  assert.equal(submission.type, 'new-store');
  assert.equal(submission.name, '云函数测试谷店');
  assert.equal(submission.source_url, 'https://example.com/cloud-e2e');
  assert.deepEqual(submission.product_types, ['pass', 'official_goods']);
  assert.deepEqual(submission.box_nos, ['52.0']);
  assert.equal(submission.privacy_ack, true);
  const validation = validateSubmission(submission, data, { now: NOW });
  assert.deepEqual(validation.errors, []);
});

test('云函数：同一 requestId 幂等，不重复创建 Issue', async () => {
  const { handler, calls } = makeHarness();
  const first = await handler.main(baseEvent());
  const second = await handler.main(baseEvent());
  assert.equal(first.ok, true);
  assert.equal(second.ok, true);
  assert.equal(second.duplicate, true);
  assert.equal(calls.length, 1);
});

test('云函数：同一 OpenID 每日超过 5 次被限流', async () => {
  const { handler, calls } = makeHarness();
  for (let i = 0; i < 5; i++) {
    const res = await handler.main(baseEvent({ requestId: `req-limit-${i}-xxxx` }));
    assert.equal(res.ok, true, `第 ${i + 1} 次应成功`);
  }
  const sixth = await handler.main(baseEvent({ requestId: 'req-limit-5-xxxx' }));
  assert.equal(sixth.ok, false);
  assert.equal(sixth.code, 'RATE_LIMITED');
  assert.equal(calls.length, 5);
});

test('云函数：隐私字段在创建 Issue 前被拒绝', async () => {
  const { handler, calls } = makeHarness();
  const res = await handler.main(baseEvent({ notes: '店主手机号 13800138000' }));
  assert.equal(res.ok, false);
  assert.equal(res.code, 'VALIDATION_FAILED');
  assert.ok(res.message.includes('隐私'));
  assert.equal(calls.length, 0);
});

test('云函数：内容安全接口判定风险时拒绝创建 Issue', async () => {
  const { handler, calls } = makeHarness({ securityResponse: { errCode: 87014 } });
  const res = await handler.main(baseEvent());
  assert.equal(res.ok, false);
  assert.equal(res.code, 'INTERNAL_ERROR');
  assert.ok(res.message.includes('内容安全检测未通过'));
  assert.equal(calls.length, 0);
});

test('云函数：GitHub API 首次 500 时重试一次', async () => {
  const { handler, calls } = makeHarness({ failFirstGithub: true });
  const res = await handler.main(baseEvent());
  assert.equal(res.ok, true);
  assert.equal(calls.length, 2);
});

test('云函数：搬迁投稿正文可被 intake 解析为 move', async () => {
  const { handler, calls } = makeHarness();
  const res = await handler.main(
    baseEvent({
      type: 'move',
      store_id: 'store-sh-001',
      name: '',
      address: '上海市黄浦区新地址 1 号',
      latitude: 31.2388,
      longitude: 121.4844,
      requestId: 'req-move-12345678',
    })
  );
  assert.equal(res.ok, true);
  const issue = payloadToIssue(calls[0], 43);
  const { submission } = issueToSubmission(issue);
  assert.equal(submission.type, 'move');
  assert.equal(submission.store_id, 'store-sh-001');
  assert.equal(submission.address, '上海市黄浦区新地址 1 号');
  assert.equal(submission.feedback_type, 'move');
  const validation = validateSubmission(submission, data, { now: NOW });
  assert.deepEqual(validation.errors, []);
});

test('云函数：目击投稿正文可被 intake 解析并映射盒号', async () => {
  const { handler, calls } = makeHarness();
  const res = await handler.main(
    baseEvent({
      type: 'observation',
      store_id: 'store-sh-001',
      name: '',
      product_types: ['pass'],
      box_nos: ['52.0'],
      requestId: 'req-obs-12345678',
    })
  );
  assert.equal(res.ok, true);
  const issue = payloadToIssue(calls[0], 44);
  const { submission } = issueToSubmission(issue);
  assert.equal(submission.type, 'observation');
  assert.equal(submission.store_id, 'store-sh-001');
  assert.deepEqual(submission.box_nos, ['52.0']);
  const validation = validateSubmission(submission, data, { now: NOW });
  assert.deepEqual(validation.errors, []);
});
