import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createWxMock, flush, loadMiniModule, loadPage } from './helpers/miniprogram-harness.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SUBMIT_WXML = fs.readFileSync(path.join(ROOT, 'miniprogram/pages/submit/submit.wxml'), 'utf8');
const SUBMIT_JS = fs.readFileSync(path.join(ROOT, 'miniprogram/pages/submit/submit.js'), 'utf8');
const STORE_WXML = fs.readFileSync(path.join(ROOT, 'miniprogram/pages/store/store.wxml'), 'utf8');
const STORE_JS = fs.readFileSync(path.join(ROOT, 'miniprogram/pages/store/store.js'), 'utf8');

function fillNewStore(page) {
  const set = (field, value) =>
    page.onFieldInput({ currentTarget: { dataset: { field } }, detail: { value } });
  set('name', '测试谷店');
  set('address', '上海市黄浦区测试路 1 号');
  set('latitude', '31.2385');
  set('longitude', '121.484');
  set('source_url', 'https://example.com/test');
  page.onPrivacyChange({ detail: { value: ['ack'] } });
}

test('投稿页：无选点入口、无需手填经纬度，新店仅填地址即可提交且不伪造坐标', async () => {
  assert.ok(!/chooseLocation/.test(SUBMIT_WXML), '不应保留地图选点按钮');
  assert.ok(!/wx\.chooseLocation|chooseLocation\s*\(/.test(SUBMIT_JS), '不应保留选点方法');
  assert.ok(!/手动填写坐标|手动填写门店或商场经纬度|输入坐标/.test(SUBMIT_WXML + SUBMIT_JS), '不应提示手填经纬度');
  assert.ok(!/data-field="latitude"|data-field="longitude"/.test(SUBMIT_WXML), '不应提供经纬度输入框');
  const mock = createWxMock({ cloudResult: { ok: true, issue_number: 88 } });
  const { page, calls } = loadPage('pages/submit/submit.js', { wxMock: mock, config: { cloudEnv: 'test-env' } });
  page.onLoad({ type: 'new-store' });
  await flush(1);
  assert.equal(page.data.form.latitude, '');
  assert.equal(page.data.form.longitude, '');
  const set = (field, value) =>
    page.onFieldInput({ currentTarget: { dataset: { field } }, detail: { value } });
  set('name', '测试谷店');
  set('address', '上海市黄浦区测试路 1 号');
  set('source_url', 'https://example.com/test');
  page.onPrivacyChange({ detail: { value: ['ack'] } });
  assert.deepEqual(page.validate(), [], '新店无需坐标即可通过本地校验');
  await page.submit();
  await flush(2);
  const call = calls.cloud.find((c) => c.type === 'callFunction');
  assert.ok(call, '应调用云函数');
  assert.equal(call.opts.data.address, '上海市黄浦区测试路 1 号');
  assert.equal(call.opts.data.latitude, undefined, '不得伪造或补填纬度');
  assert.equal(call.opts.data.longitude, undefined, '不得伪造或补填经度');
  assert.equal(call.opts.data.coordinate_precision, undefined, '无坐标时不应携带精度');
});

test('投稿页：疑似手机号/邮箱/微信号等敏感信息在本地拦截，不调用云函数', async () => {
  const mock = createWxMock({});
  const { page, calls } = loadPage('pages/submit/submit.js', { wxMock: mock, config: { cloudEnv: 'test-env' } });
  page.onLoad({ type: 'new-store' });
  await flush(1);
  fillNewStore(page);
  page.onFieldInput({ currentTarget: { dataset: { field: 'notes' } }, detail: { value: '联系 138-1234-5678 或 a@b.com' } });
  const errors = page.validate();
  assert.ok(errors.some((e) => e.includes('手机号') && e.includes('邮箱')));
  page.onFieldInput({ currentTarget: { dataset: { field: 'notes' } }, detail: { value: 'wxid_abc123' } });
  assert.ok(page.validate().some((e) => e.includes('OpenID')));
  await page.submit();
  await flush(1);
  assert.equal(calls.cloud.filter((c) => c.type === 'callFunction').length, 0);
  assert.equal(page.data.form.notes, 'wxid_abc123', '拦截后保留表单');
});

test('投稿页：提交成功清空表单并恢复默认选项', async () => {
  const mock = createWxMock({ cloudResult: { ok: true, issue_number: 88 } });
  const { page, calls } = loadPage('pages/submit/submit.js', { wxMock: mock, config: { cloudEnv: 'test-env' } });
  page.onLoad({ type: 'new-store' });
  await flush(1);
  fillNewStore(page);
  page.onPrecisionChange({ detail: { value: 1 } });
  page.onArknightsChange({ detail: { value: 2 } });
  page.onProductsChange({ detail: { value: ['pass'] } });
  await page.submit();
  await flush(2);
  assert.equal(calls.showModal.find((m) => m.title === '提交成功').content, '投稿编号：#88');
  assert.equal(page.data.form.name, '');
  assert.equal(page.data.form.address, '');
  assert.equal(page.data.form.coordinate_precision, 'mall');
  assert.equal(page.data.form.arknights_level, 'some');
  assert.deepEqual(page.data.form.product_types, ['official_goods']);
  assert.equal(page.data.precisionLabel, '商场/建筑');
  assert.equal(page.data.arknightsLabel, '有方舟谷');
  assert.equal(page.data.productOptions.find((o) => o.value === 'official_goods').checked, true);
});

test('投稿页：失败/超时/无效回执均保留表单与 requestId 并可重试，不透传技术错误', async () => {
  const cases = [
    { label: '网络异常', cloudHandler: () => Promise.reject(new Error('RAW_TECH_ERROR_500')) },
    { label: '超时', cloudHandler: () => new Promise(() => {}) },
    { label: 'ok:true 缺编号', cloudResult: { ok: true } },
    { label: '空回执', cloudHandler: () => Promise.resolve({ result: null }) },
    { label: '限流', cloudResult: { ok: false, code: 'RATE_LIMITED', message: 'RAW_RATE_DETAIL' } },
    { label: '校验失败', cloudResult: { ok: false, code: 'VALIDATION_FAILED', message: 'RAW_VALIDATION_DETAIL' } },
    { label: '内部错误', cloudResult: { ok: false, code: 'INTERNAL_ERROR', message: 'RAW_INTERNAL_STACK' } },
  ];
  for (const item of cases) {
    const mock = createWxMock({
      cloudResult: item.cloudResult,
      cloudHandler: item.cloudHandler,
    });
    const { page, calls } = loadPage('pages/submit/submit.js', { wxMock: mock, config: { cloudEnv: 'test-env' } });
    page.onLoad({ type: 'new-store' });
    await flush(1);
    page.submitTimeoutMs = 20;
    fillNewStore(page);
    const requestId = page.data.form.requestId;
    await page.submit();
    await flush(3);
    const modal = calls.showModal.find((m) => m.title === '提交失败');
    assert.ok(modal, `${item.label} 应提示提交失败`);
    assert.ok(!/RAW_|Error|500|stack/i.test(modal.content), `${item.label} 不应透传技术错误`);
    assert.match(modal.content, /已保留/);
    assert.equal(page.data.form.name, '测试谷店', `${item.label} 应保留表单`);
    assert.equal(page.data.form.address, '上海市黄浦区测试路 1 号');
    assert.equal(page.data.form.requestId, requestId, `${item.label} 应保留 requestId`);
    assert.equal(page.data.submitting, false);
    assert.equal(page.data.form.privacy_ack, true);
  }
  let attempts = 0;
  const retryMock = createWxMock({
    cloudHandler: () => {
      attempts += 1;
      if (attempts === 1) return Promise.resolve({ result: { ok: true } });
      return Promise.resolve({ result: { ok: true, issue_number: 321 } });
    },
  });
  const retry = loadPage('pages/submit/submit.js', { wxMock: retryMock, config: { cloudEnv: 'test-env' } });
  retry.page.onLoad({ type: 'new-store' });
  await flush(1);
  fillNewStore(retry.page);
  const requestId = retry.page.data.form.requestId;
  await retry.page.submit();
  await flush(2);
  assert.equal(retry.page.data.form.name, '测试谷店', '无效回执后保留表单');
  await retry.page.submit();
  await flush(2);
  assert.equal(attempts, 2);
  assert.equal(retry.calls.cloud.filter((c) => c.type === 'callFunction')[1].opts.data.requestId, requestId);
  assert.equal(retry.calls.showModal.find((m) => m.title === '提交成功').content, '投稿编号：#321');
  assert.equal(retry.page.data.form.name, '', '成功后才清空');
});

test('门店页：缺地址/缺来源复制与导航失败有明确提示，不提交空内容', async () => {
  const mock = createWxMock({});
  const { page, calls } = loadPage('pages/store/store.js', { wxMock: mock, config: { dataBaseUrl: '' } });
  page.onLoad({ id: 'store-sh-001' });
  await flush(4);
  page.copyAddress();
  assert.equal(calls.setClipboardData[0].data, page.data.store.address);
  assert.ok(calls.showToast.some((t) => /已复制/.test(t.title)));
  page.copySource({ currentTarget: { dataset: {} } });
  assert.ok(calls.showToast.some((t) => /暂无来源链接/.test(t.title)));
  assert.equal(calls.setClipboardData.length, 1);

  page.setData({ store: { ...page.data.store, address: '' } });
  page.copyAddress();
  assert.equal(calls.setClipboardData.length, 1, '空地址不应写入剪贴板');
  assert.ok(calls.showToast.some((t) => /暂无地址可复制/.test(t.title)));

  page.setData({ store: { ...page.data.store, latitude: null, longitude: null } });
  page.openLocation();
  assert.equal(calls.openLocation.length, 0, '无效坐标不应打开地图');
  assert.ok(calls.showToast.some((t) => /暂无可用的门店坐标/.test(t.title)));
  assert.match(STORE_WXML, /disabled="\{\{!store\.latitude \|\| !store\.longitude\}\}"/);
});

test('门店页：无目击/无盒号/无来源展示空状态，缺参数提示并可重试', async () => {
  const mock = createWxMock({});
  const { page } = loadPage('pages/store/store.js', { wxMock: mock, config: { dataBaseUrl: '' } });
  page.onLoad({});
  await flush(1);
  assert.equal(page.data.loading, false);
  assert.match(page.data.error, /缺少门店信息/);

  const second = loadPage('pages/store/store.js', { wxMock: mock, config: { dataBaseUrl: '' } });
  const data = loadMiniModule('utils/data.js');
  data.getStoreDetail = async () => ({
    detail: {
      id: 'store-empty',
      name: '空状态门店',
      address: '测试地址',
      latitude: 31.2,
      longitude: 121.4,
      coordinate_precision: 'store',
      observations: [],
      boxes: [],
      sources: [],
    },
    source: 'bundled',
    stale: false,
  });
  data.getManifest = async () => ({ manifest: { generated_at: '2026-12-26' } });
  data.getCatalog = async () => ({ catalog: { boxes: [] } });
  second.page.onLoad({ id: 'store-empty' });
  await flush(3);
  assert.equal(second.page.data.error, '');
  assert.match(STORE_WXML, /observations\.length === 0[\s\S]*暂无目击记录/);
  assert.match(STORE_WXML, /wx:if="\{\{boxes\.length > 0\}\}" class="card"[\s\S]*盒号信息/);
  assert.doesNotMatch(STORE_WXML, /暂无盒号信息/, '空盒号卡片应直接隐藏');
  assert.match(STORE_WXML, /sources\.length === 0[\s\S]*暂无公开来源/);
  assert.match(STORE_WXML, /暂无地址/);
});
