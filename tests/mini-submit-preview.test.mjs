import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { createWxMock, flush, loadPage } from './helpers/miniprogram-harness.mjs';
import { ensureEmptyCity, expectedCityCount } from './helpers/mini-city-expectations.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(import.meta.url);
const national = require('../miniprogram/utils/national.js');
const SHENZHEN_COUNT = expectedCityCount('shenzhen');
const BEIJING_COUNT = expectedCityCount('beijing');
const BEIJING_STORE = national.city('beijing').cityPkg.stores[0];
const SHENZHEN_STORE = national.city('shenzhen').cityPkg.stores[0];
const SHANGHAI_STORE = national.city('shanghai').cityPkg.stores[0];

function setField(page, field, value) {
  page.onFieldInput({ currentTarget: { dataset: { field } }, detail: { value } });
}

function fillNewStore(page, overrides = {}) {
  setField(page, 'name', overrides.name || '本地验证测试店');
  setField(page, 'mall', overrides.mall || '测试商场');
  setField(page, 'floor', overrides.floor || '2F');
  setField(page, 'address', overrides.address || '北京市西城区测试路 1 号');
  setField(page, 'source_url', overrides.source_url || 'https://example.com/mini-preview');
  if (overrides.box_nos) setField(page, 'box_nos', overrides.box_nos);
  if (overrides.notes) setField(page, 'notes', overrides.notes);
  if (overrides.products) page.onProductsChange({ detail: { value: overrides.products } });
  page.onPrivacyChange({ detail: { value: overrides.privacy === false ? [] : ['ack'] } });
}

function devtoolsMock(options = {}) {
  const mock = createWxMock(options);
  mock.wx.getDeviceInfo = () => ({ platform: 'devtools' });
  return mock;
}

function submitCalls(cloud) {
  return (cloud || []).filter((c) => c.type === 'callFunction' && c.opts && c.opts.name === 'submitStoreIssue');
}

function cloudCalls(cloud) {
  return (cloud || []).filter((c) => c.type === 'callFunction');
}

function loadSubmit(options = {}) {
  return loadPage('pages/submit/submit.js', {
    wxMock: options.wxMock || devtoolsMock(),
    config: { cloudEnv: 'test-env', ...(options.config || {}) },
    appData: options.appData,
  });
}

function submitButtonText() {
  const wxml = fs.readFileSync(path.join(ROOT, 'miniprogram/pages/submit/submit.wxml'), 'utf8');
  return wxml;
}

test('本地预览：DevTools 展示本地验证横幅与摘要，不调用 wx.cloud、不写会话、不生成回执', async () => {
  const mock = devtoolsMock({ cloudResult: { ok: true, issue_number: 999 } });
  const { page, calls, storage } = loadSubmit({ wxMock: mock });
  page.onLoad({ type: 'new-store', city: 'beijing' });
  await flush(2);
  assert.equal(page.data.isLocalPreview, true);
  assert.equal(page.data.previewNotice, '本地验证，不会公开提交');
  assert.equal(page.data.cityName, '北京');
  assert.equal(page.data.cityStoreCount, BEIJING_COUNT);
  assert.equal(page.data.form.city, 'beijing');
  const wxml = submitButtonText();
  assert.match(wxml, /本地验证，不会公开提交/);
  assert.match(wxml, /不会调用云函数、生成回执或写入待发送队列/);

  fillNewStore(page);
  assert.deepEqual(page.validate(), []);
  await page.submit();
  await flush(3);
  assert.equal(cloudCalls(calls.cloud).length, 0, '本地预览不得调用云函数');
  assert.equal(page.data.previewValidated, true);
  assert.ok(page.data.previewSummary.length > 0);
  assert.ok(page.data.previewSummary.some((line) => line.includes('北京')));
  assert.ok(page.data.previewSummary.some((line) => line.includes('本地验证测试店')));
  assert.equal(calls.showModal.some((m) => m.title === '提交成功'), false, '不得伪造成功回执');
  assert.equal(page.data.pendingSubmission, null);
  assert.equal(page.data.sessionLocked, false);
  for (const key of storage.keys()) {
    assert.ok(!/本地验证测试店|example\.com\/mini-preview/.test(String(key)), '不得写入待发送内容');
  }

  // 重复点击也不会绕过，仍无云调用且不生成会话
  await page.submit();
  await flush(2);
  assert.equal(cloudCalls(calls.cloud).length, 0);
  assert.equal(page.data.pendingSubmission, null);
});

test('本地预览：develop 环境与无设备信息的正式版差异', async () => {
  const develop = createWxMock({});
  develop.wx.getAccountInfoSync = () => ({ miniProgram: { envVersion: 'develop' } });
  const local = loadSubmit({ wxMock: develop });
  local.page.onLoad({ type: 'new-store' });
  await flush(1);
  assert.equal(local.page.data.isLocalPreview, true);

  const release = createWxMock({});
  release.wx.getDeviceInfo = () => ({ platform: 'ios' });
  release.wx.getAccountInfoSync = () => ({ miniProgram: { envVersion: 'release' } });
  const remote = loadSubmit({ wxMock: release });
  remote.page.onLoad({ type: 'new-store' });
  await flush(1);
  assert.equal(remote.page.data.isLocalPreview, false);
  assert.equal(remote.page.data.cityName, '上海');
});

test('城市绑定：动态选择北京/深圳并加载对应门店，带 storeId 按真实 city 锁定且不能切城', async () => {
  const mock = devtoolsMock();
  const { page } = loadSubmit({ wxMock: mock });
  page.onLoad({ type: 'new-store', city: 'beijing' });
  await flush(2);
  const bjIndex = page.data.cityOptions.findIndex((c) => c.id === 'beijing');
  const szIndex = page.data.cityOptions.findIndex((c) => c.id === 'shenzhen');
  assert.ok(bjIndex >= 0 && szIndex >= 0);
  assert.equal(page.data.cityName, '北京');
  assert.equal(page.data.form.city, 'beijing');

  // 切到深圳并选类型为修正，加载深圳门店
  page.onCityChange({ detail: { value: szIndex } });
  page.onTypeChange({ detail: { value: 1 } });
  await flush(3);
  assert.equal(page.data.form.city, 'shenzhen');
  assert.equal(page.data.cityStoreCount, SHENZHEN_COUNT);
  assert.ok(page.data.storeOptions.some((o) => o.id === SHENZHEN_STORE.id), '应加载深圳门店');
  assert.ok(!page.data.storeOptions.some((o) => o.id === SHANGHAI_STORE.id), '不得混入上海门店');

  // 带 storeId 进入：按真实城市锁定
  const locked = loadSubmit({ wxMock: devtoolsMock() });
  locked.page.onLoad({ type: 'update', storeId: BEIJING_STORE.id, storeName: BEIJING_STORE.name });
  await flush(3);
  assert.equal(locked.page.data.form.city, 'beijing');
  assert.equal(locked.page.data.cityLocked, true);
  assert.equal(locked.page.data.cityName, '北京');
  locked.page.onCityChange({ detail: { value: szIndex } });
  await flush(1);
  assert.equal(locked.page.data.form.city, 'beijing', '锁定后不能切换城市');
  assert.ok(locked.calls.showModal.some((m) => m.title === '城市已按门店锁定'));

  // 切城清理不相符表单状态
  const cleared = loadSubmit({ wxMock: devtoolsMock() });
  cleared.page.onLoad({ type: 'update', city: 'beijing' });
  await flush(3);
  setField(cleared.page, 'address', '北京市西城区临时地址');
  const bjStoreIdx = cleared.page.data.storeOptions.findIndex((o) => o.id === BEIJING_STORE.id);
  assert.ok(bjStoreIdx > 0);
  cleared.page.onStoreChange({ detail: { value: bjStoreIdx } });
  await flush(3);
  assert.equal(cleared.page.data.form.store_id, BEIJING_STORE.id);
  const shIndex = cleared.page.data.cityOptions.findIndex((c) => c.id === 'shanghai');
  cleared.page.onCityChange({ detail: { value: shIndex } });
  await flush(2);
  assert.equal(cleared.page.data.form.city, 'shanghai');
  assert.equal(cleared.page.data.form.store_id, '', '切城应清理旧门店');
  assert.equal(cleared.page.data.form.address, '', '切城应清理旧地址');
  assert.equal(cleared.page.data.form.name, '');
  assert.ok(cleared.page.data.storeOptions.some((o) => o.id === SHANGHAI_STORE.id));
});

test('空城：只允许新增门店，门店类型被拦截，提交只做本地验证', async (t) => {
  const empty = ensureEmptyCity(t);
  const mock = devtoolsMock();
  const { page, calls } = loadSubmit({ wxMock: mock });
  page.onLoad({ type: 'update', city: empty.id });
  await flush(2);
  assert.equal(page.data.cityName, empty.name);
  assert.equal(page.data.emptyCity, true);
  assert.equal(page.data.cityStoreCount, 0);
  assert.equal(page.data.typeOptions.length, 1);
  assert.equal(page.data.form.type, 'new-store');
  assert.equal(page.data.form.city, empty.id);
  assert.equal(page.data.storeOptions.some((o) => o.id), false);

  page.onTypeChange({ detail: { value: 1 } });
  assert.equal(page.data.form.type, 'new-store');
  assert.ok(calls.showModal.some((m) => m.title === '当前城市暂无门店'));

  fillNewStore(page, { address: empty.name + '市测试区测试路 1 号' });
  await page.submit();
  await flush(2);
  assert.equal(cloudCalls(calls.cloud).length, 0);
  assert.equal(page.data.previewValidated, true);
  assert.ok(page.data.previewSummary.some((line) => line.includes(empty.name)));
});

test('旧址不误报：store-sh-049 选择后展示迁址说明且不提示为失效旧址', async () => {
  const mock = devtoolsMock();
  const { page } = loadSubmit({ wxMock: mock });
  page.onLoad({ type: 'observation', storeId: 'store-sh-049', storeName: 'Animate 上海五角场（百联ZX造趣场店）' });
  await flush(3);
  assert.match(page.data.relocationNotice, /大学路旧店于 2025-05-01 迁至五角场/);
  assert.match(page.data.relocationNotice, /历史目击仅限旧址，不代表现址/);
  assert.equal(page.data.form.city, 'shanghai');
  assert.equal(page.data.cityLocked, true);
});

test('隐私：微信号与 QQ 号被本地拦截，非上海正式版不走云函数', async () => {
  const local = loadSubmit({ wxMock: devtoolsMock() });
  local.page.onLoad({ type: 'new-store', city: 'beijing' });
  await flush(1);
  fillNewStore(local.page, { notes: '微信：abc_12345' });
  assert.ok(local.page.validate().some((e) => e.includes('微信号')));
  setField(local.page, 'notes', 'QQ：12345678');
  assert.ok(local.page.validate().some((e) => e.includes('QQ号')));
  setField(local.page, 'notes', '仅客观信息');
  assert.deepEqual(local.page.validate(), []);

  const release = createWxMock({});
  release.wx.getDeviceInfo = () => ({ platform: 'ios' });
  release.wx.getAccountInfoSync = () => ({ miniProgram: { envVersion: 'release' } });
  const remote = loadSubmit({ wxMock: release, appData: { city: 'beijing' } });
  remote.page.onLoad({ type: 'new-store', city: 'beijing' });
  await flush(1);
  assert.equal(remote.page.data.isLocalPreview, false);
  assert.equal(remote.page.data.showWebFallback, true);
  fillNewStore(remote.page);
  await remote.page.submit();
  await flush(2);
  assert.equal(cloudCalls(remote.calls.cloud).length, 0, '非上海正式版绝不能调用云函数');
  assert.ok(remote.calls.showModal.some((m) => m.title === '当前城市暂不支持小程序提交'));
  assert.match(remote.page.data.webSubmitUrl, /contribute\.html\?city=beijing/);
  remote.page.copyWebSubmitUrl();
  assert.equal(remote.calls.setClipboardData.length, 1);
  assert.match(remote.calls.setClipboardData[0].data, /contribute\.html\?city=beijing/);
});

test('旧上海链路：正式版上海仍调用原云函数，载荷 city=shanghai 且保留旧字段', async () => {
  const release = createWxMock({ cloudResult: { ok: true, issue_number: 88 } });
  release.wx.getDeviceInfo = () => ({ platform: 'ios' });
  release.wx.getAccountInfoSync = () => ({ miniProgram: { envVersion: 'release' } });
  const { page, calls } = loadSubmit({ wxMock: release });
  page.onLoad({ type: 'new-store' });
  await flush(2);
  assert.equal(page.data.isLocalPreview, false);
  assert.equal(page.data.showWebFallback, false);
  assert.equal(page.data.form.city, 'shanghai');
  fillNewStore(page, { address: '上海市黄浦区测试路 1 号' });
  await page.submit();
  await flush(2);
  const call = submitCalls(calls.cloud)[0];
  assert.ok(call, '上海正式版应调用 submitStoreIssue');
  assert.equal(call.opts.data.city, 'shanghai');
  assert.equal(call.opts.data.type, 'new-store');
  assert.equal(call.opts.data.address, '上海市黄浦区测试路 1 号');
  assert.equal(call.opts.data.privacy_ack, true);
  assert.ok(calls.showModal.some((m) => m.title === '提交成功'));
});

test('本地预览：填完但未勾隐私仍拦截且无云调用；成功后不伪造回执', async () => {
  const mock = devtoolsMock({ cloudResult: { ok: true, issue_number: 123 } });
  const { page, calls } = loadSubmit({ wxMock: mock });
  page.onLoad({ type: 'new-store', city: 'shenzhen' });
  await flush(1);
  fillNewStore(page, { address: '深圳市南山区测试路 1 号', privacy: false });
  await page.submit();
  await flush(2);
  assert.equal(cloudCalls(calls.cloud).length, 0);
  assert.ok(calls.showModal.some((m) => m.title === '还需要补充'));
  assert.equal(page.data.previewValidated, false);
  assert.ok(calls.showModal.some((m) => m.title === '还需要补充' && m.content.includes('请勾选隐私确认')));
});
