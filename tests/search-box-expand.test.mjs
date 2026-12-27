import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createWxMock, flush, loadPage } from './helpers/miniprogram-harness.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const MINI = path.resolve(HERE, '../miniprogram');
const SEARCH_WXML = fs.readFileSync(path.join(MINI, 'pages/search/search.wxml'), 'utf8');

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

test('搜索页盒号展开：54.0 单卡关联 1 家门店，52.0 关联 3 家，收起后恢复原卡', async () => {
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
    ['store-sh-051'],
    '54.0 应关联 AKIBA GO 门店'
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
    page.data.boxStores.map((store) => store.id).sort(),
    ['store-sh-001', 'store-sh-028', 'store-sh-048'],
    '52.0 应关联 3 家可见门店'
  );

  page.openStore({ currentTarget: { dataset: { id: 'store-sh-001' } } });
  assert.match(calls.navigateTo[0].url, /store-sh-001/);
  assert.equal(page.data.selectedBox.id, 'box-pass-52', '进入门店详情不改变当前展开记录');
  assert.equal(calls.cloud.length, 0, '搜索浏览不应触发云函数调用');
});

test('搜索页盒号展开：多盒切换、无门店盒号、搜索切换、详情跳转与清除均保持一致', async () => {
  const { page, storage, calls } = await loadSearchPage();
  page.switchMode({ currentTarget: { dataset: { mode: 'box' } } });
  page.onInput({ detail: { value: '通行认证' } });
  assert.ok(page.data.boxes.length > 1, '应命中多个盒号');
  const boxIds = page.data.boxes.map((box) => box.id);
  for (const id of ['box-pass-24', 'box-pass-52', 'box-pass-54']) {
    assert.ok(boxIds.includes(id), `通行认证结果应包含 ${id}`);
  }

  page.selectBox({ currentTarget: { dataset: { id: 'box-pass-52' } } });
  assert.equal(page.data.boxStores.length, 3);
  page.selectBox({ currentTarget: { dataset: { id: 'box-pass-24' } } });
  assert.equal(page.data.selectedBox.id, 'box-pass-24');
  assert.equal(page.data.boxStores.length, 0, '无关联门店的盒号展开后不沿用上一下拉门店');
  page.selectBox({ currentTarget: { dataset: { id: 'box-pass-54' } } });
  assert.deepEqual(page.data.boxStores.map((store) => store.id), ['store-sh-051']);
  page.selectBox({ currentTarget: { dataset: { id: 'box-pass-52' } } });
  assert.equal(page.data.boxStores.length, 3, '多盒切换后门店列表随选中盒号更新');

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
