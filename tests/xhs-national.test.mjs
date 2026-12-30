import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  analyzeBatch,
  analyzeLead,
  buildCityCoverage,
  buildPlan,
  buildRecheckQueue,
  leadSourceKey,
  loadCityLexicon,
  loadKeywordConfig,
  loadStores,
  normalizeSourceKey,
  resolveCityContext,
} from '../scripts/research/xhs-keywords.mjs';
import {
  DEFAULT_CITIES,
  SHANGHAI_ROAD_PATTERN,
  cityIdOfStore,
  cityInBounds,
  cityStorePrefix,
  detectCityMentions,
  findCityByPoint,
  loadCityContract,
  parseStoreId,
  resolveCity,
  storesForCity,
  validateStoreCityContract,
} from '../scripts/research/xhs-cities.mjs';
import {
  analyzeRepostWording,
  classifySourceAuthority,
  contentFingerprint,
  extractCandidateTerms,
  sanitizeSourceUrl,
  validateManualLead,
} from '../scripts/research/xhs-intake.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CLI = path.join(ROOT, 'scripts/research/xhs-keywords.mjs');
const CONFIG = loadKeywordConfig();
const STORES = loadStores(ROOT);
const CITIES = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/cities.json'), 'utf8'));
const CITY_IDS = CITIES.map((c) => c.id);

// 动态选取未被真实门店占用的编号，避免合成 fixture 与 data/stores 中的真店冲突。
function unusedStoreId(prefix) {
  const used = new Set(STORES.map((s) => s.id));
  for (let n = 900; n <= 999; n++) {
    const id = `store-${prefix}-${n}`;
    if (!used.has(id)) return id;
  }
  throw new Error(`无可用门店编号: ${prefix}`);
}

function lead(text, overrides = {}) {
  return { kind: 'player', observed_at: '2026-12-20', text, ...overrides };
}

// 独立于 loadStores/storesForCity，直接按 data/stores 目录文件名与 JSON city 字段计数，
// 作为扩店后动态对照基线，避免测试写死某城市门店家数。
function countStoreFilesByCity() {
  const dir = path.join(ROOT, 'data/stores');
  const files = fs.readdirSync(dir).filter((n) => n.endsWith('.json'));
  const byCity = new Map();
  const byPrefix = new Map();
  for (const name of files) {
    const raw = JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8'));
    byCity.set(raw.city, (byCity.get(raw.city) || 0) + 1);
    const m = name.match(/^store-([a-z]{2,3})-\d{3}\.json$/);
    assert.ok(m, `门店文件名格式异常: ${name}`);
    byPrefix.set(m[1], (byPrefix.get(m[1]) || 0) + 1);
  }
  return { total: files.length, byCity, byPrefix };
}

function runCli(args) {
  return execFileSync(process.execPath, [CLI, ...args], { cwd: ROOT, encoding: 'utf8' });
}

test('20 城契约：与 data/cities.json 一致，内置默认表同构，全部城市可解析', () => {
  assert.equal(CITIES.length, 20);
  assert.equal(DEFAULT_CITIES.length, 20);
  assert.deepEqual(DEFAULT_CITIES, CITIES);
  const contract = loadCityContract({ root: ROOT });
  assert.equal(contract.source, 'file');
  assert.equal(contract.cities.length, 20);
  assert.equal(contract.byId.size, 20);
  assert.equal(contract.byPrefix.size, 20);
  for (const city of CITIES) {
    assert.equal(resolveCity(contract, city.id).name, city.name);
    assert.equal(resolveCity(contract, city.name).id, city.id);
    assert.equal(resolveCity(contract, `${city.name}市`).id, city.id);
    assert.equal(cityStorePrefix(city), `store-${city.prefix}-`);
  }
  assert.equal(resolveCity(contract, '不存在'), null);
  assert.equal(parseStoreId('store-sh-001').prefix, 'sh');
  assert.equal(parseStoreId('store-bj-012').number, '012');
  assert.equal(parseStoreId('store-shx-001').prefix, 'shx');
  assert.equal(parseStoreId('store-shaa-001'), null);
  assert.equal(parseStoreId('store-sh-1'), null);
  assert.throws(() => loadCityContract({ cities: '/nonexistent/cities.json' }), /不存在/);
  assert.throws(() => loadCityContract({ cities: 123 }), /格式非法/);
  const lex = loadCityLexicon();
  assert.equal(lex.cities.beijing.fine, true);
  assert.equal(lex.cities.shenzhen.fine, true);
  assert.ok(lex.cities.beijing.districts.length >= 10);
});

test('多城查询计划：北京/深圳精细商圈，其余 17 城基础词表，查询有限且不含平台参数', () => {
  for (const city of CITIES) {
    const plan = buildPlan({ city: city.id, stores: STORES, max: 8 });
    assert.equal(plan.city, city.id, city.id);
    assert.equal(plan.city_name, city.name);
    assert.equal(plan.city_prefix, city.prefix);
    assert.equal(plan.contract_source, 'file');
    assert.equal(plan.count, 8, city.id);
    assert.equal(plan.queries.length, 8);
    assert.ok(plan.queries.every((q) => q.city === city.id));
    // 精细城市沿用旧上海命令的默认句式（部分查询不带城市名）；基础词表城市均带城市名。
    if (!city.id || !['shanghai', 'beijing', 'shenzhen'].includes(city.id)) {
      assert.ok(plan.queries.every((q) => q.query.includes(city.name)), city.id);
    } else {
      assert.ok(plan.queries.some((q) => q.query.includes(city.name)), city.id);
    }
    for (const other of CITIES) {
      if (other.id === city.id) continue;
      assert.ok(!plan.queries.some((q) => q.query.includes(other.name)), `${city.id} contains ${other.name}`);
    }
    assert.ok(plan.queries.every((q) => !/tinyurl|https?:\/\/|xsec_token|@[A-Za-z0-9_]/.test(q.query)));
    assert.ok(plan.queries.some((q) => q.order === 1));
  }
  const bj = buildPlan({ city: 'beijing', stores: STORES, max: 100 });
  assert.ok(bj.queries.some((q) => q.dimension === 'district' && q.place_id === 'bj-wangfujing'));
  assert.ok(bj.queries.every((q) => !q.place_id || q.place_id.startsWith('bj-')));
  const sz = buildPlan({ city: 'shenzhen', stores: STORES, max: 100 });
  assert.ok(sz.queries.some((q) => q.dimension === 'district' && q.place_id === 'sz-dongmen'));
  const hz = buildPlan({ city: 'hangzhou', stores: STORES, max: 100 });
  assert.ok(hz.queries.every((q) => q.dimension === 'city_base' || q.dimension === 'box'));
  assert.ok(hz.queries.some((q) => q.query.startsWith('杭州 明日方舟 通行认证 到货')));
  const bjDistrict = buildPlan({ city: 'beijing', stores: STORES, district: '王府井', max: 5 });
  assert.ok(bjDistrict.queries.every((q) => q.place_id === 'bj-wangfujing' && q.query.includes('北京')));
  const bjBrand = buildPlan({ city: 'beijing', stores: STORES, brand: '三月兽', max: 12 });
  assert.ok(bjBrand.queries.every((q) => q.query.includes('北京')));
  assert.ok(bjBrand.queries.every((q) => q.query.includes('三月兽')));
  // 显式 brand/mall 查询不应混入默认商圈/盒号回退查询。
  assert.ok(bjBrand.queries.every((q) => q.dimension === 'brand'));
  const bjMall = buildPlan({ city: 'beijing', stores: STORES, mall: '王府井', max: 100 });
  assert.ok(bjMall.queries.length > 0 && bjMall.queries.every((q) => q.dimension === 'mall' && q.query.includes('王府井')));
  // 未知城市明确报错。
  assert.throws(() => buildPlan({ city: 'unknown', stores: STORES, max: 5 }), /未知城市/);
  const shBox = buildPlan({ city: 'shanghai', stores: STORES, box: '54.0', max: 3 });
  assert.ok(shBox.queries.every((q) => q.dimension === 'box' && q.in_catalog === true && q.query.includes('54.0')));
  assert.ok(shBox.queries.every((q) => q.query.includes('上海')));
});

test('城市归属与跨城检测：门店按 city/前缀归属，南京东路等上海路名不误判，20 城间跨城排除', () => {
  const contract = loadCityContract({ root: ROOT });
  const beijingId = unusedStoreId('bj');
  const beijingStore = { id: beijingId, name: '样例店（王府井店）', city: 'beijing', city_name: '北京', mall: '王府井百货' };
  assert.equal(cityIdOfStore(beijingStore, contract.cities), 'beijing');
  assert.equal(cityIdOfStore({ id: 'store-sz-001' }, contract.cities), 'shenzhen');
  assert.equal(cityIdOfStore({ id: 'store-unknown-001' }, contract.cities), null);
  const realBeijing = storesForCity(STORES, contract.byId.get('beijing'));
  const expectedBeijing = [...realBeijing, beijingStore];
  assert.deepEqual(storesForCity([...STORES, beijingStore], contract.byId.get('beijing')), expectedBeijing);
  assert.ok(expectedBeijing.every((s) => cityIdOfStore(s, contract.cities) === 'beijing'));
  // 杭州门店数以 data/stores 实际目录为准，不再假设为空城。
  const dirCounts = countStoreFilesByCity();
  const hzStores = storesForCity(STORES, contract.byId.get('hangzhou'));
  assert.equal(hzStores.length, dirCounts.byCity.get('hangzhou') || 0);
  assert.equal(hzStores.length, dirCounts.byPrefix.get('hz') || 0);
  assert.ok(hzStores.every((s) => cityIdOfStore(s, contract.cities) === 'hangzhou'));
  // 全部 20 城：storesForCity 与 data/stores 实际目录计数逐一动态对照（扩店后自动成立）。
  for (const city of contract.cities) {
    assert.equal(
      storesForCity(STORES, city).length,
      dirCounts.byCity.get(city.id) || 0,
      `${city.id} 门店数与 data/stores 目录不一致`
    );
    assert.equal(dirCounts.byCity.get(city.id) || 0, dirCounts.byPrefix.get(city.prefix) || 0, `${city.id} 文件前缀计数不一致`);
  }
  // 独立空城 fixture：合成城市无任何门店时返回空数组，不泄漏真实门店。
  const emptyCity = { id: 'fixtureempty', name: '夹具空城', prefix: 'fq', bounds: [80, 20, 81, 21], target: 20 };
  const fixtureStores = [
    { id: 'store-fq-001', name: '夹具店一', city: 'fixtureempty' },
    { id: 'store-fq-002', name: '夹具店二', city: 'fixtureempty' },
  ];
  assert.equal(storesForCity(STORES, emptyCity).length, 0);
  assert.equal(storesForCity([...STORES, beijingStore], emptyCity).length, 0);
  assert.equal(storesForCity([], emptyCity).length, 0);
  assert.equal(storesForCity(fixtureStores, emptyCity).length, 2);
  assert.equal(storesForCity([...fixtureStores, ...STORES], emptyCity).length, 2);
  assert.equal(validateStoreCityContract([beijingStore], contract).length, 0);
  const warnings = validateStoreCityContract([{ id: 'store-bj-002', city: 'shanghai' }, { id: 'bad-id' }], contract);
  assert.ok(warnings.some((w) => w.reason === 'store_city_prefix_mismatch'));
  assert.ok(warnings.some((w) => w.reason === 'store_id_format_invalid'));
  assert.equal(cityInBounds(contract.byId.get('beijing'), 39.9, 116.4), true);
  assert.equal(findCityByPoint(contract.cities, 39.9, 116.4).id, 'beijing');
  assert.equal(findCityByPoint(contract.cities, 0, 0), null);

  // 南京东路/南京西路/苏州河是上海路名，不按契约城市「南京/苏州」误判。
  assert.equal(detectCityMentions('南京东路百联ZX创趣场', contract, { targetCityId: 'shanghai' }).length, 0);
  assert.equal(detectCityMentions('苏州河畔 明日方舟', contract, { targetCityId: 'shanghai' }).length, 0);
  assert.equal(detectCityMentions('苏州中心 明日方舟', contract, { targetCityId: 'shanghai' })[0].city_id, 'suzhou');
  assert.equal(SHANGHAI_ROAD_PATTERN.test('南京东路'), true);

  // 上海目标下，其余 20 城契约城市（含原 crossCity 词表外的昆明/天津等）出现即跨城排除。
  for (const name of ['昆明', '天津', '西安', '重庆', '乌鲁木齐']) {
    const target = analyzeLead(lead(`${name} 明日方舟 54.0 到货`), { config: CONFIG, stores: STORES });
    assert.equal(target.decision, 'exclude', name);
    assert.ok(target.reasons.includes('cross_city'), name);
  }
  // 同时提上海与其他契约城市：不当作上海候选，转待核。
  const mixed = analyzeLead(lead('上海 北京 百联ZX创趣场 AKIBA GO 明日方舟 54.0 到货'), {
    config: CONFIG,
    stores: STORES,
  });
  assert.equal(mixed.decision, 'verify');
  assert.ok(mixed.reasons.includes('cross_city_mention'));
  // 北京目标：上海门店不误归北京；北京本地合成门店可成为候选。
  const bjLead = analyzeLead(lead('上海 百联ZX创趣场 AKIBA GO 明日方舟 54.0 到货'), {
    city: 'beijing',
    config: CONFIG,
    stores: [...STORES, beijingStore],
  });
  assert.equal(bjLead.decision, 'exclude');
  assert.ok(bjLead.reasons.includes('cross_city'));
  const local = analyzeLead(lead('北京 王府井 样例店 明日方舟 通行认证54.0 到货'), {
    city: 'beijing',
    config: CONFIG,
    stores: [...STORES, beijingStore],
  });
  assert.equal(local.decision, 'candidate');
  assert.deepEqual(local.evidence.stores.map((s) => s.id), [beijingId]);
  assert.ok(local.evidence.places.includes('王府井'));
  assert.equal(local.city, 'beijing');
});

test('人工线索校验：URL 净化仅限公开无参链接、字段白名单、日期、同分店证据与转载降级', () => {
  const note = 'https://www.xiaohongshu.com/explore/0123456789abcdef01234567';
  const ok = sanitizeSourceUrl(note);
  assert.equal(ok.ok, true);
  assert.equal(ok.source_key, 'xhs:0123456789abcdef01234567');
  assert.equal(sanitizeSourceUrl(`${note}?xsec_token=fixture`).reason, 'tracking_params_not_accepted');
  assert.equal(sanitizeSourceUrl(note.replace('0123456789abcdef01234567', 'user-name')).reason, 'xhs_path_not_accepted');
  assert.equal(sanitizeSourceUrl('https://www.xiaohongshu.com/user/profile/1').reason, 'xhs_path_not_accepted');
  assert.equal(sanitizeSourceUrl('http://www.xiaohongshu.com/explore/0123456789abcdef01234567').reason, 'non_https_source_url');
  assert.equal(sanitizeSourceUrl('https://xhslink.com/a').reason, 'short_link_not_accepted');
  assert.equal(sanitizeSourceUrl('https://user:pw@example.invalid/a').reason, 'credentials_in_url');
  assert.equal(sanitizeSourceUrl('https://example.invalid:8443/a').reason, 'non_standard_port');
  assert.equal(sanitizeSourceUrl('https://mp.weixin.qq.com/s/abcdefgh123').source_key, 'wechat:abcdefgh123');
  assert.equal(sanitizeSourceUrl('https://weibo.com/u/1?utm_source=x').ok, true);
  const weibo = sanitizeSourceUrl('https://weibo.com/u/1?a=1&b=2');
  assert.equal(weibo.ok, true);
  assert.equal(weibo.manual_platform, true);
  assert.ok(weibo.source_key.startsWith('url:'));
  assert.ok(!JSON.stringify(weibo).includes('https://'));

  const good = validateManualLead(
    { manual: true, source_url: note, observed_at: '2026-12-20', store_evidence: { store_id: 'store-sh-051', city: 'shanghai' } },
    { today: '2026-12-30' }
  );
  assert.equal(good.manual, true);
  assert.deepEqual(good.reasons, []);
  assert.deepEqual(good.evidence, { store_id: 'store-sh-051', city: 'shanghai' });
  assert.equal(good.source_key, 'xhs:0123456789abcdef01234567');

  const forbidden = validateManualLead({ manual: true, source_url: note, observed_at: '2026-12-20', phone: 'x', raw_text: 'y', kind: 'player' });
  assert.ok(forbidden.reasons.includes('manual_forbidden_field'));
  assert.equal(validateManualLead({ manual: true, source_url: note, observed_at: '2026-02-30' }).reasons.includes('manual_invalid_observed_at'), true);
  assert.equal(validateManualLead({ manual: true, source_url: note, observed_at: '2026-12-31' }, { today: '2026-12-30' }).reasons.includes('future_observed_at'), true);
  assert.equal(validateManualLead({ manual: true, observed_at: '2026-12-20' }).reasons.includes('manual_missing_source_url'), true);
  assert.equal(validateManualLead({ manual: true, source_url: note, observed_at: '2026-12-20', store_evidence: { store_id: '' } }).reasons.includes('store_evidence_missing_store'), true);
  assert.equal(validateManualLead({ manual: true, source_url: note, observed_at: '2026-12-20', store_evidence: { store_id: 'x', extra: 'y' } }).reasons.includes('store_evidence_unknown_field'), true);
  assert.equal(validateManualLead({ kind: 'player', text: '普通线索' }).manual, false);

  // 人工录入不合格不得成为候选；带同分店证据在文本未写店名时可补齐锚点。
  const badManual = analyzeLead(
    { manual: true, kind: 'player', observed_at: '2026-12-20', source_url: `${note}?xsec_token=fixture`, text: '上海 百联ZX创趣场 明日方舟 54.0 到货' },
    { config: CONFIG, stores: STORES }
  );
  assert.equal(badManual.decision, 'exclude');
  assert.ok(badManual.reasons.includes('manual_entry_invalid'));
  const withEvidence = analyzeLead(
    { manual: true, kind: 'player', observed_at: '2026-12-20', source_url: note, store_evidence: { store_id: 'store-sh-051' }, text: '明日方舟 54.0 到货' },
    { config: CONFIG, stores: STORES, today: '2026-12-30' }
  );
  assert.deepEqual(withEvidence.evidence.stores.map((s) => s.id), ['store-sh-051']);
  assert.ok(withEvidence.reasons.includes('store_evidence_only_manual_confirm'));
  assert.equal(withEvidence.decision, 'verify');
  const wrongEvidence = analyzeLead(
    { manual: true, kind: 'player', observed_at: '2026-12-20', source_url: note, store_evidence: { store_id: unusedStoreId('bj') }, text: '上海 百联ZX创趣场 明日方舟 54.0 到货' },
    { config: CONFIG, stores: STORES }
  );
  assert.equal(wrongEvidence.decision, 'verify');
  assert.ok(wrongEvidence.reasons.includes('store_evidence_store_not_in_city'));

  // 转载/转发官方措辞不算独立官方来源，且保留人工核查。
  assert.equal(classifySourceAuthority({ kind: 'announcement' }), 'official');
  assert.equal(classifySourceAuthority({ kind: 'announcement' }, { repostWording: { copied_official: true } }), 'community');
  assert.equal(classifySourceAuthority({ source_channel: 'community', kind: 'announcement' }), 'community');
  assert.deepEqual(analyzeRepostWording('转载官方公告'), { repost: true, copied_official: true });
  const repost = analyzeLead(lead('转载官方公告 上海 百联ZX创趣场 明日方舟 54.0 到货', { kind: 'announcement' }), {
    config: CONFIG,
    stores: STORES,
  });
  assert.equal(repost.source_authority, 'community');
  assert.ok(repost.reasons.includes('repost_wording_needs_manual'));

  // 脱敏：正文不回显原文/URL 参数/用户标识/手机号，输出只含规范化 key。
  const redacted = analyzeLead(
    lead(`上海 百联ZX创趣场 AKIBA GO 明日方舟 54.0 到货 ${note}?xsec_token=fixture @some_user 13800138000`),
    { config: CONFIG, stores: STORES }
  );
  const serialized = JSON.stringify(redacted);
  assert.ok(!serialized.includes('xsec_token'));
  assert.ok(!serialized.includes('@some_user'));
  assert.ok(!serialized.includes('13800138000'));
  assert.ok(!serialized.includes('https://'));
  assert.equal(leadSourceKey({ note_url: note }), 'xhs:0123456789abcdef01234567');
  assert.equal(normalizeSourceKey(' XHS:ABCDEFABCDEFABCDEFABCDEF '), 'xhs:abcdefabcdefabcdefabcdef');

  // 内容指纹与候选新词仅作人工复核提示。
  assert.equal(contentFingerprint('世界 话题 #明日方舟#'), contentFingerprint('世界话题明日方舟'));
  const candidates = extractCandidateTerms([{ text: '61.0 盒 61期 #新话题# 示例潮玩 示例广场' }], { boxes: ['54.0'], terms: [], places: [], stores: [] });
  assert.ok(candidates.every((c) => c.needs_human_review === true));
  assert.ok(candidates.some((c) => c.type === 'uncataloged_box' && c.term === '61.0'));
  assert.ok(candidates.some((c) => c.type === 'hashtag' && c.term === '新话题'));
  assert.ok(candidates.some((c) => c.type === 'place_or_mall_like' && c.term === '示例广场'));
});

test('多城队列与覆盖摘要：按目标城市读取目标，未知城市报错，不写 data/', () => {
  for (const city of CITIES) {
    const queue = buildRecheckQueue({ city: city.id, config: CONFIG, now: '2026-12-29T00:00:00Z' });
    assert.equal(queue.city, city.id);
    assert.deepEqual(queue.queue.map((q) => q.kind), ['announcement', 'mall', 'player']);
    assert.ok(queue.queue.every((q) => q.city === city.id && q.city_name === city.name));
  }
  const dirCounts = countStoreFilesByCity();
  const hzContractCity = CITIES.find((c) => c.id === 'hangzhou');
  const hzActual = dirCounts.byCity.get('hangzhou') || 0;
  const hzCov = buildCityCoverage(
    [lead('杭州 明日方舟 通行认证54.0 到货')],
    { city: 'hangzhou', stores: STORES, now: '2026-12-29' }
  );
  assert.equal(hzCov.summary.city, 'hangzhou');
  assert.equal(hzCov.summary.city_name, '杭州');
  assert.equal(hzCov.summary.target, hzContractCity.target);
  assert.equal(hzCov.summary.stores_in_data, hzActual);
  assert.equal(hzCov.summary.target_gap, Math.max(0, hzContractCity.target - hzActual));
  assert.equal(hzCov.summary.contract_source, 'file');
  assert.equal(STORES.filter((s) => s.city === 'hangzhou').length, hzActual);
  // 杭州已不是空城时，缺口按目标与实际目录计数动态计算；扩店后两家数同步。
  if (hzActual < hzContractCity.target) {
    const expectedGap = hzContractCity.target - hzActual;
    assert.ok(hzCov.gaps.some((g) => g.type === 'store_target_gap' && g.count === expectedGap && g.current === hzActual));
    assert.ok(hzCov.next_actions.some((a) => a.includes(`门店缺口 ${expectedGap} 家`)));
  } else {
    assert.ok(!hzCov.gaps.some((g) => g.type === 'store_target_gap'));
  }

  // 独立空城 fixture：合成空城无门店时保护空城契约（0 家、目标缺口 20、提示文案）。
  const fixtureCity = { id: 'fixtureempty', name: '夹具空城', prefix: 'fq', bounds: [80, 20, 81, 21], target: 20 };
  const fixtureStores = [{ id: 'store-sh-001', name: '夹具上海店', city: 'shanghai' }];
  const emptyCov = buildCityCoverage(
    [lead('夹具空城 明日方舟 通行认证54.0 到货')],
    { city: 'fixtureempty', stores: fixtureStores, cities: [...CITIES, fixtureCity], now: '2026-12-29' }
  );
  assert.equal(emptyCov.summary.city, 'fixtureempty');
  assert.equal(emptyCov.summary.city_name, '夹具空城');
  assert.equal(emptyCov.summary.target, 20);
  assert.equal(emptyCov.summary.stores_in_data, 0);
  assert.equal(emptyCov.summary.target_gap, 20);
  assert.equal(emptyCov.summary.contract_source, 'provided');
  assert.ok(emptyCov.gaps.some((g) => g.type === 'store_target_gap' && g.count === 20 && g.current === 0));
  assert.ok(emptyCov.next_actions.some((a) => a.includes('门店缺口 20 家')));

  const sh = buildCityCoverage([lead('上海 百联ZX创趣场 AKIBA GO 明日方舟 54.0 到货')], { stores: STORES, now: '2026-12-29' });
  assert.equal(sh.summary.city, 'shanghai');
  assert.equal(sh.summary.target, CITIES.find((c) => c.id === 'shanghai').target);
  assert.equal(sh.summary.stores_in_data, dirCounts.byCity.get('shanghai') || 0);
  assert.ok(sh.summary.stores_in_data > 0);

  // 自定义配置应被用作城市词表基础，不被默认配置覆盖。
  const custom = {
    ...CONFIG,
    places: [{ id: 'custom', type: 'mall', canonical: '自定义商场', aliases: ['自定义'], malls: [], stores: [] }],
    context: { ...CONFIG.context },
  };
  const ctx = resolveCityContext({ city: 'shanghai', config: custom });
  assert.equal(ctx.config.places[0].canonical, '自定义商场');
  const customResult = analyzeLead(lead('自定义商场 明日方舟 54.0 到货'), { config: custom, stores: [] });
  assert.ok(customResult.evidence.places.includes('自定义商场'));
  assert.equal(customResult.decision, 'candidate');
});

test('盒号边界与批次去重：149期不误命中49期；无 note_url 时也用 source_key 去重', () => {
  const out = analyzeLead(lead('上海 百联ZX创趣场 明日方舟 149期 149.0 到货'), { config: CONFIG, stores: STORES });
  assert.deepEqual(out.evidence.box_nos, []);
  const exact = analyzeLead(lead('上海 百联ZX创趣场 明日方舟 通行证 49期 到货'), { config: CONFIG, stores: STORES });
  assert.deepEqual(exact.evidence.box_nos, ['49期']);
  assert.ok(exact.reasons.includes('box_not_in_catalog'));
  const batch = analyzeBatch(
    [
      lead('上海 百联ZX创趣场 AKIBA GO 明日方舟 54.0 到货', { source_key: 'xhs:0123456789abcdef01234567' }),
      lead('上海 百联ZX创趣场 AKIBA GO 明日方舟 54.0 到货', { source_key: ' XHS:0123456789ABCDEF01234567 ' }),
    ],
    { config: CONFIG, stores: STORES }
  );
  assert.equal(batch.counts.candidate, 1);
  assert.equal(batch.counts.verify, 1);
  assert.ok(batch.results[1].reasons.includes('same_source_duplicate'));
});

test('CLI 多城：不传 --city 保持上海兼容，--city 输出对应城市计划/队列/分析', () => {
  const legacy = JSON.parse(runCli(['plan', '--district', '人广', '--max', '5']));
  assert.equal(legacy.city, 'shanghai');
  assert.equal(legacy.count, 5);
  const bj = JSON.parse(runCli(['plan', '--city', 'beijing', '--brand', '三月兽', '--max', '5']));
  assert.equal(bj.city, 'beijing');
  assert.equal(bj.city_name, '北京');
  assert.equal(bj.count, 5);
  const queue = JSON.parse(runCli(['queue', '--city', 'shenzhen', '--now', '2026-12-29T00:00:00Z']));
  assert.equal(queue.city, 'shenzhen');
  assert.equal(queue.queue.length, 3);
  const samples = JSON.parse(runCli(['analyze', '--samples', '--city', 'shanghai']));
  assert.equal(samples.city, 'shanghai');
  assert.equal(samples.counts.total, 4);
  const shanghaiOnly = JSON.parse(runCli(['analyze', '--samples', '--city', 'beijing']));
  assert.equal(shanghaiOnly.city, 'beijing');
  assert.equal(shanghaiOnly.counts.total, 0);
  // 脚本内不得联网/抓取，也不得引用自动发现模块或写数据文件。
  for (const rel of [
    'scripts/research/xhs-keywords.mjs',
    'scripts/research/xhs-cities.mjs',
    'scripts/research/xhs-intake.mjs',
  ]) {
    const source = fs.readFileSync(path.join(ROOT, rel), 'utf8');
    assert.ok(!/fetch\(|https\.get|http\.get|require\(['"]https|from ['"]node:https|from ['"]node:http/.test(source), rel);
    assert.ok(!/writeFileSync|appendFileSync|createWriteStream/.test(source), rel);
    assert.ok(!/follow\.mjs|source-follow\.mjs|follow-sources\.json/.test(source), rel);
  }
});
