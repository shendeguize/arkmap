import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const [GUIDE_DATA, GUIDE_JS, HTML, CSS] = ['review/guide-data.js', 'review/guide.js', 'review/index.html', 'review/guide.css'].map(read);
const BASE = 'https://example.test/arkmap/review/';
const NATIONAL = BASE + 'web-map-data/';
const VERSION = '2026.12.31-city01';
const clone = (v) => JSON.parse(JSON.stringify(v));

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
    getBoundingClientRect() { return { left: 0, top: 0, width: 10, height: 10, right: 10, bottom: 10 }; },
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
    _listeners: docListeners,
  };
  doc.body = new El('body');
  doc.documentElement = doc.scrollingElement = new El('html');
  const app = new El('div'), controls = new El('div');
  app.className = 'app'; controls.className = 'controls'; app.appendChild(controls);
  for (const m of HTML.matchAll(/<([a-zA-Z0-9-]+)([^>]*)>/g)) {
    const id = /\bid="([^"]+)"/.exec(m[2]);
    if (!id) continue;
    const el = new El(m[1]); el.id = id[1];
    if (/(^|\s)hidden(\s|=|$)/.test(m[2])) el.hidden = true;
    app.appendChild(el);
  }
  const np = byId['national-panel'], nl = byId['national-list'];
  if (np && nl) np.appendChild(nl);
  doc.body.appendChild(app);
  return doc;
}

const store = (id, city, cityName, mall, extra = {}) => ({
  id, name: `三丽鸥${cityName}门店${id.slice(-3)}`, city, city_name: cityName, mall, floor: 'B1',
  address: `${cityName}市测试路1号`, latitude: 30.25, longitude: 120.16, coordinate_precision: 'mall',
  status: 'open', arknights_level: 'some', product_types: ['official_goods'], verification: 'reviewed',
  last_verified_at: '2026-12-30', updated_at: '2026-12-30T00:00:00Z', source_count: 1, observation_count: 0, box_ids: [], ...extra,
});
const SH = [
  store('store-sh-001', 'shanghai', '上海', '上海商场A'),
  store('store-sh-002', 'shanghai', '上海', '上海商场B'),
  store('store-sh-003', 'shanghai', '上海', '上海商场C'),
];
const BJ = [
  store('store-bj-001', 'beijing', '北京', '北京商场A'),
  store('store-bj-004', 'beijing', '北京', '北京商场B'),
];
const HZ = [
  store('store-hz-001', 'hangzhou', '杭州', '杭州商场A', { arknights_level: 'main', product_types: ['pass'] }),
];
const cityPackage = (id, name, stores) => ({
  city: id, city_name: name, version: VERSION, generated_at: '2026-12-31T00:00:00Z',
  updated_at: '2026-12-30T06:00:00Z', store_count: stores.length, observation_count: 0, stores, observations: [],
});
const routes = () => ({
  'index.json': { version: VERSION, cities: [
    { id: 'shanghai', name: '上海', prefix: 'sh', bounds: [120.8, 30.6, 122.2, 31.9], target: 100, count: SH.length },
    { id: 'beijing', name: '北京', prefix: 'bj', bounds: [115.4, 39.4, 117.5, 41.1], target: 50, count: BJ.length },
    { id: 'hangzhou', name: '杭州', prefix: 'hz', bounds: [118.3, 29.1, 120.8, 30.6], target: 20, count: HZ.length },
  ] },
  'cities/shanghai.json': cityPackage('shanghai', '上海', SH),
  'cities/beijing.json': cityPackage('beijing', '北京', BJ),
  'cities/hangzhou.json': cityPackage('hangzhou', '杭州', HZ),
});

function createPage({ search = '?city=shanghai' } = {}) {
  const doc = makeDom(), data = routes(), storeMap = new Map();
  const requests = [];
  const storage = {
    getItem: (k) => (storeMap.has(k) ? storeMap.get(k) : null),
    setItem: (k, v) => storeMap.set(k, String(v)),
    removeItem: (k) => storeMap.delete(k),
  };
  const location = { pathname: '/arkmap/review/index.html', search, hash: '', origin: 'https://example.test', href: BASE + search, replace() {} };
  const setUrl = (u) => {
    const n = new URL(u, BASE + location.search);
    Object.assign(location, { pathname: n.pathname, search: n.search, hash: n.hash, href: n.href });
  };
  const stack = [{ state: null, url: location.pathname + location.search, idx: 0 }];
  let idx = 0;
  const history = {
    get state() { return stack[idx] ? stack[idx].state : null; },
    get length() { return idx + 1; },
    pushState(state, title, url) {
      setUrl(url);
      stack.splice(idx + 1);
      stack.push({ state: JSON.parse(JSON.stringify(state)), url: location.pathname + location.search + location.hash, idx: ++idx });
    },
    replaceState(state, title, url) {
      setUrl(url);
      stack[idx] = { state: JSON.parse(JSON.stringify(state)), url: location.pathname + location.search + location.hash, idx };
    },
    back() {
      if (idx <= 0) return;
      idx -= 1;
      setUrl(stack[idx].url);
      queueMicrotask(() => { for (const fn of (winListeners.popstate || []).slice()) fn({ type: 'popstate', state: history.state }); });
    },
  };
  const winListeners = {};
  const window = {
    document: doc, localStorage: storage, ARKMAP_GUIDE_TIMEOUT_MS: 1000, ARKMAP_GUIDE_OPTIONAL_GRACE_MS: 15,
    scrollTo(x, y) { doc.scrollingElement.scrollTop = y; }, prompt() {}, _listeners: winListeners,
    addEventListener: (t, fn) => (winListeners[t] || (winListeners[t] = [])).push(fn),
  };
  const fetchImpl = (url) => {
    const rel = url.startsWith(NATIONAL) ? url.slice(NATIONAL.length) : null;
    requests.push(rel === null ? url : 'national:' + rel);
    if (rel === null || !Object.prototype.hasOwnProperty.call(data, rel)) return Promise.reject(new Error('offline'));
    const value = data[rel];
    return Promise.resolve({ ok: true, status: 200, async json() { return clone(value); } });
  };
  const Option = function (text, value) { const o = doc.createElement('option'); o.textContent = String(text); o.value = value; return o; };
  const deps = ['window', 'document', 'localStorage', 'fetch', 'URL', 'AbortController', 'setTimeout', 'clearTimeout', 'location', 'history', 'navigator', 'Option', 'console'];
  const values = [window, doc, storage, fetchImpl, URL, AbortController, setTimeout, clearTimeout, location, history, { clipboard: { writeText: () => Promise.resolve() } }, Option, console];
  for (const src of [GUIDE_DATA, GUIDE_JS]) new Function(...deps, src)(...values);
  const el = (id) => doc.getElementById(id);
  const cards = () => el('store-list').querySelectorAll('.store-card');
  const nationalCards = () => el('national-list').querySelectorAll('.national-card');
  const cacheTotals = () => {
    const out = [];
    for (const [k, v] of storeMap.entries()) {
      if (k.includes('trips') || k.includes('guide.city')) out.push([k, v]);
    }
    return out.sort();
  };
  const waitFor = async (pred, label) => {
    for (let i = 0; i < 500; i += 1) {
      try { if (pred()) return; } catch (e) { /* retry */ }
      await new Promise((r) => setTimeout(r, 4));
    }
    throw new Error('等待超时：' + label);
  };
  const searchFor = async (q) => {
    const input = el('q');
    input.value = q;
    input.dispatchEvent({ type: 'input', target: input });
  };
  const change = (id, value) => { const n = el(id); n.value = value; n.dispatchEvent({ type: 'change', target: n }); };
  const cityOptions = () => (el('f-national-city') ? el('f-national-city').childNodes.map((o) => ({ text: o.textContent, value: o.value })) : []);
  return {
    el, doc, location, history, requests, window, cards, nationalCards, waitFor, searchFor, change, cityOptions,
    nationalIds: () => nationalCards().map((c) => c.getAttribute('data-id')),
    cacheTotals,
  };
}

test('全国命中城市选择器：跨城结果计数、可逆筛选与不改变全局城市/缓存/排序', async () => {
  const page = createPage();
  await page.waitFor(() => page.cards().length === SH.length && page.el('state-loading').hidden, '上海加载');
  await page.searchFor('三丽鸥');
  page.el('national-toggle').click();
  await page.waitFor(() => page.nationalCards().length === SH.length + BJ.length + HZ.length, '全国结果');
  assert.equal(page.el('national-city-row').hidden, false, '跨城结果显示城市选择器');
  assert.deepEqual(page.cityOptions(), [
    { text: '全部城市（6）', value: '' },
    { text: '上海（3）', value: 'shanghai' },
    { text: '北京（2）', value: 'beijing' },
    { text: '杭州（1）', value: 'hangzhou' },
  ]);
  assert.equal(page.el('f-national-city').value, '', '默认全部城市');
  const before = page.nationalIds();
  const beforeCity = page.el('f-city').value;
  const beforeStorage = page.cacheTotals();
  const beforeUrl = page.location.href;

  // 选中北京只缩小当前全国结果；全局城市、URL、缓存均不变，其它城市仍出现在选择器中。
  page.change('f-national-city', 'beijing');
  await page.waitFor(() => page.nationalCards().length === BJ.length, '选中北京');
  assert.deepEqual(page.nationalIds().slice().sort(), ['store-bj-001', 'store-bj-004']);
  assert.equal(page.el('f-city').value, beforeCity, '不改变全局城市');
  assert.equal(page.location.href, beforeUrl, '不写全局城市/历史 URL');
  assert.deepEqual(page.cacheTotals(), beforeStorage, '不写收藏/最近城市缓存');
  assert.deepEqual(page.cityOptions(), [
    { text: '全部城市（6）', value: '' },
    { text: '上海（3）', value: 'shanghai' },
    { text: '北京（2）', value: 'beijing' },
    { text: '杭州（1）', value: 'hangzhou' },
  ], '选定城市后其余可选城市仍保留');
  assert.match(page.el('national-status').textContent, /2 家门店/);
  assert.match(page.el('national-status').textContent, /城市：北京/);

  // 恢复全部城市：排序与全量结果不变。
  page.change('f-national-city', '');
  await page.waitFor(() => page.nationalCards().length === SH.length + BJ.length + HZ.length, '恢复全部城市');
  assert.deepEqual(page.nationalIds(), before, '未选城市时排序与结果不变');
  assert.equal(page.el('result-count').hidden, true);
});

test('全国命中城市选择器：数字按其它有效筛选条件的全量门店去重计数', async () => {
  const page = createPage();
  await page.waitFor(() => page.cards().length === SH.length && page.el('state-loading').hidden, '上海加载');
  await page.searchFor('三丽鸥');
  page.el('national-toggle').click();
  await page.waitFor(() => page.nationalCards().length === SH.length + BJ.length + HZ.length, '全国结果');
  page.el('f-obs').click();
  await page.waitFor(() => page.nationalCards().length === 0, '有目击筛选隐藏全部');
  assert.equal(page.el('national-city-row').hidden, true, '其它条件过滤后无门店时隐藏选择器');
  assert.deepEqual(page.cityOptions(), []);

  page.el('f-obs').click();
  await page.waitFor(() => page.nationalCards().length === 6, '取消有目击');
  // 先选中杭州，再叠加仅命中杭州的相关度筛选：已选城市保留，可恢复全部。
  page.change('f-national-city', 'hangzhou');
  await page.waitFor(() => page.nationalCards().length === 1, '选中杭州');
  page.change('f-level', 'main');
  await page.waitFor(() => page.nationalCards().length === 1, '相关度筛选叠加');
  assert.equal(page.el('national-city-row').hidden, false, '已选城市时即使单城也显示选择器');
  assert.deepEqual(page.cityOptions(), [
    { text: '全部城市（1）', value: '' },
    { text: '杭州（1）', value: 'hangzhou' },
  ]);
  assert.equal(page.el('f-national-city').value, 'hangzhou');
  assert.deepEqual(page.nationalIds(), ['store-hz-001']);
  page.change('f-national-city', '');
  await page.waitFor(() => page.el('f-national-city').value === '' && page.el('national-city-row').hidden, '恢复全部城市后单城隐藏');
  assert.equal(page.nationalCards().length, 1);
  assert.equal(page.el('f-national-city').childNodes.length, 0);
});

test('全国命中城市选择器：单城无选择时隐藏；切换关键词/退出全国/重置后清理', async () => {
  const page = createPage();
  await page.waitFor(() => page.cards().length === SH.length && page.el('state-loading').hidden, '上海加载');
  await page.searchFor('三丽鸥');
  page.el('national-toggle').click();
  await page.waitFor(() => page.nationalCards().length === 6, '全国结果');
  page.change('f-national-city', 'shanghai');
  await page.waitFor(() => page.nationalCards().length === SH.length, '选中上海');

  // 切换关键词：清理选择器并隐藏。
  await page.searchFor('上海');
  await page.waitFor(() => page.el('national-city-row').hidden && page.nationalCards().length === SH.length, '切换关键词清理');
  assert.equal(page.el('f-national-city').value, '', '城市选择已清除');
  assert.equal(page.el('f-national-city').childNodes.length, 0, '单城未选时隐藏选择器');

  // 再次选择后退出全国：清理。
  await page.searchFor('三丽鸥');
  await page.waitFor(() => page.nationalCards().length === 6 && page.el('f-national-city').value === '', '新关键词全部城市');
  page.change('f-national-city', 'beijing');
  await page.waitFor(() => page.nationalCards().length === BJ.length, '选中北京');
  page.el('national-toggle').click();
  await page.waitFor(() => page.el('national-panel').hidden, '退出全国');
  assert.equal(page.el('national-city-row').hidden, true);
  assert.equal(page.el('f-national-city').value, '');

  // 重新进入全国并选择城市后重置筛选：清理选择与城市筛选。
  page.el('national-toggle').click();
  await page.waitFor(() => page.nationalCards().length === 6, '重新进入全国');
  page.change('f-national-city', 'shanghai');
  await page.waitFor(() => page.nationalCards().length === SH.length, '再次选中上海');
  page.el('national-reset-filters').click();
  await page.waitFor(() => page.nationalCards().length === 6, '重置清除城市选择');
  assert.equal(page.el('f-national-city').value, '');
  assert.equal(page.el('national-reset-filters').hidden, true);
});

test('全国命中城市选择器：进入详情再返回保留选择，同城/异城卡片文案正确', async () => {
  const page = createPage();
  await page.waitFor(() => page.cards().length === SH.length && page.el('state-loading').hidden, '上海加载');
  await page.searchFor('三丽鸥');
  page.el('national-toggle').click();
  await page.waitFor(() => page.nationalCards().length === 6, '全国结果');
  page.change('f-national-city', 'beijing');
  await page.waitFor(() => page.nationalCards().length === BJ.length, '选中北京');
  // 选中北京时上海卡片不可见：改为选中全部城市检查同城文案。
  page.change('f-national-city', '');
  await page.waitFor(() => page.nationalCards().length === 6, '全部城市');
  const cards = page.nationalCards();
  const shCard = cards.find((c) => c.getAttribute('data-id') === 'store-sh-001');
  const bjCard = cards.find((c) => c.getAttribute('data-id') === 'store-bj-001');
  const actionOf = (card) => card.querySelector('.national-action').textContent;
  assert.equal(actionOf(shCard), '查看详情', '同城卡片');
  assert.equal(actionOf(bjCard), '切换到北京并查看详情', '异城卡片');

  // 选择北京后打开详情，关闭后保留北京选择。
  page.change('f-national-city', 'beijing');
  await page.waitFor(() => page.nationalCards().length === BJ.length, '再次选中北京');
  const target = page.nationalCards().find((c) => c.getAttribute('data-id') === 'store-bj-004');
  target.focus();
  page.el('national-list').dispatchEvent({ type: 'click', target });
  await page.waitFor(() => !page.el('detail').hidden && page.el('detail-title').textContent.includes('北京门店004'), '北京详情');
  assert.equal(page.el('f-city').value, 'beijing', '详情切换全局城市');
  page.el('detail-close').click();
  await page.waitFor(() => page.el('detail').hidden && !page.el('national-panel').hidden && page.nationalCards().length === BJ.length, '返回全国结果');
  assert.equal(page.el('f-city').value, 'shanghai', '返回原全局城市');
  assert.equal(page.el('f-national-city').value, 'beijing', '返回保留城市选择');
  assert.equal(page.el('national-city-row').hidden, false);
  assert.equal(page.doc.activeElement.getAttribute('data-id'), 'store-bj-004');
  assert.deepEqual(page.nationalIds().slice().sort(), ['store-bj-001', 'store-bj-004']);
});

test('全国命中城市选择器静态约束：原生 select、无横向滚动标签、无外部资源', () => {
  assert.match(HTML, /id="national-city-row"[^>]*hidden/);
  assert.match(HTML, /id="f-national-city"/);
  assert.match(HTML, /<label[^>]*for="f-national-city"/);
  assert.match(HTML, /<select id="f-national-city"/);
  assert.match(CSS, /\.national-city-row/);
  assert.match(CSS, /\.national-city-row \.national-city-select/);
  assert.match(GUIDE_JS, /syncNationalCityFilter/);
  assert.match(GUIDE_JS, /nationalCityCounts/);
  assert.match(GUIDE_JS, /nationalCityOrder/);
  assert.match(GUIDE_JS, /filterNationalCity/);
  assert.ok(!/innerHTML|outerHTML|insertAdjacentHTML|document\.write/.test(GUIDE_JS));
});
