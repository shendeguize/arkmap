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
const GZ_FILES = ['store-gz-014', 'store-gz-015', 'store-gz-016', 'store-gz-024'];
const GZ_STORES = GZ_FILES.map((id) =>
  JSON.parse(fs.readFileSync(path.join(ROOT, 'data/stores', `${id}.json`), 'utf8'))
);

// 与 tests/guide-map.test.mjs 同构的最小 DOM 模拟，只覆盖弹层渲染路径。
function createDom() {
  const doc = {
    _active: null,
    _stageRect: { left: 0, top: 0, width: 375, height: 600 },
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
  Object.defineProperty(proto, 'lastChild', {
    get() {
      return this.childNodes[this.childNodes.length - 1] || null;
    },
  });
  Object.defineProperty(proto, 'textContent', {
    get() {
      if (this.tagName === '#TEXT') return this._text;
      return this.childNodes.map((c) => c.textContent).join('');
    },
    set(v) {
      this.childNodes = [];
      const n = new El('#text', this.ownerDocument);
      n._text = String(v);
      n.parentNode = this;
      this.childNodes.push(n);
    },
  });
  proto.innerHTML = '';
  proto.setAttribute = function (name, value) {
    this.attrs[name] = String(value);
  };
  proto.getAttribute = function (name) {
    return Object.prototype.hasOwnProperty.call(this.attrs, name) ? this.attrs[name] : null;
  };
  proto.removeAttribute = function (name) {
    delete this.attrs[name];
  };
  proto.appendChild = function (child) {
    if (child.parentNode) child.parentNode.removeChild(child);
    child.parentNode = this;
    this.childNodes.push(child);
    return child;
  };
  proto.removeChild = function (child) {
    const idx = this.childNodes.indexOf(child);
    if (idx >= 0) this.childNodes.splice(idx, 1);
    child.parentNode = null;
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
    if (!this.listeners[type]) this.listeners[type] = [];
    this.listeners[type].push(fn);
  };
  proto.removeEventListener = function (type, fn) {
    const arr = this.listeners[type];
    if (!arr) return;
    const idx = arr.indexOf(fn);
    if (idx >= 0) arr.splice(idx, 1);
  };
  proto.dispatchEvent = function (ev) {
    ev.target = ev.target || this;
    ev.currentTarget = this;
    ev.defaultPrevented = false;
    ev.preventDefault = function () {
      ev.defaultPrevented = true;
    };
    ev.stopPropagation = function () {
      ev._stopped = true;
    };
    let node = this;
    while (node) {
      const arr = (node.listeners && node.listeners[ev.type]) || [];
      for (const fn of arr) fn(ev);
      if (ev._stopped) break;
      node = node.parentNode;
    }
    if (ev.type === 'click' && ev.target && !ev._stopped) {
      // click() 直接派发；这里不阻止，保持与真实事件一致
    }
    return !ev.defaultPrevented;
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

function loadMap() {
  const { doc } = createDom();
  const container = doc.createElement('div');
  container.className = 'map-canvas';
  doc.body.appendChild(container);
  const window = {
    addEventListener() {},
    removeEventListener() {},
  };
  const run = new Function('window', 'document', 'ResizeObserver', SOURCE);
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

test('广州动漫星城四店聚合弹层：长店名与长楼层不重复、不丢失、分行呈现', () => {
  const city = CITIES.find((c) => c.id === 'guangzhou');
  assert.ok(city, '应存在广州城市配置');
  const meta = { id: city.id, name: city.name, bounds: city.bounds };
  const h = loadMap();
  h.map.update(GZ_STORES, null, meta);
  const cluster = h.marks().find((m) => m.getAttribute('data-count') === '4');
  assert.ok(cluster, '同坐标四店应合并为聚合点');
  cluster.focus();
  h.fire(cluster, 'keydown', { key: 'Enter' });
  const pop = h.pop();
  assert.equal(pop.hidden, false);
  const items = pop.querySelectorAll('.am-pop-item');
  assert.equal(items.length, 4);
  assert.equal(pop.querySelectorAll('.am-pop-group').length, 0, '单店分组不应重复渲染同名分组标题');
  assert.equal(pop.querySelectorAll('.am-pop-name').length, 4);
  assert.equal(pop.querySelectorAll('.am-pop-floor').length, 4);
  const ids = items.map((it) => it.getAttribute('data-store-id')).sort();
  assert.deepEqual(ids, [...GZ_FILES].sort());
  for (const item of items) {
    const name = item.querySelector('.am-pop-name');
    const floor = item.querySelector('.am-pop-floor');
    assert.ok(name && floor, '每项应含店名与楼层两个独立节点');
    const store = GZ_STORES.find((s) => s.id === item.getAttribute('data-store-id'));
    assert.ok(name.textContent.length > 0, '店名不得为空或截断');
    assert.equal(floor.textContent, store.floor, '楼层文本必须完整保留');
    assert.ok(store.name.includes(name.textContent), `店名应来自门店名称：${name.textContent}`);
  }
  const longName = items.find((it) => it.getAttribute('data-store-id') === 'store-gz-015');
  assert.ok(longName.querySelector('.am-pop-name').textContent.includes('万代魂'));
  assert.ok(longName.querySelector('.am-pop-floor').textContent.includes('西区负二层'));
});

test('聚合弹层分组：同名多店保留分组数量标题，单店不重复标题', () => {
  const city = CITIES.find((c) => c.id === 'guangzhou');
  const meta = { id: city.id, name: city.name, bounds: city.bounds };
  const stores = [
    ...GZ_STORES,
    {
      id: 'store-gz-dup',
      name: 'animate广州',
      mall: '动漫星城',
      floor: '东区负一层',
      city: 'guangzhou',
      latitude: GZ_STORES[0].latitude,
      longitude: GZ_STORES[0].longitude,
    },
  ];
  const h = loadMap();
  h.map.update(stores, null, meta);
  const cluster = h.marks().find((m) => m.getAttribute('data-count') === '5');
  assert.ok(cluster, '同坐标五店（含同名重复店）应合并为聚合点');
  h.fire(cluster, 'click');
  const pop = h.pop();
  assert.equal(pop.hidden, false);
  const groups = pop.querySelectorAll('.am-pop-group').map((g) => g.textContent);
  assert.ok(groups.some((t) => /animate广州（2 家）/.test(t)), `同名多店应带数量分组：${JSON.stringify(groups)}`);
  assert.equal(groups.filter((t) => t === '阅文好物').length, 0, '单店分组标题不重复');
  assert.equal(groups.filter((t) => t === 'animate 广州 Gratte 馆').length, 0, '单店分组标题不重复');
  assert.equal(pop.querySelectorAll('.am-pop-group').length, 1, '仅同名分组保留标题');
  assert.equal(pop.querySelectorAll('.am-pop-item').length, 5);
});

test('聚合弹层样式：上下布局、可换行且不裁切，保留触摸与焦点区域', () => {
  const itemBlock = /\.am-pop-item\s*\{[^}]*\}/.exec(CSS);
  assert.ok(itemBlock, '应存在 .am-pop-item 规则');
  assert.match(itemBlock[0], /flex-direction:\s*column/, '店名与楼层应上下分行布局');
  assert.match(itemBlock[0], /min-height:\s*36px/, '保留触摸区域高度');
  assert.doesNotMatch(itemBlock[0], /justify-content:\s*space-between/, '不再左右挤压');

  const nameBlock = /\.am-pop-name\s*\{[^}]*\}/.exec(CSS);
  assert.ok(nameBlock);
  assert.match(nameBlock[0], /overflow-wrap:\s*anywhere/);
  assert.match(nameBlock[0], /display:\s*block/);

  const floorBlock = /\.am-pop-floor\s*\{[^}]*\}/.exec(CSS);
  assert.ok(floorBlock);
  assert.match(floorBlock[0], /white-space:\s*normal/, '楼层允许自然换行，不被截断');
  assert.match(floorBlock[0], /overflow-wrap:\s*anywhere/);
  assert.match(floorBlock[0], /max-width:\s*100%/);
  assert.doesNotMatch(floorBlock[0], /flex:\s*none/, '楼层不再固定不换行挤压店名');
  assert.doesNotMatch(CSS, /text-overflow:\s*ellipsis/, '不得用省略号裁切');
  assert.doesNotMatch(CSS, /line-clamp/, '不得截断行数');
  const popupBlocks = [...CSS.matchAll(/\.am-pop[^{]*\{[^}]*\}/g)].map((m) => m[0]).join('\n');
  assert.ok(popupBlocks.length > 0);
  assert.doesNotMatch(popupBlocks, /overflow:\s*hidden/, '弹层元素不得隐藏溢出内容');
  assert.match(CSS, /\.am-pop\s*\{[^}]*overflow-y:\s*auto/, '弹层保持可滚动');
  assert.match(CSS, /\.am-pop\s*\{[^}]*overscroll-behavior:\s*contain/);
  assert.match(CSS, /\.am-pop\s*\{[^}]*touch-action:\s*pan-y/);
  assert.match(CSS, /\.am-pop-item:focus-visible\s*\{[^}]*outline:\s*2px solid/, '保留键盘焦点可见样式');
  assert.doesNotMatch(CSS, /font-size:\s*(9|10)px[^}]*\.am-pop|\.am-pop[^{]*\{[^}]*font-size:\s*(9|10)px/, '不得缩小弹层字体');
});
