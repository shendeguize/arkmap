import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const SOURCE = fs.readFileSync(path.join(ROOT, 'review/guide-trips.js'), 'utf8');
const CSS = fs.readFileSync(path.join(ROOT, 'review/guide-trips.css'), 'utf8');
const GUIDE_JS = fs.readFileSync(path.join(ROOT, 'review/guide.js'), 'utf8');

// ---------- 最小 DOM（复用 guide-trips.test.mjs 思路，仅覆盖本模块 API） ----------
function createDom() {
  let activeElement = null;
  const doc = {
    get activeElement() {
      return activeElement || doc.body;
    },
    setActive(node) {
      activeElement = node;
    },
    createElement(tag) {
      return new El(tag, doc);
    },
    createElementNS(ns, tag) {
      return new El(tag, doc);
    },
    createDocumentFragment() {
      const f = new El('#fragment', doc);
      f.isFragment = true;
      return f;
    },
    body: null,
    contains(node) {
      return Boolean(node) && doc.body.contains(node);
    },
  };
  doc.body = new El('body', doc);
  doc.body.parentNode = null;

  function El(tag, owner) {
    this.tagName = String(tag).toUpperCase();
    this.ownerDocument = owner;
    this.childNodes = [];
    this.parentNode = null;
    this.attrs = Object.create(null);
    this.listeners = Object.create(null);
    this.style = {};
    this._text = '';
    this.value = '';
    this.type = '';
    this.href = '';
    this.target = '';
    this.rel = '';
    this.title = '';
    this.rows = 0;
    this.isFragment = false;
  }
  const proto = El.prototype;
  Object.defineProperty(proto, 'className', {
    get() {
      return this.attrs.class || '';
    },
    set(v) {
      this.attrs.class = String(v);
    },
  });
  Object.defineProperty(proto, 'id', {
    get() {
      return this.attrs.id || '';
    },
    set(v) {
      this.attrs.id = String(v);
    },
  });
  Object.defineProperty(proto, 'hidden', {
    get() {
      return Object.prototype.hasOwnProperty.call(this.attrs, 'hidden');
    },
    set(v) {
      if (v) this.attrs.hidden = '';
      else delete this.attrs.hidden;
    },
  });
  Object.defineProperty(proto, 'disabled', {
    get() {
      return Object.prototype.hasOwnProperty.call(this.attrs, 'disabled');
    },
    set(v) {
      if (v) this.attrs.disabled = '';
      else delete this.attrs.disabled;
    },
  });
  Object.defineProperty(proto, 'firstChild', {
    get() {
      return this.childNodes[0] || null;
    },
  });
  Object.defineProperty(proto, 'textContent', {
    get() {
      if (!this.childNodes.length) return this._text;
      return this.childNodes.map((c) => c.textContent).join('');
    },
    set(v) {
      this.childNodes = [];
      this._text = String(v);
    },
  });
  proto.setAttribute = function (k, v) {
    this.attrs[k] = String(v);
  };
  proto.getAttribute = function (k) {
    return Object.prototype.hasOwnProperty.call(this.attrs, k) ? this.attrs[k] : null;
  };
  proto.removeAttribute = function (k) {
    delete this.attrs[k];
  };
  proto.appendChild = function (child) {
    if (child.isFragment) {
      const list = child.childNodes.slice();
      child.childNodes = [];
      for (const c of list) this.appendChild(c);
      return child;
    }
    if (child.parentNode) child.parentNode.removeChild(child);
    child.parentNode = this;
    this.childNodes.push(child);
    return child;
  };
  proto.removeChild = function (child) {
    const idx = this.childNodes.indexOf(child);
    if (idx !== -1) {
      this.childNodes.splice(idx, 1);
      child.parentNode = null;
    }
    return child;
  };
  proto.contains = function (node) {
    let n = node;
    while (n) {
      if (n === this) return true;
      n = n.parentNode;
    }
    return false;
  };
  proto.addEventListener = function (type, fn) {
    (this.listeners[type] || (this.listeners[type] = [])).push(fn);
  };
  proto.dispatchEvent = function (event) {
    event.target = event.target || this;
    let node = this;
    while (node) {
      const list = node.listeners[event.type];
      if (list) {
        for (const fn of list.slice()) fn.call(node, event);
        if (event._stopped) break;
      }
      node = node.parentNode;
    }
    return !event.defaultPrevented;
  };
  proto.click = function () {
    if (this.disabled) return;
    this.focus();
    this.dispatchEvent({ type: 'click', preventDefault() {}, stopPropagation() {} });
  };
  proto.focus = function () {
    if (this.disabled) return;
    doc.setActive(this);
  };
  proto.matches = function (selector) {
    return selector
      .split(',')
      .map((s) => s.trim())
      .some((s) => matchSimple(this, s));
  };
  proto.closest = function (selector) {
    let n = this;
    while (n) {
      if (n.matches(selector)) return n;
      n = n.parentNode;
    }
    return null;
  };
  proto.querySelectorAll = function (selector) {
    const out = [];
    const walk = (node) => {
      for (const c of node.childNodes) {
        if (c.tagName && c.matches(selector)) out.push(c);
        walk(c);
      }
    };
    walk(this);
    return out;
  };
  proto.querySelector = function (selector) {
    return this.querySelectorAll(selector)[0] || null;
  };

  function matchSimple(node, sel) {
    let rest = sel;
    const notMatch = /:not\(([^)]+)\)/.exec(rest);
    if (notMatch) {
      if (matchSimple(node, notMatch[1])) return false;
      rest = rest.replace(notMatch[0], '');
    }
    const tagMatch = /^([a-zA-Z]+)/.exec(rest);
    if (tagMatch) {
      if (node.tagName !== tagMatch[1].toUpperCase()) return false;
      rest = rest.slice(tagMatch[0].length);
    }
    const classes = [...rest.matchAll(/\.([a-zA-Z0-9_-]+)/g)].map((m) => m[1]);
    for (const cls of classes) {
      if (!node.className.split(/\s+/).includes(cls)) return false;
    }
    const ids = [...rest.matchAll(/#([a-zA-Z0-9_-]+)/g)].map((m) => m[1]);
    for (const id of ids) {
      if (node.id !== id) return false;
    }
    const attrs = [...rest.matchAll(/\[([a-zA-Z0-9_-]+)(?:=["']?([^"'\]]*)["']?)?\]/g)];
    for (const a of attrs) {
      const val = node.getAttribute(a[1]);
      if (val === null) return false;
      if (a[2] !== undefined && val !== a[2]) return false;
    }
    const cleaned = rest.replace(/\[[^\]]*\]/g, '').replace(/\.[a-zA-Z0-9_-]+/g, '').replace(/#[a-zA-Z0-9_-]+/g, '');
    if (cleaned.trim()) return false;
    return true;
  }

  return { doc, El };
}

function makeStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    map,
    getItem(key) {
      return map.has(key) ? map.get(key) : null;
    },
    setItem(key, value) {
      map.set(key, String(value));
    },
    removeItem(key) {
      map.delete(key);
    },
  };
}

function loadTrips({ storage = makeStorage(), search = '', onOpen, onChange, onSwitchCity, noSwitch } = {}) {
  const { doc } = createDom();
  const root = doc.createElement('div');
  root.className = 'trips-root';
  doc.body.appendChild(root);
  const location = {
    origin: 'https://example.test',
    pathname: '/arkmap/review/',
    search,
    hash: '',
    href: 'https://example.test/arkmap/review/' + search,
  };
  const history = {
    replaceState(state, title, url) {
      const q = url.indexOf('?');
      location.search = q === -1 ? '' : url.slice(q).split('#')[0];
    },
  };
  const navigator = { clipboard: { writeText: () => Promise.resolve() } };
  const window = { localStorage: storage, location, history, navigator, document: doc };
  const run = new Function(
    'window',
    'document',
    'localStorage',
    'navigator',
    'location',
    'history',
    'URLSearchParams',
    'setTimeout',
    'clearTimeout',
    SOURCE
  );
  run(window, doc, storage, navigator, location, history, URLSearchParams, setTimeout, clearTimeout);
  const calls = { onOpen: [], onChange: [], switchCity: [] };
  const instance = window.ArkTrips.mount({
    root,
    onOpen(id) {
      calls.onOpen.push(id);
      if (onOpen) onOpen(id);
    },
    onChange() {
      calls.onChange.push(1);
      if (onChange) onChange();
    },
    onSwitchCity: noSwitch
      ? undefined
      : function (cityId) {
          calls.switchCity.push(cityId);
          if (onSwitchCity) return onSwitchCity(cityId);
          return true;
        },
  });
  return { instance, root, doc, storage, calls, location };
}

const STORES_SH = [
  {
    id: 'store-sh-001',
    name: '三月兽（百联ZX店）',
    mall: '百联ZX创趣场',
    floor: '1F',
    address: '上海市黄浦区南京东路340号',
    latitude: 31.237,
    longitude: 121.483,
  },
];
const STORES_BJ = [
  {
    id: 'store-bj-001',
    name: '北京店',
    mall: '朝阳大悦城',
    floor: '5F',
    address: '北京市朝阳区',
    latitude: 39.924,
    longitude: 116.518,
  },
];
const STORES_SZ = [
  {
    id: 'store-sz-001',
    name: '深圳店',
    mall: '深圳万象城',
    floor: '2F',
    address: '深圳市罗湖区',
    latitude: 22.54,
    longitude: 114.11,
  },
];
const CITIES = [
  { id: 'shanghai', name: '上海' },
  { id: 'beijing', name: '北京' },
  { id: 'shenzhen', name: '深圳' },
];

function findFocus(root, key) {
  return root.querySelectorAll('[data-focus]').find((n) => n.getAttribute('data-focus') === key) || null;
}
function clickFocus(root, key) {
  const node = findFocus(root, key);
  assert.ok(node, `找不到按钮 ${key}`);
  node.click();
  return node;
}
function savedMap(storage) {
  return JSON.parse(storage.map.get('arkmap.trips.v1') || '{"cities":{}}').cities;
}

test('上海 0 收藏、北京 1 已存：上海面板显示北京入口，不自动切城，北京门店直接可见可打开', () => {
  const storage = makeStorage({
    'arkmap.trips.v1': JSON.stringify({
      version: 1,
      cities: { beijing: { favorites: ['store-bj-001'], route: ['store-bj-001'] } },
    }),
  });
  const { instance, root, calls } = loadTrips({ storage });
  instance.setCities(CITIES);
  instance.update('shanghai', STORES_SH);
  // 打开面板不自动切城
  instance.open('favorites');
  assert.equal(calls.switchCity.length, 0, '打开面板不得自动切城');
  assert.ok(root.textContent.includes('当前城市还没有收藏门店'.slice(0, 4)) || root.querySelector('.trips-empty'));
  const panelSub = root.querySelector('.trips-panel-sub');
  assert.match(panelSub.textContent, /上海/);
  assert.match(panelSub.textContent, /0/);
  // 其他城市仅按可信清单展示，带数量与明确按钮
  const other = root.querySelector('.trips-other');
  assert.ok(other, '应显示其他城市入口');
  assert.match(other.textContent, /北京/);
  assert.match(other.textContent, /收藏 1 · 路线 1/);
  const btn = findFocus(root, 'city-switch:beijing');
  assert.ok(btn, '应有 切换到北京查看 按钮');
  assert.match(btn.textContent, /切换到北京查看/);
  // 不自动加载/写入他城状态
  assert.deepEqual(savedMap(storage), { beijing: { favorites: ['store-bj-001'], route: ['store-bj-001'] } });

  // 点击切换：回调收到 beijing，后续 guide 调用 update 后用户仍看到北京面板与门店
  clickFocus(root, 'city-switch:beijing');
  assert.deepEqual(calls.switchCity, ['beijing']);
  instance.update('beijing', STORES_BJ);
  assert.ok(root.querySelector('.trips-panel'), '切换后标签面板保持打开');
  assert.match(root.querySelector('.trips-panel-sub').textContent, /北京/);
  assert.match(root.querySelector('.trips-panel-sub').textContent, /1/);
  const row = root.querySelector('.trips-row');
  assert.ok(row, '北京已存门店应直接可见');
  assert.equal(row.getAttribute('data-store-id'), 'store-bj-001');
  // 上海已无其他城市入口（上海无数据）
  assert.equal(root.querySelector('.trips-other'), null);
  // 直接查看详情
  clickFocus(root, 'fav-open:store-bj-001');
  assert.deepEqual(calls.onOpen, ['store-bj-001']);
  // 原城列表未被写入
  assert.deepEqual(savedMap(storage).shanghai, undefined);
});

test('无城市混写：切城后只显示他城数据；原城列表/导入/分享不写入他城', () => {
  const storage = makeStorage();
  const { instance, root, calls, location } = loadTrips({ storage, search: '?city=shanghai&route=store-sh-001' });
  instance.setCities(CITIES);
  instance.update('shanghai', STORES_SH);
  // 上海路线分享预览处于打开前状态
  assert.ok(root.querySelector('.trips-notice'), 'route 参数提示存在');
  instance.toggleFavorite('store-sh-001');
  instance.toggleStop('store-sh-001');
  instance.open('route');
  // 打开导入框并输入上海的路线
  clickFocus(root, 'import-toggle');
  assert.ok(findFocus(root, 'import-text'));
  // 切到北京：丢弃上海导入/分享状态，不写入北京
  instance.update('beijing', STORES_BJ);
  assert.equal(calls.switchCity.length, 0);
  assert.equal(instance.hasFavorite('store-sh-001'), false, '北京下不可见上海收藏');
  assert.equal(instance.hasStop('store-sh-001'), false);
  assert.equal(findFocus(root, 'import-text'), null, '切城后不保留导入框');
  // 原 URL 的 route 参数属于上海：切城后只提示不匹配，不写入北京
  if (root.querySelector('.trips-notice')) {
    assert.ok(root.querySelector('.trips-notice').textContent.includes('没有当前城市的可用门店'));
  }
  assert.equal(instance.hasStop('store-bj-001'), false);
  assert.deepEqual(savedMap(storage), {
    shanghai: { favorites: ['store-sh-001'], route: ['store-sh-001'] },
  });
  // 北京只有空态与上海入口
  instance.open('favorites');
  assert.match(root.querySelector('.trips-panel-sub').textContent, /北京.*0/);
  const other = root.querySelector('.trips-other');
  assert.match(other.textContent, /上海/);
  assert.match(other.textContent, /收藏 1 · 路线 1/);
  // 北京列表不渲染上海门店
  assert.equal(root.querySelectorAll('.trips-row').length, 0);
  // URL 中的 city 由 guide.js 负责（仅确认 trips 未改动 search 的 city）
  assert.match(location.search, /city=shanghai/);
});

test('可信城市 ID 清单：未在清单中的城市 ID 不展示不入按钮，恶意名称按纯文本转义', () => {
  const storage = makeStorage({
    'arkmap.trips.v1': JSON.stringify({
      version: 1,
      cities: {
        beijing: { favorites: ['store-bj-001'], route: [] },
        shenzhen: { favorites: ['store-sz-001'], route: [] },
        evilcity: { favorites: ['store-x-001'], route: ['store-x-001'] },
      },
    }),
  });
  const { instance, root } = loadTrips({ storage });
  instance.setCities([
    { id: 'shanghai', name: '上海' },
    { id: 'beijing', name: '<img src=x onerror=alert(1)>' },
    // 未提供 shenzhen / evilcity
  ]);
  instance.update('shanghai', STORES_SH);
  instance.open('favorites');
  const section = root.querySelector('.trips-other');
  assert.ok(section);
  const items = section.querySelectorAll('.trips-other-item');
  assert.equal(items.length, 1, '只展示可信城市 ID 清单中的记录');
  assert.equal(items[0].getAttribute('data-city'), 'beijing');
  // 名称以文本节点呈现，DOM 中无 img 注入
  assert.equal(section.querySelectorAll('img').length, 0);
  assert.ok(section.textContent.includes('<img src=x onerror=alert(1)>'), '纯文本显示');
  // 无 shenzhen / evilcity 入口
  assert.equal(findFocus(root, 'city-switch:shenzhen'), null);
  assert.equal(findFocus(root, 'city-switch:evilcity'), null);
  // 空清单时无入口
  const b = loadTrips({ storage });
  b.instance.setCities([]);
  b.instance.update('shanghai', STORES_SH);
  b.instance.open('favorites');
  assert.equal(b.root.querySelector('.trips-other'), null);
});

test('无其他数据或不存在其他数据：不显示其他城市区块；本城收藏不被计入其他城市', () => {
  const storage = makeStorage();
  const { instance, root } = loadTrips({ storage });
  instance.setCities(CITIES);
  instance.update('shanghai', STORES_SH);
  instance.open('favorites');
  assert.equal(root.querySelector('.trips-other'), null);
  instance.open('route');
  assert.equal(root.querySelector('.trips-other'), null);
  instance.toggleFavorite('store-sh-001');
  instance.open('favorites');
  assert.equal(root.querySelector('.trips-other'), null, '本城数据不得出现在其他城市区块');
  assert.deepEqual(savedMap(storage), { shanghai: { favorites: ['store-sh-001'], route: [] } });
});

test('删除与清空按城市隔离：上海清空不影响北京，删除北京收藏不影响上海', () => {
  const storage = makeStorage({
    'arkmap.trips.v1': JSON.stringify({
      version: 1,
      cities: {
        shanghai: { favorites: ['store-sh-001'], route: ['store-sh-001'] },
        beijing: { favorites: ['store-bj-001'], route: ['store-bj-001'] },
      },
    }),
  });
  const { instance, root } = loadTrips({ storage });
  instance.setCities(CITIES);
  instance.update('shanghai', STORES_SH);
  instance.open('route');
  // 清除上海路线
  clickFocus(root, 'clear-route');
  clickFocus(root, 'confirm-ok');
  assert.equal(instance.hasStop('store-sh-001'), false);
  assert.deepEqual(savedMap(storage), {
    shanghai: { favorites: ['store-sh-001'], route: [] },
    beijing: { favorites: ['store-bj-001'], route: ['store-bj-001'] },
  });
  // 北京路线不在本城渲染；切到北京仍完整
  instance.open('favorites');
  clickFocus(root, 'fav-remove:store-sh-001');
  assert.deepEqual(savedMap(storage), {
    beijing: { favorites: ['store-bj-001'], route: ['store-bj-001'] },
  });
  // 切换北京后删北京收藏，不影响已删空的上海/列表
  instance.update('beijing', STORES_BJ);
  instance.open('favorites');
  clickFocus(root, 'fav-remove:store-bj-001');
  assert.deepEqual(savedMap(storage).beijing, { favorites: [], route: ['store-bj-001'] });
  // 其他城市入口仍显示北京？当前是北京：显示上海？已无数据，不显示
  assert.equal(root.querySelector('.trips-other'), null);
});

test('切换城市不触发导入/分享状态写入，也不清空他城数据', () => {
  const storage = makeStorage({
    'arkmap.trips.v1': JSON.stringify({
      version: 1,
      cities: { beijing: { favorites: ['store-bj-001'], route: ['store-bj-001'] } },
    }),
  });
  let switched = null;
  const { instance, root, calls, location } = loadTrips({
    storage,
    search: '?city=shanghai&route=store-sh-001',
    onSwitchCity(cityId) {
      switched = cityId;
      return true;
    },
  });
  instance.setCities(CITIES);
  instance.update('shanghai', STORES_SH);
  // 上海：URL 上的 route 参数属于上海，与当前 stores 匹配为 store-sh-001
  assert.ok(root.querySelector('.trips-notice'));
  instance.open('favorites');
  clickFocus(root, 'city-switch:beijing');
  assert.equal(switched, 'beijing');
  // 切换时已清除 route 参数，不带原城路线到新城市
  assert.equal(location.search.includes('route='), false, '切城应移除原城 route 参数');
  // 回调（由 guide 在 load 完成后调用 update）
  instance.update('beijing', STORES_BJ);
  assert.equal(root.querySelector('.trips-notice'), null, '切城后不自动触发分享导入');
  assert.equal(instance.hasFavorite('store-bj-001'), true);
  assert.equal(instance.hasStop('store-bj-001'), true);
  // 北京数据未被原城覆盖
  assert.deepEqual(savedMap(storage), {
    beijing: { favorites: ['store-bj-001'], route: ['store-bj-001'] },
  });
  // 未提供 onSwitchCity 时给出提示，不切城
  const b = loadTrips({ storage, noSwitch: true });
  b.instance.setCities(CITIES);
  b.instance.update('shanghai', STORES_SH);
  b.instance.open('favorites');
  clickFocus(b.root, 'city-switch:beijing');
  assert.ok(b.root.textContent.includes('请使用页面上的城市选择'));
});

test('guide.js 对接与安全约束：调用 setCities，onSwitchCity 复用 switchCity', () => {
  assert.match(GUIDE_JS, /state\.trips\.setCities\(state\.cities\)/);
  assert.match(GUIDE_JS, /onSwitchCity:\s*function\s*\(cityId\)/);
  assert.match(GUIDE_JS, /switchCity\(cityId, \{ push: true \}\)/);
  // 未改动目标外能力
  assert.ok(GUIDE_JS.includes('function openNationalResult('));
  assert.ok(GUIDE_JS.includes('function closeDetail('));
  // 320px 兼容与安全 CSS
  assert.match(CSS, /\.trips-other-item \.trips-btn\s*\{[^}]*flex:\s*1 1 100%/s);
  assert.ok(!/innerHTML|outerHTML|insertAdjacentHTML/.test(SOURCE));
});
