'use strict';

// 仅按「城市 + 完整原始商场名」精确白名单合并展示分组；
// 不做模糊匹配、距离合并或跨城匹配，原始门店数据与搜索索引保持不变。
const MALL_GROUPS = {
  wuhan: {
    '武汉X118（潮流盒子）': '武汉X118（潮流盒子）',
    '潮流盒子武汉X118': '武汉X118（潮流盒子）',
  },
  shenzhen: {
    '大中华国际交易广场': '大中华国际交易广场',
    'BitCity次元小镇（大中华国际交易广场）': '大中华国际交易广场',
    '大中华国际交易广场 BitCity 次元小镇': '大中华国际交易广场',
    '深圳前海壹方城': '深圳前海壹方城',
    '深圳壹方城': '深圳前海壹方城',
    '前海壹方城': '深圳前海壹方城',
  },
  beijing: {
    '王府井喜悦': '王府井喜悦购物中心',
    '王府井喜悦购物中心': '王府井喜悦购物中心',
    '北京荟聚购物中心': '北京荟聚购物中心',
    '北京荟聚中心': '北京荟聚购物中心',
  },
  shanghai: {
    '上海龙之梦购物中心（龙之梦城市生活中心）': '上海龙之梦购物中心（龙之梦城市生活中心）',
    '龙之梦城市生活中心（上海龙之梦购物中心）': '上海龙之梦购物中心（龙之梦城市生活中心）',
  },
  suzhou: {
    '苏州中心星悦汇': '苏州中心星悦汇',
    '星悦汇': '苏州中心星悦汇',
    '星悦汇购物中心': '苏州中心星悦汇',
  },
  changsha: {
    '长沙IFS（国金中心）': '长沙IFS（国金中心）',
    '长沙IFS国金中心': '长沙IFS（国金中心）',
  },
};

function canonicalMallName(mall, city) {
  const raw = typeof mall === 'string' ? mall.trim() : '';
  if (!raw) return '';
  return groupMallName(raw, city) || raw;
}

// 仅返回同城、同一规范商场、除自身外的可见门店；不按坐标、分区或跨城合并。
function sameMallCompanions(store, stores, city) {
  const cid = typeof city === 'string' ? city.trim() : '';
  if (!cid || !store || typeof store !== 'object') return [];
  if (typeof store.id !== 'string' || !store.id) return [];
  if (store.city && store.city !== cid) return [];
  const canonical = canonicalMallName(store.mall, cid);
  if (!canonical) return [];
  const list = Array.isArray(stores) ? stores : [];
  const seen = Object.create(null);
  const out = [];
  for (let i = 0; i < list.length; i++) {
    const candidate = list[i];
    if (!candidate || typeof candidate !== 'object') continue;
    if (typeof candidate.id !== 'string' || !candidate.id) continue;
    if (candidate.id === store.id || seen[candidate.id]) continue;
    if (candidate.city && candidate.city !== cid) continue;
    if (candidate.status === 'closed') continue;
    if (canonicalMallName(candidate.mall, cid) !== canonical) continue;
    seen[candidate.id] = true;
    out.push(candidate);
  }
  return out;
}

function groupMallName(mall, city) {
  const raw = typeof mall === 'string' ? mall.trim() : '';
  if (!raw) return raw;
  const cid = typeof city === 'string' ? city.trim() : '';
  if (!cid || !Object.prototype.hasOwnProperty.call(MALL_GROUPS, cid)) return raw;
  const map = MALL_GROUPS[cid];
  if (Object.prototype.hasOwnProperty.call(map, raw)) return map[raw];
  return raw;
}

// 搜索用商场别名组：按「城市 + 门店原始 mall 标签」精确匹配，仅同组门店共享别名；
// 每组内的别名互为同一实体（不可重复叠加），不同组之间可组合；BitCity/次元小镇只挂在自身 mall 上。
const MALL_SEARCH_ALIAS_GROUPS = {
  wuhan: [
    {
      malls: ['武汉X118（潮流盒子）', '潮流盒子武汉X118'],
      aliases: ['武汉X118', 'X118', '潮流盒子', '武汉潮流盒子'],
    },
  ],
  shenzhen: [
    {
      malls: ['深圳前海壹方城', '深圳壹方城', '前海壹方城'],
      aliases: ['深圳前海壹方城', '前海壹方城', '深圳壹方城', '壹方城'],
    },
    {
      malls: ['大中华国际交易广场', 'BitCity次元小镇（大中华国际交易广场）', '大中华国际交易广场 BitCity 次元小镇'],
      aliases: ['大中华国际交易广场'],
    },
    {
      malls: ['BitCity次元小镇（大中华国际交易广场）', '大中华国际交易广场 BitCity 次元小镇'],
      aliases: ['BitCity', '次元小镇', 'BitCity次元小镇'],
    },
  ],
  beijing: [
    {
      malls: ['王府井喜悦', '王府井喜悦购物中心'],
      aliases: ['王府井喜悦', '王府井喜悦购物中心'],
    },
    {
      malls: ['北京荟聚购物中心', '北京荟聚中心'],
      aliases: ['北京荟聚购物中心', '北京荟聚中心', '荟聚购物中心', '荟聚中心'],
    },
  ],
  shanghai: [
    {
      malls: ['上海龙之梦购物中心（龙之梦城市生活中心）', '龙之梦城市生活中心（上海龙之梦购物中心）'],
      aliases: ['上海龙之梦购物中心', '龙之梦城市生活中心', '龙之梦购物中心'],
    },
    {
      malls: ['静安大悦城（北座）'],
      aliases: ['静安大悦城（北座）', '静安大悦城北座', '上海静安北座', '静安北座', '静安大悦城'],
      compactFloor: true,
    },
    {
      malls: ['静安大悦城（南座）'],
      aliases: ['静安大悦城（南座）', '静安大悦城南座', '上海静安南座', '静安南座', '静安大悦城'],
      compactFloor: true,
    },
  ],
  suzhou: [
    {
      malls: ['苏州中心星悦汇', '星悦汇', '星悦汇购物中心'],
      aliases: ['苏州中心星悦汇', '星悦汇', '星悦汇购物中心'],
    },
  ],
  changsha: [
    {
      malls: ['长沙IFS（国金中心）', '长沙IFS国金中心'],
      aliases: ['长沙IFS', '长沙IFS国金中心', '国金中心'],
    },
  ],
  hangzhou: [
    {
      malls: ['湖滨银泰in77 B区'],
      aliases: ['in77B区', '湖滨银泰in77B区'],
    },
    {
      malls: ['湖滨银泰in77 C1区'],
      aliases: ['in77C1区', '湖滨银泰in77C1区'],
    },
    {
      malls: ['湖滨银泰in77 C2区'],
      aliases: ['in77C2区', '湖滨银泰in77C2区', 'in77 C2', 'in77 C2区', 'in77C2'],
    },
  ],
  chengdu: [
    {
      malls: ['天府红购物中心'],
      aliases: ['天府红', '天府红购物中心', '成都天府红'],
      compactFloor: true,
    },
  ],
  xian: [
    {
      malls: ['小寨银泰百货（银泰城）'],
      aliases: ['IDS创世岛', '创世岛', '小寨银泰', '小寨银泰城', '小寨银泰百货'],
      compactFloor: true,
    },
  ],
};

function searchMallAliasGroups(mall, city) {
  const raw = typeof mall === 'string' ? mall.trim() : '';
  if (!raw) return [];
  const cid = typeof city === 'string' ? city.trim() : '';
  if (!cid || !Object.prototype.hasOwnProperty.call(MALL_SEARCH_ALIAS_GROUPS, cid)) return [];
  const groups = MALL_SEARCH_ALIAS_GROUPS[cid];
  const out = [];
  for (let i = 0; i < groups.length; i++) {
    if (groups[i].malls.indexOf(raw) === -1) continue;
    if (groups[i].aliases.length) out.push(groups[i].aliases.slice());
  }
  return out;
}

function searchMallAliases(mall, city) {
  const groups = searchMallAliasGroups(mall, city);
  const out = [];
  for (let i = 0; i < groups.length; i++) {
    for (let j = 0; j < groups[i].length; j++) {
      if (out.indexOf(groups[i][j]) === -1) out.push(groups[i][j]);
    }
  }
  return out;
}

function searchMallCompactAliases(mall, city) {
  const raw = typeof mall === 'string' ? mall.trim() : '';
  if (!raw) return [];
  const cid = typeof city === 'string' ? city.trim() : '';
  if (!cid || !Object.prototype.hasOwnProperty.call(MALL_SEARCH_ALIAS_GROUPS, cid)) return [];
  const groups = MALL_SEARCH_ALIAS_GROUPS[cid];
  const out = [];
  for (let i = 0; i < groups.length; i++) {
    if (!groups[i].compactFloor || groups[i].malls.indexOf(raw) === -1) continue;
    for (let j = 0; j < groups[i].aliases.length; j++) {
      if (out.indexOf(groups[i].aliases[j]) === -1) out.push(groups[i].aliases[j]);
    }
  }
  return out;
}

module.exports = {
  canonicalMallName: canonicalMallName,
  sameMallCompanions: sameMallCompanions,
  groupMallName: groupMallName,
  searchMallAliases: searchMallAliases,
  searchMallAliasGroups: searchMallAliasGroups,
  searchMallCompactAliases: searchMallCompactAliases,
};
