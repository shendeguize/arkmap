const { PRODUCT_LABELS, LEVEL_LABELS } = require('./constants.js');
const aliases = require('./search-aliases.js');

function normalize(value) {
  return aliases
    .toHalfWidth(value)
    .toLowerCase()
    .replace(/\s+/g, '')
    .replace(/[（）()【】\[\]「」『』·•,，.。_\-/\\|:：;；'"“”‘’、]/g, '');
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
  return [...new Set(out)];
}

// 从查询词识别盒号意图（52 / 52.0 / 第52弹 / 通行认证第52弹 / box-pass-52）。
function boxTokenInfo(token) {
  const text = aliases.toHalfWidth(token).toLowerCase().replace(/\s+/g, '');
  if (!text) return null;
  let m = text.match(/^(?:第?(\d{1,3})(?:\.0)?(?:弹|期|卷)?|box-?pass-?(\d{1,3}))$/);
  if (m) {
    const num = m[1] || m[2];
    return { num, pureNumeric: /^\d{1,3}$/.test(text) };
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

// 构造检索索引：归一文本 + 别名展开 + 全拼/首字母（仅用于纯字母查询）。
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
    boxNumbers: [...new Set(boxNumbers || [])],
  };
}

function matchToken(index, token, joined) {
  const qNorm = normalize(token);
  if (!qNorm) return true;
  // 拼接整体匹配仅做字面包含，不做别名/拼音展开，避免多词查询被单个别名放宽。
  if (joined) return index.extended.indexOf(qNorm) !== -1;
  const expanded = aliases.aliasExpand(token).map(normalize).filter(Boolean);
  const candidates = [qNorm, ...expanded].filter(Boolean);
  const boxInfo = boxTokenInfo(token);
  if (boxInfo) {
    const exactBox = index.boxNumbers.indexOf(boxInfo.num) !== -1;
    // 纯数字：优先精确盒号；无盒号时按完整数字词匹配地址/楼层，禁止子串误命中（如 2 命中 52）。
    if (boxInfo.pureNumeric) {
      if (exactBox) return true;
      return index.numbers.indexOf(boxInfo.num) !== -1;
    }
    // 带盒号语义（弹/期/卷/.0/box-pass/通行认证+数字）时必须精确命中盒号。
    if (!exactBox) return false;
    if (/[一-鿿]/.test(token)) {
      return candidates.some((c) => /[一-鿿]/.test(c) && index.extended.indexOf(c) !== -1);
    }
    return true;
  }
  for (const c of candidates) {
    if (index.extended.indexOf(c) !== -1) return true;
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
  if (tokens.every((token) => matchToken(index, token))) return true;
  // 多词查询额外尝试拼接整体匹配（如“百联 ZX”），含数字词时不拼接，避免 52 0 变成 520。
  if (tokens.some((token) => boxTokenInfo(token))) return false;
  return tokens.length > 1 && matchToken(index, tokens.join(''), true);
}

function boxNumbersOfStore(store) {
  return (store.box_ids || [])
    .map((id) => {
      const m = String(id).match(/(\d+)$/);
      return m ? m[1] : '';
    })
    .filter(Boolean);
}

function boxNumbersOfBox(box) {
  const out = [];
  const fromNo = String(box.box_no || '').match(/\d+/);
  if (fromNo) out.push(fromNo[0]);
  const fromId = String(box.id || '').match(/(\d+)$/);
  if (fromId) out.push(fromId[1]);
  return out;
}

function storeIndex(store) {
  const boxVariants = [];
  for (const id of store.box_ids || []) boxVariants.push(...aliases.boxIdVariants(id));
  const level = LEVEL_LABELS[store.arknights_level];
  return buildIndex(
    [
      store.name,
      store.mall,
      ...aliases.districtAliases(store.mall, store.address),
      store.floor,
      store.address,
      PRODUCT_LABELS[store.product_types?.[0]] || '',
      ...(store.product_types || []).map((p) => PRODUCT_LABELS[p] || p),
      ...(store.product_types || []).includes('pass') ? ['通行证'] : [],
      ...(store.box_ids || []),
      ...boxVariants,
      store.arknights_level && store.arknights_level !== 'none' ? level : '',
      store.arknights_level && store.arknights_level !== 'none' ? '明日方舟 方舟 舟游 干员 角色' : '',
    ],
    boxNumbersOfStore(store)
  );
}

function boxIndex(box) {
  const operators = box.operators || [];
  return buildIndex(
    [
      box.box_no,
      box.name,
      box.series,
      box.product_type === 'pass' ? '通行证' : '',
      ...operators,
      '干员 角色',
      ...aliases.boxIdVariants(box.id),
    ],
    boxNumbersOfBox(box)
  );
}

function searchStores(stores, query) {
  const tokens = splitTokens(query);
  if (tokens.length === 0) return stores;
  const indexed = stores.map((store) => ({ store, index: storeIndex(store) }));
  // 精确盒号优先：查询含盒号意图且命中门店盒号时，只返回这些门店；否则回退地址/名称搜索。
  const boxNums = tokens
    .map((token) => boxTokenInfo(token))
    .filter(Boolean)
    .map((info) => info.num);
  if (boxNums.length > 0) {
    const exact = indexed
      .filter(({ index }) => boxNums.every((n) => index.boxNumbers.indexOf(n) !== -1))
      .filter(({ index }) => matchIndex(index, query));
    if (exact.length > 0) return exact.map((item) => item.store);
  }
  return indexed.filter(({ index }) => matchIndex(index, query)).map((item) => item.store);
}

function searchBoxes(boxes, query) {
  if (splitTokens(query).length === 0) return boxes;
  return boxes.filter((box) => matchIndex(boxIndex(box), query));
}

function storesForBox(cityPkg, boxId) {
  const ids = new Set();
  for (const store of cityPkg.stores || []) {
    if ((store.box_ids || []).includes(boxId)) ids.add(store.id);
  }
  for (const obs of cityPkg.observations || []) {
    if ((obs.box_ids || []).includes(boxId)) ids.add(obs.store_id);
  }
  return (cityPkg.stores || []).filter((s) => ids.has(s.id));
}

module.exports = { normalize, searchStores, searchBoxes, storesForBox };
