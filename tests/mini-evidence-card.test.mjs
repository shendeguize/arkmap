import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createWxMock, flush, loadPage } from './helpers/miniprogram-harness.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const MINI = path.join(ROOT, 'miniprogram');
const JS = fs.readFileSync(path.join(MINI, 'pages/search/search.js'), 'utf8');
const WXML = fs.readFileSync(path.join(MINI, 'pages/search/search.wxml'), 'utf8');
const WXML_ACTIVE = WXML.replace(/<!--[\s\S]*?-->/g, '');

function previewMock() {
  const mock = createWxMock({});
  mock.wx.getDeviceInfo = () => ({ platform: 'devtools' });
  return mock;
}

async function loadSearch() {
  const loaded = loadPage('pages/search/search.js', {
    wxMock: previewMock(),
    appData: { city: 'shanghai' },
    config: { dataBaseUrl: '' },
  });
  loaded.page.onLoad();
  await flush(4);
  return loaded;
}

test('结果卡只展示一次真实分店计数，不展示原始 observation_count', async () => {
  const { page } = await loadSearch();
  const byId = Object.fromEntries(page.data.stores.map((store) => [store.id, store]));
  const sampleIds = ['store-sh-001', 'store-sh-028', 'store-sh-049', 'store-sh-051', 'store-sh-054'];
  for (const id of sampleIds) {
    const card = byId[id];
    assert.ok(card, '真实页面结果应包含 ' + id);
    assert.equal(card.evidenceText.split('分店记录：').length - 1, 1, id + ' 分店计数只出现一次');
    assert.match(card.evidenceText, /非实时库存/, id + ' 标注非实时库存');
    assert.doesNotMatch(card.evidenceText, /方舟相关度：方舟相关度待核实/, id + ' 不重复方舟相关度');
  }

  const sh001 = byId['store-sh-001'];
  assert.match(sh001.evidenceText, /分店记录：1 条/);
  assert.doesNotMatch(sh001.evidenceText, /分店记录：2 条/);
  assert.match(sh001.evidenceText, /品牌公告不计入/);

  const sh028 = byId['store-sh-028'];
  assert.match(sh028.evidenceText, /分店记录：暂无/);
  assert.match(sh028.evidenceText, /品牌公告不计入/);

  const sh049 = byId['store-sh-049'];
  assert.match(sh049.evidenceText, /分店记录：暂无/);
  assert.match(sh049.evidenceText, /旧址/);
  assert.match(sh049.evidenceText, /迁至/);
  assert.match(sh049.evidenceText, /旧址历史不计入/);

  assert.match(byId['store-sh-051'].evidenceText, /分店记录：2 条/);
  assert.match(byId['store-sh-054'].evidenceText, /分店记录：1 条/);

  for (const store of page.data.stores) {
    assert.doesNotMatch(store.evidenceText, /方舟相关度：方舟相关度待核实/, store.id);
  }
});

test('盒号展开卡同样以分店计数和证据范围展示，与门店卡口径一致', async () => {
  const { page } = await loadSearch();
  page.switchMode({ currentTarget: { dataset: { mode: 'box' } } });
  page.onInput({ detail: { value: '54.0' } });
  assert.equal(page.data.boxes.length, 1);
  page.selectBox({ currentTarget: { dataset: { id: 'box-pass-54' } } });
  const byId = Object.fromEntries(page.data.boxStores.map((store) => [store.id, store]));
  const sh051 = byId['store-sh-051'];
  const sh054 = byId['store-sh-054'];
  assert.ok(sh051 && sh054, '54.0 展开应包含 051/054');
  assert.match(sh051.evidenceText, /分店记录：2 条/);
  assert.match(sh054.evidenceText, /分店记录：1 条/);
  for (const store of page.data.boxStores) {
    assert.equal(store.evidenceText.split('分店记录：').length - 1, 1, store.id + ' 盒号卡计数只一次');
    assert.match(store.evidenceText, /非实时库存/);
  }
});

test('WXML 与页面脚本不绑定原始 observation_count，且无硬编码店 ID', () => {
  assert.match(WXML_ACTIVE, /wx:if="\{\{item\.evidenceText\}\}" class="small store-evidence"/);
  assert.equal((WXML_ACTIVE.match(/store-evidence">\{\{item\.evidenceText\}\}/g) || []).length, 2, '门店卡与盒号展开卡各展示一次证据');
  assert.doesNotMatch(WXML_ACTIVE, /observationText/, '不再展示原始记录数');
  assert.doesNotMatch(WXML_ACTIVE, /observation_count/, '不直接展示原始记录数');
  assert.doesNotMatch(JS, /store-[a-z]{2}-\d{3}/, '页面脚本不得硬编码店 ID');
  assert.doesNotMatch(WXML, /store-[a-z]{2}-\d{3}/, '模板不得硬编码店 ID');
  assert.doesNotMatch(JS, /\?\.|\.\?\./, '不得使用可选链');
  assert.doesNotMatch(JS, /\?\?/, '不得使用空值合并');
});
