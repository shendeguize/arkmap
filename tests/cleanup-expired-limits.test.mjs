import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CF_ROOT = path.join(ROOT, 'cloudfunctions', 'cleanupExpiredSubmissionLimits');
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
  const stats = { transactions: 0, conflicts: 0, commits: 0, queries: 0 };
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
  };

  const db = {
    _stats: stats,
    _snapshot(name) {
      return new Map([...bucket(name)].map(([id, e]) => [id, clone(e.data)]));
    },
    command,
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
              if (data && Object.prototype.hasOwnProperty.call(data, '_id')) {
                const err = new Error('document.set:fail 不能更新_id的值');
                err.errCode = -501001;
                throw err;
              }
              commit([{ collection: name, id, data }]);
            },
            async remove() {
              const map = bucket(name);
              if (!map.has(id)) throw notFoundError(id);
              map.delete(id);
            },
          };
        },
        where(condition) {
          let limitCount = Infinity;
          return {
            limit(n) {
              limitCount = n;
              return this;
            },
            async get() {
              stats.queries += 1;
              if (hooks.query) await hooks.query(stats);
              const all = [...bucket(name)]
                .filter(([, entry]) => matches(entry.data, condition))
                .sort(([a], [b]) => a.localeCompare(b))
                .slice(0, limitCount)
                .map(([id, entry]) => ({ ...clone(entry.data), _id: id }));
              return { data: all };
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
                  if (hooks.txGet) await hooks.txGet(id, stats);
                  const entry = readState(name, id);
                  reads.set(`${name}\u0000${id}`, entry ? entry.version : 0);
                  if (!entry) throw notFoundError(id);
                  return { data: clone(entry.data) };
                },
                async set({ data }) {
                  if (hooks.yield) await hooks.yield();
                  writes.set(`${name}\u0000${id}`, { collection: name, id, data: clone(data) });
                },
                async remove() {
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
    ['req_expired_1', { expireAt: new Date('2026-12-27T00:00:00Z'), userKey: 'u1', requestKey: 'r1' }],
    ['daily_expired_2', { expireAt: new Date('2026-12-28T11:59:59Z'), day: '2026-12-20', count: 2 }],
    ['req_boundary', { expireAt: new Date('2026-12-28T11:59:59.999Z'), result: { ok: true } }],
  ];
  const kept = [
    ['req_future', { expireAt: new Date('2026-12-28T12:00:01Z') }],
    ['req_equal', { expireAt: new Date(NOW.getTime()) }],
    ['req_string', { expireAt: '2026-01-01T00:00:00Z' }],
    ['req_number', { expireAt: 0 }],
    ['req_invalid', { expireAt: new Date('invalid') }],
    ['req_missing', { day: '2026-12-28', count: 1 }],
    ['req_null', { expireAt: null }],
    ['req_plain', { expireAt: { seconds: 1 } }],
  ];
  const { handler, db } = makeHarness({ seed: [...expired, ...kept] });
  const res = await handler.main(timerEvent());
  assert.deepEqual(res, { ok: true, scanned: 3, deleted: 3, skipped: 0, failed: 0, capped: false });
  const remaining = db._snapshot(COLLECTION);
  assert.equal(remaining.size, kept.length);
  for (const [id] of kept) assert.ok(remaining.has(id), `应保留 ${id}`);
  for (const [id] of expired) assert.ok(!remaining.has(id), `应删除 ${id}`);
});

test('清理：严格小于当前时间，不误删等于或晚于当前时间的记录', async () => {
  const { handler, db } = makeHarness({
    seed: [
      ['req_before', { expireAt: new Date(NOW.getTime() - 1000) }],
      ['req_equal', { expireAt: new Date(NOW.getTime()) }],
      ['req_after', { expireAt: new Date(NOW.getTime() + 1000) }],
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
            data: { expireAt: new Date(NOW.getTime() + 86400000), result: null },
          });
        }
      },
    },
  });
  seed(db, [
    ['req_concurrent', { expireAt: new Date(NOW.getTime() - 1000), result: null }],
    ['req_expired', { expireAt: new Date(NOW.getTime() - 2000), result: null }],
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
            data: { expireAt: new Date(NOW.getTime() + 86400000), result: null },
          });
        }
      },
    },
  });
  seed(db, [['req_race', { expireAt: new Date(NOW.getTime() - 1000), result: null }]]);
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
    ['req_conflict', { expireAt: new Date(NOW.getTime() - 1000) }],
    ['req_other', { expireAt: new Date(NOW.getTime() - 1000) }],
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
  seed(db, [['req_vanish', { expireAt: new Date(NOW.getTime() - 1000) }]]);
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
    { expireAt: new Date(NOW.getTime() - 1000 - i) },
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
    { expireAt: new Date(NOW.getTime() - 1000 - i) },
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
      seed: [['req_expired', { expireAt: new Date(NOW.getTime() - 1000) }]],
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
        {
          expireAt: new Date(NOW.getTime() - 1000),
          userKey: 'user-secret-hash',
          requestKey: 'secret-request-key',
          openid: 'openid-secret',
          result: { ok: true, issue_url: 'https://github.com/example/issue/1' },
        },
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
    ['req_fail', { expireAt: new Date(NOW.getTime() - 1000) }],
    ['req_ok', { expireAt: new Date(NOW.getTime() - 1000) }],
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

test('清理：文件白名单齐全且不依赖额外第三方包', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(CF_ROOT, 'package.json'), 'utf8'));
  assert.equal(pkg.main, 'index.js');
  assert.deepEqual(Object.keys(pkg.dependencies), ['wx-server-sdk']);
  for (const file of ['index.js', 'cleanup.js', 'package.json', 'config.json']) {
    assert.ok(fs.existsSync(path.join(CF_ROOT, file)), `缺少 ${file}`);
  }
});
