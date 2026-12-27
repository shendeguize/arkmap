import test from 'node:test';
import assert from 'node:assert/strict';
import { createWxMock, flush, loadPage } from './helpers/miniprogram-harness.mjs';

function fill(page, overrides = {}) {
  const set = (field, value) =>
    page.onFieldInput({ currentTarget: { dataset: { field } }, detail: { value } });
  set('name', overrides.name || '重试测试谷店');
  set('address', overrides.address || '上海市黄浦区测试路 1 号');
  set('source_url', overrides.source_url || 'https://example.com/retry');
  page.onPrivacyChange({ detail: { value: ['ack'] } });
}

function load(options) {
  return loadPage('pages/submit/submit.js', options);
}

test('重试：未改内容超时后复用 requestId，改内容后必须新建 requestId', async () => {
  const sent = [];
  const mock = createWxMock({
    cloudHandler: (opts) => {
      sent.push(opts.data);
      return Promise.reject(new Error('network timeout'));
    },
  });
  const { page, calls } = load({ wxMock: mock, config: { cloudEnv: 'test-env' } });
  page.onLoad({ type: 'new-store' });
  await flush(1);
  fill(page);
  const firstId = page.data.form.requestId;

  await page.submit();
  await flush(2);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].requestId, firstId);

  // 未修改任何字段：复用同一 requestId
  await page.submit();
  await flush(2);
  assert.equal(sent.length, 2);
  assert.equal(sent[1].requestId, firstId, '未改内容重试应复用 requestId');

  // 修改有效载荷后：必须生成新 requestId
  page.onFieldInput({ currentTarget: { dataset: { field: 'name' } }, detail: { value: '修改后的店名' } });
  await page.submit();
  await flush(2);
  assert.equal(sent.length, 3);
  assert.notEqual(sent[2].requestId, firstId, '修改内容后必须新建 requestId');
  assert.equal(sent[2].name, '修改后的店名');
  assert.equal(page.data.form.requestId, sent[2].requestId);
  assert.ok(calls.showModal.some((m) => m.title === '提交失败'));
});

test('重试：修改后再次失败，未改内容重试沿用新的 requestId', async () => {
  const sent = [];
  const mock = createWxMock({
    cloudHandler: (opts) => {
      sent.push(opts.data);
      return Promise.resolve({ result: { ok: false, code: 'INTERNAL_ERROR' } });
    },
  });
  const { page } = load({ wxMock: mock, config: { cloudEnv: 'test-env' } });
  page.onLoad({ type: 'new-store' });
  await flush(1);
  fill(page);
  await page.submit();
  await flush(2);
  const firstId = sent[0].requestId;

  page.onFieldInput({ currentTarget: { dataset: { field: 'notes' } }, detail: { value: '补充' } });
  await page.submit();
  await flush(2);
  const secondId = sent[1].requestId;
  assert.notEqual(secondId, firstId);

  await page.submit();
  await flush(2);
  assert.equal(sent[2].requestId, secondId, '同一新内容重试应沿用新 requestId');
  assert.equal(page.data.form.notes, '补充');
});

test('重试：超时后迟到的成功响应不覆盖已编辑的表单与后续提交状态', async () => {
  let resolveFirst;
  const sent = [];
  const mock = createWxMock({
    cloudHandler: (opts) => {
      sent.push(opts.data);
      if (sent.length === 1) {
        return new Promise((resolve) => {
          resolveFirst = resolve;
        });
      }
      return new Promise(() => {});
    },
  });
  const { page, calls } = load({ wxMock: mock, config: { cloudEnv: 'test-env' } });
  page.onLoad({ type: 'new-store' });
  await flush(1);
  page.submitTimeoutMs = 20;
  fill(page);
  const firstId = page.data.form.requestId;

  await page.submit();
  await flush(2);
  assert.ok(calls.showModal.some((m) => m.title === '提交失败' && /提交超时/.test(m.content)));
  assert.equal(page.data.form.name, '重试测试谷店');

  // 用户编辑内容并再次提交（第二次挂起，不触发超时）
  page.submitTimeoutMs = 200;
  page.onFieldInput({ currentTarget: { dataset: { field: 'name' } }, detail: { value: '编辑后的店名' } });
  const secondSubmit = page.submit();
  await flush(2);
  assert.equal(sent.length, 2);
  assert.notEqual(sent[1].requestId, firstId);
  assert.equal(page.data.submitting, true);

  // 第一次请求迟到成功：不得清空表单、不得弹旧回执、不得重置 submitting
  resolveFirst({ result: { ok: true, issue_number: 555 } });
  await flush(3);
  assert.equal(page.data.form.name, '编辑后的店名', '迟到响应不得覆盖已编辑表单');
  assert.equal(page.data.submitting, true, '迟到响应不得改变当前提交状态');
  assert.equal(page.data.form.requestId, sent[1].requestId);
  assert.ok(!calls.showModal.some((m) => m.title === '提交成功'), '迟到响应不得弹出旧回执');
  await secondSubmit;
});

test('重试：首次超时迟到响应在用户未再次提交时不弹成功', async () => {
  let resolveFirst;
  const mock = createWxMock({
    cloudHandler: () => new Promise((resolve) => {
      resolveFirst = resolve;
    }),
  });
  const { page, calls } = load({ wxMock: mock, config: { cloudEnv: 'test-env' } });
  page.onLoad({ type: 'new-store' });
  await flush(1);
  page.submitTimeoutMs = 20;
  fill(page);
  await page.submit();
  await flush(2);
  assert.ok(calls.showModal.some((m) => /提交超时/.test(m.content)));
  page.onFieldInput({ currentTarget: { dataset: { field: 'notes' } }, detail: { value: '新说明' } });
  resolveFirst({ result: { ok: true, issue_number: 556 } });
  await flush(3);
  assert.equal(page.data.form.notes, '新说明');
  assert.equal(page.data.form.name, '重试测试谷店');
  assert.ok(!calls.showModal.some((m) => m.title === '提交成功'));
});

test('重试：首次失败未改内容重试沿用 requestId，成功后更换 requestId', async () => {
  let attempts = 0;
  const sent = [];
  const mock = createWxMock({
    cloudHandler: (opts) => {
      attempts += 1;
      sent.push(opts.data);
      if (attempts === 1) return Promise.reject(new Error('fail'));
      return Promise.resolve({ result: { ok: true, issue_number: 321 } });
    },
  });
  const { page } = load({ wxMock: mock, config: { cloudEnv: 'test-env' } });
  page.onLoad({ type: 'new-store' });
  await flush(1);
  fill(page);
  const firstId = page.data.form.requestId;
  await page.submit();
  await flush(2);
  assert.equal(page.data.form.requestId, firstId);
  await page.submit();
  await flush(2);
  assert.equal(sent[1].requestId, firstId);
  assert.notEqual(page.data.form.requestId, firstId, '成功后应更换 requestId');
});

test('重试：商品类型勾选顺序变化仍视为同内容并复用 requestId', async () => {
  const sent = [];
  const mock = createWxMock({
    cloudHandler: (opts) => {
      sent.push(opts.data);
      return Promise.reject(new Error('network timeout'));
    },
  });
  const { page } = load({ wxMock: mock, config: { cloudEnv: 'test-env' } });
  page.onLoad({ type: 'new-store' });
  await flush(1);
  fill(page);
  page.onProductsChange({ detail: { value: ['official_goods', 'pass'] } });
  await page.submit();
  await flush(2);
  const firstId = sent[0].requestId;
  assert.deepEqual(sent[0].product_types, ['official_goods', 'pass']);

  // 用户重新勾选，顺序变为 ['pass', 'official_goods']，内容等价
  page.onProductsChange({ detail: { value: ['pass', 'official_goods'] } });
  await page.submit();
  await flush(2);
  assert.equal(sent[1].requestId, firstId, '无序数组顺序变化不应视为新内容');
  assert.deepEqual(sent[1].product_types, ['pass', 'official_goods'], '发送时保留用户当前顺序');

  // 修改商品类型内容后必须新建 requestId
  page.onProductsChange({ detail: { value: ['pass', 'blind_box'] } });
  await page.submit();
  await flush(2);
  assert.notEqual(sent[2].requestId, firstId, '商品类型内容变化必须新建 requestId');
  assert.equal(page.data.form.requestId, sent[2].requestId);
});

test('重试：同内容不同商品顺序在失败后重试并成功，回执正确', async () => {
  let attempts = 0;
  const sent = [];
  const mock = createWxMock({
    cloudHandler: (opts) => {
      attempts += 1;
      sent.push(opts.data);
      if (attempts === 1) return Promise.reject(new Error('fail'));
      return Promise.resolve({ result: { ok: true, issue_number: 777 } });
    },
  });
  const { page, calls } = load({ wxMock: mock, config: { cloudEnv: 'test-env' } });
  page.onLoad({ type: 'new-store' });
  await flush(1);
  fill(page);
  page.onProductsChange({ detail: { value: ['official_goods', 'pass'] } });
  const firstId = page.data.form.requestId;
  await page.submit();
  await flush(2);
  assert.ok(calls.showModal.some((m) => m.title === '提交失败'));

  page.onProductsChange({ detail: { value: ['pass', 'official_goods'] } });
  await page.submit();
  await flush(2);
  assert.equal(sent[1].requestId, firstId);
  const okModal = calls.showModal.find((m) => m.title === '提交成功');
  assert.equal(okModal.content, '投稿编号：#777');
  assert.equal(page.data.form.name, '');
  assert.equal(page.data.form.privacy_ack, false);
  assert.notEqual(page.data.form.requestId, firstId);
});

test('重试：手动门店入口提示完整店名，不暗示模糊名称可绑定', async () => {
  const fs = await import('node:fs');
  const path = await import('node:path');
  const { fileURLToPath } = await import('node:url');
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const wxml = fs.readFileSync(path.join(root, 'miniprogram/pages/submit/submit.wxml'), 'utf8');
  const js = fs.readFileSync(path.join(root, 'miniprogram/pages/submit/submit.js'), 'utf8');
  assert.match(wxml, /placeholder="请填写包含分店名的完整店名"/);
  assert.ok(!/填写要关联或更正的门店名称/.test(wxml), '不应暗示手填模糊名称可关联门店');
  assert.ok(!/手动填写名称/.test(js + wxml), '手动入口应提示填写完整店名');
  assert.match(js, /请选择门店或填写包含分店名的完整店名/);

  const mock = createWxMock({});
  const { page } = load({ wxMock: mock, config: { cloudEnv: 'test-env' } });
  page.onLoad({ type: 'update' });
  await flush(1);
  const manualIdx = page.data.storeOptions.findIndex((o) => o.manual);
  assert.ok(manualIdx >= 0);
  assert.match(page.data.storeOptions[manualIdx].label, /完整店名/);
  assert.match(page.validate().join('\n'), /包含分店名的完整店名/);
});
