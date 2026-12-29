import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { execFile, execFileSync } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';

const execFileAsync = promisify(execFile);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const readWorkflow = (name) => fs.readFileSync(path.join(ROOT, '.github/workflows', name), 'utf8');

function jobBlock(text, name) {
  const start = text.search(new RegExp(`^  ${name}:\\s*$`, 'm'));
  assert.ok(start >= 0, `missing job ${name}`);
  const rest = text.slice(start + 1);
  const next = rest.search(/^  [A-Za-z0-9_-]+:\s*$/m);
  return next < 0 ? text.slice(start) : text.slice(start, start + 1 + next);
}

test('issue-intake.yml 的 intake 与 auto-publish 均拒绝已关闭 Issue', () => {
  const text = readWorkflow('issue-intake.yml');
  const intake = jobBlock(text, 'intake');
  const auto = jobBlock(text, 'auto-publish');
  assert.match(intake, /if: github\.event\.issue\.state == 'open'/);
  assert.match(auto, /github\.event\.issue\.state == 'open'/);
  assert.match(auto, /vars\.ARKMAP_AUTO_REVIEW == '1'/);
});

test('publish-approved.yml 仅在 open 非 PR Issue 上执行 status/reviewed 入库', () => {
  const text = readWorkflow('publish-approved.yml');
  const publish = jobBlock(text, 'publish');
  assert.match(publish, /github\.event\.label\.name == 'status\/reviewed'/);
  assert.match(publish, /github\.event\.issue\.state == 'open'/);
  assert.match(publish, /github\.event\.issue\.pull_request == null/);
});

function startFakeGitHub(state) {
  const writes = [];
  const server = http.createServer((req, res) => {
    if (req.method === 'GET' && /\/collaborators\/[^/]+\/permission$/.test(req.url)) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ permission: 'admin' }));
      return;
    }
    if (req.method === 'GET' && /\/issues\/\d+$/.test(req.url)) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          number: 8,
          state,
          state_reason: state === 'closed' ? 'not_planned' : null,
          repository_url: 'https://api.github.com/repos/shendeguize/arkmap',
          pull_request: undefined,
        })
      );
      return;
    }
    writes.push({ method: req.method, url: req.url });
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end('{}');
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve({ server, baseUrl: `http://127.0.0.1:${port}`, writes });
    });
  });
}

function makeTempRepo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'arkmap-closed-node-'));
  fs.cpSync(path.join(ROOT, 'scripts'), path.join(dir, 'scripts'), { recursive: true });
  fs.cpSync(path.join(ROOT, 'data'), path.join(dir, 'data'), { recursive: true });
  fs.cpSync(path.join(ROOT, 'schemas'), path.join(dir, 'schemas'), { recursive: true });
  fs.copyFileSync(path.join(ROOT, 'package.json'), path.join(dir, 'package.json'));
  const nodeModules = path.join(ROOT, 'node_modules');
  if (fs.existsSync(nodeModules)) fs.symlinkSync(nodeModules, path.join(dir, 'node_modules'), 'dir');
  fs.mkdirSync(path.join(dir, 'review/data'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'miniprogram/data'), { recursive: true });
  execFileSync('git', ['init', '-b', 'main'], { cwd: dir, stdio: 'ignore' });
  execFileSync('git', ['config', 'user.name', 'Test'], { cwd: dir, stdio: 'ignore' });
  execFileSync('git', ['config', 'user.email', 'test@example.invalid'], { cwd: dir, stdio: 'ignore' });
  execFileSync('git', ['add', '-A'], { cwd: dir, stdio: 'ignore' });
  execFileSync('git', ['commit', '-m', 'baseline'], { cwd: dir, stdio: 'ignore' });
  return dir;
}

function updateIssueBody(store) {
  return [
    '### 关联门店ID',
    store.id,
    '### 门店名称',
    store.name,
    '### 商场或建筑',
    store.mall,
    '### 楼层',
    '9F',
    '### 地址',
    store.address,
    '### 探访日期',
    '2026-12-20',
    '### 公开来源链接',
    'https://example.com/closed-guard',
    '### 来源类型',
    '其他公开来源',
    '### 隐私确认',
    '- [x] 我确认不包含手机号、微信号、OpenID、精确当前位置等隐私信息，且来源为公开链接',
  ].join('\n\n');
}

function eventFile(dir, name, payload) {
  const file = path.join(dir, name);
  fs.writeFileSync(file, JSON.stringify(payload, null, 2));
  return file;
}

async function runScript(dir, script, eventPath, env) {
  try {
    const { stdout } = await execFileAsync(process.execPath, [path.join(dir, script), '--event', eventPath, '--apply', '--no-push'], {
      cwd: dir,
      env: { ...process.env, GITHUB_TOKEN: 'test-token', GITHUB_REPOSITORY: 'shendeguize/arkmap', ...env },
      encoding: 'utf8',
      timeout: 30000,
    });
    return stdout;
  } catch (err) {
    return String(err.stdout || '') + String(err.stderr || '') + String(err.message || '');
  }
}

function makeEvent(state, action = 'labeled') {
  return {
    action,
    issue: {
      number: 8,
      title: '[小程序投稿] 门店信息修正 测试',
      body: updateIssueBody(JSON.parse(fs.readFileSync(path.join(ROOT, 'data/stores/store-sh-001.json'), 'utf8'))),
      labels: [{ name: 'type/update' }, { name: 'source/miniprogram' }, { name: 'status/reviewed' }],
      html_url: 'https://github.com/shendeguize/arkmap/issues/8',
      user: { login: 'shendeguize' },
      created_at: '2026-12-29T05:59:28Z',
      state,
    },
    label: action === 'labeled' ? { name: 'status/reviewed' } : undefined,
    repository: { full_name: 'shendeguize/arkmap' },
    sender: { login: 'shendeguize' },
  };
}

test('apply-issue.mjs 拒绝已关闭 Event，不写数据/不写 GitHub', async () => {
  const dir = makeTempRepo();
  const fake = await startFakeGitHub('closed');
  try {
    const storeFile = path.join(dir, 'data/stores/store-sh-001.json');
    const before = fs.readFileSync(storeFile, 'utf8');
    const out = await runScript(dir, 'scripts/apply-issue.mjs', eventFile(dir, 'e.json', makeEvent('closed')), {
      GITHUB_API_URL: fake.baseUrl,
      GITHUB_TOKEN: '',
    });
    assert.match(out, /skip: issue is closed/);
    assert.equal(fs.readFileSync(storeFile, 'utf8'), before);
    assert.equal(fake.writes.length, 0);
  } finally {
    fake.server.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('apply-issue.mjs 拒绝事件后关闭的 Issue（实时状态），不写数据/不写 GitHub', async () => {
  const dir = makeTempRepo();
  const fake = await startFakeGitHub('closed');
  try {
    const storeFile = path.join(dir, 'data/stores/store-sh-001.json');
    const before = fs.readFileSync(storeFile, 'utf8');
    const out = await runScript(dir, 'scripts/apply-issue.mjs', eventFile(dir, 'e.json', makeEvent('open')), {
      GITHUB_API_URL: fake.baseUrl,
    });
    assert.match(out, /skip: issue is closed/);
    assert.equal(fs.readFileSync(storeFile, 'utf8'), before);
    assert.equal(fake.writes.length, 0);
  } finally {
    fake.server.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('apply-issue.mjs 仍允许 open Issue 正常入库', async () => {
  const dir = makeTempRepo();
  const fake = await startFakeGitHub('open');
  try {
    const out = await runScript(dir, 'scripts/apply-issue.mjs', eventFile(dir, 'e.json', makeEvent('open')), {
      GITHUB_API_URL: fake.baseUrl,
    });
    assert.match(out, /published issue #8/);
    const store = JSON.parse(fs.readFileSync(path.join(dir, 'data/stores/store-sh-001.json'), 'utf8'));
    assert.equal(store.floor, '9F');
  } finally {
    fake.server.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
