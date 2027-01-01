import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const TRIPS_SOURCE = read('review/guide-trips.js');
const GUIDE_DATA = read('review/guide-data.js');
const GUIDE_MAP = read('review/guide-map.js');
const GUIDE_JS = read('review/guide.js');
const HTML = read('review/index.html');
const VERSION = '2027.01.01-mall-group';
const BASE = 'https://example.test/arkmap/review/';
const NATIONAL = BASE + 'web-map-data/';

const loadStore = (id) => JSON.parse(read(`data/stores/${id}.json`));
const clone = (v) => JSON.parse(JSON.stringify(v));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------- 最小 DOM（与现有 guide 测试同思路，覆盖列表、筛选、收藏/路线） ----------
function createDom(html, stageSize) {
  const stageRect = stageSize || { width: 800, height: 500 };
  const byId = {};
  const docListeners = {};
  function El(tag) {
    this.tagName = String(tag).toUpperCase();
    this.childNodes = [];
    this.parentNode = null;
    this.attrs = Object.create(null);
    this.listeners = Object.create(null);
    this.style = {};
    this._text = '';
    this.value = '';
    this.href = '';
    this.scrollTop = 0;
  }
  const proto = El.prototype;
  const def = (k, get, set) => Object.defineProperty(proto, k, { get, set, configurable: true });
  def(
    'id',
    function () {
      return this.attrs.id || '';
    },
    function (v) {
      this.attrs.id = String(v);
      byId[v] = this;
    }
  );
  def(
    'className',
    function () {
      return this.attrs.class || '';
    },
    function (v) {
      this.attrs.class = String(v);
    }
  );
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
  def(
    'textContent',
    function () { return this.childNodes.length ? this.childNodes.map((c) => c.textContent).join('') : this._text; },
    function (v) { this.childNodes.forEach((c) => { c.parentNode = null; }); this.childNodes = []; this._text = String(v); }
  );
  Object.assign(proto, {
    setAttribute(k, v) { this.attrs[k] = String(v); },
    getAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attrs, k) ? this.attrs[k] : null; },
    removeAttribute(k) { delete this.attrs[k]; },
    appendChild(c) {
      if (c.tagName === '#FRAGMENT') { c.childNodes.slice().forEach((x) => this.appendChild(x)); c.childNodes = []; return c; }
      if (c.parentNode) c.parentNode.removeChild(c);
      c.parentNode = this;
      this.childNodes.push(c);
      return c;
    },
    removeChild(c) { const i = this.childNodes.indexOf(c); if (i >= 0) { this.childNodes.splice(i, 1); c.parentNode = null; } return c; },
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
    matches(sel) { return sel.split(',').some((s) => match(this, s.trim())); },
    closest(sel) { for (let n = this; n; n = n.parentNode) if (n.matches(sel)) return n; return null; },
    querySelectorAll(sel) {
      const out = [];
      const walk = (n) => { for (const c of n.childNodes) { if (c.tagName[0] !== '#' && c.matches(sel)) out.push(c); walk(c); } };
      walk(this);
      return out;
    },
    querySelector(sel) { return this.querySelectorAll(sel)[0] || null; },
    getBoundingClientRect() {
      if (this.className.split(/\s+/).includes('am-stage')) {
        return { left: 0, top: 0, width: stageRect.width, height: stageRect.height, right: stageRect.width, bottom: stageRect.height };
      }
      return { left: 0, top: 0, width: 0, height: 0, right: 0, bottom: 0 };
    },
  });
  function match(node, sel) {
    if (!sel || node.tagName[0] === '#') return false;
    const not = /:not\(([^)]+)\)/.exec(sel);
    if (not) {
      if (match(node, not[1])) return false;
      sel = sel.replace(not[0], '');
    }
    const tag = /^[a-zA-Z]+/.exec(sel);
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
  if (html) {
    for (const m of html.matchAll(/<([a-zA-Z0-9-]+)([^>]*)>/g)) {
      const id = /\bid="([^"]+)"/.exec(m[2]);
      if (!id) continue;
      const node = new El(m[1]);
      node.id = id[1];
      if (/(^|\s)hidden(\s|=|$)/.test(m[2])) node.hidden = true;
      app.appendChild(node);
    }
  }
  doc.body.appendChild(app);
  return doc;
}

function makeStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    map,
    getItem(key) { return map.has(key) ? map.get(key) : null; },
    setItem(key, value) { map.set(key, String(value)); },
    removeItem(key) { map.delete(key); },
  };
}

function cityPackage(cityId, cityName, stores) {
  return {
    city: cityId,
    city_name: cityName,
    version: VERSION,
    generated_at: '2027-01-01T00:00:00Z',
    updated_at: '2026-12-31T06:00:00Z',
    store_count: stores.length,
    observation_count: 0,
    stores,
    observations: [],
  };
}

async function loadGuide({ cityId, cityName, stores, search, expectedCards, withMap = false, stageSize, bounds }) {
  const doc = createDom(HTML, stageSize);
  const storage = makeStorage();
  const data = {
    'index.json': {
      version: VERSION,
      cities: [{ id: cityId, name: cityName, prefix: cityId.slice(0, 2), bounds: bounds || [110, 20, 125, 35], target: 20, count: stores.length }],
    },
    [`cities/${cityId}.json`]: cityPackage(cityId, cityName, stores),
  };
  const query = search || '?city=' + cityId;
  const location = { pathname: '/arkmap/review/index.html', search: query, hash: '', origin: 'https://example.test', href: BASE + 'index.html' + query, replace() {} };
  const setUrl = (u) => {
    const n = new URL(u, BASE + location.search);
    Object.assign(location, { pathname: n.pathname, search: n.search, hash: n.hash, href: n.href });
  };
  const history = { pushState: (s, t, u) => setUrl(u), replaceState: (s, t, u) => setUrl(u), scrollRestoration: 'auto' };
  const winListeners = {};
  const window = {
    document: doc,
    localStorage: storage,
    ARKMAP_GUIDE_TIMEOUT_MS: 1000,
    ARKMAP_GUIDE_OPTIONAL_GRACE_MS: 15,
    scrollTo() {},
    prompt() {},
    _listeners: winListeners,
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
  for (const src of withMap ? [GUIDE_DATA, GUIDE_MAP, GUIDE_JS] : [GUIDE_DATA, GUIDE_JS]) new Function(...deps, src)(...values);
  const cards = () => doc.getElementById('store-list').querySelectorAll('.store-card').length;
  const want = expectedCards === undefined ? stores.length : expectedCards;
  for (let i = 0; i < 400 && cards() !== want; i += 1) await sleep(5);
  assert.equal(cards(), want, '门店列表应加载完成');
  const el = (id) => doc.getElementById(id);
  const change = (id, value) => { const n = el(id); n.value = value; n.dispatchEvent({ type: 'change', target: n }); };
  const mapRoot = doc.getElementById('map-canvas');
  return {
    doc, window, el, change, location, history, storage, mapRoot,
    marks: () => (mapRoot ? mapRoot.querySelectorAll('.am-mark') : []),
    pop: () => (mapRoot ? mapRoot.querySelector('.am-pop') : null),
  };
}

function enableGuide(doc) {
  const toggle = doc.getElementById('guide-toggle');
  assert.ok(toggle && !toggle.hidden, '导览切换按钮应显示');
  toggle.click();
}

function guideGroups(doc) {
  return doc.getElementById('store-list').querySelectorAll('.guide-group').map((sec) => {
    const head = sec.querySelector('.guide-mall-title');
    const spans = head.querySelectorAll('span');
    return {
      title: spans[0].textContent,
      count: spans[1].textContent,
      floors: sec.querySelectorAll('.guide-floor-title').map((n) => n.textContent),
      cards: sec.querySelectorAll('.store-card').map((n) => n.getAttribute('data-id')),
    };
  });
}

function guideCard(doc, id) {
  const card = doc.getElementById('store-list').querySelectorAll('.store-card').find((n) => n.getAttribute('data-id') === id);
  assert.ok(card, '缺少门店卡片 ' + id);
  return {
    name: card.querySelector('.store-name').textContent,
    loc: card.querySelector('.store-loc').textContent,
    addr: card.querySelector('.store-addr').textContent,
  };
}

function mallOptions(page) {
  return page.el('f-mall').querySelectorAll('option').map((o) => ({ text: o.textContent, value: o.value }));
}

function loadTrips({ cityId, stores, favorites = [], route = [] }) {
  const doc = createDom();
  const root = doc.createElement('div');
  root.className = 'trips-root';
  doc.body.appendChild(root);
  const location = { origin: 'https://example.test', pathname: '/arkmap/review/', search: '', hash: '', href: 'https://example.test/arkmap/review/' };
  const history = { replaceState() {} };
  const storage = makeStorage(
    favorites.length || route.length
      ? { 'arkmap.trips.v1': JSON.stringify({ version: 1, cities: { [cityId]: { favorites, route } } }) }
      : {}
  );
  const window = { localStorage: storage, location, history, navigator: {}, document: doc };
  const deps = ['window', 'document', 'localStorage', 'navigator', 'location', 'history', 'URLSearchParams', 'setTimeout', 'clearTimeout'];
  const values = [window, doc, storage, window.navigator, location, history, URLSearchParams, setTimeout, clearTimeout];
  new Function(...deps, GUIDE_DATA)(...values);
  new Function(...deps, TRIPS_SOURCE)(...values);
  const instance = window.ArkTrips.mount({ root });
  instance.update(cityId, stores);
  return { instance, root, doc, storage };
}

function tripGroups(root) {
  return root.querySelectorAll('.trips-group').map((sec) => {
    const head = sec.querySelector('.trips-group-title');
    const spans = head.querySelectorAll('span');
    return {
      title: spans[0].textContent,
      count: spans[1].textContent,
      floors: sec.querySelectorAll('.trips-floor-title').map((n) => n.textContent),
      rows: sec.querySelectorAll('.trips-row').map((row) => ({
        id: row.getAttribute('data-store-id'),
        name: row.querySelector('.trips-row-name').textContent,
        loc: row.querySelector('.trips-row-loc').textContent,
      })),
    };
  });
}

function routeOrderedIds(root) {
  const list = root.querySelector('.trips-list-route');
  assert.ok(list, '路线视图应包含手工顺序列表');
  return list.querySelectorAll('.trips-row').map((r) => r.getAttribute('data-store-id'));
}

function routeSummary(root) {
  return root.querySelectorAll('.trips-summary-group').map((block) => ({
    mall: block.querySelector('.trips-summary-mall').textContent,
    floors: block.querySelectorAll('li').map((li) => ({
      floor: li.querySelector('.trips-floor-title').textContent,
      names: li.querySelectorAll('span')[1].textContent,
    })),
  }));
}

const WUHAN_IDS = ['store-wh-005', 'store-wh-006', 'store-wh-007'];
const SHENZHEN_IDS = ['store-sz-002', 'store-sz-007', 'store-sz-012'];
const CHANGSHA_IFS_IDS = ['store-cs-002', 'store-cs-004'];
const CHANGSHA_STREET_IDS = ['store-cs-001', 'store-cs-003'];

test('真实样本基线：原始商场名、楼层、地址保持不变且仅精确白名单可分组', async () => {
  const raw = Object.fromEntries([...WUHAN_IDS, ...SHENZHEN_IDS, ...CHANGSHA_IFS_IDS, ...CHANGSHA_STREET_IDS].map((id) => [id, loadStore(id)]));
  assert.equal(raw['store-wh-005'].mall, '武汉X118（潮流盒子）');
  assert.equal(raw['store-wh-006'].mall, '潮流盒子武汉X118');
  assert.equal(raw['store-wh-007'].mall, '潮流盒子武汉X118');
  assert.equal(raw['store-sz-002'].mall, '大中华国际交易广场');
  assert.equal(raw['store-sz-007'].mall, 'BitCity次元小镇（大中华国际交易广场）');
  assert.equal(raw['store-sz-012'].mall, '大中华国际交易广场 BitCity 次元小镇');
  assert.equal(raw['store-cs-002'].mall, '长沙IFS（国金中心）');
  assert.equal(raw['store-cs-004'].mall, '长沙IFS国金中心');
  assert.equal(raw['store-cs-001'].mall, '国金街');
  assert.equal(raw['store-cs-003'].mall, '国金街');

  const stores = WUHAN_IDS.map((id) => loadStore(id));
  const before = clone(stores);
  await loadGuide({ cityId: 'wuhan', cityName: '武汉', stores });
  assert.deepEqual(stores, before, '导览不得改写原始门店数据');
  const trips = loadTrips({ cityId: 'wuhan', stores, favorites: WUHAN_IDS, route: WUHAN_IDS });
  assert.deepEqual(stores, before, '路线分组不得改写原始门店数据');
  const saved = JSON.parse(trips.storage.map.get('arkmap.trips.v1'));
  assert.deepEqual(saved.cities.wuhan, { favorites: WUHAN_IDS, route: WUHAN_IDS }, '本机存储仍只保存门店 ID');
});

test('真实样本导览：武汉 wh-005/006/007 统一分组且楼层顺序正确，卡片保留原位置', async () => {
  const stores = WUHAN_IDS.map((id) => loadStore(id));
  const page = await loadGuide({ cityId: 'wuhan', cityName: '武汉', stores });
  enableGuide(page.doc);
  const groups = guideGroups(page.doc);
  assert.equal(groups.length, 1, '同楼三种名称应合并为一个导览分组');
  assert.equal(groups[0].title, '武汉X118（潮流盒子）');
  assert.equal(groups[0].count, '3 家');
  assert.deepEqual(groups[0].floors, ['1F（L103）', '1F（L105）', '3楼']);
  assert.deepEqual(groups[0].cards, ['store-wh-007', 'store-wh-005', 'store-wh-006']);
  assert.ok(guideCard(page.doc, 'store-wh-005').loc.includes('武汉X118（潮流盒子）'));
  assert.ok(guideCard(page.doc, 'store-wh-006').loc.includes('潮流盒子武汉X118'), '卡片保留原始商场名');
  assert.equal(guideCard(page.doc, 'store-wh-006').addr, stores[1].address, '卡片保留原始地址');
});

test('真实样本导览：深圳大中华统一分组，卡片保留 BitCity 细分名与地址', async () => {
  const stores = SHENZHEN_IDS.map((id) => loadStore(id));
  const page = await loadGuide({ cityId: 'shenzhen', cityName: '深圳', stores });
  enableGuide(page.doc);
  const groups = guideGroups(page.doc);
  assert.equal(groups.length, 1, '大中华国际交易广场三种名称应合并');
  assert.equal(groups[0].title, '大中华国际交易广场');
  assert.equal(groups[0].count, '3 家');
  assert.deepEqual(groups[0].floors, ['负一楼', 'GF', 'GF（120号商铺）']);
  assert.deepEqual(groups[0].cards, ['store-sz-007', 'store-sz-002', 'store-sz-012']);
  const bitcity = guideCard(page.doc, 'store-sz-007');
  assert.equal(bitcity.name, '阅文好物（深圳BitCity次元小镇店）');
  assert.ok(bitcity.loc.includes('BitCity次元小镇（大中华国际交易广场）'), '卡片保留 BitCity 细分名');
  const wan = guideCard(page.doc, 'store-sz-012');
  assert.ok(wan.loc.includes('大中华国际交易广场 BitCity 次元小镇'));
  assert.equal(wan.addr, stores[2].address);
});

test('真实样本导览：长沙 IFS 统一分组且不与国金街混，楼层顺序正确', async () => {
  const stores = [...CHANGSHA_STREET_IDS, ...CHANGSHA_IFS_IDS].map((id) => loadStore(id));
  const page = await loadGuide({ cityId: 'changsha', cityName: '长沙', stores });
  enableGuide(page.doc);
  const groups = guideGroups(page.doc);
  assert.equal(groups.length, 2, '国金街与长沙IFS必须保持两个独立分组');
  assert.deepEqual(groups.map((g) => g.title), ['国金街', '长沙IFS（国金中心）']);
  const street = groups.find((g) => g.title === '国金街');
  const ifs = groups.find((g) => g.title === '长沙IFS（国金中心）');
  assert.equal(street.count, '2 家');
  assert.deepEqual(street.cards.slice().sort(), [...CHANGSHA_STREET_IDS].sort());
  assert.equal(ifs.count, '2 家');
  assert.deepEqual(ifs.cards, ['store-cs-004', 'store-cs-002'], 'LG1 楼层按原文稳定排序');
  assert.deepEqual(ifs.floors, ['LG1（LG153）', 'LG1（LG154）']);
});

test('真实样本导览：保护上海不同座与杭州 in77 各区不被合并', async () => {
  const shStores = ['store-sh-021', 'store-sh-025'].map(loadStore);
  const sh = await loadGuide({ cityId: 'shanghai', cityName: '上海', stores: shStores });
  enableGuide(sh.doc);
  const shGroups = guideGroups(sh.doc);
  assert.equal(shGroups.length, 2, '静安大悦城北座/南座不得合并');
  assert.deepEqual(shGroups.map((g) => g.title).sort(), ['静安大悦城（北座）', '静安大悦城（南座）'].sort());
  assert.deepEqual(shGroups.find((g) => g.title === '静安大悦城（北座）').cards, ['store-sh-021']);
  assert.deepEqual(shGroups.find((g) => g.title === '静安大悦城（南座）').cards, ['store-sh-025']);

  const hzStores = ['store-hz-006', 'store-hz-008'].map(loadStore);
  const hz = await loadGuide({ cityId: 'hangzhou', cityName: '杭州', stores: hzStores });
  enableGuide(hz.doc);
  const hzGroups = guideGroups(hz.doc);
  assert.equal(hzGroups.length, 2, '湖滨银泰in77 B区/C1区不得合并');
  assert.deepEqual(hzGroups.map((g) => g.title).sort(), ['湖滨银泰in77 B区', '湖滨银泰in77 C1区'].sort());
  assert.deepEqual(hzGroups.find((g) => g.title === '湖滨银泰in77 B区').cards, ['store-hz-006']);
  assert.deepEqual(hzGroups.find((g) => g.title === '湖滨银泰in77 C1区').cards, ['store-hz-008']);
});

test('真实样本城市限定：白名单只在对应城市生效，跨城不合并', () => {
  const wuhanStores = WUHAN_IDS.map(loadStore);
  const wrongCity = loadTrips({ cityId: 'shanghai', stores: wuhanStores, favorites: WUHAN_IDS, route: WUHAN_IDS });
  wrongCity.instance.open('favorites');
  assert.equal(tripGroups(wrongCity.root).length, 2, '武汉白名单不应作用于其他城市');
  const csStores = [...CHANGSHA_STREET_IDS, ...CHANGSHA_IFS_IDS].map(loadStore);
  const wrongCs = loadTrips({ cityId: 'hangzhou', stores: csStores, favorites: [...CHANGSHA_STREET_IDS, ...CHANGSHA_IFS_IDS], route: CHANGSHA_IFS_IDS });
  wrongCs.instance.open('favorites');
  assert.equal(tripGroups(wrongCs.root).length, 3, '长沙白名单不应作用于其他城市');
});

test('真实样本本城筛选：下拉显示统一分组，选择与旧名称 URL 均命中同组', async () => {
  const wuhanStores = WUHAN_IDS.map(loadStore);
  const wuhan = await loadGuide({ cityId: 'wuhan', cityName: '武汉', stores: wuhanStores });
  assert.deepEqual(mallOptions(wuhan).map((o) => o.value).filter(Boolean), ['武汉X118（潮流盒子）']);
  wuhan.change('f-mall', '武汉X118（潮流盒子）');
  assert.equal(wuhan.el('result-count').textContent, '3 / 3 家');
  const wuhanOld = await loadGuide({
    cityId: 'wuhan', cityName: '武汉', stores: wuhanStores,
    search: '?city=wuhan&mall=' + encodeURIComponent('潮流盒子武汉X118'),
    expectedCards: 3,
  });
  assert.equal(wuhanOld.el('f-mall').value, '武汉X118（潮流盒子）');
  assert.equal(wuhanOld.el('result-count').textContent, '3 / 3 家');

  const szStores = SHENZHEN_IDS.map(loadStore);
  const sz = await loadGuide({ cityId: 'shenzhen', cityName: '深圳', stores: szStores });
  assert.deepEqual(mallOptions(sz).map((o) => o.value).filter(Boolean), ['大中华国际交易广场']);
  for (const oldName of ['BitCity次元小镇（大中华国际交易广场）', '大中华国际交易广场 BitCity 次元小镇']) {
    const old = await loadGuide({
      cityId: 'shenzhen', cityName: '深圳', stores: szStores,
      search: '?city=shenzhen&mall=' + encodeURIComponent(oldName),
      expectedCards: 3,
    });
    assert.equal(old.el('f-mall').value, '大中华国际交易广场', oldName + ' 应兼容映射到统一分组');
    assert.equal(old.el('result-count').textContent, '3 / 3 家', oldName);
  }

  const csStores = [...CHANGSHA_STREET_IDS, ...CHANGSHA_IFS_IDS].map(loadStore);
  const cs = await loadGuide({ cityId: 'changsha', cityName: '长沙', stores: csStores });
  assert.deepEqual(
    mallOptions(cs).map((o) => o.value).filter(Boolean).sort(),
    ['国金街', '长沙IFS（国金中心）'].sort()
  );
  const csOld = await loadGuide({
    cityId: 'changsha', cityName: '长沙', stores: csStores,
    search: '?city=changsha&mall=' + encodeURIComponent('长沙IFS国金中心'),
    expectedCards: 2,
  });
  assert.equal(csOld.el('f-mall').value, '长沙IFS（国金中心）');
  assert.deepEqual(
    csOld.doc.getElementById('store-list').querySelectorAll('.store-card').map((c) => c.getAttribute('data-id')).sort(),
    [...CHANGSHA_IFS_IDS].sort()
  );
  cs.change('f-mall', '国金街');
  assert.equal(cs.el('result-count').textContent, '2 / 4 家');
  assert.deepEqual(
    cs.doc.getElementById('store-list').querySelectorAll('.store-card').map((c) => c.getAttribute('data-id')).sort(),
    [...CHANGSHA_STREET_IDS].sort()
  );
});

test('真实样本旧名称 URL：popstate 回退到旧商场名仍筛选并同步下拉', async () => {
  const stores = WUHAN_IDS.map(loadStore);
  const page = await loadGuide({ cityId: 'wuhan', cityName: '武汉', stores });
  page.history.pushState(null, '', './index.html?city=wuhan&mall=' + encodeURIComponent('潮流盒子武汉X118'));
  for (const fn of page.window._listeners.popstate || []) fn({ type: 'popstate' });
  assert.equal(page.el('f-mall').value, '武汉X118（潮流盒子）');
  assert.equal(page.el('result-count').textContent, '3 / 3 家');
  page.history.pushState(null, '', './index.html?city=wuhan');
  for (const fn of page.window._listeners.popstate || []) fn({ type: 'popstate' });
  assert.equal(page.el('f-mall').value, '');
  assert.equal(page.el('result-count').textContent, '共 3 家门店');
});

test('真实样本收藏与路线：武汉统一分组、楼层排序与手工路线顺序均保持', () => {
  const stores = WUHAN_IDS.map(loadStore);
  const route = ['store-wh-006', 'store-wh-005', 'store-wh-007'];
  const trips = loadTrips({ cityId: 'wuhan', stores, favorites: ['store-wh-005', 'store-wh-006', 'store-wh-007'], route });
  trips.instance.open('favorites');
  const favGroups = tripGroups(trips.root);
  assert.equal(favGroups.length, 1);
  assert.equal(favGroups[0].title, '武汉X118（潮流盒子）');
  assert.equal(favGroups[0].count, '3 家');
  assert.deepEqual(favGroups[0].floors, ['1F（L103）', '1F（L105）', '3楼']);
  assert.ok(favGroups[0].rows.find((r) => r.id === 'store-wh-006').loc.includes('潮流盒子武汉X118'));
  trips.instance.open('route');
  assert.deepEqual(routeOrderedIds(trips.root), route, '路线手工顺序不得改变');
  const summary = routeSummary(trips.root);
  assert.equal(summary.length, 1);
  assert.equal(summary[0].mall, '武汉X118（潮流盒子）（3 站）');
  assert.deepEqual(summary[0].floors, [
    { floor: '1F（L103）', names: '3. 三月兽潮流盒子武汉X118店' },
    { floor: '1F（L105）', names: '2. 三丽鸥 武汉X118店' },
    { floor: '3楼', names: '1. 阅文好物（武汉潮流盒子X118店）' },
  ]);
  assert.deepEqual(JSON.parse(trips.storage.map.get('arkmap.trips.v1')).cities.wuhan.route, route);
});

test('真实样本收藏与路线：深圳大中华统一分组且保留 BitCity 细分位置', () => {
  const stores = SHENZHEN_IDS.map(loadStore);
  const route = ['store-sz-012', 'store-sz-007', 'store-sz-002'];
  const trips = loadTrips({ cityId: 'shenzhen', stores, favorites: ['store-sz-002', 'store-sz-007', 'store-sz-012'], route });
  trips.instance.open('favorites');
  const favGroups = tripGroups(trips.root);
  assert.equal(favGroups.length, 1);
  assert.equal(favGroups[0].title, '大中华国际交易广场');
  assert.deepEqual(favGroups[0].floors, ['负一楼', 'GF', 'GF（120号商铺）']);
  assert.ok(favGroups[0].rows.find((r) => r.id === 'store-sz-007').loc.includes('BitCity次元小镇（大中华国际交易广场）'));
  trips.instance.open('route');
  assert.deepEqual(routeOrderedIds(trips.root), route);
  const summary = routeSummary(trips.root);
  assert.equal(summary.length, 1);
  assert.equal(summary[0].mall, '大中华国际交易广场（3 站）');
  assert.deepEqual(summary[0].floors, [
    { floor: '负一楼', names: '2. 阅文好物（深圳BitCity次元小镇店）' },
    { floor: 'GF', names: '3. 三月兽深圳大中华店' },
    { floor: 'GF（120号商铺）', names: '1. 万代卡牌官方游戏中心·深圳店' },
  ]);
});

test('真实样本收藏与路线：长沙 IFS 与国金街分组不混，手工顺序保持', () => {
  const stores = [...CHANGSHA_STREET_IDS, ...CHANGSHA_IFS_IDS].map(loadStore);
  const route = ['store-cs-001', 'store-cs-002', 'store-cs-003', 'store-cs-004'];
  const trips = loadTrips({ cityId: 'changsha', stores, favorites: route, route });
  trips.instance.open('favorites');
  const favGroups = tripGroups(trips.root);
  assert.equal(favGroups.length, 2);
  const street = favGroups.find((g) => g.title === '国金街');
  const ifs = favGroups.find((g) => g.title === '长沙IFS（国金中心）');
  assert.ok(street && ifs, '应保留国金街与长沙IFS两个分组');
  assert.deepEqual(street.rows.map((r) => r.id).sort(), [...CHANGSHA_STREET_IDS].sort());
  assert.deepEqual(ifs.rows.map((r) => r.id).sort(), [...CHANGSHA_IFS_IDS].sort());
  trips.instance.open('route');
  assert.deepEqual(routeOrderedIds(trips.root), route);
  const summary = routeSummary(trips.root);
  assert.equal(summary.length, 2);
  const sumStreet = summary.find((g) => g.mall.startsWith('国金街'));
  const sumIfs = summary.find((g) => g.mall.startsWith('长沙IFS（国金中心）'));
  assert.ok(sumStreet && sumIfs, '路线摘要应按统一分组分开');
  assert.equal(sumStreet.mall, '国金街（2 站）');
  assert.equal(sumIfs.mall, '长沙IFS（国金中心）（2 站）');
  assert.deepEqual(sumIfs.floors, [
    { floor: 'LG1（LG153）', names: '4. 三丽鸥 长沙IFS店' },
    { floor: 'LG1（LG154）', names: '2. THE GUNDAM BASE 高达基地（长沙IFS店）' },
  ]);
});

test('真实样本收藏与路线：保护上海不同座、杭州 in77 各区不被合并', () => {
  const shStores = ['store-sh-021', 'store-sh-025'].map(loadStore);
  const sh = loadTrips({ cityId: 'shanghai', stores: shStores, favorites: ['store-sh-021', 'store-sh-025'], route: ['store-sh-025', 'store-sh-021'] });
  sh.instance.open('favorites');
  const shGroups = tripGroups(sh.root);
  assert.equal(shGroups.length, 2, '静安大悦城北座/南座不得合并');
  assert.deepEqual(shGroups.map((g) => g.title).sort(), ['静安大悦城（北座）', '静安大悦城（南座）'].sort());
  sh.instance.open('route');
  assert.deepEqual(routeOrderedIds(sh.root), ['store-sh-025', 'store-sh-021']);
  assert.equal(routeSummary(sh.root).length, 2);

  const hzStores = ['store-hz-006', 'store-hz-008'].map(loadStore);
  const hz = loadTrips({ cityId: 'hangzhou', stores: hzStores, favorites: ['store-hz-006', 'store-hz-008'], route: ['store-hz-008', 'store-hz-006'] });
  hz.instance.open('favorites');
  const hzGroups = tripGroups(hz.root);
  assert.equal(hzGroups.length, 2, '湖滨银泰in77 B区/C1区不得合并');
  assert.deepEqual(hzGroups.map((g) => g.title).sort(), ['湖滨银泰in77 B区', '湖滨银泰in77 C1区'].sort());
  hz.instance.open('route');
  assert.deepEqual(routeOrderedIds(hz.root), ['store-hz-008', 'store-hz-006']);
  assert.equal(routeSummary(hz.root).length, 2);
});


function openClusterPop(page, count) {
  const mark = page.marks().find((m) => m.getAttribute('data-count') === String(count));
  assert.ok(mark, `应存在 ${count} 家门店的聚合点`);
  mark.dispatchEvent({ type: 'click' });
  const pop = page.pop();
  assert.ok(pop, '应渲染地图弹层');
  assert.equal(pop.hidden, false, '点击聚合点后弹层应可见');
  return pop;
}

test('真实样本地图弹层标题：武汉/深圳/长沙统一为商场名，弹层保留原店名与楼层', async () => {
  const wuhanStores = WUHAN_IDS.map(loadStore);
  const wuhan = await loadGuide({ cityId: 'wuhan', cityName: '武汉', stores: wuhanStores, withMap: true });
  assert.equal(wuhan.marks().length, 1, '武汉三店同坐标应聚合为一个点');
  assert.equal(wuhan.marks()[0].getAttribute('data-count'), '3');
  const wuhanPop = openClusterPop(wuhan, 3);
  assert.equal(wuhanPop.querySelector('.am-pop-title').textContent, '武汉X118（潮流盒子） · 共 3 家');
  assert.equal(wuhanPop.getAttribute('aria-label'), '武汉X118（潮流盒子） · 共 3 家');
  assert.deepEqual(
    wuhanPop.querySelectorAll('.am-pop-item').map((it) => it.getAttribute('data-store-id')).sort(),
    [...WUHAN_IDS].sort()
  );
  assert.deepEqual(
    wuhanPop.querySelectorAll('.am-pop-item').map((it) => it.querySelector('.am-pop-name').textContent).sort(),
    ['三丽鸥 武汉X118店', '三月兽潮流盒子武汉X118店', '阅文好物'].sort(),
    '弹层条目仍显示原门店名'
  );
  assert.deepEqual(
    wuhanPop.querySelectorAll('.am-pop-floor').map((n) => n.textContent).sort(),
    ['1F（L103）', '1F（L105）', '3楼'].sort()
  );

  const szStores = SHENZHEN_IDS.map(loadStore);
  const sz = await loadGuide({ cityId: 'shenzhen', cityName: '深圳', stores: szStores, withMap: true });
  assert.equal(sz.marks().length, 1, '深圳大中华三店应聚合成一个点');
  assert.equal(sz.marks()[0].getAttribute('data-count'), '3');
  const szPop = openClusterPop(sz, 3);
  assert.equal(szPop.querySelector('.am-pop-title').textContent, '大中华国际交易广场 · 共 3 家');
  assert.deepEqual(
    szPop.querySelectorAll('.am-pop-item').map((it) => it.getAttribute('data-store-id')).sort(),
    [...SHENZHEN_IDS].sort()
  );
  assert.deepEqual(
    szPop.querySelectorAll('.am-pop-floor').map((n) => n.textContent).sort(),
    ['GF', 'GF（120号商铺）', '负一楼'].sort()
  );
  // 导览卡片仍保留 BitCity 细分商场名。
  enableGuide(sz.doc);
  assert.ok(guideCard(sz.doc, 'store-sz-007').loc.includes('BitCity次元小镇（大中华国际交易广场）'));

  const csStores = [...CHANGSHA_STREET_IDS, ...CHANGSHA_IFS_IDS].map(loadStore);
  const cs = await loadGuide({ cityId: 'changsha', cityName: '长沙', stores: csStores, withMap: true });
  const csMarks = cs.marks();
  assert.equal(csMarks.length, 2, '国金街与长沙IFS应保持两个聚合点');
  const ifsMark = csMarks.find((m) => m.getAttribute('data-count') === '2' && m.getAttribute('data-cluster-id') === 'c0');
  assert.ok(ifsMark, '应存在两店的 IFS 聚合点');
  // 按位置区分两个二店聚合点：依次打开并断言标题，确保 IFS 与国金街不混。
  const titles = csMarks
    .filter((m) => m.getAttribute('data-count') === '2')
    .map((m) => {
      m.dispatchEvent({ type: 'click' });
      return cs.pop().querySelector('.am-pop-title').textContent;
    })
    .sort();
  assert.deepEqual(titles, ['国金街 · 共 2 家', '长沙IFS（国金中心） · 共 2 家'].sort());
});

test('真实样本旧名称链接地图：旧商场名 URL 以地图视图加载后弹层仍显示统一标题', async () => {
  const wuhanStores = WUHAN_IDS.map(loadStore);
  const wuhan = await loadGuide({
    cityId: 'wuhan', cityName: '武汉', stores: wuhanStores,
    search: '?city=wuhan&mall=' + encodeURIComponent('潮流盒子武汉X118') + '&view=map',
    withMap: true,
  });
  assert.equal(wuhan.el('f-mall').value, '武汉X118（潮流盒子）');
  const wuhanPop = openClusterPop(wuhan, 3);
  assert.equal(wuhanPop.querySelector('.am-pop-title').textContent, '武汉X118（潮流盒子） · 共 3 家');
  enableGuide(wuhan.doc);
  assert.equal(guideGroups(wuhan.doc)[0].title, '武汉X118（潮流盒子）');

  const szStores = SHENZHEN_IDS.map(loadStore);
  for (const oldName of ['BitCity次元小镇（大中华国际交易广场）', '大中华国际交易广场 BitCity 次元小镇']) {
    const sz = await loadGuide({
      cityId: 'shenzhen', cityName: '深圳', stores: szStores,
      search: '?city=shenzhen&mall=' + encodeURIComponent(oldName) + '&view=map',
      withMap: true,
    });
    assert.equal(sz.el('f-mall').value, '大中华国际交易广场', oldName);
    const szPop = openClusterPop(sz, 3);
    assert.equal(szPop.querySelector('.am-pop-title').textContent, '大中华国际交易广场 · 共 3 家', oldName);
  }

  const csStores = [...CHANGSHA_STREET_IDS, ...CHANGSHA_IFS_IDS].map(loadStore);
  const cs = await loadGuide({
    cityId: 'changsha', cityName: '长沙', stores: csStores,
    search: '?city=changsha&mall=' + encodeURIComponent('长沙IFS国金中心') + '&view=map',
    expectedCards: 2,
    withMap: true,
  });
  assert.equal(cs.el('f-mall').value, '长沙IFS（国金中心）');
  assert.equal(cs.marks().length, 1, '旧名筛选后仅剩 IFS 两店聚合点');
  const csPop = openClusterPop(cs, 2);
  assert.equal(csPop.querySelector('.am-pop-title').textContent, '长沙IFS（国金中心） · 共 2 家');
  enableGuide(cs.doc);
  const csGroups = guideGroups(cs.doc);
  assert.equal(csGroups.length, 1);
  assert.equal(csGroups[0].title, '长沙IFS（国金中心）');
  assert.deepEqual(csGroups[0].cards.slice().sort(), [...CHANGSHA_IFS_IDS].sort());
});

// ---------- 新增 5 组（逐店核对地址后的精确白名单） ----------
const SZ_YFC_IDS = ['store-sz-001', 'store-sz-004', 'store-sz-008', 'store-sz-011'];
const BJ_XF_IDS = ['store-bj-003', 'store-bj-017'];
const BJ_HJ_IDS = ['store-bj-005', 'store-bj-010', 'store-bj-011'];
const SH_LZM_IDS = ['store-sh-066', 'store-sh-070'];
const SU_XYH_IDS = ['store-su-001', 'store-su-002', 'store-su-003'];

test('新增5组基线：地址一致且原始商场名保持不变', () => {
  const raw = {};
  for (const id of [...SZ_YFC_IDS, ...BJ_XF_IDS, ...BJ_HJ_IDS, ...SH_LZM_IDS, ...SU_XYH_IDS]) raw[id] = loadStore(id);
  const byAddr = (ids, fragment) => ids.every((id) => raw[id].address.includes(fragment));
  assert.ok(byAddr(SZ_YFC_IDS, '新湖路99号'));
  assert.ok(byAddr(BJ_XF_IDS, '王府井大街301号'));
  assert.ok(byAddr(BJ_HJ_IDS, '欣宁街15号'));
  assert.ok(byAddr(SH_LZM_IDS, '长宁路1018号'));
  assert.ok(SU_XYH_IDS.every((id) => raw[id].mall.includes('星悦汇')));
  assert.deepEqual(
    SZ_YFC_IDS.map((id) => raw[id].mall),
    ['深圳前海壹方城', '深圳壹方城', '前海壹方城', '深圳前海壹方城']
  );
  assert.deepEqual(BJ_XF_IDS.map((id) => raw[id].mall), ['王府井喜悦', '王府井喜悦购物中心']);
  assert.deepEqual(BJ_HJ_IDS.map((id) => raw[id].mall), ['北京荟聚购物中心', '北京荟聚购物中心', '北京荟聚中心']);
  assert.deepEqual(
    SH_LZM_IDS.map((id) => raw[id].mall),
    ['上海龙之梦购物中心（龙之梦城市生活中心）', '龙之梦城市生活中心（上海龙之梦购物中心）']
  );
  assert.deepEqual(SU_XYH_IDS.map((id) => raw[id].mall), ['苏州中心星悦汇', '星悦汇', '星悦汇购物中心']);

  const stores = SZ_YFC_IDS.map(loadStore);
  const before = clone(stores);
  const trips = loadTrips({ cityId: 'shenzhen', stores, favorites: SZ_YFC_IDS, route: SZ_YFC_IDS });
  assert.deepEqual(stores, before, '路线分组不得改写原始门店数据');
  assert.deepEqual(JSON.parse(trips.storage.map.get('arkmap.trips.v1')).cities.shenzhen.route, SZ_YFC_IDS);
});

test('新增5组导览：各城市内同商场统一分组，卡片保留原商场名、地址与原始顺序', async () => {
  const cases = [
    {
      cityId: 'shenzhen', cityName: '深圳', ids: SZ_YFC_IDS, title: '深圳前海壹方城',
      floors: ['B2'],
    },
    {
      cityId: 'beijing', cityName: '北京', ids: BJ_XF_IDS, title: '王府井喜悦购物中心',
      floors: ['B2F', 'B2（P50/51）'],
    },
    {
      cityId: 'beijing', cityName: '北京', ids: BJ_HJ_IDS, title: '北京荟聚购物中心',
      floors: ['2F'],
    },
    {
      cityId: 'shanghai', cityName: '上海', ids: SH_LZM_IDS, title: '上海龙之梦购物中心（龙之梦城市生活中心）',
      floors: ['3F（三楼红中庭）', '4F（红中庭 4006-4012 铺位）'],
    },
    {
      cityId: 'suzhou', cityName: '苏州', ids: SU_XYH_IDS, title: '苏州中心星悦汇',
      floors: ['1F（L124-125）', '1F'],
    },
  ];
  for (const c of cases) {
    const stores = c.ids.map(loadStore);
    const page = await loadGuide({ cityId: c.cityId, cityName: c.cityName, stores });
    enableGuide(page.doc);
    const groups = guideGroups(page.doc);
    assert.equal(groups.length, 1, `${c.cityName} ${c.title} 应合并为 1 个导览分组`);
    assert.equal(groups[0].title, c.title);
    assert.equal(groups[0].count, `${c.ids.length} 家`);
    assert.deepEqual(groups[0].cards.slice().sort(), [...c.ids].sort());
    assert.deepEqual(groups[0].floors.slice().sort(), c.floors.slice().sort());
    // 同一门店 ID 集合、原文卡片、地址与排序不丢不重。
    const allCards = page.doc.getElementById('store-list').querySelectorAll('.store-card');
    assert.equal(allCards.length, c.ids.length, `${c.cityName} ${c.title} 卡片数量不得变化`);
    assert.deepEqual(
      allCards.map((n) => n.getAttribute('data-id')).sort(),
      [...c.ids].sort(),
      `${c.cityName} ${c.title} 门店 ID 集合不得变化`
    );
    for (let i = 0; i < c.ids.length; i += 1) {
      const card = guideCard(page.doc, c.ids[i]);
      assert.equal(card.addr, stores[i].address, `${c.ids[i]} 地址应保持原样`);
      assert.ok(card.loc.includes(stores[i].mall), `${c.ids[i]} 卡片位置应保留原始商场名`);
      assert.ok(card.loc.includes(stores[i].floor), `${c.ids[i]} 卡片应保留原始楼层原文`);
    }
  }
});

test('新增5组旧名称筛选：下拉显示统一分组，旧商场名 URL 命中同组且不影响其他店', async () => {
  const cases = [
    {
      cityId: 'shenzhen', cityName: '深圳', ids: SZ_YFC_IDS, title: '深圳前海壹方城',
      oldNames: ['深圳前海壹方城', '深圳壹方城', '前海壹方城'],
      others: ['store-sz-002', 'store-sz-005', 'store-sz-006'],
    },
    {
      cityId: 'beijing', cityName: '北京', ids: BJ_XF_IDS, title: '王府井喜悦购物中心',
      oldNames: ['王府井喜悦', '王府井喜悦购物中心'],
      others: ['store-bj-001', 'store-bj-002'],
    },
    {
      cityId: 'beijing', cityName: '北京', ids: BJ_HJ_IDS, title: '北京荟聚购物中心',
      oldNames: ['北京荟聚购物中心', '北京荟聚中心'],
      others: ['store-bj-001', 'store-bj-012'],
    },
    {
      cityId: 'shanghai', cityName: '上海', ids: SH_LZM_IDS, title: '上海龙之梦购物中心（龙之梦城市生活中心）',
      oldNames: ['上海龙之梦购物中心（龙之梦城市生活中心）', '龙之梦城市生活中心（上海龙之梦购物中心）'],
      others: ['store-sh-021', 'store-sh-025', 'store-sh-042', 'store-sh-044'],
    },
    {
      cityId: 'suzhou', cityName: '苏州', ids: SU_XYH_IDS, title: '苏州中心星悦汇',
      oldNames: ['苏州中心星悦汇', '星悦汇', '星悦汇购物中心'],
      others: [],
    },
  ];
  for (const c of cases) {
    const targetStores = c.ids.map(loadStore);
    const page = await loadGuide({ cityId: c.cityId, cityName: c.cityName, stores: targetStores });
    assert.deepEqual(mallOptions(page).map((o) => o.value).filter(Boolean), [c.title], `${c.cityName} 下拉仅一个统一分组`);
    page.change('f-mall', c.title);
    assert.equal(page.el('result-count').textContent, `${c.ids.length} / ${c.ids.length} 家`);
    assert.deepEqual(
      page.doc.getElementById('store-list').querySelectorAll('.store-card').map((n) => n.getAttribute('data-id')).sort(),
      [...c.ids].sort()
    );

    const allStores = [...c.ids, ...c.others].map(loadStore);
    for (const oldName of c.oldNames) {
      const filtered = await loadGuide({
        cityId: c.cityId, cityName: c.cityName, stores: allStores,
        search: `?city=${c.cityId}&mall=${encodeURIComponent(oldName)}`,
        expectedCards: c.ids.length,
      });
      assert.equal(filtered.el('f-mall').value, c.title, `${c.cityName} ${oldName}`);
      assert.equal(filtered.el('result-count').textContent, `${c.ids.length} / ${allStores.length} 家`);
      assert.deepEqual(
        filtered.doc.getElementById('store-list').querySelectorAll('.store-card').map((n) => n.getAttribute('data-id')).sort(),
        [...c.ids].sort(),
        `${c.cityName} ${oldName} 不应带出其他店`
      );
    }

    // 其他店仍按原名可筛，不被并入目标组。
    if (c.others.length) {
      const otherMall = loadStore(c.others[0]).mall;
      const other = await loadGuide({
        cityId: c.cityId, cityName: c.cityName, stores: allStores,
        search: `?city=${c.cityId}&mall=${encodeURIComponent(otherMall)}`,
        expectedCards: 1,
      });
      assert.equal(other.el('f-mall').value, otherMall, `${c.cityName} 无关商场不应被映射`);
      assert.equal(
        other.doc.getElementById('store-list').querySelectorAll('.store-card')[0].getAttribute('data-id'),
        c.others[0]
      );
    }
  }
});

test('新增5组收藏与路线：按统一分组整理、保留手工顺序，本机存储只存 ID', () => {
  const cases = [
    { cityId: 'shenzhen', ids: SZ_YFC_IDS, title: '深圳前海壹方城' },
    { cityId: 'beijing', ids: BJ_XF_IDS, title: '王府井喜悦购物中心' },
    { cityId: 'beijing', ids: BJ_HJ_IDS, title: '北京荟聚购物中心' },
    { cityId: 'shanghai', ids: SH_LZM_IDS, title: '上海龙之梦购物中心（龙之梦城市生活中心）' },
    { cityId: 'suzhou', ids: SU_XYH_IDS, title: '苏州中心星悦汇' },
  ];
  for (const c of cases) {
    const stores = c.ids.map(loadStore);
    const route = c.ids.slice().reverse();
    const trips = loadTrips({ cityId: c.cityId, stores, favorites: c.ids, route });
    trips.instance.open('favorites');
    const favGroups = tripGroups(trips.root);
    assert.equal(favGroups.length, 1, `${c.title} 收藏应按统一分组整理`);
    assert.equal(favGroups[0].title, c.title);
    assert.equal(favGroups[0].count, `${c.ids.length} 家`);
    assert.deepEqual(favGroups[0].rows.map((r) => r.id).slice().sort(), [...c.ids].sort());
    trips.instance.open('route');
    assert.deepEqual(routeOrderedIds(trips.root), route, '手工路线顺序不得改变');
    const summary = routeSummary(trips.root);
    assert.equal(summary.length, 1);
    assert.equal(summary[0].mall, `${c.title}（${c.ids.length} 站）`);
    assert.deepEqual(JSON.parse(trips.storage.map.get('arkmap.trips.v1')).cities[c.cityId].route, route);
  }
});

test('新增5组地图弹层：同坐标同商场聚合标题统一，旧名 URL 加载后保持一致', async () => {
  const cases = [
    { cityId: 'shenzhen', cityName: '深圳', ids: SZ_YFC_IDS, title: '深圳前海壹方城' },
    { cityId: 'beijing', cityName: '北京', ids: BJ_XF_IDS, title: '王府井喜悦购物中心' },
    { cityId: 'beijing', cityName: '北京', ids: BJ_HJ_IDS, title: '北京荟聚购物中心' },
    { cityId: 'shanghai', cityName: '上海', ids: SH_LZM_IDS, title: '上海龙之梦购物中心（龙之梦城市生活中心）' },
    { cityId: 'suzhou', cityName: '苏州', ids: SU_XYH_IDS, title: '苏州中心星悦汇' },
  ];
  for (const c of cases) {
    const stores = c.ids.map(loadStore);
    const page = await loadGuide({ cityId: c.cityId, cityName: c.cityName, stores, withMap: true });
    const marks = page.marks();
    // 深圳 sz-001 与其余三店坐标差略超 60 米聚合阈值，会形成 1 家与 3 家两个聚合点。
    if (c.cityId === 'shenzhen') {
      assert.equal(marks.length, 2, '深圳壹方城四店应形成两个坐标聚合点');
      assert.deepEqual(marks.map((m) => m.getAttribute('data-count')).sort(), ['1', '3']);
    } else {
      assert.equal(marks.length, 1, `${c.title} 同坐标应聚合为一个点`);
      assert.equal(marks[0].getAttribute('data-count'), String(c.ids.length));
    }
    const primaryCount = c.cityId === 'shenzhen' ? 3 : c.ids.length;
    const pop = openClusterPop(page, primaryCount);
    assert.equal(pop.querySelector('.am-pop-title').textContent, `${c.title} · 共 ${primaryCount} 家`);
    assert.equal(pop.getAttribute('aria-label'), `${c.title} · 共 ${primaryCount} 家`);
    const primaryIds = c.cityId === 'shenzhen' ? SZ_YFC_IDS.filter((id) => id !== 'store-sz-001') : c.ids;
    assert.deepEqual(
      pop.querySelectorAll('.am-pop-item').map((it) => it.getAttribute('data-store-id')).sort(),
      [...primaryIds].sort()
    );
    const shortName = (name) => {
      const t = String(name).trim();
      return t.replace(/[（(][^）)]*[）)]\s*$/, '').trim() || t;
    };
    assert.deepEqual(
      pop.querySelectorAll('.am-pop-item').map((it) => it.querySelector('.am-pop-name').textContent).sort(),
      stores.filter((s) => primaryIds.includes(s.id)).map((s) => shortName(s.name)).sort(),
      '弹层仍显示原门店短名'
    );
    if (c.cityId === 'shenzhen') {
      const single = marks.find((m) => m.getAttribute('data-count') === '1');
      assert.equal(single.getAttribute('data-store-id'), 'store-sz-001');
      assert.equal(single.getAttribute('aria-label'), '三月兽');
    }

    const oldName = stores.find((s) => s.mall !== c.title).mall;
    const viaOld = await loadGuide({
      cityId: c.cityId, cityName: c.cityName, stores,
      search: `?city=${c.cityId}&mall=${encodeURIComponent(oldName)}&view=map`,
      withMap: true,
    });
    assert.equal(viaOld.el('f-mall').value, c.title, `${c.title} 旧名 ${oldName}`);
    const oldPop = openClusterPop(viaOld, primaryCount);
    assert.equal(oldPop.querySelector('.am-pop-title').textContent, `${c.title} · 共 ${primaryCount} 家`);
    enableGuide(viaOld.doc);
    const groups = guideGroups(viaOld.doc);
    assert.equal(groups.length, 1);
    assert.equal(groups[0].title, c.title);
    assert.deepEqual(groups[0].cards.slice().sort(), [...c.ids].sort());
  }
});

test('新增5组边界：跨城不生效，且不得合并的商场保持独立分组', async () => {
  // 白名单按城市隔离：深圳壹方城映射不应作用于上海同名数据，苏州星悦汇映射不应作用于北京。
  const szStores = SZ_YFC_IDS.map(loadStore);
  const wrongCity = loadTrips({ cityId: 'shanghai', stores: szStores, favorites: SZ_YFC_IDS, route: SZ_YFC_IDS });
  wrongCity.instance.open('favorites');
  assert.equal(tripGroups(wrongCity.root).length, 3, '深圳白名单不应作用于上海');

  const suStores = SU_XYH_IDS.map(loadStore);
  const wrongSu = loadTrips({ cityId: 'beijing', stores: suStores, favorites: SU_XYH_IDS, route: SU_XYH_IDS });
  wrongSu.instance.open('favorites');
  assert.equal(tripGroups(wrongSu.root).length, 3, '苏州白名单不应作用于北京');

  // 明确不得合并的商场：上海静安大悦城南北座、美罗城与 TPY、厦门万象城与二期、深圳壹方天地、杭州 in77 各区、长沙国金街。
  const shPairs = [
    ['store-sh-021', 'store-sh-025'],
    ['store-sh-042', 'store-sh-044'],
  ];
  for (const [a, b] of shPairs) {
    const stores = [a, b].map(loadStore);
    const page = await loadGuide({ cityId: 'shanghai', cityName: '上海', stores });
    enableGuide(page.doc);
    assert.equal(guideGroups(page.doc).length, 2, `${a}/${b} 不得合并`);
  }
  const xmStores = ['store-xm-001', 'store-xm-002'].map(loadStore);
  const xm = await loadGuide({ cityId: 'xiamen', cityName: '厦门', stores: xmStores });
  enableGuide(xm.doc);
  assert.equal(guideGroups(xm.doc).length, 2, '厦门万象城一期/二期不得合并');

  const szTown = ['store-sz-006', 'store-sz-009'].map(loadStore);
  const szTownPage = await loadGuide({ cityId: 'shenzhen', cityName: '深圳', stores: szTown });
  enableGuide(szTownPage.doc);
  assert.equal(guideGroups(szTownPage.doc).length, 2, '深圳壹方天地 A区/C区不得合并');

  const hzStores = ['store-hz-006', 'store-hz-008'].map(loadStore);
  const hz = await loadGuide({ cityId: 'hangzhou', cityName: '杭州', stores: hzStores });
  enableGuide(hz.doc);
  assert.equal(guideGroups(hz.doc).length, 2, '杭州 in77 B区/C1区不得合并');

  const csStores = [...CHANGSHA_STREET_IDS, ...CHANGSHA_IFS_IDS].map(loadStore);
  const cs = await loadGuide({ cityId: 'changsha', cityName: '长沙', stores: csStores });
  enableGuide(cs.doc);
  assert.equal(guideGroups(cs.doc).length, 2, '长沙国金街与长沙IFS不得合并');
});

test('龙之梦长名称聚合标签：默认缩放 375/768 紧贴候选位被保留区阻挡时仍显示且不重叠', async () => {
  const canonical = '上海龙之梦购物中心（龙之梦城市生活中心）';
  const stores = SH_LZM_IDS.map(loadStore);
  const shanghai = JSON.parse(read('data/cities.json')).find((c) => c.id === 'shanghai');
  assert.ok(shanghai && Array.isArray(shanghai.bounds), '应能读取上海城市边界契约');
  const stageSizes = [
    { width: 373, height: 525 },
    { width: 404, height: 790 },
  ];
  for (const stageSize of stageSizes) {
    const page = await loadGuide({
      cityId: 'shanghai', cityName: '上海', stores, bounds: shanghai.bounds,
      search: '?city=shanghai&mall=' + encodeURIComponent(canonical) + '&view=map',
      withMap: true, stageSize,
    });
    const labels = page.mapRoot.querySelectorAll('.am-label').map((g) => {
      const rect = g.querySelector('rect');
      const text = g.querySelector('text');
      return {
        text: text ? text.textContent : '',
        x: Number(rect.getAttribute('x')),
        y: Number(rect.getAttribute('y')),
        w: Number(rect.getAttribute('width')),
        h: Number(rect.getAttribute('height')),
      };
    });
    assert.equal(labels.length, 1, `${stageSize.width}x${stageSize.height} 应显示龙之梦聚合标签`);
    const label = labels[0];
    const matches = label.text === canonical ||
      (label.text.endsWith('…') && canonical.startsWith(label.text.slice(0, -1)));
    assert.ok(matches, `标签应为统一商场名或其截断，实际“${label.text}”`);
    assert.ok(label.x >= 2 && label.y >= 2 &&
      label.x + label.w <= stageSize.width - 2 && label.y + label.h <= stageSize.height - 2,
    `${stageSize.width}x${stageSize.height} 标签应完全位于地图范围内：${JSON.stringify(label)}`);
    // 不得与地名保留区重叠。
    const regions = page.mapRoot.querySelectorAll('.am-region').map((el) => ({
      text: el.textContent,
      x: Number(el.getAttribute('x')),
      y: Number(el.getAttribute('y')),
    }));
    for (const region of regions) {
      const rw = region.text.length * 12 + 8;
      const rx = region.x - rw / 2;
      const ry = region.y - 13;
      const ox = Math.min(label.x + label.w, rx + rw) - Math.max(label.x, rx);
      const oy = Math.min(label.y + label.h, ry + 16) - Math.max(label.y, ry);
      assert.ok(!(ox > 0 && oy > 0),
        `${stageSize.width}x${stageSize.height} 标签与地名“${region.text}”重叠：${JSON.stringify({ label, region })}`);
    }
    // 不得与聚合点重叠。
    const marks = page.mapRoot.querySelectorAll('.am-mark').map((m) => {
      const tr = /translate\(([-\d.]+) ([-\d.]+)\)/.exec(m.getAttribute('transform') || '');
      const dot = m.querySelector('.am-dot');
      return {
        x: Number(tr[1]), y: Number(tr[2]),
        r: dot ? Number(dot.getAttribute('r')) : 0,
      };
    });
    for (const mark of marks) {
      const nx = Math.max(label.x, Math.min(mark.x, label.x + label.w));
      const ny = Math.max(label.y, Math.min(mark.y, label.y + label.h));
      const dist = Math.hypot(mark.x - nx, mark.y - ny);
      assert.ok(dist >= mark.r,
        `${stageSize.width}x${stageSize.height} 标签与聚合点重叠：${JSON.stringify({ label, mark })}`);
    }
  }
});

test('多点地图标签不外扩：多点场景仅用紧贴候选位，不向相邻标记旁逐级外扩', async () => {
  const stores = fs.readdirSync(path.join(ROOT, 'data/stores'))
    .map((f) => JSON.parse(read('data/stores/' + f)))
    .filter((s) => s.city === 'guangzhou');
  const guangzhou = JSON.parse(read('data/cities.json')).find((c) => c.id === 'guangzhou');
  assert.ok(guangzhou && Array.isArray(guangzhou.bounds), '应能读取广州城市边界契约');
  const stageSizes = [
    { width: 373, height: 433 },
    { width: 318, height: 353 },
  ];
  const gaps = [10, 24, 42, 64];
  for (const stageSize of stageSizes) {
    const page = await loadGuide({
      cityId: 'guangzhou', cityName: '广州', stores, bounds: guangzhou.bounds,
      search: '?city=guangzhou&view=map',
      withMap: true, stageSize,
    });
    const marks = page.mapRoot.querySelectorAll('.am-mark').map((m) => {
      const tr = /translate\(([-\d.]+) ([-\d.]+)\)/.exec(m.getAttribute('transform') || '');
      const dot = m.querySelector('.am-dot');
      return { x: Number(tr[1]), y: Number(tr[2]), r: dot ? Number(dot.getAttribute('r')) : 0 };
    });
    assert.ok(marks.length > 1, `${stageSize.width}x${stageSize.height} 应为多标记场景`);
    const labels = page.mapRoot.querySelectorAll('.am-label').map((g) => {
      const rect = g.querySelector('rect');
      const text = g.querySelector('text');
      return {
        text: text ? text.textContent : '',
        x: Number(rect.getAttribute('x')),
        y: Number(rect.getAttribute('y')),
        w: Number(rect.getAttribute('width')),
        h: Number(rect.getAttribute('height')),
      };
    });
    assert.ok(labels.length > 0, `${stageSize.width}x${stageSize.height} 应显示部分紧贴标签`);
    for (const label of labels) {
      const same = (x, y) => Math.abs(x - label.x) <= 0.35 && Math.abs(y - label.y) <= 0.35;
      let tightMatch = false;
      let gapMatch = null;
      for (let mi = 0; mi < marks.length; mi += 1) {
        const m = marks[mi];
        const tight = [
          { x: m.x + m.r + 9, y: m.y - 11, kind: 'tight-right' },
          { x: m.x - m.r - 9 - label.w, y: m.y - 11, kind: 'tight-left' },
          { x: m.x - label.w / 2, y: m.y - m.r - 22 - 7, kind: 'tight-top' },
          { x: m.x - label.w / 2, y: m.y + m.r + 7, kind: 'tight-bottom' },
        ];
        if (tight.some((c) => same(c.x, c.y))) {
          tightMatch = true;
          break;
        }
        for (const g of gaps) {
          const expanded = [
            { x: m.x + m.r + 9 + g, y: m.y - 11, kind: `gap-right-${g}` },
            { x: m.x - m.r - 9 - label.w - g, y: m.y - 11, kind: `gap-left-${g}` },
            { x: m.x - label.w / 2, y: m.y - m.r - 22 - 7 - g, kind: `gap-top-${g}` },
            { x: m.x - label.w / 2, y: m.y + m.r + 7 + g, kind: `gap-bottom-${g}` },
          ].find((c) => same(c.x, c.y));
          if (expanded) gapMatch = { mi, kind: expanded.kind };
        }
      }
      assert.ok(tightMatch,
        `${stageSize.width}x${stageSize.height} 标签“${label.text}”应位于标记紧贴候选位：${JSON.stringify(label)}`);
      assert.equal(gapMatch, null,
        `${stageSize.width}x${stageSize.height} 多点场景不得使用外扩候选位：${JSON.stringify({ label, gapMatch })}`);
    }
  }
});
