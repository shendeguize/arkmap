import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { stableStringify as stableSnapshotStringify } from '../scripts/build-mini-national.mjs';

const require = createRequire(import.meta.url);
const snapshotCodec = require('../miniprogram/utils/snapshot-codec.js');

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SCRIPT_REL = 'scripts/build-mini-national.mjs';
const SNAPSHOT_REL = 'miniprogram/snapshots/national.js';
const FIXTURE_COPIES = [
  'data', 'schemas', 'cmd', 'internal', 'go.mod', 'scripts/lib', SCRIPT_REL,
  'miniprogram/utils/snapshot-codec.js',
];

function tempDir(t, prefix) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function git(cwd, args, env = {}) {
  const res = spawnSync('git', args, {
    cwd,
    encoding: 'utf8',
    env: { ...process.env, ...env },
  });
  assert.equal(res.status, 0, `git ${args.join(' ')} failed: ${res.stderr}`);
  return res.stdout.trim();
}

function commitAt(repo, message, isoTime) {
  const env = { GIT_AUTHOR_DATE: isoTime, GIT_COMMITTER_DATE: isoTime };
  git(repo, ['add', '-A'], env);
  git(repo, ['commit', '-q', '--allow-empty', '-m', message], env);
  return git(repo, ['rev-parse', 'HEAD']);
}

function makeFixture(t) {
  const base = tempDir(t, 'arkmap-mini-stability-');
  const repo = path.join(base, 'repo');
  fs.mkdirSync(repo, { recursive: true });
  for (const rel of FIXTURE_COPIES) {
    fs.cpSync(path.join(ROOT, rel), path.join(repo, rel), { recursive: true });
  }
  git(repo, ['init', '-q', '-b', 'main']);
  git(repo, ['config', 'user.name', 'stability-test']);
  git(repo, ['config', 'user.email', 'stability-test@example.invalid']);
  git(repo, ['config', 'commit.gpgsign', 'false']);
  return { base, repo };
}

function runBuild(cwd, args = [], env = {}) {
  const res = spawnSync(process.execPath, [path.join(cwd, SCRIPT_REL), ...args], {
    cwd,
    encoding: 'utf8',
    env: { ...process.env, ...env },
  });
  return { status: res.status, stdout: res.stdout || '', stderr: res.stderr || '' };
}

function readSnapshot(cwd, rel = SNAPSHOT_REL) {
  const full = path.resolve(cwd, rel);
  const text = fs.readFileSync(full, 'utf8');
  const parsed = JSON.parse(text.replace(/^module\.exports = /, '').replace(/;\n$/, ''));
  return { full, text, parsed };
}

// 按当前压缩格式改写 payload 内门店名并重新编码，用于验证 `--check` 能发现
// 语义篡改（旧格式为单行明文 JSON，可直接字符串替换）。
function tamperSnapshotStoreName(text, storeId, nextName) {
  const raw = JSON.parse(text.replace(/^module\.exports = /, '').replace(/;\n$/, ''));
  const decoded = snapshotCodec.decodeSnapshot(raw);
  assert.ok(decoded.stores[storeId], `快照应包含门店: ${storeId}`);
  decoded.stores[storeId].name = nextName;
  const encoded = snapshotCodec.encodeSnapshot(decoded);
  return `module.exports = ${stableSnapshotStringify(encoded)};\n`;
}

function shallowClone(t, base, source, name) {
  const dest = path.join(base, name);
  git(base, ['clone', '-q', '--depth=1', `file://${source}`, dest]);
  assert.equal(git(dest, ['rev-parse', '--is-shallow-repository']), 'true');
  return dest;
}

function editStoreNote(repo) {
  const file = path.join(repo, 'data/stores/store-bj-001.json');
  const store = JSON.parse(fs.readFileSync(file, 'utf8'));
  store.notes = `${store.notes}（快照稳定性测试变更）`;
  fs.writeFileSync(file, JSON.stringify(store, null, 2) + '\n');
}

test('快照时间稳定性：浅克隆、非数据提交、跨时区、同步与篡改诊断', async (t) => {
  const { base, repo } = makeFixture(t);
  const T1 = '2026-12-30T10:00:00+08:00'; // 数据提交时间
  const T2 = '2026-12-30T12:00:00+08:00'; // 非数据提交时间
  const T3 = '2026-12-30T15:00:00+08:00'; // 新数据提交时间
  const T4 = '2026-12-30T18:00:00+08:00'; // 同步快照后的非数据提交时间

  await t.test('全量仓库 sync 采用数据提交时间，非数据提交后重跑幂等', () => {
    commitAt(repo, 'data: initial', T1);
    const first = runBuild(repo);
    assert.equal(first.status, 0, first.stderr);
    assert.match(first.stdout, /time_source=git data commit/);
    const snap1 = readSnapshot(repo);
    assert.equal(snap1.parsed.generated_at, '2026-12-30T02:00:00Z');
    commitAt(repo, 'snapshot: initial', T2);

    const second = runBuild(repo);
    assert.equal(second.status, 0, second.stderr);
    assert.match(second.stdout, /unchanged=true/);
    assert.match(second.stdout, /time_source=snapshot\.generated_at/);
    assert.equal(readSnapshot(repo).text, snap1.text, '同源重跑应字节一致');
    assert.equal(readSnapshot(repo).parsed.generated_at, snap1.parsed.generated_at);
  });

  await t.test('与数据无关的下一条提交后，真实 depth=1 浅克隆 --check 仍通过', () => {
    commitAt(repo, 'docs: unrelated change', T2);
    const shallow = shallowClone(t, base, repo, 'shallow-unrelated');
    // 复现旧问题：浅克隆中 git log -- data 会错误落到非数据提交时间。
    assert.equal(git(shallow, ['log', '-1', '--format=%cI', '--', 'data']), T2);
    const expected = readSnapshot(repo).text;
    const check = runBuild(shallow, ['--check']);
    assert.equal(check.status, 0, `${check.stdout}\n${check.stderr}`);
    assert.match(check.stdout, /snapshot OK/);
    assert.match(check.stdout, /time_source=snapshot\.generated_at/);
    assert.equal(readSnapshot(shallow).text, expected);

    const sync = runBuild(shallow);
    assert.equal(sync.status, 0, sync.stderr);
    assert.match(sync.stdout, /unchanged=true/);
    assert.equal(readSnapshot(shallow).text, expected);
  });

  await t.test('跨时区 --check 与 sync 结果稳定', () => {
    for (const tz of ['UTC', 'Asia/Shanghai', 'America/New_York', 'Pacific/Honolulu']) {
      const check = runBuild(repo, ['--check'], { TZ: tz });
      assert.equal(check.status, 0, `TZ=${tz}: ${check.stderr}`);
      const out = path.join(base, `tz-${tz.replace(/\//g, '-')}.js`);
      const sync = runBuild(repo, ['--out', out], { TZ: tz });
      assert.equal(sync.status, 0, `TZ=${tz}: ${sync.stderr}`);
      assert.equal(fs.readFileSync(out, 'utf8'), readSnapshot(repo).text, `TZ=${tz} 应字节一致`);
    }
  });

  await t.test('修改源数据未 sync 时 --check 失败并给出诊断', () => {
    const before = readSnapshot(repo).text;
    editStoreNote(repo);
    const check = runBuild(repo, ['--check']);
    assert.notEqual(check.status, 0);
    assert.match(check.stderr, /snapshot stale: miniprogram\/snapshots\/national\.js/);
    assert.match(check.stderr, /time_source=snapshot\.generated_at/);
    assert.match(check.stderr, /version=/);
    assert.equal(readSnapshot(repo).text, before, '--check 不应改写快照');
  });

  await t.test('显式 --now 保留，并在新数据提交后 sync 写入正确新时间、跨时区一致', () => {
    const explicitOut = path.join(base, 'explicit-now.js');
    const explicit = runBuild(repo, ['--now', '2026-12-29T08:30:00+08:00', '--out', explicitOut]);
    assert.equal(explicit.status, 0, explicit.stderr);
    assert.match(explicit.stdout, /time_source=explicit --now/);
    const explicitSnap = readSnapshot(base, path.relative(base, explicitOut));
    assert.equal(explicitSnap.parsed.generated_at, '2026-12-29T00:30:00Z');
    // 未覆盖仓内快照。
    assert.equal(readSnapshot(repo).parsed.generated_at, '2026-12-30T02:00:00Z');
    // 用显式时间生成物做 --check：按快照 generated_at 重建应通过。
    const checkExplicit = runBuild(repo, ['--check', '--out', explicitOut]);
    assert.equal(checkExplicit.status, 0, checkExplicit.stderr);

    // 提交新的数据变更（含修改后的 store-bj-001）。
    commitAt(repo, 'data: update store note', T3);
    const checkStale = runBuild(repo, ['--check']);
    assert.notEqual(checkStale.status, 0, '提交新数据但漏 sync 时 --check 必须失败');

    const outputs = new Map();
    for (const tz of ['UTC', 'Asia/Shanghai', 'America/New_York']) {
      const out = path.join(base, `new-time-${tz.replace(/\//g, '-')}.js`);
      const sync = runBuild(repo, ['--out', out], { TZ: tz });
      assert.equal(sync.status, 0, `TZ=${tz}: ${sync.stderr}`);
      assert.match(sync.stdout, /time_source=git data commit/);
      outputs.set(tz, fs.readFileSync(out, 'utf8'));
      assert.equal(readSnapshot(base, path.relative(base, out)).parsed.generated_at, '2026-12-30T07:00:00Z');
    }
    assert.equal(new Set(outputs.values()).size, 1, '不同时区 sync 应得到相同字节');

    const synced = runBuild(repo);
    assert.equal(synced.status, 0, synced.stderr);
    assert.match(synced.stdout, /unchanged=false/);
    assert.equal(readSnapshot(repo).parsed.generated_at, '2026-12-30T07:00:00Z');
    const after = runBuild(repo, ['--check']);
    assert.equal(after.status, 0, after.stderr);

    const syncedText = readSnapshot(repo).text;
    commitAt(repo, 'snapshot: sync after data change', T4);
    const shallow = shallowClone(t, base, repo, 'shallow-after-sync');
    assert.equal(git(shallow, ['log', '-1', '--format=%cI', '--', 'data']), T4);
    const shallowCheck = runBuild(shallow, ['--check'], { TZ: 'Pacific/Honolulu' });
    assert.equal(shallowCheck.status, 0, shallowCheck.stderr);
    assert.equal(readSnapshot(shallow).text, syncedText);
  });

  await t.test('篡改快照：内容/时间/非法格式失败且不执行快照代码', () => {
    const original = readSnapshot(repo);
    const tamperedContent = tamperSnapshotStoreName(original.text, 'store-bj-001', '篡改门店（北京西单华威大厦店）');
    assert.notEqual(tamperedContent, original.text, '应命中可篡改字段');
    const tamperedFile = path.join(base, 'tampered-content.js');
    fs.writeFileSync(tamperedFile, tamperedContent);
    const contentCheck = runBuild(repo, ['--check', '--out', tamperedFile]);
    assert.notEqual(contentCheck.status, 0);
    assert.match(contentCheck.stderr, /snapshot stale:/);
    assert.match(contentCheck.stderr, /first_diff_offset=/);
    assert.equal(fs.readFileSync(tamperedFile, 'utf8'), tamperedContent, '--check 不应改写快照');

    const tamperedTime = original.text.replace(original.parsed.generated_at, '2026-12-30T08:00:00Z');
    assert.notEqual(tamperedTime, original.text);
    const timeFile = path.join(base, 'tampered-time.js');
    fs.writeFileSync(timeFile, tamperedTime);
    const timeCheck = runBuild(repo, ['--check', '--out', timeFile]);
    assert.notEqual(timeCheck.status, 0);
    assert.match(timeCheck.stderr, /snapshot stale:/);

    const marker = path.join(base, 'snapshot-code-executed');
    const maliciousFile = path.join(base, 'malicious.js');
    fs.writeFileSync(
      maliciousFile,
      `module.exports = (() => { require('fs').writeFileSync(${JSON.stringify(marker)}, 'x'); return {}; })();\n`
    );
    const maliciousCheck = runBuild(repo, ['--check', '--out', maliciousFile]);
    assert.notEqual(maliciousCheck.status, 0);
    assert.equal(fs.existsSync(marker), false, '不得执行快照内代码');
    assert.match(maliciousCheck.stderr, /不执行快照代码|不可解析|格式不合法/);

    const garbageFile = path.join(base, 'garbage.js');
    fs.writeFileSync(garbageFile, 'module.exports = {not json};\n');
    const garbageCheck = runBuild(repo, ['--check', '--out', garbageFile]);
    assert.notEqual(garbageCheck.status, 0);
    assert.match(garbageCheck.stderr, /snapshot stale:/);
  });
});

test('真实正常提交后 --out 到任意新路径复用默认快照同源时间', async (t) => {
  const { base, repo } = makeFixture(t);
  // 真实正常提交：不设置 GIT_AUTHOR_DATE / GIT_COMMITTER_DATE / --date。
  const stage = (message, files) => {
    for (const rel of files) git(repo, ['add', '--', rel]);
    git(repo, ['commit', '-q', '-m', message]);
    return git(repo, ['rev-parse', 'HEAD']);
  };
  const commitTimeIso = (rev) => git(repo, ['show', '-s', '--format=%cI', rev]);
  const dataRev = stage('data: initial real commit', FIXTURE_COPIES);
  const dataCommitIso = commitTimeIso(dataRev);
  const dataCommitUtc = new Date(dataCommitIso).toISOString().replace(/\.\d{3}Z$/, 'Z');
  // 默认快照时间早于真实数据提交时间（原缺陷触发条件）。
  const earlier = '2026-12-30T00:00:00Z';
  assert.ok(Date.parse(dataCommitUtc) > Date.parse(earlier));
  const initialSync = runBuild(repo, ['--now', earlier]);
  assert.equal(initialSync.status, 0, initialSync.stderr);
  assert.equal(readSnapshot(repo).parsed.generated_at, earlier);
  git(repo, ['add', '--', SNAPSHOT_REL]);
  git(repo, ['commit', '-q', '-m', 'snapshot: earlier generated_at']);
  // 再补一条含 data 目录外变更的正常提交（不影响数据提交时间推导）。
  const notePath = path.join(repo, 'docs-note.txt');
  fs.writeFileSync(notePath, 'unrelated\n');
  git(repo, ['add', '--', 'docs-note.txt']);
  git(repo, ['commit', '-q', '-m', 'docs: unrelated']);
  assert.ok(Date.parse(dataCommitUtc) > Date.parse(readSnapshot(repo).parsed.generated_at));

  const defaultText = readSnapshot(repo).text;
  const outNew = path.join(base, 'brand-new', 'nested', 'snapshot.js');
  assert.equal(fs.existsSync(outNew), false);
  const outRes = runBuild(repo, ['--out', outNew]);
  assert.equal(outRes.status, 0, outRes.stderr);
  assert.match(outRes.stdout, /time_source=已提交快照 generated_at（同源重建一致）/);
  assert.equal(fs.readFileSync(outNew, 'utf8'), defaultText, '新路径应与默认快照逐字节一致');

  // 完整历史克隆（非浅克隆）与另存位置比对。
  const fullClone = path.join(base, 'full-clone');
  git(base, ['clone', '-q', `file://${repo}`, fullClone]);
  assert.equal(git(fullClone, ['rev-parse', '--is-shallow-repository']), 'false');
  const cloneOut = path.join(base, 'clone-out.js');
  const cloneRes = runBuild(fullClone, ['--out', cloneOut]);
  assert.equal(cloneRes.status, 0, cloneRes.stderr);
  assert.match(cloneRes.stdout, /time_source=已提交快照 generated_at（同源重建一致）/);
  assert.equal(fs.readFileSync(cloneOut, 'utf8'), defaultText, '完整克隆 --out 应字节一致');
  const cloneCheck = runBuild(fullClone, ['--check']);
  assert.equal(cloneCheck.status, 0, cloneCheck.stderr);

  // 错误来源（篡改已提交快照）不得盲信外部文件：--out 应写现行时间而非篡改时间。
  const committedPath = path.join(repo, SNAPSHOT_REL);
  const tampered = defaultText.replace(earlier, '2026-12-30T00:30:00Z');
  assert.notEqual(tampered, defaultText);
  fs.writeFileSync(committedPath, tampered);
  const badOut = path.join(base, 'bad-source-out.js');
  const badRes = runBuild(repo, ['--out', badOut]);
  assert.equal(badRes.status, 0, badRes.stderr);
  assert.doesNotMatch(badRes.stdout, /time_source=已提交快照 generated_at/);
  const badSnap = readSnapshot(base, path.relative(base, badOut));
  assert.notEqual(badSnap.parsed.generated_at, '2026-12-30T00:30:00Z');
  assert.equal(badSnap.parsed.generated_at, dataCommitUtc);
  // 恢复后 --check 对篡改快照仍失败。
  const tamperedCheck = runBuild(repo, ['--check']);
  assert.notEqual(tamperedCheck.status, 0);
  assert.match(tamperedCheck.stderr, /snapshot stale:/);
});
