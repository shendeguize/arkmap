import test from 'node:test';
import assert from 'node:assert/strict';
import { loadData } from '../scripts/lib/io.mjs';
import { validateSubmission } from '../scripts/lib/validate.mjs';
import { computeIssueLabels } from '../scripts/lib/issue.mjs';
import { applySubmissionToData } from '../scripts/lib/apply.mjs';

const data = loadData();
const now = new Date('2026-12-27T12:00:00Z');

function update(name, overrides = {}) {
  return {
    type: 'update',
    city: 'shanghai',
    name,
    floor: '2F',
    visited_at: '2026-12-20',
    source_url: 'https://example.com/binding',
    source_type: 'web_note',
    privacy_ack: true,
    ...overrides,
  };
}

test('手填名称绑定：模糊名称不得通过或写入门店', () => {
  const fuzzy = update('广博潮玩（静安店）');
  const validation = validateSubmission(fuzzy, data, { now });
  assert.equal(validation.valid, false, '模糊名称不得校验通过');
  assert.equal(validation.matchedStore, null, '模糊名称不得绑定门店');
  assert.ok(validation.errors.includes('找不到关联门店，请填写正确的关联门店ID或门店名称'));
  const labels = computeIssueLabels(fuzzy, validation, ['type/update']);
  assert.ok(!labels.add.includes('status/ready'), '模糊名称不得判为 ready');
  assert.ok(labels.add.includes('status/community-reported'));
  const applied = applySubmissionToData(fuzzy, data, {
    reviewer: 'tester',
    today: '2026-12-27',
    now: '2026-12-27T12:00:00Z',
  });
  assert.equal(applied.ok, false, '模糊名称不得写入数据');
});

test('手填名称绑定：三月兽模糊店名（百联店）不得判为 ready 或写入', () => {
  const fuzzy = update('三月兽（百联店）');
  const validation = validateSubmission(fuzzy, data, { now });
  assert.equal(validation.valid, false);
  assert.equal(validation.matchedStore, null);
  const labels = computeIssueLabels(fuzzy, validation, ['type/update']);
  assert.ok(!labels.add.includes('status/ready'));
  assert.ok(labels.remove.includes('status/ready'));
  assert.ok(labels.add.includes('status/community-reported'));
  const applied = applySubmissionToData(fuzzy, data, {
    reviewer: 'tester',
    today: '2026-12-27',
    now: '2026-12-27T12:00:00Z',
  });
  assert.equal(applied.ok, false);
});

test('手填名称绑定：唯一精确名称（仅格式差异）在验证与发布中一致绑定', () => {
  const exact = update(' 广博潮玩(静安大悦城店) ');
  const validation = validateSubmission(exact, data, { now });
  assert.equal(validation.valid, true, JSON.stringify(validation.errors));
  assert.equal(validation.matchedStore?.id, 'store-sh-029');
  const applied = applySubmissionToData(exact, data, {
    reviewer: 'tester',
    today: '2026-12-27',
    now: '2026-12-27T12:00:00Z',
  });
  assert.equal(applied.ok, true);
  assert.equal(applied.recordId, 'store-sh-029');
  assert.equal(applied.changes[0].path, 'data/stores/store-sh-029.json');
});

test('手填名称绑定：同城同名歧义需门店ID，不得写入', () => {
  const ambiguous = structuredClone(data);
  const base = ambiguous.stores.find((s) => s.id === 'store-sh-029');
  ambiguous.stores.push({ ...structuredClone(base), id: 'store-sh-901' });
  const sub = update(base.name);
  const validation = validateSubmission(sub, ambiguous, { now });
  assert.equal(validation.valid, false);
  assert.equal(validation.matchedStore, null);
  assert.ok(validation.errors.includes('门店名称匹配到多家门店，请填写关联门店ID'));
  const applied = applySubmissionToData(sub, ambiguous, {
    reviewer: 'tester',
    today: '2026-12-27',
    now: '2026-12-27T12:00:00Z',
  });
  assert.equal(applied.ok, false, '同名歧义不得写入');
  const byId = validateSubmission({ ...sub, store_id: 'store-sh-901' }, ambiguous, { now });
  assert.equal(byId.valid, true);
  assert.equal(byId.matchedStore?.id, 'store-sh-901');
});

test('手填名称绑定：update/observation/closure/move 均要求唯一精确名称', () => {
  const name = '广博潮玩（静安大悦城店）';
  const base = {
    city: 'shanghai',
    visited_at: '2026-12-20',
    source_url: 'https://example.com/binding-type',
    source_type: 'web_note',
    privacy_ack: true,
  };
  const subs = [
    { ...base, type: 'update', name, floor: '2F' },
    { ...base, type: 'observation', name, product_types: ['pass'], box_nos: ['52.0'] },
    { ...base, type: 'closure', name },
    { ...base, type: 'move', name, address: '上海市静安区新地址 1 号', latitude: 31.24, longitude: 121.48 },
  ];
  for (const sub of subs) {
    const ok = validateSubmission(sub, data, { now });
    assert.equal(ok.valid, true, `${sub.type} 精确名称应通过: ${JSON.stringify(ok.errors)}`);
    assert.equal(ok.matchedStore?.id, 'store-sh-029');
    const fuzzy = { ...sub, name: '广博潮玩（静安店）' };
    const bad = validateSubmission(fuzzy, data, { now });
    assert.equal(bad.valid, false, `${sub.type} 模糊名称不得通过`);
    assert.equal(bad.matchedStore, null);
    const applied = applySubmissionToData(fuzzy, data, {
      reviewer: 'tester',
      today: '2026-12-27',
      now: '2026-12-27T12:00:00Z',
    });
    assert.equal(applied.ok, false, `${sub.type} 模糊名称不得写入`);
  }
});

test('五类型标签：正确 type 标签并清理旧 type 标签', () => {
  const base = {
    city: 'shanghai',
    visited_at: '2026-12-20',
    source_url: 'https://example.com/label-type',
    source_type: 'web_note',
    privacy_ack: true,
  };
  const subs = {
    'new-store': {
      ...base,
      type: 'new-store',
      name: '标签测试谷店',
      mall: '测试商场',
      floor: '1F',
      address: '上海市黄浦区测试路 1 号',
      latitude: 31.2385,
      longitude: 121.484,
      arknights_level: 'some',
      product_types: ['official_goods'],
    },
    update: { ...base, type: 'update', store_id: 'store-sh-001', floor: '2F' },
    observation: { ...base, type: 'observation', store_id: 'store-sh-001', product_types: ['pass'], box_nos: ['52.0'] },
    closure: { ...base, type: 'closure', store_id: 'store-sh-001' },
    move: {
      ...base,
      type: 'move',
      store_id: 'store-sh-001',
      address: '上海市黄浦区新地址 1 号',
      latitude: 31.2388,
      longitude: 121.4844,
    },
  };
  const allTypes = ['new-store', 'update', 'observation', 'closure', 'move'];
  for (const [type, sub] of Object.entries(subs)) {
    const validation = validateSubmission(sub, data, { now });
    assert.equal(validation.valid, true, `${type}: ${JSON.stringify(validation.errors)}`);
    const labels = computeIssueLabels(sub, validation, allTypes.map((t) => `type/${t}`));
    assert.ok(labels.add.includes(`type/${type}`));
    for (const other of allTypes) {
      if (other === type) continue;
      assert.ok(labels.remove.includes(`type/${other}`), `${type} 应移除旧 type/${other}`);
      assert.ok(!labels.add.includes(`type/${other}`), `${type} 不应添加旧 type/${other}`);
    }
    assert.ok(!labels.add.includes('help/need-location'));
    assert.ok(labels.remove.includes('help/need-location'));
  }
});

test('help/need-location 仅用于缺位置的新店与搬迁', () => {
  const base = {
    city: 'shanghai',
    visited_at: '2026-12-20',
    source_url: 'https://example.com/label-no-location',
    source_type: 'web_note',
    privacy_ack: true,
  };
  const subs = {
    'new-store': {
      ...base,
      type: 'new-store',
      name: '无坐标标签谷店',
      mall: '测试商场',
      floor: '1F',
      address: '上海市黄浦区测试路 2 号',
      arknights_level: 'some',
      product_types: ['official_goods'],
    },
    update: { ...base, type: 'update', store_id: 'store-sh-001', floor: '2F' },
    observation: { ...base, type: 'observation', store_id: 'store-sh-001', product_types: ['pass'] },
    closure: { ...base, type: 'closure', store_id: 'store-sh-001' },
    move: { ...base, type: 'move', store_id: 'store-sh-001', address: '上海市黄浦区新地址 2 号' },
  };
  for (const [type, sub] of Object.entries(subs)) {
    const validation = validateSubmission(sub, data, { now });
    const labels = computeIssueLabels(sub, validation, ['type/update', 'help/need-location']);
    if (type === 'new-store' || type === 'move') {
      assert.ok(labels.add.includes('help/need-location'), `${type} 缺位置应加 help/need-location`);
    } else {
      assert.ok(!labels.add.includes('help/need-location'), `${type} 缺位置不应加 help/need-location`);
      assert.ok(labels.remove.includes('help/need-location'), `${type} 应移除旧 help/need-location`);
    }
  }
});
