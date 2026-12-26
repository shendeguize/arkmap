#!/usr/bin/env node
/**
 * 可选：检查公开来源链接可访问性，并生成报告。
 * 网络失败不会让工作流失败，只标记 unreachable。
 */
import path from 'node:path';
import { PATHS } from './lib/constants.mjs';
import { loadData, writeJson } from './lib/io.mjs';

function parseArgs(argv) {
  const args = { apply: false, timeout: 8000 };
  for (let i = 2; i < argv.length; i++) {
    if (argv[i] === '--apply') args.apply = true;
    else if (argv[i] === '--timeout') args.timeout = Number(argv[++i]);
  }
  return args;
}

async function check(url, timeout) {
  const started = Date.now();
  try {
    const res = await fetch(url, {
      method: 'GET',
      redirect: 'follow',
      signal: AbortSignal.timeout(timeout),
      headers: { 'User-Agent': 'arkmap-link-check/0.1' },
    });
    return {
      url,
      ok: res.ok,
      blocked: [401, 403, 429].includes(res.status),
      status: res.status,
      ms: Date.now() - started,
    };
  } catch (err) {
    return {
      url,
      ok: false,
      blocked: false,
      status: null,
      error: String(err.message || err),
      ms: Date.now() - started,
    };
  }
}

async function main() {
  const args = parseArgs(process.argv);
  const data = loadData();
  const urls = new Set();
  for (const item of [...data.stores, ...data.boxes]) {
    for (const source of item.sources || []) urls.add(source.url);
  }
  for (const obs of data.observations) urls.add(obs.source_url);
  const list = [...urls];
  const results = [];
  const concurrency = 5;
  let index = 0;
  async function worker() {
    while (index < list.length) {
      const current = list[index++];
      results.push(await check(current, args.timeout));
    }
  }
  await Promise.all(Array.from({ length: concurrency }, worker));
  results.sort((a, b) => a.url.localeCompare(b.url));
  const report = {
    generated_at: new Date().toISOString(),
    total: results.length,
    ok: results.filter((r) => r.ok).length,
    blocked: results.filter((r) => r.blocked),
    unreachable: results.filter((r) => !r.ok && !r.blocked),
    results,
  };
  if (args.apply) writeJson(path.join(PATHS.data, 'manifest/link-report.json'), report);
  console.log(
    `link check: total=${report.total} ok=${report.ok} blocked=${report.blocked.length} unreachable=${report.unreachable.length}`
  );
  for (const r of report.blocked.slice(0, 20)) {
    console.log(`  - blocked ${r.url} (${r.status})`);
  }
  for (const r of report.unreachable.slice(0, 20)) {
    console.log(`  - ${r.url} (${r.status || r.error})`);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
