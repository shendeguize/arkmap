#!/usr/bin/env node
import fs from 'node:fs';
import { loadData, writeJson } from './lib/io.mjs';
import { validateSubmission } from './lib/validate.mjs';
import {
  issueToSubmission,
  computeIssueLabels,
  buildIssueComment,
  typeFromLabels,
} from './lib/issue.mjs';

function parseArgs(argv) {
  const args = { event: process.env.GITHUB_EVENT_PATH, dryRun: false };
  for (let i = 2; i < argv.length; i++) {
    if (argv[i] === '--event') args.event = argv[++i];
    else if (argv[i] === '--dry-run') args.dryRun = true;
  }
  return args;
}

async function githubRequest(method, path, body) {
  const token = process.env.GITHUB_TOKEN;
  if (!token) return null;
  const res = await fetch(`https://api.github.com${path}`, {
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
  const data = loadData();

  // 批准/发布后正文被修改：撤销确认状态，重新进入社区反馈。
  if (
    event.action === 'edited' &&
    (labels.includes('status/reviewed') || labels.includes('status/published'))
  ) {
    const comment =
      '⚠️ 这条投稿在确认/发布后正文被修改，已撤销 `status/reviewed` / `status/published`，请重新核对后由有权限的协作者再次添加 `status/reviewed`。';
    const result = {
      action: 'revoke-confirmation',
      issue: issue.number,
      comment,
      add_labels: ['status/community-reported'],
      remove_labels: ['status/reviewed', 'status/published'],
    };
    writeJson('issue-result.json', result);
    if (!args.dryRun && repo) {
      for (const name of result.remove_labels) {
        await githubRequest('DELETE', `/repos/${repo}/issues/${issue.number}/labels/${encodeURIComponent(name)}`).catch(() => {});
      }
      await githubRequest('POST', `/repos/${repo}/issues/${issue.number}/labels`, {
        labels: result.add_labels,
      });
      await githubRequest('POST', `/repos/${repo}/issues/${issue.number}/comments`, {
        body: comment,
      });
    }
    console.log(JSON.stringify(result, null, 2));
    return;
  }

  const { submission, resolvedType } = issueToSubmission(issue);
  const validation = validateSubmission(submission, data, {
    now: process.env.ARKMAP_NOW ? new Date(process.env.ARKMAP_NOW) : new Date(),
  });
  const labelPlan = computeIssueLabels(submission, validation, labels);
  const comment = buildIssueComment(submission, validation);
  const result = {
    action: event.action,
    issue: issue.number,
    type: resolvedType,
    valid: validation.valid,
    errors: validation.errors,
    warnings: validation.warnings,
    duplicate_candidates: validation.duplicateCandidates,
    add_labels: labelPlan.add,
    remove_labels: labelPlan.remove,
    comment,
  };
  writeJson('issue-result.json', result);

  if (process.env.GITHUB_OUTPUT) {
    const lines = [
      `valid=${validation.valid}`,
      `type=${resolvedType}`,
      `add_labels=${labelPlan.add.join(',')}`,
      `remove_labels=${labelPlan.remove.join(',')}`,
    ];
    fs.appendFileSync(process.env.GITHUB_OUTPUT, lines.join('\n') + '\n');
  }

  if (!args.dryRun && repo) {
    for (const name of labelPlan.remove) {
      await githubRequest('DELETE', `/repos/${repo}/issues/${issue.number}/labels/${encodeURIComponent(name)}`).catch(() => {});
    }
    await githubRequest('POST', `/repos/${repo}/issues/${issue.number}/labels`, {
      labels: labelPlan.add,
    });
    await githubRequest('POST', `/repos/${repo}/issues/${issue.number}/comments`, {
      body: comment,
    });
  }

  console.log(JSON.stringify(result, null, 2));
  if (!validation.valid) process.exitCode = 0; // 校验失败由评论/标签提示，不让工作流失败
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
