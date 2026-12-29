const COLLECTION = 'submission_limits';

// 云开发数据库错误码（wx-server-sdk TCB_ERR_CODE）：-502004 是集合数量超限（
// DATABASE_COLLECTION_EXCEED_LIMIT）、-502005 是集合不存在，均属服务异常，
// 不能当作“文档不存在”吞掉。
const SERVICE_ERROR_CODES = new Set([
  -501001, -501002, -501003, -501004, -501005, -501006, -501007, -501008, -501009,
  -502001, -502002, -502003, -502004, -502005,
]);

// 真实 SDK 在事务/普通 doc.get() 缺失文档时抛错：errCode=-1，
// errMsg 为 "document.get:fail document with _id <id> does not exist"。
function errorCode(err) {
  return err && (err.errCode !== undefined ? err.errCode : err.code);
}

function isDocumentNotFound(err) {
  if (!err) return false;
  const code = errorCode(err);
  if (code === 'DATABASE_DOCUMENT_NOT_EXIST') return true;
  if (SERVICE_ERROR_CODES.has(Number(code))) return false;
  const message = String(err.errMsg || err.message || '');
  if (/\bcollection\b/i.test(message)) return false;
  return (
    /document with _id\s+\S+\s+does not exist/i.test(message) ||
    /\bdocument\b[^]*\b(?:does not exist|not exist|not found|cannot find)\b/i.test(message)
  );
}

// 只读系统字段：真实 get 返回的文档一定带 _id，直接展开写回会被 SDK
// 以“不能更新_id的值”拒绝，写入前必须剔除。
const READ_ONLY_FIELDS = new Set(['_id', '_openid']);
const DAILY_FIELDS = new Set(['count', 'day', 'updatedAt', 'expireAt']);
const REQUEST_FIELDS = new Set([
  'userKey',
  'requestKey',
  'day',
  'result',
  'updatedAt',
  'expireAt',
]);
const LEGACY_WRAPPED_REQUEST_FIELDS = new Set(['data', 'result', 'updatedAt']);
const DB_MODES = new Set(['wx', 'node']);

function writableData(data) {
  const out = {};
  for (const [key, value] of Object.entries(data || {})) {
    if (!READ_ONLY_FIELDS.has(key)) out[key] = value;
  }
  return out;
}

function requireString(value, name) {
  if (typeof value !== 'string' || !value) throw new Error(`${name} 必须是非空字符串`);
}

function isExpireAt(value) {
  return value instanceof Date || (typeof value === 'number' && Number.isFinite(value));
}

function normalizeDbMode(dbMode) {
  if (dbMode === undefined || dbMode === null) return 'wx';
  if (!DB_MODES.has(dbMode)) throw new Error('不支持的数据库 SDK 模式');
  return dbMode;
}

function hasOwn(object, key) {
  return Boolean(object) && Object.prototype.hasOwnProperty.call(object, key);
}

function isPlainRecord(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value) && !(value instanceof Date);
}

function corruptRecord(kind) {
  return new Error(`${kind} 记录结构异常`);
}

function businessKeys(object) {
  return Object.keys(object).filter((key) => !READ_ONLY_FIELDS.has(key));
}

function validDate(value) {
  if (value instanceof Date) {
    const time = value.getTime();
    return Number.isFinite(time) ? new Date(time) : null;
  }
  if (typeof value === 'number' && Number.isFinite(value)) return new Date(value);
  if (typeof value === 'string' && value.trim()) {
    const time = Date.parse(value);
    return Number.isFinite(time) ? new Date(time) : null;
  }
  return null;
}

function validateDailyFields(object) {
  if (!isPlainRecord(object)) throw corruptRecord('每日限流');
  const keys = businessKeys(object);
  if (!keys.every((key) => DAILY_FIELDS.has(key))) throw corruptRecord('每日限流');
  if (
    !hasOwn(object, 'count') ||
    typeof object.count !== 'number' ||
    !Number.isInteger(object.count) ||
    object.count < 0 ||
    typeof object.day !== 'string' ||
    !object.day
  ) {
    throw corruptRecord('每日限流');
  }
  const updatedAt = validDate(object.updatedAt);
  const expireAt = validDate(object.expireAt);
  if (!updatedAt || !expireAt) throw corruptRecord('每日限流');
  return {
    count: object.count,
    day: object.day,
    updatedAt,
    expireAt,
  };
}

// 兼容旧 node-sdk 路径写入的物理结构 { data: { count, day, updatedAt, expireAt } }。
function normalizeDaily(raw) {
  if (!isPlainRecord(raw)) throw corruptRecord('每日限流');
  const keys = businessKeys(raw);
  if (keys.length === 1 && keys[0] === 'data') {
    return validateDailyFields(raw.data);
  }
  return validateDailyFields(raw);
}

function validateRequestFields(object) {
  if (!isPlainRecord(object)) throw corruptRecord('请求');
  const keys = businessKeys(object);
  if (!keys.every((key) => REQUEST_FIELDS.has(key))) throw corruptRecord('请求');
  if (
    typeof object.userKey !== 'string' ||
    !object.userKey ||
    typeof object.requestKey !== 'string' ||
    !object.requestKey ||
    typeof object.day !== 'string' ||
    !object.day ||
    !hasOwn(object, 'result')
  ) {
    throw corruptRecord('请求');
  }
  if (object.result !== null && !isPlainRecord(object.result)) {
    throw corruptRecord('请求');
  }
  const updatedAt = validDate(object.updatedAt);
  const expireAt = validDate(object.expireAt);
  if (!updatedAt || !expireAt) throw corruptRecord('请求');
  return {
    userKey: object.userKey,
    requestKey: object.requestKey,
    day: object.day,
    result: object.result,
    updatedAt,
    expireAt,
  };
}

function normalizeLegacyWrappedRequest(wrapper) {
  if (!isPlainRecord(wrapper)) throw corruptRecord('请求');
  const keys = businessKeys(wrapper);
  if (keys.includes('userKey') || keys.includes('requestKey') || keys.includes('day')) {
    // 旧 node-sdk 的 reserve 写入的单层包装 { data: 请求字段 }。
    if (keys.includes('data')) throw corruptRecord('请求');
    return validateRequestFields(wrapper);
  }
  if (!hasOwn(wrapper, 'data')) throw corruptRecord('请求');
  if (!keys.every((key) => LEGACY_WRAPPED_REQUEST_FIELDS.has(key))) {
    throw corruptRecord('请求');
  }
  if (
    !hasOwn(wrapper, 'result') ||
    wrapper.result === null ||
    !isPlainRecord(wrapper.result)
  ) {
    throw corruptRecord('请求');
  }
  const inner = validateRequestFields(wrapper.data);
  // 旧 finish 会把未完成的规范字段再包一层，同时把完成结果放在外层；
  // 内外同时存在完成结果属于无法判定的损坏记录，必须拒绝。
  if (inner.result !== null) throw corruptRecord('请求');
  let updatedAt = inner.updatedAt;
  if (hasOwn(wrapper, 'updatedAt')) {
    updatedAt = validDate(wrapper.updatedAt);
    if (!updatedAt) throw corruptRecord('请求');
  }
  return { ...inner, result: wrapper.result, updatedAt };
}

// 兼容两类旧 node-sdk 物理结构：
// - { data: { userKey, requestKey, day, result, updatedAt, expireAt } }
// - { data: { data: { ...原待定请求 }, result: 完成结果, updatedAt } }
function normalizeRequest(raw) {
  if (!isPlainRecord(raw)) throw corruptRecord('请求');
  const keys = businessKeys(raw);
  if (keys.includes('data')) {
    if (keys.length !== 1) throw corruptRecord('请求');
    return normalizeLegacyWrappedRequest(raw.data);
  }
  return validateRequestFields(raw);
}

// 文档 ID 只使用安全字符，避免任意 key 导致数据库路径异常。
function docId(prefix, key) {
  return `${prefix}_${Buffer.from(String(key)).toString('hex')}`;
}

function toDate(value) {
  return value instanceof Date ? value : new Date(value);
}

function unwrapGetResult(res) {
  if (!res || typeof res !== 'object') return null;
  if (res.code) {
    if (isDocumentNotFound(res)) return null;
    throw res;
  }
  const data = res.data;
  if (data === undefined || data === null) return null;
  if (Array.isArray(data)) {
    if (data.length === 0) return null;
    if (data.length === 1) return data[0];
    throw new Error('查询结果结构异常');
  }
  if (!isPlainRecord(data)) throw new Error('查询结果结构异常');
  return data;
}

function txnRead(transaction, id) {
  return transaction
    .collection(COLLECTION)
    .doc(id)
    .get()
    .then(
      (res) => unwrapGetResult(res),
      (err) => {
        if (isDocumentNotFound(err)) return null;
        throw err;
      }
    );
}

// wx-server-sdk 5.x：doc.set({ data: 文档 })；@cloudbase/node-sdk 4.2.4
// （底层 @cloudbase/js-sdk 事务）：doc.set(裸文档)，不能再包一层 data。
function setDocument(transaction, id, data, dbMode) {
  const ref = transaction.collection(COLLECTION).doc(id);
  const document = writableData(data);
  if (dbMode === 'node') return ref.set(document);
  return ref.set({ data: document });
}

async function reserve(db, input) {
  const { userKey, requestKey, day, limit, expireAt } = input || {};
  requireString(userKey, 'userKey');
  requireString(requestKey, 'requestKey');
  requireString(day, 'day');
  if (!Number.isInteger(limit) || limit <= 0) throw new Error('limit 必须是正整数');
  if (!isExpireAt(expireAt)) throw new Error('expireAt 必须是 Date 或数字时间戳');
  const dbMode = normalizeDbMode(input && input.dbMode);

  const dailyId = docId('daily', `${userKey}\n${day}`);
  const reqId = docId('req', requestKey);
  const expireDate = toDate(expireAt);

  return db.runTransaction(async (transaction) => {
    const existingRaw = await txnRead(transaction, reqId);
    if (existingRaw) {
      const existingReq = normalizeRequest(existingRaw);
      if (existingReq.userKey !== userKey) throw new Error('请求记录归属不一致');
      if (existingReq.requestKey !== requestKey) throw corruptRecord('请求');
      if (existingReq.result !== null) {
        return { state: 'done', result: existingReq.result };
      }
      return { state: 'pending' };
    }

    const dailyRaw = await txnRead(transaction, dailyId);
    const daily = dailyRaw ? normalizeDaily(dailyRaw) : null;
    if (daily && daily.day !== day) throw corruptRecord('每日限流');
    const count = daily ? daily.count : 0;
    if (count >= limit) return { state: 'limited' };

    const now = new Date();
    await setDocument(
      transaction,
      dailyId,
      { count: count + 1, day, updatedAt: now, expireAt: expireDate },
      dbMode
    );
    await setDocument(
      transaction,
      reqId,
      {
        userKey,
        requestKey,
        day,
        result: null,
        updatedAt: now,
        expireAt: expireDate,
      },
      dbMode
    );
    return { state: 'reserved' };
  });
}

async function finish(db, input) {
  const { requestKey, result } = input || {};
  requireString(requestKey, 'requestKey');
  if (result === undefined || result === null) throw new Error('result 不能为空');
  const dbMode = normalizeDbMode(input && input.dbMode);

  const reqId = docId('req', requestKey);
  return db.runTransaction(async (transaction) => {
    const existingRaw = await txnRead(transaction, reqId);
    if (!existingRaw) throw new Error('未找到待完成请求');
    const existingReq = normalizeRequest(existingRaw);
    if (existingReq.result !== null) {
      return { state: 'done', result: existingReq.result };
    }
    const payload = writableData(existingReq);
    payload.result = result;
    payload.updatedAt = new Date();
    await setDocument(transaction, reqId, payload, dbMode);
    return { state: 'done', result };
  });
}

// 仅在明确未发送（创建 Issue 未发生）时释放预占：删除请求记录并回退当天计数。
async function release(db, input) {
  const { userKey, requestKey, day } = input || {};
  requireString(userKey, 'userKey');
  requireString(requestKey, 'requestKey');
  requireString(day, 'day');
  const dbMode = normalizeDbMode(input && input.dbMode);

  const dailyId = docId('daily', `${userKey}\n${day}`);
  const reqId = docId('req', requestKey);

  return db.runTransaction(async (transaction) => {
    const existingRaw = await txnRead(transaction, reqId);
    if (!existingRaw) return { state: 'released' };
    const existingReq = normalizeRequest(existingRaw);
    if (existingReq.userKey !== userKey) throw new Error('请求记录归属不一致');
    if (existingReq.requestKey !== requestKey) throw corruptRecord('请求');
    if (existingReq.result !== null) {
      return { state: 'done', result: existingReq.result };
    }

    const dailyRaw = await txnRead(transaction, dailyId);
    const daily = dailyRaw ? normalizeDaily(dailyRaw) : null;
    if (daily && daily.day !== day) throw corruptRecord('每日限流');
    await transaction.collection(COLLECTION).doc(reqId).remove();
    const count = daily ? daily.count : 0;
    const next = Math.max(0, count - 1);
    if (!daily || next === 0) {
      if (daily) await transaction.collection(COLLECTION).doc(dailyId).remove();
    } else {
      const payload = writableData(daily);
      payload.count = next;
      payload.updatedAt = new Date();
      await setDocument(transaction, dailyId, payload, dbMode);
    }
    return { state: 'released' };
  });
}

module.exports = {
  reserve,
  finish,
  release,
  COLLECTION,
  writableData,
  isDocumentNotFound,
  normalizeDaily,
  normalizeRequest,
};
