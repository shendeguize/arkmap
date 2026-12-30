// 仅当前小程序运行期内存保存未确认结果的投稿会话，不写入本地存储。
const SESSION_TTL_MS = 10 * 60 * 1000;
const RETRY_COOLDOWN_MS = 5000;

const STORE_KEY = '__arkmapSubmissionSessionStoreV2';
const RUNTIME_KEY = '__arkmapSubmissionSessionRuntime';

const root =
  typeof globalThis !== 'undefined'
    ? globalThis
    : typeof global !== 'undefined'
      ? global
      : null;

function createStore() {
  return { scopes: [], epoch: 0 };
}

let localStore = createStore();

function store() {
  if (!root) return localStore;
  let value = root[STORE_KEY];
  if (!value || typeof value !== 'object' || !Array.isArray(value.scopes)) {
    value = createStore();
    try {
      Object.defineProperty(root, STORE_KEY, { value, configurable: true });
    } catch (err) {
      root[STORE_KEY] = value;
    }
  }
  return value;
}

function currentWx() {
  return typeof wx !== 'undefined' ? wx : null;
}

function currentScope() {
  const data = store();
  const wxRef = currentWx();
  for (const scope of data.scopes) {
    if (scope && scope.wx === wxRef) return scope;
  }
  const scope = { wx: wxRef, sessions: new Map() };
  data.scopes.push(scope);
  return scope;
}

function runtime() {
  if (!root) return { activePageId: null, pageSeq: 0 };
  let state = root[RUNTIME_KEY];
  if (!state || typeof state !== 'object') {
    state = { activePageId: null, pageSeq: 0 };
    try {
      Object.defineProperty(root, RUNTIME_KEY, { value: state, configurable: true });
    } catch (err) {
      root[RUNTIME_KEY] = state;
    }
  }
  return state;
}

function prune(now) {
  const scope = currentScope();
  for (const [key, record] of scope.sessions) {
    if (!record || now >= record.expiresAt) scope.sessions.delete(key);
  }
}

function findRecord(key, now) {
  const scope = currentScope();
  const record = scope.sessions.get(key);
  if (!record) return null;
  if (now >= record.expiresAt) {
    scope.sessions.delete(key);
    return null;
  }
  return record;
}

function findCurrent(key, requestId, now) {
  const record = findRecord(key, now);
  if (!record || !requestId || record.requestId !== requestId) return null;
  return record;
}

function removeKey(key) {
  currentScope().sessions.delete(key);
}

function makeSessionKey({ entry, storeId, type, city, manualStoreName, storeName } = {}) {
  // 兼容历史上海 pending 会话：旧版本 key 不含 city（submit||storeId|type），
  // 上海继续沿用旧格式，避免升级后无法恢复旧待确认记录而重复建单；
  // 其他城市才追加 city 前缀隔离。
  const cityPart = city && city !== 'shanghai' ? city : '';
  const base = cityPart
    ? [entry || 'submit', cityPart, storeId || '', type || ''].join('|')
    : [entry || 'submit', storeId || '', type || ''].join('|');
  if (!storeId && type && type !== 'new-store' && manualStoreName) {
    return base + '|m:' + String(storeName || '').trim();
  }
  return base;
}

function deepFreeze(value) {
  if (!value || typeof value !== 'object') return value;
  if (Array.isArray(value)) {
    for (const item of value) deepFreeze(item);
  } else {
    for (const key of Object.keys(value)) deepFreeze(value[key]);
  }
  return Object.freeze(value);
}

function clone(value) {
  return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
}

function save(input) {
  const now = input.now !== undefined ? input.now : Date.now();
  prune(now);
  const record = deepFreeze({
    key: input.key,
    entry: input.entry || 'submit',
    storeId: input.storeId || '',
    type: input.type || '',
    requestId: input.requestId,
    payload: clone(input.payload),
    snapshot: clone(input.snapshot),
    signature: input.signature,
    manualStoreName: Boolean(input.manualStoreName),
    state: input.state || 'unknown',
    createdAt: now,
    updatedAt: now,
    expiresAt: now + SESSION_TTL_MS,
    cooldownUntil: now + (input.cooldownMs || 0),
  });
  removeKey(record.key);
  currentScope().sessions.set(record.key, record);
  return record;
}

function get(key, now) {
  const at = now !== undefined ? now : Date.now();
  prune(at);
  return findRecord(key, at);
}

function getByRequestId(requestId, now) {
  const at = now !== undefined ? now : Date.now();
  prune(at);
  if (!requestId) return null;
  const scope = currentScope();
  let best = null;
  for (const record of scope.sessions.values()) {
    if (record && record.requestId === requestId && (!best || record.updatedAt >= best.updatedAt)) {
      best = record;
    }
  }
  return best;
}

function applyPatch(current, patch) {
  const now = patch.now !== undefined ? patch.now : Date.now();
  if (now >= current.expiresAt) return null;
  return deepFreeze({
    ...current,
    state: patch.state || current.state,
    updatedAt: now,
    cooldownUntil:
      patch.cooldownMs !== undefined
        ? now + patch.cooldownMs
        : patch.clearCooldown
          ? 0
          : current.cooldownUntil,
  });
}

function writeRecord(record) {
  removeKey(record.key);
  currentScope().sessions.set(record.key, record);
}

function update(key, patch = {}) {
  const current = findRecord(key, patch.now !== undefined ? patch.now : Date.now());
  if (!current) return null;
  const next = applyPatch(current, patch);
  if (!next) {
    removeKey(key);
    return null;
  }
  writeRecord(next);
  return next;
}

function updateIfCurrent(key, requestId, patch = {}) {
  const current = findCurrent(key, requestId, patch.now !== undefined ? patch.now : Date.now());
  if (!current) return null;
  const next = applyPatch(current, patch);
  if (!next) {
    removeKey(key);
    return null;
  }
  writeRecord(next);
  return next;
}

function clear(key) {
  removeKey(key);
}

function clearIfCurrent(key, requestId, now) {
  const at = now !== undefined ? now : Date.now();
  const current = findCurrent(key, requestId, at);
  if (!current) return false;
  removeKey(key);
  return true;
}

function clearAll() {
  const data = store();
  data.epoch += 1;
  data.scopes = [{ wx: currentWx(), sessions: new Map() }];
  runtime().activePageId = null;
}

function getEpoch() {
  return store().epoch;
}

function newPageId() {
  const state = runtime();
  state.pageSeq = (Number(state.pageSeq) || 0) + 1;
  return 'submit-page-' + state.pageSeq;
}

function claimActivePage(id) {
  runtime().activePageId = id || null;
}

function isActivePage(id) {
  return Boolean(id) && runtime().activePageId === id;
}

function hasActivePage() {
  return Boolean(runtime().activePageId);
}

function releaseActivePage(id) {
  const state = runtime();
  if (!id || state.activePageId === id) state.activePageId = null;
}

module.exports = {
  SESSION_TTL_MS,
  RETRY_COOLDOWN_MS,
  makeSessionKey,
  save,
  get,
  getByRequestId,
  update,
  updateIfCurrent,
  clear,
  clearIfCurrent,
  clearAll,
  getEpoch,
  newPageId,
  claimActivePage,
  isActivePage,
  hasActivePage,
  releaseActivePage,
  deepFreeze,
};
