#!/usr/bin/env node
/**
 * Offline store coverage CLI.
 *
 *   node scripts/store-coverage.mjs --out /tmp/coverage.json
 *   node scripts/store-coverage.mjs --out /tmp/coverage.json --details /tmp/coverage-details.json
 *   node scripts/store-coverage.mjs --out /tmp/coverage.json --batches a.json,b.json
 *
 * Writes only to paths given on the command line; never edits data/.
 * Stdout public JSON is the fixed aggregate shape:
 *   { cities:[{id,name,target,visible,eligible,pending,stale,duplicates,arknights}], totalEligible, totalTarget }
 * The full per-store risk detail is written only when --details is passed.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  analyzeCoverage,
  buildDetailsPayload,
  buildPublicMetrics,
  defaultRoot,
  readJsonFile,
  storeFingerprint,
  writeJsonFile,
} from './lib/store-coverage.mjs';

export function parseArgs(argv) {
  const args = {
    root: null,
    out: null,
    details: null,
    batches: [],
    now: null,
    pretty: false,
    fingerprints: [],
  };
  const takeValue = (name, i) => {
    const value = argv[i + 1];
    if (value === undefined || value.startsWith('--')) throw new Error(`${name} 缺少参数值`);
    return value;
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--root') { args.root = takeValue(arg, i); i++; }
    else if (arg === '--out') { args.out = takeValue(arg, i); i++; }
    else if (arg === '--details') { args.details = takeValue(arg, i); i++; }
    else if (arg === '--now') { args.now = takeValue(arg, i); i++; }
    else if (arg === '--batches') {
      const value = takeValue(arg, i);
      i++;
      if (!value) throw new Error('--batches 需要逗号分隔的文件路径');
      args.batches.push(...value.split(',').filter(Boolean));
    } else if (arg === '--batch') {
      const value = takeValue(arg, i);
      i++;
      if (!value) throw new Error('--batch 需要文件路径');
      args.batches.push(value);
    } else if (arg === '--fingerprint') {
      const value = takeValue(arg, i);
      i++;
      args.fingerprints.push(value);
    } else if (arg === '--pretty') args.pretty = true;
    else if (arg === '--help' || arg === '-h') args.help = true;
    else throw new Error(`未知参数: ${arg}`);
  }
  return args;
}

function loadBatchFiles(files, root) {
  return files.map((file) => {
    const resolved = path.isAbsolute(file) ? file : path.resolve(root, file);
    return readJsonFile(resolved);
  });
}

export function runCoverage(argv = process.argv.slice(2)) {
  const args = parseArgs(argv);
  if (args.help) {
    console.log(
      [
        '用法: node scripts/store-coverage.mjs --out <coverage.json> [选项]',
        '  --out <file>       写入公开汇总 JSON（固定字段，仅汇总数）',
        '  --details <file>   写入本地审核用详情 JSON（门店风险、重复警报；不要公开）',
        '  --batches <files>  逗号分隔的批次 JSON，用于跨批去重提示（只读，不导入）',
        '  --fingerprint <file> 计算门店内容指纹（可重复；只读，不要求 --out）',
        '                     用于填写 data/reviews/distinct-stores.json 的 stores[].fingerprint',
        '  --root <dir>       指定仓库根目录（默认脚本所在仓库）',
        '  --now <ISO>        覆盖当前时间（测试/复现用）',
        '  --pretty           人类可读缩进输出（仍为合法 JSON）',
        '  --help             显示帮助',
      ].join('\n')
    );
    return null;
  }
  const root = args.root ? path.resolve(args.root) : defaultRoot();
  if (args.fingerprints.length > 0 && !args.out) {
    const rows = args.fingerprints.map((file) => {
      const resolved = path.isAbsolute(file) ? file : path.resolve(root, file);
      const store = readJsonFile(resolved);
      return {
        id: store.id,
        name: store.name,
        floor: store.floor,
        address: store.address,
        fingerprint: storeFingerprint(store),
      };
    });
    console.log(JSON.stringify(rows, null, args.pretty ? 2 : 0));
    return { fingerprints: rows };
  }
  if (!args.out) throw new Error('缺少 --out <coverage.json> 输出路径');
  const batches = loadBatchFiles(args.batches, root);
  const report = analyzeCoverage({
    root,
    now: args.now || new Date(),
    batches,
  });
  const publicMetrics = buildPublicMetrics(report);
  const summaryText = report.summary;
  writeJsonFile(args.out, publicMetrics);
  if (args.details) {
    writeJsonFile(args.details, {
      ...buildDetailsPayload(report),
      summary: summaryText,
    });
  }
  console.log(summaryText);
  console.log(`已写入公开汇总: ${path.resolve(args.out)}`);
  if (args.details) console.log(`已写入本地审核详情: ${path.resolve(args.details)}`);
  return { report, publicMetrics };
}

const normalizeLocalPath = (file) => {
  try {
    return fs.realpathSync(file);
  } catch {
    return path.resolve(file);
  }
};
const isMain =
  Boolean(process.argv[1]) &&
  normalizeLocalPath(process.argv[1]) === normalizeLocalPath(fileURLToPath(import.meta.url));
if (isMain) {
  try {
    runCoverage();
  } catch (err) {
    console.error(`store-coverage 失败: ${err.message}`);
    process.exit(1);
  }
}
