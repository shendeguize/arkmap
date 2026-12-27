#!/usr/bin/env node
/**
 * 打包云函数源码 zip（仅白名单源码，不含 node_modules，由官方 CLI 云端安装依赖）。
 *
 * - 仅接受 `cloud-vX.Y.Z` 标签，校验严格语义版本、根 package.json 版本、标签提交与
 *   HEAD 一致且位于主线历史；
 * - 固定白名单分别收集 getMapData / submitStoreIssue；根目录入口必须为 index.js；
 * - 拒绝符号链接、禁止文件（.env、私钥/证书、日志等）与敏感内容，不复制 node_modules；
 * - 输出每个云函数独立 zip、cloud-package-manifest.json（tag/commit/逐文件 SHA256）与
 *   SHA256SUMS.txt；不部署、不调用微信、不创建 Release、不写入仓库。
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { isForbiddenPath, scanContent, sha256File } from './package-artifact.mjs';

export const CLOUD_TAG_RE = /^cloud-v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
export const CLOUD_FUNCTIONS = Object.freeze({
  getMapData: Object.freeze([
    'index.js',
    'lib.js',
    'package-lock.json',
    'package.json',
  ]),
  submitStoreIssue: Object.freeze([
    'config.json',
    'handler.js',
    'index.js',
    'lib.js',
    'package-lock.json',
    'package.json',
    'reservation.js',
  ]),
});
// 依赖锁仅在存在时打包，不要求两个函数都必须带锁。
export const OPTIONAL_SOURCE_FILES = Object.freeze(new Set(['package-lock.json']));

export function parseCloudTag(tag) {
  const text = typeof tag === 'string' ? tag : '';
  const match = text.match(CLOUD_TAG_RE);
  if (!match) {
    throw new Error('云函数标签必须为 cloud-vX.Y.Z（不允许前导零、预发布或构建元数据）');
  }
  return {
    tag: text,
    version: `${match[1]}.${match[2]}.${match[3]}`,
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
  };
}

function git(root, args, { allowFailure = false } = {}) {
  try {
    return execFileSync('git', args, {
      cwd: root,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trim();
  } catch (err) {
    if (allowFailure) return null;
    const detail = String((err && err.stderr) || (err && err.message) || err).trim();
    throw new Error(`git ${args[0]} 失败${detail ? `：${detail}` : ''}`);
  }
}

function gitShowBuffer(root, spec) {
  try {
    return execFileSync('git', ['show', spec], {
      cwd: root,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  } catch {
    return null;
  }
}

export function verifyCloudTag({
  root = process.cwd(),
  tag,
  mainRef = 'origin/main',
  commit = '',
} = {}) {
  const parsed = parseCloudTag(tag);
  const head = git(root, ['rev-parse', '--verify', 'HEAD']);
  let packageText;
  try {
    packageText = git(root, ['show', 'HEAD:package.json']);
  } catch (err) {
    throw new Error(`无法读取提交中的 package.json：${(err && err.message) || err}`);
  }
  let pkg;
  try {
    pkg = JSON.parse(packageText);
  } catch (err) {
    throw new Error(`无法解析提交中的 package.json：${(err && err.message) || err}`);
  }
  const packageVersion = typeof pkg.version === 'string' ? pkg.version.trim() : '';
  if (!packageVersion) throw new Error('package.json 缺少 version');
  if (packageVersion !== parsed.version) {
    throw new Error(`标签版本 ${parsed.version} 与 package.json version ${packageVersion} 不一致`);
  }
  const tagCommit = git(root, ['rev-parse', '--verify', `refs/tags/${parsed.tag}^{commit}`], {
    allowFailure: true,
  });
  if (!tagCommit) throw new Error(`本地缺少标签 ${parsed.tag} 指向的提交`);
  if (tagCommit !== head) {
    throw new Error(`当前检出提交 ${head.slice(0, 12)} 与标签 ${parsed.tag} 提交 ${tagCommit.slice(0, 12)} 不一致`);
  }
  if (commit) {
    if (!/^[0-9a-fA-F]{40}$/.test(String(commit))) {
      throw new Error('指定提交必须为完整 40 位提交哈希');
    }
    const resolvedCommit = git(root, ['rev-parse', '--verify', `${commit}^{commit}`], {
      allowFailure: true,
    });
    if (!resolvedCommit || resolvedCommit !== head) {
      throw new Error(`指定提交 ${String(commit).slice(0, 12)} 与当前 HEAD ${head.slice(0, 12)} 不一致`);
    }
  }
  const mainCommit = git(root, ['rev-parse', '--verify', `${mainRef}^{commit}`], {
    allowFailure: true,
  });
  if (!mainCommit) throw new Error(`无法解析主线分支 ${mainRef}`);
  const isAncestor = git(root, ['merge-base', '--is-ancestor', head, mainRef], {
    allowFailure: true,
  });
  if (isAncestor === null) {
    throw new Error(`标签提交 ${head.slice(0, 12)} 不在主线 ${mainRef} 历史中`);
  }
  return {
    tag: parsed.tag,
    version: parsed.version,
    commit: head,
    mainRef,
    mainCommit,
  };
}

export function isOptionalSourceFile(relPath) {
  return OPTIONAL_SOURCE_FILES.has(relPath);
}

function walkFunctionDir(root, name, whitelist, commit) {
  const dir = path.join(root, 'cloudfunctions', name);
  if (!fs.existsSync(dir)) throw new Error(`缺少云函数目录：cloudfunctions/${name}`);
  const dirStat = fs.lstatSync(dir);
  if (dirStat.isSymbolicLink() || !dirStat.isDirectory()) {
    throw new Error(`云函数目录非法：cloudfunctions/${name}`);
  }
  const rejected = [];
  const present = new Set();
  const walk = (absDir, relPrefix) => {
    const entries = fs
      .readdirSync(absDir, { withFileTypes: true })
      .sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      const rel = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
      const full = path.join(absDir, entry.name);
      const lstat = fs.lstatSync(full);
      if (lstat.isSymbolicLink()) {
        rejected.push({ relPath: rel, reason: 'symlink' });
        continue;
      }
      if (!relPrefix && entry.name === 'node_modules' && lstat.isDirectory()) continue;
      if (isForbiddenPath(rel)) {
        rejected.push({ relPath: rel, reason: isForbiddenPath(rel) });
        continue;
      }
      if (lstat.isDirectory()) {
        walk(full, rel);
        continue;
      }
      if (!lstat.isFile()) {
        rejected.push({ relPath: rel, reason: 'unsupported-file-type' });
        continue;
      }
      if (!whitelist.includes(rel)) {
        rejected.push({ relPath: rel, reason: 'not-in-whitelist' });
        continue;
      }
      const content = fs.readFileSync(full);
      const hit = scanContent(rel, content);
      if (hit) {
        rejected.push(hit);
        continue;
      }
      present.add(rel);
    }
  };
  walk(dir, '');
  if (rejected.length > 0) {
    throw new Error(
      `云函数 ${name} 发现禁止文件/内容：${rejected.map((r) => `${r.relPath}:${r.reason}`).join(', ')}`
    );
  }
  const required = whitelist.filter((rel) => !isOptionalSourceFile(rel));
  const missing = required.filter((rel) => !present.has(rel));
  if (missing.length > 0) {
    throw new Error(`云函数 ${name} 缺少白名单文件：${missing.join(', ')}`);
  }
  if (!whitelist.includes('index.js') || !present.has('index.js')) {
    throw new Error(`云函数 ${name} 缺少根目录入口 index.js`);
  }
  const committedPkg = gitShowBuffer(root, `${commit}:cloudfunctions/${name}/package.json`);
  if (!committedPkg) throw new Error(`标签提交缺少云函数 ${name} 的 package.json`);
  let pkg;
  try {
    pkg = JSON.parse(committedPkg.toString('utf8'));
  } catch {
    throw new Error(`云函数 ${name} 的 package.json 无法解析`);
  }
  const declaredMain = typeof pkg.main === 'string' ? pkg.main.trim() : '';
  if (declaredMain && declaredMain.replace(/^\.\//, '') !== 'index.js') {
    throw new Error(`云函数 ${name} 入口 ${declaredMain} 不是根目录 index.js`);
  }
  const files = whitelist
    .filter((rel) => present.has(rel))
    .sort()
    .map((rel) => {
      const full = path.join(dir, rel);
      const content = fs.readFileSync(full);
      const committed = gitShowBuffer(root, `${commit}:cloudfunctions/${name}/${rel}`);
      if (!committed || !committed.equals(content)) {
        throw new Error(`工作区文件与标签提交不一致：cloudfunctions/${name}/${rel}`);
      }
      return {
        path: rel,
        size: content.length,
        sha256: crypto.createHash('sha256').update(content).digest('hex'),
        full,
      };
    });
  return { files, lockfileIncluded: files.some((file) => file.path === 'package-lock.json') };
}

export function packageCloudFunctions({
  root = process.cwd(),
  tag,
  outDir,
  mainRef = 'origin/main',
  commit = '',
} = {}) {
  const parsed = parseCloudTag(tag);
  if (!outDir) throw new Error('缺少 --out');
  const resolvedRoot = path.resolve(root);
  const resolvedOut = path.resolve(outDir);
  if (resolvedOut === resolvedRoot || resolvedRoot.startsWith(resolvedOut + path.sep)) {
    throw new Error('输出目录不能是仓库根目录或其上级');
  }
  const tagInfo = verifyCloudTag({ root: resolvedRoot, tag: parsed.tag, mainRef, commit });
  if (fs.existsSync(resolvedOut)) {
    throw new Error(`输出目录已存在，拒绝覆盖：${resolvedOut}`);
  }
  // 先完成全部白名单与敏感内容扫描，避免失败时留下半成品。
  const prepared = Object.entries(CLOUD_FUNCTIONS).map(([name, whitelist]) => ({
    name,
    whitelist,
    ...walkFunctionDir(resolvedRoot, name, whitelist, tagInfo.commit),
  }));
  const unexpectedTopLevel = fs
    .readdirSync(path.join(resolvedRoot, 'cloudfunctions'), { withFileTypes: true })
    .map((entry) => entry.name)
    .filter((name) => !Object.prototype.hasOwnProperty.call(CLOUD_FUNCTIONS, name))
    .sort();
  if (unexpectedTopLevel.length > 0) {
    throw new Error(`cloudfunctions 目录存在未配置打包项：${unexpectedTopLevel.join(', ')}`);
  }
  fs.mkdirSync(resolvedOut, { recursive: true });

  const fixedTime = new Date('2000-01-01T00:00:00Z');
  const functions = [];
  for (const { name, files, lockfileIncluded } of prepared) {
    const zipName = `arkmap-cloudfunction-${name}-${parsed.tag}.zip`;
    const zipPath = path.join(resolvedOut, zipName);
    const stage = fs.mkdtempSync(path.join(resolvedOut, `.stage-${name}-`));
    try {
      for (const file of files) {
        const target = path.join(stage, file.path);
        fs.mkdirSync(path.dirname(target), { recursive: true });
        fs.copyFileSync(file.full, target);
        fs.chmodSync(target, 0o644);
        fs.utimesSync(target, fixedTime, fixedTime);
      }
      execFileSync('zip', ['-q', '-X', '-D', zipPath, ...files.map((file) => file.path)], {
        cwd: stage,
      });
    } finally {
      fs.rmSync(stage, { recursive: true, force: true });
    }
    const zipEntries = execFileSync('unzip', ['-Z1', zipPath], { encoding: 'utf8' })
      .split(/\r?\n/)
      .filter(Boolean)
      .sort();
    const expectedEntries = files.map((file) => file.path).sort();
    if (JSON.stringify(zipEntries) !== JSON.stringify(expectedEntries)) {
      throw new Error(`云函数 ${name} 打包条目与白名单不一致`);
    }
    if (!zipEntries.includes('index.js')) {
      throw new Error(`云函数 ${name} zip 根目录缺少 index.js`);
    }
    const zipSha = sha256File(zipPath);
    functions.push({
      name,
      entry: 'index.js',
      lockfileIncluded,
      fileCount: files.length,
      totalBytes: files.reduce((sum, file) => sum + file.size, 0),
      files: files.map(({ path: rel, size, sha256 }) => ({ path: rel, size, sha256 })),
      artifact: {
        name: zipName,
        size: fs.statSync(zipPath).size,
        sha256: zipSha,
      },
    });
  }

  const manifest = {
    tool: 'arkmap-cloud-package',
    tag: tagInfo.tag,
    version: tagInfo.version,
    commit: tagInfo.commit,
    mainRef: tagInfo.mainRef,
    functions,
  };
  const manifestPath = path.join(resolvedOut, 'cloud-package-manifest.json');
  fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n');
  const checksumPath = path.join(resolvedOut, 'SHA256SUMS.txt');
  const checksumLines = [
    ...functions.map((fn) => `${fn.artifact.sha256}  ${fn.artifact.name}`),
    `${sha256File(manifestPath)}  cloud-package-manifest.json`,
  ];
  fs.writeFileSync(checksumPath, checksumLines.join('\n') + '\n');
  return { manifest, manifestPath, checksumPath };
}

function parseArgs(argv) {
  const args = {
    root: process.cwd(),
    tag: '',
    mainRef: 'origin/main',
    commit: '',
    out: '',
    verifyOnly: false,
    githubOutput: '',
    summary: '',
    help: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--root') args.root = argv[++i] || '';
    else if (arg === '--tag') args.tag = argv[++i] || '';
    else if (arg === '--main-ref') args.mainRef = argv[++i] || '';
    else if (arg === '--commit') args.commit = argv[++i] || '';
    else if (arg === '--out') args.out = argv[++i] || '';
    else if (arg === '--verify-only') args.verifyOnly = true;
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
      console.log('usage: node scripts/release/package-cloud.mjs --tag cloud-vX.Y.Z [--out DIR] [--verify-only] [--root .] [--main-ref origin/main] [--commit SHA] [--github-output FILE] [--summary FILE]');
      return;
    }
    if (!args.tag) throw new Error('缺少 --tag');
    if (args.verifyOnly) {
      const info = verifyCloudTag({
        root: args.root,
        tag: args.tag,
        mainRef: args.mainRef,
        commit: args.commit,
      });
      appendOutput(args.githubOutput, [
        `tag=${info.tag}`,
        `version=${info.version}`,
        `commit=${info.commit}`,
      ]);
      console.log(JSON.stringify({ tool: 'arkmap-cloud-package', ok: true, ...info }, null, 2));
      return;
    }
    if (!args.out) throw new Error('缺少 --out');
    const result = packageCloudFunctions({
      root: args.root,
      tag: args.tag,
      outDir: args.out,
      mainRef: args.mainRef,
      commit: args.commit,
    });
    const { manifest, manifestPath, checksumPath } = result;
    const outputs = [
      `tag=${manifest.tag}`,
      `commit=${manifest.commit}`,
      `manifest_sha256=${sha256File(manifestPath)}`,
      `checksums_sha256=${sha256File(checksumPath)}`,
      `artifact_count=${manifest.functions.length}`,
    ];
    for (const fn of manifest.functions) {
      outputs.push(`${fn.name}_artifact=${fn.artifact.name}`);
      outputs.push(`${fn.name}_sha256=${fn.artifact.sha256}`);
    }
    appendOutput(args.githubOutput, outputs);
    if (args.summary) {
      const lines = [
        '## 云函数源码包',
        '',
        `- 标签：\`${manifest.tag}\`（版本 \`${manifest.version}\`，提交 \`${manifest.commit}\`）`,
        `- 清单：\`cloud-package-manifest.json\`（SHA256 \`${sha256File(manifestPath)}\`）`,
        '- 仅源码白名单，不含 `node_modules`；未部署、未上传微信、未创建 Release。',
      ];
      for (const fn of manifest.functions) {
        lines.push(
          `- \`${fn.name}\`：\`${fn.artifact.name}\`（${fn.artifact.size} 字节，${fn.fileCount} 个文件，SHA256 \`${fn.artifact.sha256}\`）`
        );
      }
      lines.push('');
      fs.appendFileSync(args.summary, lines.join('\n'));
    }
    console.log(JSON.stringify(manifest, null, 2));
  } catch (err) {
    console.log(
      JSON.stringify(
        {
          tool: 'arkmap-cloud-package',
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
