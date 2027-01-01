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

function groupMallName(mall, city) {
  const raw = typeof mall === 'string' ? mall.trim() : '';
  if (!raw) return raw;
  const cid = typeof city === 'string' ? city.trim() : '';
  if (!cid || !Object.prototype.hasOwnProperty.call(MALL_GROUPS, cid)) return raw;
  const map = MALL_GROUPS[cid];
  if (Object.prototype.hasOwnProperty.call(map, raw)) return map[raw];
  return raw;
}

module.exports = {
  groupMallName: groupMallName,
};
