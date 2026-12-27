const LEVEL_LABELS = {
  main: '主营方舟谷',
  many: '方舟谷较多',
  some: '有方舟谷',
  formerly: '曾经有售',
  none: '目前无方舟谷',
  unknown: '方舟相关度待核实',
};

const VERIFY_LABELS = {
  'community-reported': '社区反馈（单来源）',
  corroborated: '社区反馈（多来源）',
  reviewed: '已核实',
  published: '已发布',
  dormant: '历史信息',
  disputed: '存在争议',
};

const PRODUCT_LABELS = {
  pass: '通行证/通行认证',
  official_goods: '官方周边',
  blind_box: '盲抽/盲盒',
  second_hand: '中古',
  other: '其他',
};

const STATUS_LABELS = {
  open: '营业中',
  closed: '已闭店',
  moved: '已搬迁',
  unknown: '状态待确认',
};

// 盒号状态描述商品本身是否发售，不暗示门店有货
const BOX_STATUS_LABELS = {
  on_sale: '已发售',
  preorder: '预售',
  reprint: '再贩',
  announced: '已公布',
  discontinued: '已下架/停售',
  unknown: '状态待确认',
};

const FRESHNESS_LABELS = {
  recent: '24 小时内',
  'recent-intel': '7 天内',
  'confirm-before-visit': '8～30 天，建议先确认',
  historical: '超过 30 天，历史信息',
};

const SOURCE_TYPE_LABELS = {
  news_article: '新闻/媒体报道',
  web_note: '公开笔记/攻略',
  official_account: '官方账号/商品页',
  official_site: '官方网站',
  map: '地图/地点页',
  player_report: '玩家实拍/投稿',
  maintainer: '维护者整理',
  other: '其他公开来源',
};

const ARKNIGHTS_LEVEL_OPTIONS = [
  { value: 'some', label: '有方舟谷' },
  { value: 'many', label: '方舟谷较多' },
  { value: 'main', label: '主营方舟谷' },
  { value: 'formerly', label: '曾经有售' },
  { value: 'none', label: '目前无方舟谷' },
  { value: 'unknown', label: '方舟相关度待核实' },
];

const PRODUCT_TYPE_OPTIONS = [
  { value: 'pass', label: '通行证/通行认证' },
  { value: 'official_goods', label: '官方周边' },
  { value: 'blind_box', label: '盲抽/盲盒' },
  { value: 'second_hand', label: '中古' },
  { value: 'other', label: '其他' },
];

const SOURCE_TYPE_OPTIONS = [
  { value: 'web_note', label: '小红书笔记/攻略' },
  { value: 'news_article', label: '新闻/公众号' },
  { value: 'official_account', label: '官方账号/商品页' },
  { value: 'player_report', label: '玩家实拍/投稿' },
  { value: 'other', label: '其他公开来源' },
];

module.exports = {
  LEVEL_LABELS,
  VERIFY_LABELS,
  PRODUCT_LABELS,
  STATUS_LABELS,
  BOX_STATUS_LABELS,
  FRESHNESS_LABELS,
  SOURCE_TYPE_LABELS,
  ARKNIGHTS_LEVEL_OPTIONS,
  PRODUCT_TYPE_OPTIONS,
  SOURCE_TYPE_OPTIONS,
};
