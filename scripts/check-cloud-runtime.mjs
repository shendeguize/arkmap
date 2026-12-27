#!/usr/bin/env node
/**
 * 云函数运行时超时只读核验（生产发布前，项目建议阈值）。
 *
 * 仅在本机调用已安装的微信开发者工具官方 CLI 的只读元数据命令：
 * - `cli cloud env list --appid <项目 appid> --lang en`
 * - `cli cloud functions info --env <env> --appid <项目 appid> --lang en --names ...`
 *
 * 必须显式传入 `--env`；项目 appid 只从 `project.config.json` 读取，不接受
 * 外部覆盖。目标环境不得含 dev/开发/测试等非生产标识；`getMapData`、
 * `submitStoreIssue` 必须存在且为 `Active`，超时建议下限分别为 7 秒、14 秒
 * （项目建议，非微信官方规则）。
 *
 * 只读：不部署、不修改云端设置、不写文件、不输出凭据。子进程直接执行
 * 官方 CLI（shell:false），并限制捕获输出大小与错误摘要长度。仅支持已安装
 * 官方 CLI 的文本/表格输出格式，不猜测 JSON 或其他格式。
 */
import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';

const execFileAsync = promisify(execFile);

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const DEFAULT_CLI = '/Applications/wechatwebdevtools.app/Contents/MacOS/cli';
export const FUNCTION_REQUIREMENTS = Object.freeze([
  Object.freeze({ name: 'getMapData', minTimeoutSec: 7 }),
  Object.freeze({ name: 'submitStoreIssue', minTimeoutSec: 14 }),
]);
export const CLI_TIMEOUT_MS = 60000;
export const MAX_CLI_OUTPUT_BYTES = 256 * 1024;
export const MAX_DETAIL_CHARS = 200;

const ENV_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;
const APPID_RE = /^wx[0-9a-fA-F]{16}$/;
const NON_PRODUCTION_ENV_RE = /(^|[-_])dev(?:elop(?:ment)?)?([-_]|$)/i;
const SECRET_PATTERNS = [
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g,
  /ghp_[A-Za-z0-9]{10,}/g,
  /github_pat_[A-Za-z0-9_]{10,}/g,
  /sk-[A-Za-z0-9_-]{10,}/g,
  /\b(Bearer|token)\s+[A-Za-z0-9._~+/=-]{8,}/gi,
  /([?&](?:token|key|secret|access_token|cli_token)=)[^&\s]+/gi,
  /(--token[=\s]+)\S+/gi,
  /\bWECHAT_DEVTOOLS_CLI_TOKEN\s*=\s*\S+/gi,
  /(["']?(?:token|secret|password|passwd|api[_-]?key)["']?\s*[:=]\s*)+[^\s"',}]+/gi,
  /\b[0-9a-f]{32,}\b/gi,
  /(?<!\d)(?:\+?86[- ]?)?1[3-9]\d{9}(?!\d)/g,
];

/**
 * 官方 CLI 子进程执行选项：显式 shell:false、限制超时与输出上限。
 */
export function buildExecOptions(cwd) {
  return {
    cwd,
    encoding: 'utf8',
    shell: false,
    timeout: CLI_TIMEOUT_MS,
    maxBuffer: MAX_CLI_OUTPUT_BYTES,
    windowsHide: true,
  };
}

export async function execCli(cliPath, args, cwd) {
  return execFileAsync(cliPath, args, buildExecOptions(cwd));
}

/**
 * 脱敏并截断子进程错误摘要，避免输出凭据或过长日志。
 */
export function sanitizeCliDetail(value) {
  let text = String(value == null ? '' : value);
  for (const re of SECRET_PATTERNS) text = text.replace(re, '[REDACTED]');
  text = text.replace(/\s+/g, ' ').trim();
  if (text.length > MAX_DETAIL_CHARS) {
    text = `${text.slice(0, MAX_DETAIL_CHARS - 1)}…`;
  }
  return text;
}

/**
 * 环境名称含 dev/develop/test 等开发测试标识时视为非生产环境。
 */
export function isNonProductionEnv(env) {
  const text = String(env || '').trim();
  return text.length > 0 && NON_PRODUCTION_ENV_RE.test(text);
}

/**
 * 解析官方 CLI `cloud env list` 实际文本输出（每行形如 `* <envId>`）。
 */
export function parseEnvList(stdout) {
  const text = String(stdout == null ? '' : stdout);
  const envs = [];
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    const match = line.match(/^\*\s+([A-Za-z0-9][A-Za-z0-9_-]*)$/);
    if (match && !envs.includes(match[1])) envs.push(match[1]);
  }
  if (envs.length === 0) {
    throw new Error('官方 CLI env list 输出中未找到环境列表（不支持的格式）');
  }
  return envs;
}

function stripQuotes(value) {
  const text = String(value == null ? '' : value).trim();
  if (text.length >= 2) {
    const first = text[0];
    const last = text[text.length - 1];
    if ((first === "'" && last === "'") || (first === '"' && last === '"')) {
      return text.slice(1, -1);
    }
  }
  return text;
}

function parseTableCells(line) {
  const trimmed = line.trim();
  if (!trimmed.startsWith('│') || !trimmed.endsWith('│')) return null;
  return trimmed
    .split('│')
    .slice(1, -1)
    .map((cell) => cell.trim());
}

/**
 * 解析官方 CLI `cloud functions info` 实际 ASCII 表格输出。
 * 返回 Map<函数名, { name, status, timeoutSec }>；timeout 无法解析时为 null。
 */
export function parseFunctionsInfo(stdout) {
  const text = String(stdout == null ? '' : stdout);
  const tableLines = text
    .split(/\r?\n/)
    .map((line) => parseTableCells(line))
    .filter((cells) => cells !== null);
  if (tableLines.length === 0) {
    throw new Error('官方 CLI functions info 输出不是受支持的表格格式');
  }
  const header = tableLines[0].map((cell) => stripQuotes(cell).toLowerCase());
  const indexCol = header.indexOf('(index)');
  const statusCol = header.indexOf('status');
  const timeoutCol = header.indexOf('timeout');
  if (indexCol !== 0 || statusCol < 0 || timeoutCol < 0) {
    throw new Error('官方 CLI functions info 输出不是受支持的表格格式');
  }
  const entries = new Map();
  for (const cells of tableLines.slice(1)) {
    if (cells.length !== header.length) {
      throw new Error('官方 CLI functions info 输出不是受支持的表格格式');
    }
    const name = stripQuotes(cells[indexCol]);
    if (!name) throw new Error('官方 CLI functions info 输出不是受支持的表格格式');
    if (entries.has(name)) {
      throw new Error('官方 CLI functions info 输出不是受支持的表格格式');
    }
    const status = stripQuotes(cells[statusCol]);
    const timeoutText = stripQuotes(cells[timeoutCol]);
    const timeoutSec = /^\d+$/.test(timeoutText) ? Number(timeoutText) : null;
    entries.set(name, { name, status, timeoutSec });
  }
  return entries;
}

export function loadProjectAppId(root = ROOT) {
  const file = path.join(root, 'project.config.json');
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (err) {
    throw new Error('无法读取 project.config.json');
  }
  let config;
  try {
    config = JSON.parse(text);
  } catch (err) {
    throw new Error('project.config.json 不是有效 JSON');
  }
  const appid = String((config && config.appid) || '').trim();
  if (!appid) throw new Error('project.config.json 缺少 appid');
  if (appid === 'touristappid' || !APPID_RE.test(appid)) {
    throw new Error('project.config.json 的 appid 无效');
  }
  return appid;
}

function cliFailure(err, stage) {
  const code = err && err.code;
  if (code === 'ENOENT') return `CLI 不存在（${stage}）`;
  if ((err && err.killed) || code === 'ETIMEDOUT') return `CLI 执行超时（${stage}）`;
  if (code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') {
    return `CLI 输出超过上限（${stage}）`;
  }
  const exitCode =
    err && typeof err.status === 'number'
      ? err.status
      : err && typeof code === 'number'
        ? code
        : null;
  const source = [err && err.stderr, err && err.stdout, err && err.message]
    .filter((item) => item !== undefined && item !== null && String(item).trim() !== '')
    .join(' ');
  const detail = sanitizeCliDetail(source);
  const codeText = exitCode === null ? '' : `, code=${exitCode}`;
  return `CLI 执行失败（${stage}${codeText}）${detail ? `：${detail}` : ''}`;
}

export async function checkCloudRuntime({
  root = ROOT,
  env = '',
  cliPath = DEFAULT_CLI,
  runCli = execCli,
} = {}) {
  const targetEnv = String(env || '').trim();
  if (!targetEnv) throw new Error('必须显式传入 --env <目标环境ID>');
  if (!ENV_ID_RE.test(targetEnv)) throw new Error('--env 格式不合法');
  const projectRoot = path.resolve(root);
  const appid = loadProjectAppId(projectRoot);
  const report = {
    ok: false,
    env: targetEnv,
    appid,
    functions: [],
    alarms: [],
    error: '',
  };

  let envListResult;
  try {
    envListResult = await runCli(
      cliPath,
      ['cloud', 'env', 'list', '--appid', appid, '--lang', 'en'],
      projectRoot
    );
  } catch (err) {
    report.error = cliFailure(err, 'cloud env list');
    return report;
  }

  let envs;
  try {
    envs = parseEnvList(envListResult && envListResult.stdout);
  } catch (err) {
    report.error = sanitizeCliDetail((err && err.message) || err);
    return report;
  }

  if (!envs.includes(targetEnv)) {
    report.alarms.push({
      code: 'ENV_NOT_FOUND',
      detail: '目标环境不存在或当前项目 appid 不可见',
    });
    return report;
  }

  if (isNonProductionEnv(targetEnv)) {
    report.alarms.push({
      code: 'NON_PRODUCTION_ENV',
      detail: '目标环境含 dev 标识，需显式核验生产环境',
    });
  }

  let functionsResult;
  try {
    functionsResult = await runCli(
      cliPath,
      [
        'cloud',
        'functions',
        'info',
        '--env',
        targetEnv,
        '--appid',
        appid,
        '--lang',
        'en',
        '--names',
        ...FUNCTION_REQUIREMENTS.map((item) => item.name),
      ],
      projectRoot
    );
  } catch (err) {
    report.error = cliFailure(err, 'cloud functions info');
    return report;
  }

  let entries;
  try {
    entries = parseFunctionsInfo(functionsResult && functionsResult.stdout);
  } catch (err) {
    report.error = sanitizeCliDetail((err && err.message) || err);
    return report;
  }

  for (const requirement of FUNCTION_REQUIREMENTS) {
    const entry = entries.get(requirement.name);
    if (!entry) {
      report.functions.push({
        name: requirement.name,
        status: '',
        timeoutSec: null,
        minTimeoutSec: requirement.minTimeoutSec,
      });
      report.alarms.push({
        code: 'FUNCTION_MISSING',
        function: requirement.name,
        detail: `缺少云函数 ${requirement.name}`,
      });
      continue;
    }
    const status = sanitizeCliDetail(entry.status);
    report.functions.push({
      name: requirement.name,
      status,
      timeoutSec: entry.timeoutSec,
      minTimeoutSec: requirement.minTimeoutSec,
    });
    if (status.toLowerCase() !== 'active') {
      report.alarms.push({
        code: 'FUNCTION_NOT_ACTIVE',
        function: requirement.name,
        detail: `${requirement.name} 状态为 ${status || '未知'}，需为 Active`,
      });
    }
    if (entry.timeoutSec === null) {
      report.alarms.push({
        code: 'TIMEOUT_UNKNOWN',
        function: requirement.name,
        detail: `${requirement.name} 的超时配置无法解析`,
      });
    } else if (entry.timeoutSec < requirement.minTimeoutSec) {
      report.alarms.push({
        code: 'TIMEOUT_BELOW',
        function: requirement.name,
        actualSec: entry.timeoutSec,
        minSec: requirement.minTimeoutSec,
        detail: `${requirement.name} timeout=${entry.timeoutSec}s < 建议下限 ${requirement.minTimeoutSec}s`,
      });
    }
  }

  report.ok = report.alarms.length === 0;
  return report;
}

export function formatReport(report) {
  const lines = [];
  const env = report && report.env ? report.env : '-';
  if (report && report.error) {
    lines.push(`cloud-runtime ERROR env=${env}: ${sanitizeCliDetail(report.error)}`);
    return lines.join('\n');
  }
  lines.push(`cloud-runtime ok=${Boolean(report && report.ok)} env=${env}`);
  for (const fn of (report && report.functions) || []) {
    const timeout = fn.timeoutSec === null ? 'unknown' : `${fn.timeoutSec}s`;
    lines.push(
      `${fn.name} status=${fn.status || 'MISSING'} timeout=${timeout} min=${fn.minTimeoutSec}s`
    );
  }
  for (const alarm of (report && report.alarms) || []) {
    lines.push(`ALARM ${alarm.code} ${sanitizeCliDetail(alarm.detail)}`);
  }
  return lines.join('\n');
}

export function parseArgs(argv) {
  const args = { env: '', help: false };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--env') {
      if (i + 1 >= argv.length) throw new Error('--env 缺少参数');
      args.env = argv[++i] || '';
    } else if (arg === '--help' || arg === '-h') {
      args.help = true;
    } else if (arg === '--appid' || arg.startsWith('--appid=')) {
      throw new Error('不支持 --appid，appid 必须来自 project.config.json');
    } else {
      throw new Error(`未知参数: ${arg}`);
    }
  }
  if (!args.help && !args.env) throw new Error('缺少 --env <目标环境ID>');
  return args;
}

async function main() {
  try {
    const args = parseArgs(process.argv.slice(2));
    if (args.help) {
      console.log('usage: node scripts/check-cloud-runtime.mjs --env <生产环境ID>');
      console.log('只读核验：appid 取自 project.config.json，目标环境不得含 dev 标识；');
      console.log('要求 getMapData、submitStoreIssue 均 Active，超时建议下限 7s/14s（项目建议，非微信规则）。');
      return;
    }
    const report = await checkCloudRuntime({
      root: ROOT,
      env: args.env,
      cliPath: DEFAULT_CLI,
    });
    console.log(formatReport(report));
    if (!report.ok || report.error) process.exitCode = 1;
  } catch (err) {
    console.error(`cloud-runtime ERROR: ${sanitizeCliDetail((err && err.message) || err)}`);
    process.exitCode = 1;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
