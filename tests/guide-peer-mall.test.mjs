import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadMiniModule } from './helpers/miniprogram-harness.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const [GUIDE_DATA, GUIDE_JS, HTML] = ['review/guide-data.js', 'review/guide.js', 'review/index.html'].map(read);
const BASE = 'https://example.test/arkmap/review/';
const NATIONAL = BASE + 'web-map-data/';
const clone = (v) => JSON.parse(JSON.stringify(v));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const national = loadMiniModule('utils/national.js');

// 独立口径：仅按公开快照原始字段与已核实别名白名单推导期望，不依赖被测网页的 sameMallCompanions。
const ALIASES = {
  wuhan: { '武汉X118（潮流盒子）': '武汉X118（潮流盒子）', '潮流盒子武汉X118': '武汉X118（潮流盒子）' },
  shenzhen: {
    '大中华国际交易广场': '大中华国际交易广场',
    'BitCity次元小镇（大中华国际交易广场）': '大中华国际交易广场',
    '大中华国际交易广场 BitCity 次元小镇': '大中华国际交易广场',
    '深圳前海壹方城': '深圳前海壹方城',
    '深圳壹方城': '深圳前海壹方城',
    '前海壹方城': '深圳前海壹方城',
  },
  beijing: {
    '王府井喜悦': '王府井喜悦购物中心',
    '王府井喜悦购物中心': '王府井喜悦购物中心',
    '北京荟聚购物中心': '北京荟聚购物中心',
    '北京荟聚中心': '北京荟聚购物中心',
  },
  shanghai: {
    '上海龙之梦购物中心（龙之梦城市生活中心）': '上海龙之梦购物中心（龙之梦城市生活中心）',
    '龙之梦城市生活中心（上海龙之梦购物中心）': '上海龙之梦购物中心（龙之梦城市生活中心）',
  },
  suzhou: { '苏州中心星悦汇': '苏州中心星悦汇', '星悦汇': '苏州中心星悦汇', '星悦汇购物中心': '苏州中心星悦汇' },
  changsha: { '长沙IFS（国金中心）': '长沙IFS（国金中心）', '长沙IFS国金中心': '长沙IFS（国金中心）' },
};
const canonicalOf = (mall, cityId) => {
  const raw = typeof mall === 'string' ? mall.trim() : '';
  if (!raw) return '';
  const map = ALIASES[cityId];
  return map && Object.prototype.hasOwnProperty.call(map, raw) ? map[raw] : raw;
};
const expectedCompanions = (store, stores, cityId) => {
  const cid = typeof cityId === 'string' ? cityId.trim() : '';
  if (!cid || !store || typeof store !== 'object' || typeof store.id !== 'string' || !store.id) return [];
  if (store.city && store.city !== cid) return [];
  const canonical = canonicalOf(store.mall, cid);
  if (!canonical) return [];
  const seen = new Set();
  const out = [];
  for (const candidate of Array.isArray(stores) ? stores : []) {
    if (!candidate || typeof candidate !== 'object') continue;
    if (typeof candidate.id !== 'string' || !candidate.id) continue;
    if (candidate.id === store.id || seen.has(candidate.id)) continue;
    if (candidate.city && candidate.city !== cid) continue;
    if (candidate.status === 'closed') continue;
    if (canonicalOf(candidate.mall, cid) !== canonical) continue;
    seen.add(candidate.id);
    out.push(candidate);
  }
  return out;
};
const peerHref = (cityId, mall) =>
  '?view=guide&city=' + encodeURIComponent(cityId) + '&mall=' + encodeURIComponent(mall);
const queryKeys = (href) => [...new URLSearchParams(href.split('#')[0].replace(/^[^?]*\??/, '')).keys()].sort();

// 从公开快照构造网页同构静态路由，不手写门店 ID、计数或版本。
function snapshotRoutes() {
  const version = national.version();
  const metas = national.listCities();
  const routes = {
    'index.json': { version, cities: metas.map((c) => ({ ...c })) },
    'manifest.json': clone(national.manifest()),
    'catalog/boxes.json': clone(national.catalog()),
  };
  for (const meta of metas) {
    const pkg = clone(national.city(meta.id).cityPkg);
    routes[`cities/${meta.id}.json`] = pkg;
    for (const store of pkg.stores) {
      routes[`stores/${store.id}.json`] = clone(national.detail(store.id).detail);
    }
  }
  return routes;
}
const SNAPSHOT_ROUTES = snapshotRoutes();

const makeStore = (id, city, cityName, mall, extra = {}) => ({
  id,
  name: '门店' + id,
  city,
  city_name: cityName,
  mall,
  floor: 'B1',
  address: cityName + '测试路 1 号',
  latitude: 30.123,
  longitude: 120.456,
  coordinate_precision: 'mall',
  status: 'open',
  arknights_level: 'some',
  product_types: ['official_goods'],
  verification: 'reviewed',
  last_verified_at: '2027-01-01',
  updated_at: '2027-01-01T00:00:00Z',
  source_count: 0,
  observation_count: 0,
  box_ids: [],
  ...extra,
});

function syntheticRoutes(version, cityId, cityName, prefix, stores, bounds = [120, 30, 121, 31]) {
  const routes = {
    'index.json': {
      version,
      cities: [{ id: cityId, name: cityName, prefix, bounds, target: stores.length, count: stores.length }],
    },
    'manifest.json': {
      version,
      generated_at: '2027-01-01T00:00:00Z',
      counts: { stores: stores.length },
      cities: { [cityId]: { file: `cities/${cityId}.json`, name: cityName, version, store_count: stores.length } },
      catalog: { file: 'catalog/boxes.json', box_count: 0 },
    },
    'catalog/boxes.json': { version, boxes: [] },
    [`cities/${cityId}.json`]: {
      city: cityId,
      city_name: cityName,
      version,
      generated_at: '2027-01-01T00:00:00Z',
      updated_at: '2027-01-01T00:00:00Z',
      store_count: stores.length,
      observation_count: 0,
      stores,
      observations: [],
    },
  };
  for (const store of stores) {
    const detail = clone(store);
    detail.observations = [];
    detail.boxes = [];
    detail.sources = [];
    routes[`stores/${store.id}.json`] = detail;
  }
  return routes;
}

// 精简伪 DOM：仅覆盖 guide.js 的查询/事件/焦点与样式 API。
function makeDom(html) {
  const byId = Object.create(null);
  const docListeners = Object.create(null);
  function makeStyle() {
    const map = Object.create(null);
    return {
      setProperty(k, v) { map[k] = String(v); },
      getPropertyValue(k) { return map[k] || ''; },
      getPropertyPriority() { return ''; },
      removeProperty(k) { delete map[k]; },
    };
  }
  function El(tag) {
    Object.assign(this, {
      tagName: String(tag).toUpperCase(),
      childNodes: [],
      parentNode: null,
      attrs: Object.create(null),
      listeners: Object.create(null),
      style: makeStyle(),
      _text: '',
      value: '',
      href: '',
      scrollTop: 0,
    });
  }
  const p = El.prototype;
  const def = (k, get, set) => Object.defineProperty(p, k, { get, set, configurable: true });
  def('id', function () { return this.attrs.id || ''; }, function (v) { this.attrs.id = String(v); byId[v] = this; });
  def('className', function () { return this.attrs.class || ''; }, function (v) { this.attrs.class = String(v); });
  def('classList', function () {
    const el = this;
    const has = (n) => el.className.split(/\s+/).includes(n);
    return {
      add: (...ns) => ns.forEach((n) => { if (!has(n)) el.className = (el.className + ' ' + n).trim(); }),
      remove: (...ns) => { el.className = el.className.split(/\s+/).filter((c) => c && !ns.includes(c)).join(' '); },
      toggle(n, f) { const on = f === undefined ? !has(n) : !!f; on ? this.add(n) : this.remove(n); return on; },
      contains: has,
    };
  });
  for (const k of ['hidden', 'disabled']) {
    def(k, function () { return Object.prototype.hasOwnProperty.call(this.attrs, k); }, function (v) { if (v) this.attrs[k] = ''; else delete this.attrs[k]; });
  }
  def('firstChild', function () { return this.childNodes[0] || null; });
  def('isConnected', function () { for (let n = this; n; n = n.parentNode) if (n === doc.body) return true; return false; });
  def('textContent', function () {
    return this.childNodes.length ? this.childNodes.map((c) => c.textContent).join('') : this._text;
  }, function (v) {
    this.childNodes.forEach((c) => { c.parentNode = null; });
    this.childNodes = [];
    this._text = String(v);
  });
  Object.assign(p, {
    setAttribute(k, v) { this.attrs[k] = String(v); },
    getAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attrs, k) ? this.attrs[k] : null; },
    removeAttribute(k) { delete this.attrs[k]; },
    appendChild(c) {
      if (c.tagName === '#FRAGMENT') {
        c.childNodes.slice().forEach((x) => this.appendChild(x));
        c.childNodes = [];
        return c;
      }
      if (c.parentNode) c.parentNode.removeChild(c);
      c.parentNode = this;
      this.childNodes.push(c);
      return c;
    },
    removeChild(c) {
      const i = this.childNodes.indexOf(c);
      if (i >= 0) { this.childNodes.splice(i, 1); c.parentNode = null; }
      return c;
    },
    contains(n) { for (; n; n = n.parentNode) if (n === this) return true; return false; },
    addEventListener(t, fn) { (this.listeners[t] || (this.listeners[t] = [])).push(fn); },
    dispatchEvent(ev) {
      ev.target = ev.target || this;
      ev.preventDefault = ev.preventDefault || (() => {});
      ev.stopPropagation = ev.stopPropagation || (() => {});
      for (const fn of (this.listeners[ev.type] || []).slice()) fn.call(this, ev);
      return true;
    },
    click() { if (!this.disabled) { this.focus(); this.dispatchEvent({ type: 'click' }); } },
    focus() { doc._active = this; },
    select() {},
    scrollIntoView() {},
    matches(sel) {
      const nots = [];
      const s = sel.replace(/:not\(([^)]+)\)/g, (_, inner) => { nots.push(inner); return ''; });
      return s.split(',').some((part) => match(this, part.trim()) && nots.every((n) => !match(this, n.trim())));
    },
    closest(sel) { for (let n = this; n; n = n.parentNode) if (n.matches(sel)) return n; return null; },
    querySelectorAll(sel) {
      const out = [];
      const walk = (n) => { for (const c of n.childNodes) { if (c.tagName[0] !== '#' && c.matches(sel)) out.push(c); walk(c); } };
      walk(this);
      return out;
    },
    querySelector(sel) { return this.querySelectorAll(sel)[0] || null; },
    getBoundingClientRect() { return { left: 0, top: 0, width: 10, height: 10, right: 10, bottom: 10 }; },
  });
  function match(node, sel) {
    if (!sel || node.tagName[0] === '#') return false;
    const tag = /^[a-zA-Z][a-zA-Z0-9-]*/.exec(sel);
    if (tag) {
      if (node.tagName !== tag[0].toUpperCase()) return false;
      sel = sel.slice(tag[0].length);
    }
    for (const m of sel.matchAll(/\.([\w-]+)/g)) if (!node.classList.contains(m[1])) return false;
    for (const m of sel.matchAll(/#([\w-]+)/g)) if (node.id !== m[1]) return false;
    for (const m of sel.matchAll(/\[([\w-]+)(?:="([^"]*)")?\]/g)) {
      const v = node.getAttribute(m[1]);
      if (v === null || (m[2] !== undefined && v !== m[2])) return false;
    }
    return !sel.replace(/\[[^\]]*\]|\.[\w-]+|#[\w-]+/g, '').trim();
  }
  const doc = {
    title: '',
    baseURI: BASE,
    _active: null,
    _listeners: docListeners,
    get activeElement() { return doc._active || doc.body; },
    getElementById: (id) => byId[id] || null,
    createElement: (t) => new El(t),
    createElementNS: (ns, t) => new El(t),
    createTextNode: (t) => { const n = new El('#text'); n._text = String(t); return n; },
    createDocumentFragment: () => new El('#fragment'),
    querySelector: (s) => doc.body.querySelector(s),
    querySelectorAll: (s) => doc.body.querySelectorAll(s),
    contains: (n) => Boolean(n) && doc.body.contains(n),
    addEventListener: (t, fn) => (docListeners[t] || (docListeners[t] = [])).push(fn),
    execCommand: () => false,
  };
  doc.body = new El('body');
  doc.documentElement = doc.scrollingElement = new El('html');
  const app = new El('div');
  const controls = new El('div');
  app.className = 'app';
  controls.className = 'controls';
  app.appendChild(controls);
  for (const m of html.matchAll(/<([a-zA-Z0-9-]+)([^>]*)>/g)) {
    const id = /\bid="([^"]+)"/.exec(m[2]);
    if (!id) continue;
    const el = new El(m[1]);
    el.id = id[1];
    if (/(^|\s)hidden(\s|=|$)/.test(m[2])) el.hidden = true;
    app.appendChild(el);
  }
  if (byId['national-panel'] && byId['national-list']) byId['national-panel'].appendChild(byId['national-list']);
  doc.body.appendChild(app);
  return doc;
}

function createPage({
  search = '',
  hash = '',
  routes = SNAPSHOT_ROUTES,
  recentCity = '',
  clipboard,
  docExtras = {},
  storageExtra = {},
} = {}) {
  const doc = makeDom(HTML, docExtras);
  const storageMap = new Map(Object.entries(storageExtra));
  if (recentCity) storageMap.set('arkmap.guide.city.v1', recentCity);
  const requests = [];
  const storage = {
    getItem: (k) => (storageMap.has(k) ? storageMap.get(k) : null),
    setItem: (k, v) => storageMap.set(k, String(v)),
    removeItem: (k) => storageMap.delete(k),
    keys: () => [...storageMap.keys()],
  };
  const location = {
    pathname: '/arkmap/review/index.html',
    search,
    hash,
    origin: 'https://example.test',
    href: BASE + 'index.html' + search + hash,
    replace() {},
  };
  const setUrl = (u) => {
    const n = new URL(u, BASE + location.search);
    Object.assign(location, { pathname: n.pathname, search: n.search, hash: n.hash, href: n.href });
  };
  const stack = [{ state: null, url: location.pathname + location.search + location.hash }];
  let idx = 0;
  const cloneState = (s) => (s === undefined ? null : JSON.parse(JSON.stringify(s)));
  const winListeners = Object.create(null);
  const firePop = () => { for (const fn of (winListeners.popstate || []).slice()) fn({ type: 'popstate', state: history.state }); };
  const fireHash = () => { for (const fn of (winListeners.hashchange || []).slice()) fn({ type: 'hashchange' }); };
  const history = {
    get state() { return stack[idx] ? stack[idx].state : null; },
    get length() { return idx + 1; },
    pushState(state, title, url) {
      setUrl(url);
      stack.splice(idx + 1);
      stack.push({ state: cloneState(state), url: location.pathname + location.search + location.hash });
      idx = stack.length - 1;
    },
    replaceState(state, title, url) {
      if (url === undefined) return;
      setUrl(url);
      stack[idx] = { state: cloneState(state), url: location.pathname + location.search + location.hash };
    },
    back() { if (idx > 0) { idx -= 1; setUrl(stack[idx].url); queueMicrotask(firePop); } },
    go(n) {
      if (n < 0) this.back();
      else if (n > 0 && idx + n < stack.length) { idx += n; setUrl(stack[idx].url); queueMicrotask(firePop); }
    },
    scrollRestoration: 'auto',
  };
  const clip = clipboard === null ? null : (clipboard || { text: '', writeText(text) { clip.text = String(text); return Promise.resolve(); } });
  const promptCalls = [];
  const window = {
    document: doc,
    localStorage: storage,
    location,
    history,
    ARKMAP_GUIDE_TIMEOUT_MS: 1000,
    ARKMAP_GUIDE_OPTIONAL_GRACE_MS: 15,
    scrollTo() {},
    prompt(message, value) { promptCalls.push({ message, value }); },
    _listeners: winListeners,
    addEventListener: (t, fn) => (winListeners[t] || (winListeners[t] = [])).push(fn),
  };
  const fetchImpl = (url) => {
    const rel = url.startsWith(NATIONAL) ? url.slice(NATIONAL.length) : null;
    requests.push(rel === null ? url : 'national:' + rel);
    if (rel === null || !Object.prototype.hasOwnProperty.call(routes, rel)) return Promise.reject(new Error('offline'));
    const value = routes[rel];
    return Promise.resolve({ ok: true, status: 200, async json() { return clone(value); } });
  };
  if (docExtras.execCommand) doc.execCommand = docExtras.execCommand;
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
    for (let i = 0; i < 500; i += 1) {
      try { if (pred()) return; } catch (err) { /* retry */ }
      await sleep(4);
    }
    throw new Error('等待超时：' + label + ' | search=' + location.search + ' hash=' + location.hash + ' loadingHidden=' + el('state-loading').hidden + ' errorHidden=' + el('state-error').hidden);
  };
  const loaded = () => Boolean(el('store-list') && el('store-list').querySelectorAll('.store-card').length > 0 && el('state-loading') && el('state-loading').hidden);
  const peerInfo = () => {
    const link = doc.querySelector('[data-testid="peer-mall"]');
    return link ? { hidden: link.hidden, href: link.getAttribute('href'), text: link.textContent } : null;
  };
  const goHash = (storeId) => {
    const targetHash = '#store=' + encodeURIComponent(storeId);
    location.hash = targetHash;
    location.href = BASE + 'index.html' + location.search + targetHash;
    fireHash();
  };
  const openDetail = (storeId) => {
    goHash(storeId);
    assert.equal(el('detail').hidden, false, '详情应打开：' + storeId);
    assert.ok(el('detail-title').textContent.length > 0, '详情标题应渲染：' + storeId);
    return peerInfo();
  };
  return { el, doc, location, history, requests, window, storage, cards, groups, waitFor, loaded, peerInfo, goHash, openDetail, clip, fireHash, firePop, promptCalls };
}

function publicCities() {
  const metas = national.listCities().filter((m) => m && m.count > 0);
  return metas.map((meta) => ({ ...meta, stores: national.city(meta.id).cityPkg.stores }));
}

function canonicalGroups(stores, cityId) {
  const groups = new Map();
  for (const store of stores) {
    const canonical = canonicalOf(store.mall, cityId);
    const key = canonical || '';
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(store);
  }
  return groups;
}

test('全量 186 店：逐店详情同商场入口与独立规范分区一致，单店隐藏', async () => {
  const allStores = national.allStores();
  const cities = publicCities();
  assert.equal(allStores.length, 186, '公开快照应含 186 家门店');
  assert.equal(cities.length, 20, '公开快照 20 城均有公开门店');
  assert.equal(cities.reduce((sum, c) => sum + c.stores.length, 0), 186, '各城城市包合计等于全国门店数');
  assert.equal(new Set(allStores.map((s) => s.id)).size, 186, '全国门店 ID 不重复');
  const cityStores = new Map(cities.map((c) => [c.id, c.stores]));
  // 按“城市 + 规范商场”建独立分区（别名需城市上下文）
  const partition = new Map();
  for (const meta of cities) {
    for (const store of cityStores.get(meta.id)) {
      const canonical = canonicalOf(store.mall, meta.id);
      assert.ok(canonical, meta.id + ':' + store.id + ' 应有规范商场名');
      const key = meta.id + '|' + canonical;
      if (!partition.has(key)) partition.set(key, []);
      partition.get(key).push(store);
    }
  }
  const rawPartitionSizes = new Map();
  for (const meta of cities) {
    for (const store of cityStores.get(meta.id)) {
      const key = meta.id + '|' + String(store.mall || '').trim();
      rawPartitionSizes.set(key, (rawPartitionSizes.get(key) || 0) + 1);
    }
  }
  assert.ok(partition.size <= rawPartitionSizes.size, '规范分区只合并别名，不拆散原始商场地块');
  const multiGroups = [...partition.entries()].filter(([, list]) => list.length > 1);
  const singleGroups = [...partition.entries()].filter(([, list]) => list.length === 1);
  const aliasGroups = [...partition.entries()].filter(([, list]) => new Set(list.map((s) => String(s.mall || '').trim())).size > 1);
  assert.ok(multiGroups.length > 0 && singleGroups.length > 0, '快照应同时包含多店与单店分区');
  assert.ok(aliasGroups.length >= 6, '快照应包含别名合并商场样本');

  let multiSeen = 0;
  let hiddenSeen = 0;
  const seenIds = new Set();
  for (const meta of cities) {
    const stores = cityStores.get(meta.id);
    const page = createPage({ search: '?city=' + meta.id, recentCity: 'shanghai' });
    await page.waitFor(() => page.loaded(), '加载城市 ' + meta.id);
    for (const store of stores) {
      const canonical = canonicalOf(store.mall, meta.id);
      const group = partition.get(meta.id + '|' + canonical);
      const companions = expectedCompanions(store, stores, meta.id);
      assert.equal(companions.length, group.length - (store.status === 'closed' ? 0 : 1));
      const link = page.openDetail(store.id);
      assert.ok(link, meta.id + ':' + store.id + ' 详情必须渲染同商场入口节点');
      if (companions.length > 0) {
        assert.equal(link.hidden, false, meta.id + ':' + store.id + ' 多店商场入口应显示');
        assert.equal(link.text, '逛同商场 · 另 ' + companions.length + ' 家', meta.id + ':' + store.id + ' 另 N 家文案');
        assert.equal(link.href, peerHref(meta.id, canonical), meta.id + ':' + store.id + ' 导览链接');
        assert.deepEqual(queryKeys(link.href), ['city', 'mall', 'view'], meta.id + ':' + store.id + ' 链接仅含导览参数');
        const params = new URLSearchParams(link.href);
        assert.equal(params.get('view'), 'guide');
        assert.equal(params.get('city'), meta.id);
        assert.equal(params.get('mall'), canonical);
        multiSeen += 1;
      } else {
        assert.equal(link.hidden, true, meta.id + ':' + store.id + ' 仅一店必须隐藏');
        assert.equal(link.href, null, meta.id + ':' + store.id + ' 隐藏时不得有 href');
        assert.ok(!/逛同商场/.test(link.text), meta.id + ':' + store.id + ' 隐藏时不得显示文案');
        assert.equal(group.length, 1, meta.id + ':' + store.id + ' 无同伴只能来自单店分区');
        hiddenSeen += 1;
      }
      seenIds.add(store.id);
    }
    await sleep(0);
  }
  assert.equal(seenIds.size, 186, '应逐店打开全部 186 家门店详情');
  assert.equal(multiSeen + hiddenSeen, 186);
  assert.equal(multiSeen, multiGroups.reduce((sum, [, list]) => sum + list.length, 0), '多店入口覆盖多店分区全部门店');
  assert.equal(hiddenSeen, singleGroups.length, '隐藏数等于单店分区数');
  // 每个分区内每店看到的“另 N 家”之和 = n*(n-1)
  for (const [key, list] of multiGroups) {
    const sumOthers = list.reduce((sum, store) => sum + expectedCompanions(store, cityStores.get(key.split('|')[0]), key.split('|')[0]).length, 0);
    assert.equal(sumOthers, list.length * (list.length - 1), key + ' 同伴计数自洽');
  }
  // 别名合并组逐店核对（原始写法不同仍按规范名合并）
  for (const [key, list] of aliasGroups) {
    const cityId = key.split('|')[0];
    const canonical = key.slice(cityId.length + 1);
    const page = createPage({ search: '?city=' + cityId, recentCity: 'shanghai' });
    await page.waitFor(() => page.loaded(), '加载别名城市 ' + cityId);
    for (const store of list) {
      const link = page.openDetail(store.id);
      assert.equal(link.hidden, false, key + ':' + store.id + ' 别名合并后应显示入口');
      assert.equal(link.text, '逛同商场 · 另 ' + (list.length - 1) + ' 家');
      assert.equal(link.href, peerHref(cityId, canonical));
    }
  }
});

test('多分区隔离：同坐标分座/同名异店不合并，跨城、闭店、空商场与重复 ID 均不串台', async () => {
  const cities = publicCities();
  const sh = cities.find((c) => c.id === 'shanghai');
  const tj = cities.find((c) => c.id === 'tianjin');
  assert.ok(sh && tj, '公开快照应含上海与天津');

  // 静安大悦城北座/南座：同坐标但为两个独立导览分区
  const north = sh.stores.filter((s) => s.mall === '静安大悦城（北座）');
  const south = sh.stores.filter((s) => s.mall === '静安大悦城（南座）');
  assert.ok(north.length > 0 && south.length > 0, '应存在静安北/南分座样本');
  assert.equal(north[0].latitude, south[0].latitude, '北/南样本应同纬度，验证不得按坐标合并');
  assert.equal(north[0].longitude, south[0].longitude, '北/南样本应同经度');
  assert.notEqual(canonicalOf(north[0].mall, 'shanghai'), canonicalOf(south[0].mall, 'shanghai'));
  const shPage = createPage({ search: '?city=shanghai', recentCity: 'shanghai' });
  await shPage.waitFor(() => shPage.loaded(), '加载上海');
  for (const store of north) {
    const link = shPage.openDetail(store.id);
    assert.equal(link.hidden, false);
    assert.equal(link.text, '逛同商场 · 另 ' + (north.length - 1) + ' 家', store.id + ' 只计北座');
    assert.equal(link.href, peerHref('shanghai', '静安大悦城（北座）'));
  }
  for (const store of south) {
    const link = shPage.openDetail(store.id);
    assert.equal(link.hidden, false);
    assert.equal(link.text, '逛同商场 · 另 ' + (south.length - 1) + ' 家', store.id + ' 只计南座');
    assert.equal(link.href, peerHref('shanghai', '静安大悦城（南座）'));
  }
  assert.notEqual(peerHref('shanghai', '静安大悦城（北座）'), peerHref('shanghai', '静安大悦城（南座）'));

  // 天津大悦城 / 天津大悦城（南开大悦城）：同坐标不同名称不合并
  const tjA = tj.stores.filter((s) => s.mall === '天津大悦城');
  const tjB = tj.stores.filter((s) => s.mall === '天津大悦城（南开大悦城）');
  assert.ok(tjA.length > 0 && tjB.length > 0, '应存在天津大悦城同坐标异名样本');
  assert.equal(tjA[0].latitude, tjB[0].latitude);
  assert.equal(tjA[0].longitude, tjB[0].longitude);
  assert.notEqual(canonicalOf(tjA[0].mall, 'tianjin'), canonicalOf(tjB[0].mall, 'tianjin'));
  const tjPage = createPage({ search: '?city=tianjin', recentCity: 'shanghai' });
  await tjPage.waitFor(() => tjPage.loaded(), '加载天津');
  for (const [stores, expectedSize] of [[tjA, tjA.length], [tjB, tjB.length]]) {
    const store = stores[0];
    const link = tjPage.openDetail(store.id);
    if (expectedSize > 1) {
      assert.equal(link.hidden, false);
      assert.equal(link.text, '逛同商场 · 另 ' + (expectedSize - 1) + ' 家');
    } else {
      assert.equal(link.hidden, true, store.id + ' 异名分区仅一店必须隐藏');
      assert.equal(link.href, null);
    }
  }

  // 合成边界：同坐标多分区、闭店排除、空/空白商场、单店隐藏
  const version = '2027-01-01-peer-synthetic';
  const stores = [
    makeStore('store-ts-001', 'testcity', '测试城', '同坐标北座', { latitude: 30.5, longitude: 120.5 }),
    makeStore('store-ts-002', 'testcity', '测试城', '同坐标北座', { latitude: 30.5, longitude: 120.5 }),
    makeStore('store-ts-003', 'testcity', '测试城', '同坐标南座', { latitude: 30.5, longitude: 120.5 }),
    makeStore('store-ts-004', 'testcity', '测试城', '同坐标南座', { latitude: 30.5, longitude: 120.5 }),
    makeStore('store-ts-005', 'testcity', '测试城', '含闭店商场'),
    makeStore('store-ts-006', 'testcity', '测试城', '含闭店商场', { status: 'closed' }),
    makeStore('store-ts-007', 'testcity', '测试城', '含闭店商场'),
    makeStore('store-ts-008', 'testcity', '测试城', '   '),
    makeStore('store-ts-009', 'testcity', '测试城', ''),
    makeStore('store-ts-010', 'testcity', '测试城', '单店商场'),
  ];
  const routes = syntheticRoutes(version, 'testcity', '测试城', 'tc', stores);
  const page = createPage({ search: '?city=testcity', routes, recentCity: 'shanghai' });
  await page.waitFor(() => page.loaded(), '加载合成城市');
  const northA = page.openDetail('store-ts-001');
  assert.equal(northA.hidden, false);
  assert.equal(northA.text, '逛同商场 · 另 1 家');
  assert.equal(northA.href, peerHref('testcity', '同坐标北座'));
  const southA = page.openDetail('store-ts-003');
  assert.equal(southA.hidden, false);
  assert.equal(southA.text, '逛同商场 · 另 1 家');
  assert.equal(southA.href, peerHref('testcity', '同坐标南座'));
  assert.notEqual(northA.href, southA.href);
  const withClosed = page.openDetail('store-ts-005');
  assert.equal(withClosed.hidden, false);
  assert.equal(withClosed.text, '逛同商场 · 另 1 家', '闭店门店不得计入同伴');
  assert.equal(withClosed.href, peerHref('testcity', '含闭店商场'));
  const closedSelf = page.openDetail('store-ts-006');
  assert.equal(closedSelf.hidden, false);
  assert.equal(closedSelf.text, '逛同商场 · 另 2 家', '闭店自身详情仍只统计其他在营门店');
  for (const id of ['store-ts-008', 'store-ts-009', 'store-ts-010']) {
    const link = page.openDetail(id);
    assert.equal(link.hidden, true, id + ' 应隐藏入口');
    assert.equal(link.href, null, id + ' 不得生成链接');
    assert.ok(!/逛同商场/.test(link.text));
  }

  // ArkData 直接契约：无效输入、跨城、闭店、重复 ID、空商场、坐标忽略
  const api = page.window.ArkData;
  assert.equal(typeof api.sameMallCompanions, 'function');
  const list = [
    { id: 'a1', city: 'beijing', mall: '北京荟聚中心' },
    { id: 'a2', city: 'beijing', mall: '北京荟聚购物中心' },
    { id: 'a3', city: 'beijing', mall: '北京荟聚中心', status: 'closed' },
    { id: 'a2', city: 'beijing', mall: '北京荟聚中心' },
    { id: 'x1', city: 'shanghai', mall: '北京荟聚中心' },
    { id: 'b1', city: 'beijing', mall: '王府井喜悦' },
    { id: 'b2', city: 'beijing', mall: '王府井喜悦购物中心' },
    { id: 'e1', city: 'beijing', mall: '   ' },
    { id: 'e2', city: 'beijing', mall: '' },
    { id: 'o1', city: 'shanghai', mall: '北京荟聚中心' },
    { id: 'o2', city: 'shanghai', mall: '北京荟聚购物中心' },
  ];
  assert.deepEqual(api.sameMallCompanions(list[0], list, 'beijing').map((s) => s.id), ['a2'], '跨城/闭店/重复 ID 排除，只计同城唯一同伴');
  assert.deepEqual(api.sameMallCompanions(list[0], list, 'shanghai'), [], 'store.city 与 cityId 不一致返回空');
  assert.deepEqual(api.sameMallCompanions(list[5], list, 'beijing').map((s) => s.id), ['b2'], '别名同城合并');
  assert.deepEqual(api.sameMallCompanions(list[9], list, 'shanghai').map((s) => s.id), ['x1'], '同名原样门店合并，但别名只在对应城市生效');
  assert.ok(!api.sameMallCompanions(list[9], list, 'shanghai').some((s) => s.id === 'o2'), '上海不套用北京别名');
  assert.deepEqual(api.sameMallCompanions(list[7], list, 'beijing'), [], '空白商场不合并');
  assert.deepEqual(api.sameMallCompanions(list[8], list, 'beijing'), []);
  assert.deepEqual(api.sameMallCompanions({ id: 'c1', city: 'beijing', mall: '北京荟聚中心' }, [
    { id: 'c2', city: 'beijing', mall: '北京荟聚中心' },
    { id: 'c3', city: 'beijing', mall: '其他商场' },
  ], 'beijing').map((s) => s.id), ['c2'], '不同商场即使同坐标也不合并');
  assert.deepEqual(api.sameMallCompanions(null, list, 'beijing'), []);
  assert.deepEqual(api.sameMallCompanions({ id: '', city: 'beijing', mall: '北京荟聚中心' }, list, 'beijing'), []);
  assert.deepEqual(api.sameMallCompanions(list[0], list, ''), []);
  assert.deepEqual(api.sameMallCompanions(list[0], list, '   '), []);
  assert.deepEqual(api.sameMallCompanions(list[0], null, 'beijing'), []);
  assert.deepEqual(api.sameMallCompanions({ ...list[0], mall: 123 }, list, 'beijing'), []);
  assert.deepEqual(api.sameMallCompanions({ ...list[0], city: 'shanghai' }, list, 'beijing'), []);
});

test('同商场跳转链接不含个人参数：带 route/favorites/lat/lng 与本地路线收藏时仍只生成干净导览链接', async () => {
  const cities = publicCities();
  let sample = null;
  for (const meta of cities) {
    const groups = canonicalGroups(meta.stores, meta.id);
    for (const [canonical, stores] of groups) {
      if (!canonical || stores.length < 2) continue;
      const rawMalls = new Set(stores.map((s) => String(s.mall || '').trim()));
      if (rawMalls.size > 1 || /荟聚/.test(canonical)) {
        sample = { city: meta.id, cityName: meta.name, canonical, stores };
        break;
      }
    }
    if (sample) break;
  }
  if (!sample) {
    for (const meta of cities) {
      for (const [canonical, stores] of canonicalGroups(meta.stores, meta.id)) {
        if (canonical && stores.length >= 2) { sample = { city: meta.id, cityName: meta.name, canonical, stores }; break; }
      }
      if (sample) break;
    }
  }
  assert.ok(sample, '公开快照应含多店商场样本');
  const store = sample.stores[0];
  const expectedOthers = sample.stores.length - 1;
  const tripsValue = JSON.stringify({ version: 1, cities: { [sample.city]: { favorites: [store.id], route: [store.id] } } });
  const personalParams = {
    q: store.name,
    route: store.id,
    favorites: store.id,
    fav: store.id,
    lat: '31.2304',
    lng: '121.4737',
    store: store.id,
  };
  const personalSearch = '?city=' + sample.city
    + '&mall=' + encodeURIComponent(sample.canonical)
    + '&q=' + encodeURIComponent(personalParams.q)
    + '&route=' + encodeURIComponent(personalParams.route)
    + '&favorites=' + encodeURIComponent(personalParams.favorites)
    + '&fav=' + encodeURIComponent(personalParams.fav)
    + '&lat=' + personalParams.lat
    + '&lng=' + personalParams.lng
    + '&store=' + encodeURIComponent(personalParams.store);
  const page = createPage({
    search: personalSearch,
    recentCity: 'shanghai',
    storageExtra: { 'arkmap.trips.v1': tripsValue },
  });
  await page.waitFor(() => page.loaded(), '加载带个人参数的列表页');
  assert.equal(page.clip.text, '', '打开页面不得自动复制或分享');
  const link = page.openDetail(store.id);
  assert.ok(link);
  assert.equal(link.hidden, false);
  assert.equal(link.href, peerHref(sample.city, sample.canonical), '同商场入口只保留 view/city/mall');
  assert.equal(link.text, '逛同商场 · 另 ' + expectedOthers + ' 家');
  assert.deepEqual(queryKeys(link.href), ['city', 'mall', 'view']);
  const peerParams = new URLSearchParams(link.href);
  for (const key of Object.keys(personalParams)) {
    assert.equal(peerParams.has(key), false, '同商场链接不得携带个人参数 ' + key);
  }
  for (const key of ['q', 'route', 'favorites', 'fav', 'lat', 'lng', 'store', 'district', 'obs', 'level', 'product', 'fresh', 'verified', 'sort']) {
    assert.equal(peerParams.has(key), false, '同商场链接不得包含 ' + key);
  }
  assert.equal(page.storage.getItem('arkmap.trips.v1'), tripsValue, '打开详情与生成入口不得改写本地收藏/路线');

  // 落地导览页：地址栏规范为只含 view/city/mall，分组卡片完整且无个人参数
  const dest = createPage({ search: link.href, recentCity: 'shanghai' });
  await dest.waitFor(() => dest.loaded() && dest.groups().length === 1, '加载同商场导览落地页');
  assert.equal(dest.location.search, link.href, '导览落地地址栏应保持干净链接');
  assert.equal(dest.el('guide-toggle').getAttribute('aria-pressed'), 'true');
  assert.equal(dest.el('f-mall').value, sample.canonical);
  const destGroup = dest.groups()[0];
  assert.equal(destGroup.title, sample.canonical);
  assert.deepEqual(destGroup.cards.slice().sort(), sample.stores.map((s) => s.id).sort(), '导览落地包含同商场全部门店且不混入其他分区');
  assert.equal(dest.clip.text, '', '落地导览不得自动分享');
  dest.el('guide-share').click();
  await sleep(10);
  assert.equal(dest.clip.text, BASE + 'index.html' + link.href);
  assert.deepEqual(queryKeys(dest.clip.text), ['city', 'mall', 'view'], '导览分享只含 view/city/mall');
  for (const key of Object.keys(personalParams)) {
    assert.equal(new URLSearchParams(dest.clip.text.replace(/^[^?]*/, '')).has(key), false, '导览分享不得带 ' + key);
  }
  // 导览中打开详情：入口链接与详情分享只保留导览参数+门店 hash
  const destLink = dest.openDetail(store.id);
  assert.equal(destLink.hidden, false);
  assert.equal(destLink.href, link.href);
  dest.el('detail-share').click();
  await sleep(10);
  const detailShare = dest.clip.text;
  assert.equal(detailShare, BASE + 'index.html' + link.href + '#store=' + encodeURIComponent(store.id));
  const [shareQuery, shareHash] = detailShare.split('#');
  assert.deepEqual(queryKeys(shareQuery), ['city', 'mall', 'view']);
  assert.equal(shareHash, 'store=' + encodeURIComponent(store.id));
  for (const key of Object.keys(personalParams)) {
    assert.equal(new URLSearchParams(shareQuery.replace(/^[^?]*/, '')).has(key), false, '详情分享不得带 ' + key);
  }

  // 若落地链接被追加个人参数，导览模式加载后地址栏与分享链接仍清除个人参数
  const dirty = createPage({
    search: link.href + '&q=' + encodeURIComponent('三丽鸥') + '&route=' + store.id + '&favorites=' + store.id + '&lat=31.23&lng=121.47&store=' + store.id,
    recentCity: 'shanghai',
  });
  await dirty.waitFor(() => dirty.loaded() && dirty.groups().length === 1, '加载带个人参数导览直链');
  assert.equal(dirty.location.search, link.href, '导览直链加载后应清理个人参数');
  assert.equal(dirty.groups()[0].title, sample.canonical);
  assert.deepEqual(dirty.groups()[0].cards.slice().sort(), sample.stores.map((s) => s.id).sort());
  dirty.el('guide-share').click();
  await sleep(10);
  assert.equal(dirty.clip.text, BASE + 'index.html' + link.href);
  assert.deepEqual(queryKeys(dirty.clip.text), ['city', 'mall', 'view']);
});

test('特殊字符商场链接仅编码一次，导览落地与详情分享保持一致', async () => {
  const version = '2027-01-01-peer-encoding';
  const rawMall = '测试商场 A&B #1 50%（南座）';
  const stores = [
    makeStore('store-ts-101', 'testcity', '测试城', '  ' + rawMall + '  '),
    makeStore('store-ts-102', 'testcity', '测试城', rawMall),
  ];
  const routes = syntheticRoutes(version, 'testcity', '测试城', 'tc', stores);
  const page = createPage({ search: '?city=testcity', routes, recentCity: 'shanghai' });
  await page.waitFor(() => page.loaded(), '加载特殊字符商场城市');
  const link = page.openDetail('store-ts-101');
  assert.equal(link.hidden, false);
  assert.equal(link.text, '逛同商场 · 另 1 家');
  assert.equal(link.href, peerHref('testcity', rawMall), '特殊字符商场应只编码一次');
  assert.deepEqual(queryKeys(link.href), ['city', 'mall', 'view']);
  assert.match(link.href, /%26/, '& 应编码');
  assert.match(link.href, /%23/, '# 应编码');
  assert.match(link.href, /%25/, '% 应编码为 %25');
  assert.ok(!/%2525/.test(link.href), '不得双重编码 %');
  assert.equal(new URLSearchParams(link.href).get('mall'), rawMall);
  assert.equal(new URLSearchParams(link.href).get('city'), 'testcity');
  assert.equal(new URLSearchParams(link.href).get('view'), 'guide');

  const dest = createPage({ search: link.href, routes, recentCity: 'shanghai' });
  await dest.waitFor(() => dest.loaded() && dest.groups().length === 1, '加载特殊字符导览');
  const landingQuery = '?' + new URLSearchParams({ view: 'guide', city: 'testcity', mall: rawMall }).toString();
  assert.equal(dest.location.search, landingQuery, '导览地址栏以 URLSearchParams 规范化，仍仅编码一次');
  assert.equal(new URLSearchParams(dest.location.search).get('mall'), rawMall);
  assert.ok(!/%2520|%2525|%2526|%2523/.test(dest.location.search), '落地地址栏不得双重编码');
  assert.equal(dest.groups()[0].title, rawMall);
  assert.deepEqual(dest.groups()[0].cards.slice().sort(), ['store-ts-101', 'store-ts-102']);
  dest.el('guide-share').click();
  await sleep(10);
  assert.equal(dest.clip.text, BASE + 'index.html' + link.href, '导览分享保持规范编码');
  assert.equal(new URLSearchParams(dest.clip.text.split('?')[1]).get('mall'), rawMall);
  assert.equal(dest.openDetail('store-ts-101').href, link.href, '详情入口仍只编码一次');
  dest.el('detail-share').click();
  await sleep(10);
  assert.equal(dest.clip.text, BASE + 'index.html' + landingQuery + '#store=store-ts-101');
});
