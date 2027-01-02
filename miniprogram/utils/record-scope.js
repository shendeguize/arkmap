// 受控记录范围与搜索：品牌公告、迁址、旧址目击判定，以及门店/盒号/商品名组合检索。
// 纯 CommonJS、无 I/O、无全局状态；判定只使用下方受控元数据，不从备注等自由文本推断。
const aliases = require('./search-aliases.js');
const { normalize } = require('./search.js');
const { PRODUCT_LABELS, LEVEL_LABELS } = require('./constants.js');
const mallGroups = require('./mall-group.js');
const geo = require('./geo.js');

const SAFE_ID_RE = /^[a-z0-9][a-z0-9-]{2,80}$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
// 标准 ISO 8601 时间戳（带时区，秒与小数秒可选），避免非法后缀/本地时间歧义。
const ISO_TIMESTAMP_RE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,9}))?)?(Z|[+-]\d{2}:\d{2})$/;

// 与 review/guide-data.js 中 STORE_RELOCATIONS 保持一致的受控迁址元数据。
const STORE_RELOCATIONS = {
  'store-sh-049': {
    city: 'shanghai',
    from_label: '大学路旧店',
    from_names: ['Animate（大学路店）', 'Animate 上海大学路店', 'animate 大学路店', '大学路店', '大学路旧店'],
    from_mall: '大学路',
    from_address: '上海市杨浦区大学路288号',
    from_address_prefix: '上海市杨浦区大学路',
    to_area: '五角场',
    to_mall: '百联ZX造趣场',
    to_floor: '1F',
    to_address: '上海市杨浦区四平路2500号百联ZX造趣场1F',
    moved_on: '2025-05-01',
  },
};

// 与 review/guide-data.js 中 BRAND_ANNOUNCEMENTS 保持一致的受控品牌公告元数据。
// 只有 ID + 门店 + 日期 + 来源路径 + 官方账号类型全部匹配才视为品牌公告。
const BRAND_ANNOUNCEMENTS = {
  'obs-sh-013': { store_id: 'store-sh-001', observed_at: '2026-08-29', source_path: 'sina.cn/news/detail/5337193763833605.html' },
  'obs-sh-014': { store_id: 'store-sh-028', observed_at: '2026-08-29', source_path: 'sina.cn/news/detail/5337193763833605.html' },
  'obs-sh-015': { store_id: 'store-sh-048', observed_at: '2026-08-29', source_path: 'sina.cn/news/detail/5337193763833605.html' },
  'obs-sh-016': { store_id: 'store-sh-042', observed_at: '2026-08-29', source_path: 'sina.cn/news/detail/5337193763833605.html' },
};

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function nonEmptyString(value) {
  return typeof value === 'string' && value.length > 0;
}

function safeId(value) {
  return typeof value === 'string' && SAFE_ID_RE.test(value);
}

function isoDateValid(value) {
  const text = String(value || '');
  if (!DATE_RE.test(text)) return false;
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
  if (!m) return false;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  const dt = new Date(Date.UTC(y, mo - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === mo - 1 && dt.getUTCDate() === d;
}

function validRelocationRule(rule) {
  if (!isPlainObject(rule)) return false;
  if (!isoDateValid(rule.moved_on)) return false;
  const fields = ['city', 'from_label', 'from_mall', 'from_address', 'from_address_prefix', 'to_area', 'to_mall', 'to_floor', 'to_address'];
  for (let i = 0; i < fields.length; i++) {
    if (!nonEmptyString(rule[fields[i]])) return false;
  }
  if (!Array.isArray(rule.from_names) || !rule.from_names.length) return false;
  for (let j = 0; j < rule.from_names.length; j++) {
    if (!nonEmptyString(rule.from_names[j])) return false;
  }
  return true;
}

function relocation(store) {
  if (!isPlainObject(store) || !safeId(store.id)) return null;
  if (!Object.prototype.hasOwnProperty.call(STORE_RELOCATIONS, store.id)) return null;
  const rule = STORE_RELOCATIONS[store.id];
  if (!validRelocationRule(rule)) return null;
  if (String(store.city || '') !== rule.city) return null;
  if (String(store.mall || '') !== rule.to_mall) return null;
  if (String(store.floor || '') !== rule.to_floor) return null;
  if (String(store.address || '') !== rule.to_address) return null;
  if (store.status !== 'open') return null;
  const verified = String(store.last_verified_at || '').slice(0, 10);
  if (!isoDateValid(verified) || verified < rule.moved_on) return null;
  return {
    storeId: store.id,
    movedOn: rule.moved_on,
    fromLabel: rule.from_label,
    oldNames: rule.from_names.slice(),
    oldAddress: rule.from_address,
    toArea: rule.to_area,
    toMall: rule.to_mall,
    toFloor: rule.to_floor,
    toAddress: rule.to_address,
    notice:
      rule.from_label + '于 ' + rule.moved_on + ' 迁至' + rule.to_area + '（' + rule.to_mall + ' ' + rule.to_floor + '）；历史目击仅限旧址，不代表现址。来源见下方公开来源。',
  };
}

function isLegacyObservation(store, obs) {
  const rel = relocation(store);
  if (!rel) return false;
  if (!isPlainObject(obs) || obs.store_id !== store.id) return false;
  const observed = String(obs.observed_at || '').slice(0, 10);
  if (!isoDateValid(observed)) return false;
  return observed < rel.movedOn;
}

// 已核定迁址门店的“失效旧址记录”判定：必须同 ID + 同城，且明确匹配旧址商场/路名/旧名；
// 已符合现址条件的新记录或未来同名 ID 的新店不会被误判为失效缓存。
function isStaleRelocationStore(store) {
  if (!isPlainObject(store) || !safeId(store.id)) return false;
  if (!Object.prototype.hasOwnProperty.call(STORE_RELOCATIONS, store.id)) return false;
  const rule = STORE_RELOCATIONS[store.id];
  if (!validRelocationRule(rule)) return false;
  if (String(store.city || '').toLowerCase() !== rule.city) return false;
  if (relocation(store)) return false;
  const name = String(store.name || '').trim();
  const mall = String(store.mall || '').trim();
  const address = String(store.address || '').trim();
  const oldName = rule.from_names.indexOf(name) !== -1 || name === rule.from_label;
  const oldMall = mall === rule.from_mall;
  const oldAddr = address.indexOf(rule.from_address_prefix) !== -1 || address === rule.from_address;
  if (!oldName && !oldMall && !oldAddr) return false;
  if (mall === rule.to_mall && address === rule.to_address) return false;
  return true;
}

function isBrandAnnouncement(obs) {
  if (!isPlainObject(obs)) return false;
  const id = String(obs.id || '');
  if (!Object.prototype.hasOwnProperty.call(BRAND_ANNOUNCEMENTS, id)) return false;
  const rule = BRAND_ANNOUNCEMENTS[id];
  if (String(obs.store_id || '') !== rule.store_id) return false;
  if (String(obs.observed_at || '').slice(0, 10) !== rule.observed_at) return false;
  if (String(obs.source_type || '') !== 'official_account') return false;
  if (String(obs.source_url || '').indexOf(rule.source_path) === -1) return false;
  return true;
}

// 本店真实分店级记录：同店且不是品牌公告、不是仅限旧址的历史目击；保留其他真实记录（如官方账号分店上新）。
function branchObservations(store, obsList) {
  if (!isPlainObject(store) || !safeId(store.id) || !Array.isArray(obsList)) return [];
  return obsList.filter((obs) => {
    if (!isPlainObject(obs) || obs.store_id !== store.id) return false;
    if (isBrandAnnouncement(obs)) return false;
    if (isLegacyObservation(store, obs)) return false;
    return true;
  });
}

function twoDigit(value) {
  return value < 10 ? '0' + value : String(value);
}

// 北京时间（UTC+8）的“今天”，复用 geo.todayString 口径；now 支持 Date/时间戳/日期字符串，非法值回退当前时间。
function beijingToday(now) {
  if (!now) return geo.todayString();
  const base = now instanceof Date ? now : new Date(now);
  if (Number.isNaN(base.getTime())) return geo.todayString();
  return geo.todayString(base);
}

// 标准 ISO 时间戳按绝对时刻换算为北京时间（UTC+8）自然日；格式或日期/时间/时区非法返回空串。
function beijingDateOfTimestamp(text) {
  const m = ISO_TIMESTAMP_RE.exec(text);
  if (!m) return '';
  if (!isoDateValid(m[1] + '-' + m[2] + '-' + m[3])) return '';
  const hour = Number(m[4]);
  const minute = Number(m[5]);
  const second = m[6] ? Number(m[6]) : 0;
  if (hour > 23 || minute > 59 || second > 59) return '';
  const zone = m[8];
  let offsetMinutes = 0;
  if (zone !== 'Z') {
    const oh = Number(zone.slice(1, 3));
    const om = Number(zone.slice(4, 6));
    if (oh > 14 || om > 59 || (oh === 14 && om > 0)) return '';
    offsetMinutes = (zone[0] === '-' ? -1 : 1) * (oh * 60 + om);
  }
  const millis = m[7] ? Number((m[7] + '000').slice(0, 3)) : 0;
  const utcMs = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), hour, minute, second, millis) - offsetMinutes * 60000;
  const shifted = new Date(utcMs + 8 * 3600000);
  if (Number.isNaN(shifted.getTime())) return '';
  const date = shifted.getUTCFullYear() + '-' + twoDigit(shifted.getUTCMonth() + 1) + '-' + twoDigit(shifted.getUTCDate());
  return isoDateValid(date) ? date : '';
}

// 仅接受完整合法 YYYY-MM-DD 或标准 ISO 时间戳；按北京时间计日，拒绝非法后缀、无效日期与未来日期。
function isValidObservedDate(value, today) {
  const raw = typeof value === 'string' ? value.trim() : '';
  if (!raw) return '';
  let date = '';
  if (DATE_RE.test(raw)) {
    if (!isoDateValid(raw)) return '';
    date = raw;
  } else if (raw.indexOf('T') !== -1) {
    date = beijingDateOfTimestamp(raw);
    if (!date) return '';
  } else {
    return '';
  }
  if (today && date > today) return '';
  return date;
}

// 本店该盒号在真实分店记录中的最新有效 observed_at；排除品牌公告、旧址历史、其他门店、
// 其他盒号/无盒号记录、非法与未来日期。无证据返回空串，不编造。
function latestBoxObservedAt(store, boxId, obsList, now) {
  if (!isPlainObject(store) || !nonEmptyString(boxId)) return '';
  const today = beijingToday(now);
  const branch = branchObservations(store, obsList);
  let latest = '';
  for (const obs of branch) {
    if (!Array.isArray(obs.box_ids) || obs.box_ids.indexOf(boxId) === -1) continue;
    const date = isValidObservedDate(obs.observed_at, today);
    if (!date) continue;
    if (!latest || date > latest) latest = date;
  }
  return latest;
}

// 明确方舟相关度枚举（来自 constants/LEVEL_LABELS）：仅这些等级视为有明确方舟相关度证据。
const ARK_EVIDENCE_LEVELS = { main: true, many: true, some: true, formerly: true };

// 门店是否具备明确方舟证据：受控相关度等级，或真实分店级记录（排除品牌公告与仅旧址）携带盒号记录。
// 品牌公告、旧址历史记录与“待核实”均不构成证据，也不靠店名/品牌推断。
function hasArknightsEvidence(store, observations) {
  if (!isPlainObject(store)) return false;
  if (store.arknights_level && ARK_EVIDENCE_LEVELS[store.arknights_level]) return true;
  const list = Array.isArray(observations) ? observations : [];
  for (const obs of list) {
    if (!isPlainObject(obs) || obs.store_id !== store.id) continue;
    if (isBrandAnnouncement(obs) || isLegacyObservation(store, obs)) continue;
    if (Array.isArray(obs.box_ids) && obs.box_ids.length > 0) return true;
  }
  return false;
}

// 结果卡证据口径文案：明确方舟相关度、分店记录与品牌公告/旧址区分，不暗示实时库存。
const LEVEL_EVIDENCE_TEXT = {
  main: '相关度：主营方舟谷（非实时库存）',
  many: '相关度：方舟谷较多（非实时库存）',
  some: '相关度：有方舟谷（非实时库存）',
  formerly: '相关度：曾经有售（非实时库存）',
};

function storeEvidenceText(store, observations) {
  if (!isPlainObject(store)) return '';
  const list = Array.isArray(observations) ? observations : [];
  const branch = branchObservations(store, list).length;
  if (branch > 0) {
    return '分店记录：' + branch + ' 条（仅按真实分店记录，品牌公告或旧址历史不计入；不代表实时库存）';
  }
  const hasBrand = list.some((obs) => isPlainObject(obs) && obs.store_id === store.id && isBrandAnnouncement(obs));
  const hasLegacy = list.some((obs) => isPlainObject(obs) && obs.store_id === store.id && isLegacyObservation(store, obs));
  if (hasBrand || hasLegacy) {
    const kinds = [];
    if (hasBrand) kinds.push('品牌公告');
    if (hasLegacy) kinds.push('旧址历史');
    return '方舟相关度：' + (LEVEL_LABELS[store.arknights_level] || '待核实') + '；分店记录：暂无（仅' + kinds.join('、') + '，不计入分店记录；不代表实时库存）';
  }
  if (store.arknights_level && LEVEL_EVIDENCE_TEXT[store.arknights_level]) {
    return LEVEL_EVIDENCE_TEXT[store.arknights_level];
  }
  return '';
}

// 品牌别名组：仅用于明确店名匹配，不扩展到地址、商圈或目击正文。
// 多词品牌（AKIBA GO）必须排在单组匹配之前整体识别。
const BRAND_NAME_GROUPS = [
  ['akiba go', 'akibago'],
  ['sanrio', '三丽鸥'],
  ['pokemon', '宝可梦'],
  ['animate', '安利美特'],
  ['gundam base', '高达基地', '高达'],
];

function foldBrandText(value) {
  return aliases
    .toHalfWidth(value)
    .toLowerCase()
    .replace(/[éèêë]/g, 'e')
    .replace(/\s+/g, '');
}

function brandAliasHit(text, alias) {
  const hay = foldBrandText(text);
  const needle = foldBrandText(alias);
  if (!hay || !needle) return false;
  let from = 0;
  while (true) {
    const at = hay.indexOf(needle, from);
    if (at === -1) return false;
    const before = at > 0 ? hay.charAt(at - 1) : '';
    const after = hay.charAt(at + needle.length);
    if (!/[a-z0-9]/.test(before) && !/[a-z0-9]/.test(after)) return true;
    from = at + 1;
  }
}

// 中文别名按字面包含识别（英文与中文连写时没有字母边界，如 "THE GUNDAM BASE 高达基地"）。
function brandGroupHit(text, group) {
  if (group.some((alias) => brandAliasHit(text, alias))) return true;
  const hay = foldBrandText(text);
  return group.some((alias) => /[\u3400-\u9fff]/.test(alias) && hay.indexOf(foldBrandText(alias)) !== -1);
}

function brandNameAliases(name) {
  const out = [];
  for (const group of BRAND_NAME_GROUPS) {
    if (!brandGroupHit(name, group)) continue;
    for (const alias of group) {
      out.push(alias);
      const folded = foldBrandText(alias);
      if (folded !== alias) out.push(folded);
    }
  }
  return out;
}

function brandAliasToken(token) {
  const norm = foldBrandText(token);
  if (!norm) return '';
  for (const group of BRAND_NAME_GROUPS) {
    const members = group.map(foldBrandText);
    if (members.indexOf(norm) !== -1) return norm;
  }
  return '';
}

function brandTokenMatches(text, token) {
  const brandTok = brandAliasToken(token);
  if (!brandTok) return false;
  const hay = foldBrandText(text);
  let from = 0;
  while (true) {
    const at = hay.indexOf(brandTok, from);
    if (at === -1) return false;
    const before = at > 0 ? hay.charAt(at - 1) : '';
    const after = hay.charAt(at + brandTok.length);
    if (!/[a-z0-9]/.test(before) && !/[a-z0-9]/.test(after)) return true;
    from = at + 1;
  }
}

// 判断词中是否出现未按字母数字边界完整的品牌片段（如 Animated 不是 animate）。
function brandBoundaryViolation(token) {
  const folded = foldBrandText(token);
  if (!folded) return false;
  for (const group of BRAND_NAME_GROUPS) {
    for (const alias of group) {
      const needle = foldBrandText(alias);
      if (!needle) continue;
      let from = 0;
      while (true) {
        const at = folded.indexOf(needle, from);
        if (at === -1) break;
        const before = at > 0 ? folded.charAt(at - 1) : '';
        const after = folded.charAt(at + needle.length);
        if (/[a-z0-9]/.test(before) || /[a-z0-9]/.test(after)) return true;
        from = at + 1;
      }
    }
  }
  return false;
}

// 城市显示名（含“市”后缀）与规范城市表合并；仅返回完整城市名，不做子串拆分。
function buildCityLookup(stores) {
  const names = Object.create(null);
  const list = [];
  function add(name, id) {
    const key = normalizeCityName(name);
    const cityId = id || (names[key] || '');
    if (!key) return;
    if (!names[key]) list.push({ key, id: '' });
    names[key] = cityId || names[key] || '';
    if (cityId) {
      for (const entry of list) {
        if (entry.key === key) entry.id = cityId;
      }
    }
  }
  const source = Array.isArray(stores) ? stores : [];
  for (const store of source) {
    if (!isPlainObject(store)) continue;
    const id = String(store.city || '');
    add(store.city_name, id);
    add(store.cityName, id);
  }
  for (const id of Object.keys(aliases.CITY_NAMES)) add(aliases.CITY_NAMES[id], id);
  for (const entry of list) {
    if (!entry.id) entry.id = entry.key;
  }
  list.sort((a, b) => b.key.length - a.key.length);
  return { names, list };
}

function normalizeCityName(value) {
  return aliases.toHalfWidth(value).toLowerCase().trim().replace(/市$/, '');
}

function cityIdForToken(token, lookup) {
  const key = normalizeCityName(token);
  if (!key || !lookup || !lookup.names) return '';
  return lookup.names[key] || '';
}

function cityPrefixMatch(text, lookup) {
  if (!lookup || !lookup.list) return null;
  for (const entry of lookup.list) {
    const key = entry.key;
    const withSuffix = key + '市';
    if (text.indexOf(withSuffix) === 0) {
      return { city: withSuffix, id: entry.id, rest: text.slice(withSuffix.length) };
    }
    if (text.indexOf(key) === 0) {
      return { city: key, id: entry.id, rest: text.slice(key.length) };
    }
  }
  return null;
}

function findBrandCompact(text) {
  const compact = foldBrandText(text);
  for (const group of BRAND_NAME_GROUPS) {
    for (const alias of group) {
      if (foldBrandText(alias) === compact) return compact;
    }
  }
  return '';
}

// 整个查询仅由「完整城市名 + 完整品牌别名」组成（可无空格连写、可调换顺序）时拆分。
function splitCityBrandQuery(query, lookup) {
  const compact = foldBrandText(query);
  if (!compact) return null;
  for (const group of BRAND_NAME_GROUPS) {
    const members = group.map(foldBrandText).sort((a, b) => b.length - a.length);
    for (const member of members) {
      if (compact.indexOf(member) === 0) {
        const rest = compact.slice(member.length);
        if (!rest) continue;
        const cityId = cityIdForToken(rest, lookup);
        if (cityId) return { brand: member, city: normalizeCityName(rest), cityId };
      }
    }
  }
  const prefixed = cityPrefixMatch(compact, lookup);
  if (prefixed && prefixed.rest) {
    const brand = findBrandCompact(prefixed.rest);
    if (brand) return { brand, city: prefixed.city, cityId: prefixed.id };
  }
  return null;
}

function splitCityBrandToken(token, lookup) {
  const raw = aliases.toHalfWidth(token).toLowerCase().trim();
  if (!raw || /\s/.test(raw)) return null;
  if (brandAliasToken(raw) || cityIdForToken(raw, lookup)) return null;
  for (const group of BRAND_NAME_GROUPS) {
    const members = group.map(foldBrandText).sort((a, b) => b.length - a.length);
    for (const member of members) {
      if (raw.indexOf(member) === 0) {
        const rest = raw.slice(member.length);
        const cityId = cityIdForToken(rest, lookup);
        if (cityId) return { brand: member, cityId };
      }
    }
  }
  const prefixed = cityPrefixMatch(raw, lookup);
  if (prefixed && prefixed.rest) {
    const brand = brandAliasToken(prefixed.rest);
    if (brand) return { brand, cityId: prefixed.id };
  }
  return null;
}

// 将整段查询按同一品牌别名组成员完整切分（如 gundam base 高达 / gundam base gundam base）；
// 仅当全部字符都属于单一品牌组时归并为一个规范品牌词，避免重复或混写别名失效。
function compactBrandToken(text) {
  const compact = foldBrandText(text);
  if (!compact) return '';
  for (let g = 0; g < BRAND_NAME_GROUPS.length; g++) {
    const group = BRAND_NAME_GROUPS[g];
    const members = group.map(foldBrandText).filter(Boolean).sort((a, b) => b.length - a.length);
    if (!members.length) continue;
    const reachable = new Array(compact.length + 1).fill(false);
    reachable[0] = true;
    for (let i = 0; i < compact.length; i++) {
      if (!reachable[i]) continue;
      for (let m = 0; m < members.length; m++) {
        if (compact.indexOf(members[m], i) === i) reachable[i + members[m].length] = true;
      }
    }
    if (reachable[compact.length]) return group[0];
  }
  return '';
}

// 返回与查询等价的分词结果：无空格城市+品牌组合拆成完整品牌词与完整城市词，
// 多词品牌（如 AKIBA GO）整体识别，其余查询词保持原交集逻辑。
function parseStoreQuery(query, lookup) {
  const combo = splitCityBrandQuery(query, lookup);
  if (combo) {
    return { tokens: [combo.brand], cityIds: [combo.cityId], matchQuery: combo.brand };
  }
  const compact = foldBrandText(query);
  const wholeBrand = findBrandCompact(compact);
  if (wholeBrand) {
    return { tokens: [wholeBrand], cityIds: [], matchQuery: wholeBrand };
  }
  const rawTokens = splitTokens(query);
  const tokens = [];
  const cityIds = [];
  for (const token of rawTokens) {
    const cityId = cityIdForToken(token, lookup);
    if (cityId) {
      if (cityIds.indexOf(cityId) === -1) cityIds.push(cityId);
      continue;
    }
    const split = splitCityBrandToken(token, lookup);
    if (split) {
      tokens.push(split.brand);
      if (cityIds.indexOf(split.cityId) === -1) cityIds.push(split.cityId);
    } else {
      tokens.push(token);
    }
  }
  const brandToken = compactBrandToken(tokens.join(' '));
  if (brandToken) {
    return { tokens: [brandToken], cityIds, matchQuery: brandToken };
  }
  return { tokens, cityIds, matchQuery: tokens.join(' ') };
}

function splitTokens(value) {
  return aliases
    .toHalfWidth(value)
    .replace(/³/g, '3')
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean);
}

function numericTokens(raw) {
  const text = aliases.toHalfWidth(raw).toLowerCase();
  const out = [];
  const re = /\d+(?:\.\d+)?/g;
  let m;
  while ((m = re.exec(text))) {
    const token = m[0];
    if (/^\d+\.0$/.test(token)) out.push(token.slice(0, -2));
    else if (/^\d+$/.test(token)) out.push(token);
  }
  return Array.from(new Set(out));
}

function boxTokenInfo(token) {
  const text = aliases.toHalfWidth(token).toLowerCase().replace(/\s+/g, '');
  if (!text) return null;
  let m = text.match(/^(?:第?(\d{1,3})(?:\.0)?(?:弹|期|卷)?|box-?pass-?(\d{1,3}))$/);
  if (m) {
    return { num: m[1] || m[2], pureNumeric: /^\d{1,3}$/.test(text) };
  }
  m = text.match(/box-?pass-?(\d{1,3})/);
  if (m) return { num: m[1], pureNumeric: false };
  m = text.match(/第?\s*(\d{1,3})\s*(?:\.0|弹|期|卷)/);
  if (m) return { num: m[1], pureNumeric: false };
  if (/通行证|通行认证/.test(text)) {
    m = text.match(/(\d{1,3})/);
    if (m) return { num: m[1], pureNumeric: false };
  }
  return null;
}

function buildIndex(parts, boxNumbers, opts) {
  const raw = parts.filter((x) => x !== undefined && x !== null && x !== '').join(' ');
  const norm = normalize(raw);
  const expanded = aliases.aliasExpand(raw, opts).map(normalize).filter(Boolean);
  const segments = parts
    .filter((x) => x !== undefined && x !== null && x !== '')
    .map((x) => normalize(x))
    .filter(Boolean);
  return {
    raw,
    norm,
    segments,
    extended: [norm, ...expanded].join('|'),
    pinyin: aliases.pinyinFull(raw),
    initials: aliases.pinyinInitials(raw),
    numbers: numericTokens(raw),
    boxNumbers: Array.from(new Set(boxNumbers || [])),
  };
}

// 查询侧的泛词别名组仅在词本身是完整别名成员时展开，避免全名里含“潮玩/周边店”等子串被扩大成全部门店。
function queryAliasExactMember(token, opts) {
  var norm = normalize(token);
  if (!norm) return false;
  var skipGroups = opts && opts.skipGroups ? opts.skipGroups : null;
  var includeOperators = Boolean(opts && opts.includeOperators);
  var skipOperators = Boolean(opts && opts.skipOperators);
  var skipArkGroups = Boolean(opts && opts.skipArkGroups);
  var groups = aliases.ALIAS_GROUPS;
  for (var g = 0; g < groups.length; g++) {
    var group = groups[g];
    if (skipGroups && skipGroups.indexOf(group) !== -1) continue;
    if (skipArkGroups && group.indexOf('明日方舟') !== -1) continue;
    for (var m = 0; m < group.length; m++) {
      if (normalize(group[m]) === norm) return true;
    }
  }
  if (includeOperators && !skipOperators) {
    var opGroups = aliases.OPERATOR_ALIAS_GROUPS;
    for (var og = 0; og < opGroups.length; og++) {
      for (var om = 0; om < opGroups[og].length; om++) {
        if (normalize(opGroups[og][om]) === norm) return true;
      }
    }
  }
  var series = aliases.BOX_SERIES_ALIASES;
  for (var key in series) {
    if (!Object.prototype.hasOwnProperty.call(series, key)) continue;
    if (normalize(key) === norm) return true;
    var members = series[key];
    for (var bm = 0; bm < members.length; bm++) {
      if (normalize(members[bm]) === norm) return true;
    }
  }
  return false;
}

function queryAliasExpand(token, opts) {
  if (boxTokenInfo(token)) return aliases.aliasExpand(token, opts);
  if (!queryAliasExactMember(token, opts)) return [];
  return aliases.aliasExpand(token, opts);
}

function stripLeadingCityFold(text) {
  var ids = Object.keys(aliases.CITY_NAMES);
  var best = '';
  for (var i = 0; i < ids.length; i++) {
    var name = aliases.toHalfWidth(aliases.CITY_NAMES[ids[i]]).toLowerCase();
    var variants = [name + '市', name];
    for (var j = 0; j < variants.length; j++) {
      var label = variants[j];
      if (label && text.indexOf(label) === 0 && label.length > best.length) best = label;
    }
  }
  return best ? text.slice(best.length) : text;
}

// 查询是否为同一实体连续重复（如 动漫星城动漫星城 / 方圆LIVE方圆LIVE）。
function repeatedEntityCore(qNorm) {
  var core = stripLeadingCityFold(qNorm);
  if (!core || core.length < 4) return '';
  for (var k = 2; k <= Math.floor(core.length / 2); k++) {
    if (core.length % k !== 0) continue;
    var unit = core.slice(0, k);
    if (unit.repeat(core.length / k) === core) return unit;
  }
  return '';
}

// 旧通道地址重复前缀兼容（如 永庆坊永庆大街 与 永庆坊永庆坊）。
function legacyAddressRepeatHit(store, unit) {
  if (!store || !unit || unit.length < 2) return false;
  var addr = normalize(store.address || '');
  if (!addr) return false;
  var prefix = unit + unit.slice(0, 2);
  return addr.indexOf(prefix) !== -1;
}

function segmentContains(index, qNorm) {
  if (!index || !Array.isArray(index.segments) || !index.segments.length) return true;
  for (var i = 0; i < index.segments.length; i++) {
    if (index.segments[i].indexOf(qNorm) !== -1) return true;
  }
  return false;
}

function pendingFloorBToken(token) {
  const text = aliases.toHalfWidth(token == null ? '' : token).toLowerCase().trim();
  return /(?:^|[^a-z0-9])b[1-9](?![0-9a-z])/.test(text);
}

function matchToken(index, token, joined, opts) {
  const qNorm = normalize(token);
  if (!qNorm) return true;
  if (/[\u0000-\u001f\u007f]/.test(token)) return false;
  if (index.pendingFloor && pendingFloorBToken(token)) return false;
  const repeatUnit = repeatedEntityCore(qNorm);
  const brandTok = brandAliasToken(token);
  if (brandTok && typeof index.brandText === 'string') {
    return brandTokenMatches(index.brandText, token);
  }
  if (joined) return index.extended.indexOf(qNorm) !== -1 || aliasKeyHit(index, qNorm);
  const expanded = queryAliasExpand(token, opts).map(normalize).filter(Boolean);
  const candidates = [qNorm, ...expanded].filter(Boolean);
  const boxInfo = boxTokenInfo(token);
  if (boxInfo) {
    const exactBox = index.boxNumbers.indexOf(boxInfo.num) !== -1;
    if (boxInfo.pureNumeric) {
      if (exactBox) return true;
      return index.numbers.indexOf(boxInfo.num) !== -1;
    }
    if (!exactBox) return false;
    if (/[一-鿿]/.test(token)) {
      return candidates.some((c) => /[一-鿿]/.test(c) && index.extended.indexOf(c) !== -1);
    }
    return true;
  }
  for (let i = 0; i < candidates.length; i++) {
    const cand = candidates[i];
    if (index.extended.indexOf(cand) === -1) continue;
    if (segmentContains(index, cand)) return true;
    if (repeatUnit) {
      if (legacyAddressRepeatHit(index.store, repeatUnit)) return true;
      continue;
    }
    // 非重复实体的跨字段连写保持原有宽松命中（兼容旧搜索）。
    return true;
  }
  if (aliasKeyHit(index, qNorm)) return true;
  if (brandBoundaryViolation(token)) return false;
  const isAsciiWord = /^[a-z0-9]+$/.test(qNorm);
  if (isAsciiWord && /[a-z]/.test(qNorm)) {
    const py = aliases.pinyinFull(token).replace(/\s+/g, '');
    if (py && index.pinyin.indexOf(py) !== -1) return true;
    if (qNorm.length >= 2 && index.initials.indexOf(qNorm) !== -1) return true;
  }
  return false;
}

function matchIndex(index, query, opts) {
  const tokens = splitTokens(query);
  if (tokens.length === 0) return true;
  if (tokens.every((token) => matchToken(index, token, false, opts))) return true;
  if (tokens.some((token) => boxTokenInfo(token))) return false;
  return tokens.length > 1 && matchToken(index, tokens.join(''), true, opts);
}

function boxNumbersOfIds(ids) {
  return (ids || [])
    .map((id) => {
      const m = String(id).match(/(\d+)$/);
      return m ? m[1] : '';
    })
    .filter(Boolean);
}

// 结合真实分店记录计算有效盒号：被品牌公告/旧址目击引用且无真实分店记录佐证的盒号不参与检索。
function effectiveStoreBoxIds(store, observations) {
  const list = Array.isArray(observations) ? observations : [];
  const brand = Object.create(null);
  const legacy = Object.create(null);
  const backed = Object.create(null);
  function mark(map, id) {
    const key = String(id || '');
    if (key) map[key] = true;
  }
  for (const obs of list) {
    if (!isPlainObject(obs) || obs.store_id !== store.id) continue;
    const brandFlag = isBrandAnnouncement(obs);
    const legacyFlag = !brandFlag && isLegacyObservation(store, obs);
    const target = brandFlag ? brand : legacyFlag ? legacy : backed;
    (Array.isArray(obs.box_ids) ? obs.box_ids : []).forEach((id) => mark(target, id));
  }
  const out = [];
  const seen = Object.create(null);
  function push(id) {
    const key = String(id || '');
    if (!key || seen[key]) return;
    seen[key] = true;
    out.push(key);
  }
  const declared = Array.isArray(store.box_ids) ? store.box_ids : [];
  for (const id of declared) {
    const key = String(id || '');
    if (!key) continue;
    if (brand[key] && !backed[key]) continue;
    if (legacy[key] && !backed[key]) continue;
    push(key);
  }
  for (const obs of list) {
    if (!isPlainObject(obs) || obs.store_id !== store.id) continue;
    if (isBrandAnnouncement(obs) || isLegacyObservation(store, obs)) continue;
    (Array.isArray(obs.box_ids) ? obs.box_ids : []).forEach(push);
  }
  return out;
}

// 独立别名键（含城市前缀组合），不拼入原始索引，避免子串/跨边界命中与拼音字段污染。
function storeSearchAliasKeys(store) {
  const out = [];
  const mallAliases = mallGroups.searchMallAliases(store.mall, store.city);
  if (!mallAliases.length) return out;
  const cityKeys = [store.city_name, store.cityName, aliases.CITY_NAMES[store.city]];
  const cities = [];
  for (let i = 0; i < cityKeys.length; i++) {
    const base = normalizeCityName(cityKeys[i]);
    if (!base) continue;
    if (cities.indexOf(base) === -1) cities.push(base);
    if (cities.indexOf(base + '市') === -1) cities.push(base + '市');
  }
  const push = (raw) => {
    const key = normalize(raw);
    if (key && out.indexOf(key) === -1) out.push(key);
  };
  for (let a = 0; a < mallAliases.length; a++) {
    push(mallAliases[a]);
    const aliasBase = normalizeCityName(mallAliases[a]);
    let cityPrefixed = false;
    for (let c = 0; c < cities.length; c++) {
      if (aliasBase.indexOf(cities[c]) === 0) { cityPrefixed = true; break; }
    }
    if (cityPrefixed) continue;
    for (let c2 = 0; c2 < cities.length; c2++) push(cities[c2] + mallAliases[a]);
  }
  return out;
}

function aliasKeyHit(index, key) {
  return Boolean(key) && Array.isArray(index.aliases) && index.aliases.indexOf(key) !== -1;
}

function storeIndex(store, storeBoxIds, evidence) {
  const boxVariants = [];
  storeBoxIds.forEach((id) => boxVariants.push(...aliases.boxIdVariants(id)));
  const types = Array.isArray(store.product_types) ? store.product_types : [];
  const level = evidence ? LEVEL_LABELS[store.arknights_level] : '';
  const rel = relocation(store);
  const relocationParts = rel ? rel.oldNames : [];
  const index = buildIndex(
    [
      store.name,
      store.mall,
    ]
      .concat(relocationParts)
      .concat(rel ? [rel.oldAddress, rel.fromLabel] : [])
      .concat(aliases.districtAliases(store.mall, store.address))
      .concat([
        store.floor,
        store.address,
        PRODUCT_LABELS[types[0]] || '',
      ])
      .concat(types.map((p) => PRODUCT_LABELS[p] || p))
      .concat(types.indexOf('pass') !== -1 ? ['通行证'] : [])
      .concat(storeBoxIds)
      .concat(boxVariants)
      .concat(evidence ? [level || '', aliases.ARKNIGHTS_TERMS.join(' ')] : []),
    boxNumbersOfIds(storeBoxIds),
    { skipOperators: true, skipArkGroups: true }
  );
  index.brandText = brandNameAliases(store.name).map(foldBrandText).join('|');
  index.aliases = storeSearchAliasKeys(store);
  index.store = store;
  index.pendingFloor = /^待确认/.test(String(store.floor || '').trim());
  return index;
}

function boxCatalogIndex(box) {
  const boxNo = nonEmptyString(box.box_no) ? box.box_no : '';
  const name = nonEmptyString(box.name) ? box.name : '';
  const series = nonEmptyString(box.series) ? box.series : '';
  const id = nonEmptyString(box.id) ? box.id : '';
  const productType = nonEmptyString(box.product_type) ? box.product_type : '';
  const operators = Array.isArray(box.operators) ? box.operators : [];
  const nums = numericTokens(boxNo).concat(numericTokens(id));
  let parts = [boxNo, name, series, id, productType, PRODUCT_LABELS[productType] || ''];
  if (series && Object.prototype.hasOwnProperty.call(aliases.BOX_SERIES_ALIASES, series)) {
    parts = parts.concat(aliases.BOX_SERIES_ALIASES[series]);
  }
  parts = parts.concat(operators).concat(['干员 角色']).concat(aliases.boxIdVariants(box.id));
  return buildIndex(parts, Array.from(new Set(nums)), { includeOperators: true });
}

// 仅去掉“盒号”引导前缀（紧接数字或空格/全半角冒号+数字），不改原查询值。
function stripBoxCodePrefix(query) {
  return String(query).replace(/^\s*盒号(?:\s*[:：]\s*|\s*)(?=[0-9０-９])/, '');
}

// 去掉查询中的完整独立城市词（如“南京”“北京市”“上海市”），保留“南京东路”“北京路”等完整街道。
function stripCityTokens(value) {
  const raw = aliases.toHalfWidth(value).toLowerCase();
  const tokens = raw.split(/\s+/);
  const kept = tokens.filter((token) => {
    if (!token) return false;
    return !aliases.matchCityToken(token);
  });
  return kept.join(' ');
}

// 无空格连续查询兜底：整段必须能拆成该店完整城市名、完整商场名、完整品牌名/已知别名，
// 或店名内以连续完整词出现的具体词；英文按完整短语参与匹配，重复或内嵌同一实体不命中。
const COMPACT_SPLIT_RE = /[（）()【】\[\]「」『』·•,，.。_\-/\\|:：;；'"“”‘’、\s]+/;
const COMPACT_SEGMENT_RE = /[（）()【】\[\]「」『』·•,，.。_\-/\\|:：;；'"“”‘’、]+/;
const COMPACT_ASCII_TOKEN_RE = /^[a-z0-9]+$/;
const COMPACT_ASCII_PHRASE_RE = /^[a-z0-9][a-z0-9\s&'.-]*$/;
const COMPACT_GENERIC_AREA_RE = /^[东西南北中上下前后主副新老旧负]?(?:[a-z]?\d*|[一二三四五六七八九十]+)?(?:座|区|馆|楼|层|期|栋|幢|号|号楼|铺|位|厅|室|f)$/;
const COMPACT_GENERIC_AREA_WORDS = {
  地下: true,
  地上: true,
  主楼: true,
  副楼: true,
  裙楼: true,
  塔楼: true,
  新馆: true,
  老馆: true,
  旧馆: true,
  高区: true,
  低区: true,
  高层: true,
  低层: true,
  中庭: true,
  内街: true,
  外街: true,
  商场: true,
  购物中心: true,
  广场: true,
  中心: true,
  百货: true,
  商厦: true,
  大厦: true,
  商城: true,
  商业街: true,
  步行街: true,
};
const COMPACT_ORIGINAL_NAME_RE = /^(?:原(?:名|称)?|旧名|旧称|曾用名|曾用名称|前身|前名)\s*/;
const COMPACT_MALL_GENERIC_LATIN = {
  mall: true,
  live: true,
  shop: true,
  shopping: true,
  store: true,
  park: true,
  plaza: true,
  square: true,
  center: true,
  centre: true,
  outlet: true,
  building: true,
  tower: true,
  city: true,
  world: true,
  mega: true,
  plus: true,
  max: true,
  pro: true,
};
const COMPACT_MALL_WEAK_SEGMENT_RE = /(?:地块|期|号楼|号|栋|幢|座|区|馆|楼|层|铺|位|厅|室|商铺)$/;

function foldCompactText(value) {
  return aliases
    .toHalfWidth(value)
    .toLowerCase()
    .replace(/\s+/g, '');
}

function splitCompactPieces(value) {
  return String(value || '')
    .split(COMPACT_SPLIT_RE)
    .map((piece) => foldCompactText(piece))
    .filter(Boolean);
}

function compactEntityAllowed(key) {
  if (!key || key.length < 2) return false;
  if (key === 'lg') return true;
  if (/^[a-z0-9]+$/.test(key) && key.length < 4) return false;
  return true;
}

function removeCompactEntities(text, blockers) {
  let out = text;
  for (let i = 0; i < blockers.length; i++) {
    const key = blockers[i];
    if (!key || key.length < 2) continue;
    let from = 0;
    while (true) {
      const at = out.indexOf(key, from);
      if (at === -1) break;
      out = out.slice(0, at) + '|' + out.slice(at + key.length);
      from = at + 1;
    }
  }
  return out;
}

// 将店名拆成中文词与连续英文短语：连续英文词整体参与，避免 base/shop/guangzhou 等残词单独入表。
function compactNameParts(name) {
  const out = [];
  const segments = aliases.toHalfWidth(String(name || '')).toLowerCase().split(COMPACT_SEGMENT_RE);
  for (let s = 0; s < segments.length; s++) {
    const segment = segments[s].trim();
    if (!segment) continue;
    if (COMPACT_ASCII_PHRASE_RE.test(segment)) {
      const phrase = foldCompactText(segment);
      if (phrase) {
        out.push({ key: phrase, latin: true });
        const words = segment.split(/\s+/).filter(Boolean);
        if (words.length > 1 && words[0] === 'the') {
          const rest = words.slice(1).join('');
          if (rest) out.push({ key: rest, latin: true });
        }
      }
      continue;
    }
    const tokens = segment.split(/\s+/).filter(Boolean);
    let run = [];
    const flushRun = () => {
      if (!run.length) return;
      out.push({ key: run.join(''), latin: true });
      if (run.length > 1 && run[0] === 'the') {
        const rest = run.slice(1).join('');
        if (rest) out.push({ key: rest, latin: true });
      }
      run = [];
    };
    for (let t = 0; t < tokens.length; t++) {
      const folded = foldCompactText(tokens[t]);
      if (!folded) continue;
      if (COMPACT_ASCII_TOKEN_RE.test(folded)) {
        run.push(folded);
        continue;
      }
      flushRun();
      out.push({ key: folded, latin: false });
    }
    flushRun();
  }
  return out;
}

function compactMallAliasAllowed(key) {
  if (!compactEntityAllowed(key)) return false;
  if (COMPACT_GENERIC_AREA_RE.test(key)) return false;
  if (COMPACT_GENERIC_AREA_WORDS[key]) return false;
  return true;
}

function compactMallParenGroups(mall) {
  const text = String(mall || '');
  const groups = [];
  let depth = 0;
  let start = -1;
  for (let i = 0; i < text.length; i++) {
    const ch = text.charAt(i);
    if (ch === '（' || ch === '(') {
      if (depth === 0) start = i + 1;
      depth++;
    } else if (ch === '）' || ch === ')') {
      if (depth > 0) {
        depth--;
        if (depth === 0 && start !== -1) {
          groups.push(text.slice(start, i));
          start = -1;
        }
      }
    }
  }
  return groups;
}

function stripCompactNestedParens(text) {
  let out = String(text || '');
  let prev;
  do {
    prev = out;
    out = out.replace(/[（(][^（）()]*[）)]/g, '');
  } while (out !== prev);
  return out;
}

// 含数字的特征性商场名去掉“购物中心”后缀（如 湖滨88购物中心 → 湖滨88），纯数字或过短不取。
function compactMallSuffixAliases(key) {
  const suffix = '购物中心';
  if (!key || key.length <= suffix.length || !/\d/.test(key)) return [];
  if (key.slice(-suffix.length) !== suffix) return [];
  const core = key.slice(0, -suffix.length);
  if (!/[^0-9]/.test(core)) return [];
  return [core];
}

function compactKeysNested(keys, key) {
  for (let i = 0; i < keys.length; i++) {
    const other = keys[i];
    if (!other) continue;
    if (other.indexOf(key) !== -1 || key.indexOf(other) !== -1) return true;
  }
  return false;
}

function storeCompactVocabulary(store) {
  const seen = Object.create(null);
  const entries = [];
  function add(raw, group) {
    const key = foldCompactText(raw);
    if (!compactEntityAllowed(key) || seen[key]) return;
    seen[key] = true;
    entries.push({ key, group: group || 'name:' + key });
  }
  function addWithStoreSuffix(part, group) {
    if (!part || part.length < 2) return;
    add(part, group);
    if (part.length > 2 && part.slice(-1) === '店') add(part.slice(0, -1), group);
  }
  const cityKeys = [store.city_name, store.cityName, aliases.CITY_NAMES[store.city]];
  const blockers = [];
  const cityForms = [];
  for (let i = 0; i < cityKeys.length; i++) {
    const base = normalizeCityName(cityKeys[i]);
    if (!base) continue;
    const group = 'city:' + foldCompactText(base);
    const withSuffix = base + '市';
    add(base, group);
    add(withSuffix, group);
    const key = foldCompactText(base);
    const suffixKey = foldCompactText(withSuffix);
    if (key && cityForms.indexOf(key) === -1) cityForms.push(key);
    if (suffixKey && cityForms.indexOf(suffixKey) === -1) cityForms.push(suffixKey);
    if (key && blockers.indexOf(key) === -1) blockers.push(key);
    if (suffixKey && blockers.indexOf(suffixKey) === -1) blockers.push(suffixKey);
  }
  const mall = nonEmptyString(store.mall) ? store.mall : '';
  if (mall) {
    const baseMall = mall.replace(/[（(].*$/, '');
    const searchAliasGroups = mallGroups.searchMallAliasGroups(mall, store.city);
    const rawFoldedMall = foldCompactText(mall);
    const baseFoldedMall = baseMall ? foldCompactText(baseMall) : '';
    let mallGroup = 'mall:' + foldCompactText(mall);
    for (let gi = 0; gi < searchAliasGroups.length; gi++) {
      const foldedAliases = searchAliasGroups[gi].map(foldCompactText);
      if (foldedAliases.indexOf(rawFoldedMall) !== -1 || (baseFoldedMall && foldedAliases.indexOf(baseFoldedMall) !== -1)) {
        mallGroup = 'alias:' + gi + ':' + foldCompactText(mall);
        break;
      }
    }
    function addMallVariant(raw) {
      if (!raw) return;
      const key = foldCompactText(raw);
      add(raw, mallGroup);
      if (key && blockers.indexOf(key) === -1) blockers.push(key);
      for (let i = 0; i < cityForms.length; i++) {
        const city = cityForms[i];
        if (city && key.length > city.length + 1 && key.indexOf(city) === 0) {
          const core = key.slice(city.length);
          add(core, mallGroup);
          if (blockers.indexOf(core) === -1) blockers.push(core);
        }
      }
    }
    function addMallAlias(raw, group) {
      if (!raw) return;
      const target = group || mallGroup;
      const key = foldCompactText(raw);
      if (!key) return;
      if (compactMallAliasAllowed(key)) add(key, target);
      for (let i = 0; i < cityForms.length; i++) {
        const city = cityForms[i];
        if (city && key.length > city.length + 1 && key.indexOf(city) === 0) {
          const core = key.slice(city.length);
          if (compactMallAliasAllowed(core)) add(core, target);
        }
      }
      const stripped = compactMallSuffixAliases(key);
      for (let j = 0; j < stripped.length; j++) {
        if (compactMallAliasAllowed(stripped[j])) add(stripped[j], target);
      }
    }
    function addMallSegment(key, group) {
      if (!key || !compactMallAliasAllowed(key)) return;
      if (brandAliasToken(key)) return;
      if (/^[a-z0-9]+$/.test(key)) {
        if (COMPACT_MALL_GENERIC_LATIN[key]) return;
      } else if (!/[a-z0-9]/.test(key) && key.length < 3) {
        return;
      }
      if (COMPACT_MALL_WEAK_SEGMENT_RE.test(key)) return;
      add(key, group || 'mallseg:' + key);
    }
    function addMallSegments(raw, group) {
      const text = foldCompactText(raw);
      const runs = text.match(/[a-z0-9]+|[\u4e00-\u9fff]+/g) || [];
      for (let ri = 0; ri < runs.length; ri++) {
        const seg = runs[ri];
        if (cityForms.indexOf(seg) !== -1) continue;
        addMallSegment(seg, group);
        for (let ci2 = 0; ci2 < cityForms.length; ci2++) {
          const city2 = cityForms[ci2];
          if (!city2 || seg.length <= city2.length + 1) continue;
          let core2 = null;
          if (seg.indexOf(city2) === 0) core2 = seg.slice(city2.length);
          else if (seg.slice(-city2.length) === city2) core2 = seg.slice(0, -city2.length);
          if (core2) addMallSegment(core2, group);
        }
      }
    }
    addMallVariant(mall);
    if (baseMall && baseMall !== mall) addMallVariant(baseMall);
    addMallAlias(baseMall || mall);
    addMallSegments(baseMall || mall, mallGroup.indexOf('alias:') === 0 ? mallGroup : undefined);
    for (let ai = 0; ai < searchAliasGroups.length; ai++) {
      const aliasGroup = 'alias:' + ai + ':' + foldCompactText(mall);
      for (let aj = 0; aj < searchAliasGroups[ai].length; aj++) {
        addMallAlias(searchAliasGroups[ai][aj], aliasGroup);
        addMallSegments(searchAliasGroups[ai][aj], aliasGroup);
      }
    }
    const parenGroups = compactMallParenGroups(mall);
    for (let gi = 0; gi < parenGroups.length; gi++) {
      const entries = stripCompactNestedParens(parenGroups[gi]).split(/[，,]/);
      for (let ei = 0; ei < entries.length; ei++) {
        let entry = entries[ei].trim();
        if (!entry) continue;
        entry = entry.replace(COMPACT_ORIGINAL_NAME_RE, '');
        if (!entry) continue;
        addMallAlias(entry);
        addMallSegments(entry);
      }
    }
  }
  const name = nonEmptyString(store.name) ? store.name : '';
  const floorKey = foldCompactText(store.floor);
  if (floorKey === 'lg层' || floorKey === 'lg') add('lg', 'floor:lg');
  if (mall) {
    const aliasText = mallGroups.searchMallAliases(mall, store.city).join(' ');
    if (aliasText && name) {
      for (let g = 0; g < BRAND_NAME_GROUPS.length; g++) {
        const group = BRAND_NAME_GROUPS[g];
        if (!brandGroupHit(name, group) && !brandGroupHit(aliasText, group)) continue;
        for (let a = 0; a < group.length; a++) add(group[a], 'brand:' + g);
      }
    }
  }
  if (name) {
    for (let g = 0; g < BRAND_NAME_GROUPS.length; g++) {
      const group = BRAND_NAME_GROUPS[g];
      if (!brandGroupHit(name, group)) continue;
      for (let a = 0; a < group.length; a++) add(group[a], 'brand:' + g);
    }
  }
  blockers.sort((a, b) => b.length - a.length);
  if (name) {
    const latinPrefix = (foldCompactText(name).match(/^[a-z][a-z0-9]{3,}/) || [])[0];
    if (latinPrefix) add(latinPrefix, 'latinprefix:' + latinPrefix);
    const parts = compactNameParts(name);
    for (let i = 0; i < parts.length; i++) {
      const part = parts[i];
      if (!part.key || part.key.length < 2) continue;
      if (part.latin) {
        add(part.key, 'latin:' + part.key);
        continue;
      }
      const piece = part.key;
      const stripped = removeCompactEntities(piece, blockers);
      if (stripped === piece) {
        addWithStoreSuffix(piece, 'name:' + piece);
        continue;
      }
      const rest = splitCompactPieces(stripped);
      for (let j = 0; j < rest.length; j++) addWithStoreSuffix(rest[j], 'name:' + rest[j]);
    }
  }
  entries.sort((a, b) => b.key.length - a.key.length);
  return entries;
}

function compactCandidates(vocabulary, query) {
  const candidates = [];
  for (let i = 0; i < vocabulary.length; i++) {
    const entry = vocabulary[i];
    if (entry.key.length <= query.length && query.indexOf(entry.key) !== -1) candidates.push(entry);
  }
  return candidates;
}

function compactQueryMatchesStore(vocabulary, query) {
  const candidates = compactCandidates(vocabulary, query);
  if (!candidates.length) return false;
  const maxSegments = Math.floor(query.length / 2);
  const used = Object.create(null);
  const keys = [];
  let steps = 0;
  function dfs(pos, depth) {
    if (pos === query.length) return depth >= 2;
    if (depth >= maxSegments) return false;
    if (++steps > 1024) return false;
    for (let i = 0; i < candidates.length; i++) {
      const entry = candidates[i];
      if (used[entry.group] || query.indexOf(entry.key, pos) !== pos) continue;
      if (compactKeysNested(keys, entry.key)) continue;
      used[entry.group] = true;
      keys.push(entry.key);
      if (dfs(pos + entry.key.length, depth + 1)) return true;
      keys.pop();
      delete used[entry.group];
      if (steps > 1024) return false;
    }
    return false;
  }
  return dfs(0, 0);
}

function compactFallbackQuery(normalizedQuery, boxNums) {
  if (boxNums && boxNums.length > 0) return '';
  if (isBoxQuery(normalizedQuery)) return '';
  if (/[\u0000-\u001f\u007f]/.test(String(normalizedQuery || ''))) return '';
  const half = aliases.toHalfWidth(normalizedQuery);
  if (!half) return '';
  const key = foldCompactText(half);
  if (!compactEntityAllowed(key) || key.length > 80) return '';
  return key;
}

// 商场+楼层结构化解析：只读真实 floor 字段，口径与楼层展示排序一致；地址/铺位号不参与。
var STRUCT_FLOOR_CACHE = Object.create(null);
function structStripBrackets(text) {
  var out = '';
  var depth = 0;
  var s = String(text == null ? '' : text);
  for (var i = 0; i < s.length; i++) {
    var ch = s.charAt(i);
    if (ch === '（' || ch === '(' || ch === '【' || ch === '[') { depth++; out += ' '; }
    else if (ch === '）' || ch === ')' || ch === '】' || ch === ']') { if (depth > 0) depth--; out += ' '; }
    else out += depth > 0 ? ' ' : ch;
  }
  return out;
}
function structCnNumber(token) {
  var map = { '零': 0, '〇': 0, '一': 1, '二': 2, '两': 2, '三': 3, '四': 4, '五': 5, '六': 6, '七': 7, '八': 8, '九': 9, '十': 10 };
  if (/^\d+$/.test(token)) return Number(token);
  if (token === '十') return 10;
  if (token.length === 1 && Object.prototype.hasOwnProperty.call(map, token)) return map[token];
  if (token.length === 2 && token.charAt(0) === '十' && Object.prototype.hasOwnProperty.call(map, token.charAt(1))) return 10 + map[token.charAt(1)];
  return NaN;
}
function structParseFloorPart(rawPart) {
  var p = String(rawPart == null ? '' : rawPart).trim().toUpperCase();
  if (!p) return [];
  if (/^待确认/.test(p)) return [];
  p = p.replace(/^(?:(?:[东南西北中]|[A-Z]\d+)区)\s*/, '').trim();
  var m;
  if (/^地下商业街$/.test(p)) return ['地下商业街'];
  if (/^B层$/.test(p) || /^BF$/.test(p)) return ['BF'];
  if (/^A层$/.test(p)) return ['A层'];
  if (/^GF$/.test(p) || /^G层$/.test(p) || /^G$/.test(p)) return ['G'];
  if (/^UG(?:F|层)?$/.test(p)) return ['UG'];
  if ((m = p.match(/^LG(\d*)(?:F|层)?$/))) return [m[1] ? 'LG' + Number(m[1]) : 'LG'];
  if ((m = p.match(/^(?:B|负|地下)\s*([0-9]+|[零〇一二两三四五六七八九十]+)\s*(?:F|层|楼)?$/))) {
    var bn = structCnNumber(m[1]);
    if (isFinite(bn) && bn > 0) return ['B' + bn];
  }
  if ((m = p.match(/^L\s*(\d+)\s*(?:F|层|楼)?$/))) return ['F' + Number(m[1])];
  if ((m = p.match(/^(\d+)\s*(?:F|层|楼)$/))) return ['F' + Number(m[1])];
  if ((m = p.match(/^第?([零〇一二两三四五六七八九十]+)\s*(?:层|楼)$/))) {
    var cn = structCnNumber(m[1]);
    if (isFinite(cn) && cn > 0) return ['F' + cn];
  }
  if ((m = p.match(/^([0-9]+|[零〇一二两三四五六七八九十]+)\s*楼$/))) {
    var cn2 = structCnNumber(m[1]);
    if (isFinite(cn2) && cn2 > 0) return ['F' + cn2];
  }
  return [];
}
function structStoreFloors(raw) {
  var cacheKey = String(raw == null ? '' : raw);
  if (Object.prototype.hasOwnProperty.call(STRUCT_FLOOR_CACHE, cacheKey)) return STRUCT_FLOOR_CACHE[cacheKey];
  var cleaned = structStripBrackets(cacheKey).toUpperCase();
  var out = [];
  if (cleaned.trim()) {
    var parts = cleaned.split(/[；;、，,]/);
    for (var i = 0; i < parts.length; i++) {
      var part = parts[i].trim();
      if (!part) continue;
      var parsed = structParseFloorPart(part);
      for (var j = 0; j < parsed.length; j++) {
        if (out.indexOf(parsed[j]) === -1) out.push(parsed[j]);
      }
    }
  }
  out.sort();
  STRUCT_FLOOR_CACHE[cacheKey] = out;
  return out;
}

function structFold(value) {
  return aliases.toHalfWidth(value)
    .replace(/³/g, '3')
    .toLowerCase()
    .replace(/\s+/g, '')
    .replace(/（/g, '(')
    .replace(/）/g, ')')
    .replace(/【/g, '[')
    .replace(/】/g, ']');
}

var STRUCT_FLOOR_ALIAS_PAIRS = (function () {
  var pairs = [];
  function add(alias, key) { pairs.push([alias, key]); }
  add('地下商业街', '地下商业街');
  add('a层', 'A层');
  add('b层', 'BF');
  add('bf层', 'BF');
  add('bf', 'BF');
  add('g层', 'G');
  add('gf', 'G');
  add('g', 'G');
  add('ug层', 'UG');
  add('ugf', 'UG');
  add('ug', 'UG');
  add('lg层', 'LG');
  add('lgf', 'LG');
  add('lg', 'LG');
  add('lg1层', 'LG1');
  add('lg1f', 'LG1');
  add('lg1', 'LG1');
  add('lg2层', 'LG2');
  add('lg2f', 'LG2');
  add('lg2', 'LG2');
  var cn = ['零', '一', '二', '三', '四', '五', '六', '七', '八', '九', '十'];
  for (var n = 1; n <= 10; n++) {
    var cnNum = n === 10 ? '十' : cn[n];
    var ns = String(n);
    add('第' + ns + '层', 'F' + n);
    add('第' + cnNum + '层', 'F' + n);
    add('l' + ns + '层', 'F' + n);
    add('l' + ns + 'f', 'F' + n);
    add('l' + ns, 'F' + n);
    add(ns + 'f', 'F' + n);
    add('f' + ns, 'F' + n);
    add(ns + '层', 'F' + n);
    add(cnNum + '层', 'F' + n);
    add(cnNum + '楼', 'F' + n);
    add(ns + '楼', 'F' + n);
    add('b' + ns + '层', 'B' + n);
    add('b' + ns + 'f', 'B' + n);
    add('b' + ns + '楼', 'B' + n);
    add('b' + ns, 'B' + n);
    add('负' + ns + '层', 'B' + n);
    add('负' + ns + '楼', 'B' + n);
    add('负' + cnNum + '层', 'B' + n);
    add('负' + cnNum + '楼', 'B' + n);
    add('地下' + ns + '层', 'B' + n);
    add('地下' + cnNum + '层', 'B' + n);
  }
  pairs.sort(function (a, b) { return b[0].length - a[0].length; });
  return pairs;
})();

function structQueryFloorPrefix(rest) {
  var text = String(rest || '');
  if (!text) return null;
  text = text.replace(/^(?:[东南西北中]区)/, '');
  if (!text) return null;
  for (var i = 0; i < STRUCT_FLOOR_ALIAS_PAIRS.length; i++) {
    var alias = STRUCT_FLOOR_ALIAS_PAIRS[i][0];
    if (text.indexOf(alias) !== 0) continue;
    var next = text.charAt(alias.length);
    if (next && /[0-9]/.test(next)) continue;
    if (next && /[a-z]/.test(next) && /[a-z]$/.test(alias) && !/^(?:\d+|[bl]\d+)f$/.test(alias)) continue;
    return { key: STRUCT_FLOOR_ALIAS_PAIRS[i][1], rest: text.slice(alias.length) };
  }
  return null;
}

function structLeadingCityInfo(folded) {
  var ids = Object.keys(aliases.CITY_NAMES);
  var best = null;
  for (var i = 0; i < ids.length; i++) {
    var name = aliases.toHalfWidth(aliases.CITY_NAMES[ids[i]]).toLowerCase();
    var variants = [name, name + '市'];
    for (var j = 0; j < variants.length; j++) {
      var label = variants[j];
      if (!label || folded.indexOf(label) !== 0) continue;
      if (!best || label.length > best.label.length) best = { cityId: ids[i], label: label };
    }
  }
  return best;
}

function structBuildMallRegistry(stores) {
  var rawEntries = [];
  var rawSeen = Object.create(null);
  var aliasMap = Object.create(null);
  var searchAliasMap = Object.create(null);
  function addAlias(key, target) {
    if (!key || key.length < 2) return;
    if (!aliasMap[key]) aliasMap[key] = [];
    var list = aliasMap[key];
    for (var i = 0; i < list.length; i++) {
      if (list[i].city === target.city && list[i].groupMall === target.groupMall) return;
    }
    list.push(target);
  }
  function addSearchAlias(key, target) {
    if (!key || key.length < 2) return;
    if (!searchAliasMap[key]) searchAliasMap[key] = [];
    var list = searchAliasMap[key];
    for (var i = 0; i < list.length; i++) {
      if (list[i].city === target.city && list[i].groupMall === target.groupMall) return;
    }
    list.push(target);
  }
  for (var s = 0; s < stores.length; s++) {
    var store = stores[s];
    if (!isPlainObject(store)) continue;
    var mall = typeof store.mall === 'string' ? store.mall.trim() : '';
    if (!mall) continue;
    var city = String(store.city || '');
    var groupMall = mallGroups.groupMallName(mall, city);
    var target = { city: city, groupMall: groupMall };
    var rawKey = structFold(mall);
    if (!rawKey) continue;
    if (!rawSeen[rawKey]) {
      rawSeen[rawKey] = true;
      rawEntries.push({ key: rawKey, city: city, groupMall: groupMall });
    }
    var aliasList = mallGroups.searchMallAliases(mall, city);
    for (var a = 0; a < aliasList.length; a++) addAlias(structFold(aliasList[a]), target);
    var compactAliasList = mallGroups.searchMallCompactAliases(mall, city);
    for (var ca = 0; ca < compactAliasList.length; ca++) addSearchAlias(structFold(compactAliasList[ca]), target);
    var parenAt = mall.search(/[（(]/);
    if (parenAt > 0) {
      var baseRaw = mall.slice(0, parenAt).trim();
      var baseKey = structFold(baseRaw);
      addAlias(baseKey, target);
      var cityName = aliases.toHalfWidth(aliases.CITY_NAMES[city] || '').toLowerCase();
      if (cityName && baseKey.indexOf(cityName) === 0) {
        var restBase = baseKey.slice(cityName.length).replace(/^市/, '');
        addAlias(restBase, target);
      }
      var insideMatch = mall.match(/[（(]([^（）()]+)[）)]/);
      if (insideMatch) {
        var insideKey = structFold(insideMatch[1]);
        if (insideKey.length >= 4) addAlias(insideKey, target);
      }
    }
  }
  rawEntries.sort(function (a, b) { return b.key.length - a.key.length; });
  var aliasEntries = [];
  var aliasKeys = Object.keys(aliasMap);
  for (var k = 0; k < aliasKeys.length; k++) {
    aliasEntries.push({ key: aliasKeys[k], targets: aliasMap[aliasKeys[k]] });
  }
  aliasEntries.sort(function (a, b) { return b.key.length - a.key.length; });
  var searchAliasEntries = [];
  var searchAliasKeys = Object.keys(searchAliasMap);
  for (var sk = 0; sk < searchAliasKeys.length; sk++) {
    searchAliasEntries.push({ key: searchAliasKeys[sk], targets: searchAliasMap[searchAliasKeys[sk]] });
  }
  searchAliasEntries.sort(function (a, b) { return b.key.length - a.key.length; });
  return { rawEntries: rawEntries, aliasEntries: aliasEntries, searchAliasEntries: searchAliasEntries };
}

function structPickTargets(targets, prefixCity) {
  var filtered = [];
  var seen = Object.create(null);
  for (var i = 0; i < targets.length; i++) {
    if (prefixCity && targets[i].city !== prefixCity) continue;
    var key = targets[i].city + '|' + targets[i].groupMall;
    if (seen[key]) continue;
    seen[key] = true;
    filtered.push(targets[i]);
  }
  return filtered;
}

function structFindMallMatch(registry, fullFold, strippedFold, spaced, prefixCity) {
  var best = null;
  var r;
  for (r = 0; r < registry.rawEntries.length; r++) {
    var rawFull = registry.rawEntries[r];
    if (fullFold.indexOf(rawFull.key) !== 0) continue;
    if (best && best.key.length >= rawFull.key.length) continue;
    best = {
      key: rawFull.key,
      targets: [{ city: rawFull.city, groupMall: rawFull.groupMall }],
      rest: fullFold.slice(rawFull.key.length)
    };
  }
  if (best) return best;
  if (strippedFold && strippedFold !== fullFold) {
    for (r = 0; r < registry.rawEntries.length; r++) {
      var rawStripped = registry.rawEntries[r];
      if (strippedFold.indexOf(rawStripped.key) !== 0) continue;
      if (prefixCity && rawStripped.city !== prefixCity) continue;
      if (best && best.key.length >= rawStripped.key.length) continue;
      best = {
        key: rawStripped.key,
        targets: [{ city: rawStripped.city, groupMall: rawStripped.groupMall }],
        rest: strippedFold.slice(rawStripped.key.length)
      };
    }
  }
  if (best) return best;
  // 既有城市前缀/无空格的别名连写楼层负例保持不命中；
  // 仅显式允许连写楼层的搜索别名（如西安 IDS创世岛1楼、小寨银泰百货1F）放行。
  if (spaced || prefixCity) {
    if (!spaced && prefixCity) {
      var compactCandidates = [fullFold];
      if (strippedFold && strippedFold !== fullFold) compactCandidates.push(strippedFold);
      for (var cc = 0; cc < compactCandidates.length; cc++) {
        var compactText = compactCandidates[cc];
        for (var cs = 0; cs < registry.searchAliasEntries.length; cs++) {
          var compactEntry = registry.searchAliasEntries[cs];
          if (compactText.indexOf(compactEntry.key) !== 0) continue;
          if (best && best.key.length >= compactEntry.key.length) continue;
          var compactTargets = structPickTargets(compactEntry.targets, prefixCity);
          if (!compactTargets.length) continue;
          best = { key: compactEntry.key, targets: compactTargets, rest: compactText.slice(compactEntry.key.length) };
        }
      }
      return best || null;
    }
    var candidates = [{ text: fullFold, pref: false }];
    if (strippedFold && strippedFold !== fullFold) candidates.push({ text: strippedFold, pref: true });
    for (var c2 = 0; c2 < candidates.length; c2++) {
      var text2 = candidates[c2].text;
      for (var a = 0; a < registry.aliasEntries.length; a++) {
        var entry = registry.aliasEntries[a];
        if (text2.indexOf(entry.key) !== 0) continue;
        if (best && best.key.length >= entry.key.length) continue;
        var targets = structPickTargets(entry.targets, prefixCity);
        if (!targets.length) continue;
        best = { key: entry.key, targets: targets, rest: text2.slice(entry.key.length) };
      }
    }
    if (best) return best;
    return null;
  }
  // 无城市前缀、无空格的别名连写仅限显式允许连写楼层的搜索别名组，
  // 原始商场名及旧别名省略城市/空格的连写负例保持不命中。
  for (var sa = 0; sa < registry.searchAliasEntries.length; sa++) {
    var sEntry = registry.searchAliasEntries[sa];
    if (fullFold.indexOf(sEntry.key) !== 0) continue;
    var sTargets = structPickTargets(sEntry.targets, '');
    if (!sTargets.length) continue;
    best = { key: sEntry.key, targets: sTargets, rest: fullFold.slice(sEntry.key.length) };
    break;
  }
  return best || null;
}

function structSplitAnnotationRemainder(restFold, store) {
  var text = String(restFold || '');
  var floorFold = structFold(store && store.floor);
  if (!floorFold) return null;
  var floorParens = [];
  var re = /\(([^()]+)\)/g;
  var m;
  while ((m = re.exec(floorFold))) {
    if (m[1]) floorParens.push(m[1]);
  }
  var out = '';
  var i = 0;
  var found = false;
  while (i < text.length) {
    var open = text.indexOf('(', i);
    if (open === -1) { out += text.slice(i); break; }
    out += text.slice(i, open);
    var close = text.indexOf(')', open + 1);
    if (close === -1) return null;
    var inner = text.slice(open + 1, close);
    if (inner.length < 2) return null;
    var matched = false;
    for (var p = 0; p < floorParens.length; p++) {
      if (floorParens[p] === inner) { matched = true; break; }
    }
    if (!matched) return null;
    found = true;
    i = close + 1;
  }
  if (!found) return null;
  return { rest: out };
}

function structRemainderMatches(restFold, store) {
  if (!restFold) return true;
  var rest = String(restFold);
  if (rest.length < 2) return false;
  var nameFold = structFold(store && store.name);
  if (!nameFold) return false;
  if (nameFold === rest || nameFold.indexOf(rest) !== -1) return true;
  for (var g = 0; g < BRAND_NAME_GROUPS.length; g++) {
    var group = BRAND_NAME_GROUPS[g];
    var restIsAlias = false;
    for (var i = 0; i < group.length; i++) {
      if (foldBrandText(group[i]) === rest) { restIsAlias = true; break; }
    }
    if (restIsAlias && brandGroupHit(store.name, group)) return true;
  }
  if (rest.indexOf('(') !== -1 || rest.indexOf(')') !== -1) {
    var split = structSplitAnnotationRemainder(rest, store);
    if (!split) return false;
    if (!split.rest) return true;
    if (split.rest.length < 2) return false;
    if (nameFold === split.rest || nameFold.indexOf(split.rest) !== -1) return true;
    for (var g2 = 0; g2 < BRAND_NAME_GROUPS.length; g2++) {
      var group2 = BRAND_NAME_GROUPS[g2];
      var restIsAlias2 = false;
      for (var j = 0; j < group2.length; j++) {
        if (foldBrandText(group2[j]) === split.rest) { restIsAlias2 = true; break; }
      }
      if (restIsAlias2 && brandGroupHit(store.name, group2)) return true;
    }
  }
  return false;
}

function structMallFloorSearch(base, normalizedQuery) {
  var original = String(normalizedQuery == null ? '' : normalizedQuery);
  var spaced = /\s/.test(original);
  var fullFold = structFold(original);
  if (!fullFold) return null;
  var prefixInfo = structLeadingCityInfo(fullFold);
  var prefixCity = prefixInfo ? prefixInfo.cityId : '';
  var strippedFold = prefixInfo ? fullFold.slice(prefixInfo.label.length) : '';
  var registry = structBuildMallRegistry(base);
  var match = structFindMallMatch(registry, fullFold, strippedFold, spaced, prefixCity);
  if (!match) return null;
  var floorInfo = structQueryFloorPrefix(match.rest);
  if (!floorInfo) return null;
  var remainder = floorInfo.rest;
  var out = [];
  for (var i = 0; i < base.length; i++) {
    var store = base[i];
    if (!isPlainObject(store)) continue;
    var targetOk = false;
    for (var ti = 0; ti < match.targets.length; ti++) {
      var tg = match.targets[ti];
      if (String(store.city || '') !== tg.city) continue;
      if (mallGroups.groupMallName(store.mall, tg.city) === tg.groupMall) { targetOk = true; break; }
    }
    if (!targetOk) continue;
    var floors = structStoreFloors(store.floor);
    if (floors.indexOf(floorInfo.key) === -1) continue;
    if (remainder && !structRemainderMatches(remainder, store)) continue;
    out.push(store);
  }
  return out;
}

function isBrandCityOnlyQuery(rawNorm) {
  var tokens = String(rawNorm || '').split(/\s+/).filter(Boolean);
  if (tokens.length < 2) return false;
  var brands = brandAliasFoldedList();
  var multiBrands = brandMultiWordFoldedList();
  var cities = brandCityNames();
  var cityIndex = -1;
  var cityCount = 0;
  for (var i = 0; i < tokens.length; i++) {
    if (cities.indexOf(tokens[i]) !== -1) {
      cityIndex = i;
      cityCount++;
    }
  }
  if (cityCount !== 1) return false;
  var rest = '';
  for (var j = 0; j < tokens.length; j++) {
    if (j !== cityIndex) rest += tokens[j];
  }
  if (!rest) return false;
  return brands.indexOf(rest) !== -1 || multiBrands.indexOf(rest) !== -1;
}

function fullNameLiteralSearch(base, normalizedQuery, brandCityQuery) {
  var rawNorm = aliases.toHalfWidth(normalizedQuery).toLowerCase().trim().split(/\s+/).filter(Boolean).join(' ');
  if (brandCityQuery !== rawNorm) return null;
  if (isBrandCityOnlyQuery(rawNorm)) return null;
  var folded = structFold(normalizedQuery);
  if (!folded) return null;
  var hits = [];
  var i;
  for (i = 0; i < base.length; i++) {
    var store = base[i];
    if (isPlainObject(store) && structFold(store.name) === folded) hits.push(store);
  }
  if (hits.length) return hits;
  var cityInfo = structLeadingCityInfo(folded);
  if (!cityInfo) return null;
  var rest = folded.slice(cityInfo.label.length);
  if (!rest) return null;
  for (i = 0; i < base.length; i++) {
    var s2 = base[i];
    if (!isPlainObject(s2)) continue;
    if (String(s2.city || '') !== cityInfo.cityId) continue;
    if (structFold(s2.name) === rest) hits.push(s2);
  }
  return hits.length ? hits : null;
}

// 城市+品牌规范化（与网页端 normalizeBrandCityQuery 口径一致），仅用于全名直查判定。
function brandAliasFoldedList() {
  const out = [];
  for (const group of BRAND_NAME_GROUPS) {
    for (const raw of group) {
      const folded = foldBrandText(raw);
      if (folded && out.indexOf(folded) === -1) out.push(folded);
    }
  }
  return out;
}

function brandMultiWordFoldedList() {
  const out = [];
  for (const group of BRAND_NAME_GROUPS) {
    for (const raw of group) {
      const alias = aliases.toHalfWidth(raw).trim();
      if (!/\s/.test(alias)) continue;
      const folded = foldBrandText(alias);
      if (folded && out.indexOf(folded) === -1) out.push(folded);
    }
  }
  return out;
}

function brandCityNames() {
  const out = [];
  for (const id of Object.keys(aliases.CITY_NAMES)) {
    const name = aliases.toHalfWidth(aliases.CITY_NAMES[id]).toLowerCase();
    if (!name) continue;
    if (out.indexOf(name) === -1) out.push(name);
    if (name.charAt(name.length - 1) !== '市' && out.indexOf(name + '市') === -1) out.push(name + '市');
  }
  out.sort((a, b) => b.length - a.length);
  return out;
}

function brandPhraseFrom(rest, tokens, nextIndex, brands, multiBrands) {
  let folded = foldBrandText(rest);
  if (brands.indexOf(folded) !== -1) return { brand: folded, consumed: 1 };
  let combined = rest;
  for (let n = 1; n <= 2 && nextIndex + n - 1 < tokens.length; n++) {
    combined += tokens[nextIndex + n - 1];
    folded = foldBrandText(combined);
    if (multiBrands.indexOf(folded) !== -1) return { brand: folded, consumed: 1 + n };
  }
  return null;
}

function normalizeBrandCityQuery(value) {
  const raw = aliases.toHalfWidth(value).toLowerCase();
  const tokens = raw.split(/\s+/).filter(Boolean);
  if (!tokens.length) return value;
  const brands = brandAliasFoldedList();
  const multiBrands = brandMultiWordFoldedList();
  const cities = brandCityNames();
  const out = [];
  let i = 0;
  while (i < tokens.length) {
    const tok = tokens[i];
    let matched = false;
    for (let c = 0; c < cities.length && !matched; c++) {
      const city = cities[c];
      if (tok.length > city.length && tok.indexOf(city) === 0) {
        const phrase = brandPhraseFrom(tok.slice(city.length), tokens, i + 1, brands, multiBrands);
        if (phrase) {
          out.push(city);
          out.push(phrase.brand);
          i += phrase.consumed;
          matched = true;
        }
      }
    }
    if (matched) continue;
    for (let k = 1; k <= 3 && i + k <= tokens.length && !matched; k++) {
      const last = tokens[i + k - 1];
      for (let c2 = 0; c2 < cities.length && !matched; c2++) {
        const city2 = cities[c2];
        if (last.length > city2.length && last.slice(last.length - city2.length) === city2) {
          const prefixOfLast = last.slice(0, last.length - city2.length);
          let combined = '';
          for (let t = 0; t < k - 1; t++) combined += tokens[i + t];
          combined += prefixOfLast;
          const folded = foldBrandText(combined);
          const valid = k === 1 ? brands.indexOf(folded) !== -1 : multiBrands.indexOf(folded) !== -1;
          if (valid) {
            out.push(folded);
            out.push(city2);
            i += k;
            matched = true;
          }
        }
      }
    }
    if (matched) continue;
    for (let k2 = 1; k2 <= 3 && i + k2 <= tokens.length && !matched; k2++) {
      let combined2 = '';
      for (let t2 = 0; t2 < k2; t2++) combined2 += tokens[i + t2];
      const folded2 = foldBrandText(combined2);
      const valid2 = k2 === 1 ? brands.indexOf(folded2) !== -1 : multiBrands.indexOf(folded2) !== -1;
      if (valid2) {
        out.push(folded2);
        i += k2;
        matched = true;
      }
    }
    if (matched) continue;
    out.push(tok);
    i += 1;
  }
  return out.join(' ');
}

// 返回原门店对象数组（保持传入顺序）；组合检索在门店索引无结果时回查盒号目录商品名。
function searchStores(stores, boxes, observations, query) {
  const source = Array.isArray(stores) ? stores : [];
  const normalizedQuery = stripBoxCodePrefix(query);
  const rawTokens = splitTokens(normalizedQuery);
  if (rawTokens.length === 0) return source;
  const obsList = Array.isArray(observations) ? observations : [];
  const catalogBoxes = Array.isArray(boxes) ? boxes : [];
  const lookup = buildCityLookup(source);
  const parsed = parseStoreQuery(normalizedQuery, lookup);
  const cityIds = parsed.cityIds;
  const arkInfo = aliases.arkQueryInfo(normalizedQuery);
  // 干员/角色词与拼音简称只用于盒号目录，不把路名/拼音子串当门店命中；
  // 完整街道路名（如“陈翔公路”）不是干员词，仍按原路名匹配。
  if (aliases.isOperatorQuery(normalizedQuery)) return [];
  const matchQuery = parsed.matchQuery;
  const tokens = parsed.tokens;
  const base = source.filter((store) => {
    if (!isPlainObject(store)) return false;
    if (isStaleRelocationStore(store)) return false;
    if (cityIds.length > 0 && !cityIds.every((id) => id === String(store.city || ''))) return false;
    if (arkInfo && !hasArknightsEvidence(store, obsList)) return false;
    return true;
  });
  if (tokens.length === 0) return base;
  const brandCityQuery = normalizeBrandCityQuery(normalizedQuery);
  const literalFullName = fullNameLiteralSearch(base, normalizedQuery, brandCityQuery);
  if (literalFullName) return literalFullName;
  const structuredMallFloor = structMallFloorSearch(base, normalizedQuery);
  if (structuredMallFloor) return structuredMallFloor;
  const indexed = [];
  for (const store of base) {
    const ids = effectiveStoreBoxIds(store, obsList);
    indexed.push({ store, ids, index: storeIndex(store, ids, hasArknightsEvidence(store, obsList)) });
  }
  const storeMatchOpts = { skipOperators: true, skipArkGroups: true };
  const boxNums = tokens
    .map((token) => boxTokenInfo(token))
    .filter(Boolean)
    .map((info) => info.num);
  if (boxNums.length > 0) {
    const exact = indexed
      .filter((item) => boxNums.every((n) => item.index.boxNumbers.indexOf(n) !== -1))
      .filter((item) => matchIndex(item.index, matchQuery, storeMatchOpts));
    if (exact.length > 0) return exact.map((item) => item.store);
  }
  const loose = indexed
    .filter((item) => matchIndex(item.index, matchQuery, storeMatchOpts))
    .map((item) => item.store);
  const compactKey = compactFallbackQuery(normalizedQuery, boxNums);
  if (compactKey) {
    const compactIds = Object.create(null);
    let compactCount = 0;
    for (let i = 0; i < indexed.length; i++) {
      const store = indexed[i].store;
      if (compactQueryMatchesStore(storeCompactVocabulary(store), compactKey)) {
        compactIds[store.id] = true;
        compactCount++;
      }
    }
    if (compactCount > 0) {
      const hitIds = Object.create(null);
      loose.forEach((store) => {
        hitIds[store.id] = true;
      });
      for (const id of Object.keys(compactIds)) hitIds[id] = true;
      const merged = indexed
        .filter((item) => hitIds[item.store.id])
        .map((item) => item.store);
      if (merged.length > 0) return merged;
    }
  }
  if (loose.length > 0) return loose;
  if (!catalogBoxes.length) return loose;
  const matchedBoxes = catalogBoxes.filter(
    (box) =>
      isPlainObject(box) &&
      safeId(box.id) &&
      matchIndex(boxCatalogIndex(box), matchQuery, { includeOperators: true, exactOperators: true, skipArkGroups: true })
  );
  if (!matchedBoxes.length) return loose;
  // 泛词（如“干员”“角色”）命中全部盒号时不派生为全部门店，避免无意义门店结果。
  if (matchedBoxes.length === catalogBoxes.length) return loose;
  const boxIds = Object.create(null);
  matchedBoxes.forEach((box) => {
    boxIds[box.id] = true;
  });
  return indexed
    .filter((item) => item.ids.some((id) => boxIds[id]))
    .map((item) => item.store);
}

function isBoxQuery(query) {
  const normalized = stripBoxCodePrefix(query);
  const tokens = splitTokens(normalized);
  if (!tokens.length) return false;
  return tokens.some((token) => Boolean(boxTokenInfo(token)));
}

function searchBoxes(boxes, query) {
  const list = Array.isArray(boxes)
    ? boxes.filter((box) => isPlainObject(box) && safeId(box.id))
    : [];
  const normalized = stripBoxCodePrefix(query);
  if (splitTokens(normalized).length === 0) return list;
  return list.filter((box) =>
    matchIndex(boxCatalogIndex(box), normalized, { includeOperators: true, exactOperators: true, skipArkGroups: true })
  );
}

// 门店结果里的唯一盒号上下文：与门店检索一样忽略完整独立城市词，仅当盒号目录恰好命中 1 个盒号时返回该盒号。
function singleBoxForQuery(boxes, query) {
  const normalized = stripCityTokens(stripBoxCodePrefix(query));
  if (splitTokens(normalized).length === 0) return null;
  const matched = searchBoxes(boxes, normalized);
  return matched.length === 1 ? matched[0] : null;
}

module.exports = {
  isBrandAnnouncement,
  relocation,
  isLegacyObservation,
  isStaleRelocationStore,
  branchObservations,
  latestBoxObservedAt,
  hasArknightsEvidence,
  storeEvidenceText,
  arkQueryInfo: aliases.arkQueryInfo,
  isOperatorQuery: aliases.isOperatorQuery,
  queryCityIds: (query) => parseStoreQuery(stripBoxCodePrefix(query), buildCityLookup([])).cityIds,
  matchCityToken: aliases.matchCityToken,
  searchStores,
  searchBoxes,
  singleBoxForQuery,
  isBoxQuery,
};
