import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

export const PATHS = {
  root: ROOT,
  data: path.join(ROOT, 'data'),
  stores: path.join(ROOT, 'data/stores'),
  observations: path.join(ROOT, 'data/observations'),
  boxes: path.join(ROOT, 'data/catalog/boxes'),
  manifest: path.join(ROOT, 'data/manifest/manifest.json'),
  schemas: path.join(ROOT, 'schemas'),
  dist: path.join(ROOT, 'dist'),
  reviewData: path.join(ROOT, 'review/data'),
  miniprogramData: path.join(ROOT, 'miniprogram/data'),
  docs: path.join(ROOT, 'docs'),
};

export const CITY_NAMES = {
  shanghai: '上海',
};

export const CITY_PREFIX = {
  shanghai: 'sh',
};

export const CITY_BOUNDS = {
  // 上海市大致范围，用于拦截明显写错城市或坐标系的记录。
  shanghai: { minLat: 30.6, maxLat: 31.9, minLng: 120.8, maxLng: 122.2 },
};

export const CITY_CENTERS = {
  shanghai: { lat: 31.2304, lng: 121.4737 },
};

export const PRODUCT_TYPE_LABELS = {
  pass: '通行证/通行认证',
  official_goods: '官方周边',
  blind_box: '盲抽/盲盒',
  second_hand: '中古',
  other: '其他',
};

export const ARKNIGHTS_LEVEL_LABELS = {
  main: '主营方舟谷',
  many: '方舟谷较多',
  some: '有方舟谷',
  formerly: '曾经有售',
  none: '目前无方舟谷',
  unknown: '方舟相关度待核实',
};

export const VERIFICATION_LABELS = {
  'community-reported': '社区反馈（单来源）',
  corroborated: '社区反馈（多来源）',
  reviewed: '已核实',
  published: '已发布',
  dormant: '历史信息（长期无更新）',
  disputed: '存在争议',
};

export const STORE_STATUS_LABELS = {
  open: '营业中',
  closed: '已闭店',
  moved: '已搬迁',
  unknown: '状态待确认',
};

export const SOURCE_TYPE_LABELS = {
  news_article: '新闻/媒体报道',
  web_note: '公开笔记/攻略',
  official_account: '官方账号/商品页',
  official_site: '官方网站',
  map: '地图/地点页',
  player_report: '玩家实拍/投稿',
  maintainer: '维护者整理',
  other: '其他公开来源',
};

export const BOX_STATUS_LABELS = {
  on_sale: '在售/已上架',
  preorder: '预售',
  reprint: '再贩',
  announced: '已公布',
  discontinued: '已下架/停售',
  unknown: '状态待确认',
};

// 只有多来源印证、已核实、已发布或历史降级的数据进入正式地图。
// 单来源 community-reported 与争议 disputed 只进入社区协作台。
export const VISIBLE_VERIFICATIONS = new Set([
  'corroborated',
  'reviewed',
  'published',
  'dormant',
]);

export const STALE_STORE_DAYS = 90;
export const OBSERVATION_FRESHNESS_DAYS = {
  recent: 1,
  recentIntel: 7,
  confirmBeforeVisit: 30,
};

export const LABEL_DEFS = [
  { name: 'status/community-reported', color: 'ededed', description: '社区已提交，等待补充或确认' },
  { name: 'status/ready', color: '0e8a16', description: '自动检查通过，可顺手确认' },
  { name: 'status/corroborated', color: '1d76db', description: '有独立信息相互印证' },
  { name: 'status/reviewed', color: '5319e7', description: '有协作者自愿核实（添加后自动入库）' },
  { name: 'status/published', color: '006b75', description: '已入库发布' },
  { name: 'status/dormant', color: 'fbca04', description: '长期无新信息，自动降级' },
  { name: 'status/disputed', color: 'b60205', description: '信息存在争议，暂停争议字段展示' },
  { name: 'type/new-store', color: 'c2e0c6', description: '新增门店' },
  { name: 'type/update', color: 'bfd4f2', description: '门店信息修正' },
  { name: 'type/observation', color: 'd4c5f9', description: '商品/盒号目击记录' },
  { name: 'type/closure', color: 'f9d0c4', description: '闭店反馈' },
  { name: 'type/move', color: 'fef2c0', description: '搬迁反馈' },
  { name: 'type/catalog', color: 'e6e6fa', description: '盒号目录修正' },
  { name: 'city/shanghai', color: '0052cc', description: '上海' },
  { name: 'city/other', color: 'cccccc', description: '其他城市' },
  { name: 'risk/duplicate', color: 'd93f0b', description: '疑似重复门店' },
  { name: 'risk/source-missing', color: 'd93f0b', description: '缺少公开来源' },
  { name: 'risk/geo-mismatch', color: 'd93f0b', description: '地址与坐标可能不一致' },
  { name: 'risk/conflict', color: 'd93f0b', description: '与已有资料冲突' },
  { name: 'risk/high-impact', color: 'd93f0b', description: '闭店/搬迁等影响较大的修改' },
  { name: 'risk/spam', color: 'd93f0b', description: '疑似垃圾/隐私/无效信息' },
  { name: 'help/need-source', color: 'fef2c0', description: '缺一条公开来源' },
  { name: 'help/need-location', color: 'fef2c0', description: '缺地址或坐标' },
  { name: 'help/need-confirmation', color: 'fef2c0', description: '需要有人顺手确认' },
  { name: 'help/duplicate-check', color: 'fef2c0', description: '需要判断是否重复' },
  { name: 'help/freshness-check', color: 'fef2c0', description: '信息可能过期，需要更新' },
  { name: 'effort/one-minute', color: 'c5def5', description: '一分钟可完成' },
  { name: 'effort/local-knowledge', color: 'c5def5', description: '需要本地/到店知识' },
  { name: 'effort/discussion', color: 'c5def5', description: '需要讨论' },
  { name: 'source/miniprogram', color: 'e99695', description: '来自微信小程序投稿' },
  { name: 'source/github', color: 'e99695', description: '来自 GitHub Issue Form' },
  { name: 'source/maintainer', color: 'e99695', description: '维护者整理/导入' },
];
