import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createWxMock, flush, loadPage } from './helpers/miniprogram-harness.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const WXML = fs.readFileSync(path.join(ROOT, 'miniprogram/pages/submit/submit.wxml'), 'utf8');
const SUBMIT_JS = fs.readFileSync(path.join(ROOT, 'miniprogram/pages/submit/submit.js'), 'utf8');

function fillValidForm(page) {
  const set = (field, value) =>
    page.onFieldInput({ currentTarget: { dataset: { field } }, detail: { value } });
  set('name', '体验测试谷店');
  set('mall', '体验测试商场');
  set('floor', '3F');
  set('address', '上海市黄浦区体验路 1 号');
  set('latitude', '31.2385');
  set('longitude', '121.484');
  set('source_url', 'https://example.com/ux-test');
  set('box_nos', '52.0, 56.0');
  set('notes', '仅客观信息');
  page.onProductsChange({ detail: { value: ['official_goods', 'pass'] } });
  page.onPrivacyChange({ detail: { value: ['ack'] } });
}

function loadSubmit(options) {
  return loadPage('pages/submit/submit.js', options);
}

test('投稿 UX：公开字段清单与隐私确认文案明确坐标会公开', async () => {
  const { page } = loadSubmit({ wxMock: createWxMock({}), config: { cloudEnv: 'test-env' } });
  page.onLoad({ type: 'new-store' });
  await flush(1);
  assert.ok(Array.isArray(page.data.publicFields) && page.data.publicFields.length >= 5);
  assert.ok(page.data.publicFields.some((f) => f.includes('坐标')));
  assert.match(WXML, /将公开的字段/);
  assert.match(WXML, /会随投稿公开到公开 Issue/);
  assert.match(WXML, /我确认以上列出的公开字段/);
  assert.ok(!/位置只在本地使用/.test(WXML), '不应再声称坐标只在本地使用');
});

test('投稿 UX：成功仅返回投稿编号并清空表单、更换 requestId', async () => {
  const mock = createWxMock({ cloudResult: { ok: true, issue_number: 123, message: 'ok' } });
  const { page, calls } = loadSubmit({ wxMock: mock, config: { cloudEnv: 'test-env' } });
  page.onLoad({ type: 'new-store' });
  await flush(1);
  fillValidForm(page);
  const oldRequestId = page.data.form.requestId;
  await page.submit();
  await flush(2);
  const modal = calls.showModal.find((m) => m.title === '提交成功');
  assert.ok(modal);
  assert.equal(modal.content, '投稿编号：#123');
  assert.ok(!/协作台|协作者|自动检查/.test(modal.content));
  assert.equal(page.data.form.name, '');
  assert.equal(page.data.form.privacy_ack, false);
  assert.notEqual(page.data.form.requestId, oldRequestId);
  assert.equal(page.data.submitting, false);
});

test('投稿 UX：未确认隐私时阻止提交且不调用云函数', async () => {
  const mock = createWxMock({});
  const { page, calls } = loadSubmit({ wxMock: mock, config: { cloudEnv: 'test-env' } });
  page.onLoad({ type: 'new-store' });
  await flush(1);
  fillValidForm(page);
  page.onPrivacyChange({ detail: { value: [] } });
  await page.submit();
  await flush(1);
  assert.ok(calls.showModal.some((m) => m.title === '还需要补充' && m.content.includes('请勾选隐私确认')));
  assert.equal(calls.cloud.filter((c) => c.type === 'callFunction').length, 0);
  assert.equal(page.data.form.name, '体验测试谷店');
});

test('投稿 UX：未配置云环境时保留表单并提示稍后重试，无 GitHub 降级', async () => {
  const { page, calls } = loadSubmit({ wxMock: createWxMock({}), config: { cloudEnv: '' } });
  page.onLoad({ type: 'new-store' });
  await flush(1);
  fillValidForm(page);
  await page.submit();
  await flush(1);
  const modal = calls.showModal.find((m) => m.title === '投稿服务暂不可用');
  assert.ok(modal);
  assert.match(modal.content, /稍后重试/);
  assert.equal(page.data.form.name, '体验测试谷店');
  assert.equal(page.data.form.privacy_ack, true);
  assert.equal(page.data.submitting, false);
});

test('投稿 UX：云函数异常时保留表单、提示稍后重试且可再次提交', async () => {
  let attempts = 0;
  const mock = createWxMock({
    cloudHandler: () => {
      attempts += 1;
      if (attempts === 1) return Promise.reject(new Error('network timeout'));
      return Promise.resolve({ result: { ok: true, issue_number: 321 } });
    },
  });
  const { page, calls } = loadSubmit({ wxMock: mock, config: { cloudEnv: 'test-env' } });
  page.onLoad({ type: 'new-store' });
  await flush(1);
  fillValidForm(page);
  const requestId = page.data.form.requestId;
  await page.submit();
  await flush(2);
  const failModal = calls.showModal.find((m) => m.title === '提交失败');
  assert.ok(failModal);
  assert.match(failModal.content, /稍后重试/);
  assert.ok(!/GitHub/i.test(failModal.content));
  assert.equal(page.data.form.name, '体验测试谷店');
  assert.equal(page.data.form.latitude, '31.2385');
  assert.equal(page.data.form.box_nos, '52.0, 56.0');
  assert.equal(page.data.form.privacy_ack, true);
  assert.equal(page.data.form.requestId, requestId, '失败重试应沿用同一 requestId 以保持幂等');
  assert.equal(page.data.submitting, false);

  await page.submit();
  await flush(2);
  assert.equal(attempts, 2);
  const okModal = calls.showModal.find((m) => m.title === '提交成功');
  assert.equal(okModal.content, '投稿编号：#321');
  assert.equal(calls.cloud.filter((c) => c.type === 'callFunction')[1].opts.data.requestId, requestId);
});

test('投稿 UX：云函数返回 ok:false 时保留表单并提示稍后重试', async () => {
  const mock = createWxMock({
    cloudResult: { ok: false, code: 'INTERNAL_ERROR', message: '提交失败，请稍后重试' },
  });
  const { page, calls } = loadSubmit({ wxMock: mock, config: { cloudEnv: 'test-env' } });
  page.onLoad({ type: 'new-store' });
  await flush(1);
  fillValidForm(page);
  await page.submit();
  await flush(2);
  const failModal = calls.showModal.find((m) => m.title === '提交失败');
  assert.ok(failModal);
  assert.match(failModal.content, /稍后重试/);
  assert.equal(page.data.form.name, '体验测试谷店');
  assert.equal(page.data.form.source_url, 'https://example.com/ux-test');
});

test('投稿 UX：云函数返回 PENDING 时保留表单、提示处理中且不重复提交', async () => {
  const mock = createWxMock({
    cloudResult: { ok: false, code: 'PENDING', message: '投稿正在处理中，请勿重复提交，请稍后重试' },
  });
  const { page, calls } = loadSubmit({ wxMock: mock, config: { cloudEnv: 'test-env' } });
  page.onLoad({ type: 'new-store' });
  await flush(1);
  fillValidForm(page);
  const requestId = page.data.form.requestId;
  await page.submit();
  await flush(2);
  const pendingModal = calls.showModal.find((m) => m.title === '投稿正在处理中');
  assert.ok(pendingModal, 'PENDING 应有专门提示');
  assert.match(pendingModal.content, /已保留你填写的内容/);
  assert.match(pendingModal.content, /请勿重复提交/);
  assert.match(pendingModal.content, /稍后重试/);
  assert.ok(!/GitHub/i.test(pendingModal.content));
  assert.equal(page.data.form.name, '体验测试谷店');
  assert.equal(page.data.form.source_url, 'https://example.com/ux-test');
  assert.equal(page.data.form.privacy_ack, true);
  assert.equal(page.data.form.requestId, requestId, 'PENDING 应保留原 requestId');
  assert.equal(page.data.submitting, false);
  assert.equal(calls.cloud.filter((c) => c.type === 'callFunction').length, 1);
});

test('投稿 UX：目击投稿不包含/不可修改预填的商场与楼层字段', async () => {
  const mock = createWxMock({ cloudResult: { ok: true, issue_number: 456, message: 'ok' } });
  const { page, calls } = loadSubmit({ wxMock: mock, config: { cloudEnv: 'test-env' } });
  page.onLoad({ type: 'observation', storeId: 'store-sh-001', storeName: '三月兽（百联ZX创趣场店）' });
  await flush(3);
  const prefilled = {
    mall: page.data.form.mall,
    floor: page.data.form.floor,
    latitude: page.data.form.latitude,
    longitude: page.data.form.longitude,
  };
  assert.ok(prefilled.mall, '目击页应预填关联门店商场');
  assert.ok(prefilled.floor, '目击页应预填关联门店楼层');
  page.onFieldInput({ currentTarget: { dataset: { field: 'mall' } }, detail: { value: '误编辑商场' } });
  page.onFieldInput({ currentTarget: { dataset: { field: 'floor' } }, detail: { value: '99F' } });
  assert.equal(page.data.form.mall, prefilled.mall, '目击投稿不可改写商场');
  assert.equal(page.data.form.floor, prefilled.floor, '目击投稿不可改写楼层');
  page.onFieldInput({ currentTarget: { dataset: { field: 'box_nos' } }, detail: { value: '52.0' } });
  page.onFieldInput({
    currentTarget: { dataset: { field: 'source_url' } },
    detail: { value: 'https://example.com/ux-observation' },
  });
  page.onProductsChange({ detail: { value: ['pass'] } });
  page.onPrivacyChange({ detail: { value: ['ack'] } });
  await page.submit();
  await flush(2);
  const call = calls.cloud.find((c) => c.type === 'callFunction');
  assert.ok(call, '应调用云函数');
  assert.equal(call.opts.data.mall, undefined, '目击投稿不应携带商场字段');
  assert.equal(call.opts.data.floor, undefined, '目击投稿不应携带楼层字段');
  assert.equal(call.opts.data.latitude, Number(prefilled.latitude));
  assert.equal(call.opts.data.longitude, Number(prefilled.longitude));
  assert.deepEqual(call.opts.data.box_nos, ['52.0']);
});

test('投稿 UX：页面移除 GitHub 降级入口与复制投稿内容按钮', () => {
  assert.ok(!/GitHub/i.test(WXML), 'wxml 不应再出现 GitHub 降级入口');
  assert.ok(!/bindtap="copyMarkdown"/.test(WXML));
  assert.ok(!/copyMarkdown|copyIssueLink|buildIssueMarkdown/.test(SUBMIT_JS));
});
