#!/usr/bin/env node
/**
 * 每周门店证据复核报告 CLI（只读）。
 *
 * - 默认本地离线：只读取 data/stores/*.json 与唯一城市契约 data/cities.json，
 *   不发起任何网络请求，不写仓库数据，不建 Issue，不自动修改审核状态，不自动上图；
 * - `--online` 仅在显式开启时访问审核过的官方固定白名单（Animate 官方门店目录/分店页，
 *   翻翻动漫（三月兽）与三丽鸥中国官网固定门店目录页），遵守 robots、串行限速、超时/响应/请求/跳转上限，
 *   跳转不可越界且不得跨规则，失败一律标记“待查”并只提示人工复核（不自动撤店/下架/发布）；
 * - CLI 不接受任意 URL 参数；所有可疑输入（控制字符、超长、未知参数、非法数字）直接拒绝；
 * - 输出为只读 JSON 报告与 Markdown 摘要，供人工复核与 GitHub Step Summary / artifact 使用。
 *
 * 运行：
 *   node scripts/weekly-store-review.mjs
 *   node scripts/weekly-store-review.mjs --json --output /tmp/arkmap-weekly-report.json
 *   node scripts/weekly-store-review.mjs --online --json --output /tmp/arkmap-weekly-report.json
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { collectBaseline } from './lib/weekly-review.mjs';
import { runOnlineChecks } from './lib/weekly-online.mjs';
import { buildReport, renderMarkdown, writeFileSafe } from './lib/weekly-report.mjs';
import { FETCH_LIMITS } from './lib/weekly-fetch.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const DEFAULT_ROOT = path.resolve(HERE, '..');

const MAX_INPUT_LENGTH = 400;
const SAFE_NUMBER_ARG = /^\d{1,6}$/;
const SAFE_DATE_ARG = /^\d{4}-\d{2}-\d{2}$/;
const SAFE_ISO_ARG = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/;

export const CLI_DEFAULTS = Object.freeze({
  online: false,
  json: false,
  output: null,
  summaryOutput: null,
  root: DEFAULT_ROOT,
  now: null,
  today: null,
  maxBranchPages: FETCH_LIMITS.maxBranchPages,
  maxRequests: FETCH_LIMITS.maxRequests,
  timeoutMs: FETCH_LIMITS.timeoutMs,
  minIntervalMs: FETCH_LIMITS.minIntervalMs,
  maxRedirects: FETCH_LIMITS.maxRedirects,
});

function reject(message) {
  const err = new Error(message);
  err.code = 'CLI_INPUT_REJECTED';
  throw err;
}

function safeArgValue(arg, value) {
  if (typeof value !== 'string' || value.length === 0 || value.length > MAX_INPUT_LENGTH) {
    reject(`参数值非法: ${arg}`);
  }
  if (/[\u0000-\u001f\u007f\r\n]/.test(value)) reject(`参数值含控制字符: ${arg}`);
  return value;
}

function safeNumberArg(arg, raw, { min = 0, max = 100000 } = {}) {
  const value = safeArgValue(arg, raw);
  if (!SAFE_NUMBER_ARG.test(value)) reject(`参数须为非负整数: ${arg}`);
  const n = Number(value);
  if (!Number.isSafeInteger(n) || n < min || n > max) reject(`参数超出范围: ${arg}`);
  return n;
}

function safePathArg(arg, raw, root) {
  const value = safeArgValue(arg, raw);
  if (value.includes('\0')) reject(`路径非法: ${arg}`);
  const resolved = path.resolve(value);
  // 只读边界：禁止把报告写入仓库数据目录或 .git。
  const forbidden = [path.join(root, 'data'), path.join(root, '.git')];
  for (const dir of forbidden) {
    if (resolved === dir || resolved.startsWith(dir + path.sep)) {
      reject(`拒绝写入只读目录: ${arg}`);
    }
  }
  return resolved;
}

export function parseArgs(argv, rootForPaths = DEFAULT_ROOT) {
  const args = { ...CLI_DEFAULTS, root: rootForPaths };
  const seen = new Set();
  const setOnce = (name) => {
    if (seen.has(name)) reject(`重复参数: --${name}`);
    seen.add(name);
  };
  for (let i = 2; i < argv.length; i++) {
    const arg = argv[i];
    if (typeof arg !== 'string' || arg.length > MAX_INPUT_LENGTH || /[\u0000-\u001f\u007f]/.test(arg)) {
      reject('参数非法');
    }
    switch (arg) {
      case '--online':
        setOnce('online');
        args.online = true;
        break;
      case '--json':
        setOnce('json');
        args.json = true;
        break;
      case '--output':
        setOnce('output');
        args.output = safeArgValue(arg, argv[++i]);
        break;
      case '--summary-output':
        setOnce('summary-output');
        args.summaryOutput = safeArgValue(arg, argv[++i]);
        break;
      case '--root':
        setOnce('root');
        args.root = path.resolve(safeArgValue(arg, argv[++i]));
        break;
      case '--now': {
        setOnce('now');
        const value = safeArgValue(arg, argv[++i]);
        if (!SAFE_ISO_ARG.test(value) || Number.isNaN(Date.parse(value))) reject('参数非法: --now');
        args.now = value;
        break;
      }
      case '--today': {
        setOnce('today');
        const value = safeArgValue(arg, argv[++i]);
        if (!SAFE_DATE_ARG.test(value) || Number.isNaN(Date.parse(`${value}T00:00:00Z`))) reject('参数非法: --today');
        args.today = value;
        break;
      }
      case '--max-branch-pages':
        setOnce('max-branch-pages');
        args.maxBranchPages = safeNumberArg(arg, argv[++i], { min: 0, max: 50 });
        break;
      case '--max-requests':
        setOnce('max-requests');
        args.maxRequests = safeNumberArg(arg, argv[++i], { min: 0, max: 64 });
        break;
      case '--timeout-ms':
        setOnce('timeout-ms');
        args.timeoutMs = safeNumberArg(arg, argv[++i], { min: 100, max: 60000 });
        break;
      case '--min-interval-ms':
        setOnce('min-interval-ms');
        args.minIntervalMs = safeNumberArg(arg, argv[++i], { min: 0, max: 60000 });
        break;
      case '--max-redirects':
        setOnce('max-redirects');
        args.maxRedirects = safeNumberArg(arg, argv[++i], { min: 0, max: 4 });
        break;
      default:
        reject('未知参数');
    }
  }
  return args;
}

/** 执行一次复核（离线或显式在线），返回 { report, markdown }。 */
export async function runWeeklyReview(options = {}) {
  const root = path.resolve(options.root || DEFAULT_ROOT);
  const now = options.now ? new Date(options.now) : new Date();
  if (Number.isNaN(now.getTime())) throw new Error('invalid_now');
  const baseline = collectBaseline(root, {
    today: options.today || undefined,
  });

  let onlineResult = null;
  if (options.online) {
    onlineResult = await runOnlineChecks({
      fetchImpl: options.fetchImpl,
      timeoutMs: options.timeoutMs,
      minIntervalMs: options.minIntervalMs,
      maxRequests: options.maxRequests,
      maxRedirects: options.maxRedirects,
      maxBranchPages: options.maxBranchPages,
      sleep: options.sleep,
      knownStores: baseline.stores,
    });
  }

  const report = buildReport(baseline, { now, online: Boolean(options.online), onlineResult });
  const markdown = renderMarkdown(report, { maxRows: options.maxRows });
  return { report, markdown, baseline };
}

function outputPaths(args, root) {
  const output = args.output ? safePathArg('--output', args.output, root) : null;
  const summaryOutput = args.summaryOutput ? safePathArg('--summary-output', args.summaryOutput, root) : null;
  return { output, summaryOutput };
}

async function main() {
  const args = parseArgs(process.argv);
  const root = path.resolve(args.root);
  if (!fs.existsSync(root)) throw new Error('root_not_found');
  const { output, summaryOutput } = outputPaths(args, root);

  // --online 仅供 CI 显式开启；本地默认离线。
  const { report, markdown } = await runWeeklyReview({
    root,
    online: args.online,
    now: args.now || undefined,
    today: args.today || undefined,
    timeoutMs: args.timeoutMs,
    minIntervalMs: args.minIntervalMs,
    maxRequests: args.maxRequests,
    maxRedirects: args.maxRedirects,
    maxBranchPages: args.maxBranchPages,
  });

  if (output) writeFileSafe(output, JSON.stringify(report, null, 2) + '\n');
  if (summaryOutput) writeFileSafe(summaryOutput, markdown);

  if (args.json) {
    process.stdout.write(JSON.stringify(report, null, 2) + '\n');
  } else if (!summaryOutput) {
    process.stdout.write(markdown);
  }

  const t = report.totals;
  process.stderr.write(
    `weekly-store-review: mode=${report.mode} stores=${t.stores_in_contract} visible=${t.visible_stores} eligible=${t.eligible_stores}/${t.city_target_total} pending=${t.pending_stores} target_gap=${t.target_gap_total} stale=${t.stale_stores} evidence_gap=${t.evidence_gap_stores} manual=${t.manual_check_stores} closure_hits=${t.closure_keyword_stores} actions=${t.actions_total} online=${report.online ? `${report.online.checked_count}/${report.online.checked_count + report.online.pending_count}` : 'off'}\n`
  );
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((err) => {
    const message = err && err.message ? String(err.message) : 'unknown_error';
    // 只输出安全错误类别，不回显外部数据。
    if (err && err.code === 'CLI_INPUT_REJECTED') {
      process.stderr.write(`weekly-store-review: 输入被拒绝（${message.slice(0, 60)}）\n`);
      process.exit(2);
    }
    process.stderr.write(`weekly-store-review: 执行失败（${message.slice(0, 60)}）\n`);
    process.exit(1);
  });
}
