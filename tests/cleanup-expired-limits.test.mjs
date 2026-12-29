import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CF_ROOT = path.join(ROOT, 'maintenance', 'cleanupExpiredSubmissionLimits');
const cleanup = require(path.join(CF_ROOT, 'cleanup.js'));

const NOW = new Date('2026-12-28T12:00:00Z');
const COLLECTION = 'submission_limits';

function clone(value) {
  if (value === undefined) return undefined;
  if (value instanceof Date) return new Date(value.getTime());
  if (Array.isArray(value)) return value.map(clone);
  if (value && typeof value === 'object') {
    const out = {};
    for (const [key, item] of Object.entries(value)) out[key] = clone(item);
    return out;
  }
  return value;
}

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

function conflictError() {
  const err = new Error('transaction conflict');
  err.errCode = 'DATABASE_TRANSACTION_CONFLICT';
  return err;
}

// 共享内存数据库 + 乐观事务 mock：与 reservation.test.mjs 相同的 SDK 语义。
// 支持 where({ expireAt: lt(cutoff) }).limit(n).get()，用于模拟真实查询。
function makeSharedDb(options = {}) {
  const collections = new Map();
  const stats = { transactions: 0, conflicts: 0, commits: 0, queries: 0, removes: 0, sets: 0 };
  const hooks = options.hooks || {};
  const listeners = options.listeners || {};

  function bucket(name) {
    if (!collections.has(name)) collections.set(name, new Map());
    return collections.get(name);
  }

  function readState(name, id) {
    const entry = bucket(name).get(id);
    return entry ? { version: entry.version, data: { ...clone(entry.data), _id: id } } : null;
  }

  function matches(doc, condition) {
    for (const [key, value] of Object.entries(condition || {})) {
      if (value && value.__op === 'lt') {
        const actual = doc[key];
        if (!(actual instanceof Date) || !(actual.getTime() < value.value.getTime())) return false;
      } else if (value && value.__op === 'gt') {
        const actual = doc[key];
        if (!(typeof actual === 'string') || !(actual > value.value)) return false;
      } else if (doc[key] !== value) {
        return false;
      }
    }
    return true;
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

  const command = {
    lt(value) {
      return { __op: 'lt', value };
    },
    gt(value) {
      return { __op: 'gt', value };
    },
  };

  const db = {
    _stats: stats,
    _snapshot(name) {
      return new Map([...bucket(name)].map(([id, e]) => [id, clone(e.data)]));
    },
    command,
    collection(name) {
      const query = (condition = null) => {
        let limitCount = Infinity;
        let orderField = null;
        let orderDirection = 'asc';
        return {
          limit(n) {
            limitCount = n;
            return this;
          },
          orderBy(field, direction) {
            orderField = field;
            orderDirection = String(direction || 'asc').toLowerCase();
            return this;
          },
          async get() {
            stats.queries += 1;
            if (hooks.query) await hooks.query(stats);
            let rows = [...bucket(name)]
              .filter(([id, entry]) => matches({ ...entry.data, _id: id }, condition));
            if (orderField) {
              rows = rows.sort(([a], [b]) => {
                const cmp = a.localeCompare(b);
                return orderDirection === 'desc' ? -cmp : cmp;
              });
            } else {
              rows = rows.sort(([a], [b]) => a.localeCompare(b));
            }
            const all = rows
              .slice(0, limitCount)
              .map(([id, entry]) => ({ ...clone(entry.data), _id: id }));
            return { data: all };
          },
        };
      };
      return {
        doc(id) {
          return {
            async get() {
              const entry = readState(name, id);
              if (!entry) throw notFoundError(id);
              return { data: clone(entry.data) };
            },
            async set({ data }) {
              stats.sets += 1;
              if (data && Object.prototype.hasOwnProperty.call(data, '_id')) {
                const err = new Error('document.set:fail 不能更新_id的值');
                err.errCode = -501001;
                throw err;
              }
              commit([{ collection: name, id, data }]);
            },
            async remove() {
              stats.removes += 1;
              const map = bucket(name);
              if (!map.has(id)) throw notFoundError(id);
              map.delete(id);
            },
          };
        },
        where(condition) {
          return query(condition);
        },
        orderBy(field, direction) {
          return query(null).orderBy(field, direction);
        },
        limit(n) {
          return query(null).limit(n);
        },
        get() {
          return query(null).get();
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
                  if (hooks.txGet) await hooks.txGet(id, stats);
                  const entry = readState(name, id);
                  reads.set(`${name}\u0000${id}`, entry ? entry.version : 0);
                  if (!entry) throw notFoundError(id);
                  return { data: clone(entry.data) };
                },
                async set({ data }) {
                  stats.sets += 1;
                  if (hooks.yield) await hooks.yield();
                  writes.set(`${name}\u0000${id}`, { collection: name, id, data: clone(data) });
                },
                async remove() {
                  stats.removes += 1;
                  if (hooks.yield) await hooks.yield();
                  if (hooks.txRemove) await hooks.txRemove(id, stats);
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
      stats.commits += 1;
      return result;
    },
  };
  return db;
}

function seed(db, entries) {
  const map = db._snapshot(COLLECTION);
  for (const [id, data] of entries) {
    void map;
    // 直接向内部集合写入，绕过公开 API 的版本语义，等价于历史数据。
    db.collection(COLLECTION).doc(id).set({ data });
  }
}

function timerEvent(overrides = {}) {
  return {
    Type: 'Timer',
    TriggerName: cleanup.TRIGGER_NAME,
    Time: '2026-12-28T12:00:00Z',
    Message: '',
    ...overrides,
  };
}

function successResult(overrides = {}) {
  return {
    ok: true,
    issue_number: 42,
    issue_url: 'https://github.com/shendeguize/arkmap/issues/42',
    message: '线索已进入社区协作台，将在自动检查后等待有权限的协作者顺手确认。',
    ...overrides,
  };
}

function reqDoc(expireAt, overrides = {}) {
  return {
    userKey: 'u1',
    requestKey: 'r1',
    day: '2026-12-20',
    result: successResult(),
    updatedAt: new Date(NOW.getTime() - 1000),
    expireAt,
    ...overrides,
  };
}

function dailyDoc(expireAt, overrides = {}) {
  return {
    count: 1,
    day: '2026-12-20',
    updatedAt: new Date(NOW.getTime() - 1000),
    expireAt,
    ...overrides,
  };
}

function makeHarness(options = {}) {
  const db = options.db || makeSharedDb();
  const { logger, logs } = makeLogger();
  if (options.seed) seed(db, options.seed);
  const cloud = options.cloud || {
    getWXContext: () => options.wxContext || { SOURCE: 'wx_trigger' },
  };
  const handler = cleanup.createHandler({
    cloud,
    db,
    logger,
    env: { TRIGGER_SRC: 'timer', ...(options.env || {}) },
    now: options.now || (() => NOW),
  });
  return { handler, db, logs };
}

function makeLogger() {
  const logs = [];
  const record =
    (level) =>
    (...args) => {
      logs.push({ level, text: args.map((a) => (typeof a === 'string' ? a : JSON.stringify(a))).join(' ') });
    };
  return { logs, logger: { info: record('info'), error: record('error'), warn: record('warn'), log: record('log') } };
}

test('清理：空表返回 ok 且不删除', async () => {
  const { handler, db, logs } = makeHarness();
  const res = await handler.main(timerEvent());
  assert.deepEqual(res, { ok: true, scanned: 0, deleted: 0, skipped: 0, failed: 0, capped: false });
  assert.equal(db._snapshot(COLLECTION).size, 0);
  assert.ok(logs.some((l) => /scanned=0 deleted=0/.test(l.text)));
});

test('清理：删除到期记录，保留未到期与非法 expireAt', async () => {
  const expired = [
    ['req_expired_1', reqDoc(new Date('2026-12-27T00:00:00Z'))],
    ['daily_expired_2', dailyDoc(new Date('2026-12-28T11:59:59Z'), { count: 2 })],
    ['req_boundary', reqDoc(new Date('2026-12-28T11:59:59.999Z'))],
  ];
  const kept = [
    ['req_future', reqDoc(new Date('2026-12-28T12:00:01Z'))],
    ['req_equal', reqDoc(new Date(NOW.getTime()))],
    ['req_string', reqDoc('2026-01-01T00:00:00Z')],
    ['req_number', reqDoc(0)],
    ['req_invalid', reqDoc(new Date('invalid'))],
    ['req_missing', { day: '2026-12-28', count: 1 }],
    ['req_null', reqDoc(null)],
    ['req_plain', reqDoc({ seconds: 1 })],
  ];
  const { handler, db } = makeHarness({ seed: [...expired, ...kept] });
  const res = await handler.main(timerEvent());
  assert.equal(res.deleted, 3);
  const remaining = db._snapshot(COLLECTION);
  assert.equal(remaining.size, kept.length);
  for (const [id] of kept) assert.ok(remaining.has(id), `应保留 ${id}`);
  for (const [id] of expired) assert.ok(!remaining.has(id), `应删除 ${id}`);
});

test('清理：严格小于当前时间，不误删等于或晚于当前时间的记录', async () => {
  const { handler, db } = makeHarness({
    seed: [
      ['req_before', reqDoc(new Date(NOW.getTime() - 1000))],
      ['req_equal', reqDoc(new Date(NOW.getTime()))],
      ['req_after', reqDoc(new Date(NOW.getTime() + 1000))],
    ],
  });
  const res = await handler.main(timerEvent());
  assert.equal(res.deleted, 1);
  const remaining = db._snapshot(COLLECTION);
  assert.ok(!remaining.has('req_before'));
  assert.ok(remaining.has('req_equal'));
  assert.ok(remaining.has('req_after'));
});

test('清理：并发刷新 expireAt 后重新校验，不删除被续期的新记录', async () => {
  let refreshed = false;
  const db = makeSharedDb({
    hooks: {
      txGet: async (id) => {
        if (id === 'req_concurrent' && !refreshed) {
          refreshed = true;
          // 模拟并发的 submitStoreIssue 续期后已提交；当前事务在读取前看到最新值。
          await db.collection(COLLECTION).doc(id).set({
            data: reqDoc(new Date(NOW.getTime() + 86400000)),
          });
        }
      },
    },
  });
  seed(db, [
    ['req_concurrent', reqDoc(new Date(NOW.getTime() - 1000))],
    ['req_expired', reqDoc(new Date(NOW.getTime() - 2000))],
  ]);
  const { handler } = makeHarness({ db });
  const res = await handler.main(timerEvent());
  assert.equal(res.deleted, 1);
  assert.equal(res.skipped, 1);
  const remaining = db._snapshot(COLLECTION);
  assert.ok(remaining.has('req_concurrent'), '被续期的记录不得删除');
  assert.ok(!remaining.has('req_expired'));
});

test('清理：删除事务进行中并发刷新触发冲突，不删除被续期记录', async () => {
  let refreshed = false;
  const db = makeSharedDb({
    hooks: {
      txRemove: async (id) => {
        if (id === 'req_race' && !refreshed) {
          refreshed = true;
          // 事务已读取旧 expireAt 后、提交前，并发提交续期；提交时版本冲突应拒绝删除。
          await db.collection(COLLECTION).doc(id).set({
            data: reqDoc(new Date(NOW.getTime() + 86400000)),
          });
        }
      },
    },
  });
  seed(db, [['req_race', reqDoc(new Date(NOW.getTime() - 1000))]]);
  const { handler } = makeHarness({ db });
  const res = await handler.main(timerEvent());
  assert.equal(res.deleted, 0);
  assert.equal(res.skipped, 1);
  assert.ok(db._stats.conflicts > 0, '应触发事务冲突');
  assert.ok(db._snapshot(COLLECTION).has('req_race'), '并发续期记录不得删除');
});

test('清理：事务冲突时跳过并继续，不误报删除', async () => {
  let first = true;
  const db = makeSharedDb({
    hooks: {
      txRemove: async (id) => {
        if (id === 'req_conflict' && first) {
          first = false;
          throw conflictError();
        }
      },
    },
  });
  seed(db, [
    ['req_conflict', reqDoc(new Date(NOW.getTime() - 1000))],
    ['req_other', reqDoc(new Date(NOW.getTime() - 1000))],
  ]);
  const { handler } = makeHarness({ db });
  const res = await handler.main(timerEvent());
  assert.equal(res.deleted, 1);
  assert.equal(res.skipped, 1);
  assert.equal(res.failed, 0);
  const remaining = db._snapshot(COLLECTION);
  assert.ok(remaining.has('req_conflict'));
  assert.ok(!remaining.has('req_other'));
});

test('清理：删除前重新读取时文档已消失按跳过处理，不报错', async () => {
  let removed = false;
  const db = makeSharedDb({
    hooks: {
      txGet: async (id) => {
        if (id === 'req_vanish' && !removed) {
          removed = true;
          await db.collection(COLLECTION).doc(id).remove();
        }
      },
    },
  });
  seed(db, [['req_vanish', reqDoc(new Date(NOW.getTime() - 1000))]]);
  const { handler } = makeHarness({ db });
  const res = await handler.main(timerEvent());
  assert.equal(res.deleted, 0);
  assert.equal(res.skipped, 1);
  assert.equal(res.failed, 0);
});

test('清理：单批最多 BATCH_SIZE 条，单次最多 MAX_DELETED 条并标记 capped', async () => {
  const total = cleanup.MAX_DELETED + 30;
  const entries = Array.from({ length: total }, (_, i) => [
    `req_${String(i).padStart(4, '0')}`,
    reqDoc(new Date(NOW.getTime() - 1000 - i)),
  ]);
  const { handler, db } = makeHarness({ seed: entries });
  const res = await handler.main(timerEvent());
  assert.equal(res.ok, true);
  assert.equal(res.deleted, cleanup.MAX_DELETED);
  assert.equal(res.capped, true);
  assert.equal(db._snapshot(COLLECTION).size, total - cleanup.MAX_DELETED);
  assert.ok(db._stats.queries <= cleanup.MAX_BATCHES);
  assert.equal(cleanup.BATCH_SIZE, 50);
});

test('清理：大量到期记录按批循环，单批不超过 BATCH_SIZE', async () => {
  const total = cleanup.BATCH_SIZE * 2 + 10;
  const entries = Array.from({ length: total }, (_, i) => [
    `req_${String(i).padStart(4, '0')}`,
    reqDoc(new Date(NOW.getTime() - 1000 - i)),
  ]);
  const { handler, db } = makeHarness({ seed: entries });
  const res = await handler.main(timerEvent());
  assert.equal(res.deleted, total);
  assert.equal(res.capped, false);
  assert.equal(db._stats.queries, 3);
  assert.equal(db._snapshot(COLLECTION).size, 0);
});

test('清理：客户端/普通调用、伪造定时事件均拒绝且不查询数据库', async () => {
  const cases = [
    { event: { action: 'cleanup' }, wxContext: { OPENID: 'fake-openid' }, env: { TRIGGER_SRC: '' } },
    { event: timerEvent(), wxContext: { OPENID: 'fake-openid' }, env: { TRIGGER_SRC: 'wx_client' } },
    { event: timerEvent(), wxContext: { OPENID: 'fake-openid' }, env: { TRIGGER_SRC: 'timer' } },
    { event: timerEvent(), wxContext: { UNIONID: 'fake-unionid' }, env: { TRIGGER_SRC: 'timer' } },
    { event: timerEvent(), wxContext: { SOURCE: 'wx_client' }, env: { TRIGGER_SRC: 'timer' } },
    { event: timerEvent(), wxContext: { SOURCE: 'wx_devtools' }, env: { TRIGGER_SRC: 'timer' } },
    { event: timerEvent(), wxContext: {}, env: { TRIGGER_SRC: '' } },
    { event: timerEvent({ TriggerName: 'other' }), wxContext: {}, env: { TRIGGER_SRC: 'timer' } },
    { event: timerEvent({ Type: 'HTTP' }), wxContext: {}, env: { TRIGGER_SRC: 'timer' } },
    { event: timerEvent({ Time: '' }), wxContext: {}, env: { TRIGGER_SRC: 'timer' } },
    { event: null, wxContext: {}, env: { TRIGGER_SRC: 'timer' } },
    { event: [], wxContext: {}, env: { TRIGGER_SRC: 'timer' } },
  ];
  for (const item of cases) {
    const { handler, db } = makeHarness({
      seed: [['req_expired', reqDoc(new Date(NOW.getTime() - 1000))]],
      wxContext: item.wxContext,
      env: item.env,
    });
    const res = await handler.main(item.event);
    assert.deepEqual(res, { ok: false, code: 'INVOCATION_NOT_ALLOWED' }, JSON.stringify(item));
    assert.equal(db._snapshot(COLLECTION).size, 1, '拒绝调用不得删除数据');
    assert.equal(db._stats.queries, 0, '拒绝调用不得查询数据库');
  }
});

test('清理：只接受固定定时触发器配置，无公网入口且不打印敏感字段', async () => {
  const config = JSON.parse(fs.readFileSync(path.join(CF_ROOT, 'config.json'), 'utf8'));
  assert.deepEqual(config.permissions.openapi, []);
  assert.equal(config.triggers.length, 1);
  assert.equal(config.triggers[0].name, cleanup.TRIGGER_NAME);
  assert.equal(config.triggers[0].type, 'timer');
  assert.equal(config.triggers[0].config, '0 0 3 * * * *');
  const indexSrc = fs.readFileSync(path.join(CF_ROOT, 'index.js'), 'utf8');
  assert.ok(!/http|trigger|scf_bootstrap/.test(indexSrc), '不应引入 HTTP 入口');

  const secretValues = ['req_secret_id', 'user-secret-hash', 'secret-request-key', 'openid-secret'];
  const { handler, logs } = makeHarness({
    seed: [
      [
        'req_secret_id',
        reqDoc(new Date(NOW.getTime() - 1000), {
          userKey: 'user-secret-hash',
          requestKey: 'secret-request-key',
          _openid: 'openid-secret',
          result: successResult({ issue_url: 'https://github.com/example/issue/1' }),
        }),
      ],
    ],
  });
  const res = await handler.main(timerEvent());
  assert.equal(res.deleted, 1);
  const allLogs = logs.map((l) => l.text).join('\n');
  for (const secret of secretValues) assert.ok(!allLogs.includes(secret), `日志不得包含 ${secret}`);
  for (const key of ['userKey', 'requestKey', 'OPENID', 'result']) {
    assert.ok(!allLogs.includes(key), `日志不得包含字段 ${key}`);
  }
});

test('清理：数据库查询失败返回 CLEANUP_FAILED 且不打印原始错误', async () => {
  const db = makeSharedDb({
    hooks: {
      query: async () => {
        throw serviceError(-502005, 'collection not exists: secret-collection');
      },
    },
  });
  const { handler, logs } = makeHarness({ db });
  const res = await handler.main(timerEvent());
  assert.deepEqual(res, { ok: false, code: 'CLEANUP_FAILED' });
  const allLogs = logs.map((l) => l.text).join('\n');
  assert.ok(!allLogs.includes('secret-collection'));
  assert.ok(!allLogs.includes('-502005'));
});

test('清理：单条删除失败返回 PARTIAL_FAILURE 并继续处理其余记录', async () => {
  let failedOnce = false;
  const db = makeSharedDb({
    hooks: {
      txRemove: async (id) => {
        if (id === 'req_fail' && !failedOnce) {
          failedOnce = true;
          throw serviceError(-501001, 'internal error');
        }
      },
    },
  });
  seed(db, [
    ['req_fail', reqDoc(new Date(NOW.getTime() - 1000))],
    ['req_ok', reqDoc(new Date(NOW.getTime() - 1000))],
  ]);
  const { handler, logs } = makeHarness({ db });
  const res = await handler.main(timerEvent());
  assert.equal(res.ok, false);
  assert.equal(res.code, 'PARTIAL_FAILURE');
  assert.equal(res.failed, 1);
  assert.equal(res.deleted, 1);
  const remaining = db._snapshot(COLLECTION);
  assert.ok(remaining.has('req_fail'));
  assert.ok(!remaining.has('req_ok'));
  assert.ok(logs.some((l) => l.level === 'error' && /delete failed/.test(l.text)));
});


test('清理：保护待核查 pending（单层/嵌套/legacy）且删除明确已完成记录', async () => {
  const old = new Date(NOW.getTime() - 1000);
  const db = makeSharedDb();
  seed(db, [
    ['req_pending_flat', reqDoc(old, { result: null })],
    ['req_pending_nested', { data: reqDoc(old, { result: null }) }],
    [
      'req_pending_legacy',
      {
        data: {
          data: reqDoc(old, { result: null }),
          result: null,
          updatedAt: new Date(NOW.getTime() - 1000),
        },
      },
    ],
    ['req_done_flat', reqDoc(old)],
    ['req_done_nested', { data: reqDoc(old) }],
    [
      'req_done_legacy',
      {
        data: {
          data: reqDoc(old, { result: null }),
          result: successResult({ issue_number: 8, issue_url: 'https://github.com/shendeguize/arkmap/issues/8' }),
          updatedAt: new Date(NOW.getTime() - 1000),
        },
      },
    ],
    ['daily_nested', { data: dailyDoc(old) }],
    ['daily_flat', dailyDoc(old)],
  ]);
  const { handler } = makeHarness({ db });
  const res = await handler.main(timerEvent());
  assert.equal(res.ok, true);
  assert.equal(res.deleted, 5);
  const remain = [...db._snapshot(COLLECTION).keys()].sort();
  assert.deepEqual(remain, ['req_pending_flat', 'req_pending_legacy', 'req_pending_nested']);
});

test('清理：非法时间/缺失 result/未知前缀/坏结构一律跳过', async () => {
  const old = new Date(NOW.getTime() - 1000);
  const db = makeSharedDb();
  seed(db, [
    ['req_iso', reqDoc(old.toISOString())],
    ['req_number', reqDoc(old.getTime())],
    ['req_invalid', reqDoc(new Date('invalid'))],
    ['req_missing_result', { userKey: 'u', requestKey: 'r', day: 'd', expireAt: old, updatedAt: old }],
    ['req_bad_result', reqDoc(old, { result: 'done' })],
    ['daily_bad_count', dailyDoc(old, { count: -1 })],
    ['other_prefix', reqDoc(old)],
    ['daily_missing_expire', { day: '2026-12-20', count: 1, updatedAt: old }],
  ]);
  const { handler } = makeHarness({ db });
  const res = await handler.main(timerEvent());
  assert.equal(res.ok, true);
  assert.equal(res.deleted, 0);
  assert.equal(db._snapshot(COLLECTION).size, 8);
});

test('清理：dry-run 只读汇总、不开启事务且不输出 ID/内容', async () => {
  const old = new Date(NOW.getTime() - 1000);
  const db = makeSharedDb();
  seed(db, [
    ['req_done', reqDoc(old)],
    ['req_pending', reqDoc(old, { result: null })],
    ['req_future', reqDoc(new Date(NOW.getTime() + 1000))],
    ['req_bad_date', reqDoc(new Date('invalid'))],
    ['daily_nested', { data: dailyDoc(old) }],
    ['weird_id', reqDoc(old)],
  ]);
  const before = { transactions: db._stats.transactions };
  const { handler, logs } = makeHarness({ db });
  const res = await handler.main(timerEvent({ DryRun: true }));
  assert.equal(res.ok, true);
  assert.equal(res.dryRun, true);
  assert.equal(res.scanned, 6);
  assert.equal(res.wouldDelete, 2);
  assert.equal(res.protectedPending, 1);
  assert.equal(res.notExpired, 1);
  assert.equal(res.invalidDate, 1);
  assert.equal(res.malformed, 1);
  assert.equal(db._stats.transactions, before.transactions, 'dry-run 不得开启事务');
  assert.equal(db._snapshot(COLLECTION).size, 6, 'dry-run 不得删除');
  const text = logs.map((l) => l.text).join('\n');
  for (const secret of ['req_done', 'req_pending', 'daily_nested', 'u1', 'r1']) {
    assert.ok(!text.includes(secret), `dry-run 日志不得包含 ${secret}`);
  }
});

test('清理：环境变量 dry-run 同样只读且不删除', async () => {
  const old = new Date(NOW.getTime() - 1000);
  const db = makeSharedDb();
  seed(db, [['req_done', reqDoc(old)]]);
  const { handler } = makeHarness({
    db,
    env: { ARKMAP_CLEANUP_DRY_RUN: '1' },
  });
  const res = await handler.main(timerEvent());
  assert.equal(res.dryRun, true);
  assert.equal(res.deleted, undefined);
  assert.equal(res.wouldDelete, 1);
  assert.equal(db._snapshot(COLLECTION).size, 1);
  assert.equal(db._stats.transactions, 0);
});

test('清理：首批被 pending 占满时游标继续扫描，不无限循环', async () => {
  const old = new Date(NOW.getTime() - 1000);
  const entries = Array.from({ length: cleanup.BATCH_SIZE }, (_, i) => [
    `req_${String(i).padStart(4, '0')}`,
    reqDoc(old, { result: null }),
  ]);
  entries.push(['req_zzz_done', reqDoc(old)]);
  const db = makeSharedDb();
  seed(db, entries);
  const { handler } = makeHarness({ db });
  const res = await handler.main(timerEvent());
  assert.equal(res.ok, true);
  assert.equal(res.deleted, 1);
  assert.equal(res.scanned, cleanup.BATCH_SIZE + 1);
  assert.ok(!db._snapshot(COLLECTION).has('req_zzz_done'));
  assert.equal(db._snapshot(COLLECTION).size, cleanup.BATCH_SIZE);
});

test('清理：扫描上限有界并标记 capped，不重复处理首屏', async () => {
  const old = new Date(NOW.getTime() - 1000);
  const total = cleanup.BATCH_SIZE * cleanup.MAX_BATCHES + 10;
  const entries = Array.from({ length: total }, (_, i) => [
    `req_${String(i).padStart(5, '0')}`,
    reqDoc(old, { result: null }),
  ]);
  const db = makeSharedDb();
  seed(db, entries);
  const { handler } = makeHarness({ db });
  const res = await handler.main(timerEvent());
  assert.equal(res.ok, true);
  assert.equal(res.deleted, 0);
  assert.equal(res.scanned, cleanup.BATCH_SIZE * cleanup.MAX_BATCHES);
  assert.equal(res.capped, true);
  assert.equal(db._stats.queries, cleanup.MAX_BATCHES);
  assert.equal(db._snapshot(COLLECTION).size, total);
});

test('清理：事务内改为 pending 或非法时间时跳过，不误删', async () => {
  let changed = false;
  const old = new Date(NOW.getTime() - 1000);
  const db = makeSharedDb({
    hooks: {
      txGet: async (id) => {
        if (id === 'req_changed' && !changed) {
          changed = true;
          await db.collection(COLLECTION).doc(id).set({
            data: reqDoc(old, { result: null }),
          });
        }
      },
    },
  });
  seed(db, [['req_changed', reqDoc(old)]]);
  const { handler } = makeHarness({ db });
  const res = await handler.main(timerEvent());
  assert.equal(res.deleted, 0);
  assert.equal(res.skipped, 1);
  assert.ok(db._snapshot(COLLECTION).has('req_changed'));
});

test('清理：文件白名单齐全且不依赖额外第三方包', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(CF_ROOT, 'package.json'), 'utf8'));
  assert.equal(pkg.main, 'index.js');
  assert.deepEqual(Object.keys(pkg.dependencies), ['wx-server-sdk']);
  for (const file of ['index.js', 'cleanup.js', 'package.json', 'config.json']) {
    assert.ok(fs.existsSync(path.join(CF_ROOT, file)), `缺少 ${file}`);
  }
});

// 真实 handler 成功结果：ok===true、正整数 issue_number、合法 issue_url。
test('红灯：req_ 仅删除真实成功结构（单层/单层包装/旧双层），空对象/错误对象/假成功均保护', async () => {
  const old = new Date(NOW.getTime() - 1000);
  const db = makeSharedDb();
  seed(db, [
    ['req_ok_flat', reqDoc(old)],
    ['req_ok_single', { data: reqDoc(old) }],
    [
      'req_ok_legacy',
      {
        data: {
          data: reqDoc(old, { result: null }),
          result: successResult({ issue_number: 8, issue_url: 'https://github.com/shendeguize/arkmap/issues/8' }),
          updatedAt: new Date(NOW.getTime() - 1000),
        },
      },
    ],
    ['req_empty_result', reqDoc(old, { result: {} })],
    ['req_error_result', reqDoc(old, { result: { ok: false, code: 'INTERNAL_ERROR' } })],
    ['req_fake_ok', reqDoc(old, { result: { ok: true } })],
    ['req_zero_number', reqDoc(old, { result: successResult({ issue_number: 0 }) })],
    ['req_string_number', reqDoc(old, { result: successResult({ issue_number: '42' }) })],
    ['req_float_number', reqDoc(old, { result: successResult({ issue_number: 1.5 }) })],
    ['req_missing_url', reqDoc(old, { result: successResult({ issue_url: '' }) })],
    ['req_bad_url', reqDoc(old, { result: successResult({ issue_url: 'not-a-url' }) })],
    ['req_legacy_empty', {
      data: {
        data: reqDoc(old, { result: null }),
        result: {},
        updatedAt: new Date(NOW.getTime() - 1000),
      },
    }],
    ['req_legacy_error', {
      data: {
        data: reqDoc(old, { result: null }),
        result: { ok: false, code: 'INTERNAL_ERROR' },
        updatedAt: new Date(NOW.getTime() - 1000),
      },
    }],
  ]);
  const { handler } = makeHarness({ db });
  const res = await handler.main(timerEvent());
  assert.equal(res.ok, true);
  assert.equal(res.deleted, 3);
  const remain = [...db._snapshot(COLLECTION).keys()].sort();
  assert.deepEqual(remain, [
    'req_bad_url',
    'req_empty_result',
    'req_error_result',
    'req_fake_ok',
    'req_float_number',
    'req_legacy_empty',
    'req_legacy_error',
    'req_missing_url',
    'req_string_number',
    'req_zero_number',
  ]);
});

test('红灯：三层结构任一层冲突或非成功结果一律保护', async () => {
  const old = new Date(NOW.getTime() - 1000);
  const inner = reqDoc(old, { result: null });
  const db = makeSharedDb();
  seed(db, [
    ['req_inner_done', { data: { data: reqDoc(old), result: successResult(), updatedAt: old } }],
    ['req_outer_null', { data: { data: reqDoc(old), result: null, updatedAt: old } }],
    ['req_outer_missing', { data: { data: inner, updatedAt: old } }],
    ['req_outer_extra_expire', { data: { data: inner, result: successResult(), updatedAt: old, expireAt: new Date(NOW.getTime() + 1000) } }],
    ['req_triple', { data: { data: { data: inner }, result: successResult(), updatedAt: old } }],
    ['req_mixed_top', { data: reqDoc(old), result: successResult() }],
    ['req_mixed_inner_data', { data: { ...reqDoc(old), data: reqDoc(old) } }],
  ]);
  const { handler } = makeHarness({ db });
  const res = await handler.main(timerEvent());
  assert.equal(res.deleted, 0);
  assert.equal(db._snapshot(COLLECTION).size, 7);
});

test('红灯：DryRun 非布尔 true/错写/小写/null 与环境开关非法值均零写', async () => {
  const old = new Date(NOW.getTime() - 1000);
  const badEvents = [
    timerEvent({ DryRun: 'true' }),
    timerEvent({ DryRun: '1' }),
    timerEvent({ DryRun: 1 }),
    timerEvent({ DryRun: null }),
    timerEvent({ DryRun: false }),
    timerEvent({ dryRun: true }),
    timerEvent({ dry_run: true }),
  ];
  for (const event of badEvents) {
    const db = makeSharedDb();
    seed(db, [['req_done', reqDoc(old)]]);
    const before = { transactions: db._stats.transactions, removes: db._stats.removes, sets: db._stats.sets };
    const { handler } = makeHarness({ db });
    const res = await handler.main(event);
    assert.equal(db._stats.transactions, before.transactions, `不得执行清理事务 ${JSON.stringify(event)}`);
    assert.equal(db._stats.removes, before.removes, `不得删除 ${JSON.stringify(event)}`);
    assert.equal(db._stats.sets, before.sets, `不得写入 ${JSON.stringify(event)}`);
    assert.ok(db._snapshot(COLLECTION).has('req_done'), '记录必须保留');
    assert.equal(res.deleted, undefined, '非法 dry-run 参数不得返回删除结果');
    if (res.dryRun === true) {
      assert.equal(res.wouldDelete, 1);
    } else {
      assert.equal(res.ok, false);
    }
  }
  const badEnvValues = ['true', 'yes', '0', '', ' 1 ', 'TRUE', '2'];
  for (const value of badEnvValues) {
    const db = makeSharedDb();
    seed(db, [['req_done', reqDoc(old)]]);
    const before = { transactions: db._stats.transactions, removes: db._stats.removes, sets: db._stats.sets };
    const { handler } = makeHarness({ db, env: { ARKMAP_CLEANUP_DRY_RUN: value } });
    const res = await handler.main(timerEvent());
    assert.equal(db._stats.transactions, before.transactions, `环境开关非法值不得执行清理: ${JSON.stringify(value)}`);
    assert.equal(db._stats.removes, before.removes);
    assert.equal(db._stats.sets, before.sets);
    assert.ok(db._snapshot(COLLECTION).has('req_done'));
    assert.equal(res.deleted, undefined);
  }
});

test('红灯：事务内复查变为空对象/错误对象/非法时间时跳过', async () => {
  const old = new Date(NOW.getTime() - 1000);
  const replacements = [
    ['req_to_empty', { result: {} }],
    ['req_to_error', { result: { ok: false, code: 'INTERNAL_ERROR' } }],
    ['req_to_fake_ok', { result: { ok: true } }],
    ['req_to_bad_date', { expireAt: '2026-01-01T00:00:00Z' }],
  ];
  for (const [id, overrides] of replacements) {
    let changed = false;
    const db = makeSharedDb({
      hooks: {
        txGet: async (docId) => {
          if (docId === id && !changed) {
            changed = true;
            await db.collection(COLLECTION).doc(docId).set({ data: reqDoc(old, overrides) });
          }
        },
      },
    });
    seed(db, [[id, reqDoc(old)]]);
    const { handler } = makeHarness({ db });
    const res = await handler.main(timerEvent());
    assert.equal(res.deleted, 0, id);
    assert.equal(res.skipped, 1, id);
    assert.ok(db._snapshot(COLLECTION).has(id), id);
  }
});

test('红灯：前 200 条受保护时 capped=true 且不返回游标/标识', async () => {
  const old = new Date(NOW.getTime() - 1000);
  const total = cleanup.MAX_DELETED + 10;
  const entries = Array.from({ length: total }, (_, i) => [
    `req_a_${String(i).padStart(4, '0')}`,
    reqDoc(old, { result: null }),
  ]);
  entries.push(['req_z_done', reqDoc(old)]);
  const db = makeSharedDb();
  seed(db, entries);
  const { handler, logs } = makeHarness({ db });
  const dry = await handler.main(timerEvent({ DryRun: true }));
  assert.equal(dry.scanned, cleanup.MAX_DELETED);
  assert.equal(dry.wouldDelete, 0);
  assert.equal(dry.capped, true);
  const res = await handler.main(timerEvent());
  assert.equal(res.deleted, 0);
  assert.equal(res.capped, true);
  assert.ok(db._snapshot(COLLECTION).has('req_z_done'));
  const keys = new Set([...Object.keys(dry), ...Object.keys(res)]);
  for (const forbidden of ['cursor', 'nextCursor', 'lastId', 'ids', 'documents', 'items']) {
    assert.ok(!keys.has(forbidden), `不得返回 ${forbidden}`);
  }
  const text = logs.map((l) => l.text).join('\n');
  assert.ok(!text.includes('req_a_') && !text.includes('req_z_done'));
});
