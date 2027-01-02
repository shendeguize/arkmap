import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const [GUIDE_DATA, GUIDE_JS, HTML, CSS] = ['review/guide-data.js', 'review/guide.js', 'review/index.html', 'review/guide.css'].map(read);
const REAL_CITY = JSON.parse(read('miniprogram/data/cities/shanghai.json'));
const REAL_CATALOG = JSON.parse(read('miniprogram/data/catalog/boxes.json'));
const BASE = 'https://example.test/arkmap/review/';
const NATIONAL = BASE + 'web-map-data/';
const VERSION = REAL_CITY.version;
const clone = (v) => JSON.parse(JSON.stringify(v));

// 最小 DOM：覆盖 guide.js 初始化、全国搜索、筛选、排序与空态所需 API。
function makeDom() {
  const byId = {}, docListeners = {};
  function El(tag) {
    Object.assign(this, { tagName: tag.toUpperCase(), childNodes: [], parentNode: null, attrs: {}, listeners: {}, style: {}, _text: '', value: '', href: '', scrollTop: 0 });
  }
  const p = El.prototype;
  const def = (k, get, set) => Object.defineProperty(p, k, { get, set });
  def('id', function () { return this.attrs.id || ''; }, function (v) { this.attrs.id = String(v); byId[v] = this; });
  def('className', function () { return this.attrs.class || ''; }, function (v) { this.attrs.class = String(v); });
  def('classList', function () {
    const el = this, has = (n) => el.className.split(/\s+/).includes(n);
    return {
      add: (...ns) => ns.forEach((n) => { if (!has(n)) el.className = (el.className + ' ' + n).trim(); }),
      remove: (...ns) => { el.className = el.className.split(/\s+/).filter((c) => c && !ns.includes(c)).join(' '); },
      toggle(n, f) { const on = f === undefined ? !has(n) : !!f; on ? this.add(n) : this.remove(n); return on; },
      contains: has,
    };
  });
  for (const k of ['hidden', 'disabled']) def(k, function () { return k in this.attrs; }, function (v) { if (v) this.attrs[k] = ''; else delete this.attrs[k]; });
  def('firstChild', function () { return this.childNodes[0] || null; });
  def('textContent', function () { return this.childNodes.length ? this.childNodes.map((c) => c.textContent).join('') : this._text; }, function (v) { this.childNodes.forEach((c) => { c.parentNode = null; }); this.childNodes = []; this._text = String(v); });
  Object.assign(p, {
    setAttribute(k, v) { this.attrs[k] = String(v); },
    getAttribute(k) { return k in this.attrs ? this.attrs[k] : null; },
    removeAttribute(k) { delete this.attrs[k]; },
    appendChild(c) {
      if (c.tagName === '#FRAGMENT') { c.childNodes.slice().forEach((x) => this.appendChild(x)); c.childNodes = []; return c; }
      if (c.parentNode) c.parentNode.removeChild(c);
      c.parentNode = this; this.childNodes.push(c); return c;
    },
    removeChild(c) { const i = this.childNodes.indexOf(c); if (i >= 0) { this.childNodes.splice(i, 1); c.parentNode = null; } return c; },
    contains(n) { for (; n; n = n.parentNode) if (n === this) return true; return false; },
    addEventListener(t, fn) { (this.listeners[t] || (this.listeners[t] = [])).push(fn); },
    dispatchEvent(ev) {
      ev.target = ev.target || this; ev.preventDefault = ev.preventDefault || (() => {}); ev.stopPropagation = ev.stopPropagation || (() => {});
      for (const fn of (this.listeners[ev.type] || []).slice()) fn.call(this, ev); return true;
    },
    click() { if (!this.disabled) this.dispatchEvent({ type: 'click' }); },
    focus() { doc._active = this; },
    select() {},
    matches(sel) { return sel.split(',').some((s) => match(this, s.trim())); },
    closest(sel) { for (let n = this; n; n = n.parentNode) if (n.matches(sel)) return n; return null; },
    querySelectorAll(sel) { const out = [], walk = (n) => { for (const c of n.childNodes) { if (c.tagName[0] !== '#' && c.matches(sel)) out.push(c); walk(c); } }; walk(this); return out; },
    querySelector(sel) { return this.querySelectorAll(sel)[0] || null; },
  });
  function match(node, sel) {
    if (!sel || node.tagName[0] === '#') return false;
    const tag = /^[a-zA-Z]+/.exec(sel);
    if (tag && node.tagName !== tag[0].toUpperCase()) return false;
    for (const m of sel.matchAll(/\.([\w-]+)/g)) if (!node.classList.contains(m[1])) return false;
    for (const m of sel.matchAll(/#([\w-]+)/g)) if (node.id !== m[1]) return false;
    for (const m of sel.matchAll(/\[([\w-]+)(?:="([^"]*)")?\]/g)) { const v = node.getAttribute(m[1]); if (v === null || (m[2] !== undefined && v !== m[2])) return false; }
    return !sel.replace(/\[[^\]]*\]|\.[\w-]+|#[\w-]+/g, '').trim();
  }
  const doc = {
    title: '', baseURI: BASE, _active: null,
    get activeElement() { return doc._active || doc.body; },
    getElementById: (id) => byId[id] || null,
    createElement: (t) => new El(t), createElementNS: (ns, t) => new El(t),
    createTextNode: (t) => { const n = new El('#text'); n._text = String(t); return n; },
    createDocumentFragment: () => new El('#fragment'),
    querySelector: (s) => doc.body.querySelector(s), querySelectorAll: (s) => doc.body.querySelectorAll(s),
    contains: (n) => Boolean(n) && doc.body.contains(n),
    addEventListener: (t, fn) => (docListeners[t] || (docListeners[t] = [])).push(fn),
    execCommand: () => false,
  };
  doc.body = new El('body'); doc.documentElement = doc.scrollingElement = new El('html');
  const app = new El('div'), controls = new El('div');
  app.className = 'app'; controls.className = 'controls'; app.appendChild(controls);
  for (const m of HTML.matchAll(/<([a-zA-Z0-9-]+)([^>]*)>/g)) {
    const id = /\bid="([^"]+)"/.exec(m[2]);
    if (!id) continue;
    const el = new El(m[1]); el.id = id[1];
    if (/(^|\s)hidden(\s|=|$)/.test(m[2])) el.hidden = true;
    app.appendChild(el);
  }
  doc.body.appendChild(app);
  return doc;
}

const makeStore = (id, city, mall, address, extra = {}) => ({
  id, name: `门店${id}`, city, city_name: city === 'shanghai' ? '上海' : '杭州', mall, floor: 'B1', address,
  latitude: 30.25, longitude: 120.16, coordinate_precision: 'mall', status: 'open', arknights_level: 'some',
  product_types: ['official_goods'], verification: 'reviewed', last_verified_at: '2026-12-30',
  updated_at: '2026-12-30T00:00:00Z', source_count: 1, observation_count: 0, box_ids: [], ...extra,
});
const cityPackage = (id, name, stores, observations = []) => ({
  city: id, city_name: name, version: VERSION, generated_at: '2026-12-31T00:00:00Z',
  updated_at: '2026-12-30T06:00:00Z', store_count: stores.length, observation_count: observations.length,
  stores, observations,
});

// 杭州合成包：控制相关度/商品/核对日期/核实状态/排序，便于验证全国筛选与排序。
// 日期相对北京时间今天生成，避免测试随真实时钟失效。
const BEIJING_OFFSET_MS = 8 * 60 * 60 * 1000;
const dayOffset = (days) => new Date(Date.now() + BEIJING_OFFSET_MS - days * 86400000).toISOString().slice(0, 10);
const TODAY = dayOffset(0);
const DAY1 = dayOffset(1);
const DAY10 = dayOffset(10);
const DAY40 = dayOffset(40);
const HZ_STORES = [
  makeStore('store-hz-001', 'hangzhou', '杭州湖滨银泰', '杭州市上城区1号', {
    arknights_level: 'main', product_types: ['pass', 'official_goods'], verification: 'reviewed',
    last_verified_at: TODAY, updated_at: TODAY + 'T10:00:00Z',
  }),
  makeStore('store-hz-002', 'hangzhou', '杭州大悦城', '杭州市拱墅区2号', {
    arknights_level: 'none', product_types: ['second_hand'], verification: 'community-reported',
    last_verified_at: DAY40, updated_at: dayOffset(2) + 'T10:00:00Z',
  }),
  makeStore('store-hz-003', 'hangzhou', '杭州万象城', '杭州市江干区3号', {
    arknights_level: 'some', product_types: ['official_goods'], verification: 'corroborated',
    last_verified_at: DAY1, updated_at: dayOffset(1) + 'T10:00:00Z',
  }),
  makeStore('store-hz-004', 'hangzhou', '杭州萧山万象汇', '杭州市萧山区4号', {
    arknights_level: 'formerly', product_types: ['blind_box'], verification: 'reviewed',
    last_verified_at: DAY10, updated_at: TODAY + 'T23:00:00Z',
  }),
];
const HZ_OBS = [
  { id: 'obs-hz-001', store_id: 'store-hz-001', observed_at: TODAY, source_type: 'web_note', source_url: 'https://example.test/a', product_types: ['official_goods'], box_ids: [] },
];

function buildRoutes() {
  return {
    'index.json': { version: VERSION, cities: [
      { id: 'shanghai', name: '上海', prefix: 'sh', bounds: [120.8, 30.6, 122.2, 31.9], target: 100, count: REAL_CITY.stores.length },
      { id: 'hangzhou', name: '杭州', prefix: 'hz', bounds: [118.3, 29.1, 120.8, 30.6], target: 20, count: HZ_STORES.length },
    ] },
    'cities/shanghai.json': REAL_CITY,
    'cities/hangzhou.json': cityPackage('hangzhou', '杭州', HZ_STORES, HZ_OBS),
    'catalog/boxes.json': REAL_CATALOG,
  };
}

function createPage(search = '?city=shanghai', failRels = []) {
  const doc = makeDom(), storeMap = new Map();
  const data = buildRoutes();
  const failSet = new Set(failRels);
  const storage = {
    getItem: (k) => (storeMap.has(k) ? storeMap.get(k) : null),
    setItem: (k, v) => storeMap.set(k, String(v)),
    removeItem: (k) => storeMap.delete(k),
  };
  const location = { pathname: '/arkmap/review/index.html', search, hash: '', origin: 'https://example.test', href: BASE + search, replace() {} };
  const setUrl = (u) => { const n = new URL(u, BASE + location.search); Object.assign(location, { pathname: n.pathname, search: n.search, hash: n.hash, href: n.href }); };
  const history = { pushState: (s, t, u) => setUrl(u), replaceState: (s, t, u) => setUrl(u) };
  const winListeners = {};
  const window = {
    document: doc, localStorage: storage, ARKMAP_GUIDE_TIMEOUT_MS: 1000, ARKMAP_GUIDE_OPTIONAL_GRACE_MS: 15,
    scrollTo() {}, prompt() {}, _listeners: winListeners,
    addEventListener: (t, fn) => (winListeners[t] || (winListeners[t] = [])).push(fn),
  };
  const fetchImpl = (url) => {
    const rel = url.startsWith(NATIONAL) ? url.slice(NATIONAL.length) : null;
    if (rel === null || failSet.has(rel) || !Object.prototype.hasOwnProperty.call(data, rel)) return Promise.reject(new Error('offline'));
    const value = data[rel];
    return Promise.resolve({ ok: true, status: 200, async json() { return clone(value); } });
  };
  const Option = function (text, value) { const o = doc.createElement('option'); o.textContent = String(text); o.value = value; return o; };
  const deps = ['window', 'document', 'localStorage', 'fetch', 'URL', 'AbortController', 'setTimeout', 'clearTimeout', 'location', 'history', 'navigator', 'Option', 'console'];
  const values = [window, doc, storage, fetchImpl, URL, AbortController, setTimeout, clearTimeout, location, history, {}, Option, console];
  for (const src of [GUIDE_DATA, GUIDE_JS]) new Function(...deps, src)(...values);
  const el = (id) => doc.getElementById(id);
  const cards = () => el('store-list').querySelectorAll('.store-card');
  const nationalCards = () => el('national-list').querySelectorAll('.national-card');
  const waitFor = async (pred, label) => {
    for (let i = 0; i < 400; i += 1) {
      try { if (pred()) return; } catch (e) { /* retry */ }
      await new Promise((r) => setTimeout(r, 5));
    }
    throw new Error('等待超时：' + label);
  };
  const searchFor = async (q) => {
    const input = el('q');
    input.value = q;
    input.dispatchEvent({ type: 'input', target: input });
  };
  const change = (id, value) => { const n = el(id); n.value = value; n.dispatchEvent({ type: 'change', target: n }); };
  const waitLoaded = async (expected) => {
    await waitFor(() => cards().length === expected && el('state-loading').hidden, '门店列表加载');
  };
  const nationalIds = () => nationalCards().map((c) => c.getAttribute('data-id'));
  const urlParams = () => new URLSearchParams(location.search);
  return { el, doc, cards, nationalCards, nationalIds, waitFor, searchFor, waitLoaded, change, urlParams, location, window };
}

test('全国筛选：有目击按分店记录排除品牌公告与旧址历史目击，计数与排序生效', async () => {
  const page = createPage('?city=shanghai');
  await page.waitLoaded(REAL_CITY.stores.length);
  await page.searchFor('上海');
  page.el('national-toggle').click();
  await page.waitFor(() => page.nationalCards().length === REAL_CITY.stores.length, '全国上海结果');

  // 数据层：hasObs 仅统计真实分店记录。
  const res = await page.window.ArkData.national('上海');
  const byId = Object.fromEntries(res.results.map((r) => [r.store.id, r]));
  assert.equal(byId['store-sh-028'].hasObs, false, '仅品牌公告不算分店目击');
  assert.equal(byId['store-sh-042'].hasObs, false, '仅品牌公告不算分店目击');
  assert.equal(byId['store-sh-049'].hasObs, false, '仅旧址历史目击不算分店目击');
  assert.equal(byId['store-sh-001'].hasObs, true, '有真实分店记录');
  const expectedObs = res.results.filter((r) => r.hasObs).length;
  assert.ok(expectedObs > 0 && expectedObs < res.results.length);
  assert.equal(page.el('f-obs-count').textContent, String(expectedObs), '全国模式有目击计数按全国匹配结果');

  page.el('f-obs').click();
  await page.waitFor(() => page.nationalCards().length === expectedObs, '有目击筛选');
  const ids = page.nationalIds();
  assert.ok(!ids.includes('store-sh-028'));
  assert.ok(!ids.includes('store-sh-042'));
  assert.ok(!ids.includes('store-sh-049'));
  const status = page.el('national-status').textContent;
  assert.match(status, new RegExp('全国搜索：' + expectedObs + ' 家门店'));
  assert.match(status, new RegExp('共匹配 ' + res.results.length + ' 家，已按筛选隐藏 ' + (res.results.length - expectedObs) + ' 家'));
  assert.match(status, /有目击/);
  assert.equal(page.urlParams().get('obs'), '1', '有目击写入 URL');
  assert.equal(page.el('filters-count').textContent, '1');
  assert.equal(page.el('filters-count').hidden, false);
  assert.equal(page.el('national-reset-filters').hidden, false);

  // 排序同样作用于全国结果并写入 URL。
  page.change('f-sort', 'verified');
  await page.waitFor(() => page.urlParams().get('sort') === 'verified', '排序写入 URL');
  assert.match(page.el('national-status').textContent, /排序：最近核对/);
  const verifiedDates = page.nationalCards().map((c) => {
    const m = /核对于 (\d{4}-\d{2}-\d{2})/.exec(c.textContent);
    return m ? m[1] : '';
  });
  assert.equal(verifiedDates.length, expectedObs);
  assert.deepEqual(verifiedDates, verifiedDates.slice().sort().reverse(), '最近核对降序');

  // 清除筛选恢复全部匹配结果。
  page.el('national-reset-filters').click();
  await page.waitFor(() => page.nationalCards().length === res.results.length, '清除筛选');
  assert.equal(page.el('f-obs').getAttribute('aria-pressed'), 'false');
  assert.equal(page.el('f-sort').value, '');
  assert.equal(page.urlParams().get('obs'), null);
  assert.equal(page.urlParams().get('sort'), null);
  assert.equal(page.el('national-reset-filters').hidden, true);
});

test('全国筛选：相关度/商品/时效/已核实与排序生效，计数准确', async () => {
  const page = createPage('?city=hangzhou');
  await page.waitLoaded(HZ_STORES.length);
  await page.searchFor('杭州');
  page.el('national-toggle').click();
  await page.waitFor(() => page.nationalCards().length === HZ_STORES.length, '全国杭州结果');
  const all = page.nationalIds().slice().sort();

  // 方舟相关度
  page.change('f-level', 'main');
  await page.waitFor(() => page.nationalCards().length === 1, '相关度筛选');
  assert.deepEqual(page.nationalIds(), ['store-hz-001']);
  assert.match(page.el('national-status').textContent, /1 家门店（共匹配 4 家，已按筛选隐藏 3 家）/);
  assert.equal(page.urlParams().get('level'), 'main');

  // 商品类型（叠加）
  page.change('f-product', 'official_goods');
  await page.waitFor(() => page.nationalCards().length === 1, '商品筛选叠加');
  assert.deepEqual(page.nationalIds(), ['store-hz-001']);
  page.change('f-product', 'pass');
  await page.waitFor(() => page.nationalCards().length === 1, '商品筛选');
  assert.deepEqual(page.nationalIds(), ['store-hz-001']);

  // 时效（7 日内核对：今天与 1 日前命中，10/40 日前排除）
  page.change('f-level', '');
  page.change('f-product', '');
  page.change('f-fresh', '7');
  await page.waitFor(() => page.nationalCards().length === 2, '时效筛选');
  assert.deepEqual(page.nationalIds().slice().sort(), ['store-hz-001', 'store-hz-003']);
  assert.equal(page.urlParams().get('fresh'), '7');

  // 已核实营业（reviewed / corroborated + open + 有核对日期）
  page.change('f-fresh', '');
  page.el('f-verified').click();
  await page.waitFor(() => page.nationalCards().length === 3, '已核实筛选');
  assert.deepEqual(page.nationalIds().slice().sort(), ['store-hz-001', 'store-hz-003', 'store-hz-004']);
  assert.equal(page.urlParams().get('verified'), '1');
  assert.equal(page.el('filters-count').textContent, '1');

  // 排序：最近更新（今天 23:00 > 今天 10:00 > 1 日前 > 2 日前）
  page.el('f-verified').click();
  page.change('f-sort', 'updated');
  await page.waitFor(() => page.nationalCards().length === 4 && page.urlParams().get('sort') === 'updated', '最近更新排序');
  assert.deepEqual(page.nationalIds(), ['store-hz-004', 'store-hz-001', 'store-hz-003', 'store-hz-002']);

  // 叠加多个条件计数正确
  page.change('f-level', 'some');
  await page.waitFor(() => page.nationalCards().length === 1, '叠加条件');
  assert.deepEqual(page.nationalIds(), ['store-hz-003']);
  const status = page.el('national-status').textContent;
  assert.match(status, /1 家门店（共匹配 4 家，已按筛选隐藏 3 家）/);
  assert.match(status, /方舟相关度：有方舟谷/);
  assert.match(status, /排序：最近更新/);
  assert.deepEqual(all, ['store-hz-001', 'store-hz-002', 'store-hz-003', 'store-hz-004']);
});

test('全国模式：商场/区域禁用且不参与筛选，退出全国恢复本城选择', async () => {
  const page = createPage('?city=hangzhou&mall=' + encodeURIComponent('杭州湖滨银泰'));
  await page.waitLoaded(1);
  assert.equal(page.el('f-mall').value, '杭州湖滨银泰');
  assert.equal(page.el('f-mall').disabled, false);
  assert.equal(page.el('national-scope-note').hidden, true);

  await page.searchFor('杭州');
  page.el('national-toggle').click();
  await page.waitFor(() => page.nationalCards().length === HZ_STORES.length, '全国结果不应被本城商场筛掉');
  assert.equal(page.el('f-mall').disabled, true, '全国模式禁用本城商场');
  assert.equal(page.el('f-district').disabled, true, '全国模式禁用本城区域');
  assert.equal(page.el('f-mall').getAttribute('aria-disabled'), 'true');
  assert.equal(page.el('national-scope-note').hidden, false);
  assert.match(page.el('national-scope-note').textContent, /本城专用/);
  assert.equal(page.el('f-mall').value, '', '禁用时界面不显示本城选择');
  assert.equal(page.urlParams().get('mall'), '杭州湖滨银泰', '本城选择保留在状态与 URL 中');

  // 全国模式下即使触发商场/区域 change 也不过滤全国结果。
  page.change('f-mall', '杭州大悦城');
  page.change('f-district', '上城区');
  await page.waitFor(() => page.nationalCards().length === HZ_STORES.length, '商场/区域不参与全国筛选');
  assert.equal(page.urlParams().get('mall'), '杭州湖滨银泰');
  assert.equal(page.urlParams().get('district'), null);

  // 退出全国：恢复本城商场选择与城市筛选结果。
  page.el('national-toggle').click();
  await page.waitFor(() => page.el('national-panel').hidden && page.cards().length === 1, '退出全国恢复本城');
  assert.equal(page.el('f-mall').disabled, false);
  assert.equal(page.el('f-mall').value, '杭州湖滨银泰');
  assert.equal(page.el('f-district').value, '');
  assert.equal(page.el('national-scope-note').hidden, true);
  assert.equal(page.el('result-count').textContent, '1 / 4 家');
  assert.equal(page.cards()[0].getAttribute('data-id'), 'store-hz-001');
  assert.equal(page.el('f-obs-count').textContent, '1', '退出全国恢复本城有目击计数');
});

test('全国筛选全部隐藏：提示被筛选隐藏而非暂无分店记录，可清除筛选恢复', async () => {
  const page = createPage('?city=hangzhou');
  await page.waitLoaded(HZ_STORES.length);
  await page.searchFor('杭州');
  page.el('national-toggle').click();
  await page.waitFor(() => page.nationalCards().length === HZ_STORES.length, '全国结果');
  // 相关度“目前无方舟谷”仅命中 hz-002（无目击），再叠加“有目击”即全部被筛选隐藏。
  page.change('f-level', 'none');
  await page.waitFor(() => page.nationalCards().length === 1, '相关度筛选');
  page.el('f-obs').click();
  await page.waitFor(() => !page.el('national-empty').hidden, '筛选隐藏空态');
  assert.equal(page.nationalCards().length, 0);
  assert.equal(page.el('national-empty-title').textContent, '当前筛选条件下没有显示的门店');
  const sub = page.el('national-empty-sub').textContent;
  assert.match(sub, /共匹配 4 家门店/);
  assert.match(sub, /其中 4 家被当前筛选（有目击 \/ 方舟相关度：目前无方舟谷）隐藏/);
  assert.doesNotMatch(sub, /暂无分店记录/, '有匹配门店但被筛选隐藏不得说成暂无分店记录');
  assert.equal(page.el('national-reset-filters').hidden, false);
  assert.equal(page.el('national-empty-box-catalog').hidden, true);
  assert.match(page.el('national-status').textContent, /共匹配 4 家门店，当前筛选条件下显示 0 家/);

  // 清除筛选后恢复全部匹配列表。
  page.el('national-reset-filters').click();
  await page.waitFor(() => page.nationalCards().length === HZ_STORES.length, '清除筛选恢复');
  assert.equal(page.el('national-empty').hidden, true);
  assert.equal(page.el('national-reset-filters').hidden, true);
  assert.equal(page.el('f-obs').getAttribute('aria-pressed'), 'false');
  assert.equal(page.el('f-level').value, '');
  assert.equal(page.urlParams().get('obs'), null);
  assert.equal(page.urlParams().get('level'), null);
});

test('全国筛选：真实搜索无匹配仍走原目录空态，不误报筛选隐藏', async () => {
  const page = createPage('?city=shanghai');
  await page.waitLoaded(REAL_CITY.stores.length);
  await page.searchFor('陈');
  page.el('national-toggle').click();
  await page.waitFor(() => !page.el('national-empty').hidden, '全国目录空态');
  assert.equal(page.el('national-empty-title').textContent, '目录已收录，当前已查城市暂无关联门店');
  assert.equal(page.el('national-reset-filters').hidden, true);
  assert.equal(page.el('national-empty-box-catalog').hidden, false);
});

test('全国筛选：弱网部分城市失败时保留失败提示与筛选后计数', async () => {
  const page = createPage('?city=hangzhou', ['cities/shanghai.json']);
  await page.waitLoaded(HZ_STORES.length);
  await page.searchFor('杭州');
  page.el('national-toggle').click();
  await page.waitFor(() => page.nationalCards().length === HZ_STORES.length, '全国结果（上海失败）');
  assert.equal(page.el('national-failed').hidden, false);
  assert.match(page.el('national-failed').textContent, /上海/);
  page.el('f-obs').click();
  await page.waitFor(() => page.nationalCards().length === 1, '有目击筛选（部分失败）');
  assert.deepEqual(page.nationalIds(), ['store-hz-001']);
  assert.match(page.el('national-status').textContent, /1 家门店（共匹配 4 家，已按筛选隐藏 3 家）/);
  assert.equal(page.el('national-failed').hidden, false, '筛选后仍保留失败城市提示');
  assert.match(page.el('national-failed').textContent, /上海/);
});

test('静态约束：全国范围说明与清除筛选控件存在且无外部资源', () => {
  assert.match(HTML, /id="national-scope-note"/);
  assert.match(HTML, /id="national-reset-filters"[^>]*hidden/);
  assert.match(CSS, /select\[disabled\]/);
  assert.match(GUIDE_JS, /syncNationalScope/);
  assert.match(GUIDE_JS, /renderNationalFilteredEmpty/);
  assert.ok(!/innerHTML|outerHTML|insertAdjacentHTML|document\.write/.test(GUIDE_JS));
});

test('退出全国：保留方舟+有目击+排序，按当前条件重算本城列表、计数与 URL（不回落旧卡）', async () => {
  const page = createPage('?city=shanghai');
  await page.waitLoaded(REAL_CITY.stores.length);
  await page.searchFor('方舟');
  await page.waitFor(() => page.cards().length === 22, '本城方舟 22 家');
  page.el('national-toggle').click();
  await page.waitFor(() => page.nationalCards().length >= 22 && page.nationalCards().length < REAL_CITY.stores.length, '全国方舟结果');
  assert.equal(page.el('national-toggle').getAttribute('aria-pressed'), 'true');
  const nationalCount = page.nationalCards().length;
  page.el('f-obs').click();
  await page.waitFor(() => page.nationalCards().length > 0 && page.nationalCards().length < nationalCount, '全国方舟有目击筛选');
  page.change('f-sort', 'verified');
  await page.waitFor(() => page.urlParams().get('sort') === 'verified', '排序写入 URL');
  assert.match(page.el('national-status').textContent, /排序：最近核对/);

  // 退出全国：保留搜索词、有目击与排序，按当前条件重算上海本城列表（不是 56 张旧卡）。
  page.el('national-toggle').click();
  await page.waitFor(() => page.el('national-panel').hidden && page.cards().length === 10, '退出全国重算本城列表');
  assert.equal(page.el('national-toggle').getAttribute('aria-pressed'), 'false');
  assert.equal(page.el('q').value, '方舟', '搜索词保留');
  assert.equal(page.el('f-obs').getAttribute('aria-pressed'), 'true', '有目击筛选保留');
  assert.equal(page.el('f-sort').value, 'verified', '排序保留');
  assert.equal(page.el('filters-count').textContent, '2');
  assert.equal(page.el('result-count').textContent, '10 / 56 家', '计数按当前条件重算');
  assert.equal(page.urlParams().get('q'), '方舟');
  assert.equal(page.urlParams().get('obs'), '1');
  assert.equal(page.urlParams().get('sort'), 'verified');
  assert.equal(page.urlParams().get('city'), 'shanghai');
  const ids = page.cards().map((c) => c.getAttribute('data-id'));
  assert.equal(ids.length, 10);
  assert.ok(!ids.includes('store-sh-028') && !ids.includes('store-sh-042') && !ids.includes('store-sh-049'), '品牌公告/旧址历史目击不计入有目击');
  const dates = page.cards().map((c) => {
    const m = /核对于 (\d{4}-\d{2}-\d{2})/.exec(c.textContent);
    return m ? m[1] : '';
  });
  assert.deepEqual(dates, dates.slice().sort().reverse(), '退出后排序仍为最近核对降序');
  assert.equal(page.el('national-empty').hidden, true);
  assert.equal(page.el('state-empty').hidden, true);
});
