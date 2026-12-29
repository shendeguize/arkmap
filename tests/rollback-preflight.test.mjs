import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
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
function validateInputs(issue, commit, repo = ROOT) {
  assert.match(issue, /^\d+$/, 'issue must be digits');
  assert.match(commit, /^[0-9a-f]{40}$/, 'commit must be full lowercase 40-char hex');
  const subject = execFileSync('git', ['show', '-s', '--format=%s', commit], { cwd: repo, encoding: 'utf8' }).trim();
  assert.ok(subject.startsWith(`data: auto-publish issue #${issue} (`), 'subject must be the expected auto-publish commit');
  execFileSync('git', ['merge-base', '--is-ancestor', commit, 'HEAD'], { cwd: repo });
  return subject;
}

// 独立、受控的 git fixture：不依赖当前仓库历史深度（浅克隆/源码归档同样可用）。
// 构造 baseline -> auto-publish -> 后续提交，并验证 dry-run 只读且不写入。
function makeAutoPublishFixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'arkmap-rollback-fixture-'));
  const run = (args, extraEnv = {}) =>
    execFileSync('git', args, {
      cwd: dir,
      encoding: 'utf8',
      env: { ...process.env, GIT_AUTHOR_NAME: 'fixture', GIT_AUTHOR_EMAIL: 'fixture@example.invalid', GIT_COMMITTER_NAME: 'fixture', GIT_COMMITTER_EMAIL: 'fixture@example.invalid', ...extraEnv },
    });
  run(['init', '-q', '-b', 'main']);
  run(['config', 'user.name', 'fixture']);
  run(['config', 'user.email', 'fixture@example.invalid']);
  fs.writeFileSync(path.join(dir, 'README.md'), 'fixture\n');
  fs.mkdirSync(path.join(dir, 'data', 'observations'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'schemas'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'data', 'observations', 'obs-fixture-001.json'), JSON.stringify({ id: 'obs-fixture-001', note: 'baseline' }) + '\n');
  fs.writeFileSync(path.join(dir, 'schemas', 'keep.json'), '{}\n');
  run(['add', '-A']);
  run(['commit', '-q', '-m', 'baseline']);
  const baseline = run(['rev-parse', 'HEAD']).trim();
  // real equivalent auto-publish commit (subject + fact file only)
  fs.writeFileSync(path.join(dir, 'data', 'observations', 'obs-fixture-001.json'), JSON.stringify({ id: 'obs-fixture-001', note: 'published' }) + '\n');
  run(['add', '-A']);
  run(['commit', '-q', '-m', 'data: auto-publish issue #42 (observation)']);
  const autoCommit = run(['rev-parse', 'HEAD']).trim();
  fs.writeFileSync(path.join(dir, 'README.md'), 'fixture later\n');
  run(['add', '-A']);
  run(['commit', '-q', '-m', 'later change']);
  const head = run(['rev-parse', 'HEAD']).trim();
  return { dir, baseline, autoCommit, head, run };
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

test('rollback-preflight 工作流等效校验：合法 auto-publish 提交通过，不合法输入拒绝（独立 fixture，不依赖仓库历史）', () => {
  const fx = makeAutoPublishFixture();
  try {
    // valid equivalent auto-publish commit passes subject/ancestry validation
    validateInputs('42', fx.autoCommit, fx.dir);
    // wrong issue number rejected
    assert.throws(() => validateInputs('43', fx.autoCommit, fx.dir), /auto-publish/);
    // non auto-publish (later) commit rejected
    assert.throws(() => validateInputs('42', fx.head, fx.dir), /auto-publish/);
    // short hash rejected
    assert.throws(() => validateInputs('42', fx.autoCommit.slice(0, 7), fx.dir), /full lowercase/);
    // uppercase hash rejected
    assert.throws(() => validateInputs('42', fx.autoCommit.toUpperCase(), fx.dir), /full lowercase/);
    // non-numeric issue rejected
    assert.throws(() => validateInputs('x', fx.autoCommit, fx.dir), /digits/);
    // commit outside ancestry rejected: create a dangling commit and detach
    const fx2 = makeAutoPublishFixture();
    try {
      execFileSync('git', ['checkout', '--quiet', '-b', 'other', fx2.baseline], { cwd: fx2.dir });
      fs.writeFileSync(path.join(fx2.dir, 'README.md'), 'other branch\n');
      execFileSync('git', ['add', '-A'], { cwd: fx2.dir });
      execFileSync('git', ['commit', '-q', '-m', 'data: auto-publish issue #42 (observation)'], { cwd: fx2.dir });
      const otherCommit = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: fx2.dir, encoding: 'utf8' }).trim();
      execFileSync('git', ['checkout', '--quiet', 'main'], { cwd: fx2.dir });
      assert.throws(() => validateInputs('42', otherCommit, fx2.dir), /merge-base|status 1/);
    } finally {
      fs.rmSync(fx2.dir, { recursive: true, force: true });
    }
  } finally {
    fs.rmSync(fx.dir, { recursive: true, force: true });
  }
});

test('rollback-auto dry-run 只读：真实等效历史样本在独立 fixture 返回 applied=false/skipped=dry-run 且不写入', () => {
  const fx = makeAutoPublishFixture();
  try {
    validateInputs('42', fx.autoCommit, fx.dir);
    const statusBefore = execFileSync('git', ['status', '--porcelain'], { cwd: fx.dir, encoding: 'utf8' }).trim();
    const headBefore = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: fx.dir, encoding: 'utf8' }).trim();
    const out = execFileSync('go', ['run', './cmd/arkmap', 'rollback-auto', '--issue', '42', '--commit', fx.autoCommit], {
      cwd: ROOT,
      encoding: 'utf8',
      timeout: 120000,
      env: { ...process.env, ARKMAP_ROOT: fx.dir },
    });
    assert.match(out, /"applied": false/);
    assert.match(out, /"skipped": "dry-run"/);
    assert.equal(execFileSync('git', ['rev-parse', 'HEAD'], { cwd: fx.dir, encoding: 'utf8' }).trim(), headBefore);
    assert.equal(execFileSync('git', ['status', '--porcelain'], { cwd: fx.dir, encoding: 'utf8' }).trim(), statusBefore);
  } finally {
    fs.rmSync(fx.dir, { recursive: true, force: true });
  }
});

test('自动审核开关保持默认关闭且预演工作流不触发自动审核', () => {
  const intake = readWorkflow('issue-intake.yml');
  const auto = jobBlock(intake, 'auto-publish');
  assert.match(auto, /vars\.ARKMAP_AUTO_REVIEW == '1'/);
  const drill = readWorkflow('rollback-preflight.yml');
  assert.doesNotMatch(drill, /auto-review --event/);
  assert.doesNotMatch(drill, /ARKMAP_AUTO_REVIEW/);
});
