#!/usr/bin/env node
/**
 * 校验已提交的小程序兼容快照（miniprogram/data/）。
 *
 * 直接读取 Git HEAD 中的受控文件，不读取构建后的工作树，避免本地/CI 构建
 * 先把缺失文件重新生成出来而掩盖漏提交。检查 manifest 声明的城市包及其
 * stores 引用的门店详情是否都已提交；不扩展到其他城市源数据或页面打包逻辑。
 */
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SNAPSHOT_PREFIX = 'miniprogram/data';
const SAFE_CITY_FILE_RE = /^cities\/[a-z0-9-]{2,32}\.json$/;
const SAFE_STORE_ID_RE = /^[a-z0-9][a-z0-9-]{2,80}$/;

function git(root, args) {
  return execFileSync('git', args, {
    cwd: root,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

function gitErrorDetail(err) {
  const stderr = err && err.stderr ? String(err.stderr).trim() : '';
  return stderr || (err && err.message) || String(err);
}

function readCommittedTree(root, ref) {
  const entries = new Map();
  let output;
  try {
    git(root, ['rev-parse', '--verify', `${ref}^{commit}`]);
    output = git(root, ['ls-tree', '-r', '-z', ref, '--', SNAPSHOT_PREFIX]);
  } catch (err) {
    throw new Error(`无法读取 Git ${ref} 的 ${SNAPSHOT_PREFIX} 快照：${gitErrorDetail(err)}`);
  }
  for (const record of output.split('\0')) {
    if (!record) continue;
    const tab = record.indexOf('\t');
    if (tab < 0) continue;
    const [mode, type, sha] = record.slice(0, tab).split(' ');
    if (type !== 'blob' || mode === '120000') continue;
    entries.set(record.slice(tab + 1), sha);
  }
  return entries;
}

function readCommittedJson(root, entries, rel) {
  const sha = entries.get(rel);
  if (!sha) return { missing: true, rel };
  try {
    return { missing: false, rel, value: JSON.parse(git(root, ['cat-file', '-p', sha])) };
  } catch (err) {
    return { invalid: true, rel, error: gitErrorDetail(err) };
  }
}

/**
 * 读取并检查 Git HEAD 的 miniprogram/data 快照；失败抛出带缺失文件清单的 Error。
 */
export function checkBundledData({ root = ROOT, ref = 'HEAD' } = {}) {
  const repoRoot = path.resolve(root);
  const entries = readCommittedTree(repoRoot, ref);
  const manifestRel = `${SNAPSHOT_PREFIX}/manifest.json`;
  if (!entries.has(manifestRel)) {
    throw new Error(`已提交小程序快照检查失败（ref=${ref}）：缺少文件 ${manifestRel}`);
  }
  const manifestResult = readCommittedJson(repoRoot, entries, manifestRel);
  if (manifestResult.invalid) {
    throw new Error(`已提交小程序快照检查失败（ref=${ref}）：${manifestRel} 不是合法 JSON`);
  }
  const manifest = manifestResult.value;
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) {
    throw new Error(`已提交小程序快照检查失败（ref=${ref}）：${manifestRel} 缺少 cities`);
  }
  const cityNames = Object.keys(manifest.cities || {}).sort();
  if (cityNames.length === 0) {
    throw new Error(`已提交小程序快照检查失败（ref=${ref}）：${manifestRel} 的城市列表为空`);
  }

  const missing = [];
  const problems = [];
  let stores = 0;
  for (const city of cityNames) {
    const info = manifest.cities[city];
    const file = info && info.file;
    if (typeof file !== 'string' || !SAFE_CITY_FILE_RE.test(file)) {
      problems.push(`manifest.cities.${city}.file 不合法: ${String(file)}`);
      continue;
    }
    const cityRel = `${SNAPSHOT_PREFIX}/${file}`;
    const cityResult = readCommittedJson(repoRoot, entries, cityRel);
    if (cityResult.missing) {
      missing.push(`${cityRel}（被 manifest.cities.${city} 引用）`);
      continue;
    }
    if (cityResult.invalid) {
      problems.push(`城市包不是合法 JSON: ${cityRel}`);
      continue;
    }
    if (!Array.isArray(cityResult.value && cityResult.value.stores)) {
      problems.push(`城市包 stores 不是数组: ${cityRel}`);
      continue;
    }
    for (const store of cityResult.value.stores) {
      const id = store && store.id;
      if (typeof id !== 'string' || !SAFE_STORE_ID_RE.test(id)) {
        problems.push(`城市包门店 id 不合法: ${cityRel}`);
        continue;
      }
      const detailRel = `${SNAPSHOT_PREFIX}/stores/${id}.json`;
      if (!entries.has(detailRel)) {
        missing.push(`${detailRel}（被 ${cityRel} 引用）`);
        continue;
      }
      const detailResult = readCommittedJson(repoRoot, entries, detailRel);
      if (detailResult.invalid) {
        problems.push(`门店详情不是合法 JSON: ${detailRel}`);
        continue;
      }
      if (!detailResult.value || detailResult.value.id !== id) {
        problems.push(`门店详情 id 不匹配: ${detailRel}`);
        continue;
      }
      stores += 1;
    }
  }

  if (missing.length > 0 || problems.length > 0) {
    const lines = [];
    if (missing.length > 0) {
      lines.push(`已提交快照缺少文件 (${missing.length}):`, ...missing.map((item) => `- ${item}`));
    }
    if (problems.length > 0) {
      lines.push(`已提交快照结构问题 (${problems.length}):`, ...problems.map((item) => `- ${item}`));
    }
    throw new Error(`已提交小程序快照检查失败（ref=${ref}）：\n${lines.join('\n')}`);
  }

  return {
    ref,
    version: typeof manifest.version === 'string' ? manifest.version : '',
    cities: cityNames,
    stores,
  };
}

function main() {
  try {
    const report = checkBundledData();
    console.log(
      `check-bundled-data OK (ref=${report.ref}): version=${report.version || '-'} cities=${report.cities.join(',')} stores=${report.stores}`
    );
  } catch (err) {
    console.error(err && err.message ? err.message : String(err));
    process.exitCode = 1;
  }
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) main();
