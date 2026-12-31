import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const WORKFLOW_DIR = path.join(ROOT, '.github/workflows');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const readJson = (rel) => JSON.parse(read(rel));

// 仓库根依赖不含 YAML 解析库。沿用其他工作流测试的做法，只按固定缩进做
// 简明契约校验，不复制通用 YAML 解析器：检查 tab/引号/重复键，并提取
// 触发路径、权限与 steps 的 uses/run/with。
const indentOf = (line) => line.length - line.trimStart().length;
const isIgnorable = (line) => line.trim() === '' || line.trimStart().startsWith('#');
const unquote = (raw) => {
  const v = raw.trim();
  if (v.startsWith('"')) {
    if (!v.endsWith('"') || v.length < 2) throw new Error(`invalid double-quoted string: ${v}`);
    return JSON.parse(v);
  }
  if (v.startsWith("'")) {
    if (!v.endsWith("'") || v.length < 2) throw new Error(`invalid single-quoted string: ${v}`);
    return v.slice(1, -1).replace(/''/g, "'");
  }
  if (v === 'true') return true;
  if (v === 'false') return false;
  if (v === 'null' || v === '~') return null;
  if (/^-?\d+$/.test(v)) return Number(v);
  return v.replace(/\s+#.*$/, '').trim();
};
const parseFlow = (raw) => {
  const v = raw.trim();
  if (!v.startsWith('[')) return unquote(v);
  if (!v.endsWith(']')) throw new Error(`invalid flow sequence: ${v}`);
  const inner = v.slice(1, -1).trim();
  if (!inner) return [];
  return inner.split(',').map((item) => unquote(item));
};

function validateWorkflowSyntax(text, file = 'workflow') {
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  const scopes = [{ indent: -1, keys: new Set() }];
  let blockIndent = -1;
  lines.forEach((line, idx) => {
    if (/^[ \t]*/.exec(line)[0].includes('\t')) {
      throw new Error(`${file}:${idx + 1}: tab indentation is not allowed`);
    }
    if (isIgnorable(line)) return;
    const indent = indentOf(line);
    if (blockIndent >= 0) {
      if (indent > blockIndent) return;
      blockIndent = -1;
    }
    let trimmed = line.trim();
    let keyIndent = indent;
    if (trimmed.startsWith('- ')) {
      trimmed = trimmed.slice(2);
      keyIndent = indent + 2;
      scopes.length = 1;
      scopes.push({ indent: keyIndent, keys: new Set() });
    }
    const match = trimmed.match(/^([A-Za-z_][A-Za-z0-9_-]*):(?:\s+(.*))?$/);
    if (!match) {
      parseFlow(trimmed);
      return;
    }
    const key = match[1];
    const rest = match[2] === undefined ? '' : match[2];
    while (scopes.length > 1 && scopes[scopes.length - 1].indent > keyIndent) scopes.pop();
    if (scopes[scopes.length - 1].indent < keyIndent) {
      scopes.push({ indent: keyIndent, keys: new Set() });
    }
    const scope = scopes[scopes.length - 1];
    if (scope.keys.has(key)) throw new Error(`${file}:${idx + 1}: duplicate key ${key}`);
    scope.keys.add(key);
    if (/^[|>][+-]?$/.test(rest)) {
      blockIndent = keyIndent;
      return;
    }
    if (rest !== '') parseFlow(rest);
  });
  return lines;
}

function sectionLines(lines, key) {
  const start = lines.findIndex((line) => line.startsWith(`${key}:`));
  assert.ok(start >= 0, `缺少顶层键 ${key}`);
  const out = [];
  for (let i = start + 1; i < lines.length; i += 1) {
    if (!isIgnorable(lines[i]) && indentOf(lines[i]) === 0) break;
    out.push(lines[i]);
  }
  return { header: lines[start].slice(key.length + 1).trim(), body: out };
}

function mapAt(lines, indent) {
  const out = {};
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (isIgnorable(line) || indentOf(line) !== indent) continue;
    const match = line.trim().match(/^([A-Za-z_][A-Za-z0-9_-]*):(?:\s+(.*))?$/);
    assert.ok(match, `映射条目不合法: ${line.trim()}`);
    const key = match[1];
    const rest = match[2] === undefined ? '' : match[2];
    if (rest !== '') {
      out[key] = parseFlow(rest);
      continue;
    }
    let j = i + 1;
    while (j < lines.length && (isIgnorable(lines[j]) || indentOf(lines[j]) > indent)) j += 1;
    const child = lines.slice(i + 1, j).filter((l) => !isIgnorable(l));
    if (child.length === 0) {
      out[key] = null;
    } else if (child[0].trim().startsWith('- ')) {
      out[key] = sequenceAt(lines.slice(i + 1, j), indentOf(child[0]));
    } else {
      out[key] = mapAt(lines.slice(i + 1, j), indentOf(child[0]));
    }
    i = j - 1;
  }
  return out;
}

function sequenceAt(lines, indent) {
  const out = [];
  for (const line of lines) {
    if (isIgnorable(line) || indentOf(line) !== indent) continue;
    if (!line.trim().startsWith('- ')) continue;
    out.push(parseFlow(line.trim().slice(2)));
  }
  return out;
}

function parseSteps(text, jobName) {
  const start = text.search(new RegExp(`^  ${jobName}:\\s*$`, 'm'));
  assert.ok(start >= 0, `缺少 job: ${jobName}`);
  const rest = text.slice(start + 1);
  const next = rest.search(/^  [A-Za-z0-9_-]+:\s*$/m);
  const job = next < 0 ? text.slice(start) : text.slice(start, start + 1 + next);
  const lines = job.replace(/\r\n?/g, '\n').split('\n');
  const stepsIdx = lines.findIndex((line) => /^    steps:\s*$/.test(line));
  assert.ok(stepsIdx >= 0, `${jobName} 缺少 steps`);
  const chunks = [];
  let current = null;
  for (let i = stepsIdx + 1; i < lines.length; i += 1) {
    const line = lines[i];
    if (!isIgnorable(line) && indentOf(line) <= 4) break;
    if (/^      - /.test(line)) {
      if (current) chunks.push(current);
      current = [line.replace(/^      - /, '        ')];
    } else if (current) {
      current.push(line);
    }
  }
  if (current) chunks.push(current);
  return chunks.map((chunk) => {
    const step = {};
    const block = [];
    for (let i = 0; i < chunk.length; i += 1) {
      const line = chunk[i];
      if (isIgnorable(line) || indentOf(line) !== 8) continue;
      const match = line.trim().match(/^([A-Za-z_][A-Za-z0-9_-]*):(?:\s+(.*))?$/);
      assert.ok(match, `step 条目不合法: ${line.trim()}`);
      const key = match[1];
      const restValue = match[2] === undefined ? '' : match[2];
      if (restValue === '') {
        block.length = 0;
        let j = i + 1;
        while (j < chunk.length && (isIgnorable(chunk[j]) || indentOf(chunk[j]) > 8)) {
          block.push(chunk[j]);
          j += 1;
        }
        step[key] = key === 'with' || key === 'env' ? mapAt(block, 10) : null;
        i = j - 1;
      } else if (/^[|>][+-]?$/.test(restValue)) {
        const textLines = [];
        let j = i + 1;
        while (j < chunk.length) {
          const l = chunk[j];
          if (l.trim() === '') {
            textLines.push('');
            j += 1;
            continue;
          }
          if (indentOf(l) <= 8) break;
          textLines.push(l);
          j += 1;
        }
        while (textLines.length > 0 && textLines[textLines.length - 1] === '') textLines.pop();
        const nonEmpty = textLines.filter((l) => l.trim() !== '');
        const minIndent = nonEmpty.length > 0 ? Math.min(...nonEmpty.map(indentOf)) : 0;
        step[key] = textLines.map((l) => (l.trim() === '' ? '' : l.slice(minIndent))).join('\n');
        i = j - 1;
      } else {
        step[key] = parseFlow(restValue);
      }
    }
    return step;
  });
}

const stepByUse = (steps, needle) => {
  const step = steps.find((item) => typeof item.uses === 'string' && item.uses.includes(needle));
  assert.ok(step, `缺少 uses: ${needle}`);
  return step;
};

function stepIndex(steps, needle) {
  const exact = needle.endsWith('\n');
  const wanted = exact ? needle.replace(/\n$/, '') : needle;
  const idx = steps.findIndex(
    (item) =>
      (typeof item.run === 'string' && (exact ? item.run === wanted : item.run.includes(wanted))) ||
      (typeof item.uses === 'string' && item.uses.includes(wanted)) ||
      (typeof item.name === 'string' && item.name.includes(wanted))
  );
  assert.ok(idx >= 0, `缺少步骤: ${needle}`);
  return idx;
}

const allRunText = (steps) =>
  steps
    .map((step) => (typeof step.run === 'string' ? step.run : ''))
    .filter(Boolean)
    .join('\n');

function assertNodeGoOnlyWorkflow(name, text) {
  assert.doesNotMatch(
    text,
    /\b(python3?|ruby|perl|curl|wget|jq)\b/,
    `${name} 不应依赖 Go/Node 之外的运行时或下载工具`
  );
  assert.doesNotMatch(text, /secrets\./, `${name} 不应使用 secrets`);
}

test('工作流语法契约：全部 workflow 无 tab/重复键/未闭合引号，且含 name/on/jobs', () => {
  const files = fs
    .readdirSync(WORKFLOW_DIR)
    .filter((name) => name.endsWith('.yml'))
    .sort();
  assert.ok(files.includes('ci.yml'));
  assert.ok(files.includes('pages.yml'));
  for (const file of files) {
    const lines = validateWorkflowSyntax(fs.readFileSync(path.join(WORKFLOW_DIR, file), 'utf8'), file);
    const top = mapAt(lines, 0);
    assert.ok(typeof top.name === 'string' && top.name.length > 0, `${file} 缺 name`);
    assert.ok(top.on, `${file} 缺 on`);
    assert.ok(top.jobs, `${file} 缺 jobs`);
  }
  assert.throws(() => validateWorkflowSyntax('name: a\nname: b\n', 'x'), /duplicate key/);
  assert.throws(() => validateWorkflowSyntax('name: a\non:\n\tpush:\n', 'x'), /tab indentation/);
  assert.throws(() => validateWorkflowSyntax('name: "unterminated\n', 'x'), /invalid double-quoted string/);
});

test('ci.yml：保留 pull_request/main 触发并覆盖 miniprogram/data/scripts 变更', () => {
  const ciText = read('.github/workflows/ci.yml');
  const lines = validateWorkflowSyntax(ciText, 'ci.yml');
  const on = sectionLines(lines, 'on');
  const onMap = mapAt(on.body, 2);
  assert.deepEqual(Object.keys(onMap).sort(), ['pull_request', 'push']);
  assert.equal(onMap.pull_request, null);
  assert.deepEqual(onMap.push.branches, ['main']);
  const paths = sequenceAt(on.body, 6);
  for (const p of [
    'scripts/**',
    'cloudfunctions/**',
    'maintenance/**',
    'cmd/**',
    'internal/**',
    'go.mod',
    'schemas/**',
    'tests/**',
    'package.json',
    'package-lock.json',
    'data/**',
    'miniprogram/data/**',
    'review/**',
    '.github/workflows/**',
  ]) {
    assert.ok(paths.includes(p), `ci.yml paths 缺少 ${p}`);
  }
  assert.ok(paths.includes('miniprogram/**'), 'ci.yml paths 需覆盖 miniprogram/**');
  assert.deepEqual(mapAt(sectionLines(lines, 'permissions').body, 2), { contents: 'read' });

  const steps = parseSteps(ciText, 'check');
  const checkout = stepByUse(steps, 'actions/checkout@v4');
  assert.notEqual(checkout.with && checkout.with['fetch-depth'], 0, 'CI 不应依赖 fetch-depth: 0');
  const node = stepByUse(steps, 'actions/setup-node@v4');
  assert.equal(node.with['node-version'], 24);
  assert.equal(node.with.cache, 'npm');
  const go = stepByUse(steps, 'actions/setup-go@v5');
  assert.equal(go.with['go-version-file'], 'go.mod');

  const runs = allRunText(steps);
  for (const needle of [
    'npm ci',
    'npm run check:bundled',
    'node scripts/build-mini-national.mjs --check',
    'npm run validate',
    'npm test',
    'npm run e2e',
    'npm run build',
    'npm run build:web',
    'tests/pages-workflow.test.mjs',
  ]) {
    assert.ok(runs.includes(needle), `ci.yml 缺少命令: ${needle}`);
  }
  const snapshotIdx = stepIndex(steps, 'node scripts/build-mini-national.mjs --check');
  const bundledIdx = stepIndex(steps, 'npm run check:bundled');
  const validateIdx = stepIndex(steps, 'npm run validate');
  const testIdx = stepIndex(steps, 'npm test');
  const e2eIdx = stepIndex(steps, 'npm run e2e');
  const buildIdx = stepIndex(steps, 'npm run build\n');
  const webBuildIdx = stepIndex(steps, 'npm run build:web');
  assert.ok(bundledIdx < snapshotIdx, 'CI 快照同步校验应在已提交快照预检之后');
  assert.ok(snapshotIdx < validateIdx, 'CI 快照同步校验应在 validate 之前尽早失败');
  assert.ok(validateIdx < testIdx && testIdx < e2eIdx);
  assert.ok(e2eIdx < buildIdx && buildIdx < webBuildIdx, '保持原构建顺序');
  assert.doesNotMatch(runs, /npm run mini:verify|scripts\/verify-mini-local\.mjs/);
  assertNodeGoOnlyWorkflow('ci.yml', ciText);
});

test('npm test 已覆盖 mini 测试，CI 只增加只读快照同步门禁', () => {
  const pkg = readJson('package.json');
  assert.match(pkg.scripts.test, /npm run test:go/);
  assert.match(pkg.scripts.test, /npm run test:js/);
  assert.equal(pkg.scripts['test:js'], 'node --test tests/*.test.mjs');
  assert.equal(pkg.scripts['mini:verify'], 'node scripts/verify-mini-local.mjs');
  assert.equal(pkg.scripts['mini:sync'], 'node scripts/build-mini-national.mjs');
  assert.ok(fs.existsSync(path.join(ROOT, 'scripts/verify-mini-local.mjs')));
  assert.ok(fs.existsSync(path.join(ROOT, 'scripts/build-mini-national.mjs')));

  const miniTests = fs
    .readdirSync(path.join(ROOT, 'tests'))
    .filter((name) => /^mini-.*\.test\.mjs$/.test(name));
  assert.ok(miniTests.length > 0, '应存在 mini-* 测试');
  assert.ok(miniTests.includes('mini-national-data.test.mjs'));
  // test:js 的 tests/*.test.mjs 会匹配所有 mini-* 测试，CI 无需重复运行 mini:verify。
  for (const name of miniTests) {
    assert.match(`tests/${name}`, /^tests\/[^/]+\.test\.mjs$/);
  }
});

test('pages.yml：保留原触发/权限/部署目标，发布前只读校验小程序全国快照', () => {
  const pagesText = read('.github/workflows/pages.yml');
  const lines = validateWorkflowSyntax(pagesText, 'pages.yml');
  const onMap = mapAt(sectionLines(lines, 'on').body, 2);
  assert.deepEqual(Object.keys(onMap).sort(), ['push', 'workflow_dispatch']);
  assert.equal(onMap.workflow_dispatch, null);
  assert.deepEqual(onMap.push.branches, ['main']);
  const paths = sequenceAt(sectionLines(lines, 'on').body, 6);
  for (const p of [
    'review/**',
    'data/**',
    'scripts/**',
    'tests/pages-*',
    'tests/helpers/**',
    '.github/workflows/pages.yml',
    'cmd/**',
    'internal/**',
    'go.mod',
    'package.json',
    'package-lock.json',
  ]) {
    assert.ok(paths.includes(p), `pages.yml paths 缺少 ${p}`);
  }
  // 单独小程序改动只走 CI，不应触发网页发布。
  assert.equal(
    paths.some((p) => /^"?miniprogram\//.test(p)),
    false,
    'pages.yml paths 不应包含 miniprogram/**（避免无关提交触发发布）'
  );

  assert.deepEqual(mapAt(sectionLines(lines, 'permissions').body, 2), {
    contents: 'read',
    pages: 'write',
    'id-token': 'write',
  });
  assert.deepEqual(mapAt(sectionLines(lines, 'concurrency').body, 2), {
    group: 'pages',
    'cancel-in-progress': false,
  });
  assert.match(pagesText, /^    environment:\n      name: github-pages\n/m);
  assert.doesNotMatch(pagesText, /secrets\.|contents:\s*write|ARKMAP_CLOUD_STORAGE|gh workflow|git push/);

  const steps = parseSteps(pagesText, 'build');
  const deploySteps = parseSteps(pagesText, 'deploy');
  const checkout = stepByUse(steps, 'actions/checkout@v4');
  assert.notEqual(checkout.with && checkout.with['fetch-depth'], 0, 'Pages 不应依赖 fetch-depth: 0');
  const go = stepByUse(steps, 'actions/setup-go@v5');
  assert.equal(go.with['go-version-file'], 'go.mod');
  const node = stepByUse(steps, 'actions/setup-node@v4');
  assert.equal(node.with['node-version'], 24);

  const runs = allRunText(steps);
  assert.ok(runs.includes('node scripts/check-bundled-data.mjs'));
  assert.ok(runs.includes('node scripts/build-mini-national.mjs --check'));
  assert.doesNotMatch(runs, /npm run mini:sync|node scripts\/build-mini-national\.mjs(?! --check)/);
  assert.doesNotMatch(runs, /\bnpm (ci|install)\b/, 'Pages 不应安装/修改依赖（快照校验脚本无第三方依赖）');

  const bundledIdx = stepIndex(steps, 'node scripts/check-bundled-data.mjs');
  const miniIdx = stepIndex(steps, 'node scripts/build-mini-national.mjs --check');
  const buildIdx = stepIndex(steps, 'go run ./cmd/arkmap build\n');
  const webBuildIdx = stepIndex(steps, 'go run ./cmd/arkmap build --web\n');
  const testsIdx = stepIndex(steps, 'tests/pages-data.test.mjs');
  const packageIdx = stepIndex(steps, '--out .pages-site');
  const verifyIdx = stepIndex(steps, '--verify .pages-site');
  const uploadIdx = stepIndex(steps, 'actions/upload-pages-artifact@v3');
  assert.ok(bundledIdx < miniIdx, 'Pages 应在已提交快照预检后校验全国快照');
  assert.ok(miniIdx < buildIdx, 'Pages 应在构建前校验小程序全国快照');
  assert.ok(buildIdx < webBuildIdx && webBuildIdx < testsIdx);
  assert.ok(testsIdx < packageIdx && packageIdx < verifyIdx);
  assert.ok(verifyIdx < uploadIdx, '仅在 verify 后上传');

  // deploy 只负责发布，且显式依赖 build；不得重新构建、打包或上传。
  assert.match(pagesText, /^  deploy:\n    needs: build\n/m, 'deploy 必须显式 needs: build');
  assert.equal(deploySteps.length, 1, 'deploy job 只应包含现有部署步骤');
  assert.equal(deploySteps[0].uses, 'actions/deploy-pages@v4');
  assert.doesNotMatch(
    pagesText.slice(pagesText.indexOf('\n  deploy:\n')),
    /upload-pages-artifact|checkout|setup-go|setup-node|go run|pages-data|configure-pages/,
    'deploy 不得重新构建、打包或上传产物'
  );
  assertNodeGoOnlyWorkflow('pages.yml', pagesText);
});
