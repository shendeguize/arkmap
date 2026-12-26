import test from 'node:test';
import assert from 'node:assert/strict';
import { loadData } from '../scripts/lib/io.mjs';
import { parseIssueFormBody, issueToSubmission, computeIssueLabels, issuePayloadHash } from '../scripts/lib/issue.mjs';
import { validateSubmission } from '../scripts/lib/validate.mjs';
import { applySubmissionToData } from '../scripts/lib/apply.mjs';

const data = loadData();
const now = new Date('2026-12-26T12:00:00Z');

function makeIssue(body, labels = ['type/new-store', 'source/github'], number = 101) {
  return {
    number,
    title: '测试投稿',
    body,
    labels: labels.map((name) => ({ name })),
    html_url: `https://github.com/shendeguize/arkmap/issues/${number}`,
    user: { login: 'tester' },
    created_at: '2026-12-26T10:00:00Z',
  };
}

test('解析 GitHub Issue Form 的 Markdown 字段', () => {
  const fields = parseIssueFormBody(`### 门店名称
示例谷店

### 商品类型
- [x] 通行证/通行认证
- [x] 盲抽/盲盒
- [ ] 中古

### 补充说明（可选）
_No response_`);
  assert.equal(fields['门店名称'], '示例谷店');
  assert.deepEqual(fields['商品类型'], ['通行证/通行认证', '盲抽/盲盒']);
  assert.equal(fields['补充说明（可选）'], '');
});

test('新增门店投稿：解析、校验、打标签并生成 reviewed 门店', () => {
  const body = `### 门店名称
示例测试谷店

### 商场或建筑
示例商场

### 楼层
2F

### 地址
上海市黄浦区示例路 1 号

### 纬度
31.2385

### 经度
121.4840

### 坐标精度
商场/建筑位置

### 方舟相关度
有方舟谷

### 商品类型
- [x] 通行证/通行认证
- [x] 官方周边

### 探访日期
2026-12-20

### 公开来源链接
https://example.com/a-public-note

### 来源类型
小红书笔记

### 隐私确认
- [x] 我确认不包含手机号、微信号、OpenID、精确当前位置等隐私信息，且来源为公开链接`;
  const issue = makeIssue(body);
  const { submission } = issueToSubmission(issue);
  assert.equal(submission.type, 'new-store');
  assert.equal(submission.city, 'shanghai');
  assert.equal(submission.arknights_level, 'some');
  assert.deepEqual(submission.product_types, ['pass', 'official_goods']);

  const validation = validateSubmission(submission, data, { now });
  assert.deepEqual(validation.errors, []);
  assert.equal(validation.valid, true);
  const labels = computeIssueLabels(submission, validation);
  assert.ok(labels.add.includes('status/ready'));
  assert.ok(labels.remove.includes('status/community-reported'));

  const applied = applySubmissionToData(submission, data, {
    issue,
    reviewer: 'tester',
    today: '2026-12-26',
    now: '2026-12-26T12:00:00Z',
  });
  assert.equal(applied.ok, true);
  assert.equal(applied.recordType, 'store');
  const storeChange = applied.changes.find((c) => c.path.startsWith('data/stores/'));
  assert.equal(storeChange.content.verification, 'reviewed');
  assert.equal(storeChange.content.review.source_issue, 101);
  assert.equal(storeChange.content.review.approved_payload_hash, issuePayloadHash(submission));
  assert.equal(storeChange.content.coordinate_precision, 'mall');
});

test('目击投稿：关联门店并映射盒号', () => {
  const body = `### 关联门店ID（可选）
store-sh-001

### 商品类型
- [x] 通行证/通行认证

### 盒号（可选）
52.0

### 探访日期
2026-12-20

### 公开来源链接
https://example.com/observation

### 来源类型
小红书笔记

### 隐私确认
- [x] 我确认不包含手机号、微信号、OpenID、精确当前位置等隐私信息，且来源为公开链接`;
  const issue = makeIssue(body, ['type/observation', 'source/github'], 102);
  const { submission } = issueToSubmission(issue);
  assert.equal(submission.type, 'observation');
  const validation = validateSubmission(submission, data, { now });
  assert.deepEqual(validation.errors, []);
  const applied = applySubmissionToData(submission, data, {
    issue,
    reviewer: 'tester',
    today: '2026-12-26',
    now: '2026-12-26T12:00:00Z',
  });
  assert.equal(applied.ok, true);
  assert.equal(applied.recordType, 'observation');
  const obsChange = applied.changes.find((c) => c.path.startsWith('data/observations/'));
  assert.deepEqual(obsChange.content.box_ids, ['box-pass-52']);
  assert.equal(obsChange.content.store_id, 'store-sh-001');
  assert.equal(obsChange.content.verification, 'reviewed');
});

test('闭店反馈：把门店标记为 closed 并保留审核记录', () => {
  const body = `### 关联门店ID（可选）
store-sh-002

### 反馈类型
闭店

### 探访日期
2026-12-20

### 公开来源链接
https://example.com/closure

### 来源类型
新闻/公众号

### 隐私确认
- [x] 我确认不包含手机号、微信号、OpenID、精确当前位置等隐私信息，且来源为公开链接`;
  const issue = makeIssue(body, ['type/closure', 'source/github'], 103);
  const { submission } = issueToSubmission(issue);
  assert.equal(submission.type, 'closure');
  const validation = validateSubmission(submission, data, { now });
  assert.deepEqual(validation.errors, []);
  const applied = applySubmissionToData(submission, data, {
    issue,
    reviewer: 'tester',
    today: '2026-12-26',
    now: '2026-12-26T12:00:00Z',
  });
  assert.equal(applied.ok, true);
  assert.equal(applied.changes[0].content.status, 'closed');
  assert.equal(applied.changes[0].content.review.source_issue, 103);
});

test('包含手机号的投稿会被拒绝', () => {
  const body = `### 门店名称
隐私测试店

### 地址
上海市黄浦区示例路 2 号

### 纬度
31.2385

### 经度
121.4840

### 方舟相关度
有方舟谷

### 商品类型
- [x] 官方周边

### 探访日期
2026-12-20

### 公开来源链接
https://example.com/privacy

### 来源类型
其他公开来源

### 补充说明（可选）
店主手机号 13800138000

### 隐私确认
- [x] 我确认不包含手机号、微信号、OpenID、精确当前位置等隐私信息，且来源为公开链接`;
  const issue = makeIssue(body, ['type/new-store', 'source/github'], 104);
  const { submission } = issueToSubmission(issue);
  const validation = validateSubmission(submission, data, { now });
  assert.equal(validation.valid, false);
  assert.ok(validation.errors.some((e) => e.includes('隐私')));
});

test('小程序来源的 Issue 保留 source/miniprogram，不误加 source/github', () => {
  const submission = {
    type: 'observation',
    city: 'shanghai',
    store_id: 'store-sh-001',
    product_types: ['pass'],
    visited_at: '2026-12-20',
    source_url: 'https://example.com/miniprogram',
    source_type: 'web_note',
    privacy_ack: true,
  };
  const validation = validateSubmission(submission, data, { now });
  const labels = computeIssueLabels(submission, validation, ['source/miniprogram', 'status/community-reported']);
  assert.ok(labels.add.includes('type/observation'));
  assert.ok(!labels.add.includes('source/github'));
});
