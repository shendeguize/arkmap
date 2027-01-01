import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const JS_PATH = path.join(ROOT, 'review/guide-map.js');
const SOURCE = fs.readFileSync(JS_PATH, 'utf8');

// ---------- 最小 DOM 模拟（仅覆盖 guide-map.js 用到的 API） ----------
function createDom() {
  const doc = {
    _active: null,
    _stageRect: { left: 0, top: 0, width: 400, height: 300 },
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
  proto.addEventListener = function (type, fn) {
    (this.listeners[type] || (this.listeners[type] = [])).push(fn);
  };
  proto.matches = function (selector) {
    return selector
      .split(',')
      .map((s) => s.trim())
      .some((s) => {
        const classes = [...s.matchAll(/\.([a-zA-Z0-9_-]+)/g)].map((m) => m[1]);
        for (const cls of classes) {
          if (!this.className.split(/\s+/).includes(cls)) return false;
        }
        const tag = /^([a-zA-Z]+)/.exec(s);
        if (tag && this.tagName !== tag[1].toUpperCase()) return false;
        return true;
      });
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

  return { doc };
}

function loadMap({ width, height }) {
  const { doc } = createDom();
  doc._stageRect = { left: 0, top: 0, width, height };
  const container = doc.createElement('div');
  container.className = 'map-canvas';
  doc.body.appendChild(container);
  const window = {
    addEventListener() {},
    removeEventListener() {},
  };
  const run = new Function('window', 'document', 'ResizeObserver', SOURCE);
  run(window, doc, undefined);
  const map = window.ArkMap.mount(container, () => {});
  return { map, root: container.querySelector('.am-root') };
}

function parseTranslate(el) {
  const m = /translate\(([-\d.]+)\s+([-\d.]+)\)/.exec(el.getAttribute('transform') || '');
  assert.ok(m, '点位应有 translate 变换');
  return { x: Number(m[1]), y: Number(m[2]) };
}

const RING_EDGE_RADIUS = { single: 13 + 0.75, cluster: 17 + 0.75 };

function ringEdgeDistance(rect, mark) {
  const radius = mark.multi ? RING_EDGE_RADIUS.cluster : RING_EDGE_RADIUS.single;
  const dx = Math.max(rect.x - mark.center.x, 0, mark.center.x - (rect.x + rect.w));
  const dy = Math.max(rect.y - mark.center.y, 0, mark.center.y - (rect.y + rect.h));
  return Math.hypot(dx, dy) - radius;
}

// 只按真实渲染几何（mark translate + dot r，label rect）反推候选位与归属，不读取标签文本猜归属。
function analyzeScene(root, viewBox) {
  const [vw, vh] = viewBox;
  const marks = root.querySelectorAll('.am-mark').map((el, index) => {
    const center = parseTranslate(el);
    const dot = el.querySelector('.am-dot');
    return {
      index,
      clusterId: el.getAttribute('data-cluster-id'),
      center,
      r: Number(dot.getAttribute('r')),
      multi: el.className.split(/\s+/).includes('am-mark-cluster'),
    };
  });
  const labels = root.querySelectorAll('.am-label').map((g) => {
    const rectEl = g.querySelector('rect');
    const textEl = g.querySelector('text');
    return {
      text: textEl ? textEl.textContent : '',
      rect: {
        x: Number(rectEl.getAttribute('x')),
        y: Number(rectEl.getAttribute('y')),
        w: Number(rectEl.getAttribute('width')),
        h: Number(rectEl.getAttribute('height')),
      },
    };
  });
  const tol = 0.36;
  for (const lb of labels) {
    const owners = [];
    for (const m of marks) {
      const r = m.r;
      const lw = lb.rect.w;
      const lh = lb.rect.h;
      const cands = [
        { x: m.center.x + r + 9, y: m.center.y - lh / 2 },
        { x: m.center.x - r - 9 - lw, y: m.center.y - lh / 2 },
        { x: m.center.x - lw / 2, y: m.center.y - r - lh - 7 },
        { x: m.center.x - lw / 2, y: m.center.y + r + 7 },
      ];
      if (m.multi) {
        cands.push({
          x: Math.max(2, Math.min(vw - lw - 2, m.center.x - lw / 2)),
          y: Math.max(2, Math.min(vh - lh - 2, m.center.y - r - lh - 7)),
        });
      }
      for (const c of cands) {
        if (Math.abs(c.x - lb.rect.x) <= tol && Math.abs(c.y - lb.rect.y) <= tol) {
          owners.push(m);
          break;
        }
      }
    }
    lb.owners = owners;
    lb.owner = owners.length === 1 ? owners[0] : null;
    if (lb.owner) {
      lb.ownEdge = ringEdgeDistance(lb.rect, lb.owner);
      let otherEdge = Infinity;
      for (const m of marks) {
        if (m === lb.owner) continue;
        otherEdge = Math.min(otherEdge, ringEdgeDistance(lb.rect, m));
      }
      lb.otherEdge = otherEdge;
      lb.misleading = lb.ownEdge < 0 || lb.otherEdge < lb.ownEdge;
    }
  }
  return { marks, labels };
}

const CITY_META = { id: 'labeltest', name: '测试市', bounds: [121.4, 31.2, 121.5, 31.3] };

test('标签候选位更靠近相邻点位时改用另一侧，不覆盖邻点圆环', () => {
  // 两店横向间距约 107px：右侧候选位不压住邻点占位，但距邻点圆环更近（约 2.8px < 自己的 4.25px），
  // 必须改用左侧候选位。
  const stores = [
    { id: 'store-a', name: '测试门店A', mall: '测试商场', city: 'labeltest', latitude: 31.25, longitude: 121.45 },
    { id: 'store-b', name: '测试门店B', mall: '测试商场', city: 'labeltest', latitude: 31.25, longitude: 121.45626 },
  ];
  const { map, root } = loadMap({ width: 400, height: 300 });
  map.update(stores, null, CITY_META);
  const viewBox = root.querySelector('.am-svg').getAttribute('viewBox').split(/\s+/).map(Number);
  const { marks, labels } = analyzeScene(root, [viewBox[2], viewBox[3]]);
  assert.equal(marks.length, 2, '两店不应被合并');
  const labelA = labels.find((l) => l.text === '测试门店A');
  assert.ok(labelA, 'A 店应渲染标签');
  assert.ok(labelA.owner, 'A 店标签归属应唯一可判定');
  assert.equal(labelA.misleading, false, 'A 店标签不应比邻点更近，也不应覆盖任何圆环');
  const markA = marks.find((m) => m.clusterId === labelA.owner.clusterId);
  const markB = marks.find((m) => m !== markA);
  assert.ok(labelA.rect.x + labelA.rect.w <= markA.center.x, 'A 店标签应改放到点位左侧，避开右侧 B 点');
  assert.ok(labelA.otherEdge >= labelA.ownEdge, '标签到相邻点圆环的外缘距离不应小于到自己的距离');
  assert.ok(ringEdgeDistance(labelA.rect, markB) >= labelA.ownEdge, '标签不应覆盖 B 点圆环');
});

test('四处候选位均会误导归属时隐藏标签，不把标签放到邻点圆环上', () => {
  // 三店横向等距约 75px、视口很矮：上下候选位越界，内侧候选位距邻点圆环更近；
  // 中间点无安全候选位应隐藏标签，两侧点改放到外侧，不能把标签放到邻点圆环上。
  const stores = [
    { id: 'store-l', name: '左店', mall: '左商场', city: 'labeltest', latitude: 31.25, longitude: 121.45 },
    { id: 'store-m', name: '中店', mall: '中商场', city: 'labeltest', latitude: 31.25, longitude: 121.476 },
    { id: 'store-r', name: '右店', mall: '右商场', city: 'labeltest', latitude: 31.25, longitude: 121.502 },
  ];
  const { map, root } = loadMap({ width: 400, height: 50 });
  map.update(stores, null, CITY_META);
  const viewBox = root.querySelector('.am-svg').getAttribute('viewBox').split(/\s+/).map(Number);
  const { marks, labels } = analyzeScene(root, [viewBox[2], viewBox[3]]);
  assert.equal(marks.length, 3, '三店不应被合并');
  for (const lb of labels) {
    assert.ok(lb.owner, '已渲染标签应有唯一可判定的归属');
    assert.equal(lb.misleading, false, `标签 ${lb.text} 不应误导为邻点归属`);
  }
  const ordered = marks.slice().sort((a, b) => a.center.x - b.center.x);
  const middleMark = ordered[1];
  assert.ok(
    !labels.some((l) => l.owner && l.owner.clusterId === middleMark.clusterId),
    '中间点位左右被邻点夹住且上下越界，应隐藏其标签'
  );
  assert.ok(labels.length < marks.length, '无安全候选位时不应为所有点位强行放标签');
});
