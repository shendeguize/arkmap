import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import {
  createWxMock,
  flush,
  loadPage,
  makeBundledRequest,
} from './helpers/miniprogram-harness.mjs';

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
  assert.match(WXML, /会随投稿公开到 GitHub Issue/);
  assert.match(WXML, /我确认以上列出的公开字段/);
  assert.match(WXML, /含门店或商场定位坐标/);
  assert.ok(!/位置只在本地使用/.test(WXML), '不应再声称坐标只在本地使用');
});

test('投稿 UX：精简重复内容，仅保留一处 GitHub Issue 与简短顶部提示', () => {
  const issueMentions = WXML.match(/GitHub Issue/g) || [];
  assert.equal(issueMentions.length, 1, 'GitHub Issue 只应在公开字段说明出现一次');
  assert.ok(!/公开 Issue/.test(WXML), '不应再出现多处“公开 Issue”');
  assert.match(WXML, /<view class="notice">投稿将公开，请勿填写个人信息。<\/view>/);
  assert.ok(!/form-section-title">选择门店/.test(WXML), '不应保留重复的选择门店标题');
  assert.ok(!/已带出/.test(WXML), '不应保留“已带出”说明');
  assert.ok(!/selected-place-title">\{\{form\.name\}\}/.test(WXML), '门店名称只应在选择器出现一次');
  assert.ok(!/定位 \{\{form\.latitude\}\}/.test(WXML), '首屏不应暴露原始数字坐标');
  assert.ok(!/纬度 \{\{form\.latitude\}\}，经度/.test(WXML), '原始坐标只应在手动填写输入框出现');
  assert.match(WXML, /<view class="field-row">[\s\S]*城市[\s\S]*投稿类型[\s\S]*<\/view>\s*<block/, '城市与类型应紧凑并排');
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

test('投稿 UX：保留必要公开披露，移除 GitHub 跳转降级与复制入口', () => {
  assert.match(WXML, /会随投稿公开到 GitHub Issue/, '应披露投稿会公开到 GitHub Issue');
  assert.ok(!/github\.com|web-view|navigateTo|openLocation/i.test(WXML), '不应包含 GitHub 跳转降级');
  assert.ok(!/bindtap="copyMarkdown"/.test(WXML));
  assert.ok(!/copyMarkdown|copyIssueLink|buildIssueMarkdown|openIssue|github\.com/i.test(SUBMIT_JS));
});

test('投稿 UX：切换门店会同步替换门店ID与坐标且不会错发旧门店信息', async () => {
  const requestHandler = makeBundledRequest();
  const mock = createWxMock({ request: requestHandler });
  const { page, calls } = loadSubmit({
    wxMock: mock,
    config: { cloudEnv: 'test-env', dataBaseUrl: '' },
  });
  page.onLoad({ type: 'update' });
  await flush(3);
  const idxOf = (id) => page.data.storeOptions.findIndex((o) => o.id === id);
  const idx1 = idxOf('store-sh-001');
  const idx10 = idxOf('store-sh-010');
  assert.ok(idx1 > 0 && idx10 > 0, '应加载真实门店选项');

  page.onStoreChange({ detail: { value: idx1 } });
  await flush(3);
  assert.equal(page.data.form.store_id, 'store-sh-001');
  assert.equal(page.data.form.latitude, '31.2370814');
  assert.equal(page.data.form.longitude, '121.4832523');

  page.onStoreChange({ detail: { value: idx10 } });
  await flush(3);
  assert.equal(page.data.form.store_id, 'store-sh-010');
  assert.equal(page.data.form.name, '潮玩星球（新世界城周边店）');
  assert.equal(page.data.form.mall, '新世界城');
  assert.equal(page.data.form.latitude, '31.235026');
  assert.equal(page.data.form.longitude, '121.473636');
  assert.equal(page.data.storeIndex, idx10);

  page.onFieldInput({ currentTarget: { dataset: { field: 'source_url' } }, detail: { value: 'https://example.com/ux-switch' } });
  page.onPrivacyChange({ detail: { value: ['ack'] } });
  await page.submit();
  await flush(2);
  const call = calls.cloud.find((c) => c.type === 'callFunction');
  assert.ok(call, '应调用云函数');
  assert.equal(call.opts.data.store_id, 'store-sh-010');
  assert.equal(call.opts.data.name, '潮玩星球（新世界城周边店）');
  assert.equal(call.opts.data.latitude, 31.235026);
  assert.equal(call.opts.data.longitude, 121.473636);
});

test('投稿 UX：闭店公开字段与后端正文一致（保留载荷，正文不输出地址/坐标/商场楼层）', async () => {
  const requestHandler = makeBundledRequest();
  const mock = createWxMock({ cloudResult: { ok: true, issue_number: 789 }, request: requestHandler });
  const { page, calls } = loadSubmit({
    wxMock: mock,
    config: { cloudEnv: 'test-env', dataBaseUrl: '' },
  });
  page.onLoad({ type: 'closure' });
  await flush(3);
  const fields = page.data.publicFields.join('\n');
  assert.match(fields, /投稿类型、关联门店/);
  assert.match(fields, /坐标精度/, '闭店公开字段应包含后端正文会输出的坐标精度');
  assert.ok(!/坐标\s*$/.test(fields), '闭店不公开门店坐标数值');
  const idx = page.data.storeOptions.findIndex((o) => o.id === 'store-sh-001');
  assert.ok(idx > 0, '应加载真实门店选项');
  page.onStoreChange({ detail: { value: idx } });
  await flush(3);
  page.onFieldInput({ currentTarget: { dataset: { field: 'source_url' } }, detail: { value: 'https://example.com/ux-closure' } });
  page.onPrivacyChange({ detail: { value: ['ack'] } });
  await page.submit();
  await flush(2);
  const call = calls.cloud.find((c) => c.type === 'callFunction');
  assert.ok(call, '应调用云函数');
  const payload = call.opts.data;
  assert.equal(payload.type, 'closure');
  assert.equal(payload.store_id, 'store-sh-001');
  assert.equal(payload.coordinate_precision, 'mall');
  const lib = createRequire(import.meta.url)('../cloudfunctions/submitStoreIssue/lib.js');
  assert.deepEqual(lib.validateInput(payload), []);
  const body = lib.buildIssueBody(payload);
  assert.match(body, /### 反馈类型\n闭店/);
  assert.match(body, /### 关联门店ID（可选）\nstore-sh-001/);
  assert.match(body, /### 坐标精度\n商场\/建筑位置/);
  assert.ok(!/### 地址|### 纬度|### 经度|### 商场或建筑|### 楼层/.test(body), '闭店正文不应输出地址/坐标/商场楼层');
  assert.match(body, /### 方舟相关度/);
  assert.match(body, /### 商品类型/);
  assert.match(body, /### 探访日期/);
  assert.match(body, /### 公开来源链接/);
  assert.match(body, /### 来源类型/);
  assert.ok(!/### 补充说明/.test(body), '未填写补充说明时正文不输出该节');
  assert.ok(!/### 盒号/.test(body), '未填写盒号时正文不输出该节');
});

test('投稿 UX：搬迁预填门店详情后仍不携带旧坐标/旧精度', async () => {
  const requestHandler = makeBundledRequest();
  const mock = createWxMock({ cloudResult: { ok: true, issue_number: 901 }, request: requestHandler });
  const { page, calls } = loadSubmit({
    wxMock: mock,
    config: { cloudEnv: 'test-env', dataBaseUrl: '' },
  });
  page.onLoad({ type: 'move', storeId: 'store-sh-001', storeName: '三月兽（百联ZX创趣场店）' });
  await flush(4);
  assert.equal(page.data.form.latitude, '31.2370814', '详情预填应带出原门店坐标供页面展示');
  assert.equal(page.data.form.longitude, '121.4832523');
  page.onFieldInput({ currentTarget: { dataset: { field: 'address' } }, detail: { value: '上海市黄浦区新地址 99 号' } });
  page.onFieldInput({ currentTarget: { dataset: { field: 'source_url' } }, detail: { value: 'https://example.com/ux-move' } });
  page.onPrivacyChange({ detail: { value: ['ack'] } });
  await page.submit();
  await flush(2);
  const call = calls.cloud.find((c) => c.type === 'callFunction');
  assert.ok(call, '应调用云函数');
  const payload = call.opts.data;
  assert.equal(payload.type, 'move');
  assert.equal(payload.address, '上海市黄浦区新地址 99 号');
  assert.equal(payload.latitude, undefined, '搬迁无坐标时不得携带旧门店纬度');
  assert.equal(payload.longitude, undefined, '搬迁无坐标时不得携带旧门店经度');
  assert.equal(payload.coordinate_precision, undefined, '搬迁无坐标时不得携带精度');
  const lib = createRequire(import.meta.url)('../cloudfunctions/submitStoreIssue/lib.js');
  assert.deepEqual(lib.validateInput(payload), []);
  const body = lib.buildIssueBody(payload);
  assert.ok(!/### 新纬度|### 新经度/.test(body), '搬迁正文不得写入旧门店坐标');
});

test('投稿 UX：新增门店即使表单残留坐标也不携带坐标/精度', async () => {
  const mock = createWxMock({ cloudResult: { ok: true, issue_number: 902 } });
  const { page, calls } = loadSubmit({ wxMock: mock, config: { cloudEnv: 'test-env' } });
  page.onLoad({ type: 'new-store' });
  await flush(1);
  page.setData({
    'form.latitude': '31.2370814',
    'form.longitude': '121.4832523',
    'form.coordinate_precision': 'store',
  });
  const set = (field, value) =>
    page.onFieldInput({ currentTarget: { dataset: { field } }, detail: { value } });
  set('name', '测试新店');
  set('address', '上海市黄浦区测试路 1 号');
  set('source_url', 'https://example.com/ux-new');
  page.onPrivacyChange({ detail: { value: ['ack'] } });
  await page.submit();
  await flush(2);
  const payload = calls.cloud.find((c) => c.type === 'callFunction').opts.data;
  assert.equal(payload.latitude, undefined);
  assert.equal(payload.longitude, undefined);
  assert.equal(payload.coordinate_precision, undefined);
});

test('投稿 UX：隐私拦截疑似 OpenID 与带凭据 URL，但放行普通 openid-guide 链接', async () => {
  const mock = createWxMock({ cloudResult: { ok: true, issue_number: 903 } });
  const { page, calls } = loadSubmit({ wxMock: mock, config: { cloudEnv: 'test-env' } });
  page.onLoad({ type: 'new-store' });
  await flush(1);
  const set = (field, value) =>
    page.onFieldInput({ currentTarget: { dataset: { field } }, detail: { value } });
  set('name', '测试新店');
  set('address', '上海市黄浦区测试路 1 号');
  page.onPrivacyChange({ detail: { value: ['ack'] } });

  for (const url of [
    'https://user:pass@example.com/note',
    'https://user@example.com/note',
    'https://example.com/oABCDEFGHIJKLMNOPQRSTUVWXYZ12',
  ]) {
    set('source_url', url);
    const errors = page.validate();
    assert.ok(errors.some((e) => e.includes('隐私')), `${url} 应被隐私拦截`);
  }
  for (const notes of [
    '用户 openid: abc123456789',
    'wxid_abc123',
    'oABCDEFGHIJKLMNOPQRSTUVWXYZ12',
  ]) {
    set('source_url', 'https://example.com/openid-guide');
    set('notes', notes);
    assert.ok(page.validate().some((e) => e.includes('OpenID')), `${notes} 应判为 OpenID/wxid`);
  }
  set('notes', '普通说明');
  set('source_url', 'https://example.com/openid-guide');
  assert.deepEqual(page.validate(), [], '普通 openid-guide 链接应允许提交');
  await page.submit();
  await flush(2);
  assert.equal(calls.cloud.filter((c) => c.type === 'callFunction').length, 1);
});

test('投稿 UX：今天按 UTC+8 计算并同步到表单', async () => {
  const RealDate = Date;
  const fixed = Date.UTC(2026, 11, 27, 16, 30, 0); // 上海 2026-12-28 00:30
  class FakeDate extends RealDate {
    constructor(...args) {
      if (args.length === 0) super(fixed);
      else super(...args);
    }
    static now() {
      return fixed;
    }
  }
  globalThis.Date = FakeDate;
  try {
    const mock = createWxMock({ cloudResult: { ok: true, issue_number: 904 } });
    const { page, calls } = loadSubmit({ wxMock: mock, config: { cloudEnv: 'test-env' } });
    const geo = createRequire(import.meta.url)('../miniprogram/utils/geo.js');
    assert.equal(geo.todayString(), '2026-12-28');
    assert.equal(geo.todayString(new RealDate('2026-12-27T15:59:59Z')), '2026-12-27');
    assert.equal(geo.todayString(new RealDate('2026-12-27T16:00:00Z')), '2026-12-28');
    page.onLoad({ type: 'new-store' });
    await flush(1);
    assert.equal(page.data.today, '2026-12-28');
    assert.equal(page.data.form.visited_at, '2026-12-28');
    const set = (field, value) =>
      page.onFieldInput({ currentTarget: { dataset: { field } }, detail: { value } });
    set('name', '跨天测试店');
    set('address', '上海市黄浦区测试路 1 号');
    set('source_url', 'https://example.com/tz');
    page.onPrivacyChange({ detail: { value: ['ack'] } });
    assert.deepEqual(page.validate(), []);
    await page.submit();
    await flush(2);
    assert.equal(calls.cloud.find((c) => c.type === 'callFunction').opts.data.visited_at, '2026-12-28');
  } finally {
    globalThis.Date = RealDate;
  }
});
