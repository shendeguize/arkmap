#!/usr/bin/env node
/**
 * 打包可追溯的小程序发布包与校验清单。
 *
 * - 仅从当前提交的 miniprogram/ 与 project.config.json 白名单收集文件；
 * - 严格拒绝私密/敏感文件（.env*、project.private.config.json、私钥/证书、
 *   node_modules、dist、.git、日志等）以及内容中的私钥块/常见凭据；
 * - 输出 zip（确定性 mtime，不含时间戳差异）与 SHA256SUMS、release-manifest.json；
 * - 不读取、不写入任何真实密钥，不上传、不提交、不推送。
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { parseReleaseTag } from './verify-tag.mjs';

export const FORBIDDEN_NAMES = [
  /^\.env(?:\.|$)/i,
  /^project\.private\.config\.json$/i,
  /\.pem$/i,
  /\.key$/i,
  /\.p12$/i,
  /\.pfx$/i,
  /\.crt$/i,
  /\.cer$/i,
  /^id_rsa(?:\.|$)/i,
  /^id_ed25519(?:\.|$)/i,
  /\.log$/i,
  /^\.DS_Store$/,
];
export const FORBIDDEN_DIRS = new Set([
  'node_modules',
  '.git',
  'dist',
  '.follow-cursor',
  'coverage',
]);
export const FORBIDDEN_CONTENT_PATTERNS = [
  { re: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/, label: 'private-key-block' },
  { re: /-----BEGIN CERTIFICATE-----/, label: 'certificate-block' },
  { re: /\bgh[pousr]_[A-Za-z0-9]{20,}\b/, label: 'github-token' },
  { re: /\bsk-[A-Za-z0-9]{20,}\b/, label: 'api-key' },
  { re: /(?:token|secret|password|private[_-]?key)\s*[:=]\s*['"][A-Za-z0-9/+_-]{16,}['"]/i, label: 'credential-assignment' },
];

export function isForbiddenPath(relPath) {
  const normalized = String(relPath || '').replace(/\\/g, '/');
  const parts = normalized.split('/').filter(Boolean);
  if (parts.some((part) => FORBIDDEN_DIRS.has(part))) return 'forbidden-dir';
  const base = parts[parts.length - 1] || '';
  if (FORBIDDEN_NAMES.some((re) => re.test(base))) return 'forbidden-name';
  if (normalized.includes('..')) return 'path-traversal';
  return '';
}

export function scanContent(relPath, buffer) {
  const text = buffer.toString('utf8');
  for (const item of FORBIDDEN_CONTENT_PATTERNS) {
    if (item.re.test(text)) return { relPath, reason: item.label };
  }
  return null;
}

function listFiles(dir, prefix) {
  const out = [];
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    const full = path.join(dir, entry.name);
    const rel = `${prefix}/${entry.name}`;
    // 禁止文件/目录与符号链接必须进入拒绝列表，而不是被静默忽略。
    if (entry.isSymbolicLink() || isForbiddenPath(rel)) {
      out.push(rel);
      continue;
    }
    if (entry.isDirectory()) out.push(...listFiles(full, rel));
    else if (entry.isFile()) out.push(rel);
  }
  return out;
}

export function collectReleaseFiles(root) {
  const rels = [];
  if (fs.existsSync(path.join(root, 'project.config.json'))) rels.push('project.config.json');
  rels.push(...listFiles(path.join(root, 'miniprogram'), 'miniprogram'));
  rels.sort();
  const files = [];
  const rejected = [];
  for (const rel of rels) {
    const forbidden = isForbiddenPath(rel);
    if (forbidden) {
      rejected.push({ relPath: rel, reason: forbidden });
      continue;
    }
    const full = path.join(root, rel);
    const stat = fs.lstatSync(full);
    if (stat.isSymbolicLink()) {
      rejected.push({ relPath: rel, reason: 'symlink' });
      continue;
    }
    const content = fs.readFileSync(full);
    const hit = scanContent(rel, content);
    if (hit) {
      rejected.push(hit);
      continue;
    }
    files.push({
      path: rel,
      size: content.length,
      sha256: crypto.createHash('sha256').update(content).digest('hex'),
      full,
    });
  }
  return { files, rejected };
}

export function sha256File(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

function gitValue(root, args) {
  try {
    return execFileSync('git', args, {
      cwd: root,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trim();
  } catch {
    return '';
  }
}

export function buildReleasePackage({
  root = process.cwd(),
  tag,
  outDir,
  commit = '',
  builtAt = new Date().toISOString(),
  dataVersion = '',
} = {}) {
  const parsed = parseReleaseTag(tag);
  if (!outDir) throw new Error('缺少 --out');
  const resolvedRoot = path.resolve(root);
  const resolvedOut = path.resolve(outDir);
  if (resolvedOut === resolvedRoot || resolvedRoot.startsWith(resolvedOut + path.sep)) {
    throw new Error('输出目录不能是仓库根目录或其上级');
  }
  const headCommit = gitValue(resolvedRoot, ['rev-parse', '--verify', 'HEAD']);
  if (!headCommit) throw new Error('无法解析当前提交');
  if (commit) {
    const resolvedCommit = gitValue(resolvedRoot, ['rev-parse', '--verify', `${commit}^{commit}`]);
    if (!resolvedCommit || resolvedCommit !== headCommit) {
      throw new Error(`指定提交 ${String(commit).slice(0, 12)} 与当前 HEAD ${headCommit.slice(0, 12)} 不一致`);
    }
  }
  const actualCommit = headCommit;
  let resolvedDataVersion = dataVersion;
  if (!resolvedDataVersion) {
    try {
      const manifest = JSON.parse(
        fs.readFileSync(path.join(resolvedRoot, 'miniprogram', 'data', 'manifest.json'), 'utf8')
      );
      if (manifest && typeof manifest.version === 'string') resolvedDataVersion = manifest.version;
    } catch {
      resolvedDataVersion = '';
    }
  }
  const { files, rejected } = collectReleaseFiles(resolvedRoot);
  if (rejected.length > 0) {
    throw new Error(`发布包发现禁止文件/内容：${rejected.map((r) => `${r.relPath}:${r.reason}`).join(', ')}`);
  }
  if (!files.some((f) => f.path === 'project.config.json')) {
    throw new Error('缺少 project.config.json');
  }
  if (!files.some((f) => f.path === 'miniprogram/app.json')) {
    throw new Error('缺少 miniprogram/app.json');
  }
  if (fs.existsSync(resolvedOut)) {
    throw new Error(`输出目录已存在，拒绝覆盖：${resolvedOut}`);
  }
  fs.mkdirSync(resolvedOut, { recursive: true });

  const zipName = `arkmap-miniprogram-${parsed.tag}.zip`;
  const zipPath = path.join(resolvedOut, zipName);
  const stage = fs.mkdtempSync(path.join(resolvedOut, '.stage-'));
  try {
    for (const file of files) {
      const target = path.join(stage, file.path);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.copyFileSync(file.full, target);
    }
    // 确定性 zip：统一 mtime，避免打包时间影响可复现性。
    const fixedTime = new Date('2000-01-01T00:00:00Z');
    for (const file of files) {
      fs.utimesSync(path.join(stage, file.path), fixedTime, fixedTime);
    }
    execFileSync('zip', ['-q', '-X', '-D', zipPath, ...files.map((file) => file.path)], { cwd: stage });
  } finally {
    fs.rmSync(stage, { recursive: true, force: true });
  }
  const zipSha = sha256File(zipPath);
  const checksumLines = [
    `${zipSha}  ${zipName}`,
    ...files.map((file) => `${file.sha256}  ${file.path}`),
  ];
  const checksumPath = path.join(resolvedOut, 'SHA256SUMS.txt');
  fs.writeFileSync(checksumPath, checksumLines.join('\n') + '\n');

  const manifest = {
    tool: 'arkmap-release-package',
    tag: parsed.tag,
    version: parsed.version,
    commit: actualCommit,
    builtAt,
    dataVersion: resolvedDataVersion || null,
    files: files.map(({ path: rel, size, sha256 }) => ({ path: rel, size, sha256 })),
    fileCount: files.length,
    totalBytes: files.reduce((sum, file) => sum + file.size, 0),
    artifact: {
      name: zipName,
      size: fs.statSync(zipPath).size,
      sha256: zipSha,
    },
    checksums: {
      name: 'SHA256SUMS.txt',
      sha256: sha256File(checksumPath),
    },
    rejectedCount: rejected.length,
  };
  const manifestPath = path.join(resolvedOut, 'release-manifest.json');
  fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n');
  return { manifest, manifestPath, zipPath, checksumPath };
}

function parseArgs(argv) {
  const args = {
    root: process.cwd(),
    tag: '',
    out: '',
    commit: '',
    dataVersion: '',
    githubOutput: '',
    summary: '',
    help: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--root') args.root = argv[++i] || '';
    else if (arg === '--tag') args.tag = argv[++i] || '';
    else if (arg === '--out') args.out = argv[++i] || '';
    else if (arg === '--commit') args.commit = argv[++i] || '';
    else if (arg === '--data-version') args.dataVersion = argv[++i] || '';
    else if (arg === '--github-output') args.githubOutput = argv[++i] || '';
    else if (arg === '--summary') args.summary = argv[++i] || '';
    else if (arg === '--help' || arg === '-h') args.help = true;
    else throw new Error(`未知参数: ${arg}`);
  }
  return args;
}

function appendOutput(file, lines) {
  if (!file) return;
  fs.appendFileSync(file, lines.join('\n') + '\n');
}

async function main() {
  try {
    const args = parseArgs(process.argv.slice(2));
    if (args.help) {
      console.log('usage: node scripts/release/package-artifact.mjs --tag vX.Y.Z --out DIR [--root .] [--commit SHA] [--data-version V] [--github-output FILE] [--summary FILE]');
      return;
    }
    if (!args.tag) throw new Error('缺少 --tag');
    if (!args.out) throw new Error('缺少 --out');
    const result = buildReleasePackage({
      root: args.root,
      tag: args.tag,
      outDir: args.out,
      commit: args.commit,
      dataVersion: args.dataVersion,
    });
    const { manifest, manifestPath } = result;
    appendOutput(args.githubOutput, [
      `artifact=${manifest.artifact.name}`,
      `artifact_sha256=${manifest.artifact.sha256}`,
      `manifest_sha256=${sha256File(manifestPath)}`,
      `file_count=${manifest.fileCount}`,
      `commit=${manifest.commit}`,
    ]);
    if (args.summary) {
      fs.appendFileSync(
        args.summary,
        [
          '## 发布包',
          '',
          `- 产物：\`${manifest.artifact.name}\`（${manifest.artifact.size} 字节，${manifest.fileCount} 个文件）`,
          `- SHA256：\`${manifest.artifact.sha256}\``,
          `- 清单：\`release-manifest.json\`（SHA256 \`${manifest.checksums.sha256}\`）`,
          `- 提交：\`${manifest.commit}\`；标签：\`${manifest.tag}\`；数据版本：\`${manifest.dataVersion || '未知'}\``,
          '- 已扫描禁止文件/私密内容：0 项',
          '',
        ].join('\n')
      );
    }
    console.log(JSON.stringify(manifest, null, 2));
  } catch (err) {
    console.log(
      JSON.stringify(
        {
          tool: 'arkmap-release-package',
          ok: false,
          error: String((err && err.message) || err),
        },
        null,
        2
      )
    );
    process.exitCode = 1;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
