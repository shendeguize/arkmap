import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import {
  ROOT,
  isDevEnv,
  sanitizeReport,
  loadDeliveryConfig,
  parseDataVersion,
  classifyDataVersion,
  runReleaseReadiness,
} from '../scripts/release-readiness.mjs';

const execFileAsync = promisify(execFile);
const SCRIPT = path.join(ROOT, 'scripts/release-readiness.mjs');
const SNAPSHOT = path.join(ROOT, 'miniprogram/data');
const PAGES_DATA_URL = 'https://shendeguize.github.io/arkmap/map-data';
const LOCAL_VERSION = JSON.parse(
  fs.readFileSync(path.join(SNAPSHOT, 'manifest.json'), 'utf8')
).version;
const OLD_VERSION = '2026.12.25-aaaaaaaa';
const NEWER_VERSION = `${LOCAL_VERSION.split('-')[0] === '2026.12.26' ? '2026.12.27' : '2099.01.01'}-bbbbbbbb`;
const SAME_DATE_OTHER_HASH = `${LOCAL_VERSION.split('-')[0]}-cccccccc`;
const BAD_VERSION = '2026.12.27-nothex';

function sha256(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(value, null, 2) + '\n');
}

function makeDocs(deviceChecked = true, extraUnchecked = false) {
  const mark = (ok) => (ok ? 'x' : ' ');
  return [
    '# 上线检查清单',
    '',
    '## 提交审核前自检',
    '- [x] 配置与依赖已核对',
    extraUnchecked ? '- [ ] 额外待办项' : '- [x] 额外项已完成',
    `- [${mark(deviceChecked)}] 真机预览：附近、搜索、门店详情、投稿、来源、关于、隐私政策/用户协议链接`,
    `- [${mark(deviceChecked)}] 拒绝定位后仍可手动选城市和搜索`,
    '',
    '## 上线后',
    '- [ ] 上线后定期检查',
    '',
  ].join('\n');
}

/**
 * 构造一个最小交付仓库夹具，覆盖工具读取的全部本地文件。
 */
function makeFixture(t, {
  dataBaseUrl = '',
  cloudEnv = 'arkmap-prod-20261227',
  deviceChecked = true,
  extraUnchecked = false,
  cloudDeps = true,
  cloudVersionMismatch = false,
  checklist = true,
  autoReviewGuard = true,
} = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'arkmap-release-readiness-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(path.join(root, 'miniprogram/data'), { recursive: true });
  fs.writeFileSync(
    path.join(root, 'miniprogram/config.js'),
    `module.exports = ${JSON.stringify(
      {
        dataBaseUrl,
        cloudEnv,
        repoUrl: 'https://github.com/shendeguize/arkmap',
        siteUrl: 'https://shendeguize.github.io/arkmap',
        defaultCity: 'shanghai',
      },
      null,
      2
    )};\n`
  );
  writeJson(path.join(root, 'project.config.json'), {
    appid: 'wx1234567890abcdef',
    miniprogramRoot: 'miniprogram/',
  });
  writeJson(path.join(root, 'miniprogram/data/manifest.json'), { version: LOCAL_VERSION });
  // 复制真实小程序数据加载代码与内置包，使空地址夹具可独立探测内置兜底。
  fs.cpSync(path.join(ROOT, 'miniprogram/utils'), path.join(root, 'miniprogram/utils'), {
    recursive: true,
  });
  fs.copyFileSync(path.join(SNAPSHOT, 'bundled.js'), path.join(root, 'miniprogram/data/bundled.js'));
  writeJson(path.join(root, 'dist/manifest.json'), { version: LOCAL_VERSION });

  const fnDir = path.join(root, 'cloudfunctions/submitStoreIssue');
  fs.mkdirSync(fnDir, { recursive: true });
  for (const name of ['index.js', 'handler.js', 'lib.js', 'reservation.js']) {
    fs.writeFileSync(path.join(fnDir, name), '// fixture\n');
  }
  writeJson(path.join(fnDir, 'config.json'), {
    permissions: { openapi: ['security.msgSecCheck'] },
  });
  writeJson(path.join(fnDir, 'package.json'), {
    name: 'submit-store-issue',
    dependencies: { 'wx-server-sdk': '^2.6.3' },
  });
  if (cloudDeps) {
    writeJson(path.join(fnDir, 'package-lock.json'), {
      lockfileVersion: 3,
      packages: { 'node_modules/wx-server-sdk': { version: '2.7.2' } },
    });
    writeJson(path.join(fnDir, 'node_modules/wx-server-sdk/package.json'), {
      name: 'wx-server-sdk',
      version: cloudVersionMismatch ? '2.6.3' : '2.7.2',
    });
  }

  fs.mkdirSync(path.join(root, '.github/workflows'), { recursive: true });
  fs.writeFileSync(
    path.join(root, '.github/workflows/auto-review.yml'),
    [
      'name: Auto review',
      'on:',
      '  workflow_dispatch:',
      'jobs:',
      '  rollback:',
      "    if: github.event_name == 'workflow_dispatch'",
      '    runs-on: ubuntu-latest',
      '',
    ].join('\n')
  );
  fs.writeFileSync(
    path.join(root, '.github/workflows/issue-intake.yml'),
    autoReviewGuard
      ? [
          'name: Issue intake',
          'jobs:',
          '  intake:',
          '    runs-on: ubuntu-latest',
          '  auto-publish:',
          '    needs: intake',
          '    if: >-',
          "      github.event_name == 'issues' &&",
          "      (github.event.action == 'opened' || github.event.action == 'edited') &&",
          '      github.event.issue.pull_request == null &&',
          "      vars.ARKMAP_AUTO_REVIEW == '1'",
          '    runs-on: ubuntu-latest',
          '',
        ].join('\n')
      : [
          'name: Issue intake',
          'jobs:',
          '  intake:',
          '    runs-on: ubuntu-latest',
          '  auto-publish:',
          '    needs: intake',
          '    runs-on: ubuntu-latest',
          '',
        ].join('\n')
  );
  if (checklist) {
    fs.mkdirSync(path.join(root, 'docs'), { recursive: true });
    fs.writeFileSync(
      path.join(root, 'docs/launch-checklist.md'),
      makeDocs(deviceChecked, extraUnchecked)
    );
  }
  return root;
}

function startStaticServer(rootDir) {
  const server = http.createServer((req, res) => {
    const clean = decodeURIComponent(String(req.url || '/').split('?')[0]);
    const parts = clean.split('/').filter(Boolean);
    if (parts.some((p) => p === '..' || p === '.')) {
      res.writeHead(400).end('bad path');
      return;
    }
    const file = path.join(rootDir, ...parts);
    if (!file.startsWith(path.resolve(rootDir)) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
      res.writeHead(404, { 'content-type': 'text/plain' }).end('not found');
      return;
    }
    res.writeHead(200, { 'content-type': 'application/json' }).end(fs.readFileSync(file));
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      resolve({ server, baseUrl: `http://127.0.0.1:${server.address().port}` });
    });
  });
}

/**
 * 构造仅含 map-data/ 的临时站点，并返回其数据根（供改版本或直接交给静态服务器）。
 */
function makeSite(t, version = LOCAL_VERSION) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'arkmap-release-site-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const dataRoot = path.join(dir, 'map-data');
  fs.cpSync(SNAPSHOT, dataRoot, { recursive: true });
  if (version !== LOCAL_VERSION) rewriteVersion(dataRoot, version);
  return { siteDir: dir, dataRoot };
}

function rewriteVersion(dataRoot, version) {
  const manifestPath = path.join(dataRoot, 'manifest.json');
  const manifest = readJson(manifestPath);
  manifest.version = version;
  const cityPath = path.join(dataRoot, 'cities/shanghai.json');
  const city = readJson(cityPath);
  city.version = version;
  const cityBuf = Buffer.from(JSON.stringify(city, null, 2) + '\n');
  fs.writeFileSync(cityPath, cityBuf);
  manifest.cities.shanghai.version = version;
  manifest.cities.shanghai.sha256 = sha256(cityBuf);
  manifest.cities.shanghai.size = cityBuf.length;
  const catalogPath = path.join(dataRoot, 'catalog/boxes.json');
  const catalog = readJson(catalogPath);
  catalog.version = version;
  const catalogBuf = Buffer.from(JSON.stringify(catalog, null, 2) + '\n');
  fs.writeFileSync(catalogPath, catalogBuf);
  manifest.catalog.sha256 = sha256(catalogBuf);
  fs.writeFileSync(manifestPath, Buffer.from(JSON.stringify(manifest, null, 2) + '\n'));
}

test('实际运行：读取当前仓库配置，dev 环境/无真机证据等如实报告且不依赖 dataBaseUrl 默认值', async (t) => {
  const report = await runReleaseReadiness();
  const codes = report.blockers.map((item) => item.code);
  const actual = loadDeliveryConfig();
  assert.equal(report.ok, report.blockers.length === 0);
  assert.equal(report.readyForRelease, false);
  // 开发环境名称仅作为需管理员核实的人工项，不再作为阻塞项
  assert.ok(!codes.includes('CLOUD_ENV_DEV'));
  assert.ok(!codes.includes('CLOUD_ENV_DEV_MANUAL_REVIEW'));
  assert.ok(report.manual.some((item) => item.code === 'CLOUD_ENV_DEV_MANUAL_REVIEW'));
  assert.equal(report.config.dataBaseUrl, actual.dataBaseUrl);
  assert.equal(codes.includes('DATA_BASE_URL_EMPTY'), !actual.dataBaseUrl);
  assert.equal(report.verdict, report.blockers.length > 0 ? 'blocked' : 'not_ready');
  assert.equal(report.config.cloudEnvIsDev, true);
  // 脱敏：不出现完整 cloudEnv/AppID
  const raw = JSON.stringify(report);
  assert.ok(actual.cloudEnv.length > 0);
  assert.ok(!raw.includes(actual.cloudEnv));
  assert.ok(!raw.includes('wx67066e547e695b06'));
  // 未开启的选项归入 unknown，而非通过
  const unknownCodes = report.unknown.map((item) => item.code);
  assert.ok(unknownCodes.includes('AUTO_REVIEW_REMOTE_UNKNOWN'));
  assert.ok(unknownCodes.includes('MAP_DATA_ONLINE_UNCHECKED'));
  // 无真机证据：必须进入 manual
  assert.equal(report.deviceEvidence.present, false);
  assert.ok(report.manual.some((item) => item.code === 'REAL_DEVICE_EVIDENCE_MISSING'));
  // 自动审核本地护栏可正常识别
  assert.equal(report.autoReview.workflowPresent, true);
  assert.equal(report.autoReview.intakeWorkflowPresent, true);
  assert.equal(report.autoReview.switchInIntake, true);
  assert.equal(report.autoReview.defaultOffGuard, true);
  assert.ok(report.cloudFunction.lockPresent);
  assert.ok(report.mapData.expectedVersion);
  // 云函数依赖安装状态依赖本地 node_modules，用隔离夹具验证以免受干净副本影响
  const fixtureRoot = makeFixture(t, { dataBaseUrl: 'https://cdn.example.test/map-data' });
  const fixtureReport = await runReleaseReadiness({ root: fixtureRoot });
  assert.ok(fixtureReport.cloudFunction.installed);
  assert.equal(fixtureReport.cloudFunction.installed, '2.7.2');
});

test('CLI 输出机器可读脱敏 JSON，退出码与 ok 一致且当前不得报告 ready', async () => {
  let parsed = null;
  let exitCode = 0;
  try {
    const { stdout } = await execFileAsync(process.execPath, [SCRIPT]);
    parsed = JSON.parse(stdout);
  } catch (err) {
    exitCode = err.code;
    parsed = JSON.parse(err.stdout);
  }
  assert.equal(parsed.tool, 'release-readiness');
  assert.equal(parsed.readyForRelease, false);
  assert.notEqual(parsed.verdict, 'ready');
  assert.equal(exitCode, parsed.ok ? 0 : 1);
  assert.ok(Array.isArray(parsed.blockers));
  assert.ok(parsed.blockers.every((b) => typeof b.code === 'string' && b.code.length > 0));
  assert.ok(parsed.manual.some((m) => m.code === 'CLOUD_ENV_DEV_MANUAL_REVIEW'));
});

test('独立夹具：明确传入空 dataBaseUrl 时阻塞并验证内置兜底', async (t) => {
  const root = makeFixture(t, { dataBaseUrl: '' });
  const report = await runReleaseReadiness({ root, online: true });
  assert.equal(report.ok, false);
  assert.equal(report.readyForRelease, false);
  assert.equal(report.config.dataBaseUrl, '');
  assert.ok(report.blockers.some((b) => b.code === 'DATA_BASE_URL_EMPTY'));
  assert.ok(report.blockers.some((b) => b.code === 'BUILTIN_FALLBACK_USED'));
  assert.ok(report.unknown.some((u) => u.code === 'MAP_DATA_ONLINE_UNCHECKED'));
});

test('独立夹具：正式 Pages 数据地址配置可通过校验且不依赖网络', async (t) => {
  const root = makeFixture(t, { dataBaseUrl: PAGES_DATA_URL });
  const report = await runReleaseReadiness({ root });
  const codes = report.blockers.map((b) => b.code);
  assert.equal(report.config.dataBaseUrl, PAGES_DATA_URL);
  assert.ok(!codes.includes('DATA_BASE_URL_EMPTY'));
  assert.ok(!codes.includes('DATA_BASE_URL_INVALID'));
  assert.ok(
    report.checks.some(
      (c) => c.name === 'map-data-config' && c.status === 'pass' && c.detail.includes(PAGES_DATA_URL)
    )
  );
  assert.equal(report.mapData.onlineChecked, false);
  assert.ok(report.unknown.some((u) => u.code === 'MAP_DATA_ONLINE_UNCHECKED'));
  assert.equal(report.readyForRelease, false);
});

test('正例模拟：配置完整、线上契约匹配、自动审核启用且真机已验收 → ready', async (t) => {
  const { siteDir } = makeSite(t);
  const { server, baseUrl } = await startStaticServer(siteDir);
  t.after(() => server.close());
  const root = makeFixture(t, { dataBaseUrl: `${baseUrl}/map-data` });
  let githubRepo = '';
  const report = await runReleaseReadiness({
    root,
    online: true,
    checkGithub: true,
    githubRunner: async (repo) => {
      githubRepo = repo;
      return '1';
    },
  });
  assert.equal(report.ok, true, JSON.stringify(report.blockers));
  assert.equal(report.readyForRelease, true);
  assert.equal(report.verdict, 'ready');
  assert.equal(report.blockers.length, 0);
  assert.equal(report.manual.length, 0, JSON.stringify(report.manual));
  assert.equal(report.unknown.length, 0, JSON.stringify(report.unknown));
  assert.equal(report.mapData.onlineChecked, true);
  assert.equal(report.mapData.version, LOCAL_VERSION);
  assert.equal(report.mapData.stale, false);
  assert.equal(report.autoReview.remote.enabled, true);
  assert.equal(githubRepo, 'shendeguize/arkmap');
  assert.equal(report.deviceEvidence.present, true);
  assert.equal(report.config.cloudEnvIsDev, false);
});

test('真机证据缺失：即使其他检查全通过也不得报告可上线', async (t) => {
  const { siteDir } = makeSite(t);
  const { server, baseUrl } = await startStaticServer(siteDir);
  t.after(() => server.close());
  const root = makeFixture(t, { dataBaseUrl: `${baseUrl}/map-data`, deviceChecked: false });
  const report = await runReleaseReadiness({
    root,
    online: true,
    checkGithub: true,
    githubRunner: async () => '1',
  });
  assert.equal(report.ok, true, '自动检查本身可以通过');
  assert.equal(report.readyForRelease, false);
  assert.equal(report.verdict, 'not_ready');
  assert.ok(report.manual.some((item) => item.code === 'REAL_DEVICE_EVIDENCE_MISSING'));
  assert.equal(report.deviceEvidence.present, false);
});

test('拒绝旧数据：线上 map-data 版本落后于本地交付版本 → MAP_DATA_VERSION_STALE', async (t) => {
  const { siteDir } = makeSite(t, OLD_VERSION);
  const { server, baseUrl } = await startStaticServer(siteDir);
  t.after(() => server.close());
  const root = makeFixture(t, { dataBaseUrl: `${baseUrl}/map-data` });
  const report = await runReleaseReadiness({ root, online: true });
  assert.equal(report.ok, false);
  assert.equal(report.readyForRelease, false);
  assert.ok(report.blockers.some((b) => b.code === 'MAP_DATA_VERSION_STALE'));
  assert.equal(report.mapData.version, OLD_VERSION);
  assert.equal(report.mapData.expectedVersion, LOCAL_VERSION);
  assert.equal(report.mapData.stale, true);
});

test('放行更新数据：线上 map-data 版本新于本地且契约通过 → 不阻塞且可 ready', async (t) => {
  const { siteDir } = makeSite(t, NEWER_VERSION);
  const { server, baseUrl } = await startStaticServer(siteDir);
  t.after(() => server.close());
  const root = makeFixture(t, { dataBaseUrl: `${baseUrl}/map-data` });
  const report = await runReleaseReadiness({
    root,
    online: true,
    checkGithub: true,
    githubRunner: async () => '1',
  });
  assert.equal(report.ok, true, JSON.stringify(report.blockers));
  assert.equal(report.readyForRelease, true);
  assert.equal(report.verdict, 'ready');
  assert.equal(report.mapData.version, NEWER_VERSION);
  assert.equal(report.mapData.expectedVersion, LOCAL_VERSION);
  assert.equal(report.mapData.stale, false);
  assert.equal(report.mapData.remoteNewer, true);
  assert.ok(!report.blockers.some((b) => /MAP_DATA_VERSION/.test(b.code)));
  assert.ok(
    report.checks.some(
      (c) => c.name === 'map-data-online' && c.status === 'pass' && c.detail.includes('新于本地交付')
    )
  );
});

test('拒绝同日期不明差异：线上与本地同日期但哈希不同 → MAP_DATA_VERSION_AMBIGUOUS', async (t) => {
  const { siteDir } = makeSite(t, SAME_DATE_OTHER_HASH);
  const { server, baseUrl } = await startStaticServer(siteDir);
  t.after(() => server.close());
  const root = makeFixture(t, { dataBaseUrl: `${baseUrl}/map-data` });
  const report = await runReleaseReadiness({ root, online: true });
  assert.equal(report.ok, false);
  assert.equal(report.readyForRelease, false);
  assert.ok(report.blockers.some((b) => b.code === 'MAP_DATA_VERSION_AMBIGUOUS'));
  assert.equal(report.mapData.stale, null);
  assert.equal(report.mapData.remoteNewer, false);
});

test('拒绝坏格式：线上 map-data 版本不符合 YYYY.MM.DD-<8位hex> → MAP_DATA_VERSION_INVALID', async (t) => {
  const { siteDir } = makeSite(t, BAD_VERSION);
  const { server, baseUrl } = await startStaticServer(siteDir);
  t.after(() => server.close());
  const root = makeFixture(t, { dataBaseUrl: `${baseUrl}/map-data` });
  const report = await runReleaseReadiness({ root, online: true });
  assert.equal(report.ok, false);
  assert.equal(report.readyForRelease, false);
  assert.ok(report.blockers.some((b) => b.code === 'MAP_DATA_VERSION_INVALID'));
  assert.equal(report.mapData.version, BAD_VERSION);
  assert.equal(report.mapData.stale, null);
  assert.equal(parseDataVersion(BAD_VERSION), null);
  assert.equal(parseDataVersion('2026.02.30-aaaaaaaa'), null);
  assert.equal(parseDataVersion(LOCAL_VERSION)?.hash.length, 8);
  assert.equal(classifyDataVersion(NEWER_VERSION, LOCAL_VERSION).status, 'newer');
  assert.equal(classifyDataVersion(OLD_VERSION, LOCAL_VERSION).status, 'older');
  assert.equal(classifyDataVersion(SAME_DATE_OTHER_HASH, LOCAL_VERSION).status, 'ambiguous');
  assert.equal(classifyDataVersion(LOCAL_VERSION, LOCAL_VERSION).status, 'equal');
  assert.equal(classifyDataVersion(BAD_VERSION, LOCAL_VERSION).status, 'invalid');
});

test('开发环境仅作人工核实项：其余全通过也不得报告 ready；缺配置仍阻塞', async (t) => {
  const { siteDir } = makeSite(t);
  const { server, baseUrl } = await startStaticServer(siteDir);
  t.after(() => server.close());
  const devRoot = makeFixture(t, {
    dataBaseUrl: `${baseUrl}/map-data`,
    cloudEnv: 'arkmap-dev-d1giz80ck7d946161',
  });
  const devReport = await runReleaseReadiness({
    root: devRoot,
    online: true,
    checkGithub: true,
    githubRunner: async () => '1',
  });
  assert.equal(devReport.ok, true, JSON.stringify(devReport.blockers));
  assert.equal(devReport.readyForRelease, false);
  assert.equal(devReport.verdict, 'not_ready');
  assert.ok(!devReport.blockers.some((b) => /CLOUD_ENV/.test(b.code)));
  const devManual = devReport.manual.find((m) => m.code === 'CLOUD_ENV_DEV_MANUAL_REVIEW');
  assert.ok(devManual, '开发环境名称必须进入人工核实项');
  assert.ok(devManual.detail.includes('管理员人工核实'));
  assert.ok(!devManual.detail.includes('必须新建生产环境'));
  assert.equal(devReport.config.cloudEnvIsDev, true);
  assert.ok(!JSON.stringify(devReport).includes('arkmap-dev-d1giz80ck7d946161'));

  const emptyRoot = makeFixture(t, { dataBaseUrl: `${baseUrl}/map-data`, cloudEnv: '' });
  const emptyReport = await runReleaseReadiness({ root: emptyRoot, online: true });
  assert.equal(emptyReport.ok, false);
  assert.ok(emptyReport.blockers.some((b) => b.code === 'CLOUD_ENV_EMPTY'));
});

test('拒绝契约失败/回退：线上缺少 manifest 回退内置 → MAP_DATA_FALLBACK', async (t) => {
  const emptySite = fs.mkdtempSync(path.join(os.tmpdir(), 'arkmap-release-empty-'));
  t.after(() => fs.rmSync(emptySite, { recursive: true, force: true }));
  const { server, baseUrl } = await startStaticServer(emptySite);
  t.after(() => server.close());
  const root = makeFixture(t, { dataBaseUrl: `${baseUrl}/map-data` });
  const report = await runReleaseReadiness({ root, online: true });
  assert.equal(report.ok, false);
  assert.ok(report.blockers.some((b) => b.code === 'MAP_DATA_FALLBACK'));
  assert.equal(report.mapData.version, null);
  assert.ok(report.mapData.errors.some((item) => /source=bundled/.test(item)));
});

test('未配置与未知：空地址、未开启只读检查、远端查询失败均明确标注', async (t) => {
  const root = makeFixture(t, { dataBaseUrl: '' });
  const report = await runReleaseReadiness({ root, online: true });
  assert.equal(report.ok, false);
  assert.ok(report.blockers.some((b) => b.code === 'DATA_BASE_URL_EMPTY'));
  assert.ok(report.unknown.some((u) => u.code === 'MAP_DATA_ONLINE_UNCHECKED'));
  assert.ok(report.unknown.some((u) => u.code === 'AUTO_REVIEW_REMOTE_UNKNOWN'));

  const root2 = makeFixture(t, { dataBaseUrl: 'http://127.0.0.1:1/map-data' });
  const report2 = await runReleaseReadiness({
    root: root2,
    checkGithub: true,
    githubRunner: async () => {
      throw new Error('gh not logged in: token=ghp_shouldnotleak123456');
    },
  });
  assert.ok(report2.unknown.some((u) => u.code === 'AUTO_REVIEW_REMOTE_UNKNOWN'));
  assert.equal(report2.autoReview.remote.enabled, null);
  const raw2 = JSON.stringify(report2);
  assert.ok(!raw2.includes('ghp_shouldnotleak123456'), '错误信息中的令牌必须脱敏');
  assert.ok(raw2.includes('[REDACTED]'));
});

test('云函数依赖包与工作流护栏缺失/不一致均阻塞', async (t) => {
  const root = makeFixture(t, {
    dataBaseUrl: 'https://cdn.example.test/map-data',
    cloudDeps: false,
    autoReviewGuard: false,
  });
  const report = await runReleaseReadiness({ root });
  const codes = report.blockers.map((b) => b.code);
  assert.ok(codes.includes('CLOUD_DEPS_LOCK_MISSING'));
  assert.ok(codes.includes('CLOUD_DEPS_MISSING'));
  assert.ok(codes.includes('AUTO_REVIEW_GUARD_MISSING'));

  const root2 = makeFixture(t, {
    dataBaseUrl: 'https://cdn.example.test/map-data',
    cloudVersionMismatch: true,
  });
  const report2 = await runReleaseReadiness({ root: root2 });
  assert.ok(report2.blockers.some((b) => b.code === 'CLOUD_DEPS_VERSION_MISMATCH'));
});

test('自动审核开关护栏必须在 issue-intake.yml 的 auto-publish：auto-review.yml 单独有开关不通过', async (t) => {
  const root = makeFixture(t, { dataBaseUrl: 'https://cdn.example.test/map-data' });
  // 仅 auto-review.yml 带开关、issue-intake.yml 缺少护栏 → 仍阻塞。
  fs.writeFileSync(
    path.join(root, '.github/workflows/auto-review.yml'),
    "name: Auto review\njobs:\n  rollback:\n    if: vars.ARKMAP_AUTO_REVIEW == '1'\n"
  );
  fs.writeFileSync(
    path.join(root, '.github/workflows/issue-intake.yml'),
    [
      'name: Issue intake',
      'jobs:',
      '  intake:',
      '    runs-on: ubuntu-latest',
      '  auto-publish:',
      '    needs: intake',
      '    runs-on: ubuntu-latest',
      '',
    ].join('\n')
  );
  const report = await runReleaseReadiness({ root });
  assert.equal(report.ok, false);
  assert.equal(report.autoReview.switchInIntake, true);
  assert.equal(report.autoReview.defaultOffGuard, false);
  assert.ok(report.blockers.some((b) => b.code === 'AUTO_REVIEW_GUARD_MISSING'));
  assert.ok(report.blockers.find((b) => b.code === 'AUTO_REVIEW_GUARD_MISSING').detail.includes('vars.ARKMAP_AUTO_REVIEW'));

  // 缺少 auto-publish job 同样阻塞。
  fs.writeFileSync(
    path.join(root, '.github/workflows/issue-intake.yml'),
    'name: Issue intake\njobs:\n  intake:\n    runs-on: ubuntu-latest\n'
  );
  const report2 = await runReleaseReadiness({ root });
  assert.equal(report2.autoReview.switchInIntake, false);
  assert.ok(report2.blockers.some((b) => b.code === 'AUTO_REVIEW_GUARD_MISSING'));
});

test('脱敏与开发环境判定工具函数', () => {
  assert.equal(isDevEnv('arkmap-dev-d1giz80ck7d946161'), true);
  assert.equal(isDevEnv('arkmap-prod-20261227'), false);
  assert.equal(isDevEnv(''), false);

  const cleaned = sanitizeReport({
    ok: false,
    token: 'raw-token-value',
    detail: 'Authorization: Bearer abcdefgh12345678，token ghp_abcdefghij123456，电话 13800138000',
    nested: { password: 'p@ss', note: 'sk-abcdefghijklmnop' },
  });
  const text = JSON.stringify(cleaned);
  assert.ok(!text.includes('raw-token-value'));
  assert.ok(!text.includes('p@ss'));
  assert.ok(!text.includes('abcdefgh12345678'));
  assert.ok(!text.includes('ghp_abcdefghij123456'));
  assert.ok(!text.includes('13800138000'));
  assert.ok(!text.includes('sk-abcdefghijklmnop'));
  assert.ok(text.includes('[REDACTED]'));
});
