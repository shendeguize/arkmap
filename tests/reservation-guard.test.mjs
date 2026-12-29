import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { reserve, finish, release } = require('../cloudfunctions/submitStoreIssue/reservation.js');
const { createHandler } = require('../cloudfunctions/submitStoreIssue/handler.js');

const DAY1 = '2026-12-29';
const DAY2 = '2026-12-30';
const EXPIRE = new Date('2027-01-05T00:00:00Z');
const USER_A = 'user-hash-a';
const USER_B = 'user-hash-b';

function clone(value) {
  if (value === undefined) return undefined;
  if (value instanceof Date) return new Date(value.getTime());
  if (Array.isArray(value)) return value.map(clone);
  if (value && typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) out[k] = clone(v);
    return out;
  }
  return value;
}

const tick = () => new Promise((resolve) => setImmediate(resolve));

function duplicateError(id) {
  const err = new Error(`document.add:fail document with _id ${id} already exists`);
  err.errCode = -501001;
  err.errMsg = err.message;
  return err;
}

function notFoundError(id) {
  const err = new Error(`document.get:fail document with _id ${id} does not exist`);
  err.errCode = -1;
  err.errMsg = err.message;
  return err;
}

// 仅靠事务内 collection.add({_id}) 唯一写锁串行化的数据库：
// 不做乐观版本冲突检测（提交时总是最后写入者胜），用于证明跨实例防重不依赖乐观冲突检测。
// 同一 collection+_id 的 add 按进入顺序等待前一个事务提交/回滚后执行；事务任一步抛错则全部回滚。
function makeSerializedDb(options = {}) {
  const collections = new Map();
  const tails = new Map();
  const stats = { transactions: 0, commits: 0, duplicates: 0, addErrors: 0 };
  const traces = [];
  const hooks = options.hooks || {};

  function bucket(name) {
    if (!collections.has(name)) collections.set(name, new Map());
    return collections.get(name);
  }

  async function acquire(key) {
    const prev = tails.get(key) || Promise.resolve();
    let resolveDone;
    const done = new Promise((resolve) => (resolveDone = resolve));
    const tail = prev.then(() => done);
    tails.set(key, tail);
    await prev;
    return () => {
      resolveDone();
      if (tails.get(key) === tail) tails.delete(key);
    };
  }

  const db = {
    _stats: stats,
    _traces: traces,
    _seed(id, document) {
      bucket('submission_limits').set(id, clone(document));
    },
    _snapshot() {
      return new Map([...bucket('submission_limits')].map(([id, doc]) => [id, clone(doc)]));
    },
    _guardIds() {
      return traces.flatMap((t) => t.ops.filter((o) => o.type === 'add').map((o) => o.id));
    },
    async runTransaction(fn) {
      stats.transactions += 1;
      const txId = stats.transactions;
      const trace = { tx: txId, ops: [] };
      traces.push(trace);
      const writes = new Map();
      const releases = [];

      function keyOf(name, id) {
        return `${name}\u0000${id}`;
      }

      const tx = {
        collection(name) {
          const coll = {
            doc(id) {
              return {
                async get() {
                  trace.ops.push({ type: 'get', collection: name, id });
                  if (hooks.beforeGet) await hooks.beforeGet({ trace, id });
                  if (hooks.yield) await hooks.yield();
                  const map = bucket(name);
                  if (!map.has(id)) throw notFoundError(id);
                  return { data: { ...clone(map.get(id)), _id: id } };
                },
                async set(raw) {
                  trace.ops.push({ type: 'set', collection: name, id });
                  if (hooks.yield) await hooks.yield();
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
                  writes.set(keyOf(name, id), { collection: name, id, kind: 'set', data: clone(raw) });
                  return { updated: 1 };
                },
                async remove() {
                  trace.ops.push({ type: 'remove', collection: name, id });
                  if (hooks.yield) await hooks.yield();
                  writes.set(keyOf(name, id), { collection: name, id, kind: 'remove' });
                  return { deleted: 1 };
                },
              };
            },
          };
          if (options.omitAdd !== true) {
            coll.add = async (doc) => {
              if (!doc || typeof doc !== 'object' || Array.isArray(doc) || typeof doc._id !== 'string' || !doc._id) {
                const err = new Error('document.add:fail 参数必需包含字符串 _id');
                err.errCode = -1;
                throw err;
              }
              const id = doc._id;
              const unlock = await acquire(keyOf(name, id));
              releases.push(unlock);
              trace.ops.push({ type: 'add', collection: name, id });
              if (hooks.yield) await hooks.yield();
              if (hooks.failAdd) {
                stats.addErrors += 1;
                throw hooks.failAdd({ id, collection: name });
              }
              const map = bucket(name);
              const own = writes.get(keyOf(name, id));
              if (map.has(id) || (own && own.kind === 'add')) {
                stats.duplicates += 1;
                throw duplicateError(id);
              }
              const { _id, ...rest } = clone(doc);
              writes.set(keyOf(name, id), { collection: name, id, kind: 'add', data: rest });
              return { inserted: 1, ok: 1, id };
            };
          }
          return coll;
        },
      };

      let committed = false;
      try {
        const result = await fn(tx);
        if (hooks.beforeCommit) await hooks.beforeCommit({ trace, writes });
        for (const write of writes.values()) {
          const map = bucket(write.collection);
          if (write.kind === 'remove') {
            map.delete(write.id);
          } else if (write.kind === 'add') {
            if (map.has(write.id)) {
              stats.duplicates += 1;
              throw duplicateError(write.id);
            }
            map.set(write.id, clone(write.data));
          } else {
            map.set(write.id, clone(write.data));
          }
        }
        committed = true;
        stats.commits += 1;
        return result;
      } finally {
        for (const unlock of releases.reverse()) unlock();
        trace.committed = committed;
      }
    },
  };
  return db;
}

// finish 只持有 requestKey，可能需要先读 req 取得 userKey 才能生成按 userKey 的 guardId；
// 其余操作（reserve/release）必须首句加锁。任何情况下加锁都必须早于所有写入与 daily 读取。
function assertEveryTxGuarded(db, label = '', options = {}) {
  const allowInitialReqRead = options.allowInitialReqRead === true;
  assert.ok(db._traces.length > 0, `${label} 应执行事务`);
  for (const trace of db._traces) {
    const adds = trace.ops.filter((o) => o.type === 'add');
    assert.equal(adds.length, 1, `${label} 每个事务必须且只能加一次 guard 锁`);
    const addIndex = trace.ops.findIndex((o) => o.type === 'add');
    if (allowInitialReqRead) {
      const before = trace.ops.slice(0, addIndex);
      assert.ok(
        before.length === 0 || (before.length === 1 && before[0].type === 'get' && before[0].id.startsWith('req_')),
        `${label} finish 加锁不得晚于任何写入或 daily 读取`
      );
    } else {
      assert.equal(addIndex, 0, `${label} guard add 必须是事务第一步（先于任何读/写拿串行写机会）`);
    }
    assert.ok(
      trace.ops.slice(addIndex + 1).every((o) => o.type !== 'set' || o.id !== (adds[0] && adds[0].id)),
      `${label} 不得用 set 覆盖 guard`
    );
    assert.match(adds[0].id, /^guard_/, `${label} guardId 必须以 guard_ 为前缀`);
    assert.equal(adds[0].collection, 'submission_limits');
    const removes = trace.ops.filter((o) => o.type === 'remove' && o.id === adds[0].id);
    if (trace.committed) {
      assert.equal(removes.length, 1, `${label} 正常返回/提前返回提交前必须 remove 同一 guard`);
      const lastGuardRemove = trace.ops.map((o) => o.type === 'remove' && o.id === adds[0].id).lastIndexOf(true);
      const lastDataOp = trace.ops.reduce((acc, o, i) => (o.type === 'get' || o.type === 'set' || (o.type === 'remove' && o.id !== adds[0].id) ? i : acc), -1);
      assert.ok(lastGuardRemove > lastDataOp, `${label} guard remove 必须晚于所有 req/daily 读写`);
    }
  }
  for (const id of db._snapshot().keys()) {
    assert.ok(!id.startsWith('guard_'), `${label} 提交后不得残留 guard 文档: ${id}`);
  }
  assert.equal(db._stats.duplicates, 0, `${label} 不应出现重复 guard add 失败`);
}

test('guard 串行：无乐观冲突检测时，6 实例并发同一 requestId 仅 1 个 reserved，其余 pending', async () => {
  const db = makeSerializedDb({ hooks: { yield: tick } });
  const results = await Promise.all(Array.from({ length: 6 }, () =>
    reserve(db, { userKey: USER_A, requestKey: `${USER_A}:req-same-guard`, day: DAY1, limit: 5, expireAt: EXPIRE, dbMode: 'node' })
  ));
  const states = results.map((r) => r.state);
  assert.equal(states.filter((s) => s === 'reserved').length, 1, '只能 1 个预占成功');
  assert.equal(states.filter((s) => s === 'pending').length, 5, '其余必须命中 pending');
  const docs = db._snapshot();
  assert.equal(docs.size, 2, '只应有 1 条 daily 与 1 条 req');
  const daily = [...docs.values()].find((d) => d.day === DAY1 && typeof d.count === 'number');
  assert.equal(daily.count, 1, 'daily 计数必须为 1，不能丢更新或超记');
  assertEveryTxGuarded(db, 'reserve-same');
});

test('guard 串行：无乐观冲突检测时，6 个不同 requestId 并发仍不超过 limit', async () => {
  const db = makeSerializedDb({ hooks: { yield: tick } });
  const results = await Promise.all(Array.from({ length: 6 }, (_, i) =>
    reserve(db, { userKey: USER_A, requestKey: `${USER_A}:req-diff-${i}`, day: DAY1, limit: 5, expireAt: EXPIRE, dbMode: 'node' })
  ));
  const states = results.map((r) => r.state);
  assert.equal(states.filter((s) => s === 'reserved').length, 5);
  assert.equal(states.filter((s) => s === 'limited').length, 1);
  const docs = db._snapshot();
  const daily = [...docs.values()].find((d) => d.day === DAY1 && typeof d.count === 'number');
  assert.equal(daily.count, 5, 'daily 必须等于 5 且与成功预占数一致');
  assert.equal([...docs.keys()].filter((id) => id.startsWith('req_')).length, 5);
  assertEveryTxGuarded(db, 'reserve-diff');
});

test('guard 串行：并发 release 两个 pending 请求不会丢更新，daily 正确归零清理', async () => {
  const db = makeSerializedDb({ hooks: { yield: tick } });
  await reserve(db, { userKey: USER_A, requestKey: `${USER_A}:req-rel-1`, day: DAY1, limit: 5, expireAt: EXPIRE, dbMode: 'node' });
  await reserve(db, { userKey: USER_A, requestKey: `${USER_A}:req-rel-2`, day: DAY1, limit: 5, expireAt: EXPIRE, dbMode: 'node' });
  const results = await Promise.all([
    release(db, { userKey: USER_A, requestKey: `${USER_A}:req-rel-1`, day: DAY1, dbMode: 'node' }),
    release(db, { userKey: USER_A, requestKey: `${USER_A}:req-rel-2`, day: DAY1, dbMode: 'node' }),
  ]);
  for (const r of results) assert.deepEqual(r, { state: 'released' });
  assert.equal(db._snapshot().size, 0, '两次 release 后 req 与 daily 均清理');
  assertEveryTxGuarded(db, 'release');
});

test('guard 串行：并发 finish 同一 requestKey 结果一致且只保留首个完成结果', async () => {
  const db = makeSerializedDb({ hooks: { yield: tick } });
  const requestKey = `${USER_A}:req-finish-race`;
  await reserve(db, { userKey: USER_A, requestKey, day: DAY1, limit: 5, expireAt: EXPIRE, dbMode: 'node' });
  const results = await Promise.all(Array.from({ length: 6 }, (_, i) =>
    finish(db, { requestKey, result: { ok: true, issue_number: i + 1 }, dbMode: 'node' })
  ));
  for (const r of results) {
    assert.equal(r.state, 'done');
    assert.equal(r.result.issue_number, results[0].result.issue_number, '所有并发 finish 必须看到同一结果');
  }
  const req = [...db._snapshot().entries()].find(([id]) => id.startsWith('req_'))[1];
  assert.equal(req.result.issue_number, results[0].result.issue_number, '落库结果与返回结果一致');
  assert.equal([...db._snapshot().values()].find((d) => d.day === DAY1).count, 1);
  assertEveryTxGuarded(db, 'finish', { allowInitialReqRead: true });
});

test('guard 身份：同一 userKey 跨日跨请求及 reserve/finish/release 一致，不同用户不同，且不含原始身份', async () => {
  const db = makeSerializedDb();
  const before = db._guardIds().length;
  const key1 = `${USER_A}:req-identity-1`;
  const key2 = `${USER_A}:req-identity-2`;
  await reserve(db, { userKey: USER_A, requestKey: key1, day: DAY1, limit: 5, expireAt: EXPIRE, dbMode: 'node' });
  await reserve(db, { userKey: USER_A, requestKey: key2, day: DAY2, limit: 5, expireAt: EXPIRE, dbMode: 'node' });
  await finish(db, { requestKey: key1, result: { ok: true, issue_number: 7 }, dbMode: 'node' });
  await release(db, { userKey: USER_A, requestKey: key2, day: DAY2, dbMode: 'node' });
  await reserve(db, { userKey: USER_B, requestKey: `${USER_B}:req-identity-1`, day: DAY1, limit: 5, expireAt: EXPIRE, dbMode: 'node' });
  const ids = db._guardIds().slice(before);
  assert.equal(ids.length, 5);
  const userAIds = ids.slice(0, 4);
  for (const id of userAIds) assert.equal(id, userAIds[0], '同一 userKey 的 guardId 必须跨日、跨请求、跨操作一致');
  assert.notEqual(ids[4], userAIds[0], '不同 userKey 必须使用不同 guardId');
  for (const id of ids) {
    assert.match(id, /^guard_[A-Za-z0-9_-]+$/, 'guardId 必须是安全前缀格式');
    assert.ok(!id.includes(USER_A) && !id.includes(USER_B), 'guardId 不得包含原始身份');
  }
  const docIds = new Set([...db._snapshot().keys(), ...db._traces.flatMap((t) => t.ops.map((o) => o.id))]);
  assert.ok(!docIds.has(userAIds[0].replace(/^guard_/, '')), 'guard 不得复用原始 key');
  assertEveryTxGuarded(db, 'identity', { allowInitialReqRead: true });
});

test('guard 回滚：事务抛错时 guard 与 req/daily 全部回滚，下一次可正常获取同一 guard', async () => {
  let failOnce = true;
  const db = makeSerializedDb({
    hooks: {
      beforeCommit() {
        if (failOnce) {
          failOnce = false;
          const err = new Error('ABORT_SYNTHETIC');
          throw err;
        }
      },
    },
  });
  await assert.rejects(
    reserve(db, { userKey: USER_A, requestKey: `${USER_A}:req-rollback`, day: DAY1, limit: 5, expireAt: EXPIRE, dbMode: 'node' }),
    /ABORT_SYNTHETIC/
  );
  assert.equal(db._snapshot().size, 0, '回滚后不得残留 guard/daily/req');
  assert.equal(db._stats.duplicates, 0);
  assert.ok(db._traces[0].ops.some((o) => o.type === 'add' && o.id.startsWith('guard_')), '回滚前确实尝试加锁');
  const ok = await reserve(db, { userKey: USER_A, requestKey: `${USER_A}:req-rollback`, day: DAY1, limit: 5, expireAt: EXPIRE, dbMode: 'node' });
  assert.deepEqual(ok, { state: 'reserved' });
  assert.equal(db._stats.duplicates, 0, '回滚不得遗留 guard 阻塞后续加锁');
  assert.equal(db._snapshot().size, 2);
  assertEveryTxGuarded(db, 'rollback');
});

test('guard fail-closed：Node 模式缺少事务 add 或 remove 时拒绝且不写 req/daily，不回落无锁', async () => {
  for (const omit of ['add', 'remove']) {
    const db = makeSerializedDb(omit === 'add' ? { omitAdd: true } : {});
    if (omit === 'remove') {
      const origRun = db.runTransaction;
      db.runTransaction = (fn) =>
        origRun((tx) => {
          const wrapped = {
            collection(name) {
              const coll = tx.collection(name);
              return {
                add: coll.add,
                doc(id) {
                  const d = coll.doc(id);
                  return { get: d.get, set: d.set };
                },
              };
            },
          };
          return fn(wrapped);
        });
    }
    for (const call of [
      () => reserve(db, { userKey: USER_A, requestKey: `${USER_A}:req-missing-${omit}`, day: DAY1, limit: 5, expireAt: EXPIRE, dbMode: 'node' }),
      () => finish(db, { requestKey: `${USER_A}:req-missing-${omit}`, result: { ok: true }, dbMode: 'node' }),
      () => release(db, { userKey: USER_A, requestKey: `${USER_A}:req-missing-${omit}`, day: DAY1, dbMode: 'node' }),
    ]) {
      await assert.rejects(call(), `缺少 ${omit} 必须拒绝`);
    }
    assert.equal(db._snapshot().size, 0, `缺少 ${omit} 不得落库 req/daily/guard`);
  }
});

test('guard fail-closed：加锁（add）抛出服务异常时拒绝，事务回滚不残留', async () => {
  const lockErr = new Error('document.add:fail -501001 database service unavailable');
  lockErr.errCode = -501001;
  lockErr.errMsg = lockErr.message;
  const db = makeSerializedDb({
    hooks: {
      failAdd() {
        throw lockErr;
      },
    },
  });
  const pendingReqId = `req_${Buffer.from(`${USER_A}:req-lockfail`).toString('hex')}`;
  db._seed(pendingReqId, {
    userKey: USER_A,
    requestKey: `${USER_A}:req-lockfail`,
    day: DAY1,
    result: null,
    updatedAt: new Date('2026-12-29T00:00:00Z'),
    expireAt: EXPIRE,
  });
  for (const call of [
    () => reserve(db, { userKey: USER_A, requestKey: `${USER_A}:req-lockfail-2`, day: DAY1, limit: 5, expireAt: EXPIRE, dbMode: 'node' }),
    () => finish(db, { requestKey: `${USER_A}:req-lockfail`, result: { ok: true }, dbMode: 'node' }),
    () => release(db, { userKey: USER_A, requestKey: `${USER_A}:req-lockfail`, day: DAY1, dbMode: 'node' }),
  ]) {
    await assert.rejects(call(), (e) => e.errCode === -501001);
  }
  assert.equal(db._snapshot().size, 1, '锁失败不得写入任何数据或残留 guard');
  assert.equal([...db._snapshot().values()][0].result, null, '锁失败不得改动原 pending 记录');
});

test('guard fail-closed：handler Node 模式锁获取失败返回服务不可用且不外呼 GitHub', async () => {
  const lockErr = new Error('document.add:fail -502004 database service unavailable');
  lockErr.errCode = -502004;
  lockErr.errMsg = lockErr.message;
  const db = makeSerializedDb({ hooks: { failAdd() { throw lockErr; } } });
  const calls = [];
  const handler = createHandler({
    cloud: {
      getWXContext: () => ({ OPENID: 'guard-openid' }),
      openapi: { security: { msgSecCheck: async () => ({ errCode: 0, result: { suggest: 'pass' } }) } },
    },
    db,
    httpsRequest: async (...args) => {
      calls.push(args);
      return { status: 201, body: JSON.stringify({ number: 1, html_url: 'https://github.com/shendeguize/arkmap/issues/1' }) };
    },
    openapi: { security: { msgSecCheck: async () => ({ errCode: 0, result: { suggest: 'pass' } }) } },
    logger: { error() {}, warn() {}, info() {}, log() {} },
    env: { GITHUB_ISSUE_TOKEN: 'test-token', GITHUB_REPO: 'shendeguize/arkmap', OPENID_HASH_SALT: 'test-salt', ARKMAP_SILENT_ERRORS: '1' },
    now: () => new Date('2026-12-29T04:00:00Z'),
    sleep: async () => {},
    dbMode: 'node',
  });
  const res = await handler.main(baseEvent('req-lockfail-handler'));
  assert.equal(res.ok, false);
  assert.equal(res.code, 'INTERNAL_ERROR');
  assert.equal(res.message, '服务暂不可用，请稍后重试');
  assert.equal(calls.length, 0, '锁失败不得触发任何 GitHub 外呼');
  assert.equal(db._snapshot().size, 0);
});

function baseEvent(requestId) {
  return {
    type: 'new-store',
    city: 'shanghai',
    name: 'guard 并发测试谷店',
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
    source_url: 'https://example.com/guard',
    source_type: 'web_note',
    notes: 'guard 并发仿真文本',
    privacy_ack: true,
    requestId,
  };
}

function makeHandlerForDb(db, calls, openid = 'guard-openid') {
  return createHandler({
    cloud: {
      getWXContext: () => ({ OPENID: openid }),
      openapi: { security: { msgSecCheck: async () => ({ errCode: 0, result: { suggest: 'pass' } }) } },
    },
    db,
    httpsRequest: async (method, url, headers, body) => {
      calls.push({ method, url, body });
      await tick();
      return { status: 201, body: JSON.stringify({ number: 42, html_url: 'https://github.com/shendeguize/arkmap/issues/42' }) };
    },
    openapi: { security: { msgSecCheck: async () => ({ errCode: 0, result: { suggest: 'pass' } }) } },
    logger: { error() {}, warn() {}, info() {}, log() {} },
    env: { GITHUB_ISSUE_TOKEN: 'test-token', GITHUB_REPO: 'shendeguize/arkmap', OPENID_HASH_SALT: 'test-salt', ARKMAP_SILENT_ERRORS: '1' },
    now: () => new Date('2026-12-29T04:00:00Z'),
    sleep: async () => {},
    dbMode: 'node',
  });
}

test('guard 跨实例投稿：6 个独立 handler 实例并发同一 requestId（无乐观冲突检测）仅外呼 1 次', async () => {
  const db = makeSerializedDb({ hooks: { yield: tick } });
  const calls = [];
  const handlers = Array.from({ length: 6 }, () => makeHandlerForDb(db, calls));
  const results = await Promise.all(handlers.map((h) => h.main(baseEvent('req-cross-instance-01'))));
  assert.equal(calls.length, 1, '跨实例并发同一 requestId 只能外呼 GitHub 一次');
  const ok = results.filter((r) => r.ok === true);
  assert.equal(ok.length, 1, '只能有 1 个成功结果');
  assert.equal(results.filter((r) => r.code === 'PENDING').length, 5, '其余必须返回 PENDING');
  const docs = db._snapshot();
  const daily = [...docs.values()].find((d) => d.day === '2026-12-29' && typeof d.count === 'number');
  assert.equal(daily.count, 1, 'daily 计数应为 1');
  assert.equal([...docs.keys()].filter((id) => id.startsWith('req_')).length, 1);
  assertEveryTxGuarded(db, 'cross-instance', { allowInitialReqRead: true });
});

test('旧 wx 模式兼容：事务无 add/remove 时仍按原 doc 读写语义工作', async () => {
  const docs = new Map();
  const db = {
    async runTransaction(fn) {
      const writes = new Map();
      const tx = {
        collection() {
          return {
            doc(id) {
              return {
                async get() {
                  if (!docs.has(id)) throw notFoundError(id);
                  return { data: { ...clone(docs.get(id)), _id: id } };
                },
                async set(raw) {
                  if (!raw || !raw.data) {
                    const err = new Error('parameter data should be object instead of undefined');
                    err.errCode = -1;
                    throw err;
                  }
                  writes.set(id, { kind: 'set', data: clone(raw.data) });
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
      for (const [id, w] of writes) {
        if (w.kind === 'remove') docs.delete(id);
        else docs.set(id, w.data);
      }
      return result;
    },
  };
  const res = await reserve(db, { userKey: USER_A, requestKey: `${USER_A}:req-wx-legacy`, day: DAY1, limit: 5, expireAt: EXPIRE });
  assert.deepEqual(res, { state: 'reserved' });
  const done = await finish(db, { requestKey: `${USER_A}:req-wx-legacy`, result: { ok: true, issue_number: 3 } });
  assert.deepEqual(done, { state: 'done', result: { ok: true, issue_number: 3 } });
  assert.equal(docs.size, 2);
});
