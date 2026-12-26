#!/usr/bin/env node
/**
 * 第一版上海门店/目击/盒号数据的可复现整理脚本。
 *
 * 数据来源为公开可索引的网页（新闻、公开攻略笔记、官方账号/商品页、百科等）。
 * 只沉淀结构化事实、日期与来源链接，不复制原文和图片；坐标统一为 GCJ-02，
 * 门店先定位到商场/建筑/区域并显式标注 coordinate_precision。
 *
 * 运行：node scripts/research/seed-shanghai.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import { PATHS, CITY_NAMES } from '../lib/constants.mjs';
import { writeJson, uniqueSources, sha256, stableStringify } from '../lib/io.mjs';

const ACCESSED_AT = '2026-12-26';
const UPDATED_AT = '2026-12-26T00:00:00Z';

const SOURCES = {
  S1: {
    type: 'news_article',
    title: '数千家谷子店主要布局在哪些城市商场？',
    url: 'https://www.jiemian.com/article/11984362.html',
    author: '雷报 田野（界面新闻转载）',
    published_at: '2024-11-14',
    accessed_at: ACCESSED_AT,
    note: '列出上海主要商圈与商场谷店品牌，是首版门店清单的主干来源之一。',
  },
  S2: {
    type: 'news_article',
    title: '实探上海“吃谷”圣地：单店月销30万“救活”老商圈',
    url: 'https://www.thepaper.cn/newsDetail_forward_29506925',
    author: '蓝鲸新闻 陆鹏鹏（澎湃号·湃客转载）',
    published_at: '2024-12-01',
    accessed_at: ACCESSED_AT,
    note: '实探新世界城4F、第一百货C馆3-5F、百联ZX等；提到4F产品店有明日方舟等IP周边。',
  },
  S3: {
    type: 'web_note',
    title: '🎉上海明日方舟吃谷全攻略🎉',
    url: 'https://mbd.baidu.com/newspage/data/dtlandingsuper?nid=dt_4877131903020906592',
    author: '有志气常笑的插画狮',
    published_at: '2024-09-12',
    accessed_at: ACCESSED_AT,
    note: '按商场/楼层列出明日方舟相关谷店的公开笔记；时效有限，到店前需再次确认。',
  },
  S4: {
    type: 'web_note',
    title: '上海百联ZX购物攻略：必逛谷店推荐',
    url: 'https://mbd.baidu.com/newspage/data/dtlandingsuper?nid=dt_3454778574105632828',
    author: '爱酒的张张三幸福',
    published_at: '2025-01-06',
    accessed_at: ACCESSED_AT,
    note: '公开笔记，列出百联ZX各楼层部分谷店。',
  },
  S5: {
    type: 'web_note',
    title: '上海百联zx创趣场吃谷圣地✨7层吃谷店铺！',
    url: 'https://post.smzdm.com/zz/p/apwgd9gw/',
    author: '雪碧哦（什么值得买转载/汇总小红书笔记）',
    published_at: '2025-12-15',
    accessed_at: ACCESSED_AT,
    note: '什么值得买页面含 AI 摘要；仅作辅助线索，关键信息以现场/官方为准。',
  },
  S6: {
    type: 'web_note',
    title: '上海新世界城谷子店大揭秘！🎉',
    url: 'https://mbd.baidu.com/newspage/data/dtlandingsuper?nid=dt_3450901507344796098',
    author: '今日多欢喜',
    published_at: '2024-11-30',
    accessed_at: ACCESSED_AT,
    note: '公开笔记，列出新世界城4F部分谷店。',
  },
  S7: {
    type: 'web_note',
    title: '国庆上海新世界城谷子探店指南',
    url: 'https://mbd.baidu.com/newspage/data/dtlandingsuper?nid=dt_4669962837005747064',
    author: '锐目视界',
    published_at: '2024-11-19',
    accessed_at: ACCESSED_AT,
    note: '公开探店笔记；提到潮玩星球餐厅有柯南主题和舟主题。',
  },
  S8: {
    type: 'web_note',
    title: '上海新世界城二次元聚集地，避人潮必去！',
    url: 'https://mbd.baidu.com/newspage/data/dtlandingsuper?nid=dt_4044065567899910835',
    author: '未着锦绣的侠士丹青',
    published_at: '2025-01-11',
    accessed_at: ACCESSED_AT,
    note: '公开探店笔记，列出新世界城4F部分谷店。',
  },
  S9: {
    type: 'news_article',
    title: '二次元“爆改”老商场！迪美M³试运营：能否让“单次打卡”成“高频复购”？',
    url: 'https://baijiahao.baidu.com/s?id=1883172860544670570&wfr=spider&for=pc',
    author: '新民晚报/上观新闻（百家号转载）',
    published_at: '2026-11-29',
    accessed_at: ACCESSED_AT,
    note: '提到谷子店漫魂试运营首日举办《明日方舟》限量版通行证发行，限量商品不到一小时售罄。',
  },
  S10: {
    type: 'news_article',
    title: '迪美M³落地118广场，上海糖酒集团探索商业空间创新转型，助力打造沪西首个二次元地标',
    url: 'https://yrd.huanqiu.com/article/4ULFNeuTpa9',
    author: '环球网',
    published_at: '2026-12-08',
    accessed_at: ACCESSED_AT,
    note: '提到漫魂发售的《明日方舟》限量周边不到一小时售罄。',
  },
  S11: {
    type: 'news_article',
    title: '“除了员工，就剩两三个客人”，店主忧心“超级淡季”，上海这里的谷子店从二次元聚集地变冷清了？',
    url: 'https://baijiahao.baidu.com/s?id=1858093782128482649&wfr=spider&for=pc',
    author: '新闻晨报',
    published_at: '2026-02-25',
    accessed_at: ACCESSED_AT,
    note: '走访迪美购物中心地下一层，提到风之谷、大海买取、喵叽喵叽、谷GO等店。',
  },
  S12: {
    type: 'news_article',
    title: '又双叒叕上新！排球少年们的“快乐星球”就在徐家汇……',
    url: 'https://sghexport.shobserver.com/html/baijiahao/2024/06/20/1356708.html',
    author: '上观新闻',
    published_at: '2024-06-20',
    accessed_at: ACCESSED_AT,
    note: '提到TPY中心B2集合了万番屋、谷GO、大胶布、猫受屋、howo goods等谷店。',
  },
  S13: {
    type: 'web_note',
    title: '静安大悦城逛吃逛玩攻略：楼层动线+二次元必逛点与夜宵推荐',
    url: 'https://baijiahao.baidu.com/s?id=1870323280014773186&wfr=spider&for=pc',
    author: '诗与远方笔记',
    published_at: '2026-07-10',
    accessed_at: ACCESSED_AT,
    note: '提到南座B1漫库、三月兽，北座6F广博潮玩，北座8F八吉岛等。',
  },
  S14: {
    type: 'news_article',
    title: '静安大悦城：商业体“轻改造”，“泛二次元”带动复合消费',
    url: 'https://www.jingan.gov.cn/rmtzx/003008/003008004/20241224/fd0289d7-25d6-4fb0-a9dc-2c8391003dcd.html',
    author: '上海市静安区人民政府',
    published_at: '2024-12-24',
    accessed_at: ACCESSED_AT,
    note: '提到八吉岛i-Land等二次元空间。',
  },
  S17: {
    type: 'official_account',
    title: '明日方舟通行认证52.0 盲盒亚克力挂件上架',
    url: 'https://www.sina.cn/news/detail/5337193763833605.html',
    author: '三月兽MARCHMONSTER（新浪微博转载）',
    published_at: '2026-08-29',
    accessed_at: ACCESSED_AT,
    note: '三月兽官方微博：通行认证52.0已登陆三月兽线下门店，各门店到货时间/库存以现场为准。',
  },
  S18: {
    type: 'official_account',
    title: '塔露拉、陈、拉普兰德都在！明日方舟 盲盒亚克力挂件-通行认证44.0 再贩',
    url: 'https://www.bilibili.com/video/BV1UZxD6dExq/',
    author: '哔哩哔哩视频/UP主',
    published_at: '2026-11-05',
    accessed_at: ACCESSED_AT,
    note: '提到通行认证56.0（新品）、24.0（再贩）、44.0（再贩）；每期7位干员、普通/精英二共14款，每款概率1/14，整盒全套14款。',
  },
  S19: {
    type: 'official_account',
    title: '明日方舟 盲盒亚克力挂件-通行认证55.0 预售商品页',
    url: 'https://mall.bilibili.com/detail.html?itemsId=13681672',
    author: '哔哩哔哩会员购',
    published_at: '2026-10-18',
    accessed_at: ACCESSED_AT,
    note: '商品页显示通行认证55.0盲盒亚克力挂件，预售开始2026.10.18。',
  },
  S20: {
    type: 'official_account',
    title: '明日方舟 通行认证系列 v43.0 亚克力挂件 14包/盒 盲盒',
    url: 'https://detail.youzan.com/show/goods?alias=26wk2r11hy320je',
    author: 'UPGAME官方旗舰店',
    published_at: '2026-09-25',
    accessed_at: ACCESSED_AT,
    note: '商品页显示通行认证43.0，14包/盒。',
  },
  S21: {
    type: 'official_account',
    title: '明日方舟|罗德岛夏日补给快闪店上新预告',
    url: 'https://weibo.com/6415159095/Q0KAUdqp1',
    author: '萌购实体店（微博）',
    published_at: '2025-08-20',
    accessed_at: ACCESSED_AT,
    note: '提到通行认证26.0盲盒亚克力挂件。',
  },
  S22: {
    type: 'other',
    title: '迪美M³ - 百度百科',
    url: 'https://baike.baidu.com/item/%E8%BF%AA%E7%BE%8EM%C2%B3/69854180',
    author: '百度百科',
    accessed_at: ACCESSED_AT,
    note: '提到试营业首日漫魂新店发售《明日方舟》初代限量版周边售罄。',
  },
};

const MALES = {
  bailianZX: {
    mall: '百联ZX创趣场',
    baseAddress: '上海市黄浦区南京东路340-372号百联ZX创趣场',
    lat: 31.2370814,
    lng: 121.4832523,
    precision: 'mall',
  },
  xinshijie: {
    mall: '新世界城',
    baseAddress: '上海市黄浦区南京西路2-68号新世界城4F FUN肆街区',
    lat: 31.235026,
    lng: 121.473636,
    precision: 'mall',
  },
  jinganNorth: {
    mall: '静安大悦城（北座）',
    baseAddress: '上海市静安区西藏北路198号静安大悦城北座',
    lat: 31.2429229,
    lng: 121.4722694,
    precision: 'mall',
  },
  jinganSouth: {
    mall: '静安大悦城（南座）',
    baseAddress: '上海市静安区西藏北路166号静安大悦城南座',
    lat: 31.2429229,
    lng: 121.4722694,
    precision: 'mall',
  },
  dimei: {
    mall: '迪美购物中心',
    baseAddress: '上海市黄浦区人民大道221号迪美购物中心B1',
    lat: 31.2281135,
    lng: 121.473828,
    precision: 'mall',
  },
  diyibaihuo: {
    mall: '第一百货商业中心C馆',
    baseAddress: '上海市黄浦区南京东路830号第一百货商业中心C馆4F',
    lat: 31.236898,
    lng: 121.4823138,
    precision: 'mall',
  },
  baimi: {
    mall: '百米香榭商业街',
    baseAddress: '上海市黄浦区人民广场地下百米香榭商业街',
    lat: 31.23343,
    lng: 121.47842,
    precision: 'mall',
  },
  meiluocheng: {
    mall: '美罗城',
    baseAddress: '上海市徐汇区肇嘉浜路1111号美罗城',
    lat: 31.19351,
    lng: 121.43966,
    precision: 'mall',
  },
  tpy: {
    mall: 'TPY中心',
    baseAddress: '上海市徐汇区肇嘉浜路1117号TPY中心B2',
    lat: 31.19317,
    lng: 121.43912,
    precision: 'mall',
  },
  wujiaochang: {
    mall: '五角场万达广场',
    baseAddress: '上海市杨浦区邯郸路600号五角场万达广场',
    lat: 31.300013,
    lng: 121.515213,
    precision: 'mall',
  },
  daxuelu: {
    mall: '大学路',
    baseAddress: '上海市杨浦区大学路（具体门牌待确认）',
    lat: 31.3022415,
    lng: 121.5065611,
    precision: 'area',
  },
  dimeiM3: {
    mall: '迪美M³',
    baseAddress: '上海市普陀区金沙江路118广场迪美M³',
    lat: 31.2325275,
    lng: 121.3786885,
    precision: 'mall',
  },
};

const STORE_DEFS = [
  // 百联ZX创趣场
  ['store-sh-001', '三月兽（百联ZX创趣场店）', 'bailianZX', '1F', 'some', ['pass', 'official_goods', 'blind_box'], ['S3', 'S4'], 'S3/S4 列于百联ZX 1F；三月兽官方微博称通行认证52.0已登陆全国线下门店。'],
  ['store-sh-002', '模玩熊（Kuma Toys）', 'bailianZX', '2F', 'some', ['official_goods', 'blind_box', 'other'], ['S1', 'S3', 'S4', 'S5'], 'S1 称模玩熊全国首家线下店；S4 称2F Kuma toys；S5 摘要提到L6模玩熊卡牌店，可能为同品牌不同区域/楼层，以现场为准。'],
  ['store-sh-003', 'Animate（百联ZX店）', 'bailianZX', '5F', 'some', ['pass', 'official_goods', 'blind_box'], ['S3', 'S4', 'S5'], 'S3/S4 称5F animate；S5 摘要也提到L5 animate。'],
  ['store-sh-004', '猫受屋（百联ZX店）', 'bailianZX', '4F', 'some', ['official_goods', 'blind_box'], ['S3', 'S4'], 'S3/S4 列于百联ZX 4F；S3 称古早谷子较多。'],
  ['store-sh-005', '萌果酱（百联ZX店）', 'bailianZX', '4F', 'some', ['official_goods', 'blind_box', 'other'], ['S3', 'S5'], 'S3 称整合运动cafe联动谷子；S5 摘要称L4萌果酱谷子咖啡。'],
  ['store-sh-006', '万代魂（TAMASHII NATIONS）', 'bailianZX', '1F', 'unknown', ['official_goods', 'other'], ['S1', 'S5'], 'S1 称万代魂海外首家旗舰店；S5 摘要称L1。'],
  ['store-sh-007', '墟弥Goods（百联ZX店）', 'bailianZX', 'B1', 'some', ['official_goods', 'blind_box'], ['S5'], 'S5 摘要称B1墟弥Goods；S3 称B1有少量舟谷但未点名店铺，待补充第二来源。'],
  ['store-sh-008', '摩多摩多（百联ZX店）', 'bailianZX', '4F', 'some', ['official_goods', 'blind_box'], ['S3'], 'S3 列于百联ZX 4F；另一家摩多摩多在静安大悦城。'],
  ['store-sh-009', 'Yooooshop（百联ZX店）', 'bailianZX', '4F', 'some', ['official_goods'], ['S3'], 'S3 列于百联ZX 4F，原价谷子/稀缺款式。'],

  // 新世界城 4F FUN肆街区
  ['store-sh-010', '潮玩星球（新世界城周边店）', 'xinshijie', '4F', 'some', ['official_goods', 'blind_box'], ['S1', 'S2', 'S6', 'S7', 'S8'], '新世界城4F FUN肆街区；S2 称官方授权潮玩星球有两个门店（周边+主题餐厅）。'],
  ['store-sh-011', '潮玩星球主题餐厅', 'xinshijie', '4F', 'some', ['other'], ['S2', 'S7'], 'S7 称潮玩星球餐厅有柯南主题和舟主题；S2 称另一家为主题餐厅。'],
  ['store-sh-012', '墟弥Goods（新世界城店）', 'xinshijie', '4F', 'some', ['official_goods', 'blind_box'], ['S1', 'S2', 'S6', 'S7', 'S8'], 'S2 称新世界城4F产品店有明日方舟等IP；S6/S8 列墟弥。'],
  ['store-sh-013', 'GOODSLOVE谷乐屋（新世界城店）', 'xinshijie', '4F', 'some', ['official_goods', 'blind_box'], ['S1', 'S2', 'S6', 'S8'], '不同来源写作 GOODSLOVE / Goods Love / Goods love，按同一品牌处理。'],
  ['store-sh-014', '漫魂（新世界城店）', 'xinshijie', '4F', 'some', ['official_goods', 'blind_box', 'other'], ['S1', 'S6', 'S7', 'S8'], 'S6/S7/S8 列漫魂；连锁店在迪美M³也有门店并举办明日方舟活动。'],
  ['store-sh-015', '二次三番', 'xinshijie', '4F', 'unknown', ['official_goods', 'other'], ['S6', 'S7'], 'S6 称曾为bilibili直营店；S7 称大嘴包/娃娃。'],
  ['store-sh-016', '领潮汇（LCH）', 'xinshijie', '4F', 'unknown', ['official_goods'], ['S2', 'S6', 'S7'], 'S2 称领潮汇；S7 称LCH领潮汇，主打热门IP和国谷。'],
  ['store-sh-017', '万番屋（新世界城店）', 'xinshijie', '4F', 'unknown', ['official_goods', 'second_hand'], ['S7', 'S8'], 'S7/S8 列万番屋，日谷/新旧IP较多。'],
  ['store-sh-018', '魔伊岛潮玩', 'xinshijie', '4F', 'unknown', ['official_goods', 'blind_box', 'other'], ['S6', 'S7', 'S8'], 'S6/S7/S8 列魔伊岛潮玩；chiikawa等。'],
  ['store-sh-019', '光荣特库摩中心', 'xinshijie', '4F', 'unknown', ['official_goods', 'other'], ['S1', 'S7'], 'S1/S7 列光荣特库摩中心；日本厂商周边店。'],
  ['store-sh-020', 'CAPCOM卡普空中心', 'xinshijie', '4F', 'unknown', ['official_goods', 'other'], ['S1', 'S2', 'S7'], 'S2 称喀普康；S7 称卡普空中心；S1 列CAPCOM卡普空中心。'],

  // 静安大悦城
  ['store-sh-021', '潮玩星球（静安大悦城店）', 'jinganNorth', '3F', 'some', ['official_goods', 'blind_box'], ['S1', 'S3'], 'S3 称3F潮玩星球；S1 称北座6-8F有潮玩星球，楼层可能调整，以现场为准。'],
  ['store-sh-022', '樱漫书店（静安大悦城店）', 'jinganNorth', '6F', 'many', ['pass', 'official_goods', 'blind_box', 'other'], ['S1', 'S3'], 'S3 称上海盲抽通行证最多的地方、立牌多、有官网已下架谷子；S1 称北座有樱漫。'],
  ['store-sh-023', 'Goodslove（静安大悦城店）', 'jinganNorth', '6F', 'some', ['official_goods', 'blind_box'], ['S1', 'S3'], 'S3 称6F Goodslove；S1 称北座goods love。'],
  ['store-sh-024', '摩多摩多（静安大悦城店）', 'jinganNorth', '8F', 'some', ['official_goods', 'blind_box'], ['S1', 'S3'], 'S3 称8F摩多摩多；S1 称北座6-8F。'],
  ['store-sh-025', '墟弥（静安大悦城店）', 'jinganSouth', '3F', 'unknown', ['official_goods', 'blind_box'], ['S1', 'S7'], 'S1 称南座3F墟弥；S7 提到大悦城墟弥。'],
  ['store-sh-026', 'animate cafe（静安大悦城店）', 'jinganNorth', '待确认', 'unknown', ['other', 'official_goods'], ['S1'], 'S1 称北座 animate cafe；主题咖啡联动较多，是否售卖方舟商品以当期活动为准。'],
  ['store-sh-027', '漫库（静安大悦城店）', 'jinganSouth', 'B1', 'unknown', ['official_goods', 'blind_box'], ['S13'], 'S13 称南座B1谷子一条街有漫库、三月兽等。'],
  ['store-sh-028', '三月兽（静安大悦城店）', 'jinganSouth', 'B1', 'some', ['pass', 'official_goods', 'blind_box'], ['S13'], 'S13 称南座B1有三月兽；三月兽官方微博称通行认证52.0登陆全国线下门店（S17 作为目击来源）。'],
  ['store-sh-029', '广博潮玩（静安大悦城店）', 'jinganNorth', '6F', 'unknown', ['official_goods', 'blind_box'], ['S13'], 'S13 称北座6F广博潮玩，谷子量多、冷门IP。'],
  ['store-sh-030', '八吉岛（静安大悦城店）', 'jinganNorth', '8F', 'unknown', ['official_goods', 'blind_box', 'other'], ['S13', 'S14'], 'S13 称北座8F八吉岛；S14 称八吉岛i-Land二次元空间。'],

  // 迪美购物中心 B1
  ['store-sh-031', '秋子谷子店（迪美店）', 'dimei', 'B1', 'unknown', ['official_goods', 'blind_box'], ['S1'], 'S1 列迪美购物中心谷店；未核实是否售卖方舟商品。'],
  ['store-sh-032', '猫受屋（迪美店）', 'dimei', 'B1', 'unknown', ['official_goods', 'blind_box'], ['S1'], 'S1 列迪美；猫受屋在百联ZX/TPY也有分店。'],
  ['store-sh-033', '甘乐屋（迪美店）', 'dimei', 'B1', 'unknown', ['official_goods', 'blind_box'], ['S1'], 'S1 列迪美。'],
  ['store-sh-034', '痛包社（迪美店）', 'dimei', 'B1', 'unknown', ['official_goods', 'other'], ['S1'], 'S1 列迪美；以痛包/周边为主。'],
  ['store-sh-035', '风之谷（迪美店）', 'dimei', 'B1', 'unknown', ['official_goods', 'blind_box'], ['S11'], 'S11 2026-02 走访迪美B1提到风之谷等店。'],
  ['store-sh-036', '谷GO（迪美店）', 'dimei', 'B1', 'unknown', ['official_goods', 'blind_box'], ['S11'], 'S11 2026-02 走访迪美B1提到谷GO；TPY B2也有谷GO。'],

  // 第一百货 C馆 4F
  ['store-sh-037', '多摩万事屋（第一百货店）', 'diyibaihuo', '4F', 'unknown', ['official_goods', 'blind_box'], ['S1'], 'S1 称第一百货4F绮丽次元街区入驻多摩万事屋旗舰店。'],
  ['store-sh-038', '谷的time（第一百货店）', 'diyibaihuo', '4F', 'unknown', ['official_goods', 'blind_box'], ['S1'], 'S1 称第一百货4F有谷的time旗舰店；百米香榭也有同名店。'],
  ['store-sh-039', 'XHR Hobby（第一百货店）', 'diyibaihuo', '4F', 'unknown', ['official_goods', 'other'], ['S1'], 'S1 称 xhr hobby。'],
  ['store-sh-040', '次元站台（第一百货店）', 'diyibaihuo', '4F', 'unknown', ['official_goods', 'blind_box'], ['S1'], 'S1 称次元站台。'],

  // 百米香榭
  ['store-sh-041', 'JUNGLE上海店', 'baimi', '地下商业街', 'unknown', ['official_goods', 'blind_box'], ['S1'], 'S1 称百米香榭有JUNGLE上海店。'],

  // 美罗城
  ['store-sh-042', '三月兽（美罗城店）', 'meiluocheng', '待确认', 'some', ['pass', 'official_goods', 'blind_box'], ['S1'], 'S1 称美罗城入驻三月兽；S3 提到徐家汇美罗城摆摊。'],
  ['store-sh-043', 'JUMP SHOP（美罗城店）', 'meiluocheng', '待确认', 'unknown', ['official_goods', 'other'], ['S1'], 'S1 称美罗城入驻JUMP SHOP。'],

  // TPY中心 B2
  ['store-sh-044', '猫受屋（TPY中心店）', 'tpy', 'B2', 'unknown', ['official_goods', 'blind_box'], ['S1', 'S12'], 'S1/S12 列TPY中心B2猫受屋。'],
  ['store-sh-045', '大胶布（TPY中心店）', 'tpy', 'B2', 'unknown', ['official_goods', 'blind_box'], ['S1', 'S12'], 'S1/S12 列TPY中心B2大胶布。'],
  ['store-sh-046', '谷GO（TPY中心店）', 'tpy', 'B2', 'unknown', ['official_goods', 'blind_box'], ['S1', 'S12'], 'S1/S12 列TPY中心B2谷GO。'],
  ['store-sh-047', 'howo goods（TPY中心店）', 'tpy', 'B2', 'unknown', ['official_goods', 'blind_box'], ['S1', 'S12'], 'S1 写作How goosd，S12 写作howo goods，均指TPY中心B2同一店；以现场招牌为准。'],

  // 五角场 / 大学路
  ['store-sh-048', '三月兽（五角场万达广场店）', 'wujiaochang', '待确认', 'some', ['pass', 'official_goods', 'blind_box'], ['S1', 'S3'], 'S1 称万达广场的三月兽；S3 称五角场万达广场楼下三月兽是舟谷爱好者必去。'],
  ['store-sh-049', 'Animate（大学路店）', 'daxuelu', '待确认', 'some', ['pass', 'official_goods', 'blind_box'], ['S1', 'S3'], 'S1 称大学路的animate；S3 称与百联店风格相似、人少谷多；坐标先定位到大学路区域。'],

  // 迪美M³
  ['store-sh-050', '漫魂（迪美M³店）', 'dimeiM3', '待确认', 'many', ['pass', 'official_goods', 'blind_box', 'second_hand'], ['S9', 'S10', 'S22'], 'S9/S10 称试运营首日漫魂发售《明日方舟》限量版通行证/限量周边，不到一小时售罄；S22 百度百科也提及。'],
];

const OBSERVATION_DEFS = [
  ['obs-sh-001', 'store-sh-001', '2024-09-12', 'S3', ['official_goods'], [], 'S3 攻略将百联ZX 1F三月兽列为原价谷子/立牌色纸等。'],
  ['obs-sh-002', 'store-sh-022', '2024-09-12', 'S3', ['pass', 'blind_box', 'official_goods'], [], 'S3 称樱漫书店为上海盲抽通行证最多的地方，立牌多，有官网已下架谷子。'],
  ['obs-sh-003', 'store-sh-005', '2024-09-12', 'S3', ['official_goods'], [], 'S3 称萌果酱有整合运动cafe联动谷子。'],
  ['obs-sh-004', 'store-sh-003', '2024-09-12', 'S3', ['official_goods', 'pass'], [], 'S3 称Animate有茶会cafe和其他谷子。'],
  ['obs-sh-005', 'store-sh-002', '2024-09-12', 'S3', ['official_goods', 'blind_box'], [], 'S3 称模玩熊提供原价谷子、品质有保障。'],
  ['obs-sh-006', 'store-sh-004', '2024-09-12', 'S3', ['official_goods', 'blind_box'], [], 'S3 称猫受屋有古早谷子。'],
  ['obs-sh-007', 'store-sh-010', '2024-12-01', 'S2', ['official_goods', 'blind_box'], [], 'S2 称新世界城4F谷子店产品包括明日方舟、原神、初音未来等；潮玩星球有周边店与主题餐厅。'],
  ['obs-sh-008', 'store-sh-011', '2024-11-19', 'S7', ['other'], [], 'S7 称潮玩星球餐厅有柯南主题和舟主题。'],
  ['obs-sh-009', 'store-sh-048', '2024-09-12', 'S3', ['official_goods', 'pass'], [], 'S3 称五角场万达广场楼下三月兽是舟谷爱好者必去。'],
  ['obs-sh-010', 'store-sh-049', '2024-09-12', 'S3', ['official_goods', 'pass'], [], 'S3 称大学路Animate与百联店风格相似、人少谷多、余留款式更多。'],
  ['obs-sh-011', 'store-sh-050', '2026-11-29', 'S9', ['pass', 'official_goods'], [], 'S9 称迪美M³试运营首日漫魂举办《明日方舟》限量版通行证发行，限量商品不到一小时售罄。'],
  ['obs-sh-012', 'store-sh-050', '2026-12-08', 'S10', ['official_goods'], [], 'S10 称漫魂发售的《明日方舟》限量周边不到一小时售罄。'],
  ['obs-sh-013', 'store-sh-001', '2026-08-29', 'S17', ['pass', 'blind_box'], ['box-pass-52'], 'S17 三月兽官方微博称通行认证52.0已登陆三月兽全国线下门店；各门店到货时间与库存以现场为准。'],
  ['obs-sh-014', 'store-sh-028', '2026-08-29', 'S17', ['pass', 'blind_box'], ['box-pass-52'], 'S17 三月兽官方微博称通行认证52.0已登陆三月兽全国线下门店；静安大悦城店为三月兽分店，到货/库存以现场为准。'],
  ['obs-sh-015', 'store-sh-048', '2026-08-29', 'S17', ['pass', 'blind_box'], ['box-pass-52'], 'S17 三月兽官方微博称通行认证52.0已登陆三月兽全国线下门店；五角场万达店为三月兽分店，到货/库存以现场为准。'],
  ['obs-sh-016', 'store-sh-042', '2026-08-29', 'S17', ['pass', 'blind_box'], ['box-pass-52'], 'S17 三月兽官方微博称通行认证52.0已登陆三月兽全国线下门店；美罗城店为三月兽分店，到货/库存以现场为准。'],
];

const BOX_DEFS = [
  {
    id: 'box-pass-24',
    series: '通行认证',
    box_no: '24.0',
    name: '明日方舟 盲盒亚克力挂件-通行认证24.0（再贩）',
    status: 'reprint',
    designs_per_box: 14,
    operators_per_series: 7,
    probability: '1/14',
    box_spec: '14包/盒',
    operators_note: '每期7位干员、普通/精英二共14款，每款概率1/14，整盒全套14款；具体名单以官方为准。',
    sources: ['S18'],
    notes: 'S18 2026-11-05 视频提到24.0再贩。',
  },
  {
    id: 'box-pass-26',
    series: '通行认证',
    box_no: '26.0',
    name: '明日方舟 盲盒亚克力挂件-通行认证26.0',
    status: 'on_sale',
    release_date: '2025-08-20',
    sources: ['S21'],
    notes: 'S21 2025-08-20 微博提到罗德岛夏日补给快闪店上新通行认证26.0盲盒亚克力挂件。',
  },
  {
    id: 'box-pass-43',
    series: '通行认证',
    box_no: '43.0',
    name: '明日方舟 盲盒亚克力挂件-通行认证43.0',
    status: 'on_sale',
    release_date: '2026-09-25',
    box_spec: '14包/盒',
    sources: ['S20'],
    notes: 'UPGAME官方旗舰店商品页显示通行认证43.0，14包/盒。',
  },
  {
    id: 'box-pass-44',
    series: '通行认证',
    box_no: '44.0',
    name: '明日方舟 盲盒亚克力挂件-通行认证44.0（再贩）',
    status: 'reprint',
    operators: ['塔露拉', '陈', '拉普兰德'],
    operators_note: 'S18 视频标题提及三位干员；完整7位干员名单以官方为准。',
    designs_per_box: 14,
    operators_per_series: 7,
    probability: '1/14',
    box_spec: '14包/盒',
    sources: ['S18'],
    notes: 'S18 2026-11-05 视频提到44.0再贩。',
  },
  {
    id: 'box-pass-52',
    series: '通行认证',
    box_no: '52.0',
    name: '明日方舟 盲盒亚克力挂件-通行认证52.0',
    status: 'on_sale',
    release_date: '2026-08-29',
    sources: ['S17'],
    notes: '三月兽官方微博称通行认证52.0已登陆三月兽全国线下门店；各门店到货时间与库存以现场为准。',
  },
  {
    id: 'box-pass-55',
    series: '通行认证',
    box_no: '55.0',
    name: '明日方舟 盲盒亚克力挂件-通行认证55.0',
    status: 'preorder',
    release_date: '2026-10-18',
    sources: ['S19'],
    notes: 'Bilibili会员购商品页显示通行认证55.0，预售开始2026.10.18。',
  },
  {
    id: 'box-pass-56',
    series: '通行认证',
    box_no: '56.0',
    name: '明日方舟 盲盒亚克力挂件-通行认证56.0',
    status: 'on_sale',
    designs_per_box: 14,
    operators_per_series: 7,
    probability: '1/14',
    box_spec: '14包/盒',
    sources: ['S18'],
    notes: 'S18 2026-11-05 视频提到56.0为新品；具体发售日与名单以官方为准。',
  },
];

function buildStore([id, name, mallKey, floor, level, products, sourceKeys, notes]) {
  const mall = MALES[mallKey];
  const sources = uniqueSources(sourceKeys.map((key) => SOURCES[key]));
  const verification = sources.length >= 2 ? 'corroborated' : 'community-reported';
  return {
    id,
    name,
    city: 'shanghai',
    city_name: CITY_NAMES.shanghai,
    mall: mall.mall,
    floor,
    address: mall.baseAddress,
    latitude: mall.lat,
    longitude: mall.lng,
    coordinate_system: 'GCJ-02',
    coordinate_precision: mall.precision,
    status: 'open',
    arknights_level: level,
    product_types: products,
    verification,
    last_verified_at: ACCESSED_AT,
    updated_at: UPDATED_AT,
    sources,
    notes,
  };
}

function buildObservation([id, storeId, observedAt, sourceKey, products, boxIds, notes]) {
  const source = SOURCES[sourceKey];
  return {
    id,
    store_id: storeId,
    box_ids: boxIds,
    product_types: products,
    observed_at: observedAt,
    source_type: source.type,
    source_title: source.title,
    source_url: source.url,
    source_author: source.author,
    verification: 'community-reported',
    updated_at: UPDATED_AT,
    notes,
  };
}

function buildBox(def) {
  return {
    ...def,
    product_type: 'pass',
    updated_at: UPDATED_AT,
    sources: uniqueSources(def.sources.map((key) => SOURCES[key])),
  };
}

function main() {
  const stores = STORE_DEFS.map(buildStore);
  const observations = OBSERVATION_DEFS.map(buildObservation);
  const boxes = BOX_DEFS.map(buildBox);

  const dirs = [PATHS.stores, PATHS.observations, PATHS.boxes];
  for (const dir of dirs) {
    fs.mkdirSync(dir, { recursive: true });
    for (const name of fs.readdirSync(dir)) {
      if (/^(store|obs|box)-[a-z0-9-]+\.json$/.test(name)) fs.rmSync(path.join(dir, name));
    }
  }
  for (const store of stores) writeJson(path.join(PATHS.stores, `${store.id}.json`), store);
  for (const obs of observations) writeJson(path.join(PATHS.observations, `${obs.id}.json`), obs);
  for (const box of boxes) writeJson(path.join(PATHS.boxes, `${box.id}.json`), box);

  const digest = sha256(stableStringify({ stores, observations, boxes }));
  console.log(
    `generated stores=${stores.length} (corroborated=${stores.filter((s) => s.verification === 'corroborated').length}) observations=${observations.length} boxes=${boxes.length} digest=${digest.slice(0, 12)}`
  );
}

main();
