/**
 * 清理 submission_limits 中已过期的投稿限流/幂等记录。
 *
 * 约束：
 * - 只处理 expireAt 为有效 Date 且严格早于当前时间的文档；
 * - 每批最多 BATCH_SIZE 条，单次调用最多删除 MAX_DELETED 条，最多查询 MAX_BATCHES 批；
 * - 删除前在事务内重新读取并校验 expireAt，避免并发刷新后的新记录被误删；
 * - 只接受固定定时触发器事件，拒绝客户端/普通调用；
 * - 只输出聚合计数，不打印文档 ID、哈希身份、OpenID 或请求 ID。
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
  if (db && db.command && typeof db.command.lt === 'function') return db.command;
  if (cloud && typeof cloud.database === 'function') {
    const database = cloud.database();
    if (database && database.command && typeof database.command.lt === 'function') {
      return database.command;
    }
  }
  return null;
}

async function deleteIfExpired(db, id, now) {
  return db.runTransaction(async (transaction) => {
    let current = null;
    try {
      const res = await transaction.collection(COLLECTION).doc(id).get();
      current = res && res.data ? res.data : null;
    } catch (err) {
      if (isDocumentNotFound(err)) return { deleted: false, reason: 'missing' };
      throw err;
    }
    if (!current || !isExpired(current.expireAt, now())) {
      return { deleted: false, reason: 'not_expired' };
    }
    await transaction.collection(COLLECTION).doc(id).remove();
    return { deleted: true };
  });
}

async function runCleanup({ db, cloud, now, logger }) {
  const command = getCommand(db, cloud);
  if (!command) throw new Error('database command unavailable');
  const summary = { scanned: 0, deleted: 0, skipped: 0, failed: 0, capped: false };

  for (let batchIndex = 0; batchIndex < MAX_BATCHES; batchIndex++) {
    if (summary.deleted >= MAX_DELETED) {
      summary.capped = true;
      break;
    }
    const cutoff = now();
    const res = await db
      .collection(COLLECTION)
      .where({ expireAt: command.lt(cutoff) })
      .limit(BATCH_SIZE)
      .get();
    const docs = Array.isArray(res && res.data) ? res.data : [];
    if (docs.length === 0) break;

    let deletedInBatch = 0;
    for (const doc of docs) {
      summary.scanned += 1;
      if (summary.deleted >= MAX_DELETED) {
        summary.capped = true;
        break;
      }
      const id = doc && doc._id;
      if (typeof id !== 'string' || !id) {
        summary.skipped += 1;
        continue;
      }
      if (!isExpired(doc.expireAt, now())) {
        summary.skipped += 1;
        continue;
      }
      try {
        const outcome = await deleteIfExpired(db, id, now);
        if (outcome && outcome.deleted) {
          summary.deleted += 1;
          deletedInBatch += 1;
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

    if (deletedInBatch === 0) break;
    if (docs.length < BATCH_SIZE) break;
  }

  if (summary.deleted >= MAX_DELETED) summary.capped = true;
  return summary;
}

function createHandler(deps = {}) {
  const { cloud, db, logger = console, env = process.env, now = () => new Date() } = deps;

  async function main(event) {
    const wxContext = getWxContext(cloud);
    if (!isAllowedInvocation(event, wxContext, env)) {
      return { ok: false, code: 'INVOCATION_NOT_ALLOWED' };
    }
    try {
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
  isAllowedInvocation,
  isExpired,
  isValidExpireAt,
  TRIGGER_NAME,
  BATCH_SIZE,
  MAX_BATCHES,
  MAX_DELETED,
  COLLECTION,
};
