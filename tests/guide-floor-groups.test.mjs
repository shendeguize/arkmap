import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const TRIPS_SOURCE = read('review/guide-trips.js');
const GUIDE_DATA = read('review/guide-data.js');
const GUIDE_JS = read('review/guide.js');
const HTML = read('review/index.html');
const VERSION = '2027.01.01-mall-group';
const BASE = 'https://example.test/arkmap/review/';
const NATIONAL = BASE + 'web-map-data/';

const loadStore = (id) => JSON.parse(read(`data/stores/${id}.json`));
const clone = (v) => JSON.parse(JSON.stringify(v));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function loadArkData() {
  const window = {};
  new Function('window', GUIDE_DATA)(window);
  assert.ok(window.ArkData && typeof window.ArkData.floorGroupInfo === 'function');
  return window.ArkData;
}
const ArkData = loadArkData();

// ---------- 最小 DOM（覆盖 guide.js 导览列表与 guide-trips.js 收藏/路线） ----------
function createDom(html) {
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

async function loadGuide({ cityId, cityName, stores }) {
  const doc = createDom(HTML);
  const storage = makeStorage();
  const data = {
    'index.json': {
      version: VERSION,
      cities: [{ id: cityId, name: cityName, prefix: cityId.slice(0, 2), bounds: [110, 20, 125, 35], target: 20, count: stores.length }],
    },
    [`cities/${cityId}.json`]: cityPackage(cityId, cityName, stores),
  };
  const query = '?city=' + cityId;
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
  for (const src of [GUIDE_DATA, GUIDE_JS]) new Function(...deps, src)(...values);
  const cards = () => doc.getElementById('store-list').querySelectorAll('.store-card').length;
  for (let i = 0; i < 400 && cards() !== stores.length; i += 1) await sleep(5);
  assert.equal(cards(), stores.length, '门店列表应加载完成');
  return { doc };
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
    loc: card.querySelector('.store-loc').textContent,
    addr: card.querySelector('.store-addr').textContent,
  };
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
  return { instance, root };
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
        loc: row.querySelector('.trips-row-loc').textContent,
      })),
    };
  });
}

function guideStore(id, floor, mall = '测试商场') {
  return {
    id,
    name: '门店' + id,
    city: 'guangzhou',
    city_name: '广州',
    mall,
    floor,
    address: '广州市测试路1号',
    latitude: 23.1258,
    longitude: 113.2648,
    coordinate_precision: 'mall',
    status: 'open',
    arknights_level: 'some',
    product_types: ['official_goods'],
    verification: 'reviewed',
    last_verified_at: '2026-12-30',
    updated_at: '2026-12-30T00:00:00Z',
    source_count: 1,
    observation_count: 0,
    box_ids: [],
  };
}

function visibleStores() {
  const dir = path.join(ROOT, 'data/stores');
  const out = [];
  for (const file of fs.readdirSync(dir)) {
    if (!file.endsWith('.json')) continue;
    const s = JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8'));
    if (s.status === 'open' && ['reviewed', 'corroborated'].includes(s.verification)) out.push(s);
  }
  return out;
}

test('floorGroupInfo：仅同一集合存在两种以上等价纯楼层写法时合并，单一写法/特殊层/多层/跨区保持原文', () => {
  // 同一集合内出现两种及以上等价纯单层写法时，合并为规范标题。
  const merged = (raw, floors, label, key) => {
    const info = ArkData.floorGroupInfo(raw, floors);
    assert.equal(info.label, label, raw + ' @ ' + JSON.stringify(floors));
    assert.equal(info.key, key, raw + ' @ ' + JSON.stringify(floors));
  };
  // 同一集合只有一种写法（或重复同一写法）时不得归一化。
  const single = (raw, floors = [raw]) => {
    const info = ArkData.floorGroupInfo(raw, floors);
    assert.equal(info.label, raw, '单一写法不得归一：' + raw);
    assert.equal(info.key, 'raw:' + raw, '单一写法不得归一：' + raw);
  };
  merged('1F', ['1F', '1楼'], '1F', 'floor:F1');
  merged('1楼', ['1F', '1楼'], '1F', 'floor:F1');
  merged('1层', ['1层', '一层'], '1F', 'floor:F1');
  merged('L1', ['L1', '1F'], '1F', 'floor:F1');
  merged('L1层', ['L1层', '一楼'], '1F', 'floor:F1');
  merged('2楼', ['2F', '2楼'], '2F', 'floor:F2');
  merged('2层', ['2层', 'L2'], '2F', 'floor:F2');
  merged('B1层', ['B1', 'B1层'], 'B1', 'floor:B1');
  merged('B1F', ['B1F', 'B1'], 'B1', 'floor:B1');
  merged('负一楼', ['负一楼', '地下一层'], 'B1', 'floor:B1');
  merged('负一层', ['B1', '负一层'], 'B1', 'floor:B1');
  merged('地下1层', ['B1', '地下1层'], 'B1', 'floor:B1');
  merged('B2层', ['B2', 'B2层'], 'B2', 'floor:B2');
  merged('B2F', ['B2F', 'B2'], 'B2', 'floor:B2');
  merged('负二楼', ['负二楼', '地下2层'], 'B2', 'floor:B2');
  merged('3楼', ['L3', '三楼'], '3F', 'floor:F3');
  merged('L3', ['L3', '三楼'], '3F', 'floor:F3');
  merged('十楼', ['十楼', '10F'], '10F', 'floor:F10');
  merged('十一层', ['十一层', '11F'], '11F', 'floor:F11');
  merged('二十层', ['二十层', '20F'], '20F', 'floor:F20');

  // 单一写法必须逐字保留。
  for (const raw of ['1F', '1楼', '1层', '一层', 'L1', 'L1层', 'B1', 'B1层', 'B1F', '负一楼', '地下一层', '十楼', '十一层', '二十层']) single(raw);
  single('1F', ['1F', '1F']);
  single('B2层', ['B2层', 'B2层']);

  assert.equal(ArkData.floorGroupInfo('待确认').label, '楼层待确认');
  assert.equal(ArkData.floorGroupInfo('待确认').key, 'raw:楼层待确认');
  assert.equal(ArkData.floorGroupInfo('').label, '楼层待确认');

  // 带括号附注、分区、多层、特殊层、未知写法逐字保留且相互分开。
  for (const raw of [
    '一层（L166）',
    '1F（L166）',
    'L2层（2F11T号商铺）',
    'B1（G135）',
    '地下2层（221、222号铺位）',
    'B2（西中厅）',
    '3F（三楼红中庭）',
    '1F、2F（L1023、L2023）',
    '1F/2F',
    '1F（L103）',
    '1F（L105）',
    '东区B2F（E2048-2049、2053）',
    '东区负二楼',
    '西区负二层',
    '东区负一层（E1107A-A1、ED001-002号商铺）',
    '东区负一层（E1167-1169、E1159-1163）；西区负二层（W247）',
    '北座3F',
    '南座3F',
    '南区B1',
    'A馆3F',
    '1层（C座103）',
    'B2（C1馆，铺位B2-A51）',
    'LG层', 'LG', 'LG1（铺位）', 'LG2',
    'GF', 'GF（120号商铺）', 'G层', 'UG层', 'UG层（A馆）',
    'B层（145铺）', 'BF（LB25）', 'A层（A033-39）', '夹层', '待确认（原址）',
  ]) {
    single(raw, [raw, '1F', '2F', 'B1', 'B2', '3F']);
  }
  // 跨区/附注写法即使彼此楼层数字相同，也不得合并。
  const mixed = ['东区B2F（E2048-2049、2053）', '东区负二楼', '西区负二层', '北座3F', '南座3F', 'GF', 'GF（120号商铺）', 'LG层', '夹层'];
  for (const raw of mixed) {
    const info = ArkData.floorGroupInfo(raw, mixed);
    assert.equal(info.label, raw);
    assert.equal(info.key, 'raw:' + raw);
  }
});

test('真实西安小寨银泰：1F/1楼只显示一组 1F，卡片保留原始楼层与附注', async () => {
  const ids = ['store-xa-006', 'store-xa-007'];
  const stores = ids.map(loadStore);
  const before = clone(stores);
  const page = await loadGuide({ cityId: 'xian', cityName: '西安', stores });
  enableGuide(page.doc);
  const groups = guideGroups(page.doc);
  assert.equal(groups.length, 1);
  assert.equal(groups[0].title, '小寨银泰百货（银泰城）');
  assert.equal(groups[0].count, '2 家');
  assert.deepEqual(groups[0].floors, ['1F']);
  assert.deepEqual(groups[0].cards.slice().sort(), ids.slice().sort());
  for (const s of stores) {
    assert.ok(guideCard(page.doc, s.id).loc.includes(s.floor), s.id + ' 卡片保留原楼层');
    assert.equal(guideCard(page.doc, s.id).addr, s.address);
  }
  assert.deepEqual(stores, before, '导览不得改写原始门店数据');
});

test('真实北京荟聚：2F/2楼/2层只显示一组 2F，卡片保留原始楼层', async () => {
  const ids = ['store-bj-005', 'store-bj-010', 'store-bj-011'];
  const stores = ids.map(loadStore);
  const page = await loadGuide({ cityId: 'beijing', cityName: '北京', stores });
  enableGuide(page.doc);
  const groups = guideGroups(page.doc);
  assert.equal(groups.length, 1);
  assert.equal(groups[0].title, '北京荟聚购物中心');
  assert.equal(groups[0].count, '3 家');
  assert.deepEqual(groups[0].floors, ['2F']);
  assert.deepEqual(groups[0].cards.slice().sort(), ids.slice().sort());
  for (const s of stores) {
    assert.ok(guideCard(page.doc, s.id).loc.includes(s.floor), s.id + ' 卡片保留原楼层');
    assert.equal(guideCard(page.doc, s.id).addr, s.address);
  }
});

test('真实收藏与路线：同商场同层等价标题合并，行位置保留原楼层', () => {
  const ids = ['store-xa-006', 'store-xa-007'];
  const stores = ids.map(loadStore);
  const route = ['store-xa-007', 'store-xa-006'];
  const trips = loadTrips({ cityId: 'xian', stores, favorites: ids, route });
  trips.instance.open('favorites');
  const fav = tripGroups(trips.root);
  assert.equal(fav.length, 1);
  assert.equal(fav[0].title, '小寨银泰百货（银泰城）');
  assert.equal(fav[0].count, '2 家');
  assert.deepEqual(fav[0].floors, ['1F']);
  assert.deepEqual(fav[0].rows.map((r) => r.id).sort(), ids.slice().sort());
  for (const s of stores) {
    const row = fav[0].rows.find((r) => r.id === s.id);
    assert.ok(row.loc.includes(s.floor), s.id + ' 行位置保留原楼层');
  }
  trips.instance.open('route');
  const ordered = trips.root.querySelector('.trips-list-route').querySelectorAll('.trips-row').map((r) => r.getAttribute('data-store-id'));
  assert.deepEqual(ordered, route, '路线手工顺序不得改变');
});

test('导览不误合跨区/多层/未知/特殊层，排序与计数保持不变', async () => {
  const floors = [
    'B2',
    'B2层',
    'B1',
    '负一层',
    '1F',
    '1楼',
    '2F',
    '2楼',
    '3楼',
    '三楼',
    '东区B2F（E2048-2049、2053）',
    '东区负二楼',
    '西区负二层',
    '北座3F',
    '南座3F',
    '1F、2F（L1023、L2023）',
    'LG层',
    'GF',
    'GF（120号商铺）',
    '夹层',
    '待确认',
  ];
  const stores = floors.map((floor, i) => guideStore('store-gz-' + String(i + 1).padStart(3, '0'), floor));
  const page = await loadGuide({ cityId: 'guangzhou', cityName: '广州', stores });
  enableGuide(page.doc);
  const groups = guideGroups(page.doc);
  assert.equal(groups.length, 1);
  assert.equal(groups[0].count, floors.length + ' 家');
  assert.equal(groups[0].cards.length, floors.length);
  assert.deepEqual(groups[0].cards.slice().sort(), stores.map((s) => s.id).sort(), '不得丢店或重复');
  assert.deepEqual(
    groups[0].floors.slice().sort(),
    [
      'B2', 'B1', '1F', '2F', '3F',
      '东区B2F（E2048-2049、2053）', '东区负二楼', '西区负二层', '北座3F', '南座3F',
      '1F、2F（L1023、L2023）',
      'GF', 'GF（120号商铺）', 'LG层', '夹层', '楼层待确认',
    ].sort()
  );
  const idx = (label) => groups[0].floors.indexOf(label);
  assert.ok(idx('B2') < idx('B1'));
  assert.ok(idx('B1') < idx('1F'));
  assert.ok(idx('1F') < idx('2F'));
  assert.ok(idx('2F') < idx('北座3F'));
  assert.ok(idx('北座3F') < idx('夹层'));
  assert.ok(idx('东区负二楼') < idx('夹层'));
  assert.ok(idx('西区负二层') < idx('夹层'));
  assert.ok(idx('GF') > idx('南座3F'));
  assert.ok(idx('LG层') > idx('南座3F'));
  for (const s of stores) {
    assert.ok(guideCard(page.doc, s.id).loc.includes(s.floor === '待确认' ? '楼层待确认' : s.floor), s.id + ' 卡片保留原楼层');
  }
});

test('真实可见门店：导览分组新旧对比无漏无重，同商场同层仅合并等价单层', () => {
  const stores = visibleStores();
  assert.ok(stores.length > 0, '应读取到可见门店');
  const oldGroups = new Map();
  const newGroups = new Map();
  const mallFloors = new Map();
  const oldLabel = (f) => {
    const raw = String(f == null ? '' : f).trim();
    return !raw || raw === '待确认' ? '楼层待确认' : raw;
  };
  for (const s of stores) {
    const gk = (s.city || '') + '|' + ArkData.mallGroupLabel(s.mall, s.city || '');
    if (!mallFloors.has(gk)) mallFloors.set(gk, []);
    mallFloors.get(gk).push(s.floor);
  }
  for (const s of stores) {
    const gk = (s.city || '') + '|' + ArkData.mallGroupLabel(s.mall, s.city || '');
    if (!oldGroups.has(gk)) oldGroups.set(gk, new Map());
    if (!newGroups.has(gk)) newGroups.set(gk, new Map());
    const ol = oldLabel(s.floor);
    if (!oldGroups.get(gk).has(ol)) oldGroups.get(gk).set(ol, []);
    oldGroups.get(gk).get(ol).push(s.id);
    const info = ArkData.floorGroupInfo(s.floor, mallFloors.get(gk));
    if (!newGroups.get(gk).has(info.key)) newGroups.get(gk).set(info.key, { label: info.label, ids: [] });
    const ng = newGroups.get(gk).get(info.key);
    assert.equal(ng.label, info.label, gk + ' ' + info.key + ' 展示标题必须一致');
    ng.ids.push(s.id);
  }
  const oldIds = [];
  const newIds = [];
  for (const [gk, om] of oldGroups) {
    const nm = newGroups.get(gk);
    assert.ok(nm, '新分组不得丢商场 ' + gk);
    for (const ids of om.values()) oldIds.push(...ids);
    for (const g of nm.values()) newIds.push(...g.ids);
  }
  assert.equal(oldIds.length, stores.length);
  assert.equal(newIds.length, stores.length);
  assert.equal(new Set(newIds).size, stores.length, '新分组不得重复门店');
  assert.deepEqual(newIds.slice().sort(), oldIds.slice().sort(), '新旧分组门店集合必须完全一致');

  const xa = newGroups.get('xian|小寨银泰百货（银泰城）');
  assert.equal(xa.size, 1);
  assert.deepEqual([...xa.values()][0].label, '1F');
  assert.deepEqual([...xa.values()][0].ids.slice().sort(), ['store-xa-006', 'store-xa-007']);

  const bj = newGroups.get('beijing|北京荟聚购物中心');
  assert.equal(bj.size, 1);
  assert.deepEqual([...bj.values()][0].label, '2F');
  assert.deepEqual([...bj.values()][0].ids.slice().sort(), ['store-bj-005', 'store-bj-010', 'store-bj-011']);

  const hz = newGroups.get('hangzhou|杭州大悦城');
  assert.equal(hz.size, 1);
  assert.deepEqual([...hz.values()][0].label, 'B1');
  assert.deepEqual([...hz.values()][0].ids.slice().sort(), ['store-hz-005', 'store-hz-015']);

  const sh = newGroups.get('shanghai|五角场万达广场');
  assert.equal(sh.size, 1);
  assert.deepEqual([...sh.values()][0].label, 'B1');
  assert.deepEqual([...sh.values()][0].ids.slice().sort(), ['store-sh-048', 'store-sh-072']);

  const sz = newGroups.get('shenzhen|深圳前海壹方城');
  assert.equal(sz.size, 1);
  assert.deepEqual([...sz.values()][0].label, 'B2');
  assert.deepEqual([...sz.values()][0].ids.slice().sort(), ['store-sz-001', 'store-sz-004', 'store-sz-008', 'store-sz-011']);

  const su = newGroups.get('suzhou|苏州中心星悦汇');
  assert.equal(su.size, 2);
  assert.deepEqual([...su.values()].map((g) => g.label).sort(), ['1F', '1F（L124-125）'].sort());
  const suFlat = [...su.values()].flatMap((g) => g.ids).sort();
  assert.deepEqual(suFlat, ['store-su-001', 'store-su-002', 'store-su-003']);

  // 多层、特殊层、跨区原文分组保留；同一组内不得混入不同语义楼层。
  const gz = newGroups.get('guangzhou|动漫星城');
  assert.equal(gz.size, 5);
  assert.deepEqual(
    [...gz.values()].map((g) => g.label).sort(),
    [
      '东区B2F（E2048-2049、2053）',
      '东区负二层',
      '东区负二楼',
      '东区负一层（E1107A-A1、ED001-002号商铺）',
      '东区负一层（E1167-1169、E1159-1163）；西区负二层（W247）',
    ].sort()
  );
  assert.deepEqual(
    [...gz.values()].flatMap((g) => g.ids).sort(),
    ['store-gz-014', 'store-gz-015', 'store-gz-016', 'store-gz-024', 'store-gz-025']
  );

  // 通用不变量：只有当前集合中存在两种及以上等价纯楼层写法的商场才允许发生变化。
  const changedMalls = [];
  for (const [gk, om] of oldGroups) {
    const nm = newGroups.get(gk);
    const oldShape = [...om.entries()].map(([label, ids]) => label + ':' + ids.slice().sort().join(',')).sort();
    const newShape = [...nm.values()].map((g) => g.label + ':' + g.ids.slice().sort().join(',')).sort();
    if (oldShape.join('|') !== newShape.join('|')) changedMalls.push(gk);
  }
  assert.deepEqual(changedMalls.sort(), [
    'beijing|北京荟聚购物中心',
    'hangzhou|杭州大悦城',
    'shanghai|五角场万达广场',
    'shenzhen|深圳前海壹方城',
    'suzhou|苏州中心星悦汇',
    'xian|小寨银泰百货（银泰城）',
  ].sort(), '只有存在等价纯楼层写法的商场才应改变分组标题');
});
