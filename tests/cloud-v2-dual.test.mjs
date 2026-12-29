import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const Module = require('node:module');
const HERE = path.dirname(fileURLToPath(import.meta.url));
const INDEX_PATH = path.resolve(HERE, '../cloudfunctions/submitStoreIssue/index.js');
const NOW = new Date('2026-12-26T12:00:00Z');

function clone(value) {
  return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
}

// 按真实 SDK 的 doc.set 签名建模：
// - wx-server-sdk 5.x：doc.set({ data: 文档 })，落库文档为 data 本身；
// - @cloudbase/node-sdk 4.2.4（js-sdk 事务）：doc.set(裸文档)，若调用方误传
//   { data: 文档 }，会原样落成顶层 data 字段（历史生产物理结构即如此）。
function makeSharedDb(mode = 'wx') {
  const docs = new Map();
  let transactions = 0;
  function read(id) {
    return docs.has(id) ? { ...clone(docs.get(id)), _id: id } : null;
  }
  function setDoc(id, raw) {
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
    if (mode === 'wx') {
      if (!raw.data || typeof raw.data !== 'object') {
        const err = new Error('parameter data should be object instead of undefined');
        err.errCode = -1;
        throw err;
      }
      docs.set(id, clone(raw.data));
      return;
    }
    docs.set(id, clone(raw));
  }
  const db = {
    _mode: mode,
    _transactions: () => transactions,
    _size: () => docs.size,
    _seed(id, document) {
      docs.set(id, clone(document));
    },
    _snapshot() {
      return new Map([...docs].map(([id, data]) => [id, clone(data)]));
    },
    collection() {
      return {
        // node-sdk 事务 unique add，供 reservation 的 guard 锁使用。
        async add(document) {
          if (mode !== 'node') return undefined;
          if (!document || typeof document !== 'object' || Array.isArray(document) || typeof document._id !== 'string' || !document._id) {
            const err = new Error('参数必需包含字符串 _id');
            err.errCode = -1;
            throw err;
          }
          const id = document._id;
          if (docs.has(id)) {
            const err = new Error(`document with _id ${id} already exists`);
            err.errCode = -501001;
            throw err;
          }
          const { _id, ...data } = clone(document);
          docs.set(id, clone(data));
          return { inserted: 1, ok: 1, id };
        },
        doc(id) {
          return {
            async get() {
              const data = read(id);
              if (!data) {
                const err = new Error(`document with _id ${id} does not exist`);
                err.errCode = -1;
                throw err;
              }
              return { data };
            },
            async set(raw) {
              setDoc(id, raw);
            },
            async remove() {
              docs.delete(id);
            },
          };
        },
      };
    },
    async runTransaction(fn) {
      transactions += 1;
      // 与 node-sdk 4.2.4 的 CollectionReference 一样，事务 collection().doc()
      // 返回带 transactionId 的 DocumentReference；get 返回 { data: 文档|null }。
      const tx = {
        collection: () => db.collection(),
      };
      return fn(tx);
    },
  };
  return db;
}

function makeWxMock(options = {}) {
  const calls = {
    init: [],
    database: 0,
    createNewInstance: [],
    getWXContext: 0,
    msgSecCheck: [],
    defaultMsgSecCheck: [],
    instanceMsgSecCheck: [],
  };
  const openapi = {
    security: {
      msgSecCheck: async (payload) => {
        calls.msgSecCheck.push(payload);
        calls.defaultMsgSecCheck.push(payload);
        if (options.securityHandler) return options.securityHandler(payload);
        return { errCode: 0, result: { suggest: 'pass' } };
      },
    },
  };
  const db = options.db || makeSharedDb('wx');
  const wx = {
    DYNAMIC_CURRENT_ENV: Symbol.for('dynamic-current-env'),
    init(config) {
      calls.init.push(config);
    },
    database() {
      calls.database += 1;
      return db;
    },
    openapi,
    createNewInstance(config) {
      calls.createNewInstance.push(config);
      if (options.instanceError) throw options.instanceError;
      return {
        openapi: {
          security: {
            msgSecCheck: async (payload) => {
              calls.msgSecCheck.push(payload);
              calls.instanceMsgSecCheck.push(payload);
              if (options.securityHandler) return options.securityHandler(payload);
              return { errCode: 0, result: { suggest: 'pass' } };
            },
          },
        },
      };
    },
    getWXContext() {
      calls.getWXContext += 1;
      return { OPENID: options.openid !== undefined ? options.openid : 'v2-openid' };
    },
  };
  return { wx, calls, db };
}

function makeNodeSdk(options = {}) {
  const calls = { init: [], database: 0 };
  const db = options.db || makeSharedDb('node');
  return {
    calls,
    db,
    sdk: {
      init(config) {
        calls.init.push(config);
        if (options.initError) throw options.initError;
        return {
          database() {
            calls.database += 1;
            if (options.databaseError) throw options.databaseError;
            return db;
          },
        };
      },
    },
  };
}

function makeHttpsMock(calls) {
  return async (method, url, headers, body) => {
    calls.push({ method, url, headers, body });
    return {
      status: 201,
      body: JSON.stringify({
        number: 42,
        html_url: 'https://github.com/shendeguize/arkmap/issues/42',
      }),
    };
  };
}

function baseEvent(overrides = {}) {
  return {
    type: 'new-store',
    city: 'shanghai',
    name: 'V2 双实例测试谷店',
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
    source_url: 'https://example.com/v2-dual',
    source_type: 'web_note',
    notes: '双实例模拟测试',
    privacy_ack: true,
    requestId: 'req-v2-dual-1234',
    ...overrides,
  };
}

function loadIndexWithMocks({ wxModule, nodeSdk, env }) {
  const originalLoad = Module._load;
  const originalEnv = { ...process.env };
  for (const key of [
    'CLOUDBASE_APIKEY',
    'TCB_ENV',
    'ARKMAP_WX_SECRET_ID',
    'ARKMAP_WX_SECRET_KEY',
  ]) {
    delete process.env[key];
  }
  Object.assign(process.env, env || {});
  Module._load = function patchedLoad(request, parent, isMain) {
    if (request === 'wx-server-sdk') return wxModule;
    if (request === '@cloudbase/node-sdk') return nodeSdk;
    return originalLoad.call(this, request, parent, isMain);
  };
  delete require.cache[INDEX_PATH];
  try {
    return require(INDEX_PATH);
  } finally {
    Module._load = originalLoad;
    for (const key of Object.keys(process.env)) {
      if (!(key in originalEnv)) delete process.env[key];
    }
    Object.assign(process.env, originalEnv);
    delete require.cache[INDEX_PATH];
  }
}

const V2_ENV = {
  CLOUDBASE_APIKEY: 'v2-api-key-secret',
  TCB_ENV: 'arkmap-v2-env',
  ARKMAP_WX_SECRET_ID: 'v2-secret-id',
  ARKMAP_WX_SECRET_KEY: 'v2-secret-key',
};

test('投稿 V2：未配置任何 V2 变量时保持 V1，使用 wx-server-sdk 的 database 与 openapi', async () => {
  const { wx, calls, db } = makeWxMock();
  const node = makeNodeSdk();
  const index = loadIndexWithMocks({
    wxModule: wx,
    nodeSdk: node.sdk,
    env: { TCB_ENV: 'platform-env' },
  });
  assert.deepEqual(index.resolveV2Config({}), { mode: 'v1' });
  // 平台默认注入的 TCB_ENV 不应触发 V2。
  assert.deepEqual(index.resolveV2Config({ TCB_ENV: 'platform-env' }), { mode: 'v1' });
  assert.deepEqual(calls.init, [{ env: wx.DYNAMIC_CURRENT_ENV }]);
  assert.equal(calls.database, 1);
  assert.equal(calls.createNewInstance.length, 0);
  assert.equal(node.calls.init.length, 0);

  const httpsCalls = [];
  const logs = [];
  const handler = index.createMain({
    env: {
      GITHUB_ISSUE_TOKEN: 'test-token',
      GITHUB_REPO: 'shendeguize/arkmap',
      OPENID_HASH_SALT: 'test-salt',
      ARKMAP_SILENT_ERRORS: '1',
    },
    wxInstance: wx,
    nodeSdk: node.sdk,
    request: makeHttpsMock(httpsCalls),
    logger: { error: (m) => logs.push(m), warn() {}, info() {}, log() {} },
  });
  // createMain recomputes runtime for the passed env; V1 keeps wx db/openapi.
  assert.equal(calls.createNewInstance.length, 0);
  assert.equal(node.calls.init.length, 0);
  assert.equal(httpsCalls.length, 0);

  const res = await handler.main(baseEvent());
  assert.equal(res.ok, true);
  assert.equal(res.issue_number, 42);
  assert.equal(httpsCalls.length, 1);
  assert.equal(db._transactions() > 0, true);
  assert.equal(node.db._transactions(), 0);
  assert.equal(calls.msgSecCheck.length, 1);
  assert.equal(calls.defaultMsgSecCheck.length, 1);
  assert.equal(calls.instanceMsgSecCheck.length, 0);
  assert.equal(calls.createNewInstance.length, 0);
  assert.equal(node.calls.init.length, 0);
  assert.deepEqual(logs, []);
});

test('投稿 V2：配置完整时事务用 node-sdk database，内容安全用 createNewInstance openapi，身份仍取 wx.getWXContext', async () => {
  const wxMock = makeWxMock();
  const node = makeNodeSdk();
  const index = loadIndexWithMocks({
    wxModule: wxMock.wx,
    nodeSdk: node.sdk,
    env: V2_ENV,
  });
  assert.deepEqual(wxMock.calls.init, [{ env: wxMock.wx.DYNAMIC_CURRENT_ENV }]);
  assert.equal(node.calls.init.length, 1);
  assert.deepEqual(node.calls.init[0], {
    env: V2_ENV.TCB_ENV,
    accessKey: V2_ENV.CLOUDBASE_APIKEY,
  });
  assert.equal(node.calls.database, 1);
  assert.equal(wxMock.calls.createNewInstance.length, 1);
  assert.deepEqual(wxMock.calls.createNewInstance[0], {
    env: wxMock.wx.DYNAMIC_CURRENT_ENV,
    secretId: V2_ENV.ARKMAP_WX_SECRET_ID,
    secretKey: V2_ENV.ARKMAP_WX_SECRET_KEY,
  });
  // V2 不应再使用 wx-server-sdk 的数据库或默认 openapi。
  assert.equal(wxMock.calls.database, 0);

  const httpsCalls = [];
  const logs = [];
  const handler = index.createMain({
    env: {
      ...V2_ENV,
      GITHUB_ISSUE_TOKEN: 'test-token',
      GITHUB_REPO: 'shendeguize/arkmap',
      OPENID_HASH_SALT: 'test-salt',
      ARKMAP_SILENT_ERRORS: '0',
    },
    wxInstance: wxMock.wx,
    nodeSdk: node.sdk,
    request: makeHttpsMock(httpsCalls),
    logger: { error: (m) => logs.push(m), warn() {}, info() {}, log() {} },
  });
  const res = await handler.main(baseEvent());
  assert.equal(res.ok, true);
  assert.equal(res.issue_number, 42);
  assert.equal(httpsCalls.length, 1);
  assert.equal(node.db._transactions() > 0, true);
  assert.equal(wxMock.db._transactions(), 0);
  assert.equal(wxMock.calls.msgSecCheck.length, 1);
  // V2 内容安全必须走独立微信实例的 openapi，不能串用 wx-server-sdk 默认 openapi。
  assert.equal(wxMock.calls.defaultMsgSecCheck.length, 0);
  assert.equal(wxMock.calls.instanceMsgSecCheck.length, 1);
  assert.equal(wxMock.calls.msgSecCheck[0].openid, 'v2-openid');
  assert.equal(wxMock.calls.msgSecCheck[0].version, 2);
  assert.equal(wxMock.calls.msgSecCheck[0].scene, 3);
  assert.equal(wxMock.calls.getWXContext > 0, true);
  assert.equal(logs.length, 0);
  const serialized = JSON.stringify(res) + logs.join('\n');
  for (const secret of Object.values(V2_ENV)) {
    assert.ok(!serialized.includes(secret), `不应泄露配置值 ${secret}`);
  }
});

test('投稿 V2：缺任一 V2 配置、空白配置或部分配置均 fail-closed 且不记录任何值', async () => {
  const keys = Object.keys(V2_ENV);
  const cases = [];
  for (const key of keys) {
    const partial = { ...V2_ENV };
    delete partial[key];
    cases.push(partial);
    cases.push({ ...V2_ENV, [key]: '   ' });
  }
  for (const env of cases) {
    const wxMock = makeWxMock();
    const node = makeNodeSdk();
    const index = loadIndexWithMocks({ wxModule: wxMock.wx, nodeSdk: node.sdk, env });
    assert.equal(index.resolveV2Config(env).mode, 'invalid');
    // 仅模块初始化允许 wx.init；不得创建 node-sdk 数据库或微信 openapi 实例。
    assert.equal(node.calls.init.length, 0);
    assert.equal(wxMock.calls.createNewInstance.length, 0);
    assert.equal(wxMock.calls.database, 0);

    const httpsCalls = [];
    const logs = [];
    const handler = index.createMain({
      env: {
        ...env,
        GITHUB_ISSUE_TOKEN: 'test-token',
        GITHUB_REPO: 'shendeguize/arkmap',
        OPENID_HASH_SALT: 'test-salt',
        ARKMAP_SILENT_ERRORS: '0',
      },
      wxInstance: wxMock.wx,
      nodeSdk: node.sdk,
      request: makeHttpsMock(httpsCalls),
      logger: { error: (m) => logs.push(m), warn() {}, info() {}, log() {} },
    });
    const res = await handler.main(baseEvent());
    assert.equal(res.ok, false);
    assert.equal(res.code, 'INTERNAL_ERROR');
    assert.equal(res.message, '提交失败，请稍后重试');
    assert.deepEqual(logs, ['submitStoreIssue failure: unsent']);
    assert.equal(httpsCalls.length, 0);
    assert.equal(wxMock.calls.msgSecCheck.length, 0);
    assert.equal(wxMock.calls.getWXContext, 0);
    const output = JSON.stringify(res) + logs.join('\n');
    for (const value of Object.values(env)) {
      if (typeof value === 'string' && value.trim()) {
        assert.ok(!output.includes(value), `不应记录配置值 ${value}`);
      }
    }
  }
});

test('投稿 V2：node-sdk 或 createNewInstance 初始化异常时 fail-closed 且不泄露错误细节', async () => {
  const sensitiveError = 'init failed secretId=secret-id accessKey=secret-access-key';
  for (const options of [
    { nodeInitError: true },
    { nodeDatabaseError: true },
    { wxInstanceError: true },
  ]) {
    const wxMock = makeWxMock(
      options.wxInstanceError ? { instanceError: new Error(sensitiveError) } : {}
    );
    const node = makeNodeSdk({
      initError: options.nodeInitError ? new Error(sensitiveError) : null,
      databaseError: options.nodeDatabaseError ? new Error(sensitiveError) : null,
    });
    const index = loadIndexWithMocks({
      wxModule: wxMock.wx,
      nodeSdk: node.sdk,
      env: V2_ENV,
    });
    const httpsCalls = [];
    const logs = [];
    const handler = index.createMain({
      env: {
        ...V2_ENV,
        GITHUB_ISSUE_TOKEN: 'test-token',
        GITHUB_REPO: 'shendeguize/arkmap',
        OPENID_HASH_SALT: 'test-salt',
        ARKMAP_SILENT_ERRORS: '0',
      },
      wxInstance: wxMock.wx,
      nodeSdk: node.sdk,
      request: makeHttpsMock(httpsCalls),
      logger: { error: (m) => logs.push(m), warn() {}, info() {}, log() {} },
    });
    const res = await handler.main(baseEvent());
    assert.equal(res.ok, false);
    assert.equal(res.message, '提交失败，请稍后重试');
    assert.deepEqual(logs, ['submitStoreIssue failure: unsent']);
    assert.equal(httpsCalls.length, 0);
    assert.equal(wxMock.calls.msgSecCheck.length, 0);
    const output = JSON.stringify(res) + logs.join('\n');
    assert.ok(!output.includes('secret-id'));
    assert.ok(!output.includes('secret-access-key'));
    assert.ok(!output.includes(sensitiveError));
  }
});

test('投稿 V2：身份隔离——同一 V2 数据库中不同 OpenID 的幂等记录互不可见', async () => {
  const sharedDb = makeSharedDb('node');
  const node = makeNodeSdk({ db: sharedDb });
  const run = async (openid, requestId) => {
    const wxMock = makeWxMock({ openid, db: sharedDb });
    const index = loadIndexWithMocks({
      wxModule: wxMock.wx,
      nodeSdk: node.sdk,
      env: V2_ENV,
    });
    const httpsCalls = [];
    const handler = index.createMain({
      env: {
        ...V2_ENV,
        GITHUB_ISSUE_TOKEN: 'test-token',
        GITHUB_REPO: 'shendeguize/arkmap',
        OPENID_HASH_SALT: 'test-salt',
        ARKMAP_SILENT_ERRORS: '1',
      },
      wxInstance: wxMock.wx,
      nodeSdk: node.sdk,
      request: makeHttpsMock(httpsCalls),
      logger: { error() {}, warn() {}, info() {}, log() {} },
    });
    const res = await handler.main(baseEvent({ requestId }));
    return { res, httpsCalls, wxMock };
  };

  const a1 = await run('openid-a', 'req-v2-shared-1234');
  const b1 = await run('openid-b', 'req-v2-shared-1234');
  assert.equal(a1.res.ok, true);
  assert.equal(b1.res.ok, true);
  assert.equal(b1.res.duplicate, undefined);
  assert.equal(a1.httpsCalls.length, 1);
  assert.equal(b1.httpsCalls.length, 1);
  assert.equal(a1.wxMock.calls.msgSecCheck[0].openid, 'openid-a');
  assert.equal(b1.wxMock.calls.msgSecCheck[0].openid, 'openid-b');

  // 同一 OpenID 再次使用相同 requestId 返回幂等结果，不重复发送。
  const a2 = await run('openid-a', 'req-v2-shared-1234');
  assert.equal(a2.res.ok, true);
  assert.equal(a2.res.duplicate, true);
  assert.equal(a2.res.issue_number, 42);
  assert.equal(a2.httpsCalls.length, 0);
});


test('投稿 V2：生产既有嵌套成功记录直接返回 duplicate，不再创建 Issue', async () => {
  const crypto = require('node:crypto');
  const db = makeSharedDb('node');
  const openid = 'v2-openid';
  const salt = 'test-salt';
  const requestId = 'req-prod-done-1234';
  const hash = crypto.createHash('sha256').update(`${salt}:${openid}`).digest('hex');
  const requestKey = `${hash}:${requestId}`;
  const reqId = `req_${Buffer.from(requestKey).toString('hex')}`;
  const result = {
    ok: true,
    issue_number: 8,
    issue_url: 'https://github.com/shendeguize/arkmap/issues/8',
    message: 'done',
  };
  const now = new Date('2026-12-28T00:00:00Z');
  db._seed(reqId, {
    data: {
      data: {
        day: '2026-12-28',
        expireAt: new Date('2027-01-04T00:00:00Z'),
        requestKey,
        result: null,
        updatedAt: now,
        userKey: hash,
      },
      result,
      updatedAt: now,
    },
  });
  const wxMock = makeWxMock({ openid, db });
  const node = makeNodeSdk({ db });
  const index = loadIndexWithMocks({ wxModule: wxMock.wx, nodeSdk: node.sdk, env: V2_ENV });
  const httpsCalls = [];
  const handler = index.createMain({
    env: {
      ...V2_ENV,
      GITHUB_ISSUE_TOKEN: 'test-token',
      GITHUB_REPO: 'shendeguize/arkmap',
      OPENID_HASH_SALT: salt,
      ARKMAP_SILENT_ERRORS: '1',
    },
    wxInstance: wxMock.wx,
    nodeSdk: node.sdk,
    request: makeHttpsMock(httpsCalls),
    logger: { error() {}, warn() {}, info() {}, log() {} },
  });
  const res = await handler.main(baseEvent({ requestId }));
  assert.equal(res.ok, true);
  assert.equal(res.duplicate, true);
  assert.equal(res.issue_number, 8);
  assert.equal(httpsCalls.length, 0);
});

test('投稿 V2：生产旧 node-sdk 单层 pending 记录返回 PENDING，禁止重投', async () => {
  const crypto = require('node:crypto');
  const db = makeSharedDb('node');
  const openid = 'v2-openid';
  const salt = 'test-salt';
  const requestId = 'req-prod-pending-1234';
  const hash = crypto.createHash('sha256').update(`${salt}:${openid}`).digest('hex');
  const requestKey = `${hash}:${requestId}`;
  const reqId = `req_${Buffer.from(requestKey).toString('hex')}`;
  const now = new Date('2026-12-28T00:00:00Z');
  db._seed(reqId, {
    data: {
      userKey: hash,
      requestKey,
      day: '2026-12-28',
      result: null,
      updatedAt: now,
      expireAt: new Date('2027-01-04T00:00:00Z'),
    },
  });
  const wxMock = makeWxMock({ openid, db });
  const node = makeNodeSdk({ db });
  const index = loadIndexWithMocks({ wxModule: wxMock.wx, nodeSdk: node.sdk, env: V2_ENV });
  const httpsCalls = [];
  const handler = index.createMain({
    env: {
      ...V2_ENV,
      GITHUB_ISSUE_TOKEN: 'test-token',
      GITHUB_REPO: 'shendeguize/arkmap',
      OPENID_HASH_SALT: salt,
      ARKMAP_SILENT_ERRORS: '1',
    },
    wxInstance: wxMock.wx,
    nodeSdk: node.sdk,
    request: makeHttpsMock(httpsCalls),
    logger: { error() {}, warn() {}, info() {}, log() {} },
  });
  const res = await handler.main(baseEvent({ requestId }));
  assert.equal(res.ok, false);
  assert.equal(res.code, 'PENDING');
  assert.equal(httpsCalls.length, 0);
});
