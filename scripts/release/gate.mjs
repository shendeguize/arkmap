#!/usr/bin/env node
/**
 * 发布上传门槛：复用 scripts/release-readiness.mjs，要求：
 * - 无阻塞项（配置/数据/云函数依赖/无定位版/工作流护栏等）；
 * - 真机验收证据齐全（deviceEvidence.present === true，不得用模拟器替代）；
 * - 线上 map-data 契约检查必须已实际执行并通过（即使未传 --online，未检查也拒绝；
 *   版本过旧、格式非法、同日期哈希不同等数据歧义均作为阻塞项）。
 * - 除 AUTO_REVIEW_* 外的全部 manual/unknown 项均为阻塞，包括上线检查清单
 *   未勾选项、dev 环境未决的人工确认等，不得跳过或伪造。
 *
 * 受保护的 production 环境审批是 gate 通过后上传微信开发版的独立后续步骤，
 * 不能替代清单、环境与真机证据，也不能为旧标签补证。输出脱敏 JSON，不包含
 * 密钥/手机号；新证据提交入库前仍需人工脱敏。
 */
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { runReleaseReadiness } from '../release-readiness.mjs';
import { parseReleaseTag } from './verify-tag.mjs';

export function evaluateGate({
  readiness,
  tag,
  version,
  commit = '',
  online = false,
  expectedCommit = '',
} = {}) {
  const parsed = parseReleaseTag(tag);
  if (version && version !== parsed.version) {
    throw new Error(`标签版本 ${parsed.version} 与构建版本 ${version} 不一致`);
  }
  if (expectedCommit && commit && expectedCommit !== commit) {
    throw new Error(`门槛检查提交 ${commit.slice(0, 12)} 与构建提交 ${expectedCommit.slice(0, 12)} 不一致`);
  }
  const report = readiness && typeof readiness === 'object' ? readiness : null;
  if (!report) throw new Error('缺少 release-readiness 报告');
  const blockers = Array.isArray(report.blockers) ? report.blockers : [];
  const readinessOk = report.ok === true && blockers.length === 0;
  const devicePresent = report.deviceEvidence && report.deviceEvidence.present === true;
  // 未显式要求 --online 时，仍要求线上 map-data 检查已实际执行并通过。
  const onlineChecked = Boolean(report.mapData && report.mapData.onlineChecked === true);
  const manual = Array.isArray(report.manual) ? report.manual : [];
  const unknown = Array.isArray(report.unknown) ? report.unknown : [];
  // 自动审核远端变量属于独立功能，不影响小程序开发版上传；
  // 其余人工确认项（例如 dev 环境确认、检查清单未完成）与未知项均为关键缺口。
  const isAutoReviewItem = (item) => /^AUTO_REVIEW_/.test(String((item && item.code) || ''));
  const blockingManual = manual.filter((item) => !isAutoReviewItem(item));
  const blockingUnknown = unknown.filter((item) => !isAutoReviewItem(item));
  const reasons = [];
  if (!readinessOk) {
    const codes = blockers.map((item) => item && item.code).filter(Boolean);
    reasons.push(codes.length > 0 ? `blockers:${codes.join(',')}` : 'readiness-not-ok');
  }
  if (!devicePresent) reasons.push('device-evidence-missing');
  if (!onlineChecked) reasons.push('map-data-online-unchecked');
  if (blockingManual.length > 0) {
    const codes = blockingManual.map((item) => (item && item.code) || 'MANUAL_UNKNOWN');
    reasons.push(`manual:${codes.join(',')}`);
  }
  if (blockingUnknown.length > 0) {
    const codes = blockingUnknown.map((item) => (item && item.code) || 'UNKNOWN');
    reasons.push(`unknown:${codes.join(',')}`);
  }
  return {
    tool: 'arkmap-release-gate',
    ready: reasons.length === 0,
    reasons,
    tag: parsed.tag,
    version: parsed.version,
    commit: commit || '',
    online: Boolean(online),
    readinessOk,
    verdict: report.verdict || 'unknown',
    blockers: blockers.map((item) => ({ code: item.code, detail: item.detail })),
    manualCount: manual.length,
    manualCodes: manual.map((item) => item.code).filter(Boolean),
    unknownCount: unknown.length,
    unknownCodes: unknown.map((item) => item.code).filter(Boolean),
    deviceEvidencePresent: Boolean(devicePresent),
    devicePendingCount: Array.isArray(report.deviceEvidence?.pending)
      ? report.deviceEvidence.pending.length
      : 0,
    dataVersion: report.mapData?.expectedVersion || null,
    generatedAt: new Date().toISOString(),
  };
}

function readHead(root) {
  return execFileSync('git', ['rev-parse', '--verify', 'HEAD'], {
    cwd: root,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
}

function gateSummary(report) {
  const lines = [];
  lines.push('## 发布上传门槛');
  lines.push('');
  lines.push(`- 标签：\`${report.tag}\`（版本 \`${report.version}\`，提交 \`${report.commit.slice(0, 12)}\`）`);
  lines.push(`- 数据版本：\`${report.dataVersion || '未知'}\``);
  if (report.ready) {
    lines.push('- 结论：**通过**（等待受保护的 `production` 环境审批后上传微信开发版本；非提审、非正式发布）');
  } else {
    lines.push('- 结论：**待上传（未满足上线门槛，已跳过上传）**');
    lines.push('- 自动构建已完成；上传任务不会执行，直到以下门槛满足：');
    for (const reason of report.reasons) lines.push(`  - \`${reason}\``);
  }
  lines.push(`- 阻塞项：${report.blockers.length} 项${report.blockers.length ? `（${report.blockers.map((b) => b.code).join(', ')}）` : ''}`);
  lines.push(`- 真机证据：${report.deviceEvidencePresent ? '齐全' : `缺失（待完成 ${report.devicePendingCount} 项）`}`);
  lines.push(`- 上线检查清单人工项：${report.manualCount} 项（由 production 环境审批确认）`);
  lines.push(`- 线上 map-data 检查：${report.online ? (report.reasons.includes('map-data-online-unchecked') ? '未执行/未通过' : '已执行') : '未请求'}`);
  lines.push('');
  return lines.join('\n');
}

function appendOutput(file, lines) {
  if (!file) return;
  fs.appendFileSync(file, lines.join('\n') + '\n');
}

function parseArgs(argv) {
  const args = {
    root: process.cwd(),
    tag: '',
    version: '',
    commit: '',
    online: false,
    timeoutMs: 8000,
    out: '',
    githubOutput: '',
    summary: '',
    help: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--root') args.root = argv[++i] || '';
    else if (arg === '--tag') args.tag = argv[++i] || '';
    else if (arg === '--version') args.version = argv[++i] || '';
    else if (arg === '--commit') args.commit = argv[++i] || '';
    else if (arg === '--online') args.online = true;
    else if (arg === '--timeout') args.timeoutMs = Number(argv[++i]);
    else if (arg === '--out') args.out = argv[++i] || '';
    else if (arg === '--github-output') args.githubOutput = argv[++i] || '';
    else if (arg === '--summary') args.summary = argv[++i] || '';
    else if (arg === '--help' || arg === '-h') args.help = true;
    else throw new Error(`未知参数: ${arg}`);
  }
  if (!args.help && (!Number.isFinite(args.timeoutMs) || args.timeoutMs <= 0)) {
    throw new Error('--timeout 必须是正数（毫秒）');
  }
  return args;
}

async function main() {
  try {
    const args = parseArgs(process.argv.slice(2));
    if (args.help) {
      console.log('usage: node scripts/release/gate.mjs --tag vX.Y.Z [--version X.Y.Z] [--commit SHA] [--online] [--root .] [--out FILE] [--github-output FILE] [--summary FILE]');
      return;
    }
    if (!args.tag) throw new Error('缺少 --tag');
    const root = path.resolve(args.root);
    const head = readHead(root);
    const commit = args.commit || head;
    if (commit !== head) {
      throw new Error(`当前检出提交 ${head.slice(0, 12)} 与指定发布提交 ${commit.slice(0, 12)} 不一致`);
    }
    const readiness = await runReleaseReadiness({
      root,
      online: args.online,
      timeoutMs: args.timeoutMs,
    });
    const report = evaluateGate({
      readiness,
      tag: args.tag,
      version: args.version,
      commit,
      online: args.online,
    });
    const text = JSON.stringify(report, null, 2) + '\n';
    if (args.out) fs.writeFileSync(args.out, text);
    appendOutput(args.githubOutput, [
      `ready=${report.ready}`,
      `reasons=${report.reasons.join(',')}`,
      `data_version=${report.dataVersion || ''}`,
    ]);
    if (args.summary) fs.appendFileSync(args.summary, gateSummary(report) + '\n');
    process.stdout.write(text);
  } catch (err) {
    console.log(
      JSON.stringify(
        {
          tool: 'arkmap-release-gate',
          ready: false,
          error: String((err && err.message) || err),
        },
        null,
        2
      )
    );
    process.exitCode = 1;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
