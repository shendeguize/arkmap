/**
 * submitStoreIssue 云函数入口。
 * 核心校验/建 Issue 逻辑在 lib.js 与 handler.js，便于本地模拟测试。
 *
 * 环境变量：
 * - GITHUB_ISSUE_TOKEN: 细粒度 Token，仅对公开主仓库 Issues: write
 * - GITHUB_REPO: 默认 shendeguize/arkmap
 * - OPENID_HASH_SALT: OpenID 哈希盐（必须配置，不可为空白或旧公开默认值）
 * - 内容安全检测始终启用，不提供环境变量跳过开关
 *
 * 投稿 V2（双实例）：
 * - 未配置任何 V2 变量时保持 V1：数据库与内容安全检测均使用 wx-server-sdk 现有实例；
 * - 配置 CLOUDBASE_APIKEY 等 V2 变量时：
 *   - 事务/限流数据库使用 @cloudbase/node-sdk 的 init({env, accessKey}).database()（V4 读取 accessKey）；
 *   - 内容安全检测使用 wx.createNewInstance({env, secretId, secretKey}).openapi；
 *   - 微信身份仍由 wx-server-sdk 的 wx.getWXContext() 获取；
 * - 任一 V2 配置缺失时 fail-closed，不创建事务/检测实例、不记录任何配置值。
 */
const wx = require('wx-server-sdk');
const https = require('https');
const { createHandler } = require('./handler.js');

wx.init({ env: wx.DYNAMIC_CURRENT_ENV });

const V2_ENV_KEYS = Object.freeze([
  'CLOUDBASE_APIKEY',
  'TCB_ENV',
  'ARKMAP_WX_SECRET_ID',
  'ARKMAP_WX_SECRET_KEY',
]);
// TCB_ENV 可能由平台默认注入；只有显式出现任一新增 V2 配置才进入 V2 判定。
const V2_TRIGGER_KEYS = Object.freeze([
  'CLOUDBASE_APIKEY',
  'ARKMAP_WX_SECRET_ID',
  'ARKMAP_WX_SECRET_KEY',
]);

function hasEnvValue(value) {
  return typeof value === 'string' && value.trim() !== '';
}

function resolveV2Config(env) {
  const triggers = V2_TRIGGER_KEYS.filter((key) => hasEnvValue(env[key]));
  if (triggers.length === 0) return { mode: 'v1' };
  const complete = V2_ENV_KEYS.every((key) => hasEnvValue(env[key]));
  if (!complete) return { mode: 'invalid' };
  return {
    mode: 'v2',
    env: env.TCB_ENV,
    accessKey: env.CLOUDBASE_APIKEY,
    secretId: env.ARKMAP_WX_SECRET_ID,
    secretKey: env.ARKMAP_WX_SECRET_KEY,
  };
}

function createRuntime({ env = process.env, wxInstance = wx, loadNodeSdk } = {}) {
  const config = resolveV2Config(env);
  if (config.mode === 'v1') {
    return { cloud: wxInstance, db: wxInstance.database(), dbMode: 'wx' };
  }
  if (config.mode === 'invalid') {
    return { cloud: wxInstance, db: null, openapi: null, runtimeError: true };
  }
  try {
    const nodeSdk = loadNodeSdk ? loadNodeSdk() : require('@cloudbase/node-sdk');
    // @cloudbase/node-sdk V4 实际读取 accessKey；传入 apiKey 不会被识别。
    const cloudbase = nodeSdk.init({ env: config.env, accessKey: config.accessKey });
    if (!cloudbase || typeof cloudbase.database !== 'function') {
      return { cloud: wxInstance, db: null, openapi: null, runtimeError: true };
    }
    const db = cloudbase.database();
    const wechat = wxInstance.createNewInstance({
      env: wxInstance.DYNAMIC_CURRENT_ENV,
      secretId: config.secretId,
      secretKey: config.secretKey,
    });
    if (!wechat || !wechat.openapi) {
      return { cloud: wxInstance, db: null, openapi: null, runtimeError: true };
    }
    return { cloud: wxInstance, db, dbMode: 'node', openapi: wechat.openapi };
  } catch (err) {
    // 初始化失败时仅返回通用失败标记，禁止记录错误消息或任何配置值。
    return { cloud: wxInstance, db: null, openapi: null, runtimeError: true };
  }
}

function httpsRequest(method, url, headers, body) {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const req = https.request(
      {
        method,
        hostname: u.hostname,
        path: u.pathname + u.search,
        headers,
        timeout: 10000,
      },
      (res) => {
        let data = '';
        res.on('data', (chunk) => (data += chunk));
        res.on('end', () => resolve({ status: res.statusCode, body: data }));
      }
    );
    req.on('timeout', () => req.destroy(new Error('GitHub API timeout')));
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}

function createMain({
  env = process.env,
  wxInstance = wx,
  nodeSdk,
  request = httpsRequest,
  logger,
} = {}) {
  const runtime = createRuntime({
    env,
    wxInstance,
    ...(nodeSdk ? { loadNodeSdk: () => nodeSdk } : {}),
  });
  const deps = {
    cloud: runtime.cloud,
    db: runtime.db,
    httpsRequest: request,
    env,
  };
  if (runtime.dbMode) deps.dbMode = runtime.dbMode;
  if (logger !== undefined) deps.logger = logger;
  if (runtime.openapi !== undefined) deps.openapi = runtime.openapi;
  if (runtime.runtimeError) deps.runtimeError = true;
  return createHandler(deps);
}

const handler = createMain();

exports.main = handler.main;
exports.createMain = createMain;
exports.resolveV2Config = resolveV2Config;
