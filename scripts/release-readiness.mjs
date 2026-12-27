#!/usr/bin/env node
/**
 * 本地发布验收工具（只读）。
 *
 * 读取当前仓库的实际交付配置（miniprogram/config.js、project.config.json、
 * 云函数依赖包、上线检查清单），复用 check-map-endpoint.mjs 检查线上 map-data
 * 版本与契约，并输出机器可读的脱敏 JSON。
 *
 * 分类：
 * - blockers：阻塞项（必须修复）
 * - manual：需要人工/真机验证（未完成时不得报告可上线）
 * - unknown：本次未检查或无法确认（可选只读检查，未开启时记为未知）
 *
 * 只读：不写文件、不提交、不推送、不输出密钥；线上 map-data 与 GitHub 检查
 * 均需显式开启（--online / --github）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { checkMapEndpoint, normalizeSiteUrl, resolveDataBaseUrl } from './check-map-endpoint.mjs';

const execFileAsync = promisify(execFile);
export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CLOUD_FUNCTION_DIR = 'cloudfunctions/submitStoreIssue';
const CLOUD_FUNCTION_FILES = ['index.js', 'handler.js', 'lib.js', 'reservation.js'];
const MAP_CLOUD_FUNCTION_DIR = 'cloudfunctions/getMapData';
const MAP_CLOUD_FUNCTION_NAME = 'getMapData';
const MAP_CLOUD_FUNCTION_FILES = ['index.js', 'lib.js', 'package.json'];
// 无定位版小程序禁止调用或声明的位置相关接口/权限。
const FORBIDDEN_LOCATION_PATTERNS = [
  { re: /\bwx\.getLocation\b/, label: 'wx.getLocation' },
  { re: /\bwx\.chooseLocation\b/, label: 'wx.chooseLocation' },
  { re: /\bwx\.getFuzzyLocation\b/, label: 'wx.getFuzzyLocation' },
  { re: /\bwx\.startLocationUpdate(?:Background)?\b/, label: 'wx.startLocationUpdate' },
  { re: /\bwx\.onLocationChange\b/, label: 'wx.onLocationChange' },
  { re: /\bwx\.choosePoi\b/, label: 'wx.choosePoi' },
  { re: /['"`]?requiredPrivateInfos['"`]?\s*:/, label: 'requiredPrivateInfos' },
  { re: /scope\.userLocation/, label: 'scope.userLocation' },
];
const MINIPROGRAM_TEXT_EXT_RE = /\.(?:js|mjs|cjs|json|wxml|wxs|wxss)$/;
const DEV_ENV_RE = /(^|[-_])dev(?:elop(?:ment)?)?([-_]|$)/i;
const SENSITIVE_KEY_RE = /(token|secret|password|passwd|salt|authorization|cookie|credential|api[_-]?key)/i;
const SECRET_PATTERNS = [
  /ghp_[A-Za-z0-9]{10,}/g,
  /github_pat_[A-Za-z0-9_]{10,}/g,
  /sk-[A-Za-z0-9_-]{10,}/g,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g,
  /\b(Bearer|token)\s+[A-Za-z0-9._~+/=-]{8,}/gi,
  /([?&](?:token|key|secret|access_token)=)[^&\s]+/gi,
];
const PHONE_RE = /(?<!\d)1[3-9]\d{9}(?!\d)/g;

function readText(file) {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch (err) {
    return null;
  }
}

function readJson(file) {
  const text = readText(file);
  if (text === null) return null;
  try {
    return JSON.parse(text);
  } catch (err) {
    return null;
  }
}

function maskMiddle(value, head = 4, tail = 4) {
  const text = String(value || '');
  if (!text) return '';
  if (text.length <= head + tail) return '***';
  return `${text.slice(0, head)}***${text.slice(-tail)}`;
}

function redactText(text) {
  let out = String(text);
  for (const re of SECRET_PATTERNS) out = out.replace(re, '[REDACTED]');
  out = out.replace(PHONE_RE, '[REDACTED_PHONE]');
  return out;
}

/**
 * 对报告做脱敏：敏感键名整体替换，字符串中的密钥/电话替换为占位符。
 */
export function sanitizeReport(value) {
  const walk = (node, key) => {
    if (key && SENSITIVE_KEY_RE.test(key)) return '[REDACTED]';
    if (typeof node === 'string') return redactText(node);
    if (Array.isArray(node)) return node.map((item) => walk(item));
    if (node && typeof node === 'object') {
      const out = {};
      for (const [childKey, child] of Object.entries(node)) out[childKey] = walk(child, childKey);
      return out;
    }
    return node;
  };
  return walk(value, '');
}

export function isDevEnv(cloudEnv) {
  const text = String(cloudEnv || '').trim();
  return text.length > 0 && DEV_ENV_RE.test(text);
}

/**
 * 读取实际交付配置（只读，不修改模块导出）。
 */
export function loadDeliveryConfig(root = ROOT) {
  const configPath = path.join(root, 'miniprogram', 'config.js');
  const req = createRequire(configPath);
  delete req.cache[configPath];
  let config;
  try {
    config = req(configPath);
  } catch (err) {
    throw new Error(`无法读取 miniprogram/config.js：${(err && err.message) || err}`);
  }
  return {
    dataBaseUrl: String((config && config.dataBaseUrl) || '').trim(),
    cloudEnv: String((config && config.cloudEnv) || '').trim(),
    repoUrl: String((config && config.repoUrl) || '').trim(),
    siteUrl: String((config && config.siteUrl) || '').trim(),
    defaultCity: String((config && config.defaultCity) || '').trim(),
  };
}

const DATA_VERSION_RE = /^(\d{4})\.(\d{2})\.(\d{2})-([a-f0-9]{8})$/;

/**
 * 解析数据版本（YYYY.MM.DD-<8位hex>，与 Go 构建产物一致）；格式不合法返回 null。
 */
export function parseDataVersion(value) {
  const text = String(value ?? '').trim();
  const match = text.match(DATA_VERSION_RE);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const date = new Date(Date.UTC(year, month - 1, day));
  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  ) {
    return null;
  }
  return { raw: text, date: `${match[1]}.${match[2]}.${match[3]}`, hash: match[4] };
}

/**
 * 比较线上与本地交付版本：
 * - equal：完全一致；newer：线上日期更新（合法放行）；
 * - older：线上日期更旧（拦截）；ambiguous：同日期但哈希不同（差异不明，拦截）；
 * - invalid：任一版本格式不合法（拦截）。
 */
export function classifyDataVersion(remote, expected) {
  const remoteParsed = parseDataVersion(remote);
  const expectedParsed = parseDataVersion(expected);
  if (!remoteParsed || !expectedParsed) {
    return {
      status: 'invalid',
      remoteValid: Boolean(remoteParsed),
      expectedValid: Boolean(expectedParsed),
    };
  }
  if (remoteParsed.raw === expectedParsed.raw) return { status: 'equal' };
  if (remoteParsed.date > expectedParsed.date) return { status: 'newer' };
  if (remoteParsed.date < expectedParsed.date) return { status: 'older' };
  return { status: 'ambiguous' };
}

/**
 * 复用小程序 data.js 的真实加载逻辑：dataBaseUrl 为空时确认是否落到内置兜底。
 */
async function probeBundledFallback(root, defaultCity) {
  const miniRoot = path.join(root, 'miniprogram') + path.sep;
  const configPath = path.join(root, 'miniprogram', 'config.js');
  const dataPath = path.join(root, 'miniprogram', 'utils', 'data.js');
  const req = createRequire(configPath);
  for (const key of Object.keys(req.cache)) {
    if (key.startsWith(miniRoot)) delete req.cache[key];
  }
  const previousWx = globalThis.wx;
  globalThis.wx = {
    request(opts) {
      if (opts && opts.fail) opts.fail({ errMsg: 'request:fail offline' });
    },
    getStorageSync() {
      return '';
    },
    setStorageSync() {},
    removeStorageSync() {},
    getStorageInfoSync() {
      return { keys: [] };
    },
  };
  try {
    const config = req(configPath);
    config.dataBaseUrl = '';
    const data = req(dataPath);
    const result = await data.loadCityData(defaultCity || 'shanghai');
    return { source: result && result.source, stale: Boolean(result && result.stale) };
  } catch (err) {
    return { source: 'error', stale: false, error: String((err && err.message) || err) };
  } finally {
    if (previousWx === undefined) delete globalThis.wx;
    else globalThis.wx = previousWx;
  }
}

export function loadCloudFunctionInfo(root = ROOT, {
  dir: relDir = CLOUD_FUNCTION_DIR,
  files = CLOUD_FUNCTION_FILES,
  requireDeps = true,
} = {}) {
  const dir = path.join(root, relDir);
  const pkg = readJson(path.join(dir, 'package.json'));
  const lock = readJson(path.join(dir, 'package-lock.json'));
  const installed = readJson(path.join(dir, 'node_modules', 'wx-server-sdk', 'package.json'));
  const config = readJson(path.join(dir, 'config.json'));
  const declared = pkg && pkg.dependencies ? pkg.dependencies['wx-server-sdk'] : null;
  const locked =
    lock && lock.packages && lock.packages['node_modules/wx-server-sdk']
      ? lock.packages['node_modules/wx-server-sdk'].version
      : null;
  const openapi = config && config.permissions && Array.isArray(config.permissions.openapi)
    ? config.permissions.openapi
    : [];
  return {
    dir: relDir,
    packageJsonPresent: Boolean(pkg),
    requiredDepsDeclared: Boolean(requireDeps),
    declared: declared ? String(declared) : null,
    lockPresent: Boolean(lock),
    locked: locked ? String(locked) : null,
    nodeModulesPresent: fs.existsSync(path.join(dir, 'node_modules')),
    installed: installed && installed.version ? String(installed.version) : null,
    openapi,
    files: Object.fromEntries(
      files.map((name) => [name, fs.existsSync(path.join(dir, name))])
    ),
  };
}

/**
 * 读取 getMapData 只读云函数交付信息：文件齐全、无第三方依赖。
 */
export function loadMapCloudFunctionInfo(root = ROOT) {
  const dir = MAP_CLOUD_FUNCTION_DIR;
  const pkg = readJson(path.join(root, dir, 'package.json'));
  const deps = pkg && pkg.dependencies && typeof pkg.dependencies === 'object' ? pkg.dependencies : null;
  const missingFiles = MAP_CLOUD_FUNCTION_FILES.filter(
    (name) => !fs.existsSync(path.join(root, dir, name))
  );
  return {
    dir,
    name: MAP_CLOUD_FUNCTION_NAME,
    packageJsonPresent: Boolean(pkg),
    dependencies: deps ? Object.keys(deps) : null,
    noDependencies: Boolean(pkg) && deps !== null && Object.keys(deps).length === 0,
    files: Object.fromEntries(
      MAP_CLOUD_FUNCTION_FILES.map((name) => [name, !missingFiles.includes(name)])
    ),
    missingFiles,
  };
}

/**
 * 校验 miniprogram/config.js 的 getMapData 配置与前端定位调用/权限声明。
 * 返回 { configured, appJsonPresent, appJsonValid, matchesAppPath, appPath,
 *        hasPermission, hasRequiredPrivateInfos, locationUsages }。
 */
export function loadMiniprogramLocationInfo(root = ROOT) {
  const configPath = path.join(root, 'miniprogram', 'config.js');
  let dataCloudFunction = '';
  let configError = null;
  try {
    const req = createRequire(configPath);
    delete req.cache[configPath];
    const config = req(configPath);
    dataCloudFunction = String((config && config.dataCloudFunction) || '').trim();
  } catch (err) {
    configError = String((err && err.message) || err);
  }
  const appJsonPath = path.join(root, 'miniprogram', 'app.json');
  const appJson = readJson(appJsonPath);
  const validPages = appJson && Array.isArray(appJson.pages) && appJson.pages.length > 0;
  // 小程序入口页面必须出现在 app.json pages 中，且路径不得含 .. 或绝对路径。
  const appPath = 'pages/nearby/nearby';
  const matchesAppPath = validPages && appJson.pages.includes(appPath);
  const appJsonText = readText(appJsonPath) || '';
  const usages = [];
  const miniRoot = path.join(root, 'miniprogram');
  const walk = (dir, rel) => {
    let entries = [];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch (err) {
      return;
    }
    for (const entry of entries) {
      if (entry.name === 'node_modules' || entry.name === 'data' || entry.name.startsWith('.')) continue;
      // app.json 的权限字段由 hasPermission / hasRequiredPrivateInfos 单独判定，避免重复报告。
      if (rel === '' && entry.name === 'app.json') continue;
      const abs = path.join(dir, entry.name);
      const relPath = rel ? `${rel}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        walk(abs, relPath);
      } else if (entry.isFile() && MINIPROGRAM_TEXT_EXT_RE.test(entry.name)) {
        const text = readText(abs);
        if (text === null) continue;
        for (const { re, label } of FORBIDDEN_LOCATION_PATTERNS) {
          // 逐行匹配，定位到文件与行号（脱敏报告不输出源码内容）。
          text.split(/\r?\n/).forEach((line, index) => {
            const hit = line.match(re);
            if (hit) usages.push({ file: `miniprogram/${relPath}`, line: index + 1, api: label });
          });
        }
      }
    }
  };
  walk(miniRoot, '');
  void appJsonText;
  return {
    configured: dataCloudFunction === MAP_CLOUD_FUNCTION_NAME,
    dataCloudFunction: dataCloudFunction || '',
    configError,
    appJsonPresent: Boolean(appJson),
    appJsonValid: Boolean(validPages),
    matchesAppPath,
    appPath,
    hasPermission: Boolean(appJson && appJson.permission),
    hasRequiredPrivateInfos: Boolean(appJson && appJson.requiredPrivateInfos),
    locationUsages: usages,
  };
}

// 真机验收项使用结构化标记：<!-- device:<id> status:<pending|pass> -->
// 固定三项，必须各出现且仅出现一次、已勾选且 status:pass；无标记的历史记录不参与判定。
export const DEVICE_ITEM_IDS = ['cloud', 'preview', 'denied'];
const DEVICE_MARKER_RE = /<!--\s*device:([A-Za-z0-9_-]+)\s+status:([A-Za-z0-9_-]+)\s*-->/gi;

/**
 * 解析上线检查清单：区分“提交审核前”的未勾选项与结构化真机验收项。
 * 必须三项（cloud/preview/denied）唯一存在、已勾选且 status:pass 才算齐全；
 * 缺项、重复、仅勾选或状态非 pass 均不通过。
 */
export function parseLaunchChecklist(root = ROOT) {
  const text = readText(path.join(root, 'docs', 'launch-checklist.md'));
  if (text === null) return null;
  let section = '';
  let postLaunch = false;
  const unchecked = [];
  const deviceItems = [];
  for (const line of text.split(/\r?\n/)) {
    const heading = line.match(/^##\s+(.+?)\s*$/);
    if (heading) {
      section = heading[1];
      postLaunch = /上线后/.test(section);
      continue;
    }
    const item = line.match(/^- \[( |x|X)\]\s+(.*)$/);
    if (!item || postLaunch) continue;
    const checked = item[1].toLowerCase() === 'x';
    const entry = { section, text: item[2].trim(), checked };
    if (!checked) unchecked.push(entry);
    const markers = [...entry.text.matchAll(DEVICE_MARKER_RE)];
    for (const marker of markers) {
      const deviceId = marker[1].toLowerCase();
      const status = marker[2].toLowerCase();
      const validId = DEVICE_ITEM_IDS.includes(deviceId);
      const validStatus = status === 'pending' || status === 'pass';
      deviceItems.push({
        ...entry,
        deviceId,
        status,
        validId,
        validStatus,
        verified: validId && validStatus && status === 'pass' && checked,
      });
    }
  }
  const missing = DEVICE_ITEM_IDS.filter(
    (id) => !deviceItems.some((item) => item.validId && item.deviceId === id)
  );
  const duplicates = DEVICE_ITEM_IDS.filter(
    (id) => deviceItems.filter((item) => item.validId && item.deviceId === id).length > 1
  );
  const invalid = deviceItems.filter((item) => !item.validId || !item.validStatus);
  const present =
    missing.length === 0 &&
    duplicates.length === 0 &&
    invalid.length === 0 &&
    deviceItems.length === DEVICE_ITEM_IDS.length &&
    deviceItems.every((item) => item.verified);
  return {
    unchecked,
    deviceItems,
    missing,
    duplicates,
    invalid,
    present,
  };
}

const AUTO_REVIEW_VAR = 'ARKMAP_AUTO_REVIEW';

async function ghApiJson(args, timeoutMs) {
  const { stdout } = await execFileAsync('gh', ['api', ...args], {
    timeout: Math.max(1000, timeoutMs),
    env: process.env,
  });
  return JSON.parse(stdout);
}

/**
 * 只读查询仓库级 Actions 变量并验证列表完整性。
 * 返回 { status: 'set' | 'unset' | 'unknown', value, reason }。
 * - 列表可完整取回（total_count 与实际条目一致）且变量存在 → set；
 * - 列表可完整取回且变量不存在 → unset（仅代表仓库级未设置）；
 * - 列表失败、格式异常、分页不完整 → unknown（不伪造未设置/已启用）。
 * 组织级、环境级变量不在仓库级列表内，由调用方继续记为未知条件。
 */
export async function defaultGithubRunner(repo, timeoutMs) {
  let all = [];
  let total = null;
  const perPage = 100;
  for (let page = 1; page <= 20; page++) {
    const data = await ghApiJson(
      [`repos/${repo}/actions/variables?per_page=${perPage}&page=${page}`],
      timeoutMs
    );
    if (!data || !Array.isArray(data.variables) || typeof data.total_count !== 'number') {
      return { status: 'unknown', value: null, reason: '仓库变量列表响应结构异常' };
    }
    total = data.total_count;
    all = all.concat(data.variables);
    if (all.length >= total) break;
    if (data.variables.length === 0) {
      return { status: 'unknown', value: null, reason: '仓库变量列表分页不完整' };
    }
  }
  if (total === null || all.length !== total) {
    return { status: 'unknown', value: null, reason: '仓库变量列表未完整取回' };
  }
  const hit = all.find((item) => item && item.name === AUTO_REVIEW_VAR);
  if (!hit) {
    return {
      status: 'unset',
      value: '',
      reason: `仓库级变量 ${AUTO_REVIEW_VAR} 未设置（已完整核对 ${all.length}/${total} 条）`,
    };
  }
  return {
    status: 'set',
    value: hit.value === undefined || hit.value === null ? '' : String(hit.value),
    reason: `仓库级变量 ${AUTO_REVIEW_VAR} 已设置`,
  };
}

function repoFromUrl(url) {
  const match = String(url || '').match(/github\.com\/([^/]+)\/([^/?#]+)/);
  return match ? `${match[1]}/${match[2].replace(/\.git$/, '')}` : '';
}

/**
 * 执行本地发布验收检查，返回脱敏后的机器可读报告。
 */
export async function runReleaseReadiness({
  root = ROOT,
  online = false,
  baseUrl = '',
  dataUrl = '',
  timeoutMs = 8000,
  fetchImpl = globalThis.fetch,
  checkGithub = false,
  githubRunner = defaultGithubRunner,
} = {}) {
  const checks = [];
  const blockers = [];
  const manual = [];
  const unknown = [];

  const addPass = (name, detail) => {
    checks.push({ name, status: 'pass', detail });
  };
  const addFail = (name, code, detail) => {
    blockers.push({ code, detail });
    checks.push({ name, status: 'fail', code, detail });
  };
  const addManual = (name, code, detail) => {
    manual.push({ code, detail });
    checks.push({ name, status: 'manual', code, detail });
  };
  const addUnknown = (name, code, detail) => {
    unknown.push({ code, detail });
    checks.push({ name, status: 'unknown', code, detail });
  };

  // 1) 实际交付配置
  let config = { dataBaseUrl: '', cloudEnv: '', repoUrl: '', siteUrl: '', defaultCity: '' };
  let configError = null;
  try {
    config = loadDeliveryConfig(root);
  } catch (err) {
    configError = String((err && err.message) || err);
  }
  if (configError) {
    addFail('delivery-config', 'CONFIG_UNREADABLE', configError);
  } else {
    addPass('delivery-config', '已读取 miniprogram/config.js 实际配置');
  }
  const publicConfig = {
    dataBaseUrl: config.dataBaseUrl,
    cloudEnvConfigured: Boolean(config.cloudEnv),
    cloudEnvIsDev: isDevEnv(config.cloudEnv),
    cloudEnvMasked: maskMiddle(config.cloudEnv),
    repoUrl: config.repoUrl,
    siteUrl: config.siteUrl,
    defaultCity: config.defaultCity,
  };

  // 2) dataBaseUrl：空地址与内置兜底必须失败
  let normalizedDataBaseUrl = '';
  if (!configError) {
    if (!config.dataBaseUrl) {
      addFail(
        'map-data-config',
        'DATA_BASE_URL_EMPTY',
        'miniprogram/config.js dataBaseUrl 为空，小程序仅使用内置兜底数据'
      );
      const fallback = await probeBundledFallback(root, config.defaultCity);
      if (fallback.source === 'bundled') {
        addFail(
          'bundled-fallback-probe',
          'BUILTIN_FALLBACK_USED',
          `data.loadCityData 实际返回 source=${fallback.source} stale=${fallback.stale}（内置回退）`
        );
      } else if (fallback.source === 'error') {
        addUnknown(
          'bundled-fallback-probe',
          'BUNDLED_FALLBACK_UNKNOWN',
          `内置回退探测失败：${fallback.error}`
        );
      } else {
        addFail(
          'bundled-fallback-probe',
          'BUILTIN_FALLBACK_USED',
          `dataBaseUrl 为空时加载结果异常：source=${fallback.source}`
        );
      }
    } else {
      try {
        normalizedDataBaseUrl = normalizeSiteUrl(config.dataBaseUrl, '数据地址');
        addPass('map-data-config', `dataBaseUrl 已配置（${normalizedDataBaseUrl}）`);
      } catch (err) {
        addFail(
          'map-data-config',
          'DATA_BASE_URL_INVALID',
          `dataBaseUrl 不合法：${(err && err.message) || err}`
        );
      }
    }
  }

  // 3) cloudEnv：缺失阻塞；开发环境名称仅作为人工核实项，不自动要求新建生产环境
  if (!configError) {
    if (!config.cloudEnv) {
      addFail('cloud-env', 'CLOUD_ENV_EMPTY', 'miniprogram/config.js cloudEnv 未配置');
    } else if (isDevEnv(config.cloudEnv)) {
      addManual(
        'cloud-env',
        'CLOUD_ENV_DEV_MANUAL_REVIEW',
        `cloudEnv 名称包含开发环境标识（${maskMiddle(config.cloudEnv)}），需管理员人工核实该环境是否可用于正式发布`
      );
    } else {
      addPass('cloud-env', `cloudEnv 非开发环境（${maskMiddle(config.cloudEnv)}）`);
    }
  }

  // 4) AppID（project.config.json）
  const projectConfig = readJson(path.join(root, 'project.config.json'));
  const appid = projectConfig && typeof projectConfig.appid === 'string' ? projectConfig.appid.trim() : '';
  const isTourist = !appid || /touristappid/i.test(appid);
  if (isTourist) {
    addFail('appid', 'APPID_MISSING_OR_TOURIST', 'project.config.json 缺少 appid 或仍为 touristappid');
  } else {
    addPass('appid', `appid 已配置（${maskMiddle(appid)}）`);
  }
  publicConfig.appidMasked = maskMiddle(appid);
  publicConfig.appidIsTourist = isTourist;

  // 5) 本地交付数据版本（内置包与 dist 一致性）
  const deliveredManifest = readJson(path.join(root, 'miniprogram', 'data', 'manifest.json'));
  const distManifest = readJson(path.join(root, 'dist', 'manifest.json'));
  const expectedVersion = deliveredManifest && deliveredManifest.version ? String(deliveredManifest.version) : null;
  if (!expectedVersion) {
    addFail('local-data-version', 'LOCAL_DATA_MANIFEST_MISSING', '缺少 miniprogram/data/manifest.json 或 version');
  } else if (distManifest && distManifest.version && String(distManifest.version) !== expectedVersion) {
    addFail(
      'local-data-version',
      'LOCAL_DATA_VERSION_MISMATCH',
      `miniprogram/data/manifest.json (${expectedVersion}) 与 dist/manifest.json (${distManifest.version}) 版本不一致`
    );
  } else {
    addPass('local-data-version', `本地交付数据版本 ${expectedVersion}`);
  }

  // 6) 本地云函数依赖包与配置
  const cloudFunction = loadCloudFunctionInfo(root);
  if (!cloudFunction.packageJsonPresent || !cloudFunction.declared) {
    addFail(
      'cloud-deps-manifest',
      'CLOUD_DEPS_MANIFEST_MISSING',
      'cloudfunctions/submitStoreIssue/package.json 缺少 wx-server-sdk 依赖声明'
    );
  } else {
    addPass('cloud-deps-manifest', `wx-server-sdk 声明 ${cloudFunction.declared}`);
  }
  if (!cloudFunction.lockPresent || !cloudFunction.locked) {
    addFail(
      'cloud-deps-lock',
      'CLOUD_DEPS_LOCK_MISSING',
      'cloudfunctions/submitStoreIssue/package-lock.json 缺失或未锁定 wx-server-sdk'
    );
  } else {
    addPass('cloud-deps-lock', `wx-server-sdk 锁定 ${cloudFunction.locked}`);
  }
  if (!cloudFunction.installed) {
    addFail(
      'cloud-deps-installed',
      'CLOUD_DEPS_MISSING',
      'cloudfunctions/submitStoreIssue/node_modules 未安装 wx-server-sdk'
    );
  } else if (cloudFunction.locked && cloudFunction.installed !== cloudFunction.locked) {
    addFail(
      'cloud-deps-installed',
      'CLOUD_DEPS_VERSION_MISMATCH',
      `本地已安装 wx-server-sdk ${cloudFunction.installed} 与 lock ${cloudFunction.locked} 不一致`
    );
  } else {
    addPass('cloud-deps-installed', `本地已安装 wx-server-sdk ${cloudFunction.installed}`);
  }
  if (!cloudFunction.openapi.includes('security.msgSecCheck')) {
    addFail(
      'cloud-function-permissions',
      'CLOUD_FUNCTION_PERMISSION_MISSING',
      'cloudfunctions/submitStoreIssue/config.json 未声明 security.msgSecCheck'
    );
  } else {
    addPass('cloud-function-permissions', 'config.json 已声明 security.msgSecCheck');
  }
  const missingFiles = Object.entries(cloudFunction.files)
    .filter(([, ok]) => !ok)
    .map(([name]) => name);
  if (missingFiles.length > 0) {
    addFail(
      'cloud-function-files',
      'CLOUD_FUNCTION_FILE_MISSING',
      `云函数缺少文件：${missingFiles.join(', ')}`
    );
  } else {
    addPass('cloud-function-files', `云函数文件齐全（${CLOUD_FUNCTION_FILES.length} 个）`);
  }

  // 6b) 只读数据云函数 getMapData 与小程序定位调用/权限
  const mapCloudFunction = loadMapCloudFunctionInfo(root);
  const locationInfo = loadMiniprogramLocationInfo(root);
  if (!locationInfo.configError && !locationInfo.configured) {
    addFail(
      'map-cloud-function-config',
      'MAP_CLOUD_FUNCTION_CONFIG_MISSING',
      locationInfo.dataCloudFunction
        ? `miniprogram/config.js dataCloudFunction=${locationInfo.dataCloudFunction}，不是 ${MAP_CLOUD_FUNCTION_NAME}`
        : 'miniprogram/config.js 未配置 dataCloudFunction: getMapData'
    );
  } else if (!locationInfo.configError) {
    addPass('map-cloud-function-config', `miniprogram/config.js dataCloudFunction=${MAP_CLOUD_FUNCTION_NAME}`);
  }
  if (!mapCloudFunction.packageJsonPresent) {
    addFail(
      'map-cloud-function-package',
      'MAP_CLOUD_FUNCTION_PACKAGE_MISSING',
      `${MAP_CLOUD_FUNCTION_DIR}/package.json 缺失`
    );
  } else if (!mapCloudFunction.noDependencies) {
    addFail(
      'map-cloud-function-package',
      'MAP_CLOUD_FUNCTION_DEPS_UNEXPECTED',
      `${MAP_CLOUD_FUNCTION_DIR}/package.json 声明了依赖（${(mapCloudFunction.dependencies || []).join(', ')}），只读数据函数应为无第三方依赖`
    );
  } else {
    addPass('map-cloud-function-package', 'getMapData package.json 无第三方依赖');
  }
  if (mapCloudFunction.missingFiles.length > 0) {
    addFail(
      'map-cloud-function-files',
      'MAP_CLOUD_FUNCTION_FILE_MISSING',
      `getMapData 缺少文件：${mapCloudFunction.missingFiles.join(', ')}`
    );
  } else {
    addPass('map-cloud-function-files', `getMapData 文件齐全（${MAP_CLOUD_FUNCTION_FILES.length} 个）`);
  }
  if (locationInfo.configError) {
    // 配置不可读已由 delivery-config 阻塞，这里不重复报同一根因。
  } else if (
    !locationInfo.appJsonPresent ||
    !locationInfo.appJsonValid ||
    !locationInfo.matchesAppPath
  ) {
    addFail(
      'miniprogram-app-json',
      'APP_JSON_INVALID',
      locationInfo.appJsonPresent && locationInfo.appJsonValid
        ? `miniprogram/app.json pages 缺少入口页面 ${locationInfo.appPath}`
        : 'miniprogram/app.json 缺失或 pages 不合法'
    );
  } else {
    addPass('miniprogram-app-json', `app.json pages 含入口 ${locationInfo.appPath}`);
  }
  if (
    !locationInfo.appJsonPresent ||
    !locationInfo.appJsonValid ||
    !locationInfo.matchesAppPath
  ) {
    // 已阻塞，跳过定位权限检查以免误导。
  } else if (locationInfo.locationUsages.length > 0) {
    addFail(
      'miniprogram-location',
      'MINIPROGRAM_LOCATION_USAGE',
      `无定位版小程序发现禁止的定位调用/权限：${locationInfo.locationUsages
        .map((item) => `${item.file}:${item.line} ${item.api}`)
        .join('；')}`
    );
  } else if (locationInfo.hasPermission || locationInfo.hasRequiredPrivateInfos) {
    const keys = [];
    if (locationInfo.hasPermission) keys.push('permission');
    if (locationInfo.hasRequiredPrivateInfos) keys.push('requiredPrivateInfos');
    addFail(
      'miniprogram-location',
      'MINIPROGRAM_LOCATION_PERMISSION_DECLARED',
      `miniprogram/app.json 声明了定位相关字段：${keys.join(', ')}（无定位版不得申请）`
    );
  } else {
    addPass('miniprogram-location', '未发现定位 API 调用或权限声明');
  }

  // 7) GitHub 自动审核：本地工作流护栏 + 可选只读远端变量
  // 自动发布开关位于 issue-intake.yml 的 auto-publish job；auto-review.yml
  // 仅保留不受开关限制的手动回退。
  const autoReviewText = readText(path.join(root, '.github', 'workflows', 'auto-review.yml'));
  const intakeText = readText(path.join(root, '.github', 'workflows', 'issue-intake.yml'));
  const autoPublishJob = (() => {
    if (!intakeText) return '';
    const start = intakeText.search(/^  auto-publish:\s*$/m);
    if (start < 0) return '';
    const rest = intakeText.slice(start + 1);
    const next = rest.search(/^  [A-Za-z0-9_-]+:\s*$/m);
    return next < 0 ? intakeText.slice(start) : intakeText.slice(start, start + 1 + next);
  })();
  const autoReview = {
    workflowPresent: Boolean(autoReviewText),
    intakeWorkflowPresent: Boolean(intakeText),
    switchInIntake: Boolean(autoPublishJob),
    defaultOffGuard: false,
    remote: { checked: false, enabled: null, status: 'unknown', scope: 'unknown' },
  };
  if (!autoReviewText) {
    addFail(
      'auto-review-workflow',
      'AUTO_REVIEW_WORKFLOW_MISSING',
      '.github/workflows/auto-review.yml 不存在'
    );
  } else {
    addPass('auto-review-workflow', 'auto-review.yml 存在（仅保留手动回退）');
  }
  if (!autoPublishJob) {
    addFail(
      'auto-review-guard',
      'AUTO_REVIEW_GUARD_MISSING',
      'issue-intake.yml 缺少 auto-publish job，无法确认自动审核默认关闭护栏'
    );
  } else {
    const hasSwitch = /vars\.ARKMAP_AUTO_REVIEW\s*==\s*'1'/.test(autoPublishJob);
    const needsIntake = /needs:\s*intake/.test(autoPublishJob);
    const onlyOpenedEdited = /github\.event\.action\s*==\s*'opened'\s*\|\|\s*github\.event\.action\s*==\s*'edited'/.test(autoPublishJob);
    const notPullRequest = /github\.event\.issue\.pull_request\s*==\s*null/.test(autoPublishJob);
    autoReview.defaultOffGuard = hasSwitch && needsIntake && onlyOpenedEdited && notPullRequest;
    if (!autoReview.defaultOffGuard) {
      const missing = [];
      if (!hasSwitch) missing.push("vars.ARKMAP_AUTO_REVIEW == '1'");
      if (!needsIntake) missing.push('needs: intake');
      if (!onlyOpenedEdited) missing.push('仅 opened/edited');
      if (!notPullRequest) missing.push('非 PR');
      addFail(
        'auto-review-guard',
        'AUTO_REVIEW_GUARD_MISSING',
        `issue-intake.yml auto-publish 缺少默认关闭护栏：${missing.join('、')}`
      );
    } else {
      addPass('auto-review-guard', 'issue-intake.yml auto-publish 默认关闭（需 ARKMAP_AUTO_REVIEW=1，仅 intake 成功后的非 PR opened/edited）');
    }
  }
  if (!checkGithub) {
    addUnknown(
      'auto-review-remote',
      'AUTO_REVIEW_REMOTE_UNKNOWN',
      '未执行远端只读检查（使用 --github 查看仓库变量 ARKMAP_AUTO_REVIEW）'
    );
  } else {
    const repo = repoFromUrl(config.repoUrl);
    if (!repo) {
      addUnknown('auto-review-remote', 'AUTO_REVIEW_REPO_UNKNOWN', '无法从 config.repoUrl 解析 GitHub 仓库');
    } else {
      try {
        const raw = await githubRunner(repo, timeoutMs);
        const result =
          typeof raw === 'string'
            ? {
                status: raw === '1' ? 'set' : 'unset',
                value: raw,
                reason: '仓库级变量查询结果',
              }
            : raw || { status: 'unknown', value: null, reason: '无效查询结果' };
        autoReview.remote = {
          checked: true,
          enabled: null,
          status: result.status,
          scope: result.status === 'unset' ? 'repository' : result.status === 'set' ? 'repository' : 'unknown',
        };
        if (result.status === 'unknown') {
          addUnknown(
            'auto-review-remote',
            'AUTO_REVIEW_REMOTE_UNKNOWN',
            `远端只读检查无法确认：${result.reason || '未知原因'}`
          );
        } else if (result.status === 'set' && result.value === '1') {
          autoReview.remote.enabled = true;
          addPass('auto-review-remote', `远端仓库变量 ${AUTO_REVIEW_VAR}=1（${repo}）`);
        } else if (result.status === 'set') {
          autoReview.remote.enabled = false;
          addManual(
            'auto-review-remote',
            'AUTO_REVIEW_REMOTE_DISABLED',
            `远端仓库级变量 ${AUTO_REVIEW_VAR} 未设为 1（当前为 ${result.value || '空'}），自动审核未启用`
          );
        } else {
          autoReview.remote.enabled = false;
          addManual(
            'auto-review-remote',
            'AUTO_REVIEW_REPO_VAR_UNSET',
            `仓库级变量 ${AUTO_REVIEW_VAR} 未设置（${result.reason}）；${repo} 为仓库级未设置，组织级/环境级变量可能覆盖，自动审核是否启用需人工确认`
          );
          addUnknown(
            'auto-review-remote-org',
            'AUTO_REVIEW_ORG_SCOPE_UNKNOWN',
            '仓库级变量列表不包含组织级/环境级变量；本工具未核对这些作用域，自动审核开关仍为未知条件'
          );
        }
      } catch (err) {
        autoReview.remote = { checked: true, enabled: null, status: 'unknown', scope: 'unknown' };
        addUnknown(
          'auto-review-remote',
          'AUTO_REVIEW_REMOTE_UNKNOWN',
          `远端只读检查失败：${(err && err.message) || err}`
        );
      }
    }
  }

  // 8) 上线检查清单与真机证据（无真机证据不得报告可上线）
  const checklist = parseLaunchChecklist(root);
  let deviceEvidence = { present: false, checked: [], pending: [], missing: [], duplicates: [] };
  if (!checklist) {
    addUnknown('launch-checklist', 'CHECKLIST_MISSING', 'docs/launch-checklist.md 不存在');
    addManual(
      'device-evidence',
      'REAL_DEVICE_EVIDENCE_MISSING',
      '缺少上线检查清单，无法确认真机验收证据'
    );
  } else {
    deviceEvidence = {
      present: checklist.present,
      checked: checklist.deviceItems.filter((item) => item.verified).map((item) => item.text),
      pending: checklist.deviceItems.filter((item) => !item.verified).map((item) => item.text),
      missing: checklist.missing,
      duplicates: checklist.duplicates,
    };
    for (const item of checklist.unchecked) {
      addManual(
        'launch-checklist',
        'CHECKLIST_UNCHECKED',
        `[${item.section}] ${item.text}`
      );
    }
    if (deviceEvidence.present) {
      addPass('device-evidence', `真机验收项已通过（${deviceEvidence.checked.length} 项）`);
    } else {
      const problems = [];
      if (checklist.missing.length > 0) problems.push(`缺少项：${checklist.missing.join(', ')}`);
      if (checklist.duplicates.length > 0) problems.push(`重复项：${checklist.duplicates.join(', ')}`);
      if (checklist.invalid.length > 0) problems.push(`非法标记：${checklist.invalid.map((item) => item.deviceId).join(', ')}`);
      if (deviceEvidence.pending.length > 0) problems.push(`未通过：${deviceEvidence.pending.join('；')}`);
      addManual(
        'device-evidence',
        'REAL_DEVICE_EVIDENCE_MISSING',
        problems.length > 0
          ? `真机验收未完成（${problems.join('；')}）`
          : '上线检查清单缺少真机验收项'
      );
    }
  }

  // 9) 线上 map-data 版本与契约（复用 check-map-endpoint.mjs，只读 GET）
  const mapData = {
    onlineChecked: false,
    dataBaseUrl: null,
    version: null,
    expectedVersion,
    stale: null,
    remoteNewer: false,
    cities: [],
    details: null,
    errors: [],
  };
  let target = '';
  let targetError = null;
  if (baseUrl || dataUrl) {
    try {
      target = resolveDataBaseUrl({ baseUrl, dataUrl });
    } catch (err) {
      targetError = String((err && err.message) || err);
    }
  } else if (normalizedDataBaseUrl) {
    target = normalizedDataBaseUrl;
  }

  if (!online) {
    addUnknown(
      'map-data-online',
      'MAP_DATA_ONLINE_UNCHECKED',
      '未执行线上 map-data 只读检查（使用 --online 提供地址或配置 dataBaseUrl）'
    );
  } else if (targetError) {
    addFail('map-data-online', 'MAP_DATA_TARGET_INVALID', `数据地址参数不合法：${targetError}`);
  } else if (!target) {
    addUnknown(
      'map-data-online',
      'MAP_DATA_ONLINE_UNCHECKED',
      '缺少可检查的数据地址（dataBaseUrl 为空或未提供 --base-url/--data-url）'
    );
  } else {
    mapData.onlineChecked = true;
    mapData.dataBaseUrl = target;
    const endpointReport = await checkMapEndpoint({ dataUrl: target, timeoutMs, fetchImpl });
    mapData.version = endpointReport.version || null;
    mapData.cities = Array.isArray(endpointReport.cities) ? endpointReport.cities : [];
    mapData.details = endpointReport.details || null;
    mapData.errors = Array.isArray(endpointReport.errors) ? endpointReport.errors : [];
    if (!endpointReport.ok) {
      const fellBack = mapData.errors.some((item) => /source=(bundled|cache)/.test(String(item)));
      addFail(
        'map-data-online',
        fellBack ? 'MAP_DATA_FALLBACK' : 'MAP_DATA_CONTRACT_FAILED',
        `线上 map-data 未就绪：${mapData.errors.join('；') || '未知错误'}`
      );
    } else if (expectedVersion) {
      const relation = classifyDataVersion(endpointReport.version, expectedVersion);
      if (relation.status === 'invalid') {
        mapData.stale = null;
        addFail(
          'map-data-online',
          'MAP_DATA_VERSION_INVALID',
          `map-data 版本格式不合法（线上=${endpointReport.version}，本地=${expectedVersion}），需为 YYYY.MM.DD-<8位hex>`
        );
      } else if (relation.status === 'older') {
        mapData.stale = true;
        addFail(
          'map-data-online',
          'MAP_DATA_VERSION_STALE',
          `线上 map-data 版本 ${endpointReport.version} 落后于本地交付版本 ${expectedVersion}（旧数据）`
        );
      } else if (relation.status === 'ambiguous') {
        mapData.stale = null;
        addFail(
          'map-data-online',
          'MAP_DATA_VERSION_AMBIGUOUS',
          `线上 map-data 版本 ${endpointReport.version} 与本地交付版本 ${expectedVersion} 同日期但哈希不同，差异不明`
        );
      } else {
        mapData.stale = false;
        mapData.remoteNewer = relation.status === 'newer';
        addPass(
          'map-data-online',
          `${relation.status === 'newer' ? `线上 map-data 版本新于本地交付，合法放行（线上=${endpointReport.version}，本地=${expectedVersion}）` : ''}` +
            `version=${endpointReport.version} cities=${mapData.cities.length} ` +
            `details=${endpointReport.details.checked - endpointReport.details.failed}/${endpointReport.details.checked}`
        );
      }
    } else {
      mapData.stale = false;
      addPass(
        'map-data-online',
        `线上 map-data 契约通过 version=${endpointReport.version} cities=${mapData.cities.length} ` +
          `details=${endpointReport.details.checked - endpointReport.details.failed}/${endpointReport.details.checked}`
      );
    }
  }

  const automatedOk = blockers.length === 0 && checks.every((check) => check.status !== 'fail');
  const readyForRelease = automatedOk && manual.length === 0 && unknown.length === 0 && deviceEvidence.present;
  const verdict = blockers.length > 0 ? 'blocked' : readyForRelease ? 'ready' : 'not_ready';
  const report = {
    tool: 'release-readiness',
    generatedAt: new Date().toISOString(),
    ok: automatedOk,
    readyForRelease,
    verdict,
    summary: {
      blockers: blockers.length,
      manual: manual.length,
      unknown: unknown.length,
      passed: checks.filter((check) => check.status === 'pass').length,
      failed: checks.filter((check) => check.status === 'fail').length,
    },
    blockers,
    manual,
    unknown,
    checks,
    config: publicConfig,
    cloudFunction: {
      dir: cloudFunction.dir,
      declared: cloudFunction.declared,
      locked: cloudFunction.locked,
      installed: cloudFunction.installed,
      nodeModulesPresent: cloudFunction.nodeModulesPresent,
      lockPresent: cloudFunction.lockPresent,
      openapi: cloudFunction.openapi,
    },
    mapCloudFunction: {
      dir: mapCloudFunction.dir,
      name: mapCloudFunction.name,
      packageJsonPresent: mapCloudFunction.packageJsonPresent,
      noDependencies: mapCloudFunction.noDependencies,
      files: mapCloudFunction.files,
    },
    miniprogram: {
      dataCloudFunction: locationInfo.dataCloudFunction,
      dataCloudFunctionConfigured: locationInfo.configured,
      appPath: locationInfo.appPath,
      appPathInPages: locationInfo.matchesAppPath,
      locationUsages: locationInfo.locationUsages,
      hasPermission: locationInfo.hasPermission,
      hasRequiredPrivateInfos: locationInfo.hasRequiredPrivateInfos,
    },
    mapData,
    autoReview,
    deviceEvidence,
  };
  return sanitizeReport(report);
}

function parseArgs(argv) {
  const args = {
    online: false,
    baseUrl: '',
    dataUrl: '',
    timeoutMs: 8000,
    github: false,
    json: true,
    help: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--online') args.online = true;
    else if (arg === '--base-url') {
      args.baseUrl = argv[++i] || '';
      args.online = true;
    } else if (arg === '--data-url') {
      args.dataUrl = argv[++i] || '';
      args.online = true;
    } else if (arg === '--timeout') args.timeoutMs = Number(argv[++i]);
    else if (arg === '--github') args.github = true;
    else if (arg === '--json') args.json = true;
    else if (arg === '--help' || arg === '-h') args.help = true;
    else throw new Error(`未知参数: ${arg}`);
  }
  if (!args.help && (!Number.isFinite(args.timeoutMs) || args.timeoutMs <= 0)) {
    throw new Error('--timeout 必须是正数（毫秒）');
  }
  return args;
}

async function main() {
  try {
    const args = parseArgs(process.argv.slice(2));
    if (args.help) {
      console.log('usage: node scripts/release-readiness.mjs [--online] [--base-url <站点根> | --data-url <map-data 根>]');
      console.log('       [--timeout 8000] [--github] [--json]');
      console.log('默认只读读取当前配置并输出脱敏 JSON；--online 检查线上 map-data；--github 只读查询远端自动审核变量。');
      return;
    }
    const report = await runReleaseReadiness({
      online: args.online,
      baseUrl: args.baseUrl,
      dataUrl: args.dataUrl,
      timeoutMs: args.timeoutMs,
      checkGithub: args.github,
    });
    console.log(JSON.stringify(report, null, 2));
    if (!report.ok) process.exitCode = 1;
  } catch (err) {
    console.log(
      JSON.stringify(
        sanitizeReport({
          tool: 'release-readiness',
          ok: false,
          readyForRelease: false,
          verdict: 'error',
          error: String((err && err.message) || err),
        }),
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
