import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { privacyFindings } from '../scripts/lib/io.mjs';
import { validateSubmission } from '../scripts/lib/validate.mjs';
import { loadData } from '../scripts/lib/io.mjs';

const require = createRequire(import.meta.url);
const lib = require('../cloudfunctions/submitStoreIssue/lib.js');
const data = loadData();

const TIMES = [
  ['2026-12-27T15:59:59Z', '2026-12-27'],
  ['2026-12-27T16:00:00Z', '2026-12-28'],
  ['2026-12-31T15:59:59Z', '2026-12-31'],
  ['2026-12-31T16:00:00Z', '2027-01-01'],
];

test('日期：JS 云函数按上海自然日计算', () => {
  for (const [iso, want] of TIMES) {
    assert.equal(lib.todayString(new Date(iso)), want, iso);
  }
  const now = new Date('2026-12-27T16:30:00Z'); // 上海 2026-12-28 00:30
  assert.equal(lib.validateInput({ ...base(), visited_at: '2026-12-28' }, now).length, 0);
  assert.ok(lib.validateInput({ ...base(), visited_at: '2026-12-29' }, now).some((e) => e.includes('不能晚于今天')));
  const submission = { ...base(), visited_at: '2026-12-28' };
  delete submission.requestId;
  assert.deepEqual(validateSubmission(submission, data, { now }).errors, []);
  assert.ok(
    validateSubmission({ ...submission, visited_at: '2026-12-29' }, data, { now }).errors.some((e) =>
      e.includes('探访日期不能晚于今天')
    )
  );
});

function base(overrides = {}) {
  return {
    type: 'new-store',
    city: 'shanghai',
    name: '测试谷店',
    mall: '测试商场',
    floor: '2F',
    address: '上海市黄浦区测试路 1 号',
    latitude: 31.2385,
    longitude: 121.484,
    coordinate_precision: 'mall',
    arknights_level: 'some',
    product_types: ['official_goods'],
    box_nos: ['52.0'],
    visited_at: '2026-12-20',
    source_url: 'https://example.com/note',
    source_type: 'web_note',
    notes: '普通说明',
    privacy_ack: true,
    requestId: 'req-privacy-12345678',
    ...overrides,
  };
}

const PRIVACY_CASES = [
  ['手机号', '店主手机号 13800138000', true],
  ['手机号', '电话 138-1234-5678', true],
  ['身份证号', '身份证 11010519491231002X', true],
  ['OpenID/wxid', '用户 openid: abc123456789', true],
  ['OpenID/wxid', 'wxid_abc123', true],
  ['OpenID/wxid', 'oABCDEFGHIJKLMNOPQRSTUVWXYZ12', true],
  ['URL凭据', 'https://user:pass@example.com/note', true],
  ['URL凭据', 'https://user@example.com/note', true],
  ['邮箱', '联系 a@b.com', true],
  ['OpenID/wxid', 'https://example.com/openid-guide', false],
  ['OpenID/wxid', 'openid-guide', false],
  ['手机号', '普通说明 2026 年 12 月', false],
];

test('隐私：通用隐私规则与公开字段拒绝一致，openid-guide 不误伤', () => {
  for (const [type, text, shouldHit] of PRIVACY_CASES) {
    const js = privacyFindings(text).map((f) => f.type);
    const cloud = lib.privacyFindings(text);
    assert.deepEqual(cloud, js, text);
    assert.equal(js.includes(type), shouldHit, text);
  }
});

test('隐私：云函数校验覆盖 source_url 与 box_nos，openid-guide 合法', () => {
  assert.ok(lib.validateInput(base({ source_url: 'https://user:pass@example.com/note' })).some((e) => e.includes('source_url')));
  assert.ok(lib.validateInput(base({ source_url: 'https://example.com/oABCDEFGHIJKLMNOPQRSTUVWXYZ12' })).some((e) => e.includes('source_url')));
  assert.ok(lib.validateInput(base({ box_nos: ['wxid_abc123'] })).some((e) => e.includes('box_nos')));
  assert.ok(lib.validateInput(base({ notes: '用户 openid: abc123456789' })).some((e) => e.includes('notes')));
  assert.deepEqual(lib.validateInput(base({ source_url: 'https://example.com/openid-guide', notes: '普通说明' })), []);
});

test('隐私：intake validateSubmission 覆盖 box_nos，合法 52.0 不误伤', () => {
  const now = new Date('2026-12-27T16:30:00Z');
  const clean = { ...base(), visited_at: '2026-12-28' };
  delete clean.requestId;
  const ok = validateSubmission(clean, data, { now });
  assert.deepEqual(ok.errors, []);
  for (const bad of ['wxid_abc123', '13800138000', 'oABCDEFGHIJKLMNOPQRSTUVWXYZ12', 'a@b.com']) {
    const res = validateSubmission({ ...clean, box_nos: ['52.0', bad] }, data, { now });
    assert.ok(
      res.errors.some((e) => e.includes('疑似包含隐私内容') && e.includes('box_nos')),
      bad
    );
  }
  const guide = validateSubmission({ ...clean, box_nos: ['52.0', 'openid-guide'] }, data, { now });
  assert.deepEqual(guide.errors, []);
});
