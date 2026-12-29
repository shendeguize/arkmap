const lib = require('./lib.js');
const reservation = require('./reservation.js');

const DAILY_LIMIT = 5;
const GENERIC_FAILURE_MESSAGE = '提交失败，请稍后重试';
const SERVICE_UNAVAILABLE_MESSAGE = '服务暂不可用，请稍后重试';
const PENDING_MESSAGE = '投稿正在处理中，请勿重复提交，请稍后重试';
const REPO_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const RECORD_TTL_MS = 7 * 86400000;
const MAX_TX_ATTEMPTS = 10;
const LEGACY_OPENID_SALT = 'arkmap-local-salt';
const DEFAULT_GITHUB_REPO = 'shendeguize/arkmap';
const MSG_SEC_CHECK_VERSION = 2;
// 3：论坛类公开投稿场景。
const MSG_SEC_CHECK_SCENE = 3;
const MSG_SEC_CHECK_MAX_CONTENT_LENGTH = 2500;
const MSG_SEC_CHECK_RISK_CODE = 87014;
// 日志只允许输出固定白名单内的数字错误码，禁止记录原始错误消息、响应或投稿内容。
const LOGGABLE_SECURITY_ERROR_CODES = new Set([
  -1, 40001, 40003, 40013, 40014, 40164, 41001, 41002, 42001, 45009, 45011, 47001, 48001,
  61007, 87014,
]);

class UserFacingError extends Error {}
// 明确确定请求未发送到 GitHub（如配置缺失、429 重试耗尽），可安全释放预占。
class DefinitelyUnsentError extends Error {}

function readErrorCode(value) {
  if (!value || typeof value !== 'object') return undefined;
  if (value.errCode !== undefined && value.errCode !== null) return value.errCode;
  if (value.errcode !== undefined && value.errcode !== null) return value.errcode;
  return undefined;
}

function normalizeErrorCode(value) {
  if (typeof value === 'number' && Number.isInteger(value)) return value;
  if (typeof value === 'string' && /^-?\d+$/.test(value.trim())) {
    const code = Number(value.trim());
    if (Number.isSafeInteger(code)) return code;
  }
  return null;
}

function safeLogErrorCode(value) {
  const code = normalizeErrorCode(value);
  return code !== null && LOGGABLE_SECURITY_ERROR_CODES.has(code) ? code : null;
}

function createSecurityError(message, rawCode) {
  const err = new UserFacingError(message);
  const logCode = safeLogErrorCode(rawCode);
  if (logCode !== null) err.logCode = logCode;
  return err;
}

function isTransactionConflict(err) {
  const code = String((err && (err.errCode !== undefined ? err.errCode : err.code)) || '');
  const message = String((err && (err.errMsg || err.message)) || '');
  return (
    code === 'DATABASE_TRANSACTION_CONFLICT' ||
    /transaction conflict/i.test(message)
  );
}

function createHandler(deps) {
  const {
    cloud,
    db,
    httpsRequest,
    openapi,
    runtimeError = false,
    logger = console,
    env = process.env,
    now = () => new Date(),
    sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    dbMode = 'wx',
  } = deps;
  // V2 模式下内容安全检测使用独立微信实例的 openapi；V1 保持 cloud.openapi。
  const securityOpenapi = openapi || (cloud && cloud.openapi);

  // 同一云函数实例内按用户串行执行，避免并发请求绕过限流/幂等检查。
  // 跨实例并发依赖 reservation 的数据库事务原子预占。
  const locks = new Map();
  async function withUserLock(key, fn) {
    const previous = locks.get(key) || Promise.resolve();
    let release;
    const current = new Promise((resolve) => {
      release = resolve;
    });
    const next = previous.then(() => current);
    locks.set(key, next);
    await previous;
    try {
      return await fn();
    } finally {
      release();
      if (locks.get(key) === next) locks.delete(key);
    }
  }

  async function withTxRetry(fn) {
    let lastErr;
    for (let attempt = 0; attempt < MAX_TX_ATTEMPTS; attempt++) {
      try {
        return await fn();
      } catch (err) {
        if (!isTransactionConflict(err) || attempt === MAX_TX_ATTEMPTS - 1) throw err;
        lastErr = err;
        await sleep(10 * (attempt + 1));
      }
    }
    throw lastErr;
  }

  function resolveOpenIdSalt() {
    const salt = env.OPENID_HASH_SALT;
    if (typeof salt !== 'string' || !salt.trim() || salt.trim() === LEGACY_OPENID_SALT) {
      throw new DefinitelyUnsentError('未配置有效的 OPENID_HASH_SALT');
    }
    return salt;
  }

  function resolveGitHubToken() {
    const token = env.GITHUB_ISSUE_TOKEN;
    if (typeof token !== 'string' || !token.trim()) {
      throw new DefinitelyUnsentError('未配置 GITHUB_ISSUE_TOKEN');
    }
    return token;
  }

  function resolveGitHubRepo() {
    const repo = env.GITHUB_REPO === undefined ? DEFAULT_GITHUB_REPO : env.GITHUB_REPO;
    if (typeof repo !== 'string' || !repo.trim() || !REPO_RE.test(repo)) {
      throw new DefinitelyUnsentError('GITHUB_REPO 配置不合法');
    }
    return repo;
  }

  async function checkContentSecurity(text, openid) {
    const payload = {
      content: String(text || '').slice(0, MSG_SEC_CHECK_MAX_CONTENT_LENGTH),
      version: MSG_SEC_CHECK_VERSION,
      scene: MSG_SEC_CHECK_SCENE,
    };
    if (openid) payload.openid = openid;
    let res;
    try {
      res = await securityOpenapi.security.msgSecCheck(payload);
    } catch (err) {
      const rawCode = readErrorCode(err);
      const code = normalizeErrorCode(rawCode);
      if (code === MSG_SEC_CHECK_RISK_CODE) {
        throw createSecurityError('内容安全检测未通过', rawCode);
      }
      throw createSecurityError('内容安全检测暂不可用，请稍后重试', rawCode);
    }
    const rawCode = readErrorCode(res);
    const code = normalizeErrorCode(rawCode);
    const result =
      res && typeof res === 'object' && res.result && typeof res.result === 'object'
        ? res.result
        : null;
    const suggest = result ? result.suggest : undefined;
    if (code === MSG_SEC_CHECK_RISK_CODE || suggest === 'risky' || suggest === 'review') {
      throw createSecurityError('内容安全检测未通过', rawCode);
    }
    if (!res || code !== 0 || !result) {
      throw createSecurityError('内容安全检测暂不可用，请稍后重试', rawCode);
    }
    // v2 严格要求 pass；其他或缺失的 suggest 一律 fail-closed。
    if (suggest !== 'pass') {
      throw createSecurityError('内容安全检测暂不可用，请稍后重试', rawCode);
    }
  }

  async function createGitHubIssue(e) {
    const token = resolveGitHubToken();
    const repo = resolveGitHubRepo();
    const payload = JSON.stringify({
      title: lib.buildIssueTitle(e),
      body: lib.buildIssueBody(e),
      labels: lib.buildIssueLabels(e),
    });
    let lastStatus = null;
    for (let attempt = 0; attempt < 2; attempt++) {
      const res = await httpsRequest(
        'POST',
        `https://api.github.com/repos/${repo}/issues`,
        {
          Authorization: `Bearer ${token}`,
          Accept: 'application/vnd.github+json',
          'X-GitHub-Api-Version': '2022-11-28',
          'User-Agent': 'arkmap-cloudfunction',
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(payload),
        },
        payload
      );
      lastStatus = res.status;
      if (res.status >= 200 && res.status < 300) {
        let issue;
        try {
          issue = JSON.parse(res.body);
        } catch (err) {
          throw new Error('GitHub API 返回格式异常');
        }
        if (!issue || !issue.number || !issue.html_url) {
          throw new Error('GitHub API 返回缺少 Issue 信息');
        }
        return { issue_number: issue.number, issue_url: issue.html_url };
      }
      // 仅 429（明确未创建）允许重试；5xx/超时可能已创建，重试会产生重复 Issue。
      if (res.status !== 429 || attempt === 1) break;
      await sleep(300);
    }
    if (lastStatus === 429) {
      throw new DefinitelyUnsentError(`创建 GitHub Issue 失败（${lastStatus}）`);
    }
    throw new Error(`创建 GitHub Issue 失败（${lastStatus}）`);
  }

  async function handleSubmission(event) {
    const wxContext = cloud.getWXContext() || {};
    const openid = wxContext.OPENID;
    if (!openid) return { ok: false, code: 'NO_IDENTITY', message: '无法获取调用身份' };
    // 配置缺失/误配必须在任何内容上送、数据库预占与公开 Issue 之前安全失败。
    const openidHash = lib.hashOpenId(openid, resolveOpenIdSalt());
    resolveGitHubToken();
    resolveGitHubRepo();

    return withUserLock(`openid:${openidHash}`, async () => {
      await checkContentSecurity(
        [event.name, event.mall, event.floor, event.address, event.notes].filter(Boolean).join('\n'),
        openid
      );

      const day = lib.todayString(now());
      const requestKey = `${openidHash}:${event.requestId}`;
      const expireAt = new Date(now().getTime() + RECORD_TTL_MS);
      let reserved;
      try {
        reserved = await withTxRetry(() =>
          reservation.reserve(db, {
            userKey: openidHash,
            requestKey,
            day,
            limit: DAILY_LIMIT,
            expireAt,
            dbMode,
          })
        );
      } catch (err) {
        throw new UserFacingError(SERVICE_UNAVAILABLE_MESSAGE);
      }
      if (reserved.state === 'done') {
        return { ...reserved.result, duplicate: true };
      }
      if (reserved.state === 'pending') {
        return { ok: false, code: 'PENDING', message: PENDING_MESSAGE };
      }
      if (reserved.state === 'limited') {
        return {
          ok: false,
          code: 'RATE_LIMITED',
          message: '今天提交次数已达上限，明天再来吧。',
        };
      }

      let created;
      try {
        created = await createGitHubIssue(event);
      } catch (err) {
        if (err instanceof DefinitelyUnsentError) {
          try {
            await withTxRetry(() =>
              reservation.release(db, { userKey: openidHash, requestKey, day, dbMode })
            );
          } catch (releaseErr) {
            // 释放失败保持 pending，避免重复发布
          }
        }
        throw err;
      }
      const result = {
        ok: true,
        issue_number: created.issue_number,
        issue_url: created.issue_url,
        message: '线索已进入社区协作台，将在自动检查后等待有权限的协作者顺手确认。',
      };
      let finished;
      try {
        finished = await withTxRetry(() =>
          reservation.finish(db, { userKey: openidHash, requestKey, result, dbMode })
        );
      } catch (err) {
        throw new UserFacingError(SERVICE_UNAVAILABLE_MESSAGE);
      }
      return finished.result || result;
    });
  }

  async function main(event) {
    try {
      // V2 配置不完整或初始化失败时 fail-closed，不访问数据库/内容安全/GitHub。
      if (runtimeError) throw new DefinitelyUnsentError('云函数运行配置不可用');
      const errors = lib.validateInput(event, now());
      if (errors.length > 0) {
        return { ok: false, code: 'VALIDATION_FAILED', message: errors.join('；') };
      }
      return await handleSubmission(event);
    } catch (err) {
      if (env.ARKMAP_SILENT_ERRORS !== '1') {
        let category = 'internal';
        if (err instanceof UserFacingError) category = 'user_facing';
        else if (err instanceof DefinitelyUnsentError) category = 'unsent';
        const logCode = safeLogErrorCode(err && err.logCode);
        logger.error(
          `submitStoreIssue failure: ${category}${logCode === null ? '' : ` code=${logCode}`}`
        );
      }
      const isUserFacing = err instanceof UserFacingError;
      return {
        ok: false,
        code: 'INTERNAL_ERROR',
        message: isUserFacing && err.message ? err.message : GENERIC_FAILURE_MESSAGE,
      };
    }
  }

  return { main };
}

module.exports = { createHandler, DAILY_LIMIT };
