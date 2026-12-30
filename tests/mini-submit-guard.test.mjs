import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createWxMock, flush, loadMiniModule, loadPage } from './helpers/miniprogram-harness.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function setField(page, field, value) {
  page.onFieldInput({ currentTarget: { dataset: { field } }, detail: { value } });
}

function fillShanghaiNewStore(page, overrides = {}) {
  setField(page, 'name', overrides.name || '守卫测试谷店');
  setField(page, 'mall', '测试商场');
  setField(page, 'floor', '2F');
  setField(page, 'address', overrides.address || '上海市黄浦区守卫路 1 号');
  setField(page, 'source_url', overrides.source_url || 'https://example.com/submit-guard');
  page.onPrivacyChange({ detail: { value: overrides.privacy === false ? [] : ['ack'] } });
}

function makeEnvWx(envVersion, platform) {
  const mock = createWxMock({ cloudResult: { ok: true, issue_number: 77 } });
  if (platform !== undefined) mock.wx.getDeviceInfo = () => ({ platform });
  mock.wx.getAccountInfoSync = () => ({ miniProgram: { envVersion } });
  return mock;
}

function cloudCallCount(calls) {
  return calls.cloud.filter((c) => c.type === 'callFunction').length;
}

test('安全发送判定：仅 release 且非 devtools 允许，异常与未知一律禁发', () => {
  const mod = loadMiniModule('utils/preview-mode.js');
  const releaseIos = { getDeviceInfo: () => ({ platform: 'ios' }), getAccountInfoSync: () => ({ miniProgram: { envVersion: 'release' } }) };
  assert.equal(mod.canSendSubmission(releaseIos), true);
  const releaseAndroid = { getDeviceInfo: () => ({ platform: 'android' }), getAccountInfoSync: () => ({ miniProgram: { envVersion: 'release' } }) };
  assert.equal(mod.canSendSubmission(releaseAndroid), true);
  const legacyRelease = { getSystemInfoSync: () => ({ platform: 'ios' }), getAccountInfoSync: () => ({ miniProgram: { envVersion: 'release' } }) };
  assert.equal(mod.canSendSubmission(legacyRelease), true);

  // DevTools / develop / trial / 未知环境版本均禁发
  assert.equal(
    mod.canSendSubmission({ getDeviceInfo: () => ({ platform: 'devtools' }), getAccountInfoSync: () => ({ miniProgram: { envVersion: 'release' } }) }),
    false,
    'DevTools 平台即使 envVersion=release 也禁发'
  );
  assert.equal(
    mod.canSendSubmission({ getDeviceInfo: () => ({ platform: 'ios' }), getAccountInfoSync: () => ({ miniProgram: { envVersion: 'develop' } }) }),
    false
  );
  assert.equal(
    mod.canSendSubmission({ getDeviceInfo: () => ({ platform: 'ios' }), getAccountInfoSync: () => ({ miniProgram: { envVersion: 'trial' } }) }),
    false
  );
  assert.equal(
    mod.canSendSubmission({ getDeviceInfo: () => ({ platform: 'ios' }), getAccountInfoSync: () => ({ miniProgram: { envVersion: 'unknown' } }) }),
    false
  );

  // wx 存在但缺少相关 API / API 抛错 / 返回非法类型：未知环境禁发
  assert.equal(mod.canSendSubmission({ request() {} }), false);
  assert.equal(mod.canSendSubmission({ getDeviceInfo: () => ({ platform: 'ios' }) }), false, '缺少 envVersion 时禁发');
  assert.equal(mod.canSendSubmission({ getAccountInfoSync: () => ({ miniProgram: { envVersion: 'release' } }) }), false, '缺少平台时禁发');
  assert.equal(
    mod.canSendSubmission({
      getDeviceInfo: () => {
        throw new Error('boom');
      },
      getAccountInfoSync: () => ({ miniProgram: { envVersion: 'release' } }),
    }),
    false
  );
  assert.equal(
    mod.canSendSubmission({
      getDeviceInfo: () => ({ platform: 'ios' }),
      getAccountInfoSync: () => {
        throw new Error('boom');
      },
    }),
    false
  );
  assert.equal(
    mod.canSendSubmission({ getDeviceInfo: () => null, getAccountInfoSync: () => ({ miniProgram: { envVersion: 'release' } }) }),
    false
  );
  assert.equal(mod.canSendSubmission(null), false);
  assert.equal(mod.canSendSubmission({}), false);

  // 原 isLocalPreview 兼容保留
  assert.equal(mod.isLocalPreview({ getDeviceInfo: () => ({ platform: 'devtools' }) }), true);
  assert.equal(mod.isLocalPreview(releaseIos), false);
});

test('页面守卫：wx 存在但缺少环境 API 时只做本地校验，不写会话不调用云函数', async () => {
  const mock = createWxMock({ cloudResult: { ok: true, issue_number: 999 } });
  delete mock.wx.getDeviceInfo;
  delete mock.wx.getSystemInfoSync;
  delete mock.wx.getAccountInfoSync;
  const { page, calls } = loadPage('pages/submit/submit.js', {
    wxMock: mock,
    config: { cloudEnv: 'test-env' },
  });
  page.onLoad({ type: 'new-store' });
  await flush(1);
  assert.equal(page.data.localOnly, true);
  assert.equal(page.data.isLocalPreview, false);
  fillShanghaiNewStore(page);
  assert.deepEqual(page.validate(), []);
  await page.submit();
  await flush(2);
  assert.equal(cloudCallCount(calls), 0, '未知环境不得调用云函数');
  assert.equal(page.data.previewValidated, true);
  assert.ok(page.data.previewSummary.length > 0);
  assert.equal(page.data.pendingSubmission, null);
  assert.equal(page.data.sessionLocked, false);
  assert.equal(calls.showModal.some((m) => m.title === '提交成功'), false, '不得伪成功');

  // 预览环境下按钮显示“本地校验”，文案不矛盾
  const wxml = fs.readFileSync(path.join(ROOT, 'miniprogram/pages/submit/submit.wxml'), 'utf8');
  assert.match(wxml, /\{\{localOnly \? '本地校验' : '提交投稿'\}\}/);
  assert.match(wxml, /本次为本地校验，不会上传或公开/);
});

test('页面守卫：trial 环境禁发，只做本地校验', async () => {
  const mock = makeEnvWx('trial', 'ios');
  const { page, calls } = loadPage('pages/submit/submit.js', {
    wxMock: mock,
    config: { cloudEnv: 'test-env' },
  });
  page.onLoad({ type: 'new-store' });
  await flush(1);
  assert.equal(page.data.localOnly, true);
  fillShanghaiNewStore(page);
  await page.submit();
  await flush(2);
  assert.equal(cloudCallCount(calls), 0);
  assert.equal(page.data.previewValidated, true);
});

test('页面守卫：初始化后环境判定变为 develop/异常时，发送前与重试均被拦截且无会话', async () => {
  const mock = makeEnvWx('release', 'ios');
  let envVersion = 'release';
  mock.wx.getAccountInfoSync = () => ({ miniProgram: { envVersion } });
  const { page, calls } = loadPage('pages/submit/submit.js', {
    wxMock: mock,
    config: { cloudEnv: 'test-env' },
  });
  page.onLoad({ type: 'new-store' });
  await flush(1);
  assert.equal(page.data.localOnly, false);

  // 判定变化：提交前变为 develop
  envVersion = 'develop';
  fillShanghaiNewStore(page);
  await page.submit();
  await flush(2);
  assert.equal(cloudCallCount(calls), 0, '判定变化后不得发送');
  assert.equal(page.data.localOnly, true);
  assert.equal(page.data.previewValidated, true);
  assert.equal(page.data.pendingSubmission, null);
  assert.equal(calls.showModal.some((m) => m.title === '提交成功'), false);

  // 环境 API 抛错时的重试也被拦截
  const broken = makeEnvWx('release', 'ios');
  let brokenMode = 'release';
  broken.wx.getAccountInfoSync = () => {
    if (brokenMode === 'throw') throw new Error('account info failed');
    return { miniProgram: { envVersion: 'release' } };
  };
  const retryPage = loadPage('pages/submit/submit.js', {
    wxMock: broken,
    config: { cloudEnv: 'test-env' },
  });
  retryPage.page.onLoad({ type: 'new-store' });
  await flush(1);
  const fakeRecord = {
    key: 'submit||new-store',
    requestId: 'req-guard',
    signature: 'sig',
    payload: {},
    snapshot: {},
    state: 'pending',
    cooldownUntil: 0,
  };
  brokenMode = 'throw';
  await retryPage.page.retrySession(fakeRecord);
  await flush(2);
  assert.equal(cloudCallCount(retryPage.calls), 0, '重试前判定异常不得发送');
  await retryPage.page.retryPending();
  await flush(2);
  assert.equal(cloudCallCount(retryPage.calls), 0, 'retryPending 异常环境不得发送');
});

test('页面守卫：正式版上海正常发送（release + 非 devtools）', async () => {
  const mock = makeEnvWx('release', 'ios');
  const { page, calls } = loadPage('pages/submit/submit.js', {
    wxMock: mock,
    config: { cloudEnv: 'test-env' },
  });
  page.onLoad({ type: 'new-store' });
  await flush(1);
  assert.equal(page.data.localOnly, false);
  assert.equal(page.data.showWebFallback, false);
  fillShanghaiNewStore(page);
  await page.submit();
  await flush(2);
  const call = calls.cloud.find((c) => c.type === 'callFunction' && c.opts && c.opts.name === 'submitStoreIssue');
  assert.ok(call, '正式版上海应调用 submitStoreIssue');
  assert.equal(call.opts.data.city, 'shanghai');
  assert.equal(call.opts.data.privacy_ack, true);
  assert.ok(calls.showModal.some((m) => m.title === '提交成功'));
});

test('会话 key：上海旧格式一致，跨城隔离，旧 key pending 可恢复', () => {
  const session = loadMiniModule('utils/submission-session.js');
  // 实际基线（git show 2acac4b:miniprogram/utils/submission-session.js）旧 key = [entry||'submit', storeId||'', type||''].join('|')
  assert.equal(session.makeSessionKey({ entry: 'submit', storeId: '', type: 'new-store' }), 'submit||new-store');
  assert.equal(
    session.makeSessionKey({ entry: 'submit', city: 'shanghai', storeId: 'store-sh-001', type: 'observation' }),
    'submit|store-sh-001|observation',
    '上海应沿用旧格式'
  );
  assert.equal(
    session.makeSessionKey({ entry: 'submit', city: 'beijing', storeId: 'store-sh-001', type: 'observation' }),
    'submit|beijing|store-sh-001|observation',
    '其他城市应携带 city 前缀'
  );
  assert.notEqual(
    session.makeSessionKey({ entry: 'submit', city: 'beijing', storeId: '', type: 'new-store' }),
    session.makeSessionKey({ entry: 'submit', city: 'shenzhen', storeId: '', type: 'new-store' }),
    '跨城不得同 key'
  );
  assert.equal(
    session.makeSessionKey({ entry: 'submit', city: 'shanghai', storeId: '', type: 'update', manualStoreName: true, storeName: '旧店' }),
    'submit||update|m:旧店'
  );
});
