import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { createWxMock, flush, loadPage } from './helpers/miniprogram-harness.mjs';

const require = createRequire(import.meta.url);
const HERE = path.dirname(fileURLToPath(import.meta.url));
const search = require('../miniprogram/utils/search.js');
const aliases = require('../miniprogram/utils/search-aliases.js');
const constants = require('../miniprogram/utils/constants.js');
const bundled = require('../miniprogram/data/bundled.js');

const stores = bundled.cities.shanghai.stores;
const boxes = bundled.catalog.boxes;
const cityPkg = bundled.cities.shanghai;
const BOX52_STORE_IDS = [];
const PASS_BOX_COUNT = boxes.filter((b) => b.series === '通行认证').length;

function storeIds(query) {
  return search.searchStores(stores, query).map((s) => s.id).sort();
}
function boxIds(query) {
  return search.searchBoxes(boxes, query).map((b) => b.id).sort();
}

test('52.0 品牌公告不关联分店：盒号可检索，门店侧仅真实反例', () => {
  for (const q of ['52.0', '第52弹', '52弹', '５２．０', 'box-pass-52', '通行证 52.0', '通行认证第52弹']) {
    const hits = search.searchBoxes(boxes, q).map((b) => b.id);
    assert.deepEqual(hits, ['box-pass-52'], '盒号查询 ' + q);
  }
  assert.ok(boxIds('52').includes('box-pass-52'));
  const boxStores = search.storesForBox(cityPkg, 'box-pass-52').map((s) => s.id).sort();
  assert.deepEqual(boxStores, BOX52_STORE_IDS, '52.0 为品牌公告，无分店级证据，不关联门店');
  // “通行证 52.0”含精确盒号语义，真实数据无分店级 52.0 关联，门店侧应为空；盒号侧仍命中 box-pass-52。
  assert.deepEqual(storeIds('通行证 52.0'), []);
  // 028 仍有独立玩家通行证目击（product_types=pass），可用“通行证”泛词命中。
  assert.ok(storeIds('通行证').includes('store-sh-028'));
  // 真实反例：无分店级盒号关联时，“三月兽 52.0”不得由搜索把分店绑到 52.0。
  for (const q of ['52.0', '第52弹', '52弹', '通行认证52.0', '三月兽 52.0', '52.0 三月兽']) {
    assert.deepEqual(storeIds(q), [], '门店查询 ' + q);
  }
  // 合成正例：保留固定 52.0 盒号关联的检索/展开能力（不依赖真实数据）。
  const synthetic = [
    { id: 'store-synthetic-1', name: '三月兽（合成测试店）', mall: '测试商场', floor: '1F', address: '测试路 1 号', arknights_level: 'unknown', product_types: ['official_goods'], box_ids: ['box-pass-52'] },
  ];
  assert.deepEqual(search.searchStores(synthetic, '52.0').map((s) => s.id), ['store-synthetic-1']);
  assert.deepEqual(search.searchStores(synthetic, '三月兽 52.0').map((s) => s.id), ['store-synthetic-1']);
});

test('第52弹等盒号与通行证别名', () => {
  for (const no of ['24.0', '26.0', '43.0', '44.0', '52.0', '55.0', '56.0']) {
    const n = no.split('.')[0];
    for (const q of [no, '第' + n + '弹', n + '弹', '通行证' + no, '通行认证' + no]) {
      const hits = boxIds(q);
      assert.ok(hits.includes('box-pass-' + n), q + ' 应命中 box-pass-' + n);
    }
  }
  assert.ok(boxIds('通行证').length >= 7);
  assert.ok(boxIds('通行认证').length >= 7);
  assert.ok(boxIds('通行证盲盒').length >= 7);
});

test('谷子/周边/谷店别名', () => {
  const base = storeIds('官方周边');
  for (const q of ['谷子', '谷', '谷店', '周边', '官谷', '官方周边', 'goods']) {
    const hits = storeIds(q);
    assert.ok(hits.length > 0, q + ' 应有命中');
    for (const id of base) assert.ok(hits.includes(id), q + ' 应包含 ' + id);
  }
  assert.ok(storeIds('谷子').includes('store-sh-013'));
  assert.ok(storeIds('谷子').includes('store-sh-046'));
  assert.ok(storeIds('通行证').includes('store-sh-003'));
});

test('明日方舟/方舟/舟游/arknights 别名', () => {
  const expected = stores.filter((s) => s.arknights_level && s.arknights_level !== 'none').map((s) => s.id).sort();
  for (const q of ['明日方舟', '方舟', '舟游', 'arknights', 'ARK']) {
    const hits = storeIds(q);
    assert.ok(hits.length > 0, q);
    for (const id of expected) assert.ok(hits.includes(id), q + ' 应包含 ' + id);
  }
  assert.ok(boxIds('明日方舟').length >= 7);
  assert.ok(boxIds('方舟').length >= 7);
});

test('角色/干员别名与干员搜索', () => {
  assert.deepEqual(boxIds('拉普兰德'), ['box-pass-44']);
  assert.deepEqual(boxIds('拉狗'), ['box-pass-44']);
  assert.deepEqual(boxIds('塔露拉'), ['box-pass-44']);
  assert.deepEqual(boxIds('塔姐'), ['box-pass-44']);
  assert.ok(boxIds('陈').includes('box-pass-44'));
  assert.ok(boxIds('干员').length >= 1);
  assert.ok(boxIds('角色').length >= 1);
});

test('多词查询 AND 与顺序无关', () => {
  assert.deepEqual(storeIds('百联 三月兽'), ['store-sh-001']);
  assert.deepEqual(storeIds('三月兽 百联'), ['store-sh-001']);
  assert.deepEqual(storeIds('新世界城 4F'), storeIds('4F 新世界城'));
  assert.ok(storeIds('新世界城 4F').length > 0);
  // 不同门店的词语不得跨店拼接命中（百联在南京东路/五角场门店，新世界城门店无百联）
  assert.deepEqual(storeIds('百联 新世界城'), []);
  assert.deepEqual(storeIds('新世界城 百联'), []);
  assert.deepEqual(storeIds('萌购 新世界城'), []);
  assert.ok(storeIds('百联 五角场').includes('store-sh-053'));
  assert.ok(!storeIds('百联 五角场').includes('store-sh-001'));
  assert.ok(!storeIds('百联 五角场').includes('store-sh-048'));
  assert.ok(boxIds('通行认证 52').includes('box-pass-52'));
  assert.deepEqual(boxIds('通行证 52.0 三月兽'), []);
});

test('全半角与标点归一', () => {
  assert.deepEqual(storeIds('百联ＺＸ'), storeIds('百联ZX'));
  assert.deepEqual(storeIds('５２．０'), BOX52_STORE_IDS);
  assert.deepEqual(storeIds('通行证 ５２．０'), []);
  assert.deepEqual(boxIds('５２．０'), ['box-pass-52']);
  assert.deepEqual(boxIds('（通行认证）５２．０'), ['box-pass-52']);
  assert.equal(search.normalize('ＡＢＣ　１２３（测试）'), 'abc123测试');
});

test('拼音全拼与首字母', () => {
  assert.ok(storeIds('sanyueshou').includes('store-sh-001'));
  assert.ok(storeIds('sanyueshou').includes('store-sh-048'));
  assert.ok(storeIds('sys').includes('store-sh-001'));
  assert.ok(storeIds('bailian').includes('store-sh-001'));
  assert.ok(storeIds('blzx').includes('store-sh-001'));
  assert.ok(storeIds('xinshijiecheng').length > 0);
  assert.ok(storeIds('xsjc').length > 0);
  assert.deepEqual(boxIds('tongxingrenzheng').length, PASS_BOX_COUNT);
  assert.ok(boxIds('txrz').length >= 7);
  assert.deepEqual(boxIds('lapulande'), ['box-pass-44']);
});

test('未实现/边界：无意义查询返回空且空查询返回全量', () => {
  assert.equal(search.searchStores(stores, '').length, stores.length);
  assert.equal(search.searchBoxes(boxes, '   ').length, boxes.length);
  assert.deepEqual(storeIds('zzzzzz'), []);
  assert.deepEqual(boxIds('不存在的店'), []);
  assert.deepEqual(storeIds('52.0'), BOX52_STORE_IDS);
  assert.equal(aliases.toHalfWidth('１２３ＡＢＣ'), '123ABC');
});

test('盒号状态统一为已发售：共享常量与搜索/门店详情两页一致', async () => {
  assert.equal(constants.BOX_STATUS_LABELS.on_sale, '已发售');
  const searchJs = fs.readFileSync(path.join(HERE, '../miniprogram/pages/search/search.js'), 'utf8');
  assert.doesNotMatch(searchJs, /SEARCH_BOX_STATUS_LABELS|on_sale\s*:/, '搜索页不应重复覆盖盒号状态文案');
  const searchPage = loadPage('pages/search/search.js', {
    wxMock: createWxMock({}),
    config: { dataBaseUrl: '' },
  }).page;
  searchPage.onLoad();
  await flush(4);
  assert.equal(searchPage.data.allBoxes.length, boxes.length);
  for (const box of searchPage.data.allBoxes) {
    assert.equal(box.statusLabel, constants.BOX_STATUS_LABELS[box.status], '搜索页状态来自共享常量');
  }
  const box52 = searchPage.data.allBoxes.find((b) => b.id === 'box-pass-52');
  assert.equal(box52.statusLabel, '已发售');
  assert.ok(searchPage.data.allBoxes.every((b) => b.statusLabel !== '在售/已上架'));

  // 真实反例：001 已解除品牌公告 52.0 分店关联，详情不再展示 52.0 盒号。
  const storePage = loadPage('pages/store/store.js', {
    wxMock: createWxMock({}),
    config: { dataBaseUrl: '' },
  }).page;
  storePage.onLoad({ id: 'store-sh-001' });
  await flush(4);
  assert.equal(storePage.data.boxes.length, 0, '001 不应再把品牌公告 52.0 展示为门店盒号');
  // 合成正例：带真实盒号关联的 051 仍展示 54.0 及已发售状态。
  const storePage54 = loadPage('pages/store/store.js', {
    wxMock: createWxMock({}),
    config: { dataBaseUrl: '' },
  }).page;
  storePage54.onLoad({ id: 'store-sh-051' });
  await flush(4);
  const storeBox = storePage54.data.boxes.find((b) => b.id === 'box-pass-54');
  assert.ok(storeBox, '门店详情应展示 54.0 盒号');
  assert.equal(storeBox.statusLabel, '已发售');
});

test('数字查询避免误匹配，地址搜索保留且精确盒号优先', () => {
  // 单位数字与不存在的弹数不得子串命中 52 / 55 / 56 等盒号
  for (const q of ['2', '5', '6', '0', '第2弹', '第5弹', '第6弹', '通行认证第5弹']) {
    assert.ok(!boxIds(q).includes('box-pass-52'), '盒号 ' + q + ' 不应误命中 box-pass-52');
    assert.ok(!storeIds(q).includes('store-sh-001'), '门店 ' + q + ' 不应靠盒号 52 误命中 store-sh-001');
    assert.ok(!storeIds(q).includes('store-sh-048'), '门店 ' + q + ' 不应靠盒号 52 误命中 store-sh-048');
  }
  assert.deepEqual(boxIds('第5弹'), []);
  assert.deepEqual(boxIds('第2弹'), []);
  // 地址数字仍可搜索（完整数字词匹配，不做子串）
  assert.deepEqual(storeIds('600'), ['store-sh-048']);
  assert.deepEqual(storeIds('邯郸路600号'), ['store-sh-048']);
  assert.deepEqual(storeIds('南京东路340-372号'), [
    'store-sh-001',
    'store-sh-002',
    'store-sh-003',
    'store-sh-004',
    'store-sh-005',
    'store-sh-006',
    'store-sh-008',
    'store-sh-009',
  ]);
  assert.deepEqual(storeIds('5F'), ['store-sh-003', 'store-sh-064']);
  // 精确盒号优先于地址/门店名称中的数字
  assert.deepEqual(storeIds('三月兽 52.0'), BOX52_STORE_IDS);
  assert.deepEqual(storeIds('52.0 三月兽'), BOX52_STORE_IDS);
  // 52 变体在盒号与门店两侧保持同一组结果
  for (const q of ['52', '52.0', '第52弹', '52弹', '５２．０', 'box-pass-52', '通行认证第52弹']) {
    assert.deepEqual(boxIds(q), ['box-pass-52'], '盒号查询 ' + q);
    assert.deepEqual(storeIds(q), BOX52_STORE_IDS, '门店查询 ' + q);
  }
  assert.deepEqual(boxIds('通行证 52.0'), ['box-pass-52'], '盒号查询 通行证 52.0');
  assert.deepEqual(storeIds('通行证 52.0'), [], '门店查询 通行证 52.0（无分店级 52.0 关联）');
  assert.ok(storeIds('通行证').includes('store-sh-028'), '028 独立 product_types=pass 仍可被通行证泛词命中');
});

test('批量样例覆盖（≥50 条）', () => {
  const storeCases = [
    ['百联ZX', 'store-sh-001'], ['百联ZX创趣场', 'store-sh-001'], ['南京东路', 'store-sh-001'],
    ['模玩熊', 'store-sh-002'], ['kuma', 'store-sh-002'], ['Animate', 'store-sh-003'],
    ['猫受屋', 'store-sh-004'], ['萌果酱', 'store-sh-005'], ['万代魂', 'store-sh-006'],
    ['新世界城', 'store-sh-010'], ['FUN肆街区', 'store-sh-010'], ['谷乐屋', 'store-sh-013'],
    ['goodslove', 'store-sh-013'], ['漫魂', 'store-sh-014'], ['二次三番', 'store-sh-015'],
    ['静安大悦城', 'store-sh-021'], ['樱漫书店', 'store-sh-022'], ['摩多摩多', 'store-sh-024'],
    ['八吉岛', 'store-sh-030'], ['TPY中心', 'store-sh-044'], ['大胶布', 'store-sh-045'],
    ['谷GO', 'store-sh-046'], ['howo', 'store-sh-047'], ['五角场万达', 'store-sh-048'],
    ['百联ZX造趣场', 'store-sh-049'], ['上海五角场', 'store-sh-049'], ['迪美', 'store-sh-050'], ['m3', 'store-sh-050'],
    ['中古', 'store-sh-017'], ['二手', 'store-sh-050'], ['盲盒', 'store-sh-002'],
    ['黄浦区', 'store-sh-001'], ['徐汇区', 'store-sh-044'], ['杨浦区', 'store-sh-048'],
    ['普陀区', 'store-sh-050'], ['上海市', 'store-sh-001'], ['5F', 'store-sh-003'],
    ['6F', 'store-sh-022'], ['B2', 'store-sh-044'], ['1F', 'store-sh-001'],
    ['san', 'store-sh-001'], ['maoshouwu', 'store-sh-004'], ['manhun', 'store-sh-014'],
    ['官方周边', 'store-sh-001'], ['官方周边', 'store-sh-028'], ['盲盒', 'store-sh-028'],
  ];
  for (const [q, id] of storeCases) {
    assert.ok(storeIds(q).includes(id), '门店 ' + q + ' 应命中 ' + id);
  }
  const boxCases = [
    ['24.0', 'box-pass-24'], ['26.0', 'box-pass-26'], ['43.0', 'box-pass-43'],
    ['44.0', 'box-pass-44'], ['52.0', 'box-pass-52'], ['55.0', 'box-pass-55'],
    ['56.0', 'box-pass-56'], ['第24弹', 'box-pass-24'], ['第26弹', 'box-pass-26'],
    ['第43弹', 'box-pass-43'], ['第44弹', 'box-pass-44'], ['第55弹', 'box-pass-55'],
    ['第56弹', 'box-pass-56'], ['亚克力挂件', 'box-pass-52'], ['通行认证', 'box-pass-56'],
    ['明日方舟 通行认证 56', 'box-pass-56'], ['再贩', 'box-pass-24'], ['再版', 'box-pass-44'],
  ];
  for (const [q, id] of boxCases) {
    assert.ok(boxIds(q).includes(id), '盒号 ' + q + ' 应命中 ' + id);
  }
  assert.ok(storeCases.length + boxCases.length >= 50);
});

test('迁址后真实数据：旧路名不命中现址，百联ZX造趣场 1F 命中 store-sh-049', () => {
  // 真实公开数据中 store-sh-049 已迁至百联ZX造趣场 1F；旧址路名不应再引导用户前往旧址。
  assert.ok(!storeIds('大学路').includes('store-sh-049'));
  assert.ok(storeIds('百联ZX造趣场').includes('store-sh-049'));
  assert.ok(storeIds('上海五角场').includes('store-sh-049'));
  assert.ok(storeIds('1F Animate').includes('store-sh-049'));
  const store = stores.find((x) => x.id === 'store-sh-049');
  assert.equal(store.name, 'Animate 上海五角场（百联ZX造趣场店）');
  assert.equal(store.mall, '百联ZX造趣场');
  assert.equal(store.floor, '1F');
  assert.equal(store.address, '上海市杨浦区四平路2500号百联ZX造趣场1F');
  assert.equal(store.arknights_level, 'unknown');
  assert.deepEqual(store.product_types, ['official_goods']);
  assert.equal(store.verification, 'reviewed');

  // 旧“大学路”业务历史检索能力保留在合成 fixture，不改变真实现址数据。
  const synthetic = [{
    id: 'store-sh-999',
    name: 'Animate（大学路店）',
    city: 'shanghai',
    city_name: '上海',
    mall: '大学路',
    floor: '待确认',
    address: '上海市杨浦区大学路（旧址）',
    latitude: 31.3022415,
    longitude: 121.5065611,
    coordinate_system: 'GCJ-02',
    coordinate_precision: 'area',
    status: 'moved',
    arknights_level: 'unknown',
    product_types: ['official_goods'],
    verification: 'reviewed',
    last_verified_at: '2026-12-30',
    updated_at: '2026-12-30T00:00:00Z',
    sources: [{ type: 'official_site', title: 'animate 迁址公告', url: 'https://www.animate.co.jp/zh-sc/news/23025/', accessed_at: '2026-12-30' }],
    notes: '旧址记录，已迁至百联ZX造趣场 1F，不代表现址。',
  }];
  assert.deepEqual(search.searchStores(synthetic, '大学路').map((x) => x.id), ['store-sh-999']);
  assert.deepEqual(search.searchStores(synthetic, '大学路旧址').map((x) => x.id), ['store-sh-999']);
});
