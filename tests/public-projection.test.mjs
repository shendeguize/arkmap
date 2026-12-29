import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import {
  rewriteNoteText,
  rewriteSourceNote,
  rewriteSourceTitle,
  rewriteSource,
  rewriteSources,
  rewriteObservationPublic,
  rewriteBoxPublic,
  rewriteStorePublic,
} from '../scripts/lib/public-projection.mjs';
import {
  DATA_DIR,
  HUB_FILES,
  buildStagedSite,
  writeStagedSite,
  verifyStagedSite,
} from '../scripts/pages-data.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const HUB_SOURCE = path.join(ROOT, 'review');

// 最终用户可见输出不得出现的审核/投稿流程术语（源数据可保留）。
const BANNED = /Issue\s*#\d+|GitHub\s*Issue\s*Form|审核人|payload\s*[0-9a-f]{6,}|@auto-review|@reviewer|自愿确认|不冒充亲访|非实地核实|非本人实访|坐标依据|探访日期字段含义|坐标先定位|回查线索/;

function assertNoBanned(text, label) {
  assert.equal(typeof text, 'string', label);
  assert.doesNotMatch(text, BANNED, `${label} 泄漏审核/内部术语：${text}`);
}

function sha256(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const content = JSON.stringify(value, null, 2) + '\n';
  fs.writeFileSync(file, content);
  return sha256(Buffer.from(content));
}

function rawStoreDetail() {
  return {
    id: 'store-sh-099',
    name: '示例门店（测试商场店）',
    city: 'shanghai',
    city_name: '上海',
    mall: '测试商场',
    floor: '2F',
    address: '上海市黄浦区测试路 1 号',
    latitude: 31.2304,
    longitude: 121.4737,
    coordinate_system: 'GCJ-02',
    coordinate_precision: 'mall',
    status: 'open',
    arknights_level: 'some',
    product_types: ['pass'],
    verification: 'reviewed',
    last_verified_at: '2026-12-29',
    updated_at: '2026-12-29T06:00:00Z',
    sources: [
      {
        type: 'official_account',
        title: 'Issue #99: [新增门店] 示例门店（测试商场店）',
        url: 'https://github.com/example/example/issues/99',
        author: 'reviewer',
        published_at: '2026-12-29',
        accessed_at: '2026-12-29',
        note: 'GitHub Issue Form 投稿；审核人 @reviewer；payload deadbeefcafe',
      },
      {
        type: 'official_account',
        title: '测试商场公告：示例门店通行证上新',
        url: 'https://example.com/notice',
        author: '测试商场（公开公告）',
        published_at: '2026-12-14',
        accessed_at: '2026-12-28',
        note: '公开上新记录明确2026-12-14当日有通行证54.0现货，仅指当日，非实地核实，不代表当前库存。',
      },
    ],
    review: {
      source_issue: 99,
      reviewed_by: 'reviewer',
      approved_payload_hash: 'deadbeefcafebabe',
      published_version: null,
      published_at: '2026-12-29T06:00:00Z',
    },
    notes:
      '按公开资料整理，非实地核实，不冒充亲访，不代表当前库存。\n' +
      '探访日期字段含义：仅填主要公开来源页面显示日期 12-13（上海；按页面相对日期与笔记编号前缀核对为 2026-12-13，非到店日期）。\n' +
      '主要来源（官方门店账号）：页面编辑于 12-13 的笔记 https://www.xiaohongshu.com/explore/6b1e611b0000000025039ec8 称 54.0 通行证到店上新（即日起），带 #明日方舟 #通行证；仅历史公告，非当前现货。\n' +
      '坐标依据：复用同商场已公开坐标 31.2304,121.4737（GCJ-02，mall）；未单独取得门店级坐标。\n' +
      '本条不填盒号；54.0 仅为历史公告提及，不作当前库存或目击入库依据。\n' +
      '由 Issue #99 投稿并由 @reviewer 自愿确认；建议后续补充第二独立来源。',
    observations: [
      {
        id: 'obs-sh-099',
        store_id: 'store-sh-099',
        box_ids: ['box-pass-99'],
        product_types: ['pass'],
        observed_at: '2026-12-14',
        source_type: 'official_account',
        source_title: 'Issue #7: [目击记录] 示例门店（测试商场店）',
        source_url: 'https://www.xiaohongshu.com/explore/6af02e19000000001a02599b',
        source_author: 'reviewer',
        verification: 'reviewed',
        freshness: 'confirm-before-visit',
        updated_at: '2026-12-29T06:00:00Z',
        notes: '门店于 2026 年 12 月 14 日公布 54.0 到货消息。仅供回顾，出发前请向店家确认。\n由 Issue #7 投稿并由 @auto-review 自愿确认。',
      },
    ],
    boxes: [
      {
        id: 'box-pass-99',
        series: '通行认证',
        box_no: '54.0',
        name: '明日方舟 盲盒亚克力挂件-通行认证54.0',
        product_type: 'pass',
        status: 'on_sale',
        updated_at: '2026-12-27T23:35:00Z',
        notes: 'S18 2026-11-05 视频提到54.0再贩。',
        operators_note: 'S3 干员说明保留。',
        sources: [
          {
            type: 'official_account',
            title: 'Issue #3: [信息修正] 示例门店（测试商场店）',
            url: 'https://github.com/example/example/issues/3',
            author: 'reviewer',
            accessed_at: '2026-12-28',
            note: 'GitHub Issue Form 投稿；审核人 @reviewer；payload cafe12345678',
          },
        ],
      },
    ],
  };
}

function makePagesFixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'arkmap-public-projection-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const source = path.join(dir, 'dist');
  const hub = path.join(dir, 'review');
  const out = path.join(dir, 'site');
  const detail = rawStoreDetail();
  const version = '2026.12.29-test0001';
  const generatedAt = '2026-12-29T06:00:00Z';

  const cityPkg = {
    city: 'shanghai',
    city_name: '上海',
    version,
    generated_at: generatedAt,
    updated_at: '2026-12-29T06:00:00Z',
    store_count: 1,
    observation_count: 1,
    stores: [
      {
        id: detail.id,
        name: detail.name,
        city: detail.city,
        city_name: detail.city_name,
        mall: detail.mall,
        floor: detail.floor,
        address: detail.address,
        latitude: detail.latitude,
        longitude: detail.longitude,
        coordinate_precision: detail.coordinate_precision,
        status: detail.status,
        arknights_level: detail.arknights_level,
        product_types: detail.product_types,
        verification: detail.verification,
        last_verified_at: detail.last_verified_at,
        updated_at: detail.updated_at,
        source_count: detail.sources.length,
        observation_count: 1,
        box_ids: ['box-pass-99'],
      },
    ],
    observations: detail.observations.map((o) => ({ ...o })),
  };
  const catalog = {
    version,
    generated_at: generatedAt,
    boxes: detail.boxes.map((b) => ({ ...b })),
  };
  const citySha = writeJson(path.join(source, 'cities/shanghai.json'), cityPkg);
  const catalogSha = writeJson(path.join(source, 'catalog/boxes.json'), catalog);
  writeJson(path.join(source, 'stores/store-sh-099.json'), detail);
  const manifest = {
    version,
    generated_at: generatedAt,
    counts: { stores: 1, visible_stores: 1, observations: 1, boxes: 1, cities: 1 },
    cities: {
      shanghai: {
        name: '上海',
        file: 'cities/shanghai.json',
        sha256: citySha,
        size: fs.statSync(path.join(source, 'cities/shanghai.json')).size,
        store_count: 1,
        updated_at: '2026-12-29T06:00:00Z',
        version,
      },
    },
    catalog: { file: 'catalog/boxes.json', sha256: catalogSha, box_count: 1 },
  };
  writeJson(path.join(source, 'manifest.json'), manifest);

  for (const rel of HUB_FILES) {
    fs.mkdirSync(path.dirname(path.join(hub, rel)), { recursive: true });
    fs.copyFileSync(path.join(HUB_SOURCE, rel), path.join(hub, rel));
  }
  return { dir, source, hub, out, detail };
}

test('public-projection：来源标题仅改写 Issue 前缀，正常标题保持不变', () => {
  assert.equal(rewriteSourceTitle('Issue #9: [新增门店] AKIBA GO（百联ZX造趣场店）'), '新增门店：AKIBA GO（百联ZX造趣场店）');
  assert.equal(rewriteSourceTitle('Issue #7: [目击记录] 树枝谷岛（华盛小亭店）'), '目击记录：树枝谷岛（华盛小亭店）');
  assert.equal(rewriteSourceTitle('Issue #12: [闭店反馈] 某店'), '闭店反馈：某店');
  assert.equal(rewriteSourceTitle('Issue #4: 普通标题'), '普通标题');
  assert.equal(rewriteSourceTitle('测试商场公告：示例门店通行证上新'), '测试商场公告：示例门店通行证上新');
  assert.equal(rewriteSourceTitle('玩家公开笔记：确认 AKIBA GO 与通行证'), '玩家公开笔记：确认 AKIBA GO 与通行证');
});

test('public-projection：来源备注清理审核术语，保留正常来源摘要与 URL/日期', () => {
  assert.equal(rewriteSourceNote('GitHub Issue Form 投稿；审核人 @reviewer；payload deadbeefcafe'), '');
  assert.equal(rewriteSourceNote('非实地核实。'), '');
  assertNoBanned(rewriteSourceNote('非实地核实。'), 'source-note-short');
  const cleaned = rewriteSourceNote('公开上新记录明确2026-12-14当日有通行证54.0现货；仅指当日，非实地核实，不代表当前库存。');
  assert.equal(cleaned, '公开上新记录明确2026-12-14当日有通行证54.0现货；仅指当日，未经实地核实，不代表当前库存。');
  assertNoBanned(cleaned, 'source-note-cleaned');
  const normal = '公开公告：2026-12-14 当日通行证 54.0 现货，仅指当日。';
  assert.equal(rewriteSourceNote(normal), normal);
  const withUrl = rewriteSourceNote('来源 https://www.xiaohongshu.com/explore/6b1f6bbf000000000e000890 显示 2026-12-14 现货，非本人实访。');
  assert.match(withUrl, /2026-12-14/);
  assert.match(withUrl, /https:\/\/www\.xiaohongshu\.com\/explore\/6b1f6bbf000000000e000890/);
  assert.match(withUrl, /未经实地核实/);
  assertNoBanned(withUrl, 'source-note-url');
});

test('public-projection：门店说明去除审核/坐标口径句，保留日期、盒号、链接与风险提示', () => {
  const out = rewriteNoteText(rawStoreDetail().notes);
  assertNoBanned(out, 'note');
  assert.match(out, /未经实地核实/);
  assert.match(out, /不代表当前库存/);
  assert.match(out, /不代表到店日期/);
  assert.match(out, /2026-12-13/);
  assert.match(out, /54\.0/);
  assert.match(out, /https:\/\/www\.xiaohongshu\.com\/explore\/6b1e611b0000000025039ec8/);
  assert.doesNotMatch(out, /本条不填盒号/);
  assert.doesNotMatch(out, /建议后续补充第二独立来源/);
  const generic = rewriteNoteText('探访日期字段含义：仅填主要公开来源页面显示日期 12-13（非到店日期）。\n事实保留。');
  assert.match(generic, /所列日期为公开来源日期（2026-12-13）|所列日期为公开来源日期/);
  assert.match(generic, /事实保留/);
  assertNoBanned(generic, 'note-generic-date');
});

test('public-projection：来源去重与对象字段保留，review 元数据仅从公开副本移除', () => {
  const raw = rawStoreDetail();
  const projected = rewriteStorePublic(raw);
  assert.equal(projected.review, undefined);
  assert.equal(projected.reviewed_by, undefined);
  assert.equal(projected.source_issue, undefined);
  assert.equal(projected.approved_payload_hash, undefined);
  assert.equal(projected.published_version, undefined);
  assert.equal(raw.review.source_issue, 99, '原始对象不被就地修改');
  assert.equal(projected.sources[0].url, 'https://github.com/example/example/issues/99');
  assert.equal(projected.sources[0].author, '用户投稿');
  assert.equal(projected.sources[0].accessed_at, '2026-12-29');
  assert.equal(projected.sources[0].title, '新增门店：示例门店（测试商场店）');
  assert.equal(projected.sources[0].note, undefined);
  assert.equal(projected.sources[1].title, '测试商场公告：示例门店通行证上新');
  assert.equal(projected.sources[1].author, '测试商场（公开公告）');
  assert.equal(projected.sources[1].published_at, '2026-12-14');
  assert.match(projected.sources[1].note, /不代表当前库存/);
  assertNoBanned(projected.notes, 'store-projected-notes');
  for (const [i, src] of projected.sources.entries()) {
    assertNoBanned(String(src.title || ''), `store-projected-source-${i}-title`);
    assertNoBanned(String(src.note || ''), `store-projected-source-${i}-note`);
  }
});

test('public-projection：目击与盒号公开副本清理审核句、内部来源编号并保留事实', () => {
  const raw = rawStoreDetail();
  const obs = rewriteObservationPublic(raw.observations[0]);
  assert.equal(obs.source_title, '目击记录：示例门店（测试商场店）');
  assert.equal(obs.source_author, '用户投稿');
  assert.match(obs.notes, /2026 年 12 月 14 日公布 54\.0 到货消息/);
  assert.match(obs.notes, /仅供回顾/);
  assert.doesNotMatch(obs.notes, /Issue #7|@auto-review|自愿确认/);
  assert.equal(obs.source_url, 'https://www.xiaohongshu.com/explore/6af02e19000000001a02599b');
  assert.equal(obs.observed_at, '2026-12-14');
  assertNoBanned(JSON.stringify(obs), 'obs-projected');

  const box = rewriteBoxPublic(raw.boxes[0]);
  assert.equal(box.notes, '2026-11-05 视频提到54.0再贩。');
  assert.equal(box.operators_note, '干员说明保留。');
  assert.equal(box.sources[0].title, '信息修正：示例门店（测试商场店）');
  assert.equal(box.sources[0].note, undefined);
  assertNoBanned(JSON.stringify(box), 'box-projected');
  assert.equal(raw.boxes[0].notes, 'S18 2026-11-05 视频提到54.0再贩。', '原始对象不被就地修改');
});

test('public-projection：Pages 导出路径（writeStagedSite）清洗旧线上形状并保留正常来源', (t) => {
  const { source, hub, out } = makePagesFixture(t);
  // 源 dist 仍是旧线上形状：确认夹具本身包含审核术语。
  const rawDetail = JSON.parse(fs.readFileSync(path.join(source, 'stores/store-sh-099.json'), 'utf8'));
  assert.match(rawDetail.sources[0].note, /审核人 @reviewer/);
  assert.match(rawDetail.observations[0].notes, /@auto-review/);

  const built = buildStagedSite({ source, hub });
  const store = JSON.parse(built.files.get(`${DATA_DIR}/stores/store-sh-099.json`).toString('utf8'));
  assert.equal(store.review, undefined);
  assert.equal(store.sources[0].title, '新增门店：示例门店（测试商场店）');
  assert.equal(store.sources[0].url, 'https://github.com/example/example/issues/99');
  assert.equal(store.sources[0].author, '用户投稿');
  assert.equal(store.sources[0].published_at, '2026-12-29');
  assert.equal(store.sources[0].note, undefined);
  assert.equal(store.sources[1].title, '测试商场公告：示例门店通行证上新');
  assert.equal(store.sources[1].author, '测试商场（公开公告）');
  assert.match(store.sources[1].note, /2026-12-14/);
  assert.match(store.sources[1].note, /未经实地核实/);
  assertNoBanned(store.notes, 'pages-store-notes');
  assert.match(store.notes, /不代表当前库存/);
  assert.match(store.notes, /54\.0/);
  assert.match(store.notes, /https:\/\/www\.xiaohongshu\.com\/explore\/6b1e611b0000000025039ec8/);
  assertNoBanned(JSON.stringify(store), 'pages-store');

  const city = JSON.parse(built.files.get(`${DATA_DIR}/cities/shanghai.json`).toString('utf8'));
  const cityObs = city.observations.find((o) => o.id === 'obs-sh-099');
  assert.ok(cityObs);
  assert.equal(cityObs.source_title, '目击记录：示例门店（测试商场店）');
  assert.equal(cityObs.source_author, '用户投稿');
  assert.match(cityObs.notes, /仅供回顾/);
  assert.doesNotMatch(cityObs.notes, /Issue #7|@auto-review|自愿确认/);
  assert.equal(cityObs.observed_at, '2026-12-14');
  assertNoBanned(JSON.stringify(cityObs), 'pages-city-obs');

  const catalog = JSON.parse(built.files.get(`${DATA_DIR}/catalog/boxes.json`).toString('utf8'));
  const box = catalog.boxes.find((b) => b.id === 'box-pass-99');
  assert.equal(box.notes, '2026-11-05 视频提到54.0再贩。');
  assert.equal(box.sources[0].title, '信息修正：示例门店（测试商场店）');
  assert.equal(box.sources[0].note, undefined);
  assertNoBanned(JSON.stringify(box), 'pages-box');

  const written = writeStagedSite({ source, hub, out });
  assert.equal(written.version, built.manifest.version);
  assert.equal(written.stores, 1);
  assert.equal(written.boxes, 1);
  const verified = verifyStagedSite(out);
  assert.equal(verified.stores, 1);
  const onDisk = JSON.parse(fs.readFileSync(path.join(out, 'map-data/stores/store-sh-099.json'), 'utf8'));
  assertNoBanned(JSON.stringify(onDisk), 'pages-disk-store');
});
