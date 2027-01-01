import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const JS_PATH = path.join(ROOT, 'review/guide-trips.js');
const SOURCE = fs.readFileSync(JS_PATH, 'utf8');
const STORE_BJ018 = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/stores/store-bj-018.json'), 'utf8'));
const AREA_HINT = '位置为大致区域，到附近后请按地址查找';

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
    this.dispatchEvent({
      type: 'click',
      preventDefault() {
        this.defaultPrevented = true;
      },
      stopPropagation() {
        this._stopped = true;
      },
    });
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

function loadTrips({ storage = makeStorage(), search = '' } = {}) {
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
  const navigator = {
    clipboard: {
      writeText() {
        return Promise.resolve();
      },
    },
  };
  const window = {
    localStorage: storage,
    location,
    history,
    navigator,
    document: doc,
  };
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
  const instance = window.ArkTrips.mount({ root });
  return { instance, root, doc, storage };
}

function findFocus(root, key) {
  return root.querySelectorAll('[data-focus]').find((n) => n.getAttribute('data-focus') === key) || null;
}

function routeRow(root, id) {
  return root.querySelectorAll('.trips-row').find((n) => n.getAttribute('data-store-id') === id) || null;
}

test('新店 store-bj-018（area）：路线页高德导航旁显示精简大致区域提示，导航地址不变', () => {
  assert.equal(STORE_BJ018.id, 'store-bj-018');
  assert.equal(STORE_BJ018.coordinate_precision, 'area');
  const { instance, root, storage } = loadTrips();
  instance.update('beijing', [STORE_BJ018]);
  assert.equal(instance.toggleStop('store-bj-018'), true);
  instance.open('route');

  const nav = findFocus(root, 'stop-nav:store-bj-018');
  assert.ok(nav, '路线站点应保留直接导航入口');
  const pos = encodeURIComponent(STORE_BJ018.longitude + ',' + STORE_BJ018.latitude);
  assert.equal(
    nav.href,
    'https://uri.amap.com/marker?position=' +
      pos +
      '&name=' +
      encodeURIComponent(STORE_BJ018.name) +
      '&src=arkmap&coordinate=gaode&callnative=1'
  );

  const row = routeRow(root, 'store-bj-018');
  assert.ok(row);
  const hints = row.querySelectorAll('.trips-nav-area-hint');
  assert.equal(hints.length, 1, '路线页每个 area 站点只应显示一条提示');
  const hint = hints[0];
  assert.equal(hint.textContent, AREA_HINT);
  assert.equal(hint.parentNode, nav.parentNode, '提示应与导航入口位于同一操作区');
  assert.ok(
    nav.parentNode.childNodes.indexOf(hint) > nav.parentNode.childNodes.indexOf(nav),
    '提示应紧邻导航入口显示'
  );
  assert.equal(nav.getAttribute('aria-hidden'), null);
  assert.equal(hint.getAttribute('aria-hidden'), null, '提示为可见文本，不应从辅助技术隐藏');

  const saved = JSON.parse(storage.map.get('arkmap.trips.v1'));
  assert.deepEqual(saved, {
    version: 1,
    cities: { beijing: { favorites: [], route: ['store-bj-018'] } },
  });
});

test('其他精度阴性：store / mall / 缺失或非法精度均不显示大致区域提示', () => {
  const stores = [
    { id: 'store-bj-101', name: '精确店', mall: '商场A', floor: '1F', address: '地址A', latitude: 39.9, longitude: 116.4, coordinate_precision: 'store' },
    { id: 'store-bj-102', name: '商场店', mall: '商场B', floor: '2F', address: '地址B', latitude: 39.91, longitude: 116.41, coordinate_precision: 'mall' },
    { id: 'store-bj-103', name: '旧数据店', mall: '商场C', floor: '3F', address: '地址C', latitude: 39.92, longitude: 116.42 },
    { id: 'store-bj-104', name: '异常精度店', mall: '商场D', floor: '4F', address: '地址D', latitude: 39.93, longitude: 116.43, coordinate_precision: 'area-extra' },
  ];
  const { instance, root } = loadTrips();
  instance.update('beijing', stores);
  stores.forEach((s) => assert.equal(instance.toggleStop(s.id), true));
  instance.open('route');

  for (const s of stores) {
    const nav = findFocus(root, 'stop-nav:' + s.id);
    assert.ok(nav, `${s.id} 应有导航入口`);
    const row = routeRow(root, s.id);
    assert.ok(row);
    assert.equal(row.querySelectorAll('.trips-nav-area-hint').length, 0, `${s.id} 不应显示区域提示`);
  }
  assert.equal(root.querySelectorAll('.trips-nav-area-hint').length, 0);
});

test('旧路线恢复：既存路线与顺序保留，仅 area 站点出现提示', () => {
  const storage = makeStorage({
    'arkmap.trips.v1': JSON.stringify({
      version: 1,
      cities: { beijing: { favorites: ['store-bj-001'], route: ['store-bj-001', 'store-bj-018'] } },
    }),
  });
  const stores = [
    { id: 'store-bj-001', name: '旧路线店', mall: '朝阳大悦城', floor: '5F', address: '北京市朝阳区', latitude: 39.924, longitude: 116.518 },
    STORE_BJ018,
  ];
  const { instance, root, storage: store } = loadTrips({ storage });
  instance.update('beijing', stores);
  instance.open('route');

  const order = root.querySelectorAll('.trips-row').map((r) => r.getAttribute('data-store-id'));
  assert.deepEqual(order, ['store-bj-001', 'store-bj-018']);
  assert.equal(routeRow(root, 'store-bj-001').querySelectorAll('.trips-nav-area-hint').length, 0);
  assert.equal(routeRow(root, 'store-bj-018').querySelectorAll('.trips-nav-area-hint').length, 1);
  assert.ok(findFocus(root, 'stop-nav:store-bj-001'));
  assert.ok(findFocus(root, 'stop-nav:store-bj-018'));
  assert.equal(instance.hasFavorite('store-bj-001'), true);
  assert.deepEqual(JSON.parse(store.map.get('arkmap.trips.v1')).cities.beijing, {
    favorites: ['store-bj-001'],
    route: ['store-bj-001', 'store-bj-018'],
  });
});
