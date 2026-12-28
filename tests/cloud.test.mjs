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

function clone(value) {
  return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
}

// 与真实 wx-server-sdk / @cloudbase/database 一致的错误语义：
// - 文档不存在：errCode=-1，errMsg="document.get:fail document with _id <id> does not exist"
// - -502004 是集合数量超限（DATABASE_COLLECTION_EXCEED_LIMIT），属于服务异常
function notFoundError(id = 'doc') {
  const err = new Error(`document.get:fail document with _id ${id} does not exist`);
  err.errCode = -1;
  err.errMsg = err.message;
  return err;
}

function rejectReadOnlyId(data) {
  if (data && Object.prototype.hasOwnProperty.call(data, '_id')) {
    const err = new Error('document.set:fail 不能更新_id的值');
    err.errCode = -501001;
    err.errMsg = err.message;
    return err;
  }
  return null;
}

function conflictError() {
  const err = new Error('transaction conflict');
  err.errCode = 'DATABASE_TRANSACTION_CONFLICT';
  return err;
}

// 共享内存数据库 + 乐观事务 mock：多实例共用同一份数据。
// get() 复刻真实 SDK 返回带 _id 的文档；set() 复刻 SDK 拒绝写入 _id。
function makeDb(options = {}) {
  const collections = new Map();
  const hooks = options.hooks || {};
  const stats = { transactions: 0, conflicts: 0 };
  function bucket(name) {
    if (!collections.has(name)) collections.set(name, new Map());
    return collections.get(name);
  }
  function readState(name, id) {
    const entry = bucket(name).get(id);
    return entry ? { version: entry.version, data: { ...clone(entry.data), _id: id } } : null;
  }
  function commit(writes) {
    for (const w of writes) {
      const map = bucket(w.collection);
      if (w.remove) {
        map.delete(w.id);
        continue;
      }
      const prev = map.get(w.id);
      map.set(w.id, { version: (prev ? prev.version : 0) + 1, data: clone(w.data) });
    }
  }
  const db = {
    _collections: collections,
    _stats: stats,
    _snapshot(name) {
      return new Map([...bucket(name)].map(([id, e]) => [id, clone(e.data)]));
    },
    collection(name) {
      return {
        doc(id) {
          return {
            async get() {
              const entry = readState(name, id);
              if (!entry) throw notFoundError(id);
              return { data: clone(entry.data) };
            },
            async set({ data }) {
              const err = rejectReadOnlyId(data);
              if (err) throw err;
              commit([{ collection: name, id, data }]);
            },
            async remove() {
              commit([{ collection: name, id, remove: true }]);
            },
          };
        },
      };
    },
    async runTransaction(fn) {
      stats.transactions += 1;
      const reads = new Map();
      const writes = new Map();
      const tx = {
        collection(name) {
          return {
            doc(id) {
              return {
                async get() {
                  if (hooks.yield) await hooks.yield();
                  const entry = readState(name, id);
                  reads.set(`${name}\u0000${id}`, entry ? entry.version : 0);
                  if (!entry) throw notFoundError(id);
                  return { data: clone(entry.data) };
                },
                async set({ data }) {
                  if (hooks.yield) await hooks.yield();
                  const err = rejectReadOnlyId(data);
                  if (err) throw err;
                  writes.set(`${name}\u0000${id}`, { collection: name, id, data: clone(data) });
                },
                async remove() {
                  if (hooks.yield) await hooks.yield();
                  writes.set(`${name}\u0000${id}`, { collection: name, id, remove: true });
                },
              };
            },
          };
        },
      };
      if (hooks.beforeCommit) await hooks.beforeCommit(stats);
      const result = await fn(tx);
      for (const [key, version] of reads) {
        const [name, id] = key.split('\u0000');
        const current = bucket(name).get(id);
        const currentVersion = current ? current.version : 0;
        if (currentVersion !== version) {
          stats.conflicts += 1;
          throw conflictError();
        }
      }
      commit([...writes.values()]);
      return result;
    },
  };
  return db;
}

function makeHarness(options = {}) {
  const db = options.db || makeDb();
  const calls = [];
  let githubStatus = options.githubStatus || 201;
  const cloud = {
    getWXContext: () => ({ OPENID: options.openid !== undefined ? options.openid : 'test-openid' }),
    openapi: {
      security: {
        msgSecCheck: async (payload) => {
          if (options.securityHandler) return options.securityHandler(payload);
          return options.securityResponse || { errCode: 0, result: { suggest: 'pass' } };
        },
      },
    },
  };
  const httpsRequest = async (method, url, headers, body) => {
    calls.push({ method, url, headers, body });
    if (options.httpsHandler) return options.httpsHandler({ method, url, headers, body, calls });
    if (options.failFirstGithub && calls.length === 1) {
      return { status: 500, body: '{}' };
    }
    if (options.failStatuses && options.failStatuses[calls.length - 1] !== undefined) {
      return { status: options.failStatuses[calls.length - 1], body: '{}' };
    }
    return {
      status: githubStatus,
      body: JSON.stringify({ number: 42, html_url: 'https://github.com/shendeguize/arkmap/issues/42' }),
    };
  };
  const logs = [];
  const logger = options.logger || {
    error: (msg) => logs.push(msg),
    warn: (msg) => logs.push(msg),
    info: (msg) => logs.push(msg),
    log: (msg) => logs.push(msg),
  };
  const handler = createHandler({
    cloud,
    db,
    httpsRequest,
    logger,
    env: {
      GITHUB_ISSUE_TOKEN: 'test-token',
      GITHUB_REPO: 'shendeguize/arkmap',
      OPENID_HASH_SALT: 'test-salt',
      ARKMAP_SILENT_ERRORS: '1',
      ...(options.env || {}),
    },
    now: options.now || (() => NOW),
    sleep: async () => {},
  });
  return { handler, db, calls, logs };
}

function makeInstance(db, options = {}) {
  return makeHarness({ ...options, db });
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

test('云函数：GitHub API 首次 500 不重试以免重复创建 Issue', async () => {
  const { handler, calls } = makeHarness({ failFirstGithub: true });
  const res = await handler.main(baseEvent());
  assert.equal(res.ok, false);
  assert.equal(res.code, 'INTERNAL_ERROR');
  assert.equal(calls.length, 1);
});

test('云函数：GitHub API 429 时重试一次', async () => {
  const { handler, calls } = makeHarness({ failStatuses: [429] });
  const res = await handler.main(baseEvent());
  assert.equal(res.ok, true);
  assert.equal(calls.length, 2);
});

test('云函数：缺少 Token 时早拒并返回通用提示，不泄露配置名或令牌', async () => {
  const { handler } = makeHarness({ env: { GITHUB_ISSUE_TOKEN: '' } });
  const res = await handler.main(baseEvent());
  assert.equal(res.ok, false);
  assert.equal(res.code, 'INTERNAL_ERROR');
  assert.equal(res.message, '提交失败，请稍后重试');
  assert.ok(!res.message.includes('GITHUB_ISSUE_TOKEN'));
});

test('云函数：限流提示不再引导跳转 GitHub', async () => {
  const { handler } = makeHarness();
  for (let i = 0; i < 5; i++) {
    await handler.main(baseEvent({ requestId: `req-limit-${i}-xxxx` }));
  }
  const res = await handler.main(baseEvent({ requestId: 'req-limit-5-xxxx' }));
  assert.equal(res.code, 'RATE_LIMITED');
  assert.ok(!/GitHub/i.test(res.message));
});

test('云函数：并发同一 requestId 只创建一次 Issue', async () => {
  const { handler, calls } = makeHarness();
  const results = await Promise.all([handler.main(baseEvent()), handler.main(baseEvent())]);
  assert.equal(calls.length, 1);
  const dups = results.filter((r) => r.duplicate === true);
  assert.equal(dups.length, 1);
  assert.ok(results.every((r) => r.ok === true && r.issue_number === 42));
});

test('云函数：并发不同 requestId 不超过每日 5 次上限', async () => {
  const { handler, calls } = makeHarness();
  const results = await Promise.all(
    Array.from({ length: 8 }, (_, i) =>
      handler.main(baseEvent({ requestId: `req-concurrent-${i}-xxxx` }))
    )
  );
  assert.equal(results.filter((r) => r.ok).length, 5);
  assert.equal(results.filter((r) => r.code === 'RATE_LIMITED').length, 3);
  assert.equal(calls.length, 5);
});

test('云函数：幂等记录按 OpenID 隔离，其他用户复用同一 requestId 不会读到结果', async () => {
  const db = makeDb();
  const first = makeHarness({ db, openid: 'user-a' });
  const second = makeHarness({ db, openid: 'user-b' });
  const resA = await first.handler.main(baseEvent({ requestId: 'req-shared-12345678' }));
  const resB = await second.handler.main(baseEvent({ requestId: 'req-shared-12345678' }));
  assert.equal(resA.ok, true);
  assert.equal(resB.ok, true);
  assert.equal(resB.duplicate, undefined);
  assert.equal(first.calls.length + second.calls.length, 2);
});

test('云函数：并发相同 requestId 在不同 OpenID 下分别创建', async () => {
  const db = makeDb();
  const a = makeHarness({ db, openid: 'user-a' });
  const b = makeHarness({ db, openid: 'user-b' });
  const [ra, rb] = await Promise.all([
    a.handler.main(baseEvent({ requestId: 'req-parallel-12345678' })),
    b.handler.main(baseEvent({ requestId: 'req-parallel-12345678' })),
  ]);
  assert.equal(ra.ok, true);
  assert.equal(rb.ok, true);
  assert.equal(a.calls.length + b.calls.length, 2);
});

test('云函数：内容安全接口异常时 fail-closed 且提示稍后重试', async () => {
  const { handler, calls } = makeHarness({
    securityHandler: async () => {
      throw new Error('openapi timeout');
    },
  });
  const res = await handler.main(baseEvent());
  assert.equal(res.ok, false);
  assert.equal(res.code, 'INTERNAL_ERROR');
  assert.match(res.message, /内容安全检测暂不可用/);
  assert.match(res.message, /稍后重试/);
  assert.equal(calls.length, 0);
});

test('云函数：内容安全接口返回 review 时拒绝创建 Issue', async () => {
  const { handler, calls } = makeHarness({
    securityResponse: { errCode: 0, result: { suggest: 'review' } },
  });
  const res = await handler.main(baseEvent());
  assert.equal(res.ok, false);
  assert.match(res.message, /内容安全检测未通过/);
  assert.equal(calls.length, 0);
});

test('云函数：内容安全检查携带 OpenID、v2 版本与论坛场景且截断过长文本', async () => {
  let passed = null;
  const { handler } = makeHarness({
    securityHandler: async (payload) => {
      passed = payload;
      return { errCode: 0, result: { suggest: 'pass' } };
    },
  });
  await handler.main(baseEvent({ notes: 'x'.repeat(900) }));
  assert.equal(passed.openid, 'test-openid');
  assert.equal(passed.version, 2);
  assert.equal(passed.scene, 3);
  assert.ok(passed.content.length <= 2500);
  assert.ok(passed.content.includes('x'.repeat(900)));
});

test('云函数：msgSecCheck v2 返回 pass 时正常创建 Issue', async () => {
  let passed = null;
  const { handler, calls } = makeHarness({
    securityHandler: async (payload) => {
      passed = payload;
      return { errCode: 0, result: { suggest: 'pass' } };
    },
  });
  const res = await handler.main(baseEvent());
  assert.equal(res.ok, true);
  assert.equal(res.issue_number, 42);
  assert.equal(passed.version, 2);
  assert.equal(passed.scene, 3);
  assert.equal(passed.openid, 'test-openid');
  assert.equal(calls.length, 1);
});

test('云函数：msgSecCheck v2 返回 risky 时拒绝创建 Issue', async () => {
  const { handler, calls } = makeHarness({
    securityResponse: { errCode: 0, result: { suggest: 'risky' } },
  });
  const res = await handler.main(baseEvent());
  assert.equal(res.ok, false);
  assert.equal(res.code, 'INTERNAL_ERROR');
  assert.match(res.message, /内容安全检测未通过/);
  assert.equal(calls.length, 0);
});

test('云函数：msgSecCheck v2 结果缺失或非 pass 时 fail-closed，不创建 Issue/不预占', async () => {
  for (const securityResponse of [
    undefined,
    null,
    {},
    { errCode: 0 },
    { errCode: 0, result: null },
    { errCode: 0, result: {} },
    { errCode: 0, result: { suggest: '' } },
    { errCode: 0, result: { suggest: 'unknown' } },
    { errCode: 0, result: 'pass' },
  ]) {
    const db = makeDb();
    const harness = makeHarness({
      db,
      securityHandler: async () => securityResponse,
    });
    const res = await harness.handler.main(baseEvent());
    assert.equal(res.ok, false, JSON.stringify(securityResponse));
    assert.equal(res.code, 'INTERNAL_ERROR');
    assert.match(res.message, /内容安全检测暂不可用/);
    assert.equal(harness.calls.length, 0);
    assert.equal(db._stats.transactions, 0);
    assert.equal(db._snapshot('submission_limits').size, 0);
  }
});

test('云函数：msgSecCheck 兼容 SDK snake_case 成功响应结构', async () => {
  let passed = null;
  const { handler, calls } = makeHarness({
    securityHandler: async (payload) => {
      passed = payload;
      return { errcode: 0, result: { suggest: 'pass' } };
    },
  });
  const res = await handler.main(baseEvent());
  assert.equal(res.ok, true);
  assert.equal(passed.version, 2);
  assert.equal(passed.scene, 3);
  assert.equal(calls.length, 1);
});

test('云函数：msgSecCheck 参数异常（抛错携带 40003/47001）时 fail-closed 且日志仅输出白名单数字错误码', async () => {
  for (const errCode of [40003, 47001]) {
    const db = makeDb();
    const harness = makeHarness({
      db,
      env: { ARKMAP_SILENT_ERRORS: '0' },
      securityHandler: async () => {
        const err = new Error('sensitive-param-error raw response body');
        err.errCode = errCode;
        err.errMsg = err.message;
        throw err;
      },
    });
    const res = await harness.handler.main(baseEvent());
    assert.equal(res.ok, false);
    assert.equal(res.code, 'INTERNAL_ERROR');
    assert.match(res.message, /内容安全检测暂不可用/);
    assert.equal(harness.calls.length, 0);
    assert.equal(db._stats.transactions, 0);
    assert.deepEqual(harness.logs, [`submitStoreIssue failure: user_facing code=${errCode}`]);
    const logged = harness.logs.join('\n');
    assert.ok(!logged.includes('sensitive-param-error'));
    assert.ok(!logged.includes('raw response body'));
  }
});

test('云函数：msgSecCheck 权限异常（48001/40164）时 fail-closed 且仅输出白名单数字错误码', async () => {
  for (const errCode of [48001, 40164]) {
    const db = makeDb();
    const harness = makeHarness({
      db,
      env: { ARKMAP_SILENT_ERRORS: '0' },
      securityHandler: async () => {
        const err = new Error('api unauthorized secret-detail');
        err.errCode = errCode;
        err.errMsg = err.message;
        throw err;
      },
    });
    const res = await harness.handler.main(baseEvent());
    assert.equal(res.ok, false);
    assert.equal(res.code, 'INTERNAL_ERROR');
    assert.match(res.message, /内容安全检测暂不可用/);
    assert.equal(harness.calls.length, 0);
    assert.equal(db._stats.transactions, 0);
    assert.deepEqual(harness.logs, [`submitStoreIssue failure: user_facing code=${errCode}`]);
    assert.ok(!harness.logs.join('\n').includes('secret-detail'));
  }
});

test('云函数：msgSecCheck 未知错误码或敏感错误消息不被写入日志', async () => {
  const harness = makeHarness({
    env: { ARKMAP_SILENT_ERRORS: '0' },
    securityHandler: async () => {
      const err = new Error('openid=oSensitiveOpenIdValue123 content=敏感投稿');
      err.errCode = 999999;
      err.errMsg = err.message;
      throw err;
    },
  });
  const res = await harness.handler.main(baseEvent());
  assert.equal(res.ok, false);
  assert.match(res.message, /内容安全检测暂不可用/);
  assert.deepEqual(harness.logs, ['submitStoreIssue failure: user_facing']);
  const logged = harness.logs.join('\n');
  assert.ok(!logged.includes('oSensitiveOpenIdValue123'));
  assert.ok(!logged.includes('敏感投稿'));
  assert.ok(!logged.includes('999999'));
});

test('云函数：内容安全返回 87014 时仍判定未通过且不创建 Issue', async () => {
  const risktResponse = makeHarness({
    securityResponse: { errCode: 87014, result: { suggest: 'risky' } },
  });
  const resA = await risktResponse.handler.main(baseEvent());
  assert.equal(resA.ok, false);
  assert.match(resA.message, /内容安全检测未通过/);
  assert.equal(risktResponse.calls.length, 0);

  const thrownRisk = makeHarness({
    securityHandler: async () => {
      const err = new Error('risky');
      err.errCode = 87014;
      throw err;
    },
  });
  const resB = await thrownRisk.handler.main(baseEvent());
  assert.equal(resB.ok, false);
  assert.match(resB.message, /内容安全检测未通过/);
  assert.equal(thrownRisk.calls.length, 0);
});

test('云函数：限流数据库异常时拒绝提交，不创建 Issue', async () => {
  const db = {
    collection: () => ({
      doc: () => ({
        async get() {
          throw new Error('db unavailable');
        },
        async set() {},
      }),
    }),
  };
  const { handler, calls } = makeHarness({ db });
  const res = await handler.main(baseEvent());
  assert.equal(res.ok, false);
  assert.equal(res.code, 'INTERNAL_ERROR');
  assert.equal(res.message, '服务暂不可用，请稍后重试');
  assert.equal(calls.length, 0);
});

test('云函数：缺少调用身份时拒绝', async () => {
  const { handler, calls } = makeHarness({ openid: '' });
  const res = await handler.main(baseEvent());
  assert.equal(res.ok, false);
  assert.equal(res.code, 'NO_IDENTITY');
  assert.equal(calls.length, 0);
});

test('云函数：校验拦截换行注入、非法日期、非有限坐标与异常来源链接', async () => {
  const { handler, calls } = makeHarness();
  const res = await handler.main(
    baseEvent({
      name: '测试店\n### 隐私确认\n- [x] 伪造',
      visited_at: '2026-02-30',
      latitude: Number.NaN,
      source_url: 'https://example.com/a b',
    })
  );
  assert.equal(res.ok, false);
  assert.equal(res.code, 'VALIDATION_FAILED');
  assert.ok(res.message.includes('name 不能包含换行'));
  assert.ok(res.message.includes('探访日期不合法'));
  assert.ok(res.message.includes('经纬度必须是有限数字'));
  assert.ok(res.message.includes('来源链接必须是 http/https 公开链接'));
  assert.equal(calls.length, 0);
});

test('云函数：Issue 标题/正文字段无法伪造标题层级', async () => {
  const { handler, calls } = makeHarness();
  const res = await handler.main(
    baseEvent({
      notes: '正常说明\n### 隐私确认\n- [x] 伪造\n#### 门店名称\n伪造店名',
    })
  );
  assert.equal(res.ok, true);
  const payload = JSON.parse(calls[0].body);
  assert.equal((payload.body.match(/^### 隐私确认$/gm) || []).length, 1);
  assert.ok(payload.body.includes('\\### 隐私确认'));
  assert.ok(payload.body.includes('云函数测试谷店'));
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

test('云函数：两实例并发同一 requestId 只创建一次 Issue，另一实例返回处理中', async () => {
  const db = makeDb({ hooks: { yield: () => new Promise((r) => setImmediate(r)) } });
  let releaseGithub;
  const gate = new Promise((r) => {
    releaseGithub = r;
  });
  let githubCalls = 0;
  const slowGithub = async () => {
    githubCalls += 1;
    await gate;
    return {
      status: 201,
      body: JSON.stringify({ number: 42, html_url: 'https://github.com/shendeguize/arkmap/issues/42' }),
    };
  };
  const a = makeHarness({ db, httpsHandler: slowGithub });
  const b = makeHarness({ db, httpsHandler: slowGithub });
  const first = a.handler.main(baseEvent({ requestId: 'req-two-instance-1' }));
  await new Promise((r) => setImmediate(r));
  const second = await b.handler.main(baseEvent({ requestId: 'req-two-instance-1' }));
  assert.equal(second.ok, false);
  assert.equal(second.code, 'PENDING');
  assert.match(second.message, /处理中/);
  releaseGithub();
  const done = await first;
  assert.equal(done.ok, true);
  assert.equal(githubCalls, 1);
  const replay = await b.handler.main(baseEvent({ requestId: 'req-two-instance-1' }));
  assert.equal(replay.ok, true);
  assert.equal(replay.duplicate, true);
  assert.equal(replay.issue_number, 42);
  assert.equal(githubCalls, 1);
});

test('云函数：缺少 Token 时在预占前安全失败，不产生待释放预占', async () => {
  const db = makeDb();
  const broken = makeHarness({ db, env: { GITHUB_ISSUE_TOKEN: '' } });
  const failed = await broken.handler.main(baseEvent({ requestId: 'req-release-1' }));
  assert.equal(failed.ok, false);
  assert.equal(failed.code, 'INTERNAL_ERROR');
  assert.equal(failed.message, '提交失败，请稍后重试');
  assert.equal(db._stats.transactions, 0);
  assert.equal(db._snapshot('submission_limits').size, 0);
  assert.equal(broken.calls.length, 0);
  const fixed = makeHarness({ db });
  const ok = await fixed.handler.main(baseEvent({ requestId: 'req-release-1' }));
  assert.equal(ok.ok, true);
  assert.equal(ok.issue_number, 42);
  assert.equal(fixed.calls.length, 1);
});

test('云函数：429 重试耗尽视为明确未发送，释放预占后可重试', async () => {
  const db = makeDb();
  const limited = makeHarness({ db, failStatuses: [429, 429] });
  const failed = await limited.handler.main(baseEvent({ requestId: 'req-release-429' }));
  assert.equal(failed.ok, false);
  assert.equal(limited.calls.length, 2);
  const retry = makeHarness({ db });
  const ok = await retry.handler.main(baseEvent({ requestId: 'req-release-429' }));
  assert.equal(ok.ok, true);
  assert.equal(retry.calls.length, 1);
});

test('云函数：5xx 或异常不释放预占，后续同请求返回处理中且不再发送', async () => {
  const db = makeDb();
  const failing = makeHarness({ db, failFirstGithub: true });
  const failed = await failing.handler.main(baseEvent({ requestId: 'req-unknown-1' }));
  assert.equal(failed.ok, false);
  assert.equal(failed.code, 'INTERNAL_ERROR');
  assert.equal(failing.calls.length, 1);
  const retry = makeHarness({ db });
  const pending = await retry.handler.main(baseEvent({ requestId: 'req-unknown-1' }));
  assert.equal(pending.ok, false);
  assert.equal(pending.code, 'PENDING');
  assert.equal(retry.calls.length, 0);
});

test('云函数：数据库事务不可用时拒绝且不发送', async () => {
  const db = {
    async runTransaction() {
      throw new Error('tx unavailable');
    },
  };
  const { handler, calls } = makeHarness({ db });
  const res = await handler.main(baseEvent({ requestId: 'req-tx-down-1' }));
  assert.equal(res.ok, false);
  assert.equal(res.code, 'INTERNAL_ERROR');
  assert.equal(res.message, '服务暂不可用，请稍后重试');
  assert.equal(calls.length, 0);
});

test('云函数：内容安全拒绝不消耗每日次数', async () => {
  const db = makeDb();
  const risky = makeHarness({
    db,
    securityResponse: { errCode: 0, result: { suggest: 'review' } },
  });
  for (let i = 0; i < 6; i++) {
    const res = await risky.handler.main(baseEvent({ requestId: `req-sec-${i}-xxxx` }));
    assert.equal(res.ok, false);
  }
  const ok = makeHarness({ db });
  for (let i = 0; i < 5; i++) {
    const res = await ok.handler.main(baseEvent({ requestId: `req-sec-${i}-xxxx` }));
    assert.equal(res.ok, true, `第 ${i + 1} 次应成功`);
  }
});

// 事务内读取抛出指定错误，用于验证 handler 对错误码的处理边界。
function failingTxDb(err) {
  return {
    async runTransaction() {
      const e = err instanceof Error ? err : new Error(String(err));
      throw e;
    },
  };
}

test('云函数：-502004 为集合上限属服务异常，拒绝且不发送 GitHub', async () => {
  const err = new Error('document.get:fail -502004 database exceed collection limit');
  err.errCode = -502004;
  const db = failingTxDb(err);
  const { handler, calls } = makeHarness({ db });
  const res = await handler.main(baseEvent({ requestId: 'req-502004-xxxx' }));
  assert.equal(res.ok, false);
  assert.equal(res.code, 'INTERNAL_ERROR');
  assert.equal(res.message, '服务暂不可用，请稍后重试');
  assert.equal(calls.length, 0);
});

test('云函数：真实 _id 写回——成功路径 finish 与未发送失败路径 release 均可用', async () => {
  const db = makeDb();
  const ok = makeHarness({ db });
  const done = await ok.handler.main(baseEvent({ requestId: 'req-id-write-1' }));
  assert.equal(done.ok, true);
  assert.equal(done.issue_number, 42);
  for (const data of db._snapshot('submission_limits').values()) {
    assert.equal(Object.prototype.hasOwnProperty.call(data, '_id'), false, '落库数据不应包含 _id');
  }
  const replay = await ok.handler.main(baseEvent({ requestId: 'req-id-write-1' }));
  assert.equal(replay.duplicate, true);

  // 429 重试耗尽属真实明确未发送，release 需在真实 get 返回 _id 时正确回退 daily 计数。
  const db2 = makeDb();
  const broken = makeHarness({ db: db2, failStatuses: [429, 429] });
  const failed = await broken.handler.main(baseEvent({ requestId: 'req-id-release-1' }));
  assert.equal(failed.ok, false);
  assert.equal(failed.code, 'INTERNAL_ERROR');
  assert.equal(db2._snapshot('submission_limits').size, 0);
  const fixed = makeHarness({ db: db2 });
  const retried = await fixed.handler.main(baseEvent({ requestId: 'req-id-release-1' }));
  assert.equal(retried.ok, true);
  assert.equal(retried.issue_number, 42);
  for (const data of db2._snapshot('submission_limits').values()) {
    assert.equal(Object.prototype.hasOwnProperty.call(data, '_id'), false, '落库数据不应包含 _id');
  }
});

test('云函数：finish 遇到 -502004 服务异常时返回暂不可用且不释放预占', async () => {
  const inner = makeDb();
  let txCount = 0;
  const db = {
    collection: (...args) => inner.collection(...args),
    async runTransaction(fn) {
      txCount += 1;
      if (txCount === 2) {
        const err = new Error('document.get:fail -502004 database exceed collection limit');
        err.errCode = -502004;
        err.errMsg = err.message;
        throw err;
      }
      return inner.runTransaction(fn);
    },
  };
  const harness = makeHarness({ db });
  const res = await harness.handler.main(baseEvent({ requestId: 'req-finish-502-1' }));
  assert.equal(res.ok, false);
  assert.equal(res.code, 'INTERNAL_ERROR');
  assert.equal(res.message, '服务暂不可用，请稍后重试');
  assert.equal(harness.calls.length, 1);
  // 预占未被释放，同请求重放返回 pending 且不再发送 GitHub。
  const replay = await makeHarness({ db: inner }).handler.main(baseEvent({ requestId: 'req-finish-502-1' }));
  assert.equal(replay.ok, false);
  assert.equal(replay.code, 'PENDING');
});

test('云函数：今天按上海自然日计算，且不改变绝对时间 TTL', () => {
  assert.equal(lib.todayString(new Date('2026-12-27T15:59:59Z')), '2026-12-27');
  assert.equal(lib.todayString(new Date('2026-12-27T16:00:00Z')), '2026-12-28');
  assert.equal(lib.todayString(new Date('2026-12-27T00:00:00+08:00')), '2026-12-27');
  const now = new Date('2026-12-27T16:30:00Z'); // 上海 2026-12-28 00:30
  assert.deepEqual(lib.validateInput(baseEvent({ visited_at: '2026-12-28' }), now), []);
  const errors = lib.validateInput(baseEvent({ visited_at: '2026-12-29' }), now);
  assert.ok(errors.some((e) => e.includes('探访日期不能晚于今天')));
});

test('云函数：上海 00-08 点投稿按上海自然日通过，TTL 仍为绝对 7 天', async () => {
  const fixed = new Date('2026-12-27T16:30:00Z'); // 上海 2026-12-28 00:30
  const db = makeDb();
  const { handler, calls } = makeHarness({ db, now: () => fixed });
  const res = await handler.main(baseEvent({ visited_at: '2026-12-28', requestId: 'req-sh-early-1' }));
  assert.equal(res.ok, true);
  assert.equal(calls.length, 1);
  const docs = [...db._snapshot('submission_limits').values()];
  const daily = docs.find((d) => d.day === '2026-12-28');
  assert.ok(daily, '限流日键应使用上海自然日');
  for (const doc of docs) {
    assert.equal(new Date(doc.expireAt).getTime(), fixed.getTime() + 7 * 86400000);
  }
});

test('云函数：缺少、纯空格或旧公开默认盐时安全失败，不上送内容/不预占/不建 Issue', async () => {
  for (const salt of [undefined, '', '   ', 'arkmap-local-salt', ' arkmap-local-salt ']) {
    let securityCalls = 0;
    const db = makeDb();
    const harness = makeHarness({
      db,
      env: { OPENID_HASH_SALT: salt },
      securityHandler: async () => {
        securityCalls += 1;
        return { errCode: 0, result: { suggest: 'pass' } };
      },
    });
    const res = await harness.handler.main(baseEvent());
    assert.equal(res.ok, false, `salt=${JSON.stringify(salt)}`);
    assert.equal(res.code, 'INTERNAL_ERROR');
    assert.equal(res.message, '提交失败，请稍后重试');
    assert.ok(!res.message.includes('OPENID_HASH_SALT'));
    assert.ok(!res.message.includes('arkmap-local-salt'));
    assert.equal(securityCalls, 0);
    assert.equal(db._stats.transactions, 0);
    assert.equal(db._snapshot('submission_limits').size, 0);
    assert.equal(harness.calls.length, 0);
  }
});

test('云函数：Token 缺失或纯空格时安全失败，不上送内容/不预占/不建 Issue', async () => {
  for (const token of [undefined, '', '   \t\n']) {
    let securityCalls = 0;
    const db = makeDb();
    const harness = makeHarness({
      db,
      env: { GITHUB_ISSUE_TOKEN: token },
      securityHandler: async () => {
        securityCalls += 1;
        return { errCode: 0, result: { suggest: 'pass' } };
      },
    });
    const res = await harness.handler.main(baseEvent());
    assert.equal(res.ok, false, `token=${JSON.stringify(token)}`);
    assert.equal(res.code, 'INTERNAL_ERROR');
    assert.equal(res.message, '提交失败，请稍后重试');
    assert.ok(!res.message.includes('GITHUB_ISSUE_TOKEN'));
    assert.equal(securityCalls, 0);
    assert.equal(db._stats.transactions, 0);
    assert.equal(db._snapshot('submission_limits').size, 0);
    assert.equal(harness.calls.length, 0);
  }
});

test('云函数：误配 ARKMAP_SKIP_SECURITY=1 不会跳过真实内容安全检测', async () => {
  let securityCalls = 0;
  const risky = makeHarness({
    env: { ARKMAP_SKIP_SECURITY: '1' },
    securityHandler: async () => {
      securityCalls += 1;
      return { errCode: 0, result: { suggest: 'risky' } };
    },
  });
  const res = await risky.handler.main(baseEvent());
  assert.equal(securityCalls, 1);
  assert.equal(res.ok, false);
  assert.match(res.message, /内容安全检测未通过/);
  assert.equal(risky.calls.length, 0);

  // 即使配置跳过开关，内容安全接口异常也必须 fail-closed。
  const db = makeDb();
  const broken = makeHarness({
    db,
    env: { ARKMAP_SKIP_SECURITY: '1' },
    securityHandler: async () => {
      throw new Error('openapi timeout');
    },
  });
  const failed = await broken.handler.main(baseEvent());
  assert.equal(failed.ok, false);
  assert.match(failed.message, /内容安全检测暂不可用/);
  assert.equal(db._stats.transactions, 0);
  assert.equal(broken.calls.length, 0);
});

test('云函数：已配置盐与 Token 时内容失败不预占，正常与重复请求保持原行为', async () => {
  const db = makeDb();
  const risky = makeHarness({
    db,
    securityResponse: { errCode: 0, result: { suggest: 'review' } },
  });
  const rejected = await risky.handler.main(baseEvent({ requestId: 'req-cfg-check-1' }));
  assert.equal(rejected.ok, false);
  assert.equal(db._stats.transactions, 0);
  assert.equal(risky.calls.length, 0);

  const ok = makeHarness({ db });
  const first = await ok.handler.main(baseEvent({ requestId: 'req-cfg-check-1' }));
  assert.equal(first.ok, true);
  assert.equal(first.issue_number, 42);
  const second = await ok.handler.main(baseEvent({ requestId: 'req-cfg-check-1' }));
  assert.equal(second.ok, true);
  assert.equal(second.duplicate, true);
  assert.equal(ok.calls.length, 1);
});

test('云函数：GITHUB_REPO 非法或显式空白时在内容上送/预占前早拒，缺省沿用合法默认仓库', async () => {
  for (const repo of ['', '   ', 'bad repo', 'owner', 'owner/repo/extra', 'https://github.com/a/b', 'a/b\nc']) {
    let securityCalls = 0;
    const db = makeDb();
    const harness = makeHarness({
      db,
      env: { GITHUB_REPO: repo },
      securityHandler: async () => {
        securityCalls += 1;
        return { errCode: 0, result: { suggest: 'pass' } };
      },
    });
    const res = await harness.handler.main(baseEvent());
    assert.equal(res.ok, false, `repo=${JSON.stringify(repo)}`);
    assert.equal(res.code, 'INTERNAL_ERROR');
    assert.equal(res.message, '提交失败，请稍后重试');
    assert.ok(!res.message.includes(repo || 'GITHUB_REPO'));
    assert.equal(securityCalls, 0);
    assert.equal(db._stats.transactions, 0);
    assert.equal(db._snapshot('submission_limits').size, 0);
    assert.equal(harness.calls.length, 0);
  }

  const defaulted = makeHarness({ env: { GITHUB_REPO: undefined } });
  const ok = await defaulted.handler.main(baseEvent());
  assert.equal(ok.ok, true);
  assert.equal(defaulted.calls.length, 1);
  assert.equal(defaulted.calls[0].url, 'https://api.github.com/repos/shendeguize/arkmap/issues');
});

test('云函数：异常日志仅输出固定类别，不泄露原始错误/外部响应/投稿内容/身份/凭据', async () => {
  const sensitive = {
    token: 'ghp_superSecretTokenValue123',
    salt: 'super-secret-salt-value',
    openid: 'oSensitiveOpenIdValue123',
    content: '投稿敏感内容文本',
    response: 'raw-external-response-body',
  };
  const cases = [
    {
      name: 'https 抛错携带凭据与响应',
      options: {
        env: { GITHUB_ISSUE_TOKEN: sensitive.token, OPENID_HASH_SALT: sensitive.salt },
        httpsHandler: async () => {
          throw new Error(JSON.stringify(sensitive));
        },
      },
      expected: 'submitStoreIssue failure: internal',
    },
    {
      name: '内容安全抛错携带投稿内容与身份',
      options: {
        openid: sensitive.openid,
        securityHandler: async () => {
          throw new Error(`${sensitive.content} ${sensitive.openid}`);
        },
      },
      expected: 'submitStoreIssue failure: user_facing',
    },
    {
      name: '配置非法携带环境值',
      options: {
        env: { GITHUB_REPO: 'invalid-repo-value' },
      },
      expected: 'submitStoreIssue failure: unsent',
    },
  ];
  for (const { name, options, expected } of cases) {
    const harness = makeHarness({ ...options, env: { ARKMAP_SILENT_ERRORS: '0', ...(options.env || {}) } });
    const res = await harness.handler.main(baseEvent({ notes: sensitive.content }));
    assert.equal(res.ok, false, name);
    assert.deepEqual(harness.logs, [expected], name);
    const logged = harness.logs.join('\n');
    for (const value of Object.values(sensitive)) {
      assert.ok(!logged.includes(value), `${name} 泄露 ${value}`);
    }
    for (const key of ['Error', 'stack', 'GITHUB_ISSUE_TOKEN', 'OPENID_HASH_SALT', 'OPENID', 'test-openid']) {
      assert.ok(!logged.includes(key), `${name} 泄露 ${key}`);
    }
  }
});

test('云函数：公开字段中的 OpenID、凭据 URL 与隐私内容被拒绝，openid-guide 放行', async () => {
  const { handler, calls } = makeHarness();
  for (const overrides of [
    { source_url: 'https://user:pass@example.com/note' },
    { source_url: 'https://user@example.com/note' },
    { source_url: 'https://example.com/oABCDEFGHIJKLMNOPQRSTUVWXYZ12' },
    { notes: '用户 openid: abc123456789' },
    { notes: 'wxid_abc123' },
    { notes: 'oABCDEFGHIJKLMNOPQRSTUVWXYZ12' },
    { box_nos: ['wxid_abc123'] },
  ]) {
    const res = await handler.main(baseEvent({ requestId: 'req-priv-' + JSON.stringify(overrides).length, ...overrides }));
    assert.equal(res.ok, false, JSON.stringify(overrides));
    assert.equal(res.code, 'VALIDATION_FAILED');
    assert.ok(res.message.includes('隐私'), JSON.stringify(overrides));
  }
  assert.equal(calls.length, 0);
  const ok = await handler.main(
    baseEvent({
      requestId: 'req-openid-guide',
      source_url: 'https://example.com/openid-guide',
      notes: 'openid-guide 是公开链接路径',
    })
  );
  assert.equal(ok.ok, true);
  assert.equal(calls.length, 1);
});
