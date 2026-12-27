import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  buildExecOptions,
  checkCloudRuntime,
  execCli,
  formatReport,
  isNonProductionEnv,
  parseArgs,
  parseEnvList,
  parseFunctionsInfo,
  sanitizeCliDetail,
} from '../scripts/check-cloud-runtime.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const APPID = 'wx1234567890abcdef';
const DEV_ENV = 'arkmap-dev-d1giz80ck7d946161';
const PROD_ENV = 'arkmap-prod-20261228';

const ENV_LIST_STDOUT = `\n* ${DEV_ENV}\n\n`;
const ENV_LIST_PROD_STDOUT = `\n* ${DEV_ENV}\n\n* ${PROD_ENV}\n\n`;
const FUNCTIONS_TABLE = `
┌──────────────────┬──────────┬─────────┬───────────────┐
│ (index)          │ status   │ timeout │ runtime       │
├──────────────────┼──────────┼─────────┼───────────────┤
│ getMapData       │ 'Active' │ 3       │ 'Nodejs20.19' │
│ submitStoreIssue │ 'Active' │ 3       │ 'Nodejs20.19' │
└──────────────────┴──────────┴─────────┴───────────────┘
`;

function tableWith(rows) {
  const lines = [
    '',
    '┌──────────────────┬──────────┬─────────┬───────────────┐',
    '│ (index)          │ status   │ timeout │ runtime       │',
    '├──────────────────┼──────────┼─────────┼───────────────┤',
  ];
  for (const [name, status, timeout] of rows) {
    lines.push(`│ ${name.padEnd(16)} │ '${status}' │ ${String(timeout).padEnd(7)} │ 'Nodejs20.19' │`);
  }
  lines.push('└──────────────────┴──────────┴─────────┴───────────────┘', '');
  return lines.join('\n');
}

function makeProject(t, appid = APPID) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'arkmap-cloud-runtime-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, 'project.config.json'), JSON.stringify({ appid }));
  return dir;
}

function makeFakeCli({ envs = [DEV_ENV, PROD_ENV], table = FUNCTIONS_TABLE, calls = [], envThrow = null, fnThrow = null } = {}) {
  return async (cliPath, args, cwd) => {
    calls.push({ cliPath, args, cwd });
    if (args[0] === 'cloud' && args[1] === 'env' && args[2] === 'list') {
      if (envThrow) throw envThrow;
      return { stdout: `\n${envs.map((env) => `* ${env}`).join('\n\n')}\n\n`, stderr: '' };
    }
    if (args[0] === 'cloud' && args[1] === 'functions' && args[2] === 'info') {
      if (fnThrow) throw fnThrow;
      return { stdout: table, stderr: '' };
    }
    throw new Error(`unexpected args: ${args.join(' ')}`);
  };
}

test('cloud-runtime：解析官方 env list 实际文本格式', () => {
  assert.deepEqual(parseEnvList(ENV_LIST_STDOUT), [DEV_ENV]);
  assert.deepEqual(parseEnvList(ENV_LIST_PROD_STDOUT), [DEV_ENV, PROD_ENV]);
  assert.throws(() => parseEnvList('{"envs":[]}'), /不支持的格式/);
  assert.throws(() => parseEnvList(''), /不支持的格式/);
});

test('cloud-runtime：解析官方 functions info 实际 ASCII 表格格式', () => {
  const entries = parseFunctionsInfo(FUNCTIONS_TABLE);
  assert.deepEqual(entries.get('getMapData'), {
    name: 'getMapData',
    status: 'Active',
    timeoutSec: 3,
  });
  assert.deepEqual(entries.get('submitStoreIssue'), {
    name: 'submitStoreIssue',
    status: 'Active',
    timeoutSec: 3,
  });
  assert.throws(() => parseFunctionsInfo('[]'), /不是受支持的表格格式/);
  assert.throws(() => parseFunctionsInfo('{"getMapData":{"timeout":3}}'), /不是受支持的表格格式/);
  assert.throws(() => parseFunctionsInfo('│ foo │ bar │'), /不是受支持的表格格式/);
});

test('cloud-runtime：dev 环境 + 两个 3 秒超时触发警报并失败', async (t) => {
  const root = makeProject(t);
  const calls = [];
  const report = await checkCloudRuntime({
    root,
    env: DEV_ENV,
    runCli: makeFakeCli({ calls }),
  });
  assert.equal(report.ok, false);
  assert.equal(report.error, '');
  const codes = report.alarms.map((alarm) => alarm.code);
  assert.ok(codes.includes('NON_PRODUCTION_ENV'));
  assert.equal(codes.filter((code) => code === 'TIMEOUT_BELOW').length, 2);
  const below = report.alarms.filter((alarm) => alarm.code === 'TIMEOUT_BELOW');
  assert.deepEqual(
    below.map((alarm) => [alarm.function, alarm.actualSec, alarm.minSec]).sort(),
    [
      ['getMapData', 3, 7],
      ['submitStoreIssue', 3, 14],
    ]
  );
  // 显式传入目标 env 与项目 appid，且只读命令。
  assert.deepEqual(calls[0].args, ['cloud', 'env', 'list', '--appid', APPID, '--lang', 'en']);
  assert.deepEqual(calls[1].args, [
    'cloud',
    'functions',
    'info',
    '--env',
    DEV_ENV,
    '--appid',
    APPID,
    '--lang',
    'en',
    '--names',
    'getMapData',
    'submitStoreIssue',
  ]);
  const text = formatReport(report);
  assert.match(text, /ok=false/);
  assert.match(text, /ALARM NON_PRODUCTION_ENV/);
  assert.match(text, /getMapData timeout=3s < 建议下限 7s/);
  assert.match(text, /submitStoreIssue timeout=3s < 建议下限 14s/);
});

test('cloud-runtime：短超时分别触发警报（7s 边界通过、14s 不足失败）', async (t) => {
  const root = makeProject(t);
  const table = tableWith([
    ['getMapData', 'Active', 7],
    ['submitStoreIssue', 'Active', 13],
  ]);
  const report = await checkCloudRuntime({
    root,
    env: PROD_ENV,
    runCli: makeFakeCli({ table }),
  });
  assert.equal(report.ok, false);
  assert.equal(report.error, '');
  assert.deepEqual(
    report.alarms.map((alarm) => [alarm.code, alarm.function, alarm.actualSec, alarm.minSec]),
    [['TIMEOUT_BELOW', 'submitStoreIssue', 13, 14]]
  );
});

test('cloud-runtime：生产环境满足 Active 与 7s/14s 阈值时通过', async (t) => {
  const root = makeProject(t);
  const table = tableWith([
    ['getMapData', 'Active', 7],
    ['submitStoreIssue', 'Active', 14],
  ]);
  const report = await checkCloudRuntime({
    root,
    env: PROD_ENV,
    runCli: makeFakeCli({ table }),
  });
  assert.equal(report.ok, true);
  assert.deepEqual(report.alarms, []);
  assert.equal(report.error, '');
  assert.equal(formatReport(report), 'cloud-runtime ok=true env=arkmap-prod-20261228\ngetMapData status=Active timeout=7s min=7s\nsubmitStoreIssue status=Active timeout=14s min=14s');
});

test('cloud-runtime：缺失函数或非 Active 状态失败', async (t) => {
  const root = makeProject(t);
  const table = tableWith([['getMapData', 'Inactive', 7]]);
  const report = await checkCloudRuntime({
    root,
    env: PROD_ENV,
    runCli: makeFakeCli({ table }),
  });
  assert.equal(report.ok, false);
  assert.equal(report.error, '');
  assert.deepEqual(
    report.alarms.map((alarm) => alarm.code).sort(),
    ['FUNCTION_MISSING', 'FUNCTION_NOT_ACTIVE']
  );
  assert.match(formatReport(report), /submitStoreIssue status=MISSING timeout=unknown min=14s/);
});

test('cloud-runtime：CLI 执行失败时脱敏并退出非 0 风格报告', async (t) => {
  const root = makeProject(t);
  const leaked = `ghp_${'a'.repeat(24)}`;
  const error = Object.assign(new Error(`cli failed --token ${leaked}`), {
    code: 1,
    stderr: `Authorization: Bearer ${leaked}\n`,
    stdout: '',
  });
  const report = await checkCloudRuntime({
    root,
    env: PROD_ENV,
    runCli: makeFakeCli({ envThrow: error }),
  });
  assert.equal(report.ok, false);
  assert.match(report.error, /CLI 执行失败（cloud env list, code=1）/);
  assert.ok(!report.error.includes(leaked));
  const text = formatReport(report);
  assert.ok(!text.includes(leaked));
  assert.match(text, /cloud-runtime ERROR/);
});

test('cloud-runtime：CLI 不存在、超时、输出超限均失败', async (t) => {
  const root = makeProject(t);
  for (const [code, pattern] of [
    ['ENOENT', /CLI 不存在/],
    ['ETIMEDOUT', /CLI 执行超时/],
    ['ERR_CHILD_PROCESS_STDIO_MAXBUFFER', /CLI 输出超过上限/],
  ]) {
    const error = Object.assign(new Error('boom'), { code });
    // 第二次调用（functions info）失败时才走错误分支。
    const failingRun = async (cli, args, cwd) => {
      if (args[1] === 'functions') throw error;
      return makeFakeCli()(cli, args, cwd);
    };
    const failed = await checkCloudRuntime({ root, env: PROD_ENV, runCli: failingRun });
    assert.equal(failed.ok, false);
    assert.match(failed.error, pattern);
  }
});

test('cloud-runtime：目标 env 不存在时失败，且不调用 functions info', async (t) => {
  const root = makeProject(t);
  const calls = [];
  const report = await checkCloudRuntime({
    root,
    env: 'arkmap-prod-missing',
    runCli: makeFakeCli({ calls }),
  });
  assert.equal(report.ok, false);
  assert.deepEqual(report.alarms.map((alarm) => alarm.code), ['ENV_NOT_FOUND']);
  assert.equal(calls.length, 1);
});

test('cloud-runtime：必须显式 --env，appid 只来自 project.config.json', async () => {
  assert.throws(() => parseArgs([]), /缺少 --env/);
  assert.throws(() => parseArgs(['--env']), /--env 缺少参数/);
  assert.throws(() => parseArgs(['--env', PROD_ENV, '--appid', APPID]), /不支持 --appid/);
  assert.throws(
    () => parseArgs(['--env', PROD_ENV, '--appid=' + APPID]),
    /不支持 --appid/
  );
  const args = parseArgs(['--env', PROD_ENV]);
  assert.equal(args.env, PROD_ENV);
  assert.equal(args.help, false);
});

test('cloud-runtime：appid 缺失/无效时拒绝，不执行 CLI', async (t) => {
  const calls = [];
  for (const appid of ['', 'touristappid', 'not-an-appid']) {
    const root = makeProject(t, appid);
    await assert.rejects(
      () => checkCloudRuntime({ root, env: PROD_ENV, runCli: makeFakeCli({ calls }) }),
      /appid/
    );
  }
  assert.equal(calls.length, 0);
});

test('cloud-runtime：子进程 shell:false 且限制超时与输出上限', () => {
  const options = buildExecOptions('/tmp');
  assert.equal(options.shell, false);
  assert.ok(options.timeout > 0);
  assert.ok(options.maxBuffer > 0 && options.maxBuffer <= 256 * 1024);
});

test('cloud-runtime：execCli 真实子进程输出超限被拒绝且错误可脱敏', async () => {
  const script = `process.stdout.write('x'.repeat(${300 * 1024}))`;
  await assert.rejects(
    () => execCli(process.execPath, ['-e', script], ROOT),
    (err) => {
      assert.equal(err.code, 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER');
      const text = sanitizeCliDetail(`${err.message || ''} ${err.stderr || ''}`);
      assert.ok(text.length <= 200);
      return true;
    }
  );
});

test('cloud-runtime：脱敏与截断错误摘要，不泄露凭据', () => {
  const leaked = `ghp_${'b'.repeat(24)}`;
  const privateKey = '-----BEGIN PRIVATE KEY-----\nMIIfake\n-----END PRIVATE KEY-----';
  const raw = `token=${leaked} ${privateKey} --token abcdefgh123 WECHAT_DEVTOOLS_CLI_TOKEN=secret123 +8613812345678`;
  const safe = sanitizeCliDetail(raw);
  assert.ok(!safe.includes(leaked));
  assert.ok(!safe.includes('MIIfake'));
  assert.ok(!safe.includes('abcdefgh123'));
  assert.ok(!safe.includes('secret123'));
  assert.ok(!safe.includes('13812345678'));
  assert.ok(safe.length <= 200);
});

test('cloud-runtime：非生产环境标识判定', () => {
  assert.equal(isNonProductionEnv(DEV_ENV), true);
  assert.equal(isNonProductionEnv('arkmap'), false);
  assert.equal(isNonProductionEnv(PROD_ENV), false);
  assert.equal(isNonProductionEnv('arkmap_prod'), false);
});

test('cloud-runtime：只读命令真实参数顺序与官方格式兼容（fake CLI 子进程）', async (t) => {
  const root = makeProject(t);
  const cliDir = fs.mkdtempSync(path.join(os.tmpdir(), 'arkmap-fake-cli-'));
  t.after(() => fs.rmSync(cliDir, { recursive: true, force: true }));
  const cliPath = path.join(cliDir, 'cli');
  fs.writeFileSync(
    cliPath,
    `#!/bin/sh\nif [ "$1" = "cloud" ] && [ "$2" = "env" ] && [ "$3" = "list" ]; then\n  printf '\\n* ${PROD_ENV}\\n\\n'\n  exit 0\nfi\nif [ "$1" = "cloud" ] && [ "$2" = "functions" ] && [ "$3" = "info" ]; then\n  printf '%s' '${FUNCTIONS_TABLE.replace(/'/g, "'\\''")}'\n  exit 0\nfi\necho "unexpected" >&2\nexit 2\n`,
    { mode: 0o755 }
  );
  const report = await checkCloudRuntime({ root, env: PROD_ENV, cliPath });
  assert.equal(report.ok, false);
  assert.deepEqual(report.alarms.map((a) => a.code), ['TIMEOUT_BELOW', 'TIMEOUT_BELOW']);
});
