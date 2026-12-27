/**
 * submitStoreIssue 云函数入口。
 * 核心校验/建 Issue 逻辑在 lib.js 与 handler.js，便于本地模拟测试。
 *
 * 环境变量：
 * - GITHUB_ISSUE_TOKEN: 细粒度 Token，仅对公开主仓库 Issues: write
 * - GITHUB_REPO: 默认 shendeguize/arkmap
 * - OPENID_HASH_SALT: OpenID 哈希盐（必须配置，不可为空白或旧公开默认值）
 * - 内容安全检测始终启用，不提供环境变量跳过开关
 */
const cloud = require('wx-server-sdk');
const https = require('https');
const { createHandler } = require('./handler.js');

cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV });
const db = cloud.database();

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

const handler = createHandler({ cloud, db, httpsRequest });

exports.main = handler.main;
