#!/usr/bin/env node
/**
 * 本地离线快速验证：
 * 1) 确认 miniprogram/snapshots/national.js 与源数据/Go --web 公开投影一致且可重复（--check）；
 * 2) 运行新增 mini-* 测试及旧 miniprogram / submit 模拟测试。
 *
 * 不联网、不启动微信开发者工具、不修改工作树；Go 构建与快照比对均使用临时目录，
 * --check 以快照内 generated_at 全量重建并逐字节比对（不依赖 Git 历史或跨日时间）。
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TESTS_DIR = path.join(ROOT, 'tests');

function run(command, args, options = {}) {
  const result = execFileSync(command, args, {
    cwd: ROOT,
    encoding: 'utf8',
    stdio: options.capture ? ['ignore', 'pipe', 'pipe'] : 'inherit',
    ...options,
  });
  return result;
}

function listTests() {
  const names = fs.readdirSync(TESTS_DIR).filter((name) => name.endsWith('.test.mjs')).sort();
  const selected = new Set();
  for (const name of names) {
    if (/^mini-/.test(name)) selected.add(name);
    if (name === 'miniprogram.test.mjs' || name === 'miniprogram-sim.test.mjs') selected.add(name);
    if (/^submit-/.test(name)) selected.add(name);
  }
  return [...selected].map((name) => path.join('tests', name));
}

function main() {
  const snapshotPath = path.join(ROOT, 'miniprogram/snapshots/national.js');
  if (!fs.existsSync(snapshotPath)) {
    console.error('缺少全国快照: miniprogram/snapshots/national.js，请先运行 npm run mini:sync');
    process.exitCode = 1;
    return;
  }
  const snapshotText = fs.readFileSync(snapshotPath, 'utf8');
  if (!snapshotText.startsWith('module.exports = {')) {
    console.error('全国快照格式不合法');
    process.exitCode = 1;
    return;
  }
  run(process.execPath, [path.join('scripts', 'build-mini-national.mjs'), '--check']);
  const tests = listTests();
  if (tests.length === 0) {
    console.error('未找到可运行的测试');
    process.exitCode = 1;
    return;
  }
  run(process.execPath, ['--test', ...tests]);
  console.log(`mini:verify OK (${tests.length} test files)`);
}

try {
  main();
} catch (err) {
  const detail = err && err.status !== undefined ? `exit ${err.status}` : (err && err.message) || String(err);
  console.error(`mini:verify FAILED: ${detail}`);
  process.exitCode = 1;
}
