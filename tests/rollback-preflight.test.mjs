import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const readWorkflow = (name) =>
  fs.readFileSync(path.join(ROOT, '.github/workflows', name), 'utf8');

function jobBlock(text, name) {
  const start = text.search(new RegExp(`^  ${name}:\\s*$`, 'm'));
  assert.ok(start >= 0, `missing job ${name}`);
  const rest = text.slice(start + 1);
  const next = rest.search(/^  [A-Za-z0-9_-]+:\s*$/m);
  return next < 0 ? text.slice(start) : text.slice(start, start + 1 + next);
}

function stepBlock(job, name) {
  const start = job.indexOf(`- name: ${name}`);
  assert.ok(start >= 0, `missing step ${name}`);
  const rest = job.slice(start + 1);
  const next = rest.search(/^      - /m);
  return next < 0 ? job.slice(start) : job.slice(start, start + 1 + next);
}

function runBlocks(yaml) {
  return [...yaml.matchAll(/^        run: \|\n((?:          .*\n)+)/gm)].map((m) => m[1]);
}

// 与 rollback-preflight.yml 的 Validate preflight inputs 步骤等价的本机复刻（只读）。
function validateInputs(issue, commit) {
  assert.match(issue, /^\d+$/, 'issue must be digits');
  assert.match(commit, /^[0-9a-f]{40}$/, 'commit must be full lowercase 40-char hex');
  const subject = execFileSync('git', ['show', '-s', '--format=%s', commit], { cwd: ROOT, encoding: 'utf8' }).trim();
  assert.ok(subject.startsWith(`data: auto-publish issue #${issue} (`), 'subject must be the expected auto-publish commit');
  execFileSync('git', ['merge-base', '--is-ancestor', commit, 'HEAD'], { cwd: ROOT });
  return subject;
}

test('rollback-preflight.yml 仅 workflow_dispatch，默认只读权限、无写入/上传/密钥/外部联络', () => {
  const text = readWorkflow('rollback-preflight.yml');
  assert.match(text, /^on:\n  workflow_dispatch:/m);
  const onBlock = text.slice(text.indexOf('on:'), text.indexOf('permissions:'));
  assert.doesNotMatch(onBlock, /^  (push|pull_request|issues|schedule|label|release):/m);
  assert.match(text, /^permissions: \{\}$/m);
  const job = jobBlock(text, 'preflight');
  assert.match(job, /permissions:\n      contents: read/);
  assert.doesNotMatch(job, /contents:\s*write|issues:\s*write|actions:\s*write|id-token|pages:\s*write/);
  assert.doesNotMatch(text, /secrets\./);
  assert.doesNotMatch(text, /--apply/);
  assert.doesNotMatch(text, /git\s+(push|commit|add|reset|checkout\s+-b|tag)\b/);
  assert.doesNotMatch(text, /gh\s+(api|issue|workflow|release|pr)\b/);
  assert.doesNotMatch(text, /miniprogram-ci|upload|deploy-cloud|cloudbase|tcb\b|wx\./i);
  assert.doesNotMatch(text, /pull_request_target/);
  assert.doesNotMatch(text, /ARKMAP_AUTO_REVIEW/);
});

test('rollback-preflight.yml checkout 只读默认主线、fetch-depth:0、persist-credentials:false', () => {
  const text = readWorkflow('rollback-preflight.yml');
  const job = jobBlock(text, 'preflight');
  assert.match(job, /uses: actions\/checkout@v4/);
  assert.match(job, /ref: \$\{\{ github\.event\.repository\.default_branch \}\}/);
  assert.match(job, /fetch-depth: 0/);
  assert.match(job, /persist-credentials: false/);
});

test('rollback-preflight.yml 输入只经 env 传入 shell，不直接拼接表达式', () => {
  const text = readWorkflow('rollback-preflight.yml');
  const job = jobBlock(text, 'preflight');
  for (const body of runBlocks(job)) {
    assert.doesNotMatch(body, /\$\{\{\s*(github\.event\.issue\.(title|body)|inputs\.)/);
    assert.doesNotMatch(body, /eval\s/);
  }
  const validate = stepBlock(job, 'Validate preflight inputs');
  assert.match(validate, /ISSUE_NUMBER: \$\{\{ inputs\.issue \}\}/);
  assert.match(validate, /COMMIT_HASH: \$\{\{ inputs\.commit \}\}/);
  const dryRun = stepBlock(job, 'Run rollback-auto in dry-run mode');
  assert.match(dryRun, /ISSUE_NUMBER: \$\{\{ inputs\.issue \}\}/);
  assert.match(dryRun, /COMMIT_HASH: \$\{\{ inputs\.commit \}\}/);
});

test('rollback-preflight.yml 调用的 rollback-auto 命令不带 --apply，且不连接 GitHub', () => {
  const text = readWorkflow('rollback-preflight.yml');
  const job = jobBlock(text, 'preflight');
  const dryRun = stepBlock(job, 'Run rollback-auto in dry-run mode');
  const match = dryRun.match(/go run \.\/cmd\/arkmap rollback-auto[^\n]*/);
  assert.ok(match, 'missing rollback-auto command');
  assert.match(match[0], /rollback-auto --issue "\$ISSUE_NUMBER" --commit "\$COMMIT_HASH"/);
  assert.doesNotMatch(match[0], /--apply/);
  assert.doesNotMatch(dryRun, /GITHUB_TOKEN|GH_TOKEN|gh\s|curl|wget|http/i);
  // 直接文本校验：整个文件里 rollback-auto 命令仅出现一次且无 --apply。
  const calls = [...text.matchAll(/go run \.\/cmd\/arkmap rollback-auto[^\n]*/g)];
  assert.equal(calls.length, 1);
  assert.doesNotMatch(calls[0][0], /--apply/);
});

test('rollback-auto 不启用 apply 时只做只读校验：真实已发布历史样本 #7 返回 dry-run 且工作树不变', () => {
  const head = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: ROOT, encoding: 'utf8' }).trim();
  const commit = '7fda417ff039850909fb9cfbdf3a74a591396974';
  validateInputs('7', commit);
  const out = execFileSync('go', ['run', './cmd/arkmap', 'rollback-auto', '--issue', '7', '--commit', commit], {
    cwd: ROOT,
    encoding: 'utf8',
    timeout: 120000,
  });
  assert.match(out, /"applied": false/);
  assert.match(out, /"skipped": "dry-run"/);
  assert.equal(execFileSync('git', ['rev-parse', 'HEAD'], { cwd: ROOT, encoding: 'utf8' }).trim(), head);
  const status = execFileSync('git', ['status', '--porcelain'], { cwd: ROOT, encoding: 'utf8' }).trim();
  // 仅允许本测试文件自身未跟踪变更（在工作树中被新增时）；运行后不得新增数据/产物改动。
  assert.ok(!status.includes('data/') && !status.includes('miniprogram/data') && !status.includes('review/data'));
});

test('rollback-preflight 验证输入时拒绝非 auto-publish 提交、错误 Issue 号、不完整或大写哈希', () => {
  assert.throws(() => validateInputs('8', '7fda417ff039850909fb9cfbdf3a74a591396974'), /auto-publish/);
  assert.throws(() => validateInputs('7', '7fda417'), /full lowercase/);
  assert.throws(() => validateInputs('7', '7FDA417FF039850909FB9CFBDF3A74A591396974'), /full lowercase/);
  assert.throws(() => validateInputs('x', '7fda417ff039850909fb9cfbdf3a74a591396974'), /digits/);
});

test('自动审核开关保持默认关闭且预演工作流不触发自动审核', () => {
  const intake = readWorkflow('issue-intake.yml');
  const auto = jobBlock(intake, 'auto-publish');
  assert.match(auto, /vars\.ARKMAP_AUTO_REVIEW == '1'/);
  const drill = readWorkflow('rollback-preflight.yml');
  assert.doesNotMatch(drill, /auto-review --event/);
  assert.doesNotMatch(drill, /ARKMAP_AUTO_REVIEW/);
});
