import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const JS_PATH = path.join(ROOT, 'review/guide-trips.js');
const CSS_PATH = path.join(ROOT, 'review/guide-trips.css');
const SOURCE = fs.readFileSync(JS_PATH, 'utf8');
const CSS = fs.readFileSync(CSS_PATH, 'utf8');

// ---------- 最小 DOM 模拟（仅覆盖本模块用到的 API） ----------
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

function makeStorage(initial = {}, opts = {}) {
  const map = new Map(Object.entries(initial));
  return {
    map,
    getItem(key) {
      if (opts.failGet) throw new Error('denied');
      return map.has(key) ? map.get(key) : null;
    },
    setItem(key, value) {
      if (opts.failSet) throw new Error('quota');
      map.set(key, String(value));
    },
    removeItem(key) {
      map.delete(key);
    },
  };
}

function loadTrips({ storage = makeStorage(), search = '', onOpen, onChange } = {}) {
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
  const historyCalls = [];
  const history = {
    replaceState(state, title, url) {
      historyCalls.push(url);
      const q = url.indexOf('?');
      location.search = q === -1 ? '' : url.slice(q).split('#')[0];
    },
  };
  const clipboard = { text: '', fail: false };
  const navigator = {
    clipboard: {
      writeText(text) {
        if (clipboard.fail) return Promise.reject(new Error('denied'));
        clipboard.text = text;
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
  const calls = { onOpen: [], onChange: [] };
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
  });
  return { instance, root, doc, storage, clipboard, calls, location, historyCalls, window };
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
  {
    id: 'store-sh-002',
    name: '潮玩星球',
    mall: '百联ZX创趣场',
    floor: '3F',
    address: '上海市黄浦区南京东路340号',
    latitude: 31.2371,
    longitude: 121.4831,
  },
  {
    id: 'store-sh-003',
    name: '谷子铺',
    mall: '静安大悦城',
    floor: 'B1',
    address: '上海市静安区西藏北路166号',
    latitude: 31.246,
    longitude: 121.466,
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

function findFocus(root, key) {
  return root.querySelectorAll('[data-focus]').find((n) => n.getAttribute('data-focus') === key) || null;
}
function clickFocus(root, key) {
  const node = findFocus(root, key);
  assert.ok(node, `找不到按钮 ${key}`);
  node.click();
  return node;
}
function typeInto(root, key, text) {
  const area = findFocus(root, key);
  assert.ok(area, `找不到输入框 ${key}`);
  area.value = text;
  area.dispatchEvent({ type: 'input' });
}
function keydown(root, key, shiftKey = false) {
  let prevented = false;
  root.dispatchEvent({
    type: 'keydown',
    key,
    shiftKey,
    preventDefault() {
      prevented = true;
    },
  });
  return prevented;
}

// ---------- 静态约束 ----------
test('静态约束：无 import/require/外部资源/内联 HTML，仅同站链接与高德导航', () => {
  assert.ok(!/^\s*import\s/m.test(SOURCE));
  assert.ok(!/\brequire\s*\(/.test(SOURCE));
  assert.ok(!/innerHTML|outerHTML|insertAdjacentHTML|document\.write/.test(SOURCE));
  assert.ok(!/\bfetch\s*\(|XMLHttpRequest|new Image|\.src\s*=/.test(SOURCE));
  const urls = SOURCE.match(/https?:\/\/[^'"\s]+/g) || [];
  assert.deepEqual(
    urls,
    ['http://www.w3.org/2000/svg', 'https://uri.amap.com/marker?position='],
    '仅允许 SVG 命名空间与高德导航地址'
  );
  assert.ok(!/https?:\/\/|@import|url\(/.test(CSS), 'CSS 不得引用外部资源');
  for (const token of ['#f7f6f0', '#106c68', '#f66232', '#172a30']) {
    assert.ok(CSS.toLowerCase().includes(token), `CSS 应沿用色板 ${token}`);
  }
  assert.match(CSS, /@media \(max-width: 760px\)/);
  assert.match(CSS, /@media \(max-width: 360px\)/);
});

test('接口契约：mount 返回全部实例方法，root 为空时也安全', () => {
  const { instance } = loadTrips();
  for (const name of ['update', 'hasFavorite', 'toggleFavorite', 'hasStop', 'toggleStop', 'open', 'close']) {
    assert.equal(typeof instance[name], 'function', `缺少方法 ${name}`);
  }
  assert.equal(instance.hasFavorite('store-sh-001'), false);
  assert.equal(instance.toggleFavorite('store-sh-001'), false);
  assert.equal(instance.toggleStop('store-sh-001'), false);
  const { window } = loadTrips();
  const empty = window.ArkTrips.mount({ root: null });
  empty.update('shanghai', STORES_SH);
  assert.equal(empty.toggleFavorite('store-sh-001'), false);
  empty.open('route');
  empty.close();
});

// ---------- 收藏与路线持久化 ----------
test('收藏：每城市独立持久化，切城/刷新保留，非法与外城 ID 被拒绝', () => {
  const storage = makeStorage();
  const a = loadTrips({ storage });
  a.instance.update('shanghai', STORES_SH);
  assert.equal(a.instance.toggleFavorite('store-sh-001'), true);
  assert.equal(a.instance.hasFavorite('store-sh-001'), true);
  assert.equal(a.calls.onChange.length, 1);
  // 非当前城市门店、非法 ID、恶意字符串均拒绝
  assert.equal(a.instance.toggleFavorite('store-bj-001'), false);
  assert.equal(a.instance.toggleFavorite('store-sh-999'), false);
  assert.equal(a.instance.toggleFavorite('<img src=x onerror=1>'), false);
  assert.equal(a.instance.toggleFavorite(null), false);
  assert.equal(a.instance.hasFavorite('store-sh-001'), true);

  // 切换城市：北京无收藏，上海保留
  a.instance.update('beijing', STORES_BJ);
  assert.equal(a.instance.hasFavorite('store-sh-001'), false);
  a.instance.toggleFavorite('store-bj-001');
  a.instance.update('shanghai', STORES_SH);
  assert.equal(a.instance.hasFavorite('store-sh-001'), true);
  assert.equal(a.instance.hasFavorite('store-bj-001'), false);

  // 刷新后仍在
  const b = loadTrips({ storage });
  b.instance.update('shanghai', STORES_SH);
  assert.equal(b.instance.hasFavorite('store-sh-001'), true);
  b.instance.toggleFavorite('store-sh-001');
  assert.equal(b.instance.hasFavorite('store-sh-001'), false);
  const c = loadTrips({ storage });
  c.instance.update('shanghai', STORES_SH);
  assert.equal(c.instance.hasFavorite('store-sh-001'), false);
  c.instance.update('beijing', STORES_BJ);
  assert.equal(c.instance.hasFavorite('store-bj-001'), true);
});

test('路线：增删、上移下移、首尾按钮禁用、持久化与 onChange 通知', () => {
  const storage = makeStorage();
  const a = loadTrips({ storage });
  a.instance.update('shanghai', STORES_SH);
  a.instance.toggleStop('store-sh-001');
  a.instance.toggleStop('store-sh-002');
  a.instance.toggleStop('store-sh-003');
  assert.equal(a.calls.onChange.length, 3);
  a.instance.open('route');
  const order = () =>
    a.root.querySelectorAll('.trips-row').map((r) => r.getAttribute('data-store-id'));
  assert.deepEqual(order(), ['store-sh-001', 'store-sh-002', 'store-sh-003']);
  assert.equal(findFocus(a.root, 'stop-up:store-sh-001').disabled, true);
  assert.equal(findFocus(a.root, 'stop-down:store-sh-003').disabled, true);

  clickFocus(a.root, 'stop-down:store-sh-001');
  assert.deepEqual(order(), ['store-sh-002', 'store-sh-001', 'store-sh-003']);
  // 移动后焦点跟随同一门店按钮
  assert.equal(a.doc.activeElement.getAttribute('data-focus'), 'stop-down:store-sh-001');
  clickFocus(a.root, 'stop-up:store-sh-003');
  assert.deepEqual(order(), ['store-sh-002', 'store-sh-003', 'store-sh-001']);

  clickFocus(a.root, 'stop-remove:store-sh-003');
  assert.deepEqual(order(), ['store-sh-002', 'store-sh-001']);
  assert.equal(a.instance.hasStop('store-sh-003'), false);

  const b = loadTrips({ storage });
  b.instance.update('shanghai', STORES_SH);
  b.instance.open('route');
  assert.deepEqual(
    b.root.querySelectorAll('.trips-row').map((r) => r.getAttribute('data-store-id')),
    ['store-sh-002', 'store-sh-001']
  );
});

// ---------- 收藏视图：商场楼层整理、导航、详情 ----------
test('收藏视图：按商场与楼层整理，逐店高德导航与打开详情', () => {
  const { instance, root, calls, doc } = loadTrips();
  instance.update('shanghai', STORES_SH);
  instance.toggleFavorite('store-sh-003');
  instance.toggleFavorite('store-sh-002');
  instance.toggleFavorite('store-sh-001');
  instance.open('favorites');
  const titles = root.querySelectorAll('.trips-group-title').map((n) => n.textContent);
  assert.equal(titles.length, 2);
  assert.ok(titles[0].includes('百联ZX创趣场') && titles[0].includes('3 家') === false);
  assert.ok(titles[1].includes('静安大悦城'));
  const firstGroup = root.querySelectorAll('.trips-group')[0];
  const floors = firstGroup.querySelectorAll('.trips-floor-title').map((n) => n.textContent);
  assert.deepEqual(floors, ['1F', '3F'], '楼层应按数字升序');
  const rows = firstGroup.querySelectorAll('.trips-row');
  assert.deepEqual(rows.map((r) => r.getAttribute('data-store-id')), ['store-sh-001', 'store-sh-002']);

  const nav = findFocus(root, 'fav-nav:store-sh-001');
  assert.equal(
    nav.href,
    'https://uri.amap.com/marker?position=121.483%2C31.237&name=' +
      encodeURIComponent('三月兽（百联ZX店）') +
      '&src=arkmap&coordinate=gaode&callnative=1'
  );
  assert.equal(nav.target, '_blank');
  assert.equal(nav.rel, 'noopener noreferrer');

  clickFocus(root, 'fav-open:store-sh-002');
  assert.deepEqual(calls.onOpen, ['store-sh-002']);

  // 收藏页加入/移出路线
  clickFocus(root, 'fav-route:store-sh-001');
  assert.equal(instance.hasStop('store-sh-001'), true);
  assert.equal(findFocus(root, 'fav-route:store-sh-001').getAttribute('aria-pressed'), 'true');
  clickFocus(root, 'fav-remove:store-sh-001');
  assert.equal(instance.hasFavorite('store-sh-001'), false);
  // 移除后该行已消失，焦点回退到收藏页签而非丢失
  assert.equal(doc.activeElement.getAttribute('data-focus'), 'tab-favorites');
});

// ---------- 分享与 route 参数 ----------
test('分享：复制链接只含当前城市与合法路线 ID', async () => {
  const { instance, root, clipboard } = loadTrips({ search: '?city=shanghai' });
  instance.update('shanghai', STORES_SH);
  instance.toggleStop('store-sh-002');
  instance.toggleStop('store-sh-001');
  instance.open('route');
  clickFocus(root, 'copy-share');
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(
    clipboard.text,
    'https://example.test/arkmap/review/?city=shanghai&route=store-sh-002,store-sh-001'
  );
});

test('route 参数：首次仅显示显式预览，确认后才覆盖，忽略后不写入且清除参数', () => {
  const storage = makeStorage();
  const a = loadTrips({
    storage,
    search: '?city=shanghai&route=store-sh-002,store-bj-001,bad,store-sh-002,<script>',
  });
  a.instance.update('shanghai', STORES_SH);
  // 未确认前不写入路线
  assert.equal(a.instance.hasStop('store-sh-002'), false);
  assert.equal(a.storage.map.size, 0);
  // 主栏出现提示，含有效与忽略数量
  const notice = a.root.querySelector('.trips-notice');
  assert.ok(notice);
  assert.match(notice.textContent, /1 家当前城市门店/);
  assert.match(notice.textContent, /忽略 3 项/);

  // 显式预览
  clickFocus(a.root, 'share-preview');
  assert.ok(a.root.querySelector('.trips-preview'));
  assert.match(a.root.querySelector('.trips-preview').textContent, /已忽略 3 个/);
  assert.equal(a.instance.hasStop('store-sh-002'), false);
  assert.match(a.location.search, /route=/, '预览阶段不应清除 route 参数');

  // 确认导入
  clickFocus(a.root, 'share-apply');
  assert.equal(a.instance.hasStop('store-sh-002'), true);
  assert.equal(a.location.search, '?city=shanghai', '导入后移除 route 参数');
  assert.deepEqual(JSON.parse(a.storage.map.get('arkmap.trips.v1')).cities.shanghai.route, ['store-sh-002']);

  // 已有路线时分享覆盖需二次确认
  const b = loadTrips({ storage, search: '?city=shanghai&route=store-sh-001,store-sh-003' });
  b.instance.update('shanghai', STORES_SH);
  assert.equal(b.instance.hasStop('store-sh-002'), true, '原有路线保留');
  clickFocus(b.root, 'share-preview');
  clickFocus(b.root, 'share-apply');
  assert.ok(b.root.querySelector('.trips-confirm'), '覆盖前必须确认');
  clickFocus(b.root, 'confirm-cancel');
  assert.equal(b.root.querySelector('.trips-confirm'), null);
  assert.equal(b.instance.hasStop('store-sh-002'), true, '取消后不覆盖');
  assert.equal(b.instance.hasStop('store-sh-001'), false, '未确认前不写入分享路线');
  // 再次确认覆盖
  clickFocus(b.root, 'share-apply');
  clickFocus(b.root, 'confirm-ok');
  assert.equal(b.instance.hasStop('store-sh-001'), true, '待导入列表在预览时已锁定，不受 URL 清理影响');
  assert.equal(b.instance.hasStop('store-sh-003'), true);
  assert.equal(b.instance.hasStop('store-sh-002'), false);
});

test('route 参数：全部无效时只提示不写入；忽略后清除参数；切城不串城市', () => {
  const storage = makeStorage();
  const a = loadTrips({ storage, search: '?city=shanghai&route=store-bj-001,store-sh-999' });
  a.instance.update('shanghai', STORES_SH);
  assert.equal(a.root.querySelector('.trips-notice').textContent.includes('没有当前城市的可用门店'), true);
  clickFocus(a.root, 'share-ignore');
  assert.equal(a.root.querySelector('.trips-notice'), null);
  assert.equal(a.location.search, '?city=shanghai');
  assert.equal(a.storage.map.size, 0);

  // 切到北京后，外城 ID 被忽略
  const b = loadTrips({ storage, search: '?city=beijing&route=store-sh-001' });
  b.instance.update('beijing', STORES_BJ);
  assert.equal(b.root.querySelector('.trips-notice').textContent.includes('没有当前城市的可用门店'), true);
  b.instance.update('shanghai', STORES_SH);
  assert.equal(b.instance.hasStop('store-sh-001'), false);
});

// ---------- 导入导出 ----------
test('导入导出：导出 JSON 可复制，导入先预览确认，覆盖二次确认', () => {
  const { instance, root, clipboard } = loadTrips();
  instance.update('shanghai', STORES_SH);
  instance.toggleStop('store-sh-001');
  instance.toggleStop('store-sh-003');
  instance.open('route');
  clickFocus(root, 'export-toggle');
  const area = findFocus(root, 'export-text');
  const exported = JSON.parse(area.value);
  assert.deepEqual(exported, { version: 1, city: 'shanghai', route: ['store-sh-001', 'store-sh-003'] });
  assert.equal(area.getAttribute('readonly'), '');
  clickFocus(root, 'export-copy');
  assert.equal(JSON.parse(clipboard.text).route.length, 2);

  // 打开导入，输入含外城/非法/重复项的 JSON
  clickFocus(root, 'import-toggle');
  typeInto(
    root,
    'import-text',
    JSON.stringify({
      city: 'shanghai',
      route: ['store-sh-002', 'store-bj-001', 'store-sh-999', 'store-sh-002', 42, null],
    })
  );
  clickFocus(root, 'import-preview');
  const preview = root.querySelector('.trips-preview[aria-label="导入预览"]');
  assert.ok(preview);
  assert.match(preview.textContent, /可导入 1 站/);
  assert.match(preview.textContent, /已忽略 4 个/);
  assert.equal(instance.hasStop('store-sh-002'), false, '预览阶段不修改路线');
  // 确认导入（已有路线 -> 二次确认）
  clickFocus(root, 'import-apply');
  assert.ok(root.querySelector('.trips-confirm'));
  clickFocus(root, 'confirm-ok');
  assert.deepEqual(
    root.querySelectorAll('.trips-row').map((r) => r.getAttribute('data-store-id')),
    ['store-sh-002']
  );
});

test('导入校验：非法 JSON、外城 city、缺 route、恶意数据均报错且不污染 DOM/存储', () => {
  const { instance, root, storage } = loadTrips();
  instance.update('shanghai', STORES_SH);
  instance.toggleStop('store-sh-001');
  instance.open('route');
  clickFocus(root, 'import-toggle');
  const before = storage.map.get('arkmap.trips.v1');
  const cases = [
    ['', /请粘贴路线/],
    ['{bad', /JSON 格式无效/],
    ['[]', /顶层应为对象/],
    ['{"city":"beijing","route":["store-sh-002"]}', /其他城市/],
    ['{"city":"shanghai"}', /缺少 route/],
    ['{"city":"shanghai","route":"store-sh-002"}', /缺少 route/],
    ['{"city":"shanghai","route":["store-sh-999"]}', /没有可在当前城市导入/],
  ];
  for (const [input, pattern] of cases) {
    typeInto(root, 'import-text', input);
    clickFocus(root, 'import-preview');
    const err = root.querySelector('.trips-error');
    assert.ok(err, `应提示错误：${input}`);
    assert.match(err.textContent, pattern);
    assert.equal(root.querySelector('.trips-preview[aria-label="导入预览"]'), null);
  }
  assert.equal(storage.map.get('arkmap.trips.v1'), before);
  assert.deepEqual(
    root.querySelectorAll('.trips-row').map((r) => r.getAttribute('data-store-id')),
    ['store-sh-001']
  );

  // 超长文本
  typeInto(root, 'import-text', 'x'.repeat(20001));
  clickFocus(root, 'import-preview');
  assert.match(root.querySelector('.trips-error').textContent, /过长/);

  // 过深/异常结构
  typeInto(root, 'import-text', '{"city":"shanghai","route":{"0":"store-sh-001"}}');
  clickFocus(root, 'import-preview');
  assert.match(root.querySelector('.trips-error').textContent, /缺少 route/);
});

// ---------- 清除、存储失败、恶意门店 ----------
test('清除路线：需二次确认，取消保留，确认清空并持久化', () => {
  const storage = makeStorage();
  const { instance, root } = loadTrips({ storage });
  instance.update('shanghai', STORES_SH);
  instance.toggleStop('store-sh-001');
  instance.toggleStop('store-sh-002');
  instance.open('route');
  clickFocus(root, 'clear-route');
  assert.ok(root.querySelector('.trips-confirm'));
  assert.match(root.querySelector('.trips-confirm-text').textContent, /确认清除/);
  clickFocus(root, 'confirm-cancel');
  assert.equal(instance.hasStop('store-sh-001'), true);
  clickFocus(root, 'clear-route');
  clickFocus(root, 'confirm-ok');
  assert.equal(instance.hasStop('store-sh-001'), false);
  assert.equal(instance.hasStop('store-sh-002'), false);
  assert.equal(root.querySelectorAll('.trips-row').length, 0);
  assert.match(root.querySelector('.trips-empty').textContent, /还没有站点/);
  assert.equal(JSON.parse(storage.map.get('arkmap.trips.v1')).cities.shanghai, undefined);
});

test('存储失败：读写抛错时模块仍可用并显示提示', () => {
  const storage = makeStorage({}, { failSet: true, failGet: true });
  const { instance, root } = loadTrips({ storage });
  instance.update('shanghai', STORES_SH);
  assert.equal(instance.toggleFavorite('store-sh-001'), true);
  assert.equal(instance.toggleStop('store-sh-002'), true);
  assert.equal(instance.hasFavorite('store-sh-001'), true);
  assert.equal(instance.hasStop('store-sh-002'), true);
  instance.open('favorites');
  assert.match(root.querySelector('.trips-warn-box').textContent, /本地存储不可用/);
  clickFocus(root, 'fav-remove:store-sh-001');
  assert.equal(instance.hasFavorite('store-sh-001'), false);
});

test('防恶意数据：门店字段按纯文本渲染，外城/已下架 ID 在 update 时被清理', () => {
  const storage = makeStorage({
    'arkmap.trips.v1': JSON.stringify({
      version: 1,
      cities: {
        shanghai: {
          favorites: ['store-sh-001', 'store-bj-001', 'store-sh-999', '<img src=x onerror=alert(1)>'],
          route: ['store-sh-002', 'store-sh-001', 'store-sh-002', { id: 'x' }],
        },
        '../evil': { favorites: ['store-sh-001'], route: [] },
      },
    }),
  });
  const malicious = [
    {
      id: 'store-sh-001',
      name: '<img src=x onerror="alert(1)">',
      mall: '<b>商场</b>',
      floor: '<script>alert(2)</script>',
      address: 'javascript:alert(3)',
      latitude: 'NaN',
      longitude: Infinity,
    },
    { id: 'store-sh-002', name: '正常店', mall: 'M', floor: '2F', latitude: 31.2, longitude: 121.4 },
    { id: '../bad', name: '非法 ID', mall: 'M', floor: '1F' },
    { id: 'store-sh-003', name: '   ', mall: '', floor: '', latitude: 0, longitude: 0 },
    null,
    'not-a-store',
  ];
  const { instance, root, storage: store } = loadTrips({ storage });
  instance.update('shanghai', malicious);
  assert.equal(instance.hasFavorite('store-sh-001'), true);
  assert.equal(instance.hasFavorite('store-bj-001'), false);
  assert.equal(instance.hasFavorite('store-sh-999'), false);
  assert.equal(instance.hasFavorite('../bad'), false);
  assert.equal(instance.hasStop('store-sh-002'), true);
  // 重复站点去重；外城/下架 ID 已从存储清理
  const saved = JSON.parse(store.map.get('arkmap.trips.v1'));
  assert.deepEqual(saved.cities.shanghai.favorites, ['store-sh-001']);
  assert.deepEqual(saved.cities.shanghai.route, ['store-sh-002', 'store-sh-001']);
  assert.equal(saved.cities['../evil'], undefined);

  instance.open('favorites');
  assert.equal(root.querySelectorAll('img').length, 0);
  assert.equal(root.querySelectorAll('script').length, 0);
  const name = root.querySelector('.trips-row-name');
  assert.equal(name.textContent, '<img src=x onerror="alert(1)">');
  // 无有效坐标时不生成导航链接
  assert.equal(findFocus(root, 'fav-nav:store-sh-001'), null);
  assert.ok(root.querySelector('.trips-row-loc').textContent.includes('<b>商场</b>'));

  // 空名字回退
  instance.toggleStop('store-sh-003');
  instance.open('route');
  const names = root.querySelectorAll('.trips-row-name').map((n) => n.textContent);
  assert.ok(names.includes('未命名门店'));
});

// ---------- 焦点与键盘 ----------
test('焦点管理：打开记录来源、关闭恢复、Esc 关闭、Tab 在面板内循环', () => {
  const { instance, root, doc } = loadTrips();
  instance.update('shanghai', STORES_SH);
  instance.toggleFavorite('store-sh-001');
  instance.toggleStop('store-sh-002');
  const barFav = findFocus(root, 'bar-favorites');
  barFav.focus();
  barFav.click();
  assert.equal(doc.activeElement.getAttribute('data-focus'), 'tab-favorites');
  assert.equal(instance.view, undefined, '不暴露内部状态');

  // Tab 从最后一个可聚焦元素回到第一个
  const panel = findFocus(root, 'panel');
  const focusables = panel.querySelectorAll('button, a[href], textarea, input, select, [tabindex]:not([tabindex="-1"])');
  const first = focusables[0];
  const last = focusables[focusables.length - 1];
  last.focus();
  assert.equal(keydown(root, 'Tab'), true);
  assert.equal(doc.activeElement, first);
  first.focus();
  assert.equal(keydown(root, 'Tab', true), true);
  assert.equal(doc.activeElement, last);

  // Esc 关闭并回到触发按钮（重绘后的新节点）
  keydown(root, 'Escape');
  assert.equal(root.querySelector('.trips-panel'), null);
  assert.equal(doc.activeElement.getAttribute('data-focus'), 'bar-favorites');

  // 关闭时若触发元素已不存在，回退到主栏按钮
  instance.open('route');
  assert.ok(root.querySelector('.trips-panel'));
  barFav.parentNode.removeChild(barFav);
  instance.close();
  assert.equal(root.querySelector('.trips-panel'), null);
  assert.equal(doc.activeElement.getAttribute('data-focus'), 'bar-route');

  // 取消确认后焦点回到触发按钮
  instance.open('route');
  clickFocus(root, 'clear-route');
  assert.ok(root.querySelector('.trips-confirm'));
  keydown(root, 'Escape');
  assert.equal(root.querySelector('.trips-confirm'), null);
  assert.ok(root.querySelector('.trips-panel'), 'Esc 先取消确认而非关闭面板');
  assert.equal(doc.activeElement.getAttribute('data-focus'), 'clear-route');
});

test('route 参数重复出现：同一切城周期内只提示一次，刷新后重新提示', () => {
  const storage = makeStorage();
  const { instance, root } = loadTrips({ storage, search: '?city=shanghai&route=store-sh-001' });
  instance.update('shanghai', STORES_SH);
  assert.ok(root.querySelector('.trips-notice'));
  clickFocus(root, 'share-ignore');
  assert.equal(root.querySelector('.trips-notice'), null);
  // 同城再次 update（如列表刷新）不重复弹提示
  instance.update('shanghai', STORES_SH);
  assert.equal(root.querySelector('.trips-notice'), null);
  // 重新加载页面后，带 route 参数的链接仍会提示
  const again = loadTrips({ storage, search: '?city=shanghai&route=store-sh-001' });
  again.instance.update('shanghai', STORES_SH);
  assert.ok(again.root.querySelector('.trips-notice'));
});

test('面板语义与焦点回退：确认框为 alertdialog，移除站点后焦点落到路线页签', () => {
  const { instance, root, doc } = loadTrips();
  instance.update('shanghai', STORES_SH);
  instance.toggleStop('store-sh-001');
  instance.toggleStop('store-sh-002');
  instance.open('route');
  clickFocus(root, 'clear-route');
  assert.equal(root.querySelector('.trips-confirm').getAttribute('role'), 'alertdialog');
  assert.equal(doc.activeElement.getAttribute('data-focus'), 'confirm-cancel');
  clickFocus(root, 'confirm-cancel');
  assert.equal(doc.activeElement.getAttribute('data-focus'), 'clear-route');
  clickFocus(root, 'stop-remove:store-sh-001');
  assert.equal(doc.activeElement.getAttribute('data-focus'), 'tab-route');
  // 切换页签
  clickFocus(root, 'tab-favorites');
  assert.ok(root.querySelector('.trips-empty'));
  assert.equal(doc.activeElement.getAttribute('data-focus'), 'tab-favorites');
});

test('页面结构：面板具备 dialog/aria 语义，图标为本地描边 SVG，无 emoji 与营销文案', () => {
  const { instance, root } = loadTrips();
  instance.update('shanghai', STORES_SH);
  instance.toggleFavorite('store-sh-001');
  instance.toggleStop('store-sh-001');
  instance.open('route');
  const panel = findFocus(root, 'panel');
  assert.equal(panel.getAttribute('role'), 'dialog');
  assert.equal(panel.getAttribute('aria-modal'), 'true');
  assert.equal(panel.getAttribute('aria-labelledby'), 'trips-panel-title');
  assert.equal(root.querySelector('#trips-panel-title').textContent, '逛店路线');
  const tabs = root.querySelectorAll('.trips-tab');
  assert.equal(tabs.length, 2);
  assert.equal(tabs[1].getAttribute('aria-selected'), 'true');
  const svgs = root.querySelectorAll('svg');
  assert.ok(svgs.length > 0);
  for (const svg of svgs) {
    assert.equal(svg.getAttribute('aria-hidden'), 'true');
    assert.equal(svg.getAttribute('stroke'), 'currentColor');
    assert.ok(svg.querySelector('path').getAttribute('d'));
  }
  const text = root.textContent;
  assert.doesNotMatch(text, /[\u{1F300}-\u{1FAFF}]/u, '不得包含 emoji');
  for (const banned of ['限时', '必逛', '爆款', '全网', '最全', '攻略', '打卡']) {
    assert.ok(!text.includes(banned), `不得出现营销文案：${banned}`);
  }
  // 概览按商场楼层整理
  const summary = root.querySelector('.trips-summary');
  assert.ok(summary);
  assert.match(summary.textContent, /百联ZX创趣场/);
  assert.match(summary.textContent, /1F/);
});

// ---------- 已迁址旧门店：保留收藏/路线、不泄露导航、联网恢复 ----------
test('已迁址旧门店：离线屏蔽期间保留收藏/路线条目但无导航/详情，移除可用，联网恢复后又可导航', () => {
  const storage = makeStorage({
    'arkmap.trips.v1': JSON.stringify({
      version: 1,
      cities: { shanghai: { favorites: ['store-sh-049', 'store-sh-001'], route: ['store-sh-049', 'store-sh-002'] } },
    }),
  });
  const { instance, root, storage: store } = loadTrips({ storage });
  instance.update('shanghai', STORES_SH, { staleIds: ['store-sh-049'] });
  assert.equal(instance.hasFavorite('store-sh-049'), true);
  assert.equal(instance.hasStop('store-sh-049'), true);
  instance.open('favorites');
  assert.equal(findFocus(root, 'fav-nav:store-sh-049'), null, '失效旧址不得有高德导航');
  assert.equal(findFocus(root, 'fav-open:store-sh-049'), null, '失效旧址不得打开详情');
  assert.ok(root.querySelector('.trips-group-stale').textContent.includes('有门店已迁址，请联网更新'));
  assert.equal(findFocus(root, 'fav-nav:store-sh-001') !== null, true, '其他收藏仍可导航');
  // 收藏与路线 ID 未被删除
  const saved = JSON.parse(store.map.get('arkmap.trips.v1'));
  assert.deepEqual(saved.cities.shanghai.favorites, ['store-sh-049', 'store-sh-001']);
  assert.deepEqual(saved.cities.shanghai.route, ['store-sh-049', 'store-sh-002']);
  // 路线视图同样不渲染旧址导航，可移除
  instance.open('route');
  assert.equal(findFocus(root, 'stop-nav:store-sh-049'), null);
  assert.ok(root.querySelector('.trips-list-stale').textContent.includes('有门店已迁址，请联网更新'));
  clickFocus(root, 'stop-remove:store-sh-049');
  assert.equal(instance.hasStop('store-sh-049'), false);
  assert.deepEqual(JSON.parse(store.map.get('arkmap.trips.v1')).cities.shanghai.route, ['store-sh-002']);

  // 联网恢复：同 ID 新址可正常加入/导航，既有收藏保留
  const online = STORES_SH.concat([
    { id: 'store-sh-049', name: 'Animate 上海五角场（百联ZX造趣场店）', mall: '百联ZX造趣场', floor: '1F', address: '上海市杨浦区四平路2500号百联ZX造趣场1F', latitude: 31.298377, longitude: 121.516038 },
  ]);
  const b = loadTrips({ storage });
  b.instance.update('shanghai', online, { staleIds: [] });
  assert.equal(b.instance.hasFavorite('store-sh-049'), true, '联网刷新后收藏仍在');
  b.instance.open('favorites');
  const nav = findFocus(b.root, 'fav-nav:store-sh-049');
  assert.ok(nav && nav.href.includes('position=121.516038%2C31.298377'), '恢复后导航现址');
  assert.ok(!decodeURIComponent(nav.href).includes('大学路'));
});

test('已迁址旧门店：新 update 未传 staleIds 时不保留失效标记，且不能重新加入不存在的旧店', () => {
  const { instance } = loadTrips();
  instance.update('shanghai', STORES_SH, { staleIds: ['store-sh-049'] });
  assert.equal(instance.toggleFavorite('store-sh-049'), false);
  assert.equal(instance.toggleStop('store-sh-049'), false);
  instance.update('shanghai', STORES_SH);
  assert.equal(instance.hasFavorite('store-sh-049'), false);
});
