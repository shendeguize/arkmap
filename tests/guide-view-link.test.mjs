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
const VERSION = '2027.01.02-guide-link';
const clone = (v) => JSON.parse(JSON.stringify(v));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const loadStore = (id) => JSON.parse(read(`data/stores/${id}.json`));
const store = (id, city, cityName, mall, floor = 'B1') => ({
  id, name: `门店${id}`, city, city_name: cityName, mall, floor,
  address: `${cityName}测试路1号`, latitude: 30.25, longitude: 120.16, coordinate_precision: 'mall',
  status: 'open', arknights_level: 'some', product_types: ['official_goods'], verification: 'reviewed',
  last_verified_at: '2026-12-30', updated_at: '2026-12-30T00:00:00Z', source_count: 1, observation_count: 0, box_ids: [],
});
const cityPackage = (id, name, stores) => ({
  city: id, city_name: name, version: VERSION, generated_at: '2026-12-31T00:00:00Z',
  updated_at: '2026-12-30T06:00:00Z', store_count: stores.length, observation_count: 0, stores, observations: [],
});

function makeDom(html, docExtras = {}) {
  const byId = {}, docListeners = {};
  function El(tag) {
    Object.assign(this, { tagName: String(tag).toUpperCase(), childNodes: [], parentNode: null, attrs: Object.create(null), listeners: Object.create(null), style: {}, _text: '', value: '', href: '', scrollTop: 0 });
  }
  const p = El.prototype;
  const def = (k, get, set) => Object.defineProperty(p, k, { get, set, configurable: true });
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
  for (const k of ['hidden', 'disabled']) def(k, function () { return Object.prototype.hasOwnProperty.call(this.attrs, k); }, function (v) { if (v) this.attrs[k] = ''; else delete this.attrs[k]; });
  def('firstChild', function () { return this.childNodes[0] || null; });
  def('textContent', function () { return this.childNodes.length ? this.childNodes.map((c) => c.textContent).join('') : this._text; }, function (v) { this.childNodes.forEach((c) => { c.parentNode = null; }); this.childNodes = []; this._text = String(v); });
  Object.assign(p, {
    setAttribute(k, v) { this.attrs[k] = String(v); },
    getAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attrs, k) ? this.attrs[k] : null; },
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
    click() { if (!this.disabled) { this.focus(); this.dispatchEvent({ type: 'click' }); } },
    focus() { doc._active = this; },
    select() {},
    scrollIntoView() {},
    matches(sel) {
      const nots = [];
      let s = sel.replace(/:not\(([^)]+)\)/g, (_, inner) => { nots.push(inner); return ''; });
      return s.split(',').some((part) => match(this, part.trim()) && nots.every((n) => !match(this, n.trim())));
    },
    closest(sel) { for (let n = this; n; n = n.parentNode) if (n.matches(sel)) return n; return null; },
    querySelectorAll(sel) { const out = [], walk = (n) => { for (const c of n.childNodes) { if (c.tagName[0] !== '#' && c.matches(sel)) out.push(c); walk(c); } }; walk(this); return out; },
    querySelector(sel) { return this.querySelectorAll(sel)[0] || null; },
    getBoundingClientRect() { return { left: 0, top: 0, width: 10, height: 10, right: 10, bottom: 10 }; },
  });
  function match(node, sel) {
    if (!sel || node.tagName[0] === '#') return false;
    const tag = /^[a-zA-Z][a-zA-Z0-9-]*/.exec(sel);
    if (tag) { if (node.tagName !== tag[0].toUpperCase()) return false; sel = sel.slice(tag[0].length); }
    for (const m of sel.matchAll(/\.([\w-]+)/g)) if (!node.classList.contains(m[1])) return false;
    for (const m of sel.matchAll(/#([\w-]+)/g)) if (node.id !== m[1]) return false;
    for (const m of sel.matchAll(/\[([\w-]+)(?:="([^"]*)")?\]/g)) { const v = node.getAttribute(m[1]); if (v === null || (m[2] !== undefined && v !== m[2])) return false; }
    return !sel.replace(/\[[^\]]*\]|\.[\w-]+|#[\w-]+/g, '').trim();
  }
  const doc = {
    title: '', baseURI: BASE, _active: null, _listeners: docListeners, _ids: byId,
    get activeElement() { return doc._active || doc.body; },
    getElementById: (id) => byId[id] || null,
    createElement: (t) => new El(t), createElementNS: (ns, t) => new El(t),
    createTextNode: (t) => { const n = new El('#text'); n._text = String(t); return n; },
    createDocumentFragment: () => new El('#fragment'),
    querySelector: (s) => doc.body.querySelector(s), querySelectorAll: (s) => doc.body.querySelectorAll(s),
    contains: (n) => Boolean(n) && doc.body.contains(n),
    addEventListener: (t, fn) => (docListeners[t] || (docListeners[t] = [])).push(fn),
    execCommand: () => false,
    ...docExtras,
  };
  doc.body = new El('body');
  doc.documentElement = doc.scrollingElement = new El('html');
  const app = new El('div'), controls = new El('div');
  app.className = 'app'; controls.className = 'controls'; app.appendChild(controls);
  for (const m of html.matchAll(/<([a-zA-Z0-9-]+)([^>]*)>/g)) {
    const id = /\bid="([^"]+)"/.exec(m[2]);
    if (!id) continue;
    const el = new El(m[1]); el.id = id[1];
    if (/(^|\s)hidden(\s|=|$)/.test(m[2])) el.hidden = true;
    app.appendChild(el);
  }
  const np = byId['national-panel'];
  if (np && byId['national-list']) np.appendChild(byId['national-list']);
  doc.body.appendChild(app);
  return doc;
}

function defaultStores() {
  const bj = ['store-bj-005', 'store-bj-010', 'store-bj-011', 'store-bj-001'].map(loadStore);
  const xa = ['store-xa-006', 'store-xa-007'].map(loadStore);
  const sh = ['store-sh-048', 'store-sh-072', 'store-sh-057'].map(loadStore);
  const hz = ['store-hz-004', 'store-hz-005'].map(loadStore);
  return { beijing: bj, xian: xa, shanghai: sh, hangzhou: hz };
}
function defaultData(stores = defaultStores()) {
  const meta = { beijing: '北京', xian: '西安', shanghai: '上海', hangzhou: '杭州', chengdu: '成都', guangzhou: '广州', chongqing: '重庆' };
  const prefixes = { beijing: 'bj', xian: 'xa', shanghai: 'sh', hangzhou: 'hz', chengdu: 'cd', guangzhou: 'gz', chongqing: 'cq' };
  const cities = Object.keys(stores).map((id) => ({
    id, name: meta[id], prefix: prefixes[id], bounds: [110, 20, 125, 35], target: 20, count: stores[id].length,
  }));
  const data = { 'index.json': { version: VERSION, cities } };
  for (const id of Object.keys(stores)) data[`cities/${id}.json`] = cityPackage(id, meta[id], stores[id]);
  return data;
}

function createPage({ search = '', hash = '', recentCity = '', data = defaultData(), mapOk = false, clipboard, prompt, execCommand, docExtras = {}, storageExtra = {} } = {}) {
  const doc = makeDom(HTML, docExtras);
  const storeMap = new Map(Object.entries(storageExtra));
  if (recentCity) storeMap.set('arkmap.guide.city.v1', recentCity);
  const requests = [];
  const storage = {
    map: storeMap,
    getItem: (k) => (storeMap.has(k) ? storeMap.get(k) : null),
    setItem: (k, v) => storeMap.set(k, String(v)),
    removeItem: (k) => storeMap.delete(k),
  };
  const location = { pathname: '/arkmap/review/index.html', search, hash, origin: 'https://example.test', href: BASE + 'index.html' + search + hash, replace() {} };
  const setUrl = (u) => {
    const n = new URL(u, BASE + location.search);
    Object.assign(location, { pathname: n.pathname, search: n.search, hash: n.hash, href: n.href });
  };
  const stack = [{ state: null, url: location.pathname + location.search + location.hash, sha: '' }];
  let idx = 0;
  const cloneState = (s) => (s === undefined ? null : JSON.parse(JSON.stringify(s)));
  const winListeners = {};
  const firePop = () => { for (const fn of (winListeners.popstate || []).slice()) fn({ type: 'popstate', state: history.state }); };
  const fireHash = () => { for (const fn of (winListeners.hashchange || []).slice()) fn({ type: 'hashchange' }); };
  const history = {
    get state() { return stack[idx] ? stack[idx].state : null; },
    get length() { return idx + 1; },
    pushState(state, title, url) { setUrl(url); stack.splice(idx + 1); stack.push({ state: cloneState(state), url: location.pathname + location.search + location.hash }); idx = stack.length - 1; },
    replaceState(state, title, url) { if (url === undefined) return; setUrl(url); stack[idx] = { state: cloneState(state), url: location.pathname + location.search + location.hash }; },
    back() { if (idx > 0) { idx -= 1; setUrl(stack[idx].url); queueMicrotask(firePop); } },
    go(n) { if (n < 0) this.back(); else if (n > 0 && idx + n < stack.length) { idx += n; setUrl(stack[idx].url); queueMicrotask(firePop); } },
    scrollRestoration: 'auto',
  };
  const clip = clipboard === null ? null : (clipboard || { text: '', writeText(text) { clip.text = String(text); return Promise.resolve(); } });
  const promptCalls = [];
  const window = {
    document: doc, localStorage: storage, ARKMAP_GUIDE_TIMEOUT_MS: 1000, ARKMAP_GUIDE_OPTIONAL_GRACE_MS: 15,
    scrollTo() {}, prompt(message, value) { promptCalls.push({ message, value }); }, _listeners: winListeners,
    addEventListener: (t, fn) => (winListeners[t] || (winListeners[t] = [])).push(fn),
  };
  if (mapOk) {
    window.ArkMap = { mount() { return { update() {}, destroy() {} }; } };
  }
  const fetchImpl = (url) => {
    const rel = url.startsWith(NATIONAL) ? url.slice(NATIONAL.length) : null;
    requests.push(rel === null ? url : 'national:' + rel);
    if (rel === null || !Object.prototype.hasOwnProperty.call(data, rel)) return Promise.reject(new Error('offline'));
    const value = data[rel];
    return Promise.resolve({ ok: true, status: 200, async json() { return clone(value); } });
  };
  if (execCommand) doc.execCommand = execCommand;
  const Option = function (text, value) { const o = doc.createElement('option'); o.textContent = String(text); o.value = value; return o; };
  const deps = ['window', 'document', 'localStorage', 'fetch', 'URL', 'AbortController', 'setTimeout', 'clearTimeout', 'location', 'history', 'navigator', 'Option', 'console'];
  const navigator = clip === null ? {} : { clipboard: clip };
  const values = [window, doc, storage, fetchImpl, URL, AbortController, setTimeout, clearTimeout, location, history, navigator, Option, { log() {}, warn() {}, error() {} }];
  for (const src of [GUIDE_DATA, GUIDE_JS]) new Function(...deps, src)(...values);
  const el = (id) => doc.getElementById(id);
  const cards = () => el('store-list').querySelectorAll('.store-card');
  const groups = () => el('store-list').querySelectorAll('.guide-group').map((sec) => ({
    title: sec.querySelector('.guide-mall-title').querySelectorAll('span')[0].textContent,
    cards: sec.querySelectorAll('.store-card').map((n) => n.getAttribute('data-id')),
  }));
  const waitFor = async (pred, label) => {
    for (let i = 0; i < 400; i += 1) {
      try { if (pred()) return; } catch (e) { /* retry */ }
      await sleep(4);
    }
    throw new Error('等待超时：' + label + ' | city=' + el('f-city').value + ' search=' + location.search + ' cards=' + el('store-list').querySelectorAll('.store-card').length + ' groups=' + el('store-list').querySelectorAll('.guide-group').length + ' loadingHidden=' + el('state-loading').hidden + ' errorHidden=' + el('state-error').hidden + ' requests=' + JSON.stringify(requests) + ' toast=' + el('toast').textContent);
  };
  const loaded = () => Boolean(el('store-list') && el('store-list').querySelectorAll('.store-card').length > 0 && el('state-loading') && el('state-loading').hidden);
  const promptCallsArr = promptCalls;
  const page = { el, doc, location, history, requests, window, storage, cards, groups, waitFor, loaded, promptCalls: promptCallsArr, clip, firePop, fireHash };
  return page;
}

const setSearch = async (page, search) => {
  page.location.search = search;
  page.location.href = BASE + 'index.html' + search + page.location.hash;
  page.firePop();
  await sleep(30);
};

test('北京荟聚别名直链：打开即进入对应城市与商场楼层导览，地址栏规范为一次编码', async () => {
  for (const alias of ['北京荟聚中心', '北京荟聚购物中心', '荟聚中心', '荟聚购物中心']) {
    const encoded = encodeURIComponent(alias);
    const page = createPage({ search: '?view=guide&city=beijing&mall=' + encoded, recentCity: 'shanghai' });
    await page.waitFor(() => page.loaded() && page.groups().length === 1, '北京荟聚导览：' + alias);
    assert.equal(page.el('f-city').value, 'beijing');
    assert.equal(page.el('guide-toggle').getAttribute('aria-pressed'), 'true');
    assert.equal(page.el('guide-share-bar').hidden, false, '导览分享入口应可见');
    assert.equal(page.el('guide-share').hidden, false);
    assert.match(page.el('guide-share-scope').textContent, /此商场楼层导览（北京荟聚购物中心）/);
    assert.match(page.el('national-note').textContent, /楼层导览范围/);
    const g = page.groups();
    assert.deepEqual(g[0].cards.sort(), ['store-bj-005', 'store-bj-010', 'store-bj-011'].sort());
    assert.match(page.el('f-mall').value, /北京荟聚购物中心/);
    // 未知别名/已规范化后地址栏只含规范 mall 且只编码一次
    assert.match(page.location.search, /(?:^|\?)view=guide/);
    assert.match(page.location.search, /city=beijing/);
    assert.match(page.location.search, /mall=%E5%8C%97%E4%BA%AC%E8%8D%9F%E8%81%9A%E8%B4%AD%E7%89%A9%E4%B8%AD%E5%BF%83/);
    assert.ok(!/%25/.test(page.location.search), '地址栏不可双重编码');
    assert.ok(!page.requests.some((r) => r.startsWith('national:cities/shanghai.json')), '直链不应先加载默认城市');
    assert.equal(page.storage.getItem('arkmap.guide.city.v1'), 'beijing', '有效直链可更新最近城市');
  }
});

test('西安与上海五角场万达直链：本地别名组规范、原样商场名与跨城隔离', async () => {
  const xa = createPage({ search: '?view=guide&city=xian&mall=' + encodeURIComponent('小寨银泰'), recentCity: 'beijing' });
  await xa.waitFor(() => xa.loaded() && xa.groups().length === 1, '西安小寨银泰');
  assert.equal(xa.el('f-city').value, 'xian');
  assert.match(xa.groups()[0].title, /小寨银泰百货（银泰城）/);
  assert.deepEqual(xa.groups()[0].cards.sort(), ['store-xa-006', 'store-xa-007'].sort());
  assert.match(xa.el('guide-share-scope').textContent, /此商场楼层导览（小寨银泰百货（银泰城））/);
  assert.match(xa.location.search, /mall=%E5%B0%8F%E5%AF%A8%E9%93%B6%E6%B3%B0%E7%99%BE%E8%B4%A7%EF%BC%88%E9%93%B6%E6%B3%B0%E5%9F%8E%EF%BC%89/);
  assert.ok(!/%25/.test(xa.location.search));

  const sh = createPage({ search: '?view=guide&city=shanghai&mall=' + encodeURIComponent('五角场万达广场'), recentCity: 'beijing' });
  await sh.waitFor(() => sh.loaded() && sh.groups().length === 1, '上海五角场万达');
  assert.equal(sh.el('f-city').value, 'shanghai');
  assert.equal(sh.groups()[0].title, '五角场万达广场');
  assert.deepEqual(sh.groups()[0].cards.sort(), ['store-sh-048', 'store-sh-072'].sort());
  assert.match(sh.el('guide-share-scope').textContent, /此商场楼层导览（五角场万达广场）/);

  // 跨城别名不得匹配：在西安使用北京荟聚别名应回落本城全城导览
  const cross = createPage({ search: '?view=guide&city=xian&mall=' + encodeURIComponent('北京荟聚中心'), recentCity: 'beijing' });
  await cross.waitFor(() => cross.loaded() && cross.cards().length === 2, '跨城别名回落');
  assert.equal(cross.groups().length, 1);
  assert.match(cross.groups()[0].title, /小寨银泰百货（银泰城）/);
  assert.ok(!/mall=/.test(cross.location.search), '不存在商场时清除 mall 参数');
});

test('未知城市与越权城市参数：安全回落默认/最近城市，不清空用户默认城市，不请求未知路径', async () => {
  for (const rawCity of ['unknown-city', '../secret', 'beijing%2F..%2Fspecial']) {
    const page = createPage({ search: '?view=guide&city=' + rawCity, recentCity: '' });
    await page.waitFor(() => page.loaded() && page.groups().length === 2, '未知城市回落：' + rawCity);
    assert.equal(page.el('f-city').value, 'shanghai');
    assert.equal(page.el('guide-toggle').getAttribute('aria-pressed'), 'true');
    assert.equal(page.storage.getItem('arkmap.guide.city.v1'), null, '未知城市/回落不得写入最近城市');
    assert.ok(!page.requests.some((r) => /unknown|secret|\.\.\/|special/.test(r)), '不得请求未知或路径内容');
    assert.equal(page.location.search, '?view=guide&city=shanghai');
  }
  // 最近城市有效时回落到最近城市，但仍不修改缓存（回落并非用户主动切城）
  const page = createPage({ search: '?view=guide&city=bogus-city', recentCity: 'hangzhou' });
  await page.waitFor(() => page.loaded() && page.groups().length === 2, '最近城市回落');
  assert.equal(page.el('f-city').value, 'hangzhou');
  assert.equal(page.storage.getItem('arkmap.guide.city.v1'), 'hangzhou', '原最近城市保持不变');
  assert.equal(page.location.search, '?view=guide&city=hangzhou');
});

test('不存在商场参数：回落本城全城导览、去 mall、提示且不污染最近城市', async () => {
  const page = createPage({ search: '?view=guide&city=beijing&mall=' + encodeURIComponent('不存在的商场'), recentCity: 'shanghai' });
  await page.waitFor(() => page.loaded() && page.groups().length === 2, '不存在商场回落');
  assert.equal(page.el('f-city').value, 'beijing');
  assert.equal(page.groups().length, 2);
  assert.equal(page.el('f-mall').value, '');
  assert.match(page.el('guide-share-scope').textContent, /本城楼层导览（北京）/);
  assert.equal(page.location.search, '?view=guide&city=beijing', 'mall/q/route 不应残留在导览地址栏');
  assert.equal(page.storage.getItem('arkmap.guide.city.v1'), 'shanghai', '回退不写最近城市');
  assert.match(page.el('toast').textContent, /未找到该商场，已显示本城导览/);
});

test('商场编码：含空格、括号与中文的 mall 只解码一次并规范输出', async () => {
  const stores = {
    shanghai: [
      store('store-sh-901', 'shanghai', '上海', '测试 广场（北区）'),
      store('store-sh-902', 'shanghai', '上海', '另一商场'),
    ],
  };
  const data = defaultData({ shanghai: stores.shanghai });
  const raw = '测试 广场（北区）';
  const page = createPage({
    data,
    search: '?view=guide&city=shanghai&mall=' + encodeURIComponent(raw),
  });
  await page.waitFor(() => page.loaded() && page.groups().length === 1, '特殊字符商场');
  assert.equal(page.groups()[0].title, raw);
  assert.match(page.location.search, /mall=%E6%B5%8B%E8%AF%95\+%E5%B9%BF%E5%9C%BA%EF%BC%88%E5%8C%97%E5%8C%BA%EF%BC%89/);
  assert.equal(new URLSearchParams(page.location.search).get('mall'), raw);
  assert.ok(!/%25|%2520/.test(page.location.search), '不得双重编码');
  // 带空格未编码的原始字符串若被重复编码也不应误匹配
  const doubled = createPage({ data, search: '?view=guide&city=shanghai&mall=' + encodeURIComponent(encodeURIComponent(raw)) });
  await doubled.waitFor(() => doubled.loaded() && doubled.cards().length === 2, '双重编码不误匹配');
  assert.ok(!/mall=/.test(doubled.location.search));
});

test('导览分享：复制干净链接不含 q/route/收藏/定位，成功 toast；失败可手动复制；不自动分享', async () => {
  const page = createPage({
    search: '?view=guide&city=beijing&mall=' + encodeURIComponent('北京荟聚中心') + '&q=三丽鸥' + '&route=store-bj-005',
    storageExtra: { 'arkmap.trips.v1': JSON.stringify({ version: 1, cities: { beijing: { favorites: ['store-bj-005'], route: ['store-bj-005'] } } }) },
  });
  await page.waitFor(() => page.loaded() && page.groups().length === 1, '带隐私导览加载');
  assert.equal(page.clip.text, '', '打开页面不得自动分享');
  assert.equal(page.promptCalls.length, 0);
  page.el('guide-share').click();
  await sleep(10);
  assert.equal(page.clip.text, 'https://example.test/arkmap/review/index.html?view=guide&city=beijing&mall=' + encodeURIComponent('北京荟聚购物中心'));
  assert.ok(!/q=|route=|store=|favorites|lat|lng/.test(page.clip.text), '分享链接不得带查询词/路线/收藏/定位');
  assert.match(page.el('toast').textContent, /导览链接已复制/);

  // 剪贴板失败 -> legacyCopy 也失败 -> 提示并 prompt 手动复制
  const failPage = createPage({
    search: '?view=guide&city=xian&mall=' + encodeURIComponent('小寨银泰'),
    clipboard: { writeText() { return Promise.reject(new Error('denied')); } },
    execCommand: () => false,
  });
  await failPage.waitFor(() => failPage.loaded() && failPage.groups().length === 1, '剪贴板失败页加载');
  failPage.el('guide-share').click();
  await sleep(20);
  assert.match(failPage.el('toast').textContent, /导览链接复制失败/);
  assert.equal(failPage.promptCalls.length, 1);
  assert.match(failPage.promptCalls[0].value, /^\?|view=guide|https:\/\/example\.test\/arkmap\/review\/index\.html\?view=guide&city=xian&mall=/);
  assert.equal(failPage.clip.text, undefined, '失败时不得写入或假装复制成功');

  // 无 navigator.clipboard 时也能走 legacyCopy 成功
  let legacyText = '';
  const legacyPage = createPage({
    search: '?view=guide&city=shanghai',
    clipboard: null,
    docExtras: {
      execCommand(cmd) { if (cmd === 'copy') { legacyText = legacyPage.doc.body.querySelectorAll('textarea').map((n) => n.value).join(''); return true; } return false; },
    },
  });
  await legacyPage.waitFor(() => legacyPage.loaded() && legacyPage.groups().length === 2, '无剪贴板页加载');
  legacyPage.el('guide-share').click();
  await sleep(10);
  assert.equal(legacyText, 'https://example.test/arkmap/review/index.html?view=guide&city=shanghai');
  assert.match(legacyPage.el('toast').textContent, /导览链接已复制/);
});

test('进入导览按钮同步地址栏 push；切列表、地图、切城退出导览并清除 guide/mall 参数', async () => {
  const page = createPage({ search: '?city=beijing&mall=' + encodeURIComponent('北京荟聚中心'), mapOk: true });
  await page.waitFor(() => page.loaded(), '普通筛选页加载');
  const beforeLen = page.history.length;
  page.el('guide-toggle').click();
  await sleep(20);
  assert.equal(page.el('guide-toggle').getAttribute('aria-pressed'), 'true');
  assert.equal(page.history.length, beforeLen + 1, '进入导览应 push 历史');
  assert.equal(page.location.search, '?view=guide&city=beijing&mall=' + encodeURIComponent('北京荟聚购物中心'));
  assert.equal(page.el('guide-share-bar').hidden, false);
  assert.equal(page.groups().length, 1);

  page.el('view-list').click();
  await sleep(10);
  assert.equal(page.el('guide-toggle').getAttribute('aria-pressed'), 'false');
  assert.equal(page.location.search, '?city=beijing', '切列表退出导览并清理 mall 导览筛选');
  assert.equal(page.el('guide-share-bar').hidden, true);
  assert.equal(page.el('store-list').querySelectorAll('.guide-group').length, 0);

  // 再次进入导览后切地图退出导览
  page.el('guide-toggle').click();
  await sleep(20);
  assert.match(page.location.search, /view=guide/);
  page.el('view-map').click();
  await sleep(10);
  assert.ok(!/view=guide/.test(page.location.search), '切地图应清除 view=guide');
  assert.match(page.location.search, /view=map/, '恢复地图视图参数');
  assert.equal(page.el('guide-toggle').getAttribute('aria-pressed'), 'false');

  // 切城退出导览并清 mall
  page.el('guide-toggle').click();
  await sleep(20);
  page.el('f-city').value = 'shanghai';
  page.el('f-city').dispatchEvent({ type: 'change' });
  await page.waitFor(() => page.loaded() && page.el('f-city').value === 'shanghai', '切城完成');
  assert.ok(!/view=guide/.test(page.location.search), '切城退出导览');
  assert.ok(!/mall=/.test(page.location.search), '切城清除 mall');
  assert.equal(page.el('guide-toggle').getAttribute('aria-pressed'), 'false');
});

test('地图加载中/不可用时点击地图仍退出导览并清除 guide 参数', async () => {
  // 地图不可用：加载完成后 mapOk=false
  const noMap = createPage({ search: '?view=guide&city=beijing' });
  await noMap.waitFor(() => noMap.loaded() && noMap.groups().length >= 1, '无地图导览加载');
  noMap.el('view-map').click();
  await sleep(10);
  assert.ok(!/view=guide/.test(noMap.location.search), '地图不可用也应清 guide');
  assert.equal(noMap.el('guide-toggle').getAttribute('aria-pressed'), 'false');
  assert.equal(noMap.el('guide-share-bar').hidden, true);

  // 地图可用但加载中点击地图：pendingMapView 路径
  const data = defaultData();
  const page = createPage({ search: '?view=guide&city=shanghai', mapOk: true, data });
  // 在 load 完成前立即点击地图（未等待 loaded）
  await sleep(1);
  page.el('view-map').click();
  await sleep(40);
  await page.waitFor(() => page.loaded() && page.el('f-city').value === 'shanghai', '待地图加载完成');
  assert.ok(!/view=guide/.test(page.location.search), '加载中切地图最终应清除 guide');
  assert.match(page.location.search, /view=map/);
  assert.equal(page.el('store-list').querySelectorAll('.guide-group').length, 0);
});

test('刷新与详情打开/关闭保留导览参数；旧链接与 route/q 兼容', async () => {
  const page = createPage({ search: '?view=guide&city=beijing&mall=' + encodeURIComponent('北京荟聚中心#x') });
  // 上面的 mall 实际含 #x？改为可控：单独测详情保留
  const guidePage = createPage({ search: '?view=guide&city=beijing&mall=' + encodeURIComponent('北京荟聚中心') });
  await guidePage.waitFor(() => guidePage.loaded() && guidePage.groups().length === 1, '导览页加载');
  const urlBefore = guidePage.location.search;
  // 模拟刷新（重新用相同 URL 创建页面）
  const refreshed = createPage({ search: urlBefore, recentCity: '' });
  await refreshed.waitFor(() => refreshed.loaded() && refreshed.groups().length === 1, '刷新后保持导览');
  assert.equal(refreshed.el('guide-toggle').getAttribute('aria-pressed'), 'true');
  assert.equal(refreshed.location.search, '?view=guide&city=beijing&mall=' + encodeURIComponent('北京荟聚购物中心'));
  // 打开详情与关闭详情保留导览 URL
  const card = guidePage.cards().find((c) => c.getAttribute('data-id') === 'store-bj-005');
  card.click();
  guidePage.location.hash = '#store=store-bj-005';
  guidePage.location.href = BASE + 'index.html' + guidePage.location.search + guidePage.location.hash;
  guidePage.fireHash();
  await guidePage.waitFor(() => !guidePage.el('detail').hidden && guidePage.el('detail-title').textContent.length > 0, '详情打开');
  assert.match(guidePage.location.search, /view=guide/);
  assert.match(guidePage.location.search, /city=beijing/);
  assert.match(guidePage.location.search, /mall=/);
  assert.match(guidePage.location.hash, /^#store=store-bj-005$/);
  guidePage.el('detail-share').click();
  await sleep(10);
  assert.match(guidePage.clip.text, /\?view=guide&city=beijing&mall=.*#store=store-bj-005$/);
  guidePage.el('detail-close').click();
  await sleep(10);
  assert.equal(guidePage.el('detail').hidden, true);
  assert.match(guidePage.location.search, /view=guide/);
  assert.equal(guidePage.location.hash, '');
  // 详情返回（后退）仍保持导览 URL
  guidePage.history.back();
  await sleep(20);
  assert.match(guidePage.location.search, /view=guide/);
  assert.equal(guidePage.el('guide-toggle').getAttribute('aria-pressed'), 'true');

  // 旧链接 ?city=beijing&mall=北京荟聚中心 仍保持普通列表筛选，不自动进入导览
  const old = createPage({ search: '?city=beijing&mall=' + encodeURIComponent('北京荟聚中心'), recentCity: 'shanghai' });
  await old.waitFor(() => old.loaded() && old.cards().length === 3, '旧 mall 链接');
  assert.equal(old.el('guide-toggle').getAttribute('aria-pressed'), 'false');
  assert.equal(old.el('guide-share-bar').hidden, true);
  assert.match(old.location.search, /city=beijing/);
  assert.match(old.location.search, /mall=/);

  // 旧 view=map 链接仍进入地图而非导览
  const oldMap = createPage({ search: '?city=shanghai&view=map', mapOk: true });
  await oldMap.waitFor(() => oldMap.loaded(), '旧 view=map');
  assert.equal(oldMap.el('guide-toggle').getAttribute('aria-pressed'), 'false');
  assert.equal(oldMap.el('view-map').getAttribute('aria-pressed'), 'true');
  assert.match(oldMap.location.search, /view=map/);

  // 带 route/q 的导览直链：地址栏清理为干净导览链接，普通搜索/旧参数不受影响
  const withRoute = createPage({ search: '?view=guide&city=xian&q=' + encodeURIComponent('三丽鸥') + '&route=store-xa-006&sort=updated' });
  await withRoute.waitFor(() => withRoute.loaded() && withRoute.groups().length === 1, '带 route 的导览');
  assert.equal(withRoute.location.search, '?view=guide&city=xian');
  assert.equal(withRoute.el('guide-toggle').getAttribute('aria-pressed'), 'true');
});

test('全国模式与导览互斥：进入全国退出导览并清 guide 参数；退出全国回到普通本城列表', async () => {
  const page = createPage({ search: '?view=guide&city=shanghai' });
  await page.waitFor(() => page.loaded() && page.groups().length === 2, '导览加载');
  page.el('national-toggle').click();
  await sleep(20);
  assert.ok(!/view=guide/.test(page.location.search), '进入全国不得残留 view=guide');
  assert.equal(page.el('guide-toggle').getAttribute('aria-pressed'), 'false');
  assert.equal(page.el('guide-share-bar').hidden, true);
  page.el('national-toggle').click();
  await sleep(20);
  assert.equal(page.el('guide-toggle').getAttribute('aria-pressed'), 'false');
  assert.ok(!/view=guide/.test(page.location.search));
});

test('旧门店深链保持优先；?store= 与 view=guide 同时出现时打开详情并保留导览参数', async () => {
  const oldDeep = createPage({ search: '?store=store-xa-006' });
  await oldDeep.waitFor(() => !oldDeep.el('detail').hidden && oldDeep.el('detail-title').textContent.length > 0, '旧深链打开');
  assert.equal(oldDeep.el('f-city').value, 'xian');
  assert.match(oldDeep.location.hash, /^#store=store-xa-006$/);
  oldDeep.el('detail-close').click();
  await sleep(10);
  assert.ok(!/view=guide/.test(oldDeep.location.search), '未指定导览时保持旧深链行为');
  assert.equal(oldDeep.el('guide-toggle').getAttribute('aria-pressed'), 'false');

  const page = createPage({ search: '?store=store-xa-006&view=guide' });
  await page.waitFor(() => !page.el('detail').hidden && page.el('detail-title').textContent.length > 0, '旧深链+导览打开');
  assert.equal(page.el('f-city').value, 'xian');
  assert.match(page.location.hash, /^#store=store-xa-006$/);
  page.el('detail-close').click();
  await sleep(10);
  assert.match(page.location.search, /view=guide/, '带导览参数的深链关闭详情后保留导览');
  assert.match(page.location.search, /city=xian/);
  assert.equal(page.el('guide-toggle').getAttribute('aria-pressed'), 'true');
});

test('静态约束：320 宽分享栏不溢出、无外部资源/注入、脚本顺序与控件存在', () => {
  const share = HTML.slice(HTML.indexOf('id="guide-share-bar"'), HTML.indexOf('id="national-note"'));
  assert.match(share, /id="guide-share-scope"/);
  assert.match(share, /id="guide-share"/);
  assert.match(share, /hidden/);
  assert.ok(!/https?:\/\//.test(share));
  assert.ok(!/innerHTML|insertAdjacentHTML|document\.write/.test(GUIDE_JS));
  const externalUrls = (GUIDE_JS.match(/https?:\/\/[^'"\s)]+/g) || []).filter((u) => u !== 'http://www.w3.org/2000/svg');
  assert.deepEqual(externalUrls, ['https://uri.amap.com/marker?position='], '仅保留既有高德导航地址');
  assert.ok(!/https?:\/\//.test(CSS));
  assert.match(CSS, /\.guide-share-bar\s*\{[^}]*flex-wrap:\s*wrap/);
  assert.match(CSS, /\.guide-share-bar\s*\{[^}]*min-width:\s*0/);
  assert.match(CSS, /\.guide-share-bar\[hidden\]\s*\{[^}]*display:\s*none/);
  assert.match(CSS, /\.guide-share-scope\s*\{[^}]*overflow-wrap:\s*anywhere/);
  assert.match(CSS, /\.guide-share-bar \.text-btn\s*\{[^}]*max-width:\s*100%/);
  // 不自动分享：源码中分享 URL 只在点击处理器内调用 copyText
  const auto = /setTimeout\([^)]*guideViewShareUrl|setInterval\([^)]*guideViewShareUrl|load\([^)]*guideViewShareUrl/;
  assert.ok(!auto.test(GUIDE_JS));
});

test('北京导览退出列表：清除商场筛选，3 张导览卡恢复为全城 18 张且计数一致', async () => {
  const bj = fs.readdirSync(path.join(ROOT, 'data/stores'))
    .filter((f) => f.startsWith('store-bj-'))
    .map((f) => JSON.parse(read('data/stores/' + f)));
  const page = createPage({
    search: '?view=guide&city=beijing&mall=' + encodeURIComponent('北京荟聚中心'),
    data: defaultData({ beijing: bj }),
  });
  await page.waitFor(() => page.loaded() && page.groups().length === 1, '北京导览退出列表加载');
  assert.equal(page.cards().length, 3, '导览仅展示北京荟聚 3 张卡');
  assert.equal(page.el('result-count').textContent, '3 / 18 家');

  page.el('view-list').click();
  await sleep(5);
  assert.equal(page.el('guide-toggle').getAttribute('aria-pressed'), 'false');
  assert.equal(page.location.search, '?city=beijing');
  assert.equal(page.el('f-mall').value, '');
  assert.equal(page.el('store-list').querySelectorAll('.guide-group').length, 0);
  assert.equal(page.cards().length, 18, '退出导览后应展示北京全城 18 张卡');
  assert.equal(page.el('result-count').textContent, '共 18 家门店');
  assert.equal(page.el('guide-share-bar').hidden, true);
});

test('退出导览后地图切回列表、前后退恢复与旧链接均保持实际卡片与计数一致', async () => {
  const bj = fs.readdirSync(path.join(ROOT, 'data/stores'))
    .filter((f) => f.startsWith('store-bj-'))
    .map((f) => JSON.parse(read('data/stores/' + f)));
  const data = defaultData({ beijing: bj });
  const crypto = JSON.parse(JSON.stringify(data));
  const guideUrl = '?view=guide&city=beijing&mall=' + encodeURIComponent('北京荟聚中心');

  // 初始导览 → 地图 → 列表：退出导览后必须是全城 18 张普通卡片且计数一致
  const mapBack = createPage({ search: guideUrl, data: crypto, mapOk: true });
  await mapBack.waitFor(() => mapBack.loaded() && mapBack.groups().length === 1, '北京导览加载');
  assert.equal(mapBack.cards().length, 3);
  mapBack.el('view-map').click();
  await sleep(5);
  assert.equal(mapBack.el('guide-toggle').getAttribute('aria-pressed'), 'false');
  assert.match(mapBack.location.search, /view=map/);
  assert.ok(!/mall=/.test(mapBack.location.search), '地图视图不应保留导览 mall');
  assert.equal(mapBack.el('f-mall').value, '');
  mapBack.el('view-list').click();
  await sleep(5);
  assert.equal(mapBack.location.search, '?city=beijing');
  assert.equal(mapBack.el('guide-toggle').getAttribute('aria-pressed'), 'false');
  assert.equal(mapBack.cards().length, 18);
  assert.equal(mapBack.el('result-count').textContent, '共 18 家门店');

  // 旧链接 → 列表(3 张筛选) → 进入导览(3 张) → 后退/前进恢复
  const old = createPage({ search: '?city=beijing&mall=' + encodeURIComponent('北京荟聚中心'), data, mapOk: true, recentCity: 'shanghai' });
  await old.waitFor(() => old.loaded() && old.cards().length === 3, '旧 mall 链接加载');
  assert.equal(old.el('guide-toggle').getAttribute('aria-pressed'), 'false');
  assert.equal(old.el('store-list').querySelectorAll('.guide-group').length, 0);
  assert.equal(old.el('f-mall').value, '北京荟聚购物中心');
  assert.equal(old.cards().length, 3);
  assert.equal(old.el('result-count').textContent, '3 / 18 家');
  assert.equal(old.el('guide-share-bar').hidden, true);

  old.el('guide-toggle').click();
  await sleep(20);
  assert.equal(old.el('guide-toggle').getAttribute('aria-pressed'), 'true');
  assert.equal(old.location.search, '?view=guide&city=beijing&mall=' + encodeURIComponent('北京荟聚购物中心'));
  assert.equal(old.groups().length, 1);
  assert.equal(old.cards().length, 3);

  // 进入导览时 push 了历史：后退回旧列表（3 张筛选），前进回导览（3 张）
  old.history.back();
  await sleep(30);
  await old.waitFor(() => old.el('guide-toggle').getAttribute('aria-pressed') === 'false', '后退回旧列表');
  assert.equal(old.location.search, '?city=beijing&mall=' + encodeURIComponent('北京荟聚购物中心'));
  assert.equal(old.el('f-mall').value, '北京荟聚购物中心');
  assert.equal(old.cards().length, 3);
  assert.equal(old.el('result-count').textContent, '3 / 18 家');

  old.history.go(1);
  await sleep(30);
  await old.waitFor(() => old.el('guide-toggle').getAttribute('aria-pressed') === 'true', '前进回导览');
  assert.match(old.location.search, /view=guide/);
  assert.equal(old.groups().length, 1);
  assert.equal(old.cards().length, 3);
  assert.equal(old.el('result-count').textContent, '3 / 18 家');

  // 导览中切列表退出：清 mall 回全城 18 张，且不再残留导览状态
  old.el('view-list').click();
  await sleep(5);
  assert.equal(old.el('guide-toggle').getAttribute('aria-pressed'), 'false');
  assert.equal(old.location.search, '?city=beijing');
  assert.equal(old.el('f-mall').value, '');
  assert.equal(old.el('store-list').querySelectorAll('.guide-group').length, 0);
  assert.equal(old.cards().length, 18);
  assert.equal(old.el('result-count').textContent, '共 18 家门店');
  assert.equal(old.el('guide-share-bar').hidden, true);
});

test('导览解析：静安大悦城歧义回本城导览并提示，显式南北座精确匹配', async () => {
  const sh = [
    'store-sh-021', 'store-sh-022', 'store-sh-023', 'store-sh-024', 'store-sh-025', 'store-sh-026',
    'store-sh-027', 'store-sh-028', 'store-sh-029', 'store-sh-030', 'store-sh-058', 'store-sh-063', 'store-sh-074',
  ].map(loadStore);
  const data = defaultData({ shanghai: sh, beijing: defaultStores().beijing });
  for (const ambiguous of ['静安大悦城', '上海静安大悦城']) {
    const page = createPage({ search: '?view=guide&city=shanghai&mall=' + encodeURIComponent(ambiguous), data });
    await page.waitFor(() => page.loaded() && page.groups().length === 2, '歧义回落本城导览：' + ambiguous);
    assert.equal(page.el('f-city').value, 'shanghai');
    assert.equal(page.el('guide-toggle').getAttribute('aria-pressed'), 'true');
    assert.equal(page.el('f-mall').value, '');
    assert.equal(page.location.search, '?view=guide&city=shanghai', '歧义不得写入 mall');
    assert.match(page.el('guide-share-scope').textContent, /本城楼层导览（上海）/);
    assert.match(page.el('toast').textContent, /该商场名称存在歧义，已显示本城导览/);
  }

  const south = createPage({ search: '?view=guide&city=shanghai&mall=' + encodeURIComponent('上海静安南座'), data });
  await south.waitFor(() => south.loaded() && south.groups().length === 1, '南座导览');
  assert.equal(south.groups()[0].title, '静安大悦城（南座）');
  assert.equal(south.el('f-mall').value, '静安大悦城（南座）');
  assert.deepEqual(south.groups()[0].cards.sort(), ['store-sh-025', 'store-sh-027', 'store-sh-028', 'store-sh-063', 'store-sh-074'].sort());
  assert.match(south.location.search, /mall=%E9%9D%99%E5%AE%89%E5%A4%A7%E6%82%A6%E5%9F%8E%EF%BC%88%E5%8D%97%E5%BA%A7%EF%BC%89/);

  const north = createPage({ search: '?view=guide&city=shanghai&mall=' + encodeURIComponent('上海静安北座'), data });
  await north.waitFor(() => north.loaded() && north.groups().length === 1, '北座导览');
  assert.equal(north.groups()[0].title, '静安大悦城（北座）');
  assert.equal(north.el('f-mall').value, '静安大悦城（北座）');
  assert.deepEqual(north.groups()[0].cards.sort(), ['store-sh-021', 'store-sh-022', 'store-sh-023', 'store-sh-024', 'store-sh-026', 'store-sh-029', 'store-sh-030', 'store-sh-058'].sort());
  assert.match(north.location.search, /mall=%E9%9D%99%E5%AE%89%E5%A4%A7%E6%82%A6%E5%9F%8E%EF%BC%88%E5%8C%97%E5%BA%A7%EF%BC%89/);
});

test('导览解析：本市中文前缀+唯一别名规范解析，跨城与歧义拒绝', async () => {
  const cd = ['store-cd-014', 'store-cd-015', 'store-cd-016'].map(loadStore);
  const gz = [
    'store-gz-014', 'store-gz-015', 'store-gz-016', 'store-gz-024', 'store-gz-025',
  ].map(loadStore);
  const cq = ['store-cq-006', 'store-cq-007', 'store-cq-008'].map(loadStore);
  const data = defaultData({ chengdu: cd, guangzhou: gz, chongqing: cq, shanghai: defaultStores().shanghai });
  const cases = [
    ['chengdu', '成都天府红', '天府红购物中心'],
    ['chengdu', '天府红', '天府红购物中心'],
    ['guangzhou', '广州动漫星城', '动漫星城'],
    ['guangzhou', '动漫星城', '动漫星城'],
    ['chongqing', '重庆方圆LIVE', '方圆LIVE'],
    ['chongqing', '方圆LIVE', '方圆LIVE'],
  ];
  for (const [city, input, expected] of cases) {
    const page = createPage({ search: '?view=guide&city=' + city + '&mall=' + encodeURIComponent(input), data });
    await page.waitFor(() => page.loaded() && page.groups().length === 1, '本市别名导览：' + input);
    assert.equal(page.el('f-city').value, city, input);
    assert.equal(page.groups()[0].title, expected, input);
    assert.equal(page.el('f-mall').value, expected, input);
    assert.equal(new URLSearchParams(page.location.search).get('mall'), expected, input);
    assert.ok(!/%25/.test(page.location.search), input + ' 不可双重编码');
  }
  const crossCity = [
    ['shanghai', '广州动漫星城'],
    ['shanghai', '成都天府红'],
    ['shanghai', '重庆方圆LIVE'],
    ['chengdu', '广州动漫星城'],
    ['guangzhou', '成都天府红'],
    ['guangzhou', '上海动漫星城'],
  ];
  for (const [city, input] of crossCity) {
    const page = createPage({ search: '?view=guide&city=' + city + '&mall=' + encodeURIComponent(input), data });
    await page.waitFor(() => page.loaded() && page.cards().length > 0, '跨城别名回落：' + city + ' ' + input);
    assert.equal(page.el('f-mall').value, '', city + ' ' + input);
    assert.ok(!/mall=/.test(page.location.search));
    assert.match(page.el('toast').textContent, /未找到该商场，已显示本城导览/);
    assert.match(page.el('guide-share-scope').textContent, /本城楼层导览/);
  }
});

test('导览解析：本市前缀剥离后命中真实商场与分组商场，跨城前缀拒绝', async () => {
  const sh = [
    'store-sh-001', 'store-sh-002', 'store-sh-051', 'store-sh-021', 'store-sh-022', 'store-sh-063', 'store-sh-074',
  ].map(loadStore);
  const bj = ['store-bj-001', 'store-bj-009', 'store-bj-003', 'store-bj-017', 'store-bj-005', 'store-bj-010', 'store-bj-011'].map(loadStore);
  const gz = ['store-gz-012', 'store-gz-013'].map(loadStore);
  const data = defaultData({ shanghai: sh, beijing: bj, guangzhou: gz });
  const cases = [
    ['shanghai', '上海百联ZX创趣场', '百联ZX创趣场', ['store-sh-001', 'store-sh-002', 'store-sh-051']],
    ['shanghai', '上海市百联ZX创趣场', '百联ZX创趣场', ['store-sh-001', 'store-sh-002', 'store-sh-051']],
    ['beijing', '北京西单华威大厦', '西单华威大厦', ['store-bj-001', 'store-bj-009']],
    ['guangzhou', '广州正佳广场', '正佳广场', ['store-gz-012', 'store-gz-013']],
    ['beijing', '北京北京荟聚中心', '北京荟聚购物中心', ['store-bj-005', 'store-bj-010', 'store-bj-011']],
    ['beijing', '北京王府井喜悦', '王府井喜悦购物中心', ['store-bj-003', 'store-bj-017']],
  ];
  for (const [city, input, expected, expectedCards] of cases) {
    const page = createPage({ search: '?view=guide&city=' + city + '&mall=' + encodeURIComponent(input), data });
    await page.waitFor(() => page.loaded() && page.groups().length === 1, '前缀真实/分组商场：' + input);
    assert.equal(page.el('f-city').value, city, input);
    assert.equal(page.groups()[0].title, expected, input);
    assert.equal(page.el('f-mall').value, expected, input);
    assert.equal(new URLSearchParams(page.location.search).get('mall'), expected, input);
    assert.equal(page.el('guide-share-scope').textContent, '分享范围：此商场楼层导览（' + expected + '）', input);
    if (expectedCards.length) assert.deepEqual(page.groups()[0].cards.sort(), expectedCards.sort(), input);
    assert.equal(page.el('toast').textContent, '', input + ' 有效直链不提示失败');
  }
  const crossCity = [
    ['shanghai', '北京西单华威大厦', '未找到该商场，已显示本城导览'],
    ['shanghai', '广州正佳广场', '未找到该商场，已显示本城导览'],
    ['beijing', '上海百联ZX创趣场', '未找到该商场，已显示本城导览'],
    ['guangzhou', '上海百联ZX创趣场', '未找到该商场，已显示本城导览'],
    ['shanghai', '静安大悦城', '该商场名称存在歧义，已显示本城导览'],
    ['shanghai', '上海静安大悦城', '该商场名称存在歧义，已显示本城导览'],
    ['shanghai', '上海市静安大悦城', '该商场名称存在歧义，已显示本城导览'],
  ];
  for (const [city, input, notice] of crossCity) {
    const page = createPage({ search: '?view=guide&city=' + city + '&mall=' + encodeURIComponent(input), data });
    await page.waitFor(() => page.loaded() && page.cards().length > 0, '拒绝/歧义回落：' + city + ' ' + input);
    assert.equal(page.el('f-mall').value, '', city + ' ' + input);
    assert.ok(!/mall=/.test(page.location.search), city + ' ' + input + ' 不得写入 mall');
    assert.equal(page.el('toast').textContent, notice, city + ' ' + input);
    assert.match(page.el('guide-share-scope').textContent, /本城楼层导览/);
  }
});
