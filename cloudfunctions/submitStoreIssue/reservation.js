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

// 文档 ID 只使用安全字符，避免任意 key 导致数据库路径异常。
function docId(prefix, key) {
  return `${prefix}_${Buffer.from(String(key)).toString('hex')}`;
}

function toDate(value) {
  return value instanceof Date ? value : new Date(value);
}

function txnRead(transaction, id) {
  return transaction
    .collection(COLLECTION)
    .doc(id)
    .get()
    .then(
      (res) => (res && res.data ? res.data : null),
      (err) => {
        if (isDocumentNotFound(err)) return null;
        throw err;
      }
    );
}

async function reserve(db, input) {
  const { userKey, requestKey, day, limit, expireAt } = input || {};
  requireString(userKey, 'userKey');
  requireString(requestKey, 'requestKey');
  requireString(day, 'day');
  if (!Number.isInteger(limit) || limit <= 0) throw new Error('limit 必须是正整数');
  if (!isExpireAt(expireAt)) throw new Error('expireAt 必须是 Date 或数字时间戳');

  const dailyId = docId('daily', `${userKey}\n${day}`);
  const reqId = docId('req', requestKey);
  const expireDate = toDate(expireAt);

  return db.runTransaction(async (transaction) => {
    const existingReq = await txnRead(transaction, reqId);
    if (existingReq) {
      if (existingReq.userKey !== userKey) throw new Error('请求记录归属不一致');
      if (existingReq.result !== null && existingReq.result !== undefined) {
        return { state: 'done', result: existingReq.result };
      }
      return { state: 'pending' };
    }

    const daily = await txnRead(transaction, dailyId);
    const count = (daily && Number(daily.count)) || 0;
    if (count >= limit) return { state: 'limited' };

    const now = new Date();
    await transaction
      .collection(COLLECTION)
      .doc(dailyId)
      .set({ data: { count: count + 1, day, updatedAt: now, expireAt: expireDate } });
    await transaction
      .collection(COLLECTION)
      .doc(reqId)
      .set({
        data: {
          userKey,
          requestKey,
          day,
          result: null,
          updatedAt: now,
          expireAt: expireDate,
        },
      });
    return { state: 'reserved' };
  });
}

async function finish(db, input) {
  const { requestKey, result } = input || {};
  requireString(requestKey, 'requestKey');
  if (result === undefined || result === null) throw new Error('result 不能为空');

  const reqId = docId('req', requestKey);
  return db.runTransaction(async (transaction) => {
    const existingReq = await txnRead(transaction, reqId);
    if (!existingReq) throw new Error('未找到待完成请求');
    if (existingReq.result !== null && existingReq.result !== undefined) {
      return { state: 'done', result: existingReq.result };
    }
    const payload = writableData(existingReq);
    payload.result = result;
    payload.updatedAt = new Date();
    await transaction.collection(COLLECTION).doc(reqId).set({ data: payload });
    return { state: 'done', result };
  });
}

// 仅在明确未发送（创建 Issue 未发生）时释放预占：删除请求记录并回退当天计数。
async function release(db, input) {
  const { userKey, requestKey, day } = input || {};
  requireString(userKey, 'userKey');
  requireString(requestKey, 'requestKey');
  requireString(day, 'day');

  const dailyId = docId('daily', `${userKey}\n${day}`);
  const reqId = docId('req', requestKey);

  return db.runTransaction(async (transaction) => {
    const existingReq = await txnRead(transaction, reqId);
    if (!existingReq) return { state: 'released' };
    if (existingReq.userKey !== userKey) throw new Error('请求记录归属不一致');
    if (existingReq.result !== null && existingReq.result !== undefined) {
      return { state: 'done', result: existingReq.result };
    }

    const daily = await txnRead(transaction, dailyId);
    await transaction.collection(COLLECTION).doc(reqId).remove();
    const count = (daily && Number(daily.count)) || 0;
    const next = Math.max(0, count - 1);
    if (!daily || next === 0) {
      if (daily) await transaction.collection(COLLECTION).doc(dailyId).remove();
    } else {
      const payload = writableData(daily);
      payload.count = next;
      payload.updatedAt = new Date();
      await transaction.collection(COLLECTION).doc(dailyId).set({ data: payload });
    }
    return { state: 'released' };
  });
}

module.exports = { reserve, finish, release, COLLECTION, writableData, isDocumentNotFound };
