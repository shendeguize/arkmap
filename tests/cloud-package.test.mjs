import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  CLOUD_FUNCTIONS,
  parseCloudTag,
  packageCloudFunctions,
  verifyCloudTag,
} from '../scripts/release/package-cloud.mjs';
import { isForbiddenPath, sha256File } from '../scripts/release/package-artifact.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const FAKE_KEY_TEXT =
  '-----BEGIN PRIVATE KEY-----\nMIIfake-test-only-not-a-real-key\n-----END PRIVATE KEY-----\n';
const FAKE_TOKEN = `ghp_${'a'.repeat(24)}`;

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

function makeTempDir(t, prefix = 'arkmap-cloud-package-') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function copyReleaseScripts(repo) {
  fs.cpSync(path.join(ROOT, 'scripts/release'), path.join(repo, 'scripts/release'), {
    recursive: true,
    filter: (src) => !src.endsWith('node_modules'),
  });
}

function writeCloudSources(repo, { version = '0.3.2' } = {}) {
  writeJson(path.join(repo, 'cloudfunctions/getMapData/package.json'), {
    name: 'get-map-data',
    version: '0.1.0',
    private: true,
    main: 'index.js',
    dependencies: {},
  });
  writeFile(
    path.join(repo, 'cloudfunctions/getMapData/index.js'),
    "const { createHandler } = require('./lib.js');\nconst handler = createHandler();\nexports.main = handler.main;\n"
  );
  writeFile(
    path.join(repo, 'cloudfunctions/getMapData/lib.js'),
    "module.exports = { createHandler: () => ({ main: async () => ({ ok: true }) }) };\n"
  );
  writeJson(path.join(repo, 'cloudfunctions/submitStoreIssue/package.json'), {
    name: 'submit-store-issue',
    version: '0.1.0',
    private: true,
    main: 'index.js',
    dependencies: { 'wx-server-sdk': '^2.6.3' },
  });
  writeJson(path.join(repo, 'cloudfunctions/submitStoreIssue/package-lock.json'), {
    name: 'submit-store-issue',
    version: '0.1.0',
    lockfileVersion: 3,
    requires: true,
    packages: {
      '': { name: 'submit-store-issue', version: '0.1.0', dependencies: { 'wx-server-sdk': '^2.6.3' } },
      'node_modules/wx-server-sdk': { version: '2.7.2', resolved: 'https://registry.example.invalid/wx-server-sdk-2.7.2.tgz' },
    },
  });
  writeJson(path.join(repo, 'cloudfunctions/submitStoreIssue/config.json'), {
    permissions: { openapi: ['security.msgSecCheck'] },
  });
  writeFile(
    path.join(repo, 'cloudfunctions/submitStoreIssue/index.js'),
    "const { createHandler } = require('./handler.js');\nconst handler = createHandler();\nexports.main = handler.main;\n"
  );
  writeFile(
    path.join(repo, 'cloudfunctions/submitStoreIssue/handler.js'),
    "const { validate } = require('./lib.js');\nfunction createHandler() { return { main: async () => validate() }; }\nmodule.exports = { createHandler };\n"
  );
  writeFile(
    path.join(repo, 'cloudfunctions/submitStoreIssue/lib.js'),
    "function validate() { return { ok: true }; }\nmodule.exports = { validate };\n"
  );
  writeFile(
    path.join(repo, 'cloudfunctions/submitStoreIssue/reservation.js'),
    "module.exports = { reserve: async () => ({ ok: true }) };\n"
  );
  writeJson(path.join(repo, 'package.json'), {
    name: 'arkmap',
    version,
    private: true,
    type: 'module',
  });
}

function makeRepo(t, options = {}) {
  const repo = makeTempDir(t, 'arkmap-cloud-repo-');
  writeCloudSources(repo, options);
  copyReleaseScripts(repo);
  git(repo, ['init', '-q', '-b', 'main']);
  git(repo, ['config', 'user.email', 'test@example.invalid']);
  git(repo, ['config', 'user.name', 'arkmap-test']);
  git(repo, ['add', '-A']);
  git(repo, ['commit', '-q', '-m', 'init']);
  if (options.tag !== false) {
    git(repo, ['tag', options.tag || 'cloud-v0.3.2']);
  }
  if (options.originMain !== false) {
    git(repo, ['update-ref', 'refs/remotes/origin/main', 'HEAD']);
  }
  return repo;
}

function entries(zipPath) {
  return execFileSync('unzip', ['-Z1', zipPath], { encoding: 'utf8' })
    .split(/\r?\n/)
    .filter(Boolean)
    .sort();
}

test('cloud-package：仅接受严格 cloud-vX.Y.Z 标签', () => {
  const parsed = parseCloudTag('cloud-v0.3.2');
  assert.equal(parsed.version, '0.3.2');
  assert.equal(parsed.major, 0);
  assert.equal(parsed.minor, 3);
  assert.equal(parsed.patch, 2);
  for (const tag of [
    'v0.3.2',
    'cloud-v0.3',
    'cloud-v0.3.2-beta.1',
    'cloud-v0.3.2+build',
    'cloud-v01.3.2',
    'cloud-v0.03.2',
    'cloud-v0.3.02',
    'cloud-v0.3.2.1',
    'cloud-v',
    '',
  ]) {
    assert.throws(() => parseCloudTag(tag), /cloud-vX\.Y\.Z/);
  }
});

test('cloud-package：包装 cloud-v0.3.2 两个源码 zip、清单与 SHA256，且路径和内容精确', (t) => {
  const repo = makeRepo(t);
  const head = git(repo, ['rev-parse', 'HEAD']);
  // 本地 node_modules 不得进入 zip。
  writeFile(
    path.join(repo, 'cloudfunctions/submitStoreIssue/node_modules/wx-server-sdk/index.js'),
    'module.exports = {};\n'
  );
  const outA = path.join(repo, 'out-a');
  const outB = path.join(repo, 'out-b');
  const a = packageCloudFunctions({ root: repo, tag: 'cloud-v0.3.2', outDir: outA });
  const b = packageCloudFunctions({ root: repo, tag: 'cloud-v0.3.2', outDir: outB });
  assert.equal(a.manifest.tag, 'cloud-v0.3.2');
  assert.equal(a.manifest.version, '0.3.2');
  assert.equal(a.manifest.commit, head);
  assert.deepEqual(
    a.manifest.functions.map((fn) => fn.name).sort(),
    ['getMapData', 'submitStoreIssue']
  );

  const getMap = a.manifest.functions.find((fn) => fn.name === 'getMapData');
  const submit = a.manifest.functions.find((fn) => fn.name === 'submitStoreIssue');
  assert.deepEqual(
    getMap.files.map((file) => file.path),
    ['index.js', 'lib.js', 'package.json']
  );
  assert.deepEqual(
    submit.files.map((file) => file.path),
    [...CLOUD_FUNCTIONS.submitStoreIssue].sort()
  );
  assert.equal(getMap.lockfileIncluded, false);
  assert.equal(submit.lockfileIncluded, true);
  assert.equal(getMap.entry, 'index.js');
  assert.equal(submit.entry, 'index.js');

  const expectedChecksums = new Map([
    [getMap.artifact.name, getMap.artifact.sha256],
    [submit.artifact.name, submit.artifact.sha256],
    ['cloud-package-manifest.json', sha256File(a.manifestPath)],
  ]);
  const checksumLines = fs.readFileSync(a.checksumPath, 'utf8').trim().split('\n');
  assert.equal(checksumLines.length, 3);
  for (const line of checksumLines) {
    const [digest, name] = line.split(/\s+/);
    assert.equal(digest, expectedChecksums.get(name), name);
  }
  assert.equal(getMap.artifact.sha256, b.manifest.functions.find((fn) => fn.name === 'getMapData').artifact.sha256);
  assert.equal(submit.artifact.sha256, b.manifest.functions.find((fn) => fn.name === 'submitStoreIssue').artifact.sha256);
  assert.equal(sha256File(a.manifestPath), sha256File(b.manifestPath), '相同输入 manifest 应可复现');

  for (const fn of a.manifest.functions) {
    const zipPath = path.join(outA, fn.artifact.name);
    assert.equal(fn.artifact.sha256, sha256File(zipPath));
    const names = entries(zipPath);
    assert.deepEqual(names, fn.files.map((file) => file.path).sort());
    assert.ok(names.includes('index.js'));
    assert.ok(!names.some((name) => name.startsWith('cloudfunctions/')));
    assert.ok(!names.some((name) => name.includes('node_modules')));
    assert.ok(!names.some((name) => name.startsWith('/') || name.includes('..')));
    assert.ok(!names.some((name) => name.startsWith('.env') || name.endsWith('.pem') || name.endsWith('.key')));

    const extractDir = makeTempDir(t, 'arkmap-cloud-extract-');
    execFileSync('unzip', ['-q', zipPath, '-d', extractDir]);
    const extracted = [];
    const walk = (dir, prefix = '') => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
        const full = path.join(dir, entry.name);
        assert.ok(!entry.isSymbolicLink(), `解压不得出现软链：${rel}`);
        if (entry.isDirectory()) walk(full, rel);
        else extracted.push(rel);
      }
    };
    walk(extractDir);
    assert.deepEqual(extracted.sort(), fn.files.map((file) => file.path).sort());
    for (const file of fn.files) {
      assert.equal(sha256File(path.join(extractDir, file.path)), file.sha256, file.path);
      assert.ok(!fs.lstatSync(path.join(extractDir, file.path)).isSymbolicLink());
    }
  }
});

test('cloud-package CLI：--verify-only 与打包输出的 github output / summary', (t) => {
  const repo = makeRepo(t);
  const verify = spawnSync(
    process.execPath,
    ['scripts/release/package-cloud.mjs', '--verify-only', '--root', '.', '--tag', 'cloud-v0.3.2'],
    { cwd: repo, encoding: 'utf8' }
  );
  assert.equal(verify.status, 0, verify.stdout + verify.stderr);
  const verified = JSON.parse(verify.stdout);
  assert.equal(verified.ok, true);
  assert.equal(verified.tag, 'cloud-v0.3.2');
  assert.equal(verified.version, '0.3.2');

  const ghOut = path.join(repo, 'gh-output.txt');
  const summary = path.join(repo, 'summary.md');
  const result = spawnSync(
    process.execPath,
    [
      'scripts/release/package-cloud.mjs',
      '--root', '.',
      '--tag', 'cloud-v0.3.2',
      '--out', 'cloud-out',
      '--commit', git(repo, ['rev-parse', 'HEAD']),
      '--github-output', ghOut,
      '--summary', summary,
    ],
    { cwd: repo, encoding: 'utf8' }
  );
  assert.equal(result.status, 0, result.stdout + result.stderr);
  const manifest = JSON.parse(result.stdout);
  assert.equal(manifest.tool, 'arkmap-cloud-package');
  const outDir = path.join(repo, 'cloud-out');
  for (const fn of manifest.functions) {
    assert.ok(fs.existsSync(path.join(outDir, fn.artifact.name)));
  }
  assert.ok(fs.existsSync(path.join(outDir, 'cloud-package-manifest.json')));
  assert.ok(fs.existsSync(path.join(outDir, 'SHA256SUMS.txt')));
  const ghText = fs.readFileSync(ghOut, 'utf8');
  assert.match(ghText, /tag=cloud-v0\.3\.2/);
  assert.match(ghText, new RegExp(`commit=${manifest.commit}`));
  assert.match(ghText, /getMapData_sha256=[0-9a-f]{64}/);
  assert.match(ghText, /submitStoreIssue_sha256=[0-9a-f]{64}/);
  assert.match(ghText, /artifact_count=2/);
  const summaryText = fs.readFileSync(summary, 'utf8');
  assert.match(summaryText, /cloud-v0\.3\.2/);
  assert.match(summaryText, /不含 `node_modules`/);
});

test('cloud-package：错误标签、版本不一致、非 main 历史、标签/HEAD/提交不一致均拒绝', (t) => {
  assert.throws(() => parseCloudTag('cloud-v1.2.3-rc.1'), /cloud-vX\.Y\.Z/);

  const wrongVersion = makeRepo(t, { version: '0.3.1', tag: 'cloud-v0.3.2' });
  assert.throws(
    () => verifyCloudTag({ root: wrongVersion, tag: 'cloud-v0.3.2' }),
    /不一致/
  );

  const notOnMain = makeRepo(t);
  git(notOnMain, ['checkout', '-q', '-b', 'feature']);
  writeFile(path.join(notOnMain, 'feature.txt'), 'feature\n');
  git(notOnMain, ['add', '-A']);
  git(notOnMain, ['commit', '-q', '-m', 'feature']);
  git(notOnMain, ['tag', '-f', 'cloud-v0.3.2']);
  assert.throws(
    () => verifyCloudTag({ root: notOnMain, tag: 'cloud-v0.3.2' }),
    /不在主线/
  );

  const movedHead = makeRepo(t);
  writeFile(path.join(movedHead, 'later.txt'), 'later\n');
  git(movedHead, ['add', '-A']);
  git(movedHead, ['commit', '-q', '-m', 'later']);
  assert.throws(
    () => verifyCloudTag({ root: movedHead, tag: 'cloud-v0.3.2' }),
    /与标签/
  );

  const missingTag = makeRepo(t, { tag: false });
  assert.throws(
    () => verifyCloudTag({ root: missingTag, tag: 'cloud-v0.3.2' }),
    /缺少标签/
  );

  const missingMain = makeRepo(t, { originMain: false });
  assert.throws(
    () => verifyCloudTag({ root: missingMain, tag: 'cloud-v0.3.2' }),
    /无法解析主线/
  );

  const repo = makeRepo(t);
  assert.throws(
    () => verifyCloudTag({ root: repo, tag: 'cloud-v0.3.2', commit: 'b'.repeat(40) }),
    /不一致/
  );
  assert.throws(
    () => verifyCloudTag({ root: repo, tag: 'cloud-v0.3.2', commit: 'HEAD' }),
    /40 位/
  );

  // 标签版本只读取提交中的 package.json，工作区未提交改动不能绕过。
  writeJson(path.join(repo, 'package.json'), { name: 'arkmap', version: '0.3.1' });
  assert.equal(verifyCloudTag({ root: repo, tag: 'cloud-v0.3.2' }).version, '0.3.2');
});

test('cloud-package：拒绝禁止文件、私钥内容、软链、非白名单、错误入口与工作区改动', (t) => {
  const forbiddenCases = [
    { rel: 'cloudfunctions/getMapData/.env', content: 'SECRET=1\n' },
    { rel: 'cloudfunctions/getMapData/private.key', content: FAKE_KEY_TEXT },
    { rel: 'cloudfunctions/submitStoreIssue/leak.js', content: `const token = '${FAKE_TOKEN}';\n` },
    { rel: 'cloudfunctions/getMapData/notes.txt', content: 'extra\n' },
  ];
  for (const item of forbiddenCases) {
    const repo = makeRepo(t);
    writeFile(path.join(repo, item.rel), item.content);
    git(repo, ['add', '-A']);
    git(repo, ['commit', '-q', '-m', 'forbidden']);
    git(repo, ['tag', '-f', 'cloud-v0.3.2']);
    git(repo, ['update-ref', 'refs/remotes/origin/main', 'HEAD']);
    assert.throws(
      () => packageCloudFunctions({ root: repo, tag: 'cloud-v0.3.2', outDir: path.join(repo, 'out') }),
      /禁止文件\/内容/
    );
  }

  const symlinkRepo = makeRepo(t);
  fs.symlinkSync('/etc/hosts', path.join(symlinkRepo, 'cloudfunctions/getMapData/leak.txt'));
  git(symlinkRepo, ['add', '-A']);
  git(symlinkRepo, ['commit', '-q', '-m', 'symlink']);
  git(symlinkRepo, ['tag', '-f', 'cloud-v0.3.2']);
  git(symlinkRepo, ['update-ref', 'refs/remotes/origin/main', 'HEAD']);
  assert.throws(
    () => packageCloudFunctions({ root: symlinkRepo, tag: 'cloud-v0.3.2', outDir: path.join(symlinkRepo, 'out') }),
    /symlink/
  );

  const extraDirRepo = makeRepo(t);
  writeFile(path.join(extraDirRepo, 'cloudfunctions/otherFunction/index.js'), 'exports.main = () => {};\n');
  git(extraDirRepo, ['add', '-A']);
  git(extraDirRepo, ['commit', '-q', '-m', 'extra-div']);
  git(extraDirRepo, ['tag', '-f', 'cloud-v0.3.2']);
  git(extraDirRepo, ['update-ref', 'refs/remotes/origin/main', 'HEAD']);
  assert.throws(
    () => packageCloudFunctions({ root: extraDirRepo, tag: 'cloud-v0.3.2', outDir: path.join(extraDirRepo, 'out') }),
    /未配置打包项/
  );

  // 独立 maintenance 目录不纳入 cloud-v* 打包，也不得被误当作 cloudfunctions 未配置项。
  const maintenanceRepo = makeRepo(t);
  writeFile(path.join(maintenanceRepo, 'maintenance/cleanupExpiredSubmissionLimits/index.js'), 'exports.main = () => {};\n');
  git(maintenanceRepo, ['add', '-A']);
  git(maintenanceRepo, ['commit', '-q', '-m', 'maintenance-div']);
  git(maintenanceRepo, ['tag', '-f', 'cloud-v0.3.2']);
  git(maintenanceRepo, ['update-ref', 'refs/remotes/origin/main', 'HEAD']);
  const maintenanceOut = packageCloudFunctions({
    root: maintenanceRepo,
    tag: 'cloud-v0.3.2',
    outDir: path.join(maintenanceRepo, 'out-maintenance'),
  });
  assert.deepEqual(
    maintenanceOut.manifest.functions.map((fn) => fn.name).sort(),
    ['getMapData', 'submitStoreIssue']
  );
  assert.ok(
    !maintenanceOut.manifest.functions.some((fn) =>
      fn.files.some((file) => file.path.includes('cleanupExpiredSubmissionLimits'))
    )
  );

  const badMainRepo = makeRepo(t);
  writeJson(path.join(badMainRepo, 'cloudfunctions/getMapData/package.json'), {
    name: 'get-map-data',
    version: '0.1.0',
    private: true,
    main: 'lib.js',
    dependencies: {},
  });
  git(badMainRepo, ['add', '-A']);
  git(badMainRepo, ['commit', '-q', '-m', 'bad-main']);
  git(badMainRepo, ['tag', '-f', 'cloud-v0.3.2']);
  git(badMainRepo, ['update-ref', 'refs/remotes/origin/main', 'HEAD']);
  assert.throws(
    () => packageCloudFunctions({ root: badMainRepo, tag: 'cloud-v0.3.2', outDir: path.join(badMainRepo, 'out') }),
    /入口/
  );

  const missingEntryRepo = makeRepo(t);
  fs.rmSync(path.join(missingEntryRepo, 'cloudfunctions/getMapData/index.js'));
  git(missingEntryRepo, ['add', '-A']);
  git(missingEntryRepo, ['commit', '-q', '-m', 'missing-entry']);
  git(missingEntryRepo, ['tag', '-f', 'cloud-v0.3.2']);
  git(missingEntryRepo, ['update-ref', 'refs/remotes/origin/main', 'HEAD']);
  assert.throws(
    () => packageCloudFunctions({ root: missingEntryRepo, tag: 'cloud-v0.3.2', outDir: path.join(missingEntryRepo, 'out') }),
    /缺少白名单文件|缺少根目录入口/
  );

  // 工作区未提交的源码改动不得被打包。
  const dirtyRepo = makeRepo(t);
  writeFile(path.join(dirtyRepo, 'cloudfunctions/getMapData/lib.js'), 'module.exports = { changed: true };\n');
  assert.throws(
    () => packageCloudFunctions({ root: dirtyRepo, tag: 'cloud-v0.3.2', outDir: path.join(dirtyRepo, 'out') }),
    /与标签提交不一致/
  );

  const repo = makeRepo(t);
  const existing = path.join(repo, 'exists');
  fs.mkdirSync(existing);
  assert.throws(
    () => packageCloudFunctions({ root: repo, tag: 'cloud-v0.3.2', outDir: existing }),
    /输出目录已存在/
  );
  assert.throws(
    () => packageCloudFunctions({ root: repo, tag: 'cloud-v0.3.2', outDir: repo }),
    /输出目录不能/
  );
  assert.equal(isForbiddenPath('cloudfunctions/getMapData/../secret'), 'path-traversal');
});

test('cloud-package：工作流仅标签触发、最小只读权限、无上传/部署/Secret，CI 覆盖云函数路径', () => {
  const text = fs.readFileSync(path.join(ROOT, '.github/workflows/cloud-package.yml'), 'utf8');
  const onBlock = text.slice(text.indexOf('on:'), text.indexOf('permissions:'));
  assert.match(onBlock, /push:\n\s+tags:\n\s+- "cloud-v\*"/);
  assert.doesNotMatch(onBlock, /branches:|pull_request|workflow_dispatch|issues:/);
  assert.match(text, /^permissions:\n  contents: read$/m);
  assert.doesNotMatch(text, /contents:\s*write|secrets\.|gh release|miniprogram-ci|upload\.mjs|workflow_dispatch/);
  assert.doesNotMatch(text, /\bdeploy\b|tcb|cloudbase|cloud functions deploy|upload-cloud/i);
  assert.match(text, /fetch-depth: 0/);
  assert.match(text, /persist-credentials: false/);
  assert.match(text, /package-cloud\.mjs[\s\S]*--verify-only/);
  assert.match(text, /go-version-file: go\.mod/);
  assert.match(text, /npm run validate/);
  assert.match(text, /npm test/);
  assert.match(text, /npm run e2e/);
  assert.match(text, /npm run build/);
  assert.match(text, /uploads?|upload-artifact@v4/);
  assert.match(text, /path: cloud-out\//);

  const ci = fs.readFileSync(path.join(ROOT, '.github/workflows/ci.yml'), 'utf8');
  assert.match(ci, /paths:\n(?:.*\n)*?\s+- "cloudfunctions\/\*\*"/);
  assert.match(ci, /paths:\n(?:.*\n)*?\s+- "maintenance\/\*\*"/);
});
