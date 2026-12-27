import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { loadData } from '../scripts/lib/io.mjs';
import { issueToSubmission, computeIssueLabels } from '../scripts/lib/issue.mjs';
import { validateSubmission } from '../scripts/lib/validate.mjs';

const require = createRequire(import.meta.url);
const lib = require('../cloudfunctions/submitStoreIssue/lib.js');
const { createHandler } = require('../cloudfunctions/submitStoreIssue/handler.js');

const data = loadData();
const NOW = new Date('2026-12-26T12:00:00Z');

function notFound(id) {
  const err = new Error(`document.get:fail document with _id ${id} does not exist`);
  err.errCode = -1;
  err.errMsg = err.message;
  return err;
}

function clone(value) {
  return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
}

function makeDb() {
  const collections = new Map();
  function bucket(name) {
    if (!collections.has(name)) collections.set(name, new Map());
    return collections.get(name);
  }
  function collectionApi(name) {
    return {
      doc(id) {
        return {
          async get() {
            const entry = bucket(name).get(id);
            if (!entry) throw notFound(id);
            return { data: { ...clone(entry), _id: id } };
          },
          async set({ data }) {
            bucket(name).set(id, clone(data));
          },
          async remove() {
            bucket(name).delete(id);
          },
        };
      },
    };
  }
  return {
    collection: collectionApi,
    async runTransaction(fn) {
      return fn({ collection: collectionApi });
    },
  };
}

function makeHarness() {
  const calls = [];
  const cloud = {
    getWXContext: () => ({ OPENID: 'test-openid' }),
    openapi: {
      security: {
        msgSecCheck: async () => ({ errCode: 0, result: { suggest: 'pass' } }),
      },
    },
  };
  const httpsRequest = async (method, url, headers, body) => {
    calls.push({ method, url, headers, body });
    return {
      status: 201,
      body: JSON.stringify({ number: 77, html_url: 'https://github.com/shendeguize/arkmap/issues/77' }),
    };
  };
  const handler = createHandler({
    cloud,
    db: makeDb(),
    httpsRequest,
    env: {
      GITHUB_ISSUE_TOKEN: 'test-token',
      GITHUB_REPO: 'shendeguize/arkmap',
      OPENID_HASH_SALT: 'test-salt',
      ARKMAP_SILENT_ERRORS: '1',
    },
    now: () => NOW,
    sleep: async () => {},
  });
  return { handler, calls };
}

function baseEvent(overrides = {}) {
  return {
    type: 'new-store',
    city: 'shanghai',
    name: '无坐标测试谷店',
    mall: '测试商场',
    floor: '2F',
    address: '上海市黄浦区测试路 1 号',
    arknights_level: 'some',
    product_types: ['official_goods'],
    visited_at: '2026-12-20',
    source_url: 'https://example.com/address-intake',
    source_type: 'web_note',
    privacy_ack: true,
    requestId: 'req-address-12345678',
    ...overrides,
  };
}

function issueFromCall(call, number = 77) {
  const payload = JSON.parse(call.body);
  return {
    number,
    title: payload.title,
    body: payload.body,
    labels: payload.labels.map((name) => ({ name })),
    html_url: `https://github.com/shendeguize/arkmap/issues/${number}`,
    user: { login: 'tester' },
    created_at: '2026-12-26T10:00:00Z',
  };
}

test('地址报料：new-store 无坐标可进入 Issue，但缺坐标不可直接发布', async () => {
  const { handler, calls } = makeHarness();
  const res = await handler.main(baseEvent());
  assert.equal(res.ok, true);
  assert.equal(calls.length, 1);
  const payload = JSON.parse(calls[0].body);
  assert.match(payload.body, /### 地址\n上海市黄浦区测试路 1 号/);
  assert.ok(!/### 纬度|### 经度/.test(payload.body), '无坐标时不得伪造纬度/经度字段');

  const { submission } = issueToSubmission(issueFromCall(calls[0]));
  assert.equal(submission.type, 'new-store');
  assert.equal(submission.latitude, undefined);
  assert.equal(submission.longitude, undefined);

  const validation = validateSubmission(submission, data, { now: NOW });
  assert.equal(validation.valid, false, '缺坐标的新增门店不得直接发布');
  assert.ok(validation.errors.some((e) => /latitude|longitude/.test(e)));

  const labels = computeIssueLabels(submission, validation, payload.labels);
  assert.ok(labels.add.includes('help/need-location'));
  assert.ok(labels.add.includes('status/community-reported'));
  assert.ok(!labels.add.includes('status/ready'));
});

test('地址报料：move 无坐标可进入 Issue，但缺坐标不可直接发布', async () => {
  const { handler, calls } = makeHarness();
  const res = await handler.main(
    baseEvent({
      type: 'move',
      store_id: 'store-sh-001',
      name: '',
      address: '上海市黄浦区新地址 1 号',
      requestId: 'req-address-move-1234',
    })
  );
  assert.equal(res.ok, true);
  assert.equal(calls.length, 1);
  const payload = JSON.parse(calls[0].body);
  assert.match(payload.body, /### 新地址\n上海市黄浦区新地址 1 号/);
  assert.ok(!/### 新纬度|### 新经度/.test(payload.body), '无坐标时不得伪造新纬度/新经度字段');

  const { submission } = issueToSubmission(issueFromCall(calls[0]));
  assert.equal(submission.type, 'move');
  assert.equal(submission.latitude, undefined);
  assert.equal(submission.longitude, undefined);

  const validation = validateSubmission(submission, data, { now: NOW });
  assert.equal(validation.valid, false, '缺坐标的搬迁不得直接发布');
  assert.ok(validation.errors.some((e) => /latitude|longitude/.test(e)));

  const labels = computeIssueLabels(submission, validation, payload.labels);
  assert.ok(labels.add.includes('help/need-location'));
  assert.ok(labels.add.includes('status/community-reported'));
  assert.ok(!labels.add.includes('status/ready'));
});

test('坐标兼容：成对坐标可报料且可校验通过，半对坐标被拒绝', async () => {
  assert.deepEqual(
    lib.validateInput(baseEvent({ latitude: 31.2385, longitude: 121.484 })),
    []
  );
  assert.ok(
    lib.validateInput(baseEvent({ latitude: 31.2385 })).includes('经纬度必须成对填写')
  );
  assert.ok(
    lib.validateInput(baseEvent({ longitude: 121.484 })).includes('经纬度必须成对填写')
  );

  const { handler, calls } = makeHarness();
  const ok = await handler.main(baseEvent({ latitude: 31.2385, longitude: 121.484 }));
  assert.equal(ok.ok, true);
  const { submission } = issueToSubmission(issueFromCall(calls[0]));
  assert.equal(submission.latitude, 31.2385);
  assert.equal(submission.longitude, 121.484);
  const validation = validateSubmission(submission, data, { now: NOW });
  assert.deepEqual(validation.errors, []);

  const half = await handler.main(
    baseEvent({ requestId: 'req-address-half-1234', latitude: 31.2385 })
  );
  assert.equal(half.ok, false);
  assert.equal(half.code, 'VALIDATION_FAILED');
  assert.ok(half.message.includes('经纬度必须成对填写'));
  assert.equal(calls.length, 1, '半对坐标不得创建 Issue');
});

test('地址仍为必填：new-store 与 move 缺地址被拒绝', () => {
  assert.ok(lib.validateInput(baseEvent({ address: '' })).includes('请填写地址'));
  assert.ok(
    lib.validateInput(
      baseEvent({
        type: 'move',
        store_id: 'store-sh-001',
        name: '',
        address: '',
        requestId: 'req-address-move-empty',
      })
    ).includes('搬迁请填写新地址')
  );
});
