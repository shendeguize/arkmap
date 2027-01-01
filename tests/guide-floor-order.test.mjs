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

// ---------- 最小 DOM（同时覆盖 guide-trips.js 与 guide.js 渲染所需 API） ----------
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
  });
  function match(node, sel) {
    if (!sel || node.tagName[0] === '#') return false;
    const not = /:not\(([^)]+)\)/.exec(sel);
    if (not) {
      if (match(node, not[1])) return false;
      sel = sel.replace(not[0], '');
    }
    const tag = /^[a-zA-Z]+/.exec(sel);
    if (tag && node.tagName !== tag[0].toUpperCase()) return false;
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
    baseURI: 'https://example.test/arkmap/review/',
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

// ---------- guide-trips.js 加载 ----------
function loadTrips({ stores = [], favorites = [], route = [], storage: given } = {}) {
  const doc = createDom();
  const root = doc.createElement('div');
  root.className = 'trips-root';
  doc.body.appendChild(root);
  const location = { origin: 'https://example.test', pathname: '/arkmap/review/', search: '', hash: '', href: 'https://example.test/arkmap/review/' };
  const history = { replaceState() {} };
  const storage = given || makeStorage(favorites.length || route.length ? {
    'arkmap.trips.v1': JSON.stringify({ version: 1, cities: { guangzhou: { favorites, route } } }),
  } : {});
  const window = { localStorage: storage, location, history, navigator: {}, document: doc };
  const run = new Function('window', 'document', 'localStorage', 'navigator', 'location', 'history', 'URLSearchParams', 'setTimeout', 'clearTimeout', TRIPS_SOURCE);
  run(window, doc, storage, window.navigator, location, history, URLSearchParams, setTimeout, clearTimeout);
  const instance = window.ArkTrips.mount({ root });
  instance.update('guangzhou', stores);
  return { instance, root };
}

function tripStore(id, floor, mall = '动漫星城') {
  return {
    id,
    name: '门店' + id,
    mall,
    floor,
    address: '广州市越秀区吉祥路动漫星城',
    latitude: 23.1258,
    longitude: 113.2648,
  };
}

// 测试侧独立维护的期望排序值（不调用生产代码）。
const EXPECTED_RANK = {
  '东区B2F（E2048-2049、2053）': -2,
  '东区负二楼': -2,
  '西区负二层': -2,
  '地下2层（221、222号铺位）': -2,
  '东区负一层（E1167-1169、E1159-1163）；西区负二层（W247）': -1,
  '东区负一层（E1107A-A1、ED001-002号商铺）': -1,
  'B1（G135）': -1,
  '负一楼': -1,
  '1层': 1,
  '1F': 1,
  '1F、2F（L1023、L2023）': 1,
  '2F': 2,
  '3F': 3,
  '3F（三楼红中庭）': 3,
  L3: 3,
  '三楼': 3,
  '十楼': 10,
  '十一层': 11,
  '二十层': 20,
  '夹层': 900,
  'LG层': 900,
  '待确认': 900,
  '楼层待确认': 900,
};

function assertRanksNonDecreasing(labels, source = '楼层') {
  let prev = -Infinity;
  for (const label of labels) {
    assert.ok(Object.prototype.hasOwnProperty.call(EXPECTED_RANK, label), `${source}出现未预期展示文本：${label}`);
    const rank = EXPECTED_RANK[label];
    assert.ok(rank >= prev, `${source}排序错误：${label}（${rank}）不应排在更低楼层之前，实际序列：${labels.join(' | ')}`);
    prev = rank;
  }
}

// ---------- guide-trips：收藏视图楼层整理 ----------
test('guide-trips 收藏：负层在前、地上层递增、中文数字与夹层/待确认排末尾，保留原文', () => {
  const floors = [
    '东区B2F（E2048-2049、2053）',
    '东区负二楼',
    '西区负二层',
    '地下2层（221、222号铺位）',
    '东区负一层（E1167-1169、E1159-1163）；西区负二层（W247）',
    '东区负一层（E1107A-A1、ED001-002号商铺）',
    'B1（G135）',
    '负一楼',
    '1层',
    '1F、2F（L1023、L2023）',
    '2F',
    '3F（三楼红中庭）',
    'L3',
    '三楼',
    '十楼',
    '十一层',
    '二十层',
    '夹层',
    'LG层',
    '待确认',
  ];
  const stores = floors.map((floor, i) => tripStore('store-gz-' + String(i + 1).padStart(3, '0'), floor));
  // 逆序收藏，确保排序来自导览逻辑而非收藏顺序。
  const favorites = stores.map((s) => s.id).reverse();
  const { instance, root } = loadTrips({ stores, favorites });
  instance.open('favorites');
  const firstGroup = root.querySelectorAll('.trips-group')[0];
  const labels = firstGroup.querySelectorAll('.trips-floor-title').map((n) => n.textContent);
  const expectedLabels = floors.map((floor) => (floor === '待确认' ? '楼层待确认' : floor));
  assert.deepEqual([...labels].sort(), [...expectedLabels].sort(), '每个楼层原文必须完整保留，不得改写或遗漏');
  assertRanksNonDecreasing(labels);
  assert.equal(EXPECTED_RANK[labels[labels.length - 1]], 900, '未知/夹层楼层应排在末尾');
  assert.ok(labels.indexOf('夹层') > labels.indexOf('二十层'), '夹层应在所有明确楼层之后');
  assert.ok(labels.indexOf('楼层待确认') > labels.indexOf('二十层'), '未知楼层应在所有明确楼层之后');
});

test('guide-trips 路线：手工路线顺序不被重排，楼层整理摘要按新楼层排序', () => {
  const stores = [
    tripStore('store-gz-001', '一楼'),
    tripStore('store-gz-002', '东区负二层'),
    tripStore('store-gz-003', '待确认'),
    tripStore('store-gz-004', '三楼'),
    tripStore('store-gz-005', '夹层'),
    tripStore('store-gz-006', 'B2F'),
  ];
  // 故意与楼层排序相反的手工顺序。
  const route = ['store-gz-004', 'store-gz-001', 'store-gz-006', 'store-gz-002', 'store-gz-003', 'store-gz-005'];
  const { instance, root } = loadTrips({ stores, route });
  instance.open('route');
  const rowIds = root.querySelectorAll('.trips-row').map((r) => r.getAttribute('data-store-id'));
  assert.deepEqual(rowIds, route, '用户手工路线顺序必须保持不变');
  const summary = root.querySelector('.trips-summary');
  const summaryFloors = summary.querySelectorAll('.trips-floor-title').map((n) => n.textContent);
  assert.deepEqual(summaryFloors.slice(0, 2), ['东区负二层', 'B2F'], '路线摘要中负二层应排在最前');
  assert.equal(summaryFloors[2], '一楼', '地上层应按数值递增');
  assert.equal(summaryFloors[3], '三楼');
  assert.equal(summaryFloors.indexOf('夹层'), 4, '未知/夹层应排在明确楼层之后');
  assert.equal(summaryFloors.indexOf('楼层待确认'), 5, '待确认楼层应排在末尾');
});

// ---------- guide-trips：边界与铺号/多楼层 ----------
test('guide-trips 边界：忽略铺号、多楼层取首个明确楼层、支持 L/层/楼/地下/负层与中文十/十一/二十', () => {
  const floors = [
    '东区负一层（E1107A-A1、ED001-002号商铺）',
    'B1（G135）',
    '1层',
    '1F、2F（L1023、L2023）',
    '3F（三楼红中庭）',
    'L3',
    '十楼',
    '十一层',
    '二十层',
    '地下2层（221、222号铺位）',
    '东区B2F（E2048-2049、2053）',
    '夹层',
  ];
  const stores = floors.map((floor, i) => tripStore('store-gz-' + String(i + 1).padStart(3, '0'), floor));
  const { instance, root } = loadTrips({ stores, favorites: stores.map((s) => s.id) });
  instance.open('favorites');
  const labels = root.querySelectorAll('.trips-floor-title').map((n) => n.textContent);
  assertRanksNonDecreasing(labels);
  // 首个明确楼层：地下2层（B2）排东区负一层（B1）前；1F、2F(...) 排 3F 前。
  assert.ok(labels.indexOf('地下2层（221、222号铺位）') < labels.indexOf('东区负一层（E1107A-A1、ED001-002号商铺）'), 'B2 应排在 B1 之前');
  assert.ok(labels.indexOf('1F、2F（L1023、L2023）') < labels.indexOf('3F（三楼红中庭）'));
  assert.ok(labels.indexOf('B1（G135）') < labels.indexOf('1层'));
  assert.ok(labels.indexOf('十楼') < labels.indexOf('十一层'));
  assert.ok(labels.indexOf('十一层') < labels.indexOf('二十层'));
  assert.equal(labels[labels.length - 1], '夹层', '夹层不参与明确楼层排序，置于末尾');
});

test('真实门店 store-gz-014/015/016：动漫星城负层排序 B2 在 B1 前，原文完整保留', () => {
  const records = ['store-gz-014', 'store-gz-015', 'store-gz-016'].map((id) =>
    JSON.parse(read(`data/stores/${id}.json`))
  );
  const byId = Object.fromEntries(records.map((r) => [r.id, r]));
  // 014（东区B2F，-2）与 015（东区负一层，-1）同属“动漫星城”；016（东区负二楼，-2）另属“动漫星城（东区）”，
  // 这里将其并入同一商场以验证三个真实楼层原文的相对排序。
  const stores = records.map((r) => ({ ...r, mall: '动漫星城' }));
  const favorites = ['store-gz-015', 'store-gz-016', 'store-gz-014'];
  const { instance, root } = loadTrips({ stores, favorites });
  instance.open('favorites');
  const labels = root.querySelectorAll('.trips-floor-title').map((n) => n.textContent);
  assert.deepEqual(labels.slice().sort(), [
    byId['store-gz-014'].floor,
    byId['store-gz-015'].floor,
    byId['store-gz-016'].floor,
  ].sort(), '三个真实楼层原文都应展示且不得改写');
  const b2a = labels.indexOf('东区B2F（E2048-2049、2053）');
  const b2b = labels.indexOf('东区负二楼');
  const b1 = labels.indexOf('东区负一层（E1167-1169、E1159-1163）；西区负二层（W247）');
  assert.ok(b2a < b1 && b2b < b1, '负二层/B2F 应排在负一层之前');
});

// ---------- guide.js 商场楼层导览 ----------
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const VERSION = '2026.12.31-floor1';
const clone = (v) => JSON.parse(JSON.stringify(v));
const BASE = 'https://example.test/arkmap/review/';
const NATIONAL = BASE + 'web-map-data/';

function guideStore(id, floor, mall = '动漫星城') {
  return {
    id,
    name: '门店' + id,
    city: 'guangzhou',
    city_name: '广州',
    mall,
    floor,
    address: '广州市越秀区吉祥路动漫星城',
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

async function loadGuidePage(stores) {
  const doc = createDom(HTML);
  const storageMap = new Map();
  const storage = {
    getItem: (k) => (storageMap.has(k) ? storageMap.get(k) : null),
    setItem: (k, v) => storageMap.set(k, String(v)),
    removeItem: (k) => storageMap.delete(k),
  };
  const city = {
    city: 'guangzhou',
    city_name: '广州',
    version: VERSION,
    generated_at: '2026-12-31T00:00:00Z',
    updated_at: '2026-12-30T06:00:00Z',
    store_count: stores.length,
    observation_count: 0,
    stores,
    observations: [],
  };
  const data = {
    'index.json': {
      version: VERSION,
      cities: [{ id: 'guangzhou', name: '广州', prefix: 'gz', bounds: [113.0, 22.9, 113.7, 23.5], target: 30, count: stores.length }],
    },
    'cities/guangzhou.json': city,
  };
  const location = { pathname: '/arkmap/review/index.html', search: '?city=guangzhou', hash: '', origin: 'https://example.test', href: BASE + 'index.html?city=guangzhou', replace() {} };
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
  return { doc, window };
}

test('guide.js 商场楼层导览：负层在 B1 前、地上层递增、未知与夹层末尾并保留原文', async () => {
  const floors = [
    '东区负二楼',
    '西区负二层',
    '东区B2F（E2048-2049、2053）',
    '地下2层（221、222号铺位）',
    '东区负一层（E1107A-A1、ED001-002号商铺）',
    '东区负一层（E1167-1169、E1159-1163）；西区负二层（W247）',
    'B1（G135）',
    '负一楼',
    '1层',
    '1F、2F（L1023、L2023）',
    '2F',
    '3F（三楼红中庭）',
    'L3',
    '三楼',
    '十楼',
    '十一层',
    '二十层',
    '夹层',
    'LG层',
    '待确认',
  ];
  const stores = floors.map((floor, i) => guideStore('store-gz-' + String(i + 1).padStart(3, '0'), floor));
  const { doc } = await loadGuidePage(stores);
  const toggle = doc.getElementById('guide-toggle');
  assert.equal(toggle.hidden, false, '导览切换按钮应显示');
  toggle.click();
  const titles = doc.getElementById('store-list').querySelectorAll('.guide-floor-title').map((n) => n.textContent);
  // 同一商场当前集合中仅 'L3' 与 '三楼' 是两种等价纯单层写法，合并展示为 '3F'；
  // 其余单一写法、带附注/分区/多层/特殊层均保留原文，'待确认' 展示为 '楼层待确认'。
  const expectedLabels = floors
    .filter((floor) => floor !== 'L3' && floor !== '三楼')
    .map((floor) => (floor === '待确认' ? '楼层待确认' : floor))
    .concat(['3F']);
  assert.deepEqual([...titles].sort(), [...expectedLabels].sort(), '仅等价纯楼层写法合并，其余原文必须完整保留');
  assertRanksNonDecreasing(titles, '导览');
  assert.equal(EXPECTED_RANK[titles[titles.length - 1]], 900, '未知/夹层楼层应排在末尾');
  assert.ok(titles.indexOf('夹层') > titles.indexOf('二十层'));
  assert.ok(titles.indexOf('楼层待确认') > titles.indexOf('二十层'));
  const b2 = titles.indexOf('东区B2F（E2048-2049、2053）');
  const b1 = titles.indexOf('东区负一层（E1107A-A1、ED001-002号商铺）');
  assert.ok(b2 !== -1 && b1 !== -1 && b2 < b1, 'B2 应排在 B1 之前');
  assert.ok(titles.indexOf('3F') !== -1 && titles.indexOf('3F') < titles.indexOf('3F（三楼红中庭）'), '合并后的 3F 应与同层带附注 3F 相邻并按文本排序');
  // 卡片仍展示每店原始楼层原文，门店不丢不重，分组计数保持。
  const cards = doc.getElementById('store-list').querySelectorAll('.store-card');
  assert.equal(cards.length, stores.length, '门店卡片不得丢失或重复');
  assert.deepEqual(cards.map((n) => n.getAttribute('data-id')).sort(), stores.map((s) => s.id).sort(), '门店 ID 集合保持一致');
  for (const s of stores) {
    const card = cards.find((n) => n.getAttribute('data-id') === s.id);
    assert.ok(card.querySelector('.store-loc').textContent.includes(s.floor), s.id + ' 卡片保留原始楼层');
  }
  const floorTitles = doc.getElementById('store-list').querySelectorAll('.guide-floor-title');
  assert.equal(floorTitles.length, expectedLabels.length, '合并后楼层标题数量精确');
  const guideGroups = doc.getElementById('store-list').querySelectorAll('.guide-group');
  assert.equal(guideGroups.length, 1, '同一商场只生成一个分组');
  assert.ok(guideGroups[0].querySelector('.guide-mall-title').textContent.includes(stores.length + ' 家'), '分组计数不得丢失');
});
