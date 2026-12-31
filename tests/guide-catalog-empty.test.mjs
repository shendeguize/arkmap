import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const [GUIDE_DATA, GUIDE_JS, HTML] = ['review/guide-data.js', 'review/guide.js', 'review/index.html'].map(read);
const REAL_CITY = JSON.parse(read('miniprogram/data/cities/shanghai.json'));
const REAL_CATALOG = JSON.parse(read('miniprogram/data/catalog/boxes.json'));
const REAL_MANIFEST = JSON.parse(read('miniprogram/data/manifest.json'));
const BASE = 'https://example.test/arkmap/review/';
const NATIONAL = BASE + 'web-map-data/';
const VERSION = REAL_CITY.version;
const clone = (v) => JSON.parse(JSON.stringify(v));

// 最小 DOM：覆盖 guide.js 初始化、搜索、空态、盒号目录与筛选所需 API。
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

function buildRoutes() {
  return {
    'index.json': { version: VERSION, cities: [
      { id: 'shanghai', name: '上海', prefix: 'sh', bounds: [120.8, 30.6, 122.2, 31.9], target: 100, count: REAL_CITY.stores.length },
      { id: 'hangzhou', name: '杭州', prefix: 'hz', bounds: [118.3, 29.1, 120.8, 30.6], target: 20, count: 0 },
    ] },
    'manifest.json': { ...REAL_MANIFEST, version: VERSION },
    'cities/shanghai.json': REAL_CITY,
    'catalog/boxes.json': REAL_CATALOG,
  };
}

function createPage(search = '?city=shanghai') {
  const doc = makeDom(), storeMap = new Map();
  let data = buildRoutes();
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
  return { el, doc, cards, waitFor, searchFor, waitLoaded, setData, history, location, window };
}

function cityStoreRoute(offset = 0) {
  const routes = buildRoutes();
  const stores = [smallStore('store-hz-001', 'hangzhou', '测试商场', '杭州市上城区1号')];
  routes['index.json'] = {
    version: VERSION,
    cities: [{ id: 'hangzhou', name: '杭州', prefix: 'hz', bounds: [118.3, 29.1, 120.8, 30.6], target: 20, count: stores.length }],
  };
  routes['cities/hangzhou.json'] = cityPackage('hangzhou', '杭州', stores);
  routes['catalog/boxes.json'] = REAL_CATALOG;
  return routes;
}

test('本城陈/拉狗：按真实盒号目录命中 44.0，可打开盒号目录', async () => {
  for (const q of ['陈', '拉狗']) {
    const page = createPage('?city=shanghai');
    await page.waitLoaded(REAL_CITY.stores.length);
    await page.searchFor(q);
    await page.waitFor(() => !page.el('state-empty').hidden && page.el('city-empty-boxes').querySelectorAll('.empty-box-item').length === 1, q + ' 空态');
    assert.equal(page.el('state-empty-title').textContent, '盒号目录已收录');
    const sub = page.el('state-empty-sub').textContent;
    assert.match(sub, /本城（上海）暂无分店记录/);
    assert.match(sub, /不代表无货/);
    assert.equal((sub.match(/暂无分店记录/g) || []).length, 1, '范围提示只出现一处');
    const item = page.el('city-empty-boxes').querySelector('.empty-box-item');
    assert.match(item.textContent, /盒号 44\.0/);
    assert.ok(item.querySelector('.empty-box-name'), '列出盒号名称');
    assert.equal(item.querySelectorAll('.empty-box-meta').length, 0, '盒号行只保留盒号/名称/状态');
    assert.equal((item.textContent.match(/暂无分店记录/g) || []).length, 0, '盒号行不重复提示');
    const openBtn = page.el('empty-box-catalog');
    assert.equal(openBtn.hidden, false);
    openBtn.click();
    await page.waitFor(() => !page.el('box-catalog-panel').hidden && page.el('box-catalog-list').querySelectorAll('.box-catalog-item').length === 1, '目录打开');
    assert.equal(page.el('box-catalog-q').value, q);
    assert.match(page.el('box-catalog-list').textContent, /44\.0/);
  }
});

test('本城 52.0：空态压缩为一处明确范围提示，保留目录入口', async () => {
  const page = createPage('?city=shanghai');
  await page.waitLoaded(REAL_CITY.stores.length);
  await page.searchFor('52.0');
  await page.waitFor(() => !page.el('state-empty').hidden && page.el('city-empty-boxes').querySelectorAll('.empty-box-item').length === 1, '52.0 空态');
  assert.equal(page.el('state-empty-title').textContent, '盒号目录已收录');
  const sub = page.el('state-empty-sub').textContent;
  assert.match(sub, /本城（上海）暂无分店记录/);
  assert.match(sub, /不代表无货/);
  assert.equal((page.el('state-empty-sub').textContent.match(/暂无分店记录/g) || []).length, 1, '范围只提示一处');
  assert.equal(page.el('state-empty').querySelectorAll('.empty-box-meta').length, 0, '盒号行不重复提示');
  assert.match(page.el('city-empty-boxes').textContent, /52\.0/);
  assert.equal(page.el('empty-box-catalog').hidden, false);
  page.el('empty-box-catalog').click();
  await page.waitFor(() => page.el('box-catalog-list').querySelectorAll('.box-catalog-item').length === 1, '目录打开');
  assert.equal(page.el('box-catalog-q').value, '52.0');
});

test('全国搜索陈/52.0：范围标注为全国，盒号 44.0/52.0 可点目录查看', async () => {
  for (const [q, boxNo] of [['陈', '44.0'], ['52.0', '52.0']]) {
    const page = createPage('?city=shanghai');
    await page.waitLoaded(REAL_CITY.stores.length);
    await page.searchFor(q);
    page.el('national-toggle').click();
    await page.waitFor(() => !page.el('national-empty').hidden && page.el('national-empty-boxes').querySelectorAll('.empty-box-item').length === 1, '全国空态 ' + q);
    assert.equal(page.el('national-empty-title').textContent, '目录已收录，当前已查城市暂无关联门店');
    const sub = page.el('national-empty-sub').textContent;
    assert.match(sub, /本次全国搜索/);
    assert.match(sub, /暂无分店记录/);
    assert.match(sub, /不代表无货/);
    assert.match(sub, /当前城市（上海）/);
    assert.match(page.el('national-empty-boxes').textContent, new RegExp(boxNo.replace('.', '\\.')));
    assert.equal(page.el('national-empty').querySelectorAll('.empty-box-meta').length, 0);
    const openBtn = page.el('national-empty-box-catalog');
    assert.equal(openBtn.hidden, false);
    openBtn.click();
    await page.waitFor(() => !page.el('box-catalog-panel').hidden && page.el('box-catalog-list').querySelectorAll('.box-catalog-item').length === 1, '全国目录打开 ' + q);
    assert.equal(page.el('box-catalog-q').value, q);
    assert.match(page.el('box-catalog-list').textContent, new RegExp(boxNo.replace('.', '\\.')));
  }
});

test('泛词命中整个目录时不批量展示 8 条；筛选隐藏门店不宣称暂无分店', async () => {
  const generic = createPage('?city=hangzhou');
  generic.setData(cityStoreRoute());
  // 重建页面数据：以杭州单店 + 全量目录，查询“明日方舟”无门店命中但命中所有目录项。
  await generic.searchFor('明日方舟');
  await generic.waitFor(() => !generic.el('state-empty').hidden, '杭州空态');
  assert.equal(generic.el('city-empty-boxes').querySelectorAll('.empty-box-item').length, 0);
  assert.equal(generic.el('empty-box-catalog').hidden, true, '泛词不展示目录入口');

  const hidden = createPage('?city=shanghai&q=54.0&mall=' + encodeURIComponent('新世界城'));
  await hidden.waitFor(() => !hidden.el('state-empty').hidden, '筛选空态');
  assert.equal(hidden.cards().length, 0);
  assert.equal(hidden.el('state-empty-title').textContent, '没有符合条件的门店。');
  assert.doesNotMatch(hidden.el('state-empty').textContent, /暂无分店记录/);
  assert.equal(hidden.el('city-empty-boxes').querySelectorAll('.empty-box-item').length, 0);
  assert.equal(hidden.el('empty-box-catalog').hidden, true);
});

test('有目击筛选与计数按真实分店记录排除旧址历史目击', async () => {
  const page = createPage('?city=shanghai');
  await page.waitLoaded(REAL_CITY.stores.length);
  assert.equal(page.el('f-obs-count').textContent, '11', '上海真实分店记录门店为 11 家（不含旧址与品牌公告）');
  page.el('f-obs').click();
  const ids = page.cards().map((c) => c.getAttribute('data-id'));
  assert.equal(ids.length, 11);
  assert.ok(!ids.includes('store-sh-049'), '仅旧址历史目击的迁址店不计入有目击');
});
