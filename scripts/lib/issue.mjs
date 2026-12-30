import { stableStringify, sha256, normalizeText } from './io.mjs';
import { normalizeCity as normalizeCityContract, cityLabelFor, isKnownCity } from './cities.mjs';

export const TYPE_LABELS = {
  'type/new-store': 'new-store',
  'type/update': 'update',
  'type/observation': 'observation',
  'type/closure': 'closure',
  'type/move': 'move',
  'type/catalog': 'catalog',
};

export const TYPE_BY_CHINESE = {
  新增门店: 'new-store',
  门店信息修正: 'update',
  商品目击记录: 'observation',
  闭店或搬迁反馈: 'closure',
  盒号目录修正: 'catalog',
};

export function normalizeCity(value) {
  const raw = String(value ?? '').trim();
  if (!raw) return '';
  const known = normalizeCityContract(raw);
  if (known) return known;
  // 未知城市保留清洗后的原值，交由校验报“暂不支持的城市”，绝不静默回退上海。
  return raw.toLowerCase().replace(/\s+/g, '-');
}

export function mapArknightsLevel(value) {
  const raw = String(value || '').trim();
  const map = {
    主营方舟谷: 'main',
    主营: 'main',
    方舟谷较多: 'many',
    较多: 'many',
    有方舟谷: 'some',
    少量: 'some',
    曾经有售: 'formerly',
    目前无方舟谷: 'none',
    无: 'none',
    方舟相关度待核实: 'unknown',
    未知: 'unknown',
    待核实: 'unknown',
  };
  return map[raw] || (['main', 'many', 'some', 'formerly', 'none', 'unknown'].includes(raw) ? raw : 'unknown');
}

export function mapProductTypes(values) {
  const list = Array.isArray(values) ? values : values ? [values] : [];
  const out = new Set();
  for (const value of list) {
    const raw = String(value || '').trim();
    if (/通行证|通行认证/.test(raw)) out.add('pass');
    else if (/官方周边|官谷|朝陇山|官周/.test(raw)) out.add('official_goods');
    else if (/盲抽|盲盒/.test(raw)) out.add('blind_box');
    else if (/中古|二手/.test(raw)) out.add('second_hand');
    else if (/其他/.test(raw)) out.add('other');
    else if (['pass', 'official_goods', 'blind_box', 'second_hand', 'other'].includes(raw)) out.add(raw);
  }
  return [...out];
}

export function mapSourceType(value) {
  const raw = String(value || '').trim();
  if (/小红书|笔记|攻略/.test(raw)) return 'web_note';
  if (/新闻|公众号|媒体|报道/.test(raw)) return 'news_article';
  if (/官方账号|官方微博|商品页|官方/.test(raw)) return 'official_account';
  if (/玩家实拍|玩家投稿|实拍/.test(raw)) return 'player_report';
  if (/维护者/.test(raw)) return 'maintainer';
  if (/官网/.test(raw)) return 'official_site';
  if (/地图/.test(raw)) return 'map';
  return ['news_article', 'web_note', 'official_account', 'official_site', 'map', 'player_report', 'maintainer', 'other'].includes(raw)
    ? raw
    : 'other';
}

export function mapCoordinatePrecision(value) {
  const raw = String(value || '').trim();
  if (/门店位置|门店/.test(raw)) return 'store';
  if (/商场|建筑/.test(raw)) return 'mall';
  if (/大致区域|区域/.test(raw)) return 'area';
  return ['store', 'mall', 'area'].includes(raw) ? raw : 'mall';
}

/**
 * 解析 GitHub Issue Forms 生成的 Markdown 正文。
 * 返回 { 字段标题: 字符串 | 字符串[] }。
 */
export function parseIssueFormBody(body) {
  const text = String(body || '').replace(/\r\n/g, '\n');
  const fields = {};
  const lines = text.split('\n');
  let current = null;
  let buffer = [];
  const flush = () => {
    if (!current) return;
    const raw = buffer.join('\n').trim();
    if (!raw || raw === '_No response_') {
      fields[current] = '';
      return;
    }
    const checked = [];
    for (const line of raw.split('\n')) {
      const m = line.match(/^\s*-\s*\[[xX]\]\s*(.+?)\s*$/);
      if (m) checked.push(m[1].trim());
    }
    fields[current] = checked.length > 0 ? checked : raw;
  };
  for (const line of lines) {
    const m = line.match(/^###\s+(.+?)\s*$/);
    if (m) {
      flush();
      current = m[1].trim();
      buffer = [];
    } else if (current) {
      buffer.push(line);
    }
  }
  flush();
  return fields;
}

function firstString(value) {
  if (Array.isArray(value)) return value[0] || '';
  return typeof value === 'string' ? value.trim() : '';
}

function fieldValue(fields, ...names) {
  for (const name of names) {
    if (Object.prototype.hasOwnProperty.call(fields, name)) return fields[name];
  }
  for (const name of names) {
    const key = Object.keys(fields).find((k) => k.startsWith(name));
    if (key) return fields[key];
  }
  return undefined;
}

function checkboxChecked(value) {
  if (Array.isArray(value)) return value.length > 0;
  return /^\[?x\]?$/i.test(String(value || '').trim()) || String(value || '').trim() === 'true';
}

function parseNumber(value) {
  const raw = firstString(value).replace(/[^\d.+-]/g, '');
  if (!raw) return undefined;
  const num = Number(raw);
  return Number.isFinite(num) ? num : undefined;
}

function parseBoxNos(value) {
  const raw = Array.isArray(value) ? value.join(',') : String(value || '');
  return raw
    .split(/[,，、\s]+/)
    .map((s) => s.trim().replace(/^通行认证/i, '').replace(/^v/i, ''))
    .filter(Boolean);
}

export function typeFromLabels(labels) {
  for (const label of labels || []) {
    const name = typeof label === 'string' ? label : label.name;
    if (TYPE_LABELS[name]) return TYPE_LABELS[name];
  }
  return null;
}

/**
 * 将 Issue Form 字段映射为 submission.schema.json 结构。
 */
export function issueToSubmission(issue) {
  const labels = (issue.labels || []).map((l) => (typeof l === 'string' ? l : l.name));
  const fields = parseIssueFormBody(issue.body || '');
  const type =
    typeFromLabels(labels) ||
    TYPE_BY_CHINESE[firstString(fields['投稿类型'])] ||
    TYPE_BY_CHINESE[firstString(fields['类型'])] ||
    'new-store';
  const feedbackTypeRaw = firstString(fieldValue(fields, '反馈类型'));
  const feedbackType =
    feedbackTypeRaw === '搬迁' || feedbackTypeRaw === 'move'
      ? 'move'
      : feedbackTypeRaw === '闭店' || feedbackTypeRaw === 'closure'
        ? 'closure'
        : undefined;
  const resolvedType = type === 'closure' && feedbackType === 'move' ? 'move' : type;

  // 旧版无“城市”字段的正文兼容上海；显式空白或未知城市保留空/原值，交由校验拒绝。
  const cityField = fieldValue(fields, '城市');
  const city = cityField === undefined ? 'shanghai' : normalizeCity(firstString(cityField));

  const submission = {
    type: resolvedType,
    city,
    source_url: firstString(fieldValue(fields, '公开来源链接')),
    visited_at: firstString(fieldValue(fields, '探访日期')),
    source_type: mapSourceType(firstString(fieldValue(fields, '来源类型')) || 'GitHub'),
    privacy_ack: checkboxChecked(
      fieldValue(fields, '隐私确认', '我确认不包含手机号、微信号、OpenID、精确当前位置等隐私信息')
    ),
  };

  const storeId = firstString(fieldValue(fields, '关联门店ID', '门店ID'));
  if (storeId) submission.store_id = storeId;
  const name = firstString(fieldValue(fields, '门店名称'));
  if (name) submission.name = name;
  const mall = firstString(fieldValue(fields, '商场或建筑', '新商场或建筑'));
  if (mall) submission.mall = mall;
  const floor = firstString(fieldValue(fields, '楼层', '新楼层'));
  if (floor) submission.floor = floor;
  const address = firstString(fieldValue(fields, '地址', '新地址'));
  if (address) submission.address = address;
  const lat = parseNumber(fieldValue(fields, '纬度', '新纬度'));
  const lng = parseNumber(fieldValue(fields, '经度', '新经度'));
  if (lat !== undefined) submission.latitude = lat;
  if (lng !== undefined) submission.longitude = lng;
  const level = firstString(fieldValue(fields, '方舟相关度'));
  if (level) submission.arknights_level = mapArknightsLevel(level);
  const products = mapProductTypes(fieldValue(fields, '商品类型'));
  if (products.length > 0) submission.product_types = products;
  const boxNos = parseBoxNos(fieldValue(fields, '盒号（可选）', '盒号'));
  if (boxNos.length > 0) submission.box_nos = boxNos;
  const notes = firstString(fieldValue(fields, '补充说明（可选）', '补充说明'));
  if (notes) submission.notes = notes.slice(0, 1000);
  const precision = firstString(fieldValue(fields, '坐标精度'));
  if (precision) submission.coordinate_precision = mapCoordinatePrecision(precision);
  if (feedbackType) submission.feedback_type = feedbackType;
  return { submission, fields, labels, resolvedType };
}

export function issuePayloadHash(submission) {
  return sha256(stableStringify(submission));
}

export function computeIssueLabels(submission, validation, existingLabels = []) {
  const add = new Set();
  const remove = new Set();
  const desiredType = `type/${submission.type}`;
  add.add(desiredType);
  for (const label of existingLabels || []) {
    if (typeof label === 'string' && label.startsWith('type/') && label !== desiredType) {
      remove.add(label);
    }
  }
  const desiredCityLabel = cityLabelFor(submission.city);
  add.add(desiredCityLabel);
  for (const label of existingLabels || []) {
    if (typeof label === 'string' && label.startsWith('city/') && label !== desiredCityLabel) {
      remove.add(label);
    }
  }
  if (!existingLabels.includes('source/miniprogram')) add.add('source/github');

  const hasSource = Boolean(submission.source_url);
  if (!hasSource) {
    add.add('risk/source-missing');
    add.add('help/need-source');
    add.add('effort/one-minute');
  }
  if (['new-store', 'move'].includes(submission.type) && (submission.latitude == null || submission.longitude == null)) {
    add.add('help/need-location');
  } else {
    remove.add('help/need-location');
  }
  if (validation.duplicateCandidates.length > 0) {
    add.add('risk/duplicate');
    add.add('help/duplicate-check');
    add.add('effort/one-minute');
  }
  if (validation.errors.some((e) => /隐私|privacy_ack/.test(e))) {
    add.add('risk/spam');
  }
  if (validation.valid) {
    remove.add('status/community-reported');
    add.add('status/ready');
    add.add('help/need-confirmation');
    add.add('effort/one-minute');
  } else {
    remove.add('status/ready');
    add.add('status/community-reported');
    add.add('effort/one-minute');
  }
  return { add: [...add], remove: [...remove] };
}

export function buildIssueComment(submission, validation) {
  const lines = [];
  if (validation.valid) {
    lines.push('✅ 自动检查通过。');
    lines.push('');
    lines.push('这是一条自愿协作线索：任何有权限的协作者都可以顺手核对来源；确认无误后添加 `status/reviewed` 标签，Actions 会自动入库并发布。');
    lines.push('');
    lines.push('不确定是正常选项：如果无法确认，请不要添加确认标签，让信息停留在社区协作台即可。');
  } else {
    lines.push('⚠️ 自动检查发现需要补充/修正的地方：');
    lines.push('');
    for (const err of validation.errors) lines.push(`- ${err}`);
  }
  if (validation.warnings.length > 0) {
    lines.push('');
    lines.push('提示：');
    for (const w of validation.warnings) lines.push(`- ${w}`);
  }
  lines.push('');
  lines.push('> 协作完全自愿：没有城市责任、处理时限和贡献 KPI。');
  return lines.join('\n');
}

export function isMeaningfulChange(previous, next) {
  return normalizeText(previous) !== normalizeText(next);
}
