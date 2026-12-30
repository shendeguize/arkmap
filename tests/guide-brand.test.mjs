import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const GUIDE_SOURCE = fs.readFileSync(path.join(ROOT, 'review/guide-data.js'), 'utf8');
const GUIDE_JS = fs.readFileSync(path.join(ROOT, 'review/guide.js'), 'utf8');
const CSS = fs.readFileSync(path.join(ROOT, 'review/guide.css'), 'utf8');
const REAL_CITY = JSON.parse(fs.readFileSync(path.join(ROOT, 'miniprogram/data/cities/shanghai.json'), 'utf8'));
const REAL_CATALOG = JSON.parse(fs.readFileSync(path.join(ROOT, 'miniprogram/data/catalog/boxes.json'), 'utf8'));
const REAL_MANIFEST = JSON.parse(fs.readFileSync(path.join(ROOT, 'miniprogram/data/manifest.json'), 'utf8'));
const OBS_016 = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/observations/obs-sh-016.json'), 'utf8'));
const BASE = 'https://example.test/arkmap/review/';
const DATA_BASE = 'https://example.test/arkmap/review/map-data/';

function clone(v) { return JSON.parse(JSON.stringify(v)); }
function makeStorage() {
  const map = new Map();
  return { getItem: (k) => (map.has(k) ? map.get(k) : null), setItem: (k, v) => map.set(k, String(v)), removeItem: (k) => map.delete(k) };
}
function loadGuide(routes) {
  const storage = makeStorage();
  const fetchImpl = (url) => {
    const rel = url.startsWith(DATA_BASE) ? url.slice(DATA_BASE.length) : url;
    const route = routes && Object.prototype.hasOwnProperty.call(routes, rel) ? routes[rel] : undefined;
    if (route === undefined) return Promise.reject(new Error('offline'));
    return Promise.resolve({ ok: true, status: 200, json: async () => clone(route) });
  };
  const window = { document: { baseURI: BASE }, localStorage: storage, ARKMAP_GUIDE_TIMEOUT_MS: 120, ARKMAP_GUIDE_OPTIONAL_GRACE_MS: 15 };
  const run = new Function('window', 'document', 'localStorage', 'fetch', 'URL', 'AbortController', 'setTimeout', 'clearTimeout', GUIDE_SOURCE);
  run(window, window.document, storage, fetchImpl, URL, AbortController, setTimeout, clearTimeout);
  return window.ArkData;
}
const routes = () => ({ 'manifest.json': REAL_MANIFEST, 'cities/shanghai.json': REAL_CITY, 'catalog/boxes.json': REAL_CATALOG });

test('品牌公告受控识别：仅 013~016 同店同日同来源同类型，其他与篡改均不命中', () => {
  const ArkData = loadGuide(routes());
  const byId = new Map(REAL_CITY.observations.map((o) => [o.id, o]));
  byId.set('obs-sh-016', OBS_016);
  for (const id of ['obs-sh-013', 'obs-sh-014', 'obs-sh-015', 'obs-sh-016']) {
    assert.equal(ArkData.isBrandAnnouncement(byId.get(id)), true, id);
  }
  assert.equal(ArkData.isBrandAnnouncement(byId.get('obs-sh-018')), false, '54.0 商场公告不得被判为品牌公告');
  assert.equal(ArkData.isBrandAnnouncement(byId.get('obs-sh-020')), false, '真实投稿不得被判为品牌公告');
  assert.equal(ArkData.isBrandAnnouncement(byId.get('obs-sh-001')), false);
  const base = clone(byId.get('obs-sh-013'));
  assert.equal(ArkData.isBrandAnnouncement({ ...base, id: 'obs-sh-999' }), false, '未知 ID 不得命中');
  assert.equal(ArkData.isBrandAnnouncement({ ...base, store_id: 'store-sh-028' }), false, '跨店不得命中');
  assert.equal(ArkData.isBrandAnnouncement({ ...base, observed_at: '2026-08-30' }), false, '改日期不得命中');
  assert.equal(ArkData.isBrandAnnouncement({ ...base, source_url: 'https://example.test/other' }), false, '改来源不得命中');
  assert.equal(ArkData.isBrandAnnouncement({ ...base, source_type: 'web_note' }), false, '改类型不得命中');
});

test('品牌公告不计为门店盒号/最近目击：52.0 检索不命中 001/028/048，54.0 仍命中 051/054', async () => {
  const ArkData = loadGuide(routes());
  const data = await ArkData.load();
  const ids = (q) => ArkData.search(data, q).map((s) => s.id).sort();
  assert.deepEqual(ids('52.0'), [], '52.0 仅为品牌公告，不得命中门店');
  assert.deepEqual(ids('盒号 52.0'), []);
  assert.deepEqual(ids('通行证 52'), []);
  assert.deepEqual(ids('54.0'), ['store-sh-051', 'store-sh-054']);
  assert.ok(ids('通行证').includes('store-sh-028'), '028 独立 product_types=pass 仍可命中');
  assert.ok(ids('三月兽').includes('store-sh-001'));
});

test('合成正例：非品牌记录保持检索；品牌公告存在时仅有同店真实分店盒号记录才保留关联', async () => {
  const city = clone(REAL_CITY);
  const brand = { 'obs-sh-013': true, 'obs-sh-014': true, 'obs-sh-015': true, 'obs-sh-016': true };
  const obs = city.observations.filter((o) => !brand[o.id]);
  city.observations = obs;
  city.stores = city.stores.map((st) => (st.id === 'store-sh-001' ? { ...st, box_ids: ['box-pass-52'] } : st));
  city.observation_count = obs.length;
  const withoutBrand = loadGuide({ ...routes(), 'cities/shanghai.json': city });
  const plain = await withoutBrand.load();
  assert.ok(withoutBrand.search(plain, '52.0').some((s) => s.id === 'store-sh-001'), '无品牌公告时原有盒号关联检索保持');
  assert.ok(withoutBrand.search(plain, '54.0').some((s) => s.id === 'store-sh-051'));

  const withBrand = clone(REAL_CITY);
  withBrand.observations.push(OBS_016);
  withBrand.observation_count = withBrand.observations.length;
  const ArkData = loadGuide({ ...routes(), 'cities/shanghai.json': withBrand });
  const data = await ArkData.load();
  assert.ok(ArkData.search(data, '54.0').some((s) => s.id === 'store-sh-051'), '真实 54.0 不受影响');
});

test('前端契约：品牌公告独立标注、卡片不计分店目击、样式存在', () => {
  assert.match(GUIDE_JS, /isBrandAnnouncement/);
  assert.match(GUIDE_JS, /品牌公告 · 未证实本店到货/);
  assert.match(GUIDE_JS, /未证实本店到货（不计分店目击）/);
  assert.match(GUIDE_JS, /branchObservationsForStore/);
  assert.match(GUIDE_JS, /brandObservationsForStore/);
  assert.match(GUIDE_JS, /brand-obs/);
  assert.match(CSS, /\.tag\.brand-tag/);
  assert.match(CSS, /\.card-obs\.brand-obs/);
  assert.match(CSS, /\.obs-brand-note/);
  assert.ok(!/innerHTML/.test(GUIDE_JS));
});

test('头部标签区分：方舟状态“方舟待核实”与门店核验“门店已核实”不歧义，底层枚举不变', () => {
  // 头部展示层：未知方舟状态带“方舟”前缀，已核门店带“门店”定语；底层 LEVEL_LABELS/VERIFY_LABELS 枚举保持原值。
  assert.match(GUIDE_JS, /unknown:\s*'方舟相关度待核实'/, '底层方舟枚举保持不变');
  assert.match(GUIDE_JS, /reviewed:\s*'已核实'/, '底层核验枚举保持不变');
  assert.match(GUIDE_JS, /return !label \|\| label === '方舟相关度待核实' \? '方舟待核实' : label;/);
  assert.match(GUIDE_JS, /return label === '已核实' \? '门店已核实' : label;/);
  // 仅展示层改写，不改变筛选/排序枚举。
  assert.match(GUIDE_JS, /var LEVEL_ORDER = \{ main: 0, many: 1, some: 2, unknown: 3, formerly: 4, none: 5 \};/);
});
