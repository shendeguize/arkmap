#!/usr/bin/env node
/**
 * 为 source-follow 定时任务生成 GitHub Step Summary（只输出统计与白名单代码）。
 *
 * 安全边界：
 * - 不输出外部页面标题、正文、原始 URL、错误消息或游标内容，只输出计数、
 *   白名单内的来源 ID（严格字符集校验）与原因代码；
 * - 不读取环境变量中的令牌，不执行任何远端文本，不写仓库文件；
 * - 输入文件缺失或格式异常时输出安全占位说明，不抛出原始内容。
 *
 * 运行：
 *   node scripts/research/follow-summary.mjs --input "$CANDIDATE_FILE" \
 *     >> "$GITHUB_STEP_SUMMARY"
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SAFE_ID = /^[A-Za-z0-9._:-]{1,80}$/;
const SAFE_REASONS = new Set([
  'min_interval_hours',
  'restricted',
  'manual_only_platform',
  'restricted_account',
  'unverified_account',
  'manual_only',
  'missing_review',
  'invalid_entry',
  'manifest_url_mismatch',
  'untrusted_host',
  'duplicate_url',
  'other',
]);
const SAFE_STATUS = new Set(['new', 'unchanged', 'changed', 'unknown']);

function safeInt(value) {
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0) return 0;
  return Math.trunc(n);
}

function safeTime(value) {
  if (typeof value !== 'string') return '未知';
  const m = value.match(/^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2}:\d{2})(?:\.\d+)?Z$/);
  if (!m) return '未知';
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return '未知';
  return `${m[1]} ${m[2]} UTC`;
}

function safeId(value, fallback = 'unknown') {
  return typeof value === 'string' && SAFE_ID.test(value) ? value : fallback;
}

function safeReason(value) {
  return typeof value === 'string' && SAFE_REASONS.has(value) ? value : 'other';
}

function countBy(list, keyFn) {
  const out = new Map();
  if (!Array.isArray(list)) return out;
  for (const item of list) {
    const key = keyFn(item);
    out.set(key, (out.get(key) || 0) + 1);
  }
  return out;
}

function coverageTable(cov) {
  if (!cov || typeof cov !== 'object') return ['- 覆盖统计：无数据'];
  return [
    '| 范围 | 总数 | 本轮处理 | 受限 | 剩余/未查 | 失败/跳过 |',
    '| --- | ---: | ---: | ---: | ---: | ---: |',
    `| 门店来源 URL | ${safeInt(cov.store_urls_total)} | ${safeInt(cov.store_urls_fetched)} | ${safeInt(cov.store_urls_restricted)} | 剩余 ${safeInt(cov.store_urls_remaining)} / 未查 ${safeInt(cov.store_urls_never_checked)} | - |`,
    `| 官方/清单端点 | ${safeInt(cov.official_endpoints_total)} | ${safeInt(cov.official_endpoints_ok)} | - | - | 失败 ${safeInt(cov.official_endpoints_error)} / 跳过 ${safeInt(cov.official_endpoints_skipped)} |`,
    `| 跟进清单来源 | ${safeInt(cov.manifest_sources_total)} | 已核实 ${safeInt(cov.manifest_verified)} | 受限 ${safeInt(cov.manifest_restricted)} | 未核实 ${safeInt(cov.manifest_unverified)} | - |`,
  ];
}

/**
 * 根据 follow.mjs 输出报告生成 Markdown 摘要。
 * 只读取计数、白名单来源 ID、白名单原因代码与状态，忽略所有外部文本字段。
 */
export function buildSummaryMarkdown(report) {
  if (!report || typeof report !== 'object' || Array.isArray(report)) {
    return [
      '## Source follow 运行摘要',
      '',
      '- 状态：候选报告缺失或格式无效（发现步骤可能失败，请查看日志与 artifact）',
      '- 本摘要不包含外部页面内容、令牌或原始错误文本',
      '',
    ].join('\n');
  }

  const candidates = Array.isArray(report.candidates) ? report.candidates : [];
  const changes = Array.isArray(report.changes) ? report.changes : [];
  const skipped = Array.isArray(report.skipped) ? report.skipped : [];
  const errors = Array.isArray(report.errors) ? report.errors : [];
  const restricted = Array.isArray(report.restricted) ? report.restricted : [];

  const candidateNew = candidates.filter((c) => c && c.change === 'new' && c.first_seen !== false).length;
  const candidateTitleChanged = candidates.filter((c) => c && c.change === 'title_changed').length;
  const candidateOther = candidates.length - candidateNew - candidateTitleChanged;

  const changeStatus = countBy(changes, (c) => {
    const s = c && typeof c.status === 'string' && SAFE_STATUS.has(c.status) ? c.status : 'unknown';
    return s;
  });
  const baselineCount = changes.filter((c) => c && (c.baseline === true || c.status === 'new')).length;
  const realChanged = changes.filter((c) => c && c.status === 'changed').length;
  const unchanged = changes.filter((c) => c && c.status === 'unchanged').length;

  const skipByReason = countBy(skipped, (s) => safeReason(s && s.reason));
  const skipBySource = new Map();
  for (const s of skipped) {
    const id = safeId(s && s.source, 'other');
    skipBySource.set(id, (skipBySource.get(id) || 0) + 1);
  }

  const config = report.config && typeof report.config === 'object' ? report.config : {};
  const intervalHours = safeInt(config.min_interval_hours);
  const toleranceMinutes = safeInt(config.min_interval_tolerance_minutes);

  const manual = report.manual_channels && typeof report.manual_channels === 'object'
    ? report.manual_channels
    : {};
  const manualPlatforms = Array.isArray(manual.platforms)
    ? manual.platforms.filter((p) => p === 'www.xiaohongshu.com' || p === 'mp.weixin.qq.com')
    : [];

  const lines = [];
  lines.push('## Source follow 运行摘要');
  lines.push('');
  lines.push(`- 运行时间：${safeTime(report.generated_at)}`);
  lines.push(`- 最小检查间隔：${intervalHours}h（相邻运行容差 ${toleranceMinutes} 分钟，不增加 cron 频率）`);
  lines.push(`- 请求数：${safeInt(report.requests)}`);
  lines.push('');
  lines.push('### 候选与真正变化');
  lines.push('');
  lines.push(`- 有效候选：${candidates.length}（首次发现 ${candidateNew} / 标题变化 ${candidateTitleChanged}${candidateOther > 0 ? ` / 其他 ${candidateOther}` : ''}）`);
  lines.push(`- 来源内容哈希：首次建档 ${baselineCount}（不是新消息，不视为变化）/ 真正变化 ${realChanged} / 未变化 ${unchanged}`);
  lines.push(`- 变化状态计数：new=${changeStatus.get('new') || 0}，changed=${changeStatus.get('changed') || 0}，unchanged=${changeStatus.get('unchanged') || 0}，unknown=${changeStatus.get('unknown') || 0}`);
  lines.push('');
  lines.push('### 跳过 / 受限 / 失败');
  lines.push('');
  lines.push(`- 跳过：${skipped.length}`);
  if (skipByReason.size > 0) {
    const parts = [...skipByReason.entries()]
      .sort((a, b) => a[0].localeCompare(b[0]))
      .map(([reason, count]) => `${reason}=${count}`);
    lines.push(`  - 原因：${parts.join('，')}`);
  }
  if (skipBySource.size > 0) {
    const parts = [...skipBySource.entries()]
      .sort((a, b) => a[0].localeCompare(b[0]))
      .map(([id, count]) => `${id}×${count}`);
    lines.push(`  - 来源：${parts.join('，')}`);
  }
  lines.push(`- 受限（HTTP 403 等，需人工渠道）：${restricted.length}`);
  lines.push(`- 失败：${errors.length}`);
  lines.push('');
  lines.push('### 覆盖情况');
  lines.push('');
  lines.push(...coverageTable(report.coverage));
  lines.push('');
  lines.push('### 人工渠道范围');
  lines.push('');
  lines.push(`- 平台：${manualPlatforms.length > 0 ? manualPlatforms.join('、') : '无'}（不自动抓取，需人工整理入收件箱后 dry-run）`);
  lines.push(`- 门店来源中仅人工平台 URL：${safeInt(manual.store_urls_manual_only)}`);
  lines.push(`- 清单中因人工平台跳过：${safeInt(manual.manifest_manual_only_skipped)}`);
  lines.push('');
  lines.push('> 本摘要仅含计数与白名单代码，不含外部页面标题/正文/URL、令牌或原始错误文本；候选详情见 artifact，需人工审核。');
  lines.push('');
  return lines.join('\n');
}

export function parseArgs(argv) {
  const args = { input: null, output: null };
  for (let i = 2; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--input') args.input = argv[++i];
    else if (arg === '--output') args.output = argv[++i];
    else throw new Error(`未知参数: ${arg}`);
  }
  return args;
}

export function summarizeFile(inputPath) {
  if (!inputPath || !fs.existsSync(inputPath)) return buildSummaryMarkdown(null);
  let report = null;
  try {
    report = JSON.parse(fs.readFileSync(inputPath, 'utf8'));
  } catch {
    return buildSummaryMarkdown(null);
  }
  return buildSummaryMarkdown(report);
}

function main() {
  const args = parseArgs(process.argv);
  const markdown = summarizeFile(args.input);
  if (args.output) {
    fs.mkdirSync(path.dirname(path.resolve(args.output)), { recursive: true });
    fs.writeFileSync(path.resolve(args.output), markdown, 'utf8');
  } else {
    process.stdout.write(markdown);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main();
  } catch (err) {
    // 摘要失败不应输出或泄露原始错误文本。
    process.stdout.write('## Source follow 运行摘要\n\n- 状态：摘要生成失败，请查看运行日志\n');
  }
}
