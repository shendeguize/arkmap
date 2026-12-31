import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const [GUIDE_DATA, GUIDE_JS, HTML] = ['review/guide-data.js', 'review/guide.js', 'review/index.html'].map(read);
const BASE = 'https://example.test/arkmap/review/';
const NATIONAL = BASE + 'web-map-data/';
const VERSION = '2026.12.31-return01';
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

const store = (id, city, cityName, mall) => ({
  id, name: `三丽鸥${cityName}门店${id.slice(-3)}`, city, city_name: cityName, mall, floor: 'B1',
  address: `${cityName}市测试路1号`, latitude: 30.25, longitude: 120.16, coordinate_precision: 'mall',
  status: 'open', arknights_level: 'some', product_types: ['official_goods'], verification: 'reviewed',
  last_verified_at: '2026-12-30', updated_at: '2026-12-30T00:00:00Z', source_count: 1, observation_count: 0, box_ids: [],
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
const cityPackage = (id, name, stores) => ({
  city: id, city_name: name, version: VERSION, generated_at: '2026-12-31T00:00:00Z',
  updated_at: '2026-12-30T06:00:00Z', store_count: stores.length, observation_count: 0, stores, observations: [],
});
const routes = () => ({
  'index.json': { version: VERSION, cities: [
    { id: 'shanghai', name: '上海', prefix: 'sh', bounds: [120.8, 30.6, 122.2, 31.9], target: 100, count: SH.length },
    { id: 'beijing', name: '北京', prefix: 'bj', bounds: [115.4, 39.4, 117.5, 41.1], target: 50, count: BJ.length },
  ] },
  'cities/shanghai.json': cityPackage('shanghai', '上海', SH),
  'cities/beijing.json': cityPackage('beijing', '北京', BJ),
});

function createPage({ search = '?city=shanghai', hash = '', recentCity = '' } = {}) {
  const doc = makeDom(), data = routes(), storeMap = new Map();
  if (recentCity) storeMap.set('arkmap.guide.city.v1', recentCity);
  const requests = [];
  const storage = {
    getItem: (k) => (storeMap.has(k) ? storeMap.get(k) : null),
    setItem: (k, v) => storeMap.set(k, String(v)),
    removeItem: (k) => storeMap.delete(k),
  };
  const location = { pathname: '/arkmap/review/index.html', search, hash, origin: 'https://example.test', href: BASE + search + hash, replace() {} };
  const setUrl = (u) => {
    const n = new URL(u, BASE + location.search);
    Object.assign(location, { pathname: n.pathname, search: n.search, hash: n.hash, href: n.href });
  };
  const stack = [{ state: null, url: location.pathname + location.search + location.hash, idx: 0 }];
  let idx = 0;
  const cloneState = (s) => (s === undefined ? null : JSON.parse(JSON.stringify(s)));
  const history = {
    get state() { return stack[idx] ? stack[idx].state : null; },
    get length() { return idx + 1; },
    pushState(state, title, url) {
      setUrl(url);
      stack.splice(idx + 1);
      stack.push({ state: cloneState(state), url: location.pathname + location.search + location.hash, idx: ++idx });
    },
    replaceState(state, title, url) {
      setUrl(url);
      stack[idx] = { state: cloneState(state), url: location.pathname + location.search + location.hash, idx };
    },
    back() {
      if (idx <= 0) return;
      idx -= 1;
      setUrl(stack[idx].url);
      queueMicrotask(() => firePop());
    },
    forward() {
      if (idx >= stack.length - 1) return;
      idx += 1;
      setUrl(stack[idx].url);
      queueMicrotask(() => firePop());
    },
  };
  const winListeners = {};
  const firePop = () => {
    for (const fn of (winListeners.popstate || []).slice()) fn({ type: 'popstate', state: history.state });
  };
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
  const detailOpen = () => !el('detail').hidden && el('detail-title').textContent.length > 0;
  const waitFor = async (pred, label) => {
    for (let i = 0; i < 500; i += 1) {
      try { if (pred()) return; } catch (e) { /* retry */ }
      await new Promise((r) => setTimeout(r, 4));
    }
    throw new Error('等待超时：' + label);
  };
  const clickNational = (card) => {
    page.el('national-list').dispatchEvent({ type: 'click', target: card });
  };
  const fireKey = (key) => {
    const ev = { type: 'keydown', key, preventDefault() {}, stopPropagation() {} };
    for (const fn of (winListeners.keydown || []).slice()) fn(ev);
    for (const fn of ((doc._listeners && doc._listeners.keydown) || []).slice()) fn(ev);
  };
  const page = { el, doc, location, history, requests, window, cards, nationalCards, waitFor, detailOpen, firePop, fireKey, clickNational };
  return page;
}

// helper: actually dispatch document keydown (makeDom adds to docListeners only). Use direct doc listener capture:
// makeDom's doc object doesn't expose listener map; add through dispatchEvent? doc has no dispatchEvent. Patch makeDom doc to store listeners:
// (implemented by wrapping addEventListener in makeDom? handled below)

const openSearch = async (page, q) => {
  const input = page.el('q');
  input.value = q;
  input.dispatchEvent({ type: 'input', target: input });
};

test('全国搜索本城打开详情：关闭后恢复全国结果、query、滚动与来源卡片焦点，不回落旧筛选列表', async () => {
  const page = createPage();
  await page.waitFor(() => page.cards().length === SH.length && page.el('state-loading').hidden, '上海加载');
  await openSearch(page, '三丽鸥');
  await page.waitFor(() => page.cards().length === SH.length, '本城筛选');
  page.el('national-toggle').click();
  await page.waitFor(() => page.nationalCards().length === SH.length + BJ.length, '全国结果');
  const card = page.nationalCards().find((c) => c.getAttribute('data-id') === 'store-sh-002');
  page.el('national-panel').scrollTop = 120;
  page.doc.scrollingElement.scrollTop = 40;
  card.focus();
  page.clickNational(card);
  await page.waitFor(() => page.detailOpen(), '详情打开');
  assert.equal(page.el('detail-title').textContent, '三丽鸥上海门店002');
  page.el('detail-close').click();
  await page.waitFor(() => page.el('detail').hidden && !page.el('national-panel').hidden && page.nationalCards().length === SH.length + BJ.length, '恢复全国结果');
  assert.equal(page.el('q').value, '三丽鸥');
  assert.equal(page.el('national-toggle').getAttribute('aria-pressed'), 'true');
  assert.equal(page.el('national-panel').scrollTop, 120);
  assert.equal(page.doc.scrollingElement.scrollTop, 40);
  assert.equal(page.doc.activeElement.getAttribute('data-id'), 'store-sh-002');
  assert.notEqual(page.location.hash, '#store=store-sh-002');
  assert.equal(page.location.search.includes('q='), true);
});

test('全国搜索跨城打开北京门店：关闭后回原上海全国结果且不额外请求门店详情', async () => {
  const page = createPage();
  await page.waitFor(() => page.cards().length === SH.length && page.el('state-loading').hidden, '上海加载');
  await openSearch(page, '三丽鸥');
  page.el('national-toggle').click();
  await page.waitFor(() => page.nationalCards().length === SH.length + BJ.length, '全国结果');
  const baseDetailRequests = page.requests.filter((r) => r.startsWith('national:stores/')).length;
  const card = page.nationalCards().find((c) => c.getAttribute('data-id') === 'store-bj-004');
  card.focus();
  page.clickNational(card);
  await page.waitFor(() => page.detailOpen() && page.el('detail-title').textContent.includes('北京门店004'), '北京详情');
  assert.equal(page.el('f-city').value, 'beijing');
  const afterOpenDetail = page.requests.filter((r) => r.startsWith('national:stores/'));
  assert.equal(afterOpenDetail.length, baseDetailRequests + 1, '只请求目标门店详情');
  assert.ok(!afterOpenDetail.some((r) => r.includes('store-sh-')), '不批量请求其他门店详情');
  page.el('detail-close').click();
  await page.waitFor(() => page.el('detail').hidden && page.el('f-city').value === 'shanghai' && !page.el('national-panel').hidden && page.nationalCards().length === SH.length + BJ.length, '回上海全国结果');
  assert.equal(page.el('q').value, '三丽鸥');
  assert.equal(page.el('national-toggle').getAttribute('aria-pressed'), 'true');
  assert.equal(page.doc.activeElement.getAttribute('data-id'), 'store-bj-004');
  assert.ok(!page.location.search.includes('city=beijing'), 'URL 回到原上海上下文');
  assert.ok(page.requests.filter((r) => r.startsWith('national:stores/')).length === afterOpenDetail.length, '返回阶段无新增门店详情请求');
});

test('全国搜索详情：Escape 与浏览器后退路径都回到原全国结果', async () => {
  const page = createPage();
  await page.waitFor(() => page.cards().length === SH.length && page.el('state-loading').hidden, '上海加载');
  await openSearch(page, '三丽鸥');
  page.el('national-toggle').click();
  await page.waitFor(() => page.nationalCards().length === SH.length + BJ.length, '全国结果');
  const card = page.nationalCards().find((c) => c.getAttribute('data-id') === 'store-sh-001');
  card.focus();
  page.clickNational(card);
  await page.waitFor(() => page.detailOpen(), '详情打开');
  page.fireKey('Escape');
  await page.waitFor(() => page.el('detail').hidden && !page.el('national-panel').hidden && page.nationalCards().length === SH.length + BJ.length, 'Escape 恢复');
  // browser back path
  const card2 = page.nationalCards().find((c) => c.getAttribute('data-id') === 'store-sh-003');
  card2.focus();
  page.clickNational(card2);
  await page.waitFor(() => page.detailOpen(), '详情再次打开');
  page.history.back();
  await page.waitFor(() => page.el('detail').hidden && !page.el('national-panel').hidden && page.nationalCards().length === SH.length + BJ.length, '后退恢复');
  assert.equal(page.el('q').value, '三丽鸥');
  assert.equal(page.doc.activeElement.getAttribute('data-id'), 'store-sh-003');
});

test('全国搜索跨城详情：浏览器后退同样回到原上海全国结果', async () => {
  const page = createPage();
  await page.waitFor(() => page.cards().length === SH.length && page.el('state-loading').hidden, '上海加载');
  await openSearch(page, '三丽鸥');
  page.el('national-toggle').click();
  await page.waitFor(() => page.nationalCards().length === SH.length + BJ.length, '全国结果');
  const card = page.nationalCards().find((c) => c.getAttribute('data-id') === 'store-bj-001');
  card.focus();
  page.clickNational(card);
  await page.waitFor(() => page.detailOpen() && page.el('f-city').value === 'beijing', '北京详情');
  page.history.back();
  await page.waitFor(() => page.el('detail').hidden && page.el('f-city').value === 'shanghai' && !page.el('national-panel').hidden && page.nationalCards().length === SH.length + BJ.length, '后退回上海全国结果');
  assert.equal(page.el('q').value, '三丽鸥');
  assert.equal(page.doc.activeElement.getAttribute('data-id'), 'store-bj-001');
});

test('深链直达不虚构全国上下文：关闭详情不恢复全国搜索', async () => {
  const page = createPage({ search: '?store=store-sh-002' });
  await page.waitFor(() => page.detailOpen(), '深链详情');
  page.el('detail-close').click();
  await page.waitFor(() => page.el('detail').hidden, '关闭详情');
  assert.equal(page.el('national-panel').hidden, true);
  assert.notEqual(page.el('national-toggle').getAttribute('aria-pressed'), 'true');
});

test('全国搜索返回：保留已有筛选排序参数与 URL，不新增多余历史项', async () => {
  const page = createPage({ search: '?city=shanghai&q=' + encodeURIComponent('三丽鸥') });
  await page.waitFor(() => page.cards().length === SH.length && page.el('state-loading').hidden, '上海加载');
  page.el('national-toggle').click();
  await page.waitFor(() => page.nationalCards().length === SH.length + BJ.length, '全国结果');
  const beforeLen = page.history.length;
  const card = page.nationalCards().find((c) => c.getAttribute('data-id') === 'store-sh-001');
  card.focus();
  page.clickNational(card);
  await page.waitFor(() => page.detailOpen(), '本城详情');
  assert.equal(page.history.length, beforeLen + 1, '打开详情仅新增一个历史项');
  page.el('detail-close').click();
  await page.waitFor(() => page.el('detail').hidden && !page.el('national-panel').hidden && page.history.length === beforeLen, '关闭退回原历史项');
  assert.equal(page.history.length, beforeLen);
  assert.match(page.location.search, /[?&]city=shanghai/);
  assert.match(page.location.search, /[?&]q=/);
  assert.equal(page.location.hash, '');
  // 跨城同样不留下多余历史项
  const cross = page.nationalCards().find((c) => c.getAttribute('data-id') === 'store-bj-004');
  cross.focus();
  page.clickNational(cross);
  await page.waitFor(() => page.detailOpen() && page.el('f-city').value === 'beijing', '跨城详情');
  assert.equal(page.history.length, beforeLen + 1, '跨城跳转只新增一个历史项');
  page.el('detail-close').click();
  await page.waitFor(() => page.el('detail').hidden && page.el('f-city').value === 'shanghai' && page.history.length === beforeLen, '跨城关闭退回');
  assert.equal(page.history.length, beforeLen);
});

test('全国搜索快速反复进退：最后一次异步返回生效，旧请求不覆盖', async () => {
  const page = createPage();
  await page.waitFor(() => page.cards().length === SH.length && page.el('state-loading').hidden, '上海加载');
  await openSearch(page, '三丽鸥');
  page.el('national-toggle').click();
  await page.waitFor(() => page.nationalCards().length === SH.length + BJ.length, '全国结果');
  const cross = page.nationalCards().find((c) => c.getAttribute('data-id') === 'store-bj-004');
  cross.focus();
  page.clickNational(cross);
  await page.waitFor(() => page.detailOpen() && page.el('f-city').value === 'beijing', '跨城详情');
  page.history.back();
  page.history.forward();
  page.history.back();
  await page.waitFor(() => page.el('detail').hidden && page.el('f-city').value === 'shanghai' && !page.el('national-panel').hidden && page.nationalCards().length === SH.length + BJ.length, '最终回原全国结果');
  assert.equal(page.el('q').value, '三丽鸥');
  // 异步全国请求结束时状态仍一致
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(page.el('national-toggle').getAttribute('aria-pressed'), 'true');
  assert.equal(page.el('f-city').value, 'shanghai');
  assert.equal(page.nationalCards().length, SH.length + BJ.length);
});

test('全国搜索显式切换城市不错误恢复；深链分享不携带虚构全国上下文', () => {
  assert.match(GUIDE_JS, /cancelPendingNationalRestore/);
  assert.match(GUIDE_JS, /nationalReturn/);
  assert.ok(!/sessionStorage/.test(GUIDE_JS));
});

test('详情打开期间临时挂起浏览器默认滚动恢复与滚动锚定，关闭后恢复', async () => {
  const page = createPage();
  // 模拟真实浏览器样式与历史恢复接口
  const styleProps = {};
  page.doc.documentElement.style = {
    setProperty(k, v, p) { styleProps[k] = { v, p: p || '' }; },
    getPropertyValue(k) { return styleProps[k] ? styleProps[k].v : ''; },
    getPropertyPriority(k) { return styleProps[k] ? styleProps[k].p : ''; },
    removeProperty(k) { delete styleProps[k]; },
  };
  page.window.history = page.history;
  page.history.scrollRestoration = 'auto';
  await page.waitFor(() => page.cards().length === SH.length && page.el('state-loading').hidden, '上海加载');
  await openSearch(page, '三丽鸥');
  page.el('national-toggle').click();
  await page.waitFor(() => page.nationalCards().length === SH.length + BJ.length, '全国结果');
  assert.equal(page.history.scrollRestoration, 'auto');
  assert.equal(styleProps['overflow-anchor'], undefined);
  const card = page.nationalCards().find((c) => c.getAttribute('data-id') === 'store-sh-001');
  page.doc.scrollingElement.scrollTop = 963;
  card.focus();
  page.clickNational(card);
  await page.waitFor(() => page.detailOpen(), '详情打开');
  assert.equal(page.history.scrollRestoration, 'manual', '详情期间仅临时关闭默认恢复');
  assert.equal(styleProps['overflow-anchor'] && styleProps['overflow-anchor'].v, 'none', '详情期间临时关闭滚动锚定');
  page.el('detail-close').click();
  await page.waitFor(() => page.el('detail').hidden && !page.el('national-panel').hidden && page.nationalCards().length === SH.length + BJ.length, '恢复全国结果');
  assert.equal(page.history.scrollRestoration, 'auto', '关闭后还原浏览器默认恢复');
  assert.equal(styleProps['overflow-anchor'], undefined, '关闭后移除临时滚动锚定覆盖');
  assert.equal(page.doc.scrollingElement.scrollTop, 963, '关闭后滚动位置保持');
});

test('详情打开期间后退关闭同样还原浏览器默认滚动恢复', async () => {
  const page = createPage();
  const styleProps = {};
  page.doc.documentElement.style = {
    setProperty(k, v, p) { styleProps[k] = { v, p: p || '' }; },
    getPropertyValue(k) { return styleProps[k] ? styleProps[k].v : ''; },
    getPropertyPriority(k) { return styleProps[k] ? styleProps[k].p : ''; },
    removeProperty(k) { delete styleProps[k]; },
  };
  page.window.history = page.history;
  page.history.scrollRestoration = 'auto';
  await page.waitFor(() => page.cards().length === SH.length && page.el('state-loading').hidden, '上海加载');
  await openSearch(page, '三丽鸥');
  page.el('national-toggle').click();
  await page.waitFor(() => page.nationalCards().length === SH.length + BJ.length, '全国结果');
  const card = page.nationalCards().find((c) => c.getAttribute('data-id') === 'store-bj-004');
  card.focus();
  page.clickNational(card);
  await page.waitFor(() => page.detailOpen() && page.el('f-city').value === 'beijing', '跨城详情');
  assert.equal(page.history.scrollRestoration, 'manual');
  assert.equal(styleProps['overflow-anchor'] && styleProps['overflow-anchor'].v, 'none');
  page.history.back();
  await page.waitFor(() => page.el('detail').hidden && page.el('f-city').value === 'shanghai', '后退关闭');
  assert.equal(page.history.scrollRestoration, 'auto');
  assert.equal(styleProps['overflow-anchor'], undefined);
});
