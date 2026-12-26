#!/usr/bin/env node
/**
 * 把 scripts/lib/constants.mjs 中的标签定义同步到 GitHub 仓库。
 * 用法：GITHUB_TOKEN=... node scripts/sync-labels.mjs --repo shendeguize/arkmap
 */
import { execFileSync } from 'node:child_process';
import { LABEL_DEFS } from './lib/constants.mjs';

function parseArgs(argv) {
  const args = { dryRun: false, repo: process.env.GITHUB_REPOSITORY };
  for (let i = 2; i < argv.length; i++) {
    if (argv[i] === '--dry-run') args.dryRun = true;
    else if (argv[i] === '--repo') args.repo = argv[++i];
  }
  return args;
}

async function main() {
  const args = parseArgs(process.argv);
  if (!args.repo) throw new Error('请通过 --repo 或 GITHUB_REPOSITORY 指定仓库');
  let token = process.env.GITHUB_TOKEN || process.env.GH_TOKEN;
  if (!token) {
    try {
      token = execFileSync('gh', ['auth', 'token'], { encoding: 'utf8' }).trim();
    } catch {
      throw new Error('没有 GITHUB_TOKEN/GH_TOKEN，且 gh auth token 不可用');
    }
  }
  let created = 0;
  let updated = 0;
  for (const label of LABEL_DEFS) {
    if (args.dryRun) {
      console.log(`[dry-run] ${label.name} (${label.color}) ${label.description}`);
      continue;
    }
    const res = await fetch(
      `https://api.github.com/repos/${args.repo}/labels/${encodeURIComponent(label.name)}`,
      {
        method: 'PATCH',
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: 'application/vnd.github+json',
          'X-GitHub-Api-Version': '2022-11-28',
          'User-Agent': 'arkmap-bot',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ new_name: label.name, color: label.color, description: label.description }),
      }
    );
    if (res.ok) {
      updated++;
      continue;
    }
    if (res.status === 404) {
      const create = await fetch(`https://api.github.com/repos/${args.repo}/labels`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: 'application/vnd.github+json',
          'X-GitHub-Api-Version': '2022-11-28',
          'User-Agent': 'arkmap-bot',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(label),
      });
      if (!create.ok) {
        throw new Error(`create label ${label.name} failed: ${create.status} ${await create.text()}`);
      }
      created++;
      continue;
    }
    throw new Error(`sync label ${label.name} failed: ${res.status} ${await res.text()}`);
  }
  console.log(`labels synced: created=${created} updated=${updated} total=${LABEL_DEFS.length}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
