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
const VERSION = '2026.12.31-deeplink1';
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
  doc.body.appendChild(app);
  return doc;
}
const store = (id, city, mall, address) => ({
  id, name: `门店${id}`, city, city_name: city === 'shanghai' ? '上海' : '杭州', mall, floor: 'B1', address,
  latitude: 30.25, longitude: 120.16, coordinate_precision: 'mall', status: 'open', arknights_level: 'some',
  product_types: ['official_goods'], verification: 'reviewed', last_verified_at: '2026-12-30',
  updated_at: '2026-12-30T00:00:00Z', source_count: 1, observation_count: 0, box_ids: [],
});
const HZ = [
  store('store-hz-004', 'hangzhou', '杭州工联CC次元站', '杭州市上城区1号'),
  store('store-hz-005', 'hangzhou', '杭州大悦城', '杭州市拱墅区2号'),
];
const SH = [
  store('store-sh-001', 'shanghai', '百联ZX创趣场', '上海市黄浦区南京东路1号'),
];
const cityPackage = (id, name, stores) => ({
  city: id, city_name: name, version: VERSION, generated_at: '2026-12-31T00:00:00Z',
  updated_at: '2026-12-30T06:00:00Z', store_count: stores.length, observation_count: 0, stores, observations: [],
});
const routes = () => ({
  'index.json': { version: VERSION, cities: [
    { id: 'shanghai', name: '上海', prefix: 'sh', bounds: [120.8, 30.6, 122.2, 31.9], target: 100, count: 1 },
    { id: 'hangzhou', name: '杭州', prefix: 'hz', bounds: [118.3, 29.1, 120.8, 30.6], target: 20, count: 2 },
  ] },
  'cities/shanghai.json': cityPackage('shanghai', '上海', SH),
  'cities/hangzhou.json': cityPackage('hangzhou', '杭州', HZ),
});

function createPage({ search = '', hash = '', recentCity = '' } = {}) {
  const doc = makeDom(), data = routes(), storeMap = new Map();
  if (recentCity) storeMap.set('arkmap.guide.city.v1', recentCity);
  const requests = [];
  const clipboard = { text: '' };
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
  const history = { pushState: (s, t, u) => setUrl(u), replaceState: (s, t, u) => setUrl(u) };
  const winListeners = {};
  const navigator = { clipboard: { writeText: (text) => { clipboard.text = String(text); return Promise.resolve(); } } };
  const window = {
    document: doc, localStorage: storage, ARKMAP_GUIDE_TIMEOUT_MS: 1000, ARKMAP_GUIDE_OPTIONAL_GRACE_MS: 15,
    scrollTo() {}, prompt() {}, _listeners: winListeners,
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
  const values = [window, doc, storage, fetchImpl, URL, AbortController, setTimeout, clearTimeout, location, history, navigator, Option, console];
  for (const src of [GUIDE_DATA, GUIDE_JS]) new Function(...deps, src)(...values);
  const el = (id) => doc.getElementById(id);
  const cards = () => el('store-list').querySelectorAll('.store-card').length;
  const waitFor = async (pred, label) => {
    for (let i = 0; i < 300; i += 1) {
      try { if (pred()) return; } catch (e) { /* retry */ }
      await new Promise((r) => setTimeout(r, 5));
    }
    throw new Error('等待超时：' + label);
  };
  const detailOpen = () => !el('detail').hidden && el('detail-title').textContent.length > 0;
  return { el, doc, location, history, requests, clipboard, window, cards, waitFor, detailOpen };
}

test('公开门店深链：?store= 缺 city 时按公开索引解析城市并打开详情', async () => {
  const page = createPage({ search: '?store=store-hz-005', recentCity: 'shanghai' });
  await page.waitFor(() => page.detailOpen() && page.cards() === 2, '杭州详情打开');
  assert.equal(page.el('f-city').value, 'hangzhou');
  assert.equal(page.el('detail-title').textContent, '门店store-hz-005');
  assert.equal(page.location.search, '?city=hangzhou');
  assert.equal(page.location.hash, '#store=store-hz-005');
  assert.ok(page.requests.includes('national:cities/hangzhou.json'));
  assert.ok(!page.requests.some((r) => r.startsWith('national:cities/shanghai.json')), '无 city 时不得先加载最近城市上海');
  assert.ok(!page.requests.some((r) => /pending|secret|\.\.\//.test(r)), '不得请求路径遍历内容');
});

test('公开门店深链：冲突 city 参数以门店实际公开城市为准', async () => {
  const page = createPage({ search: '?city=shanghai&store=store-hz-005' });
  await page.waitFor(() => page.detailOpen() && page.cards() === 2, '冲突城市解析后打开');
  assert.equal(page.el('f-city').value, 'hangzhou');
  assert.equal(page.el('detail-title').textContent, '门店store-hz-005');
  assert.equal(page.location.search, '?city=hangzhou');
  assert.equal(page.location.hash, '#store=store-hz-005');
});

test('公开门店深链：旧格式 #store= 缺 city 时同样定位正确城市', async () => {
  const page = createPage({ hash: '#store=store-hz-004', recentCity: 'shanghai' });
  await page.waitFor(() => page.detailOpen() && page.cards() === 2, '旧格式详情打开');
  assert.equal(page.el('f-city').value, 'hangzhou');
  assert.equal(page.el('detail-title').textContent, '门店store-hz-004');
  assert.equal(page.location.search, '?city=hangzhou');
});

test('公开门店深链：保留 q/route 等其他查询参数，直达后分享链接含 city 与 #store=', async () => {
  const page = createPage({ search: '?city=hangzhou&q=' + encodeURIComponent('门店store-hz-005') + '&route=store-hz-004&store=store-hz-005' });
  await page.waitFor(() => page.detailOpen(), '带 q 深链打开');
  assert.equal(page.cards(), 1, '筛选结果应保留');
  assert.match(page.location.search, /[?&]q=/);
  assert.match(page.location.search, /[?&]city=hangzhou/, '分享与筛选保持城市参数');
  assert.match(page.location.search, /[?&]route=store-hz-004/, 'route 参数不得被深链吞掉');
  page.el('detail-share').click();
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(page.clipboard.text, page.location.origin + page.location.pathname + '?city=hangzhou&q=' + encodeURIComponent('门店store-hz-005') + '&route=store-hz-004#store=store-hz-005');
  // 旧版 ?store= 上海链接（无 city）仍可打开对应门店。
  const oldSh = createPage({ search: '?store=store-sh-001' });
  await oldSh.waitFor(() => oldSh.detailOpen(), '旧 ?store= 链接打开');
  assert.equal(oldSh.el('f-city').value, 'shanghai');
  assert.equal(oldSh.location.search, '?city=shanghai');
  assert.equal(oldSh.location.hash, '#store=store-sh-001');
});

test('公开门店深链：非法/私有/路径/不存在 ID 不请求受控外路径，不打开详情，回退最近城市并提示', async () => {
  const badInputs = ['../../pending/store-hz-005', 'store-hz-005/../secret', '<img src=x onerror=alert(1)>', 'store-pending-999', 'store-xx-001'];
  for (const raw of badInputs) {
    const page = createPage({ search: '?store=' + encodeURIComponent(raw), recentCity: 'shanghai' });
    await page.waitFor(() => page.el('store-list').querySelectorAll('.store-card').length === 1, '回退城市列表');
    assert.equal(page.detailOpen(), false, `非法 ID 不打开详情: ${raw}`);
    assert.equal(page.el('f-city').value, 'shanghai');
    assert.ok(!page.requests.some((r) => /pending|secret|\.\.\/|%2F|xx-001|pending-999/i.test(r)), `不得发出受控外路径请求: ${raw} -> ${page.requests.join(',')}`);
  }
  const missing = createPage({ search: '?store=store-hz-999', recentCity: 'shanghai' });
  await missing.waitFor(() => missing.el('store-list').querySelectorAll('.store-card').length === 1, '未知门店回退列表');
  assert.equal(missing.detailOpen(), false);
  assert.ok(missing.el('toast').textContent.includes('未找到该门店的公开信息'));
  assert.ok(!missing.requests.some((r) => /store-hz-999/.test(r)), '未知门店不得按原始 ID 拼路径请求详情');
});

test('公开门店深链静态契约：只接受受控格式 ID，导出 resolveStore 且不改无 store 普通查询', () => {
  assert.match(GUIDE_DATA, /SAFE_STORE_ID_RE\s*=\s*\/\^store-\(\[a-z\]\{2,4\}\)-\$?\[0-9\]\{3\}\$\//);
  assert.match(GUIDE_DATA, /resolveStore:\s*resolveStore/);
  assert.match(GUIDE_JS, /STORE_ID_RE\s*=\s*\/\^store-\[a-z\]\{2,4\}-\[0-9\]\{3\}\$\//);
  assert.match(GUIDE_JS, /ArkData\.resolveStore/);
  assert.ok(!/innerHTML|outerHTML|insertAdjacentHTML|document\.write/.test(GUIDE_JS));
  assert.ok(!/innerHTML|outerHTML|insertAdjacentHTML|document\.write/.test(GUIDE_DATA));
});
