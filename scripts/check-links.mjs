#!/usr/bin/env node
/**
 * 可选：检查公开来源链接可访问性，并生成报告。
 * 网络失败不会让工作流失败，只标记 unreachable。
 * 小红书/微信公众号链接仅人工核验，不发起网络请求，标记 manual_review。
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PATHS } from './lib/constants.mjs';
import { loadData, writeJson } from './lib/io.mjs';

const MANUAL_REVIEW_HOST_SUFFIXES = ['xiaohongshu.com', 'xhslink.com', 'weixin.qq.com'];

export function isManualReviewHost(hostname) {
  const host = String(hostname || '').trim().toLowerCase().replace(/\.$/, '');
  if (!host) return false;
  return MANUAL_REVIEW_HOST_SUFFIXES.some((suffix) => host === suffix || host.endsWith('.' + suffix));
}

export function isManualReviewUrl(raw) {
  try {
    return isManualReviewHost(new URL(String(raw).trim()).hostname);
  } catch {
    return false;
  }
}

function parseArgs(argv) {
  const args = { apply: false, timeout: 8000 };
  for (let i = 2; i < argv.length; i++) {
    if (argv[i] === '--apply') args.apply = true;
    else if (argv[i] === '--timeout') args.timeout = Number(argv[++i]);
  }
  return args;
}

export async function check(url, timeout, fetchImpl = globalThis.fetch) {
  if (isManualReviewUrl(url)) {
    return {
      url,
      ok: false,
      blocked: false,
      manual_review: true,
      status: null,
      error: 'manual_review_required',
      ms: 0,
    };
  }
  const started = Date.now();
  try {
    const res = await fetchImpl(url, {
      method: 'GET',
      redirect: 'follow',
      signal: AbortSignal.timeout(timeout),
      headers: { 'User-Agent': 'arkmap-link-check/0.1' },
    });
    return {
      url,
      ok: res.ok,
      blocked: [401, 403, 429].includes(res.status),
      manual_review: false,
      status: res.status,
      ms: Date.now() - started,
    };
  } catch (err) {
    return {
      url,
      ok: false,
      blocked: false,
      manual_review: false,
      status: null,
      error: String(err.message || err),
      ms: Date.now() - started,
    };
  }
}

export function buildLinkReport(results, generatedAt = new Date().toISOString()) {
  const sorted = [...results].sort((a, b) => a.url.localeCompare(b.url));
  return {
    generated_at: generatedAt,
    total: sorted.length,
    ok: sorted.filter((r) => r.ok).length,
    blocked: sorted.filter((r) => r.blocked),
    manual_review: sorted.filter((r) => r.manual_review),
    unreachable: sorted.filter((r) => !r.ok && !r.blocked && !r.manual_review),
    results: sorted,
  };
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
  const report = buildLinkReport(results);
  if (args.apply) writeJson(path.join(PATHS.data, 'manifest/link-report.json'), report);
  console.log(
    `link check: total=${report.total} ok=${report.ok} blocked=${report.blocked.length} manual=${report.manual_review.length} unreachable=${report.unreachable.length}`
  );
  for (const r of report.blocked.slice(0, 20)) {
    console.log(`  - blocked ${r.url} (${r.status})`);
  }
  for (const r of report.manual_review.slice(0, 20)) {
    console.log(`  - manual review ${r.url} (${r.error})`);
  }
  for (const r of report.unreachable.slice(0, 20)) {
    console.log(`  - ${r.url} (${r.status || r.error})`);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
