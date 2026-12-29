import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { createWxMock, flush, loadPage } from './helpers/miniprogram-harness.mjs';

const require = createRequire(import.meta.url);
const search = require('../miniprogram/utils/search.js');
const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const MINI = path.resolve(HERE, '../miniprogram');
const SEARCH_WXML = fs.readFileSync(path.join(MINI, 'pages/search/search.wxml'), 'utf8');

const VISIBLE_VERIFICATIONS = new Set(['corroborated', 'reviewed', 'published', 'dormant']);

function readJsonDir(relativeDir) {
  const dir = path.join(ROOT, relativeDir);
  return fs
    .readdirSync(dir)
    .filter((name) => name.endsWith('.json'))
    .sort()
    .map((name) => JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8')));
}

function deriveVisibleStores() {
  return readJsonDir('data/stores')
    .filter(
      (store) =>
        store.city === 'shanghai' &&
        store.status !== 'closed' &&
        VISIBLE_VERIFICATIONS.has(store.verification)
    )
    .sort((a, b) => a.id.localeCompare(b.id));
}

function deriveBoxStoreIds(boxId) {
  const visibleStores = deriveVisibleStores();
  const observations = readJsonDir('data/observations');
  const storeIds = new Set();
  for (const store of visibleStores) {
    if (Array.isArray(store.box_ids) && store.box_ids.includes(boxId)) {
      storeIds.add(store.id);
    }
  }
  for (const obs of observations) {
    if (Array.isArray(obs.box_ids) && obs.box_ids.includes(boxId)) {
      storeIds.add(obs.store_id);
    }
  }
  return visibleStores.filter((store) => storeIds.has(store.id)).map((store) => store.id);
}

const SINGLE_STORE_CITY_FIXTURE = {
  stores: [
    { id: 'store-sh-051', box_ids: ['box-pass-54'] },
    { id: 'store-sh-001', box_ids: ['box-pass-52'] },
  ],
  observations: [
    { id: 'obs-a', store_id: 'store-sh-051', box_ids: ['box-pass-54'] },
    { id: 'obs-b', store_id: 'store-sh-001', box_ids: ['box-pass-52'] },
  ],
};

const MULTI_STORE_CITY_FIXTURE = {
  stores: [
    { id: 'store-sh-051', box_ids: ['box-pass-54'] },
    { id: 'store-sh-054', box_ids: ['box-pass-54'] },
    { id: 'store-sh-028', box_ids: ['box-pass-54', 'box-pass-52'] },
    { id: 'store-sh-001', box_ids: ['box-pass-52'] },
    { id: 'store-sh-000', box_ids: [] },
  ],
  observations: [
    { id: 'obs-1', store_id: 'store-sh-051', box_ids: ['box-pass-54'] },
    { id: 'obs-2', store_id: 'store-sh-051', box_ids: ['box-pass-54'] },
    { id: 'obs-3', store_id: 'store-sh-054', box_ids: ['box-pass-54'] },
    { id: 'obs-4', store_id: 'store-sh-028', box_ids: ['box-pass-54', 'box-pass-52'] },
    { id: 'obs-5', store_id: 'store-sh-001', box_ids: ['box-pass-52'] },
    { id: 'obs-6', store_id: 'store-sh-999', box_ids: ['box-pass-54'] },
    { id: 'obs-7', store_id: 'store-sh-000', box_ids: ['box-pass-24'] },
  ],
};

function count(text, part) {
  if (!part) return 0;
  return text.split(part).length - 1;
}

async function loadSearchPage(options = {}) {
  const mock = createWxMock(options.wxOptions || {});
  const loaded = loadPage('pages/search/search.js', {
    wxMock: mock,
    config: { dataBaseUrl: '' },
  });
  loaded.page.onLoad();
  await flush(4);
  return loaded;
}

test('搜索页盒号卡片：只渲染一个列表，选中态复用原卡，标题/状态/动作不重复', () => {
  const wxml = SEARCH_WXML;
  const boxLoopStart = wxml.indexOf('<view\n        wx:for="{{boxes}}"');
  assert.ok(boxLoopStart >= 0, '应存在盒号列表循环');
  const boxBlock = wxml.slice(boxLoopStart);
  assert.equal(
    (wxml.match(/wx:for="\{\{boxes\}\}"/g) || []).length,
    1,
    '盒号结果只应有一个卡片列表'
  );
  assert.equal(
    (wxml.match(/class="card box-card card-press/g) || []).length,
    1,
    '盒号卡片只能由原列表循环渲染，不应额外渲染独立的 selected-box 卡片'
  );
  assert.doesNotMatch(
    wxml,
    /class="card selected-box"/,
    '选中卡不得脱离盒号列表单独渲染'
  );
  assert.doesNotMatch(
    boxBlock,
    /selectedBox\.(?:box_no|series|name|statusLabel)/,
    '展开区不得重复渲染标题、系列名或状态'
  );
  assert.match(
    wxml,
    /class="card box-card card-press \{\{selectedBox && selectedBox\.id === item\.id \? 'selected-box' : ''\}\}"/,
    '选中态应加在原盒号卡片上'
  );
  assert.equal(count(boxBlock, '>盒号 {{item.box_no}}<'), 1, '盒号标题只渲染一次');
  assert.equal(count(boxBlock, '{{item.statusLabel}}'), 1, '盒号状态只渲染一次');
  assert.equal(count(boxBlock, '{{item.series}}'), 1, '系列名只渲染一次');
  assert.equal(
    count(boxBlock, '{{item.series}} · {{item.name}}'),
    1,
    '盒号系列的系列名与名称只渲染一次'
  );
  assert.equal(count(boxBlock, '>{{item.notesText}}<'), 1, '日期/说明只渲染一次');
  assert.equal(
    count(boxBlock, '>{{selectedBox.operatorsNoteText}}<'),
    1,
    '干员说明只渲染一次'
  );
  assert.equal(count(boxBlock, '收起'), 1, '收起动作只渲染一次');
  assert.equal(
    count(boxBlock, '查看见过此盒号的门店 →'),
    1,
    '门店入口动作只渲染一次'
  );
  assert.equal(
    count(boxBlock, '暂时没有门店记录过这个盒号'),
    1,
    '无门店提示只渲染一次'
  );
  assert.equal(
    (boxBlock.match(/wx:for="\{\{boxStores\}\}"/g) || []).length,
    1,
    '关联门店只应在一个展开区渲染'
  );
  assert.match(
    boxBlock,
    /wx:if="\{\{selectedBox && selectedBox\.id === item\.id\}\}"\s+class="box-expanded"[\s\S]*?class="box-store"[\s\S]*?catchtap="openStore"[\s\S]*?catchtap="clearSelectedBox">收起<\/button>[\s\S]*?wx:else class="small link box-link">查看见过此盒号的门店 →<\/view>/,
    '展开时原位展示关联门店与收起，并隐藏入口动作；收起与门店点击需阻止冒泡'
  );
  assert.match(boxBlock, /class="box-store"[\s\S]{0,120}catchtap="openStore"/);
  assert.doesNotMatch(boxBlock, /class="box-store"[\s\S]{0,120}bindtap="openStore"/);
  assert.doesNotMatch(wxml, /bindtap="clearSelectedBox"/);
});

test('搜索页盒号展开：54.0 与 52.0 精确关联可见门店，收起后恢复原卡', async () => {
  const expected54 = deriveBoxStoreIds('box-pass-54');
  const expected52 = deriveBoxStoreIds('box-pass-52');
  assert.ok(expected54.includes('store-sh-051') && expected54.includes('store-sh-054'), '真实数据 54.0 应包含已验证门店 051 与 054');
  assert.ok(
    expected52.includes('store-sh-001') && expected52.includes('store-sh-028') && expected52.includes('store-sh-048'),
    '真实数据 52.0 应包含已验证门店 001、028、048'
  );

  const { page, calls } = await loadSearchPage();
  page.switchMode({ currentTarget: { dataset: { mode: 'box' } } });

  page.onInput({ detail: { value: '54.0' } });
  assert.equal(page.data.boxes.length, 1, '54.0 应只命中 1 个盒号');
  assert.equal(page.data.boxes[0].id, 'box-pass-54');
  assert.equal(page.data.selectedBox, null);
  page.selectBox({ currentTarget: { dataset: { id: 'box-pass-54' } } });
  assert.equal(page.data.selectedBox.id, 'box-pass-54');
  assert.equal(page.data.boxes.length, 1, '展开后列表仍只保留原 1 张卡');
  assert.deepEqual(
    page.data.boxStores.map((store) => store.id),
    expected54,
    '54.0 应精确关联全部可见门店（含 051 与 054），保持未去重/排序前的数据顺序'
  );
  page.clearSelectedBox();
  assert.equal(page.data.selectedBox, null);
  assert.equal(page.data.boxStores.length, 0);

  page.onInput({ detail: { value: '52.0' } });
  assert.equal(page.data.boxes.length, 1, '52.0 应只命中 1 个盒号');
  assert.equal(page.data.boxes[0].id, 'box-pass-52');
  assert.equal(page.data.selectedBox, null);
  page.selectBox({ currentTarget: { dataset: { id: 'box-pass-52' } } });
  assert.equal(page.data.selectedBox.id, 'box-pass-52');
  assert.equal(page.data.boxes.length, 1, '展开后列表仍只保留原 1 张卡');
  assert.deepEqual(
    page.data.boxStores.map((store) => store.id),
    expected52,
    '52.0 应精确关联全部可见门店'
  );

  page.openStore({ currentTarget: { dataset: { id: 'store-sh-001' } } });
  assert.match(calls.navigateTo[0].url, /store-sh-001/);
  assert.equal(page.data.selectedBox.id, 'box-pass-52', '进入门店详情不改变当前展开记录');
  assert.equal(calls.cloud.length, 0, '搜索浏览不应触发云函数调用');
});

test('搜索页盒号展开：多盒切换、无门店盒号、搜索切换、详情跳转与清除均保持一致', async () => {
  const expected52 = deriveBoxStoreIds('box-pass-52');
  const expected54 = deriveBoxStoreIds('box-pass-54');
  const { page, storage, calls } = await loadSearchPage();
  page.switchMode({ currentTarget: { dataset: { mode: 'box' } } });
  page.onInput({ detail: { value: '通行认证' } });
  assert.ok(page.data.boxes.length > 1, '应命中多个盒号');
  const boxIds = page.data.boxes.map((box) => box.id);
  for (const id of ['box-pass-24', 'box-pass-52', 'box-pass-54']) {
    assert.ok(boxIds.includes(id), `通行认证结果应包含 ${id}`);
  }

  page.selectBox({ currentTarget: { dataset: { id: 'box-pass-52' } } });
  assert.deepEqual(page.data.boxStores.map((store) => store.id), expected52);
  page.selectBox({ currentTarget: { dataset: { id: 'box-pass-24' } } });
  assert.equal(page.data.selectedBox.id, 'box-pass-24');
  assert.equal(page.data.boxStores.length, 0, '无关联门店的盒号展开后不沿用上一下拉门店');
  page.selectBox({ currentTarget: { dataset: { id: 'box-pass-54' } } });
  assert.deepEqual(page.data.boxStores.map((store) => store.id), expected54);
  page.selectBox({ currentTarget: { dataset: { id: 'box-pass-52' } } });
  assert.deepEqual(
    page.data.boxStores.map((store) => store.id),
    expected52,
    '多盒切换后门店列表随选中盒号更新并严格匹配对应盒号'
  );

  page.onInput({ detail: { value: '54.0' } });
  assert.equal(page.data.selectedBox, null, '输入新关键词应重置展开状态');
  assert.deepEqual(page.data.boxStores, []);
  assert.equal(page.data.boxes.length, 1);

  page.selectBox({ currentTarget: { dataset: { id: 'box-pass-54' } } });
  page.onConfirm({ detail: { value: '52.0' } });
  assert.equal(page.data.query, '52.0');
  assert.equal(page.data.boxes.length, 1);
  assert.equal(page.data.selectedBox, null, '确认不同关键词应重置展开状态');
  assert.deepEqual(page.data.boxStores, []);

  page.selectBox({ currentTarget: { dataset: { id: 'box-pass-52' } } });
  page.setData({ query: '54.0' });
  page.runSearch();
  assert.equal(page.data.boxes[0].id, 'box-pass-54');
  assert.equal(page.data.selectedBox, null, '结果变化后不再保留不可见盒号的展开态');
  assert.deepEqual(page.data.boxStores, []);

  page.useRecent({ currentTarget: { dataset: { query: '52.0' } } });
  assert.equal(page.data.selectedBox, null);
  assert.equal(page.data.boxes.length, 1);
  page.selectBox({ currentTarget: { dataset: { id: 'box-pass-52' } } });
  page.clearQuery();
  assert.equal(page.data.query, '');
  assert.equal(page.data.selectedBox, null, '清除搜索词应重置展开状态');
  assert.deepEqual(page.data.boxStores, []);
  assert.equal(page.data.boxes.length, page.data.allBoxes.length);

  page.onInput({ detail: { value: '52.0' } });
  page.selectBox({ currentTarget: { dataset: { id: 'box-pass-52' } } });
  page.switchMode({ currentTarget: { dataset: { mode: 'store' } } });
  assert.equal(page.data.mode, 'store');
  assert.equal(page.data.selectedBox, null, '切换搜索模式应重置展开状态');
  assert.deepEqual(page.data.boxStores, []);
  page.switchMode({ currentTarget: { dataset: { mode: 'box' } } });
  assert.equal(page.data.selectedBox, null);

  page.onInput({ detail: { value: '52.0' } });
  page.selectBox({ currentTarget: { dataset: { id: 'box-pass-52' } } });
  storage.set('arkmap:searchQuery', '54.0');
  page.onShow();
  assert.equal(page.data.mode, 'box');
  assert.equal(page.data.query, '54.0');
  assert.equal(page.data.boxes.length, 1);
  assert.equal(page.data.selectedBox, null, '从门店详情跳转盒号应重置展开状态');
  assert.deepEqual(page.data.boxStores, []);
  assert.equal(storage.has('arkmap:searchQuery'), false, '跳转关键词读取后应移除');
  assert.equal(calls.cloud.length, 0, '交互过程不应触发云函数投稿');
});

test('盒号关联门店：固定 fixture 验证完整结果、排序、去重与跨盒隔离，并保留旧单店场景', () => {
  // 旧单店场景：54.0 仅由 store-sh-051 拥有，仍应严格返回单店。
  assert.deepEqual(
    search.storesForBox(SINGLE_STORE_CITY_FIXTURE, 'box-pass-54').map((store) => store.id),
    ['store-sh-051'],
    '旧单店 54.0 场景必须保留'
  );
  assert.deepEqual(
    search.storesForBox(SINGLE_STORE_CITY_FIXTURE, 'box-pass-52').map((store) => store.id),
    ['store-sh-001']
  );
  assert.deepEqual(search.storesForBox(SINGLE_STORE_CITY_FIXTURE, 'box-pass-24'), []);

  // 多店 fixture：同一门店多条重复目击只返回一次；不可见/未知门店被排除；
  // 多盒门店在两个盒号下各自出现；其他盒号不串入。
  assert.deepEqual(
    search.storesForBox(MULTI_STORE_CITY_FIXTURE, 'box-pass-54').map((store) => store.id),
    ['store-sh-051', 'store-sh-054', 'store-sh-028'],
    '54.0 完整结果按门店数据顺序返回且重复目击只返回一次'
  );
  assert.deepEqual(
    search.storesForBox(MULTI_STORE_CITY_FIXTURE, 'box-pass-52').map((store) => store.id),
    ['store-sh-028', 'store-sh-001'],
    '52.0 应只返回关联该盒号的门店，且包含跨盒门店'
  );
  assert.deepEqual(
    search.storesForBox(MULTI_STORE_CITY_FIXTURE, 'box-pass-24').map((store) => store.id),
    ['store-sh-000'],
    '仅目击关联、门店自身无 box_ids 时仍应返回，且未知 store_id 不返回'
  );
  assert.deepEqual(search.storesForBox(MULTI_STORE_CITY_FIXTURE, 'box-pass-55'), []);
});

test('盒号关联门店：真实数据从原始门店与目击独立派生精确集合', () => {
  const visibleStores = deriveVisibleStores();
  assert.ok(visibleStores.length > 0);
  assert.equal(
    new Set(visibleStores.map((store) => store.id)).size,
    visibleStores.length,
    '派生可见门店不应包含重复 ID'
  );

  const expected54 = deriveBoxStoreIds('box-pass-54');
  assert.ok(expected54.includes('store-sh-051') && expected54.includes('store-sh-054'));
  assert.equal(new Set(expected54).size, expected54.length, '真实数据 54.0 派生的可见门店不应重复');
  assert.deepEqual([...expected54].sort(), expected54, '真实数据 54.0 派生集合应按门店 ID 排序且稳定');
  const expected52 = deriveBoxStoreIds('box-pass-52');
  assert.ok(
    expected52.includes('store-sh-001') && expected52.includes('store-sh-028') && expected52.includes('store-sh-048')
  );
  assert.equal(new Set(expected52).size, expected52.length, '真实数据 52.0 派生的可见门店不应重复');
  assert.deepEqual(deriveBoxStoreIds('box-pass-24'), []);
  assert.deepEqual(deriveBoxStoreIds('box-pass-55'), []);

  const rawObservations = readJsonDir('data/observations');
  const obs54 = rawObservations
    .filter((obs) => (obs.box_ids || []).includes('box-pass-54'))
    .map((obs) => obs.id)
    .sort();
  assert.ok(obs54.includes('obs-sh-018') && obs54.includes('obs-sh-020'), '真实数据应保留已验证的 obs-sh-018、obs-sh-020');
  assert.equal(new Set(obs54).size, obs54.length, '54.0 目击记录 ID 不应重复');
  assert.deepEqual([...obs54].sort(), obs54, '54.0 目击记录 ID 应稳定排序');
  const store054 = visibleStores.find((store) => store.id === 'store-sh-054');
  assert.ok(store054, '真实数据应包含可见门店 store-sh-054');
  assert.deepEqual(
    rawObservations.find((obs) => obs.id === 'obs-sh-020').box_ids,
    ['box-pass-54']
  );
  for (const boxId of ['box-pass-52', 'box-pass-54', 'box-pass-24', 'box-pass-55']) {
    const expected = deriveBoxStoreIds(boxId);
    assert.equal(new Set(expected).size, expected.length, `${boxId} 派生集合不应重复`);
    assert.deepEqual(
      [...expected].sort(),
      expected,
      `${boxId} 派生集合应按门店 ID 排序且稳定`
    );
  }

  const bundled = createRequire(import.meta.url)('../miniprogram/data/bundled.js');
  const city = bundled.cities.shanghai;
  for (const boxId of ['box-pass-52', 'box-pass-54', 'box-pass-24', 'box-pass-55']) {
    assert.deepEqual(
      search.storesForBox(city, boxId).map((store) => store.id),
      deriveBoxStoreIds(boxId),
      `发布城市包 ${boxId} 关联结果应与原始数据独立派生结果严格一致`
    );
  }
});
