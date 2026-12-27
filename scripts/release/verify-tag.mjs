#!/usr/bin/env node
/**
 * 校验正式发布标签 vX.Y.Z：
 * - 仅接受正式语义版本 vMAJOR.MINOR.PATCH（无前导零、无预发布/构建元数据）；
 * - 标签版本必须与 package.json 的 version 一致；
 * - 当前检出的标签提交必须等于标签指向的提交，且已在主线历史中。
 *
 * 只读 git 与文件，不写仓库、不提交、不推送、不输出敏感信息。
 */
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export const RELEASE_TAG_RE = /^v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;

export function parseReleaseTag(tag) {
  const text = typeof tag === 'string' ? tag : '';
  const match = text.match(RELEASE_TAG_RE);
  if (!match) {
    throw new Error('发布标签必须为正式语义版本 vX.Y.Z（不允许前导零、预发布或构建元数据）');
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

export function verifyReleaseTag({ root = process.cwd(), tag, mainRef = 'origin/main' } = {}) {
  const parsed = parseReleaseTag(tag);
  const head = git(root, ['rev-parse', '--verify', 'HEAD']);
  // 读取标签提交中的 package.json，避免工作区未提交改动绕过版本校验。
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
  const mainCommit = git(root, ['rev-parse', '--verify', `${mainRef}^{commit}`], { allowFailure: true });
  if (!mainCommit) throw new Error(`无法解析主线分支 ${mainRef}`);
  const isAncestor = git(root, ['merge-base', '--is-ancestor', head, mainRef], { allowFailure: true });
  // merge-base --is-ancestor 成功时输出为空字符串，失败返回 null。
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

function parseArgs(argv) {
  const args = {
    root: process.cwd(),
    tag: '',
    mainRef: 'origin/main',
    githubOutput: '',
    json: true,
    help: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--root') args.root = argv[++i] || '';
    else if (arg === '--tag') args.tag = argv[++i] || '';
    else if (arg === '--main-ref') args.mainRef = argv[++i] || '';
    else if (arg === '--github-output') args.githubOutput = argv[++i] || '';
    else if (arg === '--json') args.json = true;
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
      console.log('usage: node scripts/release/verify-tag.mjs --tag vX.Y.Z [--root .] [--main-ref origin/main] [--github-output FILE]');
      return;
    }
    if (!args.tag) throw new Error('缺少 --tag');
    const result = verifyReleaseTag({ root: path.resolve(args.root), tag: args.tag, mainRef: args.mainRef });
    appendOutput(args.githubOutput, [
      `version=${result.version}`,
      `commit=${result.commit}`,
      `tag=${result.tag}`,
    ]);
    console.log(JSON.stringify({ tool: 'arkmap-release-tag', ok: true, ...result }, null, 2));
  } catch (err) {
    console.log(
      JSON.stringify(
        {
          tool: 'arkmap-release-tag',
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
