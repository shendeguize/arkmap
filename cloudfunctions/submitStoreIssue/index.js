/**
 * submitStoreIssue 云函数：
 * 获取可信调用上下文 → 字段白名单/长度检查 → 隐私格式检查 → 内容安全检查
 * → 频率限制/幂等 → 创建 GitHub 公开 Issue → 返回结果。
 *
 * 环境变量：
 * - GITHUB_ISSUE_TOKEN: 细粒度 Token，仅对公开主仓库 Issues: write
 * - GITHUB_REPO: 默认 shendeguize/arkmap
 * - OPENID_HASH_SALT: OpenID 哈希盐（不要提交到仓库）
 * - ARKMAP_SKIP_SECURITY=1 仅用于本地/联调跳过内容安全接口
 */
const cloud = require('wx-server-sdk');
const crypto = require('crypto');
const https = require('https');

cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV });
const db = cloud.database();

const DAILY_LIMIT = 5;
const MAX_NOTES = 1000;
const ALLOWED_TYPES = ['new-store', 'update', 'observation', 'closure', 'move'];
const ALLOWED_PRODUCTS = ['pass', 'official_goods', 'blind_box', 'second_hand', 'other'];
const ALLOWED_LEVELS = ['main', 'many', 'some', 'formerly', 'none', 'unknown'];
const ALLOWED_SOURCE_TYPES = [
  'news_article',
  'web_note',
  'official_account',
  'official_site',
  'map',
  'player_report',
  'maintainer',
  'other',
];
const ALLOWED_PRECISIONS = ['store', 'mall', 'area'];
const CITY_BOUNDS = {
  shanghai: { minLat: 30.6, maxLat: 31.9, minLng: 120.8, maxLng: 122.2 },
};
const TYPE_LABELS = {
  'new-store': '新增门店',
  update: '门店信息修正',
  observation: '商品目击记录',
  closure: '闭店反馈',
  move: '搬迁反馈',
};
const PRODUCT_LABELS = {
  pass: '通行证/通行认证',
  official_goods: '官方周边',
  blind_box: '盲抽/盲盒',
  second_hand: '中古',
  other: '其他',
};
const LEVEL_LABELS = {
  main: '主营方舟谷',
  many: '方舟谷较多',
  some: '有方舟谷',
  formerly: '曾经有售',
  none: '目前无方舟谷',
  unknown: '方舟相关度待核实',
};
const SOURCE_TYPE_LABELS = {
  news_article: '新闻/公众号',
  web_note: '小红书笔记',
  official_account: '官方账号/商品页',
  official_site: '官方网站',
  map: '地图/地点页',
  player_report: '玩家实拍',
  maintainer: '维护者整理',
  other: '其他公开来源',
};

function todayString() {
  return new Date().toISOString().slice(0, 10);
}

function privacyFindings(text) {
  const out = [];
  if (typeof text !== 'string' || !text) return out;
  if (/(?<!\d)1[3-9]\d{9}(?!\d)/.test(text)) out.push('手机号');
  if (/(?<!\d)\d{17}[\dXx](?!\d)/.test(text)) out.push('身份证号');
  if (/(openid|wxid[_-])/i.test(text)) out.push('OpenID/wxid');
  if (/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i.test(text)) out.push('邮箱');
  return out;
}

function validateInput(event) {
  const errors = [];
  const e = event || {};
  if (!ALLOWED_TYPES.includes(e.type)) errors.push('投稿类型不合法');
  if (e.city !== 'shanghai') errors.push('首版仅支持上海');
  if (typeof e.requestId !== 'string' || !/^[a-zA-Z0-9_-]{8,80}$/.test(e.requestId)) {
    errors.push('缺少有效的请求ID');
  }
  if (e.privacy_ack !== true) errors.push('需要确认不包含隐私信息');
  const textFields = {
    name: 80,
    mall: 80,
    floor: 40,
    address: 200,
    store_id: 40,
    notes: MAX_NOTES,
  };
  for (const [key, max] of Object.entries(textFields)) {
    if (e[key] !== undefined && e[key] !== null) {
      if (typeof e[key] !== 'string') errors.push(`${key} 必须是字符串`);
      else {
        if (e[key].length > max) errors.push(`${key} 超过长度限制`);
        const findings = privacyFindings(e[key]);
        if (findings.length) errors.push(`${key} 疑似包含隐私内容（${findings.join('、')}）`);
      }
    }
  }
  if (typeof e.source_url !== 'string' || !/^https?:\/\//i.test(e.source_url) || e.source_url.length > 500) {
    errors.push('来源链接必须是 http/https 公开链接');
  }
  if (typeof e.visited_at !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(e.visited_at)) {
    errors.push('探访日期格式应为 YYYY-MM-DD');
  } else if (e.visited_at > todayString()) {
    errors.push('探访日期不能晚于今天');
  }
  if (!ALLOWED_SOURCE_TYPES.includes(e.source_type)) errors.push('来源类型不合法');
  if (e.arknights_level !== undefined && !ALLOWED_LEVELS.includes(e.arknights_level)) {
    errors.push('方舟相关度不合法');
  }
  if (e.coordinate_precision !== undefined && !ALLOWED_PRECISIONS.includes(e.coordinate_precision)) {
    errors.push('坐标精度不合法');
  }
  if (e.product_types !== undefined) {
    if (!Array.isArray(e.product_types) || e.product_types.length > ALLOWED_PRODUCTS.length) {
      errors.push('商品类型格式不合法');
    } else {
      for (const p of e.product_types) {
        if (!ALLOWED_PRODUCTS.includes(p)) errors.push('商品类型不合法');
      }
    }
  }
  if (e.box_nos !== undefined) {
    if (!Array.isArray(e.box_nos) || e.box_nos.length > 10) errors.push('盒号数量过多');
    else if (e.box_nos.some((b) => typeof b !== 'string' || b.length > 20)) errors.push('盒号格式不合法');
  }
  if (e.latitude !== undefined || e.longitude !== undefined) {
    if (typeof e.latitude !== 'number' || typeof e.longitude !== 'number') {
      errors.push('经纬度必须是数字');
    } else {
      const bounds = CITY_BOUNDS[e.city];
      if (bounds && (e.latitude < bounds.minLat || e.latitude > bounds.maxLat || e.longitude < bounds.minLng || e.longitude > bounds.maxLng)) {
        errors.push('坐标不在所选城市范围内');
      }
    }
  }
  if (e.type === 'new-store') {
    if (!e.name) errors.push('请填写门店名称');
    if (!e.address) errors.push('请填写地址');
    if (typeof e.latitude !== 'number' || typeof e.longitude !== 'number') errors.push('请填写经纬度');
    if (!ALLOWED_LEVELS.includes(e.arknights_level)) errors.push('请选择方舟相关度');
    if (!Array.isArray(e.product_types) || e.product_types.length === 0) errors.push('请至少选择一种商品类型');
  }
  if (['update', 'observation', 'closure', 'move'].includes(e.type)) {
    if (!e.store_id && !e.name) errors.push('请填写关联门店ID或门店名称');
  }
  if (e.type === 'observation') {
    if (!Array.isArray(e.product_types) || e.product_types.length === 0) errors.push('请至少选择一种商品类型');
  }
  if (e.type === 'move') {
    if (!e.address) errors.push('搬迁请填写新地址');
    if (typeof e.latitude !== 'number' || typeof e.longitude !== 'number') errors.push('搬迁请填写新经纬度');
  }
  return errors;
}

function hashOpenId(openid) {
  const salt = process.env.OPENID_HASH_SALT || 'arkmap-local-salt';
  return crypto.createHash('sha256').update(`${salt}:${openid}`).digest('hex');
}

async function checkContentSecurity(text) {
  if (process.env.ARKMAP_SKIP_SECURITY === '1') return;
  try {
    const res = await cloud.openapi.security.msgSecCheck({ content: String(text || '').slice(0, 2500) });
    if (res && res.errCode === 87014) throw new Error('内容安全检测未通过');
    if (res && res.result && res.result.suggest === 'risky') throw new Error('内容安全检测未通过');
  } catch (err) {
    if (String(err.message || '').includes('内容安全检测未通过')) throw err;
    throw new Error('内容安全检测暂不可用，请稍后重试');
  }
}

async function checkRateLimit(openidHash, requestId) {
  const today = todayString();
  const dailyId = `daily_${openidHash.slice(0, 24)}_${today}`;
  const reqId = `req_${requestId}`;
  const collection = db.collection('submission_limits');
  try {
    const existingReq = await collection.doc(reqId).get();
    if (existingReq && existingReq.data && existingReq.data.result) {
      return { duplicate: true, result: existingReq.data.result };
    }
  } catch (err) {
    // 文档不存在是正常情况
  }
  try {
    const daily = await collection.doc(dailyId).get();
    const count = (daily && daily.data && daily.data.count) || 0;
    if (count >= DAILY_LIMIT) {
      return { limited: true };
    }
  } catch (err) {
    // 首次提交
  }
  return { duplicate: false, dailyId, reqId, collection };
}

async function incrementDaily(collection, dailyId) {
  const expireAt = new Date(Date.now() + 7 * 86400000);
  try {
    const current = await collection.doc(dailyId).get();
    const count = ((current && current.data && current.data.count) || 0) + 1;
    await collection.doc(dailyId).set({
      data: { count, updatedAt: new Date(), expireAt },
    });
  } catch (err) {
    await collection.doc(dailyId).set({
      data: { count: 1, updatedAt: new Date(), expireAt },
    });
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
        res.on('end', () => {
          resolve({ status: res.statusCode, body: data });
        });
      }
    );
    req.on('timeout', () => req.destroy(new Error('GitHub API timeout')));
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}

function checkboxList(values, labelMap) {
  return (values || []).map((v) => `- [x] ${labelMap[v] || v}`).join('\n');
}

function buildIssueBody(e) {
  const lines = [];
  const add = (heading, value) => {
    if (value !== undefined && value !== null && value !== '') {
      lines.push(`### ${heading}`, String(value), '');
    }
  };
  if (e.type === 'closure' || e.type === 'move') {
    add('反馈类型', e.type === 'move' ? '搬迁' : '闭店');
  }
  add('关联门店ID（可选）', e.store_id);
  add('门店名称', e.name);
  if (e.type === 'new-store' || e.type === 'update') {
    add('商场或建筑', e.mall);
    add('楼层', e.floor);
  }
  if (e.type === 'move') {
    add('新商场或建筑', e.mall);
    add('新楼层', e.floor);
    add('新地址', e.address);
    add('新纬度', e.latitude);
    add('新经度', e.longitude);
  } else if (e.type !== 'closure') {
    add('地址', e.address);
    add('纬度', e.latitude);
    add('经度', e.longitude);
  }
  if (e.coordinate_precision) {
    add(
      '坐标精度',
      e.coordinate_precision === 'store'
        ? '门店位置'
        : e.coordinate_precision === 'area'
          ? '大致区域'
          : '商场/建筑位置'
    );
  }
  if (e.arknights_level) add('方舟相关度', LEVEL_LABELS[e.arknights_level] || e.arknights_level);
  if (e.product_types && e.product_types.length) {
    add('商品类型', checkboxList(e.product_types, PRODUCT_LABELS));
  }
  if (e.box_nos && e.box_nos.length) add('盒号（可选）', e.box_nos.join(', '));
  add('探访日期', e.visited_at);
  add('公开来源链接', e.source_url);
  add('来源类型', SOURCE_TYPE_LABELS[e.source_type] || '其他公开来源');
  add('补充说明（可选）', e.notes);
  lines.push(
    '### 隐私确认',
    '- [x] 我确认不包含手机号、微信号、OpenID、精确当前位置等隐私信息，且来源为公开链接',
    ''
  );
  return lines.join('\n');
}

async function createGitHubIssue(e) {
  const token = process.env.GITHUB_ISSUE_TOKEN;
  const repo = process.env.GITHUB_REPO || 'shendeguize/arkmap';
  if (!token) throw new Error('未配置 GITHUB_ISSUE_TOKEN');
  const title = `[小程序投稿] ${TYPE_LABELS[e.type] || e.type} ${e.name || e.store_id || ''}`.trim().slice(0, 200);
  const labels = [
    `type/${e.type}`,
    'source/miniprogram',
    'status/community-reported',
    e.city === 'shanghai' ? 'city/shanghai' : 'city/other',
  ];
  const payload = JSON.stringify({ title, body: buildIssueBody(e), labels });
  const res = await httpsRequest(
    'POST',
    `https://api.github.com/repos/${repo}/issues`,
    {
      Authorization: `Bearer ${token}`,
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': 'arkmap-cloudfunction',
      'Content-Type': 'application/json',
      'Content-Length': Buffer.byteLength(payload),
    },
    payload
  );
  if (res.status < 200 || res.status >= 300) {
    throw new Error(`创建 GitHub Issue 失败（${res.status}）`);
  }
  const issue = JSON.parse(res.body);
  return { issue_number: issue.number, issue_url: issue.html_url };
}

exports.main = async (event) => {
  try {
    const errors = validateInput(event);
    if (errors.length > 0) {
      return { ok: false, code: 'VALIDATION_FAILED', message: errors.join('；') };
    }
    const wxContext = cloud.getWXContext();
    const openid = wxContext.OPENID;
    if (!openid) return { ok: false, code: 'NO_IDENTITY', message: '无法获取调用身份' };
    const openidHash = hashOpenId(openid);

    const rate = await checkRateLimit(openidHash, event.requestId);
    if (rate.duplicate) return { ok: true, ...rate.result, duplicate: true };
    if (rate.limited) {
      return {
        ok: false,
        code: 'RATE_LIMITED',
        message: '今天提交次数已达上限，明天再来吧；也可以直接在 GitHub 提交 Issue。',
      };
    }

    await checkContentSecurity(
      [event.name, event.mall, event.floor, event.address, event.notes].filter(Boolean).join('\n')
    );
    const created = await createGitHubIssue(event);
    const result = {
      ok: true,
      issue_number: created.issue_number,
      issue_url: created.issue_url,
      message: '线索已进入社区协作台，将在自动检查后等待有权限的协作者顺手确认。',
    };
    await incrementDaily(rate.collection, rate.dailyId);
    try {
      await rate.collection.doc(rate.reqId).set({
        data: {
          result,
          updatedAt: new Date(),
          expireAt: new Date(Date.now() + 7 * 86400000),
        },
      });
    } catch (err) {
      // 幂等记录写入失败不影响已创建的 Issue
    }
    return result;
  } catch (err) {
    console.error(err);
    return {
      ok: false,
      code: 'INTERNAL_ERROR',
      message: (err && err.message) || '提交失败，请稍后重试',
    };
  }
};
