const lib = require('./lib.js');

const DAILY_LIMIT = 5;

function createHandler(deps) {
  const {
    cloud,
    db,
    httpsRequest,
    env = process.env,
    now = () => new Date(),
    sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  } = deps;

  async function checkContentSecurity(text) {
    if (env.ARKMAP_SKIP_SECURITY === '1') return;
    try {
      const res = await cloud.openapi.security.msgSecCheck({ content: String(text || '').slice(0, 2500) });
      if (res && res.errCode === 87014) throw new Error('内容安全检测未通过');
      if (res && res.result && res.result.suggest === 'risky') throw new Error('内容安全检测未通过');
    } catch (err) {
      if (String(err.message || '').includes('内容安全检测未通过')) throw err;
      throw new Error('内容安全检测暂不可用，请稍后重试');
    }
  }

  async function checkRateLimit(openidHash, requestId) {
    const today = lib.todayString(now());
    const dailyId = `daily_${openidHash.slice(0, 24)}_${today}`;
    const reqId = `req_${requestId}`;
    const collection = db.collection('submission_limits');
    try {
      const existingReq = await collection.doc(reqId).get();
      if (existingReq && existingReq.data && existingReq.data.result) {
        return { duplicate: true, result: existingReq.data.result };
      }
    } catch (err) {
      // 文档不存在是正常情况
    }
    try {
      const daily = await collection.doc(dailyId).get();
      const count = (daily && daily.data && daily.data.count) || 0;
      if (count >= DAILY_LIMIT) return { limited: true };
    } catch (err) {
      // 首次提交
    }
    return { duplicate: false, dailyId, reqId, collection };
  }

  async function incrementDaily(collection, dailyId) {
    const expireAt = new Date(now().getTime() + 7 * 86400000);
    try {
      const current = await collection.doc(dailyId).get();
      const count = ((current && current.data && current.data.count) || 0) + 1;
      await collection.doc(dailyId).set({ data: { count, updatedAt: now(), expireAt } });
    } catch (err) {
      await collection.doc(dailyId).set({ data: { count: 1, updatedAt: now(), expireAt } });
    }
  }

  async function createGitHubIssue(e) {
    const token = env.GITHUB_ISSUE_TOKEN;
    const repo = env.GITHUB_REPO || 'shendeguize/arkmap';
    if (!token) throw new Error('未配置 GITHUB_ISSUE_TOKEN');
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
        const issue = JSON.parse(res.body);
        return { issue_number: issue.number, issue_url: issue.html_url };
      }
      if (![429, 500, 502, 503, 504].includes(res.status) || attempt === 1) break;
      await sleep(300);
    }
    throw new Error(`创建 GitHub Issue 失败（${lastStatus}）`);
  }

  async function main(event) {
    try {
      const errors = lib.validateInput(event, now());
      if (errors.length > 0) {
        return { ok: false, code: 'VALIDATION_FAILED', message: errors.join('；') };
      }
      const wxContext = cloud.getWXContext();
      const openid = wxContext.OPENID;
      if (!openid) return { ok: false, code: 'NO_IDENTITY', message: '无法获取调用身份' };
      const openidHash = lib.hashOpenId(openid, env.OPENID_HASH_SALT || 'arkmap-local-salt');

      const rate = await checkRateLimit(openidHash, event.requestId);
      if (rate.duplicate) return { ok: true, ...rate.result, duplicate: true };
      if (rate.limited) {
        return {
          ok: false,
          code: 'RATE_LIMITED',
          message: '今天提交次数已达上限，明天再来吧；也可以直接在 GitHub 提交 Issue。',
        };
      }

      await checkContentSecurity(
        [event.name, event.mall, event.floor, event.address, event.notes].filter(Boolean).join('\n')
      );
      const created = await createGitHubIssue(event);
      const result = {
        ok: true,
        issue_number: created.issue_number,
        issue_url: created.issue_url,
        message: '线索已进入社区协作台，将在自动检查后等待有权限的协作者顺手确认。',
      };
      await incrementDaily(rate.collection, rate.dailyId);
      try {
        await rate.collection.doc(rate.reqId).set({
          data: {
            result,
            updatedAt: now(),
            expireAt: new Date(now().getTime() + 7 * 86400000),
          },
        });
      } catch (err) {
        // 幂等记录写入失败不影响已创建的 Issue
      }
      return result;
    } catch (err) {
      if (env.ARKMAP_SILENT_ERRORS !== '1') console.error(err);
      return {
        ok: false,
        code: 'INTERNAL_ERROR',
        message: (err && err.message) || '提交失败，请稍后重试',
      };
    }
  }

  return { main };
}

module.exports = { createHandler, DAILY_LIMIT };
