'use strict';

// 只读预览模式判定：仅用于识别微信开发者工具模拟器 / 开发版环境。
// 不读取本地存储、URL 参数、AppID 或其他账户标识字段。
function resolveWx(wxApi) {
  if (wxApi !== undefined) {
    return wxApi && (typeof wxApi === 'object' || typeof wxApi === 'function') ? wxApi : null;
  }
  return typeof wx !== 'undefined' && wx && (typeof wx === 'object' || typeof wx === 'function')
    ? wx
    : null;
}

function readPlatform(wxApi, methodName) {
  try {
    if (!wxApi || typeof wxApi[methodName] !== 'function') return '';
    const result = wxApi[methodName]();
    const platform = result && typeof result.platform === 'string' ? result.platform : '';
    return platform;
  } catch (e) {
    return '';
  }
}

function readEnvVersion(wxApi) {
  try {
    if (!wxApi || typeof wxApi.getAccountInfoSync !== 'function') return '';
    const accountInfo = wxApi.getAccountInfoSync();
    const miniProgram = accountInfo && accountInfo.miniProgram;
    return miniProgram && typeof miniProgram.envVersion === 'string' ? miniProgram.envVersion : '';
  } catch (e) {
    return '';
  }
}

// 返回仅含环境判定所需字段的快照（不包含 appId/openid 等标识）。
// known=false 表示存在 wx 运行时但平台与环境版本均无法确认，调用方需独立决定是否允许发送。
function getEnvironmentInfo(wxApi) {
  const api = resolveWx(wxApi);
  const hasWx = Boolean(api);
  let platform = '';
  let envVersion = '';
  try {
    const devicePlatform = readPlatform(api, 'getDeviceInfo');
    const legacyPlatform = readPlatform(api, 'getSystemInfoSync');
    platform = devicePlatform || legacyPlatform;
    envVersion = readEnvVersion(api);
    const isPreview =
      devicePlatform === 'devtools' || legacyPlatform === 'devtools' || envVersion === 'develop';
    return {
      hasWx,
      platform,
      envVersion,
      known: Boolean(platform || envVersion),
      preview: isPreview,
    };
  } catch (e) {
    return {
      hasWx,
      platform: '',
      envVersion: '',
      known: false,
      preview: false,
    };
  }
}

// 无参默认使用全局 wx，也可传入模拟对象用于自动测试。
// 仅当 getDeviceInfo()/旧版 getSystemInfoSync() 的 platform 为 devtools，
// 或 getAccountInfoSync().miniProgram.envVersion 为 develop 时返回 true；
// 任何 API 缺失或异常均安全返回 false。
function isLocalPreview(wxApi) {
  try {
    return getEnvironmentInfo(wxApi).preview === true;
  } catch (e) {
    return false;
  }
}

// 独立的安全发送判定：仅在能确认“正式版（envVersion=release）且非开发者工具平台”时
// 允许真正调用云函数。以下情况一律返回 false（只做本地校验）：
// - 无 wx 运行时或 wx 缺少环境相关 API（无法确认，未知环境）
// - 环境 API 抛错 / 返回非法类型
// - envVersion 为 develop / trial 或其他未知值
// - getDeviceInfo()/getSystemInfoSync() 任一 platform 为 devtools
// 不读取 AppID/openid 等标识，也不读取任何本地存储或 URL 参数。
function canSendSubmission(wxApi) {
  try {
    const api = resolveWx(wxApi);
    if (!api) return false;
    const devicePlatform = readPlatform(api, 'getDeviceInfo');
    const legacyPlatform = readPlatform(api, 'getSystemInfoSync');
    const envVersion = readEnvVersion(api);
    if (envVersion !== 'release') return false;
    if (devicePlatform === 'devtools' || legacyPlatform === 'devtools') return false;
    const platform = devicePlatform || legacyPlatform;
    if (!platform) return false;
    return true;
  } catch (e) {
    return false;
  }
}

module.exports = {
  isLocalPreview,
  canSendSubmission,
  getEnvironmentInfo,
};
