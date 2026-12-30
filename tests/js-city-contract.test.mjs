import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadData } from '../scripts/lib/io.mjs';
import {
  CITIES,
  CITY_NAMES,
  CITY_PREFIX,
  CITY_BOUNDS,
  normalizeCity,
  cityLabelFor,
  loadCityContract,
} from '../scripts/lib/cities.mjs';
import { issueToSubmission, computeIssueLabels, normalizeCity as issueNormalizeCity } from '../scripts/lib/issue.mjs';
import { validateSubmission, validateData, partitionDataByCity } from '../scripts/lib/validate.mjs';
import { applySubmissionToData } from '../scripts/lib/apply.mjs';

const data = loadData();
const now = new Date('2026-12-26T12:00:00Z');

function cityBody(cityLine, extra = '') {
  const cityBlock = cityLine === undefined ? '' : `### 城市\n${cityLine}\n\n`;
  return `${cityBlock}### 门店名称
契约测试谷店

### 商场或建筑
测试商场

### 楼层
1F

### 地址
测试地址 1 号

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
https://example.com/city-contract

### 来源类型
其他公开来源

### 隐私确认
- [x] 我确认不包含手机号、微信号、OpenID、精确当前位置等隐私信息，且来源为公开链接${extra}`;
}

function makeIssue(body, labels = ['type/new-store', 'source/github']) {
  return {
    number: 950,
    title: '城市契约测试',
    body,
    labels: labels.map((name) => ({ name })),
    html_url: 'https://github.com/shendeguize/arkmap/issues/950',
    user: { login: 'tester' },
    created_at: '2026-12-26T10:00:00Z',
  };
}

test('20 城配置：唯一 id/prefix/name，上海 sh、深圳 sz、苏州 su，边界为宽行政范围', () => {
  assert.equal(CITIES.length, 20);
  const ids = new Set(CITIES.map((c) => c.id));
  const prefixes = new Set(CITIES.map((c) => c.prefix));
  const names = new Set(CITIES.map((c) => c.name));
  assert.equal(ids.size, 20);
  assert.equal(prefixes.size, 20);
  assert.equal(names.size, 20);
  assert.equal(CITY_PREFIX.shanghai, 'sh');
  assert.equal(CITY_PREFIX.shenzhen, 'sz');
  assert.equal(CITY_PREFIX.suzhou, 'su');
  assert.equal(CITY_NAMES.shanghai, '上海');
  assert.equal(Object.keys(CITY_NAMES).length, 20);
  for (const city of CITIES) {
    const b = CITY_BOUNDS[city.id];
    assert.ok(b, `${city.id} 应有边界`);
    assert.ok(b.minLat < b.maxLat && b.minLng < b.maxLng);
    const [west, south, east, north] = city.bounds;
    assert.equal(b.minLng, west);
    assert.equal(b.maxLng, east);
    assert.equal(b.minLat, south);
    assert.equal(b.maxLat, north);
    assert.ok(east - west >= 0.3 && north - south >= 0.3, `${city.id} 边界应为宽范围`);
  }
});

test('城市归一化：中文、带“市”、拼音、前缀；空白与未知不默认为上海', () => {
  assert.equal(normalizeCity('上海'), 'shanghai');
  assert.equal(normalizeCity('上海市'), 'shanghai');
  assert.equal(normalizeCity('Shanghai'), 'shanghai');
  assert.equal(normalizeCity('sh'), 'shanghai');
  assert.equal(normalizeCity('深圳'), 'shenzhen');
  assert.equal(normalizeCity('深圳市'), 'shenzhen');
  assert.equal(normalizeCity('Shenzhen'), 'shenzhen');
  assert.equal(normalizeCity('sz'), 'shenzhen');
  assert.equal(normalizeCity('苏州'), 'suzhou');
  assert.equal(normalizeCity('苏州市'), 'suzhou');
  assert.equal(normalizeCity('SuZhou'), 'suzhou');
  assert.equal(normalizeCity('su'), 'suzhou');
  assert.equal(normalizeCity('西安'), 'xian');
  assert.equal(normalizeCity(''), '');
  assert.equal(normalizeCity('   '), '');
  assert.equal(normalizeCity(null), '');
  assert.equal(normalizeCity('东京'), '');
  assert.equal(normalizeCity('xx'), '');
  // 未知城市在 issue 归一化中保留原值，交由校验拒绝。
  assert.equal(issueNormalizeCity('东京'), '东京');
});

test('Issue 解析：无 city 字段旧正文兼容上海；显式空白/未知不得默认为上海并被校验拒绝', () => {
  const legacy = issueToSubmission(makeIssue(cityBody(undefined)));
  assert.equal(legacy.submission.city, 'shanghai');

  const blank = issueToSubmission(makeIssue(cityBody('_No response_')));
  assert.equal(blank.submission.city, '');
  const blankCheck = validateSubmission(blank.submission, data, { now });
  assert.equal(blankCheck.valid, false, '显式空白城市不得默认为上海');
  assert.ok(blankCheck.errors.some((e) => /暂不支持的城市/.test(e)));

  const unknown = issueToSubmission(makeIssue(cityBody('东京')));
  assert.equal(unknown.submission.city, '东京');
  const unknownCheck = validateSubmission(unknown.submission, data, { now });
  assert.equal(unknownCheck.valid, false);
  assert.ok(unknownCheck.errors.some((e) => /暂不支持的城市/.test(e)));
  const unknownApplied = applySubmissionToData(unknown.submission, data, {
    issue: makeIssue(cityBody('东京')),
    reviewer: 'tester',
    today: '2026-12-26',
    now: '2026-12-26T12:00:00Z',
  });
  assert.equal(unknownApplied.ok, false);

  const shInput = issueToSubmission(makeIssue(cityBody('上海市')));
  assert.equal(shInput.submission.city, 'shanghai');
  const szInput = issueToSubmission(makeIssue(cityBody('深圳')));
  assert.equal(szInput.submission.city, 'shenzhen');
  const suInput = issueToSubmission(makeIssue(cityBody('苏州市')));
  assert.equal(suInput.submission.city, 'suzhou');
});

test('新增门店按城市生成前缀：上海 sh、深圳 sz、苏州 su 且同城坐标校验', () => {
  const cases = [
    { city: 'shanghai', lat: 31.2385, lng: 121.484, prefix: 'store-sh-' },
    { city: 'shenzhen', lat: 22.54, lng: 114.06, prefix: 'store-sz-' },
    { city: 'suzhou', lat: 31.3, lng: 120.6, prefix: 'store-su-' },
  ];
  for (const item of cases) {
    const submission = {
      type: 'new-store',
      city: item.city,
      name: `契约${item.city}谷店`,
      mall: '测试商场',
      floor: '1F',
      address: '测试地址 1 号',
      latitude: item.lat,
      longitude: item.lng,
      arknights_level: 'some',
      product_types: ['official_goods'],
      visited_at: '2026-12-20',
      source_url: 'https://example.com/city-prefix',
      source_type: 'other',
      privacy_ack: true,
    };
    const validation = validateSubmission(submission, data, { now });
    assert.deepEqual(validation.errors, [], `${item.city} 应通过校验`);
    const applied = applySubmissionToData(submission, data, {
      reviewer: 'tester',
      today: '2026-12-26',
      now: '2026-12-26T12:00:00Z',
    });
    assert.equal(applied.ok, true, `${item.city} 应可写入`);
    assert.ok(applied.recordId.startsWith(item.prefix), `${item.city} 前缀应为 ${item.prefix}`);
    const store = applied.changes.find((c) => c.path.startsWith('data/stores/')).content;
    assert.equal(store.city, item.city);
    assert.equal(store.city_name, CITY_NAMES[item.city]);
  }

  // 北京坐标配上海城市应被边界拦截。
  const wrong = {
    type: 'new-store',
    city: 'shanghai',
    name: '错城谷店',
    mall: '测试',
    floor: '1F',
    address: '北京地址',
    latitude: 39.9,
    longitude: 116.4,
    arknights_level: 'some',
    product_types: ['official_goods'],
    visited_at: '2026-12-20',
    source_url: 'https://example.com/wrong-city',
    source_type: 'other',
    privacy_ack: true,
  };
  const wrongCheck = validateSubmission(wrong, data, { now });
  assert.equal(wrongCheck.valid, false);
  assert.ok(wrongCheck.errors.some((e) => /坐标不在所选城市范围内/.test(e)));
  // 直接调用 applySubmissionToData 也必须拒绝跨城坐标，不依赖调用方先校验。
  const wrongApplied = applySubmissionToData(wrong, data, {
    reviewer: 'tester',
    today: '2026-12-26',
    now: '2026-12-26T12:00:00Z',
  });
  assert.equal(wrongApplied.ok, false, '错城坐标不得直接写入数据');
  assert.ok(/坐标不在所选城市范围内/.test(wrongApplied.error));

  // update / move 携带错城坐标同样必须拒绝。
  const wrongMove = {
    ...wrong,
    type: 'move',
    store_id: data.stores.find((s) => s.city === 'shanghai')?.id,
    name: undefined,
  };
  const wrongMoveApplied = applySubmissionToData(wrongMove, data, {
    reviewer: 'tester',
    today: '2026-12-26',
    now: '2026-12-26T12:00:00Z',
  });
  assert.equal(wrongMoveApplied.ok, false, '错城搬迁坐标不得写入数据');

  const wrongUpdate = {
    ...wrong,
    type: 'update',
    store_id: data.stores.find((s) => s.city === 'shanghai')?.id,
    name: undefined,
  };
  const wrongUpdateApplied = applySubmissionToData(wrongUpdate, data, {
    reviewer: 'tester',
    today: '2026-12-26',
    now: '2026-12-26T12:00:00Z',
  });
  assert.equal(wrongUpdateApplied.ok, false, '错城修正坐标不得写入数据');
});

test('合成三城回归：apply 拒绝错城坐标、分区校验互不串城，且与门店排序无关', () => {
  const mkStore = (id, city, cityName, lat, lng) => ({
    id,
    name: `合成${cityName}店`,
    city,
    city_name: cityName,
    mall: '合成商场',
    floor: '1F',
    address: `${cityName}合成路 1 号`,
    latitude: lat,
    longitude: lng,
    coordinate_system: 'GCJ-02',
    coordinate_precision: 'mall',
    status: 'open',
    arknights_level: 'some',
    product_types: ['official_goods'],
    verification: 'reviewed',
    last_verified_at: '2026-12-26',
    updated_at: '2026-12-26T00:00:00Z',
    sources: [
      {
        type: 'web_note',
        title: `合成来源 ${id}`,
        url: `https://example.com/synthetic/${id}`,
        accessed_at: '2026-12-26',
      },
    ],
  });
  const synthetic = {
    stores: [
      mkStore('store-sh-901', 'shanghai', '上海', 31.25, 121.45),
      mkStore('store-bj-901', 'beijing', '北京', 39.9042, 116.4074),
      mkStore('store-sz-901', 'shenzhen', '深圳', 22.5431, 114.0579),
    ],
    observations: [],
    boxes: [],
  };
  const cityCoords = {
    shanghai: [31.25, 121.45],
    beijing: [39.9042, 116.4074],
    shenzhen: [22.5431, 114.0579],
  };
  const baseSubmission = {
    type: 'new-store',
    mall: '合成商场',
    floor: '1F',
    address: '合成路 1 号',
    arknights_level: 'some',
    product_types: ['official_goods'],
    visited_at: '2026-12-20',
    source_url: 'https://example.com/synthetic/new',
    source_type: 'other',
    privacy_ack: true,
  };
  for (const [city, [lat, lng]] of Object.entries(cityCoords)) {
    const okSub = { ...baseSubmission, city, name: `合成新增${city}`, latitude: lat, longitude: lng };
    const okApplied = applySubmissionToData(okSub, synthetic, {
      reviewer: 'tester',
      today: '2026-12-26',
      now: '2026-12-26T12:00:00Z',
    });
    assert.equal(okApplied.ok, true, `${city} 同城坐标应可写入`);
    for (const [otherCity, [otherLat, otherLng]] of Object.entries(cityCoords)) {
      if (otherCity === city) continue;
      const wrongSub = {
        ...baseSubmission,
        city,
        name: `合成错城${city}-${otherCity}`,
        latitude: otherLat,
        longitude: otherLng,
      };
      assert.equal(
        applySubmissionToData(wrongSub, synthetic, {
          reviewer: 'tester',
          today: '2026-12-26',
          now: '2026-12-26T12:00:00Z',
        }).ok,
        false,
        `${otherCity} 坐标配 ${city} 城市应被直接拒绝`
      );
    }
  }

  // 上海分区只含上海门店与关联快照，不混入北京/深圳。
  const shanghai = partitionDataByCity(synthetic, 'shanghai');
  assert.deepEqual(shanghai.stores.map((s) => s.id), ['store-sh-901']);
  assert.ok(shanghai.stores.every((s) => s.city === 'shanghai'));
  const snapshotResult = validateData(shanghai, { now: new Date('2026-12-26T12:00:00Z') });
  assert.deepEqual(snapshotResult.errors, []);

  // 城市数据顺序变化不影响校验结果。
  const forward = validateData(structuredClone(synthetic), { now: new Date('2026-12-26T12:00:00Z') });
  const reversedData = structuredClone(synthetic);
  reversedData.stores.reverse();
  const reversed = validateData(reversedData, { now: new Date('2026-12-26T12:00:00Z') });
  assert.deepEqual(reversed.errors, forward.errors);
});

test('门店绑定不可跨城：store_id 指向其他城市门店被拒绝且不入库', () => {
  const base = {
    type: 'update',
    city: 'shenzhen',
    store_id: 'store-sh-001',
    floor: '2F',
    visited_at: '2026-12-20',
    source_url: 'https://example.com/cross-city',
    source_type: 'web_note',
    privacy_ack: true,
  };
  const validation = validateSubmission(base, data, { now });
  assert.equal(validation.valid, false);
  assert.equal(validation.matchedStore, null);
  assert.ok(validation.errors.some((e) => /不能跨城绑定/.test(e)));
  const labels = computeIssueLabels(base, validation, ['type/update', 'city/shanghai']);
  assert.ok(!labels.add.includes('status/ready'));
  assert.ok(labels.add.includes('city/other'));
  assert.ok(labels.remove.includes('city/shanghai'));
  const applied = applySubmissionToData(base, data, {
    reviewer: 'tester',
    today: '2026-12-26',
    now: '2026-12-26T12:00:00Z',
  });
  assert.equal(applied.ok, false, '跨城绑定不得写入数据');

  // 按名称绑定也只匹配同城门店，不会命中上海同名店。
  const byName = validateSubmission(
    { ...base, store_id: undefined, name: '广博潮玩（静安大悦城店）' },
    data,
    { now }
  );
  assert.equal(byName.valid, false);
  assert.equal(byName.matchedStore, null);
});

test('未核坐标与敏感字段不得发布', () => {
  const noCoord = {
    type: 'new-store',
    city: 'shanghai',
    name: '未核坐标谷店',
    mall: '测试商场',
    floor: '1F',
    address: '上海市黄浦区测试路 9 号',
    arknights_level: 'some',
    product_types: ['official_goods'],
    visited_at: '2026-12-20',
    source_url: 'https://example.com/no-coord',
    source_type: 'other',
    privacy_ack: true,
  };
  const noCoordCheck = validateSubmission(noCoord, data, { now });
  assert.equal(noCoordCheck.valid, false);
  assert.ok(noCoordCheck.errors.some((e) => /latitude|longitude/.test(e)));
  const noCoordApplied = applySubmissionToData(noCoord, data, {
    reviewer: 'tester',
    today: '2026-12-26',
    now: '2026-12-26T12:00:00Z',
  });
  assert.equal(noCoordApplied.ok, false);

  const sensitive = {
    ...noCoord,
    name: '敏感字段谷店',
    latitude: 31.2385,
    longitude: 121.484,
    notes: '店长手机号 13800138000',
  };
  const sensitiveCheck = validateSubmission(sensitive, data, { now });
  assert.equal(sensitiveCheck.valid, false);
  assert.ok(sensitiveCheck.errors.some((e) => /隐私/.test(e)));
  const sensitiveApplied = applySubmissionToData(sensitive, data, {
    reviewer: 'tester',
    today: '2026-12-26',
    now: '2026-12-26T12:00:00Z',
  });
  assert.equal(sensitiveApplied.ok, false, '敏感字段不得发布');
});

test('标签兼容：仅使用已有 city/shanghai 与 city/other，不产生新城市标签', () => {
  assert.equal(cityLabelFor('shanghai'), 'city/shanghai');
  assert.equal(cityLabelFor('beijing'), 'city/other');
  assert.equal(cityLabelFor('shenzhen'), 'city/other');
  assert.equal(cityLabelFor(''), 'city/other');

  const submission = {
    type: 'observation',
    city: 'beijing',
    store_id: 'store-sh-001',
    product_types: ['pass'],
    visited_at: '2026-12-20',
    source_url: 'https://example.com/labels',
    source_type: 'web_note',
    privacy_ack: true,
  };
  const validation = validateSubmission(submission, data, { now });
  const labels = computeIssueLabels(submission, validation, ['city/shanghai']);
  for (const name of labels.add) {
    assert.ok(
      name === 'city/other' || !name.startsWith('city/'),
      `不得添加未同步的城市标签: ${name}`
    );
  }
  assert.ok(labels.add.includes('city/other'));
  assert.ok(labels.remove.includes('city/shanghai'));
});

test('权威城市配置缺失或非法时明确失败，不内置第二套城市数据', () => {
  const emptyRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'arkmap-city-missing-'));
  try {
    assert.throws(
      () => loadCityContract(emptyRoot),
      /缺少权威城市配置 data\/cities\.json/,
      '缺失 data/cities.json 应明确报错而非回退内置列表'
    );
    fs.mkdirSync(path.join(emptyRoot, 'data'), { recursive: true });
    fs.writeFileSync(path.join(emptyRoot, 'data/cities.json'), '{"bad":true}\n');
    assert.throws(
      () => loadCityContract(emptyRoot),
      /data\/cities\.json 非法/,
      '非法城市配置应明确报错'
    );
  } finally {
    fs.rmSync(emptyRoot, { recursive: true, force: true });
  }
});
