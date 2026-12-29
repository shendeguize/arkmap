import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const lib = require('../cloudfunctions/submitStoreIssue/lib.js');
const { createHandler } = require('../cloudfunctions/submitStoreIssue/handler.js');
const { finish } = require('../cloudfunctions/submitStoreIssue/reservation.js');

// 隔离集成：真实 handler.js + reservation.js，配 node 模式事务库桩（与生产 V2 node-sdk 4.2.4
// 的 doc.set(裸文档) / 事务 doc.get()->{data} 一致），不访问真实 GitHub/微信/数据库。
const DAY1 = new Date('2026-12-29T04:00:00Z');
const DAY2 = new Date('2026-12-30T04:00:00Z');
const OPENID = 'integrated-openid';
const SALT = 'integrated-salt';
const HASH = lib.hashOpenId(OPENID, SALT);
const docId = (prefix, key) => `${prefix}_${Buffer.from(String(key)).toString('hex')}`;
const reqIdOf = (requestId) => docId('req', `${HASH}:${requestId}`);
const dailyIdOf = (day) => docId('daily', `${HASH}\n${day}`);

function clone(value) {
  if (value === undefined) return undefined;
  if (value instanceof Date) return new Date(value.getTime());
  if (Array.isArray(value)) return value.map(clone);
  if (value && typeof value === 'object') {
    const out = {};
    for (const key of Object.keys(value)) out[key] = clone(value[key]);
    return out;
  }
  return value;
}

function notFoundError(id) {
  const err = new Error(`document.get:fail document with _id ${id} does not exist`);
  err.errCode = -1;
  err.errMsg = err.message;
  return err;
}

function conflictError() {
  const err = new Error('transaction conflict');
  err.errCode = 'DATABASE_TRANSACTION_CONFLICT';
  return err;
}

// node-sdk 形状事务库：set(raw) 直接落库；get 返回对象；写冲突按读版本检测。
function makeNodeDb() {
  const docs = new Map();
  const hooks = { beforeCommit: null };
  const db = {
    _docs: docs,
    _hooks: hooks,
    _raw(id) {
      return docs.has(id) ? clone(docs.get(id)) : undefined;
    },
    collection() {
      return {
        doc(id) {
          return {
            async get() {
              if (!docs.has(id)) throw notFoundError(id);
              return { data: clone(docs.get(id)) };
            },
            async set(raw) {
              if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
                const err = new Error('参数必需是非空对象');
                err.errCode = -1;
                throw err;
              }
              if (Object.prototype.hasOwnProperty.call(raw, '_id')) {
                const err = new Error('不能更新_id的值');
                err.errCode = -1;
                throw err;
              }
              docs.set(id, clone(raw));
            },
            async remove() {
              docs.delete(id);
            },
          };
        },
      };
    },
    async runTransaction(fn) {
      const reads = new Map();
      const writes = new Map();
      const tx = {
        collection() {
          return {
            // node-sdk 事务 unique add，供 reservation 的 guard 锁使用。
            async add(document) {
              if (!document || typeof document !== 'object' || Array.isArray(document) || typeof document._id !== 'string' || !document._id) {
                const err = new Error('参数必需包含字符串 _id');
                err.errCode = -1;
                throw err;
              }
              const id = document._id;
              if (docs.has(id) || (writes.has(id) && writes.get(id).kind === 'add')) {
                const err = new Error(`document with _id ${id} already exists`);
                err.errCode = -501001;
                throw err;
              }
              const { _id, ...data } = clone(document);
              writes.set(id, { kind: 'add', data });
              return { inserted: 1, ok: 1, id };
            },
            doc(id) {
              return {
                async get() {
                  reads.set(id, docs.has(id) ? 1 : 0);
                  if (!docs.has(id)) throw notFoundError(id);
                  return { data: clone(docs.get(id)) };
                },
                async set(raw) {
                  if (Object.prototype.hasOwnProperty.call(raw, '_id')) {
                    const err = new Error('不能更新_id的值');
                    err.errCode = -1;
                    throw err;
                  }
                  writes.set(id, { kind: 'set', data: clone(raw) });
                },
                async remove() {
                  writes.set(id, { kind: 'remove' });
                },
              };
            },
          };
        },
      };
      const result = await fn(tx);
      if (hooks.beforeCommit) await hooks.beforeCommit({ reads, writes });
      for (const [id, seen] of reads) {
        if (seen !== (docs.has(id) ? 1 : 0)) throw conflictError();
      }
      for (const [id, w] of writes) {
        if (w.kind === 'remove') docs.delete(id);
        else {
          if (w.kind === 'add' && docs.has(id)) {
            const err = new Error(`document with _id ${id} already exists`);
            err.errCode = -501001;
            throw err;
          }
          docs.set(id, clone(w.data));
        }
      }
      return result;
    },
  };
  return db;
}

function baseEvent(overrides = {}) {
  return {
    type: 'new-store',
    city: 'shanghai',
    name: '隔离集成测试谷店',
    mall: '测试商场',
    floor: '2F',
    address: '上海市黄浦区测试路 1 号',
    latitude: 31.2385,
    longitude: 121.484,
    coordinate_precision: 'mall',
    arknights_level: 'some',
    product_types: ['pass'],
    box_nos: ['52.0'],
    visited_at: '2026-12-20',
    source_url: 'https://example.com/integrated',
    source_type: 'web_note',
    notes: '隔离集成仿真文本',
    privacy_ack: true,
    requestId: 'req-integrated-0001',
    ...overrides,
  };
}

function makeHarness(options = {}) {
  const db = options.db || makeNodeDb();
  const calls = { github: [], security: [] };
  const state = { now: options.now || DAY1 };
  const security = {
    security: {
      msgSecCheck: async (payload) => {
        calls.security.push(payload);
        if (options.securityHandler) return options.securityHandler(payload);
        return { errCode: 0, result: { suggest: 'pass' } };
      },
    },
  };
  const cloud = {
    getWXContext: () => ({ OPENID: options.openid !== undefined ? options.openid : OPENID }),
    openapi: security,
  };
  const httpsRequest = async (method, url, headers, body) => {
    calls.github.push({ method, url, headers, body });
    if (options.httpsHandler) return options.httpsHandler({ calls, state });
    return {
      status: 201,
      body: JSON.stringify({ number: 42, html_url: 'https://github.com/shendeguize/arkmap/issues/42' }),
    };
  };
  const handler = createHandler({
    cloud,
    db,
    httpsRequest,
    openapi: security,
    logger: { error() {}, warn() {}, info() {}, log() {} },
    env: {
      GITHUB_ISSUE_TOKEN: 'test-token',
      GITHUB_REPO: 'shendeguize/arkmap',
      OPENID_HASH_SALT: SALT,
      ARKMAP_SILENT_ERRORS: '1',
      ...(options.env || {}),
    },
    now: () => state.now,
    sleep: async () => {},
    dbMode: 'node',
  });
  return { handler, db, calls, state };
}

test('投稿集成：第 5 次成功写入计数 5，第 6 次 RATE_LIMITED 且不写请求记录', async () => {
  const { handler, db, calls } = makeHarness();
  for (let i = 0; i < 5; i++) {
    const res = await handler.main(baseEvent({ requestId: `req-limit-000${i}` }));
    assert.equal(res.ok, true, `第 ${i + 1} 次应成功`);
  }
  assert.equal(calls.github.length, 5);
  const sixth = await handler.main(baseEvent({ requestId: 'req-limit-0005' }));
  assert.equal(sixth.ok, false);
  assert.equal(sixth.code, 'RATE_LIMITED');
  assert.equal(calls.github.length, 5, '第 6 次不应外呼 GitHub');
  assert.equal(db._raw(reqIdOf('req-limit-0005')), undefined, '第 6 次不应写请求记录');
  const daily = db._raw(dailyIdOf(lib.todayString(DAY1)));
  assert.equal(daily.count, 5);
  assert.equal(Object.prototype.hasOwnProperty.call(daily, 'data'), false, 'node 模式落库为规范单层');
  assert.ok(daily.expireAt instanceof Date, 'Date 保留');
});

test('投稿集成：5xx 不释放预占，重放返回 PENDING 不外呼；人工核查释放后重试成功', async () => {
  const db = makeNodeDb();
  const failing = makeHarness({ db, httpsHandler: async () => ({ status: 500, body: '{}' }) });
  const failed = await failing.handler.main(baseEvent({ requestId: 'req-gh-5xx-manual' }));
  assert.equal(failed.ok, false);
  assert.equal(failed.code, 'INTERNAL_ERROR');
  assert.equal(failing.calls.github.length, 1);
  assert.equal(db._raw(reqIdOf('req-gh-5xx-manual')).result, null, '预占保留且未完成');

  const replay = await makeHarness({ db }).handler.main(baseEvent({ requestId: 'req-gh-5xx-manual' }));
  assert.equal(replay.ok, false);
  assert.equal(replay.code, 'PENDING');
  assert.equal(failing.calls.github.length, 1, '重放不应再次外呼');

  // runbook 人工核查：确认未创建 Issue 后删除 req 文档并将 daily 计数减 1。
  const dailyId = dailyIdOf(lib.todayString(DAY1));
  const daily = db._raw(dailyId);
  db._docs.delete(reqIdOf('req-gh-5xx-manual'));
  db._docs.set(dailyId, { ...daily, count: daily.count - 1 });
  const retry = makeHarness({ db });
  const ok = await retry.handler.main(baseEvent({ requestId: 'req-gh-5xx-manual' }));
  assert.equal(ok.ok, true);
  assert.equal(ok.issue_number, 42);
  assert.equal(retry.calls.github.length, 1);
  assert.equal(db._raw(dailyId).count, 1, '重试后计数恢复为 1');
  assert.equal(db._raw(reqIdOf('req-gh-5xx-manual')).result.issue_number, 42);
});

test('投稿集成：GitHub 403/422 不重试、不释放预占，后续同请求 PENDING 不外呼', async () => {
  for (const status of [403, 422]) {
    const { handler, db, calls } = makeHarness({
      httpsHandler: async () => ({ status, body: '{}' }),
    });
    const requestId = `req-gh-${status}-0001`;
    const first = await handler.main(baseEvent({ requestId }));
    assert.equal(first.ok, false, `status ${status}`);
    assert.equal(first.code, 'INTERNAL_ERROR');
    assert.equal(calls.github.length, 1, `status ${status} 不应重试`);
    assert.ok(db._raw(reqIdOf(requestId)), `status ${status} 预占保留`);
    const replay = await handler.main(baseEvent({ requestId }));
    assert.equal(replay.ok, false);
    assert.equal(replay.code, 'PENDING');
    assert.equal(calls.github.length, 1);
  }
});

test('投稿集成：跨日同 requestId 重放返回原结果且不外呼，次日新请求独立配额', async () => {
  const { handler, db, calls, state } = makeHarness();
  const first = await handler.main(baseEvent({ requestId: 'req-cross-day-0001' }));
  assert.equal(first.ok, true);
  assert.equal(first.issue_number, 42);
  assert.equal(calls.github.length, 1);

  state.now = DAY2;
  const replay = await handler.main(baseEvent({ requestId: 'req-cross-day-0001' }));
  assert.equal(replay.ok, true);
  assert.equal(replay.duplicate, true);
  assert.equal(replay.issue_number, 42);
  assert.equal(calls.github.length, 1, '跨日重放不应外呼');
  assert.equal(db._raw(dailyIdOf(lib.todayString(DAY2))), undefined, '重放不应创建次日 daily');

  const nextDay = await handler.main(baseEvent({ requestId: 'req-cross-day-0002' }));
  assert.equal(nextDay.ok, true);
  assert.equal(calls.github.length, 2);
  assert.equal(db._raw(dailyIdOf(lib.todayString(DAY2))).count, 1);
  assert.equal(db._raw(dailyIdOf(lib.todayString(DAY1))).count, 1);
});

test('投稿集成：事务冲突一次后 withTxRetry 重试成功，只外呼一次且仅一条预占', async () => {
  const db = makeNodeDb();
  let conflicted = false;
  db._hooks.beforeCommit = () => {
    if (!conflicted) {
      conflicted = true;
      throw conflictError();
    }
  };
  const { handler, calls } = makeHarness({ db });
  const res = await handler.main(baseEvent({ requestId: 'req-conflict-0001' }));
  assert.equal(conflicted, true, '应实际触发一次事务冲突');
  assert.equal(res.ok, true);
  assert.equal(res.issue_number, 42);
  assert.equal(calls.github.length, 1);
  assert.equal(calls.security.length, 1);
  const daily = db._raw(dailyIdOf(lib.todayString(DAY1)));
  assert.equal(daily.count, 1, '冲突重试后计数仅 +1');
});

// 以下两个用例与上一条“确认未创建后可人工释放”的用例刻意区分：
// 模拟真实外侧副作用已成功（公开 Issue 已创建）但云函数只观察到 5xx / finish 失败。
// 结论边界：不释放预占、不回退 daily 计数，后续并发或跨日重试不得第二次建单；
// 只有拿到“独立已确认的结果”时，才验证 reservation.finish 原语的安全收敛与不覆盖已有结果。
test('投稿集成：GitHub 已创建但响应 5xx，并发与跨日重放不二次建单、不释放也不减计数', async () => {
  const db = makeNodeDb();
  const requestId = 'req-gh-created-5xx';
  const reqId = reqIdOf(requestId);
  const dailyId = dailyIdOf(lib.todayString(DAY1));
  const createdIssues = [];
  // 外侧桩：每次收到建单请求即视为 GitHub 已实际创建（模拟响应丢失/5xx，结果不确定）。
  const httpsHandler = async ({ calls }) => {
    const payload = JSON.parse(calls.github[calls.github.length - 1].body);
    createdIssues.push(payload.title);
    return { status: 500, body: '{}' };
  };
  const firstHarness = makeHarness({ db, httpsHandler });
  const first = await firstHarness.handler.main(baseEvent({ requestId }));
  assert.equal(first.ok, false);
  assert.equal(first.code, 'INTERNAL_ERROR');
  assert.equal(firstHarness.calls.github.length, 1);
  assert.equal(createdIssues.length, 1, '外侧应已实际创建 1 个 Issue');
  const reqBefore = db._raw(reqId);
  const dailyBefore = db._raw(dailyId);
  assert.equal(reqBefore.result, null, '5xx 后预占保持 pending，不自动释放');
  assert.equal(dailyBefore.count, 1, '5xx 后不自动回退 daily 计数');

  // 并发重放（多实例绕过进程内锁）：全部命中 pending，不再外呼。
  const concurrent = await Promise.all(
    [1, 2, 3].map(() => makeHarness({ db, httpsHandler }).handler.main(baseEvent({ requestId })))
  );
  for (const replay of concurrent) {
    assert.equal(replay.ok, false);
    assert.equal(replay.code, 'PENDING');
  }
  assert.equal(createdIssues.length, 1, '并发重放不得二次建单');
  assert.deepEqual(db._raw(reqId), reqBefore, 'pending 请求记录保持不变');
  assert.equal(db._raw(dailyId).count, 1, '并发重放不改变 daily 计数');

  // 跨日同一 requestId 重放：仍命中 pending，不创建次日 daily、不外呼。
  const nextDayHarness = makeHarness({ db, httpsHandler, now: DAY2 });
  const nextDay = await nextDayHarness.handler.main(baseEvent({ requestId }));
  assert.equal(nextDay.ok, false);
  assert.equal(nextDay.code, 'PENDING');
  assert.equal(nextDayHarness.calls.github.length, 0);
  assert.equal(createdIssues.length, 1);
  assert.deepEqual(db._raw(reqId), reqBefore);
  assert.equal(db._raw(dailyId).count, 1);
  assert.equal(db._raw(dailyIdOf(lib.todayString(DAY2))), undefined);
});

test('投稿集成：Issue 已创建但 finish 失败保持 pending，独立确认结果经 finish 收敛且不覆盖已有结果', async () => {
  const db = makeNodeDb();
  const requestId = 'req-finish-fail-0001';
  const reqId = reqIdOf(requestId);
  const dailyId = dailyIdOf(lib.todayString(DAY1));
  const createdIssues = [];
  // 让 reserve 正常提交，但写入非空 result 的 finish 事务提交时抛出数据库服务异常（非事务冲突，不重试）。
  db._hooks.beforeCommit = ({ writes }) => {
    for (const [id, w] of writes) {
      if (id === reqId && w.kind === 'set' && w.data && w.data.result !== null && w.data.result !== undefined) {
        if (!db._finishFailedOnce) {
          db._finishFailedOnce = true;
          const err = new Error('database service unavailable');
          err.errCode = -501001;
          throw err;
        }
      }
    }
  };
  const httpsHandler = async () => {
    createdIssues.push(1);
    return {
      status: 201,
      body: JSON.stringify({ number: 42, html_url: 'https://github.com/shendeguize/arkmap/issues/42' }),
    };
  };
  const firstHarness = makeHarness({ db, httpsHandler });
  const first = await firstHarness.handler.main(baseEvent({ requestId }));
  assert.equal(first.ok, false);
  assert.equal(first.code, 'INTERNAL_ERROR');
  assert.equal(firstHarness.calls.github.length, 1, 'GitHub 建单请求只发送一次');
  assert.equal(createdIssues.length, 1);
  const reqBefore = db._raw(reqId);
  const dailyBefore = db._raw(dailyId);
  assert.equal(reqBefore.result, null, 'finish 失败后预占保持 pending，不自动释放');
  assert.equal(dailyBefore.count, 1, 'finish 失败不自动回退计数');

  // 同 requestId 重试与跨日重放：均命中 pending，不再外呼、不二次建单。
  const retryHarness = makeHarness({ db, httpsHandler });
  const retry = await retryHarness.handler.main(baseEvent({ requestId }));
  assert.equal(retry.code, 'PENDING');
  assert.equal(retryHarness.calls.github.length, 0);
  const crossDayHarness = makeHarness({ db, httpsHandler, now: DAY2 });
  const crossDay = await crossDayHarness.handler.main(baseEvent({ requestId }));
  assert.equal(crossDay.code, 'PENDING');
  assert.equal(crossDayHarness.calls.github.length, 0);
  assert.equal(createdIssues.length, 1);
  assert.deepEqual(db._raw(reqId), reqBefore);
  assert.equal(db._raw(dailyId).count, 1);
  assert.equal(db._raw(dailyIdOf(lib.todayString(DAY2))), undefined);

  // 边界（仅内存合成验证，不是线上可执行的管理入口，也不代表应无条件改写 pending）：
  // 当外部已独立确认 Issue #42 已创建时，reservation.finish 可把 pending 收敛为 done，
  // 且对已有非空结果不再覆盖。
  const confirmed = {
    ok: true,
    issue_number: 42,
    issue_url: 'https://github.com/shendeguize/arkmap/issues/42',
    message: '人工独立确认 Issue 已创建',
  };
  const finished = await finish(db, {
    requestKey: `${HASH}:${requestId}`,
    result: confirmed,
    dbMode: 'node',
  });
  assert.deepEqual(finished, { state: 'done', result: confirmed });
  assert.equal(db._raw(dailyId).count, 1, '收敛为 done 不改变每日计数');
  const repeated = await finish(db, {
    requestKey: `${HASH}:${requestId}`,
    result: { ...confirmed, issue_number: 99 },
    dbMode: 'node',
  });
  assert.equal(repeated.state, 'done');
  assert.equal(repeated.result.issue_number, 42);
  assert.equal(db._raw(reqId).result.issue_number, 42, '已有完成结果不被覆盖');

  // 收敛后经 handler 重放：返回原完成结果且不外呼。
  const doneHarness = makeHarness({ db, httpsHandler });
  const done = await doneHarness.handler.main(baseEvent({ requestId }));
  assert.equal(done.ok, true);
  assert.equal(done.duplicate, true);
  assert.equal(done.issue_number, 42);
  assert.equal(doneHarness.calls.github.length, 0);
  assert.equal(createdIssues.length, 1);
});
