#!/usr/bin/env node
/**
 * 长期未处理的社区投稿 Issue 自动归档。
 * 归档不等于拒绝；以后有新来源可以重新打开。
 */
const ARCHIVE_LABELS = ['status/community-reported', 'status/ready'];
const MAX_PER_RUN = 20;

function parseArgs(argv) {
  const args = { apply: false, days: Number(process.env.ARKMAP_ARCHIVE_DAYS || 180) };
  for (let i = 2; i < argv.length; i++) {
    if (argv[i] === '--apply') args.apply = true;
    else if (argv[i] === '--days') args.days = Number(argv[++i]);
    else if (argv[i] === '--repo') args.repo = argv[++i];
  }
  return args;
}

async function githubRequest(method, path, body) {
  const token = process.env.GITHUB_TOKEN;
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

async function main() {
  const args = parseArgs(process.argv);
  const repo = args.repo || process.env.GITHUB_REPOSITORY;
  if (!process.env.GITHUB_TOKEN || !repo) {
    console.log('skip: GITHUB_TOKEN or repo not configured');
    return;
  }
  const cutoff = Date.now() - args.days * 86400000;
  const found = new Map();
  for (const label of ARCHIVE_LABELS) {
    const issues = await githubRequest(
      'GET',
      `/repos/${repo}/issues?state=open&per_page=100&labels=${encodeURIComponent(label)}`
    );
    for (const issue of issues) {
      if (issue.pull_request) continue;
      if (new Date(issue.updated_at).getTime() < cutoff) found.set(issue.number, issue);
    }
  }
  const targets = [...found.values()].slice(0, MAX_PER_RUN);
  for (const issue of targets) {
    const body =
      `这条投稿已经 ${args.days} 天没有新信息，自动归档；归档不等于拒绝。以后有新来源时可以直接重新打开或重新投稿。\n\n> 协作完全自愿：没有城市责任、处理时限和贡献 KPI。`;
    if (args.apply) {
      await githubRequest('POST', `/repos/${repo}/issues/${issue.number}/comments`, { body });
      await githubRequest('PATCH', `/repos/${repo}/issues/${issue.number}`, {
        state: 'closed',
        state_reason: 'not_planned',
      });
    }
    console.log(`${args.apply ? 'archived' : 'would archive'} #${issue.number} ${issue.title}`);
  }
  console.log(`archive ${args.apply ? 'applied' : 'dry-run'}: ${targets.length} issue(s)`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
