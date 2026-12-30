// 受控记录范围与搜索：品牌公告、迁址、旧址目击判定，以及门店/盒号/商品名组合检索。
// 纯 CommonJS、无 I/O、无全局状态；判定只使用下方受控元数据，不从备注等自由文本推断。
const aliases = require('./search-aliases.js');
const { normalize } = require('./search.js');
const { PRODUCT_LABELS, LEVEL_LABELS } = require('./constants.js');

const SAFE_ID_RE = /^[a-z0-9][a-z0-9-]{2,80}$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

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

function buildIndex(parts, boxNumbers) {
  const raw = parts.filter((x) => x !== undefined && x !== null && x !== '').join(' ');
  const norm = normalize(raw);
  const expanded = aliases.aliasExpand(raw).map(normalize).filter(Boolean);
  return {
    raw,
    norm,
    extended: [norm, ...expanded].join('|'),
    pinyin: aliases.pinyinFull(raw),
    initials: aliases.pinyinInitials(raw),
    numbers: numericTokens(raw),
    boxNumbers: Array.from(new Set(boxNumbers || [])),
  };
}

function matchToken(index, token, joined) {
  const qNorm = normalize(token);
  if (!qNorm) return true;
  if (joined) return index.extended.indexOf(qNorm) !== -1;
  const expanded = aliases.aliasExpand(token).map(normalize).filter(Boolean);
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
    if (index.extended.indexOf(candidates[i]) !== -1) return true;
  }
  const isAsciiWord = /^[a-z0-9]+$/.test(qNorm);
  if (isAsciiWord && /[a-z]/.test(qNorm)) {
    const py = aliases.pinyinFull(token).replace(/\s+/g, '');
    if (py && index.pinyin.indexOf(py) !== -1) return true;
    if (qNorm.length >= 2 && index.initials.indexOf(qNorm) !== -1) return true;
  }
  return false;
}

function matchIndex(index, query) {
  const tokens = splitTokens(query);
  if (tokens.length === 0) return true;
  if (tokens.every((token) => matchToken(index, token, false))) return true;
  if (tokens.some((token) => boxTokenInfo(token))) return false;
  return tokens.length > 1 && matchToken(index, tokens.join(''), true);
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

function storeIndex(store, storeBoxIds) {
  const boxVariants = [];
  storeBoxIds.forEach((id) => boxVariants.push(...aliases.boxIdVariants(id)));
  const types = Array.isArray(store.product_types) ? store.product_types : [];
  const level = LEVEL_LABELS[store.arknights_level];
  const rel = relocation(store);
  const relocationParts = rel ? rel.oldNames : [];
  return buildIndex(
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
      .concat([
        store.arknights_level && store.arknights_level !== 'none' ? level || '' : '',
        store.arknights_level && store.arknights_level !== 'none' ? '明日方舟 方舟 舟游 干员 角色' : '',
      ]),
    boxNumbersOfIds(storeBoxIds)
  );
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
  return buildIndex(parts, Array.from(new Set(nums)));
}

// 仅去掉“盒号”引导前缀（紧接数字或空格/全半角冒号+数字），不改原查询值。
function stripBoxCodePrefix(query) {
  return String(query).replace(/^\s*盒号(?:\s*[:：]\s*|\s*)(?=[0-9０-９])/, '');
}

// 返回原门店对象数组（保持传入顺序）；组合检索在门店索引无结果时回查盒号目录商品名。
function searchStores(stores, boxes, observations, query) {
  const source = Array.isArray(stores) ? stores : [];
  const normalizedQuery = stripBoxCodePrefix(query);
  const tokens = splitTokens(normalizedQuery);
  if (tokens.length === 0) return source;
  const obsList = Array.isArray(observations) ? observations : [];
  const catalogBoxes = Array.isArray(boxes) ? boxes : [];
  const indexed = [];
  for (const store of source) {
    if (!isPlainObject(store)) continue;
    if (isStaleRelocationStore(store)) continue;
    const ids = effectiveStoreBoxIds(store, obsList);
    indexed.push({ store, ids, index: storeIndex(store, ids) });
  }
  const boxNums = tokens
    .map((token) => boxTokenInfo(token))
    .filter(Boolean)
    .map((info) => info.num);
  if (boxNums.length > 0) {
    const exact = indexed
      .filter((item) => boxNums.every((n) => item.index.boxNumbers.indexOf(n) !== -1))
      .filter((item) => matchIndex(item.index, normalizedQuery));
    if (exact.length > 0) return exact.map((item) => item.store);
  }
  const loose = indexed
    .filter((item) => matchIndex(item.index, normalizedQuery))
    .map((item) => item.store);
  if (loose.length > 0) return loose;
  if (!catalogBoxes.length) return loose;
  const matchedBoxes = catalogBoxes.filter(
    (box) => isPlainObject(box) && safeId(box.id) && matchIndex(boxCatalogIndex(box), normalizedQuery)
  );
  if (!matchedBoxes.length) return loose;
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
  return list.filter((box) => matchIndex(boxCatalogIndex(box), normalized));
}

module.exports = {
  isBrandAnnouncement,
  relocation,
  isLegacyObservation,
  isStaleRelocationStore,
  branchObservations,
  searchStores,
  searchBoxes,
  isBoxQuery,
};
