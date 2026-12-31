import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const readJson = (rel) => JSON.parse(read(rel));

const PAGES = read('.github/workflows/pages.yml');
const CI = read('.github/workflows/ci.yml');
const PUBLISH = read('.github/workflows/publish-approved.yml');
const PKG = readJson('package.json');
const CITIES = readJson('data/cities.json');

function stepIndex(workflow, needle) {
  const idx = workflow.indexOf(needle);
  assert.ok(idx >= 0, `缺少步骤: ${needle}`);
  return idx;
}

function jobBlock(workflow, name) {
  const header = new RegExp(`^  ${name}:\\n`, 'm').exec(workflow);
  assert.ok(header, `缺少 job: ${name}`);
  const rest = workflow.slice(header.index + header[0].length);
  const next = rest.search(/^  [A-Za-z0-9_-]+:\n/m);
  return next < 0
    ? workflow.slice(header.index)
    : workflow.slice(header.index, header.index + header[0].length + next);
}

test('pages.yml：双路构建后打包整站并仅在 verify 后上传 .pages-site', () => {
  const order = [
    'go run ./cmd/arkmap build\n',
    'go run ./cmd/arkmap build --web',
    'tests/pages-data.test.mjs',
    'tests/pages-workflow.test.mjs',
    'node scripts/pages-data.mjs --source dist --web-source dist-web --hub review --out .pages-site',
    'node scripts/pages-data.mjs --verify .pages-site',
    'actions/configure-pages@v5',
    'actions/upload-pages-artifact@v3',
    'path: .pages-site',
    'actions/deploy-pages@v4',
  ];
  let last = -1;
  for (const needle of order) {
    const idx = stepIndex(PAGES, needle);
    assert.ok(idx > last, `步骤顺序不符: ${needle}`);
    last = idx;
  }
  // 先确认构建产物存在再测试；上传仅限审核后的 .pages-site。
  const buildIdx = PAGES.indexOf('go run ./cmd/arkmap build\n');
  const webIdx = PAGES.indexOf('go run ./cmd/arkmap build --web');
  assert.ok(buildIdx < webIdx);
  assert.match(PAGES, /if \[ -e \.pages-site \] \|\| \[ -L \.pages-site \]/);
  assert.match(PAGES, /upload-pages-artifact@v3\n\s+with:\n\s+path: \.pages-site/);
  assert.doesNotMatch(PAGES, /upload-pages-artifact@v3\n\s+with:\n\s+path: (?!\.pages-site)/);

  // 构建阶段严格位于 build job 内，且 build 不执行部署；deploy 不重复构建或上传。
  const build = jobBlock(PAGES, 'build');
  const deploy = jobBlock(PAGES, 'deploy');
  let lastBuild = -1;
  for (const needle of order.slice(0, -1)) {
    const idx = stepIndex(build, needle);
    assert.ok(idx > lastBuild, `build 步骤顺序不符: ${needle}`);
    lastBuild = idx;
  }
  assert.doesNotMatch(build, /deploy-pages/);
  assert.match(deploy, /actions\/deploy-pages@v4/);
  assert.doesNotMatch(
    deploy,
    /upload-pages-artifact|checkout|setup-go|setup-node|go run|pages-data|configure-pages|pages-data\.mjs/,
    'deploy 不得重新构建、打包或上传产物'
  );
  assert.equal(stepIndex(build, '--verify .pages-site') < stepIndex(build, 'actions/upload-pages-artifact@v3'), true);
});

test('pages.yml：build→deploy 拆分，deploy 显式 needs: build，构建失败不部署', () => {
  const build = jobBlock(PAGES, 'build');
  const deploy = jobBlock(PAGES, 'deploy');
  assert.match(PAGES, /^jobs:\n  build:\n/m);
  assert.ok(PAGES.indexOf('  build:\n') < PAGES.indexOf('  deploy:\n'), 'build job 应在 deploy 之前');
  assert.match(deploy, /^  deploy:\n    needs: build\n/m, 'deploy 必须显式 needs: build');
  assert.doesNotMatch(build, /^    needs:/m, 'build 不应依赖其他 job');
  assert.doesNotMatch(build, /continue-on-error:\s*true|if:\s*always\(\)/, '构建失败不得被忽略');
  assert.doesNotMatch(deploy, /continue-on-error:\s*true|if:\s*always\(\)/, '构建失败后不得仍执行部署');

  // 环境与发布保护留在 deploy；build 不持有发布写权限。
  assert.match(
    deploy,
    /^    environment:\n      name: github-pages\n      url: \$\{\{ steps\.deployment\.outputs\.page_url \}\}$/m
  );
  assert.doesNotMatch(build, /environment:/);
  assert.match(build, /^  build:\n    permissions:\n      contents: read\n      pages: read\n    runs-on: ubuntu-latest$/m);
  assert.doesNotMatch(build, /pages:\s*write|id-token:\s*write/);
  assert.match(deploy, /^    permissions:\n      contents: read\n      pages: write\n      id-token: write\n/m);
  assert.doesNotMatch(PAGES, /actions:\s*write|issues:\s*write|pull-requests:\s*write/);
  assert.match(PAGES, /^permissions:\n  contents: read\n  pages: write\n  id-token: write$/m, '顶层权限声明保持原契约，不扩大');
  // job 级 permissions 覆盖顶层：只有 deploy 实际持有发布写权限。
  assert.equal((PAGES.match(/^      pages: write$/gm) || []).length, 1);
  assert.equal((PAGES.match(/^      id-token: write$/gm) || []).length, 1);
  // build job 的 permissions 块严格只读，不含任何 write 权限。
  const buildPerms = /^  build:\n    permissions:\n((?:      .*\n)+)/m.exec(PAGES);
  assert.ok(buildPerms, '缺少 build job permissions');
  assert.doesNotMatch(buildPerms[1], /write/, 'build job 的 permissions 不得包含任何写权限');
  assert.deepEqual(
    buildPerms[1].trim().split('\n').map((line) => line.trim()),
    ['contents: read', 'pages: read']
  );

  // deploy 仅保留原部署步骤，不新增 action 或重跑打包。
  assert.equal((deploy.match(/^      - /gm) || []).length, 1, 'deploy job 只应包含现有部署步骤');
  assert.match(deploy, /- id: deployment\n        uses: actions\/deploy-pages@v4\n$/);
  assert.ok((build.match(/^      - /gm) || []).length >= 13, 'build 应保留全部构建与上传步骤');
  const uses = [...PAGES.matchAll(/uses:\s*(\S+)/g)].map((m) => m[1]).sort();
  assert.deepEqual(uses, [
    'actions/checkout@v4',
    'actions/configure-pages@v5',
    'actions/deploy-pages@v4',
    'actions/setup-go@v5',
    'actions/setup-node@v4',
    'actions/upload-pages-artifact@v3',
  ]);
  assert.doesNotMatch(PAGES, /\bsleep\b|secrets\./);
});

test('pages.yml：手动门禁/权限不扩大，保持 workflow_dispatch 与原有最小权限', () => {
  assert.match(PAGES, /^on:\n  push:\n    branches: \[main\]\n    paths:/m);
  assert.match(PAGES, /\n  workflow_dispatch:\n/);
  assert.doesNotMatch(PAGES, /^  issues:|^  schedule:|pull_request_target|labeled:/m);
  assert.match(PAGES, /^permissions:\n  contents: read\n  pages: write\n  id-token: write$/m);
  assert.match(PAGES, /concurrency:\n  group: pages\n  cancel-in-progress: false/);
  assert.match(PAGES, /environment:\n      name: github-pages/);
  assert.doesNotMatch(PAGES, /contents:\s*write|secrets\.|ARKMAP_CLOUD_STORAGE|gh workflow|git push/);
  // 人工审核发布仍由 status/reviewed 标签触发；自动发布默认开关不在此工作流。
  assert.match(PUBLISH, /github\.event\.label\.name == 'status\/reviewed'/);
  assert.doesNotMatch(PUBLISH, /ARKMAP_AUTO_REVIEW/);
  for (const p of [
    '"review/**"',
    '"data/**"',
    '"scripts/**"',
    '"tests/pages-*"',
    '"cmd/**"',
    '"internal/**"',
    '"go.mod"',
    '"package.json"',
    '"package-lock.json"',
    '".github/workflows/pages.yml"',
  ]) {
    assert.ok(PAGES.includes(p), `pages.yml paths 缺少 ${p}`);
  }
});

test('ci.yml：覆盖 Go/城市/前端/脚本路径并执行全国 web 构建与工作流契约测试', () => {
  assert.match(CI, /^permissions:\n  contents: read$/m);
  assert.doesNotMatch(CI, /contents:\s*write|pages:\s*write|secrets\.|upload-pages-artifact|deploy-pages/);
  for (const p of [
    '"scripts/**"',
    '"cmd/**"',
    '"internal/**"',
    '"go.mod"',
    '"data/**"',
    '"review/**"',
    '"tests/**"',
    '"package.json"',
    '"package-lock.json"',
    '"cloudfunctions/**"',
    '"maintenance/**"',
    '".github/workflows/**"',
  ]) {
    assert.ok(CI.includes(p), `ci.yml paths 缺少 ${p}`);
  }
  assert.match(CI, /npm run validate/);
  assert.match(CI, /npm test/);
  assert.match(CI, /npm run e2e/);
  assert.match(CI, /npm run build\n/);
  assert.match(CI, /npm run build:web/);
  assert.match(CI, /tests\/pages-workflow\.test\.mjs/);
  assert.ok(CI.indexOf('npm run build\n') < CI.indexOf('npm run build:web'));
  assert.equal(PKG.scripts['build:web'], 'go run ./cmd/arkmap build --web');
  assert.equal(PKG.scripts.build, 'go run ./cmd/arkmap build');
  assert.equal(PKG.scripts.validate, 'go run ./cmd/arkmap validate');
});

test('data/embed.go 与城市契约不被忽略，data/** 触发 CI 与 Pages', () => {
  assert.ok(fs.existsSync(path.join(ROOT, 'data/embed.go')));
  assert.ok(fs.existsSync(path.join(ROOT, 'data/cities.json')));
  const gitignore = read('.gitignore');
  assert.doesNotMatch(gitignore, /^data\/?$/m);
  assert.doesNotMatch(gitignore, /embed\.go|coverage\.json/);
  let ignored = null;
  try {
    ignored = execFileSync('git', ['check-ignore', '--', 'data/embed.go', 'data/cities.json'], {
      cwd: ROOT,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    });
  } catch (err) {
    ignored = err.status === 1 ? '' : null;
  }
  if (ignored === null) {
    // git 不可用或非仓库时不误判为已忽略。
    assert.doesNotMatch(gitignore, /embed\.go|data\//);
  } else {
    assert.equal(ignored.trim(), '', 'data/embed.go 与 data/cities.json 不得被 gitignore');
  }
});

test('文档不再声称整站打包尚未实现，且新增门店链接不误带 store 参数', () => {
  for (const rel of ['README.md', 'docs/web-guide.md', 'CONTRIBUTING.md']) {
    const text = read(rel);
    assert.doesNotMatch(text, /尚未支持\s*`?--web-source/, `${rel} 仍称未支持 --web-source`);
    assert.doesNotMatch(text, /尚未合并对应发布配置/, `${rel} 仍称发布配置未合并`);
    assert.doesNotMatch(text, /尚未进入当前 Pages 工作流/, `${rel} 仍称未进入 Pages 工作流`);
    assert.doesNotMatch(text, /type=new-store&store=/, `${rel} 新增门店示例误带 store 参数`);
    if (rel !== 'CONTRIBUTING.md') {
      assert.match(text, /--source dist --web-source dist-web --hub review --out \.pages-site/, `${rel} 缺少整站打包命令`);
      assert.match(text, /--verify \.pages-site/, `${rel} 缺少 verify 命令`);
    }
  }
});

test('可选：实际双路构建产物满足全国 web-map-data 契约', (t) => {
  const expect = process.env.ARKMAP_EXPECT_DIST_WEB === '1';
  const distWeb = path.join(ROOT, 'dist-web');
  if (!expect && !fs.existsSync(distWeb)) {
    t.skip('未设置 ARKMAP_EXPECT_DIST_WEB 且无 dist-web 产物');
    return;
  }
  assert.ok(fs.existsSync(distWeb), '缺少 dist-web 构建产物');
  assert.ok(fs.existsSync(path.join(ROOT, 'dist/manifest.json')), '缺少默认上海构建 dist/manifest.json');

  const manifest = readJson('dist-web/manifest.json');
  const index = readJson('dist-web/index.json');
  assert.ok(manifest && manifest.version);
  assert.equal(index.version, manifest.version);
  assert.ok(Array.isArray(index.cities));
  assert.equal(index.cities.length, CITIES.length);
  assert.deepEqual(index.cities.map((c) => c.id), CITIES.map((c) => c.id));
  for (let i = 0; i < CITIES.length; i++) {
    const got = index.cities[i];
    const src = CITIES[i];
    assert.equal(got.name, src.name);
    assert.equal(got.prefix, src.prefix);
    assert.equal(got.target, src.target);
    assert.deepEqual(got.bounds, src.bounds);
    assert.ok(Number.isInteger(got.count) && got.count >= 0);
    if (got.count === 0) {
      assert.ok(!(got.id in (manifest.cities || {})), `count=0 的城市 ${got.id} 不得出现在 manifest`);
    } else {
      assert.ok(manifest.cities && manifest.cities[got.id], `manifest 缺少可见城市 ${got.id}`);
      assert.ok(fs.existsSync(path.join(distWeb, 'cities', `${got.id}.json`)));
    }
  }
  assert.ok(fs.existsSync(path.join(distWeb, 'catalog/boxes.json')));
  for (const file of Object.keys(manifest.cities || {})) {
    assert.ok(fs.existsSync(path.join(distWeb, 'cities', `${file}.json`)), `缺少城市包 ${file}`);
  }
  const storeFiles = fs.readdirSync(path.join(distWeb, 'stores')).filter((n) => n.endsWith('.json'));
  assert.ok(storeFiles.length > 0);
  // 默认上海构建与 web 构建同构；双路版本允许不同（pages-data 按内容比对）。
  const shManifest = readJson('dist/manifest.json');
  assert.ok(shManifest.version);
  assert.ok(manifest.version);
  assert.ok(fs.existsSync(path.join(ROOT, 'dist/catalog/boxes.json')));
  assert.ok(fs.existsSync(path.join(ROOT, 'dist/cities/shanghai.json')));
});
