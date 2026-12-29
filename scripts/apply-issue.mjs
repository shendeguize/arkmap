#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { loadData, writeJson } from './lib/io.mjs';
import { validateSubmission, todayString } from './lib/validate.mjs';
import { issueToSubmission, computeIssueLabels } from './lib/issue.mjs';
import { applySubmissionToData, countPublishedOnDay } from './lib/apply.mjs';

const DAILY_PUBLISH_LIMIT = 20;

function parseArgs(argv) {
  const args = { event: process.env.GITHUB_EVENT_PATH, dryRun: true, noPush: false };
  for (let i = 2; i < argv.length; i++) {
    if (argv[i] === '--event') args.event = argv[++i];
    else if (argv[i] === '--apply') args.dryRun = false;
    else if (argv[i] === '--dry-run') args.dryRun = true;
    else if (argv[i] === '--no-push') args.noPush = true;
  }
  return args;
}

function githubApiBaseUrl() {
  const raw = String(process.env.GITHUB_API_URL || '').trim();
  if (!raw) return 'https://api.github.com';
  try {
    const u = new URL(raw);
    if (!['http:', 'https:'].includes(u.protocol)) return 'https://api.github.com';
    if (u.username || u.password || u.search || u.hash) return 'https://api.github.com';
    const host = String(u.hostname || '').toLowerCase();
    if (!['127.0.0.1', 'localhost', '::1', '[::1]'].includes(host)) return 'https://api.github.com';
    return raw.replace(/\/+$/, '');
  } catch (err) {
    return 'https://api.github.com';
  }
}

async function githubRequest(method, path, body) {
  const token = process.env.GITHUB_TOKEN;
  if (!token) return null;
  const apiBase = githubApiBaseUrl();
  const res = await fetch(`${apiBase}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': 'arkmap-bot',
      ...(body ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!res.ok) {
    const text = await res.text();
    throw new Error(`GitHub API ${method} ${path} failed: ${res.status} ${text.slice(0, 300)}`);
  }
  return res.status === 204 ? null : res.json();
}

function issueLabelNames(issue) {
  return (issue.labels || []).map((l) => (typeof l === 'string' ? l : l.name));
}

function isClosedIssueState(state) {
  const normalized = String(state || '').trim().toLowerCase();
  return normalized === 'closed' || normalized === 'completed' || normalized === 'not_planned';
}

async function comment(repo, number, body) {
  if (!repo || !process.env.GITHUB_TOKEN) return;
  await githubRequest('POST', `/repos/${repo}/issues/${number}/comments`, { body });
}

async function replaceStatus(repo, number, current, next) {
  if (!repo || !process.env.GITHUB_TOKEN) return;
  for (const name of current) {
    await githubRequest(
      'DELETE',
      `/repos/${repo}/issues/${number}/labels/${encodeURIComponent(name)}`
    ).catch(() => {});
  }
  if (next && next.length) {
    await githubRequest('POST', `/repos/${repo}/issues/${number}/labels`, { labels: next });
  }
}

function git(...args) {
  return execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

async function main() {
  const args = parseArgs(process.argv);
  if (!args.event || !fs.existsSync(args.event)) {
    throw new Error('缺少 GitHub event 文件；请通过 --event 或 GITHUB_EVENT_PATH 提供');
  }
  const event = JSON.parse(fs.readFileSync(args.event, 'utf8'));
  const issue = event.issue;
  if (!issue) throw new Error('event 中缺少 issue');
  const repo = event.repository?.full_name || process.env.GITHUB_REPOSITORY;
  const labels = issueLabelNames(issue);
  const labelName = event.label?.name;
  const reviewer = event.sender?.login || 'unknown';

  if (labelName && labelName !== 'status/reviewed') {
    console.log(`skip: label ${labelName} is not status/reviewed`);
    return;
  }
  if (!labels.includes('status/reviewed') && labelName !== 'status/reviewed') {
    console.log('skip: issue has no status/reviewed label');
    return;
  }

  const data = loadData();
  const today = todayString(new Date());
  const now = new Date().toISOString();

  // 幂等：已发布过或数据中已记录该 Issue
  const alreadyPublished = [...data.stores, ...data.observations].some(
    (record) => record.review?.source_issue === issue.number
  );
  if (alreadyPublished || labels.includes('status/published')) {
    await comment(repo, issue.number, 'ℹ️ 这条 Issue 已经发布过，Actions 不会重复写入数据。');
    await replaceStatus(repo, issue.number, ['status/reviewed', 'status/ready', 'status/community-reported'], [
      'status/published',
    ]);
    if (repo && process.env.GITHUB_TOKEN && issue.state === 'open') {
      await githubRequest('PATCH', `/repos/${repo}/issues/${issue.number}`, {
        state: 'closed',
        state_reason: 'completed',
      });
    }
    console.log(`already published: issue #${issue.number}`);
    return;
  }

  if (isClosedIssueState(issue.state)) {
    console.log(`skip: issue is closed`);
    return;
  }
  if (repo && process.env.GITHUB_TOKEN) {
    let latest;
    try {
      latest = await githubRequest('GET', `/repos/${repo}/issues/${issue.number}`);
    } catch (err) {
      console.log(`skip: 无法确认最新 Issue 状态 (${String(err && err.message || err).slice(0, 120)})`);
      return;
    }
    if (!latest || isClosedIssueState(latest.state)) {
      console.log(`skip: issue is closed`);
      return;
    }
  }

  // 权限检查：Triage 及以上（所有者/写权限/维护/管理员/Triage）
  if (!args.dryRun && repo && process.env.GITHUB_TOKEN) {
    const perm = await githubRequest(
      'GET',
      `/repos/${repo}/collaborators/${encodeURIComponent(reviewer)}/permission`
    );
    const permission = perm?.permission || 'none';
    if (!['admin', 'maintain', 'write', 'triage'].includes(permission)) {
      await comment(
        repo,
        issue.number,
        `⛔ @${reviewer} 没有 Triage 及以上权限，不能添加确认标签。审核权限只是能力，不是职责；如你是普通贡献者，可以补充来源或评论说明。`
      );
      await replaceStatus(repo, issue.number, ['status/reviewed'], ['status/ready']);
      console.log(`permission denied for @${reviewer}: ${permission}`);
      return;
    }
  }

  // 每日自动发布上限（按上海自然日统计，时间戳保持绝对时间）
  const publishedToday = countPublishedOnDay(data, today);
  if (publishedToday >= DAILY_PUBLISH_LIMIT) {
    await comment(
      repo,
      issue.number,
      `⏸️ 今日自动发布已达到上限（${DAILY_PUBLISH_LIMIT} 条），这条投稿会在后续继续处理；可先保留 status/reviewed 或由维护者手动发布。`
    );
    console.log(`daily limit reached: ${publishedToday}`);
    return;
  }

  const { submission, resolvedType } = issueToSubmission(issue);
  const validation = validateSubmission(submission, data, { now: new Date(now) });
  if (!validation.valid) {
    const labelPlan = computeIssueLabels(submission, validation);
    await comment(
      repo,
      issue.number,
      `❌ 自动发布前校验失败，已撤销确认状态：\n\n${validation.errors.map((e) => `- ${e}`).join('\n')}\n\n请修正后由有权限的协作者重新添加 \`status/reviewed\`。`
    );
    await replaceStatus(
      repo,
      issue.number,
      ['status/reviewed'],
      [...new Set(['status/community-reported', ...labelPlan.add])]
    );
    console.log('validation failed:', validation.errors);
    return;
  }

  const applied = applySubmissionToData(submission, data, {
    issue,
    reviewer,
    today,
    now,
  });
  if (!applied.ok) {
    await comment(repo, issue.number, `❌ 自动入库失败：${applied.error}`);
    await replaceStatus(repo, issue.number, ['status/reviewed'], ['status/ready']);
    console.log('apply failed:', applied.error);
    return;
  }

  if (args.dryRun) {
    console.log(
      JSON.stringify(
        {
          dry_run: true,
          issue: issue.number,
          reviewer,
          type: resolvedType,
          recordType: applied.recordType,
          recordId: applied.recordId,
          changes: applied.changes.map((c) => c.path),
        },
        null,
        2
      )
    );
    return;
  }

  if (repo && process.env.GITHUB_TOKEN) {
    let latest;
    try {
      latest = await githubRequest('GET', `/repos/${repo}/issues/${issue.number}`);
    } catch (err) {
      console.log(`skip: 写入前无法确认最新 Issue 状态`);
      return;
    }
    if (!latest || isClosedIssueState(latest.state)) {
      console.log(`skip: issue is closed`);
      return;
    }
  }
  for (const change of applied.changes) {
    writeJson(path.resolve(change.path), change.content);
  }
  // 同步刷新 manifest、社区协作台与小程序兜底数据，避免数据与展示不一致。
  execFileSync(process.execPath, ['scripts/build-datasets.mjs'], {
    cwd: path.resolve(process.cwd()),
    stdio: 'inherit',
  });
  git('add', 'data', 'miniprogram/data', 'review/data');
  const commitMessage = `data: publish issue #${issue.number} (${resolvedType})`;
  try {
    git('commit', '-m', commitMessage);
  } catch (err) {
    const msg = String(err.stderr || err.message || '');
    if (!/nothing to commit|no changes added/i.test(msg)) throw err;
  }
  let commitHash = 'unknown';
  try {
    if (!args.noPush) git('push');
    commitHash = git('rev-parse', '--short', 'HEAD');
  } catch (err) {
    await comment(
      repo,
      issue.number,
      `⚠️ 数据已写入但推送失败，需要维护者排查：${String(err.message).slice(0, 300)}`
    );
    throw err;
  }

  await replaceStatus(
    repo,
    issue.number,
    ['status/reviewed', 'status/ready', 'status/community-reported', 'status/corroborated'],
    ['status/published']
  );
  await comment(
    repo,
    issue.number,
    `✅ 已由 @${reviewer} 确认并自动入库。\n\n- 类型：${resolvedType}\n- 记录：\`${applied.recordId}\`\n- 提交：\`${commitHash}\`\n\n数据构建与发布工作流会在本次推送后自动运行；如果后续发现错误，可以重新打开 Issue 或由维护者回滚提交。`
  );
  if (repo && process.env.GITHUB_TOKEN) {
    await githubRequest('PATCH', `/repos/${repo}/issues/${issue.number}`, {
      state: 'closed',
      state_reason: 'completed',
    });
  }
  console.log(`published issue #${issue.number} -> ${applied.recordType} ${applied.recordId} @ ${commitHash}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
