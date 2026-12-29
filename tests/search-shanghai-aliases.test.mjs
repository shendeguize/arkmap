import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const search = require('../miniprogram/utils/search.js');
const bundled = require('../miniprogram/data/bundled.js');

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const VISIBLE_VERIFICATIONS = new Set(['corroborated', 'reviewed', 'published', 'dormant']);

const stores = bundled.cities.shanghai.stores;

function storeIds(query, list = stores) {
  return search.searchStores(list, query).map((s) => s.id).sort();
}

// 从原始 data/stores 独立派生可见门店，避免写死完整生产名单阻碍数据增长。
function deriveVisibleStores() {
  const dir = path.join(ROOT, 'data/stores');
  return fs
    .readdirSync(dir)
    .filter((name) => name.endsWith('.json'))
    .map((name) => JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8')))
    .filter(
      (store) =>
        store.city === 'shanghai' &&
        store.status !== 'closed' &&
        VISIBLE_VERIFICATIONS.has(store.verification)
    )
    .sort((a, b) => a.id.localeCompare(b.id));
}

const visibleStores = deriveVisibleStores();
const zaoquIds = visibleStores
  .filter((store) => /百联ZX造趣场/.test(`${store.mall || ''} ${store.address || ''}`))
  .map((store) => store.id)
  .sort();
const zaoquMenggouIds = visibleStores
  .filter(
    (store) =>
      /萌购/.test(store.name || '') &&
      /百联ZX造趣场/.test(`${store.mall || ''} ${store.address || ''}`)
  )
  .map((store) => store.id)
  .sort();
const wjcSanyueshouIds = visibleStores
  .filter(
    (store) =>
      /三月兽/.test(store.name || '') &&
      /五角场|百联ZX造趣场/.test(`${store.mall || ''} ${store.address || ''}`)
  )
  .map((store) => store.id)
  .sort();
const litangwuIds = visibleStores
  .filter((store) => /莉糖屋/.test(store.name || ''))
  .map((store) => store.id)
  .sort();

const fixtures = [
  {
    id: 'fx-dimei',
    name: '秋子谷子店（迪美店）',
    mall: '迪美购物中心',
    address: '上海市黄浦区人民大道221号迪美购物中心B1',
    floor: 'B1',
    product_types: ['official_goods'],
  },
  {
    id: 'fx-huafeng',
    name: '华盛街小店',
    mall: '华盛小亭',
    address: '上海市黄浦区人民广场地下华盛街',
    floor: 'B1',
    product_types: ['official_goods'],
  },
  {
    id: 'fx-bailian100',
    name: '多摩万事屋（第一百货店）',
    mall: '第一百货商业中心C馆',
    address: '上海市黄浦区南京东路830号第一百货商业中心C馆4F',
    floor: '4F',
    product_types: ['official_goods'],
  },
  {
    id: 'fx-dimei-m3',
    name: '漫魂（迪美M³店）',
    mall: '118广场（迪美M³）',
    address: '上海市普陀区金沙江路1685号118广场1楼',
    floor: '1F',
    product_types: ['official_goods'],
  },
  {
    id: 'fx-wjc-zaoqu',
    name: '三月兽（百联ZX造趣场店）',
    mall: '百联ZX造趣场',
    address: '上海市杨浦区百联ZX造趣场',
    floor: '1F',
    product_types: ['official_goods'],
  },
  {
    id: 'fx-njd-chuangqu',
    name: '三月兽（百联ZX创趣场店）',
    mall: '百联ZX创趣场',
    address: '上海市黄浦区南京东路340-372号百联ZX创趣场',
    floor: '1F',
    product_types: ['official_goods'],
  },
];

test('人广/人民广场命中人民广场商圈，不把迪美M³当成人广', () => {
  for (const q of ['人广', '人民广场']) {
    const hits = storeIds(q);
    assert.ok(hits.includes('store-sh-010'), q + ' 应命中新世界城门店');
    assert.ok(!hits.includes('store-sh-050'), q + ' 不应命中普陀迪美M³');
    assert.ok(!hits.includes('store-sh-001'), q + ' 不应命中南京东路百联ZX创趣场');
  }
  for (const q of ['人广', '人民广场']) {
    const hits = storeIds(q, fixtures);
    assert.ok(hits.includes('fx-dimei'), q + ' 应命中迪美购物中心');
    assert.ok(hits.includes('fx-huafeng'), q + ' 应命中华盛小亭/华盛街');
    assert.ok(hits.includes('fx-bailian100'), q + ' 应命中第一百货');
    assert.ok(!hits.includes('fx-dimei-m3'), q + ' 不应命中迪美M³');
  }
});

test('华盛小亭、华盛街、迪美购物中心、第一百货按 mall/address 匹配商圈', () => {
  const all = [...stores, ...fixtures];
  assert.ok(storeIds('华盛小亭', all).includes('fx-huafeng'));
  assert.ok(storeIds('华盛街', all).includes('fx-huafeng'));
  assert.deepEqual(storeIds('迪美购物中心', all), ['fx-dimei']);
  assert.deepEqual(storeIds('第一百货', all), ['fx-bailian100']);
  assert.ok(storeIds('迪美', all).includes('fx-dimei-m3'), '迪美本身仍可搜到迪美M³');
  assert.ok(!storeIds('华盛小亭', all).includes('fx-dimei-m3'), '不应命中迪美M³');
  assert.ok(storeIds('新世界城', all).includes('store-sh-010'));
  assert.ok(!storeIds('新世界城', all).includes('fx-dimei-m3'));
});

test('五角场匹配百联ZX造趣场/五角场万达，不与南京东路百联ZX创趣场混淆', () => {
  const all = [...stores, ...fixtures];
  assert.ok(storeIds('五角场', all).includes('fx-wjc-zaoqu'));
  assert.ok(storeIds('五角场', all).includes('store-sh-048'));
  assert.ok(storeIds('五角场', all).includes('store-sh-053'), '五角场应命中真实数据百联ZX造趣场门店');
  assert.deepEqual(
    storeIds('百联ZX造趣场', all).filter((id) => id === 'fx-wjc-zaoqu' || id === 'store-sh-053').sort(),
    ['fx-wjc-zaoqu', 'store-sh-053']
  );
  for (const q of ['五角场', '百联ZX造趣场']) {
    const hits = storeIds(q, all);
    assert.ok(!hits.includes('fx-njd-chuangqu'), q + ' 不应命中南京东路百联ZX创趣场');
    assert.ok(!hits.includes('store-sh-001'), q + ' 不应命中南京东路百联ZX创趣场（bundled）');
  }
  assert.ok(storeIds('五角场万达', all).includes('store-sh-048'));
  assert.ok(!storeIds('百联ZX创趣场', all).includes('fx-wjc-zaoqu'), '百联ZX创趣场不应误命中造趣场');
  assert.ok(storeIds('百联ZX创趣场', all).includes('store-sh-001'), '百联ZX创趣场仍命中南京东路门店');
});

test('同店多词：百联/五角场/萌购组合严格匹配全部造趣场门店，不同门店词不拼接', () => {
  assert.ok(zaoquIds.includes('store-sh-053'), '真实数据应包含百联ZX造趣场门店');
  for (const q of ['百联 五角场', '五角场 百联']) {
    assert.deepEqual(storeIds(q), zaoquIds, q + ' 应严格匹配全部百联ZX造趣场门店（不写死数量）');
    const hits = storeIds(q);
    assert.ok(hits.includes('store-sh-053'), q + ' 应命中造趣场萌购');
    assert.ok(!hits.includes('store-sh-001'), q + ' 不应命中南京东路百联ZX创趣场');
    assert.ok(!hits.includes('store-sh-048'), q + ' 不应命中五角场万达');
    assert.ok(!hits.includes('store-sh-050'), q + ' 不应命中迪美M³');
  }
  for (const q of ['五角场 萌购']) {
    assert.deepEqual(storeIds(q), zaoquMenggouIds, q + ' 应准确匹配造趣场萌购门店');
    assert.ok(storeIds(q).includes('store-sh-053'));
  }
  assert.deepEqual(storeIds('五角场 三月兽'), wjcSanyueshouIds);
  assert.ok(storeIds('五角场 三月兽').includes('store-sh-048'));
  assert.deepEqual(storeIds('人广 莉糖屋'), litangwuIds);
  assert.ok(storeIds('人广 莉糖屋').includes('store-sh-052'));
  for (const q of ['五角场 三月兽', '人广 莉糖屋']) {
    const hits = storeIds(q);
    assert.ok(!hits.includes('store-sh-001'), q + ' 不应命中南京东路百联ZX创趣场');
    assert.ok(!hits.includes('store-sh-050'), q + ' 不应命中迪美M³');
  }
  for (const q of ['百联 新世界城', '五角场 新世界城']) {
    assert.deepEqual(storeIds(q), [], q + ' 不同门店词语不应拼接命中');
  }
});

test('造趣场多门店 fixture：组合词按同店 AND 严格匹配全部符合条件门店，不串南京东路/五角场万达', () => {
  const base = [
    { id: 'fx-chuangqu', name: '三月兽（百联ZX创趣场店）', mall: '百联ZX创趣场', address: '上海市黄浦区南京东路340-372号百联ZX创趣场' },
    { id: 'fx-wjc-wanda', name: '三月兽（五角场万达广场店）', mall: '五角场万达广场', address: '上海市杨浦区邯郸路600号五角场万达广场' },
  ];
  const one = [
    ...base,
    { id: 'fx-zaoqu-a', name: '萌购（百联ZX造趣场店）', mall: '百联ZX造趣场', address: '上海市杨浦区四平路2500号百联ZX造趣场L2-Z202' },
  ];
  for (const q of ['百联 五角场', '五角场 百联', '五角场 萌购']) {
    assert.deepEqual(storeIds(q, one), ['fx-zaoqu-a'], q + ' 单造趣场 fixture 只命中造趣场');
  }
  const two = [
    ...one,
    { id: 'fx-zaoqu-b', name: '多摩万事屋（百联ZX造趣场店）', mall: '百联ZX造趣场', address: '上海市杨浦区四平路2500号百联ZX造趣场L3' },
    { id: 'fx-zaoqu-other', name: '独立小店', mall: '百联ZX造趣场', address: '上海市杨浦区四平路2500号百联ZX造趣场L4' },
  ];
  for (const q of ['百联 五角场', '五角场 百联']) {
    assert.deepEqual(storeIds(q, two), ['fx-zaoqu-a', 'fx-zaoqu-b', 'fx-zaoqu-other'], q + ' 多造趣场门店应全部命中且顺序稳定（按 id 排序）');
  }
  assert.deepEqual(storeIds('五角场 萌购', two), ['fx-zaoqu-a'], '萌购只命中对应造趣场门店');
});
