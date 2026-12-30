import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadData } from '../scripts/lib/io.mjs';
import {
  parseIssueFormBody,
  issueToSubmission,
  computeIssueLabels,
} from '../scripts/lib/issue.mjs';
import { validateSubmission } from '../scripts/lib/validate.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

const hubHtml = read('review/hub.html');
const privacyHtml = read('review/privacy.html');
const termsHtml = read('review/terms.html');
const docsPrivacy = read('docs/privacy.md');
const newStoreYml = read('.github/ISSUE_TEMPLATE/new-store.yml');
const closureMoveYml = read('.github/ISSUE_TEMPLATE/closure-move.yml');
const updateStoreYml = read('.github/ISSUE_TEMPLATE/update-store.yml');
const observationYml = read('.github/ISSUE_TEMPLATE/observation.yml');

const data = loadData();
const NOW = new Date('2026-12-28T12:00:00Z');

function plainText(html) {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<style[\s\S]*?<\/style>/gi, '')
    .replace(/<[^>]+>/g, '')
    .replace(/\s+/g, ' ');
}

function parseScalar(value) {
  const raw = value.trim();
  if ((raw.startsWith('"') && raw.endsWith('"')) || (raw.startsWith("'") && raw.endsWith("'"))) {
    if (raw.startsWith('"')) {
      try {
        return JSON.parse(raw);
      } catch {
        return raw.slice(1, -1);
      }
    }
    return raw.slice(1, -1);
  }
  return raw;
}

// Minimal parser for the GitHub Issue Forms YAML subset used in this repo.
// Root dependencies do not include a YAML library; this keeps the test
// dependency-free while still checking field ids, labels, options and required flags.
function parseBodyItem(block) {
  const item = {
    type: block[0].match(/^  - type:\s*([A-Za-z]+)\s*$/)[1],
    id: '',
    label: '',
    description: '',
    markdown: '',
    options: [],
    required: false,
  };
  let inAttributes = false;
  let inValidations = false;
  let inOptions = false;
  for (let i = 1; i < block.length; i++) {
    const line = block[i];
    const indent = line.length - line.trimStart().length;
    const trimmed = line.trim();
    if (indent === 4) {
      inAttributes = trimmed === 'attributes:';
      inValidations = trimmed === 'validations:';
      inOptions = false;
      const id = trimmed.match(/^id:\s*(.+)$/);
      if (id) item.id = parseScalar(id[1]);
      continue;
    }
    if (indent <= 2) continue;
    if (inValidations) {
      if (indent === 6 && /^required:\s*true\s*$/.test(trimmed)) item.required = true;
      continue;
    }
    if (!inAttributes) continue;
    if (indent === 6) {
      const label = trimmed.match(/^label:\s*(.+)$/);
      if (label) {
        item.label = parseScalar(label[1]);
        inOptions = false;
        continue;
      }
      const desc = trimmed.match(/^description:\s*(.+)$/);
      if (desc) {
        item.description = parseScalar(desc[1]);
        inOptions = false;
        continue;
      }
      if (/^options:\s*$/.test(trimmed)) {
        inOptions = true;
        continue;
      }
      if (/^value:\s*\|\s*$/.test(trimmed)) {
        const collected = [];
        while (i + 1 < block.length) {
          const next = block[i + 1];
          const nextIndent = next.length - next.trimStart().length;
          if (next.trim() !== '' && nextIndent < 8) break;
          i++;
          collected.push(next.startsWith('        ') ? next.slice(8) : next.trimStart());
        }
        while (collected.length && collected[collected.length - 1] === '') collected.pop();
        item.markdown = collected.join('\n');
        inOptions = false;
        continue;
      }
      continue;
    }
    if (inOptions && indent >= 8) {
      if (/^-\s*/.test(trimmed)) {
        const option = trimmed.replace(/^-\s*/, '');
        const label = option.match(/^label:\s*(.+)$/);
        item.options.push({
          label: label ? parseScalar(label[1]) : parseScalar(option),
          required: false,
        });
      } else if (/^required:\s*true\s*$/.test(trimmed) && item.options.length > 0) {
        item.options[item.options.length - 1].required = true;
      }
    }
  }
  return item;
}

function parseIssueTemplate(text) {
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  const template = { name: '', description: '', title: '', labels: [], body: [] };
  let i = 0;
  while (i < lines.length && !/^body:\s*$/.test(lines[i])) {
    const m = lines[i].match(/^([A-Za-z_][\w-]*):\s*(.*)$/);
    if (m) {
      if (m[1] === 'labels') template.labels = JSON.parse(m[2]);
      else template[m[1]] = parseScalar(m[2]);
    }
    i++;
  }
  let block = null;
  const flush = () => {
    if (!block) return;
    template.body.push(parseBodyItem(block));
    block = null;
  };
  for (; i < lines.length; i++) {
    const line = lines[i];
    if (/^  - type:\s*[A-Za-z]+\s*$/.test(line)) {
      flush();
      block = [line];
    } else if (block) {
      block.push(line);
    }
  }
  flush();
  return template;
}

function fieldById(template, id) {
  const field = template.body.find((item) => item.id === id);
  assert.ok(field, `模板缺少字段 ${id}`);
  return field;
}

function isRequired(field) {
  return field.required || (field.options.length > 0 && field.options.every((option) => option.required));
}

function renderIssueBody(template, responses) {
  return (
    template.body
      .filter((field) => field.type !== 'markdown')
      .map((field) => {
        const response = responses[field.id];
        let value = response;
        if (Array.isArray(response)) {
          value = field.options
            .map((option) => `- [${response.includes(option.label) ? 'x' : ' '}] ${option.label}`)
            .join('\n');
        }
        if (value === undefined || value === null || value === '') value = '_No response_';
        return `### ${field.label}\n${value}`;
      })
      .join('\n\n') + '\n'
  );
}

function makeIssue(template, responses, number) {
  return {
    number,
    title: template.title.trim() || '模板测试',
    body: renderIssueBody(template, responses),
    labels: template.labels.map((name) => ({ name })),
    html_url: `https://github.com/shendeguize/arkmap/issues/${number}`,
    user: { login: 'tester' },
    created_at: '2026-12-28T10:00:00Z',
  };
}

function privacyOption(template) {
  const field = fieldById(template, 'privacy');
  assert.ok(field.options.length > 0, '隐私确认应提供复选框选项');
  return field.options[0].label;
}

const newStoreTemplate = parseIssueTemplate(newStoreYml);
const closureMoveTemplate = parseIssueTemplate(closureMoveYml);
const updateStoreTemplate = parseIssueTemplate(updateStoreYml);
const observationTemplate = parseIssueTemplate(observationYml);

function baseNewStoreResponses(overrides = {}) {
  return {
    city: '上海',
    'store-name': '模板无坐标测试谷店',
    mall: '测试商场',
    floor: '2F',
    address: '上海市黄浦区模板路 1 号',
    'arknights-level': '有方舟谷',
    'product-types': ['官方周边'],
    'visited-at': '2026-12-20',
    'source-url': 'https://example.com/template-new-store',
    'source-type': '小红书笔记',
    privacy: [privacyOption(newStoreTemplate)],
    ...overrides,
  };
}

function baseMoveResponses(overrides = {}) {
  return {
    city: '上海',
    'store-id': 'store-sh-001',
    'store-name': '模板测试搬迁门店',
    'feedback-type': '搬迁',
    'new-address': '上海市黄浦区模板新地址 1 号',
    'new-mall': '新测试商场',
    'new-floor': '3F',
    'visited-at': '2026-12-20',
    'source-url': 'https://example.com/template-move',
    'source-type': '小红书笔记',
    privacy: [privacyOption(closureMoveTemplate)],
    ...overrides,
  };
}

test('Issue 模板结构：新增门店/搬迁不再强制普通用户填写坐标，保留管理员可选公开坐标', () => {
  assert.deepEqual(newStoreTemplate.labels, [
    'type/new-store',
    'source/github',
    'status/community-reported',
  ]);
  assert.deepEqual(closureMoveTemplate.labels, [
    'type/closure',
    'source/github',
    'status/community-reported',
  ]);

  for (const id of [
    'store-name',
    'mall',
    'address',
    'arknights-level',
    'product-types',
    'visited-at',
    'source-url',
    'source-type',
    'privacy',
  ]) {
    assert.equal(isRequired(fieldById(newStoreTemplate, id)), true, `新增门店字段 ${id} 应保持必填`);
  }
  for (const id of ['floor', 'latitude', 'longitude', 'precision', 'box-nos', 'notes']) {
    assert.equal(isRequired(fieldById(newStoreTemplate, id)), false, `新增门店字段 ${id} 不应强制必填`);
  }
  for (const id of ['latitude', 'longitude']) {
    const field = fieldById(newStoreTemplate, id);
    assert.equal(isRequired(field), false);
  }

  const newLat = fieldById(newStoreTemplate, 'latitude');
  const newLng = fieldById(newStoreTemplate, 'longitude');
  const newPrecision = fieldById(newStoreTemplate, 'precision');
  assert.match(newLat.label, /管理员可选公开店址坐标/);
  assert.match(newLng.label, /管理员可选公开店址坐标/);
  assert.match(newPrecision.label, /坐标精度（可选）/);
  assert.deepEqual(newPrecision.options.map((option) => option.label), [
    '商场/建筑位置',
    '门店位置',
    '大致区域',
  ]);
  for (const field of [newLat, newLng]) {
    assert.match(field.description, /普通投稿无需填写/);
    assert.match(field.description, /管理员|公开店址/);
    assert.match(field.description, /请勿填写个人当前位置/);
  }
  const newStoreMarkdown = newStoreTemplate.body.find((item) => item.type === 'markdown').markdown;
  assert.match(newStoreMarkdown, /登录 GitHub 账号/);
  assert.match(newStoreMarkdown, /公开可见、不匿名/);
  assert.match(newStoreMarkdown, /请保护隐私/);
  assert.match(newStoreMarkdown, /无需填写坐标/);
  assert.match(newStoreMarkdown, /待核验/);
  assert.match(newStoreMarkdown, /不会自动发布/);
  assert.match(newStoreMarkdown, /管理员/);
  assert.match(privacyOption(newStoreTemplate), /登录 GitHub 账号/);
  assert.match(privacyOption(newStoreTemplate), /不匿名/);
  assert.match(privacyOption(newStoreTemplate), /不包含手机号、微信号、OpenID、邮箱、精确当前位置等隐私信息/);

  for (const id of ['feedback-type', 'visited-at', 'source-url', 'source-type', 'privacy']) {
    assert.equal(isRequired(fieldById(closureMoveTemplate, id)), true, `闭店/搬迁字段 ${id} 应保持必填`);
  }
  for (const id of [
    'store-id',
    'store-name',
    'new-address',
    'new-latitude',
    'new-longitude',
    'new-mall',
    'new-floor',
    'notes',
  ]) {
    assert.equal(isRequired(fieldById(closureMoveTemplate, id)), false, `闭店/搬迁字段 ${id} 不应强制必填`);
  }
  const moveLat = fieldById(closureMoveTemplate, 'new-latitude');
  const moveLng = fieldById(closureMoveTemplate, 'new-longitude');
  for (const field of [moveLat, moveLng]) {
    assert.match(field.label, /管理员可选公开新店址坐标/);
    assert.match(field.description, /普通搬迁无需填写/);
    assert.match(field.description, /管理员/);
    assert.match(field.description, /公开新店址/);
    assert.match(field.description, /请勿填写个人当前位置/);
  }
  const moveMarkdown = closureMoveTemplate.body.find((item) => item.type === 'markdown').markdown;
  assert.match(moveMarkdown, /登录 GitHub 账号/);
  assert.match(moveMarkdown, /公开可见、不匿名/);
  assert.match(moveMarkdown, /请保护隐私/);
  assert.match(moveMarkdown, /不鼓励提供你个人的当前位置/);
  assert.match(moveMarkdown, /无需填写坐标/);
  assert.match(moveMarkdown, /待核验/);
  assert.match(moveMarkdown, /不会自动发布/);
  assert.match(moveMarkdown, /管理员/);
  assert.match(privacyOption(closureMoveTemplate), /登录 GitHub 账号/);
  assert.match(privacyOption(closureMoveTemplate), /不匿名/);
});

test('无坐标真实解析：新增门店可进入待核验 Issue，但不会直接满足发布校验或标记 ready', () => {
  const issue = makeIssue(newStoreTemplate, baseNewStoreResponses(), 501);
  assert.match(issue.body, /### 纬度（管理员可选公开店址坐标）\n_No response_/);
  assert.match(issue.body, /### 经度（管理员可选公开店址坐标）\n_No response_/);

  const fields = parseIssueFormBody(issue.body);
  assert.equal(fields['纬度（管理员可选公开店址坐标）'], '');
  assert.equal(fields['经度（管理员可选公开店址坐标）'], '');

  const { submission, resolvedType } = issueToSubmission(issue);
  assert.equal(resolvedType, 'new-store');
  assert.equal(submission.type, 'new-store');
  assert.equal(submission.name, '模板无坐标测试谷店');
  assert.equal(submission.mall, '测试商场');
  assert.equal(submission.floor, '2F');
  assert.equal(submission.address, '上海市黄浦区模板路 1 号');
  assert.equal(submission.latitude, undefined);
  assert.equal(submission.longitude, undefined);
  assert.equal(submission.coordinate_precision, undefined);
  assert.equal(submission.privacy_ack, true);

  const validation = validateSubmission(submission, data, { now: NOW });
  assert.equal(validation.valid, false, '缺坐标的新增门店不得通过发布校验');
  assert.ok(validation.errors.some((e) => /latitude/.test(e)), '应提示缺少 latitude');
  assert.ok(validation.errors.some((e) => /longitude/.test(e)), '应提示缺少 longitude');

  const labels = computeIssueLabels(submission, validation, newStoreTemplate.labels);
  assert.ok(labels.add.includes('type/new-store'));
  assert.ok(labels.add.includes('help/need-location'));
  assert.ok(labels.add.includes('status/community-reported'));
  assert.ok(!labels.add.includes('status/ready'), '无坐标门店不得标记 status/ready');
  assert.ok(labels.remove.includes('status/ready'));
});

test('无坐标真实解析：搬迁只需地址/商场楼层即可进入待核验分支，不自动 ready', () => {
  const issue = makeIssue(closureMoveTemplate, baseMoveResponses(), 502);
  const { submission, resolvedType } = issueToSubmission(issue);
  assert.equal(resolvedType, 'move');
  assert.equal(submission.type, 'move');
  assert.equal(submission.store_id, 'store-sh-001');
  assert.equal(submission.feedback_type, 'move');
  assert.equal(submission.address, '上海市黄浦区模板新地址 1 号');
  assert.equal(submission.mall, '新测试商场');
  assert.equal(submission.floor, '3F');
  assert.equal(submission.latitude, undefined);
  assert.equal(submission.longitude, undefined);

  const validation = validateSubmission(submission, data, { now: NOW });
  assert.equal(validation.valid, false, '缺坐标的搬迁不得通过发布校验');
  assert.ok(validation.errors.some((e) => /latitude/.test(e)));
  assert.ok(validation.errors.some((e) => /longitude/.test(e)));

  const labels = computeIssueLabels(submission, validation, closureMoveTemplate.labels);
  assert.ok(labels.add.includes('type/move'));
  assert.ok(labels.remove.includes('type/closure'));
  assert.ok(labels.add.includes('help/need-location'));
  assert.ok(labels.add.includes('status/community-reported'));
  assert.ok(!labels.add.includes('status/ready'), '无坐标搬迁不得标记 status/ready');
  assert.ok(labels.remove.includes('status/ready'));
});

test('坐标兼容：模板可选公开坐标仍可解析校验通过并进入 ready 路径', () => {
  const newIssue = makeIssue(
    newStoreTemplate,
    baseNewStoreResponses({
      latitude: '31.2385',
      longitude: '121.484',
      precision: '门店位置',
      'source-url': 'https://example.com/template-new-store-coords',
    }),
    503
  );
  const newParsed = issueToSubmission(newIssue);
  assert.equal(newParsed.submission.latitude, 31.2385);
  assert.equal(newParsed.submission.longitude, 121.484);
  assert.equal(newParsed.submission.coordinate_precision, 'store');
  const newValidation = validateSubmission(newParsed.submission, data, { now: NOW });
  assert.deepEqual(newValidation.errors, []);
  assert.equal(newValidation.valid, true);
  const newLabels = computeIssueLabels(newParsed.submission, newValidation, newStoreTemplate.labels);
  assert.ok(newLabels.add.includes('status/ready'));
  assert.ok(!newLabels.add.includes('help/need-location'));
  assert.ok(newLabels.remove.includes('help/need-location'));
  assert.ok(newLabels.remove.includes('status/community-reported'));

  const moveIssue = makeIssue(
    closureMoveTemplate,
    baseMoveResponses({
      'new-latitude': '31.2388',
      'new-longitude': '121.4844',
      'source-url': 'https://example.com/template-move-coords',
    }),
    504
  );
  const moveParsed = issueToSubmission(moveIssue);
  assert.equal(moveParsed.submission.latitude, 31.2388);
  assert.equal(moveParsed.submission.longitude, 121.4844);
  const moveValidation = validateSubmission(moveParsed.submission, data, { now: NOW });
  assert.deepEqual(moveValidation.errors, []);
  assert.equal(moveValidation.valid, true);
  const moveLabels = computeIssueLabels(moveParsed.submission, moveValidation, closureMoveTemplate.labels);
  assert.ok(moveLabels.add.includes('status/ready'));
  assert.ok(!moveLabels.add.includes('help/need-location'));
  assert.ok(moveLabels.remove.includes('help/need-location'));
  assert.ok(moveLabels.remove.includes('status/community-reported'));
});

test('坐标兼容：只填单边坐标仍被拒绝并留在待核验分支', () => {
  const halfNew = issueToSubmission(
    makeIssue(
      newStoreTemplate,
      baseNewStoreResponses({
        latitude: '31.2385',
        'source-url': 'https://example.com/template-new-store-half',
      }),
      505
    )
  ).submission;
  const halfNewValidation = validateSubmission(halfNew, data, { now: NOW });
  assert.equal(halfNewValidation.valid, false);
  assert.ok(halfNewValidation.errors.some((e) => /longitude/.test(e)));
  const halfNewLabels = computeIssueLabels(halfNew, halfNewValidation, newStoreTemplate.labels);
  assert.ok(halfNewLabels.add.includes('help/need-location'));
  assert.ok(!halfNewLabels.add.includes('status/ready'));

  const halfMove = issueToSubmission(
    makeIssue(
      closureMoveTemplate,
      baseMoveResponses({
        'new-longitude': '121.4844',
        'source-url': 'https://example.com/template-move-half',
      }),
      506
    )
  ).submission;
  const halfMoveValidation = validateSubmission(halfMove, data, { now: NOW });
  assert.equal(halfMoveValidation.valid, false);
  assert.ok(halfMoveValidation.errors.some((e) => /latitude/.test(e)));
  const halfMoveLabels = computeIssueLabels(halfMove, halfMoveValidation, closureMoveTemplate.labels);
  assert.ok(halfMoveLabels.add.includes('help/need-location'));
  assert.ok(!halfMoveLabels.add.includes('status/ready'));
});

function baseUpdateResponses(overrides = {}) {
  return {
    city: '上海',
    'store-id': 'store-sh-001',
    'store-name': '三月兽（百联ZX创趣场店）',
    mall: '百联ZX创趣场',
    floor: '1F',
    address: '上海市黄浦区南京东路340-372号百联ZX创趣场',
    precision: '商场/建筑位置',
    'arknights-level': '有方舟谷',
    'product-types': ['官方周边'],
    'visited-at': '2026-12-20',
    'source-url': 'https://example.com/template-update',
    'source-type': '小红书笔记',
    notes: '仅修正公开信息',
    privacy: [privacyOption(updateStoreTemplate)],
    ...overrides,
  };
}

function baseObservationResponses(overrides = {}) {
  return {
    city: '上海',
    'store-id': 'store-sh-001',
    'store-name': '三月兽（百联ZX创趣场店）',
    'product-types': ['通行证/通行认证'],
    'box-nos': '52.0',
    'visited-at': '2026-12-20',
    'source-url': 'https://example.com/template-observation',
    'source-type': '小红书笔记',
    notes: '仅记录公开目击信息',
    privacy: [privacyOption(observationTemplate)],
    ...overrides,
  };
}

test('Issue 模板结构：门店信息修正与目击记录同步 GitHub 登录/公开不匿名/隐私提示且字段兼容', () => {
  assert.deepEqual(updateStoreTemplate.labels, [
    'type/update',
    'source/github',
    'status/community-reported',
  ]);
  assert.deepEqual(observationTemplate.labels, [
    'type/observation',
    'source/github',
    'status/community-reported',
  ]);

  for (const id of ['visited-at', 'source-url', 'source-type', 'privacy']) {
    assert.equal(isRequired(fieldById(updateStoreTemplate, id)), true, `门店修正字段 ${id} 应保持必填`);
    assert.equal(isRequired(fieldById(observationTemplate, id)), true, `目击记录字段 ${id} 应保持必填`);
  }
  assert.equal(
    isRequired(fieldById(observationTemplate, 'product-types')),
    true,
    '目击记录商品类型应保持必填'
  );
  for (const id of ['store-id', 'store-name', 'mall', 'floor', 'address', 'latitude', 'longitude', 'precision', 'arknights-level', 'product-types', 'notes']) {
    assert.equal(isRequired(fieldById(updateStoreTemplate, id)), false, `门店修正字段 ${id} 不应强制必填`);
  }
  for (const id of ['store-id', 'store-name', 'box-nos', 'notes']) {
    assert.equal(isRequired(fieldById(observationTemplate, id)), false, `目击记录字段 ${id} 不应强制必填`);
  }

  for (const field of [
    fieldById(updateStoreTemplate, 'store-id'),
    fieldById(updateStoreTemplate, 'store-name'),
    fieldById(updateStoreTemplate, 'mall'),
    fieldById(updateStoreTemplate, 'floor'),
    fieldById(updateStoreTemplate, 'address'),
    fieldById(updateStoreTemplate, 'latitude'),
    fieldById(updateStoreTemplate, 'longitude'),
    fieldById(updateStoreTemplate, 'precision'),
    fieldById(updateStoreTemplate, 'arknights-level'),
    fieldById(updateStoreTemplate, 'product-types'),
    fieldById(updateStoreTemplate, 'visited-at'),
    fieldById(updateStoreTemplate, 'source-url'),
    fieldById(updateStoreTemplate, 'source-type'),
    fieldById(updateStoreTemplate, 'notes'),
    fieldById(observationTemplate, 'store-id'),
    fieldById(observationTemplate, 'store-name'),
    fieldById(observationTemplate, 'product-types'),
    fieldById(observationTemplate, 'box-nos'),
    fieldById(observationTemplate, 'visited-at'),
    fieldById(observationTemplate, 'source-url'),
    fieldById(observationTemplate, 'source-type'),
    fieldById(observationTemplate, 'notes'),
  ]) {
    assert.ok(field.label.length > 0, `字段 ${field.id} 应保留 label`);
  }
  assert.equal(fieldById(updateStoreTemplate, 'privacy').label, '隐私确认');
  assert.equal(fieldById(observationTemplate, 'privacy').label, '隐私确认');

  for (const [template, name] of [
    [updateStoreTemplate, '门店信息修正'],
    [observationTemplate, '目击记录'],
  ]) {
    const markdown = template.body.find((item) => item.type === 'markdown').markdown;
    assert.match(markdown, /登录 GitHub 账号/, `${name}模板应说明需登录 GitHub`);
    assert.match(markdown, /公开可见、不匿名/, `${name}模板应说明内容公开可见、不匿名`);
    assert.match(markdown, /请保护隐私/, `${name}模板应提示保护隐私`);
    assert.match(markdown, /不要填写手机号、微信号、邮箱、OpenID 或你的当前位置/, `${name}模板应提示不要填写隐私信息`);
    const option = privacyOption(template);
    assert.match(option, /登录 GitHub 账号/, `${name}隐私确认应说明需登录 GitHub`);
    assert.match(option, /不匿名/, `${name}隐私确认应说明不匿名`);
    assert.match(option, /不包含手机号、微信号、OpenID、邮箱、精确当前位置等隐私信息/, `${name}隐私确认应保留隐私承诺`);
  }
});

test('真实模板解析：门店信息修正与目击记录可解析校验并保持标签兼容', () => {
  const updateIssue = makeIssue(updateStoreTemplate, baseUpdateResponses(), 507);
  const updateFields = parseIssueFormBody(updateIssue.body);
  assert.deepEqual(updateFields['商品类型'], ['官方周边']);
  assert.deepEqual(updateFields['隐私确认'], [privacyOption(updateStoreTemplate)]);
  const updateParsed = issueToSubmission(updateIssue);
  assert.equal(updateParsed.resolvedType, 'update');
  assert.equal(updateParsed.submission.type, 'update');
  assert.equal(updateParsed.submission.store_id, 'store-sh-001');
  assert.equal(updateParsed.submission.name, '三月兽（百联ZX创趣场店）');
  assert.equal(updateParsed.submission.mall, '百联ZX创趣场');
  assert.equal(updateParsed.submission.floor, '1F');
  assert.equal(updateParsed.submission.address, '上海市黄浦区南京东路340-372号百联ZX创趣场');
  assert.equal(updateParsed.submission.arknights_level, 'some');
  assert.deepEqual(updateParsed.submission.product_types, ['official_goods']);
  assert.equal(updateParsed.submission.privacy_ack, true);
  assert.equal(updateParsed.submission.latitude, undefined);
  assert.equal(updateParsed.submission.longitude, undefined);
  const updateValidation = validateSubmission(updateParsed.submission, data, { now: NOW });
  assert.deepEqual(updateValidation.errors, []);
  assert.equal(updateValidation.valid, true);
  const updateLabels = computeIssueLabels(updateParsed.submission, updateValidation, updateStoreTemplate.labels);
  assert.ok(updateLabels.add.includes('type/update'));
  assert.ok(updateLabels.add.includes('source/github'));
  assert.ok(updateLabels.add.includes('status/ready'));
  assert.ok(updateLabels.remove.includes('status/community-reported'));
  assert.ok(!updateLabels.add.includes('help/need-location'));

  const observationIssue = makeIssue(observationTemplate, baseObservationResponses(), 508);
  const observationFields = parseIssueFormBody(observationIssue.body);
  assert.deepEqual(observationFields['商品类型'], ['通行证/通行认证']);
  assert.equal(observationFields['盒号（可选）'], '52.0');
  assert.deepEqual(observationFields['隐私确认'], [privacyOption(observationTemplate)]);
  const observationParsed = issueToSubmission(observationIssue);
  assert.equal(observationParsed.resolvedType, 'observation');
  assert.equal(observationParsed.submission.type, 'observation');
  assert.equal(observationParsed.submission.store_id, 'store-sh-001');
  assert.equal(observationParsed.submission.name, '三月兽（百联ZX创趣场店）');
  assert.deepEqual(observationParsed.submission.product_types, ['pass']);
  assert.deepEqual(observationParsed.submission.box_nos, ['52.0']);
  assert.equal(observationParsed.submission.privacy_ack, true);
  assert.equal(observationParsed.submission.latitude, undefined);
  assert.equal(observationParsed.submission.longitude, undefined);
  const observationValidation = validateSubmission(observationParsed.submission, data, { now: NOW });
  assert.deepEqual(observationValidation.errors, []);
  assert.equal(observationValidation.valid, true);
  const observationLabels = computeIssueLabels(
    observationParsed.submission,
    observationValidation,
    observationTemplate.labels
  );
  assert.ok(observationLabels.add.includes('type/observation'));
  assert.ok(observationLabels.add.includes('source/github'));
  assert.ok(observationLabels.add.includes('status/ready'));
  assert.ok(observationLabels.remove.includes('status/community-reported'));
  assert.ok(!observationLabels.add.includes('help/need-location'));
});

test('公开 Pages 文案：移除无实际支持的承诺，明确只读、外链登录 GitHub、公开不匿名、隐私与小程序差异', () => {
  const indexText = plainText(hubHtml);
  assert.doesNotMatch(indexText, /已由社区完成/, '不应承诺 Actions 会提示“已由社区完成”');
  assert.doesNotMatch(indexText, /写操作全部跳转 GitHub Issue/, '不应声称所有写操作都由 Issue 承接');
  assert.match(indexText, /本页为只读协作台/);
  assert.match(indexText, /不提供网页登录、投稿或评论/);
  assert.match(indexText, /需登录 GitHub 账号/);
  assert.match(indexText, /公开可见、不匿名/);
  assert.match(indexText, /请保护隐私/);
  assert.match(indexText, /GitHub Issues/);
  assert.match(indexText, /本页只读展示/);
  assert.match(indexText, /微信小程序内可浏览门店/);
  assert.match(indexText, /小程序投稿入口不可用时只在小程序内提示稍后重试/);
  assert.match(indexText, /不会自动跳转到 GitHub/);
  assert.match(indexText, /不存放任何凭据/);
  assert.match(hubHtml, /https:\/\/github\.com\/shendeguize\/arkmap\/issues\/new\/choose/);
  assert.doesNotMatch(indexText, /支持匿名|匿名提交|匿名投稿|无需登录/);

  const privacyText = plainText(privacyHtml);
  assert.match(privacyText, /浏览公开页面不要求登录/);
  assert.match(privacyText, /通过外链前往 GitHub 投稿、评论、纠错或申请撤下时，需要登录你的 GitHub 账号/);
  assert.match(privacyText, /内容公开可见、不匿名/);
  assert.match(privacyText, /请保护隐私/);
  assert.match(privacyText, /公开网页为只读页面，不提供网页登录、投稿或评论表单/);
  assert.match(privacyText, /投稿与反馈需通过小程序内入口（如可用）或外部 GitHub 链接完成/);
  assert.doesNotMatch(privacyText, /不要求登录，不建立用户账号体系/, '不得把网页免登录与 GitHub 外链登录混为一谈');
  assert.doesNotMatch(privacyText, /支持匿名|匿名提交|匿名投稿|无需登录/);

  const termsText = plainText(termsHtml);
  assert.match(termsText, /公开网页只需只读浏览，不提供网页登录、投稿或评论/);
  assert.match(termsText, /需登录 GitHub 账号，内容公开可见、不匿名/);
  assert.match(termsText, /公开网页本身为只读页面，不提供网页投稿或评论表单/);
  assert.match(termsText, /通过 GitHub 外链提交时会同时公开你的 GitHub 账号（不匿名），小程序内投稿不要求 GitHub 登录/);
  assert.match(termsText, /不可用时仅在小程序内提示稍后重试，不自动跳转 GitHub/);
  assert.match(termsText, /通过 GitHub 外链投稿、评论、纠错或申请撤下时需登录 GitHub 账号，内容公开可见、不匿名/);
  assert.doesNotMatch(termsText, /距离排序/);
  assert.doesNotMatch(termsText, /支持匿名|匿名提交|匿名投稿|无需登录/);
});

test('未确认投稿会话说明：隐私页与内部文档准确描述内存暂存、10 分钟恢复期、不写磁盘、不自动重发、放弃不撤销公开内容', () => {
  const privacyText = plainText(privacyHtml);
  assert.match(privacyText, /提交结果暂未确认时/);
  assert.match(privacyText, /仅暂存在当前小程序运行内存中/);
  assert.match(privacyText, /不写入本地存储或磁盘/);
  assert.match(privacyText, /退出表单页面.*不会清空/);
  assert.match(privacyText, /切到后台不会清空/);
  assert.match(privacyText, /恢复入口最多保留约 10 分钟/);
  assert.match(privacyText, /小程序进程结束.*不会保留/);
  assert.match(privacyText, /不会自动重发投稿/);
  assert.match(privacyText, /手动“重试原投稿”/);
  assert.match(privacyText, /“放弃并新建”/);
  assert.match(privacyText, /到期、清理本机数据或明确放弃只会结束本机恢复记录/);
  assert.match(privacyText, /不会撤回已经提交或已公开的 GitHub Issue 或内容/);
  assert.match(privacyText, /请勿重复提交/);
  assert.doesNotMatch(privacyText, /退出或重启小程序后不会保留/);
  assert.doesNotMatch(privacyText, /切到后台(?:后|即)?(?:会|将)(?:清空|清除|删除)/);
  assert.doesNotMatch(privacyText, /到期.*(物理|定时).*删除|自动定时删除|10 分钟后.*物理|跨重启.*恢复/);
  for (const forbidden of [
    /放弃(?:即|等于|等同于|会)(?:取消|撤回|删除|撤销)/,
    /(?:到期|清理)(?:即|等于|等同于|会)(?:取消|撤回|删除|撤销)/,
    /放弃后.*(?:已撤销|自动撤销|将撤销)/,
  ]) {
    assert.doesNotMatch(privacyText, forbidden, `隐私页不应暗示放弃/清理/到期会撤销已公开内容：${forbidden}`);
  }

  assert.match(docsPrivacy, /当前小程序运行期内存/);
  assert.match(docsPrivacy, /运行期会话存储/);
  assert.doesNotMatch(docsPrivacy, /WeakMap/);
  assert.match(docsPrivacy, /不调用 `wx\.setStorage`/);
  assert.match(docsPrivacy, /不写入本地存储或磁盘/);
  assert.match(docsPrivacy, /离开表单页面.*不清除会话/);
  assert.match(docsPrivacy, /切到后台.*不清除会话/);
  assert.match(docsPrivacy, /最多保留 10 分钟/);
  assert.match(docsPrivacy, /进程结束.*不会保留/);
  assert.match(docsPrivacy, /没有后台定时器/);
  assert.match(docsPrivacy, /不承诺到点物理擦除内存或跨启动恢复/);
  assert.match(docsPrivacy, /不会自动重发投稿/);
  assert.match(docsPrivacy, /手动“重试原投稿”/);
  assert.match(docsPrivacy, /“放弃并新建”/);
  assert.match(docsPrivacy, /不会撤销已提交或已生成的公开 GitHub Issue 与内容/);
  assert.doesNotMatch(docsPrivacy, /自动定时删除|到点.*物理擦除.*(已实现|保证)|跨启动.*恢复会话/);
  for (const forbidden of [
    /放弃(?:即|等于|等同于|会)(?:取消|撤回|删除|撤销)/,
    /(?:到期|清理)(?:即|等于|等同于|会)(?:取消|撤回|删除|撤销)/,
    /放弃后.*(?:已撤销|自动撤销|将撤销)/,
  ]) {
    assert.doesNotMatch(docsPrivacy, forbidden, `内部文档不应暗示放弃/清理/到期会撤销已公开内容：${forbidden}`);
  }
});
