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
const REAL_MANIFEST = JSON.parse(read('miniprogram/data/manifest.json'));
const BASE = 'https://example.test/arkmap/review/';
const NATIONAL = BASE + 'web-map-data/';
const VERSION = REAL_CITY.version;
const clone = (v) => JSON.parse(JSON.stringify(v));

// 最小 DOM：覆盖 guide.js 初始化、搜索、全国列表与盒号目录展开所需 API。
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

function buildRoutes() {
  return {
    'index.json': { version: VERSION, cities: [
      { id: 'shanghai', name: '上海', prefix: 'sh', bounds: [120.8, 30.6, 122.2, 31.9], target: 100, count: REAL_CITY.stores.length },
    ] },
    'manifest.json': { ...REAL_MANIFEST, version: VERSION },
    'cities/shanghai.json': REAL_CITY,
    'catalog/boxes.json': REAL_CATALOG,
  };
}

function createPage(search = '?city=shanghai', routes = null) {
  const doc = makeDom(), storeMap = new Map();
  let data = routes || buildRoutes();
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
    if (rel === null || !Object.prototype.hasOwnProperty.call(data, rel)) return Promise.reject(new Error('offline'));
    const value = data[rel];
    return Promise.resolve({ ok: true, status: 200, async json() { return clone(value); } });
  };
  const Option = function (text, value) { const o = doc.createElement('option'); o.textContent = String(text); o.value = value; return o; };
  const deps = ['window', 'document', 'localStorage', 'fetch', 'URL', 'AbortController', 'setTimeout', 'clearTimeout', 'location', 'history', 'navigator', 'Option', 'console'];
  const values = [window, doc, storage, fetchImpl, URL, AbortController, setTimeout, clearTimeout, location, history, {}, Option, console];
  for (const src of [GUIDE_DATA, GUIDE_JS]) new Function(...deps, src)(...values);
  const el = (id) => doc.getElementById(id);
  const cards = () => el('store-list').querySelectorAll('.store-card');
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
  const waitLoaded = async (expected) => {
    await waitFor(() => cards().length === expected && el('state-loading').hidden, '门店列表加载');
  };
  const setData = (next) => { data = next; };
  const boxDateOf = (node) => {
    const b = node.querySelector('.box-date');
    return b ? b.textContent : '';
  };
  return { el, doc, cards, waitFor, searchFor, waitLoaded, setData, boxDateOf, window };
}

const smallStore = (id, city, mall, address, extra = {}) => ({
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

test('本城列表：54.0 命中门店仅显示本店该盒号最新日期，不把全店2条当本盒2条', async () => {
  const page = createPage('?city=shanghai');
  await page.waitLoaded(REAL_CITY.stores.length);
  await page.searchFor('54.0 怪奇');
  await page.waitFor(() => page.cards().length === 2, '54.0 门店列表');
  const byId = Object.fromEntries(page.cards().map((c) => [c.getAttribute('data-id'), c]));
  assert.deepEqual(Object.keys(byId).sort(), ['store-sh-051', 'store-sh-054']);
  assert.equal(page.boxDateOf(byId['store-sh-051']), '盒号 54.0 · 分店记录 2026-12-14（非实时库存）');
  assert.equal(page.boxDateOf(byId['store-sh-054']), '盒号 54.0 · 分店记录 2026-11-08（非实时库存）');
  for (const card of page.cards()) {
    assert.doesNotMatch(card.textContent, /最近目击/, '命中盒号日期时不显示全店最近目击/全店条数');
    assert.doesNotMatch(card.textContent, /条记录/, '不得把全店2条当本盒2条');
    assert.doesNotMatch(card.textContent, /到货/);
  }
});

test('全国列表：54.0 命中全国结果同样按分店+盒号显示日期', async () => {
  const page = createPage('?city=shanghai');
  await page.waitLoaded(REAL_CITY.stores.length);
  await page.searchFor('54.0 怪奇');
  page.el('national-toggle').click();
  await page.waitFor(() => page.el('national-list').querySelectorAll('.national-card').length === 2, '全国列表');
  const byId = Object.fromEntries(page.el('national-list').querySelectorAll('.national-card').map((c) => [c.getAttribute('data-id'), c]));
  assert.equal(page.boxDateOf(byId['store-sh-051']), '盒号 54.0 · 分店记录 2026-12-14（非实时库存）');
  assert.equal(page.boxDateOf(byId['store-sh-054']), '盒号 54.0 · 分店记录 2026-11-08（非实时库存）');
});

test('盒号目录展开：54.0 分店行显示本店该盒号日期；无记录盒号不填', async () => {
  const page = createPage('?city=shanghai');
  await page.waitLoaded(REAL_CITY.stores.length);
  page.el('box-catalog-toggle').click();
  await page.waitFor(() => page.el('box-catalog-list').querySelectorAll('.box-catalog-item').length === REAL_CATALOG.boxes.length, '目录打开');
  const q = page.el('box-catalog-q');
  q.value = '54.0';
  q.dispatchEvent({ type: 'input', target: q });
  await page.waitFor(() => page.el('box-catalog-list').querySelectorAll('.box-catalog-item').length === 1, '目录筛选 54.0');
  const item54 = page.el('box-catalog-list').querySelector('.box-catalog-item');
  page.el('box-catalog-list').dispatchEvent({ type: 'click', target: item54 });
  await page.waitFor(() => {
    const detail = page.el('box-catalog-list').querySelector('.box-catalog-detail');
    return detail && detail.querySelectorAll('.store-card').length === 2;
  }, '展开 54.0 分店');
  const byId = Object.fromEntries(
    page.el('box-catalog-list').querySelector('.box-catalog-detail').querySelectorAll('.store-card').map((c) => [c.getAttribute('data-id'), c])
  );
  assert.equal(page.boxDateOf(byId['store-sh-051']), '盒号 54.0 · 分店记录 2026-12-14（非实时库存）');
  assert.equal(page.boxDateOf(byId['store-sh-054']), '盒号 54.0 · 分店记录 2026-11-08（非实时库存）');

  // 44.0 展开无分店记录，不编造日期；52.0 无门店，不显示日期。
  q.value = '44.0';
  q.dispatchEvent({ type: 'input', target: q });
  await page.waitFor(() => page.el('box-catalog-list').querySelectorAll('.box-catalog-item').length === 1, '目录筛选 44.0');
  const item44 = page.el('box-catalog-list').querySelector('.box-catalog-item');
  page.el('box-catalog-list').dispatchEvent({ type: 'click', target: item44 });
  await page.waitFor(() => page.el('box-catalog-list').querySelector('.box-catalog-no-record'), '展开 44.0 空态');
  assert.equal(page.el('box-catalog-list').querySelectorAll('.box-date').length, 0, '无分店记录不显示盒号日期');
});

test('泛查保持原样：明日方舟/大学路/陈 不添加盒号日期，全店目击行保留', async () => {
  for (const q of ['明日方舟', '大学路', '陈']) {
    const page = createPage('?city=shanghai');
    await page.waitLoaded(REAL_CITY.stores.length);
    await page.searchFor(q);
    await page.waitFor(() => page.cards().length > 0 || !page.el('state-empty').hidden, q + ' 结果');
    for (const card of page.cards()) {
      assert.equal(page.boxDateOf(card), '', q + ' 不应显示盒号日期');
    }
  }
  const page = createPage('?city=shanghai');
  await page.waitLoaded(REAL_CITY.stores.length);
  await page.searchFor('大学路');
  await page.waitFor(() => page.cards().length === 1, '大学路结果');
  assert.match(page.cards()[0].textContent, /条记录/, '泛查保留原全店目击展示');
});

test('数据层：singleBoxForQuery 仅在唯一命中盒号时返回；latestBoxObservedAt 排除他店/他盒/品牌/旧址/非法与未来日期', () => {
  const window = { document: { baseURI: BASE }, localStorage: { getItem: () => null, setItem() {}, removeItem() {} }, ARKMAP_GUIDE_TIMEOUT_MS: 120, ARKMAP_GUIDE_OPTIONAL_GRACE_MS: 15 };
  new Function('window', 'document', 'localStorage', 'fetch', 'URL', 'AbortController', 'setTimeout', 'clearTimeout', GUIDE_DATA)(
    window, window.document, window.localStorage, () => Promise.reject(new Error('offline')), URL, AbortController, setTimeout, clearTimeout
  );
  const ArkData = window.ArkData;
  const boxes = REAL_CATALOG.boxes;
  assert.equal(ArkData.singleBoxForQuery(boxes, '54.0 怪奇').id, 'box-pass-54');
  assert.equal(ArkData.singleBoxForQuery(boxes, '怪奇').id, 'box-pass-54');
  assert.equal(ArkData.singleBoxForQuery(boxes, '54.0').id, 'box-pass-54');
  assert.equal(ArkData.singleBoxForQuery(boxes, '上海 54.0').id, 'box-pass-54', '忽略完整城市词');
  assert.equal(ArkData.singleBoxForQuery(boxes, '明日方舟'), null, '泛词命中多盒时不取上下文');
  assert.equal(ArkData.singleBoxForQuery(boxes, '通行证'), null);
  assert.equal(ArkData.singleBoxForQuery(boxes, '大学路'), null);

  const targetStore = { id: 'store-sh-051', name: '夹具门店', city: 'shanghai', status: 'open' };
  const otherStore = { id: 'store-sh-054', name: '夹具他店', city: 'shanghai', status: 'open' };
  const targetBox = 'box-pass-54';
  const otherBox = 'box-pass-52';
  const obs = [
    { id: 'fx-1', store_id: 'store-sh-051', box_ids: [targetBox], observed_at: '2026-10-01' },
    { id: 'fx-2', store_id: 'store-sh-051', box_ids: [targetBox], observed_at: '2026-11-20' },
    { id: 'fx-3', store_id: 'store-sh-051', box_ids: [otherBox], observed_at: '2026-12-25' },
    { id: 'fx-4', store_id: 'store-sh-051', box_ids: [], observed_at: '2026-12-28' },
    { id: 'fx-5', store_id: 'store-sh-054', box_ids: [targetBox], observed_at: '2026-12-30' },
    { id: 'fx-6', store_id: 'store-sh-051', box_ids: [targetBox], observed_at: '2026-02-30' },
    { id: 'fx-7', store_id: 'store-sh-051', box_ids: [targetBox], observed_at: 'bad-date' },
    { id: 'fx-8', store_id: 'store-sh-051', box_ids: [targetBox], observed_at: '2999-01-01' },
    { id: 'fx-9', store_id: 'store-sh-051', box_ids: [targetBox] },
    {
      id: 'obs-sh-013', store_id: 'store-sh-001', box_ids: [targetBox], observed_at: '2026-08-29',
      source_type: 'official_account', source_url: 'https://www.sina.cn/news/detail/5337193763833605.html',
    },
  ];
  assert.equal(ArkData.latestBoxObservedAt(targetStore, targetBox, obs), '2026-11-20', '只取本店本盒最新有效记录');
  assert.equal(ArkData.latestBoxObservedAt(otherStore, targetBox, obs), '2026-12-30', '他店日期只归属他店');
  assert.equal(ArkData.latestBoxObservedAt(targetStore, otherBox, obs), '2026-12-25', '同店他盒日期只归属他盒');
  assert.equal(ArkData.latestBoxObservedAt({ id: 'store-sh-099', city: 'shanghai' }, targetBox, obs), '', '本店无记录不借用他店或无关记录');

  const brandStore = { id: 'store-sh-001', name: '品牌店', city: 'shanghai', status: 'open' };
  assert.equal(ArkData.latestBoxObservedAt(brandStore, targetBox, [obs[obs.length - 1]]), '', '品牌公告不计入');
  const realWithBrand = [
    obs[obs.length - 1],
    { id: 'fx-real', store_id: 'store-sh-001', box_ids: [targetBox], observed_at: '2026-09-05' },
  ];
  assert.equal(ArkData.latestBoxObservedAt(brandStore, targetBox, realWithBrand), '2026-09-05', '品牌公告存在时仍取真实记录');

  // 迁址旧址记录（受控 store-sh-049 新址）：2025-05-01 前不计入。
  const relocated = REAL_CITY.stores.find((s) => s.id === 'store-sh-049');
  assert.ok(relocated, '真实数据应含迁址门店');
  const legacyObs = { id: 'fx-legacy', store_id: 'store-sh-049', box_ids: [targetBox], observed_at: '2025-04-30' };
  const currentObs = { id: 'fx-current', store_id: 'store-sh-049', box_ids: [targetBox], observed_at: '2025-06-10' };
  assert.equal(ArkData.latestBoxObservedAt(relocated, targetBox, [legacyObs]), '', '旧址历史不替代');
  assert.equal(ArkData.latestBoxObservedAt(relocated, targetBox, [legacyObs, currentObs]), '2025-06-10');
  assert.equal(
    ArkData.latestBoxObservedAt(targetStore, targetBox, [{ id: 'fx-iso', store_id: 'store-sh-051', box_ids: [targetBox], observed_at: '2026-09-09T08:00:00Z' }]),
    '2026-09-09',
    'ISO 时间戳截断为日期'
  );
});

test('错配夹具渲染：他店/同店更晚无关记录/品牌公告/非法与未来日期均不产生日期', async () => {
  const targetStore = smallStore('store-sh-051', 'shanghai', '夹具商场', '上海市黄浦区1号', { box_ids: ['box-pass-54'] });
  const otherStore = smallStore('store-sh-054', 'shanghai', '夹具商场二', '上海市黄浦区2号', { box_ids: ['box-pass-54'] });
  const fixtureObs = [
    { id: 'fx-1', store_id: 'store-sh-051', box_ids: ['box-pass-54'], observed_at: '2026-10-01' },
    { id: 'fx-2', store_id: 'store-sh-051', box_ids: ['box-pass-54'], observed_at: '2026-11-20' },
    { id: 'fx-3', store_id: 'store-sh-051', box_ids: ['box-pass-52'], observed_at: '2026-12-25' },
    { id: 'fx-4', store_id: 'store-sh-051', box_ids: [], observed_at: '2026-12-28' },
    { id: 'fx-6', store_id: 'store-sh-051', box_ids: ['box-pass-54'], observed_at: '2026-02-30' },
    { id: 'fx-7', store_id: 'store-sh-051', box_ids: ['box-pass-54'], observed_at: 'bad-date' },
    { id: 'fx-8', store_id: 'store-sh-051', box_ids: ['box-pass-54'], observed_at: '2999-01-01' },
    { id: 'fx-9', store_id: 'store-sh-054', box_ids: ['box-pass-54'], observed_at: '2026-12-30' },
  ];
  const routes = buildRoutes();
  routes['cities/shanghai.json'] = cityPackage('shanghai', '上海', [targetStore, otherStore], fixtureObs);
  routes['index.json'].cities[0].count = 2;
  const page = createPage('?city=shanghai', routes);
  await page.waitLoaded(2);
  await page.searchFor('54.0');
  await page.waitFor(() => page.cards().length === 2, '夹具门店列表');
  const byId = Object.fromEntries(page.cards().map((c) => [c.getAttribute('data-id'), c]));
  assert.equal(page.boxDateOf(byId['store-sh-051']), '盒号 54.0 · 分店记录 2026-11-20（非实时库存）', '同店本盒取最新，排除更晚无关记录与非法/未来日期');
  assert.equal(page.boxDateOf(byId['store-sh-054']), '盒号 54.0 · 分店记录 2026-12-30（非实时库存）', '他店日期只归属他店');

  // 同店仅有更晚无关记录/非法/未来/品牌公告时不得填日期。
  const noEvidenceObs = [
    { id: 'fx-3', store_id: 'store-sh-051', box_ids: ['box-pass-52'], observed_at: '2026-12-25' },
    { id: 'fx-4', store_id: 'store-sh-051', box_ids: [], observed_at: '2026-12-28' },
    { id: 'fx-8', store_id: 'store-sh-051', box_ids: ['box-pass-54'], observed_at: '2999-01-01' },
    {
      id: 'obs-sh-013', store_id: 'store-sh-001', box_ids: ['box-pass-54'], observed_at: '2026-08-29',
      source_type: 'official_account', source_url: 'https://www.sina.cn/news/detail/5337193763833605.html',
    },
  ];
  const brandStore = smallStore('store-sh-001', 'shanghai', '品牌商场', '上海市黄浦区3号', { box_ids: ['box-pass-54'] });
  const routes2 = buildRoutes();
  routes2['cities/shanghai.json'] = cityPackage('shanghai', '上海', [targetStore, brandStore], noEvidenceObs);
  routes2['index.json'].cities[0].count = 2;
  const page2 = createPage('?city=shanghai', routes2);
  await page2.waitLoaded(2);
  await page2.searchFor('54.0');
  await page2.waitFor(() => page2.cards().length === 1, '无证据夹具列表');
  assert.equal(page2.cards()[0].getAttribute('data-id'), 'store-sh-051');
  assert.equal(page2.boxDateOf(page2.cards()[0]), '', '同店仅有更晚无关记录/非法/未来日期时不填日期');
  assert.equal(page2.boxDateOf(page2.cards()[0]), '');
  assert.doesNotMatch(page2.cards()[0].textContent, /盒号 54\.0 · 分店记录/);
  assert.match(CSS, /\.card-obs\.box-date\s*\{[^}]*overflow-wrap:\s*anywhere;/);
});

test('北京时间计日与严格日期格式：UTC+8 跨日、非法后缀/无效/未来日期拒绝', () => {
  const window = { document: { baseURI: BASE }, localStorage: { getItem: () => null, setItem() {}, removeItem() {} }, ARKMAP_GUIDE_TIMEOUT_MS: 120, ARKMAP_GUIDE_OPTIONAL_GRACE_MS: 15 };
  new Function('window', 'document', 'localStorage', 'fetch', 'URL', 'AbortController', 'setTimeout', 'clearTimeout', GUIDE_DATA)(
    window, window.document, window.localStorage, () => Promise.reject(new Error('offline')), URL, AbortController, setTimeout, clearTimeout
  );
  const ArkData = window.ArkData;
  const store = { id: 'store-sh-051', name: '夹具门店', city: 'shanghai', status: 'open' };
  const box = 'box-pass-54';
  const one = (observed_at) => [{ id: 'fx', store_id: 'store-sh-051', box_ids: [box], observed_at }];
  const at = (iso) => new Date(iso);

  // 2026-12-31T16:30Z = 北京时间 2027-01-01 00:30：01-01 是“当天”应可见，01-02 是未来应拒绝。
  assert.equal(ArkData.latestBoxObservedAt(store, box, one('2027-01-01'), at('2026-12-31T16:30:00Z')), '2027-01-01', '北京时间已跨到 01-01，当天日期可见');
  assert.equal(ArkData.latestBoxObservedAt(store, box, one('2027-01-02'), at('2026-12-31T16:30:00Z')), '', '北京时间未来日期拒绝');
  // 2026-12-31T15:59Z = 北京时间 2026-12-31 23:59：01-01 仍是未来。
  assert.equal(ArkData.latestBoxObservedAt(store, box, one('2027-01-01'), at('2026-12-31T15:59:00Z')), '', '北京 12-31 23:59 时 01-01 仍为未来');
  // now 参数契约：Date 对象、毫秒数、可解析字符串均按同一口径。
  assert.equal(ArkData.latestBoxObservedAt(store, box, one('2027-01-01'), at('2026-12-31T16:30:00Z').getTime()), '2027-01-01');
  assert.equal(ArkData.latestBoxObservedAt(store, box, one('2027-01-01'), '2026-12-31T16:30:00Z'), '2027-01-01');
  // 时间戳按绝对时刻换算为北京日期。
  assert.equal(ArkData.latestBoxObservedAt(store, box, one('2026-12-31T16:30:00Z'), at('2026-12-31T16:30:00Z')), '2027-01-01', 'ISO 时间戳按北京时间换算日期');
  assert.equal(ArkData.latestBoxObservedAt(store, box, one('2027-01-01T00:30:00+08:00'), at('2026-12-31T16:30:00Z')), '2027-01-01');
  assert.equal(ArkData.latestBoxObservedAt(store, box, one('2027-01-01T16:30:00Z'), at('2026-12-31T16:30:00Z')), '', '换算后为北京未来日期的时间戳拒绝');

  // 严格格式：非法后缀、无效日期、非标准/缺时区/越界时间戳均拒绝。
  const now = at('2026-12-31T16:30:00Z');
  for (const bad of [
    '2026-12-14abc', '2026-12-14 10:00:00', '2026-12-14T10:00:00', '2026-12-14T10:00:00z',
'2026-12-14T25:00:00Z', '2026-12-14T10:60:00Z', '2026-12-14T10:00:60Z',
    '2026-12-14T10:00:00+24:00', '2026-12-14T10:00:00+08:60', '2026-02-30', '2026-13-01', '2026-12-32',
    '2026-2-3', '20261214', '2026-12-14T', '2026-12-14Z',
  ]) {
    assert.equal(ArkData.latestBoxObservedAt(store, box, one(bad), now), '', '拒绝非法格式：' + bad);
  }
  assert.equal(ArkData.latestBoxObservedAt(store, box, one('2026-12-14'), now), '2026-12-14', '完整合法日期接受');
  assert.equal(ArkData.latestBoxObservedAt(store, box, one('2026-12-14T08:00:00Z'), now), '2026-12-14', '标准 ISO 时间戳接受');
  assert.equal(ArkData.latestBoxObservedAt(store, box, one('2026-12-14T08:00:00.123Z'), now), '2026-12-14', '带毫秒 ISO 时间戳接受');
  assert.equal(ArkData.latestBoxObservedAt(store, box, one('2026-12-14T08:00:00+08:00'), now), '2026-12-14', '带偏移 ISO 时间戳接受');
  // 与小程序 record-scope.js 对齐：仅接受 ±14:00 边界内的偏移。
  assert.equal(ArkData.latestBoxObservedAt(store, box, one('2026-12-14T10:00:00+14:00'), now), '2026-12-14', '+14:00 边界接受');
  assert.equal(ArkData.latestBoxObservedAt(store, box, one('2026-12-14T10:00:00-14:00'), now), '2026-12-15', '-14:00 边界接受并换算北京日期');
  for (const badOffset of ['2026-12-14T10:00:00+14:01', '2026-12-14T10:00:00-14:01', '2026-12-14T10:00:00+15:00', '2026-12-14T10:00:00-15:00', '2026-12-14T10:00:00+23:59']) {
    assert.equal(ArkData.latestBoxObservedAt(store, box, one(badOffset), now), '', '拒绝超出 ±14:00 的偏移：' + badOffset);
  }
});
