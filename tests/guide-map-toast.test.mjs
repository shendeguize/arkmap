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
const VERSION = '2027.01.01-maptoast';
const clone = (v) => JSON.parse(JSON.stringify(v));
const UNAVAILABLE_TOAST = '地图暂时不可用，已切换为列表查店';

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
    scrollIntoView() {},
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
  id, name: `门店${id}`, city, city_name: cityName, mall, floor: 'B1',
  address: `${cityName}市测试路1号`, latitude: 30.25, longitude: 120.16, coordinate_precision: 'mall',
  status: 'open', arknights_level: 'some', product_types: ['official_goods'], verification: 'reviewed',
  last_verified_at: '2026-12-30', updated_at: '2026-12-30T00:00:00Z', source_count: 1, observation_count: 0, box_ids: [],
});
const SH = [
  store('store-sh-001', 'shanghai', '上海', '上海商场A'),
  store('store-sh-002', 'shanghai', '上海', '上海商场B'),
];
const cityPackage = (id, name, stores) => ({
  city: id, city_name: name, version: VERSION, generated_at: '2026-12-31T00:00:00Z',
  updated_at: '2026-12-30T06:00:00Z', store_count: stores.length, observation_count: 0, stores, observations: [],
});
const routes = () => ({
  'index.json': { version: VERSION, cities: [
    { id: 'shanghai', name: '上海', prefix: 'sh', bounds: [120.8, 30.6, 122.2, 31.9], target: 100, count: SH.length },
  ] },
  'cities/shanghai.json': cityPackage('shanghai', '上海', SH),
});

function createPage({ search = '?city=shanghai', mapMode = 'ok', gateCity = false, failCity = false, failOnce = false, malformed = false } = {}) {
  const doc = makeDom(), data = routes(), storeMap = new Map();
  const requests = [];
  const updates = [];
  let mountCalls = 0;
  let cityCalls = 0;
  let releaseCity = null;
  const cityGate = gateCity
    ? new Promise((resolve) => { releaseCity = resolve; })
    : Promise.resolve();
  const storage = {
    getItem: (k) => (storeMap.has(k) ? storeMap.get(k) : null),
    setItem: (k, v) => storeMap.set(k, String(v)),
    removeItem: (k) => storeMap.delete(k),
  };
  const location = { pathname: '/arkmap/review/index.html', search, hash: '', origin: 'https://example.test', href: BASE + search };
  const setUrl = (u) => {
    const n = new URL(u, BASE + location.search);
    Object.assign(location, { pathname: n.pathname, search: n.search, hash: n.hash, href: n.href });
  };
  const stack = [{ state: null, url: location.pathname + location.search + location.hash }];
  let idx = 0;
  const history = {
    get state() { return stack[idx] ? stack[idx].state : null; },
    get length() { return idx + 1; },
    pushState(state, title, url) { setUrl(url); stack.splice(idx + 1); stack.push({ state: clone(state), url: location.pathname + location.search + location.hash }); idx = stack.length - 1; },
    replaceState(state, title, url) { setUrl(url); stack[idx] = { state: clone(state), url: location.pathname + location.search + location.hash }; },
    back() {},
    forward() {},
  };
  const winListeners = {};
  const window = {
    document: doc, localStorage: storage, ARKMAP_GUIDE_TIMEOUT_MS: 2000, ARKMAP_GUIDE_OPTIONAL_GRACE_MS: 15,
    scrollTo() {}, prompt() {}, _listeners: winListeners,
    addEventListener: (t, fn) => (winListeners[t] || (winListeners[t] = [])).push(fn),
  };
  if (mapMode === 'ok' || mapMode === 'flaky') {
    window.ArkMap = {
      mount(container, onSelect) {
        mountCalls += 1;
        if (mapMode === 'flaky' && mountCalls === 1) throw new Error('mount failed');
        return {
          update(stores, activeId, cityMeta) { updates.push({ ids: stores.map((s) => s.id), activeId, cityMeta }); },
          destroy() {},
        };
      },
    };
  } else if (mapMode === 'throw') {
    window.ArkMap = { mount() { mountCalls += 1; throw new Error('mount failed'); } };
  }
  const fetchImpl = (url) => {
    const rel = url.startsWith(NATIONAL) ? url.slice(NATIONAL.length) : null;
    requests.push(rel === null ? url : 'national:' + rel);
    if (rel === null || !Object.prototype.hasOwnProperty.call(data, rel)) return Promise.reject(new Error('offline'));
    if (rel === 'cities/shanghai.json') {
      return cityGate.then(() => {
        cityCalls += 1;
        if (failCity) return Promise.reject(new Error('network down'));
        if (failOnce && cityCalls === 1) return Promise.reject(new Error('network down once'));
        if (malformed) {
          return { ok: true, status: 200, async json() { return { city: 'shanghai', version: VERSION, stores: 'not-array' }; } };
        }
        const value = data[rel];
        return { ok: true, status: 200, async json() { return clone(value); } };
      });
    }
    const value = data[rel];
    return Promise.resolve({ ok: true, status: 200, async json() { return clone(value); } });
  };
  const Option = function (text, value) { const o = doc.createElement('option'); o.textContent = String(text); o.value = value; return o; };
  const deps = ['window', 'document', 'localStorage', 'fetch', 'URL', 'AbortController', 'setTimeout', 'clearTimeout', 'location', 'history', 'navigator', 'Option', 'console'];
  const values = [window, doc, storage, fetchImpl, URL, AbortController, setTimeout, clearTimeout, location, history, { clipboard: { writeText: () => Promise.resolve() } }, Option, console];
  for (const src of [GUIDE_DATA, GUIDE_JS]) new Function(...deps, src)(...values);
  const el = (id) => doc.getElementById(id);
  const cards = () => el('store-list').querySelectorAll('.store-card').length;
  const waitFor = async (pred, label) => {
    for (let i = 0; i < 500; i += 1) {
      try { if (pred()) return; } catch (e) { /* retry */ }
      await new Promise((r) => setTimeout(r, 4));
    }
    throw new Error('等待超时：' + label);
  };
  const release = () => { if (releaseCity) releaseCity(); };
  return { el, doc, location, history, requests, updates, window, cards, waitFor, release, mountCalls: () => mountCalls };
}

test('正常打开：加载中切到地图不应显示过期提示，加载完成后进入地图视图', async () => {
  const page = createPage({ search: '?city=shanghai&view=map', gateCity: true });
  await page.waitFor(() => page.requests.some((r) => r === 'national:cities/shanghai.json'), '城市请求已发出');
  page.el('view-map').click();
  assert.equal(page.el('toast').hidden, true, '加载中切地图不得显示不可用提示');
  assert.notEqual(page.el('toast').textContent, UNAVAILABLE_TOAST);
  assert.match(page.location.search, /[?&]view=map/, '加载中切地图应保留 URL 的 view=map');
  page.release();
  await page.waitFor(() => page.cards() === SH.length && page.el('state-loading').hidden, '上海加载完成');
  assert.equal(page.el('toast').hidden, true, '加载完成后不应遗留过期不可用提示');
  assert.equal(page.el('shell').getAttribute('data-view'), 'map', '加载完成后应进入地图视图');
  assert.equal(page.el('map-fallback').hidden, true, '正常地图不应显示降级面板');
  assert.ok(page.mountCalls() >= 1, '应挂载地图');
  assert.ok(page.updates.some((u) => u.ids.length === SH.length), '地图应收到门店数据');
});

test('正常打开：无 view=map 链接时加载中点击地图，加载完成后进入地图且不误报不可用', async () => {
  const page = createPage({ search: '?city=shanghai', gateCity: true });
  await page.waitFor(() => page.requests.some((r) => r === 'national:cities/shanghai.json'), '城市请求已发出');
  page.el('view-map').click();
  assert.equal(page.el('toast').hidden, true, '加载中点击地图不得误报不可用');
  assert.match(page.location.search, /[?&]view=map/);
  page.release();
  await page.waitFor(() => page.cards() === SH.length && page.el('state-loading').hidden, '上海加载完成');
  assert.equal(page.el('toast').hidden, true);
  assert.equal(page.el('shell').getAttribute('data-view'), 'map');
  assert.match(page.location.search, /[?&]view=map/);
});

test('加载中显式选择优先于 URL 初始 view=map：点击列表取消初始地图且不再回写 view=map', async () => {
  const page = createPage({ search: '?city=shanghai&view=map', gateCity: true });
  await page.waitFor(() => page.requests.some((r) => r === 'national:cities/shanghai.json'), '城市请求已发出');
  page.el('view-list').click();
  assert.equal(page.el('shell').getAttribute('data-view'), 'list');
  assert.doesNotMatch(page.location.search, /[?&]view=map/);
  page.release();
  await page.waitFor(() => page.cards() === SH.length && page.el('state-loading').hidden, '上海加载完成');
  assert.equal(page.el('shell').getAttribute('data-view'), 'list', '加载中显式选列表后加载完成应保持列表');
  assert.doesNotMatch(page.location.search, /[?&]view=map/, 'URL 不应重新写回 view=map');
  assert.equal(page.el('toast').hidden, true);
  assert.equal(page.el('map-fallback').hidden, true);
});

test('加载中先点地图再点列表：最终列表、无提示，URL 不含 view=map', async () => {
  const page = createPage({ search: '?city=shanghai', gateCity: true });
  await page.waitFor(() => page.requests.some((r) => r === 'national:cities/shanghai.json'), '城市请求已发出');
  page.el('view-map').click();
  assert.match(page.location.search, /[?&]view=map/);
  page.el('view-list').click();
  assert.doesNotMatch(page.location.search, /[?&]view=map/);
  page.release();
  await page.waitFor(() => page.cards() === SH.length && page.el('state-loading').hidden, '上海加载完成');
  assert.equal(page.el('shell').getAttribute('data-view'), 'list');
  assert.equal(page.el('toast').hidden, true);
  assert.doesNotMatch(page.location.search, /[?&]view=map/);
});

test('ArkMap 不可用且加载中点击地图：加载完成后降级列表并提示一次，URL 去掉 view=map', async () => {
  const page = createPage({ search: '?city=shanghai', mapMode: 'missing', gateCity: true });
  await page.waitFor(() => page.requests.some((r) => r === 'national:cities/shanghai.json'), '城市请求已发出');
  page.el('view-map').click();
  assert.equal(page.el('shell').getAttribute('data-view'), 'map');
  assert.equal(page.el('toast').hidden, true, '加载中不应提前提示');
  page.release();
  await page.waitFor(() => page.cards() === SH.length && page.el('state-loading').hidden, '上海加载完成');
  assert.equal(page.el('shell').getAttribute('data-view'), 'list');
  assert.equal(page.el('map-fallback').hidden, false);
  assert.equal(page.el('toast').hidden, false, '地图真实不可用应提示，不应静默降级');
  assert.equal(page.el('toast').textContent, UNAVAILABLE_TOAST);
  assert.doesNotMatch(page.location.search, /[?&]view=map/);
});

test('ArkMap 挂载抛错且加载中点击地图：加载完成后降级列表并提示一次', async () => {
  const page = createPage({ search: '?city=shanghai', mapMode: 'throw', gateCity: true });
  await page.waitFor(() => page.requests.some((r) => r === 'national:cities/shanghai.json'), '城市请求已发出');
  page.el('view-map').click();
  page.release();
  await page.waitFor(() => page.cards() === SH.length && page.el('state-loading').hidden, '上海加载完成');
  assert.equal(page.el('shell').getAttribute('data-view'), 'list');
  assert.equal(page.el('map-fallback').hidden, false);
  assert.equal(page.el('toast').hidden, false, '挂载失败应提示不可用');
  assert.equal(page.el('toast').textContent, UNAVAILABLE_TOAST);
  assert.doesNotMatch(page.location.search, /[?&]view=map/);
});

test('真实失败：ArkMap 不可用时仍降级到列表并提示，不隐藏降级面板', async () => {
  const page = createPage({ search: '?city=shanghai', mapMode: 'missing' });
  await page.waitFor(() => page.cards() === SH.length && page.el('state-loading').hidden, '上海加载完成');
  assert.equal(page.el('map-fallback').hidden, false, '缺少 ArkMap 应显示降级面板');
  page.el('view-map').click();
  assert.equal(page.el('shell').getAttribute('data-view'), 'list');
  assert.equal(page.el('toast').hidden, false, '真实不可用应提示');
  assert.equal(page.el('toast').textContent, UNAVAILABLE_TOAST);
  assert.doesNotMatch(page.location.search, /[?&]view=map/);
});

test('真实失败：ArkMap 挂载抛错时降级到列表并保留真实提示，重试加载后可恢复地图', async () => {
  const page = createPage({ search: '?city=shanghai&view=map', mapMode: 'flaky' });
  await page.waitFor(() => page.cards() === SH.length && page.el('state-loading').hidden, '上海加载完成');
  assert.equal(page.el('map-fallback').hidden, false, '挂载失败应显示降级面板');
  assert.equal(page.el('shell').getAttribute('data-view'), 'list');
  assert.equal(page.el('toast').hidden, false, '挂载失败应提示不可用');
  assert.equal(page.el('toast').textContent, UNAVAILABLE_TOAST);
  assert.doesNotMatch(page.location.search, /[?&]view=map/);
  page.el('view-map').click();
  assert.equal(page.el('shell').getAttribute('data-view'), 'list');
  assert.equal(page.el('toast').hidden, false, '挂载失败仍应提示');
  assert.equal(page.el('toast').textContent, UNAVAILABLE_TOAST);
  page.el('reload-data').click();
  await page.waitFor(() => page.el('map-fallback').hidden && page.el('map-canvas').hidden === false, '重试挂载成功');
  assert.ok(page.mountCalls() >= 2, '重试应再次挂载地图');
  page.el('view-map').click();
  assert.equal(page.el('shell').getAttribute('data-view'), 'map');
  assert.equal(page.el('map-fallback').hidden, true);
});

test('真实失败：数据加载失败且加载中点击地图时保留数据错误与重试，不提示地图不可用', async () => {
  const page = createPage({ search: '?city=shanghai', failCity: true, gateCity: true });
  await page.waitFor(() => page.requests.some((r) => r === 'national:cities/shanghai.json'), '城市请求已发出');
  page.el('view-map').click();
  page.release();
  await page.waitFor(() => page.el('state-error').hidden === false, '加载失败错误态');
  assert.equal(page.el('shell').getAttribute('data-view'), 'list');
  assert.equal(page.el('state-error').hidden, false, '不得隐藏真实数据错误');
  assert.equal(page.el('state-loading').hidden, true);
  assert.notEqual(page.el('toast').textContent, UNAVAILABLE_TOAST, '数据错误不应提示地图不可用/可查列表');
  assert.equal(page.el('toast').hidden, true, '数据错误不应弹地图不可用提示');
  assert.doesNotMatch(page.location.search, /[?&]view=map/);
  assert.equal(page.el('retry-load').hidden, false, '重试入口应可见/存在');
});

test('真实失败：数据加载失败后点击地图仍提示不可用并保留错误态/重试入口', async () => {
  const page = createPage({ search: '?city=shanghai', failCity: true });
  await page.waitFor(() => page.el('state-error').hidden === false, '加载失败错误态');
  page.el('view-map').click();
  assert.equal(page.el('toast').hidden, false, '数据失败时点击地图仍应提示');
  assert.equal(page.el('toast').textContent, UNAVAILABLE_TOAST);
  assert.equal(page.el('shell').getAttribute('data-view'), 'list');
  assert.equal(page.el('state-error').hidden, false, '不得隐藏真实加载错误');
});

test('真实失败：加载中点地图→数据加载失败→重试成功，重试后不遗留误导致降级状态', async () => {
  const page = createPage({ search: '?city=shanghai', failOnce: true, gateCity: true });
  await page.waitFor(() => page.requests.some((r) => r === 'national:cities/shanghai.json'), '城市请求已发出');
  page.el('view-map').click();
  page.release();
  await page.waitFor(() => page.el('state-error').hidden === false, '首次失败');
  assert.equal(page.el('shell').getAttribute('data-view'), 'list');
  assert.notEqual(page.el('toast').textContent, UNAVAILABLE_TOAST, '数据错误不得误导为地图不可用');
  assert.doesNotMatch(page.location.search, /[?&]view=map/);
  page.el('reload-data').click();
  await page.waitFor(() => page.el('state-error').hidden === true && page.cards() === SH.length && page.el('state-loading').hidden, '重试成功');
  assert.equal(page.el('shell').getAttribute('data-view'), 'list');
  assert.doesNotMatch(page.location.search, /[?&]view=map/);
  assert.equal(page.el('map-fallback').hidden, true, '重试成功后地图应可用，不应显示降级面板');
});

test('非法数据结构（stores 非数组）：结束加载态、显示错误，不误报地图不可用', async () => {
  const page = createPage({ search: '?city=shanghai', malformed: true });
  await page.waitFor(() => page.el('state-error').hidden === false, '非法数据错误态');
  assert.equal(page.el('state-loading').hidden, true, '非法数据应结束加载态');
  assert.equal(page.el('state-error').hidden, false, '应显示真实数据错误');
  page.el('view-map').click();
  assert.equal(page.el('shell').getAttribute('data-view'), 'list', '数据不可用时应降级列表');
  assert.equal(page.el('toast').hidden, false, '地图不可用应提示');
  assert.equal(page.el('toast').textContent, UNAVAILABLE_TOAST);
});
