import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const GUIDE_SOURCE = fs.readFileSync(path.join(ROOT, 'review/guide-data.js'), 'utf8');
const require = createRequire(import.meta.url);
const national = require('../miniprogram/utils/national.js');

function makeStorage() {
  const map = new Map();
  return { getItem: (k) => (map.has(k) ? map.get(k) : null), setItem: (k, v) => map.set(k, String(v)), removeItem: (k) => map.delete(k) };
}

function loadGuide() {
  const storage = makeStorage();
  const fetchImpl = () => Promise.reject(new Error('offline'));
  const window = {
    document: { baseURI: 'https://example.test/arkmap/review/' },
    localStorage: storage,
    ARKMAP_GUIDE_TIMEOUT_MS: 120,
    ARKMAP_GUIDE_OPTIONAL_GRACE_MS: 15,
  };
  const run = new Function(
    'window', 'document', 'localStorage', 'fetch', 'URL', 'AbortController', 'setTimeout', 'clearTimeout',
    GUIDE_SOURCE
  );
  run(window, window.document, storage, fetchImpl, URL, AbortController, setTimeout, clearTimeout);
  return window.ArkData;
}

function allData() {
  const stores = national.allStores();
  const boxes = national.boxes();
  const observations = [];
  for (const city of national.listCities()) {
    const pkg = national.city(city.id).cityPkg;
    if (Array.isArray(pkg.observations)) observations.push(...pkg.observations);
  }
  return { version: national.version(), stores, boxes, observations };
}

const ArkData = loadGuide();
const DATA = allData();
const storeHits = (q) => ArkData.search(DATA, q);
const storeIds = (q) => storeHits(q).map((s) => s.id);
const boxIds = (q) => ArkData.searchBoxes(DATA.boxes, q).map((b) => b.id);

test('三丽鸥品牌别名同集 42 家，全角与大小写等价且保留原顺序', () => {
  const expected = DATA.stores
    .filter((s) => /sanrio|三丽鸥/i.test(s.name))
    .map((s) => s.id)
    .sort();
  assert.equal(expected.length, 42, '全国快照三丽鸥门店应为 42 家');
  for (const q of ['Sanrio', 'ＳＡＮＲＩＯ', 'sanrio', '三丽鸥']) {
    const hits = storeHits(q);
    assert.deepEqual(hits.map((s) => s.id).sort(), expected, q + ' 应命中同一组 42 家门店');
    assert.deepEqual(hits.map((s) => s.id), storeIds('三丽鸥'), q + ' 不改变排序');
  }
});

test('宝可梦 / Pokémon 别名同集 29 家，含重音与全角写法', () => {
  const expected = DATA.stores
    .filter((s) => /pok[eé]mon|宝可梦/i.test(s.name))
    .map((s) => s.id)
    .sort();
  assert.equal(expected.length, 29, '全国快照宝可梦门店应为 29 家');
  for (const q of ['Pokémon', 'Pokemon', 'ＰＯＫＥＭＯＮ', 'pokemon', '宝可梦']) {
    assert.deepEqual(storeHits(q).map((s) => s.id).sort(), expected, q + ' 应命中同一组 29 家门店');
  }
});

test('animate / 安利美特同集 7 家；AKIBA GO 全半角与 akibago 同集 2 家', () => {
  const animateExpected = DATA.stores
    .filter((s) => /animate|安利美特/i.test(s.name))
    .map((s) => s.id)
    .sort();
  assert.equal(animateExpected.length, 7);
  for (const q of ['animate', 'Animate', '安利美特']) {
    assert.deepEqual(storeHits(q).map((s) => s.id).sort(), animateExpected, q + ' 应命中同一组 7 家门店');
  }
  const akibaExpected = DATA.stores
    .filter((s) => /akiba\s*go/i.test(s.name))
    .map((s) => s.id)
    .sort();
  assert.equal(akibaExpected.length, 2);
  for (const q of ['AKIBA GO', 'ＡＫＩＢＡ　ＧＯ', 'akibago']) {
    assert.deepEqual(storeHits(q).map((s) => s.id).sort(), akibaExpected, q + ' 应命中同一组 2 家门店');
  }
});

test('全角盒号 ５４．０　怪奇 与 54.0 怪奇 一致，不误匹配 540，保留分店日期', () => {
  assert.deepEqual(boxIds('５４．０　怪奇'), ['box-pass-54']);
  assert.deepEqual(boxIds('54.0 怪奇'), ['box-pass-54']);
  assert.deepEqual(boxIds('540'), [], '540 不得匹配 54.0');
  assert.deepEqual(storeIds('540'), []);
  assert.deepEqual(storeIds('５４．０　怪奇').sort(), ['store-sh-051', 'store-sh-054']);
  assert.deepEqual(storeIds('５４．０　怪奇'), storeIds('54.0 怪奇'), '全角查询不改变排序');
  assert.equal(ArkData.latestBoxObservedAt(DATA.stores.find((s) => s.id === 'store-sh-051'), 'box-pass-54', DATA.observations), '2026-12-14');
  assert.equal(ArkData.latestBoxObservedAt(DATA.stores.find((s) => s.id === 'store-sh-054'), 'box-pass-54', DATA.observations), '2026-11-08');
});

test('品牌别名与城市组合：Sanrio 北京 与 北京 三丽鸥 同集 5 家，不串其他城市', () => {
  const expected = DATA.stores
    .filter((s) => s.city === 'beijing' && /sanrio|三丽鸥/i.test(s.name))
    .map((s) => s.id)
    .sort();
  assert.equal(expected.length, 5);
  assert.deepEqual(storeIds('Sanrio 北京').slice().sort(), expected);
  assert.deepEqual(storeIds('北京 三丽鸥').slice().sort(), expected);
  assert.deepEqual(storeIds('Sanrio 北京'), storeIds('北京 三丽鸥'), '组合查询顺序一致');
  assert.deepEqual(storeIds('安利美特 北京'), ['store-bj-003']);
  assert.deepEqual(storeIds('animate 北京'), ['store-bj-003']);
  assert.deepEqual(storeIds('宝可梦 上海').length, 3);
});

test('品牌别名不误匹配地址、商场、目击正文或其他品牌', () => {
  const fake = {
    version: 'test',
    boxes: [],
    observations: [
      {
        id: 'obs-test-1',
        store_id: 'store-sh-999',
        observed_at: '2026-12-30',
        box_ids: [],
        notes: 'Sanrio 宝可梦 animate AKIBA GO 安利美特',
        source_type: 'official_account',
        source_url: 'example.test/1',
      },
    ],
    stores: [
      {
        id: 'store-sh-999',
        name: '普通谷店',
        city: 'shanghai',
        city_name: '上海',
        mall: 'Sanrio 商场',
        floor: '1F',
        address: '上海市三丽鸥路1号 Pokémon 大厦 animate 广场',
        status: 'open',
        arknights_level: 'unknown',
        product_types: ['official_goods'],
        verification: 'reviewed',
        last_verified_at: '2026-12-30',
        updated_at: '2026-12-30T00:00:00Z',
        source_count: 1,
        observation_count: 1,
        box_ids: [],
      },
    ],
  };
  for (const q of ['Sanrio', 'ＳＡＮＲＩＯ', '三丽鸥', 'Pokémon', '宝可梦', 'animate', '安利美特', 'AKIBA GO', 'akibago']) {
    assert.deepEqual(ArxSearch(fake, q), [], q + ' 不得从地址/商场/目击正文误命中');
  }
  function ArxSearch(d, q) {
    return ArkData.search(d, q).map((s) => s.id);
  }
  for (const q of ['Sanrio', '宝可梦', 'animate']) {
    assert.deepEqual(boxIds(q), [], q + ' 品牌词不误派生盒号目录');
  }
  for (const s of storeHits('Sanrio')) {
    assert.match(s.name, /sanrio|三丽鸥/i, '三丽鸥结果均来自明确店名');
  }
  for (const s of storeHits('宝可梦')) {
    assert.match(s.name, /pok[eé]mon|宝可梦/i, '宝可梦结果均来自明确店名');
  }
  for (const s of storeHits('animate')) {
    assert.match(s.name, /animate|安利美特/i, 'animate 结果均来自明确店名');
  }
});

test('无空格城市与品牌连写：真实快照数量与等价查询', () => {
  const beijingSanrio = DATA.stores
    .filter((s) => s.city === 'beijing' && /sanrio|三丽鸥/i.test(s.name))
    .map((s) => s.id)
    .sort();
  assert.equal(beijingSanrio.length, 5, '北京三丽鸥应为 5 家');
  for (const q of ['北京Sanrio', 'Sanrio北京', '北京三丽鸥', '三丽鸥北京', '北京市Sanrio', 'Sanrio北京市']) {
    assert.deepEqual(storeIds(q).slice().sort(), beijingSanrio, q + ' 应等同城市+品牌分词');
    assert.deepEqual(storeIds(q), storeIds('北京 三丽鸥'), q + ' 不改变排序');
  }
  const shanghaiPokemon = DATA.stores
    .filter((s) => s.city === 'shanghai' && /pok[eé]mon|宝可梦/i.test(s.name))
    .map((s) => s.id)
    .sort();
  assert.equal(shanghaiPokemon.length, 3, '上海宝可梦应为 3 家');
  for (const q of ['Pokémon上海', 'Pokemon上海', '上海Pokémon', '上海宝可梦', '宝可梦上海', '上海POKEMON']) {
    assert.deepEqual(storeIds(q).slice().sort(), shanghaiPokemon, q + ' 应等同上海+宝可梦分词');
  }
  const gzAnimate = DATA.stores
    .filter((s) => s.city === 'guangzhou' && /animate|安利美特/i.test(s.name))
    .map((s) => s.id)
    .sort();
  assert.equal(gzAnimate.length, 1, '广州安利美特应为 1 家');
  for (const q of ['安利美特广州', '广州安利美特', 'animate广州', '广州animate']) {
    assert.deepEqual(storeIds(q).slice().sort(), gzAnimate, q + ' 应等同广州+animate 分词');
  }
  const shAngo = DATA.stores
    .filter((s) => s.city === 'shanghai' && /akiba\s*go/i.test(s.name))
    .map((s) => s.id)
    .sort();
  assert.equal(shAngo.length, 2, '上海 AKIBA GO 应为 2 家');
  for (const q of ['上海AKIBA GO', 'AKIBA GO上海', '上海akibago', 'akibago上海', '上海 akiba go']) {
    assert.deepEqual(storeIds(q).slice().sort(), shAngo, q + ' 应等同上海+AKIBA GO 分词');
  }
  assert.deepEqual(storeIds('上海Animated'), [], 'Animated 不是 animate，不误命中');
  assert.deepEqual(storeIds('北京Pokemon店'), [], '品牌后接其他字不误拆');
  assert.deepEqual(storeIds('北京路'), ['store-gz-011'], '北京路仍是完整街道查询');
  assert.deepEqual(storeIds('南京东路').length, 11, '南京东路普通地址查询保留');
  const original = '北京Sanrio';
  storeHits(original);
  assert.equal(original, '北京Sanrio', '不改动原始查询');
});

test('合成回归：品牌整体边界、重音折叠与多词品牌', () => {
  const base = {
    id: 'store-test-1',
    name: '',
    city: 'shanghai',
    city_name: '上海',
    mall: '',
    floor: '1F',
    address: '上海市测试路1号',
    status: 'open',
    arknights_level: 'unknown',
    product_types: ['official_goods'],
    verification: 'reviewed',
    last_verified_at: '2026-12-30',
    updated_at: '2026-12-30T00:00:00Z',
    source_count: 1,
    observation_count: 0,
    box_ids: [],
  };
  const withName = (name, extra) => ({ version: 'test', boxes: [], observations: [], stores: [{ ...base, name, ...(extra || {}) }] });
  const hit = (name, q) => ArkData.search(withName(name), q).map((s) => s.id);

  for (const q of ['Sanrio', '三丽鸥', 'ＳＡＮＲＩＯ', 'sanrio']) {
    assert.deepEqual(hit('三丽鸥（合成店）', q), ['store-test-1'], q + ' 命中三丽鸥店名');
    assert.deepEqual(hit('Sanrio 合成店', q), ['store-test-1'], q + ' 命中 Sanrio 店名');
  }
  for (const q of ['Animated', 'Animated 上海店', 'xAnimate', 'animate2', 'SanrioAnimated']) {
    assert.deepEqual(hit('Animated', q), q === 'Animated' ? ['store-test-1'] : [], q + ' 仅整体品牌词命中');
  }
  for (const q of ['Sanrio', '三丽鸥', 'animate', '安利美特']) {
    assert.deepEqual(hit('Animated', q), [], q + ' 不误命中 Animated');
    assert.deepEqual(hit('普通店 Animated', q), [], q + ' 不误命中普通店 Animated');
  }
  for (const q of ['Pokémon', 'Pokemon', 'POKÉMON', 'POKÈMON', 'POKÊMON', 'POKËMON', '宝可梦']) {
    assert.deepEqual(hit('Pokémon Center 合成店', q), ['store-test-1'], q + ' 重音折叠且品牌后接空格单词仍命中');
    assert.deepEqual(hit('宝可梦官方卡牌道馆（合成）', q), ['store-test-1'], q + ' 命中宝可梦店名');
  }
  assert.deepEqual(hit('Café 合成店', 'cafe'), [], '重音折叠不污染其他词');
  assert.deepEqual(hit('Pokémon Center 合成店', 'Pokemon上海'), ['store-test-1'], '无空格城市+重音品牌');
  assert.deepEqual(hit('Pokémon Center 合成店', '上海Pokemon'), ['store-test-1'], '城市在前+无空格品牌');
  for (const q of ['AKIBA GO', 'ＡＫＩＢＡ　ＧＯ', 'akibago', 'Akiba Go', 'akiba go']) {
    assert.deepEqual(hit('AKIBA GO（合成店）', q), ['store-test-1'], q + ' 多词品牌全半角等价');
    assert.deepEqual(hit('akibago 合成店', q), ['store-test-1'], q + ' 连写店名等价');
    assert.deepEqual(hit('AKIBA 合成店', q), [], q + ' 缺少 GO 不命中');
  }
  assert.deepEqual(hit('AKIBA GO（合成店）', '上海AKIBA GO'), ['store-test-1'], '城市+多词品牌连写');
  assert.deepEqual(hit('AKIBA GO（合成店）', 'AKIBA GO上海'), ['store-test-1'], '多词品牌+城市连写');
  assert.deepEqual(hit('AKIBA GO（合成店）', '上海akibago'), ['store-test-1'], '城市+akibago 连写');
  assert.deepEqual(hit('普通店 Animated', '上海Sanrio'), [], '城市+品牌连写不误命中 Animated');
  assert.deepEqual(hit('Animated 上海', '上海animate'), [], '城市+animate 连写不误命中 Animated');
});
