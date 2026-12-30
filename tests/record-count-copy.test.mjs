import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import {
  createWxMock,
  flush,
  loadBundled,
  loadPage,
} from './helpers/miniprogram-harness.mjs';

const require = createRequire(import.meta.url);
const HERE = path.dirname(fileURLToPath(import.meta.url));
const MINI = path.resolve(HERE, '../miniprogram');
const { recordCountText } = require('../miniprogram/utils/record-copy.js');

function readWxml(rel) {
  return fs.readFileSync(path.join(MINI, rel), 'utf8');
}

test('记录数文案：混合来源条目汇总只显示“N 条记录”，无记录显示“暂无记录”', () => {
  assert.equal(recordCountText(1), '1 条记录');
  assert.equal(recordCountText(2), '2 条记录');
  assert.equal(recordCountText(3), '3 条记录');
  assert.equal(recordCountText(0), '暂无记录');
  assert.equal(recordCountText(undefined), '暂无记录');
  assert.equal(recordCountText(null), '暂无记录');
  for (const value of [0, 1, 2, 3, 19]) {
    assert.doesNotMatch(recordCountText(value), /目击/);
  }
});

test('附近列表卡片：混合来源门店展示记录总数，不再以“目击”汇总', async () => {
  const bundled = loadBundled();
  const stores = bundled.cities.shanghai.stores;
  const mixed = stores.find((s) => s.observation_count > 0);
  const zero = stores.find((s) => s.observation_count === 0);
  assert.ok(mixed, '应存在有记录门店样本');
  assert.ok(zero, '应存在无记录门店样本');

  const { page } = loadPage('pages/nearby/nearby.js', {
    wxMock: createWxMock({}),
    config: { dataBaseUrl: '' },
  });
  page.onLoad();
  await flush(3);
  assert.ok(page.data.stores.length > 0);
  const byId = Object.fromEntries(page.data.stores.map((s) => [s.id, s]));
  assert.equal(byId[mixed.id].recordText, `${mixed.observation_count} 条记录`);
  assert.equal(byId[zero.id].recordText, '暂无记录');
  assert.ok(
    page.data.stores.every(
      (s) =>
        s.recordText ===
        (s.observation_count > 0 ? `${s.observation_count} 条记录` : '暂无记录')
    ),
    '附近页每张卡片的记录数应与 observation_count 一致'
  );
  assert.ok(
    page.data.stores.every((s) => !/目击/.test(s.recordText)),
    '附近卡片记录数不应再使用“目击”措辞'
  );

  const wxml = readWxml('pages/nearby/nearby.wxml');
  assert.match(wxml, /\{\{item\.observation_count \? item\.recordText : item\.productsText\}\}/);
  assert.doesNotMatch(wxml, /条目击/);
  assert.match(wxml, /以上记录非实时库存/);
});

test('搜索页列表卡片：门店结果与盒号关联门店展示“N 条记录”，筛选逻辑不变', async () => {
  const bundled = loadBundled();
  const stores = bundled.cities.shanghai.stores;
  const zero = stores.find((s) => s.observation_count === 0);
  assert.ok(zero, '应存在无记录门店样本');

  const { page } = loadPage('pages/search/search.js', {
    wxMock: createWxMock({}),
    config: { dataBaseUrl: '' },
  });
  page.onLoad();
  await flush(4);
  assert.ok(page.data.stores.length > 0);
  assert.ok(
    page.data.stores.every(
      (s) =>
        s.observationText ===
        (s.observation_count > 0 ? `${s.observation_count} 条记录` : '暂无记录')
    ),
    '搜索门店卡片的记录数应与 observation_count 一致'
  );

  // 既有筛选/搜索逻辑不受文案调整影响
  page.onInput({ detail: { value: '百联ZX' } });
  assert.ok(page.data.stores.length >= 1);
  assert.ok(
    page.data.stores.every((s) => s.mall.includes('百联ZX') || s.address.includes('百联'))
  );
  page.onInput({ detail: { value: zero.name.slice(0, 3) } });
  assert.ok(page.data.stores.some((s) => s.id === zero.id), '无记录门店仍可被搜索到');
  const hitZero = page.data.stores.find((s) => s.id === zero.id);
  assert.equal(hitZero.observationText, '暂无记录');

  page.switchMode({ currentTarget: { dataset: { mode: 'box' } } });
  page.onInput({ detail: { value: '54.0' } });
  assert.equal(page.data.boxes.length, 1);
  page.selectBox({ currentTarget: { dataset: { id: 'box-pass-54' } } });
  assert.ok(page.data.boxStores.length > 0);
  assert.ok(
    page.data.boxStores.every(
      (s) =>
        s.observationText ===
        (s.observation_count > 0 ? `${s.observation_count} 条记录` : '暂无记录')
    ),
    '盒号关联门店卡片的记录数应与 observation_count 一致'
  );

  const wxml = readWxml('pages/search/search.wxml');
  assert.match(wxml, /store-meta">\{\{item\.observationText\}\}/);
  assert.match(wxml, /\{\{item\.locationText\}\} · \{\{item\.observationText\}\}/);
  assert.doesNotMatch(wxml, /条目击|暂无目击/);
  assert.match(wxml, /查看相关门店/);
});

test('来源页统计：混合来源汇总使用“N 条记录”中性文案，不再称“目击”', async () => {
  const { page } = loadPage('pages/sources/sources.js', {
    wxMock: createWxMock({}),
    config: { dataBaseUrl: '' },
  });
  page.onLoad();
  await flush(3);
  assert.equal(page.data.loading, false);
  assert.ok(page.data.storeCount > 0);
  assert.ok(page.data.observationCount >= 0);
  const wxml = readWxml('pages/sources/sources.wxml');
  assert.match(wxml, /\{\{storeCount\}\} 家门店 · \{\{observationCount\}\} 条记录/);
  assert.doesNotMatch(wxml, /条目击|目击时效分级|目击只代表见过/);
  assert.match(wxml, /记录时效分级/);
  assert.match(wxml, /记录反映当时的情况，不等于现在有现货，到店前请先确认。/);
  assert.match(wxml, /门店位置用于地图标记和导航/);
});
