import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  analyzeBatch,
  analyzeLead,
  buildPlan,
  buildRecheckQueue,
  dedupeQueries,
  loadKeywordConfig,
  loadPublishedSources,
  loadStoreReferencedSources,
  loadStores,
  normalizeQuery,
  normalizeSourceKey,
  normalizeSourceUrl,
  resolvePlace,
} from '../scripts/research/xhs-keywords.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SCRIPT = path.join(ROOT, 'scripts/research/xhs-keywords.mjs');
const CONFIG = loadKeywordConfig();
const STORES = loadStores(ROOT);

function lead(text, overrides = {}) {
  return { kind: 'player', observed_at: '2026-12-20', text, ...overrides };
}

function runCli(args) {
  return execFileSync(process.execPath, [SCRIPT, ...args], { cwd: ROOT, encoding: 'utf8' });
}

test('计划：按商圈/门店/盒号生成有限、有序、去重查询，脱敏仅用店铺机构名与合成样例', () => {
  const plan = buildPlan({ config: CONFIG, stores: STORES, district: '人广', max: 12 });
  assert.equal(plan.scope, '上海');
  assert.equal(plan.lane, 'xhs-manual');
  assert.equal(plan.queries.length, 12);
  assert.deepEqual(plan.queries.map((q) => q.order), Array.from({ length: 12 }, (_, i) => i + 1));
  assert.ok(plan.queries[0].query.includes('人广'));
  assert.ok(plan.queries.some((q) => q.query.includes('线下 哪家')));
  const keys = plan.queries.map((q) => normalizeQuery(q.query));
  assert.equal(new Set(keys).size, keys.length);
  // 查询里不得出现 URL 或用户标识。
  for (const item of plan.queries) {
    assert.ok(!/https?:\/\/|@[A-Za-z0-9_]/.test(item.query));
    assert.ok(item.reason.length > 0);
  }

  const storePlan = buildPlan({ config: CONFIG, stores: STORES, store: 'AKIBA GO（百联ZX创趣场B1店）', max: 6 });
  assert.ok(storePlan.queries.some((q) => q.dimension === 'store' && q.store_id === 'store-sh-051'));
  assert.ok(storePlan.queries.some((q) => q.query.includes('AKIBA GO') && q.query.includes('通行认证')));

  const boxPlan = buildPlan({ config: CONFIG, stores: STORES, box: '54.0', max: 10 });
  assert.ok(boxPlan.queries.every((q) => q.dimension === 'box'));
  assert.ok(boxPlan.queries.some((q) => q.query.includes('54.0') && q.query.includes('上海')));
  assert.ok(boxPlan.queries.some((q) => q.reason.includes('公开目录')));

  // 去重与有限性：相同查询只保留一次，数量不超过 max。
  const deduped = dedupeQueries([
    { query: '人广 明日方舟 通行认证 到货' },
    { query: ' 人广  明日方舟 通行认证 到货 ' },
    { query: '人广 明日方舟 通行认证 补货' },
  ]);
  assert.equal(deduped.length, 2);
  const small = buildPlan({ config: CONFIG, stores: STORES, district: '五角场', max: 3 });
  assert.equal(small.queries.length, 3);
});

test('计划：商圈与门店/商场区分，不混用百联ZX与造趣场、迪美与迪美M³、华盛小亭，提示错写玉间星间', () => {
  const plan = buildPlan({ config: CONFIG, stores: STORES, district: '人广', max: 80 }).queries;
  const queries = plan.map((q) => q.query).join('\n');
  assert.ok(queries.includes('百联ZX创趣场'));
  assert.ok(queries.includes('华盛'));
  assert.ok(queries.includes('49.0'));
  assert.ok(queries.includes('怪奇梦魇'));
  assert.ok(!queries.includes('造趣场'));

  const dimeiM3 = resolvePlace(CONFIG, '迪美M³ 118广场');
  assert.deepEqual(dimeiM3.map((h) => h.place.id), ['dimei-m3']);
  const dimeiAlone = resolvePlace(CONFIG, '人广 迪美');
  assert.ok(dimeiAlone.some((h) => h.place.id === 'dimei'));
  assert.equal(dimeiAlone.find((h) => h.place.id === 'dimei').place.ambiguous, true);

  const zaoqu = resolvePlace(CONFIG, '五角场造趣场');
  assert.ok(zaoqu.some((h) => h.place.id === 'wujiaochang-zaoqu'));
  assert.ok(!zaoqu.some((h) => h.place.id === 'bailian-zx'));

  const result = analyzeLead(lead('上海 明日方舟 迪美 52.0 到货，玉间星间 旁边', { observed_at: '2026-12-20' }), {
    config: CONFIG,
    stores: STORES,
  });
  assert.equal(result.decision, 'verify');
  assert.ok(result.reasons.includes('place_ambiguous_dimei'));
  assert.ok(result.reasons.includes('typo_hint_manual_only'));
  assert.deepEqual(result.evidence.typo_hints.map((h) => h.suggest), ['玉见星间']);
  assert.ok(!result.summary.includes('玉见星间'));
});

test('分流：方舟语境（舟/舟游/舟谷/通行认证/舟通行证）命中候选或核查，单独“舟”无上下文不误判', () => {
  const blockText =
    '上海 人广 华盛小亭吃谷指南：舟批 上海线下抽 沪上通行证 保配池 混池 剩饭 上新 铺货 补货 到店 盲抽 实抽 战果 余量 新盒 开盒 49期 49.0 49盒';
  const blocked = analyzeLead(lead(blockText), { config: CONFIG, stores: STORES });
  assert.equal(blocked.decision, 'verify');
  assert.ok(blocked.reasons.includes('box_not_in_catalog'));
  assert.ok(blocked.evidence.matched_terms.includes('保配池'));
  assert.ok(blocked.evidence.matched_terms.includes('混池'));
  assert.ok(blocked.evidence.matched_terms.includes('剩饭'));
  assert.ok(blocked.evidence.boxes_out_of_catalog.includes('49.0'));

  const weak = analyzeLead(lead('上海 舟 线下 通行证 49期 保配池'), { config: CONFIG, stores: STORES });
  assert.ok(weak.reasons.includes('alias_requires_context'));

  const noCtx = analyzeLead(lead('舟 通行证 到货'), { config: CONFIG, stores: STORES });
  assert.ok(noCtx.decision === 'verify');
  assert.ok(noCtx.reasons.includes('alias_requires_context') || noCtx.reasons.includes('no_store_or_place'));
  // 仅有“上海”的弱别名仍不得当候选
  assert.equal(weak.decision, 'verify');
});

test('分流：门店公告明确方舟商品可候选，无货/售罄与询问、纯线上/拼团/代购/私人摊位/快闪/日期未知/错别字均不转为候选', () => {
  const storeNotice = analyzeLead(
    lead('上海 三月兽（百联ZX创趣场店）公告：明日方舟 通行认证54.0 怪奇梦魇系列 补货，2026-12-20 到店。', {
      kind: 'announcement',
      observed_at: '2026-12-20',
    }),
    { config: CONFIG, stores: STORES }
  );
  assert.equal(storeNotice.decision, 'candidate');
  assert.equal(storeNotice.inventory_claim, 'none');
  assert.ok(storeNotice.evidence.boxes_in_catalog.includes('54.0'));
  assert.ok(storeNotice.evidence.series_terms.includes('怪奇梦魇'));

  const negative = analyzeLead(lead('上海 明日方舟 52.0 无货 售罄 哪家 有货吗'), { config: CONFIG, stores: STORES });
  assert.equal(negative.decision, 'verify');
  assert.ok(negative.reasons.includes('no_stock_or_sold_out_mention'));
  assert.ok(negative.reasons.includes('question_or_asking'));

  const online = analyzeLead(lead('上海 明日方舟 52.0 纯线上 拼团 代购 换卡'), { config: CONFIG, stores: STORES });
  assert.equal(online.decision, 'exclude');
  assert.ok(online.reasons.includes('online_only'));
  assert.ok(online.reasons.includes('group_buy'));
  assert.ok(online.reasons.includes('reseller_or_swap'));

  const stall = analyzeLead(lead('上海 明日方舟 52.0 私人摊位 放生 灭火器旁'), { config: CONFIG, stores: STORES });
  assert.equal(stall.decision, 'verify');
  assert.ok(stall.reasons.includes('private_stall'));
  assert.ok(stall.reasons.includes('unusual_place'));

  const popup = analyzeLead(lead('上海 明日方舟 52.0 快闪'), { config: CONFIG, stores: STORES });
  assert.equal(popup.decision, 'verify');
  assert.ok(popup.reasons.includes('popup_event'));

  const noDate = analyzeLead(lead('上海 明日方舟 52.0 到货', { observed_at: undefined }), { config: CONFIG, stores: STORES });
  assert.equal(noDate.decision, 'verify');
  assert.ok(noDate.reasons.includes('date_unknown'));

  const crossCity = analyzeLead(lead('杭州 明日方舟 52.0 到货', { observed_at: '2026-12-20' }), {
    config: CONFIG,
    stores: STORES,
  });
  assert.equal(crossCity.decision, 'exclude');
  assert.ok(crossCity.reasons.includes('cross_city'));
});

test('多 IP 公告：保留明确方舟段的 54.0，其他 IP 的数字不关联；同来源重复降级为核查', () => {
  const multi = analyzeLead(
    lead(
      'AKIBA GO（百联ZX创趣场B1店）：明日方舟 通行认证54.0 怪奇梦魇系列 到货。原神 新盒 88.0 同步上架，原神 新盒 52.0。',
      { kind: 'announcement', observed_at: '2026-12-20' }
    ),
    { config: CONFIG, stores: STORES }
  );
  assert.equal(multi.decision, 'candidate');
  assert.deepEqual(multi.evidence.box_nos, ['54.0']);
  assert.ok(multi.evidence.boxes_in_catalog.includes('54.0'));
  assert.ok(!multi.evidence.box_nos.includes('88.0'));

  const otherOnly = analyzeLead(
    lead('AKIBA GO 原神 新盒 88.0 同步上架', { kind: 'announcement', observed_at: '2026-12-20' }),
    { config: CONFIG, stores: STORES }
  );
  assert.equal(otherOnly.decision, 'exclude');
  assert.ok(otherOnly.reasons.includes('other_ip_only'));

  const mixed = analyzeLead(
    lead('AKIBA GO 明日方舟 54.0 与原神 88.0 同框', { kind: 'announcement', observed_at: '2026-12-20' }),
    { config: CONFIG, stores: STORES }
  );
  assert.equal(mixed.decision, 'verify');
  assert.ok(mixed.reasons.includes('multi_ip_mixed_segment'));

  const batch = analyzeBatch(
    [
      lead('上海 三月兽（百联ZX创趣场店）明日方舟 通行认证54.0 怪奇梦魇 到货', {
        source_key: 'store-announcement-2026-12-20',
        observed_at: '2026-12-20',
      }),
      lead('上海 三月兽（百联ZX创趣场店）明日方舟 通行认证54.0 怪奇梦魇 到货', {
        source_key: 'store-announcement-2026-12-20',
        observed_at: '2026-12-20',
      }),
    ],
    { config: CONFIG, stores: STORES }
  );
  assert.equal(batch.results[0].decision, 'candidate');
  assert.equal(batch.results[1].decision, 'verify');
  assert.ok(batch.results[1].reasons.includes('same_source_duplicate'));

  const exactBatch = analyzeBatch(
    [
      lead('上海 百联ZX创趣场 AKIBA GO 明日方舟 通行认证54.0 怪奇梦魇 到货', {
        source_key: 'announcement-1',
        observed_at: '2026-12-20',
        kind: 'announcement',
      }),
      lead('上海 百联ZX创趣场 AKIBA GO 明日方舟 通行认证54.0 怪奇梦魇 到货', {
        source_key: 'announcement-1',
        observed_at: '2026-12-20',
        kind: 'announcement',
      }),
    ],
    { config: CONFIG, stores: STORES }
  );
  assert.equal(exactBatch.results[0].decision, 'candidate');
  assert.equal(exactBatch.results[1].decision, 'verify');
  assert.ok(exactBatch.results[1].reasons.includes('same_source_duplicate'));
});

test('脱敏与边界：不输出 URL 参数/用户标识/原文，不写文件不联网，与前序流程隔离', () => {
  const syntheticNoteId = 'example000000000000000000';
  const privacy = analyzeLead(
    lead(
      `AKIBA GO 明日方舟 54.0 到货 https://www.xiaohongshu.com/explore/${syntheticNoteId}?xsec_token=demo&foo=bar @some_user 13800138000`,
      { kind: 'announcement', observed_at: '2026-12-20' }
    ),
    { config: CONFIG, stores: STORES }
  );
  const serialized = JSON.stringify(privacy);
  assert.ok(privacy.reasons.includes('url_or_params_not_accepted'));
  assert.ok(privacy.reasons.includes('tracking_params_not_accepted'));
  assert.ok(privacy.reasons.includes('user_handle_redacted'));
  assert.ok(privacy.reasons.includes('phone_redacted'));
  assert.ok(!serialized.includes(syntheticNoteId));
  assert.ok(!serialized.includes('xsec_token'));
  assert.ok(!serialized.includes('foo=bar'));
  assert.ok(!serialized.includes('@some_user'));
  assert.ok(!serialized.includes('13800138000'));
  assert.ok(!serialized.includes('https://'));

  const script = fs.readFileSync(SCRIPT, 'utf8');
  assert.ok(!/fetch\(|https\.get|http\.get|require\(['"]https|from ['"]node:https/.test(script));
  assert.ok(!/follow\.mjs|source-follow\.mjs|follow-sources\.json/.test(script));
  const configText = fs.readFileSync(path.join(ROOT, 'scripts/research/xhs-keywords.json'), 'utf8');
  assert.ok(!/https?:\/\//.test(configText));
  assert.ok(!/xsec_token=/.test(configText));
  assert.ok(!/example000000000000000000/.test(configText));
  // 测试文件本身也不含可用的真实平台追踪参数值。
  const testText = fs.readFileSync(fileURLToPath(import.meta.url), 'utf8');
  assert.ok(!/xsec_token=[A-Za-z0-9]{8,}/.test(testText));
});

test('复查队列：门店公告（7 天）、商场（14 天）、玩家（7 天）与周期/下一步', () => {
  const queue = buildRecheckQueue({ config: CONFIG, now: '2026-12-29T00:00:00Z' });
  assert.deepEqual(queue.queue.map((q) => q.kind), ['announcement', 'mall', 'player']);
  const byKind = Object.fromEntries(queue.queue.map((q) => [q.kind, q]));
  assert.equal(byKind.announcement.interval_days, 7);
  assert.equal(byKind.mall.interval_days, 14);
  assert.equal(byKind.player.interval_days, 7);
  assert.ok(queue.queue.every((q) => q.due === true && q.next_due_at === '2026-12-29'));
  assert.ok(queue.queue.every((q) => typeof q.action === 'string' && q.action.includes('人工')));
  assert.ok(queue.queue.every((q) => q.action.includes('不推断') || q.action.includes('不复制') || q.action.includes('不代表')));
});

test('CLI：plan/analyze/queue 输出 JSON 与计数，样例分析不输出原文', () => {
  const planOut = JSON.parse(runCli(['plan', '--district', '人广', '--max', '5']));
  assert.equal(planOut.count, 5);
  const analyzeOut = JSON.parse(runCli(['analyze', '--samples']));
  assert.equal(analyzeOut.mode, 'offline');
  assert.equal(analyzeOut.counts.total, 4);
  assert.equal(analyzeOut.counts.candidate + analyzeOut.counts.verify + analyzeOut.counts.exclude, 4);
  const queueOut = JSON.parse(runCli(['queue', '--now', '2026-12-29T00:00:00Z']));
  assert.equal(queueOut.queue.length, 3);

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'xhs-keywords-test-'));
  try {
    const input = path.join(tmp, 'leads.json');
    fs.writeFileSync(
      input,
      JSON.stringify({ leads: [lead('上海 百联ZX创趣场 AKIBA GO 明日方舟 通行认证54.0 怪奇梦魇 到货', { kind: 'announcement' })] })
    );
    const out = JSON.parse(runCli(['analyze', '--input', input, '--kind', 'announcement']));
    assert.equal(out.counts.total, 1);
    assert.equal(out.results[0].decision, 'candidate');
    assert.equal(out.results[0].inventory_claim, 'none');
    assert.ok(!JSON.stringify(out).includes('怪奇梦魇系列 到货'));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('补充边界：预告/二手/单品牌多店/混池保配/错别字/多城均保守待核或排除', () => {
  const preview = analyzeLead(
    lead('上海 百联ZX创趣场 AKIBA GO 明日方舟 通行认证54.0 怪奇梦魇 预告 即将上架', { kind: 'announcement' }),
    { config: CONFIG, stores: STORES }
  );
  assert.equal(preview.decision, 'verify');
  assert.ok(preview.reasons.includes('preorder_or_preview'));

  const secondHand = analyzeLead(
    lead('上海 明日方舟 通行认证54.0 二手 中古 转卖', { kind: 'player' }),
    { config: CONFIG, stores: STORES }
  );
  assert.equal(secondHand.decision, 'verify');
  assert.ok(secondHand.reasons.includes('second_hand_or_resale'));

  const brand = analyzeLead(
    lead('上海 三月兽 明日方舟 通行认证54.0 怪奇梦魇 到货', { kind: 'announcement' }),
    { config: CONFIG, stores: STORES }
  );
  assert.equal(brand.decision, 'verify');
  assert.ok(brand.reasons.includes('brand_multiple_stores'));

  const noPlace = analyzeLead(
    lead('明日方舟 通行认证54.0 怪奇梦魇 补货 到货', { kind: 'announcement' }),
    { config: CONFIG, stores: STORES }
  );
  assert.equal(noPlace.decision, 'verify');
  assert.ok(noPlace.reasons.includes('no_store_or_place'));

  const otherCity = analyzeLead(
    lead('苏州 明日方舟 通行认证54.0 到货', { kind: 'player' }),
    { config: CONFIG, stores: STORES }
  );
  assert.equal(otherCity.decision, 'exclude');
  assert.ok(otherCity.reasons.includes('cross_city'));

  const typoOnly = analyzeLead(
    lead('上海 明日方舟 玉间星间 54.0 到货', { kind: 'player' }),
    { config: CONFIG, stores: STORES }
  );
  assert.equal(typoOnly.decision, 'verify');
  assert.ok(typoOnly.reasons.includes('typo_hint_manual_only'));

  const mixedPool = analyzeLead(
    lead('上海 明日方舟 保配池 混池 54.0 到货', { kind: 'player' }),
    { config: CONFIG, stores: STORES }
  );
  assert.equal(mixedPool.decision, 'verify');
  assert.ok(mixedPool.reasons.includes('no_store_or_place'));
});

test('验收回归：真实商场/路名、五角场不误绑造趣场、盒号52/54与短名、其他 IP 段隔离、问句与未核日期', () => {
  // 南京东路是上海路名，不得把百联ZX公告误判成其他城市。
  const nanjingRoad = analyzeLead(
    lead('南京东路百联ZX创趣场 AKIBA GO 明日方舟 通行认证54.0 怪奇梦魇 到货', {
      kind: 'announcement',
      observed_at: '2026-12-20',
    }),
    { config: CONFIG, stores: STORES }
  );
  assert.equal(nanjingRoad.decision, 'candidate');
  assert.ok(!nanjingRoad.reasons.includes('cross_city'));

  // 五角场商圈通用说法不误绑到造趣场门店。
  const wujiaochangPlan = buildPlan({ config: CONFIG, stores: STORES, district: '五角场', max: 8 });
  assert.ok(wujiaochangPlan.queries.some((q) => q.place_id === 'wujiaochang' && q.anchor === '五角场'));
  assert.ok(!wujiaochangPlan.queries.some((q) => q.place_id === 'wujiaochang-zaoqu'));
  const zaoquOnly = resolvePlace(CONFIG, '五角场造趣场');
  assert.ok(zaoquOnly.some((h) => h.place.id === 'wujiaochang-zaoqu'));
  assert.ok(!zaoquOnly.some((h) => h.place.id === 'bailian-zx'));

  // 52/54 都能生成目录盒号查询；目录外候选项不能标成 in_catalog。
  for (const box of ['52', '54']) {
    const plan = buildPlan({ config: CONFIG, stores: STORES, box, max: 40 });
    assert.ok(plan.queries.some((q) => q.box_no === `${box}.0` && q.in_catalog === true && q.query.includes(`${box}.0`)));
    assert.ok(plan.queries.some((q) => q.box_no === box && q.in_catalog === true && q.query.includes(` ${box} `)));
    const extra = plan.queries.find((q) => q.box_no === '49.0');
    assert.equal(extra.in_catalog, false);
    assert.equal(extra.extra_candidate, true);
    assert.ok(extra.reason.includes('不在当前公开目录'));
  }

  // 实际店名（含短名与分店限定）均可查询；同名多店给出歧义提示而不静默选第一家。
  const storePlan = buildPlan({ config: CONFIG, stores: STORES, store: 'AKIBA GO', max: 1 });
  assert.equal(storePlan.count, 1);
  assert.equal(storePlan.queries[0].store_id, 'store-sh-051');
  // 动态读取迁址后的门店名（不硬编码旧名）：全名与短名都匹配指定门店 store-sh-049。
  const movedAnimate = STORES.find((s) => s.id === 'store-sh-049');
  assert.ok(movedAnimate, 'store-sh-049 应存在');
  const animate = buildPlan({ config: CONFIG, stores: STORES, store: movedAnimate.name, max: 2 });
  assert.equal(animate.queries[0].store_id, 'store-sh-049');
  const animateShort = buildPlan({ config: CONFIG, stores: STORES, store: movedAnimate.name.replace(/（.*?）/g, ''), max: 2 });
  assert.equal(animateShort.queries[0].store_id, 'store-sh-049');
  const animateAll = buildPlan({ config: CONFIG, stores: STORES, store: movedAnimate.name, max: 40 });
  assert.ok(animateAll.queries.some((q) => q.store_id === 'store-sh-049' && q.anchor === movedAnimate.mall));
  // 旧址名称不再静默绑定到现址门店，避免把旧路边引导为当前门店。
  const oldName = buildPlan({ config: CONFIG, stores: STORES, store: 'Animate（大学路店）', max: 2 });
  assert.ok(oldName.queries.every((q) => q.store_id !== 'store-sh-049'));
  const amb = buildPlan({ config: CONFIG, stores: STORES, store: '三月兽', max: 2 });
  assert.equal(amb.queries[0].store_ambiguous, true);
  assert.equal(amb.queries[0].candidate_stores.length, 4);
  assert.ok(amb.queries[0].note.includes('同名'));

  // 明确方舟段的到货不被其他 IP 段的售罄/代购/问句污染；混合段仍转待核。
  const otherSoldOut = analyzeLead(
    lead('AKIBA GO（百联ZX创趣场B1店）明日方舟 54.0 到货。原神 88.0 售罄。', {
      kind: 'announcement',
      observed_at: '2026-12-20',
    }),
    { config: CONFIG, stores: STORES }
  );
  assert.equal(otherSoldOut.decision, 'candidate');
  assert.deepEqual(otherSoldOut.evidence.box_nos, ['54.0']);
  const otherReseller = analyzeLead(
    lead('AKIBA GO（百联ZX创趣场B1店）明日方舟 54.0 到货。原神 支持线下代购。', {
      kind: 'announcement',
      observed_at: '2026-12-20',
    }),
    { config: CONFIG, stores: STORES }
  );
  assert.equal(otherReseller.decision, 'candidate');

  // 方舟段内问号/无货/未核日期仍转待核；概率 1/14 不得被当作日期。
  const asked = analyzeLead(
    lead('AKIBA GO（百联ZX创趣场B1店）明日方舟 54.0 到货？', { kind: 'announcement', observed_at: '2026-12-20' }),
    { config: CONFIG, stores: STORES }
  );
  assert.equal(asked.decision, 'verify');
  assert.ok(asked.reasons.includes('question_or_asking'));
  const ratioOnly = analyzeLead(
    lead('AKIBA GO（百联ZX创趣场B1店）明日方舟 54.0 到货 每款概率1/14', { kind: 'announcement', observed_at: undefined }),
    { config: CONFIG, stores: STORES }
  );
  assert.equal(ratioOnly.decision, 'verify');
  assert.ok(ratioOnly.reasons.includes('date_unknown'));
  const soldOut = analyzeLead(
    lead('上海 明日方舟 54.0 已经售罄', { kind: 'player', observed_at: '2026-12-20' }),
    { config: CONFIG, stores: STORES }
  );
  assert.ok(soldOut.reasons.includes('no_stock_or_sold_out_mention'));

  // 未标 synthetic 的输入不得被报告为合成样例。
  const realBatch = analyzeBatch([lead('上海 百联ZX创趣场 AKIBA GO 明日方舟 通行认证54.0 怪奇梦魇 到货')], {
    config: CONFIG,
    stores: STORES,
  });
  assert.equal(realBatch.synthetic, false);
});

test('分店消歧：明确商圈与其他分店不同不映射旧店，未匹配保留歧义；明确南京东路店仍命中', () => {
  const storesFixture = [
    { id: 'fixture-a', name: '示例店（创趣场店）', mall: '百联ZX创趣场' },
    { id: 'fixture-b', name: '示例店（造趣场店）', mall: '百联ZX造趣场' },
  ];
  const storesOnlyOld = [storesFixture[0]];
  const cfg = {
    places: [
      { id: 'bailian-zx', type: 'mall', canonical: '百联ZX创趣场', aliases: ['百联ZX', '百联ZX创趣场', 'ZX创趣场'], district: 'd1', stores: ['fixture-a'] },
      { id: 'wujiaochang-zaoqu', type: 'mall', canonical: '五角场造趣场', aliases: ['造趣场', '五角场造趣场', '百联ZX造趣场'], district: 'd2', stores: [] },
      { id: 'wujiaochang', type: 'district', canonical: '五角场', aliases: ['五角场', '五角场万达'], malls: ['五角场万达广场', '造趣场'] },
    ],
    context: { arknights: ['明日方舟'], otherIp: [], nonMerch: [], weakTerms: ['通行证'] },
    terms: [{ id: 'product', terms: ['到货'] }],
    boxes: { nos: ['54.0'], extra: [] },
    intents: { negative: [], ask: [], crossCity: [] },
  };
  const lead = (text) => ({ kind: 'player', observed_at: '2026-12-20', text });

  // 点出另一商圈/商场（该商场暂无已入库分店）：不得映射到旧的同名分店。
  const otherBranch = analyzeLead(lead('五角场 百联ZX造趣场 示例店 明日方舟 54.0 到货'), { config: cfg, stores: storesOnlyOld });
  assert.equal(otherBranch.decision, 'verify');
  assert.deepEqual(otherBranch.evidence.stores, []);
  assert.ok(otherBranch.reasons.includes('store_branch_unresolved'));
  assert.ok(!otherBranch.reasons.includes('place_conflict_bailianzx_vs_zaoqu'));
  assert.ok(otherBranch.evidence.places.includes('五角场造趣场'));

  // 两店均已在库时，明确写商场可消歧到对应分店。
  const newBranch = analyzeLead(lead('五角场 百联ZX造趣场 示例店 明日方舟 54.0 到货'), {
    config: cfg,
    stores: [...storesFixture],
  });
  assert.deepEqual(newBranch.evidence.stores.map((s) => s.id), ['fixture-b']);
  assert.ok(!newBranch.reasons.includes('store_branch_unresolved'));

  // 明确写出旧店全名：仍准确命中旧店。
  const oldBranch = analyzeLead(lead('百联ZX创趣场 示例店（创趣场店） 明日方舟 54.0 到货'), { config: cfg, stores: storesOnlyOld });
  assert.deepEqual(oldBranch.evidence.stores.map((s) => s.id), ['fixture-a']);

  // 真正把两处混提：保留冲突待核。
  const conflict = analyzeLead(lead('百联ZX创趣场 百联ZX造趣场 明日方舟 54.0 到货'), { config: cfg, stores: storesFixture });
  assert.equal(conflict.decision, 'verify');
  assert.ok(conflict.reasons.includes('place_conflict_bailianzx_vs_zaoqu'));

  // 同名多店且无任何地点线索：保留多店并标歧义。
  const ambiguous = analyzeLead(lead('示例店 明日方舟 54.0 到货'), { config: cfg, stores: storesFixture });
  assert.equal(ambiguous.evidence.stores.length, 2);
  assert.ok(ambiguous.reasons.includes('store_ambiguous') || ambiguous.reasons.includes('brand_multiple_stores'));
});

test('造趣场子串：单独“百联ZX造趣场”不误触冲突，真正混提创趣场与造趣场仍待核', () => {
  const zaoqu = analyzeLead(lead('五角场 百联ZX造趣场 明日方舟 通行证 54.0 到货'), {
    config: CONFIG,
    stores: STORES,
  });
  assert.ok(!zaoqu.reasons.includes('place_conflict_bailianzx_vs_zaoqu'));
  assert.ok(zaoqu.evidence.places.includes('五角场造趣场'));
  assert.ok(!zaoqu.evidence.places.includes('百联ZX创趣场'));

  const conflict = analyzeLead(lead('百联ZX创趣场 百联ZX造趣场 明日方舟 54.0 到货'), { config: CONFIG, stores: STORES });
  assert.equal(conflict.decision, 'verify');
  assert.ok(conflict.reasons.includes('place_conflict_bailianzx_vs_zaoqu'));
});

test('日期：地铁 7/8 号口/出口不算日期，正常日期与概率/月份范围仍保持原判定', () => {
  const stationA = analyzeLead(
    lead('上海 华盛街 玉见星间模玩谷铺 店方指路 人民广场7/8号口 华盛婚纱街方向', { observed_at: undefined }),
    { config: CONFIG, stores: STORES }
  );
  assert.equal(stationA.decision, 'verify');
  assert.ok(stationA.reasons.includes('date_unknown'));

  const stationB = analyzeLead(
    lead('上海 华盛街 玉见星间模玩谷铺 地铁7/8号出口 华盛婚纱街方向', { observed_at: undefined }),
    { config: CONFIG, stores: STORES }
  );
  assert.ok(stationB.reasons.includes('date_unknown'));

  const withDate = analyzeLead(
    lead('上海 华盛街 玉见星间模玩谷铺 地铁7/8号口 2026-12-20 到货', { observed_at: undefined }),
    { config: CONFIG, stores: STORES }
  );
  assert.ok(!withDate.reasons.includes('date_unknown'));

  const ratio = analyzeLead(
    lead('AKIBA GO（百联ZX创趣场B1店）明日方舟 54.0 到货 每款概率1/14', { observed_at: undefined }),
    { config: CONFIG, stores: STORES }
  );
  assert.ok(ratio.reasons.includes('date_unknown'));

  const monthRange = analyzeLead(
    lead('上海 华盛街 玉见星间模玩谷铺 7/8月 到货', { observed_at: undefined }),
    { config: CONFIG, stores: STORES }
  );
  assert.ok(monthRange.reasons.includes('date_unknown'));
});

test('已收录来源：标准 URL 精确匹配公开目击，标为已收录待复核；不同笔记不误判；带参链接不匹配', () => {
  const url = 'https://example.invalid/note/abc123';
  const published = [{ id: 'obs-fixture-1', store_id: 'store-fixture-1', observed_at: '2026-11-08', source_url: url }];
  const base = lead('上海 百联ZX创趣场 AKIBA GO 明日方舟 通行认证54.0 怪奇梦魇 到货', { kind: 'announcement' });
  const same = analyzeLead({ ...base, note_url: url }, { config: CONFIG, stores: STORES, publishedObservations: published });
  assert.equal(same.decision, 'verify');
  assert.equal(same.already_recorded, true);
  assert.ok(same.reasons.includes('already_recorded'));
  assert.ok(same.summary.includes('已收录'));
  assert.deepEqual(same.evidence.published_observation_ids, ['obs-fixture-1']);
  assert.ok(!JSON.stringify(same).includes(url));

  const different = analyzeLead({ ...base, note_url: 'https://example.invalid/note/other' }, {
    config: CONFIG,
    stores: STORES,
    publishedObservations: published,
  });
  assert.equal(different.decision, 'candidate');
  assert.equal(different.already_recorded, false);
  assert.ok(!different.reasons.includes('already_recorded'));

  const withParams = analyzeLead({ ...base, note_url: `${url}?xsec_token=fixture` }, {
    config: CONFIG,
    stores: STORES,
    publishedObservations: published,
  });
  assert.equal(withParams.already_recorded, false);

  const batch = analyzeBatch([{ ...base, note_url: url }], {
    config: CONFIG,
    stores: STORES,
    publishedObservations: published,
  });
  assert.equal(batch.counts.already_recorded, 1);
  assert.equal(batch.counts.new_candidate, 0);
});

test('复查队列状态文件：可选只读状态按类别给日期，待查项保持 pending，非法日期/未知类别报错，原用法兼容', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'xhs-keywords-state-'));
  try {
    const statePath = path.join(tmp, 'state.json');
    fs.writeFileSync(statePath, JSON.stringify({ announcement: '2026-12-29', player: '2026-12-29' }));
    const out = JSON.parse(runCli(['queue', '--now', '2026-12-29', '--state', statePath]));
    const byKind = Object.fromEntries(out.queue.map((q) => [q.kind, q]));
    assert.equal(byKind.announcement.status, 'checked');
    assert.equal(byKind.announcement.next_due_at, '2027-01-05');
    assert.equal(byKind.announcement.due, false);
    assert.equal(byKind.player.next_due_at, '2027-01-05');
    assert.equal(byKind.mall.status, 'pending');
    assert.equal(byKind.mall.next_due_at, null);
    assert.equal(byKind.mall.due, null);

    const badPath = path.join(tmp, 'bad.json');
    fs.writeFileSync(badPath, JSON.stringify({ announcement: '2026-02-30' }));
    assert.throws(() => runCli(['queue', '--now', '2026-12-29', '--state', badPath]), /日期非法/);

    const unknownPath = path.join(tmp, 'unknown.json');
    fs.writeFileSync(unknownPath, JSON.stringify({ nope: '2026-12-29' }));
    assert.throws(() => runCli(['queue', '--now', '2026-12-29', '--state', unknownPath]), /未知类别/);

    const legacy = JSON.parse(runCli(['queue', '--now', '2026-12-29T00:00:00Z']));
    assert.equal(legacy.queue.length, 3);
    assert.ok(legacy.queue.every((q) => q.due === true && q.next_due_at === '2026-12-29'));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('候选门槛：须同时具备目录内盒号与到货/补货等信号；无盒号、纯楼层/日期/时间/数量数字与其他 IP 信号均保持待核', () => {
  // 有明确方舟与门店、但无盒号也无到货等信号：不得成为候选。
  const noBox = analyzeLead(lead('上海 百联ZX创趣场 AKIBA GO 明日方舟 通行证 周年线下活动打卡'), {
    config: CONFIG,
    stores: STORES,
  });
  assert.equal(noBox.decision, 'verify');
  assert.ok(noBox.reasons.includes('no_catalog_box'));
  assert.ok(noBox.reasons.includes('no_stock_signal'));
  assert.deepEqual(noBox.evidence.box_nos, []);

  // 有目录内盒号但无到货/补货等库存信号：仍待核。
  const noSignal = analyzeLead(lead('上海 百联ZX创趣场 AKIBA GO 明日方舟 通行认证54.0 怪奇梦魇 打卡'), {
    config: CONFIG,
    stores: STORES,
  });
  assert.equal(noSignal.decision, 'verify');
  assert.ok(noSignal.reasons.includes('no_stock_signal'));
  assert.ok(!noSignal.reasons.includes('no_catalog_box'));

  // 楼层/铺号/出口/日期/时间/数量/价格等数字不当作目录内盒号。
  const numbers = analyzeLead(
    lead('上海 百联ZX创趣场 AKIBA GO 2F B2 DE09 L2-Z202 7/8号口 2026-12-20 11:27 2 个 价格 100 元 明日方舟 通行证 到货'),
    { config: CONFIG, stores: STORES }
  );
  assert.equal(numbers.decision, 'verify');
  assert.ok(numbers.reasons.includes('no_catalog_box'));
  assert.deepEqual(numbers.evidence.box_nos, []);

  // 其他 IP 段里的盒号与到货信号不参与方舟判定。
  const otherSegment = analyzeLead(lead('上海 百联ZX创趣场 AKIBA GO 明日方舟 通行证。原神 54.0 到货。'), {
    config: CONFIG,
    stores: STORES,
  });
  assert.equal(otherSegment.decision, 'verify');
  assert.ok(otherSegment.reasons.includes('no_catalog_box'));
  assert.ok(otherSegment.reasons.includes('no_stock_signal'));

  // 合成正例：明确上海门店 + 方舟 + 目录内盒号 + 到货信号才可候选，且不暗示库存。
  const positive = analyzeLead(lead('上海 百联ZX创趣场 AKIBA GO 明日方舟 通行认证54.0 怪奇梦魇 到货'), {
    config: CONFIG,
    stores: STORES,
  });
  assert.equal(positive.decision, 'candidate');
  assert.equal(positive.inventory_claim, 'none');
  assert.ok(positive.evidence.boxes_in_catalog.includes('54.0'));
  assert.ok(!positive.reasons.includes('no_catalog_box'));
  assert.ok(!positive.reasons.includes('no_stock_signal'));
});

test('无盒号通行证线索与同名分店：不误绑旧分店、不误触地点冲突、不成为候选', () => {
  const storesFixture = [
    { id: 'fixture-x', name: '示例店（创趣场店）', mall: '百联ZX创趣场' },
  ];
  const cfg = {
    places: [
      { id: 'bailian-zx', type: 'mall', canonical: '百联ZX创趣场', aliases: ['百联ZX', '百联ZX创趣场', 'ZX创趣场'], district: 'd1', stores: ['fixture-x'] },
      { id: 'wujiaochang-zaoqu', type: 'mall', canonical: '五角场造趣场', aliases: ['造趣场', '五角场造趣场', '百联ZX造趣场'], district: 'd2', stores: [] },
      { id: 'wujiaochang', type: 'district', canonical: '五角场', aliases: ['五角场', '五角场万达'], malls: ['五角场万达广场', '造趣场'] },
    ],
    context: { arknights: ['明日方舟', '方舟'], otherIp: [], nonMerch: [], weakTerms: ['通行证'] },
    terms: [{ id: 'product', terms: ['到货'] }],
    boxes: { nos: ['54.0'], extra: [] },
    intents: { negative: [], ask: [], crossCity: [] },
  };
  const vague = analyzeLead(
    { kind: 'player', observed_at: '2026-12-20', text: '五角场 百联ZX造趣场 示例店 方舟通行证 周年线下活动打卡' },
    { config: cfg, stores: storesFixture }
  );
  assert.equal(vague.decision, 'verify');
  assert.ok(vague.reasons.includes('store_branch_unresolved'));
  assert.ok(vague.reasons.includes('no_catalog_box'));
  assert.ok(vague.reasons.includes('no_stock_signal'));
  assert.ok(!vague.reasons.includes('place_conflict_bailianzx_vs_zaoqu'));
  assert.deepEqual(vague.evidence.stores, []);
});

test('新店与分店分流：拉丁店名空格归一、双店同帖与隔壁店不默认为单店目击', () => {
  const storesFixture = [
    { id: 'fx-old', name: '示例 GO（百联ZX创趣场店）', mall: '百联ZX创趣场' },
    { id: 'fx-new', name: '示例 GO（百联ZX造趣场店）', mall: '百联ZX造趣场' },
    { id: 'fx-mall-a', name: '示例谷店（百联ZX造趣场店）', mall: '百联ZX造趣场' },
    { id: 'fx-mall-b', name: '示例模玩（百联ZX造趣场店）', mall: '百联ZX造趣场' },
  ];
  const cfg = {
    places: [
      { id: 'bailian-zx', type: 'mall', canonical: '百联ZX创趣场', aliases: ['百联ZX', '百联ZX创趣场', 'ZX创趣场'], district: 'd1', stores: ['fx-old'] },
      { id: 'wujiaochang-zaoqu', type: 'mall', canonical: '五角场造趣场', aliases: ['造趣场', '五角场造趣场', '百联ZX造趣场'], district: 'd2', stores: ['fx-new', 'fx-mall-a', 'fx-mall-b'] },
      { id: 'wujiaochang', type: 'district', canonical: '五角场', aliases: ['五角场', '五角场万达'], malls: ['五角场万达广场', '造趣场'] },
    ],
    context: { arknights: ['明日方舟', '方舟'], otherIp: [], nonMerch: [], weakTerms: ['通行证'] },
    terms: [{ id: 'product', terms: ['到货'] }],
    boxes: { nos: ['54.0'], extra: [] },
    intents: { negative: [], ask: [], crossCity: [] },
  };
  const mk = (text, overrides = {}) => ({ kind: 'player', observed_at: '2026-12-20', text, ...overrides });

  // 拉丁短名去空格仍按商场消歧到新店，不串到南京东路旧店。
  const compactNew = analyzeLead(mk('上海 五角场 百联ZX造趣场 示例GO 明日方舟 54.0 到货'), { config: cfg, stores: storesFixture });
  assert.deepEqual(compactNew.evidence.stores.map((s) => s.id), ['fx-new']);
  const compactOld = analyzeLead(mk('上海 南京东路 百联ZX创趣场 示例GO 明日方舟 54.0 到货'), { config: cfg, stores: storesFixture });
  assert.deepEqual(compactOld.evidence.stores.map((s) => s.id), ['fx-old']);
  // 只给商圈不给商场：不猜分店。
  const onlyDistrict = analyzeLead(mk('五角场 示例GO 明日方舟 54.0 到货'), { config: cfg, stores: storesFixture });
  assert.equal(onlyDistrict.decision, 'verify');
  assert.ok(onlyDistrict.reasons.includes('store_branch_unresolved'));
  assert.deepEqual(onlyDistrict.evidence.stores, []);

  // 同帖明确提到两家店：不默认归为单店目击。
  const both = analyzeLead(mk('上海 五角场 百联ZX造趣场 2L 示例谷店 & 示例模玩 明日方舟 54.0 到货'), {
    config: cfg,
    stores: storesFixture,
  });
  assert.equal(both.decision, 'verify');
  assert.ok(both.reasons.includes('store_multiple_mentions'));
  assert.equal(both.evidence.stores.length, 2);
  assert.equal(both.inventory_claim, 'none');

  // 隔壁/旁边表述：仍待核，不当作单店确认。
  const neighbor = analyzeLead(mk('上海 五角场 百联ZX造趣场 2L 示例谷店 隔壁 示例模玩 收银台能看到通行证 明日方舟 54.0 到货'), {
    config: cfg,
    stores: storesFixture,
  });
  assert.equal(neighbor.decision, 'verify');
  assert.ok(neighbor.reasons.includes('neighbor_store_mention'));
});

test('页脚推荐：猜你想搜中的上海词不得把异地笔记当作上海门店线索', () => {
  const cfg = {
    places: [
      { id: 'wujiaochang-zaoqu', type: 'mall', canonical: '五角场造趣场', aliases: ['造趣场', '五角场造趣场', '百联ZX造趣场'], district: 'd2', stores: [] },
      { id: 'wujiaochang', type: 'district', canonical: '五角场', aliases: ['五角场', '五角场万达'], malls: ['五角场万达广场', '造趣场'] },
    ],
    context: { arknights: ['明日方舟', '方舟'], otherIp: [], nonMerch: [], weakTerms: ['通行证'] },
    terms: [{ id: 'product', terms: ['到货'] }],
    boxes: { nos: ['54.0'], extra: [] },
    intents: { negative: [], ask: [], crossCity: [] },
  };
  const storesFixture = [{ id: 'fx-new', name: '示例店（百联ZX造趣场店）', mall: '百联ZX造趣场' }];
  const mk = (text) => ({ kind: 'player', observed_at: '2026-12-20', text });

  // 只有页脚推荐出现上海：不得识别出上海门店/地点，且异地城市排除。
  const footerOnly = analyzeLead(mk('乌鲁木齐 明日方舟 通行证 54.0 到货 猜你想搜 上海明日方舟通行证线下店'), {
    config: cfg,
    stores: storesFixture,
  });
  assert.equal(footerOnly.decision, 'exclude');
  assert.ok(footerOnly.reasons.includes('cross_city'));
  assert.ok(footerOnly.reasons.includes('no_store_or_place'));
  assert.deepEqual(footerOnly.evidence.places, []);
  assert.deepEqual(footerOnly.evidence.stores, []);

  // 正文含外地城市，即使同时带上海商场名与页脚推荐，仍排除、不作为上海候选。
  const mixed = analyzeLead(mk('新疆 乌鲁木齐 五角场 百联ZX造趣场 示例店 明日方舟 54.0 到货 猜你想搜 上海明日方舟通行证线下店'), {
    config: cfg,
    stores: storesFixture,
  });
  assert.equal(mixed.decision, 'exclude');
  assert.ok(mixed.reasons.includes('cross_city'));
  assert.equal(mixed.inventory_claim, 'none');

  // 上海本地正文带页脚推荐仍按原逻辑处理，不因页脚排除。
  const shanghai = analyzeLead(mk('上海 五角场 百联ZX造趣场 示例店 明日方舟 54.0 到货 猜你想搜 上海明日方舟通行证线下店'), {
    config: cfg,
    stores: storesFixture,
  });
  assert.equal(shanghai.decision, 'candidate');
  assert.deepEqual(shanghai.evidence.stores.map((s) => s.id), ['fx-new']);
});

test('华盛门店解析：052/054/055 不再误标纯地标；华盛小亭/华盛街无店名时才保留 landmark_not_store', () => {
  // 已入库华盛街门店（store-sh-055 玉见星间）按真实门店解析，不应是纯地标。
  const d7 = analyzeLead(
    lead('上海 华盛街 玉见星间模玩谷铺（华盛街店）店方 明日方舟通行证54.0寻访行动预告 页面显示11-05 无年份 不猜年 正文明确本批已于11.5上新供应', {
      kind: 'announcement',
      observed_at: undefined,
    }),
    { config: CONFIG, stores: STORES }
  );
  assert.equal(d7.decision, 'verify');
  assert.deepEqual(d7.evidence.stores.map((s) => s.id), ['store-sh-055']);
  assert.ok(!d7.reasons.includes('landmark_not_store'));
  assert.ok(d7.reasons.includes('date_unknown'));
  assert.ok(d7.reasons.includes('preorder_or_preview'));
  assert.equal(d7.already_recorded, false);
  assert.equal(d7.inventory_claim, 'none');

  // 华盛小亭门店（store-sh-052 莉糖屋 / store-sh-054 树枝谷岛）同样不误判为纯地标，且不被归到 055。
  const a1 = analyzeLead(
    lead('上海 华盛小亭 莉糖屋（华盛小亭店）门店公告 明日方舟 通行证 49.0 盲抽上新 柜位 B2 DE09', {
      kind: 'announcement',
      observed_at: '2026-11-26',
    }),
    { config: CONFIG, stores: STORES }
  );
  assert.deepEqual(a1.evidence.stores.map((s) => s.id), ['store-sh-052']);
  assert.ok(!a1.reasons.includes('landmark_not_store'));
  assert.ok(a1.reasons.includes('box_not_in_catalog'));

  const c1 = analyzeLead(
    lead('上海 华盛小亭 树枝谷岛（华盛小亭店）店方笔记 BE-85 明日方舟 通行证 49.0 已到货', {
      kind: 'announcement',
      observed_at: '2026-12-07',
    }),
    { config: CONFIG, stores: STORES }
  );
  assert.deepEqual(c1.evidence.stores.map((s) => s.id), ['store-sh-054']);
  assert.ok(!c1.reasons.includes('landmark_not_store'));
  assert.ok(!c1.evidence.stores.some((s) => s.id === 'store-sh-055'));

  // 纯地标：未写已入库门店名时仍保留 landmark_not_store；异写「玉间星间」也不转为门店。
  const landmark = analyzeLead(lead('上海 华盛街 明日方舟 通行证 54.0 到货 华盛婚纱街方向'), { config: CONFIG, stores: STORES });
  assert.equal(landmark.decision, 'verify');
  assert.ok(landmark.reasons.includes('landmark_not_store'));
  const typo = analyzeLead(
    lead('上海 华盛街 玉间星间 明日方舟 通行证 54.0 到货 华盛婚纱街方向'),
    { config: CONFIG, stores: STORES }
  );
  assert.equal(typo.decision, 'verify');
  assert.ok(typo.reasons.includes('landmark_not_store'));
  assert.ok(typo.reasons.includes('typo_hint_manual_only'));

  // 多店同帖、仅 @ 商家、计划到货/预览、猜你想搜推荐词均不得自动转正。
  const multi = analyzeLead(
    lead('上海 华盛街 玉见星间模玩谷铺 莉糖屋 明日方舟 通行证 54.0 到货', { kind: 'player' }),
    { config: CONFIG, stores: STORES }
  );
  assert.equal(multi.decision, 'verify');
  assert.ok(multi.reasons.includes('store_multiple_mentions'));

  const atOnly = analyzeLead(
    lead('上海 华盛街 玉见星间模玩谷铺 只@商家 仅问有没有 54.0', { kind: 'player' }),
    { config: CONFIG, stores: STORES }
  );
  assert.equal(atOnly.decision, 'verify');
  assert.ok(atOnly.reasons.includes('user_handle_redacted'));
  assert.ok(atOnly.reasons.includes('no_catalog_box') || atOnly.reasons.includes('question_or_asking'));

  const preview = analyzeLead(
    lead('上海 华盛街 玉见星间模玩谷铺 明日方舟 通行证 54.0 预告 将于 11.27 上新', {
      kind: 'announcement',
      observed_at: undefined,
    }),
    { config: CONFIG, stores: STORES }
  );
  assert.equal(preview.decision, 'verify');
  assert.ok(preview.reasons.includes('preorder_or_preview'));
  assert.ok(preview.reasons.includes('date_unknown'));

  // 猜你想搜：片段出现在推荐页脚时被清除，52.0 不参与候选。
  const footer = analyzeLead(
    lead('上海 华盛街 玉见星间模玩谷铺 明日方舟通行证音律补货上新～ 猜你想搜 52.0 通行证到货', {
      kind: 'announcement',
      observed_at: '2026-12-03',
    }),
    { config: CONFIG, stores: STORES }
  );
  assert.equal(footer.decision, 'verify');
  assert.ok(footer.reasons.includes('no_catalog_box'));
  assert.ok(!footer.evidence.box_nos.includes('52.0'));
});

test('已发布新店与历史目击区分：E-5 证据 URL 不在观察数据中时仍是 new_candidate；仅当有精确历史目击来源时 already_recorded', () => {
  const note = {
    evidence_id: 'E-5',
    kind: 'announcement',
    observed_at: '2026-12-13',
    source_key: 'xhs:example000000000000000000',
    note_url: 'https://www.xiaohongshu.com/explore/example000000000000000000',
    text: '上海 杨浦区 四平路2500号 百联ZX造趣场 2F 五角场 AKIBA GO五角场旗舰店 店方账号笔记 正文确认 明日方舟 通行证 54.0 到店上新 页面编辑于2026-12-13 上海 写有即日起 标签 明日方舟 通行证 店方自述 非本人核实 非当前库存',
  };
  const current = analyzeLead(note, { config: CONFIG, stores: STORES, publishedObservations: [] });
  assert.equal(current.decision, 'candidate');
  assert.equal(current.already_recorded, false);
  assert.deepEqual(current.evidence.stores.map((s) => s.id), ['store-sh-056']);
  assert.deepEqual(current.evidence.box_nos, ['54.0']);
  assert.equal(current.inventory_claim, 'none');

  // 已发布新店（store-sh-056）不等于目击已入库：当前 data/observations 中确无该来源 URL。
  const published = [{ id: 'obs-fixture-e5', store_id: 'store-sh-056', observed_at: '2026-12-13', source_url: note.note_url }];
  const recorded = analyzeLead(note, { config: CONFIG, stores: STORES, publishedObservations: published });
  assert.equal(recorded.decision, 'verify');
  assert.equal(recorded.already_recorded, true);
  assert.ok(recorded.reasons.includes('already_recorded'));
  assert.equal(recorded.summary.includes('已收录'), true);

  // 带参链接即使同一笔记 id 也不标已收录。
  const withParams = analyzeLead({ ...note, note_url: `${note.note_url}?xsec_token=fixture-only` }, {
    config: CONFIG,
    stores: STORES,
    publishedObservations: published,
  });
  assert.equal(withParams.already_recorded, false);
});

test('受控合成 fixture：已发布门店不等于历史目击已入库，仅精确来源 URL 才标 already_recorded', () => {
  const fixtureUrl = 'https://www.xiaohongshu.com/explore/example000000000000000000';
  const fixtureOtherUrl = 'https://www.xiaohongshu.com/explore/example000000000000000001';
  const fixtureStores = [
    { id: 'store-sh-056', name: 'AKIBA GO（百联ZX造趣场店）', mall: '百联ZX造趣场' },
    { id: 'store-sh-054', name: '示例谷店（华盛小亭店）', mall: '华盛小亭' },
  ];
  const fixtureNote = {
    evidence_id: 'E-FIXTURE',
    kind: 'announcement',
    observed_at: '2026-12-13',
    source_key: 'xhs:example000000000000000000',
    note_url: fixtureUrl,
    text: '上海 杨浦区 四平路2500号 百联ZX造趣场 2F 五角场 AKIBA GO五角场旗舰店 店方账号笔记 正文确认 明日方舟 通行证 54.0 到店上新 页面编辑于2026-12-13 上海 写有即日起',
  };

  // 门店已发布但没有对应目击：仍应作为新候选，不因门店存在而误标已收录。
  const withoutObs = analyzeLead(fixtureNote, { config: CONFIG, stores: fixtureStores, publishedObservations: [] });
  assert.equal(withoutObs.decision, 'candidate');
  assert.equal(withoutObs.already_recorded, false);
  assert.deepEqual(withoutObs.evidence.stores.map((s) => s.id), ['store-sh-056']);

  // 同店但不同来源 URL：不标已收录。
  const unrelatedObs = analyzeLead(fixtureNote, {
    config: CONFIG,
    stores: fixtureStores,
    publishedObservations: [
      { id: 'obs-fixture-000', store_id: 'store-sh-056', observed_at: '2026-12-13', source_url: fixtureOtherUrl },
    ],
  });
  assert.equal(unrelatedObs.already_recorded, false);

  // 精确匹配已发布来源 URL：才标 already_recorded，且输出仅带公开编号。
  const recorded = analyzeLead(fixtureNote, {
    config: CONFIG,
    stores: fixtureStores,
    publishedObservations: [
      { id: 'obs-fixture-001', store_id: 'store-sh-056', observed_at: '2026-12-13', source_url: fixtureUrl },
    ],
  });
  assert.equal(recorded.decision, 'verify');
  assert.equal(recorded.already_recorded, true);
  assert.ok(recorded.reasons.includes('already_recorded'));
  assert.deepEqual(recorded.evidence.published_observation_ids, ['obs-fixture-001']);
  assert.deepEqual(recorded.evidence.published_store_ids, ['store-sh-056']);
  assert.equal(JSON.stringify(recorded).includes(fixtureUrl), false);
});

test('门店资料已引用与已收观测区分：统一无参 source_key，同店引用提示但不吞掉边界', () => {
  const storeStores = [
    { id: 'fx-store-a', name: '示例店（百联ZX创趣场店）', mall: '百联ZX创趣场' },
    { id: 'fx-store-b', name: '示例店（百联ZX造趣场店）', mall: '百联ZX造趣场' },
  ];
  const cfg = {
    places: [
      { id: 'bailian-zx', type: 'mall', canonical: '百联ZX创趣场', aliases: ['百联ZX创趣场'], district: 'd1', stores: ['fx-store-a'] },
      { id: 'wujiaochang-zaoqu', type: 'mall', canonical: '五角场造趣场', aliases: ['百联ZX造趣场', '造趣场'], district: 'd2', stores: ['fx-store-b'] },
    ],
    context: { arknights: ['明日方舟', '方舟'], otherIp: [], nonMerch: [], weakTerms: ['通行证'] },
    terms: [{ id: 'product', terms: ['到货'] }],
    boxes: { nos: ['54.0'], extra: [] },
    intents: { negative: [], ask: [], crossCity: [] },
  };
  const noteUrl = 'https://www.xiaohongshu.com/explore/abcdefabcdefabcdefabcdef';
  const otherUrl = 'https://www.xiaohongshu.com/explore/abcdefabcdefabcdefabcde0';
  const referenced = [{ store_id: 'fx-store-a', source_key: 'xhs:abcdefabcdefabcdefabcdef' }];
  const mk = (text, over = {}) => ({ kind: 'announcement', observed_at: '2026-12-20', note_url: noteUrl, text, ...over });
  const sameStoreText = '上海 百联ZX创趣场 示例店 明日方舟 通行证 54.0 到货';

  // 同店已引用、未收观测：降为待核，标 store_source_referenced，不标 already_recorded。
  const same = analyzeLead(mk(sameStoreText), { config: cfg, stores: storeStores, storeReferencedSources: referenced });
  assert.equal(same.decision, 'verify');
  assert.equal(same.already_recorded, false);
  assert.equal(same.store_source_referenced, true);
  assert.ok(same.reasons.includes('store_source_referenced'));
  assert.ok(!same.reasons.includes('already_recorded'));
  assert.deepEqual(same.evidence.store_referenced_store_ids, ['fx-store-a']);
  assert.equal(same.summary.includes('门店资料已引用'), true);

  // 同一门店精确已收观测：仍优先 already_recorded，不重复提示门店引用。
  const recorded = analyzeLead(mk(sameStoreText), {
    config: cfg,
    stores: storeStores,
    storeReferencedSources: referenced,
    publishedObservations: [{ id: 'obs-fx-1', store_id: 'fx-store-a', observed_at: '2026-12-20', source_url: noteUrl }],
  });
  assert.equal(recorded.already_recorded, true);
  assert.equal(recorded.store_source_referenced, false);
  assert.ok(recorded.reasons.includes('already_recorded'));
  assert.ok(!recorded.reasons.includes('store_source_referenced'));

  // 另一分店、不同 note id、带参链接、未知域名：均不吞掉，保留人工复核。
  const otherBranch = analyzeLead(mk('上海 五角场 百联ZX造趣场 示例店 明日方舟 通行证 54.0 到货'), {
    config: cfg,
    stores: storeStores,
    storeReferencedSources: referenced,
  });
  assert.equal(otherBranch.decision, 'verify');
  assert.equal(otherBranch.store_source_referenced, false);
  assert.ok(otherBranch.reasons.includes('store_reference_other_store'));
  assert.deepEqual(otherBranch.evidence.store_referenced_store_ids, ['fx-store-a']);

  const differentNote = analyzeLead(mk(sameStoreText, { note_url: otherUrl }), {
    config: cfg,
    stores: storeStores,
    storeReferencedSources: referenced,
  });
  assert.equal(differentNote.decision, 'candidate');
  assert.equal(differentNote.store_source_referenced, false);
  assert.ok(!differentNote.reasons.includes('store_source_referenced'));

  const withParams = analyzeLead(mk(sameStoreText, { note_url: `${noteUrl}?xsec_token=fixture` }), {
    config: cfg,
    stores: storeStores,
    storeReferencedSources: referenced,
  });
  assert.equal(withParams.decision, 'candidate');
  assert.equal(withParams.store_source_referenced, false);

  const unknownHost = analyzeLead(mk(sameStoreText, { note_url: 'https://example.invalid/note/abc' }), {
    config: cfg,
    stores: storeStores,
    storeReferencedSources: referenced,
  });
  assert.equal(unknownHost.decision, 'candidate');
  assert.equal(unknownHost.store_source_referenced, false);

  // 多店同帖：不归并为单店已用，仍保留多店核查理由。
  const multiStore = analyzeLead(mk('上海 百联ZX创趣场 示例店 百联ZX造趣场 示例店 明日方舟 通行证 54.0 到货'), {
    config: cfg,
    stores: storeStores,
    storeReferencedSources: referenced,
  });
  assert.equal(multiStore.decision, 'verify');
  assert.equal(multiStore.store_source_referenced, false);
  assert.ok(multiStore.reasons.includes('store_reference_multiple_stores'));

  // 无 note_url 时以显式 source_key 归一（大小写/空白）匹配。
  const byKey = analyzeLead(mk(sameStoreText, { note_url: undefined, source_key: ' XHS:ABCDEFABCDEFABCDEFABCDEF ' }), {
    config: cfg,
    stores: storeStores,
    storeReferencedSources: referenced,
  });
  assert.equal(byKey.store_source_referenced, true);

  // 统一无参标准化函数：仅标准化 xhs 键，其他自定义键原样保留。
  assert.equal(normalizeSourceKey(' XHS:ABCDEFABCDEFABCDEFABCDEF '), 'xhs:abcdefabcdefabcdefabcdef');
  assert.equal(normalizeSourceKey('store-announcement-2026-12-20'), 'store-announcement-2026-12-20');
  assert.equal(normalizeSourceKey(''), null);
  assert.equal(normalizeSourceUrl(noteUrl), 'https://www.xiaohongshu.com/explore/abcdefabcdefabcdefabcdef');

  // 批内计数保留历史语义：store_source_referenced 不计入 new_candidate；同来源仍按标准化 source_key 去重。
  const batch = analyzeBatch(
    [
      mk(sameStoreText, { source_key: 'XHS:ABCDEFABCDEFABCDEFABCDEF' }),
      mk(sameStoreText, { source_key: 'xhs:abcdefabcdefabcdefabcdef' }),
    ],
    { config: cfg, stores: storeStores, storeReferencedSources: referenced }
  );
  assert.equal(batch.results[0].decision, 'verify');
  assert.equal(batch.counts.candidate, 0);
  assert.equal(batch.counts.new_candidate, 0);
  assert.equal(batch.counts.store_source_referenced, 2);
  assert.ok(batch.results[1].reasons.includes('same_source_duplicate'));

  // 读取公开数据：现有门店资料中的标准无参小红书链接可被识别，且不返回正文/URL。
  const realRefs = loadStoreReferencedSources(ROOT);
  assert.ok(realRefs.length > 0);
  assert.ok(realRefs.every((r) => /^xhs:[0-9a-f]{24}$/.test(r.source_key) && !r.source_key.includes('http')));
  const realObs = loadPublishedSources(ROOT);
  assert.ok(Array.isArray(realObs));
  // 已收观测的链接集合是门店引用集合的子集或交集按精确键判断，不越权吞并：同一笔记若已收观测则标 already_recorded。
  const obsKey = realObs[0]?.source_url ? normalizeSourceUrl(realObs[0].source_url) : null;
  if (obsKey && realObs[0].source_url.includes('xiaohongshu.com')) {
    const leadObs = {
      kind: 'announcement',
      observed_at: '2026-12-20',
      note_url: realObs[0].source_url,
      source_key: `xhs:${obsKey.split('/').pop()}`,
      text: '上海 百联ZX创趣场 AKIBA GO 明日方舟 通行证 54.0 到货',
    };
    const r = analyzeLead(leadObs, {
      config: CONFIG,
      stores: STORES,
      publishedObservations: realObs,
      storeReferencedSources: realRefs,
    });
    assert.equal(r.already_recorded, true);
  }
});
