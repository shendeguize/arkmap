#!/usr/bin/env node
/**
 * 通过官方 miniprogram-ci 将已校验的发布包上传为微信“开发版本”。
 *
 * 严格限制：
 * - 只调用 ci.upload（开发版本），不调用提审、发布、预览等接口；
 * - 上传前再次核对门槛报告（无阻塞项 + 真机证据齐全 + 线上数据检查通过）、
 *   发布包 SHA256/文件清单、标签/版本/提交一致性；
 * - 私钥仅通过 --key-path 指定的独立文件读取（不得位于仓库或发布包内），
 *   不写入产物、不打印、错误信息脱敏；
 * - 不满足任一条件即拒绝上传（fail-closed），不提交、不推送。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { parseReleaseTag } from './verify-tag.mjs';
import { isForbiddenPath, scanContent } from './package-artifact.mjs';

export const ALLOWED_UPLOAD_CHANNEL = 'develop';

function sha256(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function redact(value, keyText) {
  let text = typeof value === 'string' ? value : String(value ?? '');
  if (keyText) text = text.split(keyText).join('[REDACTED]');
  text = text.replace(/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g, '[REDACTED]');
  text = text.replace(/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/g, '[REDACTED]');
  text = text.replace(/\bgh[pousr]_[A-Za-z0-9]{20,}\b/g, '[REDACTED]');
  return text;
}

function sanitizeObject(value, keyText, depth = 0) {
  if (depth > 5) return '[TRUNCATED]';
  if (typeof value === 'string') return redact(value, keyText);
  if (typeof value === 'number' || typeof value === 'boolean' || value === null) return value;
  if (Array.isArray(value)) return value.map((item) => sanitizeObject(item, keyText, depth + 1));
  if (value && typeof value === 'object') {
    const out = {};
    for (const [key, item] of Object.entries(value)) {
      if (/private[_-]?key|secret|token|password/i.test(key)) {
        out[key] = '[REDACTED]';
      } else {
        out[key] = sanitizeObject(item, keyText, depth + 1);
      }
    }
    return out;
  }
  return String(value);
}

export function loadPrivateKey(keyPath, { forbiddenRoots = [] } = {}) {
  if (!keyPath || typeof keyPath !== 'string') {
    throw Object.assign(new Error('缺少私钥文件路径，拒绝上传'), { code: 'MISSING_PRIVATE_KEY' });
  }
  const resolved = path.resolve(keyPath);
  for (const root of forbiddenRoots.filter(Boolean)) {
    const resolvedRoot = path.resolve(root);
    if (resolved === resolvedRoot || resolved.startsWith(resolvedRoot + path.sep)) {
      throw Object.assign(new Error('私钥文件不得位于仓库或发布包目录内'), { code: 'KEY_IN_FORBIDDEN_PATH' });
    }
  }
  let stat;
  try {
    stat = fs.lstatSync(resolved);
  } catch {
    throw Object.assign(new Error('私钥文件不存在，拒绝上传'), { code: 'MISSING_PRIVATE_KEY' });
  }
  if (!stat.isFile() || stat.isSymbolicLink()) {
    throw Object.assign(new Error('私钥路径必须是普通文件'), { code: 'INVALID_PRIVATE_KEY' });
  }
  const text = fs.readFileSync(resolved, 'utf8');
  if (!/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/.test(text) || !/-----END [A-Z0-9 ]*PRIVATE KEY-----/.test(text)) {
    throw Object.assign(new Error('私钥文件格式无效（缺少 PEM 私钥块）'), { code: 'INVALID_PRIVATE_KEY' });
  }
  return { path: resolved, text };
}

export function verifyGateReport(gateReport, { tag, version, commit }) {
  const parsed = parseReleaseTag(tag);
  if (!gateReport || typeof gateReport !== 'object') {
    throw Object.assign(new Error('缺少上传门槛报告，拒绝上传'), { code: 'GATE_REPORT_MISSING' });
  }
  if (gateReport.ready !== true) {
    const reasons = Array.isArray(gateReport.reasons) ? gateReport.reasons.join(',') : '';
    throw Object.assign(new Error(`上传门槛未通过${reasons ? `：${reasons}` : ''}，拒绝上传`), {
      code: 'GATE_NOT_READY',
      reasons: Array.isArray(gateReport.reasons) ? gateReport.reasons : [],
    });
  }
  if (gateReport.tag !== parsed.tag || gateReport.version !== parsed.version) {
    throw Object.assign(new Error('门槛报告标签/版本与当前发布不一致'), { code: 'GATE_MISMATCH' });
  }
  // 发布提交必须明确且一致，禁止缺失提交字段或绕过 --commit 绑定。
  if (!commit || typeof commit !== 'string' || !commit) {
    throw Object.assign(new Error('缺少发布提交 SHA，拒绝上传'), { code: 'COMMIT_REQUIRED' });
  }
  if (gateReport.commit !== commit) {
    throw Object.assign(new Error('门槛报告提交与发布提交不一致'), { code: 'GATE_MISMATCH' });
  }
  if (gateReport.online !== true) {
    throw Object.assign(new Error('上传门槛未包含线上 map-data 检查，拒绝上传'), { code: 'GATE_ONLINE_UNCHECKED' });
  }
  if (gateReport.deviceEvidencePresent !== true) {
    throw Object.assign(new Error('缺少真机验收证据，拒绝上传'), { code: 'DEVICE_EVIDENCE_MISSING' });
  }
  if (
    gateReport.readinessOk === false ||
    gateReport.verdict === 'blocked' ||
    (Array.isArray(gateReport.blockers) && gateReport.blockers.length > 0)
  ) {
    throw Object.assign(new Error('门槛报告未通过自动就绪检查，拒绝上传'), { code: 'GATE_NOT_READY' });
  }
  const reasons = Array.isArray(gateReport.reasons) ? gateReport.reasons : [];
  const blocking = reasons.filter((reason) => {
    const text = String(reason || '');
    const code = text.includes(':') ? text.slice(text.indexOf(':') + 1) : text;
    return !/^AUTO_REVIEW_/.test(code);
  });
  if (blocking.length > 0) {
    throw Object.assign(new Error(`上传门槛存在未满足项：${blocking.join(',')}，拒绝上传`), {
      code: 'GATE_NOT_READY',
      reasons,
    });
  }
  // 人工/未知项代码单独校验，防止 gate 报告被篡改为 ready 但保留关键缺口代码。
  const criticalManual = (Array.isArray(gateReport.manualCodes) ? gateReport.manualCodes : []).filter(
    (code) => code && !/^AUTO_REVIEW_/.test(String(code))
  );
  const criticalUnknown = (Array.isArray(gateReport.unknownCodes) ? gateReport.unknownCodes : []).filter(
    (code) => code && !/^AUTO_REVIEW_/.test(String(code))
  );
  if (criticalManual.length > 0 || criticalUnknown.length > 0) {
    throw Object.assign(
      new Error(
        `上传门槛存在关键缺口：${[...criticalManual, ...criticalUnknown].join(',')}，拒绝上传`
      ),
      {
        code: 'GATE_NOT_READY',
        reasons: [...criticalManual, ...criticalUnknown],
      }
    );
  }
  return true;
}

export function verifyReleaseArtifact({
  artifactDir,
  tag,
  version,
  commit,
  extractDir,
}) {
  const parsed = parseReleaseTag(tag);
  if (version && version !== parsed.version) {
    throw Object.assign(new Error(`版本 ${version} 与标签 ${parsed.tag} 不一致`), { code: 'VERSION_MISMATCH' });
  }
  const manifestPath = path.join(artifactDir, 'release-manifest.json');
  let manifest;
  try {
    manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  } catch {
    throw Object.assign(new Error('缺少或无法解析 release-manifest.json'), { code: 'MANIFEST_MISSING' });
  }
  if (manifest.tag !== parsed.tag || manifest.version !== parsed.version) {
    throw Object.assign(new Error('发布清单标签/版本与当前发布不一致'), { code: 'MANIFEST_MISMATCH' });
  }
  if (!commit || manifest.commit !== commit) {
    throw Object.assign(new Error('发布清单提交与当前发布提交不一致'), { code: 'MANIFEST_MISMATCH' });
  }
  const artifactName = manifest.artifact?.name;
  if (!artifactName || isForbiddenPath(artifactName) || path.basename(artifactName) !== artifactName) {
    throw Object.assign(new Error('发布包名称非法'), { code: 'ARTIFACT_INVALID' });
  }
  const zipPath = path.join(artifactDir, artifactName);
  if (!fs.existsSync(zipPath) || fs.lstatSync(zipPath).isSymbolicLink()) {
    throw Object.assign(new Error('缺少发布包 zip'), { code: 'ARTIFACT_MISSING' });
  }
  const zipBuf = fs.readFileSync(zipPath);
  if (sha256(zipBuf) !== manifest.artifact.sha256) {
    throw Object.assign(new Error('发布包 SHA256 与清单不一致'), { code: 'ARTIFACT_SHA_MISMATCH' });
  }
  if (manifest.artifact.size !== undefined && manifest.artifact.size !== zipBuf.length) {
    throw Object.assign(new Error('发布包大小与清单不一致'), { code: 'ARTIFACT_SHA_MISMATCH' });
  }
  const checksumsName = manifest.checksums?.name;
  if (!checksumsName || isForbiddenPath(checksumsName) || path.basename(checksumsName) !== checksumsName) {
    throw Object.assign(new Error('校验清单名称非法'), { code: 'CHECKSUM_INVALID' });
  }
  const checksumsPath = path.join(artifactDir, checksumsName);
  if (!fs.existsSync(checksumsPath) || fs.lstatSync(checksumsPath).isSymbolicLink()) {
    throw Object.assign(new Error('缺少 SHA256SUMS.txt'), { code: 'CHECKSUM_MISSING' });
  }
  const checksumLines = fs.readFileSync(checksumsPath, 'utf8').trim().split(/\r?\n/).filter(Boolean);
  const expected = new Map();
  for (const line of checksumLines) {
    const match = line.match(/^([a-f0-9]{64})  (.+)$/);
    if (!match) throw Object.assign(new Error('SHA256SUMS.txt 格式非法'), { code: 'CHECKSUM_INVALID' });
    if (expected.has(match[2])) {
      throw Object.assign(new Error(`SHA256SUMS.txt 存在重复条目：${match[2]}`), { code: 'CHECKSUM_INVALID' });
    }
    expected.set(match[2], match[1]);
  }
  if (expected.get(manifest.artifact.name) !== manifest.artifact.sha256) {
    throw Object.assign(new Error('SHA256SUMS.txt 中的发布包哈希不一致'), { code: 'ARTIFACT_SHA_MISMATCH' });
  }
  if (manifest.checksums.sha256 && sha256(fs.readFileSync(checksumsPath)) !== manifest.checksums.sha256) {
    throw Object.assign(new Error('SHA256SUMS.txt 哈希与清单不一致'), { code: 'CHECKSUM_MISMATCH' });
  }
  if (!Array.isArray(manifest.files) || manifest.files.length === 0) {
    throw Object.assign(new Error('发布清单缺少文件列表'), { code: 'MANIFEST_MISSING' });
  }
  const listed = new Set();
  for (const file of manifest.files) {
    if (!file || typeof file.path !== 'string' || !file.path || isForbiddenPath(file.path) || listed.has(file.path)) {
      throw Object.assign(new Error(`发布清单文件条目非法：${file && file.path ? file.path : ''}`), {
        code: 'MANIFEST_INVALID',
      });
    }
    listed.add(file.path);
  }
  // 解压前检查 zip 条目，拒绝绝对路径、目录穿越、禁止路径与重复条目。
  let zipEntries = [];
  try {
    zipEntries = execFileSync('unzip', ['-Z1', zipPath], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    })
      .split(/\r?\n/)
      .filter(Boolean);
  } catch {
    throw Object.assign(new Error('发布包无法读取条目列表'), { code: 'ARTIFACT_EXTRACT_FAILED' });
  }
  const seenEntries = new Set();
  for (const rawEntry of zipEntries) {
    const entry = rawEntry.replace(/\\/g, '/').replace(/\/$/, '');
    if (
      !entry ||
      entry.startsWith('/') ||
      /^[A-Za-z]:/.test(entry) ||
      entry.split('/').some((part) => part === '..' || part === '') ||
      isForbiddenPath(entry)
    ) {
      throw Object.assign(new Error(`发布包包含非法条目：${rawEntry}`), { code: 'ARTIFACT_FORBIDDEN_FILE' });
    }
    if (seenEntries.has(entry)) {
      throw Object.assign(new Error(`发布包包含重复条目：${entry}`), { code: 'ARTIFACT_FORBIDDEN_FILE' });
    }
    seenEntries.add(entry);
  }
  fs.mkdirSync(extractDir, { recursive: true });
  try {
    execFileSync('unzip', ['-q', zipPath, '-d', extractDir], { stdio: ['ignore', 'pipe', 'pipe'] });
  } catch {
    throw Object.assign(new Error('发布包解压失败'), { code: 'ARTIFACT_EXTRACT_FAILED' });
  }
  const actual = [];
  const walk = (dir, prefix) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
      const full = path.join(dir, entry.name);
      if (entry.isSymbolicLink()) {
        throw Object.assign(new Error(`发布包包含符号链接：${rel}`), { code: 'ARTIFACT_FORBIDDEN_FILE' });
      }
      if (entry.isDirectory()) walk(full, rel);
      else if (entry.isFile()) actual.push(rel);
    }
  };
  walk(extractDir, '');
  for (const rel of actual) {
    if (isForbiddenPath(rel)) {
      throw Object.assign(new Error(`发布包包含禁止文件：${rel}`), { code: 'ARTIFACT_FORBIDDEN_FILE' });
    }
    if (!listed.has(rel)) {
      throw Object.assign(new Error(`发布包包含清单外文件：${rel}`), { code: 'ARTIFACT_UNEXPECTED_FILE' });
    }
    const buf = fs.readFileSync(path.join(extractDir, rel));
    const hit = scanContent(rel, buf);
    if (hit) {
      throw Object.assign(new Error(`发布包文件含敏感内容：${rel}（${hit.reason}）`), {
        code: 'ARTIFACT_SENSITIVE_CONTENT',
      });
    }
    const manifestFile = manifest.files.find((file) => file.path === rel);
    if (!manifestFile || manifestFile.sha256 !== sha256(buf) || manifestFile.size !== buf.length) {
      throw Object.assign(new Error(`发布包文件哈希不一致：${rel}`), { code: 'ARTIFACT_SHA_MISMATCH' });
    }
    if (expected.get(rel) !== sha256(buf)) {
      throw Object.assign(new Error(`SHA256SUMS.txt 文件哈希不一致：${rel}`), { code: 'ARTIFACT_SHA_MISMATCH' });
    }
  }
  for (const rel of listed) {
    if (!actual.includes(rel)) {
      throw Object.assign(new Error(`发布包缺少清单文件：${rel}`), { code: 'ARTIFACT_MISSING_FILE' });
    }
  }
  const projectConfigPath = path.join(extractDir, 'project.config.json');
  let projectConfig;
  try {
    projectConfig = JSON.parse(fs.readFileSync(projectConfigPath, 'utf8'));
  } catch {
    throw Object.assign(new Error('发布包缺少有效 project.config.json'), { code: 'PROJECT_CONFIG_INVALID' });
  }
  const appid = typeof projectConfig.appid === 'string' ? projectConfig.appid.trim() : '';
  if (!appid || /touristappid/i.test(appid)) {
    throw Object.assign(new Error('project.config.json 缺少有效 appid'), { code: 'APPID_INVALID' });
  }
  return { manifest, appid, zipPath, projectConfig };
}

function detectRepoRoots() {
  const roots = [path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')];
  try {
    const cwdRoot = execFileSync('git', ['rev-parse', '--show-toplevel'], {
      cwd: process.cwd(),
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trim();
    if (cwdRoot) roots.push(cwdRoot);
  } catch {
    // 非 git 目录时仅保护脚本所在仓库根目录。
  }
  return roots;
}

export async function uploadRelease({
  artifactDir,
  gateReportPath,
  tag,
  version,
  commit = '',
  keyPath = '',
  outDir = '',
  ci = null,
  uploadImpl = null,
  forbiddenKeyRoots = [],
} = {}) {
  const parsed = parseReleaseTag(tag);
  const resolvedVersion = version || parsed.version;
  if (!commit || typeof commit !== 'string' || !/^[0-9a-f]{7,64}$/i.test(commit)) {
    throw Object.assign(new Error('缺少有效发布提交 SHA，拒绝上传'), { code: 'COMMIT_REQUIRED' });
  }
  if (!artifactDir) throw new Error('缺少 --artifact');
  if (!gateReportPath) {
    throw Object.assign(new Error('缺少上传门槛报告，拒绝上传'), { code: 'GATE_REPORT_MISSING' });
  }
  let gateReport;
  try {
    gateReport = JSON.parse(fs.readFileSync(gateReportPath, 'utf8'));
  } catch {
    throw Object.assign(new Error('无法读取上传门槛报告，拒绝上传'), { code: 'GATE_REPORT_MISSING' });
  }
  verifyGateReport(gateReport, { tag: parsed.tag, version: resolvedVersion, commit });

  const resolvedArtifactDir = path.resolve(artifactDir);
  const extractDir = fs.mkdtempSync(path.join(os.tmpdir(), 'arkmap-release-upload-'));
  const key = loadPrivateKey(keyPath, {
    forbiddenRoots: [resolvedArtifactDir, extractDir, ...detectRepoRoots(), ...forbiddenKeyRoots],
  });
  try {
    const verified = verifyReleaseArtifact({
      artifactDir: resolvedArtifactDir,
      tag: parsed.tag,
      version: resolvedVersion,
      commit,
      extractDir,
    });
    let driver = uploadImpl;
    if (!driver) {
      const pkgRequire = createRequire(path.join(path.dirname(fileURLToPath(import.meta.url)), 'package.json'));
      const ciModule = ci || pkgRequire('miniprogram-ci');
      if (!ciModule || typeof ciModule.Project !== 'function' || typeof ciModule.upload !== 'function') {
        throw Object.assign(new Error('miniprogram-ci 不可用'), { code: 'CI_UNAVAILABLE' });
      }
      driver = async ({ projectPath, appid, version: ver, desc }) => {
        const project = new ciModule.Project({
          appid,
          type: 'miniProgram',
          projectPath,
          privateKeyPath: key.path,
          ignores: ['node_modules/**/*', 'dist/**/*'],
        });
        return ciModule.upload({
          project,
          version: ver,
          desc,
          setting: { useProjectConfig: true },
          onProgressUpdate: () => {},
        });
      };
    }
    const result = await driver({
      projectPath: extractDir,
      appid: verified.appid,
      version: resolvedVersion,
      desc: `arkmap ${parsed.tag} (${commit ? commit.slice(0, 12) : verified.manifest.commit.slice(0, 12)})`,
      artifactSha256: verified.manifest.artifact.sha256,
      channel: ALLOWED_UPLOAD_CHANNEL,
    });
    const summary = {
      tool: 'arkmap-release-upload',
      ok: true,
      uploaded: true,
      channel: ALLOWED_UPLOAD_CHANNEL,
      tag: parsed.tag,
      version: resolvedVersion,
      commit: commit || verified.manifest.commit,
      dataVersion: verified.manifest.dataVersion,
      appid: verified.appid,
      artifactSha256: verified.manifest.artifact.sha256,
      result: sanitizeObject(result || {}, key.text),
    };
    if (outDir) {
      fs.mkdirSync(outDir, { recursive: true });
      fs.writeFileSync(path.join(outDir, 'upload-result.json'), JSON.stringify(summary, null, 2) + '\n');
    }
    return summary;
  } finally {
    fs.rmSync(extractDir, { recursive: true, force: true });
  }
}

function parseArgs(argv) {
  const args = {
    artifact: '',
    gateReport: '',
    tag: '',
    version: '',
    commit: '',
    keyPath: '',
    out: '',
    githubOutput: '',
    summary: '',
    help: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--artifact') args.artifact = argv[++i] || '';
    else if (arg === '--gate-report') args.gateReport = argv[++i] || '';
    else if (arg === '--tag') args.tag = argv[++i] || '';
    else if (arg === '--version') args.version = argv[++i] || '';
    else if (arg === '--commit') args.commit = argv[++i] || '';
    else if (arg === '--key-path') args.keyPath = argv[++i] || '';
    else if (arg === '--out') args.out = argv[++i] || '';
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
      console.log('usage: node scripts/release/upload.mjs --artifact DIR --gate-report FILE --tag vX.Y.Z --key-path FILE [--version X.Y.Z] [--commit SHA] [--out DIR] [--github-output FILE] [--summary FILE]');
      return;
    }
    if (!args.tag) throw new Error('缺少 --tag');
    const keyPath = args.keyPath || process.env.WECHAT_MINIPROGRAM_PRIVATE_KEY_PATH || '';
    const result = await uploadRelease({
      artifactDir: args.artifact,
      gateReportPath: args.gateReport,
      tag: args.tag,
      version: args.version,
      commit: args.commit,
      keyPath,
      outDir: args.out,
    });
    appendOutput(args.githubOutput, [
      `uploaded=${result.uploaded}`,
      `channel=${result.channel}`,
      `artifact_sha256=${result.artifactSha256}`,
    ]);
    if (args.summary) {
      fs.appendFileSync(
        args.summary,
        [
          '## 微信开发版本上传',
          '',
          `- 结果：已上传至微信**开发版本**（非提审、非正式发布）`,
          `- 标签：\`${result.tag}\`；版本：\`${result.version}\`；提交：\`${result.commit}\`；数据版本：\`${result.dataVersion || '未知'}\``,
          `- 发布包 SHA256：\`${result.artifactSha256}\``,
          '',
        ].join('\n')
      );
    }
    console.log(JSON.stringify(result, null, 2));
  } catch (err) {
    const code = err && err.code ? err.code : 'UPLOAD_REFUSED';
    const payload = {
      tool: 'arkmap-release-upload',
      ok: false,
      uploaded: false,
      code,
      error: redact(String((err && err.message) || err), ''),
    };
    if (Array.isArray(err && err.reasons)) payload.reasons = err.reasons;
    console.log(JSON.stringify(payload, null, 2));
    if (process.env.GITHUB_OUTPUT) {
      appendOutput(process.env.GITHUB_OUTPUT, ['uploaded=false']);
    }
    if (process.env.GITHUB_STEP_SUMMARY) {
      fs.appendFileSync(
        process.env.GITHUB_STEP_SUMMARY,
        [
          '## 微信开发版本上传',
          '',
          `- 结果：**未上传**（\`${code}\`）`,
          `- 说明：${redact(payload.error, '')}`,
          '',
        ].join('\n')
      );
    }
    process.exitCode = 1;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
