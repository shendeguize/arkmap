/**
 * 清理 submission_limits 中已过期的投稿限流/幂等记录。
 *
 * 约束：
 * - 只处理真实成功结果（ok===true 且 issue_number 为正安全整数）的已完成 `req_` 或合法 `daily_` 文档，且 expireAt 为有效 Date 并严格早于当前时间；
 * - 保护 pending（result 为 null/缺失/异常）、非法时间、未知 ID 前缀及结构异常记录；
 * - 兼容当前单层结构及历史 `{ data: ... }` / `{ data: { data, result, updatedAt } }` 物理嵌套；
 * - 按 _id 游标分批扫描，单次最多 BATCH_SIZE 条/批、MAX_BATCHES 批、MAX_DELETED 条；
 * - 删除前在事务内重新读取并按当前实际结构、类型和 Date 复查，避免并发变化导致误删；
 * - 支持只读 dry-run 汇总（定时事件加精确布尔 DryRun: true 或环境变量 ARKMAP_CLEANUP_DRY_RUN=1，不开启事务、不删除/写入）；非法/错写开关直接拒绝且零写入；
 * - 只接受固定定时触发器事件，拒绝客户端/普通调用；
 * - 只输出聚合计数，不打印文档 ID、内容、哈希身份、OpenID、请求 ID 或环境。
 */
const COLLECTION = 'submission_limits';
const TRIGGER_NAME = 'cleanupExpiredSubmissionLimits';
const TIMER_TYPE = 'Timer';
const BATCH_SIZE = 50;
const MAX_BATCHES = 4;
const MAX_DELETED = 200;

// 与 submitStoreIssue/reservation.js 保持一致：这些错误码属于服务异常，
// 不能被当作“文档不存在”吞掉。
const SERVICE_ERROR_CODES = new Set([
  -501001, -501002, -501003, -501004, -501005, -501006, -501007, -501008, -501009,
  -502001, -502002, -502003, -502004, -502005,
]);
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

function isTransactionConflict(err) {
  const code = String(errorCode(err) || '');
  const message = String((err && (err.errMsg || err.message)) || '');
  return code === 'DATABASE_TRANSACTION_CONFLICT' || /transaction conflict/i.test(message);
}

function isValidExpireAt(value) {
  return value instanceof Date && Number.isFinite(value.getTime());
}

function isExpired(value, nowDate) {
  return isValidExpireAt(value) && value.getTime() < nowDate.getTime();
}

function hasOwn(object, key) {
  return Boolean(object) && Object.prototype.hasOwnProperty.call(object, key);
}

function isPlainRecord(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value) && !(value instanceof Date);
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

function validateDailyObject(object) {
  if (!isPlainRecord(object)) return null;
  const keys = businessKeys(object);
  if (!keys.every((key) => DAILY_FIELDS.has(key))) return null;
  if (
    !hasOwn(object, 'count') ||
    typeof object.count !== 'number' ||
    !Number.isInteger(object.count) ||
    object.count < 0 ||
    typeof object.day !== 'string' ||
    !object.day
  ) {
    return null;
  }
  if (!validDate(object.updatedAt)) return null;
  return { rawExpireAt: object.expireAt };
}

// 与 reservation.js normalizeDaily 一致：当前单层或历史 { data: { ... } }。
function normalizeDailyShape(raw) {
  if (!isPlainRecord(raw)) return null;
  const keys = businessKeys(raw);
  if (keys.length === 1 && keys[0] === 'data') return validateDailyObject(raw.data);
  return validateDailyObject(raw);
}

// 对照 submitStoreIssue/handler.js 的真实成功结果：
// { ok: true, issue_number: <正整数>, issue_url: <合法 URL>, message: <非空字符串> }
// 仅 ok === true 且 issue_number 为正安全整数的结果才视为明确成功；任何缺失、
// 错误对象、空对象、假成功或字段冲突都保持受保护。
function isConfirmedSuccessResult(result) {
  if (!isPlainRecord(result)) return false;
  if (result.ok !== true) return false;
  if (!Number.isSafeInteger(result.issue_number) || result.issue_number <= 0) return false;
  if (hasOwn(result, 'code') || hasOwn(result, 'error')) return false;
  if (hasOwn(result, 'issue_url')) {
    if (typeof result.issue_url !== 'string' || !result.issue_url.trim()) return false;
    try {
      const url = new URL(result.issue_url);
      if (url.protocol !== 'https:' && url.protocol !== 'http:') return false;
    } catch (err) {
      return false;
    }
  }
  if (hasOwn(result, 'message') && (typeof result.message !== 'string' || !result.message.trim())) {
    return false;
  }
  return true;
}

function validateRequestObject(object) {
  if (!isPlainRecord(object)) return null;
  const keys = businessKeys(object);
  if (!keys.every((key) => REQUEST_FIELDS.has(key))) return null;
  if (
    typeof object.userKey !== 'string' ||
    !object.userKey ||
    typeof object.requestKey !== 'string' ||
    !object.requestKey ||
    typeof object.day !== 'string' ||
    !object.day ||
    !hasOwn(object, 'result')
  ) {
    return null;
  }
  if (object.result !== null && !isPlainRecord(object.result)) return null;
  if (!validDate(object.updatedAt)) return null;
  return { result: object.result, rawExpireAt: object.expireAt };
}

function normalizeLegacyWrappedRequest(wrapper) {
  if (!isPlainRecord(wrapper)) return null;
  const keys = businessKeys(wrapper);
  if (keys.includes('userKey') || keys.includes('requestKey') || keys.includes('day')) {
    // 旧 node-sdk 的 reserve 写入的单层包装 { data: 请求字段 }。
    if (keys.includes('data')) return null;
    return validateRequestObject(wrapper);
  }
  if (!hasOwn(wrapper, 'data')) return null;
  if (!keys.every((key) => LEGACY_WRAPPED_REQUEST_FIELDS.has(key))) return null;
  if (!hasOwn(wrapper, 'result') || wrapper.result === null || !isPlainRecord(wrapper.result)) {
    return null;
  }
  const inner = validateRequestObject(wrapper.data);
  if (!inner) return null;
  if (inner.result !== null) return null;
  if (hasOwn(wrapper, 'updatedAt') && !validDate(wrapper.updatedAt)) return null;
  return { result: wrapper.result, rawExpireAt: inner.rawExpireAt };
}

// 与 reservation.js normalizeRequest 一致：
// - 单层 { userKey, requestKey, day, result, updatedAt, expireAt }
// - 单层包装 { data: { ...请求字段 } }
// - 旧 finish 双层包装 { data: { data: { ...待定请求 }, result: { ... }, updatedAt } }
function normalizeRequestShape(raw) {
  if (!isPlainRecord(raw)) return null;
  const keys = businessKeys(raw);
  if (keys.includes('data')) {
    if (keys.length !== 1) return null;
    return normalizeLegacyWrappedRequest(raw.data);
  }
  return validateRequestObject(raw);
}

// 返回 kind: deletable | pending | not_expired | invalid_date | malformed。
function classifyDocument(id, raw, nowDate) {
  if (typeof id !== 'string' || !id || !isPlainRecord(raw)) {
    return { kind: 'malformed', deletable: false };
  }
  if (id.startsWith('daily_')) {
    const daily = normalizeDailyShape(raw);
    if (!daily) return { kind: 'malformed', deletable: false };
    if (!isValidExpireAt(daily.rawExpireAt)) return { kind: 'invalid_date', deletable: false };
    if (!(daily.rawExpireAt.getTime() < nowDate.getTime())) {
      return { kind: 'not_expired', deletable: false };
    }
    return { kind: 'deletable', deletable: true };
  }
  if (id.startsWith('req_')) {
    const req = normalizeRequestShape(raw);
    if (!req) return { kind: 'malformed', deletable: false };
    if (req.result === null) return { kind: 'pending', deletable: false };
    if (!isConfirmedSuccessResult(req.result)) return { kind: 'malformed', deletable: false };
    if (!isValidExpireAt(req.rawExpireAt)) return { kind: 'invalid_date', deletable: false };
    if (!(req.rawExpireAt.getTime() < nowDate.getTime())) {
      return { kind: 'not_expired', deletable: false };
    }
    return { kind: 'deletable', deletable: true };
  }
  return { kind: 'malformed', deletable: false };
}

function getWxContext(cloud) {
  try {
    if (cloud && typeof cloud.getWXContext === 'function') {
      return cloud.getWXContext() || {};
    }
  } catch (err) {
    return {};
  }
  return {};
}

// 定时触发器事件形如 { Type: 'Timer', TriggerName, Time, Message }。
// 仅平台定时触发器会设置 TRIGGER_SRC=timer；客户端调用携带 OPENID 等身份，
// 即使伪造事件字段也拒绝。普通手动调用（云端测试/控制台）同样拒绝。
function isAllowedInvocation(event, wxContext, env) {
  if (!event || typeof event !== 'object' || Array.isArray(event)) return false;
  if (event.Type !== TIMER_TYPE) return false;
  if (event.TriggerName !== TRIGGER_NAME) return false;
  if (typeof event.Time !== 'string' || !event.Time.trim()) return false;
  if (!env || env.TRIGGER_SRC !== 'timer') return false;
  const ctx = wxContext || {};
  if (ctx.OPENID || ctx.UNIONID || ctx.FROM_OPENID) return false;
  if (ctx.SOURCE) {
    const source = String(ctx.SOURCE);
    if (
      !/timer/i.test(source) &&
      /(wx_miniprogram|miniprogram|wx_client|client|wx_devtools|devtools|web|http|gateway|cloudbase)/i.test(source)
    ) {
      return false;
    }
  }
  return true;
}

function getCommand(db, cloud) {
  if (db && db.command && typeof db.command.gt === 'function') return db.command;
  if (cloud && typeof cloud.database === 'function') {
    const database = cloud.database();
    if (database && database.command && typeof database.command.gt === 'function') {
      return database.command;
    }
  }
  return null;
}

function lastDocId(docs) {
  const last = docs[docs.length - 1];
  return last && typeof last._id === 'string' && last._id ? last._id : null;
}

// 按 _id 游标有界分页。不依赖嵌套字段查询，兼容历史 data / data.data 物理结构。
async function fetchScanBatch(db, command, cursor) {
  const collection = db.collection(COLLECTION);
  if (!collection || typeof collection.orderBy !== 'function') {
    throw new Error('database query unavailable');
  }
  const filtered = cursor === null
    ? collection
    : collection.where({ _id: command.gt(cursor) });
  if (!filtered || typeof filtered.orderBy !== 'function' || typeof filtered.limit !== 'function' || typeof filtered.get !== 'function') {
    throw new Error('database query unavailable');
  }
  const res = await filtered.orderBy('_id', 'asc').limit(BATCH_SIZE).get();
  return Array.isArray(res && res.data) ? res.data : [];
}

function readTransactionDocument(transaction, id) {
  return transaction
    .collection(COLLECTION)
    .doc(id)
    .get()
    .then(
      (res) => {
        if (!res || typeof res !== 'object') return null;
        if (res.code) {
          if (isDocumentNotFound(res)) return null;
          throw res;
        }
        let data = res.data;
        if (Array.isArray(data)) {
          if (data.length === 0) return null;
          if (data.length !== 1) return null;
          data = data[0];
        }
        return isPlainRecord(data) ? data : null;
      },
      (err) => {
        if (isDocumentNotFound(err)) return null;
        throw err;
      }
    );
}

async function deleteIfSafe(db, id, now) {
  return db.runTransaction(async (transaction) => {
    const current = await readTransactionDocument(transaction, id);
    if (!current) return { deleted: false, reason: 'missing' };
    if (!classifyDocument(id, current, now()).deletable) {
      return { deleted: false, reason: 'not_eligible' };
    }
    await transaction.collection(COLLECTION).doc(id).remove();
    return { deleted: true };
  });
}

async function runDryRun({ db, cloud, now }) {
  const command = getCommand(db, cloud);
  if (!command) throw new Error('database command unavailable');
  const summary = {
    dryRun: true,
    scanned: 0,
    wouldDelete: 0,
    skipped: 0,
    protectedPending: 0,
    notExpired: 0,
    invalidDate: 0,
    malformed: 0,
    capped: false,
  };
  let cursor = null;

  for (let batchIndex = 0; batchIndex < MAX_BATCHES; batchIndex++) {
    const docs = await fetchScanBatch(db, command, cursor);
    if (docs.length === 0) break;
    for (const doc of docs) {
      summary.scanned += 1;
      const id = doc && doc._id;
      const verdict = classifyDocument(typeof id === 'string' ? id : '', doc, now());
      if (verdict.deletable) {
        summary.wouldDelete += 1;
        continue;
      }
      summary.skipped += 1;
      if (verdict.kind === 'pending') summary.protectedPending += 1;
      else if (verdict.kind === 'not_expired') summary.notExpired += 1;
      else if (verdict.kind === 'invalid_date') summary.invalidDate += 1;
      else summary.malformed += 1;
    }
    if (docs.length < BATCH_SIZE) break;
    const next = lastDocId(docs);
    if (!next) {
      summary.capped = true;
      break;
    }
    cursor = next;
    if (batchIndex === MAX_BATCHES - 1) summary.capped = true;
  }
  return summary;
}

async function runCleanup({ db, cloud, now, logger }) {
  const command = getCommand(db, cloud);
  if (!command) throw new Error('database command unavailable');
  const summary = { scanned: 0, deleted: 0, skipped: 0, failed: 0, capped: false };
  let cursor = null;

  for (let batchIndex = 0; batchIndex < MAX_BATCHES; batchIndex++) {
    if (summary.deleted >= MAX_DELETED) {
      summary.capped = true;
      break;
    }
    const docs = await fetchScanBatch(db, command, cursor);
    if (docs.length === 0) break;

    for (const doc of docs) {
      if (summary.deleted >= MAX_DELETED) {
        summary.capped = true;
        break;
      }
      summary.scanned += 1;
      const id = doc && doc._id;
      if (typeof id !== 'string' || !id) {
        summary.skipped += 1;
        continue;
      }
      const verdict = classifyDocument(id, doc, now());
      if (!verdict.deletable) {
        summary.skipped += 1;
        continue;
      }
      try {
        const outcome = await deleteIfSafe(db, id, now);
        if (outcome && outcome.deleted) {
          summary.deleted += 1;
        } else {
          summary.skipped += 1;
        }
      } catch (err) {
        if (isTransactionConflict(err)) {
          summary.skipped += 1;
        } else {
          summary.failed += 1;
          if (logger && typeof logger.error === 'function') {
            logger.error('cleanupExpiredSubmissionLimits: delete failed');
          }
        }
      }
    }

    if (summary.capped) break;
    if (docs.length < BATCH_SIZE) break;
    const next = lastDocId(docs);
    if (!next) {
      summary.capped = true;
      break;
    }
    cursor = next;
    if (batchIndex === MAX_BATCHES - 1) summary.capped = true;
  }

  if (summary.deleted >= MAX_DELETED) summary.capped = true;
  return summary;
}

// dry-run 开关 fail-closed：仅接受事件上精确的布尔 DryRun: true，或环境变量
// ARKMAP_CLEANUP_DRY_RUN=1。任何其它 dry-run 键变体（dryRun、dry_run 等）或
// 非法值/类型一律判定为无效并拒绝，绝不降级为真实清理。
function resolveDryRun(event, env) {
  const keys = event && typeof event === 'object' ? Object.keys(event) : [];
  const dryRunKeys = keys.filter((key) => /^dry[_-]?run$/i.test(key));
  let dryRun = false;
  for (const key of dryRunKeys) {
    if (key !== 'DryRun' || event[key] !== true) return { invalid: true, dryRun: false };
    dryRun = true;
  }
  const hasEnvValue =
    Boolean(env) &&
    Object.prototype.hasOwnProperty.call(env, 'ARKMAP_CLEANUP_DRY_RUN') &&
    env.ARKMAP_CLEANUP_DRY_RUN !== undefined;
  if (hasEnvValue) {
    if (env.ARKMAP_CLEANUP_DRY_RUN === '1') {
      dryRun = true;
    } else {
      return { invalid: true, dryRun: false };
    }
  }
  return { invalid: false, dryRun };
}

function createHandler(deps = {}) {
  const { cloud, db, logger = console, env = process.env, now = () => new Date() } = deps;

  async function main(event) {
    const wxContext = getWxContext(cloud);
    if (!isAllowedInvocation(event, wxContext, env)) {
      return { ok: false, code: 'INVOCATION_NOT_ALLOWED' };
    }
    const dryRunMode = resolveDryRun(event, env);
    if (dryRunMode.invalid) {
      return { ok: false, code: 'INVALID_DRY_RUN' };
    }
    try {
      if (dryRunMode.dryRun) {
        const summary = await runDryRun({ db, cloud, now });
        if (logger && typeof logger.info === 'function') {
          logger.info(
            `cleanupExpiredSubmissionLimits dry-run: scanned=${summary.scanned} would_delete=${summary.wouldDelete} skipped=${summary.skipped} protected_pending=${summary.protectedPending} not_expired=${summary.notExpired} invalid_date=${summary.invalidDate} malformed=${summary.malformed} capped=${summary.capped}`
          );
        }
        return { ok: true, ...summary };
      }
      const summary = await runCleanup({ db, cloud, now, logger });
      if (logger && typeof logger.info === 'function') {
        logger.info(
          `cleanupExpiredSubmissionLimits: scanned=${summary.scanned} deleted=${summary.deleted} skipped=${summary.skipped} failed=${summary.failed} capped=${summary.capped}`
        );
      }
      if (summary.failed > 0) {
        return { ok: false, code: 'PARTIAL_FAILURE', ...summary };
      }
      return { ok: true, ...summary };
    } catch (err) {
      if (logger && typeof logger.error === 'function') {
        logger.error('cleanupExpiredSubmissionLimits: cleanup failed');
      }
      return { ok: false, code: 'CLEANUP_FAILED' };
    }
  }

  return { main };
}

module.exports = {
  createHandler,
  runCleanup,
  runDryRun,
  classifyDocument,
  isAllowedInvocation,
  isExpired,
  isValidExpireAt,
  normalizeDailyShape,
  normalizeRequestShape,
  isConfirmedSuccessResult,
  TRIGGER_NAME,
  BATCH_SIZE,
  MAX_BATCHES,
  MAX_DELETED,
  COLLECTION,
};
