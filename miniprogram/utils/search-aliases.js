// 搜索别名、全半角归一与拼音辅助。保持纯 CommonJS，兼容微信小程序基础库。

// 常用汉字拼音表（覆盖数据中的店名/商场/地址/盒号/干员及常见搜索词），无依赖。
const PINYIN = {
  三: 'san', 月: 'yue', 兽: 'shou', 百: 'bai', 联: 'lian', 创: 'chuang', 趣: 'qu',
  场: 'chang', 店: 'dian', 上: 'shang', 海: 'hai', 市: 'shi', 黄: 'huang', 浦: 'pu',
  区: 'qu', 南: 'nan', 京: 'jing', 东: 'dong', 路: 'lu', 号: 'hao', 通: 'tong',
  行: 'xing', 证: 'zheng', 认: 'ren', 官: 'guan', 方: 'fang', 周: 'zhou', 边: 'bian',
  盲: 'mang', 抽: 'chou', 盒: 'he', 模: 'mo', 玩: 'wan', 熊: 'xiong', 其: 'qi',
  他: 'ta', 猫: 'mao', 受: 'shou', 屋: 'wu', 萌: 'meng', 果: 'guo', 酱: 'jiang',
  万: 'wan', 代: 'dai', 魂: 'hun', 潮: 'chao', 星: 'xing', 球: 'qiu', 新: 'xin',
  世: 'shi', 界: 'jie', 城: 'cheng', 西: 'xi', 肆: 'si', 街: 'jie', 主: 'zhu',
  题: 'ti', 餐: 'can', 厅: 'ting', 墟: 'xu', 弥: 'mi', 谷: 'gu', 乐: 'le',
  漫: 'man', 二: 'er', 次: 'ci', 番: 'fan', 领: 'ling', 汇: 'hui', 中: 'zhong',
  古: 'gu', 魔: 'mo', 伊: 'yi', 岛: 'dao', 光: 'guang', 荣: 'rong', 特: 'te',
  库: 'ku', 摩: 'mo', 心: 'xin', 卡: 'ka', 普: 'pu', 空: 'kong', 静: 'jing',
  安: 'an', 大: 'da', 悦: 'yue', 北: 'bei', 座: 'zuo', 藏: 'cang', 樱: 'ying',
  书: 'shu', 多: 'duo', 八: 'ba', 吉: 'ji', 徐: 'xu', 肇: 'zhao', 嘉: 'jia',
  浜: 'bang', 胶: 'jiao', 布: 'bu', 五: 'wu', 角: 'jiao', 达: 'da', 广: 'guang',
  待: 'dai', 确: 'que', 杨: 'yang', 邯: 'han', 郸: 'dan', 学: 'xue', 具: 'ju',
  体: 'ti', 门: 'men', 牌: 'pai', 迪: 'di', 美: 'mei', 陀: 'tuo', 金: 'jin',
  沙: 'sha', 江: 'jiang', 明: 'ming', 日: 'ri', 舟: 'zhou', 亚: 'ya', 克: 'ke',
  力: 'li', 挂: 'gua', 件: 'jian', 再: 'zai', 贩: 'fan', 塔: 'ta', 露: 'lu',
  拉: 'la', 陈: 'chen', 兰: 'lan', 德: 'de', 子: 'zi', 干: 'gan', 员: 'yuan',
  色: 'se', 手: 'shou', 狗: 'gou', 姐: 'jie', 系: 'xi', 列: 'lie', 第: 'di',
  弹: 'dan', 期: 'qi', 卷: 'juan', 动: 'dong', 元: 'yuan', 办: 'ban', 型: 'xing',
  人: 'ren', 物: 'wu', 复: 'fu', 刻: 'ke', 返: 'fan', 版: 'ban', 蛋: 'dan',
  着: 'zhe', 游: 'you', 萨: 'sa', 斯: 'si', 群: 'qun', 档: 'dang', 罗: 'luo',
  阿: 'a', 米: 'mi', 娅: 'ya', 凯: 'kai', 尔: 'er', 希: 'xi', 银: 'yin', 灰: 'hui',
  能: 'neng', 天: 'tian', 使: 'shi', 塞: 'sai', 雷: 'lei', 白: 'bai', 艾: 'ai',
  雅: 'ya', 法: 'fa', 煌: 'huang', 山: 'shan', 棘: 'ji', 刺: 'ci', 风: 'feng',
  笛: 'di', 温: 'wen', 蒂: 'di', 傀: 'kui', 影: 'ying', 莫: 'mo', 提: 'ti',
  马: 'ma', 泥: 'ni', 岩: 'yan', 俄: 'e', 柏: 'bai', 黑: 'hei', 键: 'jian',
  龙: 'long', 羊: 'yang', 送: 'song', 葬: 'zang', 临: 'lin', 瑕: 'xia', 令: 'ling',
  年: 'nian', 夕: 'xi', 重: 'zhong', 岳: 'yue', 炼: 'lian', 澄: 'cheng', 闪: 'shan',
  焰: 'yan', 苇: 'wei', 草: 'cao', 仇: 'chou', 丰: 'feng', 锏: 'jian', 左: 'zuo',
  黍: 'shu', 余: 'yu', 佩: 'pei', 逻: 'luo', 各: 'ge', 维: 'wei', 娜: 'na',
  什: 'shi', 戴: 'dai', 托: 'tuo', 菲: 'fei', 梅: 'mei', 莱: 'lai', 妮: 'ni',
  死: 'si', 芒: 'mang', 赫: 'he', 烛: 'zhu', 遥: 'yao', 丝: 'si', 仁: 'ren',
  图: 'tu', 耶: 'ye', 望: 'wang', 荒: 'huang', 芜: 'wu', 圣: 'sheng', 约: 'yue',
  啊: 'a', 周: 'zhou', 末: 'mo', 的: 'de', 了: 'le', 在: 'zai', 有: 'you',
};

// 别名组：组内任意词命中时，查询与数据两侧都可展开到整组。
const ALIAS_GROUPS = [
  ['通行证', '通行认证', '通行认证盲盒', '通行证盲盒'],
  ['谷子', '谷', '谷店', '谷子店', '周边', '动漫周边', '二次元周边', '官方周边', '官谷', 'goods', '商品'],
  ['谷店', '周边店', '动漫店', '二次元店', '模型店', '手办店', '潮玩', '潮玩店'],
  ['明日方舟', '方舟', '舟游', 'arknights', 'ark', '明日方舟周边'],
  ['角色', '干员', '人物', '角色名', '干员名', 'operators'],
  ['盲盒', '盲抽', '抽盒', '盒蛋', '盲盒挂件'],
  ['中古', '二手', '二手中古', '古着', 'second hand', 'secondhand'],
  ['再贩', '复刻', '返场', '再版', 'reprint'],
  ['亚克力', 'acrylic', '亚克力挂件', '挂件'],
];

// 干员/角色词本身只命中盒号目录（不命中门店）；门店仅在店名/地址完整出现时才命中。
const OPERATOR_ALIAS_GROUPS = [
  ['拉普兰德', '拉狗', '拉普', 'lapulande', 'lpld'],
  ['塔露拉', '塔姐', 'taluola'],
  ['陈', '陈sir', '陈晖洁', 'chen'],
];

// 明确方舟词（中英文别名与组合词）。门店需有明确方舟相关度或真实分店级记录才命中。
const ARKNIGHTS_TERMS = [
  '明日方舟', '方舟', '舟游', 'arknights', 'ark', 'mrfz', '明日方舟周边', '明日方舟 谷子', '明日方舟谷子',
];

// 与 data/cities.json 规范 city id 对应（名称不含“市”，匹配时允许尾部“市”）；仅用于完整独立词。
const CITY_NAMES = {
  shanghai: '上海',
  beijing: '北京',
  shenzhen: '深圳',
  guangzhou: '广州',
  chengdu: '成都',
  hangzhou: '杭州',
  nanjing: '南京',
  wuhan: '武汉',
  chongqing: '重庆',
  xian: '西安',
  suzhou: '苏州',
  tianjin: '天津',
  changsha: '长沙',
  zhengzhou: '郑州',
  qingdao: '青岛',
  jinan: '济南',
  shenyang: '沈阳',
  xiamen: '厦门',
  fuzhou: '福州',
  kunming: '昆明',
};

// 判断查询是否明确包含方舟词（中英文别名与组合词，如“明日方舟 谷子”“上海 方舟”“方舟 三月兽”）。
// 按完整词/完整中文词匹配：英文 ark 不做 park/mark 子串，中文“方舟子”等不算。
// 返回 { term: 命中词 } 或 null。
function arkQueryInfo(query) {
  const text = toHalfWidth(query).toLowerCase().trim();
  if (!text) return null;
  const tokens = text.split(/\s+/).filter(Boolean);
  const asciiTerms = ARKNIGHTS_TERMS.filter((t) => /^[a-z0-9]+$/.test(t));
  for (const raw of asciiTerms) {
    if (tokens.indexOf(raw) !== -1) return { term: raw };
  }
  const isBox = (token) => /^(?:第?\d{1,3}(?:\.\d+)?(?:弹|期|卷)?|box-?pass-?\d{1,3}|盒号)$/.test(token);
  const restTokens = tokens
    .filter((token) => !matchCityToken(token) && !isBox(token))
    .map((token) => token.replace(/(?:第?\d{1,3}(?:\.\d+)?(?:弹|期|卷)?|box-?pass-?\d{1,3})$/, ''))
    .filter(Boolean);
  const cjkTerms = ARKNIGHTS_TERMS.filter((t) => /[一-鿿]/.test(t)).map((t) => ({
    term: toHalfWidth(t).toLowerCase().replace(/\s+/g, ''),
  }));
  const compact = restTokens.join('');
  if (compact) {
    for (const item of cjkTerms) {
      if (compact === item.term) return { term: item.term };
    }
    for (const item of cjkTerms) {
      if (restTokens.indexOf(item.term) !== -1) return { term: item.term };
    }
  }
  return null;
}

// 识别完整独立城市词：返回 { cityId } 或 null；“南京东路”“北京路”等完整街道不算城市词。
function matchCityToken(token) {
  const text = toHalfWidth(token).toLowerCase().replace(/市$/, '');
  if (!text) return null;
  for (const id of Object.keys(CITY_NAMES)) {
    if (CITY_NAMES[id].toLowerCase() === text) return { cityId: id };
  }
  return null;
}

// 返回查询中出现的完整独立城市词（city id 列表，保持出现顺序去重）。
function queryCityIds(query) {
  const tokens = toHalfWidth(query).toLowerCase().split(/\s+/).filter(Boolean);
  const out = [];
  for (const token of tokens) {
    const matched = matchCityToken(token);
    if (matched && out.indexOf(matched.cityId) === -1) out.push(matched.cityId);
  }
  return out;
}

// 干员/角色查询（含拼音/简称）：仅用于盒号目录，不匹配门店；完整街道路名不受影响。
function isOperatorQuery(query) {
  const compact = toHalfWidth(query).toLowerCase().replace(/\s+/g, '');
  if (!compact) return false;
  for (const group of OPERATOR_ALIAS_GROUPS) {
    for (const raw of group) {
      if (toHalfWidth(raw).toLowerCase().replace(/\s+/g, '') === compact) return true;
    }
  }
  return false;
}

const BOX_SERIES_ALIASES = {
  通行认证: ['通行证', '通行认证', '通行证盲盒', '通行认证盲盒'],
};

// 商圈别名：仅按门店 mall/address 识别完整地名，避免「迪美M³」（普陀118广场）被误当成人广。
const DISTRICT_RULES = [
  {
    places: ['人民广场', '华盛小亭', '华盛街', '百米香榭', '迪美购物中心', '新世界城', '第一百货'],
    aliases: ['人广', '人民广场', '华盛小亭', '华盛街'],
  },
  {
    places: ['五角场', '百联ZX造趣场'],
    aliases: ['五角场'],
  },
];

function districtAliases(...values) {
  const norm = toHalfWidth(values.filter(Boolean).join(' ')).toLowerCase().replace(/\s+/g, '');
  if (!norm) return [];
  const out = [];
  for (const rule of DISTRICT_RULES) {
    if (rule.places.some((place) => norm.indexOf(toHalfWidth(place).toLowerCase()) !== -1)) {
      out.push(...rule.aliases);
    }
  }
  return out;
}

function toHalfWidth(value) {
  return String(value || '').replace(/[！-～]/g, (ch) =>
    String.fromCharCode(ch.charCodeAt(0) - 0xfee0)
  ).replace(/　/g, ' ');
}

function hasCjk(value) {
  return /[一-鿿]/.test(String(value || ''));
}

// 未收录汉字输出空格作为边界，避免跨字拼出假匹配。
function pinyinFull(value) {
  const text = String(value || '');
  let out = '';
  for (let i = 0; i < text.length; i++) {
    const ch = text.charAt(i);
    if (/[a-z0-9]/i.test(ch)) {
      out += ch.toLowerCase();
    } else if (ch === '³') {
      out += '3';
    } else if (PINYIN[ch]) {
      out += PINYIN[ch];
    } else if (/[一-鿿]/.test(ch)) {
      out += ' ';
    }
  }
  return out;
}

function pinyinInitials(value) {
  const text = String(value || '');
  let out = '';
  for (let i = 0; i < text.length; i++) {
    const ch = text.charAt(i);
    if (/[a-z0-9]/i.test(ch)) {
      out += ch.toLowerCase();
    } else if (ch === '³') {
      out += '3';
    } else if (PINYIN[ch]) {
      out += PINYIN[ch].charAt(0);
    } else if (/[一-鿿]/.test(ch)) {
      out += ' ';
    }
  }
  return out;
}

// 把盒号 id（box-pass-52）展开为 52.0 / 52弹 / 第52弹 等可搜写法。
function boxIdVariants(boxId) {
  const raw = String(boxId || '');
  const out = [raw];
  const m = raw.match(/(?:^|[-_])(\d+)(?:\.0)?$/);
  if (m) {
    const n = m[1];
    out.push(n + '.0', n + '弹', '第' + n + '弹', n + '期', n + '卷');
  }
  return out;
}

// 从查询词提取数字弹数别名（第52弹 / 52弹 / 52期 / 52.0 → 52）。
function boxNumberFromQuery(value) {
  const text = toHalfWidth(value).toLowerCase();
  const m = text.match(/第?\s*(\d{1,3})\s*(?:\.0|弹|期|卷)?/);
  if (!m) return '';
  return m[1];
}

function aliasExpand(text, opts) {
  const norm = toHalfWidth(text).toLowerCase().replace(/\s+/g, '');
  if (!norm) return [];
  const skipGroups = opts && opts.skipGroups ? opts.skipGroups : null;
  const includeOperators = Boolean(opts && opts.includeOperators);
  const skipOperators = Boolean(opts && opts.skipOperators);
  const exactOperators = Boolean(opts && opts.exactOperators);
  const skipArkGroups = Boolean(opts && opts.skipArkGroups);
  const out = [];
  const groups = ALIAS_GROUPS.slice();
  if (!skipOperators) {
    for (const group of OPERATOR_ALIAS_GROUPS) {
      const members = group.map((x) => toHalfWidth(x).toLowerCase().replace(/\s+/g, ''));
      // 查询侧的干员词按完整词匹配，避免“陈翔公路”被拆成“陈”误命中盒号；数据侧仍按包含匹配。
      const hit = exactOperators
        ? members.indexOf(norm) !== -1
        : members.some((x) => x && norm.indexOf(x) !== -1);
      if (hit) {
        for (const x of members) out.push(x);
      }
    }
  }
  for (const group of groups) {
    if (skipGroups && skipGroups.indexOf(group) !== -1) continue;
    if (skipArkGroups && group.indexOf('明日方舟') !== -1) continue;
    const members = group.map((x) => toHalfWidth(x).toLowerCase().replace(/\s+/g, ''));
    const hit = members.some((x) => x && norm.indexOf(x) !== -1);
    if (hit) {
      for (const x of members) out.push(x);
    }
  }
  for (const key of Object.keys(BOX_SERIES_ALIASES)) {
    const keyNorm = toHalfWidth(key).toLowerCase().replace(/\s+/g, '');
    const members = BOX_SERIES_ALIASES[key].map((x) => toHalfWidth(x).toLowerCase().replace(/\s+/g, ''));
    if (norm.indexOf(keyNorm) !== -1 || members.some((x) => norm.indexOf(x) !== -1)) {
      out.push(keyNorm, ...members);
    }
  }
  // 逐 token 识别盒号/弹数写法（52.0、52弹、第52弹、box-pass-52），展开为常见变体。
  // 无空格连写（通行认证第52弹 / (通行认证)52.0）时从 token 中提取带语义标记的盒号。
  const tokens = toHalfWidth(text).toLowerCase().split(/\s+/).filter(Boolean);
  const nums = [];
  for (const token of tokens) {
    const whole = token.match(/^(?:第?(\d{1,3})(?:\.0)?(?:弹|期|卷)?|box-?pass-?(\d{1,3}))$/i);
    if (whole) {
      nums.push(whole[1] || whole[2]);
      continue;
    }
    const embedded = token.match(/(?:第?(\d{1,3})(?:\.0|弹|期|卷)|box-?pass-?(\d{1,3}))/i);
    if (embedded) nums.push(embedded[1] || embedded[2]);
  }
  for (const num of nums) {
    out.push(num + '.0', num + '弹', '第' + num + '弹', num + '期', num + '卷', 'boxpass' + num);
  }
  return out;
}

module.exports = {
  PINYIN,
  ALIAS_GROUPS,
  OPERATOR_ALIAS_GROUPS,
  ARKNIGHTS_TERMS,
  CITY_NAMES,
  BOX_SERIES_ALIASES,
  toHalfWidth,
  hasCjk,
  pinyinFull,
  pinyinInitials,
  boxIdVariants,
  boxNumberFromQuery,
  aliasExpand,
  districtAliases,
  matchCityToken,
  queryCityIds,
  isOperatorQuery,
  arkQueryInfo,
};
