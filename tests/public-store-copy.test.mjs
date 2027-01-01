import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadStores } from '../scripts/lib/store-coverage.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// 仅拦截明确的内部审核/占位标记；正常的不确定性表述（待核实/待补充/待现场复核）
// 与英文商户名（如 HOLD LIVE、Todomart）不属于内部用语。
const INTERNAL_COPY_PATTERNS = [
  { name: '本轮单列/单列 hold', re: /(?:本轮单列|单列\s*hold)/i },
  { name: '待补证', re: /待补证/ },
  { name: '占位', re: /占位/ },
  { name: 'TODO/FIXME', re: /(?<![A-Za-z])(?:TODO|FIXME)(?![A-Za-z])/ },
];

function publicCopyFields(store) {
  const fields = [
    ['name', store.name],
    ['city_name', store.city_name],
    ['mall', store.mall],
    ['floor', store.floor],
    ['address', store.address],
    ['notes', store.notes],
  ];
  (Array.isArray(store.sources) ? store.sources : []).forEach((source, i) => {
    if (!source || typeof source !== 'object') return;
    fields.push([`sources[${i}].title`, source.title]);
    fields.push([`sources[${i}].author`, source.author]);
    fields.push([`sources[${i}].note`, source.note]);
  });
  return fields.filter(([, value]) => typeof value === 'string');
}

function findInternalCopy(text) {
  const hits = [];
  for (const { name, re } of INTERNAL_COPY_PATTERNS) {
    const match = text.match(re);
    if (match) hits.push({ name, match: match[0] });
  }
  return hits;
}

function storeCopyViolations(store) {
  const violations = [];
  for (const [field, value] of publicCopyFields(store)) {
    for (const hit of findInternalCopy(value)) {
      violations.push(`${store.id} ${field} 命中内部审核用语「${hit.match}」`);
    }
  }
  return violations;
}

function scanStores(stores) {
  return stores.flatMap(storeCopyViolations);
}

test('公开门店文案：不含内部审核/占位标记', () => {
  const stores = loadStores(ROOT);
  assert.ok(stores.length > 0, '应存在门店数据');
  const violations = scanStores(stores);
  assert.deepEqual(violations, [], `公开门店文案发现内部标记：\n${violations.join('\n')}`);
});

test('内部用语识别：命中明确审核/占位标记', () => {
  const cases = [
    ['因街道表述冲突本轮单列 hold', '本轮单列/单列 hold'],
    ['暂先单列 hold，待复核', '本轮单列/单列 hold'],
    ['待补证：门牌待核', '待补证'],
    ['占位文本，稍后替换', '占位'],
    ['TODO: 补充来源', 'TODO/FIXME'],
    ['FIXME 待人工核对', 'TODO/FIXME'],
  ];
  for (const [text, expectedName] of cases) {
    const hits = findInternalCopy(text);
    assert.ok(hits.length > 0, `应命中内部用语：${text}`);
    assert.ok(
      hits.some((hit) => hit.name === expectedName),
      `命中类型应为 ${expectedName}：${JSON.stringify(hits)}`
    );
  }
});

test('内部用语识别：覆盖 sources.note 等公开字段', () => {
  const store = {
    id: 'store-test-001',
    name: '示例门店',
    city_name: '重庆',
    mall: '示例商场',
    floor: 'LG层',
    address: '示例地址',
    notes: '正常说明，明日方舟商品在售情况待核实。',
    sources: [{ title: '公开来源', author: '官方', note: '待补证，TODO 稍后补充' }],
  };
  const violations = storeCopyViolations(store);
  assert.equal(violations.length, 2);
  assert.ok(violations.every((v) => v.includes('store-test-001 sources[0].note')));
});

test('内部用语识别：不误伤正常不确定性与英文商户名', () => {
  const safeTexts = [
    '明日方舟商品在售情况待核实',
    '方舟待核实',
    '待补充第二来源',
    '待补充证据',
    '待现场复核',
    'HOLD LIVE（重庆方圆LIVE店）',
    'Hold On 谷店',
    'Todomart 周边店',
    'Mastodon 主题店',
  ];
  for (const text of safeTexts) {
    assert.deepEqual(findInternalCopy(text), [], `不应误伤正常文案：${text}`);
  }
  assert.deepEqual(
    storeCopyViolations({
      id: 'store-safe-001',
      name: 'HOLD LIVE（示例店）',
      city_name: '重庆',
      mall: '示例商场',
      floor: 'LG层',
      address: '示例地址',
      notes: '明日方舟商品在售情况待核实；待现场复核。',
      sources: [{ title: 'HOLD LIVE 官方', author: '官方', note: '方舟待核实' }],
    }),
    []
  );
});
