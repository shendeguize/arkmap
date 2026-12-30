import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  parseReleaseTag,
  verifyReleaseTag,
} from '../scripts/release/verify-tag.mjs';
import { evaluateGate } from '../scripts/release/gate.mjs';
import {
  buildReleasePackage,
  sha256File,
} from '../scripts/release/package-artifact.mjs';
import {
  loadPrivateKey,
  verifyGateReport,
  verifyReleaseArtifact,
  uploadRelease,
} from '../scripts/release/upload.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const FAKE_KEY_TEXT = '-----BEGIN PRIVATE KEY-----\nMIIfake-test-only-not-a-real-key\n-----END PRIVATE KEY-----\n';
const FAKE_TOKEN = `ghp_${'a'.repeat(24)}`;

function sha256(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function writeFile(file, content) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
}

function writeJson(file, value) {
  writeFile(file, JSON.stringify(value, null, 2) + '\n');
}

function git(cwd, args) {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
}

function makeTempDir(t, prefix = 'arkmap-tag-release-') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function copyReleaseScripts(repo) {
  fs.cpSync(path.join(ROOT, 'scripts/release'), path.join(repo, 'scripts/release'), {
    recursive: true,
    filter: (src) => !src.endsWith('node_modules'),
  });
  for (const rel of [
    'scripts/release-readiness.mjs',
    'scripts/check-map-endpoint.mjs',
    'scripts/pages-data.mjs',
    'scripts/lib',
  ]) {
    fs.cpSync(path.join(ROOT, rel), path.join(repo, rel), { recursive: true });
  }
  // 城市契约（data/cities.json）是 scripts/lib/cities.mjs 的唯一权威来源，隔离副本需一并携带。
  fs.mkdirSync(path.join(repo, 'data'), { recursive: true });
  fs.copyFileSync(path.join(ROOT, 'data/cities.json'), path.join(repo, 'data/cities.json'));
}

function makeRepo(t, {
  version = '0.3.0',
  appid = 'wx1234567890abcdef',
  withPrivateConfig = true,
  files = {},
} = {}) {
  const repo = makeTempDir(t, 'arkmap-release-repo-');
  writeJson(path.join(repo, 'package.json'), {
    name: 'arkmap',
    version,
    private: true,
    type: 'module',
  });
  writeJson(path.join(repo, 'project.config.json'), {
    appid,
    miniprogramRoot: 'miniprogram/',
  });
  writeJson(path.join(repo, 'miniprogram/app.json'), {
    pages: ['pages/nearby/nearby'],
    window: {},
  });
  writeFile(path.join(repo, 'miniprogram/pages/nearby/nearby.js'), 'Page({});\n');
  writeFile(path.join(repo, 'miniprogram/pages/nearby/nearby.wxml'), '<view>ok</view>\n');
  writeJson(path.join(repo, 'miniprogram/data/manifest.json'), {
    version: '2026.12.28-e34bfee6',
  });
  if (withPrivateConfig) {
    writeJson(path.join(repo, 'project.private.config.json'), { private: true });
  }
  for (const [rel, content] of Object.entries(files)) {
    writeFile(path.join(repo, rel), content);
  }
  copyReleaseScripts(repo);
  git(repo, ['init', '-q', '-b', 'main']);
  git(repo, ['config', 'user.email', 'test@example.invalid']);
  git(repo, ['config', 'user.name', 'arkmap-test']);
  git(repo, ['add', '-A']);
  git(repo, ['commit', '-q', '-m', 'init']);
  return repo;
}

function makeKeyFile(t) {
  const dir = makeTempDir(t, 'arkmap-release-key-');
  const keyPath = path.join(dir, 'private.key');
  writeFile(keyPath, FAKE_KEY_TEXT);
  return keyPath;
}

function baseReadiness(overrides = {}) {
  return {
    ok: true,
    verdict: 'ready',
    readyForRelease: true,
    blockers: [],
    manual: [],
    unknown: [],
    deviceEvidence: { present: true, pending: [] },
    mapData: { onlineChecked: true, expectedVersion: '2026.12.28-e34bfee6' },
    ...overrides,
  };
}

function makeArtifact(t, repo, outName = 'artifact') {
  const head = git(repo, ['rev-parse', 'HEAD']);
  const outDir = path.join(repo, outName);
  const built = buildReleasePackage({
    root: repo,
    tag: 'v0.3.0',
    outDir,
    commit: head,
  });
  return { outDir, head, ...built };
}

function makeGateReport(overrides = {}) {
  return {
    tool: 'arkmap-release-gate',
    ready: true,
    reasons: [],
    tag: 'v0.3.0',
    version: '0.3.0',
    commit: 'a'.repeat(40),
    online: true,
    readinessOk: true,
    verdict: 'ready',
    blockers: [],
    manualCount: 0,
    manualCodes: [],
    unknownCount: 0,
    unknownCodes: [],
    deviceEvidencePresent: true,
    devicePendingCount: 0,
    dataVersion: '2026.12.28-e34bfee6',
    ...overrides,
  };
}

// ---------- verify-tag ----------

test('verify-tag：正式标签在主线上通过，并返回提交绑定信息', (t) => {
  const repo = makeRepo(t);
  const head = git(repo, ['rev-parse', 'HEAD']);
  git(repo, ['tag', 'v0.3.0']);
  git(repo, ['update-ref', 'refs/remotes/origin/main', 'HEAD']);
  const result = verifyReleaseTag({ root: repo, tag: 'v0.3.0' });
  assert.equal(result.tag, 'v0.3.0');
  assert.equal(result.version, '0.3.0');
  assert.equal(result.commit, head);
  assert.equal(result.mainCommit, head);
  assert.deepEqual(parseReleaseTag('v1.2.3'), {
    tag: 'v1.2.3',
    version: '1.2.3',
    major: 1,
    minor: 2,
    patch: 3,
  });
});

test('verify-tag：拒绝预发布/前导零/非正式标签', () => {
  for (const tag of ['0.3.0', 'v0.3', 'v0.3.0-beta.1', 'v0.3.0+build', 'v01.2.3', 'v1.02.3', 'v1.2.03', 'v1.2.3.4']) {
    assert.throws(() => parseReleaseTag(tag), /正式语义版本/);
  }
});

test('verify-tag：非主线分支上的标签被拒绝', (t) => {
  const repo = makeRepo(t, { version: '0.3.1' });
  git(repo, ['checkout', '-q', '-b', 'feature']);
  writeFile(path.join(repo, 'feature.txt'), 'feature\n');
  git(repo, ['add', 'feature.txt']);
  git(repo, ['commit', '-q', '-m', 'feature commit']);
  git(repo, ['tag', 'v0.3.1']);
  assert.throws(
    () => verifyReleaseTag({ root: repo, tag: 'v0.3.1', mainRef: 'main' }),
    /不在主线/
  );
});

test('verify-tag：标签版本与 package.json 不一致被拒绝', (t) => {
  const repo = makeRepo(t, { version: '0.2.0' });
  git(repo, ['tag', 'v0.3.0']);
  assert.throws(
    () => verifyReleaseTag({ root: repo, tag: 'v0.3.0', mainRef: 'main' }),
    /package\.json version 0\.2\.0 不一致/
  );
});

test('verify-tag：工作区未提交的 package.json 改动不能绕过版本校验', (t) => {
  const repo = makeRepo(t, { version: '0.2.0' });
  git(repo, ['tag', 'v0.3.0']);
  writeJson(path.join(repo, 'package.json'), { name: 'arkmap', version: '0.3.0' });
  assert.throws(
    () => verifyReleaseTag({ root: repo, tag: 'v0.3.0', mainRef: 'main' }),
    /package\.json version 0\.2\.0 不一致/
  );
});

test('verify-tag：HEAD 与标签提交不一致或标签缺失被拒绝', (t) => {
  const repo = makeRepo(t);
  git(repo, ['tag', 'v0.3.0']);
  writeFile(path.join(repo, 'next.txt'), 'next\n');
  git(repo, ['add', 'next.txt']);
  git(repo, ['commit', '-q', '-m', 'next']);
  assert.throws(
    () => verifyReleaseTag({ root: repo, tag: 'v0.3.0', mainRef: 'main' }),
    /当前检出提交.*与标签 v0\.3\.0 提交.*不一致/
  );
  const mainRepo = makeRepo(t);
  git(mainRepo, ['tag', 'v0.3.0']);
  assert.throws(
    () => verifyReleaseTag({ root: mainRepo, tag: 'v0.3.0', mainRef: 'missing-main' }),
    /无法解析主线分支/
  );
  const tagless = makeRepo(t);
  assert.throws(
    () => verifyReleaseTag({ root: tagless, tag: 'v0.3.0', mainRef: 'main' }),
    /本地缺少标签/
  );
});

test('verify-tag CLI：在隔离副本中通过并输出 github output 名称', (t) => {
  const repo = makeRepo(t);
  git(repo, ['tag', 'v0.3.0']);
  git(repo, ['update-ref', 'refs/remotes/origin/main', 'HEAD']);
  const out = path.join(repo, 'gh-output.txt');
  const result = spawnSync(
    process.execPath,
    ['scripts/release/verify-tag.mjs', '--tag', 'v0.3.0', '--root', '.', '--github-output', out],
    { cwd: repo, encoding: 'utf8' }
  );
  assert.equal(result.status, 0, result.stdout + result.stderr);
  const json = JSON.parse(result.stdout);
  assert.equal(json.ok, true);
  assert.equal(json.tag, 'v0.3.0');
  const text = fs.readFileSync(out, 'utf8');
  assert.match(text, /version=0\.3\.0/);
  assert.match(text, /tag=v0\.3\.0/);
  assert.match(text, /commit=[0-9a-f]{40}/);
});

// ---------- gate ----------

test('gate：全部满足时通过，且允许仅剩自动审核远端人工/未知项', () => {
  const base = {
    tag: 'v0.3.0',
    version: '0.3.0',
    commit: 'a'.repeat(40),
    online: true,
  };
  const ready = evaluateGate({ ...base, readiness: baseReadiness() });
  assert.equal(ready.ready, true, JSON.stringify(ready.reasons));
  assert.deepEqual(ready.reasons, []);
  assert.equal(ready.readinessOk, true);
  assert.equal(ready.deviceEvidencePresent, true);

  const autoOnly = evaluateGate({
    ...base,
    readiness: baseReadiness({
      manual: [{ code: 'AUTO_REVIEW_REPO_VAR_UNSET', detail: '自动审核未启用' }],
      unknown: [{ code: 'AUTO_REVIEW_ORG_SCOPE_UNKNOWN', detail: '作用域未知' }],
    }),
  });
  assert.equal(autoOnly.ready, true, JSON.stringify(autoOnly.reasons));
});

test('gate：阻塞项、真机缺失、dev 未确认、未知项、未检查线上均拒绝', () => {
  const base = { tag: 'v0.3.0', version: '0.3.0', commit: 'a'.repeat(40), online: true };

  const blocked = evaluateGate({
    ...base,
    readiness: baseReadiness({
      ok: false,
      verdict: 'blocked',
      readyForRelease: false,
      blockers: [{ code: 'DATA_BASE_URL_EMPTY', detail: 'empty' }],
    }),
  });
  assert.equal(blocked.ready, false);
  assert.ok(blocked.reasons.some((r) => r.includes('blockers:DATA_BASE_URL_EMPTY')));

  const noDevice = evaluateGate({
    ...base,
    readiness: baseReadiness({ deviceEvidence: { present: false, pending: ['真机预览'] } }),
  });
  assert.equal(noDevice.ready, false);
  assert.ok(noDevice.reasons.includes('device-evidence-missing'));

  const devUnconfirmed = evaluateGate({
    ...base,
    readiness: baseReadiness({
      verdict: 'not_ready',
      readyForRelease: false,
      manual: [{ code: 'CLOUD_ENV_DEV_MANUAL_REVIEW', detail: 'dev 环境需人工确认' }],
    }),
  });
  assert.equal(devUnconfirmed.ready, false);
  assert.ok(devUnconfirmed.reasons.includes('manual:CLOUD_ENV_DEV_MANUAL_REVIEW'));

  const uncheckedOnline = evaluateGate({
    ...base,
    readiness: baseReadiness({
      verdict: 'not_ready',
      readyForRelease: false,
      mapData: { onlineChecked: false, expectedVersion: '2026.12.28-e34bfee6' },
    }),
  });
  assert.equal(uncheckedOnline.ready, false);
  assert.ok(uncheckedOnline.reasons.includes('map-data-online-unchecked'));

  const unknown = evaluateGate({
    ...base,
    readiness: baseReadiness({
      verdict: 'not_ready',
      readyForRelease: false,
      unknown: [{ code: 'MAP_DATA_ONLINE_UNCHECKED', detail: 'not checked' }],
    }),
  });
  assert.equal(unknown.ready, false);
  assert.ok(unknown.reasons.includes('unknown:MAP_DATA_ONLINE_UNCHECKED'));

  const offline = evaluateGate({
    tag: 'v0.3.0',
    version: '0.3.0',
    commit: 'a'.repeat(40),
    online: false,
    readiness: baseReadiness({ mapData: { onlineChecked: false } }),
  });
  assert.equal(offline.ready, false);
  assert.ok(offline.reasons.includes('map-data-online-unchecked'));

  // 即使 --online 未显式传入，只要 readiness 报告未执行线上检查，也不得通过。
  const notRequestedButUnchecked = evaluateGate({
    tag: 'v0.3.0',
    version: '0.3.0',
    commit: 'a'.repeat(40),
    online: false,
    readiness: baseReadiness({ mapData: { onlineChecked: false } }),
  });
  assert.equal(notRequestedButUnchecked.ready, false);
});

test('gate：标签/版本/提交不一致直接拒绝', () => {
  const readiness = baseReadiness();
  assert.throws(
    () => evaluateGate({ readiness, tag: 'v0.3.0', version: '0.3.1', commit: 'a'.repeat(40), online: true }),
    /标签版本 0\.3\.0 与构建版本 0\.3\.1 不一致/
  );
  assert.throws(
    () => evaluateGate({
      readiness,
      tag: 'v0.3.0',
      version: '0.3.0',
      commit: 'a'.repeat(40),
      expectedCommit: 'b'.repeat(40),
      online: true,
    }),
    /门槛检查提交.*不一致/
  );
});

test('gate CLI：隔离副本中未就绪时不输出 ready=true 且不写原目录', (t) => {
  const repo = makeRepo(t);
  git(repo, ['tag', 'v0.3.0']);
  const result = spawnSync(
    process.execPath,
    ['scripts/release/gate.mjs', '--root', '.', '--tag', 'v0.3.0'],
    { cwd: repo, encoding: 'utf8' }
  );
  assert.equal(result.status, 0, result.stdout + result.stderr);
  const report = JSON.parse(result.stdout);
  assert.equal(report.ready, false);
  assert.ok(report.reasons.length > 0);
  assert.equal(report.tag, 'v0.3.0');
  assert.equal(report.version, '0.3.0');
});

// ---------- package-artifact ----------

test('package-artifact：生成 zip、SHA256SUMS、manifest，且不含私密文件、可复现', (t) => {
  const repo = makeRepo(t, {
    withPrivateConfig: true,
    files: {
      'miniprogram/app.js': 'App({});\n',
      'miniprogram/utils/util.js': 'export const ok = true;\n',
    },
  });
  const head = git(repo, ['rev-parse', 'HEAD']);
  const outA = path.join(repo, 'out-a');
  const outB = path.join(repo, 'out-b');
  const a = buildReleasePackage({ root: repo, tag: 'v0.3.0', outDir: outA, commit: head });
  const b = buildReleasePackage({ root: repo, tag: 'v0.3.0', outDir: outB, commit: head });
  assert.equal(a.manifest.artifact.name, 'arkmap-miniprogram-v0.3.0.zip');
  assert.equal(a.manifest.tag, 'v0.3.0');
  assert.equal(a.manifest.version, '0.3.0');
  assert.equal(a.manifest.commit, head);
  assert.equal(a.manifest.dataVersion, '2026.12.28-e34bfee6');
  assert.ok(a.manifest.files.some((f) => f.path === 'project.config.json'));
  assert.ok(a.manifest.files.some((f) => f.path === 'miniprogram/app.json'));
  assert.ok(!a.manifest.files.some((f) => f.path.includes('project.private.config.json')));
  assert.ok(!a.manifest.files.some((f) => f.path.includes('scripts/')));

  const zipEntries = execFileSync('unzip', ['-Z1', a.zipPath], { encoding: 'utf8' })
    .split(/\r?\n/)
    .filter(Boolean);
  assert.ok(!zipEntries.some((entry) => entry.includes('project.private.config.json')));
  assert.ok(!zipEntries.some((entry) => entry.startsWith('scripts/')));
  assert.ok(zipEntries.includes('miniprogram/app.json'));

  const checksumText = fs.readFileSync(a.checksumPath, 'utf8');
  assert.ok(checksumText.includes(`${a.manifest.artifact.sha256}  arkmap-miniprogram-v0.3.0.zip`));
  for (const file of a.manifest.files) {
    assert.ok(checksumText.includes(`${file.sha256}  ${file.path}`));
  }
  assert.equal(a.manifest.artifact.sha256, sha256File(a.zipPath));
  assert.equal(a.manifest.checksums.sha256, sha256File(a.manifestPath.replace(/release-manifest\.json$/, 'SHA256SUMS.txt')));
  assert.equal(a.manifest.artifact.sha256, b.manifest.artifact.sha256, '相同输入 zip 应可复现');
});

test('package-artifact：拒绝禁止文件、私密内容、符号链接与提交不一致', (t) => {
  const cases = [
    { 'miniprogram/.env': 'SECRET=1\n' },
    { 'miniprogram/project.private.config.json': '{}\n' },
    { 'miniprogram/config-private.js': `const token = '${FAKE_TOKEN}';\n` },
    { 'miniprogram/key.js': '-----BEGIN PRIVATE KEY-----\nabc\n-----END PRIVATE KEY-----\n' },
  ];
  for (const files of cases) {
    const repo = makeRepo(t, { files });
    const out = path.join(repo, 'out');
    assert.throws(
      () => buildReleasePackage({ root: repo, tag: 'v0.3.0', outDir: out }),
      /禁止文件|禁止文件\/内容/
    );
  }

  const symlinkRepo = makeRepo(t);
  fs.symlinkSync('/etc/hosts', path.join(symlinkRepo, 'miniprogram/leak.txt'));
  git(symlinkRepo, ['add', '-A']);
  git(symlinkRepo, ['commit', '-q', '-m', 'symlink']);
  assert.throws(
    () => buildReleasePackage({ root: symlinkRepo, tag: 'v0.3.0', outDir: path.join(symlinkRepo, 'out') }),
    /禁止文件|禁止文件\/内容/
  );

  const commitRepo = makeRepo(t);
  assert.throws(
    () => buildReleasePackage({
      root: commitRepo,
      tag: 'v0.3.0',
      outDir: path.join(commitRepo, 'out'),
      commit: 'b'.repeat(40),
    }),
    /不一致/
  );
  const existingOut = path.join(commitRepo, 'exists');
  fs.mkdirSync(existingOut);
  assert.throws(
    () => buildReleasePackage({ root: commitRepo, tag: 'v0.3.0', outDir: existingOut }),
    /输出目录已存在/
  );
});

test('package-artifact CLI：隔离副本输出约定文件名与校验和', (t) => {
  const repo = makeRepo(t);
  const out = path.join(repo, 'release-out');
  const ghOut = path.join(repo, 'gh-output.txt');
  const result = spawnSync(
    process.execPath,
    [
      'scripts/release/package-artifact.mjs',
      '--root', '.',
      '--tag', 'v0.3.0',
      '--out', 'release-out',
      '--github-output', ghOut,
    ],
    { cwd: repo, encoding: 'utf8' }
  );
  assert.equal(result.status, 0, result.stdout + result.stderr);
  const manifest = JSON.parse(result.stdout);
  assert.equal(manifest.tool, 'arkmap-release-package');
  assert.equal(manifest.artifact.name, 'arkmap-miniprogram-v0.3.0.zip');
  assert.ok(fs.existsSync(path.join(out, 'arkmap-miniprogram-v0.3.0.zip')));
  assert.ok(fs.existsSync(path.join(out, 'SHA256SUMS.txt')));
  assert.ok(fs.existsSync(path.join(out, 'release-manifest.json')));
  assert.equal(manifest.artifact.sha256, sha256File(path.join(out, 'arkmap-miniprogram-v0.3.0.zip')));
  const ghText = fs.readFileSync(ghOut, 'utf8');
  assert.match(ghText, /artifact=arkmap-miniprogram-v0\.3\.0\.zip/);
  assert.match(ghText, /artifact_sha256=[0-9a-f]{64}/);
  assert.match(ghText, /commit=[0-9a-f]{40}/);
});

// ---------- upload ----------

function setupUpload(t, { gateOverrides = {}, artifactMutator = null } = {}) {
  const repo = makeRepo(t);
  const artifact = makeArtifact(t, repo);
  if (artifactMutator) artifactMutator(artifact);
  const gatePath = path.join(repo, 'gate-report.json');
  writeJson(gatePath, makeGateReport({ commit: artifact.head, ...gateOverrides }));
  const keyPath = makeKeyFile(t);
  return { repo, artifact, gatePath, keyPath, head: artifact.head };
}

test('upload：门槛未就绪（含 dev 未确认）拒绝且不调用上传', async (t) => {
  const { artifact, gatePath, keyPath, head } = setupUpload(t, {
    gateOverrides: {
      ready: false,
      reasons: ['manual:CLOUD_ENV_DEV_MANUAL_REVIEW'],
      readinessOk: false,
      verdict: 'not_ready',
      manualCodes: ['CLOUD_ENV_DEV_MANUAL_REVIEW'],
    },
  });
  let called = 0;
  await assert.rejects(
    () => uploadRelease({
      artifactDir: artifact.outDir,
      gateReportPath: gatePath,
      tag: 'v0.3.0',
      version: '0.3.0',
      commit: head,
      keyPath,
      uploadImpl: async () => {
        called += 1;
      },
    }),
    (err) => err.code === 'GATE_NOT_READY'
  );
  assert.equal(called, 0);

  // 篡改 gate 报告为 ready=true 但残留 dev 人工项，也必须拒绝。
  const tamperedPath = path.join(path.dirname(gatePath), 'tampered-gate.json');
  writeJson(tamperedPath, makeGateReport({
    commit: head,
    ready: true,
    reasons: [],
    readinessOk: true,
    verdict: 'ready',
    manualCodes: ['CLOUD_ENV_DEV_MANUAL_REVIEW'],
  }));
  await assert.rejects(
    () => uploadRelease({
      artifactDir: artifact.outDir,
      gateReportPath: tamperedPath,
      tag: 'v0.3.0',
      version: '0.3.0',
      commit: head,
      keyPath,
      uploadImpl: async () => {
        called += 1;
      },
    }),
    (err) => err.code === 'GATE_NOT_READY'
  );
  assert.equal(called, 0);
});

test('upload：线上检查/真机证据/提交绑定缺失或标签不一致均拒绝', async (t) => {
  const { artifact, gatePath, keyPath, head } = setupUpload(t);
  const run = (overrides = {}) => uploadRelease({
    artifactDir: artifact.outDir,
    gateReportPath: gatePath,
    tag: 'v0.3.0',
    version: '0.3.0',
    commit: head,
    keyPath,
    uploadImpl: async () => ({ ok: true }),
    ...overrides,
  });

  const writeGate = (name, value) => {
    const p = path.join(path.dirname(gatePath), name);
    writeJson(p, value);
    return p;
  };
  await assert.rejects(
    () => uploadRelease({
      artifactDir: artifact.outDir,
      gateReportPath: writeGate('offline.json', makeGateReport({ commit: head, online: false })),
      tag: 'v0.3.0', version: '0.3.0', commit: head, keyPath, uploadImpl: async () => ({ ok: true }),
    }),
    (err) => err.code === 'GATE_ONLINE_UNCHECKED'
  );
  await assert.rejects(
    () => uploadRelease({
      artifactDir: artifact.outDir,
      gateReportPath: writeGate('nodevice.json', makeGateReport({ commit: head, deviceEvidencePresent: false })),
      tag: 'v0.3.0', version: '0.3.0', commit: head, keyPath, uploadImpl: async () => ({ ok: true }),
    }),
    (err) => err.code === 'DEVICE_EVIDENCE_MISSING'
  );
  await assert.rejects(
    () => run({ commit: '' }),
    (err) => err.code === 'COMMIT_REQUIRED'
  );
  await assert.rejects(
    () => run({ commit: 'b'.repeat(40) }),
    (err) => err.code === 'GATE_MISMATCH'
  );
  await assert.rejects(
    () => run({ version: '0.3.1' }),
    (err) => err.code === 'VERSION_MISMATCH'
  );
});

test('upload：凭据缺失、位置违规、格式非法均拒绝且不上传', async (t) => {
  const { repo, artifact, gatePath, keyPath, head } = setupUpload(t);
  const base = {
    artifactDir: artifact.outDir,
    gateReportPath: gatePath,
    tag: 'v0.3.0',
    version: '0.3.0',
    commit: head,
    uploadImpl: async () => {
      throw new Error('should not upload');
    },
  };
  await assert.rejects(() => uploadRelease({ ...base, keyPath: '' }), (err) => err.code === 'MISSING_PRIVATE_KEY');
  await assert.rejects(
    () => uploadRelease({ ...base, keyPath: path.join(path.dirname(keyPath), 'missing.key') }),
    (err) => err.code === 'MISSING_PRIVATE_KEY'
  );
  const insideRepo = path.join(repo, 'private.key');
  writeFile(insideRepo, FAKE_KEY_TEXT);
  await assert.rejects(
    () => uploadRelease({ ...base, keyPath: insideRepo, forbiddenKeyRoots: [repo] }),
    (err) => err.code === 'KEY_IN_FORBIDDEN_PATH'
  );
  const insideScriptRepo = path.join(ROOT, 'scripts', 'release', '.should-not-exist.key');
  await assert.rejects(
    () => uploadRelease({ ...base, keyPath: insideScriptRepo }),
    (err) => err.code === 'KEY_IN_FORBIDDEN_PATH'
  );
  const insideArtifact = path.join(artifact.outDir, 'private.key');
  writeFile(insideArtifact, FAKE_KEY_TEXT);
  await assert.rejects(
    () => uploadRelease({ ...base, keyPath: insideArtifact }),
    (err) => err.code === 'KEY_IN_FORBIDDEN_PATH'
  );
  const badKey = path.join(path.dirname(keyPath), 'bad.key');
  writeFile(badKey, 'not a pem key\n');
  await assert.rejects(
    () => uploadRelease({ ...base, keyPath: badKey }),
    (err) => err.code === 'INVALID_PRIVATE_KEY'
  );
  assert.throws(
    () => loadPrivateKey(keyPath, { forbiddenRoots: [path.dirname(keyPath)] }),
    (err) => err.code === 'KEY_IN_FORBIDDEN_PATH'
  );
});

test('upload：篡改 zip/清单/校验和/提交均拒绝', async (t) => {
  const run = (ctx, overrides = {}) => uploadRelease({
    artifactDir: ctx.artifact.outDir,
    gateReportPath: ctx.gatePath,
    tag: 'v0.3.0',
    version: '0.3.0',
    commit: ctx.head,
    keyPath: ctx.keyPath,
    uploadImpl: async () => ({ ok: true }),
    ...overrides,
  });

  {
    const ctx = setupUpload(t, {
      artifactMutator: (artifact) => {
        const buf = fs.readFileSync(artifact.zipPath);
        buf[0] ^= 0xff;
        fs.writeFileSync(artifact.zipPath, buf);
      },
    });
    await assert.rejects(() => run(ctx), (err) => err.code === 'ARTIFACT_SHA_MISMATCH');
  }

  {
    const ctx = setupUpload(t, {
      artifactMutator: (artifact) => {
        const manifest = JSON.parse(fs.readFileSync(artifact.manifestPath, 'utf8'));
        manifest.commit = 'b'.repeat(40);
        writeJson(artifact.manifestPath, manifest);
      },
    });
    await assert.rejects(() => run(ctx), (err) => err.code === 'MANIFEST_MISMATCH');
  }

  {
    const ctx = setupUpload(t, {
      artifactMutator: (artifact) => {
        const text = fs.readFileSync(artifact.checksumPath, 'utf8');
        const lines = text.trim().split('\n');
        lines[1] = `${'0'.repeat(64)}  project.config.json`;
        fs.writeFileSync(artifact.checksumPath, lines.join('\n') + '\n');
      },
    });
    await assert.rejects(
      () => run(ctx),
      (err) => ['CHECKSUM_MISMATCH', 'ARTIFACT_SHA_MISMATCH', 'CHECKSUM_INVALID'].includes(err.code)
    );
  }

  {
    const ctx = setupUpload(t, {
      artifactMutator: (artifact) => {
        const text = fs.readFileSync(artifact.checksumPath, 'utf8');
        const lines = text.trim().split('\n');
        lines.push(lines[1]);
        fs.writeFileSync(artifact.checksumPath, lines.join('\n') + '\n');
      },
    });
    await assert.rejects(() => run(ctx), (err) => err.code === 'CHECKSUM_INVALID');
  }

  {
    const ctx = setupUpload(t, {
      artifactMutator: (artifact) => {
        // 向 zip 注入清单外文件，并同步更新 zip 哈希与清单/校验和，仍必须被拒绝。
        const extraDir = makeTempDir(t, 'arkmap-extra-');
        writeFile(path.join(extraDir, 'evil.txt'), 'evil\n');
        execFileSync('zip', ['-q', artifact.zipPath, 'evil.txt'], { cwd: extraDir });
        const zipSha = sha256File(artifact.zipPath);
        const manifest = JSON.parse(fs.readFileSync(artifact.manifestPath, 'utf8'));
        manifest.artifact.sha256 = zipSha;
        manifest.artifact.size = fs.statSync(artifact.zipPath).size;
        const checksumText = fs.readFileSync(artifact.checksumPath, 'utf8')
          .replace(/^[0-9a-f]{64}  arkmap-miniprogram-v0\.3\.0\.zip$/m, `${zipSha}  arkmap-miniprogram-v0.3.0.zip`);
        fs.writeFileSync(artifact.checksumPath, checksumText);
        manifest.checksums.sha256 = sha256File(artifact.checksumPath);
        writeJson(artifact.manifestPath, manifest);
      },
    });
    await assert.rejects(() => run(ctx), (err) => err.code === 'ARTIFACT_UNEXPECTED_FILE');
  }
});

test('upload：成功路径只调用开发版上传并脱敏密钥', async (t) => {
  const { artifact, gatePath, keyPath, head } = setupUpload(t);
  const calls = [];
  const summary = await uploadRelease({
    artifactDir: artifact.outDir,
    gateReportPath: gatePath,
    tag: 'v0.3.0',
    version: '0.3.0',
    commit: head,
    keyPath,
    outDir: path.join(path.dirname(artifact.outDir), 'upload-out'),
    uploadImpl: async (args) => {
      calls.push(args);
      return {
        ok: true,
        echo: FAKE_KEY_TEXT,
        nested: { token: 'secret-token', info: 'done' },
      };
    },
  });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].channel, 'develop');
  assert.equal(calls[0].version, '0.3.0');
  assert.equal(calls[0].appid, 'wx1234567890abcdef');
  assert.equal(calls[0].artifactSha256, artifact.manifest.artifact.sha256);
  assert.equal(summary.uploaded, true);
  assert.equal(summary.channel, 'develop');
  assert.equal(summary.commit, head);
  assert.equal(summary.artifactSha256, artifact.manifest.artifact.sha256);
  const serialized = JSON.stringify(summary);
  assert.ok(!serialized.includes('MIIfake-test-only-not-a-real-key'));
  assert.ok(!serialized.includes('secret-token'));
  assert.ok(serialized.includes('[REDACTED]'));
  const resultFile = path.join(path.dirname(artifact.outDir), 'upload-out', 'upload-result.json');
  assert.equal(fs.readFileSync(resultFile, 'utf8').includes('MIIfake'), false);
});

test('upload：verifyGateReport / verifyReleaseArtifact 直接校验篡改字段', (t) => {
  const { artifact, head } = setupUpload(t);
  // 提交不一致与提交缺失均拒绝。
  assert.throws(
    () => verifyGateReport(makeGateReport({ commit: 'b'.repeat(40) }), {
      tag: 'v0.3.0',
      version: '0.3.0',
      commit: head,
    }),
    (err) => err.code === 'GATE_MISMATCH'
  );
  assert.throws(
    () => verifyGateReport(makeGateReport({ commit: head }), {
      tag: 'v0.3.0',
      version: '0.3.0',
      commit: '',
    }),
    (err) => err.code === 'COMMIT_REQUIRED'
  );
  // gate 报告被篡改为 ready 但保留关键人工/未知代码时仍拒绝。
  assert.throws(
    () => verifyGateReport(
      makeGateReport({ commit: head, manualCodes: ['CLOUD_ENV_DEV_MANUAL_REVIEW'] }),
      { tag: 'v0.3.0', version: '0.3.0', commit: head }
    ),
    (err) => err.code === 'GATE_NOT_READY'
  );
  assert.throws(
    () => verifyGateReport(
      makeGateReport({ commit: head, unknownCodes: ['MAP_DATA_ONLINE_UNCHECKED'] }),
      { tag: 'v0.3.0', version: '0.3.0', commit: head }
    ),
    (err) => err.code === 'GATE_NOT_READY'
  );
  // 自动审核远端项不阻塞上传。
  assert.equal(
    verifyGateReport(
      makeGateReport({
        commit: head,
        manualCodes: ['AUTO_REVIEW_REPO_VAR_UNSET'],
        unknownCodes: ['AUTO_REVIEW_ORG_SCOPE_UNKNOWN'],
        reasons: ['manual:AUTO_REVIEW_REPO_VAR_UNSET', 'unknown:AUTO_REVIEW_ORG_SCOPE_UNKNOWN'],
      }),
      { tag: 'v0.3.0', version: '0.3.0', commit: head }
    ),
    true
  );
  const extractDir = makeTempDir(t, 'arkmap-extract-');
  const verified = verifyReleaseArtifact({
    artifactDir: artifact.outDir,
    tag: 'v0.3.0',
    version: '0.3.0',
    commit: head,
    extractDir,
  });
  assert.equal(verified.appid, 'wx1234567890abcdef');
  assert.equal(verified.manifest.commit, head);

  // 清单中的 zip 名称路径穿越被拒绝。
  const manifest = JSON.parse(fs.readFileSync(artifact.manifestPath, 'utf8'));
  manifest.artifact.name = '../outside.zip';
  writeJson(artifact.manifestPath, manifest);
  assert.throws(
    () => verifyReleaseArtifact({
      artifactDir: artifact.outDir,
      tag: 'v0.3.0',
      version: '0.3.0',
      commit: head,
      extractDir: makeTempDir(t, 'arkmap-extract2-'),
    }),
    (err) => err.code === 'ARTIFACT_INVALID'
  );
});
