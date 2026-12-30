import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const JS_PATH = path.join(ROOT, 'review/guide-map.js');
const CSS_PATH = path.join(ROOT, 'review/guide-map.css');
const SOURCE = fs.readFileSync(JS_PATH, 'utf8');
const CSS = fs.readFileSync(CSS_PATH, 'utf8');
const CITIES = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/cities.json'), 'utf8'));

// ---------- 最小 DOM 模拟（仅覆盖 guide-map.js 用到的 API） ----------
function createDom() {
  const doc = {
    _active: null,
    _stageRect: { left: 0, top: 0, width: 800, height: 500 },
    get activeElement() {
      return doc._active || doc.body;
    },
    createElement(tag) {
      return new El(tag, doc);
    },
    createElementNS(ns, tag) {
      return new El(tag, doc);
    },
    createTextNode(text) {
      const n = new El('#text', doc);
      n._text = String(text);
      return n;
    },
    body: null,
  };
  doc.body = new El('body', doc);

  function El(tag, owner) {
    this.tagName = String(tag).toUpperCase();
    this.ownerDocument = owner;
    this.childNodes = [];
    this.parentNode = null;
    this.attrs = Object.create(null);
    this.listeners = Object.create(null);
    this.style = {};
    this._text = '';
    this.type = '';
    this.title = '';
    this.scrollTop = 0;
    this.clientHeight = 0;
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
  Object.defineProperty(proto, 'isConnected', {
    get() {
      let n = this;
      while (n) {
        if (n === this.ownerDocument.body) return true;
        n = n.parentNode;
      }
      return false;
    },
  });
  Object.defineProperty(proto, 'textContent', {
    get() {
      if (!this.childNodes.length) return this._text;
      return this.childNodes.map((c) => c.textContent).join('');
    },
    set(v) {
      for (const c of this.childNodes) c.parentNode = null;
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
    if (!event.target) event.target = this;
    if (!event.preventDefault) {
      event.preventDefault = function () {
        event.defaultPrevented = true;
      };
    }
    if (!event.stopPropagation) {
      event.stopPropagation = function () {
        event._stopped = true;
      };
    }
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
    this.dispatchEvent({ type: 'click' });
  };
  proto.focus = function () {
    if (this.disabled) return;
    this.ownerDocument._active = this;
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
        if (c.tagName !== '#TEXT' && c.matches(selector)) out.push(c);
        walk(c);
      }
    };
    walk(this);
    return out;
  };
  proto.querySelector = function (selector) {
    return this.querySelectorAll(selector)[0] || null;
  };
  proto.getBoundingClientRect = function () {
    if (this.className.split(/\s+/).includes('am-stage')) {
      const r = this.ownerDocument._stageRect;
      return { left: r.left, top: r.top, width: r.width, height: r.height, right: r.left + r.width, bottom: r.top + r.height };
    }
    return { left: 0, top: 0, width: 0, height: 0, right: 0, bottom: 0 };
  };

  function matchSimple(node, sel) {
    let rest = sel;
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
      if (node.getAttribute('id') !== id) return false;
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

function loadMap({ width = 800, height = 500 } = {}) {
  const { doc } = createDom();
  doc._stageRect = { left: 0, top: 0, width, height };
  const container = doc.createElement('div');
  container.className = 'map-canvas';
  doc.body.appendChild(container);
  const window = {
    addEventListener() {},
    removeEventListener() {},
  };
  const run = new Function(
    'window',
    'document',
    'ResizeObserver',
    SOURCE
  );
  run(window, doc, undefined);
  const selected = [];
  const map = window.ArkMap.mount(container, (id) => selected.push(id));
  return {
    map,
    container,
    doc,
    selected,
    root: container.querySelector('.am-root'),
    marks: () => container.querySelectorAll('.am-mark'),
    pop: () => container.querySelector('.am-pop'),
    fire(node, type, extra) {
      const ev = Object.assign({ type }, extra || {});
      ev.target = node;
      ev.preventDefault = () => {
        ev.defaultPrevented = true;
      };
      ev.stopPropagation = () => {
        ev._stopped = true;
      };
      node.dispatchEvent(ev);
      return ev;
    },
  };
}

function markPos(mark) {
  const m = /translate\(([-\d.]+)\s+([-\d.]+)\)/.exec(mark.getAttribute('transform') || '');
  assert.ok(m, '点位应有 translate 变换');
  return { x: Number(m[1]), y: Number(m[2]) };
}

function markSum(root) {
  return root
    .querySelectorAll('.am-mark')
    .reduce((sum, m) => sum + Number(m.getAttribute('data-count') || 1), 0);
}

function synthStores(city, count, bounds, seed) {
  const [west, south, east, north] = bounds;
  let s = seed;
  const rnd = () => {
    s = (s * 1103515245 + 12345) % 2147483648;
    return s / 2147483648;
  };
  const out = [];
  for (let i = 0; i < count; i++) {
    const lon = west + (east - west) * (0.15 + rnd() * 0.7);
    const lat = south + (north - south) * (0.15 + rnd() * 0.7);
    out.push({
      id: `store-${city.prefix}-${String(i + 1).padStart(3, '0')}`,
      name: `合成店${i + 1}（商圈${i % 10}店）`,
      mall: `商圈${i % 10}`,
      floor: `${(i % 4) + 1}F`,
      city: city.id,
      city_name: city.name,
      latitude: lat,
      longitude: lon,
    });
  }
  return out;
}

function compactBounds(real) {
  const [west, south, east, north] = real.bounds;
  return [west, south, east, north];
}

// 真实上海数据：优先使用仓库当前已跟踪的 review/data/overview.json（旧渠道公开门店）。
function loadRealShanghaiStores() {
  const file = path.join(ROOT, 'review/data/overview.json');
  const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
  return Array.isArray(raw.visible_stores) ? raw.visible_stores : [];
}

// ---------- 源码契约 ----------
test('移除地图内联 20 城硬编码并保留 ArkMap 公开接口', () => {
  for (const forbidden of [
    /CITY_DEFAULTS/,
    /CITY_BY_ID/,
    /CITY_BY_NAME/,
    /\b(beijing|shenzhen|guangzhou|chengdu|hangzhou|nanjing|wuhan|chongqing|tianjin|changsha|zhengzhou|qingdao|jinan|shenyang|xiamen|fuzhou|kunming)\b/,
    /\b120\.85\b/,
    /\b115\.42\b/,
    /\b113\.75\b/,
    /\b104\.88\b/,
  ]) {
    assert.doesNotMatch(SOURCE, forbidden, `guide-map.js 不应含城市数据硬编码：${forbidden}`);
  }
  assert.match(SOURCE, /global\.ArkMap\s*=\s*\{\s*mount:\s*mount\s*\}/);
  assert.match(SOURCE, /function\s+mount\s*\(\s*container\s*,\s*onSelect\s*\)/);
  assert.match(SOURCE, /function\s+update\s*\(\s*stores\s*,\s*activeId\s*,\s*cityMeta\s*\)/);
  assert.match(SOURCE, /return\s*\{[\s\S]*?update:\s*update[\s\S]*?destroy:/);
  assert.doesNotMatch(SOURCE, /innerHTML|outerHTML|insertAdjacentHTML|document\.write/);
  // 只有旧上海数据兼容的最小白名单（id/name），不含任何边界或第二座城市。
  const names = SOURCE.match(/LEGACY_CITY\s*=\s*\{[^}]*\}/);
  assert.ok(names);
  assert.match(names[0], /shanghai/);
  assert.match(names[0], /上海/);
  assert.doesNotMatch(names[0], /bounds/);
  // CSS 仍保留上海水系样式与通用点位样式。
  for (const cls of ['.am-root', '.am-mark', '.am-pop', '.am-river-hp', '.am-river-sz', '.am-region', '.am-legend-water']) {
    assert.ok(CSS.includes(cls), `缺少样式 ${cls}`);
  }
});

// ---------- 旧上海真实数据兼容 ----------
test('上海真实门店：无 cityMeta 旧调用仍按上海风格渲染水系与区域，门店全部可见', () => {
  const stores = loadRealShanghaiStores();
  assert.ok(stores.length > 0, '应能读取到真实上海门店');
  for (const s of stores) {
    assert.equal(s.city, 'shanghai');
    assert.ok(Number.isFinite(s.latitude) && Number.isFinite(s.longitude));
  }
  const h = loadMap();
  h.map.update(stores, null);
  const root = h.root;
  assert.equal(root.getAttribute('aria-label'), '上海门店分布示意图');
  assert.equal(root.getAttribute('data-city'), 'shanghai');
  assert.equal(root.querySelectorAll('.am-river-hp').length, 1);
  assert.equal(root.querySelectorAll('.am-river-sz').length, 1);
  assert.equal(root.querySelectorAll('.am-water-name').length, 3);
  assert.ok(root.querySelectorAll('.am-region').length > 0);
  assert.equal(root.querySelector('.am-legend-water').hidden, false);
  assert.equal(markSum(root), stores.length);
  assert.equal(h.pop().hidden, true);
  const marks = h.marks();
  assert.ok(marks.length > 0 && marks.length < stores.length, '同一商场应合并为聚合点');
  for (const m of marks) {
    const p = markPos(m);
    assert.ok(p.x >= 0 && p.x <= 800 && p.y >= 0 && p.y <= 500, `点位应在视图内：${JSON.stringify(p)}`);
  }
});

test('上海真实门店：旧调用与仅按门店 city 推断一致，兼容空上海', () => {
  const stores = loadRealShanghaiStores();
  const h = loadMap();
  h.map.update(stores, null);
  const withRivers = h.root.querySelectorAll('.am-river-hp,.am-river-sz').length;
  assert.equal(withRivers, 2);
  // 清空门店且仍无 cityMeta：按旧上海空态处理，不崩溃。
  h.map.update([], null);
  assert.equal(h.marks().length, 0);
  assert.equal(h.root.querySelector('.am-empty').hidden, false);
  assert.equal(h.root.querySelectorAll('.am-river-hp,.am-river-sz').length, 2);
});

// ---------- 合成多城 ----------
test('合成多城：按传入 cityMeta 与真实点集缩放，非上海不渲染任何上海地标', () => {
  const city = CITIES.find((c) => c.id !== 'shanghai');
  const stores = synthStores(city, 40, city.bounds, 7);
  const meta = { id: city.id, name: city.name, bounds: compactBounds(city) };

  const h = loadMap();
  h.map.update(stores, null, meta);
  const root = h.root;
  assert.equal(root.getAttribute('data-city'), city.id);
  assert.equal(root.getAttribute('aria-label'), `${city.name}门店分布示意图`);
  assert.equal(root.querySelectorAll('.am-river-hp,.am-river-sz').length, 0);
  assert.equal(root.querySelectorAll('.am-water-name').length, 0);
  assert.equal(root.querySelectorAll('.am-region').length, 0);
  assert.equal(root.querySelector('.am-legend-water').hidden, true);
  assert.equal(markSum(root), 40);
  assert.ok(root.querySelector('.am-grid').querySelectorAll('path').length > 0, '通用网格仍渲染');

  const marks = h.marks();
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const m of marks) {
    const p = markPos(m);
    assert.ok(Number.isFinite(p.x) && Number.isFinite(p.y));
    assert.ok(p.x >= 0 && p.x <= 800 && p.y >= 0 && p.y <= 500);
    minX = Math.min(minX, p.x);
    maxX = Math.max(maxX, p.x);
    minY = Math.min(minY, p.y);
    maxY = Math.max(maxY, p.y);
  }
  assert.ok(maxX - minX > 200 && maxY - minY > 120, '点集应铺开在视图内，说明按实际点范围自适应缩放');

  // 显式 meta 优先于门店自带 city：即使旧数据带 shanghai，也必须按传入 meta 渲染。
  const shStores = loadRealShanghaiStores();
  const other = CITIES.find((c) => c.id !== 'shanghai');
  const otherStores = synthStores(other, 12, other.bounds, 9);
  h.map.update(otherStores, null, { id: 'invented-city', name: '合成城', bounds: [0, 0, 0.5, 0.5] });
  assert.equal(root.getAttribute('aria-label'), '合成城门店分布示意图');
  assert.equal(root.getAttribute('data-city'), 'invented-city');
  assert.equal(root.querySelectorAll('.am-river-hp,.am-river-sz,.am-region,.am-water-name').length, 0);
  assert.equal(markSum(root), 12);

  // 只有 store.city 推断（无 meta）：北京等城市同样不得出现上海地标。
  const bj = CITIES.find((c) => c.id === 'beijing');
  const bjStores = synthStores(bj, 8, bj.bounds, 13);
  h.map.update(bjStores, null);
  assert.equal(root.getAttribute('data-city'), 'beijing');
  assert.equal(root.getAttribute('aria-label'), '北京门店分布示意图');
  assert.equal(root.querySelectorAll('.am-river-hp,.am-river-sz,.am-region,.am-water-name').length, 0);
  // 传回上海真实数据必须恢复上海地标。
  h.map.update(shStores, null);
  assert.equal(root.querySelectorAll('.am-river-hp,.am-river-sz').length, 2);
  assert.ok(root.querySelectorAll('.am-region').length > 0);
});

test('缩放范围来自 cityMeta.bounds 与点集：不同 bounds 改变点位分布；空数据不误用上海范围', () => {
  const city = CITIES.find((c) => c.id === 'shenzhen') || CITIES[1];
  const small = { id: city.id, name: city.name, bounds: [116.3, 39.8, 116.5, 40.0] };
  const large = { id: city.id, name: city.name, bounds: [115.4, 39.4, 117.5, 41.1] };
  const points = [];
  for (let i = 0; i < 6; i++) {
    points.push({
      id: `store-p-${i}`,
      name: `点${i}`,
      city: city.id,
      latitude: 39.9 + i * 0.004,
      longitude: 116.4 + i * 0.004,
    });
  }
  const h = loadMap();
  const spread = () => {
    const marks = h.marks();
    assert.equal(marks.length, 6, '点间距大于聚类阈值时应各自独立');
    const ps = marks.map(markPos);
    const xs = ps.map((p) => p.x);
    const ys = ps.map((p) => p.y);
    return Math.max(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys));
  };
  h.map.update(points, null, small);
  const smallSpread = spread();
  h.map.update(points, null, large);
  const largeSpread = spread();
  assert.ok(smallSpread > 0 && largeSpread > 0);
  assert.ok(smallSpread > largeSpread * 1.5, `bounds 应影响投影缩放：${smallSpread} vs ${largeSpread}`);

  // 非上海空城市：无 bounds 时不得落回上海地标/上海范围。
  h.map.update([], null, { id: 'invented-city', name: '合成城' });
  assert.equal(h.marks().length, 0);
  assert.equal(h.root.querySelector('.am-empty').hidden, false);
  assert.equal(h.root.querySelectorAll('.am-river-hp,.am-river-sz,.am-region,.am-water-name').length, 0);
  assert.equal(h.root.querySelector('.am-legend-water').hidden, true);
  // 非上海空城市带 bounds 也不得出现上海地标。
  h.map.update([], null, { id: city.id, name: city.name, bounds: city.bounds });
  assert.equal(h.root.querySelectorAll('.am-river-hp,.am-river-sz,.am-region,.am-water-name').length, 0);
});

test('单点、非法坐标、活动门店选中与回调：接口健壮且只渲染有效点', () => {
  const h = loadMap();
  const city = CITIES.find((c) => c.id !== 'shanghai');
  const meta = { id: city.id, name: city.name, bounds: city.bounds };
  h.map.update(
    [
      { id: 'store-one', name: '单店', city: city.id, latitude: 39.9, longitude: 116.4 },
      { id: 'store-bad', name: '坏点', city: city.id, latitude: 'x', longitude: 116.4 },
      { id: 'store-oob', name: '越界', city: city.id, latitude: 100, longitude: 200 },
    ],
    'store-one',
    meta
  );
  const marks = h.marks();
  assert.equal(marks.length, 1);
  assert.equal(marks[0].getAttribute('data-store-id'), 'store-one');
  assert.equal(marks[0].getAttribute('data-count'), '1');
  assert.ok(marks[0].className.split(/\s+/).includes('am-active'));
  h.fire(marks[0], 'click');
  assert.deepEqual(h.selected, ['store-one']);

  // 聚合点键盘打开弹层：Enter 打开并聚焦首项，Escape 关闭并归还焦点。
  const same = Array.from({ length: 30 }, (_, i) => ({
    id: `store-dense-${i}`,
    name: `密集店${i}（密集广场店）`,
    mall: '密集广场',
    floor: `${(i % 4) + 1}F`,
    city: city.id,
    latitude: 39.9042,
    longitude: 116.4074,
  }));
  h.map.update(same, null, meta);
  const cluster = h.marks()[0];
  assert.equal(h.marks().length, 1, '同坐标 30 店应合并为一个聚合点');
  assert.ok(cluster.className.split(/\s+/).includes('am-mark-cluster'));
  assert.equal(cluster.getAttribute('data-count'), '30');
  assert.match(cluster.getAttribute('aria-label'), /共 30 家门店/);
  cluster.focus();
  h.fire(cluster, 'keydown', { key: 'Enter' });
  const pop = h.pop();
  assert.equal(pop.hidden, false);
  const items = pop.querySelectorAll('.am-pop-item');
  assert.equal(items.length, 30);
  assert.ok(h.doc.activeElement === items[0], '打开弹层后聚焦首项');
  h.fire(items[0], 'keydown', { key: 'ArrowDown' });
  assert.ok(h.doc.activeElement === items[1], '弹层内方向键移动');
  h.fire(items[1], 'keydown', { key: 'End' });
  assert.ok(h.doc.activeElement === items[29]);
  h.fire(items[29], 'keydown', { key: 'ArrowLeft' });
  h.fire(items[29], 'keydown', { key: 'Escape' });
  assert.equal(pop.hidden, true);
  assert.ok(h.doc.activeElement === cluster, 'Escape 关闭后焦点归还聚合点');

  // 弹层中选中门店：回调 onSelect 触发并更新活动态。
  h.fire(cluster, 'click');
  const item = pop.querySelector('.am-pop-item[data-store-id="store-dense-7"]');
  assert.ok(item);
  item.click();
  assert.equal(h.selected[h.selected.length - 1], 'store-dense-7');
  assert.equal(pop.hidden, true);
});

test('密集点避让与键盘方向导航：点位不重叠且不越界，方向键在点位间移动焦点', () => {
  const city = CITIES.find((c) => c.id !== 'shanghai');
  const meta = { id: city.id, name: city.name, bounds: city.bounds };
  // 4 列 x 3 行网格，间距大于 CLUSTER_EPS，确保不聚合。
  const stores = [];
  for (let r = 0; r < 3; r++) {
    for (let c = 0; c < 4; c++) {
      stores.push({
        id: `store-g-${r}-${c}`,
        name: `网格店${r}-${c}`,
        mall: `网格${r}-${c}`,
        city: city.id,
        latitude: 31.2 + r * 0.004,
        longitude: 121.4 + c * 0.004,
      });
    }
  }
  const h = loadMap({ width: 640, height: 400 });
  h.map.update(stores, null, meta);
  const marks = h.marks();
  assert.equal(marks.length, 12, '间距大于聚类的点应各自独立');
  const positions = marks.map(markPos);
  for (let i = 0; i < positions.length; i++) {
    assert.ok(positions[i].x >= 0 && positions[i].x <= 640, `x 在视图内：${positions[i].x}`);
    assert.ok(positions[i].y >= 0 && positions[i].y <= 400, `y 在视图内：${positions[i].y}`);
    for (let j = i + 1; j < positions.length; j++) {
      const d = Math.hypot(positions[i].x - positions[j].x, positions[i].y - positions[j].y);
      assert.ok(d >= 18, `点位中心间距应至少约一个点位直径：${d}`);
    }
  }
  // 从最左点按 ArrowRight，应聚焦 x 更大的点位。
  let leftIdx = 0;
  for (let i = 1; i < positions.length; i++) {
    if (positions[i].x < positions[leftIdx].x) leftIdx = i;
  }
  const leftMark = marks[leftIdx];
  leftMark.focus();
  h.fire(leftMark, 'keydown', { key: 'ArrowRight' });
  const focused = h.doc.activeElement;
  assert.ok(focused && focused.className.split(/\s+/).includes('am-mark'), '方向键应聚焦另一个点位');
  assert.ok(focused !== leftMark);
  assert.ok(markPos(focused).x > positions[leftIdx].x, 'ArrowRight 应朝向右侧点位');
});

test('缩放/平移重绘后保持点位焦点，按钮可用状态与复位正常', () => {
  const city = CITIES.find((c) => c.id !== 'shanghai');
  const meta = { id: city.id, name: city.name, bounds: city.bounds };
  const stores = synthStores(city, 20, city.bounds, 21);
  const h = loadMap();
  h.map.update(stores, null, meta);
  const root = h.root;
  const btnIn = root.querySelectorAll('.am-btn')[0];
  const btnOut = root.querySelectorAll('.am-btn')[1];
  const btnReset = root.querySelector('.am-btn-reset');
  assert.equal(btnOut.disabled, true);
  assert.equal(btnReset.disabled, true);

  const target = h.marks()[0];
  const targetId = target.getAttribute('data-cluster-id');
  target.focus();
  btnIn.click();
  assert.equal(btnIn.disabled, false);
  assert.equal(btnReset.disabled, false);
  const focusedAfterZoom = h.doc.activeElement;
  assert.ok(focusedAfterZoom && focusedAfterZoom.className.split(/\s+/).includes('am-mark'), '缩放重绘后焦点仍在点位');
  assert.equal(focusedAfterZoom.getAttribute('data-cluster-id'), targetId, '焦点恢复到同一聚合点');

  btnReset.click();
  assert.equal(btnOut.disabled, true);
  assert.equal(btnReset.disabled, true);
  const focusedAfterReset = h.doc.activeElement;
  assert.ok(focusedAfterReset && focusedAfterReset.className.split(/\s+/).includes('am-mark'), '复位重绘后焦点仍在点位');
  assert.equal(focusedAfterReset.getAttribute('data-cluster-id'), targetId, '复位后仍恢复到同一聚合点');
});

test('destroy 清理节点，mount 缺少容器时抛错', () => {
  const { doc } = createDom();
  const window = { addEventListener() {}, removeEventListener() {} };
  const run = new Function('window', 'document', 'ResizeObserver', SOURCE);
  run(window, doc, undefined);
  assert.throws(() => window.ArkMap.mount(null), /容器/);
  const container = doc.createElement('div');
  doc.body.appendChild(container);
  const map = window.ArkMap.mount(container);
  assert.equal(container.querySelectorAll('.am-root').length, 1);
  map.destroy();
  assert.equal(container.querySelectorAll('.am-root').length, 0);
});
