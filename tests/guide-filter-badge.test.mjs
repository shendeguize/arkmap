import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const [GUIDE_DATA, GUIDE_JS, HTML] = ['review/guide-data.js', 'review/guide.js', 'review/index.html'].map(read);
const BASE = 'https://example.test/arkmap/review/', NATIONAL = BASE + 'web-map-data/';
const VERSION = '2026.12.31-badge001', MALL = '杭州工联CC次元站';
const clone = (v) => JSON.parse(JSON.stringify(v));
// 最小 DOM：覆盖 guide.js 初始化、筛选、列表与切城所需 API。
function makeDom() {
  const byId = {}, docListeners = {};
  function El(tag) { Object.assign(this, { tagName: tag.toUpperCase(), childNodes: [], parentNode: null, attrs: {}, listeners: {}, style: {}, _text: '', value: '', href: '', scrollTop: 0 }); }
  const p = El.prototype, def = (k, get, set) => Object.defineProperty(p, k, { get, set });
  def('id', function () { return this.attrs.id || ''; }, function (v) { this.attrs.id = String(v); byId[v] = this; }); def('className', function () { return this.attrs.class || ''; }, function (v) { this.attrs.class = String(v); });
  def('classList', function () {
    const el = this, has = (n) => el.className.split(/\s+/).includes(n);
    return { add: (...ns) => ns.forEach((n) => { if (!has(n)) el.className = (el.className + ' ' + n).trim(); }),
      remove: (...ns) => { el.className = el.className.split(/\s+/).filter((c) => c && !ns.includes(c)).join(' '); },
      toggle(n, f) { const on = f === undefined ? !has(n) : !!f; on ? this.add(n) : this.remove(n); return on; }, contains: has };
  });
  for (const k of ['hidden', 'disabled']) def(k, function () { return k in this.attrs; }, function (v) { if (v) this.attrs[k] = ''; else delete this.attrs[k]; });
  def('firstChild', function () { return this.childNodes[0] || null; });
  def('textContent', function () { return this.childNodes.length ? this.childNodes.map((c) => c.textContent).join('') : this._text; }, function (v) { this.childNodes.forEach((c) => { c.parentNode = null; }); this.childNodes = []; this._text = String(v); });
  Object.assign(p, {
    setAttribute(k, v) { this.attrs[k] = String(v); }, getAttribute(k) { return k in this.attrs ? this.attrs[k] : null; }, removeAttribute(k) { delete this.attrs[k]; },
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
    click() { if (!this.disabled) this.dispatchEvent({ type: 'click' }); }, focus() { doc._active = this; }, select() {},
    matches(sel) { return sel.split(',').some((s) => match(this, s.trim())); }, closest(sel) { for (let n = this; n; n = n.parentNode) if (n.matches(sel)) return n; return null; },
    querySelectorAll(sel) { const out = [], walk = (n) => { for (const c of n.childNodes) { if (c.tagName[0] !== '#' && c.matches(sel)) out.push(c); walk(c); } }; walk(this); return out; },
    querySelector(sel) { return this.querySelectorAll(sel)[0] || null; },
  });
  function match(node, sel) {
    if (!sel || node.tagName[0] === '#') return false;
    const tag = /^[a-zA-Z]+/.exec(sel);
    if (tag && node.tagName !== tag[0].toUpperCase()) return false;
    for (const m of sel.matchAll(/\.([\w-]+)/g)) if (!node.classList.contains(m[1])) return false;
    for (const m of sel.matchAll(/#([\w-]+)/g)) if (node.id !== m[1]) return false;
    for (const m of sel.matchAll(/\[([\w-]+)(?:=\"([^\"]*)\")?\]/g)) { const v = node.getAttribute(m[1]); if (v === null || (m[2] !== undefined && v !== m[2])) return false; }
    return !sel.replace(/\[[^\]]*\]|\.[\w-]+|#[\w-]+/g, '').trim();
  }
  const doc = { title: '', baseURI: BASE, _active: null, get activeElement() { return doc._active || doc.body; }, getElementById: (id) => byId[id] || null,
    createElement: (t) => new El(t), createElementNS: (ns, t) => new El(t), createTextNode: (t) => { const n = new El('#text'); n._text = String(t); return n; },
    createDocumentFragment: () => new El('#fragment'), querySelector: (s) => doc.body.querySelector(s), querySelectorAll: (s) => doc.body.querySelectorAll(s),
    contains: (n) => Boolean(n) && doc.body.contains(n), addEventListener: (t, fn) => (docListeners[t] || (docListeners[t] = [])).push(fn), execCommand: () => false };
  doc.body = new El('body'); doc.documentElement = doc.scrollingElement = new El('html');
  const app = new El('div'), controls = new El('div');
  app.className = 'app'; controls.className = 'controls'; app.appendChild(controls);
  // 按真实 index.html 建立带 id 的控件，保留初始 hidden。
  for (const m of HTML.matchAll(/<([a-zA-Z0-9-]+)([^>]*)>/g)) {
    const id = /\bid="([^"]+)"/.exec(m[2]);
    if (!id) continue;
    const el = new El(m[1]); el.id = id[1];
    if (/(^|\s)hidden(\s|=|$)/.test(m[2])) el.hidden = true;
    app.appendChild(el);
  }
  doc.body.appendChild(app); return doc;
}
const store = (id, city, mall, address, extra = {}) => ({ id, name: `门店${id}`, city, city_name: city === 'shanghai' ? '上海' : '杭州', mall, floor: 'B1', address, latitude: 30.25, longitude: 120.16, coordinate_precision: 'mall', status: 'open', arknights_level: 'some', product_types: ['official_goods'], verification: 'reviewed', last_verified_at: '2026-12-30', updated_at: '2026-12-30T00:00:00Z', source_count: 1, observation_count: 0, box_ids: [], ...extra });
const HZ_MALLS = [MALL, MALL, MALL, MALL, '杭州大悦城', '湖滨银泰in77 B区', '湖滨银泰in77 C1区', '杭州万象城', '杭州萧山万象汇', '杭州大悦城'];
const HZ = HZ_MALLS.map((mall, i) => store(`store-hz-00${i + 1}`, 'hangzhou', mall, `杭州市上城区${i + 1}号`, ({ 3: { verification: 'community-reported' }, 4: { status: 'closed' } })[i + 1] || {}));
const SH = [['store-sh-001', '百联ZX创趣场', '上海市黄浦区南京东路1号'], ['store-sh-002', '来福士', '上海市静安区西藏中路2号']].map((a) => store(a[0], 'shanghai', a[1], a[2]));
const cityPackage = (id, name, stores) => ({ city: id, city_name: name, version: VERSION, generated_at: '2026-12-31T00:00:00Z', updated_at: '2026-12-30T06:00:00Z', store_count: stores.length, observation_count: 0, stores, observations: [] });
const routes = () => ({ 'index.json': { version: VERSION, cities: [
    { id: 'shanghai', name: '上海', prefix: 'sh', bounds: [120.8, 30.6, 122.2, 31.9], target: 100, count: 2 },
    { id: 'hangzhou', name: '杭州', prefix: 'hz', bounds: [118.3, 29.1, 120.8, 30.6], target: 20, count: 10 }] },
  'cities/shanghai.json': cityPackage('shanghai', '上海', SH), 'cities/hangzhou.json': cityPackage('hangzhou', '杭州', HZ) });
function createPage(search = '?city=hangzhou') {
  const doc = makeDom(), storeMap = new Map(), data = routes();
  const storage = { getItem: (k) => (storeMap.has(k) ? storeMap.get(k) : null), setItem: (k, v) => storeMap.set(k, String(v)), removeItem: (k) => storeMap.delete(k) };
  const location = { pathname: '/arkmap/review/index.html', search, hash: '', origin: 'https://example.test', href: BASE + search, replace() {} };
  const setUrl = (u) => { const n = new URL(u, BASE + location.search); Object.assign(location, { pathname: n.pathname, search: n.search, hash: n.hash, href: n.href }); };
  const history = { pushState: (s, t, u) => setUrl(u), replaceState: (s, t, u) => setUrl(u) }, winListeners = {};
  const window = { document: doc, localStorage: storage, ARKMAP_GUIDE_TIMEOUT_MS: 1000, ARKMAP_GUIDE_OPTIONAL_GRACE_MS: 15, scrollTo() {}, prompt() {}, _listeners: winListeners, addEventListener: (t, fn) => (winListeners[t] || (winListeners[t] = [])).push(fn) };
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
  const el = (id) => doc.getElementById(id), cards = () => el('store-list').querySelectorAll('.store-card').length;
  const waitLoaded = async (expected) => {
    for (let i = 0; i < 100 && cards() !== expected; i += 1) await new Promise((r) => setTimeout(r, 5));
    if (cards() !== expected) throw new Error('门店列表未在预期时间内加载：期望 ' + expected + ' 张卡片，实际 ' + cards());
  };
  const change = (id, value) => { const n = el(id); n.value = value; n.dispatchEvent({ type: 'change', target: n }); };
  const badge = () => ({ hidden: el('filters-count').hidden, text: el('filters-count').textContent, active: el('filters-toggle').classList.contains('active') });
  const result = () => ({ text: el('result-count').textContent, cards: cards(), resetHidden: el('reset-filters').hidden });
  return { el, waitLoaded, change, badge, result, window, history };
}
const expectUi = (page, badge, result) => { assert.deepEqual(page.badge(), badge); assert.deepEqual(page.result(), result); };

test('筛选角标：商场单条件立即显示 1，叠加营业已核实为 2，取消后回到 1', async () => {
  const page = createPage('?city=hangzhou');
  await page.waitLoaded(10);
  assert.deepEqual(page.badge(), { hidden: true, text: '', active: false });
  assert.equal(page.result().text, '共 10 家门店');
  page.change('f-mall', MALL);
  expectUi(page, { hidden: false, text: '1', active: true }, { text: '4 / 10 家', cards: 4, resetHidden: false });
  page.el('f-verified').click();
  expectUi(page, { hidden: false, text: '2', active: true }, { text: '2 / 10 家', cards: 2, resetHidden: false });
  page.el('f-verified').click();
  expectUi(page, { hidden: false, text: '1', active: true }, { text: '4 / 10 家', cards: 4, resetHidden: false });
});
test('筛选角标：区域单条件立即显示 1，清空与重置筛选复位', async () => {
  const page = createPage('?city=shanghai');
  await page.waitLoaded(2);
  assert.deepEqual(page.badge(), { hidden: true, text: '', active: false });
  page.change('f-district', '黄浦区');
  expectUi(page, { hidden: false, text: '1', active: true }, { text: '1 / 2 家', cards: 1, resetHidden: false });
  page.change('f-district', '');
  expectUi(page, { hidden: true, text: '', active: false }, { text: '共 2 家门店', cards: 2, resetHidden: true });
  page.change('f-mall', '百联ZX创趣场');
  page.change('f-district', '黄浦区');
  expectUi(page, { hidden: false, text: '2', active: true }, { text: '1 / 2 家', cards: 1, resetHidden: false });
  page.el('reset-filters').click();
  expectUi(page, { hidden: true, text: '', active: false }, { text: '共 2 家门店', cards: 2, resetHidden: true });
  assert.equal(page.el('f-mall').value, ''); assert.equal(page.el('f-district').value, '');
  assert.equal(page.el('f-verified').getAttribute('aria-pressed'), 'false');
});
test('筛选角标：切城立即清空并隐藏角标，加载后结果数为新城市全量', async () => {
  const page = createPage('?city=hangzhou');
  await page.waitLoaded(10);
  page.change('f-mall', MALL);
  assert.deepEqual(page.badge(), { hidden: false, text: '1', active: true });
  page.change('f-city', 'shanghai');
  assert.deepEqual(page.badge(), { hidden: true, text: '', active: false });
  await page.waitLoaded(2);
  expectUi(page, { hidden: true, text: '', active: false }, { text: '共 2 家门店', cards: 2, resetHidden: true });
  assert.equal(page.el('f-mall').value, '');
  assert.equal(page.el('f-district').value, '');
});
test('筛选角标：URL 初始化与 popstate 回退均同步显示/隐藏角标', async () => {
  const page = createPage('?city=hangzhou&mall=' + encodeURIComponent(MALL));
  await page.waitLoaded(4);
  expectUi(page, { hidden: false, text: '1', active: true }, { text: '4 / 10 家', cards: 4, resetHidden: false });
  page.history.pushState(null, '', './index.html?city=hangzhou');
  for (const fn of page.window._listeners.popstate || []) fn({ type: 'popstate' });
  expectUi(page, { hidden: true, text: '', active: false }, { text: '共 10 家门店', cards: 10, resetHidden: true });
  const combined = createPage('?city=shanghai&district=' + encodeURIComponent('黄浦区') + '&verified=1');
  await combined.waitLoaded(1);
  expectUi(combined, { hidden: false, text: '2', active: true }, { text: '1 / 2 家', cards: 1, resetHidden: false });
});
