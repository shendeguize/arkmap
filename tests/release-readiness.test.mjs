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
  parseLaunchChecklist,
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
const FIXED_DEV_CLOUD_ENV = 'arkmap-dev-d1giz80ck7d946161';
const FIXED_NON_DEV_CLOUD_ENV = 'arkmap-prod-20261227';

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

function makeDeviceItem(id, { checked = false, status = 'pending', text = '真机验收' } = {}) {
  return `- [${checked ? 'x' : ' '}] ${text} <!-- device:${id} status:${status} -->`;
}

/**
 * 独立于被测 parseLaunchChecklist 读取真实清单中的结构化真机标记，避免自证。
 */
function readDeviceMarkersIndependently(text) {
  const markers = [];
  let postLaunch = false;
  for (const line of String(text).split(/\r?\n/)) {
    const heading = line.match(/^##\s+(.+?)\s*$/);
    if (heading) {
      postLaunch = /上线后/.test(heading[1]);
      continue;
    }
    if (postLaunch) continue;
    const item = line.match(/^- \[( |x|X)\]\s+(.*)$/);
    if (!item) continue;
    const checked = item[1].toLowerCase() === 'x';
    for (const match of item[2].matchAll(/<!--\s*device:([A-Za-z0-9_-]+)\s+status:([A-Za-z0-9_-]+)\s*-->/gi)) {
      markers.push({ id: match[1].toLowerCase(), status: match[2].toLowerCase(), checked });
    }
  }
  return markers;
}

function summarizeIndependentMarkers(markers) {
  const validIds = ['cloud', 'preview', 'denied'];
  const uniqueIds = new Set(markers.map((marker) => marker.id));
  const invalid = markers.filter(
    (marker) => !validIds.includes(marker.id) || !['pending', 'pass'].includes(marker.status)
  );
  const verified = markers.filter(
    (marker) => validIds.includes(marker.id) && marker.checked && marker.status === 'pass'
  );
  return {
    count: markers.length,
    verifiedCount: verified.length,
    pendingCount: markers.length - verified.length,
    present:
      markers.length === validIds.length &&
      uniqueIds.size === validIds.length &&
      invalid.length === 0 &&
      verified.length === validIds.length,
  };
}

function makeDocs(deviceChecked = true, extraUnchecked = false, extraLines = []) {
  const state = deviceChecked ? { checked: true, status: 'pass' } : { checked: false, status: 'pending' };
  return [
    '# 上线检查清单',
    '',
    '## 提交审核前自检',
    '- [x] 配置与依赖已核对',
    extraUnchecked ? '- [ ] 额外待办项' : '- [x] 额外项已完成',
    makeDeviceItem('preview', { ...state, text: '真机预览：附近、搜索、门店详情、投稿、来源、关于、隐私政策/用户协议链接' }),
    makeDeviceItem('denied', { ...state, text: '拒绝定位后仍可手动选城市和搜索' }),
    makeDeviceItem('cloud', { ...state, text: '真机 callFunction 验收' }),
    ...extraLines,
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
  checklistText = null,
  autoReviewGuard = true,
  dataCloudFunction = 'getMapData',
  mapCloudFunction = true,
  mapCloudFunctionDeps = {},
  mapCloudFunctionFiles = ['index.js', 'lib.js', 'package.json'],
  locationCode = '',
  appJson = { pages: ['pages/nearby/nearby'], window: {} },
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
        ...(dataCloudFunction === null ? {} : { dataCloudFunction }),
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
  writeJson(path.join(root, 'miniprogram/app.json'), appJson);
  if (locationCode) {
    fs.mkdirSync(path.join(root, 'miniprogram/pages/nearby'), { recursive: true });
    fs.writeFileSync(path.join(root, 'miniprogram/pages/nearby/nearby.js'), locationCode);
  }
  const mapFnDir = path.join(root, 'cloudfunctions/getMapData');
  if (mapCloudFunction) {
    fs.mkdirSync(mapFnDir, { recursive: true });
    for (const name of mapCloudFunctionFiles) {
      if (name === 'package.json') {
        writeJson(path.join(mapFnDir, name), {
          name: 'get-map-data',
          version: '0.1.0',
          private: true,
          main: 'index.js',
          dependencies: mapCloudFunctionDeps,
        });
      } else {
        fs.writeFileSync(path.join(mapFnDir, name), '// fixture\n');
      }
    }
  }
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
      checklistText !== null ? checklistText : makeDocs(deviceChecked, extraUnchecked)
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

test('实际运行：读取当前仓库配置，按实际环境/无真机证据等如实报告且不依赖 dataBaseUrl 默认值', async (t) => {
  const report = await runReleaseReadiness();
  const codes = report.blockers.map((item) => item.code);
  const actual = loadDeliveryConfig();
  const actualIsDev = isDevEnv(actual.cloudEnv);
  const expectedCloudEnvStatus = !actual.cloudEnv ? 'fail' : actualIsDev ? 'manual' : 'pass';
  const expectedCloudEnvCode =
    expectedCloudEnvStatus === 'fail'
      ? 'CLOUD_ENV_EMPTY'
      : expectedCloudEnvStatus === 'manual'
        ? 'CLOUD_ENV_DEV_MANUAL_REVIEW'
        : undefined;
  assert.equal(report.ok, report.blockers.length === 0);
  // ready 与否由本次报告的 ok/manual/unknown/真机证据共同决定，不绑定真实仓库当前状态。
  assert.equal(
    report.readyForRelease,
    report.ok && report.manual.length === 0 && report.unknown.length === 0 && report.deviceEvidence.present
  );
  // 开发环境名称仅作为需管理员核实的人工项，不再作为阻塞项；断言随实际配置推导，不绑定 dev。
  assert.ok(!codes.includes('CLOUD_ENV_DEV'));
  assert.ok(!codes.includes('CLOUD_ENV_DEV_MANUAL_REVIEW'));
  assert.equal(
    report.manual.some((item) => item.code === 'CLOUD_ENV_DEV_MANUAL_REVIEW'),
    expectedCloudEnvStatus === 'manual'
  );
  const cloudEnvCheck = report.checks.find((check) => check.name === 'cloud-env');
  assert.ok(cloudEnvCheck);
  assert.equal(cloudEnvCheck.status, expectedCloudEnvStatus);
  assert.equal(cloudEnvCheck.code, expectedCloudEnvCode);
  assert.equal(report.config.dataBaseUrl, actual.dataBaseUrl);
  assert.equal(codes.includes('DATA_BASE_URL_EMPTY'), !actual.dataBaseUrl);
  assert.equal(
    report.verdict,
    report.blockers.length > 0 ? 'blocked' : report.readyForRelease ? 'ready' : 'not_ready'
  );
  assert.equal(report.config.cloudEnvIsDev, actualIsDev);
  // 脱敏：不出现完整 cloudEnv/AppID
  const raw = JSON.stringify(report);
  assert.ok(actual.cloudEnv.length > 0);
  assert.ok(!raw.includes(actual.cloudEnv));
  assert.ok(!raw.includes('wx67066e547e695b06'));
  // 未开启的选项归入 unknown，而非通过
  const unknownCodes = report.unknown.map((item) => item.code);
  assert.ok(unknownCodes.includes('AUTO_REVIEW_REMOTE_UNKNOWN'));
  assert.ok(unknownCodes.includes('MAP_DATA_ONLINE_UNCHECKED'));
  // 真机证据：用独立标记解析推导预期，不依赖被测函数自证，也不硬编码当前未验收状态。
  const actualChecklistText = fs.readFileSync(path.join(ROOT, 'docs/launch-checklist.md'), 'utf8');
  const expectedDevice = summarizeIndependentMarkers(readDeviceMarkersIndependently(actualChecklistText));
  assert.equal(report.deviceEvidence.present, expectedDevice.present);
  assert.equal(report.deviceEvidence.pending.length, expectedDevice.pendingCount);
  if (expectedDevice.present) {
    assert.ok(!report.manual.some((item) => item.code === 'REAL_DEVICE_EVIDENCE_MISSING'));
  } else {
    assert.ok(report.manual.some((item) => item.code === 'REAL_DEVICE_EVIDENCE_MISSING'));
  }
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
  assert.equal(
    parsed.readyForRelease,
    parsed.ok && parsed.manual.length === 0 && parsed.unknown.length === 0 && parsed.deviceEvidence.present
  );
  assert.equal(parsed.verdict, parsed.readyForRelease ? 'ready' : parsed.ok ? 'not_ready' : 'blocked');
  assert.ok(parsed.unknown.some((u) => u.code === 'MAP_DATA_ONLINE_UNCHECKED'));
  assert.equal(exitCode, parsed.ok ? 0 : 1);
  assert.ok(Array.isArray(parsed.blockers));
  assert.ok(parsed.blockers.every((b) => typeof b.code === 'string' && b.code.length > 0));
  const actualIsDev = isDevEnv(loadDeliveryConfig().cloudEnv);
  assert.equal(parsed.manual.some((m) => m.code === 'CLOUD_ENV_DEV_MANUAL_REVIEW'), actualIsDev);
  assert.equal(parsed.config.cloudEnvIsDev, actualIsDev);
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

test('结构化标记：仅勾选但 status:pending 或模拟器/无标记文本不得作为真机证据', async (t) => {
  const { siteDir } = makeSite(t);
  const { server, baseUrl } = await startStaticServer(siteDir);
  t.after(() => server.close());
  const docs = [
    '# 上线检查清单',
    '',
    '## 提交审核前自检',
    '- [x] 配置与依赖已核对',
    '- [x] 真机预览：附近、搜索、门店详情、投稿、来源、关于、隐私政策/用户协议链接（未验收；模拟器仅覆盖只读浏览）',
    '- [x] 只读云函数通道核对（独立副本模拟器 callFunction 与页面冷启动实测成功；真机未验收）',
    makeDeviceItem('preview', { checked: true, status: 'pending', text: '真机预览（模拟器通过）' }),
    makeDeviceItem('denied', { checked: true, status: 'pending', text: '拒绝定位后手动选城市（模拟器结果不替代真机）' }),
    makeDeviceItem('cloud', { checked: true, status: 'pending', text: '真机 callFunction（仅 Node mock 通过）' }),
    '',
    '## 上线后',
    '- [ ] 上线后定期检查',
    '',
  ].join('\n');
  const root = makeFixture(t, { dataBaseUrl: `${baseUrl}/map-data`, checklistText: docs });
  const parsed = parseLaunchChecklist(root);
  assert.equal(parsed.deviceItems.length, 3);
  assert.ok(parsed.deviceItems.every((item) => item.checked && item.status === 'pending' && !item.verified));
  assert.equal(parsed.present, false);
  assert.ok(!parsed.deviceItems.some((item) => item.text.includes('只读云函数通道核对')));
  const report = await runReleaseReadiness({
    root,
    online: true,
    checkGithub: true,
    githubRunner: async () => '1',
  });
  assert.equal(report.ok, true, JSON.stringify(report.blockers));
  assert.equal(report.readyForRelease, false);
  assert.equal(report.verdict, 'not_ready');
  assert.equal(report.deviceEvidence.present, false);
  assert.equal(report.deviceEvidence.checked.length, 0);
  assert.equal(report.deviceEvidence.pending.length, 3);
  assert.ok(report.manual.some((item) => item.code === 'REAL_DEVICE_EVIDENCE_MISSING'));
  assert.ok(!report.checks.some((c) => c.name === 'device-evidence' && c.status === 'pass'));
});

test('结构化标记：三项完成（唯一、已勾选且 status:pass）才通过', async (t) => {
  const { siteDir } = makeSite(t);
  const { server, baseUrl } = await startStaticServer(siteDir);
  t.after(() => server.close());
  const cleanDocs = [
    '# 上线检查清单',
    '',
    '## 提交审核前自检',
    '- [x] 配置与依赖已核对',
    makeDeviceItem('preview', { checked: true, status: 'pass', text: '真机预览：附近、搜索、门店详情、投稿、来源、关于、隐私政策/用户协议链接（2026-12-27 iPhone 15 实测通过）' }),
    makeDeviceItem('denied', { checked: true, status: 'pass', text: '拒绝定位后仍可手动选城市和搜索（真机验收通过）' }),
    makeDeviceItem('cloud', { checked: true, status: 'pass', text: '真机 callFunction 验收（真机实测成功）' }),
    '',
    '## 上线后',
    '- [ ] 上线后定期检查',
    '',
  ].join('\n');
  const cleanRoot = makeFixture(t, { dataBaseUrl: `${baseUrl}/map-data`, checklistText: cleanDocs });
  const cleanParsed = parseLaunchChecklist(cleanRoot);
  assert.equal(cleanParsed.deviceItems.length, 3);
  assert.ok(cleanParsed.deviceItems.every((item) => item.verified));
  assert.equal(cleanParsed.present, true);
  assert.deepEqual(cleanParsed.missing, []);
  assert.deepEqual(cleanParsed.duplicates, []);
  const cleanReport = await runReleaseReadiness({
    root: cleanRoot,
    online: true,
    checkGithub: true,
    githubRunner: async () => '1',
  });
  assert.equal(cleanReport.readyForRelease, true, JSON.stringify(cleanReport.manual));
  assert.equal(cleanReport.deviceEvidence.checked.length, 3);
  assert.equal(cleanReport.deviceEvidence.pending.length, 0);

  // 仅部分真机项通过：其余仍进入 pending 且不得 ready。
  const partialDocs = cleanDocs.replace(
    makeDeviceItem('cloud', { checked: true, status: 'pass', text: '真机 callFunction 验收（真机实测成功）' }),
    makeDeviceItem('cloud', { checked: false, status: 'pending', text: '真机 callFunction 验收（待真机执行）' })
  );
  const partialRoot = makeFixture(t, { dataBaseUrl: `${baseUrl}/map-data`, checklistText: partialDocs });
  const partialParsed = parseLaunchChecklist(partialRoot);
  assert.equal(partialParsed.present, false);
  assert.equal(partialParsed.deviceItems.filter((item) => item.verified).length, 2);
  const partialReport = await runReleaseReadiness({
    root: partialRoot,
    online: true,
    checkGithub: true,
    githubRunner: async () => '1',
  });
  assert.equal(partialReport.readyForRelease, false);
  assert.equal(partialReport.deviceEvidence.present, false);
  assert.equal(partialReport.deviceEvidence.checked.length, 2);
  assert.equal(partialReport.deviceEvidence.pending.length, 1);
});

test('结构化标记：缺项、重复、仅勾选不通过', async (t) => {
  const { siteDir } = makeSite(t);
  const { server, baseUrl } = await startStaticServer(siteDir);
  t.after(() => server.close());

  const runDocs = async (docs) => {
    const root = makeFixture(t, { dataBaseUrl: `${baseUrl}/map-data`, checklistText: docs });
    const parsed = parseLaunchChecklist(root);
    const report = await runReleaseReadiness({
      root,
      online: true,
      checkGithub: true,
      githubRunner: async () => '1',
    });
    return { parsed, report };
  };
  const header = ['# 上线检查清单', '', '## 提交审核前自检', '- [x] 配置与依赖已核对'];
  const footer = ['', '## 上线后', '- [ ] 上线后定期检查', ''];

  // 缺项：只有两项。
  const missingDocs = [
    ...header,
    makeDeviceItem('preview', { checked: true, status: 'pass' }),
    makeDeviceItem('denied', { checked: true, status: 'pass' }),
    ...footer,
  ].join('\n');
  const missing = await runDocs(missingDocs);
  assert.deepEqual(missing.parsed.missing, ['cloud']);
  assert.equal(missing.parsed.present, false);
  assert.equal(missing.report.readyForRelease, false);
  assert.equal(missing.report.deviceEvidence.present, false);
  assert.ok(missing.report.manual.some((item) => item.code === 'REAL_DEVICE_EVIDENCE_MISSING'));

  // 重复：同一 device 标记出现两次。
  const duplicateDocs = [
    ...header,
    makeDeviceItem('preview', { checked: true, status: 'pass' }),
    makeDeviceItem('preview', { checked: true, status: 'pass' }),
    makeDeviceItem('denied', { checked: true, status: 'pass' }),
    makeDeviceItem('cloud', { checked: true, status: 'pass' }),
    ...footer,
  ].join('\n');
  const duplicate = await runDocs(duplicateDocs);
  assert.deepEqual(duplicate.parsed.duplicates, ['preview']);
  assert.equal(duplicate.parsed.present, false);
  assert.equal(duplicate.report.readyForRelease, false);
  assert.equal(duplicate.report.deviceEvidence.present, false);
  assert.deepEqual(duplicate.report.deviceEvidence.duplicates, ['preview']);

  // 仅勾选：status 仍为 pending。
  const checkedOnlyDocs = [
    ...header,
    makeDeviceItem('preview', { checked: true, status: 'pass' }),
    makeDeviceItem('denied', { checked: true, status: 'pass' }),
    makeDeviceItem('cloud', { checked: true, status: 'pending' }),
    ...footer,
  ].join('\n');
  const checkedOnly = await runDocs(checkedOnlyDocs);
  assert.equal(checkedOnly.parsed.present, false);
  assert.equal(checkedOnly.parsed.deviceItems.filter((item) => item.verified).length, 2);
  assert.equal(checkedOnly.report.readyForRelease, false);
  assert.equal(checkedOnly.report.deviceEvidence.checked.length, 2);
  assert.equal(checkedOnly.report.deviceEvidence.pending.length, 1);

  // status:pass 但未勾选：不通过。
  const uncheckedPassDocs = [
    ...header,
    makeDeviceItem('preview', { checked: true, status: 'pass' }),
    makeDeviceItem('denied', { checked: true, status: 'pass' }),
    makeDeviceItem('cloud', { checked: false, status: 'pass' }),
    ...footer,
  ].join('\n');
  const uncheckedPass = await runDocs(uncheckedPassDocs);
  assert.equal(uncheckedPass.parsed.present, false);
  assert.equal(uncheckedPass.report.readyForRelease, false);

  // 清单空缺（无任何标记）：不得通过。
  const emptyDocs = [...header, ...footer].join('\n');
  const empty = await runDocs(emptyDocs);
  assert.equal(empty.parsed.present, false);
  assert.deepEqual(empty.parsed.missing, ['cloud', 'preview', 'denied']);
  assert.equal(empty.report.readyForRelease, false);
  assert.equal(empty.report.deviceEvidence.present, false);
  assert.ok(empty.report.manual.some((item) => item.code === 'REAL_DEVICE_EVIDENCE_MISSING'));
});

test('实际仓库清单：历史模拟器记录不参与，三项标记唯一且按实际标记状态推导', async (t) => {
  const checklistPath = path.join(ROOT, 'docs/launch-checklist.md');
  const actualText = fs.readFileSync(checklistPath, 'utf8');
  const parsed = parseLaunchChecklist();
  assert.ok(parsed);

  // 历史模拟器记录（已勾选、只说明模拟器验证、无结构化标记）不应被当作真机待办或证据。
  const historyLine = actualText
    .split(/\r?\n/)
    .find((line) => /^- \[x\]/.test(line) && line.includes('只读云函数通道核对'));
  assert.ok(historyLine, '实际清单应保留历史只读云函数通道核对记录');
  assert.ok(!/device:/.test(historyLine), '历史模拟器记录不应带结构化标记');
  assert.ok(!parsed.deviceItems.some((item) => item.text.includes('只读云函数通道核对')));
  assert.ok(!parsed.unchecked.some((item) => item.text.includes('只读云函数通道核对')));

  // 真实清单：三项标记齐全且唯一；通过状态由独立标记解析推导，不硬编码当前未验收，也不以被测函数自证。
  const independentMarkers = readDeviceMarkersIndependently(actualText);
  const independentSummary = summarizeIndependentMarkers(independentMarkers);
  assert.equal(parsed.deviceItems.length, independentSummary.count);
  assert.equal(parsed.deviceItems.length, 3);
  assert.deepEqual(parsed.deviceItems.map((item) => item.deviceId).sort(), ['cloud', 'denied', 'preview']);
  assert.deepEqual(parsed.missing, []);
  assert.deepEqual(parsed.duplicates, []);
  assert.ok(parsed.deviceItems.every((item) => item.validId && item.validStatus));
  for (const item of parsed.deviceItems) {
    assert.equal(item.verified, item.checked && item.status === 'pass');
  }
  const verifiedCount = parsed.deviceItems.filter((item) => item.verified).length;
  assert.equal(verifiedCount, independentSummary.verifiedCount);
  assert.equal(parsed.present, independentSummary.present);
  assert.equal(parsed.present, verifiedCount === 3);

  // 严格 pending 场景放在固定夹具中验证（与真实清单当前状态解耦）。
  const strictPendingDocs = makeDocs(false);
  const strictPendingRoot = makeFixture(t, {
    dataBaseUrl: 'https://cdn.example.test/map-data',
    checklistText: strictPendingDocs,
  });
  const strictPendingParsed = parseLaunchChecklist(strictPendingRoot);
  assert.equal(strictPendingParsed.deviceItems.length, 3);
  assert.ok(
    strictPendingParsed.deviceItems.every(
      (item) => item.status === 'pending' && !item.checked && !item.verified
    )
  );
  assert.equal(strictPendingParsed.present, false);
  const strictPendingReport = await runReleaseReadiness({ root: strictPendingRoot });
  assert.equal(strictPendingReport.deviceEvidence.present, false);
  assert.equal(strictPendingReport.deviceEvidence.checked.length, 0);
  assert.equal(strictPendingReport.deviceEvidence.pending.length, 3);
  assert.ok(strictPendingReport.manual.some((item) => item.code === 'REAL_DEVICE_EVIDENCE_MISSING'));

  // 在全新临时副本中把全部结构化标记更新为 pass 并勾选（不修改原仓清单）。
  const simulatedText = actualText
    .split(/\r?\n/)
    .map((line) =>
      /<!--\s*device:/.test(line)
        ? line
            .replace(/^- \[( |x|X)\]/, '- [x]')
            .replace(/status:([A-Za-z0-9_-]+)/, 'status:pass')
        : line
    )
    .join('\n');
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'arkmap-release-checklist-'));
  t.after(() => fs.rmSync(tempRoot, { recursive: true, force: true }));
  fs.mkdirSync(path.join(tempRoot, 'docs'), { recursive: true });
  fs.writeFileSync(path.join(tempRoot, 'docs/launch-checklist.md'), simulatedText);
  const simulatedParsed = parseLaunchChecklist(tempRoot);
  assert.equal(simulatedParsed.deviceItems.length, 3);
  assert.ok(simulatedParsed.deviceItems.every((item) => item.verified));
  assert.equal(simulatedParsed.present, true);
  assert.ok(!simulatedParsed.deviceItems.some((item) => item.text.includes('只读云函数通道核对')));

  const fixtureRoot = makeFixture(t, {
    dataBaseUrl: 'https://cdn.example.test/map-data',
    checklistText: simulatedText,
  });
  const report = await runReleaseReadiness({ root: fixtureRoot });
  assert.equal(report.deviceEvidence.present, true);
  assert.equal(report.deviceEvidence.pending.length, 0);
  assert.equal(report.deviceEvidence.checked.length, 3);
  assert.ok(!report.manual.some((item) => item.code === 'REAL_DEVICE_EVIDENCE_MISSING'));

  // 未模拟前的实际状态：仅由实际清单标记推导（独立解析），不硬编码当前未验收状态。
  const actualFixture = makeFixture(t, {
    dataBaseUrl: 'https://cdn.example.test/map-data',
    checklistText: actualText,
  });
  const actualReport = await runReleaseReadiness({ root: actualFixture });
  assert.equal(actualReport.deviceEvidence.present, independentSummary.present);
  assert.equal(actualReport.deviceEvidence.checked.length, independentSummary.verifiedCount);
  assert.equal(actualReport.deviceEvidence.pending.length, independentSummary.pendingCount);
  if (independentSummary.present) {
    assert.ok(!actualReport.manual.some((item) => item.code === 'REAL_DEVICE_EVIDENCE_MISSING'));
  } else {
    assert.ok(actualReport.manual.some((item) => item.code === 'REAL_DEVICE_EVIDENCE_MISSING'));
  }
  assert.ok(!actualReport.deviceEvidence.pending.some((text) => text.includes('只读云函数通道核对')));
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

test('开发环境仅作人工核实项：其余全通过也不得报告 ready；缺配置仍阻塞；非 dev 对照可通过', async (t) => {
  const { siteDir } = makeSite(t);
  const { server, baseUrl } = await startStaticServer(siteDir);
  t.after(() => server.close());
  const devRoot = makeFixture(t, {
    dataBaseUrl: `${baseUrl}/map-data`,
    cloudEnv: FIXED_DEV_CLOUD_ENV,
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
  assert.ok(
    devReport.checks.some(
      (c) => c.name === 'cloud-env' && c.status === 'manual' && c.code === 'CLOUD_ENV_DEV_MANUAL_REVIEW'
    )
  );
  assert.ok(!JSON.stringify(devReport).includes(FIXED_DEV_CLOUD_ENV));

  // 非 dev 对照：同样完整配置下 cloud-env 通过且无 dev 人工项，可报告 ready。
  const nonDevRoot = makeFixture(t, {
    dataBaseUrl: `${baseUrl}/map-data`,
    cloudEnv: FIXED_NON_DEV_CLOUD_ENV,
  });
  const nonDevReport = await runReleaseReadiness({
    root: nonDevRoot,
    online: true,
    checkGithub: true,
    githubRunner: async () => '1',
  });
  assert.equal(nonDevReport.ok, true, JSON.stringify(nonDevReport.blockers));
  assert.equal(nonDevReport.readyForRelease, true, JSON.stringify(nonDevReport.manual));
  assert.equal(nonDevReport.verdict, 'ready');
  assert.equal(nonDevReport.blockers.length, 0);
  assert.equal(nonDevReport.manual.length, 0);
  assert.equal(nonDevReport.unknown.length, 0);
  assert.equal(nonDevReport.config.cloudEnvIsDev, false);
  assert.ok(!nonDevReport.manual.some((m) => /CLOUD_ENV/.test(m.code)));
  assert.ok(
    nonDevReport.checks.some(
      (c) => c.name === 'cloud-env' && c.status === 'pass' && c.code === undefined
    )
  );
  assert.ok(!JSON.stringify(nonDevReport).includes(FIXED_NON_DEV_CLOUD_ENV));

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

test('getMapData 配置/文件/依赖缺失或异常均阻塞，配置正确时通过', async (t) => {
  const base = { dataBaseUrl: 'https://cdn.example.test/map-data' };

  // 配置缺失：dataCloudFunction 未配置。
  const noConfig = makeFixture(t, { ...base, dataCloudFunction: null });
  const noConfigReport = await runReleaseReadiness({ root: noConfig });
  assert.ok(noConfigReport.blockers.some((b) => b.code === 'MAP_CLOUD_FUNCTION_CONFIG_MISSING'));
  assert.equal(noConfigReport.miniprogram.dataCloudFunctionConfigured, false);

  // 配置为其它函数名：同样阻塞。
  const otherConfig = makeFixture(t, { ...base, dataCloudFunction: 'otherFn' });
  const otherReport = await runReleaseReadiness({ root: otherConfig });
  const otherBlock = otherReport.blockers.find((b) => b.code === 'MAP_CLOUD_FUNCTION_CONFIG_MISSING');
  assert.ok(otherBlock);
  assert.ok(otherBlock.detail.includes('otherFn'));

  // 云函数目录整体缺失：package 与 files 均阻塞。
  const noFn = makeFixture(t, { ...base, mapCloudFunction: false });
  const noFnReport = await runReleaseReadiness({ root: noFn });
  assert.ok(noFnReport.blockers.some((b) => b.code === 'MAP_CLOUD_FUNCTION_PACKAGE_MISSING'));
  assert.ok(noFnReport.blockers.some((b) => b.code === 'MAP_CLOUD_FUNCTION_FILE_MISSING'));

  // 缺少 lib.js：文件阻塞。
  const missingLib = makeFixture(t, {
    ...base,
    mapCloudFunctionFiles: ['index.js', 'package.json'],
  });
  const missingLibReport = await runReleaseReadiness({ root: missingLib });
  const fileBlock = missingLibReport.blockers.find((b) => b.code === 'MAP_CLOUD_FUNCTION_FILE_MISSING');
  assert.ok(fileBlock);
  assert.ok(fileBlock.detail.includes('lib.js'));
  assert.equal(missingLibReport.mapCloudFunction.files['lib.js'], false);

  // 声明第三方依赖（如 wx-server-sdk）：阻塞。
  const withDeps = makeFixture(t, {
    ...base,
    mapCloudFunctionDeps: { 'wx-server-sdk': '^2.6.3' },
  });
  const withDepsReport = await runReleaseReadiness({ root: withDeps });
  const depBlock = withDepsReport.blockers.find((b) => b.code === 'MAP_CLOUD_FUNCTION_DEPS_UNEXPECTED');
  assert.ok(depBlock);
  assert.ok(depBlock.detail.includes('wx-server-sdk'));
  assert.equal(withDepsReport.mapCloudFunction.noDependencies, false);

  // 正例夹具：全部通过且无相关阻塞。
  const okRoot = makeFixture(t, base);
  const okReport = await runReleaseReadiness({ root: okRoot });
  const codes = okReport.blockers.map((b) => b.code);
  assert.ok(!codes.some((code) => code.startsWith('MAP_CLOUD_FUNCTION')));
  assert.equal(okReport.mapCloudFunction.noDependencies, true);
  assert.equal(okReport.miniprogram.dataCloudFunctionConfigured, true);
  assert.ok(okReport.checks.some((c) => c.name === 'map-cloud-function-files' && c.status === 'pass'));
});

test('无定位版：前端定位调用或 app.json 定位权限声明均阻塞', async (t) => {
  const base = { dataBaseUrl: 'https://cdn.example.test/map-data' };

  // 页面调用 wx.getLocation。
  const getLocation = makeFixture(t, {
    ...base,
    locationCode: 'Page({\n  onLoad() {\n    wx.getLocation({ type: "gcj02" });\n  },\n});\n',
  });
  const getLocationReport = await runReleaseReadiness({ root: getLocation });
  const usageBlock = getLocationReport.blockers.find((b) => b.code === 'MINIPROGRAM_LOCATION_USAGE');
  assert.ok(usageBlock);
  assert.ok(usageBlock.detail.includes('miniprogram/pages/nearby/nearby.js:3'));
  assert.ok(usageBlock.detail.includes('wx.getLocation'));
  assert.equal(getLocationReport.miniprogram.locationUsages.length, 1);

  // 页面调用 wx.chooseLocation / startLocationUpdate。
  const choose = makeFixture(t, {
    ...base,
    locationCode: 'wx.chooseLocation({});\nwx.startLocationUpdate({});\nwx.choosePoi({});\n',
  });
  const chooseReport = await runReleaseReadiness({ root: choose });
  const chooseApis = chooseReport.miniprogram.locationUsages.map((u) => u.api);
  assert.ok(chooseReport.blockers.some((b) => b.code === 'MINIPROGRAM_LOCATION_USAGE'));
  assert.ok(chooseApis.includes('wx.chooseLocation'));
  assert.ok(chooseApis.includes('wx.startLocationUpdate'));
  assert.ok(chooseApis.includes('wx.choosePoi'));

  // app.json 声明 permission（定位权限）。
  const permission = makeFixture(t, {
    ...base,
    appJson: {
      pages: ['pages/nearby/nearby'],
      permission: { 'scope.userLocation': { desc: '用于展示附近门店' } },
    },
  });
  const permissionReport = await runReleaseReadiness({ root: permission });
  const permBlock = permissionReport.blockers.find(
    (b) => b.code === 'MINIPROGRAM_LOCATION_PERMISSION_DECLARED'
  );
  assert.ok(permBlock);
  assert.ok(permBlock.detail.includes('permission'));
  assert.equal(permissionReport.miniprogram.hasPermission, true);

  // app.json 声明 requiredPrivateInfos（getLocation / chooseLocation）。
  const privateInfos = makeFixture(t, {
    ...base,
    appJson: {
      pages: ['pages/nearby/nearby'],
      requiredPrivateInfos: ['getLocation', 'chooseLocation'],
    },
  });
  const privateReport = await runReleaseReadiness({ root: privateInfos });
  const privBlock = privateReport.blockers.find(
    (b) => b.code === 'MINIPROGRAM_LOCATION_PERMISSION_DECLARED'
  );
  assert.ok(privBlock);
  assert.ok(privBlock.detail.includes('requiredPrivateInfos'));
  assert.equal(privateReport.miniprogram.hasRequiredPrivateInfos, true);

  // 页面文件里的 permission/定位 字段文本也需被扫描到（wxml/json/wxs）。
  const jsonFile = makeFixture(t, { ...base });
  fs.mkdirSync(path.join(jsonFile, 'miniprogram/pages/nearby'), { recursive: true });
  fs.writeFileSync(
    path.join(jsonFile, 'miniprogram/pages/nearby/nearby.json'),
    JSON.stringify({ requiredPrivateInfos: ['getLocation'] }) + '\n'
  );
  const jsonReport = await runReleaseReadiness({ root: jsonFile });
  assert.ok(jsonReport.blockers.some((b) => b.code === 'MINIPROGRAM_LOCATION_USAGE'));

  // app.json 缺失或 pages 不含入口：阻塞。
  const badAppJson = makeFixture(t, {
    ...base,
    appJson: { pages: ['pages/other/other'] },
  });
  const badAppReport = await runReleaseReadiness({ root: badAppJson });
  assert.ok(badAppReport.blockers.some((b) => b.code === 'APP_JSON_INVALID'));

  // 正例夹具：无定位调用与权限声明时通过。
  const okRoot = makeFixture(t, base);
  const okReport = await runReleaseReadiness({ root: okRoot });
  assert.ok(!okReport.blockers.some((b) => /LOCATION|APP_JSON/.test(b.code)));
  assert.ok(okReport.checks.some((c) => c.name === 'miniprogram-location' && c.status === 'pass'));
});

test('远端变量作用域：仓库级完整未设置 → 人工项+组织级未知；查询异常/列表不完整不伪造结论', async (t) => {
  const base = { dataBaseUrl: 'https://cdn.example.test/map-data' };

  const unsetRoot = makeFixture(t, base);
  const unsetReport = await runReleaseReadiness({
    root: unsetRoot,
    checkGithub: true,
    githubRunner: async () => ({
      status: 'unset',
      value: '',
      reason: '仓库级变量 ARKMAP_AUTO_REVIEW 未设置（已完整核对 0/0 条）',
    }),
  });
  assert.equal(unsetReport.ok, true);
  assert.equal(unsetReport.readyForRelease, false);
  assert.ok(unsetReport.manual.some((m) => m.code === 'AUTO_REVIEW_REPO_VAR_UNSET'));
  assert.ok(unsetReport.unknown.some((u) => u.code === 'AUTO_REVIEW_ORG_SCOPE_UNKNOWN'));
  assert.equal(unsetReport.autoReview.remote.enabled, false);
  assert.equal(unsetReport.autoReview.remote.scope, 'repository');

  const unknownRoot = makeFixture(t, base);
  const unknownReport = await runReleaseReadiness({
    root: unknownRoot,
    checkGithub: true,
    githubRunner: async () => ({
      status: 'unknown',
      value: null,
      reason: '仓库变量列表分页不完整',
    }),
  });
  assert.ok(unknownReport.unknown.some((u) => u.code === 'AUTO_REVIEW_REMOTE_UNKNOWN'));
  assert.equal(unknownReport.autoReview.remote.enabled, null);
  assert.equal(unknownReport.autoReview.remote.scope, 'unknown');
  assert.ok(!unknownReport.manual.some((m) => m.code === 'AUTO_REVIEW_REPO_VAR_UNSET'));

  // 列表查询抛错（如 404/权限不足）→ 仅 unknown，不宣称未设置或已启用。
  const throwReport = await runReleaseReadiness({
    root: makeFixture(t, base),
    checkGithub: true,
    githubRunner: async () => {
      throw new Error('gh: Not Found (HTTP 404)');
    },
  });
  assert.ok(throwReport.unknown.some((u) => u.code === 'AUTO_REVIEW_REMOTE_UNKNOWN'));
  assert.ok(!throwReport.manual.some((m) => m.code === 'AUTO_REVIEW_REPO_VAR_UNSET'));
  assert.equal(throwReport.autoReview.remote.enabled, null);

  // 设置但非 1 → 人工确认未启用。
  const disabledReport = await runReleaseReadiness({
    root: makeFixture(t, base),
    checkGithub: true,
    githubRunner: async () => ({ status: 'set', value: '0', reason: '已设置' }),
  });
  assert.ok(disabledReport.manual.some((m) => m.code === 'AUTO_REVIEW_REMOTE_DISABLED'));
  assert.equal(disabledReport.autoReview.remote.enabled, false);
});
