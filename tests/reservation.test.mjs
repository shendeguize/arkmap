import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { reserve, finish, release } = require('../cloudfunctions/submitStoreIssue/reservation.js');

const EXPIRE = new Date('2027-01-03T00:00:00Z');
const DAY = '2026-12-27';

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

function serviceError(errCode, message) {
  const err = new Error(`document.get:fail ${errCode} ${message}`);
  err.errCode = errCode;
  err.errMsg = err.message;
  return err;
}

// 真实 SDK 的 doc.set() 会拒绝写回 _id，报“不能更新_id的值”。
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

// 共享内存数据库 + 乐观事务 mock：多实例共用同一份数据，
// 事务读取时记录版本，提交时若有文档版本变化则拒绝（与云开发事务语义一致）。
// get() 复刻真实 SDK：返回的 data 一定带 _id；set() 遇到 _id 直接拒绝。
function makeSharedDb(options = {}) {
  const collections = new Map();
  const stats = { transactions: 0, conflicts: 0, commits: 0 };
  const hooks = options.hooks || {};

  function bucket(name) {
    if (!collections.has(name)) collections.set(name, new Map());
    return collections.get(name);
  }

  function readState(name, id) {
    const entry = bucket(name).get(id);
    return entry ? { version: entry.version, data: { ...clone(entry.data), _id: id } } : null;
  }

  function read(name, id) {
    const entry = readState(name, id);
    if (!entry) throw notFoundError(id);
    return { data: clone(entry.data) };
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
    _stats: stats,
    _snapshot(name) {
      return new Map([...bucket(name)].map(([id, e]) => [id, clone(e.data)]));
    },
    collection(name) {
      return {
        doc(id) {
          return {
            async get() {
              return read(name, id);
            },
            async set({ data }) {
              const err = rejectReadOnlyId(data);
              if (err) throw err;
              commit([{ collection: name, id, data }]);
            },
            async remove() {
              const map = bucket(name);
              if (!map.has(id)) throw notFoundError(id);
              map.delete(id);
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
      // 提交阶段同步完成，等价于数据库原子提交。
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
      stats.commits += 1;
      return result;
    },
  };
  return db;
}

// 让事务内所有 get() 抛出指定服务异常，用于验证错误码不被当作“未找到”。
function failingReadDb(err) {
  const tx = {
    collection() {
      return {
        doc() {
          return {
            async get() {
              throw err;
            },
            async set() {
              throw new Error('should not write after read failure');
            },
            async remove() {
              throw new Error('should not remove after read failure');
            },
          };
        },
      };
    },
  };
  return {
    async runTransaction(fn) {
      return fn(tx);
    },
  };
}

const tick = () => new Promise((resolve) => setImmediate(resolve));

test('预约：首次预占成功，finish 回填结果，重放返回 done', async () => {
  const db = makeSharedDb();
  const first = await reserve(db, {
    userKey: 'user-a',
    requestKey: 'req-1',
    day: DAY,
    limit: 5,
    expireAt: EXPIRE,
  });
  assert.deepEqual(first, { state: 'reserved' });

  const pending = await reserve(db, {
    userKey: 'user-a',
    requestKey: 'req-1',
    day: DAY,
    limit: 5,
    expireAt: EXPIRE,
  });
  assert.deepEqual(pending, { state: 'pending' });

  const done = await finish(db, { requestKey: 'req-1', result: { ok: true, issue_number: 42 } });
  assert.deepEqual(done, { state: 'done', result: { ok: true, issue_number: 42 } });

  const replay = await reserve(db, {
    userKey: 'user-a',
    requestKey: 'req-1',
    day: DAY,
    limit: 5,
    expireAt: EXPIRE,
  });
  assert.deepEqual(replay, { state: 'done', result: { ok: true, issue_number: 42 } });

  const daily = [...db._snapshot('submission_limits').values()].find((d) => d.day === DAY && typeof d.count === 'number');
  assert.equal(daily.count, 1);
});

test('预约：多实例并发同一 requestKey 仅一个 reserved，其余 pending 或冲突拒绝', async () => {
  const db = makeSharedDb({ hooks: { yield: tick } });
  const results = await Promise.allSettled(
    Array.from({ length: 8 }, () =>
      reserve(db, { userKey: 'user-a', requestKey: 'req-same', day: DAY, limit: 5, expireAt: EXPIRE })
    )
  );
  const fulfilled = results.filter((r) => r.status === 'fulfilled').map((r) => r.value);
  const rejected = results.filter((r) => r.status === 'rejected');
  const reserved = fulfilled.filter((r) => r.state === 'reserved');
  assert.equal(reserved.length, 1, '只能有一个预占成功');
  assert.ok(
    rejected.every((r) => /conflict/i.test(String(r.reason && r.reason.message))),
    '失败只应来自事务冲突'
  );
  for (const value of fulfilled) assert.ok(['reserved', 'pending'].includes(value.state));
  assert.ok(db._stats.conflicts > 0, 'mock 应实际触发冲突拒绝');

  await finish(db, { requestKey: 'req-same', result: { ok: true } });
  const replay = await reserve(db, {
    userKey: 'user-a',
    requestKey: 'req-same',
    day: DAY,
    limit: 5,
    expireAt: EXPIRE,
  });
  assert.deepEqual(replay, { state: 'done', result: { ok: true } });
  const daily = [...db._snapshot('submission_limits').values()].filter((d) => d.day === DAY && typeof d.count === 'number');
  assert.equal(daily.length, 1);
  assert.equal(daily[0].count, 1);
});

test('预约：多实例并发不同 requestKey 不突破每日 limit', async () => {
  const db = makeSharedDb({ hooks: { yield: tick } });
  const limit = 5;
  const total = 20;
  const settled = new Map(); // requestKey -> reserved | limited | pending

  async function attempt(i) {
    const key = `req-${i}`;
    for (let round = 0; round < 50; round++) {
      try {
        const res = await reserve(db, {
          userKey: 'user-a',
          requestKey: key,
          day: DAY,
          limit,
          expireAt: EXPIRE,
        });
        settled.set(key, res.state);
        if (res.state !== 'pending') return;
      } catch (err) {
        const code = err && (err.errCode !== undefined ? err.errCode : err.code);
        if (code !== 'DATABASE_TRANSACTION_CONFLICT') throw err;
        await tick();
      }
    }
  }

  await Promise.all(Array.from({ length: total }, (_, i) => attempt(i)));
  const states = [...settled.values()];
  assert.equal(states.length, total, '所有请求最终都应有确定状态');
  assert.equal(states.filter((s) => s === 'reserved').length, limit);
  assert.equal(states.filter((s) => s === 'limited').length, total - limit);
  const daily = [...db._snapshot('submission_limits').values()].find((d) => d.day === DAY && typeof d.count === 'number');
  assert.equal(daily.count, limit);
});

test('预约：超过上限返回 limited 且不新增请求记录', async () => {
  const db = makeSharedDb();
  for (let i = 0; i < 2; i++) {
    const res = await reserve(db, {
      userKey: 'user-a',
      requestKey: `req-${i}`,
      day: DAY,
      limit: 2,
      expireAt: EXPIRE,
    });
    assert.deepEqual(res, { state: 'reserved' });
  }
  const limited = await reserve(db, {
    userKey: 'user-a',
    requestKey: 'req-over',
    day: DAY,
    limit: 2,
    expireAt: EXPIRE,
  });
  assert.deepEqual(limited, { state: 'limited' });
  const docs = db._snapshot('submission_limits');
  assert.equal(docs.size, 3, '2 条请求 + 1 条每日计数');
  const daily = [...docs.values()].find((d) => d.day === DAY && typeof d.count === 'number');
  assert.equal(daily.count, 2);
});

test('预约：事务异常拒绝且不留下部分写入', async () => {
  let fail = true;
  const db = makeSharedDb({
    hooks: {
      yield: tick,
      async beforeCommit() {
        if (fail) throw new Error('db transaction aborted');
      },
    },
  });
  await assert.rejects(
    reserve(db, { userKey: 'user-a', requestKey: 'req-fail', day: DAY, limit: 5, expireAt: EXPIRE }),
    /aborted/
  );
  assert.equal(db._snapshot('submission_limits').size, 0);

  fail = false;
  const retried = await reserve(db, {
    userKey: 'user-a',
    requestKey: 'req-fail',
    day: DAY,
    limit: 5,
    expireAt: EXPIRE,
  });
  assert.deepEqual(retried, { state: 'reserved' });
});

test('预约：底层 runTransaction 抛错时直接拒绝', async () => {
  const db = {
    collection() {
      throw new Error('should not be called');
    },
    async runTransaction() {
      throw new Error('transaction unavailable');
    },
  };
  await assert.rejects(
    reserve(db, { userKey: 'user-a', requestKey: 'req-x', day: DAY, limit: 5, expireAt: EXPIRE }),
    /transaction unavailable/
  );
  await assert.rejects(finish(db, { requestKey: 'req-x', result: { ok: true } }), /unavailable/);
});

test('预约：finish 保护已完成结果，不覆盖已有结果，也不接受空结果', async () => {
  const db = makeSharedDb();
  await reserve(db, { userKey: 'user-a', requestKey: 'req-done', day: DAY, limit: 5, expireAt: EXPIRE });
  await finish(db, { requestKey: 'req-done', result: { ok: true, issue_number: 1 } });
  const again = await finish(db, { requestKey: 'req-done', result: { ok: true, issue_number: 2 } });
  assert.deepEqual(again, { state: 'done', result: { ok: true, issue_number: 1 } });
  const replay = await reserve(db, {
    userKey: 'user-a',
    requestKey: 'req-done',
    day: DAY,
    limit: 5,
    expireAt: EXPIRE,
  });
  assert.deepEqual(replay, { state: 'done', result: { ok: true, issue_number: 1 } });

  await assert.rejects(finish(db, { requestKey: 'req-done', result: null }), /result 不能为空/);
  await assert.rejects(finish(db, { requestKey: 'req-missing', result: { ok: true } }), /未找到/);
  await reserve(db, { userKey: 'user-a', requestKey: 'req-open', day: DAY, limit: 5, expireAt: EXPIRE });
  await assert.rejects(finish(db, { requestKey: 'req-open', result: undefined }), /result 不能为空/);
});

test('预约：请求归属校验与输入校验', async () => {
  const db = makeSharedDb();
  await reserve(db, { userKey: 'user-a', requestKey: 'req-owner', day: DAY, limit: 5, expireAt: EXPIRE });
  await assert.rejects(
    reserve(db, { userKey: 'user-b', requestKey: 'req-owner', day: DAY, limit: 5, expireAt: EXPIRE }),
    /归属不一致/
  );
  await assert.rejects(
    reserve(db, { userKey: '', requestKey: 'req-1', day: DAY, limit: 5, expireAt: EXPIRE }),
    /userKey/
  );
  await assert.rejects(
    reserve(db, { userKey: 'u', requestKey: 'r', day: DAY, limit: 0, expireAt: EXPIRE }),
    /limit/
  );
  await assert.rejects(
    reserve(db, { userKey: 'u', requestKey: 'r', day: DAY, limit: 5, expireAt: 'bad' }),
    /expireAt/
  );
});

test('预约：release 仅释放未完成请求并回退计数，已完成的不受影响', async () => {
  const db = makeSharedDb();
  await reserve(db, { userKey: 'user-a', requestKey: 'req-r1', day: DAY, limit: 2, expireAt: EXPIRE });
  assert.deepEqual(
    await release(db, { userKey: 'user-a', requestKey: 'req-r1', day: DAY }),
    { state: 'released' }
  );
  const docs = db._snapshot('submission_limits');
  assert.equal(docs.size, 0, '计数归零后清理当日记录');
  const retried = await reserve(db, {
    userKey: 'user-a',
    requestKey: 'req-r1',
    day: DAY,
    limit: 2,
    expireAt: EXPIRE,
  });
  assert.deepEqual(retried, { state: 'reserved' });

  await finish(db, { requestKey: 'req-r1', result: { ok: true, issue_number: 7 } });
  const afterDone = await release(db, { userKey: 'user-a', requestKey: 'req-r1', day: DAY });
  assert.deepEqual(afterDone, { state: 'done', result: { ok: true, issue_number: 7 } });
  const still = await reserve(db, {
    userKey: 'user-a',
    requestKey: 'req-r1',
    day: DAY,
    limit: 2,
    expireAt: EXPIRE,
  });
  assert.deepEqual(still, { state: 'done', result: { ok: true, issue_number: 7 } });
});

test('预约：记录写入 expireAt（TTL 7 天）且次日配额独立', async () => {
  const db = makeSharedDb();
  const today = new Date('2026-12-27T00:00:00Z');
  const expireAt = new Date(today.getTime() + 7 * 86400000);
  await reserve(db, { userKey: 'user-a', requestKey: 'req-ttl', day: '2026-12-27', limit: 1, expireAt });
  const docs = db._snapshot('submission_limits');
  for (const doc of docs.values()) {
    assert.equal(new Date(doc.expireAt).toISOString(), expireAt.toISOString());
  }
  const nextDay = await reserve(db, {
    userKey: 'user-a',
    requestKey: 'req-ttl-next',
    day: '2026-12-28',
    limit: 1,
    expireAt,
  });
  assert.deepEqual(nextDay, { state: 'reserved' });
});

test('预约：真实 get 返回 _id 时 finish/release 展开写回不带只读字段', async () => {
  const db = makeSharedDb();
  await reserve(db, { userKey: 'user-a', requestKey: 'req-id-1', day: DAY, limit: 2, expireAt: EXPIRE });
  const before = db._snapshot('submission_limits');
  assert.ok([...before.keys()].some((id) => id.startsWith('req_')));

  const done = await finish(db, { requestKey: 'req-id-1', result: { ok: true, issue_number: 9 } });
  assert.deepEqual(done, { state: 'done', result: { ok: true, issue_number: 9 } });

  const docs = db._snapshot('submission_limits');
  const reqDoc = [...docs.entries()].find(([id]) => id.startsWith('req_'))[1];
  assert.equal(Object.prototype.hasOwnProperty.call(reqDoc, '_id'), false, '写回数据不应包含 _id');
  assert.equal(reqDoc.result.issue_number, 9);

  const released = await release(db, { userKey: 'user-a', requestKey: 'req-id-1', day: DAY });
  assert.deepEqual(released, { state: 'done', result: { ok: true, issue_number: 9 } });

  // 多请求复用 daily 文档走 release 写回分支：daily 文档也必须剔除 _id。
  await reserve(db, { userKey: 'user-a', requestKey: 'req-id-2', day: DAY, limit: 2, expireAt: EXPIRE });
  await reserve(db, { userKey: 'user-a', requestKey: 'req-id-3', day: DAY, limit: 2, expireAt: EXPIRE });
  const afterRelease = await release(db, { userKey: 'user-a', requestKey: 'req-id-2', day: DAY });
  assert.deepEqual(afterRelease, { state: 'released' });
  const daily = [...db._snapshot('submission_limits').entries()].find(([id]) => id.startsWith('daily_'))[1];
  assert.equal(daily.count, 1);
  assert.equal(Object.prototype.hasOwnProperty.call(daily, '_id'), false, 'daily 写回数据不应包含 _id');
});

test('预约：-502004 为集合数量超限，属服务异常，不能按“不存在”处理', async () => {
  const err = serviceError(-502004, 'database exceed collection limit');
  const db = failingReadDb(err);
  await assert.rejects(
    reserve(db, { userKey: 'user-a', requestKey: 'req-502004', day: DAY, limit: 5, expireAt: EXPIRE }),
    (e) => e.errCode === -502004
  );
  await assert.rejects(
    finish(db, { requestKey: 'req-502004', result: { ok: true } }),
    (e) => e.errCode === -502004
  );
  await assert.rejects(
    release(db, { userKey: 'user-a', requestKey: 'req-502004', day: DAY }),
    (e) => e.errCode === -502004
  );
});

test('预约：集合不存在等其他数据库服务异常同样拒绝', async () => {
  for (const errCode of [-501001, -502001, -502003, -502005]) {
    const db = failingReadDb(serviceError(errCode, 'database service error'));
    await assert.rejects(
      reserve(db, { userKey: 'user-a', requestKey: `req-${errCode}`, day: DAY, limit: 5, expireAt: EXPIRE }),
      (e) => e.errCode === errCode,
      `reserve 应透传 ${errCode}`
    );
    await assert.rejects(
      finish(db, { requestKey: `req-${errCode}`, result: { ok: true } }),
      (e) => e.errCode === errCode,
      `finish 应透传 ${errCode}`
    );
    await assert.rejects(
      release(db, { userKey: 'user-a', requestKey: `req-${errCode}`, day: DAY }),
      (e) => e.errCode === errCode,
      `release 应透传 ${errCode}`
    );
  }
});

test('预约：文档不存在（真实 SDK 错误形态）仍按未找到处理', async () => {
  const db = makeSharedDb();
  // reserve 首次读取不存在应正常进入预占，而不是抛错。
  const ok = await reserve(db, { userKey: 'user-a', requestKey: 'req-missing-1', day: DAY, limit: 2, expireAt: EXPIRE });
  assert.deepEqual(ok, { state: 'reserved' });
  // finish 找不到请求记录给出“未找到待完成请求”。
  await assert.rejects(finish(db, { requestKey: 'req-never-existed', result: { ok: true } }), /未找到待完成请求/);
  // release 找不到请求记录按已释放处理。
  assert.deepEqual(await release(db, { userKey: 'user-a', requestKey: 'req-never-existed', day: DAY }), { state: 'released' });
  // DATABASE_DOCUMENT_NOT_EXIST 也视为未找到。
  const db2 = failingReadDb(Object.assign(new Error('document not exist'), { errCode: 'DATABASE_DOCUMENT_NOT_EXIST' }));
  assert.deepEqual(
    await release(db2, { userKey: 'user-a', requestKey: 'req-legacy', day: DAY }),
    { state: 'released' }
  );
});


// 生产实际物理结构（PG Document，经控制台证实，仅以占位值示意）：
// daily: { _id, data: { count, day, expireAt: Date, updatedAt: Date } }
// req:   { _id, data: { data: { day, expireAt, requestKey, result: null, updatedAt, userKey }, result: { ... }, updatedAt } }
function makePhysicalDb(options = {}) {
  const docs = new Map();
  const stats = { transactions: 0, conflicts: 0 };
  const hooks = options.hooks || {};
  const setMode = options.setMode || 'node';
  const cloneKeepDate = (value) =>
    value === undefined ? undefined : structuredClone(value);

  function readState(id) {
    const entry = docs.get(id);
    return entry ? { version: entry.version, data: { ...cloneKeepDate(entry.data), _id: id } } : null;
  }
  function assertNoReadOnly(input, mode) {
    if (!input || typeof input !== 'object' || Array.isArray(input)) {
      const err = new Error('参数必需是非空对象');
      err.errCode = -1;
      throw err;
    }
    if (Object.prototype.hasOwnProperty.call(input, '_id')) {
      const err = new Error('不能更新_id的值');
      err.errCode = -1;
      throw err;
    }
    if (mode === 'wx' && (!input.data || typeof input.data !== 'object')) {
      const err = new Error('parameter data should be object instead of undefined');
      err.errCode = -1;
      throw err;
    }
  }
  function unwrapSet(input, mode) {
    assertNoReadOnly(input, mode);
    return mode === 'wx' ? cloneKeepDate(input.data) : cloneKeepDate(input);
  }
  const db = {
    _stats: stats,
    _snapshot() {
      return new Map([...docs].map(([id, e]) => [id, cloneKeepDate(e.data)]));
    },
    _seed(id, document) {
      docs.set(id, { version: 1, data: cloneKeepDate(document) });
    },
    async runTransaction(fn) {
      stats.transactions += 1;
      const reads = new Map();
      const writes = new Map();
      const tx = {
        collection() {
          return {
            // node-sdk 事务 unique add：仅 Node 模式需要提供的 guard 锁接口。
            ...(setMode === 'node'
              ? {
                  async add(document) {
                    if (hooks.yield) await hooks.yield();
                    if (!document || typeof document !== 'object' || Array.isArray(document) || typeof document._id !== 'string' || !document._id) {
                      const err = new Error('参数必需包含字符串 _id');
                      err.errCode = -1;
                      throw err;
                    }
                    const id = document._id;
                    if (docs.has(id) || (writes.has(id) && writes.get(id).add)) {
                      const err = new Error(`document with _id ${id} already exists`);
                      err.errCode = -501001;
                      throw err;
                    }
                    const { _id, ...data } = cloneKeepDate(document);
                    writes.set(id, { id, data, add: true });
                    return { inserted: 1, ok: 1, id };
                  },
                }
              : {}),
            doc(id) {
              return {
                async get() {
                  if (hooks.yield) await hooks.yield();
                  const entry = readState(id);
                  reads.set(id, entry ? entry.version : 0);
                  return { data: entry ? cloneKeepDate(entry.data) : null };
                },
                async set(input) {
                  if (hooks.yield) await hooks.yield();
                  const data = unwrapSet(input, setMode);
                  writes.set(id, { id, data });
                  return { updated: 1, upserted: [{ _id: id }] };
                },
                async remove() {
                  if (hooks.yield) await hooks.yield();
                  writes.set(id, { id, remove: true });
                  return { deleted: 1 };
                },
              };
            },
          };
        },
      };
      const result = await fn(tx);
      for (const [id, version] of reads) {
        const entry = docs.get(id);
        const currentVersion = entry ? entry.version : 0;
        if (currentVersion !== version) {
          stats.conflicts += 1;
          throw conflictError();
        }
      }
      for (const write of writes.values()) {
        if (write.remove) {
          docs.delete(write.id);
        } else {
          if (write.add && docs.has(write.id)) {
            const err = new Error(`document with _id ${write.id} already exists`);
            err.errCode = -501001;
            throw err;
          }
          const prev = docs.get(write.id);
          docs.set(write.id, { version: (prev ? prev.version : 0) + 1, data: cloneKeepDate(write.data) });
        }
      }
      return result;
    },
  };
  return db;
}

const LEGACY_DAY = '2026-12-28';
const LEGACY_USER = 'user-legacy-hash';
const LEGACY_REQ_KEY = 'user-legacy-hash:req-legacy-0001';
const LEGACY_EXPIRE = new Date('2027-01-04T00:00:00Z');
const LEGACY_UPDATED = new Date('2026-12-28T00:00:00Z');
const LEGACY_RESULT = {
  ok: true,
  issue_number: 8,
  issue_url: 'https://github.com/shendeguize/arkmap/issues/8',
  message: 'done',
};
const DAILY_ID = `daily_${Buffer.from(`${LEGACY_USER}\n${LEGACY_DAY}`).toString('hex')}`;
const REQ_ID = `req_${Buffer.from(LEGACY_REQ_KEY).toString('hex')}`;

function seedProductionShape(db) {
  db._seed(DAILY_ID, {
    data: { count: 1, day: LEGACY_DAY, expireAt: LEGACY_EXPIRE, updatedAt: LEGACY_UPDATED },
  });
  db._seed(REQ_ID, {
    data: {
      data: {
        day: LEGACY_DAY,
        expireAt: LEGACY_EXPIRE,
        requestKey: LEGACY_REQ_KEY,
        result: null,
        updatedAt: LEGACY_UPDATED,
        userKey: LEGACY_USER,
      },
      result: LEGACY_RESULT,
      updatedAt: LEGACY_UPDATED,
    },
  });
}

test('双SDK/旧结构：node 模式 doc.set 裸文档且读回保留 Date 与规范层级', async () => {
  const db = makePhysicalDb({ setMode: 'node' });
  const res = await reserve(db, {
    userKey: LEGACY_USER,
    requestKey: LEGACY_REQ_KEY,
    day: LEGACY_DAY,
    limit: 5,
    expireAt: LEGACY_EXPIRE,
    dbMode: 'node',
  });
  assert.deepEqual(res, { state: 'reserved' });
  const docs = db._snapshot();
  const daily = docs.get(DAILY_ID);
  const req = docs.get(REQ_ID);
  assert.equal(Object.prototype.hasOwnProperty.call(daily, 'data'), false, 'node 模式 daily 不应再包一层 data');
  assert.equal(daily.count, 1);
  assert.equal(daily.day, LEGACY_DAY);
  assert.ok(daily.expireAt instanceof Date);
  assert.ok(daily.updatedAt instanceof Date);
  assert.equal(Object.prototype.hasOwnProperty.call(req, 'data'), false, 'node 模式 req 不应再包一层 data');
  assert.equal(req.userKey, LEGACY_USER);
  assert.equal(req.requestKey, LEGACY_REQ_KEY);
  assert.equal(req.result, null);
  assert.ok(req.expireAt instanceof Date);
  await finish(db, { requestKey: LEGACY_REQ_KEY, result: LEGACY_RESULT, dbMode: 'node' });
  const after = db._snapshot().get(REQ_ID);
  assert.equal(after.result.issue_number, 8);
  assert.equal(Object.prototype.hasOwnProperty.call(after, 'data'), false);
});

test('双SDK/旧结构：wx 模式 doc.set 必须 {data:文档}，落库不出现双层 data', async () => {
  const db = makePhysicalDb({ setMode: 'wx' });
  const res = await reserve(db, {
    userKey: LEGACY_USER,
    requestKey: LEGACY_REQ_KEY,
    day: LEGACY_DAY,
    limit: 5,
    expireAt: LEGACY_EXPIRE,
    dbMode: 'wx',
  });
  assert.deepEqual(res, { state: 'reserved' });
  const docs = db._snapshot();
  for (const [id, doc] of docs) {
    assert.ok(id.startsWith('daily_') || id.startsWith('req_'), '只应有 daily/req 文档');
    assert.equal(Object.prototype.hasOwnProperty.call(doc, 'data'), false, 'wx 落库不应有顶层 data');
  }
  const daily = docs.get(DAILY_ID);
  const req = docs.get(REQ_ID);
  assert.ok(daily.expireAt instanceof Date);
  assert.ok(req.expireAt instanceof Date);
  await finish(db, { requestKey: LEGACY_REQ_KEY, result: LEGACY_RESULT, dbMode: 'wx' });
  for (const doc of docs.values()) {
    assert.equal(Object.prototype.hasOwnProperty.call(doc, 'data'), false);
  }
});

test('双SDK/旧结构：生产既有 daily{data:{...}} 仍被识别并计入每日 5 次上限', async () => {
  const db = makePhysicalDb({ setMode: 'node' });
  seedProductionShape(db);
  for (let i = 0; i < 4; i++) {
    const res = await reserve(db, {
      userKey: LEGACY_USER,
      requestKey: `user-legacy-hash:req-new-${i}`,
      day: LEGACY_DAY,
      limit: 5,
      expireAt: LEGACY_EXPIRE,
      dbMode: 'node',
    });
    assert.deepEqual(res, { state: 'reserved' });
  }
  const limited = await reserve(db, {
    userKey: LEGACY_USER,
    requestKey: 'user-legacy-hash:req-new-over',
    day: LEGACY_DAY,
    limit: 5,
    expireAt: LEGACY_EXPIRE,
    dbMode: 'node',
  });
  assert.deepEqual(limited, { state: 'limited' });
  const daily = db._snapshot().get(DAILY_ID);
  assert.equal(Object.prototype.hasOwnProperty.call(daily, 'data'), false, '已授权事务写回后应为规范结构');
  assert.equal(daily.count, 5);
});

test('双SDK/旧结构：生产既有嵌套成功 req 直接重放 done 且不新增 req/daily 写入', async () => {
  const db = makePhysicalDb({ setMode: 'node' });
  seedProductionShape(db);
  const before = db._snapshot();
  const res = await reserve(db, {
    userKey: LEGACY_USER,
    requestKey: LEGACY_REQ_KEY,
    day: LEGACY_DAY,
    limit: 5,
    expireAt: LEGACY_EXPIRE,
    dbMode: 'node',
  });
  assert.deepEqual(res, { state: 'done', result: LEGACY_RESULT });
  const after = db._snapshot();
  assert.deepEqual([...after.keys()].sort(), [...before.keys()].sort());
  assert.deepEqual(after.get(REQ_ID), before.get(REQ_ID));
  assert.deepEqual(after.get(DAILY_ID), before.get(DAILY_ID));
  assert.equal(db._stats.transactions, 1);
});

function seedPendingProductionShape(db) {
  // 旧 node-sdk 的 reserve 写入的待定记录：单层包装 { data: 请求字段 }。
  db._seed(REQ_ID, {
    data: {
      userKey: LEGACY_USER,
      requestKey: LEGACY_REQ_KEY,
      day: LEGACY_DAY,
      result: null,
      updatedAt: LEGACY_UPDATED,
      expireAt: LEGACY_EXPIRE,
    },
  });
}

test('双SDK/旧结构：生产既有嵌套 pending req 返回 pending，不重投不修改', async () => {
  const db = makePhysicalDb({ setMode: 'node' });
  seedPendingProductionShape(db);
  const before = db._snapshot().get(REQ_ID);
  const res = await reserve(db, {
    userKey: LEGACY_USER,
    requestKey: LEGACY_REQ_KEY,
    day: LEGACY_DAY,
    limit: 5,
    expireAt: LEGACY_EXPIRE,
    dbMode: 'node',
  });
  assert.deepEqual(res, { state: 'pending' });
  assert.deepEqual(db._snapshot().get(REQ_ID), before);
  // pending 上再次 reserve 仍为 pending，不会进入 GitHub 发送路径。
  const again = await reserve(db, {
    userKey: LEGACY_USER,
    requestKey: LEGACY_REQ_KEY,
    day: LEGACY_DAY,
    limit: 5,
    expireAt: LEGACY_EXPIRE,
    dbMode: 'node',
  });
  assert.deepEqual(again, { state: 'pending' });
  assert.deepEqual(db._snapshot().get(REQ_ID), before);
});

test('双SDK/旧结构：旧 pending finish 写回规范单层结构并保留 Date', async () => {
  const db = makePhysicalDb({ setMode: 'node' });
  seedPendingProductionShape(db);
  const res = await finish(db, {
    requestKey: LEGACY_REQ_KEY,
    result: LEGACY_RESULT,
    dbMode: 'node',
  });
  assert.deepEqual(res, { state: 'done', result: LEGACY_RESULT });
  const req = db._snapshot().get(REQ_ID);
  assert.equal(Object.prototype.hasOwnProperty.call(req, 'data'), false);
  assert.equal(req.userKey, LEGACY_USER);
  assert.equal(req.result.issue_number, 8);
  assert.ok(req.expireAt instanceof Date);
  assert.ok(req.updatedAt instanceof Date);
});

test('双SDK/旧结构：旧 pending release 回退 daily 计数并保持规范结构', async () => {
  const db = makePhysicalDb({ setMode: 'node' });
  seedProductionShape(db);
  db._seed(REQ_ID, {
    data: {
      userKey: LEGACY_USER,
      requestKey: LEGACY_REQ_KEY,
      day: LEGACY_DAY,
      result: null,
      updatedAt: LEGACY_UPDATED,
      expireAt: LEGACY_EXPIRE,
    },
  });
  const res = await release(db, {
    userKey: LEGACY_USER,
    requestKey: LEGACY_REQ_KEY,
    day: LEGACY_DAY,
    dbMode: 'node',
  });
  assert.deepEqual(res, { state: 'released' });
  assert.equal(db._snapshot().has(REQ_ID), false);
  // 计数回退为 0 时 release 会删除当日 daily 文档（原行为）。
  assert.equal(db._snapshot().has(DAILY_ID), false);
});

test('双SDK/旧结构：旧 node-sdk 单层包装 {data:{count..}}/{data:{userKey..}} 仍兼容', async () => {
  const db = makePhysicalDb({ setMode: 'node' });
  db._seed(DAILY_ID, {
    data: { count: 1, day: LEGACY_DAY, expireAt: LEGACY_EXPIRE, updatedAt: LEGACY_UPDATED },
  });
  db._seed(REQ_ID, {
    data: {
      userKey: LEGACY_USER,
      requestKey: LEGACY_REQ_KEY,
      day: LEGACY_DAY,
      result: LEGACY_RESULT,
      updatedAt: LEGACY_UPDATED,
      expireAt: LEGACY_EXPIRE,
    },
  });
  const res = await reserve(db, {
    userKey: LEGACY_USER,
    requestKey: LEGACY_REQ_KEY,
    day: LEGACY_DAY,
    limit: 5,
    expireAt: LEGACY_EXPIRE,
    dbMode: 'node',
  });
  assert.deepEqual(res, { state: 'done', result: LEGACY_RESULT });
  const daily = await reserve(db, {
    userKey: LEGACY_USER,
    requestKey: 'user-legacy-hash:req-legacy-0002',
    day: LEGACY_DAY,
    limit: 5,
    expireAt: LEGACY_EXPIRE,
    dbMode: 'node',
  });
  assert.deepEqual(daily, { state: 'reserved' });
  const doc = db._snapshot().get(DAILY_ID);
  assert.equal(Object.prototype.hasOwnProperty.call(doc, 'data'), false);
  assert.equal(doc.count, 2);
});

test('双SDK/旧结构：嵌套记录损坏或未知结构 fail closed，不写库不误判 done/pending', async () => {
  const cases = [
    ['未知顶层字段', { data: { data: { day: LEGACY_DAY, expireAt: LEGACY_EXPIRE, requestKey: LEGACY_REQ_KEY, result: null, updatedAt: LEGACY_UPDATED, userKey: LEGACY_USER }, result: LEGACY_RESULT, updatedAt: LEGACY_UPDATED, extra: 'x' } }],
    ['内外结果冲突', { data: { data: { day: LEGACY_DAY, expireAt: LEGACY_EXPIRE, requestKey: LEGACY_REQ_KEY, result: { ok: true, issue_number: 1 }, updatedAt: LEGACY_UPDATED, userKey: LEGACY_USER }, result: LEGACY_RESULT, updatedAt: LEGACY_UPDATED } }],
    ['内层结果非空外层空', { data: { data: { day: LEGACY_DAY, expireAt: LEGACY_EXPIRE, requestKey: LEGACY_REQ_KEY, result: LEGACY_RESULT, updatedAt: LEGACY_UPDATED, userKey: LEGACY_USER }, result: null, updatedAt: LEGACY_UPDATED } }],
    ['缺少 data', { data: { result: LEGACY_RESULT, updatedAt: LEGACY_UPDATED } }],
    ['result 非对象', { data: { data: { day: LEGACY_DAY, expireAt: LEGACY_EXPIRE, requestKey: LEGACY_REQ_KEY, result: null, updatedAt: LEGACY_UPDATED, userKey: LEGACY_USER }, result: 'bad', updatedAt: LEGACY_UPDATED } }],
    ['Date 被写坏', { data: { data: { day: LEGACY_DAY, expireAt: 'not-a-date', requestKey: LEGACY_REQ_KEY, result: null, updatedAt: LEGACY_UPDATED, userKey: LEGACY_USER }, result: LEGACY_RESULT, updatedAt: LEGACY_UPDATED } }],
    ['嵌套但外层 result 为 null', { data: { data: { day: LEGACY_DAY, expireAt: LEGACY_EXPIRE, requestKey: LEGACY_REQ_KEY, result: null, updatedAt: LEGACY_UPDATED, userKey: LEGACY_USER }, result: null, updatedAt: LEGACY_UPDATED } }],
  ];
  for (const [label, doc] of cases) {
    const db = makePhysicalDb({ setMode: 'node' });
    db._seed(REQ_ID, doc);
    await assert.rejects(
      reserve(db, {
        userKey: LEGACY_USER,
        requestKey: LEGACY_REQ_KEY,
        day: LEGACY_DAY,
        limit: 5,
        expireAt: LEGACY_EXPIRE,
        dbMode: 'node',
      }),
      /结构异常/,
      label
    );
    assert.equal(db._snapshot().get(REQ_ID).data !== undefined || db._snapshot().get(REQ_ID).count !== undefined, true);
    assert.equal(db._stats.transactions, 1, `${label} 不应重试或产生写入`);
  }
});

test('双SDK/旧结构：daily 损坏 fail closed 且不重置计数', async () => {
  for (const doc of [
    { data: { count: '1', day: LEGACY_DAY, expireAt: LEGACY_EXPIRE, updatedAt: LEGACY_UPDATED } },
    { data: { count: -1, day: LEGACY_DAY, expireAt: LEGACY_EXPIRE, updatedAt: LEGACY_UPDATED } },
    { data: { count: 1, day: LEGACY_DAY, expireAt: LEGACY_EXPIRE, updatedAt: LEGACY_UPDATED, extra: 1 } },
    { data: { data: { count: 1, day: LEGACY_DAY, expireAt: LEGACY_EXPIRE, updatedAt: LEGACY_UPDATED }, extra: 1 } },
    { data: { count: 1, day: '2026-12-27', expireAt: LEGACY_EXPIRE, updatedAt: LEGACY_UPDATED } },
  ]) {
    const db = makePhysicalDb({ setMode: 'node' });
    db._seed(DAILY_ID, doc);
    await assert.rejects(
      reserve(db, {
        userKey: LEGACY_USER,
        requestKey: 'user-legacy-hash:req-bad-daily',
        day: LEGACY_DAY,
        limit: 5,
        expireAt: LEGACY_EXPIRE,
        dbMode: 'node',
      }),
      /结构异常/
    );
  }
});
