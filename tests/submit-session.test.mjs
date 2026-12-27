import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { createWxMock, flush, loadMiniModule, loadPage } from './helpers/miniprogram-harness.mjs';

function findDataModule() {
  return loadMiniModule('utils/data.js');
}

const require = createRequire(import.meta.url);

function fill(page, overrides = {}) {
  const set = (field, value) =>
    page.onFieldInput({ currentTarget: { dataset: { field } }, detail: { value } });
  set('name', overrides.name || '会话测试谷店');
  set('mall', '会话测试商场');
  set('floor', '2F');
  set('address', overrides.address || '上海市黄浦区会话路 1 号');
  set('source_url', overrides.source_url || 'https://example.com/session');
  set('box_nos', '52.0');
  set('notes', overrides.notes || '仅客观信息');
  page.onProductsChange({ detail: { value: ['official_goods'] } });
  page.onPrivacyChange({ detail: { value: ['ack'] } });
}

function submitCalls(calls) {
  return calls.cloud.filter(
    (c) => c.type === 'callFunction' && c.opts && c.opts.name === 'submitStoreIssue'
  );
}

test('投稿会话：PENDING 退出重入恢复同 ID 与原内容，且不自动重发', async () => {
  const mock = createWxMock({
    cloudResult: { ok: false, code: 'PENDING', message: '投稿正在处理中，请勿重复提交，请稍后重试' },
  });
  const first = loadPage('pages/submit/submit.js', { wxMock: mock, config: { cloudEnv: 'test-env' } });
  first.page.onLoad({ type: 'new-store' });
  await flush(1);
  fill(first.page);
  const requestId = first.page.data.form.requestId;
  await first.page.submit();
  await flush(2);
  assert.equal(submitCalls(first.calls).length, 1);
  assert.equal(first.page.data.pendingSubmission.state, 'pending');
  const callsBefore = submitCalls(first.calls).length;

  const second = loadPage('pages/submit/submit.js', { wxMock: mock, config: { cloudEnv: 'test-env' } });
  second.page.onLoad({ type: 'new-store' });
  await flush(2);
  assert.equal(submitCalls(first.calls).length - callsBefore, 0, '重入不得自动重发');
  assert.equal(second.page.data.form.name, '会话测试谷店');
  assert.equal(second.page.data.form.address, '上海市黄浦区会话路 1 号');
  assert.equal(second.page.data.form.privacy_ack, true);
  assert.equal(second.page.data.form.requestId, requestId);
  assert.equal(second.page.data.pendingSubmission.state, 'pending');
  assert.equal(second.page.data.pendingSubmission.requestId, requestId);
  assert.equal(mock.storage.size, 0, '不得写入本地存储');
});

test('投稿会话：快速重复点击仅发起一次提交', async () => {
  let resolveCall;
  const sent = [];
  const mock = createWxMock({
    cloudHandler: (opts) => {
      sent.push(opts.data);
      return new Promise((resolve) => {
        resolveCall = resolve;
      });
    },
  });
  const { page, calls } = loadPage('pages/submit/submit.js', {
    wxMock: mock,
    config: { cloudEnv: 'test-env' },
  });
  page.onLoad({ type: 'new-store' });
  await flush(1);
  fill(page);
  const p1 = page.submit();
  const p2 = page.submit();
  await flush(1);
  assert.equal(sent.length, 1);
  resolveCall({ result: { ok: true, issue_number: 913 } });
  await Promise.all([p1, p2]);
  await flush(2);
  assert.equal(sent.length, 1);
  assert.ok(calls.showModal.some((m) => m.title === '提交成功'));
  assert.equal(page.data.form.name, '');
});

test('投稿会话：PENDING 后编辑内容不能重试原投稿，需放弃后新建', async () => {
  const sent = [];
  const mock = createWxMock({
    cloudHandler: (opts) => {
      sent.push(opts.data);
      return Promise.resolve({ result: { ok: false, code: 'PENDING' } });
    },
  });
  const { page, calls } = loadPage('pages/submit/submit.js', {
    wxMock: mock,
    config: { cloudEnv: 'test-env' },
  });
  page.onLoad({ type: 'new-store' });
  await flush(1);
  fill(page);
  await page.submit();
  await flush(2);
  assert.equal(sent.length, 1);

  const realNow = Date.now;
  const future = realNow() + 10000;
  Date.now = () => future;
  try {
    page.onFieldInput({ currentTarget: { dataset: { field: 'notes' } }, detail: { value: '改过的说明' } });
    await page.retryPending();
    await flush(2);
  } finally {
    Date.now = realNow;
  }
  assert.equal(sent.length, 1);
  assert.ok(calls.showModal.some((m) => m.title === '上次投稿结果未确认'));

  await page.abandonPending();
  await flush(1);
  assert.equal(page.data.pendingSubmission, null);
  assert.equal(page.data.form.name, '会话测试谷店');
});

test('投稿会话：PENDING 阻止普通重复提交，冷却后可显式以原 ID 原内容重试', async () => {
  const sent = [];
  const mock = createWxMock({
    cloudHandler: (opts) => {
      sent.push(opts.data);
      return Promise.resolve({ result: { ok: false, code: 'PENDING' } });
    },
  });
  const { page, calls } = loadPage('pages/submit/submit.js', {
    wxMock: mock,
    config: { cloudEnv: 'test-env' },
  });
  page.onLoad({ type: 'new-store' });
  await flush(1);
  fill(page);
  const requestId = page.data.form.requestId;
  await page.submit();
  await flush(2);
  assert.equal(sent.length, 1);

  // 普通提交被阻止，不产生新调用
  await page.submit();
  await flush(2);
  assert.equal(sent.length, 1);
  assert.ok(calls.showModal.some((m) => m.title === '投稿正在处理中'));

  // 冷却期内显式重试被拒绝
  await page.retryPending();
  await flush(2);
  assert.equal(sent.length, 1);
  assert.ok(calls.showModal.some((m) => m.title === '请稍后重试'));

  // 冷却结束后显式重试，仅使用原 ID 与原内容
  const realNow = Date.now;
  const future = realNow() + 10000;
  Date.now = () => future;
  try {
    await page.retryPending();
    await flush(2);
  } finally {
    Date.now = realNow;
  }
  assert.equal(sent.length, 2);
  assert.equal(sent[1].requestId, requestId);
  assert.equal(sent[1].name, '会话测试谷店');
  assert.equal(sent[1].address, '上海市黄浦区会话路 1 号');
  assert.equal(sent[1].source_url, 'https://example.com/session');
});

test('投稿会话：未知结果时编辑内容不复用旧 ID，明确放弃后新建新 ID', async () => {
  let attempts = 0;
  const sent = [];
  const mock = createWxMock({
    cloudHandler: (opts) => {
      attempts += 1;
      sent.push(opts.data);
      if (attempts === 1) return new Promise(() => {});
      return Promise.resolve({ result: { ok: true, issue_number: 910 } });
    },
  });
  const { page, calls } = loadPage('pages/submit/submit.js', {
    wxMock: mock,
    config: { cloudEnv: 'test-env' },
  });
  page.onLoad({ type: 'new-store' });
  await flush(1);
  page.submitTimeoutMs = 20;
  fill(page);
  const firstId = page.data.form.requestId;
  await page.submit();
  await flush(2);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].requestId, firstId);
  assert.equal(page.data.pendingSubmission.state, 'unknown');

  // 编辑内容后普通提交使用新 ID，不复用旧 ID
  page.submitTimeoutMs = 200;
  page.onFieldInput({ currentTarget: { dataset: { field: 'notes' } }, detail: { value: '修改后的说明' } });
  await page.submit();
  await flush(2);
  assert.equal(sent.length, 2);
  assert.notEqual(sent[1].requestId, firstId);
  assert.equal(sent[1].notes, '修改后的说明');
  assert.equal(page.data.form.name, '');
  assert.ok(calls.showModal.some((m) => m.title === '提交成功'));

  // 重新构造未知结果并明确放弃
  const mock2 = createWxMock({
    cloudHandler: () => new Promise(() => {}),
  });
  const second = loadPage('pages/submit/submit.js', {
    wxMock: mock2,
    config: { cloudEnv: 'test-env' },
  });
  second.page.onLoad({ type: 'new-store' });
  await flush(1);
  second.page.submitTimeoutMs = 20;
  fill(second.page, { name: '放弃测试谷店' });
  const oldId = second.page.data.form.requestId;
  await second.page.submit();
  await flush(2);
  assert.equal(second.page.data.pendingSubmission.state, 'unknown');
  await second.page.abandonPending();
  await flush(1);
  assert.equal(second.page.data.pendingSubmission, null);
  assert.notEqual(second.page.data.form.requestId, oldId);
});

test('投稿会话：未知结果超时不误报成功，超时后重试沿用原 ID 并成功清理', async () => {
  let attempts = 0;
  const sent = [];
  const mock = createWxMock({
    cloudHandler: (opts) => {
      attempts += 1;
      sent.push(opts.data);
      if (attempts === 1) return new Promise(() => {});
      return Promise.resolve({ result: { ok: true, issue_number: 911 } });
    },
  });
  const { page, calls } = loadPage('pages/submit/submit.js', {
    wxMock: mock,
    config: { cloudEnv: 'test-env' },
  });
  page.onLoad({ type: 'new-store' });
  await flush(1);
  page.submitTimeoutMs = 20;
  fill(page);
  const requestId = page.data.form.requestId;
  await page.submit();
  await flush(2);
  assert.ok(calls.showModal.some((m) => m.title === '提交失败' && /提交超时/.test(m.content)));
  assert.ok(!calls.showModal.some((m) => m.title === '提交成功'));
  assert.equal(page.data.pendingSubmission.state, 'unknown');
  assert.equal(page.data.form.name, '会话测试谷店');

  page.submitTimeoutMs = 200;
  await page.retryPending();
  await flush(2);
  assert.equal(sent.length, 2);
  assert.equal(sent[1].requestId, requestId);
  assert.ok(calls.showModal.some((m) => m.title === '提交成功'));
  assert.equal(page.data.pendingSubmission, null);
  assert.equal(page.data.form.requestId !== requestId, true);
});

test('投稿会话：成功后清理，过期后不恢复，手动清理本机数据一并清除', async () => {
  let mode = 'pending';
  const mock = createWxMock({
    cloudHandler: () => {
      if (mode === 'pending') {
        return Promise.resolve({ result: { ok: false, code: 'PENDING' } });
      }
      return Promise.resolve({ result: { ok: true, issue_number: 912 } });
    },
  });
  const first = loadPage('pages/submit/submit.js', { wxMock: mock, config: { cloudEnv: 'test-env' } });
  first.page.onLoad({ type: 'new-store' });
  await flush(1);
  fill(first.page, { name: '过期测试谷店' });
  await first.page.submit();
  await flush(2);
  assert.equal(first.page.data.pendingSubmission.state, 'pending');

  // 过期后重入不恢复
  const realNow = Date.now;
  Date.now = () => realNow() + 11 * 60 * 1000;
  try {
    const expired = loadPage('pages/submit/submit.js', {
      wxMock: mock,
      config: { cloudEnv: 'test-env' },
    });
    expired.page.onLoad({ type: 'new-store' });
    await flush(1);
    assert.equal(expired.page.data.form.name, '');
    assert.equal(expired.page.data.pendingSubmission, null);
  } finally {
    Date.now = realNow;
  }

  // 手动清理本机数据一并清理会话
  const third = loadPage('pages/submit/submit.js', { wxMock: mock, config: { cloudEnv: 'test-env' } });
  third.page.onLoad({ type: 'new-store' });
  await flush(1);
  fill(third.page, { name: '手动清理测试谷店' });
  await third.page.submit();
  await flush(2);
  assert.equal(third.page.data.pendingSubmission.state, 'pending');

  const about = loadPage('pages/about/about.js', {
    wxMock: mock,
    config: { dataBaseUrl: '' },
    appData: { city: 'shanghai' },
  });
  about.page.confirmClearLocalData();
  const fourth = loadPage('pages/submit/submit.js', { wxMock: mock, config: { cloudEnv: 'test-env' } });
  fourth.page.onLoad({ type: 'new-store' });
  await flush(1);
  assert.equal(fourth.page.data.form.name, '');
  assert.equal(fourth.page.data.pendingSubmission, null);

  // 成功路径清理
  mode = 'success';
  fill(fourth.page, { name: '成功清理测试谷店' });
  await fourth.page.submit();
  await flush(2);
  assert.equal(fourth.page.data.pendingSubmission, null);
  const fifth = loadPage('pages/submit/submit.js', { wxMock: mock, config: { cloudEnv: 'test-env' } });
  fifth.page.onLoad({ type: 'new-store' });
  await flush(1);
  assert.equal(fifth.page.data.form.name, '');
});

test('投稿会话：按入口/门店/类型隔离，不同店不串数据且无本地明文与自动投稿', async () => {
  const mock = createWxMock({
    cloudResult: { ok: false, code: 'PENDING' },
  });
  const storeA = loadPage('pages/submit/submit.js', { wxMock: mock, config: { cloudEnv: 'test-env' } });
  storeA.page.onLoad({ type: 'observation', storeId: 'store-sh-001', storeName: '门店A' });
  await flush(2);
  fill(storeA.page, { name: '', address: '' });
  storeA.page.onFieldInput({ currentTarget: { dataset: { field: 'source_url' } }, detail: { value: 'https://example.com/store-a' } });
  storeA.page.onPrivacyChange({ detail: { value: ['ack'] } });
  await storeA.page.submit();
  await flush(2);
  assert.equal(storeA.page.data.pendingSubmission.state, 'pending');
  const callsBefore = submitCalls(storeA.calls).length;

  const storeB = loadPage('pages/submit/submit.js', { wxMock: mock, config: { cloudEnv: 'test-env' } });
  storeB.page.onLoad({ type: 'observation', storeId: 'store-sh-002', storeName: '门店B' });
  await flush(2);
  assert.equal(storeB.page.data.form.name, '门店B');
  assert.equal(storeB.page.data.form.store_id, 'store-sh-002');
  assert.equal(storeB.page.data.pendingSubmission, null);
  assert.equal(submitCalls(storeA.calls).length - callsBefore, 0);

  const otherType = loadPage('pages/submit/submit.js', { wxMock: mock, config: { cloudEnv: 'test-env' } });
  otherType.page.onLoad({ type: 'closure', storeId: 'store-sh-001', storeName: '门店A' });
  await flush(2);
  assert.equal(otherType.page.data.form.type, 'closure');
  assert.equal(otherType.page.data.pendingSubmission, null);

  // 不写本地存储明文
  for (const key of mock.storage.keys()) {
    assert.ok(!/会话测试|门店A|example\.com\/store-a/.test(String(key)), '不得写入明文内容到存储键');
  }
  for (const value of mock.storage.values()) {
    assert.ok(!/会话测试|门店A|example\.com\/store-a/.test(JSON.stringify(value)), '不得写入明文内容到存储值');
  }
});

test('投稿会话：同门店不同入口隔离，手动清理在缓存清理失败时也清理会话', async () => {
  const mock = createWxMock({ cloudResult: { ok: false, code: 'PENDING' } });
  const submitEntry = loadPage('pages/submit/submit.js', { wxMock: mock, config: { cloudEnv: 'test-env' } });
  submitEntry.page.onLoad({ type: 'new-store', entry: 'nearby' });
  await flush(1);
  fill(submitEntry.page, { name: '入口隔离测试店' });
  await submitEntry.page.submit();
  await flush(2);
  assert.equal(submitEntry.page.data.pendingSubmission.state, 'pending');

  const otherEntry = loadPage('pages/submit/submit.js', { wxMock: mock, config: { cloudEnv: 'test-env' } });
  otherEntry.page.onLoad({ type: 'new-store', entry: 'detail' });
  await flush(1);
  assert.equal(otherEntry.page.data.pendingSubmission, null);
  assert.equal(otherEntry.page.data.form.name, '');

  const about = loadPage('pages/about/about.js', {
    wxMock: mock,
    config: { dataBaseUrl: '' },
    appData: { city: 'shanghai' },
  });
  const dataModule = findDataModule();
  const original = dataModule.clearCache;
  dataModule.clearCache = () => {
    throw new Error('storage failure');
  };
  try {
    about.page.confirmClearLocalData();
  } finally {
    dataModule.clearCache = original;
  }

  const reentered = loadPage('pages/submit/submit.js', { wxMock: mock, config: { cloudEnv: 'test-env' } });
  reentered.page.onLoad({ type: 'new-store', entry: 'nearby' });
  await flush(1);
  assert.equal(reentered.page.data.pendingSubmission, null);
  assert.equal(reentered.page.data.form.name, '');
});

test('投稿会话：INTERNAL_ERROR/无响应/传输失败保留原编号与内容并锁定，同 ID 显式重试后成功清理', async () => {
  const cases = [
    { label: 'INTERNAL_ERROR', cloudHandler: () => Promise.resolve({ result: { ok: false, code: 'INTERNAL_ERROR' } }) },
    { label: '无响应', cloudHandler: () => new Promise(() => {}) },
    { label: '传输失败', cloudHandler: () => Promise.reject(new Error('network fail')) },
  ];
  for (const item of cases) {
    const sent = [];
    const mock = createWxMock({
      cloudHandler: (opts) => {
        sent.push(opts.data);
        if (sent.length === 1) return item.cloudHandler(opts);
        return Promise.resolve({ result: { ok: true, issue_number: 940 } });
      },
    });
    const first = loadPage('pages/submit/submit.js', { wxMock: mock, config: { cloudEnv: 'test-env' } });
    first.page.onLoad({ type: 'new-store' });
    await flush(1);
    first.page.submitTimeoutMs = 20;
    fill(first.page, { name: item.label + '谷店' });
    const requestId = first.page.data.form.requestId;
    await first.page.submit();
    await flush(3);
    assert.equal(sent.length, 1, item.label + ' 应只发送一次');
    assert.equal(first.page.data.form.requestId, requestId, item.label + ' 应保留原编号');
    assert.equal(first.page.data.form.name, item.label + '谷店');
    assert.equal(first.page.data.pendingSubmission.state, 'unknown', item.label + ' 结果应为 unknown');
    assert.equal(first.page.data.sessionLocked, true, item.label + ' 应锁定类型/门店');

    // 结果不明时禁止切换类型或门店
    first.page.onTypeChange({ detail: { value: 2 } });
    assert.equal(first.page.data.form.type, 'new-store', item.label + ' 禁止切换类型');
    first.page.onStoreChange({ detail: { value: 1 } });
    assert.equal(first.page.data.form.type, 'new-store');
    assert.ok(first.calls.showModal.some((m) => m.title === '上次投稿结果未确认'));

    // 重入恢复同 ID 与内容，跨页面仍锁定
    const second = loadPage('pages/submit/submit.js', { wxMock: mock, config: { cloudEnv: 'test-env' } });
    second.page.onLoad({ type: 'new-store' });
    await flush(2);
    assert.equal(sent.length, 1, item.label + ' 重入不得自动发送');
    assert.equal(second.page.data.form.requestId, requestId);
    assert.equal(second.page.data.pendingSubmission.state, 'unknown');
    assert.equal(second.page.data.sessionLocked, true);

    // 显式重试沿用原编号与原内容
    second.page.submitTimeoutMs = 200;
    await second.page.retryPending();
    await flush(2);
    assert.equal(sent.length, 2);
    assert.equal(sent[1].requestId, requestId, item.label + ' 重试必须沿用原编号');
    assert.equal(sent[1].name, item.label + '谷店');
    assert.ok(second.calls.showModal.some((m) => m.title === '提交成功'));
    assert.equal(second.page.data.pendingSubmission, null);
  }
});

test('投稿会话：已确认未发送（RATE_LIMITED/VALIDATION_FAILED）可编辑内容并新建', async () => {
  for (const code of ['RATE_LIMITED', 'VALIDATION_FAILED']) {
    const sent = [];
    const mock = createWxMock({
      cloudHandler: (opts) => {
        sent.push(opts.data);
        if (sent.length === 1) return Promise.resolve({ result: { ok: false, code } });
        return Promise.resolve({ result: { ok: true, issue_number: 941 } });
      },
    });
    const { page } = loadPage('pages/submit/submit.js', { wxMock: mock, config: { cloudEnv: 'test-env' } });
    page.onLoad({ type: 'new-store' });
    await flush(1);
    fill(page, { name: code + '谷店' });
    const firstId = page.data.form.requestId;
    await page.submit();
    await flush(2);
    assert.equal(page.data.pendingSubmission, null, code + ' 确认未发送应清理锁定');
    assert.equal(page.data.sessionLocked, false);
    page.onFieldInput({ currentTarget: { dataset: { field: 'name' } }, detail: { value: code + '改店' } });
    await page.submit();
    await flush(2);
    assert.equal(sent[1].name, code + '改店');
    assert.notEqual(sent[1].requestId, firstId, code + ' 已确认未发送修改后可新建');
  }
});

test('投稿会话：真实门店路由未带 entry 也可跨页面稳定恢复，不同门店不串数据', async () => {
  const sent = [];
  const mock = createWxMock({
    cloudHandler: (opts) => {
      sent.push(opts.data);
      return Promise.resolve({ result: { ok: false, code: 'PENDING' } });
    },
    request: () => {},
  });
  const first = loadPage('pages/submit/submit.js', { wxMock: mock, config: { cloudEnv: 'test-env', dataBaseUrl: '' } });
  first.page.onLoad({ type: 'observation', storeId: 'store-sh-001', storeName: '门店A' });
  await flush(3);
  first.page.onFieldInput({ currentTarget: { dataset: { field: 'source_url' } }, detail: { value: 'https://example.com/route-a' } });
  first.page.onPrivacyChange({ detail: { value: ['ack'] } });
  await first.page.submit();
  await flush(2);
  assert.equal(sent.length, 1);
  const firstId = first.page.data.form.requestId;
  assert.equal(first.page.data.pendingSubmission.state, 'pending');

  // 再次进入同一真实门店路由（store.js 不带 entry）
  const second = loadPage('pages/submit/submit.js', { wxMock: mock, config: { cloudEnv: 'test-env', dataBaseUrl: '' } });
  second.page.onLoad({ type: 'observation', storeId: 'store-sh-001', storeName: '门店A' });
  await flush(3);
  assert.equal(sent.length, 1, '重入不得自动发送');
  assert.equal(second.page.data.form.requestId, firstId);
  assert.equal(second.page.data.pendingSubmission.state, 'pending');
  assert.equal(second.page.data.form.source_url, 'https://example.com/route-a');

  // 另一门店路由不得复用门店A的内容
  const other = loadPage('pages/submit/submit.js', { wxMock: mock, config: { cloudEnv: 'test-env', dataBaseUrl: '' } });
  other.page.onLoad({ type: 'observation', storeId: 'store-sh-002', storeName: '门店B' });
  await flush(3);
  assert.equal(other.page.data.pendingSubmission, null);
  assert.equal(other.page.data.form.store_id, 'store-sh-002');
  assert.equal(other.page.data.form.source_url, '');

  // 手动填写门店名时不同名称不共用会话
  const manualMock = createWxMock({
    cloudHandler: () => Promise.resolve({ result: { ok: false, code: 'PENDING' } }),
    request: () => {},
  });
  const manual = loadPage('pages/submit/submit.js', { wxMock: manualMock, config: { cloudEnv: 'test-env', dataBaseUrl: '' } });
  manual.page.onLoad({ type: 'update' });
  await flush(2);
  manual.page.setData({ manualStoreName: true, 'form.name': '手动店A' });
  manual.page.onFieldInput({ currentTarget: { dataset: { field: 'source_url' } }, detail: { value: 'https://example.com/manual-a' } });
  manual.page.onPrivacyChange({ detail: { value: ['ack'] } });
  await manual.page.submit();
  await flush(2);
  assert.equal(manual.page.data.pendingSubmission.state, 'pending');

  const manualOther = loadPage('pages/submit/submit.js', { wxMock: manualMock, config: { cloudEnv: 'test-env', dataBaseUrl: '' } });
  manualOther.page.onLoad({ type: 'update' });
  await flush(2);
  manualOther.page.setData({ manualStoreName: true, 'form.name': '手动店B' });
  manualOther.page.refreshPending();
  assert.equal(manualOther.page.data.pendingSubmission, null, '不同手动店名不得复用手动店A会话');
});

test('投稿会话：提交发出即记忆，在途退出/迟到响应不删除新会话也不弹离页提示', async () => {
  let resolveOld;
  const sent = [];
  const mock = createWxMock({
    cloudHandler: (opts) => {
      sent.push(opts.data);
      if (sent.length === 1) return new Promise((resolve) => { resolveOld = resolve; });
      return Promise.resolve({ result: { ok: true, issue_number: 942 } });
    },
  });
  const first = loadPage('pages/submit/submit.js', { wxMock: mock, config: { cloudEnv: 'test-env' } });
  first.page.onLoad({ type: 'new-store' });
  await flush(1);
  fill(first.page, { name: '在途谷店' });
  first.page.submitTimeoutMs = 500;
  const inflight = first.page.submit();
  await flush(1);
  assert.equal(first.page.data.pendingSubmission.state, 'pending');
  assert.equal(sent.length, 1);

  // 处理在途时退出再重入：恢复原会话且不自动重发
  first.page.onHide();
  const second = loadPage('pages/submit/submit.js', { wxMock: mock, config: { cloudEnv: 'test-env' } });
  second.page.onLoad({ type: 'new-store' });
  await flush(2);
  assert.equal(second.page.data.pendingSubmission.state, 'pending');
  assert.equal(second.page.data.form.requestId, sent[0].requestId);
  assert.equal(sent.length, 1);

  // 用户明确放弃，重建新会话
  await second.page.abandonPending();
  await flush(1);
  assert.equal(second.page.data.pendingSubmission, null);
  fill(second.page, { name: '新会话谷店' });
  second.page.submitTimeoutMs = 200;
  await second.page.submit();
  await flush(2);
  assert.equal(sent.length, 2);
  const newId = sent[1].requestId;
  assert.ok(second.calls.showModal.some((m) => m.title === '提交成功'));

  // 旧页面迟到成功：不得删除或影响新页面会话，也不得在旧页面弹成功提示
  const oldModalCount = first.calls.showModal.length;
  resolveOld({ result: { ok: true, issue_number: 943 } });
  await inflight;
  await flush(2);
  assert.ok(!first.calls.showModal.slice(oldModalCount).some((m) => m.title === '提交成功'), '离页迟到响应不得弹成功');
  assert.equal(sent.length, 2);

  // 新页面再建一条未确认会话，旧迟到响应不得清掉它
  const third = loadPage('pages/submit/submit.js', { wxMock: mock, config: { cloudEnv: 'test-env' } });
  third.page.onLoad({ type: 'new-store' });
  await flush(2);
  fill(third.page, { name: '新会话谷店' });
  await third.page.submit();
  await flush(2);
  assert.notEqual(third.page.data.form.requestId, newId);
});

test('投稿会话：手动清理后迟到的旧响应与旧页面不得复活会话', async () => {
  let resolveCall;
  const sent = [];
  const mock = createWxMock({
    cloudHandler: (opts) => {
      sent.push(opts.data);
      if (sent.length === 1) return new Promise((resolve) => { resolveCall = resolve; });
      return Promise.resolve({ result: { ok: true, issue_number: 944 } });
    },
  });
  const first = loadPage('pages/submit/submit.js', { wxMock: mock, config: { cloudEnv: 'test-env' } });
  first.page.onLoad({ type: 'new-store' });
  await flush(1);
  fill(first.page, { name: '清理测试谷店' });
  const inflight = first.page.submit();
  await flush(1);
  assert.equal(sent.length, 1);
  assert.equal(first.page.data.pendingSubmission.state, 'pending');

  // 手动清理本机数据会清空会话
  const about = loadPage('pages/about/about.js', {
    wxMock: mock,
    config: { dataBaseUrl: '' },
    appData: { city: 'shanghai' },
  });
  about.page.confirmClearLocalData();

  // 清理后重入为空白
  const second = loadPage('pages/submit/submit.js', { wxMock: mock, config: { cloudEnv: 'test-env' } });
  second.page.onLoad({ type: 'new-store' });
  await flush(2);
  assert.equal(second.page.data.pendingSubmission, null);
  assert.equal(second.page.data.form.name, '');

  // 清理后迟到的旧响应不得复活会话或弹提示
  const before = first.calls.showModal.length;
  resolveCall({ result: { ok: false, code: 'PENDING' } });
  await inflight;
  await flush(2);
  assert.equal(first.calls.showModal.length, before, '清理后旧响应不得弹提示');
  const third = loadPage('pages/submit/submit.js', { wxMock: mock, config: { cloudEnv: 'test-env' } });
  third.page.onLoad({ type: 'new-store' });
  await flush(2);
  assert.equal(third.page.data.pendingSubmission, null);
  assert.equal(third.page.data.form.name, '');
});

test('投稿会话：未配置云环境/云初始化失败确认未发送，不锁定类型门店', async () => {
  for (const mode of ['no-config', 'init-fail']) {
    const mock = createWxMock({});
    if (mode === 'init-fail') {
      mock.wx.cloud.init = () => {
        throw new Error('init fail');
      };
    }
    const { page } = loadPage('pages/submit/submit.js', {
      wxMock: mock,
      config: { cloudEnv: mode === 'no-config' ? '' : 'test-env' },
    });
    page.onLoad({ type: 'new-store' });
    await flush(1);
    fill(page, { name: mode + '谷店' });
    await page.submit();
    await flush(2);
    assert.equal(page.data.pendingSubmission, null, mode + ' 确认未发送不应锁定');
    assert.equal(page.data.sessionLocked, false);
    page.onTypeChange({ detail: { value: 4 } });
    assert.equal(page.data.form.type, 'move', mode + ' 确认未发送应允许切换类型');
  }
});

test('投稿会话：手动清理时在途提交恢复可交互且后续不得复活', async () => {
  let resolveCall;
  const mock = createWxMock({
    cloudHandler: () => new Promise((resolve) => { resolveCall = resolve; }),
  });
  const first = loadPage('pages/submit/submit.js', { wxMock: mock, config: { cloudEnv: 'test-env' } });
  first.page.onLoad({ type: 'new-store' });
  await flush(1);
  fill(first.page, { name: '清理在途谷店' });
  const inflight = first.page.submit();
  await flush(1);
  assert.equal(first.page.data.submitting, true);
  assert.equal(first.page.data.sessionLocked, true);

  const about = loadPage('pages/about/about.js', {
    wxMock: mock,
    config: { dataBaseUrl: '' },
    appData: { city: 'shanghai' },
  });
  about.page.confirmClearLocalData();

  // 同一页面返回显示后应解除在途状态与锁定
  first.page.onShow();
  await flush(1);
  assert.equal(first.page.data.submitting, false);
  assert.equal(first.page.data.sessionLocked, false);
  assert.equal(first.page.data.pendingSubmission, null);

  // 迟到响应不得恢复旧会话
  const before = first.calls.showModal.length;
  resolveCall({ result: { ok: false, code: 'PENDING' } });
  await inflight;
  await flush(2);
  assert.equal(first.calls.showModal.length, before);
  assert.equal(first.page.data.pendingSubmission, null);
});

test('投稿会话：关于页清理后返回提交页重置表单与ID并重新可提交，旧回包无副作用', async () => {
  let resolveOld;
  const sent = [];
  const mock = createWxMock({
    cloudHandler: (opts) => {
      sent.push(opts.data);
      if (sent.length === 1) return new Promise((resolve) => { resolveOld = resolve; });
      return Promise.resolve({ result: { ok: true, issue_number: 945 } });
    },
  });
  const first = loadPage('pages/submit/submit.js', { wxMock: mock, config: { cloudEnv: 'test-env' } });
  first.page.onLoad({ type: 'new-store' });
  await flush(1);
  fill(first.page, { name: '清理前谷店', notes: '清理前旧说明' });
  const oldId = first.page.data.form.requestId;
  const inflight = first.page.submit();
  await flush(1);
  assert.equal(sent.length, 1);
  assert.equal(first.page.data.submitting, true);
  assert.equal(first.page.data.pendingSubmission.state, 'pending');

  const about = loadPage('pages/about/about.js', {
    wxMock: mock,
    config: { dataBaseUrl: '' },
    appData: { city: 'shanghai' },
  });
  const originalShowModal = mock.wx.showModal;
  let modal = null;
  mock.wx.showModal = (opts) => {
    modal = opts;
  };
  about.page.clearLocalData();
  mock.wx.showModal = originalShowModal;
  assert.ok(modal);
  assert.match(modal.content, /将清除本机保存的城市、搜索记录与地图数据/);
  assert.match(modal.content, /未确认的投稿恢复记录/);
  assert.match(modal.content, /不能撤回已公开内容/);
  assert.match(modal.content, /不会修改微信授权设置/);
  modal.success({ confirm: true });

  // 清理后返回当前提交页：重置陈旧表单、会话与 ID，且重新获得活跃提交能力
  first.page.onShow();
  await flush(1);
  assert.notEqual(first.page.data.form.requestId, oldId, '清理后应生成新 ID');
  const newId = first.page.data.form.requestId;
  assert.equal(first.page.data.pendingSubmission, null);
  assert.equal(first.page.data.sessionLocked, false);
  assert.equal(first.page.data.submitting, false);
  assert.equal(first.page.data.form.name, '');
  assert.equal(first.page.data.form.mall, '');
  assert.equal(first.page.data.form.floor, '');
  assert.equal(first.page.data.form.address, '');
  assert.equal(first.page.data.form.box_nos, '');
  assert.equal(first.page.data.form.source_url, '');
  assert.equal(first.page.data.form.notes, '');
  assert.equal(first.page.data.form.privacy_ack, false);
  assert.equal(first.page.data.manualStoreName, false);

  // 旧在途响应迟到：不得覆盖清理后新表单、不得弹旧回执
  fill(first.page, { name: '清理后新谷店', notes: '清理后新说明' });
  resolveOld({ result: { ok: true, issue_number: 999 } });
  await inflight;
  await flush(2);
  assert.equal(first.page.data.form.name, '清理后新谷店');
  assert.equal(first.page.data.form.requestId, newId);
  assert.equal(first.page.data.pendingSubmission, null);
  assert.equal(first.page.data.submitting, false);
  assert.ok(!first.calls.showModal.some((m) => m.title === '提交成功'), '旧回包不得弹成功');

  // 当前页重新提交新内容应正常成功
  await first.page.submit();
  await flush(2);
  assert.equal(sent.length, 2);
  assert.equal(sent[1].requestId, newId);
  assert.equal(sent[1].name, '清理后新谷店');
  assert.ok(first.calls.showModal.some((m) => m.title === '提交成功' && m.content === '投稿编号：#945'));
  assert.equal(first.page.data.pendingSubmission, null);
  assert.equal(first.page.data.form.name, '');
  assert.equal(first.page.data.form.requestId !== newId, true);
});
