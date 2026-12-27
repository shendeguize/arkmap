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

function todayString(now = new Date()) {
  const base = now instanceof Date ? now : new Date(now);
  const shifted = new Date(base.getTime() + 8 * 3600000);
  return shifted.toISOString().slice(0, 10);
}

function isValidDateOnly(value) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!m) return false;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  const d = new Date(Date.UTC(year, month - 1, day));
  return (
    d.getUTCFullYear() === year &&
    d.getUTCMonth() === month - 1 &&
    d.getUTCDate() === day
  );
}

function privacyFindings(text) {
  const out = [];
  if (typeof text !== 'string' || !text) return out;
  const patterns = [
    { name: '手机号', re: /(?<!\d)1[3-9][0-9](?:[ -]?[0-9]{4}){2}(?!\d)/ },
    { name: '身份证号', re: /(?<!\d)[0-9]{17}[0-9Xx](?!\d)/ },
    {
      name: 'OpenID/wxid',
      re: /(wxid[_-]|(?<![A-Za-z0-9])openid(?:[\s:=：_-]+[A-Za-z0-9_-]{6,}|(?![A-Za-z0-9_-]))|(?<![A-Za-z0-9])o[A-Za-z0-9_-]{27,})/i,
    },
    { name: 'URL凭据', re: /https?:\/\/[^/\s@]+@[^/\s]+/i },
    { name: '邮箱', re: /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i },
  ];
  for (const { name, re } of patterns) {
    if (re.test(text)) out.push(name);
  }
  return out;
}

function validateInput(event, now = new Date()) {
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
    notes: 1000,
  };
  const singleLineFields = ['name', 'mall', 'floor', 'address', 'store_id'];
  for (const [key, max] of Object.entries(textFields)) {
    if (e[key] !== undefined && e[key] !== null) {
      if (typeof e[key] !== 'string') errors.push(`${key} 必须是字符串`);
      else {
        if (e[key].length > max) errors.push(`${key} 超过长度限制`);
        if (singleLineFields.includes(key) && /[\r\n]/.test(e[key])) {
          errors.push(`${key} 不能包含换行`);
        }
        if (key === 'notes' && /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(e[key])) {
          errors.push(`${key} 包含非法控制字符`);
        }
        const findings = privacyFindings(e[key]);
        if (findings.length) errors.push(`${key} 疑似包含隐私内容（${findings.join('、')}）`);
      }
    }
  }
  if (
    typeof e.source_url === 'string' &&
    (e.source_url.length > 500 || !/^https?:\/\/\S+$/i.test(e.source_url))
  ) {
    errors.push('来源链接必须是 http/https 公开链接');
  } else if (typeof e.source_url !== 'string') {
    errors.push('来源链接必须是 http/https 公开链接');
  }
  if (typeof e.source_url === 'string') {
    const findings = privacyFindings(e.source_url);
    if (findings.length) errors.push(`source_url 疑似包含隐私内容（${findings.join('、')}）`);
  }
  if (typeof e.visited_at !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(e.visited_at)) {
    errors.push('探访日期格式应为 YYYY-MM-DD');
  } else if (!isValidDateOnly(e.visited_at)) {
    errors.push('探访日期不合法');
  } else if (e.visited_at > todayString(now)) {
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
    else {
      if (e.box_nos.some((b) => typeof b !== 'string' || b.length > 20)) {
        errors.push('盒号格式不合法');
      }
      for (const b of e.box_nos) {
        if (typeof b !== 'string') continue;
        const findings = privacyFindings(b);
        if (findings.length) errors.push(`box_nos 疑似包含隐私内容（${findings.join('、')}）`);
      }
    }
  }
  const hasLatitude = e.latitude !== undefined;
  const hasLongitude = e.longitude !== undefined;
  if (hasLatitude !== hasLongitude) {
    errors.push('经纬度必须成对填写');
  } else if (hasLatitude) {
    if (typeof e.latitude !== 'number' || typeof e.longitude !== 'number') {
      errors.push('经纬度必须是数字');
    } else if (!Number.isFinite(e.latitude) || !Number.isFinite(e.longitude)) {
      errors.push('经纬度必须是有限数字');
    } else {
      const bounds = CITY_BOUNDS[e.city];
      if (
        bounds &&
        (e.latitude < bounds.minLat ||
          e.latitude > bounds.maxLat ||
          e.longitude < bounds.minLng ||
          e.longitude > bounds.maxLng)
      ) {
        errors.push('坐标不在所选城市范围内');
      }
    }
  }
  if (e.type === 'new-store') {
    if (!e.name) errors.push('请填写门店名称');
    if (!e.address) errors.push('请填写地址');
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
  }
  return errors;
}

function hashOpenId(openid, salt) {
  const crypto = require('crypto');
  return crypto.createHash('sha256').update(`${salt}:${openid}`).digest('hex');
}

function checkboxList(values, labelMap) {
  return (values || []).map((v) => `- [x] ${labelMap[v] || v}`).join('\n');
}

function singleLine(value) {
  return String(value).replace(/[\r\n\u0000-\u001f\u007f]+/g, ' ').trim();
}

function safeBlock(value) {
  return String(value)
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => line.replace(/^(\s*)(#{1,6}\s)/, '$1\\$2'))
    .join('\n');
}

function buildIssueBody(e) {
  const lines = [];
  const add = (heading, value, options = {}) => {
    if (value !== undefined && value !== null && value !== '') {
      let text;
      if (options.raw) text = String(value);
      else if (options.block) text = safeBlock(value);
      else text = singleLine(value);
      lines.push(`### ${heading}`, text, '');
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
    add('商品类型', checkboxList(e.product_types, PRODUCT_LABELS), { raw: true });
  }
  if (e.box_nos && e.box_nos.length) add('盒号（可选）', e.box_nos.map(singleLine).join(', '));
  add('探访日期', e.visited_at);
  add('公开来源链接', e.source_url);
  add('来源类型', SOURCE_TYPE_LABELS[e.source_type] || '其他公开来源');
  add('补充说明（可选）', e.notes, { block: true });
  lines.push(
    '### 隐私确认',
    '- [x] 我确认不包含手机号、微信号、OpenID、精确当前位置等隐私信息，且来源为公开链接',
    ''
  );
  return lines.join('\n');
}

function buildIssueTitle(e) {
  const label = singleLine(e.name || e.store_id || '');
  return `[小程序投稿] ${TYPE_LABELS[e.type] || e.type} ${label}`.trim().slice(0, 200);
}

function buildIssueLabels(e) {
  return [
    `type/${e.type}`,
    'source/miniprogram',
    'status/community-reported',
    e.city === 'shanghai' ? 'city/shanghai' : 'city/other',
  ];
}

module.exports = {
  ALLOWED_TYPES,
  ALLOWED_PRODUCTS,
  ALLOWED_LEVELS,
  ALLOWED_SOURCE_TYPES,
  ALLOWED_PRECISIONS,
  CITY_BOUNDS,
  TYPE_LABELS,
  PRODUCT_LABELS,
  LEVEL_LABELS,
  SOURCE_TYPE_LABELS,
  todayString,
  privacyFindings,
  validateInput,
  hashOpenId,
  buildIssueBody,
  buildIssueTitle,
  buildIssueLabels,
};
